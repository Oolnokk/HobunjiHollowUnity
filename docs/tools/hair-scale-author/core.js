/* Shared pure authoring geometry; no runtime generation. */
window.HobunjiHairScaleCore=(function hairCore(){
  'use strict';
  const LIMIT=1500, rad=Math.PI/180; // Limits editor meshes and converts authored degrees.
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const add=(a,b)=>a.map((v,i)=>v+b[i]), mul=(a,s)=>a.map(v=>v*s);
  const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
  const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const unit=a=>mul(a,1/(Math.hypot(...a)||1));
  const rotate=(a,n,t)=>add(add(mul(a,Math.cos(t)),mul(cross(n,a),Math.sin(t))),mul(n,dot(n,a)*(1-Math.cos(t))));
  const wrap=a=>((a+180)%360+360)%360-180;
  const defaults={seed:42,latMin:5,latMax:85,azStart:-180,azSpan:360,spacing:.22,width:.30,length:.43,lift:30,flow:0,jitter:.15,offset:.015};
  function rng(seed){let s=seed>>>0;return()=>{s=(Math.imul(1664525,s)+1013904223)>>>0;return s/4294967296;};}
  function choose(palette,r){const total=palette.reduce((s,p)=>s+p.weight,0);if(!(total>0))throw Error('Enable at least one sprite weight.');let n=r()*total;for(const p of palette){n-=p.weight;if(n<0)return p.id;}return palette.filter(p=>p.weight>0).at(-1).id;}
  function basis(head,lock){
    const a=lock.az*rad,t=lock.lat*rad; // Head-local +Y up, +Z front.
    const s=[Math.sin(a)*Math.cos(t),Math.sin(t),Math.cos(a)*Math.cos(t)];
    const root=s.map((v,i)=>v*head.radii[i]+head.center[i]);
    const normal=unit(s.map((v,i)=>v/head.radii[i]));
    const south=unit([Math.sin(a)*Math.sin(t)*head.radii[0],-Math.cos(t)*head.radii[1],Math.cos(a)*Math.sin(t)*head.radii[2]]);
    const tangent=rotate(south,normal,lock.flow*rad);
    const direction=unit(add(mul(tangent,Math.cos(lock.lift*rad)),mul(normal,Math.sin(lock.lift*rad))));
    const right=unit(cross(normal,tangent));
    return {root:add(root,mul(normal,lock.offset)),right,direction};
  }
  function corners(head,lock,sprite){
    const {root,right,direction}=basis(head,lock);
    return [[0,0],[1,0],[1,1],[0,1]].map(([u,v])=>add(add(root,mul(right,(u-sprite.rootU)*lock.width*(lock.flip?-1:1))),mul(direction,(v-sprite.rootV)*lock.length)));
  }
  function surfaceAngles(head,point){const s=unit(point.map((v,i)=>(v-head.center[i])/head.radii[i]));return {az:wrap(Math.atan2(s[0],s[2])/rad),lat:Math.asin(clamp(s[1],-1,1))/rad};}
  function makeLock(settings,palette,r,az,lat){const j=settings.jitter;return {sprite:choose(palette,r),az:wrap(az),lat:clamp(lat,-90,90),width:clamp(settings.width*(1+(r()*2-1)*j),.01,5),length:clamp(settings.length*(1+(r()*2-1)*j),.01,5),lift:clamp(settings.lift+(r()*2-1)*j*35,-75,85),flow:wrap(settings.flow+(r()*2-1)*j*65),offset:settings.offset,flip:false};}
  function generate(head,settings,palette){
    const r=rng(settings.seed),out=[]; // Staggered latitude rows; spacing is in head-local units.
    const dy=settings.spacing/head.radii[1]/rad;
    const count=Math.max(1,Math.ceil((settings.latMax-settings.latMin)/dy));
    if(count>LIMIT)throw Error('Spacing is too small.');
    for(let row=0;row<count;row++){
      const lat=settings.latMin+(settings.latMax-settings.latMin)*(row+.5)/count;
      const radius=(head.radii[0]+head.radii[2])*.5*Math.cos(lat*rad);
      const cols=Math.max(1,Math.ceil(settings.azSpan*rad*radius/settings.spacing));
      if(out.length+cols>LIMIT)throw Error('Patch exceeds '+LIMIT+' locks. Increase spacing.');
      for(let col=0;col<cols;col++){
        const phase=(col+.25+(row%2)*.5+(r()-.5)*settings.jitter*.5)/cols;
        const az=settings.azStart+settings.azSpan*phase;
        out.push(makeLock(settings,palette,r,az,clamp(lat+(r()-.5)*settings.jitter*dy*.5,settings.latMin,settings.latMax)));
      }
    }return out;
  }
  function mesh(project,rects){
    const positions=[],uvs=[],indices=[]; // One indexed quad per authored lock, in stable picking order.
    const sprites=new Map(project.palette.map(s=>[s.id,s]));
    for(const [i,lock] of project.locks.entries()){
      const sprite=sprites.get(lock.sprite),rect=rects[lock.sprite];
      if(!sprite||!rect)throw Error('Missing sprite '+lock.sprite);
      positions.push(...corners(project.head,lock,sprite).flat());
      uvs.push(rect[0],1-rect[1],rect[2],1-rect[1],rect[2],1-rect[3],rect[0],1-rect[3]);
      const b=i*4;indices.push(...(lock.flip?[b,b+1,b+2,b,b+2,b+3]:[b,b+2,b+1,b,b+3,b+2]));
    }
    return {positions,uvs,indices};
  }
  function validate(p){
    const num=(v,a,b)=>typeof v==='number'&&Number.isFinite(v)&&v>=a&&v<=b;
    const vec=(v,a,b)=>Array.isArray(v)&&v.length===3&&v.every(x=>num(x,a,b));
    if(!p||p.kind!=='hobunji_hair_scales'||p.version!==1||typeof p.name!=='string'||p.name.length>120||!p.head||!vec(p.head.radii,.05,5)||!vec(p.head.center,-5,5))throw Error('Invalid hair project header or scalp.');
    if(!Array.isArray(p.palette)||!p.palette.length||p.palette.length>32||!Array.isArray(p.locks)||p.locks.length>LIMIT)throw Error('Invalid palette or lock count.');
    const ids=new Set();
    for(const s of p.palette){if(!s||typeof s.id!=='string'||!s.id||ids.has(s.id)||typeof s.name!=='string'||!num(s.weight,0,100)||!num(s.rootU,0,1)||!num(s.rootV,0,1)||typeof s.image!=='string'||s.image.length>12000000||!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(s.image))throw Error('Invalid PNG sprite entry.');ids.add(s.id);}
    for(const l of p.locks){if(!l||!ids.has(l.sprite)||!num(l.az,-180,180)||!num(l.lat,-90,90)||!num(l.width,.01,5)||!num(l.length,.01,5)||!num(l.lift,-75,85)||!num(l.flow,-180,180)||!num(l.offset,-1,3)||typeof l.flip!=='boolean')throw Error('Invalid lock transform.');}
    return p;
  }
  return {LIMIT,defaults,wrap,clamp,rng,choose,basis,corners,surfaceAngles,makeLock,generate,mesh,validate};
})();
