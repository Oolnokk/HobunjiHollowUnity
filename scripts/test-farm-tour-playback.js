'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const game = fs.readFileSync('docs/game.js','utf8'); // Executes the shipping choice, camera and move handlers together.
const storySource = fs.readFileSync('docs/js/opening-story-cutscene.js','utf8');
const story = {window:{},document:{addEventListener(){}},console};
vm.runInNewContext(storySource,story);
const select = (start,end) => game.slice(game.indexOf(start),game.indexOf(end,game.indexOf(start))); // Extracts owning runner closures without rebuilding their implementation.
const pointsContext = {player:{x:1.5,y:1.5},TILE:1,COLS:36,ROWS:26,grid:Array.from({length:26},()=>Array.from({length:36},()=>({type:'grass'}))),isSolid:()=>false,getWorldObjectAt:()=>null,cameraContainerAspect:()=>16/9,farmExpansion:{bounds:{cols:36,rows:26,minCol:0,sections:[{col:0,row:0}]}},cameraSurfaceYAtWorld:()=>0,currentAreaOcclusionMeshes:()=>[],window:{FarmhouseLoginSpawn:{frontDoor:()=>({door:{c:28,r:4},approach:{c:28,r:5}})},HousePieces:{getPieceRects:()=>[{col:26,row:2,w:4,h:3},{col:30,row:2,w:3,h:3}]}}}; // Exercises the actual farm door and south-shot authoring seam.
vm.runInNewContext(select('      function openingFarmTourPoints() {','      window.AuthoredCutsceneRuntime')+'\npoints = openingFarmTourPoints();',pointsContext);
const points = pointsContext.points;
const cameraFor = points => story.window.OpeningStoryCutscene.farmTourCameras(points); // Same production builder used for the live tour and Director.
const shots = cameraFor(points);
assert.equal(shots.camera.position.z,25.5);
assert.equal(shots.houseCamera.position.z,25.5,'house shot remains at the far end, not eight tiles from the door');
assert.equal(shots.houseCamera.position.x,29.5,'both starter rooms are centered, not just the doorway');
assert(shots.houseCamera.target.z>5,'collision pivot lies outside the entire south facade');
assert(shots.houseCamera.target.z<shots.houseCamera.position.z,'south camera looks north');
assert.equal(shots.camera.blendSeconds,0,'fixed exterior views cut rather than crossing geometry');
assert.equal(shots.houseCamera.blendSeconds,0);
assert(shots.houseCamera.fovDeg<shots.camera.fovDeg,'final house beat zooms optically rather than moving closer');
assert.deepEqual(shots.camera.position,shots.houseCamera.position);

function assertFits(shot, frame) {
  const {position:p,target:t} = shot;
  const dir = [t.x-p.x,t.y-p.y,t.z-p.z]; // Reconstruct camera-space basis independently of the production fitting equations.
  const length = Math.hypot(...dir), f = dir.map(v=>v/length);
  const rightLength = Math.hypot(f[0],f[2]), right = [-f[2]/rightLength,0,f[0]/rightLength];
  const up = [right[1]*f[2]-right[2]*f[1],right[2]*f[0]-right[0]*f[2],right[0]*f[1]-right[1]*f[0]];
  const tan = Math.tan(shot.fovDeg*Math.PI/360);
  for (const rect of frame.rects) for (const x of [rect.col-.65,rect.col+rect.w+.65]) for (const z of [rect.row-.65,rect.row+rect.h+.65]) for (const y of [-.1,3.8]) {
    const d = [x-p.x,y-p.y,z-p.z], dot = v => d.reduce((sum,value,i)=>sum+value*v[i],0);
    const depth = dot(f);
    assert(depth>0 && Math.abs(dot(right))<=depth*tan*frame.aspect+1e-8 && Math.abs(dot(up))<=depth*tan+1e-8,'padded house/roof corner lies inside the perspective frustum');
  }
}
assertFits(shots.houseCamera,points.cameraFrame);
pointsContext.cameraContainerAspect=()=>9/16;
vm.runInNewContext('phonePoints = openingFarmTourPoints();',pointsContext);
const phoneShots = cameraFor(pointsContext.phonePoints);
assert(phoneShots.houseCamera.fovDeg>shots.houseCamera.fovDeg,'portrait viewport widens its vertical lens to preserve the whole house');
assertFits(phoneShots.houseCamera,pointsContext.phonePoints.cameraFrame);
const rotated = {...points,cameraFrame:{...points.cameraFrame,rects:[{col:10,row:8,w:3,h:7}],front:{door:{c:10,r:10},approach:{c:9,r:10}}}};
const rotatedShot = cameraFor(rotated).houseCamera;
assert.equal(rotatedShot.position.x,.5,'rotated west-facing house uses its available front yard');
assert(rotatedShot.target.x<10);
assertFits(rotatedShot,rotated.cameraFrame);
const cramped = {...points,cameraFrame:{...points.cameraFrame,front:{door:{c:28,r:2},approach:{c:28,r:1}}}};
const crampedShot = cameraFor(cramped).houseCamera;
assert(crampedShot.position.z>5||crampedShot.position.x<26,'cramped north facade falls back to a distant yard edge');
assertFits(crampedShot,cramped.cameraFrame);
const owned = [{col:0,row:0,w:36,h:26},{col:-36,row:0,w:36,h:26},{col:-36,row:26,w:36,h:26}]; // L-shaped expansion deliberately leaves the south of the original farm unowned.
const expanded = {...points,cameraFrame:{...points.cameraFrame,minCol:-36,rows:52,sections:owned}};
const expandedShot = cameraFor(expanded).houseCamera;
assert.equal(expandedShot.position.z,25.5,'do not place the camera on an unpurchased southern section');
const west = {...expanded,cameraFrame:{...expanded.cameraFrame,front:{door:{c:26,r:3},approach:{c:25,r:3}}}};
const westShot = cameraFor(west).houseCamera;
assert.equal(westShot.position.x,-35.5,'west yard spans contiguous negative-coordinate purchased land');
assertFits(westShot,west.cameraFrame);
const obstacle = {min:{x:28,y:0,z:9},max:{x:31,y:4,z:11}};
const obstructed = {...points,cameraFrame:{...points.cameraFrame,obstacles:[obstacle],surfaceYAt:(_x,z)=>z>=12&&z<=13?4.5:0}};
const clearShot = cameraFor(obstructed).houseCamera;
const rayHeight = z => clearShot.target.y+(clearShot.position.y-clearShot.target.y)*(z-clearShot.target.z)/(clearShot.position.z-clearShot.target.z);
assert(rayHeight(9)>=4.5-1e-8,'camera ray clears building bounds at their closest face');
assert(rayHeight(12)>=5-1e-8,'camera ray clears the raised terrain');
assertFits(clearShot,obstructed.cameraFrame);
const zeroAspect = cameraFor({...points,cameraFrame:{...points.cameraFrame,aspect:Infinity}}).houseCamera;
assert(Number.isFinite(zeroAspect.fovDeg),'hidden or zero-size viewport produces a finite lens');

class V {constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}set(x,y,z){Object.assign(this,{x,y,z});return this;}copy(v){Object.assign(this,v);return this;}add(v){this.x+=v.x;this.y+=v.y;this.z+=v.z;return this;}multiplyScalar(n){this.x*=n;this.y*=n;this.z*=n;return this;}}
const ui = () => ({textContent:'',style:{},classList:{add(){},remove(){}},setAttribute(){}}); // Minimal dialogue elements; camera/movement state remains real.
async function playChoice(index) {
  const scene = story.window.OpeningStoryCutscene.buildFarmTourScene(new Map(),{nickname:'Farmer'},points); // Both responses must enter the same successful navigation sequence.
  const timers = []; // Arrival gates wait for the longer path without resetting the moving shot.
  const frames = []; // Runs bounded movement RAFs deterministically, without a browser or real-time waits.
  const visited = new Map(); // Captures every actual path hop consumed by the runner.
  let choices = [];
  let clock = 0;
  let activations = 0;
  const context = {THREE:{Vector3:V},setTimeout:fn=>timers.push(fn),povShot:null,dialogueAddressedActorId:null,furniturePlayback:null,window:{},performance:{now:()=>clock},requestAnimationFrame:fn=>frames.push(fn),console,area:'farm',payload:scene,runtimeOptions:{},running:true,dialogueOpen:false,cinematicCameraReady:false,cutscenePreviewStageId:null,cutscenePreviewAdvance:null,cutscenePreviewDialogueSpeaker:null,_dialogueWalker:null,activeCameraMode:'initial',activeCameraTarget:null,idleCameraMode:'idle',idleCameraTarget:null,dlgModeKey:'dialogue',dlgModeKeyCreature:'creature',_npcDialogueNameEl:ui(),_npcDialogueHeartsEl:ui(),_npcDialogueEl:ui(),_arcContainerEl:ui(),report(){},isNpcTileWalkable:(_area,c,r)=>c>=0&&r>=0&&c<36&&r<26&&!(c===3&&r===2),externallyDrivenActorIds:new Set(),desiredFacingDeg:new Map(),stagesById:new Map(scene.stages.map(stage=>[stage.id,stage])),stageOrder:scene.stages.map(stage=>stage.id),actorsById:new Map(scene.actors.map(actor=>[actor.id,actor])),actorStates:new Map(scene.actors.map(actor=>[actor.id,{c:actor.worldC,r:actor.worldR,rotation:0}])),entities:new Map(scene.actors.map(actor=>[actor.id,{kind:'npc',rec:{id:actor.id},walker:{},root:{position:{x:actor.worldC+.5,y:0,z:actor.worldR+.5}}}])),showChoiceOptions:options=>{choices=options;},finish(){context.running=false;}};
  vm.runInNewContext(fs.readFileSync('docs/js/tile-pathfinding.js','utf8'),context);
  vm.runInNewContext(fs.readFileSync('docs/js/cinematic-camera-runtime.js','utf8'),context);
  const activate = context.window.CinematicCameraRuntime.activate; // Count transitions while retaining the real shared camera normalizer and activation timestamps.
  context.window.CinematicCameraRuntime.activate=(...args)=>{activations++;return activate(...args);};
  context.advanceActorToward=(id,x,z)=>{
    assert(Number.isFinite(x)&&Number.isFinite(z),'pathfinder col/row produces finite walker destinations');
    const tile = {col:x-.5,row:z-.5}; // First returned hop is already outside the starting tile.
    assert(context.isNpcTileWalkable('farm',tile.col,tile.row),'tour respects obstacles');
    if (!visited.has(id)) visited.set(id,[]);
    visited.get(id).push(tile);
    Object.assign(context.actorStates.get(id),{c:tile.col,r:tile.row});
    Object.assign(context.entities.get(id).root.position,{x,y:0,z});
    return true;
  };
  vm.runInNewContext(select('        const getResolvedNext =','        const angleTowardState')+select('        async function openLine(','        function showChoiceOptions(')+select('        function continueTo(','        function runAnimation('),context);
  context.runStage('farm_intro');
  await Promise.resolve();
  assert.equal(activations,0,'opening line retains the initial speaker angle');
  context.cutscenePreviewAdvance();
  await Promise.resolve();
  assert.equal(context.cutscenePreviewStageId,'farm_choice');
  assert.equal(activations,1,'first dialogue Continue activates the wide exterior cut');
  assert.equal(context.window.CinematicCameraRuntime.activeRecord().camera.blendSeconds,0);
  choices[index].onClick();
  for(let i=0;(frames.length||timers.length)&&i<100;i++){clock+=16;if(frames.length)frames.shift()();else timers.shift()();}
  assert.equal(frames.length,0,'navigation terminates');
  assert.equal(context.cutscenePreviewStageId,'farm_house','both initial choices continue to the house dialogue');
  for(const [id,target] of [['spearhead',points.porch],['player',points.playerPorch]]) {
    const path = context.window.TilePathfinding.findPath(scene.actors.find(actor=>actor.id===id).worldC,scene.actors.find(actor=>actor.id===id).worldR,target.c,target.r,(c,r)=>context.isNpcTileWalkable('farm',c,r),{bounds:context.window.TilePathfinding.boxAround(0,0,target.c,target.r,8)});
    assert.deepEqual(JSON.parse(JSON.stringify(visited.get(id))),JSON.parse(JSON.stringify(path)),'every hop, including the first, is visited');
  }
  assert.equal(activations,3,'wide shot, moving follow and final house view activate exactly once');
  assert.equal(context.window.CinematicCameraRuntime.activeRecord().camera.id,'farm_introduction_house');
  context.cutscenePreviewAdvance(); await Promise.resolve();
  choices[0].onClick(); await Promise.resolve();
  assert.equal(context.cutscenePreviewStageId,'farm_tour_final');
  context.cutscenePreviewAdvance();
  assert.equal(context.running,false,'tour reaches final Continue and finishes');
}
// Exercise actual visibility capture and the shared cleanup used by both finish() and setup-failure handling.
const playerMesh = {visible:true,position:{copy(){}},updateMatrixWorld(){}};
const toolHolder = {visible:false,position:{copy(){}},quaternion:{copy(){}},updateMatrixWorld(){}};
const playerGroundShadow = {visible:true};
const heldItemHolder = {visible:true};
const visibility = {furniturePlayback:null,liveMode:true,payload:{actors:[{isPlayer:true}]},playerMesh,toolHolder,playerGroundShadow,heldItemHolder,runtimeOptions:{},entities:new Map(),currentArea:'farm',previousArea:'farm',previousBuildingMapId:null,previousPlayerParent:{add(){}},previousToolParent:{add(){}},previousToolPosition:{},previousToolQuaternion:{},window:{}}; // Cleanup should restore hidden and previously visible nodes to their own original values.
const hiddenSource = select('        const hiddenLivePlayerNodes =','        const hiddenLiveWalkers =');
const restoreStart = game.indexOf('        const restoreLiveGameplay = () => {');
const restoreEnd = game.indexOf('}; // One cleanup path',restoreStart)+2;
vm.runInNewContext(hiddenSource+game.slice(restoreStart,restoreEnd),visibility);
assert([playerMesh,playerGroundShadow,toolHolder,heldItemHolder].every(node=>!node.visible),'gameplay avatar/shadow/held visuals hide under the stand-in');
vm.runInNewContext('restoreLiveGameplay();',visibility);
assert.equal(playerMesh.visible,true);assert.equal(playerGroundShadow.visible,true);assert.equal(toolHolder.visible,false);assert.equal(heldItemHolder.visible,true);
Promise.all([playChoice(0),playChoice(1)]).then(()=>console.log('Farm tour: both choices finish; every col/row hop, restored visibility and far-edge house framing and deferred exterior cut passed.')).catch(error=>{console.error(error);process.exitCode=1;});
