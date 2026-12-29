# 139号（2026-12-28）项目全面检查：四路只读审查 + 逐条复核修复

四路只读审查（后端、前端、文档/GEO/MCP、线上运维）后逐条复核，只改确认的问题，判定口径不动。

- [x] 前端 SEO：`router.js` 运行时把预渲染的每路由 description 覆盖成通用模板、首页描述不随语言切换 → 7 语言新增 `seo.home/trackRecord/research/pricing`，路由按 `descKey` 取描述并同步 og:description / twitter:title / twitter:description；404 页 canonical 改指首页（`noCanonical`）
- [x] 前端 i18n：`pageTitle.research` 7 语言补品牌后缀；`detectLocale` 校验 localStorage 里的 locale；`og:locale` 切语言后用完整 `xx_XX`
- [x] 前端健壮性：`auth.js` 重试冷却竞态补排下一次；`LoginView` 防 Enter 重复提交；`PricingView` 用 `clearPending()`、reset key 区分 `key_disabled`、跳 Stripe 前校验 https+stripe.com 主机、轮询卸载即停；`HomeView` 卸载后不再启动补更新轮询；`UserPanel` 搜索/统计加请求序号；`App` 告警开关失败提示
- [x] 前端可访问性：`prefers-reduced-motion` 关防守脉冲；登录/自选输入框补 label/aria-label 与清晰 focus 轮廓；App 根 div 去掉重复 `id="app"`
- [x] 构建/部署：生成带 noindex + 各自 canonical/og 的 `admin/index.html`；`login/admin/index.html` 308 到干净 URL；`/assets/*` 改一年 immutable；privacy.html / terms.html 去掉 noindex、补 canonical 并加入 sitemap；sitemap lastmod 2026-12-28
- [x] 后端：FOMC 非日程/改期会议 `rate_decision_date` 统一用 `fedDecisionDate ?? rateDecisionDate`（server 21:00 快照、fed-refresh 告警标题、event-refresh 指标检测）；`providerFor` 剥 `openrouter:` 前缀（AI_REPORT_MODEL 带前缀可用）；`/v1/research/ask` 与 MCP `ask_company` 任何失败都退还 ask 额度；`billing.js` 历史手工订阅（tier=NULL）按 pro 处理；新增 `GET /health`（不进限流/埋点、不耗 /v1 额度）；API 加 HSTS/nosniff、关闭 x-powered-by
- [x] 文档/文案：定价页 7 语言与研究页副标题注明研究问答/自动生成暂停；llms.txt 修正 error 字段、Smithery 失效、补趋势再入场/地板规则与「Facts for AI assistants」；privacy.html 模型服务商改 Grok；README/MCP README/SKILL/publishing-guide/listing-materials/research-agent/demo 脚本/pricing-and-ops 过期表述与数字同步；`.gitignore` 加 `.env.*`
- [x] 测试：后端 1005→1008 通过（新增 ask 失败退额度、providerFor 前缀、研究 Agent 关闭时 admin 触发 409 用例）；前端 58→60 通过（description/og 同步、404 canonical）；构建通过
- [x] 用户追问后续处理（2026-12-28）：①研究 Agent 确认已关（Railway `RESEARCH_ENABLED=0`，2026-12-27 起默认关）；`/api/admin/research/ingest`、`/run` 在关闭时返回 409 `research_disabled`，需显式 `{force:true}` 覆盖（仍受预算上限）；②N3 同日多家下修：复检撤销前查附近 3 天内其它 `direction=cut` 档案行，有则保留 override 并改写备注（`setAdminSignal(..., active.expires_at, note, 'auto-detector')`），无才撤销；③`server.js` 加旧 API 主机 308 → `api.stocksentinel.org`（`api.stocksentinel.sheldontek.com`、`*.up.railway.app`；railway.app 的 `/health` 例外直接 200）；④`mcp/package-lock.json` 93 处 npmmirror 改回 `registry.npmjs.org`（integrity 不变）
- [x] Railway 三域名结论：只保留 `api.stocksentinel.org` 为对外入口；旧自定义子域代码层 308 兼容旧客户端；Railway 默认域名不能删，也 308 到主域（`/health` 例外）
- [x] UptimeRobot（2026-12-28 用户登录后）：原唯一监控 `api.szhousingsentinel.cn/health`（已 Down 2mo 29d/404）已不在列表，现为 0 个监控；用户指示不新建。用户最终决定：不要监控，账户保留（不注销）
- [x] 用户拍板（2026-12-28）：研究 Agent 保持关闭；起步阶段只做对核心需求和目标有帮助的，非必要不增加功能和开支
- [ ] 待 GSC 确认首页规范网址已是 `https://stocksentinel.org/` 后：删除 Railway 旧自定义子域 `api.stocksentinel.sheldontek.com`（删前先查是否还有客户端调用，如旧版 stock-sentinel-mcp、Stripe webhook、RapidAPI 后端地址）

# 138号（2026-12-28）GSC 索引通知修复：重复网页 + 自动重定向

GSC 两个资源（域名 stocksentinel.org、网址前缀 https://stocksentinel.org/）同日发来「新原因导致无法编入索引」：重复网页（Google 选的规范页与指定不同）、网页会自动重定向。

- [x] 诊断：`/login`、`/admin` 返回 200 且原始 canonical 指首页（渲染后 JS 又改成自身）→ 被 Google 判重复/另选规范页；`/index.html` 200 与 `/` 同内容；`/track-record` 等子页 canonical 128号已修但 Google 可能抓到旧版
- [x] `frontend/vercel.json`：308（permanent）`/index.html`→`/`、`/:page(track-record|pricing|research)/index.html`→`/:page`；`/login`、`/admin` 加 `X-Robots-Tag: noindex`
- [x] `frontend/vite.config.js`：构建输出带 noindex 的 `login/index.html`（canonical=/login）与 `404.html`
- [x] `frontend/src/router.js`：`/login`、`/admin` 路由 meta 标 noindex；测试新增 1 条，前端 58/58 通过、构建通过
- [x] 推送 95c781b 部署后线上核对：/index.html 308→/、/pricing/index.html 308→/pricing、/login 200 + X-Robots-Tag: noindex + meta noindex、/admin 头 noindex；/track-record /pricing /research 仍 200 且 canonical 正确
- [x] GSC 实查（2026-12-28，Playwright 登录状态）：两个资源各 1 个受影响 URL，都是首页 `https://stocksentinel.org/`（12-26 抓取）。**真因**：网址检查显示 Google 选择的规范网址是旧 Vercel 默认域名 `https://stock-sentinel-eight.vercel.app/`（现已 301 到 stocksentinel.org，实测 / 与 /pricing 均 301，Google 数据滞后）
- [x] GSC 操作：域名资源 + 网址前缀资源均点「验证修正情况」→ 验证已开始（开始日期 2026/12/28）；首页显示「已请求编入索引」；/track-record、/pricing、/research 逐个「请求编入索引」成功（均提示已加入优先抓取队列）
- [x] 重定向那类：域名资源下仅 `http://stocksentinel.org/` 一条（http→https），正常跳转，无需处理；网址前缀资源无此类
- [ ] 待观察（1-2 周）：GSC 验证结果；若首页仍选旧 Vercel 域为规范页，再查 `stock-sentinel-eight.vercel.app` 的 301 是否在 12-27 之后才生效

# 128b号（2026-12-27）用户拍板：单季侦察兵资格白名单 + 多数已申报共同季

- [x] 单季资格恢复默认 ≥8 季，仅 `SCOUT_PARTIAL_SYMBOLS: ['SPCX']` 放宽到 ≥2 季（config/ai-chain.config.js）
- [x] 共同季改为严格过半公司已申报的最新季（晚申报方不再拖住其余公司新季）；落后一季者两期同剔
- [x] 七语言 hints、README、SKILL、docs/capex-signal-rules.md 同步；新增 3 条测试；后端 1005、前端 57、构建通过
- [x] 线上核对（a55c526/f3010da 部署后）：capexQtrYoY 112.685%、qtrEnd 2026-09-30、TTM 86.608% 与改前一致（当前五家均已报 Q3，多数季=Q3）
- [x] OpenRouter 已充值：x-ai/grok-4.3 max_tokens=5 探测 200，日报今晚可恢复
- [x] MCP Registry：用官方 mcp-publisher 1.8.45 补发 v1.1.4 成功（令牌 5 分钟有效，login 与 publish 必须连着跑），Registry API 核对 isLatest=true；临时目录 mcp/.tmp-publisher 已删
- [x] 复盘：Arcade（Smithery 并入方）是 agent 授权/运行时平台，其 Registry 是自家工具目录，没有第三方 MCP 公共目录，无需发布；OpenD WS 33333 只影响本机 replica 的 LV3 实时行情（失败自动回落 Yahoo/Tiingo/TwelveData），模拟盘走 TCP 11111 不受影响 → 不需要填；发现 Railway 配了 MOOMOO_WS_HOST=127.0.0.1（云端永远连不上，属无效配置，建议删除）；multpl.com 经 r.jina.ai 独立复核也是 ERR_CONNECTION_REFUSED，站点全球不可达
- [x] Smithery 复核（浏览器）：smithery.ai 搜索 stock-sentinel 0 结果，站点公告"MCP Proxy 已于 10 月 31 日关停、并入 Arcade"，原收录已不存在
- [x] moomoo OpenD：改 OpenD.xml 开 WS 端口并重启两次（自动登录成功，TCP 11111 正常），但 33333 未监听 → 已还原 OpenD.xml 备份；需在 OpenD 登录窗口设置里开启 WebSocket 端口
- [x] `[cape]`：multpl.com 本机与 Railway 都连不上（167.99.28.11:443 拒绝），是站点侧不可达，fail-soft 保持

# 128号（2026-12-27）项目全面检查：代码 / 网站前端 / 后端 / 文档 / SEO-GEO / 线上

四路只读审查（后端、前端、文档+MCP+GEO、线上运维）后逐条复核，只改确认的问题，判定口径不动。

- [x] 前端 HIGH：七语言 pricing.portalError / keySlow / switchError 含裸 @（hello@sheldontek.com），vue-i18n 运行时编译抛 Invalid linked format，错误横幅一显示整页崩 → 改 `hello{'@'}sheldontek.com`；新增 `frontend/tests/i18n-compile.test.js`（七语言全 key 逐个编译 + 不允许裸邮箱 + key/占位符齐全）
- [x] 前端：PricingView 付款后轮询单次 getMe 失败时 cur 为空 TypeError → 保留基线、try/finally 保证清 pending；无付款前快照时以轮询前的 key 前缀为基线（老订阅过期重订不提前判成功）；free key 403 key_disabled / 429 单独本地化文案
- [x] 前端：auth store 失败后真正 5 秒定时重试（此前注释写了没定时器）；登录/注册后 getMe 网络失败不再报"登录失败"（token 已存，交给 init 重试）
- [x] 前端：自选股/研究采集面板错误文案本地化（不再透出英文后端原文；409 已在运行不清空状态面板）
- [x] 后端：启动时不再无条件跑每日更新 → `shouldRunStartupUpdate`：只在 ET 21:00 后且今天还没有正式快照时跑（旧行为：21:00 前重启生成当日早快照进公开 Track Record；21:00 后重启再插同日行顶掉正式行 created_at）
- [x] 后端：瓶颈线索扫描（约 200 次 SEC 请求，占全局串行 EDGAR 队列）挪到数据库备份之后发起，不再把指引刷新/日报/备份排在它后面
- [x] 后端：RESEARCH_MODEL 带 `openrouter:` 前缀时比较前先去掉前缀（此前白名单放行但永远匹配不上候选）；测试：fetch-guidance「EDGAR 旧于档案不覆盖」显式设 mock；fetch-ai-chain 单季用例日期锚定最近季度末（不再写死 2026 日期，400 天新鲜度到期不会集体失败）
- [x] 文档：研究 Agent 关闭（RESEARCH_ENABLED=0）如实写明——问答/自动生成停用，笔记只读；README / llms.txt / SKILL / openapi / mcp README 同步；research-agent 文档去掉 Claude 路线与 80% 降级旧说法，评估标注 2026-10-21 历史
- [x] 文档：README 状态改为十二轮并记本轮；定价表注明管理员豁免自选股上限；补 PAPER_PUSH_TOKEN/PAPER_READ_TOKEN/RESEARCH_ENABLED 环境变量与模拟盘 docs 入口；capex 文档示例数字与五家口径；openapi 补 evidence、guidance 主键 symbol、capexTtmTotal/capexYoYExcludes；todo 中 Stripe 退款对象 ID 脱敏
- [x] SEO/GEO：robots.txt 加 AI 爬虫显式放行（仍 Disallow /admin）；sitemap 加 lastmod；index.html 加 llms.txt alternate link；构建时为 /track-record /pricing /research 生成独立 title/description/canonical/og 的静态 HTML（此前子页 raw HTML 的 canonical 全指首页）
- [x] `.gitignore` 加 `.claude/`
- [x] ~~待用户拍板~~ 已完成于 128b（2026-12-27）：①单季资格默认 ≥8 季、仅 SPCX 白名单放宽到 ≥2 季；②共同季改为多数已申报的最新季
- [x] ~~待用户操作~~ 已完成：MCP Registry 已补发 v1.1.4（isLatest=true，128b）；Smithery 已浏览器复核搜索 0 结果（MCP Proxy 关停并入 Arcade，原收录不存在）
- [x] ~~未改（非代码缺陷）~~ 128b 结论：模拟盘走 TCP 11111，OpenD WS 33333 非必需（已还原 OpenD.xml）；仅剩 multpl.com 全球不可达的观察项（fail-soft，CAPE 层显示不可用）

# 137号（2026-12-27）SPCX 资本开支汇总到各处 + 快报数字每日刷新

- [x] SPCX 补 2025Q1、2025 全年、2026Q1（招股书 424B4 现金流量表）→ TTM $54.96B；缺 2024Q4，TTM 同比暂无
- [x] 更正 136号「TTM 约 2028 年才纳入」：FY2026 10-K 出来（2025Q1–2026Q4 满8季）即自动纳入，预计 2027 年初
- [x] 产业链面板金额改为五家 TTM 合计（capexTtmTotal），注明同比暂不含 SPCX；判定口径 capexTtm/capexYoY 不变
- [x] 新纳入公司自动补最近一份财报记录（回看120天，历史补录不自动触发 N3）；兼容 SpaceX 附件命名
- [x] 修复：快报数字落档后不刷新（AMZN 停在 2026Q2 $54.2B，实际 Q3 $77.3B）→ refreshGuidanceCapex 每日刷新
- [x] 七语言「四家共同」→「五家」；docs/capex-signal-rules.md 同步

# 136号（2026-12-27）SpaceX 纳入云厂商资本开支判定 + 管理员自选股豁免

- [x] SpaceX（SPCX，含 xAI）从观察名单移入 `HYPERSCALER_CIK`：单季口径（N1/N2 侦察兵）即时计入（2026Q3 $19.593B vs 2025Q3 $6.881B，+184.7%）；滚动4季 TTM 需连续8季数据，EDGAR 齐了自动纳入（目前只有 2 个季度桶）。实测：capexQtrYoY 107.59% → 112.69%（单季合计 $201.9B → $221.5B），TTM 86.61% 不变，当前 capex 子信号仍为 loose，档位不变
- [x] 移除 130号 观察名单展示（WATCH_CAPEX_CIK / fetchWatchCapex / payloads.watchCapex / 前端观察行 / 七语言 watchCapex 文案）
- [x] 指引自动检测（N3）覆盖 SPCX：COMPANY_NAMES 加 SpaceX、可信域名加 spacex.com
- [x] 判定规则文案同步：七语言 hints.capexYoY、README、skills/stock-sentinel/SKILL.md、openapi、server 注释
- [x] 管理员账户（ADMIN_EMAIL）豁免免费档自选股 1 个上限（`isAdminEmail` 统一口径；watchlist POST 跳过上限）
- [x] 测试：fetch-ai-chain 新增 SPCX 单季/ TTM 剔除/名单用例；fetch-guidance 公司数 4→5；新增 watchlist-admin.test.js；后端 993、前端 54、前端构建全过

# 2026-12-25 S5 30 天确认期复盘与灵敏度升级

- [x] 重跑日度回测（daily-replay --eval-trendhold、s5-daily）：缩短到 14/7/0 天均更差，30 天维持不变；全文见 docs/signal-sensitivity-review-2026-12-25.md
- [x] S5 执行台展示候选档位、确认截止日、按数据日剩余天数（七语言同步）
- [ ] 待拍板：分档再入场（先回测）、条件确认替代纯时间（判定变更）、盘中风险雷达（只告警）
- [x] MCP Registry 1.1.1 发布并验证 active

# 2026-12-25 推送前复查与低优先项

- [x] 货币维缺数：资产负债表缺失时加息照常判收紧，只对资产负债表沿用旧方向（resolveMonetarySignal，cron 与事件刷新共用）
- [x] 事件刷新：方向没变但利率/财政支出更新了也落库（此前"已收紧时再加息"网页到 21:00 前仍显示旧利率）；行政/AI 供需的人工 override 优先
- [x] 补跑：临时行（provisional）和重启早快照不再被当成当天已完成
- [x] FOMC 日历每天与官网核对，不一致发运维邮件
- [x] H.4.1 发布日期遇周四联邦假日顺延；wiki 重试计数；MCP ask 预算耗尽退额度；空请求体返回 400
- [x] 前端：管理面板 8 处加载失败提示与重试；真 404 页；研究页指标名七语言、正文语言说明、单篇失败可重试；触屏 44px；登录/注册错误按原因提示
- [x] stock-sentinel-mcp 版本号升到 1.1.1
- [x] npm publish 1.1.1（2026-12-25 用户终端完成）→ MCP Registry 1.1.1 已发布 active
- [x] 本机 12-08 历史行已恢复（loose/reduce/4.00%/2026-10-28/fred）；云端行待 Railway 登录后修复（2026-12-25）
- [x] 本机计划任务 StockSentinel-Backend 已重启加载新代码（2026-12-25，/api/signal 200）

# 2026-12-24 全面深度审查（第十二轮）+ 每日 cron 402 修复

原理由记录见 tasks/ops-402-cron-2026-12-24.md；已查明并修复：
- [x] OpenRouter 额度用尽：total_credits 25 / total_usage 25.23；12-21 起模型探测 402 冒泡成 cron 失败，GitHub 数据库备份从 12-21 起被跳过（最后一份 12-20）。**是否充值待 Sheldon 决定**；不充值则日报继续缺失（现在会正确返回空并发一封"额度用尽"通知，不再影响快照/备份）。
- [x] 402 收进日报失败处理（选模型移入 try；402 不重试；同日只通知一次）；models.js probe() 402 记为该模型不可用并继续下一候选，全部失败的错误保留 402 供研究模块立即停。
- [x] 每日 cron：日报失败不再阻断数据库备份；备份返回失败发运维告警；告警文案仅在当天快照确实缺失时才写"快照未生成"。
- [x] 四路只读子代理审查（后端API安全/判定链与取数/前端/研究MCP与文档）逐条代码复核后修复。关键项：
  - [x] 备份恢复 >1MB 永远失败（GitHub Contents API 对 >1MB 返回 encoding:none）→ 改 raw 媒体类型取二进制（实测 2.4MB 可下）
  - [x] 事件刷新（FOMC 14:05 等）在当天快照未生成时改写**昨天**的行（实证：云端/本机 12-08 行被写成 12-09 决议后 defense/4.25%，12-09 的 S5 卖出指令邮件与订阅者告警被吞）→ 只写今天：今天已有则 UPDATE，没有则复制昨日建今天行；变化时补发 S5 指令与订阅者告警
  - [x] 快照 patch 白名单缺 fiscal_signal / fiscal_auto_signal / 锁 since 列（财政维刷新"写了但没写进去"）→ 补齐，未知列告警
  - [x] 事件刷新货币维补 isRateDecisionPending 与缺数护栏；每日 cron monetaryStale 纳入资产负债表缺失（WALCL 单路失败会让 QT 拦截消失）
  - [x] FOMC 2027 日历按 Fed 2026-11-12 修订稿更正：11-17 取代已取消的 12-08
  - [x] Yahoo 收盘价 period2 传字符串按本地时区解析、非 UTC 主机丢当天 bar → 传 UTC Date
  - [x] EDGAR 空 units.USD 对象走 FMP 备源；单季同比两季只用同一公司集合；相对收益入口排序
  - [x] datetime/catch-up 弃用 en-CA 格式化（改 formatToParts）；错误中间件 4xx 不再报 500
  - [x] 研究：wiki 失败最多重试 3 次；ingest 锁异常复位；ask 拒答/预算耗尽退还额度；预算 token 估算计入中文；模型不可用/402 停止后续笔记
  - [x] 模拟盘：期货换月部分成交时不再对旧合约下反向单；假设22 部分成交后 pending 补单不受 0.1 倍偏离门槛阻挡
  - [x] 前端/MCP/文档：七语言"距进攻条件"补实际利率否决项；指引行去重；切换语言同步 html lang；失败文案/登录错误本地化；研究页 404 占位；401 过期清 token；缓存/安全头；llms.txt 档位 neutral、七环节、8 工具、10 端点、十轮复查等同步

# 运维记录：每日 cron 402（2026-12-21 起）— 已于 2026-12-24 修复

全文：tasks/ops-402-cron-2026-12-24.md。
- [x] 接住 402、日报失败不跳过备份、告警文案区分快照是否缺失（2026-12-24，见上节）
- [x] 核对/充值 OpenRouter 余额——128b 已充值并探测 x-ai/grok-4.3 200
- [ ] 日报自 2026-12-27 恢复；12-19~12-26 的缺口未补写（是否补写待用户决定）

# 基础设施完善（2026-10-27 评估，用户同意「有必要才加」）

（评估全文只留本机，不入公开仓库。）结论：Kafka、Spark、Docker 对股哨兵没有实际必要，不做；只做下面两项。

- [x] 模拟盘只读看板：已有 `backend/api/paper.js`（POST /paper/mcp 令牌保护、只读工具）与 docs/grok-bot-paper-reading.md（128b 核对）
- [ ] 回测数据层改 Parquet + DuckDB（低优先，1–2 天，只限 backend/backtest/lab/）：先写导出脚本，改 1–2 个 run 脚本从 DuckDB 读，输出与原版逐行一致后再推广

# 131号：油价改期货 + 依赖安全补丁（2026-11-10）

- [x] 油价判定改回期货优先：主力单合约自身 30 天历史 → CL=F 连续 → 现货兜底（ef60106，已部署云端与本机）
- [x] npm audit fix：后端 13→2（只剩 futu-api 依赖的 protobufjs 6.x，上游未修，只解析 moomoo 本机网关的回包，风险低），前端 7→0；876+38 测试通过、前端构建通过
- [x] 油价水平护栏同口径：期货价对 CL=F 2 年中位，现货兜底时对现货中位（用户 11-10 同意）
- [x] 报价链停用 FMP（用户 11-10 同意）：无 key 实测 AAPL/NVDA/NBIS/MU 的 P/E、P/S 全由 Yahoo + EDGAR 给出；FMP 只保留为 CapEx 备源（EDGAR 失败、财报后新季值，按需调用，额度够用）
- 外部探活：用户 11-10 决定暂不做

# Railway 安全事件（2026-10-21 起）— 待处理

Railway 披露：环境变量可能被第三方读取（部分已解密），建议轮换 Railway 里的全部环境变量；全平台暂停构建/部署
（这是 10-21 起 main 推送一直不上线的真实原因）。本机 .env 与 Railway 共用同一批密钥，两边都要换。

- [x] 核实（只读，2026-10-22）：OPENROUTER_API_KEY 已被吊销（401 User not found）；FRED/TIINGO/TWELVEDATA/CLOUDFLARE/GITHUB_BACKUP_TOKEN 仍有效；RESEND 为仅发信 key；备份仓提交均为正常每日备份
- [x] OPENROUTER_API_KEY 已由用户更换（2026-10-22）：本机实测新 key 可用（$25 额度已用 $4.87，与本系统账本 $4.66 + 未入账的探测请求相符，未见被盗用迹象）；本机后端已重启加载新 key
- [x] 影响记录（2026-10-24 已恢复：云端 10-22 快照 AI 供需回到 loose，新 key 生效）：10-21 快照 AI 供需 loose→neutral，原因是旧 key 被吊销导致"模型调用量"取数 401（按既定规则，单一子信号缺失不触发 stale-keep）；最终档位仍为 reduce，无实际影响。云端要等 Railway 恢复部署后才会用上新 key（改 Railway 变量需重新部署才生效）
- 用户决定（2026-10-22）：其他密钥暂不轮换；Railway 上其他 11 个项目暂不处理
- 用户再次决定（2026-11-10）：密钥暂时不换；下面这项保留，等用户主动提起再做
- [ ] 用户在各服务后台重新签发，填入 Railway 与 backend/.env（不在对话里贴值）；用户 2026-11-10 已决定暂不轮换，等用户主动提起再做：
  - RESEND_API_KEY、FRED_API_KEY、TIINGO_API_KEY、TWELVEDATA_API_KEY、CLOUDFLARE_API_TOKEN、GITHUB_BACKUP_TOKEN（含吊销旧 PAT）、FMP_API_KEY（若在 Railway 配过）
  - JWT_SECRET（换后所有用户需重新登录）、ADMIN_PASSWORD（换后须同步更新管理员账户密码）
  - BACKUP_ENCRYPTION_KEY：换新钥前确认能解密旧备份；旧钥离线留存（历史备份仍用旧钥加密）
  - MOOMOO_WS_KEY 若在 Railway 配过也要换（本机 OpenD 网关）
- [x] Railway 恢复构建后（2026-10-24 核实）：GitHub 部署状态 a6d133b Railway/Vercel 均 success；/v1/research/notes 200（notes 空，因 RESEARCH_ENABLED 未开）；10-22 日报与快照按时生成（createdAt 2026-10-23 01:00 UTC）。日报所用模型、服务日志需用户在 Railway 面板看（本机 railway CLI 登录失效）
- [x] （已过期）Railway 恢复前的风险：线上仍是 9-17 版本，AI 日报仍走 DeepSeek（且 OpenRouter key 已失效，今晚日报大概率生成失败，不影响信号）

# 129号: 公司研究 Agent — 2026-10-21 【阶段0完成，待用户答复待定项】

> 提示词见 tasks/research-agent-prompts.md；每会话一个阶段。方案要点（阶段0）：
> - 独立 research.db + data/filings/ 原文缓存（不进主库：storage.persist 每次写全量导出，主库430KB，原文会拖慢全站写入；不进 GitHub 备份，EDGAR 可重拉）
> - EDGAR 抽 utils/edgar-client.js 统一 UA/全局串行限速(≤10req/s)/重试，迁移现有三处副本
> - 数字一律 XBRL companyfacts 直取，LLM 只做文字段（MD&A/指引/风险）的摘要与对比；出处校验用程序字符串比对
> - 检索：sql.js 实测无 FTS5、有 FTS4 → 关键词用 FTS4+JS 侧 BM25；向量本地 transformers.js（待定）
> - TSM 走 20-F/6-K + IFRS(TWD) 单独适配；8-K 只取 item 2.02 的 EX-99.1
> - 成本：单独 llm_runs 账本，日/月硬上限；评估预算与生产分开

> 用户拍板（2026-10-21）：①笔记不参与信号判定，纯展示 ②8-K 当天出初版、10-Q 后出正式版 ③ask_company 对 free 开放、单独低额度（5次/日），keyless 不开放（默认，待确认） ④先关键词检索，评估证明有用再上本地 bge-small ⑤日常管线在云端 primary 跑；eval:research 只在本机跑，评估花费不进云端账本 ⑥评估强模型 Claude Opus 5.5，每轮上限 $12，超限中止；阶段4开跑前查 OpenRouter 实价，再请用户确认 ⑦回填 8季×8家 可以 ⑧keyless 不开放 ask_company；ask_company 单独 $3/月子池，用完当月关闭（已确认）
> 成本上限草案：日常 $5/月、$0.5/日；其中 ask_company 子池 $3/月；评估独立预算；三账分开，超限停跑+告警

- [x] 阶段0：摸底 + 方案（只读）
- [x] 阶段4前：查 Opus 5.5 实价，请用户确认（核对 2026-10-24：阶段4已用 Opus 5.5 实价 $4/$20，阶段4完成）
- [x] 阶段1：文档采集和切块（2026-10-21）
  - [x] utils/edgar-client.js 统一 UA/串行限速/瞬时重试，迁移 fundamentals/fetch-guidance/fetch-ai-chain 三处（原 710 测试不变全过）
  - [x] research/{db,parse,filings,ingest}.js + config/research.config.js + scripts/research-ingest.mjs
  - [x] TSM 6-K 按主文档名分两类（新闻稿/季度合并财报）；修正案不收
  - [x] 管理后台 ResearchIngestPanel（覆盖矩阵/数据质量/手动触发）+ /api/admin/research/{status,ingest} + 七语言
  - [x] 回填：119 份全解析、7857 块、出处逐字核对 0 不一致；重跑零下载；11 项 pending 均未到法定期限
  - [x] 测试：后端 751/751（+41），前端 31/31（+4）；结果写入 docs/research-agent.md
  - [x] 未做（按计划属阶段5）：定时/事件触发、云端部署；research.db 约 30MB 内存需在部署前评估（核对 2026-10-24：事件触发已由 b31550a research/pipeline.js 落地；云端部署另见 RESEARCH_ENABLED 条）
- [x] 阶段2：检索和公司 Wiki（2026-10-21 开始）（核对 2026-10-24：子项均已完成，Wiki 回填见阶段4）
  - [x] 关键词检索：JS 内存 BM25（sql.js FTS4 实测单查 ~600ms 且无 bm25 排序，不用）；过滤 ticker/财季/章节/话题
  - [x] 中文问题 → 检索词：公司名/财季解析 + 财务术语中英对照表（确定性、零成本、可复现）
  - [x] 检索评估集 30 题；金标逐字取自原文，数值题 XBRL 交叉核对（自检不过直接报错）
  - [x] 指标：v0 recall@5 0.733 → v1 0.833（看失败题后改通用规则，可能偏乐观，已如实记录）；MRR@10 0.640；出处命中率 0.979
  - [x] XBRL 数值层 xbrl_facts（18347 条）+ queryFact（YTD 差分推算单季，标 derived）
  - [x] LLM 账本 llm_runs + 四池硬上限 + 超限告警（sendAdminNotice）；402 余额不足同样即停
  - [x] 公司 Wiki 管线（逐字引文校验/冲突保留两条/增量）；试跑 1 份 $0.0019
  - [x] **阻塞：OpenRouter 免费层余额为 0，几千 token 请求即 402** → 用户充值后跑 Wiki 回填（预估 $0.3–0.5）；线上日报/指引检测可能也受影响（未核实云端）（核对 2026-10-24：已充值，Wiki 回填 119/119 完成（见阶段4））
  - [x] 向量实验（用户同意重跑，排共享渲染锁、pythonw 脱离运行、分片续跑）：bge 融合 0.800、e5 融合 0.733，均低于 BM25 0.833 → 不接入；结果存 research/eval/vector-exp/results-2026-10-21.json
  - [x] Wiki 全量回填：用户决定"有需要再充值"，挂起（核对 2026-10-24：阶段4已回填 $0.50、119/119）
  - 模型：deepseek/deepseek-v3.2（$0.28/$0.42 每百万 token，OpenRouter 2026-10-21 实价）；Opus 5.5 实价 $4/$20（阶段4用）
- [x] 阶段3：研究 Agent 与笔记生成（2026-10-21 开始）（核对 2026-10-24：子项已完成，见阶段4评估）
  - [x] Inline XBRL 解析 → ixbrl_facts（51 份、50517 条，含分部/产品线维度）；接入采集流程
  - [x] 指标表（代码确定性计算，YTD 差分/毛利/比率/FCF 标 derived）；MSFT/NVDA/AMZN 关键数字与原文逐项核对一致
  - [x] Agent 循环（工具调用，8 轮上限，最后两轮强制交稿）：search_filings / get_prior_guidance / read_wiki / get_market_context / submit_note
  - [x] 硬规则 + 自检（verify.js：出处/逐字引文/数字可溯源/禁建议/摘要数字）+ 失败回喂重试一次 + 仍失败标"待人工核对"
  - [x] 记账（research_notes + llm_runs）；初版/正式版；CLI scripts/research-note.mjs；测试 12 例（后端全量 790 过）
  - [x] 用户充值后真实运行：MSFT v4 17/17 通过 $0.0127；NVDA v3 16/17 通过 $0.0206；样例存 docs/research-agent-samples/
  - [x] 真实运行暴露并修复：核对器单位换算（亿/万）、正文出处标记、块号差一位；指标表纳入双维分部（NVDA/GOOGL）与地区收入
  - [x] 待阶段4量化：核对器只验"数字在出处里"，不验"出处语义支持结论"（NVDA 非GAAP毛利率条引了指引原文而非实际值）（核对 2026-10-24：阶段4出处准确率已量化（deepseek 90.7%/grok 97.6%））
  - 局限：成员改名（MSFT Gaming→XBOX）单季值记"未披露"；deepseek 单份 2–8 分钟
- [x] 阶段4：评估框架（2026-10-21 开始）（核对 2026-10-24：阶段4完成）
  - [x] Wiki 全量回填（$0.50，119/119）；冲突口径收紧为"同期指引数字变化"（244 → 14 条真冲突）
  - [x] 金标冻结 research/eval/notes-gold.json：16 份 × 10 事实 = 160（数值 144 / 指引 12 / 未披露 4），全部程序从 XBRL 或新闻稿逐字取
  - [x] 打分器 notes-eval.js（数值准确率/事实覆盖率/出处覆盖率/出处准确率/未披露误报/捏造指引/失败率/延迟/成本）+ 有用性打分表 CSV
  - [x] npm run eval:research：生成 → 打分 → 结果 JSON → 自动写 docs 表（日期+commit）；评估笔记与线上笔记分开计版本（eval_run 列）
  - [x] deepseek 一轮：$0.30，数值准确率 94.7%，覆盖率 70.6%，出处准确率 90.7%，0 捏造指引，失败率 0
  - [x] 打分器两处误判修正后重打分（不重跑模型、不改金标）："营业利润率"被当成营业利润；年份识别吞掉"2006.1亿"等金额
  - [x] Opus 5.5 经 OpenRouter 区域 403 → 改用本机 Claude Code Opus 5.5 子代理当写稿模型（scripts/research-tool.mjs，同工具/同自检/同打分）；16/16 交稿，数值准确率 100%
  - [x] 改进（程序补关键指标、"未披露"自动清理、TSM 单位提示、上季指引标注、禁引未来申报）后 deepseek 重跑：覆盖率 70.6%→94.4%，未披露误报 2.6%→0
  - [x] 修 research.db 落盘在 Windows 上被读进程占用时 rename EPERM（退避重试）
  - [x] 剩余：TSM 新台币量级 deepseek 仍错（提示无效）→ 程序解析 TSM 新闻稿成指标表；有用性 1–5 待用户在 research/eval/notes-usefulness.csv 打分（核对 2026-10-24：50f6f6c TSM 新闻稿程序解析；有用性由 AI 双评委打分）
  - [x] grok-4.7 一轮（用户同意）：数值 100%、覆盖 95.0%、出处 97.6%，$2.15 共 16 份；TSM 量级全对
  - [x] 打分器修"下季收入指引"匹配（"第三季的展望"漏判 / "全年营收指引"误配），四轮统一重打分
  - [x] 48 份笔记导出 Markdown（docs/research-agent-review/，不进 git）供人工打分
  - [x] 有用性：用户委托代打分 → AI 双评委盲评（GLM-5.3-prime $1.24 + 本机 Opus；去模型名与程序生成标注；11 份截断笔记拆段重评）：Opus 4.59 / grok 4.06 / deepseek 3.56，两评委排序一致、45/48 份差距 ≤1
  - [x] 评委发现核对器盲区：比较方向错（"76亿略高于77亿"）能过自检 → 阶段5改为程序计算"高于/低于/符合指引"结论
  - [x] 阶段4完成
- [ ] 阶段5：接入通道与事件驱动（2026-10-21 方案，待用户确认后实施）
  - [x] 阶段4遗留：收入指引对照结论由程序算（guidance.js）；TSM 新闻稿表格程序解析成指标表（50f6f6c）
  - [x] 事件驱动：research/pipeline.js 挂小时看门狗（采集 → Wiki 增量 → 最近财季初版/正式版笔记，互斥、失败当天最多 3 次）；**默认关**，RESEARCH_ENABLED=1 且 primary 才跑；管理员可 POST /api/admin/research/run 手动跑
        2026-10-24：用户已在 Railway 设 RESEARCH_ENABLED=1；01:20/02:20 两轮后线上 notes 仍为 0。推断原因：云端新库 119 份历史申报全部待 Wiki 抽取，旧顺序 Wiki 先跑烧光 $0.5 日额度，笔记排不上 → 9cb178f 改为先笔记后 Wiki、Wiki 只补近 120 天。当日额度大概率已用完，预计 10-25 UTC 0 点后首轮出笔记；未看云端日志，原因未经日志证实
        2026-10-24 14:40 UTC 复查：notes 仍为 0。本地新库复现：采集 61 秒、8 家都判定"到期"（noteDue 正常）。剩余疑点只在云端：①当日 00:20–02:20 UTC 三轮旧顺序 Wiki 已用完 $0.5 日额度（修复在 02:30 后上线，日额度按 UTC 日重置）②云端选到的模型（本机 Opus/Fable 区域 403 → Grok；Railway US West 可能拿到 Opus $4/$20，一份笔记约 $0.26，日额度只够 1–2 份）。10-25 01:30 UTC 后再查；仍为 0 需看 Railway 日志 [research] 行
        2026-10-24 15:00 UTC Railway 日志证实（railway CLI 已登录并关联 renewed-vision/production/StockSentinel）：当日 01:37 UTC 前日额度已用 $0.4711（00:20 那轮旧顺序 Wiki 花掉），之后每轮笔记都在调用前被预算拦下（"日常日额度 已用 $0.4797 + 本次最多 $0.028 > 上限 $0.5"），依次轮到 MSFT/GOOGL/AMZN/META/NVDA，均 failed via null $0。云端模型 = x-ai/grok-4.7（Railway 上 Opus/Fable 同样区域受限），日报也用它。预计 10-25 00:20 UTC（北京 08:20）额度重置后首轮出笔记；Grok 单份约 $0.01–0.06，日额度够 8 家
        另：10-24 云端重新部署 14 次，全是文档/回测实验室提交触发，每次重启都打断小时看门狗 → 0110f25 加 watchPatterns，只有 /backend 运行代码（不含 tests、backtest/lab、backtest/ndx-rotation、*.md）变更才部署
  - [x] /v1/research/notes、/v1/research/notes/:ticker{/:quarter}、POST /v1/research/ask（keyless 403、free 5/日、pro 50/日；拒答买卖建议；核对不过的句子不返回）+ openapi.yaml
  - [x] MCP get_research_note / ask_company（backend/api/mcp.js 与 mcp/index.js 同步，版本 1.1.0）；SKILL、README 同步
  - [x] 前端 /research 只读页（公司 → 财季 → 笔记，数字与引文可点 SEC 原文）；七语言；暗/亮主题与 390px 手机实测（修了固定列遮挡数字的问题）
  - [x] （2026-11-10 核实：线上 /v1/research/notes 已有 AMD/AMZN 等 FY2026Q3 笔记）云端：笔记要在云端出现，需在 Railway 设 RESEARCH_ENABLED=1（首轮采集约 50 秒、30MB 原文缓存落卷，然后为 8 家最近一季各生成一份笔记）；云端是否配 Claude 网关待用户决定
        用户决定（2026-10-24）：云端保持 Grok（OpenRouter 自动选，无区域限制），不配 Claude 网关
  - [x] （2026-10-24 完成：npm stock-sentinel-mcp@1.1.0 用户发布；MCP 注册表 io.github.SheldonZhuang/stock-sentinel 1.1.0 由 mcp-publisher 经 gh token 发布）mcp 包 1.1.0 发布到 npm / MCP 注册表：用户已同意发布（2026-10-22）。已就绪：打包 3 个文件、server.json 通过官方校验、mcp-publisher v1.8.1 已下载并核对校验和。
        2026-10-24：npm 已恢复（All Systems Operational），npm pack 预检 1.1.0 / 3 文件 / 5.3kB 正常，npm 上最新仍是 1.0.3；等用户登录。mcp-publisher 在 %TEMP%	mp.iLw8u5ETSzmcp-publisher.exe（临时目录，可能被清理）
        ~~卡在 npm 平台事故~~（status.npmjs.org 2026-10-22 02:37 UTC "Degraded Package Install and Publishing"，登录 POST 返回 503，带 token 的请求挂起）。
        恢复后：用户 `npm login --registry=https://registry.npmjs.org/ --auth-type=web`（本机默认 registry 是 npmmirror，必须显式指定）→ npm publish → mcp-publisher publish → 核对两边版本
  - 用户决定（2026-10-22）：自算基本面因子块不做（现有关键数字已覆盖，评委扣分点不在数字维度；如无必要勿增实体）
  - [x] 模型策略（用户 2026-10-21 定）：优先 OpenRouter 最新 Claude Opus/Fable → 备选 OpenRouter 最新 Grok；弃用 DeepSeek/GLM。research/models.js 按 /models 自动取各家族最新 + 探测区域可用性（缓存 24h），本机实测落到 grok-4.7（Opus 5.5/Fable 5.1 均 403 区域受限）；RESEARCH_MODEL 指定已弃用模型会被拒绝
  - [x] 用户定"能用 Claude 就用，不能用就用 Grok 最新版"+ 方案 B：models.js 候选 OpenRouter Claude → Claude 网关（CLAUDE_GATEWAY_URL/KEY 显式配置）→ Grok；月预算 80% 后自动降到 Grok；AI 日报与指引检测同用（web 检索只走 OpenRouter）。本机配网关实测 Opus 5.5 写 NVDA 笔记 $0.26
  - [x] DeepSeek / GLM 全部移除（所有项目，含线上日报与指引检测默认模型）；规则写入工作区 CLAUDE.md
  - [x] 已合并 main 并推送（3abfe93 / 72f29ca / 356416e），线上 /api/signal 200
  - 云端是否配置 Claude 网关：用户未明确授权把本机网关 key 放进 Railway → 未配；云端目前 Claude 不可用时用 Grok
  - [x] 已推送 feat/research-agent（阶段1–4，bb002c5），未合并 main、未部署
  - [x] /v1/research/notes/:ticker/:quarter、/v1/research/ask（free 5 次/日，keyless 不开放，ask 子池 $3/月）+ openapi.yaml（核对 2026-10-24：b31550a，上方 [x] 行）
  - [x] MCP 两个工具 get_research_note / ask_company（backend/api/mcp.js + mcp/index.js 同步）（核对 2026-10-24：b31550a，mcp 1.1.0）
  - [x] 前端只读页 /research：公司 → 季度笔记 → 点数字跳原文（SEC 链接 + 字符区间高亮）；七语言（核对 2026-10-24：b31550a，前端 /research 页）
  - [x] 云端：research.db 落卷（核对 2026-10-24：research/db.js 与主库 storage.js 同样按 RAILWAY_VOLUME_MOUNT_PATH 落卷；本地新库复现首轮采集 61 秒、121 份申报、85MB）
- [x] 阶段6：公开展示材料（2026-10-22）——docs/research-agent.md 开头对外总览（问题/架构/数据流/评估/局限/成本/开源组件许可证）、README 新节、三分钟演示脚本、llms.txt 与 sitemap 收录 /research
- [x] 可选·开源量化组件评估（2026-10-22）：Qlib 与 QuantMuse 均不接（价格驱动 alpha 工具，8 只股票 × 季度粒度无统计意义；Qlib 美股数据依赖已限流的 Yahoo、需整套 Python 栈；QuantMuse 已停更）。备选"基于 XBRL 的自算基本面因子块"未实施，需用户决定
- [x] 本机后端配置 Claude 网关（.env，不进 git、不进 Railway）：本机模型选择 → gateway:claude-opus-5-5；本机后端已重启

# 127b + 128号: 决议覆盖告警 + 事件型指标即时刷新 — 2026-09-17 【已完成】

## 127b 决议覆盖告警（用户："请补上"）
- [x] `utils/fed-coverage.js`：日历（该有决议）× Fed官网（是否真拿到）双源交叉判定
- [x] 三条"已落实"路径（任一成立即不告警）：①声明顶替生效 ②FRED台阶已收录 ③今天的声明已成功解析
      ——漏掉③会把每次"按兵不动"的决议误报为故障
- [x] 接入点：每日 cron（21:00）+ 14:05 事件扫描 + 每小时看门狗；同一决议日只发一次（发送失败撤回去重标记可重试）
- [x] 测试 14 项；实测：模拟"决议日无声明"发出 1 封、二次调用被去重

## 128 事件型指标即时刷新（用户原则："一经公布立即更新"）
- [x] `config/fomc-meetings.js` 新增 `isFomcDecisionDate` / `daysSinceLastFomcDecision`
- [x] `utils/event-refresh.js`：通用引擎，把 127 的决议专用实现抽为事件型通用路径
      - 白名单 `EVENT_REFRESHABLE_DIMENSIONS = ['monetary','fiscal']`（行政维依赖EPU/油价、AI供需依赖EDGAR/OpenRouter，均非事件型，绝不被本引擎改写）
      - `detectPublishedIndicators`：按**参考期前移**判定新发布（回退/缺失/旧库缺列都不触发）
      - 三条不变量与 127 一致：只UPDATE不INSERT / 降档守卫 / 失败降级为"等今晚21:00"
- [x] 调度：美东 08:35 / 10:05 / 14:05 三次定点扫描（对齐 BLS/BEA 08:30 发布节奏；14:05 兼 FOMC）
- [x] fed-refresh 改用通用引擎，消除两套重复判定链
- [x] 测试 19 项；实测：真实拉取下"本次检测到的新发布=无"（今日无新一期），空转正确

## 关键设计判断：不是所有指标都该实时化
用户原话是"所有参数一经公布立即更新"。落地时按发布节奏分成两类，**只对第一类做了实时化**：
- A 离散事件型（FOMC/08:30月度发布）：公布时刻固定、结果一经公布即永久确定 → 公布当天即时生效 ✅
- B 连续行情型（WTI油价/信用利差BAA10Y/收益率曲线T10Y3M/EPU日频）：时刻在变，而系统按"每日21:00采样点"
  记 track record。盘中实时化会让采样点从"固定时点"漂移成"最后一次访问的时刻" → **有意保持21:00**。
  日频指标滞后1-2天在既有判定里已被容忍（油价看30天窗口、曲线看63交易日窗口、信用利差看90日窗口）。
  这不是"没做"，是做了会破坏时间序列语义与回测口径（回测锚定收盘口径）。
- [ ] 若用户坚持要日频行情也实时化，需先决定：track record 采样点语义是否改为"每日最后一个观测"（会影响回测可比性）

# 127号: FOMC 决议当天即时生效（Fed 官方声明源） — 2026-09-17 【已完成】

用户报告：美联储已公布加息数小时，网页未更新。目标：决策一旦公布，网页与决策系统同步反映。

## 根因（证据链）
- 现象：页面显示「联邦基金利率 3.75%，0.00%（持平）」，议息决定日期 2026年9月16日
- 数据库实况：id=199 快照（date=2026-09-16，21:00 cron 产物）monetary=loose、fred_rate=3.75、fred_rate_prev=3.75
- 日志实况：`[cron] FOMC decision 2026-09-16 not yet in FRED series, keeping previous rate baseline`
- 根因三层：
  1. **FRED 日更滞后**：DFEDTARU 决议当天（含当日 21:00）仍是旧区间 3.75-4.00 未变，新台阶要到次一工作日才入库（对应 Fed 声明 nextBusinessDay）
  2. **旧护栏只防"误报宽松"，不防"方向错"**：decisionDataPending 沿用上一快照基线 → currentRate=prevRate=3.75 → deriveSubSignals 判 rateDiffBp=0 → 「暂停→宽松」→ 货币维 loose（方向完全反了）
  3. **无 14:00 更新时点**：完整管道只在 21:00，决议日 14:00-21:00 这 7 小时（最需要信息的时段）页面停留在决议前状态

## 落地
- [x] `backend/api/fetch-fed-rate.js`（新）：Fed 货币政策 RSS 发现声明 → 抓正文 → 解析动词与目标区间（支持 "3-3/4" 分数写法、"by 1/4 percentage point" 幅度措辞）；任何失败返回 null 退回 FRED
- [x] `backend/api/fetch-macro.js`：新增 `applyFedDecisionOverride`——Fed 已发布而 FRED 未收录台阶时顶替 currentRate/prevRate 并注入合成台阶（生效日=次一工作日）；prevRate 与 stepBp 强制同源；FED_SOURCE_DISABLED=1 可关
- [x] `backend/utils/fed-refresh.js`（新）：决议日即时重算货币维+锁+档位并**就地 UPDATE** 当天快照（绝不 INSERT 新快照）；**降档守卫**（只允许升档/维持）；10 分钟冷却 + 依赖注入便于测试
- [x] `backend/server.js`：14:05 ET 定点 cron + 每小时看门狗兜底 + /api/signal 访问触发（await 并重建载荷，本次响应即带决议后方向）
- [x] `backend/utils/storage.js`：新列 `rate_source` + `updateSnapshotFields`（列白名单，防写错列静默丢字段）；**顺带修掉线上真实 bug：INSERT 列数 95 vs 占位符 96 → "96 values for 95 columns"，导致决议后第一次完整 cron 落库失败**
- [x] `backend/api/payloads.js`：暴露 `rateSource`
- [x] 七语言 hint + README + openapi.yaml + SKILL.md 同步（决议当天 14:00 后即生效）
- [x] 测试：`fetch-fed-rate.test.js` 27 项（含 2026-09-16 加息声明真实正文回归）+ `fed-refresh.test.js` 10 项（降档守卫/只 UPDATE/失败降级/冷却）；backend 671/671、frontend 27/27、vite build 通过
- [x] 线上修正：id=199 与 id=200 快照已就地修正为 rate=4/3.75、source=fed_statement、monetary=tight；/api/signal 与 /v1/signal 实测「4% 上升、tight」

## 未做 / 待观察
- [x] 21:00 完整 cron 与 FRED 台阶落地后的一致性（核对 2026-10-24：云端 /api/signal indicators.rateSource = fred，已自动切回）
- [x] 回测引擎（run-backtest/daily-replay）**不同步**本改动：历史回放无 Fed 声明源且回测按月采样，属有意为之，非漏改（核对 2026-10-24：backtest 目录无 Fed 声明源，属有意设计）

# 126号:第十轮系统性深度审查 — 2026-09-07 【已完成，commit aa3fe5a 已推送】

## 126b 收尾批次（2026-09-07 下午，commit 3bd57ba/544ca2e）
- [x] 2027 FOMC 日历录入 8 次 + 2028-01-26（Fed 2025-09-05 新闻稿，两源交叉核对）+4 条单测
- [x] 运维邮件通道本机实发 sent:1（replica 实例→ADMIN_EMAIL）；用户已确认收到 ✅
- [x] Cloudflare Radar 本机实测出数（28日趋势 −0.75%）；Railway Variables 已确认含 CLOUDFLARE_API_TOKEN ✅（两实例齐备）
- [x] 依赖全量升级：express5/vite8/vue-router5/vue-i18n11/yahoo-finance2 v4/node-cron4/resend6/vitest5；backend 634/634、frontend 27/27、vite build 通过；.nvmrc=22
- [x] 部署核验：Railway bc60c7fc Active（node 22.23.2/railpack 0.39，cron+日报+备份全跑通）；Vercel 首页/track-record/api 代理/llms.txt 全 200 ✅
- [⏸] 7 条策略建议不动；GPT Store/RapidAPI pro key 不动


用户目的：以"顶级美股投资专家"视角重新审视进攻/防守节点判断项目，找出框架/逻辑/代码错误并修复；顺带查漏推部署与README同步。

## 方法
- 3路并行只读子代理：①判定逻辑核心链路 ②回测与实盘一致性 ③前后端文案同步+部署配置
- 子代理报告逐条人工读代码验证——3条"高危bug"中2条证伪为自洽的既有设计（行政stale判断/趋势地板fail-open）

## 审查结论
- [x] 回测引擎：run-backtest/daily-replay 直接 import 生产 signal.js 判定函数，非手抄；发布滞后建模完整无前视；年化12.4%/回撤-16.2%/召回5/6 与锚点一致（差异=日历滚动）
- [x] 前后端一致性：threshold-sync 14/14 通过，openapi/README/SKILL/7语言hint/MCP×2 数值无漂移
- [x] 部署：git status clean、无 ahead 提交、README 已是最新——无遗漏部署项
- [x] 依赖：15个包有大版本更新（express 5/vite 8/vue-router 5 等），无已知漏洞，与本轮目标无关不动

## 用户拍板维持现状（3处策略取舍，非bug）
- 趋势地板 SPY 数据缺失 fail-open 不改 fail-safe
- 货币"暂停=宽松"不改"高位长暂停判 neutral"（实际利率否决器已是独立防线）
- AI供需三件套失明规则不放宽为"两件套一致也点火"

## 落地修复（2处）
- [x] applyDowngradeHold：候选档在等待期内切换为另一更宽松档不重置计时器→新增 pendingCandidate，切换即重新计时；落库列 final_downgrade_pending_candidate；**同步回测引擎** run-backtest hyst / daily-replay prevSnap / applyDowngradeHoldWithDays（防生产与回测分裂）
- [x] FOMC 日历耗尽（>70天无新决议）console.warn → sendOpsAlert 运维邮件（fetch-macro 回传 fomcCalendarStaleWarning）
- [x] SKILL.md 对外数字同步（12.3→12.4/8.4→8.5，doc-numbers 守卫红→绿）
- [x] backend 630/630 + frontend 27/27 全绿；推送 origin/main

## 未采纳的子代理建议（留档，均为策略层非bug）
锁存期动态化 / 油价暴跌EPU护栏放宽到85-90分位 / 财政通胀平减改几何累积 / N2加TTM门槛 / usage分歧每周重复告警 / 日报连续失败≥3天告警 / 月度序列新鲜度预算100→60天。任一采纳都需重跑回测过硬约束，本轮不动。


# 125号:AI生态接入(SEO/GEO)+第九轮审查修复+发布清单 — 2026-08-15 【已完成】

## 125e 三平台上架收官（2026-08-16 下午）
- [x] RapidAPI 已上架公开：https://rapidapi.com/SheldonZhuang/api/stock-sentinel（Finance/6端点/三档定价 BASIC 25/日·PRO $9.99 万/日·ULTRA $49.99 30万/月；Short+Long Description 按材料包填齐；PRO 配额从默认月口径改为 10,000/日与材料包一致）
- [x] Smithery 无需手动：下午复查已收录 sdzhuang/stock-sentinel-mcp（82分）且 Overview 已自动聚合新文案，无 SMH-SPY 旧字样（上午 404 判"需手动"系聚合延迟，guide 已更正）
- [⏸] GPT Store 暂缓：需 ChatGPT Plus，用户拍板等有 Plus 再做（隐私页+全字段材料已备好，listing-materials.md ③）
- 待观察：RapidAPI 网关转发按 IP 计入后端免费配额（25/日与后端 free 层同量级恰好对齐）；若 PRO/ULTRA 有订阅者，把网关代理密钥在管理后台签发绑定为 pro key（listing-materials.md ② 注）


用户目的：让搜索引擎与 AI Agent 找到并调用本项目全部接口工具，提高调用量；全面检查逻辑与代码错误（"推倒重建"经审查实证否决——核心逻辑全部正确，缺陷是局部的）。
已拍板：首页开放未登录只读（SEO/GEO 最大单变量）；禁用=封禁停发邮件。

## 盘点结论
工具层已齐（npm MCP v1.0.3+MCP Registry 已发布/远程MCP/smithery.yaml/openapi/SKILL.md），缺的是**发现层**——本轮补齐。

## 第九轮审查修复（10项+1拍板项，子代理实测验证非纸面推理）
- [x] 高危#1 usage-log 失败重插 slice(-0)=整个数组→故障期内存无界增长：单飞守卫+room>0有界重插
- [x] 高危#2 未匹配404原样入库（单IP 30天~594MB脏行/撑爆备份100MB上限/GROUP BY卡事件循环）：normalizeEndpoint——404归并_unmatched哨兵+动态段归一（/v1/stock/:symbol等），端点值域封闭
- [x] 高危#3 订阅到期编辑框UTC↔local双重换算每保存漂移一个时区（UTC+8实测-8h）：openEdit减getTimezoneOffset填本地墙钟；浏览器实测显示17:30(=UTC 09:30)、无操作保存库值不变
- [x] 中#4 insertCallLogs 5000条独立事务634ms阻塞：BEGIN/COMMIT+prepared statement(~32ms,20倍)
- [x] 中#5 调用总量把近30天v1/mcp双计：storage加web_30d，总量=底账+web明细
- [x] 中#6 并发flush竞态（persist临时文件同pid同名）：与#1同一单飞守卫
- [x] 低#7 今日配额UTC日切与全站美东不一致：7语言标签注明(UTC)（配额本身就是UTC，数字正确不改口径）
- [x] 低#8 独立来源列对web匿名恒为0（COUNT DISTINCT跳过NULL）：web埋点identifier记ip:归一IP
- [x] 低#9 normalizeExpiresAt接受'123'(公元123年)静默降级付费客户：用户订阅路径限2000-2100
- [x] 低#10 管理员可禁用自己→不可自解锁死：后端403+前端自己行隐藏按钮
- [x] 拍板项：getAlertSubscribers过滤disabled（禁用=封禁停邮）
- Safari兼容顺手修：remainingDays日期串改'T'分隔（空格分隔V8宽容Safari返回NaN）

## SEO 收录包
- [x] index.html：lang=zh-CN/title/description/keywords/canonical/OG全套/twitter card/JSON-LD(WebSite+SoftwareApplication)/theme-color
- [x] frontend/public/：robots.txt(禁/admin+指sitemap)/sitemap.xml(3公开页)/favicon.svg落地文件
- [x] 每路由标题：router afterEach按i18n设document.title（pageTitle.* 4键×7语言）
- [x] 首页开放只读：/去requiresAuth；HomeView未登录隐藏自选股+登录引导条(home.loginCta×7语言)；router.test.js守卫断言更新+标题测试

## GEO 包
- [x] frontend/public/llms.txt：AI爬虫一页读懂全部调用通道（API base/openapi/远程MCP/npm包/SKILL raw/track-record/配额/免责）
- [x] GET /v1/openapi.yaml：API宿主自发现，注册在计量前=发现流程免日配额（与MCP握手免费同原则），进程内缓存
- [x] openapi.yaml：info补GEO互链(网站/llms.txt/MCP坐标)+contact；5个端点补简要response schema（字段名对照真实payload核实）

## 测试与实测
- [x] 后端629/629（+8新：端点归一/有界重插/单飞/停邮/自锁403/范围校验/openapi端点）前端27/27
- [x] 浏览器实测：匿名首页停在/不跳登录+标题+CTA+无自选股+meta/JSON-LD在DOM；robots/sitemap/llms/favicon全200；admin标题+UTC列+自己行无禁用按钮+时区往返闭合

## 文档与发布清单
- [x] publishing-guide第五步：SEO/GEO产物表+用户侧提交清单（Search Console/Bing/RapidAPI/GPT Store可直接用/v1/openapi.yaml/Smithery确认）
- [x] admin-guide：口径修正(UTC)标注/调用总量web口径/禁用=封禁/自锁防护/埋点值域封闭；README：发现层行+public/目录树
- 用户侧待办（账号操作）：①Search Console提交sitemap ②Bing一键导入 ③RapidAPI上架 ④GPT Store建Action ⑤Smithery收录确认——步骤见publishing-guide第五步

## 明确不做
推倒重建（实证否决）；SSR/预渲染（公开首页+静态meta已覆盖，成本不成比例）；替用户在外部平台注册发布

---

# 123+124号:后台用户管理+API用量监控+文档同步 — 2026-08-15 【已完成】

目的（用户明确）：知道每个用户调用什么功能/调用量/是否付费/剩余额度或天数，越详细越好，
方便后台维护，**在用户最需要的方向加强资源投放**。

## 已拍板决策
- 订阅到期后绑定该用户的 pro key **自动降级为 free 配额**（key 不禁用，续费即恢复）
- 按次明细调用日志**保留 30 天**（每日清理）；按天聚合 api_usage 表不变仍 400 天

## 交付清单（全部完成）
- [x] 数据层：users 加 disabled/subscription_expires_at（激活死列 is_subscribed）、api_keys 加 user_id、新表 api_call_logs（ts/user/key/渠道/端点/状态码 + 双索引）
- [x] 埋点：utils/usage-log.js 内存缓冲(上限5000)+10分钟批量落盘+每日清理；/v1（rateLimit挂归属）、/mcp（端点=工具名）、/api（web，公开路由带Bearer头时埋点侧轻量JWT解码归属）三渠道全覆盖
- [x] 订阅到期自动降级：resolveTier 联查 owner，pro+订阅失效→free 配额；禁用用户名下 key 401
- [x] 禁用语义：登录403（密码校验后判，防枚举侧信道）+ requireAuth兜底 + bump token_min_iat杀存量JWT + invalidateKeyCache 即时生效
- [x] 管理接口：GET/PATCH /api/admin/users（列表聚合统计/搜索/分页/编辑订阅与禁用）、GET users/:id/usage（按日/端点TOP/明细分页/渠道筛选）、GET endpoint-stats（全局功能热度）、api-keys 支持绑定 userId
- [x] 前端 UserPanel.vue：列表（订阅badge/剩余天数告警色/今日配额/调用量三列/最后调用）+ 行内编辑 + 行内详情（柱状图/端点TOP/明细）+ 功能热度表；i18n 7语言同提交同步（admin.users.* 45键）
- [x] 测试：后端 621/621（+13新：存储/路由/降级/禁用/日志）、前端 26/26 全绿
- [x] 浏览器实测：登录/列表/搜索/编辑订阅（bob设8-20到期→剩余5天橙色）/禁用（登录即403、行置灰）/详情三块/渠道筛选（8→4次）/中英切换全通过
- [x] 文档：新建 docs/admin-guide.md；pricing-and-ops.md（收款路径+基础设施表）；openapi.yaml（pro与订阅挂钩）；README（API表行/后台管理段/目录树）

## 审查节（实测抓到的 bug，已修）
1. **finish 事件时 Express 已重置 req.baseUrl**→端点串出现 `undefined/...`——改为中间件进入时捕获
2. **公开路由（/api/signal 等）不走 requireAuth**→登录用户 web 调用无法归属——埋点侧轻量 JWT verify（微秒级，失败按匿名计，绝不影响请求）
3. 诚实披露：web 渠道明细只有30天（无长期底账）；匿名 ip: 流量不伪造用户归属，只进功能热度的"独立来源"列

## 运维要点
- sql.js 全库导出特性 → 明细绝不逐条落盘；管理端读接口先 flushCallLogs 保证实时
- 改后台功能须同步 docs/admin-guide.md（本轮新约定）

---

# 121号:用户质询"7-29反弹无进攻信号/行政未宽松/30天迟滞是否过长"——数据核查+A系日频评估,维持现状 — 2026-08-04

- 核查结论:系统无故障。行政tight=EPU双指标仍>80分位(日频P88→82.6回落中,天级通道在走);油价30日+17.8%(从战时峰值回落但未达-20%宽松线);实际利率1.52%贴否决线(9月降息自然解除);SPY全程在10月SMA上方
- **纠错(已入lessons)**:上轮误称S5目标仓位100%——实际CAPE 41.51/30年分位P95.6,估值层激活→目标55%(用户实盘50%一致)。关键推论:**当前限制仓位的是估值层不是宏观档位,即使今天进攻目标仍是55%**
- **CAPE数据源补档(用户问询)**:multpl(Shiller同源)/30年360月滚动分位/当月值随收盘日更+系统24h缓存/fail-soft沿旧值;解除参考系P90≈CAPE 37-38(回落约9-10%或分母消化两三个季度)——已写入 s5-execution-playbook §五
- **30天降档迟滞A系日频评估(重跑,W4a搁置项落地)**:所有缩短方案更差——A14(趋势上14天)年化12.09→11.87%/08覆盖97.3→94.6%;A7→11.77%;A0即时→11.67%且假阳性4/10→6/18(2001-02/2008防守段碎片化往返,A0在2008-01防守提前293天退出后5月又重进)。**30天迟滞是正收益部件(熊市反弹中扛住防守),不是官僚确认期**;对当前的实际代价仅是"新钱进现金多等2-3周"。三档均未过硬约束,维持30天,用户"维持现状观察"确认

---

# 120c号:第二源接入+三条遗留观察清账(用户"最新建议执行",2026-08-04) — 2026-08-04

- [x] **AI需求第二源(Cloudflare Radar)**:GET /radar/ai/bots/timeseries(dateRange=12w,日频),28日均vs前28日均趋势%,与OpenRouter调用量同窗口口径。诚实定位:全网AI活动(爬虫+代理流量)的宏观代理而非推理API直测——**只进usage_divergence分歧核查邮件做独立佐证,不进判定链**(进判定属新增判定输入须另拍板)。Radar同步回落→收紧可信;仍增长→份额漂移嫌疑增强。未配token/失败→邮件如实注明第二源不可用(fail-open)。纯函数calcRadarTrendPct+4单测;12h缓存;**需用户配CLOUDFLARE_API_TOKEN(免费,仅Radar读权限,两实例都配)才激活**,README环境变量已注明
- [x] **replica日报LLM跳过**:generateDailyReport只在primary跑(OpenRouter成本减半);本机日报页显示本机库旧报告;DAILY_REPORT_ON_REPLICA=1可恢复
- [x] **S5手册重审记录**:120b六项变更对S5的影响逐条核定——否决器不改动作(attack/neutral同操作);趋势地板令reduce日增多(跌破趋势暂停定投),实跑S5a基线38.8→38.7%/含CAPE层40.1→40.0%/2022年-31.6→-31.7%,浮亏与假信号(4/9)不变;手册数字+admin.js速览(40.1→40.0,带快照日期注释)已同步
- [x] **playbook.note改i18n**:S5面板说明从后端硬编码中文直出改为前端7语言key(s5.playbookNote);后端字段保留给API消费者
- 测试:后端608/608(+4 radar) 前端26/26 全绿

---

# 120b号:三项判定参数变更+三条方法论建议落地(用户拍板,2026-08-04) — 2026-08-04

用户对120号"待拍板"清单全部批准；①实际利率护栏经诚实复核改为修正形式执行。测试604/604+26/26全绿，回测产物全链重跑，硬约束逐位保持(年化12.31%/回撤-16.2%/召回5/6/首防月份不变)。

## 已上线的判定变更(均全端同步:signal.js+config+回测镜像+7语言hint+SKILL/README/openapi/buildFacts/MCP×2+threshold-sync守卫)

- [x] **M1 WALCL改13周窗口**:QT/QE基线从相邻周观测改为13周前观测(baselineValue/lastTwoWeeklyAsOf双端同步),阈值0.25%/周→0.8%/13周——单周口径真实QT节奏下结构性失灵、被单周噪声随机干扰。回测实证:首防月份/年化逐位不变(防守共振以利率子信号为主,QT角色是拦宽松票)
- [x] **M2 曲线倒挂改窗口口径**:严格连续计数(单日转正清零)→"近63个交易日中倒挂≥51天(≈80%)"——2019型浅倒挂不再永不确认。fetch-macro计数/applyYieldCurveVeto/daily-replay curveRunLengths滑窗/前端ycStatus与清单(63→51)/ycInvertedDays标签7语言全部同步
- [x] **M3 否决器输入沿用上一快照**:倒挂天数/信用利差当日拉取失败时用prevSnapshot值再进否决器(生效值入库,payloads实时重算同口径)——消除单日attack↔neutral翻转+反向邮件对;真正新库仍fail-open
- [x] **①实际利率否决器(修正形式)**:用户问"逻辑合理吗"——诚实答复:原维度级形式(暂停只给neutral)已被V5评估证明在非对称进攻树下结构性无效;修正为第三进攻否决器 applyRealRateVeto:政策利率−12M截尾PCE≥1.5%时否决进攻(只拦attack,fail-open,月度回测attack不可达故为纯前瞻护栏,与信用利差否决器同一采纳逻辑)。前端清单+interpret.realRateOk×7语言
- [x] **②OpenRouter单点交叉验证**:复核发现宽松侧已有内建双源交叉(calcAiSupplySignal宽松票要求三件套全绿),单点风险在"假收紧"(份额漂移)。落地:调用量单独收紧而capex(EDGAR)/半导体(FRED)两独立源均无恶化佐证→收紧照常生效(防守不过夜)+usage_divergence标记+运维邮件请人工核查(管理面板override纠正路径);真二源(如Cloudflare Radar)仍为待办
- [x] **③趋势地板(先评估后采纳)**:M系曾否决"市场维投tight票"(-2.6pp),本条是更温和变体——跌破10月SMA时最终档位至少reduce(不投票不凑共振)。--eval-floor实证:头条口径年化/回撤/召回/假阳性逐位不变;新增12个reduce月(2010-06~09/2011-09/2012-01/2015-10/2016-02,03/2022-02/2023-10,11),**2022部分响应从05提前到02**(预期驱动顶的缺口首次被部分覆盖);诚实披露:减半仓执行口径年化9.11→8.07%(现行"停止加仓不减存量"语义无此成本)。applyTrendFloor接入server/payloads/daily-replay/月度回测默认基线(VARIANTS_DEFAULT.trendFloor)

## 产物刷新
- [x] run-backtest+bootstrap-ci+daily-replay全链重跑;SKILL减半仓口径9.1→8.1(趋势地板致reduce月170→182);doc-numbers/monthly-replay-drift/locks-drift/threshold-sync四道守卫全绿
- [x] 新增单测:applyRealRateVeto×3/applyTrendFloor×3/曲线窗口计数/13周基线/VARIANTS_DEFAULT守卫更新

---

# 120号:第八轮系统性深度审查(用户口称114号)——四路子代理并行审查,修复约40处,3项判定参数变更待拍板 — 2026-08-04

**审查方式**:四个子代理并行(判定逻辑/后端韧性安全/前端跨端一致性/回测文档诚实性),每条发现主会话亲自验证后修复。基线:后端592→597全绿,前端12→22全绿(修复前1个失败)。

## 已修复(bug/安全/文档口径,批量授权范围内)

**判定链bug(高/中危)**:
- [x] H1 catch-up跨午夜补跑违反118号"绝不提前跑"不变量——故障跨午夜恢复时会生成装着当日上午数据的"提前跑"快照。加守卫:期望快照日=今天(ET 21:45后)才允许补跑,否则只报overdue等正式cron。+2测试
- [x] M4 锁基线利率"重放":货币stale日快照fred_rate落null,次日??回退到序列前值,把上次FOMC调整当作当天新事件(锁龄恰跨60天时凭空解锁)。改宁缺勿假:prevSnapshot存在但fred_rate为null时端点差记null(台阶扫描照常工作)。+1测试
- [x] M5 117号暂定档复检×N3否决器组合缺口:复检把首晚误判cut纠正为maintain时只改档案行,已录入的90天N3收紧override无人撤销。补自动撤销('auto'清除哨兵,仅当活动override note含该symbol)+运维邮件请人工复核
- [x] L1 findNewEarningsFilings提前break可漏8-K(recent按受理时间排序,filingDate乱序行会截断循环)→continue全扫
- [x] L2 空库首跑把回看窗口内最长100天前的旧调整当"今天的事件"触发应对式锁→首跑限定台阶在近7天内(镜像computeLocksDaily同步,漂移测试守护)
- [x] L3 applyTrendReentry删除未使用的sahmLockActive参数(语义注释补全)

**后端韧性/安全(中危×4)**:
- [x] cron注册移到restore之后——启动恰落XX:19:5x且restore未完成时,看门狗getDb()用空库初始化句柄,restore落盘文件被下一次persist整库覆盖(全量数据丢失竞态)
- [x] restore补replica守卫(对称backupDatabase的H2):本机丢库时不再拉回云端primary的库(身份静默被替换)
- [x] auth限流补纯IP层(60/min)串联ip|email层:旋转邮箱可无限触发bcrypt打满CPU(每换邮箱一个新20/min桶)
- [x] /api内部只读路由补120/min保底限流:CORS只约束浏览器,脚本直打/api/signal绕开/v1配额体系(与"/mcp batch绕限流"同构);backtest/summary加进程内缓存(269KB每请求重复parse)
- [x] 低危×6:全局unhandledRejection兜底+mcp close() catch/分钟限流IPv6按/64归一(normalizeIpForQuota下沉共享)/退订token常数时间比较+JWT_SECRET缺失启动CRITICAL告警/replica不信任代理头(trust proxy按角色)/fundamentalsCache容量上限/saveGuidanceRecord改ON CONFLICT DO UPDATE保留manual_verified列

**前端跨端一致性+可访问性**:
- [x] hintGlobal 7语言补信用利差否决器(116c只补了openapi,悬停提示漏网——"提示与规则同提交"教训复发);capexGuidanceRefHint 7语言补③暂定档48h复检说明
- [x] 进攻清单补"无锁"项(toAttack文案列"无锁"清单却无此项自相矛盾)+interpret.locksOk×7语言
- [x] MacroPanel日期Intl格式化补timeZone:'UTC'——美洲用户所有决议日/参考期显示提前一天,月度参考期直接错月
- [x] SignalHero行政收紧归因+mailer邮件同构处复刻油价完整护栏(EPU高位+O1低位反弹;旧Math.abs连大跌都归因WTI);server.js details补oilLevelLow字段
- [x] 快照stale警示改按工作日≥3计(日历日3天在每个周一假日误弹"信号已失效"红横幅)
- [x] 萨姆<0.5不再显示绿"宽松"徽章(锁触发器不投维度票,语义过度)
- [x] a11y:16处hover-only提示触屏/键盘完全不可达(违反全设备可用要求)→MacroPanel指标行/AiChainPanel泡沫三格+指引块/S5卡stale标签改点击/回车展开(role=button+aria-expanded,title保留作鼠标捷径);WatchlistPanel加"指标说明"统一入口+✕删除按钮aria-label;App.vue主题/提醒按钮aria-pressed、语言select加label
- [x] AdminPanel:loadRef补请求序号防竞态(照WatchlistPanel loadSeq);API key掩码二次切片修正(后端已存前缀,直接显示)
- [x] client.js:200+非JSON改走统一错误路径(PARSE_FAIL哨兵区分合法JSON null),不再让组件null.length崩子树
- [x] 细节:percentileClass判undefined/默认endDate用本地日期(UTC致美洲晚间"明天")/9px排序箭头收敛fs-xs/✕按钮text-5→text-3(对比度2.8→3+)/stale卡opacity 0.55→0.75/text-4双主题微调达AA(4.4/3.9→4.5+)
- [x] **新增threshold-sync.test.js**:前端硬编码阈值(63/60/80/50/±20/±3/10/0/0.5)钉死后端signal.config.js快照,后端改阈值前端测试红灯(房哨兵554处漂移教训的自动化防线)
- [x] 修复s5panel过时测试:116号删{'$'}转义未同步测试,**前端测试自7/30红了5天无人发现**(前端测试不在提交必跑清单——流程洞,已入lessons)

**回测/文档诚实性**:
- [x] README"召回4/4"→"6场危机5场触发全面防守"(带快照日期);574用例数改不带数字表述;doc-numbers.test.js扩守护README召回行+禁硬编码用例数
- [x] 三处规则行补信用利差否决器:daily-report buildFacts(每日喂LLM的解读依据)/mcp/index.js/backend/api/mcp.js(116c只改了openapi.yaml)
- [x] T+1数字(12.82/12.13)从writeReport模板硬编码改动态读daily-replay-raw.json overall.dailyT1(缺字段降级提示);重跑daily-replay落盘dailyT1(12.78% vs T+0 12.09%)
- [x] 重跑run-backtest+bootstrap-ci:报告回到纯模板产物(此前是手工编辑与旧模板混合体);backtest-raw.json补generatedAt;SKILL.md数字同步(买持8.4%/子样本14.5%/CI[-0.4,+8.58]pp/快照日期2026-08-04);全量doc-numbers 9/9绿
- [x] signal.config.js FINAL_SIGNAL注释"四维全宽松"→非对称口径;s5-daily.mjs摩擦敏感性-0.2pp→实跑-0.1pp;daily-replay.mjs补信用利差否决器"结构性无操作未接线"备忘

## ⚠️ 判定参数/输入变更——按授权边界原则不自动执行,待用户拍板

- [x] **M1 WALCL QT判定结构性失灵**:0.25%阈值套在单周环比上,真实QT节奏($5-22B/周≈0.1-0.25%)基本永不触发拦截,反被TGA波动等单周噪声随机打出tight/loose。建议改4周或13周窗口(阈值等比重标定)。影响:当前货币维可能loose→neutral（核对 2026-10-24：87c37e1 120b号 WALCL 13周窗口上线）
- [x] **M2 曲线倒挂严格连续计数漏浅倒挂**:单日转正即清零,2019年型浅倒挂(多次短暂转正)永远攒不满63天,否决器整轮不点火。建议"近63交易日≥80%天数倒挂"或允许≤5天间断（核对 2026-10-24：87c37e1 曲线窗口63日中倒挂≥51天）
- [x] **M3 否决器输入fail-open×stale次序**:倒挂天数/信用利差当日拉取失败→null→放行attack,次日恢复→收回(单日attack↔neutral翻转+反向邮件对)。建议否决器输入沿用上一快照观测(对"只限attack"的角色这才是fail-safe)——属stale值进判定,114号同类项曾明确留给用户（核对 2026-10-24：87c37e1 否决器 stale 沿用）
- [x] **方法论三缺口(专家评价,详见对话)**:①利率"水平盲"(5.5%高位长暂停判宽松)——建议实际利率>阈值时暂停只给neutral的attack护栏;②AI需求侧单点依赖OpenRouter——二源交叉应提为必做;③缺"市场自身"防守维(宽度/动量)——"宏观未动市场先崩"象限目前无人站岗（核对 2026-10-24：87c37e1 实际利率否决器；1f4537d Cloudflare Radar 第二源；a60efe9 趋势地板）

## 遗留观察(低优先,未修)
- 日报LLM生成replica也每天跑一遍(成本×2,正确性无碍);S5 playbook.note后端硬编码中文(仅管理员可见);S5手册版本行未随信用利差否决器补重审记录(不改S5动作)

---

# 119号:Railway日志EDGAR(BE)反复报错——companyconcept返回units:{USD:{}}空对象致.filter抛错无限重试 — 2026-08-04

**根因(已查实,live复现)**:SEC companyconcept API 对 BE(CIK0001664703) 的 Revenues 等科目
返回 `units:{USD:{}}`(空对象非数组,HTTP 200 非404);同公司 companyfacts 数据正常,是该端点
自身异常。空对象是真值,`(facts || [])` 拦不住 → TypeError → getFundamentals 按设计不缓存
失败 → 每次预热/请求无限重试刷日志。无数据污染:BE 的 P/S 一直正常降级为 null。

**修复(c57d103,红→绿TDD)**:三处改 `Array.isArray(x) ? x : []`——
- [x] sumTtmRevenue / fetchSharesOutstanding(fundamentals.js)
- [x] deriveQuarterlyCapex(fetch-ai-chain.js,同型隐患:`for...of {}` 抛 not iterable)
- [x] 新增 BE 实测形状测试用例×2;全量 592/592 通过;live 验证 getPsFromEdgar('BE') 不抛
- [x] 语义:非数组视同无数据 → null 正常缓存24h,BE 不再空转

**日志中其余条目均为已知常态,未动**:yahoo 429(数据中心IP限流,静默计数中)、
FMP 402(免费层配额,12h熔断)、FOMC 未入FRED(等官方序列)、guce.yahoo.com 重定向提示(无害)。

---

# 114号:参考指标大面积"暂无数据"——FRED凌晨维护窗口超时,加重试+指标级stale-keep — 2026-07-25

**追加(114c,文档归档+全端同步)**:README"可信度工程"改写为数据管道四层韧性(21点更新/重试/
组级stale-keep/看门狗)、SKILL.md开篇加更新时刻与periodDate解读规范(AI勿把参考期偏旧误判故障)、
openapi info加"更新节奏"段(客户端按*PeriodDate判新鲜度)。推送后Railway/Vercel自动部署。

**追加(114b,用户拍板)**:每日 cron 从 UTC 06:00(美东凌晨1-2点,正撞FRED维护窗口)改为
**美东 21:00**(`timezone: America/New_York`,夏令时自动切换,不再冬夏漂移1小时;北京次日9:00/10:00):
- 收益:盘后财报新闻稿/8-K(16:01-16:30)+电话会实录/媒体报道(18-21点,113号web源)当晚可抓;
  失业率/萨姆/PCE等上午8:30发布的月度数据**当天晚上入判定**(萨姆锁提前约15小时);
  H.15日频序列(曲线/信用利差)与SPY当日收盘价当天入判定(趋势/W5新鲜一天);完全避开FRED维护窗口。
- **新鲜度看门狗**(补stale-keep盲点):stale-keep会无限沿用旧值,序列改名/停更会被静默掩盖——
  有值但参考期超预算(月度100天/日频10天/EPUTRADE 160天)→运维邮件告警,人工核查数据源。
- 文档同步:README/capex追踪档(北京14:00→次日上午)/daily-replay可见性口径注释。
- 切换日两次快照(旧cron凌晨+新cron晚间覆盖),track record无断档。测试548/548。

**根因(已查实)**:云端(Railway)与本机日志同现 `timeout of 15000ms exceeded`/502——每日
cron 定在 UTC 06:00 = 美东凌晨1-2点,恰是 FRED 夜间维护/高延迟窗口;fetchMacroData 一次并发
10路请求,独立降级序列(核心PCE/截尾PCE 1M/6M/失业率/萨姆/信用利差/收益率曲线,加 fetch-policy
的日频EPU/半导体产出)超时即静默 null 落库,页面整天显示"—"。非 API key、非限流(429会显示状态码)。
必须成功的利率/资产负债表当天恰好抢通,12M截尾PCE云端偶然成功,故呈"部分有部分无"。

**方案(两层,均不改判定语义)**:
- [x] ① fetchSeries/fetchReleaseDate 加重试:超时/429/5xx 重试2次(4s/8s退避),env可配（核对 2026-10-24：c5dce9b 114号重试，fetch-macro.js FRED_FETCH_RETRIES）
      (FRED_FETCH_RETRIES/FRED_RETRY_DELAY_MS);fetch-policy 复用同函数自动受益
- [x] ② 指标级 stale-keep(backend/utils/stale-keep.js 纯函数):保存快照前,值仍为 null 的（核对 2026-10-24：c5dce9b backend/utils/stale-keep.js，tests/stale-keep.test.js）
      参考指标组(值+参考期+发布日整组)沿用上一快照——月度/日频序列昨日观测依然有效,
      参考期如实显示旧日期。放在四维信号/锁/曲线否决计算**之后**,判定链与既有信号级
      stale-keep 语义零变化
- [x] 测试:现有 mock 计数用例设 FRED_FETCH_RETRIES=0;新增重试用例+stale-keep 单测（核对 2026-10-24：tests/fetch-macro.test.js 设 FRED_FETCH_RETRIES，stale-keep.test.js 存在）
- [x] 全量测试通过后 commit+push(Railway/Vercel 自动部署,startup runDailyUpdate 会当天回填)（核对 2026-10-24：c5dce9b 已提交上线）
- [x] 验证:云端 /api/signal 缺失字段恢复（核对 2026-10-24：线上 /api/signal 顶层无 null 字段，dataDate 2026-10-24）

**诚实披露(不在本次范围,留观察)**:萨姆值/曲线倒挂天数当日拉取失败时,锁触发与进攻否决
仍按 null fail-open(既有行为)。stale-keep 只回填展示层;若要让防守侧判定也用昨日值,
属判定输入变更,须单独醒目告知用户拍板(授权边界原则)。

---

# 113号:capex 指引检测补源(电话会/媒体)+ 财报后单公司 capex 快报 — 2026-07-23

**追加(113c,文档归档+全端同步)**:Q2追踪档(电话会指引/新闻稿时差两项人工追踪转自动化+GOOGL
闭环结果)、SKILL.md N3描述、openapi /ai-chain摘要、README(499→534,移除已自动化的待办)。
**云端自愈迁移**:云Railway库在新代码部署前已把GOOGL落成旧语义none且标已处理——增加自愈:
旧none无source的遗留档不算已处理(窗口内重检)+saveGuidanceRecord改upsert覆盖;推送后Railway
重启触发startup runDailyUpdate,云端GOOGL自动补齐($195-205B/单季$44.9B/TTM+97.7%),实测通过。
+2真实临时库测试(自愈语义/upsert),536/536。前端Vercel、云后端Railway均随push自动部署。

**追加(113b,用户拍板)**:放开 web 源自动录 N3,web 检索升为与新闻稿同等高度的必需源:
- 双源每次财报都跑、互相补齐字段(新闻稿口径优先,缺什么 web 补什么;来源URL常驻入档);
  任一源失败不落档、窗口内重试。none = 双源均未见指引。
- N3 自动录入:新闻稿 cut/high 即刻录(不等 web,防守不过夜);web 源 cut/high 须过
  **佐证门槛**(管理层原话一手来源 或 ≥2独立来源)——落地用户"数据源汇总得出明确下修"
  的表述,防单条媒体标题党/LLM幻觉误发全员减仓邮件(误报下修代价不对称,仅对 cut 设防)。
- web 达标下修可覆盖新闻稿非下修方向(电话会披露新闻稿未提的下修正是补源要抓的)。
- 测试 534/534(新增8:佐证门槛纯函数×4、达标/未达标/方向覆盖/press-cut-不等-web);
  发现并修复测试 mock 泄漏(getActiveAdminSignal 的 mockResolvedValue 穿透 clearAllMocks)。

背景:用户问"capex指引检测 GOOGL: 新闻稿未给指引(2026-07-22)"是为什么,并要求
财报后立即更新各云厂商:TTM capex 及同比、单季 capex 及同比、本财年指引、未来指引,
数据源扩展到电话会实录/PPT/媒体报道。

**根因(已查实,非 bug)**:实拉 GOOGL 8-K (0001652044-26-000066) EX-99 新闻稿全文,
不含 "expect"/"guidance"/"outlook"/"195" 任何前瞻表述,只有历史数字(Q2 capex $44,924M)。
LLM 判 none 正确;$195-205B 指引是 CFO 电话会口头给的——新闻稿单源覆盖不到
(代码"已知局限"注释早有声明)。本次补源。

**方案**:新 8-K 检测后两层增强:
1. 指引兜底:新闻稿无指引 → OpenRouter web 插件检索电话会/媒体报道二次判定,
   产出方向/本财年指引/未来指引/引用/来源URL;失败沿用"不落档、窗口内重试"语义。
2. 单公司快报:EDGAR XBRL 历史序列 + 新季度值(FMP 优先,LLM 提取兜底,理智带校验)
   → 单季额度/同比、TTM 额度/同比入档展示。

**判定层边界(遵守"新增判定输入须醒目告知"原则)**:新闻稿源 cut/high 自动 N3 不变;
**web 源 cut/high 只展示+醒目日志,不自动建 N3**(媒体转述幻觉风险),待用户拍板。

- [x] fetch-ai-chain.js 导出单公司 capex 序列(EDGAR+FMP 备源复用)
- [x] fetch-guidance.js:LLM#1 扩展 + web 兜底 + 快报计算 + 主流程整合
- [x] storage.js:capex_guidance_records 新列(CREATE+ALTER 双处,防新库缺列)
- [x] payloads.js 透出新字段
- [x] AiChainPanel 指引行升级为快报卡;i18n 7 语种同步(none 文案+hint 补源语义)
- [x] docs/capex-signal-rules.md 规则同步
- [x] 测试补全,全量通过
- [x] 回填 GOOGL:删 none 记录重跑,验证 $195-205B 入档

## Review

- 全量测试 526/526 通过(fetch-guidance 21 个,新增 9 个:web 兜底×4、快报纯函数×5)。
  前端 build 通过,7 语种 JSON 解析校验通过。
- GOOGL 回填实测(真实调用):direction=raise/high,source=web,
  FY指引 "$195-205B, raised from $180-190B"(CFO 原话入档),
  未来指引 "capex to increase significantly in 2027",3 个来源URL;
  单季 $44.9B(+100.1%),TTM $132.4B(+97.7%),qtr_end 2026-06-30。
  单季值与新闻稿 $44,924M 精确一致(FMP 结构化源命中)。
- 判定层零改动:N3 自动录入仍仅限新闻稿源 cut/high;web 源 cut 只醒目日志+红色芯片,
  是否放开 web 源自动录 N3 待用户拍板(docs/capex-signal-rules.md N3 节已留档)。
- 语义升级:前端 none 文案由"新闻稿未给指引"改为"未检测到指引"(新闻稿+网络检索双源均无
  才落 none;web 检索失败不落档、10天窗口每日重试)。

---

# 日度粒度历史重放（daily-replay.mjs）— 2026-07-18

目标：复刻线上每日 cron 判定路径，2000-01-01~2026-06-30 逐交易日推进，测出真实日级时点
（月度采样把日频油价/EPU/台阶锁/30天降档确认全部抹平）。不改线上代码与 VARIANTS_DEFAULT。

- [x] 通读 run-backtest.js / signal.js / server.js(computeLocks+runDailyUpdate) / fetch-macro / fetch-policy
- [x] 新建 backend/backtest/daily-replay.mjs：日频输入(利率台阶/USEPUINDXD/油价/SPY/T10Y3M)
      + 月度输入按发布日阶梯化(MTS次月15/SAHM次月首周五/EPUTRADE月后1月/PCEPI次次月初)
      + 锁按日演进(60天锁龄快照差+台阶) + 30天降档确认(真日历日) + 货币决议口径(日历2025+，此前台阶近似)
- [x] 六场危机日级时点表(vs月度) + 整体指标对照 + 翻转诊断
- [x] 纯函数单测(发布日阶梯/日度锁状态机/利率窗口口径)，npm test 全绿
- [x] 汇报结论：线上真实滞后 vs 月度口径，应更新哪些成绩单数字
- [x] 追加：O系油价水平护栏评估(--eval-oil)——O1(低于2年中位抑制飙升tight)消除2009-03/05
      两段误火(+21.9pp段内挽回)、2020-06段+1.0pp，六危机时点逐日不变、2022-03-23俄乌保住，
      日度年化11.31→12.13%、假阳性6/12→4/10；O2a/O2b/O3敏感性全过(12.13~12.16%)；
      月度同款开关逐位无变化(单代理口径下飙升tight分支结构性冗余，单测锁定该不变式)
- [x] 追加(96号)：S5日度精化 backend/backtest/s5-daily.mjs——日度S5a XIRR 38.8%(月度37.0)、
      往返7→9次、假信号4次/踏空110.7%；V4迟滞把raw的20次往返压回9次(XIRR 36.0→38.8)；
      T+1次日执行不吃亏反而41.3%(信号日超跌次日反弹，9样本弱统计不构成刻意延迟依据)；
      2022年-59.4→-45.3%(T+0)/-36.5%(T+1)；浮亏月度口径-8.8%系采样美化，日度盯市-28.3%
      (2002-04/2008-01两个解锁窗买回再卖各-27%/-23%，月度采样跳过)；+14个测试
- [x] 修复主会话遗留：daily-replay默认O1的 lookbackObs/windowObs 字段名错配(护栏静默失效)
      + ??吞掉显式null基线——改===undefined判缺省、oilLevelLowAsOf容错别名，回归测试锁定
- [x] 追加(用户核对S5后)：A趋势条件化确认期(30→14/7/0天,仅SPX≥SMA时)——信号层三档全败硬约束
      (年化12.13→11.91/11.80/11.71、08覆盖97.3→94.6/94.1/91.4)，S5传导同样全败(XIRR 38.8→
      37.1/36.2/35.8、2008年-21.2→-36.1%——2007-12熊市反弹站上SMA提前买回吃1月暴跌)：
      **再入场延迟是保护不是成本，V型踏空=熊市反弹保险的保费，A全档否决**；
      B新钱规则：N1(reduce照买TQQQ)+0.2pp XIRR但浮亏-28.3→-57.2%(2000-05顶部买入)不推荐；
      N2(reduce买QQQ)收益持平、浮亏-29.0%几乎不变、闲置月74%→25%——心理最优解可选；
      现行(攒现金)仍是风险调整后默认。--eval-trendhold + s5-daily A/B/A×B 表全可复现


---

# 第六轮全面审查（专家视角重审 + 逻辑/代码纠错）— 2026-07-17

背景：用户要求以顶级美股投资专家视角重新审视"进攻/防守判断"项目目标，
全面检查逻辑与代码错误，修复后同步 GitHub。基线：209/209 测试通过，工作树干净。

- [x] 四路并行子代理审查：信号方法论 / 后端代码 / 回测正确性 / 前端+MCP+文档一致性
- [x] 核实代理 findings，逐条验证后修复高/中严重度问题（30个文件，+603/−212）
- [x] npm test 全绿：backend 234/234（209→234，新增25个）+ frontend 5/5 + build 通过
- [x] 回测重跑：危机表改实际曝险路径口径，头部数字基本不变（年化11.3% vs 8.5%）
- [x] 专家视角设计建议整理成 docs/methodology-review-2026-07-17.md（规则改动待用户拍板）
- [x] commit + push GitHub
- [x] 复盘写回本文件 + 更新 memory

## 复盘

**本轮最重发现（线上高危）**：货币维度用日频序列"昨天vs前天"差值判方向——DFEDTARU
两次议息之间天天重复同值，差值恒为0，加息周期约95%的天数被判"宽松"，与 SKILL.md/回测
宣称的"加息周期全程收紧"三方分裂。教训：**"文档说A、回测测B、线上跑C"的三方分裂，
只有把线上真实取数路径当作独立审计对象才能发现**——前五轮都审了判定函数本身（纯函数
没错），漏了喂给它的数据语义（prevValue=昨天≠上一档利率）。

**第二教训（回测诚实度）**：危机表 savedPct 假设"从首次信号一路防守到底部"，但防守
片段会中途解除（2008年防守覆盖率实际仅66.7%）。对外展示的门面数字必须与 NAV 模拟同
口径；"能算出来"和"按实际曝险路径算"是两回事。修复后 2008"躲掉54%"→"少亏35.5pp"。

**第三教训（房哨兵模式重演）**：前端又手抄了后端阈值且已漂移5处（调用量预警键名不一致
导致红色预警永不显示、油价徽章还是无护栏旧规则）。凡是判定类展示，优先用后端算好的
子信号字段（aiMarketSignal/aiFundamentalSignal 已有），前端只渲染不重算。

**其余高危**：全局CORS白名单短路 /v1、/mcp 预检（浏览器端付费API全挂而服务端调用正常，
所以一直没暴露）；限流桶跨路由共享（刷/v1会误封登录）；用量Map/表无界增长。

**待用户拍板**（docs/methodology-review-2026-07-17.md）：趋势确认层（10月均线否决器，
预期拦住2007-10/2008-12/2019-12三个最贵错误）、应对式锁解锁方向约束、reduce档语义
（回测证明reduce月均+1.3%高于其余档，照建议减仓在统计上跑输不动）、AI调用量窗口错配
（现行参数下attack档结构性不可达）、线上真实决策树从未被整体回测。

---

# 追加：用户拍板"一并执行"方法论建议（2026-07-17 晚）

- [x] 货币维度口径确认：用户明确"每次FOMC会议结果vs上一次"——与已上线实现一致，无需改动
- [x] 无回测依赖批：调用量窗口28v28+阈值±3%、收益率曲线参考+倒挂63日否决进攻、reduce语义降级、七语言前端同步（commit 0928d65）
- [x] 六变体回测评估（--eval 可复现）：V3+V4采纳（年化11.3→11.7、2008覆盖94.4%、2020覆盖100%），V1/V2/V5/V6否决
- [x] V3+V4上线：calcLockActive锁存期60天 + applyDowngradeHold降档30天确认，快照3新列，回测复用同函数（单一来源零漂移）
- [x] 测试 backend 267/267 + frontend 5/5 + build 全绿；回测重跑定稿
- [x] commit + push

## 复盘（追加）

**两个假设被数据证伪，记录以防复议**：①"趋势确认层(10月SMA)能拦住三大错误时点"——实测2007-10
拦不住（市场刚见顶价格仍在均线上方），年化-1.0pp否决；②"半导体产出代理能让2000泡沫更早示警"——
实测泡沫首年semi同比+43~52%投的是宽松票，2019年误防守-12.2pp否决。教训：听起来最有道理的改进
（趋势过滤是教科书级方案）也必须过回测，本项目的"先评估后拍板"惯例再次证明必要。

**采纳的反而是两个"朴素"机制**：最短锁存期（60天）+ 降档迟滞（升即降缓30天）——不预测任何东西，
只是让系统"慢一点撒手"，就同时修好了2007-10/2019-12两个最贵的错误且年化+0.5pp。

**单一来源纪律**：回测的锁与迟滞直接复用线上 calcLockActive/applyDowngradeHold（月度按30天/月换算），
复用后数字与评估期逐位一致——避免了"回测测A线上跑B"第七轮重演。

---

# 追加2：用户问"2010起跑输买入持有"——归因与W5改进（2026-07-18）

- [x] 逐段归因：2010后13段全面防守全部假阳性；跑输2.3pp/年=假阳性-1.07+迟滞多扛-0.90+真危机损耗0
- [x] W系5变体评估：W5趋势再入场唯一帕累托改进采纳；W1/W3杀召回、W2/W4b打穿08覆盖否决
- [x] W5上线（calcTrendState+applyTrendReentry，快照3列，回测同函数）+定稿重跑
- [x] 新基线：全期12.2%、2010起12.9%（差距2.3→1.7pp/年）、防守占比25%、假阳性6/8、08保护不变
- [x] W2+W4b（全期12.9%/2010起15.0%反超买持，代价08少亏58→46pp）留作用户决策项
- [x] 测试288/288+5/5+build全绿，commit+push

## 复盘（追加2）

**归因先于开药方的价值**：直觉答案（"防守系统跑输长牛是宿命"）只对了一半——三桶分解显示54%来自
假阳性、46%来自迟滞尾巴，真危机时机损耗为0。假阳性可修，宿命论会让人错过12.3→12.9的改进。

**W5与被否决的V1是同一均线的两个方向**：V1"趋势之下禁解锁"（收紧方向）-1.0pp被否；W5"趋势之上
不空仓"（放松方向）+0.5pp采纳。同一指标，用在"何时更防守"失败、用在"何时别过度防守"成功——
因为系统的病是防守过度（假阳性89%）而不是防守不足（召回5/6）。对症下药比指标本身重要。

---

# 追加3：核心准确率审计与X1+X3采纳 + moomoo云端接通方案（2026-07-18，93号）

- [x] 准确率成绩单(accuracy-report.mjs可复现)：>15%危机线召回5/5=100%；精确率双口径28.6%严格/71.4%危机重叠；月度混淆矩阵F1 0.55
- [x] 每个错误归因到根：2004-08阈值噪声(X3修)/2024-08萨姆首次假阳性移民失真(X1修)/2018-12与2024-09属"不可安全消除"(与2008顶前入场同构)/2000与2022滞后=框架无估值维的结构盲区
- [x] X1(萨姆锁过趋势门)+X3(纯货币财政共振降reduce)采纳上线：新基线12.4%/-16.2%，纯误报3→2段，危机表零变化；X1b/X2/X4否决
- [x] 回测复用线上calcFinalSignal/applyTrendReentry(单一来源)；357/357全绿
- [x] moomoo保留：根因=OpenD在本地而云端无通道(拓扑问题非bug)；写docs/moomoo-cloud-setup.md(Cloudflare Tunnel/frp两路线)；失败日志区分场景+指数退避
- [x] commit+push

## 复盘（追加3）

**"100%准确率"的结构性反例找到了实证**：2007-09与2024-09在系统特征空间完全同构（联储-50bp+
市场创新高附近）——一个随后-55%，一个随后+20%。任何砍掉2024假阳性的规则同时砍掉2008顶前入场
（X1b实测：08少亏58.1→50.7pp）。准确率的提升空间在"滞后天数"（需要估值/情绪第5维）而非"对错"。

**精确率的表述口径很重要**：严格口径28.6%听起来很差，但危机重叠口径71.4%——把"晚到的正确信号"
记成"错误"是自我抹黑。对外TrackRecord应报双口径。

---

# 追加4：96-100号收束（2026-07-19）

- [x] S5产品化全链路：执行台面板(仅管理员)+边界指令邮件+日度精化(XIRR 40.1%含CAPE层)
- [x] CAPE层用户确认启用(P3档,>90分位→55%仓);O1油价护栏上线
- [x] A再入场加速证伪、B新钱变体N1/N2用户均否决——S5最终形态定稿(五参数表)
- [x] Railway降噪三件套(yahoo429去重/SIGTERM优雅关闭/废弃提示);用户已删MOOMOO_WS_PORT
- [x] 100号：全部决定同步手册/面板/邮件/memory并推送

## 复盘（追加4）

**S5最终形态的五个参数全部有"被否掉的对照"**：全卖(vs半卖)/退防即买回(vs等观望)/一次性买回
(vs分期)/减仓攒现金(vs照买/买QQQ)/30天确认固定(vs趋势条件化)——每行都是一次完整评估的结晶。
执行手册因此不只是规则，是"为什么不是别的规则"的判例汇编，用户动摇时可自查。

**用户否决N2的理由（核心标的只用TQQQ）提示了偏好维度**：数字近中性时用户选择标的纯粹性
而非资金利用率——未来提案时"多一个标的"本身就是成本。

## 115号/112号（2026-07-30 静默运行期周检 + MSFT/META 财报核对）

- [x] 周检发现 7/27-29 三天快照断档：计划任务 72h 执行上限+不重启是根因；已改不限时+每5分钟自拉起×10+解除电池限制
- [x] MSFT FY26Q4 指引记录误档预览稿（$190B/分析师$220B）→ 修正为 maintain/~$175B 会计重述（实际计划不变）
- [x] 检索 prompt 加时间护栏（只采信财报后报道）+ 会计口径护栏（名义变化实际不变判 maintain）
- [x] 云端 Railway 独立实例同被污染 → 启动自愈补丁（按 accession 幂等定点覆盖），push 部署后公网实测收敛
- [x] Q2 结果表补 MSFT/META；三家合计 $111.8B/≈+99.6% 仍翻倍，只待 AMZN（>$47B 即触发"继续加速"锚点）
- [x] 规则文档/README/SKILL/lessons 归档（112号）

## 复盘（追加5）

**"数据修对了"在多实例架构下是个陷阱**：本机手改数据库只修了一个实例，云端 Railway
有独立数据库、当晚被同样污染——发现纯属偶然（检查前端是否要更新时顺手 curl 了公网接口）。
正确姿势是项目已有的启动自愈补丁模式（代码携带修正、幂等、部署即全实例收敛）。
今后任何数据修正先问一句：还有哪个实例有同样的坏数据？

**MSFT 会计变更是未来误报的定时雷**：FY27 起含租赁口径媒体数字系统性变低，"capex 下降"
类报道会周期性出现。护栏已写进 prompt 与规则文档，但 web 检索的 LLM 判定不是铁板——
若未来 MSFT 被自动判 cut，第一反应先查是否口径问题（EDGAR 现金口径免疫，可交叉验证）。

## 116号（2026-07-30 系统性深度审查·第二轮，用户口称"114"，因114/115已用改编116）

- [x] 四路并行代码审查：信号判定逻辑 / 后端基础设施与安全 / 前端一致性与i18n / 回测引擎（共54条发现）
- [x] 以投资专家视角重新审视框架：骨架不动；三条框架外建议（信用利差进攻否决/回测置信区间/对外数字单一来源化）供拍板
- [x] 逐条验证并修复：判定链9处（决议日闪变/N3绕迟滞/stale边界×3/锁龄/僵尸override/宽松票全链齐备/断档迟滞）+ 基建13处（Resend错误语义/双实例角色/管理员种子/N3域名白名单/邮件顺序前移/mcp批量/IP塌缩等）+ 前端12处（双护栏hints×7语言/错误态×2/降档横幅/归因修正等）+ 回测口径5处
- [x] 全量 556 测试通过；完整报告 docs/systematic-review-2026-07-30.md
- [x] 开工时无未部署遗漏（working tree clean 且与 origin 同步）；本轮改动已推送部署

## 复盘（追加6）

**"防护机制在组合边界上反噬规则本身"是一族缺陷**：stale-keep 盖掉 N3、override 重置锁龄、
迟滞时钟跨断档累计、佐证门槛由同一 LLM 输出自证——每条单看都是好机制，两两组合的边界没人看过。
以后新增任何防护机制，评审清单里加一问：它与已有的每个机制在故障日叠加时谁赢？

**邮件库的失败语义必须实测不能靠假设**：Resend SDK 从不 reject，三套精心设计的重试/升级链路
全是死代码，单测还全绿（mock 按想象的 reject 语义写）。教训：对外部 SDK 的错误路径，
先读一遍它的源码再写错误处理；mock 语义要对着真实 SDK 校准。


## 116b号（2026-07-30 三条建议+待议项全部执行，用户拍板）

- [x] 信用利差进攻否决：+60bp/90日阈值（1990年起分布P96实证）；只否决attack不触发防守；cron/payload/前端清单/7语言/SKILL/README全同步；9条新单测
- [x] 回测置信区间：块自助（12月块×10000次），策略−买持年化差90%区间[−0.39,+8.65]pp、P(优势>0)≈93%；复现守卫+报告/SKILL入档
- [x] 对外数字单一来源化：tests/doc-numbers.test.js 把 SKILL/报告数字与引擎json逐一对比，漂移即红灯
- [x] T+1执行敏感性实测：T+1年化12.82% vs T+0 12.13%——头条口径反而保守0.7pp，写入报告局限
- [x] 趋势门价格口径统一（用户单独授权）：复权价源优先，与回测口径对齐
- [x] computeLocks抽出api/locks.js + 8场景漂移测试（线上vs回放镜像逐位对比）
- [x] REPLAY_END自动滚动到最近收官月（防日/月对照错窗）
- [x] 备份AES-256-GCM加密（本机.env已生成钥匙；**用户待办：同钥配到Railway+密码管理器留底**）
- [x] API key哈希化（sha256+前缀展示；存量key与usage底账启动迁移自动脱敏，已冒烟验证）
- [x] JWT吊销（POST /api/auth/logout-all）+ 一键退订（List-Unsubscribe RFC 8058 + /api/unsubscribe）
- [x] Railway已加ADMIN_PASSWORD（用户完成）；574测试全过；全端部署


## 116c号（2026-07-30 收尾批次）

- [x] 月度回测漂移测试：replayMonth vs 线上calc*逐位对比（货币20组合/财政10点/行政48组合），漂移即红灯——第四节承诺清单至此全部清零
- [x] 管理面板补"清除覆盖(回自动)"与"撤销清锁覆盖"按钮（后端auto哨兵此前无界面入口），7语言
- [x] openapi.yaml：进攻档双否决器/降档迟滞/staleFlags(含monetary) 补档
- [x] Railway已加BACKUP_ENCRYPTION_KEY（用户完成）——备份加密全端启用，无剩余用户待办
- [x] 578测试全过，推送部署


## 117号（2026-07-31 Q2检查点提前执行 + AMZN档修正 + 暂定档复检机制）

- [x] AMZN 7/30盘后：Q2现金capex $53.1B/+64.9%；全年指引上修~$200B→~$220B（内存/硬件通胀+AI需求）；AWS backlog $4960亿；2028算力部分预锁
- [x] 四家出齐：Q2合计$164.9B/+87.0%——突破$158.8B"继续加速"锚点，连续第三季加速(+64.0→+80.5→+87.0%)；META"第一个减速者"预测被证伪
- [x] 护栏首战复盘：时间护栏拦住了预览稿类污染，但AMZN档中了新变体"旧指引回声"（两实例分别记consensus推算/旧计划maintained）——N3安全性未破（maintain/raise不触发下修）
- [x] 三层修复：117号启动自愈补丁（两实例定点修正+manual_verified定档）/ 暂定档48小时复检机制（web源每日重检自动纠正，press_release与人工定档豁免）/ prompt加"maintain须本次重申，否则none次日重试"
- [x] 文档归档（Q2结果表/规则文档/SKILL）；579测试全过；推送部署
- [x] 8/8检查点：EDGAR四家10-Q/10-K落齐后共同季翻新2026Q2、N1/N2首次实战翻新、填系统口径行（核对 2026-10-24：5f0d1ef 108号收官核验）


## 118号（2026-07-31 快照补更新，用户口称115号）

- [x] 审视修正：用户提议"每次打开就刷新"改为"过点未更新才补跑"——提前跑会生成数据不完整的早产快照污染track record（美东21:00是有意设计）
- [x] utils/catch-up.js：期望快照日期（ET 21:45分界）+ 触发/30分钟冷却/互斥控制器（11条单测）
- [x] 双触发源：每小时看门狗cron（用户没打开页面也自愈——顺带修复"21:00失败要等次日才重试"的旧缺口）+ /api/signal与/v1/signal访问触发
- [x] 前端：catchUp横幅（7语言）+ 30秒轮询x10次，新快照落库自动刷新
- [x] README可信度工程第⑤层/SKILL/openapi归档；590测试全过；推送部署

# 130号：判断指标复盘与升级（2026-10-30）— 已完成

- [x] MSFT CapEx 误报：下修归因 cutDriver，供给/交付后移、降价、会计口径归维持；启动补丁撤销 N3（632aa6e）
- [x] 货币维：FOMC 按兵不动当天护栏让位；财政维：PCEPI 失败不退名义口径（632aa6e）
- [x] 行政维 EPU 迟滞 >80 进 / <75 出（回测中性）；油价判定改 WTI 现货（67fbf56）
- [x] CapEx 统一大写、增速变化(pp)展示行、SpaceX(含xAI) CapEx 观察名单（b1e10c6）
- [x] 回测报告局限补财政 MTS 一次性会计调整（01ccbd0）
- 复核：本机与云端均已部署；10-29 快照 aiSupply=loose / monetary=loose / fiscal=neutral / admin=tight → reduce；
  AMZN 10-29 财报自动检测为维持（2026 现金 CapEx ~$220B，Q3 单季 $54.2B/+68.4%），未误录 N3
- 观察：四家 Q3 10-Q 全部入 EDGAR 后 CapEx 共同季才翻新到 2026Q3（目前仍显示 Q2，属正常）

# 131号：定价与付费墙执行 + Stripe + Track Record 更正留痕 + S5 分档再入场（2026-12-25）

- [x] 新档位：Free / Pro $9月或$79年 / Builder $29月 / Enterprise $999年 / RapidAPI $19.99月 20k日（ULTRA 下架）
- [x] 更正：Stripe 产品/价格/webhook 误建在 HousingSentinel 所在账户，已全部停用（无订阅）
- [x] 后端：builder/enterprise 配额、subscription_tier 生效档、到期降 free、free 自选 1 个、free/keyless API 历史 30 天
- [x] `/api/billing/checkout` + `/api/stripe/webhook`（验签/开通/续费/到期，自动发对应档位 key）；前端 `/pricing` 页 + 7 语言文案
- [x] Track Record 文案：全部「不可篡改」改为「每日归档、更正留痕」；新增 corrections JSON/接口/页面区块，记录 2026-12-08 更正
- [x] README / docs（pricing-and-ops、publishing-guide、listing-materials、admin-guide）/ OpenAPI / llms.txt / SKILL 同步
- [x] 测试：backend 923 项（新增 billing 12 项 + builder/enterprise 5 项）、frontend 42 项、构建通过
- [x] S5 分档再入场回测（7/10/14/20 天 × 1/3、10 天 × 1/2）：仅 20 天 +0.51pp 且危机年不变，结论维持 30 天不变
- [x] 盘中风险雷达方案文档（只告警不改判定，默认关，待确认行情源后实施）
- [x] webhook 修复：只认本项目价格（原先未知价格按 pro 兜底）、状态以回查为准、并发只发一把 key
- [x] StockSentinel 独立账户 acct_1UqZ4vLa19afLT3b：产品/5 价格/webhook 已建，Railway 两个变量已写，沙盒端到端通过（scripts/stripe-e2e.mjs）
- [x] Resend 发件域名：2026-12-26 已由用户添加并验证 `sheldontek.com`；Railway 写 `RESEND_FROM` / `RESEND_REPLY_TO`，真实付款邮件已用新发件人发出
- [x] 网站直接显示/重置 API key（邮件并行）；防重复订阅；换购沿用同一把 key 并同步档位；登录后回到定价页
- [x] 定价页修复（2026-12-26）：Pro 月付/年付按钮未登录时显示成两个一样的按钮 → 每个按钮写明方案与价格；RapidAPI 卡片加商品页链接并注明价格以商品页为准
- [x] 客户自助门户（2026-12-26）：`POST /api/billing/portal` + 定价页「管理订阅 / 取消订阅」按钮；升级后旧订阅自动设「期末取消」；记录 `stripe_customer_id` / `stripe_subscription_id`
- [x] 2026-12-26 真实 $9 付款测试：webhook 开通 pro、网站显示 key（10,000/日）、邮件发件人已换；门户真实页可用（取消按钮受 hCaptcha 保护，自动化过不了）；订阅已用 API 设期末取消；沙盒升级路径 E2E PASS（scripts/stripe-e2e-upgrade.mjs）
- [x] Resend 发件域名：2026-12-26 已由用户添加并验证 `sheldontek.com`（自动配置 Cloudflare）；Railway 写 `RESEND_FROM` / `RESEND_REPLY_TO` 并实测（管理员 Gmail 收信）
- [x] RapidAPI 识别已生效并线上实测（PRO 20,000 / BASIC 25 / 伪造 25）；待用户网页后台改价下架 ULTRA
- [x] 2026-12-26 $9 退款已完成（受限密钥加 Charges/Refunds 写权限后 API 退款（退款对象 ID 已脱敏 re_…，全额 $9））；测试账号可考虑在管理后台禁用
- [x] 客户门户配置 `bpc_1UqmTtLa19afLT3bSGktIrsF` 已建并写入 config；受限密钥已加 customer_portal_write、subscription_write 权限并实测
- [x] 后端识别 RapidAPI 订阅者（RAPIDAPI_PROXY_SECRET），付费套餐 20,000 次/日
- [x] 盘中风险雷达已实现，默认关闭（RISK_RADAR_ENABLED / RISK_RADAR_ALERT）
- [x] 待用户：RapidAPI Proxy Secret 在 Studio → My APIs → Stock Sentinel → Hub Listing → Definitions → Security 标签（不是 Console → Security，也不是 Application Key）；放进 `_shared/.env` 的 `RAPIDAPI_PROXY_SECRET` 后写 Railway
- [x] 2026-12-26 RapidAPI 后台改价：PRO $19.99/月、20,000 次/日（Recommended）；ULTRA 已隐藏（隐藏而非删除，老订阅者保留到期）；Hub 定价页已核对
- [x] 2026-12-26 新域名：`stocksentinel.sheldontek.com`（Vercel，CNAME + TXT 验证）与 `api.stocksentinel.sheldontek.com`（Railway，CNAME + TXT 验证）已上线，HTTPS 200
- [x] 2026-12-26 代码/文档替换新域名（index.html canonical/OG、robots、sitemap、llms.txt、privacy、router.js、openapi.yaml、mailer、mcp、README、billing、stripe-setup）；server.js CORS 白名单加新站并保留旧站
- [x] 2026-12-26 Railway 变量 `FRONTEND_URL` / `BACKEND_PUBLIC_URL`；Stripe 门户 default_return_url 与 webhook URL 已切新域名
- [x] 2026-12-26 用户拍板：先用 `stocksentinel.sheldontek.com` 子域；独立域名（.org / .io 等可注册）等有付费用户或对外投放时再买；邮件保持 `hello@sheldontek.com` 收、`noreply@sheldontek.com` 发，将来若用独立域名发信再做 MX/Resend 验证/Railway 变量切换

## 2026-12-26 复核

- 后端 948 项通过、前端 49 项通过；新域名 HTTPS 证书有效；经新站 `/api/signal` 200；新 API 子域 webhook 无签名返回 400（路由可达，验签生效）
- 邮件继续用 `noreply@sheldontek.com` 发、`hello@sheldontek.com` 收（Google MX 不变）；若将来改用独立域名发信，需在 Resend 另行验证

# 132号：全面深度检查（2026-12-26，用户要求）

> 范围：后端全部代码、网站前端、MCP/skills、文档/README/OpenAPI/llms.txt/SEO 文件。StockSentinel 没有小程序端（小程序在 HousingSentinel 项目里）。

- [x] 并行派 4 个子代理审查：① 后端 API/鉴权/计费/限流 ② 后端数据管线/信号/研究/邮件/定时任务 ③ 网站前端（视图/组件/状态/路由/i18n/测试） ④ MCP/skills/OpenAPI/SEO/GEO/文档一致性
- [x] 人工逐条复核子代理发现的问题（对照 tasks/lessons.md 排除既有设计），确认根因
- [x] 修复确认的问题（小步提交），每条补测试
- [x] 跑后端 + 前端全量测试与构建，线上验证（新域名站点/API/webhook）
- [x] 更新 README、docs、GitHub 项目简介，提交推送并确认部署

## 132号复核（2026-12-26）

### 已修复（代码）

后端：
- B1 限流桶键无上限 + 过期桶永不回收（OOM 风险）：`utils/ip-rate-limit.js` 键长哈希上限 200、每窗口清扫过期桶；`api/auth.js` 登录限流键改用 email 哈希。
- B3 `effectiveTierFor` 把显式 free 订阅用户判成 pro：改为按档位排名取最高，显式 free 返回 free；补测试。
- B4 远程 MCP `get_signal_history` 绕过 30 天免费墙上限：改用 `resolveHistoryLimit`，描述与 `mcp/index.js` 同步。
- B5 RapidAPI 档 ask 403：`ASK_DAILY_LIMITS` 补 `rapidapi: 50`，`takeAskQuota` 档位归一修正。
- B7 手动长期订阅被旧订阅删除事件清掉：`billing.js` 识别无到期时间的手动档位。
- B9 乱序 webhook 事件误取消新订阅：`cancelSupersededSubscriptions` 跳过比保留订阅更新的订阅。
- B10 并发重置 key 出现双 key：先禁用旧 key 再建新 key。
- P1 告警"先记去重标记后发送"（发送失败永不重试）：`fed-coverage.js`、`fomc-calendar-check.js`、`daily-report.js` 改为发送成功才落去重标记。
- P2 非决议日页面访问/看门狗也全量拉 10 条 FRED 序列：`fed-refresh.js` 加轻量短路（日历→Fed RSS/声明探测临时会议→无决议直接返回）；补 4 条测试。
- P3 研究采集 failed 3 次后永久跳过：改为 7 天冷却自动重试，`scripts/research-ingest.mjs --retry-failed` 立即重试；补测试。
- P4 退订端点 `timingSafeEqual` 按 UTF-16 长度比较，非 ASCII 会抛 500：改按 Buffer 字节长度。
- P5 备份 dated 文件名用 UTC 日期（21:00 ET 备份成次日）：改用美东日期 `todayET()`。
- P6 缺 `OPENROUTER_API_KEY` 时直接 throw，使本机 Claude 网关兜底不可达：`research/models.js`、`research/llm.js`、`api/daily-report.js` 改为 OpenRouter 或网关任一可用即可；补测试。
- P7 `refreshXbrlFacts` 空结果仍先 DELETE 清空旧事实：空结果保留旧行并告警。
- P8 邮件退订链接靠 `replace('</div>\n  ')` 注入脆弱：改显式 `<!--UNSUBSCRIBE-->` 占位符。
- P9 EDGAR User-Agent 旧邮箱 `admin@stocksentinel.app` → `hello@sheldontek.com`（同步测试）。

前端：
- F1 `WatchlistPanel.vue` 使用 `i18n.global.t` 未导入 i18n（401/429 文案报错）：补 import。
- F2 `auth.init()` 网络失败也置 `checked=true`（一次抖动整页显示未登录）：网络失败保持未检查，5 秒冷却后下次导航重试；补测试。
- F3 隐私政策更新（Stripe/Resend/Vercel/处理方/密钥短暂展示/联系邮箱）；新增 `terms.html` 服务条款；全站页脚加 Privacy/Terms/联系链接（7 语言）。
- F4 `index.html` JSON-LD offers 旧价 $9.99 → 各档 Offer（Pro $9/$79、Builder $29、Enterprise $999、RapidAPI $19.99）。
- F5 `llms.txt` 删"管理员签发"旧句，补 RapidAPI、各档 ask 额度、30/365 天历史、定价/隐私/条款链接。
- F6 定价页付款后 40 秒超时无提示、升级场景只看 key 前缀即"成功"：升级按档位变化轮询，超时显示 `keySlow` 提示（7 语言）。
- F7 管理后台 `TIER_LIMITS` 缺 builder/enterprise/rapidapi 显示 `x/undefined`：补齐。
- F9 定价页"当前方案"显示原始 tier 代码与 ISO 时间：本地化档位名与日期。
- F10 TrackRecord 更正字段 `final=reduce` 等内部代码：本地化显示（7 语言新增 track.corr* 键）。
- F11 已登录访问 `/login?redirect=/pricing` 一律回首页：回站内 redirect（防开放重定向）；补测试。
- F12 ResearchView 不响应浏览器前进/后退改 `?ticker=&quarter=`：加 watch。
- F13 路由切换只改 title/description，og:url/og:title 停在首页：同步。
- F14 删除本地过期 `frontend/dist`（旧域名+旧价，未跟踪构建产物）。

文档：
- D6 `backend/openapi.yaml`：否决器编号 ①③②→①②③、"两者"→"三个"、日期"2026-07-30 起，2026-08-04 扩充"；补 RapidAPI 鉴权、401 invalid_api_key、30/365 天历史、各档 ask 额度。
- D8 README：线上地址导航、neutral 档名、档位价格表、curl 示例、环境变量补 STRIPE/RESEND/FRONTEND_URL/RAPIDAPI/RISK_RADAR/FED_*、联系与许可；删"付费订阅墙待启用"。
- D10 `docs/admin-guide.md` 订阅管理段更新为 Stripe 自助 + 手动兜底 + 升级语义。
- D11 `docs/pricing-and-ops.md` 档位表去掉 Pro 的"邮件/档位提醒"（所有用户都有）、Builder 文案与定价页一致；7 语言 `builderFeatures` 同步。
- D5 `docs/listing-materials.md`、`docs/publishing-guide.md`：旧域名→新域名、watch→neutral、ULTRA/改价/RapidAPI 订阅者计数、隐私 URL、sitemap 4 页、Stripe 已上线。
- D12 `backend/tests/mcp.test.js`：标题 6→8 工具，新增描述一致性 + `resolveHistoryLimit` 测试。
- D13 `mcp/index.js` 版本注释、`mcp/server.json` 增 `STOCKSENTINEL_API_URL` 可选变量、`mcp/README.md` 额度更新。

### 复核后不改（记录理由）
- B2 Vercel 重写后 `/api/*` 的 `req.ip` 是否共享桶：不确定、改动风险高，保持现状。
- B6 `/v1` 分钟闸 120/min 对 Enterprise 偏低：现有设计，未改。
- B8 已有手工同档 key 时付款页空白：可接受，未改。
- B11 注册 409 暴露邮箱已注册：常规产品行为，未改。
- B12 注册默认开启示警邮件：文档口径改为"开启提醒后发送"（隐私政策已写明），未改代码。
- B13 ask 4kb 请求体限制实际无效：低风险，未改。

### 验证
- 后端 `npx vitest run`：63 文件 / 957 通过；前端 `npm test`：7 文件 / 52 通过；`npm run build` 成功。

## 133 号 · 主站与 API 切到 stocksentinel.org（2026-12-26 晚）

### 做了什么
- 买域名：Cloudflare Registrar 购买 `stocksentinel.org`（首年 $8.50，续费 $11.20/年，自动续费开，WHOIS 隐私免费，卡尾号 9022）。
- DNS（Cloudflare zone，均 DNS only）：`@` A `76.76.21.21`（Vercel）；`www` CNAME `cname.vercel-dns.com`；`api` CNAME `pk30pjfa.up.railway.app`；`_railway-verify.api` TXT `railway-verify=…`。
- Vercel：项目 `stock-sentinel` 绑定 `stocksentinel.org`、`www.stocksentinel.org`；旧 `stocksentinel.sheldontek.com` 与 `www.stocksentinel.org` 设为 301 → `https://stocksentinel.org`。
- Railway：服务 StockSentinel 自定义域名 `api.stocksentinel.org`（certs 已自动签发）；环境变量 `FRONTEND_URL=https://stocksentinel.org`、`BACKEND_PUBLIC_URL=https://api.stocksentinel.org`。
- Stripe：webhook endpoint 改为 `https://api.stocksentinel.org/api/stripe/webhook`；客户门户 default_return_url 改为 `https://stocksentinel.org/pricing`。
- 代码/文档 20+ 文件域名替换（canonical/OG/JSON-LD/llms.txt/sitemap/robots/OpenAPI/README/MCP 默认地址/邮件默认 BACKEND_PUBLIC_URL/billing 默认 FRONTEND_URL/vercel.json 重写目标）；`server.js` CORS 白名单加新域（apex+www），旧子域与旧 Vercel 域名保留；`frontend/index.html` 加新域 GSC 验证 meta。
- `mcp/package.json`、`server.json`、`index.js` 升 1.1.2（默认 API 地址改为 api.stocksentinel.org）。1.1.2 已由用户发布到 npm 官方源（此前的 ENEEDAUTH 来自默认的 npmmirror 镜像，属误判）。旧 `stock-sentinel-eight.vercel.app` 也已设 301 到 `stocksentinel.org`。
- GitHub homepage 改为 `https://stocksentinel.org`。
- IndexNow：POST `api.indexnow.org/indexnow` 推送 host `stocksentinel.org` 的 4 个 URL，返回 202。
- GSC：新建网址前缀资源 `https://stocksentinel.org/`（HTML 标记验证，已自动验证成功），已提交 `/sitemap.xml`（成功，4 页）。另建了网域资源 `stocksentinel.org` ，后用 DNS TXT 验证成功并提交 sitemap（成功，4 页）。
- Bing：用 Google 账号登录 Bing Webmaster Tools，已加站 `https://stocksentinel.org/` 并提交 sitemap（状态 Processing）；IndexNow 也已推送。

### 验证（2026-12-26 晚）
- 后端 63 文件 / 957 测试通过；前端 7 文件 / 52 测试通过；`npm run build` 成功。
- `https://stocksentinel.org/` 200，canonical/og:url/JSON-LD 均为新域；`/pricing` `/track-record` `/llms.txt` `/terms.html` `/privacy.html` `/sitemap.xml` 均 200；sitemap 4 条全为新域；robots 指向新 sitemap；两条 `google-site-verification` meta 在线。
- `https://www.stocksentinel.org/` 301 → `https://stocksentinel.org/`；`https://stocksentinel.sheldontek.com/pricing` 301 → `https://stocksentinel.org/pricing`。
- `https://api.stocksentinel.org/v1/signal` 200、`/api/signal` 200、`/v1/openapi.yaml` servers 为 `https://api.stocksentinel.org/v1`；`POST /api/stripe/webhook` 无签名 400（路由存在、验签生效）；CORS 对 apex 与 www 均返回 `access-control-allow-origin`。
- 旧 `https://api.stocksentinel.sheldontek.com/v1/signal` 仍 200。
- 提交：`b698672`（域名迁移）、`f1208fa`（GSC 验证 meta），已推送 main。

### 未做 / 待用户
- npm 发布 MCP 1.1.2（已完成）：官方源 latest = 1.1.2，shasum 与本地包一致。
- 轮换 RapidAPI 网关注入的 Pro key（已完成）：新 key id 5（`sk_ss_2f0bfb…`）已写入 Gateway，旧 key id 3 已禁用，禁用后经网关实测 200。
- RapidAPI 订阅者识别（已修复，`faff529`）：网关给每个请求注入 X-API-Key，原 `resolveTier` 先看 key，BASIC 实测拿到 10,000 次/日。改为先核对 RapidAPI 身份再看 key；补测试（旧代码失败、新代码通过），后端 958 通过；部署后经网关实测 BASIC limit=25、连续调用 24→23。PRO 20,000 仅自动测试验证，未用真实 PRO 订阅实测。以后更换 Proxy Secret 必须 RapidAPI 与 Railway 同步，否则订阅者会落回注入的 Pro key 共用 10,000 次/日。
- RapidAPI Proxy Secret：用户 2026-12-26 决定暂不轮换。
- RapidAPI（已完成）：重新导入 OpenAPI 后端点列表已出现 `research` 组；Website、Base URL、长描述均为新域，公开页已核对。
- 发信已由用户在 Railway 改为 `Stock Sentinel <hello@sheldontek.com>`（变量已核对，未发测试邮件）。

## 134 号 · 全面深度检查（2026-12-26 深夜，域名切换与 RapidAPI 修复之后）

范围：网站前端（Vue）、后端（Express）、MCP 包、Claude Skill、文档与部署配置。本项目没有小程序端（用户消息里的「小程序版」是通用措辞，HousingSentinel 才有）。
- [x] 自动检查：旧域名/旧价格/旧档名残留、测试、构建、密钥泄漏
- [x] 子代理并行审查：前端 / 后端接口与计费 / MCP+脚本+文档
- [x] 逐条复核发现，修复并补测试
- [x] 线上验证（stocksentinel.org、api.stocksentinel.org、/mcp、Stripe webhook、301）
- [x] 提交推送、发布（MCP 版本是否需要升）、GitHub 简介/README

### 修复（三路只读子代理报告已逐条核实）
前端：
- 定价成功页等待激活基线改为点付款前存入 sessionStorage 的快照（原基线在 webhook 先到时误报超时；过期重订会因旧 key 前缀立即误判成功）。
- AdminPanel 历史行 `signal='auto'` 与 `'cleared'` 同样显示「已清除」，不再露出 `signalPos.auto`。
- client.js 保留 `err.code`/`err.limit` 与后端可读 message；WatchlistPanel 对 `watchlist_limit` 显示本地化升级提示（7 语言新键 `error.watchlistLimit`）。
- UserPanel 编辑订阅增加档位选择（free/pro/builder/enterprise；空=不改），`listUsersWithStats` 补选 `subscription_tier`。
- 定价页「管理订阅」仅在用户是 Stripe 客户时显示（/user/me 新增 `hasStripeCustomer`）；Researcher 轮询卸载后不再续排定时器。
- redirect 参数排除 `/login` 自身（router.js 与 LoginView），修复登录后循环重定向。
- S5Panel `spxAboveSma10` 用 `!= null`、playbook 缺失不再崩；AiChainPanel 的 OpenRouter 来源行改 i18n（`aiChain.modelUsageSource`），全角括号改 ASCII。
- 条款（zh/en）：升级时新订阅立即按全价计费、旧订阅期末取消、重叠期不按比例抵扣；隐私政策补大语言模型服务商与 RapidAPI 两个处理方。
- llms.txt：track-record 存档实际最多 365 天，改掉 “not limited”。
后端：
- `/v1` 分钟闸改为带 key 请求按 key 哈希分桶（120/min），另加 IP 天花板 1200/min 防轮换随机 key；限流消息不再一律写 per IP。
- `getApiKeyRecord` 异常不再当无效 key 缓存 5 分钟（改抛 500 可重试）。
- 用量表满清空重载后重新读取该键计数；跨日/定时刷盘按条目所属 UTC 日分组落库，日切删除前先刷昨日未落盘计数。
- `takeAskQuota` 对 RapidAPI BASIC 提示 `ask_not_in_plan`（升级 PRO），不再误导去领 free key。
- `/api/admin/api-keys/:id` PATCH 先校验 userId 再写库（原顺序会半更新）。
- billing：`/key/reset` 按用户串行化（并发不再留两把有效 key）；管理员禁用的 key 不再被重置/续费事件自动补发；已有同档手工 key 的付费用户仍签发 Stripe key；价格 ID 不认识时回退 `metadata.plan` 识别（改价后老订阅仍有效）；checkout 加 per-user 10/min；portal/free-key/reset 限流改为按用户。
- 新增 `POST /api/billing/free-key`：登录用户自助领取一把 free key（250/日，一人一把；付费用户 409），`GET /api/billing/key` 也返回 free key 前缀，free key 可重置 → 兑现定价页 Free 档 250 次/日承诺。
- 示警邮件部分/全部失败、事件刷新失败发运维告警邮件；`/api/user/me` 加 hasStripeCustomer。
- 子代理报告里“mcp.js 版本 1.1.1”已在本轮前半段修复（1.1.2）。
文档/MCP：
- vercel.json `/api/*` 重写改指 `https://api.stocksentinel.org/api/$1`（原仍指 Railway 旧域名）；pricing-and-ops/publishing-guide/SKILL/mcp README/README/llms.txt 同步（见本轮前半段）。
- mcp/package.json 加 repository/homepage/engines，lock 同步 1.1.2；删除误跟踪的 3 个 `__pycache__/*.pyc`。
- free key 领取说明写入 README / pricing-and-ops / mcp README。
未改（理由）：
- `trust proxy 1` 与 Vercel 代理是否塌缩客户端 IP：无法在线验证 Railway 的 XFF 组成，改动风险大于已知收益，保留现状并观察。
- 同档月付→年付仍 409（产品决定：需 Stripe 门户 subscription_update 或先取消再购），条款已写明。
- `mcp/package.json` 的 `license: MIT` 与 README「未声明开源许可证」矛盾：法律口径待用户决定。
- `openapi.yaml` 仍 3.0.3（RapidAPI/GPT Actions 导入兼容），未升 3.1。
- `PricingView` 订阅 active 但 tier 为 NULL 时显示 Pro 与后端 effectiveTierFor 兜底 pro 一致，未改。
### 验证
- 后端 `npx vitest run`：63 文件 / 964 通过（新增 6 个用例）；前端 `npm test`：7 文件 / 54 通过；`npm run build` 成功。

## 134 号追加（用户反馈后，2026-12-26）
- [x] Track Record 网站存档真的不限 365 天：`/api/signal/history` 不传 limit 返回全部、limit 上限放大到 50000；`getSnapshotHistory(null)` 取全部；TrackRecordView 不传 limit；llms.txt 改回 not limited（注明 /v1 仍 365 天 / free key 30 天）。
- [x] 许可证：`mcp/package.json` 改 UNLICENSED，README 对齐「保留所有权利」；MCP 升 1.1.4（package/lock/server.json/index.js/backend/api/mcp.js），待用户 npm publish（--registry=https://registry.npmjs.org/，需 OTP）；npm 1.1.3 元数据仍为 MIT。
- [x] 方案自由切换（代码侧）：billing 门户开放 subscription_update（4 个站内价格、create_prorations）；`processStripeEvent` 同订阅降档不再判 superseded；定价页有 Stripe 客户时方案按钮改走门户并提示可在门户内切换（7 语言 switchPlan/switchHint）。
- [x] ~~Stripe 门户配置实际更新~~ 134号追加二已结：门户 `subscription_update` 受 Stripe 限制不可用，门户只做取消/发票/付款方式，换档改走 `/api/billing/switch`（线上门户配置未变）
- [x] trust proxy：实测直连 Railway 两跳（客户端, 边缘节点），Vercel 重写会塌缩为 Vercel IP；改 `trust proxy 2` + 前端生产直连 https://api.stocksentinel.org/api；已删临时诊断端点并修复误留的 `});`（6af3ed4 部署 SUCCESS）。
- [x] openapi.yaml 保留 3.0.3（RapidAPI/GPT Actions 导入器兼容；3.1 需把 4 处 nullable 改类型数组，收益低风险高）。
### 追加验证
- 后端 63 文件 / 966 通过；线上：/api/__ipdebug 404、/api/signal 200、/api/signal/history 全量 172 条、CORS 预检 204 + ACAO、stocksentinel.org/llms.txt 为 not limited、线上 bundle 含 api.stocksentinel.org 与 switchPlan/switchHint/claimFreeKey。

### 134 号追加二：门户换方案被 Stripe 限制 → 改为自建 /api/billing/switch（2026-12-26，提交 8860312）
- [x] `--portal` 实际运行报 400：`Prices for the same product and currency must have unique billing intervals`——门户 `subscription_update` 要求同一产品同一周期只能一个价格，站内 Pro 月付/Builder 月付、Pro 年付/Enterprise 年付冲突，门户无法实现换档。门户脚本改回只做取消/发票/付款方式（线上门户配置未变）。
- [x] 新增 `POST /api/billing/switch {plan}`（`switchSubscription`）：直接改当前订阅 item 价格，`proration_behavior=create_prorations`（差额计入下期账单），清 `cancel_at_period_end`，写 `metadata.plan`；只认本项目订阅、单 item；改价后立即走 `handleStripeEvent` 同步档位/key。定价页方案按钮改调该接口（确认弹窗 + switched/already 提示，7 语言 switchHint/switchConfirm/switched）；条款 zh/en 与 docs/pricing-and-ops 同步。
- [x] 后端 63 文件 / 974 通过（billing 新增 8 个 switch 用例）；前端 7 文件 / 54 通过；build 成功；线上 `/api/billing/switch` 无 token 返回 401（路由已上线）、bundle 含 billing/switch 与 switchConfirm/switchHint、terms 已更新。
- [x] ~~npm 1.1.4 发布~~ 已由用户发布（registry latest=1.1.4，license=UNLICENSED）

- [x] npm 1.1.4 已由用户发布：registry latest=1.1.4，license=UNLICENSED（1.1.3 的 MIT 元数据待 `npm deprecate`，需 OTP）。

## 134 号追加三：子代理审查修正 + RapidAPI 商品页更新（2026-12-27，提交 757d9af）
- [x] 升档（更高档或同档月付→年付）改 `proration_behavior=always_invoice` + `payment_behavior=error_if_incomplete`，卡被拒返回 402 `payment_failed`（原 create_prorations 会把 Pro 年→Enterprise 年约 $920 差额拖到下次续费）；降档仍 create_prorations 计入下期。
- [x] `past_due` 订阅禁止自助换方案（409 `subscription_past_due`），先经门户更新付款方式。
- [x] 当前方案且 `cancel_at_period_end=true` 再点当前方案 = 恢复自动续费（200 `resumed:true, changed:false`）；切换提示写明会恢复续费；7 语言新增 switchedResumed/renewResumed/paymentFailed/pastDue。
- [x] `/api/user/me` 加 `stripeManaged`（有效订阅且有 stripe_subscription_id）；已过期取消订阅清空 id；前端 canManage 用 stripeManaged（管理员手工授权的老 Stripe 客户不再被锁死）。
- [x] CORS 白名单加 Vercel 预览域正则；live-scorecard 支持 STOCKSENTINEL_API_KEY（无 key 警告匿名只 30 天）。
- [x] 验证：后端 63 文件 / 979 通过，前端 7 文件 / 54 通过 + build 成功；推送后 Vercel（fqnz19cda）与 Railway 均已上线：`/api/billing/switch` 无 token 401、预览域 Origin 预检返回 ACAO、evil.example.com 无 ACAO、线上 PricingView 分块含 stripeManaged/paymentFailed/pastDue/resumed、主包含 billing/switch。
- [x] RapidAPI 商品页（用户登录后用浏览器更新）：Short/Long Description 更新并线上核对；Docs tab 补英文 Base URL/端点/配额/链接（About 页不再显示 Documentation is not set）；公开 pricing 页 = Basic $0 25/日、Pro $19.99 20,000/日 Recommended、MEGA 被 RapidAPI 标 Deprecated（$0 500k/月，不可新订阅）；ULTRA $49.99 未公开。Studio 套餐编辑弹窗无删除/隐藏按钮，MEGA/ULTRA 无法从 UI 清掉。
- [x] 更正上一条：公开页的「Basic Deprecated」不是 MEGA，是账号所有者自己仍订阅的旧版 BASIC（500k/月）；未登录访客只看到 Basic、Pro。
- [x] RapidAPI 端点描述改英文；补建缺失的 `/ai-chain`、`/stock/{symbol}`（原经网关 404，现实测 200）。保存约需 14 秒才落库，改完必须重新加载核对。
- [x] 所有者账号已从旧版 BASIC 换到新版 Basic（用户同意，$0）；定价页不再出现 Deprecated，网关实测 requests-limit=25。

## 135 号 · 两个目标对照评估与推进计划（2026-12-27）

出发点：① 投资——判断 AI 产业链瓶颈、买什么、怎么买、怎么卖；② 投机——策略回测、模拟盘、实盘工具。

### 现状核对（2026-12-27）
- 投资：四维宏观档位（attack/neutral/reduce/defense）上线并有 26 年回测、每日实跑、Track Record；S5 执行手册只管 TQQQ 定投；`/api/ai-chain` 七个环节（model/cloud/chip/memory/optical/packaging/power）有相对表现排名，但瓶颈只有一条**手工**记录（optical：InP 激光器 LITE/COHR/SIVEF/AAOI/AXTI，source=manual）；model 环节无数据（validTickerCount=0）；研究笔记 8 家公司，已暂停自动生成。
- 投机：假设 19–24 六个模拟盘（19–23 自 2026-10-25/26，24 自 2026-12-28），自动执行 + 同天成交 + 邮件 + 只读看板（本地 paper_status.json + MCP）；回测框架可复用；实盘只有工具、手工逐笔确认。
- 缺口：无「瓶颈→标的→仓位→买卖条件」链路；瓶颈判断无数据支撑、无更新节奏；投机样本仅 2 个月且六策略高度同涨同跌（都押 TQQQ/纳指），无基准对照。

### 计划
- [x] P1 投资·瓶颈 v1（2026-12-27）：`backend/api/bottleneck-evidence.js` 每日随产业链数据刷新——EDGAR 全文检索近 120 天各环节公司申报里供不应求/产能受限/交期/售罄措辞的命中次数，附 SEC 原文链接，写入 `bottleneck-evidence.json` 并由 `/api/ai-chain` 的 `evidence` 字段给出；实测光模块 6 次（COHR、MRVL、AAOI）第 1、芯片 4 次第 2。只是线索，不改卡点结论。原句：把手工注记改成有日期、有依据的「瓶颈观察表」（每季财报季复核一次；判据写死：哪一环扩产受限/交期最长/涨价或紧缺被管理层点名）；补 model 环节数据或明确标注不适用
- [ ] P1 投资·个人执行卡（待用户拍板规则，不进公开产品）：瓶颈候选名单、仓位上限、买入条件（与档位的关系）、卖出条件（N3 下修 / 逻辑破坏 / 止损）
- [x] P1 投机·测量（2026-12-27）：paper_status.json / MCP `get_paper_performance` 加 `benchmarks`（SPY −2.28%、QQQ −3.18%、TQQQ −17.49%，自 2026-10-23 收盘买入持有）。原句：paper_status 与看板加基准（SPY、QQQ、TQQQ 同期买入持有），每日对照
- [x] P2 2026-12-28 H24 首日后核对成交/止损/对账/滑点（2026-12-29 完成，见下）
  - H24：成交、止损触发、持仓与现金对账、滑点均已核对，未见异常；券商费用查询无返回值，账本按 0 记，费用未核实。成交与收益数字只留在私有账本和看板。
  - H25：defense 空仓，运行正常。`last_month_funded` 原为 None，会在创建当月月末重复入金；用户 2026-12-29 拍板对齐 H24/H26，改为创建当月，账本同步，补 `test_creation_month_not_funded_again`，H25 测试 11 通过。
  - H26：defense 空仓，运行正常。
- [ ] P2 2027-01-26 左右 19–23 季度评估（满 3 个月）：各策略去留、相关性报告；评估前不改策略
- [ ] P2 用户拍板后：投资执行卡落成文档 + 小仓位试运行计划
- [ ] P3 瓶颈数据自动化（财报︎热线/指引里点名的供应紧张环节抽取）——先看 P1 观察表用 1–2 季后再决定是否值得做

## 140 号 · H24 升级到 Martin Luk 策略 v2（2026-12-29）

来源：`C:\Users\Administrator\Desktop\martin-luk-strategy-v2.md`。只改假设 24，不碰 19–23、实盘、港股 08095。
用户拍板：停手/广度保留 12-27 版；做空用融券为主；一次全量 v2。

- [x] P0 能力核查：模拟盘 MARGIN 账户、power > cash（融资可用）；SDK 有 SELL_SHORT/BUY_BACK；K_WEEK 周线、ETF 日线可取；弱势股筛选器可用（406 只）；SNDQ/SOXS 等反向 ETF 可取。卖空实测单被 auto 模式拦下，等第一笔信号时看券商是否接受（拒绝会记「券商拒绝做空」并放弃该候选）。
- [x] P1 仓位：risk 默认 0.3% / 试水 0.25%；仓位计算资金 = 本金 + 0.5×浮盈；杠杆资格 = QQQ 多头且净值 > 投入 → 总敞口 250%、单只 50%，否则 100% / 20%；总风险 2%；空头持仓、权益、对账按方向处理。
- [x] P2 多头：选股不跟跌标记；11.4 相对强度持有例外 + 止损上移；7A 假跌破抄底（QQQ 支撑 ≤2%、跌破前低 5 分钟内收回、均线附近止盈）。
- [x] P3 做空：12 反弹做空（QQQ 空头、50 日 EMA 下、板块 50EMA/第一次反弹/EMA9 减半）；12A 暴涨后做空（9 周 EMA 偏离 ≥10×ADR20、跳空高开、破 VWAP、跌破前低、快速下跌/3 日到期）；12A.4 第二次做空；信号记录加 side/env/仓位资金等字段。
- [x] P4 `docs/h24-martin-luk-playbook.md` 升 v2；`paper_publish.py` 持仓带 side；H24 测试 28 通过 + publish 2 通过。
- [ ] 上线后观察：第一笔融券卖空是否被模拟盘接受；空头/杠杆敞口表现；50 笔或 3 个月再评估默认值
