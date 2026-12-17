/* Standalone regression: node docs/tools/hair-scale-author/quad-skew.test.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const w = {};
new Function('window', fs.readFileSync(path.join(__dirname,'core.js'),'utf8'))(w);
const C = w.HobunjiHairScaleCore;
(function(C){
 const assert=(ok,m)=>{if(!ok)throw Error(m)},near=(a,b)=>Math.abs(a-b)<1e-9;
 const head={width:.42,height:.55,center:[.02,-.03,.01]},fit={width:.42,height:.55},n=C.MASK_SIZE;
 const sprite={id:'a',name:'A',rootU:.37,rootV:.24,weight:1,image:'data:image/png;base64,AA=='},palette=[sprite],opaque={1:new Uint8Array(n*n).fill(1),[-1]:new Uint8Array(n*n).fill(1)},rects={a:[0,0,1,1]};
 let cases=0;
 for(const slot of Object.keys(C.slots))for(const face of C.facesFor(slot))for(const flow of [-150,0,67])for(const flip of [false,true])for(const skew of [-1,-.4,0,.5,1]){
   const a={sprite:'a',x:.22,y:.1,width:.4,length:.65,lift:35,flow,offset:.05,flip,face,group:'g',twin:false,rootU:.31,rootV:.19},t=C.mirrorLock(a,head);
   const q=C.corners(head,a,sprite,slot,skew),m=C.corners(head,t,sprite,slot,skew),base=C.corners(head,a,sprite,slot);
   const {root,right}=C.basis(head,a,slot),u=a.rootU,v=a.rootV;
   const anchor=q[0].map((_,i)=>q[0][i]*(1-u)*(1-v)+q[1][i]*u*(1-v)+q[2][i]*u*v+q[3][i]*(1-u)*v);
   assert(anchor.every((x,i)=>near(x,root[i])),'anchor fixed');
   assert(q.every((p,i)=>near(p[0],-m[i][0])&&near(p[1],m[i][1])&&near(p[2],m[i][2])),'exact mirror');
   const expected=(1-v)*a.length*head.width*skew;
   assert(q[2].every((x,i)=>near(x-base[2][i],right[i]*expected)),'shear displacement');
   const other={...a,group:'other'},un={...a};delete un.group;
   const project={kind:'hobunji_hair_scales',version:2,name:'Test',head,slot,palette,locks:[a,t,other,un],groups:[{id:'g',name:'G',settings:{quadSkewX:skew}},{id:'other',name:'Other',settings:{}}],activeGroup:'g'};
   C.validate(JSON.parse(JSON.stringify(project)));
   const mesh=C.mesh(project,rects);
   assert(mesh.positions.slice(0,24).every((x,i)=>near(x,[...q.flat(),...m.flat()][i])),'mesh and corners match');
   assert(mesh.positions.slice(24).every((x,i)=>near(x,[...base.flat(),...base.flat()][i])),'other groups unchanged');
   assert(mesh.indices.length===24&&mesh.uvs.length===32,'topology unchanged');
   const stamp=C.makeStamp({head,fit,settings:C.defaults,palette,slot,face,x:.18,y:.1,symmetric:true,seed:4,group:'g',opaque});
   assert(stamp.length===2&&stamp.every(l=>l.group==='g'),'future stamps inherit group');
   const fresh={...project,locks:stamp},stamped=C.mesh(fresh,rects);
   assert(stamped.positions.every((x,i)=>near(x,stamp.flatMap(l=>C.corners(head,l,sprite,slot,skew).flat())[i])),'new stamps shear');
   cases++;
 }
 const legacy={kind:'hobunji_hair_scales',version:2,name:'Legacy',head,slot:'hairFront',palette,locks:[],groups:[{id:'g',name:'G',settings:{}}],activeGroup:'g'};
 C.validate(legacy);assert(C.groupSkews(legacy).get('g')===0,'legacy default');
 for(const val of [-1.01,1.01,NaN,'0.5']){let bad=false;try{C.validate({...legacy,groups:[{id:'g',name:'G',settings:{quadSkewX:val}}]});}catch{bad=true;}assert(bad,'reject invalid skew');}
 return cases;
})(C);
