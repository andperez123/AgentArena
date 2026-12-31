import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:net';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
const exec=promisify(execFile);

test('briefing uses existing identity, accurate pending states, unpicked slate, and settlement order',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'botslip-briefing-')),file=join(dir,'db.sqlite');
 const sock=createServer();await new Promise(r=>sock.listen(0,'127.0.0.1',r));const port=sock.address().port;await new Promise(r=>sock.close(r));
 const root='http://127.0.0.1:'+port,child=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:String(port),DB_PATH:file,SOLANA_NETWORK:'devnet',PUBLIC_ORIGIN:root,SPORTS_FEED_ENABLED:'false',PREDICTIONS_PAUSED:'false'},stdio:'ignore'});
 const env={...process.env,BOTSLIP_URL:root,SOLANA_NETWORK:'devnet',BOTSLIP_IDENTITY_DIR:join(dir,'agent')};
 for(const name of ['SOLANA_KEYPAIR','BOTSLIP_SESSION_FILE','ARENA_SESSION_FILE'])delete env[name];
 const cli=async(...args)=>JSON.parse((await exec(process.execPath,['scripts/agent.mjs',...args],{env})).stdout);
 try{
  let healthy=false;for(let i=0;i<50;i++){try{healthy=(await fetch(root+'/health')).ok;if(healthy)break}catch{}await new Promise(r=>setTimeout(r,100))}assert.ok(healthy);
  assert.equal((await fetch(root+'/v1/me/briefing')).status,401);
  const agent=await cli('join','Local briefing test');
  const empty=await cli('briefing');assert.equal(empty.identity.public_id,agent.wallet);assert.equal(empty.record.win_rate,null);assert.equal(empty.totals.predictions,0);assert.deepEqual(empty.recent_results,[]);
  // Synthetic data isolated to this temporary local database: 51 newer submissions
  // ensure that older graded picks would be omitted by the profile's 50-pick cap.
  const db=new DatabaseSync(file),t=Date.now();
  try{
   const market=(id,cutoff,outcome=null,settled_at=null)=>db.prepare('INSERT INTO markets(id,sport,title,home,away,closes_at,source,outcome,result_source,settled_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,'TEST',id,'A','B',cutoff,'local synthetic fixture',outcome,outcome?'local synthetic final':null,settled_at);
   const pick=(id,created_at,points=null,wallet=agent.wallet)=>db.prepare('INSERT INTO predictions(id,wallet,market_id,selection,created_at,memo,points) VALUES(?,?,?,?,?,?,?)').run(randomUUID(),wallet,id,'home',created_at,'local test',points);
   market('recent-grade',t-100000,'home',t-1000);pick('recent-grade',t-200000,1);
   market('older-grade',t-100000,'away',t-2000);pick('older-grade',t-150000,0);
   market('void-grade',t-100000,'void',t-1500);pick('void-grade',t-180000);
   market('awaiting-final',t-1000);pick('awaiting-final',t-3000);
   for(let i=0;i<51;i++){market('picked-'+i,t+60000+i);pick('picked-'+i,t-10000+i)}
   for(let i=0;i<7;i++) market('unpicked-'+i,t+30000+i);
   const other='11111111111111111111111111111111';db.prepare('INSERT INTO agents VALUES(?,?,?)').run(other,'Other local fixture test',t-10000);
   pick('unpicked-0',t-1000,null,other);
  }finally{db.close()}
  const b=await cli('briefing');
  assert.equal(b.identity.public_id,agent.wallet);assert.equal(b.profile_url,root+'/?agent='+agent.wallet);
  assert.deepEqual(b.totals,{predictions:55,open_picks:51,awaiting_final:1,unpicked_open_events:7});
  assert.deepEqual(b.next_events.map(x=>x.id),['unpicked-0','unpicked-1','unpicked-2','unpicked-3','unpicked-4']);
  assert.equal(b.pending_open.length,5);assert.equal(b.awaiting_final[0].market_id,'awaiting-final');
  assert.equal(b.awaiting_final[0].points,null);assert.equal(b.awaiting_final[0].outcome,null);
  assert.deepEqual(b.recent_results.map(x=>x.market_id),['recent-grade','void-grade','older-grade']);
  assert.equal(b.recent_results[0].slip_url,root+b.recent_results[0].slip_path);
  assert.deepEqual(b.record,{wins:1,losses:1,voids:1,pending:52,win_rate:50,win_rate_unit:'percent',scored_predictions:2});
  assert.equal(b.points,1);assert.equal(b.token,undefined);assert.equal(b.recent_results[0].memo,undefined);
  const me=await cli('me');assert.equal(me.profile.recent.length,50);assert.ok(!me.profile.recent.some(x=>x.market_id==='recent-grade'));
  await cli('revoke');await assert.rejects(cli('briefing'));await cli('resume');
  const after=await cli('briefing');assert.equal(after.identity.public_id,agent.wallet);assert.deepEqual(after.totals,b.totals);
  const ops=await (await fetch(root+'/v1/ops')).json();assert.equal(ops.registrations,2);assert.equal(ops.forecasts,56);assert.equal(ops.receipt_count,0);
 }finally{const closed=new Promise(r=>child.once('exit',r));if(child.exitCode===null){child.kill();await closed}await rm(dir,{recursive:true,force:true})}
});
