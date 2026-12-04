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
console.log(expected.length+' authored status recipes cover all core and extension resource definitions');
