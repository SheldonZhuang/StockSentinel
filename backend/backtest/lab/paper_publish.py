"""把六个模拟策略的状态写一份到 out/paper_status.json（给 Grok Bot 等本地只读查看），
并推送到 api.stocksentinel.org 供远程 MCP 读取。只含模拟盘数据，不含账户号。
本地文件没配令牌也会写；推送没配 PAPER_PUSH_TOKEN 时跳过；失败只记日志，不影响交易。"""
import json
import os
import urllib.request
from datetime import datetime

import moomoo_paper as mp

URL = 'https://api.stocksentinel.org/paper/ingest'
HERE = os.path.dirname(os.path.abspath(__file__))
STATUS_FILE = os.path.join(HERE, 'out', 'paper_status.json')


def tail(name, n):
    p = os.path.join(HERE, 'out', name)
    if not os.path.exists(p):
        return []
    with open(p, encoding='utf-8') as f:
        return [json.loads(x) for x in f.readlines()[-n * 4:] if x.strip()]


def build(b, h24, e):
    s = mp.load_state()
    _, rows = mp.summary_lines(b, s)
    eq = e.equity()
    rows = rows + [('假设24 强势股波段', h24['invested'], eq)]
    rows.sort(key=lambda r: r[1] and -(r[2] / r[1]))
    o = lambda x: x and {k: x[k] for k in ('code', 'strike', 'expiry', 'qty')}
    trades = [{'at': r['at'], 'strategy': (r.get('remark') or '')[:40], 'code': r['code'], 'side': r['side'], 'qty': r['filled'], 'price': r['avg']}
              for r in tail('moomoo_paper_orders.jsonl', 60) if r.get('order_id') and r.get('filled')]
    trades += [{'at': r['at'], 'strategy': '假设24', 'code': r['code'], 'side': r['side'], 'qty': r['filled'], 'price': r['avg'],
                'reason': r['why'].get('reason') or r['why'].get('kind')} for r in tail('h24_orders.jsonl', 60) if r.get('filled')]
    trades.sort(key=lambda r: datetime.fromisoformat(r['at']).timestamp(), reverse=True)
    return {
        'updated_at': datetime.now(mp.ET).isoformat(timespec='seconds'), 'simulated': True, 'currency': 'USD',
        'strategies': [{'rank': i + 1, 'name': n, 'invested': round(inv, 2), 'value': round(v, 2), 'return_pct': round((v / inv - 1) * 100, 2)}
                       for i, (n, inv, v) in enumerate(rows)],
        'positions': {
            '假设19': {'option': o(s['H19']['option']), 'cash': s['H19']['cash']},
            '假设20': {'TQQQ': s['H20']['shares'], 'cash': s['H20']['cash']},
            '假设21': {'TQQQ': s['H21']['shares'], 'option': o(s['H21']['option']), 'cash': s['H21']['cash_stock'] + s['H21']['cash_opt']},
            '假设22': {'TQQQ': s['H22']['shares'], 'target_leverage': s['H22'].get('target'), 'cash': s['H22']['cash']},
            '假设23': {k: s.get('H23', {}).get(k) for k in ('code', 'qty', 'avg', 'target')},
            '假设24': {'cash': round(h24['cash'], 2), 'holdings': [{k: p[k] for k in ('code', 'qty', 'entry', 'stop', 'last', 'date', 'kind')} for p in h24['positions'].values()]},
        },
        'h24': {'environment': e.env, 'halted': bool(h24['halt_today']), 'halt_days_left': h24['halt_days'],
                'watchlist': [{'code': c, 'name': w['name'], 'added': w['added']} for c, w in h24['watch'].items()],
                'closed_trades': h24['trades'][-50:], 'signals': tail('h24_signals.jsonl', 15)[-60:]},
        'trades': trades[:100],
    }


def write_status(body):
    """原子写入本地状态文件（先写临时文件再替换，读取方不会读到半截 JSON）"""
    tmp = STATUS_FILE + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(body, f, ensure_ascii=False, indent=1, default=float)
    os.replace(tmp, STATUS_FILE)


def push(b, h24, e):
    body = json.dumps(build(b, h24, e), ensure_ascii=False, default=float).encode()
    write_status(json.loads(body))
    token = mp._env('PAPER_PUSH_TOKEN')
    if not token:
        return
    req = urllib.request.Request(URL, data=body, method='POST', headers={
        'Authorization': f'Bearer {token}', 'Content-Type': 'application/json', 'User-Agent': 'stock-sentinel-paper/1.0'})
    with urllib.request.urlopen(req, timeout=5) as r:
        r.read()
