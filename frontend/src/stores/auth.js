import { ref, computed } from 'vue';
import { api } from '../api/client.js';

// 简单的 composable auth store（不依赖 Pinia）
const user = ref(null);
const checked = ref(false);
let initPromise = null;
let lastFailAt = 0;
const RETRY_COOLDOWN_MS = 5000;

async function init() {
  if (checked.value) return;
  // 路由守卫与 App onMounted 会并发调用，飞行中共享同一次初始化；
  // 完成后清空，之后是否重跑由 checked 决定（测试会重置 checked）
  if (!initPromise && lastFailAt && Date.now() - lastFailAt < RETRY_COOLDOWN_MS) return;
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
      }
    }
  })().finally(() => { initPromise = null; });
  return initPromise;
}

async function login(email, password) {
  const res = await api.login(email, password);
  localStorage.setItem('token', res.token);
  user.value = await api.getMe();
}

async function register(email, password) {
  const res = await api.register(email, password);
  localStorage.setItem('token', res.token);
  user.value = await api.getMe();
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
function _resetInitState() { lastFailAt = 0; }

export function useAuthStore() {
  return { user, checked, isAdmin, init, login, register, logout, _resetInitState };
}
