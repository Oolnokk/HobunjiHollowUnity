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
    return {vertices,indices,seam,points,maxDistance,minV,maxV};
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
  return {DEFAULT_RESOLUTION,MAX_TRIANGLES,build,cache};
})();
