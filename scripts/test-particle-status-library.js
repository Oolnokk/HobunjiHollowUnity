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
for(const id of ['bruisedHealth','congealedHealth','woundedHealth','enfeebled','inhibited']){
  const recipe=JSON.parse(read(base+'afflictions/'+id+'.json'));
  assert.ok(recipe.surfaces?.length&&recipe.layers.every(l=>l.enabled===false),id+' must be paint-only');
}
for(const id of ['drunkenFooting','drunkenHealth','shamblingFooting','knockdown','exhausted']){
  const recipe=JSON.parse(read(base+'afflictions/'+id+'.json'));
  assert.ok(!recipe.surfaces?.length&&recipe.layers.every(l=>l.enabled===false),id+' must have neither particles nor paint');
}
const blood=JSON.parse(read(base+'afflictions/bleedingHealth.json'));
assert.equal(blood.layers[0].opacity,.8);assert.equal(blood.layers[0].rate,5);assert.equal(blood.surfaces[0].opacity,.78);
console.log(expected.length+' authored status recipes cover all core and extension resource definitions');


// The live owner uses family totals; old persistent recipes are retained only as editor references.
(async()=>{
  let time=1000,tick,enabled=false,plays=0,clears=0,applies=0,lastOptions,poseWrites=0,poseLocked=false;
  const scene={},otherScene={},rig={splineNodes:[{}],neckReachY:.08},baseSpine={hunch:.25,kyphosis:.4,sway:.2,neckDrop:.025};
  const root={parent:scene,getWorldPosition(){},userData:{neckRig:rig,portraitModelHeight:1,hobunjiSpine:baseSpine}};
  const player={id:'test-player',health:100,afflictions:{bleedingHealth:14,woundedStamina:7,bruisedHealth:30,congealedHealth:20,moralizedStamina:40,veilmarkedHealth:14}};
  const active=[],rules=[];
  const live={
    RuntimeFrameScheduler:{register(_id,fn,opts){assert.equal(opts.everyMs,125);tick=fn;},setEnabled(_id,value){enabled=value;}},
    Combat:{deps:{player,getPlayerMesh:()=>root}},WorldRenderPipeline:{getActiveScene:()=>scene},
    ParticleAnatomy:{create:()=>({avatar:root})},
    HobunjiCharacterSpine:{defaultKyphosis:.5,profileFor:(hunch,sway,kyphosis)=>({hunch,sway,kyphosis,neckDrop:hunch*.1}),injuryPattern:seed=>[{x:0,y:0,z:0},{x:seed%2?-.5:.5,y:.2,z:-.4}],setInjury(rig,profile,height,pattern,amount){if(poseLocked)return false;poseWrites++;rig.appliedSpineProfile=profile;if(amount)rig.bluntDisplacement={pattern,amount};else delete rig.bluntDisplacement;return true;}},
    ParticleCompositor:{normalize:window.ParticleCompositor.normalize,capacityFor:window.ParticleCompositor.capacityFor,play(def,options){plays++;lastOptions=options;const instance={disposed:false,capacity:window.ParticleCompositor.capacityFor(def).particles,spriteCapacity:window.ParticleCompositor.capacityFor(def).sprites,dispose(){this.disposed=true;}};active.push(instance);return instance;},playAtAnchor(id){lastOptions=id;}},
    ActorSurfaceEffects:{apply(_root,_anatomy,r){applies++;rules.push(r);return Promise.resolve();},clear(){clears++;},needsRefresh:()=>false}
  };
  vm.runInNewContext(read('docs/js/status-vfx.js'),{window:live,document:{baseURI:'https://example.invalid/'},Date:{now:()=>time}});
  const V=live.StatusVfx,advance=async(ms=125)=>{time+=ms;tick({sinceLastRunMs:ms});for(let i=0;i<6;i++)await Promise.resolve();};
  const totals=V.derive(player.afflictions);assert.equal(totals.sharp,21);assert.equal(totals.blunt,50);assert.equal(totals.enhancedTothal,40);assert.equal(totals.ohthic,14);
  assert.equal(V.derive({poisonedHealth:12,infectedStamina:8}).sharp,20,'sharp mastery poison and infection share the cut pool');
  const low=V.surfaceRules(V.derive({bleedingHealth:7}),17)[0],high=V.surfaceRules(V.derive({bleedingHealth:21}),17)[0];
  assert.equal(low.strips.length,1);assert.equal(high.strips.length,3);assert.deepEqual(low.strips[0],high.strips[0]);assert.ok(high.strips[0].angle!==high.strips[1].angle);assert.ok(high.fullPortraitCuts&&high.bodySpaceCuts&&!high.appearanceOnly&&high.regions.includes('pants')&&high.strips.every(s=>s.length>=.75));
  const planar=V.surfaceRules(V.derive({burningHealth:10,frostbittenStamina:70,soulweightedHealth:40,pactHealth:50,veilmarkedHealth:14}),17);
  assert.equal(planar.find(r=>r.name==='tothal').opacity,.7);assert.equal(planar.find(r=>r.name==='hronal').opacity,.1);
  assert.equal(planar.find(r=>r.name==='kanthic').mode,'plasm');assert.equal(planar.find(r=>r.name==='enhancedKanthic').regions.length,4);
  assert.ok(planar.find(r=>r.name==='ohthic').spectral);assert.equal(planar.find(r=>r.name==='ohthic').color,'#4fd9c6');
  const priority=V.surfaceRules(V.derive({burningHealth:50,frostbittenStamina:50,soulweightedHealth:50,bleedingHealth:50,veilmarkedHealth:50,pactHealth:50}),17);assert.deepEqual(Array.from(priority,r=>r.name),['enhancedKanthic','hronal','tothal','kanthic','sharp','ohthic']);assert.equal(priority[0].outline,0);assert.ok(!priority[0].priorityInk);for(const r of priority.slice(1)){assert.equal(r.outline,['hronal','tothal'].includes(r.name)?0:2);assert.equal(r.priorityInk,true);if(['hronal','tothal'].includes(r.name))assert.equal(r.coverage,1);}
  const thick=V.surfaceRules(V.derive({bleedingHealth:20,veilmarkedHealth:20,burningHealth:20}),17,V.normalizeOutlines({sharp:4,ohthic:0,hronal:9}));assert.equal(thick.find(r=>r.name==='sharp').outline,4);assert.equal(thick.find(r=>r.name==='ohthic').outline,0);assert.equal(thick.find(r=>r.name==='hronal').outline,0);assert.ok(thick.filter(r=>r.name==='sharp'||r.name==='ohthic').every(r=>!r.appearanceOnly&&r.bodySpaceCuts&&r.regions.includes('pants')));
  for(const id of ['drunkenFooting','drunkenHealth','shamblingFooting','toddlingFooting','toddlingHealth','shamblingHealth','knockdown','dementedStamina','panickedStamina','hypedStamina'])V.changed({health:100},id,99);
  assert.equal(enabled,false,'animation-only and Fey conditions do not schedule VFX');
  assert.equal(V.debugSnapshot().actors,0);
  V.initialize(player);assert.ok(enabled);await advance();await advance();
  assert.equal(plays,2,'one Tothal emitter and one aggregate sharp droplet emitter');assert.equal(applies,1);
  assert.equal(root.userData.hobunjiSpine.hunch,.25);assert.equal(root.userData.hobunjiSpine.kyphosis,.4);assert.ok(rig.bluntDisplacement.amount>0&&poseWrites>0);const initialPattern=rig.bluntDisplacement.pattern;
  assert.equal(typeof lastOptions.getCamera,'function');assert.equal(lastOptions.statusIntensity(),.21);assert.equal(lastOptions.statusKind,'sharp');const sharpOptions=lastOptions;const bleedLayer=V.enhancedRecipe('sharp',17).layers[0];assert.equal(bleedLayer.magicId,'fey-false-blood');assert.equal(bleedLayer.anchor,'abdomen');assert.equal(bleedLayer.gravity,2.5);assert.equal(bleedLayer.space,'released');
  // Spending an enhanced resource does not regenerate unchanged cut descriptors or paint.
  const firstRules=rules[0];
  V.changed(player,'bleedingHealth',13);await advance(300);
  assert.equal(applies,1);assert.equal(firstRules[0].strips.length,3);assert.equal(rig.bluntDisplacement.pattern,initialPattern);
  player.afflictions.currentStamina=20;V.changed(player,'currentStamina',20);await advance();
  assert.equal(plays,2,'multiple enhanced resources reuse the same live emitter');assert.equal(sharpOptions.statusIntensity(),.20);
  V.trigger(player,'infectedStamina');assert.equal(lastOptions,'status-infectedStamina-burst');
  root.parent=otherScene;poseLocked=true;await advance(6000);assert.equal(active[0].disposed,true);assert.ok(rig.bluntDisplacement,'an absolute pose blocks the restore');poseLocked=false;await advance();assert.equal(rig.bluntDisplacement,undefined,'a detached rig recovers once absolute ownership releases');assert.equal(root.userData.hobunjiSpine.hunch,.25);assert.equal(rig.neckReachY,.08);
  root.parent=scene;await advance();assert.equal(plays,4,'player channels return after a long area transition');
  const npcRoot={parent:otherScene,getWorldPosition(){}},npc={health:100,root:npcRoot,afflictions:{veilmarkedHealth:14}};
  V.initialize(npc);for(let i=0;i<24;i++)await advance(250);
  assert.equal(V.debugSnapshot().actors,2,'a loaded actor keeps its condition while its scene is inactive');
  npcRoot.parent=scene;await advance();assert.equal(rules.at(-1)[0].name,'ohthic');
  npc.health=0;await advance();assert.equal(V.debugSnapshot().actors,1);

  for(const id of Object.keys(player.afflictions)){player.afflictions[id]=0;V.changed(player,id,0);}
  for(let i=0;i<14;i++)await advance();
  assert.equal(active[1].disposed,true);assert.equal(root.userData.hobunjiSpine.hunch,.25);assert.equal(root.userData.hobunjiSpine.kyphosis,.4);assert.equal(enabled,false);assert.equal(V.debugSnapshot().actors,0);
  // The editor uses the same rules, emitter options, budget and posture owner without joining the game scheduler.
  let previewCreates=0,previewUpdates=0,previewDisposals=0;const previewOptions=new Map();
  live.ParticleCompositor.create=(def,options)=>{
    previewCreates++;previewOptions.set(options.statusKind,options);
    const demand=window.ParticleCompositor.capacityFor(def);
    return {capacity:demand.particles,spriteCapacity:demand.sprites,liveCount:1,disposed:false,update(){previewUpdates++;},dispose(){if(!this.disposed){this.disposed=true;previewDisposals++;}}};
  };
  const preview=V.createPreview({root,anatomy:{avatar:root},scene,camera:{},assetBase:'https://example.invalid/',entityId:player.id});
  assert.equal(V.channels.length,10);assert.equal(V.debugSnapshot().actors,0);
  preview.setTotals({sharp:21,blunt:50,tothal:70,ohthic:14,enhancedTothal:40,enhancedOhthic:80});
  time+=300;preview.update(.125);for(let i=0;i<6;i++)await Promise.resolve();
  const firstPreview=preview.debugSnapshot();assert.equal(firstPreview.totals.sharp,21);assert.ok(firstPreview.posture>0);
  assert.equal(firstPreview.surfaceRules.find(r=>r.name==='sharp').cuts,3);assert.equal(firstPreview.surfaceRules.find(r=>r.name==='tothal').opacity,.7);
  assert.ok(firstPreview.surfaceRules.find(r=>r.name==='ohthic').spectral);assert.equal(previewCreates,3);assert.equal(previewUpdates,3);assert.equal(previewOptions.get('sharp').statusIntensity(),.21);
  assert.equal(previewOptions.get('enhancedTothal').statusIntensity(),.4);assert.equal(previewOptions.get('enhancedOhthic').statusIntensity(),.8);
  assert.equal(previewOptions.get('enhancedTothal').sceneManaged,false);assert.equal(enabled,false,'preview never enables game scheduler');
  preview.setTotals({sharp:21,blunt:50,tothal:70,ohthic:14,enhancedTothal:80,enhancedOhthic:20});
  time+=300;preview.update(.125);assert.equal(previewCreates,3,'live intensity changes reuse emitters');assert.equal(previewOptions.get('enhancedTothal').statusIntensity(),.8);
  preview.setTotals({});time+=300;preview.update(.125);assert.equal(preview.capacity,0);assert.equal(previewDisposals,3);
  preview.dispose();preview.dispose();assert.equal(rig.bluntDisplacement,undefined);assert.equal(preview.done,true);assert.equal(root.userData.hobunjiSpine.hunch,.25);assert.equal(rig.neckReachY,.08);
  assert.equal(V.debugSnapshot().actors,0);assert.equal(enabled,false);
  console.log('Shared editor status preview: rule parity, live intensity, lifecycle, no extra scheduler registration verified');
  console.log('Aggregate status runtime: stable cuts, planar intensity, shared emitters, silent exclusions, posture and recovery verified');
})().catch(err=>{console.error(err);process.exitCode=1;});
