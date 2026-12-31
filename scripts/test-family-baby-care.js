#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm'); // Run actual family-care policy, not a restatement of its logic.
const source = fs.readFileSync('docs/js/family-baby-care.js', 'utf8');
let hour = 19, working = false, holdingCalls = [], returnCalls = 0, persisted = 0;
const baby = { id: 'baby1', name: 'Pip', otherParentId: 'spouse1', carryBy: null };
const infantWalker = { rec: { id: 'baby1', isChild: true }, area: 'interior', root: { position: { x: 6.5, z: 6.5 } } };
const parent = { rec: { id: 'spouse1' }, area: 'interior', root: { position: { x: 6.7, z: 6.5 } } };
const ctx = {
  family: { children: [baby] },
  helpers: {
    clockHour: () => hour, hourStamp: () => hour,
    hashInt: () => 1, findWalker: id => id === 'spouse1' ? parent : null,
    bedSpot: () => ({ area: 'interior', c: 6, r: 7 }), toast() {},
  },
  romance: { getSpouse: () => ({ npcId: 'spouse1' }), isOnDateWith: () => false, activeSpouseOuting: () => null },
  phaseOf: () => 'basket', walkerFor: () => infantWalker,
  basketObject: () => ({ col: 6, row: 6 }),
  persist: () => persisted++,
};
const W = {
  RomanceFamily: { careContext: () => ctx },
  NpcFarmPlots: { targetFor: () => working ? { area: 'farm', c: 5, r: 5 } : null },
  Shattercasks: { heldBurdenInfo: () => null, stowOnBack: () => true },
  FamilyBabyBurdens: {
    isAllowedArea: area => ['interior', 'farm', 'town'].includes(area),
    spouseCarry: (child, _baby, _parent, pose) => { holdingCalls.push(pose); child.carryBy = 'spouse'; child.carryPose = pose; return true; },
    returnToBasket: (child, basket) => { assert.equal(basket.col, 6, 'childcare passes the actual cup coordinate to the burden'); returnCalls++; child.carryBy = null; return true; },
    takeIntoArms: child => { child.carryBy = 'player'; return true; },
  },
};
vm.runInNewContext(source, { window: W, console });
const policy = W.FamilyBabyCare;
assert.equal(policy.planFor(baby).pose, 'arms', 'free-time newborn is held in arms');
assert.equal(policy.spouseTarget(parent.rec).area, 'interior', 'off-duty spouse stays by crib');
policy.tick();
assert.deepEqual(holdingCalls, ['arms'], 'spouse takes baby in arms when they are close to the basket');
ctx.family.spouseVatId = 'obsolete_spouse_vat'; // Simulates a stale field before legacy family-save migration.
hour = 12;
assert.equal(policy.planFor(baby).farmwork, false, 'retired spouse vat fields cannot masquerade as real fieldwork');
assert.equal(policy.planFor(baby).pose, 'arms', 'stale vat fields never cause an incorrect back-stow pose; a spouse with no work holds the baby');
delete ctx.family.spouseVatId;
working = true; hour = 12;
assert.equal(policy.planFor(baby).pose, 'back', 'farmwork selects back-stow instead of skipping work');
assert.equal(policy.spouseTarget(parent.rec), null, 'working parent retains ordinary farmwork target while carrying baby');
policy.tick();
assert.deepEqual(holdingCalls, ['arms', 'back'], 'actual parenting path reuses spouse carry attachment in the new pose');
hour = 19; working = false;
assert.equal(policy.planFor(baby).pose, 'arms', 'once the work scheduler has nothing for the spouse, the baby is back in arms');
working = false; hour = 23;
assert.equal(policy.planFor(baby).pose, null, 'baby rests in basket during night');
assert.equal(policy.spouseTarget(parent.rec).area, 'interior', 'carrying spouse returns home before normal bedtime');
policy.tick();
assert.equal(returnCalls, 1, 'spouse returns baby to basket on arriving home');
hour = 19; baby.carryBy = 'player';
assert.equal(policy.planFor(baby), null, 'player holding always takes precedence');
assert.equal(policy.spouseTarget(parent.rec), null, 'the spouse resumes normal idle behavior when player holds baby');
policy.tick(); assert.equal(holdingCalls.length, 2, 'parent never steals child from player');
baby.carryBy = 'spouse';
const spouseCommands = policy.commandOptionsFor(parent);
const handoff = spouseCommands.find(x => x.id === 'hold_baby_baby1');
assert(handoff && handoff.run(), 'long-hold spouse wheel can hand baby to the player');
assert.equal(baby.carryBy, 'player', 'handoff changes the authoritative owner');
baby.carryBy = null;
const babyCommands = policy.commandOptionsFor(infantWalker);
assert.equal(babyCommands.length, 1, 'newborn wheel offers just one family interaction');
assert.equal(babyCommands[0].id, 'hold_baby');
assert.equal(babyCommands[0].run(), true, 'newborn Hold Baby uses shared burden pickup');
ctx.phaseOf = () => 'toddler';
assert.equal(policy.commandOptionsFor(infantWalker)[0].label, 'Hold Toddler', 'toddlers reuse the shared pickup command');
assert.equal(policy.planFor(baby), null, 'care ends once baby is a toddler');
ctx.phaseOf = () => 'basket'; baby.carryBy = null;
ctx.romance.activeSpouseOuting = () => ({npcId:'spouse1'});
assert.equal(policy.planFor(baby), null, 'committed spouse outing is not stolen by baby care');
assert.equal(persisted, 0, 'policy does not persist on each tick; burden state changes own persistence');
ctx.romance.activeSpouseOuting = () => null;
hour = 19; baby.carryBy = null;
baby.carrySpot = { area: 'farm', c: 11, r: 12 };
parent.area = 'farm'; infantWalker.area = 'farm';
parent.root.position.x = 11.7; parent.root.position.z = 12.5;
infantWalker.root.position.x = 11.5; infantWalker.root.position.z = 12.5;
assert.equal(policy.spouseTarget(parent.rec).area, 'farm', 'caregiver navigates to the actual dropped child');
assert.equal(policy.spouseTarget(parent.rec).c, 11, 'the saved landing tile overrides an empty basket');
policy.tick();
assert.equal(holdingCalls.at(-1), 'arms', 'caregiver can retrieve a child safely dropped on the farm');
console.log('Spouse baby cradle/arms/back care, player handoff and child-stage gates: PASS');

// An absent resident's newborn uses the same caregiver decision without
// acquiring, mutating, or persisting the selected character's family.
let observedArea = 'interior', playerX = 16, settled = true, childPhase = 'basket', breakRoll = 1;
let meal = false, event = false;
const residentChild = Object.freeze({id:'other-baby', otherParentId:'other-spouse', basketId:'other-cup', carryBy:null});
const residentParent = {rec:{id:'other-spouse'},area:'interior',root:{parent:{},position:{x:16.5,z:16.5}}};
const residentBaby = {rec:{id:'other-baby'},area:'interior',root:{parent:{},position:{x:17.5,z:16.5}}};
const nursery = {id:'other-cup',key:'babyBasket',col:17,row:16};
const resident = {characterId:'other', homeId:'cabin-other', romance:{spouse:{npcId:'other-spouse'},family:{children:[residentChild]}}};
let roster = [resident], calls = [], released = [], returns = [];
const homeAt = x => x >= 10 ? 'cabin-other' : null;
ctx.helpers.deps = () => ({getCurrentArea:()=>observedArea, getPlayerTilePosition:()=>({x:playerX,z:16}),
  homeAtInteriorCell:homeAt, getInteriorFurniture:home=>home==='cabin-other'?[nursery]:[], isAreaSettled:()=>settled});
ctx.helpers.findWalker = id => id === 'other-spouse' ? residentParent : parent;
ctx.phaseOf = c => c.id==='other-baby'?childPhase:'basket';
ctx.walkerFor = c => c.id==='other-baby'?residentBaby:infantWalker;
ctx.helpers.hashInt = () => breakRoll;
W.HousePieces = {cabinForHome:id=>id==='cabin-other'};
W.FarmAccess = {otherHouseholds:()=>roster,hasHousehold:()=>false};
W.FamilyMeals = {inactiveTargetFor:()=>meal?{}:null};
W.FamilyAgenda = {weeklyEvent:()=>event?{}:null};
W.FamilyBabyBurdens.spouseCarry = (c, b, p, pose, save, detached) => {
  assert.equal(detached,true); assert.equal(save,null); assert.notEqual(c,residentChild);
  assert.equal(b,residentBaby); assert.equal(p,residentParent);
  calls.push(c); c.carryBy='spouse'; c.carryPose=pose; return true;
};
W.FamilyBabyBurdens.returnToBasket = (c,basket,detached) => {
  assert.equal(detached,true); assert.equal(basket,nursery); returns.push(c.id); c.carryBy=null; return true;
};
W.FamilyBabyBurdens.discardResident = id => released.push(id);
hour=19;
assert.equal(policy.offlineSpouseTarget(residentParent.rec,resident,hour).c,17);
policy.tickInactive();
assert.equal(calls.length,1,'even a mere visitor sees care in the observed home');
policy.tickInactive();
assert.equal(calls[1],calls[0],'repeated tick reuses one transient care record');
roster=[{...resident,romance:{...resident.romance,family:{children:[{...residentChild}]}}}];
policy.tickInactive();
assert.equal(calls[2],calls[0],'roster refresh does not replace live proxy ownership');
assert.equal(residentChild.carryBy,null);
assert.equal(policy.commandOptionsFor(residentBaby).length,0,'visitor cannot use child handoff');
assert.equal(policy.commandOptionsFor(residentParent).length,0,'other spouse offers no parental handoff');
assert.equal(policy.snapshot().find(x=>x.id===residentChild.id).residentOnly,true);
meal=true; policy.tickInactive();
assert.deepEqual(returns,['other-baby'],'meal commitment returns child to their own basket');
assert.deepEqual(released,['other-baby']);
meal=false; policy.tickInactive(); event=true; policy.tickInactive(); event=false;
assert.equal(returns.length,2,'community event preempts visible nursery care');
policy.tickInactive(); hour=23; policy.tickInactive();
assert.equal(returns.length,3,'sleep returns infant to basket');
hour=19; breakRoll=0; const beforeBreak=calls.length; policy.tickInactive();
assert.equal(calls.length,beforeBreak,'deterministic holding break leaves infant in basket');
breakRoll=1; policy.tickInactive(); observedArea='farm'; policy.tickInactive();
assert.equal(policy.snapshot().some(x=>x.id==='other-baby'),false,'leaving nursery retires live proxy');
observedArea='interior'; playerX=3; const beforeOtherHome=calls.length; policy.tickInactive();
assert.equal(calls.length,beforeOtherHome,'a different house interior cannot allocate the baby');
playerX=16; residentParent.root.position.x=25; policy.tickInactive();
assert.equal(calls.length,beforeOtherHome,'parent must approach child');
residentParent.root.position.x=16.5; settled=false; policy.tickInactive();
assert.equal(calls.length,beforeOtherHome,'unsettled interior does not allocate proxy');
settled=true; policy.tickInactive(); childPhase='toddler'; policy.tickInactive();
assert.equal(policy.snapshot().some(x=>x.id==='other-baby'),false,'age transition drops the carry');
childPhase='basket'; policy.tickInactive(); roster=[]; policy.tickInactive();
assert.equal(policy.snapshot().some(x=>x.id==='other-baby'),false,'removed membership releases its grip');
roster=[resident]; policy.tickInactive(); policy.clear();
assert.equal(policy.snapshot().length,0,'world restore clears both active decisions and resident carries');
assert.equal(persisted,0,'all resident presentation is read-only');
console.log('Observed inactive household newborn care, privacy, interruption, and cleanup: PASS');

// Paid chores take the newborn from their OWN nursery to the farm and back.
// Only the disposable presentation is attached; the frozen saved record and
// occupied player burden must never be altered by the detached care path.
roster=[resident]; hour=12; observedArea='interior'; playerX=16; settled=true;
residentParent.area=residentBaby.area='interior';
residentParent.root.position={x:16.5,z:16.5};
residentBaby.root.position={x:17.5,z:16.5};
resident.lastInactiveTask={worker:'other-spouse'};
let paidWork=true, siteCalls=0;
W.NpcFarmPlots.inactiveTargetFor=(_rec,_household)=>{siteCalls++;return paidWork?{area:'farm',c:3,r:5,inactiveFarmwork:true}:null;};
const fetchTarget=policy.offlineSpouseTarget(residentParent.rec,resident,hour);
assert.equal(fetchTarget.activity,'getting the baby ready for work');
assert.equal(fetchTarget.wanderRadiusTiles,0);
assert.equal(policy.offlineChildTarget(residentChild,resident,hour),null,'before actual nursery pickup infant stays in basket');
policy.tickInactive();
assert.equal(policy.snapshot().find(x=>x.id===residentChild.id).pose,'back','paid task frees the parent’s hands');
assert.equal(policy.snapshot().find(x=>x.id===residentChild.id).farmTrip,true);
assert.equal(policy.offlineSpouseTarget(residentParent.rec,resident,hour),null,'pickup releases ordinary chore movement');
assert.equal(policy.offlineChildTarget(residentChild,resident,hour).residentCarry,true);
assert.equal(policy.offlineChildTarget(residentChild,resident,hour).c,16,'source follows actual parent, not work-site coordinates');
// Parent transfers first; a disconnected source walker must not be mounted.
observedArea='farm'; residentParent.area='farm'; residentParent.root.position={x:3.5,z:5.5};
let before=calls.length;
policy.tickInactive();
assert.equal(calls.length,before,'no attachment bridges the old nursery scene and farm');
assert.equal(policy.snapshot().find(x=>x.id===residentChild.id).pose,'unobserved','logical trip survives visual disposal');
assert.equal(policy.offlineChildTarget(residentChild,resident,hour).area,'farm');
residentBaby.area='farm';residentBaby.root.position={x:3.5,z:5.5};
policy.tickInactive();
assert.equal(policy.snapshot().find(x=>x.id===residentChild.id).pose,'back');
assert.equal(policy.snapshot().find(x=>x.id===residentChild.id).area,'farm');
paidWork=false;
policy.tickInactive();
assert.equal(policy.snapshot().find(x=>x.id===residentChild.id).pose,'arms','the completed paid action returns infant to arms');
assert.equal(policy.offlineSpouseTarget(residentParent.rec,resident,hour).activity,'bringing the baby home');
meal=true;
assert.equal(policy.offlineSpouseTarget(residentParent.rec,resident,hour,true).area,'interior','meal cannot abandon a carried infant');
meal=false;
observedArea='interior';residentParent.area=residentBaby.area='interior';
residentParent.root.position={x:12.5,z:16.5};residentBaby.root.position={x:12.5,z:16.5};
policy.tickInactive();
assert.equal(policy.snapshot().find(x=>x.id===residentChild.id).pose,'arms','return trip continues until parent reaches their cradle');
residentParent.root.position={x:16.5,z:16.5};residentBaby.root.position={x:16.5,z:16.5};
policy.tickInactive();
assert.equal(policy.snapshot().some(x=>x.id===residentChild.id),false);
assert.equal(policy.offlineChildTarget(residentChild,resident,hour),null,'after return the ordinary nursery schedule resumes');
// A parent already out on the farm must fetch from the actual nursery;
// they cannot materialize an infant on the plot. Unseen pickup creates
// a logical trip without allocating a proxy.
paidWork=true;observedArea='town';residentParent.area='farm';residentBaby.area='interior';
residentParent.root.position={x:3.5,z:5.5};
before=calls.length;policy.tickInactive();
assert.equal(calls.length,before);
assert.equal(policy.snapshot().some(x=>x.id===residentChild.id),false);
assert.equal(policy.offlineSpouseTarget(residentParent.rec,resident,hour).activity,'getting the baby ready for work');
residentParent.area='interior';residentParent.root.position={x:16.5,z:16.5};
settled=false;policy.tickInactive();
assert.equal(policy.snapshot().some(x=>x.id===residentChild.id),false,'unsettled maps do not infer a pickup');
settled=true;policy.tickInactive();
assert.equal(policy.snapshot().find(x=>x.id===residentChild.id).pose,'unobserved');
assert.equal(calls.length,before);
residentParent.area='farm';residentParent.root.position={x:3.5,z:5.5};
assert.equal(policy.offlineChildTarget(residentChild,resident,hour).area,'farm');
observedArea='farm';residentBaby.area='farm';residentBaby.root.position={x:3.5,z:5.5};
policy.tickInactive();
assert.equal(policy.snapshot().find(x=>x.id===residentChild.id).pose,'back');
roster=[];policy.tickInactive();
assert.equal(policy.snapshot().length,0,'removing the household retires both trip and attachment');
assert.equal(residentChild.carryBy,null);
assert.equal(persisted,0);
assert(siteCalls>0);
console.log('Paid resident nursery pickup, observed/off-area trip, back-stow, return, and ownership cleanup: PASS');
