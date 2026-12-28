# Stock Sentinel MCP Server

让 Claude Desktop / Cursor / 任何 MCP 客户端直接调用**股哨兵**——美股进攻/防守四维信号系统。

> 仅供研究参考，不构成投资建议。For research reference only, not investment advice.

## 提供的工具

| 工具 | 说明 |
|---|---|
| `get_current_signal` | 当前四档信号（进攻/观望/减仓观望/全面防守）+ 四维状态 + 全部参考指标 |
| `get_signal_history` | 信号历史存档（公开 track record，最多365天；无 key 与 free key 限最近30天） |
| `get_ai_chain` | AI产业链七环节资金流向排名 + 卡点 + 泡沫监测 |
| `get_stock_percentile` | 个股/ETF 价格百分位 + 真实 P/E、P/S（SEC EDGAR 口径） |
| `get_backtest_summary` | 26年回测结论（6场危机捕获 + 8段牛市捕获率 + 策略vs买入持有） |
| `get_daily_report` | AI 生成的每日中英双语信号解读 |
| `get_research_note` | 某公司某财季的 SEC 申报结构化研究笔记（每个数字/结论附出处） |
| `ask_company` | 就一家公司提问，答案只依据其 SEC 申报，逐句附出处（需 API key，free 每日 5 次；研究 Agent 关闭时返回 `{error:'refused', message:'research agent is disabled'}`（HTTP 400；无 key 为 403 `api_key_required`），已生成的笔记仍可只读） |

## 快速接入（Claude Desktop）

在 `claude_desktop_config.json` 中加入：

```json
{
  "mcpServers": {
    "stock-sentinel": {
      "command": "npx",
      "args": ["-y", "stock-sentinel-mcp"],
      "env": {
        "STOCKSENTINEL_API_URL": "https://api.stocksentinel.org",
        "STOCKSENTINEL_API_KEY": "sk_ss_xxx（可选，提升额度）"
      }
    }
  }
}
```

重启 Claude Desktop 后直接提问：*"现在美股该进攻还是防守？为什么？"*

## 额度

- 无 key：每日 25 次/IP（试用）
- free key：每日 250 次（注册用户可在定价页自助领取）
- Pro 10,000 次/日（$9/月 或 $79/年）；Builder 50,000 次/日（$29/月）；Enterprise 100,000 次/日（$999/年）；RapidAPI 20,000 次/日（$19.99/月）
- `get_signal_history`：无 key 与 free key 最多返回最近 30 天；Pro 及以上最多 365 天（网站 /track-record 存档不限天数）
- 订阅与 key 自助获取：https://stocksentinel.org/pricing（已订阅用户可在定价页直接切换方案：升档立即按比例补收差额，降档差额计入下一期账单）
- 当前 npm 版本：1.1.4（`stock-sentinel-mcp`，UNLICENSED）

## 本地开发

```bash
STOCKSENTINEL_API_URL=http://localhost:3001 node index.js
```

判定引擎与完整文档见主仓库根目录。
