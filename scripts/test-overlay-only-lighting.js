'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

const registrySource = read('docs/js/furniture-light-registry.js');
const flatSource = read('docs/js/farmhouse-flat-lighting.js');
const windowsSource = read('docs/js/daylight-window-runtime.js');
const overlaySource = read('docs/js/cloud-forest-fog.js');

assert.doesNotThrow(() => new vm.Script(registrySource, { filename: 'furniture-light-registry.js' }));
assert.doesNotThrow(() => new vm.Script(flatSource, { filename: 'farmhouse-flat-lighting.js' }));

class Layers {
  constructor() { this.value = 0; }
  set(value) { this.value = value; }
}

class PointLight {
  constructor(color = 0xffffff, intensity = 1, distance = 0, decay = 1) {
    this.isLight = true;
    this.isPointLight = true;
    this.color = color;
    this.intensity = intensity;
    this.distance = distance;
    this.decay = decay;
    this.layers = new Layers();
    this.userData = {};
    this.parent = null;
    this.castShadow = true;
  }
}

class SpotLight extends PointLight {
  constructor(...args) {
    super(...args);
    this.isPointLight = false;
    this.isSpotLight = true;
  }
}

const registryWindow = { THREE: { PointLight, SpotLight } };
vm.runInNewContext(registrySource, { window: registryWindow }, { filename: 'furniture-light-registry.js' });
const bridgedPoint = new registryWindow.THREE.PointLight('#ffaa22', 1.4, 3.5, 2);
assert.strictEqual(bridgedPoint.layers.value, 31,
  'every gameplay PointLight constructor must route to the non-rendered overlay-only light layer');
assert.strictEqual(bridgedPoint.userData.furnitureLightMask, undefined,
  'suppressing a legacy local light must not automatically invent a fake glow for non-light-source helpers such as the farmhouse fallback fill');
assert.strictEqual(bridgedPoint.castShadow, false,
  'fake-overlay local-light data must not retain Three.js shadow work');
const bridgedSpot = new registryWindow.THREE.SpotLight('#ffffff', 1, 4, 2);
assert.strictEqual(bridgedSpot.layers.value, 31,
  'GLTF/authored SpotLights must be barred from real WebGL lighting too');
const pointScene = { isScene: true, parent: null };
bridgedPoint.userData.furnitureLightMask = true;
bridgedSpot.userData.furnitureLightMask = true;
bridgedPoint.parent = pointScene;
bridgedSpot.parent = pointScene;
const listedLights = registryWindow.FurnitureLightRegistry.list(pointScene); // Identity checks avoid cross-realm prototype noise from the VM while still verifying exact registry output order.
assert.strictEqual(listedLights.length, 2,
  'deliberately masked local-light sources must remain available to the 2D lighting compositor');
assert.strictEqual(listedLights[0], bridgedPoint,
  'the registered PointLight must be returned unchanged to the fake-light compositor');
assert.strictEqual(listedLights[1], bridgedSpot,
  'the registered SpotLight must be returned unchanged to the fake-light compositor');
const bridgedConstructors = [...registryWindow.FurnitureLightRegistry.debugSnapshot().bridgedConstructors].sort(); // Host-realm copy makes the string-list assertion independent of VM Array prototypes.
assert.deepStrictEqual(bridgedConstructors, ['PointLight', 'SpotLight'],
  'mobile diagnostics must prove both local Three.js light constructors are intercepted');

class AmbientLight {
  constructor(color = 0xffffff, intensity = 1) {
    this.isLight = true;
    this.isAmbientLight = true;
    this.color = { value: color, set: value => { this.color.value = value; } };
    this.intensity = intensity;
    this.layers = new Layers();
    this.userData = {};
    this.parent = null;
    this.name = '';
    this.castShadow = false;
  }
}

function lightNode(kind) {
  return {
    isLight: true,
    [kind]: true,
    layers: new Layers(),
    userData: {},
    castShadow: true,
    parent: null,
    traverse(visitor) { visitor(this); },
  };
}

function makeScene(initialChildren = []) {
  const scene = {
    isScene: true,
    userData: {},
    children: [],
    add(...objects) {
      for (const object of objects) {
        object.parent = scene;
        scene.children.push(object);
      }
      return scene;
    },
    traverse(visitor) {
      visitor(scene);
      for (const child of scene.children) {
        if (typeof child.traverse === 'function') child.traverse(visitor);
        else visitor(child);
      }
    },
    getObjectByName(name) { return scene.children.find(child => child.name === name) || null; },
  };
  scene.add(...initialChildren);
  return scene;
}

(async () => {
  const map = new Map();
  const environmentCalls = []; // Records the simulated pre-existing environment wrapper so ordering against the flat-lighting wrapper is testable.
  const rawSet = map.set.bind(map); // Used below to mimic InteriorEnvironmentRuntime's real Map.set wrapper without loading the whole module into this focused test.
  map.set = function simulatedEnvironmentSet(mapId, sceneRecord) {
    const result = rawSet(mapId, sceneRecord);
    queueMicrotask(() => environmentCalls.push({ mapId, flatAlreadyInstalled: sceneRecord?.scene?.userData?.farmhouseFlatLighting === true }));
    return result;
  };
  let refreshCalls = 0;
  const flatWindow = {
    THREE: { AmbientLight },
    GridTileAccessors: { init() {} },
    CloudForestFog: { refreshLightingOverlay() { refreshCalls += 1; } },
    DaylightWindowRuntime: { version: 3 },
    WeatherFX: { __singleFullDayLightingAuthority: true },
  };
  const timers = [];
  const context = vm.createContext({
    window: flatWindow,
    performance: { now: () => 0 },
    queueMicrotask,
    setInterval(fn) { timers.push(fn); return timers.length; },
    clearInterval() {},
    Promise,
  });
  vm.runInContext(flatSource, context, { filename: 'farmhouse-flat-lighting.js' });
  flatWindow.GridTileAccessors.init({
    _buildingScenes: map,
    _isBuildingArea: area => /^map_i_/.test(String(area)) && !/^map_i_(?:den|mine|cave|cavern)/.test(String(area)),
  });

  const authoredDirectional = lightNode('isDirectionalLight');
  const authoredPoint = lightNode('isPointLight');
  const templeScene = makeScene([authoredDirectional, authoredPoint]);
  map.set('map_i_temple', { scene: templeScene });
  await Promise.resolve();
  await Promise.resolve();

  const templeEnvironmentCall = environmentCalls.find(entry => entry.mapId === 'map_i_temple');
  assert(templeEnvironmentCall && templeEnvironmentCall.flatAlreadyInstalled === false,
    'authored-building flat lighting must queue after the existing environment Map.set microtask instead of racing or applying it twice');
  assert.strictEqual(templeScene.userData.farmhouseFlatLighting, true,
    'Life Temple and other authored buildings must use the farmhouse flat-lighting baseline');
  assert.strictEqual(authoredDirectional.layers.value, 31,
    'authored building directional lights must be excluded from WebGL lighting');
  assert.strictEqual(authoredPoint.layers.value, 31,
    'authored building point lights must be excluded from WebGL lighting');
  const baseline = templeScene.getObjectByName('hobunji_overlay_flat_baseline');
  assert(baseline?.isAmbientLight, 'authored buildings need one neutral Lambert baseline after real lights are removed');
  baseline.intensity = 0.05;
  assert.strictEqual(baseline.intensity, 1,
    'legacy authored-lighting updates must not be able to turn the neutral baseline into time-varying Three.js lighting');
  assert(refreshCalls > 0,
    'routing an authored building must request an immediate redraw from the shared 2D lighting compositor');

  const arenaMap = JSON.parse(read('docs/config/maps/map_i_watchhouse_arena.json')); // Exercise the actual authored cavern's lighting opt-in.
  assert(arenaMap.authoredCavern && arenaMap.wallStyle === 'mine');
  assert.strictEqual(arenaMap.interiorLightingMode, 'overlay');
  const arenaPoint = lightNode('isPointLight');
  const arenaScene = makeScene([arenaPoint]);
  const arenaRecord = { scene: arenaScene, wallStyle: arenaMap.wallStyle, interiorLightingMode: arenaMap.interiorLightingMode };
  map.set(arenaMap.id, arenaRecord);
  await Promise.resolve();
  await Promise.resolve();
  assert.strictEqual(arenaScene.userData.farmhouseFlatLighting, true, 'carved Watch House uses the ordinary neutral baseline');
  assert.strictEqual(arenaPoint.layers.value, 31, 'arena fixture lights are overlay data, not duplicate physical lighting');
  assert.strictEqual(arenaScene.getObjectByName('hobunji_overlay_flat_baseline').intensity, 1);
  const lateLight = lightNode('isPointLight'); // A light added after scene construction must follow the same overlay-only rule.
  arenaScene.add(lateLight);
  assert.strictEqual(lateLight.layers.value, 31);
  assert.strictEqual(flatWindow.FarmhouseFlatLighting.isOrdinaryBuilding('map_i_town_mine_safe', arenaRecord), false);
  assert.strictEqual(flatWindow.FarmhouseFlatLighting.isOrdinaryBuilding('map_i_other_rock_room', {wallStyle:'mine'}), false);
  const envSource = read('docs/js/interior-environment-runtime.js');
  assert(envSource.includes("sceneRecord?.interiorLightingMode === 'overlay'"), 'environment light overrides respect the same opt-in');
  const gameSource = read('docs/game.js');
  assert(gameSource.includes("interiorLightingMode: mapData.interiorLightingMode || null"), 'scene publication preserves the lighting policy');
  const denDirectional = lightNode('isDirectionalLight');
  const denScene = makeScene([denDirectional]);
  map.set('map_i_den_test', { scene: denScene });
  await Promise.resolve();
  await Promise.resolve();
  assert.notStrictEqual(denScene.userData.farmhouseFlatLighting, true,
    'dens/mines/caverns must stay on their separate underground-lighting policy rather than masquerading as authored buildings');

  assert.match(windowsSource,
    /return area === 'interior' \|\| !!lightingDeps\?\._isBuildingArea\?\.\(area\)/,
    'daylight-window runtime must route every ordinary authored building through the farmhouse window/time-of-day effect');
  assert.match(windowsSource, /updatePaneTint\(currentOutdoorLighting\(\)\)/,
    'building window panes must continue sampling the shared outdoor time/weather color');
  assert.match(overlaySource,
    /if \(ordinaryBuildingInterior\(currentArea\) && !ruinTradition\) drawWindowLightMasks\(\)/,
    'shared 2D lighting must apply daylight-window masks to authored buildings');

  const caveSource = read('docs/js/cavern-entrance-light.js');
  const caveWindow = {};
  vm.runInNewContext(caveSource, { window: caveWindow }, { filename: 'cavern-entrance-light.js' });
  const { mouthBounds, exitPlan } = caveWindow.CavernEntranceLight.__test;
  const exitLocale = JSON.parse(read('docs/config/locales/locale_cavern_exit.json'));
  assert(exitLocale.placement.runtimeBound && exitLocale.placement.terrainNeutral);
  assert.equal(exitLocale.objects[0].key,'cave_small');
  assert(!/new THREE\.(SphereGeometry|PlaneGeometry)/.test(caveSource),'daylight is not solid geometry');
  assert.match(caveSource,/furniture\.createEmitterVisual\(scene,/);
  assert.match(caveSource,/type:'glowingSphere'/);
  for (const [side,x,z] of [['south',4.5,10],['north',4.5,7],['east',6,8.5],['west',3,8.5]]) {
    const plan = exitPlan(new Set(['4,8']), {exits:[{tiles:[[4,8]],side}],floor:[[4,8]]},()=>.2);
    assert(plan && plan.x===x && plan.z===z && plan.depth===2 && plan.width===1);
  }
  assert.equal(exitPlan(new Set(['4,8']),{exits:[{tiles:[[4,8]],targetMap:'map_i_other'}]},()=>0),null);
  const lopsided = exitPlan(new Set(['4,8','5,8']),{exits:[{tiles:[[4,8],[5,8]]}],floor:[[4,8],[5,8]],mesh:{exteriorMouth:{
    side:'south',tiles:[[4,8],[5,8]],footprint:[[4,9],[5,9],[4,10],[5,10],[6,10],[7,10]]
  }}},()=>.2);
  assert(lopsided.x===5 && lopsided.z===10 && lopsided.footprint.length===4,'exit center follows the throat, not an off-axis recess extension');
  assert.equal(exitPlan(new Set(['4,8']),{exits:[{tiles:[[4,8]]}],floor:[[4,8]],mesh:{exteriorMouth:{side:'south',tiles:[[4,8]],footprint:[]}}},()=>0),null,'explicitly missing carve is not replaced by an invented visual recess');
  // The exterior den and interior cave must share the canonical full-size scale calculation.
  const denSource = read('docs/js/zone-den-totem-features.js');
  assert.match(denSource,/denFacadeScale\(w, h, templateSpan, visual\)/);
  assert.match(denSource,/WildernessMapGenerator\?\.generationTileScale/);
  const denWindow = {};
  vm.runInNewContext(denSource,{window:denWindow,console});
  const denTemplate=JSON.parse(read('docs/config/locales/locale_animal_den_entrance.json')).objects.find(o=>o.key==='cave_small');
  const density=require('../docs/js/wilderness-map-generator.js').generationTileScale;
  assert.equal(density,2);
  const glb=fs.readFileSync(path.join(root,'docs/assets/models/cave_small.glb'));
  const jsonLength=glb.readUInt32LE(12),model=JSON.parse(glb.toString('utf8',20,20+jsonLength));
  const prim=model.meshes[0].primitives[0],pa=model.accessors[prim.attributes.POSITION];
  const span=Math.max(pa.max[0]-pa.min[0],pa.max[2]-pa.min[2]);
  const actual=denWindow.ZoneDenTotemFeatures.denFacadeScale(denTemplate.w*density,denTemplate.h*density,span,denTemplate.visual);
  assert(Math.abs(actual[0]*(pa.max[0]-pa.min[0])-6)<1e-6,'full-size exported den GLB spans six final tiles');
  assert(Math.abs(actual[1]*(pa.max[1]-pa.min[1])-2.4267586)<1e-5,'den height matches real authored asset');
  assert(Math.abs(actual[2]*(pa.max[2]-pa.min[2])-5.5904773)<1e-5,'den depth matches real authored asset');
  // At the default height the centered mote must precede the actual GLB backing.
  const ia=model.accessors[prim.indices],pv=model.bufferViews[pa.bufferView],iv=model.bufferViews[ia.bufferView],binaryStart=28+jsonLength;
  const verts=Array.from({length:pa.count},(_,i)=>[0,1,2].map(k=>glb.readFloatLE(binaryStart+(pv.byteOffset||0)+(pa.byteOffset||0)+i*(pv.byteStride||12)+4*k)));
  const ix=Array.from({length:ia.count},(_,i)=>glb.readUInt16LE(binaryStart+(iv.byteOffset||0)+(ia.byteOffset||0)+2*i));
  const x=(pa.min[0]+pa.max[0])*.5,y=pa.min[1]+(1.15+.08)/actual[1];
  let front=-Infinity;
  for(let i=0;i<ix.length;i+=3){
    const [a,b,c]=[verts[ix[i]],verts[ix[i+1]],verts[ix[i+2]]];
    const d=(b[1]-c[1])*(a[0]-c[0])+(c[0]-b[0])*(a[1]-c[1]);
    if(d<=1e-8)continue;
    const u=((b[1]-c[1])*(x-c[0])+(c[0]-b[0])*(y-c[1]))/d;
    const v=((c[1]-a[1])*(x-c[0])+(a[0]-c[0])*(y-c[1]))/d,w=1-u-v;
    if(Math.min(u,v,w)>=-1e-6)front=Math.max(front,u*a[2]+v*b[2]+w*c[2]);
  }
  const backingDepth=.06+(pa.max[2]-front)*actual[2];
  assert(Number.isFinite(backingDepth)&&backingDepth>1,'center mote at one tile depth precedes actual GLB backing');
  assert.equal(exitLocale.objects[0].visual.scaleX,undefined,'exit must not override den scaling');
  assert.equal(exitLocale.objects[0].visual.scaleY,undefined);
  assert.equal(exitLocale.objects[0].visual.scaleZ,undefined);
  const tiles = new Set(['4,8','5,8']);
  const mapData = { exits: [{ tiles: [[4,8],[5,8]] }], mesh: { positions: [4,0.2,9,5,3,9,6,0.2,9] } };
  const mouth = mouthBounds(tiles, mapData, () => .2);
  assert(mouth.width > 2.3, 'the backing overlaps the rock at both edges');
  assert.equal(mouth.x, 5);
  assert(mouth.z > 9.2 && mouth.z < 9.4, 'mesh is recessed just into the carved nook, not at its far end');
  assert.equal(mouth.yaw, Math.PI);
  assert(mouth.height > 2.8, 'top follows the carved shell, including taller entrances');
  const facadePlan = exitPlan(tiles, mapData, () => .2);
  assert(facadePlan && !('facadeWidth' in facadePlan),'exit GLB no longer grows to fit the aperture');
  for (const [side,x,z,yaw] of [['north',4.5,7.72,0],['east',5.28,8.5,-Math.PI/2],['west',3.72,8.5,Math.PI/2]]) {
    const one = mouthBounds(new Set(['4,8']), {exits:[{tiles:[[4,8]],side}]}, () => 1.5);
    assert(Math.abs(one.x-x)<1e-9 && Math.abs(one.z-z)<1e-9);
    assert.equal(one.yaw,yaw);
    assert(one.y > 1.5,'floor height is respected');
  }
  // An indexed facet can cut across the nook without a single vertex near its plane.
  const angled = mouthBounds(tiles,{exits:[{tiles:[[4,8],[5,8]]}],mesh:{
    positions:[3.6,0,8,3.6,4,10.56,6.4,4,10.56,6.4,0,8],
    indices:[0,1,2,0,2,3],wallHeightScale:2
  }},()=>0);
  assert(angled.x-angled.width/2 < 3.6 && angled.x+angled.width/2 > 6.4, 'the backing overlaps diagonal wall/roof facets beyond both tile edges');
  assert(angled.y+angled.height/2 > 4, 'cross-section intersections honor the renderer wall height scale');
  assert(angled.y-angled.height/2 < 0, 'the backing overlaps the floor');
  const recarved=mouthBounds(tiles,{exits:[{tiles:[[4,8],[5,8]]}],floor:[[4,8],[5,8],[5,9]],mesh:{exteriorMouth:{tiles:[[4,8]],side:'south'}}},()=>0);
  assert(recarved.x+recarved.width/2<=5+1e-9,'one-tile recarve does not spill into the adjacent floor');
  assert.equal(mouthBounds(tiles,{exits:[{tiles:[[4,8]]}],floor:[[4,8],[4,9]],mesh:{exteriorMouth:{tiles:[],side:'south'}}},()=>0),null,'an interior-facing connector cannot become a daylight plane across a room');
  assert.equal(mouthBounds(tiles,{exits:[{tiles:[[4,8]],targetMap:'map_i_other_cave'}]},()=>0),null);
  assert.equal(mouthBounds(tiles,{exits:[{tiles:[[4,8]],requiresKeyItem:'secret'}]},()=>0),null);
  assert(!/CircleGeometry|new THREE\.PointLight/.test(caveSource),'old permanent floor glow and local light must be removed');
  assert.match(windowsSource,/registerCavernEntrance/);
  assert.match(overlaySource,/undergroundFog && window\.DaylightWindowRuntime\?\.getCavernEntrance\?\.\(activeScene\)\) drawWindowLightMasks/);
  assert.match(overlaySource,/else if \(!ruinTradition && window\.DaylightWindowRuntime\?\.getCavernEntrance\?\.\(activeScene\)\) drawWindowLightMasks/);
  console.log('overlay-only local lights + authored-building farmhouse lighting regression checks: PASS');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
