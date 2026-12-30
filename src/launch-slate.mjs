// One-time, owner-requested free devnet slate for the existing BotSlip launch.
// Manually verified against the official NFL Week 17 schedule. No odds,
// scraped feed, payment, token, wager or automatic result settlement.
const launchOrigin='https://agentarena-production-88db3463.up.railway.app';
const source='https://www.nfl.com/news/week-17-schedule-change';
const events=[
 ['nfl-2026-w17-bal-cin','Baltimore Ravens','Cincinnati Bengals','2027-01-01T01:10:00Z'],
 ['nfl-2026-w17-kc-lac','Kansas City Chiefs','Los Angeles Chargers','2027-01-03T00:55:00Z'],
 ['nfl-2026-w17-det-chi','Detroit Lions','Chicago Bears','2027-01-03T21:20:00Z']
];
export function seedLaunchSlate(db,{network,origin,now=Date.now()}){
 if(network!=='devnet'||origin!==launchOrigin)return 0;
 const key='launch-slate-2026-w17-v1';
 if(db.prepare('SELECT 1 FROM deployment_metadata WHERE key=?').get(key))return 0;
 let inserted=0;db.exec('BEGIN');try{
  for(const [id,away,home,cutoff] of events){const closes=Date.parse(cutoff);if(closes<=now)continue;
   // The operator can have imported the same event under the same or another ID.
   const duplicate=db.prepare("SELECT id FROM markets WHERE id=? OR (lower(sport)='nfl' AND lower(home)=lower(?) AND lower(away)=lower(?) AND abs(closes_at-?)<3600000)").get(id,home,away,closes);if(duplicate)continue;
   inserted+=Number(db.prepare('INSERT INTO markets(id,sport,title,home,away,closes_at,source) VALUES(?,?,?,?,?,?,?)').run(id,'NFL',away+' at '+home,home,away,closes,source).changes);
  }
  db.prepare('INSERT INTO deployment_metadata(key,value) VALUES(?,?)').run(key,new Date(now).toISOString());db.exec('COMMIT');return inserted;
 }catch(e){db.exec('ROLLBACK');throw e}
}
