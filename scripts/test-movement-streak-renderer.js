'use strict';
// Execute movement-streak-renderer.js in a VM against a minimal fake THREE:
// caps/ring overwrite, weighted palette lanes, NPC-first shedding, settings,
// distance emission, selection/culling and scheduler/hook integration.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const SOURCE = fs.readFileSync('docs/js/movement-streak-renderer.js', 'utf8');

function fakeTHREE(nodeMaterials) {
  class BufferAttribute {
    constructor(array, itemSize) {
      this.array = array; this.itemSize = itemSize; this.needsUpdate = false;
      this.updateRange = { offset: 0, count: -1 };
    }
    setUsage() { return this; }
  }
  class InstancedBufferAttribute extends BufferAttribute {}
  class InstancedBufferGeometry {
    constructor() { this.attrs = {}; this.instanceCount = 0; }
    setAttribute(name, attr) { this.attrs[name] = attr; }
    getAttribute(name) { return this.attrs[name]; }
    setIndex(index) { this.index = index; }
    dispose() { this.disposed = true; }
  }
  class Mesh {
    constructor(geometry, material) {
      this.geometry = geometry; this.material = material;
      this.userData = {}; this.visible = true; this.parent = null;
    }
  }
  class Scene {
    constructor() { this.children = []; }
    add(mesh) { mesh.parent = this; this.children.push(mesh); }
    remove(mesh) {
      const i = this.children.indexOf(mesh);
      if (i >= 0) this.children.splice(i, 1);
      mesh.parent = null;
    }
  }
  class MeshBasicMaterial {
    constructor(options) { Object.assign(this, options); }
    dispose() { this.disposed = true; }
  }
  class MeshBasicNodeMaterial extends MeshBasicMaterial {
    constructor(options) { super(options); this.isNodeMaterial = true; }
  }
  class Color {
    set(value) {
      const hex = typeof value === 'number' ? value
        : parseInt(String(value).replace('#', ''), 16);
      const v = Number.isFinite(hex) ? hex : 0xffffff;
      this.r = ((v >> 16) & 255) / 255;
      this.g = ((v >> 8) & 255) / 255;
      this.b = (v & 255) / 255;
      return this;
    }
  }
  // Chainable TSL stand-in recording the node tree, so tests can prove
  // which subexpressions ride a varying (per-vertex) and which evaluate
  // per fragment.
  class Node {
    constructor(op = 'node', children = []) { this.op = op; this.children = children; }
    get x() { return new Node('x', [this]); } get y() { return new Node('y', [this]); }
    get z() { return new Node('z', [this]); } get w() { return new Node('w', [this]); }
    get xy() { return new Node('xy', [this]); }
    add(o) { return new Node('add', [this, o]); } sub(o) { return new Node('sub', [this, o]); }
    mul(o) { return new Node('mul', [this, o]); } div(o) { return new Node('div', [this, o]); }
    clamp() { return new Node('clamp', [this]); } negate() { return new Node('negate', [this]); }
    max(o) { return new Node('max', [this, o]); }
  }
  const node = () => new Node();
  return {
    BufferAttribute, InstancedBufferAttribute, InstancedBufferGeometry,
    Mesh, Scene, MeshBasicMaterial, MeshBasicNodeMaterial, Color,
    DoubleSide: 2, NormalBlending: 1, DynamicDrawUsage: 35048,
    TSL: nodeMaterials ? {
      instancedBufferAttribute: node, uniform: value => Object.assign(new Node(), { value }),
      positionGeometry: node(), vec3: (...a) => new Node('vec3', a), float: node,
      varying: (value, name) => new Node('varying:' + (name || ''), [value]),
    } : undefined,
  };
}

function load(options = {}) {
  const storage = new Map(Object.entries(options.stored || {}));
  const scheduler = { registrations: [], enabled: new Map() };
  const hooks = { registrations: [], enabled: new Map() };
  const ctx = {
    console,
    THREE: fakeTHREE(options.nodeMaterials),
    HobunjiRenderer: { nodeMaterials: !!options.nodeMaterials },
    localStorage: {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
    },
    matchMedia: query => ({ matches: !!options.prefersReducedMotion && /reduced-motion/.test(query) }),
    performance: { now: () => options.now?.value ?? 0 },
  };
  ctx.window = ctx;
  if (options.scheduler !== false) {
    ctx.RuntimeFrameScheduler = {
      register(id, callback, opts) { scheduler.registrations.push({ id, callback, opts }); },
      setEnabled(id, enabled) { scheduler.enabled.set(id, enabled); },
    };
  }
  if (options.hooks !== false) {
    ctx.RenderHooks = {
      register(spec) { hooks.registrations.push(spec); },
      setEnabled(id, enabled) { hooks.enabled.set(id, enabled); },
    };
  }
  vm.createContext(ctx);
  vm.runInContext(SOURCE, ctx);
  return { ctx, api: ctx.MovementStreakRenderer, storage, scheduler, hooks };
}

function actorAt(api, scene, x, z, options = {}) {
  const pos = { x, y: 0, z };
  const actor = { pos };
  const token = api.register(actor, {
    scene,
    getPosition: options.outParam ? out => { out.x = pos.x; out.y = pos.y; out.z = pos.z; } : () => pos,
    isPlayer: !!options.isPlayer,
    mode: options.mode || 'move',
    intensity: options.intensity,
    lanes: options.lanes || [{ conditionId: options.conditionId || 'test', color: 0xff0000, kind: 'buff', weight: 1 }],
  });
  return { actor, pos, token };
}

// --- Settings: default, persistence, reduced-motion cap, off -------------
{
  const { api, storage } = load();
  assert.equal(api.getModeSetting(), 'reduced', 'default mode is reduced');
  assert.equal(api.setModeSetting('full'), 'full');
  assert.equal(storage.get('hobunji-condition-streaks'), 'full', 'setting persists');
  assert.equal(api.setModeSetting('bogus'), 'full', 'invalid setting ignored');
  const reloaded = load({ stored: { 'hobunji-condition-streaks': 'full' } });
  assert.equal(reloaded.api.getModeSetting(), 'full', 'stored setting reloads');
  const reducedMotion = load({
    stored: { 'hobunji-condition-streaks': 'full' }, prefersReducedMotion: true,
  });
  assert.equal(reducedMotion.api.getModeSetting(), 'reduced',
    'prefers-reduced-motion caps the initial setting at reduced');
  assert.equal(reducedMotion.api.setModeSetting('full'), 'full',
    'explicit in-session choice overrides the reduced-motion cap');
  const off = load({ stored: { 'hobunji-condition-streaks': 'off' } });
  assert.equal(off.api.getModeSetting(), 'off');
}

// --- Distance emission: dense roll/lunge, sparse move, stationary, teleport
{
  const { ctx, api } = load();
  api.setModeSetting('full');
  const scene = new ctx.THREE.Scene();
  const mover = actorAt(api, scene, 0, 0, { mode: 'move', conditionId: 'move' });
  const roller = actorAt(api, scene, 0, 2, { mode: 'roll', conditionId: 'roll', outParam: true });
  const lunger = actorAt(api, scene, 0, 4, { mode: 'lunge', conditionId: 'lunge' });
  api.update(0);
  assert.equal(api.debugStats().emitted, 0, 'stationary actors emit nothing');
  mover.pos.x += 2; roller.pos.x += 2; lunger.pos.x += 2;
  api.update(16);
  const byCondition = api.debugStats().emittedByCondition;
  assert.equal(byCondition.move, 4, 'move mode is sparse (0.5 spacing)');
  assert.equal(byCondition.roll, 14, 'roll mode is dense (0.14 spacing)');
  assert.equal(byCondition.lunge, 11, 'lunge mode is dense (0.17 spacing)');
  assert.equal(scene.children.length, 1, 'one instanced batch per scene');
  const mesh = scene.children[0];
  assert.equal(mesh.frustumCulled, false);
  assert.equal(mesh.userData.noOutline, true, 'streaks never get generated outlines');
  assert.equal(mesh.material.depthWrite, false);
  assert.ok(mesh.geometry.instanceCount >= api.debugStats().active.streaks);
  // Teleport re-anchors instead of streaking across the jump.
  const before = api.debugStats().emitted;
  mover.pos.x += 20;
  api.update(32);
  assert.equal(api.debugStats().emitted, before, 'teleport emits nothing');
  // Expiry: life is at most 0.45s, so a 1s step clears every streak.
  api.update(1032);
  const stats = api.debugStats();
  assert.equal(stats.active.streaks, 0, 'streaks expire');
  assert.ok(stats.expired > 0);
  assert.equal(mesh.visible, false, 'empty batch hides');
  // Off clears live streaks and stops emission; back on resumes cleanly.
  roller.pos.x += 2;
  api.update(1048);
  assert.ok(api.debugStats().active.streaks > 0);
  api.setModeSetting('off');
  assert.equal(api.debugStats().active.streaks, 0, 'off clears streaks');
  roller.pos.x += 2;
  api.update(1064);
  assert.equal(api.debugStats().active.streaks, 0, 'off emits nothing');
  api.setModeSetting('full');
  roller.pos.x += 2;
  api.update(1080);
  assert.ok(api.debugStats().active.streaks > 0, 're-enabling resumes emission');
  // Reduced mode thins emission spacing.
  const reduced = load();
  const rScene = new reduced.ctx.THREE.Scene();
  const rRoller = actorAt(reduced.api, rScene, 0, 0, { mode: 'roll' });
  reduced.api.update(0);
  rRoller.pos.x += 2;
  reduced.api.update(16);
  assert.equal(reduced.api.debugStats().emitted, 8, 'reduced mode spacing is sparser');
}

// --- Weighted palette lanes, alpha sharing, buff/debuff shape -------------
{
  const { ctx, api } = load();
  api.setModeSetting('full');
  const scene = new ctx.THREE.Scene();
  const mixed = actorAt(api, scene, 0, 0, {
    mode: 'roll',
    lanes: [
      { conditionId: 'haste', color: 0xff0000, kind: 'buff', weight: 3 },
      { conditionId: 'poison', color: '#00ff00', kind: 'debuff', weight: 1 },
    ],
  });
  api.update(0);
  mixed.pos.x += 2.8; // 20 streaks per update at roll spacing.
  api.update(16);
  mixed.pos.x += 2.8;
  api.update(32);
  const byCondition = api.debugStats().emittedByCondition;
  assert.equal(byCondition.haste, 30, 'weighted lanes keep 3:1 proportions');
  assert.equal(byCondition.poison, 10, 'weighted lanes keep 3:1 proportions');
  const geometry = scene.children[0].geometry;
  const color = geometry.getAttribute('streakColor').array;
  const dir = geometry.getAttribute('streakDir').array;
  const params = geometry.getAttribute('streakParams').array;
  // First streak is the heavier lane (red buff): alpha shared 1/sqrt(lanes).
  assert.ok(Math.abs(color[3] - 0.85 / Math.SQRT2) < 1e-6, 'alpha is 1/sqrt(lanes)');
  assert.equal(color[0], 1); assert.equal(color[1], 0);
  assert.ok(dir[2] > 0.95, 'buff streaks are long');
  assert.ok(params[2] > 0, 'buff streaks rise');
  assert.ok(params[1] >= 0.25 && params[1] <= 0.45, 'life within 0.25..0.45');
  // A debuff-only actor: short, sinking, shorter-lived.
  const debuffed = actorAt(api, scene, 0, 3, {
    mode: 'roll',
    lanes: [{ conditionId: 'slow', color: 0x0000ff, kind: 'debuff', weight: 1 }],
  });
  api.update(48);
  debuffed.pos.x += 0.14;
  api.update(64);
  const slot = api.debugStats().emitted - 1;
  assert.ok(dir[slot * 4 + 2] < 0.8, 'debuff streaks are short');
  assert.ok(params[slot * 4 + 2] < 0, 'debuff streaks sink');
  assert.ok(params[slot * 4 + 1] < params[1], 'debuff streaks live shorter');
}

// --- Per-actor cap and ring overwrite -------------------------------------
{
  const { ctx, api } = load();
  api.setModeSetting('full');
  const scene = new ctx.THREE.Scene();
  const roller = actorAt(api, scene, 0, 0, { mode: 'roll' });
  api.update(0);
  for (let i = 1; i <= 3; i++) { roller.pos.x += 4.48; api.update(i * 16); }
  let stats = api.debugStats();
  assert.equal(stats.active.streaks, 96, 'per-actor cap is 96');
  assert.equal(stats.caps.perActor, 96);
  assert.equal(stats.caps.total, 768);
  assert.equal(stats.caps.maxEmitters, 12);
  roller.pos.x += 4.48;
  api.update(64);
  stats = api.debugStats();
  assert.equal(stats.active.streaks, 96, 'ring overwrite keeps the cap');
  assert.ok(stats.overwritten >= 32, 'oldest streaks are overwritten');
  assert.equal(stats.emitted, 128);
}

// --- Global cap, player reserve, governor shedding NPC first --------------
{
  const { ctx, api } = load();
  api.setModeSetting('full');
  const scene = new ctx.THREE.Scene();
  const player = actorAt(api, scene, 0, 0, { mode: 'roll', isPlayer: true, conditionId: 'player' });
  const npcs = [];
  for (let i = 0; i < 11; i++) {
    npcs.push(actorAt(api, scene, i * 0.1, 1 + i * 0.1, { mode: 'roll', conditionId: 'npc' + i }));
  }
  api.update(0);
  for (let step = 1; step <= 3; step++) {
    for (const npc of npcs) npc.pos.x += 4.48;
    api.update(step * 16);
  }
  let stats = api.debugStats();
  assert.equal(stats.active.npcStreaks, 672, 'NPC budget leaves the player reserve');
  assert.equal(stats.caps.playerReserve, 96);
  assert.ok(stats.shed > 0, 'excess NPC emission is shed');
  for (let step = 4; step <= 6; step++) {
    player.pos.x += 4.48;
    api.update(step * 16);
  }
  stats = api.debugStats();
  assert.equal(stats.active.playerStreaks, 96, 'player reserve is always available');
  assert.equal(stats.active.streaks, 768, 'global cap is 768');
  const shedBefore = stats.shed;
  for (const npc of npcs) npc.pos.x += 4.48;
  api.update(112);
  stats = api.debugStats();
  assert.ok(stats.shed > shedBefore, 'NPCs shed at the global cap');
  assert.equal(stats.active.playerStreaks, 96, 'NPCs never overwrite the player');
  assert.ok(stats.active.streaks <= 768);
  // Governor: halving quality sheds NPCs immediately, player untouched.
  api.setQualityScale(0.5);
  stats = api.debugStats();
  assert.equal(stats.caps.effectiveTotal, 384);
  assert.equal(stats.caps.npcTotal, 288);
  assert.equal(stats.caps.perActorNpc, 48);
  assert.equal(stats.caps.perActorPlayer, 96, 'player per-actor cap sheds last');
  assert.ok(stats.active.npcStreaks <= 288, 'NPC streaks pruned to the new budget');
  assert.equal(stats.active.playerStreaks, 96, 'player streaks survive governor pressure');
  api.setQualityScale(0);
  stats = api.debugStats();
  assert.equal(stats.active.streaks, 0, 'quality 0 sheds everything');
  assert.equal(api.setQualityScale(NaN), 0, 'invalid quality scale ignored');
  assert.equal(api.setQualityScale(2), 1, 'quality scale clamps to 1');
}

// --- Nearest selection actually gates emission ----------------------------
{
  const { ctx, api } = load();
  api.setModeSetting('full');
  const scene = new ctx.THREE.Scene();
  actorAt(api, scene, 0, 0, { isPlayer: true, conditionId: 'player' });
  const npcs = [];
  for (let d = 14; d >= 1; d--) npcs.push(actorAt(api, scene, d, 0, { conditionId: 'npc' + d }));
  api.update(0);
  for (const npc of npcs) npc.pos.z += 1;
  api.update(16);
  const byCondition = api.debugStats().emittedByCondition;
  assert.ok(byCondition.npc1 > 0 && byCondition.npc11 > 0, 'nearest NPCs emit');
  assert.equal(byCondition.npc12 || 0, 0, '12th-nearest NPC is beyond the emitter cap');
  assert.equal(byCondition.npc14 || 0, 0, 'farthest NPC does not emit');
  assert.equal(api.debugStats().active.selectedEmitters, 12, 'at most 12 emitters');
  api.setModeSetting('reduced');
  api.update(200);
  assert.equal(api.debugStats().active.selectedEmitters, 8, 'reduced mode selects 8 emitters');
}

// --- Distance and frustum culling -----------------------------------------
{
  const { ctx, api } = load();
  api.setModeSetting('full');
  const scene = new ctx.THREE.Scene();
  actorAt(api, scene, 0, 0, { isPlayer: true, conditionId: 'player' });
  const far = actorAt(api, scene, 40, 0, { mode: 'roll', conditionId: 'far' });
  api.update(0);
  far.pos.x += 2;
  api.update(16);
  assert.equal(api.debugStats().emittedByCondition.far || 0, 0,
    'NPCs beyond cull distance from the player do not emit');
  assert.equal(api.debugStats().active.culledEmitters, 1);
  // Frustum: camera at origin looking down -z, NPC off-screen but near.
  const frustum = load();
  frustum.api.setModeSetting('full');
  const fScene = new frustum.ctx.THREE.Scene();
  actorAt(frustum.api, fScene, 0, 0, { isPlayer: true, conditionId: 'player' });
  const offScreen = actorAt(frustum.api, fScene, 20, -5, { mode: 'roll', conditionId: 'off' });
  const onScreen = actorAt(frustum.api, fScene, 1, -5, { mode: 'roll', conditionId: 'on' });
  const proj = new Array(16).fill(0);
  proj[0] = 1; proj[5] = 1; proj[10] = 1; proj[11] = -1; // w = -z
  const view = new Array(16).fill(0);
  view[0] = view[5] = view[10] = view[15] = 1;
  const camera = {
    position: { x: 0, y: 0, z: 0 },
    projectionMatrix: { elements: proj },
    matrixWorldInverse: { elements: view },
  };
  frustum.api.update(0, camera);
  offScreen.pos.x += 2; onScreen.pos.x += 2;
  frustum.api.update(16, camera);
  const byCondition = frustum.api.debugStats().emittedByCondition;
  assert.equal(byCondition.off || 0, 0, 'off-frustum NPC does not emit');
  assert.ok(byCondition.on > 0, 'on-frustum NPC emits');
}

// --- Registration lifecycle: re-register, unregister, batch pooling -------
{
  const { ctx, api } = load();
  api.setModeSetting('full');
  const scene = new ctx.THREE.Scene();
  const otherScene = new ctx.THREE.Scene();
  const entry = actorAt(api, scene, 0, 0, { mode: 'move', conditionId: 'a' });
  const again = api.register(entry.actor, {
    scene, mode: 'roll',
    lanes: [{ conditionId: 'b', color: 0x00ff00, kind: 'buff', weight: 1 }],
  });
  assert.equal(again, entry.token, 're-register returns the same token');
  assert.equal(api.debugStats().active.emitters, 1, 're-register updates in place');
  const other = actorAt(api, otherScene, 0, 0, { mode: 'roll', conditionId: 'c' });
  api.update(0);
  entry.pos.x += 1.4; other.pos.x += 1.4;
  api.update(16);
  assert.equal(scene.children.length, 1);
  assert.equal(otherScene.children.length, 1, 'one batch per occupied scene');
  assert.ok(api.debugStats().emittedByCondition.b > 0, 'updated lanes/mode apply');
  assert.equal(api.unregister(entry.actor), true, 'unregister by actor');
  assert.equal(api.unregister(other.token), true, 'unregister by token');
  assert.equal(api.unregister(other.token), false, 'double unregister is a no-op');
  api.update(2000); // Let streaks expire with no emitters left.
  const stats = api.debugStats();
  assert.equal(stats.active.streaks, 0);
  assert.equal(stats.active.batches, 0, 'empty batches are released');
  assert.ok(stats.active.pooledBatches >= 1, 'released batches are pooled');
  assert.equal(scene.children.length, 0);
  assert.equal(otherScene.children.length, 0);
  // Intensity 0 and empty lanes never emit but still register.
  const idle = actorAt(api, scene, 0, 0, { mode: 'roll', intensity: 0 });
  const lanless = actorAt(api, scene, 0, 2, { mode: 'roll', lanes: [] });
  api.update(2016);
  idle.pos.x += 2; lanless.pos.x += 2;
  api.update(2032);
  assert.equal(api.debugStats().active.streaks, 0);
}

// --- Scheduler / RenderHooks integration ----------------------------------
{
  const { ctx, api, scheduler, hooks } = load();
  assert.equal(scheduler.registrations.length, 1, 'self-registers with the scheduler');
  assert.equal(scheduler.registrations[0].opts.phase, 'pre-render');
  assert.equal(scheduler.enabled.get('movement-streak-renderer'), false,
    'scheduler subscription disabled while inactive');
  assert.equal(hooks.registrations.length, 1, 'self-registers a render hook');
  assert.equal(hooks.registrations[0].scope, 'frame');
  assert.equal(hooks.enabled.get('movement-streak-renderer'), false,
    'render hook disabled while inactive');
  api.setModeSetting('full');
  const scene = new ctx.THREE.Scene();
  const entry = actorAt(api, scene, 0, 0, { mode: 'roll' });
  assert.equal(scheduler.enabled.get('movement-streak-renderer'), true,
    'scheduler subscription enabled while active');
  assert.equal(hooks.enabled.get('movement-streak-renderer'), true);
  // With a scheduler present the hook only captures the camera.
  entry.pos.x += 1.4;
  hooks.registrations[0].before({ camera: { position: { x: 0, y: 0, z: 0 } } });
  assert.equal(api.debugStats().emitted, 0, 'hook does not double-drive with scheduler');
  scheduler.registrations[0].callback({ timestamp: 16 });
  assert.ok(api.debugStats().emitted > 0, 'scheduler callback drives emission');
  api.unregister(entry.token);
  scheduler.registrations[0].callback({ timestamp: 2000 });
  assert.equal(scheduler.enabled.get('movement-streak-renderer'), false,
    'scheduler subscription disabled again once streaks expire');
  // Without a scheduler, the render hook is the fallback driver.
  const now = { value: 0 };
  const fallback = load({ scheduler: false, now });
  fallback.api.setModeSetting('full');
  const fScene = new fallback.ctx.THREE.Scene();
  const fEntry = actorAt(fallback.api, fScene, 0, 0, { mode: 'roll' });
  fEntry.pos.x += 1.4;
  now.value = 16;
  fallback.hooks.registrations[0].before({ camera: { position: { x: 0, y: 0, z: 0 } } });
  assert.ok(fallback.api.debugStats().emitted > 0, 'hook drives emission without a scheduler');
  assert.equal(fallback.api.debugStats().schedulerRegistered, false);
  assert.equal(fallback.api.debugStats().renderHookRegistered, true);
}

// --- Dual materials: GLSL injection and TSL node graph --------------------
{
  const glsl = load({ nodeMaterials: false });
  glsl.api.setModeSetting('full');
  const gScene = new glsl.ctx.THREE.Scene();
  const gEntry = actorAt(glsl.api, gScene, 0, 0, { mode: 'roll' });
  glsl.api.update(0);
  gEntry.pos.x += 1;
  glsl.api.update(16);
  const gMesh = gScene.children[0];
  assert.equal(gMesh.material.isNodeMaterial, undefined);
  const shader = {
    uniforms: {},
    vertexShader: '#include <begin_vertex>',
    fragmentShader: '#include <color_fragment>',
  };
  gMesh.material.onBeforeCompile(shader);
  assert.ok(shader.vertexShader.includes('streakClock'), 'GLSL path injects the clock uniform');
  assert.ok(shader.vertexShader.includes('streakOrigin'));
  assert.ok(shader.fragmentShader.includes('vStreakAlpha'));
  assert.equal(gMesh.material.customProgramCacheKey(), 'hobunji-movement-streaks-v2');
  assert.equal(glsl.api.debugStats().backends.join(','), 'GLSL');

  const tsl = load({ nodeMaterials: true });
  tsl.api.setModeSetting('full');
  const tScene = new tsl.ctx.THREE.Scene();
  const tEntry = actorAt(tsl.api, tScene, 0, 0, { mode: 'roll' });
  tsl.api.update(0);
  tEntry.pos.x += 1;
  tsl.api.update(16);
  const tMesh = tScene.children[0];
  assert.equal(tMesh.material.isNodeMaterial, true, 'TSL path builds a node material');
  assert.ok(tMesh.material.positionNode && tMesh.material.opacityNode && tMesh.material.colorNode);
  assert.equal(tsl.api.debugStats().backends.join(','), 'TSL');
}


// --- Audit regressions: fragment edge fade (alpha was 0 at every vertex),
// grouped-actor scratch, update ranges, high-water shrink, NaN guard -----
{
  // GLSL: edge term evaluated in the fragment shader from vStreakLocal.
  const glsl = load({ nodeMaterials: false });
  glsl.api.setModeSetting('full');
  const gScene = new glsl.ctx.THREE.Scene();
  const gEntry = actorAt(glsl.api, gScene, 0, 0, { mode: 'roll' });
  glsl.api.update(0); gEntry.pos.x += 1; glsl.api.update(16);
  const shader = { uniforms: {}, vertexShader: '#include <begin_vertex>', fragmentShader: '#include <color_fragment>' };
  gScene.children[0].material.onBeforeCompile(shader);
  assert.ok(shader.vertexShader.includes('vStreakLocal = position.xy'), 'local position rides the varying');
  assert.ok(!/vStreakAlpha =[^;]*streakEdge/.test(shader.vertexShader),
    'vertex alpha carries no edge term (it is 0 at all four vertices)');
  assert.ok(shader.fragmentShader.includes('vStreakLocal * 2.0'), 'edge fade computed per fragment');
  // Pixel check of the fragment formula: centre pixel is opaque-ish,
  // quad corner is fully faded, mid-edge is partial.
  const edgeAt = (x, y) => Math.max(0, 1 - (2 * x) ** 2) * Math.max(0, 1 - (2 * y) ** 2);
  assert.equal(edgeAt(0, 0), 1, 'centre pixel alpha is not zero');
  assert.equal(edgeAt(0.5, 0.5), 0, 'corner pixel fades out');
  assert.ok(edgeAt(0.25, 0) > 0 && edgeAt(0.25, 0) < 1, 'mid-quad pixel is partial');
  // Upload range covers only written slots, not the whole 768-slot buffer.
  const originAttr = gScene.children[0].geometry.getAttribute('streakOrigin');
  assert.ok(originAttr.updateRange.count > 0 && originAttr.updateRange.count < 768 * 3,
    'buffer upload uses a bounded updateRange');
  // High-water shrink: after expiry the drawn prefix collapses.
  glsl.api.update(2000);
  assert.equal(gScene.children[0].geometry.instanceCount, 0, 'instanceCount shrinks past dead tail slots');
  assert.equal(gScene.children[0].visible, false);

  // TSL: opacity = varying(baseAlpha) * edge(varying(local)) — the edge
  // multiplication sits OUTSIDE the per-vertex varying.
  const tsl = load({ nodeMaterials: true });
  tsl.api.setModeSetting('full');
  const tScene = new tsl.ctx.THREE.Scene();
  const tEntry = actorAt(tsl.api, tScene, 0, 0, { mode: 'roll' });
  tsl.api.update(0); tEntry.pos.x += 1; tsl.api.update(16);
  const opacity = tScene.children[0].material.opacityNode;
  const treeHas = (node, op) => !!node && (node.op === op
    || (node.children || []).some(child => treeHas(child, op)));
  assert.equal(opacity.op, 'mul', 'TSL opacity multiplies base alpha by fragment edge');
  assert.equal(opacity.children[0].op, 'varying:', 'base alpha rides a varying');
  assert.ok(treeHas(opacity.children[1], 'varying:vStreakLocal'),
    'edge term reads the local-position varying in the fragment stage');
  assert.ok(!treeHas(opacity.children[0], 'varying:vStreakLocal'),
    'edge term is not baked into the per-vertex alpha varying');
}
{
  // Grouped actor: getWorldPosition(out) needs a Vector3-like scratch.
  const { ctx, api } = load();
  api.setModeSetting('full');
  const scene = new ctx.THREE.Scene();
  const groupPos = { x: 0, y: 1, z: 0 };
  const group = {
    getWorldPosition(out) {
      if (typeof out.setFromMatrixPosition !== 'function') {
        throw new TypeError('out.setFromMatrixPosition is not a function');
      }
      const e = new Array(16).fill(0);
      e[12] = groupPos.x; e[13] = groupPos.y; e[14] = groupPos.z;
      return out.setFromMatrixPosition({ elements: e });
    },
  };
  const actor = { avatarRef: { group } };
  api.register(actor, {
    scene, mode: 'roll', isPlayer: true,
    getPosition: out => group.getWorldPosition(out),
    lanes: [{ conditionId: 'grouped', color: 0xff0000, kind: 'buff', weight: 1 }],
  });
  api.update(0);
  groupPos.x += 1.4;
  api.update(16);
  assert.ok(api.debugStats().emittedByCondition.grouped > 0, 'grouped actor emits');
  assert.equal(api.debugStats().errors, 0, 'no swallowed getWorldPosition throw');
  // NaN position (cliff interaction): no emission, no buffer poisoning,
  // and emission resumes when the position is finite again.
  const before = api.debugStats().emitted;
  groupPos.x = NaN;
  api.update(32);
  assert.equal(api.debugStats().emitted, before, 'NaN actor position emits nothing');
  groupPos.x = 2.8;
  api.update(48); // Re-anchor after the invalid sample.
  groupPos.x = 4.2;
  api.update(64);
  assert.ok(api.debugStats().emitted > before, 'emission resumes after NaN clears');
  // Governor reserve: quality 0.35 keeps the player per-actor budget whole.
  api.setQualityScale(0.35);
  assert.equal(api.debugStats().caps.perActorPlayer, 96, 'governor sheds NPCs before the player reserve');
  assert.ok(api.debugStats().caps.npcTotal < api.debugStats().caps.effectiveTotal);
}

console.log('Movement streaks: caps/ring, weighted lanes, NPC-first shedding, settings, distance emission, selection/culling, scheduler/hook and dual materials passed.');
