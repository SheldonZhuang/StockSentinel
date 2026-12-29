"""把全部模拟策略的状态写一份到 out/paper_status.json（给 Grok Bot 等本地只读查看），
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
# 基准：各策略同日（2026-10-23 收盘，10-25/26 入金前的最后交易日）买入持有的涨跌，用于判断策略跑赢还是跑输
BENCH = [('SPY', 'US.SPY'), ('QQQ', 'US.QQQ'), ('TQQQ', 'US.TQQQ')]
BENCH_START = '2026-10-23'
BENCH_BASE_FILE = os.path.join(HERE, 'out', 'paper_bench_baseline.json')


def tail(name, n):
    p = os.path.join(HERE, 'out', name)
    if not os.path.exists(p):
        return []
    with open(p, encoding='utf-8') as f:
        return [json.loads(x) for x in f.readlines()[-n * 4:] if x.strip()]


def _bench_base(b):
    """基准起点收盘价：首次取历史 K 线后缓存，之后只读缓存"""
    try:
        with open(BENCH_BASE_FILE, encoding='utf-8') as f:
            d = json.load(f)
        if all(k in d for k, _ in BENCH):
            return d
    except (OSError, ValueError):
        pass
    out = {}
    for k, code in BENCH:
        r, df, _ = b.q.request_history_kline(code, start='2026-10-15', end='2026-10-24', ktype=mp.KLType.K_DAY, autype=mp.AuType.QFQ, max_count=10)
        if r != mp.RET_OK or df is None or len(df) == 0:
            raise RuntimeError(f'{code} 基准历史取不到：{df}')
        df = df[df['time_key'].str[:10] <= BENCH_START]
        if len(df) == 0:
            raise RuntimeError(f'{code} 无 {BENCH_START} 及之前的日线')
        out[k] = float(df.iloc[-1]['close'])
    tmp = BENCH_BASE_FILE + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(out, f)
    os.replace(tmp, BENCH_BASE_FILE)
    return out


def benchmarks(b):
    """同期买入持有涨跌（%）。任何失败返回 None，不影响交易与推送"""
    try:
        base = _bench_base(b)
        snap = b.snapshot([code for _, code in BENCH])
        res = []
        for k, code in BENCH:
            last = float(snap[code]['last_price'])
            res.append({'code': k, 'base_date': BENCH_START, 'base': round(base[k], 2), 'last': round(last, 2),
                        'return_pct': round((last / base[k] - 1) * 100, 2)})
        return res
    except Exception as ex:
        print(f'[paper_publish] benchmarks failed: {ex}')
        return None


def extra(b):
    """假设 25、26：(rows, positions, trades)。读不到就不显示，不影响其他策略"""
    rows, pos, trades = [], {}, []
    for k, name in (('25', '假设25 S5信号定投TQQQ'), ('26', '假设26 AI瓶颈轮动')):
        try:
            with open(os.path.join(HERE, 'out', f'h{k}_state.json'), encoding='utf-8') as f:
                s = json.load(f)
            hold = {'US.TQQQ': s['shares']} if k == '25' else {c: p['qty'] for c, p in s['positions'].items()}
            hold = {c: q for c, q in hold.items() if q}
            snap = b.snapshot(list(hold)) if hold else {}
            rows.append((name, s['invested'], s['cash'] + sum(q * float(snap[c]['last_price']) for c, q in hold.items())))
            pos[f'假设{k}'] = {'cash': round(s['cash'], 2), 'holdings': hold, **(
                {'tier': s['prev_tier']} if k == '25' else {'stage': s['stage'], 'candidates': s['cands'], 'last_review': s['last_review']})}
            trades += [{'at': r['at'], 'strategy': f'假设{k}', 'code': r['code'], 'side': r['side'], 'qty': r['filled'], 'price': r['avg']}
                       for r in tail(f'h{k}_orders.jsonl', 60) if r.get('order_id') and r.get('filled')]
        except FileNotFoundError:
            pass
        except Exception as ex:
            print(f'[paper_publish] h{k} failed: {ex}')
    return rows, pos, trades


def build(b, h24, e):
    s = mp.load_state()
    _, rows = mp.summary_lines(b, s)
    eq = e.equity()
    rows = rows + [('假设24 强势股波段', h24['invested'], eq)]
    x_rows, x_pos, x_trades = extra(b)
    rows += x_rows
    rows.sort(key=lambda r: r[1] and -(r[2] / r[1]))
    o = lambda x: x and {k: x[k] for k in ('code', 'strike', 'expiry', 'qty')}
    trades = [{'at': r['at'], 'strategy': (r.get('remark') or '')[:40], 'code': r['code'], 'side': r['side'], 'qty': r['filled'], 'price': r['avg']}
              for r in tail('moomoo_paper_orders.jsonl', 60) if r.get('order_id') and r.get('filled')]
    trades += [{'at': r['at'], 'strategy': '假设24', 'code': r['code'], 'side': r['side'], 'qty': r['filled'], 'price': r['avg'],
                'reason': r['why'].get('reason') or r['why'].get('kind')} for r in tail('h24_orders.jsonl', 60) if r.get('filled')]
    trades += x_trades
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
            '假设24': {'cash': round(h24['cash'], 2), 'holdings': [{k: p[k] for k in ('code', 'qty', 'entry', 'stop', 'last', 'date', 'kind', 'side')} for p in h24['positions'].values()]},
            **x_pos,
        },
        'h24': {'environment': e.env, 'halted': bool(h24['halt_today']), 'halt_days_left': h24['halt_days'],
                'watchlist': [{'code': c, 'name': w['name'], 'added': w['added']} for c, w in h24['watch'].items()],
                'closed_trades': h24['trades'][-50:], 'signals': tail('h24_signals.jsonl', 15)[-60:]},
        'trades': trades[:100],
        'benchmarks': benchmarks(b) if b is not None else None,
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
