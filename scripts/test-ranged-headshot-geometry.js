'use strict';
// Execute production head-zone sampling and the real projectile impact branch
// without WebGL or browser dependencies, including indexed skin deformation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = fs.readFileSync('docs/js/combat/ranged-weapons.js','utf8');
class Vec {
  constructor(x=0,y=0,z=0){this.set(x,y,z);}
  set(x,y,z){Object.assign(this,{x,y,z});return this;}
  clone(){return new Vec(this.x,this.y,this.z);}
  sub(p){return this.set(this.x-p.x,this.y-p.y,this.z-p.z);}
  dot(p){return this.x*p.x+this.y*p.y+this.z*p.z;}
  lengthSq(){return this.dot(this);}
  length(){return Math.sqrt(this.lengthSq());}
  multiplyScalar(s){return this.set(this.x*s,this.y*s,this.z*s);}
  normalize(){return this.multiplyScalar(1/this.length());}
  addScaledVector(p,s){return this.set(this.x+p.x*s,this.y+p.y*s,this.z+p.z*s);}
  lerp(p,t){return this.addScaledVector(p.clone().sub(this),t);}
  cross(p){return this.set(this.y*p.z-this.z*p.y,this.z*p.x-this.x*p.z,this.x*p.y-this.y*p.x);}
  distanceToSquared(p){return this.clone().sub(p).lengthSq();}
  distanceTo(p){return Math.sqrt(this.distanceToSquared(p));}
  fromBufferAttribute(a,i){return this.set(a.getX(i),a.getY(i),a.getZ(i));}
}
const THREE={Vector3:Vec};
const deps={TILE:1,player:{health:100}};
const box={min:new Vec(-1,0,-1),max:new Vec(1,3,1)};
const body={box,width:2,height:3,depth:2};
const window={PNGPlaneAvatar:{
  resolveSkinnedPortraitRoot:n=>n,
  resolveSkinnedPixelWorldPosition:(_n,p)=>new Vec((p.x-50)/50,3-p.y/50,0),
}};
const humanoid={id:'humanoid',health:100,node:{userData:{neckRig:{available:true,detectionMethod:'head-sprite-alpha-centroid',headCentroidPx:{x:50,y:25},headBoundsPx:{left:40,right:60,top:15,bottom:35}}}}};
let poseY=0;
const attr=values=>({count:values.length,getX:i=>values[i][0],getY:i=>values[i][1],getZ:i=>values[i][2]});
const geometry={attributes:{position:attr([[-1,2,0],[1,2,0],[-1,0,0],[1,0,0]]),uv:attr([[0,1],[1,1],[0,0],[1,0]])},index:attr([[0],[2],[1],[2],[3],[1]]),parameters:{width:2,height:2}};
const plane={isSkinnedMesh:true,geometry,localToWorld:v=>v,worldToLocal:v=>v,applyBoneTransform(_i,v){v.y+=poseY;return v;}};
const animal={id:'animal',health:100,creatureKey:'test',avatarRef:{frontPlane:plane},node:{userData:{portraitModelWidth:2,portraitModelHeight:2}}};
window.AnimalChatheadFrame={frameForKind:()=>({frame:{x:.65,y:.1,width:.2,height:.2}})};
const start=source.indexOf('  function segmentHitboxInterval('),stop=source.indexOf('  function actorDebugHitbox(',start);
assert(start>=0 && stop>start);
const block=source.slice(start,stop);
const geometryAPI=new Function('window','THREE','deps','actorHitbox','avatarNodeForActor','positiveNumber', 'const AIM_EPSILON=1e-6, HEADSHOT_MULTIPLIER=2; let lastHeadshot=null; '+block+';return {headshotForImpact,headshotZone,impactPower};')(window,THREE,deps,()=>body,a=>a.node,(...xs)=>xs.find(x=>Number.isFinite(x)&&x>0));
const shot=(actor,x,y,r=.01)=>geometryAPI.headshotForImpact(actor,new Vec(x,y,-2),new Vec(x,y,-.9),r);
assert(shot(humanoid,0,2.5),'centroid shot classifies even on a short step across the body AABB');
assert(!shot(humanoid,0,1.4),'torso is not a headshot');
assert(!shot(humanoid,.6,2.5),'off-center shot is not a headshot');
assert(!shot({...humanoid,node:{userData:{neckRig:{available:true,detectionMethod:'full-avatar-fallback'}}}},0,2.5),'missing head sprite cannot create speculative headshots');
assert(shot(animal,.5,1.6),'authored chathead is on the animal source-right');
assert(!shot(animal,-.5,1.6),'rump is not the head');
poseY=.6;
assert(shot(animal,.5,2.2),'same cached UV samples follow current skin pose');
assert(!shot(animal,.5,1.6),'old unposed head is not a headshot');
assert(!shot({...animal,__targetableHitbox:()=>body},.5,2.2),'prop hitboxes never get headshots');

const a=source.indexOf('  function projectileHit(p, maxSegmentT = 1) {'),z=source.indexOf('\n  // Projectile orientation begins',a);
let cover=null, target=humanoid, damage=[], effects=[], ammo=[];
window.NearbyVolumeCollision={segmentHit:()=>cover};
window.EnchantmentSystem={applyRangedImpact(...args){effects.push(args);}};
deps.damageCreature=(c,n,_x,_y,k,opts)=>{damage.push({n,k,opts});c.health-=n;};
deps.damagePlayer=(n,_x,_y,k,opts)=>{damage.push({n,k,opts});};
const ctx={window,deps,friendlyFireHits:0,lastEvent:'idle',AIM_EPSILON:1e-6,_projectileHitStart:new Vec(),_projectileHitEnd:new Vec(),
  projectileCollisionRadiusWorld:()=>.01,projectileFalloffMultiplier:()=>1,
  nearestHostileHit:()=>({creature:target,interval:{enter:.5}}),
  nearestPlayerCompanionHit:()=>null,actorHitbox:()=>body,segmentHitboxInterval:()=>null,
  playProjectileImpactSfx(){},impactPower:geometryAPI.impactPower,
  applySpecialAmmoDebuff(c,id,m){ammo.push({c,id,m});},
};
const hit=new Function(...Object.keys(ctx),source.slice(a,z)+';return projectileHit;')(...Object.values(ctx));
const projectile={team:'player',itemKey:'bow',prevX:0,x:0,prevY:-2,y:-.9,prevWorldY:2.5,worldY:2.5,def:{damage:10,knockbackPxS:5,rangedType:'crossbow'},knockbackMul:1,afflictionBonuses:{bleedingHealth:.15},specialAmmoId:'shrapnel',footingDamageMultiplier:2,owner:deps.player};
assert.equal(hit(projectile).kind,'actor');
assert.equal(damage[0].n,20);
assert.equal(damage[0].k,10);
assert.equal(damage[0].opts.afflictionBonuses.bleedingHealth,.3);
assert.equal(damage[0].opts.footingDamageMultiplier,2,'Footing derives from already doubled Health payload, not a second multiplier');
assert.equal(effects[0][3],20);
assert.equal(effects[0][4],true);
assert.equal(ammo[0].m,2);
hit({...projectile,prevWorldY:1,worldY:1});
assert.equal(damage[1].n,10);
assert.equal(effects[1][4],false);
cover={t:.2};
assert.equal(hit(projectile).kind,'cover');
assert.equal(damage.length,2,'cover wins before actor and no effects leak through');
assert.equal(effects.length,2);
cover=null;
hit({...projectile,team:'bandit',owner:{health:100}});
assert.equal(damage[2].n,20,'enemy projectiles use the same headshot multiplier');
assert.equal(effects.length,2,'enemy attacks do not use player enchantments');
// A headshot inherits ordinary mastery and its own conditional package.
target.health = 100;
const mastered = { ...projectile, masteryDamageMultiplier: 1.2,
  headshotMastery: { stats: { damageMul: .25, knockbackMul: .5 }, quickBonusAfflictions: { bleedingHealth: .4, woundedStamina: .2 }, quickBonusDebuffs: [{id:'exposed',durationS:12,power:1}] } };
hit(mastered);
assert.equal(damage.at(-1).n,30);
assert.equal(damage.at(-1).k,15);
assert.equal(damage.at(-1).opts.afflictionBonuses.bleedingHealth,1.1);
assert.equal(damage.at(-1).opts.afflictionBonuses.woundedStamina,.4);
assert.equal(damage.at(-1).opts.rangedHeadshotMastery,mastered.headshotMastery);
hit({...mastered,prevWorldY:1,worldY:1});
assert.equal(damage.at(-1).n,12);
assert.equal(damage.at(-1).opts.afflictionBonuses,projectile.afflictionBonuses);
assert.equal(damage.at(-1).opts.rangedHeadshotMastery,null);
assert.equal(mastered.afflictionBonuses.bleedingHealth,.15);
console.log('Ranged head geometry, moving animal skin, impact scaling, mastery isolation and cover precedence passed.');
