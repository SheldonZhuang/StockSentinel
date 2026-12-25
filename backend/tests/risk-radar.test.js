import { describe, it, expect, vi } from 'vitest';
import os from 'os';
import path from 'path';
process.env.DB_PATH = path.join(os.tmpdir(), `ss-radar-${process.pid}-${Date.now()}.db`);
const { evaluateRadar, intradaySma10, inSession, fetchRadarQuotes, runRiskRadar } = await import('../utils/risk-radar.js');

const today = '2026-12-28';
const snap = { date: '2026-12-24', spx_close: 700, spx_ma10m: 680, spx_above_sma10: 1, oil_change_30d_pct: 5, credit_spread_90d_widen_bp: 20 };
const run = (quotes, s = snap) => evaluateRadar({ quotes, snapshot: s, today }).map(e => `${e.condition}:${e.direction}`);

describe('evaluateRadar', () => {
  it('状态没变 → 无事件', () => expect(run({ spy: 690, oilPct: 10, creditWidenBp: 30, vix: 15, vixPrevClose: 14.5 })).toEqual([]));
  it('SPY 跌破 / 升破均线，均线随当月现价移动', () => {
    expect(intradaySma10({ price: 670, snapshot: snap, today })).toBeCloseTo(677);
    expect(intradaySma10({ price: 670, snapshot: snap, today: '2027-01-04' })).toBe(680);
    expect(run({ spy: 670 })).toEqual(['spx_sma10:down']);
    expect(run({ spy: 700 }, { ...snap, spx_close: 660, spx_above_sma10: 0 })).toEqual(['spx_sma10:up']);
  });
  it('WTI ±20%：昨晚已越线则不重复', () => {
    expect(run({ oilPct: 20 })).toEqual(['wti_30d:up']);
    expect(run({ oilPct: -25 })).toEqual(['wti_30d:down']);
    expect(run({ oilPct: 25 }, { ...snap, oil_change_30d_pct: 22 })).toEqual([]);
  });
  it('信用利差达 60bp；VIX +20% 与突破 30', () => {
    expect(run({ creditWidenBp: 60 })).toEqual(['credit_spread:up']);
    expect(run({ vix: 18, vixPrevClose: 15 })).toEqual(['vix_jump:up']);
    expect(run({ vix: 31, vixPrevClose: 29 })).toEqual(['vix_level:up']);
  });
  it('缺数据或无快照 → 跳过不报', () => {
    expect(run({})).toEqual([]);
    expect(run({ spy: 1, oilPct: 50, creditWidenBp: 99 }, null)).toEqual([]);
  });
});

it('inSession：美东 09:30–16:00 工作日', () => {
  expect(inSession(new Date('2026-12-28T14:29:00Z'))).toBe(false);
  expect(inSession(new Date('2026-12-28T14:30:00Z'))).toBe(true);
  expect(inSession(new Date('2026-12-28T21:15:00Z'))).toBe(false);
  expect(inSession(new Date('2026-12-27T16:00:00Z'))).toBe(false);
});

describe('fetchRadarQuotes', () => {
  const now = Date.parse('2026-12-28T16:00:00Z');
  const meta = (price, ageMin) => ({ regularMarketPrice: price, regularMarketTime: now / 1000 - ageMin * 60, shortName: 'Crude Oil Feb 27' });
  it('用主力单合约算 30 天涨跌；VIX 前收取今天之前最后一根', async () => {
    const chart = vi.fn(async s => ({
      SPY: { meta: meta(700, 1), bars: [] },
      '^VIX': { meta: meta(20, 1), bars: [{ date: '2026-12-24', close: 15 }, { date: today, close: 20 }] },
      'CL=F': { meta: meta(80, 1), bars: [] },
      'CLG27.NYM': { bars: [{ date: '2026-11-27', close: 50 }, { date: today, close: 80 }] },
    }[s]));
    const { quotes, allFailed } = await fetchRadarQuotes({ now, today, chart, credit: async () => 10 });
    expect(allFailed).toBe(false);
    expect(quotes).toMatchObject({ spy: 700, vix: 20, vixPrevClose: 15, oilPrice: 80, creditWidenBp: 10 });
    expect(quotes.oilPct).toBeCloseTo(60);
  });
  it('休市（报价过旧）→ 不给值、不算失败；全部报错才算失败', async () => {
    const stale = await fetchRadarQuotes({ now, today, chart: async () => ({ meta: meta(1, 45), bars: [] }), credit: async () => null });
    expect(stale).toEqual({ quotes: { creditWidenBp: null }, allFailed: false });
    const boom = async () => { throw new Error('x'); };
    expect((await fetchRadarQuotes({ now, today, chart: boom, credit: boom })).allFailed).toBe(true);
  });
});

it('runRiskRadar：影子模式不发信；告警只发一次，邮件失败下轮重发；连续 3 轮全失败提醒一次', async () => {
  const storage = await import('../utils/storage.js');
  const now = new Date('2026-12-28T16:00:00Z');
  const getQuotes = async () => ({ quotes: { vix: 40, vixPrevClose: 39 / 1.0 - 10 }, allFailed: false });
  const notify = vi.fn().mockResolvedValue({ sent: 0 });
  await runRiskRadar({ now, getQuotes, notify, alert: false });
  expect(notify).not.toHaveBeenCalled();
  await runRiskRadar({ now, getQuotes, notify, alert: true });
  notify.mockResolvedValue({ sent: 1 });
  expect((await runRiskRadar({ now, getQuotes, notify, alert: true })).alerted).toBe(2);
  await runRiskRadar({ now, getQuotes, notify, alert: true });
  expect(notify).toHaveBeenCalledTimes(2);
  expect(await storage.getLatestSnapshot()).toBeFalsy();
  const fail = async () => ({ quotes: {}, allFailed: true });
  for (let i = 0; i < 5; i++) await runRiskRadar({ now, getQuotes: fail, notify, alert: true });
  expect(notify).toHaveBeenCalledTimes(3);
});
