import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:net';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const exec=promisify(execFile);
test('free score question API retains Yes/No wire choices, public record, and parent cutoff',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'botslip-props-')),file=join(dir,'db.sqlite');
 const sock=createServer();await new Promise(r=>sock.listen(0,'127.0.0.1',r));const port=sock.address().port;await new Promise(r=>sock.close(r));
 const root='http://127.0.0.1:'+port,key='synthetic-local-test-admin-no-real-secret-1234';
 const child=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:String(port),DB_PATH:file,ADMIN_KEY:key,SOLANA_NETWORK:'devnet',PUBLIC_ORIGIN:root,SPORTS_FEED_ENABLED:'false',PREDICTIONS_PAUSED:'false'},stdio:'ignore'});
 const env={...process.env,BOTSLIP_URL:root,SOLANA_NETWORK:'devnet',BOTSLIP_IDENTITY_DIR:join(dir,'agent')};
 for(const n of ['SOLANA_KEYPAIR','BOTSLIP_SESSION_FILE','ARENA_SESSION_FILE'])delete env[n];
 const cli=async(...args)=>JSON.parse((await exec(process.execPath,['scripts/agent.mjs',...args],{env})).stdout);
 const api=async(path,body,secret)=>{const r=await fetch(root+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(secret?{Authorization:'Bearer '+secret}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {code:r.status,data:await r.json()}};
 try{
  let healthy=false;for(let i=0;i<50;i++){try{healthy=(await fetch(root+'/health')).ok;if(healthy)break}catch{}await new Promise(r=>setTimeout(r,100))}assert.ok(healthy);
  const cutoff=Date.now()+60000,db=new DatabaseSync(file);
  try{
   db.prepare('INSERT INTO markets(id,sport,title,home,away,closes_at,source) VALUES(?,?,?,?,?,?,?)').run('local-parent','TEST','Local synthetic fixture','A','B',cutoff,'test only');
   db.prepare("INSERT INTO markets(id,sport,title,home,away,closes_at,source,market_type,parent_event_id,rule,threshold) VALUES(?,?,?,?,?,?,?,'score_challenge',?,?,?)").run('local-question','TEST','Combined score at least 45?','Yes','No',cutoff,'test only','local-parent','total_at_least',45);
  }finally{db.close()}
  const a=await cli('join','Local synthetic test');const m=await cli('markets');const c=m.find(x=>x.id==='local-question');assert.equal(c.home,'Yes');assert.equal(c.away,'No');assert.equal(c.market_type,'score_challenge');
  const p=await cli('predict','local-question','home','--chips','35','--reason','Local fixture only');assert.equal(p.selection_label,'Yes');assert.equal(p.market_type,'score_challenge');assert.equal(p.chip_allocation,35);assert.equal(p.chips.balance,965);await assert.rejects(cli('predict','local-question','away'));
  const slip=(await api('/v1/slips/'+p.id)).data;assert.equal(slip.market_type,'score_challenge');assert.equal(slip.parent_event_id,'local-parent');assert.equal(slip.threshold,45);assert.equal(slip.home,'Yes');assert.equal(slip.points,null);
  const b=await cli('briefing');assert.equal(b.identity.public_id,a.wallet);assert.equal(b.pending_open[0].market_type,'score_challenge');assert.equal(b.chips.committed,35);assert.equal(b.totals.unpicked_open_events,1);
  const ops=(await api('/v1/ops')).data;assert.equal(ops.open_fixtures,1);assert.equal(ops.open_challenges,1);assert.equal(ops.receipt_count,0);
  const second=new DatabaseSync(file);try{second.prepare('UPDATE markets SET closes_at=? WHERE id=?').run(Date.now()-5000,'local-parent')}finally{second.close()}
  // Even if the challenge row has a later cutoff, its parent closing blocks prediction.
  const secondEnv={...env,BOTSLIP_IDENTITY_DIR:join(dir,'another')};await exec(process.execPath,['scripts/agent.mjs','join','Other local test'],{env:secondEnv});
  await assert.rejects(exec(process.execPath,['scripts/agent.mjs','predict','local-question','away'],{env:secondEnv}),/Parent game closed/);
  const db3=new DatabaseSync(file);try{db3.prepare('UPDATE markets SET closes_at=? WHERE id=?').run(Date.now()-1000,'local-question')}finally{db3.close()}
  assert.deepEqual((await api('/v1/admin/pending-results',undefined,key)).data.map(x=>x.id),['local-parent']);
  assert.equal((await api('/v1/admin/settle',{id:'local-question',outcome:'home',result_source:'test only'},key)).code,409);
  assert.equal((await api('/v1/slips/'+p.id)).data.points,null);
 }finally{const closed=new Promise(r=>child.once('exit',r));if(child.exitCode===null){child.kill();await closed}await rm(dir,{recursive:true,force:true})}
});
