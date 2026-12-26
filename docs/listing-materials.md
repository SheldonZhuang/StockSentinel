# 三平台上架材料包（逐字段复制粘贴，2026-08-16；2026-12-26 域名与定价更新）

> 配套 publishing-guide.md 第三步/第五步。登录动作只能账号所有者完成；
> 以下每个字段都可直接粘贴，无需再组织文字。

---

## ① Smithery 描述替换（已收录，需修一处过时文案）

现状：https://smithery.ai/servers/sdzhuang/stock-sentinel-mcp 已收录（82/100，收录时 6 工具，现为 8 工具），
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
| Short Description | `Daily US market attack/defense signal (4 tiers) from a 4-dimension macro framework, with 26-year backtest and public track record. Research only.` |
| Category | `Finance` |
| Specs 导入 | **Use OpenAPI URL**：`https://api.stocksentinel.sheldontek.com/v1/openapi.yaml`（或上传仓库 `backend/openapi.yaml`） |
| Base URL | `https://api.stocksentinel.sheldontek.com/v1` |
| Tags | `stocks, macro, market-timing, signals, ai, investing-research` |

Long Description（About 页）：

```
Stock Sentinel answers one question every day: is now an attack window or a defense window
for US equities?

• 4 data-driven dimensions: AI supply-demand (model usage + cloud capex + semiconductor
  output), monetary (FOMC decision direction), fiscal (real federal outlays), administrative
  policy (EPU + oil shock).
• 4 output tiers: attack / neutral / reduce / defense. Attack uses asymmetric AND logic with
  three veto gates (yield-curve inversion, credit-spread widening, real rates); defense
  fires on OR logic with recession locks (Sahm rule, ±50bp reactive moves).
• Updated daily at 21:00 US Eastern after earnings and closing prices land. Event-driven
  inputs land the same day they are published: FOMC decisions are read from the Fed's own
  statement at 14:00 ET (no wait for the next-day FRED series), and 08:30 BLS/BEA monthly
  releases (unemployment, Sahm, PCE, federal outlays, semiconductor output) are picked up
  by intraday sweeps at 08:35 / 10:05 / 14:05 ET.
• Verifiable: 26-year monthly backtest covering 6 crises, plus a public daily-archived
  daily track record at https://stocksentinel.sheldontek.com/track-record
• Endpoints: current signal, signal history (30 days free / 365 days paid), AI-chain bottleneck
  ranking, stock price percentile (+real P/E & P/S from SEC EDGAR), backtest summary, bilingual
  AI daily report, quarterly company research notes from SEC filings (cited), and cited company
  Q&A (/research/ask). OpenAPI spec: https://api.stocksentinel.sheldontek.com/v1/openapi.yaml

All output is for research reference only — not investment advice.
```

Plans & Pricing（2026-12-26 起生效：BASIC 免费 + PRO；ULTRA 已隐藏，与官网 /pricing 不冲突）：

| Plan | 价格 | 配额 |
|---|---|---|
| BASIC | $0 | 25 请求/日（Rate limit 25/day） |
| PRO | $19.99/月 | 20,000 请求/日 |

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
| Actions → Import from URL | `https://api.stocksentinel.sheldontek.com/v1/openapi.yaml` |
| Authentication | API Key → Custom → Header name `X-API-Key` → 填管理后台签发的一个 free key |
| **Privacy policy**（发布到 Everyone 必填） | `https://stocksentinel.sheldontek.com/privacy.html` ✅ 已上线（服务条款：`/terms.html`） |

右上 Create → 可见范围 **Everyone**。

---

## 发布后回填

每完成一项，回 publishing-guide 第五步清单打 ✅（日期+链接），保持文档与现实一致。
