#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const vm = require('node:vm'); // Executes actual private game and livestock input functions without a 3D scene.
const root = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

global.CustomEvent = class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } };
global.document = { getElementById: () => null, querySelector: () => null, dispatchEvent: () => {}, addEventListener: () => {} };
global.addEventListener = () => {}; // Browser load-hook stand-in used by alchemy-flasks.js's optional UI bootstraps.
global.window = { InventoryStacks: require('./lib/inventory-stacks'), SCRATCHBONES_CONFIG: { game: { combat: { resourceSystem: {} } } } };
require(path.join(root, 'docs/js/combat/resource-system.js'));

const player = { health: 20, maxHealth: 100, stamina: 40, maxStamina: 100, footing: 50, maxFooting: 100 };
window.ResourceSystem.initEntity(player);
window.Combat = { deps: { player } };
let alchemyLevel = 0;
let alchemyXp = 0;
window.SkillSystem = {
  level: key => key === 'alchemy' ? alchemyLevel : 0,
  XP_GAINS: { alchemyBrew: 8, alchemyDiscovery: 18, alchemyTarget: 5 },
  award: (key, amount) => { if (key === 'alchemy') alchemyXp += amount; },
};
window.EffectBuffBar = { registerProvider: () => {}, refresh: () => {} };
require(path.join(root, 'docs/js/alchemy-system.js'));

const inventory = {};
const ITEM_DEFS = {};
window.AlchemySystem.init({
  ITEM_DEFS, inventory, getPlayer: () => player, random: () => 0.25,
  clampInventoryStack: key => { if ((inventory[key] || 0) <= 0) delete inventory[key]; },
  refreshItemScroll: () => {}, buildInventoryGrid: () => {}, refreshActionBar: () => {},
  showToast: () => {}, saveMemberWorldData: () => {}, getInCombat: () => true,
});

const A = window.AlchemySystem;
const R = window.ResourceSystem;
const reagentEntries = Object.entries(A.REAGENT_DEFS);
assert.strictEqual(reagentEntries.length, 28, 'the original twenty reagents plus eight new mushrooms must remain');
for (const [key, definition] of reagentEntries) {
  assert.deepStrictEqual(Object.keys(definition.traits).sort(), ['drive', 'humour', 'magnetism'], `${key} must have exactly three trait categories`);
  assert.ok(A.validateTraits(definition.traits), `${key} must use valid trait values`);
  assert.ok(A.nativeRecipeForReagent(key), `${key}'s native trio must be authored`);
  assert.ok(['waterEdge','treeRoots','cliffBase','rockEdge','shrubEdge'].includes(definition.habitat), `${key} must declare a terrain sub-habitat`);
}
assert.strictEqual(Object.keys(A.RECIPE_DEFS).length, 53, 'existing reactions, thirteen persistent spouse perfumes, and Fertility must exist');
assert.strictEqual(A.RECIPE_BY_TRAITS['senses.afflict.fire']?.id, 'fireFlask', 'Fire Flask must be brewable from the standard three-trait reaction system');
assert.strictEqual(A.RECIPE_BY_TRAITS['bones.afflict.fire']?.id, 'blastingFlask');
assert.ok(A.enumerateRecipes(A.STANDARD_RECIPE_INGREDIENTS.blastingFlask).some(outcome=>outcome.recipeId==='blastingFlask'), 'Blasting Flask has a legal standard recipe');
assert.strictEqual(A.RECIPE_DEFS.blastingFlask.application,'blast');
assert.strictEqual(A.RECIPE_BY_TRAITS['senses.lighten.fire'], undefined, 'undefined permutations must remain invalid');

function combinations(values, size, start = 0, prefix = [], out = []) {
  if (!size) { out.push(prefix); return out; }
  for (let i = start; i <= values.length - size; i++) combinations(values, size - 1, i + 1, [...prefix, values[i]], out);
  return out;
}
const reagentKeys = reagentEntries.map(([key]) => key);
const validTriple = combinations(reagentKeys, 3).find(keys => A.enumerateRecipes(keys).length);
assert.ok(validTriple, 'the authored reagent set must support three-reagent brewing');
for (const keys of combinations(reagentKeys, 2)) {
  assert.strictEqual(A.enumerateRecipes(keys).length, 0, 'two reagents must never constitute a brewable reaction');
}
for (const assignment of A.enumerateRecipes(validTriple).flatMap(outcome => outcome.assignments)) {
  assert.ok(validTriple.every(key => assignment.contributes[key].length === 1), 'every three-reagent assignment must use each reagent exactly once');
}
const completablePair = combinations(reagentKeys, 2).find(keys => A.canCompleteSelection(keys));
assert.ok(completablePair, 'partial ingredient selection must remain usable when a legal third reagent exists');
for (const candidate of reagentKeys.filter(key => !completablePair.includes(key))) {
  assert.strictEqual(A.canAddReagent(completablePair, candidate), A.enumerateRecipes([...completablePair, candidate]).length > 0, 'ingredient graying must validate exact three-reagent completions');
}

inventory[completablePair[0]] = 1; inventory[completablePair[1]] = 1;
const pairBefore = { ...inventory };
assert.strictEqual(A.brewFrom(completablePair).ok, false, 'two-reagent selections must not brew');
assert.deepStrictEqual(inventory, pairBefore, 'rejected two-reagent brews must not consume ingredients');

for (const key of validTriple) inventory[key] = Math.max(1, inventory[key] || 0);
const brewedTriple = A.brewFrom(validTriple, { random: () => .25 });
assert.ok(brewedTriple.ok, 'a valid three-reagent reaction must brew');
assert.strictEqual(brewedTriple.consumed.length, 3, 'every successful brew must consume three reagents');
for (const key of validTriple) assert.strictEqual(inventory[key] || 0, 0, `${key} must be consumed by the three-reagent brew`);

for (const keys of combinations(reagentKeys, 3)) {
  const outcomes = A.enumerateRecipes(keys);
  if (outcomes.length) assert.ok(A.RECIPE_DEFS[A.chooseOutcome(outcomes, null, () => .999).recipeId], 'random brewing must never return an undefined recipe');
}
const rarityTriple = combinations(reagentKeys, 3).find(keys => {
  const outcomes = A.enumerateRecipes(keys);
  return outcomes.some(outcome => outcome.recipeId === 'breedingGigantism') && outcomes.some(outcome => A.outcomeWeight(outcome) === 1);
});
assert.ok(rarityTriple, 'at least one ingredient trio must expose breeding Gigantism alongside a normal-weight reaction');
const rarityOutcomes = A.enumerateRecipes(rarityTriple);
const rareOutcome = rarityOutcomes.find(outcome => outcome.recipeId === 'breedingGigantism');
const commonOutcome = rarityOutcomes.find(outcome => A.outcomeWeight(outcome) === 1);
assert.strictEqual(A.outcomeWeight(rareOutcome), 0.1, 'breeding potions must use the authored 0.10 base reaction weight before targeting bonuses');
assert.strictEqual(A.RECIPE_DEFS.breedingPygmation.brewWeight, 0.1, 'Breeding Pygmation must use the same 0.10 base reaction weight before targeting bonuses');
assert.strictEqual(A.RECIPE_DEFS.potionOfFertility.brewWeight, 0.1, 'Fertility is a real rare livestock reaction');
assert.strictEqual(A.RECIPE_DEFS.potionOfFertility.daysReduced, 1, 'Fertility always reduces one in-game day');
assert.ok(A.enumerateRecipes(['palehartLichen', 'cloudberryVine', 'mireLotusBud']).some(outcome => outcome.recipeId === 'potionOfFertility'), 'Fertility standard ingredients brew a real three-source reaction');
assert.ok(A.outcomeWeight(rareOutcome) < A.outcomeWeight(commonOutcome), 'breeding potions must carry a lower natural reaction weight');
assert.ok(A.targetingProbability(20, rarityOutcomes, rareOutcome.recipeId) < A.targetingProbability(20, rarityOutcomes, commonOutcome.recipeId), 'rare reaction weight must also reduce targeting reliability');
const weightedCounts = Object.fromEntries(rarityOutcomes.map(outcome => [outcome.recipeId, 0]));
for (let i = 0; i < 1000; i++) weightedCounts[A.weightedOutcome(rarityOutcomes, () => (i + 0.5) / 1000).recipeId]++;
assert.ok(weightedCounts[rareOutcome.recipeId] < weightedCounts[commonOutcome.recipeId], 'untargeted brewing must naturally produce rare breeding reactions less often');

let previousChance = 0;
for (let level = 0; level <= 20; level++) {
  const chance = A.targetingProbability(level, 2);
  assert.ok(chance >= previousChance, 'target probability must rise monotonically');
  previousChance = chance;
}
assert.strictEqual(A.targetingProbability(0, 1), 1, 'a sole possible target must be automatic');

inventory.thistledownCap = 1;
player.health = 20;
const rawHealing = A.consumeRawReagent('thistledownCap');
assert.strictEqual(rawHealing.potencyFactor, .25, 'raw use must report quarter potency');
assert.strictEqual(player.health, 28, 'raw Healing reagent must restore one quarter of the brewed base amount');
assert.ok(A.isRecipeKnown('healingPotion'), 'raw use must discover its native recipe');
inventory.bogwortLeaf = 1;
const bruiseBefore = R.getAffliction(player, 'bruisedHealth');
A.consumeRawReagent('bogwortLeaf');
assert.strictEqual(R.getAffliction(player, 'bruisedHealth') - bruiseBefore, 8.5, 'harmful raw Afflict reagents must harm the consumer at quarter potency');

alchemyLevel = 10;
const storedKey = A.ensureRecipeItemDef('potionOfStrength', A.potencyTierForLevel());
alchemyLevel = 20;
assert.strictEqual(A.parseBrewedItemKey(storedKey).potencyTier, 2, 'stored potency must not change after later level-ups');

R.addAffliction(player, 'bleedingHealth', 20);
R.addAffliction(player, 'poisonedHealth', 20);
R.addAffliction(player, 'infectedStamina', 20);
A.applyRecipeToEntity('woundRemedy', 1, player);
assert.strictEqual(R.afflictionTotalByFamily(player, 'damage'), 0, 'family cleanse must remove a potency-scaled total across the family');
A.applyRecipeToEntity('antidote', 1, player);
assert.strictEqual(R.afflictionTotalByTag(player, 'toxin'), 0, 'tag cleanse must overlap families and clear toxin-tagged buildup');

const staminaPotionEntity = {
  health: 100, maxHealth: 100, stamina: 55, maxStamina: 100,
  footing: 100, maxFooting: 100, exhaustion: { active: true, blackStamina: 90 },
};
R.initEntity(staminaPotionEntity);
R.addAffliction(staminaPotionEntity, 'windedStamina', 30);
A.applyRecipeToEntity('staminaPotion', 1, staminaPotionEntity);
assert.strictEqual(staminaPotionEntity.exhaustion.active, false, 'Stamina Potion can finish Black Stamina recovery');
assert.strictEqual(staminaPotionEntity.exhaustion.blackStamina, 100);
assert.strictEqual(staminaPotionEntity.stamina, 0, 'Stamina Potion leaves normal Stamina at zero when it finishes Black Stamina recovery');
A.applyRecipeToEntity('staminaPotion', 1, staminaPotionEntity);
assert.strictEqual(staminaPotionEntity.stamina, 34, 'a later Stamina Potion restores the normal pool after Exhausted has cleared');
assert.ok(staminaPotionEntity.stamina <= R.getEffectiveMax(staminaPotionEntity, 'stamina'), 'normal potion restoration respects Winded Stamina effective max');

A.applyRecipeToEntity('potionOfStrength', 1, player);
const strength = A.activeEffects.find(effect => effect.recipeId === 'potionOfStrength');
A.applyRecipeToEntity('potionOfFury', 1, player);
const fury = A.activeEffects.find(effect => effect.recipeId === 'potionOfFury');
assert.ok(fury.magnitude >= strength.magnitude * 2 && fury.durationS < strength.durationS / 3, 'Fire buffs must be much stronger and shorter');
assert.ok(A.RECIPE_DEFS.hemorrhageFlask.amount > A.RECIPE_DEFS.woundingFlask.amount, 'Fire flasks must apply greater immediate buildup');
assert.ok(!('lingerDuration' in A.RECIPE_DEFS.hemorrhageFlask), 'Fire flasks must not create lingering hazards');

player.footing = 80;
A.applyRecipeToEntity('rushNarcotic', 1, player);
assert.ok(A.activeEffects.some(effect => effect.recipeId === 'rushNarcotic'), 'narcotics must grant their authored buff');
assert.strictEqual(player.footing, 45, 'Rush must immediately apply its Footing drawback');

// A small Three.js stand-in exercises consumption, cancel, deterministic
// travel, self-splash, and ResourceSystem application without a browser.
class Vec { set(x, y, z) { this.x = x; this.y = y; this.z = z; } setScalar(v) { this.scalar = v; } copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; } }
class Object3D { constructor() { this.position = new Vec(); this.rotation = new Vec(); this.scale = new Vec(); this.parent = null; this.children = []; this.visible = true; this.userData = {}; } add(child) { child.parent = this; this.children.push(child); } }
class Group extends Object3D {}
class Mesh extends Object3D { constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; } }
class Points extends Mesh {}
class Geometry { constructor() { this.attributes = {}; } setAttribute(key, value) { this.attributes[key] = value; } dispose() {} }
class BufferAttribute { constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.needsUpdate = false; } get count() { return this.array.length / this.itemSize; } getX(i) { return this.array[i * 3]; } getY(i) { return this.array[i * 3 + 1]; } setZ(i, z) { this.array[i * 3 + 2] = z; } }
class Material { constructor(options) { Object.assign(this, options); } dispose() {} }
class RingGeometry extends Geometry { constructor(inner, outer) { super(); this.innerRadius = inner; this.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, outer, 0, 0, 0, outer, 0]), 3)); } }
const scene = { children: [], add(mesh) { mesh.parent = this; this.children.push(mesh); }, remove(mesh) { mesh.parent = null; this.children = this.children.filter(child => child !== mesh); } };
window.THREE = { Group, Mesh, Points, BufferGeometry:Geometry, BufferAttribute, PointsMaterial:Material, RingGeometry, SphereGeometry: Geometry, MeshBasicMaterial: Material, DoubleSide: 2, AdditiveBlending:2 };
require(path.join(root, 'docs/js/alchemy-flasks.js'));
const flaskKey = A.ensureRecipeItemDef('venomFlask', 0);
inventory[flaskKey] = 3;
let heldKey = flaskKey;
let rangedFlaskGear = {}; // Character-scoped loadout under test.
let rangedFlaskAllowed = true, rangedFlaskSaves = 0;
let priorFlaskKey = null, flaskDraws = 0, flaskStrikes = 0; // Observe real temporary-equipment and animation adapters.
const victim = { health:100,maxHealth:100,stamina:100,maxStamina:100,footing:100,maxFooting:100 };
R.initEntity(victim);
let terrainSlope = 0; // Enables raised-ground preview checks without changing the flat-ground gameplay fixtures.
let disposedFlasks = 0; // Verifies projectile sprite ownership ends at impact.
let impactCount = 0;
let shoulderView = false; // Switches the harness between legacy cursor aim and centered shoulder-ray aim.
const flaskSfxCues = []; // Captures semantic audio placeholders without requiring AudioSystem or media files.
let shadowScaleAtImpact = null; // Records the live telegraph size before its final contraction.
const projectileCreationCounts = []; // Confirms the thrown sprite captures the outgoing batch color before the bag majority changes.
const flaskDeps={
  THREE: window.THREE, TILE:64, inventory, getPlayer:() => player, getCurrentArea:() => 'farm', getActiveScene:() => scene,
  getAimAngle:() => 0, getGroundY:() => 0, getGroundYAtWorld:(x) => x * terrainSlope, getSelectedItemKey:() => heldKey,
  isShoulderView:() => shoulderView,
  getGearInventory:()=>rangedFlaskGear, saveGearInventory:()=>{rangedFlaskSaves++;}, canThrowRangedFlask:()=>rangedFlaskAllowed,
  equipQuickFlask:key=>{priorFlaskKey=heldKey;heldKey=key;return 'ranged';},
  restoreQuickFlask:slot=>{assert.equal(slot,'ranged');heldKey=priorFlaskKey;return true;},
  canContinueQuickFlask:()=>rangedFlaskAllowed,
  startThrowWindup:()=>{flaskDraws++;return true;},confirmThrowAnimation:()=>{flaskStrikes++;},
  makeFlaskProjectile:() => { projectileCreationCounts.push(inventory[flaskKey]); return new Mesh(new Geometry(), new Material({ map: 'authored-flask-sprite' })); },
  disposeFlaskProjectile:() => { disposedFlasks++; },
  getPlayerInteractionRay:() => ({ origin:{x:0,y:5,z:-2}, direction:{x:0,y:-0.2,z:1} }),
  getHeldWorldPosition:() => ({x:player.x / 64 || 0,y:1,z:player.y / 64 || 0}),
  getSplashEntities:() => [player, victim], spawnImpactPresentation:() => { impactCount++; },
  emitSfxCue:cue => {
    flaskSfxCues.push(cue.cueId);
    if (cue.cueId==='flask_impact') shadowScaleAtImpact=scene.children.find(mesh=>mesh.name==='flask_landing_shadow')?.scale.x ?? null;
  },
  clampInventoryStack:key => { if (inventory[key] <= 0) delete inventory[key]; }, refreshItemScroll:()=>{}, refreshActionBar:()=>{}, saveMemberWorldData:()=>{},
};
window.AlchemyFlasks.init(flaskDeps);
require('./load-thrown-flight.js')(window, { player, worldSurfaceY:(x) => x / 64 * terrainSlope }); // Real thrown-weapon flight.
player.x = 0; player.y = 0;
assert.ok(window.AlchemyFlasks.beginAim(), 'first action must enter aim');
const preview = scene.children.find(mesh => mesh.geometry?.innerRadius === 0); // Filled splash plane created by the actual owner.
assert.ok(preview, 'flask reticle must fill the AoE rather than only mark its edge');
window.PerkSystem = { rank: () => 2 };
terrainSlope = 0.3;
window.AlchemyFlasks.setTarget(128, 0);
assert.equal(window.AlchemyFlasks.setTarget(NaN, 0), false, 'invalid target input must not poison aim');
assert.equal(preview.scale.scalar, A.RECIPE_DEFS.venomFlask.splashRadius * 1.2, 'preview must include Empower Flasks radius');
assert.ok(Math.abs(preview.geometry.attributes.position.array[5] - terrainSlope) < 0.00001, 'plane edge height must conform to target terrain');
assert.ok(Math.abs(preview.position.y - (preview.position.x * terrainSlope + 0.035)) < 0.05, 'preview uses landing terrain rather than player ground');
terrainSlope = 0;
delete window.PerkSystem;
assert.strictEqual(inventory[flaskKey], 3, 'entering aim must consume nothing');
assert.ok(window.AlchemyFlasks.cancelAim(), 'cancel must exit aim');
assert.strictEqual(inventory[flaskKey], 3, 'cancel must consume zero flasks');
shoulderView = true;
window.AlchemyFlasks.beginAim();
assert.ok(window.AlchemyFlasks.diagnostics().target.y > 3 * 64 && window.AlchemyFlasks.diagnostics().target.y < 8 * 64, 'a far shoulder aim follows the ray and shows where the dropping throw really lands');
window.AlchemyFlasks.cancelAim();
shoulderView = false;
window.AlchemyFlasks.beginAim();
window.AlchemyFlasks.setTarget(128, 0);
window.AlchemyFlasks.confirmThrow();
window.AlchemyFlasks.update(.27);
window.AlchemyFlasks.update(.02); // Just past release: a thrown flask covers 2 tiles in about 0.15 s.
assert.deepEqual(window.AlchemyFlasks.diagnostics().projectileVisuals, ['authored-flask'], 'flight must show the flask sprite instead of a particle core');
assert.strictEqual(inventory[flaskKey], 2, 'release must consume exactly one flask');
assert.equal(projectileCreationCounts[0], 3, 'thrown flask sprite must capture the outgoing majority pigment before inventory consumption');
window.AlchemyFlasks.update(.5);
assert.strictEqual(impactCount, 1, 'impact presentation must occur once without owning gameplay resolution');
assert.ok(R.getAffliction(player, 'poisonedHealth') > 0 && R.getAffliction(victim, 'poisonedHealth') > 0, 'splash must affect valid nearby entities including the thrower through ResourceSystem');
assert.equal(disposedFlasks, 1, 'the rendered flask must release its sprite at impact');
assert.strictEqual(window.AlchemyFlasks.diagnostics().lastImpact.radiusTiles, A.RECIPE_DEFS.venomFlask.splashRadius, 'splash must use the recipe radius');
assert.ok(flaskSfxCues.includes('flask_throw_release') && flaskSfxCues.includes('flask_impact'), 'release and impact must emit decoupled semantic SFX placeholders');
// Landing-shadow cue: a fixed disc at the splash radius that fades in quickly
// and contracts over the flight to half the player's shadow footprint.
const shadowCfg = { radiusX:0.34, radiusZ:0.22, opacity:0.28 };
class ShadowGeometry extends Geometry { constructor() { super(); const array = new Float32Array([0,0,0, 1,0,0, 0,0,1]); this.setAttribute('position', Object.assign(new BufferAttribute(array, 3), { getZ(i) { return this.array[i * 3 + 2]; }, setY(i, y) { this.array[i * 3 + 1] = y; } })); } }
window.CharacterGroundShadow = { config:() => shadowCfg, surfaceOffset:() => 0.018, make:name => Object.assign(new Mesh(new ShadowGeometry(), new Material({ opacity:shadowCfg.opacity })), { name }) };
window.AlchemyFlasks.beginAim();
window.AlchemyFlasks.setTarget(640, 0); // A long throw, so the cue has time to animate.
window.AlchemyFlasks.confirmThrow();
window.AlchemyFlasks.update(.27);
window.AlchemyFlasks.update(.02); // Crosses the release delay and starts the flight 0.01s in.
const landingShadow = scene.children.find(mesh => mesh.name === 'flask_landing_shadow');
const telegraphOpacity = Math.max(shadowCfg.opacity, 0.75); // The telegraph is never fainter than the readability floor, even if the character shadow is.
assert.ok(landingShadow, 'a released flask must place a ground cue at its landing point');
assert.ok(landingShadow.material.opacity > 0 && landingShadow.material.opacity < telegraphOpacity, 'cue fades in rather than popping');
assert.ok(Math.abs(landingShadow.scale.x - A.RECIPE_DEFS.venomFlask.splashRadius) < 0.15, 'cue starts at the splash radius');
assert.ok(landingShadow.position.x > 3 && landingShadow.position.x < 7 && Math.abs(landingShadow.position.z) < 0.00001, 'cue is fixed on the landing point');
window.AlchemyFlasks.update(.1);
assert.ok(Math.abs(landingShadow.material.opacity - telegraphOpacity) < 0.00001 && telegraphOpacity > shadowCfg.opacity, 'cue reaches its raised telegraph opacity quickly');
const shrinkingScale = landingShadow.scale.x;
window.AlchemyFlasks.update(.05);
assert.ok(landingShadow.scale.x < shrinkingScale, 'cue contracts during flight');
window.AlchemyFlasks.update(1);
assert.ok(!scene.children.includes(landingShadow), 'cue is removed at impact');
assert.ok(shadowScaleAtImpact > shadowCfg.radiusX * 0.5, 'impact sound dispatch precedes the final shadow contraction');
assert.ok(Math.abs(landingShadow.scale.x - shadowCfg.radiusX * 0.5) < 0.00001 && Math.abs(landingShadow.scale.z - shadowCfg.radiusZ * 0.5) < 0.00001, 'cue ends at half the player shadow footprint');
delete window.CharacterGroundShadow;
const npcSource = { id:'flasker-test', x:-128, y:0, areaId:'farm' }; // Enemy source proves throwFromEntity does not depend on player inventory.
const inventoryBeforeNpcThrow = inventory[flaskKey] || 0;
const npcPoisonBefore = R.getAffliction(victim, 'poisonedHealth');
assert.ok(window.AlchemyFlasks.throwFromEntity(npcSource, 'venomFlask', 1, 128, 0), 'NPCs can launch authored throwable recipes through the shared flask projectile owner');
window.AlchemyFlasks.update(1.2);
assert.strictEqual(inventory[flaskKey] || 0, inventoryBeforeNpcThrow, 'NPC flask throws are infinite-use and never consume the player inventory stack');
assert.ok(R.getAffliction(victim, 'poisonedHealth') > npcPoisonBefore, 'NPC flask projectiles resolve the same splash affliction gameplay');
assert.strictEqual(window.AlchemyFlasks.diagnostics().lastNpcThrow.recipeId, 'venomFlask', 'NPC throw diagnostics expose the launched loadout type');

// Blast projectiles must route once to the shared world destruction authority.
let blastCall=null,blastCalls=0; // Capture the actual impact without simulating the terrain renderer here.
window.Shattercasks={blastFromFlask:(area,x,z,options)=>{blastCalls++;blastCall={area,x,z,...options};return 2;}};
assert.ok(window.AlchemyFlasks.throwFromEntity(npcSource,'blastingFlask',1,128,0));
window.AlchemyFlasks.update(1.2);
assert.strictEqual(blastCalls,1);
assert.strictEqual(blastCall.responsibleActor,npcSource);
assert.strictEqual(blastCall.terrainRadius,2);
assert.strictEqual(blastCall.radius,2);
assert.ok(blastCall.extraTargets.includes(victim),'blast forwards the normal flask entity query');
assert.ok(Math.abs(blastCall.damage-10.5*A.potencyMultiplier(1))<1e-9);
assert.strictEqual(window.AlchemyFlasks.diagnostics().lastImpact.affected,2);
delete window.Shattercasks;

// Breeding resolves normal genetics first, then applies one clamped pending
// class shift and consumes both parent modifiers.
const storedMeta = { characters: [] };
global.localStorage = { getItem: () => JSON.stringify(storedMeta), setItem: () => {} };
window.CreatureGenetics = {
  crossOffspring: (a, b) => ({ sizeClass:'medium', coat:a.coat, inherited:true }),
  defaultLivestockName: () => 'Baby',
};
require(path.join(root, 'docs/js/creature-texture-cache.js'));
require(path.join(root, 'docs/js/farm-animals.js'));
let worldLivestock = [
  { id:'a', kind:'uumkaoii', name:'A', genotype:{sizeClass:'small',coat:'blue'}, pendingOffspringSizeShift:1 },
  { id:'b', kind:'uumkaoii', name:'B', genotype:{sizeClass:'large',coat:'red'}, pendingOffspringSizeShift:1 },
];
let pairs = [{ parentA:{source:'world',id:'a'}, parentB:{source:'world',id:'b'}, startedDay:0, progress:.99 }];
window.FarmAnimals.init({
  calendar:{day:1}, loadWorldLivestock:() => worldLivestock, saveWorldLivestock:list => { worldLivestock = list; },
  _loadWorldBreedingPairs:() => pairs, _saveWorldBreedingPairs:value => { pairs = value; }, LIVESTOCK_RESOURCE_DEFS:{},
  showToast:()=>{},
});
window.FarmAnimals.tickBreedingProgress(1);
assert.strictEqual(worldLivestock[2].genotype.sizeClass, 'large', 'matching parental Gigantism must apply one class step');
assert.strictEqual(worldLivestock[2].genotype.coat, 'blue', 'existing genetics must remain intact');
assert.strictEqual(worldLivestock[0].pendingOffspringSizeShift, 0, 'parent A modifier must be consumed');
assert.strictEqual(worldLivestock[1].pendingOffspringSizeShift, 0, 'parent B modifier must be consumed');
assert.strictEqual(window.FarmAnimals.shiftedSizeClass('large', 1), 'large', 'size shifts must clamp high');
assert.strictEqual(window.FarmAnimals.shiftedSizeClass('small', -1), 'small', 'size shifts must clamp low');
worldLivestock = [
  { id:'c', kind:'uumkaoii', genotype:{sizeClass:'medium',coat:'green'}, pendingOffspringSizeShift:1 },
  { id:'d', kind:'uumkaoii', genotype:{sizeClass:'medium',coat:'gold'}, pendingOffspringSizeShift:-1 },
];
pairs = [{ parentA:{source:'world',id:'c'}, parentB:{source:'world',id:'d'}, startedDay:0, progress:.99 }];
window.FarmAnimals.tickBreedingProgress(1);
assert.strictEqual(worldLivestock[2].genotype.sizeClass, 'medium', 'opposing parental modifiers must cancel');


// Fertility runs through the same progress, save, Nursery and inventory
// contracts as normal breeding rather than a separate real-time timer.
const fertilityKey = A.ensureRecipeItemDef('potionOfFertility', 0); // Authored bottled item used by live animal and Farm pair actions.
inventory[fertilityKey] = 3;
worldLivestock = [
  { id:'fert-a', kind:'uumkaoii', name:'Fert A', heartLevel:2.5, genotype:{sizeClass:'medium',coat:'silver'} },
  { id:'fert-b', kind:'uumkaoii', name:'Fert B', heartLevel:2.5, genotype:{sizeClass:'medium',coat:'gold'} },
];
pairs = [{ id:'fert-pair', parentA:{source:'world',id:'fert-a'}, parentB:{source:'world',id:'fert-b'}, startedDay:1, progress:0 }];
const followingAnimals = new Set([
  { livestockId:'fert-a', avatarRef:{group:{visible:true}} },
  { livestockId:'fert-b', avatarRef:{group:{visible:true}} },
]); // In-memory farm avatars used to prove Stable exclusions without constructing Three.js meshes.
let fertilityWorldSaves = 0; // Counts world writes made by the administered potion.
let fertilityPermission = true; // Simulates an authorized farmhand or guest for the direct administration guard.
window.FarmAnimals.init({
  calendar:{day:1}, inventory, animalObjects: followingAnimals,
  loadWorldLivestock:() => worldLivestock, saveWorldLivestock:list => { worldLivestock = list; fertilityWorldSaves++; },
  _loadWorldBreedingPairs:() => pairs, _saveWorldBreedingPairs:value => { pairs = value; },
  LIVESTOCK_RESOURCE_DEFS:{}, clampInventoryStack:key => { if (!inventory[key]) delete inventory[key]; },
  hasFarmPermission: () => fertilityPermission,
  saveMemberWorldData:() => {}, refreshItemScroll:() => {}, showToast:() => {},
});
window.FarmAnimals.invalidateBreedingFollowCache();
assert.deepStrictEqual(window.FarmAnimals.breedingFollowDebug().followers, [{ followerId:'fert-b', leaderId:'fert-a' }], 'only the second world parent follows the first');
assert.equal(window.FarmAnimals.administerBreedingPotion('not-a-parent', fertilityKey).ok, false, 'an unpaired animal cannot consume Fertility');
assert.equal(inventory[fertilityKey], 3, 'failed administration cannot waste a bottle');
assert.equal(window.FarmAnimals.administerBreedingPotion('fert-b', fertilityKey).ok, true, 'a paired animal accepts Fertility with the existing contextual action');
assert.ok(Math.abs(pairs[0].progress - 0.35) < 1e-10, 'one dose replaces a whole 16-hour game day at 2.5 average hearts (1.05x / 3 days)');
assert.equal(window.FarmAnimals.administerFertilityPotion('fert-pair', fertilityKey).ok, true, 'the Farm-menu pair action uses the same saved progress');
assert.ok(Math.abs(pairs[0].progress - 0.7) < 1e-10, 'multiple bottles shorten the same timer cumulatively');
assert.equal(window.FarmAnimals.administerFertilityPotion('fert-pair', fertilityKey).ok, true, 'final bottle may immediately finish gestation');
assert.equal(worldLivestock.length, 3, 'completed potion acceleration creates exactly one child through the original breeding path');
assert.equal(pairs.length, 0, 'birth clears the breeding pair');
assert.equal(inventory[fertilityKey] || 0, 0, 'only successful use consumes each bottle');
assert.ok(fertilityWorldSaves > 0, 'fertility birth uses world livestock persistence');
assert.equal(window.FarmAnimals.administerFertilityPotion('fert-pair', fertilityKey).ok, false, 'an expired pair cannot be accelerated twice');

storedMeta.characters = [{ id:'stable-owner', stable:[{ id:'stable-mate', kind:'uumkaoii', heartLevel:2.5, genotype:{sizeClass:'medium',coat:'blue'} }] }];
pairs = [{ id:'mixed-pair', parentA:{source:'stable',id:'stable-mate',characterId:'stable-owner'}, parentB:{source:'world',id:'fert-a'}, startedDay:1, progress:0 }];
inventory[fertilityKey] = 1;
window.FarmAnimals.invalidateBreedingFollowCache();
assert.deepStrictEqual(window.FarmAnimals.breedingFollowDebug().followers, [], 'mixed world/Stable pairs never acquire a farm-follow relationship');
assert.equal(window.FarmAnimals.administerFertilityPotion('mixed-pair',fertilityKey).ok, true, 'Farm pair action supports a Stable breeding parent');
assert.ok(pairs[0].progress > 0, 'mixed-pair Fertility persists progress');

pairs = [{ id:'underage-pair', parentA:{source:'world',id:'fert-a'}, parentB:{source:'world',id:'fert-b'}, startedDay:1, progress:0 }];
inventory[fertilityKey] = 1;
const unwrappedParentResolver = window.FarmAnimals.resolveBreedingParent; // Restored after exercising Nursery's exported adulthood filter.
window.FarmAnimals.resolveBreedingParent = (ref, ...args) => ref?.id === 'fert-b' ? null : unwrappedParentResolver(ref, ...args);
assert.equal(window.FarmAnimals.administerFertilityPotion('underage-pair', fertilityKey).ok, false, 'Nursery-rejected young parents cannot consume a Fertility bottle');
assert.equal(inventory[fertilityKey], 1, 'invalid underage breeding preserves the bottle');
window.FarmAnimals.resolveBreedingParent = unwrappedParentResolver;
fertilityPermission = false;
assert.equal(window.FarmAnimals.administerFertilityPotion('underage-pair', fertilityKey).ok, false, 'a guest without livestock privileges cannot accelerate a farm pair');
assert.equal(inventory[fertilityKey], 1, 'permission failure preserves the bottle');
fertilityPermission = true;
// A size potion must consume exactly one bottle only when applied to an owned, valid animal.
const gigantismKey = A.ensureRecipeItemDef('breedingGigantism', 0);
const pygmationKey = A.ensureRecipeItemDef('breedingPygmation', 0);
// Use real authored alchemy definitions and the production wheel eligibility provider.
require(path.join(root, 'docs/js/item-processing.js'));
window.ItemProcessing.init({ ITEM_DEFS, PROCESSING_METHODS: [], getInventoryItems: () => [] });
for (const recipeId of ['potionOfFertility', 'breedingGigantism', 'breedingPygmation']) {
  for (let tier = 0; tier <= 4; tier++) {
    const key = A.ensureRecipeItemDef(recipeId, tier); // Every potency tier must be selectable on the ordinary item arch.
    assert.equal(window.ItemProcessing.isWheelEligible(key), true, key + ' belongs on the item arch');
  }
}
const olderLivestockDef = ITEM_DEFS[gigantismKey]; // Check legacy saved item metadata without mutating the live recipe payload.
ITEM_DEFS[gigantismKey] = { ...olderLivestockDef };
delete ITEM_DEFS[gigantismKey].useMode;
assert.equal(window.ItemProcessing.isWheelEligible(gigantismKey), true, 'registered livestock recipes remain selectable even without useMode on the item definition');
const registeredGigantism = A.POTION_ITEMS[gigantismKey]; // Simulates loading before the recipe payload table has been populated.
delete A.POTION_ITEMS[gigantismKey];
assert.equal(window.ItemProcessing.isWheelEligible(gigantismKey), true, 'saved brewed key recovers its livestock use mode before payload registration');
A.POTION_ITEMS[gigantismKey] = registeredGigantism;
ITEM_DEFS[gigantismKey] = olderLivestockDef;

inventory[gigantismKey] = 1;
inventory[pygmationKey] = 1;
fertilityPermission = false;
assert.equal(window.FarmAnimals.administerBreedingPotion('fert-a', gigantismKey).ok, false);
assert.equal(inventory[gigantismKey], 1, 'unauthorized size administration preserves the potion');
fertilityPermission = true;
assert.equal(window.FarmAnimals.administerBreedingPotion('missing-animal', gigantismKey).ok, false);
assert.equal(inventory[gigantismKey], 1, 'missing target preserves the potion');
assert.equal(window.FarmAnimals.administerBreedingPotion('fert-a', gigantismKey).ok, true);
assert.equal(worldLivestock.find(entry => entry.id === 'fert-a').pendingOffspringSizeShift, 1);
assert.equal(inventory[gigantismKey] || 0, 0);
assert.equal(window.FarmAnimals.administerBreedingPotion('fert-a', pygmationKey).ok, true);
assert.equal(worldLivestock.find(entry => entry.id === 'fert-a').pendingOffspringSizeShift, -1);
assert.equal(inventory[pygmationKey] || 0, 0);
const farmSource = read('docs/js/farm-animals.js');
const gameSource = read('docs/game.js');
// Exercise the real prompt provider, game-side held accessor and router together.
function sliceFunction(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, 'missing runtime function ' + start);
  return source.slice(from, to);
}
const heldAccessor = gameSource.match(/getHeldItemKey: (\(\) => heldMode !== 'item'[^\n]+?), \/\/ Livestock administration/); // Capture the injected production accessor, not a duplicate implementation.
assert.ok(heldAccessor, 'livestock held-item accessor is wired');
const inputContext = vm.createContext({
  heldMode:'item', manualHeldItem:null, wheelKey:gigantismKey,
  getActiveInventoryItem:() => ({key:inputContext.wheelKey}),
  window:{AlchemySystem:A, SCRATCHBONES_CONFIG:{game:{livestock:{additionalResources:{}}}}},
  activeTool:'weapon', toolActions:{weapon:[]}, recs:worldLivestock,
  animal:{id:'test-animal',livestockId:'fert-a'}, activeParent:true, allowed:true,
});
inputContext.deps = {
  loadWorldLivestock:()=>inputContext.recs, LIVESTOCK_RESOURCE_DEFS:{}, ITEM_DEFS, inventory,
  hasFarmPermission:()=>inputContext.allowed,
  getHeldItemKey:vm.runInContext(heldAccessor[1],inputContext),
};
vm.runInContext(read('docs/js/world-action-input-claims.js'), inputContext);
vm.runInContext(sliceFunction(gameSource,'      function isWorldActionButton(button)', '      function worldInputForButton('),inputContext);
vm.runInContext(sliceFunction(farmSource,'  function additionalResourceDefs(', '  function _farmAnimalOnAction(')
  + '\nfunction isActiveWorldBreedingParent(){return activeParent;}',inputContext);
const getButtons = () => vm.runInContext("_farmAnimalGetButtons(animal,'Animal','🐾')",inputContext); // Real provider with lightweight saved-animal state.
const alchemyAction = 'obj_alchemy_test-animal';
const potionRows = () => getButtons().filter(button=>button.action===alchemyAction);
inventory[gigantismKey]=2;
inventory[pygmationKey]=1;
assert.equal(potionRows().length,1,'wheel-held size potion exposes administration');
const router = inputContext.window.GameplayInputRouter;
const isWorldAction = vm.runInContext('isWorldActionButton',inputContext);
const assigned = router.projectWorldOverflow(router.assignWorldInputs(getButtons(),isWorldAction),isWorldAction);
assert.equal(assigned[0].action,alchemyAction,'administration is the primary contextual action');
assert.equal(assigned[0].worldInput,'interactA','actual router assigns the physical world input');
assert.equal(assigned[1].action,'overflow_world');
assert.ok(assigned[1].overflowChoices.some(button=>button.action==='obj_talk_test-animal'));
assert.ok(assigned[1].overflowChoices.some(button=>button.action==='obj_pet_test-animal'));
inputContext.manualHeldItem={kind:'bagItem',key:pygmationKey};
assert.match(potionRows()[0].label,/Pygmation/,'Pack Hold takes priority over remembered wheel potion');
inputContext.manualHeldItem={kind:'clothing',uid:'shirt'};
assert.equal(potionRows().length,0,'held clothing cannot administer the remembered potion');
inputContext.manualHeldItem=null;
inputContext.heldMode='tool';
assert.equal(potionRows().length,0,'stowed potion cannot be administered');
inputContext.heldMode='item';
inputContext.allowed=false;
assert.equal(potionRows().length,0,'unauthorized player gets no administration prompt');
inputContext.allowed=true;
inputContext.recs=[];
assert.equal(potionRows().length,0,'missing livestock record gets no administration prompt');
inputContext.recs=worldLivestock;
inputContext.wheelKey=fertilityKey;
inputContext.activeParent=false;
assert.equal(potionRows().length,0,'unpaired animal gets no Fertility prompt');
inputContext.activeParent=true;
assert.equal(potionRows().length,1,'active parent gets the Fertility prompt');
inputContext.wheelKey=gigantismKey;
delete inventory[gigantismKey];
delete inventory[pygmationKey];
assert.equal(potionRows().length,0,'depleted potion never advertises administration');
assert.match(read('docs/js/wild-treasure.js'), /recipe\?\.useMode === 'livestock'/, 'reinforced-or-better buried chests must include all authored livestock potions in their existing pool');

const game = read('docs/game.js');
const style = read('docs/style.css');
const proceduralTasks = read('docs/js/procedural-tasks.js');
const treasure = read('docs/js/wild-treasure.js');
const actionArcUi = read('docs/js/action-arc-ui.js');
assert.doesNotMatch(game + read('docs/js/alchemy-system.js'), /weaponCoating|coatingState|alchemyCoat/i, 'no weapon-coating state may remain');
assert.match(proceduralTasks, /SkillSystem\?\.level\?\.\('alchemy'\)/, 'procedural tasks must use real Alchemy skill');
assert.match(treasure, /Object\.values\(window\.AlchemySystem\.RECIPE_DEFS\)/, 'treasure must choose only authored recipes');
assert.match(actionArcUi, /window\.SharedSelectionArch = window\._desktopSelectionArc/, 'special ammo and potion selectors must use the shared arch');
assert.doesNotMatch(game + read('docs/index.html') + style, /toolWheelOverlay|toolWheelEl|tw-spoke|special-ammo-inner/i, 'obsolete parallel tool/ammo radial implementations must be removed');
assert.match(game, /\['shoot', 'ammo_select', 'potion_select'\]/, 'ranged weapons must expose Tool Action 3 Potions');
assert.match(game, /\['cut', 'slash', 'potion_select'\]/, 'melee weapons must expose Tool Action 3 Potions');
assert.match(actionArcUi, /id:'medicine'[\s\S]*id:'utility'/, 'potion root must expose Medicine left and Utility right');
assert.match(actionArcUi, /id:'healing'[\s\S]*id:'medicine'[\s\S]*id:'cures'/, 'Medicine must unfold into Healing and Cures');
assert.match(actionArcUi, /id:'buffs'[\s\S]*id:'utility'/, 'Utility retains Buffs');
assert.doesNotMatch(actionArcUi, /id:'flasks'/, 'Flasks are no longer a quick-potion branch');
assert.match(actionArcUi, /recallLastTool\(\)/, 'all Tool Select adapters must share last-tool recall');
assert.match(actionArcUi, /entryMenuOpen\(\)[\s\S]*toolMenuOpen\(\)/, 'shared arches must expose common keyboard/controller navigation state');
assert.match(actionArcUi, /_arcBd\.addEventListener\('pointermove'[\s\S]*_arcMove/, 'shared entry arches must support mouse/touch drag navigation');
assert.match(actionArcUi, /onSelect:\(\) => _selectHeldInventoryKey\(entry\.itemKey\)/, 'potion/flask selection must only put the item in hand');
assert.match(game, /potionAction3Press[\s\S]*openPotions\(\)[\s\S]*releaseSelection\(\)/, 'potion selection must open on hold and commit from the original input release');
assert.match(game, /potionAction3Press\.down[\s\S]*scrollEntries\(-dir\)/, 'desktop potion selection must navigate with the scroll wheel while held');
assert.match(game, /beginHeldSelection\?\.\(_selectorKind\)[\s\S]*heldSelectionKind\?\.\(\)/, 'pointer-held potion and ammo buttons must share their ownership state with the wheel adapter');
assert.match(game, /heldEntrySelectorKind === 'potions'[\s\S]*scrollEntries\(-dir\)/, 'a wheel over a pointer-held potion action must navigate instead of zooming');
assert.match(actionArcUi, /id:`cancel-\$\{category\}`[\s\S]*label:'Cancel'[\s\S]*active:true[\s\S]*onSelect:\(\) => _clearArc\(\)/, 'the focused category must be replaced by a selected Cancel entry that closes on release');
assert.match(actionArcUi, /category === 'healing' \|\| category === 'buffs'[\s\S]*unshift\(cancelEntry\)[\s\S]*push\(cancelEntry\)/, 'Cancel must occupy the same left/right edge angle as the category it replaces');
assert.match(actionArcUi, /_arcMove\(px, py\); \/\/ Re-evaluate the same continuous drag/, 'one continuous drag must traverse a newly populated potion hierarchy without a second press');
assert.match(actionArcUi, /_openPotionItems\(category\.id\);[\s\S]*_arcMove\(px, py\); \/\/ The replacement Cancel button/, 'continuous drag must focus the replacement Cancel without another pointer event');
assert.match(actionArcUi, /entries:potion-items-[\s\S]*Math\.max\(0, Math\.min\(_arcSlots\.length - 1, nextIndex\)\)/, 'final potion lists must clamp so repeated wheel events cannot wrap past Cancel');
assert.match(game, /potionAction3Press\.held = true; \/\/ Potion Select is exclusively[\s\S]*openPotions\(\)/, 'held potion input must display Medicine and Utility immediately rather than waiting for wheel movement');
assert.match(game, /_selectorArcOpen = true; \/\/ Show choices immediately[\s\S]*openPotions\(\)/, 'pointer-held potion input must also display its root options immediately');
assert.match(game, /_selectorDownX = ev\.clientX; _selectorDownY = ev\.clientY; _selectorMoved = false;/, 'mobile potion/ammo selector gestures must remember the true touch-down point');
assert.match(game, /selectorTravel = Math\.hypot\(ev\.clientX - _selectorDownX, ev\.clientY - _selectorDownY\)[\s\S]*selectorTravel > DRAG_THRESH[\s\S]*_selectorArcOpen && _selectorMoved[\s\S]*movePointer/, 'mobile selector pointer jitter must not move the arch until the touch exceeds the deliberate drag threshold');
assert.match(style, /\.arc-slot\.potion-cancel[\s\S]*\.arc-slot\.potion-cancel\.arc-active/, 'Cancel must have readable idle and selected presentation');
assert.match(actionArcUi, /_openPotionRoot\(\)[\s\S]*_outerR\(\)[\s\S]*function _openPotionBranch[\s\S]*_outerR\(\)[\s\S]*function _openPotionItems[\s\S]*_outerR\(\)/, 'all potion hierarchy levels must use the ordinary tool/item arch radius');
assert.doesNotMatch(actionArcUi, /_openPotion(?:Root|Branch|Items)[\s\S]{0,1400}_innerR\(/, 'potion selectors must not use the smaller inner-ring radius');
assert.match(read('docs/js/alchemy-system.js'), /alchemy:\{level:alchemyLevel\(\),xp:/, 'Alchemy diagnostics must expose both level and XP');
assert.match(game, /setTarget\(_mouseWorld\.x \* TILE/, 'mouse must control the flask ground cursor');
assert.match(game, /rightStickOwner = 'flask aim'/, 'controller flask aim must share camera-stick ownership');
assert.match(game, /setMobileArchCombatAim\(ev.pointerId, dx, dy, _sockR, el.dataset.action\); \/\/ Same camera-stick aiming as thrown weapons/, 'mobile flask drag uses thrown-weapon camera aiming');
assert.match(game, /flask-cancel-hover[\s\S]*cancelAim/, 'mobile drag-over Action 2 must cancel continuously');
assert.match(style, /cure-family-grid[\s\S]*grid-template-columns:1fr 1fr/, 'Cures must display four compact family indicators');

console.log('trait alchemy refactor tests passed');

// Load the actual rest integration against the actual alchemy owner.
let wellRested = false; // Toggles the effect without recreating or mutating saved potions.
window.TemplePrayerRestBlessings = { isWellRested:()=>wellRested };
window.setInterval = () => 1; // No installation polling is needed in this synchronous fixture.
require(path.join(root,'docs/js/devotion-rest-buffs.js'));
A.restoreActiveEffects([{recipeId:'potionOfStrength',remainingS:90,magnitude:.5,potencyTier:2}]);
assert.equal(A.getWorkSpeedMultiplier(),1.75,'Strength work bonus survives rest-module installation');
assert.equal(A.getFootingDamageMultiplier(),1.75,'Strength Footing bonus survives rest-module installation');
wellRested = true;
assert.equal(A.getWorkSpeedMultiplier(),2,'rested tier scaling applies to Strength secondary work bonus');
assert.equal(A.getFootingDamageMultiplier(),2,'rested tier scaling applies to Strength secondary Footing bonus');
assert(Math.abs(A.getOutgoingDamageMultiplier()-(1+2/3))<1e-12);
assert.equal(A.activeEffects[0].magnitude,.5,'stored potion potency stays unchanged');
wellRested = false;
assert.equal(A.getWorkSpeedMultiplier(),1.75,'rest expiry restores original magnitude');
A.restoreActiveEffects([{recipeId:'thickbloodPotion',remainingS:90,magnitude:2,potencyTier:2}]);
assert.equal(A.getIncomingDamageAfflictionMultiplier(),.15,'existing Thickblood cap remains authoritative');

// Ranged quick-throw draws a real bottle temporarily and restores the weapon at release.
const F=window.AlchemyFlasks;
const stronger= A.ensureRecipeItemDef('venomFlask',2);
inventory[flaskKey]=2; inventory[stronger]=1;
assert.equal(F.rangedFlaskEntries().length,4);
assert.equal(F.assignRangedFlask(4,'venomFlask'),false);
assert.equal(F.assignRangedFlask(0,'potionOfStrength'),false);
assert.equal(F.assignRangedFlask(0,'venomFlask'),true);
assert.equal(F.assignRangedFlask(2,'venomFlask'),true);
assert.equal(F.rangedLoadout().slots[0],null,'moving recipe clears old slot');
assert.equal(F.selectRangedFlask(2),true);
assert.equal(F.rangedLoadout().selected,2);
assert.ok(rangedFlaskSaves>=3);
const oldHeldKey=heldKey;
rangedFlaskAllowed=false;
assert.equal(F.throwSelectedRangedFlask(),false);
assert.equal(inventory[stronger],1);
rangedFlaskAllowed=true;
const drawsBefore=flaskDraws,strikesBefore=flaskStrikes;
assert.equal(F.throwSelectedRangedFlask(),true);
assert.equal(F.throwSelectedRangedFlask(),false,'a second tap cannot queue another bottle');
assert.equal(flaskDraws,drawsBefore+1);assert.equal(flaskStrikes,strikesBefore+1);
assert.equal(inventory[stronger],1,'windup does not debit inventory');
assert.equal(heldKey,stronger,'the strongest actual bottle is drawn');
assert.equal(F.rangedFlaskDebug().lastThrow.phase,'windup');
F.update(.27);
assert.equal(inventory[stronger],1,'pre-strike still does not debit');
F.update(.02);
assert.equal(inventory[stronger]||0,0,'strongest stack consumed first');
assert.equal(inventory[flaskKey],2);
assert.equal(F.rangedFlaskDebug().lastThrow.itemKey,stronger);
assert.equal(heldKey,oldHeldKey,'release restores the previous held item');
assert.equal(F.rangedFlaskDebug().lastThrow.phase,'released');
assert.equal(F.rangedFlaskDebug().lastThrow.restored,true);
F.update(1.2);
assert.equal(F.throwSelectedRangedFlask(),true);
assert.equal(inventory[flaskKey],2);
rangedFlaskAllowed=false;F.update(.3);
assert.equal(inventory[flaskKey],2,'interruption before strike never consumes a flask');
assert.equal(heldKey,oldHeldKey,'cancellation restores the original slot');
assert.equal(F.rangedFlaskDebug().lastThrow.phase,'cancelled');
rangedFlaskAllowed=true;
assert.equal(F.throwSelectedRangedFlask(),true);
F.update(1.2);
assert.equal(inventory[flaskKey],1,'next throw uses weaker owned potency');
assert.equal(F.throwSelectedRangedFlask(),true);
F.update(1.2);
assert.equal(F.throwSelectedRangedFlask(),false,'depleted loadout slot cannot throw');
assert.equal(F.rangedLoadout().slots[2],'venomFlask','depletion does not erase loadout');

 // Shared charge pool: independent of recipe, potency and ordinary/ranged input.
 F.update(48);
 assert.equal(F.chargeStatus().charges,6);
 const chargeProps = {}; // Observe synchronized UI variables without a browser.
 document.documentElement = {style:{setProperty:(key,value)=>{chargeProps[key]=value;}}};
 const otherFlask = A.ensureRecipeItemDef('blastingFlask',0); // Exercise actual new recipe alongside venom on the common charge owner.
 let playerBlastCalls=0; // Verify each committed ranged blast resolves once with the player as its source.
 window.Shattercasks={blastFromFlask:(_area,_x,_z,options)=>{assert.strictEqual(options.responsibleActor,player);assert.strictEqual(options.terrainRadius,2);playerBlastCalls++;return 1;}};
 inventory[flaskKey]=12; inventory[otherFlask]=12;
 assert.equal(F.assignRangedFlask(1,'blastingFlask'),true);
 assert.equal(F.selectRangedFlask(1),true);
 heldKey=flaskKey;
 assert.equal(F.beginAim(),true);
 assert.equal(F.cancelAim(),true);
 assert.equal(F.chargeStatus().charges,6,'cancel does not spend the shared pool');
 for(let i=0;i<6;i++){
   const ranged=i%2===1;
   if(ranged) assert.equal(F.throwSelectedRangedFlask(),true);
   else { assert.equal(F.beginAim(),true); assert.equal(F.confirmThrow(),true); }
   F.update(.3);
   assert.equal(F.chargeStatus().charges,5-i,'all recipes draw from one charge pool');
 }
 assert.equal(inventory[flaskKey],9);
 assert.equal(inventory[otherFlask],9);
 assert.equal(chargeProps['--flask-charge-fraction'],'"0/6"');
 assert.equal(F.beginAim(),false);
 const originalCategoryState=A.potionCategoryState; // Detect unwanted inventory scans on exhausted ranged input.
 let emptyScans=0;
 A.potionCategoryState=(...args)=>{emptyScans++;return originalCategoryState(...args);};
 try{assert.equal(F.throwSelectedRangedFlask(),false);assert.equal(emptyScans,0,'empty charge pool rejects before inventory scanning');}finally{A.potionCategoryState=originalCategoryState;}
 assert.equal(F.heldActions()[0].allowed,false);
 const timeLeft=F.chargeStatus().rechargeSeconds;
 F.update(timeLeft/2);
 assert.equal(F.chargeStatus().charges,0);
 assert.ok(Number.parseInt(chargeProps['--flask-charge-level'])>0);
 F.update(timeLeft/2);
 assert.equal(F.chargeStatus().charges,1);
 assert.equal(F.heldActions()[0].allowed,true);
 assert.equal(chargeProps['--flask-charge-fraction'],'"1/6"');
 F.update(16);
 assert.equal(F.chargeStatus().charges,3,'elapsed simulation time restores successive charges');
 F.update(24);
 assert.equal(playerBlastCalls,3,'three ranged blasting flasks resolve exactly once each');
 assert.equal(F.chargeStatus().charges,6);
 assert.equal(chargeProps['--flask-charge-visible'],'0');
 assert.equal(F.rangedFlaskEntries()[1].flaskCharge,true);
 assert.equal(F.isThrowingFlask(otherFlask),true);
 assert.equal(F.isThrowingFlask(A.ensureRecipeItemDef('potionOfStrength',0)),false);
 assert.equal(F.beginAim(),true);
 assert.equal(F.confirmThrow(),true);
 F.update(.3);
 assert.equal(F.chargeStatus().charges,5);
 rangedFlaskGear={};
 assert.equal(F.chargeStatus().charges,6,'a different character gets an independent initial pool');
 F.update(0);
 assert.equal(chargeProps['--flask-charge-fraction'],'"6/6"');
 // A character switch during windup must not spend the new record's charges
 // or restore the old character's equipment.
 const beforeSwitch=inventory[otherFlask];
 assert.equal(F.assignRangedFlask(0,'blastingFlask'),true);
 assert.equal(F.selectRangedFlask(0),true);
 assert.equal(F.throwSelectedRangedFlask(),true);
 rangedFlaskGear={};
 heldKey=otherFlask; // Same selected key on the new character must not disguise the switch.
 F.update(.3);
 assert.equal(F.chargeStatus().charges,6);
 assert.equal(inventory[otherFlask],beforeSwitch);
 assert.equal(F.aiming,false);
 assert.equal(F.isQuickFlaskActive(),false);
 assert.equal(heldKey,otherFlask,'old equipment restoration cannot overwrite the new record');
 assert.equal(F.rangedFlaskDebug().lastThrow.reason,'character-changed');
 delete window.Shattercasks;
 console.log('shared throwing flask charge, recharge and character-transition tests passed');

// Drive the actual automatic pose adapter, including fractional strike and recovery.
// Legacy fixture above also exercises independent aim and compatibility fallback.
const samples=[];let sampledOrigin=null,poseCanContinue=true;
flaskDeps.confirmThrowAnimation=()=>({durationS:1.04,strikeFrac:.57});
flaskDeps.sampleThrowAnimation=(progress,atStrike,released)=>{samples.push({progress,atStrike,released});if(atStrike)sampledOrigin={x:1,y:2,z:3};};
flaskDeps.getHeldWorldPosition=()=>sampledOrigin||{x:0,y:1,z:0};
flaskDeps.canContinueFlaskThrow=()=>poseCanContinue;
heldKey=flaskKey;inventory[flaskKey]=2;
F.update(48);const countBeforeTap=inventory[flaskKey];
assert(F.primaryAction(),'one ordinary tap commits a complete throw');
assert.equal(F.diagnostics().tapProgress,0);
assert.equal(F.primaryAction(),false,'cannot queue another tap during windup');
F.update(.4);
assert.equal(inventory[flaskKey],countBeforeTap,'neutral-to-windup spends nothing');
assert.equal(samples.at(-1).released,false);
F.update(.2);
assert.equal(inventory[flaskKey],countBeforeTap-1,'authored strike alone consumes the bottle');
assert.equal(F.chargeStatus().charges,5);
assert.equal(samples.filter(s=>s.atStrike).length,1);
assert.equal(samples.find(s=>s.atStrike).progress,.57);
assert.equal(F.diagnostics().phase,'recovering');
assert.equal(samples.at(-1).released,true,'hand returns empty');
assert.equal(F.primaryAction(),false,'recovery blocks another tap');
F.update(.44);
assert.equal(samples.at(-1).progress,1);
assert.equal(F.aiming,false);
assert.equal(F.diagnostics().tapProgress,null);
const recoveryFlask = A.ensureRecipeItemDef('woundingFlask',0); // Owned bottle used by the automatic recovery and selection-epoch tests.
 inventory[recoveryFlask]=1;heldKey=flaskKey;sampledOrigin=null;
 assert(F.assignRangedFlask(0,'woundingFlask'));assert(F.selectRangedFlask(0));
assert(F.throwSelectedRangedFlask());
F.update(.6);
assert.equal(inventory[recoveryFlask]||0,0,'last bottle still completes recovery');
assert.equal(heldKey,recoveryFlask,'ranged handoff is retained until neutral');
assert.equal(F.diagnostics().phase,'recovering');
F.update(.44);
assert.equal(heldKey,flaskKey,'neutral recovery restores previous equipment');
assert.equal(F.rangedFlaskDebug().lastThrow.restored,true);
assert(F.primaryAction());F.update(.1);poseCanContinue=false;F.update(.5);poseCanContinue=true;
assert.equal(inventory[flaskKey],1,'interrupted windup never spends the bottle');
assert.equal(F.aiming,false);
console.log('automated flask strike sampling, empty-hand recovery, cancellation and equipment handoff tests passed');

// Recovery belongs to the explicit selection epoch, not the remaining bottle or current inventory index.
let equipmentEpoch=0;
flaskDeps.getEquipmentSelectionToken=()=>equipmentEpoch;
const scopedChargeProps={};
flaskDeps.getFlaskChargeStyles=()=>[{setProperty:(key,value)=>{scopedChargeProps[key]=value;}}];
F.update(48);
inventory[recoveryFlask]=1;heldKey=flaskKey;
assert(F.throwSelectedRangedFlask());
F.update(.6,0);
assert.equal(inventory[recoveryFlask],1,'hit-stop cannot advance the player attack pose');
F.update(.6,.6);
assert.equal(inventory[recoveryFlask]||0,0,'strike consumes the bottle when the attack clock advances');
assert.equal(F.diagnostics().phase,'recovering');
assert.equal(scopedChargeProps['--flask-charge-fraction'],'"5/6"');
const newSelection='explicit-manual-item';
heldKey=newSelection;equipmentEpoch++;
F.update(.44,.44);
assert.equal(heldKey,newSelection,'recovery cannot overwrite a new manual selection');
assert.equal(F.rangedFlaskDebug().lastThrow.restored,false);
assert.equal(F.isQuickFlaskActive(),false);
const openedStyle={};
F.applyChargeStyle({setProperty:(key,value)=>{openedStyle[key]=value;}});
assert.equal(openedStyle['--flask-charge-fraction'],'"5/6"','a newly opened arc inherits the current pool');
console.log('Flask attack clock, scoped recharge styles and explicit selection ownership tests passed');

 // Flask Holster: reserve each stocked bottle and charge, but release and impact in sequence.
 rangedFlaskGear={};F.update(48);
 inventory[flaskKey]=2;inventory[otherFlask]=2;inventory[stronger]=1;
 player.x=64;player.y=128;
 let dodgeCalls=0; // Detect rejected actions before native dodge side effects.
 const dodge=()=>{dodgeCalls++;player.x+=64;return true;};
 const releaseCount=()=>flaskSfxCues.filter(cue=>cue==='flask_throw_release').length;
 assert.equal(F.throwRandomLoadoutFlaskAtFeet(dodge),false,'empty loadout cannot dodge or throw');
 assert.equal(dodgeCalls,0);
 assert.equal(F.assignRangedFlask(0,'venomFlask'),true);
 assert.equal(F.throwRandomLoadoutFlaskAtFeet(()=>false),false,'unavailable dodge spends nothing');
 assert.equal(inventory[stronger],1);assert.equal(F.chargeStatus().charges,6);
 const selectedBefore=F.rangedLoadout().selected;
 const initialReleases=releaseCount();
 assert.equal(F.throwRandomLoadoutFlaskAtFeet(dodge),true);
 assert.equal(dodgeCalls,1);
 assert.equal(inventory[stronger]||0,0,'uses strongest stocked potency first');
 assert.equal(inventory[flaskKey],1,'second roll may select the same recipe at a lower potency');
 assert.equal(inventory[otherFlask],2,'unloaded flask is untouched');
 assert.equal(F.chargeStatus().charges,4);
 assert.equal(F.rangedLoadout().selected,selectedBefore);
 assert.equal(F.diagnostics().lastHolsterThrow.targetX,64);
 assert.equal(F.diagnostics().lastHolsterThrow.targetY,128);
 assert.deepEqual(F.diagnostics().lastHolsterThrow.drops.map(d=>[d.itemKey,d.delayS]),[[stronger,0],[flaskKey,.045]]);
 assert.equal(player.x,128,'one native dodge, with both targets at the original feet');
 assert.equal(releaseCount(),initialReleases+1);
 F.update(.02);
 assert.equal(releaseCount(),initialReleases+1,'second release waits for lag');
 F.update(.41);
 assert.equal(releaseCount(),initialReleases+2);
 assert.equal(F.diagnostics().projectileCount,1,'first lands before delayed second');
 assert.equal(F.diagnostics().lastImpact.x,64);
 assert.equal(F.diagnostics().lastImpact.y,128);
 F.update(.04);
 assert.equal(F.diagnostics().projectileCount,0);
 assert.equal(F.diagnostics().lastImpact.x,64);
 assert.equal(F.diagnostics().lastImpact.y,128);
 console.log('Flask Holster double debit, potency fallback, single dodge and staggered releases/impacts passed');

 // Independent rolls, insufficient stock/charge and owner cleanup.
 assert(F.assignRangedFlask(1,'blastingFlask'));
 const originalRandom=Math.random;
 try{
   let rolls=0; // Each launch independently samples the equipped recipes.
   Math.random=()=>rolls++===0?0:.999999;
   assert(F.throwRandomLoadoutFlaskAtFeet(dodge));
   assert.deepEqual(F.diagnostics().lastHolsterThrow.drops.map(d=>d.recipeId),['venomFlask','blastingFlask']);
   assert.equal(F.chargeStatus().charges,2);
   inventory[otherFlask]=0;inventory[flaskKey]=1;
   assert(F.throwRandomLoadoutFlaskAtFeet(dodge));
   assert.equal(F.diagnostics().lastHolsterThrow.drops.length,1,'only one stocked bottle remains');
   assert.equal(F.chargeStatus().charges,1);
   inventory[flaskKey]=2;
   assert(F.throwRandomLoadoutFlaskAtFeet(dodge));
   assert.equal(F.diagnostics().lastHolsterThrow.drops.length,1,'only one charge remains');
   assert.equal(inventory[flaskKey],1);
   assert.equal(F.chargeStatus().charges,0);
   const beforeRejected=dodgeCalls;
   assert.equal(F.throwRandomLoadoutFlaskAtFeet(dodge),false);
   assert.equal(dodgeCalls,beforeRejected,'zero charges cannot dodge');
 }finally{Math.random=originalRandom;}
 assert.equal(F.diagnostics().projectileCount,4);
 let descentSamples=0; // Real projectile update supplies the same downward path to collision and rendering.
 const previousCover=window.ThrowCoverTrajectory;
 window.ThrowCoverTrajectory={sweepFlight(origin,target,from,to,options){
   const mid=options.flightPosition(origin,target,.5,0);
   assert(mid.y<origin.y&&mid.y>target.y,'holster flight travels strictly down');
   assert.equal(mid.x,target.x);assert.equal(mid.z,target.z);descentSamples++;return null;
 }};
 try{F.update(.01);assert.equal(descentSamples,3,'delayed bottle does not sweep before release');}finally{window.ThrowCoverTrajectory=previousCover;}
 const releasesBeforeSwitch=releaseCount();
 rangedFlaskGear={};
 assert.equal(F.chargeStatus().charges,6);
 assert.equal(F.diagnostics().projectileCount,0,'old same-area projectiles including delayed drops retire on owner change');
 assert.equal(F.diagnostics().trailCount,0);
 assert.equal(F.diagnostics().lastHolsterThrow,null);
 F.update(.1);
 assert.equal(releaseCount(),releasesBeforeSwitch,'old delayed drop cannot emit a release on the new character');
 console.log('Holster independent selection, stock/charge limits, downward flight and character lifetime passed');

 // Audit exact-boundary releases, frame hitches, batched saves and area retirement.
 let holsterSaves=0; // Count real runtime save requests, not mocked charge state.
 let holsterRefreshes=0;
 flaskDeps.saveMemberWorldData=()=>{holsterSaves++;};
 flaskDeps.refreshItemScroll=()=>{holsterRefreshes++;};
 inventory[flaskKey]=6;
 assert(F.assignRangedFlask(0,'venomFlask'));
 const savedDual=window.HobunjiDualWieldWeaponVisuals;
 window.HobunjiDualWieldWeaponVisuals={constants:{MAIN_HAND_LAG_MS:60}};
 try{
   const initialCueIndex=flaskSfxCues.length;
   assert(F.throwRandomLoadoutFlaskAtFeet(dodge));
   assert.equal(F.diagnostics().pendingHolsterDrops,1);
   assert.equal(F.diagnostics().lastHolsterThrow.drops[1].delayS,.06,'uses the actual shared timing constant');
   assert.equal(holsterSaves,1,'one persistence request per tactic');
   assert.equal(holsterRefreshes,1,'one inventory refresh per tactic');
   F.update(.02);
   F.update(.04);
   assert.equal(F.diagnostics().pendingHolsterDrops,0,'exact boundary releases without floating-point drift');
   assert.deepEqual(flaskSfxCues.slice(initialCueIndex),['flask_throw_release','flask_throw_release']);
   F.update(.37);
   assert.equal(F.diagnostics().projectileCount,1);
   F.update(.06);
   assert.equal(F.diagnostics().projectileCount,0);
   const hitchCueIndex=flaskSfxCues.length;
   assert(F.throwRandomLoadoutFlaskAtFeet(dodge));
   F.update(.6);
   assert.deepEqual(flaskSfxCues.slice(hitchCueIndex),['flask_throw_release','flask_throw_release','flask_impact','flask_impact'],'hitch preserves both releases before ground impacts');
   assert.equal(F.diagnostics().projectileCount,0);
   assert.equal(holsterSaves,2);
   assert.equal(holsterRefreshes,2);
   assert(F.throwRandomLoadoutFlaskAtFeet(dodge));
   const areaCueIndex=flaskSfxCues.length;
   flaskDeps.getCurrentArea=()=> 'new-area';
   F.update(.1);
   assert.equal(F.diagnostics().pendingHolsterDrops,0);
   assert.equal(F.diagnostics().projectileCount,0);
   assert.equal(flaskSfxCues.length,areaCueIndex,'area transition retires delayed release without off-map audio');
   assert.equal(F.chargeStatus().charges,0,'committed drops remain spent on area change');
 }finally{
   flaskDeps.getCurrentArea=()=> 'farm';
   window.HobunjiDualWieldWeaponVisuals=savedDual;
 }
 console.log('Holster exact shared delay, hitch ordering, batched refresh/save and area retirement passed');
