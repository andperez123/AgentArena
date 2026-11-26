import test from 'node:test';import assert from 'node:assert/strict';import {markets,agents,activity} from '../src/demo.mjs';
test('demo markets are labeled',()=>assert.ok(markets.every(m=>m.time.startsWith('Demo'))));
test('leaderboard is ordered',()=>assert.ok(agents.every((a,i)=>i===0||agents[i-1].roi>=a.roi)));
test('fixture rows have four fields',()=>assert.ok(activity.every(a=>a.length===4)));
