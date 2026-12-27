# 让 Grok Bot 看模拟盘进展（本地文件 + 远程 MCP）

八个模拟策略（假设 19–26）都是模拟盘，不含实盘、不含账户号。

## 本地读取（只在装了 Grok Bot 的这台电脑上可用）

只授权 `D:\sheldonproject\StockSentinel\backend\backtest\lab\out\` 这一个文件夹，不要给整个项目（`backend\.env` 里有密钥）。

| 文件 | 内容 | 何时更新 |
|---|---|---|
| `paper_status.json` | **首选，读这一个就够**：八个策略排名、投入、总资产、收益率、持仓、最近成交、假设 24 的名单/已平仓交易/信号/拒绝原因 | 假设 24 任务运行期间约每分钟；美股交易时段每 3 秒级更新持仓，收盘后再写一次 |
| `moomoo_paper_state.json` | 假设 19–23 原始账本（`last_values` 是最新估值） | 每晚 19–23 任务跑完后 |
| `moomoo_paper_orders.jsonl` | 19–23 订单与成交 | 有成交时 |
| `h24_state.json` | 假设 24 原始账本（现金、持仓、名单、已平仓交易） | 盘中实时 |
| `h24_orders.jsonl` / `h24_signals.jsonl` | 假设 24 每笔委托、每次扫描的候选与拒绝原因 | 首个交易日后才有 |
| `h25_state.json` / `h26_state.json` | 假设 25、26 原始账本 | 每个交易日执行后 |
| `h24.log` | 假设 24 运行日志 | 盘中实时 |

收益率的算法和网页/接口一致：`总资产 ÷ 已投入 − 1`（已投入 = 初始 5.1 万美元 + 每月 3000 港元折算）。

示例提问：“读 `D:\sheldonproject\StockSentinel\backend\backtest\lab\out\paper_status.json`，告诉我八个模拟策略的最新排名、收益率和假设 24 今天的操作。”

## 远程 MCP（不在电脑前也能读，只读）

- 地址：`https://api.stocksentinel.org/paper/mcp`（Streamable HTTP）
- 请求头：`Authorization: Bearer <PAPER_READ_TOKEN>`（令牌在 `backend\.env`，不要外传）
- 工具：`get_paper_performance`、`get_paper_positions`、`get_paper_trades`、`get_h24_status`
- 读令牌不能写入；推送用另一个令牌 `PAPER_PUSH_TOKEN`

两个入口读的是同一份数据（本地定时推送 `/paper/ingest`）。
