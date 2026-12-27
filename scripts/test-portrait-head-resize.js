#!/usr/bin/env node
'use strict';
// Portraits: head/body runs and painting resized head art back into one texture (docs/js/portrait-head-resize.js).
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const read = file => fs.readFileSync(path.resolve(__dirname, '../docs/js', file), 'utf8');

// Canvas stand-in: remembers each filled rectangle and the transform it lands under.
class Ctx {
  constructor() { this.ops = []; this.t = { a: 1, d: 1, e: 0, f: 0 }; }
  getTransform() { return { ...this.t }; }
  setTransform(a, b, c, d, e, f) { this.t = typeof a === 'object' ? { ...a } : { a, d, e, f }; }
  clearRect() { this.ops = []; }
  fillRect(x, y, w, h) { this.ops.push({ x: this.t.a * x + this.t.e, y: this.t.d * y + this.t.f, w: this.t.a * w, h: this.t.d * h }); }
  drawImage(source) { for (const op of source.getContext().ops) this.fillRect(op.x, op.y, op.w, op.h); }
  save() {} restore() {}
}
class Canvas { constructor() { this.width = this.height = 200; } getContext() { return this.ctx ||= new Ctx(); } }
const window = { PNGPlaneAvatar: { childScaleFor: ({ npcRecord }) => npcRecord.role === 'child' ? {} : null } };
vm.runInNewContext(read('portrait-head-resize.js'), { window, document: { createElement: () => new Canvas() }, Object, Number, Math });
const resize = window.PortraitHeadResize;

// Adults (townsfolk and the player) record; children keep the ordinary scaled rig.
assert.equal(resize.mark({}, { role: 'smith' }).portraitHeadResize, true);
assert.equal(resize.mark({}).portraitHeadResize, true);
assert.equal(resize.mark({ portraitHeadResize: true }, { role: 'child' }).portraitHeadResize, undefined);
assert.equal(resize.mark(null), null);

// Runs keep paint order, arms are tracked apart from the head, and the composite stays complete.
const portrait = new Canvas(), recorder = resize.recorder(portrait, portrait.getContext());
for (const [group, ...rect] of [['head', 80, 40, 20, 20], ['arm', 30, 120, 10, 40], ['body', 60, 110, 80, 70], ['head', 70, 50, 40, 40]]) recorder.begin(group).fillRect(...rect);
assert.equal(recorder.finish(), portrait.getContext(), 'drawing returns to the real canvas');
assert.deepEqual([...portrait.hobunjiPortraitRuns].map(run => [run.head, !!run.arm]), [[true, false], [true, true], [false, false], [true, false]]);
assert.equal(portrait.getContext().ops.length, 4);

// Copies own their pixels.
const live = new Canvas();
assert.equal(resize.copy(live, portrait), true);
assert.notEqual(live.hobunjiPortraitRuns[0].canvas, portrait.hobunjiPortraitRuns[0].canvas);
assert.equal(live.hobunjiPortraitRuns[1].arm, true);
assert.equal(resize.copy(live, new Canvas()), false);
assert.equal(live.hobunjiPortraitRuns, null, 'an unrecorded source never leaves stale runs behind');

// One texture: head and arm art sized about the neck pivot, body untouched, repainted only on change.
const head = { scale: { x: 2, y: .5 }, position: { y: .03 }, userData: { hobunjiHeadOffsetBaseY: 0 } };
const plane = { updateMatrixWorld() {} }, painted = [];
let resized = 0;
const api = resize.attach({ skinnedPlane: plane, headScaleJoint: head, neckLocal: { x: 0, y: 0 }, modelWidth: .3, modelHeight: .3, headCanvas: null,
  paint: (face, canvas) => painted.push({ face, ops: canvas.getContext().ops.slice() }), onResize: () => resized++ });
assert.equal(api.sync(portrait, null), true);
assert.equal(painted.length, 1);
const [hair, arm, body] = painted[0].ops;
assert.deepEqual(hair, { x: 60, y: 50, w: 40, h: 10 }, 'head art: doubled width, halved height, lifted by the offset');
assert.deepEqual(body, { x: 60, y: 110, w: 80, h: 70 });
assert.equal(arm.w, 20, 'arm sprites size with the head');
assert.equal(resized, 1, 'art that may leave the square asks for its overflow plane');
assert.equal(api.headArt('front').getContext().ops.length, 2, 'overflow art is the unsized head only: no arms, no body');
assert.equal(api.headArt('behind'), null);
plane.updateMatrixWorld();
assert.equal(painted.length, 1, 'an unchanged head bone repaints nothing');
head.scale.y = 1; plane.updateMatrixWorld();
assert.equal(painted.length, 2);
assert.equal(api.sync(new Canvas(), null), false, 'unrecorded pixels never replace the art');

// A blink or breath hands over front art only: the back texture must not be rebuilt and uploaded again.
painted.length = 0;
api.sync(portrait, portrait);
assert.deepEqual(painted.map(p => p.face), ['front', 'back']);
painted.length = 0;
api.sync(portrait, null);
assert.deepEqual(painted.map(p => p.face), ['front']);
painted.length = 0;
head.scale.y = .75; plane.updateMatrixWorld();
assert.deepEqual(painted.map(p => p.face), ['front', 'back'], 'a new head size still redraws both faces');

// Wiring: every place that copies portrait pixels carries the runs, and the player records too.
for (const file of ['world-portrait-life.js', 'npc-wardrobe.js', 'dialogue-content.js', 'npc-dance-presentation-runtime.js']) assert.match(read(file), /PortraitHeadResize\?\.copy\(/, file);
assert.match(read('../game.js'), /PortraitHeadResize\?\.mark\(profile\)/);
console.log('Portrait head resize: recording, copying and painting checks passed.');
