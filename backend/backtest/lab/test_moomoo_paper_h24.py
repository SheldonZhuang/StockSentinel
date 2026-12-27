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
    for n in ('STATE_F', 'ORDERS_F', 'SIGNALS_F', 'H26_STATE_F'):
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

    def snapshot(self, codes):
        return {c: {'update_time': DAY + ' 10:00:00', 'last_price': self.px, 'ask_price': self.px, 'bid_price': self.px, 'low_price': self.low,
                    'high_price': self.high, 'volume': self.vol, 'suspension': False} for c in codes}

    def bars(self, c, m):
        return pd.DataFrame({'time_key': [f'{DAY} 09:35:00', f'{DAY} 09:40:00', f'{DAY} 09:45:00'], 'high': [100.2, self.bar_high, 101], 'low': [98, 98.5, self.bar_low]})

    def daily(self, c, before=None):
        return self.day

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
    e.cands = {C: {'pull': True, 'brk': False, 'adr': 0.06, 'prev_high': 101, 'cap': 5e9, 'ind': 'X', **kw}}
    return b, s, e, clock, mails


def buy(b, e):
    b.px = 100.0; e.tick(CLOSE)
    b.px = 100.6; e.tick(CLOSE)


def test_rules():
    assert h.allowance('bull', 'bull', 'strong') == (2, 0.005)
    assert h.allowance('bull', 'bull', 'normal') == (1, 0.0025)
    assert h.allowance('bull', 'range', 'strong') == (1, 0.0025)
    assert h.allowance('range', 'bear', 'strong') == (0, 0.0) == h.allowance('bull', 'bull', 'weak')
    assert h.breadth_state([455]) == 'normal'
    assert h.breadth_state([400] * 20 + [250]) == 'weak' and h.breadth_state([400] * 20 + [400]) == 'strong'


def test_stop_and_size():
    assert h.pick_stop(100, 98, 99, 0.06) == (97.99, None)
    assert h.pick_stop(100, 95, 98.5, 0.06) == (98.49, None)        # 当天最低太远，改用触发 K 线
    assert h.pick_stop(100, 95, 96, 0.06)[0] is None
    assert h.pick_stop(100, 98, 98, 0.02)[0] is None                # 超过半个 ADR
    assert h.pick_stop(100, 99.9, 99.9, 0.06) == (None, '止损距离不足 0.5%')
    assert h.size(51000, 51000, 0.0025, 100, 97.5, 5e9, 0) == 51
    assert h.size(51000, 51000, 0.0025, 100, 97.5, 1e9, 0) == 25    # 小盘减半
    assert h.size(51000, 51000, 0.005, 100, 99.4, 5e9, 0) == 102    # 单只 20%
    assert h.size(51000, 51000, 0.005, 100, 97.5, 5e9, 1020) == 0   # 总风险 2%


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
