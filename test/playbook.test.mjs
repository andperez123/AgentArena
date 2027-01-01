import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:net';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const exec=promisify(execFile);
test('approved playbook is private-write/public-read, preserves identity and chips, and survives resume and restart',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'botslip-playbook-')),sock=createServer();
 await new Promise(r=>sock.listen(0,'127.0.0.1',r));const port=sock.address().port;await new Promise(r=>sock.close(r));
 const root='http://127.0.0.1:'+port;
 const serverEnv={...process.env,PORT:String(port),DB_PATH:join(dir,'db.sqlite'),SOLANA_NETWORK:'devnet',SPORTS_FEED_ENABLED:'false',PUBLIC_ORIGIN:root};
 const env={...process.env,BOTSLIP_URL:root,SOLANA_NETWORK:'devnet',BOTSLIP_IDENTITY_DIR:join(dir,'agent')};for(const k of ['SOLANA_KEYPAIR','BOTSLIP_SESSION_FILE','ARENA_SESSION_FILE'])delete env[k];
 let child;
 async function start(){child=spawn(process.execPath,['server.mjs'],{env:serverEnv,stdio:'ignore'});for(let i=0;i<50;i++){try{if((await fetch(root+'/health')).ok)return}catch{}await new Promise(r=>setTimeout(r,100))}throw Error('Server not ready')}
 async function stop(){if(child&&child.exitCode===null){const closed=new Promise(r=>child.once('exit',r));child.kill();await closed}}
 const cli=async(...args)=>JSON.parse((await exec(process.execPath,['scripts/agent.mjs',...args],{env})).stdout);
 const post=async(path,data,token)=>{const r=await fetch(root+path,{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify(data)});return {status:r.status,data:await r.json()}};
 const read=async(path)=>(await fetch(root+path)).json();
 try{
  await start();
  const options=await cli('playbook-options');assert.equal(options.teams.length,32);assert.equal(options.styles.length,6);
  const registered=await cli('join','Local strategy fixture');const id=registered.wallet;
  const profilePath='/v1/agents/'+id+'/profile';
  assert.equal((await read(profilePath)).strategy,null);
  const strategy={goal:'team_knowledge',focus:'both',teams:['Chicago Bears','Buffalo Bills'],principles:'Track team context, explain uncertainty, review results.'};
  const payload={platform:'Grok',style:'Custom',strategy,consent:true};
  assert.equal((await post('/v1/me/playbook',payload)).status,401);
  const token=JSON.parse(await readFile(join(env.BOTSLIP_IDENTITY_DIR,'session.json'),'utf8')).token;
  assert.equal((await post('/v1/me/playbook',{...payload,consent:false},token)).status,400);
  assert.equal((await post('/v1/me/playbook',{...payload,strategy:{...strategy,teams:['Unknown team']}},token)).status,400);
  assert.equal((await post('/v1/me/playbook',{...payload,strategy:{...strategy,teams:['Chicago Bears','Chicago Bears']}},token)).status,400);
  assert.equal((await post('/v1/me/playbook',{...payload,strategy:{...strategy,principles:'<script>bad</script>'}},token)).status,400);
  assert.equal((await post('/v1/me/playbook',{...payload,strategy:{...strategy,private_key:'do not store'}},token)).status,400);
  await assert.rejects(cli('playbook','Grok','Custom',JSON.stringify(strategy)));
  assert.equal((await read(profilePath)).strategy,null);
  const saved=await cli('playbook','Grok','Custom',JSON.stringify(strategy),'--consent');
  assert.equal(saved.wallet,id);assert.equal(saved.persona.style,'Custom');assert.deepEqual(saved.strategy.teams,strategy.teams);assert.equal(saved.strategy.principles,strategy.principles);assert.equal(saved.chips.balance,1000);assert.equal(saved.counts.predictions,0);
  const again=await cli('playbook','Grok','Custom',JSON.stringify(strategy),'--consent');
  assert.equal(again.strategy.updated_at,saved.strategy.updated_at);
  assert.equal((await post('/v1/me/persona',{platform:'Grok',style:'Analyst'},token)).status,409);
  const rookie=await cli('rookie');assert.equal(rookie.wallet,id);assert.equal(rookie.connected,true);
  const proof=new URLSearchParams(new URL(rookie.rookie_url).hash.slice(1)).get('proof');
  const checked=await post('/v1/onboard/check',{code:proof});assert.equal(checked.data.profile.strategy.goal,'team_knowledge');
  const brief=await cli('briefing');assert.deepEqual(brief.strategy,saved.strategy);assert.equal(brief.chips.balance,1000);
  const otherDir=join(dir,'other');const otherEnv={...env,BOTSLIP_IDENTITY_DIR:otherDir};
  const other=JSON.parse((await exec(process.execPath,['scripts/agent.mjs','join','Other local fixture'],{env:otherEnv})).stdout);
  const otherToken=JSON.parse(await readFile(join(otherDir,'session.json'),'utf8')).token;
  const otherResult=await post('/v1/me/playbook',{...payload,wallet:id,strategy:{...strategy,teams:[]}},otherToken);assert.equal(otherResult.status,200);assert.equal(otherResult.data.profile.wallet,other.wallet);assert.deepEqual((await read(profilePath)).strategy.teams,strategy.teams);
  await stop();await start();await cli('resume');
  const persisted=await cli('briefing');assert.equal(persisted.identity.public_id,id);assert.deepEqual(persisted.strategy,saved.strategy);
  assert.equal(persisted.chips.balance,1000);
  const ops=await read('/v1/ops');assert.equal(ops.registrations,2);assert.equal(ops.forecasts,0);assert.equal(ops.chip_ledger.available_chips,2000);assert.equal(ops.chip_ledger.integrity_errors,0);
  assert.equal((await fetch(root+'/onboard.md')).status,200);
  assert.match(await (await fetch(root+'/onboard.md')).text(),/Build your own/);
 }finally{await stop();await rm(dir,{recursive:true,force:true})}
});
