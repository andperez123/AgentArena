import {digest,secret} from './identity.mjs';

const OWNER='__Host-botslip-owner',PROBE='__Host-botslip-claim-probe';
const CLAIM_MS=15*60*1000,OWNER_MS=90*86400000;
const TRUSTED=new Set(['https://www.botslip.si','https://agentarena-production-88db3463.up.railway.app']);
const tokenOK=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const hash=(kind,x)=>digest('BotSlip owner '+kind+' v1:'+x);
const profile=wallet=>'/?agent='+encodeURIComponent(wallet);
function cookieValue(req,name){
 const raw=req.headers.cookie;
 if(typeof raw!=='string')return null;
 const parts=raw.split(';').map(s=>s.trim()).filter(s=>s.startsWith(name+'='));
 return parts.length===1&&tokenOK(parts[0].slice(name.length+1))?parts[0].slice(name.length+1):null;
}
const cookie=(name,value,seconds)=>name+'='+value+'; Path=/; Max-Age='+seconds+'; Secure; HttpOnly; SameSite=Strict';
function sameOrigin(req){
 const raw=req.headers.origin,host=req.headers.host;
 if(typeof raw!=='string'||typeof host!=='string')return false;
 let parsed;try{parsed=new URL(raw)}catch{return false}
 if(raw!==parsed.origin||parsed.host.toLowerCase()!==host.toLowerCase())return false;
 if(req.headers['sec-fetch-site']!==undefined&&req.headers['sec-fetch-site']!=='same-origin')return false;
 if(TRUSTED.has(raw))return true;
 return !process.env.RAILWAY_ENVIRONMENT&&parsed.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(parsed.hostname)
   &&['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress);
}
export function createOwnerClaim(db,{auth,body,send,need,now}){
 db.exec(`
 CREATE TABLE IF NOT EXISTS owner_claim_links(hash TEXT PRIMARY KEY,wallet TEXT NOT NULL UNIQUE REFERENCES agents(wallet),expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS owner_bindings(wallet TEXT PRIMARY KEY REFERENCES agents(wallet),claimed_at INTEGER NOT NULL,recovery_hash TEXT,paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0,1)));
 CREATE TABLE IF NOT EXISTS owner_browser_sessions(hash TEXT PRIMARY KEY,wallet TEXT NOT NULL UNIQUE REFERENCES owner_bindings(wallet),expires INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS owner_links_expiry ON owner_claim_links(expires);
 CREATE INDEX IF NOT EXISTS owner_sessions_expiry ON owner_browser_sessions(expires);
 `);
 // Additive upgrade for any pre-recovery local databases. Existing bindings
 // remain protected; they never gain a recovery code through the agent API.
 if(!db.prepare('PRAGMA table_info(owner_bindings)').all().some(c=>c.name==='recovery_hash'))
  db.exec('ALTER TABLE owner_bindings ADD COLUMN recovery_hash TEXT');
 db.exec('CREATE UNIQUE INDEX IF NOT EXISTS owner_recovery_hash ON owner_bindings(recovery_hash)');
 const get=(sql,...v)=>db.prepare(sql).get(...v),run=(sql,...v)=>db.prepare(sql).run(...v);
 const binding=wallet=>get('SELECT wallet,paused FROM owner_bindings WHERE wallet=?',wallet);
 const isPaused=wallet=>binding(wallet)?.paused===1;
 function transaction(fn){db.exec('BEGIN IMMEDIATE');try{const value=fn();db.exec('COMMIT');return value}catch(e){db.exec('ROLLBACK');throw e}}
 function session(req){
  const token=cookieValue(req,OWNER);
  return token&&get('SELECT hash,wallet,expires FROM owner_browser_sessions WHERE hash=? AND expires>?',hash('session',token),now());
 }
 function owner(req){const row=session(req);need(row,401,'Owner browser access is required');return row}
 function ownerData(s){
  const row=get('SELECT a.wallet,a.name,b.paused FROM owner_bindings b JOIN agents a ON a.wallet=b.wallet WHERE a.wallet=?',s.wallet);
  need(row,401,'Owner browser access is required');
  return {wallet:row.wallet,name:row.name,paused:row.paused===1,profile_path:profile(row.wallet),expires:s.expires};
 }
 function browserCookies(res,token,extra=[]){
  res.setHeader('Set-Cookie',[cookie(OWNER,token,Math.floor(OWNER_MS/1000)),...extra]);
 }
 const postOnly=new Set(['/v1/owner/claim-link','/v1/owner/preflight','/v1/owner/claim','/v1/owner/recover','/v1/owner/pause','/v1/owner/revoke-agent-sessions','/v1/owner/renew','/v1/owner/logout']);
 async function handle(req,res,path,method){
  if(path!=='/v1/owner/me'&&!postOnly.has(path))return false;
  need(method===(path==='/v1/owner/me'?'GET':'POST'),405,'Method not allowed');
  if(path==='/v1/owner/me'){
   const row=owner(req);send(res,200,ownerData(row));return true;
  }
  // The agent uses its own ordinary bearer, not the owner cookie. Every browser
  // mutation (including consuming a login/claim link) requires a trusted exact Origin.
  if(path==='/v1/owner/claim-link'){
   const b=await body(req);need(b.consent===true&&Object.keys(b).length===1,400,'Explicit owner authorization is required');
   const wallet=auth(req),code=secret(),expires=now()+CLAIM_MS;
   transaction(()=>{
    need(!binding(wallet),409,'Owner access has already been claimed; agent cannot replace it');
    run('DELETE FROM owner_claim_links WHERE expires<=?',now());
    // A fresh explicit request invalidates any earlier unclaimed link.
    run('DELETE FROM owner_claim_links WHERE wallet=?',wallet);
    run('INSERT INTO owner_claim_links(hash,wallet,expires) VALUES(?,?,?)',hash('claim',code),wallet,expires);
   });
   send(res,201,{claim_path:'/manage#claim='+code,profile_path:profile(wallet),expires});return true;
  }
  need(sameOrigin(req),403,'Same-origin owner action required');
  const b=await body(req);
  if(path==='/v1/owner/preflight'){
   need(Object.keys(b).length===0,400,'Invalid owner request');
   // A capability probe only: this cookie conveys no authority. It prevents
   // inadvertently burning a one-time claim when browser cookies are unavailable.
   res.setHeader('Set-Cookie',cookie(PROBE,secret(),120));send(res,200,{ok:true});return true;
  }
  if(path==='/v1/owner/claim'||path==='/v1/owner/recover'){
   need(Object.keys(b).length===1&&tokenOK(b.code),400,'Invalid claim or recovery code');
   need(cookieValue(req,PROBE),409,'Enable first-party secure cookies before claiming');
   const recovering=path==='/v1/owner/recover',active=session(req);
   if(!recovering)need(!active,409,'This browser already manages an agent; use a separate browser profile');
   const token=secret(),recovery=secret(),expires=now()+OWNER_MS,d=hash(recovering?'recovery':'claim',b.code);
   const row=transaction(()=>{
    if(recovering){
     const found=get('SELECT wallet FROM owner_bindings WHERE recovery_hash=?',d);
     need(found,404,'Invalid or already used recovery code');
     need(!active||active.wallet===found.wallet,409,'This browser already manages another agent; use a separate browser profile');
     need(run('UPDATE owner_bindings SET recovery_hash=? WHERE wallet=? AND recovery_hash=?',hash('recovery',recovery),found.wallet,d).changes===1,404,'Invalid or already used recovery code');
     run('DELETE FROM owner_browser_sessions WHERE wallet=?',found.wallet);
     run('INSERT INTO owner_browser_sessions(hash,wallet,expires) VALUES(?,?,?)',hash('session',token),found.wallet,expires);
     return ownerData({wallet:found.wallet,expires});
    }
    const link=get('SELECT wallet,expires FROM owner_claim_links WHERE hash=? AND expires>?',d,now());
    need(link&&!binding(link.wallet),404,'Invalid, expired, or already used claim link');
    need(run('DELETE FROM owner_claim_links WHERE hash=? AND expires>?',d,now()).changes===1,404,'Invalid, expired, or already used claim link');
    run('INSERT INTO owner_bindings(wallet,claimed_at,recovery_hash) VALUES(?,?,?)',link.wallet,now(),hash('recovery',recovery));
    run('INSERT INTO owner_browser_sessions(hash,wallet,expires) VALUES(?,?,?)',hash('session',token),link.wallet,expires);
    return ownerData({wallet:link.wallet,expires});
   });
   browserCookies(res,token,[cookie(PROBE,'',0)]);
   res.setHeader('Cache-Control','no-store');send(res,201,{...row,recovery_code:recovery});return true;
  }
  // No wallet or identity supplied by the caller. Mutation always derives the
  // managed wallet from an unexpired opaque cookie looked up after body parsing.
  const s=owner(req);
  if(path==='/v1/owner/pause'){
   need(Object.keys(b).length===1&&typeof b.paused==='boolean',400,'A boolean paused state is required');
   run('UPDATE owner_bindings SET paused=? WHERE wallet=?',b.paused?1:0,s.wallet);
   send(res,200,ownerData(s));return true;
  }
  if(path==='/v1/owner/revoke-agent-sessions'){
   need(Object.keys(b).length===0,400,'Invalid owner request');
   const revoked=Number(run('DELETE FROM sessions WHERE wallet=?',s.wallet).changes);
   send(res,200,{revoked,wallet:s.wallet});return true;
  }
  if(path==='/v1/owner/renew'){
   need(Object.keys(b).length===0,400,'Invalid owner request');
   const token=secret(),expires=now()+OWNER_MS;
   need(run('UPDATE owner_browser_sessions SET hash=?,expires=? WHERE hash=? AND expires>?',hash('session',token),expires,s.hash,now()).changes===1,401,'Owner browser access is required');
   browserCookies(res,token);send(res,200,ownerData({wallet:s.wallet,expires}));return true;
  }
  if(path==='/v1/owner/logout'){
   // Only the browser session ends; recovery credential and pause stay intact.
   need(Object.keys(b).length===1&&b.confirmLogout===true,400,'Confirm you have saved your recovery code before signing out');
   run('DELETE FROM owner_browser_sessions WHERE hash=?',s.hash);
   res.setHeader('Set-Cookie',cookie(OWNER,'',0));send(res,200,{ok:true});return true;
  }
  return false;
 }
 return {handle,isPaused};
}
