<template>
  <div class="pricing-view">
    <div class="panel">
      <h2 class="page-title">{{ $t('pricing.title') }}</h2>
      <p class="page-sub">{{ $t('pricing.subtitle') }}</p>

      <div v-if="banner" :class="['banner', banner]">{{ $t(`pricing.${banner}`) }}</div>
      <div v-if="auth.user.value?.subscription?.active" class="banner active">
        {{ $t('pricing.current', {
          tier: auth.user.value.subscription.tier || 'pro',
          date: auth.user.value.subscription.expiresAt || '—',
        }) }}
      </div>

      <div v-if="keyPending" class="banner">{{ $t('pricing.keyPending') }}</div>
      <div v-if="apiKey?.prefix || canReset" class="key-panel">
        <div class="key-title">{{ $t('pricing.keyTitle') }}</div>
        <div class="key-row">
          <code class="key-value">{{ apiKey?.key || apiKey?.prefix || '—' }}</code>
          <button v-if="apiKey?.key" class="key-btn" @click="copyKey">{{ $t(copied ? 'pricing.keyCopied' : 'pricing.keyCopy') }}</button>
          <button v-if="canReset" class="key-btn" :disabled="resetting" @click="resetKey">{{ $t('pricing.keyReset') }}</button>
          <button v-if="canReset" class="key-btn" :disabled="openingPortal" @click="openPortal">{{ $t('pricing.manageSub') }}</button>
        </div>
        <p class="key-hint">{{ $t(keyError ? 'pricing.keyError' : apiKey?.key ? 'pricing.keySave' : 'pricing.keyHidden') }}</p>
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
              @click="checkout(a.plan)"
            >
              {{ chooseLabel(a) }}
            </button>
          </template>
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

const { t } = useI18n();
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
const RAPIDAPI_URL = 'https://rapidapi.com/SheldonZhuang/api/stock-sentinel';
let alive = true;
const canReset = computed(() => {
  const s = auth.user.value?.subscription;
  return !!(s?.active && s.tier && s.tier !== 'free');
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
  try { apiKey.value = await api.resetMyApiKey(); } catch { keyError.value = true; } finally { resetting.value = false; }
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
// 付款后等 Stripe 通知到达（通常几秒），最多等 40 秒
async function waitForActivation() {
  keyPending.value = true;
  for (let i = 0; i < 20 && alive; i++) {
    await loadKey();
    if (apiKey.value?.prefix) break;
    await new Promise(r => setTimeout(r, 2000));
  }
  keyPending.value = false;
  try { auth.user.value = await api.getMe(); } catch { /* ignore */ }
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

// 每个按钮都写明买的是哪一档、什么周期（Pro 有月付/年付两个按钮，未登录时不能显示成两个一样的按钮）
function chooseLabel(a) {
  return t('pricing.choose', { plan: `${t(a.nameKey)} ${t(a.priceKey)}` });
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
  try {
    const res = await api.billingCheckout(plan);
    window.location.href = res.url;
  } catch (e) {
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
