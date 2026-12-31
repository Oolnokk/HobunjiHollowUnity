'use strict';

// WeaponGlow (docs/js/combat/weapon-glow.js): per-holder priority arbitration
// with resume, source filtering (enchantment batches / weapon fire / hidden
// / dual-wield material-hidden originals), two-tone lane layer split with
// the dominant lane over, token lifecycle, mesh/material pooling without
// disposing borrowed geometry/textures, and the per-holder mesh cap.
// Runs the real module in a vm against a fake THREE.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

class FakeColor {
  constructor(hex = 0) { this.setHex(hex); }
  setHex(hex) { this.hex = hex >>> 0; return this; }
  getHex() { return this.hex; }
}
class FakeObject3D {
  constructor() {
    this.children = [];
    this.parent = null;
    this.userData = {};
    this.name = '';
    this.visible = true;
    this.renderOrder = 0;
    this.position = { set() {} };
    this.quaternion = { identity() {} };
    this.scale = { value: 1, setScalar(v) { this.value = v; }, set() {} };
  }
  add(child) {
    if (child.parent) child.parent.remove(child);
    child.parent = this;
    this.children.push(child);
    return this;
  }
  remove(child) {
    const i = this.children.indexOf(child);
    if (i >= 0) this.children.splice(i, 1);
    if (child.parent === this) child.parent = null;
    return this;
  }
  traverse(cb) { cb(this); for (const child of [...this.children]) child.traverse(cb); }
}
class FakeMesh extends FakeObject3D {
  constructor(geometry, material) { super(); this.isMesh = true; this.geometry = geometry; this.material = material; }
}
class FakeMaterial {
  constructor(options = {}) { Object.assign(this, options); this.visible = true; this.disposeCount = 0; }
  dispose() { this.disposeCount++; }
}
class FakeShaderMaterial extends FakeMaterial {}
class FakeBasicMaterial extends FakeMaterial {
  constructor(options = {}) { super(options); this.color = new FakeColor(options.color); }
}
class FakeNodeMaterial extends FakeMaterial {}
const borrowed = () => ({ disposeCount: 0, dispose() { this.disposeCount++; } });

// Minimal chainable TSL node stub: enough for the shared fragment graph.
class TslStub {
  constructor() { this.y = this; this.a = this; }
  sample() { return this; }
  lessThan() { return this; }
  mul() { return this; }
  sub() { return this; }
  add() { return this; }
  toVar() { return this; }
}
const tsl = () => new TslStub();
let nodePortsEnabled = false;

const context = {
  console,
  performance: { now: () => 0 },
  THREE: {
    Color: FakeColor,
    Mesh: FakeMesh,
    Group: FakeObject3D,
    ShaderMaterial: FakeShaderMaterial,
    MeshBasicMaterial: FakeBasicMaterial,
    NodeMaterial: FakeNodeMaterial,
    DoubleSide: 2,
    AdditiveBlending: 2,
    TSL: {
      Fn: fn => () => fn(),
      If: () => {},
      Discard: () => {},
      uv: tsl,
      vec4: tsl,
      pow: tsl,
      sin: tsl,
      mix: tsl,
    },
  },
  HobunjiNodePorts: {
    enabled: () => nodePortsEnabled,
    textureFromDrawn: () => ({ sample: tsl }),
    fromDrawn: () => tsl(),
  },
};
context.window = context;
vm.createContext(context);
vm.runInContext(
  fs.readFileSync(path.join(__dirname, '..', 'docs/js/combat/weapon-glow.js'), 'utf8'),
  context,
  { filename: 'weapon-glow.js' },
);
const WeaponGlow = context.WeaponGlow;
assert.ok(WeaponGlow, 'module installs window.WeaponGlow');
assert.strictEqual(WeaponGlow.update(0), false, 'idle update is a Map check and reports inactive');

function weaponMesh({ textured = true, name = 'weapon' } = {}) {
  const geometry = borrowed();
  const texture = textured ? borrowed() : null;
  const material = new FakeBasicMaterial({ color: 0x888888 });
  if (texture) material.map = texture;
  const mesh = new FakeMesh(geometry, material);
  mesh.name = name;
  mesh.renderOrder = 10;
  return { mesh, geometry, texture, material };
}
const glowLayers = source => source.children.filter(c => c.userData.weaponGlowSilhouette);
const layerColor = layer => (layer.material.uniforms
  ? layer.material.uniforms.glowColor.value.getHex()
  : layer.material.color.getHex());
const layerColors = source => glowLayers(source)
  .sort((a, b) => a.userData.weaponGlowLayerIndex - b.userData.weaponGlowLayerIndex)
  .map(layerColor);

// --- source filtering -------------------------------------------------------
{
  const root = new FakeObject3D();
  const weapon = weaponMesh().mesh;
  const assembly = weaponMesh({ name: 'assembly-part' }).mesh;
  assembly.userData.hobunjiWeaponAssemblyPart = true;
  weapon.add(assembly);

  const enchantGroup = new FakeObject3D();
  enchantGroup.name = 'weapon_enchantment_metal_particles';
  enchantGroup.userData.weaponEnchantmentVfx = true;
  const moteBatch = weaponMesh({ name: 'weapon_enchantment_mote_batch' }).mesh;
  moteBatch.userData.weaponEnchantmentMoteBatch = true;
  enchantGroup.add(moteBatch);
  weapon.add(enchantGroup);

  const fireGroup = new FakeObject3D();
  fireGroup.name = 'weapon_interleaved_fire_flame';
  fireGroup.userData.weaponInterleavedVfx = true;
  fireGroup.add(weaponMesh({ name: 'fire-plane' }).mesh);
  weapon.add(fireGroup);

  const dungeonFire = new FakeObject3D();
  dungeonFire.name = 'dungeonFire_chargedHeldWeapon';
  dungeonFire.userData.dungeonFireVisual = true;
  dungeonFire.add(weaponMesh({ name: 'dungeon-fire-plane' }).mesh);
  weapon.add(dungeonFire);

  const counterGlow = weaponMesh({ name: 'counter-shield-weapon-silhouette-glow' }).mesh;
  counterGlow.userData.counterShieldSilhouetteGlow = true;
  weapon.add(counterGlow);

  const hidden = weaponMesh({ name: 'hidden' }).mesh;
  hidden.visible = false;
  const hiddenGroup = new FakeObject3D();
  hiddenGroup.visible = false;
  hiddenGroup.add(weaponMesh({ name: 'hidden-child' }).mesh);

  // Dual wield: original + assembly source layers are material-hidden; the
  // visible duplicates are the drawn weapon.
  const dualOriginal = weaponMesh({ name: 'dual-original' }).mesh;
  dualOriginal.material.visible = false;
  const dualAssemblySource = weaponMesh({ name: 'dual-assembly-source' }).mesh;
  dualAssemblySource.material.visible = false;
  dualOriginal.add(dualAssemblySource);
  const dualDuplicate = weaponMesh({ name: 'dual_wield_main_weapon' }).mesh;
  dualDuplicate.userData.hobunjiDualWieldDuplicate = true;

  const arrayMaterial = weaponMesh({ name: 'array-material' }).mesh;
  arrayMaterial.material = [Object.assign(new FakeBasicMaterial(), { visible: false }), new FakeBasicMaterial()];

  root.add(weapon); root.add(hidden); root.add(hiddenGroup);
  root.add(dualOriginal); root.add(dualDuplicate); root.add(arrayMaterial);

  const sources = WeaponGlow.filterSources([root]);
  assert.deepStrictEqual(
    Array.from(sources, s => s.name),
    ['weapon', 'assembly-part', 'dual_wield_main_weapon', 'array-material'],
    'enchantment/fire/glow/hidden/dual-original sources are excluded, duplicates kept',
  );
  assert.strictEqual(WeaponGlow.isEligibleSource(dualOriginal), false, 'material-hidden original is ineligible');
  assert.strictEqual(WeaponGlow.isEligibleSource(dualDuplicate), true);
  assert.strictEqual(WeaponGlow.isEligibleSource(moteBatch), false, 'ancestor enchantment group excludes');
  console.log('weapon-glow filtering ok');
}

// --- single lane: 4 under + 1 faint over, parented to the real mesh --------
{
  const holder = {};
  const { mesh, geometry, texture } = weaponMesh();
  const handle = WeaponGlow.request(holder, {
    sources: [mesh],
    lanes: [{ conditionId: 'burning', color: 0xff7733, weight: 1 }],
    priority: 10,
    token: 'cond:1',
    pulse: false,
  });
  assert.ok(handle.isActive());
  const layers = glowLayers(mesh);
  assert.strictEqual(layers.length, 5, 'four under-layers plus one over-layer');
  const kinds = layers.map(l => l.userData.weaponGlowLayerKind);
  assert.deepStrictEqual(kinds, ['under', 'under', 'under', 'under', 'over']);
  for (const layer of layers) {
    assert.strictEqual(layer.parent, mesh, 'glow is parented to the real weapon mesh');
    assert.strictEqual(layer.geometry, geometry, 'geometry is borrowed, not copied');
    assert.strictEqual(layer.material.uniforms.map.value, texture, 'alpha texture is borrowed');
    assert.strictEqual(layer.material.transparent, true);
    assert.strictEqual(layer.material.depthWrite, false, 'colour-only: held replays skip it in depth passes');
    assert.strictEqual(layer.material.depthTest, true, 'condition glow depth-tests (no shine through walls)');
    assert.strictEqual(layer.userData.noOutline, true, 'PNG silhouette never gets a generated outline');
    assert.strictEqual(layer.userData.counterShieldSilhouetteGlow, true,
      'counter collector exclusion flag: glow can never be re-glowed');
    assert.strictEqual(layer.material.blending, context.THREE.AdditiveBlending);
    assert.strictEqual(layerColor(layer), 0xff7733);
    assert.strictEqual(layer.userData.weaponGlowConditionId, 'burning');
  }
  assert.ok(layers[0].renderOrder < mesh.renderOrder, 'under-layers draw beneath the weapon');
  assert.ok(layers[4].renderOrder > mesh.renderOrder, 'over-layer draws above the weapon');
  assert.ok(Math.abs(layers[4].material.uniforms.glowOpacity.value - 0.18) < 1e-9, 'over-layer is faint');
  assert.ok(Math.abs(layers[0].scale.value - 1.025) < 1e-9, 'innermost under-layer scale');
  assert.strictEqual(WeaponGlow.snapshot().glowMeshes, 5);
  WeaponGlow.clearHolder(holder);
  assert.strictEqual(glowLayers(mesh).length, 0, 'clearHolder detaches every glow layer');
  console.log('weapon-glow single lane ok');
}

// --- two-tone layer split -----------------------------------------------------
{
  const { allocateUnderLayers, normalizeLanes } = WeaponGlow._test;
  const lanes = (a, b) => normalizeLanes([
    { conditionId: 'a', color: 0xff0000, weight: a },
    { conditionId: 'b', color: 0x0000ff, weight: b },
  ]);
  assert.deepStrictEqual(Array.from(allocateUnderLayers(lanes(1, 1), 4)), [0, 0, 1, 1], 'equal weights split 2/2');
  assert.deepStrictEqual(Array.from(allocateUnderLayers(lanes(3, 1), 4)), [0, 0, 0, 1], '3:1 splits 3/1');
  // Dominant-first ordering: b outweighs a, so index 0 is b.
  const bDominant = lanes(1, 3);
  assert.strictEqual(bDominant[0].conditionId, 'b');
  assert.deepStrictEqual(Array.from(allocateUnderLayers(bDominant, 4)), [0, 0, 0, 1]);

  const holder = {};
  const { mesh } = weaponMesh();
  WeaponGlow.request(holder, {
    sources: [mesh],
    lanes: [
      { conditionId: 'burning', color: 0xff0000, weight: 1 },
      { conditionId: 'chilled', color: 0x0000ff, weight: 1 },
    ],
    priority: 10,
    pulse: false,
  });
  // Equal weight: first lane is dominant — innermost under-layers + over.
  assert.deepStrictEqual(layerColors(mesh), [0xff0000, 0xff0000, 0x0000ff, 0x0000ff, 0xff0000],
    'dominant lane takes inner under-layers and the over-layer, secondary is the outer halo');
  WeaponGlow.clearHolder(holder);
  console.log('weapon-glow two-tone split ok');
}

// --- arbitration and resume ---------------------------------------------------
{
  const holder = {};
  const { mesh } = weaponMesh();
  const low = WeaponGlow.request(holder, {
    sources: [mesh], lanes: [{ conditionId: 'buff', color: 0x00ff00, weight: 1 }],
    priority: 10, token: 'low', pulse: false,
  });
  assert.deepStrictEqual(layerColors(mesh), Array(5).fill(0x00ff00));
  const lowMeshes = new Set(glowLayers(mesh));

  const high = WeaponGlow.request(holder, {
    sources: [mesh], lanes: [{ conditionId: 'counter', color: 0x75d9ff, weight: 1 }],
    priority: 100, token: 'high', pulse: false,
  });
  assert.ok(high.isActive() && !low.isActive(), 'highest priority wins');
  assert.deepStrictEqual(layerColors(mesh), Array(5).fill(0x75d9ff));

  // A lower-priority request arriving while high is active changes nothing.
  WeaponGlow.request(holder, {
    sources: [mesh], lanes: [{ conditionId: 'debuff', color: 0xff00ff, weight: 1 }],
    priority: 50, token: 'mid', pulse: false,
  });
  assert.deepStrictEqual(layerColors(mesh), Array(5).fill(0x75d9ff));

  assert.strictEqual(WeaponGlow.release(high), true);
  assert.deepStrictEqual(layerColors(mesh), Array(5).fill(0xff00ff), 'next priority resumes');
  assert.ok(glowLayers(mesh).every(m => lowMeshes.has(m)), 'resume reuses pooled meshes');

  assert.strictEqual(WeaponGlow.release('mid'), true, 'release by token');
  assert.deepStrictEqual(layerColors(mesh), Array(5).fill(0x00ff00), 'lowest request resumes last');
  WeaponGlow.clearHolder(holder);

  // Empty lanes never suppress a live glow.
  const holder2 = {};
  const w2 = weaponMesh().mesh;
  WeaponGlow.request(holder2, {
    sources: [w2], lanes: [{ conditionId: 'buff', color: 0x00ff00, weight: 1 }], priority: 1, pulse: false,
  });
  const empty = WeaponGlow.request(holder2, { sources: [w2], lanes: [], priority: 999, pulse: false });
  assert.strictEqual(empty.isActive(), false);
  assert.deepStrictEqual(layerColors(w2), Array(5).fill(0x00ff00));
  WeaponGlow.clearHolder(holder2);
  console.log('weapon-glow arbitration/resume ok');
}

// --- token lifecycle ------------------------------------------------------------
{
  const holder = {};
  const { mesh } = weaponMesh();
  const first = WeaponGlow.request(holder, {
    sources: [mesh], lanes: [{ conditionId: 'a', color: 0xff0000, weight: 1 }],
    priority: 10, token: 'tok', pulse: false,
  });
  const refreshed = WeaponGlow.request(holder, {
    sources: [mesh], lanes: [{ conditionId: 'b', color: 0x0000ff, weight: 1 }],
    priority: 10, token: 'tok', pulse: false,
  });
  assert.strictEqual(refreshed, first, 'same token updates in place and returns the same handle');
  assert.deepStrictEqual(layerColors(mesh), Array(5).fill(0x0000ff), 'refreshed lanes recolor the glow');
  assert.strictEqual(WeaponGlow.snapshot().requests, 1, 'refresh does not stack requests');

  assert.strictEqual(WeaponGlow.release('tok'), true);
  assert.strictEqual(WeaponGlow.release('tok'), false, 'stale token release is a no-op');
  assert.strictEqual(WeaponGlow.release(first), false, 'stale handle release is a no-op');
  assert.strictEqual(WeaponGlow.release('never-existed'), false);
  assert.strictEqual(glowLayers(mesh).length, 0);

  // Token reuse: the old handle must not kill the new request.
  const reused = WeaponGlow.request(holder, {
    sources: [mesh], lanes: [{ conditionId: 'c', color: 0x00ff00, weight: 1 }],
    priority: 10, token: 'tok', pulse: false,
  });
  assert.notStrictEqual(reused, first);
  assert.strictEqual(WeaponGlow.release(first), false, 'stale handle cannot release a reused token');
  assert.ok(reused.isActive());
  assert.deepStrictEqual(layerColors(mesh), Array(5).fill(0x00ff00));

  WeaponGlow.clearHolder(holder);
  assert.strictEqual(WeaponGlow.release(reused), false, 'handle is stale after clearHolder');
  assert.strictEqual(WeaponGlow.clearHolder(holder), false, 'clearHolder on unknown holder is a no-op');
  console.log('weapon-glow token lifecycle ok');
}

// --- pooling: reuse, borrowed assets never disposed -----------------------------
{
  WeaponGlow.clearAll();
  const holderA = {};
  const a = weaponMesh();
  WeaponGlow.request(holderA, {
    sources: [a.mesh], lanes: [{ conditionId: 'a', color: 0xff0000, weight: 1 }], pulse: false,
  });
  const firstMeshes = glowLayers(a.mesh);
  const firstMaterials = firstMeshes.map(m => m.material);
  WeaponGlow.clearHolder(holderA);
  assert.strictEqual(WeaponGlow._test.poolSize() >= 5, true, 'layers return to the pool');
  assert.strictEqual(a.geometry.disposeCount, 0, 'borrowed geometry is never disposed');
  assert.strictEqual(a.texture.disposeCount, 0, 'borrowed texture is never disposed');
  assert.ok(firstMaterials.every(m => m.disposeCount === 0), 'pooled materials are kept, not disposed');
  assert.ok(firstMeshes.every(m => m.geometry === null && m.parent === null),
    'pooled meshes drop borrowed geometry and detach');

  const holderB = {};
  const b = weaponMesh();
  WeaponGlow.request(holderB, {
    sources: [b.mesh], lanes: [{ conditionId: 'b', color: 0x0000ff, weight: 1 }], pulse: false,
  });
  const reusedMeshes = glowLayers(b.mesh);
  assert.ok(reusedMeshes.every(m => firstMeshes.includes(m)), 'pool meshes are reused across holders');
  assert.ok(reusedMeshes.every(m => m.geometry === b.geometry), 'reused meshes borrow the new geometry');
  assert.ok(reusedMeshes.every(m => m.material.uniforms.map.value === b.texture),
    'reused materials rebind the new texture');
  WeaponGlow.clearHolder(holderB);

  // Untextured source: basic-material fallback, pooled separately.
  const holderC = {};
  const c = weaponMesh({ textured: false });
  WeaponGlow.request(holderC, {
    sources: [c.mesh], lanes: [{ conditionId: 'c', color: 0x00ff00, weight: 1 }], pulse: false,
  });
  const basicLayers = glowLayers(c.mesh);
  assert.strictEqual(basicLayers.length, 5);
  assert.ok(basicLayers.every(m => m.material instanceof FakeBasicMaterial && !m.material.uniforms));
  assert.deepStrictEqual(layerColors(c.mesh), Array(5).fill(0x00ff00));
  WeaponGlow.clearHolder(holderC);
  console.log('weapon-glow pooling ok');
}

// --- per-holder cap ---------------------------------------------------------------
{
  const holder = {};
  const parts = Array.from({ length: 20 }, (_, i) => weaponMesh({ name: `part-${i}` }).mesh);
  WeaponGlow.request(holder, {
    sources: parts, lanes: [{ conditionId: 'a', color: 0xff0000, weight: 1 }], pulse: false,
  });
  const snap = WeaponGlow.snapshot();
  assert.strictEqual(snap.glowMeshes, WeaponGlow.MAX_GLOW_MESHES_PER_HOLDER, 'glow meshes capped per holder');
  // Flail-style many-part weapon: layers per part shed adaptively so every
  // part glows within the same mesh cap instead of truncating the head.
  assert.strictEqual(snap.holderSummaries[0].sources, 20, 'all 20 parts glow at 2 layers each');
  assert.strictEqual(snap.holderSummaries[0].truncated, false);
  assert.strictEqual(glowLayers(parts[19]).length, 2, 'last (head) part is not truncated away');
  WeaponGlow.clearHolder(holder);
  console.log('weapon-glow cap ok');
}

// --- getSources refresh: dual-wield toggle moves the glow -------------------------
{
  const holder = {};
  const original = weaponMesh({ name: 'original' }).mesh;
  const duplicate = weaponMesh({ name: 'dual_wield_main_weapon' }).mesh;
  original.material.visible = false; // Dual wield active: duplicate is drawn.
  WeaponGlow.request(holder, {
    getSources: () => [original, duplicate],
    lanes: [{ conditionId: 'a', color: 0xff0000, weight: 1 }],
    pulse: false,
  });
  assert.strictEqual(glowLayers(original).length, 0);
  assert.strictEqual(glowLayers(duplicate).length, 5);
  original.material.visible = true; // Dual wield ends.
  duplicate.visible = false;
  assert.strictEqual(WeaponGlow.update(1), true);
  assert.strictEqual(glowLayers(original).length, 5, 'glow follows the newly drawn original');
  assert.strictEqual(glowLayers(duplicate).length, 0);
  WeaponGlow.clearHolder(holder);
  assert.strictEqual(WeaponGlow.update(2), false, 'back to the idle Map check');
  console.log('weapon-glow source refresh ok');
}

// --- TSL (WebGPU) materials share one fragment graph -------------------------------
{
  nodePortsEnabled = true;
  try {
    const holder = {};
    const a = weaponMesh().mesh;
    const b = weaponMesh().mesh;
    WeaponGlow.request(holder, {
      sources: [a, b], lanes: [{ conditionId: 'a', color: 0xff0000, weight: 1 }], pulse: false,
    });
    const layers = [...glowLayers(a), ...glowLayers(b)];
    assert.strictEqual(layers.length, 10);
    assert.ok(layers.every(m => m.material instanceof FakeNodeMaterial), 'node materials when ports enabled');
    assert.ok(layers.every(m => m.material.fragmentNode === layers[0].material.fragmentNode),
      'one shared TSL fragment graph for every layer');
    assert.ok(layers.every(m => m.material.uniforms.glowColor.value.getHex() === 0xff0000));
    WeaponGlow.clearHolder(holder);
  } finally {
    nodePortsEnabled = false;
  }
  console.log('weapon-glow TSL ok');
}

// --- counter profile (delegation readiness) -----------------------------------------
{
  const holder = {};
  const { mesh } = weaponMesh();
  WeaponGlow.request(holder, {
    sources: [mesh],
    lanes: [{ conditionId: 'counter', color: 0x75d9ff, weight: 1 }],
    priority: 100,
    profile: 'counter',
    pulse: false,
    overlayMode: 'stepped',
    overlayLevel: 2,
  });
  const layers = glowLayers(mesh).sort((x, y) => x.userData.weaponGlowLayerIndex - y.userData.weaponGlowLayerIndex);
  assert.strictEqual(layers.length, 10, 'counter profile keeps Counter Shield\u2019s ten layers');
  const overOpacity = layers.slice(4).map(m => m.material.uniforms.glowOpacity.value);
  assert.ok(overOpacity[0] > 0 && overOpacity[2] > 0, 'tiers up to the overlay level are lit');
  assert.strictEqual(overOpacity[4], 0, 'tier 3 stays dark at overlay level 2');
  WeaponGlow.clearHolder(holder);
  console.log('weapon-glow counter profile ok');
}


// --- audit regressions: min layer, normalization, counter suppression, ---
// --- tool-plane inclusion, global cap -----------------------------------
{
  const { allocateUnderLayers, normalizeLanes } = WeaponGlow._test;
  const skewed = normalizeLanes([
    { conditionId: 'a', color: 0xff0000, weight: 20 },
    { conditionId: 'b', color: 0x0000ff, weight: 1 },
    { conditionId: 'a', color: 0xff0000, weight: 0 }, // duplicate merges, no extra lane
  ]);
  assert.strictEqual(skewed.length, 2, 'duplicate lanes merge');
  assert.ok(Math.abs(skewed[0].weight + skewed[1].weight - 1) < 1e-9, 'weights normalize to proportions');
  assert.deepStrictEqual(Array.from(allocateUnderLayers(skewed, 4)), [0, 0, 0, 1],
    '20:1 two-tone keeps a minimum secondary layer');
  console.log('weapon-glow min-layer/normalization ok');
}
{
  // Counter/charge silhouette suppresses condition glow and resumes after;
  // our meshes are never counter sources (exclusion flag, checked above).
  const holder = {};
  const { mesh } = weaponMesh();
  WeaponGlow.request(holder, {
    sources: [mesh], lanes: [{ conditionId: 'a', color: 0xff0000, weight: 1 }], pulse: false,
  });
  assert.strictEqual(glowLayers(mesh).length, 5);
  const counter = weaponMesh({ name: 'counter-shield-weapon-silhouette-glow' }).mesh;
  counter.userData.counterShieldSilhouetteGlow = true; // No weaponGlowSilhouette: the real counter owner.
  mesh.add(counter);
  WeaponGlow.update(1);
  assert.strictEqual(glowLayers(mesh).length, 0, 'counter silhouette suppresses condition glow');
  assert.strictEqual(WeaponGlow.snapshot().holderSummaries[0].suppressedByCounter, true);
  mesh.remove(counter);
  WeaponGlow.update(2);
  assert.strictEqual(glowLayers(mesh).length, 5, 'condition glow resumes when counter clears');
  WeaponGlow.clearHolder(holder);
  console.log('weapon-glow counter suppression/resume ok');
}
{
  // Holder children: only tool-plane visuals are sources; hands beside the
  // weapon never glow.
  const holder = new FakeObject3D();
  const visual = new FakeObject3D();
  const plane = weaponMesh({ name: 'plane' }).mesh;
  visual.userData.toolPlane = plane;
  visual.add(plane);
  const hand = weaponMesh({ name: 'hand' }).mesh;
  holder.add(visual); holder.add(hand);
  WeaponGlow.request(holder, {
    getSources: () => holder.children,
    lanes: [{ conditionId: 'a', color: 0xff0000, weight: 1 }], pulse: false,
  });
  assert.strictEqual(glowLayers(plane).length, 5, 'tool-plane weapon glows');
  assert.strictEqual(glowLayers(hand).length, 0, 'hand beside the weapon does not glow');
  WeaponGlow.clearHolder(holder);
  console.log('weapon-glow tool-plane inclusion ok');
}
{
  // Global cap across holders.
  WeaponGlow.clearAll();
  const holders = [];
  for (let h = 0; h < 6; h++) {
    const holder = {}; holders.push(holder);
    const parts = Array.from({ length: 8 }, () => weaponMesh().mesh);
    WeaponGlow.request(holder, {
      sources: parts, lanes: [{ conditionId: 'a', color: 0xff0000, weight: 1 }], pulse: false,
    });
  }
  assert.ok(WeaponGlow.snapshot().glowMeshes <= WeaponGlow.MAX_GLOW_MESHES_TOTAL,
    'global glow mesh cap holds across holders');
  WeaponGlow.clearAll();
  console.log('weapon-glow global cap ok');
}

WeaponGlow.clearAll();
assert.strictEqual(WeaponGlow.snapshot().holders, 0);
console.log('test-weapon-glow: all assertions passed');
