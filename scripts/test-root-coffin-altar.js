'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const context={console,setTimeout,clearTimeout,performance}; // Same realm for Three, both production growth solvers and the altar adapter.
context.window=context;context.self=context;
vm.createContext(context);
const load=path=>vm.runInContext(fs.readFileSync(path,'utf8'),context,{filename:path});
load('docs/vendor/three/three.global.min.js');
const THREE=context.THREE;
THREE.TextureLoader.prototype.load=function(){return new THREE.Texture();}; // Only texture I/O is mocked; actual tubes, intersections and volume solver run.
load('docs/js/foliage-generator.js');load('docs/js/live-root-network.js');load('docs/js/live-root-growth.js');
const asset=JSON.parse(fs.readFileSync('docs/config/furniture-authored/ruinDisplayCoffin.json','utf8'));
context.AuthoredFurniture={load:async()=>asset};
const map=JSON.parse(fs.readFileSync('docs/config/maps/map_i_temple_shrine.json','utf8'));
const record=map.furniture.find(f=>f.itemKey==='rootCoffinAltarFurniture');
const scene=new THREE.Group(); // Real floor tile geometry, as in the interior scene.
for(const [col,row] of map.floor){
  const mesh=new THREE.Mesh(new THREE.BoxGeometry(1,.08,1),new THREE.MeshBasicMaterial());
  mesh.position.set(col+.5,-.04,row+.5);mesh.userData.surfaceFoliageRole='floors';scene.add(mesh);
}
context.FoliageGenerator.applySurfaceGrowth(scene,map.surfaceGrowth);
const layers=scene.children.filter(g=>g.userData.surfaceFoliage);
const sourceGeometries=new Set();let sourceDisposed=0;
for(const [i,layer] of layers.entries())if(map.surfaceGrowth[i].target==='floors')layer.traverse(mesh=>{
  if(mesh.geometry){sourceGeometries.add(mesh.geometry);mesh.geometry.addEventListener('dispose',()=>sourceDisposed++);}
});
// The module has one named export; strip export syntax only to share the browser-global fixture.
vm.runInContext(fs.readFileSync('docs/js/root-coffin-altar.js','utf8').replace('export async function','async function')+'\nthis.buildRootCoffinAltar=buildRootCoffinAltar;',context);
(async()=>{
  const controller=await context.buildRootCoffinAltar({THREE,scene,record,recipes:map.surfaceGrowth});
  const report=controller.group.userData.rootCoffinAltar;
  assert.equal(controller.getProgress(),1);
  assert.equal(report.floorStrands,160);
  assert.ok(report.floorNodesFromWrap&&report.sampledFloorNodes>0);
  assert.equal(report.shapeDensityPasses,6);
  assert.ok(report.shapeStrands>=250,'dense, recognizable root-only mass');
  assert.equal(report.partCount,4);
  assert.ok(report.rootNetwork?.contactCount>=3&&report.rootTransferCount>=2);
  assert.equal(controller.target.children.length,1);
  assert.equal(controller.target.children[0],controller.targetGrowth,'all original stone boxes are removed');
  controller.group.updateWorldMatrix(true,true);
  let triangleCount=0,ownedDisposed=0;
  controller.group.traverse(mesh=>{
    if(!mesh.isMesh)return;
    assert.ok(mesh.visible&&mesh.material.visible);
    assert.ok(!sourceGeometries.has(mesh.geometry),'only newly grown geometry belongs to the altar');
    assert.ok(mesh.layers.isEnabled(1),'rounded roots participate in the normal outline pass');
    triangleCount+=(mesh.geometry.index?.count||mesh.geometry.attributes.position.count)/3;
    mesh.geometry.addEventListener('dispose',()=>ownedDisposed++);
  });
  assert.ok(triangleCount<100000,'bounded static mesh budget');
  for(const part of controller.partPlan){
    const bound=part.mesh.geometry.boundingBox.clone().expandByScalar(.019),inverse=part.mesh.matrixWorld.clone().invert();
    controller.partGrowths[part.index].traverse(mesh=>{
      if(!mesh.isMesh||!mesh.userData.networkDetail)return;
      const pos=mesh.geometry.attributes.position,transform=new THREE.Matrix4().multiplyMatrices(inverse,mesh.matrixWorld);
      for(let i=0;i<pos.count;i++)assert.ok(bound.containsPoint(new THREE.Vector3().fromBufferAttribute(pos,i).applyMatrix4(transform)),'surface detail retains the authored piece silhouette');
    });
  }
  scene.add(controller.group);controller.dispose();controller.dispose();
  assert.ok(ownedDisposed>0);assert.equal(sourceDisposed,0);assert.equal(controller.group.parent,null);
  let schedules=0;
  await assert.rejects(context.buildRootCoffinAltar({THREE,scene,record,recipes:map.surfaceGrowth,ensureCurrent(){if(++schedules>3)throw new Error('cancelled');}}),/cancelled/);
  assert.equal(sourceDisposed,0,'cancelled generation never disposes floor roots');
  console.log('Root coffin altar: floor-derived roots, dense volume, lid/plinth silhouette, outline layers, static budget and resource ownership passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
