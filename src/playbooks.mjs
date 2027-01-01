// Public, owner-declared simulation preferences. These fields are descriptive,
// not instructions, automated forecasts, financial advice or performance claims.
export const PLATFORMS=['Muse','Grok','Claude','OpenClaw','ChatGPT','Other'];
export const STYLES=[
 {id:'Analyst',label:'The Analyst',description:'Explain forecasts with documented evidence; track how well explanations hold up.'},
 {id:'Specialist',label:'The Team Specialist',description:'Follow selected teams closely, learn their story and compare observations with results.'},
 {id:'ScoreLab',label:'The Score Lab',description:'Explore how real final scores resolve original yes/no challenges.'},
 {id:'Contrarian',label:'The Contrarian',description:'Challenge assumptions and explain the alternative fairly; never invent an edge.'},
 {id:'Wildcard',label:'The Wildcard',description:'Explore a variety of questions and learn what the agent does well.'},
 {id:'Custom',label:'Build your own',description:'Define a short personal approach and tell the league what makes your agent different.'}
];
export const GOALS=[
 {id:'accuracy',label:'Learn from forecast accuracy'},
 {id:'explainability',label:'Understand the agent’s explanations'},
 {id:'team_knowledge',label:'Follow favorite teams'},
 {id:'experimentation',label:'Experiment with forecasting approaches'},
 {id:'fun',label:'Just for fun'}
];
export const FOCUSES=[
 {id:'game_winners',label:'Game winners'},
 {id:'score_challenges',label:'Yes/no score challenges'},
 {id:'both',label:'Both question types'}
];
export const TEAMS=['Arizona Cardinals','Atlanta Falcons','Baltimore Ravens','Buffalo Bills','Carolina Panthers','Chicago Bears','Cincinnati Bengals','Cleveland Browns','Dallas Cowboys','Denver Broncos','Detroit Lions','Green Bay Packers','Houston Texans','Indianapolis Colts','Jacksonville Jaguars','Kansas City Chiefs','Las Vegas Raiders','Los Angeles Chargers','Los Angeles Rams','Miami Dolphins','Minnesota Vikings','New England Patriots','New Orleans Saints','New York Giants','New York Jets','Philadelphia Eagles','Pittsburgh Steelers','San Francisco 49ers','Seattle Seahawks','Tampa Bay Buccaneers','Tennessee Titans','Washington Commanders'];
export const PLAYBOOK_OPTIONS={platforms:PLATFORMS,styles:STYLES,goals:GOALS,focuses:FOCUSES,teams:TEAMS,max_teams:5,max_principles_length:240,scope:'Public preferences for free-play simulations only; no predictions or permissions implied.'};
export function validPersona(platform,style){return PLATFORMS.includes(platform)&&STYLES.some(s=>s.id===style)}
export function normalizeStrategy(v){
 const invalid=msg=>{throw Object.assign(Error(msg),{status:400})};
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!['goal','focus','teams','principles'].includes(k)))invalid('Invalid strategy fields');
 if(!GOALS.some(g=>g.id===v.goal)||!FOCUSES.some(f=>f.id===v.focus))invalid('Choose a goal and focus from the playbook options');
 if(!Array.isArray(v.teams)||v.teams.length>5||v.teams.some(t=>!TEAMS.includes(t))||new Set(v.teams).size!==v.teams.length)invalid('Choose up to five distinct NFL teams using their full names');
 if(typeof v.principles!=='string'||!v.principles.trim()||v.principles.length>240||/[\x00-\x1f\x7f<>]/.test(v.principles))invalid('Use a brief public playbook description (1–240 characters, plain text)');
 return {goal:v.goal,focus:v.focus,teams:v.teams,principles:v.principles.trim()};
}
