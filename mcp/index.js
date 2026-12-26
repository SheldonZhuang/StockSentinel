#!/usr/bin/env node
// Stock Sentinel MCP Server — 让任何 MCP 客户端（Claude Desktop/Cursor/ChatGPT等）
// 直接调用美股进攻/防守信号系统。薄壳设计：全部数据来自托管的开放API（/v1/*），
// 判定引擎单一来源，不在客户端侧复制任何逻辑。
//
// 环境变量：
//   STOCKSENTINEL_API_URL  后端地址（默认生产环境；本地开发设为 http://localhost:3001）
//   STOCKSENTINEL_API_KEY  可选，提升每日请求额度
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const API_URL = (process.env.STOCKSENTINEL_API_URL || 'https://api.stocksentinel.org').replace(/\/$/, '');
const API_KEY = process.env.STOCKSENTINEL_API_KEY || '';

async function callApi(path) {
  const res = await fetch(`${API_URL}/v1${path}`, {
    headers: API_KEY ? { 'X-API-Key': API_KEY } : {},
  });
  const body = await res.text();
  if (!res.ok) {
    throw new Error(`API ${res.status}: ${body.slice(0, 300)}`);
  }
  return body;
}

const asText = body => ({ content: [{ type: 'text', text: body }] });

const server = new McpServer({
  name: 'stock-sentinel',
  version: '1.1.4', // 与 backend/api/mcp.js 保持同版（1.1.0：新增研究笔记 / ask_company；1.1.1：get_signal_history 说明免费档 30 天上限；1.1.2：默认 API 地址改为 api.stocksentinel.org；1.1.3：package.json 补 repository/homepage/engines；1.1.4：license 改 UNLICENSED）
});

server.tool(
  'get_current_signal',
  '获取美股当前进攻/防守信号。返回四档最终信号（attack进攻/neutral观望/reduce减仓观望/defense全面防守）、四个维度（AI供需/货币/财政/行政）各自的宽松/中性/收紧状态、以及全部参考指标（联邦基金利率、萨姆规则、联邦支出、WTI油价、EPU不确定性指数、美债收益率曲线、AI模型调用量等）。更新节奏：每日美东21:00生成完整快照；FOMC决议（美东14:00）与08:30月度宏观发布当天即时生效，indicators.rateSource=fed_statement 表示利率取自Fed官方声明（FRED序列尚未更新）。判定规则：进攻（非对称）=AI供需宽松且货币/财政/行政均不收紧（中性即可）且无锁且美债收益率曲线未处倒挂确认期（10y−3m近63个交易日中倒挂≥51天否决进攻准入）且信用利差未急剧走阔（Baa−10y利差90日走阔≥+60bp同样否决进攻准入）且实际利率未深度限制（政策利率−12M截尾PCE≥1.5%同样否决进攻准入）；仅单维收紧=减仓观望（语义：停止加仓提高警觉，非必须减存量仓位）；双维以上收紧或衰退锁激活=全面防守（例外：纯货币+财政共振降为减仓；上升趋势中树驱动与萨姆锁驱动的防守降级为减仓，应对式调整锁不受趋势否决；趋势地板：跌破10月SMA时最终档位至少减仓观望）。仅供研究参考，不构成投资建议。',
  {},
  async () => asText(await callApi('/signal'))
);

server.tool(
  'get_signal_history',
  '获取信号历史存档（公开可验证的 track record）：每日的最终档位与四维状态，按日期倒序。可用于回看信号在近期市场事件中的表现。免费档（无 key 或 free key）最多返回最近 30 天；Pro 及以上最多 365 天。',
  { limit: z.number().int().min(1).max(365).optional().describe('返回天数，默认90，最大365（免费档最多30）') },
  async ({ limit }) => asText(await callApi(`/signal/history?limit=${limit || 90}`))
);

server.tool(
  'get_ai_chain',
  '获取AI产业链资金流向状态：七个环节（AI大模型→云厂商→AI芯片→存储→光模块→设备封装→电力）按30天相对SPY强弱的排名、当前市场隐含的卡点环节、以及泡沫监测三指标（模型调用量趋势/云厂商资本开支/半导体产出同比，按现金流向排序）。',
  {},
  async () => asText(await callApi('/ai-chain'))
);

server.tool(
  'get_stock_percentile',
  '查询个股或ETF：当前价格在历史区间中的百分位（≥80%高位/≤20%低位）、真实市盈率P/E与市销率P/S（SEC EDGAR财报口径）。支持指数别名：US10Y(10年美债收益率)、VIX、SPX、NDX。',
  {
    symbol: z.string().regex(/^[A-Z0-9.^=-]{1,12}$/i, 'invalid symbol').describe('股票代码，如 NVDA、AAPL、QQQ、US10Y'),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('区间起点 YYYY-MM-DD，默认3年前'),
    endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('区间终点 YYYY-MM-DD，默认今天'),
  },
  async ({ symbol, startDate, endDate }) => {
    const qs = new URLSearchParams();
    if (startDate) qs.set('startDate', startDate);
    if (endDate) qs.set('endDate', endDate);
    return asText(await callApi(`/stock/${encodeURIComponent(symbol)}?${qs}`));
  }
);

server.tool(
  'get_backtest_summary',
  '获取信号系统的历史回测核心结论：26年月度重放，覆盖6场危机（2000互联网泡沫/2008金融危机/2020新冠/2022加息熊/2025关税战/2026美伊战争）的捕获情况与8段大规模上涨期的捕获率，以及"仅全面防守离场"策略与买入持有的全期对比（年化/最大回撤）。',
  {},
  async () => asText(await callApi('/backtest/summary'))
);

server.tool(
  'get_daily_report',
  '获取AI生成的每日信号解读（中英双语）：今日档位、由哪些维度和数据驱动、距离进攻/防守的条件差距。',
  {},
  async () => asText(await callApi('/daily-report'))
);

// ---- 公司研究 Agent（129号阶段5；描述与 backend/api/mcp.js 同步）----
server.tool(
  'get_research_note',
  '获取 AI 产业链公司（MSFT/GOOGL/AMZN/META/NVDA/AMD/AVGO/TSM）某财季的结构化研究笔记：关键数字（XBRL，本季/上季/去年同期/环比/同比）、要点、对照管理层指引（是否达成由程序计算）、变化、风险点、未披露项。每条陈述附出处（XBRL 字段或 SEC 原文链接+字符区间+逐字引文）；未通过程序核对的陈述标 needs_review。quarter 用财年口径如 FY2026Q4（MSFT 财年 6 月结束、NVDA 1 月结束），省略取最新。仅供研究参考，不构成投资建议，不提供买卖建议或股价预测。',
  {
    ticker: z.string().describe('MSFT/GOOGL/AMZN/META/NVDA/AMD/AVGO/TSM'),
    quarter: z.string().regex(/^FY\d{4}Q[1-4]$/i).optional().describe('财年财季，如 FY2026Q4；省略取最新'),
  },
  async ({ ticker, quarter }) => asText(await callApi(`/research/notes/${encodeURIComponent(ticker)}${quarter ? `/${encodeURIComponent(quarter)}` : ''}`))
);

server.tool(
  'ask_company',
  '就一家 AI 产业链公司（MSFT/GOOGL/AMZN/META/NVDA/AMD/AVGO/TSM）提问，答案只依据其 SEC 申报原文与 XBRL 数据，每句附出处；程序逐句核对，核对不通过的句子不返回（unverified 计数）。不回答买卖建议、目标价或股价预测类问题。需要 API key（free 每日 5 次）。仅供研究参考，不构成投资建议。',
  { ticker: z.string(), question: z.string().min(2).max(500) },
  async ({ ticker, question }) => {
    const res = await fetch(`${API_URL}/v1/research/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(API_KEY ? { 'X-API-Key': API_KEY } : {}) },
      body: JSON.stringify({ ticker, question }),
    });
    const body = await res.text();
    if (!res.ok) throw new Error(`API ${res.status}: ${body.slice(0, 300)}`);
    return asText(body);
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(`[stock-sentinel-mcp] connected, API: ${API_URL}`);
