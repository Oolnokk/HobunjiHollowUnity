'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const source = fs.readFileSync(path.join(__dirname,'../docs/js/combat/ranged-weapons.js'),'utf8');
function extract(name) {
  const start=source.indexOf('  function '+name+'(');
  assert(start>=0,name);
  const end=source.indexOf('\n  function ',start+1);
  return source.slice(start,end<0?undefined:end)+'\n';
}
const opts={};
const counts={};
const window={ProjectilePerformance:{enabled:k=>opts[k]!==false,count:(k,n=1)=>{counts[k]=(counts[k]||0)+n;}}};
const THREE={MathUtils:{lerp:(a,b,t)=>a+(b-a)*t,clamp:(x,a,b)=>Math.max(a,Math.min(b,x))}};
let block=()=>false, ground=()=>0, groundT;
const deps={TILE:64,getCurrentArea:()=> 'arena',canOccupyAt:(x,z,r,y)=>!block(x/64,z/64,y),worldSurfaceY:(x,z)=>ground(x/64,z/64),projectileGridGround:false};
window.WorldCollision={gridGroundSegmentHit:()=>groundT};
const sweep=new Function('window','THREE','deps',extract('steppedTerrainImpact')+';return steppedTerrainImpact;')(window,THREE,deps);
function resolved(first,shaft,floor){
  if(shaft!==null&&(!first||shaft<=first.t))first={kind:'solid-tile',t:shaft};
  if(floor!==null&&(!first||floor<first.t))first={kind:'floor',t:floor};
  return first;
}
let seed=7419;
function rand(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;}
for(let i=0;i<2400;i++){
  const a={x:rand()*4-2,y:rand()*3,z:rand()*4-2};
  const b={x:a.x+rand()*7-3.5,y:rand()*3,z:a.z+rand()*7-3.5};
  const radius=rand()*.24;
  const shaft=i%4?rand():null, floor=i%3?rand():null;
  const phase=rand()*6, height=rand()*1.2;
  block=(x,z,y)=>Math.sin(x*4+phase)+Math.cos(z*7)>.6&&y<height;
  ground=(x,z)=>.18*Math.sin(x+phase)+.12*Math.cos(z*2);
  deps.projectileGridGround=i%3===0;
  groundT=i%5===0?rand():null;
  opts.terrainBound=false;
  const baseline=resolved(sweep(a,b,radius),shaft,floor);
  opts.terrainBound=true;
  assert.deepEqual(resolved(sweep(a,b,radius,Math.min(shaft??1,floor??1)),shaft,floor),baseline,'sweep parity '+i);
}
block=()=>false; ground=()=>-100;deps.projectileGridGround=false;
const a={x:0,y:3,z:0},b={x:10,y:3,z:0};
opts.terrainBound=false;counts.terrainSamples=0;sweep(a,b,.05);const legacyCount=counts.terrainSamples;
opts.terrainBound=true;counts.terrainSamples=0;sweep(a,b,.05,.1);assert(counts.terrainSamples<legacyCount/2);
const trails=new Function('window','deps','PROJECTILE_TRAIL_MAX_POINTS',extract('updateProjectileTrails')+';return updateProjectileTrails;')(window,deps,14);
function fixture(lanes){
  return {x:0,y:0,mesh:{position:{y:1}},trailPoints:[{x:0,y:1,z:0}],trailMeshes:Array.from({length:lanes},(_,laneIndex)=>{
    const attribute=()=>({data:[],setXYZ(i,...v){this.data[i]=v;},needsUpdate:false});
    return {laneIndex,laneCount:lanes,trailWidth:.06,color:{r:.4,g:.7,b:.9},mesh:{geometry:{attributes:{position:attribute(),color:attribute()},setDrawRange(start,count){this.range=[start,count];}},visible:false}};
  })};
}
const old=fixture(3),fresh=fixture(3);
for(let i=0;i<60;i++){
  for(const p of [old,fresh]){p.x=i<30?i*4:116;p.y=Math.floor(i/2)*.4;p.mesh.position.y=1+i*.01;}
  opts.trails=false;trails(old);opts.trails=true;trails(fresh);
  assert.deepEqual(fresh.trailPoints,old.trailPoints);
  // Compare presentation data, not the independently allocated mock methods.
  const snapshot = lanes => lanes.map(({mesh}) => ({
    visible:mesh.visible, range:mesh.geometry.range,
    position:mesh.geometry.attributes.position.data,
    color:mesh.geometry.attributes.color.data,
  }));
  assert.deepEqual(snapshot(fresh.trailMeshes),snapshot(old.trailMeshes));
}
// Verify real upload decisions after each simulated renderer submission.
for(const lanes of [1,2,4]){
  const p=fixture(lanes);opts.trails=true;
  for(let i=1;i<=25;i++){
    p.x=i*4;
    for(const lane of p.trailMeshes){lane.mesh.geometry.attributes.color.needsUpdate=false;lane.mesh.geometry.attributes.position.needsUpdate=false;}
    trails(p);
    for(const lane of p.trailMeshes){
      assert.equal(lane.mesh.geometry.attributes.position.needsUpdate,true);
      assert.equal(lane.mesh.geometry.attributes.color.needsUpdate,i<=13);
    }
  }
  const previous=p.trailMeshes.map(l=>l.mesh.geometry.attributes.color.data.slice());
  p.x+=4;opts.trails=false;trails(p);opts.trails=true;
  assert.deepEqual(p.trailMeshes.map(l=>l.mesh.geometry.attributes.color.data),previous);
  // Recycled geometry contains arbitrary prior colors; a new projectile must rewrite them.
  const recycled=fixture(lanes);
  for(let i=0;i<lanes;i++){
    recycled.trailMeshes[i].mesh.geometry=p.trailMeshes[i].mesh.geometry;
    recycled.trailMeshes[i].color={r:.9,g:.1,b:.2};
  }
  recycled.x=4;trails(recycled);
  for(const lane of recycled.trailMeshes)assert.deepEqual(lane.mesh.geometry.attributes.color.data[0],[.9*.05,.1*.05,.2*.05]);
}
const empty=fixture(0);counts.trailSkips=0;opts.trails=true;trails(empty);assert.equal(counts.trailSkips,1);
const holder=new Function('defFor',extract('banditHeldVisible')+';return banditHeldVisible;')(key=>({rangedType:key==='spear'?'thrown':'crossbow'}));
assert.equal(holder({_rangedMode:true,def:{rangedWeaponKey:'spear'},_rangedAction:{kind:'fire',fired:true}}),false);
assert.equal(holder({_rangedMode:true,def:{rangedWeaponKey:'spear'},_rangedAction:{kind:'fire',fired:false}}),true);
assert.equal(holder({_rangedMode:true,def:{rangedWeaponKey:'crossbow'},_rangedAction:{kind:'fire',fired:true}}),true);
assert.equal(holder({_rangedMode:false}),false);
console.log('Projectile Phase 1: 2400 deterministic terrain parity cases, bounded-work, trail history/buffer parity and released holder checks passed.');
