'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');

// Exercise the actual action selector and hold callback with the real revive modules.
const read = path => fs.readFileSync(path, 'utf8');
const source = read('docs/game.js');
const between = (start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert(from >= 0 && to > from, 'production integration must exist');
  return source.slice(from, to);
};
const promptSource = between('function computeActionButtonsImpl(', '      // Fallback anchor for interactibles');
const holdSource = between('getAimedHoldCorpse: () => {', '        showToast,\n      });');
const reviveSource = between('getAimedHoldRevive: holdTargetId => {', '        getAimedHoldCorpse: () => {');
const win = {};
for (const path of ['docs/js/companion-downed.js', 'docs/js/corpse-hold-loot.js', 'docs/js/remote-player-state.js', 'docs/js/actor-registry.js']) {
  new Function('window', 'performance', read(path))(win, { now: () => 1000 });
}
const TILE = 64;
const player = { x: 1000, y: 1000, health: 100 };
const companion = { isCompanion: true, stableRole: 'companion', stableId: 'wolf', master: player,
  name: 'Moro', x: 1040, y: 1000, health: 40, maxHealth: 40, avatarRef: { group: {} } };
const reticle = { col: 16, row: 15 };
const corpseButton = { action: 'corpse_hold_loot', label: 'Hold to Search', requiresHold: true, holdTargetId: 'corpse' };
let corpseLoots = 0;
const corpse = { id: 'corpse', holdSeconds: 2, getButtons: () => [corpseButton],
  onAction: () => { corpseLoots++; return { ok: true }; } };
let area = '';
let allowHold = true;
let corpsePresent = true;
let playerDown = false;
let held = false;
let combat = false;
let nearbyNpcWalker = null;
let playerLocked = false;
const companions = [companion];
win.StableAnimalProgression = { findStableEntry: id => companions.find(pet => pet.stableId === id) || null };
win.ActorRegistry.registerPlayer(player, { local: true });
win.ActorRegistry.setLocalAreaResolver(() => area);
win.PlayerDowned = { isDowned: () => playerDown };
new Function('window', read('docs/js/world-action-input-claims.js'))(win);
const router = win.GameplayInputRouter;
router.configure({ isInCombat: () => combat });
win.DenNestSystem = { currentAimedNest: () => null };
win.GridTileAccessors = { getActiveGrid: () => [] };
win.HudUpdate = { contextualActionLabel: action => action };
win.CompanionDowned.init({ player, TILE, companionObjects: companions, getCurrentArea: () => area });
const context = () => ({
  window: win, currentArea: area, heldMode: 'tool', activeTool: 'sword',
  sitInteraction: null, furniturePlacementModeArmed: () => false,
  getReticleTile: () => reticle, ruinEntranceAt: () => null, farmEditMode: false,
  nearbyNpcWalker, _pendingSpotTransition: null,
  player, menuOpen: false, dialogueOpen: false, paused: false, sceneTransDir: 0,
  ridingRopeControl: () => null, areaLoadingGeneration: () => playerLocked, PLAYER_ACTION_LOCK_ID: 'player',
  isPlayerInCombat: () => combat, npcDialogueButton: () => ({ action: 'npc_talk', label: 'Talk' }),
  isSmithyNpcInBronzeworks: () => false, isGeneralStoreNpcOnDuty: () => false, isCarpenterNpcOnDuty: () => false,
  _isBuildingArea: () => true, _isCavernBuildingArea: () => area !== 'map_i_dev_random_ruin',
  getCorpseObjectAt: () => corpsePresent ? corpse : null,
  getCorpseObjectForAction: () => corpsePresent ? corpse : null,
  _lastOfferedCorpseId: null, _buildingInteractables: new Map(),
  eligibleWorldButtons: buttons => buttons.filter(b => (allowHold || b.action !== 'corpse_hold_loot') && win.GameplayInputRouter.canOfferWorldAction(b)),
  toolActions: { sword: ['slash'] }, actionLabels: { slash: ['x'] },
  attackActionIconHTML: () => 'x', canUseAction: () => true, campfireActionButtons: () => null,
});
const invoke = (body, env) => new Function(...Object.keys(env), body)(...Object.values(env));
const buttons = () => invoke(promptSource + '\nreturn computeActionButtonsImpl({ reticle });', { ...context(), reticle });
const target = () => invoke('return ({' + holdSource + '}).getAimedHoldCorpse();', context());
const reviveTarget = id => invoke('return ({' + reviveSource + '}).getAimedHoldRevive(id);', { ...context(), id });
let visibleAction = 'corpse_hold_loot';
let targetOverride = undefined;
win.CorpseHoldLoot.init({ getActiveAction: () => visibleAction, getActionHeldDown: () => held,
  getAimedHoldCorpse: target, getAimedHoldRevive: id => targetOverride === undefined ? reviveTarget(id) : targetOverride });
// Exercise the actual game.js physical hold dispatcher, not only the router's internal claim API.
const prepareSource = between('function prepareWorldInput(', '      let heldWorldInputSource = null');
const prepare = id => invoke(prepareSource + '\nreturn prepareWorldInput(id);', {
  ...context(), id, currentArea: area, computeActionButtons: () => router.assignWorldInputs(buttons(), b => b.action === 'corpse_hold_loot'),
  worldInputForButton: b => b.worldInput,
});
const routeSource = between('function routePreparedWorldInput(', '      function dispatchWorldInputClaim(');
const route = invoke('let heldWorldInputSource = null, heldChargeInputId = null, actionHeldDown = false;\n' + routeSource + '\nreturn routePreparedWorldInput;', {
  window: win, campfireActionPresses: new Set(), heldItemActionPresses: new Set(),
  executeActionButton: button => { visibleAction = button.action; },
});

for (const map of ['map_i_cavern_test', 'map_i_dev_random_ruin']) {
  area = map;
  companion.areaId = area;
  companion.health = 0;
  assert(win.CompanionDowned.tryDown(companion));
  assert.match(buttons()[0].label, /Hold to Revive Moro/, map + ': revive prompt wins over a nearby corpse');
  assert.equal(buttons()[0].promptRoot, companion.avatarRef.group, 'world prompt anchors to the companion');
  assert.equal(target().id, 'companion-revive:wolf', 'the hold resolves to the offered companion, not the corpse');
  allowHold = false;
  assert(!buttons().some(b => /Revive/.test(b.label)), 'combat/input gate still blocks the prompt');
  allowHold = true;
  playerDown = true;
  assert.match(buttons()[0].label, /Hold to Revive Moro/, 'a downed player beside the companion can revive it');
  assert.equal(reviveTarget('companion-revive:wolf').id, 'companion-revive:wolf', 'and can begin the hold');
  companion.x = player.x + 100; // Within standing reach, too far to reach while crawling.
  assert(!buttons().some(b => /Revive/.test(b.label)), 'a downed player must crawl right up to it');
  assert.equal(reviveTarget('companion-revive:wolf'), null);
  companion.x = 1040;
  playerDown = false;
  companion.areaId = 'other-map';
  assert.equal(buttons()[0], corpseButton, 'companion in another area does not claim the slot');
  assert.equal(target(), corpse);
  companion.areaId = area;
  companion.x = player.x + 600;
  assert.equal(buttons()[0], corpseButton, 'out-of-reach companion does not claim the slot');
  companion.x = 1040;
  held = true;
  assert(route('interactA', buttons()[0], 'controller:X'));
  win.CorpseHoldLoot.update(29.9);
  assert(companion._downed, 'one rally second remains after 59 pulses with no natural ticks');
  win.CorpseHoldLoot.update(0.2);
  assert(!companion._downed && companion.health === 20, 'shared hold revives in place at half Health');
  assert.equal(companion.x, 1040);
  assert.equal(corpseLoots, 0, 'reviving never loots the neighboring corpse');
  router.routePhysical(null, 'release', { source: 'controller:X' });
  held = false;
  win.CorpseHoldLoot.update(0);
  assert.equal(buttons()[0], corpseButton, 'normal corpse prompt returns immediately');
  assert.equal(target(), corpse);
}
corpsePresent = false;
area = 'map_i_cavern_test';
assert.equal(buttons()[0].action, 'slash', 'normal cavern combat fallback is preserved');
// Reproduce combat/arch oscillation using the real router rather than the legacy test stub.
combat = true;
companion.areaId = area;
companion.health = 0;
assert(win.CompanionDowned.tryDown(companion));
const reviveButton = buttons()[0];
assert.match(reviveButton.label, /Revive Moro/, 'direct revive remains offered in combat');
assert.equal(reviveButton.holdTargetId, 'companion-revive:wolf');
assert(router.canOfferWorldAction(corpseButton), 'ordinary corpse looting is available in combat');
assert(!router.canOfferWorldAction({ action: 'corpse_hold_loot', holdTargetId: 'companion-totem:1,1' }), 'totem recall stays blocked');
held = true;
const start = (source = 'controller:X') => assert(route('interactA', reviveButton, source));
const release = (source = 'controller:X', phase = 'release') => { router.routePhysical(null, phase, { source }); held = false; win.CorpseHoldLoot.update(0); };
nearbyNpcWalker = { rec: { id: 'testNpc' } }; // A noncombat-only provider must not displace the revive prompt.
router.setClaims('npc-command-wheel', [{ actionId: 'interactA', label: 'Talk / Commands', onPress: () => { throw Error('NPC stole pet input'); } }]);
assert.equal(prepare('interactA').holdTargetId, reviveButton.holdTargetId, 'real press-time arbitration agrees with the revive prompt even over NPC claims');
router.clearClaims('npc-command-wheel');
start();
for (let i = 0; i < 59; i++) {
  combat = i % 2 === 0;
  visibleAction = combat ? 'slash' : 'corpse_hold_loot';
  assert.match(buttons()[0].label, /Revive Moro/, 'combat toggling does not hide the eligible revive even near an NPC');
  win.CorpseHoldLoot.update(0.5);
}
assert(companion._downed && win.CorpseHoldLoot.debugSnapshot().holdT === 29.5, 'HUD switching never resets captured revive');
win.CorpseHoldLoot.update(0.5);
assert(!companion._downed && companion.health === 20, 'revive completes in combat');
release();
nearbyNpcWalker = null;
companion.health = 0;
assert(win.CompanionDowned.tryDown(companion));
held = true; start();
win.CorpseHoldLoot.update(1);
win.CorpseHoldLoot.interrupt();
win.CorpseHoldLoot.update(5);
assert(companion._downed, 'actual damage still cancels a revive until release');
release();
held = true; start();
targetOverride = corpse;
win.CorpseHoldLoot.update(1);
targetOverride = undefined;
win.CorpseHoldLoot.update(5);
assert(companion._downed && corpseLoots === 0, 'invalid target cancels rather than reviving or looting a different target');
release();
held = true; start();
win.CorpseHoldLoot.update(3);
router.routePhysical(null, 'release', { source: 'controller:X' }); start();
win.CorpseHoldLoot.update(1);
assert(companion._downed && win.CorpseHoldLoot.debugSnapshot().holdT === 1, 'release/repress between ticks starts fresh');
assert.equal(win.CompanionDowned.debugSnapshot().downed[0].remainingS, 50, 'completed pulses survive interruptions and repress');
win.CorpseHoldLoot.update(25);
assert(!companion._downed);
release();
// A keyboard hold stays pinned to the original pet if a closer pet is downed.
companion.health = 0;
assert(win.CompanionDowned.tryDown(companion));
held = true; start('keyboard:KeyE');
win.CorpseHoldLoot.update(1);
const second = { ...companion, stableId: 'wolf2', name: 'Second', x: 1010, avatarRef: { group: {} }, _downed: false };
companions.push(second);
assert(win.CompanionDowned.tryDown(second));
assert.equal(buttons()[0].holdTargetId, 'companion-revive:wolf', 'arch also remains pinned while the original pet is in reach');
assert.equal(reviveTarget(reviveButton.holdTargetId).id, 'companion-revive:wolf');
win.CorpseHoldLoot.update(29);
assert(!companion._downed && second._downed, 'only the captured original pet revives');
release('keyboard:KeyE');
win.CompanionDowned.revive('wolf2');
companion.health = 0;
assert(win.CompanionDowned.tryDown(companion));
held = true; start();
win.CorpseHoldLoot.update(1);
playerLocked = true; win.CorpseHoldLoot.update(1);
playerLocked = false; win.CorpseHoldLoot.update(5);
assert(companion._downed, 'action lock cancels until release');
release('controller:X', 'cancel');
held = true; start();
win.CorpseHoldLoot.interrupt(); // Landed hit before the first frame.
win.CorpseHoldLoot.update(5);
assert(companion._downed, 'hit before first update cancels the exact gesture');
release();
combat = false;
visibleAction = 'corpse_hold_loot';
held = true; win.CorpseHoldLoot.update(5);
assert(companion._downed, 'a generic held input and stale arch label cannot start a rescue');
held = false; win.CorpseHoldLoot.update(0);
// A real ordinary corpse press must use the same ownership and action-lock checks as a direct revive.
win.CompanionDowned.revive('wolf'); corpsePresent = true; combat = true;
assert.equal(buttons()[0], corpseButton);
assert(route('interactA', corpseButton, 'keyboard:E'));
visibleAction = 'slash'; win.CorpseHoldLoot.update(1);
playerLocked = true; win.CorpseHoldLoot.update(1); playerLocked = false; win.CorpseHoldLoot.update(3);
assert.equal(corpseLoots, 0, 'an action lock cancels a captured corpse search until release');
release('keyboard:E');
assert(route('interactA', corpseButton, 'keyboard:E')); visibleAction = 'slash'; win.CorpseHoldLoot.update(2);
assert.equal(corpseLoots, 1, 'real underground search completes during combat without the arch owning it');
release('keyboard:E');
// A guest wins real Interact arbitration even with no downed pet.
const guest = { name: 'Guest', x: player.x + 40, y: player.y, areaId: area, health: 100, maxHealth: 100, physicalFeetY: 0 };
player.physicalFeetY = 0;
const guestId = win.ActorRegistry.registerPlayer(guest);
const guestRoot = { position: { y: 0 } };
win.RemotePlayerAvatar = { getWalker: p => p === guest ? { root: guestRoot } : null };
win.RemotePlayerState.applyHit(guest, 1000, 0, 0, 0, {});
assert(!win.CompanionDowned.hasDowned());
router.setClaims('npc-command-wheel', [{ actionId: 'interactA', label: 'Talk', onPress: () => { throw Error('NPC stole guest input'); } }]);
assert.equal(prepare('interactA').holdTargetId, 'player-revive:' + guestId, 'guest gets the same press-time priority as a pet');
assert.equal(buttons()[0].promptRoot, guestRoot, 'guest prompt anchors to actual rendered walker');
router.clearClaims('npc-command-wheel');
guest.areaId = 'other-area'; assert(!buttons().some(b => /Revive Guest/.test(b.label)));
guest.areaId = area; guest.physicalFeetY = 2; assert(!buttons().some(b => /Revive Guest/.test(b.label)), 'no through-floor rescue');
guest.physicalFeetY = 0;
win.THREE = { Vector3: class { set(x,y,z) { Object.assign(this,{x,y,z}); return this; } } };
let obstructed = true;
win.NearbyVolumeCollision = { segmentSightHit: () => obstructed ? { t: .5 } : null };
assert(!buttons().some(b => /Revive Guest/.test(b.label)), 'no through-wall rescue');
obstructed = false;
assert(route('interactA', buttons()[0], 'controller:X'));
const guestStartS = win.RemotePlayerState.remainingBleedOutS(guest);
win.CorpseHoldLoot.update(.49); assert.equal(win.RemotePlayerState.remainingBleedOutS(guest), guestStartS);
win.CorpseHoldLoot.update(.01); assert.equal(win.RemotePlayerState.remainingBleedOutS(guest), guestStartS + 1);
obstructed = true; win.CorpseHoldLoot.update(.5); obstructed = false;
win.CorpseHoldLoot.update(.5); assert.equal(win.RemotePlayerState.remainingBleedOutS(guest), guestStartS + 1, 'obstruction cancels gesture without erasing completed pulses');
release();
assert(route('interactA', buttons()[0], 'controller:X'));
for (let i=0; i<18 && win.RemotePlayerState.isDowned(guest); i++) {
  win.RemotePlayerState.update(.5); win.CorpseHoldLoot.update(.5);
}
assert(!win.RemotePlayerState.isDowned(guest) && guest.health === 50, 'normal countdown and hold pulses complete together');
release();

// Natural rally reaching zero during valid assistance stands up in place.
companion.x = player.x + 40; companion.y = player.y; companion.physicalFeetY = 0;
companion.health = 0; assert(win.CompanionDowned.tryDown(companion));
assert(route('interactA', buttons()[0], 'controller:X'));
win.CorpseHoldLoot.update(.5);
const petX = companion.x;
win.CompanionDowned.update(59);
assert(!companion._downed && companion.x === petX, 'passive finish during active assistance stays in place');
assert.equal(win.CompanionDowned.debugSnapshot().lastEvent.reason, 'hold-revive');
release();
companion.health = 0; assert(win.CompanionDowned.tryDown(companion));
const oldEpisode = reviveTarget('companion-revive:wolf');
assert(route('interactA', buttons()[0], 'controller:X'));
win.CorpseHoldLoot.update(.49);
win.CompanionDowned.revive('wolf'); companion.health = 0; assert(win.CompanionDowned.tryDown(companion));
assert(!oldEpisode.onRevivePulses(60), 'a stale callback cannot revive a newly downed pet');
win.CorpseHoldLoot.update(.51);
assert.equal(win.CompanionDowned.debugSnapshot().downed[0].remainingS, 60, 'a stale gesture cannot transfer cadence to a new downing');
release();
win.CompanionDowned.update(60);
assert.equal(win.CompanionDowned.debugSnapshot().lastEvent.reason, 'auto-revive', 'unassisted expiry still recalls the pet');
assert.notEqual(companion.x, petX);
console.log('Underground companion and guest revive prompt and shared hold tests passed.');
