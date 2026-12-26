#!/usr/bin/env node
'use strict';
// Children's portraits: head/body runs, the head fit, and the stacked planes (docs/js/portrait-head-layers.js).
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

// Only children record.
assert.equal(layers.mark({}, { role: 'smith' }).portraitHeadLayers, undefined);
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
assert.equal(layers.levelsOf(record([['body', 0, 0, 9, 9]])), null, 'no head art: ordinary single plane');
assert.equal(layers.levelsOf(new Canvas()), null);

// Copies own their pixels: a reused staging canvas cannot repaint the live portrait's runs.
const live = new Canvas();
assert.equal(layers.copy(live, portrait), true);
assert.notEqual(live.hobunjiPortraitRuns[0].canvas, portrait.hobunjiPortraitRuns[0].canvas);
portrait.hobunjiPortraitRuns[0].canvas.getContext().clearRect();
assert.equal(live.hobunjiPortraitRuns[0].canvas.getContext().ops.length, 1);
assert.equal(layers.copy(live, new Canvas()), false);
assert.equal(live.hobunjiPortraitRuns, null, 'an unrecorded source never leaves stale runs behind');

// The fit: nothing for art that already meets the body; minimal otherwise.
const pivot = { x: 100, y: 120 }, fitOf = (head, scale, floor = 240) => layers.fitHead(layers.levelsOf(record([['body', 60, 100, 80, 80], ['head', ...head]])), { width: 200, pivot, scale, floor });
assert.equal(fitOf([70, 20, 60, 105], 1.8), null, 'a head reaching the pivot is only scaled');
assert.equal(fitOf([70, 20, 60, 60], 0.9), null, 'heads not enlarged over the body are only scaled');
const lifted = fitOf([70, 20, 60, 70], 3); // Skull ends 30px above the pivot: 90px once enlarged, over a body top only 20px above it.
assert.ok(pivot.y + (lifted.map(90) - pivot.y) * 3 >= 100, 'the enlarged skull reaches the body top');
assert.equal(lifted.map(20), 20, 'the crown, and so the height, never moves');
for (let row = 1; row < 200; row++) assert.ok(lifted.map(row) >= lifted.map(row - 1), 'the remap never folds');
const draped = fitOf([70, 20, 60, 160], 3); // Beard to row 180 would reach 180px below the pivot, past the floor.
const reach = pivot.y + (draped.map(180) - pivot.y) * 3;
assert.ok(reach < 240 && reach > 200, 'a long drape stops just above the feet');
assert.equal(draped.map(100), 100, 'art above the pivot is untouched by the drape limit');

// Stacked planes: one per extra level, head levels on their own skeleton sharing the head bone's vectors.
class Vec { constructor(x = 0, y = 0, z = 0) { Object.assign(this, { x, y, z }); } }
class Node { constructor() { this.children = []; this.userData = {}; this.position = new Vec(); this.scale = new Vec(1, 1, 1); this.layers = { mask: 1 }; } add(n) { this.children.push(n); n.parent = this; } updateMatrixWorld() { this.worldReady = true; for (const c of this.children) c.updateMatrixWorld(); } }
class Skeleton { constructor(bones) { this.bones = bones; assert.ok(bones.at(-1).worldReady, 'bind pose is read from up-to-date matrices'); } }
class SkinnedMesh extends Node { constructor(geometry, material) { super(); Object.assign(this, { geometry, material }); } bind(skeleton, matrix) { Object.assign(this, { skeleton, matrix }); } }
const THREE = { Bone: Node, Skeleton, SkinnedMesh, Box3: class {}, Sphere: class {}, Vector3: Vec };
const plane = Object.assign(new SkinnedMesh({}, []), { name: 'plane', skeleton: { body: true }, bindMatrix: 'bind' }), offset = new Node(), headBone = new Node();
plane.add(offset); offset.add(headBone);
const spec = { skinnedPlane: plane, bones: [offset, headBone], headOffsetJoint: offset, headScaleJoint: headBone, neckLocal: { x: 0, y: 0 }, modelWidth: .3, modelHeight: .3, headCanvas: null, fits: 'fits',
  buildGeometry: options => ({ options }), makeTexture: canvas => ({ image: canvas }), makeMaterial: () => ({ userData: {} }), drawVariant: (target, source) => { target.last = source; } };
const stack = layers.attach(THREE, spec), front = record([['body', 60, 100, 80, 80], ['head', 70, 20, 60, 100]]);
assert.equal(stack.sync(front, null), true);
assert.equal(stack.meshes.length, 1);
const head = stack.headMesh;
assert.equal(head.geometry.options.head, true);
assert.ok(head.geometry.options.z > 0 && head.renderOrder > 2, 'the face sits just in front of the body');
assert.notEqual(head.skeleton, plane.skeleton);
const still = head.skeleton.bones.at(-1);
headBone.scale.x = 2.5;
assert.equal(still.scale.x, 2.5, 'whatever writes the head scale also scales beards and hood drapes');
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

// Wiring: every place that copies portrait pixels carries the runs, and adults keep the single plane.
for (const file of ['world-portrait-life.js', 'npc-wardrobe.js', 'dialogue-content.js', 'npc-dance-presentation-runtime.js']) assert.match(read(file), /PortraitHeadLayers\?\.copy\(/, file);
assert.match(read('png-plane-avatar.js'), /const childHeadLayers = childDimensions && options\.neckRig === true/);
console.log('Portrait head layers: recording, copying, fitting and stacking checks passed.');
