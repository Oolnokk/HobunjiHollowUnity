'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),{performance}=require('node:perf_hooks');
const ctx={};ctx.window=ctx;vm.createContext(ctx);
vm.runInContext(fs.readFileSync('docs/js/combat/projectile-broadphase.js','utf8'),ctx);
const api=ctx.CombatProjectileBroadphase;
const ranged=fs.readFileSync('docs/js/combat/ranged-weapons.js','utf8');
const first=ranged.indexOf('  function segmentHitboxInterval('),last=ranged.indexOf('\n  function ',first+5);
const exact=vm.runInNewContext(ranged.slice(first,last)+'\nsegmentHitboxInterval',{AIM_EPSILON:1e-6});
let seed=123456;function rand(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;}
function bound(x,y,z,r){return {min:{x:x-r,y:y-r,z:z-r},max:{x:x+r,y:y+r,z:z+r}};}
const actors=Array.from({length:700},(_,i)=>({id:i,active:i%11!==0,hitbox:{box:bound(rand()*150-75,rand()*12-6,rand()*150-75,.1+rand()*2)}}));
actors.push({id:700,active:true,hitbox:{box:bound(0,0,0,25),parts:[{box:bound(-12,0,7,1)},{box:bound(9,0,-7,1)}]}});
actors.push({id:701,active:true,hitbox:{box:bound(0,0,0,1)}},{id:702,active:true,hitbox:{box:bound(0,0,0,1)}});
const roster=new Set(actors),eligible=a=>a.active, hitbox=a=>a.hitbox;
const index=api.create(roster,eligible,hitbox);
function winner(source,start,end,r){
 let nearest=null,best=Infinity;
 for(const a of source){if(!eligible(a))continue;const iv=exact(start,end,a.hitbox,r);if(iv&&iv.enter<best){nearest=a;best=iv.enter;}}
 return nearest?.id??null;
}
const shots=Array.from({length:1500},()=>{const start={x:rand()*160-80,y:rand()*12-6,z:rand()*160-80};return [start,{x:start.x+rand()*6-3,y:start.y+rand()*4-2,z:start.z+rand()*6-3},rand()*.5];});
shots.push([{x:-1,y:0,z:0},{x:1,y:0,z:0},0],[{x:-100,y:0,z:-100},{x:100,y:0,z:100},.1],[{x:3,y:0,z:3},{x:3,y:0,z:3},0],[{x:-12,y:0,z:7},{x:9,y:0,z:-7},0]);
for(const [s,e,r] of shots)assert.equal(winner(index.query(s,e,r),s,e,r),winner(roster,s,e,r),'ordered nearest exact collision parity');
const before=performance.now();for(const [s,e,r] of shots)winner(roster,s,e,r);const linear=performance.now()-before;
const gridStart=performance.now();const sampled=api.create(roster,eligible,hitbox);for(const [s,e,r] of shots)winner(sampled.query(s,e,r),s,e,r);const grid=performance.now()-gridStart;
const stats=api.debugSnapshot();
assert(stats.candidates<stats.linearCandidates*.08,'sparse arena reduces exact collision probes by over 92%');
assert(stats.wideFallbacks>0,'exceptional long sweeps retain exact linear behavior');
console.log('Projectile broad phase:',JSON.stringify({...stats,linearMs:linear.toFixed(2),gridMs:grid.toFixed(2)}));
// Include realistic rebuild cost: each batch is a different simulated frame.
// Report timings, not a brittle CI speed assertion (hardware/VM scheduling vary).
for(const batchSize of [4,8,16]) {
 const frames=80, count=frames*batchSize; // Same sweeps for both measurements.
 const linearStart=performance.now();
 for(let i=0;i<count;i++){const [s,e,r]=shots[i];winner(roster,s,e,r);}
 const linearFrameMs=(performance.now()-linearStart)/frames;
 const indexedStart=performance.now();
 for(let frame=0;frame<frames;frame++){
  const current=api.create(roster,eligible,hitbox);
  for(let i=frame*batchSize;i<(frame+1)*batchSize;i++){const [s,e,r]=shots[i];winner(current.query(s,e,r),s,e,r);}
 }
 console.log('Per-frame rebuild:',JSON.stringify({batchSize,linearMs:linearFrameMs.toFixed(3),indexedMs:((performance.now()-indexedStart)/frames).toFixed(3)}));
}
// Test the production update transaction: after a same-size replacement in an
// impact callback, later projectiles must use the live roster, not the index.
const start=ranged.indexOf('  function updateProjectiles('),end=ranged.indexOf('\n  function banditAimPitch(',start);
const p=()=>({x:0,y:0,worldY:1,vx:10,vy:0,vyWorld:0,areaId:'arena',distancePx:0,flightDistancePx:0,maxDistancePx:50,mesh:{position:{set(){}}}});
const projectiles=Array.from({length:5},p);
const large=new Set(Array.from({length:40},(_,id)=>({id})));
const replacement={id:1000};
const visited=[];
let creates=0,invalidations=0;
const sandbox={window:{CombatProjectileBroadphase:{create(){creates++;return {query(){return [];}};},invalidate(){invalidations++;}}},deps:{getCurrentArea:()=> 'arena',hostileObjects:large,TILE:64},projectiles,Math,THREE:{MathUtils:{lerp:(a,b,t)=>a+(b-a)*t}},
 AIM_EPSILON:1e-6,actorHitbox:()=>null,projectileTargetEligible:()=>true,updateProjectileVisual(){},terrainImpactForStep:()=>null,
 projectileHit(p,t,source){visited.push(source);if(visited.length===1){large.delete(large.values().next().value);large.add(replacement);return {kind:'actor'};}assert(source.has(replacement));return null;},
 settleProjectileAttack(){},disposeProjectile(p){p.dead=true;},updateProjectileTrails(){}};
vm.runInNewContext(ranged.slice(start,end)+'\nupdateProjectiles(.01);',sandbox);
assert.equal(creates,1);assert.equal(invalidations,1);assert(visited[0].query);assert(visited.slice(1).every(s=>s===large));
console.log('Post-impact same-count roster replacement falls back to current collision candidates.');
