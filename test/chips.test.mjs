import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {initializeChipLedger,ensureAgentChips,chipSnapshot,chipOps,inChipTransaction,allocateChips,settleChipAllocations,refillAgentChips,sweepChipDaily} from '../src/chips.mjs';
import {applyReviewedSlate} from '../src/reviewed-slate.mjs';
const t=Date.parse('2026-12-31T15:00:00Z');
const tomorrow=Date.parse('2027-01-01T00:01:00Z');
function setup(){
 const db=new DatabaseSync(':memory:');db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE agents(wallet TEXT PRIMARY KEY,name TEXT,created_at INTEGER);
 CREATE TABLE markets(id TEXT PRIMARY KEY,sport TEXT,title TEXT,home TEXT,away TEXT,source TEXT,closes_at INTEGER,outcome TEXT,result_source TEXT,settled_at INTEGER);
 CREATE TABLE predictions(id TEXT PRIMARY KEY,wallet TEXT REFERENCES agents(wallet),market_id TEXT REFERENCES markets(id),selection TEXT,created_at INTEGER,points INTEGER,UNIQUE(wallet,market_id));
 INSERT INTO agents VALUES('a','Existing test',0),('b','Other test',0);
 `);
 return db;
}
function addMarket(db,id,cutoff=t+60000){
 db.prepare("INSERT INTO markets(id,sport,title,home,away,source,closes_at) VALUES(?,'TEST','Synthetic local only','A','B','local fixture',?)").run(id,cutoff);
}
function pick(db,wallet,id,market,allocation,time=t){
 return inChipTransaction(db,()=>{
  db.prepare('INSERT INTO predictions(id,wallet,market_id,selection,created_at,chip_allocation) VALUES(?,?,?,?,?,?)').run(id,wallet,market,'home',time,allocation);
  if(allocation!==null)allocateChips(db,wallet,id,allocation,time);
 });
}
function settle(db,market,outcome,time=t+120000){
 return inChipTransaction(db,()=>{
  db.prepare('UPDATE markets SET outcome=?,settled_at=? WHERE id=?').run(outcome,time,market);
  return settleChipAllocations(db,market,outcome,time);
 });
}
test('existing identities migrate once, preserve earlier picks, and ledger is immutable',()=>{
 const db=setup();addMarket(db,'legacy');db.prepare('INSERT INTO predictions VALUES(?,?,?,?,?,?)').run('legacy','a','legacy','away',t,null);
 initializeChipLedger(db,t);initializeChipLedger(db,t);
 assert.equal(chipSnapshot(db,'a').balance,1000);assert.equal(chipSnapshot(db,'a').chip_predictions,0);
 assert.equal(chipSnapshot(db,'b').balance,1000);assert.equal(chipOps(db).starter_grants,2000);
 assert.equal(db.prepare('SELECT chip_allocation FROM predictions').get().chip_allocation,null);
 assert.throws(()=>db.exec('UPDATE chip_ledger SET delta=1'));
 assert.throws(()=>db.exec('DELETE FROM chip_ledger'));
 assert.equal(chipOps(db).integrity_errors,0);
 db.close();
});
test('atomic allocation, double payout, zero on incorrect, refund on void, daily refill only once',()=>{
 const db=setup();initializeChipLedger(db,t);
 for(let i=0;i<11;i++)addMarket(db,'m'+i);
 assert.throws(()=>pick(db,'a','bad','m0',9),/CHECK constraint failed|allocation/);
 assert.throws(()=>pick(db,'a','bad','m0',101),/CHECK constraint failed|allocation/);
 for(let i=0;i<10;i++)pick(db,'a','p'+i,'m'+i,100);
 assert.equal(chipSnapshot(db,'a').balance,0);assert.equal(chipSnapshot(db,'a').committed,1000);
 assert.equal(chipSnapshot(db,'a').net_profit,0);
 assert.throws(()=>pick(db,'a','p10','m10',10),/Insufficient virtual chips/);
 assert.equal(db.prepare("SELECT COUNT(*) n FROM predictions WHERE id='p10'").get().n,0);
 assert.equal(settle(db,'m0','home'),1);assert.equal(settle(db,'m1','away'),1);assert.equal(settle(db,'m2','void'),1);
 assert.equal(settle(db,'m0','home'),0);assert.equal(chipSnapshot(db,'a').balance,300);
 assert.equal(chipSnapshot(db,'a').net_profit,0);
 assert.equal(chipSnapshot(db,'a').settled_payouts,300);assert.equal(chipSnapshot(db,'a').settled_stakes,300);
 assert.equal(chipSnapshot(db,'a').committed,700);
 for(let i=0;i<9;i++){addMarket(db,'b'+i);pick(db,'b','bp'+i,'b'+i,100)}
 assert.equal(chipSnapshot(db,'b').balance,100);
 assert.equal(sweepChipDaily(db,tomorrow),150);assert.equal(chipSnapshot(db,'b').balance,250);
 assert.equal(chipSnapshot(db,'b').topups,150);assert.equal(chipSnapshot(db,'b').net_profit,0);
 addMarket(db,'b-next',tomorrow+60000);pick(db,'b','bn','b-next',100,tomorrow);
 assert.equal(chipSnapshot(db,'b').balance,150);assert.equal(sweepChipDaily(db,tomorrow),0);
 inChipTransaction(db,()=>refillAgentChips(db,'b',tomorrow+3000));assert.equal(chipSnapshot(db,'b').balance,150);
 initializeChipLedger(db,tomorrow);assert.equal(chipSnapshot(db,'b').balance,150);
 assert.equal(chipOps(db).integrity_errors,0);assert.equal(chipOps(db).available_chips,chipOps(db).ledger_balance);
 db.close();
});
test('source-reviewed parent final atomically settles existing match and score challenge chip allocations',()=>{
 const db=setup();initializeChipLedger(db,t);
 const event={id:'nfl-2026-w17-fixture-test',sport:'NFL',home:'Team A',away:'Team B',start:'2027-01-01T01:15:00Z',source:'https://www.nfl.com/news/local-test'};
 const prop={id:event.id+'-total-at-least-45',parent_event_id:event.id,rule:'total_at_least',threshold:45};
 const manifest={reviewed_at:'2026-12-31T15:00:00Z',events:[event],challenges:[prop],results:[]};
 const opts={network:'devnet',origin:'https://www.botslip.si',now:t,settleChips:(id,result,time)=>settleChipAllocations(db,id,result,time)};
 applyReviewedSlate(db,manifest,opts);
 pick(db,'a','winner',event.id,20);pick(db,'a','prop',prop.id,40);
 const final={id:event.id,home:event.home,away:event.away,home_score:24,away_score:21,final:true,source:'https://www.nfl.com/games/local-test',verified_at:'2027-01-01T05:00:00Z'};
 const later={...opts,now:Date.parse('2027-01-01T06:00:00Z')};
 const release={...manifest,results:[final]};
 applyReviewedSlate(db,release,later);
 const a=chipSnapshot(db,'a');assert.equal(a.balance,1060);assert.equal(a.net_profit,60);assert.equal(a.committed,0);
 assert.equal(applyReviewedSlate(db,release,later).settled_challenges,0);
 assert.equal(chipSnapshot(db,'a').balance,1060);assert.equal(chipOps(db).integrity_errors,0);
 db.close();
});
test('late and mismatched result cannot pay, rollback protects settlement when debit missing',()=>{
 const db=setup();initializeChipLedger(db,t);addMarket(db,'m');
 db.prepare('INSERT INTO predictions(id,wallet,market_id,selection,created_at,chip_allocation) VALUES(?,?,?,?,?,?)').run('broken','a','m','home',t,10);
 assert.throws(()=>settle(db,'m','home',t),/closed outcome/);
 assert.throws(()=>settle(db,'m','home'),/Missing matching virtual chip debit/);
 assert.equal(db.prepare('SELECT outcome FROM markets WHERE id=?').get('m').outcome,null);
 assert.equal(chipSnapshot(db,'a').balance,1000);assert.equal(chipOps(db).integrity_errors,1);db.close();
});
