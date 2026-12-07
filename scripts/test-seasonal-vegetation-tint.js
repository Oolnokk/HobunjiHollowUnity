#!/usr/bin/env node
'use strict';

// Regression for the Stage 2 RAF-ownership migration: seasonal-vegetation-tint.js's
// permanent watchSeasonTint() watchdog now registers with the shared
// RuntimeFrameScheduler instead of owning a private requestAnimationFrame
// loop, with identical drift-detection behavior (see
// docs/architecture/runtime-frame-scheduler.md).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/seasonal-vegetation-tint.js', 'utf8');
assert(!source.includes('requestAnimationFrame('), 'the seasonal vegetation watchdog must no longer own a direct requestAnimationFrame( call site');
assert(source.includes("window.RuntimeFrameScheduler.register(SCHEDULER_ID, watchSeasonTint"), 'watchSeasonTint must be registered with the shared scheduler');

class Color {
  constructor(hex = 0x000000) { this.isColor = true; this.setHex(hex); }
  setHex(hex) { this._hex = hex >>> 0; return this; }
  setHSL() { return this; } // Only used at module-load time for constant colors; the exact value doesn't matter for this test.
  copy(color) { return this.setHex(color.getHex()); }
  getHex() { return this._hex; }
  getHexString() { return this._hex.toString(16).padStart(6, '0'); }
}

function buildContext() {
  const registered = new Map();
  const context = {
    console,
    Math, Number, String, Object, Array, Set, WeakMap,
    window: null,
    THREE: {
      Color,
      TextureLoader: { prototype: { load(url, onLoad) { return {}; } } },
      CanvasTexture: function CanvasTexture() {},
      Material: { prototype: { setValues(values) { Object.assign(this, values); return this; }, dispose() {} } },
    },
  };
  context.window = context;
  context.RuntimeFrameScheduler = {
    register(id, fn, options) { registered.set(id, { fn, options }); },
  };
  context.CalendarSystem = { currentSeason: () => null };
  context.__now = 0; // Fake clock: the drift scan is throttled to once per second.
  context.performance = { now: () => context.__now };
  context.fetch = undefined; // Skip the terrain-materials.json fetch branch entirely in this fixture.
  vm.createContext(context);
  vm.runInContext(source, context, { filename: 'seasonal-vegetation-tint.js' });
  return { context, registered };
}

const { context, registered } = buildContext();

const entry = registered.get('seasonal-vegetation-tint');
assert(entry, 'watchSeasonTint registers with the scheduler under a stable id');
assert.equal(entry.options.owner, 'SeasonalVegetationTint');
assert.equal(entry.options.phase, 'post-game');

const watchdog = entry.fn;

// No season tint available yet -> watchdog is a no-op, matching the
// original `if (tint) { ... }` guard.
watchdog();
assert.equal(context.SeasonalVegetationTint.status().lastAppliedTint, null, 'watchdog does nothing while no season tint is available');

// A grass surface material registers itself via the wrapped Material.setValues
// (the same hook game.js's own material construction goes through).
const trackedMaterial = {};
context.THREE.Material.prototype.setValues.call(trackedMaterial, {
  isMeshBasicMaterial: true,
  color: new Color(0x123456), // Matches looksLikePlainGrassFloorMaterial's DEFAULT_GRASS_GREEN_HEX check only loosely; this test drives the watchdog via the generic trackedMaterials path instead of a specific target set.
});

// Season tint becomes available -> the scheduled watchdog callback must
// detect the change and sync, exactly like the old per-frame RAF did.
const summerTint = new Color(0x55aa33);
context.CalendarSystem.currentSeason = () => ({ grassColor: summerTint, grassDensity: 0.8 });
watchdog();
assert.equal(context.SeasonalVegetationTint.status().lastAppliedTint, `#${summerTint.getHexString()}`, 'watchdog applies a newly-available season tint on its scheduled callback');
assert.equal(context.SeasonalVegetationTint.status().lastAppliedDensity, 0.8, 'watchdog applies the matching season density');

// Same tint/density on the next scheduled call -> no redundant re-sync (the
// registeredTargetDrifted() fallback finds nothing drifted since no targets
// were registered through the specific grass/leaf/weed tracking sets).
const before = context.SeasonalVegetationTint.status();
watchdog();
const after = context.SeasonalVegetationTint.status();
assert.deepEqual(after, before, 'an unchanged season on the next scheduled call does no redundant work');

// A season change is still picked up on a later scheduled call.
const autumnTint = new Color(0xaa5522);
context.CalendarSystem.currentSeason = () => ({ grassColor: autumnTint, grassDensity: 0.5 });
watchdog();
assert.equal(context.SeasonalVegetationTint.status().lastAppliedTint, `#${autumnTint.getHexString()}`, 'a season change is detected on the next scheduled watchdog call');

// Real grass classification and season transitions, including materials constructed mid-season.
const createMaterial = values => context.THREE.Material.prototype.setValues.call({}, values);
const ground = createMaterial({ isMeshBasicMaterial: true, color: new Color(0xffffff),
  map: { userData: { hobunjiSourceUrl: 'assets/textures/wavy_surface.png' } } });
const billboard = createMaterial({ isShaderMaterial: true, name: 'hobunjiSeasonalGrassBillboard', visible: true, defines: { HOBUNJI_GRASS_DISTANCE_LOD: 1 },
  uniforms: { uGrassTex: { value: { userData: { hobunjiSourceUrl: 'assets/leaves/grass_1.png' } } },
    uTint: { value: new Color() }, uDensity: { value: 1 } } });
const weed = createMaterial({ isShaderMaterial: true, name: 'hobunjiFarmWeedBillboard', visible: true,
  defines: billboard.defines, uniforms: billboard.uniforms }); // Mirrors the actual shared wind, fog and density slots.
const winterLeafTint = new Color(0x62827a);
const winterGroundTint = new Color(0x846d43);
context.CalendarSystem.currentSeason = () => ({ grassColor: winterLeafTint, grassSurfaceColor: winterGroundTint, grassDensity: 0.45, hideGrassBillboards: true });
watchdog();
assert.equal(ground.color.getHex(), winterGroundTint.getHex(), 'ground receives the independent substrate tint');
assert.equal(billboard.visible, false, 'decorative grass submits no draws');
assert.equal(weed.visible, true, 'interactive weeds remain visible');
assert.equal(billboard.uniforms.uDensity.value, 0.45, 'preserve the original Coldmuck weed/highlight density');
assert.equal(weed.uniforms.uDensity, billboard.uniforms.uDensity);
assert.equal(billboard.uniforms.uTint.value.getHex(), winterLeafTint.getHex(), 'ordinary seasonal tint stays separate');
ground.color.copy(winterLeafTint); billboard.visible = true;
context.__now += 500;
watchdog();
assert.equal(ground.color.getHex(), winterLeafTint.getHex(), 'the drift scan is throttled: a frame inside the interval does not rescan');
context.__now += 600;
watchdog();
assert.equal(ground.color.getHex(), winterGroundTint.getHex(), 'existing watchdog repairs a ground-only override');
assert.equal(context.SeasonalVegetationTint.status().watch.driftCorrections, 1, 'one throttled drift correction is reported');
assert.equal(billboard.visible, false, 'existing watchdog repairs visibility drift');
const lateGround = createMaterial({ isMeshBasicMaterial: true, color: new Color(0xffffff),
  map: { userData: { hobunjiSourceUrl: 'assets/textures/wavy_surface.png' } } });
assert.equal(lateGround.color.getHex(), winterGroundTint.getHex(), 'late-created grass gets Coldmuck tint');
context.CalendarSystem.currentSeason = () => ({ grassColor: summerTint, grassDensity: 0.8 });
watchdog();
assert.equal(ground.color.getHex(), summerTint.getHex(), 'ordinary grass tint returns after Coldmuck');
assert.equal(lateGround.color.getHex(), summerTint.getHex());
assert.equal(billboard.visible, true, 'grass draws return after Coldmuck');
assert.equal(billboard.uniforms.uDensity.value, 0.8);
assert.equal(weed.visible, true);
console.log('seasonal vegetation tint scheduler migration passed');
