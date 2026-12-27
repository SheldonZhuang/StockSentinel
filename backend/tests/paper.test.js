// 模拟盘只读看板：读写令牌分离、无下单工具、重启后数据仍在
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import request from 'supertest';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-'));
const H = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
const data = { updated_at: '2026-12-28T10:00:00-05:00', simulated: true, strategies: [{ rank: 1, name: '假设23', return_pct: -9.6 }],
  positions: {}, trades: [{ code: 'A' }, { code: 'B' }], h24: { watchlist: [] } };
let app;
async function make() {
  vi.resetModules();
  const a = express();
  a.use(express.json());
  a.use('/paper', (await import('../api/paper.js')).default);
  return a;
}
const rpc = (url, method, params = {}, token) => {
  const r = request(app).post(url).set(H);
  if (token) r.set('Authorization', `Bearer ${token}`);
  return r.send({ jsonrpc: '2.0', id: 1, method, params });
};

beforeAll(async () => {
  vi.stubEnv('DB_PATH', path.join(dir, 'x.db')); vi.stubEnv('PAPER_PUSH_TOKEN', 'push'); vi.stubEnv('PAPER_READ_TOKEN', 'read');
  app = await make();
});
afterAll(() => { vi.unstubAllEnvs(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('/paper', () => {
  it('令牌不对或用错一律 401', async () => {
    expect((await request(app).post('/paper/ingest').send(data)).status).toBe(401);
    expect((await request(app).post('/paper/ingest').set('Authorization', 'Bearer read').send(data)).status).toBe(401);
    expect((await rpc('/paper/mcp', 'tools/list')).status).toBe(401);
    expect((await rpc('/paper/mcp/push', 'tools/list')).status).toBe(401);
  });
  it('推送后可读，重启仍在', async () => {
    expect((await request(app).post('/paper/ingest').set('Authorization', 'Bearer push').send({ strategies: [] })).status).toBe(400);
    expect((await request(app).post('/paper/ingest').set('Authorization', 'Bearer push').send(data)).status).toBe(200);
    app = await make();
    const r = await rpc('/paper/mcp', 'tools/call', { name: 'get_paper_performance', arguments: {} }, 'read');
    expect(JSON.parse(r.body.result.content[0].text).strategies[0].return_pct).toBe(-9.6);
    const t = await rpc('/paper/mcp/read', 'tools/call', { name: 'get_paper_trades', arguments: { limit: 1 } });
    expect(JSON.parse(t.body.result.content[0].text).trades).toHaveLength(1);
  });
  it('只有四个只读工具', async () => {
    const { tools } = (await rpc('/paper/mcp/read', 'tools/list')).body.result;
    expect(tools).toHaveLength(4);
    expect(tools.every(t => t.name.startsWith('get_') && t.annotations.readOnlyHint)).toBe(true);
  });
  it('没配令牌时 404', async () => {
    vi.stubEnv('PAPER_READ_TOKEN', '');
    expect((await rpc('/paper/mcp', 'tools/list')).status).toBe(404);
    vi.stubEnv('PAPER_READ_TOKEN', 'read');
  });
});
