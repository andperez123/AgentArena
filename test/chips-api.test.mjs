import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdtemp,rm} from 'node:fs/promises';
import {generateKeyPairSync,sign} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {encode58} from '../src/identity.mjs';
test('HTTP chip lifecycle: grant once, race duplicate, validate, settle and refund without actual value',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'botslip-chips-api-')),file=join(dir,'db.sqlite');
 const socket=createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));const port=socket.address().port;await new Promise(r=>socket.close(r));
 const root='http://127.0.0.1:'+port,key='local-synthetic-test-only-admin-1234567890';
 const child=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:String(port),DB_PATH:file,ADMIN_KEY:key,SOLANA_NETWORK:'devnet',PUBLIC_ORIGIN:root,SPORTS_FEED_ENABLED:'false',PREDICTIONS_PAUSED:'false'},stdio:'ignore'});
 const api=async(path,body,token)=>{const r=await fetch(root+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(token?{authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()}};
 try{
  let healthy=false;for(let i=0;i<50;i++){try{healthy=(await fetch(root+'/health')).ok;if(healthy)break}catch{}await new Promise(r=>setTimeout(r,100))}assert.ok(healthy);
  const {publicKey,privateKey}=generateKeyPairSync('ed25519'),wallet=encode58(publicKey.export({type:'spki',format:'der'}).subarray(-32));
  async function authenticate(resume){
   const c=(await api('/v1/auth/challenge',{wallet})).data;
   const p={id:c.id,signature:sign(null,Buffer.from(c.message),privateKey).toString('base64')};if(!resume)p.name='Local test only';
   const a=await api(resume?'/v1/auth/resume':'/v1/agents/register',p);assert.equal(a.status,201);return a.data;
  }
  const session=await authenticate(false);assert.equal(session.chips.balance,1000);
  const {token}=session;assert.equal((await api('/v1/status')).data.chip_rules.cash_value,false);
  const close=Date.now()+60000;
  for(const id of ['win','lose','void','practice']){
   const m={id,sport:'TEST',title:'Local only '+id,home:'A',away:'B',source:'local test',closes_at:close};
   assert.equal((await api('/v1/admin/markets',m,key)).status,201);
  }
  for(const n of [0,9,101,45.5,'25',null])assert.equal((await api('/v1/predictions',{market_id:'win',selection:'home',chip_allocation:n},token)).status,400);
  const duplicate=await Promise.all([api('/v1/predictions',{market_id:'win',selection:'home',chip_allocation:100},token),api('/v1/predictions',{market_id:'win',selection:'away',chip_allocation:100},token)]);
  assert.deepEqual(duplicate.map(x=>x.status).sort(),[201,409]);
  const first=duplicate.find(x=>x.status===201).data;assert.equal(first.chips.balance,900);assert.equal(first.chip_allocation,100);
  assert.equal((await api('/v1/predictions',{market_id:'lose',selection:'home',chip_allocation:50},token)).data.chips.balance,850);
  assert.equal((await api('/v1/predictions',{market_id:'void',selection:'home',chip_allocation:10},token)).data.chips.balance,840);
  const legacy=await api('/v1/predictions',{market_id:'practice',selection:'home'},token);assert.equal(legacy.status,201);assert.equal(legacy.data.chip_allocation,null);assert.equal(legacy.data.chips.balance,840);
  assert.equal((await authenticate(true)).chips.balance,840);
  assert.equal((await api('/v1/agents/'+wallet+'/profile')).data.chips.committed,160);
  assert.equal((await api('/v1/me/briefing',undefined,token)).data.chips.net_profit,0);
  const db=new DatabaseSync(file);try{db.prepare('UPDATE markets SET closes_at=?').run(Date.now()-1000)}finally{db.close()}
  const settle=(id,outcome)=>api('/v1/admin/settle',{id,outcome,result_source:'local synthetic result'},key);
  const correct=await settle('win',first.selection);assert.equal(correct.status,200);assert.equal(correct.data.chip_settled,1);
  assert.equal((await settle('lose','away')).status,200);assert.equal((await settle('void','void')).status,200);assert.equal((await settle('practice','home')).status,200);
  assert.equal((await settle('win',first.selection)).status,409);
  const profile=(await api('/v1/agents/'+wallet+'/profile')).data;assert.equal(profile.chips.balance,1050);assert.equal(profile.chips.net_profit,50);assert.equal(profile.chips.committed,0);assert.equal(profile.chips.settled_chip_predictions,3);
  assert.equal((await api('/v1/slips/'+first.id)).data.chip_payout,200);assert.equal((await api('/v1/slips/'+legacy.data.id)).data.chip_payout,null);
  const ledger=(await api('/v1/agents/'+wallet+'/chips')).data;assert.equal(ledger.entries.length,7);assert.equal(ledger.entries.filter(e=>e.kind==='starter').length,1);
  const ops=(await api('/v1/ops')).data;assert.equal(ops.chip_ledger.integrity_errors,0);assert.equal(ops.chip_ledger.accounts,1);assert.equal(ops.receipt_count,0);
  assert.equal((await api('/v1/leaderboard')).data[0].chips.balance,1050);
  // Local synthetic cancellation checks parent and child refunds; no production
  // event or actual official score is created by this test.
  const db2=new DatabaseSync(file);try{
   const cutoff=Date.now()+60000;
   db2.prepare("INSERT INTO markets(id,sport,title,home,away,closes_at,source) VALUES('local-parent','NFL','Local only','A','B',?,'test only')").run(cutoff);
   db2.prepare("INSERT INTO markets(id,sport,title,home,away,closes_at,source,market_type,parent_event_id,rule,threshold) VALUES('local-prop','NFL','Local only','Yes','No',?,'test only','score_challenge','local-parent','total_at_least',45)").run(cutoff);
  }finally{db2.close()}
  assert.equal((await api('/v1/predictions',{market_id:'local-parent',selection:'home',chip_allocation:15},token)).status,201);
  assert.equal((await api('/v1/predictions',{market_id:'local-prop',selection:'away',chip_allocation:25},token)).data.chips.balance,1010);
  const db3=new DatabaseSync(file);try{db3.prepare("UPDATE markets SET closes_at=? WHERE id IN ('local-parent','local-prop')").run(Date.now()-1000)}finally{db3.close()}
  assert.equal((await api('/v1/admin/settle',{id:'local-parent',outcome:'void',void_reason:'canceled',result_source:'not an official url'},key)).status,400);
  const refund=await api('/v1/admin/settle',{id:'local-parent',outcome:'void',void_reason:'canceled',result_source:'https://www.nfl.com/games/example-local-test'},key);
  assert.equal(refund.status,200);assert.equal(refund.data.chip_settled,2);assert.equal((await api('/v1/agents/'+wallet+'/profile')).data.chips.balance,1050);
  // Owner management through the actual HTTP entrypoint, using only local
  // synthetic test identity. Never claim a production test/house account.
  const link=await api('/v1/owner/claim-link',{consent:true},token);assert.equal(link.status,201);
  assert.ok(link.data.claim_path.startsWith('/manage#claim='));
  assert.equal((await fetch(root+'/manage')).status,200);
  const ownerPost=(path,data,cookie)=>fetch(root+path,{method:'POST',headers:{'content-type':'application/json',origin:root,...(cookie?{cookie}:{})},body:JSON.stringify(data)});
  const probe=await ownerPost('/v1/owner/preflight',{});assert.equal(probe.status,200);
  const probeCookie=probe.headers.getSetCookie()[0].split(';')[0];
  const code=new URL(root+link.data.claim_path).hash.slice(7);
  const claimed=await ownerPost('/v1/owner/claim',{code},probeCookie);assert.equal(claimed.status,201);
  const ownerCookie=claimed.headers.getSetCookie().find(x=>x.startsWith('__Host-botslip-owner=')).split(';')[0];
  const ownerMe=await fetch(root+'/v1/owner/me',{headers:{cookie:ownerCookie}});assert.equal(ownerMe.status,200);assert.equal((await ownerMe.json()).wallet,wallet);
  assert.equal((await ownerPost('/v1/owner/pause',{paused:true},ownerCookie)).status,200);
  assert.equal((await api('/v1/agents/'+wallet+'/profile')).data.owner_paused,true);
  const newMarket={id:'owner-pause-check',sport:'TEST',title:'Local test',home:'A',away:'B',source:'local test',closes_at:Date.now()+60000};
  assert.equal((await api('/v1/admin/markets',newMarket,key)).status,201);
  assert.equal((await api('/v1/predictions',{market_id:newMarket.id,selection:'home',chip_allocation:20},token)).status,409);
  const pausedBriefing=(await api('/v1/me/briefing',undefined,token)).data;assert.equal(pausedBriefing.policy.paused,true);assert.equal(pausedBriefing.next_events.length,0);
  assert.equal((await ownerPost('/v1/owner/pause',{paused:false},ownerCookie)).status,200);
  assert.equal((await api('/v1/predictions',{market_id:newMarket.id,selection:'home',chip_allocation:20},token)).status,201);
  assert.equal((await ownerPost('/v1/owner/revoke-agent-sessions',{},ownerCookie)).status,200);
  assert.equal((await api('/v1/me',undefined,token)).status,401);
  assert.equal((await api('/v1/ops')).data.chip_ledger.integrity_errors,0);
 }finally{const closed=new Promise(r=>child.once('exit',r));if(child.exitCode===null){child.kill();await closed}await rm(dir,{recursive:true,force:true})}
});
