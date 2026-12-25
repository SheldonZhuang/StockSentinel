// Stripe 沙盒端到端测试：付款 → 开通 → 发 key → 取消 → 到期降级。
// 运行（backend 目录）：node scripts/stripe-e2e.mjs [方案名]，然后在浏览器打开打印的链接，用测试卡 4242 4242 4242 4242 付款。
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
const planName = process.argv[2] || 'pro_monthly';
const envText = fs.readFileSync(path.join(dir, '../../../_shared/.env'), 'utf8');
const key = envText.match(/^STRIPE_TEST_SECRET_KEY_STOCKSENTINEL=(.*)$/m)?.[1].trim();
assert(/^(sk|rk)_test_/.test(key || ''), '需要沙盒密钥');
const prices = JSON.parse(execFileSync(process.execPath, [path.join(dir, 'stripe-setup.mjs'), '--test'], { encoding: 'utf8' }).trim().split('\n').pop());

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-stripe-e2e-'));
const secret = `whsec_${crypto.randomBytes(16).toString('hex')}`;
Object.assign(process.env, {
  DB_PATH: path.join(tmp, 'test.db'), JWT_SECRET: crypto.randomBytes(32).toString('hex'),
  STRIPE_SECRET_KEY: key, STRIPE_WEBHOOK_SECRET: secret, RESEND_API_KEY: 'intercepted', INSTANCE_ROLE: 'primary',
});
const mails = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  if (/^http:\/\/127\.0\.0\.1|^https:\/\/api\.stripe\.com\//.test(String(url))) return realFetch(url, opts);
  if (String(url).includes('api.resend.com')) mails.push(String(opts?.body));
  else throw new Error(`e2e 拦截外部请求 ${url}`);
  return new Response('{"id":"intercepted"}', { status: 200, headers: { 'Content-Type': 'application/json' } });
};

const storage = await import('../utils/storage.js');
const billing = await import('../api/billing.js');
const { default: publicRouter } = await import('../api/public.js');
for (const [name, p] of Object.entries(billing.BILLING_PLANS)) p.priceId = prices[name];
const { tier } = billing.BILLING_PLANS[planName];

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

const email = `e2e-${Date.now()}@example.com`;
await storage.createUser(email, 'x');
const user = await storage.getUserByEmail(email);
const token = jwt.sign({ id: user.id, email }, process.env.JWT_SECRET);
const since = Math.floor(Date.now() / 1000) - 5;
const res = await realFetch(`${base}/api/billing/checkout`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ plan: planName }),
});
const session = await res.json();
assert.equal(res.status, 200, JSON.stringify(session));
assert.equal(await storage.getUserEffectiveTier(user.id), 'free');
console.log(`CHECKOUT_URL ${session.url}`);

const seen = new Set();
const deliver = async ev => {
  const raw = JSON.stringify(ev);
  const t = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  const r = await realFetch(`${base}/api/stripe/webhook`, { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${sig}` }, body: raw });
  assert.equal(r.status, 200, `${ev.type} → ${r.status}`);
};
const pump = async (wantedType, minutes) => {
  for (const end = Date.now() + minutes * 60000; Date.now() < end;) {
    const { data } = await stripe('GET', `/events?limit=100&created[gte]=${since}`);
    for (const ev of data.reverse()) if (!seen.has(ev.id)) { seen.add(ev.id); await deliver(ev); }
    if (data.some(e => e.type === wantedType)) return;
    await new Promise(r => setTimeout(r, 3000));
  }
  throw new Error(`等待 ${wantedType} 超时`);
};

let code = 0;
try {
  await pump('checkout.session.completed', 10);
  await new Promise(r => setTimeout(r, 5000));
  await pump('invoice.paid', 1);
  const paid = await stripe('GET', `/checkout/sessions/${session.id}`);
  assert.equal(paid.payment_status, 'paid');
  ok(`付款成功 ${paid.amount_total / 100} ${paid.currency}`);
  assert.equal(await storage.getUserEffectiveTier(user.id), tier);
  ok(`账户开通为 ${tier}`);
  const keys = mails.join('\n').match(/sk_ss_[0-9a-f]{48}/g) || [];
  assert.equal(new Set(keys).size, 1, `应只签发 1 个 key，实际 ${new Set(keys).size}`);
  assert.equal((await storage.listApiKeys()).filter(k => k.user_id === user.id).length, 1);
  const authed = { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } };
  const shown = await (await realFetch(`${base}/api/billing/key`, authed)).json();
  assert.equal(shown.key, keys[0]);
  const again = await realFetch(`${base}/api/billing/checkout`, { ...authed, method: 'POST', body: JSON.stringify({ plan: planName }) });
  assert.equal(again.status, 409);
  ok('网站显示的 key 与邮件一致；重复订阅被拦下');
  const paidLimit = await limitFor(keys[0]);
  assert(Number(paidLimit) > 250);
  ok(`只签发 1 个 key 并写入邮件，每日额度 ${paidLimit}`);

  await stripe('DELETE', `/subscriptions/${paid.subscription}`);
  await pump('customer.subscription.deleted', 1);
  assert.equal(await storage.getUserEffectiveTier(user.id), tier);
  ok('取消后，已付周期内仍可用');

  await storage.updateUserAdmin(user.id, { subscriptionExpiresAt: '2020-01-01 00:00:00' }); // 模拟时间走过周期末
  (await import('../api/public.js')).invalidateKeyCache();
  assert.equal(await storage.getUserEffectiveTier(user.id), 'free');
  assert.equal(await limitFor(keys[0]), '250');
  ok('到期后自动降为 free，每日额度 250');
  console.log('E2E PASS');
} catch (err) { code = 1; console.error('E2E FAIL', err); }
server.close();
fs.rmSync(tmp, { recursive: true, force: true });
setTimeout(() => process.exit(code), 500); // 等连接关闭；Windows 上立即退出会触发 libuv 断言
