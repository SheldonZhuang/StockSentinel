// 开放API /v1/*：面向 AI 客户端（MCP/GPT Actions）与第三方开发者
// 鉴权：X-API-Key 请求头（或 ?api_key=）；无 key 走按 IP 的试用额度
// 限流：内存计数按 UTC 日重置（进程重启即重置——MVP 取舍，接入计费后换持久化）
import express from 'express';
import crypto from 'crypto';
import cors from 'cors';
import { asyncRoute } from '../utils/async-route.js';
import { buildSignalPayload, buildAiChainPayload } from './payloads.js';
import { fetchStockData } from './fetch-stocks.js';
import { getSnapshotHistory, getApiKeyRecord, getLatestDailyReport, loadApiUsage, upsertApiUsage, pruneApiUsage, effectiveTierFor } from '../utils/storage.js';
import { ipRateLimit, normalizeIpForQuota } from '../utils/ip-rate-limit.js';
import { callLogger } from '../utils/usage-log.js';
import { maybeCatchUp } from '../utils/catch-up.js';
import { askCompany, getNote, listNotes } from '../research/ask.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const router = express.Router();

// 公开API对所有来源开放（区别于内部 /api/* 的白名单CORS）
router.use(cors({ origin: '*' }));

/**
 * 识别经 RapidAPI 网关转发的请求（2026-12-26）。网关会带 X-RapidAPI-Proxy-Secret（只有平台和我们知道）、
 * X-RapidAPI-User、X-RapidAPI-Subscription。密钥核对通过才采信其余两个头，否则任何人都能伪造付费身份。
 * 返回 null = 不是 RapidAPI 请求（未配 RAPIDAPI_PROXY_SECRET 时恒为 null，行为同旧版：按 IP 走试用额度）。
 */
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
export function rapidApiCaller(req) {
  const secret = process.env.RAPIDAPI_PROXY_SECRET;
  const given = req.get('X-RapidAPI-Proxy-Secret');
  const user = req.get('X-RapidAPI-User');
  if (!secret || !given || !user || !crypto.timingSafeEqual(sha(given), sha(secret))) return null;
  const plan = String(req.get('X-RapidAPI-Subscription') || '').toUpperCase();
  // BASIC 是免费套餐，额度与 keyless 相同，但按订阅者计数（同一网关出口 IP 不再互相挤占）
  return { id: `rapid:${user.slice(0, 64)}`, tier: plan && plan !== 'BASIC' ? 'rapidapi' : 'keyless' };
}

// 分钟保底闸：匿名/无效 key 按 IP（含 IPv6 /64）120/min；带 X-API-Key 的请求按 key 哈希分桶
// （付费档公布的是 10,000–100,000 次/日，按 IP 分桶会让同一出口 IP 的多把 key 共享 120/min，
// 突发 >120 次/分钟就 429）。另加一层宽松的 IP 天花板 1200/min，防止轮换随机 key 无限开桶刷 DB。
const keyBucket = req => {
  const rapid = rapidApiCaller(req);
  if (rapid) return rapid.id;
  const key = req.get('X-API-Key');
  if (key) return `k:${sha(key).toString('hex').slice(0, 16)}`;
  return normalizeIpForQuota(req.ip);
};
router.use(ipRateLimit({ max: 1200 }));
router.use(ipRateLimit({ max: 120, keyFn: keyBucket }));

// GET /v1/openapi.yaml — API 自发现（125号 GEO）：让 AI Agent/GPT Actions 从 API 宿主
// 直接拿到规范，无需绕道 GitHub raw。注册在计量中间件之前=发现流程免日配额
// （与 /mcp 的 initialize/tools/list 免费同一原则），仍受上方 120/min IP 闸保护。
// 规范文件在 backend/ 内（单源）：Railway 部署根是 backend/，repo 根的 docs/ 云端不存在
// （125b实测：../../docs 路径云端 404）。进程内缓存，重部署刷新
let openapiCache;
router.get('/openapi.yaml', asyncRoute(async (req, res) => {
  if (openapiCache === undefined) {
    const p = path.join(__dirname, '../openapi.yaml');
    openapiCache = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
  }
  if (!openapiCache) return res.status(404).json({ error: 'not_available' });
  res.type('text/yaml').send(openapiCache);
}));

// 每日请求额度（UTC日）：keyless 试用 / free / pro / builder / enterprise
const TIER_DAILY_LIMITS = { keyless: 25, free: 250, pro: 10000, rapidapi: 20000, builder: 50000, enterprise: 100000 };
const PAID_TIERS = new Set(['pro', 'rapidapi', 'builder', 'enterprise']);
// free/keyless 开放 API 历史窗口（2026-12-25 付费墙）：Pro 及以上 365 天，免费 30 天
const FREE_HISTORY_LIMIT = 30;

// 历史窗口规则唯一出处（132号）：/v1/signal/history 与远程 MCP get_signal_history 共用。
// 远程 MCP 原先自己 getSnapshotHistory(min(limit,365))，免费档可经 /mcp 绕过 30 天窗口
export function resolveHistoryLimit(requested, tier) {
  const n = Math.max(1, Math.min(parseInt(requested) || 90, 365));
  return PAID_TIERS.has(tier) ? n : Math.min(n, FREE_HISTORY_LIMIT);
}

const usage = new Map(); // identifier → { day, count }
const USAGE_MAX = 50_000; // 容量上限：keyless 条目是 `ip:x`，轮换 IPv6 可无限造新键，无上限会撑到 OOM

// 用量持久化：进程重启不清零（限流公平性 + 计费对账底账）。
// 写路径批量化：内存实时计数，10分钟脏刷盘（2026-07-30 由60秒放宽，M4：sql.js persist
// 是 O(库体积) 的全库导出+同步写，常态高频刷盘的写放大随库只增不减；崩溃最多丢10分钟计数）
let usageLoadedDay = null;
let usageDirty = false;

async function ensureUsageLoaded(day) {
  if (usageLoadedDay === day) return;
  // 日切清理：昨日条目已失效，keyless 的 `ip:x` 键只增不删会随天数无界累积。
  // 删除前先把昨日未刷盘的计数落库，否则跨日那一刻（flushTimer 按当前 UTC 日过滤）会丢 ≤10 分钟底账
  const staleByDay = new Map();
  for (const [k, v] of usage) {
    if (v.day !== day) {
      if (!staleByDay.has(v.day)) staleByDay.set(v.day, []);
      staleByDay.get(v.day).push({ identifier: k, count: v.count });
      usage.delete(k);
    }
  }
  for (const [d, entries] of staleByDay) {
    try { await upsertApiUsage(d, entries); } catch (err) { console.warn('[public-api] stale day flush failed:', err.message); }
  }
  try {
    const rows = await loadApiUsage(day);
    for (const r of rows) {
      const cur = usage.get(r.identifier);
      if (!cur || cur.day !== day || cur.count < r.count) {
        usage.set(r.identifier, { day, count: r.count });
      }
    }
  } catch (err) {
    console.warn('[public-api] usage load failed:', err.message);
  }
  usageLoadedDay = day;
  // 表侧同款清理（每日一次）：保留400天做计费对账，更早的 ip:x 底账只增不删会无界膨胀
  const cutoff = new Date(Date.parse(day) - 400 * 86400000).toISOString().slice(0, 10);
  pruneApiUsage(cutoff).catch(err => console.warn('[public-api] usage prune failed:', err.message));
}

const flushTimer = setInterval(async () => {
  if (!usageDirty) return;
  usageDirty = false;
  // 按各自所属 UTC 日分组落库：跨日时内存里仍可能有昨日的未刷盘计数，不能只刷"今天"
  const byDay = new Map();
  for (const [identifier, v] of usage) {
    if (!byDay.has(v.day)) byDay.set(v.day, []);
    byDay.get(v.day).push({ identifier, count: v.count });
  }
  for (const [day, entries] of byDay) {
    try {
      await upsertApiUsage(day, entries);
    } catch (err) {
      usageDirty = true; // 下轮重试
      console.warn('[public-api] usage flush failed:', err.message);
    }
  }
}, 600_000);
flushTimer.unref(); // 不阻塞进程退出
const keyCache = new Map(); // key → { record, at }

// IPv6 /64 归桶已下沉到 utils/ip-rate-limit.js（120号，让分钟保底闸同享）；
// 此处 re-export 维持既有导入路径（tests/公开引用）不变
export { normalizeIpForQuota };
const KEY_CACHE_TTL_MS = 5 * 60 * 1000;
const KEY_CACHE_MAX = 5000; // 上限防投毒：轮换随机无效 key 会让缓存无界增长直至 OOM

// 管理员禁用 key 后调用，立即失效缓存——否则被盗刷的 key 在"禁用"后仍可用最长 5 分钟，
// 恰是应急止损最关键的时刻。按 id 反查不便，直接清空（缓存重建成本极低）。
export function invalidateKeyCache() {
  keyCache.clear();
}

async function resolveTier(req) {
  // 只认 X-API-Key 请求头：查询参数 ?api_key= 会泄漏到代理/平台日志、浏览器历史、Referer，
  // 等于把长期有效的付费密钥写进多处明文日志，已移除该支持
  // RapidAPI 身份优先于 key：网关会给每个请求注入我们自己的 X-API-Key，先看 key 会把
  // BASIC 订阅者当成 Pro，且所有订阅者共用一个 key 的额度（2026-12-26 经网关实测）
  const rapid = rapidApiCaller(req);
  if (rapid) return rapid;
  const key = req.get('X-API-Key');
  if (!key) return { id: `ip:${normalizeIpForQuota(req.ip)}`, tier: 'keyless' };

  const cached = keyCache.get(key);
  let record = cached && Date.now() - cached.at < KEY_CACHE_TTL_MS ? cached.record : undefined;
  if (record === undefined) {
    // 存储瞬时异常不当作"无效 key"缓存 5 分钟（否则抖动时全部有效付费 key 401）：抛给统一错误处理 500
    record = await getApiKeyRecord(key);
    // 容量上限：超限先清过期项，仍超则清空——防止轮换随机无效 key 撑爆内存
    if (keyCache.size >= KEY_CACHE_MAX) {
      const now = Date.now();
      for (const [k, v] of keyCache) {
        if (now - v.at >= KEY_CACHE_TTL_MS) keyCache.delete(k);
      }
      if (keyCache.size >= KEY_CACHE_MAX) keyCache.clear();
    }
    keyCache.set(key, { record, at: Date.now() });
  }
  if (!record) return null; // 无效或已禁用的 key
  // 禁用用户的 key 视同禁用（123号）：账号被管理员禁用后名下 key 不再可用
  if (record.user_id != null && record.owner_disabled) return null;
  let tier = record.tier in TIER_DAILY_LIMITS ? record.tier : 'free';
  // 订阅到期自动降级（123号）+ 付费档位（2026-12-25）：
  // 绑定了用户的 key，生效档 = 订阅有效 ? max(用户订阅档位, key 档位) : free。
  // 订阅过期 → 按 free 配额计，key 不禁用（续费即恢复）；无归属用户的 key（历史签发）行为不变。
  if (record.user_id != null) {
    tier = effectiveTierFor({
      is_subscribed: record.owner_is_subscribed,
      subscription_expires_at: record.owner_subscription_expires_at,
      subscription_tier: record.owner_subscription_tier,
    }, [tier]);
  }
  // 用量底账 identifier 用 key 前缀（116号）：完整 key 写入 api_usage 表=备份仓里另一份明文底账
  return { id: `key:${key.slice(0, 12)}`, tier, keyId: record.id, userId: record.user_id ?? null };
}

export async function rateLimit(req, res, next) {
  const resolved = await resolveTier(req);
  if (!resolved) {
    return res.status(401).json({ error: 'invalid_api_key', message: 'API key is invalid or disabled' });
  }
  // 挂归属信息供调用明细埋点读取（/v1 与 /mcp 复用本中间件，埋点归属同源）
  req.usageMeta = { keyId: resolved.keyId ?? null, userId: resolved.userId ?? null, identifier: resolved.id, tier: resolved.tier };
  const limit = TIER_DAILY_LIMITS[resolved.tier];
  const day = new Date().toISOString().slice(0, 10);
  await ensureUsageLoaded(day);
  const entry = usage.get(resolved.id);
  let count = entry && entry.day === day ? entry.count : 0;

  if (count >= limit) {
    res.set('X-RateLimit-Limit', String(limit));
    res.set('X-RateLimit-Remaining', '0');
    return res.status(429).json({
      error: 'rate_limited',
      message: `Daily limit of ${limit} requests reached (tier: ${resolved.tier}). Get an API key for higher limits.`,
    });
  }
  // 同日容量兜底（keyCache 同款策略）：新键且已到上限时清空重载，
  // 已持久化的计数从 DB 恢复，仅丢失 ≤60s 未刷盘增量——宁可短暂放宽也不 OOM
  if (!entry && usage.size >= USAGE_MAX) {
    usage.clear();
    usageLoadedDay = null;
    await ensureUsageLoaded(day);
    // 重载后重新读取该键的已落盘计数（旧实现沿用清空前的 0，会把已落盘当日计数覆盖为 1）
    const reloaded = usage.get(resolved.id);
    count = reloaded && reloaded.day === day ? reloaded.count : 0;
    if (count >= limit) {
      res.set('X-RateLimit-Limit', String(limit));
      res.set('X-RateLimit-Remaining', '0');
      return res.status(429).json({
        error: 'rate_limited',
        message: `Daily limit of ${limit} requests reached (tier: ${resolved.tier}). Get an API key for higher limits.`,
      });
    }
  }
  usage.set(resolved.id, { day, count: count + 1 });
  usageDirty = true;
  res.set('X-RateLimit-Limit', String(limit));
  res.set('X-RateLimit-Remaining', String(limit - count - 1));
  next();
}

router.use((req, res, next) => { rateLimit(req, res, next).catch(next); });

// 调用明细埋点（123号）：res 'finish' 时记录，拿到最终状态码；归属信息由 rateLimit 挂载
router.use(callLogger('v1', req => req.usageMeta || {}));

// 所有响应统一附免责声明字段
const withDisclaimer = payload => ({
  ...payload,
  disclaimer: 'For research reference only. Not investment advice. 仅供研究参考，不构成投资建议。',
});

// GET /v1/signal — 当前进攻/防守信号（四档）+ 四维明细 + 全部参考指标
router.get('/signal', asyncRoute(async (req, res) => {
  const payload = await buildSignalPayload();
  if (!payload) return res.status(503).json({ error: 'warming_up', message: 'No snapshot yet, try again later' });
  // 补更新钩子（118号）：过点未更新时访问即触发后台补跑（30分钟冷却+互斥，成本有界）；
  // 响应含 catchUp 标志，客户端可稍后重查
  const cu = await maybeCatchUp();
  if (cu.overdue) payload.catchUp = cu;
  res.json(withDisclaimer(payload));
}));

// GET /v1/signal/history?limit=90 — 信号历史（公开 track record）
router.get('/signal/history', asyncRoute(async (req, res) => {
  const limit = resolveHistoryLimit(req.query.limit, req.usageMeta?.tier);
  const rows = await getSnapshotHistory(limit);
  res.json(withDisclaimer({
    history: rows.map(r => ({
      date: r.date,
      finalSignal: r.final_signal,
      aiSupply: r.ai_supply_signal,
      monetary: r.monetary_signal,
      fiscal: r.fiscal_signal,
      administrative: r.admin_signal,
    })),
  }));
}));

// GET /v1/ai-chain — AI产业链环节排名 + 卡点 + 泡沫监测
router.get('/ai-chain', asyncRoute(async (req, res) => {
  res.json(withDisclaimer(await buildAiChainPayload()));
}));

// GET /v1/stock/:symbol?startDate=&endDate= — 个股价格百分位 + P/E + P/S
const SYMBOL_RE = /^[A-Z0-9.^=-]{1,12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
router.get('/stock/:symbol', asyncRoute(async (req, res) => {
  const { symbol } = req.params;
  if (!SYMBOL_RE.test(symbol)) return res.status(400).json({ error: 'bad_symbol' });
  const endDate = DATE_RE.test(req.query.endDate) ? req.query.endDate : new Date().toISOString().slice(0, 10);
  const startDate = DATE_RE.test(req.query.startDate)
    ? req.query.startDate
    : new Date(Date.now() - 3 * 365 * 86400000).toISOString().slice(0, 10);
  const data = await fetchStockData(symbol.toUpperCase(), startDate, endDate);
  res.json(withDisclaimer(data));
}));

// GET /v1/backtest/summary — 最近一次历史回测的核心结论（重跑 node backtest/run-backtest.js 更新）
router.get('/backtest/summary', asyncRoute(async (req, res) => {
  const p = path.join(__dirname, '../backtest/backtest-raw.json');
  if (!fs.existsSync(p)) {
    return res.status(404).json({ error: 'not_available', message: 'Backtest has not been run on this deployment' });
  }
  const { summary } = JSON.parse(fs.readFileSync(p, 'utf8'));
  res.json(withDisclaimer({ summary }));
}));

// ---- 公司研究 Agent（129号阶段5）----
// ask 的单独额度（用户 2026-10-21 定）：keyless 不开放；free 每日 5 次；pro 每日 50 次。同时受 ask 预算池（每月 $3）约束
const ASK_DAILY_LIMITS = { keyless: 0, free: 5, pro: 50, rapidapi: 50, builder: 200, enterprise: 500 };
const askUsage = new Map(); // identifier → { day, count }（内存计数；进程重启清零可接受：预算池才是硬上限）

/** ask 次数额度（/v1 与 /mcp 共用）：返回 null 表示放行并已计数，否则返回 {status, error, message} */
export function takeAskQuota(meta = {}) {
  // 132号：按 tier 判档而不是按 keyId——RapidAPI 付费订阅者没有 keyId（由网关密钥识别），
  // 原逻辑把他们当 keyless 直接 403；RapidAPI 档按 pro 同额 50 次/日
  const tier = meta.tier && meta.tier !== 'keyless' ? meta.tier : (meta.keyId == null ? 'keyless' : (meta.tier || 'free'));
  const limit = ASK_DAILY_LIMITS[tier] ?? 0;
  if (!limit) {
    // RapidAPI BASIC 是 RapidAPI 的免费套餐（tier=keyless、无 keyId）：提示升级 PRO，而不是引导去领 free key
    const rapidBasic = typeof meta.identifier === 'string' && meta.identifier.startsWith('rapid:');
    return rapidBasic
      ? { status: 403, error: 'ask_not_in_plan', message: 'Company research ask is not included in RapidAPI BASIC; upgrade to PRO for 50 asks/day' }
      : { status: 403, error: 'api_key_required', message: 'ask requires an API key (free tier: 5/day)' };
  }
  const day = new Date().toISOString().slice(0, 10);
  const e = askUsage.get(meta.identifier);
  const count = e && e.day === day ? e.count : 0;
  if (count >= limit) return { status: 429, error: 'ask_rate_limited', message: `Daily ask limit of ${limit} reached (tier: ${tier})` };
  askUsage.set(meta.identifier, { day, count: count + 1 });
  return null;
}

/** 退还一次 ask 额度（拒答 / 预算耗尽等未真正调用 LLM 的情况） */
export function refundAskQuota(meta = {}) {
  const e = askUsage.get(meta.identifier);
  const day = new Date().toISOString().slice(0, 10);
  if (e && e.day === day && e.count > 0) askUsage.set(meta.identifier, { day, count: e.count - 1 });
}

// GET /v1/research/notes — 有线上笔记的公司与财季
router.get('/research/notes', asyncRoute(async (req, res) => {
  res.json(withDisclaimer({ notes: await listNotes() }));
}));

// GET /v1/research/notes/:ticker/:quarter? — 某公司某财季（FY2026Q4）的研究笔记，省略 quarter 取最新
router.get('/research/notes/:ticker{/:quarter}', asyncRoute(async (req, res) => { // Express 5 可选参数写法
  const note = await getNote(req.params.ticker, req.params.quarter);
  if (!note) return res.status(404).json({ error: 'not_found', message: 'No research note for this company/quarter yet' });
  res.json(withDisclaimer(note));
}));

// POST /v1/research/ask {ticker, question} — 针对一家公司的问题，回答每句带出处（核对不过的句子不返回）
router.post('/research/ask', express.json({ limit: '4kb' }), asyncRoute(async (req, res) => {
  const denied = takeAskQuota(req.usageMeta);
  if (denied) return res.status(denied.status).json({ error: denied.error, message: denied.message });
  const { ticker, question } = req.body || {};
  try {
    const out = await askCompany(ticker, question);
    if (out.refused) { refundAskQuota(req.usageMeta); return res.status(400).json({ error: 'refused', message: out.refused }); }
    res.json(withDisclaimer(out));
  } catch (err) {
    // 2026-12-28：任何未产生回答的失败都退还额度（此前仅预算耗尽退还，模型超时/输出非 JSON 白扣）
    refundAskQuota(req.usageMeta);
    if (err?.name === 'BudgetExceededError') { return res.status(503).json({ error: 'budget_exhausted', message: 'ask is paused for this month (budget cap reached)' }); }
    throw err;
  }
}));

// GET /v1/daily-report — AI 生成的每日信号解读（中英双语）
router.get('/daily-report', asyncRoute(async (req, res) => {
  const report = await getLatestDailyReport();
  if (!report) return res.status(404).json({ error: 'not_available', message: 'No daily report generated yet' });
  res.json(withDisclaimer({
    date: report.date,
    zh: report.content_zh,
    en: report.content_en,
    model: report.model,
  }));
}));

export default router;
