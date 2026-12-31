#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = process.env.HOBUNJI_TEST_ROOT || process.cwd(); // Used by CI and local runs to resolve the checked-out branch.
const wildlifeSource = fs.readFileSync(path.join(ROOT, 'docs/js/wildlife-spawn.js'), 'utf8');
const gameSource = fs.readFileSync(path.join(ROOT, 'docs/game.js'), 'utf8') + fs.readFileSync(path.join(ROOT, 'docs/js/creature-zone-data.js'), 'utf8');

assert.match(gameSource, /roamingHerdSpecies:\s*\['voorg-ass'\]/, 'Northern Cliffs config authors Voorg-Ass as roaming-herd wildlife');
assert.match(gameSource, /roamingHerdCount:\s*2/, 'Northern Cliffs config authors two roaming herd slots');
assert.match(gameSource, /c\.herdKey\s*&&\s*herdNight[\s\S]*?_animalSleeping\s*=\s*true/, 'game AI beds open-air herd members down at night');
assert.match(gameSource, /carriedBabyItemKey[\s\S]*?inventory\[carriedBabyKey\]/, 'Herd-Mother babies are recovered only through corpse looting');
assert.match(gameSource, /!c\._animalSleeping[\s\S]*?c\.state !== 'return'/, 'sleeping herd members do not keep tracking the player with awake look-at behavior');
assert.match(gameSource, /const visualGenotype = opts\.visualSizeClass && opts\.genotype[\s\S]*?const authoredSizeScale = window\.CreatureGenetics\.creatureSizeScale\(creatureKey, visualGenotype\)/, 'wild creature construction preserves inherited genes while applying optional adult display size');
assert.match(gameSource, /window\.CreatureGenetics\.applyCreatureBillboardScale\(avatarRef\.group, sizeScale\)/, 'wild creature construction applies the resolved size scale to the rendered animal');

class Group {
  constructor() {
    this.children = [];
    this.userData = {};
    this.position = { x: 0, y: 0, z: 0, set: (x, y, z) => { this.position.x = x; this.position.y = y; this.position.z = z; } };
    this.rotation = { y: 0 };
    this.scale = { x: 1, y: 1, z: 1, set: (x, y, z) => { this.scale.x = x; this.scale.y = y; this.scale.z = z; } };
  }
  add(...children) { this.children.push(...children); for (const child of children) if (child) child.parent = this; }
}
const plane = () => ({ clone() { return { ...this }; }, material: { map: null } });

const logs = [];
const hostiles = new Set();
const zoneId = 'map_northern_cliffs';
const zoneLayout = {
  cols: 80,
  rows: 50,
  dens: [],
  foliagePatches: [
    { id: 'north-a', centroid: { x: 18, y: 20 }, tiles: Array.from({ length: 16 }, (_, i) => ({ x: 15 + (i % 4), y: 18 + Math.floor(i / 4) })) },
    { id: 'north-b', centroid: { x: 58, y: 27 }, tiles: Array.from({ length: 16 }, (_, i) => ({ x: 55 + (i % 4), y: 25 + Math.floor(i / 4) })) },
  ],
  tiles: [],
};
// Deliberately starts WITHOUT Voorg-Ass defs. This mirrors the real parser-time
// failure that originally produced configured herd slots but zero live animals:
// CreatureGenetics' deferred DOMContentLoaded wrapper had not populated the
// live CREATURE_DB yet when WildlifeSpawn.init ran.
const creatureDb = {
  drenkirra: {
    label: 'Drenkirra',
    hostile: false,
    defaultSizeClass: 'medium',
    modelWidth: 1.5,
    spriteAspect: 600 / 1375,
    maxHealth: 100,
    maxStamina: 100,
    sprites: { idle: 'drenkirra_idle.png', run: ['drenkirra_run1.png', 'drenkirra_run2.png'] },
  },
};

let rngState = 0x51a77; // Deterministic but non-constant so herd size/formation paths get realistic variation.
let genotypeRolls = 0; // Counts distinct bloodlines so per-adult rerolls cannot hide behind identical stub genes.
function rnd() {
  rngState = (rngState * 1664525 + 1013904223) >>> 0;
  return rngState / 0x100000000;
}

const windowStub = {
  THREE: { Group },
  HOBUNJI_ATTACHMENT_RIG_PROFILES: {
    creatures: {
      'voorg-ass': {
        anchors: { saddle: { position: { x: -0.0017, y: 0.1229, z: 0.0438 } } },
      },
    },
  },
  CreatureGenetics: {
    makeDefaultGenotype() { genotypeRolls++; return { sizeClass: 'medium', base: { color: '#' + genotypeRolls.toString(16).padStart(6, '0'), copies: 2, inheritance: 'dominant' }, belly: { enabled: true } }; },
    creatureSizeScale(kind, sizeClass) {
      assert.equal(kind, 'voorg-ass');
      if (sizeClass === 'small') return { x: 0.27, y: 0.27 };
      if (sizeClass === 'medium') return { x: 0.75, y: 0.75 };
      return { x: 1.1, y: 1.1 };
    },
  },
  CreatureGeneticsRender: { SPECIES: {} },
  WildernessMapGenerator: {
    makeRng(seed) {
      let h = 2166136261;
      for (const ch of String(seed)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
      return () => ((h = (Math.imul(h, 1664525) + 1013904223) >>> 0) / 0x100000000);
    },
  },
  BanditCamps: { ensureCurrentZoneCamps() {} },
  ClimbSystem: { debugBranchesFor() { return []; } },
  __farmLog(message, channel) { logs.push({ message, channel }); },
};

function makeCreatureEntity(creatureKey, x, y, opts) {
  if (!creatureDb[creatureKey]) return null; // Matches real game.js: unknown CREATURE_DB species cannot spawn.
  const group = new Group();
  const frontPlane = plane();
  const backPlane = plane();
  group.add(frontPlane, backPlane);
  return {
    id: creatureKey + '_' + (hostiles.size + 1),
    creatureKey,
    def: creatureDb[creatureKey],
    health: 100,
    maxHealth: 100,
    x, y,
    areaId: zoneId,
    avatarRef: { group, frontPlane, backPlane },
    ...opts,
  };
}

const deps = {
  CREATURE_DB: creatureDb,
  EXTERIOR_ZONES: {
    [zoneId]: {
      packSpecies: ['grehlr'],
      herbivoreSpecies: [],
      roamingHerdSpecies: ['voorg-ass'],
      roamingHerdCount: 2,
      cols: 80,
      rows: 50,
    },
  },
  DEN_MOTHER_DEFS: { grehlr: { creatureKey: 'grehlr-den-mother', nestItemKey: 'grehlrBaby' } },
  TILE: 32,
  TileType: { RIVER: 'river', STREAM: 'stream' },
  zoneLayouts: new Map([[zoneId, zoneLayout]]),
  hostileObjects: hostiles,
  denNests: new Map(),
  buildingScenes: new Map(),
  rnd,
  makeCreatureEntity,
  getCurrentArea: () => zoneId,
  getCutscenePreviewActive: () => false,
  _isZoneArea: id => id === zoneId,
  buildZoneScene: () => true,
  showToast() {},
};

const context = vm.createContext({ window: windowStub, console, Math, Map, Set, performance: { now: () => 0 } });
vm.runInContext(fs.readFileSync(path.join(ROOT, 'docs/js/voorg-ass-registration.js'), 'utf8'), context, { filename: 'voorg-ass-registration.js' });
vm.runInContext(wildlifeSource, context, { filename: 'wildlife-spawn.js' });
windowStub.WildlifeSpawn.init(deps);
assert.equal(creatureDb['voorg-ass']?.label, 'Voorg-Ass', 'WildlifeSpawn.init synchronously installs the missing live Voorg-Ass creature def');
assert.equal(creatureDb['voorg-ass']?.defaultSizeClass, 'large');
assert.equal(creatureDb['voorg-ass-herd-mother']?.label, 'Herd-Mother', 'WildlifeSpawn.init synchronously installs the missing Herd-Mother variant');
assert.equal(creatureDb['voorg-ass-herd-mother']?.defaultSizeClass, 'large');
assert(windowStub.CreatureGeneticsRender.SPECIES['voorg-ass'], 'WildlifeSpawn.init makes Voorg-Ass genotype rendering available before DOMContentLoaded');
assert.deepEqual(deps.EXTERIOR_ZONES[zoneId].roamingHerdSpecies, ['voorg-ass']);
assert.equal(deps.EXTERIOR_ZONES[zoneId].roamingHerdCount, 2);
const rejected = [], accepted = [];
deps.canSpawnHerdAt = (x, y, radius) => {
  const clear = x + radius <= 16 * 32 || x - radius >= 17 * 32;
  (clear ? accepted : rejected).push([x, y]);
  return clear;
};
windowStub.WildlifeSpawn.updateHostileSpawning(3);

const living = [...hostiles].filter(c => c.health > 0);
assert(living.length >= 16 && living.length <= 24, 'two large herds spawn 8-12 adults each');
assert(rejected.length, 'formation overlaps a cliff face');
assert(living.every(c => accepted.some(([x,y]) => c.x === x && c.y === y)));
assert(living.some(c => c.x === 55.5 * 32), 'open formation keeps its authored position');
const herdKeys = new Set(living.map(c => c.herdKey));
assert.equal(herdKeys.size, 2, 'Northern Cliffs maintain two independently keyed herds');
assert.equal(genotypeRolls, 2, 'each herd rolls its random genotype exactly once');
assert.equal(new Set(living.map(c => c.genotype.base.color)).size, 2, 'separate herds retain independently rolled bloodlines');

for (const herdKey of herdKeys) {
  const herd = living.filter(c => c.herdKey === herdKey);
  assert(herd.length >= 8 && herd.length <= 12, 'each roaming herd has 8-12 adults');
  assert(herd.every(c => c.genotype?.sizeClass === 'large'), 'every wild herd adult is forced to Large size');
  assert(herd.every(c => JSON.stringify(c.genotype) === JSON.stringify(herd[0].genotype)), 'all herd members share the full genotype, including hidden alleles');
  assert.equal(new Set(herd.map(c => c.genotype)).size, herd.length, 'each animal owns its genotype object');
  assert.equal(new Set(herd.map(c => c.genotype.base)).size, herd.length, 'nested genes are independent across animals');
  assert(herd.every(c => c.wanderRadiusPx === 32 * 7), 'herd members receive the broad open-air wander radius');
  const mothers = herd.filter(c => c.isHerdMother);
  assert.equal(mothers.length, 1, 'each herd has exactly one Herd-Mother');
  const mother = mothers[0];
  assert.equal(mother.creatureKey, 'voorg-ass-herd-mother');
  assert.equal(mother.herdMotherLabel, 'Herd-Mother');
  assert.equal(mother.carriedBabyItemKey, 'voorgAssBaby');
  assert(mother.carriedBabyCount >= 2 && mother.carriedBabyCount <= 4, 'Herd-Mother carries 2-4 babies');
  assert.equal(mother._carriedBabyVisuals.length, mother.carriedBabyCount, 'every carried baby has a saddle-cluster visual');
  assert(mother._carriedBabyVisuals.every(group => group.parent === mother.avatarRef.group), 'baby visuals are parented to the mother rather than spawned as takeable world objects');
  assert(mother._carriedBabyVisuals.every(group => group.children[0].material === mother.avatarRef.frontPlane.material && group.children[1].material === mother.avatarRef.backPlane.material), 'carried babies reuse the same genotype materials without extra recoloring');
}

const corpseStart = gameSource.indexOf('function makeCorpseWorldObject(c)'); // Extracts the real corpse action without booting the entire WebGL game.
const corpseEnd = gameSource.indexOf('function getCorpseObjectAt(', corpseStart);
const recoveredGenotypes = []; // Captures the existing persisted-lineage API used when deploying babies.
const inventory = {}; // Exercises inventory capacity and repeated corpse interactions.
const corpseContext = vm.createContext({
  window: {
    LootRolling: { rollLootPool: () => ({}) },
    InventoryStacks: { MAX_TOTAL: 99 },
    FarmAnimals: { queueItemGenotype: (key, genotype) => recoveredGenotypes.push({ key, genotype }) },
  },
  inventory,
  ITEM_DEFS: { voorgAssBaby: { label: 'Voorg-Ass Baby' }, mootBaby: { label: 'Baby Moot' } },
  itemIconForKey: () => 'baby',
  corpseObjects: new Set(),
  despawnCreature() {},
  scheduleLootMemberSave() {}, // Game-owned idle-save scheduler is outside this extracted function.
});
vm.runInContext(gameSource.slice(corpseStart, corpseEnd), corpseContext);
const mother = living.find(c => c.isHerdMother); // Uses an actual spawned herd's genotype for loot and deployment metadata.
const originalBabyCount = mother.carriedBabyCount; // Checks every recovered baby, before the one-shot corpse action clears the count.
const corpse = corpseContext.makeCorpseWorldObject({ ...mother }); // Executes the production corpse-loot path without altering the living census fixture.
const firstLootResult = corpse.onAction('obj_loot_corpse');
assert.equal(firstLootResult.ok, true);
assert.equal(firstLootResult.deferMemberSave, true, 'Herd-Mother loot skips the immediate world-action save');
assert.equal(inventory.voorgAssBaby, originalBabyCount);
assert.equal(recoveredGenotypes.length, originalBabyCount);
assert(recoveredGenotypes.every(entry => entry.key === 'voorgAssBaby' && JSON.stringify(entry.genotype) === JSON.stringify(mother.genotype)), 'recovered babies carry the exact herd genotype into the existing saved-lineage queue');
assert(recoveredGenotypes.every(entry => entry.genotype !== mother.genotype && entry.genotype.base !== mother.genotype.base), 'baby metadata is independently cloned');
corpse.onAction('obj_loot_corpse');
assert.equal(recoveredGenotypes.length, originalBabyCount, 'repeated looting cannot duplicate baby metadata');
inventory.voorgAssBaby = 98;
corpseContext.makeCorpseWorldObject({ ...mother, carriedBabyCount: 4 }).onAction('obj_loot_corpse');
assert.equal(inventory.voorgAssBaby, 99);
assert.equal(recoveredGenotypes.length, originalBabyCount + 1, 'only accepted babies receive metadata near the inventory cap');
corpseContext.makeCorpseWorldObject({ ...mother, carriedBabyCount: 4 }).onAction('obj_loot_corpse');
assert.equal(recoveredGenotypes.length, originalBabyCount + 1, 'a full bag cannot leave phantom baby genotypes');

const mootGenotype = { sizeClass: 'large', base: { color: '#9CBD9E', copies: 2 } }; // One known wild Moot bloodline for the shared corpse-recovery path.
const mootMother = { ...mother, creatureKey: 'moot-herd-mother', carriedBabyItemKey: 'mootBaby', carriedBabyCount: 3, genotype: mootGenotype }; // Exercises the actual generic corpse handler with the new species.
const beforeMootRecovery = recoveredGenotypes.length; // Asserts the recovery queue grows only by accepted Moot babies.
const mootCorpse = corpseContext.makeCorpseWorldObject(mootMother);
assert.equal(mootCorpse.onAction('obj_loot_corpse').ok, true);
assert.equal(inventory.mootBaby, 3, 'Moot mother corpse grants the exact three carried babies');
assert.deepEqual(recoveredGenotypes.slice(beforeMootRecovery).map(entry => entry.key), ['mootBaby', 'mootBaby', 'mootBaby']);
assert(recoveredGenotypes.slice(beforeMootRecovery).every(entry => JSON.stringify(entry.genotype) === JSON.stringify(mootGenotype) && entry.genotype !== mootGenotype), 'every recovered Moot baby carries an independent clone of its herd genotype');
mootCorpse.onAction('obj_loot_corpse');
assert.equal(inventory.mootBaby, 3, 'repeated Moot corpse interaction cannot duplicate offspring');

const census = windowStub.WildlifeSpawn.roamingHerdCensus(zoneId);
assert.equal(census.configuredHerds, 2);
assert.equal(census.herds.length, 2);
assert(census.herds.every(h => h.mothers === 1 && h.carriedBabies >= 2), 'mobile/debug census exposes Herd-Mothers and carried babies');

const firstKey = [...herdKeys][0];
const firstHerd = [...hostiles].filter(c => c.herdKey === firstKey);
hostiles.delete(firstHerd[0]);
windowStub.WildlifeSpawn.updateHostileSpawning(3);
assert.equal([...hostiles].filter(c => c.herdKey === firstKey).length, firstHerd.length - 1, 'a partially depleted herd does not refill immediately');

for (const c of [...hostiles]) if (c.herdKey === firstKey) hostiles.delete(c);
windowStub.WildlifeSpawn.updateHostileSpawning(3);
assert.equal([...hostiles].filter(c => c.herdKey === firstKey).length, 0, 'a wiped herd waits for the next-day respawn gate');
windowStub.WildlifeSpawn.clearPendingDenRespawn();
windowStub.WildlifeSpawn.updateHostileSpawning(3);
assert([...hostiles].filter(c => c.herdKey === firstKey).length >= 8, 'next-day wildlife reset allows the wiped herd slot to repopulate');

assert(logs.some(entry => /\[voorg-ass\] spawned roaming herd/.test(entry.message)), 'mobile-visible wildlife log reports roaming-herd spawn details');

console.log('PASS Voorg-Ass large roaming herds, Herd-Mother carriers, corpse-only young, and herd respawn behavior');
