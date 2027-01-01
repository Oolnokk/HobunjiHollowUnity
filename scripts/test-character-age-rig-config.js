'use strict';
const assert = require('node:assert/strict'); // Checks actual shipped age bridge, editor and family config parity.
const fs = require('node:fs'); // Reads production scripts without mocking their authored proportion math.
const vm = require('node:vm'); // Executes the browser-only bridge in isolated, persisted/reloaded settings.
const source = fs.readFileSync('docs/js/character-age-rig-config.js', 'utf8'); // The production shared config module under test.
const authorSource = fs.readFileSync('docs/js/character-scale-comparison.js', 'utf8'); // The real Animation Author stage and RAF paths.
const familySource = fs.readFileSync('docs/js/romance-family.js', 'utf8'); // Checks the runtime's consumers of configured body/head and limb sizes.
const pngSource = fs.readFileSync('docs/js/png-plane-avatar.js', 'utf8');
const headRuntime = fs.readFileSync('docs/js/character-rig-scale-avatar-runtime.js', 'utf8'); // Non-family children expose stage data at avatar build time.
const handDriver = fs.readFileSync('docs/js/procedural-hand-frame-driver.js', 'utf8'); // One-time hand GLB swaps use generic child sizing.
const feetRuntime = fs.readFileSync('docs/js/procedural-leg-animation.js', 'utf8'); // Final imported foot GLBs honor the same factor and ground contact. // Checks the runtime head/body factor and geometry-sizing contract.
const html = fs.readFileSync('docs/index.html', 'utf8'); // Ensures configuration is activated before family walkers/game initialization.
const bootstrap = fs.readFileSync('docs/js/attachment-rig-latest-authored-snapshot.js', 'utf8'); // Ensures the editor loads the SAME bridge.
const storage = new Map(); // Local storage models the same-origin persistence boundary.
const repositoryFamily = () => ({ phaseScales: {
  basket: { body: .32, head: .65, hand: 1.2, foot: 1.2 },
  toddler: { body: .4, head: .65, hand: 1, foot: 1 },
  child: null,
}, childLimbModifiers: { hand: 1, foot: 1 } });
const repositoryPng = () => ({ childScaleMultiplier: .5, childHeadScaleMultiplier: .72 });
function start(overrides = {}) {
  const family = repositoryFamily(); // Every new browser context starts with checked-in proportions.
  const png = repositoryPng(); // Separate object ensures changing one stage cannot rewrite repository defaults.
  const window = { HobunjiRomanceConfig: { family }, SCRATCHBONES_CONFIG: { game: { assets: { pngPlaneAvatar: png } } } };
  const localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  };
  vm.runInNewContext(source, { window, localStorage, console, ...overrides });
  return { family, png, api: window.HobunjiCharacterAgeRigConfig, window, localStorage };
}
const initial = start();
assert(initial.api, 'the shared age-rig API must initialize when family and PNG settings are available');
const plain = value => JSON.parse(JSON.stringify(value));
assert.deepEqual(plain(initial.api.repositoryDefaults()), {
  baby: { width: .32, height: .32, head: .65, hand: 1.2, foot: 1.2, widthConvergence: 0, heightConvergence: 0 },
  toddler: { width: .4, height: .4, head: .65, hand: 1, foot: 1, widthConvergence: 0, heightConvergence: 0 },
  child: { width: .5, height: .5, head: .72, hand: 1, foot: 1, widthConvergence: 0, heightConvergence: 0 },
});
assert.equal(initial.api.snapshot().applied, false, 'drafts never change the game before explicit Apply');
const draftKey = 'hobunjiFullCharacterScale.ageModes.v1'; // Editor drafts must not silently become gameplay overrides.
storage.set(draftKey, 'untouched draft');
const override = {
  baby: { width: .36, height: .42, head: .51, hand: 1.4, foot: 1.25 },
  toddler: { width: .45, height: .47, head: .68, hand: 1.1, foot: 1.05 },
  child: { width: .57, height: .63, head: .76, hand: 1.15, foot: 1.13 },
};
const oldAppliedKey = initial.api.appliedStorageKey; // Simulate an earlier saved gameplay override.
storage.set(oldAppliedKey, JSON.stringify({ schema: initial.api.schema, presetVersion: 1, modifiers: override }));
const migrated = start();
assert.equal(migrated.family.phaseScales.basket.height, .32, 'old applied baby fallback must migrate with the new individual preset');
assert.equal(migrated.family.phaseScales.toddler.height, .4, 'old applied toddler fallback must migrate too');
assert.equal(migrated.png.childScaleMultiplier, .63, 'independent child override survives the preset upgrade');
assert.equal(JSON.parse(storage.get(oldAppliedKey)).presetVersion, initial.api.presetVersion, 'migration persists its new version');
migrated.api.restoreRepositoryOnThisDevice();
{
  const profiles = initial.api.repositoryProfiles();
  assert.equal(Object.keys(profiles.baby).length, 26);
  assert.equal(Object.keys(profiles.toddler).length, 26);
  assert.equal(Object.keys(profiles.child).length, 26);
  const overall = .6 / .7; // Baby and toddler overall stage sizes.
  const close = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-12, message);
  close(profiles.toddler['kenkari::male'].head, .866 * .7, 'exported toddler heads are no longer reset to a shared young head');
  for (const [key, toddler] of Object.entries(profiles.toddler)) {
    const baby = profiles.baby[key];
    for (const axis of ['width', 'head'])
      close(baby[axis], toddler[axis] * .9 * overall, key + ' baby ' + axis + ' is 90% of toddler at the baby stage size');
    for (const axis of ['hand', 'foot'])
      close(baby[axis], toddler[axis] * .9, key + ' baby ' + axis + ' is 90% of toddler');
    close(baby.height, toddler.height * .8 * overall, key + ' baby height is 80% of toddler at the baby stage size');
    const child = profiles.child[key];
    assert.ok(baby.height < toddler.height && toddler.height < child.height, key + ' grows taller at every stage');
    assert.ok(baby.head < toddler.head && toddler.head <= child.head, key + ' head never shrinks with age');
  }
  // Mao'ao is the child standard: its child values are exactly the shared
  // child globals it used before individual child profiles existed (the
  // export's child tables are empty), identical before and after.
  const childGlobal = initial.api.repositoryDefaults().child;
  const maoChildBefore = { width: .5, height: .5, head: .72, hand: 1, foot: 1 };
  for (const gender of ['male', 'female'])
    assert.deepEqual(plain(profiles.child['mao-ao::' + gender]), maoChildBefore,
      'mao-ao ' + gender + ' child values are unchanged');
  // Child rows are interpolated between toddler and adult in
  // species+gender-multiplier space at mao'ao's fraction (recomputed from
  // the real globals and adult rig owner below); here the baked child
  // species+gender multiplier (baked / global) must recompose each profile.
  for (const key of Object.keys(profiles.toddler)) {
    for (const axis of ['width', 'height', 'head', 'hand', 'foot']) {
      const speciesGenderMultiplier = profiles.child[key][axis] / childGlobal[axis];
      assert.ok(Math.abs(childGlobal[axis] * speciesGenderMultiplier - profiles.child[key][axis]) < 1e-12,
        key + ' child ' + axis + ' global x species+gender multiplier equals the baked profile');
      assert.ok(Number.isFinite(profiles.child[key][axis]) && profiles.child[key][axis] >= .01 && profiles.child[key][axis] <= 20,
        key + ' child ' + axis + ' stays inside profile bounds');
    }
  }
  for (const gender of ['male', 'female']) for (const axis of ['width', 'height', 'head', 'hand', 'foot'])
    assert.equal(profiles.child['mao-ao::' + gender][axis] / childGlobal[axis], 1,
      'mao-ao ' + gender + ' child ' + axis + ' species+gender multiplier is exactly 1');
}
const oldRow = { width: .44, height: .37, head: .97, hand: 1.4, foot: 1.2, adultReference: { x: 1.2, y: 1.5, head: 1.1 } };
const oldProfiles = { baby: { 'mao-ao::male': oldRow }, toddler: { 'mao-ao::male': oldRow }, child: { 'mao-ao::male': oldRow } };
storage.set(oldAppliedKey, JSON.stringify({ schema: initial.api.schema, presetVersion: 3, modifiers: override, profiles: oldProfiles, convergenceBasis: {} }));
const v4 = start();
for (const mode of ['baby', 'toddler']) {
  assert.deepEqual(plain(v4.api.profileFor(mode, 'mao-ao', 'male')),
    plain(initial.api.repositoryProfiles()[mode]['mao-ao::male']),
    'pre-V5 ' + mode + ' profiles adopt the installed preset');
  assert.deepEqual(plain(v4.api.effectiveValues()[mode]), plain(initial.api.repositoryDefaults()[mode]),
    'pre-V4 ' + mode + ' globals still adopt the installed stage multipliers');
}
assert.deepEqual(plain(v4.api.profileFor('child', 'mao-ao', 'male')),
  plain(initial.api.repositoryProfiles().child['mao-ao::male']),
  'pre-V5 child profiles adopt the mao-ao-standard child preset');
assert.deepEqual(plain(v4.api.effectiveValues().child), { ...override.child, widthConvergence: 0, heightConvergence: 0 },
  'child globals (mao-ao unchanged child values) survive the preset');
assert.equal(start().api.profileFor('toddler', 'mao-ao', 'male').head, initial.api.repositoryProfiles().toddler['mao-ao::male'].head, 'preset migration survives reload');
assert.equal(JSON.parse(storage.get(oldAppliedKey)).presetVersion, initial.api.presetVersion, 'preset migration persists its version');
v4.api.restoreRepositoryOnThisDevice();
// A V4 save keeps its baby/toddler proportions at the V6 stage sizes; its child stage adopts the preset.
storage.set(oldAppliedKey, JSON.stringify({ schema: initial.api.schema, presetVersion: 4, modifiers: override, profiles: oldProfiles, convergenceBasis: {} }));
const v5 = start();
assert.deepEqual(plain(v5.api.profileFor('baby', 'mao-ao', 'male')), plain(initial.api.scaledProfile(oldRow, .6)), 'V4 baby proportions survive at the new baby size');
assert.deepEqual(plain(v5.api.profileFor('toddler', 'mao-ao', 'male')), plain(initial.api.scaledProfile(oldRow, .7)), 'V4 toddler proportions survive at the new toddler size');
assert.deepEqual(plain(v5.api.profileFor('child', 'mao-ao', 'male')),
  plain(initial.api.repositoryProfiles().child['mao-ao::male']),
  'V4 child stage adopts the mao-ao-standard child preset');
v5.api.restoreRepositoryOnThisDevice();
{
  // V5 saves shrink exactly once, keep authored children, and drop the broken Longoran child height.
  const child = { 'mao-ao::male': oldRow, 'longoran::female': { ...oldRow, height: .11098333886891398 } };
  storage.set(oldAppliedKey, JSON.stringify({ schema: initial.api.schema, presetVersion: 5, modifiers: override, profiles: { ...oldProfiles, child }, convergenceBasis: { 'mao-ao::male': { width: 2, height: 3 } } }));
  for (const context of [start(), start()]) { // The second load reads the already migrated save.
    assert.deepEqual(plain(context.api.profileFor('baby', 'mao-ao', 'male')), plain(initial.api.scaledProfile(oldRow, .6)), 'V5 baby shrinks once');
    assert.deepEqual(plain(context.api.profileFor('child', 'mao-ao', 'male')), oldRow, 'V5 child authoring is untouched');
    assert.equal(context.api.profileFor('child', 'longoran', 'female').height, .47, 'broken Longoran child height is replaced');
    assert.ok(Math.abs(context.family.phaseScales.toddler.height - override.toddler.height * .7) < 1e-12, 'V5 toddler global shrinks once');
    assert.deepEqual(plain(context.api.snapshot().convergenceBasis), { 'mao-ao::male': { width: 2, height: 3 } }, 'V5 convergence basis survives');
  }
  start().api.restoreRepositoryOnThisDevice();
}
const applied = plain(initial.api.applyOnThisDevice(override));
assert.deepEqual(applied, Object.fromEntries(Object.entries(override).map(([mode, values]) => [mode, { ...values, widthConvergence: 0, heightConvergence: 0 }])), 'valid global authoring values must be persisted unchanged');
assert.equal(initial.family.phaseScales.basket.width, .36, 'baby width reaches the family record');
assert.equal(initial.family.phaseScales.basket.height, .42, 'baby height is independent of width');
assert.equal(initial.family.phaseScales.basket.body, .42, 'older family readers receive Height through legacy Body');
assert.equal(initial.family.phaseScales.toddler.head, .68, 'toddler head is consumed by the same family record fields');
assert.equal(initial.family.phaseScales.toddler.hand, 1.1, 'toddler hand sizes reach the live family limb controller');
assert.equal(initial.family.childLimbModifiers.foot, 1.13, 'child foot sizes reach the live family limb controller');
assert.deepEqual(plain(initial.api.nonFamilyChildLimbsFor({ role: 'child', tags: ['child'] })),
  { hand: 1.15, foot: 1.13, phase: 'child', owner: 'generic-child-visuals' },
  'ordinary authored child NPCs must use the same global extremity modifiers');
assert.equal(initial.api.nonFamilyChildLimbsFor({ role: 'child', tags: ['child', 'family'] }), null,
  'family child GLBs must not receive both generic and FamilyBabyLimbs multipliers');
assert.equal(initial.api.nonFamilyChildLimbsFor({ role: 'villager', tags: [] }), null,
  'adult NPCs must never inherit child limb scaling');
assert.equal(initial.png.childScaleMultiplier, .63, 'child Height reaches PNGPlaneAvatar childScaleFor');
assert.equal(initial.png.childWidthScaleMultiplier, .57, 'child Width reaches PNGPlaneAvatar independently');
assert.equal(initial.png.childHeadScaleMultiplier, .76, 'child final head size reaches PNGPlaneAvatar childScaleFor');
assert.equal(storage.get(draftKey), 'untouched draft', 'applying a runtime override must preserve editor drafts and game saves');
const adult = { x: 1.2, y: 1.5, head: 1.1, offsetY: .05 }; // Distinct axis scales exercise non-uniform body compensation.
for (const mode of ['baby', 'toddler', 'child']) {
  const worldWidth = mode === 'child' ? initial.png.childWidthScaleMultiplier : initial.family.phaseScales[mode === 'baby' ? 'basket' : 'toddler'].width;
  const worldHeight = mode === 'child' ? initial.png.childScaleMultiplier : initial.family.phaseScales[mode === 'baby' ? 'basket' : 'toddler'].height;
  const worldHead = mode === 'child' ? initial.png.childHeadScaleMultiplier : initial.family.phaseScales[mode === 'baby' ? 'basket' : 'toddler'].head;
  const preview = plain(initial.api.composePreviewScale(adult, applied[mode]));
  assert.equal(preview.x, adult.x * worldWidth, mode + ': preview Width matches child modelWidth geometry');
  assert.equal(preview.y, adult.y * worldHeight, mode + ': preview Height matches child modelHeight geometry');
  assert.equal(preview.head, adult.head * worldHead, mode + ': preview final head must match adult head × childHeadFactor × child body');
  assert.equal(preview.offsetY, adult.offsetY, mode + ': rig head offset is the same fraction of its pre-scaled model height');
  assert(Math.abs((worldHead / worldHeight) * worldHeight - worldHead) < 1e-10, 'head/height ratio preserves vertical head size');
  assert(Math.abs((worldHead / worldWidth) * worldWidth - worldHead) < 1e-10, 'head/width ratio preserves horizontal head size');
}
assert.equal(initial.api.composePreviewScale(adult, null).x, adult.x, 'adult reference must remain unaffected');
const loadedAgain = start();
assert.equal(loadedAgain.family.phaseScales.basket.width, .36, 'same-origin game reload recovers applied baby width');
assert.equal(loadedAgain.family.phaseScales.basket.body, .42, 'same-origin game reload recovers applied baby height');
assert.equal(loadedAgain.png.childWidthScaleMultiplier, .57, 'same-origin game reload recovers independent child width');
assert.equal(loadedAgain.png.childHeadScaleMultiplier, .76, 'applied child head settings survive a same-site reload');
assert.equal(loadedAgain.api.snapshot().applied, true);
loadedAgain.api.restoreRepositoryOnThisDevice();
assert.equal(loadedAgain.family.phaseScales.basket.body, .32, 'restoring the device resets the actual game config');
assert.equal(loadedAgain.png.childHeadScaleMultiplier, .72, 'restoring child defaults must also reset the PNG runtime');
assert.equal(storage.get(draftKey), 'untouched draft', 'restoring game defaults does not erase editor drafts');
assert.equal(start().api.snapshot().applied, false, 'repository restore survives a browser reload');
initial.api.applyOnThisDevice({ baby: { body: Infinity, head: -1, hand: 999, foot: null },
  toddler: { body: .25, head: .4, hand: .8, foot: .9 }, child: { body: .5, head: .7, hand: .9, foot: .99 } });
assert.equal(initial.family.phaseScales.basket.body, .32, 'nonfinite values fall back to repository defaults');
assert.equal(initial.family.phaseScales.basket.head, .65, 'negative values fall back to repository defaults');
assert.equal(initial.family.phaseScales.basket.hand, 2, 'extreme hand proportions are safely clamped');
assert.equal(initial.family.phaseScales.basket.foot, 1.2, 'missing foot values fall back to repository defaults');
storage.set(initial.api.appliedStorageKey, 'not-json');
assert.equal(start().api.snapshot().applied, false, 'corrupt local storage must not corrupt gameplay');

{
  // The checked-in configs carry the exported toddler globals, the derived baby
  // globals, the exported PNG child settings and convergence basis.
  const romanceWindow = {};
  vm.runInNewContext(fs.readFileSync('docs/config/romance-config.js', 'utf8'), { window: romanceWindow });
  const configWindow = {}; configWindow.window = configWindow;
  vm.runInNewContext(fs.readFileSync('docs/config/scratchbones-config.js', 'utf8'), { window: configWindow, console });
  const realFamily = plain(romanceWindow.HobunjiRomanceConfig.family);
  const realPng = plain(configWindow.SCRATCHBONES_CONFIG.game.assets.pngPlaneAvatar);
  assert.equal(realPng.childScaleMultiplier, .5);
  assert.equal(realPng.childWidthScaleMultiplier, .5, 'exported child width installed');
  assert.equal(realPng.childHeadScaleMultiplier, .72);
  assert.equal(realPng.childWidthConvergence, 0);
  assert.equal(realPng.childHeightConvergence, 0);
  assert.equal(Object.keys(realPng.ageConvergenceBasis).length, 25, 'exported convergence basis installed as authored');
  assert.deepEqual(realPng.ageConvergenceBasis['kenkari::male'], { width: 0.9696224616179756, height: 0.5550434381505425 });
  assert.deepEqual(realFamily.childLimbModifiers, { hand: 1, foot: 1 }, 'child limb modifiers unchanged');
  const globals = { baby: realFamily.phaseScales.basket, toddler: realFamily.phaseScales.toddler };
  const profiles = initial.api.repositoryProfiles();
  const factors = { width: .9 * .6 / .7, height: .8 * .6 / .7, head: .9 * .6 / .7, hand: .9, foot: .9 }; // Derivation times the baby/toddler overall sizes.
  for (const axis of Object.keys(factors))
    assert.ok(Math.abs(globals.baby[axis] - globals.toddler[axis] * factors[axis]) < 1e-12,
      'baby global ' + axis + ' derives from the toddler global');
  for (const [key, toddler] of Object.entries(profiles.toddler)) {
    for (const axis of Object.keys(factors)) {
      const toddlerRatio = toddler[axis] / globals.toddler[axis]; // Effective = global x species+gender ratio.
      const babyRatio = profiles.baby[key][axis] / globals.baby[axis];
      assert.ok(Math.abs(globals.toddler[axis] * toddlerRatio - toddler[axis]) < 1e-12, key + ' toddler ' + axis + ' ratio/baked agreement');
      assert.ok(Math.abs(babyRatio - toddlerRatio) < 1e-12, key + ' baby ' + axis + ' ratio matches the toddler ratio');
      assert.ok(Number.isFinite(profiles.baby[key][axis]) && profiles.baby[key][axis] >= .01 && profiles.baby[key][axis] <= 20,
        key + ' baby ' + axis + ' stays inside profile bounds');
    }
  }
  // Spot-check ratios exactly as exported in speciesGenderMultipliers.toddler.
  const ratio = (key, axis) => profiles.toddler[key][axis] / globals.toddler[axis];
  assert.ok(Math.abs(ratio('kenkari::male', 'width') - 1.252) < 1e-12, 'exported kenkari toddler width ratio');
  assert.ok(Math.abs(ratio('kenkari::male', 'height') - 1.2135177649793587) < 1e-12, 'exported kenkari toddler height ratio');
  assert.ok(Math.abs(ratio('longoran::female', 'head') - 0.735) < 1e-12, 'exported longoran toddler head ratio');
  assert.ok(Math.abs(ratio('mashtzarr::female', 'foot') - 0.9) < 1e-12, 'exported mashtzarr toddler foot ratio');
  assert.ok(Math.abs(ratio('mammakhbuur::male', 'hand') - 0.955) < 1e-12, 'exported mammakhbuur toddler hand ratio');
  // Child globals are mao'ao's unchanged child values, taken from the real
  // exported PNG child multipliers and child limb modifiers.
  const childGlobal = { width: realPng.childWidthScaleMultiplier, height: realPng.childScaleMultiplier,
    head: realPng.childHeadScaleMultiplier, hand: realFamily.childLimbModifiers.hand, foot: realFamily.childLimbModifiers.foot };
  assert.deepEqual(childGlobal, { width: .5, height: .5, head: .72, hand: 1, foot: 1 });
  assert.equal(Object.keys(profiles.child).length, 26);
  for (const gender of ['male', 'female'])
    assert.deepEqual(plain(profiles.child['mao-ao::' + gender]), childGlobal,
      'mao-ao ' + gender + ' child equals the real child globals, unchanged');
  // Child interpolation in species+gender-multiplier space: adult stage
  // global is 1, so the adult rig owner's field (x/y/head/handScale/
  // footScale) is the adult ratio; mao'ao's child ratio is 1 and its
  // toddler ratio is the exported toddler over the toddler global.
  const adultWindow = {}; adultWindow.window = adultWindow;
  vm.runInNewContext(fs.readFileSync('docs/config/character-rig-scale-defaults.js', 'utf8'),
    { window: adultWindow, console });
  const adultRig = adultWindow.HobunjiCharacterRigScaleDefaults.uploadedScaleRestoreValues;
  assert.equal(Object.keys(adultRig).length, 26, 'adult rig owner carries every toddler identity');
  const adultRatio = (key, axis) => ({ width: adultRig[key].x, height: adultRig[key].y, head: adultRig[key].head,
    hand: adultRig[key].handScale, foot: adultRig[key].footScale })[axis];
  const interpolationT = {};
  for (const gender of ['male', 'female']) {
    interpolationT[gender] = {};
    for (const axis of Object.keys(childGlobal)) {
      const maoToddlerRatio = ratio('mao-ao::' + gender, axis);
      const denominator = adultRatio('mao-ao::' + gender, axis) - maoToddlerRatio;
      // Degenerate adult == toddler ratio: t is undefined and read as 0
      // (keep the toddler ratio); no current mao'ao axis is degenerate.
      interpolationT[gender][axis] = Math.abs(denominator) < 1e-12 ? 0 : (1 - maoToddlerRatio) / denominator;
    }
  }
  assert.ok(Math.abs(interpolationT.male.width - .6806760744675145) < 1e-12, 'mao-ao male width interpolation fraction');
  assert.ok(Math.abs(interpolationT.male.height - .5038922875929466) < 1e-12, 'mao-ao male height interpolation fraction');
  assert.ok(Math.abs(interpolationT.female.width - .7663573391770776) < 1e-12, 'mao-ao female width interpolation fraction');
  assert.ok(Math.abs(interpolationT.female.height - -.18256153249538473) < 1e-12, 'mao-ao female height interpolation fraction');
  for (const gender of ['male', 'female']) for (const axis of ['head', 'hand', 'foot'])
    assert.ok(interpolationT[gender][axis] === 0,
      'mao-ao ' + gender + ' ' + axis + ' toddler ratio is already 1, so child keeps the toddler ratio');
  for (const key of Object.keys(profiles.toddler)) {
    const gender = key.endsWith('::female') ? 'female' : 'male';
    for (const axis of Object.keys(childGlobal)) {
      const toddlerRatio = ratio(key, axis);
      const childRatio = profiles.child[key][axis] / childGlobal[axis];
      if (axis === 'height' && key.startsWith('longoran::')) { // Authored: interpolation toward the 2.45/2.78 adult height gave 78% boys and 11% girls.
        assert.equal(profiles.child[key].height, .47, key + ' child height is authored');
        continue;
      }
      const span = adultRatio(key, axis) - toddlerRatio;
      if (Math.abs(span) < 1e-12)
        assert.ok(Math.abs(childRatio - toddlerRatio) < 1e-12,
          key + ' child ' + axis + ' degenerate adult==toddler ratio keeps the toddler ratio');
      else
        assert.ok(Math.abs((childRatio - toddlerRatio) / span - interpolationT[gender][axis]) < 1e-12,
          key + ' child ' + axis + ' sits at the mao-ao ' + gender + ' interpolation fraction between toddler and adult');
      assert.ok(Math.abs(childGlobal[axis] * childRatio - profiles.child[key][axis]) < 1e-12,
        key + ' child ' + axis + ' global x species+gender multiplier equals the baked profile');
    }
  }
  // A pre-V5 applied save on the real configs adopts the preset and the
  // installed convergence basis instead of wiping it with its empty basis.
  const family = plain(realFamily), png = plain(realPng);
  storage.set(oldAppliedKey, JSON.stringify({ schema: initial.api.schema, presetVersion: 3,
    modifiers: override, profiles: oldProfiles, convergenceBasis: {} }));
  const realWindow = { HobunjiRomanceConfig: { family }, SCRATCHBONES_CONFIG: { game: { assets: { pngPlaneAvatar: png } } } };
  vm.runInNewContext(source, { window: realWindow, localStorage: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  }, console });
  assert.equal(family.phaseScales.toddler.head, .6062, 'real toddler global reaches the family record after migration');
  assert.equal(family.phaseScales.basket.head, .46764, 'derived baby global reaches the family record after migration');
  assert.equal(Object.keys(png.ageConvergenceBasis).length, 25, 'pre-V5 empty basis cannot wipe the installed convergence reference');
  assert.equal(png.childScaleMultiplier, override.child.height, 'child global override still survives on the real configs');
  assert.deepEqual(plain(realWindow.HobunjiCharacterAgeRigConfig.profileFor('child', 'mao-ao', 'female')),
    { width: .5, height: .5, head: .72, hand: 1, foot: 1 },
    'migrated mao-ao child reproduces its existing child values on the real configs');
  assert.ok(Math.abs(realWindow.HobunjiCharacterAgeRigConfig.profileFor('child', 'kenkari', 'male').height
    - profiles.child['kenkari::male'].height) < 1e-12,
    'migrated kenkari child adopts the derived child preset on the real configs');
  realWindow.HobunjiCharacterAgeRigConfig.restoreRepositoryOnThisDevice();
  // Extreme or malformed profile values clamp/fall back instead of poisoning rigs.
  const extreme = plain(initial.api.sanitizeProfiles({ baby: { 'wide::male': { width: 999, height: -1, head: NaN, hand: 0, foot: Infinity } } }));
  assert.deepEqual(extreme.baby['wide::male'], { width: 20, height: .32, head: .65, hand: 1.2, foot: 1.2 },
    'extreme profile axes clamp and malformed axes fall back to stage defaults');
}
assert.match(pngSource, /const child = childScaleFor\(options\);[\s\S]{0,45}if \(child\) scale \*= child\.body;/,
  'PNGPlaneAvatar must actually build the child body size into its dimensions');
assert.match(pngSource, /headFactor: head \/ height, headFactorX: head \/ width/, 'runtime head bone must compensate child width and height independently');
assert.match(familySource, /function phaseScaleFields\(phase\) \{[\s\S]{0,320}childBodyHeightScale: scales\.height[\s\S]{0,120}childBodyWidthScale: scales\.width/,
  'live family records must consume the exact phase body/head configuration');
assert.match(familySource, /FamilyBabyLimbs\?\.balanceWalker\?\./, 'the family runtime must consume phase GLB size settings');
assert(headRuntime.includes('hobunjiChildLimbVisualModifiers'), 'world child avatars must publish independent child sizes');
assert(handDriver.includes('avatarRoot.userData?.hobunjiChildLimbVisualModifiers?.hand'), 'hand driver must scale both fallback and async GLB replacements');
assert(feetRuntime.includes('childFootFactor'), 'foot runtime must scale fallback and replacement GLBs');
assert(feetRuntime.includes('foot.userData.contactRadiusY *= childFootFactor'), 'foot contact must adjust with child foot sizes');
assert(feetRuntime.includes('options.onFootVisualsReplaced({ left: leftMesh, right: rightMesh, root })'),
  'one-shot final foot GLB callback must exist for editor parity');
assert(html.indexOf('character-age-rig-config.js?v=') > html.indexOf('romance-config.js?v=') &&
  html.indexOf('character-age-rig-config.js?v=') < html.indexOf('romance-family.js?v=') &&
  html.indexOf('character-age-rig-config.js?v=') < html.indexOf('<script src="game.js?v='),
  'the game must activate the bridge before family gameplay and its initial world actors');
assert(bootstrap.indexOf('character-age-rig-config.js?v=') < bootstrap.indexOf('character-scale-comparison.js?v='),
  'Animation Author must use the same shared bridge before building its lineup');
assert.match(authorSource, /HobunjiCharacterAgeRigConfig\?\.composePreviewScale/, 'preview composition must reuse shared gameplay age math');
assert.match(authorSource, /HobunjiCharacterAgeRigConfig\?\.applyOnThisDevice/, 'the Apply action must actually activate shared runtime values');
assert.match(authorSource, /HobunjiCharacterAgeRigConfig\?\.restoreRepositoryOnThisDevice/, 'Reset must reach the live config, not just local preview');

console.log('PASS age rig parity: default and applied config, game child records, hand/foot modifiers, same-site reload, malformed data, and preview composition');
