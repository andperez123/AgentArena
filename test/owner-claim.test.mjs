import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {digest} from '../src/identity.mjs';
import {createOwnerClaim} from '../src/owner-claim.mjs';

const ORIGIN='https://www.botslip.si',HOST='www.botslip.si',A='agent-A',B='agent-B';
function fixture(){
 let time=1000000;
 const db=new DatabaseSync(':memory:');db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE agents(wallet TEXT PRIMARY KEY,name TEXT NOT NULL,created_at INTEGER NOT NULL);
 CREATE TABLE sessions(hash TEXT PRIMARY KEY,wallet TEXT NOT NULL REFERENCES agents(wallet),expires INTEGER NOT NULL);
 `);
 db.prepare('INSERT INTO agents VALUES(?,?,?)').run(A,'First agent',time);
 db.prepare('INSERT INTO agents VALUES(?,?,?)').run(B,'Other agent',time);
 for(const [wallet,token] of [[A,'token-a'],[A,'token-a-second'],[B,'token-b']])
  db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(token),wallet,1e15);
 const need=(v,status,message)=>{if(!v)throw Object.assign(Error(message),{status})};
 const auth=req=>{const t=String(req.headers.authorization||'').replace(/^Bearer /,'');const s=db.prepare('SELECT wallet FROM sessions WHERE hash=? AND expires>?').get(digest(t),time);need(s,401,'Authentication required');return s.wallet};
 const deps={auth,body:async req=>req.data,send:(res,status,data)=>{res.status=status;res.data=data},need,now:()=>time};
 const helper=createOwnerClaim(db,deps);
 async function req(path,data,opts={}){
  const res={headers:{},setHeader(k,v){this.headers[k]=v}};
  const request={headers:{origin:ORIGIN,host:HOST,...opts.headers,...(opts.bearer?{authorization:'Bearer '+opts.bearer}:{}),...(opts.cookie?{cookie:opts.cookie}:{})},data, socket:{remoteAddress:'10.0.0.4'}};
  try{res.handled=await helper.handle(request,res,path,data===undefined?'GET':'POST')}
  catch(e){res.status=e.status;res.data={error:e.message};if(!e.status)throw e}
  return res;
 }
 const issue=(token='token-a')=>req('/v1/owner/claim-link',{consent:true},{bearer:token});
 const toCode=claim=>claim.data.claim_path.split('#claim=')[1];
 const setCookies=response=>[response.headers['Set-Cookie']].flat().map(c=>c.split(';')[0]);
 async function probe(){const res=await req('/v1/owner/preflight',{});assert.equal(res.status,200);return setCookies(res)[0]}
 async function claim(code,extraCookie=''){return req('/v1/owner/claim',{code},{cookie:[await probe(),extraCookie].filter(Boolean).join('; ')})}
 return {db,helper,req,issue,toCode,setCookies,probe,claim,advance:n=>{time+=n}};
}

test('private claim consumption is unique, hashed, and issues only a separate secure browser cookie',async()=>{
 const f=fixture();try{
 const noAuth=await f.req('/v1/owner/claim-link',{consent:true});assert.equal(noAuth.status,401);
 assert.equal((await f.req('/v1/owner/claim-link',{consent:false},{bearer:'token-a'})).status,400);
 const first=await f.issue();assert.equal(first.status,201);
 assert.match(first.data.claim_path,/^\/manage#claim=[a-f\d]{64}$/);assert.equal(first.data.profile_path,'/?agent=agent-A');
 const code=f.toCode(first);
 assert.notEqual(f.db.prepare('SELECT hash FROM owner_claim_links').get().hash,code);
 const second=await f.issue();assert.equal(second.status,201);assert.notEqual(f.toCode(second),code);
 assert.equal((await f.claim(code)).status,404);
 assert.equal((await f.req('/v1/owner/claim',{code:f.toCode(second)})).status,409);
 const result=await f.claim(f.toCode(second));assert.equal(result.status,201);
 assert.deepEqual(Object.keys(result.data).sort(),['expires','name','paused','profile_path','recovery_code','wallet']);
 assert.equal(result.data.wallet,A);
 assert.match(result.data.recovery_code,/^[a-f0-9]{64}$/);
 assert.notEqual(f.db.prepare('SELECT recovery_hash FROM owner_bindings').get().recovery_hash,result.data.recovery_code);
 assert.ok(!JSON.stringify(first.data).includes(result.data.recovery_code));
 const header=result.headers['Set-Cookie'][0],cookie=f.setCookies(result)[0];
 assert.match(header,/^__Host-botslip-owner=[a-f\d]{64}; Path=\/; Max-Age=7776000; Secure; HttpOnly; SameSite=Strict$/);
 assert.ok(!header.includes('Domain='));
 const token=cookie.split('=')[1];assert.notEqual(f.db.prepare('SELECT hash FROM owner_browser_sessions').get().hash,token);
 assert.ok(!JSON.stringify(result.data).includes(token));
 assert.equal((await f.claim(f.toCode(second))).status,404);
 assert.equal((await f.issue()).status,409);
 assert.equal((await f.req('/v1/owner/me',undefined,{bearer:'token-a'})).status,401);
 assert.equal((await f.req('/v1/owner/me',undefined,{cookie})).data.wallet,A);
 const other=await f.issue('token-b');assert.equal(other.status,201);
 assert.equal((await f.claim(f.toCode(other),cookie)).status,409);
 // Rejection didn't consume other agent's link or replace this browser.
 assert.equal((await f.req('/v1/owner/me',undefined,{cookie})).data.wallet,A);
 assert.equal((await f.claim(f.toCode(other))).status,201);
 }finally{f.db.close()}
});

test('claim expiration, CSRF, invalid probe and host mismatches do not consume a valid link',async()=>{
 const f=fixture();try{
 const old=await f.issue();f.advance(15*60*1000);
 assert.equal((await f.claim(f.toCode(old))).status,404);
 const current=await f.issue(),code=f.toCode(current),probe=await f.probe();
 for(const headers of [{origin:'https://evil.example'},{origin:'https://botslip.si'},{origin:undefined},{host:'evil.example'},{'sec-fetch-site':'same-site'},{origin:'http://www.botslip.si'}]){
  assert.equal((await f.req('/v1/owner/claim',{code},{cookie:probe,headers})).status,403);
 }
 assert.equal((await f.req('/v1/owner/claim',{code,wallet:B},{cookie:probe})).status,400);
 assert.equal((await f.req('/v1/owner/claim',{code},{cookie:probe+'; '+probe})).status,409);
 assert.equal((await f.claim(code)).status,201);
 }finally{f.db.close()}
});

test('owner mutations are scoped, require browser cookie and exact origin; revocation affects existing agent sessions only',async()=>{
 const f=fixture();try{
 const result=await f.claim(f.toCode(await f.issue())),cookie=f.setCookies(result)[0];
 assert.equal(f.helper.isPaused(A),false);assert.equal(f.helper.isPaused(B),false);
 for(const path of ['/v1/owner/pause','/v1/owner/revoke-agent-sessions','/v1/owner/renew','/v1/owner/logout']){
  const data=path.endsWith('/pause')?{paused:true}:path.endsWith('/logout')?{confirmLogout:true}:{};
  assert.equal((await f.req(path,data,{bearer:'token-a'})).status,401);
  assert.equal((await f.req(path,data,{cookie,headers:{origin:'https://evil.example'}})).status,403);
 }
 assert.equal((await f.req('/v1/owner/pause',{paused:true,wallet:B},{cookie})).status,400);
 assert.equal((await f.req('/v1/owner/pause',{paused:'true'},{cookie})).status,400);
 assert.equal((await f.req('/v1/owner/pause',{paused:true},{cookie})).data.paused,true);
 assert.equal(f.helper.isPaused(A),true);assert.equal(f.helper.isPaused(B),false);
 assert.equal((await f.req('/v1/owner/revoke-agent-sessions',{wallet:B},{cookie})).status,400);
 assert.equal((await f.req('/v1/owner/revoke-agent-sessions',{},{cookie})).data.revoked,2);
 assert.equal(f.db.prepare('SELECT count(*) AS n FROM sessions WHERE wallet=?').get(A).n,0);
 assert.equal(f.db.prepare('SELECT count(*) AS n FROM sessions WHERE wallet=?').get(B).n,1);
 assert.equal((await f.req('/v1/owner/pause',{paused:false},{cookie})).data.paused,false);
 assert.equal(f.helper.isPaused(A),false);
 }finally{f.db.close()}
});

test('renew rotates credentials; expiry and explicit logout never let agent reclaim or silently unpause',async()=>{
 const f=fixture();try{
 let result=await f.claim(f.toCode(await f.issue())),cookie=f.setCookies(result)[0];
 const originalExpiry=result.data.expires;f.advance(1000);
 const renewed=await f.req('/v1/owner/renew',{},{cookie});
 assert.equal(renewed.status,200);assert.ok(renewed.data.expires>originalExpiry);
 const refreshed=f.setCookies(renewed)[0];assert.notEqual(cookie,refreshed);
 assert.equal((await f.req('/v1/owner/me',undefined,{cookie})).status,401);
 cookie=refreshed;
 assert.equal((await f.req('/v1/owner/logout',{},{cookie})).status,400);
 assert.equal((await f.req('/v1/owner/pause',{paused:true},{cookie})).status,200);
 const complete=await f.req('/v1/owner/logout',{confirmLogout:true},{cookie});
 assert.equal(complete.status,200);assert.match(complete.headers['Set-Cookie'],/Max-Age=0; Secure; HttpOnly; SameSite=Strict$/);
 assert.equal((await f.req('/v1/owner/me',undefined,{cookie})).status,401);
 assert.equal(f.helper.isPaused(A),true);
 assert.equal((await f.issue()).status,409);
 result=await f.claim(f.toCode(await f.issue('token-b')));cookie=f.setCookies(result)[0];
 f.advance(90*86400000);assert.equal((await f.req('/v1/owner/me',undefined,{cookie})).status,401);
 assert.equal((await f.issue('token-b')).status,409);
 }finally{f.db.close()}
});

test('owner helper exchanges JSON and Set-Cookie headers through Node HTTP response',async()=>{
 const {createServer}=await import('node:http');
 const db=new DatabaseSync(':memory:');
 db.exec('PRAGMA foreign_keys=ON; CREATE TABLE agents(wallet TEXT PRIMARY KEY,name TEXT,created_at INTEGER); CREATE TABLE sessions(hash TEXT PRIMARY KEY,wallet TEXT,expires INTEGER);');
 db.prepare('INSERT INTO agents VALUES(?,?,?)').run(A,'Agent on HTTP',Date.now());
 const need=(v,status,message)=>{if(!v)throw Object.assign(Error(message),{status})};
 const send=(res,status,obj)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(obj))};
 const body=async req=>JSON.parse((await new Promise((resolve,reject)=>{const parts=[];req.on('data',p=>parts.push(p));req.on('error',reject);req.on('end',()=>resolve(Buffer.concat(parts)))})).toString());
 const auth=req=>{need(req.headers.authorization==='Bearer local-owner-fixture',401,'Auth required');return A};
 const helper=createOwnerClaim(db,{auth,body,send,need,now:()=>Date.now()});
 const server=createServer(async(req,res)=>{try{if(!await helper.handle(req,res,new URL(req.url,'http://localhost').pathname,req.method))send(res,404,{error:'not found'})}catch(e){send(res,e.status||500,{error:e.message})}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const root='http://127.0.0.1:'+server.address().port;
 const call=async(path,data,headers={})=>{const r=await fetch(root+path,{method:data===undefined?'GET':'POST',headers:{...(data===undefined?{}:{'content-type':'application/json'}),origin:root,...headers},body:data===undefined?undefined:JSON.stringify(data)});return {status:r.status,data:await r.json(),cookies:r.headers.getSetCookie()}};
 try{
  const link=await call('/v1/owner/claim-link',{consent:true},{authorization:'Bearer local-owner-fixture'});assert.equal(link.status,201);
  const preflight=await call('/v1/owner/preflight',{});assert.equal(preflight.status,200);assert.equal(preflight.cookies.length,1);
  const claim=await call('/v1/owner/claim',{code:link.data.claim_path.split('#claim=')[1]},{cookie:preflight.cookies[0].split(';')[0]});
  assert.equal(claim.status,201);assert.equal(claim.cookies.length,2);
  const cookie=claim.cookies[0].split(';')[0];assert.match(claim.cookies[0],/; Secure; HttpOnly; SameSite=Strict/);
  assert.equal((await call('/v1/owner/me',undefined,{cookie})).data.name,'Agent on HTTP');
 }finally{await new Promise(r=>server.close(r));db.close()}
});

test('recovery is single-use, private, exact-origin, cookie-probed, and retains pause across expiry/logout',async()=>{
 const f=fixture();try{
 const a=await f.claim(f.toCode(await f.issue())),b=await f.claim(f.toCode(await f.issue('token-b')));
 const cookieA=f.setCookies(a)[0],cookieB=f.setCookies(b)[0],code=a.data.recovery_code,probe=await f.probe();
 const recover=(code,cookie='',headers={})=>f.req('/v1/owner/recover',{code},{cookie:[probe,cookie].filter(Boolean).join('; '),headers});
 assert.equal((await f.req('/v1/owner/me',undefined,{cookie:cookieA})).data.recovery_code,undefined);
 assert.equal((await f.req('/v1/owner/pause',{paused:true},{cookie:cookieA})).status,200);
 assert.equal((await recover(code,cookieB)).status,409);
 assert.equal((await recover(code,'',{origin:'https://evil.example'})).status,403);
 assert.equal((await recover('0'.repeat(64))).status,404);
 assert.equal((await f.req('/v1/owner/recover',{code})).status,409);
 assert.equal((await f.req('/v1/owner/recover',{code,wallet:B},{cookie:probe})).status,400);
 const r=await recover(code);assert.equal(r.status,201);assert.notEqual(r.data.recovery_code,code);
 const newCookie=f.setCookies(r)[0];assert.equal(r.data.wallet,A);assert.equal(r.data.paused,true);
 assert.equal((await f.req('/v1/owner/me',undefined,{cookie:cookieA})).status,401);
 assert.equal((await f.req('/v1/owner/me',undefined,{cookie:newCookie})).data.recovery_code,undefined);
 assert.equal((await f.req('/v1/owner/me',undefined,{cookie:cookieB})).data.wallet,B);
 assert.equal((await recover(code)).status,404);
 f.advance(90*86400000);assert.equal((await f.req('/v1/owner/me',undefined,{cookie:newCookie})).status,401);
 const renewed=await recover(r.data.recovery_code);assert.equal(renewed.status,201);assert.equal(renewed.data.paused,true);
 const renewedCookie=f.setCookies(renewed)[0];
 assert.equal((await f.req('/v1/owner/logout',{confirmLogout:true},{cookie:renewedCookie})).status,200);
 assert.equal((await f.req('/v1/owner/me',undefined,{cookie:renewedCookie})).status,401);
 const restored=await recover(renewed.data.recovery_code);assert.equal(restored.status,201);
 assert.equal((await f.req('/v1/owner/pause',{paused:false},{cookie:f.setCookies(restored)[0]})).status,200);
 assert.equal(f.helper.isPaused(A),false);assert.equal(f.helper.isPaused(B),false);
 }finally{f.db.close()}
});
