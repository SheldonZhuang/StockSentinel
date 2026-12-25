// 盘中风险雷达（2026-12-26）：只告警、不改判定、不写 signal_snapshots、不下单。
// 作用：盘中就提示「今晚 21:00 可能变化」。每项都与昨晚快照的状态比较，状态变了才算事件；
// 同日同条件同方向只记一次（risk_radar_events 主键）。阈值与判定链同源（config/signal.config.js）。
// 行情：Yahoo chart 接口（现有来源）。报价超过 30 分钟未更新视为休市或延迟，跳过不告警。
import cfg from '../config/signal.config.js';
import { fetchYahooChart, frontContractSymbol, calcWindowChangePct } from '../api/fetch-policy.js';
import { fetchSeries } from '../api/fetch-macro.js';
import { getLatestSnapshot, addRadarEvents, getUnalertedRadarEvents, markRadarEventsAlerted } from './storage.js';
import { sendAdminNotice } from './mailer.js';
import { todayET, daysAgoET } from './datetime.js';

export const VIX_JUMP_PCT = 20; // 经验值，影子运行后再定
export const VIX_LEVEL = 30;
const STALE_MS = 30 * 60 * 1000;
const FAILS_BEFORE_NOTICE = 3;

/** 盘中 10 月均线：快照均线含当月最新收盘，同月内用现价替换这一项（与 calcTrendState 同口径） */
export function intradaySma10({ price, snapshot, today }) {
  const { spx_ma10m: ma, spx_close: close, date } = snapshot;
  if (ma == null || close == null) return null;
  return String(date).slice(0, 7) === today.slice(0, 7) ? ma + (price - close) / 10 : ma;
}

const oilState = pct => (pct >= cfg.OIL_SHOCK_PCT ? 'up' : pct <= -cfg.OIL_SHOCK_PCT ? 'down' : 'none');
const num = v => v !== null && v !== undefined && Number.isFinite(v);

/** 纯函数：行情 + 昨晚快照 → 事件列表。任何一项缺数据就跳过该项 */
export function evaluateRadar({ quotes, snapshot, today }) {
  const events = [];
  const { spy, oilPct, oilPrice, creditWidenBp, vix, vixPrevClose } = quotes;
  if (num(spy) && snapshot?.spx_above_sma10 != null) {
    const sma = intradaySma10({ price: spy, snapshot, today });
    if (sma !== null && (spy >= sma) !== !!snapshot.spx_above_sma10) {
      const up = spy >= sma;
      events.push({ condition: 'spx_sma10', direction: up ? 'up' : 'down', value: spy,
        detail: `SPY 盘中 ${spy.toFixed(2)}，${up ? '升破' : '跌破'} 10 月均线 ${sma.toFixed(2)}` });
    }
  }
  if (num(oilPct) && snapshot?.oil_change_30d_pct != null) {
    const s = oilState(oilPct);
    if (s !== 'none' && s !== oilState(snapshot.oil_change_30d_pct)) {
      events.push({ condition: 'wti_30d', direction: s, value: oilPct,
        detail: `WTI 盘中 $${oilPrice?.toFixed(2)}，30 天 ${oilPct > 0 ? '+' : ''}${oilPct.toFixed(1)}%，越过 ±${cfg.OIL_SHOCK_PCT}%` });
    }
  }
  const th = cfg.CREDIT_SPREAD_ATTACK_VETO_WIDEN_BP;
  if (num(creditWidenBp) && snapshot?.credit_spread_90d_widen_bp != null
    && creditWidenBp >= th && snapshot.credit_spread_90d_widen_bp < th) {
    events.push({ condition: 'credit_spread', direction: 'up', value: creditWidenBp,
      detail: `信用利差 90 日走阔 ${creditWidenBp}bp，达到 ${th}bp 进攻否决线` });
  }
  if (num(vix) && num(vixPrevClose) && vixPrevClose > 0) {
    const jump = (vix / vixPrevClose - 1) * 100;
    if ((vix - vixPrevClose) * 100 >= VIX_JUMP_PCT * vixPrevClose) { // 先乘后比，避免恰好 20% 时的浮点误差
      events.push({ condition: 'vix_jump', direction: 'up', value: vix, detail: `VIX ${vix.toFixed(2)}，较前收 +${jump.toFixed(1)}%（不进判定）` });
    }
    if (vix >= VIX_LEVEL && vixPrevClose < VIX_LEVEL) {
      events.push({ condition: 'vix_level', direction: 'up', value: vix, detail: `VIX ${vix.toFixed(2)}，突破 ${VIX_LEVEL}（不进判定）` });
    }
  }
  return events;
}

const isFresh = (meta, now) => num(meta?.regularMarketPrice) && now - meta.regularMarketTime * 1000 <= STALE_MS;

let creditCache = { at: 0, bp: null }; // FRED 日频，每小时查一次足够
async function creditWiden(now) {
  if (now - creditCache.at < 3600_000) return creditCache.bp;
  const obs = await fetchSeries(cfg.FRED_SERIES.CREDIT_SPREAD, daysAgoET(150), process.env.FRED_API_KEY);
  const vals = obs.map(o => parseFloat(o.value)).filter(v => !Number.isNaN(v)); // 降序，与 fetchMacroData 同口径
  creditCache = { at: now, bp: vals.length > 63 ? Math.round((vals[0] - vals[63]) * 100) : null };
  return creditCache.bp;
}

/** 拉行情；单项失败只缺该项。allFailed 只统计请求失败，休市不算失败 */
export async function fetchRadarQuotes({ now = Date.now(), today = todayET(), chart = fetchYahooChart, credit = creditWiden } = {}) {
  const quotes = {};
  const jobs = await Promise.allSettled([
    chart('SPY', 5).then(({ meta }) => { if (isFresh(meta, now)) quotes.spy = meta.regularMarketPrice; }),
    chart('^VIX', 5).then(({ bars, meta }) => {
      if (!isFresh(meta, now)) return;
      quotes.vix = meta.regularMarketPrice;
      quotes.vixPrevClose = (bars || []).filter(b => b.date < today).pop()?.close ?? null;
    }),
    chart('CL=F', 5).then(async ({ meta }) => {
      if (!isFresh(meta, now)) return;
      // 与 21:00 判定同口径：主力单合约自身的 30 天涨跌，避免换月跳空
      const { bars } = await chart(frontContractSymbol(meta.shortName) || 'CL=F', cfg.OIL_LOOKBACK_DAYS);
      const r = calcWindowChangePct((bars || []).map(b => ({ date: b.date, value: String(b.close) })).reverse(), cfg.OIL_SHOCK_WINDOW_DAYS);
      quotes.oilPct = r.changePct;
      quotes.oilPrice = r.latest;
    }),
    credit(now).then(bp => { quotes.creditWidenBp = bp; }),
  ]);
  jobs.filter(j => j.status === 'rejected').forEach(j => console.warn('[risk-radar] quote failed:', j.reason?.message));
  return { quotes, allFailed: jobs.every(j => j.status === 'rejected') };
}

export function inSession(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(now).map(x => [x.type, x.value]));
  const min = Number(p.hour) * 60 + Number(p.minute);
  return !['Sat', 'Sun'].includes(p.weekday) && min >= 570 && min <= 960;
}

let fails = 0;
let running = false;
export async function runRiskRadar(deps = {}) {
  const { now = new Date(), getQuotes = fetchRadarQuotes, notify = sendAdminNotice, alert = process.env.RISK_RADAR_ALERT === '1' } = deps;
  if (running || !inSession(now)) return { skipped: true };
  running = true;
  try {
    const today = todayET();
    const { quotes, allFailed } = await getQuotes({ now: now.getTime(), today });
    fails = allFailed ? fails + 1 : 0;
    if (allFailed) {
      if (fails === FAILS_BEFORE_NOTICE && alert) {
        await notify(process.env.ADMIN_EMAIL, { tag: '风险雷达', subject: `盘中行情连续 ${fails} 轮全部失败`, lines: ['雷达暂时看不到行情；21:00 判定不受影响。'] });
      }
      return { failed: true, fails };
    }
    const events = evaluateRadar({ quotes, snapshot: await getLatestSnapshot(), today });
    const fresh = await addRadarEvents(today, events);
    console.log('[risk-radar]', JSON.stringify({ quotes, fresh: fresh.map(e => `${e.condition}:${e.direction}`) }));
    if (!alert) return { events: fresh, alerted: 0 };
    // 邮件失败的事件保持未告警，下一轮重发
    const pending = await getUnalertedRadarEvents(today);
    if (!pending.length) return { events: fresh, alerted: 0 };
    const r = await notify(process.env.ADMIN_EMAIL, {
      tag: '风险雷达', subject: `盘中触发 ${pending.length} 项`,
      lines: [...pending.map(e => e.detail), '仅提示：正式档位仍以今晚 21:00（美东）判定为准，盘中可能回落。'],
    });
    if (r?.sent) await markRadarEventsAlerted(today, pending);
    return { events: fresh, alerted: r?.sent ? pending.length : 0 };
  } finally { running = false; }
}
