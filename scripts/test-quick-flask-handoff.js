#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const game = fs.readFileSync(path.join(__dirname, '../docs/game.js'), 'utf8');
const flask = fs.readFileSync(path.join(__dirname, '../docs/js/alchemy-flasks.js'), 'utf8');
const routerSource=fs.readFileSync(path.join(__dirname,'../docs/js/world-action-input-claims.js'),'utf8'); // Real physical arbitration.
// Use the actual native equipment handoff and the entire production flask owner, with rendering adapters only mocked.
const native = game.slice(game.indexOf('function quickHeldDrinkInterrupted('), game.indexOf('// Claim actions immediately;'));
const windupStart = game.indexOf('startThrowWindup: itemKey => {');
const windup = game.slice(windupStart, game.indexOf('        refreshItemScroll:', windupStart)); // Include the production neutral-to-strike-to-recovery adapters.
const gate = game.match(/canThrowRangedFlask:(\(\)=>[\s\S]*?),\n\s*getHeldWorldPosition:/)[1]; // Exercise the actual native adapter.
const input = game.slice(game.indexOf('let heldRangedCombatInput = null;'),game.indexOf('      function physicalGameplayExecutor(')); // Exercise the real press/release owner, not only the flask API.
const selectedItem = game.slice(game.indexOf('function getActiveInventoryItem('),game.indexOf('      function cycleActiveInventoryItem(')); // Production selection, including inventory reordering.
const run = new Function('assert', 'require', `
  const inventory = { flask3: 1, flask0: 3, potion: 1, other: 1 }; // Strongest stack is exhausted on the first throw.
  const ITEM_DEFS={flask0:{label:'Venom Flask'},flask3:{label:'Venom Flask III'},flask2:{label:'Venom Flask II'}}; // Real item-definition authority for fallback.
  const player = { x: 0, y: 0, angle: 0, health: 100, dodging: false };
  let heldMode = 'tool', activeTool = 'ranged', activeItemIndex = 0, currentArea = 'farm';
  let _quickHeldDrink = null, _heldDrinkPhase = null, _heldThrowAimT = 0, _heldThrowAnimProgress = 0;
  let quickFlaskPinnedItem=null; // Native temporary selection pin.
  let equipmentSelectionEpoch=0, _heldItemPlane=null, _heldThrowReleased=false, _heldThrowTapAnimation=null; // Real adapter state, including explicit equipment ownership.
  let sceneTransDir = 0, cutscenePreviewActive = false, menuOpen = false, dialogueOpen = false, paused = false;
  let heldChargeInputId = null, actionHeldDown = false;
  const PLAYER_ACTION_LOCK_ID = 'player';
  let interactionLocked = false, bandageCancels = 0; // Simulates a competing pose owner.
  let rangedAction = null, thrownInput = false, staged = false; // Simulated ranged hand ownership.
  const gear = {rangedFlaskLoadout:['venom'],rangedFlaskSelected:0}; // Character-scoped loadout.
  const holderSamples = []; // Native adapter displays the neutral bottle and samples the exact strike before launch.
  let restored = [], launched = [], outcomes = [], scans = 0;
  const toolHolder = { visible: true }, heldItemHolder = { visible: false };
  const events = [], listeners = {};
  const document = { hidden: false, dispatchEvent(event) { events.push(event); }, addEventListener(name, fn) { listeners[name] = fn; } };
  const addEventListener = (name, fn) => { listeners[name] = fn; };
  const CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init.detail; } };
  let clock=1000, nextTimer=0, arcMode=null, arcOpens=0, arcCommits=0, arcCloses=0; // Deterministic physical gesture adapters.
  let sitInteraction=null, safeRoom=false, loadingArea=false, wheelInvalidations=0, registrationPending=false, omittedKey=null, staleHeldInput=false, heldAborts=0; // Native room and late inventory-registration fixtures.
  const performance = { now: () => clock };
  const pendingTimers=new Map(), toasts=[];
  const setTimeout=fn=>{pendingTimers.set(++nextTimer,fn);return nextTimer;};
  const clearTimeout=id=>pendingTimers.delete(id);
  const ridingRopeControl=()=>false, desktopTapWindowMs=()=>350, areaLoadingGeneration=()=>loadingArea;
  const showToast=message=>toasts.push(message);
  class Vec {
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    setScalar(n) { return this.set(n,n,n); }
  }
  class Group {
    constructor() { this.children = []; this.position = new Vec(); this.rotation = new Vec(); this.scale = new Vec(); this.userData = {}; }
    add(node) { node.parent = this; this.children.push(node); }
    remove(node) { this.children = this.children.filter(child => child !== node); node.parent = null; }
  }
  class Mesh extends Group { constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; } }
  class Geometry { constructor() { this.attributes = {}; } dispose() {} }
  class Material { constructor(options) { Object.assign(this, options); } dispose() {} }
  const scene = new Group();
  const window = {
    _desktopSelectionArc:{currentMode:()=>arcMode,openEntries:()=>{arcMode='entries:ranged-flasks';arcOpens++;},releaseSelection:()=>{arcCommits++;arcMode=null;},close:()=>{arcCloses++;arcMode=null;}},
    HudUpdate: { refreshItemScroll() {} },
    HeldActionAnimations: {throwFlask:{durationS:.5,strikeFrac:.56}},
    HeldItemActionInput:{isActive:()=>staleHeldInput,abort:()=>{staleHeldInput=false;heldAborts++;}},
    CharacterActionLocks: { isLocked: () => interactionLocked },
    TribalGreatCamps:{isSafeRoom:()=>safeRoom},
    InventoryWheelList:{invalidate:()=>{wheelInvalidations++;registrationPending=false;}},
    Combat: {hasPlayerStagedAction:()=>staged},
    RangedWeapons: {playerActionState:()=>rangedAction,cancelPlayerAction:()=>{rangedAction=null;},cancelPlayerHold(){}},
    HobunjiRangedWeaponArchetypes: {ownsThrownInput:()=>thrownInput,cancelThrownCharge:()=>{thrownInput=false;}},
    AlchemySystem: {
      POTION_ITEMS: { flask3: { recipeId:'venom', potencyTier:3 }, flask0: { recipeId:'venom', potencyTier:0 }, potion:{ recipeId:'drink' } },
      RECIPE_DEFS: { venom:{ id:'venom',useMode:'throw',splashRadius:2 }, drink:{ id:'drink',useMode:'drink' } },
      parseBrewedItemKey:key=>key==='flask2'?{recipeId:'venom',potencyTier:2}:null,
      ensureRecipeItemDef: (id,tier) => 'flask' + tier,
      potionCategoryState:()=>({flasks:{items:Object.keys(inventory).filter(key=>key.startsWith('flask')).map(itemKey=>({itemKey}))}}),
    },
  };
  function getInventoryStackItems() { scans++; return Object.keys(inventory).filter(key => inventory[key] > 0 && key!==omittedKey && !(registrationPending&&key==='flask2')).map(key => ({key})); }
  ${selectedItem}
  function interruptBandagingForAction() { bandageCancels++; }
  function abortHeldDrinkAnimation(){_heldDrinkPhase=null;}
  function updateHeldItemHolder(dt, item) { const shown=item||getActiveInventoryItem(); if(shown){_heldItemPlane ||= {visible:true};holderSamples.push({key:shown.key, aim:_heldThrowAimT, progress:_heldThrowAnimProgress});} }
  function cancelChargeAction() {}
  function cancelWeaponSwingHold() {}
  function cancelPlayerToolAnimationForInteraction() {}
  function releaseManualClothingForEquipmentSwitch() {}
  function refreshActionBar() {}
  function setActiveTool(slot, opts) { restored.push({slot,silent:opts.silent}); heldMode = 'tool'; activeTool = slot; }
  ${native}
  ${input}
  ${routerSource}
  ${flask}
  const F = window.AlchemyFlasks;
  F.init({
    THREE: { Group, Mesh, RingGeometry:Geometry, SphereGeometry:Geometry, MeshBasicMaterial:Material },
    TILE:64, inventory, getPlayer:() => player, getCurrentArea:() => currentArea, getActiveScene:() => scene,
    getSelectedItemKey:() => heldMode === 'item' ? getActiveInventoryItem()?.key || null : null,
    getEquipmentSelectionToken:()=>equipmentSelectionEpoch,
    equipQuickFlask, restoreQuickFlask, canContinueQuickFlask,
    getGearInventory:()=>gear, canThrowRangedFlask:${gate},
    ${windup}
    makeFlaskProjectile:key => { launched.push({key,count:inventory[key]}); return new Mesh(new Geometry(), new Material({})); },
    getHeldWorldPosition:() => ({x:0,y:1,z:0}),
    clampInventoryStack:key => { if (inventory[key] <= 0) delete inventory[key]; },
    refreshItemScroll(){}, refreshActionBar, saveMemberWorldData(){},
  });
  require(${JSON.stringify(path.join(__dirname,'load-thrown-flight.js'))})(window, { player, getCurrentArea:() => currentArea, getActiveScene:() => scene }); // Real thrown-weapon flight.
  const finish = result => outcomes.push(result);
  assert.equal(F.selectQuickFlask('potion', finish), false);
  assert.equal(F.selectQuickFlask('absent', finish), false);
  assert.equal(F.selectQuickFlask('flask3', finish), true);
  assert.equal(heldMode, 'item');
  assert.equal(getActiveInventoryItem().key, 'flask3');
  assert.equal(inventory.flask3, 1);
  assert.equal(F.diagnostics().aiming, false);
  assert.equal(F.selectQuickFlask('flask0', finish), false);
  assert.equal(F.beginAim(), true);
  assert.deepEqual(holderSamples, [{key:'flask3',aim:0,progress:0}], 'Aiming displays the exact bottle in neutral before the automated throw');
  assert.equal(bandageCancels, 1);
  assert.equal(F.confirmThrow(), true);
  F.update(.27);
  assert.equal(inventory.flask3, 1, 'No debit before release frame');
  assert.equal(heldMode, 'item');
  F.update(.02);
  assert.equal(inventory.flask3, undefined, 'Exactly the last selected potency is debited');
  assert.equal(inventory.flask0, 3);
  assert.deepEqual(launched, [{key:'flask3',count:1}]);
  assert.equal(F.diagnostics().projectileCount, 1, 'Exactly one projectile launched at the authored strike');
  assert.equal(heldMode, 'item', 'Empty-hand recovery owns the throw until the animation completes');
  assert.equal(F.diagnostics().phase,'recovering');
  assert.equal(holderSamples.at(-1).progress,.56, 'Native adapter sampled the exact strike before debit');
  F.update(0,.22); // Pose recovery uses the attack clock, not a second projectile update.
  assert.equal(heldMode, 'tool');
  assert.equal(activeTool, 'ranged');
  assert.equal(_heldThrowAimT, 0);
  assert.equal(_heldThrowAnimProgress, 0);
  assert.deepEqual(restored, [{slot:'ranged',silent:true}]);
  assert.deepEqual(outcomes, [{reason:'flask-release',ok:true,restored:true,priorSlot:'ranged'}]);
  assert.equal(F.isQuickFlaskActive(), false);
  currentArea = 'cave';
  F.update(0); // Dispose previous flight without running impact effects.
  activeTool = 'weapon';
  assert.equal(F.selectQuickFlask('flask0', finish), true);
  assert.equal(F.beginAim(), true);
  assert.equal(F.cancelAim(), true);
  assert.equal(heldMode, 'tool');
  assert.equal(activeTool, 'weapon');
  assert.equal(inventory.flask0, 3);
  assert.equal(outcomes.at(-1).ok, false);
  assert.equal(outcomes.at(-1).restored, true);
  assert.equal(F.selectQuickFlask('flask0', finish), true);
  assert.equal(F.beginAim(), true);
  assert.equal(F.confirmThrow(), true);
  player.dodging = true;
  F.update(.3);
  assert.equal(inventory.flask0, 3, 'Dodge during windup does not consume');
  assert.equal(heldMode, 'tool');
  player.dodging = false;
  assert.equal(F.selectQuickFlask('flask0', finish), true);
  equipmentSelectionEpoch++; activeItemIndex = getInventoryStackItems().findIndex(entry => entry.key === 'other');
  F.update(0);
  assert.equal(heldMode, 'item', 'Manual item replacement must not be overwritten by stale restoration');
  assert.equal(getActiveInventoryItem().key, 'other');
  assert.equal(outcomes.at(-1).restored, false);
  heldMode = 'tool';
  assert.equal(F.selectQuickFlask('flask0', finish), true);
  listeners.blur();
  assert.equal(heldMode, 'tool', 'Focus loss cancels a ready flask even before aiming');
  assert.equal(inventory.flask0, 3);
  assert.equal(F.selectQuickFlask('flask0', finish), true);
  assert.equal(F.beginAim(), true);
  assert.equal(F.confirmThrow(), true);
  interactionLocked = true;
  F.update(.3);
  assert.equal(inventory.flask0, 3, 'Competing action/tool ownership cancels a release before debit');
  assert.equal(heldMode, 'tool');
  assert.equal(outcomes.at(-1).ok, false);
  interactionLocked = false;
  const scansBeforeIdle = scans;
  F.update(0);
  assert.equal(scans, scansBeforeIdle, 'No added inventory scans when no quick flask is readied');
  // Ordinary item-menu flasks must not return to combat equipment.
  heldMode = 'item';
  activeItemIndex = getInventoryStackItems().findIndex(entry => entry.key === 'flask0');
  const priorRestores = restored.length;
  assert.equal(F.beginAim(), true);
  assert.equal(F.confirmThrow(), true);
  F.update(.27); F.update(.02); F.update(0,.22);
  assert.equal(inventory.flask0, 2);
  assert.equal(heldMode, 'item');
  assert.equal(restored.length, priorRestores);
  currentArea='farm'; F.update(0); // Retire ordinary flask flight before the next case.
  heldMode='tool'; activeTool='ranged';
  staged=true;
  assert.equal(F.throwSelectedRangedFlask(),false,'Unrelated staged action retains ownership');
  assert.equal(F.rangedFlaskDebug().lastAttempt.reason,'action-blocked');
  staged=false; interactionLocked=true;
  assert.equal(F.throwSelectedRangedFlask(),false,'Hard interaction lock still blocks ranged flask');
  interactionLocked=false;
  rangedAction={phase:'recovering'}; thrownInput=true;
  assert.equal(F.throwSelectedRangedFlask(),true,'Ranged flask supersedes ranged recovery and held/queued thrown input');
  assert.equal(rangedAction,null); assert.equal(thrownInput,false);
  assert.equal(F.throwSelectedRangedFlask(),false,'Duplicate tap cannot double throw');
  assert.equal(F.rangedFlaskDebug().lastAttempt.reason,'flask-already-active');
  assert.equal(F.rangedFlaskDebug().lastThrow.phase,'windup');
  assert.equal(inventory.flask0,2);
  F.update(.27); F.update(.02); F.update(0,.22);
  assert.equal(inventory.flask0,1); assert.equal(heldMode,'tool'); assert.equal(activeTool,'ranged');
  assert.equal(F.rangedFlaskDebug().lastThrow.phase,'released');
  gear.rangedFlaskLoadout=[];
  assert.equal(F.throwSelectedRangedFlask(),false);
  assert.equal(F.rangedFlaskDebug().lastAttempt.reason,'empty-selected-slot');
  // Physical RB taps during a frame hitch must not silently open the selection arch.
  gear.rangedFlaskLoadout=['venom']; currentArea='cave'; F.update(0);
  const controllerTap=combatInputExecutor('controller:Button5');
  assert.equal(controllerTap('combatInput','press'),true);
  assert.equal(pendingTimers.size,0,'Controller uses observed still-down samples, never a wall-clock timer');
  clock+=500; // The release was observed after a long frame, with no held sample past the threshold.
  assert.equal(controllerTap('combatInput','release'),true);
  assert.equal(F.rangedFlaskDebug().lastInput.reason,'throw-started');
  assert.equal(arcOpens,0);
  F.update(.27);F.update(.02);F.update(0,.22);
  assert.equal(inventory.flask0,undefined);
  assert.equal(F.rangedFlaskDebug().lastThrow.phase,'released');
  inventory.flask0=1;currentArea='farm';F.update(0);
  const controllerHold=combatInputExecutor('controller:Button5');
  controllerHold('combatInput','press');clock+=350;
  assert.equal(heldRangedCombatInput.openIfHeld(clock),true);
  assert.equal(heldRangedCombatInput.openIfHeld(clock+10),true);
  assert.equal(arcOpens,1,'Repeated held samples never reset the chosen highlight');
  controllerHold('combatInput','release');
  assert.equal(arcCommits,1);assert.equal(inventory.flask0,1);
  const keyboard=combatInputExecutor('keyboard:KeyQ');
  keyboard('combatInput','press');
  assert.equal(pendingTimers.size,1);
  heldRangedCombatInput.openFlasks(); // Mouse wheel opens early.
  assert.equal(pendingTimers.size,0,'Early wheel open clears the pending hold timer');
  keyboard('combatInput','cancel');
  assert.equal(arcCloses,1);assert.equal(inventory.flask0,1);
  gear.rangedFlaskLoadout=[];
  const empty=combatInputExecutor('keyboard:KeyQ');
  empty('combatInput','press');empty('combatInput','release');
  assert.equal(F.rangedFlaskDebug().lastInput.reason,'empty-selected-slot');
  assert.match(toasts.at(-1),/Assign a flask/);
  gear.rangedFlaskLoadout=['venom'];
  // An unrelated legacy recipe/context failure must not prevent flask ownership resolution.
  inventory.obsoletePotion=1;
  window.AlchemySystem.POTION_ITEMS.obsoletePotion={recipeId:'removed'};
  window.AlchemySystem.potionCategoryState=()=>{throw Error('unrelated restorative query');};
  const touch=combatInputExecutor('touch-combat:2');
  touch('combatInput','press');touch('combatInput','release');
  assert.equal(F.rangedFlaskDebug().lastInput.reason,'throw-started');
  F.update(.27);F.update(.02);F.update(0,.22);
  assert.equal(inventory.flask0,undefined);
  assert.equal(inventory.obsoletePotion,1);
  // Existing inventory indices can shift under a temporary flask without a manual equipment change.
  inventory.flask0=2; currentArea='cave';F.update(48);
  assert.equal(F.throwSelectedRangedFlask(),true,'reordered stack fixture begins');
  delete inventory.potion; // Earlier stack disappears while winding up.
  assert.equal(getActiveInventoryItem().key,'flask0');
  F.update(.27);F.update(.02);F.update(0,.22);
  assert.equal(inventory.flask0,1);assert.equal(heldMode,'tool');
  currentArea='farm';F.update(0);
  assert.equal(F.throwSelectedRangedFlask(),true,'lost stock fixture begins');
  delete inventory.flask0;
  F.update(.1);
  assert.equal(heldMode,'tool','Lost stock must restore the ranged weapon, not leave the hands in item mode');
  assert.equal(F.rangedFlaskDebug().lastThrow.restored,true);
  assert.equal(F.rangedFlaskDebug().lastThrow.ok,false);
  inventory.flask0=1;
  const changed=combatInputExecutor('controller:Button5');
  changed('combatInput','press');equipmentSelectionEpoch++;
  changed('combatInput','release');
  assert.equal(F.rangedFlaskDebug().lastInput.reason,'equipment-changed');
  assert.equal(inventory.flask0,1);
  const failedHold=combatInputExecutor('controller:Button5');
  failedHold('combatInput','press');clock+=400;
  const openEntries=window._desktopSelectionArc.openEntries;
  window._desktopSelectionArc.openEntries=()=>{};
  assert.equal(heldRangedCombatInput.openIfHeld(clock),false);
  window._desktopSelectionArc.openEntries=openEntries;
  assert.equal(heldRangedCombatInput.openIfHeld(clock+16),false,'Rejected hold cannot retry on the next frame');
  failedHold('combatInput','release');
  assert.equal(F.rangedFlaskDebug().lastInput.reason,'selector-unavailable');
  assert.equal(F.isQuickFlaskActive(),false);
  assert.equal(inventory.flask0,1);
  // Simulate a payload-only registration missing from the otherwise valid wheel cache.
  inventory.flask2=1;registrationPending=true;
  assert.equal(F.throwSelectedRangedFlask(),true,'Late restored flask definition is repaired before use');
  assert.equal(wheelInvalidations,1);assert.equal(getActiveInventoryItem().key,'flask2');
  F.cancelQuickFlask('test');delete inventory.flask2;
  assert.equal(heldMode,'tool');
  safeRoom=true;
  assert.equal(F.throwSelectedRangedFlask(),false,'Direct API respects the safe-room combat restriction');
  const forbidden=combatInputExecutor('keyboard:KeyQ');
  assert.equal(forbidden('combatInput','press'),false);
  assert.equal(inventory.flask0,1);
  safeRoom=false;
  const loadingGesture=combatInputExecutor('controller:Button5');
  assert.equal(loadingGesture('combatInput','press'),true);
  loadingArea=true;
  loadingGesture('combatInput','release');
  assert.equal(F.rangedFlaskDebug().lastInput.reason,'input-blocked');
  assert.equal(inventory.flask0,1);
  assert.equal(F.isQuickFlaskActive(),false);
  loadingArea=false;
  assert.equal(F.throwSelectedRangedFlask(),true,'Transition cancellation begins with a real draw');
  loadingArea=true;
  F.update(.3);
  assert.equal(heldMode,'tool','A loading transition cancels the throw and restores equipment');
  assert.equal(inventory.flask0,1,'Transition cancellation never spends a bottle');
  loadingArea=false;
  // A flask visible in the explicit loadout need not appear in the ordinary item wheel.
  omittedKey='flask0'; staleHeldInput=true; _heldDrinkPhase='pausedAtWindup'; _heldThrowAimT=2;
  assert.equal(F.throwSelectedRangedFlask(),true,'Owned flask remains drawable when wheel filtering omits it');
  assert.equal(getActiveInventoryItem().key,'flask0');
  assert.equal(lastQuickFlaskHandoff.wheelFallback,true);
  assert.equal(lastQuickFlaskHandoff.stale.heldInput,true);
  assert.equal(heldAborts,1);assert.equal(_heldDrinkPhase,null);
  F.cancelQuickFlask('test');
  assert.equal(heldMode,'tool');assert.equal(inventory.flask0,1);
  omittedKey=null;
  _quickHeldDrink={};
  assert.equal(F.throwSelectedRangedFlask(),false,'A genuine quick drink is not cancelled by the fallback');
  assert.equal(lastQuickFlaskHandoff.reason,'quick-drink-in-progress');
  _quickHeldDrink=null;
  // Use the production router and pointer adapter to exercise exclusive cross-device ownership.
  const R=window.GameplayInputRouter, pointerEvents={};
  const button={addEventListener:(name,fn)=>{pointerEvents[name]=fn;}};
  const pointerSource='touch-combat:12';
  const pointerExecutor=combatInputExecutor(pointerSource);
  R.bindPointerGesture(button,'combatInput','touch-combat',{exclusive:true,
    press:()=>pointerExecutor('combatInput','press'),
    release:()=>pointerExecutor('combatInput','release'),
    cancel:()=>pointerExecutor('combatInput','cancel')});
  const keyboardSource='keyboard:KeyQ';
  const edge={source:keyboardSource,exclusive:true};
  assert.equal(R.routePhysical('combatInput','press',edge,combatInputExecutor(keyboardSource)),true);
  pointerEvents.pointerdown({pointerId:12});
  assert.equal(R.hasPhysical(pointerSource),false,'Touch cannot steal keyboard gesture');
  pointerEvents.pointerup({pointerId:12});
  assert.equal(R.hasPhysical(keyboardSource),true);
  R.routePhysical(null,'cancel',edge);
  pointerEvents.pointerdown({pointerId:12});
  assert.equal(R.hasPhysical(pointerSource),true);
  assert.equal(R.routePhysical('combatInput','press',edge,combatInputExecutor(keyboardSource)),false,'Keyboard cannot steal touch gesture');
  pointerEvents.lostpointercapture({pointerId:12});
  assert.equal(R.hasPhysical(pointerSource),false);
  assert.equal(F.isQuickFlaskActive(),false);
  assert.equal(R.snapshot().exclusiveActionOwners.length,0);
  assert.equal(inventory.flask0,1);
`);
run(assert, require);
console.log('Quick flask native handoff, release, cancellation and ordinary-item regressions passed.');
