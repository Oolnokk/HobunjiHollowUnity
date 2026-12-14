// Semantic VFX anchors over the existing solved avatar rig. No independent skeleton.
(function installAnatomy(global){
  'use strict';
  const IDS=Object.freeze(['head','eyes','leftEye','rightEye','mouth','chest','abdomen','leftShoulder','rightShoulder','leftElbow','rightElbow','leftHand','rightHand','leftHip','rightHip','leftKnee','rightKnee','leftFoot','rightFoot','weaponGrip','weaponTip','body','ground','surface']); // Public semantic IDs; no authored world coordinates.
  const torsoCache=new WeakMap(); // Sample stable source-canvas rows once; mouth-only emitters never read pixels.
  const torsoFractions=[['chest',.64],['abdomen',.72],['body',.45]]; // Shared authored anatomical fractions.
  function create(root,options={}){
    const T=global.THREE;
    if(!root||!T)throw Error('Anatomical anchors need a live actor root and THREE.');
    const avatar=options.avatar||global.PNGPlaneAvatar?.resolveSkinnedPortraitRoot?.(root)||root;
    const canvas=avatar.userData?.sourceCanvas,rig=avatar.userData?.neckRig;
    const points=new Map(),providers=new Map(),surfacePixels=[]; // Only scan the authored alpha once, at binding time.
    const temp=new T.Vector3(),nodeCache=new Map(); // Resolve stable rig nodes once; only rebind when the hand rig generation changes.
    let cachedHands=null;
    let legRoot=options.legs?.group||global.ProceduralLegAnimation?.handleForGroup?.(root)?.group;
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
    if(canvas&&center){
      points.set('head',{x:center.x,y:center.y});
      if(b&&[b.left,b.right,b.top,b.bottom].every(Number.isFinite)){
        points.set('eyes',{x:(b.left+b.right)/2,y:b.top+(b.bottom-b.top)*.44});
        const mouth=global.HobunjiPortraitMouthPoints?.pixelFor?.(avatar.userData?.speciesId,avatar.userData?.gender,rig,canvas);
        points.set('mouth',mouth||{x:(b.left+b.right)/2,y:b.top+(b.bottom-b.top)*.78});

      }
    }
    let eyeRevision=-1; // Rebind only after authoring changes; skinned coordinates remain live.
    function ensureEyes(){const store=global.HobunjiPortraitEyePoints,rev=store?.revision?.()??0;if(eyeRevision===rev)return;eyeRevision=rev;const pair=store?.pixelsFor(avatar.userData?.speciesId,avatar.userData?.gender,rig,canvas);points.delete('leftEye');points.delete('rightEye');if(pair){const {left,right}=pair;if(left)points.set('leftEye',left);if(right)points.set('rightEye',right);if(left&&right)points.set('eyes',{x:(left.x+right.x)/2,y:(left.y+right.y)/2});else if(left||right)points.set('eyes',left||right);}}
    let torsoReady=false; // Lazily resolve only the requested torso landmarks, no per-pixel objects for gameplay.
    function ensureTorso(){
      if(torsoReady)return;torsoReady=true;
      if(!canvas||!center||!Number.isFinite(b?.bottom))return;
      const width=canvas.width,height=canvas.height,prior=torsoCache.get(canvas);
      let rows=prior;
      if(!rows||rows.width!==width||rows.height!==height){
        try{
          const data=canvas.getContext('2d').getImageData(0,0,width,height).data;
          const counts=new Uint32Array(height),sums=new Float64Array(height);
          for(let y=2;y<height-2;y+=4)for(let x=2;x<width-2;x+=4)if(data[(y*width+x)*4+3]>96){counts[y]++;sums[y]+=x;}
          rows={width,height,counts,sums};torsoCache.set(canvas,rows);
        }catch(_){return;}
      }
      let bottom=-1;for(let y=height-1;y>b.bottom;y--)if(rows.counts[y]){bottom=y;break;}
      if(bottom<0)return;
      for(const [id,fraction] of torsoFractions){
        const y=b.bottom+(bottom-b.bottom)*fraction;let count=0,sum=0;
        for(let r=Math.max(Math.floor(b.bottom)+1,Math.ceil(y-5),0);r<=Math.min(height-1,Math.floor(y+5));r++){count+=rows.counts[r];sum+=rows.sums[r];}
        points.set(id,{x:count?sum/count:center.x,y});
      }
    }
    function ensurePoint(id){if(id==='eyes'||id==='leftEye'||id==='rightEye')ensureEyes();if(id==='chest'||id==='abdomen'||id==='body')ensureTorso();}
    function nodeFor(id){
      if(id==='ground')return findLegRoot()?.parent||root;
      const match=/^(left|right)(Hand|Hip|Knee|Foot)$/.exec(id);
      if(match){const [,side,part]=match;
        if(part==='Hand'){const current=hands();if(cachedHands!==current){nodeCache.delete('leftHand');nodeCache.delete('rightHand');cachedHands=current;}}
        const cached=nodeCache.get(id);if(cached?.parent&&(options.legs?.group||underRoot(cached)))return cached;
        const found=part==='Hand'?cachedHands?.group?.getObjectByName?.(side+'_hand_socket'):findLegRoot()?.getObjectByName?.(side+'_'+({Hip:'hip',Knee:'calf',Foot:'foot'}[part]));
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
      ensurePoint(id);return pixelWorld(points.get(id),out);
    }
    function rotationFor(id,out){
      const node=nodeFor(id);
      if(node?.getWorldQuaternion)return node.getWorldQuaternion(out);
      ensurePoint(id);if(points.has(id)||/Shoulder|Elbow/.test(id)){const frame=rig?.headScaleJoint&&['head','eyes','leftEye','rightEye','mouth'].includes(id)?rig.headScaleJoint:avatar;return frame.getWorldQuaternion(out);}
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
    function hasAnchor(id){ensurePoint(id);if(points.has(id))return true;if(id==='surface')return !!canvas;const m=/^(left|right)(Shoulder|Elbow)$/.exec(id);if(m){const hand=hands();return !!(hand?.parent&&(m[2]==='Shoulder'?hand.shoulderPositionLocal:hand.elbowPositionLocal));}return !!nodeFor(id);}
    function available(){return IDS.filter(id=>id==='surface'?!!canvas:!!resolve(id,temp));}
    function surfaceNode(id){
      if(id==='portrait')return options.portraitMeshes?.length?{traverse:fn=>{for(const mesh of options.portraitMeshes)if(mesh?.parent)fn(mesh);}}:rig?.skinnedPlane||null; // Do not paint equipment, pants, or unrelated descendants of a hostile root.
      if(/Hand$/.test(id)){const side=id.startsWith('left')?'left':'right';return hands()?.group?.getObjectByName?.(side+'_hand_visual')||null;}
      if(/Foot$/.test(id))return nodeFor(id);
      return null;
    }
    return Object.freeze({root,avatar,resolve,provider,surface,available,hasAnchor,surfaceNode});
  }
  global.ParticleAnatomy=Object.freeze({IDS,create});
})(typeof window!=='undefined'?window:globalThis);
