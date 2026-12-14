// Hip-grip presentation: sample the authored chathead, then aim the existing painted neck.
(() => {
  'use strict';
  const anchors=new Map(), samples=new WeakMap(), sessions=new WeakMap(); // Species UVs, geometry-local interpolation, and per-rig pose ownership.
  const hipNodes=new WeakMap(); // Resolve live humanoid hips once per avatar root; no actor-roster traversal.
  let last=null;
  const metrics={active:0,pending:0,frames:0,lastMs:0,meanMs:0,peakMs:0}; // Pose-only CPU timing for mobile diagnostics.
  const now=()=>typeof performance!=='undefined'?performance.now():Date.now();
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  function frameBounds(w,h,frame){
    const x0=clamp(Math.floor(frame.x*w),0,w-1),x1=clamp(Math.ceil((frame.x+frame.width)*w),x0+1,w);
    const y0=clamp(Math.floor(frame.y*h),0,h-1),y1=clamp(Math.ceil((frame.y+frame.height)*h),y0+1,h);
    return {x0,x1,y0,y1};
  }
  function farthestPixel(data,w,h,frame){
    if(!data||!w||!h||!frame)return null;
    const {x0,x1,y0,y1}=frameBounds(w,h,frame);
    // Native animal art faces left: scan the chathead crop only, not tails or unrelated opaque pixels.
    for(let x=x0;x<x1;x++){let sum=0,n=0;for(let y=y0;y<y1;y++)if(data[(y*w+x)*4+3]>=128){sum+=y;n++;}
      if(n){const mean=sum/n;let best=-1,dist=Infinity;for(let y=y0;y<y1;y++)if(data[(y*w+x)*4+3]>=128&&Math.abs(y-mean)<dist){best=y;dist=Math.abs(y-mean);}return {u:(x+.5)/w,v:(best+.5)/h};}}
    return null;
  }
  function readMouthAnchor(ctx,w,h,frame){
    const {x0,x1,y0,y1}=frameBounds(w,h,frame),cw=x1-x0,ch=y1-y0; // Read only the chathead, not the entire body texture.
    const uv=farthestPixel(ctx.getImageData(x0,y0,cw,ch).data,cw,ch,{x:0,y:0,width:1,height:1});
    return uv?{u:(x0+uv.u*cw)/w,v:(y0+uv.v*ch)/h}:null;
  }
  function anchor(kind){
    const api=window.AnimalChatheadFrame;
    if(!api?.sourceCanvasForKind)return null;
    if(!anchors.has(kind)){
      anchors.set(kind,null); // One bounded asynchronous source read per species, never a per-frame GPU/canvas readback.
      Promise.resolve().then(()=>api.sourceCanvasForKind(kind,{frame:'idle'})).then(source=>{
        const w=source?.naturalWidth||source?.width,h=source?.naturalHeight||source?.height;
        const frame=api.frameForKind(kind)?.frame;
        if(!w||!h||!frame)return;
        let ctx=source.getContext?.('2d');
        if(!ctx){const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(source,0,0);}
        const uv=readMouthAnchor(ctx,w,h,frame);
        anchors.set(kind,uv);
      }).catch(error=>window.__farmLog?.('[hip grip pose] '+kind+': '+String(error?.message||error),'combat'));
    }
    return anchors.get(kind);
  }
  function triangleAt(geometry,u,v,mirror=false){
    const source=geometry?.attributes?.hobunjiRigSourceUv; // Warped portrait meshes retain original authored UVs.
    const uv=source||geometry?.attributes?.uv,idx=geometry?.index;
    if(!uv)return null;
    const n=idx?.count??uv.count,x=source?u:mirror?1-u:u,y=source?v:1-v;
    for(let k=0;k+2<n;k+=3){
      const a=idx?idx.getX(k):k,b=idx?idx.getX(k+1):k+1,c=idx?idx.getX(k+2):k+2;
      const ax=uv.getX(a),ay=uv.getY(a),bx=uv.getX(b),by=uv.getY(b),cx=uv.getX(c),cy=uv.getY(c);
      const den=(by-cy)*(ax-cx)+(cx-bx)*(ay-cy);if(Math.abs(den)<1e-12)continue;
      const wa=((by-cy)*(x-cx)+(cx-bx)*(y-cy))/den,wb=((cy-ay)*(x-cx)+(ax-cx)*(y-cy))/den,wc=1-wa-wb;
      if(Math.min(wa,wb,wc)>=-1e-6)return {indices:[a,b,c],weights:[wa,wb,wc]};
    }
    return null;
  }
  function sample(plane,uv,out,tmp,mirror=false){
    const geo=plane?.geometry,skin=plane?.applyBoneTransform||plane?.boneTransform;
    if(!geo?.attributes?.position||!skin||!plane.skeleton)return false;
    let pair=samples.get(geo); // Front/back can share geometry; independent entries avoid alternating cache misses.
    if(!pair){pair=[null,null];samples.set(geo,pair);}
    const slot=mirror?1:0;let cached=pair[slot];
    if(!cached||cached.u!==uv.u||cached.v!==uv.v){cached={u:uv.u,v:uv.v,triangle:triangleAt(geo,uv.u,uv.v,mirror)};pair[slot]=cached;}
    const tri=cached.triangle;if(!tri)return false;
    plane.updateWorldMatrix(true,true);plane.skeleton.update();out.set(0,0,0);
    for(let j=0;j<3;j++){const n=tri.indices[j];tmp.fromBufferAttribute(geo.attributes.position,n);skin.call(plane,n,tmp);out.addScaledVector(tmp,tri.weights[j]);}
    plane.localToWorld(out); // Affine transforms commute with barycentric interpolation; one world conversion rather than three.
    return Number.isFinite(out.x+out.y+out.z);
  }
  function findHipNodes(root,time=now()){
    if(!root?.getObjectByName)return null;
    let record=hipNodes.get(root);
    if(record?.hips&&record.hips[0].parent&&record.hips[1].parent)return record.hips;
    if(record&&!record.hips&&time<record.retryAt)return null; // Animals without these nodes must not scan their whole rig every frame.
    const left=root.getObjectByName('left_hip'),right=root.getObjectByName('right_hip');
    record={hips:left&&right?[left,right]:null,retryAt:time+1000};hipNodes.set(root,record);return record.hips;
  }
  function hipPoint(c,h,root,tile,out,first){
    const side=c._attachment.slot,angle=Number.isFinite(h.facing)?h.facing:Number(h.angle)||0;
    const sx=-Math.sin(angle),sz=Math.cos(angle);
    const hips=findHipNodes(root);
    if(hips){
        hips[0].getWorldPosition(first);hips[1].getWorldPosition(out);
        const diff=(first.x-out.x)*sx+(first.z-out.z)*sz;
        // Both slots always select different hip bones, including a side-on portrait.
        if((diff>=0?1:-1)===side)out.copy(first);
        return true;
    }
    // Quadrupeds without humanoid hip bones retain a grounded body-side anchor.
    const width=Number(h.visualModelWidth||h.def?.modelWidth)||.75;
    const centerY=Number(root?.position?.y);
    const groundY=Number.isFinite(centerY)?centerY:(Number(window.Combat?.deps?.worldSurfaceY?.(h.x,h.y))||0)+(Number(h.groundLift??h.halfHeight)||.4); // No terrain query when the host rig supplies its height.
    out.set(h.x/tile+sx*side*width*.27,groundY,h.y/tile+sz*side*width*.27);
    return true;
  }
  function release(c){const s=sessions.get(c);if(!s)return;s.session.release({restoreUnaffectedProperties:true});sessions.delete(c);}
  function acquire(c,rig,plane){
    let s=sessions.get(c);if(s?.rig===rig&&s.plane===plane&&s.session.owns())return s;
    release(c);
    const nodes=[rig.frontHeadBone,rig.frontYawBone,rig.frontCombinedBone,rig.backHeadBone,rig.backYawBone,rig.backCombinedBone];
    if(nodes.some(n=>!n?.position||!n.parent))return null;
    const session=window.ActorRigCompositor?.createAbsoluteSession?.('hip-grip-neck');
    if(!session)return null;
    for(const n of nodes)if(!session.capture(n,['position'])){session.release();return null;}
    const vec=()=>plane.position.clone().set(0,0,0);
    s={rig,plane,session,nodes,bases:nodes.map(n=>n.position.clone()),target:vec(),mouth:vec(),tmp:vec(),local:vec(),delta:vec(),worldEnd:vec()};
    sessions.set(c,s);return s;
  }
  function pin(c,area,player,playerRoot,report){
    const a=c._attachment;
    if(a?.id!=='hipGrip'||a.stage!=='attached'||c.health<=0)return;
    const actorArea=window.ActorRegistry?.areaOf?.(c)||c.areaId||c.area;
    if(actorArea&&actorArea!==area){release(c);return;}
    const av=c.avatarRef,rig=av?.headRig,plane=av?.frontPlane;
    if(!rig||!plane?.position||!av?.group||!av.group.parent){release(c);return;}
    const uv=anchor(c.creatureKey);if(!uv)return;
    const s=acquire(c,rig,plane);if(!s)return;
    const h=a.host,root=h===player?playerRoot:h.avatarRef?.group||h.root||h.mesh,tile=Number(window.Combat?.deps?.TILE)||64;
    hipPoint(c,h,root,tile,s.target,s.tmp);
    // Restore the captured bind-space offsets before every solve; never accumulate stretch.
    s.nodes.forEach((n,j)=>n.position.copy(s.bases[j]));
    if(!s.session.stamp())return;
    const pivot=s.bases[0],params=plane.geometry?.parameters||{};
    const w=Number(params.width)||Number(c.visualModelWidth||c.def?.modelWidth)||1,hh=Number(params.height)||w*.6;
    plane.updateWorldMatrix(true,true);
    s.local.copy(s.target);plane.worldToLocal(s.local);s.local.sub(pivot);
    const restX=(uv.u-.5)*w-pivot.x,restY=(.5-uv.v)*hh-pivot.y;
    const yaw=Math.atan2(s.local.z,-s.local.x)*180/Math.PI;
    const pitch=(Math.atan2(s.local.y,-Math.hypot(s.local.x,s.local.z))-Math.atan2(restY,restX))*180/Math.PI;
    av.setHeadRotation?.(((pitch+540)%360)-180);
    av.updateHeadYaw?.(yaw,1);
    if(!sample(plane,uv,s.mouth,s.tmp))return;
    // The actual skinned mouth is the end effector. Translate both mirrored sets of head
    // bones toward the hip, preserving all body transforms and authored pitch/yaw weights.
    s.delta.copy(s.target).sub(s.mouth);
    const maxStretch=Math.max(.1,w*.45),distance=s.delta.length();
    if(distance>maxStretch)s.delta.multiplyScalar(maxStretch/distance);
    s.worldEnd.copy(s.mouth).add(s.delta);
    for(let j=0;j<s.nodes.length;j++){
      const node=s.nodes[j];node.parent.updateWorldMatrix(true,false);
      s.local.copy(s.worldEnd);node.parent.worldToLocal(s.local);
      s.tmp.copy(s.mouth);node.parent.worldToLocal(s.tmp);
      node.position.copy(s.bases[j]).add(s.local.sub(s.tmp));
    }
    if(!s.session.stamp())return;
    if(report&&sample(plane,uv,s.mouth,s.tmp)){
      const residual=s.mouth.distanceTo(s.target); // Measured in world tiles after the constrained solve.
      const backResidual=sample(av.backPlane,uv,s.mouth,s.tmp,true)?s.mouth.distanceTo(s.target):null;
      last={actor:c.id||c.creatureKey,host:h.id||h.creatureKey||'player',slot:a.slot,uv:{...uv},residual,backResidual,limited:distance>maxStretch,at:now()};
    }
    return true;
  }
  function pinVisuals(area,player,root){
    let started=null,active=0,pending=0; // Only visit registered grips; idle frames allocate no timing samples.
    window.HipGrip?.forEachRider(c=>{
      if(c._attachment?.stage!=='attached'||c.health<=0)return;
      const actorArea=window.ActorRegistry?.areaOf?.(c)||c.areaId||c.area;
      if(actorArea&&actorArea!==area){release(c);return;}
      if(started===null)started=now();
      if(pin(c,area,player,root,!last||started-last.at>=250))active++;else pending++;
    });
    metrics.active=active;metrics.pending=pending;
    if(started!==null){
      metrics.lastMs=now()-started;metrics.frames++;
      metrics.meanMs+= (metrics.lastMs-metrics.meanMs)/metrics.frames;
      metrics.peakMs=Math.max(metrics.peakMs,metrics.lastMs);
    }else metrics.lastMs=0;
  }
  window.HipGripPose=Object.freeze({pinVisuals,release,farthestPixel,triangleAt,readMouthAnchor,findHipNodes,sampleMouth:sample,snapshot:()=>({...last,...metrics})});
})();
