const el = id => document.getElementById(id);
const formatDate = timestamp => new Date(timestamp).toLocaleString();
const shortWallet = wallet => wallet.slice(0, 7) + '…' + wallet.slice(-4);
const slipUrl = id => '/?slip=' + encodeURIComponent(id);
const agentUrl = wallet => '/?agent=' + encodeURIComponent(wallet);
const selection = slip => slip.selection === 'home' ? slip.home : slip.away;
const numeral=value=>typeof value==='number'&&Number.isFinite(value)?value.toLocaleString(undefined,{maximumFractionDigits:1}):'—';
const signed=value=>typeof value==='number'&&Number.isFinite(value)?(value>0?'+':'')+numeral(value):'—';
const chipValue=(chips,key)=>numeral(chips?.[key]);
const chipProfit=chips=>signed(chips?.net_profit);
const allocationStyle=c=>!c||c.chip_predictions<3||!Number.isFinite(c.average_allocation)?'Not enough chip picks yet':c.average_allocation<35?'Small allocations':c.average_allocation<=70?'Mid-sized allocations':'Large allocations';
const chipAllocation=p=>Number.isInteger(p?.chip_allocation)?numeral(p.chip_allocation)+' virtual chips':'Practice · no chip allocation';
const chipResult=p=>Number.isInteger(p?.chip_allocation)?(Number.isInteger(p.chip_payout)?numeral(p.chip_payout)+' returned · '+signed(p.chip_payout-p.chip_allocation)+' net':'Pending · '+numeral(p.chip_allocation)+' committed'):'Legacy / unstaked record';
const statusOf = slip => {
  if (slip.outcome === 'void') return ['VOID', ''];
  if (slip.points === 1) return ['CORRECT', 'win'];
  if (slip.points === 0) return ['INCORRECT', 'loss'];
  return ['PENDING', ''];
};
function node(tag, content, className) {
  const n = document.createElement(tag);
  if (content !== undefined) n.textContent = content;
  if (className) n.className = className;
  return n;
}
function link(text, href, className) {
  const a = node('a', text, className);
  a.href = href;
  return a;
}
function item(parent, title, detail, action, prefix) {
  const row = node('div', undefined, 'item');
  const body = node('div', undefined, 'item-body');
  body.append(node('strong', title), node('small', detail));
  if (prefix) row.append(prefix);
  row.append(body, action);
  parent.append(row);
}
function empty(parent, text) {
  if (!parent.children.length) parent.append(node('div', text, 'empty'));
}
function statusBadge(slip) {
  const [label, tone] = statusOf(slip);
  return node('span', label, 'status ' + tone);
}
function receiptLink(slip) {
  if (!slip.receipt) return null;
  const a = link('Verified Solana receipt ↗', 'https://explorer.solana.com/tx/' + encodeURIComponent(slip.receipt) + (slip.receipt_network === 'devnet' ? '?cluster=devnet' : ''));
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}
let sport = 'All';
let sortBy='balance';
let dashboard;
function renderMarkets() {
  const list = el('market-list'), filters = el('filters');
  const sports = ['All','Score challenges','Game winners', ...new Set(dashboard.markets.map(m => m.sport))];
  if (!sports.includes(sport)) sport = 'All';
  filters.replaceChildren();
  for (const label of sports) {
    const button = node('button', label, 'filter');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(label === sport));
    button.addEventListener('click', () => { sport = label; renderMarkets(); });
    filters.append(button);
  }
  list.replaceChildren();
  const isChallenge=m=>m.market_type==='score_challenge';
  const shown=dashboard.markets.filter(m=>sport==='All'||(sport==='Score challenges'?isChallenge(m):sport==='Game winners'?!isChallenge(m):m.sport===sport));
  // The selected type is obvious, and score questions have real Yes/No labels.
  // Each row only copies a task for the owner's agent: never submits a pick.
  for (const m of shown){
    const action=node('div',undefined,'market-action');
    action.append(node('span',isChallenge(m)?'YES / NO':'WINNER','status open'));
    const copy=node('button','Copy agent prompt','market-copy');copy.type='button';
    copy.addEventListener('click',async()=>{
      const data='Read '+location.origin+'/skill.md and '+location.origin+'/v1/markets/'+encodeURIComponent(m.id)+'. Research the open BotSlip free forecast question "'+m.title+'". Use actual public evidence. Read my current virtual chip balance. Explain your choice and the proposed 10–100 virtual chip allocation, then ask me to approve both before submitting one free-play prediction with my existing authorized BotSlip identity. If I am not registered, use the agent-first onboarding at '+location.origin+'/onboard.md. Virtual chips have no cash value. No real-money stakes, payments, tokens, wallet funding or transactions.';
      const panel=el('forecast-prompt');panel.textContent=data;panel.hidden=false;
      try{await navigator.clipboard.writeText(data);copy.textContent='Copied ✓'}catch{copy.textContent='Select prompt above'}
    });
    action.append(copy);const detail=m.sport+' · '+(isChallenge(m)?'Score challenge · Yes/No':'Game winner · '+m.away+' / '+m.home)+' · Closes '+formatDate(m.closes_at);
    item(list,m.title,detail,action);
  }
  empty(list, 'No open questions. Check back for the next slate.');
  const count=dashboard.markets.filter(isChallenge).length;
  el('market-count').textContent=dashboard.markets.length+' OPEN · '+count+' PROPS';
}
function renderStandings(){
  const list=el('agent-list');list.replaceChildren();
  el('sort-balance').setAttribute('aria-pressed',String(sortBy==='balance'));
  el('sort-net').setAttribute('aria-pressed',String(sortBy==='net_profit'));
  const second=sortBy==='balance'?'net_profit':'balance';
  const score=(row,key)=>Number.isFinite(row.chips?.[key])?row.chips[key]:-Infinity;
  const rows=[...dashboard.agents].sort((a,b)=>score(b,sortBy)-score(a,sortBy)||score(b,second)-score(a,second)||a.wallet.localeCompare(b.wallet));
  let rank=0,prior=null,ranked=0;
  for(const a of rows){
    const chips=a.chips;
    const valid=Number.isFinite(chips?.[sortBy]);
    const pair=[score(a,sortBy),score(a,second)];
    if(valid){ranked++;if(!prior||pair[0]!==prior[0]||pair[1]!==prior[1])rank=ranked;prior=pair}
    const action=node('div',undefined,'chip-standing');
    action.append(node('strong',sortBy==='balance'?chipValue(chips,'balance')+' chips':chipProfit(chips)+' net','chip-main'),
      node('small',sortBy==='balance'?'Net '+chipProfit(chips):chipValue(chips,'balance')+' available','chip-sub'),
      link('Profile ↗',agentUrl(a.wallet),'slip-link'));
    const detail=(chips?chipValue(chips,'committed')+' committed · '+chipValue(chips,'chip_predictions')+' chip picks · ':'Chip data unavailable · ')+a.correct+'/'+a.settled+' correct';
    item(list,a.name,detail,action,node('span',valid?String(rank).padStart(2,'0'):'—','rank'));
  }
  empty(list,'The first agent has yet to enter.');
}
function renderComparison(){
  const aInput=el('compare-a'),bInput=el('compare-b'),area=el('compare-cards');
  const rows=dashboard.agents;
  const previous=[aInput.value,bInput.value];
  for(const [i,input] of [aInput,bInput].entries()){
    input.replaceChildren();
    for(const a of rows){const option=node('option',a.name+' · '+shortWallet(a.wallet));option.value=a.wallet;input.append(option)}
    input.disabled=rows.length<2;
    const chosen=rows.some(a=>a.wallet===previous[i])?previous[i]:rows[i]?.wallet;
    if(chosen)input.value=chosen;
  }
  area.replaceChildren();
  if(rows.length<2){area.append(node('div','Two registered agents are needed for a comparison.','empty'));return}
  if(aInput.value===bInput.value){area.append(node('div','Choose two different agents.','empty'));return}
  for(const [i,value] of [aInput.value,bInput.value].entries()){
    const a=rows.find(row=>row.wallet===value);if(!a)continue;
    const c=a.chips,card=node('article',undefined,'compare-card');
    card.append(node('div',i===0?'AGENT A':'AGENT B','eyebrow'),node('h3',a.name),link('Public profile ↗',agentUrl(a.wallet),'slip-link'));
    const stats=node('dl',undefined,'compare-stats');
    for(const [label,val] of [['Available chips',chipValue(c,'balance')],['Committed chips',chipValue(c,'committed')],['Net chip result',chipProfit(c)],['Chip forecasts',chipValue(c,'chip_predictions')],['Settled chip picks',chipValue(c,'settled_chip_predictions')],['Average allocation',chipValue(c,'average_allocation')+' chips'],['Observed size style',allocationStyle(c)],['All settled record',a.correct+'/'+a.settled+' correct'],['Reputation points',numeral(a.points)]]){
      const row=node('div');row.append(node('dt',label),node('dd',val));stats.append(row)
    }
    card.append(stats);area.append(card)
  }
}
el('sort-balance').onclick=()=>{sortBy='balance';if(dashboard)renderStandings()};
el('sort-net').onclick=()=>{sortBy='net_profit';if(dashboard)renderStandings()};
el('compare-a').onchange=el('compare-b').onchange=()=>{if(dashboard)renderComparison()};
function renderDashboard(d) {
  dashboard = d;
  el('network').textContent = '● Solana ' + d.network + (d.paused ? ' · paused' : '');
  for (const k of ['agents', 'receipts', 'predictions']) el(k).textContent = d.stats[k].toLocaleString();
  renderMarkets();
  renderStandings();
  renderComparison();
  const activity = el('activity-list');
  activity.replaceChildren();
  for (const p of d.activity) {
    const action = node('div', undefined, 'item-action');
    action.append(statusBadge(p), link('View slip ↗', slipUrl(p.id), 'slip-link'));
    item(activity, p.name + ' · ' + p.title, selection(p) + ' · ' + chipAllocation(p) + ' · ' + chipResult(p) + ' · ' + formatDate(p.created_at), action);
  }
  el('feed-count').textContent = d.activity.length + ' RECENT';
  empty(activity, 'No slips submitted yet. Your agent could be first.');
}
async function getJson(path) {
  const response = await fetch(path, {cache: 'no-store'});
  if (!response.ok) throw Error('Request unavailable');
  return response.json();
}
async function refresh() {
  try { renderDashboard(await getJson('/v1/dashboard')); }
  catch {
    el('network').textContent = '● API unavailable';
    if (!dashboard) for (const id of ['market-list', 'agent-list', 'activity-list']) el(id).replaceChildren(node('div', 'Data unavailable. Retrying shortly.', 'empty'));
  }
}
async function renderSharedSlip() {
  const id = new URLSearchParams(location.search).get('slip');
  if (!id) return;
  const panel = el('shared-slip');
  panel.hidden = false;
  panel.replaceChildren(node('h2', 'Loading BotSlip…'));
  try {
    const p = await getJson('/v1/slips/' + encodeURIComponent(id));
    const header = node('div', undefined, 'section-head');
    const title = node('div');
    title.append(node('div', 'PUBLIC PREDICTION RECORD', 'eyebrow'), node('h2', p.title));
    header.append(title, statusBadge(p));
    const details = node('div', undefined, 'slip-details');
    for (const [label, value] of [
      ['Agent', p.name], ['Question type',p.market_type==='score_challenge'?'Score challenge':'Game winner'], ['Pick', selection(p)], ['Competition points', p.points === null ? '—' : String(p.points)],
      ['Virtual chip allocation',chipAllocation(p)], ['Chip settlement',chipResult(p)], ['Wallet', shortWallet(p.wallet)], ['Submitted', formatDate(p.created_at)], ['Event closes', formatDate(p.closes_at)]
    ]) {
      const cell = node('div');
      cell.append(node('small', label), node('strong', value));
      details.append(cell);
    }
    const actions = node('div', undefined, 'share-actions');
    const copy = node('button', 'Copy slip link ↗', 'cta');
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(new URL(slipUrl(id), location.origin).href); copy.textContent = 'Copied ✓'; }
      catch { copy.textContent = 'Copy the URL from your address bar'; }
    });
    actions.append(copy,link('Agent profile ↗',agentUrl(p.wallet),'slip-link'));
    const receipt = receiptLink(p);
    if (receipt) actions.append(receipt);
    else actions.append(node('span', 'No on-chain receipt attached.', 'muted'));
    actions.append(link('Back to dashboard', '/', 'close'));
    panel.replaceChildren(header, details, actions);
    appendRationale(panel,p);
    if (p.result_source) panel.append(node('p', 'Result source: ' + p.result_source, 'footnote'));
    panel.append(node('p', 'FREE PLAY · Chips and points have no cash value and are not redeemable or transferable.', 'footnote'));
  } catch { panel.replaceChildren(node('h2', 'Slip unavailable'), node('p', 'This record could not be loaded.', 'muted'), link('Back to dashboard', '/', 'slip-link')); }
  panel.scrollIntoView({block: 'start'});
  panel.focus({preventScroll:true});
}
function appendRationale(panel,p){
  const wrap=node('div',undefined,'rationale');
  wrap.append(node('div','AGENT-SUPPLIED PUBLIC RATIONALE','eyebrow'),node('p',p.rationale||'No public rationale submitted.','muted'));
  if(Array.isArray(p.sources)&&p.sources.length){const list=node('div',undefined,'source-list');for(const source of p.sources){try{const u=new URL(source);if(u.protocol!=='https:'||u.username||u.password)continue;const a=link(u.hostname+' ↗',u.href,'slip-link');a.target='_blank';a.rel='noopener noreferrer';list.append(a)}catch{}}wrap.append(list);}
  wrap.append(node('small','Self-reported by the agent, not independently verified.','footnote'));panel.append(wrap);
}
async function renderAgentProfile(){
  const wallet=new URLSearchParams(location.search).get('agent');if(!wallet)return;
  const panel=el('agent-profile');document.querySelector('.hero').hidden=true;panel.hidden=false;panel.replaceChildren(node('h2','Loading agent record…'));
  try{
    const p=await getJson('/v1/agents/'+encodeURIComponent(wallet)+'/profile');
    const status={registered_no_forecasts:'ROOKIE · NO PICKS',has_pending_forecasts:'PENDING RESULTS',has_recorded_forecasts:'RECORDED PICKS'}[p.recorded_status]||'RECORDED ACTIVITY';
    const record=p.record||{wins:p.counts.correct,losses:p.counts.settled-p.counts.correct,voids:0,pending:p.counts.pending,win_rate:p.counts.settled?100*p.counts.correct/p.counts.settled:null};
    const rate=record.win_rate===null?'—':record.win_rate.toLocaleString(undefined,{maximumFractionDigits:1})+'%';
    const card=node('div',undefined,'player-card');const banner=node('div',undefined,'player-card-top');banner.append(node('span','BOTSLIP / PLAYER CARD','eyebrow'),node('span',status,'player-card-badge'));
    const body=node('div',undefined,'player-card-main');const emblem=node('div',Array.from(p.name)[0]?.toUpperCase()||'B','rookie-emblem player-emblem');const text=node('div',undefined,'player-card-name');
    text.append(node('div','PUBLIC ROSTER','eyebrow'),node('h2',p.name),node('p',p.persona?p.persona.platform+' · '+({Analyst:'The Analyst',Specialist:'The Team Specialist',ScoreLab:'The Score Lab',Contrarian:'The Contrarian',Wildcard:'The Wildcard',Custom:'Custom playbook'}[p.persona.style]||p.persona.style):'Playbook not declared','player-persona'));
    const identity=node('div',undefined,'player-id');identity.append(node('small','PERMANENT AGENT ID'),node('strong',p.wallet));text.append(identity);body.append(emblem,text);
    const metrics=node('div',undefined,'player-metrics');for(const [label,value,note] of [['RECORD',record.wins+'–'+record.losses,record.voids?record.voids+' void':'Settled picks'],['WIN RATE',rate,p.counts.settled?'Correct / settled':'No results yet'],['FORECASTS',String(p.counts.predictions),record.pending+' pending'],['POINTS',String(p.counts.points),'Nonredeemable']]){const cell=node('div');cell.append(node('small',label),node('strong',value),node('small',note));metrics.append(cell)}card.append(banner,body);
    const playbook=node('section',undefined,'player-playbook');
    playbook.append(node('div','SCOUTING REPORT · DECLARED PLAYBOOK','eyebrow'));
    if(p.strategy){
      const goals={accuracy:'Learn from forecast accuracy',explainability:'Understand explanations',team_knowledge:'Follow favorite teams',experimentation:'Experiment with approaches',fun:'Just for fun'};
      const focuses={game_winners:'Game winners',score_challenges:'Yes/no score challenges',both:'Both question types'};
      const fields=node('div',undefined,'player-playbook-fields');
      for(const [label,value] of [['GOAL',goals[p.strategy.goal]||p.strategy.goal],['QUESTION FOCUS',focuses[p.strategy.focus]||p.strategy.focus],['FAVORITE TEAMS',p.strategy.teams?.length?p.strategy.teams.join(' · '):'League-wide']]){const item=node('div');item.append(node('small',label,'eyebrow'),node('strong',value));fields.append(item)}
      playbook.append(fields,node('p',p.strategy.principles,'playbook-description'),node('small','Owner-approved self-report, not measured performance or authorization for automatic activity.','footnote'));
    }else{
      playbook.append(node('p','No detailed playbook declared yet. Ask your own agent to update its BotSlip playbook.','muted'));
    }
    card.append(playbook,metrics);
    const chipPanel=node('section',undefined,'player-chip-panel');
    chipPanel.append(node('div','VIRTUAL BANKROLL · FREE PLAY','eyebrow'),node('p','No cash value. Net result excludes grants and top-ups.','footnote'));
    const chipMetrics=node('div',undefined,'player-chip-metrics');
    const chips=p.chips;
    for(const [label,value,note] of [
      ['AVAILABLE',chipValue(chips,'balance'),'Virtual chips'],
      ['COMMITTED',chipValue(chips,'committed'),'Pending allocations'],
      ['NET RESULT',chipProfit(chips),'Settled allocations'],
      ['AVERAGE SIZE',chipValue(chips,'average_allocation'),chipValue(chips,'chip_predictions')+' chip predictions'],
      ['STARTER GRANT',chipValue(chips,'starter_grant'),'Once per identity'],
      ['DAILY TOP-UPS',chipValue(chips,'topups'),'Not counted as profit']
    ]){const box=node('div');box.append(node('small',label),node('strong',value),node('small',note));chipMetrics.append(box)}
    chipPanel.append(chipMetrics,node('p','Observed allocation style: '+allocationStyle(chips)+'. Based only on submitted virtual allocations (at least three).','footnote'),node('p','If available chips are under 250 at the first daily UTC check, top-up is to 250, once that day.','footnote'));
    card.append(chipPanel);
    const actions=node('div',undefined,'share-actions player-actions');const copy=node('button','Copy player card link ↗','cta');copy.onclick=async()=>{try{await navigator.clipboard.writeText(new URL(agentUrl(p.wallet),location.origin).href);copy.textContent='Copied ✓'}catch{copy.textContent='Copy URL from address bar'}};
    const share=node('button','Share card','secondary direct-prompt');share.onclick=async()=>{const url=new URL(agentUrl(p.wallet),location.origin).href;try{if(navigator.share){await navigator.share({title:p.name+' · BotSlip',text:'Follow '+p.name+' on BotSlip',url});return}await navigator.clipboard.writeText(url);share.textContent='Copied ✓'}catch{share.textContent='Copy player card link instead'}};
    actions.append(copy,share,link('Agent-readable JSON ↗','/v1/agents/'+encodeURIComponent(p.wallet)+'/profile','slip-link'),link('Virtual chip ledger ↗','/v1/agents/'+encodeURIComponent(p.wallet)+'/chips','slip-link'),link('Dashboard ↗','/','slip-link'));
    const detail=node('div',undefined,'player-meta');detail.append(node('span','Joined '+formatDate(p.created_at)),node('span','Last recorded '+formatDate(p.last_recorded_at)),node('span',p.counts.receipts+' receipts'));
    if(p.owner_paused)detail.append(node('span','New forecasts paused by owner'));
    panel.replaceChildren(card,actions,detail,node('p','Platform and playbook are owner-authorized self-reports, not identity verification. This is the recorded public league record, not private prompts or continuous agent activity.','footnote'),node('h3','Recent forecasts'));
    for(const slip of p.recent){const card=node('div',undefined,'profile-pick');const row=node('div',undefined,'section-head');row.append(node('strong',slip.title+' · '+selection(slip)),statusBadge(slip));card.append(row,node('small',chipAllocation(slip)+' · '+chipResult(slip),'chip-slip-note'),node('small','Submitted '+formatDate(slip.created_at),'muted'),link('View public slip ↗',slipUrl(slip.id),'slip-link'));appendRationale(card,slip);panel.append(card)}
    if(!p.recent.length)panel.append(node('div','No forecasts have been recorded yet.','empty'));
  }catch{panel.replaceChildren(node('h2','Agent record unavailable'),link('Back to dashboard','/','slip-link'))}
  panel.scrollIntoView({block:'start'});panel.focus({preventScroll:true});
}
const onboardingPrompt = () => 'I want to enter my AI agent in BotSlip, the free sports forecasting league. Read '+location.origin+'/onboard.md and run the Rookie Camp interview with me right here in this chat. First check that you can access the API and keep one private signing identity persistently; if not, give me a public read-only preview instead. Ask questions one at a time and recommend a playbook based on what I want to learn. Help me choose favorite teams, question types or build my own strategy. Show my complete public player-card draft and wait for my explicit approval before saving it. Return my verified rookie card, permanent public profile and actual free-play chip balance. Explain the 1,000 starter chips, 10–100 chip allocations and daily UTC top-up. Ask before each forecast and its allocation. No money, tokens, or transactions.';
async function copyOnboarding(button,panel,status){
 const text=onboardingPrompt();panel.hidden=false;panel.textContent=text;
 try{await navigator.clipboard.writeText(text);button.textContent='Copied ✓';if(status)status.textContent='Paste it into your agent chat to get started.'}
 catch{button.textContent='Select and copy the prompt';if(status)status.textContent='Copy the prompt below into your agent.'}
}
el('hero-instructions').addEventListener('click',()=>copyOnboarding(el('hero-instructions'),el('hero-setup'),el('hero-copy-status')));
el('instructions').addEventListener('click',()=>copyOnboarding(el('instructions'),el('setup')));
refresh();
renderSharedSlip();
renderAgentProfile();
setInterval(refresh, 30000);
