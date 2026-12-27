#!/usr/bin/env node
'use strict';
// Portraits: head/body runs and the stacked planes (docs/js/portrait-head-layers.js).
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const read = file => fs.readFileSync(path.resolve(__dirname, '../docs/js', file), 'utf8');

// Canvas stand-in: opaque rectangles, enough for run order and row scans.
class Ctx {
  constructor(canvas) { this.canvas = canvas; this.ops = []; this.t = { a: 1, d: 1 }; }
  getTransform() { return { ...this.t }; } setTransform(t) { this.t = typeof t === 'object' ? { ...t } : { a: 1, d: 1 }; }
  save() {} restore() {} clearRect() { this.ops = []; }
  fillRect(x, y, w, h) { this.ops.push([x, y, w, h]); }
  drawImage(source) { this.ops.push(...source.getContext().ops); }
  getImageData(x, y, w, h) {
    const data = new Uint8ClampedArray(w * h * 4);
    for (const [ox, oy, ow, oh] of this.ops) for (let j = oy; j < oy + oh; j++) for (let i = ox; i < ox + ow; i++) data[(j * w + i) * 4 + 3] = 255;
    return { data };
  }
}
class Canvas { constructor(size = 200) { this.width = this.height = size; } getContext() { return this.ctx ||= new Ctx(this); } }
const window = { PNGPlaneAvatar: { isChildAvatar: ({ npcRecord }) => npcRecord.role === 'child' } };
vm.runInNewContext(read('portrait-head-layers.js'), { window, document: { createElement: () => new Canvas() }, Object, Map, Math, Infinity });
const layers = window.PortraitHeadLayers;

// Every marked profile records: townsfolk, the player (no NPC record) and children.
assert.equal(layers.mark({}, { role: 'smith' }).portraitHeadLayers, true);
assert.equal(layers.mark({}).portraitHeadLayers, true);
assert.equal(layers.mark(null), null);
assert.equal(layers.mark({}, { role: 'child' }).portraitHeadLayers, true);

// Runs keep paint order, merge neighbours of the same group and flatten to the full composite.
function record(steps) {
  const canvas = new Canvas(), recorder = layers.recorder(canvas, canvas.getContext());
  for (const [group, ...rect] of steps) recorder.begin(group).fillRect(...rect);
  assert.equal(recorder.finish(), canvas.getContext(), 'drawing returns to the real canvas');
  return canvas;
}
const portrait = record([['head', 70, 20, 60, 90], ['body', 60, 110, 80, 70], ['body', 60, 120, 80, 50], ['head', 80, 30, 40, 85], ['body', 50, 112, 20, 20], ['head', 70, 10, 60, 20]]);
assert.deepEqual([...portrait.hobunjiPortraitRuns].map(run => run.head), [true, false, true, false, true]);
assert.equal(portrait.getContext().ops.length, 6, 'the ordinary composite still holds every piece, in order');
assert.deepEqual([...layers.levelsOf(portrait).keys()], [-1, 0, 1, 2, 3], 'levels count from the first body run; odd levels are head art');
assert.deepEqual([...layers.levelsOf(record([['body', 0, 0, 9, 9]])).keys()], [0], 'no head art: only the base plane has something to show');
assert.equal(layers.levelsOf(new Canvas()), null);

// Copies own their pixels: a reused staging canvas cannot repaint the live portrait's runs.
const live = new Canvas();
assert.equal(layers.copy(live, portrait), true);
assert.notEqual(live.hobunjiPortraitRuns[0].canvas, portrait.hobunjiPortraitRuns[0].canvas);
portrait.hobunjiPortraitRuns[0].canvas.getContext().clearRect();
assert.equal(live.hobunjiPortraitRuns[0].canvas.getContext().ops.length, 1);
assert.equal(layers.copy(live, new Canvas()), false);
assert.equal(live.hobunjiPortraitRuns, null, 'an unrecorded source never leaves stale runs behind');

// Stacked planes: one per extra level, all on the portrait's own skeleton.
class Vec { constructor(x = 0, y = 0, z = 0) { Object.assign(this, { x, y, z }); } }
class Node { constructor() { this.children = []; this.userData = {}; this.position = new Vec(); this.scale = new Vec(1, 1, 1); this.layers = { mask: 1 }; } add(n) { this.children.push(n); n.parent = this; } updateMatrixWorld() { this.worldReady = true; for (const c of this.children) c.updateMatrixWorld(); } }
class Skeleton { constructor(bones) { this.bones = bones; assert.ok(bones.at(-1).worldReady, 'bind pose is read from up-to-date matrices'); } }
class SkinnedMesh extends Node { constructor(geometry, material) { super(); Object.assign(this, { geometry, material }); } bind(skeleton, matrix) { Object.assign(this, { skeleton, matrix }); } }
const THREE = { Bone: Node, Skeleton, SkinnedMesh, Box3: class {}, Sphere: class {}, Vector3: Vec };
const plane = Object.assign(new SkinnedMesh({}, []), { name: 'plane', skeleton: { body: true }, bindMatrix: 'bind' }), offset = new Node(), headBone = new Node();
plane.add(offset); offset.add(headBone);
const spec = { skinnedPlane: plane, bones: [offset, headBone], headOffsetJoint: offset, headScaleJoint: headBone, neckLocal: { x: 0, y: 0 }, modelWidth: .3, modelHeight: .3, headCanvas: null,
  buildGeometry: options => ({ options, dispose() {}, attributes: Object.fromEntries(['position', 'skinIndex', 'skinWeight'].map(name => // Stub: records the head transform it was built with.
    [name, { array: Float32Array.of(options.transform?.sx ?? 1, options.transform?.sy ?? 1, options.transform?.dy ?? 0) }])) }), makeTexture: canvas => ({ image: canvas }), makeMaterial: () => ({ userData: {} }), drawVariant: (target, source) => { target.last = source; } };
const stack = layers.attach(THREE, spec), front = record([['body', 60, 100, 80, 80], ['head', 70, 20, 60, 100]]);
assert.equal(stack.sync(front, null), true);
assert.equal(stack.meshes.length, 1);
const head = stack.headMesh;
assert.ok(head.geometry.options.z > 0 && head.renderOrder > 2, 'the face sits just in front of the body');
assert.equal(head.skeleton, plane.skeleton, 'head art turns with the same bones as the body');
headBone.scale.y = 2; headBone.position.y = .25; headBone.userData.hobunjiHeadOffsetBaseY = .05;
head.updateMatrixWorld();
assert.deepEqual([...head.geometry.attributes.position.array], [1, 2, Math.fround(.2)], 'head size and height offset rebuild the head plane, not the skin');
headBone.scale.y = 1; headBone.position.y = .05;
assert.equal(head.material[0].visible, true);
assert.equal(head.material[1].visible, false, 'no rear art yet');
const before = stack.version;
assert.equal(stack.sync(new Canvas(), null), false, 'unrecorded pixels never replace the layers');
stack.sync(record([['head', 60, 20, 9, 9], ['body', 60, 100, 80, 80], ['head', 70, 20, 60, 100]]), null);
assert.equal(stack.meshes.length, 2, 'a new piece behind the body gets its own plane');
assert.ok(stack.meshes[1].geometry.options.z < 0 && stack.meshes[1].renderOrder < 2);
assert.ok(stack.version > before, 'carried proxies are told to rebuild');
stack.sync(front, null);
assert.equal(stack.meshes[1].material[0].visible, false, 'taking the piece off hides its plane');

// Wiring: every place that copies portrait pixels carries the runs.
for (const file of ['world-portrait-life.js', 'npc-wardrobe.js', 'dialogue-content.js', 'npc-dance-presentation-runtime.js']) assert.match(read(file), /PortraitHeadLayers\?\.copy\(/, file);
assert.match(read('png-plane-avatar.js'), /const headLayers = options\.neckRig === true && options\.portraitLayers !== false/);
assert.match(fs.readFileSync('docs/game.js', 'utf8'), /PortraitHeadLayers\?\.mark\(profile\)/, 'the player records too');

// A severed head leaves body art only: the head planes go empty, and come back with the full art.
const whole = new Canvas(), severed = new Canvas();
whole.hobunjiPortraitRuns = front.hobunjiPortraitRuns;
severed.hobunjiPortraitRuns = front.hobunjiPortraitRuns.filter(run => !run.head).slice(0, 1);
stack.sync(severed, null);
assert.ok(stack.meshes.every(mesh => !mesh.material[0].visible));
stack.sync(whole, null);
assert.ok(stack.meshes.some(mesh => mesh.userData.portraitHeadLayer === 1 && mesh.material[0].visible));

// Another draw slot moves the whole stack and keeps its order.
const slot = { renderOrder: 2, children: [{ userData: { portraitHeadLayer: 1 }, renderOrder: 2.001 }, { userData: {}, renderOrder: 7 }] };
layers.setRenderOrder(slot, 900);
assert.deepEqual([slot.renderOrder, slot.children[0].renderOrder, slot.children[1].renderOrder], [900, 900.001, 7]);
console.log('Portrait head layers: recording, copying and stacking checks passed.');
