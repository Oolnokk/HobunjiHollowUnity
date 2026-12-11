'use strict';
const assert = require('node:assert/strict'); // Exercises terrain policy and interrupted input against their real owners.
const fs = require('node:fs'); // Reads the current implementation.
const vm = require('node:vm'); // Runs gameplay functions without WebGL.
const game = fs.readFileSync('docs/game.js', 'utf8'); // Shared outdoor/cave action policy.
const start = game.indexOf('      function canUseAction('); // Isolate the real terrain gate.
const end = game.indexOf('\n      // plantCrop/harvestCrop', start); // Next owner boundary.
const terrain = {window:{GridTileAccessors:{getActiveGrid:()=>[[{type:'rock'}]],isHouseFootprint:()=>true}},TileType:{ROCK:'rock'},currentArea:'map_i_den_test',isMineableRockTile:()=>false}; // Aimed cave wall; missing rows exercise map edges.
vm.createContext(terrain);
vm.runInContext(game.slice(start,end),terrain);
for (const area of ['map_i_den_test','map_western_slope','farm']) {
  terrain.currentArea=area;
  for (const [tool,actions] of [['weapon',['cut','slash','potion_select']],['ranged',['shoot','ammo_select','potion_select']]]) {
    for (const action of actions) {
      assert.equal(terrain.canUseAction(tool,action,0,0),true,`${area}: ${action} on rock`);
      assert.equal(terrain.canUseAction(tool,action,50,50),true,`${area}: ${action} beyond grid`);
    }
  }
  assert.equal(terrain.canUseAction('pick','mine',0,0),false,'solid wall remains unmineable');
  assert.equal(terrain.canUseAction('shovel','dig',50,50),false,'terrain actions need a tile');
}
const inputSource = fs.readFileSync('docs/js/combat/combat-input.js','utf8'); // Real tap/hold owner.
let clock=0, holdActive=false, holdStarts=0, throwsOnEnd=false, throwsOnCancel=false, tapCount=0, canceledAlignment=false, alignment=null; // Observable callbacks and deterministic hold clock.
const ability = {category:'offensiveHold',onTap(){tapCount++;if(throwsOnEnd)throw Error('tap failed');},onHoldStart(){holdStarts++;holdActive=true;},onHoldEnd(){holdActive=false;if(throwsOnEnd)throw Error('release failed');},onHoldCancel(){holdActive=false;if(throwsOnCancel)throw Error('cancel failed');}}; // Holds expose the visual lock state that cancellation must clear.
const context = {window:{Combat:{loadout:{getSlot:()=> 'test'},abilities:{get:()=>ability},isStaggered:()=>false,deps:{player:{},requestMeleeAttackAlignment(callback){alignment={runAttack:callback,cancel(){canceledAlignment=true;}};return alignment;}},update(){}},matchMedia:()=>({matches:false}),addEventListener(){},dispatchEvent(){}},document:{readyState:'loading',addEventListener(){}},performance:{now:()=>clock},requestAnimationFrame:fn=>fn(),CustomEvent:function(){},localStorage:{setItem(){}},console}; // Minimal browser input surface.
vm.runInNewContext(inputSource.replace('const MOBILE_AUTO_TARGET_AVAILABLE = false;', 'const MOBILE_AUTO_TARGET_AVAILABLE = true;'),context); // Exercise retained opt-in alignment cancellation.
const input=context.window.Combat.input; // Public input API used by mobile and desktop.
assert.equal(input.HOLD_THRESHOLD_S, 0.24, 'the attack hold threshold is 50% longer than 0.16 seconds');
input.pressStart(1);
clock += 239;
input.update(0.239);
assert.equal(input.getState(1).holding, false, '239 ms must still be tap-eligible');
clock += 1;
input.update(0.001);
assert.equal(input.getState(1).holding, true, '240 ms must arm the held attack');
input.cancelPress(1);
assert.equal(holdActive, false, 'the boundary-test hold cleans up on cancellation');
function hold(slot=1){input.pressStart(slot);clock+=Math.ceil(input.HOLD_THRESHOLD_S*1000)+10;input.update(input.HOLD_THRESHOLD_S+0.01);}
hold();assert(holdActive);input.cancelPress(1);assert(!holdActive,'holster/cancel releases ability windup');assert(!input.getState(1).down);
hold();throwsOnEnd=true;assert.throws(()=>input.pressEnd(1),/release failed/);assert(!input.getState(1).down,'throwing hold release cannot keep a slot down');assert(!holdActive);
input.pressStart(1);assert.throws(()=>input.pressEnd(1),/tap failed/);assert(!input.getState(1).down,'throwing tap cannot lock the next press');
throwsOnEnd=false;input.pressStart(1);input.pressEnd(1);assert.equal(tapCount,2,'next tap works after an exception');
clock+=350;
const holdStartsBeforeStall=holdStarts, tapsBeforeStall=tapCount; // Compare the same ability across two zero-update frame stalls.
input.pressStart(1,{type:'pointerdown',timeStamp:clock-180});
assert(input.getState(1).pressDeliveryLagMs>=180,'a delayed pointerdown preserves the actual physical press time');
clock+=90;
input.pressEnd(1,{type:'pointerup',timeStamp:clock});
assert.equal(holdStarts,holdStartsBeforeStall+1,'an actual 270 ms hold must start even with no Combat.update frame');
assert.equal(tapCount,tapsBeforeStall,'a held release must not be reclassified as a tap after a stutter');
assert.equal(holdActive,false,'the stutter-recovered hold must clean up on release');
clock+=350;
const shortPressAt=clock; // This quick physical key tap is delivered after the render was blocked.
input.pressStart(1,{type:'keydown',timeStamp:shortPressAt});
clock+=300;
input.pressEnd(1,{type:'keyup',timeStamp:shortPressAt+150});
assert.equal(tapCount,tapsBeforeStall+1,'a 150 ms physical press remains a tap even if release handling stalls for 300 ms');
assert.equal(holdStarts,holdStartsBeforeStall+1,'a delayed but physically quick tap cannot start a held ability');
assert(input.getState(1).releaseDeliveryLagMs>=150,'release latency is retained for mobile diagnostics');

clock+=500;
const stalledTapAt=clock-600; // The physical tap happened during a blocked frame; the key-up is delivered after a gameplay update.
const tapsBeforeInterleaving=tapCount, holdsBeforeInterleaving=holdStarts; // Verify input processing order cannot turn this real tap into a held attack.
input.pressStart(1,{type:'keydown',timeStamp:stalledTapAt});
clock+=16;input.update(0.016);
assert.equal(holdStarts,holdsBeforeInterleaving,'a backdated keydown must wait briefly for its queued keyup before arming a hold');
clock+=4;input.pressEnd(1,{type:'keyup',timeStamp:stalledTapAt+100});
assert.equal(tapCount,tapsBeforeInterleaving+1,'a 100 ms physical tap stays a tap even when Combat.update runs before its delayed keyup');
assert.equal(holdStarts,holdsBeforeInterleaving,'stalled short taps never briefly enter a held-attack stance');
clock+=500;
const genuineStalledHoldStarts=holdStarts; // A genuinely held input must still arm after the short reconciliation window.
input.pressStart(1,{type:'pointerdown',timeStamp:clock-500});
clock+=49;input.update(0.049);
assert.equal(holdStarts,genuineStalledHoldStarts,'late press waits for pending release through the reconciliation window');
clock+=1;input.update(0.001);
assert.equal(holdStarts,genuineStalledHoldStarts+1,'a still-held delayed press arms as soon as the reconciliation window expires');
input.pressEnd(1,{type:'pointerup',timeStamp:clock});
assert.equal(holdActive,false,'reconciled delayed hold releases cleanly');

clock+=100;
for(const canceledType of ['pointercancel','touchcancel','lostpointercapture']) {
  const tapsBeforeCanceledPointer=tapCount; // A canceled physical gesture is never an intentional short attack tap.
  input.pressStart(1,{type:'pointerdown',timeStamp:clock});
  clock+=75;
  input.pressEnd(1,{type:canceledType,timeStamp:clock});
  assert.equal(tapCount,tapsBeforeCanceledPointer,canceledType+' cannot emit an accidental melee tap');
  assert.equal(input.getState(1).down,false,canceledType+' clears the original held slot');
  clock+=100;
}
assert.match(game,/window\.Combat\.input\.pressStart\(_pressSlot, ev\)/,'mobile arch routes its real pointer timestamp');
assert.match(game,/window\.Combat\.input\.pressStart\(weaponSlot, physicalEvent\)/,'shared keyboard action routing keeps physical timestamps');
hold(1);hold(2);throwsOnCancel=true;assert.throws(()=>input.abortAllPresses(),/cancel failed/);assert(!input.getState(1).down && !input.getState(2).down,'both slots reset even when cancellation throws');
throwsOnCancel=false;input.setAutoTargetEnabled(true,{persist:false});hold();input.pressEnd(1);assert(alignment && !holdActive,'release can be queued while alignment is pending');input.abortPress(1);assert(canceledAlignment,'cancellation cleans a released-but-pending alignment');alignment.runAttack();assert(!holdActive,'canceled alignment cannot start a delayed windup');
console.log('combat terrain policy and interrupted input recovery checks passed');

let actionLocked = true; // Simulates the bandage-owned shared lock across all input routes.
context.window.CharacterActionLocks = { isLocked: () => actionLocked };
input.setAutoTargetEnabled(false, { persist:false });
const tapsBeforeLock = tapCount; // No tap should commit while the bandage owns both hands.
input.pressStart(1); input.pressEnd(1); input.fireTap(2); hold();
assert.equal(tapCount, tapsBeforeLock);
assert.equal(holdActive, false);
assert.equal(input.getState(1).down, false);
actionLocked = false; hold(); assert(holdActive);
actionLocked = true; input.pressEnd(1); assert(!holdActive, 'lock acquired mid-hold cancels instead of releasing a strike');
actionLocked = false; input.setAutoTargetEnabled(true, { persist:false }); input.fireTap(1);
actionLocked = true; alignment.runAttack(); assert.equal(tapCount, tapsBeforeLock, 'delayed tap alignment rechecks the lock');
actionLocked = false; input.setAutoTargetEnabled(false, { persist:false }); input.pressStart(1); input.pressEnd(1);
assert.equal(tapCount, tapsBeforeLock + 1, 'bandage completion restores ordinary attack input');

let interruptedBandages = 0; // An attack owns the next action after releasing only the bandage lock.
context.window.BandageSystem = {cancel(reason){assert.equal(reason,'attack');if(actionLocked){actionLocked=false;interruptedBandages++;}}};
actionLocked=true;
const beforeInterruptTap = tapCount; // Same press must both stop healing and execute its attack.
input.pressStart(1);input.pressEnd(1);
assert.equal(interruptedBandages,1);
assert.equal(tapCount,beforeInterruptTap+1,'attack interrupts bandaging without swallowing the tap');
actionLocked=true;hold();
assert.equal(interruptedBandages,2);
assert(holdActive,'held attack starts after interrupting bandaging');
input.cancelPress(1);
actionLocked=true;input.fireTap(2);
assert.equal(interruptedBandages,3);
assert.equal(tapCount,beforeInterruptTap+2,'direct/mobile tap interrupts bandaging too');

let gruntDelay = 1; // Simulates the vocal runtime's shared duration gate.
context.window.CombatVocalizations = {attackStartDelayS:()=>gruntDelay};
const beforeQueued = tapCount; // Repeated taps retain the first pending start instead of firing or accumulating attacks.
input.fireTap(1); input.fireTap(1); input.update(0.01);
assert.equal(tapCount,beforeQueued);
assert.equal(input.queueSnapshot().length,1);
gruntDelay=0; input.update(0.01); input.update(0.01);
assert.equal(tapCount,beforeQueued+1,'queued tap fires exactly once after the grunt duration');

gruntDelay=1; hold(); input.pressEnd(1);
assert(!holdActive,'held windup waits for the grunt gate');
assert(input.getState(1).releaseQueued,'early release is remembered while waiting');
gruntDelay=0; input.update(0.01);
assert(!holdActive,'queued early release completes after the windup starts');
assert(!input.getState(1).releaseQueued);
gruntDelay=1; input.fireTap(1); input.abortAllPresses(); gruntDelay=0; input.update(0.01);
assert.equal(tapCount,beforeQueued+1,'blur/holster cancellation clears queued taps');
gruntDelay=1; hold(); input.pressEnd(1); input.cancelPress(1); gruntDelay=0; input.update(0.01);
assert(!holdActive,'canceled queued hold cannot start later');
gruntDelay=1; input.fireTap(1); actionLocked=true; input.update(0.01); actionLocked=false; gruntDelay=0; input.update(0.01);
assert.equal(tapCount,beforeQueued+1,'new action locks discard buffered attacks');
gruntDelay=1; hold(); input.pressEnd(1); input.setAutoTargetEnabled(true,{persist:false}); gruntDelay=0; input.update(0.01);
assert(input.getState(1).alignmentPending,'buffered hold hands off to alignment');
input.cancelPress(1); alignment.runAttack();
assert(!holdActive,'cancellation after queue-to-alignment handoff prevents delayed windup');
input.setAutoTargetEnabled(false,{persist:false});
const tapsBeforeSwitch = tapCount; // A buffered swing must never land after the weapon is put away.
let activeTool = 'weapon';
context.window.Combat.deps.getActiveTool = () => activeTool;
gruntDelay=1; input.fireTap(1); activeTool='hoe'; input.update(0.01); gruntDelay=0; activeTool='weapon'; input.update(0.01);
assert.equal(tapCount,tapsBeforeSwitch,'switching tools drops a buffered weapon attack');
gruntDelay=1; input.fireTap(1); clock += 10000; gruntDelay=0; input.update(0.01);
assert.equal(tapCount,tapsBeforeSwitch,'a buffered attack that outlived any swing (e.g. paused indoors) is dropped');
gruntDelay=1; input.fireTap(1); gruntDelay=0; input.update(0.01);
assert.equal(tapCount,tapsBeforeSwitch+1,'ordinary buffered taps still fire');
console.log('grunt-duration input queue checks passed');

let queueOpen = false; // Legacy strike-pose readiness must no longer prevent buffering during windup.
context.window.CombatVocalizations = {attackStartDelayS:()=>gruntDelay, attackQueueOpen:()=>queueOpen};
const tapsBeforeWindow = tapCount; // The first accepted attack wins across both weapon inputs.
gruntDelay=1; input.fireTap(1); input.fireTap(2); input.fireTap(1);
assert.equal(input.queueSnapshot().join(','),'1','windup accepts exactly one shared buffered attack');
input.update(0.01);
assert.equal(tapCount,tapsBeforeWindow,'buffered attack cannot interrupt the current windup');
gruntDelay=0; input.fireTap(2); // A fresh press between gate clearance and queue drain cannot overtake the reservation.
assert.equal(tapCount,tapsBeforeWindow);
input.update(0.01); input.update(0.01);
assert.equal(tapCount,tapsBeforeWindow+1,'first buffered press fires once when the gate clears');
assert.equal(input.queueSnapshot().length,0);
gruntDelay=1; queueOpen=true; input.fireTap(2); input.fireTap(1);
assert.equal(input.queueSnapshot().join(','),'2','either slot can reserve the shared buffer during the strike hold');
gruntDelay=0; input.update(0.01); input.update(0.01);
assert.equal(tapCount,tapsBeforeWindow+2,'strike-hold buffer fires once at the existing gate');

gruntDelay=1; queueOpen=false;
const holdsBeforeBuffer=holdStarts; // A buffered heavy can release early without being replaced by further presses.
hold(1); input.pressEnd(1); input.fireTap(2); input.pressStart(1); input.pressEnd(1);
assert.equal(input.queueSnapshot().join(','),'1');
assert(input.getState(1).releaseQueued);
gruntDelay=0; input.update(0.01);
assert.equal(holdStarts,holdsBeforeBuffer+1);
assert.equal(holdActive,false);
assert.equal(input.getState(1).releaseQueued,false);

gruntDelay=1; hold(2); input.pressEnd(2); clock+=10000; input.update(0.01);
assert.equal(input.queueSnapshot().length,0,'expired hold drops the reservation');
assert.equal(input.getState(2).releaseQueued,false,'expired hold clears its early release');
assert.equal(input.getState(2).alignmentPending,false);
gruntDelay=0; input.update(0.01);
assert.equal(holdStarts,holdsBeforeBuffer+1,'expired heavy cannot start after the gate clears');

let currentWeaponKey = 'hatchet'; // Direct weapon swaps can leave the tool category unchanged.
context.window.Combat.deps.currentWeaponKey = () => currentWeaponKey;
gruntDelay=1; input.fireTap(1); currentWeaponKey='fishingspear'; gruntDelay=0; input.update(0.01);
assert.equal(tapCount,tapsBeforeWindow+2,'a reservation cannot transfer to a different weapon');
assert.equal(input.queueSnapshot().length,0);
delete context.window.Combat.deps.currentWeaponKey;

let contextOwnsInput=false; // Preserve interaction precedence even for a windup-buffered tap.
context.window.GameplayInputRouter={isAttackBlocked:()=>contextOwnsInput};
gruntDelay=1; input.fireTap(1); contextOwnsInput=true; input.update(0.01);
contextOwnsInput=false; gruntDelay=0; input.update(0.01);
assert.equal(tapCount,tapsBeforeWindow+2,'context takeover cancels the early buffer');
delete context.window.GameplayInputRouter;
// An expired reservation must not eat the first input after a stall, even before update().
gruntDelay=1; input.fireTap(1); clock+=10000; input.fireTap(2);
assert.equal(input.queueSnapshot().join(','),'2','new input replaces an expired reservation without waiting for a frame');
gruntDelay=0; input.update(0.01);
assert.equal(tapCount,tapsBeforeWindow+3);

const previousSlotLookup=context.window.Combat.loadout.getSlot; // Simulate an actual loadout edit without replacing the equipped weapon.
let tapAbilityId='test';
context.window.Combat.loadout.getSlot=slot=>slot==='tap1'?tapAbilityId:previousSlotLookup(slot);
gruntDelay=1; input.fireTap(1); tapAbilityId='different'; input.fireTap(2);
assert.equal(input.queueSnapshot().join(','),'2','changed loadout frees the pending slot');
gruntDelay=0; input.update(0.01);
assert.equal(tapCount,tapsBeforeWindow+4);
context.window.Combat.loadout.getSlot=previousSlotLookup;

const previousAbilityLookup=context.window.Combat.abilities.get; // A registry may return a fresh object for the same stable ID.
context.window.Combat.abilities.get=id=>({...previousAbilityLookup(id)});
gruntDelay=1; hold(1); input.pressEnd(1); gruntDelay=0; input.update(0.01);
assert.equal(holdStarts,holdsBeforeBuffer+2,'same-ID ability lookups do not reject a legitimate hold');
assert.equal(holdActive,false);
context.window.Combat.abilities.get=previousAbilityLookup;

gruntDelay=1; hold(1); input.pressEnd(1); throwsOnEnd=true; gruntDelay=0;
assert.throws(()=>input.update(0.01),/release failed/);
assert.equal(input.getState(1).holdStarted,false,'throwing buffered release cannot strand the held state');
assert.equal(input.getState(1).releaseQueued,false);
assert.equal(input.queueSnapshot().length,0);
throwsOnEnd=false;

gruntDelay=1; hold(2); input.pressEnd(2); input.setAutoTargetEnabled(true,{persist:false}); gruntDelay=0; input.update(0.01);
const obsoleteAlignment=alignment; // Even if a cancelled callback arrives during a later press, it cannot start its stale hold.
input.cancelPress(2); input.pressStart(2); const startsBeforeObsolete=holdStarts;
obsoleteAlignment.runAttack();
assert.equal(holdStarts,startsBeforeObsolete,'cancelled alignment cannot resurrect during a newer press');
input.cancelPress(2); input.setAutoTargetEnabled(false,{persist:false});

gruntDelay=1; input.fireTap(1); context.window.Combat.deps.getHeldMode=()=> 'none'; gruntDelay=0; input.update(0.01);
assert.equal(tapCount,tapsBeforeWindow+4,'stowed equipment cancels even if activeTool is still weapon');
delete context.window.Combat.deps.getHeldMode;
context.window.Combat.deps.player.prone=true; gruntDelay=1; input.fireTap(1);
assert.equal(input.queueSnapshot().length,0,'prone direct taps cannot reserve a future attack');
context.window.Combat.deps.player.prone=false; gruntDelay=0;
console.log('single shared attack buffer across windup, strike and hold: ok');

// A fixed mounted loadout has an intentionally empty Action 2 tap slot.
// Empty must mean no attack, not a fallback to the ordinary melee swing.
let mountActive = true; // Simulates the mount-owned input context independently of the melee ability registry.
let legacySwingCount = 0; // Detects whether an unslotted mounted Action 2 accidentally falls through to ordinary melee.
const originalSlotGetter = context.window.Combat.loadout.getSlot;
context.window.Combat.loadout.isMounted = () => mountActive;
context.window.Combat.loadout.getSlot = slot => slot === 'tap2' ? null : originalSlotGetter(slot); // Action 2 is empty in both contexts; only on-foot input may use its legacy fallback.
context.window.Combat.deps.fireLegacyWeaponAction = () => { legacySwingCount++; };
input.setAutoTargetEnabled(true, { persist: false });
alignment = null;
input.fireTap(2);
assert.equal(legacySwingCount, 0, 'an empty mounted Action 2 tap never fires the on-foot legacy swing');
const mountedTapBefore = tapCount;
input.fireTap(1);
assert.equal(tapCount, mountedTapBefore + 1, 'fixed mounted Action 1 tap fires its assigned attack');
assert.equal(alignment, null, 'mounted attacks bypass on-foot target-alignment requests');
hold(1);
assert.equal(holdActive, true, 'fixed mounted heavy hold starts immediately instead of waiting for on-foot alignment');
assert.equal(alignment, null, 'mounted heavy holds never request on-foot target alignment');
input.cancelPress(1);
mountActive = false;
input.setAutoTargetEnabled(false, { persist: false }); // On-foot fallback executes immediately only when the optional alignment assist is disabled.
input.fireTap(2);
assert.equal(legacySwingCount, 1, 'ordinary on-foot legacy fallback remains available outside mounted context');
delete context.window.Combat.loadout.isMounted;
context.window.Combat.loadout.getSlot = originalSlotGetter;
console.log('mounted empty slot and alignment bypass checks passed');
