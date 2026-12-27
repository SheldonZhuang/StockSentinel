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
  BILLING_PLANS, planForPrice, verifyStripeSignature, handleStripeEvent, switchSubscription,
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
  it('已取消：周期内保留、过期关闭并清空订阅 id（避免手工授权后被误判为 Stripe 订阅），都不再发 key', async () => {
    const inPeriod = makeDeps(subOf('pro_monthly', 'canceled', now() + 10 * DAY));
    expect(await handleStripeEvent(subEvt('deleted'), inPeriod)).toMatchObject({ action: 'active', keyIssued: false });
    expect(inPeriod.updateUserAdmin.mock.calls[0][1].stripeSubscriptionId).toBeUndefined();
    const ended = makeDeps(subOf('pro_monthly', 'canceled', now() - 60));
    expect(await handleStripeEvent(subEvt('deleted'), ended)).toMatchObject({ action: 'inactive', keyIssued: false });
    expect(ended.updateUserAdmin).toHaveBeenCalledWith(7, expect.objectContaining({ subscribed: false, stripeSubscriptionId: null }));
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

describe('升级后旧订阅不再续费（客户门户 2026-12-26）', () => {
  const newSub = () => subOf('builder_monthly', 'active', now() + 30 * DAY, { id: 'sub_new', customer: 'cus_1' });
  const newSubEvt = { type: 'customer.subscription.updated', data: { object: { id: 'sub_new' } } };
  const oldPro = { id: 'sub_old', status: 'active', cancel_at_period_end: false, items: { data: [{ price: { id: BILLING_PLANS.pro_monthly.priceId } }] } };
  const otherProject = { id: 'sub_other', status: 'active', cancel_at_period_end: false, items: { data: [{ price: { id: 'price_housing' } }] } };
  const asPro = () => ({ getUserById: vi.fn().mockResolvedValue({ id: 7, email: 'buyer@test.com', is_subscribed: 1, subscription_tier: 'pro', subscription_expires_at: '2099-01-01 00:00:00' }) });

  it('新订阅生效：同客户旧订阅设为期末取消；当前订阅与其他项目的订阅不动；记录客户与订阅 id', async () => {
    const stripe = vi.fn(async (method, p) => {
      if (method === 'GET' && p === '/subscriptions/sub_new') return newSub();
      if (method === 'GET' && p.startsWith('/subscriptions?')) return { data: [newSub(), oldPro, otherProject] };
      return {};
    });
    const deps = makeDeps(null, { stripe, ...asPro() });
    const r = await handleStripeEvent(newSubEvt, deps);
    expect(r).toMatchObject({ handled: true, action: 'active', tier: 'builder' });
    expect(r.canceledOld).toEqual(['sub_old']);
    expect(stripe).toHaveBeenCalledWith('POST', '/subscriptions/sub_old', { cancel_at_period_end: 'true' });
    expect(stripe).not.toHaveBeenCalledWith('POST', '/subscriptions/sub_new', expect.anything());
    expect(stripe).not.toHaveBeenCalledWith('POST', '/subscriptions/sub_other', expect.anything());
    expect(deps.updateUserAdmin).toHaveBeenCalledWith(7, expect.objectContaining({ stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_new' }));
  });
  it('列出订阅失败（例如缺 subscription_write 权限）：开通照常完成，不抛错', async () => {
    const stripe = vi.fn(async (method, p) => {
      if (method === 'GET' && p === '/subscriptions/sub_new') return newSub();
      if (method === 'GET' && p.startsWith('/subscriptions?')) throw new Error('permission denied');
      return {};
    });
    const deps = makeDeps(null, { stripe, ...asPro() });
    expect(await handleStripeEvent(newSubEvt, deps)).toMatchObject({ handled: true, canceledOld: [] });
  });
  it('周期内已取消的订阅：不改记录里的当前订阅 id，也不触发清理', async () => {
    const stripe = vi.fn(async (method, p) => {
      if (method === 'GET' && p === '/subscriptions/sub_1') return subOf('pro_monthly', 'canceled', now() + 10 * DAY, { id: 'sub_1', customer: 'cus_1' });
      return { data: [oldPro] };
    });
    const deps = makeDeps(null, { stripe });
    expect(await handleStripeEvent(subEvt('deleted'), deps)).toMatchObject({ handled: true, action: 'active', canceledOld: [] });
    expect(deps.updateUserAdmin).toHaveBeenCalledWith(7, expect.objectContaining({ stripeCustomerId: 'cus_1' }));
    expect(deps.updateUserAdmin.mock.calls[0][1]).not.toHaveProperty('stripeSubscriptionId');
    expect(stripe).not.toHaveBeenCalledWith('POST', expect.anything(), expect.anything());
  });
});

describe('134号：改价后老订阅识别与管理员禁用保护', () => {
  it('价格 ID 不认识但 metadata.plan 是本项目方案 → 仍识别档位', async () => {
    const sub = subOf('other', 'active', now() + 30 * DAY, { metadata: { user_id: '7', plan: 'pro_yearly' } });
    const deps = makeDeps(sub);
    expect(await handleStripeEvent(invoiceEvt, deps)).toMatchObject({ handled: true, tier: 'pro' });
  });
  it('只有被管理员禁用的 Stripe key → 不自动补发新 key', async () => {
    const disabledKey = { id: 1, name: 'Stripe pro', user_id: 7, tier: 'pro', disabled: 1 };
    const deps = makeDeps(subOf('pro_monthly', 'active', now() + 30 * DAY), { listApiKeys: vi.fn(async () => [disabledKey]) });
    expect(await handleStripeEvent(invoiceEvt, deps)).toMatchObject({ keyIssued: false });
    expect(deps.createApiKey).not.toHaveBeenCalled();
  });
  it('已有同档手工 key 的付费用户仍会签发 Stripe key（付款成功页与邮件需要）', async () => {
    const manual = { id: 1, name: 'manual', user_id: 7, tier: 'pro', disabled: 0 };
    const deps = makeDeps(subOf('pro_monthly', 'active', now() + 30 * DAY), { listApiKeys: vi.fn(async () => [manual]) });
    expect(await handleStripeEvent(invoiceEvt, deps)).toMatchObject({ keyIssued: true });
    expect(deps.createApiKey).toHaveBeenCalledTimes(1);
  });
});

describe('134号：门户自助换方案（同一订阅改价）', () => {
  it('当前订阅自身从 Builder 降为 Pro（门户换方案）→ 生效并把 key 档位降为 pro', async () => {
    const deps = makeDeps(subOf('pro_monthly', 'active', now() + 30 * DAY, { id: 'sub_cur', customer: 'cus_1' }),
      { getUserById: vi.fn().mockResolvedValue({ id: 7, is_subscribed: 1, subscription_tier: 'builder', subscription_expires_at: '2099-01-01 00:00:00', stripe_subscription_id: 'sub_cur' }) });
    deps.stripe.mockImplementation(async (method, p) => {
      if (method === 'GET' && p === '/subscriptions/sub_cur') return subOf('pro_monthly', 'active', now() + 30 * DAY, { id: 'sub_cur', customer: 'cus_1' });
      if (method === 'GET' && p.startsWith('/subscriptions?')) return { data: [] };
      return {};
    });
    expect(await handleStripeEvent(subEvt('updated', { id: 'sub_cur' }), deps)).toMatchObject({ handled: true, tier: 'pro' });
    expect(deps.updateUserAdmin).toHaveBeenCalledWith(7, expect.objectContaining({ subscriptionTier: 'pro' }));
  });
  it('旧订阅（id 与当前记录不同）的低档续费仍被忽略', async () => {
    const deps = makeDeps(subOf('pro_monthly', 'active', now() + 30 * DAY, { id: 'sub_old', customer: 'cus_1' }),
      { getUserById: vi.fn().mockResolvedValue({ id: 7, is_subscribed: 1, subscription_tier: 'builder', subscription_expires_at: '2099-01-01 00:00:00', stripe_subscription_id: 'sub_new' }) });
    expect(await handleStripeEvent(subEvt('updated', { id: 'sub_old' }), deps)).toMatchObject({ handled: false, reason: 'superseded' });
  });
});

describe('134号追加：/api/billing/switch 自助换方案（直接改订阅价格）', () => {
  const activeUser = (extra = {}) => ({ id: 7, email: 'buyer@test.com', is_subscribed: 1, subscription_tier: 'pro', subscription_expires_at: '2099-01-01 00:00:00', stripe_subscription_id: 'sub_cur', stripe_customer_id: 'cus_1', ...extra });
  const subWith = (plan, extra = {}) => ({
    id: 'sub_cur', status: 'active', metadata: { user_id: '7', plan: 'pro_monthly' },
    items: { data: [{ id: 'si_1', price: { id: BILLING_PLANS[plan].priceId }, current_period_end: now() + 30 * DAY }] }, ...extra,
  });
  function switchDeps(sub, userOverrides = {}, stripeOverrides = {}) {
    const stripe = vi.fn(async (method, p) => {
      if (method === 'GET' && p === '/subscriptions/sub_cur') return sub;
      if (method === 'POST' && p === '/subscriptions/sub_cur') return {};
      if (method === 'GET' && p.startsWith('/subscriptions?')) return { data: [] };
      return {};
    });
    Object.assign(stripe, stripeOverrides);
    return { stripe, getUser: vi.fn().mockResolvedValue(activeUser(userOverrides)) };
  }
  const postOf = stripe => stripe.mock.calls.find(([m]) => m === 'POST');

  it('Pro 月付 → Pro 年付（同档换周期）：立即开票收款（always_invoice）、写 metadata.plan、恢复续费', async () => {
    const deps = switchDeps(subWith('pro_monthly'));
    const r = await switchSubscription(7, 'pro_yearly', deps);
    expect(r).toMatchObject({ status: 200, body: { ok: true, plan: 'pro_yearly', tier: 'pro', proration: 'invoiced_now' }, subId: 'sub_cur' });
    expect(postOf(deps.stripe)).toEqual(['POST', '/subscriptions/sub_cur', {
      'items[0][id]': 'si_1', 'items[0][price]': BILLING_PLANS.pro_yearly.priceId,
      proration_behavior: 'always_invoice', 'metadata[plan]': 'pro_yearly', cancel_at_period_end: 'false',
      payment_behavior: 'error_if_incomplete',
    }]);
  });
  it('Pro 年付 → Enterprise 年付（升档）：立即开票，不留到下次年付才收', async () => {
    const deps = switchDeps(subWith('pro_yearly'), { subscription_tier: 'pro' });
    const r = await switchSubscription(7, 'enterprise_yearly', deps);
    expect(r).toMatchObject({ status: 200, body: { tier: 'enterprise', proration: 'invoiced_now' } });
    const [, , params] = postOf(deps.stripe);
    expect(params.proration_behavior).toBe('always_invoice');
    expect(params.payment_behavior).toBe('error_if_incomplete');
  });
  it('升档立即扣款失败（卡被拒 402）→ 402 payment_failed', async () => {
    const deps = switchDeps(subWith('pro_yearly'));
    deps.stripe.mockImplementation(async (method, p) => {
      if (method === 'GET' && p === '/subscriptions/sub_cur') return subWith('pro_yearly');
      const e = new Error('card declined'); e.status = 402; e.code = 'card_declined'; throw e;
    });
    expect(await switchSubscription(7, 'enterprise_yearly', deps)).toMatchObject({ status: 402, body: { error: 'payment_failed' } });
  });
  it('Builder 月付 → Pro 月付（降档）：create_prorations 计入下期账单', async () => {
    const deps = switchDeps(subWith('builder_monthly'), { subscription_tier: 'builder' });
    const r = await switchSubscription(7, 'pro_monthly', deps);
    expect(r).toMatchObject({ status: 200, body: { tier: 'pro', proration: 'next_invoice' } });
    const [, , params] = postOf(deps.stripe);
    expect(params['items[0][price]']).toBe(BILLING_PLANS.pro_monthly.priceId);
    expect(params.proration_behavior).toBe('create_prorations');
    expect(params.payment_behavior).toBeUndefined();
  });
  it('Pro 年付 → Pro 月付（年转月）：create_prorations（剩余年付留作抵扣）', async () => {
    const deps = switchDeps(subWith('pro_yearly'));
    expect(await switchSubscription(7, 'pro_monthly', deps)).toMatchObject({ status: 200, body: { proration: 'next_invoice' } });
    expect(postOf(deps.stripe)[2].proration_behavior).toBe('create_prorations');
  });
  it('已排定期末取消：再点当前方案 = 恢复自动续费（200 resumed，不改价）；切换其他方案也会恢复并标记 resumed', async () => {
    const same = switchDeps(subWith('pro_monthly', { cancel_at_period_end: true }));
    expect(await switchSubscription(7, 'pro_monthly', same)).toMatchObject({ status: 200, body: { ok: true, resumed: true, changed: false } });
    expect(postOf(same.stripe)).toEqual(['POST', '/subscriptions/sub_cur', { cancel_at_period_end: 'false' }]);
    const other = switchDeps(subWith('pro_monthly', { cancel_at_period_end: true }));
    expect(await switchSubscription(7, 'builder_monthly', other)).toMatchObject({ status: 200, body: { resumed: true, tier: 'builder' } });
  });
  it('欠费（past_due）的订阅不能换方案 → 409 subscription_past_due', async () => {
    const deps = switchDeps(subWith('pro_monthly', { status: 'past_due' }));
    expect(await switchSubscription(7, 'pro_yearly', deps)).toMatchObject({ status: 409, body: { error: 'subscription_past_due' } });
    expect(postOf(deps.stripe)).toBeUndefined();
  });
  it('已是目标方案 → 409 already_on_plan，不调用 Stripe 写接口', async () => {
    const deps = switchDeps(subWith('pro_monthly'));
    expect(await switchSubscription(7, 'pro_monthly', deps)).toMatchObject({ status: 409, body: { error: 'already_on_plan' } });
    expect(postOf(deps.stripe)).toBeUndefined();
  });
  it('其他产品/非本项目订阅 → 409 unsupported_subscription，不改价', async () => {
    const sub = { id: 'sub_cur', status: 'active', metadata: {}, items: { data: [{ id: 'si_1', price: { id: 'price_other_project' } }] } };
    const deps = switchDeps(sub);
    expect(await switchSubscription(7, 'pro_monthly', deps)).toMatchObject({ status: 409, body: { error: 'unsupported_subscription' } });
    expect(postOf(deps.stripe)).toBeUndefined();
  });
  it('多个 item 的订阅 → 不支持', async () => {
    const sub = subWith('pro_monthly');
    sub.items.data.push({ id: 'si_2', price: { id: 'price_other_project' } });
    expect(await switchSubscription(7, 'pro_monthly', switchDeps(sub))).toMatchObject({ status: 409, body: { error: 'unsupported_subscription' } });
  });
  it('没有有效订阅 / 没有 Stripe 订阅 / 订阅已取消 → 拒绝', async () => {
    expect(await switchSubscription(7, 'pro_yearly', switchDeps(subWith('pro_monthly'), { is_subscribed: 0 }))).toMatchObject({ status: 403 });
    expect(await switchSubscription(7, 'pro_yearly', switchDeps(subWith('pro_monthly'), { stripe_subscription_id: null }))).toMatchObject({ status: 409, body: { error: 'no_stripe_subscription' } });
    expect(await switchSubscription(7, 'pro_yearly', switchDeps(subWith('pro_monthly', { status: 'canceled' })))).toMatchObject({ status: 409, body: { error: 'subscription_not_active' } });
  });
  it('未知方案 → 400；Stripe 改价失败 → 502', async () => {
    expect(await switchSubscription(7, 'gold', switchDeps(subWith('pro_monthly')))).toMatchObject({ status: 400, body: { error: 'unknown_plan' } });
    const stripe = vi.fn(async (method, p) => {
      if (method === 'GET') return subWith('pro_monthly');
      throw new Error('denied');
    });
    expect(await switchSubscription(7, 'pro_yearly', { stripe, getUser: vi.fn().mockResolvedValue(activeUser()) })).toMatchObject({ status: 502, body: { error: 'switch_unavailable' } });
  });
  it('改价后立即同步档位（走 webhook 同一路径），不等 Stripe 推送', async () => {
    // 直接调 export 的 switchSubscription 不会自动同步；路由层负责调用 handleStripeEvent（此处验证事件路径可处理改价后的订阅）
    const deps = makeDeps(subWith('pro_yearly', { customer: 'cus_1' }), {
      getUserById: vi.fn().mockResolvedValue({ id: 7, is_subscribed: 1, subscription_tier: 'builder', subscription_expires_at: '2099-01-01 00:00:00', stripe_subscription_id: 'sub_cur' }),
    });
    deps.stripe.mockImplementation(async (method, p) => {
      if (method === 'GET' && p === '/subscriptions/sub_cur') return subWith('pro_yearly', { customer: 'cus_1' });
      if (method === 'GET' && p.startsWith('/subscriptions?')) return { data: [] };
      return {};
    });
    expect(await handleStripeEvent({ type: 'customer.subscription.updated', data: { object: { id: 'sub_cur', client_reference_id: '7' } } }, deps))
      .toMatchObject({ handled: true, tier: 'pro' });
  });
});
