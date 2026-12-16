/* Run: node docs/tools/hair-scale-author/inflation.test.cjs */
const fs=require('node:fs'),path=require('node:path'),w={};
for(const name of ['shell.js','core.js'])new Function('window',fs.readFileSync(path.join(__dirname,name),'utf8'))(w);
console.log((function regression(S,C){
 const assert=(v,m)=>{if(!v)throw Error(m)},near=(a,b)=>Math.abs(a-b)<1e-8;
 function image(seed){const width=21,height=28,data=new Uint8Array(width*height*4);for(let y=0;y<height;y++)for(let x=0;x<width;x++){const d=Math.hypot(x-10,y-14),solid=seed===0?(Math.abs(x-10)<1.2||Math.abs(y-14)<1.2):seed===1?(d<10&&d>7):seed===2?(y>1&&y<26&&Math.abs(x-10)<(27-y)*.32):seed===3?(x<5&&y<6||x>15&&y>19):seed===4?true:Math.sin(x*1.1+seed)*Math.cos(y*.8+seed)>.35;data[(y*width+x)*4+3]=solid?255:0;}return {width,height,data};}
 function closed(shell){const edges=new Map();for(let i=0;i<shell.indices.length;i+=3){const ids=shell.indices.slice(i,i+3);assert(new Set(ids).size===3,'degenerate indices');for(let j=0;j<3;j++){const a=ids[j],b=ids[(j+1)%3],k=a<b?a+':'+b:b+':'+a;const e=edges.get(k)||[0,0];e[0]++;e[1]+=a<b?1:-1;edges.set(k,e);}}assert([...edges.values()].every(e=>e[0]===2&&e[1]===0),'each welded edge has two opposite faces');assert(shell.seam.every(i=>shell.vertices[i][2]===0),'zero displacement seam');assert(shell.vertices.some(v=>v[2]>0&&v[3]===1)&&shell.vertices.some(v=>v[2]>0&&v[3]===-1),'two bulging sides');}
 let cases=0;for(const res of [8,16,32])for(let seed=0;seed<40;seed++){const shell=S.build(image(seed),res);assert(shell,'nonempty silhouette');closed(shell);cases++;}
 const transparent=image(2);transparent.data.fill(0);assert(S.build(transparent,16)===null,'empty image');
 const cache=S.cache(image(2)),shell=cache(16);assert(cache(16)===shell,'cached topology');
 const sprite={id:'a',name:'A',weight:1,rootU:.41,rootV:.23,image:'data:image/png;base64,AA=='},head={width:.42,height:.55,center:[.02,-.03,.01]},rects={a:[.1,.2,.7,.8]};
 let mirrors=0;for(const slot of Object.keys(C.slots))for(const face of C.facesFor(slot))for(const flip of [false,true])for(const skew of [-.6,0,.8]){
   const l={sprite:'a',x:.2,y:.1,width:.3,length:.5,lift:30,flow:45,offset:.02,flip,face,group:'g'},t=C.mirrorLock(l,head),flat={...l,group:'flat'},project={kind:'hobunji_hair_scales',version:2,name:'Test',head,slot,palette:[sprite],locks:[l,t,flat],groups:[{id:'g',name:'G',settings:{baseCut:0,inflation:.8,bulgeProfile:.7,quadSkewX:skew,meshResolution:16}},{id:'flat',name:'Flat',settings:{}}],activeGroup:'g'};
   C.validate(JSON.parse(JSON.stringify(project)));const mesh=C.mesh(project,rects,()=>shell),half=shell.vertices.length*3;
   assert(mesh.inflated===2&&mesh.triangleLocks.at(-1)===2&&mesh.triangleLocks[shell.indices.length/3]===1,'mixed picking');
   assert(mesh.positions.slice(0,half).every((v,i)=>near(v,(i%3===0?-1:1)*mesh.positions[half+i])),'mirrored shell');
   const outline=C.lockOutline(head,l,sprite,slot,project.groups[0].settings,()=>shell);
   assert(outline.every((v,i)=>near(v,mesh.positions[shell.seam[Math.floor(i/3)]*3+i%3])),'outline matches seam');
   project.groups[0].settings.inflation=0;assert(C.mesh(project,rects).positions.length===36,'zero flat topology');
   mirrors++;
 }
 const bigLock={sprite:'a',x:0,y:0,width:.3,length:.5,lift:30,flow:0,offset:0,flip:false,face:1,group:'g'};
 const big={head,slot:'hairFront',palette:[sprite],locks:Array.from({length:Math.ceil(65537/shell.vertices.length)},()=>bigLock),groups:[{id:'g',settings:{baseCut:0,inflation:1}}]};
 const m=C.mesh(big,rects,()=>shell);assert(m.positions.length/3>65536&&m.indices.some(i=>i>65535),'large indices not truncated');
 return {closedSilhouettes:cases,mirrorCases:mirrors,largeVertices:m.positions.length/3};
})(w.HobunjiHairShell,w.HobunjiHairScaleCore));
