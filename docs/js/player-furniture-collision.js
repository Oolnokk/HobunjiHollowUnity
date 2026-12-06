// Player-only narrow phase for authored furniture. No scene traversal or raycast in movement.
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.PlayerFurnitureCollision=api;
})(typeof window!=='undefined'?window:typeof self!=='undefined'?self:globalThis,function(){
  'use strict';
  const EPS=1e-8; // Numerical tolerance for separating axes and support faces.
  const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const axes=[[1,0,0],[0,1,0],[0,0,1]]; // Shared world axes for AABB/parallelepiped SAT.
  function source(root){return root?.userData?.meshById;}
  function parts(root){
    const meshes=source(root);
    if(!meshes?.size)return null;
    const result=[];
    for(const mesh of meshes.values()){
      const part=mesh?.userData?.authoredPart;
      if(!part||mesh.parent!==root)return null; // Unknown/nested sources keep the legacy footprint.
      if(!part.rockShape?.enabled && ['banner','liquidSurface','transparentBillboardSurface'].includes(part.kind))continue;
      if(mesh.visible===false||mesh.material?.visible===false)continue;
      if(part.kind==='glb'||!mesh.geometry)return null; // Never substitute a tiny async GLB placeholder for a physical model.
      const geometry=mesh.geometry;
      if(!geometry.boundingBox)geometry.computeBoundingBox?.();
      const box=geometry.boundingBox;
      if(!box||![box.min.x,box.min.y,box.min.z,box.max.x,box.max.y,box.max.z].every(Number.isFinite))return null;
      if(box.max.x<box.min.x||box.max.y<box.min.y||box.max.z<box.min.z)return null;
      result.push(mesh);
    }
    return result.length?result:null;
  }
  function transformedBox(mesh,m){
    const box=mesh.geometry.boundingBox;
    if(!m||m.length<16||!box)return null;
    const x=(box.min.x+box.max.x)*.5,y=(box.min.y+box.max.y)*.5,z=(box.min.z+box.max.z)*.5;
    const hx=(box.max.x-box.min.x)*.5,hy=(box.max.y-box.min.y)*.5,hz=(box.max.z-box.min.z)*.5;
    const center=[m[0]*x+m[4]*y+m[8]*z+m[12],m[1]*x+m[5]*y+m[9]*z+m[13],m[2]*x+m[6]*y+m[10]*z+m[14]];
    const edges=[[m[0]*hx,m[1]*hx,m[2]*hx],[m[4]*hy,m[5]*hy,m[6]*hy],[m[8]*hz,m[9]*hz,m[10]*hz]];
    if(!center.every(Number.isFinite)||!edges.every(e=>e.every(Number.isFinite)))return null;
    return {center,edges};
  }
  // This placement-time envelope is only a broad phase, not a collision test.
  // It includes overhanging parts outside the old authored tile footprint.
  function localEnvelope(root){
    const data=root?.userData?.authoredFurnitureData;
    if(data?.processingWarps?.some(warp=>warp.enabled!==false))return null; // Deforming parts retain legacy collision.
    const meshes=parts(root);
    if(!meshes)return null;
    let x=0,y=0,z=0;
    for(const mesh of meshes){
      mesh.updateMatrix?.();
      const shape=transformedBox(mesh,mesh.matrix?.elements);
      if(!shape)return null;
      x=Math.max(x,Math.abs(shape.center[0])+shape.edges.reduce((s,e)=>s+Math.abs(e[0]),0));
      y=Math.max(y,Math.abs(shape.center[1])+shape.edges.reduce((s,e)=>s+Math.abs(e[1]),0));
      z=Math.max(z,Math.abs(shape.center[2])+shape.edges.reduce((s,e)=>s+Math.abs(e[2]),0));
    }
    return {x,y,z};
  }
  function makeShape(mesh){
    const matrix=mesh.matrixWorld?.elements;
    const shape=transformedBox(mesh,matrix);
    if(!shape)return null;
    const {center,edges}=shape;
    const normals=[cross(edges[1],edges[2]),cross(edges[2],edges[0]),cross(edges[0],edges[1])];
    const candidates=[...axes,...normals];
    for(const edge of edges)for(const axis of axes)candidates.push(cross(edge,axis));
    const tests=[];
    for(const a of candidates){
      const len=Math.hypot(a[0],a[1],a[2]);
      if(len<EPS)continue;
      const n=a.map(v=>v/len);
      tests.push({x:n[0],y:n[1],z:n[2],ax:Math.abs(n[0]),ay:Math.abs(n[1]),az:Math.abs(n[2]),r:edges.reduce((s,e)=>s+Math.abs(dot(e,n)),0)});
    }
    const faces=normals.map(a=>{
      const len=Math.hypot(...a);if(len<EPS)return null;
      const n=a.map(v=>v/len);
      return {x:n[0],y:n[1],z:n[2],ay:Math.abs(n[1]),r:edges.reduce((s,e)=>s+Math.abs(dot(e,n)),0)};
    }).filter(Boolean); // Cached actual part-bound faces for vertical support.
    return {center,tests,faces};
  }
  function prepare(root,cache){
    const meshes=parts(root);
    if(!meshes)return null;
    root.updateWorldMatrix?.(true,false); // Only reached after a nearby player broad-phase hit.
    const shapes=[];
    for(const mesh of meshes){
      mesh.updateWorldMatrix?.(false,false); // Only authored direct parts, not decorative descendants.
      const matrix=mesh.matrixWorld?.elements;
      if(!matrix)return null;
      const geometry=mesh.geometry,box=geometry.boundingBox;
      let previous=cache.get(mesh);
      const old=previous?.bounds;
      if(!previous||previous.geometry!==geometry||!previous.matrix.every((v,i)=>v===matrix[i])
        ||old[0]!==box.min.x||old[1]!==box.min.y||old[2]!==box.min.z||old[3]!==box.max.x||old[4]!==box.max.y||old[5]!==box.max.z){
        const shape=makeShape(mesh);
        if(!shape)return null;
        previous={geometry,matrix:Array.from(matrix),bounds:[box.min.x,box.min.y,box.min.z,box.max.x,box.max.y,box.max.z],shape};
        cache.set(mesh,previous);
      }
      shapes.push(previous.shape);
    }
    return shapes;
  }
  function blocks(shapes,x,z,half,feetY,height=1.25){
    const bottom=feetY+.055,top=feetY+height; // Same contact tolerance as WorldCollision.declaredBodyBlocks.
    const cy=(bottom+top)*.5,hy=(top-bottom)*.5;
    for(const shape of shapes){
      const dx=x-shape.center[0],dy=cy-shape.center[1],dz=z-shape.center[2];
      let overlap=true;
      for(const a of shape.tests){
        if(Math.abs(a.x*dx+a.y*dy+a.z*dz)>=a.r+half*(a.ax+a.az)+hy*a.ay-EPS){overlap=false;break;}
      }
      if(overlap)return true;
    }
    return false;
  }
  // Intersect a vertical line with the same transformed part bounds used for body collision.
  // Only a true top face with an upward normal can support a landing.
  function supportAt(shapes,x,z,maxY){
    let best=null;
    for(const shape of shapes){
      const dx=x-shape.center[0],dz=z-shape.center[2];
      let lo=-Infinity,hi=Infinity,normalY=0,inside=true;
      if(shape.faces.length!==3)continue; // Degenerate planes are not physical landing surfaces.
      for(const a of shape.faces){
        const q=a.x*dx+a.z*dz;
        if(a.ay<EPS){
          if(Math.abs(q)>=a.r-EPS){inside=false;break;}
          continue;
        }
        const y1=(-a.r-q)/a.y,y2=(a.r-q)/a.y;
        lo=Math.max(lo,Math.min(y1,y2));
        const upper=Math.max(y1,y2);
        if(upper<hi){hi=upper;normalY=a.ay;}
        if(hi<lo){inside=false;break;}
      }
      const y=hi+shape.center[1];
      if(inside&&normalY>=.999&&Number.isFinite(y)&&y<=maxY&&(best==null||y>best))best=y;
    }
    return best;
  }
  return Object.freeze({source,localEnvelope,prepare,blocks,supportAt});
});
