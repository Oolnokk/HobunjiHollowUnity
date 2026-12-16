// Cached, owner-local overwear alpha for the connected parrot hand/wing primitive.
// Reuse the live portrait mesh (including current skin, crop, and view), not a
// second rig. Only a clothed wing draw borrows stencil bit 1, then releases it.
//
// Depth-aware: the mask only cuts wing fragments that lie behind the owner's
// portrait plane or inside a thin "clothing thickness" in front of it (a resting
// arm straddles the card by a few cm and belongs under a draped poncho). After the
// overwear stamp, one colourless pass of the same wing draw, discarding fragments
// not clearly in front, zeroes the bit wherever the wing is clearly in front, so a
// hand swung in front of the chest stays whole instead of leaving floating talons. WebGL only (the clip is injected with onBeforeCompile);
// WebGPU keeps the screen-space mask.
(function(global){
  'use strict';
  if (global.HobunjiOverwearHandOcclusion) return;
  const BIT = 0x02; // Same sequential scratch bit as pants/foot occlusion.
  const unsafe = global.HobunjiOwnerStencilUnsafeRenderers ||= new WeakSet();
  const keys = ['stencilWrite','stencilWriteMask','stencilFunc','stencilRef','stencilFuncMask','stencilFail','stencilZFail','stencilZPass'];
  let pending = null; // Cleanup for the single synchronous native draw.
  let depthAware = false; // Screen-space cut in the game; the camera geometry lab can switch the depth-aware clear on.
  let clothingThickness = 0.04; // Fraction of the owner's portrait height a wing fragment must sit in front of the plane to escape the mask.
  // Which worn art the mask is cut from. The game uses overwear only; the camera geometry lab can
  // switch to pauldrons only, or both, for comparison. A change re-bakes each owner's mask lazily.
  // The game cuts it from pauldrons only, screen-space (no depth test, no gate); the lab compares the others.
  const maskLayers = { overwear: false, pauldron: true };
  // Pauldron mask source: 'worn' (only a worn pauldron), 'persist' (a stand-in pauldron's shape when none is
  // worn: the wing still tucks under an invisible shoulder cap), 'mirror' (as persist, plus the same mask
  // flipped over the other shoulder target, so both shoulders get one). `fallback` is the stand-in's cosmetic id.
  const pauldronMask = { mode: 'worn', fallback: 'rounded_pauldron' };
  let maskLayersVersion = 0;
  // Grip-depth gate (lab option; off in the game): each mask layer only stamps while the hand's grip
  // lies at least `onAt` behind its solved shoulder target along the camera's depth axis (fractions of
  // portrait height; negative = the grip may already be that far in front). A poncho hides an arm reaching
  // back; a pauldron only covers the shoulder, so it can switch on with the grip further forward.
  const gate = { enabled: false, overwear: 0, pauldron: -0.06 };
  function finish(){ pending?.(); }
  function inScene(mesh,scene){
    for(let node=mesh;node;node=node.parent){ if(node.visible===false)return false; if(node===scene)return true; }
    return false;
  }
  const worn = group => !!group && group.id !== 'none' && (group.layers?.length || group.id);
  function hasOverwear(profile){
    return !!(worn(profile?.armCosmetic) || (profile?.torsoCosmetic?.slot !== 'torso' && worn(profile?.torsoCosmetic)));
  }
  // True when the selected mask layers have anything worn to cut with.
  // The pauldron the mask is cut from: the worn one, else (persist/mirror) the stand-in from the cosmetics catalog.
  function maskPauldron(profile){
    if(worn(profile?.pauldron))return profile.pauldron;
    if(pauldronMask.mode==='worn')return null;
    const catalog=global.NpcAvatarPreview?.getCachedPortraitCosmetics?.()?.optionCache;
    const standIn=catalog?.get?.(pauldronMask.fallback);
    return standIn?.slot==='pauldron'&&worn(standIn)?standIn:null;
  }
  function hasMaskArt(profile){
    return !!((maskLayers.overwear && hasOverwear(profile)) || (maskLayers.pauldron && maskPauldron(profile)));
  }
  function create(THREE, root, profile){
    if(!root)return null;
    let generation=0, disposed=false, faces=null; // Only completed wardrobe generations own GPU resources.
    const stats={status:'none',stamps:0,releases:0,maskedDraws:0,fallbacks:0,failures:0,geometricSkips:0,frontClears:0,depthAwareFallbacks:0,gated:0,gripDepth:{left:null,right:null}};
    let lastProfile,bakedLayers=-1; // Profile and mask-layer setting of the current bake.
    let frontClear=null; // Colourless wing pass that zeroes the bit on the camera side of the portrait plane.
    const frontPlane={value:null}; // vec4 (world normal toward the camera, offset); shared uniform object, updated per draw.
    // Curved test (js/portrait-torso-wrap.js): the fragment in portrait-local space against the wrapped surface.
    const curve={inverse:{value:null},side:{value:null},on:{value:0},A:{value:null},B:{value:null},S0:{value:null},S1:{value:null},SW:{value:null}};
    let planeNormal=null,planeOrigin=null,cameraPoint=null; // Scratch, created with the first clear material.
    function frontClearMaterial(){
      if(frontClear)return frontClear;
      frontPlane.value=new THREE.Vector4();
      curve.inverse.value=new THREE.Matrix4();curve.side.value=new THREE.Vector2();curve.A.value=new THREE.Vector4();curve.B.value=new THREE.Vector4();curve.S0.value=new THREE.Vector4();curve.S1.value=new THREE.Vector4();curve.SW.value=new THREE.Vector4();
      planeNormal=new THREE.Vector3();planeOrigin=new THREE.Vector3();cameraPoint=new THREE.Vector3();
      frontClear=new THREE.MeshBasicMaterial({colorWrite:false,depthWrite:false,depthTest:false,side:THREE.DoubleSide,
        stencilWrite:true,stencilWriteMask:BIT,stencilFunc:THREE.AlwaysStencilFunc,stencilRef:0,stencilFuncMask:BIT,
        stencilFail:THREE.KeepStencilOp,stencilZFail:THREE.KeepStencilOp,stencilZPass:THREE.ZeroStencilOp});
      frontClear.name='overwear_wing_front_clear';
      frontClear.onBeforeCompile=shader=>{
        shader.uniforms.hobunjiFrontPlane=frontPlane;
        Object.assign(shader.uniforms,{hobunjiPortraitInverse:curve.inverse,hobunjiCurveSide:curve.side,hobunjiCurved:curve.on,hobunjiTorsoWrapA:curve.A,hobunjiTorsoWrapB:curve.B,hobunjiTorsoWrapS0:curve.S0,hobunjiTorsoWrapS1:curve.S1,hobunjiTorsoWrapSW:curve.SW});
        const wrapGlsl=global.HobunjiPortraitTorsoWrap?.GLSL||'uniform vec4 hobunjiTorsoWrapA;\nuniform vec4 hobunjiTorsoWrapB;\nfloat hobunjiTorsoWrapZ(vec2 p){return 0.0;}';
        shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 vHobunjiWorld;')
          .replace('#include <project_vertex>','#include <project_vertex>\nvHobunjiWorld=(modelMatrix*vec4(transformed,1.0)).xyz;');
        shader.fragmentShader=shader.fragmentShader.replace('#include <common>','#include <common>\nvarying vec3 vHobunjiWorld;\nuniform vec4 hobunjiFrontPlane;\nuniform mat4 hobunjiPortraitInverse;\nuniform vec2 hobunjiCurveSide;\nuniform float hobunjiCurved;\n'+wrapGlsl)
          .replace('void main() {','void main() {\n\tif(hobunjiCurved>0.5){vec3 hobunjiLocal=(hobunjiPortraitInverse*vec4(vHobunjiWorld,1.0)).xyz;'+
            'if(hobunjiCurveSide.x*(hobunjiLocal.z-hobunjiTorsoWrapZ(hobunjiLocal.xy))<hobunjiCurveSide.y)discard;}'+
            '\n\telse if(dot(hobunjiFrontPlane.xyz,vHobunjiWorld)+hobunjiFrontPlane.w<0.0)discard;');
      };
      frontClear.customProgramCacheKey=()=>'hobunjiOverwearWingFrontClear';
      return frontClear;
    }
    // The owner's portrait plane (the neck rig's skinned body plane, else its face mesh), oriented toward the camera.
    // False when the camera is edge-on, where in front/behind is undefined: the whole mask then applies.
    function updateFrontPlane(camera){
      const plane=root.userData?.neckRig?.skinnedPlane||global.PNGPlaneAvatar?.portraitFaceMeshes?.(root)?.[0];
      if(!plane?.matrixWorld||!camera?.matrixWorld)return false;
      planeNormal.set(0,0,1).transformDirection(plane.matrixWorld);
      planeOrigin.setFromMatrixPosition(plane.matrixWorld);
      if(camera.isOrthographicCamera)cameraPoint.set(0,0,1).transformDirection(camera.matrixWorld).multiplyScalar(1e3).add(planeOrigin);
      else cameraPoint.setFromMatrixPosition(camera.matrixWorld);
      const side=cameraPoint.sub(planeOrigin).dot(planeNormal);
      if(Math.abs(side)<1e-4)return false;
      if(side<0)planeNormal.negate();
      const height=(Number(root.userData?.portraitModelHeight)||.9)*(root.matrixWorld?.getMaxScaleOnAxis?.()||1); // World portrait height.
      const thickness=Math.max(.004,clothingThickness*height);
      frontPlane.value.set(planeNormal.x,planeNormal.y,planeNormal.z,-planeNormal.dot(planeOrigin)-thickness);
      // With the torso wrap, test against the curved surface instead (same shape as the portrait shader).
      const wrap=global.HobunjiPortraitTorsoWrap;
      curve.on.value=wrap?.shaderValues?.(plane,curve.A.value,curve.B.value,curve.S0.value,curve.S1.value,curve.SW.value)?1:0; // Curve + shrinkwrap spheres.
      if(curve.on.value){
        curve.inverse.value.copy(plane.matrixWorld).invert();
        const e=plane.matrixWorld.elements,zScale=Math.hypot(e[8],e[9],e[10])||1; // World length of one local z unit.
        curve.side.value.set(side>0?1:-1,thickness/zScale);
      }
      return true;
    }
    function releaseFaces(){
      finish();
      if(faces)for(const set of Object.values(faces))disposeLayer(set);
      faces=null;
      frontClear?.dispose();frontClear=null;
    }
    function disposeLayer(set){
      for(const face of Object.values(set||{})){if(!face)continue;face.texture.dispose();face.stamp.dispose();face.release.dispose();}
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
    // The same mask flipped about a vertical axis (set per draw: mid-way between the two solved shoulder targets),
    // so a one-shoulder pauldron's shape also covers the other shoulder.
    function mirrorFace(base){
      const texture=base.texture.clone();texture.wrapS=THREE.ClampToEdgeWrapping;texture.needsUpdate=true;
      const stamp=base.stamp.clone(),release=base.release.clone();stamp.map=texture;release.map=texture;
      return {texture,stamp,release,mirrorOf:base};
    }
    const mirrorShoulder={a:null,b:null,inv:null};
    // Mesh-UV x of the axis between the two shoulder targets (0.5 = the portrait centre line when unknown).
    function mirrorAxis(mesh){
      const left=handBySide.left,right=handBySide.right;
      const a=mirrorShoulder.a||(mirrorShoulder.a=new THREE.Vector3()),b=mirrorShoulder.b||(mirrorShoulder.b=new THREE.Vector3()),inv=mirrorShoulder.inv||(mirrorShoulder.inv=new THREE.Matrix4());
      if(!left||!right||!left.shoulderWorld(a)||!right.shoulderWorld(b))return .5;
      inv.copy(mesh.matrixWorld).invert();a.applyMatrix4(inv);b.applyMatrix4(inv);
      const box=mesh.geometry.boundingBox||(mesh.geometry.computeBoundingBox(),mesh.geometry.boundingBox);
      const width=box.max.x-box.min.x;
      return width>1e-9?((a.x+b.x)/2-box.min.x)/width:.5;
    }
    function aimMirror(face,mesh){
      const source=face.mirrorOf.texture,t=face.texture,axis=mirrorAxis(mesh);
      // Source maps mesh u to texture u' = r·u + o; sampling the mirrored point 2·axis − u gives repeat −r, offset 2·axis·r + o.
      t.repeat.set(-source.repeat.x,source.repeat.y);t.offset.set(2*axis*source.repeat.x+source.offset.x,source.offset.y);
      t.updateMatrix?.();
    }
    async function refresh(nextProfile){
      const token=++generation; // Unequip and disposal immediately invalidate a pending bake.
      releaseFaces();
      lastProfile=nextProfile;bakedLayers=maskLayersVersion;
      if(disposed||!hasMaskArt(nextProfile)){stats.status='none';return false;}
      const avatar=global.PNGPlaneAvatar, preview=global.NpcAvatarPreview, data=root.userData;
      const source=data?.sourceCanvas;
      if(!avatar?.makePortraitTexture||!avatar?.portraitFaceMeshes||!preview?.renderProfileToCanvas||!source?.width||!source?.height){
        stats.status='unavailable';return false;
      }
      stats.status='baking';
      const pauldronProfile=maskLayers.pauldron&&maskPauldron(nextProfile)?{...nextProfile,pauldron:maskPauldron(nextProfile)}:nextProfile;
      async function bake(view,layer){
        const canvas=global.document.createElement('canvas');canvas.width=source.width;canvas.height=source.height;
        await preview.renderProfileToCanvas(canvas,layer==='pauldron'?pauldronProfile:nextProfile,{forceEyesOpen:true,onlyOverwear:true,portraitView:view,
          overwearSkipBase:layer!=='overwear',overwearExtras:layer==='pauldron'?['pauldron']:[]});
        if(canvas.hobunjiOverwearOnly!==true)throw Error('overwear-only compositor unavailable'); // Never accidentally mask the entire body.
        return canvas;
      }
      // One mask per layer (overwear, pauldron), so the grip-depth gate can switch each on and off on its own.
      async function bakeLayer(layer){
        const explicitRear=!!data.backCanvas; // A silhouette rear uses the same source orientation as the front.
        const [front,rear]=await Promise.all([bake('front',layer),explicitRear?bake('behind',layer):null]);
        if(disposed||token!==generation)return null;
        const out={front:makeFace(front,'front'),back:makeFace(rear?avatar.makeVariantCanvas(rear,{flipX:true}):front,'back')};
        if(layer==='pauldron'&&pauldronMask.mode==='mirror')for(const side of ['front','back'])if(out[side])out[side+'Mirror']=mirrorFace(out[side]);
        return out.front||out.back?out:null;
      }
      try{
        const layers=[maskLayers.overwear&&hasOverwear(nextProfile)?'overwear':null,maskLayers.pauldron&&maskPauldron(nextProfile)?'pauldron':null].filter(Boolean);
        const baked=await Promise.all(layers.map(bakeLayer));
        if(disposed||token!==generation){for(const set of baked)disposeLayer(set);return false;}
        faces={};layers.forEach((layer,i)=>{if(baked[i])faces[layer]=baked[i];});
        if(!Object.keys(faces).length){faces=null;stats.status='empty';return false;}
        stats.status='ready';return true;
      }catch(error){
        if(!disposed&&token===generation){releaseFaces();stats.status='failed: '+String(error?.message||error).slice(0,100);}
        return false;
      }
    }
    function faceDraws(scene,layers){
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
          const groups=materials.length>1?mesh.geometry.groups.filter(group=>group.materialIndex===index):[null];
          for(const layer of layers){
            for(const face of [faces[layer]?.[side],faces[layer]?.[side+'Mirror']])
              if(face)for(const group of groups)draws.push({mesh,group,face,source});
          }
        }
      }
      return draws;
    }
    function begin(renderer,scene,camera,material,mesh,wingGroup){
      if(root.userData?.hobunjiPreviewDisableOverwearStencil===true)return; // Lab-only draw isolation; ordinary gameplay never sets this flag.
      if(bakedLayers!==maskLayersVersion&&lastProfile!==undefined){refresh(lastProfile);return;} // Mask layers changed (lab): re-bake, draw unmasked meanwhile.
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
      const layers=Object.keys(faces).filter(layer=>gateOpen(layer,mesh,camera));
      if(!layers.length){stats.gated++;return;} // The grip is in front of the shoulder: this wing draws unmasked.
      const draws=faceDraws(scene,layers);
      if(!draws.length){stats.fallbacks++;return;}
      const saved=Object.fromEntries(keys.map(key=>[key,material[key]]));
      const attempted=[]; // Release every possibly submitted mask, including one whose driver threw.
      function submit(entry,release){
        const {mesh,group,face,source}=entry,mask=release?face.release:face.stamp;
        if(face.mirrorOf&&!release)aimMirror(face,mesh); // Release reuses the stamp's transform.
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
        // Unmask the wing where it is in front of the portrait plane (same mesh, group and pose as the draw that follows).
        if(depthAware){
          if(gpu)stats.depthAwareFallbacks++;
          else if(frontClearMaterial()&&updateFrontPlane(camera)){
            const clear=frontClear,skinning=!!(mesh.isSkinnedMesh&&mesh.geometry?.attributes?.skinIndex&&material.skinning!==false);
            if(clear.skinning!==skinning){clear.skinning=skinning;clear.needsUpdate=true;}
            mesh.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse,mesh.matrixWorld);
            mesh.normalMatrix.getNormalMatrix(mesh.modelViewMatrix);
            renderer.renderBufferDirect(camera,scene,mesh.geometry,clear,mesh,wingGroup||null);
            stats.frontClears++;
          }
        }
        Object.assign(material,{stencilWrite:true,stencilWriteMask:saved.stencilWrite?(saved.stencilWriteMask&~BIT):0,
          stencilFunc:THREE.NotEqualStencilFunc,stencilRef:(saved.stencilWrite?saved.stencilRef&~BIT:0)|BIT,
          stencilFuncMask:BIT,stencilFail:THREE.KeepStencilOp,
          stencilZFail:saved.stencilWrite?saved.stencilZFail:THREE.KeepStencilOp,
          stencilZPass:saved.stencilWrite?saved.stencilZPass:THREE.KeepStencilOp});
        stats.maskedDraws++;
      }catch(_){stats.failures++;finish();}
    }
    // Grip-depth gate. `hand` (from attach): {side, shoulderWorld(out), gripWorld(out)}, each filling a world Vector3.
    const handBySide={left:null,right:null};
    const hands=new WeakMap(),gateShoulder={v:null},gateGrip={v:null},gateCamera={v:null};
    function gripDepth(mesh,camera){
      const hand=hands.get(mesh);
      if(!hand||!camera?.matrixWorld)return null;
      const shoulder=gateShoulder.v||(gateShoulder.v=new THREE.Vector3()),grip=gateGrip.v||(gateGrip.v=new THREE.Vector3()),cam=gateCamera.v||(gateCamera.v=new THREE.Vector3());
      if(!hand.shoulderWorld(shoulder)||!hand.gripWorld(grip))return null;
      if(camera.isOrthographicCamera)cam.set(0,0,-1).transformDirection(camera.matrixWorld);
      else cam.setFromMatrixPosition(camera.matrixWorld).subVectors(shoulder,cam);
      const length=cam.length();if(!(length>1e-9))return null;
      const height=(Number(root.userData?.portraitModelHeight)||.9)*(root.matrixWorld?.getMaxScaleOnAxis?.()||1);
      const depth=grip.sub(shoulder).dot(cam)/length/height; // + = the grip is farther from the camera than the shoulder.
      stats.gripDepth[hand.side]=Math.round(depth*1000)/1000;
      return depth;
    }
    function gateOpen(layer,mesh,camera){
      if(!gate.enabled)return true;
      const depth=gripDepth(mesh,camera);
      return depth==null||depth>=gate[layer]; // Unknown grip: keep the mask (the ungated behaviour).
    }
    const installed=new WeakSet(); // Each replacement visual receives exactly one hook.
    function attach(mesh,hand){
      if(hand?.side&&typeof hand.shoulderWorld==='function'&&typeof hand.gripWorld==='function'){hands.set(mesh,hand);handBySide[hand.side]=hand;}
      if(installed.has(mesh))return;installed.add(mesh);
      const before=mesh.onBeforeRender,after=mesh.onAfterRender;
      mesh.onBeforeRender=function(renderer,scene,camera,geometry,material,group){
        before?.call(this,renderer,scene,camera,geometry,material,group);
        begin(renderer,scene,camera,material,this,group);
      };
      mesh.onAfterRender=function(...args){try{finish();}finally{after?.apply(this,args);}};
    }
    refresh(profile);
    return {attach,refresh,dispose(){disposed=true;generation++;releaseFaces();},debug:()=>({...stats})};
  }
  global.HobunjiOverwearHandOcclusion=Object.freeze({create,finish,hasOverwear,
    setDepthAware(value){depthAware=value!==false;},isDepthAware:()=>depthAware,hasMaskArt,
    // Lab comparison: {overwear, pauldron}. Each owner re-bakes on its next wing draw.
    setMaskLayers(next={}){
      const o='overwear' in next?next.overwear!==false:maskLayers.overwear,p='pauldron' in next?next.pauldron===true:maskLayers.pauldron;
      if(o!==maskLayers.overwear||p!==maskLayers.pauldron){maskLayers.overwear=o;maskLayers.pauldron=p;maskLayersVersion++;}
      return {...maskLayers};
    },
    getMaskLayers:()=>({...maskLayers}),
    // Lab comparison: {enabled, overwear, pauldron} (thresholds in fractions of portrait height).
    setGripGate(next={}){
      if('enabled' in next)gate.enabled=next.enabled===true;
      for(const layer of ['overwear','pauldron'])if(Number.isFinite(Number(next[layer])))gate[layer]=Math.max(-.5,Math.min(.5,Number(next[layer])));
      return {...gate};
    },
    getGripGate:()=>({...gate}),
    // Lab comparison: {mode: 'worn'|'persist'|'mirror', fallback: cosmetic id}. Owners re-bake lazily.
    setPauldronMask(next={}){
      const mode=['worn','persist','mirror'].includes(next.mode)?next.mode:pauldronMask.mode,fallback=next.fallback?String(next.fallback):pauldronMask.fallback;
      if(mode!==pauldronMask.mode||fallback!==pauldronMask.fallback){pauldronMask.mode=mode;pauldronMask.fallback=fallback;maskLayersVersion++;}
      return {...pauldronMask};
    },
    getPauldronMask:()=>({...pauldronMask}),
    setClothingThickness(value){const n=Number(value);if(Number.isFinite(n))clothingThickness=Math.max(0,Math.min(.3,n));},getClothingThickness:()=>clothingThickness});
})(window);
