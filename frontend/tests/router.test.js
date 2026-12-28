import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { createRouter, createMemoryHistory } from 'vue-router';

vi.mock('../src/api/client.js', () => ({
  api: { getMe: vi.fn() },
}));

import { api } from '../src/api/client.js';
import { useAuthStore } from '../src/stores/auth.js';

async function buildRouter() {
  const routerModule = await import('../src/router.js?t=' + Math.random());
  return routerModule.default;
}

describe('router auth guard', () => {
  beforeEach(() => {
    localStorage.clear();
    const auth = useAuthStore();
    auth.user.value = null;
    auth.checked.value = false;
    auth._resetInitState();
    vi.clearAllMocks();
  });

  it('home page is public: unauthenticated user stays on / (125号首页开放只读)', async () => {
    const router = await buildRouter();
    router.push('/');
    await router.isReady();
    expect(router.currentRoute.value.path).toBe('/');
  });

  it('sets per-route document title after navigation (125号 SEO)', async () => {
    const router = await buildRouter();
    router.push('/track-record');
    await router.isReady();
    await new Promise(r => setTimeout(r, 0)); // afterEach 钩子在导航完成后触发
    expect(document.title).toContain('Stock Sentinel');
  });

  it('redirects unauthenticated user from /admin to /login', async () => {
    const router = await buildRouter();
    router.push('/admin');
    await router.isReady();
    expect(router.currentRoute.value.path).toBe('/login');
  });

  it('redirects non-admin user from /admin to /', async () => {
    localStorage.setItem('token', 'fake-token');
    api.getMe.mockResolvedValue({ id: 1, email: 'user@example.com', isAdmin: false });

    const router = await buildRouter();
    router.push('/admin');
    await router.isReady();
    expect(router.currentRoute.value.path).toBe('/');
  });

  it('allows admin user to reach /admin', async () => {
    localStorage.setItem('token', 'fake-token');
    api.getMe.mockResolvedValue({ id: 1, email: 'admin@example.com', isAdmin: true });

    const router = await buildRouter();
    router.push('/admin');
    await router.isReady();
    expect(router.currentRoute.value.path).toBe('/admin');
  });

  it('logged-in user visiting /login?redirect=/pricing is sent to the redirect target (132号)', async () => {
    localStorage.setItem('token', 'fake-token');
    api.getMe.mockResolvedValue({ id: 1, email: 'user@example.com', isAdmin: false });
    const router = await buildRouter();
    router.push('/login?redirect=/pricing');
    await router.isReady();
    expect(router.currentRoute.value.path).toBe('/pricing');
  });

  it('logged-in user visiting /login?redirect=//evil.example is sent to / (no open redirect)', async () => {
    localStorage.setItem('token', 'fake-token');
    api.getMe.mockResolvedValue({ id: 1, email: 'user@example.com', isAdmin: false });
    const router = await buildRouter();
    router.push('/login?redirect=//evil.example');
    await router.isReady();
    expect(router.currentRoute.value.path).toBe('/');
  });

  it('auth.init network failure keeps checked=false so a later navigation retries (132号)', async () => {
    localStorage.setItem('token', 'fake-token');
    api.getMe.mockRejectedValueOnce(Object.assign(new Error('network'), { status: 0 }));
    const auth = useAuthStore();
    await auth.init();
    expect(auth.checked.value).toBe(false);
    expect(localStorage.getItem('token')).toBe('fake-token');
  });

  it('redirects logged-in user away from /login to /', async () => {
    localStorage.setItem('token', 'fake-token');
    api.getMe.mockResolvedValue({ id: 1, email: 'user@example.com', isAdmin: false });

    const router = await buildRouter();
    router.push('/login');
    await router.isReady();
    expect(router.currentRoute.value.path).toBe('/');
  });

  it('unknown path shows the 404 page and is marked noindex; leaving restores home meta', async () => {
    document.head.innerHTML = '<meta name="description" content="home desc">';
    vi.resetModules();
    const router = await buildRouter();
    router.push('/no-such-page');
    await router.isReady();
    expect(router.currentRoute.value.path).toBe('/no-such-page');
    expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex');
    await router.push('/');
    expect(document.querySelector('meta[name="robots"]')).toBeNull();
    // 2026-12-28：description 改由每路由本地化 key 提供，不再沿用静态 DOM 文本
    expect(document.querySelector('meta[name="description"]').getAttribute('content')).toContain('Stock Sentinel');
  });

  it('each public route sets its own localized description and og/twitter cards (2026-12-28)', async () => {
    vi.resetModules();
    document.head.innerHTML = '<meta name="description" content="x"><meta property="og:description" content="x">'
      + '<meta name="twitter:title" content="x"><meta name="twitter:description" content="x">'
      + '<link rel="canonical" href="https://stocksentinel.org/">';
    const router = await buildRouter();
    await router.push('/pricing');
    await router.isReady();
    const desc = document.querySelector('meta[name="description"]').getAttribute('content');
    expect(desc).toContain('pricing');
    expect(document.querySelector('meta[property="og:description"]').getAttribute('content')).toBe(desc);
    expect(document.querySelector('meta[name="twitter:description"]').getAttribute('content')).toBe(desc);
    expect(document.querySelector('link[rel="canonical"]').getAttribute('href')).toBe('https://stocksentinel.org/pricing');
  });

  it('404 page canonical points back to the homepage (2026-12-28)', async () => {
    vi.resetModules();
    document.head.innerHTML = '<link rel="canonical" href="https://stocksentinel.org/">';
    const router = await buildRouter();
    await router.push('/no-such-page');
    await router.isReady();
    expect(document.querySelector('link[rel="canonical"]').getAttribute('href')).toBe('https://stocksentinel.org/');
  });

  it('switching language updates the document title', async () => {
    vi.resetModules();
    const router = await buildRouter();
    const { setLocale } = await import('../src/i18n/index.js');
    setLocale('zh');
    router.push('/track-record');
    await router.isReady();
    setLocale('en');
    await new Promise(r => setTimeout(r, 0));
    expect(document.title).toBe('Track Record — Stock Sentinel');
  });
});

describe('134号：redirect 指回 /login 自身时不死循环', () => {
  beforeEach(() => {
    localStorage.clear();
    const auth = useAuthStore();
    auth.user.value = null;
    auth.checked.value = false;
    auth._resetInitState();
    vi.clearAllMocks();
  });
  it('已登录访问 /login?redirect=/login → 回首页', async () => {
      localStorage.setItem('token', 'fake-token');
    // 前一个用例调过 vi.resetModules()：取路由器同源的 auth 模块实例
    const { useAuthStore: freshAuthStore } = await import('../src/stores/auth.js');
    const auth = freshAuthStore();
    auth.user.value = { id: 1, email: 'user@example.com', isAdmin: false };
    auth.checked.value = true;
    const router = await buildRouter();
    await router.push('/login?redirect=/login');
    await router.isReady();
    expect(router.currentRoute.value.path).toBe('/');
  });
});

describe('2026-12-28：GSC 重复页修复——/login 与 /admin 标记 noindex', () => {
  beforeEach(() => {
    localStorage.clear();
    document.head.innerHTML = '<meta name="description" content="home desc">';
    const auth = useAuthStore();
    auth.user.value = null;
    auth.checked.value = false;
    auth._resetInitState();
    vi.clearAllMocks();
  });

  it('/login 页面带 noindex', async () => {
    vi.resetModules();
    const router = await buildRouter();
    await router.push('/login');
    await router.isReady();
    expect(router.currentRoute.value.path).toBe('/login');
    expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex');
    await router.push('/');
    expect(document.querySelector('meta[name="robots"]')).toBeNull();
  });
});
