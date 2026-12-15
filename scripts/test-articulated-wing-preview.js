'use strict';
// Real shipped GLB + real bundled THREE skinning, with a controlled clothing
// alpha fixture. No browser or GPU is needed for this vertex-space regression.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const ctx={console};ctx.window=ctx;
vm.runInNewContext(fs.readFileSync('docs/vendor/three/three.global.min.js','utf8'),ctx);
vm.runInNewContext(fs.readFileSync('docs/tools/camera-geometry-lab/articulated-wing-preview.js','utf8'),ctx);
const T=ctx.THREE,M=ctx.HobunjiArticulatedWingPreview;
const bytes=fs.readFileSync('docs/assets/models/hands/hand_parrot.glb');
const dv=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),jl=dv.getUint32(12,true);
const glb=JSON.parse(String.fromCharCode(...bytes.subarray(20,20+jl))),bin=28+jl;
const scene=new T.Scene(),root=new T.Group(),rigGroup=new T.Group();
const plane=new T.Mesh(new T.PlaneGeometry(10,10),new T.MeshBasicMaterial());
scene.add(root);root.add(plane,rigGroup);
root.userData.portraitModelWidth=10;root.userData.portraitModelHeight=10;root.userData.neckRig={skinnedPlane:plane};
const sources=[];let wingCount=0;
for(const side of ['left','right']){
  const socket=new T.Group(),visual=new T.Group(),clone=new T.Group();
  socket.name=side+'_hand_socket';socket.position.set(side==='left'?-1:1,-2,.1);
  visual.name=side+'_hand_visual';visual.userData.wristLandmark={x:.07548,y:3.21670,z:-.45405};
  clone.scale.set(side==='left'?1:-1,1,1);
  visual.add(clone);socket.add(visual);rigGroup.add(socket);
  for(const primitive of glb.meshes[0].primitives){
    const a=glb.accessors[primitive.attributes.POSITION],view=glb.bufferViews[a.bufferView];
    const idx=glb.accessors[primitive.indices],iv=glb.bufferViews[idx.bufferView];
    const coords=Float32Array.from({length:a.count*3},(_,i)=>dv.getFloat32(bin+(view.byteOffset||0)+(a.byteOffset||0)+i*4,true));
    const indices=Uint16Array.from({length:idx.count},(_,i)=>dv.getUint16(bin+(iv.byteOffset||0)+(idx.byteOffset||0)+i*2,true));
    if(primitive.material===1)wingCount=new Set(indices).size;
    const geom=new T.BufferGeometry();
    geom.setAttribute('position',new T.BufferAttribute(coords,3));geom.setIndex(new T.BufferAttribute(indices,1));
    const mesh=new T.Mesh(geom,new T.MeshBasicMaterial({side:T.DoubleSide}));clone.add(mesh);
    sources.push({mesh,positions:coords.slice()});
  }
}
const opaque=new Uint8Array(8*8*4);for(let i=3;i<opaque.length;i+=4)opaque[i]=255;
const transparent=new Uint8Array(opaque.length);
function face(name,pixels){
  return {mesh:plane,face:{texture:{image:{width:8,height:8,getContext:()=>({getImageData:()=>({data:pixels})})},repeat:{x:1},offset:{x:0},version:1,userData:{hobunjiPortraitFlip:{face:name}}}}};
}
const front=face('front',opaque),rear=face('back',opaque),emptyRear=face('back',transparent);
let draws=[front,rear];
ctx.PNGPlaneAvatar={portraitFaceMeshes:()=>[plane]};
ctx.HobunjiOverwearHandOcclusion={previewFaces:()=>draws};
const rig={handModelKey:'parrot',group:rigGroup,parent:root,
  copySolvedShoulderForPreview:(side,out)=>out.set(side==='left'?-1:1,.2,0),
  elbowPositionLocal:(side,out)=>out.set(side==='left'?-2:2,-.7,1.3)};
const camera=new T.PerspectiveCamera(35,1,.01,100),preview=M.create(T);
function run(label,z,articulate,flatten,coverage=.7){
  camera.position.set(0,0,z);camera.updateMatrixWorld(true);
  const r=preview.prepare(root,rig,scene,{articulate,flatten,camera,coverage});
  assert.equal(r.active,true,label+': '+r.reason);scene.updateMatrixWorld(true);
  // Exercise the actual material hook against THREE's shipped vertex shader.
  // This verifies wiring, not driver-level GLSL compilation or rendered pixels.
  root.traverse(mesh=>{
    if(mesh.isSkinnedMesh&&mesh.geometry.attributes.hobunjiSleeveDistance){
      const sh={vertexShader:T.ShaderLib.basic.vertexShader,uniforms:{}};
      mesh.material.onBeforeCompile(sh,{});
      assert.match(sh.vertexShader,/hobunjiSleeveDistance/);
    }
  });
  const report=preview.inspect();preview.finish();
  for(const {mesh,positions} of sources){
    assert.equal(mesh.visible,true,'source visibility restored');
    assert(mesh.geometry.attributes.position.array.every((v,i)=>v===positions[i]),'source positions unchanged');
  }
  for(const side of ['left','right']){
    const w=report[side];assert.equal(w.vertices,wingCount,'actual indexed sleeve count');
    assert.equal(w.shaderHooks,1);assert.equal(w.unsupported,0);
  }
  console.log(label,JSON.stringify(report));return report;
}
const a=run('front contour',10,false,true),b=run('rear contour',-10,false,true);
for(const side of ['left','right']){
  assert.equal(a[side].skinned,0,'rigid contour must not bend the wing');
  assert(a[side].flattened>0&&a[side].protectedTips>0,'front affects edge but protects droop');
  assert(b[side].flattened>a[side].flattened,'rear also includes geometry on the hidden side');
}
draws=[front,emptyRear];
const e=run('empty rear mask',-10,false,true);
assert.equal(e.left.flattened,0);assert.equal(e.right.flattened,0);
draws=[front,rear];
const d=run('articulated',10,true,false),f=run('combined',10,true,true),narrow=run('narrow sleeve coverage',10,false,true,.15);
for(const side of ['left','right']){
  assert(d[side].skinned>0&&d[side].flattened===0,'articulation independent of flattening');
  assert(f[side].skinned>0&&f[side].flattened>0,'combined does both');
  assert(narrow[side].flattened<a[side].flattened,'coverage slider controls deformation');
}
preview.dispose();
console.log('Actual parrot GLB: front/rear mask isolation, rigid rest pose, skinning, coverage, and source restoration PASS');
