import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('axios', () => ({ default: { get: vi.fn() } }));
// yahoo-finance2 v4（126号升级）：默认导出为类，vi.hoisted 让 mock 对象在被提升的 vi.mock 工厂之前就位
// chart() 由 historical 夹具适配：测试按 bar 数组编写，chart 包成 {quotes}（adjClose→adjclose）
const __yfMock = vi.hoisted(() => {
  const m = { historical: vi.fn(), quote: vi.fn(), quoteSummary: vi.fn(), fundamentalsTimeSeries: vi.fn() };
  m.chart = vi.fn(async (...a) => ({ quotes: ((await m.historical(...a)) || []).map(({ adjClose, ...b }) => (adjClose === undefined ? b : { ...b, adjclose: adjClose })) }));
  return m;
});
vi.mock('yahoo-finance2', () => ({ default: class { constructor() { return __yfMock; } } }));

import axios from 'axios';
const yahooFinance = __yfMock;
import chainCfg from '../config/ai-chain.config.js';
import { clearMarketDataCache } from '../api/market-data.js';
import {
  aggregateDailyTokens,
  calcUsageTrend,
  calcCapexYoY,
  calcCapexQuarterYoY,
  deriveQuarterlyCapex,
  calcStageRelReturns,
  rankStages,
  fetchAiChainData,
} from '../api/fetch-ai-chain.js';

// 生成连续 N 天的日 token 序列（升序），tokensFn(i) i=0 为最早一天
function dailyTokens(count, tokensFn, endDate = '2026-07-08') {
  const end = new Date(endDate + 'T00:00:00Z');
  const out = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(end.getTime() - (count - 1 - i) * 86400000);
    out.push({ date: d.toISOString().slice(0, 10), tokens: tokensFn(i) });
  }
  return out;
}

describe('aggregateDailyTokens', () => {
  it('同日多模型（含 other 行）合并求和，按日期升序', () => {
    const rows = [
      { date: '2026-07-02', model_permaslug: 'a/x', total_tokens: '100' },
      { date: '2026-07-01', model_permaslug: 'a/x', total_tokens: '30' },
      { date: '2026-07-02', model_permaslug: 'other', total_tokens: '50' },
      { date: '2026-07-01', model_permaslug: 'b/y', total_tokens: '20' },
    ];
    expect(aggregateDailyTokens(rows)).toEqual([
      { date: '2026-07-01', tokens: 50 },
      { date: '2026-07-02', tokens: 150 },
    ]);
  });

  it('无效 token 值被跳过', () => {
    expect(aggregateDailyTokens([{ date: '2026-07-01', total_tokens: 'abc' }])).toEqual([]);
  });
});

describe('calcUsageTrend', () => {
  it('近7日均量高于前28日 → 正趋势', () => {
    // 前28天每天100，近7天每天110 → +10%
    const totals = dailyTokens(35, i => (i < 28 ? 100 : 110));
    const r = calcUsageTrend(totals, 7, 28, '2026-07-09');
    expect(r.modelUsageTrendPct).toBeCloseTo(10, 5);
    expect(r.modelUsageLatestTokens).toBe(110);
    expect(r.modelUsageAsOf).toBe('2026-07-08');
  });

  it('最新一天为今天(UTC)视为不完整数据丢弃', () => {
    const totals = dailyTokens(36, i => (i < 28 ? 100 : 110), '2026-07-09');
    const r = calcUsageTrend(totals, 7, 28, '2026-07-09');
    expect(r.modelUsageAsOf).toBe('2026-07-08');
    expect(r.modelUsageTrendPct).toBeCloseTo(10, 5);
  });

  it('完整天数不足 → 全 null', () => {
    const totals = dailyTokens(30, () => 100);
    expect(calcUsageTrend(totals, 7, 28, '2026-07-09').modelUsageTrendPct).toBe(null);
  });
});

describe('calcCapexYoY', () => {
  // capex 为现金流出（负值）；从 2026Q2 往前生成真实降序日历季末（连续性校验按日历季解析）
  const QENDS = ['03-31', '06-30', '09-30', '12-31'];
  const q = vals => vals.map((v, i) => {
    const totalQ = (2026 * 4 + 1) - i; // 2026Q2 起
    return { date: `${Math.floor(totalQ / 4)}-${QENDS[totalQ % 4]}`, capitalExpenditure: v };
  });

  it('滚动4季 vs 前4季，用绝对值口径', () => {
    // 最近4季每季-110（TTM=440），前4季每季-100（TTM=400）→ +10%
    const quarters = { MSFT: q([-110, -110, -110, -110, -100, -100, -100, -100]) };
    const r = calcCapexYoY(quarters);
    expect(r.capexYoY).toBeCloseTo(10, 5);
    expect(r.capexTtm).toBe(440);
    expect(r.capexPrevTtm).toBe(400);
  });

  it('不足8季度的公司剔除，两期口径一致', () => {
    const quarters = {
      MSFT: q([-110, -110, -110, -110, -100, -100, -100, -100]),
      AMZN: q([-999, -999, -999]), // 只有3季 → 整体剔除
    };
    expect(calcCapexYoY(quarters).capexYoY).toBeCloseTo(10, 5);
  });

  it('全部公司数据不足 → 全 null', () => {
    expect(calcCapexYoY({ MSFT: q([-100, -100]) })).toEqual({ capexYoY: null, capexTtm: null, capexPrevTtm: null });
  });

  it('季度序列中段缺口（换XBRL标签跳季）→ 该公司剔除，不产出错季拼接的假同比', () => {
    // 造中段缺 2025Q1/2024Q4 的序列：位置切片会把错季拼进 prevTtm 产出看似合理的错误数字
    const gapped = [
      { date: '2026-06-30', capitalExpenditure: -100 }, // 2026Q2
      { date: '2026-03-31', capitalExpenditure: -100 }, // 2026Q1
      { date: '2025-12-31', capitalExpenditure: -100 }, // 2025Q4
      { date: '2025-09-30', capitalExpenditure: -100 }, // 2025Q3
      { date: '2025-06-30', capitalExpenditure: -100 }, // 2025Q2
      // 跳过 2025Q1 与 2024Q4
      { date: '2024-09-30', capitalExpenditure: -100 }, // 2024Q3
      { date: '2024-06-30', capitalExpenditure: -100 }, // 2024Q2
      { date: '2024-03-31', capitalExpenditure: -100 }, // 2024Q1
    ];
    expect(calcCapexYoY({ MSFT: gapped })).toEqual({ capexYoY: null, capexTtm: null, capexPrevTtm: null });
  });

  it('最新季度过期（>400天，如换XBRL标签致数据冻结）→ 该公司剔除', () => {
    const dated = (latestEnd, vals) => vals.map((v, i) => {
      const d = new Date(latestEnd);
      d.setMonth(d.getMonth() - i * 3); // 每季往前3个月
      return { date: d.toISOString().slice(0, 10), capitalExpenditure: v };
    });
    const quarters = {
      FRESH: dated('2026-06-30', [-110, -110, -110, -110, -100, -100, -100, -100]),
      STALE: dated('2024-01-31', [-999, -999, -999, -999, -1, -1, -1, -1]), // 最新季>400天前 → 剔除
    };
    const r = calcCapexYoY(quarters);
    expect(r.capexYoY).toBeCloseTo(10, 5); // 只算 FRESH，STALE 不污染
    expect(r.capexTtm).toBe(440);
  });
});

describe('calcCapexQuarterYoY', () => {
  // 从最近季度末往前按季生成降序序列（真实日历季度末日期）
  const QUARTER_ENDS = ['03-31', '06-30', '09-30', '12-31'];
  const dated = (latestEnd, vals) => vals.map((v, i) => {
    const [y, m] = latestEnd.split('-').map(Number);
    const qi = Math.ceil(m / 3) - 1; // 最新季的季度序号(0-3)
    const totalQ = (y * 4 + qi) - i;
    return { date: `${Math.floor(totalQ / 4)}-${QUARTER_ENDS[totalQ % 4]}`, capitalExpenditure: v };
  });

  // 128号：日期锚定到"最近一个已结束的季度末"，不再写死 2026 日期——否则 400 天新鲜度到期后整组用例集体失败
  const latestQ = (() => {
    const now = new Date();
    const ends = [[2, 31], [5, 30], [8, 30], [11, 31]]; // 0-based month, day
    for (let y = now.getUTCFullYear(); y >= now.getUTCFullYear() - 1; y--) {
      for (let k = ends.length - 1; k >= 0; k--) {
        const e = new Date(Date.UTC(y, ends[k][0], ends[k][1]));
        if (e.getTime() <= now.getTime()) return e.toISOString().slice(0, 10);
      }
    }
  })();
  const qAgo = n => {
    const [y, m] = latestQ.split('-').map(Number);
    const totalQ = (y * 4 + (Math.ceil(m / 3) - 1)) - n;
    return `${Math.floor(totalQ / 4)}-${QUARTER_ENDS[totalQ % 4]}`;
  };
  const Q0 = latestQ, Q1 = qAgo(1), Q4 = qAgo(4);
  // 跨年边界用例要求"最新季是 Q1（3 月 31 日）"：取最近一个 3 月 31 日（最旧也在 400 天内）
  const marchQ = (() => {
    const now = new Date();
    const y = now.getUTCFullYear();
    const e = new Date(Date.UTC(y, 2, 31));
    return (e <= now ? e : new Date(Date.UTC(y - 1, 2, 31))).toISOString().slice(0, 10);
  })();

  it('最新单季 vs 去年同季，绝对值口径', () => {
    // 最新季(2026Q2)合计-120，去年同季(2025Q2)-100 → +20%
    const quarters = { MSFT: dated(Q0, [-120, -110, -110, -110, -100, -100, -100, -100]) };
    const r = calcCapexQuarterYoY(quarters);
    expect(r.capexQtrYoY).toBeCloseTo(20, 5);
    expect(r.capexQtrSum).toBe(120);
    expect(r.capexQtrPrevYearSum).toBe(100);
    expect(r.capexQtrEnd).toBe(Q0);
  });

  it('错季对齐：一家已出新季而另一家未出 → 取共同最近季，不混算', () => {
    const quarters = {
      // MSFT 已出 2026Q2：单季-200；其 2026Q1=-130，2025Q1=-100
      MSFT: dated(Q0, [-200, -130, -110, -110, -110, -100, -100, -100, -100]),
      // AMZN 最新只到 2026Q1：单季-90，2025Q1=-60
      AMZN: dated(Q1, [-90, -80, -80, -80, -60, -60, -60, -60]),
    };
    const r = calcCapexQuarterYoY(quarters);
    // 共同季=AMZN 最新季 Q1：(130+90)/(100+60)-1 = +37.5%，MSFT 的新一季不参与
    expect(r.capexQtrYoY).toBeCloseTo(37.5, 5);
    expect(r.capexQtrEnd).toBe(Q1);
  });

  it('某公司缺去年同季 → 该公司从两期同时剔除', () => {
    const quarters = {
      MSFT: dated(Q0, [-120, -110, -110, -110, -100, -100, -100, -100]),
      // 合格线是8季，但这家的序列里恰好缺2025Q2桶（模拟标签切换致断档）：
      // 从2026Q2往前连续8季应含2025Q2，这里手工去掉该季再补一条更早的凑足8条
      META: [
        ...dated(Q0, [-500, -50, -50, -50]).filter(q => true),
        ...dated(qAgo(6), [-40, -40, -40, -40]),
      ],
    };
    const r = calcCapexQuarterYoY(quarters);
    // META 的桶里没有 2025Q2（序列从2026Q2..2025Q3 + 2024Q4..2024Q1）→ 整体剔除
    expect(r.capexQtrYoY).toBeCloseTo(20, 5);
    expect(r.capexQtrSum).toBe(120);
  });

  it('全部公司不合格 → 全 null', () => {
    const r = calcCapexQuarterYoY({ MSFT: dated(Q0, [-100, -100]) });
    expect(r).toEqual({ capexQtrYoY: null, capexQtrSum: null, capexQtrPrevYearSum: null, capexQtrEnd: null, capexQtrPrevQtrYoY: null });
  });

  it('口径与TTM一致：过期公司同样剔除', () => {
    const quarters = {
      FRESH: dated(Q0, [-120, -110, -110, -110, -100, -100, -100, -100]),
      STALE: dated(qAgo(8), [-999, -999, -999, -999, -1, -1, -1, -1]),
    };
    expect(calcCapexQuarterYoY(quarters).capexQtrYoY).toBeCloseTo(20, 5);
  });

  it('capexQtrPrevQtrYoY：前一季同比同口径回算（N2连续性输入）', () => {
    // 2026Q2: 120/100-1=+20%；2026Q1: 110/95-1≈+15.79%（需要9季数据覆盖 2025Q1）
    const quarters = { MSFT: dated(Q0, [-120, -110, -110, -110, -100, -95, -100, -100, -100]) };
    const r = calcCapexQuarterYoY(quarters);
    expect(r.capexQtrYoY).toBeCloseTo(20, 5);
    expect(r.capexQtrPrevQtrYoY).toBeCloseTo((110 / 95 - 1) * 100, 5);
  });

  it('capexQtrPrevQtrYoY 跨年边界：共同最新季为Q1时前一季是去年Q4', () => {
    // 2026Q1: 110/95-1；2025Q4: 105/90-1（去年同季=2024Q4，需10季覆盖）
    const quarters = { MSFT: dated(marchQ, [-110, -105, -100, -100, -95, -90, -100, -100, -100, -100]) };
    const r = calcCapexQuarterYoY(quarters);
    expect(r.capexQtrEnd).toBe(marchQ);
    expect(r.capexQtrYoY).toBeCloseTo((110 / 95 - 1) * 100, 5);
    expect(r.capexQtrPrevQtrYoY).toBeCloseTo((105 / 90 - 1) * 100, 5);
  });

  it('前一季数据不足 → capexQtrPrevQtrYoY 为 null，主值不受影响', () => {
    // 序列断档缺 2025Q1（前一季2026Q1的去年同季）：主值(2026Q2 vs 2025Q2)可算，prevQtr 退 null
    const quarters = { MSFT: [
      ...dated(Q0, [-120, -110, -110, -110, -100]), // 2026Q2..2025Q2
      ...dated(qAgo(6), [-100, -100, -100]),             // 2024Q4..2024Q2（跳过2025Q1）
    ] };
    const r = calcCapexQuarterYoY(quarters);
    expect(r.capexQtrYoY).toBeCloseTo(20, 5);
    expect(r.capexQtrPrevQtrYoY).toBe(null);
  });

  it('SPCX 场景：只有最新季+去年同季两个季度桶也进单季合计（2026-12-27 纳入判定）', () => {
    const quarters = {
      MSFT: dated(Q0, [-120, -110, -110, -110, -100, -100, -100, -100]),
      // SpaceX 上市后 EDGAR 目前只能派生 2026Q2 与 2025Q2 两个季度桶（中间季度缺披露）
      SPCX: [
        { date: Q0, capitalExpenditure: -60 },
        { date: Q4, capitalExpenditure: -30 },
      ],
    };
    const r = calcCapexQuarterYoY(quarters);
    expect(r.capexQtrYoY).toBeCloseTo((180 / 130 - 1) * 100, 5); // (120+60)/(100+30)
    expect(r.capexQtrSum).toBe(180);
    expect(r.capexQtrPrevYearSum).toBe(130);
    // 前一季（2026Q1）SPCX 没有数据 → 只用 MSFT 同口径回算，不混口径
    expect(r.capexQtrPrevQtrYoY).toBeCloseTo((110 / 100 - 1) * 100, 5);
  });

  it('128b号：单季资格默认 ≥8 季，只有白名单 SPCX 放宽到 ≥2 季', () => {
    const quarters = {
      MSFT: dated(Q0, [-120, -110, -110, -110, -100, -100, -100, -100]),
      AMZN: [{ date: Q0, capitalExpenditure: -999 }, { date: Q4, capitalExpenditure: -1 }], // 只有2季且不在白名单 → 剔除
    };
    const r = calcCapexQuarterYoY(quarters);
    expect(r.capexQtrSum).toBe(120);
    expect(r.capexQtrYoY).toBeCloseTo(20, 5);
  });

  it('128b号：共同季取多数（严格过半）已申报的最新季——晚申报的 SPCX 不再拖住其余四家', () => {
    const four = [-120, -110, -110, -110, -100, -100, -100, -100];
    const quarters = {
      MSFT: dated(Q0, four), AMZN: dated(Q0, four), GOOGL: dated(Q0, four), META: dated(Q0, four),
      SPCX: [{ date: Q1, capitalExpenditure: -60 }, { date: qAgo(5), capitalExpenditure: -30 }],
    };
    const r = calcCapexQuarterYoY(quarters);
    expect(r.capexQtrEnd).toBe(Q0);
    expect(r.capexQtrSum).toBe(480); // 四家新季；SPCX 缺 Q0 两期同剔
    expect(r.capexQtrYoY).toBeCloseTo(20, 5);
  });

  it('128b号：只有少数公司出新季时仍停在多数已披露的旧季', () => {
    const quarters = {
      MSFT: dated(Q0, [-200, -130, -110, -110, -110, -100, -100, -100]),
      AMZN: dated(Q0, [-200, -90, -80, -80, -80, -60, -60, -60]),
      GOOGL: dated(Q1, [-90, -80, -80, -80, -60, -60, -60, -60]),
      META: dated(Q1, [-90, -80, -80, -80, -60, -60, -60, -60]),
    };
    const r = calcCapexQuarterYoY(quarters);
    // Q0 只有 2/4 家（需 3 家）→ 共同季回落到 Q1，四家都有 Q1
    expect(r.capexQtrEnd).toBe(Q1);
    expect(r.capexQtrYoY).toBeCloseTo(((130 + 90 + 90 + 90) / (100 + 60 + 60 + 60) - 1) * 100, 5);
  });

  it('TTM 口径不受影响：不足8季的公司仍被剔除', () => {
    const quarters = {
      MSFT: dated(Q0, [-120, -110, -110, -110, -100, -100, -100, -100]),
      SPCX: [
        { date: Q0, capitalExpenditure: -60 },
        { date: Q4, capitalExpenditure: -30 },
      ],
    };
    expect(calcCapexYoY(quarters).capexYoY).toBeCloseTo((450 / 400 - 1) * 100, 5); // 只有 MSFT 的 8 季（若混入 SPCX 会是 510/430≈+18.6%）
  });
});

// SEC XBRL facts → 离散季度值（10-Q 现金流按财年累计披露，需相邻相减）
describe('deriveQuarterlyCapex', () => {
  // 一个财年的 YTD 链：Q1(3月)、6月累计、9月累计、10-K 全年
  const ytdChain = (startYear, q1, h1, m9, fy) => [
    { start: `${startYear}-01-01`, end: `${startYear}-03-31`, val: q1, form: '10-Q' },
    { start: `${startYear}-01-01`, end: `${startYear}-06-30`, val: h1, form: '10-Q' },
    { start: `${startYear}-01-01`, end: `${startYear}-09-30`, val: m9, form: '10-Q' },
    { start: `${startYear}-01-01`, end: `${startYear}-12-31`, val: fy, form: '10-K' },
  ];

  it('YTD 累计链相减得出4个单季值', () => {
    const quarters = deriveQuarterlyCapex(ytdChain(2025, 100, 220, 350, 500));
    expect(quarters).toEqual([
      { date: '2025-12-31', capitalExpenditure: 150 },
      { date: '2025-09-30', capitalExpenditure: 130 },
      { date: '2025-06-30', capitalExpenditure: 120 },
      { date: '2025-03-31', capitalExpenditure: 100 },
    ]);
  });

  it('units.USD 为空对象（EDGAR companyconcept 对 BE 的实测形状）→ 空数组不抛', () => {
    expect(deriveQuarterlyCapex({})).toEqual([]);
    expect(deriveQuarterlyCapex(null)).toEqual([]);
  });

  it('独立单季 fact 与 YTD 推导结果按季度末去重（后者覆盖）', () => {
    const facts = [
      ...ytdChain(2025, 100, 220, 350, 500),
      // MSFT 风格：同时披露独立单季值
      { start: '2025-04-01', end: '2025-06-30', val: 120, form: '10-Q' },
    ];
    const quarters = deriveQuarterlyCapex(facts);
    expect(quarters).toHaveLength(4);
    expect(quarters.find(x => x.date === '2025-06-30').capitalExpenditure).toBe(120);
  });

  it('同期重复 fact 按 filed 日期取最新（修正案乱序排列也不被旧值覆盖）', () => {
    // EDGAR 数组顺序不保证 filed 先后；10-Q/A 修正 fact 可能排在原申报之前
    const facts = [
      { start: '2025-04-01', end: '2025-06-30', val: 200, form: '10-Q/A', filed: '2025-11-01' }, // 修正后（新）
      { start: '2025-04-01', end: '2025-06-30', val: 120, form: '10-Q', filed: '2025-07-20' },   // 原申报（旧），数组中反而在后
    ];
    const quarters = deriveQuarterlyCapex(facts);
    expect(quarters.find(x => x.date === '2025-06-30').capitalExpenditure).toBe(200);
  });

  it('缺 Q1 时半年累计不会被误当单季（时长超120天跳过）', () => {
    const facts = [
      { start: '2025-01-01', end: '2025-06-30', val: 220, form: '10-Q' },
      { start: '2025-01-01', end: '2025-09-30', val: 350, form: '10-Q' },
    ];
    const quarters = deriveQuarterlyCapex(facts);
    expect(quarters).toEqual([{ date: '2025-09-30', capitalExpenditure: 130 }]);
  });

  it('非 10-Q/10-K 表单与无效值被过滤', () => {
    const facts = [
      { start: '2025-01-01', end: '2025-03-31', val: 100, form: '8-K' },
      { start: '2025-01-01', end: '2025-03-31', form: '10-Q' }, // 无 val
    ];
    expect(deriveQuarterlyCapex(facts)).toEqual([]);
    expect(deriveQuarterlyCapex(null)).toEqual([]);
  });
});

describe('calcStageRelReturns / rankStages', () => {
  const bars = closes => closes.map((c, i) => ({ date: `2024-01-0${i + 1}`, close: c }));
  const bench = bars([100, 100]); // SPY 0%

  it('等权平均；无效标的剔除；全无效环节 → null', () => {
    const baskets = { chip: ['NVDA', 'AMD'], power: ['BE'] };
    const barsBySymbol = new Map([
      ['NVDA', bars([100, 120])], // +20%
      ['AMD', bars([100, 110])],  // +10%
      ['BE', null],               // 拉取失败
    ]);
    const metrics = calcStageRelReturns(baskets, barsBySymbol, bench);
    expect(metrics.find(s => s.key === 'chip').relReturnPct).toBeCloseTo(15, 5);
    expect(metrics.find(s => s.key === 'chip').validTickerCount).toBe(2);
    expect(metrics.find(s => s.key === 'power').relReturnPct).toBe(null);
  });

  it('排名降序，第1名为自动卡点', () => {
    const metrics = [
      { key: 'cloud', relReturnPct: 2, validTickerCount: 5 },
      { key: 'chip', relReturnPct: 8, validTickerCount: 5 },
      { key: 'memory', relReturnPct: -3, validTickerCount: 7 },
    ];
    const { stages, autoBottleneck } = rankStages(metrics, 3);
    expect(autoBottleneck).toBe('chip');
    expect(stages.find(s => s.key === 'chip').rank).toBe(1);
    expect(stages.find(s => s.key === 'cloud').rank).toBe(2);
    expect(stages.find(s => s.key === 'memory').rank).toBe(3);
  });

  it('有效环节不足 minStages → 不给自动卡点', () => {
    const metrics = [
      { key: 'chip', relReturnPct: 8, validTickerCount: 5 },
      { key: 'cloud', relReturnPct: null, validTickerCount: 0 },
    ];
    const { autoBottleneck, stages } = rankStages(metrics, 3);
    expect(autoBottleneck).toBe(null);
    expect(stages.find(s => s.key === 'chip').rank).toBe(1); // 排名仍展示
    expect(stages.find(s => s.key === 'cloud').rank).toBe(null);
  });
});

describe('fetchAiChainData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.OPENROUTER_API_KEY = 'test-or-key';
    chainCfg.YAHOO_CALL_DELAY_MS = 0; // 测试不等真实节流间隔
    // 防止 market-data 回退层缓存跨用例串数据 / 备用源key污染
    clearMarketDataCache();
    delete process.env.TIINGO_API_KEY;
    delete process.env.TWELVEDATA_API_KEY;
  });

  const flatBars = [{ date: '2024-01-01', close: 100 }, { date: '2024-01-02', close: 100 }];
  const upBars = [{ date: '2024-01-01', close: 100 }, { date: '2024-01-02', close: 110 }];
  const orRows = (() => {
    // 56个完整天（窗口2026-07-17改为28v28），前28天100、近28天110（相对昨天为止）→ +10%
    const rows = [];
    for (let i = 0; i < 56; i++) {
      const date = new Date(Date.now() - (56 - i) * 86400000).toISOString().slice(0, 10);
      rows.push({ date, model_permaslug: 'a/x', total_tokens: String(i < 28 ? 100 : 110) });
    }
    return rows;
  })();
  // SEC EDGAR facts：两个财年的 YTD 链，每季110/100 → TTM 440 vs 400 → +10%
  const edgarFacts = [
    { start: '2025-01-01', end: '2025-03-31', val: 100, form: '10-Q' },
    { start: '2025-01-01', end: '2025-06-30', val: 200, form: '10-Q' },
    { start: '2025-01-01', end: '2025-09-30', val: 300, form: '10-Q' },
    { start: '2025-01-01', end: '2025-12-31', val: 400, form: '10-K' },
    { start: '2026-01-01', end: '2026-03-31', val: 110, form: '10-Q' },
    { start: '2026-01-01', end: '2026-06-30', val: 220, form: '10-Q' },
    { start: '2026-01-01', end: '2026-09-30', val: 330, form: '10-Q' },
    { start: '2026-01-01', end: '2026-12-31', val: 440, form: '10-K' },
  ];

  // axios 按 URL 分发：sec.gov → EDGAR capex；financialmodelingprep → FMP备源；其余（openrouter）→ 调用量数据
  function mockAxiosByHost({ edgar = { data: { units: { USD: edgarFacts } } }, openrouter = { data: { data: null } }, fmp = new Error('no fmp mock') } = {}) {
    axios.get.mockImplementation(url => {
      if (url.includes('sec.gov')) {
        return edgar instanceof Error ? Promise.reject(edgar) : Promise.resolve(edgar);
      }
      if (url.includes('financialmodelingprep')) {
        return fmp instanceof Error ? Promise.reject(fmp) : Promise.resolve(fmp);
      }
      return openrouter instanceof Error ? Promise.reject(openrouter) : Promise.resolve(openrouter);
    });
  }

  it('正常返回：排名+卡点+调用量+资本开支', async () => {
    yahooFinance.historical.mockImplementation(sym =>
      Promise.resolve(sym === 'NVDA' ? upBars : flatBars));
    mockAxiosByHost({ openrouter: { data: { data: orRows } } });

    const d = await fetchAiChainData();
    expect(d.autoBottleneck).toBe('chip'); // NVDA +10% 拉高 chip 环节
    expect(d.stages.find(s => s.key === 'chip').rank).toBe(1);
    expect(d.stages.find(s => s.key === 'model').validTickerCount).toBe(4); // ANT / SPCX / META / GOOGL
    expect(d.modelUsageTrendPct).toBeCloseTo(10, 5);
    expect(d.capexYoY).toBeCloseTo(10, 5);
  });

  it('Yahoo 全挂：排名 null，EDGAR资本开支与调用量仍有值', async () => {
    yahooFinance.historical.mockRejectedValue(new Error('429'));
    mockAxiosByHost({ openrouter: { data: { data: orRows } } });

    const d = await fetchAiChainData();
    expect(d.autoBottleneck).toBe(null);
    expect(d.capexYoY).toBeCloseTo(10, 5); // capex 走 EDGAR，不受 Yahoo 影响
    expect(d.modelUsageTrendPct).toBeCloseTo(10, 5);
  });

  it('EDGAR 挂：资本开支 null，排名与调用量不受影响', async () => {
    yahooFinance.historical.mockResolvedValue(flatBars);
    mockAxiosByHost({ edgar: new Error('503'), openrouter: { data: { data: orRows } } });

    const d = await fetchAiChainData();
    expect(d.capexYoY).toBe(null);
    expect(d.modelUsageTrendPct).toBeCloseTo(10, 5);
  });

  it('EDGAR 挂但 FMP 备源可用：capex 从 FMP 恢复（双源冗余）', async () => {
    process.env.FMP_API_KEY = 'test-fmp-key';
    yahooFinance.historical.mockResolvedValue(flatBars);
    // FMP 现金流：离散单季值、capex 为负（现金流出）——与 EDGAR 派生的正值同经 Math.abs 归一
    const fmpRows = [
      { date: '2026-12-31', capitalExpenditure: -110 }, { date: '2026-09-30', capitalExpenditure: -110 },
      { date: '2026-06-30', capitalExpenditure: -110 }, { date: '2026-03-31', capitalExpenditure: -110 },
      { date: '2025-12-31', capitalExpenditure: -100 }, { date: '2025-09-30', capitalExpenditure: -100 },
      { date: '2025-06-30', capitalExpenditure: -100 }, { date: '2025-03-31', capitalExpenditure: -100 },
    ];
    mockAxiosByHost({ edgar: new Error('503'), fmp: { data: fmpRows }, openrouter: { data: { data: orRows } } });

    const d = await fetchAiChainData();
    expect(d.capexYoY).toBeCloseTo(10, 5); // TTM 440 vs 400 → +10%，与 EDGAR 口径一致
    delete process.env.FMP_API_KEY;
  });

  it('OpenRouter 响应异常：调用量 null，资本开支不受影响', async () => {
    yahooFinance.historical.mockResolvedValue(flatBars);
    mockAxiosByHost({ openrouter: { data: { unexpected: true } } });

    const d = await fetchAiChainData();
    expect(d.modelUsageTrendPct).toBe(null);
    expect(d.capexYoY).toBeCloseTo(10, 5);
  });

  it('无 OPENROUTER_API_KEY：调用量 null 且不请求 openrouter，不抛错', async () => {
    delete process.env.OPENROUTER_API_KEY;
    yahooFinance.historical.mockResolvedValue(flatBars);
    mockAxiosByHost();

    const d = await fetchAiChainData();
    expect(d.modelUsageTrendPct).toBe(null);
    expect(axios.get.mock.calls.every(c => c[0].includes('sec.gov'))).toBe(true);
  });
});

describe('云厂商资本开支判定名单（2026-12-27 SpaceX 纳入）', () => {
  it('HYPERSCALER_CIK 含 SPCX；观察名单已取消', () => {
    expect(chainCfg.HYPERSCALER_CIK.SPCX).toMatchObject({ cik: '0001181412', concept: 'PaymentsToAcquirePropertyPlantAndEquipment' });
    expect(Object.keys(chainCfg.HYPERSCALER_CIK)).toEqual(['MSFT', 'AMZN', 'GOOGL', 'META', 'SPCX']);
    expect(chainCfg.WATCH_CAPEX_CIK).toBeUndefined();
  });
});
