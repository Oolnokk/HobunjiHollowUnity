#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict'); // Used to verify exclusive ownership and combat suppression.
const fs = require('node:fs'); // Used to load the browser modules under test unchanged.
const vm = require('node:vm'); // Runs actual IIFE modules against a small synthetic DOM.

let elapsedMs = 0; // Advances simulated physical press duration without timers.
let combatActive = false; // Injected player-in-combat flag for hold latch checks.
let visibleOverride = null; // Simulates a visible Action 1/2 contextual replacement.
let attackCount = 0; // Counts actual legacy tap attacks emitted by the combat input state machine.
const listenerMap = new Map(); // Stores registered window listeners for cancellation regression cases.
const document = {
  readyState: 'loading',
  hidden: false,
  addEventListener() {},
  getElementById() { return null; },
  querySelector() { return null; },
};
const window = {
  addEventListener(type, fn) { // DOM allows several independent blur listeners (router and combat both register one).
    if (!listenerMap.has(type)) listenerMap.set(type, []);
    listenerMap.get(type).push(fn);
  },
  dispatchEvent() {},
  Combat: {
    loadout: { getSlot() { return null; } },
    abilities: { get() { return null; } },
    deps: { player: {}, fireLegacyWeaponAction() { attackCount++; } },
    isStaggered() { return false; },
    update() {},
  },
};
const context = vm.createContext({
  window, document,
  performance: { now: () => elapsedMs },
  console, setTimeout, clearTimeout,
  CustomEvent: class CustomEvent { constructor(type, options) { this.type = type; this.detail = options?.detail; } },
});
vm.runInContext(fs.readFileSync('docs/js/world-action-input-claims.js', 'utf8'), context);
vm.runInContext(fs.readFileSync('docs/js/combat/combat-input.js', 'utf8'), context);
const game = fs.readFileSync('docs/game.js', 'utf8'); // Read the production world-action selection helper instead of duplicating its filter logic.
const helperStart = game.indexOf('      function eligibleWorldButtons(');
const helperEnd = game.indexOf('      function computeActionButtonsImpl(context = null)', helperStart);
assert(helperStart >= 0 && helperEnd > helperStart, 'combat world-hold filtering is installed ahead of action selection');
vm.runInContext(game.slice(helperStart, helperEnd), context);
const router = window.GameplayInputRouter; // Single authority exported alongside the legacy provider alias.
const combatInput = window.Combat.input; // Real tap/hold implementation wired to the common guard.
assert.equal(window.WorldActionInputClaims, router);
router.configure({ isInCombat: () => combatActive, isContextOverride: action => visibleOverride === action });

assert.equal(router.isAttackBlocked(), false);
assert.equal(router.resolve('action1').kind, 'default');
// Input arbitration consumes eligible candidates, not geometry; the same door reservation governs dispatch and layout.
const navRow={action:'door',navigationAction:true,inputAction:'action3',allowed:true};
const corpseRow={action:'loot',inputAction:'action1',allowed:true};
const competingRow={action:'other',inputAction:'action3',allowed:true};
const sourceRows=[corpseRow,competingRow,navRow];
assert.deepEqual(Array.from(router.selectNavigationRows(sourceRows,true).rows),[corpseRow,navRow]);
assert.equal(sourceRows.length,3,'arbitration does not mutate provider candidates');
let doorPresses=0, otherPresses=0;
router.setClaims('nav-test',[{actionId:'enterTravel',priorityClass:'ruinNavigation',onPress(){doorPresses++;}}]);
router.setClaims('non-nav-test',[{actionId:'enterTravel',priority:999999,onPress(){otherPresses++;}}]);
assert.equal(router.claimFor('enterTravel').ownerId,'nav-test','navigation reservation outranks even a legacy numeric claim');
assert.equal(router.createActionArchLayout(sourceRows,'tool',false).slots[0],corpseRow);
assert.equal(router.createActionArchLayout(sourceRows,'tool',false).slots[2],navRow);
assert.equal(router.resolveVisibleSlotButton(sourceRows,3,'tool',false,null,false,false),navRow);
assert.equal(router.canStartSelector('action3',()=>true),true,'a travel claim leaves Action 3 available');
router.route('enterTravel','press',{source:'nav'}); router.route('enterTravel','release',{source:'nav'});
assert.equal(doorPresses,1); assert.equal(otherPresses,0);
router.clearClaims('nav-test'); router.clearClaims('non-nav-test');
assert.equal(router.canStartSelector('action3',()=>true),true);
const fixedSecond={action:'dev_ruin_world_fixed_action2_0',inputAction:'action2',fixedInput:true};
const fixedFourth={action:'dev_ruin_world_fixed_itemAction1_1',inputAction:'itemAction1',fixedInput:true};
const fixedLayout=router.createActionArchLayout([fixedFourth,fixedSecond,navRow],'tool',false);
assert.equal(fixedLayout.slots[0],undefined,'a missing first slot must not shift a fixed Action 2 into it');
assert.equal(fixedLayout.slots[1],fixedSecond);assert.equal(fixedLayout.slots[2],navRow);assert.equal(fixedLayout.slots[3],fixedFourth);
let itemStarts=0,itemEnds=0;
router.setClaims('fixed-item-test',[{actionId:'itemAction1',showInArch:true,onPress(){itemStarts++;},onRelease(){itemEnds++;}}]);
assert.equal(router.claimFor('action4'),router.claimFor('itemAction1'),'both spellings resolve to the identical owner');
assert.equal(router.createActionArchLayout([fixedSecond],'tool',false).slots[3].action,'context_arch_action4');
router.route('action4','press',{source:'item-test'});
router.route('itemAction1','release',{source:'item-test'});
assert.equal(itemStarts,1);assert.equal(itemEnds,1,'alias release is paired with physical press');
router.clearClaims('fixed-item-test');
const remaps={interact:'Button0',jump:null,toolSelect:'Button5'};
const contextOf=id=>id==='toolSelect'?'selection':'gameplay';
const resolveBinding=(button,area,shift,pickup)=>router.resolveBindingAction('controller',button,shift,remaps,contextOf,area,()=>pickup);
assert.equal(resolveBinding('Button0','map_i_dev_random_ruin'), 'jump');
assert.equal(resolveBinding('Button0','town'), 'interact');
assert.equal(resolveBinding('Button0','map_i_dev_random_ruin',{bindings:{Button0:'action3'}}), 'action3');
assert.equal(resolveBinding('Button5','town',null,true), 'toolSelect');
assert.equal(resolveBinding('Button5','town',null,false), null);
const harvestRow={action:'harvest',allowed:true};
assert.deepEqual(Array.from(router.orderActionButtons([corpseRow,harvestRow],navRow)),[harvestRow,corpseRow,navRow]);
assert.deepEqual(Array.from(router.orderActionButtons([corpseRow,harvestRow],navRow,false)),[corpseRow,harvestRow,navRow]);

let claimsFired = 0; // Ensures a claimed input does not run both the interaction and fallback.
let releases = 0; // Ensures releases go to the owner that received the original press.
let torchHeld = false; // Flips the real reservation predicate without rebuilding provider claims.
window.AdventuringTools = {isHoldingTorch:()=>torchHeld};
let blockedClaimFires = 0; // Neither high-priority claim may execute while torch is drawn.
router.setClaims('torch-reservation-test', ['action1','action2','action3'].map(actionId=>({actionId,priority:9999,showInArch:true,onPress(){blockedClaimFires++;}})));
const normalArchRevision = router.getArchRevision();
torchHeld = true;
assert(router.getArchRevision() > normalArchRevision,'equip invalidates cached arch claims');
for(const id of ['action1','action2']){
  assert.equal(router.claimFor(id),null);
  assert.equal(router.dispatch(id,'press'),false);
  assert.equal(router.route(id,'press',{source:'torch-test'},()=>true),true,'ordinary torch fallback remains reachable');
}
assert.equal(blockedClaimFires,0);
assert.equal(router.claimFor('action3').ownerId,'torch-reservation-test','unreserved actions still work');
const heldArchRevision = router.getArchRevision();
assert.equal(router.getArchRevision(),heldArchRevision,'no per-frame arch revision churn');
torchHeld = false;
assert(router.getArchRevision() > heldArchRevision,'stowing exposes the retained claims');
assert.equal(router.dispatch('action2','press'),true);
router.dispatch('action2','release');
assert.equal(blockedClaimFires,1);
router.clearClaims('torch-reservation-test');
router.setClaims('other-action', [{ actionId: 'action3', priority: 5, onPress() { claimsFired++; } }]);
assert.equal(router.isAttackBlocked(), false, 'Action 3 never disables attacks');
assert.equal(router.route('action3', 'press', { source: 'test' }, () => { throw Error('fallback leaked'); }), true);
assert.equal(claimsFired, 1);
router.clearClaims('other-action');
assert.equal(router.route('action3', 'press', { source: 'test' }), true, 'repeat stays owned after claim disappears');
assert.equal(router.route('action3', 'release', { source: 'test' }), true);
assert.equal(router.route('action3', 'press', null, () => true), true, 'unclaimed fallback can handle other actions');

router.setClaims('context-one', [{ actionId: 'action1', priority: 25, onPress() { claimsFired++; }, onRelease() { releases++; } }]);
router.setClaims('context-two', [{ actionId: 'action1', priority: 100, onPress() { claimsFired += 10; }, onRelease() { releases += 10; } }]);
assert.equal(router.resolve('action1').ownerId, 'context-two', 'higher-priority world interaction owns the action');
assert.equal(router.isAttackBlocked(), true, 'an advertised Action 1 override disables attacks even before press');
assert.equal(router.route('action1', 'press'), true);
assert.equal(claimsFired, 11);
router.clearClaims('context-two');
router.clearClaims('context-one');
assert.equal(router.isAttackBlocked(), true, 'press stays owned even if the reticle or prompt changes');
router.route('action1', 'release');
assert.equal(releases, 10);
assert.equal(router.isAttackBlocked(), false);
router.setClaims('parallel-source', [{ actionId: 'action1', onPress() { claimsFired++; }, onRelease() { releases++; } }]);
const parallelPressesBefore = claimsFired; // The two devices should only start the shared world action once.
const parallelReleasesBefore = releases; // The first device release must not finish the other's world action.
assert.equal(router.route('action1', 'press', { source: 'keyboard:Space' }), true);
assert.equal(router.route('action1', 'press', { source: 'controller:RT' }), true);
assert.equal(claimsFired, parallelPressesBefore + 1);
assert.equal(router.snapshot().routedPresses.length, 2);
assert.equal(router.route('action1', 'release', { source: 'keyboard:Space' }), true);
assert.equal(releases, parallelReleasesBefore);
assert.equal(router.route('action1', 'release', { source: 'keyboard:Other' }), false);
assert.equal(router.isAttackBlocked(), true);
assert.equal(router.route('action1', 'release', { source: 'controller:RT' }), true);
assert.equal(releases, parallelReleasesBefore + 1);
router.clearClaims('parallel-source');
assert.equal(router.isAttackBlocked(), false);

router.setClaims('vanishing-claim', [{ actionId: 'action1', onPress() { claimsFired++; }, onRelease() { releases++; } }]);
const releasesBeforeVanishing = releases; // A vanished prompt still releases the original owner but does not recruit new devices.
assert.equal(router.route('action1', 'press', { source: 'keyboard:Space' }), true);
router.clearClaims('vanishing-claim');
assert.equal(router.route('action1', 'press', { source: 'controller:RT' }), false, 'new controller press cannot inherit a vanished keyboard claim');
assert.equal(router.snapshot().routedPresses.length, 1);
assert.equal(router.route('action1', 'release', { source: 'keyboard:Space' }), true);
assert.equal(releases, releasesBeforeVanishing + 1, 'original owner still receives its eventual release');
assert.equal(router.isAttackBlocked(), false);
visibleOverride = 'action2';
assert.equal(router.isAttackBlocked(), true, 'a visible Action 2 non-combat replacement also blocks all attacks');
visibleOverride = 'action3';
assert.equal(router.isAttackBlocked(), false, 'a contextual Action 3 replacement does not block attacks');
visibleOverride = null;

assert.equal(router.beginContextPress('touch:17', 'action3', 'Non-combat third action'), false, 'only Action 1/2 contextual presses suppress attacks');
assert.equal(router.beginContextPress('touch:17', 'action1', 'Search skeleton'), true);
assert.equal(router.isAttackBlocked(), true, 'a contextual Action 1 press keeps blocking after the prompt disappears');
assert.equal(router.resolve('action1').kind, 'context-press', 'contextual press owner survives UI disappearance');
assert.equal(router.beginContextPress('touch:17', 'action1', 'Different label'), true, 'repeat does not transfer ownership');
assert.equal(router.snapshot().contextPresses.length, 1, 'repeat does not create duplicate owners');
assert.equal(router.beginContextPress('mouse:2', 'action2', 'Talk'), true);
assert.equal(router.endContextPress('touch:17'), true);
assert.equal(router.isAttackBlocked(), true, 'other device contextual press remains owned');
assert.equal(router.endContextPress('mouse:2'), true);
assert.equal(router.isAttackBlocked(), false, 'last physical release restores attack permission');
assert.equal(router.endContextPress('touch:17'), false, 'duplicate release has no effect');
router.beginContextPress('hive-attack', 'action1', 'hive_harvest');
assert.equal(router.hasWorldContextPress('hive_harvest'), false);
router.beginContextPress('hive-world', 'interactB', 'hive_harvest', 'stump-1');
assert.equal(router.hasWorldContextPress('hive_harvest'), true);
const hivePress = router.getWorldContextPress('hive_harvest');
assert.equal(hivePress.holdTargetId, 'stump-1');
router.beginContextPress('hive-world','interactB','hive_harvest','stump-2');
assert.equal(router.getWorldContextPress('hive_harvest'),hivePress,'repeat cannot retarget an existing press');
router.endContextPress('hive-world'); router.beginContextPress('hive-world','interactB','hive_harvest','stump-2');
assert.notEqual(router.getWorldContextPress('hive_harvest'),hivePress,'a new press has a new identity');
router.endContextPress('hive-world'); router.endContextPress('hive-attack');
assert.equal(router.hasWorldContextPress('hive_harvest'), false);

router.beginContextPress('keyboard:action1', 'action1', 'Inspect statue');
for (const listener of listenerMap.get('blur') || []) listener();
assert.equal(router.isAttackBlocked(), false, 'blur clears stale contextual ownership');
assert.equal(router.snapshot().contextPresses.length, 0);

for (const action of ['bandit_tent_interact', 'corpse_hold_loot', 'hive_harvest', 'nest_take']) {
  combatActive = true;
  assert.equal(router.canOfferWorldAction(action), true, action + ' remains offered on independent world inputs during combat');
  combatActive = false;
  assert.equal(router.canOfferWorldAction(action), true, action + ' may be offered again outside combat');
}
combatActive = true;
assert.equal(router.canOfferWorldAction({ action: 'corpse_hold_loot', combatRestricted: true }), false, 'Root Totem recall stays restricted');
assert.equal(router.canOfferWorldAction({ action: 'obj_search', worldInteraction: true, holdToCommit: true }), false, 'new authored world holds follow the same rule');
assert.equal(router.canOfferWorldAction({ action: 'obj_inspect', worldInteraction: true, requiresHold: true }), false, 'world holds with explicit requiresHold are blocked');
assert.equal(router.canOfferWorldAction({ action: 'cut', holdToCommit: true }), true, 'combat/tool hold abilities are not world-loot holds');
assert.equal(router.canOfferWorldAction({ action: 'obj_talk', worldInteraction: true }), true, 'ordinary tap contexts are still eligible');
combatActive = false;

// Chest ownership remains deliberate even in combat; unrelated hold restrictions remain.
let chestPresses=0;
router.setClaims('test-chest',[{actionId:'action1',chestInteraction:true,onPress(){chestPresses++;}}]);
assert.equal(router.isAttackBlocked(),true);
router.beginContextPress('chest:touch','action2','obj_pick_bandit_chest');
combatActive=true;
for(const id of ['obj_open_treasure_chest','obj_pick_cave_cache','obj_balcony_open','obj_pick_bandit_chest','obj_pick_fort_chest','obj_claim_puzzle_treasure'])
  assert.equal(router.canOfferWorldAction(id),true,id+' remains available in combat');
assert.equal(router.isChestAction('obj_pick_fort_chest'),true,'fort chests explicitly share chest input ownership');
assert.equal(router.isAttackBlocked(),true,'an explicit chest interaction still owns its input');
assert.equal(router.route('action1','press',{source:'test'}),true,'chest input remains routed');
assert.equal(chestPresses,1);
router.route('action1','release',{source:'test'});
router.endContextPress('chest:touch');
combatActive=false;
assert.equal(router.route('action1','press',{source:'test'}),true);
assert.equal(chestPresses,2);
router.route('action1','release',{source:'test'});
router.clearClaims('test-chest');

combatActive = true;
const combatButtons = [
  { action: 'nest_take', worldInteraction: true },
  { action: 'corpse_hold_loot', worldInteraction: true },
  { action: 'bandit_tent_interact', worldInteraction: true },
  { action: 'obj_talk', worldInteraction: true },
  { action: 'cut', style: 'primary' },
];
assert.equal(context.eligibleWorldButtons(combatButtons).map(button => button.action).join(','), 'nest_take,corpse_hold_loot,bandit_tent_interact,obj_talk,cut', 'actual action selection preserves loot and combat options');
combatActive = false;
assert.equal(context.eligibleWorldButtons(combatButtons).length, combatButtons.length, 'hold interactions return outside combat');

for (const kind of ['bandit_tent_interact', 'corpse_hold_loot', 'hive_harvest', 'nest_take', 'companion_revive']) {
  combatActive = true;
  assert.equal(router.canContinueHold(kind, true), true, kind + ' can start in combat');
  combatActive = false;
  assert.equal(router.canContinueHold(kind, true), true, kind + ' continues across combat state changes');
  assert.equal(router.canContinueHold(kind, false), false);
}
for (const kind of ['other_hold_interaction']) {
  combatActive = true;
  assert.equal(router.canContinueHold(kind, true), false, kind + ' cannot start in combat');
  combatActive = false;
  assert.equal(router.canContinueHold(kind, true), false, kind + ' remains interrupted after combat ends mid-hold');
  assert.equal(router.canContinueHold(kind, false), false);
  assert.equal(router.canContinueHold(kind, true), true, kind + ' can restart on a new press');
  assert.equal(router.canContinueHold(kind, false), false);
}

combatInput.pressStart(1);
elapsedMs += 80;
combatInput.pressEnd(1);
assert.equal(attackCount, 1, 'an unclaimed quick tap still fires normally');

combatInput.pressStart(1);
router.setClaims('new-context', [{ actionId: 'action2', priority: 50 }]);
elapsedMs += 90;
combatInput.pressEnd(1);
assert.equal(attackCount, 1, 'a newly advertised Action 2 override cancels an already-pressed Action 1 tap');
assert.equal(combatInput.getState(1).down, false);
router.clearClaims('new-context');

combatInput.pressStart(1);
router.beginContextPress('touch:22', 'action2', 'Take egg');
elapsedMs += 350;
combatInput.update(0.35);
router.endContextPress('touch:22');
combatInput.pressEnd(1);
assert.equal(attackCount, 1, 'same held attack cannot restart when a temporarily claimed Action 2 releases');

combatInput.pressStart(1);
visibleOverride = 'action1';
elapsedMs += 350;
combatInput.update(0.35);
visibleOverride = null;
combatInput.pressEnd(1);
assert.equal(attackCount, 1, 'an interrupted hold does not change into a tap on release');
assert.equal(combatInput.getState(1).down, false);

visibleOverride = 'action2';
combatInput.fireTap(1);
combatInput.pressStart(1);
assert.equal(combatInput.getState(1).down, false, 'blocked context cannot start a weapon hold');
assert.equal(attackCount, 1, 'direct legacy attack dispatch checks the same shared router');
visibleOverride = null;
combatInput.pressStart(2);
elapsedMs += 30;
combatInput.pressEnd(2);
assert.equal(attackCount, 2, 'normal Action 2 attacks resume after contextual ownership clears');

{
// Exercise the real gameplay press adapter with an overlapping keyboard/mouse/controller binding.
const boundPress = game.slice(game.indexOf('      function routeBoundGameplayPress('), game.indexOf('      function publishControllerStatus('));
vm.runInContext(fs.readFileSync('docs/js/input-bindings.js', 'utf8'), context);
const remaps = { desktop: { interact: 'KeyE', interactA: 'KeyE', weaponSwitch: 'KeyR', interactB: 'KeyR', action1: 'Mouse0', enterTravel: 'Space', jump: 'Space' },
  controller: { interact: 'Button0', interactA: 'Button2', interactB: 'Button3', action3: 'Button2', weaponSwitch: 'Button3', lockOn: 'Button11', enterTravel: 'Button0' } };
window.InputBindings.init({
  INPUT_DEFAULTS: { actions: ['enterTravel', 'interactA', 'interactB'].map(id => ({ id, context: 'world' })) },
  getInputBindings: () => remaps,
});
const worldTargets = new Map(); // Supplies live candidate availability at the physical edge.
const edges = []; // Records the original owner even if a later binding changes.
let loadingGeneration = 0; // Simulates an opaque area loader in the isolated production input adapter.
context.areaLoadingGeneration = () => loadingGeneration;
context.heldOverflowSelection = null;
context.prepareWorldInput = id => worldTargets.get(id) || null;
context.routePreparedWorldInput = (id, _target, source) => router.routePhysical(id, 'press', {source}, (actionId, phase) => {
  edges.push([actionId, phase]);
});
context.routeGameplayInput = (id, phase, source) => router.routePhysical(id, phase, {source}, (actionId, edge) => {
  edges.push([actionId, edge]);
});
vm.runInContext(boundPress, context);
const press = (device, input, source, worldOnly = false) => context.routeBoundGameplayPress(device, input, source, null, null, worldOnly);
const release = source => router.routePhysical(null, 'release', {source});
loadingGeneration = 1;
assert.equal(press('desktop', 'Mouse0', 'mouse:0'), true, 'covered loader consumes gameplay press');
assert.equal(edges.length, 0, 'covered loader dispatches no action');
loadingGeneration = 0;
assert.equal(press('desktop', 'KeyE', 'keyboard:KeyE', true), false, 'ordinary E can open the tool arch');
worldTargets.set('interactA', { action: 'corpse_hold_loot' });
assert.equal(press('desktop', 'KeyE', 'keyboard:KeyE', true), true);
worldTargets.clear();
remaps.desktop.interactA = 'Mouse0';
assert.equal(release('keyboard:KeyE'), true);
assert.deepEqual(edges.splice(0), [['interactA', 'press'], ['interactA', 'release']], 'changing target and remapping a held E preserve its release owner');
assert.equal(press('desktop', 'Mouse0', 'mouse:0'), true);
release('mouse:0');
worldTargets.set('interactA', { action: 'obj_collect_goat' });
assert.equal(press('desktop', 'Mouse0', 'mouse:0'), true);
release('mouse:0');
assert.deepEqual(edges.splice(0).filter(([, edge]) => edge === 'press'), [['action1','press'], ['interactA','press']], 'LMB remains an equipment action unless explicitly shared with a live world interaction');
worldTargets.set('interactB', { action: 'obj_talk_goat' });
press('controller', 'Button3', 'controller:Button3');
release('controller:Button3');
worldTargets.delete('interactB');
press('controller', 'Button3', 'controller:Button3');
release('controller:Button3');
press('controller', 'Button11', 'controller:Button11');
release('controller:Button11');
assert.deepEqual(edges.splice(0).filter(([, edge]) => edge === 'press'), [['interactB','press'], ['weaponSwitch','press'], ['lockOn','press']]);
worldTargets.set('enterTravel', true);
assert.equal(press('desktop', 'Space', 'keyboard:Space', true), true, 'Space enters a valid target before jumping');
release('keyboard:Space');
assert.equal(press('controller', 'Button0', 'controller:Button0', true), true, 'A enters a valid target before controller Interact/Jump');
assert.equal(press('controller', 'Button0', 'controller:Button0'), true, 'another consumer cannot dispatch the same physical edge again');
release('controller:Button0');
press('controller', 'Button2', 'controller:Button2');
release('controller:Button2');
remaps.controller.enterTravel = 'Button2';
press('controller', 'Button2', 'controller:Button2');
worldTargets.delete('enterTravel');
release('controller:Button2');
assert.deepEqual(edges.splice(0), [['enterTravel','press'],['enterTravel','release'],['enterTravel','press'],['enterTravel','release'],
  ['interactA','press'],['interactA','release'],['enterTravel','press'],['enterTravel','release']], 'travel has priority on a remap and keeps its release when the target disappears');
press('desktop', 'Space', 'keyboard:Space');
release('keyboard:Space');
press('controller', 'Button0', 'controller:Button0');
release('controller:Button0');
press('controller', 'Button2', 'controller:Button2');
release('controller:Button2');
worldTargets.delete('interactA');
press('controller', 'Button2', 'controller:Button2');
release('controller:Button2');
assert.deepEqual(edges.splice(0).filter(([, edge]) => edge === 'press'), [['jump','press'],['interact','press'],['interactA','press'],['action3','press']], 'an unavailable travel target restores each normal action');
window.GridTileAccessors = {getCurrentArea:()=> 'map_i_dev_random_ruin'};
remaps.controller.enterTravel = 'Button0';
assert.equal(window.InputBindings.resolveActionForButton('controller','Button0',null,()=>false),'jump','dungeon A still jumps with no usable exit');
assert.equal(window.InputBindings.resolveActionForButton('controller','Button0',null,id=>id==='enterTravel'),'enterTravel','travel wins over the dungeon Jump fallback');
const travelShift = {bindings:{Button0:'enterTravel'}}; // Used to test a held shift that offers travel on the same key as dungeon Jump.
assert.equal(window.InputBindings.resolveActionForButton('controller','Button0',travelShift,()=>false),'jump','an unavailable shifted travel action restores Jump');
assert.equal(window.InputBindings.resolveActionForButton('controller','Button0',travelShift,id=>id==='enterTravel'),'enterTravel');
delete window.GridTileAccessors;
worldTargets.set('interactA', {action:'obj_collect'});
const originalRoute = context.routePreparedWorldInput; // Simulate a rejected exclusive hold.
context.routePreparedWorldInput = () => false;
assert.equal(press('desktop','Mouse0','mouse:0'),true);
assert.equal(router.ownsPhysicalWorldInput('mouse:0'),true,'a rejected duplicate still owns its physical edge');
assert.equal(press('desktop','Mouse0','mouse:0'),true,'repeat cannot start equipment');
assert.equal(release('mouse:0'),true);
assert.equal(router.hasPhysical('mouse:0'),false);
assert.deepEqual(edges,[],'inert ownership never dispatches equipment or a second interaction');
context.routePreparedWorldInput = originalRoute;

}

{
  const implicit = { action:'obj_talk', allowed:true };
  const explicit = { action:'obj_collect', inputAction:'action2', allowed:true };
  const tool = { action:'weapon_attack', allowed:true };
  const isWorld = button => button.action.startsWith('obj_');
  const normal = router.assignWorldInputs([tool, implicit, explicit], isWorld);
  const worldOnly = router.assignWorldInputs([implicit, explicit], isWorld);
  assert.equal(normal[1].worldInput, 'interactA');
  assert.equal(normal[2].worldInput, 'interactB');
  assert.deepEqual(normal.slice(1), worldOnly, 'equipment order cannot change a logical prompt binding');
  assert.equal(implicit.worldInput, undefined, 'provider rows are not mutated');
  const legacy = router.assignWorldInputs([{action:'obj_rubble',inputAction:'interact'}], isWorld);
  assert.equal(legacy[0].worldInput,'interactA','ordinary world row no longer leaks to the legacy A input');
  const equipment = [{action:'dig'}, {action:'raise'}, {action:'fill'}];
  assert.equal(router.resolveEquipmentButton(2,equipment[0],equipment,isWorld),equipment[1],'world rows cannot shift Dig into Raise');
  assert.equal(router.resolveEquipmentButton(3,{action:'obj_door',navigationAction:true},equipment,isWorld),equipment[2],'travel cannot replace Fill on independent Action 3');
  assert.equal(router.resolveEquipmentButton(1,normal[1],equipment,isWorld),equipment[0],'independent equipment remains available');
  const third = {action:'obj_extra',worldInput:null};
  assert.equal(router.resolveEquipmentButton(3,third,equipment,isWorld),third,'additional world controls retain intentional third slot');
}
{
  // Exercise the actual gameplay adapters, not a duplicated hold/route implementation.
  const getCode = (start,end) => {
    const a = game.indexOf(start), b = game.indexOf(end,a);
    assert(a >= 0 && b > a, 'production world hold integration exists');
    return game.slice(a,b);
  };
  const isolated = {}; // No previous fixture claims can affect this real router and timer.
  new Function('window',fs.readFileSync('docs/js/world-action-input-claims.js','utf8'))(isolated);
  new Function('window',fs.readFileSync('docs/js/corpse-hold-loot.js','utf8'))(isolated);
  const R=isolated.GameplayInputRouter, timer=isolated.CorpseHoldLoot;
  let rewards=0; // Counts completion, not button dispatch.
  const aim={id:'hive-a',holdSeconds:5,onAction(){rewards++;return {ok:true}}};
  const adapter=new Function('window','aim','timer',[
    "let heldChargeInputId=null,actionHeldDown=false,activeAction='slash';const campfireActionPresses=new Set(),heldItemActionPresses=new Set();",
    "function executeActionButton(b){activeAction=b.action}function prepareWorldInput(){return null}function dispatchWorldInputClaim(){return false}function beginHeldItemActionDescriptor(){return false}",
    getCode('      let heldWorldInputSource = null;','      function dispatchWorldInputClaim('),
    getCode('      function beginRoutedWorldHold(','      function physicalGameplayExecutor('),
    "timer.init({getActionHeldDown:()=>actionHeldDown,getActiveAction:()=>activeAction,getAimedHoldHive:aim,getAimedHoldCorpse:()=>null});",
    "return {routePreparedWorldInput,beginRoutedWorldHold,finishOverflowWorldHold,state:()=>({heldWorldInputSource,actionHeldDown})};"
  ].join('\n'))(isolated,()=>aim,timer);
  const target={action:'hive_harvest',requiresHold:true,holdTargetId:'hive-a'};
  assert.equal(adapter.routePreparedWorldInput('interactA',target,'keyboard:E',null),true);
  assert.equal(R.getWorldContextPress('hive_harvest').holdTargetId,'hive-a');
  timer.update(4);
  assert.equal(adapter.beginRoutedWorldHold(target,'interactB','touch:1'),false,'a competing device cannot replace the captured hold');
  R.routePhysical(null,'release',{source:'keyboard:E'});
  assert.equal(R.getWorldContextPress('hive_harvest'),null);
  assert.equal(adapter.state().heldWorldInputSource,null);
  assert.equal(adapter.beginRoutedWorldHold(target,'interactB','touch:1'),true,'touch uses the same contextual owner');
  timer.update(1);
  assert.equal(timer.debugSnapshot().holdT,1,'touch never inherits keyboard progress');
  adapter.finishOverflowWorldHold('interactB','touch:1','cancel');
  timer.update(5);
  assert.equal(rewards,0,'canceled touch cannot harvest');
  assert.equal(adapter.routePreparedWorldInput('interactA',target,'controller:X',null),true);
  timer.update(5);
  assert.equal(rewards,1,'controller can complete the same routed hold');
  R.routePhysical(null,'cancel',{source:'controller:X'});
  assert.equal(R.getWorldContextPress('hive_harvest'),null);
}
assert.ok(fs.readFileSync('docs/index.html', 'utf8').includes('world-action-input-claims.js?v='), 'the canonical input router must load in the game');
console.log('gameplay input router: input priority, tap/hold, context changes, combat holds and Attack 1/2 suppression passed');
