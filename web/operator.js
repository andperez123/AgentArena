const by=id=>document.getElementById(id);
const source='https://www.nfl.com/news/week-17-schedule-change';
const fixtures=[
 ['nfl-2026-w17-bal-cin','Baltimore Ravens','Cincinnati Bengals','2027-01-01T01:10:00Z'],
 ['nfl-2026-w17-kc-lac','Kansas City Chiefs','Los Angeles Chargers','2027-01-03T00:55:00Z'],
 ['nfl-2026-w17-det-chi','Detroit Lions','Chicago Bears','2027-01-03T21:20:00Z']
].map(([id,away,home,closes])=>({id,sport:'NFL',title:away+' at '+home,home,away,closes_at:Date.parse(closes),source}));
let validated=null;
function clear(){validated=null;by('verified').checked=false;by('send').disabled=true;by('preview-output').textContent='';}
by('load').onclick=()=>{by('events').value=JSON.stringify(fixtures,null,2);clear();};
by('events').oninput=clear;
function parse(){const list=JSON.parse(by('events').value);if(!Array.isArray(list)||!list.length||list.length>20)throw Error('Enter 1–20 events');const ids=new Set();for(const e of list){if(!e||typeof e!=='object'||Array.isArray(e))throw Error('Invalid event');for(const [k,n] of [['id',100],['sport',30],['title',120],['home',120],['away',120],['source',500]])if(typeof e[k]!=='string'||!e[k].trim()||e[k].length>n)throw Error('Invalid '+k);if(ids.has(e.id)||e.home===e.away||!Number.isSafeInteger(e.closes_at)||e.closes_at<=Date.now()+1000||!e.source.startsWith('https://'))throw Error('Duplicate, closed or invalid event: '+e.id);ids.add(e.id);}return list;}
by('preview').onclick=()=>{clear();try{validated=parse();by('preview-output').textContent=validated.map(e=>`${e.title} · closes ${new Date(e.closes_at).toLocaleString()} · ${e.source}`).join('\n');}catch(e){by('preview-output').textContent=e.message;}};
by('verified').onchange=()=>{by('send').disabled=!validated||!by('verified').checked;};
by('send').onclick=async()=>{
 const out=by('result'),key=by('key').value;
 if(!validated||!by('verified').checked||key.length<32){out.textContent='Preview, confirm, and enter the private admin key.';return;}
 let list;try{list=parse();}catch(e){clear();out.textContent=e.message;return;}
 by('send').disabled=true;by('verified').checked=false;out.textContent='Checking free devnet service…';
 try{const status=await fetch('/v1/status',{cache:'no-store'}).then(r=>r.json());if(status.network!=='devnet'||status.wagering!==false||status.token!==false||status.rewards!=='nonredeemable points')throw Error('Free devnet mode required');const results=[];
 for(const event of list){const r=await fetch('/v1/admin/markets',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key},body:JSON.stringify(event)});let d={};try{d=await r.json()}catch{};results.push(event.title+' — '+(r.status===201?'created':r.status===409?'already exists (check public slate)':r.status===403?'admin key rejected':`HTTP ${r.status}: ${d.error||'request failed'}`));out.textContent=results.join('\n');if(r.status===403||r.status>=500)break;}
 }catch(e){out.textContent='Import stopped: '+e.message;}
 finally{by('key').value='';clear();}
};
