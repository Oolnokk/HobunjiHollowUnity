'use strict';
const assert = require('node:assert/strict'); // Checks real surface and camera behavior.
const fs = require('node:fs'); // Loads the production owners.
const vm = require('node:vm'); // Runs the renderer-independent geometry and camera code.
class Node {
  constructor() { this.children = []; this.userData = {}; this.visible = true; }
  add(child) { child.parent = this; this.children.push(child); }
  remove(child) { this.children = this.children.filter(entry => entry !== child); child.parent = null; }
  traverse(fn) { fn(this); for (const child of this.children) child.traverse(fn); }
}
class Attribute {
  constructor(array, size) { this.array = array; this.itemSize = size; this.count = array.length / size; }
  getX(i) { return this.array[i * this.itemSize]; }
  getY(i) { return this.array[i * this.itemSize + 1]; }
  getZ(i) { return this.array[i * this.itemSize + 2]; }
}
class Geometry {
  constructor() { this.attributes = {}; }
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name]; }
  setIndex(value) { this.index = value; }
  computeBoundingBox() {
    const p = this.attributes.position; // Geometry extents needed by the production UV fallback.
    this.boundingBox = { min: {x:Infinity,y:Infinity,z:Infinity}, max:{x:-Infinity,y:-Infinity,z:-Infinity} };
    for (let i = 0; i < p.count; i++) for (const axis of ['x','y','z']) {
      const value = axis === 'x' ? p.getX(i) : axis === 'y' ? p.getY(i) : p.getZ(i); // Reads the current vertex axis.
      this.boundingBox.min[axis] = Math.min(this.boundingBox.min[axis], value);
      this.boundingBox.max[axis] = Math.max(this.boundingBox.max[axis], value);
    }
  }
  computeBoundingSphere() {}
  dispose() {}
  toNonIndexed() {
    const result = new Geometry(); // Expands indexed geometry just as Three.js does before chunk slicing.
    for (const [name, attr] of Object.entries(this.attributes)) {
      const array = new Float32Array(this.index.count * attr.itemSize); // Independent output attribute.
      for (let i = 0; i < this.index.count; i++) for (let axis = 0; axis < attr.itemSize; axis++) array[i * attr.itemSize + axis] = attr.array[this.index.getX(i) * attr.itemSize + axis];
      result.setAttribute(name, new Attribute(array, attr.itemSize));
    }
    return result;
  }
}
let area = 'map_western_slope', season = 'Longpour', scene = new Node(), tick, finishTexture, textureLoads = 0; // Live scene/season inputs and registered callback.
const grid = [[{type:'grass'}, {type:'water'}, {type:'raised',elevTier:1}, {type:'ramp',rampElevation:1}]]; // Coverage, water, height discontinuity and ramp fixtures.
const window = {
  THREE: {
    Group: Node, BufferGeometry: Geometry, BufferAttribute: Attribute, Float32BufferAttribute: Attribute,
    Mesh: class extends Node { constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; } },
    MeshBasicMaterial: class { constructor(config) { Object.assign(this, config); this.color = { hex: config.color, setHex(hex) { this.hex = hex; } }; this.userData = {}; } },
    TextureLoader: class { load(url, done) { textureLoads++; finishTexture = done; } },
    CanvasTexture: class { constructor(image) { this.image = image; } },
    DataTexture: class { constructor(data, width, height) { this.image = {data, width, height}; } },
    RepeatWrapping: 1000, LinearFilter: 1006, RGBAFormat: 1023, DoubleSide: 2,
  },
  GridTileAccessors: { getCurrentArea:()=>area, getActiveScene:()=>scene, getActiveGrid:()=>grid, getActiveCols:()=>4, getActiveRows:()=>1 },
  CalendarSystem: { currentSeason:()=>({name:season}) },
  RuntimeFrameScheduler: { register(id, callback) { tick = callback; } },
}; // Stubs graphics plumbing while executing the actual surface construction.
const sourcePixels = new Uint8ClampedArray([0,0,0,255, 128,128,128,255, 255,255,255,255, 255,255,255,0]); // Wet, medium, ice and transparent source fixtures.
const document = { createElement() { const canvas = {}; canvas.getContext = () => ({
  drawImage() {}, getImageData() { return {data: sourcePixels.slice()}; },
  putImageData(pixels) { canvas.pixels = pixels.data; },
}); return canvas; } }; // Canvas readback fixture runs the production bake without a browser.
vm.runInNewContext(fs.readFileSync('docs/js/environment-surface-micro-plateau.js','utf8'), {window, document});
const api = window.EnvironmentSurfaceMicroPlateau; // Camera surface authority from the real owner.
assert.equal(api.cameraSurfaceYAt(.5,.5), null, 'no phantom collision before the surface is built');
tick({timestamp:100});
assert.equal(api.hasCameraSurface(), true);
assert.ok(Math.abs(api.cameraSurfaceYAt(.5,.5) - .22) < 1e-7);
assert.equal(api.cameraSurfaceYAt(1.5,.5), null, 'water stays uncovered');
for (const x of [-1,4,NaN,Infinity]) assert.equal(api.cameraSurfaceYAt(x,.5), null);
const positions = scene.children[0].children[0].geometry.getAttribute('position'); // Rendered cap and lip triangles, independent of the camera cache.
for (let i = 0; i < positions.count; i += 3) {
  const x = (positions.getX(i)+positions.getX(i+1)+positions.getX(i+2))/3; // Triangle centroid's world X.
  const z = (positions.getZ(i)+positions.getZ(i+1)+positions.getZ(i+2))/3; // Triangle centroid's world Z.
  const y = (positions.getY(i)+positions.getY(i+1)+positions.getY(i+2))/3; // Height on the actual rendered triangle.
  assert.ok(Math.abs(api.cameraSurfaceYAt(x,z)-y) < 1e-6, `camera height matches rendered triangle ${i/3}`);
}
const game = fs.readFileSync('docs/game.js','utf8'); // Actual game-owned collision solver and camera update.
const start = game.indexOf('      const CAMERA_FLOOR_CLEARANCE ='); // Camera math block with its shared state.
const context = vm.createContext({
  activeCameraMode:'shoulderSurf', SHOULDER_SURF_MODE:'shoulderSurf', cutscenePreviewActive:false,
  dialogueZoomActive:()=>false, camTargetY:0, _playerGroundY:()=>0, activeSurfaceYAtWorld:()=>0,
  currentArea:area, _isBuildingArea:()=>false, currentAreaOcclusionMeshes:()=>[],
  performance:{now:()=>1000}, THREE:{MathUtils:{degToRad:n=>n*Math.PI/180}},
  window:{EnvironmentSurfaceMicroPlateau:api, FormatUtils:{clamp:(n,lo,hi)=>Math.max(lo,Math.min(hi,n))}},
}); // Keeps player terrain at zero while the rendered cap is raised.
vm.runInContext(fs.readFileSync('docs/js/world-collision.js', 'utf8'), context); // Shared analytical geometry dependency.
vm.runInContext(fs.readFileSync('docs/js/camera-tile-collision.js', 'utf8'), context); // Grid boom collision lives in its own module (window.CameraTileCollision).
vm.runInContext(game.slice(start,game.indexOf('      // How far under a tree canopy',start))+'\nthis.solve=occlusionSafeCameraPosition; this.debug=()=>_cameraBoomDebug;',context);
const updateStart = game.indexOf('      function updateCameraPosition() {'); // Gameplay integration, including the short-character target guard.
const camera = {position:{set(x,y,z){Object.assign(this,{x,y,z});}},lookAt(x,y,z){this.target={x,y,z};},updateProjectionMatrix(){}}; // Final camera pose capture.
Object.assign(context,{
  camera, applyAuthoredCinematicCamera:()=>false, cameraModeConfig:()=>({distanceTiles:1.3,angleFromGroundDeg:9,targetYOffsetTiles:.15,ignoreGlobalZoom:true}),
  clampCameraPitchOffsetDeg: (value, baseAngleDeg = 9) => Math.max(-90 - baseAngleDeg, Math.min(90 - baseAngleDeg, Number(value) || 0)), // Mirrors the shared vertical clamp for the extracted live update.
  cameraContainerAspect:()=>1, camTargetX:.5,camTargetZ:.5,cameraAngleOffsetDeg:-85,cameraAzimuthOffsetDeg:0,s_zoomScale:1.5,
  dialoguePortraitCameraAim:()=>null,s_shoulderSurfOffsetH_current:0,s_shoulderSurfOffsetV_current:0,_lastCameraLookPoint:{set(){}},
});
vm.runInContext(game.slice(updateStart,game.indexOf('      updateCameraPosition();',updateStart))+'\nthis.update=updateCameraPosition;',context);
for (const mode of ['snow','slush']) {
  if (mode === 'slush') { area='farm'; season='Coldmuck'; tick({timestamp:200}); }
  const surfaceMaterial = scene.children[0].children[0].material; // Actual constructed render material, not the debug preset.
  assert.equal(surfaceMaterial.opacity, mode === 'slush' ? .50 : 1);
  const expectedDepth = mode === 'slush' ? .22 / 3 : .22; // Independent expected geometry/camera height.
  assert.ok(Math.abs(api.cameraSurfaceYAt(.5,.5) - expectedDepth) < 1e-7);
  assert.equal(scene.children[0].children[0].renderOrder, mode === 'slush' ? 0 : 2.2);
  const cap = scene.children[0].children[0].geometry.getAttribute('position');
  for (let i = 0; i < cap.count; i += 3) {
    const x = (cap.getX(i)+cap.getX(i+1)+cap.getX(i+2))/3;
    const y = (cap.getY(i)+cap.getY(i+1)+cap.getY(i+2))/3;
    const z = (cap.getZ(i)+cap.getZ(i+1)+cap.getZ(i+2))/3;
    assert.ok(Math.abs(api.cameraSurfaceYAt(x,z)-y) < 1e-6, `${mode} camera matches rendered triangle ${i/3}`);
  }
  assert.equal(surfaceMaterial.color.hex, mode === 'slush' ? 0x817c70 : 0xffffff);
  assert.equal(surfaceMaterial.transparent, mode === 'slush');
  assert.equal(surfaceMaterial.depthWrite, mode === 'snow');
  assert.equal(surfaceMaterial.depthTest, true);
  assert.equal(surfaceMaterial.userData.environmentSurfaceMicroPlateauMaterial, mode);
  if (mode === 'slush') {
    assert.equal(surfaceMaterial.map, null, 'muddy fallback works before the shared texture loads');
    finishTexture({image: {width:4, height:1}});
    assert.equal(textureLoads, 1, 'both seasons share one source texture request');
    assert.ok(surfaceMaterial.map, 'existing slush material updates in place after asynchronous load');
    assert.equal(surfaceMaterial.opacity, 1, 'material does not multiply the separate mask a second time');
    assert.equal(surfaceMaterial.color.hex, 0xffffff, 'baked RGB is not tinted twice');
    const rgba = surfaceMaterial.map.image.pixels; // Read actual baked pixels.
    assert.deepEqual([rgba[3], rgba[7], rgba[11], rgba[15]], [255,255,255,255], 'color grain no longer controls alpha');
    const mask = surfaceMaterial.alphaMap; // Actual shared opacity texture built by the production material.
    assert.ok(mask && mask !== surfaceMaterial.map);
    assert.equal(mask.wrapS, window.THREE.RepeatWrapping);
    assert.equal(mask.wrapT, window.THREE.RepeatWrapping);
    assert.equal(mask.minFilter, window.THREE.LinearFilter);
    const {data, width, height} = mask.image; // Verify the baked mask range, contrast and wrap seams.
    assert.equal(width, 128);
    assert.equal(height, 128);
    let lo = 255, hi = 0, maxNeighborDelta = 0, sum = 0;
    const alphaAt = (x, y) => data[(y * width + x) * 4 + 1];
    const iceAt = (x,y) => data[(y*width+x)*4];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const a = alphaAt(x, y);
      lo = Math.min(lo, a); hi = Math.max(hi, a); sum += a;
      maxNeighborDelta = Math.max(maxNeighborDelta, Math.abs(iceAt(x,y) - iceAt((x+1)%width, y)), Math.abs(iceAt(x,y) - iceAt(x, (y+1)%height)));
    }
    assert.equal(lo,191,'uniform physical alpha in mud');
    assert.equal(hi,191,'uniform physical alpha in ice');
    assert.ok(Math.abs(sum / (width * height * 255) - .75) < .025, 'mean opacity stays near the 75% fallback');
    assert.ok(maxNeighborDelta < 30, 'including repeat boundaries, composition transitions stay smooth');
    const shader = {vertexShader:'#include <common>\n#include <begin_vertex>', fragmentShader:'#include <common>\n#include <alphamap_fragment>'};
    surfaceMaterial.onBeforeCompile(shader);
    assert.match(shader.vertexShader, /position\.xz \/ 48\.0/, 'absolute grid coordinates span many tiles, independent of color UVs');
    assert.match(shader.fragmentShader, /vec4 slushMacro = texture2D\(alphaMap, vSlushMaskUv\)/);
    assert.match(shader.fragmentShader, /diffuseColor\.a \*= slushMacro\.g/);
    assert.match(shader.fragmentShader, /diffuseColor\.rgb = mix\(.*slushMacro\.r\)/);
    assert.equal(Math.min(...data.filter((_,i)=>i%4===0)),0,'mud-rich patches have zero ice fraction');
    assert.equal(Math.max(...data.filter((_,i)=>i%4===0)),255,'ice-rich patches retain full authored grain');
    assert.equal(api.debugSnapshot().slushMaskTiles, 48);
    assert.ok(rgba[0] < rgba[4] && rgba[4] < rgba[8], 'remaining ice is lighter than wet slush');
    assert.notEqual(window.EnvironmentSurfaceMicroPlateau.getSnowMaterial().map, surfaceMaterial.map, 'snow texture is independent');
    assert.equal(window.EnvironmentSurfaceMicroPlateau.getSnowMaterial().opacity, 1);
    assert.equal(window.EnvironmentSurfaceMicroPlateau.getSnowMaterial().alphaMap, undefined, 'snow does not receive the slush mask');
    assert.equal(api.debugSnapshot().slushTextureState, 'baked-world-mask');
    assert.equal(api.debugSnapshot().slushUvMapRuns, 1);
  }
  context.cameraAngleOffsetDeg = -14;
  context.update();
  assert.ok(Math.abs(Math.atan2(camera.target.y-camera.position.y,Math.hypot(camera.position.x-camera.target.x,camera.position.z-camera.target.z))*180/Math.PI-5)<1e-7,
    'cover collision preserves upward pitch when it has room behind the player');
  context.cameraAngleOffsetDeg = -85;
  context.update();
  assert.ok(Math.abs(camera.target.y-Math.max(.15, expectedDepth + .04))<1e-7, 'short-character pivot clears the rendered cap');
  assert.ok(camera.position.y >= api.cameraSurfaceYAt(camera.position.x,camera.position.z)+context.debug().floorClearance-1e-9);
  const pitch = Math.atan2(camera.target.y-camera.position.y,Math.hypot(camera.position.x-camera.target.x,camera.position.z-camera.target.z))*180/Math.PI; // Effective upward aim after cover collision.
  assert.ok(Math.abs(pitch - 76) < 1e-5, 'cover collision preserves the full requested upward pitch by retracting the boom');
  assert.ok(context.debug().minimumSetbackTiles < 0.1, 'snow/slush clearance permits a close camera when the target has little headroom');
  assert.ok(Math.hypot(camera.position.x-camera.target.x,camera.position.z-camera.target.z) >= context.debug().minimumSetbackTiles-1e-9,
    'snow and slush cannot push the camera inside the player');
  assert.equal(context.activeSurfaceYAtWorld(.5,.5),0, 'player ground is unchanged');
  context.activeCameraMode='seated';
  const seated = context.solve(.5,.5,.5,.5,0,.7); // A seated boom crossing the cap while its endpoint is below cover.
  assert.ok(seated.y >= api.cameraSurfaceYAt(seated.x,seated.z)+.01-1e-9);
  context.cutscenePreviewActive=true;
  const cinematic = context.solve(.5,.5,.5,.5,0,.7); // Scripted views share cover collision.
  assert.ok(cinematic.y >= api.cameraSurfaceYAt(cinematic.x,cinematic.z)+.01-1e-9);
  context.cutscenePreviewActive=false; context.activeCameraMode='shoulderSurf';
}
scene.children[0].visible=false;
assert.equal(api.cameraSurfaceYAt(.5,.5),null, 'hidden cover cannot block the camera');
scene.children[0].visible=true;
api.forceRebuild();
assert.equal(api.hasCameraSurface(),false, 'rebuild clears stale heights immediately');
tick({timestamp:300});
assert.equal(api.hasCameraSurface(),true);
season='Longpour';
assert.equal(api.cameraSurfaceYAt(.5,.5),null, 'season change stops stale slush collision before the next tick');
tick({timestamp:400});
assert.equal(scene.children.length,0);
area='map_western_slope'; tick({timestamp:500});
scene=new Node();
assert.equal(api.cameraSurfaceYAt(.5,.5),null, 'scene swap stops stale collision before rebuild');
area='map_i_den_map_western_slope_test'; tick({timestamp:600});
assert.equal(api.hasCameraSurface(),false, 'interiors never inherit cover collision');
// Exercise the production cap mesh and camera interpolation.
const terrain = require('../docs/js/terrain-preview.js');
window.TerrainPreview = terrain;
area = 'map_western_slope'; scene = new Node();
const contour = terrain.compileLocaleElevation([
  {x:0,y:0,w:1,h:1,subtleElevation:{height:.42,weatherFollowsTerrain:true}},
  {x:2,y:0,w:1,h:1,subtleElevation:{height:.42,excludeSnowSlush:true}},
  {x:3,y:0,w:1,h:1,subtleElevation:{height:.42}}
],4,1);
grid[0][0].localeElevation = contour.get(0);
grid[0][2].localeElevation = contour.get(2);
grid[0][3] = {type:'grass', localeElevation:contour.get(3)};
api.forceRebuild(); tick({timestamp:10000});
assert.ok(Math.abs(api.cameraSurfaceYAt(.5,.5)-.64)<1e-6, 'snow follows a hill when enabled');
assert.equal(api.cameraSurfaceYAt(2.5,.5),null,'excluded hill has no cap collision');
assert.equal(api.projectionLiftAt(2.5,.5),0,'excluded hill has no projected snow lift');
assert.ok(Math.abs(api.cameraSurfaceYAt(3.5,.5)-.22)<1e-6,'unchecked hill keeps the snow level');
assert.equal(api.projectionLiftAt(3.5,.5),0,'projection does not float over a hill taller than level snow');
const hillPos=scene.children[0].children[0].geometry.getAttribute('position');
for(let i=0;i<hillPos.count;i+=3){
  const x=(hillPos.getX(i)+hillPos.getX(i+1)+hillPos.getX(i+2))/3;
  const z=(hillPos.getZ(i)+hillPos.getZ(i+1)+hillPos.getZ(i+2))/3;
  const y=(hillPos.getY(i)+hillPos.getY(i+1)+hillPos.getY(i+2))/3;
  assert.ok(Math.abs(api.cameraSurfaceYAt(x,z)-y)<1e-6,'detailed locale triangles agree with camera');
}
console.log('Camera snow/slush collision: exact rendered triangles, short-character aim, seated/scripted views, and lifecycle passed.');

/* Live trench edits: actual cap triangles, camera and footprint, including signed farm coordinates and chunk boundaries. */
let snowFraction = 0, slushFraction = 0; // Drive both kinds of seasonal cap through the same depth buffers.
window.WeatherFX = { getSlushAccumulation: () => slushFraction };
window.TothalBlizzard = { snowCoverageFor: () => snowFraction };
let minCol = 0, cols = 49, rows = 3;
window.GridTileAccessors.getActiveMinCol = () => minCol;
window.GridTileAccessors.getActiveCols = () => cols;
window.GridTileAccessors.getActiveRows = () => rows;
let timestamp = 12000;
function verifyDugCover(testArea, testSeason, startCol, digCol, mode) {
  area = testArea; season = testSeason; scene = new Node();
  minCol = startCol; cols = startCol+49; rows = 3;
  grid.length = rows;
  for (let r=0;r<rows;r++) {
    grid[r] = [];
    for (let c=minCol;c<cols;c++) grid[r][c] = {type:'grass'};
  }
  const preexisting = digCol+1;
  grid[1][preexisting] = {type:'trench',depth:1};
  tick({timestamp:timestamp+=100});
  assert.equal(api.cameraSurfaceYAt(preexisting+.5,1.5),null,'saved trench starts uncovered');
  assert.equal(api.projectionLiftAt(preexisting+.5,1.5),0);
  const unrelated = scene.children[0].children.find(mesh => mesh.name.endsWith('_'+(startCol+48)+'_0'));
  const before = api.debugSnapshot();
  const depth = before.thickness;
  assert.ok(Math.abs(api.cameraSurfaceYAt(digCol+.5,1.5)-depth)<1e-6);
  grid[1][digCol] = {type:'trench',depth:1};
  assert.equal(api.notifyTileChanged('not-active',digCol,1),false);
  assert.equal(api.notifyTileChanged(area,digCol,1),true);
  assert.equal(api.cameraSurfaceYAt(digCol+.5,1.5),null,'dig clears camera cap immediately');
  assert.equal(api.projectionLiftAt(digCol+.5,1.5),0,'dig clears projected seasonal height');
  assert.equal(api.notifyTileChanged(area,digCol,1),false,'ordinary repeated tile refresh is a no-op');
  let after = api.debugSnapshot();
  assert.equal(after.builtTiles,before.builtTiles-1);
  assert.equal(after.buildCount,before.buildCount);
  assert.equal(after.snowUvMapRuns,before.snowUvMapRuns);
  assert.equal(after.slushUvMapRuns,before.slushUvMapRuns);
  assert.equal(after.lastTileEditChunks,2,'edge edit updates both neighboring chunks');
  assert.ok(scene.children[0].children.includes(unrelated),'remote chunk keeps its original mesh');
  for (const mesh of scene.children[0].children) {
    const position = mesh.geometry.getAttribute('position');
    for (let i=0;i<position.count;i+=3) {
      const x=(position.getX(i)+position.getX(i+1)+position.getX(i+2))/3;
      const y=(position.getY(i)+position.getY(i+1)+position.getY(i+2))/3;
      const z=(position.getZ(i)+position.getZ(i+1)+position.getZ(i+2))/3;
      assert.ok(!(Math.floor(z)===1 && [digCol,preexisting].includes(Math.floor(x))),'neither dug bottom contains cap triangles');
      assert.ok(Math.abs(api.cameraSurfaceYAt(x,z)-y)<1e-5,'locally remeshed cap matches camera triangles');
    }
    if (mode==='slush') {
      const f=mesh.userData.hobunjiWaterTileFootprint;
      if (digCol>=f.bounds[0] && digCol<f.bounds[2]) {
        assert.ok(Number.isNaN(f.slushTileHeights[f.bounds[2]-f.bounds[0]+digCol-f.bounds[0]]),'slush footprint records the hole as dry');
        assert.equal(f.slushFull,false);
      }
    }
  }
  for (const c of [digCol,preexisting]) {
    grid[1][c] = {type:'grass'};
    assert.equal(api.notifyTileChanged(area,c,1),true);
    assert.ok(Math.abs(api.cameraSurfaceYAt(c+.5,1.5)-depth)<1e-6,'fill restores cap including a preexisting hole');
    assert.ok(Math.abs(api.projectionLiftAt(c+.5,1.5)-depth)<1e-6);
  }
  after=api.debugSnapshot();
  assert.equal(after.builtTiles,before.builtTiles+1);
  assert.equal(after.buildCount,before.buildCount);
  if (mode==='snow') {
    snowFraction=.6; tick({timestamp:timestamp+=100});
    grid[1][digCol]={type:'trench',depth:1};
    assert.equal(api.notifyTileChanged(area,digCol,1),true);
    grid[1][digCol]={type:'grass'};
    assert.equal(api.notifyTileChanged(area,digCol,1),true);
    assert.ok(Math.abs(api.cameraSurfaceYAt(digCol+.5,1.5)-api.debugSnapshot().thickness)<1e-6,'local snow edit preserves active accumulation step');
    snowFraction=.9; tick({timestamp:timestamp+=100});
    assert.ok(Math.abs(api.cameraSurfaceYAt(digCol+.5,1.5)-api.debugSnapshot().thickness)<1e-6,'later accumulation still updates replaced buffers');
    snowFraction=0;
  } else {
    slushFraction=1; tick({timestamp:timestamp+=100});
    const high=api.debugSnapshot(); // Peak slush must be twice the dry seasonal cap, without new topology.
    assert.ok(Math.abs(high.thickness-depth*2)<1e-6);
    assert.equal(high.buildCount,before.buildCount);
    assert.equal(high.slushUvMapRuns,before.slushUvMapRuns);
    for (const mesh of scene.children[0].children) {
      const p=mesh.geometry.getAttribute('position');
      for (let i=0;i<p.count;i++) assert.ok(p.getY(i)<=mesh.geometry.boundingBox.max.y+1e-6,'dynamic slush remains inside conservative culling bounds');
    }
    assert.ok(Math.abs(api.cameraSurfaceYAt(digCol+.5,1.5)-high.thickness)<1e-6);
    assert.ok(Math.abs(api.projectionLiftAt(digCol+.5,1.5)-high.thickness)<1e-6);
    grid[1][digCol]={type:'trench',depth:1};
    assert.equal(api.notifyTileChanged(area,digCol,1),true);
    grid[1][digCol]={type:'grass'};
    assert.equal(api.notifyTileChanged(area,digCol,1),true);
    for (const amount of [.5,0]) {
      slushFraction=amount; tick({timestamp:timestamp+=100});
      const actual=depth*(1+amount);
      assert.ok(Math.abs(api.cameraSurfaceYAt(digCol+.5,1.5)-actual)<1e-6);
      const f=scene.children[0].children.map(mesh=>mesh.userData.hobunjiWaterTileFootprint).find(f=>digCol>=f.bounds[0]&&digCol<f.bounds[2]);
      assert.ok(Math.abs(f.slushTileHeights[(f.bounds[2]-f.bounds[0])+digCol-f.bounds[0]]-actual)<1e-6,'tint footprint follows melt and edited chunks');
    }
    assert.equal(api.debugSnapshot().slushUvMapRuns,before.slushUvMapRuns);
  }
}
verifyDugCover('map_western_slope','Longpour',0,15,'snow');
verifyDugCover('map_northern_cliffs','Coldmuck',0,15,'slush');
verifyDugCover('farm','Coldmuck',-16,-1,'slush');
console.log('Live seasonal digging: local chunks, saved trenches, signed farm coordinates, fill and snow depth passed.');

snowFraction=.8;

verifyDugCover('farm','Longpour',-16,-1,'snow'); // Temporary Tothal snow on the farm uses the same coverage rule.

area='farm'; season='Coldmuck'; scene=new Node(); minCol=-16; cols=17; rows=17;
grid.length=rows;
for(let row=0;row<rows;row++){
  grid[row]=[];
  for(let col=minCol;col<cols;col++)grid[row][col]={type:'trench',depth:1};
}
tick({timestamp:timestamp+=100});
assert.equal(api.debugSnapshot().builtTiles,0,'an all-excavated area produces no cap meshes');
assert.equal(scene.children[0].children.length,0);
grid[15][-1]={type:'grass'};
assert.equal(api.notifyTileChanged(area,-1,15),true,'fill recreates a completely empty chunk');
assert.equal(api.debugSnapshot().lastTileEditChunks,3,'chunk corner rebuilds only cardinal neighbors');
assert.ok(Math.abs(api.cameraSurfaceYAt(-.5,15.5)-.22/3)<1e-6);
grid[15][-1]={type:'raised'};
assert.equal(api.notifyTileChanged(area,-1,15),true,'covered terrain height change also refreshes cap');
assert.ok(Math.abs(api.cameraSurfaceYAt(-.5,15.5)-(.5+.22/3))<1e-6);
grid[15][-1]={type:'trench',depth:1};
assert.equal(api.notifyTileChanged(area,-1,15),true);
assert.equal(scene.children[0].children.length,0,'last cap mesh retires when its chunk is excavated');
grid[0][-16]={type:'grass'};
assert.equal(api.notifyFarmGridRebuilt(),true,'bulk farm layout restore detects coverage changes');
assert.equal(api.hasCameraSurface(),false,'bulk rebuild removes stale cap immediately');
tick({timestamp:timestamp+=100});
assert.ok(Math.abs(api.cameraSurfaceYAt(-15.5,.5)-.22/3)<1e-6);
assert.equal(api.notifyFarmGridRebuilt(),false,'unchanged bulk farm visuals do not remesh seasonal cover');
console.log('Empty chunks, corner edits, raised soil, temporary farm snow and bulk layout restore passed.');
