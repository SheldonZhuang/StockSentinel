// 研究 Agent / AI 日报 / 指引检测共用的模型选择。
// 用户 2026-12-27：Claude 在本机与云端 OpenRouter 上都不可用（403 区域受限），直接去掉 Claude，
// 只用 Grok 系列；用哪个按需求分档，不必都用最贵的：
//   value = 近期 Grok 里最便宜的一档（输出价 ≤ $3/百万 token），用于 AI 日报这类短文本写作/抽取；
//   top   = 最新 Grok（默认），用于研究 Agent、指引检测等需要推理与工具调用的任务。
// 白名单（2026-11-22 起只许 Claude / Grok；12-27 起本项目只用 Grok）：只放行 OpenRouter 上
// x-ai/grok-<版本号> 的非 batch 模型，其他厂商、batch 变体、Claude 一律不放行。
// "最新"不写死：OpenRouter 按 /models 的 created 取。每个候选先发 max_tokens=5 的探测，
// 402（额度用尽）/403/404/503/区域受限就换下一个候选（顶档 ↔ 便宜档互为后备）；结果缓存 24 小时。
import axios from 'axios';

const OR_BASE = 'https://openrouter.ai/api/v1';
const CACHE_MS = 24 * 3600 * 1000;
const VALUE_MAX_OUT_USD_PER_M = 3;

const ALLOWED = /^(?:openrouter:)?x-ai\/grok-[\d.]+$/i;
export const isAllowedModel = id => ALLOWED.test(String(id || ''));

/** 模型 id → 调用信息（全部走 OpenRouter） */
export function providerFor(id) {
  // 2026-12-28：白名单允许 openrouter: 前缀（钉住模型用），发给 OpenRouter 前必须剥掉
  return { provider: 'openrouter', url: `${OR_BASE}/chat/completions`, key: process.env.OPENROUTER_API_KEY, model: String(id || '').replace(/^openrouter:/i, '') };
}

const orPrice = m => ({ in: Number(m.pricing?.prompt) * 1e6, out: Number(m.pricing?.completion) * 1e6 });

/**
 * 候选列表（纯函数，便于测试）。
 * @param orModels OpenRouter /models 的 data
 * @param tier 'top'（默认，最新）或 'value'（近期最便宜的）
 * @returns 首选在前、后备在后；非 Grok、batch、无工具、价格不可用的模型排除
 */
export function buildCandidates(orModels, tier = 'top') {
  const groks = (orModels || [])
    .filter(m => ALLOWED.test(m.id) && (m.supported_parameters || []).includes('tools'))
    .map(m => ({ id: m.id, family: 'grok', provider: 'openrouter', price: orPrice(m), created: m.created || 0 }))
    .filter(c => Number.isFinite(c.price.in) && Number.isFinite(c.price.out))
    .sort((a, b) => b.created - a.created);
  const top = groks[0];
  const value = groks.find(c => c.price.out <= VALUE_MAX_OUT_USD_PER_M);
  const order = tier === 'value' ? [value, top] : [top, value];
  const out = [];
  for (const c of order) if (c && !out.some(x => x.id === c.id)) out.push({ id: c.id, family: c.family, provider: c.provider, price: c.price });
  return out;
}

/** 探测：返回 { ok } 或 { ok:false, reason }；网络错误、超时抛出（不当成"不可用"） */
export async function probe(id) {
  const p = providerFor(id);
  try {
    await axios.post(p.url, { model: p.model, max_tokens: 5, messages: [{ role: 'user', content: 'ok' }] },
      { headers: { Authorization: `Bearer ${p.key}` }, timeout: 30000 });
    return { ok: true };
  } catch (err) {
    const status = err?.response?.status;
    const msg = err?.response?.data?.error?.message || err.message;
    if ([401, 402, 403, 404, 503].includes(status) || /region|not available|no available channel|没有可用/i.test(msg)) return { ok: false, status, reason: `${status} ${String(msg).slice(0, 80)}` };
    throw err;
  }
}

let cache = null;

/**
 * 选当前用哪个模型：{ id, family, provider, price, tried }。
 * tier：'top'（默认）或 'value'（AI 日报用，见文件头）。
 */
export async function resolveModel({ force = false, tier = 'top' } = {}) {
  if (!cache) cache = {};
  if (!force && cache[tier] && Date.now() - cache[tier].at < CACHE_MS) return cache[tier].value;
  if (!process.env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY not set');
  const orModels = (await axios.get(`${OR_BASE}/models`, { timeout: 30000 })).data?.data || [];
  let candidates = buildCandidates(orModels, tier);
  const pinned = process.env.RESEARCH_MODEL;
  if (pinned) {
    if (!isAllowedModel(pinned)) throw new Error(`RESEARCH_MODEL ${pinned} is not allowed (only Grok, 2026-12-27)`);
    // 白名单允许 openrouter: 前缀，但 /models 返回的是裸 id，比较前先去掉（128号：否则永远匹配不上）
    const pinId = pinned.replace(/^openrouter:/i, '');
    candidates = candidates.filter(c => c.id === pinId);
  }
  const tried = [];
  let outOfCredit = false;
  for (const c of candidates) {
    const p = await probe(c.id);
    if (p.ok) {
      const value = { ...c, tried };
      cache[tier] = { at: Date.now(), value };
      console.log(`[research-model] using ${c.id} via openrouter ($${c.price.in}/$${c.price.out} per M, tier=${tier})${tried.length ? `; skipped ${tried.map(t => t.id).join(', ')}` : ''}`);
      return value;
    }
    tried.push({ id: c.id, reason: p.reason });
    if (p.status === 402) outOfCredit = true;
  }
  const err = new Error(`no model available: ${tried.map(t => `${t.id} (${t.reason})`).join('; ') || 'no candidates'}`);
  // 带上 402：wiki.js / agent.js 据此立即停，不逐份重试
  if (outOfCredit) err.response = { status: 402 };
  throw err;
}

/** 兼容旧调用名：现在所有候选都在 OpenRouter 上 */
export async function resolveOpenRouterModel() {
  return resolveModel();
}

export function _resetModelCache() {
  cache = {};
}
