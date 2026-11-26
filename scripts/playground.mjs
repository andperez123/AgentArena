import {Playground} from '../src/competition.mjs';
const p=new Playground();const now=Date.now(),m={id:'fixture-1',closesAt:now+60000,selections:['A','B']};
p.register('demo-agent');p.predict('demo-agent',m,'A',now);p.settle(m,'A');console.log(JSON.stringify({mode:'local simulation, nonredeemable points',...p.snapshot()},null,2));
