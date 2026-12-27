import express from 'express';
import { requireAuth, isAdminEmail } from './auth.js';
import { getWatchlist, addToWatchlist, removeFromWatchlist, getUserEffectiveTier } from '../utils/storage.js';
import { fetchStockData } from './fetch-stocks.js';
import { todayET, daysAgoET } from '../utils/datetime.js';
import { asyncRoute } from '../utils/async-route.js';

const router = express.Router();

const DEFAULT_END = () => todayET();
const DEFAULT_START = () => daysAgoET(3 * 365);
// symbol 允许字母数字与 . ^ -（BRK.B、^GSPC 等），拦住 / ? 等可改写外部 API 请求路径的字符
const SYMBOL_RE = /^[A-Z0-9.^-]{1,10}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// GET /api/watchlist — 自选股清单 + 股票数据
router.get('/', requireAuth, asyncRoute(async (req, res) => {
  const items = await getWatchlist(req.user.id);
  const startDate = DATE_RE.test(req.query.start) ? req.query.start : DEFAULT_START();
  const endDate = DATE_RE.test(req.query.end) ? req.query.end : DEFAULT_END();

  const enriched = await Promise.allSettled(
    items.map(item => fetchStockData(item.symbol, startDate, endDate))
  );

  const result = items.map((item, i) => ({
    symbol: item.symbol,
    addedAt: item.added_at,
    ...(enriched[i].status === 'fulfilled'
      ? enriched[i].value
      : { error: enriched[i].reason?.message || 'fetch failed' }),
  }));

  res.json(result);
}));

// 付费墙（2026-12-25）：免费用户最多 1 个自选，Pro 及以上不限；管理员账户豁免（2026-12-27）
const FREE_WATCHLIST_LIMIT = 1;

// POST /api/watchlist
router.post('/', requireAuth, asyncRoute(async (req, res) => {
  const { symbol } = req.body;
  if (!symbol || typeof symbol !== 'string' || !SYMBOL_RE.test(symbol)) {
    return res.status(400).json({ error: 'symbol required' });
  }
  const sym = symbol.toUpperCase();
  const tier = await getUserEffectiveTier(req.user.id);
  if (tier === 'free' && !isAdminEmail(req.user.email)) {
    const items = await getWatchlist(req.user.id);
    if (!items.some(i => i.symbol === sym) && items.length >= FREE_WATCHLIST_LIMIT) {
      return res.status(403).json({
        error: 'watchlist_limit',
        limit: FREE_WATCHLIST_LIMIT,
        message: `Free tier allows ${FREE_WATCHLIST_LIMIT} watchlist symbol. Upgrade to Pro for unlimited watchlist.`,
      });
    }
  }
  await addToWatchlist(req.user.id, sym);
  res.json({ ok: true, symbol: sym });
}));

// DELETE /api/watchlist/:symbol
router.delete('/:symbol', requireAuth, asyncRoute(async (req, res) => {
  await removeFromWatchlist(req.user.id, req.params.symbol);
  res.json({ ok: true });
}));

export default router;
