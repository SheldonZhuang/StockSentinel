// 模拟盘只读看板：本机执行器（backtest/lab/paper_publish.py）推送，Grok Bot 等 AI 客户端读取。
// 两把令牌分开：PAPER_PUSH_TOKEN 只能写，PAPER_READ_TOKEN 只能读。没有任何下单工具，令牌泄露也动不了交易。
// 数据只含模拟盘，不含账户号。未配令牌时一律 404。
import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { DB_PATH } from '../utils/storage.js';
import { ipRateLimit } from '../utils/ip-rate-limit.js';

const FILE = path.join(path.dirname(DB_PATH), 'paper-status.json');
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const bearer = req => (req.get('Authorization') || '').replace(/^Bearer\s+/i, '');

function auth(envName, pick) {
  return (req, res, next) => {
    const secret = process.env[envName];
    if (!secret) return res.status(404).json({ error: 'not_found' });
    if (!crypto.timingSafeEqual(sha(pick(req) || ''), sha(secret))) return res.status(401).json({ error: 'unauthorized' });
    next();
  };
}

let cache;
function load() {
  if (cache === undefined) {
    try { cache = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { cache = null; }
  }
  return cache;
}

const NOTE = '模拟盘数据，不是真钱。数据只在美股交易时段更新，休市时停在上次收盘后；请以 updated_at 为准。Paper trading only.';
const wrap = pick => {
  const d = load();
  const body = d
    ? { updated_at: d.updated_at, age_minutes: Math.round((Date.now() - Date.parse(d.updated_at)) / 60000), note: NOTE, ...pick(d) }
    : { error: 'no_data', message: '还没有收到模拟盘数据' };
  return { content: [{ type: 'text', text: JSON.stringify(body) }] };
};
const RO = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

function buildServer() {
  const s = new McpServer({ name: 'stock-sentinel-paper', version: '1.0.0' });
  s.tool('get_paper_performance', '六个 moomoo 模拟盘策略（假设19–24）的最新总资产、已投入、收益率，按收益率排名。', {}, RO,
    async () => wrap(d => ({ strategies: d.strategies, benchmarks: d.benchmarks || null })));
  s.tool('get_paper_positions', '六个模拟盘策略当前的持仓与现金；假设24 含每只股票的买入价、止损价。', {}, RO,
    async () => wrap(d => ({ positions: d.positions })));
  s.tool('get_paper_trades', '最近的调仓/成交记录，新的在前。', { limit: z.number().int().min(1).max(100).optional().describe('条数，默认 20') }, RO,
    async ({ limit }) => wrap(d => ({ trades: (d.trades || []).slice(0, limit ?? 20) })));
  s.tool('get_h24_status', '假设24（Martin Luk 强势股波段）的详情：市场环境、是否停手、观察名单、最近信号与拒绝原因、已平仓记录。', {}, RO,
    async () => wrap(d => ({ h24: d.h24 })));
  return s;
}

const router = express.Router();
router.use(ipRateLimit({ max: 60 }));

router.post('/ingest', auth('PAPER_PUSH_TOKEN', bearer), (req, res) => {
  const b = req.body;
  if (!b || !Array.isArray(b.strategies) || b.simulated !== true || !Number.isFinite(Date.parse(b.updated_at))) {
    return res.status(400).json({ error: 'invalid_payload' });
  }
  cache = b;
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(b));
  fs.renameSync(`${FILE}.tmp`, FILE);
  res.json({ ok: true });
});

const mcp = (req, res, next) => {
  (async () => {
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      Promise.resolve(transport.close()).catch(() => {});
      Promise.resolve(server.close()).catch(() => {});
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  })().catch(next);
};
// 首选请求头 Authorization: Bearer；客户端填不了请求头时，把令牌放在网址末尾
router.post('/mcp', auth('PAPER_READ_TOKEN', bearer), mcp);
router.post('/mcp/:token', auth('PAPER_READ_TOKEN', req => req.params.token), mcp);
router.all(['/mcp', '/mcp/:token'], (req, res) => res.status(405).json({ error: 'method_not_allowed' }));

export default router;
