#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const game = fs.readFileSync(path.join(__dirname, '../docs/game.js'), 'utf8');
const bridge = fs.readFileSync(path.join(__dirname, '../docs/js/alcohol-gameplay-bridge.js'), 'utf8');
const stances = fs.readFileSync(path.join(__dirname, '../docs/js/weapon-tool-stances.js'), 'utf8');
// Execute the production queue, strike, recovery and bridge functions with minimal visual dependencies.
const native = game.slice(game.indexOf('function beginHeldDrinkAnimation('), game.indexOf('function getPlayerDrinkSourceTransform('));
const holderStart = game.indexOf('function updateHeldItemHolder(');
const holder = game.slice(holderStart, game.indexOf('        const throwAnimation =', holderStart)) +
  '        _heldItemPlane = {}; _heldItemKey = item.key; heldItemHolder.visible = true; }';
const consumption = bridge.slice(bridge.indexOf('function commitDrinkByKey('), bridge.indexOf('function commitHeldConsumable('));
const stanceFns = stances.slice(stances.indexOf('function idleBodyYawSnapshot('), stances.indexOf('  function init(injectedDeps)'));
const run = new Function('assert', `
  const inventory = { potion: 3, flask: 1 };
  const document = { hidden: false };
  const performance = { now: () => 1000 };
  const PLAYER_ACTION_LOCK_ID = 'player';
  const copy = { copy() {} };
  const heldItemHolder = { position: copy, quaternion: copy, scale: copy, visible: false };
  const toolHolder = { visible: true };
  let _quickHeldDrink = null, _heldDrinkPhase = null, _heldDrinkProgress = 0, _heldDrinkApply = null;
  let _heldDrinkApplied = false, _heldThrowAimT = 0, _heldItemPlane = null, _heldItemKey = null;
  let _heldDrinkAnimDuration = 0, _heldAttachStamp = 0;
  const _heldDrinkIdleStart = { position: copy, quaternion: copy, scale: copy };
  let menuOpen = false, dialogueOpen = false, paused = false, currentArea = 'farm';
  let sceneTransDir = 0, cutscenePreviewActive = false;
  const player = { health: 100, prone: false, dodging: false }; // Simulated actual pose owner.
  let heldChargeInputId = 'action1', actionHeldDown = true, chargeCancels = 0, swingCancels = 0;
  let heldMode = 'tool', activeTool = 'ranged', activeItemIndex = 8;
  const deps = { getHeldMode: () => heldMode, getActiveTool: () => activeTool, equipmentSlots: { weapon: 'sword' }, TOOL_ITEM_DEFS: { sword: {} } };
  const combatVisualState = null, idleStances = { lightWeapon: { bodyYaw: 17 } };
  const weaponIdleClass = () => 'light';
  let locked = false, otherLocked = false, strikes = 0, quickPotionActive = false, consumeLockUntil = 0;
  let saves = 0, outcome = null;
  const window = {
    HeldActionAnimations: { drink: { durationS: 1, windupFrac: 0.38, strikeFrac: 0.62 } },
    FormatUtils: { clamp: (n, a, b) => Math.max(a, Math.min(b, n)) },
    CharacterActionLocks: {
      acquire() { locked = true; return { release() { locked = false; } }; },
      isLocked() { return false; },
      isLockedIgnoringOwner() { return otherLocked; },
    },
    AlchemySystem: {
      POTION_ITEMS: { potion: { recipeId: 'heal' }, flask: { recipeId: 'throw' } },
      RECIPE_DEFS: { heal: { useMode: 'drink' }, throw: { useMode: 'throw' } },
      drinkPotion(key) { strikes++; inventory[key]--; return { ok: true }; },
    },
  };
  const itemDeps = { inventory, queueQuickHeldDrinkAnimation, saveMemberWorldData() { saves++; } };
  function getInventoryStackItems() { return [{key: 'potion'}, {key: 'flask'}]; }
  function getVisibleInventoryItem() { throw Error('Quick potion must use the exact override item'); }
  function applyHeldDrinkPose() {}
  function cancelPlayerToolAnimationForInteraction() {}
  function interruptBandagingForAction() {}
  function cancelChargeAction() { chargeCancels++; }
  function cancelWeaponSwingHold() { swingCancels++; }
  ${native}
  ${holder}
  ${consumption}
  ${stanceFns}
  window.HobunjiDrunkGameplayBridge = { isQuickPotionActive: () => quickPotionActive };
  const done = result => { outcome = result; };
  assert.equal(queueQuickPotion('flask', done), false);
  assert.equal(queueQuickPotion('missing', done), false);
  otherLocked = true; // Controller still owns selection synchronously.
  assert.equal(queueQuickPotion('potion', done), true);
  assert.equal(locked, true, 'Action lock must be synchronous with selection');
  assert.equal(strikes, 0);
  assert.equal(queueQuickPotion('potion', done), false);
  otherLocked = false;
  assert.equal(updateQuickHeldDrink(0.3), true);
  assert.equal(locked, true);
  assert.equal(heldItemHolder.visible, true);
  assert.equal(toolHolder.visible, false);
  assert.equal(heldChargeInputId, null);
  assert.equal(actionHeldDown, false);
  assert.equal(chargeCancels, 1);
  assert.equal(swingCancels, 1);
  assert.equal(strikes, 0);
  assert.equal(updateQuickHeldDrink(0.4), true);
  assert.equal(strikes, 1);
  assert.equal(inventory.potion, 2);
  assert.equal(heldItemHolder.visible, true);
  assert.equal(updateQuickHeldDrink(0.4), false);
  assert.equal(heldItemHolder.visible, false);
  assert.equal(locked, false);
  assert.equal(quickPotionActive, false);
  assert.equal(outcome.ok, true);
  assert.equal(saves, 1);
  assert.equal(activeTool, 'ranged');
  assert.equal(heldMode, 'tool');
  assert.equal(activeItemIndex, 8);
  assert.equal(queueQuickPotion('potion', done), true);
  updateQuickHeldDrink(0.2);
  currentArea = 'town';
  assert.equal(updateQuickHeldDrink(0.5), false);
  assert.equal(strikes, 1);
  assert.equal(locked, false);
  assert.equal(outcome.reason, 'interrupted');
  assert.equal(outcome.ok, false);
  assert.equal(queueQuickPotion('potion', done), true);
  updateQuickHeldDrink(0.7);
  menuOpen = true;
  assert.equal(updateQuickHeldDrink(0.4), false);
  assert.equal(strikes, 2);
  assert.equal(outcome.ok, true);
  assert.equal(quickPotionActive, false);
  assert.equal(locked, false);
  menuOpen = false;
  assert.equal(queueQuickPotion('potion', done), true);
  player.prone = true;
  assert.equal(updateQuickHeldDrink(0.8), false, 'Knockdown before strike cancels');
  assert.equal(strikes, 2);
  assert.equal(locked, false);
  assert.equal(queueQuickPotion('potion', done), false, 'Cannot drink while prone');
  player.prone = false;
  assert.equal(queueQuickPotion('potion', done), true);
  updateQuickHeldDrink(0.2);
  sceneTransDir = 1;
  assert.equal(updateQuickHeldDrink(0.8), false, 'Scene fade cancels before consumption');
  assert.equal(strikes, 2);
  assert.equal(locked, false);
  sceneTransDir = 0;
  assert.equal(queueQuickPotion('potion', done), true);
  inventory.potion = 0;
  assert.equal(updateQuickHeldDrink(0.8), false, 'Missing stack before start cancels');
  assert.equal(strikes, 2);
  assert.equal(locked, false);
  inventory.potion = 1;
  activeTool = 'weapon';
  assert.equal(stanceEngaged(), true);
  assert.equal(idleBodyYawSnapshot().yawDeg, 17);
  assert.equal(queueQuickPotion('potion', done), true);
  assert.equal(updateQuickHeldDrink(0.2), true);
  assert.equal(stanceEngaged(), false, 'Hidden weapon must not drive knee sink');
  assert.equal(idleBodyYawSnapshot().yawDeg, 0, 'Hidden weapon must not turn the drink pose');
  assert.equal(updateQuickHeldDrink(0.9), false);
  assert.equal(stanceEngaged(), true);
  assert.equal(idleBodyYawSnapshot().yawDeg, 17);
  assert.equal(strikes, 3);
`);
run(assert);
console.log('Quick potion native animation and consumption checks passed.');
