// Lab-only 3D mask inspection. Extrude the actual thresholded overwear alpha
// in the same portrait-local XY frame used by rig-space flattening.
// No guessed hull, contour fill, new bake, collision or gameplay changes.
(function(global){
  'use strict';
  const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
  function rasterMask(pixels,width,height,{repeatX=1,offsetX=0,reverse=false,cutoff=.35}={}){
    const mask=new Uint8Array(width*height);
    for(let x=0;x<width;x++){
      let u=(x+.5)/width;if(reverse)u=1-u;
      const ix=clamp(Math.floor((u*repeatX+offsetX)*width),0,width-1);
      for(let y=0;y<height;y++)mask[y*width+x]=pixels[(y*width+ix)*4+3]>=cutoff*255?1:0;
    }
    return mask;
  }
  // Closed pixel-exact extrusion: row runs form the caps; only exposed
  // edges form side walls. Transparent holes and disconnected islands survive.
  // Output is in normalized portrait XY, positive Z from 0 to 1.
  function extrusion(mask,w,h){
    const positions=[],indices=[],normals=[];
    let occupied=0,wallEdges=0;
    const at=(x,y)=>x>=0&&x<w&&y>=0&&y<h&&mask[y*w+x]!==0;
    function quad(a,b,c,d,n){
      const i=positions.length/3;positions.push(...a,...b,...c,...d);
      normals.push(...n,...n,...n,...n);indices.push(i,i+1,i+2,i,i+2,i+3);
    }
    const X=x=>x/w-.5,Y=y=>.5-y/h;
    // Maximal horizontal runs, merged vertically where their span matches.
    const rectangles=[],open=new Map();
    for(let y=0;y<=h;y++){
      const next=new Map();
      if(y<h)for(let x=0;x<w;){
        if(!at(x,y)){x++;continue;}
        const start=x;while(x<w&&at(x,y))x++;
        occupied+=x-start;const key=start+':'+x;
        const rect=open.get(key)||{x0:start,x1:x,y0:y,y1:y};
        rect.y1=y+1;next.set(key,rect);
      }
      for(const [key,rect] of open)if(!next.has(key))rectangles.push(rect);
      open.clear();for(const [key,rect] of next)open.set(key,rect);
    }
    for(const r of rectangles){
      const a=X(r.x0),b=X(r.x1),c=Y(r.y1),d=Y(r.y0);
      quad([a,c,1],[b,c,1],[b,d,1],[a,d,1],[0,0,1]);
      quad([a,d,0],[b,d,0],[b,c,0],[a,c,0],[0,0,-1]);
    }
    // Merge adjacent boundary edges with identical normals into long walls.
    for(let y=0;y<=h;y++)for(let x=0;x<w;){
      const sign=Number(at(x,y))-Number(at(x,y-1));if(!sign){x++;continue;}
      const start=x;while(x<w&&Number(at(x,y))-Number(at(x,y-1))===sign)x++;
      wallEdges+=x-start;const a=X(start),b=X(x),v=Y(y);
      if(sign>0)quad([a,v,0],[a,v,1],[b,v,1],[b,v,0],[0,1,0]);
      else quad([a,v,0],[b,v,0],[b,v,1],[a,v,1],[0,-1,0]);
    }
    for(let x=0;x<=w;x++)for(let y=0;y<h;){
      const sign=Number(at(x-1,y))-Number(at(x,y));if(!sign){y++;continue;}
      const start=y;while(y<h&&Number(at(x-1,y))-Number(at(x,y))===sign)y++;
      wallEdges+=y-start;const u=X(x),a=Y(y),b=Y(start);
      if(sign>0)quad([u,a,0],[u,b,0],[u,b,1],[u,a,1],[1,0,0]);
      else quad([u,a,0],[u,a,1],[u,b,1],[u,b,0],[-1,0,0]);
    }
    return {positions,indices,normals,occupied,wallEdges};
  }
  function create(THREE,scene){
    const cache=new Map(); // Face-specific geometry, rebuilt only when the mask or UV transform changes.
    const group=new THREE.Group();group.name='Lab mask volumes';group.visible=false;scene.add(group);
    let owner=null;
    function remove(rec){group.remove(rec.mesh);rec.mesh.geometry.dispose();rec.mesh.material.dispose();}
    function clear(){for(const rec of cache.values())remove(rec);cache.clear();group.visible=false;}
    function update(root,{visible=false,selection='both',depth=.25}={}){
      if(owner!==root){clear();owner=root;}
      group.visible=visible;
      if(!visible||!root)return {active:false,reason:'hidden'};
      const draws=global.HobunjiOverwearHandOcclusion?.previewFaces(root,scene)||[];
      const frontPlane=root.userData?.neckRig?.skinnedPlane||global.PNGPlaneAvatar?.portraitFaceMeshes?.(root)?.find(m=>/front_plane/.test(m.name||''));
      const width=Number(root.userData?.portraitModelWidth),height=Number(root.userData?.portraitModelHeight);
      if(!(width>0&&height>0))return {active:false,reason:'portrait size unavailable'};
      const wanted=new Set(),counts={front:0,back:0};
      let triangles=0;
      for(const entry of draws){
        const texture=entry.face.texture,face=texture?.userData?.hobunjiPortraitFlip?.face;
        if(!['front','back'].includes(face)||wanted.has(face))continue;
        wanted.add(face);
        const plane=entry.mesh,image=texture.image;
        if(!image?.width||!image?.height||!image.getContext)continue;
        const reverse=plane.geometry?.userData?.portraitReverseU===true||plane.userData?.hobunjiPortraitReverseU===true;
        const cutoff=entry.face.stamp?.alphaTest??.35;
        const key=[texture,texture.version,texture.repeat.x,texture.offset.x,reverse,cutoff];
        let rec=cache.get(face);
        if(!rec||!key.every((v,i)=>v===rec.key[i])){
          if(rec){remove(rec);cache.delete(face);}
          try{
            const rgba=image.getContext('2d',{willReadFrequently:true}).getImageData(0,0,image.width,image.height).data;
            const mask=rasterMask(rgba,image.width,image.height,{repeatX:texture.repeat.x,offsetX:texture.offset.x,reverse,cutoff});
            const shape=extrusion(mask,image.width,image.height);
            if(!shape.occupied)continue;
            const geo=new THREE.BufferGeometry();
            geo.setAttribute('position',new THREE.Float32BufferAttribute(shape.positions,3));
            geo.setAttribute('normal',new THREE.Float32BufferAttribute(shape.normals,3));
            geo.setIndex(shape.indices);
            const material=new THREE.MeshBasicMaterial({color:face==='front'?0x28c5ff:0xffa33a,opacity:.29,transparent:true,
              depthTest:false,depthWrite:false,side:THREE.DoubleSide,stencilWrite:false,toneMapped:false});
            const mesh=new THREE.Mesh(geo,material);
            mesh.name='Mask volume '+face;mesh.matrixAutoUpdate=false;mesh.frustumCulled=false;mesh.renderOrder=1000+(face==='back'?1:0);
            group.add(mesh);rec={mesh,key,occupied:shape.occupied,triangles:shape.indices.length/3};cache.set(face,rec);
          }catch(error){return {active:false,reason:'Mask extrusion failed: '+String(error?.message||error)};}
        }
        // Front region is one-sided; rear region spans both sides. Work in
        // the face's local frame, so split and shared portrait planes agree.
        const mesh=rec.mesh,z=Math.max(.001,depth)*width;
        plane.updateWorldMatrix(true,false);
        mesh.matrix.copy(plane.matrixWorld);
        mesh.matrix.multiply(new THREE.Matrix4().makeTranslation(0,0,face==='back'?-z:0));
        mesh.matrix.multiply(new THREE.Matrix4().makeScale(width,height,face==='back'?2*z:z));
        mesh.matrixWorldNeedsUpdate=true;
        mesh.visible=selection==='both'||selection===face;
        counts[face]=rec.occupied;if(mesh.visible)triangles+=rec.triangles;
      }
      for(const [face,rec] of cache)if(!wanted.has(face)){remove(rec);cache.delete(face);}
      return {active:counts.front+counts.back>0,reason:counts.front+counts.back?'front '+counts.front+' px · rear '+counts.back+' px · '+triangles+' visible triangles':'waiting for clothing alpha / no overwear'};
    }
    function dispose(){clear();group.removeFromParent();}
    return {update,dispose};
  }
  global.HobunjiMaskVolumePreview={create,rasterMask,extrusion};
})(typeof window==='undefined'?globalThis:window);
