'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const read=p=>fs.readFileSync(p,'utf8');
const resource=read('docs/js/combat/resource-system.js');
function ids(name){const a=resource.indexOf('const '+name+' ='),b=resource.indexOf(name==='TIMED_DEBUFFS'?'\n  });':'\n  };',a);assert.ok(a>=0&&b>a);return [...resource.slice(a,b).matchAll(/^    ([A-Za-z]\w*):\s*(?:Object\.freeze\()?\{/gm)].map(m=>m[1]);}
const extensions=['drunkenFooting','drunkenHealth','corrodedHealth','woundedHealth','scentMarkedHealth'];
const late=read('docs/js/combat/combat-core.js')+read('docs/js/combat/combat-corroded-health.js')+read('docs/js/amphibious-fishing.js');
for(const id of extensions)assert.ok(late.includes(id),'extension removed: '+id);
const expected=[...ids('AFFLICTIONS'),...ids('TIMED_DEBUFFS'),...extensions,'exhausted','blackStamina'].sort();
const base='docs/config/particle-effects/',manifest=JSON.parse(read(base+'affliction-library.json')),window={};
vm.runInNewContext(read('docs/js/particle-anatomy.js'),{window});
assert.deepEqual(manifest.entries.map(e=>e.id).sort(),expected);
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
// Black Stamina's sweat must reach all three sockets under the 12-particle status budget.
const sweat=JSON.parse(read(base+'afflictions/blackStamina.json')).layers[0];
assert.deepEqual(sweat.anchors,['head','leftShoulder','rightShoulder']);
assert.equal(sweat.rate,4);assert.equal(sweat.opacity,.92);assert.equal(sweat.size,.085);
assert.equal(sweat.orientation,'velocity');assert.equal(sweat.spin,0);
assert.equal(sweat.inheritRotation,false);assert.equal(sweat.speed,0);
assert.ok(sweat.gravity>0&&sweat.glow===0&&sweat.rate>0&&sweat.burst===0);
assert.ok(sweat.anchors.length*(sweat.burst+Math.ceil(sweat.rate*sweat.life*(1+sweat.lifeRandom))+2)<=12);
vm.runInNewContext(read('docs/js/actor-surface-effects.js'),{window});
vm.runInNewContext(read('docs/js/particle-compositor.js'),{window});
// Authored pre-softening visual tuning is retained; only the outlines are disabled.
for(const entry of manifest.entries){
  const recipe=window.ParticleCompositor.normalize(JSON.parse(read(base+entry.path)));
  const {particles,sprites}=window.ParticleCompositor.capacityFor(recipe);
  for(const l of recipe.layers.filter(l=>l.enabled))assert.equal(l.outline2D,false);
  for(const surface of recipe.surfaces||[])assert.equal(surface.outline,0);
  assert.ok(particles<=12&&sprites<=20,entry.id+' cannot fit all its anchors/layers into the live status budget');
  if(entry.instantPath)assert.equal(JSON.parse(read(base+entry.instantPath)).effectMode,'instant');
}
for(const id of ['bruisedHealth','congealedHealth','enfeebled','inhibited']){
  const recipe=JSON.parse(read(base+'afflictions/'+id+'.json'));
  assert.ok(recipe.surfaces?.length&&recipe.layers.every(l=>l.enabled===false),id+' must be paint-only');
}
for(const id of ['drunkenFooting','drunkenHealth','shamblingFooting','knockdown','exhausted']){
  const recipe=JSON.parse(read(base+'afflictions/'+id+'.json'));
  assert.ok(!recipe.surfaces?.length&&recipe.layers.every(l=>l.enabled===false),id+' must have neither particles nor paint');
}
const blood=JSON.parse(read(base+'afflictions/bleedingHealth.json'));
assert.equal(blood.layers[0].opacity,.8);assert.equal(blood.layers[0].rate,5);
// The individual-status variant never paints the former wound/fissure recipes.
for(const id of ['bleedingHealth','woundedStamina','woundedHealth','rentHealth','veilmarkedHealth','brittle']){
  const recipe=JSON.parse(read(base+'afflictions/'+id+'.json'));
  assert.ok(!recipe.surfaces?.length,id+' must not paint cuts');
}
const statusSource=read('docs/js/status-vfx.js');
assert.doesNotMatch(statusSource,/HobunjiCharacterSpine|setInjury|updatePosture|fullPortraitCuts|bodySpaceCuts/);
console.log(expected.length+' authored status recipes cover all core and extension resource definitions');


// Exercise the live status owner, not just the recipe schema. All operations use a synthetic scene and clock.
(async()=>{
  let time=1000,tick,enabled=false,plays=0,clears=0,applies=0,lastOptions;
  const scene={},otherScene={},root={parent:scene,getWorldPosition(){}},player={health:100,afflictions:{bruisedHealth:25,blackStamina:0},exhaustion:{active:true,blackStamina:50}};
  const defs=new Map(manifest.entries.map(e=>[e.recipe,window.ParticleCompositor.normalize(JSON.parse(read(base+e.path)))]));
  const active=[];
  const live={
    RuntimeFrameScheduler:{register(_id,fn){tick=fn;},setEnabled(_id,value){enabled=value;}},
    Combat:{deps:{player,getPlayerMesh:()=>root}},WorldRenderPipeline:{getActiveScene:()=>scene},
    ParticleAnatomy:{create:()=>({})},
    ParticleCompositor:{load:id=>Promise.resolve(defs.get(id)),capacityFor:window.ParticleCompositor.capacityFor,playAtAnchor(id,_root,options){if(id.endsWith('-burst')){lastOptions=id;return null;}plays++;lastOptions=options;const instance={disposed:false,spriteCapacity:window.ParticleCompositor.capacityFor(defs.get(id)).sprites,dispose(){this.disposed=true;}};active.push(instance);return instance;}},
    ActorSurfaceEffects:{apply(){applies++;return Promise.resolve();},clear(){clears++;},needsRefresh:()=>false,setBuildup(){}}
  };
  vm.runInNewContext(read('docs/js/status-vfx.js'),{window:live,document:{baseURI:'https://example.invalid/'},Date:{now:()=>time}});
  const advance=async(ms=125)=>{time+=ms;tick({deltaMs:ms});for(let i=0;i<6;i++)await Promise.resolve();};
  for(const id of ['drunkenFooting','drunkenHealth','shamblingFooting','toddlingFooting','toddlingHealth','shamblingHealth','knockdown'])live.StatusVfx.changed({health:100},id,99);
  assert.equal(enabled,false,'animation-only conditions never schedule the VFX owner');
  assert.equal(live.StatusVfx.debugSnapshot().actors,0);
  live.StatusVfx.changed(player,'woundedHealth',30);assert.equal(enabled,false,'burst-only wounds never allocate persistent effects');
  live.StatusVfx.trigger(player,'woundedHealth');assert.equal(lastOptions,'status-woundedHealth-burst');
  live.StatusVfx.trigger(player,'bruisedHealth');assert.equal(lastOptions,'status-woundedHealth-burst','un-authored bursts are ignored');
  live.StatusVfx.initialize(player);assert.ok(enabled);await advance();await advance();
  assert.equal(plays,1,'only Black Stamina reserves sprites; bruises and Exhausted are paint-only or intentionally silent');
  assert.equal(applies,1);assert.equal(lastOptions.requireComplete,true);
  root.parent=otherScene;await advance(6000);assert.equal(active[0].disposed,true);assert.equal(clears,1);
  root.parent=scene;await advance();assert.equal(plays,2,'player effects return after a long area transition');assert.equal(applies,2);
  player.exhaustion.active=false;live.StatusVfx.changed(player,'bruisedHealth',0);await advance();
  assert.equal(active[1].disposed,true);assert.equal(enabled,false);assert.equal(live.StatusVfx.debugSnapshot().actors,0);
  console.log('Status runtime: paint-only allocation, full-budget loops, long player transition and cleanup verified');
})().catch(err=>{console.error(err);process.exitCode=1;});
