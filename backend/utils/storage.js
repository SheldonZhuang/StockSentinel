import initSqlJs from 'sql.js';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// DB 路径优先级：显式 DB_PATH > Railway 持久卷（挂载后自动注入 RAILWAY_VOLUME_MOUNT_PATH，
// 数据落卷后重部署不再丢库，GitHub 备份降级为二级兜底）> 本地 data 目录。
// 注意：挂卷后首次启动卷是空的，server.js 的 restoreDatabaseIfMissing 会从 GitHub 备份
// 拉回历史数据落到卷上，完成一次性迁移；此后卷成为主存储。
export const DB_PATH = process.env.DB_PATH
  || (process.env.RAILWAY_VOLUME_MOUNT_PATH
    ? path.join(process.env.RAILWAY_VOLUME_MOUNT_PATH, 'stock-sentinel.db')
    : path.join(__dirname, '../data/stock-sentinel.db'));

let db = null;
let dbInitPromise = null;

async function getDb() {
  if (db) return db;
  // 缓存初始化 Promise：并发首次调用共享同一次初始化，避免双 Database 实例互相覆盖落盘数据
  dbInitPromise ??= initDb();
  return dbInitPromise;
}

async function initDb() {
  const SQL = await initSqlJs();
  if (fs.existsSync(DB_PATH)) {
    const fileBuffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(fileBuffer);
    // 老库也要先补建缺失的表（全部 CREATE TABLE IF NOT EXISTS，幂等），再补列
    initSchema();
    migrateSchema();
  } else {
    db = new SQL.Database();
    initSchema();
    // 新库同样补列：CREATE TABLE 与 SIGNAL_SNAPSHOT_NEW_COLUMNS 双源一旦不同步，
    // 否则 saveSignalSnapshot 的 INSERT 会因缺列在全新环境必然失败（迁移幂等，多跑无害）
    migrateSchema();
    persist();
  }
  return db;
}

// signal_snapshots 新增列（早于此列表创建的 .db 文件缺这些列，需要 ALTER TABLE 补齐）
const SIGNAL_SNAPSHOT_NEW_COLUMNS = [
  'provisional INTEGER', // 1=事件刷新新建的临时行，等 21:00 正式快照接管（见 catch-up.js isFinalSnapshot）
  'rate_decision_date TEXT',
  'balance_sheet_period_date TEXT',
  'balance_sheet_release_date TEXT',
  'balance_sheet_status TEXT',
  'core_pce_period_date TEXT',
  'core_pce_release_date TEXT',
  'trimmed_pce_period_date TEXT',
  'trimmed_pce_release_date TEXT',
  'unemployment_period_date TEXT',
  'unemployment_release_date TEXT',
  'fred_core_pce_prev REAL',
  'fred_trimmed_pce_prev REAL',
  'fred_unemployment_prev REAL',
  'fred_trimmed_pce_1m REAL',
  'fred_trimmed_pce_1m_prev REAL',
  'trimmed_pce_1m_period_date TEXT',
  'trimmed_pce_1m_release_date TEXT',
  'fred_trimmed_pce_12m REAL',
  'fred_trimmed_pce_12m_prev REAL',
  'trimmed_pce_12m_period_date TEXT',
  'trimmed_pce_12m_release_date TEXT',
  'fiscal_auto_signal TEXT',
  'fiscal_deficit_ttm REAL',
  'fiscal_deficit_ttm_prev REAL',
  'fiscal_deficit_change_pct REAL',
  'fiscal_period_date TEXT',
  'fiscal_release_date TEXT',
  'admin_auto_signal TEXT',
  'epu_trade REAL',
  'epu_trade_percentile REAL',
  'epu_trade_period_date TEXT',
  'ai_supply_auto_signal TEXT',
  'ai_market_signal TEXT',
  'ai_fundamental_signal TEXT',
  'smh_spy_rel_return_pct REAL',
  'semi_ip_yoy REAL',
  'semi_ip_period_date TEXT',
  'semi_ip_release_date TEXT',
  'model_usage_trend_pct REAL',
  'capex_yoy REAL',
  'ai_bubble_warning INTEGER',
  'sahm_value REAL',
  'sahm_period_date TEXT',
  'sahm_release_date TEXT',
  'sahm_lock_active INTEGER',
  'reactive_adjustment_lock_active INTEGER',
  'reactive_adjustment_lock_trigger_bp REAL',
  'fiscal_stale INTEGER',
  'admin_stale INTEGER',
  'ai_supply_stale INTEGER',
  'epu_daily REAL',
  'epu_daily_percentile REAL',
  'epu_daily_period_date TEXT',
  'oil_wti REAL',
  'oil_change_30d_pct REAL',
  'oil_period_date TEXT',
  'oil_source TEXT',
  'fiscal_outlays_ttm REAL',
  'fiscal_outlays_ttm_prev REAL',
  'fiscal_outlays_change_pct REAL',
  'credit_spread REAL',
  'credit_spread_percentile REAL',
  'credit_spread_90d_widen_bp REAL',
  'credit_spread_period_date TEXT',
  'yield_curve_spread REAL',
  'yield_curve_inverted_days INTEGER',
  'yield_curve_period_date TEXT',
  'sahm_lock_since TEXT',
  'reactive_adjustment_lock_since TEXT',
  'final_downgrade_pending_since TEXT',
  'final_downgrade_pending_candidate TEXT',
  'spx_close REAL',
  'spx_ma10m REAL',
  'spx_above_sma10 INTEGER',
  'oil_level_low INTEGER',
  'capex_qtr_yoy REAL',
  'capex_qtr_end TEXT',
  'capex_signal TEXT',
  'capex_qtr_prev_qtr_yoy REAL',
  'monetary_stale INTEGER',
  'usage_divergence INTEGER', // 120号②：调用量单独收紧但capex/半导体无佐证（OpenRouter份额漂移嫌疑，告警去重用）
  'rate_source TEXT',         // 127号：利率取值来源 fred|fed_statement（决议当日 Fed 声明顶替尚未更新的 FRED 序列）
];

// ai_chain_snapshots 的增量列（与 signal_snapshots 同机制：CREATE TABLE 管新库，ALTER 管存量库）
const AI_CHAIN_SNAPSHOT_NEW_COLUMNS = [
  'capex_qtr_yoy REAL',
  'capex_qtr_sum REAL',
  'capex_qtr_prev_year_sum REAL',
  'capex_qtr_end TEXT',
];

// capex_guidance_records 的增量列（113号补源：web检索指引 + 单公司财报快报）
// 注意：新列须同时进 CREATE TABLE 与此列表（新库缺列是历史高危bug，见第二轮专家复查）
const GUIDANCE_RECORD_NEW_COLUMNS = [
  'source TEXT',            // 指引来源：press_release | web | null(未检测到)
  'fy_guidance TEXT',       // 本财年capex指引摘要（如 "FY2026 $195-205B, raised from $185B"）
  'forward_guidance TEXT',  // 对之后年度capex的表述摘要
  'sources TEXT',           // web来源URL列表（JSON数组字符串）
  'qtr_end TEXT',           // 快报对应季度末
  'qtr_capex REAL',         // 单季capex（USD）
  'qtr_capex_yoy REAL',     // 单季同比 %
  'ttm_capex REAL',         // 滚动4季capex（USD）
  'ttm_capex_yoy REAL',     // 滚动4季同比 %
  'manual_verified INTEGER',// 117号：人工核实定档标记（=1 时暂定档复检窗口跳过，不被自动重检覆盖）
];

function migrateSchema() {
  const existingCols = new Set(
    all('PRAGMA table_info(signal_snapshots)').map((c) => c.name)
  );
  let changed = false;
  for (const colDef of SIGNAL_SNAPSHOT_NEW_COLUMNS) {
    const colName = colDef.split(' ')[0];
    if (!existingCols.has(colName)) {
      db.run(`ALTER TABLE signal_snapshots ADD COLUMN ${colDef}`);
      changed = true;
    }
  }
  const existingChainCols = new Set(
    all('PRAGMA table_info(ai_chain_snapshots)').map((c) => c.name)
  );
  for (const colDef of AI_CHAIN_SNAPSHOT_NEW_COLUMNS) {
    const colName = colDef.split(' ')[0];
    if (!existingChainCols.has(colName)) {
      db.run(`ALTER TABLE ai_chain_snapshots ADD COLUMN ${colDef}`);
      changed = true;
    }
  }
  const existingGuidanceCols = new Set(
    all('PRAGMA table_info(capex_guidance_records)').map((c) => c.name)
  );
  for (const colDef of GUIDANCE_RECORD_NEW_COLUMNS) {
    const colName = colDef.split(' ')[0];
    if (!existingGuidanceCols.has(colName)) {
      db.run(`ALTER TABLE capex_guidance_records ADD COLUMN ${colDef}`);
      changed = true;
    }
  }
  // API key 哈希化（116号，2026-07-30）：明文 key 是"备份仓/日志泄漏=全部已售密钥泄漏"的
  // 单点。加 key_hash 列（sha256），存量明文 key 迁移为哈希+前缀展示；完整 key 仅签发时
  // 返回一次（业界标准）。幂等：只处理 key_hash IS NULL 且 key 仍是完整格式的行
  const existingKeyCols = new Set(all('PRAGMA table_info(api_keys)').map((c) => c.name));
  if (!existingKeyCols.has('key_hash')) {
    db.run('ALTER TABLE api_keys ADD COLUMN key_hash TEXT');
    changed = true;
  }
  // JWT 吊销支持（116号）：token_min_iat 之前签发的 token 一律拒绝（改密/怀疑泄漏时置为当前时间）
  const existingUserCols = new Set(all('PRAGMA table_info(users)').map((c) => c.name));
  if (!existingUserCols.has('token_min_iat')) {
    db.run('ALTER TABLE users ADD COLUMN token_min_iat INTEGER');
    changed = true;
  }
  // 用户管理（123号）：禁用位 + 订阅到期时间（is_subscribed 由此激活：到期语义见 isSubscriptionActive）
  if (!existingUserCols.has('disabled')) {
    db.run('ALTER TABLE users ADD COLUMN disabled INTEGER DEFAULT 0');
    changed = true;
  }
  if (!existingUserCols.has('subscription_expires_at')) {
    db.run('ALTER TABLE users ADD COLUMN subscription_expires_at TEXT');
    changed = true;
  }
  // 付费档位（2026-12-25 Stripe 接入）：记录用户购买的档位 pro/builder/enterprise，
  // 生效档位 = 订阅有效 ? subscription_tier : free（见 effectiveTierFor）
  if (!existingUserCols.has('subscription_tier')) {
    db.run('ALTER TABLE users ADD COLUMN subscription_tier TEXT');
    changed = true;
  }
  // 客户自助门户（2026-12-26）：记录 Stripe 客户与当前订阅，用于门户会话与升级后停掉旧订阅
  if (!existingUserCols.has('stripe_customer_id')) {
    db.run('ALTER TABLE users ADD COLUMN stripe_customer_id TEXT');
    changed = true;
  }
  if (!existingUserCols.has('stripe_subscription_id')) {
    db.run('ALTER TABLE users ADD COLUMN stripe_subscription_id TEXT');
    changed = true;
  }
  // API key 归属用户（123号）：可空——存量 key 与匿名签发 key 不强制归属
  if (!existingKeyCols.has('user_id')) {
    db.run('ALTER TABLE api_keys ADD COLUMN user_id INTEGER');
    changed = true;
  }
  const plainKeys = all("SELECT id, key FROM api_keys WHERE key_hash IS NULL AND key NOT LIKE '%…'");
  for (const row of plainKeys) {
    db.run('UPDATE api_keys SET key_hash = ?, key = ? WHERE id = ?',
      [sha256Hex(row.key), `${row.key.slice(0, 12)}…`, row.id]);
    changed = true;
  }
  if (plainKeys.length) console.log(`[migrate] 116号：${plainKeys.length} 个明文 API key 已哈希化（仅存前缀+sha256）`);
  // api_usage 历史底账同款脱敏：identifier 'key:<完整key>' → 'key:<前缀12位>'（同前缀合并计数）
  const longUsage = all("SELECT COUNT(*) AS n FROM api_usage WHERE identifier LIKE 'key:%' AND length(identifier) > 16")[0];
  if (longUsage?.n > 0) {
    db.run(`
      INSERT INTO api_usage (day, identifier, count)
      SELECT day, 'key:' || substr(identifier, 5, 12), SUM(count) FROM api_usage
      WHERE identifier LIKE 'key:%' AND length(identifier) > 16 GROUP BY day, substr(identifier, 5, 12)
      ON CONFLICT(day, identifier) DO UPDATE SET count = count + excluded.count
    `);
    db.run("DELETE FROM api_usage WHERE identifier LIKE 'key:%' AND length(identifier) > 16");
    console.log(`[migrate] 116号：${longUsage.n} 条 api_usage 明文 key 底账已脱敏为前缀`);
    changed = true;
  }
  if (changed) persist();
  patchGuidanceData();
  patchMsftFy27Q1Guidance();
}

function sha256Hex(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

// 115号一次性数据补丁（2026-07-30）：MSFT FY26Q4 财报当晚 web 检索命中财报前预览稿，
// 指引字段落档为旧计划/分析师推测（本机与云端各自污染）。按 accession 定点覆盖为
// 财报后多源核实值；幂等（以 'restated' 关键词判断是否已修），云端/本机部署即收敛。
// 检索 prompt 已同步加"只采用财报后报道"护栏，防同类复发（fetch-guidance.js）。
function patchGuidanceData() {
  const msft = all(`SELECT id FROM capex_guidance_records
    WHERE accession = '0001193125-26-323632'
      AND (fy_guidance IS NULL OR fy_guidance NOT LIKE '%restated%')`);
  const meta = all(`SELECT id FROM capex_guidance_records
    WHERE accession = '0001628280-26-050596' AND forward_guidance LIKE '%Analyst%'`);
  // 117号（2026-07-31）：AMZN Q2 财报当晚 web 检索命中"旧指引回声"（本机档为分析师 consensus
  // 推算、云端档为旧计划 $200B maintained），实际电话会已上修至 ~$220B（内存/硬件通胀+AI需求）。
  // 定点覆盖为人工核实值并标记 manual_verified（暂定档复检窗口跳过，防重检覆盖）
  const amzn = all(`SELECT id FROM capex_guidance_records
    WHERE accession = '0001018724-26-000024'
      AND (fy_guidance IS NULL OR fy_guidance NOT LIKE '%220%')`);
  if (!msft.length && !meta.length && !amzn.length) return;
  if (msft.length) {
    db.run(`UPDATE capex_guidance_records SET
        direction = 'maintain', confidence = 'high',
        quote = 'CFO Amy Hood: calendar 2026 investment plans unchanged; extending useful life of datacenter/office buildings from 15 to 25 years (and shifting more future datacenter leases to operating leases) restates CY2026 capex+finance leases to ~$175B, comparable to the prior ~$190B — no change in actual spending. Q4 capex+finance leases $41B (+70% YoY), cash PP&E $35.8B. FY27 Q1 capex expected to exceed $50B; FY27 capex to grow YoY.',
        fy_guidance = 'CY2026 ~$175B capex+finance leases (restated from ~$190B by useful-life accounting change 15y->25y; actual spending unchanged)',
        forward_guidance = 'FY2027 Q1 capex >$50B; FY2027 capex expected to grow YoY on demand exceeding capacity',
        sources = '["https://www.cnbc.com/2026/07/29/microsoft-msft-q4-earnings-report-2026.html","https://www.theregister.com/software/2026/07/30/microsoft-earnings-q4-26-cloud-brings-revenue-rain/5280798","https://www.zerohedge.com/markets/msft-bounces-after-revenue-beat-cloud-strength-capex-line","https://convergedigest.com/microsoft-plans-175-billion-in-2026-capital-spending/"]'
      WHERE accession = '0001193125-26-323632'`);
    console.log('[migrate] 115号补丁：MSFT FY26Q4 指引记录已由预览稿污染值修正为财报后核实值');
  }
  if (meta.length) {
    // 分析师推测不是管理层指引——置空，方向/全年区间(新闻稿原文)不动
    db.run(`UPDATE capex_guidance_records SET forward_guidance = NULL
      WHERE accession = '0001628280-26-050596'`);
    console.log('[migrate] 115号补丁：META 前瞻指引字段清除分析师推测（非管理层表述）');
  }
  if (amzn.length) {
    db.run(`UPDATE capex_guidance_records SET
        direction = 'raise', confidence = 'high', source = 'web', manual_verified = 1,
        quote = 'Amazon raised its FY2026 cash capex guidance to approximately $220B, up from about $200B, citing industry-wide memory/hardware cost inflation and AI/cloud demand. Q2 cash capex was $53.1B. CEO Andy Jassy: even at $220B, 2026-2027 compute supply will not fully meet customer demand; part of 2028 capacity already committed; AWS backlog $496B.',
        fy_guidance = 'FY2026 ~$220B cash capex, raised from ~$200B (memory/hardware cost inflation + AI demand)',
        forward_guidance = '2026-2027 compute supply below demand; part of 2028 capacity pre-committed; AWS backlog $496B; DC life 30+ yrs, servers/network breakeven <3 yrs',
        sources = '["https://www.cnbc.com/2026/07/30/amazon-amzn-q2-earnings-report-2026.html","https://www.moomoo.com/news/post/73849133","https://www.cls.cn/detail/2442056"]',
        qtr_end = '2026-06-30', qtr_capex = 53100000000, qtr_capex_yoy = 64.9,
        ttm_capex = 171903000000, ttm_capex_yoy = NULL
      WHERE accession = '0001018724-26-000024'`);
    console.log('[migrate] 117号补丁：AMZN Q2 指引记录已由旧指引回声修正为财报后核实值（上修至~$220B）并人工定档');
  }
  persist();
}

function persist() {
  if (!db) return;
  const data = db.export();
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  // 先写临时文件再原子改名：进程在写入中途被杀不会留下截断的 db 文件。
  // 临时文件名带 pid：本地开发双实例/nodemon 重启重叠时固定名会互相截断写入，
  // rename 后可能落下损坏文件（生产单容器不触发，属本地开发防护）
  const tmpPath = `${DB_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, Buffer.from(data));
  fs.renameSync(tmpPath, DB_PATH);
}

function initSchema() {
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      email_alerts INTEGER DEFAULT 1,
      is_subscribed INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS signal_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      monetary_signal TEXT NOT NULL,
      fiscal_signal TEXT NOT NULL,
      admin_signal TEXT NOT NULL,
      ai_supply_signal TEXT NOT NULL DEFAULT 'neutral',
      final_signal TEXT NOT NULL,
      fred_rate REAL,
      fred_rate_prev REAL,
      fred_balance_sheet REAL,
      fred_balance_sheet_prev REAL,
      fred_core_pce REAL,
      fred_trimmed_pce REAL,
      fred_unemployment REAL,
      rate_decision_date TEXT,
      balance_sheet_period_date TEXT,
      balance_sheet_release_date TEXT,
      balance_sheet_status TEXT,
      core_pce_period_date TEXT,
      core_pce_release_date TEXT,
      trimmed_pce_period_date TEXT,
      trimmed_pce_release_date TEXT,
      unemployment_period_date TEXT,
      unemployment_release_date TEXT,
      fred_core_pce_prev REAL,
      fred_trimmed_pce_prev REAL,
      fred_unemployment_prev REAL,
      fred_trimmed_pce_1m REAL,
      fred_trimmed_pce_1m_prev REAL,
      trimmed_pce_1m_period_date TEXT,
      trimmed_pce_1m_release_date TEXT,
      fred_trimmed_pce_12m REAL,
      fred_trimmed_pce_12m_prev REAL,
      trimmed_pce_12m_period_date TEXT,
      trimmed_pce_12m_release_date TEXT,
      fiscal_auto_signal TEXT,
      fiscal_deficit_ttm REAL,
      fiscal_deficit_ttm_prev REAL,
      fiscal_deficit_change_pct REAL,
      fiscal_period_date TEXT,
      fiscal_release_date TEXT,
      admin_auto_signal TEXT,
      epu_trade REAL,
      epu_trade_percentile REAL,
      epu_trade_period_date TEXT,
      ai_supply_auto_signal TEXT,
      ai_market_signal TEXT,
      ai_fundamental_signal TEXT,
      smh_spy_rel_return_pct REAL,
      semi_ip_yoy REAL,
      semi_ip_period_date TEXT,
      semi_ip_release_date TEXT,
      model_usage_trend_pct REAL,
      capex_yoy REAL,
      ai_bubble_warning INTEGER,
      sahm_value REAL,
      sahm_period_date TEXT,
      sahm_release_date TEXT,
      sahm_lock_active INTEGER,
      reactive_adjustment_lock_active INTEGER,
      reactive_adjustment_lock_trigger_bp REAL,
      fiscal_stale INTEGER,
      admin_stale INTEGER,
      ai_supply_stale INTEGER,
      epu_daily REAL,
      epu_daily_percentile REAL,
      epu_daily_period_date TEXT,
      oil_wti REAL,
      oil_change_30d_pct REAL,
      oil_period_date TEXT,
      oil_source TEXT,
      fiscal_outlays_ttm REAL,
      fiscal_outlays_ttm_prev REAL,
      fiscal_outlays_change_pct REAL,
      credit_spread REAL,
      credit_spread_percentile REAL,
      credit_spread_90d_widen_bp REAL,
      credit_spread_period_date TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS watchlist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      symbol TEXT NOT NULL,
      added_at TEXT DEFAULT (datetime('now')),
      UNIQUE(user_id, symbol),
      FOREIGN KEY(user_id) REFERENCES users(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS admin_signal_overrides (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      signal TEXT NOT NULL,
      expires_at TEXT,
      note TEXT,
      set_by TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS alert_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE,
      enabled INTEGER DEFAULT 1,
      FOREIGN KEY(user_id) REFERENCES users(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS ai_chain_bottleneck (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stage TEXT NOT NULL,
      note TEXT,
      set_by TEXT,
      updated_at TEXT DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS api_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT UNIQUE NOT NULL,
      name TEXT,
      tier TEXT NOT NULL DEFAULT 'free',
      disabled INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS api_usage (
      day TEXT NOT NULL,
      identifier TEXT NOT NULL,
      count INTEGER NOT NULL,
      PRIMARY KEY (day, identifier)
    )
  `);

  // 按次调用明细（123号用户管理）：保留30天（pruneCallLogs 每日清理），长期底账仍是 api_usage。
  // 写路径必须批量（insertCallLogs 一次 persist）——sql.js 逐条写是 O(库体积) 的全库导出
  db.run(`
    CREATE TABLE IF NOT EXISTS api_call_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT NOT NULL,
      user_id INTEGER,
      key_id INTEGER,
      identifier TEXT,
      channel TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      status INTEGER
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_call_logs_ts ON api_call_logs(ts)');
  db.run('CREATE INDEX IF NOT EXISTS idx_call_logs_user ON api_call_logs(user_id, ts)');

  // 盘中风险雷达事件（2026-12-26）：同日同条件同方向只记一次；与 signal_snapshots 完全独立
  db.run(`
    CREATE TABLE IF NOT EXISTS risk_radar_events (
      date TEXT NOT NULL,
      condition TEXT NOT NULL,
      direction TEXT NOT NULL,
      value REAL,
      detail TEXT,
      ts TEXT NOT NULL,
      alerted INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (date, condition, direction)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS daily_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      content_zh TEXT,
      content_en TEXT,
      model TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS ai_chain_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      auto_bottleneck TEXT,
      stage_metrics TEXT,
      model_usage_trend_pct REAL,
      model_usage_latest_tokens REAL,
      model_usage_as_of TEXT,
      capex_yoy REAL,
      capex_ttm REAL,
      capex_prev_ttm REAL,
      capex_qtr_yoy REAL,
      capex_qtr_sum REAL,
      capex_qtr_prev_year_sum REAL,
      capex_qtr_end TEXT,
      bubble_warning INTEGER DEFAULT 0,
      bubble_reasons TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS capex_guidance_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      symbol TEXT NOT NULL,
      filing_date TEXT,
      accession TEXT NOT NULL UNIQUE,
      direction TEXT,
      quote TEXT,
      confidence TEXT,
      auto_event_created INTEGER DEFAULT 0,
      source TEXT,
      fy_guidance TEXT,
      forward_guidance TEXT,
      sources TEXT,
      qtr_end TEXT,
      qtr_capex REAL,
      qtr_capex_yoy REAL,
      ttm_capex REAL,
      ttm_capex_yoy REAL,
      manual_verified INTEGER,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
}

// --- 通用查询工具 ---

function all(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function get(sql, params = []) {
  const rows = all(sql, params);
  return rows[0] || null;
}

function run(sql, params = []) {
  // sql.js 对 undefined 抛 "unknown type"——统一归一为 null（字段演进期新旧键名并存时的防护）
  db.run(sql, params.map(p => (p === undefined ? null : p)));
  persist();
}

// 用户侧写入监听（server 启动时注册为防抖 GitHub 备份）：
// 用户注册/自选股/override/API key 是收费产品核心资产，只靠每日 cron 备份
// 在非持久化文件系统上有最长24小时的丢失窗口；写后即时备份把窗口收窄到分钟级。
// 用回调而非直接 import backup.js，避免 storage↔backup 循环依赖。
let userWriteListener = null;
export function setUserWriteListener(fn) { userWriteListener = fn; }
function notifyUserWrite() { try { userWriteListener?.(); } catch { /* 备份钩子不砸写路径 */ } }

// --- Users ---

export async function createUser(email, passwordHash) {
  await getDb();
  // 两条写在同一事务：若分两次 run（各自 persist），第二条失败会留下无订阅行的用户，
  // getAlertSubscribers 的 INNER JOIN 将静默漏发该用户的所有信号告警
  db.run('BEGIN');
  try {
    db.run('INSERT INTO users (email, password_hash) VALUES (?, ?)', [email, passwordHash]);
    db.run(
      'INSERT INTO alert_subscriptions (user_id, enabled) SELECT id, 1 FROM users WHERE email = ?',
      [email]
    );
    db.run('COMMIT');
  } catch (err) {
    db.run('ROLLBACK');
    throw err;
  }
  persist();
  notifyUserWrite();
  return getUserByEmail(email);
}

export async function getUserByEmail(email) {
  await getDb();
  // 大小写不敏感（2026-07-30）：注册/登录侧已归一为小写，但存量账号可能是混合大小写，
  // 精确匹配会让这些老账号在归一化后无法登录
  return get('SELECT * FROM users WHERE lower(email) = lower(?)', [email]);
}

export async function getUserById(id) {
  await getDb();
  return get('SELECT * FROM users WHERE id = ?', [id]);
}

export async function updateUserAlerts(userId, enabled) {
  await getDb();
  run('UPDATE users SET email_alerts = ? WHERE id = ?', [enabled ? 1 : 0, userId]);
  notifyUserWrite();
}

// JWT 吊销（116号）：置 token_min_iat=now 使该用户所有既发 token 失效（需重新登录）
export async function revokeUserTokens(userId) {
  await getDb();
  const now = Math.floor(Date.now() / 1000);
  run('UPDATE users SET token_min_iat = ? WHERE id = ?', [now, userId]);
  notifyUserWrite();
  return now;
}

// --- 用户管理（123号，仅管理端使用）---

/**
 * 订阅有效判定（单一口径，到期降级/前端展示/列表统计共用）：
 * is_subscribed=1 且（无到期时间=永久 或 到期时间在未来）
 */
export function isSubscriptionActive(user) {
  if (!user || !user.is_subscribed) return false;
  if (!user.subscription_expires_at) return true;
  return user.subscription_expires_at > isoUtcNow();
}

const TIER_RANK = ['enterprise', 'builder', 'pro'];

/**
 * 生效付费档（2026-12-25）：订阅有效时取「用户记录档位 ∪ 名下有效 key 档位」中最高的一档，
 * 订阅无效/过期一律 free。兜底为 pro：老的手工订阅用户没有 subscription_tier 列值，
 * 他们通常是管理员手工签发 pro key 的场景。
 */
export function effectiveTierFor(user, keyTiers = []) {
  if (!isSubscriptionActive(user)) return 'free';
  const candidates = [user.subscription_tier, ...keyTiers].filter(Boolean);
  const best = TIER_RANK.find(t => candidates.includes(t));
  if (best) return best;
  // 132号：显式 free（管理员降档 / Stripe 到期写成 free）必须就是 free。
  // 原实现只认 TIER_RANK 三档，找不到就兜底 pro——把显式 free 的订阅用户也算成 Pro（配额/自选股全按 pro）
  if (user.subscription_tier === 'free') return 'free';
  // 历史手工订阅用户没有 subscription_tier 列值（NULL），兜底 pro
  return 'pro';
}

/** 某用户的生效付费档（自选股上限等非 API 配额场景用） */
export async function getUserEffectiveTier(userId) {
  await getDb();
  const u = get('SELECT id, is_subscribed, subscription_expires_at, subscription_tier FROM users WHERE id = ?', [userId]);
  if (!u) return 'free';
  const keyTiers = all('SELECT tier FROM api_keys WHERE user_id = ? AND disabled = 0', [userId]).map(r => r.tier);
  return effectiveTierFor(u, keyTiers);
}

/**
 * 用户列表+聚合统计：注册时间/订阅状态/禁用态/名下key数/调用总量/近7天/近30天/最后调用。
 * 调用量口径 = api_call_logs（30天窗口内精确）∪ api_usage（key前缀历史总量，400天底账）——
 * web 渠道只有 30 天明细；开放API总量以 api_usage 为准（identifier 经 api_keys.user_id 归属）
 */
export async function listUsersWithStats({ search = '', limit = 50, offset = 0 } = {}) {
  await getDb();
  const where = search ? 'WHERE u.email LIKE ?' : '';
  const params = search ? [`%${search}%`] : [];
  const totalRow = get(`SELECT COUNT(*) AS n FROM users u ${where}`, params);
  const users = all(`
    SELECT u.id, u.email, u.created_at, u.is_subscribed, u.subscription_expires_at,
           u.subscription_tier, u.disabled, u.email_alerts,
           (SELECT COUNT(*) FROM api_keys k WHERE k.user_id = u.id) AS key_count
    FROM users u ${where}
    ORDER BY u.id DESC LIMIT ? OFFSET ?
  `, [...params, limit, offset]);

  const since7 = `${isoDaysAgo(7)} 00:00:00`;
  const todayStr = new Date().toISOString().slice(0, 10);
  // key前缀→user_id 映射一次取出（api_keys.key 列存 'sk_ss_xxx…' 前缀展示串，
  // 前12位恰与 api_usage 的 'key:<前缀>' identifier 对应）
  const keyMap = all("SELECT user_id, 'key:' || substr(key, 1, 12) AS ident FROM api_keys WHERE user_id IS NOT NULL");
  const identByUser = new Map();
  for (const k of keyMap) {
    if (!identByUser.has(k.user_id)) identByUser.set(k.user_id, []);
    identByUser.get(k.user_id).push(k.ident);
  }
  for (const u of users) {
    // 明细窗口内统计（web+v1+mcp 全渠道，30天保留期）
    const logStats = get(`
      SELECT COUNT(*) AS total30,
             SUM(CASE WHEN ts >= ? THEN 1 ELSE 0 END) AS total7,
             SUM(CASE WHEN ts >= ? AND channel != 'web' THEN 1 ELSE 0 END) AS apiToday,
             SUM(CASE WHEN channel = 'web' THEN 1 ELSE 0 END) AS web30,
             MAX(ts) AS last_call
      FROM api_call_logs WHERE user_id = ?
    `, [since7, `${todayStr} 00:00:00`, u.id]);
    u.total_30d = logStats?.total30 || 0;
    u.total_7d = logStats?.total7 || 0;
    u.api_today = logStats?.apiToday || 0;
    // 125号审查#5：调用总量口径 = api_usage 底账(开放API 400天,已含近30天的 v1/mcp) + web明细。
    // 旧口径把 total_30d(全渠道)整个加上 → 近30天的 v1/mcp 被双计
    u.web_30d = logStats?.web30 || 0;
    u.last_call_at = logStats?.last_call || null;
    u.subscription_active = isSubscriptionActive(u) ? 1 : 0;
    // 生效配额档（今日剩余额度展示用）：订阅有效时取用户记录档位与名下有效 key 档位的最高者，
    // 订阅过期一律降 free；无 key 为 null
    const tiers = all('SELECT tier FROM api_keys WHERE user_id = ? AND disabled = 0', [u.id]).map(r => r.tier);
    u.effective_tier = tiers.length ? effectiveTierFor(u, tiers) : null;
    // 开放API历史总量（api_usage 400天底账，经名下 key 归属）
    const idents = identByUser.get(u.id) || [];
    u.api_total_alltime = idents.length
      ? (get(`SELECT COALESCE(SUM(count),0) AS n FROM api_usage WHERE identifier IN (${idents.map(() => '?').join(',')})`, idents)?.n || 0)
      : 0;
  }
  return { total: totalRow?.n || 0, users };
}

function isoDaysAgo(n) {
  return new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
}

/** 管理员编辑用户：禁用位 / 订阅到期时间（设到期时间即视为订阅用户，清空到期+取消订阅用 subscribed=false） */
export async function updateUserAdmin(userId, { disabled, subscribed, subscriptionExpiresAt, subscriptionTier, stripeCustomerId, stripeSubscriptionId } = {}) {
  await getDb();
  const sets = [];
  const params = [];
  if (disabled !== undefined) { sets.push('disabled = ?'); params.push(disabled ? 1 : 0); }
  if (subscribed !== undefined) { sets.push('is_subscribed = ?'); params.push(subscribed ? 1 : 0); }
  if (subscriptionExpiresAt !== undefined) { sets.push('subscription_expires_at = ?'); params.push(subscriptionExpiresAt); }
  if (subscriptionTier !== undefined) { sets.push('subscription_tier = ?'); params.push(subscriptionTier); }
  if (stripeCustomerId !== undefined) { sets.push('stripe_customer_id = ?'); params.push(stripeCustomerId); }
  if (stripeSubscriptionId !== undefined) { sets.push('stripe_subscription_id = ?'); params.push(stripeSubscriptionId); }
  if (!sets.length) return getUserById(userId);
  params.push(userId);
  run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, params);
  notifyUserWrite();
  return getUserById(userId);
}

/** 用户用量详情：按日序列 + 端点TOP + 明细分页（窗口=api_call_logs 保留期30天） */
export async function getUserUsageDetail(userId, { days = 30, channel = null, limit = 100, offset = 0 } = {}) {
  await getDb();
  const since = `${isoDaysAgo(Math.min(days, 30))} 00:00:00`;
  const chFilter = channel ? 'AND channel = ?' : '';
  const chParams = channel ? [channel] : [];
  const daily = all(`
    SELECT substr(ts, 1, 10) AS day, channel, COUNT(*) AS count
    FROM api_call_logs WHERE user_id = ? AND ts >= ? ${chFilter}
    GROUP BY day, channel ORDER BY day
  `, [userId, since, ...chParams]);
  const endpoints = all(`
    SELECT endpoint, channel, COUNT(*) AS count, MAX(ts) AS last_call
    FROM api_call_logs WHERE user_id = ? AND ts >= ? ${chFilter}
    GROUP BY endpoint, channel ORDER BY count DESC LIMIT 20
  `, [userId, since, ...chParams]);
  const totalRow = get(`SELECT COUNT(*) AS n FROM api_call_logs WHERE user_id = ? AND ts >= ? ${chFilter}`,
    [userId, since, ...chParams]);
  const logs = all(`
    SELECT ts, channel, endpoint, status FROM api_call_logs
    WHERE user_id = ? AND ts >= ? ${chFilter}
    ORDER BY ts DESC, id DESC LIMIT ? OFFSET ?
  `, [userId, since, ...chParams, limit, offset]);
  return { daily, endpoints, logs, total: totalRow?.n || 0 };
}

/** 全局功能热度（资源投放依据）：近 N 天各端点调用量与独立用户数（含匿名/key流量，user_id 可空） */
export async function getEndpointStats(days = 30) {
  await getDb();
  const since = `${isoDaysAgo(Math.min(days, 30))} 00:00:00`;
  return all(`
    SELECT endpoint, channel, COUNT(*) AS count,
           COUNT(DISTINCT user_id) AS user_count,
           COUNT(DISTINCT identifier) AS identifier_count,
           MAX(ts) AS last_call
    FROM api_call_logs WHERE ts >= ?
    GROUP BY endpoint, channel ORDER BY count DESC LIMIT 50
  `, [since]);
}

/** 批量写入调用明细（单事务+prepared statement，一次 persist；125号审查#4：
 *  5000条独立 db.run 各自隐式事务实测 ~634ms 阻塞事件循环，BEGIN/COMMIT 后 ~32ms） */
export async function insertCallLogs(entries) {
  await getDb();
  if (!entries.length) return;
  db.run('BEGIN');
  try {
    const stmt = db.prepare(
      'INSERT INTO api_call_logs (ts, user_id, key_id, identifier, channel, endpoint, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    for (const e of entries) {
      stmt.run([e.ts, e.userId ?? null, e.keyId ?? null, e.identifier ?? null, e.channel, e.endpoint, e.status ?? null]);
    }
    stmt.free();
    db.run('COMMIT');
  } catch (err) {
    db.run('ROLLBACK');
    throw err;
  }
  persist();
}

/** 清理超过保留期的明细（30天）；与 pruneApiUsage 同节奏每日调用 */
export async function pruneCallLogs(beforeTs) {
  await getDb();
  db.run('DELETE FROM api_call_logs WHERE ts < ?', [beforeTs]);
  persist();
}

// --- Signal Snapshots ---

export async function saveSignalSnapshot(data) {
  await getDb();
  run(`
    INSERT INTO signal_snapshots
    (date, monetary_signal, fiscal_signal, admin_signal, ai_supply_signal, final_signal,
     fred_rate, fred_rate_prev, fred_balance_sheet, fred_balance_sheet_prev,
     fred_core_pce, fred_trimmed_pce, fred_unemployment,
     rate_decision_date, balance_sheet_period_date, balance_sheet_release_date, balance_sheet_status,
     core_pce_period_date, core_pce_release_date, trimmed_pce_period_date, trimmed_pce_release_date,
     unemployment_period_date, unemployment_release_date,
     fred_core_pce_prev, fred_trimmed_pce_prev, fred_unemployment_prev,
     fred_trimmed_pce_1m, fred_trimmed_pce_1m_prev, trimmed_pce_1m_period_date, trimmed_pce_1m_release_date,
     fred_trimmed_pce_12m, fred_trimmed_pce_12m_prev, trimmed_pce_12m_period_date, trimmed_pce_12m_release_date,
     fiscal_auto_signal, fiscal_deficit_ttm, fiscal_deficit_ttm_prev, fiscal_deficit_change_pct,
     fiscal_period_date, fiscal_release_date,
     admin_auto_signal, epu_trade, epu_trade_percentile, epu_trade_period_date,
     ai_supply_auto_signal, ai_market_signal, ai_fundamental_signal,
     smh_spy_rel_return_pct, semi_ip_yoy, semi_ip_period_date, semi_ip_release_date,
     model_usage_trend_pct, capex_yoy, ai_bubble_warning,
     sahm_value, sahm_period_date, sahm_release_date,
     sahm_lock_active, reactive_adjustment_lock_active, reactive_adjustment_lock_trigger_bp,
     fiscal_stale, admin_stale, ai_supply_stale,
     epu_daily, epu_daily_percentile, epu_daily_period_date,
     oil_wti, oil_change_30d_pct, oil_period_date, oil_source,
     fiscal_outlays_ttm, fiscal_outlays_ttm_prev, fiscal_outlays_change_pct,
     credit_spread, credit_spread_percentile, credit_spread_90d_widen_bp, credit_spread_period_date,
     yield_curve_spread, yield_curve_inverted_days, yield_curve_period_date,
     sahm_lock_since, reactive_adjustment_lock_since, final_downgrade_pending_since,
     final_downgrade_pending_candidate,
     spx_close, spx_ma10m, spx_above_sma10, oil_level_low,
     capex_qtr_yoy, capex_qtr_end, capex_signal, capex_qtr_prev_qtr_yoy, monetary_stale, usage_divergence,
     rate_source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    data.date, data.monetarySignal, data.fiscalSignal, data.adminSignal, data.aiSupplySignal || 'neutral', data.finalSignal,
    data.fredRate, data.fredRatePrev, data.fredBalanceSheet, data.fredBalanceSheetPrev,
    data.fredCorePce, data.fredTrimmedPce, data.fredUnemployment,
    data.rateDecisionDate, data.balanceSheetPeriodDate, data.balanceSheetReleaseDate, data.balanceSheetStatus,
    data.corePcePeriodDate, data.corePceReleaseDate, data.trimmedPcePeriodDate, data.trimmedPceReleaseDate,
    data.unemploymentPeriodDate, data.unemploymentReleaseDate,
    data.fredCorePcePrev, data.fredTrimmedPcePrev, data.fredUnemploymentPrev,
    data.fredTrimmedPce1m, data.fredTrimmedPce1mPrev, data.trimmedPce1mPeriodDate, data.trimmedPce1mReleaseDate,
    data.fredTrimmedPce12m, data.fredTrimmedPce12mPrev, data.trimmedPce12mPeriodDate, data.trimmedPce12mReleaseDate,
    data.fiscalAutoSignal, data.fiscalDeficitTtm, data.fiscalDeficitTtmPrev, data.fiscalDeficitChangePct,
    data.fiscalPeriodDate, data.fiscalReleaseDate,
    data.adminAutoSignal, data.epuTrade, data.epuTradePercentile, data.epuTradePeriodDate,
    data.aiSupplyAutoSignal, data.aiMarketSignal, data.aiFundamentalSignal,
    data.smhSpyRelReturnPct, data.semiIpYoy, data.semiIpPeriodDate, data.semiIpReleaseDate,
    data.modelUsageTrendPct, data.capexYoY, data.aiBubbleWarning,
    data.sahmValue, data.sahmPeriodDate, data.sahmReleaseDate,
    data.sahmLockActive, data.reactiveAdjustmentLockActive, data.reactiveAdjustmentLockTriggerBp,
    data.fiscalStale ? 1 : 0, data.adminStale ? 1 : 0, data.aiSupplyStale ? 1 : 0,
    data.epuDaily, data.epuDailyPercentile, data.epuDailyPeriodDate,
    data.oilWti, data.oilChange30dPct, data.oilPeriodDate, data.oilSource,
    data.fiscalOutlaysTtm, data.fiscalOutlaysTtmPrev, data.fiscalOutlaysChangePct,
    data.creditSpread, data.creditSpreadPercentile, data.creditSpread90dWidenBp, data.creditSpreadPeriodDate,
    data.yieldCurveSpread, data.yieldCurveInvertedDays, data.yieldCurvePeriodDate,
    data.sahmLockSince, data.reactiveAdjustmentLockSince, data.finalDowngradePendingSince,
    data.finalDowngradePendingCandidate,
    data.spxClose, data.spxMa10m, data.spxAboveSma10, data.oilLevelLow,
    data.capexQtrYoY, data.capexQtrEnd, data.capexSignal, data.capexQtrPrevQtrYoY,
    data.monetaryStale ? 1 : 0, data.usageDivergence ? 1 : 0,
    data.rateSource ?? 'fred',
  ]);
}

/** 雷达事件入库，返回新增的事件（当日已有的忽略） */
export async function addRadarEvents(date, events) {
  await getDb();
  const fresh = events.filter(e => !get(
    'SELECT 1 AS x FROM risk_radar_events WHERE date = ? AND condition = ? AND direction = ?', [date, e.condition, e.direction]));
  for (const e of fresh) {
    run('INSERT INTO risk_radar_events (date, condition, direction, value, detail, ts) VALUES (?, ?, ?, ?, ?, ?)',
      [date, e.condition, e.direction, e.value, e.detail, new Date().toISOString()]);
  }
  return fresh;
}

export async function getUnalertedRadarEvents(date) {
  await getDb();
  return all('SELECT * FROM risk_radar_events WHERE date = ? AND alerted = 0 ORDER BY ts', [date]);
}

export async function markRadarEventsAlerted(date, events) {
  await getDb();
  for (const e of events) {
    run('UPDATE risk_radar_events SET alerted = 1 WHERE date = ? AND condition = ? AND direction = ?', [date, e.condition, e.direction]);
  }
}

export async function getLatestSnapshot() {
  await getDb();
  return get('SELECT * FROM signal_snapshots ORDER BY date DESC, id DESC LIMIT 1');
}

/**
 * 就地把某一条快照的指定列更新为新值（127号，FOMC 决议日即时重算专用）。
 * 与 saveSignalSnapshot 的区别：后者 INSERT 一整行（新快照），本函数 UPDATE 既有行——
 * 决议日 14:00 的重算必须落在"今天这条"快照上，不能新增一条（否则时间轴出现同日两条、
 * track record 采样点被污染）。只允许更新白名单列名，杜绝调用方写错列造成静默丢字段。
 * @param {number} id - signal_snapshots.id
 * @param {object} patch - { column: value }，须在白名单内
 * @returns {Promise<number>} 实际更新的列数
 */
const SNAPSHOT_PATCHABLE_COLUMNS = new Set([
  'monetary_signal', 'fiscal_signal', 'fiscal_auto_signal', 'final_signal',
  'fred_rate', 'fred_rate_prev', 'rate_source',
  'rate_decision_date', 'sahm_lock_active', 'reactive_adjustment_lock_active',
  'reactive_adjustment_lock_trigger_bp', 'sahm_lock_since', 'reactive_adjustment_lock_since',
  'final_downgrade_pending_since', 'final_downgrade_pending_candidate',
  'fiscal_outlays_ttm', 'fiscal_outlays_ttm_prev', 'fiscal_outlays_change_pct',
  'fiscal_period_date', 'fiscal_release_date',
]);

export async function updateSnapshotFields(id, patch) {
  await getDb();
  const allKeys = Object.keys(patch || {});
  const keys = allKeys.filter(k => SNAPSHOT_PATCHABLE_COLUMNS.has(k));
  const dropped = allKeys.filter(k => !SNAPSHOT_PATCHABLE_COLUMNS.has(k));
  if (dropped.length) console.warn('[storage] updateSnapshotFields dropped non-patchable keys:', dropped.join(', '));
  if (!keys.length) return 0;
  const sets = keys.map(k => `${k} = ?`).join(', ');
  run(`UPDATE signal_snapshots SET ${sets} WHERE id = ?`, [...keys.map(k => patch[k]), id]);
  return keys.length;
}

/**
 * 复制一条既有快照为 date 当天的新行并套用 patch（事件即时刷新专用）。
 * 事件发生在美东当天而当天 21:00 还没出快照时，最新一行是昨天的——绝不能改昨天的行
 * （track record 被回填造假，且次日 cron 的"相对昨日的变化"告警与 S5 指令邮件会被吞掉），
 * 改为新建今天的行：其余字段沿用昨日，只覆盖事件影响的列，21:00 完整管道再写一行并接管。
 * @returns {Promise<number>} 写入的 patch 列数（1 起步，0 表示失败）
 */
export async function insertSnapshotForDate(prevId, date, patch = {}) {
  await getDb();
  const prev = get('SELECT * FROM signal_snapshots WHERE id = ?', [prevId]);
  if (!prev) return 0;
  const cols = all('PRAGMA table_info(signal_snapshots)').map(c => c.name)
    .filter(c => c !== 'id' && c !== 'created_at');
  const allKeys = Object.keys(patch || {});
  const keys = allKeys.filter(k => SNAPSHOT_PATCHABLE_COLUMNS.has(k));
  const dropped = allKeys.filter(k => !SNAPSHOT_PATCHABLE_COLUMNS.has(k));
  if (dropped.length) console.warn('[storage] insertSnapshotForDate dropped non-patchable keys:', dropped.join(', '));
  const row = { ...prev, ...Object.fromEntries(keys.map(k => [k, patch[k]])), date, provisional: 1 };
  run(`INSERT INTO signal_snapshots (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
    cols.map(c => (row[c] === undefined ? null : row[c])));
  return keys.length + 1;
}

export async function getSnapshotHistory(limit = 90) {
  await getDb();
  // 每天只取最新一条（服务重启会当天多次快照，时间轴按日展示即可）
  // limit == null：返回全部（网站 Track Record 公开存档不设限，用户 2026-12-26 拍板）
  const base = `
    SELECT * FROM signal_snapshots
    WHERE id IN (SELECT MAX(id) FROM signal_snapshots GROUP BY date)
    ORDER BY date DESC`;
  return limit == null ? all(base) : all(`${base} LIMIT ?`, [limit]);
}

// --- Admin Signal Overrides ---

export async function setAdminSignal(type, signal, expiresAt, note, setBy) {
  await getDb();
  run(`
    INSERT INTO admin_signal_overrides (type, signal, expires_at, note, set_by)
    VALUES (?, ?, ?, ?, ?)
  `, [type, signal, expiresAt || null, note || null, setBy || null]);
  notifyUserWrite();
}

export async function getActiveAdminSignal(type) {
  await getDb();
  // 语义（2026-07-30 审查修复）：最新一条记录代表管理员/自动检测的最后意图——
  // 先取最新再判过期，而非"过滤过期后取最新"（旧语义下短期 override 过期后，
  // 更早的一条永不过期 override 会"僵尸复活"静默改变维度信号）。
  // signal='auto' 为清除哨兵：显式撤销当前 override（含误报 N3 事件的人工清除路径）
  const row = get(`
    SELECT * FROM admin_signal_overrides
    WHERE type = ?
    ORDER BY created_at DESC, id DESC LIMIT 1
  `, [type]);
  if (!row) return null;
  if (row.signal === 'auto') return null;
  if (row.expires_at && row.expires_at <= isoUtcNow()) return null;
  return row;
}

// 与 SQLite datetime('now') 同格式的当前 UTC 时间串（字符串比较安全）
function isoUtcNow() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

export async function getAdminSignalHistory(limit = 50) {
  await getDb();
  return all(`
    SELECT * FROM admin_signal_overrides ORDER BY created_at DESC LIMIT ?
  `, [limit]);
}

export async function getAllOverrides() {
  const [fiscal, administrative, aiSupply, sahmLockClear, reactiveAdjustmentLockClear, capexGuidance] = await Promise.all([
    getActiveAdminSignal('fiscal'),
    getActiveAdminSignal('administrative'),
    getActiveAdminSignal('ai_supply'),
    getActiveAdminSignal('sahmLock'),
    getActiveAdminSignal('reactiveAdjustmentLock'),
    getActiveAdminSignal('capex_guidance'),
  ]);
  return { fiscal, administrative, aiSupply, sahmLockClear, reactiveAdjustmentLockClear, capexGuidance };
}

// 130号一次性数据补丁（2026-10-30，用户复盘指出）：MSFT FY27Q1 财报 web 检索把
// "CY2026 ~$170B（此前~$175B）due to 3P capacity delays…H2 capex to accelerate" 判为 cut，
// 自动录入 N3 收紧事件。实为第三方产能交付延迟致开支后移、下半年补回加码，不是需求收缩。
// 定点修正档案为 maintain 并人工定档（防 48h 复检窗口被 LLM 重新判 cut），撤销仍指向该条的
// 活动 N3 override（写 'auto' 清除哨兵，留审计痕迹）。幂等；本机与云端两套库各自启动即收敛。
// 检测 prompt 已加 cutDriver 归因、非需求原因下修归 maintain（fetch-guidance.js normalizeCutDirection）
function patchMsftFy27Q1Guidance() {
  const ACC = '0001193125-26-436122';
  const rec = all(`SELECT id FROM capex_guidance_records
    WHERE accession = ? AND direction = 'cut'`, [ACC]);
  if (rec.length) {
    db.run(`UPDATE capex_guidance_records SET
        direction = 'maintain', manual_verified = 1, auto_event_created = 0,
        fy_guidance = 'CY2026 ~$170B (prior ~$175B): timing shift from third-party capacity delivery delays, spend deferred to FY27 H2 not cancelled — counted as maintain. Q2 FY27 capex >$50B.'
      WHERE accession = ?`, [ACC]);
    console.log('[migrate] 130号补丁：MSFT FY27Q1 指引档 cut→maintain（3P 产能交付延迟致开支后移，非需求收缩）并人工定档');
  }
  const latest = all(`SELECT signal, note FROM admin_signal_overrides
    WHERE type = 'capex_guidance' ORDER BY created_at DESC, id DESC LIMIT 1`);
  const revoke = latest[0]?.signal === 'tight' && (latest[0].note || '').includes('MSFT 2026-10-28');
  if (revoke) {
    db.run(`INSERT INTO admin_signal_overrides (type, signal, expires_at, note, set_by)
      VALUES ('capex_guidance', 'auto', NULL, ?, 'migration-130')`,
      ['130号复盘撤销：MSFT 2026-10-28 "~$170B due to 3P capacity delays, H2 accelerate" 为交付延迟致开支后移，非需求驱动下修']);
    console.log('[migrate] 130号补丁：已撤销 MSFT 2026-10-28 误报的 N3 capex_guidance 收紧事件');
  }
  if (rec.length || revoke) persist();
}

// --- Capex 指引自动检测记录 ---

export async function getProcessedGuidanceAccessions() {
  await getDb();
  // 113号自愈迁移：direction='none' 且 source 为空的记录是补源前旧代码落的档
  // （旧语义"新闻稿未给指引"，未经 web 检索）——视为未完成检测，不算已处理。
  // 117号暂定档复检（2026-07-31，AMZN 实证）：财报当晚的 web 源检索反复出现"旧指引回声"
  // （电话会内容尚未被媒体充分覆盖，LLM 把财报前的旧计划当 maintain 落档，MSFT 预览稿
  // 污染的变体）——web 来源的记录在财报后 48 小时内视为**暂定档**，每日重检并 upsert 刷新
  // （次日媒体覆盖到位后自动纠正），窗口过后冻结；manual_verified=1（人工核实/补丁定档）跳过。
  // press_release 来源是公司原文，无此问题不复检。
  return all(`
    SELECT accession FROM capex_guidance_records
    WHERE NOT (direction = 'none' AND source IS NULL)
      AND NOT (source = 'web' AND (manual_verified IS NULL OR manual_verified = 0)
               AND filing_date >= date('now', '-2 day'))
  `).map(r => r.accession);
}

// 117号：人工核实定档（暂定档复检窗口跳过该记录，防自动重检覆盖人工修正值）
export async function setGuidanceManualVerified(accession) {
  await getDb();
  run('UPDATE capex_guidance_records SET manual_verified = 1 WHERE accession = ?', [accession]);
}

// 120号（M5）：复检纠偏需要读旧档比对方向（误报 N3 撤销判断）
export async function getGuidanceRecord(accession) {
  await getDb();
  return get('SELECT * FROM capex_guidance_records WHERE accession = ?', [accession]) || null;
}

export async function saveGuidanceRecord(rec) {
  await getDb();
  // accession 冲突时覆盖检测字段（upsert）：同一申报重复检测幂等（每日窗口重叠），
  // 且 113号自愈迁移重跑旧 none 记录时能覆盖为补源后的完整结果。
  // 120号：INSERT OR REPLACE 改 ON CONFLICT DO UPDATE——REPLACE 整行重建会把不在列清单里的
  // manual_verified 抹回 NULL（人工核实标记被自动流程静默清除，防御纵深缺口）；
  // DO UPDATE 只更新检测字段，manual_verified/created_at 保留
  run(`
    INSERT INTO capex_guidance_records
      (symbol, filing_date, accession, direction, quote, confidence, auto_event_created,
       source, fy_guidance, forward_guidance, sources,
       qtr_end, qtr_capex, qtr_capex_yoy, ttm_capex, ttm_capex_yoy)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(accession) DO UPDATE SET
      symbol = excluded.symbol, filing_date = excluded.filing_date,
      direction = excluded.direction, quote = excluded.quote, confidence = excluded.confidence,
      auto_event_created = excluded.auto_event_created, source = excluded.source,
      fy_guidance = excluded.fy_guidance, forward_guidance = excluded.forward_guidance,
      sources = excluded.sources, qtr_end = excluded.qtr_end,
      qtr_capex = excluded.qtr_capex, qtr_capex_yoy = excluded.qtr_capex_yoy,
      ttm_capex = excluded.ttm_capex, ttm_capex_yoy = excluded.ttm_capex_yoy
  `, [rec.symbol, rec.filingDate || null, rec.accession, rec.direction || 'none',
      rec.quote || null, rec.confidence || null, rec.autoEventCreated ? 1 : 0,
      rec.source || null, rec.fyGuidance || null, rec.forwardGuidance || null, rec.sources || null,
      rec.qtrEnd || null, rec.qtrCapex ?? null, rec.qtrCapexYoY ?? null,
      rec.ttmCapex ?? null, rec.ttmCapexYoY ?? null]);
}

/** 137号：只刷新某条记录的单季/TTM 数字，不动指引方向与引文 */
export async function updateGuidanceCapex(accession, s) {
  await getDb();
  run(`UPDATE capex_guidance_records SET qtr_end = ?, qtr_capex = ?, qtr_capex_yoy = ?, ttm_capex = ?, ttm_capex_yoy = ?
    WHERE accession = ?`, [s.qtrEnd, s.qtrCapex ?? null, s.qtrCapexYoY ?? null, s.ttmCapex ?? null, s.ttmCapexYoY ?? null, accession]);
}

/** 前端参考展示用：最近的指引记录。五家公司，取 20 条保证财报季中途未出新财报的公司不被挤掉 */
export async function getRecentGuidance(limit = 20) {
  await getDb();
  return all(`
    SELECT accession, symbol, filing_date, direction, quote, confidence, auto_event_created,
           source, fy_guidance, forward_guidance, sources,
           qtr_end, qtr_capex, qtr_capex_yoy, ttm_capex, ttm_capex_yoy, created_at
    FROM capex_guidance_records
    ORDER BY filing_date DESC, id DESC LIMIT ?
  `, [limit]);
}

// --- Watchlist ---

export async function getWatchlist(userId) {
  await getDb();
  return all('SELECT * FROM watchlist WHERE user_id = ? ORDER BY added_at DESC', [userId]);
}

export async function addToWatchlist(userId, symbol) {
  await getDb();
  run('INSERT OR IGNORE INTO watchlist (user_id, symbol) VALUES (?, ?)', [userId, symbol.toUpperCase()]);
  notifyUserWrite();
}

export async function getAllWatchlistSymbols() {
  await getDb();
  return all('SELECT DISTINCT symbol FROM watchlist').map(r => r.symbol);
}

export async function removeFromWatchlist(userId, symbol) {
  await getDb();
  run('DELETE FROM watchlist WHERE user_id = ? AND symbol = ?', [userId, symbol.toUpperCase()]);
  notifyUserWrite();
}

// --- Alert Subscribers ---

export async function getAlertSubscribers() {
  await getDb();
  // 禁用=封禁（125号用户拍板）：被禁用账户停发一切示警邮件
  return all(`
    SELECT u.email, u.id FROM users u
    JOIN alert_subscriptions a ON a.user_id = u.id
    WHERE a.enabled = 1 AND u.email_alerts = 1
      AND (u.disabled IS NULL OR u.disabled = 0)
  `);
}

// --- AI Chain Bottleneck ---

export async function getBottleneck() {
  await getDb();
  return get('SELECT * FROM ai_chain_bottleneck ORDER BY id DESC LIMIT 1');
}

export async function setBottleneck(stage, note, setBy) {
  await getDb();
  run(
    'INSERT INTO ai_chain_bottleneck (stage, note, set_by) VALUES (?, ?, ?)',
    [stage, note || null, setBy || null]
  );
  notifyUserWrite();
}

/**
 * 生效卡点：最新手动设定行 stage 不是 'auto' 哨兵 → 手动；否则用最新链快照的自动识别结果
 * @returns {{stage: string|null, source: 'manual'|'auto', note: string|null}}
 */
export async function getEffectiveBottleneck() {
  await getDb();
  const manual = await getBottleneck();
  if (manual && manual.stage !== 'auto') {
    return { stage: manual.stage, source: 'manual', note: manual.note || null };
  }
  const snap = await getLatestAiChainSnapshot();
  return { stage: snap?.auto_bottleneck || null, source: 'auto', note: null };
}

// --- AI Chain Snapshots ---

export async function saveAiChainSnapshot(data) {
  await getDb();
  run(`
    INSERT INTO ai_chain_snapshots
    (date, auto_bottleneck, stage_metrics,
     model_usage_trend_pct, model_usage_latest_tokens, model_usage_as_of,
     capex_yoy, capex_ttm, capex_prev_ttm,
     capex_qtr_yoy, capex_qtr_sum, capex_qtr_prev_year_sum, capex_qtr_end,
     bubble_warning, bubble_reasons)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    data.date, data.autoBottleneck, data.stageMetrics,
    data.modelUsageTrendPct, data.modelUsageLatestTokens, data.modelUsageAsOf,
    data.capexYoY, data.capexTtm, data.capexPrevTtm,
    data.capexQtrYoY, data.capexQtrSum, data.capexQtrPrevYearSum, data.capexQtrEnd,
    data.bubbleWarning ? 1 : 0, data.bubbleReasons,
  ]);
}

export async function getLatestAiChainSnapshot() {
  await getDb();
  return get('SELECT * FROM ai_chain_snapshots ORDER BY date DESC, id DESC LIMIT 1');
}

// --- API Keys（开放API计费/限流基础）---

export async function createApiKey(key, name, tier, userId = null) {
  await getDb();
  // 只存哈希+前缀（116号）：完整 key 仅在本次响应中返回一次，之后无法再查看
  const hash = sha256Hex(key);
  run('INSERT INTO api_keys (key, key_hash, name, tier, user_id) VALUES (?, ?, ?, ?, ?)',
    [`${key.slice(0, 12)}…`, hash, name || null, tier || 'free', userId]);
  notifyUserWrite();
  const row = get('SELECT * FROM api_keys WHERE key_hash = ?', [hash]);
  return { ...row, key }; // 响应携带完整 key（仅此一次）
}

export async function getApiKeyRecord(key) {
  await getDb();
  // 联查归属用户（123号）：订阅到期降级与禁用用户 key 失效都需要 owner 状态；
  // 无归属（user_id NULL）的 key 行为与旧版完全一致
  return get(`
    SELECT k.*, u.is_subscribed AS owner_is_subscribed,
           u.subscription_expires_at AS owner_subscription_expires_at,
           u.subscription_tier AS owner_subscription_tier,
           u.disabled AS owner_disabled
    FROM api_keys k LEFT JOIN users u ON u.id = k.user_id
    WHERE k.key_hash = ? AND k.disabled = 0
  `, [sha256Hex(key)]);
}

export async function listApiKeys() {
  await getDb();
  return all(`
    SELECT k.id, k.key, k.name, k.tier, k.disabled, k.created_at, k.user_id,
           u.email AS user_email
    FROM api_keys k LEFT JOIN users u ON u.id = k.user_id
    ORDER BY k.id DESC
  `); // key 列已是前缀展示
}

export async function setApiKeyDisabled(id, disabled) {
  await getDb();
  run('UPDATE api_keys SET disabled = ? WHERE id = ?', [disabled ? 1 : 0, id]);
  notifyUserWrite();
}

/** 改 key 档位（Stripe 换购套餐时沿用同一把 key） */
export async function setApiKeyTier(id, tier) {
  await getDb();
  run('UPDATE api_keys SET tier = ? WHERE id = ?', [tier, id]);
  notifyUserWrite();
}

/** 绑定/解绑 key 归属用户（123号：调用量按用户归集、订阅到期降级的前提） */
export async function setApiKeyUser(id, userId) {
  await getDb();
  run('UPDATE api_keys SET user_id = ? WHERE id = ?', [userId ?? null, id]);
  notifyUserWrite();
}

// --- 开放API用量（限流持久化 + 计费对账底账）---

export async function loadApiUsage(day) {
  await getDb();
  return all('SELECT identifier, count FROM api_usage WHERE day = ?', [day]);
}

/** 批量落盘当日计数（整表覆盖式 upsert，一次 persist） */
export async function upsertApiUsage(day, entries) {
  await getDb();
  for (const e of entries) {
    db.run(
      'INSERT INTO api_usage (day, identifier, count) VALUES (?, ?, ?) ON CONFLICT(day, identifier) DO UPDATE SET count = excluded.count',
      [day, e.identifier, e.count]
    );
  }
  persist();
}

/** 清理过期用量行（keyless 的 ip 条目逐日累积，不清理会无界增长）；每日日切时调用一次 */
export async function pruneApiUsage(beforeDay) {
  await getDb();
  db.run('DELETE FROM api_usage WHERE day < ?', [beforeDay]);
  persist();
}

// --- AI 日报 ---

export async function saveDailyReport(data) {
  await getDb();
  run('INSERT INTO daily_reports (date, content_zh, content_en, model) VALUES (?, ?, ?, ?)',
    [data.date, data.contentZh, data.contentEn, data.model]);
}

export async function getLatestDailyReport() {
  await getDb();
  return get('SELECT * FROM daily_reports ORDER BY date DESC, id DESC LIMIT 1');
}

export { getDb, persist };
