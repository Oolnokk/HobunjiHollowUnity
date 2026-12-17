// A static root-grown altar uses the exact same volume solver as the Live Root Growth Author.
// Only this optional furniture type requests the solver; no per-frame work after construction.
const GUIDE_KEY = 'ruinDisplayCoffin'; // Existing authored sarcophagus silhouette.
// The general Wrap solver can retain a few missed corner rays. Compress just
// those outliers back to the authored box silhouette, allowing rounded bark
// to protrude slightly rather than turning the lid into a loose spike pile.
function preserveBoxSilhouettes(THREE,controller){
  controller.group.updateWorldMatrix(true,true);
  for(const part of controller.partPlan){
    part.mesh.geometry.computeBoundingBox();
    const bounds=part.mesh.geometry.boundingBox, margin=.018; // Small organic relief beyond each authored piece.
    const inverse=part.mesh.matrixWorld.clone().invert();
    controller.partGrowths[part.index].traverse(mesh=>{
      if(!mesh.isMesh||!mesh.userData.networkDetail)return;
      const positions=mesh.geometry.getAttribute('position'), point=new THREE.Vector3();
      const toBox=new THREE.Matrix4().multiplyMatrices(inverse,mesh.matrixWorld), fromBox=toBox.clone().invert();
      let changed=false;
      for(let i=0;i<positions.count;i++){
        point.fromBufferAttribute(positions,i).applyMatrix4(toBox);
        let outside=false;
        for(const axis of ['x','y','z']){
          const value=point[axis],edge=Math.max(bounds.min[axis],Math.min(bounds.max[axis],value));
          if(value!==edge){point[axis]=edge+margin*Math.tanh((value-edge)/margin);outside=true;}
        }
        if(outside){point.applyMatrix4(fromBox);positions.setXYZ(i,point.x,point.y,point.z);changed=true;}
      }
      if(changed){positions.needsUpdate=true;mesh.geometry.computeVertexNormals();mesh.geometry.computeBoundingBox();mesh.geometry.computeBoundingSphere();}
    });
  }
}

export async function buildRootCoffinAltar({THREE,scene,record,recipes,ensureCurrent=()=>{}}) {
  if (!window.LiveRootNetwork) await import('./live-root-network.js');
  if (!window.LiveRootGrowth) await import('./live-root-growth.js?v=20261216hc718ae7');
  const data=await window.AuthoredFurniture.load(GUIDE_KEY);
  ensureCurrent();
  if (!data?.parts?.length) throw new Error('Root altar: authored coffin guide is missing.');
  // This guide uses the existing authored rectangular volumes, without constructing
  // any stone materials, decals, furniture interactions, or extra rendering assets.
  const target=new THREE.Group(), guideMaterial=new THREE.MeshBasicMaterial({visible:false});
  const deg=Math.PI/180;
  for(const part of data.parts){
    if(part.kind!=='box')throw new Error('Root altar: expected the authored coffin box volumes.');
    const t=part.transform;
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(t.sx,t.sy,t.sz),guideMaterial);
    mesh.name=part.name;
    mesh.position.set(t.x,t.y,t.z);
    mesh.rotation.set(t.rx*deg,t.ry*deg,t.rz*deg,'XYZ');
    target.add(mesh);
  }
  // Actual grid-sized coffin: room for the aisle, raised plinth and lid ridge.
  const scale=record.postScale??1;
  target.scale.set(1.5*(record.postSX??scale),.84*(record.postSY??scale),.9*(record.postSZ??scale));
  target.rotation.y=(record.rotY||0)*deg;
  target.position.set(record.col+1.5+(record.postX||0),record.postY||0,record.row+.5+(record.postZ||0));
  // Sample the already-rendered shallow floor roots, not an extra synthetic floor.
  const source=new THREE.Group(),layers=scene.children.filter(node=>node.userData?.surfaceFoliage);
  for(let i=0;i<recipes.length;i++){
    if(recipes[i].kind!=='roots'||recipes[i].target!=='floors'||!layers[i])continue;
    const layer=layers[i];
    layer.updateWorldMatrix(true,true);
    const clone=layer.clone(true);
    layer.matrixWorld.decompose(clone.position,clone.quaternion,clone.scale);
    source.userData.generatedStrands=(source.userData.generatedStrands||0)+(layer.userData.generatedStrands||0);
    source.add(clone); // Borrowed geometry; never attached to the visible scene or disposed by this owner.
  }
  let controller;
  try {
    if(!source.children.length)throw new Error('Root altar: no pre-grown floor roots.');
    controller=await window.LiveRootGrowth.createAsync({THREE,target,growthSource:source,
      recipe:{...record.rootGrowth,floorY:0,showGuide:false},progress:1,
      rootFinish:{color:'#24211d',texture:'assets/textures/wibbly_surface.png'},
      schedule:async()=>{await new Promise(resolve=>setTimeout(resolve,0));ensureCurrent();}
    });
    ensureCurrent();
    const diagnostics=controller.getDiagnostics();
    if(!diagnostics.shapeStrands||!diagnostics.floorNodesFromWrap)throw new Error('Root altar: solver did not produce a connected shape.');
    preserveBoxSilhouettes(THREE,controller);
    // The solver has finished. Remove even the invisible source meshes; the
    // target's transform remains necessary for its generated root geometry.
    for(const child of [...controller.target.children])if(child!==controller.targetGrowth)controller.target.remove(child);
    controller.group.name='Root-grown coffin altar';
    controller.group.userData.rootCoffinAltar=diagnostics;
    controller.group.userData.surfaceFoliageExclude=true;
    controller.group.userData.mapEditorRef={kind:'furniture',id:record.id,itemKey:record.itemKey,col:record.col,row:record.row};
    return controller;
  }catch(error){controller?.dispose();throw error;}
  finally {target.traverse(mesh=>mesh.geometry?.dispose());guideMaterial.dispose();}
}
