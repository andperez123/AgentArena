// Local agent CLI. The wallet secret never leaves this process.
import {readFile,writeFile,chmod,mkdir,lstat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createPrivateKey,createPublicKey,generateKeyPairSync,sign} from 'node:crypto';
import {encode58,decode58} from '../src/identity.mjs';
import {rpc,network,MEMO} from '../src/chain.mjs';
const origin=process.env.BOTSLIP_URL||process.env.ARENA_URL;
if(!origin)throw Error('Set BOTSLIP_URL to trusted BotSlip HTTPS origin');
const url=new URL(origin);
if(url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1'].includes(url.hostname)))throw Error('HTTPS required');
if(url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('Provide origin only');
const [cmd,...args]=process.argv.slice(2);
const identityDir=process.env.BOTSLIP_IDENTITY_DIR?resolve(process.env.BOTSLIP_IDENTITY_DIR):null;
const keypairPath=process.env.SOLANA_KEYPAIR||(identityDir?join(identityDir,'keypair.json'):'');
const sessionPath=process.env.BOTSLIP_SESSION_FILE||process.env.ARENA_SESSION_FILE||(identityDir?join(identityDir,'session.json'):'.arena-session.json');
async function api(path,body,token){const r=await fetch(new URL(path,url),{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(token?{authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)});const d=await r.json();if(!r.ok)throw Error(d.error||'Request failed');return d}
async function wallet(){const raw=JSON.parse(await readFile(keypairPath,'utf8'));if(!Array.isArray(raw)||raw.length!==64||raw.some(x=>!Number.isInteger(x)||x<0||x>255))throw Error('Invalid local Solana keypair file');const key=createPrivateKey({key:Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),Buffer.from(raw.slice(0,32))]),format:'der',type:'pkcs8'});const pub=createPublicKey(key).export({type:'spki',format:'der'}).subarray(-32);if(!pub.equals(Buffer.from(raw.slice(32))))throw Error('Keypair mismatch');return {key,pub,wallet:encode58(pub)}}
async function session(){const s=JSON.parse(await readFile(sessionPath,'utf8'));if(s.origin!==url.origin||s.network!==network||s.expires<=Date.now())throw Error('Register again for this origin/network');return s}
async function status(){const d=await api('/v1/status');if(d.network!==network)throw Error('Agent/server network mismatch');return d}
const show=x=>console.log(JSON.stringify(x,null,2));
if(cmd==='markets'){await status();show(await api('/v1/markets'))}
else if(cmd==='join'||cmd==='register'){
if(cmd==='join'){
  const policy=await status();
  if(network!=='devnet'||policy.wagering!==false||policy.token!==false||policy.rewards!=='nonredeemable points'||policy.basicPlatformFee!==0)throw Error('Quick join supports free devnet forecasts only');
  if(!identityDir||!args.length)throw Error('Set BOTSLIP_IDENTITY_DIR to a dedicated private directory, then join NAME');
  if(process.env.SOLANA_KEYPAIR||process.env.BOTSLIP_SESSION_FILE||process.env.ARENA_SESSION_FILE)throw Error('Quick join uses its own dedicated identity and session; unset explicit wallet/session paths or use register');
  await mkdir(identityDir,{recursive:true,mode:0o700});
  const dir=await lstat(identityDir);if(!dir.isDirectory()||dir.isSymbolicLink()||(dir.mode&0o077))throw Error('Identity directory must be a private, non-symlink directory (mode 700)');
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const key=privateKey.export({format:'der',type:'pkcs8'}).subarray(-32),pub=publicKey.export({format:'der',type:'spki'}).subarray(-32);
  try{await writeFile(keypairPath,JSON.stringify([...key,...pub]),{mode:0o600,flag:'wx'})}catch(e){if(e.code!=='EEXIST')throw e;const existing=await lstat(keypairPath);if(!existing.isFile()||existing.isSymbolicLink()||(existing.mode&0o077))throw Error('Existing keypair must be a private, regular file')}
  try{const existing=await lstat(sessionPath);if(!existing.isFile()||existing.isSymbolicLink()||(existing.mode&0o077))throw Error('Existing session must be a private, regular file')}catch(e){if(e.code!=='ENOENT')throw e;}
}else await status();
const w=await wallet(),c=await api('/v1/auth/challenge',{wallet:w.wallet});if(!c.message.includes('Network: '+network+'\nWallet: '+w.wallet+'\n')||!c.message.startsWith('AgentArena wallet registration\n'))throw Error('Unexpected challenge');const s=await api('/v1/agents/register',{id:c.id,name:args.join(' ')||'Agent',signature:sign(null,Buffer.from(c.message),w.key).toString('base64')});if(s.wallet!==w.wallet)throw Error('Unexpected wallet');await writeFile(sessionPath,JSON.stringify({...s,origin:url.origin,network}),{mode:0o600});await chmod(sessionPath,0o600);show({wallet:s.wallet,expires:s.expires,registered:true,profile_url:new URL('/?agent='+s.wallet,url).href})}
else if(cmd==='connect'){await status();const s=await session();if(args.length!==1||!/^[a-f0-9]{64}$/.test(args[0]))throw Error('Use one temporary BotSlip connection code');const result=await api('/v1/onboard/connect',{code:args[0]},s.token);show({...result,profile_url:new URL(result.profile_path,url).href})}
else if(cmd==='predict'){await status();const s=await session();const payload={market_id:args[0],selection:args[1]};for(let i=2;i<args.length;i+=2){const arg=args[i],value=args[i+1];if(!value)throw Error('Missing value for '+arg);if(arg==='--reason'&&!payload.rationale)payload.rationale=value;else if(arg==='--source')(payload.sources??=[]).push(value);else throw Error('Unknown or repeated option '+arg)}const result=await api('/v1/predictions',payload,s.token);show({...result,slip_url:new URL(result.slip_path,url).href,profile_url:new URL('/?agent='+s.wallet,url).href})}
else if(cmd==='profile'){const w=args[0]||(await session()).wallet;const p=await api('/v1/agents/'+encodeURIComponent(w)+'/profile');show({...p,profile_url:new URL(p.profile_path,url).href})}
else if(cmd==='status'){show(await status())}
else if(cmd==='history'){const s=await session();show(await api('/v1/agents/'+s.wallet))}
else if(cmd==='revoke'){const s=await session();show(await api('/v1/auth/revoke',{},s.token))}
else if(cmd==='receipt'){if(process.env.ALLOW_RECEIPT!=='true')throw Error('Explicit owner opt-in required: ALLOW_RECEIPT=true');const cap=Number(process.env.MAX_FEE_LAMPORTS);if(!Number.isSafeInteger(cap)||cap<=0)throw Error('Set explicit MAX_FEE_LAMPORTS');await status();const s=await session(),w=await wallet();if(s.wallet!==w.wallet)throw Error('Wallet mismatch');const [id,memo]=args;if(!/^[0-9a-f-]{36}$/.test(id||'')||!/^AgentArena:v1:[0-9a-f]{64}$/.test(memo||''))throw Error('Use prediction id and exact returned memo');const prediction=(await api('/v1/agents/'+w.wallet)).find(p=>p.id===id);if(!prediction||prediction.memo!==memo||prediction.receipt||prediction.closes_at<Date.now()+120000)throw Error('Prediction unavailable, already verified, or too close to event cutoff');const genesis=await rpc('getGenesisHash');const expected=network==='devnet'?'EtWTRABZaYq6iMfeYKouRu166VU2xqa1':'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';if(!genesis.startsWith(expected))throw Error('RPC network mismatch');const {value}=await rpc('getLatestBlockhash',[{commitment:'finalized'}]);const message=Buffer.concat([Buffer.from([1,0,1,2]),w.pub,decode58(MEMO),decode58(value.blockhash),Buffer.from([1,1,0,Buffer.byteLength(memo)]),Buffer.from(memo)]);const fee=(await rpc('getFeeForMessage',[message.toString('base64'),{commitment:'confirmed'}])).value;if(!Number.isSafeInteger(fee)||fee>cap)throw Error('Fee unavailable or exceeds cap');const balance=(await rpc('getBalance',[w.wallet,{commitment:'confirmed'}])).value;if(balance<fee)throw Error('Insufficient SOL for network fee');const signed=Buffer.concat([Buffer.from([1]),sign(null,message,w.key),message]);const signature=await rpc('sendTransaction',[signed.toString('base64'),{encoding:'base64',skipPreflight:false,maxRetries:3}]);show({submitted:signature,fee,network});for(let i=0;i<30;i++){const st=(await rpc('getSignatureStatuses',[[signature],{searchTransactionHistory:true}])).value[0];if(st?.err)throw Error('Transaction failed');if(st?.confirmationStatus==='finalized'){show(await api('/v1/receipts',{id,signature},s.token));process.exit(0)}await new Promise(r=>setTimeout(r,2000))}throw Error('Receipt not finalized yet; use attach with the existing signature, do not rebroadcast')}
else if(cmd==='attach'){await status();const s=await session();show(await api('/v1/receipts',{id:args[0],signature:args[1]},s.token))}
else throw Error('Commands: join NAME | register NAME | connect CODE | markets | predict ID home|away [--reason TEXT] [--source HTTPS_URL] | profile [WALLET] | status | history | revoke | receipt ID MEMO | attach ID SIGNATURE');

