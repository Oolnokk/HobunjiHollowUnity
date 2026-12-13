const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/animal-subtle-elevation-bridge.js', 'utf8');
new Function(source);

function root(y = 1) {
  return { position: { x: 4.5, y, z: 7.5 }, visible: true, parent: {} };
}

const normalCompanion = { id: 'companion', areaId: 'town', isCompanion: true, avatarRef: { group: root(1) }, groundShadow: root(0.01) };
const mount = { id: 'mount', areaId: 'town', isCompanion: true, stableRole: 'mount', avatarRef: { group: root(2) } };
const shoulderPet = { id: 'shoulder', areaId: 'town', isCompanion: true, stableRole: 'shoulderPet', avatarRef: { group: root(3) } };
const wild = { id: 'wild', areaId: 'town', creatureKey: 'wild', avatarRef: { group: root(4) } };
const bandit = { id: 'bandit', areaId: 'town', isBandit: true, avatarRef: { group: root(5) } };
const corpse = { id: 'corpse', areaId: 'town', creatureKey: 'wild', avatarRef: { group: root(6) }, groundShadow: root(0.02) };
const amphibiousFishCorpse = { id: 'fish-corpse', areaId: 'town', isBandit: true, isAmphibiousFishCorpse: true, creatureKey: 'fish', avatarRef: { group: root(6.5) } };
const farmAnimal = { id: 'farm', animalKey: 'uumkaoii', avatarRef: { group: root(7) }, groundShadow: root(0.03) };
const npcWalker = { rec: { id: 'test_npc' }, area: 'town', root: root(1.5) };

let observed = null;
let observedPlayerRoot = null;
let observedFollowerRoot = null, renderFailure = false;
const renderer = {
  render() {
    observed = {
      companion: normalCompanion.avatarRef.group.position.y,
      companionShadow: normalCompanion.groundShadow.position.y,
      mount: mount.avatarRef.group.position.y,
      shoulder: shoulderPet.avatarRef.group.position.y,
      wild: wild.avatarRef.group.position.y,
      bandit: bandit.avatarRef.group.position.y,
      corpse: corpse.avatarRef.group.position.y,
      corpseShadow: corpse.groundShadow.position.y,
      amphibiousFishCorpse: amphibiousFishCorpse.avatarRef.group.position.y,
      farm: farmAnimal.avatarRef.group.position.y,
      farmShadow: farmAnimal.groundShadow.position.y,
      npc: npcWalker.root.position.y,
      player: observedPlayerRoot?.position?.y ?? null,
      follower: observedFollowerRoot?.position?.y ?? null,
    };
    if (renderFailure) throw Error('synthetic draw failure');
  },
};

const Combat = {
  _deps: null,
  init(deps) { this._deps = deps; },
  get deps() { return this._deps; },
};
const FarmAnimals = { init() {} };
const PixelProbe = { init() {} };
const combatDeps = {
  getCurrentArea: () => 'town',
  hostileObjects: new Set([wild, bandit]),
  companionObjects: new Set([normalCompanion, mount, shoulderPet]),
  corpseObjects: new Set([corpse, amphibiousFishCorpse]),
};
const farmDeps = { getCurrentArea: () => 'town', animalObjects: new Set([farmAnimal]) };
const runtimeDeps = { getCurrentArea: () => 'town', renderer, npcWalkers: [npcWalker] };

const context = {
  console,
  Map,
  Set,
  WeakMap,
  Symbol,
  Promise,
  Math,
  Number,
  String,
  Object,
  Array,
  JSON,
  location: { search: '', pathname: '/docs/index.html' },
  document: { readyState: 'complete', getElementById() { return null; } },
  window: {
    HobunjiTownSubtleElevation: { sampleHeightAt() { return 0.25; } },
    HobunjiWalkableElevation: { surfaceLiftAt() { return 0.1; } },
    Combat,
    FarmAnimals,
    PixelProbe,
  },
};
context.window.window = context.window;
vm.runInNewContext(source, context, { filename: 'animal-subtle-elevation-bridge.js' });

context.window.Combat.init(combatDeps);
context.window.FarmAnimals.init(farmDeps);
context.window.PixelProbe.init(runtimeDeps);
renderer.render();

assert.ok(observed, 'renderer ran');
assert.equal(observed.companion, 1.35, 'companion receives town terrain + support lift');
assert.equal(observed.companionShadow, 0.36, 'companion shadow receives same temporary lift');
assert.equal(observed.mount, 2.35, 'mount receives shared animal lift');
assert.equal(observed.wild, 4.35, 'wild animal receives shared animal lift');
assert.equal(observed.corpse, 6.35, 'animal corpse receives shared animal lift');
assert.equal(observed.corpseShadow, 0.37, 'animal corpse shadow receives same temporary lift');
assert.equal(observed.amphibiousFishCorpse, 6.85, 'amphibious fish corpse keeps animal elevation despite its combat sentinel flag');
assert.equal(observed.farm, 7.35, 'farm livestock receives shared animal lift');
assert.equal(observed.farmShadow, 0.38, 'farm livestock shadow receives same temporary lift');
assert.equal(observed.shoulder, 3, 'shoulder pet is not double-lifted because it inherits player composition');
assert.equal(observed.bandit, 5, 'humanoid bandit is not routed through animal elevation');
assert.equal(observed.npc, 1.5, 'NPC walker remains movement-owned when not in water');

assert.equal(normalCompanion.avatarRef.group.position.y, 1, 'companion Y restores after render');
assert.equal(normalCompanion.groundShadow.position.y, 0.01, 'companion shadow Y restores after render');
assert.equal(mount.avatarRef.group.position.y, 2, 'mount Y restores after render');
assert.equal(wild.avatarRef.group.position.y, 4, 'wild animal Y restores after render');
assert.equal(corpse.avatarRef.group.position.y, 6, 'animal corpse Y restores after render');
assert.equal(amphibiousFishCorpse.avatarRef.group.position.y, 6.5, 'amphibious fish corpse Y restores after render');
assert.equal(farmAnimal.avatarRef.group.position.y, 7, 'farm livestock Y restores after render');
assert.equal(npcWalker.root.position.y, 1.5, 'NPC movement-owned Y is unchanged after render');

let debug = context.window.HobunjiAnimalSubtleElevation.getDebug();
assert.equal(debug.appliedActors, 6, 'debug reports lifted animal actors');
assert.equal(debug.appliedRoots, 9, 'debug reports avatar + separate shadow roots');
assert.equal(debug.skippedShoulderPets, 1, 'debug reports shoulder-pet inheritance skip');
assert.equal(debug.skippedBandits, 1, 'debug reports humanoid skip');
assert.equal(debug.reason, 'temporary-render-lift');
assert.equal(context.window.HobunjiAnimalSubtleElevation.totalLiftAt(4.5, 7.5, 'town'), 0.35, 'public sampler matches player terrain + support composition');
assert.equal(context.window.HobunjiAnimalSubtleElevation.totalLiftAt(4.5, 7.5, 'farm'), 0.1, 'non-town areas do not incorrectly reuse town terrain map');

// A physically grounded ridden mount already received its absolute bridge
// height in updateCreatureMesh. Reproduce the renderer's late lift pass and
// ensure it does not put that carrier ABOVE the seated rider a second time.
context.window.Mounts = { rideEntity: mount }; // Exact live mount identity, not every ordinary stable companion.
mount._mountedTownSurfaceActive = true; // Set by Mounts' production town support sampler before renderer.render.
renderer.render();
assert.equal(observed.mount, 2, 'ridden town mount keeps its physically grounded Y during final render');
assert.equal(observed.companion, 1.35, 'ordinary town companions continue receiving terrain/support lift');
assert.equal(mount.avatarRef.group.position.y, 2, 'physically grounded mount remains unchanged after render restoration');
debug = context.window.HobunjiAnimalSubtleElevation.getDebug();
assert.equal(debug.skippedMountedPhysicalGround, 1, 'mobile animal diagnostics report the mounted physical-ground skip');
mount._mountedTownSurfaceActive = false; // The airborne vault owns absolute height even without town bridge support.
mount._mountHop = { manual: true, feetY: 1.5 };
renderer.render();
assert.equal(observed.mount, 2, 'manual mounted flight must not receive a second terrain/support lift');
assert.equal(context.window.HobunjiAnimalSubtleElevation.getDebug().skippedMountedPhysicalGround, 1);
mount._mountHop = null;
renderer.render();
assert.equal(observed.mount, 2.35, 'ordinary grounded animal lift resumes after the vault');
delete context.window.Mounts;


// Centroid diagnostics: visible held equipment must not influence the player's
// body-rig centroid. The helper remains available for diagnostics even though
// water no longer applies a centroid-based Y correction.
class FakeBox3 {
  constructor() { this.makeEmpty(); }
  makeEmpty() { this.min = { y: Infinity }; this.max = { y: -Infinity }; return this; }
  copy(box) { this.min = { y: box.min.y }; this.max = { y: box.max.y }; return this; }
  applyMatrix4(matrix) {
    const dy = Number(matrix?.dy) || 0;
    this.min.y += dy;
    this.max.y += dy;
    return this;
  }
  isEmpty() { return this.max.y < this.min.y; }
  union(box) {
    this.min.y = Math.min(this.min.y, box.min.y);
    this.max.y = Math.max(this.max.y, box.max.y);
    return this;
  }
}
class FakeVector3 { constructor() { this.y = 0; } }
const playerRoot = {
  name: 'player_root', type: 'Group', visible: true, position: { x: 0, y: 0, z: 0 }, children: [],
  updateMatrixWorld() {},
};
const bodyMesh = {
  name: 'player_avatar_plane', isMesh: true, visible: true, parent: playerRoot, children: [],
  geometry: { boundingBox: { min: { y: 0 }, max: { y: 2 } } }, matrixWorld: { dy: 0 },
};
const heldRoot = { name: '', type: 'Group', visible: true, parent: playerRoot, children: [] };
const heldMesh = {
  name: '', isMesh: true, visible: true, parent: heldRoot, children: [],
  geometry: { boundingBox: { min: { y: 8 }, max: { y: 10 } } }, matrixWorld: { dy: 0 },
};
heldRoot.children.push(heldMesh);
playerRoot.children.push(bodyMesh, heldRoot);
observedPlayerRoot = playerRoot;
context.window.THREE = { Box3: FakeBox3, Vector3: FakeVector3 };
context.window.PlayerBodyTransformComposer = { getPlayerMesh: () => playerRoot };
assert.equal(context.window.HobunjiAnimalSubtleElevation.rigCentroidWorldY(playerRoot), 1,
  'held-item geometry is excluded from the player body-rig centroid');

// NPC-held equipment wraps the actual portrait body in a *_held_stance_body_yaw
// group. That pose wrapper must remain part of the body rig while the actual
// toolPlane sibling stays excluded.
const npcHeldRoot = {
  name: 'npc_walker_test', type: 'Group', visible: true, position: { x: 0, y: 0, z: 0 }, children: [],
  updateMatrixWorld() {},
};
const stanceWrapper = { name: 'test_npc_held_stance_body_yaw', type: 'Group', visible: true, parent: npcHeldRoot, children: [] };
const npcBodyMesh = {
  name: 'npc_portrait', isMesh: true, visible: true, parent: stanceWrapper, children: [],
  geometry: { boundingBox: { min: { y: 0 }, max: { y: 2 } } }, matrixWorld: { dy: 0 },
};
const npcFeetMesh = {
  name: 'test_npc_procedural_feet', isMesh: true, visible: true, parent: npcHeldRoot, children: [],
  geometry: { boundingBox: { min: { y: 0 }, max: { y: 0.2 } } }, matrixWorld: { dy: 0 },
};
const npcToolMesh = {
  name: 'axe_sprite', isMesh: true, visible: true, parent: npcHeldRoot, children: [], userData: { toolPlane: {} },
  geometry: { boundingBox: { min: { y: 8 }, max: { y: 10 } } }, matrixWorld: { dy: 0 },
};
stanceWrapper.children.push(npcBodyMesh);
npcHeldRoot.children.push(stanceWrapper, npcFeetMesh, npcToolMesh);
assert.equal(context.window.HobunjiAnimalSubtleElevation.rigCentroidWorldY(npcHeldRoot), 1,
  'held-stance wrapper keeps the NPC body in the centroid while toolPlane geometry is excluded');

// Tile-water detection still drives hazards, but only visible indexed water can shift a portrait.
normalCompanion.x = 4.5;
normalCompanion.y = 7.5;
normalCompanion.def = { canSwim: true };
normalCompanion.health = 100;
normalCompanion.maxHealth = 100;
normalCompanion.stamina = 100;
normalCompanion.maxStamina = 100;
normalCompanion.afflictions = { windedStamina: 0 };
combatDeps.player = { x: 4.5, y: 7.5 };
combatDeps.TILE = 1;
combatDeps.worldSurfaceY = () => -0.5;
context.window.GridTileAccessors = {
  getActiveTileAt() { return { type: 'river', water: 3 }; },
};
renderer.render();
assert.equal(observed.companion, 1.35, 'natural swimmer keeps ordinary terrain/support render Y in water');
assert.equal(observed.npc, 1.5, 'NPC walker keeps its movement-owned Y in water');
assert.equal(observed.player, 0, 'player root receives no water-specific render Y shift');
assert.equal(normalCompanion.avatarRef.group.position.y, 1, 'companion movement-owned Y is unchanged after render');
assert.equal(npcWalker.root.position.y, 1.5, 'NPC movement-owned Y is unchanged after render');
assert.equal(playerRoot.position.y, 0, 'player movement-owned Y is unchanged after render');
assert.equal(context.window.HobunjiAnimalSubtleElevation.isInSwimWater(normalCompanion), true,
  'water detection remains active for non-visual systems');
debug = context.window.HobunjiAnimalSubtleElevation.getDebug();
assert.equal(debug.waterActors, 0, 'water diagnostics confirm no actor received a water Y correction');
assert.equal(debug.lastWaterSurfaceY, null, 'no water-surface Y correction is recorded when render shifting is disabled');

// Global swimming presentation is independent of material opacity.
let opaqueMode = false;
const follower = root(3); // A scene-sibling held tool receives the same render-only delta.
observedFollowerRoot = follower;
context.window.PlayerBodyTransformComposer.getVisualRoots = () => [playerRoot, follower];
context.window.HeldObjectRenderOrder = { isOpaqueWaterNoReplays: () => opaqueMode, createWaterSurfaceSampler: () => (x,z) =>
  x === 4.5 && z === 7.5 ? 0.75 : null };
for (const opaque of [false,true,false]) {
  opaqueMode = opaque;
  renderer.render();
  assert.ok(Math.abs(observed.player - (0.75 - 1 - 0.35)) < 1e-9, 'player centroid accounts for the later composer lift');
  assert.equal(observed.companion,1.35,'above-water animal does not snap down to water');
  assert.equal(observed.npc,1.5,'above-water NPC does not snap down to water');
  assert.equal(playerRoot.position.y,0,'player movement position restores');
  assert.ok(Math.abs(observed.follower - (3 + observed.player)) < 1e-9,'scene-sibling equipment moves by the same render delta');
  assert.equal(follower.position.y,3,'external equipment position restores');
  assert.equal(context.window.HobunjiAnimalSubtleElevation.getDebug().waterActors,1);
}
// The weather-water filter uses the drawn tile, even if the sim target is already elsewhere.
const normalTileAccessor = context.window.GridTileAccessors; // Restored before the remaining ordinary-water and hazard tests.
let weatherTileType = 'grass'; // Used to change terrain under the same visible flood.
let weatherTileSeen = null; // Captures the sampled grid cell for the shoreline regression.
context.window.GridTileAccessors = {getActiveTileAt(col,row) {
  weatherTileSeen ||= [col,row];
  return {type:weatherTileType,water:3};
}};
const originalWaterSampler = context.window.HeldObjectRenderOrder.createWaterSurfaceSampler; // Restored after flood cases.
context.window.HeldObjectRenderOrder.createWaterSurfaceSampler = (_scene, allowWeatherWaterAt) => (x,z) =>
  allowWeatherWaterAt(Math.floor(x),Math.floor(z)) ? .75 : null;
combatDeps.player.x = 99.5;
Object.assign(playerRoot.position,{x:4.5,z:7.5});
playerRoot.isObject3D = true;
for (const type of ['grass','tilled','raised','path','trench','paddy','weeds']) {
  weatherTileType = type;
  weatherTileSeen = null;
  renderer.render();
  assert.equal(observed.player,0,'flooded '+type+' keeps the grounded pose');
  assert.equal(observed.follower,3,'held equipment is not lowered on flooded '+type);
  assert.equal(context.window.HobunjiAnimalSubtleElevation.getDebug().waterActors,0);
  assert.ok(context.window.HobunjiAnimalSubtleElevation.getDebug().weatherWaterRejectedSamples > 0);
  assert.equal(context.window.HobunjiAnimalSubtleElevation.getDebug().lastWeatherWaterRejectedType,type);
}
assert.deepEqual(weatherTileSeen,[4,7],'flood eligibility follows the visible root tile');
for (const type of ['river','stream','waterfall']) {
  weatherTileType = type;
  renderer.render();
  assert.ok(Math.abs(observed.player - (.75-1-.35))<1e-9,'flood still floats actors on '+type);
}
// Keep all shared actor paths on the same flood fixture, including the carrier.
weatherTileType = 'grass';
normalCompanion.halfHeight = .8;
npcWalker.root.position.y = .5;
renderer.render();
assert.equal(observed.companion,1.35,'submerged companion feet do not trigger swimming on grass');
assert.equal(observed.npc,.5,'NPC remains grounded even with feet below the flood surface');
context.window.Mounts = {rideState:'mounted',rideEntity:normalCompanion};
renderer.render();
assert.equal(observed.player,0,'rider stays at ordinary height over flooded ground');
assert.equal(observed.companion,1.35,'carrier stays at ordinary height over flooded ground');
assert.equal(observed.follower,3,'mounted equipment does not shift over flooded ground');
weatherTileType = 'river';
renderer.render();
assert.equal(observed.companion,.75,'carrier still floats on native river terrain during flooding');
assert.ok(Math.abs(observed.player - (.75-1.35))<1e-9,'rider inherits the carrier water shift');
assert.equal(observed.npc,.75,'NPC still receives normal water presentation on river terrain');
assert.equal(normalCompanion.avatarRef.group.position.y,1,'carrier height restores after drawing');
assert.equal(npcWalker.root.position.y,.5,'NPC height restores after drawing');
delete context.window.Mounts;
delete normalCompanion.halfHeight;
npcWalker.root.position.y = 1.5;
combatDeps.player.x = 4.5;
Object.assign(playerRoot.position,{x:0,z:0});
delete playerRoot.isObject3D;
context.window.GridTileAccessors = normalTileAccessor;
context.window.HeldObjectRenderOrder.createWaterSurfaceSampler = originalWaterSampler;

// Use the actual painted centroid metadata in a transformed portrait, not the whole rig bounds.
bodyMesh.userData={visualCentroidLocalX:.1,visualCentroidLocalY:.2,visualCentroidLocalZ:.3};
bodyMesh.matrixWorld.elements=[1,2,0,0,0,2,0,0,0,3,1,0,0,.4,0,1];
context.window.WorldPortraitLife={getPlayerAvatar:()=>({group:bodyMesh})};
renderer.render();
assert.ok(Math.abs(observed.player - (.75-1.9-.35))<1e-9,'painted centroid uses its transformed local point');
renderFailure=true;
assert.throws(()=>renderer.render(),/synthetic draw failure/);
renderFailure=false;
assert.equal(playerRoot.position.y,0,'draw failure restores player');
assert.equal(follower.position.y,3,'draw failure restores equipment');
delete context.window.WorldPortraitLife;delete bodyMesh.userData;delete bodyMesh.matrixWorld.elements;
normalCompanion.halfHeight = 0.8;
renderer.render();
assert.equal(observed.companion,.75,'center-origin animal with submerged feet floats even if its root was above water');
assert.equal(normalCompanion.avatarRef.group.position.y,1,'animal Y restores');
normalCompanion._freeJump = {phase:'air'};
renderer.render();
assert.equal(observed.companion,1.35,'airborne animal keeps its pose even while over wet tiles');
delete normalCompanion._freeJump;
delete normalCompanion.halfHeight;
combatDeps.player._freeJump = {phase:'air'};
renderer.render();
assert.equal(observed.player,0,'airborne player is not pulled down');
delete combatDeps.player._freeJump;
context.window.Mounts = {rideState:'mounted',rideEntity:normalCompanion};
normalCompanion.halfHeight = .8;
renderer.render();
assert.ok(Math.abs(observed.player - (.75-1.35)) < 1e-9,'mounted rider inherits carrier shift, not independent swim height');
assert.equal(observed.companion,.75);
assert.equal(playerRoot.position.y,0);
context.window.Mounts.rideState='mountingUp';
renderer.render();
assert.equal(observed.companion,1.35,'mounting transition does not independently move the carrier');
assert.equal(observed.player,0);
delete context.window.Mounts;
delete normalCompanion.halfHeight;
delete context.window.HeldObjectRenderOrder;

// Prone-water regression: ResourceSystem.tick stays authoritative for normal
// maintenance, then the shared bridge adds environmental Health damage and
// Winded Stamina to a prone actor in a river/stream.
let lastDamageOpts = null;
const ResourceSystem = {
  tick() { return { ok: true }; },
  applyDamage(entity, amount, opts) { lastDamageOpts = opts; entity.health -= amount; return amount; },
  addAffliction(entity, id, amount) { entity.afflictions[id] = (entity.afflictions[id] || 0) + amount; return amount; },
  enforceCaps() {},
};
context.window.ResourceSystem = ResourceSystem;
normalCompanion.prone = true;
context.window.ResourceSystem.tick(normalCompanion, 1, {});
assert.equal(normalCompanion.health, 96.5, 'one prone second in water deals 3.5% max Health damage');
assert.equal(normalCompanion.afflictions.windedStamina, 8, 'one prone second in water adds 8% max Stamina as Winded Stamina');
assert.equal(lastDamageOpts?.environmental, true, 'prone-water Health loss is tagged as environmental damage');
assert.equal(lastDamageOpts?.ignoreArmorWeight, true, 'outfit armor does not reduce prone-water environmental damage');
debug = context.window.HobunjiAnimalSubtleElevation.getDebug();
assert.equal(debug.proneWaterHazard.ticks, 1, 'hazard diagnostics count the prone-water tick');
assert.equal(debug.proneWaterHazard.lastActor, 'companion', 'hazard diagnostics identify the affected actor');

normalCompanion.prone = false;
context.window.ResourceSystem.tick(normalCompanion, 1, {});
assert.equal(normalCompanion.health, 96.5, 'non-prone swimmers take no water hazard damage');
assert.equal(normalCompanion.afflictions.windedStamina, 8, 'non-prone swimmers gain no extra Winded Stamina');

console.log('animal subtle elevation + water-Y revert/prone-water regression checks passed');
// ── With js/render-hooks.js loaded (the game page): the lift is a 'frame'
// hook on the game renderer — applied once for every pass of a world frame and
// restored only when the frame ends.
{
  function WebGLRenderer() {}
  const hooksWindow = { THREE: { WebGLRenderer } };
  hooksWindow.window = hooksWindow;
  const hookContext = { ...context, window: hooksWindow, console, performance: { now: () => 0 } };
  vm.runInNewContext(fs.readFileSync('docs/js/render-hooks.js', 'utf8'), hookContext, { filename: 'render-hooks.js' });
  vm.runInNewContext(fs.readFileSync('docs/js/tzatzul-live-visuals.js', 'utf8'), hookContext, { filename: 'tzatzul-live-visuals.js' });
  const companion2 = { id: 'companion2', areaId: 'town', isCompanion: true, avatarRef: { group: root(1) }, groundShadow: root(0.01) };
  const seenDuringPasses = [];
  const gameRenderer = Object.create(WebGLRenderer.prototype);
  gameRenderer.__hobunjiR128NativeRender = () => { seenDuringPasses.push(companion2.avatarRef.group.position.y); };
  Object.assign(hooksWindow, {
    HobunjiTownSubtleElevation: { sampleHeightAt() { return 0.25; } },
    HobunjiWalkableElevation: { surfaceLiftAt() { return 0.1; } },
    Combat: { _deps: null, init(deps) { this._deps = deps; }, get deps() { return this._deps; } },
    FarmAnimals: { init() {} },
    PixelProbe: { init() {} },
  });
  vm.runInNewContext(source, hookContext, { filename: 'animal-subtle-elevation-bridge.js' });
  hooksWindow.Combat.init({ TILE:1, getCurrentArea: () => 'town', hostileObjects: new Set(), companionObjects: new Set([companion2]), corpseObjects: new Set() });
  hooksWindow.FarmAnimals.init({ getCurrentArea: () => 'town', animalObjects: new Set() });
  hooksWindow.PixelProbe.init({ getCurrentArea: () => 'town', renderer: gameRenderer, npcWalkers: [] });
  assert.ok(hooksWindow.RenderHooks.list().includes('animal-subtle-elevation'), 'the bridge registers a render hook instead of wrapping render()');
  const scene = { isScene: true };
  hooksWindow.RenderHooks.beginWorldFrame({ renderer: gameRenderer, scene });
  for (let i = 0; i < 4; i++) gameRenderer.render(scene, {});
  assert.deepEqual([...seenDuringPasses], [1.35, 1.35, 1.35, 1.35], 'every pass of the frame sees the same lifted companion');
  assert.equal(companion2.avatarRef.group.position.y, 1.35, 'still lifted between passes of the frame');
  hooksWindow.RenderHooks.endWorldFrame();
  assert.equal(companion2.avatarRef.group.position.y, 1, 'restored once the world frame ends');
  const hook = hooksWindow.RenderHooks.getDebug().hooks.find(entry => entry.id === 'animal-subtle-elevation');
  assert.equal(hook.applies, 1, 'lift computed once for four passes');
  assert.ok(hooksWindow.RenderHooks.list().includes('water-centroid'));
  companion2.halfHeight = 1;
  hooksWindow.HeldObjectRenderOrder = {createWaterSurfaceSampler: () => () => .75};
  hooksWindow.RenderHooks.beginWorldFrame({renderer:gameRenderer,scene});
  for (let i=0;i<4;i++) gameRenderer.render(scene,{});
  assert.deepEqual(seenDuringPasses.slice(-4),[.75,.75,.75,.75],'all passes see the same floating pose');
  hooksWindow.RenderHooks.endWorldFrame();
  assert.equal(companion2.avatarRef.group.position.y,1,'late float restores before early terrain lift');
  delete hooksWindow.HeldObjectRenderOrder;
  delete companion2.halfHeight;
  const otherRenderer = Object.create(WebGLRenderer.prototype);
  otherRenderer.__hobunjiR128NativeRender = () => { seenDuringPasses.push(companion2.avatarRef.group.position.y); };
  otherRenderer.render({ isScene: true }, {});
  assert.equal(seenDuringPasses.at(-1), 1, 'preview renderers never lift world animals');

  Object.assign(companion2, { stableRole: 'companion', health: 20, def: { isFlyingSpecies: true } });
  const birds = hooksWindow.TzatzulLiveVisuals; // Drive both test phases through the same locomotion owner as the game.
  const hop = birds.updateCompanionLocomotion(companion2, .05, 2, false).lift;
  hooksWindow.RenderHooks.beginWorldFrame({ renderer: gameRenderer, scene });
  gameRenderer.render(scene, {});
  assert(Math.abs(companion2.avatarRef.group.position.y - (1.35 + hop)) < 1e-9, 'the body gets the complete hop above the raised terrain');
  assert(Math.abs(companion2.groundShadow.position.y - .36) < 1e-9, 'the shadow remains on the raised terrain');
  hooksWindow.RenderHooks.endWorldFrame();
  assert.equal(companion2.avatarRef.group.position.y, 1, 'draw-only hops do not enter the next frame terrain interpolator');
  birds.updateCompanionLocomotion(companion2, .1, 2, false);
  hooksWindow.RenderHooks.beginWorldFrame({ renderer: gameRenderer, scene });
  gameRenderer.render(scene, {});
  assert.equal(companion2.avatarRef.group.position.y, 1.35, 'touchdown reaches the terrain while continuing to move');
  hooksWindow.RenderHooks.endWorldFrame();
}
console.log('animal subtle elevation: render-hooks frame scope ok');
