// Freeze the actual gameplay portrait assembly into independent editable furniture surfaces.
// No live skeleton or skinning work survives the authoring operation.
(function(global){
  'use strict';
  function faceData(THREE,mesh,group,back,fit){
    const geo=mesh.geometry, pos=geo.getAttribute('position'), uv=geo.getAttribute('uv');
    if(!pos||!uv)throw Error('Native avatar face has no position/UV attributes');
    const index=geo.index, total=index?.count??pos.count;
    const start=group?.start??0,end=Math.min(total,start+(group?.count??total));
    const positions=[],uvs=[],indices=[],seen=new Map(),point=new THREE.Vector3();
    const material=Array.isArray(mesh.material)?mesh.material[group?.materialIndex||0]:mesh.material;
    const map=material?.map;
    const boneTransform=mesh.applyBoneTransform||mesh.boneTransform;
    if(mesh.isSkinnedMesh){
      if(!boneTransform)throw Error('Current Three build cannot freeze the shared avatar skin');
      mesh.updateMatrixWorld(true);mesh.skeleton.update();
    }
    for(let i=start;i<end;i++){
      const src=index?index.getX(i):i;
      // The gameplay skinned grid is non-indexed; UVs identify identical vertices within a face.
      const key=index?src:uv.getX(src)+':'+uv.getY(src);
      let dst=seen.get(key);
      if(dst===undefined){
        dst=positions.length/3;seen.set(key,dst);
        point.fromBufferAttribute(pos,src);
        if(mesh.isSkinnedMesh)boneTransform.call(mesh,src,point);
        point.applyMatrix4(mesh.matrixWorld).multiplyScalar(fit);
        positions.push(point.x,point.y,point.z);
        // Gameplay mirrors the explicit rear canvas before upload. Retain that exact
        // mapping while the furniture finish still uses the original rear PNG.
        const u=uv.getX(src)*(map?.repeat?.x??1)+(map?.offset?.x??0);
        uvs.push(back?1-u:u,uv.getY(src));
      }
      indices.push(dst);
    }
    return {positions,uvs,indices};
  }
  function alphaBounds(canvas){
    const w=canvas.width,h=canvas.height,pixels=canvas.getContext('2d',{willReadFrequently:true}).getImageData(0,0,w,h).data;
    // Summed alpha occupancy: each native triangle can be culled in constant time.
    const stride=w+1,table=new Uint32Array(stride*(h+1));
    for(let y=1;y<=h;y++){let row=0;for(let x=1;x<=w;x++){
      row+=pixels[((y-1)*w+x-1)*4+3]>8?1:0;
      table[y*stride+x]=table[(y-1)*stride+x]+row;
    }}
    return (u0,v0,u1,v1)=>{
      const x0=Math.max(0,Math.min(w,Math.floor(u0*w))),x1=Math.max(0,Math.min(w,Math.ceil(u1*w)));
      const y0=Math.max(0,Math.min(h,Math.floor((1-v1)*h))),y1=Math.max(0,Math.min(h,Math.ceil((1-v0)*h)));
      return table[y1*stride+x1]-table[y0*stride+x1]-table[y1*stride+x0]+table[y0*stride+x0]>0;
    };
  }
  function selectFace(face,canvas){
    const hit=alphaBounds(canvas),positions=[],uvs=[],indices=[],remap=new Map();
    for(let i=0;i<face.indices.length;i+=3){
      const tri=face.indices.slice(i,i+3),us=tri.map(j=>face.uvs[j*2]),vs=tri.map(j=>face.uvs[j*2+1]);
      if(!hit(Math.min(...us),Math.min(...vs),Math.max(...us),Math.max(...vs)))continue;
      for(const j of tri){
        let dst=remap.get(j);
        if(dst===undefined){
          dst=positions.length/3;remap.set(j,dst);
          positions.push(...face.positions.slice(j*3,j*3+3));uvs.push(...face.uvs.slice(j*2,j*2+2));
        }
        indices.push(dst);
      }
    }
    return {positions,uvs,indices};
  }
  function pieceGeometry(faces,frontMask,backMask,pivot,dimensions){
    // Two independently textured faces, retaining the live topology and UVs.
    return [selectFace(faces[0],frontMask),selectFace(faces[1],backMask)].map(face=>{
      for(let i=0;i<face.positions.length;i+=3){
        face.positions[i]=(face.positions[i]-pivot.x)/dimensions.x;
        face.positions[i+1]=(face.positions[i+1]-pivot.y)/dimensions.y;
        face.positions[i+2]=(face.positions[i+2]-pivot.z)/dimensions.z;
      }
      return face;
    });
  }
  function boundsFor(faces,frontMask,backMask){
    const points=[selectFace(faces[0],frontMask),selectFace(faces[1],backMask)].flatMap(f=>f.positions);
    if(!points.length)throw Error('Native avatar surface has no visible statue pixels');
    const min={x:Infinity,y:Infinity,z:Infinity},max={x:-Infinity,y:-Infinity,z:-Infinity};
    for(let i=0;i<points.length;i+=3)for(const [k,j] of [['x',0],['y',1],['z',2]]){
      min[k]=Math.min(min[k],points[i+j]);max[k]=Math.max(max[k],points[i+j]);
    }
    return {center:{x:(min.x+max.x)/2,y:(min.y+max.y)/2,z:(min.z+max.z)/2},
      dimensions:{x:Math.max(.001,max.x-min.x),y:Math.max(.001,max.y-min.y),z:Math.max(.02,max.z-min.z)}};
  }
  // The portrait compositor reads species JSON, while the gameplay hand registry
  // follows the runtime appearance parent table. Bridge only missing parents,
  // preserving special donors registered by the game's shared species scripts.
  function registerSpeciesParents(definitions){
    const species=global.SCRATCHBONES_CONFIG?.game?.appearanceEditor?.species;
    if(!species)throw Error('Shared appearance species registry is unavailable');
    for(const def of definitions||[]){
      if(!def?.speciesId||!def.parentSpecies||def.speciesId===def.parentSpecies)continue;
      const current=species[def.speciesId]||{};
      if(!current.parentSpecies)species[def.speciesId]={...current,parentSpecies:def.parentSpecies};
    }
  }
  function handRegistration(speciesId){
    const profiles=global.HobunjiHandModelProfiles;
    const modelKey=profiles?.modelKeyForSpecies?.(speciesId)||null;
    return {speciesId:speciesId||null,constructorReady:typeof global.ProceduralHandAttachments?.attach==='function',
      modelKey,modelPath:profiles?.modelForSpecies?.(speciesId)?.glb||null,
      parentSpecies:global.SCRATCHBONES_CONFIG?.game?.appearanceEditor?.species?.[speciesId]?.parentSpecies||null};
  }
  function heroUnsupportedReason(speciesId){
    if(!speciesId)return 'choose a species';
    // The editable humanoid exporter does not yet split compound/side-facing
    // creature bodies into furniture surfaces. Do not offer a misleading hero.
    if(speciesId==='omgurku'||speciesId==='nohuknuk')return 'compound body not yet supported';
    const registration=handRegistration(speciesId);
    if(!registration.constructorReady)return 'shared hand runtime unavailable';
    return registration.modelKey&&registration.modelPath?null:'no authored hand model';
  }
  const stanceReady=()=>!!(global.SharedAttackPose&&global.WeaponToolStances?.poses&&global.CharacterHeldTools&&
    global.HobunjiHandToolGrips&&global.ProceduralHandFrameDriver?.poseHeld);
  // The weapon's real resting stance (the one players and enemies hold), placed in the statue's own floor space.
  function stanceHolder(THREE,weaponKey,model,{speciesId,gender}){
    const def=global.Combat?.deps?.TOOL_ITEM_DEFS?.[weaponKey];
    const poses=global.WeaponToolStances.poses,grips=global.HobunjiHandToolGrips;
    const pose=grips.isDualWieldWeapon?.(weaponKey)?poses.dualWieldMain
      :def?.weaponIdleClass==='heavy'?poses.heavyWeapon:poses.lightWeapon;
    const mesh=global.CharacterHeldTools.makeToolPlaneMesh(weaponKey,{holder:{weaponMasteryLevel:0}});
    if(!mesh||!pose)return null;
    const placement=grips.heldItemPlacementForTool?.(weaponKey,'melee',{speciesId,gender});
    const size=Number(placement?.scale??grips.effectiveToolScaleForTool?.(weaponKey,speciesId,gender));
    if(size>0)mesh.scale.setScalar(size);
    if(placement?.offset)mesh.position.set(placement.offset.x,placement.offset.y,placement.offset.z);
    const holder=new THREE.Group();holder.name='statue_weapon_holder';holder.add(mesh);
    const u=model.userData,width=u.portraitModelWidth,height=u.portraitModelHeight;
    const rad=Math.PI/180;
    holder.rotation.set((pose.pitch||0)*rad,(pose.yaw||0)*rad,(pose.roll||0)*rad,'YXZ'); // yaw*pitch*roll, as the live holder composes it.
    holder.position.set((u.handAttachX??-width/2)+(pose.x||0),(u.handAttachY??height/2)+(pose.y||0),pose.z||0);
    global.HobunjiSpeciesPoseScale?.transformPosePoint?.(holder.position,{cx:0,cy:height/2,cz:0,floorY:0,
      baseY:u.handAttachY??height/2,speciesId,gender,modelHeight:height,rigScaleY:1,armLength:Number(u.armLength)||undefined,
      poseOrbitScale:u.poseOrbitAxes??u.poseOrbitScale,yawRad:0,gripAvatar:model,gripPose:pose,gripToolKey:weaponKey,gripContext:'melee'},{});
    return {holder,mesh,pose,weaponKey};
  }
  function disposeHolder(stance){
    global.HobunjiDualWieldWeaponVisuals?.teardown?.(stance.model);
    stance.mesh.traverse(node=>{ // Held-tool textures and modular geometry are shared with live holders.
      if(!node.isMesh)return;
      if(!node.userData?.sharedToolGeometry)node.geometry?.dispose?.();
      for(const material of Array.isArray(node.material)?node.material:[node.material])material?.dispose?.();
    });
    stance.holder.parent?.remove(stance.holder);
  }
  // World corners of the sprite's opaque rectangle, so the frozen weapon piece sits exactly where the held sprite did.
  function spriteQuad(THREE,plane,crop,fit){
    plane.geometry.computeBoundingBox();
    const box=plane.geometry.boundingBox,w=box.max.x-box.min.x,h=box.max.y-box.min.y;
    const left=box.min.x+crop.left*w,right=box.min.x+crop.right*w,top=box.max.y-crop.top*h,bottom=box.max.y-crop.bottom*h;
    const positions=[];
    for(const [x,y] of [[left,top],[right,top],[left,bottom],[right,bottom]]){
      const p=new THREE.Vector3(x,y,0).applyMatrix4(plane.matrixWorld).multiplyScalar(fit);positions.push(p.x,p.y,p.z);
    }
    return {positions,uvs:[0,1,1,1,0,0,1,0],indices:[0,2,1,2,3,1]};
  }
  // Returns the result directly, or a promise when `includePants` has garment art to load before the rig can be frozen.
  function assemble({THREE,npc,profile,front,back,baseHead,requiresHands=false,includePants=false,weaponKey=null,weaponCrop=null}){
    const avatar=global.PNGPlaneAvatar,scale=global.HobunjiCharacterRigScale,legsApi=global.ProceduralLegAnimation;
    if(!avatar?.buildSinglePlaneAvatarModel||!scale?.applyToParent||!legsApi?.attach)throw Error('Shared gameplay avatar assembly dependencies are unavailable');
    const speciesId=npc.appearance.speciesId||profile.fighter?.speciesId,gender=profile.fighter?.gender||npc.appearance.gender||'male';
    const registration=handRegistration(speciesId); // Used to distinguish missing registration from an unsupported rig.
    if(!registration.constructorReady)throw Error('Shared ProceduralHandAttachments failed to load');
    if(requiresHands&&!registration.modelKey)throw Error('No shared hand model registered for '+speciesId+' ('+(registration.parentSpecies||'no parent species')+')');
    const config=global.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar||{};
    const width=Number(config.worldModelWidth)||.9;
    const options={backCanvas:back,headCanvas:baseHead,profile,npcRecord:npc,appearance:npc.appearance,speciesId,gender,
      modelWidth:width,modelHeight:width,neckRig:true,meshBudget:'npc',portraitLayers:false,name:'statue_native_avatar'};
    const floor=new THREE.Group();floor.userData.hobunjiCharacterRigScaleRoot=true;
    const model=avatar.buildSinglePlaneAvatarModel(THREE,front,options);
    let legs=null,hands=null,pants=null,stance=null;
    const cleanup=()=>{if(stance)disposeHolder(stance);pants?.dispose();hands?.dispose?.();legs?.dispose?.();floor.remove(model);avatar.disposeAvatarModel(model);};
    let deferred=false;
    try{
      const u=model.userData;
      if(u.omgurkuComposite||u.bipedalMonster)throw Error('Editable statue export for '+speciesId+' needs compound-body support; use Statue Pose Bake for this rig');
      model.position.y=Number(u.portraitModelHeight)/2;floor.add(model);
      const child=avatar.childScaleFor?.(options);
      const rigScale=scale.scaleFor(speciesId,gender);
      const age=global.HobunjiCharacterSpine?.hunchFor?.(options)??scale.ageFor?.(options)??0;
      const spine=global.HobunjiCharacterSpine?.bind?.(model,options);
      if(spine?.hunch>0)global.HobunjiCharacterSpine.applyToRig?.(u.neckRig,spine,Number(u.portraitModelHeight));
      const explicit={...rigScale,...(child?{childHeadFactor:child.headFactor,childHeadFactorX:child.headFactorX}:{})};
      u.hobunjiCharacterRigHeadRuntime={...(u.hobunjiCharacterRigHeadRuntime||{}),childHeadFactor:child?.headFactor||1,childHeadFactorX:child?.headFactorX||1};
      if(!scale.applyToParent(floor,speciesId,gender,explicit,age))throw Error('Shared floor-relative rig scale could not be applied');
      const limbOptions={avatarRoot:model,drunkBodyRoot:model,portraitRig:u.neckRig,spine:u.hobunjiSpine,
        modelWidth:u.portraitModelWidth,modelHeight:u.portraitModelHeight,limbModelHeight:u.limbModelHeight,
        handAttachX:u.handAttachX,handAttachY:u.handAttachY,profile,npcRecord:npc,speciesId,gender,bodyColors:profile.bodyColors,sourceCanvas:front,
        childLimbVisualModifiers:u.hobunjiChildLimbVisualModifiers,name:'statue_native'};
      legs=legsApi.attach(THREE,floor,limbOptions);
      const state=floor.userData.hobunjiCharacterRigScaleState;
      if(legs&&state?.factor?.y>0)legsApi.syncScaleForParent?.(floor,(state.legLength||state.factor.y)/state.factor.y);
      legs?.update?.(0,0,false,null);
      hands=global.ProceduralHandAttachments?.attach?.(THREE,floor,{...limbOptions,handAttachY:u.handAttachY+(Number(u.hobunjiLegLengthPortraitOffsetY)||0)})||null;
      if(requiresHands&&!hands)throw Error('Shared hand constructor rejected '+speciesId+'/'+gender+' (model '+registration.modelKey+')');
      hands?.useIdlePose?.();
      floor.updateMatrixWorld(true);
      if(includePants&&legs&&global.PantsGarmentRenderer){
        const look=global.PantsGarmentRenderer.resolvePresentation({speciesId,gender,cosmetics:npc.equippedCosmetics,
          bodyColors:profile.bodyColors,noPants:npc.noPants===true});
        pants=look?global.PantsGarmentRenderer.attach(THREE,{avatarGroup:model,legHandle:legs,speciesId,gender,garmentId:look.garmentId,
          appearance:look.appearance,name:'statue',meshBudget:'npc',gpuSkin:false,spine:u.hobunjiSpine||undefined}):null; // CPU skin: the frozen piece needs real vertex positions.
      }
      const capture=()=>{
      floor.updateMatrixWorld(true);
      const fit=.9/Math.max(.001,u.portraitModelWidth*Math.abs(floor.scale.x),u.portraitModelHeight*Math.abs(floor.scale.y));
      const meshes=avatar.portraitFaceMeshes(model),skin=u.neckRig?.skinnedPlane;
      let faces;
      if(skin){
        const groups=skin.geometry.groups;
        const frontGroup=groups.find(g=>g.materialIndex===0),rearGroup=groups.find(g=>g.materialIndex===1);
        if(!frontGroup||!rearGroup)throw Error('Native portrait does not expose both skinned faces');
        faces=[faceData(THREE,skin,frontGroup,false,fit),faceData(THREE,skin,rearGroup,true,fit)];
      }else{
        const frontMesh=meshes.find(m=>/front_plane$/.test(m.name)),rearMesh=meshes.find(m=>/back_plane$/.test(m.name));
        if(!frontMesh||!rearMesh)throw Error('Unsupported native portrait assembly for '+speciesId);
        faces=[faceData(THREE,frontMesh,null,false,fit),faceData(THREE,rearMesh,null,true,fit)];
      }
      const pointFor=node=>{const p=node?.getWorldPosition?.(new THREE.Vector3());return p?{x:p.x*fit,y:p.y*fit,z:p.z*fit}:null;};
      const handPositions={},footPositions={};
      const handNode=side=>hands?.group?.getObjectByName(side+'_hand_socket')?.children?.[0]; // Calibration node: grip placement plus the model's own turn.
      const turnOf=node=>global.ProceduralLegAnimation.worldQuaternionWithoutScale?.(node,new THREE.Quaternion())
        ||node.getWorldQuaternion(new THREE.Quaternion());
      let grip=null;
      if(weaponKey&&hands&&stanceReady()){
        const idleTurns={left:handNode('left')&&turnOf(handNode('left')),right:handNode('right')&&turnOf(handNode('right'))};
        stance=stanceHolder(THREE,weaponKey,model,{speciesId,gender});
        if(stance){
          stance.model=model;
          const root=new THREE.Group();root.add(floor,stance.holder);root.updateMatrixWorld(true); // Weapons are world objects, never under the rig scale.
          global.SharedAttackPose.applyShoulderRest?.(THREE,stance.holder,stance.mesh,model,model,stance.pose,0,weaponKey);
          Object.assign(model.userData,{proceduralHandToolHolder:stance.holder,proceduralHandToolKey:weaponKey,proceduralHandGripContext:'melee',
            proceduralHandRig:hands,proceduralHandAnimationGrip:global.HobunjiHandToolGrips.animationGripAt?.(0,
              {windupFrac:.16,strikeFrac:.16,holdFrac:1,poseScale:1},{},'attack',weaponKey)??null});
          root.updateMatrixWorld(true);
          const record=global.ProceduralHandFrameDriver.poseHeld(hands,model,{THREE,speciesId,gender});
          if(record){
            root.updateMatrixWorld(true);
            const turns={};
            for(const side of ['left','right']){
              const node=handNode(side);
              if(node&&idleTurns[side])turns[side]=turnOf(node).multiply(idleTurns[side].invert()); // Change from the idle hand the statue parts are authored against.
            }
            const dual=global.HobunjiDualWieldWeaponVisuals?.syncNow?.(record);
            const planes=dual&&!dual.invisible&&dual.mainRoot.visible?[dual.mainMesh,dual.offMesh]:[stance.mesh.userData.toolPlane];
            for(const plane of planes)plane.updateWorldMatrix(true,false);
            grip={turns,weaponFaces:weaponCrop?planes.map(plane=>spriteQuad(THREE,plane,weaponCrop,fit)):[]};
          }
        }
      }
      for(const side of ['left','right']){
        handPositions[side]=pointFor(grip?handNode(side):hands?.group?.getObjectByName(side+'_hand_socket'));
        const foot=pointFor(legs?.group?.getObjectByName(side+'_foot'));
        // A temporary solver can still show its spherical fallback (center at contact radius).
        // The exported GLB is bottom-anchored, so standing soles belong on the shared floor.
        footPositions[side]=foot?{...foot,y:0}:null;
      }
      const frame={modelWidth:u.portraitModelWidth,modelHeight:u.portraitModelHeight,limbModelHeight:u.limbModelHeight,placementRatio:u.portraitVerticalPlacementRatio,
        handAttachX:u.handAttachX,handAttachY:u.handAttachY,speciesId:u.speciesId||speciesId,childHeadFactor:child?.headFactor||1,rigNeckAvailable:!!skin};
      let pantsPiece=null;
      const garment=pants?.mesh,art=garment?.material?.map?.image;
      if(art?.width){
        pants.update();garment.updateWorldMatrix(true,false);
        pantsPiece={canvas:art,face:faceData(THREE,garment,null,false,fit)};
      }
      return {frame,faces,fit,grip,pants:pantsPiece,bodyCenterY:(model.position.y+(u.portraitAssembly?.position.y||0))*floor.scale.y*fit,
        bodyScale:{x:floor.scale.x,y:floor.scale.y,z:floor.scale.z},handPositions,footPositions,
        worldScale:Number(state?.worldVisualScale)||1,handEffectiveScale:hands?.getDebug?.().effectiveScale||null,
        handAxes:scale.partScaleAxesFor?.(speciesId,gender,'hand'),footAxes:scale.partScaleAxesFor?.(speciesId,gender,'foot'),
        restStance:legs?.getRestStance?.()||null,
        legOffset:Number(u.hobunjiLegLengthPortraitOffsetY)||0,legLengthRatio:legs?.legLengthMultiplier??null,
        hasHands:!!hands,hasLegs:!!legs,source:skin?'PNGPlaneAvatar native skinned portrait':'PNGPlaneAvatar native rigid portrait'};
      };
      if(!pants)return capture();
      deferred=true;
      return pants.readyPromise.then(capture).finally(cleanup);
    }finally{if(!deferred)cleanup();}
  }
  global.HobunjiStatueNativeAvatar=Object.freeze({assemble,pieceGeometry,boundsFor,registerSpeciesParents,handRegistration,heroUnsupportedReason});
})(window);
