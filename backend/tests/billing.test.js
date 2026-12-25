// Stripe 收费链路测试（2026-12-25）：验签、事件处理（开通/续费/到期）、计划映射
import { describe, it, expect, vi } from 'vitest';
import crypto from 'crypto';

vi.mock('fs', async (orig) => {
  const real = await orig();
  const prices = Object.fromEntries(['pro_monthly', 'pro_yearly', 'builder_monthly', 'enterprise_yearly'].map(n => [n, `price_${n}`]));
  const readFileSync = (p, ...a) => (String(p).includes('stripe.config.json') ? JSON.stringify({ prices }) : real.readFileSync(p, ...a));
  return { ...real, readFileSync, default: { ...real.default, readFileSync } };
});
const {
  BILLING_PLANS, planForPrice, verifyStripeSignature, handleStripeEvent,
} = await import('../api/billing.js');

function sign(raw, secret, t = Math.floor(Date.now() / 1000)) {
  const sig = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  return `t=${t},v1=${sig}`;
}

describe('Stripe webhook 验签', () => {
  const secret = 'whsec_test';
  const raw = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed' });

  it('合法签名通过', () => {
    expect(verifyStripeSignature(raw, sign(raw, secret), secret)).toBe(true);
  });
  it('签名错误 / 篡改请求体 → 拒绝', () => {
    expect(verifyStripeSignature(raw, sign(raw, 'other'), secret)).toBe(false);
    expect(verifyStripeSignature(raw + ' ', sign(raw, secret), secret)).toBe(false);
  });
  it('时间戳超过容忍窗口 → 拒绝（防重放）', () => {
    const old = Math.floor(Date.now() / 1000) - 600;
    expect(verifyStripeSignature(raw, sign(raw, secret, old), secret)).toBe(false);
  });
  it('缺头或缺 secret → 拒绝', () => {
    expect(verifyStripeSignature(raw, '', secret)).toBe(false);
    expect(verifyStripeSignature(raw, sign(raw, secret), '')).toBe(false);
  });
});

describe('付费方案映射', () => {
  it('四个方案都有唯一价格与档位', () => {
    const prices = Object.values(BILLING_PLANS).map(p => p.priceId);
    expect(new Set(prices).size).toBe(4);
    expect(BILLING_PLANS.pro_monthly.tier).toBe('pro');
    expect(BILLING_PLANS.pro_yearly.tier).toBe('pro');
    expect(BILLING_PLANS.builder_monthly.tier).toBe('builder');
    expect(BILLING_PLANS.enterprise_yearly.tier).toBe('enterprise');
    expect(planForPrice(BILLING_PLANS.builder_monthly.priceId)).toBe('builder_monthly');
    expect(planForPrice('price_unknown')).toBeNull();
  });
});

const DAY = 86400;
const now = () => Math.floor(Date.now() / 1000);
const subOf = (plan, status, periodEnd, extra = {}) => ({
  id: 'sub_1', status, metadata: { user_id: '7' },
  items: { data: [{ price: { id: BILLING_PLANS[plan]?.priceId ?? 'price_other_project' }, current_period_end: periodEnd }] }, ...extra,
});
function makeDeps(sub, overrides = {}) {
  const keys = [];
  return {
    stripe: vi.fn().mockResolvedValue(sub),
    updateUserAdmin: vi.fn(),
    listApiKeys: vi.fn(async () => [...keys]),
    createApiKey: vi.fn(async (key, name, tier, user_id) => { keys.push({ id: keys.length + 1, name, user_id, tier, disabled: 0 }); }),
    setApiKeyTier: vi.fn(async (id, tier) => { keys.find(k => k.id === id).tier = tier; }),
    getUserById: vi.fn().mockResolvedValue({ id: 7, email: 'buyer@test.com' }),
    getUserByEmail: vi.fn().mockResolvedValue({ id: 7, email: 'buyer@test.com' }),
    sendApiKeyEmail: vi.fn().mockResolvedValue({ sent: 1 }),
    sendAdminNotice: vi.fn().mockResolvedValue({ sent: 1 }),
    invalidateKeyCache: vi.fn(),
    ...overrides,
  };
}
const checkoutEvt = { type: 'checkout.session.completed', data: { object: { mode: 'subscription', client_reference_id: '7', subscription: 'sub_1' } } };
const subEvt = (kind, object = { id: 'sub_1' }) => ({ type: `customer.subscription.${kind}`, data: { object } });
const invoiceEvt = { type: 'invoice.paid', data: { object: { parent: { subscription_details: { subscription: 'sub_1' } } } } };

describe('handleStripeEvent', () => {
  it('付款 → 开通、写到期时间、发 key 并立即清缓存', async () => {
    const deps = makeDeps(subOf('pro_monthly', 'active', now() + 30 * DAY));
    expect(await handleStripeEvent(checkoutEvt, deps)).toMatchObject({ handled: true, action: 'active', tier: 'pro', keyIssued: true });
    expect(deps.updateUserAdmin).toHaveBeenCalledWith(7, expect.objectContaining({ subscribed: true, subscriptionTier: 'pro' }));
    expect(deps.sendApiKeyEmail).toHaveBeenCalledWith('buyer@test.com', expect.objectContaining({ tier: 'pro' }));
    expect(deps.invalidateKeyCache).toHaveBeenCalled();
  });
  it('一次付款的多个事件并发到达 → 只签发一把 key', async () => {
    const deps = makeDeps(subOf('builder_monthly', 'active', now() + 30 * DAY));
    await Promise.all([checkoutEvt, subEvt('created'), invoiceEvt].map(e => handleStripeEvent(e, deps)));
    expect(deps.createApiKey).toHaveBeenCalledTimes(1);
  });
  it('同账户其他项目的价格 → 忽略，不送 Pro', async () => {
    const deps = makeDeps(subOf('other', 'active', now() + 30 * DAY));
    expect(await handleStripeEvent(invoiceEvt, deps)).toMatchObject({ handled: false, reason: 'unknown_price' });
    expect(deps.updateUserAdmin).not.toHaveBeenCalled();
    expect(deps.createApiKey).not.toHaveBeenCalled();
  });
  it('乱序：事件内容是旧的 incomplete，回查已 active → 以回查为准', async () => {
    const deps = makeDeps(subOf('pro_yearly', 'active', now() + 365 * DAY));
    expect(await handleStripeEvent(subEvt('created', { id: 'sub_1', status: 'incomplete' }), deps)).toMatchObject({ action: 'active' });
  });
  it('首付未完成 → 不动用户状态', async () => {
    const deps = makeDeps(subOf('pro_monthly', 'incomplete', now() + 30 * DAY));
    expect(await handleStripeEvent(subEvt('created'), deps)).toMatchObject({ handled: false, reason: 'incomplete' });
    expect(deps.updateUserAdmin).not.toHaveBeenCalled();
  });
  it('已取消：周期内保留、过期关闭，都不再发 key', async () => {
    const inPeriod = makeDeps(subOf('pro_monthly', 'canceled', now() + 10 * DAY));
    expect(await handleStripeEvent(subEvt('deleted'), inPeriod)).toMatchObject({ action: 'active', keyIssued: false });
    const ended = makeDeps(subOf('pro_monthly', 'canceled', now() - 60));
    expect(await handleStripeEvent(subEvt('deleted'), ended)).toMatchObject({ action: 'inactive', keyIssued: false });
    expect(ended.updateUserAdmin).toHaveBeenCalledWith(7, expect.objectContaining({ subscribed: false }));
  });
  it('已换购 Builder，旧 Pro 结束 → 不关闭 Builder', async () => {
    const deps = makeDeps(subOf('pro_monthly', 'canceled', now() - 60),
      { getUserById: vi.fn().mockResolvedValue({ id: 7, subscription_tier: 'builder', subscription_expires_at: '2099-01-01 00:00:00' }) });
    expect(await handleStripeEvent(subEvt('deleted'), deps)).toMatchObject({ handled: false, reason: 'superseded' });
    expect(deps.updateUserAdmin).not.toHaveBeenCalled();
  });
  it('Builder 到期后改买 Pro → 沿用原 key 且档位降为 pro', async () => {
    const deps = makeDeps(subOf('builder_monthly', 'active', now() + DAY));
    await handleStripeEvent(invoiceEvt, deps);
    deps.stripe.mockResolvedValue(subOf('pro_monthly', 'active', now() + 30 * DAY));
    expect(await handleStripeEvent(invoiceEvt, deps)).toMatchObject({ action: 'active', tier: 'pro', keyIssued: false });
    expect((await deps.listApiKeys()).map(k => k.tier)).toEqual(['pro']);
  });
  it('已升级 Builder，旧 Pro 续费 → 不降回 Pro', async () => {
    const deps = makeDeps(subOf('pro_monthly', 'active', now() + 30 * DAY),
      { getUserById: vi.fn().mockResolvedValue({ id: 7, is_subscribed: 1, subscription_tier: 'builder', subscription_expires_at: '2099-01-01 00:00:00' }) });
    expect(await handleStripeEvent(invoiceEvt, deps)).toMatchObject({ handled: false, reason: 'superseded' });
    expect(deps.updateUserAdmin).not.toHaveBeenCalled();
  });
  it('回查 Stripe 失败 → 抛错让 Stripe 重试，且不堵后续事件', async () => {
    const bad = makeDeps(null, { stripe: vi.fn().mockRejectedValue(new Error('down')) });
    await expect(handleStripeEvent(invoiceEvt, bad)).rejects.toThrow('down');
    const ok = makeDeps(subOf('pro_monthly', 'active', now() + DAY));
    expect(await handleStripeEvent(invoiceEvt, ok)).toMatchObject({ handled: true });
  });
  it('找不到用户 / 非订阅会话 → 忽略', async () => {
    const none = vi.fn().mockResolvedValue(null);
    const deps = makeDeps(subOf('pro_monthly', 'active', now() + DAY), { getUserById: none, getUserByEmail: none });
    expect(await handleStripeEvent(checkoutEvt, deps)).toMatchObject({ reason: 'user_not_found' });
    expect(await handleStripeEvent({ type: 'checkout.session.completed', data: { object: { mode: 'payment' } } }, deps)).toMatchObject({ reason: 'not_subscription' });
  });
});
