import { ref, computed } from 'vue';
import { api } from '../api/client.js';

// 简单的 composable auth store（不依赖 Pinia）
const user = ref(null);
const checked = ref(false);
let initPromise = null;
let lastFailAt = 0;
let retryTimer = null;
const RETRY_COOLDOWN_MS = 5000;

// 132号注释里说的"5 秒后重试"此前没有真的定时器，只有下一次路由导航才会再试；
// 128号补上：失败后 5 秒自动再跑一次 init，成功即止
function scheduleRetry() {
  if (retryTimer || typeof setTimeout === 'undefined') return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    // 冷却期内 lastFailAt 可能被 loadUserAfterAuth 刷新：补排下一次，否则重试链中断（2026-12-28）
    if (lastFailAt && Date.now() - lastFailAt < RETRY_COOLDOWN_MS) { scheduleRetry(); return; }
    init().catch(() => {});
  }, RETRY_COOLDOWN_MS);
  retryTimer?.unref?.();
}

async function init() {
  if (checked.value) return;
  // 路由守卫与 App onMounted 会并发调用，飞行中共享同一次初始化；
  // 完成后清空，之后是否重跑由 checked 决定（测试会重置 checked）
  if (!initPromise && lastFailAt && Date.now() - lastFailAt < RETRY_COOLDOWN_MS) { scheduleRetry(); return; }
  initPromise ??= (async () => {
    const token = localStorage.getItem('token');
    if (!token) { checked.value = true; return; }
    try {
      user.value = await api.getMe();
      checked.value = true;
    } catch (e) {
      // 只有 401/403（token 确实失效）才清除并算"已检查"；网络抖动/后端重启不应把用户登出，
      // 也不该把 checked 置 true（132号：此前一次网络失败就让已登录用户整页会话都显示未登录，
      // 直到手动刷新）——保持 checked=false，下次导航/5 秒后重试
      if (e.status === 401 || e.status === 403) {
        localStorage.removeItem('token');
        user.value = null;
        checked.value = true;
      } else {
        lastFailAt = Date.now();
        scheduleRetry();
      }
    }
  })().finally(() => { initPromise = null; });
  return initPromise;
}

// 登录/注册成功后取用户资料：网络抖动时 token 已存好，不能报成"登录失败"把用户卡在登录页；
// 保持未检查状态交给 init 重试（128号）
async function loadUserAfterAuth() {
  try {
    user.value = await api.getMe();
    checked.value = true;
  } catch (e) {
    if (e.status === 401 || e.status === 403) throw e;
    checked.value = false;
    lastFailAt = Date.now();
    scheduleRetry();
  }
}

async function login(email, password) {
  const res = await api.login(email, password);
  localStorage.setItem('token', res.token);
  await loadUserAfterAuth();
}

async function register(email, password) {
  const res = await api.register(email, password);
  localStorage.setItem('token', res.token);
  await loadUserAfterAuth();
}

if (typeof window !== 'undefined') {
  window.addEventListener('auth-expired', () => {
    localStorage.removeItem('token');
    user.value = null;
  });
}

function logout() {
  localStorage.removeItem('token');
  user.value = null;
}

const isAdmin = computed(() => user.value?.isAdmin === true);
// 测试用：清掉初始化失败后的重试冷却
function _resetInitState() {
  lastFailAt = 0;
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
}

export function useAuthStore() {
  return { user, checked, isAdmin, init, login, register, logout, _resetInitState };
}
