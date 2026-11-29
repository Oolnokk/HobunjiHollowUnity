// Deformation-aware shoulder-pet constraints. Alpha proxy topology and skin bind
// coordinates are prepared on asset changes; only a bounded set of controls
// follows the existing bones. Horizontal disks and vertical slabs enclose
// each sampled patch, allowing forbidden body-yaw arcs to be solved analytically.
(() => {
  'use strict';
  const DEG=Math.PI/180, TAU=2*Math.PI, EPS=1e-9;
  const CLEARANCE=.002, CONTACT=.035, ANGLE_EPS=1e-6;
  const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
  const positive=a=>((a%TAU)+TAU)%TAU;
  const clock=()=>typeof performance!=='undefined'?performance.now():Date.now();

  function diskMetrics(d) {
    d.radial=Math.hypot(d.x,d.z);d.angle=Math.atan2(d.x,d.z);
    d.inner=Math.max(0,d.radial-d.r);d.outer=d.radial+d.r;
    return d;
  }

  function pairRadius(o,p) {
    if(o.y0>p.y1+CLEARANCE || p.y0>o.y1+CLEARANCE
      || o.inner>p.outer+CLEARANCE || p.inner>o.outer+CLEARANCE)return 0;
    // Permit intentional grip contact only when the entire possible overlap
    // lies inside the small contact sphere (not an arbitrary head/body mask).
    const y=Math.max(Math.abs(Math.max(o.y0,p.y0)-CLEARANCE),Math.abs(Math.min(o.y1,p.y1)+CLEARANCE));
    if(Math.min(o.outer,p.outer)**2+y*y<=CONTACT*CONTACT)return 0;
    return o.r+p.r+CLEARANCE;
  }

  function subtract(source,dest,lo,hi) {
    dest.length=0;
    for(let i=0;i<source.length;i+=2) {
      const a=source[i],b=source[i+1];
      if(hi<=a || lo>=b)dest.push(a,b);
      else {
        if(lo>a)dest.push(a,lo);
        if(hi<b)dest.push(hi,b);
      }
    }
  }

  function ownerTopPrefix(owners,scratch) {
    const prefix=scratch.ownerTopPrefix||=[]; // Numeric scratch, rebuilt for every live owner pose.
    prefix.length=owners.length;
    let top=-Infinity;
    for(let i=0;i<owners.length;i++)prefix[i]=top=Math.max(top,owners[i].y1);
    scratch.ownerPrefixVisits=(scratch.ownerPrefixVisits||0)+owners.length;
    return prefix;
  }
  // Small sets cannot reliably amortize a full prefix build.
  const useOwnerPrefix=(owners,pets,scratch)=>scratch.ownerSorted&&owners.length>=16&&pets.length>=4;

  // `forbidden` is an optional flat list of extra angular arcs [centre, halfWidth, ...] (radians)
  // that the answer may not lie in, e.g. the camera-edge-on zone; they are cut from the
  // allowed set exactly like the analytic collision arcs.
  function solveBodyYaw(owners,pets,requested,scratch={a:[],b:[],pairs:[]},forbidden=null,preparedPrefix=null) {
    const pairs=scratch.pairs; pairs.length=0;
    const c=Math.cos(requested),s=Math.sin(requested);
    let blocked=false;
    if(forbidden)for(let i=0;i<forbidden.length;i+=2)if(Math.abs(wrap(requested-forbidden[i]))<forbidden[i+1])blocked=true;
    // Each surviving pair defines a single forbidden angular arc. Collect
    // them once; if the requested heading is already clear, no acos or arc
    // subtraction is needed.
    const prefix=useOwnerPrefix(owners,pets,scratch)?(preparedPrefix||ownerTopPrefix(owners,scratch)):null; // Shared across live head alternatives.
    let visits=0,searchSteps=0; // Accumulate diagnostics locally, not via a scratch-property write for each pair.
    for(const p of pets) {
      const x=c*p.x+s*p.z,z=-s*p.x+c*p.z;
      let start=0;
      if(prefix){
        let end=owners.length;
        // Every preceding slab ends below this pet; preserve pair order and the exact clearance comparison.
        while(start<end){searchSteps++;const mid=(start+end)>>>1;if(p.y0>prefix[mid]+CLEARANCE)start=mid+1;else end=mid;}
      }
      for(let i=start;i<owners.length;i++) {
        const o=owners[i];
        visits++; // Includes rejected pairs and the sorted-loop early break.
        if(scratch.ownerSorted && o.y0>p.y1+CLEARANCE)break;
        const r=pairRadius(o,p);if(!r)continue;
        pairs.push(o,p,r);
        const dx=x-o.x,dz=z-o.z;
        if(dx*dx+dz*dz<=r*r)blocked=true;
      }
    }
    scratch.ownerVisits=(scratch.ownerVisits||0)+visits;
    scratch.ownerSearchSteps=(scratch.ownerSearchSteps||0)+searchSteps;
    scratch.pairTests=(scratch.pairTests||0)+pairs.length/3;
    if(!blocked)return wrap(requested);
    let allowed=scratch.a,next=scratch.b;
    allowed.length=0;allowed.push(0,TAU);
    const cut=(center,half)=>{
      const lo=center-half,hi=center+half;
      if(lo<0) {
        subtract(allowed,next,0,hi);{const swap=allowed;allowed=next;next=swap;}
        subtract(allowed,next,lo+TAU,TAU);{const swap=allowed;allowed=next;next=swap;}
      } else if(hi>TAU) {
        subtract(allowed,next,lo,TAU);{const swap=allowed;allowed=next;next=swap;}
        subtract(allowed,next,0,hi-TAU);{const swap=allowed;allowed=next;next=swap;}
      } else {
        subtract(allowed,next,lo,hi);{const swap=allowed;allowed=next;next=swap;}
      }
    };
    if(forbidden)for(let i=0;i<forbidden.length;i+=2) {
      if(forbidden[i+1]>=Math.PI)return null; // A zone covering every heading leaves no answer.
      cut(positive(forbidden[i]),forbidden[i+1]+ANGLE_EPS);
      if(!allowed.length)return null;
    }
    for(let i=0;i<pairs.length;i+=3) {
      const o=pairs[i],p=pairs[i+1],r=pairs[i+2],product=2*o.radial*p.radial;
      const numerator=o.radial**2+p.radial**2-r*r;
      if(product<EPS) {
        if(numerator<=0)return null;
        continue;
      }
      const threshold=numerator/product;
      if(threshold>1)continue;
      if(threshold<=-1)return null;
      const half=Math.acos(Math.max(-1,Math.min(1,threshold)))+ANGLE_EPS;
      if(half>=Math.PI)return null;
      cut(positive(o.angle-p.angle),half);
      if(!allowed.length)return null;
    }
    let best=null,distance=Infinity;
    const target=positive(requested);
    for(let i=0;i<allowed.length;i+=2) {
      if(target>=allowed[i] && target<=allowed[i+1])return wrap(requested);
      for(let j=i;j<i+2;j++) {
        const delta=Math.abs(wrap(allowed[j]-requested));
        if(delta<distance){distance=delta;best=allowed[j];}
      }
    }
    return best===null?null:wrap(best);
  }

  // Camera-edge-on zone. A pet card is edge-on to the camera when its world yaw is within
  // `deadRad` of any of `perps` (the same convention as PerpRotation / cameraRelativeCreaturePerps).
  // The body card is at the body yaw; the head region is at body yaw + head yaw.
  function zoneActive(zone) {return !!zone && Array.isArray(zone.perps) && zone.perps.length>0 && zone.deadRad>0 && zone.deadRad<Math.PI;}
  function zoneArcs(zone,headRad,out) {
    out.length=0;
    for(const perp of zone.perps) {
      out.push(perp,zone.deadRad);
      if(Math.abs(headRad)>EPS)out.push(perp-headRad,zone.deadRad); // body + head inside the zone <=> body inside the zone shifted by -head.
    }
    return out;
  }
  function inZone(zone,yaw) {
    for(const perp of zone.perps)if(Math.abs(wrap(yaw-perp))<zone.deadRad-ANGLE_EPS)return true;
    return false;
  }
  // Smallest margin (radians, negative inside) of a yaw to the zone edge.
  function zoneMargin(zone,yaw) {
    let best=Infinity;
    for(const perp of zone.perps)best=Math.min(best,Math.abs(wrap(yaw-perp))-zone.deadRad);
    return best;
  }
  const headCandidates=[]; // Reused: no per-frame arrays on the head path.
  // Nearest head yaw (degrees, within [lo,hi]) to `headDeg` whose world yaw (body + head) stays outside the zone.
  const headClear=(zone,bodyYaw,h,lo,hi)=>h>=lo-EPS && h<=hi+EPS && !inZone(zone,bodyYaw+h*DEG);
  function nearestHeadOutside(zone,bodyYaw,headDeg,lo,hi) {
    if(headClear(zone,bodyYaw,headDeg,lo,hi))return headDeg;
    headCandidates.length=0;headCandidates.push(0);
    const half=zone.deadRad/DEG;
    for(let i=0;i<zone.perps.length;i++) {
      const centre=wrap(zone.perps[i]-bodyYaw)/DEG;
      headCandidates.push(wrap((centre-half)*DEG)/DEG,wrap((centre+half)*DEG)/DEG);
    }
    let best=null,distance=Infinity;
    for(let i=0;i<headCandidates.length;i++) {
      const h=headCandidates[i];
      if(!headClear(zone,bodyYaw,h,lo,hi))continue;
      const d=Math.abs(h-headDeg);
      if(d<distance){distance=d;best=Math.max(lo,Math.min(hi,h));}
    }
    return best===null?headDeg:best;
  }
  // When the requested yaw sits inside a zone, resolve towards the side the pet last settled on
  // so a heading hovering at the zone centre cannot flip the pet between the two edges.
  function biasedRequest(zone,requested,memory) {
    let yaw=requested;
    for(let i=0;i<zone.perps.length;i++) {
      const perp=zone.perps[i],d=wrap(requested-perp);
      if(Math.abs(d)<zone.deadRad) {
        const side=memory&&memory[i]?memory[i]:(d>=0?1:-1);
        yaw=perp+side*Math.max(Math.abs(d),1e-4);
      }
    }
    return wrap(yaw);
  }
  function rememberZoneSide(zone,resolved,requested,memory) {
    for(let i=0;i<zone.perps.length;i++) {
      const perp=zone.perps[i],d=wrap(resolved-perp);
      if(Math.abs(d)<=zone.deadRad+1e-3)memory[i]=d>=0?1:-1;
      else if(Math.abs(wrap(requested-perp))>zone.deadRad+.2)memory[i]=0; // Far from the zone: forget.
    }
  }

  // A continuous SAT sweep of two painted triangles along the outward X axis.
  // Only runs while preparing blend nodes, never during a cached lookup.
  function triangleBounds(p) {
    const ax=p[3]-p[0],ay=p[4]-p[1],az=p[5]-p[2],bx=p[6]-p[0],by=p[7]-p[1],bz=p[8]-p[2];
    const area=Math.hypot(ay*bz-az*by,az*bx-ax*bz,ax*by-ay*bx);
    return {p,degenerate:!Number.isFinite(area)||area<=1e-12,minX:Math.min(p[0],p[3],p[6]),maxX:Math.max(p[0],p[3],p[6]),
      minY:Math.min(p[1],p[4],p[7]),maxY:Math.max(p[1],p[4],p[7]),
      minZ:Math.min(p[2],p[5],p[8]),maxZ:Math.max(p[2],p[5],p[8])};
  }
  const sweepEdge=(p,i,j)=>[p[j]-p[i],p[j+1]-p[i+1],p[j+2]-p[i+2]];
  const sweepCross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  function translationInterval(a,b,maxShift,margin=CLEARANCE) {
    if(a.degenerate || b.degenerate || a.maxX+margin<b.minX || a.minX-margin>b.maxX+maxShift ||
       a.maxY+margin<b.minY || b.maxY+margin<a.minY ||
       a.maxZ+margin<b.minZ || b.maxZ+margin<a.minZ)return null;
    const ap=a.p,bp=b.p,ae=[sweepEdge(ap,0,3),sweepEdge(ap,3,6),sweepEdge(ap,6,0)],
      be=[sweepEdge(bp,0,3),sweepEdge(bp,3,6),sweepEdge(bp,6,0)];
    const an=sweepCross(ae[0],ae[1]),bn=sweepCross(be[0],be[1]);
    let lo=0,hi=maxShift;
    function axis(v) {
      const len=Math.hypot(...v);if(len<EPS)return true;
      const x=v[0]/len,y=v[1]/len,z=v[2]/len;
      let amin=Infinity,amax=-Infinity,bmin=Infinity,bmax=-Infinity;
      for(let i=0;i<9;i+=3){
        const av=ap[i]*x+ap[i+1]*y+ap[i+2]*z,bv=bp[i]*x+bp[i+1]*y+bp[i+2]*z;
        amin=Math.min(amin,av);amax=Math.max(amax,av);bmin=Math.min(bmin,bv);bmax=Math.max(bmax,bv);
      }
      const left=amin-bmax-margin,right=amax-bmin+margin;
      if(Math.abs(x)<EPS)return left<=0&&right>=0;
      const a=left/x,b=right/x;
      lo=Math.max(lo,Math.min(a,b));hi=Math.min(hi,Math.max(a,b));
      return lo<=hi;
    }
    if(!axis(an)||!axis(bn))return null;
    for(const v of ae){if(!axis(sweepCross(v,an)))return null;for(const w of be)if(!axis(sweepCross(v,w)))return null;}
    for(const w of be)if(!axis(sweepCross(w,bn)))return null;
    return [lo,hi];
  }

  // A Y-sorted broad phase shared by the neutral reference and deformed
  // sweep. Outward translation never affects Y, so most painted cells can
  // be rejected before even reaching the SAT interval calculation.
  // A small 3D AABB tree over the immutable pet snapshot. Vertical-only
  // indexing still visits an entire horizontal strip of a dense portrait.
  function triangleIndex(pets) {
    function build(items) {
      if(!items.length)return null;
      if(items.length===1)return items[0];
      const box={minX:Infinity,minY:Infinity,minZ:Infinity,maxX:-Infinity,maxY:-Infinity,maxZ:-Infinity};
      for(const p of items){
        box.minX=Math.min(box.minX,p.minX);box.maxX=Math.max(box.maxX,p.maxX);
        box.minY=Math.min(box.minY,p.minY);box.maxY=Math.max(box.maxY,p.maxY);
        box.minZ=Math.min(box.minZ,p.minZ);box.maxZ=Math.max(box.maxZ,p.maxZ);
      }
      const x=box.maxX-box.minX,y=box.maxY-box.minY,z=box.maxZ-box.minZ;
      const axis=x>=y&&x>=z?'X':y>=z?'Y':'Z',lo='min'+axis,hi='max'+axis;
      items.sort((a,b)=>(a[lo]+a[hi])-(b[lo]+b[hi]));
      const mid=items.length>>>1;
      box.left=build(items.slice(0,mid));box.right=build(items.slice(mid));return box;
    }
    return build(pets.filter(p=>!p.degenerate));
  }
  function sweepBoundsOverlap(a,p,shift) {
    return !!p && !a.degenerate && !(p.minY>a.maxY+CLEARANCE || p.maxY+CLEARANCE<a.minY ||
      p.minZ>a.maxZ+CLEARANCE || p.maxZ+CLEARANCE<a.minZ ||
      p.minX>a.maxX+CLEARANCE || p.maxX+shift+CLEARANCE<a.minX);
  }

  // Cold work holds immutable triangle snapshots only. A resumable tree walk
  // bounds both rejected branches and actual SAT candidates, even for a
  // single very dense row.
  function createDifferentialJob(neutral,deformed,pets,maxShift) {
    const index=triangleIndex(pets),n=[],d=[]; // Keep correspondence but discard rows that cannot contact even the swept pet bounds.
    const invalid=neutral.length!==deformed.length;
    if(!invalid)for(let i=0;i<neutral.length;i++){
      if(sweepBoundsOverlap(neutral[i],index,0)||sweepBoundsOverlap(deformed[i],index,maxShift)){
        n.push(neutral[i]);d.push(deformed[i]);
      }
    }
    return {neutral:n,deformed:d,maxShift,index,cursor:0,phase:0,active:false,stack:[],
      intervals:[],baseline:0,contacts:0,visits:0,treeVisits:0,sat:0,culledRows:neutral.length-n.length,
      result:invalid?{offset:0,capped:false,baseline:0,contacts:0,unavailable:true}:null};
  }
  function stepDifferentialJob(job,budgetMs=2,visitBudget=512,rowBudget=128) {
    if(job.result)return job.result;
    const {neutral,deformed,maxShift,index,intervals,stack}=job,start=clock(),visits=job.treeVisits,first=job.cursor;
    while(job.cursor<neutral.length){
      if(job.treeVisits-visits>=visitBudget || job.cursor-first>=rowBudget)break;
      const a=job.phase===0?neutral[job.cursor]:deformed[job.cursor],shift=job.phase===0?0:maxShift;
      if(!job.active){job.active=true;if(index)stack.push(index);}
      if(!stack.length){
        job.active=false;
        if(job.phase===0)job.phase=1;
        else {job.phase=0;job.cursor++;}
        if(clock()-start>=budgetMs)break;
        continue;
      }
      const p=stack.pop();job.treeVisits++;
      if(sweepBoundsOverlap(a,p,shift)){
        if(p.left){stack.push(p.right,p.left);}
        else{
          job.visits++;job.sat++;
          const interval=translationInterval(a,p,shift);
          if(interval){
            if(job.phase===0){job.baseline++;job.cursor++;job.active=false;stack.length=0;}
            else {intervals.push(interval);if(interval[0]===0)job.contacts++;}
          }
        }
      }
      if((job.treeVisits-visits)%16===0 && clock()-start>=budgetMs)break;
    }
    if(job.cursor<neutral.length)return null;
    let offset=0;
    if(job.contacts){
      intervals.sort((a,b)=>a[0]-b[0]);
      for(const interval of intervals){
        if(interval[0]>offset)break;
        if(interval[1]>=offset)offset=interval[1]+1e-5;
      }
    }
    const capped=offset>maxShift;
    return job.result={offset:capped?0:offset,capped,baseline:job.baseline,contacts:job.contacts,visits:job.visits,treeVisits:job.treeVisits,sat:job.sat,culledRows:job.culledRows};
  }
  function differentialClearance(neutral,deformed,pets,maxShift) {
    const job=createDifferentialJob(neutral,deformed,pets,maxShift);
    return stepDifferentialJob(job,Infinity,Infinity,Infinity);
  }
  const CLEARANCE_YAW_STEP=10; // Periodic neck-yaw blend; the other pose axes select bounded cache banks.
  const clearanceYawNode=deg=>((deg+180)%360+360)%360-180;
  function clearanceBlendCoordinates(deg) {
    const yaw=clearanceYawNode(deg),low=Math.floor(yaw/CLEARANCE_YAW_STEP)*CLEARANCE_YAW_STEP;
    return {low,high:clearanceYawNode(low+CLEARANCE_YAW_STEP),t:(yaw-low)/CLEARANCE_YAW_STEP};
  }
  function underNeck(node,neck) {
    for(let n=node;n;n=n.parent)if(n===neck)return true;
    return false;
  }

  function create(THREE,proxyFor,fineProxyFor=proxyFor) {
    if(!THREE?.Matrix4 || !THREE?.Quaternion || !THREE?.Euler)return null;
    const entries=new WeakMap(),clearanceEntries=new WeakMap(); // Separate coarse angular and fine differential proxy controls.
    const fineControls=new WeakMap(); // Per-mesh weak proxy maps retain controls for previously seen occupied UV grids.
    let entrySerial=0; // Cache-bank identity changes with silhouette, topology or skin bindings.
    const ownerEntries=[],petEntries=[],ownerDisks=[],petDisks=[],candidates=[];
    const seenBones=new Set(),seenMeshes=new Set(); // Reused during the bounded bone update.
    const ownerFrame=new THREE.Matrix4(),petFrame=new THREE.Matrix4();
    const prefix=new THREE.Matrix4(),world=new THREE.Matrix4(),local=new THREE.Matrix4();
    const q=new THREE.Quaternion(),euler=new THREE.Euler(),axis=new THREE.Vector3(0,1,0);
    const scratch={a:[],b:[],pairs:[],pairTests:0,ownerSorted:true};
    const diagnostic={}; // Pixel Probe reads the final constraint, not speculative head alternatives.
    const zoneBuffer=[],zoneSides=new WeakMap(),dzScratch={a:[],b:[],pairs:[]},edgeDiagnostic={deadDeg:0,bodyMarginDeg:0,headMarginDeg:0}; // Reused; the zone adds no per-frame allocation.

    function materials(mesh) {
      return Array.isArray(mesh.material)?mesh.material:[mesh.material];
    }
    function mapKey(mesh,fine=false) {
      return materials(mesh).map(m=>{
        const t=m?.map;
        const key=[t,t?.image,t?.version,t?.repeat?.x,t?.repeat?.y,t?.offset?.x,t?.offset?.y,t?.rotation,t?.flipY,
          t?.center?.x,t?.center?.y,t?.wrapS,t?.wrapT,t?.matrixAutoUpdate];
        if(fine)key.push(m?.visible,m?.alphaTest,m?.opacity);
        if(t?.matrixAutoUpdate===false && t.matrix?.elements)key.push(...t.matrix.elements);
        return key;
      });
    }
    function sameMaps(mesh,key,fine=false) {
      const list=materials(mesh);
      if(list.length!==key.length)return false;
      for(let i=0;i<list.length;i++) {
        const m=list[i],t=m?.map,k=key[i];
        if(t!==k[0] || t?.image!==k[1] || t?.version!==k[2]
          || t?.repeat?.x!==k[3] || t?.repeat?.y!==k[4] || t?.offset?.x!==k[5] || t?.offset?.y!==k[6]
          || t?.rotation!==k[7] || t?.flipY!==k[8] || t?.center?.x!==k[9] || t?.center?.y!==k[10] ||
          t?.wrapS!==k[11] || t?.wrapT!==k[12] || t?.matrixAutoUpdate!==k[13])return false;
        if(fine && (m?.visible!==k[14] || m?.alphaTest!==k[15] || m?.opacity!==k[16]))return false;
        if(t?.matrixAutoUpdate===false && t.matrix?.elements){
          const start=fine?17:14;
          for(let j=0;j<t.matrix.elements.length;j++)if(t.matrix.elements[j]!==k[start+j])return false;
        }
      }
      return true;
    }

    function refreshWeights(e) {
      const attr=e.weightsAttr;
      if(!attr)return;
      const arr=attr.array,size=attr.itemSize;
      let changed=false; // A version bump alone must not invalidate cached sampled controls.
      for(let i=0;i<e.proxy.sourceIndices.length;i++) {
        const offset=e.proxy.sourceIndices[i]*size;
        for(let k=0;k<4;k++){
          const j=i*4+k,w=arr[offset+k]||0;
          if(e.weights[j]!==w){e.weights[j]=w;changed=true;}
        }
      }
      e.weightVersion=attr.version;
      if(changed)e.weightRevision=(e.weightRevision||0)+1;
    }

    function prepare(mesh,e,provider=proxyFor,preparedProxy=null) {
      const p=preparedProxy || provider(mesh);
      if(provider!==proxyFor && p && !p.tris?.length){e.proxy=p;e.empty=true;return true;} // Fully transparent fine split layer.
      if(!p?.tris?.length || !p.sourceIndices?.length)return false;
      const pos=e.position,skinned=!!mesh.isSkinnedMesh;
      const skeleton=mesh.skeleton,indices=e.indicesAttr,weights=e.weightsAttr;
      if(!pos?.array || (skinned && (!skeleton?.bones?.length || !indices?.array || !weights?.array
        || indices.itemSize!==4 || weights.itemSize!==4 || !mesh.bindMatrix || !mesh.bindMatrixInverse)))return false;
      e.proxy=p;e.skinned=skinned;
      const count=p.sourceIndices.length;
      e.source=new Float64Array(count*3); // Immutable geometry coordinates; never read position vertices during animation.
      e.sourcePoints=new Float64Array(count*3);e.points=new Float64Array(p.samples.length*3);
      if(skinned) {
        e.indices=new Uint16Array(count*4);e.weights=new Float64Array(count*4);
        e.matrices=skeleton.bones.map(()=>new THREE.Matrix4());
      } else e.matrices=[new THREE.Matrix4()];
      for(let i=0;i<count;i++) {
        const index=p.sourceIndices[i],j=i*3;
        e.source[j]=pos.getX(index);e.source[j+1]=pos.getY(index);e.source[j+2]=pos.getZ(index);
        if(skinned)for(let k=0;k<4;k++)e.indices[i*4+k]=indices.array[index*4+k];
      }
      if(skinned)refreshWeights(e);
      // makeProxy emits two triangles per UV cell. A disk/slab enclosing
      // their four transformed corners also encloses both sampled triangles.
      e.patches=[];
      for(let i=0;provider===proxyFor && i<p.tris.length;i+=2) {
        const corners=Array.from(new Set(p.tris[i].concat(p.tris[i+1]||[])));
        e.patches.push({corners,x:0,z:0,r:0,y0:0,y1:0,radial:0,angle:0,inner:0,outer:0});
      }
      return true;
    }

    function entryFor(mesh,d,cache=entries,provider=proxyFor) {
      const geo=mesh?.geometry;
      if(!geo?.getAttribute)return null;
      const position=geo.getAttribute('position'),indices=geo.getAttribute('skinIndex'),weights=geo.getAttribute('skinWeight');
      const uv=geo.getAttribute('uv'),index=geo.index,seam=geo.userData?.hobunjiAnimalYawFoldPivotX;
      const fine=cache===clearanceEntries;
      const matches=e=>!!e && e.mesh===mesh && e.geo===geo && e.position===position && e.positionVersion===position?.version
        && e.indicesAttr===indices && e.indexVersion===indices?.version && e.weightsAttr===weights && e.skeleton===mesh.skeleton
        && e.uv===uv && e.uvVersion===uv?.version && e.index===index && e.topologyVersion===index?.version && e.seam===seam;
      let e=cache.get(mesh);
      if(!matches(e) || !sameMaps(mesh,e.maps,fine) || (!e.ready && ++e.retries>=30)) {
        const started=clock(); // Includes alpha readback and topology lookup, not only skin-control preparation.
        let proxy=null;
        if(fine){
          proxy=provider(mesh);
          const prior=proxy && fineControls.get(mesh)?.get(proxy);
          if(matches(prior) && prior.ready){
            e=prior;e.maps=mapKey(mesh,fine);cache.set(mesh,e);
            d.buildMs+=clock()-started;
          }else e=null;
        }else e=null;
        if(!e){
          e={id:++entrySerial,mesh,geo,position,positionVersion:position?.version,indicesAttr:indices,indexVersion:indices?.version,
            weightsAttr:weights,skeleton:mesh.skeleton,uv,uvVersion:uv?.version,index,topologyVersion:index?.version,seam,
            maps:mapKey(mesh,fine),ready:false,retries:0};
          cache.set(mesh,e);
          e.ready=(!fine || !!proxy) && prepare(mesh,e,provider,proxy);
          if(fine && e.ready){let controls=fineControls.get(mesh);if(!controls){controls=new WeakMap();fineControls.set(mesh,controls);}controls.set(proxy,e);}
          d.buildMs+=clock()-started;d.preparations++;
        }
      }
      if(!e.ready)return null;
      if(e.skinned && e.weightVersion!==weights.version) {
        refreshWeights(e);d.weightRefreshes++; // Only cached source indices; painted pitch can change skin weights without changing the topology.
      }
      return e;
    }

    function sync(e) {
      const m=e.mesh;m.updateWorldMatrix(true,false);
      if(e.skinned)for(const b of m.skeleton.bones)if(!seenBones.has(b)) {
        b.updateWorldMatrix(true,false);seenBones.add(b);
      }
    }

    function isYawBone(b,rig) {
      return !!rig && (b===rig.frontYawBone || b===rig.backYawBone || b===rig.frontCombinedBone || b===rig.backCombinedBone);
    }

    function sampledWorld(node,override,out) {
      return override && underNeck(node,override.neck)?out.multiplyMatrices(override.delta,node.matrixWorld):out.copy(node.matrixWorld);
    }
    function matrixPose(e,frame,rig,yawDeg,override) {
      const m=e.mesh;
      if(!e.skinned){e.matrices[0].multiplyMatrices(frame,sampledWorld(m,override,world));return;}
      // Attached skinning cancels mesh.matrixWorld against bindMatrixInverse.
      // Detached skins retain the full mesh * bindInverse prefix.
      prefix.copy(frame);
      if(m.bindMode==='detached')prefix.multiply(sampledWorld(m,override,world)).multiply(m.bindMatrixInverse);
      const skeleton=m.skeleton;
      for(let i=0;i<skeleton.bones.length;i++) {
        const b=skeleton.bones[i];
        if(isYawBone(b,rig) && Math.abs(yawDeg-rig.currentYawDeg)>EPS) {
          // The animal's yaw and pitch+yaw bones are terminal siblings under
          // the torso bone. Substitute their local Y rotation mathematically;
          // no temporary updateHeadYaw calls or mutation of the live rig.
          euler.set(b.rotation.x,yawDeg*DEG,b.rotation.z,b.rotation.order);
          q.setFromEuler(euler);local.compose(b.position,q,b.scale);
          world.multiplyMatrices(b.parent.matrixWorld,local);
        } else sampledWorld(b,override,world);
        e.matrices[i].multiplyMatrices(prefix,world).multiply(skeleton.boneInverses[i]).multiply(m.bindMatrix);
      }
    }

    function pose(e,frame,rig,yawDeg,grip,scale,out,override=null) {
      if(e.empty)return;
      matrixPose(e,frame,rig,yawDeg,override);
      const src=e.source,dst=e.sourcePoints,points=e.points;
      for(let i=0;i<src.length;i+=3) {
        const x=src[i],y=src[i+1],z=src[i+2];
        let px=0,py=0,pz=0;
        if(e.skinned) {
          const j=i/3*4;
          for(let k=0;k<4;k++) {
            const w=e.weights[j+k];if(!w)continue;
            const a=e.matrices[e.indices[j+k]].elements;
            px+=w*(a[0]*x+a[4]*y+a[8]*z+a[12]);
            py+=w*(a[1]*x+a[5]*y+a[9]*z+a[13]);
            pz+=w*(a[2]*x+a[6]*y+a[10]*z+a[14]);
          }
        } else {
          const a=e.matrices[0].elements;
          px=a[0]*x+a[4]*y+a[8]*z+a[12];
          py=a[1]*x+a[5]*y+a[9]*z+a[13];
          pz=a[2]*x+a[6]*y+a[10]*z+a[14];
        }
        dst[i]=grip?(px-grip.x)*scale.x:px;
        dst[i+1]=grip?(py-grip.y)*scale.y:py;
        dst[i+2]=grip?(pz-grip.z)*scale.z:pz;
      }
      for(let i=0;i<e.proxy.samples.length;i++) {
        const [a,b,c,wa,wb,wc]=e.proxy.samples[i],j=i*3;
        for(let k=0;k<3;k++)points[j+k]=dst[a+k]*wa+dst[b+k]*wb+dst[c+k]*wc;
      }
      if(!out)return; // Fine clearance consumes triangles, not the separate angular disk envelopes.
      for(const d of e.patches) {
        let x0=Infinity,x1=-Infinity,z0=Infinity,z1=-Infinity,y0=Infinity,y1=-Infinity;
        for(const i of d.corners) {
          const x=points[i],y=points[i+1],z=points[i+2];
          x0=Math.min(x0,x);x1=Math.max(x1,x);z0=Math.min(z0,z);z1=Math.max(z1,z);y0=Math.min(y0,y);y1=Math.max(y1,y);
        }
        d.x=(x0+x1)/2;d.z=(z0+z1)/2;d.y0=y0;d.y1=y1;
        let r2=0;
        for(const i of d.corners)r2=Math.max(r2,(points[i]-d.x)**2+(points[i+2]-d.z)**2);
        d.r=Math.sqrt(r2);
        diskMetrics(d);out.push(d);
      }
    }

    function canonicalize(mesh,back) {
      const y=back?-Math.PI/2:Math.PI/2;
      if(mesh.matrixAutoUpdate===false || Math.abs(mesh.rotation.y-y)>EPS || Math.abs(mesh.rotation.x)>EPS || Math.abs(mesh.rotation.z)>EPS) {
        mesh.matrixAutoUpdate=true;mesh.rotation.set(0,y,0);mesh.updateMatrix();
      }
    }

    function finishSolve(d,started) { // Hoisted: shared by every solve exit without a per-frame closure.
      d.cacheHit=d.preparations===0;d.envelopePairs=scratch.pairTests;d.ownerPatchVisits=scratch.ownerVisits;d.ownerPrefixVisits=scratch.ownerPrefixVisits;d.ownerSearchSteps=scratch.ownerSearchSteps;d.poseMs=Math.max(0,clock()-started-d.buildMs);
      // Do not keep the last unequipped/disposed avatar alive through scratch references.
      ownerEntries.length=petEntries.length=ownerDisks.length=petDisks.length=scratch.pairs.length=0;
      seenMeshes.clear();seenBones.clear();
      return d;
    }
    function solve(args) {
      const started=clock(),d=diagnostic;
      const {pet,perch,grip,scale,quaternion}=args,avatar=pet?.avatarRef,group=avatar?.group;
      const requested=Math.atan2(2*(quaternion.w*quaternion.y+quaternion.x*quaternion.z),1-2*(quaternion.y**2+quaternion.z**2));
      const rig=avatar?.headRig,head=Number(rig?.currentYawDeg)||0;
      d.mode='geometry-unavailable';d.quality='live-bone-envelopes';d.checks=0;d.buildChecks=0;d.buildMs=0; // Direct writes: no per-frame literal.
      d.preparations=0;d.weightRefreshes=0;d.envelopePairs=0;d.headCandidates=0;d.ownerPatches=0;d.petPatches=0;d.cacheHit=true;
      d.requestedBodyYawDeg=requested/DEG;d.resolvedBodyYawDeg=requested/DEG;d.bodyOffsetDeg=0;d.requestedHeadYawDeg=head;d.headYawDeg=head;
      scratch.pairTests=0;scratch.ownerVisits=0;scratch.ownerPrefixVisits=0;scratch.ownerSearchSteps=0;
      if(!group?.isObject3D || !avatar.frontPlane || !grip || !scale || !perch || !args.ownerMeshes?.length)return finishSolve(d,started);
      ownerEntries.length=petEntries.length=ownerDisks.length=petDisks.length=0;seenMeshes.clear();seenBones.clear();
      for(const mesh of args.ownerMeshes) {
        if(!mesh || seenMeshes.has(mesh))continue;
        seenMeshes.add(mesh);const e=entryFor(mesh,d);if(!e)return finishSolve(d,started);ownerEntries.push(e);sync(e);
      }
      if(!ownerEntries.length)return finishSolve(d,started);
      group.updateWorldMatrix(true,false);
      // The owner uses world-aligned coordinates around the live perch;
      // the pet uses native root coordinates around its authored grip.
      ownerFrame.makeTranslation(-perch.x,-perch.y,-perch.z);petFrame.copy(group.matrixWorld).invert();
      seenMeshes.clear();
      const addPet=(mesh,back)=>{
        if(!mesh || seenMeshes.has(mesh))return true;
        seenMeshes.add(mesh);canonicalize(mesh,back);const e=entryFor(mesh,d);if(!e)return false;petEntries.push(e);sync(e);return true;
      };
      if(!addPet(avatar.frontPlane,false) || !addPet(avatar.backPlane,true))return finishSolve(d,started);
      for(const m of group.children)if(m.visible && m.userData?.hobunjiShoulderSplitOverlay && !addPet(m,m.userData.hobunjiPlaneFace==='back'))return finishSolve(d,started);
      for(const e of ownerEntries)pose(e,ownerFrame,null,0,null,null,ownerDisks);
      ownerDisks.sort((a,b)=>a.y0-b.y0); // Vertical broad phase shared by every head alternative.
      d.ownerPatches=ownerDisks.length;
      let bestBody=null,bestHead=head,bestDelta=Infinity;
      let preparedPrefix=null; // Owner disks are fixed across this solve's head alternatives.
      const zone=zoneActive(args.cameraDeadzone)?args.cameraDeadzone:null; // Camera-edge-on zone, enforced for body and head alike.
      let memory=null;if(zone){memory=zoneSides.get(group);if(!memory)zoneSides.set(group,memory=[]);}
      const target=zone?biasedRequest(zone,requested,memory):requested;
      const evaluate=angle=>{
        petDisks.length=0;
        for(const e of petEntries)pose(e,petFrame,rig,angle,grip,scale,petDisks);
        d.petPatches=petDisks.length;d.headCandidates++;
        if(!preparedPrefix&&useOwnerPrefix(ownerDisks,petDisks,scratch))preparedPrefix=ownerTopPrefix(ownerDisks,scratch);
        const body=solveBodyYaw(ownerDisks,petDisks,target,scratch,zone?zoneArcs(zone,angle*DEG,zoneBuffer):null,preparedPrefix);
        if(body===null)return false;
        if(args.passiveAwayLimit && Math.abs(angle)>EPS){
          const allowed=args.passiveAwayLimit(body);
          if(angle*allowed<=0 || Math.abs(angle)>Math.abs(allowed)+EPS)return false;
        }
        const delta=Math.abs(wrap(body-target)); // Ranked against the side-biased target, so zone hysteresis is not undone by head alternatives.
        if(delta<bestDelta-EPS || (Math.abs(delta-bestDelta)<=EPS && Math.abs(angle-head)<Math.abs(bestHead-head))) {
          bestDelta=delta;bestBody=body;bestHead=angle;
        }
        return delta<EPS;
      };
      const clear=evaluate(head);
      // Fixed, bounded head alternatives; body limits themselves are solved
      // as continuous angular arcs, never via a body-yaw scan or bisection.
      // Preserve the requested head yaw if the requested body yaw is clear.
      const canTurn=typeof avatar.updateHeadYaw==='function' && !!(rig?.frontYawBone || rig?.frontCombinedBone);
      if(!clear && canTurn) {
        candidates.length=0;
        if(zone && zoneMargin(zone,requested)>=0) { // Only useful when the body itself is clear: a head turn cannot move a body out of the zone.
          const lo=Number.isFinite(rig.rig?.minDeg)?rig.rig.minDeg:-90,hi=Number.isFinite(rig.rig?.maxDeg)?rig.rig.maxDeg:90;
          const edge=nearestHeadOutside(zone,requested,head,lo,hi);
          if(Math.abs(edge-head)>EPS)candidates.push(edge);
        }
        if(Math.abs(head)>EPS)candidates.push(head*.75,head*.5,head*.25,0);
        for(const candidate of candidates)if(evaluate(candidate))break;
        if(bestBody===null && !args.passiveAwayLimit) { // Passive curiosity can yield to neutral, never search inward.
          const limit=Math.max(Math.abs(Number(rig.rig?.minDeg)||0),Math.abs(Number(rig.rig?.maxDeg)||0));
          const sign=head<0?1:-1;
          if(limit>EPS && !evaluate(sign*limit*.5) && bestBody===null)evaluate(sign*limit);
          if(Math.abs(head)<EPS && bestBody===null && !evaluate(-sign*limit*.5) && bestBody===null)evaluate(-sign*limit);
        }
      }
      if(bestBody===null){d.mode='no-safe-rotation';return finishSolve(d,started);}
      d.mode='geometric-depth';d.bodyOffsetDeg=wrap(bestBody-requested)/DEG;d.resolvedBodyYawDeg=bestBody/DEG;d.headYawDeg=bestHead;
      if(zone)rememberZoneSide(zone,bestBody,requested,memory);
      if(bestDelta>EPS)quaternion.setFromAxisAngle(axis,bestBody);
      if(canTurn && Math.abs(bestHead-head)>EPS)avatar.updateHeadYaw(bestHead,1000);
      return finishSolve(d,started);
    }
    // Last pose this solver verified as clear, per pet, stored relative to the owner's heading.
    // When geometry cannot be evaluated (unavailable) or no clear angle exists, the requested
    // body and head yaw must not be applied unchecked: that is exactly the forbidden range the
    // solver exists to block. Hold the last verified pose instead.
    const lastSafe=new WeakMap();
    const headMin=avatar=>{const v=avatar?.headRig?.rig?.minDeg;return Number.isFinite(v)?v:-90;};
    const headMax=avatar=>{const v=avatar?.headRig?.rig?.maxDeg;return Number.isFinite(v)?v:90;};
    function constrain(args) {
      const d=solve(args),avatar=args.pet?.avatarRef,group=avatar?.group,quaternion=args.quaternion;
      d.heldLastSafe=false;d.cameraEdge=null;
      if(!group || !quaternion)return d;
      const ownerYaw=Number(args.ownerFrameYaw)||0,zone=zoneActive(args.cameraDeadzone)?args.cameraDeadzone:null;
      const solved=d.mode==='geometric-depth';
      let bodyYaw=d.resolvedBodyYawDeg*DEG,headDeg=d.headYawDeg,changed=false;
      if(solved) {
        let held=lastSafe.get(group);if(!held)lastSafe.set(group,held={body:0,head:0});
        held.body=wrap(bodyYaw-ownerYaw);held.head=headDeg;
      } else {
        const held=lastSafe.get(group);
        if(held) { // Never verified pets have nothing safe to hold and keep their requested pose.
          bodyYaw=wrap(ownerYaw+held.body);headDeg=held.head;changed=true;d.heldLastSafe=true;
        }
        if(zone) { // No geometry verdict this frame: the camera-edge zone is still enforced on whatever is applied.
          let memory=zoneSides.get(group);if(!memory)zoneSides.set(group,memory=[]);
          const fitted=solveBodyYaw([],[],biasedRequest(zone,bodyYaw,memory),dzScratch,zoneArcs(zone,0,zoneBuffer));
          if(fitted!==null && Math.abs(wrap(fitted-bodyYaw))>EPS) {rememberZoneSide(zone,fitted,bodyYaw,memory);bodyYaw=fitted;changed=true;}
          const edge=nearestHeadOutside(zone,bodyYaw,headDeg,headMin(avatar),headMax(avatar));
          if(Math.abs(edge-headDeg)>EPS) {headDeg=edge;changed=true;}
        }
        if(changed) {
          quaternion.setFromAxisAngle(axis,bodyYaw);
          const rig=avatar.headRig,current=Number(rig?.currentYawDeg)||0;
          if(typeof avatar.updateHeadYaw==='function' && rig && Math.abs(current-headDeg)>EPS)avatar.updateHeadYaw(headDeg,1000);
          d.resolvedBodyYawDeg=bodyYaw/DEG;d.bodyOffsetDeg=wrap(bodyYaw-d.requestedBodyYawDeg*DEG)/DEG;d.headYawDeg=headDeg;
        }
      }
      if(zone) // Distance beyond the zone edge (degrees, negative = inside) for Pixel Probe.
      {edgeDiagnostic.deadDeg=zone.deadRad/DEG;edgeDiagnostic.bodyMarginDeg=zoneMargin(zone,bodyYaw)/DEG;
        edgeDiagnostic.headMarginDeg=zoneMargin(zone,bodyYaw+headDeg*DEG)/DEG;d.cameraEdge=edgeDiagnostic;}
      return d;
    }
    // Render-only corrective blend. No scene or skeleton mutation; the live yaw
    // constraint remains authoritative and the authored grip stays pinned in simulation.
    const clearanceBanks=new WeakMap(); // Per pet root, limited LRU of fine blend nodes.
    const sampleDelta=new THREE.Matrix4(),sampleLocal=new THREE.Matrix4(),sampleWorld=new THREE.Matrix4(),neckInverse=new THREE.Matrix4();
    const relativeParent=new THREE.Matrix4(),ownerInverse=new THREE.Matrix4();
    const sampleQ=new THREE.Quaternion(),sampleEuler=new THREE.Euler(),samplePosition=new THREE.Vector3();
    const parentDeform=new THREE.Matrix4(),parentRotationInverse=new THREE.Matrix4(),ownerBasis=new THREE.Matrix4(),parentKeyMatrix=new THREE.Matrix4(); // Real parent affine transform beyond its scale-free heading.
    const zero=new THREE.Vector3(),one=new THREE.Vector3(1,1,1); // Matrix composition scratch.
    const fineOwners=[],finePets=[],fineDisks=[]; // Cold preparation reuses the existing skin-control math.
    const fineOverride={neck:null,delta:sampleDelta}; // Applied only to the sampled neck subtree.
    const bucket=(n,step)=>Math.round(n/step)*step;
    const poseNodes=new Set(); // Deduplicate shared skeleton bones while forming the small, pose-relative cache key.
    const scaleKey=n=>Math.sign(n)+':'+bucket(Math.log(Math.max(1e-6,Math.abs(n))),.05); // Preserve reflection as well as scale.
    // Do not reuse corrections across independent spine/head-scale changes
    // or shoulder spline/pet nod changes. The sampled neck rotation and pet
    // yaw are excluded here because they have their own blend coordinates.
    function localPoseKey(list,neck,rig) {
      let key='';
      poseNodes.clear();
      for(const e of list){
        const bones=e.skinned?e.mesh.skeleton.bones:[e.mesh];
        for(const b of bones){
          if(poseNodes.has(b))continue;poseNodes.add(b);
          const p=b.position,r=b.rotation,sc=b.scale;
          if(p)key+=bucket(p.x,.005)+','+bucket(p.y,.005)+','+bucket(p.z,.005)+';';
          if(sc)key+=scaleKey(sc.x)+','+scaleKey(sc.y)+','+scaleKey(sc.z)+';';
          if(r && b!==neck)key+=bucket(r.x/DEG,5)+','+(isYawBone(b,rig)?'yaw':bucket(r.y/DEG,5))+','+bucket(r.z/DEG,5)+','+r.order+';';
          key+='|';
        }
      }
      poseNodes.clear();
      return key;
    }
    function makeSampleOverride(neck,yaw,pitch,roll) {
      sampleEuler.set(pitch*DEG,yaw*DEG,roll*DEG,neck.rotation.order);
      sampleQ.setFromEuler(sampleEuler);
      sampleLocal.compose(neck.position,sampleQ,neck.scale);
      sampleWorld.multiplyMatrices(neck.parent.matrixWorld,sampleLocal);
      sampleDelta.multiplyMatrices(sampleWorld,neckInverse);
      fineOverride.neck=neck;
      return fineOverride;
    }
    function trianglesInBasis(list,dx,dz,yaw=null,lean=0,extra=null) {
      const out=[],c=Math.cos(yaw||0),s=Math.sin(yaw||0),cl=Math.cos(lean),sl=Math.sin(lean);
      for(const e of list) {
        if(e.empty)continue;
        for(const tri of e.proxy.tris){
          const p=[];
          for(const i of tri){
            let x=e.points[i],y=e.points[i+1],z=e.points[i+2];
            if(yaw!==null){const lx=cl*x-sl*y;y=sl*x+cl*y;x=c*lx+s*z;z=-s*lx+c*z;}
            if(extra){const m=extra.elements,px=x,py=y,pz=z;x=m[0]*px+m[4]*py+m[8]*pz;y=m[1]*px+m[5]*py+m[9]*pz;z=m[2]*px+m[6]*py+m[10]*pz;}
            p.push(x*dx+z*dz,y,-x*dz+z*dx);
          }
          out.push(triangleBounds(p));
        }
      }
      return out;
    }
    function ownerTriangles(args,yaw,pitch,roll) {
      const override=makeSampleOverride(args.neck,yaw,pitch,roll);
      const perch=args.samplePerch(override,samplePosition); // Exact weighted authored pixel under this sampled bone matrix.
      if(!perch)return null;
      ownerFrame.makeTranslation(-perch.x,-perch.y,-perch.z);
      fineDisks.length=0;
      for(const e of fineOwners)pose(e,ownerFrame,null,0,null,null,null,override);
      return trianglesInBasis(fineOwners,args.outwardX,args.outwardZ);
    }
    function prepareClearanceNode(args,yaw,pitch,roll,relative,head,lean) {
      if(yaw===0&&pitch===0&&roll===0)return {offset:0,capped:false,baseline:0,contacts:0};
      // In both reference and deformed cases use the SAME pet stance. Only the
      // owner's neck changes, including the deformation of the authored perch pixel.
      neckInverse.copy(args.neck.matrixWorld).invert();
      args.pet.avatarRef.group.updateWorldMatrix(true,false);
      petFrame.copy(args.pet.avatarRef.group.matrixWorld).invert();
      seenBones.clear();
      for(const e of fineOwners)if(!e.empty)sync(e);
      for(const e of finePets)if(!e.empty)sync(e);
      fineDisks.length=0;
      for(const e of finePets)pose(e,petFrame,args.pet.avatarRef.headRig,head,args.grip,args.scale,null);
      const pets=trianglesInBasis(finePets,args.outwardX,args.outwardZ,args.ownerYaw+(relative+yaw)*DEG,lean*DEG,parentDeform);
      if(!pets.length)return null;
      let bottom=Infinity,top=-Infinity;
      for(const p of pets){bottom=Math.min(bottom,p.minY);top=Math.max(top,p.maxY);}
      const maxShift=Math.min(.10,Math.max(0,(top-bottom)*.25)); // No more than a quarter of the painted pet height or 0.10 world units.
      if(maxShift<=EPS)return null;
      const neutral=ownerTriangles(args,0,0,0),deformed=ownerTriangles(args,yaw,pitch,roll);
      return neutral&&deformed?createDifferentialJob(neutral,deformed,pets,maxShift):null;
    }
    function clearance(args) {
      const group=args.pet?.avatarRef?.group,neck=args.neck,owner=args.owner;
      if(!group?.isObject3D || !neck?.parent?.matrixWorld || !neck.rotation || !owner?.matrixWorld ||
        !args.ownerMeshes?.length || !args.grip || !args.scale || typeof args.samplePerch!=='function' ||
        !Number.isFinite(args.bodyYaw) || !Number.isFinite(args.ownerYaw) ||
        !Number.isFinite(args.outwardX) || !Number.isFinite(args.outwardZ) ||
        ![neck.rotation.x,neck.rotation.y,neck.rotation.z,args.scale.x,args.scale.y,args.scale.z].every(Number.isFinite) ||
        Math.min(Math.abs(args.scale.x),Math.abs(args.scale.y),Math.abs(args.scale.z))<EPS)return null;
      const start=clock();
      let bank=clearanceBanks.get(group);
      if(!bank || bank.owner!==owner || bank.neck!==neck){
        bank={owner,neck,nodes:new Map(),pending:new Map(),diagnostic:{},lastBuildAt:-Infinity};clearanceBanks.set(group,bank);
      }
      const d=bank.diagnostic; // Stable per pet; debug copies the final values.
      Object.assign(d,{mode:'unavailable',offset:0,cacheHit:false,built:0,baseline:0,contacts:0,capped:false,
        buildMs:0,preparations:0,weightRefreshes:0,lookupMs:0,yawDeg:neck.rotation.y/DEG,low:null,high:null,t:0,nodes:bank.nodes.size,
        slices:0,pending:bank.pending.size,visits:0,treeVisits:0,sat:0,culledRows:0});
      fineOwners.length=finePets.length=fineDisks.length=0;seenMeshes.clear();seenBones.clear();
      try {
        const yaw=clearanceYawNode(neck.rotation.y/DEG),pitch=bucket(neck.rotation.x/DEG,5),roll=bucket(neck.rotation.z/DEG,5);
        if(Math.abs(yaw)<EPS && pitch===0 && roll===0){d.mode='neutral';d.cacheHit=true;return d;}
        const collect=(mesh,list)=>{
          if(!mesh || seenMeshes.has(mesh))return true;
          seenMeshes.add(mesh);const e=entryFor(mesh,d,clearanceEntries,fineProxyFor);if(!e)return false;
          if(!e.empty)list.push(e);return true;
        };
        for(const mesh of args.ownerMeshes)if(!collect(mesh,fineOwners))return d;
        seenMeshes.clear();
        const avatar=args.pet.avatarRef;
        if(!collect(avatar.frontPlane,finePets)||!collect(avatar.backPlane,finePets))return d;
        for(const mesh of group.children)if(mesh.visible && mesh.userData?.hobunjiShoulderSplitOverlay && !collect(mesh,finePets))return d;
        if(!fineOwners.length || !finePets.length)return d;
        neck.updateWorldMatrix(true,false);owner.updateWorldMatrix(true,false);
        relativeParent.multiplyMatrices(ownerInverse.copy(owner.matrixWorld).invert(),neck.parent.matrixWorld);
        const parentPose=relativeParent.elements.map((n,i)=>bucket(n,i>=12&&i<=14?.01:.05)).join(',');
        // Render pin solves root orientation in its actual parent space. Account for
        // the parent reflection, nonuniform scale or shear instead of assuming the
        // pet is a direct scene child. Translation cancels about the grip.
        parentDeform.makeTranslation(0,0,0);
        if(group.parent?.matrixWorld && args.parentRotation){
          group.parent.updateWorldMatrix?.(true,false);
          parentRotationInverse.compose(zero,args.parentRotation,one).invert();
          parentDeform.multiplyMatrices(group.parent.matrixWorld,parentRotationInverse);
        }
        sampleQ.setFromAxisAngle(axis,args.ownerYaw);ownerBasis.compose(zero,sampleQ,one);
        parentKeyMatrix.copy(ownerBasis).invert().multiply(parentDeform).multiply(ownerBasis);
        const pe=parentKeyMatrix.elements,parentKey=[pe[0],pe[1],pe[2],pe[4],pe[5],pe[6],pe[8],pe[9],pe[10]].map(n=>bucket(n,.025)).join(',');
        const relative=clearanceYawNode(bucket(wrap(args.bodyYaw-args.ownerYaw-neck.rotation.y)/DEG,10));
        const head=bucket(Number(avatar.headRig?.currentYawDeg)||0,10),lean=bucket((Number(args.lean)||0)/DEG,5);
        const assets=fineOwners.concat(finePets).map(e=>e.id+':'+(e.weightRevision||0)).join(',');
        const om=owner.matrixWorld.elements; // Owner scale and reflected outward direction must also invalidate the bank.
        const key=[assets,parentPose,parentKey,localPoseKey(fineOwners,neck,null),localPoseKey(finePets,null,avatar.headRig),neck.rotation.order,
          args.side,bucket(wrap(Math.atan2(args.outwardX,args.outwardZ)-args.ownerYaw)/DEG,5),
          scaleKey(Math.hypot(om[0],om[1],om[2])),scaleKey(Math.hypot(om[4],om[5],om[6])),scaleKey(Math.hypot(om[8],om[9],om[10])),
          relative,head,lean,pitch,roll,bucket(Number(avatar.headRig?.appliedDeg)||0,5),
          bucket(om[1],.05),bucket(om[5],.05),bucket(om[9],.05),args.perchPixel?.x,args.perchPixel?.y,
          bucket(args.grip.x,.002),bucket(args.grip.y,.002),bucket(args.grip.z,.002),
          scaleKey(args.scale.x),scaleKey(args.scale.y),scaleKey(args.scale.z)].join('|');
        const {low,high,t}=clearanceBlendCoordinates(yaw);
        d.low=low;d.high=high;d.t=t;
        function node(angle) {
          const id=key+'|'+angle;
          if(bank.nodes.has(id)){const hit=bank.nodes.get(id);bank.nodes.delete(id);bank.nodes.set(id,hit);return hit;}
          // One bounded cold slice per ~16 ms, including secondary render passes.
          if(clock()-bank.lastBuildAt<16)return null;
          const begin=clock();
          let job=bank.pending.get(id);
          if(!job){
            job=prepareClearanceNode(args,angle,pitch,roll,relative,head,lean);
            if(job?.stack){bank.pending.set(id,job);if(bank.pending.size>4)bank.pending.delete(bank.pending.keys().next().value);}
          }
          const beforeVisits=job?.visits||0,beforeTree=job?.treeVisits||0,beforeSat=job?.sat||0;
          const result=job?.stack?stepDifferentialJob(job):job||{unavailable:true};
          bank.lastBuildAt=clock();d.buildMs+=bank.lastBuildAt-begin;d.slices++;
          d.culledRows=job?.culledRows||0;d.visits+=(job?.visits||0)-beforeVisits;d.treeVisits+=(job?.treeVisits||0)-beforeTree;d.sat+=(job?.sat||0)-beforeSat;
          if(!result)return null;
          bank.pending.delete(id);d.built++;
          // Unsupported source geometry is stable for this asset key. Do not retry its sweep every frame.
          bank.nodes.set(id,result);if(bank.nodes.size>128)bank.nodes.delete(bank.nodes.keys().next().value);
          return result;
        }
        // The neutral node is exactly zero; no geometry solve needed for it.
        const read=angle=>angle===0&&pitch===0&&roll===0?{offset:0,baseline:0,contacts:0,capped:false}:node(angle);
        let a,b;
        if(t<=.5){a=read(low);b=t>EPS?read(high):a;}
        else {b=read(high);a=read(low);}
        d.nodes=bank.nodes.size;d.pending=bank.pending.size;d.cacheHit=!!a&&!!b&&!d.slices&&!d.preparations;
        if(!a || !b){d.mode='warming';return d;} // Do not extrapolate or apply an unverified cold-node offset.
        if(a.unavailable || b.unavailable)return d;
        d.baseline=Math.max(a.baseline,b.baseline);d.contacts=Math.max(a.contacts,b.contacts);d.capped=a.capped||b.capped;
        if(d.capped){d.mode='capped';return d;} // No interpolation through an unsolved contact.
        d.mode='blend';d.offset=a.offset+(b.offset-a.offset)*t;
        return d;
      } finally {
        d.lookupMs=Math.max(0,clock()-start-d.buildMs);
        fineOwners.length=finePets.length=fineDisks.length=0;seenBones.clear();seenMeshes.clear();poseNodes.clear();fineOverride.neck=null;
      }
    }
    return {constrain,clearance};
  }
  window.ShoulderPetDeformationEnvelope=Object.freeze({create,solveBodyYaw,diskMetrics,nearestHeadOutside,zoneMargin,triangleBounds,translationInterval,differentialClearance,createDifferentialJob,stepDifferentialJob,clearanceBlendCoordinates});
})();
