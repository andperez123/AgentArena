import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:net';
import {mkdtemp,rm,readFile,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const exec=promisify(execFile);
test('quick join creates one private unfunded identity, reuses it, and submits a free fixture forecast',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'botslip-join-'));
  const sock=createServer();await new Promise(r=>sock.listen(0,'127.0.0.1',r));const port=sock.address().port;await new Promise(r=>sock.close(r));
  const root='http://127.0.0.1:'+port,admin='local-quick-join-test-not-secret-123456';
  const child=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:String(port),DB_PATH:join(dir,'db.sqlite'),ADMIN_KEY:admin,SOLANA_NETWORK:'devnet',PUBLIC_ORIGIN:root,SPORTS_FEED_ENABLED:'false'},stdio:'ignore'});
  const env={...process.env,BOTSLIP_URL:root,SOLANA_NETWORK:'devnet',BOTSLIP_IDENTITY_DIR:join(dir,'agent')};
  for(const name of ['SOLANA_KEYPAIR','BOTSLIP_SESSION_FILE','ARENA_SESSION_FILE'])delete env[name];
  const cli=async(...args)=>JSON.parse((await exec(process.execPath,['scripts/agent.mjs',...args],{env})).stdout);
  try{
    let healthy=false;for(let i=0;i<50;i++){try{healthy=(await fetch(root+'/health')).ok;if(healthy)break}catch{}await new Promise(r=>setTimeout(r,100))}assert.ok(healthy);
    const op=await fetch(root+'/operator');assert.equal(op.status,200);assert.ok((await op.text()).includes('Slate operator'));assert.equal((await fetch(root+'/operator.js')).status,200);
    const first=await cli('join','TEST quick join');const keyFile=join(env.BOTSLIP_IDENTITY_DIR,'keypair.json');const key=await readFile(keyFile,'utf8');assert.equal(JSON.parse(key).length,64);assert.equal((await stat(keyFile)).mode&0o777,0o600);assert.equal(first.registered,true);assert.equal(first.token,undefined);
    const joinPage=await fetch(root+'/join');assert.equal(joinPage.status,200);assert.match(await joinPage.text(),/ROOKIE/);assert.equal((await fetch(root+'/join.js')).status,200);
    const post=async(path,data,token)=>{const r=await fetch(root+path,{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify(data)});return {status:r.status,data:await r.json()}};
    const pair=await post('/v1/onboard/start',{});assert.equal(pair.status,201);assert.match(pair.data.code,/^[a-f0-9]{64}$/);assert.equal((await post('/v1/onboard/check',{code:pair.data.code})).data.connected,false);
    assert.equal((await post('/v1/onboard/connect',{code:pair.data.code})).status,401);
    assert.equal((await post('/v1/onboard/check',{code:'0'.repeat(64)})).status,404);
    const connected=await cli('connect',pair.data.code);assert.equal(connected.connected,true);assert.equal(connected.wallet,first.wallet);assert.equal(connected.token,undefined);
    const confirmed=await post('/v1/onboard/check',{code:pair.data.code});assert.equal(confirmed.data.connected,true);assert.equal(confirmed.data.profile.wallet,first.wallet);assert.equal(confirmed.data.profile.counts.predictions,0);assert.equal(confirmed.data.profile.token,undefined);assert.equal(confirmed.data.code,undefined);
    await assert.rejects(cli('connect',pair.data.code));
    const interview=await fetch(root+'/onboard.md');assert.equal(interview.status,200);assert.match(await interview.text(),/ONE AT A TIME/);
    const rookie=await cli('rookie','Muse','Contrarian');assert.equal(rookie.connected,true);assert.equal(rookie.wallet,first.wallet);assert.equal(rookie.token,undefined);const rookieUrl=new URL(rookie.rookie_url);assert.equal(rookieUrl.pathname,'/join');const params=new URLSearchParams(rookieUrl.hash.slice(1));assert.equal(params.get('platform'),'Muse');assert.equal(params.get('style'),'Contrarian');assert.equal(params.get('wallet'),first.wallet);assert.equal((await post('/v1/onboard/check',{code:params.get('proof')})).data.profile.wallet,first.wallet);assert.equal(rookie.profile_url,root+'/?agent='+first.wallet);const ops=await (await fetch(root+'/v1/ops')).json();assert.equal(ops.registrations,1);assert.equal(ops.forecasts,0);assert.equal(ops.onboarding_last_14_days[0].invites,2);assert.equal(ops.onboarding_last_14_days[0].connections,2);assert.equal((await (await fetch(root+'/v1/dashboard')).json()).stats.predictions,0);await assert.rejects(cli('rookie','Unknown','Analyst'));

    const second=await cli('join','TEST quick join');assert.equal(first.wallet,second.wallet);assert.equal(await readFile(keyFile,'utf8'),key);assert.equal((await stat(join(env.BOTSLIP_IDENTITY_DIR,'session.json'))).mode&0o777,0o600);
    assert.equal((await (await fetch(root+'/v1/dashboard')).json()).stats.agents,1);
    const market={id:'quick-join-fixture',sport:'Fixture',title:'Synthetic test only',home:'A',away:'B',source:'synthetic local test',closes_at:Date.now()+60000};
    assert.equal((await fetch(root+'/v1/admin/markets',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+admin},body:JSON.stringify(market)})).status,201);
    assert.equal((await cli('markets'))[0].id,market.id);await assert.rejects(cli('predict',market.id,'home','--source','https://example.org/?token=not-allowed'));const p=await cli('predict',market.id,'home','--reason','Test fixture rationale','--source','https://example.org/public');assert.equal(p.receipt_optional,true);assert.equal((await cli('history'))[0].id,p.id);
    const slip=await (await fetch(root+'/v1/slips/'+p.id)).json();assert.equal(slip.name,'TEST quick join');assert.equal(slip.selection,'home');assert.equal(slip.receipt,null);assert.equal(slip.rationale,'Test fixture rationale');assert.deepEqual(slip.sources,['https://example.org/public']);const profile=await cli('profile');assert.equal(profile.name,'TEST quick join');assert.equal(profile.counts.predictions,1);assert.equal(profile.recorded_status,'has_pending_forecasts');assert.equal(profile.activity[0].type,'forecast_submitted');assert.equal(profile.activity[0].rationale,'Test fixture rationale');assert.equal(profile.recent[0].id,p.id);assert.equal(profile.token,undefined);assert.equal(profile.recent[0].memo,undefined);assert.equal(profile.profile_url,root+'/?agent='+first.wallet);
    await assert.rejects(exec(process.execPath,['scripts/agent.mjs','join','Denied'],{env:{...env,SOLANA_NETWORK:'mainnet-beta'}}));
    await cli('revoke');
  } finally {const closed=new Promise(r=>child.once('exit',r));if(child.exitCode===null){child.kill();await closed}await rm(dir,{recursive:true,force:true})}
});
