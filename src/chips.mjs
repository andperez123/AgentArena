// Free-play virtual accounting only. No tokens, transfers, cash or transactions.
// All mutation helpers below run within the caller's SQLite transaction.
export const CHIP_RULES=Object.freeze({starting_balance:1000,min_allocation:10,max_allocation:100,daily_refill_floor:250,reset_timezone:'UTC',cash_value:false,transferable:false,redeemable:false});
const UTC=t=>new Date(t).toISOString().slice(0,10);
const fail=(status,message)=>Object.assign(Error(message),{status});
export const validAllocation=n=>Number.isInteger(n)&&n>=CHIP_RULES.min_allocation&&n<=CHIP_RULES.max_allocation;
export function inChipTransaction(db,work){
 db.exec('BEGIN IMMEDIATE');try{const result=work();db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}
}
export function initializeChipLedger(db,t=Date.now()){
 inChipTransaction(db,()=>{
  const columns=new Set(db.prepare('PRAGMA table_info(predictions)').all().map(c=>c.name));
  if(!columns.has('chip_allocation'))db.exec("ALTER TABLE predictions ADD COLUMN chip_allocation INTEGER CHECK(chip_allocation IS NULL OR (typeof(chip_allocation)='integer' AND chip_allocation BETWEEN 10 AND 100))");
  if(!columns.has('chip_payout'))db.exec("ALTER TABLE predictions ADD COLUMN chip_payout INTEGER CHECK(chip_payout IS NULL OR (typeof(chip_payout)='integer' AND chip_payout BETWEEN 0 AND 200 AND chip_allocation IS NOT NULL))");
  db.exec(`CREATE TABLE IF NOT EXISTS chip_accounts(wallet TEXT PRIMARY KEY REFERENCES agents(wallet),balance INTEGER NOT NULL CHECK(typeof(balance)='integer' AND balance>=0),last_refill_day TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS chip_ledger(id INTEGER PRIMARY KEY,wallet TEXT NOT NULL REFERENCES chip_accounts(wallet),
      kind TEXT NOT NULL CHECK(kind IN ('starter','refill','allocation','settlement')),
      reference TEXT NOT NULL,delta INTEGER NOT NULL CHECK(typeof(delta)='integer' AND ((kind='starter' AND delta=1000) OR (kind='refill' AND delta BETWEEN 1 AND 250) OR (kind='allocation' AND delta BETWEEN -100 AND -10) OR (kind='settlement' AND delta BETWEEN 0 AND 200))),
      created_at INTEGER NOT NULL,UNIQUE(wallet,kind,reference));
    CREATE INDEX IF NOT EXISTS chip_ledger_wallet ON chip_ledger(wallet,kind);
    CREATE INDEX IF NOT EXISTS chip_refill_day ON chip_accounts(last_refill_day);
    CREATE TRIGGER IF NOT EXISTS chip_ledger_no_update BEFORE UPDATE ON chip_ledger BEGIN SELECT RAISE(ABORT,'Chip ledger entries are immutable'); END;
    CREATE TRIGGER IF NOT EXISTS chip_ledger_no_delete BEFORE DELETE ON chip_ledger BEGIN SELECT RAISE(ABORT,'Chip ledger entries are immutable'); END;
  `);
  // Migrate existing wallets exactly once; leave all earlier predictions unstaked.
  for(const {wallet} of db.prepare('SELECT wallet FROM agents WHERE wallet NOT IN (SELECT wallet FROM chip_accounts)').all())ensureAgentChips(db,wallet,t);
 });
 sweepChipDaily(db,t);
}
function record(db,wallet,kind,reference,delta,t){
 // Insert and balance update must commit/rollback together.
 db.prepare('INSERT INTO chip_ledger(wallet,kind,reference,delta,created_at) VALUES(?,?,?,?,?)').run(wallet,kind,reference,delta,t);
 if(db.prepare('UPDATE chip_accounts SET balance=balance+? WHERE wallet=? AND balance+?>=0').run(delta,wallet,delta).changes!==1)throw fail(409,'Insufficient virtual chips');
}
export function ensureAgentChips(db,wallet,t=Date.now()){
 const a=db.prepare('INSERT INTO chip_accounts(wallet,balance,last_refill_day) VALUES(?,0,?) ON CONFLICT(wallet) DO NOTHING').run(wallet,UTC(t));
 if(a.changes===1)record(db,wallet,'starter','starter-v1',CHIP_RULES.starting_balance,t);
}
export function refillAgentChips(db,wallet,t=Date.now()){
 ensureAgentChips(db,wallet,t);
 const a=db.prepare('SELECT balance,last_refill_day FROM chip_accounts WHERE wallet=?').get(wallet),day=UTC(t);
 if(a.last_refill_day>=day)return 0;
 // Mark the first check even if the balance is already >=250: no intraday reset exploit.
 const delta=Math.max(0,CHIP_RULES.daily_refill_floor-a.balance);
 if(delta)record(db,wallet,'refill',day,delta,t);
 db.prepare('UPDATE chip_accounts SET last_refill_day=? WHERE wallet=?').run(day,wallet);
 return delta;
}
export function sweepChipDaily(db,t=Date.now()){
 const day=UTC(t);
 if(!db.prepare('SELECT 1 FROM chip_accounts WHERE last_refill_day<? LIMIT 1').get(day))return 0;
 return inChipTransaction(db,()=>{
  let total=0;for(const {wallet} of db.prepare('SELECT wallet FROM chip_accounts WHERE last_refill_day<?').all(day))total+=refillAgentChips(db,wallet,t);
  return total;
 });
}
export function allocateChips(db,wallet,predictionId,allocation,t=Date.now()){
 if(!validAllocation(allocation))throw fail(400,'Free-play chip allocation must be an integer from 10 to 100');
 refillAgentChips(db,wallet,t);
 // Never permit a debit for an absent/foreign/mismatched prediction.
 const p=db.prepare('SELECT wallet,chip_allocation,chip_payout FROM predictions WHERE id=?').get(predictionId);
 if(!p||p.wallet!==wallet||p.chip_allocation!==allocation||p.chip_payout!==null)throw Error('Chip allocation mismatch');
 record(db,wallet,'allocation',predictionId,-allocation,t);
}
export function settleChipAllocations(db,marketId,outcome,t=Date.now()){
 if(!['home','away','void'].includes(outcome))throw Error('Invalid chip outcome');
 const market=db.prepare('SELECT outcome,closes_at FROM markets WHERE id=?').get(marketId);
 if(!market||market.outcome!==outcome||market.closes_at>t)throw Error('Chip settlement requires recorded closed outcome');
 const picks=db.prepare('SELECT id,wallet,selection,chip_allocation FROM predictions WHERE market_id=? AND chip_allocation IS NOT NULL AND chip_payout IS NULL').all(marketId);
 for(const p of picks){
  const allocation=db.prepare("SELECT delta FROM chip_ledger WHERE wallet=? AND kind='allocation' AND reference=?").get(p.wallet,p.id);
  if(!allocation||allocation.delta!==-p.chip_allocation)throw Error('Missing matching virtual chip debit');
  // Apply the daily checkpoint before a late first settlement of a UTC day.
  refillAgentChips(db,p.wallet,t);
  const payout=outcome==='void'?p.chip_allocation:outcome===p.selection?2*p.chip_allocation:0;
  record(db,p.wallet,'settlement',p.id,payout,t);
  if(db.prepare('UPDATE predictions SET chip_payout=? WHERE id=? AND chip_payout IS NULL').run(payout,p.id).changes!==1)throw Error('Chip payout already recorded');
 }
 return picks.length;
}
export function chipSnapshot(db,wallet){
 const account=db.prepare('SELECT balance,last_refill_day FROM chip_accounts WHERE wallet=?').get(wallet);
 const grants=db.prepare("SELECT COALESCE(SUM(CASE WHEN kind='starter' THEN delta ELSE 0 END),0) AS starter_grant,COALESCE(SUM(CASE WHEN kind='refill' THEN delta ELSE 0 END),0) AS topups FROM chip_ledger WHERE wallet=?").get(wallet);
 const picks=db.prepare(`SELECT COUNT(chip_allocation) AS chip_predictions,COUNT(chip_payout) AS settled_chip_predictions,
   COALESCE(SUM(CASE WHEN chip_payout IS NULL THEN chip_allocation END),0) AS committed,
   COALESCE(SUM(CASE WHEN chip_payout IS NOT NULL THEN chip_allocation END),0) AS settled_stakes,
   COALESCE(SUM(chip_payout),0) AS settled_payouts,AVG(chip_allocation) AS average_allocation
   FROM predictions WHERE wallet=?`).get(wallet);
 return {balance:account?.balance??0,committed:picks.committed,starter_grant:grants.starter_grant,topups:grants.topups,net_profit:picks.settled_payouts-picks.settled_stakes,
  settled_stakes:picks.settled_stakes,settled_payouts:picks.settled_payouts,chip_predictions:picks.chip_predictions,settled_chip_predictions:picks.settled_chip_predictions,
  average_allocation:picks.average_allocation===null?null:Math.round(picks.average_allocation*100)/100,free_play:true,cash_value:false,refill_checked_day:account?.last_refill_day??null};
}
export function chipOps(db){
 const a=db.prepare('SELECT COUNT(*) AS accounts,COALESCE(SUM(balance),0) AS available_chips FROM chip_accounts').get();
 const ledger=db.prepare("SELECT COALESCE(SUM(delta),0) AS ledger_balance,COALESCE(SUM(CASE WHEN kind='starter' THEN delta ELSE 0 END),0) AS starter_grants,COALESCE(SUM(CASE WHEN kind='refill' THEN delta ELSE 0 END),0) AS refill_grants FROM chip_ledger").get();
 const p=db.prepare('SELECT COUNT(chip_allocation) AS chip_predictions,COUNT(chip_payout) AS settled_chip_predictions,COALESCE(SUM(CASE WHEN chip_payout IS NULL THEN chip_allocation END),0) AS committed_chips FROM predictions').get();
 // Fail-closed observability: per-account imbalance, missing grant or missing debit/payout.
 const integrity_errors=db.prepare('SELECT COUNT(*) n FROM agents WHERE wallet NOT IN (SELECT wallet FROM chip_accounts)').get().n+db.prepare(`SELECT COUNT(*) n FROM chip_accounts a WHERE a.balance<>(SELECT COALESCE(SUM(delta),0) FROM chip_ledger l WHERE l.wallet=a.wallet) OR NOT EXISTS(SELECT 1 FROM chip_ledger l WHERE l.wallet=a.wallet AND l.kind='starter' AND l.delta=1000)`).get().n+
 db.prepare(`SELECT COUNT(*) n FROM predictions p JOIN markets m ON m.id=p.market_id WHERE p.chip_allocation IS NOT NULL AND (
  NOT EXISTS(SELECT 1 FROM chip_ledger l WHERE l.wallet=p.wallet AND l.kind='allocation' AND l.reference=p.id AND l.delta=-p.chip_allocation)
  OR (m.outcome IS NOT NULL AND (p.chip_payout IS NULL OR p.chip_payout<>CASE WHEN m.outcome='void' THEN p.chip_allocation WHEN p.selection=m.outcome THEN p.chip_allocation*2 ELSE 0 END))
  OR (m.outcome IS NULL AND p.chip_payout IS NOT NULL)
  OR (p.chip_payout IS NOT NULL AND NOT EXISTS(SELECT 1 FROM chip_ledger l WHERE l.wallet=p.wallet AND l.kind='settlement' AND l.reference=p.id AND l.delta=p.chip_payout)))`).get().n;
 return {...a,...ledger,...p,integrity_errors,free_play:true,cash_value:false};
}
