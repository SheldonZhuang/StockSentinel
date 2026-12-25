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
import { asyncRoute } from '../utils/async-route.js';
import { requireAuth } from './auth.js';
import {
  getUserById, getUserByEmail, updateUserAdmin, createApiKey, listApiKeys,
} from '../utils/storage.js';
import { sendApiKeyEmail, sendAdminNotice } from '../utils/mailer.js';

const router = express.Router();
const STRIPE_API = 'https://api.stripe.com/v1';
const FRONTEND_URL = () => (process.env.FRONTEND_URL || 'https://stock-sentinel-eight.vercel.app');

// 方案 → Stripe Price（价格 2026-12-25 在 StockSentinel 产品 prod_VsGxgQTKbQqTTo 下创建）
export const BILLING_PLANS = {
  pro_monthly: { priceId: 'price_1UqWQDLXl1topsbNEo03Dk0L', tier: 'pro', label: 'Pro 月付 $9/月' },
  pro_yearly: { priceId: 'price_1UqWQELXl1topsbNGYsq5Nns', tier: 'pro', label: 'Pro 年付 $79/年' },
  builder_monthly: { priceId: 'price_1UqWQELXl1topsbNbpLs4GDL', tier: 'builder', label: 'Builder 月付 $29/月' },
  enterprise_yearly: { priceId: 'price_1UqWQELXl1topsbNYTHrEKCz', tier: 'enterprise', label: 'Enterprise 年付 $999/年' },
};

export function planForPrice(priceId) {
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

async function ensureTierKey(userId, tier, deps) {
  const { listApiKeys: listKeys = listApiKeys, createApiKey: createKey = createApiKey,
    getUserById: getUser = getUserById, sendApiKeyEmail: emailKey = sendApiKeyEmail,
    sendAdminNotice: notifyAdmin = sendAdminNotice } = deps;
  const keys = await listKeys();
  if (keys.some(k => k.user_id === userId && k.tier === tier && !k.disabled)) return null;
  const key = 'sk_ss_' + crypto.randomBytes(24).toString('hex');
  await createKey(key, `Stripe ${tier}`, tier, userId);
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

/**
 * 处理 Stripe 事件（导出供单测；deps 可注入假实现）。
 * 幂等：Stripe 至少一次投递，同一事件重复到达只会重写相同的订阅状态。
 */
export async function handleStripeEvent(event, deps = {}) {
  const { stripe = stripeRequest } = deps;
  const updateUser = deps.updateUserAdmin || updateUserAdmin;
  const ensureKey = (uid, tier) => ensureTierKey(uid, tier, deps);
  const type = event?.type;
  const obj = event?.data?.object || {};

  if (type === 'checkout.session.completed') {
    if (obj.mode !== 'subscription') return { handled: false, reason: 'not_subscription' };
    const userEmail = obj.customer_email || obj.customer_details?.email || null;
    const userId = await resolveUserId(obj.client_reference_id || obj.metadata?.user_id, userEmail, deps);
    if (!userId) return { handled: false, reason: 'user_not_found' };
    let sub = null;
    if (obj.subscription) {
      try { sub = await stripe('GET', `/subscriptions/${obj.subscription}`); }
      catch (err) { console.warn('[stripe] subscription retrieve failed:', err.message); }
    }
    const planKey = obj.metadata?.plan || (sub ? planForPrice(sub.items?.data?.[0]?.price?.id) : null);
    const tier = (planKey && BILLING_PLANS[planKey]?.tier) || 'pro';
    const periodEnd = periodEndOf(sub);
    if (periodEnd) {
      await updateUser(userId, { subscribed: true, subscriptionExpiresAt: unixToSql(periodEnd), subscriptionTier: tier });
    }
    const issued = await ensureKey(userId, tier);
    return { handled: true, action: 'activated', tier, keyIssued: !!issued, periodEnd: periodEnd || null };
  }

  if (['customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted'].includes(type)) {
    const sub = obj;
    const userId = await resolveUserId(sub.metadata?.user_id, sub.customer_email, deps);
    if (!userId) return { handled: false, reason: 'user_not_found' };
    const planKey = sub.metadata?.plan || planForPrice(sub.items?.data?.[0]?.price?.id);
    const tier = (planKey && BILLING_PLANS[planKey]?.tier) || 'pro';
    const periodEnd = periodEndOf(sub);
    const periodEndMs = periodEnd ? Number(periodEnd) * 1000 : 0;
    const status = sub.status;
    // canceled 但仍在已付周期内：保留到周期末；到期后 isSubscriptionActive 自动判失效降 free
    const active = ['active', 'trialing', 'past_due'].includes(status)
      || (status === 'canceled' && periodEndMs > Date.now());
    await updateUser(userId, {
      subscribed: active,
      ...(periodEnd ? { subscriptionExpiresAt: unixToSql(periodEnd) } : {}),
      subscriptionTier: tier,
    });
    let issued = null;
    if (active && type !== 'customer.subscription.deleted') issued = await ensureKey(userId, tier);
    return { handled: true, action: active ? 'sync_active' : 'sync_inactive', tier, status, keyIssued: !!issued };
  }

  if (type === 'invoice.paid') {
    // 续费：以订阅当前状态为准（Stripe 各版本的订阅字段位置不同，统一回查订阅对象）
    const invoice = obj;
    const subId = invoice.subscription || invoice.parent?.subscription_details?.subscription
      || invoice.lines?.data?.[0]?.parent?.subscription_item_details?.subscription;
    if (!subId) return { handled: false, reason: 'no_subscription' };
    let sub;
    try { sub = await stripe('GET', `/subscriptions/${subId}`); }
    catch (err) { console.warn('[stripe] invoice.paid retrieve failed:', err.message); return { handled: false, reason: 'retrieve_failed' }; }
    const userId = await resolveUserId(sub.metadata?.user_id, sub.customer_email || invoice.customer_email, deps);
    if (!userId) return { handled: false, reason: 'user_not_found' };
    const planKey = sub.metadata?.plan || planForPrice(sub.items?.data?.[0]?.price?.id);
    const tier = (planKey && BILLING_PLANS[planKey]?.tier) || 'pro';
    const periodEnd = periodEndOf(sub) || invoice.lines?.data?.[0]?.period?.end || null;
    await updateUser(userId, {
      subscribed: true,
      ...(periodEnd ? { subscriptionExpiresAt: unixToSql(periodEnd) } : {}),
      subscriptionTier: tier,
    });
    const issued = await ensureKey(userId, tier);
    return { handled: true, action: 'renewed', tier, keyIssued: !!issued, periodEnd: periodEnd || null };
  }

  return { handled: false, reason: 'ignored_event' };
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
router.post('/checkout', requireAuth, asyncRoute(async (req, res) => {
  const planKey = req.body?.plan;
  const plan = BILLING_PLANS[planKey];
  if (!plan) return res.status(400).json({ error: 'unknown_plan', plans: Object.keys(BILLING_PLANS) });
  const user = await getUserById(req.user.id);
  if (!user) return res.status(404).json({ error: 'user not found' });
  const front = FRONTEND_URL();
  const params = {
    mode: 'subscription',
    'line_items[0][price]': plan.priceId,
    'line_items[0][quantity]': '1',
    customer_email: user.email,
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

export default router;
