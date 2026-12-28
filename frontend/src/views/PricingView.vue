<template>
  <div class="pricing-view">
    <div class="panel">
      <h2 class="page-title">{{ $t('pricing.title') }}</h2>
      <p class="page-sub">{{ $t('pricing.subtitle') }}</p>

      <div v-if="banner" :class="['banner', banner]">{{ $t(`pricing.${banner}`) }}</div>
      <div v-if="auth.user.value?.subscription?.active" class="banner active">
        {{ $t('pricing.current', {
          tier: tierLabel(auth.user.value.subscription.tier || 'pro'),
          date: fmtDate(auth.user.value.subscription.expiresAt),
        }) }}
      </div>

      <div v-if="keyPending" class="banner">{{ $t('pricing.keyPending') }}</div>
      <div v-else-if="apiKey?.prefix || canReset" class="key-panel">
        <div class="key-title">{{ $t('pricing.keyTitle') }}</div>
        <div class="key-row">
          <code class="key-value">{{ apiKey?.key || apiKey?.prefix || '—' }}</code>
          <button v-if="apiKey?.key" class="key-btn" @click="copyKey">{{ $t(copied ? 'pricing.keyCopied' : 'pricing.keyCopy') }}</button>
          <button v-if="canReset" class="key-btn" :disabled="resetting" @click="resetKey">{{ $t('pricing.keyReset') }}</button>
          <button v-if="canManage" class="key-btn" :disabled="openingPortal" @click="openPortal">{{ $t('pricing.manageSub') }}</button>
        </div>
        <p class="key-hint">{{ $t(keyError ? 'pricing.keyError' : apiKey?.key ? 'pricing.keySave' : 'pricing.keyHidden') }}</p>
        <p v-if="canManage" class="key-hint">{{ $t('pricing.switchHint') }}</p>
      </div>

      <div class="plan-grid">
        <div v-for="p in plans" :key="p.key" :class="['plan-card', { featured: p.featured }]">
          <div class="plan-name">{{ $t(p.nameKey) }}</div>
          <div class="plan-price">{{ p.priceKeys.map(k => $t(k)).join(' / ') }}</div>
          <ul class="plan-features">
            <li v-for="(f, i) in featuresOf(p.featuresKey)" :key="i">{{ f }}</li>
          </ul>
          <template v-if="p.actions">
            <button
              v-for="a in p.actions" :key="a.plan" class="plan-btn"
              :disabled="busy === a.plan"
              @click="canManage ? switchPlan(a.plan) : checkout(a.plan)"
            >
              {{ chooseLabel(a) }}
            </button>
          </template>
          <button
            v-else-if="p.key === 'free' && auth.user.value && !apiKey?.tier"
            class="plan-btn" :disabled="freeBusy" @click="claimFreeKey"
          >
            {{ $t('pricing.getFreeKey') }}
          </button>
          <div v-else-if="p.rapid" class="plan-rapid">
            <a class="plan-btn plan-link" :href="RAPIDAPI_URL" target="_blank" rel="noopener">{{ $t('pricing.rapidGo') }}</a>
            <div class="plan-note">{{ $t('pricing.rapidNote') }}</div>
          </div>
        </div>
      </div>

      <p class="foot-note">{{ $t('pricing.note') }}</p>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { api } from '../api/client.js';
import { useAuthStore } from '../stores/auth.js';

const { t, locale } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const busy = ref('');
const banner = ref('');

const apiKey = ref(null); // { prefix, tier, key }；key 只在刚签发 30 分钟内有值
const keyPending = ref(false);
const keyError = ref(false);
const copied = ref(false);
const resetting = ref(false);
const openingPortal = ref(false);
const freeBusy = ref(false);
const RAPIDAPI_URL = 'https://rapidapi.com/SheldonZhuang/api/stock-sentinel';
let alive = true;
const canReset = computed(() => {
  const s = auth.user.value?.subscription;
  return !!((s?.active && s.tier && s.tier !== 'free') || apiKey.value?.tier === 'free');
});
// 只有当前有效订阅由 Stripe 管理（stripeManaged）的用户才能换方案/进门户；
// 管理员手工授权、Free key 用户没有有效 Stripe 订阅，按钮走结算页
const canManage = computed(() => {
  const s = auth.user.value?.subscription;
  return !!(s?.active && s.tier && s.tier !== 'free' && auth.user.value?.stripeManaged && !apiKey.value?.tier?.startsWith?.('rapid'));
});

async function loadKey() {
  try { apiKey.value = await api.getMyApiKey(); } catch { /* 未登录或网络故障：不显示面板 */ }
}
async function copyKey() {
  try {
    await navigator.clipboard.writeText(apiKey.value.key);
    copied.value = true;
    setTimeout(() => { copied.value = false; }, 2000);
  } catch { /* 浏览器不允许时用户可手动选中复制 */ }
}
async function resetKey() {
  if (!window.confirm(t('pricing.keyResetConfirm'))) return;
  resetting.value = true;
  keyError.value = false;
  try { apiKey.value = await api.resetMyApiKey(); }
  catch (e) { keyError.value = e.status === 403 && e.code === 'key_disabled' ? 'keyDisabled' : true; }
  finally { resetting.value = false; }
}
// 客户自助门户：取消订阅（期末生效）、看发票、改付款方式
async function openPortal() {
  openingPortal.value = true;
  banner.value = '';
  try {
    const res = await api.billingPortal();
    window.location.href = res.url;
  } catch (e) {
    console.error(e);
    banner.value = 'portalError';
  } finally {
    openingPortal.value = false;
  }
}
// 换方案：直接改 Stripe 订阅价格（升级/降级/月付↔年付，按比例计入下期账单）。
// 不用门户的 subscription_update：同一产品同一计费周期只能暴露一个价格，门户会 400（后端 billing.js 注释详述）
async function switchPlan(plan) {
  const a = plans.flatMap(p => p.actions || []).find(x => x.plan === plan);
  const label = a ? `${t(a.nameKey)} ${t(a.priceKey)}` : plan;
  if (!window.confirm(t('pricing.switchConfirm', { plan: label }))) return;
  busy.value = plan;
  banner.value = '';
  try {
    const res = await api.billingSwitch(plan);
    banner.value = res?.resumed
      ? (res.changed === false ? 'renewResumed' : 'switchedResumed')
      : 'switched';
    try { auth.user.value = await api.getMe(); } catch { /* 档位/到期时间随后由 webhook 落库，刷新即见 */ }
    await loadKey();
  } catch (e) {
    console.error(e);
    if (e.status === 409 && e.code === 'already_on_plan') banner.value = 'already';
    else if (e.code === 'payment_failed') banner.value = 'paymentFailed';
    else if (e.code === 'subscription_past_due') banner.value = 'pastDue';
    else banner.value = 'switchError';
  } finally {
    busy.value = '';
  }
}
// 当前方案显示：tier 代码 → 本地化档位名；ISO 时间 → 本地日期
function tierLabel(tier) {
  const map = { free: 'pricing.freeName', pro: 'pricing.proName', builder: 'pricing.builderName', enterprise: 'pricing.entName', rapidapi: 'pricing.rapidName' };
  return map[tier] ? t(map[tier]) : (tier || '—');
}
function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  try { return new Intl.DateTimeFormat(locale.value || undefined, { dateStyle: 'medium' }).format(d); } catch { return d.toISOString().slice(0, 10); }
}

// 付款后等 Stripe 通知到达（通常几秒），最多等 40 秒。
// 旧实现进入付款成功页后才读 me 当基线：webhook 先于跳转落地时基线已是新档 → 永远等不到变化误报超时；
// "过期后重订"旧 Stripe key 前缀已存在 → 立即误判成功。现改为在点付款按钮时把付款前订阅快照
// 存入 sessionStorage，成功页与它比较（档位/到期时间/激活态任一变化即生效）
const PENDING_KEY = 'ss_checkout_before';
function readPending() {
  try { return JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null'); } catch { return null; }
}
function clearPending() { try { sessionStorage.removeItem(PENDING_KEY); } catch { /* ignore */ } }

async function waitForActivation() {
  keyPending.value = true;
  let activated = false;
  try {
    const before = readPending();
    let startTier = before?.tier ?? null;
    let startExpires = before?.expiresAt ?? null;
    let startActive = before?.active ?? null;
    let startPrefix = null;
    if (!before) {
      try {
        const me0 = await api.getMe();
        auth.user.value = me0;
        startActive = !!me0?.subscription?.active;
        startTier = startActive ? me0.subscription.tier : null;
        startExpires = startActive ? me0.subscription.expiresAt : null;
      } catch { /* ignore */ }
      // 没有付款前快照时，以轮询前已有的 key 前缀为基线：老订阅过期后重订，
      // 旧 key 前缀本来就在，不能凭"有前缀"直接判成功（128号）
      await loadKey();
      startPrefix = apiKey.value?.prefix || null;
    }
    for (let i = 0; i < 20 && alive; i++) {
      await loadKey();
      let cur = { active: startActive, tier: startTier, expiresAt: startExpires };
      try {
        if (before) { auth.user.value = await api.getMe(); cur = auth.user.value?.subscription || {}; }
      } catch { /* 单次 getMe 失败保留上一轮基线，不打断轮询（128号：cur 为空时 cur.active 会 TypeError） */ }
      if (before) {
        const nowActive = !!cur.active;
        const tierChanged = (cur.tier || null) !== (startTier || null);
        const expiresChanged = !!cur.expiresAt && cur.expiresAt !== (startExpires || null);
        if (nowActive && (tierChanged || expiresChanged)) { activated = true; break; }
      } else {
        const prefixNow = apiKey.value?.prefix || null;
        const keyAppeared = !!prefixNow && prefixNow !== startPrefix;
        const subChanged = !!startActive && (cur.tier !== startTier || (!!cur.expiresAt && cur.expiresAt !== startExpires));
        if (keyAppeared || subChanged) { activated = true; break; }
      }
      await new Promise(r => setTimeout(r, 2000));
      if (!alive) return;
    }
  } finally {
    clearPending();
    keyPending.value = false;
  }
  try { auth.user.value = await api.getMe(); } catch { /* ignore */ }
  if (!activated && alive) banner.value = 'keySlow';
}
async function claimFreeKey() {
  freeBusy.value = true;
  banner.value = '';
  try {
    apiKey.value = await api.claimFreeKey();
  } catch (e) {
    console.error(e);
    if (e.status === 409) banner.value = 'already';
    else if (e.status === 403 && e.code === 'key_disabled') banner.value = 'keyDisabled';
    else if (e.status === 429) banner.value = 'rateLimited';
    else banner.value = 'error';
  } finally {
    freeBusy.value = false;
  }
}
onUnmounted(() => { alive = false; });

const plans = [
  { key: 'free', nameKey: 'pricing.freeName', priceKeys: ['pricing.freePrice'], featuresKey: 'pricing.freeFeatures' },
  {
    key: 'pro', nameKey: 'pricing.proName', priceKeys: ['pricing.proMonthly', 'pricing.proYearly'], featuresKey: 'pricing.proFeatures', featured: true,
    actions: [
      { plan: 'pro_monthly', nameKey: 'pricing.proName', priceKey: 'pricing.proMonthly' },
      { plan: 'pro_yearly', nameKey: 'pricing.proName', priceKey: 'pricing.proYearly' },
    ],
  },
  {
    key: 'builder', nameKey: 'pricing.builderName', priceKeys: ['pricing.builderPrice'], featuresKey: 'pricing.builderFeatures',
    actions: [{ plan: 'builder_monthly', nameKey: 'pricing.builderName', priceKey: 'pricing.builderPrice' }],
  },
  {
    key: 'enterprise', nameKey: 'pricing.entName', priceKeys: ['pricing.entPrice'], featuresKey: 'pricing.entFeatures',
    actions: [{ plan: 'enterprise_yearly', nameKey: 'pricing.entName', priceKey: 'pricing.entPrice' }],
  },
  {
    key: 'rapidapi', nameKey: 'pricing.rapidName', priceKeys: ['pricing.rapidPrice'], featuresKey: 'pricing.rapidFeatures', rapid: true,
  },
];

// 每个按钮都写明买的是哪一档、什么周期（Pro 有月付/年付两个按钮，未登录时不能显示成两个一样的按钮）。
// 已有 Stripe 订阅的用户：点任何方案直接换订阅方案（升级/降级/换周期，按比例计入下期账单）
function chooseLabel(a) {
  const plan = `${t(a.nameKey)} ${t(a.priceKey)}`;
  return t(canManage.value ? 'pricing.switchPlan' : 'pricing.choose', { plan });
}

// 文案用换行分隔：vue-i18n 会把 | 当成单复数分隔符，只返回其中一段
function featuresOf(key) {
  return t(key).split('\n').map(s => s.trim()).filter(Boolean);
}

async function checkout(plan) {
  if (!auth.user.value) {
    router.push({ path: '/login', query: { redirect: '/pricing' } });
    return;
  }
  busy.value = plan;
  banner.value = '';
  // 付款前订阅快照：成功页据此判断 Stripe 通知是否已生效
  const s = auth.user.value.subscription;
  try {
    sessionStorage.setItem(PENDING_KEY, JSON.stringify({
      plan, active: !!s?.active, tier: s?.active ? (s.tier || null) : null,
      expiresAt: s?.active ? (s.expiresAt || null) : null,
    }));
  } catch { /* 隐私模式下不可用时回退到成功页现读 */ }
  try {
    const res = await api.billingCheckout(plan);
    const u = new URL(res.url);
    if (u.protocol !== 'https:' || !/(^|\.)stripe\.com$/.test(u.hostname)) throw new Error('unexpected checkout host');
    window.location.href = res.url;
  } catch (e) {
    clearPending();
    console.error(e);
    banner.value = e.status === 409 ? 'already' : 'error';
  } finally {
    busy.value = '';
  }
}

onMounted(async () => {
  const q = route.query.checkout;
  if (q === 'success' || q === 'cancel') {
    banner.value = q;
    if (q === 'success') { await waitForActivation(); return; }
    clearPending();
  }
  if (localStorage.getItem('token')) await loadKey();
});
</script>

<style scoped>
.pricing-view { max-width: 1100px; margin: 0 auto; }
.panel {
  background: linear-gradient(180deg, var(--panel-a), var(--panel-b));
  border: 1px solid var(--border-2);
  border-radius: 14px;
  padding: 24px;
}
.page-title { margin: 0 0 6px; font-size: var(--fs-xl); color: var(--text-1); }
.page-sub { margin: 0 0 18px; font-size: var(--fs-sm); color: var(--text-3); line-height: 1.6; }
.banner {
  margin: 0 0 14px; padding: 10px 14px; border-radius: 10px;
  font-size: var(--fs-sm); border: 1px solid var(--border-2); color: var(--text-2);
  background: var(--bg-card);
}
.banner.success { border-color: var(--green); color: var(--green); }
.banner.error { border-color: var(--red); color: var(--red); }
.banner.active { border-color: var(--green); }
.banner.already { border-color: var(--red); }
.key-panel { margin: 0 0 16px; padding: 14px; border: 1px solid var(--green); border-radius: 10px; background: var(--bg-card); }
.key-title { font-size: var(--fs-sm); font-weight: 700; color: var(--text-1); margin-bottom: 8px; }
.key-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.key-value { flex: 1 1 240px; min-width: 0; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--border-2); font-size: var(--fs-sm); color: var(--text-1); overflow-wrap: anywhere; user-select: all; }
.key-btn { padding: 8px 12px; border-radius: 8px; border: 1px solid var(--border-2); background: transparent; color: var(--text-1); font-size: var(--fs-sm); cursor: pointer; }
.key-btn:disabled { opacity: 0.6; cursor: default; }
.key-hint { margin: 8px 0 0; font-size: var(--fs-xs); color: var(--text-3); }
.plan-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 14px; }
.plan-card {
  display: flex; flex-direction: column; gap: 10px;
  background: var(--bg-card); border: 1px solid var(--border-2);
  border-radius: 12px; padding: 18px;
}
.plan-card.featured { border-color: var(--green); }
.plan-name { font-size: var(--fs-md); font-weight: 700; color: var(--text-1); }
.plan-price { font-size: var(--fs-lg); font-weight: 700; color: var(--green); font-family: var(--font-num); }
.plan-features { margin: 0; padding-left: 18px; font-size: var(--fs-sm); color: var(--text-3); line-height: 1.8; flex: 1; }
.plan-btn {
  background: var(--green); color: #fff; border: none; border-radius: 8px;
  padding: 9px 12px; font-size: var(--fs-sm); font-weight: 600; cursor: pointer;
}
.plan-btn:disabled { opacity: 0.6; cursor: default; }
.plan-link { display: block; text-align: center; text-decoration: none; box-sizing: border-box; }
.plan-rapid { display: flex; flex-direction: column; gap: 8px; }
.plan-note { font-size: var(--fs-xs); color: var(--text-4); }
.foot-note { margin: 16px 0 0; font-size: var(--fs-xs); color: var(--text-4); }
</style>
