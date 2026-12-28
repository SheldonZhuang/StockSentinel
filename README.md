# 股哨兵 Stock Sentinel

美股投资进攻/防守信号判断与示警工具：四维数据驱动信号 + 公开 Track Record + 开放 API/MCP。

**线上地址**：[网站](https://stocksentinel.org) · [开放 API](https://api.stocksentinel.org/v1/signal) · [远程 MCP](https://api.stocksentinel.org/mcp) · [定价](https://stocksentinel.org/pricing) · [Track Record](https://stocksentinel.org/track-record) · [研究笔记](https://stocksentinel.org/research) · [隐私政策](https://stocksentinel.org/privacy.html) · [服务条款](https://stocksentinel.org/terms.html)

## 产品定位

股哨兵不做选股建议，只回答"现在是进攻时机还是防守时机"：

- **长线选股**遵循奥地利经济学派（供需决定价格），交由用户自行按"优质国家/龙头产业/龙头企业"原则选定标的。
- **短线时机**遵循政治经济学（政策扰乱市场价格），把 AI 供需与货币/财政/行政政策松紧转化为四档信号：🟢进攻 Attack / 🟡观望 Neutral / 🟠减仓观望 Reduce / 🔴全面防守 Defense。
- 进攻 = 买在无人问津处；防守 = 卖在人声鼎沸时。
- 进攻信号采用非对称 AND 逻辑（详见下文），防守信号采用 OR 逻辑（宁可错杀）。

覆盖范围仅限美股（不含房产）。

## 信号计算

四维信号全部自动数据驱动（管理员可手动覆盖），每日美东 21:00 cron 合成最终信号（盘后财报、电话会报道、当日收盘价均已就绪，避开 FRED 凌晨维护窗口；北京时间次日 9:00/10:00）。

**离散事件型指标在公布当天即生效**（不必等 21:00）：①FOMC 决议——Fed 官网美东 14:00 发布后系统直接读声明文本并重算货币维与档位；②BLS/BEA 惯例的 08:30 月度发布（失业率/萨姆/PCE/联邦月度支出/半导体产出）——系统在美东 08:35、10:05、14:05 检测参考期是否前移，前移即重算受影响维度。**连续行情型指标（WTI 油价、信用利差、收益率曲线、日频 EPU）按设计保持 21:00 采样**：它们时刻在变，盘中实时化会让历史序列的采样点从固定时点漂移成"最后一次访问的时刻"，破坏可比性与回测口径（详见 `backend/utils/event-refresh.js` 文件头）。两类即时刷新都只写当天这一行（当天已有快照则就地更新；当天尚无快照时复制昨日行新建今天一行，历史行不改写），且只允许升档方向。 当天新建的临时行由 21:00 正式快照接管；FOMC 日历每天与 Fed 官网自动核对，不一致即告警。

| 信号位 | 数据来源 | 判定规则 |
|---|---|---|
| AI供需（长线主线） | 现金流三件套，沿产业链资金流向：OpenRouter 模型调用量（需求侧）→ SEC EDGAR 云厂商资本开支（投资侧）→ FRED `IPG3344S` 半导体产出同比（供给侧） | 调用量 28日均vs前28日均 >+3% 宽松 / <−3% 收紧；capex 滚动4季同比 >+10% 宽松 / <0% 收紧，另有单季侦察兵规则（最新单季同比<0 拦截宽松；连续两季<0 直接收紧，比 TTM 提前 1-2 个季度）；云厂商为 MSFT/AMZN/GOOGL/META/SPCX（SPCX 2026-12-27 纳入，单季口径已计入，TTM 待连续 8 季数据齐后自动计入；单季取多数〔严格过半〕合格公司已披露的最近季，单季资格默认至少 8 季，仅 SPCX 白名单放宽到 ≥2 季——128b号）；半导体产出同比 >+5% 宽松 / <0% 收紧。三件套共识：任一环节收缩→收紧（供过于求预警），全链向上→宽松，其余中性 |
| 货币政策 | Fed 官方 FOMC 声明（决议当日即时）+ FRED `DFEDTARU` 利率 + `WALCL` 资产负债表（核心PCE/Trimmed PCE/失业率仅参考展示） | 按最近一次 FOMC 决议方向判定：加息（含渐进25bp）→收紧并保持到下次决议；降息或按兵不动→宽松。单次调整 ≥50bp（不论方向）触发应对式调整锁强制全面防守。QT 只拦截宽松评级不单票定罪（回测实证 QT 年份市场多数上涨）。**决议当晚即生效**：Fed 官网美东 14:00 发布声明后直接读声明文本（`fetch-fed-rate.js` 解析目标区间与动词），不等 FRED 日更序列（后者次一工作日才见新台阶，此前会造成决议当晚"持平/方向反了"）；FRED 台阶落地后自动切回序列口径 |
| 财政政策 | FRED `MTSO133FMS` 联邦月度支出 | "大市场小政府"原则：滚动12月**实际**（PCE平减）支出同比扩大 >5%→收紧（政府变大），收缩 >5%→宽松（政府瘦身）。用支出不用赤字：减税型赤字不应判收紧 |
| 行政政策 | FRED `EPUTRADE`（月度贸易专项）+ `USEPUINDXD`（日频EPU 7日均线）+ WTI 油价（战争冲击实时代理，期货主力单合约优先、取不到才用现货；高位判断比期货近2年中位） | 油价30天涨跌 ≥±20% 事件层优先：飙升且 EPU 高位且油价处高位（高于近2年中位，低位反弹不判战争冲击）→收紧；暴跌且 EPU 未高位→宽松。否则 EPU 双源10年百分位 >80→收紧（已收紧时跌破75才退出），<50→宽松，双源一致才定档 |

**全局叠加（防守分级）**：

- **进攻（非对称）** = AI供需宽松（主动引擎发动）+ 货币/财政/行政均不收紧（中性即可，任一收紧即否决）+ 无锁 + 三个进攻否决器（均只否决进攻、不触发防守，不在信用恐慌/深度限制性利率下开最激进档位；2026-07-30 起，2026-08-04 扩充）：① 美债收益率曲线（10y−3m）未处倒挂确认期（近63个交易日中倒挂 ≥51 天否决进攻档准入）② 信用利差（BAA10Y）90日走阔 <+60bp ③ 实际利率（政策利率−12M截尾PCE）<1.5%。另有趋势地板（2026-08-04）：市场跌破 10 月 SMA 时最终档位至少为减仓观望。
- **仅单维收紧 = 减仓观望**：停止加仓、提高警觉，不必减存量仓位（回测实证：单维收紧月份市场月均收益不低于其他月份）。
- **双维以上收紧或锁激活 = 全面防守**。例外：纯"货币+财政"双维共振（无行政维、无锁）只到减仓观望。
- **锁机制**：萨姆锁（`SAHMREALTIME` ≥0.5）与应对式调整锁（利率单次 ≥50bp）强制全面防守；解锁 = 利率降至 ≤0.25%（零利率区间无条件解锁），或锁龄满60天且触发条件已消失时出现 <50bp 小幅调整。
- **趋势再入场**：市场处上升趋势（最新收盘 ≥ 10个月末收盘SMA）时，决策树与萨姆锁驱动的全面防守降级为减仓观望（应对式调整锁不受趋势否决）。
- **降档迟滞**：升档（更防守方向）即时生效；降档（更宽松方向）需持续满30天确认期。

**可信度工程**：数据管道四层韧性（114号，2026-07-25）——①每日更新定在**美东 21:00**（盘后财报/电话会报道/当日收盘价就绪，避开 FRED 凌晨维护窗口，上午发布的失业率/萨姆/PCE 当晚入判定）；②FRED 瞬时故障（超时/429/5xx）自动退避重试；③参考指标组级 stale-keep——故障日整组沿用上一快照（值+数据参考期一起，参考期如实显示旧日期，不伪造新鲜度）；④新鲜度看门狗——指标参考期超预算（月度100天/日频10天）自动运维告警，防 stale-keep 静默掩盖序列停更；⑤快照补更新（118号，2026-07-31）——快照过点未生成（定时任务被错过/中途失败）时，小时级看门狗与前端访问都会自动触发后台补跑（30分钟冷却+互斥防打爆，**绝不提前跑**——美东21:45前期望的是昨日快照，不生成数据不完整的早产快照），前端显示补更新横幅并在新快照落库后自动刷新。信号级：单维度数据源故障时沿用上一次有效判定（stale-keep，前端标灰"数据延迟"），不降级为中性，避免故障日误发"解除防守"警报。行情多层回退（moomoo OpenD→Yahoo→Tiingo→TwelveData），EDGAR 数据带新鲜度校验与错季对齐。指引检测双护栏（115号，2026-07-30）——web 检索只采信**财报发布后**的报道（财报前预览稿/分析师预期不是管理层指引）；会计政策变更致指引名义数字变化但实际投资计划不变时按实际计划判（不误触发下修事件）。

**示警**：档位变化 / 任一维度转收紧 / 泡沫预警 / 锁触发与解除时，通过 [Resend](https://resend.com/) 邮件提醒订阅用户；进/出全面防守另发 S5 执行指令邮件（仅管理员）。

历史回测报告见 [docs/backtest-report.md](docs/backtest-report.md)（6 场危机 5 场触发全面防守，2026 美伊战争未达 15% 危机线由减仓分级应对；2008 年精确到顶部前 11 天。数字为 2026-09-07 快照，以报告与实时接口为准）。S5 执行手册见 [docs/s5-execution-playbook.md](docs/s5-execution-playbook.md)。

## 面向 AI 时代：开放API / MCP / Skill

任何 AI 客户端或第三方开发者都可以调用信号系统：

| 通道 | 位置 | 说明 |
|---|---|---|
| **开放 REST API** | `/v1/*`（[OpenAPI 规范](backend/openapi.yaml)，线上自发现 `GET /v1/openapi.yaml`） | `X-API-Key` 鉴权（RapidAPI 渠道由网关识别订阅套餐：BASIC 25 次/日、PRO 20,000 次/日）；免key试用 25次/日/IP，free 250/日，Pro 10,000/日，Builder 50,000/日，Enterprise 100,000/日，RapidAPI 20,000/日（付费档与订阅有效期挂钩，到期自动按 free 计）；free/keyless 只能取最近 30 天历史，付费档 365 天；`/pricing` 支持 Stripe 订阅（付款后 webhook 自动开通并发 key；已订阅用户可在定价页直接切换方案：升档立即按比例补收差额，降档差额计入下一期账单），也可由管理后台手工签发 |
| **MCP Server** | [`mcp/`](mcp/) | Claude Desktop/Cursor 等一行配置接入，8个工具（当前信号/历史/产业链/个股/回测/日报/研究笔记/ask_company） |
| **Claude Skill** | [`skills/stock-sentinel/`](skills/stock-sentinel/SKILL.md) | 教 AI 正确理解四维框架与解读规范 |
| **AI 日报** | `/v1/daily-report` | 每日 cron 后由 Grok（便宜档，经 OpenRouter）自动生成中英双语信号解读，可配 `AI_REPORT_MODEL` |
| **公开 Track Record** | 网站 `/track-record` | 每日信号档位归档（网站存档**不限天数**，从第一天起全部快照）+ 更正留痕（见 [docs/track-record-corrections.md](docs/track-record-corrections.md)）+ 回测成绩，供任何人验证 |
| **公司研究笔记** | 网站 `/research`、`/v1/research/notes/*` | AI 产业链 8 家公司的季度结构化研究笔记，每条陈述附 SEC 原文出处 |
| **发现层（SEO/GEO，125号）** | `llms.txt` / `robots.txt` / `sitemap.xml`（网站根）、`GET /v1/openapi.yaml`（API 自发现）、首页 meta/OG/JSON-LD | 让搜索引擎与 AI Agent 自动发现全部调用通道；首页对未登录访客开放只读（个人化功能仍需登录） |

> 所有输出均附免责声明：仅供研究参考，不构成投资建议。

**后台管理**（`/admin`，仅管理员）：信号覆盖 / 锁应急清除 / 密钥签发 / **用户管理与API用量监控**
（注册与订阅状态、剩余时间与配额、按用户端点统计与30天调用明细、全站功能热度——资源投放依据），
详见 [docs/admin-guide.md](docs/admin-guide.md)。

## 定价与档位

| 档位 | 价格 | 每日 API 配额 | 历史 | 研究问答/日 | 其他 |
|---|---|---|---|---|---|
| Free（无 key / free key） | $0 | 25（无 key）/ 250 | 30 天 | 5（需 free key） | 1 个自选股（管理员账户豁免上限）；free key 在定价页注册后自助领取 |
| Pro | $9/月 或 $79/年 | 10,000 | 365 天 | 50 | 无限自选股 |
| Builder | $29/月 | 50,000 | 365 天 | 200 | Webhook（规划中） |
| Enterprise | $999/年 | 100,000 | 365 天 | 500 | 数据再分发许可（另议）、SLA |
| RapidAPI | $19.99/月（RapidAPI 结算） | 20,000 | 365 天 | 50 | 经 RapidAPI 平台订阅 |

每日信号与 Track Record 始终公开（网站 `/track-record` 存档不限天数；API 历史按上表 30/365 天）；付费只解锁更高配额、完整历史与自动化能力。订阅到期自动降为 Free 配额，key 不禁用。已有有效 Stripe 订阅的用户可在定价页直接切换方案（升级、降级或月付/年付互换，立即生效：升档立即按比例补收差额，降档差额计入下一期账单）。详情见 [docs/pricing-and-ops.md](docs/pricing-and-ops.md)。

```bash
# 免 key 试用当前信号
curl https://api.stocksentinel.org/v1/signal

# 带 key 调用（付费档可取 365 天历史）
curl -H "X-API-Key: sk_ss_..." "https://api.stocksentinel.org/v1/signal/history?limit=365"
```

## 公司研究 Agent

对 AI 产业链 8 家公司（MSFT、GOOGL、AMZN、META、NVDA、AMD、AVGO、TSM）的 SEC 财报与公告，自动生成每季一份带出处的结构化研究笔记（**自动生成与研究问答需 `RESEARCH_ENABLED=1`；2026-12-27 起为省模型费用默认关闭，已生成的笔记仍可只读浏览**），内容包括：
- 关键数字，以及与上季、去年同期的对比；
- 是否达成管理层指引，这一结论由程序计算；
- 业务变化与风险点。

每条陈述都附 SEC 原文链接、字符区间和逐字引文，生成后由程序逐条核对；核对不通过的陈述标记为"待人工核对"，不会被悄悄保留。研究笔记**不参与**进攻/防守信号判定。

- **网站**：[`/research`](https://stocksentinel.org/research)，公开只读，点数字可跳到原文出处
- **开放 API**：`GET /v1/research/notes/{ticker}/{quarter}`（只读，始终可用）、`POST /v1/research/ask`（问答需要 API key；每日额度 free 5 次、Pro 50、RapidAPI PRO 50（BASIC 免费档不含问答）、Builder 200、Enterprise 500；研究 Agent 关闭时返回 400 `research agent is disabled`）
- **MCP**：`get_research_note`、`ask_company`
- **评估**：`npm run eval:research`。160 个金标事实（数字来自 XBRL 或程序解析的财报表格）上，2026-10-21 评估时 Claude Opus 5.5（当时经本机网关，现已停用）与 Grok 数值准确率均为 100%；AI 盲评有用性分别为 4.59 / 4.06（5 分制）。现研究 Agent 只用 Grok 系列
- **文档**：架构、评估方法、已知局限与成本见 [docs/research-agent.md](docs/research-agent.md)；演示脚本见 [docs/research-agent-demo-script.md](docs/research-agent-demo-script.md)

## 技术栈

- **后端**：Node.js + Express + [sql.js](https://github.com/sql-js/sql.js)（WASM SQLite）+ node-cron + bcryptjs + JWT
- **前端**：Vue 3 + Vite + vue-i18n（中/英/法/德/西/日/韩 七语言）
- **测试**：Vitest 全量套件（后端+前端，具体用例数以 `npm test` 实跑为准）
- **数据源**：FRED API（宏观/财政/行政/半导体产出/收益率曲线）、Fed 官网 FOMC 声明与货币政策 RSS（决议结果即时源，14:00 发布后当天生效）、行情多层回退 moomoo OpenD（本机网关，美股LV3实时，可选）→Yahoo→Tiingo→TwelveData（估值：Yahoo summary + EDGAR 计算 P/S；日线口径复权源 Yahoo/Tiingo 优先于生价源）、SEC EDGAR XBRL（云厂商capex，双口径）、OpenRouter（模型调用量）、Federal Register API（政策参考素材）
- **部署**：Railway（后端）+ Vercel（前端）；数据库每日备份至 GitHub 私有仓库

## 目录结构

```
StockSentinel/
├── backend/
│   ├── server.js              # Express 入口，路由 + cron 任务
│   ├── config/                # signal.config / ai-chain.config / fomc-meetings
│   ├── api/                   # signal / fetch-macro / fetch-policy / fetch-ai-chain / market-data / payloads / mcp / public ...
│   ├── backtest/              # 历史回测引擎与变体守卫
│   ├── utils/                 # storage(sql.js 封装) / mailer(Resend) / backup(GitHub) / usage-log(调用明细埋点)
│   └── tests/
├── frontend/
│   ├── public/                # robots.txt / sitemap.xml / llms.txt / favicon（SEO/GEO 发现层）
│   └── src/
│       ├── components/        # SignalHero / MacroPanel / AiChainPanel / WatchlistPanel / SignalTimeline / AdminPanel / UserPanel ...
│       ├── views/             # HomeView / LoginView / AdminView / TrackRecordView
│       ├── i18n/locales/      # zh en fr de es ja ko
│       └── stores/auth.js
├── mcp/                       # MCP Server（stdio）
├── skills/stock-sentinel/     # Claude Skill
└── docs/                      # 回测报告 / S5手册 / 方法论评审 / 模拟盘说明（假设 19–26 总览、假设 24/26 规则）（OpenAPI 规范在 backend/openapi.yaml，随 API 部署）
```

## 本地运行

### 环境变量

在 `backend/.env` 中配置：

```
FRED_API_KEY=your_fred_api_key
JWT_SECRET=your_jwt_secret
ADMIN_EMAIL=your_admin_email
RESEND_API_KEY=your_resend_api_key
TIINGO_API_KEY=your_tiingo_key         # 行情备用源（可选）
TWELVEDATA_API_KEY=your_twelvedata_key # 行情备用源（可选）
MOOMOO_WS_HOST=127.0.0.1               # moomoo OpenD 本机网关，美股LV3实时行情（可选，三项配齐才启用）
MOOMOO_WS_PORT=33333                   # OpenD 的 WebSocket 端口（与 TCP 11111 是两个开关）
MOOMOO_WS_KEY=your_opend_ws_key        # 对应 OpenD"WebSocket鉴权密钥"字段——勿填进"WebSocket私钥/证书"(SSL文件字段)，会致OpenD设置错误无法登录；排障见 docs/moomoo-cloud-setup.md
FMP_API_KEY=your_fmp_key               # 仅 CapEx 备源（EDGAR 失败时、财报后新季值），可选
OPENROUTER_API_KEY=your_openrouter_key # 模型调用量监测 + AI日报 + 研究 Agent（可选）
# 模型选择（backend/research/models.js）：只用 Grok 系列（经 OpenRouter）；日报用便宜档（输出 ≤ $3/M），研究 Agent / 指引检测用最新档；其他厂商一律不放行
CLOUDFLARE_API_TOKEN=your_cf_token # AI需求第二源：Radar全网AI bot流量趋势，仅用于usage分歧核查邮件的独立佐证，不进判定（可选，免费申请仅需Radar读权限）
GITHUB_BACKUP_REPO=owner/private-repo  # 数据库每日备份（可选）
GITHUB_BACKUP_TOKEN=fine_grained_pat   # 仅需该仓库 Contents 读写（可选）
ADMIN_PASSWORD=strong_password         # 强烈建议：启动种子管理员账户并封锁 ADMIN_EMAIL 抢注（116号）
INSTANCE_ROLE=primary                  # primary(默认,云端)|replica(本机第二实例：不群发订阅邮件、不上传备份)
BACKUP_ENCRYPTION_KEY=64_hex_chars     # 备份 AES-256-GCM 加密（可选；两实例须同钥并在密码管理器留底）
BACKEND_PUBLIC_URL=https://api.stocksentinel.org  # 邮件一键退订链接的基址（可选，默认 https://api.stocksentinel.org）
FRONTEND_URL=https://stocksentinel.org            # 邮件/Stripe 回跳的站点地址（CORS 白名单同源）
RESEND_FROM=Stock Sentinel <hello@sheldontek.com>          # 发件人（域名需在 Resend 验证；默认 onboarding@resend.dev 仅测试用）
RESEND_REPLY_TO=hello@sheldontek.com                         # 回复地址（公司邮箱）
STRIPE_SECRET_KEY=sk_live_or_test                            # Stripe 订阅收款（可选，不配则 /pricing 无法结账）
STRIPE_WEBHOOK_SECRET=whsec_...                              # Stripe webhook 签名密钥（与上一行成对）
RAPIDAPI_PROXY_SECRET=your_rapidapi_proxy_secret             # RapidAPI 网关代理密钥：按订阅者计 20,000 次/日（可选，不配则 RapidAPI 请求按 IP 25 次/日）
RISK_RADAR_ENABLED=0                                         # 盘中风险雷达：1=只记录事件（影子运行），默认关；仅告警、不改判定
RISK_RADAR_ALERT=0                                           # 再加 1 才给管理员发邮件（须先开 RISK_RADAR_ENABLED=1）
FED_REFRESH_ENABLED=1                                        # FOMC/月度发布即时刷新（默认开）；FED_SOURCE_DISABLED=1 可临时关掉 Fed 官网源
RESEARCH_ENABLED=0                                           # 公司研究 Agent（自动采集/生成笔记/问答）：1=开；默认关，关时笔记只读、问答返回 400
PAPER_PUSH_TOKEN=random_secret                               # 模拟盘状态写入令牌（POST /paper/ingest）；不配则 /paper/* 一律 404（可选）
PAPER_READ_TOKEN=random_secret                               # 模拟盘只读 MCP 令牌（POST /paper/mcp，Streamable HTTP）；与上一项成对（可选）
PORT=3001
```

### 启动后端

```bash
cd backend
npm install
npm run dev      # node --watch server.js
npm test         # vitest run
```

### 启动前端

```bash
cd frontend
npm install
npm run dev       # http://localhost:5173，代理 /api 到 localhost:3001
npm run build
```

## 当前状态

信号体系已过十二轮专家复查与多轮方法论审查（判定逻辑 v2、防守分级、收益率曲线否决、趋势再入场、降档迟滞、capex 单季侦察兵与指引下修事件 N3、信用利差进攻否决均已实证定案），全量测试用例全过，每日云端自动运行并公开存档。capex 指引自动检测为双源（EDGAR 新闻稿 + web 检索电话会/媒体），财报后单公司 capex 快报（单季/TTM 额度同比、本财年/未来指引）自动入档，2026-12-27 起云厂商 capex 判定纳入 SpaceX（SPCX，先单季、TTM 待满 8 季）。最近一轮全面审查（139号，2026-12-28）修复了前端运行时覆盖每路由描述/404 canonical、FOMC 非日程会议日期口径、`AI_REPORT_MODEL` 带前缀失效、研究问答失败不退还额度、定价/研究文案仍把已暂停的研究问答当可用卖点、API 无健康检查端点与安全头等问题（详见 tasks/todo.md 139号）；上一轮 128号（2026-12-27）修复了定价页错误文案无法编译、启动时提前生成当日快照、研究 Agent 关闭时问答接口仍可调用等问题；第七轮系统性审查（116号，2026-07-30）修复了 FOMC 决议日货币维闪变、N3 事件绕过降档迟滞、邮件发送库错误语义、双实例重复群发与备份互踩等 30 余处，详见 [docs/systematic-review-2026-07-30.md](docs/systematic-review-2026-07-30.md)。

**后续迭代**：移动端原生 App / 小程序、Google OAuth 登录接入、Builder 档 Webhook 与盘中风险雷达转正。

## 联系与许可

- 联系 / 支持：hello@sheldontek.com（GitHub Issue 亦可）
- 许可：保留所有权利（`mcp/package.json` 的 `license` 为 `UNLICENSED`，不是开源许可证）；未经书面许可不得复制、再分发或商用。
- 隐私政策：[frontend/public/privacy.html](frontend/public/privacy.html) · 服务条款：[frontend/public/terms.html](frontend/public/terms.html)
- 所有信号与数据仅供研究参考，不构成投资建议。
