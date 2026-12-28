#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Color {
  constructor(hex = 0) { this.hex = hex; }
  getHSL(target) {
    const r = ((this.hex >> 16) & 255) / 255;
    const g = ((this.hex >> 8) & 255) / 255;
    const b = (this.hex & 255) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    target.l = (max + min) / 2;
    if (max === min) { target.h = target.s = 0; return target; }
    const d = max - min;
    target.s = target.l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) target.h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) target.h = ((b - r) / d + 2) / 6;
    else target.h = ((r - g) / d + 4) / 6;
    return target;
  }
  setHSL(h, s, l) {
    if (s === 0) this.hex = Math.round(l * 255) * 0x010101;
    else {
      const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      const p = 2 * l - q;
      const channel = t => Math.round((t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p) * 255);
      this.hex = (channel((h + 1 / 3) % 1) << 16) | (channel(h) << 8) | channel((h + 2 / 3) % 1);
    }
    return this;
  }
  getHex() { return this.hex; }
}

class Group {
  constructor() {
    this.children = [];
    this.userData = {};
    this.position = { x: 0, z: 0 };
    this.rotation = {};
    this.scale = { x: 1, setScalar(value) { this.x = value; } };
  }
  add(child) { child.parent = this; this.children.push(child); }
  remove(child) { this.children.splice(this.children.indexOf(child), 1); child.parent = null; }
}

class BufferGeometry {
  setAttribute(name, attribute) { this[name] = attribute; }
  setIndex(indices) { this.indices = indices; }
  computeVertexNormals() {}
  dispose() { this.disposed = true; }
}

class Float32BufferAttribute {
  constructor(values, itemSize) { this.array = Float32Array.from(values); this.itemSize = itemSize; }
}

class MeshBasicMaterial {
  constructor(options) { Object.assign(this, options); }
  dispose() { this.disposed = true; }
}

class Mesh extends Group {
  constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; }
}

let testNowMs = 0; // Used to exercise time-gated affliction recovery without real-time sleeps.
const context = {
  console,
  performance: { now: () => testNowMs },
  THREE: { Color, Group, BufferGeometry, Float32BufferAttribute, MeshBasicMaterial, Mesh },
  CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
  dispatchEvent() {},
};
context.window = context;
context.globalThis = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync('docs/config/config.js', 'utf8'), context);
context.SCRATCHBONES_CONFIG = { game: { combat: { resourceSystem: { pukeChancePerSec: 0 } } } }; // Keeps Infected-Stamina handoff checks deterministic.
vm.runInContext(fs.readFileSync('docs/js/combat/resource-system.js', 'utf8'), context);
vm.runInContext(fs.readFileSync('docs/js/combat/resource-rings.js', 'utf8'), context);

const { ResourceRings, ResourceSystem, HOBUNJI_CONFIG } = context;
const fullEntity = {
  health: 100, maxHealth: 100, stamina: 100, maxStamina: 100,
  footing: 100, maxFooting: 100, exhaustion: { active: false, blackStamina: 100 },
  afflictions: Object.fromEntries(Object.keys(ResourceSystem.AFFLICTIONS).map(id => [id, 0]))
};

for (const key of ['health', 'stamina', 'footing']) {
  assert.equal(ResourceRings.isResourceHomeostatic(fullEntity, key), true, `${key} starts hidden`);
}
fullEntity.health = 99;
assert.equal(ResourceRings.isResourceHomeostatic(fullEntity, 'health'), false);
assert.equal(ResourceRings.isResourceHomeostatic(fullEntity, 'stamina'), true);
assert.equal(ResourceRings.isResourceHomeostatic(fullEntity, 'footing'), true);
fullEntity.health = 100;
fullEntity.afflictions.bleedingHealth = 5;
assert.equal(ResourceRings.isResourceHomeostatic(fullEntity, 'health'), false);
assert.equal(ResourceRings.isResourceHomeostatic(fullEntity, 'stamina'), true);
fullEntity.afflictions.bleedingHealth = 0;
fullEntity.afflictions.woundedStamina = 5;
assert.equal(ResourceRings.isResourceHomeostatic(fullEntity, 'health'), true);
assert.equal(ResourceRings.isResourceHomeostatic(fullEntity, 'stamina'), false);
fullEntity.afflictions.woundedStamina = 0;
fullEntity.exhaustion.active = true;
assert.equal(ResourceRings.isResourceHomeostatic(fullEntity, 'stamina'), false);

// Homeostatic creatures must not retain a hidden group in the scene.
const idleScene=new Group();
const idleActor={...fullEntity,exhaustion:{active:false,blackStamina:100},afflictions:{...fullEntity.afflictions}};
assert.equal(ResourceRings.updateRingHud(idleActor,idleScene),null);
assert.equal(idleScene.children.length,0);
assert(ResourceRings.updateRingHud(idleActor,idleScene,.6,{isTarget:true}),'target lock still creates a halo on an otherwise healthy actor');
assert.equal(ResourceRings.updateRingHud(idleActor,idleScene),null);
assert.equal(idleScene.children.length,0,'hidden HUD detaches when a full actor loses target lock');
assert(ResourceRings.debugSnapshot().idleHudSkips>=2);
const ringScene = new Group(); // Executes the same ring update path as a rendered enemy.
const ringActor = { ...fullEntity, health: 80, stamina: 0,
  exhaustion: { active: true, blackStamina: 60 }, afflictions: { ...fullEntity.afflictions, woundedStamina: 15 } };
const projected = new Set(); // Tracks every mesh that receives the snow/slush ground projection hook.
context.EnvironmentSurfaceMicroPlateau = { bindGroundProjection: mesh => projected.add(mesh) };
const ringHud = ResourceRings.updateRingHud(ringActor, ringScene, 0.6, { isTarget: true });
const [fighterRings, targetHalo] = ringHud.children; // Only the fighter's resource groups can pulse.
const [healthRing, staminaRing] = fighterRings.children;
assert.equal(healthRing.userData.resourceKey, 'health');
assert.equal(staminaRing.userData.resourceKey, 'stamina');
assert.equal(targetHalo.children.length, 2, 'target-lock halo stays independent');

for (const [ring, color, opacity] of [[staminaRing, 0xffffff, 0.34], [healthRing, 0xff9b2f, 0.96]]) {
  const dash = ring.children.filter(mesh => mesh.material?.color === color && mesh.material?.opacity === opacity);
  assert.equal(dash.length, 1, 'nine dashes share one draw in each resource ring');
  const mesh = dash[0];
  assert(projected.has(mesh), 'the batch receives the usual ground projection hook');
  const { position, indices } = mesh.geometry;
  const verticesPerDash = 12; // Five segments with two vertices per segment boundary.
  assert.equal(position.array.length, 9 * verticesPerDash * 3);
  assert.equal(indices.length, 9 * 5 * 6);
  for (let i = 0; i < 9; i++) {
    const start = i * verticesPerDash;
    assert(indices.slice(i * 30, (i + 1) * 30).every(index => index >= start && index < start + verticesPerDash),
      'neighboring dashes are never connected by triangles');
    assert(Math.abs(position.array[start * 3 + 1] - position.array[1] - i * 0.0008) < 1e-7,
      'the batch preserves the authored height offset of every dash');
  }
}
assert.equal(ResourceRings.debugSnapshot().dashMeshesAvoided, 16);
for(const ring of [healthRing,staminaRing]){
 const strokes=ring.children.filter(mesh=>mesh.material?.color===0x000000&&mesh.material?.opacity===.95);
 assert.equal(strokes.length,2,'one paired-rim draw plus one batched radial-seam draw');
 assert(strokes.every(mesh=>projected.has(mesh)),'batched outlines retain ground projection');
}
assert(ResourceRings.debugSnapshot().outlineMeshesAvoided>=4);

testNowMs = 60;
ResourceRings.updateRingHud(ringActor, ringScene, 0.6, { isTarget: true });
assert.notEqual(staminaRing.position.x, 0, 'affliction feedback animates on the reused arc without a geometry rebuild');
assert.equal(targetHalo.position.x, 0, 'affliction feedback cannot move the target halo');
testNowMs = 5000;
ResourceRings.updateRingHud(ringActor, ringScene, 0.6, { isTarget: true });
assert.equal(staminaRing.position.x, 0, 'the arc resets its position when the pulse ends');
assert.equal(staminaRing.scale.x, 1, 'the arc resets its scale when the pulse ends');
assert.equal(ResourceRings.debugSnapshot().dashedArcsBuilt, 2, 'unchanged ring geometry survives pulse updates');
const oldDashGeometry = staminaRing.children.find(mesh => mesh.material?.opacity === 0.34).geometry;
const initialHealth = fighterRings.children.find(child => child.userData.resourceKey === 'health'); // Must survive an unrelated Stamina-only rebuild.
const initialHalo = ringHud.children[1]; // Must survive resource regeneration without a new target overlay.
ringActor.exhaustion.blackStamina = 61;
testNowMs = 5100;
ResourceRings.updateRingHud(ringActor, ringScene, 0.6, { isTarget: true });
assert.equal(fighterRings.children.find(child => child.userData.resourceKey === 'health'), initialHealth, 'Stamina regeneration reuses Health meshes');
assert.notEqual(fighterRings.children.find(child => child.userData.resourceKey === 'stamina'), staminaRing, 'Stamina regeneration updates its own arc');
assert.equal(oldDashGeometry.disposed, true, 'superseded Stamina geometry is disposed without touching Health');
assert.equal(ringHud.children[1], initialHalo, 'unchanged target halo is reused during regeneration');
const staminaAfterRegen = fighterRings.children.find(child => child.userData.resourceKey === 'stamina'); // Checks the Stamina group survives later unrelated Health changes.
ringActor.health = 79;
ResourceRings.updateRingHud(ringActor, ringScene, 0.6, { isTarget: true });
assert.notEqual(fighterRings.children.find(child => child.userData.resourceKey === 'health'), initialHealth, 'Health change rebuilds only the Health arc');
assert.equal(fighterRings.children.find(child => child.userData.resourceKey === 'stamina'), staminaAfterRegen, 'Health change reuses Stamina meshes');
const healthBeforeRisk = fighterRings.children.find(child => child.userData.resourceKey === 'health'); // Checks cross-resource orange risk dashes stay fresh.
ringActor.afflictions.woundedStamina = 16;
ResourceRings.updateRingHud(ringActor, ringScene, 0.6, { isTarget: true });
assert.notEqual(fighterRings.children.find(child => child.userData.resourceKey === 'health'), healthBeforeRisk, 'Wounded Stamina invalidates Health-risk dashes');
const healthBeforeTarget = fighterRings.children.find(child => child.userData.resourceKey === 'health'); // Checks target-only updates never rebuild resource arcs.
const staminaBeforeTarget = fighterRings.children.find(child => child.userData.resourceKey === 'stamina'); // Used for target-only arc identity assertions.
ResourceRings.updateRingHud(ringActor, ringScene, 0.6, { isTarget: false });
assert.equal(ringHud.children.length, 1, 'clearing a target removes only its indicator');
assert.equal(ringHud.children[0], fighterRings, 'resource wrapper remains parented');
assert.equal(fighterRings.children.find(child => child.userData.resourceKey === 'health'), healthBeforeTarget, 'target removal preserves Health geometry');
assert.equal(fighterRings.children.find(child => child.userData.resourceKey === 'stamina'), staminaBeforeTarget, 'target removal preserves Stamina geometry');
ResourceRings.updateRingHud(ringActor, ringScene, 0.6, { isTarget: true });
assert.equal(ringHud.children.length, 2, 'retargeting restores an independent target halo');
assert.equal(fighterRings.children.find(child => child.userData.resourceKey === 'health'), healthBeforeTarget, 'retargeting preserves Health geometry');
assert(ResourceRings.debugSnapshot().resourceArcReuses > 0, 'incremental arc reuse is observable in the existing debug snapshot');
ResourceRings.updateRingHud(ringActor, ringScene, 0.7, { isTarget: true });
assert.notEqual(fighterRings.children.find(child => child.userData.resourceKey === 'health'), healthBeforeTarget, 'changing radius correctly invalidates the arc');
assert.equal(ringHud.children[1].userData.hobunjiTargetRadius, 0.7, 'changing radius rebuilds target indicator to match');
const staminaAfterRadius = fighterRings.children.find(child => child.userData.resourceKey === 'stamina'); // Check rounded Black-Stamina updates preserve geometry between whole points.
ringActor.exhaustion.blackStamina = 61.2;
ResourceRings.updateRingHud(ringActor, ringScene, 0.7, { isTarget: true });
assert.equal(fighterRings.children.find(child => child.userData.resourceKey === 'stamina'), staminaAfterRadius, 'sub-point Black Stamina recovery reuses its arc');
ringActor.exhaustion.blackStamina = 62;
ResourceRings.updateRingHud(ringActor, ringScene, 0.7, { isTarget: true });
assert.notEqual(fighterRings.children.find(child => child.userData.resourceKey === 'stamina'), staminaAfterRadius, 'whole-point Black Stamina recovery refreshes its arc');
const healthBeforeEquipment = fighterRings.children.find(child => child.userData.resourceKey === 'health'); // Tracks a resource arc before stat-modifier changes.
const healthMeshCountBeforeEquipment = healthBeforeEquipment.children.length; // Store before the old arc's children are disposed.
let externalHealthMultiplier = 1; // Simulates changing the existing equipment/perk stat modifiers mid-combat.
const unregisterHealthModifier = ResourceSystem.registerStatModifierProvider((actor, key) => actor === ringActor && key === 'maxHealth' ? externalHealthMultiplier : 1);
externalHealthMultiplier = 0.65;
ringActor.exhaustion.blackStamina = 63;
ResourceRings.updateRingHud(ringActor, ringScene, 0.7, { isTarget: true });
const healthWithEquipment = fighterRings.children.find(child => child.userData.resourceKey === 'health'); // Should gain a capacity cap marker from its reduced effective maximum.
assert.notEqual(healthWithEquipment, healthBeforeEquipment, 'equipment-derived Health maximum invalidates the cached Health arc when Stamina changes');
assert.equal(healthWithEquipment.children.length, healthMeshCountBeforeEquipment + 1, 'reduced maximum adds the formerly missing Health cap marker');
unregisterHealthModifier();
ringActor.exhaustion.blackStamina = 64;
ResourceRings.updateRingHud(ringActor, ringScene, 0.7, { isTarget: true });
assert.notEqual(fighterRings.children.find(child => child.userData.resourceKey === 'health'), healthWithEquipment, 'un-equipping restores the normal capacity display');
const priorRoot = ringActor._ringHud; // Checks the established scene-transfer behavior remains intact.
const alternateScene = new Group(); // New scene for a real creature changing zones.
ResourceRings.updateRingHud(ringActor, alternateScene, 0.7, { isTarget: true });
assert.equal(ringActor._ringHud, priorRoot, 'scene transfer reuses the existing HUD root');
assert.equal(ringScene.children.length, 0, 'scene transfer removes the old parent');
assert.equal(alternateScene.children[0], priorRoot, 'scene transfer attaches to the destination');
ResourceRings.updateRingHud(ringActor, ringScene, 0.7, { isTarget: true });
testNowMs += 500;
ResourceRings.updateRingHud(ringActor, ringScene, 0.7, { isTarget: true }); // Establishes the next capacity poll's baseline after the previous equipment test.
const healthBeforeStandaloneEquip = fighterRings.children.find(child => child.userData.resourceKey === 'health'); // Reference to the pre-equipment Health mesh.
const staminaBeforeStandaloneEquip = fighterRings.children.find(child => child.userData.resourceKey === 'stamina'); // Must remain unchanged across Health-only modifier updates.
let standaloneHealthMultiplier = 1; // Simulates a stat provider whose mutable equipment value changes without a resource event.
const stopStandaloneHealthModifier = ResourceSystem.registerStatModifierProvider((actor, key) => actor === ringActor && key === 'maxHealth' ? standaloneHealthMultiplier : 1);
const checksBeforeQuietFrame = ResourceRings.debugSnapshot().capacityChecks; // Used to prove a quiet frame performs no new provider lookups.
ResourceRings.updateRingHud(ringActor, ringScene, 0.7, { isTarget: true });
assert.equal(ResourceRings.debugSnapshot().capacityChecks, checksBeforeQuietFrame, 'quiet-frame resource updates do not poll the equipment providers');
standaloneHealthMultiplier = 0.7;
testNowMs += 499;
ResourceRings.updateRingHud(ringActor, ringScene, 0.7, { isTarget: true });
assert.equal(fighterRings.children.find(child => child.userData.resourceKey === 'health'), healthBeforeStandaloneEquip, 'stand-alone stat changes are throttled for 500 ms');
testNowMs += 1;
ResourceRings.updateRingHud(ringActor, ringScene, 0.7, { isTarget: true });
const healthAfterStandaloneEquip = fighterRings.children.find(child => child.userData.resourceKey === 'health'); // Confirms the reduced capacity redraws when the interval elapses.
assert.notEqual(healthAfterStandaloneEquip, healthBeforeStandaloneEquip, 'equipment-only capacity change refreshes Health arc with no Stamina/Health update');
assert.equal(fighterRings.children.find(child => child.userData.resourceKey === 'stamina'), staminaBeforeStandaloneEquip, 'unchanged Stamina geometry is reused across a Health-only equipment change');
assert.ok(ResourceRings.debugSnapshot().capacityInvalidations > 0, 'equipment changes are observable in the Pixel Probe counters');
standaloneHealthMultiplier = 1;
testNowMs += 500;
ResourceRings.updateRingHud(ringActor, ringScene, 0.7, { isTarget: true });
assert.notEqual(fighterRings.children.find(child => child.userData.resourceKey === 'health'), healthAfterStandaloneEquip, 'removing a modifier with no resource event restores the uncapped Health arc');
assert.equal(fighterRings.children.find(child => child.userData.resourceKey === 'stamina'), staminaBeforeStandaloneEquip, 'removing a Health modifier does not invalidate Stamina geometry');
stopStandaloneHealthModifier();
ResourceRings.disposeRingHud(ringActor);
assert.equal(oldDashGeometry.disposed, true, 'despawn releases the batched geometry');
assert.equal(ringScene.children.length, 0);
delete context.EnvironmentSurfaceMicroPlateau;
testNowMs = 0;
const staggerScene = new Group(); // Groups simultaneous spawns to catch time-synchronized capacity polls.
const staggerActors = Array.from({ length: 10 }, () => ({
  ...fullEntity, health: 75,
  afflictions: { ...fullEntity.afflictions },
  exhaustion: { active: false, blackStamina: 100 },
})); // Each unique actor has its own capacity-poll deadline.
for (const actor of staggerActors) ResourceRings.updateRingHud(actor, staggerScene, 0.6);
const pollsAfterSpawn = ResourceRings.debugSnapshot().capacityChecks; // Initial readings happen immediately at first render.
testNowMs += 250;
for (const actor of staggerActors) ResourceRings.updateRingHud(actor, staggerScene, 0.6);
const staggeredMidwayPolls = ResourceRings.debugSnapshot().capacityChecks - pollsAfterSpawn; // Checks that work is split across multiple future frames.
assert.ok(staggeredMidwayPolls > 0 && staggeredMidwayPolls < staggerActors.length, 'simultaneously spawned fighters stagger their periodic provider checks');
testNowMs += 250;
for (const actor of staggerActors) ResourceRings.updateRingHud(actor, staggerScene, 0.6);
assert.ok(ResourceRings.debugSnapshot().capacityChecks >= pollsAfterSpawn + staggerActors.length, 'each staggered fighter is checked within 500 ms');
for (const actor of staggerActors) ResourceRings.disposeRingHud(actor);
assert.equal(staggerScene.children.length, 0, 'staggered HUDs still dispose cleanly');
testNowMs = 0;

const recoveringEntity = { ...fullEntity, stamina: 73, exhaustion: { active: true, blackStamina: 40 }, afflictions: { ...fullEntity.afflictions } }; // Exercises the Exhausted/black-Stamina invariant through both recovery and cap enforcement.
ResourceSystem.tick(recoveringEntity, 0.25, { staminaRegenPerSec: 999 });
assert.ok(recoveringEntity.exhaustion.blackStamina > 40 && recoveringEntity.exhaustion.blackStamina < 100, 'black Stamina advances without clearing Exhausted');
assert.equal(recoveringEntity.stamina, 0, 'regular Stamina stays at zero while black Stamina is recovering');
recoveringEntity.stamina = 55;
ResourceSystem.enforceCaps(recoveringEntity);
assert.equal(recoveringEntity.stamina, 0, 'cap enforcement removes regular Stamina restored by another system while Exhausted');

const clearingEntity = { ...fullEntity, stamina: 88, exhaustion: { active: true, blackStamina: 99 }, afflictions: { ...fullEntity.afflictions } }; // Verifies the handoff from black Stamina recovery back to ordinary Stamina recovery.
ResourceSystem.tick(clearingEntity, 1);
assert.equal(clearingEntity.exhaustion.active, false, 'reaching full black Stamina clears Exhausted');
assert.equal(clearingEntity.exhaustion.blackStamina, 100);
assert.equal(clearingEntity.stamina, 0, 'regular Stamina is empty when black Stamina finishes recovering');
ResourceSystem.tick(clearingEntity, 0.25);
assert.ok(clearingEntity.stamina > 0 && clearingEntity.stamina < clearingEntity.maxStamina, 'ordinary Stamina starts regenerating from zero on the following tick');

const fullBarDotEntity = {
  health: 100, maxHealth: 100, stamina: 100, maxStamina: 100,
  footing: 100, maxFooting: 100, exhaustion: { active: false, blackStamina: 100 },
  afflictions: Object.fromEntries(Object.keys(ResourceSystem.AFFLICTIONS).map(id => [id, 0])),
  lastAttackReceivedAt: 0,
}; // Proves a DoT may convert the entire Health bar without application itself dealing damage.
ResourceSystem.initEntity(fullBarDotEntity);
ResourceSystem.addAffliction(fullBarDotEntity, 'burningHealth', 100);
assert.equal(ResourceSystem.getAffliction(fullBarDotEntity, 'burningHealth'), 100, 'Burning buildup may convert the full Health bar');
{
  const fullBurningBox = ResourceSystem.getSegmentBox(fullBarDotEntity, 'health', 'burningHealth');
  assert.equal(fullBurningBox.leftPoints, 0, 'full Burning buildup starts at the beginning of the Health ring');
  assert.equal(fullBurningBox.widthPoints, 100, 'full Burning buildup visibly spans the entire Health ring');
  assert.equal(fullBurningBox.max, 100, 'full Burning buildup uses the complete Health-ring capacity');
}
assert.equal(fullBarDotEntity.health, 100, 'applying a full Health-bar DoT does not itself deal damage');
ResourceSystem.tick(fullBarDotEntity, 100, { healthRegenPerSec: 0 });
assert.equal(fullBarDotEntity.health, 0, 'an already-applied DoT remains lethal when its damage actually ticks');

const fractionalHealthAfflictionEntity = {
  health: 0.04, maxHealth: 100, stamina: 100, maxStamina: 100,
  footing: 100, maxFooting: 100, exhaustion: { active: false, blackStamina: 100 },
  afflictions: Object.fromEntries(Object.keys(ResourceSystem.AFFLICTIONS).map(id => [id, 0])),
  lastAttackReceivedAt: 0,
}; // Separates harmless affliction application from the later lethal trigger even below the normal tenth-point display precision.
ResourceSystem.initEntity(fractionalHealthAfflictionEntity);
ResourceSystem.addAffliction(fractionalHealthAfflictionEntity, 'burningHealth', 100);
assert.equal(fractionalHealthAfflictionEntity.health, 0.04, 'DoT application preserves an already-sub-tenth living Health value');
ResourceSystem.tick(fractionalHealthAfflictionEntity, 1, { healthRegenPerSec: 0 });
assert.equal(fractionalHealthAfflictionEntity.health, 0, 'the later Burning tick may kill the already-afflicted target');

const congealedCapEntity = {
  health: 100, maxHealth: 100, stamina: 100, maxStamina: 100,
  footing: 100, maxFooting: 100, exhaustion: { active: false, blackStamina: 100 },
  afflictions: Object.fromEntries(Object.keys(ResourceSystem.AFFLICTIONS).map(id => [id, 0])),
}; // Used to pin the separate rule that max-Health afflictions may reduce capacity to 1 but never 0.
ResourceSystem.initEntity(congealedCapEntity);
ResourceSystem.addAffliction(congealedCapEntity, 'congealedHealth', 100);
assert.equal(ResourceSystem.getEffectiveMax(congealedCapEntity, 'health'), 1, 'Congealed Health cannot reduce effective maximum Health below 1');
ResourceSystem.enforceCaps(congealedCapEntity);
assert.equal(congealedCapEntity.health, 1, 'cap enforcement cannot turn a full Congealed Health bar into an outright death');
assert.equal(ResourceSystem.applyDamage(congealedCapEntity, 1, { reason: 'direct-hit-regression' }), 1, 'ordinary direct damage remains lethal at the affliction floor');
assert.equal(congealedCapEntity.health, 0, 'the 1 HP floor belongs to afflictions, not to direct damage');

const punishmentVoices = []; // Capture consequence-only audio independently of ordinary Health events.
context.CombatVocalizations = { playAfflictionPunishment: (entity, amount, cause) => punishmentVoices.push({ entity, amount, cause }) };
const woundedStaminaTriggerEntity = {
  health: 5, maxHealth: 100, stamina: 100, maxStamina: 100,
  footing: 100, maxFooting: 100, exhaustion: { active: false, blackStamina: 100 },
  afflictions: Object.fromEntries(Object.keys(ResourceSystem.AFFLICTIONS).map(id => [id, 0])),
}; // Verifies Stamina-affliction application is harmless while spending through the converted segment may still deal lethal damage.
ResourceSystem.initEntity(woundedStaminaTriggerEntity);
ResourceSystem.addAffliction(woundedStaminaTriggerEntity, 'woundedStamina', 100);
assert.equal(woundedStaminaTriggerEntity.health, 5, 'Wounded Stamina application does not deal Health damage');
assert.equal(woundedStaminaTriggerEntity.stamina, 100, 'Wounded Stamina application does not spend Stamina');
assert.equal(ResourceSystem.getAffliction(woundedStaminaTriggerEntity, 'woundedStamina'), 100, 'Wounded Stamina may convert the full Stamina bar');
{
  const fullWoundedStaminaBox = ResourceSystem.getSegmentBox(woundedStaminaTriggerEntity, 'stamina', 'woundedStamina');
  assert.equal(fullWoundedStaminaBox.leftPoints, 0, 'full Wounded Stamina starts at the beginning of the Stamina ring');
  assert.equal(fullWoundedStaminaBox.widthPoints, 100, 'full Wounded Stamina visibly spans the entire Stamina ring');
  assert.equal(fullWoundedStaminaBox.max, 100, 'full Wounded Stamina uses the complete Stamina-ring capacity');
}
assert.equal(punishmentVoices.length, 0, 'applying Wounded Stamina is silent');
ResourceSystem.spendStamina(woundedStaminaTriggerEntity, 100, 'full wounded stamina trigger regression');
assert.equal(woundedStaminaTriggerEntity.health, 0, 'spending already-applied Wounded Stamina may deal lethal Health damage');

assert.equal(punishmentVoices.length, 1, 'Wounded expenditure cues one pain utterance even when lethal');
assert.equal(punishmentVoices[0].entity, woundedStaminaTriggerEntity);
const infectedStaminaTriggerEntity = {
  health: 5, maxHealth: 100, stamina: 100, maxStamina: 100,
  footing: 100, maxFooting: 100, exhaustion: { active: false, blackStamina: 100 },
  afflictions: Object.fromEntries(Object.keys(ResourceSystem.AFFLICTIONS).map(id => [id, 0])),
}; // Mirrors Wounded Stamina's application/trigger contract for Infected Stamina.
ResourceSystem.initEntity(infectedStaminaTriggerEntity);
ResourceSystem.addAffliction(infectedStaminaTriggerEntity, 'infectedStamina', 100);
assert.equal(infectedStaminaTriggerEntity.health, 5, 'Infected Stamina application does not deal Health damage');
ResourceSystem.spendStamina(infectedStaminaTriggerEntity, 100, 'full infected stamina trigger regression');
assert.equal(infectedStaminaTriggerEntity.health, 0, 'spending already-applied Infected Stamina may deal lethal Health damage');

assert.equal(punishmentVoices.length, 2, 'Infected expenditure cues one pain utterance');
const shatteredStaminaTriggerEntity = {
  health: 100, maxHealth: 100, stamina: 100, maxStamina: 100,
  footing: 100, maxFooting: 100, exhaustion: { active: false, blackStamina: 100 },
  afflictions: Object.fromEntries(Object.keys(ResourceSystem.AFFLICTIONS).map(id => [id, 0])),
}; // Shattered Stamina triggers a second affliction rather than direct damage; neither application step should deal Health damage.
ResourceSystem.initEntity(shatteredStaminaTriggerEntity);
ResourceSystem.addAffliction(shatteredStaminaTriggerEntity, 'shatteredStamina', 100);
assert.equal(shatteredStaminaTriggerEntity.health, 100, 'Shattered Stamina application does not deal Health damage');
ResourceSystem.spendStamina(shatteredStaminaTriggerEntity, 100, 'full shattered stamina trigger regression');
assert.equal(shatteredStaminaTriggerEntity.health, 100, 'spending Shattered Stamina converts its consequence into Bleeding without immediate Health damage');
assert.equal(ResourceSystem.getAffliction(shatteredStaminaTriggerEntity, 'bleedingHealth'), 100, 'Shattered Stamina may convert the resulting Bleeding up to the full Health bar');

assert.equal(punishmentVoices.length, 3, 'Shattered expenditure cues pain despite no immediate Health loss');
const frostVoiceEntity = { health: 100, maxHealth: 100, stamina: 100, maxStamina: 100, footing: 100, maxFooting: 100 };
ResourceSystem.initEntity(frostVoiceEntity);
ResourceSystem.addAffliction(frostVoiceEntity, 'frostbittenStamina', 50);
ResourceSystem.spendStamina(frostVoiceEntity, 10, 'safe expenditure');
assert.equal(punishmentVoices.length, 3, 'spending outside the afflicted band is silent');
ResourceSystem.spendStamina(frostVoiceEntity, 90, 'frost expenditure');
assert.equal(punishmentVoices.length, 4, 'Frostbitten Footing damage cues pain');
assert.equal(punishmentVoices[3].entity, frostVoiceEntity);
const makePunishmentTarget = () => ResourceSystem.initEntity({ health: 100, maxHealth: 100, stamina: 100, maxStamina: 100, footing: 100, maxFooting: 100 }); // Fresh independent resource fixture.
const shieldedVoiceEntity = makePunishmentTarget();
ResourceSystem.addAffliction(shieldedVoiceEntity, 'woundedStamina', 10);
ResourceSystem.addAffliction(shieldedVoiceEntity, 'guardianHealth', 10);
ResourceSystem.spendStamina(shieldedVoiceEntity, 100, 'shielded wound expenditure');
assert.equal(shieldedVoiceEntity.health, 100, 'Guardian Health fully absorbs Wounded expenditure');
assert.equal(punishmentVoices.length, 4, 'fully absorbed damage does not cause a pain cry');
const proneVoiceEntity = makePunishmentTarget();
proneVoiceEntity.prone = true;
ResourceSystem.addAffliction(proneVoiceEntity, 'frostbittenStamina', 10);
ResourceSystem.spendStamina(proneVoiceEntity, 100, 'prone frost expenditure');
assert.equal(proneVoiceEntity.footing, 100);
assert.equal(punishmentVoices.length, 4, 'no cry when the prone actor cannot take additional Footing damage');
const stackedVoiceEntity = makePunishmentTarget();
ResourceSystem.addAffliction(stackedVoiceEntity, 'woundedStamina', 10);
ResourceSystem.addAffliction(stackedVoiceEntity, 'shatteredStamina', 10);
ResourceSystem.addAffliction(stackedVoiceEntity, 'frostbittenStamina', 10);
ResourceSystem.spendStamina(stackedVoiceEntity, 100, 'stacked affliction expenditure');
assert.equal(punishmentVoices.length, 5, 'multiple actual penalties within one debit yield one cry');
assert.equal(punishmentVoices[4].amount, 36, 'the aggregated cue reflects actual Health loss, new Bleeding and Footing loss');
const windVoiceEntity = makePunishmentTarget();
ResourceSystem.addAffliction(windVoiceEntity, 'windblownStamina', 50);
const windMotion = { wind: true, footingCost: 5, windX: 1, windY: 0 }; // Simulates a committed, aligned movement transaction.
ResourceSystem.commitMovement(windVoiceEntity, windMotion, 0);
assert.equal(punishmentVoices.length, 5, 'uncommitted movement is silent');
ResourceSystem.commitMovement(windVoiceEntity, windMotion, 1);
assert.equal(punishmentVoices.length, 6, 'committed Windblown Footing damage cues pain');
assert.equal(punishmentVoices[5].cause, 'windblownStamina');
assert.equal(punishmentVoices[5].amount, 5);
ResourceSystem.addAffliction(windVoiceEntity, 'resoluteFooting', 10);
ResourceSystem.commitMovement(windVoiceEntity, windMotion, 1);
assert.equal(punishmentVoices.length, 6, 'Windblown movement fully absorbed by enhanced Footing is silent');
delete context.CombatVocalizations;

const afflictedEntity = {
  health: 100, maxHealth: 100, stamina: 47, maxStamina: 100,
  footing: 100, maxFooting: 100, exhaustion: { active: true, blackStamina: 60 },
  afflictions: Object.fromEntries(Object.keys(ResourceSystem.AFFLICTIONS).map(id => [id, 0])),
}; // Exercises all Stamina-affliction families while Black Stamina owns the live resource channel.
ResourceSystem.initEntity(afflictedEntity);
ResourceSystem.addAffliction(afflictedEntity, 'woundedStamina', 20);
ResourceSystem.addAffliction(afflictedEntity, 'infectedStamina', 15);
ResourceSystem.addAffliction(afflictedEntity, 'shatteredStamina', 10);
ResourceSystem.addAffliction(afflictedEntity, 'windedStamina', 30);
const afflictedBeforeSpend = Object.fromEntries(['woundedStamina','infectedStamina','shatteredStamina','windedStamina'].map(id => [id, ResourceSystem.getAffliction(afflictedEntity, id)]));
ResourceSystem.spendStamina(afflictedEntity, 10, 'black-affliction regression');
assert.equal(afflictedEntity.stamina, 0, 'Black Stamina spending cannot expose a hidden normal-Stamina reserve');
assert.equal(afflictedEntity.exhaustion.blackStamina, 50, 'Exhausted spending drains Black Stamina instead of regular Stamina');
for (const [id, amount] of Object.entries(afflictedBeforeSpend)) {
  assert.equal(ResourceSystem.getAffliction(afflictedEntity, id), amount, `${id} is not consumed by spending Black Stamina`);
}
ResourceSystem.tick(afflictedEntity, 0.25, { staminaRegenPerSec: 999 });
assert.equal(afflictedEntity.stamina, 0, 'regular Stamina remains zero while Black Stamina and Stamina afflictions recover in parallel');
for (const [id, amount] of Object.entries(afflictedBeforeSpend)) {
  assert.ok(ResourceSystem.getAffliction(afflictedEntity, id) < amount, `${id} continues its own passive recovery while Exhausted`);
}
assert.ok(ResourceSystem.getEffectiveMax(afflictedEntity, 'stamina') < afflictedEntity.maxStamina, 'Winded Stamina continues lowering the future normal-Stamina cap while Exhausted');

afflictedEntity.exhaustion.blackStamina = 99;
ResourceSystem.tick(afflictedEntity, 1);
assert.equal(afflictedEntity.exhaustion.active, false, 'Black Stamina can finish recovering while Stamina afflictions remain');
assert.equal(afflictedEntity.stamina, 0, 'the Black-to-regular handoff stays at zero even with active Stamina afflictions');
assert.ok(ResourceSystem.getAffliction(afflictedEntity, 'woundedStamina') > 0, 'Wounded Stamina survives the handoff if it has not recovered naturally');
assert.ok(ResourceSystem.getAffliction(afflictedEntity, 'windedStamina') > 0, 'Winded Stamina survives the handoff and still constrains the regular pool');
ResourceSystem.tick(afflictedEntity, 0.25);
assert.ok(afflictedEntity.stamina > 0 && afflictedEntity.stamina <= ResourceSystem.getEffectiveMax(afflictedEntity, 'stamina'), 'post-handoff regeneration obeys Winded Stamina effective max');

ResourceSystem.removeAffliction(afflictedEntity, 'infectedStamina', 999);
ResourceSystem.removeAffliction(afflictedEntity, 'shatteredStamina', 999);
const staminaBeforeWoundedSpend = afflictedEntity.stamina;
const healthBeforeWoundedSpend = afflictedEntity.health;
ResourceSystem.spendStamina(afflictedEntity, staminaBeforeWoundedSpend, 'wounded handoff regression');
assert.ok(afflictedEntity.health < healthBeforeWoundedSpend, 'regenerated Stamina still triggers surviving Wounded Stamina when spent after the handoff');

const overspendAfflictedEntity = {
  health: 100, maxHealth: 100, stamina: 5, maxStamina: 100,
  footing: 100, maxFooting: 100, exhaustion: { active: false, blackStamina: 100 },
  afflictions: Object.fromEntries(Object.keys(ResourceSystem.AFFLICTIONS).map(id => [id, 0])),
}; // Pins the exact boundary where normal afflicted Stamina runs out and the remaining action cost becomes Black Stamina.
ResourceSystem.initEntity(overspendAfflictedEntity);
ResourceSystem.addAffliction(overspendAfflictedEntity, 'woundedStamina', 20);
ResourceSystem.addAffliction(overspendAfflictedEntity, 'infectedStamina', 20);
ResourceSystem.addAffliction(overspendAfflictedEntity, 'shatteredStamina', 20);
const overspendHealthBefore = overspendAfflictedEntity.health;
const overspendResult = ResourceSystem.spendStamina(overspendAfflictedEntity, 10, 'afflicted overspend boundary');
assert.equal(overspendResult.spent, 5, 'only the five available regular-Stamina points are spent normally');
assert.equal(overspendResult.excess, 5, 'the remaining five action-cost points become Black-Stamina overspend');
assert.equal(overspendAfflictedEntity.stamina, 0);
assert.equal(overspendAfflictedEntity.exhaustion.active, true);
assert.equal(overspendAfflictedEntity.exhaustion.blackStamina, 80, 'the minimum Exhaustion debt still applies after the five-point overspend');
assert.equal(ResourceSystem.getAffliction(overspendAfflictedEntity, 'woundedStamina'), 15, 'Wounded consumes only the five regular-Stamina points actually crossed');
assert.equal(ResourceSystem.getAffliction(overspendAfflictedEntity, 'infectedStamina'), 15, 'Infected consumes only the five regular-Stamina points actually crossed');
assert.equal(ResourceSystem.getAffliction(overspendAfflictedEntity, 'shatteredStamina'), 15, 'Shattered consumes only the five regular-Stamina points actually crossed');
assert.equal(overspendAfflictedEntity.health, overspendHealthBefore - 10, 'existing overlapping Wounded + Infected effects both apply to the five regular points');
assert.equal(ResourceSystem.getAffliction(overspendAfflictedEntity, 'bleedingHealth'), 8, 'Shattered converts only those five regular points into its authored Bleeding buildup');

const potionHandoffEntity = {
  health: 100, maxHealth: 100, stamina: 55, maxStamina: 100,
  footing: 100, maxFooting: 100, exhaustion: { active: true, blackStamina: 90 },
  afflictions: Object.fromEntries(Object.keys(ResourceSystem.AFFLICTIONS).map(id => [id, 0])),
}; // Mirrors a Stamina Potion finishing debt while Winded Stamina is still active.
ResourceSystem.initEntity(potionHandoffEntity);
ResourceSystem.addAffliction(potionHandoffEntity, 'windedStamina', 30);
const potionRestore = ResourceSystem.restoreStamina(potionHandoffEntity, 34, { exhaustionAmount: 28 });
assert.equal(potionRestore.blackStamina, 10, 'instant Exhaustion restoration only restores the debt that actually exists');
assert.equal(potionHandoffEntity.exhaustion.active, false);
assert.equal(potionHandoffEntity.exhaustion.blackStamina, 100);
assert.equal(potionHandoffEntity.stamina, 0, 'instant Black-Stamina recovery cannot spill into regular Stamina');
const normalRestore = ResourceSystem.restoreStamina(potionHandoffEntity, 100);
assert.equal(normalRestore.stamina, 70, 'later ordinary Stamina restoration respects Winded Stamina effective max');
assert.equal(potionHandoffEntity.stamina, 70);

const actionPunishmentEntity = {
  health: 100, maxHealth: 100, stamina: 100, maxStamina: 100,
  footing: 100, maxFooting: 100, exhaustion: { active: false, blackStamina: 100 },
  afflictions: Object.fromEntries(Object.keys(ResourceSystem.AFFLICTIONS).map(id => [id, 0])),
  lastStaminaSpendAt: 999999,
}; // Verifies action-avoidance recovery and migration away from the briefly-shipped saveable session clock.
ResourceSystem.initEntity(actionPunishmentEntity);
assert.equal(Object.prototype.hasOwnProperty.call(actionPunishmentEntity, 'lastStaminaSpendAt'), false, 'init removes the legacy session-relative Stamina-spend timestamp from saveable entity state');
assert.equal(ResourceSystem.getPunishedActionElapsedMs(actionPunishmentEntity, 'staminaSpend'), Infinity, 'a fresh runtime entity has no stale punished-action cooldown even if its loaded data contained the old timestamp');
for (const id of ['woundedStamina', 'infectedStamina', 'shatteredStamina', 'windedStamina']) {
  ResourceSystem.addAffliction(actionPunishmentEntity, id, 24);
}
testNowMs = 0;
ResourceSystem.spendStamina(actionPunishmentEntity, 1, 'action-punishment recovery test');
testNowMs = 500;
assert.equal(ResourceSystem.getPunishedActionElapsedMs(actionPunishmentEntity, 'staminaSpend'), 500, 'transient punished-action timing follows the current runtime clock');
assert.equal(ResourceSystem.getAfflictionRecoveryMultiplier(actionPunishmentEntity, 'woundedStamina', false), 0.3125, 'Wounded Stamina keeps normal Stamina-affliction recovery during the post-spend grace window');
assert.equal(ResourceSystem.getAfflictionRecoveryMultiplier(actionPunishmentEntity, 'windedStamina', false), 1, 'Winded Stamina never receives the action-avoidance acceleration');
testNowMs = 1000;
assert.equal(ResourceSystem.getAfflictionRecoveryMultiplier(actionPunishmentEntity, 'woundedStamina', false), 1.875, 'Wounded Stamina gets 6x action-avoidance recovery after the grace window');
assert.equal(ResourceSystem.getAfflictionRecoveryMultiplier(actionPunishmentEntity, 'infectedStamina', false), 1.875, 'Infected Stamina shares the action-punishing recovery rule');
assert.equal(ResourceSystem.getAfflictionRecoveryMultiplier(actionPunishmentEntity, 'shatteredStamina', false), 1.25, 'Shattered Stamina shares the action-punishing recovery rule');
const beforeAvoidanceTick = Object.fromEntries(['woundedStamina', 'infectedStamina', 'shatteredStamina', 'windedStamina'].map(id => [id, ResourceSystem.getAffliction(actionPunishmentEntity, id)]));
ResourceSystem.tick(actionPunishmentEntity, 0.25);
const woundedAvoidanceRecovery = beforeAvoidanceTick.woundedStamina - ResourceSystem.getAffliction(actionPunishmentEntity, 'woundedStamina');
const windedNormalRecovery = beforeAvoidanceTick.windedStamina - ResourceSystem.getAffliction(actionPunishmentEntity, 'windedStamina');
assert.ok(woundedAvoidanceRecovery > windedNormalRecovery, 'avoiding Stamina spend remains faster than Winded despite fourfold-slower baseline brittle recovery');
testNowMs = 1100;
ResourceSystem.spendStamina(actionPunishmentEntity, 1, 'reset action-punishment recovery');
assert.equal(ResourceSystem.getAfflictionRecoveryMultiplier(actionPunishmentEntity, 'woundedStamina', false), 0.3125, 'spending Stamina immediately resets the accelerated Wounded-Stamina recovery');
actionPunishmentEntity.prone = true;
testNowMs = 1150;
ResourceSystem.spendStamina(actionPunishmentEntity, 1, 'ineffectual prone input regression');
assert.equal(ResourceSystem.getPunishedActionElapsedMs(actionPunishmentEntity, 'staminaSpend'), 0, 'prone input may still reach a Stamina-spend path without changing the recovery policy');
assert.equal(ResourceSystem.getAfflictionRecoveryMultiplier(actionPunishmentEntity, 'woundedStamina', false), 1.875, 'prone forces accelerated action-punishment recovery even when input just refreshed the punished-action clock');
actionPunishmentEntity.prone = false;
assert.equal(ResourceSystem.getAfflictionRecoveryMultiplier(actionPunishmentEntity, 'woundedStamina', false), 0.3125, 'leaving prone restores the normal post-spend grace window');
testNowMs = 0;

for (const id of Object.keys(ResourceSystem.AFFLICTIONS)) {
  assert.ok(id in ResourceRings.AFFLICTION_COLORS, `${id} has a resource-ring color`);
}
for (const [id, configured] of Object.entries(HOBUNJI_CONFIG.resourceRings.afflictionColors)) {
  assert.equal(ResourceRings.AFFLICTION_COLORS[id], Number.parseInt(configured.slice(1), 16), `${id} uses its configured color`);
}
assert.equal(ResourceRings.AFFLICTION_COLORS.windedStamina, 0x4f63d9, 'Winded Stamina uses its new indigo-blue affliction color');
assert.equal(HOBUNJI_CONFIG.resourceRings.colors.stamina, '#d9a441', 'Stamina ring uses gold');
assert.equal(HOBUNJI_CONFIG.resourceRings.colors.footing, '#67b7ff', 'Footing ring uses light blue');
assert.equal(ResourceRings.parseCssColor(HOBUNJI_CONFIG.resourceRings.colors.stamina), 0xd9a441, 'Stamina shared ring color parses correctly');
assert.equal(ResourceRings.parseCssColor(HOBUNJI_CONFIG.resourceRings.colors.footing), 0x67b7ff, 'Footing shared ring color parses correctly');
const makeAttackPowerTarget = () => ({
  health: 100, maxHealth: 100, stamina: 100, maxStamina: 100,
  footing: 100, maxFooting: 100, exhaustion: { active: false, blackStamina: 100 },
  afflictions: Object.fromEntries(Object.keys(ResourceSystem.AFFLICTIONS).map(id => [id, 0])),
}); // Fresh matched targets for proving Attack Power, not Health damage, owns on-hit affliction buildup.
const weakDartTarget = makeAttackPowerTarget(); // Two Health damage must still apply the full 18-power blowgun status.
const heavyHitTarget = makeAttackPowerTarget(); // Thirty Health damage with the same Attack Power must apply the same status.
ResourceSystem.initEntity(weakDartTarget);
ResourceSystem.initEntity(heavyHitTarget);
ResourceSystem.applyDamage(weakDartTarget, 2, { attackPower: 18, afflictionBonuses: { poisonedHealth: 0.5 } });
ResourceSystem.applyDamage(heavyHitTarget, 30, { attackPower: 18, afflictionBonuses: { poisonedHealth: 0.5 } });
assert.equal(weakDartTarget.health, 98, 'weak darts retain weak direct damage');
assert.equal(heavyHitTarget.health, 70, 'heavy hits retain their independent direct damage');
assert.equal(ResourceSystem.getAffliction(weakDartTarget, 'poisonedHealth'), 9, '18 Attack Power contributes nine poison buildup at a 0.5 status coefficient');
assert.equal(ResourceSystem.getAffliction(heavyHitTarget, 'poisonedHealth'), 9, 'larger Health hits do not amplify the same Attack Power status');
assert.equal(ResourceSystem.attackPowerForAttack({ attackPower: -12 }), 0, 'attack power clamps invalid negative mod data');
assert.equal(ResourceSystem.attackPowerForAttack({ attackPower: Number.POSITIVE_INFINITY }), 12, 'nonfinite attack power falls back safely');

// A shoulder attachment is not a fighter, even when an old caller supplies stale Burning.
const perchedActor = { stableRole: 'shoulderPet', health: 20, maxHealth: 20 };
ResourceSystem.initEntity(perchedActor);
assert.equal(perchedActor.afflictions, undefined, 'perched actors never allocate resource state');
assert.equal(perchedActor.exhaustion, undefined, 'perched actors never allocate exhaustion state');
assert.equal(ResourceSystem.addAffliction(perchedActor, 'burningHealth', 5), 0);
assert.equal(ResourceSystem.applyDamage(perchedActor, 5, { fixedAfflictionBuildup: { burningHealth: 5 } }), 0);
assert.equal(ResourceSystem.spendFooting(perchedActor, 10), 0);
assert.equal(ResourceSystem.applyTimedDebuff(perchedActor, 'knockdown', 1), null);
assert.equal(ResourceSystem.tick(perchedActor, 1).puked, false);
assert.equal(perchedActor.health, 20);
assert.equal(perchedActor.afflictions, undefined);
assert.equal(ResourceRings.updateRingHud(perchedActor, ringScene, .6, { isTarget: true }), null);
assert.equal(perchedActor._ringHud, undefined);
assert.equal(ringScene.children.length, 0);
const localBurningPlayer = makeAttackPowerTarget(); // Prove the local player is rejected even with a non-homeostatic resource.
ResourceSystem.initEntity(localBurningPlayer);
ResourceSystem.addAffliction(localBurningPlayer, 'burningHealth', 5);
assert.ok(ResourceRings.updateRingHud(localBurningPlayer, ringScene)); // Fixture first creates a stale NPC-style HUD.
context.Combat = { deps: { player: localBurningPlayer } };
assert.equal(ResourceRings.updateRingHud(localBurningPlayer, ringScene, .6, { isTarget: true }), null);
assert.equal(localBurningPlayer._ringHud, null);
assert.equal(ringScene.children.length, 0);
assert.equal(ResourceSystem.getAffliction(localBurningPlayer, 'burningHealth'), 5, 'the player still burns normally');
const gameSource = fs.readFileSync('docs/game.js', 'utf8'); // Verify actual registry and frame wiring in addition to the public APIs.
assert.match(gameSource, /const shoulderPetObjects = new Set\(\)/);
assert.match(gameSource, /const roleObjects = role === 'shoulderPet' \? shoulderPetObjects : companionObjects/);
assert.match(gameSource, /roleObjects\.add\(companion\)/);
assert.match(gameSource, /if \(!isPerched && c !== player && window\.ResourceRings\)/);
assert.match(gameSource, /if \(!isPerched\) window\.BurningAfflictionVfx\?\.syncEntity/);
assert.match(gameSource, /if \(creature\.stableRole !== 'shoulderPet'\) window\.ResourceSystem\?\.initEntity/);
console.log('resource ring visibility and affliction color checks passed');
