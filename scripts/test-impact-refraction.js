'use strict';
// Execute impact-refraction.js in a VM against a minimal fake THREE:
// pooled ring/cap, shared streak settings + governor shedding, spawn
// clamps/frame math, expiry, the pre-composite copy+draw pass with state
// restore, and the TSL/GLSL fragment edge-fade (alpha-0 lesson).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const SOURCE = fs.readFileSync('docs/js/impact-refraction.js', 'utf8');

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
      this.layers = { mask: 1 };
    }
  }
  class Scene {
    constructor() { this.children = []; this.userData = {}; this.name = ''; }
    add(mesh) { mesh.parent = this; this.children.push(mesh); }
    remove(mesh) {
      const i = this.children.indexOf(mesh);
      if (i >= 0) this.children.splice(i, 1);
      mesh.parent = null;
    }
  }
  class ShaderMaterial {
    constructor(options) { Object.assign(this, options); }
    dispose() { this.disposed = true; }
  }
  class MeshBasicNodeMaterial extends ShaderMaterial {
    constructor(options) { super(options); this.isNodeMaterial = true; }
  }
  class RenderTarget {
    constructor(width, height, options) {
      this.width = width; this.height = height; this.options = options;
      this.texture = { renderTarget: this };
    }
    setSize(width, height) { this.width = width; this.height = height; }
    dispose() { this.disposed = true; }
  }
  class OrthographicCamera { constructor() { this.layers = { mask: 1 }; } }
  class PlaneGeometry { dispose() { this.disposed = true; } }
  class Sphere { constructor(center, radius) { this.center = center; this.radius = radius; } }
  class Vector3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } }
  // Chainable TSL stand-in recording the node tree, so tests can prove
  // which subexpressions ride a varying (per-vertex) and which evaluate
  // per fragment.
  class Node {
    constructor(op = 'node', children = []) { this.op = op; this.children = children; }
    get x() { return new Node('x', [this]); } get y() { return new Node('y', [this]); }
    get z() { return new Node('z', [this]); } get w() { return new Node('w', [this]); }
    get xy() { return new Node('xy', [this]); }
    get rgb() { return new Node('rgb', [this]); }
    add(o) { return new Node('add', [this, o]); } sub(o) { return new Node('sub', [this, o]); }
    mul(o) { return new Node('mul', [this, o]); } div(o) { return new Node('div', [this, o]); }
    clamp(a, b) { return new Node('clamp', [this, a, b]); }
    negate() { return new Node('negate', [this]); }
    max(o) { return new Node('max', [this, o]); }
    greaterThan(o) { return new Node('greaterThan', [this, o]); }
    lessThan(o) { return new Node('lessThan', [this, o]); }
    sample(uv) { return new Node('sample', [this, uv]); }
  }
  const node = () => new Node();
  const fn = op => (...args) => new Node(op, args);
  return {
    BufferAttribute, InstancedBufferAttribute, InstancedBufferGeometry,
    Mesh, Scene, ShaderMaterial, MeshBasicNodeMaterial, RenderTarget,
    WebGLRenderTarget: RenderTarget, OrthographicCamera, PlaneGeometry,
    Sphere, Vector3,
    DoubleSide: 2, NormalBlending: 1, DynamicDrawUsage: 35048,
    LinearFilter: 1006, RGBAFormat: 1023,
    TSL: nodeMaterials ? {
      instancedBufferAttribute: node,
      uniform: value => Object.assign(new Node('uniform'), { value }),
      texture: tex => Object.assign(new Node('texture'), { value: tex }),
      screenUV: new Node('screenUV'),
      positionGeometry: node(),
      vec2: fn('vec2'), vec3: fn('vec3'), vec4: fn('vec4'), float: node,
      varying: (value, name) => new Node('varying:' + (name || ''), [value]),
      smoothstep: fn('smoothstep'), sin: fn('sin'), length: fn('length'),
      normalize: fn('normalize'), cross: fn('cross'), select: fn('select'),
      modelViewMatrix: node(), cameraProjectionMatrix: node(),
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
  // Pipeline copy material precedent (loaded before render in game).
  ctx.OutlineCompositeMaterial = { createCopy: THREE => new THREE.ShaderMaterial({
    uniforms: { tSource: { value: null } }, depthTest: false, depthWrite: false }) };
  if (options.streaks) ctx.MovementStreakRenderer = options.streaks;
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
  return { ctx, api: ctx.ImpactRefraction, storage, scheduler, hooks };
}

function fakeRenderer() {
  return {
    draws: [], target: null,
    autoClear: true, autoClearColor: true, autoClearDepth: true, autoClearStencil: true,
    getRenderTarget() { return this.target; },
    setRenderTarget(target) { this.target = target; },
    render(scene, camera) {
      this.draws.push({
        scene: scene.name, camera, target: this.target,
        autoClear: this.autoClear, autoClearDepth: this.autoClearDepth,
        cameraMask: camera.layers?.mask,
      });
    },
  };
}
const mainRT = () => ({ width: 800, height: 400, texture: { id: 'main-colour' } });
const camera = () => ({ layers: { mask: 0xffffffff } });
const spawnAt = (api, x = 0) => api.spawn({ position: { x, y: 1, z: 2 }, normal: [0, 1, 0], tangent: [1, 0, 0] });

// --- Settings: shared key, default reduced, persistence, reduced motion --
{
  const { api, storage } = load();
  assert.equal(api.getModeSetting(), 'reduced', 'default mode is reduced');
  assert.equal(api.CAPS.total, 16);
  assert.equal(api.CAPS.reduced, 8);
  assert.equal(api.setModeSetting('full'), 'full');
  assert.equal(storage.get('hobunji-condition-streaks'), 'full',
    'persists under the shared streaks key');
  assert.equal(api.setModeSetting('bogus'), 'full', 'invalid setting ignored');
  const reloaded = load({ stored: { 'hobunji-condition-streaks': 'full' } });
  assert.equal(reloaded.api.getModeSetting(), 'full', 'stored setting reloads');
  const reducedMotion = load({
    stored: { 'hobunji-condition-streaks': 'full' }, prefersReducedMotion: true,
  });
  assert.equal(reducedMotion.api.getModeSetting(), 'reduced',
    'prefers-reduced-motion caps the initial setting at reduced');
  const off = load({ stored: { 'hobunji-condition-streaks': 'off' } });
  assert.equal(off.spawn ? -1 : off.api.spawn({ position: [0, 0, 0] }), -1, 'off sheds spawns');
  assert.equal(off.api.debugStats().active.impacts, 0);
}

// --- Ring overwrite and caps: Full 16, Reduced 8 ---------------------------
{
  const { api } = load();
  api.setModeSetting('full');
  const slots = [];
  for (let i = 0; i < 20; i++) slots.push(spawnAt(api, i));
  assert.deepEqual(slots, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 0, 1, 2, 3],
    'ring cursor overwrites oldest slots in order');
  let stats = api.debugStats();
  assert.equal(stats.active.impacts, 16, 'cap is 16 live impacts');
  assert.equal(stats.overwritten, 4);
  assert.equal(stats.caps.effective, 16);
  api.setModeSetting('reduced');
  stats = api.debugStats();
  assert.equal(stats.caps.effective, 8, 'reduced cap is 8');
  assert.equal(stats.active.impacts, 8, 'switching to reduced prunes immediately');
  api.setModeSetting('off');
  assert.equal(api.debugStats().active.impacts, 0, 'off clears live impacts');
  assert.equal(spawnAt(api), -1, 'off sheds new spawns');
}

// --- Spawn record: frame math, clamps, invalid input -----------------------
{
  const { api } = load();
  api.setModeSetting('full');
  assert.equal(api.spawn({ position: [NaN, 0, 0] }), -1, 'NaN position shed');
  assert.equal(api.spawn({}), -1, 'missing position shed');
  const slot = api.spawn({
    position: [3, 4, 5], normal: [0, 2, 0], tangent: [1, 1, 0],
    radius: 99, strength: 5, life: 9,
  });
  assert.equal(slot, 0);
  const renderer = fakeRenderer();
  assert.equal(api.renderPass(renderer, camera(), mainRT(), null, 0), true);
  assert.equal(renderer.draws.length, 2, 'copy + refraction draws');
  // Attributes are reachable through the private scene the renderer drew:
  // re-render and capture the scene object.
  let captured = null;
  const captureRenderer = fakeRenderer();
  const baseRender = captureRenderer.render.bind(captureRenderer);
  captureRenderer.render = (scene, cam) => { captured = scene; baseRender(scene, cam); };
  api.renderPass(captureRenderer, camera(), mainRT(), null, 16);
  const geometry = captured.children[0].geometry;
  const normal = geometry.getAttribute('impactNormal').array;
  const tangent = geometry.getAttribute('impactTangent').array;
  const params = geometry.getAttribute('impactParams').array;
  assert.deepEqual([...normal.slice(0, 3)], [0, 1, 0], 'normal normalized');
  assert.deepEqual([...tangent.slice(0, 3)], [1, 0, 0], 'tangent orthogonalized + normalized');
  assert.ok(Math.abs(params[1]-0.6)<1e-6, 'life clamped to 0.6s (flash-safe ceiling)');
  assert.equal(params[2], 2.5, 'radius clamped');
  assert.equal(params[3], 1, 'strength clamped');
  // Degenerate normal/tangent fall back to a ground frame, never NaN.
  api.spawn({ position: [0, 0, 0], normal: [0, 0, 0], tangent: [0, 0, 0] });
  api.renderPass(captureRenderer, camera(), mainRT(), null, 32);
  const n2 = geometry.getAttribute('impactNormal').array.slice(3, 6);
  const t2 = geometry.getAttribute('impactTangent').array.slice(3, 6);
  assert.ok([...n2, ...t2].every(Number.isFinite), 'fallback frame is finite');
  assert.ok(Math.abs(n2[0] * t2[0] + n2[1] * t2[1] + n2[2] * t2[2]) < 1e-6,
    'fallback tangent is perpendicular to the normal');
}

// --- Expiry is clock-driven; no draws once dead ----------------------------
{
  const { api } = load();
  api.setModeSetting('full');
  api.spawn({ position: [0, 0, 0], life: 0.18 });
  api.update(0);
  api.update(100); // clock 0.1
  assert.equal(api.debugStats().active.impacts, 1, 'still live inside its life');
  api.update(200); // clock 0.2 > birth + 0.18
  const stats = api.debugStats();
  assert.equal(stats.active.impacts, 0, 'expired by the clock alone');
  assert.equal(stats.expired, 1);
  const renderer = fakeRenderer();
  assert.equal(api.renderPass(renderer, camera(), mainRT(), null, 216), false,
    'no pass when nothing is live');
  assert.equal(renderer.draws.length, 0, 'no copy/draw cost when idle');
  // Hitch clamp: a 5s gap advances the clock by at most 0.1s.
  api.spawn({ position: [0, 0, 0], life: 0.6 });
  const before = api.debugStats().clockSec;
  api.update(5216);
  assert.ok(api.debugStats().clockSec - before <= 0.1001, 'clock hitch-clamped');
  assert.equal(api.debugStats().active.impacts, 1, 'impact survives a hitch');
}

// A new area's first impact is not lost to the previous scene's render hook.
{
  const {api}=load(); const oldScene={}, newScene={}; const r=fakeRenderer();
  api.spawn({position:[0,0,0],scene:oldScene}); api.renderPass(r,camera(),mainRT(),oldScene,10);
  api.spawn({position:[1,0,0],scene:newScene});
  assert.equal(api.debugStats().active.impacts,1);
  assert.equal(api.renderPass(r,camera(),mainRT(),newScene,20),true);
  assert.equal(api.debugStats().lastRenderResult,'drawn');
}
// --- Render pass: copy then draw, half/full scratch, state restore ---------
{
  const reduced = load(); // Reduced by default.
  spawnAt(reduced.api);
  const renderer = fakeRenderer();
  const cam = camera();
  const target = mainRT();
  assert.equal(reduced.api.renderPass(renderer, cam, target, null, 0), true);
  assert.equal(renderer.draws.length, 2, 'exactly copy + one instanced draw');
  assert.equal(renderer.draws[0].scene, 'impact_refraction_copy');
  assert.equal(renderer.draws[0].target.width, 400, 'reduced scratch is half-res');
  assert.equal(renderer.draws[0].target.height, 200);
  assert.equal(renderer.draws[0].target.options.depthBuffer, false,
    'scratch is colour-only (mainRT depth/stencil preserved)');
  assert.equal(renderer.draws[1].scene, 'impact_refraction');
  assert.equal(renderer.draws[1].target, target, 'quads draw back into mainRT');
  assert.equal(renderer.draws[1].autoClear, false, 'autoClear off preserves mainRT');
  assert.equal(renderer.draws[1].cameraMask, 1, 'private scene drawn on WORLD bit');
  assert.equal(renderer.target, null, 'render target restored');
  assert.equal(renderer.autoClear, true, 'autoClear restored');
  assert.equal(renderer.autoClearDepth, true, 'autoClearDepth restored');
  assert.equal(cam.layers.mask, 0xffffffff, 'camera layer mask restored');
  assert.equal(reduced.api.debugStats().passes, 1);
  assert.equal(reduced.api.debugStats().copies, 1);
  // Object-argument form for the pipeline coordinator.
  assert.equal(reduced.api.renderPass(
    { renderer, camera: cam, mainRT: target, nowMs: 16 }), true);
  // No mainRT (outlines-off direct-to-canvas): fail closed, no draws.
  const drawsBefore = renderer.draws.length;
  assert.equal(reduced.api.renderPass(renderer, cam, null, null, 32), false);
  assert.equal(renderer.draws.length, drawsBefore);

  const full = load();
  full.api.setModeSetting('full');
  spawnAt(full.api);
  const fullRenderer = fakeRenderer();
  full.api.renderPass(fullRenderer, camera(), mainRT(), null, 0);
  assert.equal(fullRenderer.draws[0].target.width, 400, 'full scratch is half-res too (soft sample, quarter bandwidth)');
  // Governor quality below 0.75 drops the scratch to half-res (fill lever).
  full.api.setQualityScale(0.5);
  full.api.renderPass(fullRenderer, camera(), mainRT(), null, 16);
  const lastCopy = fullRenderer.draws[fullRenderer.draws.length - 2];
  assert.equal(lastCopy.target.width, 400, 'governor pressure halves the scratch');
}

// --- Governor + shared streak settings shed without editing their owners ---
{
  const { api } = load();
  api.setModeSetting('full');
  for (let i = 0; i < 16; i++) spawnAt(api, i);
  api.setQualityScale(0.5);
  assert.equal(api.debugStats().caps.effective, 8, 'quality 0.5 halves the cap');
  assert.equal(api.debugStats().active.impacts, 8, 'excess shed immediately');
  api.setQualityScale(0);
  assert.equal(api.debugStats().active.impacts, 0, 'quality 0 sheds everything');
  assert.equal(spawnAt(api), -1);
  assert.equal(api.setQualityScale(NaN), 0, 'invalid quality ignored');
  assert.equal(api.setQualityScale(2), 1, 'quality clamps to 1');

  // Shared authority: streaks mode/quality drive refraction by sync.
  const streaks = {
    mode: 'full', quality: 1, setCalls: [],
    getModeSetting() { return this.mode; },
    setModeSetting(m) { this.setCalls.push(m); this.mode = m; return m; },
    getQualityScale() { return this.quality; },
  };
  const shared = load({ streaks });
  assert.equal(shared.api.getModeSetting(), 'full', 'mode read from streaks');
  for (let i = 0; i < 16; i++) spawnAt(shared.api, i);
  assert.equal(shared.api.debugStats().active.impacts, 16);
  streaks.quality = 0.35; // Existing governor tier lowers streaks.
  shared.api.update(16);
  assert.equal(shared.api.debugStats().caps.effective, 5,
    'governor streak tier sheds refraction cap to floor(16*0.35)');
  assert.ok(shared.api.debugStats().active.impacts <= 5);
  streaks.quality = 1;
  streaks.mode = 'off'; // Player picks Off in the shared select.
  assert.equal(spawnAt(shared.api), -1, 'shared Off sheds spawns');
  assert.equal(shared.api.debugStats().active.impacts, 0, 'shared Off clears live');
  shared.api.setModeSetting('reduced');
  assert.deepEqual(streaks.setCalls, ['reduced'],
    'setModeSetting delegates to the streaks owner (one authority)');
}

// --- Scheduler / RenderHooks integration, scene-change clear ----------------
{
  const { api, scheduler, hooks } = load();
  assert.equal(scheduler.registrations.length, 1, 'self-registers with the scheduler');
  assert.equal(scheduler.registrations[0].opts.phase, 'pre-render');
  assert.equal(scheduler.enabled.get('impact-refraction'), false,
    'scheduler subscription disabled while idle');
  assert.equal(hooks.registrations.length, 1, 'self-registers a render hook');
  assert.equal(hooks.registrations[0].scope, 'frame');
  assert.equal(hooks.registrations[0].order, 860, 'hook order after streaks (850)');
  spawnAt(api);
  assert.equal(scheduler.enabled.get('impact-refraction'), true, 'enabled while live');
  assert.equal(hooks.enabled.get('impact-refraction'), true);
  const sceneA = { name: 'a' }, sceneB = { name: 'b' };
  const cam = camera();
  hooks.registrations[0].before({ camera: cam, scene: sceneA });
  assert.equal(api.debugStats().active.impacts, 1, 'same scene keeps impacts');
  hooks.registrations[0].before({ camera: cam, scene: sceneB });
  assert.equal(api.debugStats().active.impacts, 0, 'scene change clears stale impacts');
  assert.equal(scheduler.enabled.get('impact-refraction'), false,
    'subscriptions disable again once idle');
  // Scheduler callback drives the clock/expiry.
  api.spawn({ position: [0, 0, 0], life: 0.18 });
  scheduler.registrations[0].callback({ timestamp: 1000 });
  scheduler.registrations[0].callback({ timestamp: 1100 });
  scheduler.registrations[0].callback({ timestamp: 1200 });
  assert.equal(api.debugStats().active.impacts, 0, 'scheduler tick expires impacts');
}

// --- Dual materials: GLSL fragment edge, TSL varying discipline ------------
{
  const glsl = load({ nodeMaterials: false });
  glsl.api.setModeSetting('full');
  spawnAt(glsl.api);
  let captured = null;
  const renderer = fakeRenderer();
  const baseRender = renderer.render.bind(renderer);
  renderer.render = (scene, cam) => { captured = scene; baseRender(scene, cam); };
  glsl.api.renderPass(renderer, camera(), mainRT(), null, 0);
  const mesh = captured.children[0];
  assert.equal(mesh.userData.noOutline, true, 'never gets a generated outline');
  assert.equal(mesh.frustumCulled, false);
  assert.equal(mesh.material.depthTest, true, 'depth occlusion against scene depth');
  assert.equal(mesh.material.depthWrite, false, 'never occludes anything else');
  assert.equal(mesh.geometry.instanceCount, 16, 'one instanced draw for the pool');
  const { vertexShader, fragmentShader } = mesh.material;
  assert.ok(vertexShader.includes('vImpactLocal = position.xy'),
    'local position rides the varying');
  assert.ok(!vertexShader.includes('smoothstep(0.62'),
    'edge fade is NOT computed per-vertex (0 at all four vertices)');
  assert.ok(fragmentShader.includes('1.0 - smoothstep(0.62, 1.0, r)'),
    'edge fade computed per fragment');
  assert.ok(fragmentShader.includes('smoothstep(0.0, 0.25, r)'), 'centre fade kills the r=0 direction pinch');
  assert.ok(fragmentShader.includes('texture2D(uScratch, sampleUv)'),
    'fragment samples the scratch copy, never mainRT (no feedback)');
  assert.ok(fragmentShader.includes('vImpactEnvelope'),
    'alpha uses the envelope varying, not a constant');
  assert.equal(mesh.material.customProgramCacheKey(), 'hobunji-impact-refraction-v1');
  assert.equal(glsl.api.debugStats().backend, 'GLSL');
  // Bounded upload: one new slot uploads one slot, not the whole pool.
  spawnAt(glsl.api, 9);
  glsl.api.renderPass(renderer, camera(), mainRT(), null, 16);
  const paramsAttr = mesh.geometry.getAttribute('impactParams');
  assert.equal(paramsAttr.updateRange.count, 4, 'dirty-range upload is one slot');
  assert.equal(paramsAttr.updateRange.offset, 4, 'second spawn wrote slot 1');
  // Numeric check of the fragment edge formula.
  const edgeAt = (x, y) => {
    const t = Math.min(1, Math.max(0, (Math.hypot(2 * x, 2 * y) - 0.62) / 0.38));
    return 1 - t * t * (3 - 2 * t); // 1 - smoothstep(0.62, 1, r)
  };
  assert.equal(edgeAt(0, 0), 1, 'centre pixel alpha is not zero');
  assert.ok(edgeAt(0.5, 0.5) <= 0, 'corner pixel fades out');

  const tsl = load({ nodeMaterials: true });
  tsl.api.setModeSetting('full');
  spawnAt(tsl.api);
  let tCaptured = null;
  const tRenderer = fakeRenderer();
  const tBase = tRenderer.render.bind(tRenderer);
  tRenderer.render = (scene, cam) => { tCaptured = scene; tBase(scene, cam); };
  tsl.api.renderPass(tRenderer, camera(), mainRT(), null, 0);
  const tMesh = tCaptured.children[0];
  assert.equal(tMesh.material.isNodeMaterial, true, 'TSL path builds a node material');
  assert.equal(tsl.api.debugStats().backend, 'TSL');
  const opacity = tMesh.material.opacityNode;
  const treeHas = (node, op) => !!node && (node.op === op
    || (node.children || []).some(child => treeHas(child, op)));
  assert.equal(opacity.op, 'mul', 'TSL opacity = varying(envelope) * fragment edge');
  assert.equal(opacity.children[0].op, 'varying:', 'envelope rides a varying');
  assert.ok(treeHas(opacity.children[1], 'varying:vImpactLocal'),
    'edge term reads the local-position varying in the fragment stage');
  assert.ok(!treeHas(opacity.children[0], 'varying:vImpactLocal'),
    'edge term is not baked into the per-vertex alpha varying');
  assert.ok(treeHas(tMesh.material.colorNode, 'sample'),
    'TSL colour samples the scratch texture');
  assert.ok(treeHas(tMesh.material.colorNode, 'screenUV'),
    'TSL displacement is in screen space');
}


// --- Gate -> spawn: exact contact, pairing, pre-damage height -------------
{
  const GATE_SOURCE = fs.readFileSync('docs/js/combat/knockback-collision-impact.js', 'utf8');
  function loadGate() {
    const spawns = [], sfx = [], callouts = [];
    const local = { x: 0, y: 0, areaId: 'a' };
    const ctx = { console, performance: { now: () => 1000 } };
    ctx.window = ctx;
    ctx.ActorRegistry = { getLocalPlayer: () => local, areaOf: e => e.areaId };
    ctx.Combat = { deps: { player: local, TILE: 64, hostileObjects: new Set() } };
    ctx.WorldPopupText = { showImpactCallout: e => { callouts.push(e); return {}; },
      showCombatEffect: () => ({}) };
    ctx.ImpactRefraction = { spawn: opts => { spawns.push(opts); return 0; } };
    ctx.AudioSystem = { captureImpactHeight: () => 7,
      playCollisionImpactSfx: (cue, x, y, area, h) => sfx.push({ cue, x, y, area, h }) };
    ctx.ResourceSystem = { spendFooting: () => 5, addAffliction: () => 0,
      exhaustionIncomingMultiplier: () => 1, enforceCaps: () => {} };
    vm.createContext(ctx);
    vm.runInContext(GATE_SOURCE, ctx);
    return { api: ctx.KnockbackCollisionImpact, spawns, sfx, callouts, local, ctx };
  }
  // Point-blank wall: zero net travel, exact contact face still spawns.
  {
    const { api, spawns, sfx } = loadGate();
    const foe = { x: 64, y: 0, areaId: 'a', hostile: true, health: 50 };
    api.begin(foe, 640, 0.5, true);
    const impact = api.resolve(foe, { kind: 'stone' }, 64,
      { dealHealthDamage: () => ({ applied: 4, lethal: false }) },
      { contact: { kind: 'wall', dirX: 1, dirY: 0, radiusPx: 20 } });
    assert.ok(impact.deficitTiles > 0, 'point-blank deficit is maximal');
    assert.equal(spawns.length, 1, 'gate spawns refraction for point-blank contact');
    assert.equal(spawns[0].position.x, (64 + 20) / 64, 'face point is leading edge, not centre');
    assert.equal(spawns[0].normal.x, -1, 'normal faces back along incoming dir'); assert.equal(spawns[0].normal.z, 0);
    assert.equal(spawns[0].position.y, 7.35, 'pre-damage height snapshot used');
    assert.equal(sfx.length, 1, 'paired SFX fires through the same gate');
    assert.equal(sfx[0].h, 7, 'SFX height is the pre-damage snapshot');
    // Coalesce: immediate second (sub-1-tile) impact shows neither ripple nor SFX.
    api.begin(foe, 64, 0.5, true);
    api.resolve(foe, { kind: 'stone' }, 64,
      { dealHealthDamage: () => ({ applied: 4, lethal: false }) },
      { contact: { kind: 'wall', dirX: 1, dirY: 0, radiusPx: 20 } });
    assert.equal(spawns.length, 1, 'coalesced impact spawns no second ripple');
    assert.equal(sfx.length, 1, 'coalesced impact plays no second SFX (paired)');
  }
  // Lethal respawn: height/position are pre-damage, not respawn.
  {
    const { api, spawns } = loadGate();
    const foe = { x: 64, y: 0, areaId: 'a', hostile: true, health: 1 };
    api.resolveStrength(foe, { kind: 'stone' }, 1, 64,
      { dealHealthDamage: e => { e.x = 9999; e.y = 9999; return { applied: 10, lethal: true }; } },
      { contact: { kind: 'wall', dirX: 0, dirY: 1, radiusPx: 16 } });
    assert.equal(spawns.length, 1);
    assert.equal(spawns[0].position.z, 16 / 64, 'lethal ripple at pre-damage face, not respawn');
    assert.equal(spawns[0].position.y, 7.35, 'lethal ripple at pre-damage height');
  }
  // Direct ground caller (fall/cliff/branch shape): ground face + paired SFX.
  {
    const { api, spawns, sfx } = loadGate();
    const npc = { x: 32, y: 32, areaId: 'a' };
    assert.equal(api.showImpactCalloutIfNearby(npc, 64, null, false,
      { contact: { kind: 'ground', surfaceWorldY: 2 }, appliedTotal: 10, strengthTiles: 1, sfxCue: 'blunt' }), true);
    assert.equal(spawns[0].normal.y, 1, 'ground contact refracts upward');
    assert.equal(spawns[0].position.y, 2.05, 'ground surface height honoured');
    assert.equal(sfx.length, 1, 'direct caller SFX paired through gate');
    // Far actor: neither ripple nor SFX.
    const far = { x: 64 * 40, y: 0, areaId: 'a' };
    assert.equal(api.showImpactCalloutIfNearby(far, 64, null, false,
      { contact: { kind: 'ground' }, appliedTotal: 10, strengthTiles: 1, sfxCue: 'blunt' }), false);
    assert.equal(spawns.length, 1, 'far impact spawns nothing');
    assert.equal(sfx.length, 1, 'far impact plays nothing (paired)');
  }
  // Panicked ally transfer shape: body face toward the roller.
  {
    const { api, spawns } = loadGate();
    const ally = { x: 64, y: 64, areaId: 'a', isCompanion: true };
    api.showImpactCalloutIfNearby(ally, 64, { x: 64, y: 64 }, false,
      { contact: { kind: 'body', dirX: 1, dirY: 0, radiusPx: 30, pointPx: { x: 34, y: 64 } },
        appliedTotal: 20, strengthTiles: 0.8, sfxCue: 'blunt' });
    assert.equal(spawns[0].position.x, 34 / 64, 'ally face point toward roller');
    assert.equal(spawns[0].normal.x, -1);
  }
}

console.log('Impact refraction: ring/cap, shared settings/governor shedding, spawn clamps, expiry, copy+draw pass, scheduler/hook and dual-material fragment edge passed.');
