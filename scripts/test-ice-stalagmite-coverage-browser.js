'use strict';
// Browser regression for the shared ice layer, actual Three r128 geometry,
// and the dedicated Furniture Editor tab. CI installs Playwright and Three.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
let chromium; // Actual browser catches Three and DOM failures missed by syntax checks.
try { ({ chromium } = require('playwright')); }
catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  console.log('skip: playwright not installed (browser-only ice smoke test)');
  process.exit(0);
}
const root = path.resolve(__dirname, '..'); // Local source tree, not a deployed or stale branch.
const localThree = path.join(root, 'node_modules/three/build/three.min.js'); // The pinned production-compatible library.
const server = http.createServer((request, response) => {
  const route = decodeURIComponent((request.url || '/').split('?')[0]); // Query strings never become filesystem paths.
  if (route === '/ice-test') {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<!doctype html><html><head><script src="/vendor-three.js"></script>' +
      '<script src="/docs/js/ice-stalagmite-coverage.js"></script><script src="/docs/js/foliage-generator.js"></script><script src="/docs/js/dungeon-door-ice-coverage.js"></script><script src="/docs/js/authored-furniture-runtime.js"></script>' +
      '</head><body><div id="tab-ice"></div><pre id="debugLog"></pre></body></html>');
    return;
  }
  if (route === '/vendor-three.js') {
    fs.readFile(localThree, (error, bytes) => {
      if (error) { response.writeHead(404); response.end(error.message); return; }
      response.setHeader('Content-Type', 'application/javascript'); response.end(bytes);
    });
    return;
  }
  const file = path.resolve(root, route.replace(/^\/+/, '')); // Explicit root confinement protects the local HTTP smoke server.
  if (!file.startsWith(root + path.sep)) { response.writeHead(403); response.end(); return; }
  fs.readFile(file, (error, bytes) => {
    if (error) { response.writeHead(404); response.end(error.message); return; }
    response.setHeader('Content-Type', 'application/javascript'); response.end(bytes);
  });
});

(async () => {
  assert(fs.existsSync(localThree), 'Install three@0.128.0 alongside Playwright before the ice browser smoke.');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser; // Release Chromium even when a regression fails an assertion.
  try {
    browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader'] });
    const page = await browser.newPage();
    const errors = []; // Captures UI and procedural geometry exceptions, including those not displayed in the document.
    page.on('pageerror', error => errors.push(error.stack || error.message));
    await page.goto('http://127.0.0.1:' + server.address().port + '/ice-test', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForFunction(() => !!(window.THREE && window.FoliageGenerator?.applySurfaceGrowth && window.IceStalagmiteCoverage?.build));
    const geometryResult = await page.evaluate(() => {
      const T = THREE, foliage = window.FoliageGenerator; // Test browser-local Three and real shipped geometry.
      const furniture = new T.Group(); // Independent sample furniture with an explicit floor at local Y=0.
      const left = new T.Mesh(new T.BoxGeometry(1, 1.6, 1), new T.MeshBasicMaterial());
      left.name = 'Left lower pillar'; left.position.set(-2, .8, 0); left.userData.authoredPartId = 'left'; furniture.add(left);
      const right = new T.Mesh(new T.BoxGeometry(1, 1.6, 1), new T.MeshBasicMaterial());
      right.name = 'Right lower pillar'; right.position.set(2, .8, 0); right.userData.authoredPartId = 'right'; furniture.add(right);
      const high = new T.Mesh(new T.BoxGeometry(1, .4, 1), new T.MeshBasicMaterial());
      high.name = 'Elevated roof'; high.position.set(0, 4, 0); high.userData.authoredPartId = 'high'; furniture.add(high);
      const recipe = foliage.normalizeSurfaceGrowth({ // Saved shape travels through the real normalizer.
        kind: 'iceStalagmites', seed: 'browser-ice', target: 'selected', targetIds: ['left'],
        count: 26, density: 1, radius: .11, iceHeightMin: .2, iceHeightMax: 1.3,
        iceCluster: 5, iceEngulf: .7, iceFootprintPadding: .04,
        iceFacets: 6, iceLean: .13, iceTipSharpness: .9,
        iceRoughness: .18, iceOpacity: .91, color: '#a9deff'
      });
      const getLayer = () => furniture.children.find(child => child.userData.iceStalagmites);
      const signature = layer => Array.from(layer.children[0]?.geometry.attributes.position.array || []).join(',');
      foliage.applySurfaceGrowth(furniture, [recipe]); // Existing editor/game runtime lifecycle owns this layer.
      const first = getLayer();
      const initialStats = { ...first.userData.surfaceGrowthStats };
      const iceMesh=first.children[0],iceOutlined=iceMesh.layers.mask===3&&iceMesh.userData.shellOutline===true&&iceMesh.material.depthWrite&&!iceMesh.userData.bladedHazard; // Real geometry must remain visible and outline-eligible.
      const iceUsesBakedColor = first.children[0].material.isMeshBasicMaterial && first.children[0].material.vertexColors && first.children[0].material.opacity === recipe.iceOpacity; // Must render without Three scene lights.
      const stoneLayer = window.IceStalagmiteCoverage.build(T, furniture, {...recipe, kind:'stoneStalagmites'}); // Independent opaque stone path, using the same baked facet colors.
      const stoneMesh = stoneLayer.children[0];
      const stoneUsesBakedColor = !!stoneMesh?.material.isMeshBasicMaterial && stoneMesh.material.vertexColors && !stoneMesh.material.transparent && stoneMesh.material.opacity === 1 && stoneMesh.material.depthWrite;
      stoneMesh?.geometry.dispose(); stoneMesh?.material.dispose();
      const firstPositions = first.children[0].geometry.attributes.position;
      const anchorsForWinding=iceMesh.geometry.userData.iceGrowthAnchors; // Signed tetrahedral volumes about each root detect reversed winding, even on uncapped bases.
      let signedVolume=0;
      for(let i=0;i<firstPositions.array.length;i+=9){
        const a=new T.Vector3().fromArray(firstPositions.array,i),b=new T.Vector3().fromArray(firstPositions.array,i+3),d=new T.Vector3().fromArray(firstPositions.array,i+6),root=new T.Vector3().fromArray(anchorsForWinding,i);
        signedVolume+=a.sub(root).dot(b.sub(root).cross(d.sub(root)));
      }
      let minY = Infinity, maxY = -Infinity, minX = Infinity, maxX = -Infinity;
      for (let i = 0; i < firstPositions.count; i++) {
        minY = Math.min(minY, firstPositions.getY(i));
        maxY = Math.max(maxY, firstPositions.getY(i));
        minX = Math.min(minX, firstPositions.getX(i));
        maxX = Math.max(maxX, firstPositions.getX(i));
      }
      const initialSignature = signature(first);
      foliage.applySurfaceGrowth(furniture, [recipe]); // Rebuild must dispose only its generated geometry, not source furniture.
      const stable = signature(getLayer()) === initialSignature;
      const saved = JSON.parse(JSON.stringify(recipe)); // Simulates export/import without adding editor-only keys.
      foliage.applySurfaceGrowth(furniture, [foliage.normalizeSurfaceGrowth(saved)]);
      const persisted = signature(getLayer()) === initialSignature;
      foliage.applySurfaceGrowth(furniture, [{ ...recipe, targetIds: ['missing'] }]);
      const missingTargetEmpty = getLayer().children.length === 0;
      foliage.applySurfaceGrowth(furniture, [{ ...recipe, count: 80, iceCluster: 8, target: 'all' }]);
      const capped = getLayer().userData.surfaceGrowthStats.spikes <= window.IceStalagmiteCoverage.MAX_SPIKES;
      foliage.applySurfaceGrowth(furniture, []);
      const cleaned = !getLayer() && furniture.children.length === 3 && furniture.children.every(child => child.isMesh);
      const selfTest = window.IceStalagmiteCoverage.selfTest(T); // Public mobile self-check uses the same implementation.
      const door = new T.Group(); // Arbitrary authored stone door; the coverage builder must not require a particular furniture ID.
      const leaf = new T.Mesh(new T.BoxGeometry(3.16, 3.1, .26), new T.MeshStandardMaterial()); // Same leaf size as the uploaded boss-door scale reference.
      leaf.name = 'Door Leaf'; leaf.position.set(4, 1.55, 1); leaf.userData.authoredPartId = 'leaf'; door.add(leaf);
      const iceParent = new T.Group(); // Door ice stays in world space while the original door can animate independently.
      const placement = window.DungeonDoorIceCoverage.create({ door, parent: iceParent, groundY: 0, seed: 'tothal-door:test' });
      const sourceDimensions = placement && placement.recipe; // Author-derived scaled recipe is saved through the shared normalizer.
      const iceGeometry = placement?.iceLayer?.children?.[0]?.geometry; // Checks actual mesh vertices, not shader/material opacity.
      const full = new Float32Array(iceGeometry?.getAttribute('position').array || []);
      const anchors = iceGeometry?.userData?.iceGrowthAnchors;
      const generatedDoorIce = full.length > 0 && iceParent.children.length === 1; // Old transparent door sheet must not be present.
      window.DungeonDoorIceCoverage.setGrowth(placement, .5); // Midpoint should be a geometric lerp to individual ground origins.
      const midpoint = iceGeometry.getAttribute('position').array;
      const midpointCorrect = midpoint.every((value, i) => Math.abs(value - .5 * (full[i] + anchors[i])) < .000002);
      window.DungeonDoorIceCoverage.setGrowth(placement, 0); // At zero the ice must be invisible and non-raycastable.
      const fullyMelted = iceGeometry.getAttribute('position').array.every((value, i) => Math.abs(value - anchors[i]) < .000002) &&
        placement.iceLayer.children[0].visible === false;
      window.DungeonDoorIceCoverage.setGrowth(placement, 1); // Reverse lerp must restore the exact authored facets.
      const restoredDoorIce = iceGeometry.getAttribute('position').array.every((value, i) => value === full[i]);
      const shorterDoor = new T.Group(); // A different door size gets appropriately scaled ice, not a boss-only recipe.
      const smallerLeaf = new T.Mesh(new T.BoxGeometry(1.8, 1.9, .2), new T.MeshStandardMaterial());
      smallerLeaf.userData.authoredPartId = 'leaf'; smallerLeaf.position.y = .95; shorterDoor.add(smallerLeaf);
      const smallIce = window.DungeonDoorIceCoverage.create({ door: shorterDoor, parent: new T.Group(), groundY: 0, seed: 'short-door' });
      const scaledSmallDoor = smallIce?.recipe?.iceHeightMax < placement?.recipe?.iceHeightMax &&
        smallIce?.recipe?.radius < placement?.recipe?.radius; // The same builder supports full and ordinary-sized door leaves.
      const coveringDoorFace = anchors && anchors.some((value, i) => i % 3 === 0 && Math.abs(value) < 1); // Geometry anchors are door-local; engulf must cover the leaf face, not only its outer corners.

      const ceilingParent=new T.Group(); // Same standalone fixture shape as icicles trapping a dungeon burden.
      const hanging=window.IceStalagmiteCoverage.buildCeiling(T,ceilingParent,{
        width:.92,depth:.92,height:1.7,recipe:window.DungeonDoorIceCoverage.scaledRecipe(1.7,'ceiling-browser',{
          count:20,density:1,iceHeightMin:1.2,iceHeightMax:1.7,radius:.25,
        })
      }); // Tests the real Furniture Editor growth builder, rotated upside down for ceiling use.
      const ceilingBounds=hanging&&new T.Box3().setFromObject(hanging.root);
      const ceilingDown=!!hanging&&hanging.root.rotation.x===Math.PI &&
        hanging.layer.userData.surfaceGrowthStats.spikes>0 &&
        ceilingBounds.max.y<=.04&&ceilingBounds.min.y<-.9&&ceilingParent.children.length===1;
      const ceilingRetract=!!hanging&&window.IceStalagmiteCoverage.setGrowth(hanging.layer,0) &&
        hanging.layer.children.every(child=>child.visible===false);
      const ceilingRestore=!!hanging&&window.IceStalagmiteCoverage.setGrowth(hanging.layer,1) &&
        hanging.layer.children.some(child=>child.visible!==false); // Reversible growth persists even when the layer is inverted.
      let readyCallbacks = 0; // Ensures a preexisting source-ready handler isn't lost to the ice lifecycle.
      window.ProceduralFurniture = { buildPartMesh() {
        const driver = new T.Mesh(new T.BoxGeometry(.001, .001, .001), new T.MeshBasicMaterial());
        driver.userData.furnitureGlbPart = true;
        driver.userData.onRockSourceReady = () => { readyCallbacks++; };
        return driver;
      } };
      const glbData = { key: 'ice_glb_test', parts: [{kind: 'glb', id: 'loaded_fixture'}],
        recognizedSurfaces: [], itemPlacements: [],
        surfaceGrowth: [{...recipe, targetIds: ['loaded_fixture']}] };
      const glbGroup = window.AuthoredFurniture.buildGroup(glbData, 0xffffff);
      const glbDriver = glbGroup.userData.meshById.get('loaded_fixture');
      const initialGlbEmpty = !glbGroup.children.some(child => child.userData.iceStalagmites && child.children.length);
      const realChild = new T.Mesh(new T.BoxGeometry(1.5, 1, 1.5), new T.MeshBasicMaterial());
      realChild.position.y = .5; glbDriver.add(realChild); // Mimics the real asynchronous GLTFLoader child insertion.
      glbDriver.userData.onRockSourceReady(); // Runtime must rerun ice after GLB has real render geometry.
      const glbAfterReady = glbGroup.children.some(child => child.userData.iceStalagmites &&
        child.userData.surfaceGrowthStats?.spikes > 0);
      const glbReadyPreservesCallback = readyCallbacks === 1;
      window.state = { surfaceGrowth: [foliage.normalizeSurfaceGrowth({ kind: 'roots', count: 1, length: .4, texture: '' })], parts: [{ id: 'left' }, { id: 'right' }], selectedType: 'part', selectedId: 'left' };
      window.root = furniture; // Simulates the canonical Furniture V58 state/root globals used by the sidecar.
      left.userData.surfaceFoliageId = 'left'; right.userData.surfaceFoliageId = 'right';
      window.activePartIds = () => [window.state.selectedId];
      window.rebuildSurfaceFoliage = () => foliage.applySurfaceGrowth(window.root, window.state.surfaceGrowth);
      window.queueUndoHistory = () => { window.undoCalls = (window.undoCalls || 0) + 1; };
      window.log = () => {};
      return {normalized: recipe, signedVolume, iceOutlined, iceUsesBakedColor, stoneUsesBakedColor, initialStats, minY, maxY, minX, maxX, stable, persisted, missingTargetEmpty, capped, cleaned, selfTest, initialGlbEmpty, glbAfterReady, glbReadyPreservesCallback, sourceDimensions, generatedDoorIce, midpointCorrect, fullyMelted, restoredDoorIce, scaledSmallDoor, coveringDoorFace,ceilingDown,ceilingRetract,ceilingRestore};
    });
    assert.equal(geometryResult.normalized.kind, 'iceStalagmites', 'Normalization must retain the ice kind');
    assert.equal(geometryResult.normalized.iceFacets, 6, 'Ice-only settings must survive the common JSON schema');
    assert(geometryResult.signedVolume>0,'Shared crystal triangles must have outward winding');
    assert(geometryResult.iceOutlined, 'Ice must be enrolled in the existing depth mask without becoming a stone hazard');
    assert(geometryResult.iceUsesBakedColor, 'Ice must retain baked facet colors without depending on scene lights');
    assert(geometryResult.stoneUsesBakedColor, 'Stone spikes must retain opaque baked colors without depending on scene lights');
    assert(geometryResult.initialStats.spikes > 0 && geometryResult.initialStats.triangles > 0, 'Expected real faceted Three geometry');
    assert(geometryResult.minY >= -.016 && geometryResult.maxY <= 1.301, 'Spikes should start at floor level and point upward');
    assert(geometryResult.minX > -3 && geometryResult.maxX < -1, 'Selected furniture target must exclude distant pieces');
    assert(geometryResult.stable && geometryResult.persisted, 'Saved seed must regenerate identical geometry across JSON round-trip');
    assert(geometryResult.missingTargetEmpty && geometryResult.capped && geometryResult.cleaned, 'Empty targets, safety limits, and cleanup must work');
    assert.equal(geometryResult.selfTest.ok, true, 'In-editor mobile geometry self-check must succeed');
    assert(geometryResult.generatedDoorIce && geometryResult.midpointCorrect && geometryResult.fullyMelted && geometryResult.restoredDoorIce,
      'Visible door ice must grow and melt by reversing original crystal geometry, not by fading a sheet');
    assert(Math.abs(geometryResult.sourceDimensions.iceHeightMin - 2) < .0001, 'Boss-door reference must retain its 2-unit minimum spike height');
    assert(Math.abs(geometryResult.sourceDimensions.iceHeightMax - 3) < .0001, 'Boss-door reference must retain its 3-unit maximum spike height');
    assert(Math.abs(geometryResult.sourceDimensions.radius - .5) < .0001, 'Boss-door reference must retain its .5-unit base radius');
    assert(geometryResult.scaledSmallDoor && geometryResult.coveringDoorFace,
      'Any eligible door size must inherit scaled ice and engulf its actual leaf surface');
    assert(geometryResult.ceilingDown && geometryResult.ceilingRetract && geometryResult.ceilingRestore,
      'Ceiling ice must grow downward from the ceiling using real authored Furniture Editor facets and reversible growth');
    assert(geometryResult.initialGlbEmpty && geometryResult.glbAfterReady && geometryResult.glbReadyPreservesCallback, 'Imported GLB should gain ice after load and retain source-ready callbacks');

    await page.addScriptTag({url:'/docs/js/actor-surface-effects.js'});
    await page.addScriptTag({url:'/docs/js/combat/combat-minion.js'});
    await page.addScriptTag({url:'/docs/js/character-spine.js'});
    await page.addScriptTag({url:'/docs/js/png-plane-avatar.js'});
    await page.addScriptTag({url:'/docs/js/tool-metal-recolor.js'});
    await page.evaluate(()=>{const base=document.createElement('base');base.href='/docs/';document.head.prepend(base);}); // Real authored oil texture resolves just as in gameplay.
    await page.addScriptTag({url:'/docs/js/faceted-rocks.js'});
    const skeletonResult=await page.evaluate(async()=>{
      const T=THREE,canvas=document.createElement('canvas');canvas.width=canvas.height=100;
      const ctx=canvas.getContext('2d');ctx.fillRect(20,5,60,55);ctx.fillRect(10,45,80,27);ctx.fillRect(39,60,22,34);
      const head=document.createElement('canvas');head.width=head.height=100;head.getContext('2d').fillRect(20,5,60,55);
      const torso=document.createElement('canvas');torso.width=torso.height=100;const tc=torso.getContext('2d');tc.fillRect(24,36,52,36);tc.fillRect(42,60,21,34);
      const results=[];let referenceGrowth=null; // Same seed/mask must produce identical vertices, roots, skinning and material settings.
      const garment=document.createElement('canvas');garment.width=48;garment.height=48;
      const gc=garment.getContext('2d');gc.fillStyle='#ac885f';gc.fillRect(3,3,42,42);gc.fillStyle='#000';gc.fillRect(3,3,42,2);
      const bytes=Array.from(gc.getImageData(0,0,48,48).data); // Shared garment source must remain byte-identical.
      const oily=await window.MinionCombat.paintRuinPants({ruinSkeletonTheme:'kanthic',ruinSkeletonSeed:7},garment),oilBytes=oily.getContext('2d').getImageData(0,0,48,48).data;
      const originalAfterOil=gc.getImageData(0,0,48,48).data;const kanthicPants=oily!==garment&&oilBytes.some((v,i)=>v!==bytes[i])&&bytes.every((v,i)=>v===originalAfterOil[i]);
      for(const theme of ['hronal','tothal']){
        const themed=await window.MinionCombat.paintRuinPants({ruinSkeletonTheme:theme,ruinSkeletonSeed:7},garment);
        const after=themed.getContext('2d').getImageData(0,0,48,48).data;
        const sourceAfter=gc.getImageData(0,0,48,48).data;const pants=themed!==garment&&bytes.every((v,i)=>v===sourceAfter[i]);
        const inkIndex=(4*48+20)*4,bodyIndex=(20*48+20)*4;
        const pantsInk=Array.from(after.slice(inkIndex,inkIndex+4)).every((v,i)=>v===bytes[inkIndex+i]);
        const pantsEffect=theme==='hronal'?after[bodyIndex]<bytes[bodyIndex]:after[bodyIndex+2]>bytes[bodyIndex+2];
        const group=new T.Group(),back=new T.Group(),hammer=new T.Group();
        group.add(back,hammer);hammer.position.set(2,0,0);
        const plain=new T.Mesh(new T.PlaneGeometry(1,1),new T.MeshBasicMaterial());plain.name='test-rear-portrait';
        const rig=window.PNGPlaneAvatar.upgradePlaneToAutoNeckSkin(T,plain,{x:.5,y:.60},true,{width:1,height:1,sourceCanvas:canvas,headCanvas:head});
        const portrait=rig.mesh;back.add(portrait);
        rig.splineNodes[2].position.z+=.07;rig.splineNodes[3].position.y-=.025; // Genuine deformation before placement.
        group.updateMatrixWorld(true);
        const avatar={backPlane:back,backPortraitMesh:portrait,modelWidth:1,modelHeight:1,backCanvas:canvas,ruinRearTorsoCanvas:torso};
        const dispose=window.MinionCombat.attachRuinBackSpikes(T,avatar,{ruinSkeletonTheme:theme,ruinSkeletonSeed:7});
        group.updateMatrixWorld(true);const layer=group.getObjectByName('ruin-skeleton-back-stalagmites');
        if(!layer){results.push({theme,missing:true});continue;}
        const mesh=layer.children[0],positions=mesh.geometry.attributes.position,info=avatar.ruinBackSpikeInfo;
        const sample=window.PNGPlaneAvatar.makePortraitSurfaceSampler(portrait);
        let baseInside=mesh.isSkinnedMesh&&info.anchors.length>=8&&info.anchors.length<=18&&mesh.skeleton.bones.length===info.anchors.length;
        for(let i=0;i<info.anchors.length;i++){const a=info.anchors[i],p=sample(a.u,a.v);baseInside&&=!!p&&p.distanceTo(mesh.skeleton.bones[i].position)<1e-5;}
        const before=mesh.skeleton.bones.map(b=>({p:b.position.clone(),q:b.quaternion.clone()})),updates=info.poseUpdates;
        hammer.position.x+=20;group.position.x+=3;group.updateMatrixWorld(true);
        const unaffected=info.poseUpdates===updates&&before.every((b,i)=>b.p.distanceTo(mesh.skeleton.bones[i].position)<1e-7);
        // A real spine bend changes both the root location and local normal while the weapon remains unrelated.
        rig.splineNodes[2].rotation.x+=.55;rig.splineNodes[3].rotation.y+=.2;group.updateMatrixWorld(true);
        const afterSample=window.PNGPlaneAvatar.makePortraitSurfaceSampler(portrait);let follows=info.poseUpdates>updates,turned=false,moved=false,aligned=true;
        for(let i=0;i<info.anchors.length;i++){
          const a=info.anchors[i],bone=mesh.skeleton.bones[i],p=afterSample(a.u,a.v);
          follows&&=!!p&&p.distanceTo(bone.position)<1e-5;
          moved||=before[i].p.distanceTo(bone.position)>.001;turned||=1-Math.abs(before[i].q.dot(bone.quaternion))>1e-5;
          const tracker=window.PNGPlaneAvatar.makePortraitAnchorTracker(T,portrait,[a],window.PNGPlaneAvatar.getPortraitsFlipped());tracker.update();
          aligned&&=new T.Vector3(0,0,1).applyQuaternion(bone.quaternion).dot(tracker.frames[0].normal)>.999;
        }
        const attached=layer.parent===portrait;
        const growth={positions:Array.from(positions.array),normals:Array.from(mesh.geometry.attributes.normal.array),indices:Array.from(mesh.geometry.attributes.skinIndex.array),weights:Array.from(mesh.geometry.attributes.skinWeight.array),anchors:info.anchors,opacity:mesh.material.opacity,roughness:mesh.material.roughness,metalness:mesh.material.metalness,transparent:mesh.material.transparent,side:mesh.material.side,depthWrite:mesh.material.depthWrite,flatShading:mesh.material.flatShading,vertexColors:mesh.material.vertexColors};
        const surface=!mesh.material.map&&!mesh.userData.facetedRock&&mesh.material.vertexColors===true&&mesh.layers.mask===3&&mesh.userData.shellOutline===true&&!mesh.userData.bladedHazard; // Both skinned variants inherit the world and outline layers.
        const geometryParity=referenceGrowth===null||JSON.stringify(referenceGrowth)===JSON.stringify(growth);referenceGrowth=growth;
        const dense=info.anchors.length>=8&&info.anchors.length<=18,poseUpdates=info.poseUpdates;
        dispose();results.push({theme,baseInside,baseVertices:positions.count,attached,unaffected,surface,geometryParity,dense,follows,moved,turned,aligned,poseUpdates,pants,pantsInk,pantsEffect,kanthicPants,disposed:layer.parent===null});
      }
      return results;
    });
    for(const result of skeletonResult)assert(result.baseInside&&result.baseVertices>0&&result.attached&&result.unaffected&&result.surface&&result.geometryParity&&result.dense&&result.follows&&result.moved&&result.turned&&result.aligned&&result.pants&&result.pantsInk&&result.pantsEffect&&result.kanthicPants&&result.disposed,'Real torso geometry failed: '+JSON.stringify(result));
    await page.addScriptTag({url:'/docs/js/world-render-pipeline.js'});
    const legacyRig=await page.evaluate(()=>{
      const T=THREE,renderer=new T.WebGLRenderer({antialias:false}),scene=new T.Scene(),camera=new T.OrthographicCamera(-2,2,2,-2,.1,10),target=new T.WebGLRenderTarget(80,80);
      camera.position.z=4;camera.lookAt(0,0,0);renderer.setRenderTarget(target);renderer.setClearColor(0xffffff,1);
      const geometry=new T.BoxGeometry(.5,.5,.5),n=geometry.attributes.position.count,indices=new Uint16Array(n*4),weights=new Float32Array(n*4);
      for(let i=0;i<n;i++)weights[i*4]=1;
      geometry.setAttribute('skinIndex',new T.BufferAttribute(indices,4));geometry.setAttribute('skinWeight',new T.BufferAttribute(weights,4));
      const material=window.WorldRenderPipeline.createShellOutlineMaterial(T); // Actual shader, not a copied implementation.
      const mesh=new T.SkinnedMesh(geometry,material),bone=new T.Bone();mesh.add(bone);mesh.bind(new T.Skeleton([bone]));scene.add(mesh);bone.position.x=1;
      renderer.render(scene,camera);const pixels=new Uint8Array(80*80*4);renderer.readRenderTargetPixels(target,0,0,80,80,pixels);
      let original=0,shifted=0;for(let y=30;y<50;y++)for(let x=0;x<80;x++){if(pixels[(y*80+x)*4]<40){if(x>=34&&x<=46)original++;if(x>=54&&x<=66)shifted++;}}
      mesh.skeleton.dispose();material.dispose();geometry.dispose();target.dispose();renderer.dispose();return {original,shifted};
    });
    assert(legacyRig.shifted>20&&legacyRig.original===0,'Legacy shell must follow real bone deformation: '+JSON.stringify(legacyRig));
    const ownerMask=await page.evaluate(()=>{
      const T=THREE,renderer=new T.WebGLRenderer({stencil:true,antialias:false}),scene=new T.Scene();
      const target=new T.WebGLRenderTarget(64,64,{stencilBuffer:true}),camera=new T.OrthographicCamera(-1,1,1,-1,.1,10);
      camera.position.z=3;camera.lookAt(0,0,0);renderer.setRenderTarget(target);renderer.setClearColor(0,1);
      const canvas=document.createElement('canvas');canvas.width=canvas.height=16;const ctx=canvas.getContext('2d');ctx.fillStyle='#0000ff';ctx.fillRect(0,0,8,16);
      const texture=new T.CanvasTexture(canvas);texture.magFilter=texture.minFilter=T.NearestFilter;
      const front=new T.Mesh(new T.PlaneGeometry(2,2),new T.MeshBasicMaterial({map:texture,alphaTest:.35,transparent:true}));scene.add(front);
      const spike=new T.Mesh(new T.PlaneGeometry(2,2),new T.MeshBasicMaterial({color:0xff0000,side:T.DoubleSide}));spike.position.z=.2;scene.add(spike);
      const unrelated=new T.Mesh(new T.PlaneGeometry(.25,.25),new T.MeshBasicMaterial({color:0x00ff00}));unrelated.position.set(-.5,.5,.3);unrelated.renderOrder=1;scene.add(unrelated);
      const dispose=window.MinionCombat.installRuinFrontOcclusion(T,spike,front);
      renderer.render(scene,camera);const read=(x,y)=>{const a=new Uint8Array(4);renderer.readRenderTargetPixels(target,x,y,1,1,a);return Array.from(a.slice(0,3));};
      const masked=read(16,16),unmasked=read(48,16),other=read(16,48);
      const depthMask=new T.MeshBasicMaterial({color:0xffffff,side:T.FrontSide});depthMask.userData.hobunjiScreenOutlineMask=true;
      spike.layers.enable(1);camera.layers.set(1);scene.overrideMaterial=depthMask;
      const stateKeys=['stencilWrite','stencilWriteMask','stencilFunc','stencilRef','stencilFuncMask','stencilFail','stencilZFail','stencilZPass'];
      const beforeStencil=stateKeys.map(key=>depthMask[key]);
      renderer.render(scene,camera);const maskHidden=read(16,16),maskVisible=read(48,16),maskRestored=stateKeys.every((key,i)=>depthMask[key]===beforeStencil[i]);
      // Interrupt an actual renderer traversal after the stencil is armed. Calling the hook outside render() lacks Three's current render state, so its nested draw cannot arm the stencil.
      const beforeRender=spike.onBeforeRender, abort=new Error('intentional outline draw interruption');
      let interrupted=false,armed=false;
      spike.onBeforeRender=function(...args){
        beforeRender.apply(this,args);
        armed=depthMask.stencilWrite&&depthMask.stencilRef===0x80&&depthMask.stencilFunc===T.NotEqualStencilFunc;
        throw abort;
      };
      try{renderer.render(scene,camera);}
      catch(error){if(error!==abort)throw error;interrupted=true;}
      finally{
        window.MinionCombat.finishRuinFrontOcclusion(); // Same recovery hook invoked by the real pass finally blocks.
        spike.onBeforeRender=beforeRender;
      }
      const recovered=interrupted&&armed&&stateKeys.every((key,i)=>depthMask[key]===beforeStencil[i]);
      scene.overrideMaterial=null;camera.layers.set(0);depthMask.dispose();
      dispose();renderer.render(scene,camera);const restored=read(16,16);
      const ok=masked[2]>200&&masked[0]<10&&unmasked[0]>200&&other[1]>200&&restored[0]>200&&maskHidden[0]<10&&maskVisible[0]>200&&maskRestored&&recovered;
      for(const object of [front,spike,unrelated]){object.geometry.dispose();object.material.dispose();}texture.dispose();target.dispose();renderer.dispose();return {ok,masked,unmasked,other,restored,maskHidden,maskVisible,maskRestored,recovered};
    });
    assert(ownerMask.ok,'Owner-local front stencil failed: '+JSON.stringify(ownerMask));
    await page.evaluate(() => {
      window.__iceFireTargets = new Map(); // The real composer registers its fire targets through this minimal existing contract.
      window.__iceSolids = new Map(); // Collision callback truthiness is checked both frozen and melting.
      window.DungeonFire = {
        registerTarget: record => { window.__iceFireTargets.set(record.id, record); return record.id; },
        unregisterTarget: id => { window.__iceFireTargets.delete(id); },
        debugSnapshot: () => ({ armed: false }), clear: () => window.__iceFireTargets.clear()
      };
      window.DevRandomRuinTileOccupancy = {
        blocksAt: () => false, addSolidBox: (id, box, enabled) => window.__iceSolids.set(id, {box, enabled}),
        clearSolids: () => window.__iceSolids.clear(), refresh: () => {}
      };
      window.NearbyVolumeCollision = { invalidate: () => {} };
      window.DevRandomRuinSimplePuzzles = {
        registerComposer: composer => { window.__iceComposer = composer; return true; }
      }; // Registers production buildRooms/update/clear without any dummy scene implementation.
    });
    await page.addScriptTag({ url: '/docs/js/dev-random-ruin-dungeon-fire.js' });
    const dungeonResult = await page.evaluate(() => {
      const T = THREE, composer = window.__iceComposer; // Actual Three materials, collider and fire-trigger lifecycle.
      const scene = new T.Group(), contextRoot = new T.Group(), owner = new T.Group();
      const stoneDoor = new T.Group(); // Existing generator stone-door mechanism rather than a dummy sheet.
      stoneDoor.userData.previewMotion = {type:'stoneDoor'};
      const stoneLeaf = new T.Mesh(new T.BoxGeometry(3.16, 3.1, .26), new T.MeshStandardMaterial());
      stoneLeaf.name = 'Door Leaf'; stoneLeaf.position.set(2, 1.55, 2); stoneDoor.add(stoneLeaf);
      contextRoot.add(stoneDoor);
      const transit = new T.Group(); // A second eligible door type demonstrates generic coverage discovery.
      transit.userData.transitDoor = true;
      const transitFrame = new T.Mesh(new T.BoxGeometry(2.4,3.1,.4),new T.MeshStandardMaterial()); // Frame appears first in the hierarchy.
      transitFrame.name='Door Leaf'; // Even a misleadingly named decorative frame cannot override runtime's tracked moving panel.
      transitFrame.position.set(6,1.55,2);transit.add(transitFrame);
      const transitLeaf = new T.Mesh(new T.BoxGeometry(1.8, 1.9, .2), new T.MeshStandardMaterial());
      transitLeaf.position.set(6, .95, 2);transit.add(transitLeaf);
      transit.userData.__devRuinTransitDoorState={panel:transitLeaf,open:0}; // Runtime-selected physical panel takes priority over the decorative frame.
      const trackedTransitPanel = window.DungeonDoorIceCoverage.doorBounds(transit)?.source===transitLeaf;
      contextRoot.add(transit);
      const modularDoor = new T.Mesh(new T.BoxGeometry(2, 1.9, .18), new T.MeshStandardMaterial());
      modularDoor.userData.devRandomRuinModularDoor = true; modularDoor.position.set(4, .95, 2);
      owner.add(modularDoor); // Modular doors are built by a different composer after dungeon fire buildRooms.
      scene.add(contextRoot);scene.add(owner);
      const rooms=[{id:'a',col:0,row:0,w:4,h:4},{id:'b',col:4,row:0,w:4,h:4}]; // Enough ground for source braziers and hanging Burdens.
      const floorSet=new Set();for(let x=0;x<8;x++)for(let z=0;z<4;z++)floorSet.add(x+','+z);
      const context={scene,root:contextRoot,theme:'tothal',seed:123,meta:{rooms,floorSurfaceY:0,wallHeight:3.3},floorSet,ceilingY:3.4};
      const kit={state:{group:owner,lockDoors:[{panel:modularDoor,progress:0}]},group:()=>owner,
        sampleSupport:()=>({y:0}),roomBounds:(_meta,room)=>({minX:room.col,maxX:room.col+room.w,minZ:room.row,maxZ:room.row+room.h})};
      composer.buildRooms(kit,context);
      composer.update(kit,0,.016); // Discover real doors once subsequent composers have finished.
      const frozen = window.DevRandomRuinDungeonFire.snapshot().iceWalls;
      const coverage = []; owner.traverse(child=>{if(child.userData?.dungeonDoorIce)coverage.push(child);});
      const noVisibleSheet = owner.children.some(child=>child.name==='dev_random_ruin_dungeon_fire') &&
        coverage.length===2 && !owner.children.some(child=>child.name.startsWith('tothal_dungeon_fire_ice_wall_'));
      const targets = [...window.__iceFireTargets.values()].filter(value => value.id.startsWith('dungeon-fire-ice-wall-'));
      const coverFitsIce = coverage.length===targets.length && coverage.every((layer,index) => {
        const ice = new T.Box3().setFromObject(layer); // Visible tips and ice edges must all be within the ignitable hitbox.
        const hit = new T.Box3().setFromObject(targets[index].object);
        return !ice.isEmpty() && hit.min.x<=ice.min.x+.06 && hit.max.x>=ice.max.x-.06 &&
          hit.min.z<=ice.min.z+.06 && hit.max.z>=ice.max.z-.06 &&
          hit.min.y<=ice.min.y+.06 && hit.max.y>=ice.max.y-.06;
      });
      const frozenBlocking = window.__iceSolids.get('dungeon-fire-ice-wall-footprint-0')?.enabled() === true;
      const fire = targets[0]?.onBurn?.();
      const freed = frozen.length === 2 && fire===true && window.__iceSolids.get('dungeon-fire-ice-wall-footprint-0')?.enabled() === false;
      composer.update(kit,0,.8); // Halfway through the actual 1.6-second melt lerp.
      const halfway = window.DevRandomRuinDungeonFire.snapshot().iceWalls[0];
      const halfGrowth = halfway?.phase==='melting' && Math.abs(halfway.growth-.5)<.00001;
      composer.update(kit,0,.8);
      const melted = window.DevRandomRuinDungeonFire.snapshot().iceWalls[0];
      const finished = melted?.phase==='melted' && melted?.growth===0 && !window.__iceFireTargets.has('dungeon-fire-ice-wall-0');
      composer.clear();
      const cleanup = window.DevRandomRuinDungeonFire.snapshot().active===false && window.__iceSolids.size===0;
      return {frozen, noVisibleSheet, coverFitsIce, frozenBlocking, freed, halfGrowth, finished, cleanup, trackedTransitPanel};
    });
    assert.equal(dungeonResult.frozen.length, 2, 'Tothal should frost two real door objects, not arbitrary empty passageways');
    assert(dungeonResult.trackedTransitPanel,'Transit-door ice must size from the actual moving panel even if decorative frames come first');
    assert(dungeonResult.frozen.some(wall=>wall.doorType==='stoneDoor') &&
      dungeonResult.frozen.some(wall=>wall.doorType==='modularDoor'),
      'Real generated and late-built modular door types must be eligible in the same room');
    assert(dungeonResult.noVisibleSheet && dungeonResult.coverFitsIce && dungeonResult.frozenBlocking && dungeonResult.freed,
      'The invisible fire hitbox must cover every visible crystal and block only until Dungeon Fire ignites it');
    assert(dungeonResult.halfGrowth && dungeonResult.finished && dungeonResult.cleanup,
      'Dungeon Fire must reverse ice growth continuously, unregister hits, and clear its owned meshes');

    const authoredResult = await page.evaluate(() => {
      const T=THREE, composer=window.__iceComposer, foliage=window.FoliageGenerator;
      const scene=new T.Group(), root=new T.Group(), owner=new T.Group(); // Separate context tests the real furniture wrapper used in the sanctum.
      scene.add(root);scene.add(owner);
      const door=new T.Group();
      door.userData.ruinFurnitureKey='ruinGreatDoor'; // DevRandomRuinFurniturePieces overrides authoredFurnitureKey to null.
      door.userData.authoredFurnitureKey=null;
      door.userData.authoredFurnitureData={parts:[{id:'leaf',name:'Door Leaf'}]};
      const leaf=new T.Mesh(new T.BoxGeometry(3.16,3.1,.26),new T.MeshStandardMaterial());
      leaf.name='Door Leaf';leaf.userData.authoredPartId='leaf';leaf.position.set(2,1.55,2);door.add(leaf);
      root.add(door);
      const preset=foliage.normalizeSurfaceGrowth({kind:'iceStalagmites',target:'all',seed:'authored-boss-ice',count:5,density:1,
        radius:.4,iceHeightMin:1,iceHeightMax:1.6,iceCluster:3,iceEngulf:.75,iceFootprintPadding:.1,iceFacets:5,
        iceTipSharpness:.8,iceLean:.1,iceRoughness:.22,iceOpacity:.93,color:'#bcecff'});
      foliage.applySurfaceGrowth(door,[preset]); // Source door already has editor-authored ice; it must never grow a duplicate coat.
      const existing=door.children.find(child=>child.userData.iceStalagmites);
      const full=Array.from(existing.children[0].geometry.attributes.position.array);
      const seal=new T.Group(); // The actual decorative ruinDoorSeal shares the word "door", but isn't a door.
      seal.userData.ruinFurnitureKey='ruinDoorSeal';
      seal.userData.authoredFurnitureData={parts:[{id:'plate'}]};
      const sealPlate=new T.Mesh(new T.BoxGeometry(.4,1,.1),new T.MeshStandardMaterial());
      sealPlate.position.set(2,1,2.4);seal.add(sealPlate);root.add(seal);
      const duplicateDoor = new T.Group(); // Two systems can represent the same doorway, but must never spawn a second ice coat.
      duplicateDoor.userData.ruinFurnitureKey='ruinGreatDoor'; duplicateDoor.userData.authoredFurnitureData={parts:[{id:'leaf'}]};
      const duplicateLeaf=new T.Mesh(new T.BoxGeometry(3.16,3.1,.26),new T.MeshStandardMaterial());
      duplicateLeaf.name='Door Leaf';duplicateLeaf.position.set(2,1.55,2);duplicateDoor.add(duplicateLeaf);root.add(duplicateDoor);
      const rooms=[{id:'boss',col:0,row:0,w:5,h:5}],floorSet=new Set();
      for(let x=0;x<5;x++)for(let z=0;z<5;z++)floorSet.add(x+','+z);
      const context={scene,root,theme:'tothal',seed:456,meta:{rooms,floorSurfaceY:0,wallHeight:3.3},floorSet,ceilingY:3.4};
      const kit={state:{group:owner,lockDoors:[]},group:()=>owner,sampleSupport:()=>({y:0}),
        roomBounds:(_meta,room)=>({minX:room.col,maxX:room.col+room.w,minZ:room.row,maxZ:room.row+room.h})};
      composer.buildRooms(kit,context);composer.update(kit,0,.016);
      const snapshot=window.DevRandomRuinDungeonFire.snapshot();
      const layers=[];root.traverse(node=>{if(node.userData?.iceStalagmites)layers.push(node)});
      const reused=layers.length===1&&layers[0]===existing; // Dynamic ice uses the same existing furniture group.
      const onBurn=[...window.__iceFireTargets.values()].find(target=>target.id==='dungeon-fire-ice-wall-0')?.onBurn;
      const fired=onBurn?.()===true;
      composer.update(kit,0,1.6);
      const retracted=existing.userData.iceGrowthProgress===0 && !existing.children[0].visible;
      composer.clear();
      const restored=existing.userData.iceGrowthProgress===1 &&
        existing.children[0].visible &&
        existing.children[0].geometry.attributes.position.array.every((value,i)=>value===full[i]);
      return {found:snapshot.iceDiscovery?.eligible, spawned:snapshot.iceWalls.length,
        type:snapshot.iceWalls[0]?.doorType, reused, fired, retracted, restored};
    });
    assert.equal(authoredResult.found,2,'Both authored door wrappers are eligible, but the ornamental door seal is excluded');
    assert.equal(authoredResult.spawned,1,'Overlapping door wrappers must not double-frost the same threshold');
    assert.equal(authoredResult.type,'authoredDoor','The actual ruin furniture key must identify sanctum doors');
    assert(authoredResult.reused && authoredResult.fired && authoredResult.retracted && authoredResult.restored,
      'Already-authored door ice must melt and restore safely across a dungeon clear, without duplicating its geometry');


    await page.addScriptTag({ url: '/docs/tools/furniture-avatar-author/ice-stalagmites.js' });
    const uiResult = await page.evaluate(() => {
      const target = document.getElementById('ice-target'); // Controls are the real separate tab, not test-only copies.
      const generate = document.getElementById('ice-generate');
      target.value = 'selected';
      target.dispatchEvent(new Event('change'));
      generate.click();
      const saved = state.surfaceGrowth; // Root recipe remains alongside the newly authored ice recipe.
      const savedIce = saved.find(layer => layer.kind === 'iceStalagmites');
      const generated = root.children.some(child => child.userData.iceStalagmites && child.children.length > 0);
      document.getElementById('ice-test').click(); // The diagnostic must report within the viewport, not devtools.
      const testStatus = document.getElementById('ice-status').textContent;
      document.getElementById('ice-remove').click();
      return {
        tabPresent: !!document.getElementById('tab-ice'),
        generated, savedIce, testStatus,
        preservedRoot: state.surfaceGrowth.length === 1 && state.surfaceGrowth[0].kind === 'roots',
        undoCalls: window.undoCalls || 0
      };
    });
    assert(uiResult.tabPresent && uiResult.generated, 'Tab must create an actual visible ice preview');
    assert.deepEqual(uiResult.savedIce.targetIds, ['left'], 'Selected part IDs must be captured in exported layer recipe');
    assert.equal(uiResult.savedIce.kind, 'iceStalagmites');
    assert.match(uiResult.testStatus, /PASS:/, 'Mobile debug self-check status must be readable');
    assert(uiResult.preservedRoot && uiResult.undoCalls >= 2, 'Editing ice must not replace roots and must participate in undo');
    assert.deepEqual(errors, [], 'Browser geometry and dedicated furniture UI should not emit page errors');
    console.log('Ice Stalagmites browser smoke passed: Three geometry, saved layers, targeting, deterministic regeneration, cleanup, UI controls and mobile diagnostics.');
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
