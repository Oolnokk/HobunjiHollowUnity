// Semantic VFX anchors over the existing solved avatar rig. No independent skeleton.
(function installAnatomy(global){
  'use strict';
  const IDS=Object.freeze(['head','eyes','mouth','chest','abdomen','leftShoulder','rightShoulder','leftElbow','rightElbow','leftHand','rightHand','leftHip','rightHip','leftKnee','rightKnee','leftFoot','rightFoot','weaponGrip','weaponTip','body','ground','surface']); // Public semantic IDs; no authored world coordinates.
  const TORSO_FRACTIONS=Object.freeze({chest:.64,abdomen:.72,body:.45}); // Portrait landmarks that require alpha sampling.
  function create(root,options={}){
    const T=global.THREE;
    if(!root||!T)throw Error('Anatomical anchors need a live actor root and THREE.');
    const avatar=options.avatar||global.PNGPlaneAvatar?.resolveSkinnedPortraitRoot?.(root)||root;
    const canvas=avatar.userData?.sourceCanvas,rig=avatar.userData?.neckRig;
    const points=new Map(),providers=new Map(),surfacePixels=[]; // Share one alpha readback across torso and surface requests.
    const temp=new T.Vector3(),nodeCache=new Map(); // Cache live rig nodes; hand visuals rebind on rig or GLB replacement.
    let cachedHands=null;
    let legRoot=options.legs?.group; // Look up procedural feet only for leg and ground anchors.
    let legLookupAfter=0; // Missing or retired rigs retry at most twice per second; animals do not trigger per-particle subtree searches.
    function underRoot(node){for(let n=node;n;n=n.parent)if(n===root)return true;return false;}
    function findLegRoot(){if(legRoot&&(options.legs?.group===legRoot||underRoot(legRoot)))return legRoot;const now=Date.now();if(now<legLookupAfter)return null;legLookupAfter=now+500;legRoot=global.ProceduralLegAnimation?.handleForGroup?.(root)?.group||null;if(!legRoot)root.traverse?.(node=>{if(!legRoot&&node.name?.endsWith('_procedural_feet'))legRoot=node;});return legRoot;}
    const hands=()=>options.hands||options.handRoot?.userData?.proceduralHandRig||avatar.userData?.proceduralHandRig;
    const b=rig?.headBoundsPx,center=rig?.headCentroidPx||rig?.pivotPx;
    // Torso landmarks follow opaque pixels below the head, rather than canvas padding.
    let scanned=false;
    function collectPixels(){
      if(scanned||!canvas)return;scanned=true;
      try{const data=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
        for(let y=2;y<canvas.height-2;y+=4)for(let x=2;x<canvas.width-2;x+=4)if(data[(y*canvas.width+x)*4+3]>96)surfacePixels.push({x,y});
      }catch(_){/* Unreadable texture: retain available rig joints. */}
    }
    const hasHeadBounds=!!(canvas&&center&&b&&[b.left,b.right,b.top,b.bottom].every(Number.isFinite));
    if(canvas&&center)points.set('head',{x:center.x,y:center.y});
    if(hasHeadBounds){
      points.set('eyes',{x:(b.left+b.right)/2,y:b.top+(b.bottom-b.top)*.44});
      const mouth=global.HobunjiPortraitMouthPoints?.pixelFor?.(avatar.userData?.speciesId,avatar.userData?.gender,rig,canvas);
      points.set('mouth',mouth||{x:(b.left+b.right)/2,y:b.top+(b.bottom-b.top)*.78});
    }
    let torsoResolved=false; // Hands, feet and head landmarks need no torso alpha scan.
    function portraitPoint(id){
      if(hasHeadBounds&&!torsoResolved&&Object.hasOwn(TORSO_FRACTIONS,id)){
        torsoResolved=true;
        collectPixels();
        const torso=surfacePixels.filter(p=>p.y>b.bottom);
        if(torso.length){
          const bottom=torso[torso.length-1].y;
          for(const [name,fraction] of Object.entries(TORSO_FRACTIONS)){
            const y=b.bottom+(bottom-b.bottom)*fraction,row=torso.filter(p=>Math.abs(p.y-y)<=5);
            const x=row.length?row.reduce((n,p)=>n+p.x,0)/row.length:center.x;
            points.set(name,{x,y});
          }
        }
      }
      return points.get(id);
    }
    function nodeFor(id){
      if(id==='ground')return findLegRoot()?.parent||root;
      const match=/^(left|right)(Hand|Hip|Knee|Foot)$/.exec(id);
      if(match){const [,side,part]=match;
        if(part==='Hand'){
          const current=hands();if(cachedHands!==current){nodeCache.delete('leftHand');nodeCache.delete('rightHand');cachedHands=current;}
          const group=current?.group,cached=nodeCache.get(id); // The visual is downstream of the grip socket and handFromTool calibration.
          if(!group?.parent)return null;
          if(cached?.parent){for(let n=cached;n;n=n.parent)if(n===group)return cached;}
          const visual=group.getObjectByName?.(side+'_hand_visual'); // Rebind only after async fallback/GLB replacement or rig rebuild.
          if(visual)nodeCache.set(id,visual);else nodeCache.delete(id);
          return visual||null;
        }
        const cached=nodeCache.get(id);if(cached?.parent&&(options.legs?.group||underRoot(cached)))return cached;
        const found=findLegRoot()?.getObjectByName?.(side+'_'+({Hip:'hip',Knee:'calf',Foot:'foot'}[part]));
        if(found)nodeCache.set(id,found);return found;
      }
      if(id==='weaponGrip'||id==='weaponTip')return options.weaponAnchor?.(id)||null;
      return null;
    }
    function pixelWorld(pixel,out){
      if(!pixel)return null;
      const result=global.PNGPlaneAvatar?.resolveSkinnedPixelWorldPosition?.(avatar,pixel,out);
      return result?out.copy(result):null;
    }
    function resolve(id,out){
      const n=nodeFor(id);
      if(n?.getWorldPosition)return n.getWorldPosition(out);
      const m=/^(left|right)(Shoulder|Elbow)$/.exec(id);
      if(m){
        const hand=hands(),fn=m[2]==='Shoulder'?hand?.shoulderPositionLocal:hand?.elbowPositionLocal;
        if(fn&&hand.parent&&fn.call(hand,m[1],out)){hand.parent.localToWorld(out);return out;}
        return null;
      }
      return pixelWorld(portraitPoint(id),out);
    }
    function rotationFor(id,out){
      const node=nodeFor(id);
      if(node?.getWorldQuaternion)return node.getWorldQuaternion(out);
      if(portraitPoint(id)||/Shoulder|Elbow/.test(id)){const frame=rig?.headScaleJoint&&['head','eyes','mouth'].includes(id)?rig.headScaleJoint:avatar;return frame.getWorldQuaternion(out);}
      return null;
    }
    function scaleFor(id,out){const n=nodeFor(id)||avatar;return n?.getWorldScale?.(out)||out.set(1,1,1);}
    function surface(random,out){
      if(!canvas)return null;
      collectPixels();
      if(!surfacePixels.length)return null;
      return pixelWorld(surfacePixels[Math.min(surfacePixels.length-1,Math.floor(random()*surfacePixels.length))],out);
    }
    function provider(id){
      if(!IDS.includes(id))return null;
      if(!providers.has(id))providers.set(id,{getWorldPosition:out=>resolve(id==='surface'?'body':id,out),getWorldQuaternion:out=>rotationFor(id,out),getWorldScale:out=>scaleFor(id,out)});
      return providers.get(id);
    }
    function available(){return IDS.filter(id=>id==='surface'?!!canvas:!!resolve(id,temp));}
    // The garment is owned by the existing legs handle. Its neutral grid,
    // not its animated bounds or the visible face alpha, anchors cut placement.
    function pantsMesh(){
      const pants=options.legs?.pants||global.ProceduralLegAnimation?.handleForGroup?.(root)?.pants;
      return pants?.mesh?.parent?pants.mesh:(avatar.children||[]).find(n=>n.userData?.hobunjiPantsGarment)||null;
    }
    function cutFrame(mesh){
      const upper=options.handRoot||avatar,ud=upper.userData||{},height=Number(ud.portraitModelHeight)||1,width=Number(ud.portraitModelWidth)||height;
      const pants=pantsMesh(),frame=pants&&global.PantsGarmentRenderer?.statusCutFrame?.(pants);
      const posterior=Number(ud.neckRig?.spinePosteriorY??rig?.spinePosteriorY);
      const waistY=Number.isFinite(frame?.waistY)?frame.waistY:Number.isFinite(posterior)?.5-posterior/height:.85;
      const waistX=Number.isFinite(frame?.waistX)?frame.waistX:.5,aspect=width/height;
      if(mesh===pants&&!frame)return null;
      const lower=mesh===pants;
      return {key:[waistX,waistY,aspect,lower?frame.version:'upper'].join('|'),waistX,waistY,aspect,grid:lower?frame.grid:null,segments:lower?frame.segments:0};
    }
    function surfaceNode(id){
      if(id==='pants')return pantsMesh();
      if(id==='portrait')return options.portraitMeshes?.length?{traverse:fn=>{for(const mesh of options.portraitMeshes)if(mesh?.parent)fn(mesh);}}:rig?.skinnedPlane||null; // Do not paint equipment, pants, or unrelated descendants of a hostile root.
      if(/Hand$/.test(id))return nodeFor(id);
      if(/Foot$/.test(id))return nodeFor(id);
      return null;
    }
    return Object.freeze({root,avatar,resolve,provider,surface,available,surfaceNode,cutFrame});
  }
  global.ParticleAnatomy=Object.freeze({IDS,create});
})(typeof window!=='undefined'?window:globalThis);
