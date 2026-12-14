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
    function pantsHandle(){return options.legs?.pants||global.PantsGarmentRenderer?.handleForAvatar?.(avatar)||global.PantsGarmentRenderer?.handleForAvatar?.(root)||global.ProceduralLegAnimation?.handleForGroup?.(findLegRoot())?.pants||null;}
    return Object.freeze({root,avatar,resolve,provider,surface,available,hasAnchor,surfaceNode,pantsHandle});
  }
  // Convert the opaque source artwork into one shallow closed shell. This
  // bounded grid is compiled only for an admitted portrait aura, never for
  // every NPC on spawn. Posed corners use the renderer's exact triangle tracker.
  function createPortraitAuraShell(T,avatar,garment=null){
    const api=global.PNGPlaneAvatar,source=garment?garment.mesh:avatar?.userData?.neckRig?.skinnedPlane,canvas=garment?garment.texture?.image:avatar?.userData?.sourceCanvas;
    const width=Number(canvas?.width),height=Number(canvas?.height),grid=garment?{}:source?.geometry?.userData,rows=garment?[0,1]:grid?.portraitGridRows;
    const modelHeight=Number(avatar?.userData?.portraitModelHeight);
    if(!source?.geometry||!rows?.length||!(width>0&&height>0&&modelHeight>0))return null;
    if(garment?!garment.makeAuraTracker:!source.isSkinnedMesh||!source.geometry.attributes.skinIndex||!api?.makePortraitAnchorTracker)return null;
    let pixels;try{pixels=canvas.getContext('2d').getImageData(0,0,width,height).data;}catch(_){return null;}
    const resolution=garment?28:36,cols=Math.max(1,Math.round(width/Math.max(width,height)*resolution)),lines=Math.max(1,Math.round(height/Math.max(width,height)*resolution));
    const mask=new Uint8Array(cols*lines),initialFlip=!garment&&!!api.getPortraitsFlipped?.();
    const u0=grid.portraitGridU0??0,u1=grid.portraitGridU1??1,v0=rows[0],v1=rows[rows.length-1];
    const minU=initialFlip?1-u1:u0,maxU=initialFlip?1-u0:u1;
    // Exact alpha coverage per cell; threshold rejects translucent fringe and
    // isolated noise while retaining slender opaque details.
    for(let y=0;y<lines;y++)for(let x=0;x<cols;x++){
      const x0=Math.floor(x*width/cols),x1=Math.min(width,Math.max(x0+1,Math.floor((x+1)*width/cols)));
      const y0=Math.floor(y*height/lines),y1=Math.min(height,Math.max(y0+1,Math.floor((y+1)*height/lines)));
      let opaque=0;for(let py=y0;py<y1;py++)for(let px=x0;px<x1;px++)if(pixels[(py*width+px)*4+3]>=96)opaque++;
      if(opaque/(Math.max(1,(x1-x0)*(y1-y0)))>=.30&&x/cols<maxU&&(x+1)/cols>minU&&y/lines<v1&&(y+1)/lines>v0)mask[y*cols+x]=1;
    }
    const points=[],indices=[],cornerMap=new Map(),boundary=new Map(); // Shared corner pairs produce one connected extrusion without internal cell walls.
    const has=(x,y)=>x>=0&&y>=0&&x<cols&&y<lines&&mask[y*cols+x]!==0;
    function corner(x,y){
      const key=y*(cols+1)+x;if(cornerMap.has(key))return cornerMap.get(key);
      const u=Math.max(minU,Math.min(maxU,x/cols)),v=Math.max(v0,Math.min(v1,y/lines));
      const id=points.length;points.push({u:initialFlip?1-u:u,v});cornerMap.set(key,id);return id;
    }
    function tri(a,b,c){indices.push(a,b,c);}
    function side(a,b){tri(a*2,b*2,b*2+1);tri(a*2,b*2+1,a*2+1);if(!boundary.has(a))boundary.set(a,[]);if(!boundary.has(b))boundary.set(b,[]);boundary.get(a).push(b);boundary.get(b).push(a);}
    let cells=0;
    for(let y=0;y<lines;y++)for(let x=0;x<cols;x++){
      if(!has(x,y))continue;cells++;
      const a=corner(x,y),b=corner(x+1,y),c=corner(x+1,y+1),d=corner(x,y+1);
      tri(a*2,d*2,c*2);tri(a*2,c*2,b*2);tri(a*2+1,c*2+1,d*2+1);tri(a*2+1,b*2+1,c*2+1);
      if(!has(x,y-1))side(a,b);if(!has(x+1,y))side(b,c);if(!has(x,y+1))side(c,d);if(!has(x-1,y))side(d,a);
    }
    if(!cells)return null;
    // Round staircase corners in UV space before skinning. The connected
    // boundary and hole topology stay intact; only sub-cell corner positions
    // change. Limit displacement to prevent narrow opaque regions collapsing.
    const original=points.map(p=>({...p}));
    for(let pass=0;pass<3;pass++){
      const next=points.map(p=>({...p}));
      for(const [id,neighbors] of boundary){
        if(neighbors.length!==2)continue;const a=points[neighbors[0]],b=points[neighbors[1]],p=points[id],o=original[id];
        const u=p.u*.5+(a.u+b.u)*.25,v=p.v*.5+(a.v+b.v)*.25;
        next[id].u=Math.max(u0,Math.min(u1,o.u+.46/cols,Math.max(o.u-.46/cols,u)));
        next[id].v=Math.max(v0,Math.min(v1,o.v+.46/lines,Math.max(o.v-.46/lines,v)));
      }
      for(let i=0;i<points.length;i++){points[i].u=next[i].u;points[i].v=next[i].v;}
    }
    const tracker=garment?garment.makeAuraTracker(points):api.makePortraitAnchorTracker(T,source,points,initialFlip);if(!tracker)return null;
    const geometry=new T.BufferGeometry(),positions=new T.Float32BufferAttribute(new Float32Array(points.length*6),3);
    positions.setUsage(T.DynamicDrawUsage);geometry.setAttribute('position',positions);geometry.setIndex(indices);
    geometry.userData.portraitAura={cells,corners:points.length,cols,rows:lines,smoothedBoundary:boundary.size}; // In-editor geometry diagnostics.
    const material=new T.MeshBasicMaterial(),mesh=new T.Mesh(geometry,material);
    mesh.name=garment?'pants_aura_proxy':'portrait_aura_proxy';mesh.userData.auraPortrait=true;mesh.userData.auraPants=!!garment;mesh.matrixAutoUpdate=false;
    const depth=modelHeight*.035; // Half-depth scales with the authored portrait rather than an arbitrary world-unit slab.
    const midpoint=new T.Vector3();let lastFlip=false,initialized=false,disposed=false,updates=0;
    function update(){
      if(disposed||garment?.disposed||!source.parent||!source.visible)return false;
      for(let n=source.parent;n;n=n.parent)if(n.visible===false)return false;
      avatar.updateWorldMatrix(true,false);avatar.updateMatrixWorld(true); // The renderer's live skeleton pose must be current.
      source.updateWorldMatrix(true,false);
      mesh.matrix.copy(source.matrixWorld);mesh.matrixWorldNeedsUpdate=true;mesh.updateMatrixWorld(true);
      const flip=!garment&&!!api.getPortraitsFlipped?.(),changed=tracker.update();
      if(!changed&&initialized&&flip===lastFlip)return true;
      // Winding follows the rendered flip, independently of the authored UVs.
      if(!initialized||flip!==lastFlip){const index=geometry.index;for(let i=0;i<indices.length;i+=3){index.setX(i,indices[i]);index.setX(i+1,indices[i+(flip?2:1)]);index.setX(i+2,indices[i+(flip?1:2)]);}index.needsUpdate=true;}
      for(let i=0;i<points.length;i++){
        const frame=tracker.frames[i];if(!frame?.valid)return false;
        const p=frame.origin,n=frame.normal;
        positions.setXYZ(i*2,p.x+n.x*depth,p.y+n.y*depth,p.z+n.z*depth);
        positions.setXYZ(i*2+1,p.x-n.x*depth,p.y-n.y*depth,p.z-n.z*depth);
      }
      positions.needsUpdate=true;geometry.computeVertexNormals();geometry.computeBoundingBox();
      if(!initialized)geometry.userData.portraitAura.restBounds=geometry.boundingBox.clone();
      geometry.boundingBox.getCenter(midpoint);lastFlip=flip;initialized=true;updates++;return true;
    }
    function dispose(){if(disposed)return;disposed=true;geometry.dispose();material.dispose();}
    return {mesh,canvas,source,garment,update,dispose,center(out){return out.copy(midpoint).applyMatrix4(mesh.matrixWorld);},stats:()=>({cells,corners:points.length,updates})};
  }
  global.ParticleAnatomy=Object.freeze({IDS,create,createPortraitAuraShell});
})(typeof window!=='undefined'?window:globalThis);
