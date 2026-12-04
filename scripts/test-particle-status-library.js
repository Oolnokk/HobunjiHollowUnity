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
// Black Stamina's sweat must reach all three sockets under the 12-particle status budget.
const sweat=JSON.parse(read(base+'afflictions/blackStamina.json')).layers[0];
assert.deepEqual(sweat.anchors,['head','leftShoulder','rightShoulder']);
assert.equal(sweat.orientation,'velocity');assert.equal(sweat.spin,0);
assert.equal(sweat.inheritRotation,false);assert.equal(sweat.speed,0);
assert.ok(sweat.gravity>0&&sweat.glow===0&&sweat.rate>0&&sweat.burst===0);
assert.ok(sweat.anchors.length*(sweat.burst+Math.ceil(sweat.rate*sweat.life*(1+sweat.lifeRandom))+2)<=12);
vm.runInNewContext(read('docs/js/actor-surface-effects.js'),{window});
vm.runInNewContext(read('docs/js/particle-compositor.js'),{window});
for(const entry of manifest.entries){
  const recipe=window.ParticleCompositor.normalize(JSON.parse(read(base+entry.path)));
  let particles=0,sprites=0;
  for(const l of recipe.layers.filter(l=>l.enabled)){
    const count=l.anchors.length||1,cap=Math.max(1,l.burst+Math.ceil(l.rate*l.life*(1+l.lifeRandom))+(l.motion==='pulse-rays'?0:2));
    particles+=count*cap;sprites+=count*cap*(l.glow>0?2:1);
  }
  assert.ok(particles<=12&&sprites<=20,entry.id+' cannot fit all its anchors/layers into the live status budget');
  if(entry.instantPath)assert.equal(JSON.parse(read(base+entry.instantPath)).effectMode,'instant');
}
for(const id of ['bruisedHealth','congealedHealth','woundedHealth','drunkenHealth','enfeebled','inhibited']){
  const recipe=JSON.parse(read(base+'afflictions/'+id+'.json'));
  assert.ok(recipe.surfaces?.length&&recipe.layers.every(l=>l.enabled===false),id+' must be paint-only');
}
console.log(expected.length+' authored status recipes cover all core and extension resource definitions');
