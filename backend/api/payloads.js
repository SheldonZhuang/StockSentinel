// 信号/产业链响应组装（共享层）：内部 /api/* 与开放 /v1/* 复用同一实现，避免两套口径漂移
import chainCfg from '../config/ai-chain.config.js';
import { loadBottleneckEvidence } from './bottleneck-evidence.js';
import {
  getLatestSnapshot,
  getAllOverrides,
  getEffectiveBottleneck,
  getLatestAiChainSnapshot,
  getRecentGuidance,
} from '../utils/storage.js';
import { calcFinalSignal, deriveSubSignals, applyYieldCurveVeto, applyCreditSpreadVeto, applyRealRateVeto, applyTrendReentry, applyTrendFloor } from './signal.js';

/**
 * 当前信号完整载荷（读取时实时重算决策树+锁强制，与快照解耦以反映最新 override）
 * @returns {object|null} 无快照时 null
 */
export async function buildSignalPayload() {
  const snapshot = await getLatestSnapshot();
  if (!snapshot) return null;

  const overrides = await getAllOverrides();
  const recentGuidance = await getRecentGuidance().catch(() => []);
  const { fiscal: fiscalOverride, administrative: adminOverride, aiSupply: aiSupplyOverride } = overrides;
  // N3 capex 指引下修事件：活动期内实时把 AI供需重算为收紧（capex 子信号强制 tight →
  // 共识必 tight），除非整维已被手动覆盖。与 cron 侧 deriveAiSupplySubSignals 同语义，
  // 录入后无需等次日 cron 即时生效
  const capexGuidanceActive = !!overrides.capexGuidance;

  // 生效值 = 手动覆盖优先，否则自动判定；旧快照没有 *_auto_signal 时兜底到当时存的生效值
  const fiscalSignal = fiscalOverride?.signal || snapshot.fiscal_auto_signal || snapshot.fiscal_signal;
  const adminSignal = adminOverride?.signal || snapshot.admin_auto_signal || snapshot.admin_signal;
  const aiSupplySignal = aiSupplyOverride?.signal
    || (capexGuidanceActive ? 'tight' : null)
    || snapshot.ai_supply_auto_signal || snapshot.ai_supply_signal;

  const rawSahmLockActive = !!snapshot.sahm_lock_active;
  const rawReactiveLockActive = !!snapshot.reactive_adjustment_lock_active;
  const sahmLockOverridden = !!overrides.sahmLockClear;
  const reactiveAdjustmentLockOverridden = !!overrides.reactiveAdjustmentLockClear;
  const sahmLockActive = sahmLockOverridden ? false : rawSahmLockActive;
  const reactiveAdjustmentLockActive = reactiveAdjustmentLockOverridden ? false : rawReactiveLockActive;

  const decisionTreeSignal = applyRealRateVeto(
    applyCreditSpreadVeto(
      applyYieldCurveVeto(
        calcFinalSignal(aiSupplySignal, snapshot.monetary_signal, fiscalSignal, adminSignal),
        snapshot.yield_curve_inverted_days ?? null
      ),
      snapshot.credit_spread_90d_widen_bp ?? null
    ),
    snapshot.fred_rate ?? null, snapshot.fred_trimmed_pce_12m ?? null
  );
  const lockActiveNow = sahmLockActive || reactiveAdjustmentLockActive;
  const spxAboveSma10 = snapshot.spx_above_sma10 == null ? null : !!snapshot.spx_above_sma10;
  const candidateSignal = applyTrendFloor(
    applyTrendReentry(
      lockActiveNow ? 'defense' : decisionTreeSignal,
      {
        sahmLockActive,
        reactiveLockActive: reactiveAdjustmentLockActive,
        spxAboveSma10,
      }
    ),
    spxAboveSma10 // 趋势地板（120号③）：与 server 层同口径
  );
  // 降档迟滞（V4）：无任何手动覆盖时，快照的 final_signal 已是 cron 应用迟滞后的生效档，直接信任
  //（实时重算的 candidate 在降档等待期内会比生效档更宽松，不能直接展示）。
  // 方向感知（2026-07-30 审查修复，H2）：存在覆盖时只允许"升档方向"（更防守）即时生效——
  // 旧逻辑无条件用重算值，N3 事件（自动录入、90天寿命）活动期间会把降档等待期内的
  // 生效档（如 defense）展示成更宽松的 candidate（如 reduce），整段绕过 30 天迟滞；
  // 降档方向仍以快照生效档为准，与 cron 侧口径一致（cron 会把覆盖计入候选并过迟滞）
  const anyOverride = !!(fiscalOverride || adminOverride || aiSupplyOverride
    || sahmLockOverridden || reactiveAdjustmentLockOverridden || capexGuidanceActive);
  const snapshotFinal = snapshot.final_signal || candidateSignal;
  const severity = s => ({ defense: 3, reduce: 2, neutral: 1, attack: 0 })[s] ?? 1;
  const finalSignal = anyOverride && severity(candidateSignal) > severity(snapshotFinal)
    ? candidateSignal
    : snapshotFinal;

  return {
    finalSignal,
    // 顺序遵循策略主线：长线看供需（AI供需），短线看政策（货币/财政/行政）
    aiSupplySignal,
    aiSupplySignalSource: aiSupplyOverride ? 'override' : 'auto',
    monetarySignal: snapshot.monetary_signal,
    fiscalSignal,
    fiscalSignalSource: fiscalOverride ? 'override' : 'auto',
    adminSignal,
    adminSignalSource: adminOverride ? 'override' : 'auto',
    // stale = 当日数据源故障，该维度沿用上一次有效判定
    staleFlags: {
      monetary: !!snapshot.monetary_stale,
      fiscal: !!snapshot.fiscal_stale,
      administrative: !!snapshot.admin_stale,
      aiSupply: !!snapshot.ai_supply_stale,
    },
    indicators: {
      rate: snapshot.fred_rate,
      ratePrev: snapshot.fred_rate_prev,
      rateDecisionDate: snapshot.rate_decision_date,
      // 127号：取值来源。'fed_statement' = 决议当日用 Fed 官方声明顶替了尚未更新的 FRED 序列
      // ——前端据此在决议当晚显示真实方向，而不是 FRED 滞后造成的"0.00%（持平）"
      rateSource: snapshot.rate_source || 'fred',
      rateSignal: deriveSubSignals({
        currentRate: snapshot.fred_rate,
        prevRate: snapshot.fred_rate_prev,
        currentBalanceSheet: snapshot.fred_balance_sheet,
        prevBalanceSheet: snapshot.fred_balance_sheet_prev,
      }).rateSignal,
      balanceSheet: snapshot.fred_balance_sheet,
      balanceSheetPrev: snapshot.fred_balance_sheet_prev,
      balanceSheetPeriodDate: snapshot.balance_sheet_period_date,
      balanceSheetReleaseDate: snapshot.balance_sheet_release_date,
      balanceSheetStatus: snapshot.balance_sheet_status,
      corePce: snapshot.fred_core_pce,
      corePcePrev: snapshot.fred_core_pce_prev,
      corePcePeriodDate: snapshot.core_pce_period_date,
      corePceReleaseDate: snapshot.core_pce_release_date,
      trimmedPce1m: snapshot.fred_trimmed_pce_1m,
      trimmedPce1mPrev: snapshot.fred_trimmed_pce_1m_prev,
      trimmedPce1mPeriodDate: snapshot.trimmed_pce_1m_period_date,
      trimmedPce1mReleaseDate: snapshot.trimmed_pce_1m_release_date,
      trimmedPce: snapshot.fred_trimmed_pce,
      trimmedPcePrev: snapshot.fred_trimmed_pce_prev,
      trimmedPcePeriodDate: snapshot.trimmed_pce_period_date,
      trimmedPceReleaseDate: snapshot.trimmed_pce_release_date,
      trimmedPce12m: snapshot.fred_trimmed_pce_12m,
      trimmedPce12mPrev: snapshot.fred_trimmed_pce_12m_prev,
      trimmedPce12mPeriodDate: snapshot.trimmed_pce_12m_period_date,
      trimmedPce12mReleaseDate: snapshot.trimmed_pce_12m_release_date,
      unemployment: snapshot.fred_unemployment,
      unemploymentPrev: snapshot.fred_unemployment_prev,
      unemploymentPeriodDate: snapshot.unemployment_period_date,
      unemploymentReleaseDate: snapshot.unemployment_release_date,
      creditSpread: snapshot.credit_spread,
      creditSpreadPercentile: snapshot.credit_spread_percentile,
      creditSpread90dWidenBp: snapshot.credit_spread_90d_widen_bp,
      creditSpreadPeriodDate: snapshot.credit_spread_period_date,
      yieldCurveSpread: snapshot.yield_curve_spread,
      yieldCurveInvertedDays: snapshot.yield_curve_inverted_days,
      yieldCurvePeriodDate: snapshot.yield_curve_period_date,
      fiscalOutlaysTtm: snapshot.fiscal_outlays_ttm,
      fiscalOutlaysChangePct: snapshot.fiscal_outlays_change_pct,
      fiscalPeriodDate: snapshot.fiscal_period_date,
      fiscalReleaseDate: snapshot.fiscal_release_date,
      fiscalAutoSignal: snapshot.fiscal_auto_signal,
      epuTrade: snapshot.epu_trade,
      epuTradePercentile: snapshot.epu_trade_percentile,
      epuTradePeriodDate: snapshot.epu_trade_period_date,
      epuDaily: snapshot.epu_daily,
      epuDailyPercentile: snapshot.epu_daily_percentile,
      epuDailyPeriodDate: snapshot.epu_daily_period_date,
      oilWti: snapshot.oil_wti,
      oilChange30dPct: snapshot.oil_change_30d_pct,
      oilPeriodDate: snapshot.oil_period_date,
      oilSource: snapshot.oil_source,
      // O1油价水平护栏：true=油价低于近2年中位（低位反弹，飙升不判战争冲击）
      oilLevelLow: snapshot.oil_level_low == null ? null : !!snapshot.oil_level_low,
      adminAutoSignal: snapshot.admin_auto_signal,
      smhSpyRelReturnPct: snapshot.smh_spy_rel_return_pct,
      semiIpYoy: snapshot.semi_ip_yoy,
      semiIpPeriodDate: snapshot.semi_ip_period_date,
      semiIpReleaseDate: snapshot.semi_ip_release_date,
      aiMarketSignal: snapshot.ai_market_signal,
      aiFundamentalSignal: snapshot.ai_fundamental_signal,
      modelUsageTrendPct: snapshot.model_usage_trend_pct,
      capexYoY: snapshot.capex_yoy,
      // 单季同比=拐点侦察兵（最新共同季，错季对齐），TTM同比=主判定口径；两者背离时最有信息量
      // capexSignal=capex子信号生效值（含N1拦截宽松/N2两季连负判收紧），前端徽章直读不再本地算
      capexQtrYoY: snapshot.capex_qtr_yoy ?? null,
      capexQtrEnd: snapshot.capex_qtr_end ?? null,
      capexQtrPrevQtrYoY: snapshot.capex_qtr_prev_qtr_yoy ?? null,
      capexSignal: capexGuidanceActive ? 'tight' : (snapshot.capex_signal ?? null),
      // N3 指引下修事件（活动中）：note=哪家/什么内容，前端横幅与徽章展示用
      capexGuidanceDowngrade: capexGuidanceActive,
      capexGuidanceNote: overrides.capexGuidance?.note ?? null,
      // 自动检测的历史指引记录（前瞻性参考展示，不参与判定；仅"明确下修"才升级为上面的活动事件）
      capexGuidanceRecords: recentGuidance.map(g => ({
        symbol: g.symbol,
        filingDate: g.filing_date,
        direction: g.direction,
        quote: g.quote,
        confidence: g.confidence,
        autoEvent: !!g.auto_event_created,
        source: g.source ?? null,
        fyGuidance: g.fy_guidance ?? null,
        forwardGuidance: g.forward_guidance ?? null,
      })),
      aiBubbleWarning: !!snapshot.ai_bubble_warning,
      sahmValue: snapshot.sahm_value,
      sahmPeriodDate: snapshot.sahm_period_date,
      sahmReleaseDate: snapshot.sahm_release_date,
      sahmLockActive,
      reactiveAdjustmentLockActive,
      reactiveAdjustmentLockTriggerBp: reactiveAdjustmentLockActive ? snapshot.reactive_adjustment_lock_trigger_bp : null,
      sahmLockOverridden,
      reactiveAdjustmentLockOverridden,
      sahmLockSince: snapshot.sahm_lock_since ?? null,
      reactiveAdjustmentLockSince: snapshot.reactive_adjustment_lock_since ?? null,
      // 降档等待中：非 null 表示决策树已给出更宽松档、正处确认期（自该日起满30天生效）
      finalDowngradePendingSince: snapshot.final_downgrade_pending_since ?? null,
      // 趋势状态（W5 趋势再入场）：最新收盘 vs 10个月末收盘SMA
      spxClose: snapshot.spx_close ?? null,
      spxMa10m: snapshot.spx_ma10m ?? null,
      spxAboveSma10: snapshot.spx_above_sma10 == null ? null : !!snapshot.spx_above_sma10,
    },
    dataDate: snapshot.date,
    createdAt: snapshot.created_at,
  };
}

/**
 * AI 产业链载荷（环节排名 + 卡点 + 泡沫监测）
 */
export async function buildAiChainPayload() {
  const [bottleneck, chainSnap, signalSnap, guidance] = await Promise.all([
    getEffectiveBottleneck(),
    getLatestAiChainSnapshot(),
    getLatestSnapshot(),
    getRecentGuidance().catch(() => []),
  ]);

  let stages = chainCfg.STAGE_KEYS.map(key => ({ key, relReturnPct: null, rank: null, validTickerCount: 0 }));
  if (chainSnap?.stage_metrics) {
    try {
      const saved = new Map(JSON.parse(chainSnap.stage_metrics).map(s => [s.key, s]));
      stages = stages.map(s => saved.get(s.key) || s);
    } catch (err) {
      console.warn('[api] failed to parse stage_metrics:', err.message);
    }
  }

  let bubbleReasons = [];
  try {
    bubbleReasons = chainSnap?.bubble_reasons ? JSON.parse(chainSnap.bubble_reasons) : [];
  } catch { /* 忽略脏数据 */ }

  const latestGuidance = new Map();
  for (const g of guidance) if (!latestGuidance.has(g.symbol)) latestGuidance.set(g.symbol, g);

  return {
    bottleneck,
    // 135号：瓶颈自动线索（SEC 全文检索命中，仅线索，不改卡点结论）
    evidence: loadBottleneckEvidence(),
    stages,
    bubble: {
      modelUsageTrendPct: chainSnap?.model_usage_trend_pct ?? null,
      modelUsageLatestTokens: chainSnap?.model_usage_latest_tokens ?? null,
      modelUsageAsOf: chainSnap?.model_usage_as_of ?? null,
      capexYoY: chainSnap?.capex_yoy ?? null,
      capexTtm: chainSnap?.capex_ttm ?? null,
      capexQtrYoY: chainSnap?.capex_qtr_yoy ?? null,
      capexQtrSum: chainSnap?.capex_qtr_sum ?? null,
      capexQtrEnd: chainSnap?.capex_qtr_end ?? null,
      ...capexTotals(latestGuidance),
      semiIpYoy: signalSnap?.semi_ip_yoy ?? null,
      aiFundamentalSignal: signalSnap?.ai_fundamental_signal ?? null,
      warning: !!chainSnap?.bubble_warning,
      reasons: bubbleReasons,
    },
    // capex指引自动检测：每家取最近一条记录（含 direction=none 的"未检测到指引"，产业链面板常驻展示）；
    // 113号补源后附带财报快报（单季/TTM额度与同比、本财年/未来指引、来源）
    guidance: (() => {
      const bySymbol = new Map();
      for (const g of guidance) {
        if (!bySymbol.has(g.symbol)) {
          bySymbol.set(g.symbol, {
            symbol: g.symbol, filingDate: g.filing_date, direction: g.direction,
            quote: g.quote, confidence: g.confidence, autoEvent: !!g.auto_event_created,
            source: g.source ?? null,
            fyGuidance: g.fy_guidance ?? null,
            forwardGuidance: g.forward_guidance ?? null,
            sources: (() => { try { return g.sources ? JSON.parse(g.sources) : []; } catch { return []; } })(),
            qtrEnd: g.qtr_end ?? null,
            qtrCapex: g.qtr_capex ?? null,
            qtrCapexYoY: g.qtr_capex_yoy ?? null,
            ttmCapex: g.ttm_capex ?? null,
            ttmCapexYoY: g.ttm_capex_yoy ?? null,
          });
        }
      }
      return [...bySymbol.values()];
    })(),
    dataDate: chainSnap?.date ?? null,
  };
}

/**
 * 全名单 TTM 金额合计（137号，仅展示）：capexTtm/capexYoY 是判定口径，只含满8季的公司；
 * 这里把 SPCX 也加进金额，并列出同比里还没包含的公司。任一家缺数或季度不一致 → null，不拼错季。
 */
export function capexTotals(latestBySymbol) {
  const syms = Object.keys(chainCfg.HYPERSCALER_CIK);
  const rows = syms.map(s => latestBySymbol.get(s));
  const ok = rows.every(r => r?.ttm_capex != null && r.qtr_end) && new Set(rows.map(r => r.qtr_end.slice(0, 7))).size === 1;
  return {
    capexTtmTotal: ok ? rows.reduce((a, r) => a + r.ttm_capex, 0) : null,
    capexYoYExcludes: ok ? syms.filter((_, i) => rows[i].ttm_capex_yoy == null) : [],
  };
}
