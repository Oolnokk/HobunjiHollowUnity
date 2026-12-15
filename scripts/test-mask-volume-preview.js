'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const context={window:{}};vm.runInNewContext(fs.readFileSync('docs/tools/camera-geometry-lab/mask-volume-preview.js','utf8'),context);
const {rasterMask,extrusion,visibleFace,zBounds,inside,patchVolumeShader}=context.window.HobunjiMaskVolumePreview;
assert.equal(visibleFace(1),'front');assert.equal(visibleFace(-1),'back');assert.equal(visibleFace(0),null);
assert.deepEqual(Array.from(zBounds(.25,.125)),[0,.25]);assert.deepEqual(Array.from(zBounds(.5,0)),[-.25,.25]);
assert(inside(.1,.25,.25));assert(!inside(-.1,.25,.25));assert(!inside(.3,.25,.25));
assert(inside(-.1,.25,.5));assert(!inside(-.3,.25,.5));
const shader={vertexShader:'#include <project_vertex>',fragmentShader:'#include <clipping_planes_fragment>',uniforms:{}};
assert(patchVolumeShader(shader,{}));assert.match(shader.vertexShader,/hobunjiVolumeWorldToLocal/);
assert.match(shader.fragmentShader,/hobunjiVolumePoint.z <= upper && hobunjiVolumePoint.z >= upper - hobunjiVolumeDepth/);
const rgba=new Uint8Array(3*3*4);for(let i=0;i<9;i++)rgba[i*4+3]=i===4?0:255;
const ring=extrusion(rasterMask(rgba,3,3),3,3);
assert.equal(ring.occupied,8);assert.equal(ring.wallEdges,16,'inner hole and outer walls both preserved');
const single=extrusion(new Uint8Array([1]),1,1);
assert.equal(single.indices.length,36,'closed six-face extrusion');
const solid=extrusion(new Uint8Array(64).fill(1),8,8);
assert.equal(solid.indices.length,36,'merge solid rectangle, not one cube per pixel');
const split=extrusion(new Uint8Array([1,0,1]),3,1);
assert.equal(split.occupied,2);assert.equal(split.wallEdges,8);
const empty=extrusion(new Uint8Array(4),2,2);assert.equal(empty.positions.length,0);
const row=new Uint8Array([0,0,0,255,0,0,0,0,0,0,0,80]);
assert.deepEqual(Array.from(rasterMask(row,3,1)),[1,0,0]);
assert.deepEqual(Array.from(rasterMask(row,3,1,{reverse:true})),[0,0,1]);
assert.deepEqual(Array.from(rasterMask(row,3,1,{repeatX:-1,offsetX:1})),[0,0,1]);
// Verify winding on every emitted quad, including internal hole walls.
for(const shape of [ring,single,solid,split])for(let i=0;i<shape.indices.length;i+=3){
  const [a,b,c]=shape.indices.slice(i,i+3).map(j=>shape.positions.slice(j*3,j*3+3));
  const u=b.map((v,j)=>v-a[j]),v=c.map((v,j)=>v-a[j]);
  const cross=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
  const n=shape.normals.slice(shape.indices[i]*3,shape.indices[i]*3+3);
  assert(cross.reduce((sum,v,j)=>sum+v*n[j],0)>0,'outward winding');
}
console.log('Mask volume: exact alpha threshold, mirroring, holes, islands, compact caps and outward walls PASS');
