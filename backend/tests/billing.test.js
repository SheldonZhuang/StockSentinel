// Stripe 收费链路测试（2026-12-25）：验签、事件处理（开通/续费/到期）、计划映射
import { describe, it, expect, vi } from 'vitest';
import crypto from 'crypto';
import {
  BILLING_PLANS, planForPrice, verifyStripeSignature, handleStripeEvent,
} from '../api/billing.js';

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

function makeDeps(overrides = {}) {
  return {
    stripe: vi.fn(),
    updateUserAdmin: vi.fn(),
    listApiKeys: vi.fn().mockResolvedValue([]),
    createApiKey: vi.fn().mockResolvedValue({ id: 1 }),
    getUserById: vi.fn().mockResolvedValue({ id: 7, email: 'buyer@test.com' }),
    getUserByEmail: vi.fn().mockResolvedValue(null),
    sendApiKeyEmail: vi.fn().mockResolvedValue({ sent: 1, failed: 0 }),
    sendAdminNotice: vi.fn().mockResolvedValue({ sent: 1, failed: 0 }),
    ...overrides,
  };
}

describe('handleStripeEvent 订阅开通/续费/到期', () => {
  it('checkout.session.completed → 开通订阅、写到期时间与档位、签发 key 并邮件', async () => {
    const periodEnd = Math.floor(Date.now() / 1000) + 30 * 86400;
    const deps = makeDeps();
    deps.stripe.mockResolvedValue({
      id: 'sub_1', status: 'active', metadata: { user_id: '7', plan: 'pro_monthly' },
      items: { data: [{ price: { id: BILLING_PLANS.pro_monthly.priceId }, current_period_end: periodEnd }] },
    });
    const r = await handleStripeEvent({
      type: 'checkout.session.completed',
      data: { object: { mode: 'subscription', client_reference_id: '7', metadata: { user_id: '7', plan: 'pro_monthly' }, subscription: 'sub_1', customer_email: 'buyer@test.com' } },
    }, deps);
    expect(r).toMatchObject({ handled: true, action: 'activated', tier: 'pro', keyIssued: true });
    expect(deps.updateUserAdmin).toHaveBeenCalledWith(7, expect.objectContaining({
      subscribed: true, subscriptionTier: 'pro', subscriptionExpiresAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
    }));
    expect(deps.createApiKey).toHaveBeenCalledWith(expect.stringMatching(/^sk_ss_[0-9a-f]{48}$/), 'Stripe pro', 'pro', 7);
    expect(deps.sendApiKeyEmail).toHaveBeenCalledWith('buyer@test.com', expect.objectContaining({ tier: 'pro' }));
  });

  it('已有同档位 key → 不重复签发', async () => {
    const deps = makeDeps({ listApiKeys: vi.fn().mockResolvedValue([{ user_id: 7, tier: 'pro', disabled: 0 }]) });
    deps.stripe.mockResolvedValue({
      id: 'sub_1', status: 'active',
      items: { data: [{ price: { id: BILLING_PLANS.pro_yearly.priceId }, current_period_end: Math.floor(Date.now() / 1000) + 86400 }] },
    });
    const r = await handleStripeEvent({
      type: 'checkout.session.completed',
      data: { object: { mode: 'subscription', client_reference_id: '7', metadata: { user_id: '7', plan: 'pro_yearly' }, subscription: 'sub_1' } },
    }, deps);
    expect(r.keyIssued).toBe(false);
    expect(deps.createApiKey).not.toHaveBeenCalled();
  });

  it('非订阅模式会话忽略', async () => {
    const deps = makeDeps();
    const r = await handleStripeEvent({ type: 'checkout.session.completed', data: { object: { mode: 'payment' } } }, deps);
    expect(r).toMatchObject({ handled: false, reason: 'not_subscription' });
    expect(deps.updateUserAdmin).not.toHaveBeenCalled();
  });

  it('subscription.deleted：到期时间已过 → subscribed=false（到期降级）', async () => {
    const deps = makeDeps();
    const past = Math.floor(Date.now() / 1000) - 60;
    const r = await handleStripeEvent({
      type: 'customer.subscription.deleted',
      data: { object: { id: 'sub_1', status: 'canceled', metadata: { user_id: '7', plan: 'builder_monthly' }, items: { data: [{ price: { id: BILLING_PLANS.builder_monthly.priceId }, current_period_end: past }] } } },
    }, deps);
    expect(r).toMatchObject({ handled: true, action: 'sync_inactive', tier: 'builder' });
    expect(deps.updateUserAdmin).toHaveBeenCalledWith(7, expect.objectContaining({ subscribed: false, subscriptionTier: 'builder' }));
    expect(deps.createApiKey).not.toHaveBeenCalled();
  });

  it('subscription.updated：canceled 但周期未结束 → 保留有效至周期末', async () => {
    const deps = makeDeps();
    const future = Math.floor(Date.now() / 1000) + 10 * 86400;
    const r = await handleStripeEvent({
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_1', status: 'canceled', metadata: { user_id: '7', plan: 'pro_monthly' }, items: { data: [{ price: { id: BILLING_PLANS.pro_monthly.priceId }, current_period_end: future }] } } },
    }, deps);
    expect(r).toMatchObject({ handled: true, action: 'sync_active' });
    expect(deps.updateUserAdmin).toHaveBeenCalledWith(7, expect.objectContaining({ subscribed: true }));
  });

  it('invoice.paid：回查订阅并延长到期时间（续费）', async () => {
    const deps = makeDeps();
    const future = Math.floor(Date.now() / 1000) + 365 * 86400;
    deps.stripe.mockResolvedValue({
      id: 'sub_1', status: 'active', metadata: { user_id: '7', plan: 'enterprise_yearly' },
      items: { data: [{ price: { id: BILLING_PLANS.enterprise_yearly.priceId }, current_period_end: future }] },
    });
    const r = await handleStripeEvent({
      type: 'invoice.paid',
      data: { object: { parent: { subscription_details: { subscription: 'sub_1' } }, customer_email: 'buyer@test.com' } },
    }, deps);
    expect(r).toMatchObject({ handled: true, action: 'renewed', tier: 'enterprise', keyIssued: true });
    expect(deps.stripe).toHaveBeenCalledWith('GET', '/subscriptions/sub_1');
  });

  it('找不到用户 → 不激活、不签 key', async () => {
    const deps = makeDeps({ getUserById: vi.fn().mockResolvedValue(null), getUserByEmail: vi.fn().mockResolvedValue(null) });
    const r = await handleStripeEvent({
      type: 'checkout.session.completed',
      data: { object: { mode: 'subscription', metadata: { user_id: '999', plan: 'pro_monthly' }, subscription: 'sub_1' } },
    }, deps);
    expect(r).toMatchObject({ handled: false, reason: 'user_not_found' });
    expect(deps.updateUserAdmin).not.toHaveBeenCalled();
  });
});
