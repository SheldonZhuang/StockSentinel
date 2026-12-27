// 假设 26 回测。口径与通过标准见 docs/h26-bottleneck-rotation.md（标准先写后跑）；先运行 h26-fetch.mjs
import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url'; import initSqlJs from 'sql.js';
const L=path.dirname(fileURLToPath(import.meta.url)), D=path.join(L,'out'), B=path.join(L,'../..');
const J=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const {stages,data}=J(path.join(D,'h26-evidence.json')), raw=J(path.join(D,'h26-prices.json'));
const tier=new Map(J(path.join(B,'backtest/daily-replay-raw.json')).timeline.map(t=>[t.date,t.final]));
const S=await initSqlJs(); const db=new S.Database(fs.readFileSync(path.join(B,'data/stock-sentinel.db')));
for(const [d,f] of db.exec("SELECT date,final_signal FROM signal_snapshots WHERE date>'2026-07-31' ORDER BY id")[0].values) tier.set(d,f);
const px=Object.fromEntries(Object.entries(raw).map(([k,v])=>[k,new Map(v)]));
const START='2010-01-01', dates=raw.SPY.map(x=>x[0]).filter(d=>d>=START); let lt='neutral';
const tiers=dates.map(d=>lt=tier.get(d)||lt);
const KEYS=Object.keys(stages), minus=(d,n)=>new Date(Date.parse(d)-n*864e5).toISOString().slice(0,10);
const reviews=new Set(); for(let y=2010;y<=2026;y++)for(const m of ['03','06','09','12']){const d=dates.find(x=>x>=`${y}-${m}-01`);if(d)reviews.add(d)} reviews.add(dates[0]);
const ev={}; for(const d of reviews){const lo=minus(d,120);ev[d]=KEYS.map((k,i)=>{const t=stages[k].map(x=>[x,data[x].hits.filter(h=>h[0]>=lo&&h[0]<=d).length]).filter(x=>x[1]>0);
  return{k,i,hits:t.reduce((a,x)=>a+x[1],0),n:t.length,list:t.map(x=>x[0]).filter(x=>px[x].has(d))}}).filter(s=>s.hits).sort((a,b)=>b.hits-a.hits||b.n-a.n||a.i-b.i)}
function sim(pick,log){
  let cash=1,pos={},cand=[],miss={},stopped=new Set(),orders=null; const nav=[]; const last={}; let trades=0,stops=0;
  const C=.001, val=()=>cash+Object.entries(pos).reduce((a,[t,p])=>a+p.q*last[t],0);
  dates.forEach((d,i)=>{
    for(const t in px) if(px[t].has(d)) last[t]=px[t].get(d);
    if(orders){const V=val(); const o=orders; orders=null;
      for(const t of Object.keys(pos)) if(o.sell==='all'||o.sell.includes(t)){cash+=pos[t].q*last[t]*(1-C);delete pos[t];trades++}
      if(o.target){for(const t of Object.keys(pos)){const over=pos[t].q*last[t]-(o.target[t]||0)*V;if(over>0&&t in o.target){pos[t].q-=over/last[t];cash+=over*(1-C);trades++}}
        for(const t in o.target){const need=Math.min(o.target[t]*V-(pos[t]?.q||0)*last[t],cash);if(need>V*.005){const q=need*(1-C)/last[t],p=pos[t]||{q:0,e:0};p.e=(p.e*p.q+last[t]*q)/(p.q+q);p.q+=q;pos[t]=p;cash-=need;trades++}}}}
    nav.push(val());
    const def=tiers[i]==='defense', was=i>0&&tiers[i-1]==='defense'; let o={sell:[],target:null};
    if(reviews.has(d)){const s=pick(ev[d]);const old=cand;cand=s?s.list:[];stopped=new Set();if(log)log.push([d,tiers[i],s?.k,cand.join('/')]);
      for(const t of new Set([...Object.keys(pos),...old]))miss[t]=cand.includes(t)?0:(miss[t]||0)+1;
      o.sell=Object.keys(pos).filter(t=>miss[t]>=2);
      o.target={}}
    if(was&&!def)o.target={};
    for(const t in pos)if(last[t]<=pos[t].e*.75&&!o.sell.includes(t)){o.sell.push(t);stopped.add(t);stops++}
    if(o.target){const c=cand.filter(t=>!stopped.has(t));const keep=Object.keys(pos).filter(t=>!o.sell.includes(t)&&!c.includes(t));const n=c.length+keep.length;for(const t of [...c,...keep])o.target[t]=Math.min(.2,1/n)}
    if(def){o={sell:'all',target:null};}
    if(o.sell==='all'?Object.keys(pos).length:(o.sell.length||o.target))orders=o;
  }); return{nav,trades,stops}}
const st=(nav,a=0)=>{const n=nav.slice(a),y=(Date.parse(dates.at(-1))-Date.parse(dates[a]))/864e5/365.25;let pk=0,dd=0;for(const v of n){pk=Math.max(pk,v);dd=Math.min(dd,v/pk-1)}return{cagr:((n.at(-1)/n[0])**(1/y)-1)*100,mdd:dd*100}};
const f=x=>`年化 ${x.cagr.toFixed(1)}% 回撤 ${x.mdd.toFixed(1)}%`;
const log=[],h=sim(e=>e[0],log); const bh=t=>dates.map(d=>px[t].get(d));
const idx=d=>dates.findIndex(x=>x>=d);
console.log(dates[0],dates.at(-1),'交易',h.trades,'止损',h.stops);
for(const a of ['2010-01-01','2016-01-01','2020-01-01','2023-01-01'])console.log(a,'H26',f(st(h.nav,idx(a))),'| SPY',f(st(bh('SPY'),idx(a))),'| QQQ',f(st(bh('QQQ'),idx(a))));
let seed=7;const rnd=()=>(seed=(seed*1103515245+12345)%2147483648)/2147483648;
const R=[];for(let k=0;k<1000;k++)R.push(st(sim(e=>e.length?e[Math.floor(rnd()*e.length)]:null).nav).cagr);R.sort((a,b)=>a-b);
const me=st(h.nav).cagr,better=R.filter(x=>x>=me).length/10;
console.log('随机选环节 1000 次：中位',R[500].toFixed(1),'P80',R[800].toFixed(1),'P5-P95',R[50].toFixed(1),R[950].toFixed(1),'；H26 排在前',better.toFixed(1)+'%');
const s=st(h.nav),b=st(bh('SPY'));console.log('标准1',s.cagr>b.cagr,'标准2',s.mdd>=-50,'标准3',better<=20);
console.log('复核记录');for(const l of log)console.log(l.join(' '));
