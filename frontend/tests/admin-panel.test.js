// 管理面板：区块加载失败显示提示和重试，不伪装成"暂无记录"
import { describe, it, expect, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createI18n } from 'vue-i18n';

vi.mock('../src/api/client.js', () => ({ api: {
  getAdminSignals: vi.fn(), getAdminHistory: vi.fn(), getReference: vi.fn(), getBottleneck: vi.fn(), adminListApiKeys: vi.fn(),
} }));
import { api } from '../src/api/client.js';
import AdminPanel from '../src/components/AdminPanel.vue';
import zh from '../src/i18n/locales/zh.json';

const i18n = createI18n({ legacy: false, locale: 'zh', messages: { zh } });

describe('AdminPanel 加载失败', () => {
  it('五个区块各自提示，重试成功后消失', async () => {
    for (const f of Object.values(api)) f.mockRejectedValue(new Error('HTTP 500'));
    const w = mount(AdminPanel, { global: { plugins: [i18n] } });
    await flushPromises();
    expect(w.findAll('.load-error')).toHaveLength(5);
    expect(w.text()).not.toContain('暂无记录');
    api.getAdminSignals.mockResolvedValue(null);
    api.getAdminHistory.mockResolvedValue([]);
    await w.find('.load-error button').trigger('click');
    await flushPromises();
    expect(w.findAll('.load-error')).toHaveLength(3);
  });
});

describe('134号：管理员清除覆盖（signal=auto）的历史行显示本地化文案', () => {
  it('不露出原始 key signalPos.auto', async () => {
    api.getAdminSignals.mockResolvedValue(null);
    api.getBottleneck.mockResolvedValue(null);
    api.adminListApiKeys.mockResolvedValue([]);
    api.getAdminHistory.mockResolvedValue([
      { id: 1, type: 'fiscal', signal: 'auto', expires_at: null, note: null, created_at: '2026-12-26 01:00:00' },
      { id: 2, type: 'sahmLock', signal: 'cleared', expires_at: null, note: null, created_at: '2026-12-26 00:00:00' },
    ]);
    const w = mount(AdminPanel, { global: { plugins: [i18n] } });
    await flushPromises();
    expect(w.text()).toContain(zh.admin.signalCleared);
    expect(w.text()).not.toContain('signalPos.auto');
  });
});
