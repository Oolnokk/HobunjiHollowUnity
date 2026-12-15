// WebGL Camera Geometry Lab experiment: render the live, skinned overwear alpha once,
// then reject covered wing fragments directly in their ordinary color shader.
// No gameplay defaults, stencil materials, authored geometry or GPU readbacks are changed.
(function(global){
  'use strict';
  const marker='#include <clipping_planes_fragment>'; // Standard MeshBasicMaterial fragment hook.
  function patchFragmentShader(shader,uniforms){
    if(!shader.fragmentShader.includes(marker))return false;
    Object.assign(shader.uniforms,uniforms);
    shader.fragmentShader='uniform sampler2D hobunjiOverwearMask;\nuniform vec2 hobunjiOverwearMaskSize;\nuniform float hobunjiOverwearMaskEnabled;\n'+
      shader.fragmentShader.replace(marker,marker+'\n  if (hobunjiOverwearMaskEnabled > 0.5 && texture2D(hobunjiOverwearMask, gl_FragCoord.xy / hobunjiOverwearMaskSize).a > 0.001) discard;\n');
    return true;
  }
  function create(THREE,renderer){
    const maskScene=new THREE.Scene(); // Only the current owner's actual portrait faces are submitted.
    const size=new THREE.Vector2(),clear=new THREE.Color(),viewport=new THREE.Vector4(),scissor=new THREE.Vector4();
    const hidden=new THREE.MeshBasicMaterial();hidden.visible=false;
    const uniforms={hobunjiOverwearMask:{value:null},hobunjiOverwearMaskSize:{value:new THREE.Vector2(1,1)},hobunjiOverwearMaskEnabled:{value:0}};
    const patched=new WeakSet(),maskMaterials=new Map(),proxies=new Map(); // Reused between orbit frames.
    let target=null,owner=null,signature=[],shaderError=false;
    function resetProxies(){
      for(const proxy of proxies.values())maskScene.remove(proxy);
      proxies.clear();
      for(const m of maskMaterials.values())m.dispose();
      maskMaterials.clear();signature=[];
    }
    function patch(material){
      if(!material?.isMeshBasicMaterial||material.isNodeMaterial||material.isShaderMaterial)return false;
      if(patched.has(material))return true;
      const before=material.onBeforeCompile,cache=material.customProgramCacheKey;
      material.onBeforeCompile=function(shader,renderer){
        before?.call(this,shader,renderer);
        if(!patchFragmentShader(shader,uniforms)){shaderError=true;uniforms.hobunjiOverwearMaskEnabled.value=0;}
      };
      material.customProgramCacheKey=function(){return (cache?.call(this)||'')+'|hobunji-overwear-fragment-preview-v1';};
      material.needsUpdate=true;patched.add(material);return true;
    }
    function prepare(root,rig,scene,camera){
      finish();
      if(shaderError)return {active:false,calls:0,reason:'Shader hook unsupported; using stencil'};
      const entries=global.HobunjiOverwearHandOcclusion?.previewFaces(root,scene)||[];
      if(owner!==root){owner=root;resetProxies();}
      if(!entries.length){if(signature.length)resetProxies();return {active:false,calls:0,reason:'No ready overwear alpha; using stencil fallback'};}
      let wingCount=0,unsupported=false;
      rig?.group?.traverse?.(mesh=>{
        if(!mesh.isMesh||mesh.userData?.hobunjiPortraitOccludedWingLayer!==true)return;
        for(const material of [].concat(mesh.material||[])){wingCount++;if(!patch(material))unsupported=true;}
      });
      if(!wingCount||unsupported)return {active:false,calls:0,reason:'Wing materials not ready/supported; using stencil'};
      const same=entries.length===signature.length&&entries.every((e,i)=>e.mesh===signature[i].mesh&&e.face.stamp===signature[i].face.stamp&&e.group===signature[i].group);
      if(!same){
        resetProxies();signature=entries;
        for(const e of entries){
          let material=maskMaterials.get(e.face.stamp);
          if(!material){
            // Same map, cutoff and front/back culling as the stencil, but write a mask texture instead.
            material=e.face.stamp.clone();material.colorWrite=true;material.stencilWrite=false;material.depthWrite=false;material.depthTest=false;
            material.transparent=false;material.toneMapped=false;material.blending=THREE.NoBlending;
            material.skinning=!!(e.mesh.isSkinnedMesh&&e.mesh.geometry.attributes?.skinIndex&&e.source.skinning!==false);
            maskMaterials.set(e.face.stamp,material);
          }
          let proxy=proxies.get(e.mesh);
          if(!proxy){
            const materials=Array.isArray(e.mesh.material)?e.mesh.material.map(()=>hidden):material;
            proxy=e.mesh.isSkinnedMesh?new THREE.SkinnedMesh(e.mesh.geometry,materials):new THREE.Mesh(e.mesh.geometry,materials);
            // Use the exact original skeleton and bind inverse, including the current world transform.
            // Avoid SkinnedMesh.updateMatrixWorld recomputing the copied inverse for the detached proxy.
            if(e.mesh.isSkinnedMesh){proxy.skeleton=e.mesh.skeleton;proxy.updateMatrixWorld=THREE.Mesh.prototype.updateMatrixWorld;}
            proxy.matrixAutoUpdate=false;proxy.frustumCulled=false;proxies.set(e.mesh,proxy);maskScene.add(proxy);
          }
          if(Array.isArray(proxy.material)&&e.group)proxy.material[e.group.materialIndex]=material;
        }
      }
      scene.updateMatrixWorld(true);camera.updateMatrixWorld(true);
      for(const [source,proxy] of proxies){
        proxy.matrix.copy(source.matrixWorld);proxy.matrixWorldNeedsUpdate=true;proxy.visible=true;
        if(source.isSkinnedMesh){proxy.bindMatrix.copy(source.bindMatrix);proxy.bindMatrixInverse.copy(source.bindMatrixInverse);}
      }
      renderer.getDrawingBufferSize(size);
      if(!(size.x>0&&size.y>0))return {active:false,calls:0,reason:'Empty drawing buffer'};
      if(!target)target=new THREE.WebGLRenderTarget(size.x,size.y,{minFilter:THREE.NearestFilter,magFilter:THREE.NearestFilter,
        format:THREE.RGBAFormat,depthBuffer:false,stencilBuffer:false,generateMipmaps:false});
      else if(target.width!==size.x||target.height!==size.y)target.setSize(size.x,size.y);
      target.texture.generateMipmaps=false;
      const previous=renderer.getRenderTarget(),alpha=renderer.getClearAlpha(),autoClear=renderer.autoClear,scissorTest=renderer.getScissorTest();
      renderer.getClearColor(clear);renderer.getViewport(viewport);renderer.getScissor(scissor);
      let calls=0;
      try{
        renderer.setRenderTarget(target);renderer.setScissorTest(false);renderer.setClearColor(0,0);renderer.autoClear=false;
        renderer.clear(true,false,false);renderer.render(maskScene,camera);calls=renderer.info?.render?.calls??0;
      }catch(error){
        return {active:false,calls,reason:'Mask render failed: '+String(error?.message||error)};
      }finally{
        renderer.setRenderTarget(previous);renderer.setViewport(viewport);renderer.setScissor(scissor);renderer.setScissorTest(scissorTest);
        renderer.setClearColor(clear,alpha);renderer.autoClear=autoClear;
      }
      uniforms.hobunjiOverwearMask.value=target.texture;uniforms.hobunjiOverwearMaskSize.value.copy(size);uniforms.hobunjiOverwearMaskEnabled.value=1;
      return {active:true,calls,reason:'Shared '+size.x+'×'+size.y+' GPU mask'};
    }
    function finish(){uniforms.hobunjiOverwearMaskEnabled.value=0;}
    function dispose(){finish();resetProxies();target?.dispose();target=null;hidden.dispose();uniforms.hobunjiOverwearMask.value=null;}
    return {prepare,finish,dispose};
  }
  global.HobunjiOverwearFragmentPreview={create,patchFragmentShader};
})(typeof window==='undefined'?globalThis:window);
