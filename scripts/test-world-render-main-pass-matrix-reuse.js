#!/usr/bin/env node
'use strict';

// Executes the shipped world render pipeline and checks which native renders would
// re-walk the scene's matrices (three.js does that while scene.autoUpdate is true).
// The main pass walks; the outline passes that redraw the same scene from the same
// camera right after it (screen mask, shell, target, seam ID, Perception overlay) reuse those matrices.
// A failed main pass, a target pass on another scene, and the A/B switch all fall
// back to a normal walk, and scene.autoUpdate is always restored.

const assert = require('node:assert/strict');
const { createWorldRenderPipelineHarness } = require('./lib/world-render-pipeline-harness.js');

function setup(mode) {
  const h = createWorldRenderPipelineHarness({ outlineMode: 'default' }).init();
  h.pipeline.setGeneratedOutlineMode(mode);
  h.activeScene.autoUpdate = true;
  h.farmScene.autoUpdate = true;
  const native = h.renderer.__hobunjiR128NativeRender;
  h.renderer.__hobunjiR128NativeRender = (scene, camera) => {
    native(scene, camera);
    const entry = h.log[h.log.length - 1];
    entry.walks = scene.autoUpdate === true; // What three.js would see at this render.
    entry.pass = h.pipeline.currentPass();
  };
  return h;
}
// pngDepth is left out: png-plane-outline-occluder.js owns its own skip, and the harness stubs that module.
const walkingPasses = events => events.filter(e => e.kind === 'render' && e.walks && e.pass !== 'pngDepth' && (e.scene === 'active' || e.scene === 'farm')).map(e => `${e.pass}:${e.scene}`);
const passRender = (events, pass) => events.filter(e => e.kind === 'render' && e.pass === pass);

// Screen-mask outlines (the default mode): one walk, by the main pass.
{
  const h = setup('screen');
  const events = h.frame();
  assert.deepEqual(walkingPasses(events), ['main:active'], 'only the main pass walks the scene');
  assert.equal(passRender(events, 'screenOutlineMask').length, 1, 'the screen mask still draws');
  assert.equal(h.activeScene.autoUpdate, true, 'scene.autoUpdate is restored after the frame');
  const reuse = h.pipeline.snapshot().mainPassMatrixReuse;
  assert.equal(reuse.enabled, true);
  assert.equal(reuse.reused, 1);
}

// Shell outlines, a target highlight on the farm (the active scene) and seam IDs: all reuse.
{
  const h = setup('shell');
  h.activeScene = h.farmScene;
  h.area = 'farm';
  h.settings.seamOutlines = true;
  h.pipeline.setTargetHighlights([new h.THREE.Mesh()], true);
  const events = h.frame();
  assert.ok(passRender(events, 'shell').length && passRender(events, 'target').length && passRender(events, 'seamId').length,
    'the shell, target and seam-ID passes all draw');
  assert.deepEqual(walkingPasses(events), ['main:active'], 'shell, target and seam-ID passes reuse the main-pass matrices');
  assert.equal(h.farmScene.autoUpdate, true);
}

// Perception/Farmwork mask overlay redraws the whole scene after the composite: it reuses too, outlines on or off.
for (const outlines of [true, false]) {
  const h = setup('screen');
  h.settings.outlines = outlines;
  h.window.PerceptionMode = { renderOverlay: (renderer, scene, camera, withMatrices) => withMatrices(scene, () => renderer.render(scene, camera)) };
  const events = h.frame();
  assert.equal(passRender(events, 'perception').length, 1, 'the overlay mask still draws');
  assert.deepEqual(walkingPasses(events), ['main:active'], `perception overlay reuses the main-pass matrices (outlines ${outlines})`);
  assert.equal(h.activeScene.autoUpdate, true);
}

// Target pass on the farm while the main pass drew a zone: the farm was not walked this frame.
{
  const h = setup('screen');
  h.pipeline.setTargetHighlights([new h.THREE.Mesh()], true);
  const events = h.frame();
  assert.deepEqual(walkingPasses(events), ['main:active', 'target:farm'], 'a scene the main pass did not draw still walks');
  assert.equal(h.pipeline.snapshot().mainPassMatrixReuse.skippedStale, 1);
}

// A/B switch off restores the old behaviour.
{
  const h = setup('screen');
  assert.equal(h.pipeline.setReuseMainPassMatrices(false), false);
  assert.deepEqual(walkingPasses(h.frame()), ['main:active', 'screenOutlineMask:active'], 'disabled: the mask pass walks again');
  h.pipeline.setReuseMainPassMatrices(true);
  assert.deepEqual(walkingPasses(h.frame()), ['main:active']);
}

// A scene that already opts out of auto updates is left alone.
{
  const h = setup('screen');
  h.activeScene.autoUpdate = false;
  h.frame();
  assert.equal(h.activeScene.autoUpdate, false, 'an opted-out scene is not switched back on');
  assert.equal(h.pipeline.snapshot().mainPassMatrixReuse.reused, 0);
}

// A failed main pass never lets a later frame's outline pass reuse stale matrices.
{
  const h = setup('screen');
  let fail = true;
  h.throwOn = () => fail && h.pipeline.currentPass() === 'main';
  assert.throws(() => h.frame(), /synthetic native render failure/);
  assert.equal(h.activeScene.autoUpdate, true);
  fail = false;
  assert.deepEqual(walkingPasses(h.frame()), ['main:active'], 'the next frame walks in its own main pass and reuses that');
}

console.log('world render main-pass matrix reuse: ok');
