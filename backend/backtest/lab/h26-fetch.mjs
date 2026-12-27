// 假设 26 回测取数：SEC 全文检索命中 + Tiingo 复权价，写到 out/（不进 git）。约 2 分钟
import 'dotenv/config';
import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url'; import axios from 'axios';
import cfg from '../../config/ai-chain.config.js';
import { edgarGet, tickerToCik } from '../../utils/edgar-client.js';
import { PHRASES } from '../../api/bottleneck-evidence.js';
const D=path.join(path.dirname(fileURLToPath(import.meta.url)),'out'); const out={};
const stages={model:['GOOGL','SPCX','ANT'],...cfg.STAGE_BASKETS};
const T=[...new Set(Object.values(stages).flat())];
const edgar=async()=>{for(const t of T){const c=await tickerToCik(t); out[t]={cik:c,hits:[]}; if(!c)continue;
 for(const q of PHRASES){let from=0,total=1;while(from<total){const h=(await edgarGet('https://efts.sec.gov/LATEST/search-index',{params:{q,ciks:c,forms:'10-Q,10-K,8-K,6-K,20-F',dateRange:'custom',startdt:'2009-08-01',enddt:'2026-12-27',from}})).data.hits;if(!h)throw new Error(t+q);total=h.total.value;for(const x of h.hits)out[t].hits.push([x._source.file_date,q.replace(/"/g,'')]);if(!h.hits.length)break;from+=h.hits.length}
 if(out[t].hits.length===undefined||total>from)console.log('short',t,q,from,total)}}
 fs.writeFileSync(path.join(D,'h26-evidence.json'),JSON.stringify({stages,data:out}));console.log('edgar done',T.map(t=>t+':'+out[t].hits.length).join(' '))};
const px={};const tiingo=async()=>{for(const t of [...T,'SPY','QQQ','TQQQ']){try{const r=await axios.get(`https://api.tiingo.com/tiingo/daily/${t}/prices`,{params:{startDate:'2009-01-01',token:process.env.TIINGO_API_KEY},timeout:30000});px[t]=r.data.map(d=>[d.date.slice(0,10),d.adjClose])}catch(e){px[t]=[];console.log('px',t,e.response?.status||e.message)}await new Promise(r=>setTimeout(r,300))}
 fs.writeFileSync(path.join(D,'h26-prices.json'),JSON.stringify(px));console.log('px done',Object.entries(px).map(([k,v])=>k+':'+(v[0]?.[0]||'-')+'..'+(v.at(-1)?.[0]||'-')).join(' '))};
await Promise.all([edgar(),tiingo()]);
