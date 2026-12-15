'use strict';

// Boot-time regression for optional Stable/Gear storage. Extracts and executes
// the real game.js initialization branches, including legacy-save fallbacks.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const game = fs.readFileSync('docs/game.js', 'utf8'); // Production character boot is authoritative.

function between(start, end) {
  const from = game.indexOf(start); // Start of the actual block being exercised.
  assert(from >= 0, 'game.js block not found: ' + start);
  const until = game.indexOf(end, from + start.length); // End marker deliberately excludes the following unrelated boot block.
  assert(until > from, 'game.js block boundary not found: ' + end);
  return game.slice(from, until);
}

const stableBoot = between(
  'stable = Array.isArray(playerData.stable) ? playerData.stable.map(s => ({ ...s })) : [];',
  '// Backfill genotype-less stable entries from older saves',
); // Restores saved role assignments without forcing available or stowed creatures into empty slots.

function restoredStable(playerData) {
  const context = {
    playerData, stable: [], activeCompanionId: null, activeMountId: null, activeShoulderPetId: null,
    window: { CreatureGenetics: { makeDefaultGenotype: () => ({ sizeClass: 'medium' }) } },
    companionAiTypeForKind: () => 'companion',
    Date,
  }; // Exactly the free identifiers in the Stable startup block.
  vm.runInNewContext(stableBoot, context);
  return context;
}

const stored = [{ id: 'sleeping_hound', kind: 'dabinggi-hound', name: 'Sleeping Hound', stowed: true },
  { id: 'mount_one', kind: 'gar-wolf', name: 'Mount One', stowed: false }]; // A character has stored their companion and left every role unequipped.
const emptyRoles = restoredStable({ stable: stored, activeCompanionId: null, activeMountId: null, activeShoulderPetId: null });
assert.equal(emptyRoles.activeCompanionId, null, 'reload must not automatically equip the first Stable animal');
assert.equal(emptyRoles.activeMountId, null, 'reload must not auto-equip a mount');
assert.equal(emptyRoles.stable[0].stowed, true, 'the saved companion must remain stowed');
assert.equal(emptyRoles.stable[0].id, stored[0].id, 'stowing preserves creature identity');
assert.notEqual(emptyRoles.stable[0], stored[0], 'boot creates a separate character snapshot');
const chosen = restoredStable({ stable: stored, activeCompanionId: 'sleeping_hound', activeMountId: 'mount_one' });
assert.equal(chosen.activeCompanionId, 'sleeping_hound', 'valid explicitly saved assignment remains readable');
assert.equal(chosen.activeMountId, 'mount_one', 'valid mount selection is preserved');
const fresh = restoredStable({ stable: [], activeCompanionId: null });
assert.equal(fresh.stable[0].id, 'stable_bingo', 'starter remains available in the Stable');
assert.equal(fresh.activeCompanionId, null, 'starter ownership never auto-selects a ground companion');
const legacyStable = restoredStable({});
assert.equal(legacyStable.activeCompanionId, null, 'legacy missing selection stays empty');

const assignRole = between('function _autoAssignStableRole(entry)', '// Tool item definitions:'); // Uses the real acquisition policy.
const assignContext = { activeCompanionId: null, activeMountId: null, activeShoulderPetId: null,
  window: { CreatureGenetics: { stableEntryRole: entry => entry.role } } };
vm.runInNewContext(assignRole + "\n_autoAssignStableRole({ id: 'dog', role: 'companion' }); _autoAssignStableRole({ id: 'mount', role: 'mount' }); _autoAssignStableRole({ id: 'pet', role: 'shoulderPet' });", assignContext);
assert.equal(assignContext.activeCompanionId, null, 'acquiring a companion does not select it');
assert.equal(assignContext.activeMountId, 'mount', 'mount auto-assignment remains unchanged');
assert.equal(assignContext.activeShoulderPetId, 'pet', 'shoulder pet auto-assignment remains unchanged');

const gearBoot = between(
  "const savedEquipmentSlots = playerData.equipmentSlots && typeof playerData.equipmentSlots === 'object'",
  "// A cutscene preview's ephemeral profile",
); // Executes equipment restore, explicit empty slots, and legacy starter defaults as shipped.

function restoredGear(savedSlots, gearOverrides = {}) {
  const slots = { hoe: null, shovel: null, axe: null, pick: null, harpoon: null, weapon: null,
    ranged: null, instrument: null, whistle: null, adventuring: null }; // Nulls reproduce the live slot map before character hydration.
  const gearInventory = {
    tools: { hoe_nativeCopper: true, bronzehoe: true, pickshovel_nativeCopper: true,
      hatchet_nativeCopper: true, hatchet: true, crossbow: true },
    whistles: [{ id: 'whistle_bingo' }],
    ...gearOverrides,
  }; // Starter-equipment ownership deliberately includes available alternatives to archived tools.
  const context = { playerData: { equipmentSlots: savedSlots }, equipmentSlots: slots, gearInventory };
  vm.runInNewContext(gearBoot, context);
  return context;
}

const onboarding = fs.readFileSync('docs/onboarding-core.js', 'utf8'); // Run actual character creation and player-ready handoff.
function onboardingBlock(start, end) {
  const from = onboarding.indexOf(start);
  const until = onboarding.indexOf(end, from + start.length);
  assert(from >= 0 && until > from, 'onboarding block not found: ' + start);
  return onboarding.slice(from, until);
}
const creatorContext = {
  _creatorSession: null, _state: { nickname: 'Test Farmer', appearance: { cosmetics: {}, bodyColors: {} }, appliedDyes: {} },
  _saveMeta: { characters: [], worlds: [] }, _el: null, window: {},
  uid: () => 'char_test', genPlayerId: () => 'player_test',
  starterEquippedCosmetics: () => [], starterClothDyes: () => [], selectedClothDye: () => null,
  makeDefaultStats: () => ({}), getFarmhandPermissions: () => ({}),
  makeDefaultWorld: id => ({ id: 'world_test', ownerCharacterId: id, members: { [id]: { packClothing: [] } } }),
  CustomEvent: class { constructor(type, { detail }) { this.type = type; this.detail = detail; } },
}; // Stub only unrelated UI, world data and persistence services.
let savedMeta, savedProfile, readyEvent; // Capture serialized writes and the live event separately.
creatorContext.saveSaveMeta = meta => { savedMeta = JSON.parse(JSON.stringify(meta)); };
creatorContext.saveProfile = profile => { savedProfile = JSON.parse(JSON.stringify(profile)); };
creatorContext.document = { dispatchEvent(event) { readyEvent = event; } };
vm.runInNewContext(
  onboardingBlock('  function makeDefaultGear()', '  function ensureCharacterStarterFlute')
  + onboardingBlock('  function _complete() {', '  // Lightweight fallback name/genotype')
  + '\n_complete();', creatorContext);
assert.equal(readyEvent.type, 'hobunjiPlayerReady', 'creator emits the actual startup event');
const starterSlots = readyEvent.detail.equipmentSlots; // Real live profile sent to game startup.
const starterTools = readyEvent.detail.gearInventory.tools; // Real gear produced by the creator.
const expectedStarterSlots = { hoe: 'hoe_nativeCopper', shovel: 'pickshovel_nativeCopper',
  axe: 'hatchet_nativeCopper', pick: 'pickshovel_nativeCopper', harpoon: 'fishingspear_nativeCopper',
  weapon: 'hatchet_nativeCopper', instrument: 'flute' };
assert.deepEqual(savedMeta.characters[0].equipmentSlots, expectedStarterSlots, 'assignments are saved on the character');
assert.deepEqual(savedProfile.equipmentSlots, expectedStarterSlots, 'assignments are saved in the live profile');
assert.notEqual(starterSlots, creatorContext._saveMeta.characters[0].equipmentSlots, 'live slot changes cannot mutate the creator record by reference');
for (const [slot, key] of Object.entries(expectedStarterSlots)) {
  assert.equal(starterSlots[slot], key, slot + ' assigned by character creation');
  assert.equal(starterTools[key], true, slot + ' is backed by an owned starter tool');
}
assert.equal(Object.hasOwn(starterSlots, 'ranged'), false, 'creator leaves the existing ranged boot default intact');
const bootTools = { ...starterTools }; // Test ownership after the real boot-time ranged grants.
vm.runInNewContext(between('gearInventory.tools.crossbow ??= true;', 'if (!gearInventory.clothing)'), { gearInventory: { tools: bootTools } });
const freshGear = restoredGear(starterSlots, { tools: bootTools, whistles: [] });
for (const [slot, key] of Object.entries(expectedStarterSlots)) {
  assert.equal(freshGear.equipmentSlots[slot], key, slot + ' survives first boot');
}
assert.equal(freshGear.equipmentSlots.ranged, 'crossbow', 'starting ranged weapon remains the existing Crossbow');

// Execute the real preview weapon persistence against the new character.
// The creator may replace the melee assignment, but must not discard utility slots.
const previewSource = fs.readFileSync('docs/js/onboarding-character-creation-weapon-view-fix.js', 'utf8');
const previewStart = previewSource.indexOf('  function persistWeaponSelection(event)');
const previewEnd = previewSource.indexOf('  function syncModelAndWeapon()', previewStart);
assert(previewStart >= 0 && previewEnd > previewStart, 'preview persistence function exists');
for (const choice of ['hoe_nativeCopper', 'hatchet_nativeCopper', 'fishingspear_nativeCopper', 'pickshovel_nativeCopper']) {
  const store = { hobunjiSaveMeta: JSON.stringify(savedMeta) }; // Simulate persisted metadata during the creator handoff.
  const profile = JSON.parse(JSON.stringify(savedProfile)); // Independent run for each available preview weapon.
  const liveWindow = { __hobunjiPlayerProfile: profile };
  vm.runInNewContext(previewSource.slice(previewStart, previewEnd) + '\npersistWeaponSelection({ detail: profile });', {
    profile, window: liveWindow, ensureWeaponChoice: () => ({ itemKey: choice }), updateStatus() {},
    localStorage: { getItem: key => store[key], setItem: (key, value) => { store[key] = value; } },
  });
  const expected = { ...expectedStarterSlots, weapon: choice }; // Only melee assignment may change.
  const persisted = JSON.parse(store.hobunjiSaveMeta).characters[0].equipmentSlots;
  assert.deepEqual(JSON.parse(JSON.stringify(profile.equipmentSlots)), expected, 'preview preserves all live slots: ' + choice);
  assert.deepEqual(persisted, expected, 'preview preserves all saved character slots: ' + choice);
  assert.deepEqual(JSON.parse(store.hobunjiPlayerProfile).equipmentSlots, expected, 'preview persists live profile: ' + choice);
  const restored = restoredGear(persisted, { tools: bootTools, whistles: [] }).equipmentSlots;
  for (const [slot, key] of Object.entries(expected)) assert.equal(restored[slot], key, slot + ' survives preview and boot');
  assert.equal(restored.ranged, 'crossbow', 'preview selection does not change ranged default');
}

const intentionallyEmpty = restoredGear({
  hoe: null, shovel: null, axe: null, pick: null, harpoon: null, weapon: null, ranged: null, whistle: null, instrument: null,
}, { tools: bootTools });
for (const slot of ['hoe', 'shovel', 'axe', 'pick', 'harpoon', 'weapon', 'ranged', 'whistle', 'instrument']) {
  assert.equal(intentionallyEmpty.equipmentSlots[slot], null, slot + ' explicitly empty remains empty after reload');
}
assert.equal(intentionallyEmpty.equipmentSlots.adventuring, 'torch', 'separate authored torch gateway default remains');

const archived = restoredGear({ weapon: 'hatchet_nativeCopper', ranged: 'crossbow', hoe: null },
  { tools: { hoe_nativeCopper: true, hatchet_nativeCopper: true, hatchet: true, crossbow: true },
    archivedTools: { hatchet_nativeCopper: true, crossbow: true }, whistles: [] });
assert.equal(archived.equipmentSlots.weapon, null, 'restored archived weapon never reaches a slot');
assert.equal(archived.equipmentSlots.ranged, null, 'restored archived ranged item never reaches a slot');
assert.equal(archived.equipmentSlots.hoe, null, 'separately saved empty hoe slot stays empty');

const legacy = restoredGear(undefined, {
  tools: { hoe_nativeCopper: true, pickshovel_nativeCopper: true,
    hatchet_nativeCopper: true, hatchet: true, crossbow: true },
  archivedTools: { hatchet_nativeCopper: true, crossbow: true },
});
assert.equal(legacy.equipmentSlots.hoe, 'hoe_nativeCopper', 'old saves without slots still receive the accessible starter hoe');
assert.equal(legacy.equipmentSlots.shovel, 'pickshovel_nativeCopper', 'old saves without slots still receive the starter shovel');
assert.equal(legacy.equipmentSlots.weapon, 'hatchet', 'legacy fallback skips the archived hatchet and uses an available alternative');
assert.equal(legacy.equipmentSlots.ranged, null, 'legacy starter assignments skip archived ranged weapons');
assert.equal(legacy.equipmentSlots.whistle, 'whistle_bingo', 'legacy uninitialized whistle slot still gets its starter');

const preserved = restoredGear({ weapon: 'hatchet', whistle: 'whistle_bingo' });
assert.equal(preserved.equipmentSlots.weapon, 'hatchet', 'explicit assigned accessible weapon survives reload');
assert.equal(preserved.equipmentSlots.whistle, 'whistle_bingo', 'explicit assigned whistle survives reload');

const clothingBoot = between(
  'window.EquipmentPanel.ensureGearClothingCollection();',
  'window.DyeSystem.ensureCollection();',
); // Boot sanitization runs after canonical physical clothing migration, before avatar rendering.
function restoreClothing(gear) {
  let saves = 0; // Verifies repaired worn records are immediately persisted.
  const context = {
    gearInventory: gear,
    window: { EquipmentPanel: { ensureGearClothingCollection() {} } },
    saveGearInventory: () => { saves++; },
  };
  vm.runInNewContext(clothingBoot, context);
  return saves;
}
const oldHat = { uid: 'hat_old', slot: 'hat', archived: true, colorA: { h: 55 } };
const visibleTorso = { uid: 'tunic', slot: 'torso', archived: false };
const clothingGear = { clothing: { hat: oldHat, torso: visibleTorso }, clothingItems: [oldHat, visibleTorso] };
assert.equal(restoreClothing(clothingGear), 1, 'repairing a worn archived garment performs one save');
assert.equal(clothingGear.clothing.hat, null, 'stored garment is no longer worn after reload');
assert.equal(clothingGear.clothing.torso, visibleTorso, 'unrelated worn clothing stays equipped');
assert.equal(clothingGear.clothingItems[0].colorA.h, 55, 'archive keeps the original garment and its dyes');
assert.equal(restoreClothing(clothingGear), 0, 'a repaired save does not cause repeated writes');

console.log('Optional Stable/Gear boot: saved nulls, archived equipment, legacy defaults, worn-clothing repair passed');
