// Shared generation-only clearance for ruin furniture and moving puzzle courses.
// Bounds are world-space, conservative volumes: a point/ray alone cannot prove that
// the entire placement or future travel path is empty. Runtime collision is unchanged.
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;else root.RuinPlacementClearance=api;
})(typeof self!=='undefined'?self:globalThis,function(){
  'use strict';
  const CLEARANCE=.42; // Default clearance for small floor fixtures.
  // Snapshot small existing meshes, INCLUDING hidden/retracted props and low
  // puzzle plates that the movement footprint authority intentionally ignores.
  // Large structural batches are handled by the floor/solid queries instead.
  function reservations(scene,THREE,controls=[],options={}){
    const cells=new Map(); // Generation-only spatial index, bounded by each small prop's actual footprint.
    const bounds=options.bounds; // Optional room-local restriction; world X/Z and story Y are already in the generated room plan.
    function insert(b){
      if(bounds&&(b.maxX<bounds.x||b.minX>bounds.x+bounds.w||b.maxZ<bounds.z||b.minZ>bounds.z+bounds.d||b.maxY<bounds.y-.1||b.minY>bounds.y+3))return;
      for(let z=Math.floor(b.minZ-.5);z<=Math.floor(b.maxZ+.5);z++)for(let x=Math.floor(b.minX-.5);x<=Math.floor(b.maxX+.5);x++){
        const k=x+','+z;let list=cells.get(k);if(!list)cells.set(k,list=[]);list.push(b);
      }
    }
    // Explicit swept volumes reserve future mechanism travel as well as current geometry.
    function addBox(b){
      if(!b||![b.minX,b.maxX,b.minY,b.maxY,b.minZ,b.maxZ].every(Number.isFinite)
        ||b.minX>=b.maxX||b.minY>=b.maxY||b.minZ>=b.maxZ)return false;
      insert({...b,semantic:true});return true;
    }
    if(typeof scene?.updateWorldMatrix==='function')scene.updateWorldMatrix(true,true);
    else scene?.updateMatrixWorld?.(true);
    scene?.traverse?.(mesh=>{
      for(const box of mesh.userData?.ruinPlacementReservations||[])addBox(box);
      if(!mesh.isMesh||!mesh.geometry||!THREE?.Box3)return;
      if(mesh.userData?.nonInteractive===true||mesh.userData?.hobunjiGroundSurface===true||mesh.userData?.ruinLadderRuneGlow===true||mesh.userData?.furniturePattern)return; // Cosmetic layers do not occupy physical volume.
      let semantic=false;
      for(let o=mesh;o&&o!==scene;o=o.parent){
        if(/chest|coffin|sarcophag|brazier|pillar|statue|pedestal|plinth|secret|activator|pushblock|push_block|switch|pressure.?plate|chord.?plate|socket|ladder|door|lever|vessel|basin/i.test([o.name,o.userData?.key,o.userData?.furnitureKey,o.userData?.interiorRuinRole].filter(Boolean).join(' ')))semantic=true;
      }
      if(!mesh.geometry.boundingBox)mesh.geometry.computeBoundingBox?.();
      const source=mesh.geometry.boundingBox;if(!source||!mesh.matrixWorld)return;
      if(mesh.isInstancedMesh){
        // Only semantic furniture instances; never enumerate batched masonry or floor tiles.
        if(!semantic||!THREE.Matrix4||typeof mesh.getMatrixAt!=='function')return;
        const matrix=new THREE.Matrix4(),world=new THREE.Matrix4();
        for(let i=0;i<mesh.count;i++){
          mesh.getMatrixAt(i,matrix);world.multiplyMatrices(mesh.matrixWorld,matrix);
          reserve(source.clone().applyMatrix4(world),mesh,semantic);
        }
        return;
      }
      reserve(source.clone().applyMatrix4(mesh.matrixWorld),mesh,semantic);
    });
    function reserve(b,mesh,semantic){
      const w=b.max.x-b.min.x,d=b.max.z-b.min.z,h=b.max.y-b.min.y;
      if(![w,d,h,b.min.y].every(Number.isFinite)||w<.035||d<.035) return;
      const name=String(mesh.name||'');
      if(/(?:^|[-_ ])(?:floor|ceiling|walkway|ground|roof|slab)(?:$|[-_ ])/i.test(name)&&!/(plate|glyph|socket|secret)/i.test(name))return; // Do not reserve the actual supporting surface even inside a named puzzle root.
      if((w>8||d>8)&&!semantic)return; // Structural batches are handled by floor/collision; large semantic props still reserve their actual volume.
      if(w>64||d>64||(!semantic&&h<.045))return; // Avoid indexing world-sized aggregates and flat decorative overlays.
      insert({minX:b.min.x,maxX:b.max.x,minY:b.min.y,maxY:b.max.y,minZ:b.min.z,maxZ:b.max.z,semantic});
    }
    for(const c of controls||[]){
      const o=c?.object;if(!o)continue;
      const p=o.getWorldPosition&&THREE?.Vector3?o.getWorldPosition(new THREE.Vector3()):o.position;
      if(!p||![p.x,p.y,p.z].every(Number.isFinite))continue;
      const y=Number.isFinite(c.floorY)?c.floorY:p.y;
      insert({minX:p.x-.6,maxX:p.x+.6,minZ:p.z-.6,maxZ:p.z+.6,minY:y-.1,maxY:y+.8,semantic:true});
    }
    function clearBox(q){
      // Test the entire volume, including props lying between point samples.
      if(!q||![q.minX,q.maxX,q.minY,q.maxY,q.minZ,q.maxZ].every(Number.isFinite)
        ||q.minX>=q.maxX||q.minY>=q.maxY||q.minZ>=q.maxZ)return false;
      for(let z=Math.floor(q.minZ);z<=Math.floor(q.maxZ);z++)for(let x=Math.floor(q.minX);x<=Math.floor(q.maxX);x++){
        if((cells.get(x+','+z)||[]).some(b=>b.maxY>q.minY+(b.semantic?-.015:.045)&&b.minY<q.maxY&&
          q.maxX>b.minX&&q.minX<b.maxX&&q.maxZ>b.minZ&&q.minZ<b.maxZ))return false;
      }
      return true;
    }
    const clear=(x,z,y,half=CLEARANCE,height=.85)=>clearBox({
      minX:x-half,maxX:x+half,minZ:z-half,maxZ:z+half,minY:y,maxY:y+height
    }); // Legacy basin callers and other fixtures share the same height-aware spatial index.
    clear.box=clearBox;clear.addBox=addBox;
    return clear;
  }
  return Object.freeze({reservations});
});
