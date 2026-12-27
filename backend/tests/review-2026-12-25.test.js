// 2026-12-25 推送前复查：缺数加息、临时行补跑、数值落库、日历核对、H.4.1 假日顺延
import { describe, it, expect, vi } from 'vitest';
import { resolveMonetarySignal } from '../api/signal.js';
import { h41ReleaseDate } from '../api/fetch-macro.js';
import { evaluateEventRefresh, buildSnapshotPatch } from '../utils/event-refresh.js';
import { isFinalSnapshot, createCatchUpController, shouldRunStartupUpdate } from '../utils/catch-up.js';
import { parseFomcCalendar, diffFomcCalendar, checkFomcCalendar } from '../utils/fomc-calendar-check.js';

describe('resolveMonetarySignal', () => {
  const prev = { monetary_signal: 'neutral', balance_sheet_status: 'neutral' };
  it('资产负债表缺数时加息照常判收紧，不标 stale', () => {
    expect(resolveMonetarySignal({ currentRate: 4.25, prevRate: 4, currentBalanceSheet: null, prevBalanceSheet: 1 }, prev))
      .toEqual({ signal: 'tight', stale: false });
  });
  it('资产负债表缺数且非加息：沿用上次方向；上次收缩或未知时不评宽松', () => {
    const m = { currentRate: 4, prevRate: 4, currentBalanceSheet: null, prevBalanceSheet: null };
    expect(resolveMonetarySignal(m, prev)).toEqual({ signal: 'loose', stale: true });
    expect(resolveMonetarySignal(m, { ...prev, balance_sheet_status: 'tight' }).signal).toBe('neutral');
    expect(resolveMonetarySignal(m, null).signal).toBe('neutral');
  });
  it('利率缺失沿用上一快照', () => {
    expect(resolveMonetarySignal({ currentRate: null }, { monetary_signal: 'tight' })).toEqual({ signal: 'tight', stale: true });
  });
});

describe('h41ReleaseDate', () => {
  it('普通周四次日发布；感恩节与落在周四的固定假日顺延到周五', () => {
    expect(h41ReleaseDate('2026-12-16')).toBe('2026-12-17');
    expect(h41ReleaseDate('2026-11-25')).toBe('2026-11-27');
    expect(h41ReleaseDate('2025-12-31')).toBe('2026-01-02');
  });
});

describe('事件刷新', () => {
  const snapshot = {
    date: '2026-12-08', monetary_signal: 'tight', fiscal_signal: 'neutral', admin_signal: 'neutral', ai_supply_signal: 'loose',
    fiscal_auto_signal: 'neutral', admin_auto_signal: 'tight', ai_supply_auto_signal: 'loose', final_signal: 'reduce',
    fred_rate: 4, fred_rate_prev: 3.75, spx_above_sma10: 1,
  };
  const macroData = { currentRate: 4.25, prevRate: 4, rateSource: 'fed_statement', rateDecisionDate: '2026-12-09',
    fedDecisionSeen: true, rateSteps: [], currentBalanceSheet: 1, prevBalanceSheet: 1 };
  const base = { macroData, policyData: null, snapshot, today: '2026-12-09', dimensions: ['monetary'] };
  it('方向不变但利率变了也落库，利率列一并写入', () => {
    const ev = evaluateEventRefresh({ ...base, overrides: { administrative: { signal: 'neutral' } } });
    expect(ev.apply).toBe(true);
    expect(ev.monetary).toBe('tight');
    expect(buildSnapshotPatch(ev, macroData)).toMatchObject({ fred_rate: 4.25, fred_rate_prev: 4, rate_decision_date: '2026-12-09' });
  });
  it('行政维人工 override 优先于自动判定', () => {
    const strict = evaluateEventRefresh({ ...base, overrides: {} });
    const eased = evaluateEventRefresh({ ...base, overrides: { administrative: { signal: 'neutral' } } });
    expect(strict.finalSignal).toBe(evaluateEventRefresh({ ...base, overrides: { administrative: { signal: 'tight' } } }).finalSignal);
    expect(eased.finalSignal).not.toBe('defense');
  });
});

describe('临时行与补跑', () => {
  it('isFinalSnapshot：临时行、当天早快照不算正式', () => {
    expect(isFinalSnapshot({ date: '2026-12-23', created_at: '2026-12-24 02:00:42' })).toBe(true);
    expect(isFinalSnapshot({ date: '2026-12-23', created_at: '2026-12-23 15:00:00' })).toBe(false);
    expect(isFinalSnapshot({ date: '2026-12-23', created_at: '2026-12-24 02:20:00', provisional: 1 })).toBe(false);
  });
  it('21:45 后今天只有临时行 → 触发补跑；有正式行 → 不触发', async () => {
    const now = () => new Date('2026-12-10T03:00:00Z'); // ET 12-09 22:00
    const run = vi.fn(async () => {});
    const prov = createCatchUpController({ now, run, getLatest: async () => ({ date: '2026-12-09', provisional: 1, created_at: '2026-12-09 19:05:00' }) });
    expect(await prov.check()).toMatchObject({ overdue: true, triggered: true });
    expect(run).toHaveBeenCalledTimes(1);
    const ok = createCatchUpController({ now, run, getLatest: async () => ({ date: '2026-12-09', created_at: '2026-12-10 02:00:40' }) });
    expect(await ok.check()).toEqual({ overdue: false });
  });

  it('128号：启动只在 ET 21:00 后且今天还没有正式快照时才跑每日更新', () => {
    const morning = new Date('2026-12-27T10:32:00Z'); // ET 12-27 05:32
    const night = new Date('2026-12-28T03:30:00Z');    // ET 12-27 22:30
    const ydayFinal = { date: '2026-12-26', created_at: '2026-12-27 02:05:00' };
    const early = { date: '2026-12-27', created_at: '2026-12-27 10:00:00' }; // 重启早快照
    const final = { date: '2026-12-27', created_at: '2026-12-28 02:05:00' }; // 21:05 ET 正式行
    expect(shouldRunStartupUpdate(ydayFinal, morning)).toBe(false);
    expect(shouldRunStartupUpdate(early, morning)).toBe(false);
    expect(shouldRunStartupUpdate(null, morning)).toBe(false);
    expect(shouldRunStartupUpdate(final, night)).toBe(false);     // 已正式：不再插同日行顶掉 created_at
    expect(shouldRunStartupUpdate(ydayFinal, night)).toBe(true);  // 21:00 后还没有今天：可能错过 cron
    expect(shouldRunStartupUpdate(early, night)).toBe(true);      // 只有早快照：补一条正式行接管
    expect(shouldRunStartupUpdate(null, night)).toBe(true);
  });
});

describe('FOMC 日历核对', () => {
  const row = (m, d) => `<div class="fomc-meeting__month col"><strong>${m}</strong></div><div class="fomc-meeting__date col">${d}</div>`;
  const html = `<h4>2027 FOMC Meetings</h4>${row('January', '26-27')}${row('April/May', '30-1')}${row('August', '22 (notation vote)')}${row('November', '16-17*')}`;
  it('取会议最后一天；跨月取后一个月；跳过书面表决', () => {
    expect(parseFomcCalendar(html)).toEqual({ years: ['2027'], dates: ['2027-01-27', '2027-05-01', '2027-11-17'] });
  });
  it('只报今天以后的差异；官网未列的年份不报多余', () => {
    expect(diffFomcCalendar(parseFomcCalendar(html), ['2027-05-01', '2027-12-08', '2028-01-26'], '2027-02-01'))
      .toEqual({ missing: ['2027-11-17'], extra: ['2027-12-08'] });
  });
  it('一致时不告警；不一致同一差异只告警一次；页面改版也告警', async () => {
    const alert = vi.fn(async () => {});
    const run = (local, h = html) => checkFomcCalendar({ today: '2027-01-01', alert, local, fetchHtml: async () => h });
    expect((await run(['2027-01-27', '2027-05-01', '2027-11-17'])).ok).toBe(true);
    expect(alert).not.toHaveBeenCalled();
    await run(['2027-01-27']); await run(['2027-01-27']);
    expect(alert).toHaveBeenCalledTimes(1);
    await run([], '<html></html>');
    expect(alert).toHaveBeenCalledTimes(2);
  });
});
