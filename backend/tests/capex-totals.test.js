// 137号：全名单 TTM 金额合计（含 SPCX）
import { describe, it, expect } from 'vitest';
import { capexTotals } from '../api/payloads.js';

const make = (over = {}) => new Map(['MSFT', 'AMZN', 'GOOGL', 'META', 'SPCX'].map(s => [s,
  { qtr_end: '2026-09-30', ttm_capex: 100, ttm_capex_yoy: s === 'SPCX' ? null : 50, ...(over[s] || {}) }]));

describe('capexTotals', () => {
  it('五家相加，并列出同比未包含的公司', () => {
    expect(capexTotals(make())).toEqual({ capexTtmTotal: 500, capexYoYExcludes: ['SPCX'] });
  });
  it('缺一家或季度不一致 → null', () => {
    const m = make(); m.delete('SPCX');
    expect(capexTotals(m).capexTtmTotal).toBe(null);
    expect(capexTotals(make({ AMZN: { qtr_end: '2026-06-30' } })).capexTtmTotal).toBe(null);
  });
});
