/* Editor-only alpha-contour triangulation and welded distance-field shells. */
window.HobunjiHairShell=(function shellModule(){
  'use strict';
  const DEFAULT_RESOLUTION=16, MAX_TRIANGLES=600000; // Authoring budget for one combined hairstyle.
  // Sample the source alpha with the same half-texel convention as a linearly filtered texture.
  function sample(data,w,h,u,v){
    const x=Math.max(0,Math.min(w-1,u*w-.5)),y=Math.max(0,Math.min(h-1,v*h-.5));
    const x0=Math.floor(x),y0=Math.floor(y),x1=Math.min(w-1,x0+1),y1=Math.min(h-1,y0+1),fx=x-x0,fy=y-y0;
    const a=(i,j)=>data[(j*w+i)*4+3];
    return (a(x0,y0)*(1-fx)+a(x1,y0)*fx)*(1-fy)+(a(x0,y1)*(1-fx)+a(x1,y1)*fx)*fy;
  }
  function build(image,res=DEFAULT_RESOLUTION){
    const n=Math.max(8,Math.min(32,Math.round(res))),{data,width:w,height:h}=image;
    if(!w||!h||data.length!==w*h*4)throw Error('Invalid silhouette image.');
    const nodes=[],points=[],triangles=[],vertexMap=new Map(),crossings=new Map(); // Shared node and crossing indices weld adjacent cells.
    const node=(u,v)=>{const raw=sample(data,w,h,u,v)-127.5;nodes.push({u,v,s:Math.abs(raw)<1e-7?1e-7:raw});return nodes.length-1;};
    for(let y=0;y<=n;y++)for(let x=0;x<=n;x++)node(x/n,y/n);
    function point(id){if(!vertexMap.has(id)){const p=nodes[id];vertexMap.set(id,points.length);points.push([p.u,p.v]);}return vertexMap.get(id);}
    function crossing(a,b){
      const key=a<b?a+':'+b:b+':'+a;
      if(!crossings.has(key)){const p=nodes[a],q=nodes[b],t=p.s/(p.s-q.s);crossings.set(key,points.length);points.push([p.u+(q.u-p.u)*t,p.v+(q.v-p.v)*t]);}
      return crossings.get(key);
    }
    function clip(ids){
      const polygon=[];
      for(let i=0;i<3;i++){const a=ids[i],b=ids[(i+1)%3],inside=nodes[a].s>0,next=nodes[b].s>0;if(inside)polygon.push(point(a));if(inside!==next)polygon.push(crossing(a,b));}
      for(let i=1;i+1<polygon.length;i++)triangles.push(polygon[0],polygon[i],polygon[i+1]);
    }
    // Four triangles around a sampled cell center resolve saddle/diagonal ambiguity.
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const a=y*(n+1)+x,b=a+1,d=a+n+1,c=d+1,m=node((x+.5)/n,(y+.5)/n);
      clip([a,b,m]);clip([b,c,m]);clip([c,d,m]);clip([d,a,m]);
    }
    if(!triangles.length)return null;
    const edges=new Map();
    for(let i=0;i<triangles.length;i+=3)for(let k=0;k<3;k++){
      const a=triangles[i+k],b=triangles[i+(k+1)%3],key=a<b?a+':'+b:b+':'+a,entry=edges.get(key);
      if(entry)entry.count++;else edges.set(key,{a,b,count:1});
    }
    const seam=[],boundary=new Set();
    for(const {a,b,count} of edges.values())if(count===1){seam.push(a,b);boundary.add(a);boundary.add(b);}
    // A chord between two seam vertices must not be shared by both sheets:
    // split every such interior edge, and fan affected triangles around an
    // interior centroid. Otherwise a thin strip could have a four-face edge.
    const chordMidpoints=new Map(),edgeKey=(a,b)=>a<b?a+':'+b:b+':'+a;
    for(const {a,b,count} of edges.values())if(count===2&&boundary.has(a)&&boundary.has(b)){
      const m=points.length;points.push([(points[a][0]+points[b][0])/2,(points[a][1]+points[b][1])/2]);chordMidpoints.set(edgeKey(a,b),m);
    }
    const refined=[];
    for(let i=0;i<triangles.length;i+=3){
      const ids=triangles.slice(i,i+3),polygon=[];
      for(let k=0;k<3;k++){const a=ids[k],b=ids[(k+1)%3];polygon.push(a);const m=chordMidpoints.get(edgeKey(a,b));if(m!=null)polygon.push(m);}
      if(polygon.length>3||ids.every(id=>boundary.has(id))){
        const m=points.length;points.push([ids.reduce((sum,id)=>sum+points[id][0],0)/3,ids.reduce((sum,id)=>sum+points[id][1],0)/3]);
        for(let k=0;k<polygon.length;k++)refined.push(polygon[k],polygon[(k+1)%polygon.length],m);
      }else refined.push(...ids);
    }
    const distances=points.map(([u,v],i)=>{
      if(boundary.has(i))return 0;
      let d2=Infinity;
      for(let k=0;k<seam.length;k+=2){const a=points[seam[k]],b=points[seam[k+1]],dx=b[0]-a[0],dy=b[1]-a[1],den=dx*dx+dy*dy,t=den?Math.max(0,Math.min(1,((u-a[0])*dx+(v-a[1])*dy)/den)):0;d2=Math.min(d2,(u-a[0]-t*dx)**2+(v-a[1]-t*dy)**2);}
      return Math.sqrt(d2);
    });
    const maxDistance=distances.reduce((a,b)=>Math.max(a,b),0);
    // One shared index for each seam vertex, two for each interior vertex.
    const vertices=points.map(([u,v],i)=>[u,v,distances[i],1]),rear=points.map((p,i)=>{
      if(boundary.has(i))return i;
      const j=vertices.length;vertices.push([p[0],p[1],distances[i],-1]);return j;
    }),indices=[];
    for(let i=0;i<refined.length;i+=3){const a=refined[i],b=refined[i+1],c=refined[i+2];indices.push(a,b,c,rear[a],rear[c],rear[b]);}
    const minV=points.reduce((m,p)=>Math.min(m,p[1]),1),maxV=points.reduce((m,p)=>Math.max(m,p[1]),0);
    const frontOf=vertices.map((_,i)=>i);for(let i=0;i<rear.length;i++)frontOf[rear[i]]=i;
    return {vertices,indices,seam,points,maxDistance,minV,maxV,frontOf};
  }
  const cutCache=new WeakMap(); // Cached cut topology per source silhouette.
  function cut(shell,amount=1){
    if(!shell||amount<=0)return shell;
    const step=Math.max(1,Math.min(16,Math.round(amount*16)));
    let cached=cutCache.get(shell);if(!cached){cached=new Map();cutCache.set(shell,cached);}
    if(cached.has(step))return cached.get(step);
    const peak=shell.vertices.reduce((best,p)=>p[2]>best[2]+1e-10?p:best,shell.vertices[0]);
    let cutV=shell.minV+(peak[1]-shell.minV)*step/16;
    if(cutV<=shell.minV+1e-8||cutV>=shell.maxV-1e-8)return shell;
    // Avoid a plane exactly through a vertex; shared intersections remain identical.
    const rows=shell.points.map(p=>p[1]);
    while(rows.some(v=>Math.abs(v-cutV)<1e-8))cutV+=2e-8;
    const vertices=[],indices=[],mapped=new Map(),intersections=new Map(),cutKeys=[],edges=new Map(),seam=[];
    const source=shell.vertices,edgeKey=(a,b)=>a<b?a+':'+b:b+':'+a;
    function vertex(i){if(!mapped.has(i)){mapped.set(i,vertices.length);vertices.push(source[i].slice());}return mapped.get(i);}
    function cross(a,b){
      const key=edgeKey(a,b);
      if(!intersections.has(key)){
        const p=source[a],q=source[b],t=(cutV-p[1])/(q[1]-p[1]),d=p[2]+(q[2]-p[2])*t;
        const side=p[2]>0?p[3]:q[3],i=vertices.length;
        intersections.set(key,i);cutKeys[i]=edgeKey(shell.frontOf[a],shell.frontOf[b]);
        vertices.push([p[0]+(q[0]-p[0])*t,cutV,Math.max(0,d),side]);
      }return intersections.get(key);
    }
    for(let i=0;i<shell.indices.length;i+=3){
      const tri=shell.indices.slice(i,i+3),poly=[];
      for(let k=0;k<3;k++){const a=tri[k],b=tri[(k+1)%3],inside=source[a][1]>=cutV,next=source[b][1]>=cutV;if(inside)poly.push(vertex(a));if(inside!==next)poly.push(cross(a,b));}
      for(let k=1;k+1<poly.length;k++)indices.push(poly[0],poly[k],poly[k+1]);
    }
    // Pair cut-plane edges by their original UV topology, not floating point positions.
    for(let i=0;i<indices.length;i+=3)for(let k=0;k<3;k++){
      const a=indices[i+k],b=indices[i+(k+1)%3],key=edgeKey(a,b);
      if(edges.has(key))edges.delete(key);else edges.set(key,[a,b]);
    }
    const pairs=new Map(),capStart=indices.length;
    for(const [a,b] of edges.values()){
      const ka=cutKeys[a],kb=cutKeys[b];
      if(ka==null||kb==null)throw Error('Quill has an open non-cap edge.');
      const key=JSON.stringify([ka,kb].sort()),prior=pairs.get(key);
      seam.push(a,b);
      if(!prior){pairs.set(key,[a,b]);continue;}
      pairs.delete(key);
      const [c,d]=prior;
      if(cutKeys[c]!==kb||cutKeys[d]!==ka)throw Error('Quill cap winding mismatch.');
      const polygon=[b,a,d,c].filter((v,i,arr)=>v!==arr[(i+arr.length-1)%arr.length]);
      for(let j=1;j+1<polygon.length;j++)indices.push(polygon[0],polygon[j],polygon[j+1]);
    }
    if(pairs.size)throw Error('Unpaired quill cap edge.');
    // If a partial cut fell into an empty gap, keep the original shell rather than detach a lock.
    if(indices.length===capStart){cached.set(step,shell);return shell;}
    for(let i=0;i<shell.seam.length;i+=2){
      const a=shell.seam[i],b=shell.seam[i+1],ai=source[a][1]>=cutV,bi=source[b][1]>=cutV;
      if(ai&&bi)seam.push(vertex(a),vertex(b));
      else if(ai!==bi)seam.push(ai?vertex(a):cross(a,b),bi?vertex(b):cross(a,b));
    }
    const result={vertices,indices,seam,points:vertices,maxDistance:shell.maxDistance,minV:cutV,maxV:shell.maxV,cutV,capStart};
    if(cached.size>=8)cached.delete(cached.keys().next().value);cached.set(step,result);
    return result;
  }
  function cache(image){
    const templates=new Map(); // Retain at most eight resolutions per original sprite.
    return res=>{
      const n=Math.max(8,Math.min(32,Math.round(res)));
      if(templates.has(n))return templates.get(n);
      let result=build(image,n);
      // Very thin isolated artwork can fall between coarse samples.
      if(!result&&n<32)result=build(image,32);
      if(templates.size>=8)templates.delete(templates.keys().next().value);
      templates.set(n,result);return result;
    };
  }
  return {DEFAULT_RESOLUTION,MAX_TRIANGLES,build,cache,cut};
})();
