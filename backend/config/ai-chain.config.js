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
  HYPERSCALER_CIK: {
    MSFT: { cik: '0000789019', concept: 'PaymentsToAcquirePropertyPlantAndEquipment' },
    AMZN: { cik: '0001018724', concept: 'PaymentsToAcquireProductiveAssets' },
    GOOGL: { cik: '0001652044', concept: 'PaymentsToAcquirePropertyPlantAndEquipment' },
    META: { cik: '0001326801', concept: 'PaymentsToAcquirePropertyPlantAndEquipment' },
  },

  // 观察名单（130号，用户 2026-10-30）：只展示、不进四家合计与判定。SpaceX(含xAI) 2026 起
  // CapEx 高速扩张（9M $48.1B，xAI 占 8 成以上），"目前不是主力不代表以后不是"——持续观察，
  // 规模接近四家任一家时再议是否纳入判定口径
  WATCH_CAPEX_CIK: {
    SPCX: { cik: '0001181412', concept: 'PaymentsToAcquirePropertyPlantAndEquipment', name: 'SpaceX (incl. xAI)' },
  },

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
