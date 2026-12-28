# 三平台上架材料包（逐字段复制粘贴，2026-08-16；2026-12-26 域名与定价更新）

> 配套 publishing-guide.md 第三步/第五步。登录动作只能账号所有者完成；
> 以下每个字段都可直接粘贴，无需再组织文字。

---

## ① Smithery 描述替换（已失效：2026-12-27 浏览器复核搜索 0 结果、站点公告 MCP Proxy 已于 10-31 关停并入 Arcade，原收录不存在，本节仅留档）

失效前状态（留档）：https://smithery.ai/servers/sdzhuang/stock-sentinel-mcp 曾收录（82/100，收录时 6 工具，现为 8 工具），
Overview 已自动聚合 npm 最新描述。以下为手动替换用文案。

登录 Smithery → 该 server 页 → Edit/Settings → Description 整段替换为：

```
Daily US stock market attack/defense signals from a data-driven 4-dimension macro framework:
AI supply-demand (model usage + cloud capex + semiconductor output, the cash-flow chain),
monetary (FOMC decision direction), fiscal (real federal outlays), and administrative policy
(EPU + oil shock). 4 tiers: attack / neutral / reduce / defense, with recession locks,
attack-admission vetoes (yield curve, credit spread, real rates) and a public 26-year backtest
+ daily-archived track record with a public corrections log. For research reference only — not investment advice.
```

---

## ② RapidAPI 上架（publishing-guide 3b，全字段）

登录 https://rapidapi.com（GitHub 登录）→ My APIs → Add New API：

| 字段 | 粘贴内容 |
|---|---|
| API Name | `Stock Sentinel — US Stock Attack/Defense Signals` |
| Short Description | `US stock attack/defense signal (4 tiers) from a 4-dimension macro framework, 26-year backtest, unlimited public track record. Free 25/day; PRO 20,000/day. Research only.` |
| Category | `Finance` |
| Specs 导入 | **Use OpenAPI URL**：`https://api.stocksentinel.org/v1/openapi.yaml`（或上传仓库 `backend/openapi.yaml`） |
| Base URL | `https://api.stocksentinel.org/v1` |
| Tags | `stocks, macro, market-timing, signals, ai, investing-research` |

Long Description（About 页，2026-12-27 已按线上同步）：

```
Stock Sentinel answers one question every day: is now an attack window or a defense window for US equities?

4 data-driven dimensions: AI supply-demand (model usage + cloud capex + semiconductor output), monetary (FOMC decision direction), fiscal (real federal outlays), administrative policy (EPU + oil shock).
4 output tiers: attack / neutral / reduce / defense. Attack uses asymmetric AND logic with three veto gates (yield-curve inversion, credit-spread widening, real rates); defense fires on OR logic with recession locks (Sahm rule, +/-50bp reactive moves).
Updated daily at 21:00 US Eastern after earnings and closing prices land; FOMC decisions and 08:30 ET macro releases take effect the same day.
Verifiable: 26-year monthly backtest covering 6 crises, plus a public Track Record with the full daily archive since day one (no 365-day limit) and logged corrections at https://stocksentinel.org/track-record
Endpoints: current signal, signal history, AI-chain bottleneck ranking, stock price percentile (+real P/E & P/S from SEC EDGAR), backtest summary, bilingual AI daily report, quarterly company research notes from SEC filings (cited), and cited company Q&A.
RapidAPI plans: BASIC free — 25 requests/day; PRO $19.99/month — 20,000 requests/day and 50 research Q&A/day. History: BASIC 30 days, PRO 365 days.
Direct plans at https://stocksentinel.org/pricing: Free key 250/day (self-serve), Pro $9/mo or $79/yr 10,000/day, Builder $29/mo 50,000/day, Enterprise $999/yr 100,000/day; switch plans anytime.

All output is for research reference only - not investment advice.
```

Docs tab（Hub Listing → Docs，2026-12-27 已在 Studio 填入并保存；About 页不再显示 Documentation is not set）：

```
## Base URL

`https://stock-sentinel.p.rapidapi.com`

Every request needs the two RapidAPI headers:

- `X-RapidAPI-Key`: your RapidAPI key
- `X-RapidAPI-Host`: `stock-sentinel.p.rapidapi.com`

## Endpoints

| Method | Path | Description |
|---|---|---|
| GET | `/signal` | Current attack / defense tier (4 tiers: attack, neutral, reduce, defense) + 4-dimension detail + reference indicators |
| GET | `/signal/history` | Daily signal history (BASIC: last 30 days; PRO: last 365 days) |
| GET | `/ai-chain` | AI supply-chain bottleneck ranking |
| GET | `/stock/{symbol}` | Stock price percentile + real P/E and P/S from SEC EDGAR |
| GET | `/backtest/summary` | 26-year monthly backtest summary |
| GET | `/daily-report` | Bilingual AI daily report |
| GET | `/research/notes` | Quarterly company research notes from SEC filings (cited) |
| POST | `/research/ask` | Cited company Q&A (PRO: 50 questions/day) |

## Plans and limits

- **BASIC** (free): 25 requests/day, history 30 days
- **PRO** ($19.99/month): 20,000 requests/day, 50 research Q&A/day, history 365 days

When a quota is exceeded the API returns HTTP 429.

## Links

- Website: https://stocksentinel.org
- Track record (full daily archive since day one, no 365-day limit, public corrections log): https://stocksentinel.org/track-record
- OpenAPI spec: https://api.stocksentinel.org/v1/openapi.yaml
- Direct plans (not through RapidAPI): https://stocksentinel.org/pricing

## Disclaimer

All output is for research reference only and is not investment advice.
```

Plans & Pricing（2026-12-26 起生效：BASIC 免费 + PRO；ULTRA 已隐藏，与官网 /pricing 不冲突）：

| Plan | 价格 | 配额 |
|---|---|---|
| BASIC | $0 | 25 请求/日（Rate limit 25/day） |
| PRO | $19.99/月 | 20,000 请求/日 |

> 2026-12-27 线上核对（未登录访客视角）：公开 pricing 页只有 Basic（$0，25/日）和 Pro（$19.99，20,000/日，Recommended）。
> 所有者账号原先仍订阅旧版 BASIC（500,000/月，登录后显示为「Basic Deprecated」），2026-12-27 已换到新版 Basic（25/日），该项已消失。
> ULTRA、MEGA 只在 Studio 可见，公开页不显示；Studio 编辑弹窗没有删除/隐藏按钮。
> 端点描述在 Studio → Hub Listing → Definitions 逐个改成了英文，并补建了原先缺失的 `/ai-chain`、`/stock/{symbol}`（此前经网关调用返回 404）。
> **不要直接重新导入 `backend/openapi.yaml`**：该文件描述是中文，RapidAPI 文档称上传会覆盖现有配置，会把英文描述冲掉。
> 2026-12-26 已在 RapidAPI 网页后台完成：PRO 改为 $19.99/月 20,000 次/日（Recommended），ULTRA 设为隐藏
> （已有订阅者保留到期，新用户不可订阅）。RapidAPI 无改价 API，改价只能在 Studio → Monetize → Public Plans 操作。

注意：RapidAPI 会用自己的网关转发请求。后端按 `RAPIDAPI_PROXY_SECRET` 识别 RapidAPI 订阅者并分别计数：
付费套餐 20,000 次/日，BASIC 25 次/日（未配置该变量时所有 RapidAPI 请求按 IP 走 25 次/日）。

最后点 **Make API Public**。

---

## ③ GPT Store（publishing-guide 3c，全字段）

前提：ChatGPT Plus。登录 https://chatgpt.com → GPTs → Create → Configure：

| 字段 | 粘贴内容 |
|---|---|
| Name | `Stock Sentinel 股哨兵` |
| Description | `US stock attack/defense macro signal system — 4-dimension data-driven framework with 26-year backtest and public track record. 美股进攻/防守四维信号。For research only, not investment advice.` |
| Instructions | 粘贴仓库 `skills/stock-sentinel/SKILL.md` **全文**（就是为此准备的） |
| Conversation starters | `现在是进攻还是防守时机？` / `What's today's US market signal?` / `AI产业链现在卡点在哪个环节？` / `Show the track record for the past 90 days` |
| Actions → Import from URL | `https://api.stocksentinel.org/v1/openapi.yaml` |
| Authentication | API Key → Custom → Header name `X-API-Key` → 填管理后台签发的一个 free key |
| **Privacy policy**（发布到 Everyone 必填） | `https://stocksentinel.org/privacy.html` ✅ 已上线（服务条款：`/terms.html`） |

右上 Create → 可见范围 **Everyone**。

---

## 发布后回填

每完成一项，回 publishing-guide 第五步清单打 ✅（日期+链接），保持文档与现实一致。
