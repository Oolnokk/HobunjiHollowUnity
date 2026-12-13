'use strict';
// transformPosePoint's optional per-character cache (species-pose-scaling.js), used by bandits every frame:
// it must place a weapon exactly where the uncached call does, for any position and facing, and rebuild
// when the character's inputs change or its time runs out, so live rig/orbit edits still arrive.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const read = p => fs.readFileSync(p, 'utf8');
let now = 1000;
const window = { location: { pathname: '/game/' }, setInterval(fn) { fn(); return 1; }, clearInterval() {}, console, URL, performance: { now: () => now } };
window.window = window;
const sandbox = vm.createContext(window);
for (const file of ['docs/config/attachment-rig-profiles.js', 'docs/config/character-rig-scale-defaults.js', 'docs/js/character-rig-scale.js', 'docs/js/character-spine.js', 'docs/js/species-pose-scaling.js']) {
  vm.runInContext(read(file), sandbox, { filename: file });
}
const api = window.HobunjiSpeciesPoseScale;

function options(species, gender, cx, cz, groundY, yawRad, extra = {}) {
  const modelHeight = 0.9, floorY = groundY;
  return { cx, cy: floorY + modelHeight / 2, cz, floorY, baseY: floorY + 0.41, speciesId: species, gender, modelHeight,
    rigScaleY: 1, armLength: 0.55, poseOrbitScale: undefined, yawRad, orbitOffset: { x: 0.01, y: -0.03, z: 0.02 }, ...extra };
}
const place = (opts, cache) => api.transformPosePoint({ x: opts.cx + 0.3, y: opts.floorY + 0.7, z: opts.cz - 0.2 }, opts, cache);
const same = (a, b, msg) => { for (const k of ['x', 'y', 'z']) assert.ok(Math.abs(a[k] - b[k]) < 1e-12, `${msg} (${k}: ${a[k]} vs ${b[k]})`); };

assert.ok(api.shoulderOrbitGeometry(options('mao-ao', 'male', 0, 0, 0, 0)), 'fixture uses the shoulder-sphere path');

// 1. Identical to uncached across positions, facings and species (sphere path and the legacy fallback).
for (const [species, gender] of [['mao-ao', 'male'], ['mashtzarr', 'female'], ['kenkari', 'male'], ['no-such-species', 'male']]) {
  const cache = {};
  for (let i = 0; i < 12; i++) {
    const opts = options(species, gender, i * 1.7 - 5, 3 - i * 0.9, 0.2 * i, i * 0.77 - 3);
    same(place(opts, cache), place(opts), `${species} ${gender} frame ${i}`);
  }
  assert.ok(Number.isFinite(cache.heightRatio), `${species}: height ratio cached for debug readers`);
}
const fallbackCache = {};
place(options('no-such-species', 'male', 0, 0, 0, 0), fallbackCache);
assert.equal(fallbackCache.orbit, null, 'unknown species takes the legacy fallback through the cache too');

// 2. Reused while valid: no rig lookups on the following frames.
const cache = {};
place(options('mao-ao', 'male', 0, 0, 0, 0), cache);
const builtAt = cache.at, frame = cache.orbit;
now += 16;
place(options('mao-ao', 'male', 4, 2, 1, 1.2), cache);
assert.equal(cache.at, builtAt, 'moving and turning reuse the cached sphere');
assert.equal(cache.orbit, frame);
const nanCache = {}; // Bandits pass Number(undefined) when a species authors no orbit scale.
place(options('mao-ao', 'male', 0, 0, 0, 0, { poseOrbitScale: NaN }), nanCache);
const nanBuilt = nanCache.at;
now += 16;
place(options('mao-ao', 'male', 1, 0, 0, 0.3, { poseOrbitScale: NaN }), nanCache);
assert.equal(nanCache.at, nanBuilt, 'an absent (NaN) orbit scale still reuses the cache');

// 3. A changed input rebuilds at once.
const taller = options('mao-ao', 'male', 4, 2, 1, 1.2, { rigScaleY: 1.2 });
same(place(taller, cache), place(taller), 'rig scale change applied on the same frame');
assert.notEqual(cache.orbit, frame);
const reach = options('mao-ao', 'male', 4, 2, 1, 1.2, { rigScaleY: 1.2, baseY: 1 + 0.5 });
same(place(reach, cache), place(reach), 'hand anchor height change applied on the same frame');

// 4. A config edit that no input reveals arrives once the cache expires.
const profiles = window.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters['mao-ao::male'].anchors;
const opts = options('mao-ao', 'male', 1, 1, 0, 0.4);
const before = place(opts, cache);
profiles.leftHandShoulder.position.y += 0.05; // Live rig-author edit.
const fresh = place(opts);
assert.ok(Math.abs(fresh.y - before.y) > 1e-4 || Math.abs(fresh.x - before.x) > 1e-4, 'the edit moves the weapon');
same(place(opts, cache), before, 'inside the cache time the fighter keeps the cached sphere');
now += 1100;
same(place(opts, cache), fresh, 'live shoulder edit reaches a cached fighter within the cache time');

// 5. The Mao'ao-male reference radius is shared by every cached character and follows the same window,
//    including when another character rebuilds (hand height drift) inside it.
const kenkari = options('kenkari', 'male', 1, 1, 0, 0.4), kenkariCache = {};
place(kenkari, kenkariCache);
const kenkariBefore = place(kenkari);
profiles.rightHandShoulder.position.z += 0.08; // Edits only the reference character.
const kenkariFresh = place(kenkari);
assert.ok(Math.abs(kenkariFresh.x - kenkariBefore.x) + Math.abs(kenkariFresh.y - kenkariBefore.y) + Math.abs(kenkariFresh.z - kenkariBefore.z) > 1e-5, 'a reference edit moves other species too');
now += 1100;
same(place(kenkari, kenkariCache), kenkariFresh, 'reference edit reaches a cached character of another species');
const drift = options('kenkari', 'male', 1, 1, 0, 0.4, { baseY: 1 + 0.37 });
now += 16;
same(place(drift, kenkariCache), place(drift), 'a hand-height rebuild with the shared reference matches the uncached result');

console.log('species pose frame cache: OK');
