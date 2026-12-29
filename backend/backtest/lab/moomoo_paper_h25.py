"""假设 25：S5 信号定投 TQQQ（规则 docs/s5-execution-playbook.md，含 CAPE 层）。只用 moomoo 模拟盘，不调用任何大模型。
用法（backend/ 下）：python -I backtest/lab/moomoo_paper_h25.py plan|status|run --submit
- 档位来自线上 /api/signal（每天美东 21:00 更新），次一交易日执行。
- defense：全卖；退出 defense（含 reduce）：当天按目标仓位买回；attack/neutral：每月最后一个交易日入金并买到目标仓位；
  reduce/defense：月末入金只进现金。目标仓位 100%，CAPE 30 年分位 >90 时 55%；CAPE 抓取失败沿用旧值（手册规定），
  旧值超过 120 天或完全没有才按 100%。
"""
import argparse, json, math, os, socket, subprocess, sys, urllib.request, uuid
from datetime import datetime
LAB = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, LAB)
import moomoo_paper as mp
from moomoo import RET_OK, TradeDateMarket, TrdSide

BACKEND = os.path.abspath(os.path.join(LAB, '..', '..'))
STATE_F = os.path.join(LAB, 'out', 'h25_state.json')
ORDERS_F = os.path.join(LAB, 'out', 'h25_orders.jsonl')
SIGNAL_URL = 'https://api.stocksentinel.org/api/signal'
MAX_AGE_DAYS = 2      # 每天（含周末）都会更新；超过 2 天说明线上任务坏了，不交易
CAPE_F = os.path.join(LAB, 'out', 'h25_cape.json')
CAPE_CACHE = os.path.join(BACKEND, 'backtest', 'cape-cache.json')
TIERS = ('attack', 'neutral', 'reduce', 'defense')


def decide(prev, tier, month_end, shares, cash, px, w):
    """返回 (目标股数, 原因)；None 表示今天不动。cash 已含当天入金"""
    if tier == 'defense':
        return (0, '进入全面防守，全部卖出') if shares > 0 else (None, '防守中，持有现金')
    back = prev == 'defense'
    if back or (month_end and tier in ('attack', 'neutral')):
        n = math.floor((shares * px + cash) * w / px)
        if n > shares:  # 预留追价与费用
            n = min(n, shares + math.floor(max(cash, 0) / (px * 1.006)))
        return (n, '退出防守，买回' if back else '月末定投') if n != shares else (None, '已在目标仓位')
    return None, '持有，今天不是动作日'


def new_state(today):
    return {'created': today, 'invested': mp.INIT_USD, 'cash': mp.INIT_USD, 'shares': 0, 'prev_tier': None, 'last_run': None,
            'last_month_funded': today[:7], 'inflight': None, 'contributions': [{'d': today, 'usd': mp.INIT_USD}], 'fees': 0.0}


def load():
    if not os.path.exists(STATE_F):
        return None
    with open(STATE_F, encoding='utf-8') as f:
        return json.load(f)


def save(s):
    with open(STATE_F + '.tmp', 'w', encoding='utf-8') as f:
        json.dump(s, f, ensure_ascii=False, indent=1)
    mp.replace_file(STATE_F + '.tmp', STATE_F)


def fetch_json(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'stock-sentinel-paper/1.0'})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())


def check_signal(d, today):
    age = (datetime.fromisoformat(today) - datetime.fromisoformat(d['dataDate'])).days
    if d.get('finalSignal') not in TIERS or age > MAX_AGE_DAYS:
        raise RuntimeError(f"信号不可用：{d.get('finalSignal')}，数据日 {d.get('dataDate')}")
    return d['finalSignal']


def cape_weight():
    """(目标仓位, 说明)；复用线上同一份 CAPE 代码"""
    js = "import('./utils/cape.js').then(m=>m.getCapeState()).then(c=>console.log('CAPE='+JSON.stringify(c)))"
    try:
        out = subprocess.run(['node', '-e', js], cwd=BACKEND, capture_output=True, text=True, encoding='utf-8', timeout=60).stdout
        c = json.loads(next(l for l in out.splitlines() if l.startswith('CAPE='))[5:])
    except Exception:
        c = None
    if c:
        with open(CAPE_F, 'w', encoding='utf-8') as f:
            json.dump(c, f)
    else:
        c = old_cape(mp.today_et())
    if not c:
        return 1.0, 'CAPE 取不到且没有可用旧值，按 100%'
    return (0.55 if c['layerActive'] else 1.0), f"CAPE {c['cape']}（{c['month']}），30 年分位 {c['percentile30y']}"


def old_cape(today):
    """上次抓到的值；没有就用回测缓存按同一算法算分位。超过 120 天不用"""
    try:
        with open(CAPE_F, encoding='utf-8') as f:
            c = json.load(f)
    except (OSError, ValueError):
        try:
            with open(CAPE_CACHE, encoding='utf-8') as f:
                m = json.load(f)['capeM']
            w = [x['value'] for x in m[-360:]]
            p = round(sum(v <= w[-1] for v in w) / len(w) * 1000) / 10
            c = {'cape': w[-1], 'month': m[-1]['month'], 'percentile30y': p, 'layerActive': p > 90}
        except (OSError, ValueError, KeyError, IndexError):
            return None
    age = (datetime.fromisoformat(today) - datetime.fromisoformat(c['month'] + '-01')).days
    return c if age <= 120 else None


def alert_once(today, lines, name='假设25', key='h25'):
    f = os.path.join(LAB, 'out', f'{key}_alert.txt')
    if os.path.exists(f) and open(f, encoding='utf-8').read() == today:
        return
    if mp.notify(f'{name} 今天没有执行（会自动重试）', lines):
        with open(f, 'w', encoding='utf-8') as h:
            h.write(today)


def is_month_end(b, today):
    y, m = int(today[:4]), int(today[5:7])
    end = f'{y + (m == 12)}-{m % 12 + 1:02d}-01'
    r, days = b.q.request_trading_days(market=TradeDateMarket.US, start=today, end=end)
    if r != RET_OK:
        raise RuntimeError(f'交易日历失败：{days}')
    return not [x for x in days if today < x['time'] and x['time'][:7] == today[:7]]


def book(s, n, avg, fee):
    s['shares'] += n; s['cash'] -= n * avg + fee; s['fees'] += fee; s['inflight'] = None
    save(s)


def recover(b, o):
    """按备注查这笔意图的全部订单，返回 (成交股数, 均价, 费用)；还有挂着的就撤掉并报错，下一轮再查"""
    rows = {}
    for r, d in (b.t.order_list_query(trd_env=mp.ENV, acc_id=mp.ACC_ID, refresh_cache=True),
                 b.t.history_order_list_query(code=o['code'], start=o['d'], end=mp.today_et(), trd_env=mp.ENV, acc_id=mp.ACC_ID)):
        if r != RET_OK:
            raise RuntimeError(f'订单查询失败：{d}')
        for _, x in d.iterrows():
            if x['remark'] == o['tag']:
                rows[str(x['order_id'])] = x
    live = [i for i, x in rows.items() if x['order_status'] not in mp.DONE and x['order_status'] not in mp.DEAD]
    if live:
        for i in live:
            b.cancel(i)
        raise RuntimeError(f'上次中断的订单还挂着，已撤单，下一轮再核对：{live}')
    n = sum(float(x['dealt_qty']) for x in rows.values())
    cost = sum(float(x['dealt_qty']) * float(x['dealt_avg_price']) for x in rows.values())
    fee = sum(b.fee(i) or 0 for i, x in rows.items() if float(x['dealt_qty']))
    return int(n), cost / n if n else 0.0, fee


def run_day(b, s, today, tier, month_end, w, note, submit, chase=mp.chase, notify=mp.notify):
    if s['inflight']:  # 上次下单中途中断：按备注找回成交再继续
        o = s['inflight']; n, avg, fee = recover(b, o)
        book(s, n if o['qty'] > 0 else -n, avg, fee)
        mp.log(f"H25 找回中断的订单：成交 {n} 股")
    funded = month_end and s['last_month_funded'] != today[:7]
    if funded and submit:
        s['cash'] += mp.MONTHLY_USD; s['invested'] += mp.MONTHLY_USD
        s['contributions'].append({'d': today, 'usd': mp.MONTHLY_USD}); s['last_month_funded'] = today[:7]
        save(s)
    x = b.snapshot([mp.UNDERLYING])[mp.UNDERLYING]
    px = float(x['ask_price'] or 0) or float(x['last_price'])
    cash = s['cash'] + (mp.MONTHLY_USD if funded and not submit else 0)
    # 月末买单没成交齐时 retry 让下一交易日继续补
    tgt, why = decide(s['prev_tier'], tier, month_end or s.get('retry') == 'month', s['shares'], cash, px, w)
    mp.log(f"H25 档位 {s['prev_tier']}→{tier}；月末 {month_end}；目标仓位 {w:.0%}（{note}）；{why}" + ('' if tgt is None else f"：{s['shares']}→{tgt} 股"))
    if not submit:
        return tgt
    done = True
    if tgt is not None:
        q = tgt - s['shares']
        tag = f'H25-{uuid.uuid4().hex[:10]}'
        s['inflight'] = {'d': today, 'code': mp.UNDERLYING, 'qty': q, 'tag': tag}; save(s)
        r = chase(b, mp.UNDERLYING, TrdSide.BUY if q > 0 else TrdSide.SELL, abs(q), False, tag)
        n = int(r['filled']) * (1 if q > 0 else -1)
        book(s, n, r['avg'], r['fee'] or 0)
        done = abs(n) == abs(q)
        s['retry'] = None if done or tier == 'defense' or s['prev_tier'] == 'defense' else 'month'
        save(s)
        v = s['cash'] + s['shares'] * px
        notify(f"假设25 {'买入' if q > 0 else '卖出'} TQQQ {abs(n)}/{abs(q)} 股", [why, f"档位 {tier}；目标仓位 {w:.0%}（{note}）",
               f"成交均价 ${r['avg']:.2f}；总资产 ${v:,.0f}；收益率 {v / s['invested'] - 1:+.2%}"] + ([] if done else ['未全部成交，下一轮继续补']))
    if done:  # 没成交齐就不更新，下一轮重算
        s['prev_tier'], s['last_run'] = tier, today
    save(s)
    return tgt


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('cmd', choices=['plan', 'status', 'run']); ap.add_argument('--submit', action='store_true')
    a = ap.parse_args(); mp.LOG_F = ORDERS_F
    today = mp.today_et(); s = load() or new_state(today)
    if a.cmd == 'run' and s['last_run'] == today:
        return
    now = datetime.now(mp.ET)
    if a.cmd == 'run' and (now.weekday() > 4 or not 580 <= now.hour * 60 + now.minute <= 950):
        return
    try:  # OpenD 没开时 SDK 会一直重连，先探端口
        socket.create_connection(('127.0.0.1', int(os.environ.get('MOOMOO_OPEND_PORT', '11111'))), 5).close()
    except OSError:
        if a.cmd == 'run':
            alert_once(today, ['OpenD 连不上（127.0.0.1:11111），请打开并登录 OpenD。'])
        raise SystemExit('OpenD 连不上')
    b = mp.Broker()
    try:
        if a.cmd == 'status':
            save(s)
            px = float(b.snapshot([mp.UNDERLYING])[mp.UNDERLYING]['last_price']); v = s['cash'] + s['shares'] * px
            m = mp.load_state(); need = sum(m[k]['shares'] for k in ('H20', 'H21', 'H22')) + s['shares']
            have = b.positions().get(mp.UNDERLYING, 0)
            mp.log(f"H25 {s['shares']} 股，现金 ${s['cash']:,.2f}，总资产 ${v:,.2f}，{v / s['invested'] - 1:+.2%}；TQQQ 对账 券商 {have:g} / 账本合计 {need:g}")
            return
        if a.cmd == 'run' and not b.market_open():
            return mp.log('H25 不在交易时段，不动')
        tier = check_signal(fetch_json(SIGNAL_URL), today); w, note = cape_weight()
        run_day(b, s, today, tier, is_month_end(b, today), w, note, a.cmd == 'run' and a.submit)
    except Exception as ex:
        mp.log(f'H25 出错：{ex!r}')
        if a.cmd == 'run':
            alert_once(today, [repr(ex)[:400]])
        raise
    finally:
        b.close()


if __name__ == '__main__':
    main()
