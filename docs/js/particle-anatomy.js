// Semantic VFX anchors over the existing solved avatar rig. No independent skeleton.
(function installAnatomy(global){
  'use strict';
  const IDS=Object.freeze(['head','eyes','mouth','chest','abdomen','leftShoulder','rightShoulder','leftElbow','rightElbow','leftHand','rightHand','leftHip','rightHip','leftKnee','rightKnee','leftFoot','rightFoot','weaponGrip','weaponTip','body','ground','surface']); // Public semantic IDs; no authored world coordinates.
  function create(root,options={}){
    const T=global.THREE;
    if(!root||!T)throw Error('Anatomical anchors need a live actor root and THREE.');
    const avatar=options.avatar||global.PNGPlaneAvatar?.resolveSkinnedPortraitRoot?.(root)||root;
    const canvas=avatar.userData?.sourceCanvas,rig=avatar.userData?.neckRig;
    const points=new Map(),providers=new Map(),surfacePixels=[]; // Only scan the authored alpha once, at binding time.
    const temp=new T.Vector3(),nodeCache=new Map(); // Resolve stable rig nodes once; only rebind when the hand rig generation changes.
    let cachedHands=null;
    let legRoot=options.legs?.group||global.ProceduralLegAnimation?.handleForGroup?.(root)?.group;
    if(!legRoot)root.traverse?.(node=>{if(!legRoot&&node.name?.endsWith('_procedural_feet'))legRoot=node;});
    const hands=()=>options.hands||options.handRoot?.userData?.proceduralHandRig||avatar.userData?.proceduralHandRig;
    const b=rig?.headBoundsPx,center=rig?.headCentroidPx||rig?.pivotPx;
    const plane=rig?.planeBoundsPx; // Real visible head and torso bounds, not guessed world height.
    if(canvas&&center){
      points.set('head',{x:center.x,y:center.y});
      if(b&&[b.left,b.right,b.top,b.bottom].every(Number.isFinite)){
        points.set('eyes',{x:(b.left+b.right)/2,y:b.top+(b.bottom-b.top)*.44});
        points.set('mouth',{x:(b.left+b.right)/2,y:b.top+(b.bottom-b.top)*.78});
        const bottom=Number(plane?.bottom);
        const torsoEnd=Number.isFinite(bottom)&&bottom>b.bottom?bottom:canvas.height*.82;
        points.set('chest',{x:center.x,y:b.bottom+(torsoEnd-b.bottom)*.28});
        points.set('abdomen',{x:center.x,y:b.bottom+(torsoEnd-b.bottom)*.72});
        points.set('body',{x:center.x,y:b.bottom+(torsoEnd-b.bottom)*.45});
      }
    }
    function nodeFor(id){
      if(id==='ground')return legRoot?.parent||root;
      const match=/^(left|right)(Hand|Hip|Knee|Foot)$/.exec(id);
      if(match){const [,side,part]=match;
        if(part==='Hand'){const current=hands();if(cachedHands!==current){nodeCache.delete('leftHand');nodeCache.delete('rightHand');cachedHands=current;}}
        const cached=nodeCache.get(id);if(cached?.parent)return cached;
        const found=part==='Hand'?cachedHands?.group?.getObjectByName?.(side+'_hand_socket'):legRoot?.getObjectByName?.(side+'_'+({Hip:'hip',Knee:'calf',Foot:'foot'}[part]));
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
      return pixelWorld(points.get(id),out);
    }
    function rotationFor(id,out){
      const node=nodeFor(id);
      if(node?.getWorldQuaternion)return node.getWorldQuaternion(out);
      if(points.has(id)||/Shoulder|Elbow/.test(id)){const frame=rig?.headScaleJoint&&['head','eyes','mouth'].includes(id)?rig.headScaleJoint:avatar;return frame.getWorldQuaternion(out);}
      return null;
    }
    function scaleFor(id,out){const n=nodeFor(id)||avatar;return n?.getWorldScale?.(out)||out.set(1,1,1);}
    function surface(random,out){
      if(!canvas)return null;
      if(!surfacePixels.length){
        try{const data=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
          for(let y=2;y<canvas.height-2;y+=4)for(let x=2;x<canvas.width-2;x+=4)if(data[(y*canvas.width+x)*4+3]>96)surfacePixels.push({x,y});
        }catch(_){return null;}
      }
      if(!surfacePixels.length)return null;
      return pixelWorld(surfacePixels[Math.min(surfacePixels.length-1,Math.floor(random()*surfacePixels.length))],out);
    }
    function provider(id){
      if(!IDS.includes(id))return null;
      if(!providers.has(id))providers.set(id,{getWorldPosition:out=>resolve(id==='surface'?'body':id,out),getWorldQuaternion:out=>rotationFor(id,out),getWorldScale:out=>scaleFor(id,out)});
      return providers.get(id);
    }
    function available(){return IDS.filter(id=>id==='surface'?!!canvas:!!resolve(id,temp));}
    return Object.freeze({root,avatar,resolve,provider,surface,available});
  }
  global.ParticleAnatomy=Object.freeze({IDS,create});
})(typeof window!=='undefined'?window:globalThis);
