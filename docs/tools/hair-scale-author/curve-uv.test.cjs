/* Run: node docs/tools/hair-scale-author/curve-uv.test.cjs */
const fs=require('node:fs'),path=require('node:path'),w={};
for(const n of ['shell.js','core.js'])new Function('window',fs.readFileSync(path.join(__dirname,n),'utf8'))(w);
console.log((function regression(S,C){
 const assert=(ok,m)=>{if(!ok)throw Error(m)},near=(a,b)=>Math.abs(a-b)<1e-8;
 const width=24,height=32,data=new Uint8Array(width*height*4);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(y>1&&y<30&&Math.abs(x-11.5)<(32-y)*.34)data[(y*width+x)*4+3]=255;
 const source=S.build({width,height,data},16),cap=S.cut(source,1);
 const sprite={id:'a',name:'A',weight:1,rootU:.5,rootV:.2,image:'data:image/png;base64,AA=='},head={width:.4,height:.5,center:[.02,0,0]},rect={a:[.1,.1,.9,.9]};
 const baseShape={inflation:1,baseCut:1,bulgeProfile:1,meshResolution:16};
 const base={sprite:'a',x:.2,y:.1,width:.4,length:.6,lift:40,flow:35,offset:.04,flip:false,face:1,group:'g'};
 const project=(slot,locks,settings,gradients={})=>({kind:'hobunji_hair_scales',version:2,name:'Test',head,slot,palette:[sprite],locks,groups:[{id:'g',name:'G',settings,gradients}],activeGroup:'g'});
 assert(near(C.curveAt(0,.4,-.6),0)&&near(C.curveAt(.5,.4,-.6),.4)&&near(C.curveAt(1,.4,-.6),-.6),'spline interpolates control points');
 let cases=0;
 for(const slot of Object.keys(C.slots))for(const face of C.facesFor(slot))for(const flip of [false,true])for(const pointiness of [-.8,.8]){
   const l={...base,face,flip},t=C.mirrorLock(l,head),shape={...baseShape,curveSideMid:.35,curveSideTip:-.45,curveDepthMid:-.4,curveDepthTip:.6,pointiness,outlineProtect:1};
   const p=project(slot,[l,t],shape);C.validate(JSON.parse(JSON.stringify(p)));
   const a=C.mesh(project(slot,[l],baseShape),rect,()=>source),m=C.mesh(p,rect,()=>source),n=cap.vertices.length*3;
   assert(m.positions.slice(0,n).every((v,i)=>near(v,(i%3===0?-1:1)*m.positions[n+i])),'curved mirror');
   assert(cap.indices.slice(cap.capStart).every(i=>[0,1,2].every(k=>near(m.positions[i*3+k],a.positions[i*3+k]))),'base unchanged');
   assert(cap.vertices.every((v,i)=>face*m.positions[i*3+2]>=0),'no penetration');
   assert(m.positions.slice(0,n).some((v,i)=>!near(v,a.positions[i])),'curve changes geometry');
   const out=C.lockOutline(head,l,sprite,slot,shape,()=>source);
   assert(out.every((v,i)=>near(v,m.positions[cap.seam[Math.floor(i/3)]*3+i%3])),'outline matches');
   assert(m.triangleLocks.length===m.indices.length/3&&m.triangleLocks.at(-1)===1,'picking');
   const flat=C.mesh(project(slot,[l],{...shape,inflation:0}),rect,()=>source);
   assert(flat.positions.length===source.points.length*3&&flat.indices.length===source.indices.length/2&&flat.inflated===0,'flat one sheet');
   assert(flat.positions.every(Number.isFinite),'flat finite');
   cases++;
 }
 // Solid rectangle: at the edge, UV increments must be larger than the
 // same geometric increments at the middle. The physical outline is thinner.
 const solid=S.build({width:8,height:8,data:new Uint8Array(8*8*4).fill(255)},16),uv=S.remapUVs(solid,1);
 const at=(x,y)=>{const i=solid.vertices.findIndex(v=>near(v[0],x)&&near(v[1],y));assert(i>=0,'grid point');return uv[i*2];};
 assert(at(1/16,.5)-at(0,.5)>at(.5,.5)-at(7/16,.5),'edge UV density greater');
 assert(near(at(0,.5),0)&&near(at(1,.5),1),'fixed edges');
 assert(S.remapUVs(solid,0)===null,'zero UV remap');
 let uvCases=0;
 for(const mesh of [source,cap,solid])for(const strength of [.25,.5,1]){
   const uv=S.remapUVs(mesh,strength);assert(uv===S.remapUVs(mesh,strength),'cache reuse');
   const seen=new Map();for(let i=0;i<mesh.vertices.length;i++){const [u,v,d]=mesh.vertices[i],x=uv[i*2],y=uv[i*2+1],key=u+':'+v;
     assert(Number.isFinite(x)&&Number.isFinite(y)&&x>=0&&x<=1&&y>=0&&y<=1,'UV atlas bounds');
     if(d<=1e-10)assert(near(x,u)&&near(y,v),'alpha seam unchanged');
     if(seen.has(key)){const p=seen.get(key);assert(near(x,p[0])&&near(y,p[1]),'both sheets same UV');}else seen.set(key,[x,y]);
   }uvCases++;
 }
 const l={...base},p=project('hairFront',[l],{...baseShape,curveSideMid:.5,curveSideTip:.4,curveDepthMid:.2,pointiness:.9});
 const m=C.mesh(p,rect,()=>source),plain=C.mesh(project('hairFront',[l],{...p.groups[0].settings,pointiness:0}),rect,()=>source);
 const t=.8,centers=S.centers(cap);
 let narrowed=0;for(let i=0;i<cap.vertices.length;i++){const [u,v]=cap.vertices[i];if((v-cap.cutV)/(cap.maxV-cap.cutV)<t||Math.abs(u-centers[i])<.001)continue;
   const j=cap.vertices.findIndex(w=>near(w[1],v)&&Math.abs(w[0]-u)>.01&&near(w[2],0));
   if(j<0)continue;
   const right=[Math.cos(l.flow*Math.PI/180),Math.sin(l.flow*Math.PI/180)];
   const span=a=>Math.abs((a.positions[i*3]-a.positions[j*3])*right[0]+(a.positions[i*3+1]-a.positions[j*3+1])*right[1]);
   assert(span(m)<=span(plain)+1e-8,'tip narrowed');narrowed++;
 }
 assert(narrowed>0,'pointiness tested');
 return {curvatureMirrorCases:cases,uvCases,narrowedSections:narrowed};
})(w.HobunjiHairShell,w.HobunjiHairScaleCore));
