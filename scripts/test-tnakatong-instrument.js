'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const read=p=>fs.readFileSync(p,'utf8');
const data=JSON.parse(read('docs/config/furniture-authored/tnakatong.json')); // Actual author export.
let now=1000; // Deterministic sounded-note timestamps.
const ctx={console,URL,location:{href:'https://example.test/docs/index.html',pathname:'/docs/index.html'},document:{readyState:'loading',currentScript:{src:'https://example.test/docs/js/held-action-animations.js'},write(){}},performance:{now:()=>now},fetch:async url=>({ok:url.includes('tnakatong.json'),json:async()=>data})};
ctx.window=ctx;vm.createContext(ctx);
for(const file of ['docs/vendor/three/three.global.min.js','docs/js/held-action-animations.js'])vm.runInContext(read(file),ctx);
const T=ctx.THREE;
T.TextureLoader.prototype.load=function(){return new T.Texture();}; // Decode not needed to validate authored geometry.
ctx.Image=class {set src(value){this.path=value;}}; // Surface renderer assigns real materials and UVs; no browser canvas in Node.
for(const file of ['docs/js/procedural-furniture.js','docs/js/furniture-surface-png-runtime.js','docs/js/authored-furniture-runtime.js','docs/js/tnakatong-instrument.js'])vm.runInContext(read(file),ctx);
const api=ctx.TnakatongInstrument;
(async()=>{
  const holder=new T.Group(), avatar=new T.Group(), root=new T.Group();root.add(holder,avatar);
  const assembly=api.buildAssembly(T);holder.add(assembly);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(api.diagnostics().error,null);
  assert.equal(assembly.userData.mouths.length,8);
  const group=assembly.children[0];
  assert.equal(group.userData.meshById.size,10);
  const tubes=data.parts.filter(p=>p.name.startsWith('Pitch tube')).sort((a,b)=>b.transform.sy-a.transform.sy);
  for(const p of tubes){
    const mesh=group.userData.meshById.get(p.id), geometry=mesh.geometry;
    assert.equal(geometry.getAttribute('position').count,p.segments*24,'inner and outer walls plus two annular rims');
    const ray = new T.Raycaster(new T.Vector3(0,p.transform.sy,0),new T.Vector3(0,-1,0));
    const local = new T.Mesh(geometry,mesh.material);local.updateMatrixWorld();
    assert.equal(ray.intersectObject(local).length,0,'tube centre is open on both ends');
    if(Array.isArray(mesh.material)){
      assert(geometry.groups.length<=mesh.material.length,'one draw group per surface material');
      assert.equal(geometry.index.count,p.segments*24,'batching preserves every vertex');
    }
  }
  const oldHoop=ctx.ProceduralFurniture.buildPartMesh({...tubes[0],hoopProfile:undefined,materialTexture:null});
  assert.equal(oldHoop.geometry.type,'TorusGeometry','legacy recipes are unchanged');
  const placed={}; // The real hand owner receives these world-space contact poses.
  const rig={THREE:T,rig:{placeHandWorld(side,point,rotation){placed[side]={point:point.clone(),rotation:rotation.clone()};}}};
  api.begin();api.applyHolder(holder,assembly,avatar,null);
  api.note({noteIndex:0});api.placeHands(rig,holder,null);
  const mouth=assembly.localToWorld(assembly.userData.mouths[0].centre.clone());
  assert(placed.left.point.distanceTo(mouth)<1e-6,'first palm reaches the lowest tube at audio impact');
  now+=10;api.note({noteIndex:7});api.placeHands(rig,holder,null);
  const high=assembly.localToWorld(assembly.userData.mouths[7].centre.clone());
  assert(placed.right.point.distanceTo(high)<1e-6,'second palm reaches highest tube without canceling first');
  assert.equal(api.diagnostics().notes,2);
  now+=1000;api.placeHands(rig,holder,null);
  assert.equal(api.diagnostics().left,false);assert.equal(api.diagnostics().right,false);
  api.end();assert.equal(api.target(),null);
  const abandoned=api.buildAssembly(T);api.dispose(abandoned);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(abandoned.children.length,0,'late model load never resurrects disposed preview');
  api.dispose(assembly);
  console.log("T'nakatong: native hollow tube topology, draw grouping, palm impact, overlapping strikes and late-load teardown passed.");
})().catch(error=>{console.error(error);process.exitCode=1;});
