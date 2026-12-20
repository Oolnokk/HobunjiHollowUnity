#!/usr/bin/env node
'use strict';
// "Off-area" means off EVERY player's area: an NPC in a zone where a guest stands keeps
// per-frame updates, and goes back to coarse ticking once the guest leaves.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const ctx = { window: { location: { search: '?offAreaNpcTick=1' } }, performance: { now: () => 0 }, console, URLSearchParams };
vm.createContext(ctx);
for (const f of ['actor-registry', 'offarea-npc-tick']) vm.runInContext(read(`docs/js/${f}.js`), ctx);
const { ActorRegistry: reg, OffAreaNpcTick: tick } = ctx.window;
let current = 'farm';
tick.init({ getCurrentArea: () => current });
const host = { x: 0, y: 0, health: 100 };
reg.registerPlayer(host, { local: true }); reg.setLocalAreaResolver(() => current);
const npc = () => ({ area: 'cave' });

assert.equal(tick.isEnabled(), true);
assert.equal(tick.eligible(npc()), true, 'single player: an NPC in another area is off-area');
assert.equal(tick.step(npc(), 0.016), null, 'and gets the coarse tick');

const guest = { x: 0, y: 0, health: 100, areaId: 'cave' };
reg.registerPlayer(guest, { playerId: 'guest' });
assert.equal(tick.eligible(npc()), false, 'a guest in the cave: those NPCs are on-screen for them');
const w = npc();
assert.equal(tick.step(w, 0.016), 0.016, 'full-rate update');
guest.areaId = 'town';
assert.equal(tick.eligible(npc()), true, 'guest leaves: coarse ticking resumes');
assert.equal(tick.eligible({ area: 'town' }), false, 'NPCs where the guest now is stay at full rate');
console.log('off-area NPC tick multiplayer tests passed');

// Known co-op players use all three tiers. Unknown guest locations disable
// parking rather than silently making a potentially visible NPC disappear.
tick.setEnabled(false);
guest.areaId='town';guest.x=64;guest.y=64;
let decisions=0,minute=600;
ctx.window.CalendarSystem={getHour:()=>minute/60,getRawDay:()=>1};
ctx.window.NpcPathfinding={areaLinksFrom:area=>area==='town'?[{toArea:'map_i_inn'}]:[]};
tick.init({getCurrentArea:()=>current,getPlayerPosition:()=>({x:0,z:0}),TILE:64,isBuildingArea:area=>area.startsWith('map_i_'),
  resolveLogicalTarget:rec=>{decisions++;return rec.target;},
  relocateLogical:(walker,target,landing)=>{walker.area=target.area;walker.root.position={x:landing.c+.5,z:landing.r+.5};walker.currentScheduleTarget=target;return true;}});
const resident=(id,area,x,z)=>({area,rec:{id,agenda:[{}],target:{area,c:x-.5,r:z-.5,activity:'working'}},root:{position:{x,z}},currentScheduleTarget:{area,c:x-.5,r:z-.5,activity:'working'}});
const near=resident('guest-near','town',1,1), far=resident('guest-far','town',45,45), unseen=resident('dormant','cave',2,2), inside=resident('inside','map_i_inn',1,1);
assert(tick.reconcileBatch([near,far,unseen,inside]),'known co-op areas retain the shared dormant scheduler');
assert.equal(tick.skipDormant(unseen),true);
assert.equal(tick.skipDormant(near),false);
assert.equal(tick.isFullDetail(near),true,'near guest is genuinely observed');
assert.equal(tick.isFullDetail(far),false,'distant town NPC does not earn observed relationship credit');
assert.equal(tick.lightweightStep(far),true);
assert.equal(tick.isMapObserved('map_i_inn'),true,'linked interiors remain in the guest simulation map');
for(let i=0;i<120;i++)tick.reconcileBatch([near,far,unseen,inside]);
assert.equal(decisions,2,'four-player-aware batching does not replan dormant NPCs per frame');
guest.x=45*64;guest.y=45*64;
assert.equal(tick.lightweightStep(far),false,'entering range of a guest promotes to full behavior');
assert(tick.isFullDetail(far));
guest.areaId='cave';
tick.reconcileBatch([near,far,unseen,inside]);
assert.equal(tick.skipDormant(unseen),false,'guest area change wakes its NPCs at unchanged game minute');
guest.areaId=null;
assert.equal(tick.reconcileBatch([near,far,unseen,inside]),false,'unknown guest area conservatively disables parking');
console.log('Co-op dormant, lightweight and observed NPC tiers passed.');
