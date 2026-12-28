// Stripe 收费链路（2026-12-25）：Checkout Session + webhook 自动开通订阅
// 为什么不用 Payment Links：当前受限密钥没有 payment_links_write 权限，但可以创建
// Checkout Session（站内选方案 → 跳转 Stripe 结算 → 回站），体验更好且无需后台手工建链接。
//
// 链路：登录用户 POST /api/billing/checkout {plan} → Stripe Checkout（订阅模式）
//   → webhook checkout.session.completed / customer.subscription.* / invoice.paid
//   → 写 users.is_subscribed + subscription_expires_at + subscription_tier
//   → 自动签发该档位 API key 并邮件发送（仅首次）
//   → 到期后 resolveTier / effectiveTierFor 按 free 计（不改 key，续费即恢复）
//
// 安全：webhook 必须用原始请求体验签（server.js 在 express.json 之前挂载本处理器）。

import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import { asyncRoute } from '../utils/async-route.js';
import { requireAuth } from './auth.js';
import { ipRateLimit } from '../utils/ip-rate-limit.js';
import { invalidateKeyCache } from './public.js';
import {
  getUserById, getUserByEmail, updateUserAdmin, createApiKey, listApiKeys,
  setApiKeyTier, setApiKeyDisabled, isSubscriptionActive,
} from '../utils/storage.js';
import { sendApiKeyEmail, sendAdminNotice } from '../utils/mailer.js';

const router = express.Router();
const STRIPE_API = 'https://api.stripe.com/v1';
const FRONTEND_URL = () => (process.env.FRONTEND_URL || 'https://stocksentinel.org');

// 方案 → Stripe Price。价格 ID 由 scripts/stripe-setup.mjs 写入 config/stripe.config.json
const stripeCfg = JSON.parse(fs.readFileSync(new URL('../config/stripe.config.json', import.meta.url), 'utf8'));
const plan = (name, tier, label) => ({ priceId: stripeCfg.prices[name] || null, tier, label });
export const BILLING_PLANS = {
  pro_monthly: plan('pro_monthly', 'pro', 'Pro 月付 $9/月'),
  pro_yearly: plan('pro_yearly', 'pro', 'Pro 年付 $79/年'),
  builder_monthly: plan('builder_monthly', 'builder', 'Builder 月付 $29/月'),
  enterprise_yearly: plan('enterprise_yearly', 'enterprise', 'Enterprise 年付 $999/年'),
};

export function planForPrice(priceId) {
  if (!priceId) return null;
  for (const [name, p] of Object.entries(BILLING_PLANS)) {
    if (p.priceId === priceId) return name;
  }
  return null;
}

async function stripeRequest(method, path, params) {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error('STRIPE_SECRET_KEY not configured');
  const opts = { method, headers: { Authorization: `Bearer ${key}` } };
  if (params) {
    opts.headers['Content-Type'] = 'application/x-www-form-urlencoded';
    opts.body = new URLSearchParams(params).toString();
  }
  const res = await fetch(`${STRIPE_API}${path}`, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error?.message || `Stripe ${res.status}`);
    err.status = res.status;
    err.code = data?.error?.code;
    throw err;
  }
  return data;
}

function unixToSql(ts) {
  if (!ts) return null;
  const d = new Date(Number(ts) * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 19).replace('T', ' ');
}

// Basil 起 current_period_end 从 Subscription 移到 SubscriptionItem；三处兜底
function periodEndOf(sub) {
  return sub?.current_period_end
    ?? sub?.items?.data?.[0]?.current_period_end
    ?? null;
}

// --- 签名验证（Stripe 文档：HMAC-SHA256(secret, `${t}.${rawPayload}`)） ---
export function verifyStripeSignature(rawBody, signatureHeader, secret, toleranceSec = 300) {
  if (!rawBody || !signatureHeader || !secret) return false;
  const parts = String(signatureHeader).split(',').map(s => s.trim());
  let timestamp = null;
  const signatures = [];
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const k = part.slice(0, eq);
    const v = part.slice(eq + 1);
    if (k === 't') timestamp = v;
    else if (k === 'v1') signatures.push(v);
  }
  if (!timestamp || !/^\d+$/.test(timestamp) || !signatures.length) return false;
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > toleranceSec) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  const expectedBuf = Buffer.from(expected);
  return signatures.some((sig) => {
    const buf = Buffer.from(sig);
    return buf.length === expectedBuf.length && crypto.timingSafeEqual(buf, expectedBuf);
  });
}

// 刚签发的明文 key 在内存里留 30 分钟，供付款成功页显示（库里只存哈希）；过期或重启后用「重置」拿新 key
const FRESH_KEY_MS = 30 * 60 * 1000;
const freshKeys = new Map(); // userId → { key, at }
function rememberKey(userId, key) {
  for (const [id, v] of freshKeys) if (Date.now() - v.at > FRESH_KEY_MS) freshKeys.delete(id);
  freshKeys.set(userId, { key, at: Date.now() });
}
const TIER_RANK = { pro: 1, builder: 2, enterprise: 3 };
// 2026-12-28：历史手工订阅用户 subscription_tier 为 NULL，订阅有效时兜底 pro（与 storage.effectiveTierFor 一致）；
// 显式 free 不算付费档
const paidTierOf = user => {
  if (!isSubscriptionActive(user)) return null;
  const tier = user.subscription_tier ?? 'pro';
  return TIER_RANK[tier] ? tier : null;
};
const rankOf = user => TIER_RANK[paidTierOf(user)] || 0;
const isStripeKey = (k, userId) => k.user_id === userId && !k.disabled && String(k.name || '').startsWith('Stripe ');

async function ensureTierKey(userId, tier, deps) {
  const { listApiKeys: listKeys = listApiKeys, createApiKey: createKey = createApiKey,
    getUserById: getUser = getUserById, sendApiKeyEmail: emailKey = sendApiKeyEmail,
    sendAdminNotice: notifyAdmin = sendAdminNotice } = deps;
  const keys = await listKeys();
  // 换购套餐沿用同一把 key 并同步档位：旧 key 若保留高档位，降购后仍会按高档计额度
  const stripeName = k => k.user_id === userId && String(k.name || '').startsWith('Stripe ');
  const allStripe = keys.filter(stripeName);
  const own = allStripe.filter(k => !k.disabled);
  if (own.length) {
    for (const k of own) if (k.tier !== tier) await (deps.setApiKeyTier || setApiKeyTier)(k.id, tier);
    return null;
  }
  // 只剩被禁用的 Stripe key（管理员手动禁用）：不自动补发，否则禁用会被下一次续费事件静默解除
  if (allStripe.length) return null;
  // 已有同名档位的手工 key 也照常签发 Stripe key：付款成功页、重置与邮件都认 Stripe key，
  // 否则已付费用户拿不到 key、页面空白（手工 key 保留可用，不回收）
  const key = 'sk_ss_' + crypto.randomBytes(24).toString('hex');
  await createKey(key, `Stripe ${tier}`, tier, userId);
  rememberKey(userId, key);
  const user = await getUser(userId);
  const sent = await emailKey(user?.email, { key, tier });
  if (!sent?.sent) {
    // 邮件没发出去时把明文 key 交给管理员人工转交（明文 key 只在签发时出现过一次）
    await notifyAdmin(process.env.ADMIN_EMAIL, {
      tag: 'Stripe 新订阅',
      subject: `API key 邮件未发出，请人工转交 ${user?.email || ''}`,
      lines: [`档位：${tier}`, `API key：${key}`],
    }).catch(() => {});
  }
  return { key, emailed: !!sent?.sent };
}

// 找到用户：优先 metadata.user_id / client_reference_id，其次邮箱
async function resolveUserId(userId, email, deps) {
  const getUser = deps.getUserById || getUserById;
  const getByEmail = deps.getUserByEmail || getUserByEmail;
  if (userId && /^\d+$/.test(String(userId))) {
    const u = await getUser(Number(userId));
    if (u) return u.id;
  }
  if (email) {
    const u = await getByEmail(email);
    if (u) return u.id;
  }
  return null;
}

const HANDLED_EVENTS = new Set(['checkout.session.completed', 'customer.subscription.created',
  'customer.subscription.updated', 'customer.subscription.deleted', 'invoice.paid']);

function subscriptionIdOf(type, obj) {
  if (type.startsWith('customer.subscription.')) return obj.id;
  return obj.subscription || obj.parent?.subscription_details?.subscription
    || obj.lines?.data?.[0]?.parent?.subscription_item_details?.subscription || null;
}

// 升级后旧订阅会继续续费扣款：新订阅生效时把同一客户下其他本项目订阅设为「期末取消」。
// 不立即取消，已付的周期仍然有效；也不碰其他产品/其他项目的订阅（只认本项目价格）。
// 失败只记日志不回滚：订阅动作需要 subscription_write 权限，缺权限不能拖垮开通 webhook。
// 升级清理（2026-12-26，132号修事件乱序）：只清理「比当前订阅更早创建」的订阅。
// 若旧订阅的 invoice.paid 晚于新购订阅到达（Stripe 事件乱序），原实现会把刚买的新订阅
// 也设成期末取消且之后无人恢复 → 新订阅静默不续费。created 缺失时保持旧行为（测试桩无该字段）。
async function cancelSupersededSubscriptions(stripe, customerId, keepSubId, keepCreated) {
  let list;
  try {
    list = await stripe('GET', `/subscriptions?customer=${encodeURIComponent(customerId)}&status=all&limit=20`);
  } catch (err) {
    console.warn('[stripe] list subscriptions for upgrade cleanup failed:', err.message);
    return [];
  }
  const canceled = [];
  for (const other of Array.isArray(list?.data) ? list.data : []) {
    if (!other?.id || other.id === keepSubId) continue;
    if (typeof keepCreated === 'number' && typeof other.created === 'number' && other.created > keepCreated) continue;
    if (!['active', 'trialing', 'past_due'].includes(other.status) || other.cancel_at_period_end) continue;
    const otherPrice = other.items?.data?.[0]?.price?.id;
    if (!BILLING_PLANS[planForPrice(otherPrice) || (BILLING_PLANS[other.metadata?.plan] ? other.metadata?.plan : null)]) continue;
    try {
      await stripe('POST', `/subscriptions/${other.id}`, { cancel_at_period_end: 'true' });
      canceled.push(other.id);
    } catch (err) {
      console.warn(`[stripe] cancel superseded subscription ${other.id} failed:`, err.message);
    }
  }
  return canceled;
}

// 一次付款会近乎同时到达多个事件；串行处理，避免并发时重复签发 key
let eventQueue = Promise.resolve();
export function handleStripeEvent(event, deps = {}) {
  const run = eventQueue.then(() => processStripeEvent(event, deps));
  eventQueue = run.catch(() => {});
  return run;
}

/**
 * 处理 Stripe 事件（deps 可注入假实现）。
 * Stripe 不保证事件顺序，所以事件只当通知，状态一律回查订阅；回查失败抛错 → 500 → Stripe 重试。
 * 只认本项目的价格：不认识的价格直接忽略，不能按 pro 兜底（同账户其他产品的买家会白拿 Pro）。
 */
async function processStripeEvent(event, deps) {
  const { stripe = stripeRequest } = deps;
  const updateUser = deps.updateUserAdmin || updateUserAdmin;
  const getUser = deps.getUserById || getUserById;
  const type = event?.type;
  const obj = event?.data?.object || {};
  if (!HANDLED_EVENTS.has(type)) return { handled: false, reason: 'ignored_event' };
  if (type === 'checkout.session.completed' && obj.mode !== 'subscription') return { handled: false, reason: 'not_subscription' };
  const subId = subscriptionIdOf(type, obj);
  if (!subId) return { handled: false, reason: 'no_subscription' };

  const sub = await stripe('GET', `/subscriptions/${subId}`);
  // 价格 ID 认识就用价格；改价后重建了 Price 时老订阅仍挂在旧价上，回退到我们写入的
  // metadata.plan（checkout 时 subscription_data[metadata][plan]）。只认本项目自己的方案名，
  // 其他产品的订阅没有该 metadata，仍按 unknown_price 忽略
  const pricePlan = planForPrice(sub.items?.data?.[0]?.price?.id);
  const metaPlan = BILLING_PLANS[sub.metadata?.plan] ? sub.metadata.plan : null;
  const tier = BILLING_PLANS[pricePlan || metaPlan]?.tier;
  const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer?.id || null;
  if (!tier) return { handled: false, reason: 'unknown_price' };
  const userId = await resolveUserId(sub.metadata?.user_id || obj.client_reference_id,
    obj.customer_email || obj.customer_details?.email, deps);
  if (!userId) return { handled: false, reason: 'user_not_found' };

  const { status } = sub;
  // 首付未完成：还没有付过款，不动用户现有状态
  if (['incomplete', 'incomplete_expired'].includes(status)) return { handled: false, reason: status };
  const periodEnd = periodEndOf(sub);
  if (!periodEnd) throw new Error(`subscription ${subId} has no period end`);
  const expiresAt = unixToSql(periodEnd);
  // canceled 但仍在已付周期内：保留到周期末，之后 isSubscriptionActive 自动判失效
  const active = ['active', 'trialing', 'past_due'].includes(status)
    || (status === 'canceled' && Number(periodEnd) * 1000 > Date.now());

  const u = await getUser(userId);
  // 升级后旧的低档订阅仍可能续费：不能把用户降回低档。
  // 例外：事件来自用户当前记录的订阅本身（门户自助降档/换方案，同一订阅改价）→ 必须生效。
  // 旧订阅（id 不同）的续费/结束事件仍按 superseded 忽略
  const sameSub = u?.stripe_subscription_id && u.stripe_subscription_id === subId;
  if (active && rankOf(u) > TIER_RANK[tier] && !sameSub) return { handled: false, reason: 'superseded' };
  // 132号：手动永久授权（expires NULL）不能被另一笔旧订阅的结束事件清掉
  if (!active) {
    // 用户可能已换购另一档：旧订阅结束不能关掉新订阅
    const manualPermanent = u?.subscription_tier && u.subscription_expires_at == null;
    if (u?.subscription_tier && (u.subscription_tier !== tier || manualPermanent || u.subscription_expires_at > expiresAt)) {
      return { handled: false, reason: 'superseded' };
    }
  }
  await updateUser(userId, {
    subscribed: active, subscriptionExpiresAt: expiresAt, subscriptionTier: tier,
    // 门户会话与升级清理都靠这两列；canceled（周期内仍可用）时不改当前订阅 id；
    // 已过期/结束的取消订阅清空 id，避免管理员之后手工授权时被误判为仍有 Stripe 订阅可切换
    ...(customerId ? { stripeCustomerId: customerId } : {}),
    ...(status !== 'canceled' ? { stripeSubscriptionId: subId } : (active ? {} : { stripeSubscriptionId: null })),
  });
  const canceledOld = active && status !== 'canceled' && customerId
    ? await cancelSupersededSubscriptions(stripe, customerId, subId, sub.created) : [];
  const issued = active && status !== 'canceled' ? await ensureTierKey(userId, tier, deps) : null;
  (deps.invalidateKeyCache || invalidateKeyCache)(); // 付款后立即生效，不等 5 分钟缓存
  if (canceledOld.length) console.log('[stripe] old subscriptions set to cancel at period end:', canceledOld.join(','));
  return { handled: true, action: active ? 'active' : 'inactive', tier, status, keyIssued: !!issued, canceledOld };
}

// 换方案（2026-12-26，134号追加）：直接改当前订阅的价格（升级/降级/月付↔年付），按比例结算。
// 为什么不用 Stripe 客户门户的 subscription_update：Stripe 限制同一产品同一计费周期只能暴露一个价格，
// 而我们的 Pro 月付与 Builder 月付(、Pro 年付与 Enterprise 年付)同属一个产品，门户会 400
// 「Prices for the same product and currency must have unique billing intervals」。
// 门户只负责取消订阅/发票/改付款方式；换方案走这里。
// 只改本项目自己的订阅（价格能映射到 BILLING_PLANS 或 metadata.plan 为本项目方案）；
// proration_behavior=create_prorations：差额按剩余周期比例计入下一期账单（升档不立即扣款，
// 降档的剩余金额留作抵扣）；billing_cycle_anchor 不变；之前设了期末取消的，切换即恢复续费。
export async function switchSubscription(userId, planKey, deps = {}) {
  const { stripe = stripeRequest, getUser = getUserById } = deps;
  const target = BILLING_PLANS[planKey];
  if (!target || !target.priceId) return { status: 400, body: { error: 'unknown_plan', plans: Object.keys(BILLING_PLANS) } };
  const user = await getUser(userId);
  if (!user) return { status: 404, body: { error: 'user not found' } };
  if (!paidTierOf(user)) {
    return { status: 403, body: { error: 'no_active_subscription' } };
  }
  const subId = user.stripe_subscription_id;
  if (!subId) return { status: 409, body: { error: 'no_stripe_subscription' } };
  let sub;
  try {
    sub = await stripe('GET', `/subscriptions/${subId}`);
  } catch (err) {
    console.error('[billing] switch: fetch subscription failed:', err.message);
    return { status: 502, body: { error: 'switch_unavailable' } };
  }
  if (!sub || !['active', 'trialing', 'past_due'].includes(sub.status)) {
    return { status: 409, body: { error: 'subscription_not_active', status: sub?.status || null } };
  }
  // 已欠费（past_due）的订阅不能换方案：先经门户更新付款方式把欠款结清
  if (sub.status === 'past_due') return { status: 409, body: { error: 'subscription_past_due' } };
  const items = Array.isArray(sub.items?.data) ? sub.items.data : [];
  if (items.length !== 1 || !items[0]?.id) return { status: 409, body: { error: 'unsupported_subscription' } };
  const item = items[0];
  const curPriceId = item.price?.id;
  const wasCanceling = !!sub.cancel_at_period_end;
  // 当前方案 + 已排定期末取消：再点一次当前方案 = 恢复自动续费（否则用户没有入口撤回取消）
  if (curPriceId === target.priceId) {
    if (!wasCanceling) return { status: 409, body: { error: 'already_on_plan', plan: planKey } };
    try {
      await stripe('POST', `/subscriptions/${subId}`, { cancel_at_period_end: 'false' });
    } catch (err) {
      console.error('[billing] resume subscription failed:', err.message);
      return { status: 502, body: { error: 'switch_unavailable' } };
    }
    return { status: 200, body: { ok: true, plan: planKey, tier: target.tier, resumed: true, changed: false }, subId };
  }
  // 同账户其他产品/手工建的订阅：价格与 metadata.plan 都认不出本项目方案 → 不动
  const curPlan = planForPrice(curPriceId) || (BILLING_PLANS[sub.metadata?.plan] ? sub.metadata.plan : null);
  if (!curPlan) return { status: 409, body: { error: 'unsupported_subscription' } };
  // 升档（更高档位，或同档月付→年付）必须立即开票收款：create_prorations 会把大额差额拖到
  // 下一次续费才收（Pro 年付升 Enterprise 年付可拖近一年），档位却当场生效 → 先用后付风险。
  // 降档 / 年付→月付用 create_prorations：差额留作抵扣，计入下期账单。
  const curTier = BILLING_PLANS[curPlan].tier;
  const isYearly = k => k.endsWith('_yearly');
  const isUpgrade = TIER_RANK[target.tier] > TIER_RANK[curTier]
    || (target.tier === curTier && !isYearly(curPlan) && isYearly(planKey));
  const params = {
    'items[0][id]': item.id,
    'items[0][price]': target.priceId,
    proration_behavior: isUpgrade ? 'always_invoice' : 'create_prorations',
    'metadata[plan]': planKey,
    cancel_at_period_end: 'false',
    ...(isUpgrade ? { payment_behavior: 'error_if_incomplete' } : {}),
  };
  try {
    await stripe('POST', `/subscriptions/${subId}`, params);
  } catch (err) {
    console.error('[billing] switch failed:', err.message);
    // 升档立即扣款失败（卡被拒等）：Stripe 返回 402，订阅未改动
    if (isUpgrade && err.status === 402) return { status: 402, body: { error: 'payment_failed' } };
    return { status: 502, body: { error: 'switch_unavailable' } };
  }
  return { status: 200, body: {
    ok: true, plan: planKey, tier: target.tier, resumed: wasCanceling,
    proration: isUpgrade ? 'invoiced_now' : 'next_invoice',
  }, subId };
}

// POST /api/stripe/webhook — 由 server.js 在 express.json 之前用 express.raw 挂载
export async function stripeWebhookHandler(req, res) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return res.status(503).json({ error: 'webhook_not_configured' });
  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  if (!verifyStripeSignature(raw, req.headers['stripe-signature'], secret)) {
    return res.status(400).json({ error: 'invalid_signature' });
  }
  let event;
  try { event = JSON.parse(raw); } catch { return res.status(400).json({ error: 'invalid_json' }); }
  try {
    const result = await handleStripeEvent(event);
    console.log('[stripe] event', event.type, JSON.stringify(result));
    res.json({ received: true, ...result });
  } catch (err) {
    console.error('[stripe] webhook processing failed:', err.message);
    res.status(500).json({ error: 'processing_failed' }); // 5xx 让 Stripe 重试
  }
}

// POST /api/billing/checkout {plan} — 登录用户创建订阅结算会话，返回 Stripe 托管支付页 URL
router.post('/checkout', requireAuth, ipRateLimit({ max: 10, keyFn: req => `u:${req.user.id}` }), asyncRoute(async (req, res) => {
  const planKey = req.body?.plan;
  const plan = BILLING_PLANS[planKey];
  if (!plan) return res.status(400).json({ error: 'unknown_plan', plans: Object.keys(BILLING_PLANS) });
  if (!plan.priceId || !process.env.STRIPE_SECRET_KEY) return res.status(503).json({ error: 'billing_not_configured' });
  const user = await getUserById(req.user.id);
  if (!user) return res.status(404).json({ error: 'user not found' });
  // 防重复扣款：同档或更低档在有效期内不能再买；升级放行
  if (rankOf(user) >= TIER_RANK[plan.tier]) {
    return res.status(409).json({ error: 'already_subscribed', tier: user.subscription_tier, expiresAt: user.subscription_expires_at });
  }
  const front = FRONTEND_URL();
  const params = {
    mode: 'subscription',
    'line_items[0][price]': plan.priceId,
    'line_items[0][quantity]': '1',
    // 已记录过客户就复用同一客户（升级后的订阅与原订阅同属一个客户，门户与旧订阅清理才找得到）
    ...(user.stripe_customer_id ? { customer: user.stripe_customer_id } : { customer_email: user.email }),
    client_reference_id: String(user.id),
    'metadata[user_id]': String(user.id),
    'metadata[plan]': planKey,
    'subscription_data[metadata][user_id]': String(user.id),
    'subscription_data[metadata][plan]': planKey,
    allow_promotion_codes: 'true',
    success_url: `${front}/pricing?checkout=success`,
    cancel_url: `${front}/pricing?checkout=cancel`,
  };
  try {
    const session = await stripeRequest('POST', '/checkout/sessions', params);
    res.json({ url: session.url, id: session.id });
  } catch (err) {
    console.error('[billing] checkout session failed:', err.message);
    res.status(502).json({ error: 'checkout_unavailable', message: 'Payment provider is temporarily unavailable' });
  }
}));

// POST /api/billing/portal — 客户自助门户（取消订阅、看发票、改付款方式），返回 Stripe 托管页 URL
router.post('/portal', requireAuth, ipRateLimit({ max: 10, keyFn: req => `u:${req.user.id}` }), asyncRoute(async (req, res) => {
  if (!process.env.STRIPE_SECRET_KEY) return res.status(503).json({ error: 'billing_not_configured' });
  const user = await getUserById(req.user.id);
  if (!paidTierOf(user)) return res.status(403).json({ error: 'no_active_subscription' });
  if (!user.stripe_customer_id) return res.status(409).json({ error: 'no_customer' });
  const params = { customer: user.stripe_customer_id, return_url: `${FRONTEND_URL()}/pricing` };
  if (stripeCfg.portalConfigurationId) params.configuration = stripeCfg.portalConfigurationId;
  try {
    const session = await stripeRequest('POST', '/billing_portal/sessions', params);
    res.json({ url: session.url });
  } catch (err) {
    console.error('[billing] portal session failed:', err.message);
    res.status(502).json({ error: 'portal_unavailable' });
  }
}));

// POST /api/billing/switch {plan} — 已有 Stripe 订阅的用户自助换方案（升级/降级/月付↔年付）
router.post('/switch', requireAuth, ipRateLimit({ max: 10, keyFn: req => `u:${req.user.id}` }), asyncRoute(async (req, res) => {
  if (!process.env.STRIPE_SECRET_KEY) return res.status(503).json({ error: 'billing_not_configured' });
  const result = await switchSubscription(req.user.id, req.body?.plan);
  if (result.status !== 200) return res.status(result.status).json(result.body);
  // 立即按 webhook 同一条路径更新档位、key 档位与缓存，不等 Stripe 推送；
  // 失败只记日志——Stripe 的 customer.subscription.updated webhook 随后仍会补上
  try {
    await handleStripeEvent({ type: 'customer.subscription.updated', data: { object: { id: result.subId, client_reference_id: String(req.user.id) } } });
  } catch (err) {
    console.warn('[billing] switch: immediate sync failed, webhook will retry:', err.message);
  }
  res.json(result.body);
}));

// 名下的 Stripe key / Free key（Free 为定价页 Free 档 250 次/日，登记用户可自助领取一把）
const isStripeNamed = k => String(k.name || '').startsWith('Stripe ');
const isFreeNamed = k => k.name === 'Free' && k.tier === 'free';

// GET /api/billing/key — 我的 API key：平时只给前缀；刚签发 30 分钟内附完整 key（付款成功页 / 领取后）
router.get('/key', requireAuth, asyncRoute(async (req, res) => {
  const keys = await listApiKeys(); // 按 id 倒序
  const own = keys.find(k => isStripeKey(k, req.user.id)) || keys.find(k => k.user_id === req.user.id && !k.disabled && isFreeNamed(k));
  const fresh = freshKeys.get(req.user.id);
  const key = own && fresh && Date.now() - fresh.at < FRESH_KEY_MS ? fresh.key : null;
  res.set('Cache-Control', 'no-store');
  res.json({ prefix: own?.key || null, tier: own?.tier || null, key });
}));

// POST /api/billing/free-key — Free 档 API key 自助领取（一人一把；已有则原样返回前缀）
router.post('/free-key', requireAuth, ipRateLimit({ max: 5, keyFn: req => `u:${req.user.id}` }), asyncRoute(async (req, res) => {
  const user = await getUserById(req.user.id);
  if (!user) return res.status(404).json({ error: 'user not found' });
  const paidTier = paidTierOf(user);
  if (paidTier) {
    return res.status(409).json({ error: 'already_subscribed', tier: paidTier });
  }
  const keys = await listApiKeys();
  const existing = keys.find(k => k.user_id === user.id && isFreeNamed(k));
  if (existing && !existing.disabled) {
    const fresh = freshKeys.get(user.id);
    res.set('Cache-Control', 'no-store');
    return res.json({ prefix: existing.key, tier: 'free', key: fresh && Date.now() - fresh.at < FRESH_KEY_MS ? fresh.key : null });
  }
  // 管理员禁用过的 Free key 不自动补发
  if (existing?.disabled) return res.status(403).json({ error: 'key_disabled' });
  const key = 'sk_ss_' + crypto.randomBytes(24).toString('hex');
  await createApiKey(key, 'Free', 'free', user.id);
  invalidateKeyCache();
  rememberKey(user.id, key);
  res.set('Cache-Control', 'no-store');
  res.json({ prefix: `${key.slice(0, 12)}…`, tier: 'free', key });
}));

// 同一用户的 key 重置串行化（132号注释声称已修并发，实际先读列表再禁用仍会留下两把有效新 key）
const resetQueues = new Map();
function withUserLock(userId, fn) {
  const prev = resetQueues.get(userId) || Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => {});
  resetQueues.set(userId, tail);
  tail.then(() => { if (resetQueues.get(userId) === tail) resetQueues.delete(userId); });
  return run;
}

// POST /api/billing/key/reset — 作废旧 key，换一把新的（付费订阅或已领 Free key 可用）
router.post('/key/reset', requireAuth, ipRateLimit({ max: 5, keyFn: req => `u:${req.user.id}` }), asyncRoute(async (req, res) => {
  const result = await withUserLock(req.user.id, async () => {
    const user = await getUserById(req.user.id);
    const paidTier = paidTierOf(user);
    const paid = !!paidTier;
    const keys = await listApiKeys();
    const match = paid ? (k => k.user_id === user.id && isStripeNamed(k)) : (k => k.user_id === user.id && isFreeNamed(k));
    const all = keys.filter(match);
    const old = all.filter(k => !k.disabled);
    if (!paid && !all.length) return { status: 403, body: { error: 'no_active_subscription' } };
    if (!old.length && all.length) return { status: 403, body: { error: 'key_disabled', message: 'API key was disabled by an administrator' } };
    for (const k of old) await setApiKeyDisabled(k.id, true);
    const tier = paid ? paidTier : 'free';
    const name = paid ? `Stripe ${tier}` : 'Free';
    const key = 'sk_ss_' + crypto.randomBytes(24).toString('hex');
    await createApiKey(key, name, tier, user.id);
    invalidateKeyCache();
    rememberKey(user.id, key);
    return { status: 200, key, tier };
  });
  if (result.status !== 200) return res.status(result.status).json(result.body);
  res.set('Cache-Control', 'no-store');
  res.json({ prefix: `${result.key.slice(0, 12)}…`, tier: result.tier, key: result.key });
}));

export default router;
