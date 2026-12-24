import axios from 'axios';
import cfg from '../config/signal.config.js';
import { deriveBalanceSheetStatus } from './signal.js';
import { getLastFomcDecisionDate } from '../config/fomc-meetings.js';
import { fetchLatestFedDecision } from './fetch-fed-rate.js';
import { daysAgoET, todayET } from '../utils/datetime.js';

const FRED_BASE = 'https://api.stlouisfed.org/fred/series/observations';
const { FRED_SERIES, RATE_LOOKBACK_DAYS, BALANCE_SHEET_LOOKBACK_DAYS, BALANCE_SHEET_WINDOW_DAYS } = cfg;

/**
 * H.4.1 发布日：参考周三的次日（周四）；周四是联邦假日时顺延到周五。
 * 会落在周四的联邦假日只有感恩节（11月第4个周四）与五个固定日期假日，其余都在周一。
 */
export function h41ReleaseDate(periodDate) {
  const thursday = addDays(periodDate, 1);
  const md = thursday.slice(5);
  const thanksgiving = md >= '11-22' && md <= '11-28' && new Date(`${thursday}T00:00:00Z`).getUTCDay() === 4;
  const fixedHoliday = ['01-01', '06-19', '07-04', '11-11', '12-25'].includes(md);
  return thanksgiving || fixedHoliday ? addDays(thursday, 1) : thursday;
}

function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// FRED 偶发 15s 超时与 502/503（美东凌晨维护窗口尤甚，7/25 曾致参考指标整天空窗），
// 单发失败=该指标当日空窗到次日。仅对瞬时故障（无响应/超时、429、5xx）退避重试；
// 4xx 参数错误重试无意义，立即抛出。FRED_FETCH_RETRIES=0 可关闭（测试用）。
const isTransientError = err => !err.response || err.response.status === 429 || err.response.status >= 500;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function getWithRetry(url) {
  const retries = process.env.FRED_FETCH_RETRIES !== undefined
    ? parseInt(process.env.FRED_FETCH_RETRIES, 10) : 2;
  const baseDelayMs = process.env.FRED_RETRY_DELAY_MS !== undefined
    ? parseInt(process.env.FRED_RETRY_DELAY_MS, 10) : 4000;
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep(baseDelayMs * attempt);
    try {
      return await axios.get(url, { timeout: 15000 });
    } catch (err) {
      lastErr = err;
      if (!isTransientError(err) || attempt === retries) throw err;
    }
  }
  throw lastErr;
}

export async function fetchSeries(seriesId, startDate, apiKey, units = '') {
  const unitsParam = units ? `&units=${units}` : '';
  const url = `${FRED_BASE}?series_id=${seriesId}&observation_start=${startDate}&api_key=${apiKey}&file_type=json&sort_order=desc${unitsParam}`;
  const res = await getWithRetry(url);
  // FRED 维护期返回 HTML 维护页且状态码仍是 200（2026-10-21 实测"Site Maintenance … proactive maintenance"）。
  // 过去这里静默当成"0 条观测"，所有序列变 null、只剩 stale-keep 日志，看不出根因。改为明确抛错，
  // 由上层各序列的独立容错按"拉取失败"处理（结果不变：null → stale-keep），但日志与告警写清是 FRED 维护
  if (typeof res.data === 'string' || !Array.isArray(res.data?.observations)) {
    const body = typeof res.data === 'string' ? res.data : JSON.stringify(res.data || {});
    const err = new Error(/maintenance/i.test(body) ? 'FRED API under maintenance (HTML maintenance page)' : `FRED unexpected response for ${seriesId}`);
    err.code = 'FRED_UNAVAILABLE';
    throw err;
  }
  return res.data.observations;
}

/**
 * 查询某一期数据的真实首次发布日期（realtime_start）
 * @returns {string|null} 'YYYY-MM-DD'
 */
export async function fetchReleaseDate(seriesId, periodDate, apiKey) {
  // realtime_end 用 FRED 的"最大实时值" 9999-12-31 表示"截止到最新"，
  // 避免本机时钟与 FRED 服务器时钟存在偏差时被 FRED 判定为"未来日期"而返回 400
  const url = `${FRED_BASE}?series_id=${seriesId}&observation_start=${periodDate}&observation_end=${periodDate}&realtime_start=2020-01-01&realtime_end=9999-12-31&api_key=${apiKey}&file_type=json`;
  const res = await getWithRetry(url);
  const obs = res.data.observations || [];
  return obs[0]?.realtime_start || null;
}

export function latestValue(observations) {
  for (const obs of observations) {
    const v = parseFloat(obs.value);
    if (!isNaN(v)) return v;
  }
  return null;
}

export function latestDate(observations) {
  for (const obs of observations) {
    const v = parseFloat(obs.value);
    if (!isNaN(v)) return obs.date;
  }
  return null;
}

export function prevValue(observations) {
  let found = 0;
  for (const obs of observations) {
    const v = parseFloat(obs.value);
    if (!isNaN(v)) {
      found++;
      if (found === 2) return v;
    }
  }
  return null;
}

/**
 * 窗口基线值（120号 M1，WALCL 13周口径用）：最新有效观测日往前 windowDays 的最新可得观测。
 * 降序输入；基线不可得（序列不够长/缺口）→ null（deriveBalanceSheetStatus 落 neutral）
 */
export function baselineValue(observations, windowDays) {
  const latest = latestDate(observations);
  if (!latest) return null;
  const target = new Date(Date.parse(latest + 'T00:00:00Z') - windowDays * 86400000).toISOString().slice(0, 10);
  for (const obs of observations) {
    const v = parseFloat(obs.value);
    if (!isNaN(v) && obs.date <= target) return v;
  }
  return null;
}

/**
 * 最近一次"实际变动"之前的值（降序输入）：跳过与最新值相同的重复观测。
 * DFEDTARU 是日频重复序列，prevValue（昨天）在两次议息之间恒等于现值，
 * 无法承载"最近一次调整的方向"——这个函数才是"上一档利率水平"。
 */
export function prevDistinctValue(observations) {
  const valid = (observations || [])
    .map(o => parseFloat(o.value))
    .filter(v => !isNaN(v));
  if (!valid.length) return null;
  for (const v of valid) {
    if (v !== valid[0]) return v;
  }
  return null; // 回看窗口内利率从未变动
}

/**
 * 货币方向的基准利率（2026-07-17 第六轮修复）：返回"最近一次FOMC决议前的利率"，
 * 而非"昨天的观测"——DFEDTARU 日频重复同值，相邻观测差在两次议息之间恒为0，
 * 旧取法会把加息周期约95%的天数误判成"暂停→宽松"（与 SKILL.md/回测宣称的
 * "渐进加息周期全程收紧"三方分裂）。规则：
 *   最近决议改了利率（最新台阶日 ≥ 决议日，DFEDTARU 在决议次日生效）→ 台阶前水平，
 *     差值=本次调整幅度，方向判定 tight/loose 且到下次决议前保持不变；
 *   最近决议按兵不动（决议日之后无台阶）→ 现值，差值0 → 暂停→宽松（拍板规则）；
 *   日历缺失（2027+未补年份）→ 退化为"最近一次实际调整的方向"；
 *   FRED 生效滞后（决议次日更新）期间会短暂按"暂停"处理，最多1个观测日。
 */
export function calcDecisionPrevRate({ currentRate, rateSteps, prevDistinct, decisionDate }) {
  if (currentRate === null || currentRate === undefined) return null;
  const lastStepDate = rateSteps?.[0]?.date ?? null;
  const changedAtLastDecision = lastStepDate !== null
    && (decisionDate === null || decisionDate === undefined || lastStepDate >= decisionDate);
  return changedAtLastDecision ? prevDistinct : currentRate;
}

/**
 * 利率台阶扫描：相邻有效观测间的每次变动（降序输入 → 降序输出 {date, diffBp}，date=新值生效日）。
 * 供锁触发判定用：端点差会把停机窗口内两次 25bp 聚合成假 50bp"应对式"，
 * 逐笔台阶还能补检"触发日 cron 失败"错过的调整事件（只要仍在回看窗口内）。
 */
export function calcRateSteps(observations) {
  const valid = (observations || [])
    .map(o => ({ date: o.date, v: parseFloat(o.value) }))
    .filter(o => !isNaN(o.v));
  const steps = [];
  for (let i = 0; i + 1 < valid.length; i++) {
    const diffBp = Math.round((valid[i].v - valid[i + 1].v) * 100);
    if (diffBp !== 0) steps.push({ date: valid[i].date, diffBp });
  }
  return steps;
}

/**
 * 决议结果三级取值（127号，2026-09-17）：Fed 声明（决议当日 14:00 ET，权威且即时）
 * 优先于 FRED 日更序列（决议次日才见新台阶）。
 *
 * 背景：9/16 加息 25bp，当晚 21:00 快照的 FRED 值仍是 3.75，加旧的 decisionDataPending 护栏
 * 只是"沿用上一快照基线"，结果是 currentRate=prevRate=3.75 → 判「暂停→宽松」——方向完全反了，
 * 且网页显示「持平」。护栏只防住了"误报宽松"，防不住"显示与方向都错"。
 *
 * 覆盖规则：Fed 已发布且 FRED 尚未收录该台阶 → 用声明区间顶替 currentRate/prevRate，
 * 并注入一条合成台阶（生效日=决议次一工作日），使应对式锁（|Δ|≥50bp）与
 * stepsSince 扫描在决议当晚即能看到真实变动。
 * FRED 收录后（台阶日 ≥ 生效日）本覆盖自动失效，退回纯序列口径——两者此时数值相同，无跳变。
 *
 * 不变量：仅当声明的生效日 ≤ 今天时才顶替（绝不把未来台阶提前计入，与"绝不提前跑"同向）；
 * 任何解析/网络失败都返回 null，判定链退回原有 FRED 逻辑（新源绝不是单点故障）。
 * @returns {object|null}
 */
/**
 * FOMC 决议日 FRED 生效滞后护栏是否生效（server.js 21:00 管道用）：决议已开、FRED 新台阶
 * 尚未落地的 ≤2 天窗口内沿用上一快照的决议前基线，防"加息当晚误判暂停→宽松"。
 * 让位条件：①Fed 声明源已给出真实区间（rateSource=fed_statement，127号）；
 * ②Fed 声明确认本次按兵不动（130号）——按兵不动不会产生新台阶，护栏无事可等，
 * 留着只会把"暂停=宽松"压回上次加息的基线。
 */
export function isRateDecisionPending({ macroData, prevSnapshot, today }) {
  const decisionDate = macroData.rateDecisionDate;
  if (!decisionDate || macroData.rateSource === 'fed_statement') return false;
  if (macroData.fedDecisionAction === 'maintain' && macroData.fedDecisionDate === decisionDate) return false;
  const lastRateStepDate = macroData.rateSteps?.[0]?.date ?? null;
  return (lastRateStepDate === null || lastRateStepDate < decisionDate)
    && (Date.parse(today) - Date.parse(decisionDate)) / 86400000 <= 2
    && prevSnapshot?.fred_rate_prev != null;
}

export function applyFedDecisionOverride({ macroData, fedDecision, today }) {
  if (!fedDecision) return null;
  const { action, lower, upper, effectiveDate, decisionDate } = fedDecision;
  const lastStepDate = macroData.rateSteps?.[0]?.date ?? null;
  // FRED 已收录该台阶 → 序列即权威，无需顶替（此时两者数值一致，切换无跳变）
  if (lastStepDate && effectiveDate && lastStepDate >= effectiveDate) return null;
  // 生效日未到（决议日当天 ET 21:00 快照时点晚于次一工作日？否——当晚仍未生效）：
  // 方向按"决议已作出"即时生效（与既有 calcDecisionPrevRate 语义一致，方向不等待门槛），
  // 但仅限声明发布日不晚于今天，杜绝读到未来声明（RSS 时钟偏差/预发布）
  if (!decisionDate || decisionDate > today) return null;

  if (action === 'maintain') {
    // 按兵不动：区间未变。FRED 现值通常已等于区间上限（3.75=3.75）→ 序列口径本就是"暂停"，
    // 无需顶替；仅当 FRED 现值缺失（空观测）时用声明区间兜底，避免货币维静默转 neutral
    if (macroData.currentRate != null) return null;
    return {
      currentRate: upper, prevRate: upper, rateSteps: macroData.rateSteps,
      decisionDate, stepBp: 0, rateSource: 'fed_statement',
    };
  }

  // 真实幅度 = 声明区间相对 FRED 上一档的位移。不可用"声明措辞"推断幅度：
  // Fed 常写 "by 1/4 percentage point"，但也可能一次 50bp（危机应对），必须用数值差。
  // FRED 上一档（prevRate，= 最近一次决议前的水平）或序列现值二者中取"离新区间更近的旧水平"：
  // 决议当日 FRED 现值仍是旧区间上限（3.75），prevRate 也是 3.75 → 位移 25bp；
  // 若同一快照内 FRED 已部分更新（边界情况），取能给出非零位移的那个
  const priorUpper = macroData.currentRate;
  const stepBp = priorUpper === null || priorUpper === undefined || Math.abs(upper - priorUpper) < 0.001
    ? (macroData.prevRate !== null && macroData.prevRate !== undefined
        ? Math.round((upper - macroData.prevRate) * 100) : null)
    : Math.round((upper - priorUpper) * 100);

  const existingSteps = macroData.rateSteps || [];
  const syntheticStep = stepBp === null ? null : { date: effectiveDate, diffBp: stepBp, source: 'fed_statement' };
  // prevRate 与 stepBp 必须同源：deriveSubSignals 用 (currentRate−prevRate) 判方向，
  // 锁状态机用 stepBp 判幅度。若 prevRate 直接取区间下界而幅度按"旧上限"算，两者会不一致
  // （例如 FRED 现值缺失但声明区间已下移 50bp 时，下界给 -25bp、幅度给 -50bp）。
  // 统一口径：prevRate = 新区间上限 − 本次位移，两者恒定一致
  const prevRateConsistent = stepBp === null ? lower : upper - stepBp / 100;
  return {
    currentRate: upper,
    prevRate: prevRateConsistent,
    rangeLower: lower,
    // 合成台阶置于序列台阶之前（rateSteps 为降序）：锁状态机的 stepsSince 扫描按日期过滤，
    // 生效日=次一工作日，仍落在"上次快照日 < 台阶日 ≤ 今天"窗口内
    rateSteps: syntheticStep ? [syntheticStep, ...existingSteps] : existingSteps,
    decisionDate,
    stepBp,
    rateSource: 'fed_statement',
  };
}

/**
 * 拉取所有 FRED 指标，返回结构化对象
 * @returns {object} macroData
 */
export async function fetchMacroData() {
  const apiKey = process.env.FRED_API_KEY;
  if (!apiKey) throw new Error('FRED_API_KEY not set');

  const rateStart = daysAgoET(RATE_LOOKBACK_DAYS);
  const bsStart = daysAgoET(BALANCE_SHEET_LOOKBACK_DAYS);
  const pceStart = daysAgoET(400); // PCE 月度数据，取最近数期
  const unStart = daysAgoET(400);
  const sahmStart = daysAgoET(400);

  // 利率与资产负债表是货币信号的必要输入，失败即 throw（调用方整体降级）；
  // 其余序列各自独立降级为空数组——SAHM/失业率/PCE 任一瞬时 429 不应击穿整条每日管道
  let fredMaintenance = false; // 任一序列遇到 FRED 维护页即置位，随返回值带给调用方（日志/运维告警写明根因）
  const degraded = (promise, label) => promise.catch(err => {
    if (err.code === 'FRED_UNAVAILABLE') fredMaintenance = true;
    console.warn(`[fetch-macro] ${label} fetch failed (degraded to null):`, err.message);
    return [];
  });

  const [rateObs, bsObs, corePceObs, trimmedPce1mObs, trimmedPceObs, trimmedPce12mObs, unrateObs, sahmObs, creditObs, curveObs] = await Promise.all([
    // FRED 维护（HTML 维护页）时利率/资产负债表也降级为空、不抛：与改动前"静默 0 条观测"的结果一致——
    // 快照照常生成，货币维档位由 monetaryStale 沿用、数值由 stale-keep 沿用，track record 不断档。
    // 其他错误（鉴权、网络等）维持原行为：throw，由 runDailyUpdate 告警"当日快照未生成"
    fetchSeries(FRED_SERIES.RATE, rateStart, apiKey).catch(err => { if (err.code !== 'FRED_UNAVAILABLE') throw err; console.warn(`[fetch-macro] ${FRED_SERIES.RATE}: ${err.message}`); fredMaintenance = true; return []; }),
    fetchSeries(FRED_SERIES.BALANCE_SHEET, bsStart, apiKey).catch(err => { if (err.code !== 'FRED_UNAVAILABLE') throw err; console.warn(`[fetch-macro] ${FRED_SERIES.BALANCE_SHEET}: ${err.message}`); fredMaintenance = true; return []; }),
    degraded(fetchSeries(FRED_SERIES.CORE_PCE, pceStart, apiKey, 'pc1'), 'CORE_PCE'),       // 同比变动百分比
    degraded(fetchSeries(FRED_SERIES.TRIMMED_MEAN_PCE_1M, pceStart, apiKey), 'TRIMMED_PCE_1M'),   // 本身就是年化变动率
    degraded(fetchSeries(FRED_SERIES.TRIMMED_MEAN_PCE, pceStart, apiKey), 'TRIMMED_PCE'),       // 本身就是年化变动率
    degraded(fetchSeries(FRED_SERIES.TRIMMED_MEAN_PCE_12M, pceStart, apiKey), 'TRIMMED_PCE_12M'),  // 本身就是同比变动率
    degraded(fetchSeries(FRED_SERIES.UNEMPLOYMENT, unStart, apiKey), 'UNEMPLOYMENT'),
    degraded(fetchSeries(FRED_SERIES.SAHM, sahmStart, apiKey), 'SAHM'),
    degraded(fetchSeries(FRED_SERIES.CREDIT_SPREAD, daysAgoET(3660), apiKey), 'CREDIT_SPREAD'), // 信用利差(参考)，10年窗口
    degraded(fetchSeries(FRED_SERIES.YIELD_CURVE, daysAgoET(400), apiKey), 'YIELD_CURVE'),  // 期限利差，回看窗口须覆盖63个交易日确认期
  ]);

  const currentBalanceSheet = latestValue(bsObs);
  // 120号 M1（用户拍板）：QT/QE 基线从相邻上一周观测改为13周前观测——单周环比在真实QT
  // 节奏下基本永不触发拦截，反被单周噪声随机干扰；阈值随窗口重标定（signal.config.js）
  const prevBalanceSheet = baselineValue(bsObs, BALANCE_SHEET_WINDOW_DAYS);
  const balanceSheetPeriodDate = latestDate(bsObs);

  // prevRate = 最近一次FOMC决议前的利率（语义与推导见 calcDecisionPrevRate 注释）
  const currentRate = latestValue(rateObs);
  const rateSteps = calcRateSteps(rateObs);
  let fomcCalendarStaleWarning = null;
  const rateDecisionDate = getLastFomcDecisionDate(undefined, msg => { fomcCalendarStaleWarning = msg; });
  const prevRate = calcDecisionPrevRate({
    currentRate,
    rateSteps,
    prevDistinct: prevDistinctValue(rateObs),
    decisionDate: rateDecisionDate,
  });
  // Fed 官方声明覆盖（127号）：FRED 日更序列在决议次日才见新台阶，决议当晚用声明值顶替。
  // 放在 calcDecisionPrevRate 之后：声明只覆盖"最后一档"的语义，不改变该函数对
  // "最近决议前水平"的推导（它仍需纯序列台阶来判断历史）
  // FED_SOURCE_DISABLED=1 关掉外部源：单测默认关闭，避免测试依赖 Fed 官网可用性
  // （网络慢/改版会让单测随机失败），也便于线上应急关闭该源
  const fedDecision = process.env.FED_SOURCE_DISABLED === '1'
    ? null
    : await fetchLatestFedDecision({ today: todayET() }).catch(() => null);
  const fedOverride = applyFedDecisionOverride({
    macroData: { currentRate, prevRate, rateSteps },
    fedDecision,
    today: todayET(),
  });
  if (fedOverride) {
    console.log(`[fetch-macro] Fed statement override: ${fedOverride.rateSource} ${fedDecision.decisionDate} ${fedDecision.action} → ${fedOverride.currentRate}% (FRED not yet updated)`);
  }
  const rateStepsEff = fedOverride?.rateSteps ?? rateSteps;
  const currentRateEff = fedOverride?.currentRate ?? currentRate;
  const prevRateEff = fedOverride?.prevRate ?? prevRate;
  const corePcePeriodDate = latestDate(corePceObs);
  const trimmedPce1mPeriodDate = latestDate(trimmedPce1mObs);
  const trimmedPcePeriodDate = latestDate(trimmedPceObs);
  const trimmedPce12mPeriodDate = latestDate(trimmedPce12mObs);
  const unemploymentPeriodDate = latestDate(unrateObs);
  const sahmPeriodDate = latestDate(sahmObs);
  // 发布日期是纯展示性元数据：任一失败不得击穿管道（曾因无 catch 导致整个 runDailyUpdate 中止）
  const releaseDateSafe = (seriesId, periodDate) => periodDate
    ? fetchReleaseDate(seriesId, periodDate, apiKey).catch(err => {
        console.warn(`[fetch-macro] release date for ${seriesId} failed (display-only, ignored):`, err.message);
        return null;
      })
    : null;
  const [corePceReleaseDate, trimmedPce1mReleaseDate, trimmedPceReleaseDate, trimmedPce12mReleaseDate, unemploymentReleaseDate, sahmReleaseDate] = await Promise.all([
    releaseDateSafe(FRED_SERIES.CORE_PCE, corePcePeriodDate),
    releaseDateSafe(FRED_SERIES.TRIMMED_MEAN_PCE_1M, trimmedPce1mPeriodDate),
    releaseDateSafe(FRED_SERIES.TRIMMED_MEAN_PCE, trimmedPcePeriodDate),
    releaseDateSafe(FRED_SERIES.TRIMMED_MEAN_PCE_12M, trimmedPce12mPeriodDate),
    releaseDateSafe(FRED_SERIES.UNEMPLOYMENT, unemploymentPeriodDate),
    releaseDateSafe(FRED_SERIES.SAHM, sahmPeriodDate),
  ]);

  // 信用利差参考指标（不参与判定）：当前值 + 可得窗口百分位 + 90日走阔。creditObs 为日频降序
  const creditVals = creditObs.map(o => parseFloat(o.value)).filter(v => !isNaN(v));
  const creditSpread = creditVals.length ? creditVals[0] : null;
  const creditSpreadPercentile = creditSpread !== null && creditVals.length > 20
    ? Math.round(creditVals.filter(v => v <= creditSpread).length / creditVals.length * 1000) / 10
    : null;
  // 90日走阔（bp）：最新 vs 约63交易日前（降序，索引63）
  const creditSpread90dWidenBp = creditSpread !== null && creditVals.length > 63
    ? Math.round((creditSpread - creditVals[63]) * 100)
    : null;
  const creditSpreadPeriodDate = latestDate(creditObs);

  // 收益率曲线参考指标（10年−3个月期限利差）：当前值 + 连续倒挂交易日数。
  // 倒挂持续≥确认期(63交易日)时否决进攻档准入（server/payloads 层执行，不触发防守不做锁）
  const curveValid = curveObs
    .map(o => ({ date: o.date, v: parseFloat(o.value) }))
    .filter(o => !isNaN(o.v)); // 降序
  const yieldCurveSpread = curveValid.length ? curveValid[0].v : null;
  let yieldCurveInvertedDays = null;
  if (curveValid.length) {
    // 120号 M2（用户拍板）：从"最新起严格连续倒挂天数"改为"近63个交易日窗口内的倒挂天数"——
    // 单日打印 0.00/+0.01 即清零会让 2019 年型浅倒挂永远攒不满确认期（否决器整轮不点火）。
    // 确认条件（≥51天≈80%）见 applyYieldCurveVeto / signal.config.js
    yieldCurveInvertedDays = curveValid
      .slice(0, cfg.YIELD_CURVE_INVERSION_CONFIRM_DAYS)
      .filter(o => o.v < 0).length;
  }
  const yieldCurvePeriodDate = curveValid.length ? curveValid[0].date : null;

  return {
    currentRate: currentRateEff,
    prevRate: prevRateEff,
    rateSteps: rateStepsEff,
    // 利率取值的来源（'fed_statement' = 决议当日用 Fed 声明顶替了尚未更新的 FRED 序列）：
    // 前端据此在决议当晚就显示正确方向，而不是"持平"；FRED 收录后自动回到 'fred'
    rateSource: fedOverride ? 'fed_statement' : 'fred',
    fedDecisionAction: fedDecision?.action ?? null,
    // 127b：Fed 官网声明是否成功取到并解析（与下面日历推导的 rateDecisionDate 区分开）。
    // 覆盖检查需要它来回答"日历说今天该有决议，但我们到底拿到声明没有"
    fedDecisionSeen: !!fedDecision,
    fedDecisionDate: fedDecision?.decisionDate ?? null,
    fredMaintenance,
    currentBalanceSheet,
    prevBalanceSheet,
    creditSpread,
    creditSpreadPercentile,
    creditSpread90dWidenBp,
    creditSpreadPeriodDate,
    yieldCurveSpread,
    yieldCurveInvertedDays,
    yieldCurvePeriodDate,
    corePce: latestValue(corePceObs),
    prevCorePce: prevValue(corePceObs),
    trimmedPce1m: latestValue(trimmedPce1mObs),
    prevTrimmedPce1m: prevValue(trimmedPce1mObs),
    trimmedPce: latestValue(trimmedPceObs),
    prevTrimmedPce: prevValue(trimmedPceObs),
    trimmedPce12m: latestValue(trimmedPce12mObs),
    prevTrimmedPce12m: prevValue(trimmedPce12mObs),
    unemployment: latestValue(unrateObs),
    prevUnemployment: prevValue(unrateObs),
    sahmValue: latestValue(sahmObs),

    // 议息会议决定日期（利率每日更新，真正的"决定"日以 FOMC 日历为准）
    rateDecisionDate,
    // 126号：日历耗尽（最近决议距今>70天）时非null，调用方据此发运维告警，
    // 避免只落 console.warn 无人知晓、货币方向判定静默退化
    fomcCalendarStaleWarning,

    // 资产负债表：H.4.1 每周四发布，对应上周三数据，发布日 = 参考周三 + 1天（周四是联邦假日则顺延到周五）
    balanceSheetPeriodDate,
    balanceSheetReleaseDate: balanceSheetPeriodDate ? h41ReleaseDate(balanceSheetPeriodDate) : null,
    balanceSheetStatus: deriveBalanceSheetStatus(currentBalanceSheet, prevBalanceSheet),

    corePcePeriodDate,
    corePceReleaseDate,
    trimmedPce1mPeriodDate,
    trimmedPce1mReleaseDate,
    trimmedPcePeriodDate,
    trimmedPceReleaseDate,
    trimmedPce12mPeriodDate,
    trimmedPce12mReleaseDate,
    unemploymentPeriodDate,
    unemploymentReleaseDate,
    sahmPeriodDate,
    sahmReleaseDate,
  };
}
