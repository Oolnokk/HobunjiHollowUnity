/* Run: node docs/tools/hair-scale-author/height-gradients.test.cjs */
const fs=require('node:fs'),path=require('node:path'),w={};
for(const n of ['shell.js','core.js'])new Function('window',fs.readFileSync(path.join(__dirname,n),'utf8'))(w);
console.log((function regression(S,C){
 const check=(v,m)=>{if(!v)throw Error(m)},near=(a,b)=>Math.abs(a-b)<1e-8;
 const sprite={id:'a',name:'A',rootU:.5,rootV:.23,weight:1,image:'data:image/png;base64,AA=='},head={width:.42,height:.55,center:[.02,0,.015]},rect={a:[.1,.1,.9,.9]},data=new Uint8Array(16*20*4);
 for(let y=0;y<20;y++)for(let x=0;x<16;x++)if(y>0&&y<19&&Math.abs(x-7.5)<(20-y)*.37)data[(y*16+x)*4+3]=255;
 const cache=S.cache({width:16,height:20,data}),shell=cache(16);
 const shape={inflation:1,baseWrap:.3,bulgeProfile:1,meshResolution:16,quadSkewX:.2};
 const base={sprite:'a',x:.17,y:.3,width:.45,length:.8,lift:30,flow:35,offset:.06,flip:false,face:1,group:'g',rootU:.5,rootV:.23};
 const project=(locks,settings=shape,gradients={},slot='hairFront')=>({kind:'hobunji_hair_scales',version:2,name:'Test',head,slot,palette:[sprite],locks,groups:[{id:'g',name:'G',settings,gradients}],activeGroup:'g'});
 const resolve=(p,l)=>C.effectiveGeometry(head,l,sprite,C.groupContexts(p).get('g'));
 let gradients=0;
 for(const [key,[lo,hi]] of Object.entries(C.gradientRanges)){
   if(key==='jitter')continue;
   const v=(lo+hi)/2,shapeKey=Object.hasOwn(C.shellDefaults,key)||key==='quadSkewX',slope=(hi-lo)*.4;
   const top={...base,y:.4},bottom={...base,y:-.4};
   if(!shapeKey&&key!=='y'){top[key]=v;bottom[key]=v;}
   const gshape=shapeKey?{...shape,[key]:key==='meshResolution'?17:v}:shape;
   for(const sign of [-1,1]){
     const p=project([bottom,top],gshape,{[key]:slope*sign});
     const before=JSON.stringify(p),a=resolve(p,top),b=resolve(p,bottom),av=shapeKey?a.shape[key]:a.lock[key],bv=shapeKey?b.shape[key]:b.lock[key];
     if(key==='flow')check(C.wrap(av-bv)*sign>0,'flow direction');
     else if(key==='y')check(near(av-bv,.8+slope*sign),'root Y gradient');
     else check((av-bv)*sign>0,'gradient direction '+key);
     check(JSON.stringify(p)===before,'no source mutation');gradients++;
   }
 }
 const single=project([base],{...shape,meshResolution:17},{meshResolution:24,length:2});
 const singleResult=resolve(single,base);check(singleResult.shape.meshResolution===17&&singleResult.lock.length===base.length,'single-height neutral');
 const unset=project([base],shape,{});check(resolve(unset,base).lock===base,'no-gradient compatibility');
 check(C.jitterAtHeight({jitter:.45},.6,.4,-.4,.4).jitter>.45&&C.jitterAtHeight({jitter:.45},.6,-.4,-.4,.4).jitter<.45,'jitter gradient');
 let mirror=0,wrap=0;
 for(const slot of Object.keys(C.slots))for(const face of C.facesFor(slot)){
   const l={...base,face},t=C.mirrorLock(l,head),bottom={...l,y:-.3},bt=C.mirrorLock(bottom,head);
   const grad={length:.3,width:.15,lift:20,flow:25,quadSkewX:.3,inflation:.4,baseWrap:.15,offset:.015,x:.07,y:.08,rootU:.1,rootV:.06,bulgeProfile:.2};
   const p=project([l,t,bottom,bt],shape,grad,slot);C.validate(JSON.parse(JSON.stringify(p)));
   const m=C.mesh(p,rect,(id,n)=>cache(n)),count=shell.vertices.length*3;
   check(m.positions.slice(0,count).every((v,i)=>near(v,(i%3===0?-1:1)*m.positions[count+i])),'mirror gradient and base wrap '+slot);
   const top=resolve(p,l),out=C.lockOutline(head,top.lock,sprite,slot,top.shape,()=>shell);
   check(out.every((v,i)=>near(v,m.positions[shell.seam[Math.floor(i/3)]*3+i%3])),'outline uses effective geometry');
   const unwrapped=project([l],{...shape,baseWrap:0},{},slot),wrapped=project([l],shape,{},slot);
   const a=C.mesh(wrapped,rect,()=>shell),b=C.mesh(unwrapped,rect,()=>shell);
   const baseIndices=shell.vertices.map((v,i)=>v[1]<=l.rootV?i:-1).filter(i=>i>=0);
   check(baseIndices.length>0&&baseIndices.every(i=>face*a.positions[i*3+2]>0&&Math.abs(a.positions[i*3+2])<.001),'base on actual head plane '+slot);
   const end=Math.max(l.rootV,shell.minV+.12*(shell.maxV-shell.minV));const tipStart=end+(shell.maxV-end)*shape.baseWrap;
   check(shell.vertices.every((v,i)=>v[1]<tipStart||[0,1,2].every(k=>near(a.positions[i*3+k],b.positions[i*3+k]))),'free tips unchanged');
   check(a.indices.length===b.indices.length&&a.indices.every((v,i)=>v===b.indices[i]),'welded topology preserved');mirror++;wrap++;
 }
 for(const gradients of [{length:6},{unknown:.1},{flow:'10'},{width:NaN}]){
   let failed=false;try{C.validate(project([base],shape,gradients));}catch{failed=true;}check(failed,'reject invalid gradients');
 }
 return {gradientDirections:gradients,mirrorCases:mirror,wrappedSurfaces:wrap};
})(w.HobunjiHairShell,w.HobunjiHairScaleCore));
