// AI产业链：环节篮子、卡点排名与泡沫监测数据源配置
// STAGE_BASKETS 需与 frontend/src/data/aiChain.js 的可交易标的保持同步
export default {
  // 链条顺序，同时是 admin 卡点设定的合法值来源
  // memory 与 optical 为同层并列环节（前端1行2列展示）
  STAGE_KEYS: ['model', 'cloud', 'chip', 'memory', 'optical', 'packaging', 'power'],

  // model：GOOGL = Gemini（与 cloud 重复，有意为之），SPCX = SpaceX（含 xAI/Grok，2026-06-12 上市），
  // ANT = Anthropic（2026-11-19 上市）。OpenAI 未上市。META、cloud 的 SPCX 由用户 2026-12-27 加入。这几家都不是纯模型公司或上市很短，排名噪声大
  STAGE_BASKETS: {
    model: ['ANT', 'SPCX', 'META', 'GOOGL'],
    cloud: ['SPCX', 'GOOGL', 'AMZN', 'META', 'MSFT', 'NBIS'],
    chip: ['NVDA', 'AMD', 'AVGO', 'ARM', 'INTC'],
    // SKHY = SK海力士 NASDAQ ADR（2026-07-10上市，7/13前过渡代码SKHYV，旧OTC代码HXSCL已弃用）
    // 005930.KS = 三星电子(KRX，仅Yahoo源可拉，失败自动剔除等权)
    memory: ['SKHY', '005930.KS', 'MU', 'SNDK'],
    optical: ['LITE', 'COHR', 'GLW', 'MRVL', 'AAOI', 'SIVEF'], // SIVEF = Sivers Semiconductors AB (OTC，光子学)
    packaging: ['AMAT', 'LRCX', 'TSM', 'KLAC'],
    power: ['BE'], // 用户指定只用 Bloom Energy（单一标的波动大，排名噪声已知晓）
  },
  BENCH_SYMBOL: 'SPY',

  // 卡点识别：30天窗口捕捉环节间轮动（90天的 AI_MARKET_WINDOW_DAYS 用于判断大周期，语义不同）
  AI_CHAIN_WINDOW_DAYS: 30,
  MIN_STAGES_FOR_RANKING: 3, // 有效环节少于3个时不给自动卡点结论

  // 云厂商资本开支监测（滚动4季度同比）
  // 数据源 SEC EDGAR 官方 XBRL（无需key）；AMZN 的 capex 科目名与其他三家不同
  // SPCX（SpaceX 含 xAI）：用户 2026-12-27 拍板纳入判定（此前 130号 起只在观察名单展示）。
  // 单季口径（N1/N2 侦察兵）即时参与；TTM 同比需连续8季，FY2026 10-K 出来后（2025Q1–2026Q4 齐）自动纳入。
  // seedFacts：上市前的季度不在 EDGAR XBRL 接口里，取自招股书 424B4（2026-06-12，0001628280-26-042639）
  // 现金流量表 purchases of PP&E；EDGAR 之后若有同区间数据，以 EDGAR 为准（filed 更新）
  HYPERSCALER_CIK: {
    MSFT: { cik: '0000789019', concept: 'PaymentsToAcquirePropertyPlantAndEquipment' },
    AMZN: { cik: '0001018724', concept: 'PaymentsToAcquireProductiveAssets' },
    GOOGL: { cik: '0001652044', concept: 'PaymentsToAcquirePropertyPlantAndEquipment' },
    META: { cik: '0001326801', concept: 'PaymentsToAcquirePropertyPlantAndEquipment' },
    SPCX: { cik: '0001181412', concept: 'PaymentsToAcquirePropertyPlantAndEquipment', name: 'SpaceX (incl. xAI)',
      seedFacts: [
        { start: '2025-01-01', end: '2025-03-31', val: 4140000000, filed: '2026-06-12' },
        { start: '2025-01-01', end: '2025-12-31', val: 20737000000, filed: '2026-06-12' },
        { start: '2026-01-01', end: '2026-03-31', val: 10107000000, filed: '2026-06-12' },
      ] },
  },

  // 单季侦察兵（N1/N2）资格放宽白名单（128b号，用户 2026-12-27 拍板）：
  // 其余公司沿用 TTM 的"至少 8 个季度"门槛；只有新上市、历史不足 8 季的公司在这里单独放行到 ≥2 季
  // （仍要求最新季在 400 天内、缺去年同季照样两期同剔）。数据满 8 季后无需从名单删除也不影响结果
  SCOUT_PARTIAL_SYMBOLS: ['SPCX'],

  // OpenRouter 模型调用量（需 OPENROUTER_API_KEY，展示时须注明来源 openrouter.ai/rankings）
  // 窗口 2026-07-17 重标定：原 7日均vs前28日均（窗口中心相距约17.5天，+10%阈值≈年化8倍增速，
  // 健康增长永远给不出宽松票=进攻档结构性死亡；且单周节假日回落即可假触发收紧）。
  // 改为 28日均vs前28日均：月度级平滑，节假日单周噪声被摊薄到约1/4
  OPENROUTER_RANKINGS_URL: 'https://openrouter.ai/api/v1/datasets/rankings-daily',
  USAGE_RECENT_DAYS: 28,  // 近期均值窗口
  USAGE_PRIOR_DAYS: 28,   // 对照均值窗口
  USAGE_FETCH_DAYS: 70,   // 拉取天数（28+28+缓冲）

  // Yahoo 顺序拉取间隔，避免突发并发触发429
  YAHOO_CALL_DELAY_MS: 350,
};
