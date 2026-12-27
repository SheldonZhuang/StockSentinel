import json
import paper_publish as pp


def test_push_writes_status_file_even_without_token(tmp_path, monkeypatch):
    f = tmp_path / 'paper_status.json'
    monkeypatch.setattr(pp, 'STATUS_FILE', str(f))
    monkeypatch.setattr(pp, 'build', lambda b, h, e: {'simulated': True, 'strategies': [{'rank': 1, 'name': 'x', 'return_pct': 1.5}], 't': 3.0})
    monkeypatch.setattr(pp.mp, '_env', lambda k: '')
    monkeypatch.setattr(pp.urllib.request, 'urlopen', lambda *a, **k: (_ for _ in ()).throw(AssertionError('no push without token')))
    pp.push(None, None, None)
    d = json.loads(f.read_text(encoding='utf-8'))
    assert d['simulated'] is True and d['strategies'][0]['return_pct'] == 1.5
    assert not list(tmp_path.glob('*.tmp'))


def test_write_status_is_atomic_replace(tmp_path, monkeypatch):
    f = tmp_path / 'paper_status.json'
    monkeypatch.setattr(pp, 'STATUS_FILE', str(f))
    pp.write_status({'v': 1})
    pp.write_status({'v': 2})
    assert json.loads(f.read_text(encoding='utf-8')) == {'v': 2}
