/* Shared pure authoring geometry; no runtime generation. */
window.HobunjiHairScaleCore=(function hairCore(){
  'use strict';
  const LIMIT=1500, rad=Math.PI/180; // Limits editor meshes and converts authored degrees.
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const add=(a,b)=>a.map((v,i)=>v+b[i]), mul=(a,s)=>a.map(v=>v*s);
  const wrap=a=>((a+180)%360+360)%360-180;
  const slots={hairFront:1,hairBack:-1,hairSide:1,hairSideL:-1}; // Match the portrait compositor's front-view ordering.
  const MASK_SIZE=128; // Fixed normalized head-alpha grid, shared by project masks and paint tools.
  const facesFor=slot=>slot==='hairFront'?[1]:slot==='hairBack'?[-1]:[1,-1];
  const faceFor=(slot,lock)=>facesFor(slot).includes(lock.face)?lock.face:slots[slot];
  const defaults={seed:42,xMin:-.45,xMax:.45,yMin:.15,yMax:.48,spacing:.16,width:.25,length:.36,lift:30,flow:0,jitter:.15,offset:.015};
  function rng(seed){let s=seed>>>0;return()=>{s=(Math.imul(1664525,s)+1013904223)>>>0;return s/4294967296;};}
  function choose(palette,r){const total=palette.reduce((s,p)=>s+p.weight,0);if(!(total>0))throw Error('Enable at least one sprite weight.');let n=r()*total;for(const p of palette){n-=p.weight;if(n<0)return p.id;}return palette.filter(p=>p.weight>0).at(-1).id;}
  function basis(head,lock,slot='hairFront'){
    const sign=faceFor(slot,lock),angle=lock.flow*rad; // Flat XY head, +Z is the front face.
    const root=[head.center[0]+lock.x*head.width,head.center[1]+lock.y*head.height,head.center[2]+sign*lock.offset];
    const tangent=[Math.sin(angle),-Math.cos(angle),0],right=[Math.cos(angle),Math.sin(angle),0];
    const direction=add(mul(tangent,Math.cos(lock.lift*rad)),[0,0,sign*Math.sin(lock.lift*rad)]);
    return {root,right,direction};
  }
  // Group shear is shared by all member quads; sign follows the mirrored twin, not the artwork flip.
  function groupSkews(project){return new Map((project.groups||[]).map(g=>[g.id,g.settings?.quadSkewX??0]));}
  const shellDefaults={inflation:0,bulgeProfile:1,meshResolution:16,baseCut:1,curveSideMid:0,curveSideTip:0,curveDepthMid:0,curveDepthTip:0,pointiness:0,outlineProtect:0}; // Legacy groups stay flat.
  function groupShapes(project){return new Map((project.groups||[]).map(g=>[g.id,{...shellDefaults,...g.settings}]));}
  // Signed top-minus-bottom differences, in the same units as the base controls.
  const gradientRanges={length:[.01,5],width:[.01,5],lift:[-75,85],flow:[-180,180],quadSkewX:[-1,1],inflation:[0,3],bulgeProfile:[.4,3],meshResolution:[8,32],baseCut:[0,1],curveSideMid:[-1,1],curveSideTip:[-1,1],curveDepthMid:[-1,1],curveDepthTip:[-1,1],pointiness:[-1,1],outlineProtect:[0,1],offset:[0,3],x:[-2,2],y:[-2,2],rootU:[0,1],rootV:[0,1],jitter:[0,.9]};
  function heightWeight(y,min,max){return max-min>1e-8?clamp((y-min)/(max-min),0,1)-.5:0;}
  function groupContexts(project){
    const contexts=new Map((project.groups||[]).map(g=>[g.id,{shape:{...shellDefaults,...g.settings},gradients:g.gradients||{},min:Infinity,max:-Infinity}]));
    for(const lock of project.locks){const ctx=contexts.get(lock.group);if(ctx){ctx.min=Math.min(ctx.min,lock.y);ctx.max=Math.max(ctx.max,lock.y);}}
    return contexts;
  }
  function effectiveGeometry(head,lock,sprite,ctx){
    const shape=ctx?.shape;if(!ctx||!Object.values(ctx.gradients).some(v=>v!==0))return {lock,shape};
    const t=heightWeight(lock.y,ctx.min,ctx.max),result={...lock},resolved={...shape};
    for(const [key,slope] of Object.entries(ctx.gradients)){
      if(!slope||key==='jitter')continue;
      if(key==='baseWrap')continue; // Retired flattening setting from old saves.
      const [lo,hi]=gradientRanges[key],delta=t*slope;
      if(key==='flow'){result.flow=wrap(lock.flow+delta*(lock.twin?-1:1));continue;}
      if(key==='x'){
        const reflect=-2*head.center[0]/head.width,canonical=lock.twin?reflect-lock.x:lock.x;
        const lower=Math.max(lo,reflect-hi),upper=Math.min(hi,reflect-lo);
        const v=lower<=upper?clamp(canonical+delta,lower,upper):clamp(canonical+delta,lo,hi);
        result.x=lock.twin?reflect-v:v;continue;
      }
      if(key==='quadSkewX'||Object.hasOwn(shellDefaults,key)){
        let v=clamp((shape[key]??0)+delta,lo,hi);
        // Keep the number of cached topology variants bounded for resolution gradients.
        if(key==='meshResolution')v=clamp(shape[key]+Math.round(delta/4)*4,lo,hi);
        resolved[key]=v;continue;
      }
      result[key]=clamp((lock[key]??sprite[key]??0)+delta,lo,hi);
    }
    return {lock:result,shape:resolved};
  }
  function jitterAtHeight(settings,gradient,y,min,max){
    return gradient?{...settings,jitter:clamp(settings.jitter+gradient*heightWeight(y,min,max),0,.9)}:settings;
  }
  function lockTransform(head,lock,sprite,slot,quadSkewX=0){
    const {root,right,direction}=basis(head,lock,slot),rootU=lock.rootU??sprite.rootU,rootV=lock.rootV??sprite.rootV;
    const width=lock.width*head.width*(lock.flip?-1:1),length=lock.length*head.width;
    const shear=quadSkewX*(lock.twin?-1:1);
    const normal=[right[1]*direction[2]-right[2]*direction[1],right[2]*direction[0]-right[0]*direction[2],right[0]*direction[1]-right[1]*direction[0]];
    return (u,v,depth=0)=>{
      const y=(v-rootV)*length,x=(u-rootU)*width+y*shear;
      return [root[0]+right[0]*x+direction[0]*y+normal[0]*depth,root[1]+right[1]*x+direction[1]*y+normal[1]*depth,root[2]+right[2]*x+direction[2]*y+normal[2]*depth];
    };
  }
  function corners(head,lock,sprite,slot,quadSkewX=0){
    const transform=lockTransform(head,lock,sprite,slot,quadSkewX);
    return [[0,0],[1,0],[1,1],[0,1]].map(([u,v])=>transform(u,v));
  }
  const deformationKeys=['curveSideMid','curveSideTip','curveDepthMid','curveDepthTip','pointiness','outlineProtect'];
  function needsShell(shape){return !!shape&&(shape.inflation>0||deformationKeys.some(key=>!!shape[key]));}
  function shellFor(lock,shape,getShell){
    const source=needsShell(shape)&&getShell?getShell(lock.sprite,shape.meshResolution):null;
    return source&&shape.inflation>0&&shape.baseCut>0?window.HobunjiHairShell.cut(source,shape.baseCut):source;
  }
  // A cubic centerline spline through base=0, midpoint and tip, with a fixed base tangent.
  function curveAt(t,mid=0,tip=0){return t*t*((2*tip-8*mid)*t+8*mid-tip);}
  function shellDepth(shell,lock,head,shape,d,side){
    return d>0&&shell.maxDistance>0?side*head.width*Math.min(lock.width,lock.length)*shape.inflation*shell.maxDistance*Math.pow(d/shell.maxDistance,shape.bulgeProfile):0;
  }
  function shellTransform(head,lock,sprite,slot,shape,shell){
    const free=lockTransform(head,lock,sprite,slot,shape?.quadSkewX??0);
    if(!shell)return free;
    const {root,right}=basis(head,lock,slot),face=faceFor(slot,lock),angle=lock.flow*rad;
    const tangent=[Math.sin(angle),-Math.cos(angle),0],length=lock.length*head.width;
    const width=lock.width*head.width*(lock.flip?-1:1),shear=(shape?.quadSkewX??0)*(lock.twin?-1:1);
    const lift=clamp(lock.lift,5,85)*rad,clearance=Math.max(1e-5,head.width*.0005);
    const rootV=lock.rootV??sprite.rootV,rootShift=(sprite.rootV-rootV)*length;
    const capped=shell.cutV!=null,start=capped?shell.cutV:rootV,span=Math.max(1e-6,shell.maxV-start);
    const hasCurve=!!(shape.curveSideMid||shape.curveSideTip||shape.curveDepthMid||shape.curveDepthTip);
    const pointiness=shape.pointiness??0,twin=lock.twin?-1:1;
    return (u,v,depth=0,center=u)=>{
      const t=clamp((v-start)/span,0,1),taper=1-.95*pointiness*t*t;
      const localU=center+(u-center)*taper,d=depth*taper;
      const side=hasCurve?curveAt(t,shape.curveSideMid,shape.curveSideTip)*length*twin:0;
      const outward=hasCurve?curveAt(t,shape.curveDepthMid,shape.curveDepthTip)*length:0;
      let p;
      if(!capped){p=free(localU,v,d);p[2]+=face*outward;}
      else {
        const axial=(v-shell.cutV)*length,x=(localU-(lock.rootU??sprite.rootU))*width+axial*shear;
        const y=rootShift+axial*Math.cos(lift)+face*d;
        // Keep the cap fixed and the entire curved body on the outward side of the head.
        const reach=Math.max(axial*.01,axial*Math.sin(lift)+lock.offset*t+outward);
        p=[root[0]+right[0]*x+tangent[0]*y,root[1]+right[1]*x+tangent[1]*y,face*(clearance+reach)];
      }
      p[0]+=right[0]*side;p[1]+=right[1]*side;return p;
    };
  }
  function lockOutline(head,lock,sprite,slot,shape,getShell){
    const resolved=shape?{...shellDefaults,...shape}:shape;
    const shell=shellFor(lock,resolved,getShell),transform=shellTransform(head,lock,sprite,slot,resolved,shell);
    if(shell){
      const centers=resolved.pointiness?window.HobunjiHairShell.centers(shell):null;
      return shell.seam.flatMap(i=>{const [u,v,d,side]=shell.vertices[i];return transform(u,v,shellDepth(shell,lock,head,resolved,d,side),centers?.[i]??u);});
    }
    const pts=corners(head,lock,sprite,slot,shape?.quadSkewX??0);
    return [0,1,1,2,2,3,3,0].flatMap(i=>pts[i]);
  }
  function surfaceCoordinates(head,point){return {x:clamp((point[0]-head.center[0])/head.width,-2,2),y:clamp((point[1]-head.center[1])/head.height,-2,2)};}
  function makeLock(settings,palette,r,x,y){const j=settings.jitter;return {sprite:choose(palette,r),x:clamp(x,-2,2),y:clamp(y,-2,2),width:clamp(settings.width*(1+(r()*2-1)*j),.01,5),length:clamp(settings.length*(1+(r()*2-1)*j),.01,5),lift:clamp(settings.lift+(r()*2-1)*j*35,-75,85),flow:wrap(settings.flow+(r()*2-1)*j*65),offset:settings.offset,flip:false};}
  function generate(head,settings,palette){
    const r=rng(settings.seed),out=[]; // Staggered flat patch rows; coordinates are fractions of the measured head bounds.
    const dx=settings.xMax-settings.xMin,dy=settings.yMax-settings.yMin;
    if(dx<0||dy<0)throw Error('Patch minimum must not exceed maximum.');
    const cols=Math.max(1,Math.ceil(dx/settings.spacing)),rows=Math.max(1,Math.ceil(dy*head.height/head.width/settings.spacing));
    if(cols*rows>LIMIT)throw Error('Patch exceeds '+LIMIT+' locks. Increase spacing.');
    for(let row=0;row<rows;row++)for(let col=0;col<cols;col++){
      const x=settings.xMin+dx*(col+.25+(row%2)*.5+(r()-.5)*settings.jitter*.5)/cols;
      const y=settings.yMin+dy*(row+.5+(r()-.5)*settings.jitter*.5)/rows;
      out.push(makeLock(settings,palette,r,clamp(x,settings.xMin,settings.xMax),clamp(y,settings.yMin,settings.yMax)));
    }return out;
  }
  function emptyMask(){return '0'.repeat(MASK_SIZE*MASK_SIZE);}
  function decodeMask(mask){return Uint8Array.from(mask||emptyMask(),c=>c==='1'?1:0);}
  function encodeMask(mask){return Array.from(mask,v=>v?'1':'0').join('');}
  function paintMask(mask,opaque,from,to,radius,aspect,mirror,erase){
    // X/Y in grid cells; brush radius is a fraction of head width.
    const n=MASK_SIZE,rx=Math.max(.5,radius*n),ry=Math.max(.5,rx/aspect);
    const distance=Math.hypot((to.x-from.x)/rx,(to.y-from.y)/ry),steps=Math.max(1,Math.ceil(distance*2));
    function dab(x,y){for(let iy=Math.max(0,Math.floor(y-ry));iy<=Math.min(n-1,Math.ceil(y+ry));iy++)for(let ix=Math.max(0,Math.floor(x-rx));ix<=Math.min(n-1,Math.ceil(x+rx));ix++){
      if(((ix+.5-x)/rx)**2+((iy+.5-y)/ry)**2>1)continue;
      const index=iy*n+ix,opposite=iy*n+n-1-ix,value=erase?0:1;
      if(opaque[index])mask[index]=value;
      if(mirror&&opaque[opposite])mask[opposite]=value;
    }}
    for(let step=0;step<=steps;step++){const t=step/steps;dab(from.x+(to.x-from.x)*t,from.y+(to.y-from.y)*t);}
    return mask;
  }
  function generatePainted(head,fit,settings,palette,slot,masks,opaque,settingsAt=null){
    const r=rng(settings.seed),out=[],n=MASK_SIZE;
    // Bin covered pixels by world-space spacing; choose one pixel per populated cell.
    // This guarantees even tiny or disconnected painted regions get a root.
    for(const face of facesFor(slot)){
      const mask=decodeMask(masks?.[face]),alpha=opaque?.[face];if(!alpha)continue;
      const step=settings.spacing*head.width,bins=new Map();
      for(let y=0;y<n;y++)for(let x=0;x<n;x++){
        const i=y*n+x;if(!mask[i]||!alpha[i])continue;
        const wx=((x+.5)/n-.5)*fit.width,wy=(.5-(y+.5)/n)*fit.height;
        const key=Math.floor(wx/step)+':'+Math.floor(wy/step);let bin=bins.get(key);
        if(!bin)bins.set(key,bin=[]);bin.push([wx,wy]);
      }
      if(out.length+bins.size>LIMIT)throw Error('Painted patch exceeds '+LIMIT+' locks. Increase spacing.');
      for(const bin of bins.values()){
        const [wx,wy]=bin[Math.floor(r()*bin.length)],x=(wx-head.center[0])/head.width,y=(wy-head.center[1])/head.height;
        if(Math.abs(x)>2||Math.abs(y)>2)throw Error('Head fit is too far from the painted patch. Reset the head fit.');
        out.push({...makeLock(settingsAt?settingsAt(y):settings,palette,r,x,y),face});
      }
    }
    return out;
  }
  // Stamps are authored groups, not runtime generators. Mirror in native head-local X,
  // reflect flow and flip the artwork while keeping root anchors and depth intact.
  function mirrorLock(lock,head){return {...lock,x:-lock.x-2*head.center[0]/head.width,flow:wrap(-lock.flow),flip:!lock.flip,twin:!lock.twin};}
  function rootOnHead(lock,head,fit,opaque){
    const n=MASK_SIZE,wx=head.center[0]+lock.x*head.width,wy=head.center[1]+lock.y*head.height;
    const x=Math.floor((wx/fit.width+.5)*n),y=Math.floor((.5-wy/fit.height)*n);
    return x>=0&&x<n&&y>=0&&y<n&&!!opaque?.[lock.face]?.[y*n+x];
  }
  function makeStamp({head,fit,settings,palette,slot,face,x,y,source='weighted',ids=[],template=[],spacing=.08,symmetric=false,seed,group,opaque}){
    if(!facesFor(slot).includes(face))throw Error('Face is not available for this slot.');
    const r=rng(seed),primary=[];
    if(source==='template'){
      if(!template.length)throw Error('Capture a selection before stamping.');
      const cx=template.reduce((a,l)=>a+l.x,0)/template.length,cy=template.reduce((a,l)=>a+l.y,0)/template.length;
      for(const l of template){if(!palette.some(s=>s.id===l.sprite))throw Error('Stamp template references a removed sprite.');primary.push({...l,x:x+l.x-cx,y:y+l.y-cy,face,group,twin:false});}
    }else if(source==='checked'){
      const chosen=palette.filter(s=>ids.includes(s.id));if(!chosen.length)throw Error('Choose at least one sprite for your stamp group.');
      chosen.forEach((s,i)=>{const px=x+(i-(chosen.length-1)/2)*spacing;const l=makeLock(settings,[{...s,weight:1}],r,px,y);primary.push({...l,x:px,face,group,twin:false});});
    }else primary.push({...makeLock(settings,palette,r,x,y),face,group,twin:false});
    const result=primary.slice(),centerX=head.center[0]+x*head.width;
    // A stamp centered on the midline should not create an overlapping twin.
    if(symmetric&&Math.abs(centerX)>fit.width/(MASK_SIZE*2))result.push(...primary.map(l=>mirrorLock(l,head)));
    if(result.some(l=>Math.abs(l.x)>2||Math.abs(l.y)>2||!rootOnHead(l,head,fit,opaque)))throw Error('A stamp root would leave the opaque head. Move inward, reduce group spacing or turn off symmetry.');
    return result;
  }
  const mirroredValue=(head,lock,key)=>{
    if(!lock.twin)return lock[key];
    if(key==='x')return -lock.x-2*head.center[0]/head.width;
    if(key==='flow')return wrap(-lock.flow);
    return lock[key];
  };
  function groupValue(head,locks,palette,key){
    const values=locks.map(l=>key==='rootU'||key==='rootV'?(l[key]??palette.find(s=>s.id===l.sprite)?.[key]??.5):mirroredValue(head,l,key));
    if(key==='flow'){const a=values.reduce((s,v)=>s+Math.sin(v*rad),0),b=values.reduce((s,v)=>s+Math.cos(v*rad),0);return Math.hypot(a,b)<1e-8?values[0]:wrap(Math.atan2(a,b)/rad);}
    return values.reduce((s,v)=>s+v,0)/Math.max(1,values.length);
  }
  function editGroup(head,locks,palette,key,value,min,max){
    if(!locks.length)return [];
    const baseline=groupValue(head,locks,palette,key),delta=key==='flow'?wrap(value-baseline):value-baseline;
    // Use the intersection of canonical and reflected X limits for symmetric groups.
    // Clamp a primary and its mirrored twin in the same coordinate system.
    const reflect=-2*head.center[0]/head.width;
    let lo=min,hi=max;
    if(key==='x'&&locks.some(l=>l.twin)){lo=Math.max(min,reflect-max);hi=Math.min(max,reflect-min);if(lo>hi)throw Error('Head center cannot support this mirrored root range.');}
    return locks.map(l=>{
      const current=key==='rootU'||key==='rootV'?(l[key]??palette.find(s=>s.id===l.sprite)?.[key]??.5):mirroredValue(head,l,key);
      let next=key==='width'||key==='length'?current*value/Math.max(.01,baseline):current+delta;
      next=key==='flow'?wrap(next):clamp(next,lo,hi);
      if(l.twin&&key==='x')next=reflect-next;
      if(l.twin&&key==='flow')next=wrap(-next);
      return {...l,[key]:next};
    });
  }
  // A batch adjustment is an absolute delta from a captured per-field baseline.
  // Keep the authored groups distinct and never overwrite another field's edits.
  function captureGroupAdjustment(project,groupIds,key,stampDefaults=defaults,gradient=false){
    if(!Object.hasOwn(gradientRanges,key))throw Error('Unknown group adjustment.');
    const [min,max]=gradientRanges[key],span=max-min,shape=key==='quadSkewX'||Object.hasOwn(shellDefaults,key);
    const editsSetting=gradient||!['x','y'].includes(key),editsLocks=!gradient&&!shape&&key!=='jitter';
    const selected=new Set(groupIds),entries=[],byId=new Map(),sprites=new Map(project.palette.map(s=>[s.id,s]));
    const field=gradient?'gradients':'settings';
    for(const group of project.groups||[])if(selected.has(group.id)){
      const entry={id:group.id,had:Object.hasOwn(group[field]||{},key),value:group[field]?.[key],members:[]};
      entries.push(entry);byId.set(group.id,entry);
    }
    for(const [i,lock] of project.locks.entries()){
      const entry=byId.get(lock.group);if(entry)entry.members.push({i,lock});
    }
    const reflect=-2*project.head.center[0]/project.head.width;
    for(const entry of entries){
      const members=entry.members.map(m=>m.lock);
      entry.baseline=entry.value??(gradient?0:shape?(shellDefaults[key]??0):key==='jitter'?stampDefaults.jitter:members.length?groupValue(project.head,members,project.palette,key):key==='rootU'?.5:key==='rootV'?.2:stampDefaults[key]??0);
      entry.lo=gradient?-span:min;entry.hi=gradient?span:max;
      if(editsLocks&&key==='x'&&members.some(l=>l.twin)){
        entry.lo=Math.max(min,reflect-max);entry.hi=Math.min(max,reflect-min);
        if(entry.lo>entry.hi)throw Error('Head center cannot support mirrored root adjustments.');
      }
      entry.members=editsLocks?entry.members.map(({i,lock})=>({
        i,had:Object.hasOwn(lock,key),value:lock[key],twin:!!lock.twin,
        baseline:key==='rootU'||key==='rootV'?(lock[key]??sprites.get(lock.sprite)?.[key]??.5):mirroredValue(project.head,lock,key)
      })):[];
    }
    return {key,field,gradient,min,max,reflect,editsSetting,entries};
  }
  function applyGroupAdjustment(project,snapshot,delta){
    if(!Number.isFinite(delta))throw Error('Invalid group adjustment.');
    const {key,field,gradient,min,max,reflect,editsSetting,entries}=snapshot;
    const groups=new Map((project.groups||[]).map(g=>[g.id,g]));
    // Validate membership before mutating anything; a stale panel cannot edit a new selection.
    for(const entry of entries){
      if(!groups.has(entry.id)||entry.members.some(m=>project.locks[m.i]?.group!==entry.id))throw Error('Group selection changed. Select the groups again.');
    }
    const adjusted=(v,lo,hi)=>{
      if(!gradient&&key==='flow')return wrap(v+delta);
      const value=clamp(v+delta,lo,hi);
      return !gradient&&key==='meshResolution'?Math.round(value):value;
    };
    const write=(target,record,value)=>{
      if(delta===0){if(record.had)target[key]=record.value;else delete target[key];}
      else target[key]=value;
    };
    for(const entry of entries){
      const group=groups.get(entry.id);
      if(editsSetting){
        group[field]||={};const span=max-min;
        write(group[field],entry,adjusted(entry.baseline,gradient?-span:min,gradient?span:max));
      }
      for(const member of entry.members){
        let value=adjusted(member.baseline,entry.lo,entry.hi);
        if(member.twin&&key==='x')value=reflect-value;
        if(member.twin&&key==='flow')value=wrap(-value);
        write(project.locks[member.i],member,value);
      }
    }
  }
  function mesh(project,rects,getShell){
    const positions=[],uvs=[],indices=[],triangleLocks=[]; // Explicit triangle-to-lock mapping supports mixed topology.
    const sprites=new Map(project.palette.map(s=>[s.id,s])),contexts=groupContexts(project);
    let inflated=0,flatFallbacks=0;
    const budget=window.HobunjiHairShell?.MAX_TRIANGLES??600000;
    for(const [i,authored] of project.locks.entries()){
      const sprite=sprites.get(authored.sprite),rect=rects[authored.sprite],base=positions.length/3;
      if(!sprite||!rect)throw Error('Missing sprite '+authored.sprite);
      const {lock,shape}=effectiveGeometry(project.head,authored,sprite,contexts.get(authored.group));
      if(needsShell(shape)&&!getShell)throw Error('Deformed hair requires source silhouette data.');
      const shell=shellFor(lock,shape,getShell),transform=shellTransform(project.head,lock,sprite,project.slot,shape,shell);
      const push=(u,v,z=0,center=u,tu=u,tv=v)=>{positions.push(...transform(u,v,z,center));uvs.push(rect[0]+tu*(rect[2]-rect[0]),1-(rect[1]+tv*(rect[3]-rect[1])));};
      if(shell){
        const solid=shape.inflation>0,count=solid?shell.vertices.length:shell.points.length,triangles=solid?shell.indices.length/3:shell.indices.length/6;
        if(indices.length/3+triangles>budget)throw Error('Hair exceeds '+budget.toLocaleString()+' triangles. Lower group mesh resolution or inflation.');
        if(solid)inflated++;
        const centers=shape.pointiness?window.HobunjiHairShell.centers(shell):null,uv=window.HobunjiHairShell.remapUVs(shell,shape.outlineProtect);
        for(let j=0;j<count;j++){const [u,v,d,side]=shell.vertices[j];push(u,v,shellDepth(shell,lock,project.head,shape,d,side),centers?.[j]??u,uv?.[j*2]??u,uv?.[j*2+1]??v);}
        // Flat deformations need just one triangulated sheet, not two coincident surfaces.
        for(let j=0;j<shell.indices.length;j+=solid?3:6){
          const a=shell.indices[j],b=shell.indices[j+1],c=shell.indices[j+2];
          if(lock.flip===solid)indices.push(base+a,base+c,base+b);else indices.push(base+a,base+b,base+c);
          triangleLocks.push(i);
        }
      }else{
        if(needsShell(shape))flatFallbacks++;
        for(const [u,v] of [[0,0],[1,0],[1,1],[0,1]])push(u,v);
        indices.push(...(lock.flip?[base,base+1,base+2,base,base+2,base+3]:[base,base+2,base+1,base,base+3,base+2]));
        triangleLocks.push(i,i);
      }
    }
    if(indices.length/3>budget)throw Error('Hair exceeds triangle budget. Lower group mesh resolution.');
    return {positions,uvs,indices,triangleLocks,inflated,flatFallbacks};
  }
  function validate(p){
    const num=(v,a,b)=>typeof v==='number'&&Number.isFinite(v)&&v>=a&&v<=b;
    const vec=(v,a,b)=>Array.isArray(v)&&v.length===3&&v.every(x=>num(x,a,b));
    if(!p||p.kind!=='hobunji_hair_scales'||p.version!==2||typeof p.name!=='string'||p.name.length>120||!Object.hasOwn(slots,p.slot)||!p.head||!num(p.head.width,.05,5)||!num(p.head.height,.05,5)||!vec(p.head.center,-5,5))throw Error('Invalid flat-head hair project (version 2 required).');
    if(!Array.isArray(p.palette)||!p.palette.length||p.palette.length>32||!Array.isArray(p.locks)||p.locks.length>LIMIT)throw Error('Invalid palette or lock count.');
    const ids=new Set();
    for(const s of p.palette){if(!s||typeof s.id!=='string'||!s.id||ids.has(s.id)||typeof s.name!=='string'||!num(s.weight,0,100)||!num(s.rootU,0,1)||!num(s.rootV,0,1)||typeof s.image!=='string'||s.image.length>12000000||!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(s.image))throw Error('Invalid PNG sprite entry.');ids.add(s.id);}
    if(p.masks!=null&&(!p.masks||typeof p.masks!=='object'||Object.keys(p.masks).some(k=>!['1','-1'].includes(k)||typeof p.masks[k]!=='string'||p.masks[k].length!==MASK_SIZE*MASK_SIZE||/[^01]/.test(p.masks[k]))))throw Error('Invalid painted patch mask.');
    if(p.groups!=null){
      if(!Array.isArray(p.groups)||p.groups.length>LIMIT)throw Error('Invalid lock groups.');
      const groupIds=new Set();
      for(const g of p.groups){
        if(!g||typeof g.id!=='string'||!g.id||g.id.length>128||groupIds.has(g.id)||typeof g.name!=='string'||!g.name.trim()||g.name.length>80)throw Error('Invalid lock group.');
        groupIds.add(g.id);
        if(g.gradients!=null&&(typeof g.gradients!=='object'||Array.isArray(g.gradients)||Object.entries(g.gradients).some(([key,v])=>key==='baseWrap'?!num(v,-1,1):!Object.hasOwn(gradientRanges,key)||!num(v,-(gradientRanges[key][1]-gradientRanges[key][0]),gradientRanges[key][1]-gradientRanges[key][0]))))throw Error('Invalid group height gradients.');
        if(g.settings!=null){
          const ranges={width:[.01,5],length:[.01,5],lift:[-75,85],flow:[-180,180],offset:[0,3],rootU:[0,1],rootV:[0,1],jitter:[0,.9],quadSkewX:[-1,1],inflation:[0,3],bulgeProfile:[.4,3],meshResolution:[8,32],baseWrap:[0,1],baseCut:[0,1],curveSideMid:[-1,1],curveSideTip:[-1,1],curveDepthMid:[-1,1],curveDepthTip:[-1,1],pointiness:[-1,1],outlineProtect:[0,1]};
          if(typeof g.settings!=='object'||Array.isArray(g.settings)||Object.entries(g.settings).some(([key,v])=>!Object.hasOwn(ranges,key)||(!num(v,...ranges[key])||(key==='meshResolution'&&!Number.isInteger(v)))))throw Error('Invalid group settings.');
        }
      }
      if(p.activeGroup!=null&&!groupIds.has(p.activeGroup))throw Error('Invalid active group.');
      if(p.locks.some(l=>l?.group!=null&&!groupIds.has(l.group)))throw Error('Lock references a missing group.');
    }
    if(p.stampTemplate!=null&&(!Array.isArray(p.stampTemplate)||p.stampTemplate.length>LIMIT))throw Error('Invalid stamp template.');
    if(p.stampIds!=null&&(!Array.isArray(p.stampIds)||p.stampIds.some(id=>!ids.has(id))))throw Error('Invalid stamp sprite selection.');
    for(const l of [...p.locks,...(p.stampTemplate||[])]){if(!l||(l.face!=null&&!facesFor(p.slot).includes(l.face))||!ids.has(l.sprite)||!num(l.x,-2,2)||!num(l.y,-2,2)||!num(l.width,.01,5)||!num(l.length,.01,5)||!num(l.lift,-75,85)||!num(l.flow,-180,180)||!num(l.offset,0,3)||typeof l.flip!=='boolean'||(l.group!=null&&(typeof l.group!=='string'||l.group.length>128))||(l.twin!=null&&typeof l.twin!=='boolean')||(l.rootU!=null&&!num(l.rootU,0,1))||(l.rootV!=null&&!num(l.rootV,0,1)))throw Error('Invalid lock transform.');}
    return p;
  }
  return {LIMIT,captureGroupAdjustment,applyGroupAdjustment,curveAt,groupSkews,groupShapes,groupContexts,effectiveGeometry,gradientRanges,heightWeight,jitterAtHeight,shellDefaults,lockOutline,mirrorLock,rootOnHead,makeStamp,groupValue,editGroup,slots,facesFor,faceFor,MASK_SIZE,emptyMask,decodeMask,encodeMask,paintMask,generatePainted,defaults,wrap,clamp,rng,choose,basis,corners,surfaceCoordinates,makeLock,generate,mesh,validate};
})();
