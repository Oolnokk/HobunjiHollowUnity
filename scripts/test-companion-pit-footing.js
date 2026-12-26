#!/usr/bin/env node
'use strict';
// Animal companions must not walk, lunge or be shoved onto empty air over a ruin death pit.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const TILE = 64;
const context = { window: {}, console, Number, Math };
for (const file of ['docs/js/dynamic-surfaces.js', 'docs/js/companion-follow-navigation.js']) {
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
}
const DS = context.window.DynamicSurfaces, nav = context.window.CompanionFollowNavigation;
nav.init({ TILE, getCurrentArea: () => 'ruin', surfaceYForTile: () => 0, getActiveGrid: () => null });
DS.registerPit({ id: 'gap', scope: 'test', bounds: { minX: 2, maxX: 6, minZ: 0, maxZ: 4 } });
DS.registerSurface({ id: 'bridge', scope: 'test', bounds: { minX: 2, maxX: 6, minZ: 1, maxZ: 2 }, topY: 0 });

const pet = () => ({ isCompanion: true, areaId: 'ruin', x: 1.5 * TILE, y: 3 * TILE });
let c = pet();
assert.equal(nav.blocksPitStep(c, 3 * TILE, 3 * TILE), true, 'walking onto the gap is refused');
assert.equal(nav.blocksPitStep(c, 3 * TILE, 1.5 * TILE), false, 'a bridge over the gap is walkable');
assert.equal(nav.blocksPitStep({ ...c, isCompanion: false }, 3 * TILE, 3 * TILE), false, 'wildlife keeps its own pit rules');
assert.equal(nav.blocksPitStep({ ...c, _airborneProbe: true }, 3 * TILE, 3 * TILE), false, 'flight may cross');

// Family babies move through a companion-shaped actor (js/family-baby-follow.js), so the same veto holds them.
assert.match(fs.readFileSync('docs/js/family-baby-follow.js', 'utf8'), /_familyBabyFollower: true, isCompanion: true/);
assert.equal(nav.blocksPitStep({ ...c, _familyBabyFollower: true }, 3 * TILE, 3 * TILE), true, 'a crawling baby is refused too');

assert.equal(nav.keepOnFooting(c), false); // Records solid footing.
c.x = 4 * TILE; c.knockbackT = 0.2;
assert.equal(nav.keepOnFooting(c), false, 'mid-knockback is left alone');
c.knockbackT = 0;
assert.equal(nav.keepOnFooting(c), true, 'a pet shoved over the gap returns');
assert.equal(c.x, 1.5 * TILE);

c = pet(); c.x = 4 * TILE; c.master = { x: 7 * TILE, y: 3 * TILE };
assert.equal(nav.keepOnFooting(c, true), true, 'with no remembered footing it joins the owner');
assert.equal(c.x, 7 * TILE);
console.log('companion pit footing: ok');
