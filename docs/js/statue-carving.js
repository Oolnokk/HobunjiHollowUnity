// Shared humanoid sculpture authoring and runtime. Freeze the gameplay rig once,
// then build the same parented furniture pieces in the editor, ruins and shrines.
(function(window){
'use strict';
const transform=(x=0,y=0,z=0,rx=0,ry=0,rz=0,sx=1,sy=1,sz=1)=>({x,y,z,rx,ry,rz,sx,sy,sz});
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
const num=(value,fallback=0)=>Number.isFinite(Number(value))?Number(value):fallback;
const transparentCanvas=(w,h)=>{const c=document.createElement('canvas');c.width=w;c.height=h;return c;};
function maskBounds(canvas){
  const ctx=canvas.getContext('2d',{willReadFrequently:true}),w=canvas.width,h=canvas.height;
  const pixels=ctx.getImageData(0,0,w,h).data;
  let left=w,top=h,right=-1,bottom=-1;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(pixels[(y*w+x)*4+3]>8){
    left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
  }
  return right<left?null:{x:left,y:top,w:right-left+1,h:bottom-top+1};
}
function portraitMaskStats(canvas){
  const pixels=canvas.getContext('2d',{willReadFrequently:true}).getImageData(0,0,canvas.width,canvas.height).data;
  let opaque=0,colored=0,ink=0;
  for(let i=0;i<pixels.length;i+=4){
    if(pixels[i+3]<=8)continue;
    opaque++;
    if(pixels[i]>18||pixels[i+1]>18||pixels[i+2]>18)colored++;
    else ink++;
  }
  return {opaque,colored,ink,coverage:opaque/(canvas.width*canvas.height)};
}
function assertPortraitMask(canvas,label,strict=true){
  const stats=portraitMaskStats(canvas);
  if(!stats.opaque || (strict&&stats.coverage>.96)){
    throw Error(label+' is blank or an opaque rectangle ('+
      Math.round(stats.coverage*100)+'% filled, '+stats.colored+' colored pixels). Check portrait assets.');
  }
  return stats;
}

function maskedPart(source,rectangle,remove=null){
  const out=transparentCanvas(rectangle.w,rectangle.h),ctx=out.getContext('2d');
  ctx.drawImage(source,rectangle.x,rectangle.y,rectangle.w,rectangle.h,0,0,rectangle.w,rectangle.h);
  if(remove){
    ctx.globalCompositeOperation='destination-out';
    ctx.drawImage(remove,-rectangle.x,-rectangle.y);
  }
  return out.toDataURL('image/png');
}
function splitFullPortrait(full,headGuide){
  const width=full.width,height=full.height;
  const original=full.getContext('2d',{willReadFrequently:true}).getImageData(0,0,width,height);
  const guide=headGuide.getContext('2d',{willReadFrequently:true}).getImageData(0,0,width,height).data;
  const body=transparentCanvas(width,height),head=transparentCanvas(width,height);
  const bodyPixels=new ImageData(new Uint8ClampedArray(original.data),width,height);
  const headPixels=new ImageData(new Uint8ClampedArray(original.data),width,height);
  // Split at the same alpha threshold as the rest of the portrait pipeline.
  // Fractional "destination-out" left transparent holes under antialiased
  // facial pixels; a disjoint mask retains *every* original composite pixel.
  let assignedHead=0,assignedBody=0;
  for(let i=0;i<original.data.length;i+=4){
    if(guide[i+3]>8 && original.data[i+3]>8){
      bodyPixels.data[i+3]=0;assignedHead++;
    }else{
      headPixels.data[i+3]=0;
      if(original.data[i+3]>8)assignedBody++;
    }
  }
  if(!assignedHead||!assignedBody)throw Error('NPC head mask cannot be separated into head and body');
  body.getContext('2d').putImageData(bodyPixels,0,0);
  head.getContext('2d').putImageData(headPixels,0,0);
  return {body,head};
}
function unionHeadBounds(front,rear){
  if(!front)return rear;
  if(!rear)return front;
  const x=Math.min(front.x,rear.x),y=Math.min(front.y,rear.y);
  const right=Math.max(front.x+front.w,rear.x+rear.w),bottom=Math.max(front.y+front.h,rear.y+rear.h);
  return {x,y,w:right-x,h:bottom-y};
}

function sprite(id,name,mask,backMask,finish,role,pose,parentId=null,overlayFrame=null,baseColor=null){
  return {id,name,kind:'statueSprite',parentPartId:parentId,statueMaskDataUrl:mask,statueBackMaskDataUrl:backMask,
    statueUniformFinish:true,statueKeepOutline:true,
    statueTextureMapping:'animal-cell-shading-global-brightness-overlay-v1',
    statueBaseColor:baseColor,statueOverlayFrame:overlayFrame,
    materialTexture:finish,materialRole:role,color:'#ffffff',surfaceOpacity:1,
    transform:pose,wonkiness:0,topScaleX:1,topScaleZ:1,bottomScaleX:1,bottomScaleZ:1};
}
function glb(id,name,path,finish,role,pose,parentId,baseColor=null){
  return {id,name,kind:'glb',parentPartId:parentId,modelPath:path,materialTexture:finish,
    statueUniformFinish:true,statueBaseColor:baseColor,
    materialRole:role,color:'#ffffff',surfaceOpacity:1,transform:pose};
}
function limbPaths(species){
  const hands=window.HobunjiHandModelProfiles,model=hands?.modelForSpecies?.(species);
  const cfg=window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar?.proceduralFeet;
  const foot=cfg?.species?.[species]?.glb;
  return {hand:model?.glb||'assets/models/hands/hand_feline.glb',foot:foot||'assets/models/feet/foot_feline.glb'};
}
function makeStaticParts(front,back,head,backHead,profile,pose,finish,role,weaponMasks,frame,baseColor,heroMode=false,snapshot=null,native=null){
  const w=front.width,h=front.height;
  const bounds=unionHeadBounds(maskBounds(head),maskBounds(backHead));
  if(!bounds)throw Error('The NPC head cannot be separated from its portrait');
  const full={x:0,y:0,w,h};
  const splitFront=splitFullPortrait(front,head),splitBack=splitFullPortrait(back,backHead);
  const bodyMask=maskedPart(splitFront.body,full),headMask=native?null:maskedPart(splitFront.head,bounds);
  const backBodyMask=maskedPart(splitBack.body,full),backHeadMask=native?null:maskedPart(splitBack.head,bounds);
  const nominalHeight=Math.max(.25,frame?.modelHeight||1),nominalWidth=Math.max(.25,frame?.modelWidth||1);
  const sizeMultiplier=snapshot?.fit??(.9/Math.max(nominalWidth,nominalHeight)); // Rig sampler fits the already-authored full-body X/Y axes once.
  const bodyWidth=snapshot?.body?.width??nominalWidth*sizeMultiplier;
  const bodyHeight=snapshot?.body?.height??nominalHeight*sizeMultiplier;
  const bodyCenterY=native?.bodyCenterY??snapshot?.body?.centerY??clamp(frame?.placementRatio??.5,.1,.9)*bodyHeight;
  if(pose.posteriorRelative&&pose.posteriorHandOrigin){ // Statues place x/y from the hand: undo the hip/spine-relative authoring (-0.205/0.132 is KurrayaInstrument's hold base).
    const origin=pose.posteriorHandOrigin;
    pose={...pose,x:num(origin.x)+num(pose.x)+.205,y:num(origin.y)+num(pose.y)*(num(origin.spine)||1)-.132};
  }
  const drop=clamp(num(pose.bodySink),0,25)*bodyHeight/100;
  const bodyYaw=clamp(num(pose.bodyYaw),-360,360);
  const p=[
    sprite('statue_body','Body and clothing',bodyMask,backBodyMask,finish,role,
      transform(0,bodyCenterY-drop,0,0,bodyYaw,0,bodyWidth,bodyHeight,.02),
      null,{width:w,height:h,x:0,y:0},baseColor),
    sprite('statue_head','Head, hair and face',headMask,backHeadMask,finish,role,
      transform(((bounds.x+bounds.w/2)/w-.5)*bodyWidth,
        (.5-(bounds.y+bounds.h/2)/h)*bodyHeight+(snapshot?.head?.offsetY||0),.015,0,-bodyYaw,0,
        bounds.w/w*(snapshot?nominalWidth*sizeMultiplier*snapshot.head.scale:bodyWidth),
        bounds.h/h*(snapshot?nominalHeight*sizeMultiplier*snapshot.head.scale:bodyHeight),.02),
      'statue_body',{width:w,height:h,x:bounds.x,y:bounds.y},baseColor)
  ];
  if(native){
    const api=window.HobunjiStatueNativeAvatar;
    const bodyPivot={x:0,y:bodyCenterY,z:0},bodyDims={x:bodyWidth,y:bodyHeight,z:.02};
    const headBounds=api.boundsFor(native.faces,splitFront.head,splitBack.head);
    const headPivot=headBounds.center,headDims=headBounds.dimensions;
    // Do not reconstruct the painted head around the center of its alpha rectangle.
    // Freeze the actual gameplay skin, using full-sized disjoint material masks.
    p[0].statueNativeFaces=api.pieceGeometry(native.faces,splitFront.body,splitBack.body,bodyPivot,bodyDims);
    p[1].statueMaskDataUrl=maskedPart(splitFront.head,full);
    p[1].statueBackMaskDataUrl=maskedPart(splitBack.head,full);
    p[1].statueOverlayFrame={width:w,height:h,x:0,y:0};
    p[1].transform=transform(headPivot.x,headPivot.y-bodyCenterY,headPivot.z,0,-bodyYaw,num(pose.headTiltDeg),headDims.x,headDims.y,headDims.z);
    p[1].statueNativeFaces=api.pieceGeometry(native.faces,splitFront.head,splitBack.head,headPivot,headDims);
  }
  const limb=limbPaths(frame?.speciesId||profile.fighter?.speciesId||profile.speciesId||'mao-ao');
  const handX=snapshot?.hands?.x??clamp(Math.abs(frame?.handAttachX||-.28)*sizeMultiplier,bodyWidth*.15,bodyWidth*.4);
  const handY=(snapshot?.hands?.y??(frame?.handAttachY??.35)*sizeMultiplier)-bodyCenterY;
  const handSize=snapshot?.hands?.height??clamp(bodyHeight*.13,.06,.17);
  const holderX=(native?.handPositions?.right?.x??-handX)+num(pose.x)*bodyWidth*.2; // Gameplay's right socket uses handAttachX (negative), not its absolute value.
  const holderY=(native?.handPositions?.right?native.handPositions.right.y-bodyCenterY:handY)+num(pose.y)*bodyHeight*.18-num(pose.handRise)*bodyHeight*.5;
  const holderZ=(native?.handPositions?.right?.z??.04)+num(pose.z)*bodyWidth*.18;
  const free=pose.rightHand?.enabled===true?pose.rightHand:null;
  const rightHand=glb('statue_right_hand','Right hand',snapshot?.hands?.modelPath||limb.hand,finish,role,
    transform(holderX,holderY,holderZ,
      num(free?.pitch,num(pose.pitch)),num(free?.yaw,num(pose.yaw,90)),num(free?.roll,num(pose.roll)),
      handSize,handSize,handSize),'statue_body',baseColor);
  const leftHand=glb('statue_left_hand','Left hand',snapshot?.hands?.modelPath||limb.hand,finish,role,
    transform(native?.handPositions?.left?.x??handX,native?.handPositions?.left?native.handPositions.left.y-bodyCenterY+num(pose.handRise)*bodyHeight:handY,native?.handPositions?.left?.z??.04,0,90,-12,handSize,handSize,handSize),'statue_body',baseColor);
  if(snapshot){
    for(const part of [rightHand,leftHand]){
      part.statuePartScaleAxes=snapshot.hands.axes; // Applies the authored GLB hand anatomy on the furniture part.
      part.statueRigAlignment='hand'; // Keep the source GLB's authored 0,0,0 grip/wrist pivot instead of centering its bounding box.
      part.statueRigBodyScale={x:snapshot.bodyScale.x,y:snapshot.bodyScale.y}; if(native)part.statueRigBodyScale={x:native.worldScale,y:native.worldScale}; // The live rig scales all limb models under the same floor-parent, not just the portrait.
    }
    rightHand.statueMirrorX=snapshot.hands.mirrorRight; // Source hand models are LEFT by default; gameplay mirrors the right.
    leftHand.statueMirrorX=!snapshot.hands.mirrorRight; // Author may choose a right-handed source GLB instead.
    rightHand.transform.ry+=180; // ProceduralHandAttachments' RIGHT_SHOULDER_AXIS_TWIST_DEG applied after the socket medial yaw.
  }
  if(!native||native.hasHands)p.push(rightHand,leftHand);
  const footConfig=window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar?.proceduralFeet || {};
  const footHeight=snapshot?.feet?.height??clamp(bodyHeight*num(footConfig.footHeightFraction,.11)*
    num(footConfig.sizeBalanceMultiplier,1),.06,.17);
  const footX=clamp(bodyWidth*num(footConfig.stanceWidthFraction,.16)*.5,.02,bodyWidth*.28);
  for(const side of ['left','right']){
    if(native&&!native.hasLegs)break; // No invented humanoid feet for a non-humanoid native rig.
    const saved=native?.footPositions?.[side]||snapshot?.feet?.positions?.[side];
    const x=saved?.x??(side==='left'?-footX:footX);
    const y=(saved?.y??footHeight*.5)-bodyCenterY+drop;
    const z=(saved?.z??0)+(native?.footPositions?.[side]?0:.03);
    const part=glb('statue_'+side+'_foot',side==='left'?'Left foot':'Right foot',limb.foot,finish,role,
      transform(x,y,z,0,0,0,footHeight,footHeight,footHeight),'statue_body',baseColor);
    if(snapshot){
      part.statuePartScaleAxes=snapshot.feet.axes; // Preserve Rig Coordinates' per-axis anatomy in the frozen GLB.
      part.statueRigAlignment='foot'; // Original source y-min contacts the ground; floor origin must survive import.
      part.statueRigBodyScale={x:snapshot.bodyScale.x,y:snapshot.bodyScale.y}; if(native)part.statueRigBodyScale={x:native.worldScale,y:native.worldScale}; // Match the same nonuniform floor-parent scale as the body/hand rig.
      part.statueMirrorX=side==='left'; // ProceduralLegAnimation builds mirrored left foot from the right-source GLB.
    }
    p.push(part);
  }
  for(let i=0;i<weaponMasks.length;i++){
    if(native&&!native.hasHands)throw Error('Native hand rig unavailable for '+native.frame.speciesId+'/'+(profile.fighter?.gender||'unknown')+'; check species registration diagnostics');
    const entry=weaponMasks[i];
    const defaultWeaponHeight=.37*entry.aspect;
    const weaponHeight=heroMode?Math.min(defaultWeaponHeight,bodyHeight*.9):defaultWeaponHeight;
    const weaponWidth=weaponHeight/entry.aspect; // Generated hero arms scale down towering weapon PNGs without stretching their art.
    const frameW=entry.width*bodyWidth/weaponWidth,frameH=entry.height*bodyHeight/weaponHeight;
    const cx=.5+holderX/bodyWidth,cy=.5-holderY/bodyHeight;
    const overlayFrame={
      width:frameW,height:frameH,
      x:frameW*cx-entry.width*.5,y:frameH*cy-entry.height*.5
    }; // Approximate world-projected shared grain when a weapon follows its rigged hand.
    p.push(sprite('statue_weapon_'+i,'Weapon '+(i+1)+' — '+entry.path.split('/').pop(),entry.mask,null,finish,role,
      transform(0,i?0:(entry.centerAtGrip?-weaponHeight*.35:-.22),i?.018:.015,i?0:num(pose.pitch),i?0:num(pose.yaw),
        i?0:num(pose.roll),weaponWidth,weaponHeight,.02),
      entry.offhand?'statue_left_hand':i?'statue_weapon_0':'statue_right_hand',overlayFrame,baseColor));
  }
  if(native?.grip)for(const hand of [rightHand,leftHand]){
    const turn=native.grip.turns[hand===rightHand?'right':'left'];
    if(!turn)continue;
    const THREE=window.THREE,euler=new THREE.Euler(hand.transform.rx*Math.PI/180,hand.transform.ry*Math.PI/180,hand.transform.rz*Math.PI/180);
    euler.setFromQuaternion(turn.clone().multiply(new THREE.Quaternion().setFromEuler(euler)));
    Object.assign(hand.transform,{rx:euler.x*180/Math.PI,ry:euler.y*180/Math.PI,rz:euler.z*180/Math.PI});
  }
  if(native?.grip?.weaponFaces.length){ // Swap the generic hand-held placement for the frozen stance quads.
    const api=window.HobunjiStatueNativeAvatar,entry=weaponMasks[0];
    for(let i=p.length-1;i>=0;i--)if(p[i].id.startsWith('statue_weapon_'))p.splice(i,1);
    native.grip.weaponFaces.forEach((face,i)=>p.push(nativePiece('statue_weapon_'+i,
      'Weapon '+(i+1)+' — '+entry.path.split('/').pop(),[face,face],entry.mask,null,finish,role,bodyCenterY,
      {width:entry.width,height:entry.height,x:0,y:0},baseColor,api)));
  }
  if(native?.pants){
    const api=window.HobunjiStatueNativeAvatar,{canvas,face}=native.pants;
    const rear={positions:face.positions,uvs:face.uvs,indices:[]};
    for(let i=0;i<face.indices.length;i+=3)rear.indices.push(face.indices[i],face.indices[i+2],face.indices[i+1]);
    const art=transparentCanvas(canvas.width,canvas.height);art.getContext('2d').drawImage(canvas,0,0);
    const url=art.toDataURL('image/png');
    p.push(nativePiece('statue_pants','Pants',[face,rear],url,url,finish,role,bodyCenterY,
      {width:canvas.width,height:canvas.height,x:0,y:0},baseColor,api,[art,art]));
  }
  return p;
}
// A body child whose geometry is already in statue space (metres from the floor).
function nativePiece(id,name,faces,mask,backMask,finish,role,bodyCenterY,overlayFrame,baseColor,api,cullBy=null){
  const points=faces.flatMap(face=>face.positions),min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  for(let i=0;i<points.length;i+=3)for(let k=0;k<3;k++){min[k]=Math.min(min[k],points[i+k]);max[k]=Math.max(max[k],points[i+k]);}
  const centre={x:(min[0]+max[0])/2,y:(min[1]+max[1])/2,z:(min[2]+max[2])/2};
  const size={x:Math.max(.001,max[0]-min[0]),y:Math.max(.001,max[1]-min[1]),z:Math.max(.001,max[2]-min[2])};
  const part=sprite(id,name,mask,backMask,finish,role,
    transform(centre.x,centre.y-bodyCenterY,centre.z,0,0,0,size.x,size.y,size.z),'statue_body',overlayFrame,baseColor);
  const copy=faces.map(face=>({positions:[...face.positions],uvs:face.uvs,indices:face.indices}));
  if(cullBy)part.statueNativeFaces=api.pieceGeometry(copy,cullBy[0],cullBy[1],centre,size); // Drops fully transparent garment cells.
  else{
    for(const face of copy)for(let i=0;i<face.positions.length;i+=3){
      face.positions[i]=(face.positions[i]-centre.x)/size.x;
      face.positions[i+1]=(face.positions[i+1]-centre.y)/size.y;
      face.positions[i+2]=(face.positions[i+2]-centre.z)/size.z;
    }
    part.statueNativeFaces=copy;
  }
  return part;
}

async function renderPortrait(npc,{assetBase='assets/',configBase='config/',prepareProfile=null,armorPrepared=false}={}){
  await window.NpcAvatarPreview.ensurePortraitCosmetics({assetBase,configBase});
  const armorData=!armorPrepared&&npc.metalArmorItems?.length
    ? (window.MetalArmorSystem?.decorateAvatarDataWithMetalArmor?.(npc,npc.metalArmorItems)||npc)
    : npc;
  const profile=window.NpcAvatarPreview.buildProfileFromNpcExport(armorData);
  if(!profile)throw Error('NPC appearance could not be rendered');
  prepareProfile?.(profile);
  const canvasSize=Number(window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar?.previewPortraitCanvasSize)||200;
  const front=transparentCanvas(canvasSize,canvasSize),head=transparentCanvas(canvasSize,canvasSize);
  const back=transparentCanvas(canvasSize,canvasSize),backHead=transparentCanvas(canvasSize,canvasSize),baseHead=transparentCanvas(canvasSize,canvasSize);
  const render=async (canvas,options,label)=>{
    if(!await window.NpcAvatarPreview.renderProfileToCanvas(canvas,profile,options))
      throw Error('Portrait renderer was unavailable for '+label);
  };
  await render(front,{forceEyesOpen:true,breathingComposer:null},'front');
  await render(head,{headCosmeticsOnly:true,forceEyesOpen:true,breathingComposer:null},'head and cosmetics');
  await render(baseHead,{onlyHeadSprite:true,forceEyesOpen:true,breathingComposer:null},'gameplay base head');
  await render(back,{portraitView:'behind',forceEyesOpen:true,breathingComposer:null},'behind');
  await render(backHead,{portraitView:'behind',onlyHeadSprite:true,forceEyesOpen:true,breathingComposer:null},'behind head alpha guide');

  assertPortraitMask(front,'Front portrait');
  assertPortraitMask(back,'Behind portrait');
  assertPortraitMask(head,'Head mask',false);
  return {front,back,head,backHead,baseHead,profile};
}
function weaponMask(image,path='weapon.png'){
  const original=transparentCanvas(image.naturalWidth||image.width,image.naturalHeight||image.height);
  original.getContext('2d').drawImage(image,0,0);
  const b=maskBounds(original);
  if(!b)throw Error('Weapon image is entirely transparent: '+path);
  const crop={left:b.x/original.width,right:(b.x+b.w)/original.width,top:b.y/original.height,bottom:(b.y+b.h)/original.height};
  return {path,mask:maskedPart(original,b),aspect:b.h/b.w,width:b.w,height:b.h,crop};
}
function freeze({THREE,npc,portrait,pose={},finish='carved_smooth.png',role='stone',weapons=[],baseColor='#b9b1a2',heroMode=false,stoneMode=null,assembled=null}){
  const {front,back,head,backHead,baseHead,profile}=portrait;
  const native=assembled||window.HobunjiStatueNativeAvatar.assemble({THREE,npc,profile,front,back,baseHead,requiresHands:weapons.length>0});
  const rig=native.frame;
  const sampledRig=window.HobunjiStatueRigSnapshot?.resolve?.({THREE,npc,profile,frame:rig,native});
  if(!sampledRig)throw Error('Shared Multi-Avatar rig snapshot could not be created');
  const fitRatio=native.fit/sampledRig.fit;
  const limbRatio=(Number(rig.limbModelHeight)||rig.modelHeight)/rig.modelHeight;
  sampledRig.hands.height*=fitRatio*limbRatio;sampledRig.feet.height*=fitRatio*limbRatio;
  if(native.handEffectiveScale>0)sampledRig.hands.height=(Number(rig.limbModelHeight)||rig.modelHeight)*native.fit*(Number(window.HobunjiHandModelProfiles?.data?.handHeightFraction)||.12)*native.handEffectiveScale;
  if(native.restStance){sampledRig.feet.restStance=native.restStance;sampledRig.feet.samplingWarning=null;}
  if(native.handAxes)sampledRig.hands.axes=native.handAxes;
  if(native.footAxes)sampledRig.feet.axes=native.footAxes;
  sampledRig.fit=native.fit;sampledRig.bodyScale.x=native.bodyScale.x;sampledRig.bodyScale.y=native.bodyScale.y;
  sampledRig.body.width=rig.modelWidth*native.bodyScale.x*native.fit;sampledRig.body.height=rig.modelHeight*native.bodyScale.y*native.fit;sampledRig.body.centerY=native.bodyCenterY;

  const parts=makeStaticParts(front,back,head,backHead,profile,pose,finish,role,weapons,rig,baseColor,heroMode,sampledRig,native);
  if(stoneMode==='ruin')for(const part of parts){part.statueStoneMode='ruin';part.statueBaseColor=null;part.materialFillMode='never';}
  return {parts,rig,sampledRig,native};
}
function disposeModel(model){
  if(!model||model.userData.statueDisposed)return;
  model.userData.statueDisposed=true;
  model.parent?.remove(model);
  const geometries=new Set(),materials=new Set(),textures=new Set();
  model.traverse(node=>{
    node.userData.glbDisposed=true;node.userData.statueFinishToken=null;
    if(node.geometry&&!node.userData.sharedShingle)geometries.add(node.geometry);
    for(const material of Array.isArray(node.material)?node.material:[node.material]){
      if(!material)continue;materials.add(material);
      if(material.map&&!material.map.userData?.furnitureShared&&!material.map.userData?.statueSharedTexture&&!material.map.userData?.sharedFurnitureTexture)textures.add(material.map);
    }
  });
  for(const geometry of geometries)geometry.dispose?.();
  for(const material of materials)material.dispose?.();
  for(const texture of textures)texture.dispose?.();
}
function buildModel(THREE,parts){
  const root=new THREE.Group(),byId=new Map();
  try{
    for(const part of parts){
      const mesh=window.ProceduralFurniture.buildPartMesh(part,0xffffff);
      mesh.userData.statuePieceId=part.id;root.add(mesh);byId.set(part.id,mesh);
    }
    for(const part of parts){
      const child=byId.get(part.id),parent=byId.get(part.parentPartId);
      if(child&&parent&&child!==parent)parent.add(child);
    }
    return root;
  }catch(error){disposeModel(root);throw error;}
}
async function waitForReady(model,isCanceled){
  const deadline=Date.now()+20000; // A bounded one-shot bake, not a per-frame statue update.
  for(;;){
    if(isCanceled?.())throw Error('Statue carving canceled');
    let pending=false,error=null;
    model.traverse(node=>{
      const d=node.userData||{};
      error ||= d.glbError||d.statueTextureError||null;
      if(d.furnitureGlbPart&&(!d.glbReady||!d.statueTextureReady))pending=true;
      if(d.statueFinishToken&&!d.statueTextureReady)pending=true;
    });
    if(error)throw Error(error);
    if(!pending)return;
    if(Date.now()>deadline)throw Error('Statue material/model assets did not finish loading');
    await new Promise(resolve=>setTimeout(resolve,40));
  }
}
async function create(npc,{THREE=window.THREE,pose={},weapons=[],stoneMode=null,prepareProfile=null,isCanceled=null,armorPrepared=false,weaponKey=null,finish,role,baseColor}={}){
  const portrait=await renderPortrait(npc,{prepareProfile,armorPrepared});
  if(isCanceled?.())throw Error('Statue carving canceled');
  const assembled=await window.HobunjiStatueNativeAvatar.assemble({THREE,npc,profile:portrait.profile,front:portrait.front,back:portrait.back,
    baseHead:portrait.baseHead,requiresHands:weapons.length>0,includePants:true,weaponKey,weaponCrop:weapons[0]?.crop||null});
  if(isCanceled?.())throw Error('Statue carving canceled');
  const frozen=freeze({THREE,npc,portrait,pose,weapons,heroMode:weapons.length>0,stoneMode,assembled,finish,role,baseColor}); // Omitted material options keep the carved-stone defaults.
  const model=buildModel(THREE,frozen.parts);
  model.userData.statueCarvingSource=frozen.native.source;
  model.userData.statueStoneMode=stoneMode||'cell-shaded';
  model.userData.statueBodyCenterY=frozen.native.bodyCenterY;
  try{await waitForReady(model,isCanceled);return {model,parts:frozen.parts,frame:frozen.rig,portrait,native:frozen.native};}
  catch(error){disposeModel(model);throw error;}
}
window.HobunjiStatueCarving=Object.freeze({renderPortrait,freeze,weaponMask,buildModel,disposeModel,create,portraitMaskStats});
})(window);
