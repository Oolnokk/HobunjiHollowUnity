// Contract smoke tests for the live Harlyao ruin tradition composer.
// Run with: node scripts/test-ruin-lich-themes.js
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const themeSource = fs.readFileSync('docs/js/dev-random-ruin-lich-themes.js', 'utf8'); // Executed against minimal THREE/ruin mocks to exercise generation, update and teardown.
const ruinSource = fs.readFileSync('docs/js/dev-random-ruin-interior-map.js', 'utf8'); // Static checks preserve the seeded boss-theme handoff and Hronal-only lava setting.
const puzzlesSource = fs.readFileSync('docs/js/dev-random-ruin-simple-puzzles.js', 'utf8'); // Confirms non-Hronal ropes never create lava.
const fogSource = fs.readFileSync('docs/js/cloud-forest-fog.js', 'utf8'); // Confirms themed tint, light source and lantern rules are wired into the shared overlay.
const gameSource = fs.readFileSync('docs/game.js', 'utf8'); // Native player movement owns Tothal ice friction and its ordinary collision.
const bootstrapSource = fs.readFileSync('docs/js/dev-random-ruin-bootstrap.js', 'utf8'); // Ensures module is loaded after the composer runtime.
assert.match(ruinSource, /const theme = .*requestedSeed/, 'Ruin theme must remain stable across generation retries');
assert.match(ruinSource, /puzzleOptions\.lavaBasin = theme === 'hronal'/, 'Only Hronal generates lava basins');
assert.match(ruinSource, /getRuntimeContext:\(\)=>ruin\?\{[^}]*floorSet:ruin\.floorSet,floorScope:SCOPE,floorOrigin:\{x:entryPadX,z:entryPadZ\},tileScale:RUIN_TILE_SCALE,ceilingY:ruin\.ceilingY/, 'Composer must receive the authoritative walkable set, floor coordinates and ceiling');
assert.match(puzzlesSource, /state\?\.context\?\.theme !== 'hronal'\) return null/, 'Rope lava is Hronal-only');
assert.match(fogSource, /kanthic: Object\.freeze\(\{ opacity:Object\.freeze\(\[\.42,\.78,1\]\), h:260,s:0,v:0,overlay:1 \}\)/, 'Kanthic default retains its solid black outer ring and darkness');
assert.match(fogSource, /ruinTradition === 'tothal'\) return/, 'Tothal lantern illumination is disabled');
assert.match(fogSource, /const KANTHIC_LANTERN_RADIUS_SCALE = 2 \/ 2\.4;/, 'Kanthic default radius is 2 tiles');
assert.match(fogSource, /ruinLanternScale = carriedLanternRadiusScale\(currentArea, ruinTradition\)/, 'The shared feathered mask uses the central lantern radius policy');
{
  // Execute the production policy instead of pinning its previous inline ternary.
  const lightingWindow = { THREE: { Vector3: class {} }, WeatherFX: { init() {} } };
  vm.runInNewContext(fogSource, { window: lightingWindow, performance: { now: () => 0 }, console });
  const fog = lightingWindow.CloudForestFog;
  const scale = fog.__test.carriedLanternRadiusScale;
  const checkRadius = (area, tradition, expected) =>
    assert.ok(Math.abs(2.4 * scale(area, tradition) - expected) < 1e-10, area + ': ' + tradition + ' radius');
  checkRadius('map_i_dev_random_ruin', 'kanthic', 2);
  checkRadius('map_i_dev_random_ruin', 'hronal', 2.4);
  checkRadius('map_i_dev_random_ruin', 'tothal', 2.4); // Nominal radius only; the mask is still disabled above.
  checkRadius('map_i_dev_random_ruin', null, 2.4);
  checkRadius('map_i_town_mine_f_011', null, 2.2);
  checkRadius('map_i_town_mine_f_060', null, 2.2);
  checkRadius('map_i_town_mine_f_010', null, 2.4);
  checkRadius('map_i_town_mine_f_081', 'kanthic', 2);
  checkRadius('map_i_den_test', null, 2.4);
  assert.equal(fog.getKanthicLanternRadiusTiles(), 2, 'rope consumers retain the actual Kanthic radius');
}
assert.match(fogSource, /getKanthicLanternRadiusTiles:\(\)=>tuning\.lantern\.radiusTiles\*KANTHIC_LANTERN_RADIUS_SCALE,/, 'Kanthic exposes the same live radius to rope and ruin light consumers');
const lanternMaskSource = fogSource.slice(fogSource.indexOf('function drawLanternMasksCompat('), fogSource.indexOf('function ruinShadowPolygons(')); // Only the lantern path is forbidden from using a hard camera-centered clipping circle.
assert(lanternMaskSource.length > 0, 'Shared lantern-mask function is present');
assert.doesNotMatch(lanternMaskSource, /ctx\.clip\(/, 'No hard camera-centered lantern clipping circle may survive');
assert.match(fogSource, /function renderKanthicGlyphFrame\(/, 'Kanthic glyphs are composited with real world depth rather than triangle-shaped Canvas2D cutouts');
assert.match(fogSource, /KANTHIC_STANDARD_DARKNESS_ALPHA = 0\.95/, 'Kanthic darkness uses the shared underground ambient rendering pass');
assert.match(fogSource, /radiusTiles: 2\.4,/, 'default lantern tuning remains 2.4 tiles, or 2 in Kanthic');
assert.match(fogSource, /drawRuinTraditionLightMasks/, 'Ruin sources must be drawn through the central 2D overlay');
assert.match(bootstrapSource, /dev-random-ruin-lich-themes\.js/, 'Loader must include the theme composer');
const interiorSource=fs.readFileSync('docs/js/dev-random-ruin-interior-map.js','utf8'); // Ground height remains separate from the renderer's sinking height.
assert.match(interiorSource,/function getPlayerGroundSupportY\(\)/,'Ruin runtime exposes physics support independent of presentation');
assert.match(interiorSource,/function getGroundSupportYAt\(x, z\)/,'Boss projectile puddles sample sunken floor elevation');
assert.match(themeSource,/getPlayerGroundSupportY\?\.\(\)/,'Static plasm must not read its own sinking presentation as ground height');


class Vector {
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  setScalar(value) { return this.set(value, value, value); }
  applyAxisAngle() { return this; }
}
class Node {
  constructor() { this.children = []; this.position = new Vector(); this.rotation = new Vector(); this.scale = new Vector(); this.matrix = {}; this.visible = true; this.disposed=false; this.userData={}; this.layers={mask:1,enable(bit){this.mask|=1<<bit;}}; }
  add(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } }
  remove(node) { this.children = this.children.filter(child => child !== node); node.parent = null; }
  traverse(visitor) { visitor(this); for (const child of this.children) child.traverse(visitor); }
  updateMatrix() {}
  dispose() {this.disposed=true;}
}
class Geometry { constructor() {this.attributes={};this.indices=[];this.disposed=false;} rotateX(){return this;}rotateY(){return this;}rotateZ(){return this;}translate(){return this;}setAttribute(key,value){this.attributes[key]=value;return this;}getAttribute(key){return this.attributes[key];}setIndex(indices){this.indices=indices;return this;}dispose(){this.disposed=true;} }
class Material { constructor(options) { Object.assign(this, options); } clone() { return new Material(this); } dispose() {} }
class Mesh extends Node { constructor(geometry, material) { super(); this.isMesh = true; this.geometry = geometry; this.material = material; } }
class Instances extends Mesh { constructor(geometry, material, count) { super(geometry, material); this.count = count; this.instanceMatrix = {}; this.isInstancedMesh=true; this.matrixWrites=0; } setMatrixAt(){this.matrixWrites++;} }
const THREE = {
  Group:Node, Object3D:Node, Vector3:Vector, Mesh, InstancedMesh:Instances,
  PlaneGeometry:Geometry, ConeGeometry:Geometry, TetrahedronGeometry:Geometry, BoxGeometry:Geometry, CylinderGeometry:Geometry,
  BufferGeometry:Geometry,Float32BufferAttribute:class {constructor(array,itemSize){this.array=array;this.itemSize=itemSize;this.count=array.length/itemSize;}getX(i){return this.array[i*this.itemSize];}getY(i){return this.array[i*this.itemSize+1];}getZ(i){return this.array[i*this.itemSize+2];}},
  MeshBasicMaterial:Material, DoubleSide:2, RepeatWrapping:1,
  TextureLoader:class { load(url, done) { const texture = {url,dispose(){}}; done?.(texture); return texture; } },
}; // Lightweight renderer stand-ins preserve creation, instance batching and cleanup code paths.

function setup(theme, playerX = 3.1, playerZ = 3.1, options = {}) {
  let composer = null; // Registered composer is the subject of each isolated runtime test.
  let impactCount = 0; // Tracks shared collision impact calls when an ice slide is obstructed.
  let afflictionCount = 0; // Confirms area hazards affect the same ResourceSystem as normal combat.
  let footprint = null; // Captures a Hronal column's live collision enabled gate.
  const damageEvents=[]; // Captures canonical direct-damage and outward-knockback arguments.
  const audioEvents=[]; // Verifies release plays the existing rock sample at double speed/pitch.
  const mappedPatches=[]; // Verify connected nine-slice remapping occurs whenever a puddle's grid changes.
  const presentationHeights=[]; // Detect hazards stealing rope/bridge presentation height.
  const player = {x:playerX * 64, y:playerZ * 64, health:100, facing:3};
  const window = {
    THREE, PersistentGroundFire:options.fireSources?{plasmFireSources:options.fireSources}:null,
    DevRandomRuinSimplePuzzles:{registerComposer(next) { composer = next; },respawnAtCheckpoint:options.respawnAtCheckpoint},
    DevRandomRuinTileOccupancy:{
      solidAt:() => false, refresh() {}, clearSolids() {},
      addSolidBox(_id, box, enabled) { footprint = {box,enabled}; },
    },
    KnockbackCollisionImpact:{resolveStrength() { impactCount++; }},
    ResourceSystem:{addAffliction() { afflictionCount++; }, spendFooting() { afflictionCount++; }},
    DevRandomRuin:{syncPlayerPresentationHeight(y) {presentationHeights.push(y);},setPresentationSink(d) {presentationHeights.push(-d);}},
    DevRandomRuinSanctum:{getState:()=>options.arena ? {layout:{arena:options.arena}} : null}, // Only the boss-emitter tests opt into a real sanctum boundary.
    AudioSystem:{gameAudioConfig:() => ({sfxVolume:1})},
    CloudForestFog:{getKanthicLanternRadiusTiles:()=>options.lanternRadius??.9}, // Fixed fixture radius; cap stress tests may override visibility independently of production tuning.
    HobunjiSurfaceStretchUV:{
      mapGeometry(geo,settings){
        // The real nine-slice mapper is independently covered by
        // scripts/test-surface-stretch-uv.js. Here check that the
        // compositor passes ONE connected mesh's positions through it
        // on each grid edit rather than tiling the source PNG per tile.
        const p=geo.getAttribute('position');
        const bounds={minX:Infinity,maxX:-Infinity,minZ:Infinity,maxZ:-Infinity};
        for(let i=0;i<p.count;i++){
          bounds.minX=Math.min(bounds.minX,p.getX(i));bounds.maxX=Math.max(bounds.maxX,p.getX(i));
          bounds.minZ=Math.min(bounds.minZ,p.getZ(i));bounds.maxZ=Math.max(bounds.maxZ,p.getZ(i));
        }
        const uv=[];
        for(let i=0;i<p.count;i++)uv.push(
          (p.getX(i)-bounds.minX)/Math.max(1,bounds.maxX-bounds.minX),
          (p.getZ(i)-bounds.minZ)/Math.max(1,bounds.maxZ-bounds.minZ));
        geo.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
        mappedPatches.push({geo,settings});
        return geo;
      },
    },
  }; // Gameplay APIs stubbed at the contract boundaries, not duplicated in the tests.
  const document = {getElementById:() => null}; // The mobile diagnostics path intentionally handles a missing badge.
  const Audio = class {constructor(url){this.url=url;this.playbackRate=1;}play(){audioEvents.push({url:this.url,rate:this.playbackRate});return Promise.resolve();}};
  vm.runInNewContext(require('fs').readFileSync('docs/js/planar-surfaces.js','utf8'),{window}); // Shared ice/icicle builders.
  vm.runInNewContext(themeSource, {window, document, Audio, console}, {filename:'dev-random-ruin-lich-themes.js'});
  const floorSet = new Set();
  for(let x=2;x<(options.maxX||12);x++)for(let z=2;z<12;z++)floorSet.add(x+','+z);
  const context = {
    theme, spawn:options.spawn, seed:123, root:new Node(), ceilingY:3, floorSet,
    meta:{floorSurfaceY:0,wallHeight:3,rooms:options.rooms||[{id:'test',col:0,row:0,w:10,h:10}]},
  };
  const kit = {
    deps:{getActiveCamera:()=>options.camera,damagePlayer:(...args)=>damageEvents.push(args),damageCreature:(...args)=>damageEvents.push(args),TILE:64,player,hostileObjects:new Set(),playerMesh:{position:{y:0},userData:{portraitModelHeight:1.8}},handlePlayerDeath() {}},
    root:new Node(),state:{context,checkpoints:options.checkpoints},group(){return this.root;},sampleSupport(){return {y:0};},
    roomBounds(_meta,room){return room.bounds||{minX:2,maxX:12,minZ:2,maxZ:12};},makeBasic(){return new Material({color:0x777777});},
  }; // The 10×10 fixture plus shared floorSet verifies the entire room is iced.
  composer.buildRooms(kit, context);
  const api = window.DevRandomRuinLichThemes;
  const tick = (frames, seconds = .25) => {for (let index = 0; index < frames; index++) composer.update(kit, index * seconds * 1000, seconds);};
  return {api,kit,context,composer,player,tick,damageEvents,get impactCount(){return impactCount;},get afflictionCount(){return afflictionCount;},get footprint(){return footprint;}, audioEvents,mappedPatches,presentationHeights};
}

// Both isolated death fixtures execute the real checkpoint and rope helpers.
// Mock only the physical floor and visual boundary, not checkpoint validation.
function checkpointRecovery(env) {
  const slice=(first,next)=>{
    const start=puzzlesSource.indexOf('  function '+first+'(');
    const end=puzzlesSource.indexOf('  function '+next+'(',start+1);
    assert(start>=0&&end>start,'checkpoint runtime helper '+first+' is present');
    return puzzlesSource.slice(start,end);
  };
  const state=env.state;
  state.ropes??=[]; // The lich fixture has no ropes unless explicitly supplied.
  state.ropeChains??=[];
  const point=state.checkpoints.active.point;
  const core=require('../docs/js/rope-core.js');
  const source=slice('insideRopeChain','crossedRopeChainDeathPlane')+
    slice('safeCheckpointPoint','activateCheckpoint')+
    slice('restoreRopeGeometry','resetDepartedRopes')+
    slice('respawnAtCheckpoint','buildCheckpoints');
  return vm.runInNewContext(source+'\nrespawnAtCheckpoint;',{
    DS:{sampleSupport(x,z,{minY,maxY}){
      return Math.abs(x-point.x)<.01&&Math.abs(z-point.z)<.01&&point.y>=minY&&point.y<=maxY?{y:point.y}:null;
    }},
    ROPE_COLLISION_RADIUS:core.COLLISION_RADIUS,ropeBlockedAt:()=>false,
    updateRopeVisual:rope=>(rope.bob=core.bobAt(rope)), // Actual pendulum geometry without WebGL.
    ...env,
  });
}

// Execute the actual shard owner with renderer stand-ins: retire, reuse, and cap a burst style.
{
  const start=themeSource.indexOf('  const MAX_RETIRED_SHARDS_PER_STYLE=');
  const end=themeSource.indexOf('  function findMixedPillarRooms(',start);
  assert(start>=0&&end>start,'the lich effect pool owner is present');
  const shardWorld={group:new Node(),bursts:[],dummy:new Node()};
  const fx=vm.runInNewContext('let world=shardWorld;\n'+themeSource.slice(start,end)+
    '\n({emitShards,updateBursts,disposeShardBurst})',{THREE,shardWorld});
  fx.emitShards(1,2,3,0x726359,3.1,24);
  const first=shardWorld.bursts[0];
  assert.equal(first.mesh.count,24,'one instanced draw owns a full shard spray');
  assert.equal(first.mesh.matrixWrites,24,'new shards receive initial matrices before the first render tick');
  for(let frame=0;frame<14;frame++)fx.updateBursts(.1);
  assert.equal(shardWorld.bursts.length,0,'an expired shard burst leaves the rendered scene');
  assert.equal(shardWorld.shardPool.get(first.key).length,1,'retired shard buffers are retained for reuse');
  const writesBeforeReuse=first.mesh.matrixWrites;
  fx.emitShards(4,5,6,0x726359,3.1,24);
  assert.equal(first.mesh.matrixWrites,writesBeforeReuse+24,
    'recycled shards are all rewritten immediately instead of showing the previous explosion positions');
  assert.strictEqual(shardWorld.bursts[0].mesh,first.mesh,'the next burst reuses the same GPU instance buffer');
  assert.equal(shardWorld.shardPoolHits,1,'mobile diagnostics count one actual effect reuse');
  for(let frame=0;frame<14;frame++)fx.updateBursts(.1);
  for(let i=0;i<5;i++)fx.emitShards(i,0,i,0x726359,3.1,24);
  const five=shardWorld.bursts.map(burst=>burst.mesh);
  for(let frame=0;frame<14;frame++)fx.updateBursts(.1);
  assert.equal(shardWorld.shardPool.get(first.key).length,4,'retired per-style bursts have a bounded pool');
  assert.equal(five.filter(mesh=>mesh.geometry.disposed).length,1,
    'excess retired geometry is released rather than retained forever');
}

function assertPlasmSeams(t) {
  t.kit.root.traverse(mesh=>{
    if(!mesh.name?.startsWith('kanthic_plasm_connected_room_'))return;
    const vertices=new Map(),p=mesh.geometry.getAttribute('position'),uv=mesh.geometry.getAttribute('uv'); // Compare both copies of every joined vertex, including concave corners.
    for(let i=0;i<p.count;i++){
      const key=p.getX(i).toFixed(5)+','+p.getZ(i).toFixed(5); // Float-safe world-coordinate key across adjoining tile lattices.
      const value=[p.getY(i),uv.getX(i),uv.getY(i)],previous=vertices.get(key); // Matching positions must share height and continuous UVs.
      if(previous)assert.ok(value.every((n,index)=>Math.abs(n-previous[index])<.00001),
        'No cracks or UV seams at '+key+': '+previous+' vs '+value);
      vertices.set(key,value);
    }
  });
}

{
  const t=setup('kanthic');
  const initial=t.api.snapshot().plasmTiles;
  const mesh=()=>{let out=null;t.kit.root.traverse(obj=>{if(obj.name?.startsWith('kanthic_plasm_connected_room_'))out=obj;});return out;};
  const original=mesh(),geometry=original.geometry,patches=t.mappedPatches.length;
  const seed=new Set();
  for(let z=2;z<12;z++)for(let x=2;x<12;x++)if(t.api.isPlasmAt(x+.5,z+.5))seed.add(x+','+z);
  t.player.x=11.4*64;t.player.y=11.4*64;
  t.tick(400,.25); // A long idle/gameplay interval may NEVER grow or erase a single tile.
  assert.equal(t.api.snapshot().plasmTiles,initial,'Static hazard occupancy cannot change over time');
  assert.equal(mesh(),original,'No scene mesh replacement on gameplay ticks');
  assert.equal(original.geometry,geometry,'The GPU surface stays resident until teardown');
  assert.equal(t.mappedPatches.length,patches,'No runtime nine-slice remapping or geometry uploads');
  t.composer.onPlayerDeath(t.kit);
  assert.equal(t.api.snapshot().plasmTiles,initial,'Even death leaves stationary patches untouched');
  for(let z=2;z<12;z++)for(let x=2;x<12;x++)assert.equal(t.api.isPlasmAt(x+.5,z+.5),seed.has(x+','+z));
  assertPlasmSeams(t);
  const rope={anchor:{x:4,y:4,z:4},length:1.65,restLength:3,yaw:1,restYaw:0,angle:.2,launchAngle:.1,omega:.5,attached:true,braking:true};
  const recovery={checkpoints:{active:{point:{x:3,y:0,z:3}},respawnCount:0},context:t.context,kit:t.kit,ropes:[rope],activeRope:rope};
  const respawn=checkpointRecovery({
    inRuin:()=>true,state:recovery,deps:t.kit.deps,composers:[t.composer],MAP_ID:'map_i_dev_random_ruin',
    restorePlayerScene(){},clearPlayerAfflictions(){},setPlayerWorld(){},restoreRopeEquipment(){},
    clonePoint:p=>({...p}),CHECKPOINT_INVULN_MS:1000,performance:{now:()=>100},console,window:{},
  });
  t.player.maxHealth=100;t.player.health=0;
  assert.equal(respawn('combat'),true);
  assert.equal(t.player.health,50,'Checkpoint still restores health synchronously');
  assert.equal(recovery.activeRope,null,'Combat death releases active rope ownership');
  assert.equal(rope.length,3,'Combat death restores original rope length');
  assert.equal(rope.yaw,0,'Combat death restores original rope yaw');
  assert.equal(rope.angle,.1,'Combat death restores original rope angle');
  assert.equal(rope.omega,0,'Combat death clears rope momentum');
  assert.equal(rope.attached,false,'Combat death detaches rider');
  assert.deepEqual(rope.bob,rope.lastSafeBob,'Death updates the rope collision origin');
  assert.equal(mesh(),original,'Respawn never reconstructs stationary plasm');
  const [x,z]=[...seed][0].split(',').map(Number);
  t.player.x=(x+.5)*64;t.player.y=(z+.5)*64;
  t.kit.ownsPlayerMotion=()=>true;t.tick(16,.25);
  assert.equal(t.player.health,50,'Ropes and traversal protect from static plasm');
  t.kit.ownsPlayerMotion=()=>false;t.kit.deps.playerMesh.position.y=3;t.kit.sampleSupport=()=>({y:3});
  t.tick(16,.25);
  assert.equal(t.player.health,50,'A bridge above the original plasm is safe');
  t.kit.deps.playerMesh.position.y=0;t.tick(13,.25);
  assert.equal(t.player.health,0,'Sustained contact at floor level still causes sinking death');
  assert.ok(t.presentationHeights.some(v=>v<0),'The plasm sink is published as a separate immersion offset (shaft platforms overwrite stand heights every frame)');
  t.composer.clear();
}

{
  const t = setup('hronal');
  const before = t.api.snapshot();
  assert.equal(before.theme, 'hronal');
  assert.equal(before.iceTiles, 0);
  assert.equal(before.plasmTiles, 0);
  assert.ok(before.lightSources > 0);
  assert.equal(before.totalPillars, 1);
  assert.equal(typeof t.footprint.enabled, 'function', 'Pillar collision must be tied to its intact phase');
  assert.equal(t.footprint.enabled(), true);
  t.tick(16);
  assert.equal(t.api.snapshot().burstPillars, 1, 'Three one-second pulses must precede a pillar blast');
  assert.equal(t.footprint.enabled(), false, 'Destroyed pillar no longer collides');
  assert.ok(t.afflictionCount > 0, 'Hronal fire and Footing pressure hit nearby actors');
  t.composer.clear();
  assert.equal(t.api.snapshot().active, false, 'Reroll/leave tears down the theme');
}
{
  const t = setup('tothal');
  const before = t.api.snapshot();
  assert.equal(before.theme, 'tothal');
  assert.equal(before.iceTiles, t.context.floorSet.size, 'Every walkable Tothal floor cell is icy, with no random clear tiles');
  for(const key of t.context.floorSet){
    const [x,z]=key.split(',').map(Number);
    assert.equal(t.api.isIceAt(x+.5,z+.5),true,'The same floor tiles drive ice physics and surface render: '+key);
  }
  assert.equal(t.api.isIceAt(12.5,6.5),false,'Outside the generated floor, normal traction resumes');
  const physics=t.api.movementPhysicsAt(6.5,6.5);
  assert.ok(physics?.retention20Hz>.85&&physics.retention20Hz<1,'Tothal ice preserves momentum between frames');
  assert.ok(physics?.accelerationFactor<.5&&physics.turningFactor<.5,'Ice uses weak traction for acceleration and steering');
  assert.equal(t.api.movementPhysicsAt(12.5,6.5),null,'Normal ground must not inherit ice physics');
  assert.ok(before.icicles >= 5,'Evenly distributed Tothal clusters must be more numerous than the old sparse icicles');
  assert.ok(before.lightSources > 0);
  assert.equal(before.totalPillars, 0);
  assert.equal(before.plasmTiles, 0);
  const target = [];
  t.kit.root.traverse(mesh => { if (mesh.name === 'tothal_falling_icicle') target.push(mesh); });
  assert.ok(target.length>=5,'Every 3x3 clear room cell should produce a cluster with just one draw call');
  for(const mesh of target){
    assert.equal(mesh.layers.mask,3,'Room icicle retains world and outline layers');
    const attr=mesh.geometry.attributes.position;
    assert.ok(attr.count>=5*7*3,'Icicle meshes must contain several needles, batched in one mesh');
    const verts=attr.array;
    const triangles=verts.length/9;
    // Each seven-triangle needle has a common top ring and tip. Signed volume about its top center must be positive.
    for(let start=0;start<verts.length;start+=63){
      const center=[0,0,0];for(let i=start;i<start+63;i+=9)for(let axis=0;axis<3;axis++)center[axis]+=verts[i+axis]/7;
      let volume=0;
      for(let i=start;i<start+63;i+=9){const a=verts.slice(i,i+3).map((v,j)=>v-center[j]),b=verts.slice(i+3,i+6).map((v,j)=>v-center[j]),d=verts.slice(i+6,i+9).map((v,j)=>v-center[j]);volume+=a[0]*(b[1]*d[2]-b[2]*d[1])+a[1]*(b[2]*d[0]-b[0]*d[2])+a[2]*(b[0]*d[1]-b[1]*d[0]);}
      assert(volume>0,'Falling icicle must face outward');
    }
    assert.ok(triangles>=35,'Each cluster contains at least five irregular cone needles');
  }
  const caps=[];
  t.kit.root.traverse(mesh=>{if(mesh.name?.startsWith('tothal_ice_sheen_edge_'))caps.push(mesh);});
  assert.ok(caps.length>1,'Connected ice and exposed outer edges must use shared curved-cap variants');
  const curved=caps.some(mesh=>mesh.geometry.attributes.position.array.some((v,i,arr)=>
    i%3===1 && v>0 && v<.025)); // Smooth falling shoulder vertices around snow-like edges.
  assert.ok(curved,'Ice caps need intermediate-height bevels, not flat square tiles');
  t.player.x = target[0].position.x * 64;
  t.player.y = target[0].position.z * 64;
  t.tick(20, .25);
  assert.ok(t.api.snapshot().fallenIcicles >= 1, 'Icicles triggered by a passing actor eventually shatter');
  assert.ok(t.afflictionCount > 0, 'Shatter damage uses ordinary status and Footing APIs');
  assert.ok(t.damageEvents.some(args=>args[0]===18&&args[3]===220),'Icicles route 18 direct damage and outward knockback through canonical damagePlayer');
  assert.ok(t.audioEvents.some(event=>event.rate===2&&event.url.includes('sfx_break_rock')),'Icicles drop with the break-rock sample at double pitch and speed');
  assert.ok(t.audioEvents.some(event=>event.rate===1&&event.url.includes('sfx_break_rock')),'If WebAudio is unavailable, impact keeps the original-length break-rock sound');
  assert.match(themeSource,/pitchRockWithoutSpeedChange\(decoded,audioContext,1\.5\)/,'Supported WebAudio uses an offline 1.5x pitch transform at the original duration');
  t.composer.clear();
  assert.equal(t.api.snapshot().active, false);
}
{
  const arena={minX:2,maxX:12,minZ:2,maxZ:12}; // Boss-only chamber bounds cannot be inferred from ordinary Tothal rooms.
  const t=setup('tothal',3,3,{arena});
  const boss={isSpecialLich:true,lichType:'tothal',health:100}; // Actual special-boss identity is mandatory to arm the emitter.
  const target={x:4*64,y:4*64,health:100}; // Selected target is expressed in the native pixel-space combat coordinates.
  assert.equal(t.api.triggerBossBlizzard(boss),0,'No icicles fall before Nanahi acquires a tracked target');
  assert.equal(t.api.trackBossBlizzard(boss,target,.016),true);
  assert.equal(t.api.snapshot().bossIcicleEmitter.x,4);
  assert.equal(t.api.triggerBossBlizzard(boss),1,'One boss release creates exactly one falling icicle');
  const bossMeshes=[];
  t.kit.root.traverse(node=>{if(node.name==='tothal_boss_falling_icicle')bossMeshes.push(node);});
  assert.equal(bossMeshes.length,1,'A trigger never builds the old 32-icicle room barrage');
  assert.equal(bossMeshes[0].layers.mask,3,'Boss icicle uses the same depth outline layer');
  assert.equal(bossMeshes[0].geometry.attributes.position.count,7*3,'One drop has a single seven-triangle needle, not a batched cluster');
  assert.equal(bossMeshes[0].position.x,4,'The first icicle starts above Nanahi’s target');
  target.x=9*64;target.y=8*64;
  t.api.trackBossBlizzard(boss,target,.1);
  const pursuing=t.api.snapshot().bossIcicleEmitter;
  assert.ok(pursuing.x>4 && pursuing.x<5 && pursuing.z>4 && pursuing.z<5,'One spawn point moves toward a changing target at a bounded speed');
  assert.equal(t.api.triggerBossBlizzard(boss),1,'The next interval emits only one more icicle at the moved origin');
  const followup=[];
  t.kit.root.traverse(node=>{if(node.name==='tothal_boss_falling_icicle')followup.push(node);});
  assert.equal(followup.length,2);
  assert.equal(followup[0].position.x,4,'Previously released icicles must not home after being dropped');
  assert.equal(followup[1].position.x,pursuing.x,'Later icicles use the current tracked position');
  assert.equal(t.api.snapshot().activeBossIcicles,2);
  assert.equal(followup[1].geometry.attributes.position.count,7*3,'Later drops also remain single needles');
  // A full encounter reset must detach every boss-only icicle while leaving seeded room hazards untouched.
  const ordinaryBefore=t.api.snapshot().icicles-2;
  t.api.resetBossHazards(boss);
  assert.equal(t.api.snapshot().bossIcicleEmitter,null,'Retiring Nanahi removes the moving icicle origin');
  assert.equal(t.api.snapshot().activeBossIcicles,0,'No temporary boss icicles survive a sanctum reset');
  assert.equal(t.api.snapshot().icicles,ordinaryBefore,'Seeded room icicles are not reset by the boss-specific cleanup');
  assert.equal(followup[0].parent,null,'Already released boss needles are detached on retreat');
  assert.equal(followup[1].parent,null,'Every in-flight boss needle is detached on retreat');
  assert.equal(t.api.triggerBossBlizzard(boss),0,'A retired Nanahi emitter cannot release another needle');

  t.tick(30,.25);
  assert.equal(t.api.snapshot().activeBossIcicles,0,'Completed boss icicles are removed without keeping invisible mesh instances');
  assert.equal(followup[0].parent,null,'Shared-geometry icicle cleanup detaches the first temporary mesh');
  t.api.stopBossBlizzard(boss);
  assert.equal(t.api.triggerBossBlizzard(boss),0,'A stopped kneeling attack cannot emit without a new tracked target');
  const bossShape=followup[0].geometry; // Verify the reusable boss-only geometry is disposed on ruin exit.
  t.composer.clear();
  assert.equal(bossShape.disposed,true,'Ruin teardown releases shared single-icicle geometry');
  assert.equal(t.api.snapshot().active,false,'Exiting the ruin destroys the tracker and its drop state');
}
{
  const t=setup('tothal'); // Ordinary Tothal rooms have no boss arena.
  const boss={isSpecialLich:true,lichType:'tothal'};
  assert.equal(t.api.trackBossBlizzard(boss,{x:4*64,y:4*64},.1),false,'No sanctum means no boss-wide icicle attack');
  assert.equal(t.api.triggerBossBlizzard(boss),0);
  t.composer.clear();
}
{
  const t = setup('kanthic');
  const initial=t.api.snapshot().plasmTiles;
  assert.ok([4,9,16].includes(initial),'A clear Kanthic room must start with a contiguous 2x2, 3x3 or 4x4 puddle');
  const seed=[];
  for(let z=2;z<12;z++)for(let x=2;x<12;x++)if(t.api.isPlasmAt(x+.5,z+.5))seed.push({x,z});
  assert.equal(seed.length,initial,'Plasm tile query must reflect exact render and physics footprint');
  const minX=Math.min(...seed.map(p=>p.x)),maxX=Math.max(...seed.map(p=>p.x));
  const minZ=Math.min(...seed.map(p=>p.z)),maxZ=Math.max(...seed.map(p=>p.z));
  assert.equal((maxX-minX+1)*(maxZ-minZ+1),initial,'Seed is a solid square, not a scattered set of puddles');
  const caps=[];
  t.kit.root.traverse(mesh=>{if(mesh.name?.startsWith('kanthic_plasm_connected_room_'))caps.push(mesh);});
  assert.equal(caps.length,1,'A contiguous room puddle uses one continuous textured surface');
  const initialSurface=caps[0],initialGeometry=initialSurface.geometry;
  assert.equal(initialSurface.userData.plasmUvMapping,'edge-preserving-nine-slice','Plasm must use the existing snow nine-slice mapping API');
  assert.equal(t.mappedPatches.length,1,'Initial seeded cluster must be UV-mapped once');
  assert.equal(t.mappedPatches[0].settings.angleToleranceDeg,89,'Shared snow mapper must preserve curved lip + top as one surface');
  // A 2x2–4x4 blob must have NO lip where two cells meet, one UV domain
  // across that shared edge, and a visibly tapered lip at its exterior.
  const surfacePosition=initialGeometry.getAttribute('position');
  const surfaceUv=initialGeometry.getAttribute('uv');
  const minCellX=Math.min(...seed.map(p=>p.x));
  const minCellZ=Math.min(...seed.map(p=>p.z));
  const samples=(targetX,targetZ)=>Array.from({length:surfacePosition.count},(_,i)=>i)
    .filter(i=>Math.abs(surfacePosition.getX(i)-targetX)<.00001&&
               Math.abs(surfacePosition.getZ(i)-targetZ)<.00001)
    .map(i=>({y:surfacePosition.getY(i),u:surfaceUv.getX(i),v:surfaceUv.getY(i)}));
  const joined=samples(minCellX+1,minCellZ+.22);
  assert.ok(joined.length>=2,'Adjoining plasm cells retain identical shared-edge vertices');
  assert.ok(joined.every(p=>Math.abs(p.y-.226)<.00001),
    'Internal plasm tile borders must remain at full cap height, never curve downward');
  assert.ok(joined.every(p=>Math.abs(p.u-joined[0].u)<.00001&&Math.abs(p.v-joined[0].v)<.00001),
    'Shared sides use matching UVs, not a restarted per-tile texture');
  const outer=samples(minCellX,minCellZ+.22);
  assert.ok(outer.length&&outer.every(p=>Math.abs(p.y-.006)<.00001),
    'Only the outside edge of the entire puddle falls to ground level');
  const tapered=samples(minCellX+.11,minCellZ+.22);
  assert.ok(tapered.some(p=>p.y>.03&&p.y<.20),
    'An exposed outer edge must have intermediate-height curved vertices');
  assert.ok(t.mappedPatches[0].settings.edgeSourceFraction===.32,
    'Nine-slice mapper protects the image border, as snow does');

  assert.equal(t.api.snapshot().lightSources, 0, 'Kanthic relies on lantern alone');
  // The lantern does not delete static tiles; remaining in this room should not mutate any geometry.
  const far=[11.5,11.5];
  t.player.x=far[0]*64;t.player.y=far[1]*64;
  t.tick(120,.25);
  assert.equal(t.api.snapshot().plasmTiles,initial,'Patch stays static for thirty seconds');
  assert.equal(initialGeometry.disposed,false,'Stable geometry stays GPU-resident until dungeon teardown');
  assert.equal(t.mappedPatches.length,1,'Connected surface is mapped exactly once per run');
  t.composer.clear();
  assert.equal(t.api.snapshot().active,false,'Leaving the entire dungeon releases all patches');
  t.composer.clear();
}
{
  // Changing rooms, waiting and dying cannot alter the initial footprints.
  const rooms=[
    {id:'west',bounds:{minX:2,maxX:12,minZ:2,maxZ:12}},
    {id:'east',bounds:{minX:12,maxX:22,minZ:2,maxZ:12}},
  ];
  const t=setup('kanthic',3,3,{rooms,maxX:22});
  const initial=new Set();
  for(let z=2;z<12;z++)for(let x=2;x<22;x++)if(t.api.isPlasmAt(x+.5,z+.5))initial.add(x+','+z);
  const before=t.api.snapshot();
  assert.ok(before.plasmTiles>=8&&before.plasmTiles<=32,'Each clear chamber seeds one finite 2x2–4x4 patch');
  assert.equal(before.plasmGrowthMs,0,'Growth timer is disabled');
  assert.equal(before.plasmStatic,true,'Mobile diagnostics mark patches as static');
  const geometry=new Map();
  t.kit.root.traverse(mesh=>{if(mesh.name?.startsWith('kanthic_plasm_connected_room_'))geometry.set(mesh.name,mesh.geometry);});
  assert.equal(geometry.size,2,'Each room retains a single connected static mesh');
  t.player.x=15*64;t.player.y=10*64;t.tick(100,.25);
  t.player.x=3*64;t.player.y=10*64;t.tick(100,.25);
  t.composer.onPlayerDeath(t.kit);
  assert.equal(t.api.snapshot().plasmTiles,initial.size,'No room changes across transitions/death');
  for(let z=2;z<12;z++)for(let x=2;x<22;x++)assert.equal(t.api.isPlasmAt(x+.5,z+.5),initial.has(x+','+z));
  t.kit.root.traverse(mesh=>{if(geometry.has(mesh.name))assert.equal(mesh.geometry,geometry.get(mesh.name),'No GPU geometry replacement on transitions');});
  t.composer.clear();
}
{
  const t=setup('tothal');
  // Extract and execute the actual native velocity block, rather than a
  // parallel imitation of ice logic. This catches broken integration when
  // the game replaces player.vx/vy after the hazard composer runs.
  const start=gameSource.indexOf('        const icePhysics = currentArea ===');
  const end=gameSource.indexOf('        // ── Axis-separated collision',start);
  assert.ok(start>0&&end>start,'Tothal traction must live before game.js native collision handling');
  const native=gameSource.slice(start,end);
  assert.match(native,/DevRandomRuinLichThemes\?\.movementPhysicsAt/,
    'Native game movement must consume the Tothal physics API');
  assert.doesNotMatch(themeSource,/function updateIceMotion\(/,
    'The old after-the-fact ice slide must no longer move the player');
  const move=new Function('window','player','currentArea','TILE','inputStrength','ix','iy',
    'targetSpeed','dt','ACCEL','TURN_ACCEL','DECEL','footingSpeedMul',native+
    '\nreturn {vx:player.vx,vy:player.vy};');
  const window={DevRandomRuinLichThemes:t.api,FormatUtils:{
    clamp:(value,lo,hi)=>Math.max(lo,Math.min(hi,value))
  }};
  const step=(speed,ix,iy,dt,area='map_i_dev_random_ruin',x=6.5,z=6.5)=>{
    const player={x:x*64,y:z*64,vx:speed,vy:0};
    return move(window,player,area,64,Math.hypot(ix,iy),ix,iy,
      238,dt,980,1320,1850,1);
  };
  const icyStart=step(0,1,0,.05),ordinaryStart=step(0,1,0,.05,'farm');
  assert.ok(icyStart.vx>0&&icyStart.vx<ordinaryStart.vx,
    'Ice accelerates more slowly than normal ground while holding movement');
  const icyRelease=step(238,0,0,.05),ordinaryRelease=step(238,0,0,.05,'farm');
  assert.ok(icyRelease.vx>ordinaryRelease.vx+35,
    'Letting go preserves real velocity on ice instead of using a post-frame push');
  const icyReverse=step(238,-1,0,.05),ordinaryReverse=step(238,-1,0,.05,'farm');
  assert.ok(icyReverse.vx>ordinaryReverse.vx,
    'Changing direction has less traction on ice: existing momentum persists');
  const dried=step(238,0,0,.05,'map_i_dev_random_ruin',12.5,6.5);
  assert.equal(dried.vx,ordinaryRelease.vx,
    'Crossing off the icy floor restores the normal ground deceleration immediately');
  let sixty={x:6.5*64,y:6.5*64,vx:238,vy:0};
  for(let i=0;i<60;i++)move(window,sixty,'map_i_dev_random_ruin',64,0,0,0,238,
    1/60,980,1320,1850,1);
  let thirty={x:6.5*64,y:6.5*64,vx:238,vy:0};
  for(let i=0;i<30;i++)move(window,thirty,'map_i_dev_random_ruin',64,0,0,0,238,
    1/30,980,1320,1850,1);
  assert.ok(Math.abs(sixty.vx-thirty.vx)<.1,
    'Friction decay must be frame-rate-independent at 30 and 60 fps');
  t.composer.clear();
}
{
  const flames=[];
  const t=setup('kanthic',11.5,11.5,{fireSources:()=>flames});
  const lower=t.api.createPlasmPatch([{x:20,z:20,y:0},{x:21,z:20,y:0}],{ignoreClear:true,ttl:5});
  const upper=t.api.createPlasmPatch([{x:20,z:20,y:8}],{ignoreClear:true,ttl:5});
  assert(lower&&upper);
  flames.push({x:20.5,z:20.5,y:0,radius:.6}); // Precisely one tile, on the lower story.
  t.tick(1,.1);
  assert(!lower.contains(20.5,20.5,0));
  assert(lower.contains(21.5,20.5,0));
  assert(upper.contains(20.5,20.5,8),'fire cannot cleanse an identical tile on a higher floor');
  assert(lower.mesh.children.some(n=>n.name==='kanthic_plasm_seam_glow'),'partial timed cleanse preserves the animated seam');
  flames[0].radius=1.5;t.tick(1,.1);
  assert.equal(lower.isActive(),false,'last tile retires its timer and live handle');
  assert(upper.isActive());
  flames.length=0;
  const renewed=t.api.createPlasmPatch([{x:20,z:20,y:0}],{ignoreClear:true,ttl:5});
  assert(renewed?.isActive(),'new plasm can appear after fire is gone');
  t.composer.clear();
}
console.log('Harlyao ruin lich-theme tests passed: static Kanthic patches, cached surfaces, shared lantern darkness, Tothal friction and icicles, teardown.');

{
  const checkpoints={active:{point:{x:8.5,z:8.5}},doorways:[{axis:'x',x:6,z:7,width:2}]}; // Protect both inactive doorway landings and the current respawn.
  const t=setup('kanthic',3,3,{spawn:{x:3.5,z:3.5},checkpoints});
  const check=()=>{for(let z=2;z<12;z++)for(let x=2;x<12;x++){
    const safe=(Math.abs(x+.5-3.5)<=1.5&&Math.abs(z+.5-3.5)<=1.5)||(Math.abs(x+.5-8.5)<=1.5&&Math.abs(z+.5-8.5)<=1.5)||(Math.abs(x+.5-6)<=1.5&&Math.abs(z+.5-7)<=1.8);
    if(safe){assert.equal(t.api.isPlasmAt(x+.5,z+.5),false,'No static plasm on landing '+x+','+z);assert.equal(t.api.isProtectedPlasmAt(x+.5,z+.5),true,'Shared spell-plasm safety recognizes the same landing '+x+','+z);}
  }};
  check();t.tick(240,.25);check();t.composer.onPlayerDeath(t.kit);check();
  t.composer.clear();
}
{
  const camera={position:{x:0,y:1,z:0},getWorldDirection(out){out.set(1,0,0);}};
  const t=setup('kanthic',3,3,{camera});
  const first=t.api.snapshot().plasmTiles;
  t.tick(60,.25);
  assert.equal(t.api.snapshot().plasmTiles,first,'Looking at plasm cannot clear it');
  t.composer.clear();
}

{
  let recoveries=0;
  const t=setup('kanthic',3,3,{respawnAtCheckpoint(reason){
    assert.equal(reason,'kanthic-plasm');recoveries++;return true;
  }});
  let dry=null,seed=null;
  for(let z=3;z<10;z++)for(let x=3;x<10;x++){
    if(t.api.isPlasmAt(x+.5,z+.5))seed={x:x+.5,z:z+.5};
    else if(!dry)dry={x:x+.5,z:z+.5};
  }
  assert.ok(dry&&seed);
  const spell=t.api.createSpellPlasm(dry.x,dry.z);
  assert.ok(spell,'Lich deposit builds a real tile surface');
  assert.equal(t.api.isPlasmAt(dry.x,dry.z),true,'Spell footprint joins the canonical tile query');
  let staticMesh;
  t.kit.root.traverse(node=>{if(node.name?.endsWith('room_0'))staticMesh=node;});
  assert.equal(spell.mesh.material,staticMesh.material,'Spell and room plasm share the exact material');
  assert.equal(spell.mesh.userData.plasmUvMapping,staticMesh.userData.plasmUvMapping,'Same nine-slice mapping');
  t.player.x=seed.x*64;t.player.y=seed.z*64;t.tick(4);
  const before=t.api.snapshot().sinking;
  t.player.x=dry.x*64;t.player.y=dry.z*64;t.tick(1);
  assert.ok(t.api.snapshot().sinking>before,'Moving from seeded to dropped plasm preserves immersion');
  t.tick(8);
  assert.equal(recoveries,1,'Dropped plasm uses the tile hazard checkpoint recovery path');
  spell.dispose();spell.dispose();
  assert.equal(t.api.isPlasmAt(dry.x,dry.z),false,'Expiration removes spell collision');
  assert.equal(spell.mesh.geometry.disposed,true,'Expiration releases its owned geometry');
  assert.equal(staticMesh.geometry.disposed,false,'Expiration leaves room geometry intact');
  t.composer.clear();
}


{
  let recoveries=0; // Tracks the timed bomb puddle's fatal checkpoint recovery.
  const t=setup('kanthic',-20.5,-20.5,{respawnAtCheckpoint(reason){
    assert.equal(reason,'kanthic-plasm');recoveries++;return true;
  }});
  const puddle=t.api.createPlasmPuddle(-20.5,-20.5,{radius:1.1,ttl:5}); // Far from the fixed patch, so only the temporary hazard is contacted.
  assert.ok(puddle&&puddle.contains(-20.5,-20.5),'the bomb creates a real timed patch at the player');
  t.tick(5,.25); // 1.25 s: the player must still be able to escape.
  assert.equal(recoveries,0,'temporary Kanthic plasm allows a short but real reaction window');
  assert.ok(t.api.snapshot().sinking>.85,'temporary plasm sinks much faster than the permanent surface');
  t.tick(1,.25);
  assert.equal(recoveries,1,'temporary Kanthic plasm finishes its sink within 1.5 seconds');
  puddle.dispose();
  t.composer.clear();
}

{
  const t=setup('kanthic');
  let seed;
  for(let z=2;z<12&&!seed;z++)for(let x=2;x<12&&!seed;x++)if(t.api.isPlasmAt(x+.5,z+.5))seed={x:x+.5,z:z+.5};
  assert.equal(t.api.createSpellPlasm(seed.x,seed.z),null,'Casting on an existing room patch must not duplicate transparent surfaces');
  t.kit.sampleSupport=()=>({y:2});
  const upper=t.api.createSpellPlasm(seed.x,seed.z);
  assert.ok(upper,'A different support elevation accepts a distinct spell patch');
  t.kit.deps.playerMesh.position.y=2;
  t.player.x=seed.x*64;t.player.y=seed.z*64;t.tick(1);
  assert.ok(t.api.snapshot().sinking>0,'Elevated spell contact must not be masked by room plasm below');
  upper.dispose();t.composer.clear();
}

{
  let respawn; // The mounted hazard calls the real checkpoint recovery function below.
  const t=setup('kanthic',3.1,3.1,{respawnAtCheckpoint:reason=>respawn(reason)});
  const shaftSource=fs.readFileSync('docs/js/ruin-jump-shaft.js','utf8');
  const shaftWindow={DevRandomRuinLichThemes:t.api};
  vm.runInNewContext(shaftSource,{self:shaftWindow});
  const hub=require('../docs/js/shaft-hub.js').compose({
    theme:'kanthic',seed:5,floors:2,shaft:23,spacing:6,traversal:'jumpPlatforms',
  });
  const parent=new Node(); // Mounted platform art, separate from the theme's plasm meshes.
  const shaft=shaftWindow.RuinJumpShaft.mount(hub.jumpShaft,{
    THREE,parent,DynamicSurfaces:{registerSurface(){},clearScope(){}},
  });
  shaft.tick();
  assert.ok(shaft.getState().plasmSlabs>1,'The mounted shaft registers both the pit and platform plasm');
  for(const platform of shaft.columns.values()) {
    assert.deepEqual(platform.holder.children.map(child=>child.name),[platform.id+'-stone'],
      'Kanthic slabs must leave the oil and safe stepping tiles free of purple trim');
  }
  const platform=hub.jumpShaft.platforms.find(p=>p.kind==='plasm');
  const tile=platform.tiles[0];
  const bomb=t.api.createPlasmPuddle(-20.5,-20.5);
  const oilMeshes=[]; // Compare actual mounted surfaces with the temporary bomb puddle.
  t.kit.root.traverse(mesh=>{if(mesh.name==='kanthic_plasm_connected_room_tiles')oilMeshes.push(mesh);});
  assert.ok(oilMeshes.length>0);
  assert.equal(bomb.mesh.material.map.url,'assets/textures/dark_oil.png.png');
  assert.ok(oilMeshes.every(mesh=>mesh.material.map===bomb.mesh.material.map));

  const getSupport=vm.runInNewContext(interiorSource.slice(interiorSource.indexOf('  let presentationSink ='),
    interiorSource.indexOf('  function getPlayerGroundSupportY()'))+'\n({getPlayerSupportY,setPresentationSink});',{
    ruin:{},deps:{getCurrentArea:()=> 'ruin'},MAP_ID:'ruin',lastPresentationElevation:0,
  }); // Execute the real presentation offset, with a stale cached stand height on purpose.
  const renderStandY=new Function('window','player','currentArea','wx','wz',gameSource.slice(gameSource.indexOf('        const supportedJump ='),
    gameSource.indexOf('        const standY = knockbackVisualSurfaceY'))+'\nreturn ordinaryStandY;');
  const renderWindow={DevRandomRuin:getSupport};
  const jumpWindow={}; // Load the real PlayerJump reset used by checkpoint recovery.
  vm.runInNewContext(fs.readFileSync('docs/js/player-jump.js','utf8'),{window:jumpWindow});
  jumpWindow.PlayerJump.init({player:t.player});
  const point={x:3.5,z:3.5,y:0}; // Simulated dry checkpoint below the elevated slab.
  const checkpoints={active:{point},respawnCount:0};
  respawn=checkpointRecovery({
    window:jumpWindow,inRuin:()=>true,deps:{player:t.player},state:{checkpoints,kit:t.kit},
    composers:[t.composer],MAP_ID:'ruin',CHECKPOINT_INVULN_MS:1200,performance,
    restorePlayerScene(){},clearPlayerAfflictions(){},restoreRopeEquipment(){},clonePoint:p=>({...p}),
    setPlayerWorld(p){
      assert.equal(t.player.physicalFeetY,null,'The old platform height must clear before the checkpoint positions the player');
      t.player.x=p.x*64;t.player.y=p.z*64;
    },
  });
  t.player.x=(tile.x+.5)*64;
  t.player.y=(tile.z+.5)*64;
  t.player._freeJump={phase:'supported'};
  t.player.physicalFeetY=platform.y;
  assert.equal(renderStandY(renderWindow,t.player),platform.y);
  t.tick(4);
  getSupport.setPresentationSink(-t.presentationHeights.at(-1));
  assert.ok(renderStandY(renderWindow,t.player)<platform.y-.5,'After a jump landing, the avatar visibly sinks while still alive');
  assert.equal(t.player.health,100);
  assert.equal(t.player.physicalFeetY,platform.y,'The player can still jump from the real support height');
  t.player._freeJump.phase='air';
  assert.equal(renderStandY(renderWindow,t.player),platform.y,'Airborne rendering ignores the old immersion immediately');
  t.tick(1);
  assert.equal(t.api.snapshot().sinking,0,'Jumping out resets immersion');
  t.player._freeJump.phase='supported';
  t.tick(1);
  t.player.physicalFeetY=platform.y-.4;
  t.tick(1);
  assert.equal(t.api.snapshot().sinking,0,'The slab cannot keep sinking a player on a lower level');
  t.player.physicalFeetY=platform.y;
  t.tick(1);
  const [dryX,dryZ]=platform.clearTiles[0].split(',').map(Number); // Clear stepping tile on the same slab.
  t.player.x=(dryX+.5)*64;t.player.y=(dryZ+.5)*64;
  t.tick(1);
  assert.equal(t.api.snapshot().sinking,0,'Stepping onto bare stone clears immersion');
  t.player.x=(tile.x+.5)*64;t.player.y=(tile.z+.5)*64;
  t.player.maxHealth=100;
  t.tick(11);
  assert.equal(checkpoints.respawnCount,0,'Platform plasm allows the full escape window');
  t.tick(1);
  assert.equal(checkpoints.lastReason,'kanthic-plasm');
  assert.equal(checkpoints.respawnCount,1);
  assert.equal(t.player.health,50,'Fatal sinking uses normal checkpoint recovery');
  assert.equal(t.player._freeJump,null,'Respawn releases the elevated jump support');
  assert.equal(-t.presentationHeights.at(-1),0,'Checkpoint recovery clears the visible sink');
  shaft.dispose();
  t.composer.clear();
}
