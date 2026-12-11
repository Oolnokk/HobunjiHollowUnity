#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict'); // Checks completed hatchling rendering with the game's private species database.
const fs = require('node:fs'); // Reads the real nest renderer and uploaded sprite dimensions.
const vm = require('node:vm'); // Exercises asynchronous baby builds without a graphics driver.
const source = fs.readFileSync('docs/js/den-nest-system.js', 'utf8'); // Runs the production rendering and alpha-target tagging code.

function vector(x = 0, y = 0, z = 0) {
  return { x, y, z, set(x, y, z) { Object.assign(this, { x, y, z }); } };
}
function group(name) {
  return {
    name, children: [], userData: {}, position: vector(), rotation: vector(), scale: vector(1, 1, 1),
    add(child) { this.children.push(child); child.parent = this; },
    remove(child) { this.children = this.children.filter(entry => entry !== child); child.parent = null; },
    traverse(visit) { visit(this); for (const child of this.children) child.traverse ? child.traverse(visit) : visit(child); },
  };
}

async function checkSpecies(kind, external = false) {
  const sprite = external ? 'skeeri_perched' : `${kind}_idle`; // External Skeeri use the same baby compositor with their native sprite dimensions.
  const png = fs.readFileSync(`docs/assets/creaturesprites/${sprite}.png`); // PNG headers provide the independent expected native aspect ratio.
  const aspect = png.readUInt32BE(20) / png.readUInt32BE(16); // Native height divided by width, independent of the legacy fallback.
  const scene = group('test_scene'); // Captures completed world roots and their alpha-target planes.
  const adultWidth = external ? .65 : 1.2; // Native small Skeeri width; other fixture species retain their existing configured width.
  const genotypeScale = external ? 1 : 1.5; // Found Skeeri are small (native 1x); other fixtures exercise inherited growth.
  const genotype = { sizeClass: external ? 'small' : 'large', base: { color: '#abcdef', copies: 2 } }; // Exact family genes must reach the compositor without a reroll.
  const nest = { col: 4, row: 7, w: 2, h: 2, floorY: -0.4, itemKey: `${kind}Baby`, liveBirth: true, remaining: 1, genotype }; // Explicit cave floor intentionally differs from the active surface query.
  const builds = []; // Captures actual model dimensions passed to the shared PNG avatar builder.
  const sleepingCalls = []; // Records the canonical sleeping frame request for external broods.
  const nativeFrames = []; // External Skeeri preserve their exact native two-color brood palette.
  let headDown = 0, disposedMaps = 0;
  const canvas = { width: 1, height: 1 }; // Composed canvas is sufficient for world-plane tagging in this fixture.
  const context = vm.createContext({
    document: { getElementById() {} }, performance,
    THREE: { CanvasTexture: class { constructor(image) { this.image = image; this.repeat = { set() {} }; this.offset = { set() {} }; } dispose() { disposedMaps++; } } },
    window: {
      SCRATCHBONES_CONFIG: { game: { livestock: { itemKinds: { [`${kind}Baby`]: kind }, animalWidths: { [kind]: adultWidth } } } },
      CreatureGenetics: { creatureSizeScale: () => ({ x: genotypeScale, y: genotypeScale }), applyCreatureBillboardScale(root, scale) { root.scale.set(1, scale.y, scale.x); } },
      AnimalSleepPresentation: external ? { SLEEP_SCALE_Y: .75, frameDescriptor(kind, def, sleeping) {
        sleepingCalls.push({ kind, sleeping }); return { frame: 'run2' };
      }, forceHeadDown() { headDown++; } } : undefined,
      SkeeriRuins: external ? { composeNestSleepFrame(palette, frame) { nativeFrames.push({ palette, frame }); return Promise.resolve(canvas); } } : undefined,
      CreatureGeneticsRender: {
        SPECIES: { [kind]: { base: { idle: `assets/creaturesprites/${sprite}.png` } } },
        async composeFrame(species, frame, genes) { assert.equal(species, kind); assert.equal(frame, 'idle'); assert.equal(genes, genotype); return canvas; },
      },
      PNGPlaneAvatar: { buildAnimalPlaneAvatarModel(three, url, options) {
        builds.push(options);
        const root = group(options.name); // Renderer receives the same front/back naming contract as the real avatar builder.
        for (const side of ['front', 'back']) root.add({ name: `${options.name}_${side}_plane`, userData: {}, material: {} });
        return { group: root, dispose() {} };
      } },
    },
  }); // Deliberately provides no window.CREATURE_DB, matching the real game's private registry.
  vm.runInContext(source, context);
  context.window.DenNestSystem.init({
    CREATURE_DB: { [kind]: { spriteAspect: aspect } }, _denNests: new Map(external ? [] : [['den', nest]]),
    getCurrentArea: () => 'den', getActiveScene: () => scene, activeSurfaceYAtWorld: () => 0, TILE: 32,
  });
  let controller, unregister; // External owners keep their authored locations and release their own session.
  if (external) {
    Object.assign(nest, { id: 'brood', areaId: 'den', records: [], available: () => true, genotype: null, palette: {body:'#abcdef',pattern:'#123456',eyes:'#abcdef'} });
    unregister = context.window.DenNestSystem.registerExternalNest(nest);
    controller = context.window.DenNestSystem.mountExternalSleepingBabies(nest, scene,
      [{ id: 'skeeri-baby', position: [4, 2, 7], yaw: .2 }], () => genotype);
  } else context.window.DenNestSystem.debugSnapshot();
  for (let turn = 0; turn < 12; turn++) await Promise.resolve(); // Completes the real async genotype composition and plane tagging.
  const debug = context.window.DenNestSystem.debugSnapshot(); // Confirms the baby reached a collectible rendered state.
  assert.equal(builds.length, 1);
  assert(Math.abs(builds[0].modelWidth - adultWidth * .3125) < 1e-12, `${kind}: all nest babies use the same fraction of adult width`);
  assert(Math.abs(builds[0].modelHeight / builds[0].modelWidth - aspect) < 1e-12, `${kind}: nest hatchling uses the native PNG proportions from the injected registry`);
  assert.equal(debug.renderedContents, 1);
  assert.equal(debug.babyRecords[0].stage, 'ready');
  assert.equal(debug.babyRecords[0].alphaReady, true);
  assert.equal(debug.babyRecords[0].hitPlanes, 2);
  assert.equal(debug.babyBuildFailures, 0);
  if (external) {
    assert.equal(sleepingCalls.length, 1);
    assert.equal(debug.babyRecords[0].sizeMultiplier, 1);
    assert.equal(sleepingCalls[0].kind, kind);
    assert.equal(sleepingCalls[0].sleeping, true);
    assert.equal(nativeFrames[0].palette, nest.palette);
    assert.equal(nativeFrames[0].frame, 'run2');
    assert.equal(headDown, 1);
    assert(builds[0].name.startsWith('external_nest_baby_'), 'external baby is not registered for per-render texture replacement');
    assert.equal(scene.children[0].position.y, 2);
    assert.equal(scene.children[0].rotation.y, .2);
    assert.equal(nest.loaded, 1);
    controller.tick();
    assert.equal(scene.children[0].position.y, 2, 'no separate bobbing animation');
  } else {
    assert(builds[0].name.startsWith('nest_sleep_'), 'wild baby is registered for the shared static sleep presenter');
    assert(Math.abs(scene.children[0].position.y - debug.babyRecords[0].groundLift - nest.floorY) < 1e-12, 'hatchling and nest furniture share the captured cave floor');
  }
  assert.equal(scene.children[0].scale.z, genotypeScale, 'rotated billboard width retains the inherited scale');
  assert.equal(scene.children[0].scale.y, genotypeScale * (external ? .75 : .5), 'normal inherited scale and sleeping flattening are both applied');
  assert(scene.children[0].children.every(plane => plane.userData.nestContentAlphaCanvas === canvas), 'both targetable sprite planes use the inherited-genotype canvas');
  if (external) { controller.dispose(); unregister(); assert.equal(scene.children.length, 0); assert.equal(nest.loaded, 0); assert.equal(disposedMaps,2,'both owned maps disposed once'); }
}

async function main() {
  for (const kind of ['nelk', 'nazgraku']) await checkSpecies(kind);
  await checkSpecies('skeeri', true);
  console.log('Nelk and Nazgraku hatchlings complete genotype rendering and alpha targeting with native PNG aspect ratios.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
