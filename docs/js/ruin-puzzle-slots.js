// Generation-only placement primitives shared by compound rooms, layer challenges and the goal solver.
// No meshes, callbacks to the frame loop, or persistence: consumers materialize an accepted plain-data plan.
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;else root.RuinPuzzleSlots=api;
})(typeof self!=='undefined'?self:globalThis,function(){
  'use strict';
  const DIRECTIONS=[[1,0],[-1,0],[0,1],[0,-1]];
  const key=(x,z)=>x+','+z;
  function randomFor(seed,id=''){
    let h=(Number(seed)>>>0)^2166136261;
    for(const c of String(id))h=Math.imul(h^c.charCodeAt(0),16777619)>>>0;
    return ()=>{h=(h+0x6D2B79F5)>>>0;let t=Math.imul(h^(h>>>15),h|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296;};
  }
  function shuffle(list,rng){
    const a=list.slice();for(let i=a.length-1;i>0;i--){const j=Math.floor(rng()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;
  }
  // Works on integer lattice coordinates, including the one-unit compound room push proof.
  function flood(start,allowed,blocked=new Set(),limit=Infinity,canMove=()=>true){
    const seen=new Map(),q=[];
    if(allowed(...start)&&!blocked.has(key(...start))){seen.set(key(...start),0);q.push(start);}
    for(let i=0;i<q.length;i++){
      const [x,z]=q[i],d=seen.get(key(x,z));if(d>=limit)continue;
      for(const [dx,dz] of DIRECTIONS){
        const n=[x+dx,z+dz],k=key(...n);
        if(allowed(...n)&&!blocked.has(k)&&!seen.has(k)&&canMove(x,z,...n)){seen.set(k,d+1);q.push(n);}
      }
    }return seen;
  }
  function cellFootprint(cells,x,z,hx,hz,pad=.42){
    return cells.filter(([px,pz])=>Math.abs(px-x)<hx+pad&&Math.abs(pz-z)<hz+pad).map(p=>key(...p));
  }
  // Compound callers retain their own moving-block state; share the same footprint reservation.
  function cellLedger(room,cells,valid){
    const fixed=new Set(),reserved=new Set();
    function reserve(x,z,hx,hz,solid=true){
      if(x-hx<room.x+.3||x+hx>room.x+room.w-.3||z-hz<room.z+.3||z+hz>room.z+room.d-.3)return false;
      const footprint=new Set(cellFootprint(cells,x,z,hx,hz));
      if(!footprint.size||[...footprint].some(k=>reserved.has(k))||cells.some(([px,pz])=>footprint.has(key(px,pz))&&!valid(px,pz)))return false;
      for(const k of footprint){reserved.add(k);if(solid)fixed.add(k);}return true;
    }
    return {fixed,reserved,reserve};
  }
  const boundsOf=r=>r.bounds||{minX:r.x,maxX:r.x+r.w,minZ:r.z,maxZ:r.z+r.d};
  const inBounds=(b,p,pad=0)=>p.x>=b.minX+pad&&p.x<=b.maxX-pad&&p.z>=b.minZ+pad&&p.z<=b.maxZ-pad;
  const overlap=(a,b,pad=0)=>Math.abs(a.x-b.x)<a.hx+b.hx+pad&&Math.abs(a.z-b.z)<a.hz+b.hz+pad;
  const distance=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
  // Standable grid is sampled once at construction; each solid reservation invalidates only the reach map.
  // A floor fixture's full footprint and a connected, unobstructed approach must fit before it is accepted.
  function create(room,options={}){
    const bounds=boundsOf(room),step=options.step||.5;
    if(![bounds.minX,bounds.maxX,bounds.minZ,bounds.maxZ,step].every(Number.isFinite)||step<=0||bounds.maxX<=bounds.minX||bounds.maxZ<=bounds.minZ)throw Error('Invalid puzzle slot bounds');
    const rng=options.rng||randomFor(options.seed,options.id??room.id);
    const origin=options.origin||{x:bounds.minX+step/2,z:bounds.minZ+step/2};
    const center={x:(bounds.minX+bounds.maxX)/2,z:(bounds.minZ+bounds.maxZ)/2};
    const point=(i,j)=>({x:origin.x+i*step,z:origin.z+j*step});
    const ix=p=>Math.round((p.x-origin.x)/step),iz=p=>Math.round((p.z-origin.z)/step),loc=p=>key(ix(p),iz(p));
    const walkable=options.walkable||(()=>true),fits=options.fits||(()=>true);
    const grid=[],base=new Set(),records=[],solidCells=new Set(),heights=new Map();let reachable=null;
    const radius=options.playerRadius??.28;
    const bodyClear=p=>inBounds(bounds,p,radius)&&[[0,0],[-radius,-radius],[radius,-radius],[-radius,radius],[radius,radius]].every(([dx,dz])=>walkable({x:p.x+dx,z:p.z+dz}));
    for(let j=Math.ceil((bounds.minZ-origin.z)/step);j<=Math.floor((bounds.maxZ-origin.z)/step);j++)
      for(let i=Math.ceil((bounds.minX-origin.x)/step);i<=Math.floor((bounds.maxX-origin.x)/step);i++){
        const p=point(i,j);if(bodyClear(p)){const h=options.heightAt?.(p);if(options.heightAt&&!Number.isFinite(h))continue;grid.push(p);base.add(key(i,j));if(options.heightAt)heights.set(key(i,j),h);}
      }
    const nearest=p=>grid.reduce((best,q)=>!best||distance(q,p)<distance(best,p)?q:best,null);
    const nearestStart=options.start?nearest(options.start):nearest(center);
    const start=options.start&&nearestStart&&distance(nearestStart,options.start)>step*1.6?null:nearestStart;
    const allowed=(i,j)=>base.has(key(i,j));
    const canMove=options.heightAt?(x,z,nx,nz)=>Math.abs(heights.get(key(x,z))-heights.get(key(nx,nz)))<=(options.maxStep??.43):()=>true;
    const getReach=()=>reachable??(reachable=start?flood([ix(start),iz(start)],allowed,solidCells,Infinity,canMove):new Map());
    const isReached=p=>bodyClear(p)&&getReach().has(loc(p));
    const walkDistance=p=>(getReach().get(loc(p))??Infinity)*step;
    // Passage lanes are not solid; they are protected only against hardware reservation.
    const lane=options.protectDoors!==false?p=>{
      const x=Math.abs(p.x-center.x),z=Math.abs(p.z-center.z),w=bounds.maxX-bounds.minX,d=bounds.maxZ-bounds.minZ;
      return x<1.15&&z>d/2-2||z<1.15&&x>w/2-2;
    }:()=>false;
    const doorPoints=options.protectDoors===false?[]:[
      {x:center.x,z:bounds.minZ+.65},{x:center.x,z:bounds.maxZ-.65},
      {x:bounds.minX+.65,z:center.z},{x:bounds.maxX-.65,z:center.z}
    ].map(nearest).filter(p=>p&&getReach().has(loc(p)));
    const farPoints=options.requiredPoints||[];
    const footprintFits=r=>{
      if(!inBounds(bounds,{x:r.x-r.hx,z:r.z-r.hz},r.margin)||!inBounds(bounds,{x:r.x+r.hx,z:r.z+r.hz},r.margin))return false;
      if(records.some(q=>overlap(r,q,r.gap)))return false;
      if(!r.allowDoor&&[r,{x:r.x-r.hx,z:r.z-r.hz},{x:r.x+r.hx,z:r.z+r.hz},{x:r.x-r.hx,z:r.z+r.hz},{x:r.x+r.hx,z:r.z-r.hz}].some(lane))return false;
      if(!fits(r))return false;
      // Sample the entire ground footprint at grid pitch, not just its center.
      if(r.ground!==false){
        for(let x=r.x-r.hx;x<=r.x+r.hx+1e-6;x+=Math.max(.25,step))for(let z=r.z-r.hz;z<=r.z+r.hz+1e-6;z+=Math.max(.25,step))if(!walkable({x,z}))return false;
        for(const [dx,dz] of [[-r.hx,-r.hz],[r.hx,-r.hz],[-r.hx,r.hz],[r.hx,r.hz],[0,0]])if(!walkable({x:r.x+dx,z:r.z+dz}))return false;
      }
      return true;
    };
    function rebuildSolids(){
      solidCells.clear();
      for(const r of records)if(r.solid)for(const p of grid)if(Math.abs(p.x-r.x)<r.hx+radius&&Math.abs(p.z-r.z)<r.hz+radius)solidCells.add(loc(p));
      reachable=null;
    }
    const pointClear=p=>isReached(p)&&!records.some(r=>r.solid&&Math.abs(p.x-r.x)<r.hx+radius&&Math.abs(p.z-r.z)<r.hz+radius);
    const allReached=()=>[...doorPoints,...farPoints,...records.flatMap(r=>r.approach?[r.approach]:[])].every(pointClear);
    function approach(r,spec){
      if(spec.approach===false)return null;
      if(!r.solid&&spec.approach!=='side')return pointClear(r)?{x:r.x,z:r.z}:null;
      const dirs=spec.directions||DIRECTIONS;
      for(const [dx,dz] of dirs){
        const reach=Math.max(spec.approachDistance??0,(dx?r.hx:r.hz)+radius+.35);
        const p={x:r.x+dx*reach,z:r.z+dz*reach};
        if(pointClear(p)&&!records.some(q=>q.solid&&overlap({x:p.x,z:p.z,hx:radius,hz:radius},q)))return {...p,faceX:dx,faceZ:dz};
      }
      return null;
    }
    function reserve(p,spec={}){
      const r={id:spec.id||'slot-'+records.length,x:p.x,z:p.z,hx:spec.hx??.45,hz:spec.hz??spec.hx??.45,
        solid:spec.solid===true,ground:spec.ground!==false,margin:spec.margin??.35,gap:spec.gap??.15,allowDoor:spec.allowDoor===true};
      if(![r.x,r.z,r.hx,r.hz].every(Number.isFinite)||r.hx<=0||r.hz<=0||!footprintFits(r))return null;
      const a=approach(r,spec);if(spec.approach!==false&&!a)return null;
      r.approach=a;records.push(r);if(r.solid)rebuildSolids();
      if(!allReached()){records.pop();if(r.solid)rebuildSolids();return null;}
      return {...r};
    }
    // Select a point with no role-specific coordinate bias. Filters encode the puzzle's constraints.
    function pick(spec={}){
      let candidates=shuffle(spec.candidates||grid,rng).filter(p=>!spec.filter||spec.filter(p));
      if(spec.score){candidates.sort((a,b)=>spec.score(b)-spec.score(a));const count=Math.max(1,Math.ceil(candidates.length*(spec.preferFraction??.5)));candidates=[...shuffle(candidates.slice(0,count),rng),...candidates.slice(count)];}
      for(const p of candidates){const r=reserve(p,spec);if(r)return r;}return null;
    }
    return {pick,reserve,walkDistance,isReached,grid:()=>grid.slice(),snapshot:()=>records.map(r=>({...r,approach:r.approach&&{...r.approach}})),validate:allReached};
  }
  return Object.freeze({DIRECTIONS,key,randomFor,shuffle,flood,cellFootprint,cellLedger,create,boundsOf,inBounds,distance});
});
