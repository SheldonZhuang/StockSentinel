// 管理员账户豁免免费档自选股上限（2026-12-27 用户反馈：管理员未订阅也被 1 个上限拦住）
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';

const store = vi.hoisted(() => ({
  watchlist: [],
  getUserEffectiveTier: vi.fn(async () => 'free'),
  addToWatchlist: vi.fn(async (uid, sym) => { store.watchlist.push({ symbol: sym }); }),
}));

vi.mock('../utils/storage.js', () => ({
  getWatchlist: vi.fn(async () => store.watchlist),
  addToWatchlist: store.addToWatchlist,
  removeFromWatchlist: vi.fn(async () => {}),
  getUserEffectiveTier: store.getUserEffectiveTier,
  getUserById: vi.fn(async id => ({ id, token_min_iat: null, disabled: 0 })),
  createUser: vi.fn(),
  getUserByEmail: vi.fn(),
  revokeUserTokens: vi.fn(),
}));
vi.mock('../api/fetch-stocks.js', () => ({ fetchStockData: vi.fn(async () => ({})) }));

async function makeApp() {
  const { default: watchlistRouter } = await import('../api/watchlist.js');
  const app = express();
  app.use(express.json());
  app.use('/api/watchlist', watchlistRouter);
  return app;
}

const tokenFor = email => jwt.sign({ id: 1, email }, process.env.JWT_SECRET, { expiresIn: '1h' });

describe('watchlist 免费档上限与管理员豁免', () => {
  beforeEach(() => {
    vi.stubEnv('JWT_SECRET', 'test-secret');
    vi.stubEnv('ADMIN_EMAIL', 'Admin@Example.com');
    store.watchlist = [{ symbol: 'AAPL' }];
    store.getUserEffectiveTier.mockResolvedValue('free');
    store.addToWatchlist.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it('免费普通用户第 2 个自选仍被拦', async () => {
    const app = await makeApp();
    const r = await request(app).post('/api/watchlist')
      .set('Authorization', `Bearer ${tokenFor('user@example.com')}`).send({ symbol: 'META' });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('watchlist_limit');
    expect(store.addToWatchlist).not.toHaveBeenCalled();
  });

  it('管理员账户即使未订阅也可加任意数量（邮箱大小写不敏感）', async () => {
    const app = await makeApp();
    const r = await request(app).post('/api/watchlist')
      .set('Authorization', `Bearer ${tokenFor('admin@example.com')}`).send({ symbol: 'META' });
    expect(r.status).toBe(200);
    expect(store.addToWatchlist).toHaveBeenCalledWith(1, 'META');
  });

  it('未配置 ADMIN_EMAIL 时不存在管理员豁免', async () => {
    vi.stubEnv('ADMIN_EMAIL', '');
    const app = await makeApp();
    const r = await request(app).post('/api/watchlist')
      .set('Authorization', `Bearer ${tokenFor('admin@example.com')}`).send({ symbol: 'META' });
    expect(r.status).toBe(403);
  });
});
