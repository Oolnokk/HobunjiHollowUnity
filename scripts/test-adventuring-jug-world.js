'use strict';
// Executes the production bridge with a deterministic scene/physics fixture, not copied jug rules.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
class V{
  constructor(x=0,y=0,z=0){this.set(x,y,z);}
  set(x,y,z){Object.assign(this,{x,y,z});return this;}
  copy(p){return this.set(p.x,p.y,p.z);}
  sub(p){return this.set(this.x-p.x,this.y-p.y,this.z-p.z);}
  multiplyScalar(n){return this.set(this.x*n,this.y*n,this.z*n);}
  length(){return Math.hypot(this.x,this.y,this.z);}
  lerp(p,t){return this.set(this.x+(p.x-this.x)*t,this.y+(p.y-this.y)*t,this.z+(p.z-this.z)*t);}
}
class Obj{
  constructor(){this.children=[];this.position=new V();this.rotation={};this.userData={};this.visible=true;}
  add(o){o.parent=this;this.children.push(o);}
  remove(o){o.parent=null;this.children=this.children.filter(c=>c!==o);}
  traverse(fn){fn(this);for(const child of this.children)child.traverse(fn);}
}
class Geometry{constructor(){this.attributes={};}setAttribute(k,v){this.attributes[k]=v;}dispose(){this.disposed=true;}}
class Attr{constructor(a){this.array=a;}setXYZ(i,x,y,z){this.array.set([x,y,z],i*3);}}
class Material{dispose(){this.disposed=true;}}
class Mesh extends Obj{constructor(g,m){super();this.geometry=g;this.material=m;}}
class Raycaster{
  set(start,d){this.start=start;this.d=d;}
  intersectObject(root){const y=root.testY;if(!Number.isFinite(y)||!this.d.y)return [];const distance=(y-this.start.y)/this.d.y;return distance>=0&&distance<=this.far?[{distance}]:[];}
}
const p={health:50,dodging:false},enemy={health:50},undead={health:50,isMinion:true},upper={health:50},outside={health:50};
let area='ruin',scene=new Obj(),held=true,water=true,wall=false,mouth=new V(.5,1,.5),floor=0,save=[],wet=[],plasm=[],heal=[],hurt=[],doused=0,accepted=0;
let aimRay=null;
let rootMarker=false,markerBypasses=0; // Simulates coarse checkpoint cover independently of genuine walls.
let aim=new V(0,-1,0); // Mutable direction exercises both vertical and angled reticle targeting.
const heldLiquidColors=[]; // Records the local world bridge's tint requests.
const actors=[p,enemy,undead,upper,outside];
const position=a=>({area:a===outside?'farm':area,x:.5,z:.5,y:a===upper?3:floor});
const window={
  CharacterHeldTools:{setJugLiquidColor:color=>heldLiquidColors.push(color)},
  THREE:{Vector3:V,Raycaster,BufferGeometry:Geometry,BufferAttribute:Attr,PointsMaterial:Material,Points:Mesh,PlaneGeometry:Geometry,MeshBasicMaterial:Material,Mesh},
  PersistentGroundFire:{extinguishTile:t=>wet.push(t)},
  HarlyaoLichCombat:{clearPlasmTile:t=>plasm.push(t)},
  KnockbackCollisionImpact:{extinguishInWater:()=>doused++},
  ResourceSystem:{getEffectiveMax:()=>100,applyHealthRecovery:(a,n)=>heal.push([a,n])},
  DamageAuthority:{hit:(a,n,x,y,k,o)=>hurt.push([a,n,o])},
  RangedWeapons:{traceLiquidSegment(a,b,sourceTile){
    if(sourceTile){assert.equal(sourceTile.x,0);assert.equal(sourceTile.z,0);markerBypasses++;}
    const markerBlocks=rootMarker&&!sourceTile;
    const y=wall?.95:markerBlocks?.9:floor;
    if(a.y>=y&&b.y<y)return {kind:wall||markerBlocks?'solid-tile':floor?'floor':'ground',t:(a.y-y)/(a.y-b.y),y};return null;
  }},
};
const context=vm.createContext({window,console});
for(const file of ['adventuring-jug.js','adventuring-jug-world.js'])vm.runInContext(fs.readFileSync('docs/js/'+file,'utf8'),context);
const jug=window.AdventuringJug;
jug.init({tileSize:64,getPlayer:()=>p,getArea:()=>area,getScene:()=>scene,isHolding:()=>held,getMouth:()=>mouth,getAim:()=>aim,getAimRay:()=>aimRay,isWaterTile:()=>water,
  saveState:s=>save.push(s),actorsInArea:()=>actors,actorTile:position,actorArea:a=>position(a).area,dodgeSupportY:()=>floor,canEscape:()=>true});
function perform(action){
  if(!jug.use(action))return false;
  jug.advancePose(10); // Slow frame pins exact strike; no premature expenditure.
  const result=jug.releasePose();
  assert.equal(jug.releasePose(),false,'Repeated render/strike notification cannot expend again');
  jug.advancePose(10); // Return to neutral; projectiles remain independent.
  return result;
}
// A ruin basin's tagged water surface is a real source even without river terrain.
water=false;const waterBasin=new Obj();waterBasin.userData.adventuringLiquidSource='water';waterBasin.testY=.8;scene.add(waterBasin);
aim=new V(1,0,0);aimRay={origin:new V(.5,3,.5),direction:new V(0,-1,0)}; // Fixed-distance aim misses; exact reticle ray selects the water opening.
assert(perform('jug_pour'),'marked basin surface fills ordinary water');
assert.equal(jug.debug().liquid,'water');assert.equal(jug.debug().units,12);
assert.equal(heldLiquidColors.at(-1),0x89c9ff);
jug.restore(enemy,{liquid:'lifeWater',units:1});
assert.deepEqual(heldLiquidColors,[0x89c9ff],'another actor cannot change the local jug sprite');
scene.remove(waterBasin);aimRay=null;aim=new V(0,-1,0);jug.restore(p,{liquid:null,units:0});water=true;
assert.equal(heldLiquidColors.at(-1),null,'restoring an empty save selects the empty sprite');
assert(perform('jug_pour'),'ordinary source fills jug');
assert.equal(jug.debug().units,12);
assert.equal(perform('jug_pour'),false,'full refill is not a pour');
assert.equal(jug.debug().units,12);
water=false;
let bandageCancels=0; // Accepted direct jug actions interrupt only once, rejected overlaps do not.
window.BandageSystem={cancel(reason,detail){assert.equal(reason,'action');assert.equal(detail.action,'jug_pour');bandageCancels++;}};
assert.equal(jug.isGestureActive(),false);
assert(jug.use('jug_pour'));
assert.equal(jug.isGestureActive(),true);
assert.equal(jug.use('jug_splash'),false,'No overlapping liquid gestures');
assert.equal(bandageCancels,1);
delete window.BandageSystem;
assert.equal(jug.debug().units,12,'Windup spends no units');
const idle=jug.advancePose(0);assert.equal(idle.pitch,90);
const mid=jug.advancePose(.12);assert(mid.pitch>90&&mid.pitch<205);
assert.equal(jug.releasePose(),false,'No early strike');
held=false;jug.update(.01);held=true;
assert.equal(jug.isGestureActive(),false);
assert.equal(jug.releasePose(),false,'Stowing cancels a pending pour');
assert.equal(jug.debug().units,12);
assert(jug.use('jug_pour'));jug.advancePose(10); // Strike pose exists, but the mouth has not been committed.
jug.cancelGesture('tool-switch');
assert.equal(jug.releasePose(),false,'Switching tools between sample and commit spends nothing');
assert.equal(jug.debug().units,12);
assert(perform('jug_pour'));
assert.equal(jug.debug().units,11);
assert.equal(wet.length,0,'no effect before droplet impact');
jug.update(.6);
assert.equal(wet.length,1);
assert.equal(wet[0].y,0);
jug.update(.6);assert.equal(wet.length,1,'impact resolves exactly once');
wall=true;
assert(perform('jug_pour'));jug.update(.6);assert.equal(wet.length,1,'solid obstruction blocks liquid from the floor behind it');
wall=false;
aim=new V(.95,-Math.sqrt(1-.95*.95),0);
assert(perform('jug_pour'));jug.update(1.2);
assert.equal(wet.at(-1).x,3,'Gravity-compensated pour reaches the distant tile selected by the reticle');
aim=new V(0,-1,0);
jug.restore(p,{liquid:'water',units:3});
const receiver=new Obj();receiver.testY=.8;scene.add(receiver);
const unregister=jug.registerReceptacle({root:receiver,area,accept:(l,n)=>{accepted+=n;return n;}});
assert(perform('jug_empty'));jug.update(.6);assert.equal(accepted,3);assert.equal(jug.debug().units,0);
unregister();scene.remove(receiver);
// A receiver removed after release cannot receive an old flight's contents.
jug.restore(p,{liquid:'water',units:2});scene.add(receiver);
const retire=jug.registerReceptacle({root:receiver,area,accept:(l,n)=>{accepted+=n;return n;}});
assert(perform('jug_empty'));retire();jug.update(.6);assert.equal(accepted,3);scene.remove(receiver);
jug.restore(p,{liquid:'water',units:1});held=false;p.dodging=true;
assert.equal(heldLiquidColors.at(-1),0x89c9ff,'restoring a filled save restores its tint');
assert(jug.beginDodge(p));assert.equal(jug.beginDodge(p),false);assert.equal(doused,1);assert.equal(jug.debug().units,0);
assert.equal(heldLiquidColors.at(-1),null,'spending the last belt unit clears the tint while stowed');
assert(jug.dodgeProtected(p,area),'last unit protects complete roll');
jug.dodgeStep(p,32,32,96,32);assert(wet.some(t=>t.x===1));
p.dodging=false;jug.update(.01);assert(!jug.dodgeProtected(p,area));
held=true;const basin=new Obj();basin.userData.lifeTotemAuthoritativeLiquidMaterial=true;basin.testY=.8;scene.add(basin);
assert(perform('jug_pour'));assert.equal(jug.debug().liquid,'lifeWater');assert.equal(jug.debug().units,6);scene.remove(basin);
// Elevated wilderness basin within its own coarse checkpoint tile: exact aim and reach.
const checkpoint=new Obj();checkpoint.userData.rootTotemLocation={mapId:area,x:0,y:0};checkpoint.add(basin);scene.add(checkpoint);
rootMarker=true;floor=.42;basin.testY=.8;aimRay={origin:new V(.5,3,.5),direction:new V(0,-1,0)};
jug.restore(p,{liquid:null,units:0});wall=true;
assert.equal(perform('jug_pour'),false,'real wall still blocks an aimed refill');assert.equal(jug.debug().units,0);
jug.restore(p,{liquid:'water',units:3});
assert.equal(perform('jug_pour'),false,'blocked deliberate refill cannot spend existing water');assert.equal(jug.debug().units,3);assert.equal(jug.debug().flights,0);
wall=false;assert.equal(perform('jug_pour'),false,'cannot switch liquid types without emptying');assert.equal(jug.debug().units,3);
jug.restore(p,{liquid:null,units:0});
assert(perform('jug_pour'),'aimed elevated Root Totem basin ignores only its coarse marker');assert.equal(jug.debug().units,6);assert(markerBypasses>0);
assert.equal(jug.debug().lastTrace.accepted,true);
assert.equal(perform('jug_pour'),false,'full aimed refill does not pour');assert.equal(jug.debug().units,6);
const beforeBypass=markerBypasses;aimRay=null;jug.restore(p,{liquid:null,units:0});
assert.equal(perform('jug_pour'),false,'unaimed pour cannot bypass checkpoint cover');assert.equal(markerBypasses,beforeBypass);
aimRay={origin:new V(.5,5,.5),direction:new V(0,-1,0)};mouth=new V(.5,4,.5);
assert.equal(perform('jug_pour'),false,'distant aimed source cannot use the marker exception');assert.equal(markerBypasses,beforeBypass);
mouth=new V(.5,1,.5);aimRay=null;scene.remove(checkpoint);rootMarker=false;floor=0;jug.restore(p,{liquid:'lifeWater',units:6});
assert.equal(heldLiquidColors.at(-1),0x8affb7);
held=false;p.dodging=true;assert.equal(jug.beginDodge(p),false,'Life Water never powers belt dodge');p.dodging=false;held=true;
assert(perform('jug_pour'));jug.update(.6);assert(jug.isConsecrated({area,x:0,z:0,y:0}));assert.equal(plasm.length,1);
jug.update(0);jug.update(0);assert.equal(heal.length,0);
jug.update(1.1);assert.equal(heal.length,2);assert.equal(hurt.length,1);assert.equal(hurt[0][0],undead);assert.equal(hurt[0][2].noStagger,true);
assert(jug.escapeTarget(undead));assert(!jug.escapeTarget(enemy));
assert(!jug.isConsecrated({area,x:0,z:0,y:3}));assert(!jug.isConsecrated({area:'farm',x:0,z:0,y:0}));
jug.update(20);assert(!jug.isConsecrated({area,x:0,z:0,y:0}));
floor=3;mouth=new V(.5,4,.5);assert(perform('jug_pour'));jug.update(.6);assert(jug.isConsecrated({area,x:0,z:0,y:3}));assert(!jug.isConsecrated({area,x:0,z:0,y:0}));
assert(perform('jug_pour'));const before=wet.length;area='farm';scene=new Obj();jug.update(.6);assert.equal(wet.length,before,'area change cancels in-flight effects');
assert.equal(jug.debug().flights,0);assert.equal(jug.debug().activeConsecratedTiles,0);
// Distinct motion endpoints, exact release time, and return to the same upright neutral.
jug.restore(p,{liquid:'water',units:12});area='farm';held=true;water=false;
for(const [action,pitch,units] of [['jug_splash',158,11],['jug_empty',265,0]]){
  assert(jug.use(action));
  const strike=jug.advancePose(100);assert.equal(strike.pitch,pitch);
  assert(jug.releasePose());assert.equal(jug.debug().units,units);
  assert.equal(jug.advancePose(100).pitch,90);
  jug.update(3);
}
console.log('PASS jug world bridge: sources, first impact, receiver, roll, life-water, gesture timing and scene ownership');
