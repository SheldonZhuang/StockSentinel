import os, sys, pytest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import moomoo_paper_h25 as h25


class B:
    def snapshot(self, c): return {x: {'ask_price': 50.0, 'last_price': 50.0} for x in c}


@pytest.fixture(autouse=True)
def tmp(monkeypatch, tmp_path): monkeypatch.setattr(h25, 'STATE_F', str(tmp_path / 's.json'))


def go(s, tier, me=False, w=1.0, ratio=1.0, day='2026-12-28'):
    ch = lambda b, c, side, q, o, r: {'filled': int(q * ratio), 'avg': 50.0, 'fee': 1.0}
    return h25.run_day(B(), s, day, tier, me, w, '', True, chase=ch, notify=lambda *a: None)


def test_defense_holds_cash_then_buys_back_on_reduce():
    s = h25.new_state('2026-12-28'); go(s, 'defense'); assert s['shares'] == 0
    go(s, 'reduce'); assert s['shares'] > 1000 and s['cash'] >= 0
    n = s['shares']; go(s, 'reduce'); assert s['shares'] == n


def test_cape_weight_on_buyback():
    s = h25.new_state('d'); go(s, 'defense'); go(s, 'neutral', w=.55)
    assert s['shares'] * 50 / 51000 == pytest.approx(.55, abs=.01)


def test_sell_all_on_defense():
    s = h25.new_state('d'); s.update(shares=100, prev_tier='neutral'); go(s, 'defense'); assert s['shares'] == 0


def test_month_end_neutral_deploys_reduce_only_saves():
    s = h25.new_state('2026-11-30'); s['prev_tier'] = 'reduce'
    go(s, 'reduce', me=True); assert s['shares'] == 0 and s['invested'] > 51000
    inv = s['invested']; go(s, 'neutral', me=True); assert s['shares'] > 0 and s['invested'] == inv  # 同月不重复入金


def test_creation_month_not_funded_again():
    s = h25.new_state('2026-12-27')
    go(s, 'reduce', me=True, day='2026-12-31'); assert s['invested'] == 51000  # 创建当月月末不再入金（对齐 H24/H26）
    go(s, 'reduce', me=True, day='2027-01-29'); assert s['invested'] == pytest.approx(51000 + 3000 / 7.8)


@pytest.mark.parametrize('prev,tier,me', [('defense', 'reduce', False), ('neutral', 'neutral', True)])
def test_partial_fill_retried_next_day(prev, tier, me):
    s = h25.new_state('d'); s['prev_tier'] = prev; go(s, tier, me=me, ratio=.5); n = s['shares']
    assert s['last_run'] is None
    go(s, tier, day='2026-12-29'); assert s['shares'] > n and s['cash'] >= 0 and not s.get('retry')


def test_partial_sell_retried():
    s = h25.new_state('d'); s.update(shares=100, prev_tier='neutral'); go(s, 'defense', ratio=.5); assert s['shares'] == 50
    go(s, 'defense'); assert s['shares'] == 0


def test_inflight_recovered(monkeypatch):
    s = h25.new_state('d'); s.update(shares=100, prev_tier='neutral', inflight={'qty': -100, 'code': 'US.TQQQ', 'd': 'd', 'tag': 't'})
    monkeypatch.setattr(h25, 'recover', lambda b, o: (60, 50.0, 1.0))
    go(s, 'neutral'); assert s['shares'] == 40 and s['inflight'] is None and s['cash'] == 51000 + 3000 - 1


def test_stale_signal_rejected():
    with pytest.raises(RuntimeError): h25.check_signal({'finalSignal': 'neutral', 'dataDate': '2026-12-20'}, '2026-12-28')
    assert h25.check_signal({'finalSignal': 'defense', 'dataDate': '2026-12-27'}, '2026-12-28') == 'defense'


def test_cape_falls_back_to_old_value(monkeypatch, tmp_path):
    monkeypatch.setattr(h25, 'CAPE_F', str(tmp_path / 'c.json'))
    c = h25.old_cape('2026-12-28'); assert c['month'] == '2026-10' and c['layerActive']
    assert h25.old_cape('2027-06-01') is None
