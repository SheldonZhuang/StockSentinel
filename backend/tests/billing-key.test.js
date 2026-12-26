// 网站显示/重置 API key、防重复订阅、RapidAPI 网关识别（2026-12-26）——真实临时库 + HTTP
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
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
  it('网关同时注入 X-API-Key：仍按订阅套餐计，不按 key 档位', async () => {
    process.env.RAPIDAPI_PROXY_SECRET = 's3cret';
    const key = 'sk_ss_' + 'a1'.repeat(24);
    await storage.createApiKey(key, 'rapidapi', 'pro');
    const withKey = (...a) => ({ ...h(...a), 'X-API-Key': key });
    expect(await limitOf({ 'X-API-Key': key })).toBe('10000');
    expect(await limitOf(withKey('s3cret', 'BASIC', 'dave'))).toBe('25');
    expect(await limitOf(withKey('s3cret', 'PRO', 'erin'))).toBe('20000');
    expect(await limitOf(withKey('guess', 'PRO', 'frank'))).toBe('10000'); // 代理密钥不对：只认 key 本身
  });
  it('密钥错误或未配置：伪造的付费头无效', async () => {
    expect(await limitOf(h('guess', 'PRO'))).toBe('25');
    process.env.RAPIDAPI_PROXY_SECRET = 's3cret';
    expect(await limitOf(h('guess', 'PRO'))).toBe('25');
  });
});

describe('客户自助门户与结账复用客户（2026-12-26）', () => {
  const origFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = origFetch; });
  const mockStripe = (reply) => {
    const calls = [];
    globalThis.fetch = vi.fn(async (url, opts) => {
      calls.push({ url: String(url), body: opts?.body ? Object.fromEntries(new URLSearchParams(opts.body)) : null });
      const data = typeof reply === 'function' ? reply(String(url), opts) : reply;
      const status = data?.__status || 200;
      return { ok: status < 400, status, json: async () => data };
    });
    return calls;
  };

  it('未登录 401；未订阅 403；没有 Stripe 客户记录 409', async () => {
    expect((await request(app).post('/api/billing/portal')).status).toBe(401);
    const free = await makeUser();
    expect((await request(app).post('/api/billing/portal').set('Authorization', free.auth)).body.error).toBe('no_active_subscription');
    const paid = await makeUser('pro');
    expect((await request(app).post('/api/billing/portal').set('Authorization', paid.auth)).body.error).toBe('no_customer');
  });
  it('有效订阅：创建门户会话并带客户与回跳地址', async () => {
    const u = await makeUser('pro');
    await storage.updateUserAdmin(u.id, { stripeCustomerId: 'cus_1' });
    const calls = mockStripe({ url: 'https://billing.stripe.com/session/abc' });
    const r = await request(app).post('/api/billing/portal').set('Authorization', u.auth);
    expect(r.status).toBe(200);
    expect(r.body.url).toBe('https://billing.stripe.com/session/abc');
    expect(calls[0].url).toContain('/billing_portal/sessions');
    expect(calls[0].body).toMatchObject({ customer: 'cus_1' });
    expect(calls[0].body.return_url).toMatch(/\/pricing$/);
  });
  it('Stripe 拒绝（如缺门户权限）→ 502 portal_unavailable', async () => {
    const u = await makeUser('pro');
    await storage.updateUserAdmin(u.id, { stripeCustomerId: 'cus_2' });
    mockStripe({ __status: 403, error: { code: 'more_permissions_required' } });
    const r = await request(app).post('/api/billing/portal').set('Authorization', u.auth);
    expect([r.status, r.body.error]).toEqual([502, 'portal_unavailable']);
  });
  it('升级结账复用已记录的 Stripe 客户（不再按邮箱新建客户）', async () => {
    const u = await makeUser('pro');
    await storage.updateUserAdmin(u.id, { stripeCustomerId: 'cus_9' });
    const calls = mockStripe({ url: 'https://checkout.stripe.com/c/pay/xyz', id: 'cs_1' });
    const r = await request(app).post('/api/billing/checkout').set('Authorization', u.auth).send({ plan: 'builder_monthly' });
    expect(r.status).toBe(200);
    expect(calls[0].body.customer).toBe('cus_9');
    expect(calls[0].body.customer_email).toBeUndefined();
  });
});

describe('Free key 自助领取、并发重置与管理员禁用（134号）', () => {
  it('登录用户可自助领取一把 Free key（250/日），重复领取返回同一把；付费用户 409', async () => {
    const u = await makeUser();
    const r1 = await request(app).post('/api/billing/free-key').set('Authorization', u.auth);
    expect(r1.status).toBe(200);
    expect(r1.body.tier).toBe('free');
    expect(r1.body.key).toMatch(/^sk_ss_/);
    expect(await limitOf({ 'X-API-Key': r1.body.key })).toBe('250');
    const r2 = await request(app).post('/api/billing/free-key').set('Authorization', u.auth);
    expect(r2.body.prefix).toBe(r1.body.prefix);
    expect(r2.body.key).toBe(r1.body.key);
    const got = await request(app).get('/api/billing/key').set('Authorization', u.auth);
    expect([got.body.tier, got.body.prefix]).toEqual(['free', r1.body.prefix]);
    // 已领 Free key 的用户可以重置
    const rs = await request(app).post('/api/billing/key/reset').set('Authorization', u.auth);
    expect(rs.status).toBe(200);
    expect(rs.body.key).not.toBe(r1.body.key);
    expect((await request(app).get('/v1/x').set('X-API-Key', r1.body.key)).status).toBe(401);
    const paid = await makeUser('pro');
    expect((await request(app).post('/api/billing/free-key').set('Authorization', paid.auth)).status).toBe(409);
  });
  it('并发重置同一用户只留下一把有效 Stripe key', async () => {
    const u = await makeUser('pro');
    const rs = await Promise.all([1, 2, 3].map(() => request(app).post('/api/billing/key/reset').set('Authorization', u.auth)));
    const keys = rs.map(r => r.body.key);
    expect(new Set(keys).size).toBe(3);
    const valid = [];
    for (const k of keys) if ((await limitOf({ 'X-API-Key': k })) === '10000') valid.push(k);
    expect(valid).toHaveLength(1);
  });
  it('管理员禁用的 key 不会被重置绕过', async () => {
    const u = await makeUser('pro');
    const k = (await request(app).post('/api/billing/key/reset').set('Authorization', u.auth)).body.key;
    const mine = (await storage.listApiKeys()).filter(x => x.user_id === u.id);
    await storage.setApiKeyDisabled(mine[0].id, true);
    const pub = await import('../api/public.js');
    pub.invalidateKeyCache();
    expect((await request(app).get('/v1/x').set('X-API-Key', k)).status).toBe(401);
    const r = await request(app).post('/api/billing/key/reset').set('Authorization', u.auth);
    expect([r.status, r.body.error]).toEqual([403, 'key_disabled']);
  });
});
