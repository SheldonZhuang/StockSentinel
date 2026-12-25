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

      <div class="plan-grid">
        <div v-for="p in plans" :key="p.key" :class="['plan-card', { featured: p.featured }]">
          <div class="plan-name">{{ $t(p.nameKey) }}</div>
          <div class="plan-price">{{ $t(p.priceKey) }}</div>
          <ul class="plan-features">
            <li v-for="(f, i) in featuresOf(p.featuresKey)" :key="i">{{ f }}</li>
          </ul>
          <template v-if="p.actions">
            <button
              v-for="a in p.actions" :key="a.plan" class="plan-btn"
              :disabled="busy === a.plan"
              @click="checkout(a.plan)"
            >
              {{ auth.user.value ? $t(a.labelKey) : $t('pricing.loginFirst') }}
            </button>
          </template>
          <div v-else-if="p.rapid" class="plan-note">{{ $t('pricing.rapidNote') }}</div>
        </div>
      </div>

      <p class="foot-note">{{ $t('pricing.note') }}</p>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted } from 'vue';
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

const plans = [
  { key: 'free', nameKey: 'pricing.freeName', priceKey: 'pricing.freePrice', featuresKey: 'pricing.freeFeatures' },
  {
    key: 'pro', nameKey: 'pricing.proName', priceKey: 'pricing.proMonthly', featuresKey: 'pricing.proFeatures', featured: true,
    actions: [
      { plan: 'pro_monthly', labelKey: 'pricing.proMonthly' },
      { plan: 'pro_yearly', labelKey: 'pricing.proYearly' },
    ],
  },
  {
    key: 'builder', nameKey: 'pricing.builderName', priceKey: 'pricing.builderPrice', featuresKey: 'pricing.builderFeatures',
    actions: [{ plan: 'builder_monthly', labelKey: 'pricing.builderPrice' }],
  },
  {
    key: 'enterprise', nameKey: 'pricing.entName', priceKey: 'pricing.entPrice', featuresKey: 'pricing.entFeatures',
    actions: [{ plan: 'enterprise_yearly', labelKey: 'pricing.entPrice' }],
  },
  {
    key: 'rapidapi', nameKey: 'pricing.rapidName', priceKey: 'pricing.rapidPrice', featuresKey: 'pricing.rapidFeatures', rapid: true,
  },
];

function featuresOf(key) {
  return t(key).split('|').map(s => s.trim()).filter(Boolean);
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
    banner.value = 'error';
  } finally {
    busy.value = '';
  }
}

onMounted(async () => {
  const q = route.query.checkout;
  if (q === 'success' || q === 'cancel') {
    banner.value = q;
    // webhook 可能晚几秒到达：成功页刷新一次订阅状态，稍后再取一次
    if (q === 'success') {
      try { auth.user.value = await api.getMe(); } catch { /* ignore */ }
      setTimeout(async () => {
        try { auth.user.value = await api.getMe(); } catch { /* ignore */ }
      }, 4000);
    }
  }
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
.plan-note { font-size: var(--fs-xs); color: var(--text-4); }
.foot-note { margin: 16px 0 0; font-size: var(--fs-xs); color: var(--text-4); }
</style>
