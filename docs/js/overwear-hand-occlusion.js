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
  function finish(){ pending?.(); }
  function inScene(mesh,scene){
    for(let node=mesh;node;node=node.parent){ if(node.visible===false)return false; if(node===scene)return true; }
    return false;
  }
  function hasOverwear(profile){
    const worn = group => !!group && group.id !== 'none' && (group.layers?.length || group.id);
    return !!(worn(profile?.armCosmetic) || (profile?.torsoCosmetic?.slot !== 'torso' && worn(profile?.torsoCosmetic)));
  }
  const SIDES=['left','right']; // Anatomical hand names, not screen-relative directions.
  const libraries=new Map(); // One repository config request, shared by all avatar instances.
  const scriptSrc=global.document?.currentScript?.src;
  function docsBase(){
    if(global.__HobunjiRuntimeDocsBase)return global.__HobunjiRuntimeDocsBase;
    return scriptSrc?new URL('../',scriptSrc).href:null;
  }
  function loadLibrary(base=docsBase()){
    if(!base||typeof global.fetch!=='function')return Promise.resolve({version:1,characters:{}});
    const url=new URL('config/hand-shoulder-occlusion-masks.json',base).href;
    if(!libraries.has(url))libraries.set(url,global.fetch(url).then(r=>{if(!r.ok)throw Error('HTTP '+r.status);return r.json();}).then(validateLibrary).catch(error=>{
      // Unavailable configs do not accidentally hide new areas; keep legacy coats.
      return {version:1,characters:{},error:String(error?.message||error)};
    }));
    return libraries.get(url);
  }
  function validateLibrary(data){
    if(data?.version!==1||!data.characters||typeof data.characters!=='object'||Array.isArray(data.characters))throw Error('Invalid shoulder mask library');
    const characters=Object.create(null);
    for(const [key,record] of Object.entries(data.characters)){
      if(!/^[a-z0-9-]+::(?:male|female)$/.test(key))throw Error('Invalid species/gender: '+key);
      const {width,height}=record||{};
      if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>1024||height>1024)throw Error('Invalid mask dimensions: '+key);
      const entry={width,height};
      for(const side of SIDES){
        if(!Array.isArray(record[side])||record[side].some(n=>!Number.isInteger(n)||n<0||n>=width*height))throw Error('Invalid '+side+' mask pixels: '+key);
        entry[side]=[...new Set(record[side])].sort((a,b)=>a-b);
      }
      characters[key]=entry;
    }
    return {version:1,characters};
  }
  function intersectAlpha(pixels,width,height,record,side){
    const keep=new Uint8Array(record.width*record.height); // Canonical front-space pixel membership, baked once per outfit.
    for(const n of record[side])keep[n]=1;
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const mx=Math.min(record.width-1,Math.floor((x+.5)*record.width/width));
      const my=Math.min(record.height-1,Math.floor((y+.5)*record.height/height));
      if(!keep[my*record.width+mx])pixels[(y*width+x)*4+3]=0;
    }
    return pixels;
  }
  function clippedCanvas(source,record,side){
    if(!record)return source;
    if(!record[side].length)return null;
    const canvas=global.document.createElement('canvas');canvas.width=source.width;canvas.height=source.height;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(source,0,0);
    const image=ctx.getImageData(0,0,canvas.width,canvas.height);
    intersectAlpha(image.data,canvas.width,canvas.height,record,side);
    ctx.putImageData(image,0,0);
    return canvas;
  }
  function hasPauldron(profile){const p=profile?.pauldron;return !!(p&&p.id!=='none'&&(p.id||p.layers?.length));}
  function create(THREE, root, profile, identity){
    if(!root)return null;
    let generation=0, disposed=false, faces=null; // Only completed wardrobe generations own GPU resources.
    const stats={status:'none',stamps:0,releases:0,maskedDraws:0,fallbacks:0,failures:0};
    function releaseFaces(){
      finish();
      if(faces)for(const face of new Set(Object.values(faces).flatMap(pair=>Object.values(pair)))){if(!face)continue;face.texture.dispose();face.stamp.dispose();face.release.dispose();}
      faces=null;
    }
    function makeFace(canvas,face){
      if(!canvas)return null;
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
      if(disposed||(!hasOverwear(nextProfile)&&!hasPauldron(nextProfile))){stats.status='none';return false;}
      const avatar=global.PNGPlaneAvatar, preview=global.NpcAvatarPreview, data=root.userData;
      const source=data?.sourceCanvas;
      if(!avatar?.makePortraitTexture||!avatar?.portraitFaceMeshes||!preview?.renderProfileToCanvas||!source?.width||!source?.height){
        stats.status='unavailable';return false;
      }
      stats.status='baking';
      let record=null; // Selected species/gender record; explicit empty means no occlusion.
      async function bake(view){
        const canvas=global.document.createElement('canvas');canvas.width=source.width;canvas.height=source.height;
        await preview.renderProfileToCanvas(canvas,nextProfile,{...data?.shoulderMaskPreviewRenderOptions,forceEyesOpen:true,onlyOverwear:true,includeShoulderPauldrons:!!record,portraitView:view});
        if(canvas.hobunjiOverwearOnly!==true)throw Error('overwear-only compositor unavailable'); // Never accidentally mask the entire body.
        return canvas;
      }
      try{
        const draft=data?.shoulderMaskPreviewRecord;
        if(draft)record=draft;
        else if(identity){
          const library=await loadLibrary();
          if(disposed||token!==generation)return false;
          const key=String(identity.speciesId||'').toLowerCase()+'::'+identity.gender;
          const alias=key.replace(/^rakakoan::/,'kenkari::');
          record=library.characters[key]||library.characters[alias]||null;
        }
        if(record&&!record.left.length&&!record.right.length){stats.status='empty';return false;}
        if(!record&&!hasOverwear(nextProfile)){stats.status='unconfigured';return false;}
        const explicitRear=!!data.backCanvas; // A silhouette rear uses the same source orientation as the front.
        const [front,rear]=await Promise.all([bake('front'),explicitRear?bake('behind'):null]);
        if(disposed||token!==generation)return false;
        const back=rear?avatar.makeVariantCanvas(rear,{flipX:true}):front; // Normalize explicit rear to the same anatomical/front UV coordinates.
        faces={};
        if(record){
          for(const side of SIDES){
            const pair=faces[side]={};
            pair.front=makeFace(clippedCanvas(front,record,side),'front');
            pair.back=makeFace(clippedCanvas(back,record,side),'back');
          }
        }else{
          // Existing unpainted characters retain the legacy whole-overwear mask.
          const pair=faces.left={front:makeFace(front,'front'),back:makeFace(back,'back')};
          faces.right=pair;
        }
        if(!Object.values(faces).some(pair=>pair.front||pair.back)){faces=null;stats.status='empty';return false;}
        stats.status='ready';return true;
      }catch(error){
        if(!disposed&&token===generation){releaseFaces();stats.status='failed: '+String(error?.message||error).slice(0,100);}
        return false;
      }
    }
    function faceDraws(scene,handSide){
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
          const face=faces[handSide]?.[side];
          if(!face)continue;
          const groups=materials.length>1?mesh.geometry.groups.filter(group=>group.materialIndex===index):[null];
          for(const group of groups)draws.push({mesh,group,face,source});
        }
      }
      return draws;
    }
    function begin(renderer,scene,camera,material,handSide){
      if(!faces?.[handSide]||(!faces[handSide].front&&!faces[handSide].back)||disposed||!material||material.depthTest===false||unsafe.has(renderer))return;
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
      const draws=faceDraws(scene,handSide);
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
    function attach(mesh,handSide='left'){
      if(installed.has(mesh))return;installed.add(mesh);
      const before=mesh.onBeforeRender,after=mesh.onAfterRender;
      mesh.onBeforeRender=function(renderer,scene,camera,geometry,material,group){
        before?.call(this,renderer,scene,camera,geometry,material,group);
        begin(renderer,scene,camera,material,handSide);
      };
      mesh.onAfterRender=function(...args){try{finish();}finally{after?.apply(this,args);}};
    }
    refresh(profile);
    return {attach,refresh,dispose(){disposed=true;generation++;releaseFaces();},debug:()=>({...stats})};
  }
  global.HobunjiOverwearHandOcclusion=Object.freeze({create,finish,hasOverwear,loadLibrary,validateLibrary,intersectAlpha});
})(window);
