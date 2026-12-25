// 套餐功能说明必须逐条显示（2026-12-26：曾用 | 分隔，被 vue-i18n 当成单复数，每档只剩一条）
import { describe, it, expect } from 'vitest';
import { createI18n } from 'vue-i18n';

const locales = import.meta.glob('../src/i18n/locales/*.json', { eager: true });
describe('定价页功能说明', () => {
  for (const [file, mod] of Object.entries(locales)) {
    it(`${file.split('/').pop()} 每档显示全部条目`, () => {
      const i18n = createI18n({ legacy: false, locale: 'x', messages: { x: mod.default } });
      const count = k => i18n.global.t(`pricing.${k}Features`).split('\n').length;
      expect(['free', 'pro', 'builder', 'ent', 'rapid'].map(count)).toEqual([4, 4, 5, 4, 2]);
    });
  }
});
