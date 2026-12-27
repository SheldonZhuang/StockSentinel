"""假设 26：AI 瓶颈轮动（规则与回测见 docs/h26-bottleneck-rotation.md；回测未达标，用户 2026-12-27 决定先开模拟盘再改）。
只用 moomoo 模拟盘，不调用任何大模型。用法（backend/ 下）：python -I backtest/lab/moomoo_paper_h26.py plan|status|run --submit
- 每季（3/6/9/12 月第一个交易日；首次运行也算一次）复核：SEC 供应紧张措辞命中最多的环节里，命中 >=1 的公司为候选，等权、单只最多 20%
- 防守档或云厂商 capex 指引下修（N3）：全清；解除后按最近一次复核的候选买回
- 连续两次复核不在候选：卖；前一日收盘比买入均价低 25%：卖，下次复核前不买回
"""
import argparse, json, math, os, socket, sys, uuid
from datetime import datetime
LAB = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, LAB)
import moomoo_paper as mp
import moomoo_paper_h25 as h25
from moomoo import TrdSide

OUT = os.path.join(LAB, 'out')
STATE_F, ORDERS_F, H24_F = (os.path.join(OUT, f) for f in ('h26_state.json', 'h26_orders.jsonl', 'h24_state.json'))
CHAIN_URL = 'https://api.stocksentinel.org/api/ai-chain'
UNTRADABLE = {'SIVEF', '005930.KS'}   # moomoo 不提供 OTC 与韩股
MAX_ONE, STOP, BAND = 0.20, 0.75, 0.005


class Broker26(mp.Broker):
    allowed = frozenset()

    def _guard(self, code):
        if code not in self.allowed or code.startswith(mp.UNDERLYING):
            raise RuntimeError(f'拒绝下单：{code} 不在假设 26 的候选或持仓里')


def new_state(today):
    return {'created': today, 'invested': mp.INIT_USD, 'cash': mp.INIT_USD, 'positions': {}, 'last_month_funded': today[:7],
            'contributions': [{'d': today, 'usd': mp.INIT_USD}], 'last_review': None, 'stage': None, 'cands': [], 'reviews': [],
            'miss': {}, 'stopped': [], 'rebalance': False, 'blocked': None, 'inflight': None, 'last_run': None, 'last_px': {}, 'fees': 0.0}


def load():
    if not os.path.exists(STATE_F):
        return None
    with open(STATE_F, encoding='utf-8') as f:
        return json.load(f)


def save(s):
    with open(STATE_F + '.tmp', 'w', encoding='utf-8') as f:
        json.dump(s, f, ensure_ascii=False, indent=1)
    mp.replace_file(STATE_F + '.tmp', STATE_F)


def review_due(last, today):
    y, m = int(today[:4]), int(today[5:7])
    q = m // 3 * 3
    anchor = f'{y}-{q:02d}-01' if q else f'{y - 1}-12-01'
    return last is None or last < anchor


def pick(ev, today):
    """证据 → (环节, 可交易的候选代码)"""
    if not ev or (datetime.fromisoformat(today) - datetime.fromisoformat(ev['date'])).days > 7:
        raise RuntimeError(f"瓶颈线索缺失或超过 7 天：{(ev or {}).get('date')}")
    top = min(ev['stages'], key=lambda x: x['rank'])
    if not top['hits']:
        return None, []
    return top['key'], [f"US.{t['ticker']}" for t in top['tickers'] if t['hits'] > 0 and t['ticker'] not in UNTRADABLE]


def apply_review(s, stage, cands, today):
    for c in set(s['positions']) | set(s['cands']):
        s['miss'][c] = 0 if c in cands else s['miss'].get(c, 0) + 1
    s.update(stage=stage, cands=cands, stopped=[], last_review=today, rebalance=True)
    s['reviews'].append({'d': today, 'stage': stage, 'cands': cands})


def targets(s, blocked):
    """目标权重 {代码: 权重}；只含要动的。0 = 清掉"""
    pos = s['positions']
    out = {c: 0.0 for c in pos if blocked or c in s['stopped'] or s['miss'].get(c, 0) >= 2}
    if s['rebalance'] and not blocked:
        buy = [c for c in s['cands'] if c not in s['stopped']]
        keep = [c for c in pos if c not in out and c not in buy]
        for c in buy + keep:
            out[c] = min(MAX_ONE, 1 / len(buy + keep))
    return out


def h24_book():
    try:
        with open(H24_F, encoding='utf-8') as f:
            s = json.load(f)
    except FileNotFoundError:
        return {}, set()
    return {c: p['qty'] for c, p in s['positions'].items()}, {o['code'] for o in s['orders'].values()}


def reconcile(b, s):
    have, (o, busy) = b.positions(), h24_book()
    bad = [f"{c} 券商 {have.get(c, 0):g} / 账本 {p['qty']} + 假设24 {o.get(c, 0)}" for c, p in s['positions'].items()
           if c not in busy and have.get(c, 0) != p['qty'] + o.get(c, 0)]
    if bad:
        raise RuntimeError('对账不一致，今天不交易：' + '；'.join(bad))


def book(s, code, n, avg, fee, today):
    """n>0 买、n<0 卖"""
    s['cash'] -= n * avg + fee; s['fees'] += fee; s['inflight'] = None
    p = s['positions'].get(code) or {'code': code, 'qty': 0, 'entry': 0.0, 'date': today}
    if n > 0:
        p['entry'] = (p['entry'] * p['qty'] + avg * n) / (p['qty'] + n); p['date'] = today
    p['qty'] += n
    if p['qty'] > 0:
        s['positions'][code] = p
    else:
        s['positions'].pop(code, None)
    save(s)


def run_day(b, s, today, tier, n3, ev, submit, chase=mp.chase, notify=mp.notify):
    if s['inflight'] and submit:
        o = s['inflight']; n, avg, fee = h25.recover(b, o)
        book(s, o['code'], n if o['qty'] > 0 else -n, avg, fee, o['d'])
        mp.log(f"H26 找回中断的订单 {o['code']}：成交 {n} 股")
    reconcile(b, s)
    if today[:7] != s['last_month_funded']:
        s['cash'] += mp.MONTHLY_USD; s['invested'] += mp.MONTHLY_USD
        s['contributions'].append({'d': today, 'usd': mp.MONTHLY_USD}); s['last_month_funded'] = today[:7]
    if review_due(s['last_review'], today):
        apply_review(s, *pick(ev, today), today)
        mp.log(f"H26 复核：环节 {s['stage']}，候选 {', '.join(s['cands']) or '无'}")
    blocked = tier == 'defense' or n3
    if s['blocked'] and not blocked:
        s['rebalance'] = True
    codes = sorted(set(s['positions']) | set(s['cands']))
    b.allowed = frozenset(codes)
    snap = b.snapshot(codes) if codes else {}
    for c, p in s['positions'].items():
        prev, seen = float(snap[c]['prev_close_price']), s['last_px'].get(c)
        if seen and not 0.55 < prev / seen < 1.8:
            raise RuntimeError(f'{c} 价格从 {seen} 变到 {prev}，可能拆股，需人工核对')
        if p['date'] != today and prev <= p['entry'] * STOP and c not in s['stopped']:
            s['stopped'].append(c)
    if submit:
        save(s)
    px = {c: float(x['last_price']) for c, x in snap.items()}
    value = lambda: s['cash'] + sum(p['qty'] * px[c] for c, p in s['positions'].items())
    why = f"档位 {tier}" + ('，云厂商指引下修' if n3 else '') + f"；环节 {s['stage']}"
    tg, V, done, lines = targets(s, blocked), value(), True, []
    diff = {c: w * V - (s['positions'].get(c, {}).get('qty', 0) * px[c]) for c, w in tg.items()}
    for c, usd in sorted(diff.items(), key=lambda x: x[1]):  # 先卖后买
        held = s['positions'].get(c, {}).get('qty', 0)
        if tg[c] == 0:
            q = -held
        elif abs(usd) <= BAND * V:
            q = 0
        elif usd < 0:
            q = -min(held, math.floor(-usd / px[c]))
        else:
            q = math.floor(min(usd, max(s['cash'], 0) if submit else usd) / ((float(snap[c]['ask_price'] or 0) or px[c]) * 1.006))
        if not q:
            continue
        mp.log(f"H26 {'买' if q > 0 else '卖'} {c} {abs(q)} 股（目标 {tg[c]:.0%}；{why}）")
        if not submit:
            continue
        tag = f'H26-{uuid.uuid4().hex[:10]}'
        s['inflight'] = {'d': today, 'code': c, 'qty': q, 'tag': tag}; save(s)
        r = chase(b, c, TrdSide.BUY if q > 0 else TrdSide.SELL, abs(q), False, tag)
        n = int(r['filled'])
        book(s, c, n if q > 0 else -n, r['avg'], r['fee'] or 0, today)
        done = done and n == abs(q)
        lines.append(f"{'买入' if q > 0 else '卖出'} {c[3:]} {n}/{abs(q)} 股 @ ${r['avg']:.2f}")
    if not lines:
        mp.log(f"H26 今天不动（{why}；{'空仓等待' if blocked else '持有'}）；候选 {', '.join(s['cands']) or '无'}")
    if submit:
        if done:
            s.update(blocked=blocked, last_run=today, last_px=px)
            if not blocked:
                s['rebalance'] = False
        save(s)
        if lines:
            notify('假设26 调仓', [why, *lines, f"总资产 ${value():,.0f}，收益率 {value() / s['invested'] - 1:+.2%}"] + ([] if done else ['未全部成交，下一轮继续补']))


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('cmd', choices=['plan', 'status', 'run']); ap.add_argument('--submit', action='store_true')
    a = ap.parse_args(); mp.LOG_F = ORDERS_F
    alert = lambda lines: h25.alert_once(today, lines, '假设26', 'h26')
    today = mp.today_et(); s = load() or new_state(today); now = datetime.now(mp.ET)
    if a.cmd == 'run' and (s['last_run'] == today or now.weekday() > 4 or not 580 <= now.hour * 60 + now.minute <= 950):
        return
    try:
        socket.create_connection(('127.0.0.1', int(os.environ.get('MOOMOO_OPEND_PORT', '11111'))), 5).close()
    except OSError:
        if a.cmd == 'run':
            alert(['OpenD 连不上（127.0.0.1:11111），请打开并登录 OpenD。'])
        raise SystemExit('OpenD 连不上')
    b = Broker26()
    try:
        if a.cmd == 'status':
            save(s); reconcile(b, s)
            snap = b.snapshot(list(s['positions'])) if s['positions'] else {}
            v = s['cash'] + sum(p['qty'] * float(snap[c]['last_price']) for c, p in s['positions'].items())
            return mp.log(f"H26 总资产 ${v:,.2f}，{v / s['invested'] - 1:+.2%}；持仓 { {c: p['qty'] for c, p in s['positions'].items()} or '无'}；候选 {s['cands']}；对账一致")
        if a.cmd == 'run' and not b.market_open():
            return mp.log('H26 不在交易时段，不动')
        sig = h25.fetch_json(h25.SIGNAL_URL); tier = h25.check_signal(sig, today)
        ev = h25.fetch_json(CHAIN_URL).get('evidence') if review_due(s['last_review'], today) else None
        run_day(b, s, today, tier, bool(sig['indicators'].get('capexGuidanceDowngrade')), ev, a.cmd == 'run' and a.submit)
    except Exception as ex:
        mp.log(f'H26 出错：{ex!r}')
        if a.cmd == 'run':
            alert([repr(ex)[:400]])
        raise
    finally:
        b.close()


if __name__ == '__main__':
    main()
