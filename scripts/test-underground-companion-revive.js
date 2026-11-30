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
const win = {};
for (const path of ['docs/js/companion-downed.js', 'docs/js/corpse-hold-loot.js']) {
  new Function('window', 'performance', read(path))(win, { now: () => 1000 });
}
const TILE = 64;
const player = { x: 1000, y: 1000, health: 100 };
const companion = { isCompanion: true, stableRole: 'companion', stableId: 'wolf', master: player,
  name: 'Moro', x: 1040, y: 1000, health: 40, maxHealth: 40, avatarRef: { group: {} } };
const reticle = { col: 16, row: 15 };
const corpseButton = { action: 'corpse_hold_loot', label: 'Hold to Search' };
let corpseLoots = 0;
const corpse = { id: 'corpse', holdSeconds: 2, getButtons: () => [corpseButton],
  onAction: () => { corpseLoots++; return { ok: true }; } };
let area = '';
let allowHold = true;
let corpsePresent = true;
let playerDown = false;
let held = false;
win.PlayerDowned = { isDowned: () => playerDown };
win.GameplayInputRouter = { canOfferWorldAction: button => allowHold || (button.action || button) !== 'corpse_hold_loot' };
win.DenNestSystem = { currentAimedNest: () => null };
win.GridTileAccessors = { getActiveGrid: () => [] };
win.HudUpdate = { contextualActionLabel: action => action };
win.CompanionDowned.init({ player, TILE, companionObjects: [companion], getCurrentArea: () => area });
const context = () => ({
  window: win, currentArea: area, heldMode: 'tool', activeTool: 'sword',
  sitInteraction: null, furniturePlacementModeArmed: () => false,
  getReticleTile: () => reticle, ruinEntranceAt: () => null, farmEditMode: false,
  nearbyNpcWalker: null, _pendingSpotTransition: null,
  _isBuildingArea: () => true, _isCavernBuildingArea: () => area !== 'map_i_dev_random_ruin',
  getCorpseObjectAt: () => corpsePresent ? corpse : null,
  getCorpseObjectForAction: () => corpsePresent ? corpse : null,
  _lastOfferedCorpseId: null, _buildingInteractables: new Map(),
  eligibleWorldButtons: buttons => buttons.filter(b => win.GameplayInputRouter.canOfferWorldAction(b)),
  toolActions: { sword: ['slash'] }, actionLabels: { slash: ['x'] },
  attackActionIconHTML: () => 'x', canUseAction: () => true, campfireActionButtons: () => null,
});
const invoke = (body, env) => new Function(...Object.keys(env), body)(...Object.values(env));
const buttons = () => invoke(promptSource + '\nreturn computeActionButtonsImpl({ reticle });', { ...context(), reticle });
const target = () => invoke('return ({' + holdSource + '}).getAimedHoldCorpse();', context());
win.CorpseHoldLoot.init({ getActiveAction: () => 'corpse_hold_loot',
  getActionHeldDown: () => held, getAimedHoldCorpse: target });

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
  assert(!buttons().some(b => /Revive/.test(b.label)), 'downed player cannot revive');
  assert.equal(target(), null, 'downed player cannot begin a hold');
  playerDown = false;
  companion.areaId = 'other-map';
  assert.equal(buttons()[0], corpseButton, 'companion in another area does not claim the slot');
  assert.equal(target(), corpse);
  companion.areaId = area;
  companion.x = player.x + 600;
  assert.equal(buttons()[0], corpseButton, 'out-of-reach companion does not claim the slot');
  companion.x = 1040;
  held = true;
  win.CorpseHoldLoot.update(3.9);
  assert(companion._downed, 'not revived before the base four-second hold');
  win.CorpseHoldLoot.update(0.2);
  assert(!companion._downed && companion.health === 20, 'shared hold revives in place at half Health');
  assert.equal(companion.x, 1040);
  assert.equal(corpseLoots, 0, 'reviving never loots the neighboring corpse');
  held = false;
  win.CorpseHoldLoot.update(0);
  assert.equal(buttons()[0], corpseButton, 'normal corpse prompt returns immediately');
  assert.equal(target(), corpse);
}
corpsePresent = false;
area = 'map_i_cavern_test';
assert.equal(buttons()[0].action, 'slash', 'normal cavern combat fallback is preserved');
console.log('Underground companion revive prompt and shared hold tests passed.');
