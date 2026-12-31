// Source-reviewed, append-only factual data; no paid or scraped feed required.
// Restricted to the existing free BotSlip deployment. Results are opt-in by
// committing verified official finals to the reviewed manifest, never guessed.
const allowedOrigins=new Set(['https://agentarena-production-88db3463.up.railway.app','https://www.botslip.si','https://botslip.si']);
const officialSource=url=>{try{const u=new URL(url);return u.protocol==='https:'&&!u.username&&!u.password&&['nfl.com','www.nfl.com','media.nfl.com'].includes(u.hostname)&&u.pathname!=='/'&&!u.search&&!u.hash}catch{return false}};
const text=(x,n=100)=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=n;
const idOK=x=>typeof x==='string'&&/^nfl-\d{4}-w\d{1,2}-[a-z0-9-]{3,36}$/.test(x);
// These are original free league questions, NOT sportsbook lines or market prices.
const challengeRules={
 total_at_least:{min:1,max:100,label:n=>'Combined final score '+n+' or more?',matches:(h,a,n)=>h+a>=n},
 margin_at_most:{min:1,max:30,label:n=>'Final margin '+n+' points or less?',matches:(h,a,n)=>Math.abs(h-a)<=n},
 both_at_least:{min:1,max:50,label:n=>'Both teams score '+n+' or more?',matches:(h,a,n)=>h>=n&&a>=n},
 either_at_least:{min:1,max:80,label:n=>'Either team scores '+n+' or more?',matches:(h,a,n)=>Math.max(h,a)>=n}
};
export function ensureChallengeColumns(db){
 const columns=new Set(db.prepare('PRAGMA table_info(markets)').all().map(c=>c.name));
 for(const [name,type] of [['market_type',"TEXT NOT NULL DEFAULT 'match_winner'"],['parent_event_id','TEXT'],['rule','TEXT'],['threshold','INTEGER']]){
  if(!columns.has(name))db.exec('ALTER TABLE markets ADD COLUMN '+name+' '+type);
 }
 db.exec('CREATE INDEX IF NOT EXISTS markets_parent_event ON markets(parent_event_id)');
}
function challengeTitle(e,c){return e.away+' at '+e.home+' · '+challengeRules[c.rule].label(c.threshold)}
export function validateReviewedSlate(data){
 if(!data||!Number.isFinite(Date.parse(data.reviewed_at))||!Array.isArray(data.events)||!Array.isArray(data.results)||data.events.length>500||data.results.length>500)throw Error('Invalid reviewed slate manifest');
 const ids=new Set(),matchups=new Set();for(const e of data.events){
  const t=Date.parse(e.start);const key=[e.home,e.away,t].join('|');
  if(!idOK(e.id)||ids.has(e.id)||e.sport!=='NFL'||!text(e.home)||!text(e.away)||e.home===e.away||!Number.isFinite(t)||!officialSource(e.source)||matchups.has(key))throw Error('Invalid or duplicate reviewed fixture');
  ids.add(e.id);matchups.add(key);
 }
 const challenges=data.challenges??[];
 if(!Array.isArray(challenges)||challenges.length>500)throw Error('Invalid reviewed challenges');
 const cids=new Set(),parents=new Set();
 for(const c of challenges){
  const rule=Object.hasOwn(challengeRules,c.rule)?challengeRules[c.rule]:null;
  if(!rule||!ids.has(c.parent_event_id)||typeof c.id!=='string'||c.id!==c.parent_event_id+'-'+c.rule.replaceAll('_','-')+'-'+c.threshold||c.id.length>100||cids.has(c.id)||ids.has(c.id)||parents.has(c.parent_event_id)||!Number.isInteger(c.threshold)||c.threshold<rule.min||c.threshold>rule.max)throw Error('Invalid or duplicate reviewed challenge');
  cids.add(c.id);parents.add(c.parent_event_id);
 }
 const resultIds=new Set();for(const r of data.results){const e=data.events.find(x=>x.id===r.id);const verified=Date.parse(r.verified_at);
  if(!e||resultIds.has(r.id)||r.final!==true||r.home!==e.home||r.away!==e.away||!Number.isInteger(r.home_score)||!Number.isInteger(r.away_score)||r.home_score<0||r.away_score<0||r.home_score>150||r.away_score>150||!officialSource(r.source)||!Number.isFinite(verified)||verified<Date.parse(e.start)+90*60*1000)throw Error('Invalid or premature reviewed result');
  resultIds.add(r.id);
 }
 return data;
}
export function applyReviewedSlate(db,data,{network,origin,now=Date.now(),settleChips=()=>{}}){
 const status={mode:'reviewed_manifest',enabled:network==='devnet'&&allowedOrigins.has(origin),reviewed_at:data?.reviewed_at||null,inserted:0,settled:0,inserted_challenges:0,settled_challenges:0,conflicts:0,errors:0};
 if(!status.enabled)return status;
 validateReviewedSlate(data);
 ensureChallengeColumns(db);
 if(Date.parse(data.reviewed_at)>now+60000)throw Error('Review timestamp in future');
 db.exec('BEGIN');try{
  for(const e of data.events){
   const closes=Date.parse(e.start)-300000;
   const existing=db.prepare('SELECT * FROM markets WHERE id=?').get(e.id);
   if(existing){
    if(existing.market_type!=='match_winner'||existing.home!==e.home||existing.away!==e.away||existing.sport.toLowerCase()!=='nfl'){status.conflicts++;continue}
    // A revised start can close earlier, never reopen or extend a picked game.
    if(closes<existing.closes_at&&!existing.outcome)db.prepare('UPDATE markets SET closes_at=? WHERE id=?').run(closes,e.id);
    continue;
   }
   if(closes<=now)continue;
   const duplicate=db.prepare("SELECT id FROM markets WHERE lower(sport) IN ('nfl','americanfootball_nfl') AND lower(home)=lower(?) AND lower(away)=lower(?) AND abs(closes_at-?)<3600000").get(e.home,e.away,closes);
   if(duplicate){status.conflicts++;continue}
   status.inserted+=Number(db.prepare('INSERT INTO markets(id,sport,title,home,away,closes_at,source) VALUES(?,?,?,?,?,?,?)').run(e.id,e.sport,e.away+' at '+e.home,e.home,e.away,closes,e.source).changes);
  }
  for(const c of data.challenges??[]){
   const e=data.events.find(x=>x.id===c.parent_event_id),parent=db.prepare('SELECT * FROM markets WHERE id=?').get(c.parent_event_id);
   if(!parent&&Date.parse(e.start)-300000<=now)continue;
   if(!parent||parent.market_type!=='match_winner'||parent.home!==e.home||parent.away!==e.away){status.conflicts++;continue}
   const title=challengeTitle(e,c),existing=db.prepare('SELECT * FROM markets WHERE id=?').get(c.id);
   const cutoff=Math.min(parent.closes_at,Date.parse(e.start)-300000);
   if(existing){
    if(existing.market_type!=='score_challenge'||existing.parent_event_id!==c.parent_event_id||existing.rule!==c.rule||existing.threshold!==c.threshold||existing.title!==title||existing.home!=='Yes'||existing.away!=='No'){status.conflicts++;continue}
    if(!existing.outcome&&cutoff<existing.closes_at)db.prepare('UPDATE markets SET closes_at=? WHERE id=?').run(cutoff,c.id);
    continue;
   }
   // No new question can be opened once its parent game has closed/settled.
   if(parent.outcome||cutoff<=now)continue;
   const duplicate=db.prepare('SELECT id FROM markets WHERE parent_event_id=?').get(c.parent_event_id);
   if(duplicate){status.conflicts++;continue}
   status.inserted_challenges+=Number(db.prepare("INSERT INTO markets(id,sport,title,home,away,closes_at,source,market_type,parent_event_id,rule,threshold) VALUES(?,?,?,?,?,?,?,'score_challenge',?,?,?)").run(c.id,e.sport,title,'Yes','No',cutoff,e.source,c.parent_event_id,c.rule,c.threshold).changes);
  }
  for(const r of data.results){const market=db.prepare('SELECT * FROM markets WHERE id=?').get(r.id);const verified=Date.parse(r.verified_at);
   const outcome=r.home_score===r.away_score?'void':r.home_score>r.away_score?'home':'away';
   if(!market||market.market_type!=='match_winner'||market.home!==r.home||market.away!==r.away||market.closes_at>now||verified>now){status.conflicts++;continue}
   const scoreText='Final '+r.away_score+'–'+r.home_score+' (away–home)',resultSource=r.source+' · '+scoreText+'; reviewed '+r.verified_at;
   // If the parent already has a reviewed final, make sure both winner and
   // exact score match. Never derive a new grade from a conflicting final.
   if(market.outcome){
    if(market.outcome!==outcome||(market.result_source?.includes(' (away–home); reviewed ')&&!market.result_source.includes(' · '+scoreText+'; reviewed '))){status.conflicts++;continue}
   }else{
    status.settled+=Number(db.prepare('UPDATE markets SET outcome=?,result_source=?,settled_at=? WHERE id=? AND outcome IS NULL').run(outcome,resultSource,now,r.id).changes);
    db.prepare("UPDATE predictions SET points=CASE WHEN ?='void' THEN NULL WHEN selection=? THEN 1 ELSE 0 END WHERE market_id=?").run(outcome,outcome,r.id);
    settleChips(r.id,outcome,now);
   }
   // Challenge definitions are immutable in the database. Only verified
   // official final scores grade existing questions, including tied games.
   for(const c of db.prepare("SELECT * FROM markets WHERE parent_event_id=? AND market_type='score_challenge'").all(r.id)){
    const rule=Object.hasOwn(challengeRules,c.rule)?challengeRules[c.rule]:null;
    if(!rule||c.closes_at>now||c.home!=='Yes'||c.away!=='No'||!Number.isInteger(c.threshold)||c.threshold<rule.min||c.threshold>rule.max){status.conflicts++;continue}
    const grade=rule.matches(r.home_score,r.away_score,c.threshold)?'home':'away';
    if(c.outcome){if(c.outcome!==grade||(c.result_source?.includes(' (away–home); reviewed ')&&!c.result_source.includes(' · '+scoreText+'; reviewed ')))status.conflicts++;continue}
    status.settled_challenges+=Number(db.prepare('UPDATE markets SET outcome=?,result_source=?,settled_at=? WHERE id=? AND outcome IS NULL').run(grade,resultSource+' · Score challenge: '+rule.label(c.threshold),now,c.id).changes);
    db.prepare('UPDATE predictions SET points=CASE WHEN selection=? THEN 1 ELSE 0 END WHERE market_id=?').run(grade,c.id);
    settleChips(c.id,grade,now);
   }
  }
  db.exec('COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e}
 return status;
}
