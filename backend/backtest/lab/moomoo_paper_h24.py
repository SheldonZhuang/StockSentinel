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
H26_STATE_F = os.path.join(OUT, 'h26_state.json')
ORDERS_F = os.path.join(OUT, 'h24_orders.jsonl')
SIGNALS_F = os.path.join(OUT, 'h24_signals.jsonl')

INIT_USD, MONTHLY_USD = mp.INIT_USD, mp.MONTHLY_USD
WATCH_DAYS, WATCH_ADD, WATCH_MAX = 15, 10, 100
RISK_FULL, RISK_LOW = 0.005, 0.0025
MAX_STOP, MIN_STOP = 0.03, 0.005
MAX_POS, MAX_ONE, MAX_RISK = 4, 0.20, 0.02
SMALL_CAP = 2e9
CHASE = 0.003          # 限价最多高出触发价 0.3%
POLL = 3
QUERY_GAP = 4          # 查订单间隔秒数：moomoo 限每 30 秒 10 次，与假设 19–23 共用额度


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


def pick_stop(entry, day_low, bar_low, adr):
    """先当天最低，再触发 K 线最低；返回 (止损价, 拒绝原因)"""
    cap = min(MAX_STOP, 0.5 * adr)
    why = '止损距离超过上限'
    for low in (day_low, bar_low):
        if not low or low <= 0:
            continue
        stop = round(low - 0.01, 2)
        d = (entry - stop) / entry
        if MIN_STOP <= d <= cap:
            return stop, None
        if d < MIN_STOP:
            why = '止损距离不足 0.5%'
    return None, why


def size(equity, cash, risk, entry, stop, cap, open_risk):
    budget = min(equity * risk * (0.5 if cap and cap < SMALL_CAP else 1), equity * MAX_RISK - open_risk)
    if budget <= 0:
        return 0
    return max(0, math.floor(min(budget / (entry - stop), equity * MAX_ONE / entry, cash / entry)))


# ---------------------------------------------------------------- 账本
def new_state(today):
    return {'created': today, 'invested': INIT_USD, 'cash': INIT_USD, 'units': INIT_USD, 'peak_nav': 1.0, 'dd_ref': 1.0,
            'contributions': [{'d': today, 'usd': INIT_USD}], 'last_month_funded': today[:7],
            'positions': {}, 'watch': {}, 'breadth': [], 'trades': [], 'orders': {}, 'attempts': {},
            'loss_streak': 0, 'halt_days': 0, 'halt_today': None, 'low_risk': False, 'dd_mode': False,
            'day': None, 'last_scan': None, 'eod_done': None, 'fees': 0.0}


def load():
    if not os.path.exists(STATE_F):
        return None
    with open(STATE_F, encoding='utf-8') as f:
        return json.load(f)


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


def other_holdings():
    """假设 26 的持股 {代码: 股数}；正在下单的那只为 None"""
    try:
        with open(H26_STATE_F, encoding='utf-8') as f:
            s = json.load(f)
    except FileNotFoundError:
        return {}
    r = {c: p['qty'] for c, p in s['positions'].items()}
    if s.get('inflight'):
        r[s['inflight']['code']] = None
    return r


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

    # ---- 估值
    def equity(self):
        return self.s['cash'] + sum(p['qty'] * self.px.get(c, p['last']) for c, p in self.s['positions'].items())

    def nav(self):
        return self.equity() / self.s['units']

    def open_risk(self):
        return sum(p['qty'] * max(p['entry'] - p['stop'], 0) for p in self.s['positions'].values())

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
        s['breadth'] = (s['breadth'] + [{'d': d, 'n': int(n)}])[-40:]
        s['last_scan'] = d
        save(s)
        log(f"选股 {d}：{n} 只通过，新加 {len(rows)} 只，名单共 {len(s['watch'])} 只")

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
        q, i = (index_state(self.b.daily(x, today)) for x in ('US.QQQ', 'US.IWM'))
        br = breadth_state([x['n'] for x in s['breadth']])
        self.max_new, self.risk = allowance(q, i, br)
        self.env = {'QQQ': q, 'IWM': i, 'breadth': br, 'max_new': self.max_new, 'risk': self.risk}
        for c, p in s['positions'].items():
            self.update_daily(p, self.b.daily(c, today))
        self.cands = {}
        for c, w in s['watch'].items():
            k = self.b.daily(c, today)
            pull, brk = is_pullback(k), is_breakout(k)
            if pull or brk:
                a = k.iloc[-1]
                self.cands[c] = {'pull': pull, 'brk': brk, 'adr': float(a.adr), 'prev_high': float(a.high), 'cap': w['cap'], 'ind': w['ind']}
        self.b.subscribe_intraday(list(self.cands)[:60])
        self.cands = dict(list(self.cands.items())[:60])
        self.b.allowed = frozenset(self.cands) | frozenset(s['positions'])
        self.reconcile()
        save(s)
        log(f"{today} 环境 {self.env}；候选 {len(self.cands)} 只：{', '.join(self.cands) or '无'}；停手：{'是' if s['halt_today'] else '否'}")

    def update_daily(self, p, k):
        """用已收盘日线更新：是否站上过 EMA9、止损移到成本"""
        a = k.iloc[-1]
        p.update(e9=float(a.e9), v20=float(a.v20), vmax=float(k['volume'].tail(19).max()))
        held = k[k['time_key'].str[:10] >= p['date']]
        if (held['close'] > held['e9']).any():
            p['above9'] = True
        # 在 EMA9 下方买的回调，买入时 EMA9 就高于买入价；要等站上 EMA9 且收盘有盈利才移，否则次日必被卖出
        if p['above9'] and a.close > a.e9 > p['entry'] and p['stop'] < p['entry']:
            p['stop'] = p['entry']
            log(f"{p['code']} EMA9 已高于买入价，止损移到 {p['entry']:.2f}")

    def reconcile(self):
        pos, o = self.b.positions(), other_holdings()
        # 假设 26 在同一账户里可能持有同一只：先减掉它的；它正在下单的那只这次不比
        bad = [f"{c} 券商 {pos.get(c, 0):g} / 账本 {p['qty']}" + (f' + 假设26 {o[c]}' if o.get(c) else '')
               for c, p in self.s['positions'].items() if o.get(c, 0) is not None and pos.get(c, 0) != p['qty'] + o.get(c, 0)]
        if bad and not self.block:
            self.notify('假设24 对账不一致，已停止新开仓', bad)
        self.block = '对账不一致' if bad else None
        return bad

    # ---- 订单：先记意图再下单，重启后按备注找回，避免漏记或重复
    def trade(self, code, side, qty, price, why, wait, abort=None):
        s, tag = self.s, f'H24-{uuid.uuid4().hex[:10]}'
        s['orders'][tag] = {'code': code, 'side': 'BUY' if side == TrdSide.BUY else 'SELL', 'qty': qty, 'why': why, 'oid': None}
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
            if n and o['side'] == 'BUY':
                self.book_buy(o['code'], n, avg, fee, o['why'])
            elif n:
                self.book_sell(o['code'], n, avg, fee, o['why'])
            log(f"找回中断前的订单 {oid}：成交 {n}")
        save(self.s)

    def book_buy(self, code, n, avg, fee, why):
        s = self.s
        s['cash'] -= n * avg + fee; s['fees'] += fee
        s['positions'][code] = {'code': code, 'qty': n, 'init_qty': n, 'entry': avg, 'stop': why['stop'], 'init_stop': why['stop'],
                                'date': s['day'], 'kind': why['kind'], 'ind': why['ind'], 'last': avg, 'pnl': -fee,
                                'above9': False, 'r3': False, 'ext': False, 'vol': False, 'e9': None, 'v20': None, 'vmax': None}
        s['attempts'][code] = s['attempts'].get(code, 0) + 1
        s['new_today'] = {'d': s['day'], 'n': (s.get('new_today', {}).get('n', 0) if s.get('new_today', {}).get('d') == s['day'] else 0) + 1}
        self.px[code] = avg
        save(s)

    def book_sell(self, code, n, avg, fee, why):
        s, p = self.s, self.s['positions'][code]
        s['cash'] += n * avg - fee; s['fees'] += fee
        p['qty'] -= n; p['pnl'] += n * (avg - p['entry']) - fee
        if why.get('flag'):
            p[why['flag']] = True
        if p['qty'] <= 0:
            risk = p['init_qty'] * (p['entry'] - p['init_stop'])
            t = {'code': code, 'kind': p['kind'], 'in': p['date'], 'out': s['day'], 'entry': p['entry'], 'exit': avg, 'qty': p['init_qty'],
                 'pnl': round(p['pnl'], 2), 'R': round(p['pnl'] / risk, 2) if risk > 0 else None, 'reason': why['reason']}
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
        codes = list(dict.fromkeys([*s['positions'], *self.cands]))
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

    def sell(self, code, qty, reason, flag=None):
        p = self.s['positions'][code]
        qty = min(int(qty), p['qty'])
        if qty <= 0:
            return
        n, avg, fee = self.trade(code, TrdSide.SELL, qty, None, {'reason': reason, 'flag': flag}, 15)
        if not n:
            log(f'{code} {reason} 卖单未成交，下一轮重试')
            return
        entry = p['entry']
        self.book_sell(code, n, avg, fee, {'reason': reason, 'flag': flag})
        log(f'卖出 {code} {n} 股 @ {avg}（{reason}）')
        self.notify(f'假设24 卖出 {code[3:]}：{reason}', [f'{n} 股 @ ${avg:.2f}，买入价 ${entry:.2f}'] + self.summary())

    def manage(self, c, x, close):
        p, px = self.s['positions'][c], float(x['last_price'])
        self.px[c] = p['last'] = px
        if px <= p['stop']:
            return self.sell(c, p['qty'], '止损' if p['stop'] < p['entry'] else '保本止损')
        part = max(1, math.floor(p['init_qty'] * 0.15))
        late = self.now() >= close - timedelta(minutes=10)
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
            self.sell(c, p['qty'], '收盘跌破 EMA9')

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
        new = s.get('new_today', {})
        n_new = new.get('n', 0) if new.get('d') == s['day'] else 0
        risk = RISK_LOW if self.reduced() else self.risk
        why = (self.block or ('停手中' if s['halt_today'] else None) or ('市场环境不合格' if not self.max_new else None)
               or ('当天新开仓已满' if n_new >= self.max_new else None) or ('持仓已满 4 只' if len(s['positions']) >= MAX_POS else None)
               or ('当天已买过 2 次' if s['attempts'].get(c, 0) >= 2 else None)
               or ('同行业已有持仓' if any(p['ind'] == cd['ind'] for p in s['positions'].values()) else None))
        ask = float(x['ask_price'] or 0)
        limit = round(trig * (1 + CHASE), 2)
        if not why and (ask <= 0 or ask > limit):
            why = '价格已高出触发价 0.3%'
        if why:
            return self.reject(c, kind, why, **info)
        stop, why = pick_stop(ask, float(x['low_price']), bar_low, cd['adr'])
        if why:
            return self.reject(c, kind, why, **info)
        qty = size(self.equity(), s['cash'], risk, limit, stop, cd['cap'], self.open_risk())
        if qty < 1:
            return self.reject(c, kind, '股数不足 1 股或总风险已满', stop=stop, **info)
        why = {'kind': kind, 'stop': stop, 'ind': cd['ind']}
        n, avg, fee = self.trade(c, TrdSide.BUY, qty, limit, why, 20)
        append(SIGNALS_F, {'code': c, 'kind': kind, 'result': '成交' if n else '未成交', 'stop': stop, 'risk': risk, 'qty': qty, 'filled': n, 'avg': avg, **info})
        if n:
            self.book_buy(c, n, avg, fee, why)
            log(f'买入 {c} {n} 股 @ {avg}（{kind}，止损 {stop}）')
            self.notify(f'假设24 买入 {c[3:]}：{kind}', [f'{n} 股 @ ${avg:.2f}，止损 ${stop:.2f}（{(avg - stop) / avg:.2%}），风险 {risk:.2%}'] + self.summary())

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
