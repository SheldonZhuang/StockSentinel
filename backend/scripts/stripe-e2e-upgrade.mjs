// Stripe 沙盒端到端测试（升级路径，2026-12-26）：Pro 付款 → 升级 Builder 付款 → 旧 Pro 订阅自动「期末取消」。
// 运行（backend 目录）：node scripts/stripe-e2e-upgrade.mjs
// 打印两个 CHECKOUT_URL，分别在浏览器用测试卡 4242 4242 4242 4242 付款。
// 只用沙盒密钥、临时数据库；邮件全部拦截，不会发出。沙盒事件从 Stripe 拉取后用本地密钥签名投递给 webhook。
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import assert from 'assert';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import express from 'express';
import jwt from 'jsonwebtoken';

const dir = path.dirname(fileURLToPath(import.meta.url));
const envText = fs.readFileSync(path.join(dir, '../../../_shared/.env'), 'utf8');
const key = envText.match(/^STRIPE_TEST_SECRET_KEY_STOCKSENTINEL=(.*)$/m)?.[1].trim();
assert(/^(sk|rk)_test_/.test(key || ''), '需要沙盒密钥');
const prices = JSON.parse(execFileSync(process.execPath, [path.join(dir, 'stripe-setup.mjs'), '--test'], { encoding: 'utf8' }).trim().split('\n').pop());

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-stripe-e2e-up-'));
const secret = `whsec_${crypto.randomBytes(16).toString('hex')}`;
Object.assign(process.env, {
  DB_PATH: path.join(tmp, 'test.db'), JWT_SECRET: crypto.randomBytes(32).toString('hex'),
  STRIPE_SECRET_KEY: key, STRIPE_WEBHOOK_SECRET: secret, RESEND_API_KEY: 'intercepted', INSTANCE_ROLE: 'primary',
});
const mails = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  if (/^http:\/\/127\.0\.0\.1|^https:\/\/api\.stripe\.com\//.test(String(url))) return realFetch(url, opts);
  if (String(url).includes('api.resend.com')) { mails.push(String(opts?.body)); return new Response('{"id":"intercepted"}', { status: 200, headers: { 'Content-Type': 'application/json' } }); }
  throw new Error(`e2e 拦截外部请求 ${url}`);
};

const storage = await import('../utils/storage.js');
const billing = await import('../api/billing.js');
const { default: publicRouter } = await import('../api/public.js');
for (const [name, p] of Object.entries(billing.BILLING_PLANS)) p.priceId = prices[name];

const app = express();
app.post('/api/stripe/webhook', express.raw({ type: '*/*' }), billing.stripeWebhookHandler);
app.use(express.json());
app.use('/api/billing', billing.default);
app.use('/v1', publicRouter);
const server = app.listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;

const stripe = async (method, p, body) => {
  const r = await realFetch(`https://api.stripe.com/v1${p}`, { method, headers: { Authorization: `Bearer ${key}` }, body: body && new URLSearchParams(body) });
  const d = await r.json();
  if (!r.ok) throw new Error(`${method} ${p}: ${d.error?.message}`);
  return d;
};
const limitFor = async k => (await realFetch(`${base}/v1/signal`, { headers: { 'X-API-Key': k } })).headers.get('x-ratelimit-limit');
const ok = msg => console.log(`✔ ${msg}`);

const email = `e2e-up-${Date.now()}@example.com`;
await storage.createUser(email, 'x');
const user = await storage.getUserByEmail(email);
const token = jwt.sign({ id: user.id, email }, process.env.JWT_SECRET);
const since = Math.floor(Date.now() / 1000) - 5;
const authed = { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } };
const checkout = async plan => {
  const r = await realFetch(`${base}/api/billing/checkout`, { ...authed, method: 'POST', body: JSON.stringify({ plan }) });
  const d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  return d;
};
const seen = new Set();
const deliver = async ev => {
  const raw = JSON.stringify(ev);
  const t = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  const r = await realFetch(`${base}/api/stripe/webhook`, { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${sig}` }, body: raw });
  assert.equal(r.status, 200, `${ev.type} → ${r.status}`);
};
const pumpUntil = async (pred, minutes) => {
  for (const end = Date.now() + minutes * 60000; Date.now() < end;) {
    const { data } = await stripe('GET', `/events?limit=100&created[gte]=${since}`);
    for (const ev of data.reverse()) if (!seen.has(ev.id)) { seen.add(ev.id); await deliver(ev); }
    if (data.some(pred)) return;
    await new Promise(r => setTimeout(r, 3000));
  }
  throw new Error('等待事件超时');
};

let code = 0;
try {
  const first = await checkout('pro_monthly');
  console.log(`CHECKOUT_URL ${first.url}`);
  await pumpUntil(e => e.type === 'checkout.session.completed' && e.data.object.id === first.id, 10);
  await new Promise(r => setTimeout(r, 5000));
  await pumpUntil(e => e.type === 'invoice.paid' && String(e.data.object.parent?.subscription_details?.subscription || '').startsWith('sub_'), 1);
  const paid1 = await stripe('GET', `/checkout/sessions/${first.id}`);
  assert.equal(paid1.payment_status, 'paid');
  assert.equal(await storage.getUserEffectiveTier(user.id), 'pro');
  const proSubId = paid1.subscription;
  ok(`Pro 开通（订阅 ${proSubId}）`);

  const second = await checkout('builder_monthly');
  console.log(`CHECKOUT_URL ${second.url}`);
  await pumpUntil(e => e.type === 'checkout.session.completed' && e.data.object.id === second.id, 10);
  await new Promise(r => setTimeout(r, 5000));
  const paid2 = await stripe('GET', `/checkout/sessions/${second.id}`);
  assert.equal(paid2.payment_status, 'paid');
  await pumpUntil(e => e.type === 'invoice.paid' && String(e.data.object.parent?.subscription_details?.subscription || '') === paid2.subscription, 1);
  await new Promise(r => setTimeout(r, 3000));

  assert.equal(await storage.getUserEffectiveTier(user.id), 'builder');
  ok('升级为 builder');
  const oldSub = await stripe('GET', `/subscriptions/${proSubId}`);
  assert.equal(oldSub.status, 'active');
  assert.equal(oldSub.cancel_at_period_end, true, '旧 Pro 订阅应设为期末取消');
  ok('旧 Pro 订阅已设为期末取消（不再续费）');
  const newSub = await stripe('GET', `/subscriptions/${paid2.subscription}`);
  assert.equal(newSub.status, 'active');
  assert.equal(newSub.cancel_at_period_end, false, '新订阅不应被取消');
  ok('新 Builder 订阅保持正常');
  const keys = mails.join('\n').match(/sk_ss_[0-9a-f]{48}/g) || [];
  assert.equal(new Set(keys).size, 1, `应只有 1 把 key，实际 ${new Set(keys).size}`);
  assert.equal(await limitFor(keys[0]), '50000');
  ok('沿用同一把 key，额度升为 50,000/日');
  const u = await storage.getUserById(user.id);
  assert.equal(u.stripe_customer_id, newSub.customer);
  assert.equal(u.stripe_subscription_id, paid2.subscription);
  ok('记录客户与当前订阅 id');

  await stripe('DELETE', `/subscriptions/${paid2.subscription}`);
  await stripe('DELETE', `/subscriptions/${proSubId}`);
  console.log('E2E UPGRADE PASS');
} catch (err) { code = 1; console.error('E2E UPGRADE FAIL', err); }
server.close();
fs.rmSync(tmp, { recursive: true, force: true });
setTimeout(() => process.exit(code), 500);
