// 2026-12-24 审查修复：
//  ① 决议日 14:05 当天快照还没生成（最新行是昨天的）时，事件刷新曾直接改写昨天的行——
//     12-08 行被写成 12-09 决议后的 defense/4.25%，12-09 的 S5 卖出指令邮件与订阅者告警被吞掉。
//  ② 财政维 patch 的 fiscal_signal 不在白名单被静默丢弃；财政重算误把 stale 值当输入。
//  ③ 事件刷新路径缺 cron 的 isRateDecisionPending / 缺数护栏。
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { evaluateEventRefresh } from '../utils/event-refresh.js';
import { runFedDecisionRefresh } from '../utils/fed-refresh.js';

const TODAY = '2026-12-09';
function snapshot(over = {}) {
  return {
    id: 297, date: '2026-12-08',
    monetary_signal: 'loose', fiscal_signal: 'neutral', admin_signal: 'tight', ai_supply_signal: 'loose',
    fiscal_auto_signal: 'neutral', admin_auto_signal: 'tight', ai_supply_auto_signal: 'loose',
    final_signal: 'reduce',
    fred_rate: 4, fred_rate_prev: 4,
    yield_curve_inverted_days: null, credit_spread_90d_widen_bp: null,
    sahm_lock_active: 0, reactive_adjustment_lock_active: 0, spx_above_sma10: 1,
    final_downgrade_pending_since: null, final_downgrade_pending_candidate: null,
    ...over,
  };
}
const macro = (over = {}) => ({
  currentRate: 4.25, prevRate: 4, rateSource: 'fed_statement',
  rateDecisionDate: TODAY, fedDecisionDate: TODAY, fedDecisionAction: 'raise',
  rateSteps: [{ date: '2026-12-10', diffBp: 25, source: 'fed_statement' }],
  sahmValue: 0.3, trimmedPce12m: 2.28, currentBalanceSheet: 6740, prevBalanceSheet: 6740,
  ...over,
});
function deps(extra = {}) {
  const rec = { updates: [], inserts: [], ops: [], s5: [], subs: [], sig: [] };
  return {
    rec,
    deps: {
      getLatest: async () => snapshot(),
      fetchMacro: async () => macro(),
      getOverrides: async () => ({}),
      updateFields: async (id, patch) => { rec.updates.push({ id, patch }); return Object.keys(patch).length; },
      insertToday: async (prevId, date, patch) => { rec.inserts.push({ prevId, date, patch }); return Object.keys(patch).length + 1; },
      alert: async (to, p) => { rec.ops.push(p); },
      s5Alert: async (to, p) => { rec.s5.push(p); return { sent: 1 }; },
      getSubscribers: async () => [{ email: 'a@b.c' }],
      signalAlert: async (subs, p) => { rec.sig.push(p); },
      ...extra,
    },
  };
}
beforeEach(() => { delete process.env.ADMIN_EMAIL; });

describe('逾期快照：不改写历史行', () => {
  it('最新快照是昨天 → 新建今天一行，昨天那行不动', async () => {
    const { deps: d, rec } = deps();
    d.getLatest = async () => snapshot({ spx_above_sma10: 0 });
    const r = await runFedDecisionRefresh({ log: () => {}, today: TODAY, bypassCooldown: true, deps: d });
    expect(r.updated).toBe(true);
    expect(rec.updates).toHaveLength(0);
    expect(rec.inserts).toHaveLength(1);
    expect(rec.inserts[0]).toMatchObject({ prevId: 297, date: TODAY });
    expect(rec.inserts[0].patch.monetary_signal).toBe('tight');
    expect(rec.inserts[0].patch.final_signal).toBe('defense');
  });
  it('最新快照已是今天 → 仍就地更新今天这一行', async () => {
    const { deps: d, rec } = deps();
    d.getLatest = async () => snapshot({ id: 298, date: TODAY });
    await runFedDecisionRefresh({ log: () => {}, today: TODAY, bypassCooldown: true, deps: d });
    expect(rec.updates).toHaveLength(1);
    expect(rec.updates[0].id).toBe(298);
    expect(rec.inserts).toHaveLength(0);
  });
  it('将来日期的快照 → 不写', async () => {
    const { deps: d, rec } = deps();
    d.getLatest = async () => snapshot({ id: 299, date: '2026-12-10' });
    const r = await runFedDecisionRefresh({ log: () => {}, today: TODAY, bypassCooldown: true, deps: d });
    expect(r.updated).toBe(false);
    expect(rec.updates.length + rec.inserts.length).toBe(0);
  });
});

describe('变化通知：S5 指令与订阅者告警在事件刷新时就发出', () => {
  it('进入全面防守 → 发 S5 enterDefense 与订阅者告警', async () => {
    process.env.ADMIN_EMAIL = 'admin@example.com';
    const { deps: d, rec } = deps();
    d.getLatest = async () => snapshot({ spx_above_sma10: 0 });
    await runFedDecisionRefresh({ log: () => {}, today: TODAY, bypassCooldown: true, deps: d });
    expect(rec.s5).toHaveLength(1);
    expect(rec.s5[0]).toMatchObject({ kind: 'enterDefense', from: 'reduce', to: 'defense', dataDate: TODAY });
    expect(rec.sig).toHaveLength(1);
    expect(rec.sig[0].changes.map(c => c.kind)).toEqual(expect.arrayContaining(['final', 'dimTight']));
  });
  it('S5 邮件发送失败 → 升级运维告警', async () => {
    process.env.ADMIN_EMAIL = 'admin@example.com';
    const { deps: d, rec } = deps({ s5Alert: async () => ({ failed: 1 }) });
    d.getLatest = async () => snapshot({ spx_above_sma10: 0 });
    await runFedDecisionRefresh({ log: () => {}, today: TODAY, bypassCooldown: true, deps: d });
    expect(rec.ops.some(p => /S5执行指令邮件发送失败/.test(p.stage))).toBe(true);
  });
});

describe('财政维重算（原实现用 stale 值当输入 + 写成白名单丢弃）', () => {
  it('新发布的月度支出进入重算，patch 同时带 fiscal_signal 与 fiscal_auto_signal', () => {
    const ev = evaluateEventRefresh({
      macroData: macro({ rateSource: 'fred' }), policyData: { outlaysChangePct: 9 },
      snapshot: snapshot({ date: TODAY }), overrides: {}, today: TODAY, dimensions: ['fiscal'],
    });
    expect(ev.apply).toBe(true);
    expect(ev.fiscal).toBe('tight');
    expect(ev.fiscalAuto).toBe('tight');
    expect(ev.finalSignal).toBe('reduce'); // 上升趋势（spx_above_sma10=1）中树驱动的防守降级为 reduce
  });
  it('人工 fiscal override 优先于自动重算', () => {
    const ev = evaluateEventRefresh({
      macroData: macro({ rateSource: 'fred' }), policyData: { outlaysChangePct: 9 },
      snapshot: snapshot({ date: TODAY, fiscal_signal: 'loose', final_signal: 'attack' }), overrides: { fiscal: { signal: 'loose' } },
      today: TODAY, dimensions: ['fiscal'],
    });
    expect(ev.fiscal).toBe('loose');
    expect(ev.fiscalAuto).toBe('tight');
  });
});

describe('货币维护栏（与每日 cron 同口径）', () => {
  it('决议日 FRED 台阶未落地（isRateDecisionPending）→ 沿用快照值，不把暂停算成宽松', () => {
    const ev = evaluateEventRefresh({
      macroData: macro({ rateSource: 'fred', fedDecisionDate: null, fedDecisionAction: null, currentRate: 4, prevRate: 4,
        rateSteps: [{ date: '2026-10-29', diffBp: 0 }] }),
      policyData: null,
      snapshot: snapshot({ date: TODAY, monetary_signal: 'tight', final_signal: 'defense', fiscal_signal: 'tight' }),
      overrides: {}, today: TODAY, dimensions: ['monetary'],
    });
    expect(ev.apply).toBe(false);
    expect(ev.monetary).toBe('tight');
  });
  it('资产负债表缺数（WALCL 降级）→ 沿用快照值，QT 拦截不消失', () => {
    const ev = evaluateEventRefresh({
      macroData: macro({ currentRate: 3.75, prevRate: 4, currentBalanceSheet: null, prevBalanceSheet: null }),
      policyData: null,
      snapshot: snapshot({ date: TODAY, monetary_signal: 'neutral', final_signal: 'defense', admin_signal: 'tight' }),
      overrides: {}, today: TODAY, dimensions: ['monetary'],
    });
    expect(ev.monetary).toBe('neutral');
  });
});
