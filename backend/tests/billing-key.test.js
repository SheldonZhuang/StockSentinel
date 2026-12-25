// 网站显示/重置 API key、防重复订阅、RapidAPI 网关识别（2026-12-26）——真实临时库 + HTTP
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import os from 'os';
import path from 'path';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';

process.env.DB_PATH = path.join(os.tmpdir(), `ss-billing-key-${process.pid}-${Date.now()}.db`);
process.env.JWT_SECRET = 'test-secret';
process.env.STRIPE_SECRET_KEY = 'sk_test_unused';
const storage = await import('../utils/storage.js');
const { default: billing } = await import('../api/billing.js');
const { default: publicRouter } = await import('../api/public.js');

const app = express();
app.use(express.json());
app.use('/api/billing', billing);
app.use('/v1', publicRouter);
let n = 0;
async function makeUser(tier) {
  const email = `u${++n}@test.com`;
  await storage.createUser(email, 'x');
  const u = await storage.getUserByEmail(email);
  if (tier) await storage.updateUserAdmin(u.id, { subscribed: true, subscriptionTier: tier, subscriptionExpiresAt: '2099-01-01 00:00:00' });
  return { id: u.id, auth: `Bearer ${jwt.sign({ id: u.id, email }, 'test-secret')}` };
}
const limitOf = async headers => (await request(app).get('/v1/openapi-none').set(headers)).headers['x-ratelimit-limit'];

describe('网站上的 API key', () => {
  it('未登录 401；未订阅看不到 key，也不能重置', async () => {
    expect((await request(app).get('/api/billing/key')).status).toBe(401);
    const u = await makeUser();
    expect((await request(app).get('/api/billing/key').set('Authorization', u.auth)).body).toEqual({ prefix: null, tier: null, key: null });
    expect((await request(app).post('/api/billing/key/reset').set('Authorization', u.auth)).status).toBe(403);
  });
  it('重置：旧 key 立即失效，新 key 可用；管理员手工签发的 key 不受影响；别人看不到', async () => {
    const u = await makeUser('pro');
    await storage.createApiKey('sk_ss_admin_manual_key', 'manual', 'pro', u.id);
    const a = (await request(app).post('/api/billing/key/reset').set('Authorization', u.auth)).body.key;
    expect(await limitOf({ 'X-API-Key': a })).toBe('10000');
    const b = (await request(app).post('/api/billing/key/reset').set('Authorization', u.auth)).body.key;
    expect(b).not.toBe(a);
    expect((await request(app).get('/v1/x').set('X-API-Key', a)).status).toBe(401);
    expect(await limitOf({ 'X-API-Key': b })).toBe('10000');
    expect(await limitOf({ 'X-API-Key': 'sk_ss_admin_manual_key' })).toBe('10000');
    expect((await request(app).get('/api/billing/key').set('Authorization', u.auth)).body.key).toBe(b);
    const other = await makeUser('pro');
    expect((await request(app).get('/api/billing/key').set('Authorization', other.auth)).body.key).toBeNull();
  });
  it('同档或更低档不能重复订阅', async () => {
    const u = await makeUser('builder');
    for (const plan of ['pro_monthly', 'builder_monthly']) {
      const r = await request(app).post('/api/billing/checkout').set('Authorization', u.auth).send({ plan });
      expect([r.status, r.body.error]).toEqual([409, 'already_subscribed']);
    }
  });
});

describe('RapidAPI 网关识别', () => {
  const h = (secret, plan, user = 'alice') => ({ 'X-RapidAPI-Proxy-Secret': secret, 'X-RapidAPI-User': user, 'X-RapidAPI-Subscription': plan });
  afterEach(() => { delete process.env.RAPIDAPI_PROXY_SECRET; });
  it('密钥正确：PRO 20,000，BASIC 25，按订阅者分别计数', async () => {
    process.env.RAPIDAPI_PROXY_SECRET = 's3cret';
    expect(await limitOf(h('s3cret', 'PRO'))).toBe('20000');
    expect(await limitOf(h('s3cret', 'BASIC', 'bob'))).toBe('25');
    const again = await request(app).get('/v1/x').set(h('s3cret', 'PRO'));
    expect(again.headers['x-ratelimit-remaining']).toBe('19998');
    expect((await request(app).get('/v1/x').set(h('s3cret', 'PRO', 'carol'))).headers['x-ratelimit-remaining']).toBe('19999');
  });
  it('密钥错误或未配置：伪造的付费头无效', async () => {
    expect(await limitOf(h('guess', 'PRO'))).toBe('25');
    process.env.RAPIDAPI_PROXY_SECRET = 's3cret';
    expect(await limitOf(h('guess', 'PRO'))).toBe('25');
  });
});
