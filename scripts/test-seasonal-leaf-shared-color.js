#!/usr/bin/env node
'use strict';

// WebGPURenderer converts a legacy material into a node material that shares the legacy material's properties by
// reference, `color` included, and both end up registered as seasonal leaf cards. The tint module used to record the
// authored base colour per MATERIAL: the original captured its authored colour, the twin captured the original's
// already tinted colour, so the two wrote one shared Color with results a level apart. Every once-a-second drift scan
// then "found" drift, and each correction re-synced and flagged all ~4,000 tracked materials (about 27 ms), on every
// scan for as long as the two materials coexisted (headless Southern Cloud Forest, right after entry: 32 corrections
// in 32 scans).
//
// This runs the real module with a small Color implementation that rounds like current three.js and checks that
//   1. materials sharing a Color agree, so no drift is ever reported for them, across scans and a season change;
//   2. a drift that a correction cannot fix backs off instead of re-syncing every second, and recovers afterwards.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/seasonal-vegetation-tint.js', 'utf8');

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
function hue2rgb(p, q, t) {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * 6 * (2 / 3 - t);
  return p;
}
class Color {
  constructor(hex) { this.isColor = true; this.r = 1; this.g = 1; this.b = 1; if (hex !== undefined) this.setHex(hex); }
  setHex(hex) { const h = Math.floor(hex); this.r = ((h >> 16) & 255) / 255; this.g = ((h >> 8) & 255) / 255; this.b = (h & 255) / 255; return this; }
  setRGB(r, g, b) { this.r = r; this.g = g; this.b = b; return this; }
  setHSL(h, s, l) {
    h = ((h % 1) + 1) % 1; s = clamp(s, 0, 1); l = clamp(l, 0, 1);
    if (s === 0) { this.r = this.g = this.b = l; return this; }
    const p = l <= 0.5 ? l * (1 + s) : l + s - l * s, q = 2 * l - p;
    this.r = hue2rgb(q, p, h + 1 / 3); this.g = hue2rgb(q, p, h); this.b = hue2rgb(q, p, h - 1 / 3);
    return this;
  }
  copy(c) { this.r = c.r; this.g = c.g; this.b = c.b; return this; }
  clone() { return new Color().copy(this); }
  lerp(c, a) { this.r += (c.r - this.r) * a; this.g += (c.g - this.g) * a; this.b += (c.b - this.b) * a; return this; }
  multiplyScalar(s) { this.r *= s; this.g *= s; this.b *= s; return this; }
  getHex() { return (Math.round(clamp(this.r * 255, 0, 255)) << 16) ^ (Math.round(clamp(this.g * 255, 0, 255)) << 8) ^ Math.round(clamp(this.b * 255, 0, 255)); }
  getHexString() { return this.getHex().toString(16).padStart(6, '0'); }
}

function buildContext() {
  const registered = new Map();
  const context = {
    console, Math, Number, String, Object, Array, Set, WeakMap, WeakRef,
    window: null,
    THREE: {
      Color,
      TextureLoader: { prototype: { load() { return {}; } } },
      CanvasTexture: function CanvasTexture() {},
      Material: { prototype: { setValues(values) { Object.assign(this, values); return this; }, dispose() {} } },
    },
  };
  context.window = context;
  context.RuntimeFrameScheduler = { register(id, fn) { registered.set(id, fn); } };
  context.CalendarSystem = { currentSeason: () => null };
  context.__now = 0;
  context.performance = { now: () => context.__now }; // The drift scan is throttled to one per second of this clock.
  context.fetch = undefined;
  vm.createContext(context);
  vm.runInContext(source, context, { filename: 'seasonal-vegetation-tint.js' });
  return { context, watchdog: registered.get('seasonal-vegetation-tint') };
}

const leafMap = name => ({ userData: { hobunjiSourceUrl: `assets/leaves/${name}.png` } });
const AUTHORED = 0x308a28; // The authored shadewood leaf-card colour seen in the Southern Cloud Forest capture.
const LEAF_BLEND = 0.96;

// ---- 1. a node-material twin sharing the original's Color ---------------------------------------------------------
{
  const { context, watchdog } = buildContext();
  const watch = () => context.SeasonalVegetationTint.status().watch;
  const createMaterial = values => context.THREE.Material.prototype.setValues.call({}, values);
  const summer = new Color().setRGB(0.18256, 0.4424, 0.1176); // The tint captured in Southern Cloud Forest.
  context.CalendarSystem.currentSeason = () => ({ grassColor: summer, grassDensity: 1 });
  watchdog(); // First season sync.

  const legacy = createMaterial({ isMeshBasicMaterial: true, color: new Color(AUTHORED), map: leafMap('leaves_shadewood') });
  assert.equal(context.SeasonalVegetationTint.status().targets.leafCards, 1, 'the legacy leaf card registers at construction');

  // What NodeMaterial.fromMaterial does: construct a fresh material, then copy every property of the original by reference.
  const twin = createMaterial({ isMeshBasicMaterial: true });
  twin.color = legacy.color;
  twin.map = legacy.map;
  context.SeasonalVegetationTint.reapply(); // Any forced sync (a texture finishing loading, a season change) registers and tints the twin.
  assert.equal(context.SeasonalVegetationTint.status().targets.leafCards, 2, 'the twin registers as a leaf card on the next sync');
  assert.equal(twin.color, legacy.color, 'the fixture really shares one Color object');

  const expected = new Color(AUTHORED).lerp(summer, LEAF_BLEND).getHex();
  assert.equal(legacy.color.getHex(), expected, 'a shared leaf colour is the authored base blended with the tint, not the twin\'s already tinted copy');

  for (let scan = 0; scan < 10; scan++) {
    context.__now += 1100;
    watchdog();
  }
  assert.equal(watch().driftChecks, 10, 'every scan ran');
  assert.equal(watch().driftCorrections, 0, 'materials sharing a Color never report drift (the old per-material base reported it on every scan)');

  const autumn = new Color().setRGB(0.62, 0.30, 0.08);
  context.CalendarSystem.currentSeason = () => ({ grassColor: autumn, grassDensity: 1 });
  watchdog();
  assert.equal(watch().seasonSyncs, 2, 'the season change syncs (first season + this one)');
  const autumnExpected = new Color(AUTHORED).lerp(autumn, LEAF_BLEND).getHex();
  assert.equal(legacy.color.getHex(), autumnExpected, 'the shared colour follows the new season from the same authored base');
  for (let scan = 0; scan < 5; scan++) {
    context.__now += 1100;
    watchdog();
  }
  assert.equal(watch().driftCorrections, 0, 'no drift after the season change either');
}

// ---- 2. a drift that cannot be fixed must not re-sync every second ------------------------------------------------
{
  const { context, watchdog } = buildContext();
  const status = () => context.SeasonalVegetationTint.status();
  const createMaterial = values => context.THREE.Material.prototype.setValues.call({}, values);
  const summer = new Color().setRGB(0.18256, 0.4424, 0.1176);
  context.CalendarSystem.currentSeason = () => ({ grassColor: summer, grassDensity: 1 });
  watchdog();
  const stubborn = createMaterial({ isMeshBasicMaterial: true, color: new Color(AUTHORED), map: leafMap('leaves_shadewood') });
  const good = new Color(AUTHORED).lerp(summer, LEAF_BLEND).getHex();
  assert.equal(stubborn.color.getHex(), good);

  const SECONDS = 200;
  for (let second = 0; second < SECONDS; second++) {
    stubborn.color.setHex(0xff00ff); // Something rewrites the colour just before every scan, so a correction never holds.
    context.__now += 1000;
    watchdog();
  }
  const stuck = status().watch;
  assert.ok(stuck.driftCorrections >= 3, 'it still corrects (' + stuck.driftCorrections + ')');
  assert.ok(stuck.driftCorrections <= 14, `${stuck.driftCorrections} corrections in ${SECONDS} s: the interval must back off instead of re-syncing every second`);
  assert.ok(stuck.driftUnresolved >= 3, 'corrections that did not hold are counted');
  assert.equal(stuck.driftCheckIntervalMs, 32000, 'the back-off is capped');
  assert.equal(stuck.lastDriftReason, 'leafCard');
  assert.equal(status().watch.lastDriftSample.tracked, true, 'the diagnostic sample says the offender is tracked');
  assert.equal(context.SeasonalVegetationTint.diagnoseLastDrift().memberOf.join(), 'leafCard', 'diagnoseLastDrift names the owning target sets');

  // The writer stops: the next scan repairs it, the one after is clean and restores the one-second cadence.
  for (let step = 0; step < 40 && stubborn.color.getHex() !== good; step++) { context.__now += 1000; watchdog(); }
  assert.equal(stubborn.color.getHex(), good, 'once the other writer stops, the colour is repaired');
  for (let step = 0; step < 40 && status().watch.driftCheckIntervalMs !== 1000; step++) { context.__now += 1000; watchdog(); }
  assert.equal(status().watch.driftCheckIntervalMs, 1000, 'a clean scan restores the normal cadence');
  stubborn.color.setHex(0xff00ff);
  context.__now += 1100;
  watchdog();
  assert.equal(stubborn.color.getHex(), good, 'a fresh overwrite is repaired within a second again');
}

console.log('seasonal leaf shared-Color drift and back-off: ok');
