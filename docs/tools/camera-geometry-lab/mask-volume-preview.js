// Lab-only 3D mask inspection. Extrude the actual thresholded overwear alpha
// in the same portrait-local XY frame used by rig-space flattening.
// The visible face alone smoothly flattens hand geometry inside its deformed Z extrusion.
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
  function extrusion(mask,w,h,step=Infinity){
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
    for(const r of rectangles)for(let y=r.y0;y<r.y1;y+=step)for(let x=r.x0;x<r.x1;x+=step){
      const a=X(x),b=X(Math.min(r.x1,x+step)),c=Y(Math.min(r.y1,y+step)),d=Y(y);
      quad([a,c,1],[b,c,1],[b,d,1],[a,d,1],[0,0,1]);
      quad([a,d,0],[b,d,0],[b,c,0],[a,c,0],[0,0,-1]);
    }
    // Merge adjacent boundary edges with identical normals into long walls.
    for(let y=0;y<=h;y++)for(let x=0;x<w;){
      const sign=Number(at(x,y))-Number(at(x,y-1));if(!sign){x++;continue;}
      const start=x;while(x<w&&Number(at(x,y))-Number(at(x,y-1))===sign)x++;
      wallEdges+=x-start;
      for(let k=start;k<x;k+=step){
        const a=X(k),b=X(Math.min(x,k+step)),v=Y(y);
        if(sign>0)quad([a,v,0],[a,v,1],[b,v,1],[b,v,0],[0,1,0]);
        else quad([a,v,0],[b,v,0],[b,v,1],[a,v,1],[0,-1,0]);
      }
    }
    for(let x=0;x<=w;x++)for(let y=0;y<h;){
      const sign=Number(at(x-1,y))-Number(at(x,y));if(!sign){y++;continue;}
      const start=y;while(y<h&&Number(at(x-1,y))-Number(at(x,y))===sign)y++;
      wallEdges+=y-start;
      for(let k=start;k<y;k+=step){
        const u=X(x),a=Y(Math.min(y,k+step)),b=Y(k);
        if(sign>0)quad([u,a,0],[u,b,0],[u,b,1],[u,a,1],[1,0,0]);
        else quad([u,a,0],[u,a,1],[u,b,1],[u,b,0],[-1,0,0]);
      }
    }
    return {positions,indices,normals,occupied,wallEdges};
  }
  function visibleFace(z){return z>1e-7?'front':z< -1e-7?'back':null;}
  function zBounds(depth,offset,width=1){
    const half=Math.max(.001,depth)*width*.5,center=offset*width;
    return [center-half,center+half];
  }
  function inside(z,top,depth){return z<=top&&z>=top-depth;}
  // Smoothly flatten to the far boundary, leaving all outside points alone.
  // Both depth boundaries have a feather band; the far one already meets
  // the target, and the near one ramps continuously from the original shape.
  const smooth=t=>{t=clamp(t,0,1);return t*t*(3-2*t);};
  function flattenDepth(z,upper,depth,face,feather,xyWeight=1){
    if(!inside(z,upper,depth)||!face||depth<=0)return z;
    const lower=upper-depth,band=Math.min(depth*.5,Math.max(.00001,feather));
    const w=clamp(xyWeight,0,1)*smooth((z-lower)/band)*smooth((upper-z)/band);
    return z+((face==='front'?lower:upper)-z)*w;
  }
  // Deform the real vertices after the ordinary skin/morph shader, before
  // projection. Never discard fragments; preserve all mesh topology.
  function patchVolumeShader(shader,uniforms){
    const vertex='#include <project_vertex>';
    if(!shader.vertexShader.includes(vertex))return false;
    Object.assign(shader.uniforms,uniforms);
    const declarations=[
      'uniform mat4 hobunjiVolumeWorldToLocal;',
      'uniform sampler2D hobunjiVolumeAtlas;',
      'uniform vec4 hobunjiVolumeXY;',
      'uniform vec2 hobunjiVolumeZ;',
      'uniform float hobunjiVolumeDepth;',
      'uniform float hobunjiVolumeActive;',
      'uniform float hobunjiVolumeSide;',
      'uniform float hobunjiVolumeFeather;',
      'float hobunjiVolumeAlpha(vec2 p) {',
      '  if (any(lessThan(p, vec2(0.0))) || any(greaterThan(p, vec2(1.0)))) return 0.0;',
      '  return texture2D(hobunjiVolumeAtlas, p).a;',
      '}',
      // Eight directions at two distances soften the mask silhouette without
      // interpolating the atlas's packed 16-bit depth channels.
      'float hobunjiVolumeRing(vec2 p, vec2 r) {',
      '  vec2 d = r * 0.70710678;',
      '  return (hobunjiVolumeAlpha(p+vec2(r.x,0.0)) + hobunjiVolumeAlpha(p-vec2(r.x,0.0))',
      '        + hobunjiVolumeAlpha(p+vec2(0.0,r.y)) + hobunjiVolumeAlpha(p-vec2(0.0,r.y))',
      '        + hobunjiVolumeAlpha(p+d) + hobunjiVolumeAlpha(p-d)',
      '        + hobunjiVolumeAlpha(p+vec2(d.x,-d.y)) + hobunjiVolumeAlpha(p+vec2(-d.x,d.y))) * 0.125;',
      '}'
    ].join('\n');
    const deform=[
      'if (hobunjiVolumeActive > 0.5) {',
      '  mat4 toVolume = hobunjiVolumeWorldToLocal * modelMatrix;',
      '  vec3 q = (toVolume * vec4(transformed, 1.0)).xyz;',
      '  vec2 p = (q.xy - hobunjiVolumeXY.xy) / hobunjiVolumeXY.zw;',
      '  if (all(greaterThanEqual(p, vec2(0.0))) && all(lessThanEqual(p, vec2(1.0)))) {',
      '    vec4 s = texture2D(hobunjiVolumeAtlas, p);',
      '    float upper = hobunjiVolumeZ.x + ((s.r * 65280.0 + s.g * 255.0) / 65535.0) * hobunjiVolumeZ.y;',
      '    float lower = upper - hobunjiVolumeDepth;',
      '    if (s.a > 0.5 && q.z > lower && q.z < upper) {',
      '      float band = min(hobunjiVolumeDepth * 0.5, max(0.00001, hobunjiVolumeFeather));',
      '      float wz = smoothstep(lower, lower + band, q.z) * (1.0 - smoothstep(upper - band, upper, q.z));',
      '      vec2 r = hobunjiVolumeFeather / hobunjiVolumeXY.zw;',
      '      float inner = hobunjiVolumeRing(p, r * 0.35);',
      '      float outer = hobunjiVolumeRing(p, r);',
      '      float wxy = smoothstep(0.5, 1.0, min(inner, outer * 0.5 + inner * 0.5));',
      '      float targetZ = hobunjiVolumeSide > 0.0 ? lower : upper;',
      '      float dz = (targetZ - q.z) * wz * wxy;',
      '      transformed += inverse(mat3(toVolume)) * vec3(0.0, 0.0, dz);',
      '    }',
      '  }',
      '}'
    ].join('\n');
    shader.vertexShader=declarations+'\n'+shader.vertexShader.replace(vertex,deform+'\n'+vertex);
    return true;
  }
  function create(THREE,scene,renderer){
    const cache=new Map(); // Own both mask volumes; their alpha is read only on outfit changes.
    const group=new THREE.Group();group.name='Lab mask volumes';group.visible=false;scene.add(group);
    const atlasScene=new THREE.Scene(),atlasCamera=new THREE.OrthographicCamera(-1,1,1,-1,.01,100);
    const uniforms={hobunjiVolumeWorldToLocal:{value:new THREE.Matrix4()},hobunjiVolumeAtlas:{value:null},
      hobunjiVolumeXY:{value:new THREE.Vector4()},hobunjiVolumeZ:{value:new THREE.Vector2()},
      hobunjiVolumeDepth:{value:0},hobunjiVolumeActive:{value:0},hobunjiVolumeSide:{value:1},hobunjiVolumeFeather:{value:.04}};
    const atlasMaterial=new THREE.ShaderMaterial({side:THREE.DoubleSide,depthTest:true,depthWrite:true,toneMapped:false,
      uniforms:{range:uniforms.hobunjiVolumeZ},
      vertexShader:'varying float localZ; void main(){localZ=position.z;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
      fragmentShader:'varying float localZ;uniform vec2 range;void main(){float d=floor(clamp((localZ-range.x)/range.y,0.0,1.0)*65535.0+0.5);gl_FragColor=vec4(floor(d/256.0)/255.0,mod(d,256.0)/255.0,0.0,1.0);}'});
    const atlasMesh=new THREE.Mesh(new THREE.BufferGeometry(),atlasMaterial);atlasMesh.frustumCulled=false;atlasScene.add(atlasMesh);
    const initialAtlasGeometry=atlasMesh.geometry;
    const patched=new WeakSet(),point=new THREE.Vector3(),cameraPoint=new THREE.Vector3(),toFront=new THREE.Matrix4(),scratchMatrix=new THREE.Matrix4();
    const viewport=new THREE.Vector4(),scissor=new THREE.Vector4(),clearColor=new THREE.Color();
    let owner=null,target=null,shaderFailed=false,revision=0,atlasKey='';
    function remove(rec){group.remove(rec.mesh);rec.mesh.geometry.dispose();rec.mesh.material.dispose();rec.cap.dispose();}
    function clear(){for(const rec of cache.values())remove(rec);cache.clear();group.visible=false;atlasKey='';}
    function finish(){uniforms.hobunjiVolumeActive.value=0;}
    function patch(material){
      if(!material?.isMeshBasicMaterial||material.isNodeMaterial)return false;
      if(patched.has(material))return true;
      const before=material.onBeforeCompile,key=material.customProgramCacheKey;
      material.onBeforeCompile=function(shader,r){before?.call(this,shader,r);if(!patchVolumeShader(shader,uniforms)){shaderFailed=true;finish();}};
      material.customProgramCacheKey=function(){return (key?.call(this)||'')+'|hobunji-volume-flatten-v2';};
      material.needsUpdate=true;patched.add(material);return true;
    }
    function updatePose(rec,plane,front,width,height,depth,offset){
      plane.updateWorldMatrix(true,true);front.updateWorldMatrix(true,false);
      toFront.copy(front.matrixWorld).invert().multiply(plane.matrixWorld);
      // Relative bone matrices ignore camera orbit and root motion. Re-sample
      // the actual deformed portrait only when the skin changes.
      const key=[width,height,depth,offset,plane.geometry,...toFront.elements];
      if(plane.isSkinnedMesh)for(let i=0;i<plane.skeleton.bones.length;i++){
        scratchMatrix.copy(plane.matrixWorld).invert().multiply(plane.skeleton.bones[i].matrixWorld).multiply(plane.skeleton.boneInverses[i]);
        key.push(...scratchMatrix.elements);
      }
      if(rec.poseKey?.length===key.length&&key.every((v,i)=>typeof v==='number'?Math.abs(v-rec.poseKey[i])<1e-7:v===rec.poseKey[i]))return;
      rec.poseKey=key;rec.revision=++revision;
      const sample=global.PNGPlaneAvatar?.makePortraitSurfaceSampler?.(plane),samples=new Map(),bounds=zBounds(depth,offset,width);
      const p=rec.mesh.geometry.attributes.position,rest=rec.rest;
      let fallback=0;
      for(let i=0;i<p.count;i++){
        const x=rest[i*3],y=rest[i*3+1],z=rest[i*3+2],id=x+':'+y;
        let q=samples.get(id);
        if(!q){
          const posed=sample?.(x+.5,.5-y);
          if(!posed&&plane.isSkinnedMesh)fallback++;
          q=(posed?posed.clone():new THREE.Vector3(x*width,y*height,0)).applyMatrix4(toFront);samples.set(id,q);
        }
        p.setXYZ(i,q.x,q.y,q.z+(z?bounds[1]:bounds[0]));
      }
      p.needsUpdate=true;rec.mesh.geometry.computeBoundingBox();rec.cap.computeBoundingBox();
      rec.depth=bounds[1]-bounds[0];rec.fallback=fallback;
    }
    function renderAtlas(rec){
      if(!renderer)return false;
      if(!target)target=new THREE.WebGLRenderTarget(1024,1024,{minFilter:THREE.NearestFilter,magFilter:THREE.NearestFilter,format:THREE.RGBAFormat,depthBuffer:true,stencilBuffer:false});
      target.texture.generateMipmaps=false;
      const key=rec.revision+':'+rec.depth;
      if(atlasKey===key)return true;
      const box=rec.cap.boundingBox;if(!box||box.isEmpty())return false;
      const pad=.001,loX=box.min.x-pad,loY=box.min.y-pad,hiX=box.max.x+pad,hiY=box.max.y+pad;
      const loZ=box.min.z-pad,span=Math.max(.002,box.max.z-box.min.z+2*pad);
      uniforms.hobunjiVolumeXY.value.set(loX,loY,hiX-loX,hiY-loY);
      uniforms.hobunjiVolumeZ.value.set(loZ,span);
      atlasMesh.geometry=rec.cap;
      atlasCamera.left=loX;atlasCamera.right=hiX;atlasCamera.bottom=loY;atlasCamera.top=hiY;
      atlasCamera.position.set(0,0,box.max.z+1);atlasCamera.far=Math.max(2,span+2);atlasCamera.updateProjectionMatrix();atlasCamera.updateMatrixWorld(true);
      const prev=renderer.getRenderTarget(),alpha=renderer.getClearAlpha(),auto=renderer.autoClear,scissorTest=renderer.getScissorTest();
      renderer.getViewport(viewport);renderer.getScissor(scissor);renderer.getClearColor(clearColor);
      try{
        renderer.setRenderTarget(target);renderer.setScissorTest(false);renderer.setClearColor(0,0);renderer.autoClear=false;renderer.clear(true,true,false);renderer.render(atlasScene,atlasCamera);
      }finally{
        renderer.setRenderTarget(prev);renderer.setViewport(viewport);renderer.setScissor(scissor);renderer.setScissorTest(scissorTest);renderer.setClearColor(clearColor,alpha);renderer.autoClear=auto;
      }
      atlasKey=key;uniforms.hobunjiVolumeAtlas.value=target.texture;return true;
    }
    function update(root,{visible=false,selection='both',enabled=false,frontDepth=.25,frontOffset=.125,backDepth=.5,backOffset=0,feather=.04,camera,rig}={}){
      finish();
      if(owner!==root){clear();owner=root;shaderFailed=false;}
      group.visible=visible;
      if((!visible&&!enabled)||!root)return {active:false,reason:'off'};
      const draws=global.HobunjiOverwearHandOcclusion?.previewFaces(root,scene)||[];
      const frontPlane=root.userData?.neckRig?.skinnedPlane||global.PNGPlaneAvatar?.portraitFaceMeshes?.(root)?.find(m=>/front_plane/.test(m.name||''));
      const width=Number(root.userData?.portraitModelWidth),height=Number(root.userData?.portraitModelHeight);
      if(!frontPlane||!(width>0&&height>0))return {active:false,reason:'portrait frame unavailable'};
      frontPlane.updateWorldMatrix(true,false);uniforms.hobunjiVolumeWorldToLocal.value.copy(frontPlane.matrixWorld).invert();
      let activeFace=null;
      if(camera){
        camera.updateWorldMatrix(true,false);
        if(camera.isOrthographicCamera)cameraPoint.set(0,0,1).transformDirection(camera.matrixWorld).transformDirection(uniforms.hobunjiVolumeWorldToLocal.value);
        else cameraPoint.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(uniforms.hobunjiVolumeWorldToLocal.value);
        activeFace=visibleFace(cameraPoint.z);
      }
      const wanted=new Set(),counts={front:0,back:0};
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
            // Subdivide long faces so the overlay follows the skin rather than
            // spanning a bend with one large rigid quad.
            const shape=extrusion(mask,image.width,image.height,2);
            if(!shape.occupied)continue;
            const geo=new THREE.BufferGeometry(),pos=new THREE.Float32BufferAttribute(shape.positions,3);
            geo.setAttribute('position',pos);geo.setAttribute('normal',new THREE.Float32BufferAttribute(shape.normals,3));geo.setIndex(shape.indices);
            const cap=new THREE.BufferGeometry();cap.setAttribute('position',pos);
            const top=[];for(let i=0;i<shape.indices.length;i+=3)if(shape.normals[shape.indices[i]*3+2]===1)top.push(...shape.indices.slice(i,i+3));
            cap.setIndex(top);
            const material=new THREE.MeshBasicMaterial({color:face==='front'?0x28c5ff:0xffa33a,opacity:.29,transparent:true,depthTest:false,depthWrite:false,side:THREE.DoubleSide,stencilWrite:false,toneMapped:false});
            const mesh=new THREE.Mesh(geo,material);mesh.name='Mask volume '+face;mesh.matrixAutoUpdate=false;mesh.frustumCulled=false;mesh.renderOrder=1000+(face==='back'?1:0);
            group.add(mesh);rec={mesh,cap,key,rest:new Float32Array(shape.positions),occupied:shape.occupied};cache.set(face,rec);
          }catch(error){return {active:false,reason:'Mask extrusion failed: '+String(error?.message||error)};}
        }
        const depth=face==='front'?frontDepth:backDepth,offset=face==='front'?frontOffset:backOffset;
        updatePose(rec,plane,frontPlane,width,height,depth,offset);
        rec.mesh.matrix.copy(frontPlane.matrixWorld);rec.mesh.matrixWorldNeedsUpdate=true;
        rec.mesh.visible=visible&&(selection==='both'||selection===face||(selection==='active'&&face===activeFace));
        counts[face]=rec.occupied;
      }
      for(const [face,rec] of cache)if(!wanted.has(face)){remove(rec);cache.delete(face);}
      const rec=cache.get(activeFace);
      let applied=false;
      if(enabled&&rec&&!shaderFailed){
        let materials=0,unsupported=false;
        for(const side of ['left','right']){
          const visual=rig?.group?.getObjectByName(side+'_hand_visual');
          visual?.traverse(mesh=>{if(!mesh.isMesh)return;for(const material of [].concat(mesh.material||[])){materials++;if(!patch(material))unsupported=true;}});
        }
        if(materials&&!unsupported&&renderAtlas(rec)){
          uniforms.hobunjiVolumeDepth.value=rec.depth;
          uniforms.hobunjiVolumeSide.value=activeFace==='front'?1:-1;
          uniforms.hobunjiVolumeFeather.value=Math.max(.00001,feather*width);
          uniforms.hobunjiVolumeActive.value=1;applied=true;
        }
      }
      return {active:applied,face:activeFace,reason:'front '+counts.front+' px · rear '+counts.back+' px · '+(enabled?(applied?activeFace+' flattening active':(activeFace||'edge-on')+' flattening inactive'):'overlay only')+(rec?.fallback?' · '+rec.fallback+' samples outside skin grid':'')};
    }
    function dispose(){finish();clear();group.removeFromParent();target?.dispose();atlasMaterial.dispose();initialAtlasGeometry.dispose();}
    return {update,finish,dispose};
  }
  global.HobunjiMaskVolumePreview={create,rasterMask,extrusion,visibleFace,zBounds,inside,flattenDepth,patchVolumeShader};
})(typeof window==='undefined'?globalThis:window);
