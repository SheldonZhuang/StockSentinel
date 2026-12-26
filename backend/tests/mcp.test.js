// /mcp 远程端点冒烟：initialize 握手 + tools/list 能力发现
// 不测 tools/call（依赖 DB/外部数据源）；限流分支由 public-api 既有测试覆盖
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import request from 'supertest';
import mcpRouter from '../api/mcp.js';
import { resolveHistoryLimit } from '../api/public.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = rel => fs.readFileSync(path.join(HERE, rel), 'utf8');

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/mcp', mcpRouter);
  return app;
}

const MCP_HEADERS = {
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
};

describe('POST /mcp (Streamable HTTP, stateless)', () => {
  it('initialize 返回服务器信息', async () => {
    const res = await request(makeApp())
      .post('/mcp')
      .set(MCP_HEADERS)
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'smoke-test', version: '0.0.0' },
        },
      });
    expect(res.status).toBe(200);
    expect(res.body.result.serverInfo.name).toBe('stock-sentinel');
  });

  it('tools/list 返回全部8个工具', async () => {
    const res = await request(makeApp())
      .post('/mcp')
      .set(MCP_HEADERS)
      .send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    expect(res.status).toBe(200);
    const names = res.body.result.tools.map(t => t.name).sort();
    expect(names).toEqual([
      'ask_company',
      'get_ai_chain',
      'get_backtest_summary',
      'get_current_signal',
      'get_daily_report',
      'get_research_note',
      'get_signal_history',
      'get_stock_percentile',
    ]);
  });

  it('get_signal_history 描述在远程 MCP 与 stdio 包中一致，且写明免费档 30 天上限（132号）', () => {
    const remote = read('../api/mcp.js');
    const stdio = read('../../mcp/index.js');
    const desc = '免费档（无 key 或 free key）最多返回最近 30 天；Pro 及以上最多 365 天。';
    expect(remote).toContain(desc);
    expect(stdio).toContain(desc);
    expect(remote).toContain('免费档最多30');
    expect(stdio).toContain('免费档最多30');
  });

  it('resolveHistoryLimit：无 key 与 free key 最多 30 天，付费档最多 365 天（132号）', () => {
    expect(resolveHistoryLimit(365, 'free')).toBe(30);
    expect(resolveHistoryLimit(365, 'keyless')).toBe(30);
    expect(resolveHistoryLimit(365, undefined)).toBe(30);
    expect(resolveHistoryLimit(365, 'pro')).toBe(365);
    expect(resolveHistoryLimit(365, 'builder')).toBe(365);
    expect(resolveHistoryLimit(365, 'enterprise')).toBe(365);
    expect(resolveHistoryLimit(365, 'rapidapi')).toBe(365);
    expect(resolveHistoryLimit(7, 'free')).toBe(7);
    expect(resolveHistoryLimit(0, 'pro')).toBe(90); // 非法/缺省值回落默认 90
    expect(resolveHistoryLimit(999, 'pro')).toBe(365);
  });

  it('GET 返回 405（无状态模式仅支持 POST）', async () => {
    const res = await request(makeApp()).get('/mcp');
    expect(res.status).toBe(405);
  });
});
