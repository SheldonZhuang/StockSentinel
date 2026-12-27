// 135号（2026-12-27）：AI 产业链瓶颈「自动线索」——减少手工填写。
// 做法：用 SEC EDGAR 全文检索，统计各环节公司在近 LOOKBACK_DAYS 天 10-Q/10-K/8-K 等申报里
// “供不应求 / 产能受限 / 交期 / 售罄 / 供给紧张”类措辞的命中次数，每条附 SEC 原文链接。
// 只是线索，不自动改写卡点结论（卡点仍由管理员设定或按环节相对表现自动识别）；
// 数据每日随产业链数据刷新，写到 DB 同目录 bottleneck-evidence.json；任何失败只记日志。
import fs from 'fs';
import path from 'path';
import chainCfg from '../config/ai-chain.config.js';
import { DB_PATH } from '../utils/storage.js';
import { EDGAR_HEADERS, edgarGet, tickerToCik } from '../utils/edgar-client.js';

export const PHRASES = ['"demand exceeds supply"', '"supply constrained"', '"capacity constrained"', '"lead times"', '"sold out"', '"tight supply"', '"supply tight"'];
const FORMS = '10-Q,10-K,8-K,6-K,20-F';
export const LOOKBACK_DAYS = 120;
const EFTS_URL = 'https://efts.sec.gov/LATEST/search-index';

export const evidenceFile = (dbPath = DB_PATH) => path.join(path.dirname(dbPath), 'bottleneck-evidence.json');

/** 按环节汇总命中数并排序（纯函数）。rows: [{stage, ticker, hits, examples}] */
export function summarize(rows) {
  const byStage = new Map(chainCfg.STAGE_KEYS.map(k => [k, { key: k, hits: 0, tickersHit: 0, tickers: [] }]));
  for (const r of rows) {
    const s = byStage.get(r.stage);
    if (!s) continue;
    s.hits += r.hits;
    if (r.hits > 0) s.tickersHit += 1;
    s.tickers.push({ ticker: r.ticker, hits: r.hits, examples: r.examples.slice(0, 3) });
  }
  const stages = [...byStage.values()].sort((a, b) => b.hits - a.hits || b.tickersHit - a.tickersHit);
  return stages.map((s, i) => ({ ...s, rank: i + 1 }));
}

const isoDay = d => d.toISOString().slice(0, 10);
const archiveUrl = (cik, id) => {
  const [acc, file] = String(id).split(':');
  return acc && file ? `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${acc.replace(/-/g, '')}/${file}` : null;
};

async function scanTicker(stage, ticker, startdt, enddt) {
  const ciks = await tickerToCik(ticker);
  if (!ciks) return { stage, ticker, hits: 0, examples: [], skipped: 'no CIK' };
  let hits = 0; const examples = [];
  for (const q of PHRASES) {
    const res = await edgarGet(EFTS_URL, { params: { q, ciks, forms: FORMS, dateRange: 'custom', startdt, enddt }, headers: EDGAR_HEADERS, timeout: 20000 });
    const h = res.data?.hits;
    if (!h) throw new Error('unexpected EDGAR search response'); // 不能当成 0 次命中
    hits += h.total?.value || 0;
    for (const hit of (h.hits || []).slice(0, 1)) {
      const s = hit._source || {};
      examples.push({ phrase: q.replace(/"/g, ''), form: s.form || null, filed: s.file_date || null, url: archiveUrl(ciks, hit._id) });
    }
  }
  return { stage, ticker, hits, examples };
}

/** 刷新自动线索并写文件；返回写入的数据 */
export async function refreshBottleneckEvidence({ now = new Date() } = {}) {
  const enddt = isoDay(now);
  const startdt = isoDay(new Date(now.getTime() - LOOKBACK_DAYS * 86400000));
  const rows = [];
  for (const [stage, list] of Object.entries(chainCfg.STAGE_BASKETS)) {
    for (const ticker of list) {
      try {
        rows.push(await scanTicker(stage, ticker, startdt, enddt));
      } catch (err) {
        console.warn(`[bottleneck-evidence] ${ticker} scan failed:`, err.message);
        rows.push({ stage, ticker, hits: 0, examples: [], error: true });
      }
    }
  }
  // 有公司没扫成就保留上一份：缺的公司按 0 计会改变环节排名
  const failed = rows.filter(r => r.error).map(r => r.ticker);
  if (failed.length) throw new Error(`scan incomplete, keeping previous file: ${failed.join(', ')}`);
  const data = { date: enddt, from: startdt, forms: FORMS, phrases: PHRASES.map(p => p.replace(/"/g, '')), stages: summarize(rows), note: 'Evidence only: hits of supply-tightness wording in recent SEC filings via EDGAR full-text search, one example link per phrase. Not investment advice.' };
  const file = evidenceFile();
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
  return data;
}

export function loadBottleneckEvidence(dbPath = DB_PATH) {
  try { return JSON.parse(fs.readFileSync(evidenceFile(dbPath), 'utf8')); } catch { return null; }
}
