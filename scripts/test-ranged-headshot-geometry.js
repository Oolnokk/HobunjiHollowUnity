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
class Box {
  constructor(min,max){this.min=min;this.max=max;}
  clone(){return new Box(this.min.clone(),this.max.clone());}
  union(other){for(const k of ['x','y','z']){this.min[k]=Math.min(this.min[k],other.min[k]);this.max[k]=Math.max(this.max[k],other.max[k]);}return this;}
  getSize(out){return out.set(this.max.x-this.min.x,this.max.y-this.min.y,this.max.z-this.min.z);}
  getCenter(out){return out.set((this.min.x+this.max.x)/2,(this.min.y+this.max.y)/2,(this.min.z+this.max.z)/2);}
}
const THREE={Vector3:Vec,Box3:Box};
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
const nodeStart=source.indexOf('  function avatarNodeForActor('), nodeEnd=source.indexOf('  function positiveNumber(',nodeStart);
assert(nodeStart>=0 && nodeEnd>nodeStart);
const actorNode=new Function('deps',source.slice(nodeStart,nodeEnd)+';return avatarNodeForActor;')(deps); // Use actual actor wrappers for hostile integration cases.
const geometryAPI=new Function('window','THREE','deps','actorHitbox','avatarNodeForActor','positiveNumber', 'const AIM_EPSILON=1e-6, HEADSHOT_MULTIPLIER=2, RANGED_POWER_SCALE=1; let lastHeadshot=null; '+block+';return {headshotForImpact,headshotZone,impactPower};')(window,THREE,deps,()=>body,a=>a.node||actorNode(a),(...xs)=>xs.find(x=>Number.isFinite(x)&&x>0));
const shot=(actor,x,y,r=.01)=>geometryAPI.headshotForImpact(actor,new Vec(x,y,-2),new Vec(x,y,-.9),r);
assert(shot(humanoid,0,2.5),'centroid shot classifies even on a short step across the body AABB');

// Exercise the actual hostile avatar metadata producer and actor avatarRef
// lookup, rather than constructing an idealized rig with the detection tag.
const banditSource = fs.readFileSync('docs/js/combat/combat-bandit.js','utf8');
const rigStart = banditSource.indexOf('      group.userData.sourceCanvas = originalHeadRigFront;');
const rigEnd = banditSource.indexOf('\n    }\n    if (roster.specialLichId',rigStart);
assert(rigStart >= 0 && rigEnd > rigStart,'locate the live hostile rig metadata producer');
const buildHostileRig = new Function('window','headPixels','neckPivotPx', `
  const group = {isObject3D:true,userData:{portraitModelWidth:2,portraitModelHeight:3}};
  const originalHeadRigFront = {width:100,height:150};
  const frontNeckSkin = {neckLocal:{x:0,y:0},mesh:{isSkinnedMesh:true,skeleton:{bones:[{}]}}};
  const headGate = null, headMaskCanvas = null, roster = {appearance:{speciesId:'test'}};
  ${banditSource.slice(rigStart,rigEnd)}
  return group;
`);
const detected = {method:'head-sprite-alpha-centroid',centroidPx:{x:50,y:25},boundsPx:{left:40,right:60,top:15,bottom:35}};
const hostile = {id:'hostile',health:100,isBandit:true,avatarRef:{group:buildHostileRig(window,detected,{x:50,y:35})}};
assert.equal(actorNode(hostile),hostile.avatarRef.group,'combatant resolves the actual avatarRef group');
assert(shot(hostile,0,2.5),'actual hostile rig metadata enables humanoid headshots');
assert(!shot(hostile,0,1.4),'hostile torso does not become a headshot');
assert(!shot(hostile,.6,2.5),'off-center hostile hit is not a headshot');
assert.equal(geometryAPI.impactPower({itemKey:'crossbow'},hostile,new Vec(0,2.5,-2),new Vec(0,2.5,-.9),.01).multiplier,2);
const fallbackHostile = {...hostile,avatarRef:{group:buildHostileRig(window,{method:'full-avatar-fallback',centroidPx:{x:50,y:25},boundsPx:null},{x:50,y:25})}};
assert(!shot(fallbackHostile,0,2.5),'fallback pivot is not a real hostile head');
const missingHostile = {...hostile,avatarRef:{group:buildHostileRig(window,null,{x:50,y:25})}};
assert(!shot(missingHostile,0,2.5),'missing head mask cannot award a headshot');

// Run the actual cached broad-phase builder with a separately placed rider.
// No render or GPU skinning is needed for the coarse component volumes.
{
  const broadStart=source.indexOf('  function avatarNodeForActor('), broadEnd=source.indexOf('  // Cache the five authored UV samples',broadStart);
  assert(broadStart>=0&&broadEnd>broadStart);
  const broadDeps={TILE:1,player:{},getFrameSerial:()=>1};
  const broad=new Function('THREE','deps','performance','const AIM_EPSILON=1e-6,HITBOX_MIN_DEPTH_TILES=.2,ACTOR_HITBOX_CACHE_MS=16,actorHitboxCache=new WeakMap();let actorHitboxReuses=0,actorHitboxBuilds=0;'+source.slice(broadStart,broadEnd)+';return {actorHitbox,segmentHitboxInterval};')(THREE,broadDeps,{now:()=>1});
  const group={isObject3D:true,userData:{portraitModelWidth:1,portraitModelHeight:1,portraitVerticalPlacementRatio:.5},position:new Vec(0,.5,0),scale:new Vec(1,1,1),getWorldPosition(out){return out.set(this.position.x,this.position.y,this.position.z);},getWorldScale(out){return out.set(1,1,1);}};
  const rider={userData:{portraitModelWidth:1,portraitModelHeight:1},position:new Vec(1.5,2,0),scale:new Vec(1,1,1),parent:group};
  const riderPlane={parent:rider,position:new Vec(),scale:new Vec(1,1,1),getWorldPosition(out){return out.set(rider.position.x,rider.position.y,rider.position.z);},getWorldScale(out){return out.set(1,1,1);}};
  rider.userData.neckRig={...hostile.avatarRef.group.userData.neckRig,skinnedPlane:riderPlane};
  const mounted={health:100,isBandit:true,avatarRef:{group,riderMount:{upper:rider}}};
  const first=broad.actorHitbox(mounted);
  assert.equal(first.parts.length,2);
  const crosses=(x,y,hitbox)=>broad.segmentHitboxInterval(new Vec(x,y,-2),new Vec(x,y,2),hitbox,.01);
  assert(crosses(1.5,2,first),'elevated rider receives projectile contacts');
  assert(crosses(0,.5,first),'existing lower body remains hittable');
  assert(!crosses(.75,1.25,first),'gap between components does not register a phantom hit');
  assert.equal(broad.actorHitbox(mounted),first,'unchanged compound pose reuses cache');
  rider.position.y=3;
  const moved=broad.actorHitbox(mounted);
  assert(moved!==first,'rider pose changes invalidate even within the same frame');
  assert(crosses(1.5,3,moved));
  assert(!crosses(1.5,2,moved));
  const realResolver=window.PNGPlaneAvatar.resolveSkinnedPixelWorldPosition;
  window.PNGPlaneAvatar.resolveSkinnedPixelWorldPosition=(root,p)=>{
    assert.equal(root,rider,'head sampling uses the real upper-body root');
    return new Vec(rider.position.x+(p.x-50)/50,rider.position.y+(25-p.y)/50,0);
  };
  const mountedGeometry=new Function('window','THREE','deps','actorHitbox','avatarNodeForActor','positiveNumber','const AIM_EPSILON=1e-6, HEADSHOT_MULTIPLIER=2;let lastHeadshot=null;'+block+';return {headshotForImpact};')(window,THREE,broadDeps,broad.actorHitbox,actorNode,(...xs)=>xs.find(x=>Number.isFinite(x)&&x>0));
  assert(mountedGeometry.headshotForImpact(mounted,new Vec(1.5,3,-2),new Vec(1.5,3,-.49),.01),'actual elevated rider head is classified');
  assert(!mountedGeometry.headshotForImpact(mounted,new Vec(0,.5,-2),new Vec(0,.5,-.49),.01),'lower-body shot is not a rider headshot');
  // This ray crosses the lower body, then would reach the displaced head if
  // extended. A hit on the first component must not tunnel into the second.
  assert(!mountedGeometry.headshotForImpact(mounted,new Vec(-.6,-.5,0),new Vec(.1,.667,0),.01),'lower-body impact cannot become an extended-ray headshot');
  assert(!mountedGeometry.headshotForImpact(mounted,new Vec(-.6,-.5,0),new Vec(1.5,3,0),.01),'lower body takes precedence even on a long projectile sweep');
  window.PNGPlaneAvatar.resolveSkinnedPixelWorldPosition=realResolver;
}

assert(!shot(humanoid,0,1.4),'torso is not a headshot');
assert(!shot(humanoid,.6,2.5),'off-center shot is not a headshot');
assert(!shot({...humanoid,node:{userData:{neckRig:{available:true,detectionMethod:'full-avatar-fallback'}}}},0,2.5),'missing head sprite cannot create speculative headshots');
assert(shot(animal,.5,1.6),'authored chathead is on the animal source-right');
assert(!shot(animal,-.5,1.6),'rump is not the head');
poseY=.6;
assert(shot(animal,.5,2.2),'same cached UV samples follow current skin pose');
assert(!shot(animal,.5,1.6),'old unposed head is not a headshot');
assert(!shot({...animal,__targetableHitbox:()=>body},.5,2.2),'prop hitboxes never get headshots');

const a=source.indexOf('  function projectileHit('),z=source.indexOf('\n  // Projectile orientation begins',a);
let cover=null, target=hostile, damage=[], effects=[], ammo=[];
window.NearbyVolumeCollision={segmentHit:()=>cover};
window.EnchantmentSystem={applyRangedImpact(...args){effects.push(args);}};
deps.damageCreature=(c,n,_x,_y,k,opts)=>{damage.push({n,k,opts});c.health-=n;};
deps.damagePlayer=(n,_x,_y,k,opts)=>{damage.push({n,k,opts});};
const ctx={RANGED_POWER_SCALE:1,window,deps,friendlyFireHits:0,lastEvent:'idle',AIM_EPSILON:1e-6,_projectileHitStart:new Vec(),_projectileHitEnd:new Vec(),
  projectileCollisionRadiusWorld:()=>.01,projectileFalloffMultiplier:()=>1,
  nearestHostileHit:()=>({creature:target,interval:{enter:.5}}),
  nearestPlayerCompanionHit:()=>null,actorHitbox:()=>body,segmentHitboxInterval:()=>null,
  playProjectileImpactSfx(){},impactPower:geometryAPI.impactPower,
  applySpecialAmmoDebuff(c,id,m){ammo.push({c,id,m});},
};
const hit=new Function(...Object.keys(ctx),source.slice(source.indexOf('  function projectileTargetEligible('),source.indexOf('  function stagedTargetHit(')) + source.slice(a,z)+';return projectileHit;')(...Object.values(ctx));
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
assert.deepEqual(damage.at(-1).opts.afflictionBonuses,projectile.afflictionBonuses); // This harness runs at scale 1.
assert.equal(damage.at(-1).opts.rangedHeadshotMastery,null);
assert.equal(mastered.afflictionBonuses.bleedingHealth,.15);

 // Quick-throw uses the same snapshotted ranged mastery payload as a normal
 // shot, but classifies its first physically accepted actor contact as a headshot.
target.health = 100;
const quickThrow = { ...mastered, itemKey:'dagger', forceHeadshot:true, prevWorldY:1, worldY:1 };
const beforeQuickDamage = damage.length, beforeQuickEffects = effects.length, beforeQuickAmmo = ammo.length;
cover = {t:.2};
assert.equal(hit(quickThrow).kind,'cover');
assert.equal(damage.length,beforeQuickDamage,'blocked Quick-throw cannot proc mastery');
assert.equal(effects.length,beforeQuickEffects,'blocked Quick-throw cannot proc ranged enchantments');
assert.equal(ammo.length,beforeQuickAmmo,'blocked Quick-throw cannot apply ammo effects');
cover = null;
assert.equal(hit(quickThrow).kind,'actor');
assert.equal(damage.at(-1).n,30,'Quick-throw combines Attack and Headshot damage once');
assert.equal(damage.at(-1).k,15);
assert.equal(damage.at(-1).opts.headshot,true);
assert.equal(damage.at(-1).opts.rangedHeadshotMastery,mastered.headshotMastery);
assert.equal(damage.at(-1).opts.afflictionBonuses.bleedingHealth,1.1);
assert.equal(effects.at(-1)[4],true,'the same accepted Quick-throw impact activates headshot enchantments');
assert.equal(ammo.at(-1).m,2);
assert.equal(mastered.afflictionBonuses.bleedingHealth,.15,'shared volley payload stays immutable');

console.log('Ranged head geometry, moving animal skin, impact scaling, mastery isolation and cover precedence passed.');


 // Verify the real mastery owner and both accepted resource transactions.
const vm = require('node:vm');
{
  let spent = 0, rank = 5;
  const listeners = {};
  const profile = {};
  const w = { Combat: { deps: { toolMasteryLevel: () => rank,
    weaponDamageTypeForTool: key => key.startsWith('kylie') ? 'blunt' : 'sharp',
    spendMotesOfProwess: cost => { spent += cost; return true; } } },
    EnchantmentSystem: { rangedKey: key => key + '::ranged', getMasteryPowerMultiplier: key => key.endsWith('::ranged') ? .5 : 1 },
    __hobunjiPlayerProfile: profile };
  vm.runInNewContext(fs.readFileSync('docs/js/combat/combat-progression.js', 'utf8'), {
    window: w, document: { addEventListener: (name, cb) => listeners[name] = cb }, localStorage: { getItem: () => null }
  });
  const api = w.CombatProgression;
  assert.equal(api.getRangedEffects('crossbow', 'rangedAttack'), null, 'empty tracks allocate no shot package');
  rank = 1;
  assert.equal(api.choose('crossbow', 'rangedAttack', 2, 0), false);
  assert.equal(spent, 0);
  rank = 5;
  for (const key of ['crossbow','kylie_copper','bshuakauitl_copper']) for (const id of ['rangedAttack','rangedHeadshot']) for (let level = 1; level <= 5; level++) {
    const row = api.getTreeForTool(key,id)[level-1];
    const idx = row.findIndex((_,i) => api.isOptionUnlocked(key,id,level,i));
    assert(idx >= 0, key + ' has a default choice at every rank');
    assert(api.choose(key,id,level,idx));
  }
  assert.equal(spent,90);
  const blowgun = api.getTreeForTool('bshuakauitl_copper','rangedAttack')[0];
  assert(blowgun.some(x => x.afflictions?.bruisedHealth));
  assert(blowgun.some(x => x.afflictions?.bleedingHealth));
  assert(blowgun.some(x => x.afflictions?.scentMarkedHealth));
  assert(api.getTreeForTool('kylie_copper','rangedAttack')[0].every(x => !x.afflictions?.bleedingHealth));
  assert.equal(api.getUnlockedLevel('crossbow','swingCombo'),0,'melee and ranged selections remain independent');
  assert.equal(api.getRangedEffects('crossbow','rangedAttack').afflictions.bleedingHealth,
    Array.from({length:5},(_,i)=>api.getChosenOption('crossbow','rangedAttack',i+1).afflictions?.bleedingHealth||0).reduce((a,b)=>a+b,0)*.5);
  assert.equal(Object.keys(api.getRangedEffects('crossbow','rangedHeadshot').afflictions).length,0);
  assert(api.getRangedEffects('crossbow','rangedHeadshot').quickBonusAfflictions.bleedingHealth > 0);
  assert.equal(typeof profile.abilityProgression.crossbow.rangedAttack[1],'string');
  const saved = JSON.parse(JSON.stringify(profile));
  listeners.hobunjiPlayerReady({detail:saved});
  assert.equal(api.getChosenOption('crossbow','rangedAttack',1).effectId,saved.abilityProgression.crossbow.rangedAttack[1]);
  const preview = api.beginPreview('crossbow','rangedAttack',1,1);
  assert(preview);
  assert(api.getRangedEffects('crossbow','rangedAttack').afflictions.woundedStamina > 0);
  api.endPreview(preview);
  assert.equal(spent,90,'previews never purchase mastery');
}
{
  const c = { console, performance:{now:()=>1000}, CustomEvent:class{}, dispatchEvent(){}, GameRandom:{random:()=>1} };
  c.window=c;
  vm.createContext(c);
  vm.runInContext(fs.readFileSync('docs/js/combat/resource-system.js','utf8'),c);
  const R=c.ResourceSystem;
  const shooter={x:0,y:0}, calls=[];
  c.Combat={deps:{player:shooter}};
  c.WorldPopupText={showHeadshotCallout:(target,attacker)=>calls.push({target,attacker})};
  const actor=()=>{const e={health:100,maxHealth:100,stamina:100,maxStamina:100,footing:100,maxFooting:100,afflictions:{}};R.initEntity(e);return e;};
  const mastery={quickBonusInstantEffects:[{id:'bleedout',amount:6,power:1}],quickBonusDebuffs:[{id:'exposed',durationS:12,power:1}]};
  const options={attacker:shooter,ranged:true,headshot:true,rangedHeadshotMastery:mastery,attackPower:10,afflictionBonuses:{bleedingHealth:1}};
  const checkAccepted=()=>{
    const before=calls.length;
    let e=actor();
    R.applyDamage(e,10,options);
    assert.equal(e.health,90,'Bleedout may not consume the current shot’s new buildup');
    assert.equal(R.getAffliction(e,'bleedingHealth'),10);
    assert.equal(R.getTimedDebuff(e,'exposed').stacks,16);
    assert.equal(calls.length,before+1,'one accepted headshot produces one callout');
    e=actor();R.addAffliction(e,'bleedingHealth',8);R.applyDamage(e,10,options);
    assert.equal(e.health,82,'existing Bleeding is realized before fresh buildup');
    assert.equal(R.getAffliction(e,'bleedingHealth'),10);
    e=actor();R.addEnhancedResource(e,'mirroredHealth',40);R.applyDamage(e,10,options);
    assert.equal(e.health,100,'shield absorbs raw damage');
    assert.equal(R.getTimedDebuff(e,'exposed').stacks,16,'shielded but accepted headshots still grant mastery');
    assert.equal(calls.length,before+3);
    e=actor();R.applyDamage(e,10,{...options,headshot:false});
    assert.equal(R.getTimedDebuff(e,'exposed'),null);
    assert.equal(calls.length,before+3,'body shots never proc the headshot package');
    R.applyDamage(e,0,options);
    assert.equal(calls.length,before+3,'zero-damage rejected contact does not spawn a callout');
    c.RomanceFamily={isProtectedFamilyChild:()=>true};R.applyDamage(e,10,options);delete c.RomanceFamily;
    assert.equal(calls.length,before+3,'protected target never accepts the hit');
  };
  checkAccepted();
  const core=fs.readFileSync('docs/js/combat/combat-core.js','utf8');
  const start=core.indexOf('// Alcohol / drunken-affliction integration'),end=core.indexOf('  RS.spendStamina = function drunkenAwareSpendStamina',start);
  assert(start>=0&&end>start);
  vm.runInContext(core.slice(start,end)+'\n})();',c);
  checkAccepted(); // The live Drunken Health adapter must preserve the same semantics.
}
console.log('Ranged mastery purchase, save identity, preview, accepted resource transactions and callout isolation passed.');

// A rejected collision still stops the projectile but grants no impact effects.
{
  const prevDamage = deps.damageCreature;
  deps.damageCreature = () => false;
  const effectsBefore = effects.length, ammoBefore = ammo.length;
  assert.equal(hit(projectile).rejected,true);
  assert.equal(effects.length,effectsBefore);
  assert.equal(ammo.length,ammoBefore);
  deps.damageCreature = prevDamage;
}
