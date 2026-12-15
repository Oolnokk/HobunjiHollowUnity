// Cached, owner-local overwear alpha for the connected parrot hand/wing primitive.
// Reuse the live portrait mesh (including current skin, crop, and view), not a
// second rig. Only a clothed wing draw borrows stencil bit 1, then releases it.
(function(global){
  'use strict';
  if (global.HobunjiOverwearHandOcclusion) return;
  const BIT = 0x02; // Same sequential scratch bit as pants/foot occlusion.
  const unsafe = global.HobunjiOwnerStencilUnsafeRenderers ||= new WeakSet();
  const keys = ['stencilWrite','stencilWriteMask','stencilFunc','stencilRef','stencilFuncMask','stencilFail','stencilZFail','stencilZPass'];
  let pending = null; // Cleanup for the single synchronous native draw.
  const previewOwners=new WeakMap(); // Lab-only access to the exact baked face masks; not iterated during gameplay.
  function finish(){ pending?.(); }
  function inScene(mesh,scene){
    for(let node=mesh;node;node=node.parent){ if(node.visible===false)return false; if(node===scene)return true; }
    return false;
  }
  function hasOverwear(profile){
    const worn = group => !!group && group.id !== 'none' && (group.layers?.length || group.id);
    return !!(worn(profile?.armCosmetic) || (profile?.torsoCosmetic?.slot !== 'torso' && worn(profile?.torsoCosmetic)));
  }
  function create(THREE, root, profile){
    if(!root)return null;
    let generation=0, disposed=false, faces=null; // Only completed wardrobe generations own GPU resources.
    const stats={status:'none',stamps:0,releases:0,maskedDraws:0,fallbacks:0,failures:0,geometricSkips:0};
    function releaseFaces(){
      finish();
      if(faces)for(const face of Object.values(faces)){if(!face)continue;face.texture.dispose();face.stamp.dispose();face.release.dispose();}
      faces=null;
    }
    function makeFace(canvas,face){
      // Inspect alpha once at bake time, never on a draw. Missing artwork or
      // a fully transparent resolved outfit must not cost repeated stencil draws.
      const cutoff=global.HobunjiSpritePngSurface?.maskAlphaTest?.() || .35;
      try{
        const pixels=canvas.getContext('2d',{willReadFrequently:true}).getImageData(0,0,canvas.width,canvas.height).data;
        let occupied=false;
        for(let i=3;i<pixels.length;i+=4)if(pixels[i]>=cutoff*255){occupied=true;break;}
        if(!occupied)return null;
      }catch(_){ /* A readable GPU texture may still have an unavailable CPU readback. */ }
      const texture=global.PNGPlaneAvatar.makePortraitTexture(THREE,canvas,'owner_overwear_'+face,face); // Same UV flip control as the live portrait.
      const options={map:texture,side:THREE.FrontSide,alphaTest:cutoff,
        transparent:false,colorWrite:false,depthWrite:false,depthTest:false,stencilWrite:true,stencilWriteMask:BIT,
        stencilFunc:THREE.AlwaysStencilFunc,stencilRef:BIT,stencilFuncMask:BIT,stencilFail:THREE.KeepStencilOp,
        stencilZFail:THREE.KeepStencilOp,stencilZPass:THREE.ReplaceStencilOp};
      const stamp=new THREE.MeshBasicMaterial(options); // Separate immutable stencil operations for WebGPU pipeline caches.
      const release=new THREE.MeshBasicMaterial({...options,stencilZPass:THREE.ZeroStencilOp});
      return {texture,stamp,release};
    }
    async function refresh(nextProfile){
      const token=++generation; // Unequip and disposal immediately invalidate a pending bake.
      releaseFaces();
      if(disposed||!hasOverwear(nextProfile)){stats.status='none';return false;}
      const avatar=global.PNGPlaneAvatar, preview=global.NpcAvatarPreview, data=root.userData;
      const source=data?.sourceCanvas;
      if(!avatar?.makePortraitTexture||!avatar?.portraitFaceMeshes||!preview?.renderProfileToCanvas||!source?.width||!source?.height){
        stats.status='unavailable';return false;
      }
      stats.status='baking';
      async function bake(view){
        const canvas=global.document.createElement('canvas');canvas.width=source.width;canvas.height=source.height;
        await preview.renderProfileToCanvas(canvas,nextProfile,{forceEyesOpen:true,onlyOverwear:true,portraitView:view});
        if(canvas.hobunjiOverwearOnly!==true)throw Error('overwear-only compositor unavailable'); // Never accidentally mask the entire body.
        return canvas;
      }
      try{
        const explicitRear=!!data.backCanvas; // A silhouette rear uses the same source orientation as the front.
        const [front,rear]=await Promise.all([bake('front'),explicitRear?bake('behind'):null]);
        if(disposed||token!==generation)return false;
        faces={front:makeFace(front,'front')};
        faces.back=makeFace(rear?avatar.makeVariantCanvas(rear,{flipX:true}):front,'back');
        if(!faces.front&&!faces.back){faces=null;stats.status='empty';return false;}
        stats.status='ready';return true;
      }catch(error){
        if(!disposed&&token===generation){releaseFaces();stats.status='failed: '+String(error?.message||error).slice(0,100);}
        return false;
      }
    }
    function faceDraws(scene){
      const draws=[]; // At most two material groups of the exact current owner portrait.
      const data=root.userData;
      for(const mesh of global.PNGPlaneAvatar.portraitFaceMeshes(root)){
        if(!mesh?.geometry||!inScene(mesh,scene))continue;
        const materials=Array.isArray(mesh.material)?mesh.material:[mesh.material];
        for(let index=0;index<materials.length;index++){
          const source=materials[index];
          if(!source||source.visible===false)continue;
          const name=String(source.name||'');
          const side=source.map===data.frontTexture||/avatar_.*front_material/.test(name)?'front':
            source.map===data.backTexture||/avatar_.*back_material/.test(name)?'back':null;
          if(!side)continue; // Never stamp hats, other owners, or unrelated meshes.
          const face=faces[side];
          if(!face)continue;
          const groups=materials.length>1?mesh.geometry.groups.filter(group=>group.materialIndex===index):[null];
          for(const group of groups)draws.push({mesh,group,face,source});
        }
      }
      return draws;
    }
    function begin(renderer,scene,camera,material,mesh){
      if(root.userData?.hobunjiPreviewDisableOverwearStencil===true)return; // Lab-only draw isolation; ordinary gameplay never sets this flag.
      if(!faces||disposed||!material||material.depthTest===false||unsafe.has(renderer))return;
      if(global.HobunjiCameraRelativeHandGeometry?.geometricOverwearOcclusion?.(root,mesh)){stats.geometricSkips++;return;} // The wing is really behind the portrait (js/camera-relative-hand-geometry.js); no screen-space cut.
      finish();
      global.PantsGarmentRenderer?.finishFootOcclusion?.(); // The scratch bit is never shared by overlapping draws.
      if(material.colorWrite===false&&material.depthWrite===false)return; // Nothing to occlude in this submission.
      if(scene.overrideMaterial && !(material.userData?.hobunjiGeneratedShellOutline||material.userData?.hobunjiScreenOutlineMask))return;
      if(material.stencilWrite&&material.stencilFunc!==THREE.AlwaysStencilFunc){stats.fallbacks++;return;}
      const gpu=typeof renderer.drawObjectNow==='function',target=renderer.getRenderTarget?.();
      if(target?!target.stencilBuffer:gpu?renderer.stencil===false:!renderer.getContext?.()?.getContextAttributes?.()?.stencil){
        stats.fallbacks++;return;
      }
      if(!gpu&&(!renderer.renderBufferDirect||!renderer.state?.buffers?.stencil)){stats.fallbacks++;return;}
      const draws=faceDraws(scene);
      if(!draws.length){stats.fallbacks++;return;}
      const saved=Object.fromEntries(keys.map(key=>[key,material[key]]));
      const attempted=[]; // Release every possibly submitted mask, including one whose driver threw.
      function submit(entry,release){
        const {mesh,group,face,source}=entry,mask=release?face.release:face.stamp;
        const skinning=!!(mesh.isSkinnedMesh&&mesh.geometry.attributes?.skinIndex&&source.skinning!==false);
        if(mask.skinning!==skinning){mask.skinning=skinning;mask.needsUpdate=true;}
        if(gpu)return renderer.drawObjectNow(mesh,mask,scene,camera,group)!==false;
        mesh.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse,mesh.matrixWorld);
        mesh.normalMatrix.getNormalMatrix(mesh.modelViewMatrix);
        renderer.renderBufferDirect(camera,scene,mesh.geometry,mask,mesh,group);
        return true;
      }
      pending=()=>{
        pending=null;Object.assign(material,saved);
        let failed=false;
        for(const entry of attempted)try{if(!submit(entry,true))failed=true;else stats.releases++;}catch(_){failed=true;}
        if(failed){
          stats.failures++;
          let cleared=false;
          if(!gpu)try{const buffer=renderer.state.buffers.stencil;buffer.setMask(BIT);buffer.setClear(0);renderer.clear(false,false,true);cleared=true;}catch(_){}finally{renderer.state?.buffers?.stencil?.setMask?.(0xff);renderer.state?.buffers?.stencil?.setTest?.(false);}
          if(!cleared)unsafe.add(renderer); // Never allow pants or another owner to reuse an uncleared bit.
        }
      };
      try{
        for(const entry of draws){
          attempted.push(entry);
          if(!submit(entry,false)){attempted.pop();finish();stats.fallbacks++;return;}
          stats.stamps++;
        }
        Object.assign(material,{stencilWrite:true,stencilWriteMask:saved.stencilWrite?(saved.stencilWriteMask&~BIT):0,
          stencilFunc:THREE.NotEqualStencilFunc,stencilRef:(saved.stencilWrite?saved.stencilRef&~BIT:0)|BIT,
          stencilFuncMask:BIT,stencilFail:THREE.KeepStencilOp,
          stencilZFail:saved.stencilWrite?saved.stencilZFail:THREE.KeepStencilOp,
          stencilZPass:saved.stencilWrite?saved.stencilZPass:THREE.KeepStencilOp});
        stats.maskedDraws++;
      }catch(_){stats.failures++;finish();}
    }
    const installed=new WeakSet(); // Each replacement visual receives exactly one hook.
    function attach(mesh){
      if(installed.has(mesh))return;installed.add(mesh);
      const before=mesh.onBeforeRender,after=mesh.onAfterRender;
      mesh.onBeforeRender=function(renderer,scene,camera,geometry,material,group){
        before?.call(this,renderer,scene,camera,geometry,material,group);
        begin(renderer,scene,camera,material,this);
      };
      mesh.onAfterRender=function(...args){try{finish();}finally{after?.apply(this,args);}};
    }
    refresh(profile);
    const api={attach,refresh,dispose(){disposed=true;generation++;releaseFaces();if(previewOwners.get(root)===api)previewOwners.delete(root);},
      debug:()=>({...stats}),previewFaces:scene=>faces&&!disposed?faceDraws(scene):[]};
    previewOwners.set(root,api);
    return api;
  }
  global.HobunjiOverwearHandOcclusion=Object.freeze({create,finish,hasOverwear,
    previewFaces:(root,scene)=>previewOwners.get(root)?.previewFaces(scene)||[]});
})(window);
