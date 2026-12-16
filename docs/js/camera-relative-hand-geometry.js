// Camera-relative hand geometry (window.HobunjiCameraRelativeHandGeometry).
//
// Two presentation-only corrections for procedural GLB hands, applied on top of
// whatever pose the hand solver/animation produced this frame (never replacing it):
//
//  1. Shoulder tilt: a FREE hand (not gripping a tool or held item) is rotated
//     about its wrist toward its shoulder pushed just behind the portrait plane,
//     so the arm reads as coming from behind the portrait. The tilt is applied to
//     each hand draw's matrixWorld inside procedural-hand-outline-parity.js and
//     restored straight after, so colour, shell, material-ID and depth passes all
//     use the same tilted pose and gameplay never sees it. Gripping hands are
//     untouched (they must stay on the weapon).
//  2. Far wing (OFF by default, wing.enabled; the camera geometry lab can turn it
//     on for comparison). It tore, notched and hard-cut the wing at some angles and
//     poses; the depth-aware overwear stencil in js/overwear-hand-occlusion.js now
//     owns wing/clothing occlusion. When enabled: the body-coloured wing continuation of the parrot hand
//     (userData.hobunjiPortraitOccludedWingLayer) is moved to the portrait
//     plane's side away from the camera wherever it sits over the worn
//     overwear (and pauldrons) as seen from the camera, so it is never drawn over
//     the portrait. Each vertex slides along its own camera ray, so the wing keeps
//     its exact on-screen shape: only its depth changes. Vertex positions are
//     rewritten in scene.onBeforeRender, the last point before three.js uploads
//     geometry, from the untouched source each time (nothing accumulates), after
//     the hand rig's final render-time solve.
//
// Tuned in docs/tools/camera-geometry-lab (which configure()s this module live).
// Loaded by the shared hand script list in js/held-action-animations.js, so the
// game and every preview tool that uses that list get the same result.
(function(global){
  'use strict';
  if(global.HobunjiCameraRelativeHandGeometry)return;
  const DEFAULTS={
    enabled:true,
    bicepThresholdRatio:.15, // Suppress parrot geometry above 15% of its solved palm-to-cap bone length.
    shoulder:{enabled:true,side:'both',clearance:.012,grazing:15,maxShift:.035,maxTilt:10},
    wing:{enabled:false,mode:'overwear',pauldron:true,clearance:.006,band:.2,start:0,grazing:12,margin:2,feather:4},
  };
  const settings=JSON.parse(JSON.stringify(DEFAULTS));
  let revision=1; // Bumped by configure(); cached wing weights/masks/keys compare against it.
  const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
  const smooth=t=>t*t*(3-2*t);
  function shoulderDepth(z,planeZ,facing,clearance,grazing){
    // Normal depth is continuous at edge-on, with an explicit transition band.
    const amount=smooth(clamp(Math.abs(facing)/Math.max(.0001,Math.sin(grazing*Math.PI/180)),0,1));
    const destination=planeZ-Math.sign(facing)*clearance;
    return z+(destination-z)*amount;
  }
  function boundedShoulderDepth(z,planeZ,facing,clearance,grazing,maxShift){
    // Limit total travel, not just clearance, to prevent a large lever arm.
    return z+clamp(shoulderDepth(z,planeZ,facing,clearance,grazing)-z,-maxShift,maxShift);
  }
  function farWingDistance(d,facing,clearance,grazing,weight){
    // Signed portrait-plane distance for one wing vertex. facing>0 means the
    // camera is on the plane's +normal side. Fully weighted vertices always end
    // on the far side (never drawn over the portrait). Near edge-on they flatten
    // into the plane instead of flipping sides, so the transition is continuous.
    const side=facing>0?Math.min(d,-clearance):Math.max(d,clearance);
    const amount=smooth(clamp(Math.abs(facing)/Math.max(.0001,Math.sin(grazing*Math.PI/180)),0,1));
    return d+(side*amount-d)*clamp(weight,0,1);
  }
  function farWingWeight(y,start,end){ // 0 at the exposed hand end, 1 across the far (portrait-covered) wing.
    return end>start?smooth(clamp((y-start)/(end-start),0,1)):(y>=start?1:0);
  }
  function merge(target,patch,template){
    for(const key of Object.keys(template)){
      if(!(key in patch))continue;
      const value=patch[key],base=template[key];
      if(base&&typeof base==='object')merge(target[key],value||{},base);
      else if(typeof base==='number'&&Number.isFinite(Number(value)))target[key]=Number(value);
      else if(typeof base==='boolean'&&typeof value==='boolean')target[key]=value;
      else if(typeof base==='string'&&typeof value==='string')target[key]=value;
    }
  }
  function configure(patch){
    if(patch&&typeof patch==='object'){merge(settings,patch,DEFAULTS);revision++;}
    return getSettings();
  }
  function getSettings(){return JSON.parse(JSON.stringify(settings));}
  function resetSettings(){merge(settings,DEFAULTS,DEFAULTS);revision++;return getSettings();}

  // ---- shared scratch (created with the first owner; no per-frame allocation) ----
  let T=null,S=null;
  function scratch(THREE){
    if(S)return S;
    T=THREE;
    S={
      v0:new THREE.Vector3(),v1:new THREE.Vector3(),v2:new THREE.Vector3(),pivot:new THREE.Vector3(),
      oldDir:new THREE.Vector3(),newDir:new THREE.Vector3(),camLocal:new THREE.Vector3(),
      q:new THREE.Quaternion(),identity:new THREE.Quaternion(),
      planeInverse:new THREE.Matrix4(),tiltPlaneInverse:new THREE.Matrix4(),tiltCam:new THREE.Vector3(),tiltR:new THREE.Vector3(),effective:new THREE.Matrix4(),inverse:new THREE.Matrix4(),local:new THREE.Matrix4(),
      n3:new THREE.Matrix3(),t3:new THREE.Matrix3(),normal:new THREE.Vector3(),origin:new THREE.Vector3(),
      localD:new THREE.Vector3(),localMove:new THREE.Vector3(),camWorld:new THREE.Vector3(),camMesh:new THREE.Vector3(),
    };
    return S;
  }

  const owners=new Set();
  const ownerByRig=new WeakMap();
  const ownerByRoot=new WeakMap(); // Avatar root -> owner, for js/overwear-hand-occlusion.js's hand-off check.
  const installedScenes=new WeakSet();
  const stats={owners:0,tiltDraws:0,wingPasses:0,wingRewrites:0,wingSkipped:0,lastMoved:0,lastCovered:0,lastFacing:0,lastNearest:null,lastMode:'',overwearStatus:''};

  function ownerFor(rig){return rig?ownerByRig.get(rig)||null:null;}
  function bicepSuppressesGeometry(rig,side){
    if(!side||rig.handModelKey!=='parrot')return false;
    const ratio=rig.retractingBicepRatio?.(side);
    return Number.isFinite(ratio)&&ratio>Math.max(0,settings.bicepThresholdRatio);
  }
  function socketFor(owner,side){
    let socket=owner.sockets[side];
    if(socket?.parent)return socket;
    const group=owner.rig?.group,name=side+'_hand_socket';
    socket=group?.children?.find?.(child=>child.name===name)||group?.getObjectByName?.(name)||null;
    owner.sockets[side]=socket;
    return socket;
  }
  function planeFor(owner){
    const neck=owner.root.userData?.neckRig?.skinnedPlane;
    if(neck)return neck;
    if(owner.plane&&isDescendant(owner.plane,owner.root))return owner.plane;
    owner.plane=global.PNGPlaneAvatar?.portraitFaceMeshes?.(owner.root)?.[0]||null; // Re-resolved only after a portrait rebuild.
    return owner.plane;
  }
  function sideOf(owner,mesh){
    for(let node=mesh;node;node=node.parent){
      if(node===owner.sockets.left||node.name==='left_hand_socket')return 'left';
      if(node===owner.sockets.right||node.name==='right_hand_socket')return 'right';
      if(node===owner.root)break;
    }
    return null;
  }
  function cameraInPlane(camera,planeInverse,out){
    // Perspective: the camera position. Orthographic: a far point along its view
    // axis, which gives the same facing and (near enough) parallel rays.
    if(camera.isOrthographicCamera)out.set(0,0,1).transformDirection(camera.matrixWorld).multiplyScalar(1e4).add(S.v2.setFromMatrixPosition(camera.matrixWorld));
    else out.setFromMatrixPosition(camera.matrixWorld);
    return out.applyMatrix4(planeInverse);
  }

  // World-space tilt for one free hand, as T(wrist)·R·T(-wrist), for this camera
  // and the hand's current solve. Additive: it never replaces the solved pose.
  function computeTilt(owner,side,camera){
    const cache=owner.tilt[side];
    cache.valid=false;cache.camera=camera;cache.revision=revision;cache.angle=0;cache.dz=0;
    const s=settings.shoulder;
    if(!settings.enabled||!s.enabled||(s.side!=='both'&&s.side!==side)||!camera)return cache;
    if(global.DevTestingSwitchbox?.flags?.noKenkariSpecials&&owner.rig.handModelKey==='parrot')return cache; // Keep other hand models' camera tilt.
    const rig=owner.rig;
    if(bicepSuppressesGeometry(rig,side))return cache; // The generated upper arm already bridges this hand to its shoulder.
    if(rig.handSideIsFree&&!rig.handSideIsFree(side))return cache; // Gripping hands stay exactly on their tool.
    const socket=socketFor(owner,side),plane=planeFor(owner);
    if(!socket?.parent||!plane||!rig.copySolvedShoulderForPreview?.(side,S.v0))return cache;
    // The solver keeps the shoulder in the socket's parent space.
    S.v0.applyMatrix4(socket.parent.matrixWorld);
    S.pivot.setFromMatrixPosition(socket.matrixWorld);
    S.tiltPlaneInverse.copy(plane.matrixWorld).invert();
    cameraInPlane(camera,S.tiltPlaneInverse,S.tiltCam).normalize();
    S.v1.copy(S.v0).applyMatrix4(S.tiltPlaneInverse);
    const z0=S.v1.z;
    S.v1.z=boundedShoulderDepth(z0,0,S.tiltCam.z,s.clearance,s.grazing,s.maxShift);
    cache.dz=S.v1.z-z0;
    S.v1.applyMatrix4(plane.matrixWorld);
    S.oldDir.copy(S.v0).sub(S.pivot);S.newDir.copy(S.v1).sub(S.pivot);
    if(S.oldDir.lengthSq()<1e-12||S.newDir.lengthSq()<1e-12)return cache;
    S.oldDir.normalize();S.newDir.normalize();
    S.q.setFromUnitVectors(S.oldDir,S.newDir);
    const angle=2*Math.acos(clamp(Math.abs(S.q.w),0,1)),maxTilt=s.maxTilt*Math.PI/180;
    if(angle>maxTilt&&angle>1e-8)S.q.slerp(S.identity,1-maxTilt/angle).normalize();
    cache.angle=2*Math.acos(clamp(Math.abs(S.q.w),0,1));
    if(!(cache.angle>1e-8))return cache;
    const m=cache.matrix.makeRotationFromQuaternion(S.q);
    S.tiltR.copy(S.pivot).applyMatrix4(m); // R·p
    m.setPosition(S.pivot.x-S.tiltR.x,S.pivot.y-S.tiltR.y,S.pivot.z-S.tiltR.z); // T(p)·R·T(-p)
    cache.valid=true;
    return cache;
  }

  // Called by procedural-hand-outline-parity.js on each genuine colour draw of a
  // hand mesh, after it rebuilt matrixWorld and before it snapshots it for the
  // shell/material-ID/depth replays (which then reuse the tilted snapshot).
  // Returns true when matrixWorld was tilted; parity then calls afterHandDraw.
  function beforeHandDraw(mesh,rig,side,camera,scene){
    const owner=ownerFor(rig);
    if(!owner||!settings.enabled||!settings.shoulder.enabled)return false;
    if(scene?.isScene&&!owner.seenScenes.has(scene)){owner.seenScenes.add(scene);if(isDescendant(owner.rig.group||owner.root,scene))installScene(scene);}
    if(!side){
      side=owner.meshSide.get(mesh);
      if(side===undefined){side=sideOf(owner,mesh);owner.meshSide.set(mesh,side);}
      if(!side)return false;
    }
    const tilt=computeTilt(owner,side,camera);
    if(!tilt.valid)return false;
    const stack=mesh.userData.__hobunjiCameraTiltStack||(mesh.userData.__hobunjiCameraTiltStack={depth:0,saved:[]});
    const saved=stack.saved[stack.depth]||(stack.saved[stack.depth]=new T.Matrix4()); // Pool grows to the deepest nesting once.
    stack.depth++;
    saved.copy(mesh.matrixWorld);
    mesh.matrixWorld.premultiply(tilt.matrix);
    stats.tiltDraws++;
    return true;
  }
  function afterHandDraw(mesh){
    const stack=mesh.userData?.__hobunjiCameraTiltStack;
    if(!stack||stack.depth<=0)return;
    mesh.matrixWorld.copy(stack.saved[--stack.depth]);
  }

  function isDescendant(node,ancestor){
    for(let n=node;n;n=n.parent)if(n===ancestor)return true;
    return false;
  }
  function visibleIn(node,scene){
    for(let n=node;n;n=n.parent){if(n.visible===false)return false;if(n===scene)return true;}
    return false;
  }
  function installScene(scene){
    if(!scene||installedScenes.has(scene))return;
    installedScenes.add(scene);
    const previous=scene.onBeforeRender;
    // three.js runs scene.onBeforeRender after scene.updateMatrixWorld and before
    // projecting/uploading objects: the last point where vertex edits reach this draw.
    const hook=function cameraRelativeHandGeometryScene(renderer,sceneArg,camera,target){
      if(typeof previous==='function')previous.call(this,renderer,sceneArg,camera,target);
      wingPass(sceneArg||this,camera,renderer);
    };
    // Only rewrites hand-wing vertex positions: no visibility, transform or scene
    // change, so held-object-render-order may still prune replay branches.
    hook.__hobunjiReplaySafeHook=true;
    scene.onBeforeRender=hook;
  }

  // ---------------------------- far wing ------------------------------------
  function keratinTopY(mesh){
    // GLTFLoader splits the parrot hand into per-material meshes that share one
    // vertex buffer, so bounding boxes cannot separate digits from wing. Use the
    // highest vertex the keratin (digit) primitive's own index references.
    let top=-Infinity;
    for(const sibling of mesh.parent?.children||[]){
      const materials=Array.isArray(sibling.material)?sibling.material:[sibling.material];
      if(!sibling.isMesh||!materials.some(m=>m?.userData?.hobunjiHandRole==='keratin'))continue;
      const pos=sibling.geometry?.getAttribute?.('position'),index=sibling.geometry?.getIndex?.();if(!pos)continue;
      const count=index?index.count:pos.count;
      for(let i=0;i<count;i++)top=Math.max(top,pos.getY(index?index.getX(i):i));
    }
    return Number.isFinite(top)?top:null;
  }
  function wingStateFor(owner,mesh){
    const position=mesh.geometry?.getAttribute?.('position');
    if(!position?.array)return null;
    let state=owner.wingByAttribute.get(position);
    if(!state){
      // One state per vertex buffer: meshes sharing the buffer share one rewrite.
      const source=Float32Array.from(position.array);let maxY=-Infinity;
      for(let i=0;i<position.count;i++)maxY=Math.max(maxY,source[i*3+1]);
      state={mesh,position,source,maxY,baseStart:keratinTopY(mesh),indices:new Uint32Array(0),weights:new Float32Array(0),weightsRevision:-1,
        dirty:false,key:new Float64Array(20),keyValid:false,moved:0,covered:0,nearest:-Infinity,side:sideOf(owner,mesh)};
      owner.wingByAttribute.set(position,state);owner.wings.push(state);
      owners.add(owner);stats.owners=owners.size; // Iterated by the per-render wing pass.
    }
    return state;
  }
  function refreshWeights(state){
    const w=settings.wing,key=w.start+'|'+w.band;
    if(state.weightsKey===key)return;
    state.weightsKey=key;
    if(state.baseStart==null){state.indices=new Uint32Array(0);state.weights=new Float32Array(0);return;}
    const start=state.baseStart+w.start,end=start+Math.max(0,state.maxY-start)*w.band,src=state.source,count=state.position.count;
    let n=0;for(let i=0;i<count;i++)if(farWingWeight(src[i*3+1],start,end)>0)n++;
    const indices=new Uint32Array(n),weights=new Float32Array(n);
    n=0;for(let i=0;i<count;i++){const v=farWingWeight(src[i*3+1],start,end);if(v>0){indices[n]=i;weights[n]=v;n++;}}
    state.indices=indices;state.weights=weights;state.keyValid=false;
  }
  function restoreWing(state){
    if(!state.dirty)return;
    state.position.array.set(state.source);state.position.needsUpdate=true;state.dirty=false;state.keyValid=false;
    state.moved=0;state.covered=0;state.nearest=-Infinity;
  }
  // Exact source-vs-current comparison only when requested by the lab, never during gameplay rendering.
  function inspectWingVertices(rig){
    const owner=ownerFor(rig);if(!owner)return null;
    const sides={left:{total:0,changed:0,maxDelta:0},right:{total:0,changed:0,maxDelta:0}};
    for(const state of owner.wings){
      const report=sides[state.side];if(!report)continue;
      const current=state.position.array,source=state.source;
      report.total+=state.position.count;
      for(let i=0;i<source.length;i+=3){
        const dx=current[i]-source[i],dy=current[i+1]-source[i+1],dz=current[i+2]-source[i+2];
        if(dx||dy||dz){report.changed++;report.maxDelta=Math.max(report.maxDelta,Math.hypot(dx,dy,dz));}
      }
    }
    return sides;
  }
  function debugTilt(owner,side){
    const t=owner.tilt[side];
    return settings.enabled&&settings.shoulder.enabled&&t.valid&&t.revision===revision&&!bicepSuppressesGeometry(owner.rig,side)
      ? +(t.angle*180/Math.PI).toFixed(2):0;
  }
  function attachWing(owner,mesh){
    if(!mesh?.isMesh||mesh.userData?.hobunjiPortraitOccludedWingLayer!==true)return;
    const state=wingStateFor(owner,mesh);
    if(state&&state.mesh!==mesh&&!state.mesh.parent)state.mesh=mesh;
    if(state)state.side=sideOf(owner,state.mesh);
  }
  function pruneWings(owner){
    // Visual replacements dispose the old GLB; forget states whose mesh left the rig.
    for(let i=owner.wings.length-1;i>=0;i--){
      const state=owner.wings[i];
      if(isDescendant(state.mesh,owner.rig.group||owner.root))continue; // The hand rig need not sit under the avatar root.
      owner.wings.splice(i,1);owner.wingByAttribute.delete(state.position);
    }
    if(!owner.wings.length){owners.delete(owner);stats.owners=owners.size;}
  }

  // Overwear coverage from the worn overwear's own alpha (front and behind art),
  // grown by a margin and feathered, sampled where the camera ray through a wing
  // vertex meets the portrait plane. Masks are baked once per outfit per owner.
  function hasOverwear(profile){
    const worn=group=>!!group&&group.id!=='none'&&(group.layers?.length||group.id);
    return !!(worn(profile?.armCosmetic)||(profile?.torsoCosmetic?.slot!=='torso'&&worn(profile?.torsoCosmetic))||(settings.wing.pauldron&&worn(profile?.pauldron)));
  }
  function alphaMask(canvas,mirror){
    const w=canvas.width,h=canvas.height,data=canvas.getContext('2d',{willReadFrequently:true}).getImageData(0,0,w,h).data,out=new Uint8Array(w*h);
    let any=false;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){const v=data[(y*w+(mirror?w-1-x:x))*4+3]>=89?1:0;out[y*w+x]=v;if(v)any=true;} // Same .35 alpha cutoff as the overwear stencil mask.
    return {mask:out,any};
  }
  function separable(src,w,h,r,max){ // Square max (dilate) or box mean (feather): one X pass, then one Y pass.
    if(r<=0)return src;
    const pass=(a,dx,dy)=>{
      const b=new Float32Array(w*h);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        let acc=0;
        for(let k=-r;k<=r;k++){
          const xx=x+k*dx,yy=y+k*dy,v=xx<0||yy<0||xx>=w||yy>=h?0:a[yy*w+xx];
          acc=max?Math.max(acc,v):acc+v;
        }
        b[y*w+x]=max?acc:acc/(2*r+1);
      }
      return b;
    };
    return pass(pass(src,1,0),0,1);
  }
  function overwearGrids(owner){
    const o=owner.overwear,w=settings.wing;
    if(o.status!=='ready')return null;
    const key=w.margin+'|'+w.feather;
    if(o.gridKey!==key){
      const g=m=>{
        if(!m)return null;
        const out=separable(separable(m,o.width,o.height,Math.round(w.margin),true),o.width,o.height,Math.round(w.feather),false);
        const q=new Uint8Array(o.width*o.height);for(let i=0;i<q.length;i++)q[i]=Math.round(clamp(out[i],0,1)*255);
        return q;
      };
      const front=g(o.front);
      o.grids={front,back:o.back===o.front?front:g(o.back)};o.gridKey=key;
    }
    return o.grids;
  }
  async function bakeOverwear(owner){
    const o=owner.overwear,root=owner.root,extras=settings.wing.pauldron?['pauldron']:[],profile=owner.profile||root.userData?.rigAvatarProfile;
    const token=++o.generation;
    o.extras=extras.join(',');o.profile=profile;o.status='baking';o.front=o.back=o.grids=null;o.gridKey='';
    const source=root.userData?.sourceCanvas,preview=global.NpcAvatarPreview;
    try{
      if(!profile||!hasOverwear(profile)){o.status='none';return;}
      if(!source?.width||!preview?.renderProfileToCanvas)throw Error('overwear compositor unavailable');
      const bake=async view=>{
        const canvas=global.document.createElement('canvas');canvas.width=source.width;canvas.height=source.height;
        await preview.renderProfileToCanvas(canvas,profile,{forceEyesOpen:true,onlyOverwear:true,overwearExtras:extras,portraitView:view});
        if(canvas.hobunjiOverwearOnly!==true)throw Error('overwear-only render unavailable'); // Never treat the whole body as overwear.
        return canvas;
      };
      const [front,back]=await Promise.all([bake('front'),root.userData?.backCanvas?bake('behind'):null]);
      if(owner.disposed||token!==o.generation)return;
      const f=alphaMask(front,false),b=back?alphaMask(back,true):f; // Behind art is mirrored onto the same plane coordinates.
      o.width=front.width;o.height=front.height;o.front=f.mask;o.back=b.mask;
      o.status=f.any||b.any?'ready':'empty';
    }catch(error){if(!owner.disposed&&token===o.generation)o.status='failed: '+String(error?.message||error).slice(0,80);}
    finally{for(const state of owner.wings)state.keyValid=false;}
  }
  function sampleGrid(o,grid,px,py){
    const w=o.width,h=o.height;if(!grid||!(px>=0&&py>=0&&px<=w-1&&py<=h-1))return 0;
    const x0=Math.floor(px),y0=Math.floor(py),x1=Math.min(w-1,x0+1),y1=Math.min(h-1,y0+1),fx=px-x0,fy=py-y0;
    return ((grid[y0*w+x0]*(1-fx)+grid[y0*w+x1]*fx)*(1-fy)+(grid[y1*w+x0]*(1-fx)+grid[y1*w+x1]*fx)*fy)/255;
  }
  function sameKey(state,camLocal,effective,grid){
    // Skip identical rewrites (extra passes of the same frame, a still preview).
    const k=state.key,e=effective.elements;let same=state.keyValid;
    if(same){for(let i=0;i<16;i++)if(k[i]!==e[i]){same=false;break;}}
    if(same&&(k[16]!==camLocal.x||k[17]!==camLocal.y||k[18]!==camLocal.z||k[19]!==revision||state.keyGrid!==grid))same=false;
    if(same)return true;
    for(let i=0;i<16;i++)k[i]=e[i];
    k[16]=camLocal.x;k[17]=camLocal.y;k[18]=camLocal.z;k[19]=revision;state.keyGrid=grid;state.keyValid=true;
    return false;
  }
  function wingPass(scene,camera,renderer){
    if(!camera||!S)return;
    for(const owner of owners){
      if(!owner.wings.length||owner.disposed)continue;
      const fabric=owner.root.userData?.hobunjiOverwearFabric;
      if(fabric?.active&&visibleIn(owner.rig.group||owner.root,scene)){
        global.ProceduralHandFrameDriver?.syncForRender?.(owner.rig);
        fabric.update(renderer); // Final arm solve, before Three uploads vertex buffers.
        for(const state of owner.wings)restoreWing(state);continue;
      }
      const w=settings.wing;
      if(!settings.enabled||!w.enabled||global.DevTestingSwitchbox?.flags?.noKenkariSpecials){for(const state of owner.wings)restoreWing(state);continue;}
      if(!visibleIn(owner.rig.group||owner.root,scene))continue;
      const plane=planeFor(owner);if(!plane)continue;
      stats.wingPasses++;
      // Bring the hands to this render's final pose first (the frame driver's
      // render-time solve; it de-duplicates per frame where a scheduler exists).
      global.ProceduralHandFrameDriver?.syncForRender?.(owner.rig);
      const extras=w.pauldron?'pauldron':'';
      const o=owner.overwear;
      if(w.mode==='overwear'&&(o.extras!==extras||o.profile!==(owner.profile||owner.root.userData?.rigAvatarProfile))&&o.status!=='baking')bakeOverwear(owner);
      S.normal.set(0,0,1).transformDirection(plane.matrixWorld);
      S.origin.setFromMatrixPosition(plane.matrixWorld);
      S.planeInverse.copy(plane.matrixWorld).invert();
      cameraInPlane(camera,S.planeInverse,S.camLocal);
      const facing=S.v0.copy(S.camLocal).normalize().z; // Same sign/size as the world dot(camera-origin, normal).
      S.camWorld.copy(S.camLocal).applyMatrix4(plane.matrixWorld); // Eye point (orthographic: a far point on the view axis).
      const camD=(S.camWorld.x-S.origin.x)*S.normal.x+(S.camWorld.y-S.origin.y)*S.normal.y+(S.camWorld.z-S.origin.z)*S.normal.z;
      const grids=w.mode==='overwear'?overwearGrids(owner):null,grid=grids&&(facing>=0?grids.front:grids.back);
      if(w.mode==='overwear'&&!grid){
        // No overwear worn (or its mask not baked yet): nothing flattens; the wing keeps its modelled shape.
        for(const state of owner.wings)restoreWing(state);
        stats.lastMoved=0;stats.lastCovered=0;stats.lastFacing=facing;stats.lastNearest=null;stats.lastMode='no overwear: unchanged';stats.overwearStatus=o.status;
        continue;
      }
      const modelW=Number(owner.root.userData?.portraitModelWidth)||1,modelH=Number(owner.root.userData?.portraitModelHeight)||1;
      let moved=0,covered=0,nearest=-Infinity;
      for(const state of owner.wings){
        const mesh=state.mesh;
        if(bicepSuppressesGeometry(owner.rig,state.side)){restoreWing(state);continue;}
        refreshWeights(state);
        if(!state.indices.length){restoreWing(state);continue;}
        mesh.updateWorldMatrix(true,false);
        S.effective.copy(mesh.matrixWorld);
        if(state.side){const tilt=computeTilt(owner,state.side,camera);if(tilt.valid)S.effective.premultiply(tilt.matrix);}
        if(sameKey(state,S.camLocal,S.effective,grid)){stats.wingSkipped++;moved+=state.moved;covered+=state.covered;nearest=Math.max(nearest,state.nearest);continue;}
        stats.wingRewrites++;
        // d(v)=dot(M·v-O,n)=dot(v,Mᵀn)+dot(M.t-O,n); move v by M⁻¹(n·Δd).
        S.n3.setFromMatrix4(S.effective);
        S.localD.copy(S.normal).applyMatrix3(S.t3.copy(S.n3).transpose());
        const e=S.effective.elements;
        const offset=(e[12]-S.origin.x)*S.normal.x+(e[13]-S.origin.y)*S.normal.y+(e[14]-S.origin.z)*S.normal.z;
        S.inverse.copy(S.effective).invert();S.n3.setFromMatrix4(S.inverse);
        S.localMove.copy(S.normal).applyMatrix3(S.n3);
        S.camMesh.copy(S.camWorld).applyMatrix4(S.inverse);const cm=S.camMesh;
        if(grid)S.local.multiplyMatrices(S.planeInverse,S.effective);
        const m=S.local.elements,src=state.source,out=state.position.array,idx=state.indices,wt=state.weights,c=S.camLocal;
        out.set(src);
        const moved0=moved,covered0=covered;let stateNearest=-Infinity;
        for(let n=0;n<idx.length;n++){
          const j=idx[n]*3,d=src[j]*S.localD.x+src[j+1]*S.localD.y+src[j+2]*S.localD.z+offset;
          let weight=wt[n];
          if(grid){
            // Vertex in portrait-local space, then along the camera ray onto z=0.
            const x=m[0]*src[j]+m[4]*src[j+1]+m[8]*src[j+2]+m[12],y=m[1]*src[j]+m[5]*src[j+1]+m[9]*src[j+2]+m[13],z=m[2]*src[j]+m[6]*src[j+1]+m[10]*src[j+2]+m[14];
            const dz=c.z-z,t=Math.abs(dz)>1e-6?c.z/dz:0,hx=c.x+(x-c.x)*t,hy=c.y+(y-c.y)*t;
            const ok=t>0&&Number.isFinite(hx)&&Number.isFinite(hy);
            weight*=sampleGrid(owner.overwear,grid,((ok?hx:x)/modelW+.5)*owner.overwear.width-.5,(.5-(ok?hy:y)/modelH)*owner.overwear.height-.5);
            if(weight>.5)covered++;
          }
          const delta=farWingDistance(d,facing,w.clearance,w.grazing,weight)-d;
          if(weight>=.999)stateNearest=Math.max(stateNearest,Math.sign(facing)*(d+delta));
          if(!delta)continue;
          // Slide the vertex along its own camera ray to the new plane distance, so it
          // stays exactly where it was on screen and only its depth changes (moving along
          // the portrait normal instead shifted the wing on screen whenever the camera
          // was not square-on). Plane distance is affine along the ray: d(s)=camD+s(d-camD).
          const span=d-camD,s=Math.abs(span)>1e-7?(d+delta-camD)/span:-1;
          if(s>0&&Number.isFinite(s)){out[j]=cm.x+(src[j]-cm.x)*s;out[j+1]=cm.y+(src[j+1]-cm.y)*s;out[j+2]=cm.z+(src[j+2]-cm.z)*s;}
          else{out[j]+=S.localMove.x*delta;out[j+1]+=S.localMove.y*delta;out[j+2]+=S.localMove.z*delta;} // Degenerate ray (vertex at the eye): old normal push.
          moved++;
        }
        state.position.needsUpdate=true;state.dirty=true;
        state.moved=moved-moved0;state.covered=covered-covered0;state.nearest=stateNearest;nearest=Math.max(nearest,stateNearest); // Reported again while unchanged.
      }
      stats.lastMoved=moved;stats.lastCovered=covered;stats.lastFacing=facing;stats.lastNearest=Number.isFinite(nearest)?nearest:null;
      stats.lastMode=grid?'overwear':'whole far end (band mode)';stats.overwearStatus=o.status;
    }
  }

  // ---------------------------- owners ---------------------------------------
  // One owner per procedural hand rig (js/procedural-hand-attachments.js).
  function create(THREE,{root,rig,profile}={}){
    if(!THREE||!root||!rig)return null;
    scratch(THREE);
    const tiltCache=()=>({valid:false,camera:null,revision:0,angle:0,dz:0,matrix:new THREE.Matrix4()});
    const owner={root,rig,profile:profile||null,disposed:false,sockets:{left:null,right:null},plane:null,
      tilt:{left:tiltCache(),right:tiltCache()},meshSide:new WeakMap(),seenScenes:new WeakSet(),
      wings:[],wingByAttribute:new Map(),
      overwear:{generation:0,status:'none',extras:null,profile:undefined,front:null,back:null,width:0,height:0,gridKey:'',grids:null}};
    ownerByRig.set(rig,owner);ownerByRoot.set(root,owner); // Weak: the shoulder tilt is looked up per draw; only wing owners join the iterated set.
    let top=rig.group||root;while(top.parent)top=top.parent;
    if(top.isScene)installScene(top); // Lazily installed from the first hand draw otherwise.
    const api={
      attach(visual){ // Call after each hand visual (re)install; registers wing primitives.
        pruneWings(owner);
        visual?.traverse?.(mesh=>attachWing(owner,mesh));
        let t=rig.group||root;while(t.parent)t=t.parent;if(t.isScene)installScene(t);
      },
      refresh(nextProfile){owner.profile=nextProfile||null;owner.overwear.profile=undefined;for(const s of owner.wings)s.keyValid=false;},
      dispose(){
        if(owner.disposed)return;
        owner.disposed=true;owner.overwear.generation++;
        for(const state of owner.wings)restoreWing(state);
        owners.delete(owner);ownerByRig.delete(rig);if(ownerByRoot.get(root)===owner)ownerByRoot.delete(root);stats.owners=owners.size;
      },
      debug(){
        return {status:owner.overwear.status,wings:owner.wings.length,weighted:owner.wings.reduce((n,s)=>n+s.indices.length,0),
          tilt:{left:debugTilt(owner,'left'),right:debugTilt(owner,'right')},
          free:{left:rig.handSideIsFree?.('left')??null,right:rig.handSideIsFree?.('right')??null},
          retractingBicepRatio:{left:rig.retractingBicepRatio?.('left')??null,right:rig.retractingBicepRatio?.('right')??null},
          bicepSuppressed:{left:bicepSuppressesGeometry(rig,'left'),right:bicepSuppressesGeometry(rig,'right')}};
      },
      owner,
    };
    return api;
  }

  global.HobunjiCameraRelativeHandGeometry={
    create,configure,getSettings,resetSettings,DEFAULTS:JSON.parse(JSON.stringify(DEFAULTS)),
    beforeHandDraw,afterHandDraw,installScene,inspectWingVertices,
    tiltFor(rig,side,camera){const owner=ownerFor(rig);if(!owner||!S)return null;const t=computeTilt(owner,side,camera);return {valid:t.valid,angleDeg:t.angle*180/Math.PI,dz:t.dz};},
    getDebug(){return {...stats,revision,settings:getSettings(),owners:[...owners].map(o=>({status:o.overwear.status,wings:o.wings.length,
      tilt:{left:o.tilt.left.angle*180/Math.PI,right:o.tilt.right.angle*180/Math.PI}}))};},
    // True when this avatar's far wing is kept behind its overwear by geometry (the wing
    // really sits behind the portrait), so the older screen-space overwear stencil in
    // js/overwear-hand-occlusion.js must not also cut the hand: that mask hides hand
    // pixels over the overwear even when the hand is in front of it (an x-ray look).
    geometricOverwearOcclusion(root,mesh){
      const owner=root?ownerByRoot.get(root):null;
      if(!owner||owner.disposed||!owner.wings.length||!settings.enabled||!settings.wing.enabled||global.DevTestingSwitchbox?.flags?.noKenkariSpecials)return false;
      if(mesh){
        let side=owner.meshSide.get(mesh);
        if(side===undefined){side=sideOf(owner,mesh);owner.meshSide.set(mesh,side);}
        if(bicepSuppressesGeometry(owner.rig,side))return false; // Only this hand falls back to ordinary stencil coverage.
      }
      return settings.wing.mode==='band'||owner.overwear.status==='ready'; // Until the mask bakes, the stencil keeps covering.
    },
    debugOwners(){return [...owners].map(o=>({root:o.root,rig:o.rig,wingMeshes:o.wings.map(w=>w.mesh)}));}, // Headless/diagnostic access only.
    shoulderDepth,boundedShoulderDepth,farWingDistance,farWingWeight,
  };
})(typeof window==='undefined'?globalThis:window);
