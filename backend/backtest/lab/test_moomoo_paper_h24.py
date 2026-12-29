"""离线测试：python -m pytest backtest/lab/test_moomoo_paper_h24.py（不连 OpenD、不下单）"""
import os
import sys
from datetime import datetime, timedelta

import pandas as pd
import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import moomoo_paper_h24 as h
from moomoo import OrderStatus, TrdSide

C = 'US.AAA'
DAY = '2026-12-28'
CLOSE = datetime(2026, 12, 28, 16, tzinfo=h.ET)


@pytest.fixture(autouse=True)
def tmp(monkeypatch, tmp_path):
    for n in ('STATE_F', 'ORDERS_F', 'SIGNALS_F'):
        monkeypatch.setattr(h, n, str(tmp_path / n))
    monkeypatch.setattr(h, 'OUT', str(tmp_path))


def frame(closes, spread=0.02, vol=1e6, end='2026-12-24'):
    d = pd.bdate_range(end=end, periods=len(closes)).strftime('%Y-%m-%d 00:00:00')
    c = pd.Series(closes, dtype=float)
    return h.indicators(pd.DataFrame({'time_key': d, 'open': c, 'high': c * (1 + spread), 'low': c * (1 - spread), 'close': c, 'volume': vol}))


class Fake:
    allowed = frozenset()

    def __init__(self):
        self.px, self.low, self.high, self.vol, self.fill, self.pos, self.o = 100.0, 98.0, 101.0, 1e6, True, {}, {}
        self.day = frame([100] * 60)
        self.bar_high, self.bar_low = 100.5, 99.0
        self.open_price = 0.0
        self.week = pd.DataFrame({'close': [100.0] * 20})

    def snapshot(self, codes):
        return {c: {'update_time': DAY + ' 10:00:00', 'last_price': self.px, 'ask_price': self.px, 'bid_price': self.px, 'low_price': self.low,
                    'high_price': self.high, 'volume': self.vol, 'suspension': False, 'open_price': self.open_price} for c in codes}

    def bars(self, c, m):
        return pd.DataFrame({'time_key': [f'{DAY} 09:35:00', f'{DAY} 09:40:00', f'{DAY} 09:45:00'], 'high': [100.2, self.bar_high, 101],
                             'low': [98, 98.5, self.bar_low], 'close': [99.5, 99.0, 99.5], 'volume': [1e5, 1e5, 1e5]})

    def daily(self, c, before=None):
        return self.day

    def weekly(self, c):
        return self.week

    def industries(self, codes):
        return {c: 'X' for c in codes}

    def screen_short(self):
        return []

    def place(self, code, side, qty, price, remark):
        oid = str(len(self.o) + 1)
        n = qty if self.fill else 0
        self.o[oid] = {'status': OrderStatus.FILLED_ALL if n else OrderStatus.SUBMITTED, 'filled': n, 'avg': self.px if n else 0, 'qty': qty, 'remark': remark, 'price': price}
        self.pos[code] = self.pos.get(code, 0) + (n if side == TrdSide.BUY else -n)
        return oid

    def order_status(self, oid): return self.o[oid]
    def cancel(self, oid): self.o[oid]['status'] = OrderStatus.CANCELLED_ALL
    def fee(self, oid): return 1.0
    def positions(self): return {k: v for k, v in self.pos.items() if v}
    def find_order(self, tag): return next((k for k, v in self.o.items() if v['remark'] == tag), None)
    def subscribe_intraday(self, c): pass


def engine(**kw):
    b, s = Fake(), h.new_state('2026-12-27')
    s['day'] = DAY
    clock = {'t': datetime(2026, 12, 28, 9, 42, tzinfo=h.ET)}
    mails = []
    e = h.Engine(b, s, now=lambda: clock['t'], notify=lambda *a: mails.append(a[0]), sleep=lambda x: None)
    e.max_new, e.risk = 1, h.RISK_FULL
    e.cap, e.margin, e.qqq_close = 51000.0, False, 100.0
    e.cands = {C: {'pull': True, 'brk': False, 'adr': 0.06, 'prev_high': 101, 'cap': 5e9, 'ind': 'X', **kw}}
    return b, s, e, clock, mails


def buy(b, e):
    b.px = 100.0; e.tick(CLOSE)
    b.px = 100.6; e.tick(CLOSE)


def test_rules():
    assert h.allowance('bull', 'bull', 'strong') == (2, 0.003)       # v2：主档 0.3%
    assert h.allowance('bull', 'bull', 'normal') == (1, 0.0025)
    assert h.allowance('bull', 'range', 'strong') == (1, 0.0025)
    assert h.allowance('range', 'bear', 'strong') == (0, 0.0) == h.allowance('bull', 'bull', 'weak')
    assert h.breadth_state([455]) == 'normal'
    assert h.breadth_state([400] * 20 + [250]) == 'weak' and h.breadth_state([400] * 20 + [400]) == 'strong'


def test_v2_sizing_rules():
    assert h.sizing_capital(51000, 61000) == 56000                   # 盈利只算一半
    assert h.sizing_capital(51000, 41000) == 41000                   # 亏损按净值
    assert h.margin_ok('bull', 61000, 51000) and not h.margin_ok('range', 61000, 51000)
    assert not h.margin_ok('bull', 51000, 51000)                     # 没盈利不能加杠杆


def test_stop_and_size():
    assert h.pick_stop(100, 98, 99, 0.06) == (97.99, None)
    assert h.pick_stop(100, 95, 98.5, 0.06) == (98.49, None)        # 当天最低太远，改用触发 K 线
    assert h.pick_stop(100, 95, 96, 0.06)[0] is None
    assert h.pick_stop(100, 98, 98, 0.02)[0] is None                # 超过半个 ADR
    assert h.pick_stop(100, 99.9, 99.9, 0.06) == (None, '止损距离不足 0.5%')
    assert h.size(51000, 0.0025, 100, 97.5, 5e9, 0, capital=51000, max_one=0.2) == 51
    assert h.size(51000, 0.0025, 100, 97.5, 1e9, 0, capital=51000, max_one=0.2) == 25    # 小盘减半
    assert h.size(51000, 0.003, 100, 99.4, 5e9, 0, capital=51000, max_one=0.2) == 102   # 单只 20%
    assert h.size(51000, 0.003, 100, 99.0, 5e9, 0, capital=51000, max_one=0.5, room=20000) == 153
    assert h.size(51000, 0.003, 100, 99.0, 5e9, 0, capital=51000, max_one=0.5, room=5000) == 50
    assert h.size(51000, 0.003, 100, 97.5, 5e9, 1020, capital=51000, max_one=0.2) == 0   # 总风险 2%
    # 做空：止损在上方
    assert h.pick_short_stop(100, 101, 100.5, 0.06) == (101.01, None)
    assert h.pick_short_stop(100, 100.3, 100.3, 0.06)[0] is None     # 不足 0.5%
    assert h.pick_short_stop(109, 109.3, 109.3, 0.06, min_stop=0.003)[0] is None
    assert h.size(51000, 0.003, 100, 101, 5e9, 0, capital=51000, max_one=0.5, side='short') == 153


def test_daily_patterns():
    up = [50 * 1.01 ** i for i in range(80)]
    assert h.index_state(frame(up)) == 'bull' and h.index_state(frame(up[::-1])) == 'bear'
    assert not h.is_pullback(frame(up[:-1] + [up[-2] * 1.6]))       # 刚暴涨、远离均线
    dip = up + [up[-1] * 0.96, up[-1] * 0.94]
    assert h.is_pullback(frame(dip))
    assert h.is_breakout(frame([100] * 80)) and not h.is_breakout(frame(up))


def test_buy_needs_cross_from_below():
    b, s, e, _, _ = engine()
    b.px = 100.6; e.tick(CLOSE)
    assert not s['positions']
    buy(b, e)
    p = s['positions'][C]
    assert p['stop'] == 97.99 and s['orders'] == {} and b.o['1']['price'] == round(100.51 * 1.003, 2)
    assert abs(s['cash'] - (51000 - p['qty'] * 100.6 - 1)) < 1e-6
    assert p['qty'] * (100.81 - 97.99) <= 51000 * 0.0025 + 1e-6     # 试水期 0.25%


@pytest.mark.parametrize('px', [101.5])
def test_no_chase(px):
    b, s, e, _, _ = engine()
    b.px = 100; e.tick(CLOSE); b.px = px; e.tick(CLOSE)
    assert not s['positions'] and not b.o


def test_gates_block_orders():
    for f in (lambda s, e: s.update(halt_today=True), lambda s, e: setattr(e, 'max_new', 0), lambda s, e: setattr(e, 'block', '对账不一致'),
              lambda s, e: s.update(new_today={'d': DAY, 'n': 1}), lambda s, e: s['attempts'].update({C: 2})):
        b, s, e, _, _ = engine(); f(s, e); buy(b, e)
        assert not b.o


def test_unfilled_buy_is_cancelled():
    b, s, e, _, _ = engine(); b.fill = False; buy(b, e)
    assert not s['positions'] and not s['orders'] and b.o['1']['status'] == OrderStatus.CANCELLED_ALL


def test_stop_even_when_entries_blocked():
    b, s, e, clock, mails = engine(); buy(b, e)
    e.block = '对账不一致'; clock['t'] = datetime(2026, 12, 28, 14, 0, tzinfo=h.ET)
    b.px = 95; e.tick(CLOSE)                                         # 跳空穿过止损
    t = s['trades'][0]
    assert not s['positions'] and t['reason'] == '止损' and t['R'] < -1 and t['exit'] == 95 and s['loss_streak'] == 1
    assert abs(e.equity() - (51000 + t['pnl'])) < 0.02 and len(mails) == 2


def test_scale_out_then_ema9_exit():
    b, s, e, clock, _ = engine(); buy(b, e)
    p = s['positions'][C]; q = p['qty']
    p.update(e9=100.0, v20=1e6, vmax=1e6, above9=True)
    b.px = b.high = 109; e.tick(CLOSE); e.tick(CLOSE)
    assert p['r3'] and p['qty'] == q - int(q * 0.15)                 # 只卖一次
    clock['t'] = datetime(2026, 12, 28, 15, 51, tzinfo=h.ET)
    b.px = 99; e.tick(CLOSE)
    assert s['trades'][0]['reason'] == '收盘跌破 EMA9'


def test_below_ema9_not_sold_before_reclaim():
    b, s, e, clock, _ = engine(); buy(b, e)
    s['positions'][C].update(e9=105.0, v20=1e6, vmax=1e6)
    clock['t'] = datetime(2026, 12, 28, 15, 51, tzinfo=h.ET); e.tick(CLOSE)
    assert C in s['positions']


def test_breakeven_after_ema9_above_entry():
    b, s, e, _, _ = engine(); buy(b, e); p = s['positions'][C]
    e.update_daily(p, frame([130] * 50 + [101] * 2, end=DAY))
    assert p['stop'] == 97.99 and not p['above9']                    # EMA9 高于买入价但股价仍在其下：不移
    e.update_daily(p, frame([100 + i for i in range(60)], end=DAY))
    assert p['stop'] == p['entry'] and p['above9']


def test_unknown_sell_is_not_repeated():
    b, s, e, _, _ = engine(); buy(b, e); q = s['positions'][C]['qty']
    real, b.order_status = b.order_status, lambda oid: None
    b.px = 95
    with pytest.raises(RuntimeError):
        e.tick(CLOSE)
    with pytest.raises(RuntimeError):
        e.tick(CLOSE)
    assert len(b.o) == 2                                             # 一买一卖，没有重复卖
    b.order_status = real; e.tick(CLOSE)
    assert not s['positions'] and s['trades'][0]['qty'] == q and len(b.o) == 2 and e.block is None


def test_six_losses_halt():
    b, s, e, _, _ = engine()
    for _ in range(6):
        e.after_close({'pnl': -10, 'reason': '止损'})
    assert s['halt_today'] and s['halt_days'] == 2 and s['low_risk']
    e.after_close({'pnl': 5, 'reason': '3R'}); assert not s['low_risk']


def test_drawdown_halts_then_resumes():
    b, s, e, _, _ = engine()
    s['cash'] = 46000; e.end_day(DAY)
    assert s['dd_mode'] and s['halt_days'] == 10
    s['halt_days'] = 0; e.end_day('2027-01-15')
    assert s['halt_days'] == 0                                       # 不会因同一段回撤反复停手
    s['cash'] = 42000; e.end_day('2027-01-16'); assert s['halt_days'] == 10


def test_monthly_funding_does_not_change_nav():
    b, s, e, _, _ = engine(); s['cash'] = 45900; n = e.nav()
    s['day'] = None; s['watch'] = {}
    e.start_day('2027-01-04')
    assert abs(e.nav() - n) < 1e-9 and s['invested'] > 51000


def test_crash_after_order_is_recovered():
    b, s, e, _, _ = engine()
    s['orders']['H24-x'] = {'code': C, 'side': 'BUY', 'qty': 10, 'why': {'kind': '回调', 'stop': 97, 'ind': 'X'}, 'oid': None}
    b.place(C, TrdSide.BUY, 10, 100, 'H24-x')
    e.resolve_orders()
    assert s['positions'][C]['qty'] == 10 and not s['orders'] and e.reconcile() == []


def test_mismatch_blocks_new():
    b, s, e, _, mails = engine(); buy(b, e); b.pos[C] = 1
    assert e.reconcile() and e.block and mails[-1].startswith('假设24 对账')


def test_guard():
    b = h.Broker24.__new__(h.Broker24); b.allowed = frozenset({C, 'US.TQQQ'})
    b._guard(C)
    for bad in ('US.TQQQ', 'HK.00700', 'US.BBB'):
        with pytest.raises(RuntimeError):
            b._guard(bad)


def test_v2_patterns():
    down = frame([100 * 0.99 ** i for i in range(70)])
    st = h.sector_state(down)
    assert st['below50'] and not st['above_e9'] and 'first' in st
    up = frame([100 * 1.01 ** i for i in range(70)])
    assert not h.sector_state(up)['below50']
    assert h.is_rebound_short(down, True) and not h.is_rebound_short(down, False)
    assert not h.is_rebound_short(up, True)                          # 个股在 50 日 EMA 上方不做空
    ok, dev = h.spike_qualified(frame([100 * 1.02 ** i for i in range(60)]), pd.DataFrame({'close': [50.0] * 20}))
    assert ok and dev > 0
    assert not h.spike_qualified(frame([100] * 60), pd.DataFrame({'close': [100.0] * 20}))[0]
    assert h.intraday_vwap(pd.DataFrame({'high': [10], 'low': [8], 'close': [9], 'volume': [100]})) == 9.0
    assert h.intraday_vwap(pd.DataFrame({'high': [10], 'low': [8], 'close': [9], 'volume': [0]})) is None


def test_qqq_support_and_second_short():
    s, d = h.qqq_support(frame([100] * 40))
    assert s is not None and d <= 0.02
    assert h.qqq_support(frame([100 + i for i in range(40)]))[0] is None
    closes = [80] * 30 + [100] + [90] * 5 + [70] * 20 + [85] * 10 + [101.5]
    ok, peak = h.second_short_setup(frame(closes))
    assert ok and peak == pytest.approx(102.0)


def test_false_breakdown_buy():
    b, s, e, clock, _ = engine()
    e.cands, e.max_new = {}, 0                                    # 市场环境不合格时，假跌破抄底仍可开 1 笔
    e.fb = {C: {'prev_low': 100.0, 'adr': 0.06, 'e9': 105, 'e21': 107, 'cap': 5e9, 'ind': 'X', 'support': 98}}
    b.px = b.low = 99.5; e.tick(CLOSE)
    assert not s['positions']
    clock['t'] = datetime(2026, 12, 28, 9, 44, tzinfo=h.ET)
    b.px = 100.2; b.low = 99.2; e.tick(CLOSE)
    p = s['positions'][C]
    assert p['kind'] == '假跌破抄底' and p['stop'] == 99.19
    assert p['qty'] * (100.2 - 99.19) <= 51000 * 0.0025 + 1e-6


def test_false_breakdown_no_reclaim_no_buy():
    b, s, e, clock, _ = engine()
    e.cands, e.max_new = {}, 0
    e.fb = {C: {'prev_low': 100.0, 'adr': 0.06, 'e9': 105, 'e21': 107, 'cap': 5e9, 'ind': 'X', 'support': 98}}
    b.px = b.low = 99.5; e.tick(CLOSE)
    clock['t'] = datetime(2026, 12, 28, 9, 48, tzinfo=h.ET)
    b.px = 100.2; b.low = 99.2; e.tick(CLOSE)
    assert not s['positions']                                    # 超过 5 分钟才收回，不买


def test_false_breakdown_exits_near_ema():
    b, s, e, clock, _ = engine()
    e.cands, e.max_new = {}, 0
    e.fb = {C: {'prev_low': 100.0, 'adr': 0.06, 'e9': 105, 'e21': 107, 'cap': 5e9, 'ind': 'X', 'support': 98}}
    b.px = b.low = 99.5; e.tick(CLOSE)
    clock['t'] = datetime(2026, 12, 28, 9, 44, tzinfo=h.ET)
    b.px = 100.2; b.low = 99.2; e.tick(CLOSE)
    p = s['positions'][C]
    p.update(e9=101.0, e21=104.0)
    b.px = 100.85; e.tick(CLOSE)                                 # 距 EMA9 在 0.3 × ADR 内
    assert not s['positions'] and s['trades'][0]['reason'] == '到达均线止盈'


def test_rebound_short_entry_and_cover():
    b, s, e, clock, _ = engine()
    e.cands = {}
    e.env = {'QQQ': 'bear'}
    e.shorts = {C: {'adr': 0.06, 'e9': 101, 'e21': 103, 'ind': 'X', 'sector': 'US.QQQ', 'first': True,
                    'prev_high': 105, 'prev_close': 100, 'r20': -0.2}}
    b.high = 100.5; b.px = 99.5; e.tick(CLOSE)                   # 反弹到下行均线附近、在触发价上方
    b.px = 98.4; b.low = 98.4; e.tick(CLOSE)
    p = s['positions'][C]
    assert p['side'] == 'short' and p['kind'] == '反弹做空' and p['stop'] == 100.51
    assert abs(e.equity() - (51000 - 1)) < 1e-6                  # 开空手续费 1，市值按市价抵消
    b.px = 101.0; e.tick(CLOSE)                                  # 涨过当天最高 + 0.01 → 止损
    t = s['trades'][0]
    assert not s['positions'] and t['side'] == 'short' and t['reason'] == '止损' and t['pnl'] < 0


def test_spike_short_entry():
    b, s, e, clock, _ = engine()
    e.cands = {}
    e.env = {'QQQ': 'range'}
    e.spikes = {C: {'prev_close': 100.0, 'adr': 0.06, 'ind': C}}
    b.open_price, b.high = 101.0, 100.4
    b.px = 98.0; b.low = 98.0; e.tick(CLOSE)                    # 跳空高开后跌破 VWAP
    b.px = 99.0; e.tick(CLOSE)                                  # 反弹（未破日高）到触发价上方
    b.px = 98.4; e.tick(CLOSE)
    p = s['positions'][C]
    assert p['side'] == 'short' and p['kind'] == '暴涨后做空' and p['stop'] == 100.41
    assert p['above9'] is False


def test_rs_hold_raises_stop_instead_of_selling():
    b, s, e, clock, _ = engine(); buy(b, e)
    p = s['positions'][C]
    p.update(e9=101.0, e21=99.0, above9=True, rs=True, rev_low=99.5, adr=0.06)
    clock['t'] = datetime(2026, 12, 28, 15, 51, tzinfo=h.ET)
    b.px = 100.5; e.tick(CLOSE)
    assert C in s['positions'] and p['stop'] == 99.49
    p['rs'] = False; b.px = 100.4; e.tick(CLOSE)
    assert not s['positions'] and s['trades'][0]['reason'] == '收盘跌破 EMA9'


def test_margin_exposure_cap():
    b, s, e, clock, _ = engine()
    e.margin, e.cap = True, 51000.0
    s['cash'] = 51000.0 - 100000.0                               # 已用约 196% 敞口，净值仍是 51000
    s['positions'] = {'US.BIG': {'code': 'US.BIG', 'qty': 2000, 'init_qty': 2000, 'entry': 50.0, 'stop': 49.99, 'init_stop': 49.99,
                                 'side': 'long', 'last': 50.0, 'pnl': 0, 'ind': 'Y', 'date': DAY, 'kind': '回调', 'above9': False,
                                 'r3': False, 'ext': False, 'vol': False, 'fast': False, 'sector_exit': False, 'e9': 50, 'e21': 50,
                                 'v20': 0, 'vmax': 0, 'adr': 0.05, 'days': 0}}
    e.px['US.BIG'] = 50.0
    q = e._size(C, 0.0025, 100.6, 97.99, 5e9)
    assert q and q * 100.6 <= 0.25 * 51000 + 1e-6                # 250% 上限只剩 25% 敞口
    e.margin = False
    assert e._size(C, 0.0025, 100.6, 97.99, 5e9) == 0            # 不用杠杆时上限 100%，已超 → 不开


def test_short_via_inverse_etf(monkeypatch):
    monkeypatch.setitem(h.INVERSE_ETF, C, 'US.SNDQ')
    b, s, e, clock, _ = engine()
    e.cands = {}
    e.env = {'QQQ': 'bear'}
    e.shorts = {C: {'adr': 0.06, 'e9': 101, 'e21': 103, 'ind': 'X', 'sector': 'US.QQQ', 'first': True,
                    'prev_high': 105, 'prev_close': 100, 'r20': -0.2}}
    b.high = 100.5; b.px = 99.5; e.tick(CLOSE)
    b.px = 98.4; b.low = 98.4; e.tick(CLOSE)
    assert C not in s['positions']
    p = s['positions']['US.SNDQ']
    assert p['via'] == 'inverse_etf' and p['underlying'] == C and p['side'] == 'long' and p['kind'] == '反弹做空'
    assert p['stop'] == round(98.4 * (1 - (100.51 - 98.4) / 98.4), 2)
    assert s['attempts'][C] == 1 and s['new_short_today']['n'] == 1 and e._long_count() == 0
    clock['t'] = datetime(2026, 12, 28, 15, 51, tzinfo=h.ET)
    p['und_above9'] = True
    e.tick(CLOSE)
    assert not s['positions'] and s['trades'][0]['reason'] == '标的收盘站上 EMA9'
