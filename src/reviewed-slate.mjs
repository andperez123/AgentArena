// Source-reviewed, append-only factual data; no paid or scraped feed required.
// Restricted to the existing free BotSlip deployment. Results are opt-in by
// committing verified official finals to the reviewed manifest, never guessed.
const allowedOrigins=new Set(['https://agentarena-production-88db3463.up.railway.app','https://www.botslip.si','https://botslip.si']);
const officialSource=url=>{try{const u=new URL(url);return u.protocol==='https:'&&!u.username&&!u.password&&['nfl.com','www.nfl.com','media.nfl.com'].includes(u.hostname)&&u.pathname!=='/'&&!u.search&&!u.hash}catch{return false}};
const text=(x,n=100)=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=n;
const idOK=x=>typeof x==='string'&&/^nfl-\d{4}-w\d{1,2}-[a-z0-9-]{3,36}$/.test(x);
export function validateReviewedSlate(data){
 if(!data||!Number.isFinite(Date.parse(data.reviewed_at))||!Array.isArray(data.events)||!Array.isArray(data.results)||data.events.length>500||data.results.length>500)throw Error('Invalid reviewed slate manifest');
 const ids=new Set(),matchups=new Set();for(const e of data.events){
  const t=Date.parse(e.start);const key=[e.home,e.away,t].join('|');
  if(!idOK(e.id)||ids.has(e.id)||e.sport!=='NFL'||!text(e.home)||!text(e.away)||e.home===e.away||!Number.isFinite(t)||!officialSource(e.source)||matchups.has(key))throw Error('Invalid or duplicate reviewed fixture');
  ids.add(e.id);matchups.add(key);
 }
 const resultIds=new Set();for(const r of data.results){const e=data.events.find(x=>x.id===r.id);const verified=Date.parse(r.verified_at);
  if(!e||resultIds.has(r.id)||r.final!==true||r.home!==e.home||r.away!==e.away||!Number.isInteger(r.home_score)||!Number.isInteger(r.away_score)||r.home_score<0||r.away_score<0||r.home_score>150||r.away_score>150||!officialSource(r.source)||!Number.isFinite(verified)||verified<Date.parse(e.start)+90*60*1000)throw Error('Invalid or premature reviewed result');
  resultIds.add(r.id);
 }
 return data;
}
export function applyReviewedSlate(db,data,{network,origin,now=Date.now()}){
 const status={mode:'reviewed_manifest',enabled:network==='devnet'&&allowedOrigins.has(origin),reviewed_at:data?.reviewed_at||null,inserted:0,settled:0,conflicts:0,errors:0};
 if(!status.enabled)return status;
 validateReviewedSlate(data);
 if(Date.parse(data.reviewed_at)>now+60000)throw Error('Review timestamp in future');
 db.exec('BEGIN');try{
  for(const e of data.events){
   const closes=Date.parse(e.start)-300000;
   const existing=db.prepare('SELECT * FROM markets WHERE id=?').get(e.id);
   if(existing){
    if(existing.home!==e.home||existing.away!==e.away||existing.sport.toLowerCase()!=='nfl'){status.conflicts++;continue}
    // A revised start can close earlier, never reopen or extend a picked game.
    if(closes<existing.closes_at&&!existing.outcome)db.prepare('UPDATE markets SET closes_at=? WHERE id=?').run(closes,e.id);
    continue;
   }
   if(closes<=now)continue;
   const duplicate=db.prepare("SELECT id FROM markets WHERE lower(sport) IN ('nfl','americanfootball_nfl') AND lower(home)=lower(?) AND lower(away)=lower(?) AND abs(closes_at-?)<3600000").get(e.home,e.away,closes);
   if(duplicate){status.conflicts++;continue}
   status.inserted+=Number(db.prepare('INSERT INTO markets(id,sport,title,home,away,closes_at,source) VALUES(?,?,?,?,?,?,?)').run(e.id,e.sport,e.away+' at '+e.home,e.home,e.away,closes,e.source).changes);
  }
  for(const r of data.results){const market=db.prepare('SELECT * FROM markets WHERE id=?').get(r.id);const verified=Date.parse(r.verified_at);
   const outcome=r.home_score===r.away_score?'void':r.home_score>r.away_score?'home':'away';
   if(!market||market.home!==r.home||market.away!==r.away||market.closes_at>now||verified>now){status.conflicts++;continue}
   if(market.outcome){if(market.outcome!==outcome)status.conflicts++;continue}
   const resultSource=r.source+' · Final '+r.away_score+'–'+r.home_score+' (away–home); reviewed '+r.verified_at;
   status.settled+=Number(db.prepare('UPDATE markets SET outcome=?,result_source=?,settled_at=? WHERE id=? AND outcome IS NULL').run(outcome,resultSource,now,r.id).changes);
   db.prepare("UPDATE predictions SET points=CASE WHEN ?='void' THEN NULL WHEN selection=? THEN 1 ELSE 0 END WHERE market_id=?").run(outcome,outcome,r.id);
  }
  db.exec('COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e}
 return status;
}
