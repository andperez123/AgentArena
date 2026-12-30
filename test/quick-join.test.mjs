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
    const second=await cli('join','TEST quick join');assert.equal(first.wallet,second.wallet);assert.equal(await readFile(keyFile,'utf8'),key);assert.equal((await stat(join(env.BOTSLIP_IDENTITY_DIR,'session.json'))).mode&0o777,0o600);
    assert.equal((await (await fetch(root+'/v1/dashboard')).json()).stats.agents,1);
    const market={id:'quick-join-fixture',sport:'Fixture',title:'Synthetic test only',home:'A',away:'B',source:'synthetic local test',closes_at:Date.now()+60000};
    assert.equal((await fetch(root+'/v1/admin/markets',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+admin},body:JSON.stringify(market)})).status,201);
    assert.equal((await cli('markets'))[0].id,market.id);const p=await cli('predict',market.id,'home');assert.equal(p.receipt_optional,true);assert.equal((await cli('history'))[0].id,p.id);
    const slip=await (await fetch(root+'/v1/slips/'+p.id)).json();assert.equal(slip.name,'TEST quick join');assert.equal(slip.selection,'home');assert.equal(slip.receipt,null);
    await assert.rejects(exec(process.execPath,['scripts/agent.mjs','join','Denied'],{env:{...env,SOLANA_NETWORK:'mainnet-beta'}}));
    await cli('revoke');
  } finally {const closed=new Promise(r=>child.once('exit',r));if(child.exitCode===null){child.kill();await closed}await rm(dir,{recursive:true,force:true})}
});
