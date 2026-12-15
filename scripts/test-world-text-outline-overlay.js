#!/usr/bin/env node
'use strict';

// Regression guard for the world-popup disappearance introduced when popup and
// ambient dialogue CanvasTexture planes were withheld from the outlined base
// pass and redrawn after the final composite. game.js uses a separate fixed
// post-process camera, so the presentation pass must be recognized from the
// outline composite material rather than the gameplay camera's layer mask.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'docs/js/outline-render-performance.js'), 'utf8');

class Layers {
  constructor(mask = 1) { this.mask = Number(mask) >>> 0; }
  set(channel) { this.mask = (1 << Number(channel)) >>> 0; }
  disable(channel) { this.mask = (this.mask & ~((1 << Number(channel)) >>> 0)) >>> 0; }
  enable(channel) { this.mask = (this.mask | ((1 << Number(channel)) >>> 0)) >>> 0; }
  enableAll() { this.mask = 0xFFFFFFFF >>> 0; }
}

class Renderer {
  constructor() {
    this._target = null;
    this.autoClear = true;
    this.shadowMap = { enabled: false, autoUpdate: true };
    this.info = { render: { calls: 0, triangles: 0, points: 0, lines: 0 } };
    this.calls = [];
  }
  getRenderTarget() { return this._target; }
  setRenderTarget(target) { this._target = target || null; }
  clearDepth() { this.calls.push({kind:'clearDepth',target:this._target}); } // A compositor actor-mask pass clears depth but preserves the fully rendered canvas color.
}
Renderer.prototype.render = function render(scene, camera) {
  this.calls.push({ scene: scene?.name || '', mask: Number(camera?.layers?.mask ?? 0) >>> 0, target: this._target, autoUpdate: scene?.autoUpdate,
    popupVisible:scene?.testPopup?.visible, popupLayers:scene?.testPopup?.layers?.mask,
    popupOrder:scene?.testPopup?.renderOrder, noteOrder:scene?.scoreNote?.renderOrder,
    secondNoteOrder:scene?.secondNote?.renderOrder, secondNoteDepthTest:scene?.secondNote?.material?.depthTest,
    noteVisible:scene?.scoreNote?.visible, noteDepthTest:scene?.scoreNote?.material?.depthTest, actorColorWrite:scene?.maskActor?.material?.colorWrite,
    actorDepthWrite:scene?.maskActor?.material?.depthWrite, actorAlphaTest:scene?.maskActor?.material?.alphaTest,
    effectLayers:scene?.maskEffect?.layers?.mask, actorLayers:scene?.maskActor?.layers?.mask });
};

class Color {
  constructor(value) { this.value = value; this.isColor = true; }
  copy(other) { this.value = other?.value; return this; }
  set(value) { this.value = value; return this; }
}
class Matrix3 {
  constructor() { this.isMatrix3 = true; }
  copy() { return this; }
  identity() { return this; }
}
class ShaderMaterial {
  constructor(options = {}) {
    Object.assign(this, options);
    this.isShaderMaterial = true;
    this.userData = {}; // Used by outline-render-performance.js to tag its shared alpha-aware target materials.
  }
}

const THREE = {
  WebGLRenderer: Renderer,
  BackSide: 'back-side',
  DoubleSide: 'double-side',
  LessEqualDepth: 'less-equal-depth',
  AdditiveBlending: 'additive-blending',
  Color,
  Matrix3,
  ShaderMaterial,
};
let clock = 0;
const performanceStub = { now: () => ++clock };
const documentStub = {
  readyState: 'complete',
  getElementById: () => null,
  addEventListener() {},
};
const windowObject = { THREE };
const context = { window: windowObject, document: documentStub, performance: performanceStub, console };
vm.createContext(context);
vm.runInContext(source, context, { filename: 'outline-render-performance.js' });

const api = windowObject.OutlineRenderPerformance;
assert.ok(api?.installed, 'OutlineRenderPerformance must install');

function makePopupMesh() {
  return {
    isMesh: true,
    renderOrder: 1200,
    visible: true,
    layers: new Layers(1),
    material: {
      map: { isCanvasTexture: true },
      depthTest: false,
      depthWrite: false,
    },
  };
}

function makeWorldScene(name, popup) {
  const scene = {
    name,
    isScene: true,
    overrideMaterial: null,
    background: { kind: 'world-background' },
    autoUpdate: true,
    children: [],
    traverse(callback) { callback(popup); },
  };
  // Real Three.js nodes always lead through their parent hierarchy to the
  // owning scene. The overlay registry uses that to drop moved/detached text.
  let root = popup;
  while (root.parent && !root.parent.isScene) root = root.parent;
  root.parent = scene;
  return scene;
}

function makePostScene(name = 'outline-post') {
  return {
    name,
    overrideMaterial: null,
    background: null,
    autoUpdate: true,
    children: [{
      material: {
        uniforms: {
          tColor: { value: {} },
          tEdgeId: { value: {} },
          uTexel: { value: {} },
          uSeamOutlinesOn: { value: 1 },
        },
      },
    }],
  };
}

function renderBase(renderer, scene, camera) {
  renderer.setRenderTarget({ texture: {}, depthTexture: {} });
  renderer.render(scene, camera);
}

function renderShell(renderer, scene, camera) {
  const previousMask = camera.layers.mask;
  const previousOverride = scene.overrideMaterial;
  camera.layers.set(1);
  scene.overrideMaterial = {
    isShaderMaterial: true,
    side: THREE.BackSide,
    uniforms: { uThickness: { value: 1 } },
  };
  renderer.render(scene, camera);
  scene.overrideMaterial = previousOverride;
  camera.layers.mask = previousMask;
}

function renderPost(renderer, scene, camera) {
  renderer.setRenderTarget(null);
  renderer.render(scene, camera);
}

function testFixedPostCameraAndUnrelatedPass() {
  const renderer = new Renderer();
  const popup = makePopupMesh();
  const worldScene = makeWorldScene('world', popup);
  const worldCamera = { layers: new Layers(0xFFFFFFFF) };
  const postScene = makePostScene();
  const postCamera = { layers: new Layers(1) }; // Mirrors a normal fixed fullscreen camera: default layer only.

  renderBase(renderer, worldScene, worldCamera);
  assert.strictEqual(popup.layers.mask, 1 << 6, 'popup must be withheld from the offscreen base pass on the reserved overlay layer');
  assert.strictEqual(popup.visible, true, 'popup visibility must be restored immediately after the base draw');
  const baseCall = renderer.calls.find(call => call.scene === 'world' && call.target !== null);
  assert.strictEqual(baseCall?.mask, 0xFFFFFFFF >>> 0, 'nested render hooks must still see the authoritative all-layers gameplay camera mask during the base pass');

  // An auxiliary offscreen render can arrive while a camp's scene is starting
  // or a preview is initialized. Even with MASK_ALL it is NOT a replacement
  // gameplay frame and must not steal the pending overlay.
  const auxiliaryWorld = makeWorldScene('camp-loading-preview', makePopupMesh()); // Independent scene used by the startup preview.
  const auxiliaryCamera = { layers: new Layers(0xFFFFFFFF) }; // Full layers formerly misclassified this preview as a new base frame.
  const beforeAuxiliary = api.snapshot(); // Prove preserved overlays by inspecting both counters and the final draw.
  renderer.setRenderTarget({ texture: {}, depthTexture: {} });
  renderer.render(auxiliaryWorld, auxiliaryCamera);
  assert.equal(popup.layers.mask, 1 << 6, 'an offscreen preview with another camera cannot reset the pending popup');
  assert.equal(api.snapshot().auxiliaryWorldBasePassesPreserved, beforeAuxiliary.auxiliaryWorldBasePassesPreserved + 1);
  assert.equal(api.snapshot().abandonedWorldTextOverlays, beforeAuxiliary.abandonedWorldTextOverlays);
  windowObject.GridTileAccessors = { getActiveScene: () => worldScene }; // The game can also render an auxiliary scene with the actual world camera.
  renderer.render(auxiliaryWorld, worldCamera);
  assert.equal(popup.layers.mask, 1 << 6, 'an auxiliary preview sharing the world camera cannot reset the pending popup either');
  assert.equal(api.snapshot().auxiliaryWorldBasePassesPreserved, beforeAuxiliary.auxiliaryWorldBasePassesPreserved + 2);
  delete windowObject.GridTileAccessors;

  // An auxiliary canvas render between base and composite was already covered.
  renderer.setRenderTarget(null);
  renderer.render({ name: 'auxiliary', overrideMaterial: null, children: [], autoUpdate: true }, { layers: new Layers(1) });
  assert.strictEqual(popup.layers.mask, 1 << 6, 'unrelated render calls must not discard a pending popup overlay');

  renderShell(renderer, worldScene, worldCamera);
  renderPost(renderer, postScene, postCamera);

  assert.strictEqual(api.classifyPass(renderer, postScene, postCamera), 'postOrDirect', 'default-layer fixed post camera must still be recognized as the outline presentation pass');
  assert.strictEqual(popup.layers.mask, 1, 'popup layer membership must be restored after the final overlay draw');
  assert.strictEqual(popup.visible, true, 'popup visibility must remain restored after the final overlay draw');

  const overlayCalls = renderer.calls.filter(call => call.scene === 'world' && call.target === null && call.mask === (1 << 6));
  assert.strictEqual(overlayCalls.length, 1, 'world popup must be drawn exactly once after the final composite');

  const uniforms = postScene.children[0].material.uniforms;
  assert.strictEqual(uniforms.uSeamOutlinesOn.value, 0, 'obsolete material seam composite must remain suppressed');
}

function testNoShellStillRestoresPopup() {
  const before = api.snapshot();
  const renderer = new Renderer();
  const popup = makePopupMesh();
  const worldScene = makeWorldScene('world-no-shell', popup);
  const worldCamera = { layers: new Layers(0xFFFFFFFF) };
  const postScene = makePostScene('outline-post-no-shell');
  const postCamera = { layers: new Layers(1) };

  renderBase(renderer, worldScene, worldCamera);
  renderPost(renderer, postScene, postCamera);

  assert.strictEqual(popup.layers.mask, 1, 'popup must be restored even when no shell pass ran');
  const overlayCalls = renderer.calls.filter(call => call.scene === 'world-no-shell' && call.target === null && call.mask === (1 << 6));
  assert.strictEqual(overlayCalls.length, 1, 'withheld popup must still be drawn once when shell outlines are disabled/skipped');

  const after = api.snapshot();
  assert.strictEqual(after.withheldWorldTextBasePasses, before.withheldWorldTextBasePasses + 1, 'debug counter must record the withheld base pass');
  assert.strictEqual(after.finalWorldTextOverlayPasses, before.finalWorldTextOverlayPasses + 1, 'debug counter must record the successful final popup overlay');
  assert.strictEqual(after.abandonedWorldTextOverlays, before.abandonedWorldTextOverlays, 'successful presentation must not increment abandoned-overlay diagnostics');
}

function testGameplayZoneChangeReplacesStaleOverlay() {
  const renderer = new Renderer();
  const stalePopup = makePopupMesh(), currentPopup = makePopupMesh(); // Independent text planes owned by the two world scenes.
  const oldScene = makeWorldScene('former-camp', stalePopup);
  const newScene = makeWorldScene('new-farm', currentPopup);
  const camera = { layers: new Layers(0xFFFFFFFF) };
  renderBase(renderer, oldScene, camera);
  assert.equal(stalePopup.layers.mask, 1 << 6);
  windowObject.GridTileAccessors = { getActiveScene: () => newScene }; // A real teleport must replace stale pending text.
  try {
    renderBase(renderer, newScene, camera);
    assert.equal(stalePopup.layers.mask, 1, 'a real zone switch retires the old frame');
    assert.equal(currentPopup.layers.mask, 1 << 6, 'the new active scene gets its own pending text overlay');
    renderPost(renderer, makePostScene('post-after-teleport'), { layers: new Layers(1) });
    assert.equal(currentPopup.layers.mask, 1, 'the new scene is presented and restored');
    assert.equal(renderer.calls.filter(call => call.scene === 'new-farm' && call.mask === (1 << 6)).length, 1);
  } finally {
    delete windowObject.GridTileAccessors;
  }
}

function testSameSceneAuxiliaryAndLiveCameraSwap() {
  const renderer = new Renderer();
  const popup = makePopupMesh(); // Shared active text plane that must appear only after the real game's base pass.
  const scene = makeWorldScene('wilderness-camp-world', popup);
  scene.scoreNote = popup; // The renderer fixture records whether each nested draw actually sees the popup.
  const originalCamera = { layers: new Layers(0xFFFFFFFF) }; // Current camera before a cinematic/teleport.
  const previewCamera = { layers: new Layers(0xFFFFFFFF) }; // A different camera drawing the same scene.
  windowObject.Combat = { deps: { getActiveCamera: () => originalCamera } }; // Real active camera is authoritative.
  try {
    renderBase(renderer, scene, originalCamera);
    const beforePreview = api.snapshot();
    renderBase(renderer, scene, previewCamera);
    assert.equal(api.snapshot().auxiliaryWorldBasePassesPreserved,
      beforePreview.auxiliaryWorldBasePassesPreserved + 1, 'offscreen alternate cameras preserve the pending overlay');
    assert.equal(api.snapshot().abandonedWorldTextOverlays,
      beforePreview.abandonedWorldTextOverlays, 'an auxiliary camera must not abandon the visible world frame');
    assert.equal(api.snapshot().sequenceInvalidations, beforePreview.sequenceInvalidations + 1,
      'auxiliary same-scene renders invalidate outdated matrix/shadow reuse sequences');
    assert.equal(renderer.calls.at(-1).noteVisible, false,
      'a full-layer preview camera cannot accidentally draw the reserved glyph or popup');
    assert.equal(popup.visible, true, 'alternate-camera visibility suppression restores the live popup');
    assert.equal(popup.layers.mask, 1 << 6, 'the original frame retains the reserved overlay layer');

    windowObject.Combat.deps.getActiveCamera = () => previewCamera; // Game adopts the other camera during a cinematic.
    const beforeSwitch = api.snapshot();
    renderBase(renderer, scene, previewCamera);
    assert.equal(api.snapshot().abandonedWorldTextOverlays,
      beforeSwitch.abandonedWorldTextOverlays + 1, 'a genuine camera handoff retires the prior frame');
    assert.equal(popup.layers.mask, 1 << 6, 'the newly active camera reserves its own overlay');
    renderPost(renderer, makePostScene('post-after-camera-switch'), { layers: new Layers(1) });
    assert.equal(popup.layers.mask, 1, 'presenting the active camera restores the popup to its original layer');
    assert.equal(renderer.calls.filter(call => call.scene === scene.name && call.mask === (1 << 6)).length, 1,
      'only the active camera gets the world-popup canvas pass');
  } finally {
    delete windowObject.Combat;
  }
}

function testPlateGatedScoreAvoidsHiddenFinalPass() {
  const renderer = new Renderer();
  const note = makePopupMesh(); // Uses the same CanvasTexture/depth/renderOrder contract as outdoor Scratchbone clues.
  note.renderOrder = 1202;
  note.userData={puzzleCaveScoreOverlay:true}; // Exactly the opt-in flag on every exterior Scratchbone ink and halo plane.
  const board = { visible: false }; // The score itself remains cached while the player stands off its activation plate.
  note.parent = board;
  const scene = makeWorldScene('plate-gated-score', note);
  const body={isMesh:true,visible:true,layers:new Layers(1),
    material:{map:{},transparent:true,alphaTest:.001,colorWrite:true,depthWrite:false,depthTest:true}}; // Soft portrait edges need the existing solid-pixel depth cutoff.
  const effect={isMesh:true,visible:true,layers:new Layers(1),
    material:{map:{},transparent:true,alphaTest:0,blending:THREE.AdditiveBlending,depthTest:true,depthWrite:false}}; // Additive eye/glow planes are not solid silhouettes.
  const root={visible:true,parent:scene,traverse(callback){callback(body);callback(effect);}}; // Real rigs have both opaque cutouts and transparent effects.
  body.parent=root;effect.parent=root;
  scene.scoreNote=note;scene.maskActor=body;scene.maskEffect=effect;
  api.setScoreCharacterRootsProvider(function*(){yield root;yield root;}); // Duplicate entries from active and corpse registries are deduplicated.
  const camera = { layers: new Layers(0xFFFFFFFF) };
  const post = makePostScene('outline-post-score');
  const postCamera = { layers: new Layers(1) };

  const before = api.snapshot();
  renderBase(renderer, scene, camera);
  renderPost(renderer, post, postCamera);
  assert.equal(renderer.calls.filter(call => call.scene === scene.name && call.target === null).length, 0,
    'a hidden note must not cause an extra final canvas draw');
  assert.equal(api.snapshot().finalWorldTextOverlayPasses, before.finalWorldTextOverlayPasses,
    'inactive scores do not consume world text overlay passes');

  board.visible = true;
  renderBase(renderer, scene, camera);
  renderShell(renderer, scene, camera);
  const beforeReplay = api.snapshot(); // A colorless render can use the base camera and target while temporarily replacing note depth settings.
  windowObject.HeldObjectRenderOrder = { replayingDepth: true };
  note.material.depthWrite = true;
  try {
    renderer.render(scene, camera);
  } finally {
    note.material.depthWrite = false;
    delete windowObject.HeldObjectRenderOrder;
  }
  assert.equal(renderer.calls.at(-1).noteVisible, false, 'held-item depth replays must not submit pending score notes');
  assert.equal(api.snapshot().abandonedWorldTextOverlays, beforeReplay.abandonedWorldTextOverlays,
    'the colorless replay must leave the actual world frame’s pending score intact');
  assert.equal(note.layers.mask, 1 << 6, 'score keeps its reserved layer until presentation');
  assert.equal(note.visible, true, 'replay visibility is restored before the final pass');
  renderPost(renderer, post, postCamera);
  assert.equal(renderer.calls.filter(call => call.scene === scene.name && call.target === null && call.mask === (1 << 6)).length, 1,
    'a newly active note draws once after the shell/post composite');
  assert.equal(note.layers.mask, 1, 'the active score restores its original scene layer after presentation');
  const depthClear=renderer.calls.findIndex(call=>call.kind==='clearDepth');
  const actorPass=renderer.calls.findIndex(call=>call.scene===scene.name&&call.target===null&&call.mask===(1<<24));
  const scorePass=renderer.calls.findIndex(call=>call.scene===scene.name&&call.target===null&&call.mask===(1<<6));
  assert(depthClear>=0&&depthClear<actorPass&&actorPass<scorePass,
    'after the outline composite, clear only depth, draw real character silhouettes, then draw the cliff-visible score');
  assert.equal(renderer.calls[actorPass].actorColorWrite,false,
    'the actor-depth pass cannot overwrite the already-composited player/NPC colors');
  assert.equal(renderer.calls[actorPass].actorDepthWrite,true,
    'character body planes write an alpha-aware depth silhouette even when their normal materials are translucent');
  assert.equal(renderer.calls[actorPass].actorAlphaTest,.35,
    'the actor depth pass must use solid 0.35 PNG coverage, not the soft 0.001 fringe');
  assert.equal(renderer.calls[actorPass].effectLayers,1,
    'an additive eye or glow plane must never stamp its full rectangle into depth');
  assert.equal(api.snapshot().scoreActorDepthMeshes,1,
    'a duplicated rig with a transparent glow contributes one real silhouette mesh');
  assert.equal(renderer.calls[scorePass].noteDepthTest,true,
    'the note must depth-test against the closer actor instead of covering the player or NPC');
  assert.equal(note.material.depthTest,false, 'note material returns to depth-independent base state after its final-pass mask');
  assert.equal(body.material.colorWrite,true, 'character original color-write state is restored after the mask pass');
  assert.equal(body.material.depthWrite,false, 'character original translucent depth-write behavior is restored');
  assert.equal(body.material.alphaTest,.001, 'portrait soft-edge alpha restores after the depth-only pass');
  assert.equal(effect.layers.mask,1, 'transparent eye glow never enters the mask layer');
  assert.equal(body.layers.mask,1, 'actor original render layers are unchanged by the temporary mask');

  board.visible = false;
  renderBase(renderer, scene, camera);
  renderPost(renderer, post, postCamera);
  assert.equal(renderer.calls.filter(call => call.scene === scene.name && call.target === null && call.mask === (1 << 6)).length, 1,
    'deactivating the plate removes the score again without a second overlay call');
  assert.equal(renderer.calls.filter(call=>call.kind==='clearDepth').length,1,
    'stepping off the plate must not trigger a second actor-depth replay');
  const noActiveScore = api.prepareDirectScoreOverlay(renderer, scene, camera, []);
  assert.equal(noActiveScore, null, 'a direct frame with no active score requires no overlay pass');
  board.visible = true;
  const finishDirectScore = api.prepareDirectScoreOverlay(renderer, scene, camera, [note]); // Emulate the canvas path with Outlines off.
  assert.equal(note.visible, false, 'direct base and target passes must not draw the note');
  const beforeDirect = api.snapshot(); // Compare the mask and overlay counters after direct presentation.
  renderer.render(scene, camera);
  finishDirectScore(true);
  assert.equal(api.snapshot().scoreActorDepthPasses, beforeDirect.scoreActorDepthPasses + 1);
  assert.equal(renderer.calls.at(-1).noteDepthTest, true, 'direct score tests against foreground silhouettes too');
  assert.equal(note.layers.mask, 1, 'direct score restores its original layer');
  assert.equal(note.visible, true, 'direct score restores its original visibility');
  const finishFailedFrame = api.prepareDirectScoreOverlay(renderer, scene, camera, [note]); // Failed world draws only release their temporary state.
  finishFailedFrame(false);
  assert.equal(api.snapshot().scoreActorDepthPasses, beforeDirect.scoreActorDepthPasses + 1);
  assert.equal(note.layers.mask, 1);
  assert.equal(note.visible, true);
  api.setScoreCharacterRootsProvider(() => []); // First-load camp fixture: actor provider exists but returns no scene-attached meshes.
  const beforeMissingMask = api.snapshot(); // A missing mask must be visible in the phone's existing Pixel Probe.
  const finishWithoutActors = api.prepareDirectScoreOverlay(renderer, scene, camera, [note]);
  finishWithoutActors(true);
  const afterMissingMask = api.snapshot();
  assert.equal(afterMissingMask.scoreFramesWithMissingActorMask, beforeMissingMask.scoreFramesWithMissingActorMask + 1);
  assert.equal(afterMissingMask.lastScoreMaskStatus, 'no-attached-actor-mesh');
  assert.equal(afterMissingMask.scoreActorDepthMeshes, 0, 'a missing actor mask does not report stale successful mesh counts');
  assert.equal(note.visible, true, 'the temporarily suppressed glyph is restored for the next frame');
  api.setScoreCharacterRootsProvider(null);
}

testFixedPostCameraAndUnrelatedPass();
testNoShellStillRestoresPopup();
testGameplayZoneChangeReplacesStaleOverlay();
testSameSceneAuxiliaryAndLiveCameraSwap();
testPlateGatedScoreAvoidsHiddenFinalPass();
console.log('world-text final-overlay regression guard passed');

// Gameplay owns final presentation, regardless of the painterly wrapper order.
// Simulate an early canvas composite, an offscreen precomposite, final canvas
// and perception. The same reservation covers both outlined and direct modes.
for (const outlined of [true, false]) {
  const renderer = new Renderer(), popup = makePopupMesh();
  const scene = makeWorldScene('managed-world', popup); scene.testPopup = popup;
  const camera = { layers: new Layers(0xffffffff) };
  const post = makePostScene('world_render_composite'), postCamera = {layers:new Layers(1)};
  const finish = api.prepareWorldTextOverlay(renderer, scene, camera);
  if (outlined) renderBase(renderer, scene, camera);
  else { renderer.setRenderTarget(null); renderer.render(scene,camera); }
  assert.equal(popup.visible,false,'text withheld for every world pass');
  if (outlined) {
    renderer.setRenderTarget({texture:{}}); renderer.render(post,postCamera);
    renderer.setRenderTarget(null); renderer.render(post,postCamera);
    renderer.render(post,postCamera);
  }
  renderer.setRenderTarget(null);
  renderer.render({name:'perception',children:[]},postCamera);
  assert.equal(renderer.calls.filter(c=>c.scene===scene.name&&c.mask===(1<<6)).length,0,'no intermediate presentation consumes text');
  assert.equal(finish(true),true);
  const last=renderer.calls.at(-1);
  assert.equal(last.scene,scene.name); assert.equal(last.target,null); assert.equal(last.mask,1<<6);
  assert.equal(last.popupVisible,true); assert.equal(last.popupLayers,1<<6);
  assert.equal(popup.visible,true); assert.equal(popup.layers.mask,1);
  assert.equal(finish(false),false,'cleanup does not draw twice');
  const next=api.prepareWorldTextOverlay(renderer,scene,camera);
  const count=renderer.calls.length;
  next(false);
  assert.equal(renderer.calls.length,count,'aborted frame draws no text');
  assert.equal(popup.visible,true); assert.equal(popup.layers.mask,1);
}
console.log('Explicit world text presentation passed');

// The pipeline's main pass need not be classified 'base' (its camera mask can exclude helper/overlay-only light bits).
// Any real matrix walk of the reserved scene must still let the final text draw reuse those matrices instead of
// re-walking the whole scene for ~1 draw (device Pixel Probe, 30 Nov: worldText 'matrix-walk' every popup frame).
{
  const renderer = new Renderer(), popup = makePopupMesh();
  const scene = makeWorldScene('walk-world', popup); scene.testPopup = popup; scene.autoUpdate = true;
  const camera = { layers: new Layers(0x7FFFFFFF) }; // Not MASK_ALL: classified 'other', like the live main pass.
  const finish = api.prepareWorldTextOverlay(renderer, scene, camera);
  renderer.setRenderTarget({ texture: {} });
  renderer.render(scene, camera); // Real walk: scene.autoUpdate is on.
  renderer.setRenderTarget(null);
  assert.equal(finish(true), true);
  const last = renderer.calls.at(-1);
  assert.equal(last.mask, 1 << 6, 'final text draw');
  assert.equal(last.autoUpdate, false, 'final text draw reuses the matrices the main pass just computed');
  assert.equal(scene.autoUpdate, true, 'and restores autoUpdate afterwards');
  // Without any walk since preparation, nothing is stamped and the text draw must walk for itself.
  const next = api.prepareWorldTextOverlay(renderer, scene, camera);
  scene.autoUpdate = false; renderer.setRenderTarget({ texture: {} }); renderer.render(scene, camera); scene.autoUpdate = true;
  renderer.setRenderTarget(null);
  next(true);
  assert.equal(renderer.calls.at(-1).autoUpdate, true, 'no stale stamp: a render that reused matrices does not mark them fresh');
}
console.log('Explicit world text reuses the main pass matrices passed');

// Active notes are discovered immediately from the plate owner, even when
// the previous full-scene candidate scan did not include their new meshes.
for (const outlined of [true,false]) {
  const renderer=new Renderer(), popup=makePopupMesh();
  const scene=makeWorldScene('mixed-managed-overlay',popup);scene.testPopup=popup;
  const camera={layers:new Layers(0xffffffff)};
  const empty=api.prepareWorldTextOverlay(renderer,scene,camera);empty(false);
  const note=makePopupMesh(), halo=makePopupMesh();
  note.userData=halo.userData={puzzleCaveScoreOverlay:true};
  note.renderOrder=1204;halo.renderOrder=1202;halo.material=note.material;
  const board={visible:true,parent:scene};note.parent=halo.parent=board;
  scene.scoreNote=note;scene.secondNote=halo;
  const body={isMesh:true,visible:true,layers:new Layers(1),material:{map:{},transparent:true,alphaTest:.001,colorWrite:true,depthWrite:false,depthTest:true}};
  const invisible={isMesh:true,visible:true,layers:new Layers(1),material:{opacity:0,depthTest:true,colorWrite:true}};
  const actor={visible:true,parent:scene,traverse(fn){fn(body);fn(invisible)}};body.parent=invisible.parent=actor;
  api.setScoreCharacterRootsProvider(()=>[actor]);
  const start=api.snapshot(), finish=api.prepareWorldTextOverlay(renderer,scene,camera,[note,halo,note]);
  assert.equal(note.visible,false);assert.equal(halo.visible,false);
  if(outlined)renderBase(renderer,scene,camera);else renderer.render(scene,camera);
  renderer.setRenderTarget(null);renderer.render({name:'perception',children:[]},{layers:new Layers(1)});
  assert.equal(finish(true),true);
  const draw=renderer.calls.at(-1);
  assert.equal(draw.mask,1<<6);assert.equal(draw.noteDepthTest,true);assert.equal(draw.secondNoteDepthTest,true);
  assert.ok(draw.secondNoteOrder<draw.noteOrder && draw.noteOrder<draw.popupOrder,'halos then note ink then ordinary popups');
  assert.equal(note.material.depthTest,false,'shared note material restored once');
  assert.equal(note.renderOrder,1204);assert.equal(halo.renderOrder,1202);
  assert.equal(note.layers.mask,1);assert.equal(halo.layers.mask,1);assert.equal(popup.layers.mask,1);
  assert.equal(api.snapshot().scoreActorDepthPasses,start.scoreActorDepthPasses+1);
  assert.equal(api.snapshot().scoreActorDepthMeshes,1,'fully transparent actor effect excluded');
  board.visible=false;
  const before=renderer.calls.length, hidden=api.prepareWorldTextOverlay(renderer,scene,camera,[note,halo]);
  hidden(true);
  assert.equal(renderer.calls.length,before+1,'ordinary popup alone adds only its existing single overlay draw');
  assert.equal(api.snapshot().scoreActorDepthPasses,start.scoreActorDepthPasses+1,'hidden plate never adds actor mask');
  api.setScoreCharacterRootsProvider(null);
}
console.log('Managed mixed popup and Scratchbone score parity passed');
