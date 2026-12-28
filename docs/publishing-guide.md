# 发布与分发指南（外部动作逐步教程）

> 本文是股哨兵 AI 变现体系的外部发布操作手册。代码侧全部就绪（commit 3718af5），
> 以下动作需要账号所有者本人完成。每一步都写明"在哪里、点什么、输入什么"。

---

## 第一步：发布 MCP 包到 npm ✅ 已完成（npm 最新 v1.1.4，license 为 UNLICENSED；1.1.3 的 MIT 元数据已 deprecate 标注）

包名 `stock-sentinel-mcp` 已确认未被占用。

1. **注册 npm 账号**（已有可跳过）：浏览器打开 https://www.npmjs.com/signup，填用户名/邮箱/密码，
   收邮件点验证链接。
2. **本机登录**：打开终端（PowerShell），执行：
   ```
   npm login
   ```
   会自动打开浏览器让你授权，登录刚注册的账号即可。终端显示 `Logged in as 你的用户名` 表示成功。
3. **发布**：
   ```
   cd D:\sheldonproject\StockSentinel\mcp
   npm publish
   ```
   首次发布可能要求邮箱二次验证码（OTP），照提示输入。
4. **验证**：浏览器打开 `https://www.npmjs.com/package/stock-sentinel-mcp` 能看到页面即成功。
   此后全世界用户都可以用 `npx -y stock-sentinel-mcp` 一键运行。
5. **以后更新**：改动 mcp/ 代码后，把 `mcp/package.json` 里的 `"version"` 加一位（如 1.0.0 → 1.0.1），
   再 `npm publish` 即可。

---

## 第二步：Railway 域名接入 ✅ 已完成（历史步骤，2026-12-26 起对外域名改为 https://api.stocksentinel.org；旧的 stocksentinel-production-55ed.up.railway.app 仅留作 Railway 内部地址）

1. 浏览器打开 https://railway.app → 登录 → 进入 StockSentinel 后端项目
2. 点后端服务卡片 → **Settings** 标签 → **Networking / Public Networking** 区域
3. 看到形如 `xxx.up.railway.app` 的域名就是它（若显示"Generate Domain"按钮，点一下生成）
4. **把这个域名发给 Claude**，Claude 会替换以下三处占位符并推送：
   - `backend/openapi.yaml` 的 `YOUR-BACKEND-DOMAIN`
   - `mcp/README.md` 的 "你的后端域名"
   - MCP 包默认 API 地址（然后发一个 1.0.1 版本）——现已固定为 `https://api.stocksentinel.org`（v1.1.2 起）

---

## 第三步：提交三个分发渠道（每个约15~30分钟）

### 3a. 官方 MCP Registry ✅ 已完成（2026-07-15）

已发布：`io.github.SheldonZhuang/stock-sentinel`，registry.modelcontextprotocol.io 可搜索。**状态（2026-12-27 更新）：已用官方 mcp-publisher 1.8.45 补发 v1.1.4 并线上核对 isLatest=true**（默认 API 已是 api.stocksentinel.org）。注意 Registry 令牌只有 5 分钟有效期，必须 `login github && publish` 连着跑。
（原"官方社区列表 README PR"模式已被官方废弃，Registry 是其正式替代。）
以后更新版本：改代码 → package.json 与 server.json 版本号同步+1 → npm publish →
`mcp-publisher login github && mcp-publisher publish`

### 3a-2. Smithery（第三方MCP目录，可选加分项）❌ 已失效（2026-12-27 复核：MCP Proxy 已于 10-31 关停并入 Arcade，搜索 0 结果，原收录不存在）

**2026-12-27 复核**：smithery.ai 上该页 curl 返回 404（Smithery 对已知服务器同样 404，无法据此判定是否下架），需浏览器人工确认。

时间线：08-16 上午实测 /servers/stock-sentinel-mcp 404 判"未自动聚合"；同日下午复查已收录于
/servers/sdzhuang/stock-sentinel-mcp（82/100；收录时 6 工具，现 MCP 已是 8 工具，描述替换见 listing-materials.md ①），且 Overview 已自动聚合 npm 最新描述
（无 SMH-SPY 旧文案）——聚合有延迟但会到，无需手动提交

### 3b. RapidAPI（API 市场，自带计费系统！）✅ 已上架公开（2026-08-16）

1. 打开 https://rapidapi.com → Sign Up（GitHub 登录最快）
2. 右上角头像 → **My APIs** → **Add New API**
3. 填：API Name `Stock Sentinel — US Stock Attack/Defense Signals`；Category `Finance`；
   选择 **"Use OpenAPI file"** → 上传 `backend/openapi.yaml`，或直接填 URL `https://api.stocksentinel.org/v1/openapi.yaml`
4. 在 **Plans & Pricing** 页配置套餐（RapidAPI 代收钱，你只需绑收款账户）：
   - BASIC 免费：25 请求/日（引流）
   - PRO：$19.99/月，20,000 请求/日（2026-12-26 已改价生效，Recommended）
   - ULTRA：已隐藏（原 $49.99 30万/月 与 PRO 额度重复；已有订阅者保留到期）
5. 点 **Make API Public** 上架。RapidAPI 用户调用时平台会转发请求到你的 API 域名（api.stocksentinel.org）

### 3c. GPT Store（ChatGPT 生态）⏸ 暂缓（需 ChatGPT Plus，用户拍板等有 Plus 再做；材料已备好可随时开工）

前提：ChatGPT Plus 订阅。

1. 打开 https://chatgpt.com → 左栏 **GPTs** → 右上 **Create**
2. **Configure** 标签填：
   - Name: `Stock Sentinel 股哨兵`
   - Description: `US stock attack/defense macro signal system. 美股进攻/防守四维信号。For research only.`
   - Instructions: 把仓库里 `skills/stock-sentinel/SKILL.md` 的全文粘贴进去（就是为此准备的）
3. 底部 **Actions** → **Create new action** → **Import from URL** 填：
   `https://api.stocksentinel.org/v1/openapi.yaml`
   （或直接把 yaml 内容粘贴进 Schema 框）
4. Authentication 选 **API Key** → Auth Type: Custom → Header name: `X-API-Key` →
   填一个你在管理后台签发的 free key
5. 右上 **Create** → 可见范围选 **Everyone**（发布到 GPT Store）

---

## 第四步：Stripe 计费（2026-12-26 已上线并启用）

站内自助订阅已启用（独立 Stripe 账户，详情见 pricing-and-ops.md）。两条收款路径并行：
- **省事路线**：直接用 RapidAPI 的内置计费（3b已配好，平台抽成约20%）
- **自营路线（2026-12-25 已上线）**：网站 `/pricing` → `POST /api/billing/checkout` 创建 Stripe Checkout Session
  → 付款后 Stripe webhook（`POST /api/stripe/webhook`）自动写入订阅到期时间与档位、签发对应档位 API key 并邮件发送
  → 到期自动按 free 配额计（key 不禁用，续费即恢复）。受限密钥没有 `payment_links_write`，因此用 Checkout Session
  取代 Payment Links；若以后想用 Payment Link，在 Stripe 后台开启该权限即可。

---

## 第五步：SEO/GEO 收录提交（125号，2026-08-15 产物已就绪）✅ 代码侧完成，提交是账号操作

代码侧已上线的发现层产物（Vercel/Railway 部署后自动生效）：

| 产物 | 位置 | 作用 |
|---|---|---|
| robots.txt | `https://stocksentinel.org/robots.txt` | 允许全部抓取（/admin 除外），指向 sitemap |
| sitemap.xml | `https://stocksentinel.org/sitemap.xml` | /、/track-record、/pricing、/research 四个公开页 |
| llms.txt | `https://stocksentinel.org/llms.txt` | **GEO 核心**：AI 爬虫/Agent 一页读懂全部调用通道（API/MCP/Skill/npm 包坐标+配额+免责声明） |
| meta/OG/JSON-LD | 首页 `index.html` | 搜索引擎产品卡（WebSite+SoftwareApplication 结构化数据 + 各档 Offer），lang=zh-CN |
| API 自发现 | `https://api.stocksentinel.org/v1/openapi.yaml` | GPT Actions/AI Agent 从 API 宿主直接拿规范；info 内互链网站与 llms.txt |
| 首页公开只读 | `/` 不再要求登录 | 爬虫可见真实内容（原先只能看到登录页）——收录的前提 |
| 干净 URL / noindex（138号，2026-12-28） | `frontend/vercel.json`、`vite.config.js` | `/index.html` 及子页 `.../index.html` 308（permanent）到干净 URL；`/login`、`/admin`、`404.html` 输出 `noindex`（响应头 + meta），消除 GSC「重复网页/规范网页不同」；尾斜杠 308、http/www/旧子域 301 属正常跳转 |

**提交清单（2026-08-16 状态核查）**：

1. ✅ **Google Search Console 已验证+已提交 sitemap**（2026-08-16）。
   验证标签在 `frontend/index.html`（token `ua_jbyE7lXeAoWtm9A0lUsN4nc24TyEa3mZuwdGybh0`，公开值）。
   加速收录：GSC 顶部 URL 检查框输入首页与 /track-record → 「请求编入索引」
2. ✅ **Bing Webmaster 已验证+已提交 sitemap**（2026-08-16，HTML Meta Tag 法；
   token `0405EF11B8BC2CBBF2C6888083DBB7D4` 在 index.html）。
   注："从GSC导入"实测报 we didn't find any sites from GSC——GSC 未先完成验证或账号不一致时导入为空

3. ✅ **RapidAPI 已上架公开**（2026-08-16）：https://rapidapi.com/SheldonZhuang/api/stock-sentinel
   Finance 分类 / 上架时 6 端点（OpenAPI 导入；现规范已含研究笔记与问答等端点，可在后台重新导入）/ Base URL 指向
   `https://api.stocksentinel.org/v1` / 两档定价：BASIC $0（25/日）· PRO $19.99/月（20,000/日，2026-12-26 生效）；ULTRA 已隐藏。
   端到端已验证：网关匿名转发按 IP 走后端免费配额；按 RapidAPI 订阅者区分计数（后端 `RAPIDAPI_PROXY_SECRET`，
   付费 20,000 次/日、BASIC 25 次/日）已上线（2026-12-26）
4. ⏸ **GPT Store**（3c，暂缓——需 ChatGPT Plus 账号，用户拍板等有 Plus 再做）：
   全字段粘贴材料见 [listing-materials.md](listing-materials.md) ③；
   公开发布必填的隐私政策页已上线：`https://stocksentinel.org/privacy.html`（另有 `/terms.html` 服务条款）
5. ❌ **Smithery 收录已失效**（2026-12-27 复核：MCP Proxy 已关停并入 Arcade，搜索 0 结果）；`smithery.yaml` 仅留档；
   2026-08-16 实测 Overview 已自动聚合为新框架文案，全页无 SMH-SPY 旧字样——无需手动替换

---

## 静默运行期（现在 → 1~3个月后）

系统已自动积累公开 Track Record（网站 /track-record）。这期间：
- Railway 保持运行即可（每日 cron 自动出信号+日报）
- 每周花2分钟看一眼 /track-record 是否连续（Claude 已设周一巡检提醒）
- 攒够记录后，这一页就是所有渠道定价的依据
