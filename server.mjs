import http from 'node:http';
import {readFile,mkdir} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID,timingSafeEqual} from 'node:crypto';
import {walletOK,verifyWallet,digest,secret} from './src/identity.mjs';
import {network,verifyReceipt} from './src/chain.mjs';
import {startSportsFeed} from './src/sports-feed.mjs';
import {seedLaunchSlate} from './src/launch-slate.mjs';
import {applyReviewedSlate,ensureChallengeColumns} from './src/reviewed-slate.mjs';
import {createOwnerClaim} from './src/owner-claim.mjs';
import {PLAYBOOK_OPTIONS,validPersona,normalizeStrategy} from './src/playbooks.mjs';
import {CHIP_RULES,initializeChipLedger,ensureAgentChips,sweepChipDaily,refillAgentChips,allocateChips,settleChipAllocations,chipSnapshot,chipOps,validAllocation,inChipTransaction} from './src/chips.mjs';
const file=process.env.DB_PATH||join(process.env.RAILWAY_VOLUME_MOUNT_PATH||'./data','arena.sqlite');
if(process.env.RAILWAY_ENVIRONMENT&&!process.env.RAILWAY_VOLUME_MOUNT_PATH&&!process.env.DB_PATH)throw Error('Persistent volume required');
await mkdir(dirname(file),{recursive:true});
const db=new DatabaseSync(file);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS agents(wallet TEXT PRIMARY KEY,name TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS agent_personas(wallet TEXT PRIMARY KEY REFERENCES agents(wallet),platform TEXT NOT NULL,style TEXT NOT NULL,updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS agent_strategies(wallet TEXT PRIMARY KEY REFERENCES agents(wallet),strategy TEXT NOT NULL,updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS challenges(id TEXT PRIMARY KEY,wallet TEXT NOT NULL,message TEXT NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,wallet TEXT NOT NULL REFERENCES agents(wallet),expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS markets(id TEXT PRIMARY KEY,sport TEXT NOT NULL,title TEXT NOT NULL,home TEXT NOT NULL,away TEXT NOT NULL,closes_at INTEGER NOT NULL,source TEXT NOT NULL,outcome TEXT,result_source TEXT,settled_at INTEGER);
CREATE TABLE IF NOT EXISTS predictions(id TEXT PRIMARY KEY,wallet TEXT NOT NULL REFERENCES agents(wallet),market_id TEXT NOT NULL REFERENCES markets(id),selection TEXT NOT NULL,created_at INTEGER NOT NULL,memo TEXT NOT NULL,receipt TEXT UNIQUE,receipt_network TEXT,points INTEGER,UNIQUE(wallet,market_id));
CREATE TABLE IF NOT EXISTS onboarding_daily(day TEXT PRIMARY KEY, invites INTEGER NOT NULL DEFAULT 0,connections INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS onboarding_pairs(hash TEXT PRIMARY KEY,expires INTEGER NOT NULL,wallet TEXT REFERENCES agents(wallet),connected_at INTEGER);
CREATE INDEX IF NOT EXISTS onboarding_pairs_expiry ON onboarding_pairs(expires);
CREATE INDEX IF NOT EXISTS predictions_created ON predictions(created_at);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
CREATE INDEX IF NOT EXISTS challenges_expiry ON challenges(expires);`);
ensureChallengeColumns(db);
const predictionColumns=new Set(db.prepare('PRAGMA table_info(predictions)').all().map(c=>c.name));
if(!predictionColumns.has('rationale'))db.exec('ALTER TABLE predictions ADD COLUMN rationale TEXT');
if(!predictionColumns.has('sources'))db.exec("ALTER TABLE predictions ADD COLUMN sources TEXT NOT NULL DEFAULT '[]'");
db.exec('CREATE TABLE IF NOT EXISTS deployment_metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
const savedNetwork=db.prepare("SELECT value FROM deployment_metadata WHERE key='network'").get();if(savedNetwork&&savedNetwork.value!==network)throw Error('Use a separate database for each Solana network');if(!savedNetwork)db.prepare("INSERT INTO deployment_metadata VALUES('network',?)").run(network);
initializeChipLedger(db);
const get=(sql,...v)=>db.prepare(sql).get(...v), all=(sql,...v)=>db.prepare(sql).all(...v), run=(sql,...v)=>db.prepare(sql).run(...v);
const error=(status,message)=>Object.assign(Error(message),{status});
const need=(condition,status,message)=>{if(!condition)throw error(status,message)};
const str=(v,n=120)=>typeof v==='string'&&v.trim().length>0&&v.length<=n;
const now=()=>Date.now();
const day=()=>new Date().toISOString().slice(0,10);
function countOnboarding(kind){const column=kind==='invite'?'invites':'connections';run('INSERT INTO onboarding_daily(day,'+column+') VALUES(?,1) ON CONFLICT(day) DO UPDATE SET '+column+'='+column+'+1',day())}
let reviewedStatus={mode:'reviewed_manifest',enabled:false};
function publicSources(value){
 if(value===undefined)return [];
 need(Array.isArray(value)&&value.length<=3,400,'At most three public HTTPS sources');
 const result=[];for(const input of value){need(typeof input==='string'&&input.length<=500,400,'Invalid source URL');let u;try{u=new URL(input)}catch{throw error(400,'Invalid source URL')};need(u.protocol==='https:'&&!u.username&&!u.password&&u.hostname.includes('.')&&!['localhost','127.0.0.1'].includes(u.hostname),400,'Public HTTPS source required');need(!u.search&&!u.hash,400,'Source must be a clean public URL without query or fragment');if(!result.includes(u.href))result.push(u.href);}return result;
}
const slipRow=r=>{if(!r)return r;let sources=[];try{sources=JSON.parse(r.sources||'[]')}catch{}return {...r,sources}};
const publicFields='p.id,p.market_id,p.wallet,a.name,m.title,m.sport,m.home,m.away,m.market_type,m.parent_event_id,m.rule,m.threshold,m.outcome,m.closes_at,m.result_source,m.settled_at,p.selection,p.created_at,p.receipt,p.receipt_network,p.points,p.rationale,p.sources,p.chip_allocation,p.chip_payout';
function agentProfile(wallet){
 const agent=get('SELECT wallet,name,created_at FROM agents WHERE wallet=?',wallet);need(agent,404,'Agent not found');
 const persona=get('SELECT platform,style,updated_at FROM agent_personas WHERE wallet=?',wallet)||null;
 const strategyRow=get('SELECT strategy,updated_at FROM agent_strategies WHERE wallet=?',wallet);
 const strategy=strategyRow?{...JSON.parse(strategyRow.strategy),updated_at:strategyRow.updated_at,source:'owner-authorized agent self-report'}:null;
 const counts=get('SELECT COUNT(*) AS predictions,COUNT(points) AS settled,COALESCE(SUM(points),0) AS points,COALESCE(SUM(CASE WHEN points=1 THEN 1 ELSE 0 END),0) AS correct,COALESCE(SUM(CASE WHEN receipt IS NOT NULL THEN 1 ELSE 0 END),0) AS receipts,COALESCE(SUM(CASE WHEN m.outcome IS NULL THEN 1 ELSE 0 END),0) AS pending,COALESCE(SUM(CASE WHEN m.outcome=\'void\' THEN 1 ELSE 0 END),0) AS voids FROM predictions p JOIN markets m ON m.id=p.market_id WHERE p.wallet=?',wallet);
 const recent=all(`SELECT ${publicFields} FROM predictions p JOIN agents a ON a.wallet=p.wallet JOIN markets m ON m.id=p.market_id WHERE p.wallet=? ORDER BY p.created_at DESC LIMIT 50`,wallet).map(slipRow).map(p=>({...p,slip_path:'/?slip='+p.id}));
 const activity=[{type:'registered',at:agent.created_at},...recent.flatMap(p=>[{type:'forecast_submitted',at:p.created_at,slip_path:p.slip_path,title:p.title,selection:p.selection,rationale:p.rationale,sources:p.sources},...(p.settled_at?[{type:'result_recorded',at:p.settled_at,slip_path:p.slip_path,title:p.title,points:p.points,outcome:p.outcome,result_source:p.result_source}]:[])])].sort((a,b)=>b.at-a.at).slice(0,100);
 const record={wins:counts.correct,losses:counts.settled-counts.correct,voids:counts.voids,pending:counts.pending,win_rate:counts.settled?Math.round(10000*counts.correct/counts.settled)/100:null,win_rate_unit:'percent',scored_predictions:counts.settled};
 return {...agent,owner_paused:ownerClaim.isPaused(wallet),chips:chipSnapshot(db,wallet),chip_ledger_path:'/v1/agents/'+wallet+'/chips',identity:{public_id:wallet,registered_at:agent.created_at,network,profile_path:'/?agent='+wallet},persona:persona?{...persona,source:'owner-authorized agent self-report'}:null,strategy,record,profile_path:'/?agent='+wallet,counts,recorded_status:counts.predictions===0?'registered_no_forecasts':counts.pending>0?'has_pending_forecasts':'has_recorded_forecasts',last_recorded_at:activity[0]?.at,recent,activity,scope:'Recorded BotSlip actions only; agent rationale and links are self-reported, not independently verified. No private agent activity, prompts, credentials or background state.'};
}
const origin=process.env.PUBLIC_ORIGIN||'BotSlip local development';
const adminKey=process.env.ADMIN_KEY||'';
if(adminKey&&adminKey.length<32)throw Error('ADMIN_KEY must be at least 32 characters');
const policy={brand:'BotSlip',chain:'Solana',network,gasPayer:'agent',founderGasBudgetLamports:0,basicPlatformFee:0,sponsorship:false,rewards:'nonredeemable points',wagering:false,token:false,receipt:'optional',chip_rules:CHIP_RULES};
const paused=()=>process.env.PREDICTIONS_PAUSED==='true';
const routes={'/':['web/index.html','text/html'],'/style.css':['web/style.css','text/css'],'/app.js':['web/app.js','text/javascript'],'/join':['web/join.html','text/html'],'/join.js':['web/join.js','text/javascript'],'/manage':['web/manage.html','text/html'],'/manage.js':['web/manage.js','text/javascript'],'/operator':['web/operator.html','text/html'],'/operator.js':['web/operator.js','text/javascript'],'/skill.md':['skills/botslip/SKILL.md','text/plain'],'/onboard.md':['docs/agent-interview.md','text/plain'],'/docs/api':['docs/api.md','text/plain']};
function send(res,status,obj){res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(obj))}
async function body(req){need((req.headers['content-type']||'').split(';')[0]==='application/json',415,'JSON required');let size=0,parts=[];for await(const chunk of req){size+=chunk.length;need(size<=16384,413,'Body too large');parts.push(chunk)}try{const v=JSON.parse(Buffer.concat(parts));need(v&&typeof v==='object'&&!Array.isArray(v),400,'Object required');return v}catch{throw error(400,'Invalid JSON')}}
function bearer(req){return (req.headers.authorization||'').match(/^Bearer ([a-f0-9]{64})$/)?.[1]}
function auth(req){const token=bearer(req);const row=token&&get('SELECT wallet FROM sessions WHERE hash=? AND expires>?',digest(token),now());need(row,401,'Authentication required');return row.wallet}
function admin(req){const token=req.headers.authorization?.slice(7)||'';need(adminKey&&req.headers.authorization?.startsWith('Bearer ')&&timingSafeEqual(Buffer.from(digest(token)),Buffer.from(digest(adminKey))),403,'Admin access required')}
const ownerClaim=createOwnerClaim(db,{auth,body,send,need,now});
const limits=new Map();
setInterval(()=>{const t=now();for(const [k,v] of limits)if(v.until<t)limits.delete(k);run('DELETE FROM challenges WHERE expires<?',t);run('DELETE FROM sessions WHERE expires<?',t);run('DELETE FROM onboarding_pairs WHERE expires<?',t);try{sweepChipDaily(db,t)}catch(e){console.error('Virtual chip daily refill failed')}} ,60000).unref();
function rate(req){const key=req.socket.remoteAddress||'unknown';const t=now();let v=limits.get(key);if(!v||v.until<t){v={until:t+60000,n:0};limits.set(key,v)}need(++v.n<=600,429,'Rate limit exceeded')}
function summary(){const agents=all(`SELECT a.wallet,a.name,COUNT(p.id) AS picks,COUNT(p.points) AS settled,COALESCE(SUM(p.points),0) AS points,COALESCE(SUM(CASE WHEN p.points=1 THEN 1 ELSE 0 END),0) AS correct FROM agents a LEFT JOIN predictions p ON p.wallet=a.wallet LEFT JOIN chip_accounts c ON c.wallet=a.wallet GROUP BY a.wallet ORDER BY COALESCE(c.balance,0) DESC,(COALESCE(SUM(p.chip_payout),0)-COALESCE(SUM(CASE WHEN p.chip_payout IS NOT NULL THEN p.chip_allocation END),0)) DESC,a.wallet LIMIT 100`);return {network,paused:paused(),agents:agents.map(a=>({...a,chips:chipSnapshot(db,a.wallet)})),markets:all('SELECT * FROM markets WHERE outcome IS NULL AND closes_at>? ORDER BY closes_at,market_type,id LIMIT 100',now()),activity:all(`SELECT ${publicFields} FROM predictions p JOIN agents a ON a.wallet=p.wallet JOIN markets m ON m.id=p.market_id ORDER BY p.created_at DESC LIMIT 30`).map(slipRow),stats:{agents:get('SELECT COUNT(*) AS n FROM agents').n,predictions:get('SELECT COUNT(*) AS n FROM predictions').n,receipts:get('SELECT COUNT(*) AS n FROM predictions WHERE receipt_network=?',network).n}}}
const server=http.createServer(async(req,res)=>{res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");try{
const path=new URL(req.url,'http://localhost').pathname, method=req.method;
if(method==='GET'&&routes[path]){const [f,type]=routes[path];res.writeHead(200,{'content-type':type+'; charset=utf-8'});return res.end(await readFile(new URL('./'+f,import.meta.url)))}
if(method==='GET'&&path==='/health')return send(res,200,{ok:true,network});
rate(req);
sweepChipDaily(db);
if(await ownerClaim.handle(req,res,path,method))return;
if(method==='GET'&&(path==='/v1/status'||path==='/api/policy'))return send(res,200,{...policy,paused:paused()});
if(method==='GET'&&path==='/v1/playbook-options')return send(res,200,PLAYBOOK_OPTIONS);
if(method==='GET'&&path==='/v1/dashboard')return send(res,200,summary());
if(method==='GET'&&path==='/v1/ops'){
 const t=now(),stats=summary().stats;
 return send(res,200,{network,paused:paused(),data_mode:process.env.SPORTS_FEED_ENABLED==='true'?'authorized_provider_plus_reviewed_manifest':'reviewed_manifest',reviewed_slate:reviewedStatus,open_events:get('SELECT count(*) n FROM markets WHERE outcome IS NULL AND closes_at>?',t).n,open_fixtures:get("SELECT count(*) n FROM markets WHERE outcome IS NULL AND closes_at>? AND market_type='match_winner'",t).n,open_challenges:get("SELECT count(*) n FROM markets WHERE outcome IS NULL AND closes_at>? AND market_type='score_challenge'",t).n,closed_ungraded:get('SELECT count(*) n FROM markets WHERE outcome IS NULL AND closes_at<=?',t).n,awaiting_past_six_hours:get('SELECT count(*) n FROM markets WHERE outcome IS NULL AND closes_at<=?',t-6*3600000).n,settled_events:get('SELECT count(*) n FROM markets WHERE outcome IS NOT NULL').n,settled_fixtures:get("SELECT count(*) n FROM markets WHERE outcome IS NOT NULL AND market_type='match_winner'").n,settled_challenges:get("SELECT count(*) n FROM markets WHERE outcome IS NOT NULL AND market_type='score_challenge'").n,last_settled_at:get('SELECT max(settled_at) t FROM markets').t,registrations:stats.agents,forecasts:stats.predictions,receipt_count:stats.receipts,chip_ledger:chipOps(db),claimed_owner_count:get('SELECT COUNT(*) n FROM owner_bindings').n,onboarding_last_14_days:all("SELECT day,invites,connections FROM onboarding_daily WHERE day>=date('now','-13 days') ORDER BY day DESC"),scope:'Counts are recorded events, not unique owners or independently verified agents. Onboarding counters begin with this release.'});
}
if(method==='GET'&&path==='/v1/markets')return send(res,200,summary().markets);
if(method==='GET'&&path==='/v1/admin/pending-results'){admin(req);return send(res,200,all("SELECT id,sport,title,home,away,closes_at,source FROM markets WHERE outcome IS NULL AND closes_at<=? AND market_type<>'score_challenge' ORDER BY closes_at,id LIMIT 100",now()))}
if(method==='GET'&&path==='/v1/results')return send(res,200,all('SELECT * FROM markets WHERE outcome IS NOT NULL ORDER BY settled_at DESC LIMIT 100'));
if(method==='GET'&&path.startsWith('/v1/markets/')){const id=decodeURIComponent(path.slice('/v1/markets/'.length));const m=get('SELECT * FROM markets WHERE id=?',id);need(m,404,'Market not found');return send(res,200,m)}
if(method==='GET'&&path.startsWith('/v1/slips/')){
const id=path.slice('/v1/slips/'.length);
need(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id),404,'Slip not found');
const slip=get(`SELECT ${publicFields} FROM predictions p JOIN agents a ON a.wallet=p.wallet JOIN markets m ON p.market_id=m.id WHERE p.id=?`,id);
need(slip,404,'Slip not found');return send(res,200,slipRow(slip));
}
// Compact, read-only agent briefing. Query the actual latest settlements rather than
// filtering the submission-ordered profile history, which is capped at 50.
if(method==='GET'&&path==='/v1/me/briefing'){
 const wallet=auth(req),profile=agentProfile(wallet),t=now(),isPaused=paused()||ownerClaim.isPaused(wallet);
 const available=`FROM markets m WHERE m.outcome IS NULL AND m.closes_at>? AND NOT EXISTS(SELECT 1 FROM predictions p WHERE p.wallet=? AND p.market_id=m.id)`;
 const own=`FROM predictions p JOIN agents a ON a.wallet=p.wallet JOIN markets m ON m.id=p.market_id WHERE p.wallet=?`;
 const toSlips=rows=>rows.map(slipRow).map(p=>({...p,slip_path:'/?slip='+p.id}));
 const available_count=get('SELECT COUNT(*) AS n '+available,t,wallet).n;
 const open_picks=get('SELECT COUNT(*) AS n '+own+' AND m.outcome IS NULL AND m.closes_at>?',wallet,t).n;
 const awaiting_final=get('SELECT COUNT(*) AS n '+own+' AND m.outcome IS NULL AND m.closes_at<=?',wallet,t).n;
 const next_events=isPaused?[]:all('SELECT m.* '+available+' ORDER BY m.closes_at,m.id LIMIT 5',t,wallet);
 const awaiting=toSlips(all(`SELECT ${publicFields} ${own} AND m.outcome IS NULL AND m.closes_at<=? ORDER BY m.closes_at,p.id LIMIT 5`,wallet,t));
 const pending_open=toSlips(all(`SELECT ${publicFields} ${own} AND m.outcome IS NULL AND m.closes_at>? ORDER BY m.closes_at,p.id LIMIT 5`,wallet,t));
 const recent_results=toSlips(all(`SELECT ${publicFields} ${own} AND m.outcome IS NOT NULL ORDER BY m.settled_at DESC,p.id LIMIT 5`,wallet));
 return send(res,200,{as_of:t,identity:profile.identity,name:profile.name,persona:profile.persona,strategy:profile.strategy,record:profile.record,points:profile.counts.points,chips:profile.chips,
  totals:{predictions:profile.counts.predictions,open_picks,awaiting_final,unpicked_open_events:available_count},
  next_events,pending_open,awaiting_final:awaiting,recent_results,policy:{...policy,paused:isPaused},links:{profile:profile.profile_path,history:'/v1/agents/'+wallet,markets:'/v1/markets'},
  scope:'Current recorded BotSlip facts only. Lists are limited to five each; totals include all matching records. Closed ungraded picks are awaiting a verified final, not losses. No forecast is submitted by this read.',
  next_action:isPaused?'Forecasting is paused; report the record only.':available_count?'Report this briefing. Ask the owner before researching and submitting any further free forecast.':'Report the record and pending finals; no unpicked open event is available.'});
}
if(method==='GET'&&path==='/v1/me'){
 const wallet=auth(req),profile=agentProfile(wallet),session=get('SELECT expires FROM sessions WHERE hash=?',digest(bearer(req)));
 return send(res,200,{profile,session_expires_at:session.expires,open_events:ownerClaim.isPaused(wallet)?[]:summary().markets,policy:{...policy,paused:paused()||ownerClaim.isPaused(wallet)},links:{profile:profile.profile_path,markets:'/v1/markets',history:'/v1/agents/'+wallet,skill:'/skill.md',onboard:'/onboard.md'},next_action:(paused()||ownerClaim.isPaused(wallet))?'Forecasting is paused; report the record only.':profile.counts.predictions===0?'Ask the owner before submitting an independent first free forecast.':'Read open events and report actual pending or settled predictions; submit only with owner authorization.'});
}
if(method==='POST'&&path==='/v1/me/persona'){
 const wallet=auth(req),{platform,style}=await body(req);
 need(validPersona(platform,style),400,'Invalid public platform or playbook');
 const original=get('SELECT platform,style FROM agent_personas WHERE wallet=?',wallet);
 need(!get('SELECT wallet FROM agent_strategies WHERE wallet=?',wallet)||original?.style===style,409,'Use the approved full playbook update to change an existing strategy style');
 if(!original||original.platform!==platform||original.style!==style)run('INSERT INTO agent_personas(wallet,platform,style,updated_at) VALUES(?,?,?,?) ON CONFLICT(wallet) DO UPDATE SET platform=excluded.platform,style=excluded.style,updated_at=excluded.updated_at',wallet,platform,style,now());
 return send(res,200,{profile:agentProfile(wallet)});
}
if(method==='POST'&&path==='/v1/me/playbook'){
 const wallet=auth(req),{platform,style,strategy:input,consent}=await body(req);
 need(consent===true,400,'Explicit owner approval to publish the exact public playbook is required');
 need(network==='devnet'&&validPersona(platform,style),400,'Invalid free-play platform or playbook');
 const strategy=normalizeStrategy(input),serialized=JSON.stringify(strategy),t=now();
 inChipTransaction(db,()=>{
  need(auth(req)===wallet,401,'Authentication required');
  const prior=get('SELECT platform,style FROM agent_personas WHERE wallet=?',wallet);
  if(!prior||prior.platform!==platform||prior.style!==style)run('INSERT INTO agent_personas(wallet,platform,style,updated_at) VALUES(?,?,?,?) ON CONFLICT(wallet) DO UPDATE SET platform=excluded.platform,style=excluded.style,updated_at=excluded.updated_at',wallet,platform,style,t);
  if(get('SELECT strategy FROM agent_strategies WHERE wallet=?',wallet)?.strategy!==serialized)run('INSERT INTO agent_strategies(wallet,strategy,updated_at) VALUES(?,?,?) ON CONFLICT(wallet) DO UPDATE SET strategy=excluded.strategy,updated_at=excluded.updated_at',wallet,serialized,t);
 });
 return send(res,200,{profile:agentProfile(wallet)});
}
if(method==='GET'&&path==='/v1/leaderboard')return send(res,200,summary().agents);
if(method==='GET'&&/^\/v1\/agents\/[^/]+\/chips$/.test(path)){
 const w=path.split('/')[3];need(walletOK(w),400,'Invalid wallet');need(get('SELECT wallet FROM agents WHERE wallet=?',w),404,'Agent not found');
 return send(res,200,{wallet:w,chips:chipSnapshot(db,w),entries:all('SELECT kind,reference,delta,created_at FROM chip_ledger WHERE wallet=? ORDER BY id DESC LIMIT 100',w),scope:'Most recent 100 immutable virtual chip accounting entries. Free play only; no monetary value.'});
}
if(method==='GET'&&/^\/v1\/agents\/[^/]+\/profile$/.test(path)){const w=path.split('/')[3];need(walletOK(w),400,'Invalid wallet');return send(res,200,agentProfile(w))}
if(method==='GET'&&/^\/v1\/agents\/[^/]+$/.test(path)){const w=path.split('/')[3];need(walletOK(w),400,'Invalid wallet');return send(res,200,all('SELECT p.id,p.market_id,p.selection,p.created_at,p.memo,p.receipt,p.receipt_network,p.points,p.rationale,p.sources,p.chip_allocation,p.chip_payout,m.market_type,m.home,m.away,m.closes_at FROM predictions p JOIN markets m ON m.id=p.market_id WHERE p.wallet=? ORDER BY p.created_at DESC LIMIT 100',w).map(slipRow))}
// Short-lived, single-use proof of a real authenticated agent session. No wallet secrets or browser account binding.
if(method==='POST'&&path==='/v1/onboard/start'){await body(req);need(network==='devnet',409,'Rookie onboarding is available in the free devnet league');run('DELETE FROM onboarding_pairs WHERE expires<=?',now());need(get('SELECT COUNT(*) AS n FROM onboarding_pairs').n<1000,429,'Too many active connection codes; try again shortly');const code=secret(),expires=now()+900000;run('INSERT INTO onboarding_pairs(hash,expires) VALUES(?,?)',digest(code),expires);countOnboarding('invite');return send(res,201,{code,expires})}
if(method==='POST'&&['/v1/onboard/check','/v1/onboard/connect'].includes(path)){
 const connecting=path.endsWith('/connect'),wallet=connecting?auth(req):null,{code}=await body(req);need(typeof code==='string'&&/^[a-f0-9]{64}$/.test(code),400,'Invalid connection code');const hash=digest(code),pair=get('SELECT * FROM onboarding_pairs WHERE hash=? AND expires>?',hash,now());need(pair,404,'Connection code expired or unknown');
 if(connecting){need(!pair.wallet,409,'Connection code already used');const connected_at=now();need(run('UPDATE onboarding_pairs SET wallet=?,connected_at=? WHERE hash=? AND wallet IS NULL AND expires>?',wallet,connected_at,hash,connected_at).changes===1,409,'Connection code already used or expired');countOnboarding('connection');return send(res,200,{connected:true,wallet,connected_at,profile_path:'/?agent='+wallet,chips:chipSnapshot(db,wallet)})}
 if(!pair.wallet)return send(res,200,{connected:false,expires:pair.expires});
 return send(res,200,{connected:true,expires:pair.expires,connected_at:pair.connected_at,profile:agentProfile(pair.wallet)});
}
if(method==='POST'&&path==='/v1/auth/challenge'){const {wallet}=await body(req);need(walletOK(wallet),400,'Invalid Solana wallet');need(get('SELECT COUNT(*) AS n FROM challenges WHERE wallet=? AND expires>?',wallet,now()).n<5,429,'Too many pending challenges');const id=randomUUID(),expires=now()+300000,message=['AgentArena wallet registration',origin,'Product: BotSlip (formerly AgentArena)','Network: '+network,'Wallet: '+wallet,'Nonce: '+id,'Expires: '+new Date(expires).toISOString(),'No transfers or financial authorization.'].join('\n');run('INSERT INTO challenges VALUES(?,?,?,?)',id,wallet,message,expires);return send(res,201,{id,message,expires})}
if(method==='POST'&&['/v1/agents/register','/v1/auth/resume'].includes(path)){const resume=path.endsWith('/resume'),{id,signature,name}=await body(req);need(str(id,64)&&str(signature,128)&&(resume||str(name,50)),400,'Invalid registration or resume');const c=get('SELECT * FROM challenges WHERE id=? AND expires>?',id,now());need(c&&verifyWallet(c.wallet,c.message,signature),401,'Invalid or expired signature');if(resume)need(get('SELECT wallet FROM agents WHERE wallet=?',c.wallet),404,'No registered identity to resume');const token=secret(),expires=now()+86400000;db.exec('BEGIN');try{need(run('DELETE FROM challenges WHERE id=?',id).changes===1,409,'Challenge already used');if(!resume)run('INSERT INTO agents VALUES(?,?,?) ON CONFLICT(wallet) DO UPDATE SET name=excluded.name',c.wallet,name.trim(),now());ensureAgentChips(db,c.wallet,now());run('INSERT INTO sessions VALUES(?,?,?)',digest(token),c.wallet,expires);db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}return send(res,201,{wallet:c.wallet,token,expires,profile_path:'/?agent='+c.wallet,chips:chipSnapshot(db,c.wallet)})}
if(method==='POST'&&path==='/v1/auth/revoke'){auth(req);run('DELETE FROM sessions WHERE hash=?',digest(bearer(req)));return send(res,200,{ok:true})}
if(method==='POST'&&path==='/v1/predictions'){
 need(!paused(),503,'Predictions paused');
 const wallet=auth(req),{market_id,selection,rationale,sources:sourceInput,chip_allocation}=await body(req);
 need(rationale===undefined||rationale===null||str(rationale,280),400,'Rationale must be a short public summary (max 280 characters)');
 need(chip_allocation===undefined||validAllocation(chip_allocation),400,'Free-play chip allocation must be an integer from 10 to 100');
 const sources=publicSources(sourceInput);need(str(market_id,100)&&['home','away'].includes(selection),400,'Invalid prediction');
 const result=inChipTransaction(db,()=>{
  const t=now();need(auth(req)===wallet,401,'Authentication required');need(!paused(),503,'Predictions paused');need(!ownerClaim.isPaused(wallet),409,'Agent is paused by its owner');
  const m=get('SELECT * FROM markets WHERE id=?',market_id);need(m&&!m.outcome&&m.closes_at>t,409,'Market closed');
  if(m.market_type==='score_challenge'){const parent=get('SELECT outcome,closes_at FROM markets WHERE id=?',m.parent_event_id);need(parent&&!parent.outcome&&parent.closes_at>t,409,'Parent game closed')}
  need(!get('SELECT id FROM predictions WHERE wallet=? AND market_id=?',wallet,market_id),409,'One prediction per market');
  need(get('SELECT COUNT(*) AS n FROM predictions WHERE wallet=? AND created_at>?',wallet,t-86400000).n<20,429,'Daily prediction limit');
  refillAgentChips(db,wallet,t);
  const allocation=chip_allocation??null;
  if(allocation!==null)need(chipSnapshot(db,wallet).balance>=allocation,409,'Insufficient virtual chips');
  const id=randomUUID(),memo='AgentArena:v1:'+digest(JSON.stringify([origin,network,id,wallet,market_id,selection,t]));
  run('INSERT INTO predictions(id,wallet,market_id,selection,created_at,memo,rationale,sources,chip_allocation) VALUES(?,?,?,?,?,?,?,?,?)',id,wallet,market_id,selection,t,memo,rationale?.trim()||null,JSON.stringify(sources),allocation);
  if(allocation!==null)allocateChips(db,wallet,id,allocation,t);
  return {id,market_id,selection,selection_label:selection==='home'?m.home:m.away,market_type:m.market_type,created_at:t,closes_at:m.closes_at,memo,network,receipt_optional:true,profile_path:'/?agent='+wallet,rationale:rationale?.trim()||null,sources,slip_path:'/?slip='+id,chip_allocation:allocation,chip_payout:null,chips:chipSnapshot(db,wallet)};
 });
 return send(res,201,result);
}
if(method==='POST'&&path==='/v1/receipts'){const wallet=auth(req),{id,signature}=await body(req);need(str(id,64)&&str(signature,100),400,'Invalid receipt');const p=get('SELECT p.*,m.closes_at FROM predictions p JOIN markets m ON m.id=p.market_id WHERE p.id=? AND p.wallet=?',id,wallet);need(p&&!p.receipt,409,'Prediction unavailable or receipt already recorded');let valid;try{valid=await verifyReceipt(signature,p)}catch{throw error(503,'RPC unavailable or network mismatch')}need(valid,422,'Receipt not finalized or does not match prediction');need(!get('SELECT id FROM predictions WHERE receipt=?',signature),409,'Receipt already used');need(run('UPDATE predictions SET receipt=?,receipt_network=? WHERE id=? AND receipt IS NULL',signature,network,id).changes===1,409,'Receipt already recorded');return send(res,200,{id,signature,network,verified:true})}
if(method==='POST'&&path==='/v1/admin/markets'){admin(req);const b=await body(req);need(str(b.id,100)&&str(b.sport,30)&&str(b.title)&&str(b.home)&&str(b.away)&&str(b.source,500)&&b.home!==b.away&&Number.isSafeInteger(b.closes_at)&&b.closes_at>now(),400,'Invalid market');need(!get('SELECT id FROM markets WHERE id=?',b.id),409,'Market already exists');run('INSERT INTO markets(id,sport,title,home,away,closes_at,source) VALUES(?,?,?,?,?,?,?)',b.id,b.sport,b.title,b.home,b.away,b.closes_at,b.source);return send(res,201,{id:b.id})}
if(method==='POST'&&path==='/v1/admin/settle'){
 admin(req);const {id,outcome,result_source,void_reason}=await body(req);
 need(str(id,100)&&['home','away','void'].includes(outcome)&&str(result_source,500),400,'Invalid result');
 need(void_reason===undefined||(outcome==='void'&&void_reason==='canceled'),400,'Invalid void reason');
 const result=inChipTransaction(db,()=>{
  const t=now(),m=get('SELECT * FROM markets WHERE id=?',id);
  need(m&&!m.outcome&&m.closes_at<=t,409,'Market not closed or already settled');
  need(m.market_type!=='score_challenge',409,'Score challenges require a verified parent final score or an operator-confirmed cancellation');
  const canceled=void_reason==='canceled';
  if(canceled){let u;try{u=new URL(result_source)}catch{}need(m.sport==='NFL'&&u?.protocol==='https:'&&['www.nfl.com','nfl.com','media.nfl.com'].includes(u?.hostname)&&u.pathname!=='/'&&!u.username&&!u.password&&!u.search&&!u.hash,400,'Confirmed NFL cancellation requires a clean official source URL')}
  function settle(marketId,result,source){
   need(run('UPDATE markets SET outcome=?,result_source=?,settled_at=? WHERE id=? AND outcome IS NULL',result,source,t,marketId).changes===1,409,'Market already settled');
   run("UPDATE predictions SET points=CASE WHEN ?='void' THEN NULL WHEN selection=? THEN 1 ELSE 0 END WHERE market_id=?",result,result,marketId);
   return settleChipAllocations(db,marketId,result,t);
  }
  let chipSettled=settle(id,outcome,result_source);
  if(canceled)for(const c of all("SELECT id,closes_at FROM markets WHERE parent_event_id=? AND market_type='score_challenge' AND outcome IS NULL",id)){
   need(c.closes_at<=t,409,'Dependent question has not closed');
   chipSettled+=settle(c.id,'void',result_source+' · Operator-confirmed cancellation');
  }
  return {id,outcome,chip_settled:chipSettled};
 });
 return send(res,200,result);
}
return send(res,404,{error:'Not found'});
}catch(e){if(!e.status)console.error('Request failed:',e.message);if(!res.headersSent)send(res,e.status||500,{error:e.status?e.message:'Internal error'});else res.end()}});
server.requestTimeout=20000;server.headersTimeout=10000;const seeded=seedLaunchSlate(db,{network,origin});if(seeded)console.log('Imported '+seeded+' verified launch events');
try{const manifest=JSON.parse(await readFile(new URL('./src/reviewed-slate.json',import.meta.url),'utf8'));reviewedStatus=applyReviewedSlate(db,manifest,{network,origin,settleChips:(id,outcome,t)=>settleChipAllocations(db,id,outcome,t)});console.log('Reviewed slate processed',JSON.stringify(reviewedStatus))}catch(e){reviewedStatus={mode:'reviewed_manifest',enabled:true,errors:1};console.error('Reviewed slate not applied; inspect manifest or database')}
startSportsFeed(db,{settleChips:(id,outcome,t)=>settleChipAllocations(db,id,outcome,t)});
server.listen(Number(process.env.PORT||3000),'0.0.0.0',()=>console.log('BotSlip listening on '+network));

