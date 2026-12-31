import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {applyReviewedSlate,validateReviewedSlate} from '../src/reviewed-slate.mjs';
const origin='https://agentarena-production-88db3463.up.railway.app';
const manifest=JSON.parse(readFileSync(new URL('../src/reviewed-slate.json',import.meta.url)));
const data={reviewed_at:'2026-12-30T15:22:00Z',events:manifest.events.filter(e=>e.id.startsWith('nfl-2026-w17-')),results:[]};
const now=Date.parse('2026-12-30T15:30:00Z');
// Pin regression fixture and test time independent of future live manifest updates.
const challengeData={...data,reviewed_at:'2026-12-31T21:20:37Z',challenges:[
 ['nfl-2026-w17-bal-cin','total_at_least',45],
 ['nfl-2026-w17-kc-lac','margin_at_most',7],
 ['nfl-2026-w17-det-chi','both_at_least',20],
 ['nfl-2026-w17-phi-sf','either_at_least',30]
].map(([parent_event_id,rule,threshold])=>({id:parent_event_id+'-'+rule.replaceAll('_','-')+'-'+threshold,parent_event_id,rule,threshold}))};
function setup(){const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE markets(id TEXT PRIMARY KEY,sport TEXT,title TEXT,home TEXT,away TEXT,closes_at INTEGER,source TEXT,outcome TEXT,result_source TEXT,settled_at INTEGER); CREATE TABLE predictions(market_id TEXT,selection TEXT,points INTEGER)');return db}
test('reviewed full slate is idempotent, scoped to the production free league, retains existing picks',()=>{const db=setup();validateReviewedSlate(manifest);validateReviewedSlate(data);assert.equal(data.events.length,16);const opts={network:'devnet',origin,now};assert.equal(applyReviewedSlate(db,data,{...opts,network:'mainnet-beta'}).enabled,false);assert.equal(applyReviewedSlate(db,data,{...opts,origin:'http://localhost:3000'}).enabled,false);
const e=data.events[0];db.prepare('INSERT INTO markets(id,sport,title,home,away,closes_at,source) VALUES(?,?,?,?,?,?,?)').run(e.id,e.sport,'Existing fixture',e.home,e.away,Date.parse(e.start)-300000,e.source);db.prepare('INSERT INTO predictions(market_id,selection) VALUES(?,?)').run(e.id,'home');assert.equal(applyReviewedSlate(db,data,opts).inserted,15);assert.equal(applyReviewedSlate(db,data,opts).inserted,0);assert.equal(db.prepare('SELECT count(*) n FROM markets').get().n,16);assert.equal(db.prepare('SELECT points FROM predictions').get().points,null);db.close()});
test('reviewed results require a final, official source, matching teams, post-game timestamp; no overwrite',()=>{const db=setup();const fixture={...data,results:[]};const opts={network:'devnet',origin,now};applyReviewedSlate(db,fixture,opts);const e=fixture.events[0];db.prepare('INSERT INTO predictions(market_id,selection) VALUES(?,?)').run(e.id,'home');const r={id:e.id,home:e.home,away:e.away,home_score:24,away_score:17,final:true,source:'https://www.nfl.com/games/example-local-test',verified_at:'2027-01-01T05:00:00Z'};const later={...opts,now:Date.parse('2027-01-01T06:00:00Z')};assert.throws(()=>validateReviewedSlate({...fixture,results:[{...r,verified_at:e.start}]}));assert.throws(()=>validateReviewedSlate({...fixture,results:[{...r,source:'https://some-fake.example/result'}]}));assert.equal(applyReviewedSlate(db,{...fixture,results:[r]},opts).settled,0);assert.equal(applyReviewedSlate(db,{...fixture,results:[r]},later).settled,1);assert.equal(db.prepare('SELECT points FROM predictions').get().points,1);assert.equal(applyReviewedSlate(db,{...fixture,results:[r]},later).settled,0);assert.equal(applyReviewedSlate(db,{...fixture,results:[{...r,home_score:10}]},later).conflicts,1);assert.equal(db.prepare('SELECT points FROM predictions').get().points,1);db.close()});

test('reviewed original score challenges import once and resolve inclusive rules from parent finals',()=>{
 const db=setup();
 const earlier=Date.parse(challengeData.reviewed_at)+60000;
 const opts={network:'devnet',origin,now:earlier};
 const slate=challengeData;
 assert.equal(slate.challenges.length,4);
 const first=applyReviewedSlate(db,slate,opts);assert.equal(first.inserted,16);assert.equal(first.inserted_challenges,4);assert.equal(first.conflicts,0);
 const second=applyReviewedSlate(db,slate,opts);assert.equal(second.inserted_challenges,0);assert.equal(second.conflicts,0);
 const scores=[[24,21],[20,27],[20,19],[30,25]];
 const results=slate.challenges.map((c,i)=>{
   const e=slate.events.find(e=>e.id===c.parent_event_id);
   const m=db.prepare('SELECT * FROM markets WHERE id=?').get(c.id);
   assert.equal(m.market_type,'score_challenge');assert.equal(m.home,'Yes');assert.equal(m.away,'No');
   assert.equal(m.closes_at,Date.parse(e.start)-300000);
   db.prepare('INSERT INTO predictions(market_id,selection) VALUES(?,?)').run(c.id,'home');
   return {id:e.id,home:e.home,away:e.away,home_score:scores[i][0],away_score:scores[i][1],final:true,source:'https://www.nfl.com/games/example-local-test',verified_at:new Date(Date.parse(e.start)+4*3600000).toISOString()};
 });
 const late={...opts,now:Date.parse('2027-01-05T06:00:00Z')};
 const graded=applyReviewedSlate(db,{...slate,results},late);
 assert.equal(graded.settled,4);assert.equal(graded.settled_challenges,4);assert.equal(graded.conflicts,0);
 assert.deepEqual(slate.challenges.map(c=>db.prepare('SELECT outcome FROM markets WHERE id=?').get(c.id).outcome),['home','home','away','home']);
 assert.deepEqual(slate.challenges.map(c=>db.prepare('SELECT points FROM predictions WHERE market_id=?').get(c.id).points),[1,1,0,1]);
 assert.equal(applyReviewedSlate(db,{...slate,results},late).settled_challenges,0);
 // Same winner, different score is still a conflict, never silently changes props.
 const conflicting={...results[0],away_score:20};
 assert.equal(applyReviewedSlate(db,{...slate,results:[conflicting]},late).conflicts,1);
 assert.equal(db.prepare('SELECT outcome FROM markets WHERE id=?').get(slate.challenges[0].id).outcome,'home');
 db.close();
});

test('score challenges reject malformed rules and duplicate parents; never create after cutoff or extend it',()=>{
 const db=setup(),opts={network:'devnet',origin,now:Date.parse(challengeData.reviewed_at)+60000};
 const c=challengeData.challenges[0],e=challengeData.events.find(e=>e.id===c.parent_event_id);
 const slate={...challengeData,events:[e],challenges:[c],results:[]};
 assert.throws(()=>validateReviewedSlate({...slate,challenges:[{...c,rule:'__proto__'}]}));
 assert.throws(()=>validateReviewedSlate({...slate,challenges:[c,{...c,id:c.parent_event_id+'-both-at-least-20',rule:'both_at_least',threshold:20}]}));
 const late={...opts,now:Date.parse(e.start)};
 assert.equal(applyReviewedSlate(db,slate,late).inserted_challenges,0);
 assert.equal(db.prepare('SELECT count(*) n FROM markets').get().n,0);
 applyReviewedSlate(db,slate,opts);
 const old=db.prepare('SELECT closes_at FROM markets WHERE id=?').get(c.id).closes_at;
 const changed={...slate,events:[{...e,start:new Date(Date.parse(e.start)-60000).toISOString()}]};
 applyReviewedSlate(db,changed,opts);assert.equal(db.prepare('SELECT closes_at FROM markets WHERE id=?').get(c.id).closes_at,old-60000);
 applyReviewedSlate(db,slate,opts);assert.equal(db.prepare('SELECT closes_at FROM markets WHERE id=?').get(c.id).closes_at,old-60000);
 db.close();
});
