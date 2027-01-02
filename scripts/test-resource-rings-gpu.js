'use strict';
// Production resource HUD on the exact shipped vendor engines. Compare the
// GPU's parameter ranges to the original CPU tessellation, then stress stable
// geometry through repeated recovery and teardown. No npm/browser dependency.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {performance}=require('node:perf_hooks');
for(const nodeMaterials of [false,true]){
  let now=1000; // Stable test clock for capacity and pulse checks.
  const ctx={console,navigator:{},self:{},performance:{now:()=>now},CustomEvent:class{},dispatchEvent(){}};
  ctx.window=ctx;ctx.self=ctx;ctx.globalThis=ctx;vm.createContext(ctx);
  for(const path of ['docs/vendor/three/three.'+(nodeMaterials?'webgpu.':'')+'global.min.js','docs/config/config.js','docs/js/combat/resource-system.js','docs/js/combat/resource-rings.js']) vm.runInContext(fs.readFileSync(path,'utf8'),ctx);
  const T=ctx.THREE,api=ctx.ResourceRings;
  ctx.HobunjiRenderer={nodeMaterials};
  const project=new Set();ctx.EnvironmentSurfaceMicroPlateau={bindGroundProjection(mesh){project.add(mesh);}};
  const actor=()=>({health:67,maxHealth:100,stamina:42,maxStamina:100,footing:52,maxFooting:100,exhaustion:{active:false,blackStamina:100},afflictions:{bleedingHealth:9,woundedStamina:15,infectedStamina:7}});
  const originalInstanced=T.InstancedBufferGeometry;
  const specKey=mesh=>[mesh.material.color.getHex(),mesh.material.opacity,mesh.material.blending,mesh.renderOrder].join('|');
  function vertices(hud){
    const groups=new Map();
    hud.traverse(mesh=>{
      if(!mesh.isMesh)return;
      const g=mesh.geometry,position=g.getAttribute('position'),range=g.getAttribute('hudArcRange'),height=g.getAttribute('hudArcHeight');
      const key=specKey(mesh);let values=groups.get(key);if(!values)groups.set(key,values=[]);
      // Compare triangles (including winding), not just their bounding boxes.
      const index=g.getIndex(),count=index.count;
      for(let instance=0;instance<(range?g.instanceCount:1);instance++)for(let i=0;i<count;i++){
        const v=index.getX(i);let x,y,z;
        if(range){const angle=range.getX(instance)+range.getY(instance)*position.getX(v);const r=range.getZ(instance)+(range.getW(instance)-range.getZ(instance))*position.getY(v);x=Math.cos(angle)*r;y=height.getX(instance);z=Math.sin(angle)*r;}
        else{x=position.getX(v);y=position.getY(v);z=position.getZ(v);}
        values.push([x,y,z]);
      }
    });
    return groups;
  }
  function parity(gpu,cpu){
    const a=vertices(gpu),b=vertices(cpu);
    assert.deepEqual([...a.keys()].sort(),[...b.keys()].sort());
    for(const [key,got] of a){
      const expected=b.get(key);
      assert.equal(got.length,expected.length,key+' exact triangle count');
      // Each render style's arcs retain order; compare each coordinate.
      for(let i=0;i<got.length;i++)for(let axis=0;axis<3;axis++)assert(Math.abs(got[i][axis]-expected[i][axis])<.000003,key+' exact tessellation parity '+i);
    }
  }
  const a=actor(),b=actor(),gpu=new T.Scene(),cpu=new T.Scene();
  const g=api.updateRingHud(a,gpu,.75,{isTarget:true});
  T.InstancedBufferGeometry=undefined;const c=api.updateRingHud(b,cpu,.75,{isTarget:true});T.InstancedBufferGeometry=originalInstanced;
  parity(g,c);
  const originalMeshes=[];g.traverse(mesh=>{if(mesh.geometry?.isInstancedBufferGeometry)originalMeshes.push(mesh);});
  assert(originalMeshes.length>0);assert(originalMeshes.every(m=>project.has(m)&&m.userData.noOutline));
  assert(originalMeshes.every(m=>!!m.material.isNodeMaterial===nodeMaterials));
  const geometryVersions=new Map(originalMeshes.map(mesh=>[mesh,mesh.geometry.getAttribute('position').version]));
  const staminaGroup=g.children[0].children.find(x=>x.userData.resourceKey==='stamina');
  const before=api.debugSnapshot();
  for(let i=0;i<25;i++){now+=24;a.stamina=43+i%8;b.stamina=a.stamina;api.updateRingHud(a,gpu,.75,{isTarget:true});}
  T.InstancedBufferGeometry=undefined;api.updateRingHud(b,cpu,.75,{isTarget:true});T.InstancedBufferGeometry=originalInstanced;
  parity(g,c);
  assert.equal(g.children[0].children.find(x=>x.userData.resourceKey==='stamina'),staminaGroup,'same group survives resource recovery');
  assert.equal(api.debugSnapshot().gpuArcBatchesCreated,before.gpuArcBatchesCreated,'steady resource changes allocate zero GPU meshes');
  assert(originalMeshes.every(m=>m.parent&&m.geometry.getAttribute('position').version===geometryVersions.get(m)),'immutable strip buffers never reupload');
  assert(api.debugSnapshot().gpuArcBatchesReused>before.gpuArcBatchesReused);
  // Every TSL style must present one shader key to three.js. A key per batch rebuilt the same shader for each new arc on WebGPU.
  if(nodeMaterials)assert.equal(new Set(originalMeshes.map(m=>m.material.customProgramCacheKey())).size,1,'all arc batches share one node-graph key');
  const styleMaterials=new Map();
  for(const m of originalMeshes){const key=[m.material.color.getHex(),m.material.opacity,m.material.blending].join('|');assert.equal(styleMaterials.get(key)||m.material,m.material,'same style reuses one material');styleMaterials.set(key,m.material);}
  // Exhaustion, negative sweeps, disappearing status pieces, target toggling,
  // capacity marks and risk dashes all use the same exact old geometry plan.
  now+=1000;a.exhaustion.active=b.exhaustion.active=true;a.exhaustion.blackStamina=b.exhaustion.blackStamina=33;
  a.stamina=b.stamina=0;a.afflictions.bleedingHealth=b.afflictions.bleedingHealth=0;
  api.updateRingHud(a,gpu,.91,{isTarget:false});T.InstancedBufferGeometry=undefined;api.updateRingHud(b,cpu,.91,{isTarget:false});T.InstancedBufferGeometry=originalInstanced;
  parity(g,c);
  const live=[];g.traverse(mesh=>{if(mesh.isMesh)live.push(mesh.geometry);});let disposed=0;for(const geo of live)geo.addEventListener('dispose',()=>disposed++);
  api.disposeRingHud(a);api.disposeRingHud(b);assert.equal(gpu.children.length,0);assert.equal(cpu.children.length,0);assert.equal(disposed,live.length);
  // Synthetic same workload: no browser or game simulation, just mesh updates.
  function run(useGpu){const list=Array.from({length:40},actor),scene=new T.Scene();T.InstancedBufferGeometry=useGpu?originalInstanced:undefined;
    for(const entity of list)api.updateRingHud(entity,scene);
    const start=performance.now();for(let f=0;f<40;f++){now+=16;for(let i=0;i<list.length;i++){const entity=list[i];entity.stamina=40+(f+i)%20;api.updateRingHud(entity,scene);}}const ms=(performance.now()-start)/40;
    for(const entity of list)api.disposeRingHud(entity);T.InstancedBufferGeometry=originalInstanced;return ms;}
  const cpuMs=run(false),gpuMs=run(true);
  console.log(`${nodeMaterials?'TSL':'GLSL'} parametric ring parity, retained mesh/strip, disposal: ${cpuMs.toFixed(3)}ms → ${gpuMs.toFixed(3)}ms per synthetic 40-HUD frame`);
}
