import { watch } from 'vue';
import { createRouter, createWebHistory } from 'vue-router';
import { useAuthStore } from './stores/auth.js';
import { i18n } from './i18n/index.js';

const SITE_ORIGIN = 'https://stock-sentinel-eight.vercel.app';

const routes = [
  {
    // 首页公开只读（125号用户拍板）：信号/产业链/日报数据本就走公开接口，
    // 登录墙只挡住了搜索引擎与 AI 爬虫（SEO/GEO 收录的最大单变量）。
    // 登录态专属面板（自选股/邮件开关）由 HomeView 按登录态条件渲染
    path: '/',
    component: () => import('./views/HomeView.vue'),
    meta: { titleKey: 'pageTitle.home' },
  },
  {
    // 公开信号存档（track record）：无需登录，供任何人验证信号历史
    path: '/track-record',
    component: () => import('./views/TrackRecordView.vue'),
    meta: { titleKey: 'pageTitle.trackRecord' },
  },
  {
    // 公司研究笔记（129号阶段5）：公开只读
    path: '/research',
    component: () => import('./views/ResearchView.vue'),
    meta: { titleKey: 'pageTitle.research' },
  },
  {
    // 定价与订阅（2026-12-25）：公开可看，点击订阅时要求登录
    path: '/pricing',
    component: () => import('./views/PricingView.vue'),
    meta: { titleKey: 'pageTitle.pricing' },
  },
  {
    path: '/login',
    component: () => import('./views/LoginView.vue'),
    meta: { titleKey: 'pageTitle.login' },
  },
  {
    path: '/admin',
    component: () => import('./views/AdminView.vue'),
    meta: { requiresAuth: true, requiresAdmin: true, titleKey: 'pageTitle.admin' },
  },
  {
    // 未知路径显示 404 页；线上由 dist/404.html 承载，HTTP 状态码也是 404（见 vite.config.js）
    path: '/:pathMatch(.*)*',
    component: () => import('./views/NotFoundView.vue'),
    meta: { titleKey: 'pageTitle.notFound', noindex: true },
  },
];

const router = createRouter({
  history: createWebHistory(),
  routes,
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  if (!auth.checked.value) await auth.init();

  if (to.meta.requiresAuth && !auth.user.value) return '/login';
  if (to.meta.requiresAdmin && !auth.isAdmin.value) return '/';
  if (to.path === '/login' && auth.user.value) return '/';
});

const HOME_DESCRIPTION = document.querySelector('meta[name="description"]')?.getAttribute('content') ?? '';

// 每路由标题与 meta（125号 SEO）：按当前 i18n 语言设置；切换语言时也要重算
function applyRouteMeta(to) {
  const key = to.meta.titleKey;
  const t = i18n.global.t;
  const title = key ? t(key) : t('pageTitle.home');
  document.title = title;
  // 每路由 canonical 与 description（2026-12-24）：此前所有路径都指向首页 canonical，子页会被当重复页
  const canonical = document.querySelector('link[rel="canonical"]');
  if (canonical) canonical.setAttribute('href', SITE_ORIGIN + (to.path === '/' ? '/' : to.path));
  const desc = document.querySelector('meta[name="description"]');
  if (desc) desc.setAttribute('content', to.path === '/' ? HOME_DESCRIPTION : `${title} · ${t('app.subtitle')} · Stock Sentinel`);
  let robots = document.querySelector('meta[name="robots"]');
  if (to.meta.noindex && !robots) {
    robots = document.createElement('meta');
    robots.setAttribute('name', 'robots');
    robots.setAttribute('content', 'noindex');
    document.head.appendChild(robots);
  } else if (!to.meta.noindex && robots) {
    robots.remove();
  }
}
router.afterEach(applyRouteMeta);
watch(i18n.global.locale, () => applyRouteMeta(router.currentRoute.value));

export default router;
