#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname,'..',file),'utf8'); // Real browser scripts and integration source.
const window = {}; // Isolated runtime: no DOM, scene, or frame loop required.
const context = vm.createContext({window,console});
for (const file of ['area-footprint-blockers','dynamic-surfaces','world-collision'])
  vm.runInContext(read('docs/js/'+file+'.js'),context,{filename:file});
const C=window.WorldCollision,A=window.AreaFootprintBlockers,D=window.DynamicSurfaces; // The three live collision authorities.
const bounds={minX:0,maxX:1,minY:0,maxY:1,minZ:0,maxZ:1};
const remove=C.registerCollider({id:'box',area:'town',role:'solid',bounds,standable:true});
assert(C.blocksBox('town',.5,.5));
assert(!C.blocksBox('farm',.5,.5),'area isolation');
assert(!C.blocksBox('town',.5,.5,.1,2),'airborne clearance');
assert(C.blocksBox('town',1.1,.5,.2,.5),'full footprint, not center only');
assert.equal(C.supportAt('town',.5,.5,2).y,1);
assert.equal(C.supportAt('town',.5,.5,.9),null);
assert(C.explain('town',.5,.5).includes('declared:box'));
const replacement=C.registerCollider({id:'box',area:'town',role:'visual'});
assert(!remove(),'stale disposer cannot remove the replacement');
assert(!C.blocksBox('town',.5,.5),'visual-only object has no body collision');
assert(replacement());
const slab=C.registerCollider({id:'slab',area:'town',role:'support',bounds});
assert(!C.blocksBox('town',.5,.5),'support-only slab never blocks body');
assert.equal(C.supportAt('town',.5,.5).id,'slab');
slab();
C.registerCollider({id:'trigger',area:'town',role:'trigger'});
assert(!C.blocksBox('town',.5,.5));
C.registerCollider({id:'decor',area:'town',role:'solid',bounds,blocksProjectiles:false});
assert(C.blocksBox('town',.5,.5,.1,.5,'body'));
assert(!C.blocksBox('town',.5,.5,.1,.5,'projectile'));
C.clearArea('town');
assert(!C.blocksBox('town',.5,.5));
assert.throws(()=>C.registerCollider({id:'bad',area:'town',role:'solid',bounds:{...bounds,maxY:NaN}}));
assert(C.blocksBox('town',NaN,0),'invalid coordinate cannot pass');
const stale=A.register('same',{area:'town',blocksBox:()=>false});
A.register('same',{area:'town',blocksBox:()=>true});
stale();
assert(C.blocksBox('town',.5,.5),'native provider remains registered');
assert(!C.blocksBox('farm',.5,.5));
A.remove('same');
window.FurnitureTableSystem={blocksBox:(area,x)=>area==='town'&&x===.5};
assert(C.blocksBox('town',.5,.5),'native furniture adapter');
delete window.FurnitureTableSystem;
const staleSurface=A.registerSurface('same',{surfaceYAt:()=>1});
const liveSurface=A.registerSurface('same',{surfaceYAt:()=>2});
staleSurface();
assert.equal(A.surfaceYAt('town',.5,.5),2);
liveSurface();
const plane={minX:0,maxX:1,minZ:0,maxZ:1};
D.registerSurface({id:'multi',bounds:plane,topY:1});
D.registerBlocker({id:'multi',bounds:plane});
D.registerPit({id:'multi',bounds:plane});
assert(C.dynamicBlockerAt('town',.5,.5,.1,0,1));
assert(D.remove('multi'));
const snapshot=D.debugSnapshot();
assert.equal(snapshot.surfaces.length+snapshot.blockers.length+snapshot.pits.length,0,'all roles removed');
assert(!D.remove('multi'));
const html=read('docs/index.html'),game=read('docs/game.js'),jump=read('docs/js/player-jump.js');
assert(html.indexOf('js/world-collision.js?v=')>0);
assert(html.indexOf('js/world-collision.js?v=')<html.indexOf('src="game.js?v='));
assert(game.includes('window.WorldCollision.blocksBox(currentArea, wx / TILE, wy / TILE, half)'),'grounded wildlife use shared geometry');
assert(game.includes('window.WorldCollision.blocksBox(currentArea, wx / TILE, wy / TILE, radius / TILE, worldY, channel)'),'player/projectile occupancy uses shared geometry');
assert(jump.includes('window.WorldCollision.supportAt('),'jump lands on the shared declaration');
assert(jump.includes('window.WorldCollision.dynamicBlockerAt('),'jump checks shared dynamic blocker adapter');
// Native flight and projectile support must stay height- and area-aware.
const area='map_i_dev_random_ruin';
let nativeAllowed=true, nativeCalls=0;
window.DevRandomRuin={flightClear(){nativeCalls++;return nativeAllowed;},shaftSegmentHit:()=>.25};
assert(C.flightClear(area,0,2,0,3,2,0,.2,.3));
assert.equal(nativeCalls,1);
nativeAllowed=false;
assert(!C.flightClear(area,0,2,0,3,2,0,.2,.3));
nativeAllowed=true;
const overhead=C.registerCollider({id:'ceiling',area,role:'solid',bounds:{minX:1,maxX:2,minZ:-1,maxZ:1,minY:2.6,maxY:3}});
assert(!C.flightClear(area,0,2.4,0,3,2.4,0,.2,.3),'vertical flight radius hits ceiling');
assert(C.flightClear(area,0,1,0,3,1,0,.2,.3),'lower floor clears overhead obstacle');
assert(C.flightClear('town',0,2.4,0,3,2.4,0,.2,.3),'other area unaffected');
overhead();
assert.equal(C.shaftSegmentHit({}, {}, .1, ()=>null),.25);
const top=C.registerCollider({id:'top',area,role:'support',bounds:{...bounds,minY:4,maxY:4.2}});
assert.equal(C.sampleSupport(.5,.5,{area,minY:4,maxY:5}).y,4.2);
assert.equal(C.sampleSupport(.5,.5,{area,minY:0,maxY:3}),null);
assert.equal(C.sampleSupport(.5,.5,{area:'town'}),null);
top();
window.InteriorDoorTiles={blocksBox:(a,x,z,h,y)=>a==='town'&&y<2};
assert(C.doorBlocks('town',0,0,.1,1));
assert(!C.doorBlocks('town',0,0,.1,3));
assert(!C.flightClear('town',0,1,0,3,1,0,.2,.3),'closed door blocks flight');
assert(C.flightClear('town',0,3,0,3,3,0,.2,.3),'open air above door');
assert(read('docs/js/combat/ranged-weapons.js').includes("projectileRadiusPx, y, 'projectile'"));
assert(read('docs/js/throw-cover-trajectory.js').includes("point.y, 'projectile'"));
assert(read('docs/js/skeeri-ruins.js').includes('window.WorldCollision.flightClear'));
assert(read('docs/js/pingdort-flocks.js').includes('window.WorldCollision.flightClear'));
assert(read('docs/js/festival-blossom-hunt.js').includes("id:'blossom-trunk:'+id"));
assert(read('docs/js/dev-inspect-tools.js').includes('devCollisionInspectorBtn'));
delete window.InteriorDoorTiles;
const nearOwner={}, child={parent:nearOwner}, farOwner={};
const over=C.registerCollider({area:'town',id:'upper',role:'solid',bounds:{minX:1,maxX:2,minZ:0,maxZ:1,minY:.9,maxY:1.15}});
assert(C.declaredBodyBlocks('town',1.5,.5,.18,0,1.25),'head intersects overhead solid even if feet are clear');
assert(!C.declaredBodyBlocks('town',1.5,.5,.18,0,.8),'short body clears overhead geometry');
assert(!C.declaredBodyBlocks('town',1.5,.5,.18,1.15,1.25),'standing on top is allowed');
assert(!C.declaredBodyBlocks('farm',1.5,.5,.18,0,1.25),'body queries stay area local');
assert(!C.flightClear('town',0,.7,.5,3,.7,.5,.1,.3),'outdoor tall flight body clips overhead geometry');
assert(C.flightClear('town',0,.7,.5,3,.7,.5,.3,.1),'wide short flight body clears overhead geometry');
over();
const one=C.registerCollider({area:'town',id:'owner',role:'solid',owner:child,bounds});
const two=C.registerCollider({area:'town',id:'behind',role:'solid',owner:farOwner,bounds:{...bounds,minX:2,maxX:3}});
const rayStart={x:-1,y:.5,z:.5},rayEnd={x:4,y:.5,z:.5};
assert.equal(C.segmentHit('town',rayStart,rayEnd).id,'owner');
assert.equal(C.segmentHit('town',rayStart,rayEnd,0,nearOwner).id,'behind','ignoring fixture must not hide another obstacle');
assert.equal(C.segmentHit('town',rayStart,rayEnd,0,farOwner).id,'owner');
one();two();
assert.equal(C.segmentHit('town',rayStart,rayEnd),null);
assert(jump.includes('WorldCollision?.declaredBodyBlocks'));
assert(game.includes('tile._banditTentCollisionId && !window.BanditCamps?.allowsTentExitStep'), 'only the owning emerging bandit may cross a tent footprint');
assert(game.includes('if (tile._banditTentCollisionId) return null;'), 'player tile collision remains solid');
assert(read('docs/js/combat/ranged-weapons.js').includes('start,end,0,owner)'));
assert(read('docs/js/adventuring-tools.js').includes('origin, point, 0, coverRoot)'));
// Declared volume sweeps preserve body/projectile flags and contact rules.
const thinBox=C.registerCollider({area:'sweep',id:'tiny',role:'solid',blocksProjectiles:false,bounds:{minX:.501,maxX:.502,minY:1,maxY:1.01,minZ:0,maxZ:1}});
const sweepBefore=C.performanceCounters();
assert(!C.flightClear('sweep',0,1.005,.5,1,1.005,.5,.001,.001),'thin solid blocks flight even when projectiles pass');
const sweepAfter=C.performanceCounters();
assert.equal(sweepAfter.staticQueries,sweepBefore.staticQueries,'no repeated declared static point queries');
assert.equal(sweepAfter.bodySweeps-sweepBefore.bodySweeps,1,'one declared body sweep');
assert.equal(C.segmentHit('sweep',{x:0,y:1.005,z:.5},{x:1,y:1.005,z:.5}),null,'projectile flag preserved');
assert(C.flightClear('sweep',0,1.02,.5,1,1.02,.5,.001,.01),'tangent to expanded top does not penetrate');
assert(!C.flightClear('sweep',.5015,1.005,.5,.5015,1.005,.5,.001,.001),'stationary overlapping body blocks');
assert(C.flightClear('sweep',0,1.005,2,1,1.005,2,.001,.001),'clear parallel sweep');
thinBox();
const diagonal=C.registerCollider({area:'sweep',id:'diagonal',role:'solid',bounds:{minX:39.9,maxX:40.1,minY:0,maxY:1,minZ:39.9,maxZ:40.1}});
const diagBefore=C.performanceCounters();
assert(!C.flightClear('sweep',0,.5,0,80,.5,80,.1,.1),'diagonal body finds collider');
assert(C.performanceCounters().segmentBuckets-diagBefore.segmentBuckets<100,'body avoids rectangular bucket scan');
assert(!C.flightClear('sweep',80,.5,80,0,.5,0,.1,.1),'reverse diagonal also finds collider');
diagonal();
// Exact ground geometry with area-scoped fallback.
let groundReads=0; // Count actual adapter reads.
const groundAt=(x,z)=>{groundReads++;return Math.floor(x/64)===2?2:0;};
const g0={x:.5,y:1,z:.5},g1={x:5.5,y:1,z:.5};
assert.equal(C.gridGroundSegmentHit(g0,g1,.1,groundAt,64,'town'),.3,'raised tile entered exactly');
assert.equal(groundReads,3,'one query per crossed cell');
assert.equal(C.gridGroundSegmentHit({x:.5,y:3,z:.5},{x:5.5,y:3,z:.5},.1,groundAt,64,'town'),null);
assert.ok(Math.abs(C.gridGroundSegmentHit({x:.5,y:1,z:.5},{x:.5,y:-1,z:.5},0,()=>0,64,'town')-.46)<1e-12,'vertical ground hit');
assert.ok(Math.abs(C.gridGroundSegmentHit({x:.5,y:1,z:.5},{x:.5,y:-1,z:.5},.1,()=>0,64,'town')-.41)<1e-12,'finite underside');
assert.equal(C.gridGroundSegmentHit(g0,g1,.1,()=>NaN,64,'town'),undefined,'nonfinite height requires fallback');
let enabled=true; // Native floor toggles must be read live.
const releaseFloor=A.registerSurface('continuous',{area:'town',enabled:()=>enabled,surfaceYAt:()=>3});
assert.equal(C.gridGroundSegmentHit(g0,g1,.1,groundAt,64,'town'),undefined,'custom floor fallback');
assert.equal(C.gridGroundSegmentHit(g0,g1,.1,groundAt,64,'farm'),.3,'area isolation');
enabled=false;
assert.equal(C.gridGroundSegmentHit(g0,g1,.1,groundAt,64,'town'),.3,'disabled override');
releaseFloor();
assert.equal(C.gridGroundSegmentHit({x:2.5,y:1,z:.5},{x:3.5,y:1,z:.5},0,groundAt,64,'town'),0,'initial ground overlap');
// Run production ranged ground and LOS functions in isolated geometry fixtures.
function testAnalyticalGroundIntegration(source,fp,w,range,run,assert){
  // Exercise shipped projectile and sight code, including fallback and native ordering.
  const window={}; // Independent browser-like global for the production collision owners.
  run(source[fp],{window});run(source[w],{window});
  const groundAt=(x,z)=>Math.floor(x/64)===2?2:0;
  let groundReads=0,blockFrom=Infinity,custom=false; // Instrument actual adapter calls.
  const deps={TILE:64,projectileGridGround:true,getCurrentArea:()=>"town",worldSurfaceY:(x,z)=>{groundReads++;return custom?0:groundAt(x,z)},canOccupyAt:(x)=>{return x/64<blockFrom},hostileObjects:[]};
  const src=source[range],part=(a,b)=>src.slice(src.indexOf("  function "+a+"("),src.indexOf("  function "+b+"("));
  const api=new Function("window","deps","THREE",part("steppedTerrainImpact","liquidImpactSurfaceY")+part("computeBanditLos","banditLosStatus")+`
  function banditLosSegment(c,t){return {start:{x:c.x/64,y:c.height,z:c.y/64},end:{x:t.x/64,y:t.height,z:t.y/64}}}
  function projectileAimRadiusWorld(){return .1}function shaftCoverT(){return null}function sceneGeometrySightBlock(){return null}function dynamicSupportHitT(){return null}
  const BANDIT_LOS_TERRAIN_STEP_TILES=.25;
  return {steppedTerrainImpact,computeBanditLos};`)(window,deps,{MathUtils:{lerp:(a,b,t)=>a+(b-a)*t}});
  const a={x:.5,y:1,z:.5},b={x:5.5,y:1,z:.5};
  let hit=api.steppedTerrainImpact(a,b,.1);assert.equal(hit.kind,"ground");assert.equal(hit.t,.3);assert.equal(groundReads,3);
  const exactReads=groundReads;groundReads=0;deps.projectileGridGround=false;hit=api.steppedTerrainImpact(a,b,.1);assert.equal(hit.kind,"ground");const oldReads=groundReads;assert.ok(oldReads>exactReads);
  deps.projectileGridGround=true;blockFrom=1.2;hit=api.steppedTerrainImpact(a,b,.1);assert.equal(hit.kind,"solid-tile");assert.ok(hit.t<.3,"native obstruction before ground");
  blockFrom=Infinity;const release=window.AreaFootprintBlockers.registerSurface("custom",{area:"town",surfaceYAt:()=>0});custom=true;assert.equal(api.steppedTerrainImpact(a,b,.1),null,"custom floor fallback");release();custom=false;
  assert.equal(api.computeBanditLos({x:32,y:32,height:1},{x:352,y:32,height:1},{ignoreActors:true}).kind,"ground");
  assert.ok(api.computeBanditLos({x:32,y:32,height:3},{x:352,y:32,height:3},{ignoreActors:true}).clear);
  let seed=92841;const rng=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  const ground=(x,z)=>((Math.floor(x/64)*17+Math.floor(z/64)*31)%7+7)%7*.25;
  for(let k=0;k<700;k++){const p=()=>({x:rng()*18-9,y:rng()*4-.5,z:rng()*18-9});const a=p(),b=p(),radius=rng()*.2;const got=window.WorldCollision.gridGroundSegmentHit(a,b,radius,ground,64,"town");for(let s=0;s<=1000;s++){const t=s/1000,x=a.x+(b.x-a.x)*t,z=a.z+(b.z-a.z)*t,y=a.y+(b.y-a.y)*t;if(y-radius<=ground(x*64,z*64)+.08){assert.ok(got!=null&&got<=t+1e-9,"missed reference ground "+k);break;}}}
  assert.equal(exactReads,3);
  assert.equal(oldReads,24); // Deterministic fixture, not live FPS.
}
const groundIntegrationSource={}; // Source dependencies for the isolated fixture.
for(const file of ['docs/js/area-footprint-blockers.js','docs/js/world-collision.js','docs/js/combat/ranged-weapons.js'])groundIntegrationSource[file]=read(file);
const groundIntegrationRun=(source,context)=>new Function('window','console',source)(context.window,{log:()=>{}});
testAnalyticalGroundIntegration(groundIntegrationSource,'docs/js/area-footprint-blockers.js','docs/js/world-collision.js','docs/js/combat/ranged-weapons.js',groundIntegrationRun,assert);
console.log('world-collision ok');
