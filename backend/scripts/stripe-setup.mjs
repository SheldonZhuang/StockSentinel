// 在 StockSentinel 独立 Stripe 账户里建产品/价格/webhook，并写回 config/stripe.config.json。
// 运行（backend 目录）：node scripts/stripe-setup.mjs          只检查
//                      node scripts/stripe-setup.mjs --apply  实际创建（可重复运行，已有的会复用）
//                      node scripts/stripe-setup.mjs --test   在沙盒建同样的价格（不建 webhook、不写配置），供 stripe-e2e 用
// 密钥读 _shared/.env 的 STRIPE_SECRET_KEY_STOCKSENTINEL；webhook 签名密钥写回同一文件，不打印。
// 护栏：账户里出现别的项目的产品或 webhook 即拒绝（2026-12-25 曾误建到 HousingSentinel 账户）。
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const ENV_PATH = path.join(dir, '../../../_shared/.env');
const CFG_PATH = path.join(dir, '../config/stripe.config.json');
const HOOK_URL = 'https://api.stocksentinel.org/api/stripe/webhook';
const EVENTS = ['checkout.session.completed', 'customer.subscription.created',
  'customer.subscription.updated', 'customer.subscription.deleted', 'invoice.paid'];
const PRICES = {
  pro_monthly: [900, 'month'], pro_yearly: [7900, 'year'], builder_monthly: [2900, 'month'],
  enterprise_yearly: [99900, 'year'], rapidapi_monthly: [1999, 'month'],
};
const test = process.argv.includes('--test');
const apply = test || process.argv.includes('--apply');

const envText = fs.readFileSync(ENV_PATH, 'utf8');
const envVal = n => envText.match(new RegExp(`^${n}=(.*)$`, 'm'))?.[1].trim().replace(/^["']|["']$/g, '');
const keyName = test ? 'STRIPE_TEST_SECRET_KEY_STOCKSENTINEL' : 'STRIPE_SECRET_KEY_STOCKSENTINEL';
const key = envVal(keyName);
if (!key) throw new Error(`_shared/.env 缺少 ${keyName}`);
if (!new RegExp(`^(sk|rk)_${test ? 'test' : 'live'}_`).test(key)) throw new Error(`${keyName} 类型不对`);
if (key === envVal('STRIPE_SECRET_KEY')) throw new Error('这是 HousingSentinel 所在账户的密钥，拒绝执行');

async function stripe(method, p, params) {
  const res = await fetch(`https://api.stripe.com/v1${p}`, {
    method, headers: { Authorization: `Bearer ${key}` },
    ...(params ? { body: new URLSearchParams(params) } : {}),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${p}: ${data.error?.code || res.status} ${data.error?.message || ''}`);
  return data;
}

const products = (await stripe('GET', '/products?limit=100')).data;
const hooks = (await stripe('GET', '/webhook_endpoints?limit=100')).data;
const foreign = [...products.filter(p => p.name !== 'StockSentinel').map(p => p.name),
  ...hooks.filter(h => h.url !== HOOK_URL).map(h => h.url)];
if (foreign.length) throw new Error(`账户里有其他项目，拒绝执行：${foreign.join(', ')}`);
console.log(`账户检查通过：产品 ${products.length} 个，webhook ${hooks.length} 个`);
if (!apply) { console.log('仅检查；加 --apply 执行创建'); process.exit(0); }

const product = products.find(p => p.active) || await stripe('POST', '/products', { name: 'StockSentinel' });
const existing = (await stripe('GET', `/prices?product=${product.id}&active=true&limit=100`)).data;
const prices = {};
for (const [name, [amount, interval]] of Object.entries(PRICES)) {
  const found = existing.find(p => p.lookup_key === name && p.unit_amount === amount
    && p.currency === 'usd' && p.recurring?.interval === interval);
  prices[name] = (found || await stripe('POST', '/prices', {
    product: product.id, currency: 'usd', unit_amount: String(amount), 'recurring[interval]': interval,
    lookup_key: name, transfer_lookup_key: 'true', nickname: name,
  })).id;
}
if (test) { console.log(JSON.stringify(prices)); process.exit(0); }
let hook = hooks.find(h => h.url === HOOK_URL);
if (!hook) {
  const params = new URLSearchParams({ url: HOOK_URL });
  EVENTS.forEach(e => params.append('enabled_events[]', e));
  hook = await stripe('POST', '/webhook_endpoints', params);
  // 签名密钥只在创建时返回一次
  const line = `STRIPE_WEBHOOK_SECRET_STOCKSENTINEL=${hook.secret}`;
  const re = /^STRIPE_WEBHOOK_SECRET_STOCKSENTINEL=.*$/m;
  fs.writeFileSync(ENV_PATH, re.test(envText) ? envText.replace(re, () => line) : `${envText.trimEnd()}\n${line}\n`);
}
const cfg = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
// --portal：建/复用/更新客户自助门户配置（取消订阅=期末生效；开放自助换方案 subscription_update：
// 用户可在 4 个 Stripe 方案间自由切换月付/年付或升降档，费用按 Stripe 按比例规则计算；
// 只开放 BILLING_PLANS 里的 4 个价格——rapidapi_monthly 不在站内方案映射里，不能放进门户，
// 否则切换后 webhook 会按 unknown_price 忽略）。需要受限密钥带 customer_portal_write 权限。
if (process.argv.includes('--portal')) {
  const cfgs = (await stripe('GET', '/billing_portal/configurations?limit=100')).data;
  const found = cfgs.find(c => c.active && c.metadata?.app === 'stock-sentinel');
  const portalPrices = ['pro_monthly', 'pro_yearly', 'builder_monthly', 'enterprise_yearly']
    .map(n => prices[n] || cfg.prices?.[n]).filter(Boolean);
  const params = new URLSearchParams({
    'business_profile[headline]': 'Stock Sentinel',
    default_return_url: 'https://stocksentinel.org/pricing',
    'features[invoice_history][enabled]': 'true',
    'features[payment_method_update][enabled]': 'true',
    'features[subscription_cancel][enabled]': 'true',
    'features[subscription_cancel][mode]': 'at_period_end',
    'features[subscription_update][enabled]': 'true',
    'features[subscription_update][default_allowed_updates][]': 'price',
    'features[subscription_update][proration_behavior]': 'create_prorations',
    'features[subscription_update][products][0][product]': product.id,
    'metadata[app]': 'stock-sentinel',
  });
  portalPrices.forEach((id, i) => params.append(`features[subscription_update][products][0][prices][${i}]`, id));
  const portal = found
    ? await stripe('POST', `/billing_portal/configurations/${found.id}`, params)
    : await stripe('POST', '/billing_portal/configurations', params);
  cfg.portalConfigurationId = portal.id;
  console.log('客户门户配置：', portal.id, '可切换价格数：', portalPrices.length);
}
fs.writeFileSync(CFG_PATH, `${JSON.stringify({ ...cfg, productId: product.id, webhookId: hook.id, prices }, null, 2)}\n`);
console.log('完成：', product.id, hook.id, prices);
