#!/usr/bin/env node
'use strict';

// Honeyfuzzle: swarm wing cycle/pose math and instanced avatar, hive-stump
// lifecycle (spawn, night return, hold harvest, collapse), the 1x1 Honeyfuzzle
// House (FarmProduction building, queen -> swarm), the fixed Medium size, and the
// "never a barn animal" gate. Every check runs the real modules.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = file => fs.readFileSync(file, 'utf8');

function sandbox(extra = {}) {
  const storage = new Map(); // Stateful so the per-world egg color queue persists inside one test world.
  const context = { console, Math, Date, performance: { now: () => 0 }, setInterval: () => 1, clearInterval() {}, localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) }, ...extra };
  context.window = context;
  context.InventoryStacks = require('./lib/inventory-stacks');
  vm.createContext(context);
  return context;
}
const load = (context, file) => vm.runInContext(read(file), context, { filename: file });

// Minimal THREE stand-in: enough for the swarm avatar's instanced mesh bookkeeping.
function fakeThree() {
  class Obj { constructor() { this.position = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } }; this.rotation = { x: 0, y: 0, z: 0 }; this.children = []; }
    add(child) { this.children.push(child); child.parent = this; } remove(child) { this.children = this.children.filter(c => c !== child); } }
  return {
    DoubleSide: 2, DynamicDrawUsage: 35048,
    Group: class extends Obj {},
    PlaneGeometry: class { constructor() { this.attrs = {}; this.disposed = false; } translate() { return this; } setAttribute(name, attr) { this.attrs[name] = attr; } getAttribute(name) { return this.attrs[name]; } dispose() { this.disposed = true; } },
    InstancedBufferAttribute: class { constructor(array) { this.array = array; this.needsUpdate = false; } },
    MeshBasicMaterial: class { constructor(options) { Object.assign(this, options); this.userData = {}; this.disposed = false; } dispose() { this.disposed = true; } },
    CanvasTexture: class {},
    Color: class { constructor(value) { this.value = value; } set(value) { this.value = value; } },
    InstancedMesh: class extends Obj { constructor(geometry, material, count) { super(); this.geometry = geometry; this.material = material; this.count = count; this.instanceMatrix = { array: new Float32Array(count * 16), needsUpdate: false, setUsage() {} }; } dispose() {} },
  };
}

// ---- swarm: wing cycle ---------------------------------------------------------
{
  const context = sandbox();
  load(context, 'docs/js/honeyfuzzle-swarm.js');
  const S = context.HoneyfuzzleSwarm;
  assert.deepEqual(Array.from(S.WING_CYCLE), [0, 1, 2, 1], 'legacy wing-step helper stays compatible');
  assert.equal(S.ATLAS_COLS, 3); assert.equal(S.ATLAS_ROWS, 2, 'three fly poses, two coat patterns and authored eyes fit the shared 3x2 atlas');
  assert.deepEqual({ ...S.CROP }, { x: 0, y: 0, w: 478, h: 399 }, 'do not use the obsolete crop on the new PNGs');
  assert(S.FRAME_URLS.every((url, i) => url.endsWith('honeyfuzzle_fly' + (i + 1) + '.png')));
  assert(S.PATTERN_URLS.some(url => url.endsWith('honeyfuzzle_tailfeathers.png')));
  assert(S.PATTERN_URLS.some(url => url.endsWith('honeyfuzzle_spectacles.png')));
  assert.equal(S.appearanceColors('#123456', null).tailColor, '#123456', 'the default tail always uses body color one');
  assert.equal(S.appearanceColors('#123456', { tailfeathers: { color: '#abcdef', enabled: true, copies: 1 } }).tailColor, '#abcdef', 'an expressed tail allele uses body color two');
  assert.equal(S.appearanceColors('#123456', { tailfeathers: { color: '#abcdef', enabled: false, copies: 2 } }).tailColor, '#123456', 'disabled tail allele shows the default primary tint');
  assert.equal(S.appearanceColors('#123456', { spectacles: { color: '#fedcba', enabled: true, copies: 1 } }).spectaclesColor, '#fedcba');
  const shared = S.appearanceColors('#123456', {secondary:{color:'#abcdef'},tailfeathers:{enabled:true,copies:1},spectacles:{enabled:true,copies:1}});
  assert.equal(shared.tailColor,'#abcdef','tail expression needs no independent color');
  assert.equal(shared.spectaclesColor,'#abcdef','spectacles read the same shared B');
  for (let step = 0; step < 12; step++) {
    const frames = [0, 1, 2].map(member => S.memberFrame(member, step));
    assert.equal(new Set(frames).size >= 2, true, 'the three thirds are never all on the same frame');
    assert.deepEqual([3, 4, 5].map(member => S.memberFrame(member, step)), frames, 'members in the same third share a frame');
  }
  // Every member steps along the same cycle on the same tick; they differ only in where they started.
  for (let member = 0; member < 3; member++) {
    const sequence = Array.from({ length: 8 }, (_, step) => S.memberFrame(member, step));
    assert.deepEqual(sequence, [...sequence.slice(0, 4), ...sequence.slice(0, 4)], 'cycle repeats every four ticks');
    const order = [0, 1, 2, 1]; // up, mid, down, mid
    assert(order.some((_, shift) => sequence.slice(0, 4).every((frame, i) => frame === order[(i + shift) % 4])), 'each member walks the up/mid/down/mid cycle in order');
  }
  assert.equal(S.wingStep(0), 0); assert.equal(S.wingStep(S.WING_TICK_MS * 5 + 1), 5);

  // Deterministic pose: same inputs, same pose; different seeds, different swarms.
  const poseA = {}, poseB = {};
  S.memberPose(7, 2, 9, 1234, 0.4, 0.5, poseA); S.memberPose(7, 2, 9, 1234, 0.4, 0.5, poseB);
  assert.deepEqual({ ...poseA }, { ...poseB });
  S.memberPose(8, 2, 9, 1234, 0.4, 0.5, poseB);
  assert.notDeepEqual({ ...poseA }, { ...poseB });
  // Movement makes some members lead and others trail: -x is forward, so fast travel spreads their x.
  const xs = (speed) => Array.from({ length: 9 }, (_, i) => { const p = {}; S.memberPose(5, i, 9, 0, speed, 0.5, p); return p.x; });
  const hover = xs(0), run = xs(1);
  const spread = list => Math.max(...list) - Math.min(...list);
  assert(spread(run) > spread(hover), 'a moving swarm stretches out along its heading');
  const shifts = run.map((x, i) => x - hover[i]);
  assert(shifts.some(shift => shift < -0.01) && shifts.some(shift => shift > 0.01), 'some members lead (-x) while others trail (+x)');
  assert(Number.isFinite(S.hashUnit(1, 2)) && S.hashUnit(1, 2) >= 0 && S.hashUnit(1, 2) < 1);

  // Bee-style motion: a swarm of many small members, each a darting hoverer inside one tight cloud.
  assert(S.DEFAULT_MEMBER_COUNT >= 18 && S.DEFAULT_MEMBER_COUNT % 3 === 0, 'enough members to read as a swarm, in even wing-cycle thirds');
  const spreadR = 0.45, N = S.DEFAULT_MEMBER_COUNT;
  const track = member => Array.from({ length: 400 }, (_, step) => { const p = {}; S.memberPose(9, member, N, step * 16, 0, spreadR, p); return { x: p.x, y: p.y, flip: p.flip }; });
  for (let member = 0; member < N; member++) {
    const path = track(member);
    assert(path.every(p => Math.hypot(p.x, p.y) <= spreadR * 1.3), 'every member stays inside the cloud');
    const steps = path.slice(1).map((p, k) => Math.hypot(p.x - path[k].x, p.y - path[k].y));
    const still = steps.filter(d => d < 0.016).length, zipping = steps.filter(d => d > 0.03).length; // hovering is only the fast, tiny buzz
    assert(still > 150 && zipping > 10, `member ${member} alternates hovering and zipping (still ${still}, zipping ${zipping})`);
  }
  assert(track(0).some(p => p.flip === 1) && track(0).some(p => p.flip === -1), 'members turn to face the way they dart');
  // At any instant some members are mid-zip and others hovering, so the cloud never moves in lockstep.
  const instant = Array.from({ length: N }, (_, member) => { const a = {}, b = {}; S.memberPose(9, member, N, 5000, 0, spreadR, a); S.memberPose(9, member, N, 5016, 0, spreadR, b); return Math.hypot(b.x - a.x, b.y - a.y); });
  assert(instant.some(d => d > 0.03) && instant.some(d => d < 0.016), 'some members zip while others hover');
}

// ---- swarm: instanced avatar (stub THREE) -------------------------------------------
{
  const THREE = fakeThree();
  const context = sandbox({ Image: class { set src(v) {} }, document: { createElement: () => ({ getContext: () => ({ drawImage() {} }) }) } });
  load(context, 'docs/js/honeyfuzzle-swarm.js');
  const S = context.HoneyfuzzleSwarm;
  const avatar = S.buildAvatar(THREE, { name: 'swarm_test', modelWidth: 1.3, memberWidth: 0.4, count: 9 });
  assert.equal(avatar.swarm.count, 3, 'main plane uses one third of the nominal birds');
  assert.equal(avatar.sideSwarms.length, 2, 'a decorative layer sits on each side of the central plane');
  assert(avatar.sideSwarms.every(side => side.count === 1 && side.userData.honeyfuzzleVisualOnly === true), 'outer planes are visual only, a third of main density');
  assert(avatar.sideSwarms[0].position.z < 0 && avatar.sideSwarms[1].position.z > 0, 'parallel planes are offset along +/-Z');
  assert.equal(avatar.frontPlane.children.length, 3, 'all three planes follow one creature-root pivot');
  assert.equal(avatar.renderedMemberCount, 5, 'five birds instead of nine for this small custom swarm');
  const shader = { uniforms: {}, vertexShader: '#include <common>\n#include <uv_vertex>\n#include <begin_vertex>', fragmentShader: '#include <common>\n#include <map_fragment>' }; // Verifies actual shader composition, not merely uniforms.
  avatar.swarm.material.onBeforeCompile(shader);
  assert(shader.fragmentShader.includes('vec4 composed = overlayHoneyfuzzle( body, tail )'), 'tail blends beneath the body');
  assert(shader.fragmentShader.includes('composed = overlayHoneyfuzzle( spectacles, composed )'), 'optional spectacles render above all body pixels');
  assert(shader.fragmentShader.includes('weights /= weights.x + weights.y + weights.z'), 'all three fly poses have normalized weights');
  assert(shader.vertexShader.includes('vSweep = ') && shader.vertexShader.includes('abs( 2.0 * cyc - 1.0 )'), 'pedal sweep reverses direction via a triangle wave');
  assert(shader.vertexShader.includes('vec2( 546.0, 252.0 )'), 'padded, trimmed 3x2 atlas UV mapping is used');
  assert(shader.vertexShader.includes('hfDart') && shader.vertexShader.includes('transformed.x = cr * flip'), 'bird motion is evaluated in the vertex shader');
  assert.equal(S.ATLAS_W, 546); assert.equal(S.ATLAS_H, 252);
  assert(shader.fragmentShader.includes('vec2( 0.0, 0.5 )'), 'tail and fly sprite sample different atlas rows');
  assert(shader.fragmentShader.includes('vec4 eyes = mapTexelToLinear') && shader.fragmentShader.includes('overlayHoneyfuzzle( eyes, composed )'), 'authored eyes draw on top of the patterns');
  assert.equal(S.EYE_URL, 'assets/creaturesprites/honeyfuzzle_eyes.png', 'original uploaded eye asset is reused');
  assert.equal(avatar.group.children[0], avatar.frontPlane, 'frontPlane is the yaw pivot the creature loop rotates');
  assert.equal(avatar.backPlane, null);
  avatar.update(0, 1000, 0.016, 150);
  const frameAttr = avatar.swarm.geometry.getAttribute('aFrame');
  assert.deepEqual(Array.from(frameAttr.array), Array.from({ length: avatar.swarm.count }, (_, i) => i % 3), 'wing phase stays fixed per member');
  assert.equal(new Set(Array.from(frameAttr.array)).size, 3, 'all three phases occur across the swarm');
  const u0 = avatar.swarm.material.userData.honeyfuzzle;
  assert.equal(avatar.swarm.geometry.getAttribute('aMotionA').array.length, avatar.swarm.count * 4);
  assert.equal(avatar.swarm.geometry.getAttribute('aMotionB').array.length, avatar.swarm.count * 4);
  assert(Array.from(avatar.swarm.geometry.getAttribute('aMotionA').array).every(Number.isFinite), 'per-bird motion attributes are finite');
  assert.equal(avatar.swarm.instanceMatrix.array[15], 1, 'instance matrices stay identity; motion is on the GPU');
  assert.equal(u0.uTime.value, 1);
  avatar.update(0, 1050, 0.016, 150);
  assert(Math.abs(u0.uTime.value - 1.05) < 1e-9, 'time uniform advances every frame, no 8 Hz stepping');
  const outerDepth = avatar.sideSwarms[1].position.z; // Unattached distance is the reference for all three swarm layers.
  avatar.update(0, 1230, 0.1, 150, 0.71);
  assert(Math.abs(avatar.sideSwarms[0].position.z + outerDepth * 0.71) < 1e-8, 'rear plane contracts in local -Z');
  assert(Math.abs(avatar.sideSwarms[1].position.z - outerDepth * 0.71) < 1e-8, 'front plane contracts in local +Z');
  avatar.update(0, 1400, 0.016, 150, 0.71);
  assert(Math.abs(u0.uZStep.value - 0.003 * 0.71) < 1e-6, 'per-bird Z offsets contract along with the layer spacing');
  avatar.update(0, 1430, 0.1, 150, 1);
  assert(avatar.sideSwarms[1].position.z > outerDepth * 0.71 && avatar.sideSwarms[1].position.z < outerDepth,
    'detachment smoothly expands the layer spacing instead of snapping');
  avatar.update(0, 1570, 0.2, 150, 1);
  assert(Math.abs(avatar.sideSwarms[1].position.z - outerDepth) < 1e-8, 'unattached Z spacing returns to its original value');
  frameAttr.needsUpdate = false;
  const firstPhase = avatar.swarm.material.userData.honeyfuzzle.uWingT.value;
  avatar.update(0, 1001, 0.016, 150);
  assert.equal(frameAttr.needsUpdate, false);
  assert.notEqual(avatar.swarm.material.userData.honeyfuzzle.uWingT.value, firstPhase);
  avatar.update(0, 1000 + S.WING_TICK_MS, 0.016, 150);
  assert.equal(frameAttr.needsUpdate, false);
  // Body color: uncolored swarms keep the authored mint; a colored one gets its own uniforms and can be recolored.
  assert.equal(avatar.swarm.material.userData.honeyfuzzle.uUse.value, 0);
  const tinted = S.buildAvatar(THREE, { name: 'tinted', modelWidth: 1.3, color: '#0b0b0e' });
  assert.equal(tinted.swarm.material.userData.honeyfuzzle.uUse.value, 1); assert.equal(tinted.swarm.material.userData.honeyfuzzle.uBody.value.value, '#0b0b0e');
  assert.notEqual(tinted.swarm.material.userData.honeyfuzzle, avatar.swarm.material.userData.honeyfuzzle, 'swarms never share color uniforms');
  tinted.setColor('#ece8e0'); assert.equal(tinted.swarm.material.userData.honeyfuzzle.uBody.value.value, '#ece8e0');
  assert.equal(tinted.swarm.material.userData.honeyfuzzle.uTailColor.value.value, '#ece8e0');
  tinted.setGenotype({ tailfeathers: { color: '#abcdef', enabled: true, copies: 1 }, spectacles: { color: '#123456', enabled: true, copies: 2 } });
  assert.equal(tinted.swarm.material.userData.honeyfuzzle.uTailColor.value.value, '#abcdef');
  assert.equal(tinted.swarm.material.userData.honeyfuzzle.uSpectaclesColor.value.value, '#abcdef');
  assert.equal(tinted.swarm.material.userData.honeyfuzzle.uSpectaclesUse.value, 1);
  tinted.setGenotype(null);
  assert.equal(tinted.swarm.material.userData.honeyfuzzle.uTailColor.value.value, '#ece8e0');
  assert.equal(tinted.swarm.material.userData.honeyfuzzle.uSpectaclesUse.value, 0);
  assert.equal(tinted.group.children.length, 1, 'all three planes share one root/pivot and one material');
  assert.equal(tinted.centerMemberCount, 8); assert.equal(tinted.sideMemberCount, 3);
  assert.equal(tinted.renderedMemberCount, 14, 'default swarm now draws 14 birds instead of 24');
  assert.equal(typeof S.debugSnapshot, 'function');
  assert(S.PEDAL_RATES.every(r => Number.isInteger(r * S.FLUTTER_HZ / 4 * S.WING_T_WRAP)), 'pedal clocks wrap seamlessly');
  assert(S.FLUTTER_HZ * Math.max(...S.PEDAL_RATES) < 15 && S.PEDAL_TURNS === 2, 'fastest pedal stays below the 30 FPS Nyquist limit');
  assert(S.FLUTTER_HZ > 0 && S.FLUTTER_HZ < 15, 'opacity variation avoids aliasing at 30 FPS');
  const beforeWrap = avatar.swarm.material.userData.honeyfuzzle.uWingT.value;
  avatar.update(0, 86400000 + 100, 0.016, 150);
  assert(Number.isFinite(avatar.swarm.material.userData.honeyfuzzle.uWingT.value)
    && avatar.swarm.material.userData.honeyfuzzle.uWingT.value < S.WING_T_WRAP,
    'wing clock remains bounded after a full day of continuous game runtime');
  const actor = { id: 'linked_swarm', swarmColor: '#aabbcc',
    genotype: { tailfeathers: { enabled: true, copies: 1, color: '#332211' },
      spectacles: { enabled: true, copies: 1, color: '#889900' } } }; // Exercises the real game factory's color-only constructor followed by actor collection registration.
  context.Combat = { deps: { hostileObjects: new Set(), companionObjects: new Set([actor]) } };
  const linked = S.buildAvatar(THREE, { name: actor.id, color: actor.swarmColor, count: 6 });
  linked.update(0, 1234, 0.016, 150);
  assert.equal(linked.swarm.material.userData.honeyfuzzle.uTailColor.value.value, '#332211', 'the wild/companion bridge acquires secondary pigments');
  assert.equal(linked.swarm.material.userData.honeyfuzzle.uSpectaclesUse.value, 1);
  assert(S.debugSnapshot().linkedActors > 0, 'mobile snapshot includes actor link count');
  linked.dispose();
  assert.equal(S.DEFAULT_MEMBER_COUNT, tinted.memberCount, 'default swarm size');
  avatar.dispose();
  assert.equal(avatar.swarm.geometry.disposed, true);
  assert(avatar.sideSwarms.every(side => side.geometry.disposed), 'every layer geometry is released');
  assert.doesNotThrow(() => avatar.dispose());
}

// ---- optional overlays fail safely without hiding all swarm bodies ---------------------------
{
  const THREE = fakeThree();
  const context = sandbox({
    Image: class {
      constructor() { this.width = 478; this.height = 399; }
      set src(url) {
        if (url.endsWith('honeyfuzzle_spectacles.png')) this.onerror(new Error('test: missing optional art'));
        else this.onload();
      }
    },
    document: { createElement: () => ({
      getContext: () => ({ drawImage() {} }),
    }) },
  });
  load(context, 'docs/js/honeyfuzzle-swarm.js');
  const swarm = context.HoneyfuzzleSwarm;
  swarm.ensureAtlas(THREE).then(() => {
    const info = swarm.debugSnapshot();
    assert.equal(info.atlasReady, true, 'the main swarm atlas survives missing optional spectacles art');
    assert.equal(info.assetWarnings.length, 1, 'mobile diagnostics report the missing optional marking');
    assert.match(info.assetWarnings[0], /spectacles/);
  }).catch(error => { throw error; });
}

// ---- genotype portraits / chatheads use the same layer ordering --------------------------
{
  const context = sandbox();
  const makeCanvas = () => {
    const canvas = { width: 0, height: 0, layers: [] }; // One in-memory mock canvas per compositor output or recolor pass.
    canvas.getContext = () => ({
      drawImage(image) { canvas.layers.push(image.label || image.layers?.join('+') || 'unknown'); },
      getImageData() { return { data: new Uint8ClampedArray(canvas.width * canvas.height * 4) }; },
      putImageData() {},
    });
    return canvas;
  };
  context.document = { currentScript: null, createElement: makeCanvas };
  context.Image = class {
    constructor() { this.width = this.naturalWidth = 478; this.height = this.naturalHeight = 399; }
    set src(url) { this.label = url; this.onload(); }
  };
  context.ColorFill = { shadeFillPixels() {} }; // Only draw order is inspected; normal pigment math is tested elsewhere.
  context.fetch = async () => ({ json: async () => ({}) }); // No per-species base-mask file is required for full sprite recolor.
  load(context, 'docs/js/creature-genetics-render.js');
  const renderer = context.CreatureGeneticsRender;
  assert.deepEqual(Array.from(renderer.SPECIES.honeyfuzzle.underlayPatterns), ['tailfeathers'], 'static portraits register the tail as a background layer');
  assert.equal(renderer.patternUrl('honeyfuzzle', 'spectacles', 'run1'), 'assets/creaturesprites/patterns/honeyfuzzle_spectacles.png');
  const genotype = { base: { color: '#123456' },
    tailfeathers: { color: '#654321', enabled: true, copies: 1 },
    spectacles: { color: '#445566', enabled: true, copies: 1 } }; // Confirms secondary pigment appears in the shared genotype cache signature.
  assert.match(renderer.genotypeSignature('honeyfuzzle', genotype), /tailfeathers:#654321/);
  renderer.composeFrame('honeyfuzzle', 'idle', genotype).then(canvas => {
    assert(canvas, 'the genotype renderer produces a honeyfuzzle portrait rather than returning null');
    assert.deepEqual(Array.from(canvas.layers), [
      'assets/creaturesprites/patterns/honeyfuzzle_tailfeathers.png',
      'assets/creaturesprites/honeyfuzzle_fly1.png',
      'assets/creaturesprites/patterns/honeyfuzzle_spectacles.png',
      'assets/creaturesprites/honeyfuzzle_eyes.png',
    ], 'tail, body, spectacles and original untinted eyes are composited in that order for portraits');
    return renderer.composeFrame('honeyfuzzle', 'run2', null);
  }).then(canvas => {
    assert.deepEqual(Array.from(canvas.layers), [
      'assets/creaturesprites/patterns/honeyfuzzle_tailfeathers.png',
      'assets/creaturesprites/honeyfuzzle_fly3.png',
      'assets/creaturesprites/honeyfuzzle_eyes.png',
    ], 'the default tail and authored eyes remain visible without genes or spectacles');
  }).catch(error => { throw error; });
}

// ---- fixed Medium size / companion role -------------------------------------------------
{
  const context = sandbox({ SCRATCHBONES_CONFIG: { game: { creatureGenetics: { palettes: { default: [{ id: 'mint', name: 'Mint', hex: '#aabbcc', weight: 1 }, { id: 'gold', name: 'Gold', hex: '#aabb44', weight: 1 }] } }, livestock: {}, wildlife: {} } }, __farmLog() {}, addEventListener() {} });
  load(context, 'docs/js/creature-genetics.js');
  const CREATURE_DB = { honeyfuzzle: { label: 'Honeyfuzzle Swarm', defaultSizeClass: 'medium', fixedSizeClass: 'medium' }, drenkirra: { defaultSizeClass: 'large' } };
  context.CreatureGenetics.init({ clamp: (v, a, b) => Math.max(a, Math.min(b, v)), CREATURE_DB });
  for (const sizeClass of ['small', 'large', 'bogus', undefined]) {
    assert.equal(context.CreatureGenetics.stableEntryRole({ kind: 'honeyfuzzle', genotype: { sizeClass } }), 'companion', `honeyfuzzle is always a companion (${sizeClass})`);
  }
  assert.equal(context.CreatureGenetics.stableEntryRole({ kind: 'drenkirra', genotype: { sizeClass: 'small' } }), 'shoulderPet', 'other species keep their Size gene');
  assert.equal(context.CreatureGenetics.defaultLivestockName('honeyfuzzle'), 'Honeyfuzzle Swarm', 'worded as a swarm');
  const genes = context.CreatureGenetics.makeDefaultGenotype('honeyfuzzle');
  assert(genes?.base?.color && genes?.tailfeathers && genes?.spectacles, 'honeyfuzzle has inheritable markings');
  assert.equal(genes.sizeClass, 'medium');
}

// ---- colors by region ---------------------------------------------------------------------------
{
  const context = sandbox();
  load(context, 'docs/config/scratchbones-config.js');
  load(context, 'docs/js/honeyfuzzle-colors.js');
  const C = context.HoneyfuzzleColors;
  const regions = C.regionPalettes();
  const all = [...regions.temperate, ...regions.tropical, ...regions.ominous];
  assert.equal(new Set(all).size, all.length, 'a color belongs to exactly one region');
  // Every body color an existing species can have is somewhere in the master palette.
  const speciesHex = Object.values(context.SCRATCHBONES_CONFIG.game.creatureGenetics.palettes).flat().map(entry => entry.hex.toLowerCase());
  assert(speciesHex.length >= 40);
  for (const hex of speciesHex) assert(all.includes(hex), `species color ${hex} is available to honeyfuzzles`);
  for (const region of C.REGIONS) assert(regions[region].length >= 10, `${region} has a broad palette`);
  // Northern Cliffs: temperate. Cloud Forest: tropical. Eastern Mire: ominous. Everything else: all three.
  assert.deepEqual(Array.from(C.zonePalette('map_northern_cliffs')), Array.from(regions.temperate));
  assert.deepEqual(Array.from(C.zonePalette('map_southern_cloud_forest')), Array.from(regions.tropical));
  assert.deepEqual(Array.from(C.zonePalette('map_eastern_mire')), Array.from(regions.ominous));
  assert.equal(C.zonePalette('map_dev_arena').length, all.length);
  assert.equal(C.zonePalette('map_western_slope').length, 0, 'no honeyfuzzles on the Western Slope');
  assert.equal(C.pickForKey('map_western_slope', 'x'), null);
  const hsl = hex => C.hexToHsl(hex);
  // Tropical: vivid parrot colors, nothing dull. The whole Drenkirra palette lands here.
  for (const hex of regions.tropical) assert(hsl(hex).s >= 0.55 && hsl(hex).l > 0.3, `${hex} is a vivid tropical color`);
  for (const entry of context.SCRATCHBONES_CONFIG.game.creatureGenetics.palettes.drenkirra) assert(regions.tropical.includes(entry.hex.toLowerCase()), `${entry.hex} (Drenkirra) is tropical`);
  // Eastern Mire: blacks, greys, whites and the darkest greens through violets; no bright colors.
  for (const hex of regions.ominous) {
    const { h, s, l } = hsl(hex);
    assert(s < 0.12 || l > 0.85 || l < 0.32 && (h >= 75 && h <= 300 || l < 0.25), `${hex} is an ominous color`);
  }
  assert(regions.ominous.some(hex => hsl(hex).l < 0.1), 'includes true blacks');
  assert(regions.ominous.some(hex => hsl(hex).l > 0.85), 'includes whites');
  assert(regions.ominous.some(hex => hsl(hex).s < 0.12 && hsl(hex).l > 0.3 && hsl(hex).l < 0.7), 'includes greys');
  for (const [lo, hi] of [[75, 165], [165, 255], [255, 300]]) assert(regions.ominous.some(hex => { const c = hsl(hex); return c.s >= 0.12 && c.h >= lo && c.h <= hi && c.l < 0.32; }), `includes a darkest shade at hue ${lo}-${hi}`);
  // Temperate: muted, earthy and classic songbird colors, no blacks/whites and no tropical neons.
  for (const hex of regions.temperate) assert(hsl(hex).l >= 0.2 && hsl(hex).s >= 0.12 && !(hsl(hex).s >= 0.6 && hsl(hex).l >= 0.38 && hsl(hex).l <= 0.72 && !C.AUTHORED.temperate.includes(hex)), `${hex} is a temperate color`);
  // One stump, one color, always; and different stumps vary.
  assert.equal(C.pickForKey('map_northern_cliffs', 'a:hive:1,2'), C.pickForKey('map_northern_cliffs', 'a:hive:1,2'));
  const picked = new Set(Array.from({ length: 200 }, (_, i) => C.pickForKey('map_eastern_mire', `hive:${i}`)));
  assert(picked.size >= 8 && [...picked].every(hex => regions.ominous.includes(hex)), 'hives in one region vary within that region\'s palette');
  // Egg colors queue per world and survive in order.
  C.queueEggColors('w1', ['#111111', '#222222']); C.queueEggColors('w2', ['#333333']);
  assert.equal(C.takeEggColor('w1'), '#111111'); assert.equal(C.takeEggColor('w2'), '#333333'); assert.equal(C.takeEggColor('w1'), '#222222'); assert.equal(C.takeEggColor('w1'), null);
  C.queueEggColors('legacy', ['#112233']);
  assert.equal(C.takeEggAppearance('legacy').color, '#112233', 'old hex-only queues migrate to appearance objects without losing color');
  const eggGenes = { base: { color: '#333333' }, tailfeathers: { color: '#008899', enabled: true, copies: 1 } };
  C.queueEggAppearances('genetic', [{ color: '#ffeedd', genotype: eggGenes }]);
  const storedEgg = C.takeEggAppearance('genetic');
  assert.equal(storedEgg.color, '#ffeedd'); assert.equal(storedEgg.genotype.tailfeathers.color, '#008899', 'inherited markings survive the save-backed egg queue');
  assert.equal(C.takeEggAppearance('genetic'), null, 'one appearance consumed per placed egg');
  // A legacy egg and a newly captured queen can be in the same bag without swapping coats.
  C.queueEggAppearances('mixed', [{ color: '#112233', genotype: { base: { color: '#112233' } } }]);
  C.queueQueenAppearances('mixed', [{ color: '#aabbcc', genotype: { tailfeathers: { color: '#99bb33', enabled: true, copies: 1 } } }]);
  assert.equal(C.takeQueenAppearance('mixed').color, '#aabbcc', 'queen consumes its own lineage, not the older egg queue');
  assert.equal(C.takeEggAppearance('mixed').color, '#112233', 'the legacy egg retains its original saved lineage');
  assert.equal(C.takeQueenAppearance('mixed'), null, 'one queen consumes exactly one queen appearance');
  assert.equal(C.takeEggAppearance('mixed'), null, 'legacy egg queue is separately exhausted');
  C.queueQueenAppearances('other-world', [{ color: '#997755' }]);
  assert.equal(C.takeQueenAppearance('mixed'), null, 'queen lineage does not bleed across worlds');
  assert.equal(C.takeQueenAppearance('other-world').color, '#997755');
}

// ---- hive stumps ----------------------------------------------------------------------------
const TileType = { GRASS: 'grass', SHRUB: 'shrub' };
function hiveWorld({ night = false } = {}) {
  const context = sandbox();
  load(context, 'docs/config/scratchbones-config.js');
  load(context, 'docs/js/honeyfuzzle-colors.js');
  load(context, 'docs/js/honeyfuzzle-hives.js');
  const grid = Array.from({ length: 12 }, () => Array.from({ length: 12 }, () => ({ type: TileType.GRASS })));
  grid[4][5] = { type: TileType.SHRUB, floraKind: 'beehive' };
  grid[8][2] = { type: TileType.SHRUB, floraKind: 'bush' };
  const tiles = [];
  grid.forEach((row, r) => row.forEach((tile, c) => tiles.push({ c, r, ...tile })));
  const state = { night, nowMs: 0, area: 'map_test', created: [], toasts: 0, removedVisual: 0, saves: 0, inventory: {}, felled: new Map(), calendar: { day: 3 }, hostile: new Set() };
  context.performance.now = () => state.nowMs; // Monotonic active-game clock used to verify the precise 15-second hive respawn.
  const player = { x: 5.5 * 40, y: 6.5 * 40 };
  context.HoneyfuzzleHives.init({
    TILE: 40, TileType, player, calendar: state.calendar, inventory: state.inventory, hostileObjects: state.hostile, rnd: () => 0.5,
    zoneLayouts: new Map([['map_test', { tiles }]]), felledPersist: state.felled,
    getCurrentArea: () => state.area, isZoneArea: id => id.startsWith('map_'), getGrid: () => grid, getWorldId: () => 'w1',
    getVegetationGroup: () => ({ name: 'stump' }), isNightTime: () => state.night,
    makeCreatureEntity: (kind, x, y, opts) => { const c = { kind, x, y, health: 10, def: { moveSpeed: 100 }, avatarRef: { group: { visible: true } }, ...opts }; state.created.push(c); return c; },
    // The stump tile is solid: movement toward its centre stops at its edge (0.6 tile out), like the real collision.
    moveCreatureToward: (c, tx, ty, speed, dt) => { const d = Math.hypot(tx - c.x, ty - c.y); const s = Math.max(0, Math.min(d - 0.6 * 40, speed * dt)); c.x += (tx - c.x) / d * s; c.y += (ty - c.y) / d * s; },
    updateCreatureMesh() {}, updateCreatureAnimFrame() {},
    removeZoneVegetationVisual: () => { state.removedVisual++; return true; },
    buildInventoryGrid() {}, refreshActionBar() {}, refreshItemScroll() {}, saveMemberWorldData() { state.saves++; },
  });
  return { H: context.HoneyfuzzleHives, grid, state, player, context };
}
{
  const { H, grid, state, player, context } = hiveWorld(); // Shared simulated player is used by the dusk attachment test below.
  assert.deepEqual(Array.from(H.hivesInLayout({ tiles: [{ c: 5, r: 4, floraKind: 'beehive' }, { c: 1, r: 1, floraKind: 'bush' }] }), h => `${h.col},${h.row}`), ['5,4'], 'only beehive stumps count');
  assert.equal(H.senseTargets({}).length, 1, 'a live hive stump is registered for Sense Mode even when no swarm is present');
  // A: by day, exactly one swarm comes out of the stump, near it, and it is not duplicated.
  H.ensureCurrentZone(); H.ensureCurrentZone();
  assert.equal(state.created.length, 1);
  const swarm = state.created[0];
  assert.equal(swarm.kind, 'honeyfuzzle'); assert.equal(swarm.hiveKey, 'map_test:hive:5,4');
  assert(H && context.HoneyfuzzleColors.zonePalette('map_test').includes(swarm.swarmColor), 'the swarm gets a color from its zone palette');
  assert.equal(swarm.homeX, 5.5 * 40); assert.equal(swarm.homeY, 4.5 * 40);
  assert(Math.hypot(swarm.x - swarm.homeX, swarm.y - swarm.homeY) < 40 * 2);
  assert.equal(H.control(swarm, 0.1), false, 'by day the generic wildlife AI runs');
  // Dusk: live swarms attached to a victim are still combat-owned; a hive cannot steal their updates.
  state.night = true;
  swarm.x = swarm.homeX + 160; swarm.y = swarm.homeY;
  swarm._attachment = { stage: 'approach', host: player }; // Attaching begins before an actual rider hits the player.
  assert.equal(H.control(swarm, 0.1), false, 'a night hive cannot override a pending Swarm approach');
  swarm._attachment.stage = 'attached';
  assert.equal(H.control(swarm, 0.1), false, 'attached Swarm combat and player rescue continue even after dusk');
  assert.equal(swarm._hiveTucked, undefined, 'an attached swarmer cannot be hidden in a stump');
  swarm._attachment = null;
  // Once it detaches, the ordinary overnight return resumes.
  let guard = 0;
  while (!swarm._hiveTucked && guard++ < 400) assert.equal(H.control(swarm, 0.1), true, 'hive-controlled while returning');
  assert.equal(swarm._hiveTucked, true); assert.equal(swarm.avatarRef.group.visible, false);
  assert.equal(H.control(swarm, 0.1), true, 'tucked swarm stays frozen overnight');
  // Dawn: out it comes again.
  state.night = false;
  const tuckedAt = [swarm.x, swarm.y];
  assert.equal(H.control(swarm, 0.1), false); assert.equal(swarm._hiveTucked, false); assert.equal(swarm.avatarRef.group.visible, true);
  // Distance LOD only reapplies visibility on a far/near transition: a morning wake must not reveal a far-hidden swarm.
  swarm._hiveTucked = true; swarm._wildlifeVisualLodHidden = true; swarm.avatarRef.group.visible = false; swarm._ringHud = { visible: true };
  assert.equal(H.control(swarm, 0.1), false);
  assert.equal(swarm.avatarRef.group.visible, false, 'a far-hidden swarm stays hidden when it wakes');
  assert.equal(swarm._ringHud.visible, false, 'no lone resource ring under a hidden swarm');
  swarm._wildlifeVisualLodHidden = false; delete swarm._ringHud; swarm.avatarRef.group.visible = true;
  assert.deepEqual([swarm.x, swarm.y], tuckedAt, 'it emerges where it tucked in (beside the solid stump), not inside it');
  // No spawns at night.
  const night = hiveWorld({ night: true }); night.H.ensureCurrentZone();
  assert.equal(night.state.created.length, 0);
  // Leaving the zone clears its hostiles without killing anything. Coming back at night must not wake a swarm
  // nobody attacked (it used to be mistaken for a defeated defender and respawned provoked); it returns by day.
  {
    const w = hiveWorld({ night: false });
    w.H.ensureCurrentZone();
    assert.equal(w.state.created.length, 1, 'daytime visit spawns the swarm');
    w.state.hostile.delete(w.state.created[0]); // clearHostileObjects() on the area change.
    w.state.night = true;
    w.state.nowMs = 1000; w.H.ensureCurrentZone();
    w.state.nowMs = 40000; w.H.ensureCurrentZone();
    assert.equal(w.state.created.length, 1, 'returning at night does not spawn a provoked swarm for an unloaded one');
    w.state.night = false;
    w.H.ensureCurrentZone();
    assert.equal(w.state.created.length, 2, 'the swarm is back once it is day');
    assert.notEqual(w.state.created[1]._hiveNightProvoked, true, 'a merely unloaded swarm is not provoked');
  }
  // Out of range: stumps far from the player stay empty.
  const far = hiveWorld(); far.player.x = 5000; far.player.y = 5000; far.H.ensureCurrentZone();
  assert.equal(far.state.created.length, 0);

  // B/C: aiming + the long hold target.
  assert.equal(H.getAimedHive(1, 1), null, 'plain grass is not a hive');
  assert.equal(H.getAimedHive(5, 5).col, 5, 'a reticle one tile off the stump still targets it');
  assert.equal(H.getAimedHive(5, 7), null, 'but not from two tiles away');
  const target = H.getHoldTarget(5, 4);
  assert(target && target.holdSeconds >= 4, 'harvesting is a long hold');
  assert.equal(H.getHoldTarget(8, 2), null, 'a bush is not a hive');
  state.calendar.day = 3;
  const result = target.onAction('obj_loot_corpse');
  assert.equal(result.ok, true, result.message);
  assert.equal(result.queens, 1, 'exactly one queen per harvested hive');
  assert.equal(state.inventory.honeyfuzzleQueen, 1);
  const stumpColor = swarm.swarmColor;
  assert.equal(context.HoneyfuzzleColors.takeQueenAppearance('w1')?.color, stumpColor, 'the queen carries her hive color');
  assert.equal(context.HoneyfuzzleColors.takeQueenAppearance('w1'), null, 'one queued appearance per queen');
  assert(state.inventory.honey >= H.HONEY_MIN && state.inventory.honey <= H.HONEY_MAX, 'honey arrives with the queen');
  assert.equal(grid[4][5].type, TileType.GRASS, 'the stump collapses');
  assert.equal(grid[4][5].floraKind, 'beehive', 'the same stump is what regrows later');
  const entries = state.felled.get('map_test');
  assert.equal(entries.length, 1); assert.equal(entries[0].regrowDays, H.HIVE_REGROW_DAYS); assert(entries[0].regrowDays > 7, 'a hive regrows slower than a tree');
  assert.equal(state.removedVisual, 1);
  assert.equal(H.harvest('map_test', 5, 4).ok, false, 'a collapsed stump cannot be harvested twice');
  assert.equal(H.getHoldTarget(5, 4), null);
  assert.equal(H.senseTargets({}).length, 0, 'collapsed hives no longer highlight');
  assert.equal(swarm.hiveKey, null, 'its swarm is homeless');
  state.night = true; assert.equal(H.control(swarm, 0.1), false, 'a homeless swarm has no hive to return to');
}
{
  // Every roll yields exactly one queen; only the honey quantity varies.
  const { H } = hiveWorld();
  for (let i = 0; i <= 100; i++) { const r = H.rollHarvest(() => i / 100 * 0.999999); assert(r.queens === 1 && r.honey >= H.HONEY_MIN && r.honey <= H.HONEY_MAX); }
  // A full queen inventory refuses rather than eating the stump.
  const stale = hiveWorld(); stale.state.area = 'map_other';
  assert.equal(stale.H.harvest('map_test', 5, 4).ok, false, 'stale area cannot harvest the current grid');
  stale.state.area = 'map_test'; stale.player.x = 9999;
  assert.equal(stale.H.harvest('map_test', 5, 4).ok, false, 'out-of-reach hive cannot commit');
  assert.equal(stale.grid[4][5].type, TileType.SHRUB);
  const full = hiveWorld(); full.state.inventory.honeyfuzzleQueen = full.context.InventoryStacks.MAX_TOTAL;
  assert.equal(full.H.harvest('map_test', 5, 4).ok, false); assert.equal(full.grid[4][5].type, TileType.SHRUB, 'a refused harvest leaves the stump standing');
}

{
  // No honeyfuzzles on the Western Slope: no swarm spawns and its stumps are not harvestable hives.
  const west = hiveWorld();
  west.state.area = 'map_western_slope';
  west.context.HoneyfuzzleHives.ensureCurrentZone();
  assert.equal(west.state.created.length, 0);
  assert.equal(west.context.HoneyfuzzleHives.getAimedHive(5, 4), null);
  assert.equal(west.context.HoneyfuzzleHives.getHoldTarget(5, 4), null);
  assert.equal(west.context.HoneyfuzzleHives.senseTargets({}).length, 0, 'excluded Western Slope scenery is never a hive highlight');
  assert.equal(west.context.HoneyfuzzleColors.zonePalette('map_western_slope').length, 0);
}

// ---- Swarm replacement and nighttime hive theft ---------------------------
{
  const { H, state } = hiveWorld();
  H.ensureCurrentZone();
  assert.equal(state.created.length, 1);
  state.created[0].health = 0; // Ordinary combat defeats the current defender.
  assert.equal(H.recordDefeat(state.created[0]), true, 'first observed death starts the countdown');
  state.nowMs = 14999; H.ensureCurrentZone();
  assert.equal(state.created.length, 1, 'no replacement before 15 seconds');
  state.nowMs = 15000; H.ensureCurrentZone();
  assert.equal(state.created.length, 2, 'replaced after exactly 15 seconds while stump stands');
  H.ensureCurrentZone();
  assert.equal(state.created.length, 2, 'one replacement, no duplicates');
  assert.equal(H.debugSnapshot().activeRespawns, 0, 'old corpse cannot restart a timer while a living replacement exists');
  state.nowMs = 20000; H.ensureCurrentZone();
  assert.equal(H.debugSnapshot().activeRespawns, 0, 'stale corpse remains harmless across later spawn checks');
  assert.equal(H.recordDefeat(state.created[0]), false, 'a duplicate lethal event from an old corpse cannot reset the replacement clock');
  state.created[1].health = 0; H.recordDefeat(state.created[1]);
  H.harvest('map_test', 5, 4); // Removes the hive permanently until regrowth.
  state.nowMs = 31000; H.ensureCurrentZone();
  assert.equal(state.created.length, 2, 'a collapsed hive cannot respawn its defender');
}
{
  const { H, state, context } = hiveWorld({ night: true });
  H.ensureCurrentZone();
  assert.equal(state.created.length, 0, 'ordinary nocturnal hive never creates a daytime defender');
  const target = H.getHoldTarget(5, 4);
  let holdStarts = 0;
  const originalHoldStart = target.onHoldStart;
  target.onHoldStart = () => { holdStarts++; return originalHoldStart(); };
  load(context, 'docs/js/corpse-hold-loot.js');
  load(context, 'docs/js/world-action-input-claims.js');
  const router = context.GameplayInputRouter;
  let held = true, aimed = target, action = 'hive_harvest';
  context.CorpseHoldLoot.init({
    getActionHeldDown: () => held, getActiveAction: () => action,
    getAimedHoldHive: () => aimed, getAimedHoldCorpse: () => { throw Error('Hive hold must not search corpses'); }, showToast() {},
  });
  router.beginContextPress('wrong-input', 'action1', 'hive_harvest');
  context.CorpseHoldLoot.update(6);
  assert.equal(state.created.length, 0, 'ordinary Action 1 cannot start a hive hold even with stale activeAction');
  router.endContextPress('wrong-input');
  router.beginContextPress('world-input', 'interactA', 'hive_harvest', target.id);
  context.CorpseHoldLoot.update(0.1); context.CorpseHoldLoot.update(0.1);
  assert.equal(holdStarts, 1, 'night harvest provokes exactly once when the hold begins');
  assert.equal(state.created.length, 1, 'the night harvest attempt spawns a defending swarm before any honey is taken');
  const defender = state.created[0];
  assert.equal(defender.state, 'chase');
  assert.equal(defender._hiveNightProvoked, true);
  assert.equal(H.control(defender, 0.1), false, 'night defender stays engaged instead of returning to hive');
  assert.equal(defender.avatarRef.group.visible, true, 'night defender remains visible');
  target.onHoldStart(); // Repeat attempts use the existing swarm.
  assert.equal(state.created.length, 1);
  action = 'slash'; context.CorpseHoldLoot.update(0.1);
  assert(context.CorpseHoldLoot.debugSnapshot().holdT > 0.2, 'HUD action changes cannot steal the routed hive hold');
  aimed = null; context.CorpseHoldLoot.update(0.1);
  aimed = target; context.CorpseHoldLoot.update(6);
  assert.equal(state.inventory.honeyfuzzleQueen, undefined, 'losing aim cancels the hold until release');
  router.endContextPress('world-input'); held = false; action = 'hive_harvest'; context.CorpseHoldLoot.update(0);
  defender.health = 0; H.recordDefeat(defender);
  assert.equal(target.onHoldStart(), false, 'night retry cannot bypass a defeated defender cooldown');
  assert.equal(state.created.length, 1);
  state.nowMs = 15000; H.ensureCurrentZone();
  assert.equal(state.created.length, 2, 'a defeated nighttime defender also respawns after 15 seconds');
  assert.equal(state.created[1]._hiveNightProvoked, true);
}
{
  const { H, state, context, grid } = hiveWorld();
  load(context, 'docs/js/world-action-input-claims.js'); load(context, 'docs/js/corpse-hold-loot.js');
  const router = context.GameplayInputRouter, timer = context.CorpseHoldLoot;
  const target = H.getHoldTarget(5, 4);
  let aimed = target, combat = false;
  router.configure({isInCombat: () => combat});
  timer.init({getActiveAction: () => 'hive_harvest', getActionHeldDown: () => true, getAimedHoldHive: () => aimed});
  const press = () => router.beginContextPress('same-source', 'interactA', 'hive_harvest', target.id);
  const release = () => router.endContextPress('same-source');
  press(); timer.update(4); release(); press(); timer.update(1);
  assert.equal(timer.debugSnapshot().holdT, 1, 'release/repress between frames starts fresh');
  assert.equal(state.inventory.honeyfuzzleQueen, undefined);
  release(); press(); aimed = {...target,id:'other-stump'}; timer.update(5); aimed = target; timer.update(5);
  assert.equal(state.inventory.honeyfuzzleQueen, undefined, 'target changed before first tick cannot harvest either stump');
  release(); press(); timer.interrupt(); timer.update(5);
  assert.equal(state.inventory.honeyfuzzleQueen, undefined, 'hit before first tick cancels the captured press');
  release(); press(); timer.update(2); combat = true; timer.update(1); combat = false; timer.update(1.9);
  assert.equal(state.inventory.honeyfuzzleQueen, undefined, 'combat transitions do not skip the hold duration');
  combat = true; timer.update(0.2);
  assert.equal(state.inventory.honeyfuzzleQueen, 1, 'valid routed press completes after five seconds');
  assert.equal(grid[4][5].type, TileType.GRASS);
  timer.update(10); assert.equal(state.inventory.honeyfuzzleQueen, 1, 'one harvest per press');
}
{
  const { H, state, grid } = hiveWorld({night:true});
  state.night = false; H.ensureCurrentZone(); state.night = true;
  state.created[0].health = 0; // No event/scan has observed this death yet.
  assert.equal(H.onHarvestAttempt('map_test',5,4), false, 'night wake checks unobserved lethal damage before replacement');
  assert.equal(state.created.length,1);
  grid[5][5] = {type:TileType.SHRUB, floraKind:'beehive'};
  assert.equal(H.getAimedHive(5,4).row,4, 'exact aimed hive wins over a nearer adjacent hive');
}

// ---- Honeyfuzzle House (FarmProduction building) --------------------------------------------
{
  const values = new Map();
  const inventory = { honeyfuzzleQueen: 1, growthTonic: 1 };
  const calendar = { day: 1, time01: 0 };
  const objects = new Map();
  let livestock = [], saves = 0, allowed = true;
  const context = sandbox({ localStorage: { getItem: key => values.get(key) || null, setItem: (key, value) => values.set(key, value) } });
  context.AuthoredFurniture = { load: async () => ({ parts: [] }), buildGroup: () => ({ userData: {}, position: { set() {} }, traverse() {} }) };
  load(context, 'docs/config/farm-specializations.js');
  load(context, 'docs/js/item-processing.js');
  load(context, 'docs/js/farm-production.js');
  load(context, 'docs/js/honeyfuzzle-colors.js'); // Both old egg and new queen queues are available in the same save.
  load(context, 'docs/js/honeyfuzzle-house.js');
  const def = context.FARM_SPECIALIZATIONS_CONFIG.buildings.honeyfuzzleHouse;
  assert.equal(def.w, 1); assert.equal(def.h, 1, 'a 1x1 building');
  assert(def.price > 0 && def.planItem === 'honeyfuzzleHousePlan', 'sold from the carpenter as a plan');
  context.FarmBuildings = { canPlaceAt: (col, row, w, h) => col >= 0 && row >= 0 && col + w <= 20 && row + h <= 20 && !objects.has(col + ',' + row), clearFootprint() {} };
  context.CreatureGenetics = { defaultLivestockName: () => 'Honeyfuzzle Swarm' };
  context.FarmPanel = { cancelBarnPlacement() {}, render() {} };
  context.FarmWorldSettings = { read: () => ({ meta: {}, world: null }), current: () => ({}) };
  const itemDefs = {};
  const shared = { calendar, inventory, ITEM_DEFS: itemDefs, cropData: {}, COLS: 20, ROWS: 20, TileType: {}, MAX_WATER: 3, scene: { add() {}, remove() {} }, worldObjects: objects,
    hasFarmPermission: () => allowed, isFarmOwner: () => allowed, showToast() {}, debugLog() {}, getGrid: () => [], saveFarmLayout: () => { saves++; return true; }, saveMemberWorldData() {},
    loadStorage: () => ({}), saveStorage() {}, consumeInput: () => 3, surfaceY: () => 0, markOutline() {} };
  context.ItemProcessing.init({ ITEM_DEFS: itemDefs, cropData: {}, getActiveInventoryItem: () => null });
  context.FarmProduction.init(shared);
  context.HoneyfuzzleHouse.init({ ...shared, THREE: null, getCamera: () => null, getCurrentArea: () => 'farm', loadWorldLivestock: () => livestock, saveWorldLivestock: list => { livestock = list; },
    surfaceY: () => 0, refreshInventory() {} });
  const house = context.HoneyfuzzleHouse;
  assert.equal(itemDefs.honeyfuzzleHousePlan.label, 'Honeyfuzzle House Plan');
  inventory.honeyfuzzleHousePlan = 1;
  context.FarmProduction.arm('honeyfuzzleHouse');
  assert.equal(context.FarmProduction.placeAt(3, 3).ok, true);
  assert.equal(inventory.honeyfuzzleHousePlan, 0, 'the plan is consumed');
  assert.equal(objects.get('3,3').type, 'farm_production');
  assert.equal(objects.get('3,3').getButtons()[0].label, 'Manage Honeyfuzzle House', 'managed from outside; there is no enter action');
  assert.equal(context.FarmProduction.placeAt(3, 3), null, 'placement mode ended');
  const entry = context.FarmProduction.entries()[0];
  assert.equal(house.phase(entry), 'empty');
  // Placing a queen takes it from the bag; colony formation is exercised on fresh houses below.
  assert.equal(house.placeQueen(entry).ok, true);
  assert.equal(inventory.honeyfuzzleQueen, 0);
  assert.equal(house.phase(entry), 'queen');
  assert.equal(house.placeQueen(entry).ok, false, 'an occupied house takes no second queen');
  const oldHouse = { id: 'legacy-house', key: 'honeyfuzzleHouse',
    house: { egg: { placedAt: 1, hatchAt: 3, color: '#336633' }, livestockId: null } };
  assert.equal(house.phase(oldHouse), 'queen', 'old saved in-house eggs migrate to queens');
  assert.equal(oldHouse.house.queen.readyAt, 3, 'old saved colony countdown remains unchanged');
  assert.equal('egg' in oldHouse.house, false, 'migrated saves no longer serialize an egg slot');
  const legacyBagHouse = { id: 'legacy-bag', key: 'honeyfuzzleHouse' };
  inventory.fertileHoneyfuzzleEgg = 1;
  assert.equal(house.placeQueen(legacyBagHouse).ok, true, 'old bag eggs still found colonies');
  assert.equal(inventory.fertileHoneyfuzzleEgg, 0, 'the legacy item is consumed, not duplicated');
  const colors = context.HoneyfuzzleColors;
  colors.queueEggAppearances('local', [{ color: '#112233', genotype: { base: { color: '#112233' } } }]);
  colors.queueQueenAppearances('local', [{ color: '#ccddee', genotype: { tailfeathers: { color: '#aa9922' } } }]);
  inventory.honeyfuzzleQueen = 1; inventory.fertileHoneyfuzzleEgg = 1; // Both types in one bag.
  const mixedQueenHouse = { id: 'queen-mixed', key: 'honeyfuzzleHouse' };
  const mixedEggHouse = { id: 'egg-mixed', key: 'honeyfuzzleHouse' };
  assert.equal(house.placeQueen(mixedQueenHouse).ok, true);
  assert.equal(mixedQueenHouse.house.queen.color, '#ccddee', 'new queen receives the queen-only genetics');
  assert.equal(mixedQueenHouse.house.queen.genotype.tailfeathers.color, '#aa9922');
  assert.equal(house.placeQueen(mixedEggHouse).ok, true);
  assert.equal(mixedEggHouse.house.queen.color, '#112233', 'old egg keeps its legacy genetics');
  assert.equal(mixedEggHouse.house.queen.genotype.base.color, '#112233');
  colors.queueEggAppearances('local', [{ color: '#334455' }]);
  colors.queueQueenAppearances('local', [{ color: '#eecc99' }]);
  inventory.honeyfuzzleQueen = 0; inventory.fertileHoneyfuzzleEgg = 1;
  const eggFirst = { id: 'egg-first', key: 'honeyfuzzleHouse' };
  const queenSecond = { id: 'queen-second', key: 'honeyfuzzleHouse' };
  assert.equal(house.placeQueen(eggFirst).ok, true);
  assert.equal(eggFirst.house.queen.color, '#334455', 'legacy item consumes only legacy lineage even when placed first');
  inventory.honeyfuzzleQueen = 1;
  assert.equal(house.placeQueen(queenSecond).ok, true);
  assert.equal(queenSecond.house.queen.color, '#eecc99', 'queen lineage survives earlier legacy placement');

  colors.queueQueenAppearances('local', [{ color: '#111111' }, { color: '#222222', genotype: { base: { color: '#222222' } } }, { color: '#333333' }]);
  colors.queueEggAppearances('local', [{ color: '#444444' }]);
  inventory.honeyfuzzleQueen = 4; inventory.fertileHoneyfuzzleEgg = 1;
  const choices = house.placementChoices();
  assert.equal(choices.length, 5);
  assert.equal(choices[3].appearance, null, 'untracked item can be selected separately');
  const selectedEgg = { id: 'selected-egg', key: house.KEY };
  assert.equal(house.placeQueen(selectedEgg, choices[4]).ok, true);
  assert.equal(selectedEgg.house.queen.color, '#444444', 'legacy egg selectable while queens remain');
  const selectedQueen = { id: 'selected-queen', key: house.KEY };
  assert.equal(house.placeQueen(selectedQueen, choices[1]).ok, true);
  assert.equal(selectedQueen.house.queen.color, '#222222', 'select non-FIFO queen');
  assert.equal(selectedQueen.house.queen.genotype.base.color, '#222222');
  assert.equal(inventory.honeyfuzzleQueen, 3);
  const stale = { id: 'stale', key: house.KEY };
  assert.equal(house.placeQueen(stale, choices[0]).ok, false, 'stale stack count rejects selection');
  assert.equal(inventory.honeyfuzzleQueen, 3);
  const unknown = { id: 'unknown', key: house.KEY };
  assert.equal(house.placeQueen(unknown, house.placementChoices()[2]).ok, true);
  assert.equal(colors.listQueenAppearances('local').map(a => a.color).join(','), '#111111,#333333', 'unknown queen leaves tracked lineages untouched');
  assert.equal(inventory.honeyfuzzleQueen, 2);
  const remaining = house.placementChoices();
  allowed = false;
  assert.equal(house.placeQueen(stale, remaining[0]).ok, false, 'permission remains enforced');
  allowed = true;
  assert.equal(house.placeQueen(stale, remaining[1]).ok, true);
  assert.equal(stale.house.queen.color, '#333333');
  assert.equal(colors.takeQueenAppearance('local').color, '#111111');

  // The actual management menu uses the same controller detail contract as Pack/Nursery.
  const nodes = []; // Minimal DOM that tracks modal replacement, focus and slot selection.
  function element(tag) {
    const classes = new Set(), listeners = {};
    const node = { tag, children: [], style: {}, attributes: {},
      get isConnected() { return !this.removed && (!this.parent || this.parent.isConnected); },
      get firstElementChild() { return this.children[0]; },
      classList: { add: key => classes.add(key), remove: key => classes.delete(key), contains: key => classes.has(key) },
      append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } },
      replaceChildren() { for (const child of this.children) child.removed = true; this.children = []; },
      setAttribute(key, value) { this.attributes[key] = value; },
      addEventListener(key, fn) { listeners[key] = fn; },
      focus() { listeners.focus?.(); },
      fire(key) { listeners[key]?.(); },
      remove() { this.removed = true; },
    };
    nodes.push(node);
    return node;
  }
  const body = element('body');
  context.document = { body, createElement: element, createTextNode: text => ({ textContent: text }),
    getElementById: id => nodes.find(node => node.id === id && node.isConnected) };
  inventory.honeyfuzzleQueen = 13;
  inventory.fertileHoneyfuzzleEgg = 1;
  colors.queueQueenAppearances('local', [{ color: '#123456' }]);
  colors.queueEggAppearances('local', [{ color: '#abcdef' }]);
  const uiHouse = { id: 'ui-picker', key: house.KEY };
  house.open(uiHouse);
  const walk = node => [node, ...(node.children || []).flatMap(walk)];
  const buttons = () => walk(body.children.filter(node => !node.removed).at(-1)).filter(node => node.tag === 'button');
  const cards = () => buttons().filter(node => node.className === 'inv-item-box');
  assert.equal(cards().length, 12, 'portrait pages are bounded');
  assert.equal(cards()[0].attributes['data-ctrl-default'], '');
  assert.equal(cards()[0].attributes['data-ctrl-detail'], 'honeyfuzzlePlacementDetail');
  cards()[1].fire('hobunji-controller-focus');
  assert.equal(cards()[1].classList.contains('selected'), true);
  cards()[2].onclick();
  assert.equal(inventory.honeyfuzzleQueen, 13, 'focus and click only inspect');
  assert.equal(uiHouse.house.queen, null);
  buttons().find(node => node.textContent === '›').onclick();
  assert.equal(cards().length, 2);
  cards()[1].onclick();
  assert.equal(uiHouse.house.queen, null, 'selecting a legacy egg is still not placement');
  buttons().find(node => node.textContent === 'Place').onclick();
  assert.equal(uiHouse.house.queen.color, '#abcdef');
  assert.equal(inventory.fertileHoneyfuzzleEgg, 0);
  assert.equal(inventory.honeyfuzzleQueen, 13);
  const cancelHouse = { id: 'ui-cancel', key: house.KEY };
  house.open(cancelHouse);
  buttons().find(node => node.textContent === 'Close').onclick();
  assert.equal(cancelHouse.house.queen, null);
  assert.equal(inventory.honeyfuzzleQueen, 13, 'Back/Close never spends a selection');

}
{
  const inventory = { honeyfuzzleQueen: 2, growthTonic: 1 };
  const calendar = { day: 1, time01: 0 };
  let livestock = [], allowed = true, rosterUnavailable = false; // Simulates a temporary load failure without destroying an occupied house.
  const context = sandbox();
  context.AuthoredFurniture = { load: async () => ({ parts: [] }), buildGroup: () => ({ userData: {}, position: { set() {} }, traverse() {} }) };
  load(context, 'docs/config/farm-specializations.js');
  load(context, 'docs/js/item-processing.js');
  load(context, 'docs/js/farm-production.js');
  load(context, 'docs/config/scratchbones-config.js');
  load(context, 'docs/js/honeyfuzzle-colors.js');
  load(context, 'docs/js/honeyfuzzle-swarm.js');
  load(context, 'docs/js/honeyfuzzle-house.js');
  context.Image = class { set src(v) {} }; context.document = { createElement: () => ({ getContext: () => ({ drawImage() {} }) }) };
  const objects = new Map();
  context.FarmBuildings = { canPlaceAt: (col, row) => !objects.has(col + ',' + row), clearFootprint() {} };
  context.CreatureGenetics = {
    defaultLivestockName: () => 'Honeyfuzzle Swarm',
    makeDefaultGenotype: () => ({
      base: { color: '#ffffff', copies: 2 }, // Hatch replaces the dummy color with the original hive egg's color.
      tailfeathers: { color: '#bb8833', copies: 1, enabled: true }, // Inherited secondary tail pigment used by the House swarm visual.
      spectacles: { color: '#335599', copies: 1, enabled: true }, // Inherited spectacles visual shown on the spawned swarm.
    }),
  };
  context.FarmPanel = { cancelBarnPlacement() {}, render() {} };
  context.FarmWorldSettings = { read: () => ({ meta: {}, world: null }), current: () => ({}) };
  const shared = { calendar, inventory, ITEM_DEFS: {}, cropData: {}, COLS: 20, ROWS: 20, TileType: {}, MAX_WATER: 3, scene: { add() {}, remove() {} }, worldObjects: objects,
    hasFarmPermission: () => allowed, isFarmOwner: () => allowed, showToast() {}, debugLog() {}, getGrid: () => [], saveFarmLayout: () => true, saveMemberWorldData() {},
    loadStorage: () => ({}), saveStorage() {}, consumeInput: () => 3, surfaceY: () => 0, markOutline() {} };
  context.ItemProcessing.init({ ITEM_DEFS: shared.ITEM_DEFS, cropData: {}, getActiveInventoryItem: () => null });
  context.FarmProduction.init(shared);
  const added = [];
  context.HoneyfuzzleHouse.init({ ...shared, getWorldId: () => 'w1', THREE: fakeThree(), scene: { add: o => added.push(o), remove() {} }, getCamera: () => null, getCurrentArea: () => 'farm', loadWorldLivestock: () => { if (rosterUnavailable) throw new Error('temporary test load failure'); return livestock; }, saveWorldLivestock: list => { livestock = list; }, surfaceY: () => 0, refreshInventory() {} });
  const house = context.HoneyfuzzleHouse;
  const save = [{ id: 'h1', key: 'honeyfuzzleHouse', col: 2, row: 2 }, { id: 'h2', key: 'honeyfuzzleHouse', col: 6, row: 2 }];
  context.FarmProduction.load(save);
  const [a, b] = context.FarmProduction.entries();
  // Timed queen settlement. The color comes from the queue filled when its stump was harvested.
  const sourceGenes = {
    base: { color: '#cccccc', copies: 2 },
    tailfeathers: { color: '#804400', copies: 1, enabled: true },
    spectacles: { color: '#55aaee', copies: 1, enabled: true },
  }; // The captured queen retains source-hive markings through colony establishment.
  context.HoneyfuzzleColors.queueQueenAppearances('w1', [{ color: '#123a22', genotype: sourceGenes }]);
  assert.equal(house.placeQueen(a).ok, true);
  assert.equal(a.house.queen.genotype.tailfeathers.color, '#804400', 'a placed egg retains its source hive genes');
  calendar.day = 2; context.FarmProduction.tick();
  assert.equal(house.phase(a), 'queen', 'queen has not established her swarm yet');
  calendar.day = 3; calendar.time01 = 0.5; context.FarmProduction.tick();
  assert.equal(house.phase(a), 'swarm', 'the queen establishes a swarm after the wait');
  assert.equal(house.visualCount(), 1, 'a swarm hovers over the occupied house'); assert.equal(added.length, 1);
  assert.equal(livestock.length, 1);
  assert.equal(livestock[0].kind, 'honeyfuzzle'); assert.equal(livestock[0].houseId, 'h1'); assert.equal(livestock[0].barnId, null);
  assert.equal(livestock[0].lifeStage, 'adult', 'a hatched swarm is not mistaken for a Nursery baby');
  assert.equal(livestock[0].swarmColor, '#123a22', 'the hatched swarm keeps its egg\'s color');
  assert.equal(livestock[0].genotype.base.color, '#123a22', 'hatch preserves the queued egg pigment in its base genotype');
  assert.equal(livestock[0].genotype.tailfeathers.color, '#804400', 'secondary tail allele survives hatching');
  const houseMesh = added[0].children[0].children[0]; // Inspect the real swarm material attached by House.syncVisual.
  assert.equal(houseMesh.material.userData.honeyfuzzle.uTailColor.value.value, '#804400', 'house swarm displays inherited secondary tail pigment');
  assert.equal(houseMesh.material.userData.honeyfuzzle.uSpectaclesColor.value.value, '#804400', 'house swarm displays inherited spectacles pigment');
  assert.equal(house.placeQueen(a).ok, false, 'the swarm fills the house');
  // A brief failed roster read must not throw, erase the house ID or remove its visible swarm.
  rosterUnavailable = true;
  assert.doesNotThrow(() => context.FarmProduction.tick(), 'transient roster failures must not crash the farm timer');
  assert.equal(a.house.livestockId, livestock[0].id, 'the house keeps its occupant while the roster is unavailable');
  assert.equal(house.visualCount(), 1, 'a temporary roster error cannot remove the active swarm visual');
  assert.match(house.debugSnapshot().rosterReadError, /temporary test load failure/, 'mobile diagnostics surface roster failures');
  rosterUnavailable = false;
  context.FarmProduction.tick();
  assert.equal(house.debugSnapshot().rosterReadError, null, 'mobile diagnostics clear after roster recovery');
  // The house survives a save/load round trip, keeping its swarm.
  const saved = JSON.parse(JSON.stringify(context.FarmProduction.serialize()));
  assert.equal(saved.find(r => r.id === 'h1').house.livestockId, livestock[0].id);
  context.FarmProduction.load(saved);
  const reloaded = context.FarmProduction.entries().find(e => e.id === 'h1');
  assert.equal(house.phase(reloaded), 'swarm');
  // Growth Tonic establishes the queen's colony at once; it needs a tonic.
  assert.equal(house.useTonic(b).ok, false, 'nothing to hatch in an empty house');
  assert.equal(house.placeQueen(b).ok, true);
  assert(context.HoneyfuzzleColors.regionPalettes().temperate.concat(context.HoneyfuzzleColors.regionPalettes().tropical, context.HoneyfuzzleColors.regionPalettes().ominous).includes(b.house.queen.color), 'an egg with no queued color rolls one from the master palette');
  inventory.growthTonic = 0;
  assert.equal(house.useTonic(b).ok, false, 'no tonic, no instant hatch');
  inventory.growthTonic = 1;
  assert.equal(house.useTonic(b).ok, true);
  assert.equal(inventory.growthTonic, 0); assert.equal(house.phase(b), 'swarm'); assert.equal(livestock.length, 2); assert.equal(house.visualCount(), 2);
  assert.equal(livestock[1].genotype.tailfeathers.color, '#bb8833', 'a legacy color-only egg still generates optional genes normally');
  // Moving the swarm to the stable (record removed) empties the house again.
  livestock = livestock.filter(l => l.houseId !== 'h2');
  assert.equal(house.phase(b), 'empty');
  context.FarmProduction.tick();
  assert.equal(house.visualCount(), 1, 'h1 keeps its swarm while h2 (hatched by tonic) lost its record'); // h2's swarm visual is dropped by the tick sync
  // Permission gate.
  allowed = false; inventory.honeyfuzzleQueen = 1;
  assert.equal(house.placeQueen(b).ok, false);
}

// ---- never a barn animal ---------------------------------------------------------------------------
{
  const config = read('docs/config/scratchbones-config.js');
  const context = sandbox();
  vm.runInContext(config, context, { filename: 'scratchbones-config.js' });
  const livestockCfg = context.SCRATCHBONES_CONFIG.game.livestock;
  assert.equal(livestockCfg.housing.honeyfuzzle, 'honeyfuzzleHouse');
  assert.equal(livestockCfg.itemKinds.honeyfuzzleQueen, undefined, 'the egg is not an incubator/barn livestock item');

  const farm = sandbox({ SCRATCHBONES_CONFIG: context.SCRATCHBONES_CONFIG, __farmLog() {} });
  farm.CreatureGenetics = { defaultLivestockName: () => 'Honeyfuzzle Swarm' };
  farm.CreatureTextureCache = new Proxy({}, { get: () => () => new Proxy({}, { get: () => () => {} }) }); // Texture residency is irrelevant to housing rules.
  load(farm, 'docs/js/farm-animals.js');
  let list = [{ id: 'swarm1', kind: 'honeyfuzzle', barnId: null, name: 'Honeyfuzzle Swarm' }];
  farm.FarmAnimals.init({ hasFarmPermission: () => true, getFarmBuildings: () => [{ id: 'barn1', kind: 'barn', stage: 'built', tier: 'small' }], getBarnTiers: () => ({ small: { label: 'Little Barn', slots: 4 } }),
    loadWorldLivestock: () => list, saveWorldLivestock: v => { list = v; }, saveFarmLayout() {}, LIVESTOCK_RESOURCE_DEFS: {}, inventory: {}, ITEM_DEFS: {}, LIVESTOCK_ITEM_KINDS: {}, animalObjects: new Set(), worldObjects: new Map() });
  const result = farm.FarmAnimals.assignToBarn('swarm1', 'barn1');
  assert.equal(result.ok, false); assert.match(result.message, /Honeyfuzzle House/);
  assert.equal(list[0].barnId, null);
}

console.log('honeyfuzzle: ok');
