(async () => {
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const lichSource = fs.readFileSync(path.join(root, 'docs/js/combat/combat-lich.js'), 'utf8');
const resourceSource = fs.readFileSync(path.join(root, 'docs/js/combat/resource-system.js'), 'utf8');
const devSpawnerSource = fs.readFileSync(path.join(root, 'docs/js/dev-spawner.js'), 'utf8');
const indexSource = require('./classic-script-group-index.js').expandClassicScriptGroups();
const pixelProbeSource = fs.readFileSync(path.join(root, 'docs/js/pixel-probe.js'), 'utf8');
const portraitSource = fs.readFileSync(path.join(root, 'docs/js/portrait-utils.js'), 'utf8');
const styleSource = fs.readFileSync(path.join(root, 'docs/style.css'), 'utf8');
const combatBanditSource = fs.readFileSync(path.join(root, 'docs/js/combat/combat-bandit.js'), 'utf8');
const gameSource = fs.readFileSync(path.join(root, 'docs/game.js'), 'utf8');
const handFrameSource = fs.readFileSync(path.join(root, 'docs/js/procedural-hand-frame-driver.js'), 'utf8');
const proceduralLegSource = fs.readFileSync(path.join(root, 'docs/js/procedural-leg-animation.js'), 'utf8');
const drunkProneSource = fs.readFileSync(path.join(root, 'docs/js/drunk-prone-composition-bridge.js'), 'utf8');
const configSource = fs.readFileSync(path.join(root, 'docs/config/config.js'), 'utf8');
const terrainMaterials = JSON.parse(fs.readFileSync(path.join(root, 'docs/config/maps/terrain-materials.json'), 'utf8'));
const skeletonSpecies = JSON.parse(fs.readFileSync(path.join(root, 'docs/config/species/harlyao-skeleton.json'), 'utf8'));
const cosmeticsIndex = JSON.parse(fs.readFileSync(path.join(root, 'docs/config/cosmetics/index.json'), 'utf8'));
const itemIndex = JSON.parse(fs.readFileSync(path.join(root, 'docs/config/items/item-index.json'), 'utf8'));
const raggedHood = JSON.parse(fs.readFileSync(path.join(root, 'docs/config/cosmetics/ragged_hood.json'), 'utf8'));

assert.equal(raggedHood.slot, 'hood');
assert.equal(raggedHood.meta.name, 'Ragged Hood');
for (const [variantId, variant] of Object.entries(raggedHood.speciesVariants)) {
  const layers = variant.parts?.head?.layers;
  assert(layers?.front?.image?.url, `${variantId} needs front ragged-hood art`);
  assert(layers?.back?.image?.url, `${variantId} needs rear ragged-hood art`);
  for (const layerName of ['front', 'back']) {
    const repoPath = layers[layerName].image.url.replace(/^\.\//, '');
    assert(fs.existsSync(path.join(root, 'docs', repoPath)), `${variantId} missing ${layerName} asset ${repoPath}`);
    assert.deepEqual(layers[layerName].image.colors, ['A'], `${variantId} ${layerName} must share dye A`);
  }
}
assert(raggedHood.speciesVariants['engh-sho_male']);
assert(raggedHood.speciesVariants['engh-sho_female']);
assert(cosmeticsIndex.entries.some(entry => entry.id === 'ragged_hood' && entry.path === './ragged_hood.json'));
assert(itemIndex['cosmetic:ragged_hood']);
for (const gender of ['male', 'female']) assert(skeletonSpecies[gender].allowedCosmetics.includes('ragged_hood'));

let randomValue = 0;
let nowMs = 1000;
let currentArea = 'map_dev_arena';
let damageApplied = 0;
const player = { id: 'player', areaId: 'map_dev_arena', x: 64, y: 0, health: 100, maxHealth: 100, def: {} };
const hostileObjects = new Set();
const ResourceSystem = {
  getAffliction(entity, id) { return Number(entity.afflictions?.[id]) || 0; },
  addAffliction(entity, id, amount) {
    entity.afflictions ||= {};
    const before = Number(entity.afflictions[id]) || 0;
    entity.afflictions[id] = before + amount;
    return amount;
  },
  recoverAfflictionNaturally(entity, id, amount) { return this.removeAffliction(entity, id, amount); },
  removeAffliction(entity, id, amount) {
    entity.afflictions ||= {};
    const before = Number(entity.afflictions[id]) || 0;
    const removed = Math.min(before, Math.max(0, amount));
    entity.afflictions[id] = before - removed;
    return removed;
  },
  applyHealthAfflictionDamage(entity, amount) {
    entity.health -= amount;
    damageApplied += amount;
    return amount;
  },
};
let capturedMakeArgs = null;
const windowObject = {
  GameRandom: { random: () => randomValue },
  ResourceSystem,
  BanditCombat: {
    init() {},
    updateCombatAI() { return { handled: false }; },
    async loadGangConfig() { return { speciesWeights: {} }; },
    async makeEntity(...args) {
      capturedMakeArgs = args;
      return {
        id: 'made-lich', name: args[5]?.nameOverride || 'Lich',
        x: args[3], y: args[4], areaId: 'map_dev_arena', health: 100,
        enemyClass: args[5]?.enemyClass || null,
        isHarlyaoLich: !!args[5]?.extra?.isHarlyaoLich,
        lichType: args[5]?.extra?.lichType || null,
        def: { moveSpeed: 100, chaseSpeed: 140 },
        rosterRecord: args[5]?.rosterOverride,
        halfHeight: 0.45,
        groundLift: 0.45,
        avatarRef: {
          modelHeight: 0.9,
          legs: {
            hover: false,
            setHoverMode(enabled) { this.hover = !!enabled; },
            isHoverMode() { return this.hover; },
          },
        },
        scene: { add() {} },
      };
    },
  },
  RangedWeapons: {
    update() {},
    actorHitbox() { return null; },
  },
  Combat: { getMovementSpeedMul: () => 1 },
  NearbyVolumeCollision: { segmentHit: () => null },
  MinionCombat: { makeEntity: async () => null },
};
const context = vm.createContext({
  window: windowObject,
  console,
  performance: { now: () => nowMs },
  Math, Number, String, Boolean, Object, Array, Set, Map, WeakMap, JSON, Promise,
});
vm.runInContext(lichSource, context, { filename: 'combat-lich.js' });
const api = windowObject.HarlyaoLichCombat;
assert(api, 'HarlyaoLichCombat global must install');
assert.equal(api.CLASS_ID, 'harlyao-lich');
assert.deepEqual(Array.from(api.TYPE_ORDER), ['tothal', 'hronal', 'kanthic']);

windowObject.BanditCombat.init({
  getCurrentArea: () => currentArea,
  player,
  hostileObjects,
  TILE: 64,
  moveCreatureToward() { return false; },
  damagePlayer() {},
  damageCreature() {},
  tileSurfaceYInArea: () => 0,
});

const allowedTothal = /dye:CLOTH:(pure|muted|dusty|dark_muted)_(green_blue|blue)$/;
const allowedHronal = /dye:CLOTH:(pure|muted|dusty|dark_muted)_(red|red_orange|orange|yellow_orange|yellow)$/;
const allowedKanthic = /dye:CLOTH:(?:(?:pure|muted|dusty|dark_muted)_(?:blue_indigo|indigo|indigo_violet|violet)|white|gray|charcoal)$/;
for (let i = 0; i <= 100; i++) {
  randomValue = Math.min(0.999999, i / 100);
  assert(allowedTothal.test(api.rollDye('tothal')), 'Tothal dye escaped green-blue through blue-indigo');
  assert(allowedHronal.test(api.rollDye('hronal')), 'Hronal dye escaped red through yellow');
  const kanthic = api.rollDye('kanthic');
  assert(allowedKanthic.test(kanthic), 'Kanthic dye escaped indigo/violet + allowed neutrals');
  assert(!/(brown|cream|silver)/.test(kanthic), 'Kanthic must exclude brown, cream, and silver');
}
for (const type of api.TYPE_ORDER) {
  randomValue = 0.37;
  const roster = api.rosterFor(type, 'female');
  assert.equal(roster.appearance.speciesId, 'harlyao-skeleton');
  assert.deepEqual(Array.from(roster.equippedCosmetics), ['ragged_hood', 'tankan_bodywrap']);
  assert.equal(roster.appliedDyes.HOOD, roster.appliedDyes.CLOTH, `${type} hood and wrap must share one dye`);
}

assert(api.TYPE_DEFS.tothal.projectile.knockbackPxS >= 900);
assert(api.TYPE_DEFS.tothal.projectile.footingDamageMultiplier >= 5);
assert(api.TYPE_DEFS.tothal.projectile.frostbittenStamina > 0);
assert(api.TYPE_DEFS.tothal.projectile.speedPxS < 142, 'Tothal fog must travel slower than an approaching base lich');
assert(api.TYPE_DEFS.tothal.projectile.maxAgeS >= 8, 'slow Tothal fog needs a long finite seeking lifetime');
assert(api.TYPE_DEFS.tothal.projectile.homingBlendPerS > 0, 'Tothal fog must actively seek targets');
assert.equal(api.TYPE_DEFS.hronal.projectile.eruptionRadiusTiles, 1.35 / 3, 'Hronal eruption AOE must be exactly one third of Grehlr minimum AOE');
assert(api.TYPE_DEFS.hronal.projectile.burningHealth > 0);
assert.equal(api.TYPE_DEFS.hronal.projectile.shatteredStamina, undefined, 'Erupting Earth should apply Burning Health rather than the old projectile Shattered Stamina payload');
assert(api.TYPE_DEFS.kanthic.projectile.gravityWorldS2 > 20, 'Kanthic blob keeps its unusually heavy dropoff');
assert(api.TYPE_DEFS.kanthic.projectile.speedPxS > api.TYPE_DEFS.tothal.projectile.speedPxS, 'Kanthic blob remains much faster than the seeking Tothal fog');
assert.equal(api.TYPE_DEFS.kanthic.projectile.entrancedHealth, undefined, 'Kanthic projectiles cannot apply Entranced movement control');

randomValue = 0.2;
const slowBefore = windowObject.Combat.getMovementSpeedMul();
api.addGooSlow(player);
const slowAfter = windowObject.Combat.getMovementSpeedMul();
assert.equal(slowBefore, 1);
assert(slowAfter < 1 && slowAfter > 0.8, 'one Kanthic stack should slow but not root the player');
api.addGooSlow(player);
assert(windowObject.Combat.getMovementSpeedMul() < slowAfter, 'goo slow stacks must compound');

// Wildlife shares one def per species; goo slow must never write through it.
const sharedWolfDef = { moveSpeed: 100, chaseSpeed: 140 };
const wolfA = { id: 'wolf-a', areaId: 'map_dev_arena', health: 50, def: sharedWolfDef };
const wolfB = { id: 'wolf-b', areaId: 'map_dev_arena', health: 50, def: sharedWolfDef };
api.addGooSlow(wolfA);
api.addGooSlow(wolfB);
assert.equal(sharedWolfDef.moveSpeed, 100, 'goo slow must not mutate the shared species moveSpeed');
assert.equal(sharedWolfDef.chaseSpeed, 140, 'goo slow must not mutate the shared species chaseSpeed');
assert(wolfA.def.moveSpeed < 100 && wolfB.def.chaseSpeed < 140, 'each slowed creature is slowed through its own def overlay');
const wolfC = { id: 'wolf-c', areaId: 'map_dev_arena', health: 50, def: sharedWolfDef };
assert.equal(wolfC.def.moveSpeed, 100, 'an unslowed same-species creature keeps full speed');
wolfA._kanthicGooSlow.until = 0;
api.clearExpiredSlow(wolfA);
wolfB._kanthicGooSlow.until = 0;
api.clearExpiredSlow(wolfB);
assert.equal(wolfA.def.moveSpeed, 100, 'expired slow restores the creature to species speed');
assert.equal(wolfB.def.chaseSpeed, 140, 'overlapping slows never restore to an already-slowed base');
const overlay = wolfA.def;
api.addGooSlow(wolfA);
assert.equal(wolfA.def, overlay, 'repeat slows reuse the same per-creature overlay');
wolfA._kanthicGooSlow.until = 0;
api.clearExpiredSlow(wolfA);
const bandit = { id: 'bandit-slow', areaId: 'map_dev_arena', health: 50, isBandit: true, def: { moveSpeed: 90, chaseSpeed: 120 } };
const banditDef = bandit.def;
api.addGooSlow(bandit);
assert.equal(bandit.def, banditDef, 'per-entity bandit defs are written in place');
assert(bandit.def.moveSpeed < 90);
bandit._kanthicGooSlow.until = 0;
api.clearExpiredSlow(bandit);
assert.equal(bandit.def.moveSpeed, 90, 'bandit speed restores exactly');

const lichA={id:'lich-a',areaId:'map_dev_arena',x:0,y:0,health:100,enemyClass:'harlyao-lich',isHarlyaoLich:true,lichType:'kanthic'};
const lichB={id:'lich-b',areaId:'map_dev_arena',x:128,y:0,health:100,enemyClass:'harlyao-lich',isHarlyaoLich:true,lichType:'kanthic'};
hostileObjects.add(lichA);hostileObjects.add(lichB);
player.afflictions={entrancedHealth:0};player.health=100;
windowObject.RangedWeapons.update(.1);
assert.equal(player.afflictions.entrancedHealth,0,'The active Kanthic runtime does not build Entranced or command the player');
assert.equal(player._entrancedCommandState,undefined,'No new directional controller is installed');
lichA.health=0;lichB.health=0;

api.addGooSlow(player); // Refresh this independent fixture after the long fake-clock Entranced countdown tests above.
currentArea = 'farm';
player.afflictions.entrancedHealth = 8;
assert(windowObject.Combat.getMovementSpeedMul() < 1, 'goo slow should still be active immediately before leaving the arena runtime tick');
windowObject.RangedWeapons.update(0.1);
assert.equal(player.afflictions.entrancedHealth, 0, 'Entranced Health must clear immediately after leaving the Testing Arena');
assert.equal(windowObject.Combat.getMovementSpeedMul(), 1, 'Kanthic goo slow must clear immediately after leaving the Testing Arena');
const offArena = await api.makeEntity({ type: 'tothal', x: 10, y: 10 });
assert.equal(offArena, null, 'lich constructor must refuse non-Testing-Arena areas');
currentArea = 'map_dev_arena';
const made = await api.makeEntity({ type: 'hronal', tier: 2, x: 10, y: 20, gender: 'male' });
assert(made && capturedMakeArgs, 'arena lich should delegate to shared humanoid constructor');
assert.equal(capturedMakeArgs[5].enemyClass, 'harlyao-lich');
assert.equal(capturedMakeArgs[5].rosterOverride.appliedDyes.HOOD, capturedMakeArgs[5].rosterOverride.appliedDyes.CLOTH);
assert.equal(capturedMakeArgs[5].defOverride.weaponKey, 'pickshovel_nativeCopper', 'lich constructor must use the existing Light Weapon reference definition for cast poses');
assert.equal(made.avatarRef.legs.isHoverMode(), true, 'new lich must enter procedural hover mode immediately');
hostileObjects.add(made);
const groundedLift = made._lichBaseGroundLift;
windowObject.RangedWeapons.update(0.1);
assert(made.groundLift > groundedLift + 0.35, 'active lich renderer baseline must be raised well above the ground-following humanoid baseline');
assert(made._lichHoverOffsetWorld > 0.35, 'active lich must expose a positive presentation-only hover offset');
made.prone = true;
windowObject.RangedWeapons.update(0.1);
assert.equal(made.avatarRef.legs.isHoverMode(), false, 'prone lich must disable dangling hover pose');
assert.equal(made.groundLift, groundedLift, 'prone lich must return to its ordinary grounded baseline');
made.prone = false;
windowObject.RangedWeapons.update(0.1);
assert.equal(made.avatarRef.legs.isHoverMode(), true, 'recovered lich must resume procedural hover mode');

const resourceContext = vm.createContext({ window: {}, console, performance: { now: () => 1000 }, Math, Number, String, Boolean, Object, Array, Set, Map, WeakMap, JSON });
vm.runInContext(resourceSource, resourceContext, { filename: 'resource-system.js' });
const realRS = resourceContext.window.ResourceSystem;
assert.equal(realRS.AFFLICTIONS.frostbittenStamina.resource, 'stamina');
assert.equal(realRS.AFFLICTIONS.frostbittenStamina.family, 'control');
assert.equal(realRS.AFFLICTIONS.frostbittenStamina.recovers, true);
assert.equal(realRS.AFFLICTIONS.frostbittenStamina.punishedAction, 'staminaSpend');
assert.equal(realRS.AFFLICTIONS.entrancedHealth.resource, 'health');
assert.equal(realRS.AFFLICTIONS.entrancedHealth.family, 'control');
assert.equal(realRS.AFFLICTIONS.entrancedHealth.recovers, false, 'Entranced directional recovery is owned by lich runtime');
const lowHealthApplicationTarget = { health: 1, maxHealth: 100, stamina: 100, maxStamina: 100, maxFooting: 100, footing: 100 };
realRS.initEntity(lowHealthApplicationTarget);
realRS.addAffliction(lowHealthApplicationTarget, 'entrancedHealth', 100);
assert.equal(lowHealthApplicationTarget.health, 1, 'canonical ResourceSystem Entranced application must preserve a living actor at 1 Health');
assert.equal(realRS.getAffliction(lowHealthApplicationTarget, 'entrancedHealth'), 100, 'Entranced buildup may fill independently without directly spending real Health');
const frostSpendTarget = { health: 100, maxHealth: 100, stamina: 30, maxStamina: 100, maxFooting: 100, footing: 100 };
realRS.initEntity(frostSpendTarget);
realRS.addAffliction(frostSpendTarget, 'frostbittenStamina', 40);
realRS.spendStamina(frostSpendTarget, 20, 'frost spend regression');
assert.equal(frostSpendTarget.footing, 80, 'spending 20 points through Frostbitten Stamina must deal exactly 20 Footing damage');
assert.equal(realRS.getAffliction(frostSpendTarget, 'frostbittenStamina'), 20, 'spent Frostbitten Stamina is consumed at the same amount it converts to Footing damage');
assert.match(lichSource, /ENTRANCED_WRONG_MOVE_DAMAGE_PER_TILE = 3\.6/, 'wrong-direction movement punishment must remain one fifth of the original 18 Health per tile');
assert.match(resourceSource, /consumeZeroBasedSpend\(entity, "frostbittenStamina"[\s\S]{0,220}spendFooting\(entity, frostbittenOverlap/, 'Frostbitten Stamina must convert only spent overlap into equal Footing damage');
assert.doesNotMatch(resourceSource, /frostbittenRegenMul/, 'Frostbitten no longer suppresses passive Footing regeneration');
assert.match(configSource, /frostbittenStamina:\s*'#[0-9a-fA-F]{6}'/, 'resource-ring palette must follow the renamed Frostbitten Stamina id');

for (const key of ['tothal', 'hronal', 'kanthic']) {
  assert(devSpawnerSource.includes(`harlyao-lich:${key}`), `Testing Arena must expose ${key} lich button`);
}
assert.match(devSpawnerSource, /startsWith\('harlyao-lich:'\)/);
assert.match(indexSource, /js\/combat\/combat-lich\.js\?v=[A-Za-z0-9_-]+/);
assert(indexSource.includes('js/combat/combat-bandit.js?v='), 'game must load combat-bandit with an explicit cache-bust token');
assert.match(indexSource, /js\/dev-spawner\.js\?v=[A-Za-z0-9_-]+/);
assert.match(indexSource, /game\.js\?v=[A-Za-z0-9_-]+/);
assert(/js\/combat\/resource-system\.js\?v=[A-Za-z0-9_.-]+/.test(indexSource));
assert.match(indexSource, /js\/pixel-probe\.js\?v=[A-Za-z0-9_-]+/);
assert(/js\/portrait\-utils\.js\?v=[A-Za-z0-9_-]+/.test(indexSource));
assert(/js\/procedural-leg-animation\.js\?v=[A-Za-z0-9_.-]+/.test(indexSource));
assert(indexSource.includes('js/combat/combat-config-loader.js?v='));
assert(pixelProbeSource.includes('window.HarlyaoLichCombat?.formatDebug?.()'), 'Pixel Probe must expose live lich diagnostics on mobile');
assert(portraitSource.includes('const hoodBackLayers = []'), 'ragged hood rear layer must use the generic behind-head hood bucket');
assert.match(portraitSource, /\(layer\.pos\s*===\s*'back'\s*\?\s*hoodBackLayers\s*:\s*hoodLayers\)\.push/, 'hood compositor must route authored back layers separately from front layers');
assert(/hoodLayers\.length = 0/.test(portraitSource) && /layer\.pos === 'back'\)\) hoodLayers\.length = 0/.test(portraitSource), 'ragged hood rear view must use authored rear cloth without overlaying the front opening');
assert(/style\.css\?v=[A-Za-z0-9_.-]+/.test(indexSource));
assert(styleSource.includes('#entrancedCommandBanner.visible'), 'Entranced command must use the shared stylesheet instead of module-local system-font debug styling');
assert(styleSource.includes("font-family: 'KhymeryyanRomanLetters+Numbers'"), 'Entranced command must use the game HUD font');
assert(styleSource.includes('font-size: 24px'), 'Entranced APPROACH/FLEE action text must be twice the prior 12px size');
assert(styleSource.includes('font-size: 14px'), 'Entranced condition label must be twice the prior 7px size');
assert.match(styleSource, /#entrancedCommandBanner \{[\s\S]*background: transparent;/, 'Entranced command must have no visible background container');
assert.match(styleSource, /#entrancedCommandBanner \{[\s\S]*border: 0;/, 'Entranced command must have no visible border container');
assert.match(lichSource, /LUNGE_RING_REFERENCE_OUTER_RADIUS = 0\.46/, 'controller marker reference radius must stay aligned with the canonical game.js lunge stamp');
assert.match(lichSource, /LUNGE_RING_REFERENCE_THICKNESS = 0\.14/, 'controller marker reference thickness must stay aligned with the canonical game.js lunge stamp');
assert.match(lichSource, /ENTRANCER_RING_OUTER_RADIUS = LUNGE_RING_REFERENCE_OUTER_RADIUS \* 2/, 'controller marker must be twice the lunge-ring diameter scale');
assert.match(lichSource, /ENTRANCER_RING_THICKNESS = LUNGE_RING_REFERENCE_THICKNESS \* 2/, 'controller marker must be twice the lunge-ring line thickness');
assert.match(lichSource, /ENTRANCER_RING_PULSE_MS = 1000/, 'controller marker must pulse once per second');
assert.match(lichSource, /ENTRANCED_COMMAND_ANNOUNCE_MS = 750[\s\S]*ENTRANCED_COMMAND_COUNTDOWN_MS = 3000/, 'Entranced commands must have an announcement followed by a 3-2-1 grace countdown');
assert.match(lichSource, /commands you to \$\{command\}/, 'command banner must explicitly say that the controlling enemy commands the player to approach or flee');
assert.match(lichSource, /if \(entrancedGraceDisplay\(state\)\)[\s\S]{0,500}return; \/\/ Grace freezes Entranced exactly/, 'Entranced grace must bypass both movement damage and recovery');
assert.match(lichSource, /syntheticDelta[\s\S]{0,300}resolveEntrancedMovement\(target, state, command, deps\.TILE \|\| 64/, 'completed dodge/lunge must resolve as exactly one synthetic tile');
assert.match(lichSource, /liveEntrancedApplicators\(\)\.length === 0[\s\S]{0,120}clearEntrancedNow\(target\)/, 'last Kanthic death must immediately clear Entranced Health');
assert.match(lichSource, /speedPxS: 96[\s\S]*maxAgeS: 8\.5[\s\S]*homingBlendPerS: 3\.2/, 'Tothal fog must remain slow, long-lived, and seeking');
assert.match(lichSource, /registerFurnitureSfxSource\((?:projectile\.areaId \|\| )?ARENA_ID[\s\S]{0,300}TOTHAL_WIND_VOLUME/, 'Tothal fog must carry strong local wind through the existing BGS transport');
assert.match(lichSource, /projectilePower\(projectile\)[\s\S]{0,1000}mesh\.scale\.setScalar/, 'Tothal lifetime power must visibly shrink its fog ball');
assert.match(lichSource, /frostbittenStamina.*\* power/, 'Tothal Frostbitten Stamina payload must weaken with projectile age');
assert.match(lichSource, /WESTERN_SLOPE_SNOW_DEPTH_REFERENCE = 0\.22[\s\S]*PETROLEUM_SURFACE_DEPTH = WESTERN_SLOPE_SNOW_DEPTH_REFERENCE;/, 'Spell puddles share the full static-plasm surface height');
assert.match(lichSource, /PETROLEUM_OPACITY = 0\.88/, 'Spell plasm uses the same opacity as the static ruin hazard');
assert.match(lichSource, /PETROLEUM_TEXTURE_PATH = 'assets\/textures\/canvas\.png'/, 'Kanthic petroleum must reuse the Western Slope canvas texture');
assert.match(lichSource, /rgb: \[37, 28, 52\][\s\S]{0,1600}petroleumSurfaceMaterial\.map = finalTexture/, 'plasm tint must match the static ruin color while preserving canvas texture grain');
assert.match(lichSource, /buildPetroleumSurfaceGeometry[\s\S]*cells\.set\(plasmCellKey/, 'Arena plasm uses individually removable tile surfaces');
assert.doesNotMatch(lichSource, /const amber = new THREE\.MeshBasicMaterial|const violet = new THREE\.MeshBasicMaterial/, 'old amber/violet gasoline sheen must be removed');
assert.match(lichSource, /HRONAL_STONE_INSTANCE_CAP = 112/, 'Hronal stone visuals must have a bounded per-eruption instance budget');
assert.match(lichSource, /new THREE\.InstancedMesh\(hronalStoneGeometry, hronalStoneMaterial, HRONAL_STONE_INSTANCE_CAP\)/, 'Hronal warning stones must batch into one instanced draw call per eruption');
assert.doesNotMatch(lichSource, /new THREE\.Mesh\(hronalStoneGeometry, hronalStoneMaterial\)/, 'Hronal must not regress to one mesh\/draw call per stone particle');
assert.match(lichSource, /if \(!Number\.isInteger\(slot\)\) return; \/\/ Visual-only cap/, 'Hronal particle spawning must stop growing once the instance budget is full');
assert.match(lichSource, /lavaFountain = new THREE\.Mesh\([\s\S]{0,300}ConeGeometry/, 'Hronal eruption must add a vertical lava fountain at the damage moment');
assert.match(lichSource, /lavaFountainCore = new THREE\.Mesh\([\s\S]{0,300}ConeGeometry/, 'Hronal lava fountain must include a bright inner core');
assert.match(lichSource, /fountainPulse = Math\.max\(0\.001, Math\.sin\(lifeT \* Math\.PI\)\)/, 'lava fountain must rise and collapse during the eruption flash');
assert.match(lichSource, /for \(const erupt of eruptions\) \{ \/\/ Deleting the current Set entry is safe/, 'Hronal update must avoid cloning the eruption Set every frame');
assert.match(lichSource, /HRONAL_ERUPTION_RADIUS_TILES = 1\.35 \/ 3/, 'Hronal warning radius must stay tied exactly to one third of Grehlr minimum AOE');
assert.match(lichSource, /assets\/textures\/carved_smooth\.png[\s\S]{0,300}#6a6460/, 'Hronal stone clods must reuse the town cliff texture and fill');
assert.equal(terrainMaterials.byMap?.town?.cliff?.texture || terrainMaterials.byMap?.map_hobunji_town?.cliff?.texture || 'carved_smooth.png', 'carved_smooth.png', 'town cliff material regression must still resolve carved_smooth.png');
assert.match(lichSource, /makeEruptingEarth\(lich, target, 4 \* \(windupS \+ strikeS\)\)/, 'Hronal ground warning must last exactly four times the cast windup+strike');
assert.match(lichSource, /const eruptions = new Set\(\)/, 'Hronal warnings must be independent records so several can coexist');
assert.match(lichSource, /addAffliction\?\.\(actor, 'burningHealth', erupt\.payload\.burningHealth \* \(window\.RangedWeapons\?\.POWER_SCALE \?\? 1\)\)/, 'only the final lava eruption applies Hronal Burning Health');

assert.match(lichSource, /new THREE\.RingGeometry\(inner, outer, 24\)/, 'controller marker must use the same 24-segment ring geometry as lunge stamps');
assert.match(lichSource, /blending: THREE\.AdditiveBlending, fog: false/, 'controller marker must use the same additive fog-free material language as lunge stamps');
assert.match(lichSource, /player\?_entrancedCommandState|_entrancedCommandState\?\.source/, 'controller marker must resolve from the latest referential Entranced source');
assert.match(lichSource, /source\.lichType !== 'kanthic'/, 'only the controlling Kanthic lich receives the Entranced owner marker');
assert.match(lichSource, /AuthoredFurniture[\s\S]{0,700}createEmitterVisual/, 'controlling Kanthic must use the existing authored particle-emitter renderer for its body-height aura');
assert.match(lichSource, /function commandHudColor\(command\)[\s\S]*--danger[\s\S]*--accent/, 'controller aura must use the same semantic Flee\/Approach colors as the HUD text');
assert.match(lichSource, /id: 'entranced_controller_fire'[\s\S]{0,500}rate: 92[\s\S]{0,300}colorA: palette\.bright[\s\S]{0,100}colorB: palette\.color/, 'Entranced controller must remain a large body-height command-colored fire emitter');
assert.match(lichSource, /entrancerAuraVisual\.update\?[\s\S]*colorA: palette\.bright[\s\S]*colorB: palette\.color/, 'live aura must recolor immediately when the controlling lich switches Approach\/Flee');
assert.match(lichSource, /function controllerBehindCamera\(source\)[\s\S]*getActiveCamera\?\.\(\)[\s\S]*forward\.dot\(toSource\.normalize\(\)\) < 0/, 'behind-camera detection must use the active camera forward plane rather than player yaw');
assert.match(lichSource, /updateEntrancerEdgeAura\(source, palette\.command, entrancerBehindCamera\)/, 'behind-camera controller must drive the screen-edge aura from the same live command state');
assert.match(styleSource, /#entrancedCommandEdgeAura\.approach \{ color: var\(--accent\); \}/, 'Approach edge aura must exactly share the HUD accent color');
assert.match(styleSource, /#entrancedCommandEdgeAura\.flee \{ color: var\(--danger\); \}/, 'Flee edge aura must exactly share the HUD danger color');
assert.match(styleSource, /#entrancedCommandEdgeAura\.visible[\s\S]*box-shadow|#entrancedCommandEdgeAura \{[\s\S]*box-shadow:/, 'behind-camera cue must visibly surround the screen edges rather than add another center-screen marker');
assert.match(lichSource, /LICH_CAST_WEAPON_KEY = 'pickshovel_nativeCopper'/, 'lich casting must reference an existing Light Weapon definition');
assert.match(lichSource, /LICH_CAST_COMBO_ID = 'pokeCombo'/, 'lich casting must reuse the existing light-weapon thrust combo');
assert.match(lichSource, /socket\.name = 'lich_empty_light_weapon'/, 'visible reference weapon geometry must be replaced with an empty held weapon object');
assert.match(lichSource, /window\.Combat\?\.comboData\?\.\[LICH_CAST_COMBO_ID\]/, 'lich casts must read the existing player attack animation steps rather than a bespoke pose');
assert.match(lichSource, /window\.Combat\?\.beginStagedAction/, 'lich abilities must use the existing staged Neutral→Windup→Strike attack timing');
assert.match(lichSource, /rig\.placeHandWorld\('right', handPosition, handQuaternion\)/, 'lich procedural right hand must attach to the animated empty weapon object');
assert.match(combatBanditSource, /portrait\.userData\.proceduralHandParent = handsPivot[\s\S]*group\.add\(portrait\)/, 'shared hostile builder must keep the PNGPlaneAvatar hand-driver root parented in the visible entity hierarchy');
assert.match(combatBanditSource, /handRigAvatarRoot: portrait/, 'lich avatarRef must expose the registered procedural hand root');
assert.match(lichSource, /const registeredRoot = entity\?\.avatarRef\?\.handRigAvatarRoot/, 'lich cast-hand lookup must prefer the retained registered hand root');
assert.match(combatBanditSource, /proceduralHandToolHolder = flaskActive \? c\._banditFlaskToolHolder : \(useRanged \? c\._banditRangedToolHolder : c\._banditToolHolder\)/, 'hostile hand owner must publish its live flask/ranged/melee holder every animation update');
assert.match(handFrameSource, /proceduralHandToolHolder[\s\S]*ownedHolder\?\.parent/, 'final-render procedural hand driver must accept a hostile-owned held object');
assert.match(handFrameSource, /const playerOwnedHolder = !ownedHolder[\s\S]*toolHolder === gameDeps\.toolHolder/, 'lich hand record must never read the player\'s baked weapon-holder matrix');
assert.match(handFrameSource, /holderAuthority: record\?\.avatarRoot\?\.userData\?\.proceduralHandToolHolder \? 'actor-owned-world-transform'/, 'hand diagnostics must identify actor-owned hostile transform authority');
assert.match(handFrameSource, /proceduralHandToolKey[\s\S]*currentToolKey\(record\)/, 'hostile hand sync must use that hostile\'s weapon key rather than the player singleton stance');
assert.match(combatBanditSource, /const resolvedRosterDyes = applyRosterDyesToProfile\(profile, roster\)/, 'lich visible portrait must explicitly reconcile its hood/bodywrap dye before rasterization');
assert.match(lichSource, /if \(ability === 'summon'\) \{[\s\S]*?lichRaiseDead[\s\S]*?else summonMinion\(lich\);[\s\S]*else firePrimary\(lich, target, \{ windupS, strikeS \}\);/, 'both summon and primary spell abilities must fire from the reused attack strike phase with exact cast timing available to Hronal');
assert.match(proceduralLegSource, /function applyHoverPose\(side, dt\)/, 'procedural leg system must own a real two-bone hover pose rather than post-rotating feet');
assert.match(proceduralLegSource, /bendDegX = -31[\s\S]*solveTwoBoneLeg/, 'hover pose must keep visibly flexed dangling knees through the shared leg solver');
assert.match(proceduralLegSource, /function setHoverMode\(enabled\)[\s\S]*function isHoverMode\(\)/, 'procedural leg handles must expose explicit hover ownership');
const suppressedIndex = proceduralLegSource.indexOf('if (suppressed) {', proceduralLegSource.indexOf('function update(dt, speedWorldUnitsPerSecond'));
const hoverIndex = proceduralLegSource.indexOf('if (state.hoverEnabled || motion?.airborne) {', suppressedIndex);
assert(suppressedIndex >= 0 && hoverIndex > suppressedIndex, 'explicit prone/death suppression must outrank active hover pose');
assert.match(lichSource, /HOVER_HEIGHT_MODEL_FRACTION = 0\.58/, 'lich hover height must scale from rendered model height');
assert.match(lichSource, /lich\.groundLift = baseGroundLift \+ lich\._lichHoverOffsetWorld/, 'hover must use existing render baseline without changing ground-plane AI coordinates');
assert.match(lichSource, /!lich\.prone/, 'active hover must drop while a lich is prone');
const arenaRespawnStart = gameSource.indexOf("if (currentArea === 'map_dev_arena')", gameSource.indexOf('function respawnPlayer()'));
const arenaRespawnEnd = gameSource.indexOf('const totem = _isZoneArea', arenaRespawnStart);
assert(arenaRespawnStart >= 0 && arenaRespawnEnd > arenaRespawnStart, 'Testing Arena needs a dedicated respawn branch before ordinary Root Totem/farm fallback');
const arenaRespawnBlock = gameSource.slice(arenaRespawnStart, arenaRespawnEnd);
assert.match(arenaRespawnBlock, /EXTERIOR_ZONES\.map_dev_arena[\s\S]*entryCol[\s\S]*entryRow/, 'arena death must respawn at the authored Testing Arena entry');
assert.doesNotMatch(arenaRespawnBlock, /_returnToFarmMeshes\(/, 'arena death must never invoke the farm scene fallback');
assert.match(arenaRespawnBlock, /player\.health = player\.maxHealth[\s\S]*player\.stamina = player\.maxStamina/, 'arena respawn must restore combat resources');
assert.match(arenaRespawnBlock, /Object\.keys\(window\.ResourceSystem\?\.AFFLICTIONS \|\| \{\}\)/, 'arena respawn must clear stale affliction buildup that could instantly re-kill the test player');

// Gameplay contract: real attack and puddle loops may not call the old directional-control applicator.
const directImpact=lichSource.slice(lichSource.indexOf('  function damageActor('),lichSource.indexOf('  function disposeObject3D('));
const puddleUpdate=lichSource.slice(lichSource.indexOf('  function updatePuddles('),lichSource.indexOf('  function updateProjectiles('));
assert.doesNotMatch(directImpact,/applyEntranced\(/,'Direct Kanthic hits must never issue Entranced commands');
assert.doesNotMatch(puddleUpdate,/applyEntranced\(/,'Standing in plasm must never issue Entranced commands');
assert.match(directImpact,/makeGasolinePuddle\(projectile.owner,hitX,hitY\)/,'Direct hits deposit a puddle as well as misses');
assert.doesNotMatch(directImpact,/addGooSlow\(/,'Kanthic direct hits do not slow or control actors');
assert.match(directImpact,/if\(projectile.type==='kanthic'\)[\s\S]*?makeGasolinePuddle\([\s\S]*?return;/,'Kanthic impacts deposit plasm and exit before the direct-damage path');
assert.match(puddleUpdate,/PUDDLE_SINK_SECONDS/,'Puddle contact must use sustained lethal immersion, not Entranced control');
assert.match(lichSource,/PUDDLE_MAX_ACTIVE = 12/,'Visual collision budget must remain bounded');
assert.match(lichSource,/isProtectedPlasmAt\?\.\(worldX,worldZ\)/,'Boss spell impacts must spare protected ruin checkpoints');
assert.match(lichSource,/isProtectedPlasmAt\?\.\(actor.x\/tile/,'Respawned actors must be immune to overlapping boss plasm');

// Isolated live-path test of material sharing, refresh, cap, overlap-safe immersion and cleanup.
const v=()=>({x:0,y:0,z:0,set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}});
class PlasmGroup {constructor(){this.position=v();this.rotation=v();this.scale={set(){}};this.children=[];} add(child){this.children.push(child);child.parent=this;}remove(child){this.children=this.children.filter(x=>x!==child);}}
class PlasmMesh extends PlasmGroup {constructor(geometry,material){super();this.geometry=geometry;this.material=material;}}
class PlasmGeometry {setAttribute(){return this;}setIndex(){return this;}computeVertexNormals(){}computeBoundingSphere(){}}
context.THREE={
 Group:PlasmGroup,Mesh:PlasmMesh,BufferGeometry:PlasmGeometry,
 Float32BufferAttribute:class {constructor(array,size){this.array=array;this.size=size;}},
 MeshBasicMaterial:class {constructor(opts){Object.assign(this,opts);this.color={set(){}};}},
 DoubleSide:2,
};
const liveScene={add(node){node.parent=this;},remove(node){node.parent=null;}};
const caster={id:'plasm-boss',areaId:'map_dev_arena',scene:liveScene,health:100};
player.x=64*6;player.y=64*6;player.health=100;
let puddle=api.makeGasolinePuddle(caster,player.x,player.y);
assert(puddle,'Kanthic hit must construct a real puddle');
assert.equal(api.debugSnapshot().puddles,1);
assert.equal(api.makeGasolinePuddle(caster,player.x+1,player.y),puddle,'Overlapping casts refresh the same mesh');
assert.equal(api.debugSnapshot().puddles,1);
const blockedCell={area:'map_dev_arena',x:6,z:6,y:puddle.groundY};
assert.equal(api.clearPlasmTile({...blockedCell,y:puddle.groundY+3}),0,'Do not cleanse a different elevation');
assert.equal(api.clearPlasmTile(blockedCell),1,'Cleanse exactly the hit arena tile');
assert(!puddle.cells.has('6,6'));
assert(puddle.cells.size>0,'Neighboring arena tiles remain');
windowObject.AdventuringJug={isConsecrated:t=>t.area===blockedCell.area&&Math.floor(t.x)===6&&Math.floor(t.z)===6};
assert.equal(api.makeGasolinePuddle(caster,player.x,player.y),null,'Consecrated tile rejects a new cast or refresh');
windowObject.RangedWeapons.update(.5);
assert.equal(api.debugSnapshot().playerPlasmSinkPct,0,'Cleansed tile has no residual immersion');
delete windowObject.AdventuringJug;
player.x=5.5*64;player.y=5.5*64;
windowObject.RangedWeapons.update(.5);
assert(api.debugSnapshot().playerPlasmSinkPct>0,'Plasm starts the sustained immersion meter on contact');
player.x=2000;player.y=2000;windowObject.RangedWeapons.update(.25);
assert.equal(api.debugSnapshot().playerPlasmSinkPct,0,'Stepping off plasm immediately resets immersion');
for(let i=0;i<20;i++)api.makeGasolinePuddle(caster,128+i*200,128);
assert.equal(api.debugSnapshot().puddles,12,'Twelve patches cap concurrent meshes under sustained multiple-lich casts');
for(let i=0;i<50;i++)windowObject.RangedWeapons.update(.25);
assert.equal(api.debugSnapshot().puddles,0,'Every temporary patch expires without lingering collision or visuals');

// The ruin's visual sinking elevation is NOT the player's real support. The previous
// implementation read its own sinking offset back as floor altitude, interrupting the
// hazard. This test uses a sunken floor and a collision wall to exercise both paths.
const ruinArea='map_i_dev_random_ruin'; // Simulated active ruin for the additional boss-plasm integration checks.
const ruinTiles=new Set(['7,7','8,7','9,7']); // Used by the real puddle floor-occupancy gate and pull movement.
let ruinGroundHeight=-2;
let ruinPresentationY=-2; // The displayed player height must not be mistaken for stable floor support.
let ruinSolid=true; // Blocks pull through an authored door or solid footprint.
windowObject.DevRandomRuin={
  getRuntimeContext:()=>({floorSet:ruinTiles}),
  getGroundSupportYAt:()=>ruinGroundHeight,
  getPlayerGroundSupportY:()=>ruinGroundHeight,
  getPlayerSupportY:()=>ruinPresentationY,
  syncPlayerPresentationHeight:y=>{ruinPresentationY=y;},
};
windowObject.DevRandomRuinTileOccupancy={solidAt:()=>ruinSolid};
windowObject.DevRandomRuinLichThemes={isProtectedPlasmAt:()=>false,isPlasmAt:()=>false};
windowObject.DevRandomRuinSimplePuzzles={ownsPlayerMotion:()=>false};
api.allowArea(ruinArea);
currentArea=ruinArea;
player.areaId=ruinArea;
player.x=7.8*64;player.y=7.5*64;player.health=100;
const ruinCaster={id:'ruin-lich',areaId:ruinArea,scene:liveScene,health:100};
assert.equal(api.makeGasolinePuddle(ruinCaster,7.5*64,7.5*64),null,'Projectile hitting a wall cannot deposit plasm inside a solid footprint');
ruinSolid=false;
const ruinPatch=api.makeGasolinePuddle(ruinCaster,7.5*64,7.5*64);
assert(ruinPatch,'Clear, walkable sunken-floor tile accepts boss plasm');
assert.equal(ruinPatch.groundY,-2,'Spell puddles use actual ruin surface elevation, not the generic zero-height area grid');
assert(ruinPatch.cells.has('7,7'),'Fallback includes the actual sunken support');
assert(!ruinPatch.cells.has('7,6'),'Fallback excludes tiles outside the ruin floor set');
ruinSolid=true;
for(let i=0;i<3;i++)windowObject.RangedWeapons.update(.7);
assert.equal(player.x,7.8*64,'Plasm pull cannot move the player through a solid door or wall');
assert.equal(player.y,7.5*64,'Plasm pull preserves blocked Z movement as well');
assert(api.debugSnapshot().playerPlasmSinkPct>70,'Immersion continues for 2.1 seconds even as the displayed body sinks below its true floor');
assert(ruinPresentationY< -2.5,'Sinking animation tracks the real sunken-floor height');
player.x=11*64;player.y=11*64;
windowObject.RangedWeapons.update(.1);
assert.equal(api.debugSnapshot().playerPlasmSinkPct,0,'Stepping off a ruin puddle resets its contact meter');
assert.equal(ruinPresentationY,-2,'Leaving a plasm puddle restores the real support height immediately');
let sharedDisposed=0,sharedCreated=0;
windowObject.DevRandomRuinLichThemes.createSpellPlasm=(x,z)=>{
  assert.equal(x,8.5);assert.equal(z,7.5);sharedCreated++;
  return {contains:x=>x>=8&&x<10,dispose(){sharedDisposed++;}};
};
ruinSolid=false;
const sharedPatch=api.makeGasolinePuddle(ruinCaster,8.5*64,7.5*64);
assert.ok(sharedPatch?.ruinPlasm,'Ruin combat deposits through the canonical tile composer');
assert.equal(sharedCreated,1);
assert.equal(api.makeGasolinePuddle(ruinCaster,9.2*64,7.5*64),sharedPatch,'Impact inside the canonical tile footprint refreshes the existing patch');
assert.equal(sharedCreated,1,'Tile-edge refresh does not allocate another mesh');
for(let i=1;i<=11;i++){
  ruinGroundHeight=i*2;
  assert.ok(api.makeGasolinePuddle(ruinCaster,8.5*64,7.5*64)?.ruinPlasm,'A spell on another elevation must not refresh a lower patch');
}
assert.equal(api.debugSnapshot().puddles,12);
const disposedBeforeRejectedCast=sharedDisposed;
windowObject.DevRandomRuinLichThemes.createSpellPlasm=()=>null;
ruinGroundHeight=99;
assert.equal(api.makeGasolinePuddle(ruinCaster,8.5*64,7.5*64),null);
assert.equal(api.debugSnapshot().puddles,12,'A rejected deposit at the cap must not evict an existing patch');
assert.equal(sharedDisposed,disposedBeforeRejectedCast);
player.areaId='farm';
currentArea='farm';
windowObject.RangedWeapons.update(.1);
assert.equal(api.debugSnapshot().puddles,0,'Ruin departure disposes remaining boss puddles');
assert.equal(sharedDisposed,sharedCreated,'Area cleanup releases every composer-owned spell patch exactly once');
 // Retreat removes the retiring guardian's residual effects immediately, without waiting for the next projectile tick.
 currentArea=ruinArea;player.areaId=ruinArea;
 player.afflictions.entrancedHealth=12;
 player._entrancedCommandState={source:ruinCaster};
 api.addGooSlow(player);
 player._kanthicPuddleSink={elapsed:.6};
 api.clearBossEffects(ruinCaster);
 assert.equal(player.afflictions.entrancedHealth,0,'Boss disposal clears its legacy Entranced status');
 assert.equal(player._entrancedCommandState,undefined,'Boss disposal releases its command state');
 assert.equal(player._kanthicGooSlow,undefined,'Boss disposal restores movement speed immediately');
 assert.equal(player._kanthicPuddleSink,undefined,'Boss disposal restores presentation height immediately');
 assert.equal(windowObject.Combat.getMovementSpeedMul(),1,'No retired boss slowdown survives on the active map');
 player.afflictions.entrancedHealth=7;
 const unrelatedController={id:'independent'};
 player._entrancedCommandState={source:unrelatedController};
 api.clearBossEffects(ruinCaster);
 assert.equal(player._entrancedCommandState.source,unrelatedController,'Other referential controllers are not overwritten by the retired lich');
 assert.equal(player.afflictions.entrancedHealth,7,'Other controller buildup is not cleared');
 delete player._entrancedCommandState;
 player.afflictions.entrancedHealth=0;
 

console.log('Harlyao Lich regression checks passed.');

})().catch(error => { console.error(error); process.exitCode = 1; });
