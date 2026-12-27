#!/usr/bin/env node
'use strict';

// Precise bandit tent targeting without a browser: execute the actual private
// focus functions with a fake Three.js raycaster that distinguishes surface
// intersections from broad tent bounding boxes.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/bandit-camps.js', 'utf8');
const marker = '  window.BanditCamps = {';
assert(source.includes(marker), 'bandit camp module exposes its public interface');
const instrumented = source.replace(marker, `
  window.__tentAimTest = {
    setDeps: value => { deps = value; },
    camps: _banditCampInstances,
    meshes: _banditCampMeshes,
    aim: aimedBanditTent,
    ignite: igniteAimedTentWithTorch,
    awardChest, // Exercised by the capped-trinket bonus regression without a synthetic loot implementation.
  };
${marker}`);

class Vector3 {
  constructor(x, y, z) { this.x = x; this.y = y; this.z = z; }
  lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z; }
  normalize() {
    const length = Math.sqrt(this.lengthSq());
    this.x /= length; this.y /= length; this.z /= length;
    return this;
  }
}
class Raycaster {
  set(origin, direction) { this.origin = origin; this.direction = direction; this.ray={origin,direction}; }
  intersectObject(surface, recursive) {
    assert.equal(recursive, true, 'raycast includes the authored tent child meshes');
    const hit = surface.intersect?.(this);
    return hit && hit.distance >= this.near && hit.distance <= this.far ? [hit] : [];
  }
}

let ray = { origin: { x: 0, y: 1, z: 0 }, direction: { x: 1, y: 0, z: 0 } };
let hostileDistance = null;
let focusedCount = 0;
const gameWindow = {
  RangedWeapons: {
    focusCandidates: () => null, // Targeting must NOT substitute the old broad AABB hit.
    focusedHostile: () => hostileDistance == null ? null : { distanceWorld: hostileDistance },
  },
  DebugHitboxes: { noteInteractionFocus: () => { focusedCount++; } },
};
const hudNodes = new Map(); // Mutable DOM fakes let the real hold-progress UI run in this headless test.
const document = {
  getElementById: id => {
    if (!hudNodes.has(id)) {
      const classes = new Set();
      hudNodes.set(id, {
        style: {}, textContent: '',
        setAttribute() {},
        classList: { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name) },
      });
    }
    return hudNodes.get(id);
  },
};
const context = { THREE: { Vector3, Raycaster }, window: gameWindow, document, performance: { now: () => 0 } };
vm.createContext(context);
vm.runInContext(fs.readFileSync('docs/js/interaction-targeting.js','utf8'), context);
vm.runInContext(instrumented, context, { filename: 'bandit-camps.js' });
const api = gameWindow.__tentAimTest;
const zone = 'wilderness';
const tentA = { id: 'tent-a', type: 'tent', x: 2, y: 1, w: 2, h: 3, interactable: { lootable: true, burnable: true } };
const tentB = { id: 'tent-b', type: 'tent', x: 3, y: 1, w: 2, h: 3, interactable: { lootable: true, burnable: true } };
const player = { x: 35, y: 25 };
let held = false; // Shared held-input state consumed by the real tent interaction updater.
const inventory = {}; // Loot grants mutate this shared pack so the test can detect accidental repeats.
const toasts = []; // Records completed loot/burn outcomes to detect unintended actions.
api.setDeps({
  TILE: 10, player,
  getCurrentArea: () => zone,
  isZoneArea: area => area === zone,
  getPlayerInteractionRay: () => ray,
  getPlayerAimRay: () => null,
  getActiveAction: () => 'bandit_tent_interact',
  getActionHeldDown: () => held,
  hostileObjects: new Set(),
  inventory,
  rollLootPool: () => ({ gold: 3 }),
  refreshItemScroll() {}, buildInventoryGrid() {}, refreshActionBar() {}, saveMemberWorldData() {},
  showToast: message => toasts.push(message),
});
api.camps.set(zone, [{ props: [tentA, tentB], instance: { id: 'test-camp' } }]);
tentA.temporaryLocaleInstanceId = 'test-camp';
tentB.temporaryLocaleInstanceId = 'test-camp';

const hitFor = distance => raycaster =>
  raycaster.direction.x > 0.99
    ? { distance, point: { x: distance, y: 1, z: 0 } }
    : null;
const surfaceA = { userData: { banditTentAimSurface: true }, visible: true, intersect: hitFor(6) };
const surfaceB = { userData: { banditTentAimSurface: true }, visible: true, intersect: hitFor(3) };
const makeRoot = surface => ({
  visible: true,
  children: [
    surface,
    { userData: { banditFireEffect: true }, visible: true, intersect: hitFor(0.1) },
  ],
  updateWorldMatrix() {},
});
api.meshes.set(zone, new Map([
  [tentA.id, { mesh: makeRoot(surfaceA) }],
  [tentB.id, { mesh: makeRoot(surfaceB) }],
]));

assert.strictEqual(api.aim(zone), tentB, 'the closest real tent canvas hit wins, not a large proxy or the fire effect');
gameWindow.RangedWeapons.interactionSightClear=()=>false;
assert.equal(api.aim(zone),null,'a solid obstruction before a real tent surface suppresses pickup');
delete gameWindow.RangedWeapons.interactionSightClear;

ray.direction = { x: 0, y: 0, z: 1 };
assert.equal(api.aim(zone), null, 'mere proximity cannot target a tent when aim misses the surface');

ray.direction = { x: 1, y: 0, z: 0 };
surfaceB.intersect = () => null;
assert.strictEqual(api.aim(zone), tentA, 'a missed front tent does not prevent aiming at another visible tent behind it');
surfaceB.intersect = hitFor(3);
hostileDistance = 2;
assert.equal(api.aim(zone), null, 'nearer enemies retain attack priority over tent interaction');
hostileDistance = 8;
assert.strictEqual(api.aim(zone), tentB, 'an enemy behind the tent does not steal its interaction');
hostileDistance = null;

tentB.interactable.lootable = false;
tentA.destroyed = false;
tentB.burning = true;
assert.equal(api.aim(zone), null, 'the foreground burning tent blocks interaction with an actionable tent behind it');
tentB.burning = false;
tentB.interactable.burnable = false;
tentA.destroyed = true;
tentB.interactable.burnable = true;
api.meshes.get(zone).delete(tentB.id);
assert.equal(api.aim(zone), null, 'unloaded meshes must not fall back to invisible bounding boxes');
api.meshes.get(zone).set(tentB.id, { mesh: makeRoot(surfaceB) });
ray = { origin: { x: 0, y: 1, z: 0 }, direction: { x: 0, y: 0, z: 0 } };
assert.equal(api.aim(zone), null, 'degenerate aim rays never interact');
ray = null;
assert.equal(api.aim(zone), null, 'missing rays never interact');

// Aiming alone never grants loot. Burn completion reveals the chest.
ray = { origin: { x: 0, y: 1, z: 0 }, direction: { x: 1, y: 0, z: 0 } };
tentA.destroyed = false;
tentB.interactable.lootable = true;
tentB.interactable.burnable = true;
tentB.burning = false;
held = true;

assert.equal(inventory.gold || 0, 0, 'aiming never grants loot');
assert(source.includes('authored.userData.banditTentAimSurface = true;'));
// Exercise the actual replacement and one-shot loot path, using only a scene/lock adapter.
let combat = false, lockOptions = null;
const awards = [], rolls = [];
const scene = {add(mesh){mesh.parent=this;},remove(mesh){mesh.parent=null;}};
const grid = Array.from({length:8},()=>Array.from({length:8},()=>({})));
gameWindow.WildTreasure = {buildChestMesh(){return {position:{set(){}},parent:null};}};
gameWindow.GameplayInputRouter = {isInCombat:()=>combat};
gameWindow.ChestLockpicking = {open(options){lockOptions=options;return true;}};
gameWindow.TrinketSystem = {
  DEFINITIONS:{wanderersAnklet:{}},
  collectionStatus(){return {remaining:3,packed:0};}, // Original bonus test represents a player still able to collect anklets.
  claimLoot(bundle){if(!bundle.trinket_wanderersAnklet)return [];delete bundle.trinket_wanderersAnklet;awards.push('anklet');return ['Anklet'];}
};
api.setDeps({
  TILE:10,player,getCurrentArea:()=>zone,isZoneArea:id=>id===zone,
  zoneScenes:new Map([[zone,{grid,scene}]]),tileSurfaceYInArea:()=>0,markOutline(){},
  inventory,hostileObjects:new Set(),
  rollLootPool(id,ctx){rolls.push([id,!!ctx.bonusReward]);return ctx.bonusReward?{gold:5,trinket_wanderersAnklet:1}:{gold:3};},
  refreshItemScroll(){},buildInventoryGrid(){},refreshActionBar(){},saveMemberWorldData(){},showToast(){},
});
tentA.destroyed=true;
tentB.burning=true;
gameWindow.BanditCamps._simpleHydra.finishBurnBanditTent(zone,tentB);
assert.equal(tentB.destroyed,true);
assert.equal(tentB.chestRevealed,true);
const chest=gameWindow.BanditCamps.chestObjectAt(zone,4,2);
assert(chest,'finished burn registers a replacement at the tent center');
assert.equal(inventory.gold||0,0,'burning does not itself award loot');
combat=true;
assert(gameWindow.BanditCamps.chestObjectAt(zone,4,2),'combat does not conceal the chest');
assert.equal(chest.onAction('obj_pick_bandit_chest').ok,false);
assert(lockOptions && lockOptions.valid());
lockOptions.onSuccess({bonusDrops:1});
assert.equal(inventory.gold,3,'one bonus trinket is awarded instead of the whole extra chest');
assert.equal(awards.length,1);
assert.deepEqual(rolls,[['banditChest',false],['banditChest',true]]);
assert.equal(tentB.chestOpened,true);
assert.equal(gameWindow.BanditCamps.chestObjectAt(zone,4,2),null);
lockOptions.onSuccess({bonusDrops:1});
assert.equal(awards.length,1,'stale success cannot pay twice');
gameWindow.TrinketSystem.collectionStatus=()=>({remaining:0,packed:0}); // The sole trinket is already at its collection limit.
api.awardChest({zoneId:zone,tier:1,award:{bonusDrops:1}});
assert.equal(awards.length,1,'capped trinket cannot consume a bandit or fort chest bonus');
assert.equal(inventory.gold,11,'eligible non-trinket bonus rewards replace capped trinkets');
console.log('precise torch aim and locked bandit chest contracts passed');
