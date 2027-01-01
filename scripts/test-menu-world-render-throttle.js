'use strict';
// While the world-pausing main menu is open the world render runs at a modest cadence; everything else renders per frame.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const game = fs.readFileSync('docs/game.js', 'utf8');

const a = game.indexOf('const MENU_OPEN_WORLD_RENDER_INTERVAL_MS');
const b = game.indexOf('\n', game.indexOf('window.HobunjiMenuWorldThrottle'));
const c = game.indexOf('const worldCovered = ');
const d = game.indexOf('\n        }', game.indexOf('renderWorldPasses(now);', c)) + '\n        }'.length;
assert(a > 0 && b > a && c > 0 && d > c, 'throttle code present');
const state = game.slice(a, b);
const frame = game.slice(c, d); // through the closing brace of the render gate

const sb = {
  window: { LoadingScreenRuntime: { coversWorld: () => sb.covered } }, covered: false,
  mainMenuOpen: false, menuOpen: false, paused: false, COVERED_WORLD_RENDER_INTERVAL_MS: 250, _lastCoveredWorldRenderAt: -Infinity,
  renders: 0, Infinity, windowAway: false,
};
vm.createContext(sb);
vm.runInContext(state + '\nthis.__snap = window.HobunjiMenuWorldThrottle;', sb);
vm.runInContext('function renderWorldPasses(){ renders++; }\nfunction frame(now){\n' + frame + '\n}', sb);
const run = (t) => sb.frame(t);
const count = (from, to, step) => { const before = sb.renders; for (let t = from; t < to; t += step) run(t); return sb.renders - before; };

assert.equal(count(0, 1000, 16), 63, 'menu closed: every frame renders');
sb.mainMenuOpen = sb.menuOpen = sb.paused = true;
const open = count(1000, 2000, 16);
assert(open >= 7 && open <= 11, 'menu open: ~10 renders per second (got ' + open + ')');
assert(sb.__snap.snapshot().skipped > 40, 'skipped frames are counted');
sb.paused = false; sb.menuOpen = true; // Modal gates that reuse menuOpen without the main menu keep full rate.
sb.mainMenuOpen = false; sb.paused = true;
assert.equal(count(2000, 2160, 16), 10, 'modal reusing menuOpen/paused is not throttled');
sb.mainMenuOpen = true; sb.__snap.setEnabled(false);
assert.equal(count(2160, 2320, 16), 10, 'A/B switch restores per-frame rendering');
sb.__snap.setEnabled(true); sb.mainMenuOpen = sb.menuOpen = sb.paused = false;
assert.equal(count(2320, 2480, 16), 10, 'closing the menu renders on the very next frame');
sb.window.GridTileAccessors = { getActiveScene: () => ({ updateMatrixWorld() { sb.updated = true; } }) };
sb.windowAway = true;
assert.equal(count(2480, 2640, 16), 0, 'a hidden co-op window draws nothing');
assert.equal(sb.updated, true, '...but keeps its transforms current');
sb.windowAway = false;
console.log('PASS menu world render throttle: closed full rate, open ~10 Hz, modal gates unaffected, A/B switch, immediate resume');
const prepStart=game.indexOf('let fullBootRequested =');
const prepEnd=game.indexOf('function gameLoop(now)',prepStart);
const prep=game.slice(prepStart,prepEnd);
const calls=[];
const w={window:{LoadingScreenRuntime:{areaDestinationReady:()=>w.ready,markAreaPrepared:g=>calls.push('ready:'+g)},WildlifeSpawn:{prepareArrival:()=>calls.push('population')},WildlifeVisualLod:{beginFrame(){},wakeRadius:()=>8},OffscreenRigLod:{beginFrame(){}},RuntimeFrameScheduler:{checkpoint:()=>calls.push('pre-render')}},calls,ready:false,activeGen:1,renderer:null,sceneTransDir:1,sceneTransPending:false,currentArea:'map_a',_buildingScenes:new Map(),_isBuildingArea:()=>false,_isZoneArea:()=>true,areaLoadingGeneration:()=>w.activeGen,updateSceneTransition:()=>calls.push('transition'),_lastCoveredWorldRenderAt:-Infinity,COVERED_WORLD_RENDER_INTERVAL_MS:250,TILE:64,player:{x:0,y:0},hostileObjects:[],shoulderPetObjects:[],companionObjects:[],camera:{},syncCompanionFromWhistle:()=>calls.push('companions'),releasePreviousAreaCreatureTextures:()=>{},updateWildlifeVisualLod:()=>false,updateCreatureAnimFrame:()=>calls.push('art'),_showingSameGenotype:()=>w.colored,renderGenotypeFor:c=>c._veteranRenderGenotype||c.genotype,updatePetLayering:()=>{},updatePlayerMesh:dt=>assert.equal(dt,0),updateCameraPosition:()=>{},renderWorldPasses:()=>calls.push('render')};
vm.createContext(w);vm.runInContext(prep+'\nthis.prepare=prepareCoveredAreaFrame;',w);
w.prepare(0,.016,1);assert.equal(calls.join(','),'transition','transition continues without preparing old scene');
w.sceneTransDir=0;w.ready=true;w.prepare(300,.016,1);
assert.equal(calls.join(','),'transition,transition,companions,population,pre-render,render,ready:1');
w.prepare(350,.016,1);assert.equal(calls.filter(x=>x==='render').length,1,'warm renders throttled');
w.prepare(600,.016,1);assert.equal(calls.filter(x=>x==='population').length,1,'population not rerolled each frame');
w.activeGen=2;w.prepare(900,.016,1);assert.equal(calls.filter(x=>x==='render').length,2,'stale loader rejected');
w.prepare(1000,.016,2);assert.equal(calls.filter(x=>x==='population').length,2,'new generation prepares once');
console.log('PASS covered preparation lane: transition, destination gate, one population pass, warm rendering, stale generation');

w.window.WildernessChunks={prepareArrival:()=>false,gpuWarmupActive:()=>true};
const rendersBeforeGpu=calls.filter(x=>x==='render').length;
w.prepare(1300,.016,2);
assert.equal(calls.filter(x=>x==='render').length,rendersBeforeGpu,'native upload and world rendering cannot run in the same covered frame');
w.window.WildernessChunks.gpuWarmupActive=()=>false;
w.prepare(1600,.016,2);
assert.equal(calls.filter(x=>x==='ready:2').length,1,'unfinished static preparation never publishes readiness');
w.window.WildernessChunks.prepareArrival=()=>true;
w.prepare(1900,.016,2);
assert.equal(calls.filter(x=>x==='ready:2').length,2,'complete static preparation publishes readiness');

// Full startup owns covered preparation until its generation reaches a terminal state.
let bootStarts=0, bootStatus='preparing';
w.window.WildernessChunks.isFullMode=()=>true;
w.window.FullPreloadRuntime={start(g,hooks){bootStarts++;assert.equal(g,2);assert.ok(Array.isArray(hooks.zoneIds));},snapshot:()=>({generation:2,status:bootStatus})};
w.EXTERIOR_ZONES={map_a:{},map_dev_test:{},map_temp:{temporary:true}};
vm.runInContext('fullBootRequested=true',w);
const beforeBoot=calls.filter(x=>x==='render').length;
w.prepare(2200,.016,2);w.prepare(2500,.016,2);
assert.equal(bootStarts,1,'full boot starts once');
assert.equal(calls.filter(x=>x==='render').length,beforeBoot,'full boot does not compete with covered rendering');
bootStatus='ready';w.prepare(2800,.016,2);
assert.equal(calls.filter(x=>x==='render').length,beforeBoot+1,'normal covered preparation resumes after full boot');

// The destination is not ready simply because its native rig exists.
w.window.CreatureGeneticsRender={SPECIES:{wolf:{}}};
w.window.CreatureGenetics={SPECIES_ALIAS:{}};
w.hostileObjects.push({areaId:'map_a',health:10,streamVisuals:true,x:64,y:0,creatureKey:'wolf',genotype:{},def:{sprites:{idle:'wolf.png'}},avatarRef:{}});
w.activeGen=3;w.colored=false;w.prepare(3300,.016,3);
assert.equal(w.window.SelectiveArrivalPreparation.snapshot().pending,1);
assert.ok(!calls.includes('ready:3'),'plain sprite cannot release arrival cover');
w.colored=true;w.window.BanditCamps={isZonePreparing:()=>true};w.prepare(3600,.016,3);
assert.ok(!calls.includes('ready:3'),'camp preparation still holds cover');
w.window.BanditCamps.isZonePreparing=()=>false;
w.prepare(3900,.016,3);assert.ok(calls.includes('ready:3'));
w.activeGen=4;w.shoulderPetObjects.push({areaId:'map_a',health:10,master:w.player});
w.window.PlayerBodyAttachmentBridge={prepareArrivalAppearance:()=>false};w.prepare(4200,.016,4);
assert.ok(!calls.includes('ready:4'),'shoulder split/head artwork holds cover');
w.window.PlayerBodyAttachmentBridge.prepareArrivalAppearance=()=>true;w.prepare(4500,.016,4);
assert.ok(calls.includes('ready:4'));
console.log('PASS targeted arrival preparation: bound color, camp readiness and shoulder artwork');
