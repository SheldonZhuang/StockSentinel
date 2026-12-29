"""
假设 24：Martin Luk 强势股波段（规则见 docs/h24-martin-luk-playbook.md）。只用 moomoo 模拟盘（SIMULATE 硬编码在 moomoo_paper.Broker）。
独立进程、独立账本 out/h24_state.json，与假设 19–23 互不影响；程序里没有任何大模型调用，买卖全部由规则决定。
模拟盘不支持止损单，止损由本程序每 3 秒盯价执行：程序、电脑或 OpenD 停了，止损就不生效。

用法（backend/ 下）：
  python -I backtest/lab/moomoo_paper_h24.py scan             收盘后选股，更新观察名单（不下单）
  python -I backtest/lab/moomoo_paper_h24.py status           只读：账本、名单、今天能不能做
  python -I backtest/lab/moomoo_paper_h24.py run --submit     盘中盯价并在模拟盘下单；不在时段内直接退出
"""
import argparse
import json
import math
import os
import socket
import sys
import time
import uuid
from datetime import datetime, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
import moomoo_paper as mp
from moomoo import (RET_OK, AccumulateFilter, AuType, CustomIndicatorFilter, KLType, Market, OrderType, Plate, RelativePosition,
                    SecurityType, SimpleFilter, SortDir, StockField, SubType, TradeDateMarket, TrdSide)

ET, log = mp.ET, mp.log
OUT = os.path.join(HERE, 'out')
STATE_F = os.path.join(OUT, 'h24_state.json')
ORDERS_F = os.path.join(OUT, 'h24_orders.jsonl')
SIGNALS_F = os.path.join(OUT, 'h24_signals.jsonl')

INIT_USD, MONTHLY_USD = mp.INIT_USD, mp.MONTHLY_USD
WATCH_DAYS, WATCH_ADD, WATCH_MAX = 15, 10, 100
RISK_FULL, RISK_LOW = 0.003, 0.0025      # v2：主档 0.3%，试水/减半 0.25%
MAX_STOP, MIN_STOP = 0.03, 0.005
SPIKE_MIN_STOP = 0.003                   # 12A.2：暴涨后做空止损下限放宽到 0.3%
MAX_POS, MAX_RISK = 4, 0.02
MAX_ONE = 0.50                           # 10.5：加杠杆时单只上限 50% 仓位计算资金
MAX_ONE_NOMARGIN = 0.20
MAX_LONG_EXP, MAX_LONG_EXP_NOMARGIN = 2.5, 1.0
SMALL_CAP = 2e9
ENABLE_SHORTS = True                     # v2 第 0 节：模拟盘学习时打开
ALLOW_MARGIN = True
ALLOW_LEVERAGED_ETF = True
CHASE = 0.003          # 限价最多高出触发价 0.3%
POLL = 3
QUERY_GAP = 4          # 查订单间隔秒数：moomoo 限每 30 秒 10 次，与假设 19–23 共用额度
SPIKE_ETFS = ('US.SLV', 'US.GLD', 'US.SOXL', 'US.USO')     # 不在股票筛选器里的高波动 ETF 池（暴涨后做空观察）
ETF_POOL = ('US.SOXL',)                                    # 假跌破抄底允许的杠杆 ETF（案例是 SOXL）
SECTOR_ETF = {'半导体': 'US.SOXX'}                         # 板块名 → 板块 ETF；没有对应板块 ETF 的用 QQQ
INVERSE_ETF = {'US.SNDK': 'US.SNDQ',                      # 标的 → 反向 ETF（12：用反向 ETF 表达做空）
               'US.SOXL': 'US.SOXS', 'US.SOXX': 'US.SOXS',
               'US.QQQ': 'US.SQQQ', 'US.TQQQ': 'US.SQQQ'} # TQQQ 本身不交易（H20/21/22 按券商 TQQQ 持股对账，会干扰）；反向表达用 SQQQ


# ---------------------------------------------------------------- 纯计算（有单元测试）
def indicators(k):
    """k：已收盘的日线（open/high/low/close/volume，按日期升序）"""
    k = k.reset_index(drop=True).copy()
    for n in (9, 21, 50):
        k[f'e{n}'] = k['close'].ewm(span=n, adjust=False).mean()
    k['adr'] = ((k['high'] - k['low']) / k['close']).rolling(20).mean()
    k['v20'] = k['volume'].rolling(20).mean()
    k['avwap'] = _avwap(k)
    return k


def weekly_ema9(kw):
    """周线收盘价 EMA9（12A.1：9 周 EMA）"""
    return kw['close'].ewm(span=9, adjust=False).mean()


def ema_up(k, col='e21'):
    return k[col].iloc[-1] > k[col].iloc[-6]


def _avwap(k):
    """锚定：近 60 日最近一次放量跳空日（|跳空| ≥10% 且量 ≥2 倍均量，用来近似财报日）；没有则用近 60 日最低点"""
    t = k.tail(60)
    gap = (k['open'] / k['close'].shift(1) - 1).abs()
    hit = t.index[(gap[t.index] >= 0.10) & (t['volume'] >= 2 * t['v20'])]
    a = hit[-1] if len(hit) else t['low'].idxmin()
    tp = (k['high'] + k['low'] + k['close']) / 3 * k['volume']
    v = tp[a:].cumsum() / k['volume'][a:].cumsum().replace(0, float('nan'))
    return v.reindex(k.index)


def index_state(k):
    a = k.iloc[-1]
    up = a.e21 > k['e21'].iloc[-6]
    if a.close > a.e9 > a.e21 and up:
        return 'bull'
    return 'bear' if a.close < a.e21 and a.e9 < a.e21 and not up else 'range'


def breadth_state(counts):
    """counts：每天通过扫描的数量，最后一个是最新。与此前 20 日平均比；未积满按一般"""
    if len(counts) < 21:
        return 'normal'
    r = counts[-1] / max(sum(counts[-21:-1]) / 20, 1e-9)
    return 'strong' if r >= 1 else 'weak' if r < 0.7 else 'normal'


def allowance(qqq, iwm, breadth):
    """(当天最多新开笔数, 单笔风险)"""
    bulls = (qqq == 'bull') + (iwm == 'bull')
    if bulls == 0 or breadth == 'weak':
        return 0, 0.0
    return (2, RISK_FULL) if bulls == 2 and breadth == 'strong' else (1, RISK_LOW)


def is_pullback(k):
    if len(k) < 30:
        return False
    a = k.iloc[-1]
    if not (a.close > a.e21 and a.e21 > k['e21'].iloc[-6] and a.close <= a.e9 + a.adr * a.close):
        return False
    near = any(abs(r.low - s) / r.close <= 0.5 * r.adr or (r.low < s < r.close)
               for r in k.tail(3).itertuples() for s in (r.e9, r.e21, r.avwap) if s == s)
    if not near:
        return False
    for i in range(len(k) - 5, len(k)):
        adr = k['adr'].iloc[i]
        hi = k['high'].iloc[max(0, i - 2):i + 1].max()
        if k['close'].iloc[i] / k['close'].iloc[i - 1] - 1 <= -0.5 * adr or (hi - k['close'].iloc[i]) / hi >= adr:
            return True
    return False


def is_breakout(k):
    if len(k) < 50:
        return False
    a = k.iloc[-1]
    emas = (a.e9, a.e21, a.e50)
    if (max(emas) - min(emas)) / a.close >= 0.03 or a.close > a.e9 + a.adr * a.close:
        return False
    for n in range(5, 16):
        w = k.tail(n)
        tight = ((w['close'] - w['e9']).abs() / w['close'] <= 0.5 * a.adr).mean() > 0.5
        if tight and (w['high'].max() - w['low'].min()) / a.close <= 2 * a.adr:
            return True
    return False


def pick_stop(entry, day_low, bar_low, adr, min_stop=MIN_STOP):
    """先当天最低，再触发 K 线最低；返回 (止损价, 拒绝原因)"""
    cap = min(MAX_STOP, 0.5 * adr)
    why = '止损距离超过上限'
    for low in (day_low, bar_low):
        if not low or low <= 0:
            continue
        stop = round(low - 0.01, 2)
        d = (entry - stop) / entry
        if min_stop <= d <= cap:
            return stop, None
        if d < min_stop:
            why = f'止损距离不足 {min_stop:.1%}'
    return None, why


def pick_short_stop(entry, day_high, bar_high, adr, min_stop=MIN_STOP):
    """做空止损：先当天最高，再触发 K 线最高，加 0.01；返回 (止损价, 拒绝原因)"""
    cap = min(MAX_STOP, 0.5 * adr)
    why = '止损距离超过上限'
    for high in (day_high, bar_high):
        if not high or high <= 0:
            continue
        stop = round(high + 0.01, 2)
        d = (stop - entry) / entry
        if min_stop <= d <= cap:
            return stop, None
        if d < min_stop:
            why = f'止损距离不足 {min_stop:.1%}'
    return None, why


def sizing_capital(invested, equity):
    """10.4：盈利只计入一半（本金+定投为基准；净值低于基准时直接用净值）"""
    return invested + 0.5 * (equity - invested) if equity > invested else equity


def margin_ok(qqq, equity, invested):
    """10.5：只有 QQQ 多头且账户净值高于基准资金时，允许总敞口超过 100%"""
    return ALLOW_MARGIN and qqq == 'bull' and equity > invested


def exposure_of(positions, px, side=None):
    return sum(p['qty'] * px.get(c, p['last']) for c, p in positions.items() if side is None or p.get('side', 'long') == side)


def size(equity, risk, entry, stop, cap, open_risk, capital=None, max_one=None, room=None, side='long'):
    """股数 = 向下取整(最多亏损 / 每股止损距离)，再受单只上限、总敞口余量、总风险 2% 限制"""
    cap_cap = capital if capital else equity
    max_one = MAX_ONE if max_one is None else max_one
    rps = (entry - stop) if side == 'long' else (stop - entry)
    if rps <= 0:
        return 0
    budget = min(equity * risk * (0.5 if cap and cap < SMALL_CAP else 1), equity * MAX_RISK - open_risk)
    if budget <= 0:
        return 0
    by_cap = cap_cap * max_one / entry
    if room is not None:
        by_cap = min(by_cap, max(room, 0) / entry)
    return max(0, math.floor(min(budget / rps, by_cap)))


def qqq_support(k):
    """7A.1：QQQ 的支撑位（最近明显波段低点，或未回补的向上跳空缺口上沿）。返回 (支撑价, 距离比例) 或 (None, None)"""
    if len(k) < 30:
        return None, None
    a = k.iloc[-1]
    adr = a.adr
    prev_low = k['low'].iloc[-25:-2].min()
    levels = [prev_low]
    for i in range(len(k) - 30, len(k) - 2):
        if k['low'].iloc[i] > k['high'].iloc[i - 1] and k['low'].iloc[i + 1:].min() > k['high'].iloc[i - 1]:
            levels.append(k['high'].iloc[i - 1])
    near = [s for s in levels if abs(a.close - s) / a.close <= adr]
    if not near:
        return None, None
    s = min(near, key=lambda x: abs(a.close - x))
    return float(s), float((a.close - s) / a.close)


def is_rebound_short(k, sector_below50=True):
    """12：反弹做空日线资格。个股必须在 50 日 EMA 下方（在 50 日上方不做），均线空头排列且 EMA21 向下"""
    if len(k) < 55 or not sector_below50:
        return False
    a = k.iloc[-1]
    return bool(a.close < a.e50 and a.e9 < a.e21 and a.e21 < k['e21'].iloc[-6] and a.close < a.e21)


def sector_state(k):
    """板块 ETF：是否跌破 50 日 EMA、是否是跌破后的第一次反弹"""
    if len(k) < 55:
        return {'below50': False, 'first': False}
    a = k.iloc[-1]
    below = a.close < a.e50
    extra = {'e9': float(a.e9), 'above_e9': bool(a.close > a.e9)}
    if not below:
        return {'below50': False, 'first': False, **extra}
    above = k.index[k['close'] >= k['e50']]
    broke = len(k) - 1 - above[-1] if len(above) else 99
    up_days = [k['close'].iloc[i] > k['close'].iloc[i - 1] for i in range(max(1, len(k) - broke), len(k) - 1)]
    first = broke <= 10 and a.close > k['close'].iloc[-2] and not any(up_days)
    return {'below50': True, 'first': bool(first), **extra}


def spike_qualified(k, kw):
    """12A.1：收盘价偏离 9 周 EMA 的幅度 ≥ 10 × ADR20"""
    if len(k) < 30 or len(kw) < 12:
        return False, 0.0
    e9w = float(weekly_ema9(kw).iloc[-1])
    dev = (float(k['close'].iloc[-1]) - e9w) / e9w
    return bool(dev >= 10 * float(k['adr'].iloc[-1])), float(dev)


def second_short_setup(k, lookback=60):
    """12A.4：第一次见顶后跌 ≥20%，反弹盘中突破前高但收盘回到前高下方。返回 (是否成立, 前高价)"""
    if len(k) < lookback + 2:
        return False, None
    w = k.iloc[-lookback:]
    a = w.iloc[-1]
    prior = w.iloc[:-1]
    peak = float(prior['high'].max())
    low_after = float(prior['low'].iloc[prior['high'].values.argmax():].min()) if len(prior) else peak
    if (peak - low_after) / peak < 0.20:
        return False, None
    if a['high'] > peak and a['close'] < peak:
        return True, peak
    return False, None


def intraday_vwap(k):
    """当天分钟线的成交量加权均价（典型价格）；没有分钟线返回 None"""
    if k is None or len(k) == 0 or 'volume' not in k:
        return None
    tp = (k['high'] + k['low'] + k['close']) / 3
    v = k['volume'].fillna(0)
    if v.sum() <= 0:
        return None
    return float((tp * v).sum() / v.sum())


# ---------------------------------------------------------------- 账本
def new_state(today):
    return {'created': today, 'invested': INIT_USD, 'cash': INIT_USD, 'units': INIT_USD, 'peak_nav': 1.0, 'dd_ref': 1.0,
            'contributions': [{'d': today, 'usd': INIT_USD}], 'last_month_funded': today[:7],
            'positions': {}, 'watch': {}, 'breadth': [], 'trades': [], 'orders': {}, 'attempts': {},
            'loss_streak': 0, 'halt_days': 0, 'halt_today': None, 'low_risk': False, 'dd_mode': False,
            'day': None, 'last_scan': None, 'eod_done': None, 'fees': 0.0,
            'watch_short': {}, 'spike_watch': {}, 'second_short': {}, 'sectors': {}}


def load():
    if not os.path.exists(STATE_F):
        return None
    with open(STATE_F, encoding='utf-8') as f:
        s = json.load(f)
    for k, v in (('watch_short', {}), ('spike_watch', {}), ('second_short', {}), ('sectors', {})):
        s.setdefault(k, v)
    return s


def save(s):
    os.makedirs(OUT, exist_ok=True)
    tmp = STATE_F + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(s, f, ensure_ascii=False, indent=1)
    mp.replace_file(tmp, STATE_F)


def append(path, rec):
    os.makedirs(OUT, exist_ok=True)
    with open(path, 'a', encoding='utf-8') as f:
        f.write(json.dumps({'at': datetime.now(ET).isoformat(timespec='seconds'), **rec}, ensure_ascii=False) + '\n')


# ---------------------------------------------------------------- 券商
class Broker24(mp.Broker):
    allowed = frozenset()

    def _guard(self, code):
        if code not in self.allowed or code.startswith(mp.UNDERLYING):
            raise RuntimeError(f'拒绝下单：{code} 不在假设 24 的名单或持仓里')

    def session(self, d):
        """当天收盘时刻（美东）；非交易日返回 None；半日市 13:00"""
        r, days = self.q.request_trading_days(market=TradeDateMarket.US, start=d, end=d)
        if r != RET_OK:
            raise RuntimeError(f'交易日历失败：{days}')
        x = next((x for x in days if x['time'] == d), None)
        if not x:
            return None
        h = 13 if x.get('trade_date_type') == 'MORNING' else 16
        return datetime.fromisoformat(d).replace(hour=h, tzinfo=ET)

    def last_session(self, now):
        """最近一个已收盘的交易日"""
        for i in range(12):
            d = (now - timedelta(days=i)).strftime('%Y-%m-%d')
            c = self.session(d)
            if c and now >= c + timedelta(minutes=5):
                return d
        raise RuntimeError('找不到最近的交易日')

    def daily(self, code, before=None):
        """已收盘日线（前复权）；before：只要该日期之前的"""
        r, d = self.q.subscribe([code], [SubType.K_DAY], subscribe_push=False)
        if r != RET_OK:
            raise RuntimeError(f'订阅日线失败 {code}：{d}')
        r, k = self.q.get_cur_kline(code, 300, KLType.K_DAY, AuType.QFQ)
        if r != RET_OK:
            raise RuntimeError(f'日线失败 {code}：{k}')
        return indicators(k[k['time_key'].str[:10] < before] if before else k)

    def bars(self, code, minutes):
        """当天分钟线（time_key 是每根的结束时间，最后一根可能未走完）"""
        kt = KLType.K_1M if minutes == 1 else KLType.K_5M
        r, k = self.q.get_cur_kline(code, 100, kt, AuType.QFQ)
        if r != RET_OK:
            raise RuntimeError(f'分钟线失败 {code}：{k}')
        return k

    def subscribe_intraday(self, codes):
        if codes:
            r, d = self.q.subscribe(codes, [SubType.K_1M, SubType.K_5M], subscribe_push=False)
            if r != RET_OK:
                raise RuntimeError(f'订阅分钟线失败：{d}')

    def screen(self, change_min=None):
        """市值 >1 亿、成交额 >5000 万、5 日振幅 >3.5%、收盘 >EMA21，按当日涨幅降序；返回 (总数, 前 40 只代码)"""
        def acc(field, lo, days=1, sort=None):
            f = AccumulateFilter(); f.stock_field = field; f.days = days; f.is_no_filter = False; f.filter_min = lo
            if sort:
                f.sort = sort
            return f
        cap = SimpleFilter(); cap.stock_field = StockField.MARKET_VAL; cap.filter_min = 1e8; cap.is_no_filter = False
        fs = [cap, acc(StockField.TURNOVER, 5e7)]
        if change_min is None:
            ma = CustomIndicatorFilter(); ma.ktype = KLType.K_DAY; ma.stock_field1 = StockField.PRICE
            ma.stock_field2 = StockField.EMA; ma.stock_field2_para = [21]; ma.relative_position = RelativePosition.MORE; ma.is_no_filter = False
            fs += [acc(StockField.AMPLITUDE, 3.5, 5), ma]
        fs.append(acc(StockField.CHANGE_RATE, -100 if change_min is None else change_min, 1, SortDir.DESCEND))
        r, d = self.q.get_stock_filter(Market.US, fs, begin=0, num=40)
        if r != RET_OK:
            raise RuntimeError(f'选股失败：{d}')
        return d[1], [x.stock_code for x in d[2]]

    def weekly(self, code):
        """周线（12A 的 9 周 EMA）"""
        r, d = self.q.subscribe([code], [SubType.K_WEEK], subscribe_push=False)
        if r != RET_OK:
            raise RuntimeError(f'订阅周线失败 {code}：{d}')
        r, k = self.q.get_cur_kline(code, 120, KLType.K_WEEK, AuType.QFQ)
        if r != RET_OK:
            raise RuntimeError(f'周线失败 {code}：{k}')
        return k

    def screen_short(self):
        """弱势股：市值 >1 亿、成交额 >5000 万、价格在 EMA21 下方，按当日涨幅降序（找反弹到阻力位的）"""
        def acc(field, lo, days=1, sort=None):
            f = AccumulateFilter(); f.stock_field = field; f.days = days; f.is_no_filter = False; f.filter_min = lo
            if sort:
                f.sort = sort
            return f
        cap = SimpleFilter(); cap.stock_field = StockField.MARKET_VAL; cap.filter_min = 1e8; cap.is_no_filter = False
        ma = CustomIndicatorFilter(); ma.ktype = KLType.K_DAY; ma.stock_field1 = StockField.PRICE
        ma.stock_field2 = StockField.EMA; ma.stock_field2_para = [21]; ma.relative_position = RelativePosition.LESS; ma.is_no_filter = False
        fs = [cap, acc(StockField.TURNOVER, 5e7), ma, acc(StockField.CHANGE_RATE, -100, 1, SortDir.DESCEND)]
        r, d = self.q.get_stock_filter(Market.US, fs, begin=0, num=30)
        if r != RET_OK:
            raise RuntimeError(f'弱势股筛选失败：{d}')
        return [x.stock_code for x in d[2]]

    def positions(self):
        """带方向：多头为正、空头为负"""
        r, d = self.t.position_list_query(trd_env=mp.ENV, acc_id=mp.ACC_ID, refresh_cache=True)
        if r != RET_OK:
            raise RuntimeError(f'持仓查询失败：{d}')
        out = {}
        for _, row in d.iterrows():
            q = float(row['qty'])
            if q == 0:
                continue
            out[row['code']] = -abs(q) if str(row.get('position_side', '')).upper().startswith('SHORT') else q
        return out

    def common_stocks(self, codes):
        r, d = self.q.get_stock_basicinfo(Market.US, SecurityType.STOCK, codes)
        if r != RET_OK:
            raise RuntimeError(f'证券类型查询失败：{d}')
        return set(d[d['stock_type'] == SecurityType.STOCK]['code'])

    def industries(self, codes):
        r, d = self.q.get_owner_plate(codes)
        if r != RET_OK:
            raise RuntimeError(f'行业查询失败：{d}')
        d = d[d['plate_type'] == Plate.INDUSTRY]
        return dict(zip(d['code'], d['plate_name']))

    def place(self, code, side, qty, price, remark):
        """price=None 为市价单"""
        self._guard(code)
        r, d = self.t.place_order(price=round(price, 2) if price else 0.0, qty=qty, code=code, trd_side=side,
                                  order_type=OrderType.NORMAL if price else OrderType.MARKET, trd_env=mp.ENV, acc_id=mp.ACC_ID,
                                  remark=remark, time_in_force='DAY', fill_outside_rth=False)
        if r != RET_OK:
            raise RuntimeError(f'下单失败 {code} {side} {qty}：{d}')
        return str(d['order_id'][0])

    def find_order(self, remark):
        r, d = self.t.order_list_query(trd_env=mp.ENV, acc_id=mp.ACC_ID, refresh_cache=True)
        if r != RET_OK:
            raise RuntimeError(f'订单查询失败：{d}')
        d = d[d['remark'] == remark]
        return None if d.empty else str(d.iloc[0]['order_id'])


# ---------------------------------------------------------------- 引擎
class Engine:
    def __init__(self, b, s, now=None, notify=None, sleep=time.sleep):
        self.b, self.s = b, s
        self.now = now or (lambda: datetime.now(ET))
        self.notify = notify or mp.notify
        self.sleep = sleep
        self.cands, self.seen, self.logged = {}, {}, set()
        self.max_new, self.risk, self.env = 0, 0.0, {}
        self.px = {}
        self.block = None
        self.fb, self.shorts, self.spikes, self.second = {}, {}, {}, {}
        self.cap, self.margin, self.qqq_bull = None, False, False
        self.qqq_close, self.qqq_r20 = None, None

    # ---- 估值
    @staticmethod
    def _dir(p):
        return -1 if p.get('side', 'long') == 'short' else 1

    def equity(self):
        return self.s['cash'] + sum(self._dir(p) * p['qty'] * self.px.get(c, p['last']) for c, p in self.s['positions'].items())

    def nav(self):
        return self.equity() / self.s['units']

    def open_risk(self):
        return sum(p['qty'] * (p['stop'] - p['entry'] if self._dir(p) < 0 else p['entry'] - p['stop']) for p in self.s['positions'].values())

    def long_exposure(self):
        return sum(p['qty'] * self.px.get(c, p['last']) for c, p in self.s['positions'].items() if self._dir(p) > 0)

    def reject(self, code, kind, why, **kw):
        key = (code, kind, why)
        if key not in self.logged:
            self.logged.add(key)
            append(SIGNALS_F, {'code': code, 'kind': kind, 'result': '拒绝', 'reason': why, **kw})
            log(f'拒绝 {code} {kind}：{why}')

    # ---- 收盘后选股
    def scan(self, d):
        s = self.s
        if s['last_scan'] == d:
            return
        n, codes = self.b.screen()
        stocks = self.b.common_stocks(codes) if codes else set()
        codes = [c for c in codes if c in stocks and not c.startswith(mp.UNDERLYING)][:20]
        snap = self.b.snapshot(codes) if codes else {}
        ind = self.b.industries(codes) if codes else {}
        rows = []
        for i, c in enumerate(codes):
            k = self.b.daily(c)
            if len(k) < 30:
                continue
            rows.append({'code': c, 'rank': i, 'adr': float(k['adr'].iloc[-1]), 'name': str(snap[c].get('name', '')),
                         'ind': ind.get(c, c), 'cap': float(snap[c]['total_market_val'] or 0), 'turnover': float(snap[c]['turnover'] or 0)})
        best = {}
        for r in rows:
            if r['ind'] not in best or r['turnover'] > best[r['ind']]['turnover']:
                best[r['ind']] = r
        rows = sorted(best.values(), key=lambda r: (r['adr'] <= 0.05, r['rank']))[:WATCH_ADD]
        for w in s['watch'].values():
            w['days'] += 1
        for r in rows:
            s['watch'][r['code']] = {'added': d, 'days': 0, **{k: r[k] for k in ('name', 'ind', 'cap', 'turnover', 'adr')}}
        for c in list(s['watch']):
            k = self.b.daily(c)
            if s['watch'][c]['days'] >= WATCH_DAYS or k['close'].iloc[-1] < k['e21'].iloc[-1]:
                del s['watch'][c]
        for c, _ in sorted(s['watch'].items(), key=lambda x: x[1]['days'])[WATCH_MAX:]:
            del s['watch'][c]
        # 3.4 大盘走弱时不跟跌的股票优先（QQQ 20 日收益为负或收盘在 EMA21 下方；个股 20 日收益高于 QQQ 且仍在 EMA21 上方）
        qk = self.b.daily('US.QQQ')
        self.qqq_r20 = float(qk['close'].iloc[-1] / qk['close'].iloc[-21] - 1)
        weak = self.qqq_r20 < 0 or qk['close'].iloc[-1] < qk['e21'].iloc[-1]
        for c, w in s['watch'].items():
            k = self.b.daily(c)
            w['no_follow'] = bool(weak and float(k['close'].iloc[-1] / k['close'].iloc[-21] - 1) > self.qqq_r20
                                  and k['close'].iloc[-1] > k['e21'].iloc[-1])
        # 板块 ETF 状态（12：50 日 EMA、跌破后第一次反弹）
        s['sectors'] = {etf: sector_state(self.b.daily(etf)) for etf in sorted(set(SECTOR_ETF.values()) | {'US.QQQ'})}
        # 12A 暴涨后做空观察：涨幅榜前 20 + 高波动 ETF 池，偏离 9 周 EMA ≥ 10 × ADR20
        if ENABLE_SHORTS and ALLOW_LEVERAGED_ETF:
            for w in s['spike_watch'].values():
                w['days'] = w.get('days', 0) + 1
            for c in list(dict.fromkeys([*codes[:20], *SPIKE_ETFS])):
                try:
                    k, kw = self.b.daily(c), self.b.weekly(c)
                except RuntimeError as ex:
                    log(f'暴涨观察跳过 {c}：{ex}')
                    continue
                ok, dev = spike_qualified(k, kw)
                if ok:
                    cur = s['spike_watch'].get(c, {'days': 0})
                    s['spike_watch'][c] = {'d': d, 'dev': round(dev, 4), 'days': cur['days'] if cur.get('d') == d else 0}
                elif c in s['spike_watch'] and s['spike_watch'][c].get('d') != d:
                    del s['spike_watch'][c]
            for c in list(s['spike_watch']):
                if s['spike_watch'][c]['days'] > 15:
                    del s['spike_watch'][c]
            # 12A.4 第二次做空：跌 ≥20% 后反弹突破前高未站稳
            for c in list(dict.fromkeys([*s['spike_watch'], *s['second_short']])):
                ok2, peak = second_short_setup(self.b.daily(c)) if not c.startswith(mp.UNDERLYING) else (False, None)
                if ok2:
                    s['second_short'][c] = {'d': d, 'peak': peak}
            for c in list(s['second_short']):
                if s['second_short'][c]['d'] < d:
                    old = s['second_short'][c]
                    # 信号出现后保留 3 个交易日等触发
                    old['age'] = old.get('age', 0) + 1
                    if old['age'] > 3:
                        del s['second_short'][c]
        s['breadth'] = (s['breadth'] + [{'d': d, 'n': int(n)}])[-40:]
        s['last_scan'] = d
        save(s)
        log(f"选股 {d}：{n} 只通过，新加 {len(rows)} 只，名单共 {len(s['watch'])} 只；"
            f"暴涨观察 {len(s['spike_watch'])} 只，二次做空 {len(s['second_short'])} 只，强于大盘 {sum(1 for w in s['watch'].values() if w.get('no_follow'))} 只")

    # ---- 开盘前
    def start_day(self, today):
        s = self.s
        self.resolve_orders()
        if s['day'] != today:
            s['day'], s['attempts'] = today, {}
            s['halt_today'] = s['halt_days'] > 0
            if s['halt_today']:
                s['halt_days'] -= 1
            if today[:7] != s['last_month_funded']:
                s['units'] += MONTHLY_USD / self.nav()
                s['cash'] += MONTHLY_USD; s['invested'] += MONTHLY_USD
                s['contributions'].append({'d': today, 'usd': MONTHLY_USD})
                s['last_month_funded'] = today[:7]
            save(s)
        qk, ik = self.b.daily('US.QQQ', today), self.b.daily('US.IWM', today)
        q, i = index_state(qk), index_state(ik)
        br = breadth_state([x['n'] for x in s['breadth']])
        self.max_new, self.risk = allowance(q, i, br)
        self.cap = sizing_capital(s['invested'], self.equity())
        self.margin = margin_ok(q, self.equity(), s['invested'])
        self.qqq_bull = q == 'bull'
        self.qqq_close = float(qk['close'].iloc[-1])
        self.env = {'QQQ': q, 'IWM': i, 'breadth': br, 'max_new': self.max_new, 'risk': self.risk,
                    'margin': self.margin, 'sizing_capital': round(self.cap, 2)}
        for c, p in s['positions'].items():
            self.update_daily(p, self.b.daily(c, today))
        # A/B：回调、突破
        self.cands = {}
        for c, w in s['watch'].items():
            k = self.b.daily(c, today)
            pull, brk = is_pullback(k), is_breakout(k)
            if pull or brk:
                a = k.iloc[-1]
                self.cands[c] = {'pull': pull, 'brk': brk, 'adr': float(a.adr), 'prev_high': float(a.high), 'cap': w['cap'], 'ind': w['ind']}
        # 7A 假跌破抄底候选：QQQ 已回到支撑（距离 ≤ 2%）
        self.fb = {}
        sup, dist = qqq_support(qk)
        if sup and dist is not None and dist <= 0.02:
            for c in list(dict.fromkeys([*s['watch'], *ETF_POOL])):
                if c.startswith(mp.UNDERLYING):
                    continue
                k = self.b.daily(c, today)
                if len(k) < 30:
                    continue
                a = k.iloc[-1]
                w = s['watch'].get(c, {})
                self.fb[c] = {'prev_low': float(a.low), 'adr': float(a.adr), 'e9': float(a.e9), 'e21': float(a.e21),
                              'cap': w.get('cap', 0), 'ind': w.get('ind', 'ETF'), 'support': sup}
        # 12 反弹做空候选（只在 QQQ 空头环境）
        self.shorts = {}
        if ENABLE_SHORTS and q == 'bear':
            try:
                scodes = [c for c in self.b.screen_short() if not c.startswith(mp.UNDERLYING)][:20]
                inds = self.b.industries(scodes) if scodes else {}
            except RuntimeError as ex:
                log(f'弱势股筛选失败：{ex}')
                scodes, inds = [], {}
            for c in scodes:
                k = self.b.daily(c, today)
                a = k.iloc[-1]
                ind = inds.get(c, c)
                etf = SECTOR_ETF.get(ind, 'US.QQQ')
                st = s['sectors'].get(etf, {'below50': False, 'first': False})
                if is_rebound_short(k, st['below50']):
                    self.shorts[c] = {'adr': float(a.adr), 'e9': float(a.e9), 'e21': float(a.e21), 'ind': ind, 'sector': etf,
                                      'first': st['first'], 'prev_high': float(a.high), 'prev_close': float(a.close),
                                      'r20': float(k['close'].iloc[-1] / k['close'].iloc[-21] - 1)}
        # 12A 暴涨后做空候选：先在扫描时入选观察，等跳空高开当天触发
        self.spikes = {}
        if ENABLE_SHORTS and ALLOW_LEVERAGED_ETF:
            for c in s['spike_watch']:
                k = self.b.daily(c, today)
                a = k.iloc[-1]
                self.spikes[c] = {'prev_close': float(a.close), 'adr': float(a.adr), 'ind': c}
        # 12A.4 第二次做空候选
        self.second = {}
        if ENABLE_SHORTS:
            for c, w in s['second_short'].items():
                k = self.b.daily(c, today)
                a = k.iloc[-1]
                self.second[c] = {'prev_close': float(a.close), 'adr': float(a.adr), 'ind': c, 'peak': w['peak']}
        allc = list(dict.fromkeys([*self.cands, *self.fb, *self.shorts, *self.spikes, *self.second]))
        self.b.subscribe_intraday(allc[:100])
        allc = allc[:100]
        codes_ok = set(allc)
        self.cands = {k: v for k, v in self.cands.items() if k in codes_ok}
        self.fb = {k: v for k, v in self.fb.items() if k in codes_ok}
        self.shorts = {k: v for k, v in self.shorts.items() if k in codes_ok}
        self.spikes = {k: v for k, v in self.spikes.items() if k in codes_ok}
        self.second = {k: v for k, v in self.second.items() if k in codes_ok}
        self.b.allowed = frozenset(allc) | frozenset(s['positions'])
        self.reconcile()
        save(s)
        log(f"{today} 环境 {self.env}；候选 {len(self.cands)} 只：{', '.join(self.cands) or '无'}；"
            f"假跌破 {len(self.fb)}；做空 {len(self.shorts)}；暴涨 {len(self.spikes)}；二次 {len(self.second)}；停手：{'是' if s['halt_today'] else '否'}")

    def update_daily(self, p, k):
        """用已收盘日线更新：站上过 EMA9、止损移到成本、阶段高点、相对强度"""
        a = k.iloc[-1]
        p.update(e9=float(a.e9), e21=float(a.e21), v20=float(a.v20), vmax=float(k['volume'].tail(19).max()), adr=float(a.adr))
        bar = str(a['time_key'])[:10] if 'time_key' in k.columns else ''
        if bar and bar > p.get('date', '') and p.get('last_day') != bar:
            p['last_day'] = bar
            p['days'] = p.get('days', 0) + 1
        held = k[k['time_key'].str[:10] >= p['date']]
        if (held['close'] > held['e9']).any():
            p['above9'] = True
        if p.get('via') == 'inverse_etf':                      # 空头出场看标的本身是否站上 EMA9
            try:
                ku = self.b.daily(p['underlying'])
                p['und_above9'] = bool(ku['close'].iloc[-1] > ku['e9'].iloc[-1])
            except RuntimeError:
                pass
            return
        if p.get('side', 'long') != 'long':
            return
        # 在 EMA9 下方买的回调，买入时 EMA9 就高于买入价；要等站上 EMA9 且收盘有盈利才移，否则次日必被卖出
        if p['above9'] and a.close > a.e9 > p['entry'] and p['stop'] < p['entry']:
            p['stop'] = p['entry']
            log(f"{p['code']} EMA9 已高于买入价，止损移到 {p['entry']:.2f}")
        if len(held):
            p['stage_high'] = max(p.get('stage_high') or 0.0, float(held['high'].max()))
            qe = p.get('qqq_entry') or self.qqq_close
            if self.qqq_close and qe:
                p['rs'] = bool(a.close / p['entry'] - 1 > self.qqq_close / qe - 1)
            rev = held[held['close'] > held['open']]
            if len(rev):
                p['rev_low'] = float(rev['low'].iloc[-1])

    def reconcile(self):
        # 各策略互不干扰：只看券商持股够不够自己的账；多出来的可能是同一账户里其他策略的
        pos = self.b.positions()
        bad = [f"{c} 券商 {pos.get(c, 0):g} < 账本 {p['qty']}" for c, p in self.s['positions'].items() if pos.get(c, 0) < p['qty']]
        if bad and not self.block:
            self.notify('假设24 对账不一致，已停止新开仓', bad)
        self.block = '对账不一致' if bad else None
        return bad

    # ---- 订单：先记意图再下单，重启后按备注找回，避免漏记或重复
    def trade(self, code, side, qty, price, why, wait, abort=None, act='open'):
        s, tag = self.s, f'H24-{uuid.uuid4().hex[:10]}'
        s['orders'][tag] = {'code': code, 'side': str(side).split('.')[-1], 'act': act, 'qty': qty, 'why': why, 'oid': None}
        save(s)
        try:
            s['orders'][tag]['oid'] = oid = self.b.place(code, side, qty, price, tag)
        except RuntimeError:
            if self.b.find_order(tag) is None:
                del s['orders'][tag]; save(s)
                raise
            oid = s['orders'][tag]['oid'] = self.b.find_order(tag)
        save(s)
        st = None
        for _ in range(max(1, wait // QUERY_GAP)):
            self.sleep(QUERY_GAP)
            st = self.b.order_status(oid)
            if st and (st['status'] in mp.DONE or st['status'] in mp.DEAD):
                break
            if abort and abort():
                break
        return self.settle(tag, oid, st)

    def settle(self, tag, oid, st):
        """撤掉未成交部分并等到终态，返回 (成交股数, 均价, 费用)；到不了终态就保留记录、停止新开仓"""
        for i in range(6):
            if st and (st['status'] in mp.DONE or st['status'] in mp.DEAD):
                o = self.s['orders'].pop(tag)
                fee = (self.b.fee(oid) or 0.0) if st['filled'] else 0.0
                append(ORDERS_F, {**o, 'oid': oid, 'filled': st['filled'], 'avg': st['avg'], 'fee': fee})
                return int(st['filled']), st['avg'], fee
            if i % 2 == 0:
                self.b.cancel(oid)
            self.sleep(QUERY_GAP)
            st = self.b.order_status(oid)
        self.block = '有订单状态不明'
        save(self.s)
        raise RuntimeError(f'订单 {oid} 状态不明，已停止新开仓')

    def resolve_orders(self):
        """上次中断时没了结的订单"""
        for tag, o in list(self.s['orders'].items()):
            oid = o['oid'] or self.b.find_order(tag)
            if oid is None:
                del self.s['orders'][tag]; continue
            n, avg, fee = self.settle(tag, oid, self.b.order_status(oid))
            act = o.get('act') or ('open' if o['side'] in ('BUY', 'SELL_SHORT') else 'close')
            if n and act == 'open':
                self.book_open(o['code'], n, avg, fee, o['why'])
            elif n:
                self.book_close(o['code'], n, avg, fee, {'reason': o['why'].get('reason', '')})
            log(f"找回中断前的订单 {oid}：成交 {n}")
        save(self.s)

    def book_open(self, code, n, avg, fee, why):
        s = self.s
        side = why.get('side', 'long')
        if side == 'short':
            s['cash'] += n * avg - fee
        else:
            s['cash'] -= n * avg + fee
        s['fees'] += fee
        s['positions'][code] = {'code': code, 'qty': n, 'init_qty': n, 'entry': avg, 'stop': why['stop'], 'init_stop': why['stop'],
                                'side': side, 'date': s['day'], 'kind': why['kind'], 'ind': why['ind'], 'last': avg, 'pnl': -fee,
                                'above9': False, 'r3': False, 'ext': False, 'vol': False, 'fast': False, 'sector_exit': False,
                                'e9': None, 'e21': None, 'v20': None, 'vmax': None, 'adr': why.get('adr'), 'days': 0,
                                'sector': why.get('sector'), 'via': why.get('via'), 'underlying': why.get('underlying'), 'und_above9': False,
                                'qqq_entry': self.qqq_close, 't0': self.now().isoformat(timespec='seconds')}
        s['attempts'][why.get('signal_code', code)] = s['attempts'].get(why.get('signal_code', code), 0) + 1
        key = 'new_short_today' if side == 'short' or why.get('count_short') else 'new_today'
        prev = s.get(key, {})
        s[key] = {'d': s['day'], 'n': (prev.get('n', 0) if prev.get('d') == s['day'] else 0) + 1}
        self.px[code] = avg
        save(s)

    def book_close(self, code, n, avg, fee, why):
        s, p = self.s, self.s['positions'][code]
        side = p.get('side', 'long')
        if side == 'short':
            s['cash'] -= n * avg + fee
            p['pnl'] += n * (p['entry'] - avg) - fee
        else:
            s['cash'] += n * avg - fee
            p['pnl'] += n * (avg - p['entry']) - fee
        s['fees'] += fee
        p['qty'] -= n
        if why.get('flag'):
            p[why['flag']] = True
        if p['qty'] <= 0:
            risk = p['init_qty'] * ((p['init_stop'] - p['entry']) if side == 'short' else (p['entry'] - p['init_stop']))
            t = {'code': code, 'kind': p['kind'], 'side': side, 'in': p['date'], 'out': s['day'], 'entry': p['entry'], 'exit': avg,
                 'qty': p['init_qty'], 'pnl': round(p['pnl'], 2), 'R': round(p['pnl'] / risk, 2) if risk > 0 else None, 'reason': why['reason']}
            s['trades'].append(t)
            del s['positions'][code]
            self.after_close(t)
        save(s)

    def after_close(self, t):
        s = self.s
        if t['pnl'] > 0:
            s['loss_streak'], s['low_risk'] = 0, False
        elif t['reason'] == '止损' and t['pnl'] < 0:
            s['loss_streak'] += 1
            if s['loss_streak'] >= 6:
                s.update(loss_streak=0, low_risk=True, halt_today=True, halt_days=max(s['halt_days'], 2))
                self.notify('假设24 连续 6 笔止损，停手 2 个交易日', self.summary())

    # ---- 盘中
    def tick(self, close):
        s, now = self.s, self.now()
        if s['orders']:  # 有没了结的订单时先弄清楚，否则可能重复买卖
            self.resolve_orders()
            self.block = None
            self.reconcile()
        codes = list(dict.fromkeys([*s['positions'], *self.cands, *self.fb, *self.shorts, *self.spikes, *self.second]))
        if not codes:
            return
        snap = self.b.snapshot(codes)
        today = now.strftime('%Y-%m-%d')
        live = {c: x for c, x in snap.items() if str(x['update_time'])[:10] == today and float(x['last_price'] or 0) > 0
                and not bool(x.get('suspension'))}
        for c in list(s['positions']):
            if c in live:
                self.manage(c, live[c], close)
        if now < close - timedelta(minutes=15):
            for c in list(self.cands):
                if c in live:
                    self.try_entry(c, live[c])
            for c in list(self.fb):
                if c in live:
                    self.try_fb(c, live[c])
            if ENABLE_SHORTS:
                for c in list(self.shorts):
                    if c in live:
                        self.try_short(c, live[c])
                for c in list(self.spikes):
                    if c in live:
                        self.try_spike(c, live[c], '暴涨后做空')
                for c in list(self.second):
                    if c in live:
                        self.try_spike(c, live[c], '第二次做空')

    def sell(self, code, qty, reason, flag=None):
        p = self.s['positions'][code]
        qty = min(int(qty), p['qty'])
        if qty <= 0:
            return
        short = p.get('side') == 'short'
        n, avg, fee = self.trade(code, TrdSide.BUY if short else TrdSide.SELL, qty, None, {'reason': reason}, 15, act='close')
        if not n:
            log(f'{code} {reason} 平仓单未成交，下一轮重试')
            return
        entry = p['entry']
        self.book_close(code, n, avg, fee, {'reason': reason, 'flag': flag})
        log(f"{'平空' if short else '卖出'} {code} {n} 股 @ {avg}（{reason}）")
        self.notify(f"假设24 {'平空' if short else '卖出'} {code[3:]}：{reason}", [f'{n} 股 @ ${avg:.2f}，开仓价 ${entry:.2f}'] + self.summary())

    def manage_inverse(self, c, p, px, close):
        """反向 ETF 表达的空头：仓位是 ETF 多头，出场按对应的做空规则"""
        late = self.now() >= close - timedelta(minutes=10)
        part = max(1, math.floor(p['init_qty'] * 0.15))
        risk = p['entry'] - p['init_stop']
        if px <= p['stop']:
            return self.sell(c, p['qty'], '止损' if p['stop'] < p['entry'] else '保本止损')
        if p['kind'] in ('暴涨后做空', '第二次做空'):
            if not p['fast'] and (px >= p['entry'] * 1.05 or px >= p['entry'] + 3 * risk):
                self.sell(c, part, '快速下跌减仓', 'fast')
            if c in self.s['positions'] and p['days'] >= 3:
                return self.sell(c, p['qty'], '持有 3 日到期')
        if c in self.s['positions'] and not p['r3'] and px >= p['entry'] + 3 * risk:
            self.sell(c, part, '3R 减仓', 'r3')
        if c in self.s['positions'] and late:
            if not p['sector_exit'] and self.sector_break(p):
                self.sell(c, max(1, math.floor(p['qty'] * 0.5)), '板块跌破 EMA9 减半', 'sector_exit')
            if c in self.s['positions'] and p.get('und_above9'):
                self.sell(c, p['qty'], '标的收盘站上 EMA9')

    def sector_break(self, p):
        st = self.s.get('sectors', {}).get(p.get('sector')) or {}
        return st.get('above_e9') is False

    def manage(self, c, x, close):
        p, px = self.s['positions'][c], float(x['last_price'])
        self.px[c] = p['last'] = px
        late = self.now() >= close - timedelta(minutes=10)
        part = max(1, math.floor(p['init_qty'] * 0.15))
        if p.get('via') == 'inverse_etf':
            return self.manage_inverse(c, p, px, close)
        if p.get('side') == 'short':
            risk = p['init_stop'] - p['entry']
            if px >= p['stop']:
                return self.sell(c, p['qty'], '止损' if p['stop'] > p['entry'] else '保本止损')
            if p['kind'] in ('暴涨后做空', '第二次做空'):
                if not p['fast'] and (px <= p['entry'] * 0.95 or px <= p['entry'] - 3 * risk):
                    self.sell(c, part, '快速下跌减仓', 'fast')
                if c in self.s['positions'] and p['days'] >= 3:
                    return self.sell(c, p['qty'], '持有 3 日到期')
            if c in self.s['positions'] and not p['r3'] and px <= p['entry'] - 3 * risk:
                self.sell(c, part, '3R 减仓', 'r3')
            if c in self.s['positions'] and late and p['e9']:
                if not p['sector_exit'] and self.sector_break(p):
                    self.sell(c, max(1, math.floor(p['qty'] * 0.5)), '板块跌破 EMA9 减半', 'sector_exit')
                if c in self.s['positions'] and px > p['e9']:
                    self.sell(c, p['qty'], '收盘站上 EMA9')
            return
        if px <= p['stop']:
            return self.sell(c, p['qty'], '止损' if p['stop'] < p['entry'] else '保本止损')
        if p['kind'] == '假跌破抄底':                                   # 7A.3：接近均线就止盈，不跟随 EMA9
            if p['e9'] and any(px >= e * (1 - 0.3 * p['adr']) for e in (p['e9'], p['e21'] or p['e9'])):
                return self.sell(c, p['qty'], '到达均线止盈')
            return
        if late and p['e9']:
            e9 = p['e9'] + 0.2 * (px - p['e9'])
            vol = float(x['volume'] or 0)
            if not p['vol'] and px > p['entry'] and vol >= max(p['vmax'], 2 * p['v20']) and float(x['high_price']) >= e9 * 1.15:
                self.sell(c, max(1, math.floor(p['qty'] * 0.25)), '巨量冲高减仓', 'vol')
            if c in self.s['positions'] and not p['ext'] and px >= e9 * 1.15:
                self.sell(c, part, '高出 EMA9 15% 减仓', 'ext')
        if c in self.s['positions'] and not p['r3'] and px >= p['entry'] + 3 * (p['entry'] - p['init_stop']):
            self.sell(c, part, '3R 减仓', 'r3')
        if c in self.s['positions'] and late and p['e9'] and p['above9'] and px < p['e9'] + 0.2 * (px - p['e9']):
            if p.get('rs') and p.get('e21') and px > p['e21']:          # 11.4 相对强度仍在：不卖，只上移止损
                ns = round(p['rev_low'] - 0.01, 2) if p.get('rev_low') else None
                if ns and p['stop'] < ns < px:
                    p['stop'] = ns
                    log(f"{c} 回撤但强于 QQQ，止损上移到 {ns:.2f}")
                return
            self.sell(c, p['qty'], '收盘跌破 EMA9')

    def _long_count(self):
        n = self.s.get('new_today', {})
        return n.get('n', 0) if n.get('d') == self.s['day'] else 0

    def _short_count(self):
        n = self.s.get('new_short_today', {})
        return n.get('n', 0) if n.get('d') == self.s['day'] else 0

    def _max_one(self):
        return MAX_ONE if self.margin else MAX_ONE_NOMARGIN

    def _room(self, side):
        if side != 'long':
            return None
        return (MAX_LONG_EXP if self.margin else MAX_LONG_EXP_NOMARGIN) * self.cap - self.long_exposure()

    def _size(self, c, risk, entry, stop, cap, side='long'):
        return size(self.equity(), risk, entry, stop, cap, self.open_risk(), capital=self.cap,
                    max_one=self._max_one(), room=self._room(side), side=side)

    def _common_block(self, c):
        s = self.s
        return (self.block or ('停手中' if s['halt_today'] else None)
                or ('持仓已满 4 只' if len(s['positions']) >= MAX_POS else None)
                or ('当天已交易 2 次' if s['attempts'].get(c, 0) >= 2 else None))

    def try_entry(self, c, x):
        s, cd, now = self.s, self.cands[c], self.now()
        if c in s['positions']:
            return
        px = float(x['last_price'])
        t = now.hour * 60 + now.minute
        kind = trig = None
        if cd['pull'] and 571 <= t < 630:
            m = 1 if t < 575 else 5
            k = self.b.bars(c, m)
            stamp, today = now.strftime('%Y-%m-%d %H:%M:%S'), now.strftime('%Y-%m-%d')
            done = k[(k['time_key'].str[:10] == today) & (k['time_key'] <= stamp)]
            if len(done):
                kind, trig = '回调', round(float(done['high'].iloc[-1]) + 0.01, 2)
                bar_low, bar = float(k['low'].iloc[-1]), done['time_key'].iloc[-1]
        if kind is None and cd['brk'] and t >= 575:
            if 'or_high' not in cd:
                k = self.b.bars(c, 5)
                f = k[k['time_key'] == now.strftime('%Y-%m-%d') + ' 09:35:00']
                cd['or_high'] = float(f['high'].iloc[0]) if len(f) else None
            if cd['or_high']:
                kind, trig = '突破', round(max(cd['prev_high'], cd['or_high']) + 0.01, 2)
                bar_low, bar = float(self.b.bars(c, 5)['low'].iloc[-1]), 'day'
        if kind is None:
            return
        # 必须先看到价格在触发价下方、再涨上来；一开始就在上方的不追
        key = (c, kind, bar)
        if px < trig:
            self.seen[key] = True
            return
        if not self.seen.pop(key, False):
            return
        info = {'trigger': trig, 'price': px, 'adr': round(cd['adr'], 4)}
        risk = RISK_LOW if self.reduced() else self.risk
        why = (self._common_block(c) or ('市场环境不合格' if not self.max_new else None)
               or ('当天新开仓已满' if self._long_count() >= self.max_new else None)
               or ('同行业已有持仓' if any(p.get('side', 'long') == 'long' and p['ind'] == cd['ind'] for p in s['positions'].values()) else None))
        ask = float(x['ask_price'] or 0)
        limit = round(trig * (1 + CHASE), 2)
        if not why and (ask <= 0 or ask > limit):
            why = '价格已高出触发价 0.3%'
        if why:
            return self.reject(c, kind, why, **info)
        stop, why = pick_stop(ask, float(x['low_price']), bar_low, cd['adr'])
        if why:
            return self.reject(c, kind, why, **info)
        qty = self._size(c, risk, limit, stop, cd['cap'])
        if qty < 1:
            return self.reject(c, kind, '股数不足 1 股或敞口/总风险已满', stop=stop, **info)
        why = {'kind': kind, 'stop': stop, 'ind': cd['ind'], 'adr': cd['adr'], 'side': 'long'}
        n, avg, fee = self.trade(c, TrdSide.BUY, qty, limit, why, 20)
        append(SIGNALS_F, {'code': c, 'kind': kind, 'result': '成交' if n else '未成交', 'stop': stop, 'risk': risk, 'qty': qty,
                           'filled': n, 'avg': avg, 'side': 'long', 'env': self.env.get('QQQ'), 'cap': round(self.cap, 2), **info})
        if n:
            self.book_open(c, n, avg, fee, why)
            log(f'买入 {c} {n} 股 @ {avg}（{kind}，止损 {stop}）')
            self.notify(f'假设24 买入 {c[3:]}：{kind}', [f'{n} 股 @ ${avg:.2f}，止损 ${stop:.2f}（{(avg - stop) / avg:.2%}），风险 {risk:.2%}'] + self.summary())

    def try_fb(self, c, x):
        """7A 假跌破抄底：跌破前一日低点后 5 分钟内收回，在被跌破的低点附近买入"""
        s, fx, now = self.s, self.fb[c], self.now()
        if c in s['positions']:
            return
        px = float(x['last_price'])
        level = fx['prev_low']
        if 'broken' not in fx:
            if px < level:
                fx.update(broken=True, break_low=min(px, float(x['low_price'] or px)), t=now)
            return
        fx['break_low'] = min(fx['break_low'], float(x['low_price'] or px), px)
        if now - fx['t'] > timedelta(minutes=5):
            fx.pop('broken', None)
            return
        if px <= level:
            return
        info = {'trigger': level, 'price': px, 'adr': round(fx['adr'], 4), 'break_low': round(fx['break_low'], 2)}
        blocked_env = self.max_new == 0
        risk = (RISK_LOW if self.reduced() else RISK_FULL) if blocked_env else (RISK_LOW if self.reduced() else self.risk)
        cap_new = 1 if blocked_env else self.max_new
        why = (self._common_block(c) or ('当天新开仓已满' if self._long_count() >= cap_new else None)
               or ('同行业已有持仓' if any(p.get('side', 'long') == 'long' and p['ind'] == fx['ind'] for p in s['positions'].values()) else None))
        ask = float(x['ask_price'] or 0)
        limit = round(level * (1 + CHASE), 2)
        if not why and (ask <= 0 or ask > limit):
            why = '价格已高出触发价 0.3%'
        stop = round(fx['break_low'] - 0.01, 2)
        d = (ask - stop) / ask if ask else 0
        if not why and not (MIN_STOP <= d <= min(MAX_STOP, 0.5 * fx['adr'])):
            why = '止损距离超过上限' if d > min(MAX_STOP, 0.5 * fx['adr']) else f'止损距离不足 {MIN_STOP:.1%}'
        if why:
            return self.reject(c, '假跌破抄底', why, **info)
        qty = self._size(c, risk, limit, stop, fx['cap'])
        if qty < 1:
            return self.reject(c, '假跌破抄底', '股数不足 1 股或敞口/总风险已满', stop=stop, **info)
        why = {'kind': '假跌破抄底', 'stop': stop, 'ind': fx['ind'], 'adr': fx['adr'], 'side': 'long'}
        n, avg, fee = self.trade(c, TrdSide.BUY, qty, limit, why, 20)
        append(SIGNALS_F, {'code': c, 'kind': '假跌破抄底', 'result': '成交' if n else '未成交', 'stop': stop, 'risk': risk, 'qty': qty,
                           'filled': n, 'avg': avg, 'side': 'long', 'env': self.env.get('QQQ'), 'support': fx['support'], **info})
        if n:
            self.book_open(c, n, avg, fee, why)
            log(f'买入 {c} {n} 股 @ {avg}（假跌破抄底，止损 {stop}）')
            self.notify(f'假设24 买入 {c[3:]}：假跌破抄底', [f'{n} 股 @ ${avg:.2f}，止损 ${stop:.2f}（{(avg - stop) / avg:.2%}），风险 {risk:.2%}'] + self.summary())

    def prev_bar_low(self, c, now):
        k = self.b.bars(c, 5)
        stamp, today = now.strftime('%Y-%m-%d %H:%M:%S'), now.strftime('%Y-%m-%d')
        done = k[(k['time_key'].str[:10] == today) & (k['time_key'] <= stamp)]
        if not len(done):
            return None, None
        low = float(done['low'].iloc[-1])
        return round(low - 0.01, 2), str(done['time_key'].iloc[-1])

    def _open_inverse(self, c, etf, kind, cd, stock_px, stock_stop, risk, info, sector):
        """用反向 ETF 表达空头：买 ETF，止损幅度按标的换算，止损价按 ETF 自身价格"""
        s = self.s
        d = (stock_stop - stock_px) / stock_px
        x = (self.b.snapshot([etf]) or {}).get(etf)
        ask = float((x or {}).get('ask_price') or 0)
        why = (self.block or ('停手中' if s['halt_today'] else None) or ('持仓已满 4 只' if len(s['positions']) >= MAX_POS else None)
               or ('当天已交易 2 次' if s['attempts'].get(c, 0) >= 2 else None)
               or ('当天做空已满 2 笔' if self._short_count() >= 2 else None)
               or ('反向ETF无报价' if ask <= 0 else None))
        if why:
            return self.reject(c, kind, why, **info)
        stop = round(ask * (1 - d), 2)
        info = {**info, 'etf': etf, 'etf_entry': ask}
        qty = self._size(etf, risk, ask, stop, None, side='long')
        if qty < 1:
            return self.reject(c, kind, '股数不足 1 股或敞口/总风险已满', stop=stop, **info)
        limit = round(ask * (1 + CHASE), 2)
        why = {'kind': kind, 'stop': stop, 'ind': cd['ind'], 'adr': None, 'side': 'long', 'via': 'inverse_etf', 'underlying': c,
               'sector': sector, 'count_short': True, 'signal_code': c}
        n, avg, fee = self.trade(etf, TrdSide.BUY, qty, limit, why, 20)
        append(SIGNALS_F, {'code': c, 'kind': kind, 'result': '成交' if n else '未成交', 'stop': stop, 'risk': risk, 'qty': qty,
                           'filled': n, 'avg': avg, 'side': 'long', 'via': 'inverse_etf', 'etf': etf,
                           'env': self.env.get('QQQ'), 'sector': sector, **info})
        if n:
            self.book_open(etf, n, avg, fee, why)
            log(f'买入反向ETF {etf} {n} 股 @ {avg}（{kind}，标的 {c}，止损 {stop}）')
            self.notify(f'假设24 买入反向ETF {etf[3:]}：{kind}', [f'{n} 股 @ ${avg:.2f}，止损 ${stop:.2f}，标的 {c[3:]}'] + self.summary())

    def _open_short(self, c, x, kind, cd, stop, risk, info, sector=None):
        s = self.s
        etf = INVERSE_ETF.get(c) if ALLOW_LEVERAGED_ETF else None
        if etf:
            return self._open_inverse(c, etf, kind, cd, float(x['bid_price'] or x['last_price']), stop, risk, info, sector)
        bid = float(x['bid_price'] or 0)
        trig = info['trigger']
        limit = round(trig * (1 - CHASE), 2)
        why = (self.block or ('停手中' if s['halt_today'] else None) or ('持仓已满 4 只' if len(s['positions']) >= MAX_POS else None)
               or ('当天已交易 2 次' if s['attempts'].get(c, 0) >= 2 else None)
               or ('当天做空已满 2 笔' if self._short_count() >= 2 else None)
               or ('价格已低于触发价 0.3%' if bid <= 0 or bid < limit else None))
        if why:
            return self.reject(c, kind, why, **info)
        qty = self._size(c, risk, limit, stop, None, side='short')
        if qty < 1:
            return self.reject(c, kind, '股数不足 1 股或总风险已满', stop=stop, **info)
        why = {'kind': kind, 'stop': stop, 'ind': cd['ind'], 'adr': cd['adr'], 'side': 'short', 'sector': sector}
        try:
            n, avg, fee = self.trade(c, TrdSide.SELL, qty, limit, why, 20)   # 空仓 SELL 在模拟盘自动转为卖空
        except RuntimeError as ex:                       # 模拟盘若不支持融券卖空：记录并放弃该候选，不反复试
            self.reject(c, kind, f'券商拒绝做空：{str(ex)[:80]}', **info)
            for m in (self.shorts, self.spikes, self.second):
                m.pop(c, None)
            return
        append(SIGNALS_F, {'code': c, 'kind': kind, 'result': '成交' if n else '未成交', 'stop': stop, 'risk': risk, 'qty': qty,
                           'filled': n, 'avg': avg, 'side': 'short', 'env': self.env.get('QQQ'), 'sector': sector, **info})
        if n:
            self.book_open(c, n, avg, fee, why)
            log(f'做空 {c} {n} 股 @ {avg}（{kind}，止损 {stop}）')
            self.notify(f'假设24 做空 {c[3:]}：{kind}', [f'{n} 股 @ ${avg:.2f}，止损 ${stop:.2f}（{(stop - avg) / avg:.2%}），风险 {risk:.2%}'] + self.summary())

    def try_short(self, c, x):
        """12 反弹做空：反弹到下行 EMA9/21 附近后，5 分钟 K 线跌破前一根低点才做空"""
        s, cd, now = self.s, self.shorts[c], self.now()
        if c in s['positions']:
            return
        px = float(x['last_price'])
        high = float(x['high_price'] or px)
        if high < min(cd['e9'], cd['e21']) * 0.99:       # 当天还没反弹到下行均线附近
            return
        trig, bar = self.prev_bar_low(c, now)
        if not trig:
            return
        key = (c, '反弹做空', bar)
        if px > trig:
            self.seen[key] = True
            return
        if not self.seen.pop(key, False):
            return
        info = {'trigger': trig, 'price': px, 'adr': round(cd['adr'], 4), 'sector': cd['sector'], 'first_rebound': cd['first']}
        bid = float(x['bid_price'] or 0)
        stop, why = pick_short_stop(bid or px, high, float(x['high_price'] or high), cd['adr'])
        if why:
            return self.reject(c, '反弹做空', why, **info)
        risk = RISK_LOW if self.reduced() else RISK_FULL
        self._open_short(c, x, '反弹做空', cd, stop, risk, info, cd['sector'])

    def try_spike(self, c, x, kind):
        """12A 暴涨后做空 / 第二次做空：跳空高开 → 跌破当天 VWAP → 反弹不破日高 → 5 分钟跌破前低"""
        s, cd, now = self.s, (self.spikes if kind == '暴涨后做空' else self.second)[c], self.now()
        if c in s['positions']:
            return
        px = float(x['last_price'])
        op = float(x['open_price'] or 0)
        if not op or op <= cd['prev_close']:              # 必须跳空高开
            return
        k = self.b.bars(c, 1)
        today = now.strftime('%Y-%m-%d')
        vwap = intraday_vwap(k[k['time_key'].str[:10] == today])
        if not vwap:
            return
        if px < vwap:
            cd['below_vwap'] = True
        if not cd.get('below_vwap'):
            return
        trig, bar = self.prev_bar_low(c, now)
        if not trig:
            return
        key = (c, kind, bar)
        if px > trig:
            self.seen[key] = True
            return
        if not self.seen.pop(key, False):
            return
        high = float(x['high_price'] or px)
        info = {'trigger': trig, 'price': px, 'adr': round(cd['adr'], 4), 'vwap': round(vwap, 2), 'open': op}
        bid = float(x['bid_price'] or 0)
        stop, why = pick_short_stop(bid or px, high, high, cd['adr'], min_stop=SPIKE_MIN_STOP)
        if why:
            return self.reject(c, kind, why, **info)
        risk = (RISK_LOW if self.reduced() else 0.01) if kind == '暴涨后做空' else (RISK_LOW if self.reduced() else RISK_FULL)
        self._open_short(c, x, kind, cd, stop, risk, info, None)

    def reduced(self):
        t = self.s['trades']
        return self.s['low_risk'] or self.s['dd_mode'] or len(t) < 20 or sum(x['pnl'] for x in t[-10:]) <= 0

    # ---- 收盘后
    def end_day(self, today):
        s = self.s
        if s['eod_done'] == today:
            return
        for c, p in s['positions'].items():
            k = self.b.daily(c)
            p['last'] = self.px[c] = float(k['close'].iloc[-1])
            self.update_daily(p, k)
        nav = self.nav()
        s['peak_nav'] = max(s['peak_nav'], nav)
        if s['dd_mode'] and nav >= s['peak_nav'] * 0.95:
            s['dd_mode'] = False
        if not s['dd_mode']:
            s['dd_ref'] = s['peak_nav']
        if nav <= s['dd_ref'] * 0.92:
            s.update(dd_mode=True, dd_ref=nav, halt_days=max(s['halt_days'], 10))
            self.notify('假设24 回撤 8%，停手 10 个交易日', self.summary())
        s['eod_done'] = today
        save(s)
        self.reconcile()

    def summary(self):
        s, e = self.s, self.equity()
        w = [t for t in s['trades'] if t['pnl'] > 0]
        return [f"总资产 ${e:,.2f}，已投入 ${s['invested']:,.2f}，收益 {e / s['invested'] - 1:+.2%}，现金 ${s['cash']:,.2f}",
                f"持仓 {len(s['positions'])} 只：" + ('、'.join(f"{c[3:]} {p['qty']} 股（止损 {p['stop']:.2f}）" for c, p in s['positions'].items()) or '无'),
                f"已平仓 {len(s['trades'])} 笔，盈利 {len(w)} 笔"]


# ---------------------------------------------------------------- 主流程
def single_instance():
    import msvcrt
    os.makedirs(OUT, exist_ok=True)
    f = open(os.path.join(OUT, 'h24.lock'), 'a+')
    try:
        f.seek(0); msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        return None
    return f


def alert_once(key, subject, lines):
    """同一天同一类故障只发一封"""
    f = os.path.join(OUT, 'h24_alert.json')
    tag = f"{datetime.now(ET):%Y-%m-%d}|{key}"
    try:
        old = json.load(open(f, encoding='utf-8'))
    except (OSError, ValueError):
        old = []
    if tag in old:
        return
    mp.notify(subject, lines)
    json.dump((old + [tag])[-30:], open(f, 'w', encoding='utf-8'), ensure_ascii=False)


def publish(b, s, e):
    try:
        from paper_publish import push
        push(b, s, e)
    except Exception as ex:
        log(f'同步状态失败（不影响交易）：{ex}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['scan', 'status', 'run', 'publish'])
    ap.add_argument('--submit', action='store_true')
    a = ap.parse_args()
    now = datetime.now(ET)
    if a.cmd == 'run':
        if not a.submit:
            raise SystemExit('run 需要 --submit')
        if now.weekday() >= 5 or not (9 * 60 + 10 <= now.hour * 60 + now.minute < 16 * 60 + 40):
            return
    lock = single_instance() if a.cmd != 'status' else True
    if not lock:
        return
    try:
        socket.create_connection(('127.0.0.1', int(os.environ.get('MOOMOO_OPEND_PORT', '11111'))), 5).close()
    except OSError:
        log('连不上 OpenD')
        if a.cmd == 'run':
            alert_once('opend', '假设24 连不上 OpenD，止损没有在执行', ['请检查 OpenD 是否已启动并登录；程序每 5 分钟自动重试。'])
        return
    b = Broker24()
    try:
        s = load() or new_state(now.strftime('%Y-%m-%d'))
        e = Engine(b, s)
        if a.cmd == 'status':
            print('\n'.join(e.summary())); print('名单', list(s['watch'])); return
        if a.cmd == 'publish':
            return publish(b, s, e)
        if a.cmd == 'scan':
            e.scan(b.last_session(now)); return
        run(b, s, e)
    except Exception as ex:
        log(f'异常退出：{ex!r}')
        if a.cmd == 'run':
            alert_once(type(ex).__name__, '假设24 程序中断', [repr(ex)[:500], '程序每 5 分钟自动重启；重启前止损不生效。'])
        raise
    finally:
        b.close()


def run(b, s, e):
    today = e.now().strftime('%Y-%m-%d')
    close = b.session(today)
    if not close or s['eod_done'] == today and s['last_scan'] == today:
        return
    if e.now() < close:
        e.scan(b.last_session(e.now()))
        e.start_day(today)
        publish(b, s, e)
        fails, last_pub, ep = 0, 0.0, False
        while e.now() < close:
            t = e.now()
            if t.hour * 60 + t.minute >= 570:
                try:
                    e.tick(close); fails = 0
                except Exception as ex:
                    fails += 1
                    log(f'本轮出错（连续 {fails} 次）：{ex}')
                    if fails == 5:
                        alert_once('tick', '假设24 盯价连续出错，止损可能没有执行', [str(ex)[:500]])
                    if fails >= 20:
                        raise
                if not ep and t.hour >= 10:
                    ep = True
                    try:
                        record_gaps(b)
                    except Exception as ex:
                        log(f'跳空记录失败：{ex}')
                if time.time() - last_pub > 60:
                    save(s); publish(b, s, e); last_pub = time.time()
            time.sleep(POLL)
    s['day'] = today
    e.resolve_orders()
    while e.now() < close + timedelta(minutes=8):
        time.sleep(10)
    e.end_day(today)
    e.scan(today)
    publish(b, s, e)


def record_gaps(b):
    """财报跳空：第一版只记录，不下单"""
    _, codes = b.screen(change_min=5)
    for c, x in (b.snapshot(codes) if codes else {}).items():
        gap = float(x['open_price']) / float(x['prev_close_price']) - 1 if float(x['prev_close_price'] or 0) else 0
        if gap >= 0.10:
            append(SIGNALS_F, {'code': c, 'kind': '财报跳空', 'result': '只记录', 'gap': round(gap, 4), 'price': float(x['last_price'])})


if __name__ == '__main__':
    main()
