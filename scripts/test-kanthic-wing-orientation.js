'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
// Execute the actual shared campfire registry without a WebGL context.
const sandbox={window:{AuthoredFurniture:{peek:()=>({particleEmitters:[{type:'fire',rate:30,lifetime:.7}]})}}};
vm.runInNewContext(fs.readFileSync('docs/js/persistent-ground-fire.js','utf8'),sandbox);
const fire=sandbox.window.PersistentGroundFire;
const plain=fire.attachCampfireFlame({add(){},visible:true});
assert.equal(fire.lightSources().length,0,'ordinary non-puzzle fire does not enter the dedicated registry');
const anchor={add(){},visible:false};
const emitter=fire.attachCampfireFlame(anchor,{kanthicPuzzleBrazier:true,colorA:'#72ffbd'});
const lights=fire.lightSources();
assert.equal(lights.length,1);
assert.equal(lights[0].flameAnchor,anchor);
assert.equal(lights[0].active,false);
assert.equal(lights[0].radius,.95);
assert.equal(Array.from(lights[0].color).join(','),'114,255,189');
anchor.visible=true;emitter.update(.016);
assert.equal(lights[0].active,true,'ignition activates the same registered flame');
emitter.update(.016,false);
assert.equal(lights[0].active,false,'extinguishing stops light and darkness replay');
emitter.dispose();emitter.dispose();plain.dispose();
assert.equal(lights.length,0,'disposing a puzzle removes the source exactly once');
console.log('Kanthic orientation and puzzle brazier registry: passed');


// Real ceiling rule: default walls have tile size 4; the inward roof motif is 1.5x, never 2x.
const patternWindow={};
vm.runInNewContext(fs.readFileSync('docs/js/ruin-pattern-surface-rules.js','utf8'),{
  window:patternWindow,fetch:()=>Promise.resolve({ok:false}),localStorage:{getItem:()=>null},
});
const rules=patternWindow.RuinPatternSurfaceRules;
const roof={name:'ruin-room-ceiling-test',userData:{ruinCeilingPattern:true}};
assert.equal(rules.resolve(roof,roof).scale,6);
assert.equal(rules.classesFor('kanthic ceiling',false).bottom,true);
assert.equal(rules.classesFor('kanthic ceiling',false).top,false);
assert.ok(!rules.classesFor('ordinary wall',false).bottom);
assert.ok(!rules.classesFor('ordinary ceiling',true).broad);
const orientation={name:'wing-feature-wall',userData:{ruinOrientationWall:true}};
assert.equal(rules.resolve(orientation,orientation).scale,null,'orientation walls use the same default tile size as all walls');
class V {
  constructor(x=0,y=0,z=0){this.set(x,y,z);}
  set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}
  clone(){return new V(this.x,this.y,this.z);}
  copy(v){return this.set(v.x,v.y,v.z);}
}
class G {
  constructor(){this.position=new V();this.children=[];this.userData={};this.parent=null;this.visible=true;}
  add(n){this.children.push(n);n.parent=this;}
  remove(n){this.children=this.children.filter(c=>c!==n);n.parent=null;}
}
const projectileWindow={THREE:{Vector3:V,Box3:class{},Group:G},AuthoredFurniture:{
  createEmitterVisual(group){const points=new G();group.add(points);return {points,update(){},dispose(){group.remove(points);}};},
}};
vm.runInNewContext(fs.readFileSync('docs/js/dungeon-fire.js','utf8'),{window:projectileWindow});
const projectileFire=projectileWindow.DungeonFire,scene=new G(),mesh=new G();
scene.add(mesh);
const torch={itemKey:'torch',dungeonFire:true,mesh,def:{rangedType:'thrown'}};
assert.ok(projectileFire.attachProjectile(torch));
const projectileLights=projectileFire.lightSources();
assert.equal(projectileLights.length,1);
assert.equal(projectileLights[0].flameAnchor,torch._dungeonFire.worldFlame);
assert.equal(projectileLights[0].radius,.95);
projectileFire.disposeProjectile(torch);
assert.equal(projectileLights.length,0);
const arrow={itemKey:'bow',dungeonFire:true,mesh,def:{rangedType:'bow'}};
projectileFire.attachProjectile(arrow);
assert.equal(projectileLights.length,0,'unrelated charged ammo does not acquire torch lighting');
projectileFire.clear();
const read=p=>fs.readFileSync('docs/js/'+p,'utf8');
assert.ok(read('weapon-layer-effects.js').includes('particles:fx.particles'),'held and stowed emitters share live sprite particles');
assert.ok(read('cloud-forest-fog.js').includes('kanthicPooledSpriteProxies.get(part)'),'sprite replay preserves billboard material');
assert.ok(read('furniture-pattern-surfaces.js').includes("selector:'bottom'"),'actual decorator consumes downward regions');
console.log('Kanthic ceiling rule and thrown torch lifecycle: passed');
