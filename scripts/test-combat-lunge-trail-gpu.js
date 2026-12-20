'use strict';
// Execute actual Three.js materials and GPU instance-buffer lifetimes on both backends.
const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
for (const nodeMaterials of [false,true]) {
  const ctx = { console, navigator:{},self:{} };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync('docs/vendor/three/three.'+(nodeMaterials?'webgpu.':'')+'global.min.js','utf8'),ctx);
  ctx.HobunjiRenderer = {nodeMaterials};
  ctx.EnvironmentSurfaceMicroPlateau={projectionLiftAt:(x,z)=>x*.1};
  vm.runInContext(fs.readFileSync('docs/js/combat/lunge-trail-renderer.js','utf8'),ctx);
  const api=ctx.CombatLungeTrails, scene=new ctx.THREE.Scene(), other=new ctx.THREE.Scene();
  const parameters={outer:.46,inner:.32,life:.55,opacity:.8,grow:.35};
  for(let i=0;i<24;i++)api.emit(scene,i,1,2,0xff00ff,parameters);
  api.emit(other,3,1,2,0x00ffff,parameters);
  api.update(.1);
  assert.equal(scene.children.length,1);
  assert.equal(other.children.length,1);
  const mesh=scene.children[0];
  assert.equal(mesh.geometry.instanceCount,24);
  assert.equal(mesh.geometry.getAttribute('lungeCenter').getY(5),1.5);
  assert.equal(mesh.material.isNodeMaterial===true,nodeMaterials);
  if(nodeMaterials) {
    assert(mesh.material.positionNode && mesh.material.opacityNode && mesh.material.colorNode);
  } else {
    const shader={uniforms:{},vertexShader:'#include <begin_vertex>',fragmentShader:'#include <color_fragment>'};
    mesh.material.onBeforeCompile(shader);
    assert(shader.vertexShader.includes('lungeStampClock'));
    assert(shader.fragmentShader.includes('vLungeOpacity'));
  }
  const writes=api.debugSnapshot().attributeWrites;
  api.update(.1);
  assert.equal(api.debugSnapshot().attributeWrites,writes,'clock-only updates avoid rewriting instance data');
  api.update(.4);
  assert.equal(scene.children.length,0);
  assert.equal(other.children.length,0);
  api.emit(scene,3,1,2,0xffffff,parameters);
  api.update(.01);
  assert.equal(scene.children[0].geometry.instanceCount,1);
  assert(api.debugSnapshot().reused>0);
}
console.log('Lunge trail: GPU instance count, exact surface positions, clock-only updates, backend materials, pooling passed.');
