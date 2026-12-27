import json, os, sys, pytest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import moomoo_paper_h24 as h24
import moomoo_paper_h26 as h

EV = {'date': '2026-12-27', 'stages': [{'key': 'chip', 'rank': 2, 'hits': 1, 'tickers': [{'ticker': 'NVDA', 'hits': 1}]},
      {'key': 'optical', 'rank': 1, 'hits': 7, 'tickers': [{'ticker': 'COHR', 'hits': 1}, {'ticker': 'MRVL', 'hits': 4}, {'ticker': 'LITE', 'hits': 0}, {'ticker': 'SIVEF', 'hits': 2}]}]}


class B:
    def __init__(self): self.pos, self.px, self.prev = {}, {}, {}
    def positions(self): return dict(self.pos)
    def snapshot(self, cs): return {c: {'last_price': self.px.get(c, 100.0), 'ask_price': self.px.get(c, 100.0), 'prev_close_price': self.prev.get(c, self.px.get(c, 100.0))} for c in cs}


@pytest.fixture(autouse=True)
def tmp(monkeypatch, tmp_path):
    monkeypatch.setattr(h, 'STATE_F', str(tmp_path / 's.json')); monkeypatch.setattr(h, 'H24_F', str(tmp_path / 'h24.json'))
    monkeypatch.setattr(h24, 'H26_STATE_F', str(tmp_path / 's.json'))


def go(b, s, tier='neutral', day='2026-12-28', n3=False, ev=EV, ratio=1.0):
    def chase(_, c, side, q, o, tag):
        n = int(q * ratio); b._guard(c) if hasattr(b, '_guard') else None
        b.pos[c] = b.pos.get(c, 0) + (n if side == h.TrdSide.BUY else -n)
        return {'filled': n, 'avg': b.px.get(c, 100.0), 'fee': 1.0}
    h.run_day(b, s, day, tier, n3, ev, True, chase=chase, notify=lambda *a: None)


def fresh(): return B(), h.new_state('2026-12-27')


def test_defense_waits_then_buys_after_exit():
    b, s = fresh(); go(b, s, 'defense'); assert not s['positions'] and s['cands'] == ['US.COHR', 'US.MRVL']
    go(b, s, 'reduce', '2026-12-29')
    assert set(s['positions']) == {'US.COHR', 'US.MRVL'}
    for p in s['positions'].values(): assert p['qty'] * 100 / 51000 == pytest.approx(.2, abs=.005)
    q = dict(b.pos); go(b, s, 'reduce', '2026-12-30'); assert b.pos == q


@pytest.mark.parametrize('tier,n3', [('defense', False), ('neutral', True)])
def test_clear_all(tier, n3):
    b, s = fresh(); go(b, s); go(b, s, tier, '2026-12-29', n3); assert not s['positions'] and s['cash'] > 50000


def test_stop_uses_prev_close_and_no_rebuy_until_review():
    b, s = fresh(); go(b, s); b.px['US.COHR'] = b.prev['US.COHR'] = 74.0
    go(b, s, day='2026-12-29'); assert 'US.COHR' not in s['positions'] and 'US.MRVL' in s['positions']
    go(b, s, 'defense', '2026-12-30'); go(b, s, day='2026-12-31'); assert set(s['positions']) == {'US.MRVL'}


def test_sold_after_two_missed_reviews():
    b, s = fresh(); go(b, s); e = json.loads(json.dumps(EV)); e['stages'][1]['rank'] = 3; e['stages'][0]['rank'] = 1
    go(b, s, day='2027-03-01', ev={**e, 'date': '2027-03-01'}); assert set(s['positions']) == {'US.COHR', 'US.MRVL', 'US.NVDA'}
    go(b, s, day='2027-06-01', ev={**e, 'date': '2027-06-01'}); assert set(s['positions']) == {'US.NVDA'}


def test_partial_fill_retries_same_day():
    b, s = fresh(); go(b, s, ratio=.5); assert s['last_run'] is None and s['rebalance']
    go(b, s); assert s['last_run'] and s['cash'] >= 0 and s['positions']['US.COHR']['qty'] > 95


def test_inflight_recovered(monkeypatch):
    b, s = fresh(); go(b, s, 'defense'); s['inflight'] = {'d': '2026-12-28', 'code': 'US.COHR', 'qty': 50, 'tag': 't'}
    b.pos['US.COHR'] = 30; monkeypatch.setattr(h.h25, 'recover', lambda *a: (30, 100.0, 1.0))
    go(b, s, 'reduce', '2026-12-29'); assert s['inflight'] is None and s['positions']['US.COHR']['qty'] == b.pos['US.COHR'] > 95


def test_shared_stock_with_h24_both_reconcile():
    b, s = fresh(); go(b, s); b.pos['US.COHR'] += 10
    with pytest.raises(RuntimeError, match='对账'): h.reconcile(b, s)
    json.dump({'positions': {'US.COHR': {'qty': 10}}, 'orders': {}}, open(h.H24_F, 'w'))
    h.reconcile(b, s)
    e = h24.Engine(b, {'positions': {'US.COHR': {'qty': 10}}}, notify=lambda *a: None); assert e.reconcile() == []
    b.pos['US.COHR'] -= 1; assert e.reconcile()


def test_split_stale_evidence_and_guard():
    b, s = fresh(); go(b, s); b.px['US.COHR'] = b.prev['US.COHR'] = 50.0
    with pytest.raises(RuntimeError, match='拆股'): go(b, s, day='2026-12-29')
    with pytest.raises(RuntimeError, match='线索'): h.pick({**EV, 'date': '2026-12-01'}, '2026-12-28')
    x = h.Broker26.__new__(h.Broker26)
    with pytest.raises(RuntimeError): x._guard('US.TQQQ')


def test_review_schedule():
    assert h.review_due(None, '2026-12-28') and not h.review_due('2026-12-28', '2027-02-26')
    assert h.review_due('2026-12-28', '2027-03-01') and not h.review_due('2027-03-01', '2027-05-28')
