const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const minionSource = fs.readFileSync('docs/js/combat/combat-minion.js', 'utf8');
const combatBanditSource = fs.readFileSync('docs/js/combat/combat-bandit.js', 'utf8'); // Guards the shared world-avatar dye/hand path Minions delegate to.
const resourceSource = fs.readFileSync('docs/js/combat/resource-system.js', 'utf8');
const coreSource = fs.readFileSync('docs/js/combat/combat-core.js', 'utf8');
const drunkProneSource = fs.readFileSync('docs/js/drunk-prone-composition-bridge.js', 'utf8'); // Guards prone recovery against the unshambled Footing target.
const gameSource = fs.readFileSync('docs/game.js', 'utf8'); // Guards player/hostile/companion get-up checks against the same target.
const trustSource = fs.readFileSync('docs/js/weapon-trust-bandit-loadouts.js', 'utf8');
const colorsSource = fs.readFileSync('docs/config/colors/config.js', 'utf8');
const gameConfigSource = fs.readFileSync('docs/config/config.js', 'utf8');
const devSource = fs.readFileSync('docs/js/dev-spawner.js', 'utf8');
const indexSource = require('./classic-script-group-index.js').expandClassicScriptGroups();

assert.match(resourceSource, /shamblingFooting:\s*\{[\s\S]*name: "Shambling Footing"[\s\S]*resource: "footing"[\s\S]*immutable: true/);
assert.match(resourceSource, /function setImmutableAffliction\([\s\S]*_immutableAfflictions/);
assert.match(resourceSource, /function getProneRecoveryFootingTarget\(entity\)/);
assert.match(resourceSource, /fullFootingMax - getAffliction\(entity, "shamblingFooting"\)/);
assert.match(resourceSource, /def\.extend === "maxBack"/);
assert.match(drunkProneSource, /RS\.getProneRecoveryFootingTarget\?\.\(entity\)/, 'prone recovery must ignore Drunken Footing while preserving permanent Shambling');
assert.match(gameSource, /function proneRecoveryFootingTarget\(entity\)/, 'game must expose one unshambled prone recovery threshold');
const hostilesStart = gameSource.indexOf('function updateHostiles(');
const companionsStart = gameSource.indexOf('function updateCompanions(');
assert(hostilesStart >= 0 && companionsStart > hostilesStart);
assert.match(gameSource.slice(hostilesStart, companionsStart), /if \(proneRecoveryReady\(c\)/, 'hostiles use the shared prone get-up policy');
const companionsEnd = gameSource.indexOf('\n      function ', companionsStart + 1);
assert(companionsEnd > companionsStart);
assert.match(gameSource.slice(companionsStart, companionsEnd), /if \(proneRecoveryReady\(c\)/, 'companions use the shared prone get-up policy');
assert.match(gameSource, /if \(!proneRecoveryReady\(player\)\)/, 'player prone recovery input must use the same policy');
const pronePolicySource = gameSource.slice(gameSource.indexOf('function proneRecoveryReady(entity)'), gameSource.indexOf('// Called from updateHostiles once a prone creature', gameSource.indexOf('function proneRecoveryReady(entity)')));
assert.match(pronePolicySource, /entity\.footing >= proneRecoveryFootingTarget\(entity\)/, 'the normal 0-Footing recovery path still demands the correct unshambled capacity');
assert.match(pronePolicySource, /hasTimedDebuff\?\.\(entity, 'knockdown'\)/, 'timed Knockdown cannot bypass normal recovery while its timer remains active');
assert.match(coreSource, /baseFootingMax = Math\.max\(0, Number\(original\.getEffectiveMax\(entity, key\)\)/);
assert.match(trustSource, /entity\?\.enemyClass === 'minion'/);
assert.match(gameConfigSource, /shamblingFooting:\s*'#[0-9a-fA-F]{6}'/);
assert.match(devSource, /window\.MinionCombat\.makeEntity\(/);
assert.match(combatBanditSource, /function applyRosterDyesToProfile\(profile, roster\)/, 'Minions must use the shared explicit roster-to-world-profile dye reconciliation');
assert.match(combatBanditSource, /portrait\.userData\.proceduralHandParent = handsPivot/, 'Minion/Bandit humanoid portraits must retain a parentable procedural-hand root');
assert.match(devSource, /resolvedRosterDyes[\s\S]*hands=\$\{handRig\}/, 'Testing Arena Minion diagnostics must expose rendered dye resolution and hand attachment');
const banditIndex = indexSource.indexOf('combat-bandit.js?v='); // Cache token may change whenever the shared humanoid renderer changes.
assert(banditIndex >= 0 && banditIndex < indexSource.search(/combat-minion\.js\?v=[A-Za-z0-9_.-]+/));
assert(indexSource.search(/combat-minion\.js\?v=[A-Za-z0-9_.-]+/) < indexSource.search(/dev-spawner\.js\?v=[A-Za-z0-9_.-]+/));
assert(/resource-system\.js\?v=[A-Za-z0-9_.-]+/.test(indexSource));
assert(indexSource.includes('combat-config-loader.js?v='));
assert.match(indexSource, /game\.js\?v=[A-Za-z0-9_-]+/);

const authoredDyes = [
  'dye:CLOTH:muted_red_orange', 'dye:CLOTH:dusty_red_orange', 'dye:CLOTH:dark_muted_red_orange',
  'dye:CLOTH:muted_orange', 'dye:CLOTH:dusty_orange', 'dye:CLOTH:dark_muted_orange',
  'dye:CLOTH:muted_yellow_orange', 'dye:CLOTH:dusty_yellow_orange', 'dye:CLOTH:dark_muted_yellow_orange',
  'dye:CLOTH:muted_yellow', 'dye:CLOTH:dusty_yellow', 'dye:CLOTH:dark_muted_yellow',
  'dye:CLOTH:brown', 'dye:CLOTH:charcoal', 'dye:CLOTH:silver',
];
for (const dye of authoredDyes) assert(colorsSource.includes(`"id": "${dye}"`), `Missing authored Minion dye: ${dye}`);

let seed = 0x1234abcd;
const random = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 0x100000000;
};
let captured = null;
let townValue = 0; // Drives the production Town Value metal ceiling used by Harlyao skeleton armor.
const harlyaoArmorMetalKeys = ['nativeCopper', 'lowTinBronze', 'tinBronze', 'highTinBronze', 'arsenicalBronze', 'leadedBronze']; // Expected canonical armor progression.
const TownMine = {
  getTownValue: () => townValue,
  filterMetalKeysForTownValue(metalKeys, value) {
    const maximumTier = Math.max(1, Math.min(10, Math.floor(Number(value) || 0) + 1));
    return (metalKeys || []).filter((metalKey, index) => index < maximumTier);
  },
};
const ResourceSystem = {
  setImmutableAffliction(entity, id, amount) {
    entity.afflictions ||= {};
    entity._immutableAfflictions ||= {};
    entity.afflictions[id] = amount;
    entity._immutableAfflictions[id] = amount;
    return amount;
  },
  getEffectiveMax(entity, key) {
    return key === 'footing' ? entity.maxFooting - (entity.afflictions?.shamblingFooting || 0) : 0;
  },
  enforceCaps(entity) {
    entity.footing = Math.min(entity.footing, this.getEffectiveMax(entity, 'footing'));
  },
};
const BanditCombat = {
  async loadGangConfig() { return { clothingPool: { slots: ['torso', 'overwear', 'hat', 'hood'] } }; },
  async makeEntity(cfg, rank, tier, x, y, opts) {
    captured = { cfg, rank, tier, x, y, opts };
    return {
      id: 'minion-test',
      maxFooting: 100,
      footing: 100,
      afflictions: {},
      def: { weaponKey: 'daggerSword_nativeCopper', rangedWeaponKey: opts.defOverride.rangedWeaponKey },
      rosterRecord: opts.rosterOverride,
      enemyClass: opts.enemyClass,
      ...opts.extra,
    };
  },
};
const windowObject = { GameRandom: { random }, ResourceSystem, BanditCombat, TownMine };
windowObject.window = windowObject;
vm.runInContext(fs.readFileSync('docs/js/metal-armor-system.js', 'utf8'), vm.createContext(windowObject));
vm.runInContext(minionSource, vm.createContext(windowObject), { filename: 'combat-minion.js' });
const api = windowObject.MinionCombat;
assert(api);
assert.deepEqual(Array.from(api.harlyaoArmorMetalKeys), harlyaoArmorMetalKeys, 'Minion armor progression exposes the canonical smith-alloy order for diagnostics/tests');

const allowedClothes = new Set(['tankan_bodywrap', 'rugged_poncho', 'bandolier1', 'rounded_pauldron', 'tangedcirclet']);
const allowedDyes = new Set(authoredDyes);
let sawNoOverwear = false, sawBodywrap = false, sawPoncho = false, sawNoClothes = false;
for (let i = 0; i < 300; i++) {
  const roster = api.rollRoster('harlyao-skeleton', 'Skeleton');
  assert(['male', 'female'].includes(roster.appearance.gender));
  assert(roster.equippedCosmetics.every(id => allowedClothes.has(id)));
  assert(!roster.equippedCosmetics.some(id => /hood|facewrap|headband/i.test(id)));
  for (const dye of Object.values(roster.appliedDyes)) assert(allowedDyes.has(dye));
  const overwear = roster.equippedCosmetics.find(id => id === 'tankan_bodywrap' || id === 'rugged_poncho');
  if (!overwear) sawNoOverwear = true;
  if (overwear === 'tankan_bodywrap') sawBodywrap = true;
  if (overwear === 'rugged_poncho') sawPoncho = true;
  if (!roster.equippedCosmetics.some(id => ['tankan_bodywrap', 'rugged_poncho', 'bandolier1'].includes(id))) sawNoClothes = true;
  assert.equal(roster.metalArmorItems.length, 2);
  for (const armor of roster.metalArmorItems) {
    assert.equal(windowObject.MetalArmorSystem.temperLevel(armor), 5);
    assert.equal(armor.metalKey, 'nativeCopper', 'Town Value 0 skeletons wear Native Copper armor');
  }
  assert.deepEqual(Array.from(windowObject.MetalArmorSystem.decorateAvatarDataWithMetalArmor(roster, roster.metalArmorItems).appearance.bodyColors.__hobunjiMetalArmor, item => item.temperXp), [300, 300]);
}
assert(sawNoOverwear && sawBodywrap && sawPoncho && sawNoClothes);

const expectedMetalByTownValue = ['nativeCopper', 'lowTinBronze', 'tinBronze', 'highTinBronze', 'arsenicalBronze', 'leadedBronze', 'leadedBronze'];
for (townValue = 0; townValue < expectedMetalByTownValue.length; townValue++) {
  const expectedMetal = expectedMetalByTownValue[townValue];
  assert.equal(api.harlyaoArmorMetalKey(), expectedMetal, `Town Value ${townValue} resolves to ${expectedMetal}`);
  const roster = api.rollRoster('harlyao-skeleton', 'Skeleton');
  assert.deepEqual(Array.from(roster.metalArmorItems, item => item.metalKey), [expectedMetal, expectedMetal], `Town Value ${townValue} gives both Harlyao armor articles the same highest unlocked alloy`);
}
townValue = 0;

(async () => {
  const entity = await api.makeEntity({ speciesId: 'harlyao-skeleton', name: 'Harlyao Skeleton', tier: 2, x: 10, y: 20, zoneId: 'map_dev_arena' });
  assert.equal(entity.enemyClass, 'minion');
  assert.equal(entity.isMinion, true);
  assert.equal(api.shamblingFootingFraction, 0.70);
  assert.equal(entity.afflictions.shamblingFooting, 70);
  assert.equal(entity._immutableAfflictions.shamblingFooting, 70);
  assert.equal(entity.footing, 30);
  assert.deepEqual(Array.from(captured.cfg.weaponShapePool), ['daggerSword', 'fishingspear', 'hatchet', 'harlyaoLongsword', 'harlyaoBroadsword', 'warhammer']);
  assert.equal(captured.cfg.rangedWeaponChanceByRank.grunt, 0);
  assert.equal(captured.cfg.rangedWeaponChanceByRank.lieutenant, 0);
  assert.equal(captured.cfg.rangedWeaponChanceByRank.captain, 0);
  assert.equal(captured.opts.defOverride.rangedWeaponKey, null);
  assert.equal(captured.opts.enemyClass, 'minion');
  assert(!captured.opts.rosterOverride.equippedCosmetics.some(id => /hood|facewrap|headband/i.test(id)));

  const rejectedDemolitionist = await api.makeDemolitionist({ x:30, y:40, zoneId:'map_i_town_mine_41' });
  assert.equal(rejectedDemolitionist, null, 'Harlyao Demolitionists require an explicitly authored ruin encounter');
  const demolitionist = await api.makeDemolitionist({
    ruinEncounter:true, x:30, y:40, zoneId:'map_i_dev_random_ruin', tier:3,
    witchBombFuseSeconds:8.5,
  });
  assert.equal(demolitionist.enemyClass, 'harlyao-demolitionist');
  assert.equal(demolitionist.isHarlyaoDemolitionist, true);
  assert.equal(demolitionist.carriesHronalWitchBomb, true);
  assert.equal(demolitionist.enemyLoadoutKind, 'harlyao-demolitionist');
  assert.equal(captured.opts.enemyClass, 'harlyao-demolitionist');
  assert.equal(captured.opts.extra.carriesHronalWitchBomb, true, 'BanditCombat is explicitly instructed to attach the physical Witch-bomb');
  assert.equal(captured.opts.extra.isHarlyaoDemolitionist, true);
  assert.equal(captured.opts.extra.witchBombFuseSeconds, 8.5, 'challenge-specific fuse tuning reaches the bomb carrier');
  assert.equal(captured.opts.defOverride.weaponKey, null, 'the Demolitionist does not generate a competing weapon holder');
  assert.equal(captured.opts.defOverride.rangedWeaponKey, null);
  assert.equal(captured.opts.rosterOverride.appearance.speciesId, 'harlyao-skeleton');
  console.log('Minion enemy, Town Value armor and ruin-only Harlyao Demolitionist regression checks passed.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
