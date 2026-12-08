'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const game = fs.readFileSync('docs/game.js', 'utf8');
let builds = 0, releases = 0, now = 0;
class Group {
  constructor() { this.children = []; this.visible = true; this.position = { set() {} }; this.scale = { set() {} }; }
}
const context = {
  THREE: { Group }, TILE: 32, currentArea: 'cliffs', scene: { remove() {} },
  performance: { now: () => now }, Math,
  CREATURE_DB: { herd: { modelWidth: 2, sprites: { idle: 'herd.png' }, maxHealth: 40, maxStamina: 50 } },
  window: {
    SCRATCHBONES_CONFIG: { game: { wildlifeStreaming: { wakeRadiusTiles: 14, releaseRadiusTiles: 18, releaseDelaySeconds: 2, promotionsPerFrame: 1 } } },
    GridTileAccessors: { getActiveScene: () => ({ add() {} }), getActiveGrid: () => [[]], getActiveCols: () => 80, getActiveRows: () => 80 },
    FormatUtils: { clamp: (v, min, max) => Math.max(min, Math.min(max, v)) },
    EntityDistanceLod: { isFar: (hidden, distance, wake, release) => hidden ? distance > wake : distance >= release },
    CreatureGenetics: { creatureSizeScale: () => ({ x: 1, y: 1 }), creatureGroundOffset: () => null, applyCreatureBillboardScale() {}, SPECIES_ALIAS: {} },
    CreatureGeneticsRender: { SPECIES: {} },
    PNGPlaneAvatar: { buildAnimalPlaneAvatarModel() { builds++; const group = new Group(); group.children = [{ position: {}, material: {} }, { position: {}, material: {} }]; return { group, dispose() { releases++; } }; } },
  },
  makeCharacterGroundShadow: () => new Group(), creatureGroundShadowRadii: () => ({ radiusX: 1, radiusZ: 1 }),
  tileSurfaceYInArea: () => 0, characterGroundShadowSurfaceOffset: () => 0, _markPngPlane() {},
  resolveCreatureGroundAnchorRatio: (_url, fn) => fn(1), creaturePlaneGroundOffset: () => 0,
  disposeCreaturePresentation: c => c.avatarRef.dispose(), localStorage: { getItem: () => null, setItem() {} },
};
vm.runInNewContext(fs.readFileSync('docs/js/actor-registry.js', 'utf8'), context); // The real creature factory now marks ownership through this registry.
const start = game.indexOf('      function makeCreatureEntity('), end = game.indexOf('      function despawnCreature(', start);
vm.runInNewContext(game.slice(start, end) + '\nthis.make = makeCreatureEntity; this.promote = createCreatureVisuals; this.retire = releaseCreatureVisuals;', context);
vm.runInNewContext(fs.readFileSync('docs/js/wildlife-visual-lod.js', 'utf8'), context);
const lod = context.window.WildlifeVisualLod;
lod.init({ createVisuals: context.promote, releaseVisuals: context.retire });
const animals = Array.from({ length: 24 }, (_, i) => context.make('herd', 100 + i, 100, { streamVisuals: true, areaIndexOwned: true, genotype: { original: i } }));
assert.equal(builds, 0, 'entering the zone tracks 24 adults without allocating 24 full rigs');
const roster = context.window.ActorRegistry.createHostileRoster();
for (const animal of animals) roster.add(animal);
context.window.ActorRegistry.hostileAreaIndex.setEnabled(true);
assert.equal(context.window.ActorRegistry.hostileAreaIndex.snapshot().tracked, 24, 'audited factory option grants index provenance');
const unowned = context.make('herd', 140, 100, { streamVisuals: true });
roster.add(unowned);
assert.equal(context.window.ActorRegistry.hostileAreaIndex.snapshot().uncertain, 1, 'unknown streaming producers are never silently indexed');
assert.equal('areaIndexOwned' in animals[0],false,'provenance stays off entity/save data');
roster.delete(unowned);
context.window.ActorRegistry.hostileAreaIndex.setEnabled(false);
const original = animals[0], genes = original.genotype, id = original.id;
original.health = 19;
lod.beginFrame();
assert.equal(lod.update(original, 10), false);
assert.equal(lod.update(animals[1], 10), true, 'the second calm promotion waits for the next frame');
assert.equal(builds, 1);
lod.beginFrame();
assert.equal(lod.update(animals[1], 10), false);
assert.equal(lod.update(original, 16), false, 'release hysteresis keeps a live actor stable beyond its wake radius');
assert.equal(lod.update(original, 20), true);
now = 2100;
lod.update(original, 20);
assert.equal(original._wildlifeVisualsReleased, true);
assert.equal(releases, 1);
assert.equal(original.health, 19);
assert.equal(original.genotype, genes);
assert.equal(original.id, id, 'retirement never rerolls identity or population data');
lod.beginFrame(); lod.update(original, 10);
assert.equal(original._wildlifeVisualsReleased, false);
assert.equal(builds, 3);
const fighter = animals[2]; fighter.state = 'chase';
assert.equal(lod.combatReleaseRadius(), 32, 'fighting animals have their own, wider release distance');
assert.equal(lod.update(fighter, 28), false, 'a fight inside the combat distance wakes immediately even after the frame promotion budget is spent');
let attackBusyChecks = 0; // Counts the combat eligibility checks made inside one streamed visibility update.
let wakeRadiusReads = 0; // Counts redundant reads of the authored distance across the two thresholds.
context.window.Combat = { animalAttacks: { isBusy() { attackBusyChecks++; return false; } } };
Object.defineProperty(context.window.SCRATCHBONES_CONFIG.game.wildlifeStreaming, 'wakeRadiusTiles', {
  configurable: true,
  get() { wakeRadiusReads++; return 14; },
});
assert.equal(lod.update(fighter, 31), false, 'combat hysteresis keeps a visible fighter stable just inside the release distance');
assert.equal(attackBusyChecks, 1, 'combat visibility should check for an active attack only once');
assert.equal(wakeRadiusReads, 1, 'combat wake and release thresholds must share the resolved calm radius');
assert.equal(lod.update(fighter, 60), true, 'a fight far beyond the combat distance returns to data instead of staying visible at any distance');
assert.equal(lod.update(fighter, 30), true, 'a fighter that went data-only stays so until it is back inside the wake side of the hysteresis band');
assert.equal(lod.update(fighter, 27), false, 'and wakes at once when it returns, bypassing the calm promotion budget');
fighter.knockbackT = 0.3;
assert.equal(lod.update(fighter, 80), false, 'a mid-hit-reaction fighter keeps its rig whatever the distance');
fighter.knockbackT = 0;
assert.equal(lod.canHideWhileFighting(fighter), true);
assert.equal(lod.canHideWhileFighting({ ...fighter, isCompanion: true }), false, 'companions never go data-only');
assert.equal(lod.setCombatReleaseRadius(48), true);
assert.equal(lod.combatReleaseRadius(), 48);
assert.equal(lod.setCombatReleaseRadius(5), false, 'invalid fighting distances are rejected');
lod.setCombatReleaseRadius(32);
assert.equal(lod.setWakeRadius(32), true);
assert.equal(lod.wakeRadius(), 32);
assert.equal(lod.releaseRadius(), 36);
assert.equal(lod.setWakeRadius(NaN), false);
assert.equal(lod.setWakeRadius(0), false);
context.retire(animals[1]);
assert.equal(animals[1]._wildlifeVisualsReleased, true, 'area exit can retire live visuals without removing the logical animal');
console.log('Data-only herd entry, bounded promotions, hysteresis, retained identity, and immediate combat wake passed.');
