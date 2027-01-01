'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const read=p=>fs.readFileSync(p,'utf8');
const resource=read('docs/js/combat/resource-system.js');
function ids(name){const a=resource.indexOf('const '+name+' ='),b=resource.indexOf(name==='TIMED_DEBUFFS'?'\n  });':'\n  };',a);assert.ok(a>=0&&b>a);return [...resource.slice(a,b).matchAll(/^    ([A-Za-z]\w*):\s*(?:Object\.freeze\()?\{/gm)].map(m=>m[1]);}
const extensions=['drunkenFooting','drunkenHealth','corrodedHealth','woundedHealth','scentMarkedHealth'];
const late=read('docs/js/combat/combat-core.js')+read('docs/js/combat/combat-corroded-health.js')+read('docs/js/amphibious-fishing.js');
for(const id of extensions)assert.ok(late.includes(id),'extension removed: '+id);
const expected=[...ids('AFFLICTIONS'),...ids('TIMED_DEBUFFS'),...extensions,'exhausted','blackStamina',].sort(); // Generated per attack type.
const base='docs/config/particle-effects/',manifest=JSON.parse(read(base+'affliction-library.json')),window={};
vm.runInNewContext(read('docs/js/particle-anatomy.js'),{window});
assert.deepEqual(manifest.entries.map(e=>e.id).sort(),expected);
assert.deepEqual(manifest.entries.filter(e=>e.gameplayCycle).map(e=>e.id).sort(),['blackStamina','bleedingHealth']);
const bundled=[]; // Exact parity with editor JSON; fail CI if an authored export is replaced without regeneration.
vm.runInNewContext(read('docs/js/status-vfx-recipes.js'),{window:{ParticleCompositor:{register(id,recipe){assert.equal(id,recipe.id);bundled.push(JSON.parse(JSON.stringify(recipe)));}}}});
const livePaths=manifest.entries.flatMap(e=>[...(e.gameplayCycle?[e.path]:[]),...(e.instantPath?[e.instantPath]:[])]);
assert.equal(bundled.length,7);assert.deepEqual(bundled,livePaths.map(p=>JSON.parse(read(base+p))));
for(const entry of manifest.entries){const recipe=JSON.parse(read(base+entry.path));assert.equal(recipe.id,entry.recipe);assert.ok(recipe.layers.length&&entry.metaphor);for(const layer of recipe.layers){assert.ok(window.ParticleAnatomy.IDS.includes(layer.anchor),entry.id+' invalid anchor '+layer.anchor);for(const id of layer.anchors||[])assert.ok(window.ParticleAnatomy.IDS.includes(id),entry.id+' invalid anchor '+id);}}
// Preserve the human-authored Infected Stamina vomit burst exported from the editor.
const vomit=JSON.parse(read(base+'afflictions/infectedStamina-burst.json'));
assert.equal(vomit.effectMode,'instant');
assert.equal(vomit.layers[0].anchor,'mouth');
assert.equal(vomit.layers[0].distribution,'cone');
assert.deepEqual(vomit.layers[0].rotation,[0,-90,-90]);
assert.equal(vomit.layers[0].start,.2);
assert.equal(vomit.layers[0].life,1);
assert.equal(vomit.layers[0].gravity,4);
assert.equal(vomit.layers[0].spin,0);
assert.equal(vomit.layers[0].outline2D,false);
assert.equal(vomit.layers[0].opacity,.75);
assert.equal(vomit.layers[0].burst,7);
assert.equal(vomit.layers[0].size,.14);
// Exhaustion is a short expanding mouth puff, not falling sweat.
const puff=JSON.parse(read(base+'afflictions/blackStamina.json')).layers[0];
assert.equal(puff.anchor,'mouth');assert.deepEqual(puff.anchors,[]);assert.equal(puff.magicId,'air-puff');
assert.ok(puff.gravity<0&&puff.speed>0&&puff.glow===0&&puff.rate>0&&puff.burst===0);
assert.equal(puff.blend,'normal');assert.equal(puff.opacityCurve.at(-1),0);assert.ok(puff.sizeCurve.at(-1)>puff.sizeCurve[0]);
vm.runInNewContext(read('docs/js/actor-surface-effects.js'),{window});
vm.runInNewContext(read('docs/js/particle-compositor.js'),{window});
// Authored pre-softening visual tuning is retained; only the outlines are disabled.
for(const entry of manifest.entries){
  const recipe=window.ParticleCompositor.normalize(JSON.parse(read(base+entry.path)));
  const {particles,sprites}=window.ParticleCompositor.capacityFor(recipe);
  for(const l of recipe.layers.filter(l=>l.enabled))assert.equal(l.outline2D,false);
  assert.equal(recipe.surfaces.length,0,entry.id+' must not paint surfaces');
  assert.ok(particles<=12&&sprites<=20,entry.id+' cannot fit all its anchors/layers into the live status budget');
  if(entry.instantPath)assert.equal(JSON.parse(read(base+entry.instantPath)).effectMode,'instant');
}
for(const id of ['bruisedHealth','congealedHealth','enfeebled','inhibited']){
  const recipe=JSON.parse(read(base+'afflictions/'+id+'.json'));
  assert.ok(!recipe.surfaces?.length&&recipe.layers.every(l=>l.enabled===false),id+' must be silent');
}
for(const id of ['drunkenFooting','drunkenHealth','shamblingFooting','knockdown','exhausted','sicced','falseBearing','lingering','aggravated']){
  const recipe=JSON.parse(read(base+'afflictions/'+id+'.json'));
  assert.ok(!recipe.surfaces?.length&&recipe.layers.every(l=>l.enabled===false),id+' must have neither particles nor paint');
}
const blood=JSON.parse(read(base+'afflictions/bleedingHealth.json'));
assert.equal(blood.layers[0].opacity,.8);assert.equal(blood.layers[0].rate,5);
// Preserve the player-authored editor exports, including blood size, spread radius and squirt orientation.
assert.equal(blood.layers[0].size,.06);assert.equal(blood.layers[0].radius,.2);
const woundBurst=JSON.parse(read(base+'afflictions/woundedStamina-burst.json'));
assert.equal(woundBurst.effectMode,'instant');assert.deepEqual(woundBurst.layers[0].rotation,[0,-90,-70]);
assert.equal(woundBurst.layers[0].burst,9);assert.equal(woundBurst.layers[0].inheritRotation,true);
// The individual-status variant never paints the former wound/fissure recipes.
for(const id of ['bleedingHealth','woundedStamina','woundedHealth','rentHealth','veilmarkedHealth','brittle']){
  const recipe=JSON.parse(read(base+'afflictions/'+id+'.json'));
  assert.ok(!recipe.surfaces?.length,id+' must not paint cuts');
}
const statusSource=read('docs/js/status-vfx.js');
assert.doesNotMatch(statusSource,/HobunjiCharacterSpine|setInjury|updatePosture|fullPortraitCuts|bodySpaceCuts|ActorSurfaceEffects/);
console.log(expected.length+' authored status recipes cover all core and extension resource definitions');


// Exercise the live status owner, not just the recipe schema. All operations use a synthetic scene and clock.
(async()=>{
  let time=1000,tick,enabled=false,plays=0,clears=0,applies=0,lastOptions;
  const requested=[],played=[],bursts=[]; // Verify the exact live recipe allowlist and independent action bursts.
  const scene={},otherScene={},root={parent:scene,getWorldPosition(){}},player={health:100,afflictions:{bruisedHealth:25,blackStamina:0,bleedingHealth:10,burningHealth:10},exhaustion:{active:true,blackStamina:50}};
  const defs=new Map(manifest.entries.map(e=>[e.recipe,window.ParticleCompositor.normalize(JSON.parse(read(base+e.path)))]));
  const active=[];
  const live={
    RuntimeFrameScheduler:{register(_id,fn){tick=fn;},setEnabled(_id,value){enabled=value;}},
    Combat:{deps:{player,getPlayerMesh:()=>root}},WorldRenderPipeline:{getActiveScene:()=>scene},
    ParticleAnatomy:{create:()=>({})},
    ParticleCompositor:{load:id=>{requested.push(id);return Promise.resolve(defs.get(id));},capacityFor:window.ParticleCompositor.capacityFor,playAtAnchor(id,_root,options){if(id.endsWith('-burst')){bursts.push(id);lastOptions=id;return null;}played.push(id);plays++;lastOptions=options;const instance={disposed:false,spriteCapacity:window.ParticleCompositor.capacityFor(defs.get(id)).sprites,dispose(){this.disposed=true;}};active.push(instance);return instance;}},
    ActorSurfaceEffects:{apply(){applies++;throw Error('Status painting must never run');},clear(){clears++;throw Error('Status painting must never run');}}
  };
  vm.runInNewContext(read('docs/js/status-vfx.js'),{window:live,document:{baseURI:'https://example.invalid/'},Date:{now:()=>time}});
  const advance=async(ms=125)=>{time+=ms;tick({deltaMs:ms});for(let i=0;i<6;i++)await Promise.resolve();};
  for(const entry of manifest.entries.filter(e=>!e.gameplayCycle&&e.id!=='exhausted'))live.StatusVfx.changed({health:100},entry.id,99);
  for(const id of ['toddlingFooting','toddlingHealth','shamblingHealth','unknownStatus'])live.StatusVfx.changed({health:100},id,99);
  assert.equal(enabled,false,'all disabled and unknown conditions must not schedule the VFX owner');
  assert.equal(live.StatusVfx.debugSnapshot().actors,0);
  live.StatusVfx.changed(player,'woundedHealth',30);assert.equal(enabled,false,'burst-only wounds never allocate persistent effects');
  live.StatusVfx.trigger(player,'woundedHealth');assert.equal(lastOptions,'status-woundedHealth-burst');
  live.StatusVfx.trigger(player,'bruisedHealth');assert.equal(lastOptions,'status-woundedHealth-burst','un-authored bursts are ignored');
  for(const entry of manifest.entries.filter(e=>e.instantPath&&e.id!=='woundedHealth'))live.StatusVfx.trigger(player,entry.id);
  assert.deepEqual(bursts.slice().sort(),manifest.entries.filter(e=>e.instantPath).map(e=>e.instantRecipe).sort());
  live.StatusVfx.initialize(player);assert.ok(enabled);await advance();await advance();
  assert.equal(plays,2,'only exhaustion puffs and blood droplets reserve sprites');
  assert.deepEqual(requested.slice().sort(),['status-blackStamina','status-bleedingHealth']);
  for(const entry of manifest.entries.filter(e=>!e.gameplayCycle&&e.id!=='exhausted'))live.StatusVfx.changed(player,entry.id,99);
  await advance();assert.equal(plays,2);assert.equal(requested.length,2);
  assert.equal(applies,0);assert.equal(lastOptions.requireComplete,true);
  root.parent=otherScene;await advance(6000);assert.equal(active[0].disposed,true);assert.equal(clears,0);
  root.parent=scene;await advance();assert.equal(plays,4,'both player effects return after a long area transition');assert.equal(applies,0);
  player.exhaustion.active=false;live.StatusVfx.changed(player,'exhausted',0);await advance();
  assert.equal(active[2].disposed,true);assert.equal(active[3].disposed,false,'bleeding remains after exhaustion recovery');
  live.StatusVfx.changed(player,'bleedingHealth',0);assert.equal(enabled,false,'last status stops immediately, without another scheduler tick');await advance();
  assert.ok(active.every(i=>i.disposed));assert.equal(enabled,false);assert.equal(live.StatusVfx.debugSnapshot().actors,0);
  // Crowd bound, live actor reattachment, and visibility gating with no new disabled-status owners.
  const crowd=Array.from({length:40},()=>({health:100,root:{parent:scene,getWorldPosition(){}},afflictions:{bleedingHealth:1},exhaustion:{active:true}}));
  for(const actor of crowd)live.StatusVfx.initialize(actor);
  await advance();assert.equal(live.StatusVfx.debugSnapshot().cycleInstances,14,'two player slots remain available even in a crowded scene');
  player.exhaustion.active=true;live.StatusVfx.changed(player,'exhausted',99);live.StatusVfx.changed(player,'bleedingHealth',10);await advance();assert.equal(live.StatusVfx.debugSnapshot().cycleInstances,16);
  player.exhaustion.active=false;live.StatusVfx.changed(player,'exhausted',0);live.StatusVfx.changed(player,'bleedingHealth',0);
  assert.ok(live.StatusVfx.debugSnapshot().cycleSprites<=112);
  const first=crowd[0];first.root.parent=null;await advance(6000);
  assert.equal(live.StatusVfx.debugSnapshot().actors,40,'a streamed actor remains eligible for reattachment');
  for(const actor of crowd.slice(1)){actor.health=0;}await advance();
  first.root.parent=scene;await advance();assert.equal(live.StatusVfx.debugSnapshot().cycleInstances,2);
  first.root.visible=false;await advance();assert.equal(live.StatusVfx.debugSnapshot().cycleInstances,0);
  first.root.visible=true;await advance();assert.equal(live.StatusVfx.debugSnapshot().cycleInstances,2);
  let cameraX=0; // Move the view around a stationary NPC to check loop admission and release.
  live.THREE={
    Matrix4:class { multiplyMatrices(){return this;} },
    Frustum:class { setFromProjectionMatrix(){} intersectsSphere({center,radius}){return Math.abs(center.x-cameraX)<=7+radius;} },
    Sphere:class { constructor(){this.center={x:0,y:0,z:0};} },
  };
  live.WorldRenderPipeline.camera={projectionMatrix:{},matrixWorldInverse:{}};
  first.root.getWorldPosition=out=>Object.assign(out,{x:20,y:0,z:0});
  await advance();
  assert.equal(live.StatusVfx.debugSnapshot().cycleInstances,0,'off-camera NPC releases particle pools');
  assert.equal(live.StatusVfx.debugSnapshot().culledActors,1);
  cameraX=18;await advance();
  assert.equal(live.StatusVfx.debugSnapshot().cycleInstances,2,'the same NPC resumes both effects in view');
  first.health=0;await advance();assert.equal(live.StatusVfx.debugSnapshot().cycleInstances,0);assert.equal(enabled,false);
  // Unrigged actor with a live body box: semantic fallback is evaluated
  // at particle birth, and real sockets still win when present.
  class Vec {set(x,y,z){Object.assign(this,{x,y,z});return this;}}
  live.THREE.Vector3=Vec;
  live.WorldRenderPipeline.camera.getWorldPosition=out=>out.set(0,1,5);
  live.RangedWeapons={actorHitbox:()=>({box:{min:{x:-1,y:0,z:-1},max:{x:1,y:2,z:1}}})};
  live.ParticleAnatomy.create=()=>({resolve:(id,out)=>id==='chest'?out.set(.3,1.15,0):null,provider:()=>null});
  const newActor={health:100,root:{parent:scene,getWorldPosition(){}}};
  let fallback,real,handL,handR;
  live.ParticleCompositor.playAtAnchor=(_id,_root,options)=>{
    const at=id=>options.anatomy.provider(id).getWorldPosition(new Vec());
    fallback=at('mouth');real=at('chest');handL=at('leftHand');handR=at('rightHand');return {};
  };
  live.StatusVfx.trigger(newActor,'infectedStamina');
  assert.ok(Math.abs(fallback.y-1.56)<.02&&fallback.z>.08,'fallback birth uses the actor volume, offset toward camera');
  assert.ok(real.x>.28&&Math.abs(real.y-1.15)<.01,'real anatomical socket wins over fallback');
  assert.ok(handL.x<0&&handR.x>0,'fallback limb sockets remain separated');
  assert.ok(live.StatusVfx.debugSnapshot().fallbackBirths===3&&live.StatusVfx.debugSnapshot().lastBurst.result==='started');
  console.log('Status runtime: no painting, exact live recipes, crowd budget, stream reattachment, visibility, fallback anatomy and cleanup verified');
})().catch(err=>{console.error(err);process.exitCode=1;});
