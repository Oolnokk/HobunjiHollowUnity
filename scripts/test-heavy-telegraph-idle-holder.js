#!/usr/bin/env node
'use strict';

// combat-enemy-telegraph.js syncActor used to resolve every actor's weapon
// holder before checking whether anything was active. The player's holder is
// found by scanning the scene (findPlayerToolHolder), so that cost ~0.4 ms a
// frame in town with no combat at all. An actor that is idle now and was idle
// (hidden) last frame must not look its holder up; activating and then
// deactivating must still show and then hide the visuals.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const ctx2d = { createRadialGradient: () => ({ addColorStop() {} }), fillRect() {}, fillText() {}, clearRect() {}, measureText: () => ({ width: 10 }) };
const context = {
  console, performance: { now: () => 1000 },
  document: { createElement: () => ({ width: 0, height: 0, getContext: () => ctx2d }), querySelectorAll: () => [], querySelector: () => null, getElementById: () => null },
};
context.window = context;
vm.createContext(context);
const run = file => vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
run('docs/vendor/three/three.global.min.js');
const THREE = context.THREE;

const scene = new THREE.Scene();
const holder = new THREE.Group();
scene.add(holder);
let holderLookups = 0;
let shieldActive = false;
const player = { x: 0, y: 0, angle: 0 };
context.Combat = {
  update() {},
  deps: {
    player, TILE: 64, hostileObjects: new Set(), getCurrentArea: () => 'town',
    toolHolder: () => { holderLookups++; return holder; },
  },
  abilities: new Map([['counterShield', { isActive: () => shieldActive }]]),
};
run('docs/js/combat/combat-enemy-telegraph.js');
const api = context.Combat.heavyTelegraphVisuals;
assert.ok(api?.update, 'heavy telegraph presentation installed');

for (let i = 0; i < 30; i++) api.update(1 / 60);
assert.strictEqual(holderLookups, 0, 'an idle player with no visual must not look up its weapon holder');

shieldActive = true;
api.update(1 / 60);
assert.ok(holderLookups >= 1, 'an active Counter Shield resolves the holder');
const visual = [...api.activeVisuals()][0];
assert.ok(visual?.defensive && visual.fieldGroup.visible && visual.weaponGlowGroup.visible, 'active shield shows its field and glow');
assert.strictEqual(visual.weaponGlowGroup.parent, holder, 'glow is attached to the holder');

shieldActive = false;
const beforeRelease = holderLookups;
api.update(1 / 60);
assert.ok(!visual.defensive && !visual.fieldGroup.visible && !visual.weaponGlowGroup.visible, 'releasing the shield hides the visuals on the next frame');
assert.strictEqual(holderLookups, beforeRelease + 1, 'the release frame still runs the full sync once');

for (let i = 0; i < 30; i++) api.update(1 / 60);
assert.strictEqual(holderLookups, beforeRelease + 1, 'idle frames after the release skip the holder lookup');

shieldActive = true;
api.update(1 / 60);
assert.ok(visual.defensive && visual.fieldGroup.visible, 'the shield shows again when re-activated');

console.log('PASS heavy telegraph: idle actors skip the weapon-holder lookup; show/hide transitions unchanged');
