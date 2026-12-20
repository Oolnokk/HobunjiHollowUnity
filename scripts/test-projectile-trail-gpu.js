'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
for(const nodeMaterials of [false,true]){
 const ctx={console,navigator:{},self:{}};ctx.window=ctx;vm.createContext(ctx);
 vm.runInContext(fs.readFileSync('docs/vendor/three/three.'+(nodeMaterials?'webgpu.':'')+'global.min.js','utf8'),ctx);
 ctx.HobunjiRenderer={nodeMaterials};
 vm.runInContext(fs.readFileSync('docs/js/combat/projectile-trail-renderer.js','utf8'),ctx);
 const api=ctx.CombatProjectileTrails,scene=new ctx.THREE.Scene(),colors=[{color:0xff0000},{color:0x00ffff},{color:0x22ff00}];
 const batch=api.create(scene,colors,.04,1.49,0,1,0),{geometry,material,params,samples}=batch.buffer;
 assert.equal(scene.children.length,1);assert.equal(geometry.drawRange.count,0);
 assert.equal(material.isNodeMaterial===true,nodeMaterials);
 assert.equal(geometry.getAttribute('trailSpec').count,14*3*2);
 assert.deepEqual(Array.from(geometry.getAttribute('trailSpec').array.slice(0,6)).map(x=>Math.round(x*100)/100),[0,-1.45,-1,0,-1.45,1]);
 assert.equal(geometry.getAttribute('trailTint').getX(0),1);
 assert.equal(geometry.getAttribute('trailTint').getY(2),1);
 const attrs=['position','trailSpec','trailTint'].map(name=>geometry.getAttribute(name).version);
 assert.equal(api.update(batch,.001,1,.001),false,'stationary geometry stays untouched');
 for(let i=1;i<=25;i++) assert.equal(api.update(batch,i,1+i/10,i%3),true);
 assert.equal(params.y,14);assert.equal(params.x,12);
 assert.equal(samples[params.x].x,12);assert.equal(samples[(params.x+13)%14].x,25);
 assert.equal(geometry.drawRange.count,13*3*6);
 assert.deepEqual(['position','trailSpec','trailTint'].map(name=>geometry.getAttribute(name).version),attrs,'GPU animation leaves all vertex attributes immutable');
 assert.equal(api.debugSnapshot().samplesWritten,25);
 if(nodeMaterials){assert(material.positionNode && material.colorNode);}
 else{
   const shader={uniforms:{},vertexShader:'#include <begin_vertex>',fragmentShader:'#include <color_fragment>'};
   material.onBeforeCompile(shader);
   assert.equal(shader.uniforms.combatTrailSamples.value,samples);assert.equal(shader.uniforms.combatTrailParams.value,params);
   assert(shader.vertexShader.includes('combatTrailSamples[14]'));assert(shader.fragmentShader.includes('vCombatTrailTint'));
 }
 api.release(batch);api.release(batch);assert.equal(scene.children.length,0);assert.equal(api.debugSnapshot().pooled,1);
 const fresh=api.create(scene,[{color:0x0000ff},{color:0x00ff00},{color:0xff0000}],.07,2,6,7,8);
 assert.equal(fresh.buffer.geometry,geometry);assert.equal(params.y,1);assert.equal(params.x,0);assert.equal(params.z,.07);
 assert.equal(samples[0].x,6);assert.equal(geometry.drawRange.count,0);assert.equal(geometry.getAttribute('trailTint').getZ(0),1);
 assert.equal(api.update(batch,-99,-99,-99),false,'retired handle cannot modify another projectile’s recycled buffer');
 assert.equal(params.y,1);assert.equal(samples[0].x,6);
 api.update(fresh,7,8,9);assert.equal(geometry.drawRange.count,3*6);
 api.release(fresh);assert.equal(api.debugSnapshot().reused,1);
}
console.log('GPU comet ribbons: real vendor geometry/materials, fixed attributes, wrapped sample positions, tint and pooled lifecycle passed.');
