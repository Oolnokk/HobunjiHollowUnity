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
  const slots={hairFront:1,hairBack:-1,hairSide:1,hairSideL:-1}; // Match the portrait compositor's front-view ordering.
  const defaults={seed:42,xMin:-.45,xMax:.45,yMin:.15,yMax:.48,spacing:.16,width:.25,length:.36,lift:30,flow:0,jitter:.15,offset:.015};
  function rng(seed){let s=seed>>>0;return()=>{s=(Math.imul(1664525,s)+1013904223)>>>0;return s/4294967296;};}
  function choose(palette,r){const total=palette.reduce((s,p)=>s+p.weight,0);if(!(total>0))throw Error('Enable at least one sprite weight.');let n=r()*total;for(const p of palette){n-=p.weight;if(n<0)return p.id;}return palette.filter(p=>p.weight>0).at(-1).id;}
  function basis(head,lock,slot='hairFront'){
    const sign=slots[slot],angle=lock.flow*rad; // Flat XY head, +Z is the front face.
    const root=[head.center[0]+lock.x*head.width,head.center[1]+lock.y*head.height,head.center[2]+sign*lock.offset];
    const tangent=[Math.sin(angle),-Math.cos(angle),0],right=[Math.cos(angle),Math.sin(angle),0];
    const direction=add(mul(tangent,Math.cos(lock.lift*rad)),[0,0,sign*Math.sin(lock.lift*rad)]);
    return {root,right,direction};
  }
  function corners(head,lock,sprite,slot){
    const {root,right,direction}=basis(head,lock,slot);
    return [[0,0],[1,0],[1,1],[0,1]].map(([u,v])=>add(add(root,mul(right,(u-sprite.rootU)*lock.width*head.width*(lock.flip?-1:1))),mul(direction,(v-sprite.rootV)*lock.length*head.width)));
  }
  function surfaceAngles(head,point){return {x:clamp((point[0]-head.center[0])/head.width,-2,2),y:clamp((point[1]-head.center[1])/head.height,-2,2)};}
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
  function mesh(project,rects){
    const positions=[],uvs=[],indices=[]; // One indexed quad per authored lock, in stable picking order.
    const sprites=new Map(project.palette.map(s=>[s.id,s]));
    for(const [i,lock] of project.locks.entries()){
      const sprite=sprites.get(lock.sprite),rect=rects[lock.sprite];
      if(!sprite||!rect)throw Error('Missing sprite '+lock.sprite);
      positions.push(...corners(project.head,lock,sprite,project.slot).flat());
      uvs.push(rect[0],1-rect[1],rect[2],1-rect[1],rect[2],1-rect[3],rect[0],1-rect[3]);
      const b=i*4;indices.push(...(lock.flip?[b,b+1,b+2,b,b+2,b+3]:[b,b+2,b+1,b,b+3,b+2]));
    }
    return {positions,uvs,indices};
  }
  function validate(p){
    const num=(v,a,b)=>typeof v==='number'&&Number.isFinite(v)&&v>=a&&v<=b;
    const vec=(v,a,b)=>Array.isArray(v)&&v.length===3&&v.every(x=>num(x,a,b));
    if(!p||p.kind!=='hobunji_hair_scales'||p.version!==2||typeof p.name!=='string'||p.name.length>120||!Object.hasOwn(slots,p.slot)||!p.head||!num(p.head.width,.05,5)||!num(p.head.height,.05,5)||!vec(p.head.center,-5,5))throw Error('Invalid hair project header or scalp.');
    if(!Array.isArray(p.palette)||!p.palette.length||p.palette.length>32||!Array.isArray(p.locks)||p.locks.length>LIMIT)throw Error('Invalid palette or lock count.');
    const ids=new Set();
    for(const s of p.palette){if(!s||typeof s.id!=='string'||!s.id||ids.has(s.id)||typeof s.name!=='string'||!num(s.weight,0,100)||!num(s.rootU,0,1)||!num(s.rootV,0,1)||typeof s.image!=='string'||s.image.length>12000000||!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(s.image))throw Error('Invalid PNG sprite entry.');ids.add(s.id);}
    for(const l of p.locks){if(!l||!ids.has(l.sprite)||!num(l.x,-2,2)||!num(l.y,-2,2)||!num(l.width,.01,5)||!num(l.length,.01,5)||!num(l.lift,-75,85)||!num(l.flow,-180,180)||!num(l.offset,-1,3)||typeof l.flip!=='boolean')throw Error('Invalid lock transform.');}
    return p;
  }
  return {LIMIT,slots,defaults,wrap,clamp,rng,choose,basis,corners,surfaceAngles,makeLock,generate,mesh,validate};
})();
