'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');
const source = fs.readFileSync('docs/js/combat/ranged-weapons.js','utf8');
function extract(name) {
  const start=source.indexOf('  function '+name+'(');
  assert(start>=0,name);
  const end=source.indexOf('\n  function ',start+1);
  return source.slice(start,end<0?undefined:end)+'\n';
}
const counts={};
const window={ProjectilePerformance:{count:(k,n=1)=>{counts[k]=(counts[k]||0)+n;}}};
const deps={hostileObjects:[],getCurrentArea:()=> 'arena'};
const api=new Function('window','deps','actorHitbox','AIM_EPSILON',
  ['buildProjectileActorIndex','queryProjectileActorIndex','projectileHostileCandidates','nearestHostileHit','segmentHitboxInterval'].map(extract).join('\n')
  +'\nreturn {buildProjectileActorIndex,queryProjectileActorIndex,projectileHostileCandidates,nearestHostileHit};'
)(window,deps,a=>a.hitbox,1e-6);
let seed=67917;
function rand(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;}
function actor(id,x,y,z,w=.8,h=1.4){
  return {id,health:100,areaId:'arena',hitbox:{box:{min:{x:x-w/2,y:y-h/2,z:z-w/2},max:{x:x+w/2,y:y+h/2,z:z+w/2}}}};
}
const roster=Array.from({length:160},(_,i)=>actor(i,rand()*100-50,rand()*10-3,rand()*100-50,.2+rand()*5,.2+rand()*4));
roster.push(actor('huge',12,2,15,35,5),actor('tie1',0,1,0),actor('tie2',0,1,0));
roster[3].health=0; roster[4].areaId='elsewhere'; roster[5]._denHidden=true;
deps.hostileObjects=new Set(roster);
const context={roster:deps.hostileObjects,size:deps.hostileObjects.size,area:'arena',armed:true,attempted:false,index:null};
function check(start,end,radius,exclude=null){
  const legacy=api.nearestHostileHit(start,end,radius,'arena',exclude);
  const indexed=api.nearestHostileHit(start,end,radius,'arena',exclude,context);
  assert.deepEqual(indexed,legacy);
}
check({x:-2,y:1,z:0},{x:2,y:1,z:0},0);
check({x:-2,y:1,z:0},{x:2,y:1,z:0},0,roster[roster.length-2]);
for(let i=0;i<4000;i++){
  const a={x:rand()*110-55,y:rand()*12-5,z:rand()*110-55};
  const b={x:a.x+rand()*8-4,y:a.y+rand()*5-2.5,z:a.z+rand()*8-4};
  if(i%7===0)b.x=a.x+1e-8;
  if(i%11===0)b.z=a.z;
  check(a,b,rand()*.8,i%9===0?roster[i%roster.length]:null);
}
check({x:-1000,y:1,z:-1000},{x:1000,y:1,z:1000},.05); // Oversized query falls back.
assert.equal(counts.actorIndexBuilds,1);
assert(counts.actorIndexRejects>100000,'sparse shots must skip exact actor tests');
assert(counts.actorIndexFallbacks>0);
const prior=deps.hostileObjects;
deps.hostileObjects=new Set([...prior,actor('replacement',0,1,0)]);
assert.equal(api.projectileHostileCandidates(context,{x:0,z:0},{x:1,z:1},.1,'arena'),deps.hostileObjects);
deps.hostileObjects=prior;
assert.equal(context.index,null,'an invalidated snapshot cannot revive');
const custom=actor('custom',0,1,0);custom.__targetableHitbox=()=>custom.hitbox;
assert.equal(api.buildProjectileActorIndex([custom],'arena'),null);
console.log('Projectile actor index: 4003 deterministic parity cases, stable ties, large/invalid fallback and roster invalidation passed; rejected '+counts.actorIndexRejects+' candidates.');

 // Run the real outer update loop with callback boundaries, not just frozen boxes.
function lifecycle(boundary) {
  const seen=[];const active=[];
  const make=(id,extra={})=>({id,areaId:'arena',team:'bandit',itemKey:'bow',x:0,y:0,worldY:2,vx:1,vy:0,vyWorld:0,projectileGravityWorldS2:0,distancePx:0,flightDistancePx:0,maxDistancePx:1000,mesh:{position:{set(){}}},...extra});
  active.push(make('first'),make('second'),make('boundary',boundary),make('after'),make('last'));
  const scope={
    window:{ProjectilePerformance:{enabled:()=>true,count(){}}},
    deps:{TILE:64,getCurrentArea:()=> 'arena',hostileObjects:new Set(roster)},
    projectiles:active,AIM_EPSILON:1e-6,
    THREE:{MathUtils:{clamp:(x,a,b)=>Math.max(a,Math.min(b,x)),lerp:(a,b,t)=>a+(b-a)*t}},
    disposeProjectile:p=>{p.dead=true;},updateProjectileVisual(){},updateProjectileTrails(){},
    terrainImpactForStep:p=>p.terrain||null,projectileHit:(p,_limit,ctx)=>{seen.push({id:p.id,context:ctx,armed:ctx?.armed});return p.hit||null;},
    settleProjectileAttack(){},embedProjectile:()=>false,playProjectileImpactSfx(){},
    startProjectileFade(){},setProjectileVisualOpacity(){},
  };
  const run=new Function(...Object.keys(scope),'let lastTerrainImpact=null;\n'+extract('createProjectileActorIndexContext')+extract('updateProjectiles')+'\nreturn updateProjectiles;')(...Object.values(scope));
  run(.016);
  const first=seen.find(s=>s.id==='first'),second=seen.find(s=>s.id==='second'),after=seen.find(s=>s.id==='after');
  assert(first.context);assert.equal(first.armed,false);assert.equal(second.context,first.context);assert.equal(second.armed,true);
  assert.equal(after.context,null,'a side-effect boundary invalidates the remaining update');
  seen.length=0;run(.016);
  const next=seen.find(s=>s.id==='first');assert(next.context);assert.notEqual(next.context,first.context,'never retain a cross-update actor index');
}
lifecycle({hit:{kind:'actor'}});
lifecycle({hit:{kind:'cover',t:.2}});
lifecycle({terrain:{kind:'ground',t:.3}});
lifecycle({dungeonFire:true});
lifecycle({maxDistancePx:0});
lifecycle({areaId:'other'});
lifecycle({embedded:true,embeddedAgeS:.5,projectileFadeS:.1,projectilePersistS:1,fading:true,fadeElapsedS:.1,fadeDurationS:.1});
console.log('Projectile actor index lifecycle: actual update loop invalidates on actor/cover/terrain hits, fire, range, area, embedded retirement, and every new update.');
