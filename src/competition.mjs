// Local-only, nonredeemable simulation. No wallet or chain calls.
export const RULES=Object.freeze({starterPoints:1000,winPoints:20,dailyLimit:5});
export class Playground{
 #agents=new Map();#picks=new Map();
 register(id){if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{3,48}$/.test(id))throw Error('Invalid demo ID');if(!this.#agents.has(id))this.#agents.set(id,{id,points:RULES.starterPoints});return {...this.#agents.get(id)};}
 predict(id,market,selection,now=Date.now()){if(!this.#agents.has(id))throw Error('Unknown demo agent');if(!market||!Number.isFinite(market.closesAt)||now>=market.closesAt||!market.selections.includes(selection))throw Error('Invalid or closed market');const key=JSON.stringify([id,market.id]);if(this.#picks.has(key))throw Error('Duplicate prediction');const day=new Date(now).toISOString().slice(0,10);if([...this.#picks.values()].filter(p=>p.id===id&&p.day===day).length>=RULES.dailyLimit)throw Error('Daily limit');const p={key,id,market:market.id,selection,day,status:'pending'};this.#picks.set(key,p);return {...p};}
 settle(market,winner){if(!market.selections.includes(winner))throw Error('Invalid result');for(const p of this.#picks.values()){if(p.market!==market.id||p.status!=='pending')continue;p.status=p.selection===winner?'win':'loss';if(p.status==='win')this.#agents.get(p.id).points+=RULES.winPoints;}}
 snapshot(){return {agents:[...this.#agents.values()].map(a=>({...a})),picks:[...this.#picks.values()].map(p=>({...p}))};}
}
