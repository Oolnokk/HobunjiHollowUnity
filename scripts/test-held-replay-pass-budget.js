'use strict';

// Regression for Northern Cliffs outdoor-FPS fixes: internal render bypass,
// safe offscreen participant filtering, and per-elevation depth scissoring.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = relative => fs.readFileSync(path.join(__dirname, '..', relative), 'utf8');
const src = read('docs/js/held-object-render-order.js');
const pixel = read('docs/js/pixel-probe.js');

function block(start, end) {
  const a = src.indexOf(start);
  const b = src.indexOf(end, a + start.length);
  assert(a >= 0 && b > a, 'shipped code contains ' + start);
  return src.slice(a, b);
}

// The real installed runtime wrapper is NaturalSurfacePostJigsaw -> TerrainRenderChunks
// -> OutlineRenderPerformance -> native render. Replays must skip all three.
const unwrap = new Function(block('  function unwrapRendererRender(', '  const originalRender = rendererProto.render;')
  + '\nreturn unwrapRendererRender;')();
const nativeRender = function nativeRender() {};
const outline = function outline() {};
outline.__hobunjiOutlineRenderPerfOriginal = nativeRender;
const terrain = function terrain() {};
terrain.__hobunjiTerrainSurfaceOriginal = outline;
const natural = function natural() {};
natural.__hobunjiNaturalSurfacePostJigsawOriginal = terrain;
natural.__hobunjiTerrainSurfaceOriginal = outline;
assert.equal(unwrap(natural), nativeRender, 'the natural/terrain chain is completely bypassed by replay');
assert.equal(unwrap(terrain), nativeRender, 'the terrain wrapper alone is also bypassed');
const legacy = function legacy() {};
legacy.__hobunjiTerrainChunkOriginal = outline;
assert.equal(unwrap(legacy), nativeRender, 'older terrain decorator metadata remains supported');
assert.equal(unwrap(nativeRender), nativeRender, 'an unwrapped renderer is unchanged');

// Exercise the actual shipped conservative offscreen filter.
const projection = { multiplyMatrices(a, b) { this.projection = a; this.view = b; return this; } };
const frustum = {
  setFromProjectionMatrix(matrix) { this.matrix = matrix; return this; },
  intersectsObject(mesh) { return mesh.inView; },
};
const filter = new Function('participantProjection', 'participantFrustum',
  block('  function hasAlternateReplayPose(', '  function collectReplayCulled(')
  + block('  function filterOffscreenReplayMeshes(', '  function applyElevationScissor(')
  + '\nreturn filterOffscreenReplayMeshes;')(projection, frustum); // Source-extracted predicate shares the shipped trusted-pose culling guard.
const camera = { projectionMatrix: {}, matrixWorldInverse: {} };
const rigid = (inView, extra = {}) => ({
  isMesh: true, geometry: {}, matrixWorld: {}, frustumCulled: true,
  children: [], userData: {}, inView, ...extra,
});
const near = rigid(true);
const far = rigid(false);
const childAssembly = rigid(false, { children: [{}] });
const skinned = rigid(false, { isSkinnedMesh: true });
const instanced = rigid(false, { isInstancedMesh: true });
const morph = rigid(false, { geometry: { morphAttributes: { position: [{}] } } });
const fire = rigid(false, { userData: { hobunjiDungeonFireVfxPadding: 2 } });
const aura = rigid(false, { userData: { hobunjiHeldOverlayVfxPadding: 1 } });
const optedOut = rigid(false, { userData: { hobunjiReplayNeverCull: true } });
assert.deepEqual(filter(camera, [near, far, childAssembly, skinned, instanced, morph, fire, aura, optedOut]),
  [near, childAssembly, skinned, instanced, morph, fire, aura, optedOut],
  'only reliably bounded rigid offscreen leaves can be omitted');
assert.equal(filter({}, [far])[0], far, 'unknown camera state fails safely open');

// Exercise the shipped per-group scissor helper and its union fallback.
const rect = { x: 0, y: 0, z: 400, w: 200 }; // Union bounds restored for final ground depth and water tint.
const scratch = {};
const rectCalls = [];
const gl = { scissor(r) { rectCalls.push({ ...r }); } };
const applyGroupScissor = new Function('replayScissorRect', 'elevationScissorRect', 'scissorRect',
  'let groupScissorCount = 0;\n'
  + block('  function applyElevationScissor(', '  function replayScissorRect(')
  + '\nreturn applyElevationScissor;')(
  (_, __, meshes, out) => {
    if (meshes[0].uncertain) return false;
    Object.assign(out, { x: 100, y: 20, z: 40, w: 60 });
    return true;
  }, scratch, rect);
applyGroupScissor({}, camera, [{ uncertain: false }], gl);
applyGroupScissor({}, camera, [{ uncertain: true }], gl);
assert.deepEqual(rectCalls, [{ x: 100, y: 20, z: 40, w: 60 }, rect],
  'each known group is tightly bounded, while uncertainty restores union bounds');

const held = block('  function replaySelectiveHeldOverlay(', '  function isShellOutlinePass(');
const hiddenAt = held.indexOf('suppressedOverlay = suppressDraws('); // Runtime must first hide hands/tools/feet before collecting the ordinary depth blockers.
const cutoutAt = held.indexOf('const cutoutDepthMeshes = groups.length && canLockColorMask ? collectVisible(pngDepthRegistry, scene');
const coverAt = held.indexOf('const protectedDepthMeshes = groups.length && canLockColorMask ? collectVisible(protectedCoverRegistry, scene');
const groupAt = held.indexOf('for (const group of groups)');
assert(hiddenAt >= 0 && hiddenAt < cutoutAt && cutoutAt < coverAt && coverAt < groupAt,
  'visible depth registries are resolved once, after hiding replay participants and before elevation-group iteration');
const depthIteration = held.slice(groupAt, held.indexOf('for (const mesh of group.meshes)', groupAt));
assert.match(depthIteration, /prepareCutoutDepthMaterials\(cutoutDepthMeshes, protectedDepthMeshes\)/,
  'all elevations share the stable per-replay depth candidates');
assert.doesNotMatch(depthIteration, /collectVisible\((pngDepthRegistry|protectedCoverRegistry)/,
  'no elevation group may re-walk the same expensive depth registries');

for (const [name, body, flag] of [['held', held, 'scissored']]) {
  const group = body.indexOf('for (const group of groups)');
  const bounded = body.indexOf('applyElevationScissor(renderer, camera, group.meshes, glState', group);
  const depth = body.indexOf('renderer.clearDepth();', group);
  const restore = body.lastIndexOf('glState.scissor(scissorRect)');
  assert(group >= 0 && bounded > group && bounded < depth, name + ': group scissor precedes depth clear');
  assert(restore > depth, name + ': union scissor is restored after grouped depth clear');
  assert.match(body, new RegExp('if \\(' + flag + '\\) \\{[\\s\\S]*?glState\\.scissor\\(scissorRect\\)'), name + ': restore is guarded by active scissor state');
}
// The previous implementation accidentally disabled scissoring for each held color
// pass while leaving only that actor's smaller depth rectangle reconstructed.
const heldGroup = held.slice(held.indexOf('for (const group of groups)'), held.indexOf('// The final ground and translucent-cover restores'));
const heldOverlayAt = heldGroup.indexOf("window.PerfProfiler?.begin('held-overlay: elevation overlay render')");
assert(heldOverlayAt >= 0, 'held group still draws its source color and stencil');
assert.equal(heldGroup.indexOf('glState.setScissorTest(false)'), -1,
  'held source colors and water stencil may not escape the depth-reconstructed group scissor');
const entry = src.slice(src.indexOf('  function wrappedRender('), src.indexOf('  function snapshot('));
const baseRefresh = entry.lastIndexOf('refreshHeldMatrices?.(held)');
const baseFilter = entry.indexOf('filterOffscreenReplayMeshes(camera, held)');
assert(entry.indexOf('const baseRenderEndedAt = performance.now()') < baseRefresh && baseRefresh < baseFilter,
  'active procedural hand matrices must refresh before camera rejection');
const shellRefresh = entry.indexOf('refreshHeldMatrices?.(shellCandidates)');
assert(shellRefresh >= 0, 'shell-source matrices still refresh before the ordinary shell pass draws');
assert(entry.indexOf('const baseRenderEndedAt = performance.now()') < entry.indexOf('filterOffscreenReplayMeshes(camera, held)'),
  'source meshes are frustum-checked only after the base render updates matrices');
assert(entry.indexOf('filterOffscreenReplayMeshes(camera, held)') < entry.indexOf('replaySelectiveHeldOverlay(this, scene, camera, visibleHeld'),
  'out-of-view equipment cannot create extra elevation groups');
// A frame with no visible replay participants must replace old debug values.
const diagnosticNames = ['lastBaseReplayCandidates', 'lastBaseOffscreenFiltered',
  'lastForcedGroundDepthMaterials', 'lastNearbyTintCovers',
  'lastDistantTintCovers', 'lastWaterClipScopes', 'lastWaterClipOverflow'];
const noReplay = new Function(block('  function resetBaseReplayDiagnostics(', '  wrappedRender.__hobunjiHeldRenderOrderWrapped')
  + `
    const internalReplay = false, enabled = true, hasDisabledActorXray = false, allActorXrayDisabled = false, opaqueWaterNoReplays = false;
    const retiredScenes = new WeakSet(), window = {}, maskedHands = new Set();
    const heldRegistry = {}, groundRegistry = {}, topFaceGroundRegistry = {}, tintCoverRegistry = {};
    const waterOccludedRegistry = {}, waterPortraitRegistry = {};
    const isBaseWorldPass = () => true, isShellOutlinePass = () => false, xrayRule = () => 'off';
    const currentFramebufferStencilBits = () => 8, collectVisible = () => [];
    const shoulderPetPresentation = null; // No attached pair in the ordinary replay-budget fixture.
    const syncShoulderPetLayering = () => {}, scanScene = () => {}, updateFrontPlaneHands = () => {};
    const nearbyPortraitOrder = () => null, withPortraitDrawOrder = (_r, _order, draw) => draw();
    const originalRender = () => 'base-world';
    let replayCameraPosition, lastBaseStencilBits, lastFrontPortraitMaskCount, lastFrontPortraitGearCandidates;
    let lastFrontPortraitMaskedGear, lastFrontPortraitMaskReason, lastRankedPortraitActors, lastWaterPortraits;
    let lastDryGearWaterSkips, lastHeldFullscreenReason = 'skinned-mesh';
    let ${diagnosticNames.map(name => name + ' = 4').join(', ')};
    return {
      draw: () => wrappedRender({isScene:true}, {isCamera:true, layers:{mask:1}}),
      read: () => [${diagnosticNames.join(', ')}, lastHeldFullscreenReason],
    };
  `)();
assert.equal(noReplay.draw(), 'base-world');
assert.deepEqual(noReplay.read(), [...diagnosticNames.map(() => 0), 'no-visible-participants'],
  'skipping the replay clears the last active replay counters and fallback reason');

assert.match(pixel, /Held replay budget: offscreen=/,
  'Pixel Probe exposes effective skips, group scissor count and fullscreen reasons without devtools');
console.log('outdoor x-ray pass-budget tests passed');


 // Real all-off world/shell entrypoints and scene registration, not a reimplementation.
 // No ground or actor-owner dependencies are supplied; an accidental replay scan fails immediately.
const disabled = new Function('assert', [
  block('  function scanScene(', '  // One upward walk'),
  block('  function restoreFrontPlaneHand(', '  const handToPlane'),
  block('  function updateFrontPlaneHands(', '  function portraitStencilOwner('),
  block('  function setActorXrayEnabled(', '  // Non-player weapon x-ray budget'),
  block('  function isWaterStampCandidate(', '  function selectWaterOnlyFeet('),
  block('  function resetBaseReplayDiagnostics(', '  wrappedRender.__hobunjiHeldRenderOrderWrapped'),
  `
    const counts = { renders:0, scans:0, flushes:0, water:0, sorted:0, shoulder:0, repaired:0 };
    const collections = []; // Only ordinary held/portrait/water registries may be read.
    const scene = {isScene:true}, camera = {isCamera:true,layers:{mask:1}};
    const held = {material:{transparent:true,depthTest:true}}, portrait = {material:{transparent:true,depthTest:true}}, cover = {userData:{mergedWaterStatKey:'water',hobunjiWaterTileFootprint:{}},material:{transparent:true,depthWrite:false,depthTest:true}};
    const heldRegistry = {}, waterPortraitRegistry = {all:new Set([portrait])};
    const waterOccludedRegistry = {}, groundRegistry = {}, topFaceGroundRegistry = {};
    const tintCoverRegistry = {all:new Set(),byScene:new Map(),pending:new Set(),has:o=>tintCoverRegistry.all.has(o)};
    let time=0, wet=false, wetParts=false, classificationScheduled=false;
    let lastSceneScan = new WeakMap();
    const scanJobs = new WeakMap(), advanceScanJob = () => { throw Error('the all-off entry point must not run a spread walk'); }, classifyObject = () => {};
    const FALLBACK_SCAN_INTERVAL_MS=750, CLASSIFICATION_PILOT_INTERVAL_MS=3000, retiredScenes=new WeakSet(), internalReplay=false;
    let slowClassificationFallbackEnabled=false, classificationFullScans=0, classificationForcedScans=0;
    const actorXrayEnabled={animals:false,enemies:false,player:false}, actorXrayRoots=new Map();
    let replayMode='full'; // Standalone fixture supplies the master mode state.
    let actorXrayScene=null, allActorXrayDisabled=true, hasDisabledActorXray=true;
    let actorXrayBypassFrames=0,actorXrayWaterOnlyFrames=0;
    let opaqueWaterNoReplays=false, opaqueNoReplayFrames=0;
    const applyOpaqueSurface=()=>{};
    const setOpaqueWaterNoReplays=value=>{opaqueWaterNoReplays=value===true;return opaqueWaterNoReplays;};
    const THREE={NormalBlending:1};
    const performance={now:()=>time}, maskedHands=new Set();
    const SHELL_LAYER=1, handShellSuppressed=new WeakSet(), handWingHidden=new WeakSet(), hiddenWingsByHand=new WeakMap();
    let lastHandsBehindFrontPlane=0;
    const hasLayer=(mesh,layer)=>!!(mesh.layers.mask & (1<<layer));
    const wing={isMesh:true,visible:true,userData:{hobunjiPortraitOccludedWingLayer:true}};
    const hand={isMesh:true,userData:{hobunjiProceduralHand:true},layers:{mask:3,enable(layer){this.mask|=1<<layer;},disable(layer){this.mask&=~(1<<layer);}}};
    hand.parent={children:[hand,wing]};
    const alreadyHiddenWing={isMesh:true,visible:false,userData:{hobunjiPortraitOccludedWingLayer:true}};
    hand.parent.children.push(alreadyHiddenWing);
    const smoothDraws=[]; // Observe the base draw's optional late-surface comparator predicate.
    const window={
      WetSurfaceFragmentTint:{prepare:()=>({surfaceFirst:item=>item.object===cover&&item.material?.transparent===true&&item.material.depthTest!==false,end(){counts.fragmentEnds=(counts.fragmentEnds||0)+1;}})},
      PlayerBodyTransformComposer:{getPlayerMesh:()=>({})},
    };
    const isBaseWorldPass=s=>!s.overrideMaterial;
    const classifyTree=()=>{counts.scans++;};
    const flushClassification=()=>{classificationScheduled=false;counts.flushes++;};
    let shoulderPetPresentation=null, previouslyPresentedPet=null, fault=null; // Activate a paired pet only during the cleanup fault tests.
    const cleanupEvents=[]; // Records nested cleanup ordering, independent of function layout.
    const releaseShoulderColorState=()=>cleanupEvents.push('shoulder');
    const syncShoulderPetLayering=()=>{counts.shoulder++;};
    const enforceHeldMesh=m=>{assert.equal(m,held);counts.repaired++;};
    const collectVisible=(registry,_scene,_others,_memo,filter)=>{
      collections.push(registry);
      if(registry===heldRegistry)return [held];
      if(registry===waterPortraitRegistry)return [portrait];
      if(registry===tintCoverRegistry)return [...registry.all].filter(m=>!filter||filter(m));
      if(registry===waterOccludedRegistry||registry===groundRegistry||registry===topFaceGroundRegistry)return [];
      throw Error('all-off mode touched an actor x-ray registry');
    };
    const currentFramebufferStencilBits=()=>8, xrayRule=()=> 'wet-tile';
    const nearbyPortraitOrder=(_s,_c,p)=>{assert.deepEqual(p,[portrait]);return {count:1};};
    const withPortraitDrawOrder=(_r,o,draw,protect,smooth)=>{assert.equal(o.count,1);assert.equal(protect,true);counts.sorted++;smoothDraws.push(smooth);return draw();};
    const originalRender=()=>{counts.renders++;if(fault==='base')throw Error('base fault');return 42;};
    const submergedPortraits=()=>({portraits:wet?[portrait]:[],scopes:[],touchingCovers:new Set([cover])});
    const selectWaterOnlyFeet=(_s,_covers,others,feet,gear,stamp)=>{if(wetParts)gear.push(others.shift()); if(stamp&&wetParts)stamp.touchingCovers.add(cover);};
    let baseWorldRenderCount=0, emptyHeldReplayTransactionsAvoided=0, replayCameraPosition;
    const beginGearParticles=()=>null,endGearParticles=()=>cleanupEvents.push('particles'),suppressDraws=()=>new Map(),restoreDraws=()=>cleanupEvents.push('layers');
    const filterOffscreenReplayMeshes=(_c,parts)=>parts,gearParticlesOf=()=>[],releaseUnreplayedGearParticles=()=>{};
    const enforceGroundMesh=()=>{};
    const replaySelectiveHeldOverlay=(_r,_s,_c,gear,feet,ground,top,covers,mask,body)=>{
      assert.deepEqual([gear,feet,ground,top],[replayMode==='water'?[]:wetParts?[held]:[],[],[],[]]);
      assert.deepEqual(covers,[cover]);assert.equal(mask,1);
      assert.deepEqual(body.portraits,[...(wet?[portrait]:[]),...(replayMode==='water'&&wetParts?[held]:[])]);counts.water++;
      if(fault==='replay')throw Error('replay fault');
    };
    let lastBaseStencilBits;
    let lastReplayCulledCount,lastReplayKeptCount,lastReplayInstancedCulled,lastReplayInstancedKept,lastReplayInertCount,lastReplayScissorCoverage;
    let lastOtherWeaponXrayActors,lastWaterPortraits,lastDryGearWaterSkips,lastFrontPortraitMaskCount,lastFrontPortraitGearCandidates;
    let lastFrontPortraitMaskedGear,lastFrontPortraitMaskReason,lastRankedPortraitActors,lastHeldFullscreenReason;
    let ${diagnosticNames.map(name=>name+'=4').join(',')};
    return {counts,collections,scene,camera,heldRegistry,waterPortraitRegistry,tintCoverRegistry,waterOccludedRegistry,
      draw:()=>wrappedRender.call({setTransparentSort(){}},scene,camera), shell:()=>wrappedRender({isScene:true,overrideMaterial:{}},camera),
      advance:()=>{time+=1000;}, added:()=>{classificationScheduled=true;},
      water:(submerged,parts=false)=>{tintCoverRegistry.all.add(cover);tintCoverRegistry.byScene.set(scene,tintCoverRegistry.all);wet=submerged;wetParts=parts;},
      cover,smoothDraws,
      scan:(s=scene,force=false)=>scanScene(s,force), setActorXrayEnabled, setReplayMode,
      preferences:()=>({...actorXrayEnabled}),
      opaque: value=>{opaqueWaterNoReplays=value;}, opaqueFrames:()=>opaqueNoReplayFrames,
      maskHand:()=>updateFrontPlaneHands([hand],scene,camera,'always'), hand, wing, alreadyHiddenWing,
      startSpread:()=>scanJobs.set(scene,{nodes:[],index:0}), hasSpread:()=>scanJobs.has(scene),
      fail:(stage)=>{fault=stage;shoulderPetPresentation={pairedDepth:true};previouslyPresentedPet={avatarRef:{}};cleanupEvents.length=0;},
      cleanupEvents,
      read:()=>({actorXrayBypassFrames,actorXrayWaterOnlyFrames,lastHeldFullscreenReason})};
  `
].join('\n'))(assert);
assert.equal(disabled.draw(),42);
assert.equal(disabled.counts.scans,1,'disabled scene still receives one initial registration');
assert.equal(disabled.counts.repaired,1,'ordinary held material invariant remains enforced');
assert.deepEqual(disabled.collections,[disabled.heldRegistry,disabled.waterPortraitRegistry],'dry path collects no ground, foot, actor or occlusion registry');
assert.equal(disabled.counts.sorted,1,'ordinary portrait layering still executes');
disabled.advance();disabled.draw();
assert.equal(disabled.counts.scans,1,'disabled mode has no periodic whole-scene scan');
disabled.added();disabled.draw();
assert.equal(disabled.counts.flushes,1,'newly added objects still receive registration');
assert.equal(disabled.counts.scans,1,'new objects do not restart a scene-wide scan');
const beforeShell=disabled.collections.length;
assert.equal(disabled.shell(),42);
assert.equal(disabled.collections.length,beforeShell,'disabled shell uses the normal renderer directly');
disabled.water(false);disabled.draw();
assert.equal(disabled.counts.water,0,'distant water cannot create a replay in disabled mode');
disabled.water(true);disabled.draw();
assert.equal(disabled.counts.water,1,'wet portraits retain independent water tint, without actor geometry');
assert.equal(disabled.read().actorXrayWaterOnlyFrames,1);
assert.equal(disabled.read().actorXrayBypassFrames,5);
assert.equal(disabled.read().lastHeldFullscreenReason,'all-actor-xray-disabled');
disabled.water(false,true);assert.equal(disabled.draw(),42);
assert.equal(disabled.counts.water,2,'wet gear is composited even without wet portraits or actor X-ray');
assert.equal(disabled.read().actorXrayWaterOnlyFrames,2);
for (const stage of ['base','replay']) {
  disabled.fail(stage);
  assert.throws(()=>disabled.draw(),new RegExp(stage+' fault'));
  assert.deepEqual(disabled.cleanupEvents.slice(-2),['particles','shoulder'],
    stage+' failure must restore particle state before the outer shoulder color transaction');
  assert.ok(disabled.cleanupEvents.includes('layers'),stage+' failure restores draw masks');
}
disabled.fail(null);
disabled.scan({isScene:true});assert.equal(disabled.counts.scans,2,'a newly entered scene still registers once');
disabled.scan(disabled.scene,true);assert.equal(disabled.counts.scans,3,'explicit forced registration remains supported');
disabled.setActorXrayEnabled('player',true);disabled.scan();
assert.equal(disabled.counts.scans,4,'re-enabling a category invalidates the disabled-mode discovery cache');
disabled.advance();disabled.scan();
assert.equal(disabled.counts.scans,5,'enabled fallback discovery remains intact');
disabled.setActorXrayEnabled('player',false);disabled.advance();disabled.scan();
assert.equal(disabled.counts.scans,5,'disabling again stops periodic discovery');
assert.equal(disabled.setReplayMode('opaque'),'opaque');
const wetBefore=disabled.counts.water, rendersBefore=disabled.counts.renders;
assert.equal(disabled.draw(),42);
assert.equal(disabled.counts.water,wetBefore,'opaque mode bypasses wet gear and portrait replays');
assert.equal(disabled.counts.renders,rendersBefore+1,'one ordinary draw');
assert.equal(disabled.opaqueFrames(),1);
assert.equal(disabled.read().lastHeldFullscreenReason,'opaque-water-no-replays');
assert.equal(disabled.setReplayMode('full'),'full');
assert.equal(disabled.setActorXrayEnabled('player',true),true);
const prefs=disabled.preferences();
disabled.maskHand();
assert.equal(disabled.hand.layers.mask,1);
assert.equal(disabled.wing.visible,false);
// Simulate a rig rebuild and a changed hand tag before switching modes.
disabled.hand.parent=null;
disabled.hand.userData={};
assert.equal(disabled.setReplayMode('water'),'water');
assert.equal(disabled.hand.layers.mask,3,'mode transition restores a detached hand shell');
assert.equal(disabled.wing.visible,true,'mode transition restores a wing no longer reachable from its hand');
assert.equal(disabled.alreadyHiddenWing.visible,false,'does not reveal a wing hidden by another owner');
disabled.startSpread(); disabled.scan();
assert.equal(disabled.hasSpread(),false,'reduced mode drops an obsolete spread job');
const beforeWater=disabled.counts.water;
const beforeStampCollections=disabled.collections.length, beforeStampDraws=disabled.counts.renders;
disabled.water(true,true); disabled.draw();
assert.equal(disabled.counts.water,beforeWater+1,'water-only mode stamps gear and portraits together');
assert.equal(disabled.counts.renders,beforeStampDraws+1,'only one base color draw');
assert.deepEqual(disabled.collections.slice(beforeStampCollections),[disabled.heldRegistry,disabled.tintCoverRegistry,disabled.waterPortraitRegistry,disabled.waterOccludedRegistry],'water-only never collects ground or extra depth registries');
assert.equal(disabled.smoothDraws.at(-1)({object:disabled.cover,material:disabled.cover.material}),true,'horizontal wet surfaces draw before actor color');
assert.equal(disabled.smoothDraws.at(-1)({object:{},material:disabled.cover.material}),false,'unrelated art stays in normal sort');
assert.equal(disabled.setReplayMode('none'),'none');
const beforeNone=disabled.collections.length;
const beforeNoneDraws=disabled.counts.renders;
disabled.draw();
assert.equal(disabled.counts.water,beforeWater+1,'no replay submits no wet corrective draws');
assert.equal(disabled.counts.renders,beforeNoneDraws+1,'no replay still draws the base world');
assert.deepEqual(disabled.collections.slice(beforeNone),[disabled.heldRegistry,disabled.waterPortraitRegistry],'no replay does not read the water or ground registry');
assert.equal(disabled.read().lastHeldFullscreenReason,'held-replay-none');
assert.equal(disabled.setReplayMode('material'),'material');

const beforeMaterial=disabled.collections.length, materialDraws=disabled.counts.renders;
disabled.draw(); disabled.draw();
assert.equal(disabled.counts.water,beforeWater+1,'material-only mode never enters wet replay');
assert.equal(disabled.counts.renders,materialDraws+2);
assert.equal(disabled.counts.fragmentEnds,2,'fragment shader scope released after each world draw');
assert.deepEqual(disabled.collections.slice(beforeMaterial),[disabled.heldRegistry,disabled.waterPortraitRegistry,disabled.heldRegistry,disabled.waterPortraitRegistry]);
assert.equal(disabled.read().lastHeldFullscreenReason,'held-replay-wet-surface-fragments');
const smoothPredicate=disabled.smoothDraws.at(-1);
assert.equal(typeof smoothPredicate,'function');
assert.equal(smoothPredicate({object:disabled.cover,material:{transparent:true,depthTest:true,depthWrite:false}}),true);
assert.equal(smoothPredicate({object:disabled.cover,material:{transparent:true,depthTest:false,depthWrite:false}}),false);
assert.equal(smoothPredicate({object:{},material:{transparent:true,depthTest:true,depthWrite:false}}),false);
assert.equal(disabled.setReplayMode('depth'),'depth');
const beforeDepth=disabled.counts.renders;
const beforeDepthCollections=disabled.collections.length;
disabled.draw();
assert.deepEqual(disabled.collections.slice(beforeDepthCollections),
  [disabled.heldRegistry,disabled.waterPortraitRegistry,disabled.tintCoverRegistry],
  'late depth reads no lower-body, ground or replay registry');
assert.equal(disabled.counts.renders,beforeDepth+1,'late depth uses a single base draw');
assert.equal(disabled.counts.water,beforeWater+1,'late depth does not run corrective replay');
assert.equal(disabled.read().lastHeldFullscreenReason,'held-replay-late-wet-depth');
const latePredicate=disabled.smoothDraws.at(-1);
assert.equal(latePredicate({object:disabled.cover,material:disabled.cover.material}),'late');
assert.equal(latePredicate({object:{},material:disabled.cover.material}),false);
assert.equal(latePredicate({object:{userData:{environmentGroundProjection:true}},material:{depthTest:true}}),'overlay');
assert.equal(latePredicate({object:{},material:{depthTest:false}}),'overlay');
assert.equal(latePredicate({object:disabled.cover,material:{...disabled.cover.material,depthWrite:true}}),false);
assert.equal(latePredicate({object:disabled.cover,material:{...disabled.cover.material,transparent:false}}),false);
assert.equal(disabled.setReplayMode('opaque'),'opaque');
const opaqueBefore=disabled.opaqueFrames();
disabled.draw();assert.equal(disabled.opaqueFrames(),opaqueBefore+1,'opaque selection overrides the previous late-depth mode');
assert.equal(disabled.setReplayMode('none'),'none');
disabled.draw(); assert.equal(disabled.smoothDraws.at(-1),null,'ordinary mode restores original sort and disables opaque mode');
assert.equal(disabled.setReplayMode('invalid'),null);
assert.deepEqual(disabled.preferences(),prefs,'master mode does not change actor preferences');
assert.equal(disabled.setReplayMode('full'),'full');
const beforeFullScan=disabled.counts.scans;
disabled.scan();assert.equal(disabled.counts.scans,beforeFullScan+1,'full replay restores discovery');
assert.deepEqual(disabled.preferences(),prefs);
console.log('all actor x-ray disabled and live replay modes: dry, wet, shell, registration and re-enable paths passed');


 // The actual ordinary supplement helper may reuse the union's survivor list,
 // but must retain required cutouts, missing ground, live descendants and hooks.
const sharing = new Function(block('  function hideOrdinaryDepthRedraws(', '  function replaySelectiveHeldOverlay(')
  + block('  function isStillVisibleInScene(', '  function wrappedRender(')
  + `
    const MASK_ALL=0xffffffff,objectProto={}, scene={isScene:true,visible:true};
    const leaf=(parent=scene)=>({isMesh:true,isObject3D:true,visible:true,parent,children:[],layers:{mask:1}});
    const cutout=leaf(), ground=leaf(), normal=leaf(), hiddenParent={isGroup:true,visible:false,parent:scene};
    const hiddenChild=leaf(hiddenParent), hooked=leaf();hooked.onBeforeRender=()=>{};
    let walks=0;scene.traverseVisible=fn=>{walks++;[scene,cutout,ground,normal,hooked].forEach(fn);};
    const hideObjects=objects=>new Map(objects.map(o=>[o,o.visible]));
    let ordinaryDepthLeavesSkipped=0,ordinaryDepthSceneWalksAvoided=0;
    const first=hideOrdinaryDepthRedraws(scene,[cutout],[],[ground],[scene,cutout,ground,normal,hiddenChild,hooked],1);
    const second=hideOrdinaryDepthRedraws(scene,[cutout],[],[ground],null,1);
    const empty=hideOrdinaryDepthRedraws(scene,[],[],[],[scene,normal,hiddenChild],1);
    return {first,second,empty,normal,walks,shared:ordinaryDepthSceneWalksAvoided};
  `)();
assert.deepEqual([...sharing.first.hidden.keys()],[sharing.normal],'same-frame snapshot preserves missing ground and cutouts');
assert.deepEqual([...sharing.second.hidden.keys()],[sharing.normal],'ordinary full walk is equivalent');
assert.equal(sharing.first.hasDrawables,true,'unknown custom draw hook retains the depth draw');
assert.equal(sharing.empty.hasDrawables,false,'fully redundant visible leaves need no depth submission');
assert.equal(sharing.walks,1);
assert.equal(sharing.shared,2);
console.log('conditional ordinary-depth visibility sharing passed');

// Exercise the real no-portrait smooth sort path with mismatched group orders.
const smoothSort = new Function(block('  function withVisualSort(', '  function nearbyPortraitOrder(')+`
  const window={}, xrayRule=()=> 'off', previouslyPresentedPet=null;
  return withVisualSort;
`)();
const item=(id,groupOrder,renderOrder,z,userData={},parent=null)=>({id,groupOrder,renderOrder,z,object:{userData,parent}});
const foot=item(1,10,28,3),body=item(2,0,2,4),slush=item(3,-10,0,5),water=item(4,0,0,6);
const mistDepth=item(5,-20,0,0,{cloudForestAvatarDepthOccluder:true});
const mist=item(6,-30,895,0,{}, {name:'cloud_forest_mist_cylinders'});
const overlay=item(7,-40,1000,0),sentinel=item(8,99,-100000,0);
let installed=null;
const renderer={setTransparentSort(fn){installed=fn;}};
const isCover=i=>i===slush||i===water;
const mixed=[water,mist,overlay,foot,sentinel,slush,mistDepth,body];
smoothSort(renderer,null,()=>{
  assert.deepEqual(mixed.slice().sort(installed).map(i=>i.id),[8,3,4,2,1,5,6,7]);
  for(const a of mixed)for(const b of mixed)for(const c of mixed)
    if(installed(a,b)<=0&&installed(b,c)<=0)assert(installed(a,c)<=0,'smooth sort is transitive');
},isCover);
assert.equal(installed,null);
assert.throws(()=>smoothSort(renderer,null,()=>{throw Error('draw error');},isCover),/draw error/);
assert.equal(installed,null,'native sort restored after render error');
smoothSort(renderer,null,()=>assert.equal(installed,null),'');
console.log('early slush ordering, transitivity and cleanup passed');

// Native late surface order still protects pose sentinels, mist and late overlays.
smoothSort(renderer,null,()=>{
  assert.deepEqual(mixed.slice().sort(installed).map(i=>i.id),[8,2,1,3,4,5,6,7]);
  for(const a of mixed)for(const b of mixed)for(const c of mixed)
    if(installed(a,b)<=0&&installed(b,c)<=0)assert(installed(a,c)<=0,'late wet sort is transitive');
},i=>isCover(i)?'late':false);
assert.equal(installed,null);
const phase = new Function(block('  function lateWetSortPhase(', '  // Ordinary presentation is independent')+'\nreturn lateWetSortPhase;')();
const indicator=item(9,-50,23,10,{environmentGroundProjection:true});
const label=item(10,-60,0,9);label.material={depthTest:false};
for (const i of [water,slush]) i.material={transparent:true,depthWrite:false,depthTest:true};
const covers=new Set([water.object,slush.object]);
const all=[...mixed,indicator,label];
// Actual depth helper order in game is 889; advance only a real depth stamp.
mistDepth.renderOrder=889;
mistDepth.material={colorWrite:false,depthWrite:true,depthTest:true,transparent:true};
assert.equal(phase(mistDepth,covers),'depth-seal');
assert.equal(phase({...mistDepth,material:{...mistDepth.material,colorWrite:true}},covers),false);
assert.equal(phase({...mistDepth,material:{...mistDepth.material,depthWrite:false}},covers),false);
assert.equal(phase({...mistDepth,material:{...mistDepth.material,depthTest:false}},covers),false);
smoothSort(renderer,null,()=>{
  const order=all.slice().sort(installed).map(i=>i.id);
  assert.deepEqual(order,[8,2,1,5,3,4,10,9,6,7]);
  for(const a of all)for(const b of all)for(const c of all)
    if(installed(a,b)<=0&&installed(b,c)<=0)assert(installed(a,c)<=0,'overlay-aware sort is transitive');
},i=>phase(i,covers));
assert.equal(installed,null);
assert.throws(()=>smoothSort(renderer,null,()=>{throw Error('late wet draw error');},i=>phase(i,covers)),/late wet draw error/);
assert.equal(installed,null,'native sort restored after late wet error');
// Material mode retains the previous mist depth phase.
smoothSort(renderer,null,()=>{
  assert.deepEqual(all.slice().sort(installed).map(i=>i.id),[8,3,4,10,9,2,1,5,6,7]);
},isCover);
assert.equal(installed,null);
console.log('late wet depth ordering, existing silhouette reuse, indicator protection and exception restoration passed');
