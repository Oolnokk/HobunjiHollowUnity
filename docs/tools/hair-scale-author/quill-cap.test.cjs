/* Run: node docs/tools/hair-scale-author/quill-cap.test.cjs */
const fs=require('node:fs'),path=require('node:path'),w={};
for(const n of ['shell.js','core.js'])new Function('window',fs.readFileSync(path.join(__dirname,n),'utf8'))(w);
console.log((function test(S,C){
 const assert=(v,m)=>{if(!v)throw Error(m)},near=(a,b)=>Math.abs(a-b)<1e-8;
 let count=0,mirrors=0,gaps=0;
 function closed(q){const edges=new Map();for(let i=0;i<q.indices.length;i+=3){const tri=q.indices.slice(i,i+3);assert(new Set(tri).size===3,'degenerate index');for(let k=0;k<3;k++){const a=tri[k],b=tri[(k+1)%3],key=a<b?a+':'+b:b+':'+a,entry=edges.get(key)||[0,0];entry[0]++;entry[1]+=a<b?1:-1;edges.set(key,entry);}}assert([...edges.values()].every(v=>v[0]===2&&v[1]===0),'closed oriented shell');}
 for(const res of [8,16,32])for(let seed=0;seed<20;seed++){
  const width=21,height=28,data=new Uint8Array(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){const d=Math.hypot(x-10,y-14);data[(y*width+x)*4+3]=(seed===0?y>1&&y<26&&Math.abs(x-10)<(27-y)*.32:seed===1?d<10&&d>7:seed===2?Math.abs(x-10)<1.2||Math.abs(y-14)<1.2:seed===3?true:Math.sin(x*1.1+seed)*Math.cos(y*.8+seed)>.35)?255:0;}
  const sh=S.build({width,height,data},res);
  for(const amount of [.25,.5,1]){
   const q=S.cut(sh,amount);if(q===sh){assert(amount!==1,'default cut must produce cap');gaps++;continue;}
   closed(q);assert(q.indices.length>q.capStart&&q.indices.slice(q.capStart).every(i=>near(q.vertices[i][1],q.cutV)),'cap plane');
   assert(q.vertices.every(v=>v[1]>=q.cutV-1e-8),'rounded root removed');
   assert(q===S.cut(sh,amount),'cache');count++;
  }
  if(seed!==0)continue;
  const sprite={id:'a',name:'A',weight:1,rootU:.5,rootV:.2,image:'data:image/png;base64,AA=='},head={width:.4,height:.5,center:[.02,0,.01]},rect={a:[0,0,1,1]},shape={inflation:1,baseCut:1,bulgeProfile:.7,quadSkewX:.3,meshResolution:res},q=S.cut(sh,1),n=q.vertices.length*3;
  for(const slot of Object.keys(C.slots))for(const face of C.facesFor(slot))for(const lift of [-30,30,85]){
   const l={sprite:'a',x:.2,y:.1,width:.4,length:.6,lift,flow:35,offset:.05,flip:false,face,group:'g'},t=C.mirrorLock(l,head);
   const p={kind:'hobunji_hair_scales',version:2,name:'test',head,slot,palette:[sprite],locks:[l,t],groups:[{id:'g',name:'G',settings:shape}],activeGroup:'g'};
   C.validate(p);const m=C.mesh(p,rect,()=>sh),cap=q.indices.slice(q.capStart);
   assert(cap.every(i=>near(m.positions[i*3+2],face*.0002)),'cap flush');
   assert(m.positions.slice(0,n).every((v,i)=>near(v,(i%3===0?-1:1)*m.positions[n+i])),'mirror');
   assert(q.vertices.every((v,i)=>face*m.positions[i*3+2]>=.0002-1e-8),'no inward shell');
   const outline=C.lockOutline(head,l,sprite,slot,shape,()=>sh);assert(outline.every((v,i)=>near(v,m.positions[q.seam[Math.floor(i/3)]*3+i%3])),'outline');
   mirrors++;
  }
 }
 return {closedCaps:count,emptyGapFallbacks:gaps,mirrorAndFlushCases:mirrors};
})(w.HobunjiHairShell,w.HobunjiHairScaleCore));
