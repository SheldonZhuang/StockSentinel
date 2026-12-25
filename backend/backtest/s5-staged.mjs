// S5「分档再入场」回测（2026-12-25，仅评估，不改线上判定）
// 动机：30 天降档确认期拦假信号的有效性已回测确认，但等待期满 10 天仍可能错过 V 型底。
// 方案：defense 等待降档期间，待确认满 T1 天 + SPX 在 10 月 SMA 上方 + 无新增收紧维度时，
//       先投入 1/3 储备；确认期满（正式离开 defense）再投入剩余储备。
// 口径与 s5-daily.mjs 相同：日度重放（O1 油价护栏默认）+ 合成 TQQQ 日线 + 月度现金流 XIRR。
// 运行：node backend/backtest/s5-staged.mjs
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { loadDailyData, runDailyReplay } from './daily-replay.mjs';
import { dcaStats } from './dca-schemes.mjs';
import { synthDailyCustom, loadQqqBars } from './tqqq-schemes.mjs';
import { dailyPathExtremes, simulateS5Daily, buildS5Days } from './s5-daily.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config();
dotenv.config({ path: path.join(__dirname, '../.env') });

const S5_START = '2000-01-01';
const S5_END = '2026-06-30';
const dayDiff = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const f1 = v => (v === null || v === undefined || isNaN(v) ? '—' : v.toFixed(1));
const severity = s => ({ attack: 0, neutral: 1, reduce: 2, defense: 3 })[s] ?? 1;

/** recs + 合成 TQQQ 日线 → 带 pending / 趋势 / 收紧维度信息的日序列 */
export function buildStagedDays(recs, tqqqBars) {
  const days = [];
  let pi = -1;
  recs.forEach((r, i) => {
    while (pi + 1 < tqqqBars.length && tqqqBars[pi + 1].date <= r.date) pi++;
    if (pi < 0) throw new Error(`合成TQQQ 无 ${r.date} 前的收盘`);
    const isMonthEnd = i === recs.length - 1 || recs[i + 1].date.slice(0, 7) !== r.date.slice(0, 7);
    const tightDims = ['monetary', 'fiscal', 'admin', 'aiSupply'].filter(k => r[k] === 'tight');
    days.push({
      date: r.date, px: tqqqBars[pi].close, tier: r.final, rate: r.metrics.rate ?? 0, isMonthEnd,
      trigger: r.sahmLockActive ? '萨姆锁' : r.reactiveLockActive ? '应对式锁' : '决策树共振',
      pendingSince: r.pendingSince || null, pendingCandidate: r.pendingCandidate || null,
      spxAboveSma10: r.metrics.spxAboveSma10 === true,
      tightKey: tightDims.sort().join(','),
    });
  });
  return days;
}

/**
 * S5a + 分档再入场：在 simulateS5Daily 的状态机上增加「等待期部分买回」。
 * @param {Array} days - buildStagedDays 输出
 * @param {Object} opts - { execLagDays=0, stagedDays=10, stagedFraction=1/3 }
 */
export function simulateS5Staged(days, C = 1, { execLagDays = 0, stagedDays = 10, stagedFraction = 1 / 3 } = {}) {
  let tqqqU = 0, reserve = 0, invested = 0, prevV = null;
  let openEp = null; // { signalDate, trigger, sellDate, sellPx, lots:[{date,px,amount}], stagedDone }
  const pending = [];
  const episodes = [], dailyPoints = [], monthPoints = [];
  const yearFactors = new Map();
  let sells = 0, buys = 0, missedMonthEnds = 0, partialTrades = 0;
  let stagedCtx = null; // { pendingSince, startTightKey }

  days.forEach((d, i) => {
    if (i > 0) reserve *= 1 + ((days[i - 1].rate ?? 0) / 100) / 252;

    if (i > 0) {
      const t = d.tier, pt = days[i - 1].tier;
      if (t === 'defense' && pt !== 'defense') {
        pending.push({ execIdx: i + execLagDays, type: 'sell', signalDate: d.date, trigger: d.trigger });
      } else if (t !== 'defense' && pt === 'defense') {
        pending.push({ execIdx: i + execLagDays, type: 'buyback', signalDate: d.date });
      }
    }

    for (let k = 0; k < pending.length; k++) {
      const a = pending[k];
      if (a.execIdx > i) continue;
      pending.splice(k--, 1);
      if (a.type === 'sell') {
        const proceeds = tqqqU * d.px;
        if (proceeds > 0) {
          reserve += proceeds; tqqqU = 0; sells++;
          openEp = { signalDate: a.signalDate, trigger: a.trigger, sellDate: d.date, sellPx: d.px, lots: [], stagedDone: false };
          stagedCtx = null;
        }
      } else {
        if (reserve > 0) {
          openEp?.lots.push({ date: d.date, px: d.px, amount: reserve });
          tqqqU += reserve / d.px; reserve = 0; buys++;
        }
        if (openEp) {
          const lots = openEp.lots.filter(l => l.amount > 0);
          const totalAmt = lots.reduce((s, l) => s + l.amount, 0);
          const avgPx = totalAmt > 0 ? totalAmt / lots.reduce((s, l) => s + l.amount / l.px, 0) : d.px;
          episodes.push({
            signalDate: openEp.signalDate, trigger: openEp.trigger,
            sellDate: openEp.sellDate, sellPx: openEp.sellPx,
            buyDate: d.date, buyPx: avgPx,
            partialDate: openEp.lots.length > 1 ? openEp.lots[0].date : null,
            tqqqChangePct: (avgPx / openEp.sellPx - 1) * 100,
            waitDays: dayDiff(openEp.sellDate, d.date),
          });
          openEp = null;
        }
      }
    }

    // 分档再入场：等待确认降档（defense 仍生效）满 stagedDays 天、趋势在 10 月 SMA 上方、无新增收紧维度
    if (openEp && !openEp.stagedDone && d.tier === 'defense' && d.pendingSince
        && d.pendingCandidate && severity(d.pendingCandidate) < severity('defense')) {
      if (!stagedCtx || stagedCtx.pendingSince !== d.pendingSince) {
        stagedCtx = { pendingSince: d.pendingSince, startTightKey: d.tightKey };
      }
      const age = dayDiff(stagedCtx.pendingSince, d.date);
      const isSubset = d.tightKey.split(',').filter(Boolean).every(x => stagedCtx.startTightKey.split(',').includes(x));
      if (age >= stagedDays && d.spxAboveSma10 && isSubset && reserve > 0) {
        const amt = reserve * stagedFraction;
        openEp.lots.push({ date: d.date, px: d.px, amount: amt });
        tqqqU += amt / d.px; reserve -= amt; buys++; partialTrades++;
        openEp.stagedDone = true;
        openEp.partialDate = d.date;
      }
    }

    // 月末新钱（同 S5a：买回待执行时储备留给买回日）
    let contribution = 0;
    if (d.isMonthEnd) {
      invested += C; contribution = C;
      const isBuyTier = d.tier === 'attack' || d.tier === 'neutral';
      const buybackQueued = openEp !== null || pending.some(a => a.type === 'buyback');
      if (isBuyTier && !buybackQueued) {
        const amt = C + reserve; tqqqU += amt / d.px; reserve = 0; buys++;
      } else {
        reserve += C;
        if (!isBuyTier) missedMonthEnds++;
      }
    }

    const v = tqqqU * d.px + reserve;
    if (prevV !== null && prevV > 0) {
      const y = d.date.slice(0, 4);
      yearFactors.set(y, (yearFactors.get(y) ?? 1) * ((v - contribution) / prevV));
    }
    prevV = v;
    dailyPoints.push({ date: d.date, value: v, invested });
    if (d.isMonthEnd) monthPoints.push({ month: d.date.slice(0, 7), value: v, invested });
  });

  if (openEp) {
    const last = days[days.length - 1];
    episodes.push({
      signalDate: openEp.signalDate, trigger: openEp.trigger,
      sellDate: openEp.sellDate, sellPx: openEp.sellPx,
      buyDate: null, buyPx: last.px,
      partialDate: openEp.partialDate || null,
      tqqqChangePct: (last.px / openEp.sellPx - 1) * 100,
      waitDays: dayDiff(openEp.sellDate, last.date),
    });
  }
  return { dailyPoints, monthPoints, episodes, yearFactors, trades: { sells, buys, partialTrades }, missedMonthEnds };
}

function rowFor(name, run) {
  const s = dcaStats(run.monthPoints.map(p => ({ month: p.month, value: p.value, invested: p.invested })));
  const ext = dailyPathExtremes(run.dailyPoints);
  const falseEp = run.episodes.filter(e => e.tqqqChangePct > 0);
  const y = yr => run.yearFactors.has(yr) ? f1((run.yearFactors.get(yr) - 1) * 100) + '%' : '—';
  return {
    方案: name,
    XIRR: f1(s.xirrPct) + '%',
    '最大浮亏(日度)': f1(ext.minValueToInvestedPct) + '%',
    市值回撤: f1(ext.valueMddPct) + '%',
    往返: run.episodes.length,
    假信号: falseEp.length,
    部分买回: run.trades.partialTrades,
    '2008年': y('2008'), '2020年': y('2020'), '2022年': y('2022'), '2026年': y('2026'),
    xirr: s.xirrPct,
  };
}

async function main() {
  const { D, DD } = await loadDailyData();
  const recs = runDailyReplay(DD).filter(r => r.date >= S5_START && r.date <= S5_END);
  const qqqBars = await loadQqqBars();
  const rateOfDate = d => (D.rateMap?.get?.(d.slice(0, 7)) ?? 0);
  const tqqqDaily = synthDailyCustom(qqqBars, rateOfDate, { beta: 3, ffrMult: -2, erPct: 0.86 });
  const stagedDays = buildStagedDays(recs, tqqqDaily);

  const base = simulateS5Daily(buildS5Days(recs, tqqqDaily), 1);
  const rows = [rowFor('基线 30 天固定（现行）', base)];
  const variants = [
    [7, 1 / 3], [10, 1 / 3], [14, 1 / 3], [20, 1 / 3], [10, 1 / 2],
  ];
  const runs = new Map();
  for (const [t1, frac] of variants) {
    const run = simulateS5Staged(stagedDays, 1, { stagedDays: t1, stagedFraction: frac });
    runs.set(`${t1}d-${frac === 1 / 2 ? '1/2' : '1/3'}`, run);
    rows.push(rowFor(`等待 ${t1} 天先投 ${frac === 1 / 2 ? '1/2' : '1/3'} 储备`, run));
  }
  console.log('\n═════ S5 分档再入场回测（2000-01 ~ 2026-06，日度档位 + 合成 TQQQ）═════');
  console.table(rows.map(({ xirr, ...rest }) => rest));
  const b = rows[0];
  console.log('\n差分（相对基线）：');
  for (const r of rows.slice(1)) {
    console.log(`  ${r.方案}: XIRR ${(r.xirr - b.xirr).toFixed(2)}pp；最大浮亏 ${r['最大浮亏(日度)']}（基线 ${b['最大浮亏(日度)']}）；2008 ${r['2008年']}（基线 ${b['2008年']}）；2022 ${r['2022年']}（基线 ${b['2022年']}）`);
  }
  for (const key of ['10d-1/3', '20d-1/3']) {
    const rv = runs.get(key);
    if (!rv) continue;
    console.log(`\n----- ${key}：发生部分买回的往返 -----`);
    console.table(base.episodes.map(e => {
      const v = rv.episodes.find(x => x.sellDate === e.sellDate);
      return {
        卖出日: e.sellDate, 基线买回: e.buyDate ?? '未买回', 基线等待: e.waitDays,
        分档部分买回: v?.partialDate || '—', 分档最终买回: v?.buyDate ?? '未买回',
        '基线期间涨跌': f1(e.tqqqChangePct) + '%', '分档期间涨跌': v ? f1(v.tqqqChangePct) + '%' : '—',
      };
    }));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => { console.error(err); process.exit(1); });
}
