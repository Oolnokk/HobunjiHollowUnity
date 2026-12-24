/* Run: node docs/tools/hair-scale-author/batch-groups.test.cjs */
const fs=require('node:fs'),path=require('node:path'),w={};
new Function('window',fs.readFileSync(path.join(__dirname,'core.js'),'utf8'))(w);
console.log((function regression(C){
 const assert=(v,m)=>{if(!v)throw Error(m)},near=(a,b)=>Math.abs(a-b)<1e-8,copy=v=>JSON.parse(JSON.stringify(v));
 const head={width:.4,height:.55,center:[.025,0,0]},palette=[{id:'a',name:'A',weight:1,rootU:.4,rootV:.23,image:'data:image/png;base64,AA=='},{id:'b',name:'B',weight:1,rootU:.6,rootV:.3,image:'data:image/png;base64,AA=='}];
 const base={sprite:'a',x:.18,y:.16,width:.32,length:.55,lift:24,flow:30,offset:.06,flip:false,face:1,group:'g1'};
 const original={kind:'hobunji_hair_scales',version:2,name:'Batch',head,slot:'hairFront',palette,groups:[{id:'g1',name:'Short',settings:{length:.55,width:.32,inflation:.3},gradients:{length:.1}},{id:'g2',name:'Long',settings:{length:.9,width:.56,inflation:.8}},{id:'g3',name:'Empty',settings:{}},{id:'g4',name:'Other',settings:{inflation:.4}}],activeGroup:'g1',locks:[base,C.mirrorLock(base,head),{...base,sprite:'b',group:'g2',width:.56,length:.9,rootU:.65,y:-.2},{...base,group:'g4'},{...base,group:undefined}]};
 const ids=['g1','g2','g3'],get=(p,i,key)=>p.locks[i][key],snap=(p,key,gradient=false)=>C.captureGroupAdjustment(p,ids,key,C.defaults,gradient);
 const p=copy(original);
 const length=snap(p,'length'),width=snap(p,'width'),root=snap(p,'rootU'),flow=snap(p,'flow'),x=snap(p,'x');
 C.applyGroupAdjustment(p,length,.2);assert(near(get(p,0,'length'),.75)&&near(get(p,2,'length'),1.1),'equal additive lengths');assert(near(p.groups[0].settings.length,.75)&&near(p.groups[1].settings.length,1.1),'future defaults');assert(near(p.groups[2].settings.length,C.defaults.length+.2),'empty group');
 C.applyGroupAdjustment(p,width,.1);C.applyGroupAdjustment(p,length,.4);assert(near(get(p,0,'length'),.95)&&near(get(p,0,'width'),.42),'independent fields');
 C.applyGroupAdjustment(p,length,5);assert(get(p,0,'length')===5&&get(p,2,'length')===5,'clamped');
 C.applyGroupAdjustment(p,length,0);assert(near(get(p,0,'length'),.55)&&near(get(p,2,'length'),.9)&&near(get(p,0,'width'),.42),'restore one field despite saturation');assert(!Object.hasOwn(p.groups[2].settings,'length'),'restore absent setting');
 C.applyGroupAdjustment(p,root,.1);assert(near(get(p,0,'rootU'),.5)&&near(get(p,2,'rootU'),.75),'per-sprite and explicit anchors');
 C.applyGroupAdjustment(p,root,0);assert(!Object.hasOwn(p.locks[0],'rootU')&&near(get(p,2,'rootU'),.65),'restore implicit anchor');
 C.applyGroupAdjustment(p,flow,170);C.applyGroupAdjustment(p,x,4);const mirror=C.mirrorLock(p.locks[0],head);
 assert(near(mirror.x,p.locks[1].x)&&near(mirror.flow,p.locks[1].flow),'mirror after clamping and angular wrap');
 assert(p.locks[3].group==='g4'&&JSON.stringify(p.locks[3])===JSON.stringify(original.locks[3])&&JSON.stringify(p.locks[4])===JSON.stringify(original.locks[4]),'unselected and ungrouped untouched');
 const grad=snap(p,'length',true);C.applyGroupAdjustment(p,grad,.3);assert(near(p.groups[0].gradients.length,.4)&&near(p.groups[1].gradients.length,.3),'additive gradients');C.applyGroupAdjustment(p,grad,0);assert(near(p.groups[0].gradients.length,.1)&&!Object.hasOwn(p.groups[1].gradients,'length'),'gradient zero restores');
 let cases=0;
 for(const [key,[lo,hi]] of Object.entries(C.gradientRanges)){
   for(const gradient of [false,true]){
     const p=copy(original),snapshot=snap(p,key,gradient),span=hi-lo;
     for(const delta of [span*.22,-span*.4,span*2,0]){
       C.applyGroupAdjustment(p,snapshot,delta);C.validate(p);
       assert(p.groups.every((g,i)=>g.id===original.groups[i].id&&g.name===original.groups[i].name),'membership unchanged');
       assert(p.locks.every((l,i)=>l.group===original.locks[i].group),'lock membership unchanged');
       cases++;
     }
     for(const [i,g] of p.groups.entries()){assert(JSON.stringify(g.settings||{})===JSON.stringify(original.groups[i].settings||{}),'settings restoration '+key);assert(JSON.stringify(g.gradients||{})===JSON.stringify(original.groups[i].gradients||{}),'gradient restoration '+key);}
     assert(JSON.stringify(p.locks)===JSON.stringify(copy(original.locks)),'lock restoration '+key);
   }
 }
 const stale=copy(original),st=snap(stale,'length');stale.locks[0].group='g4';const before=JSON.stringify(stale);let failed=false;try{C.applyGroupAdjustment(stale,st,.2);}catch{failed=true;}assert(failed&&JSON.stringify(stale)===before,'stale snapshot atomic rejection');
 return {adjustmentCases:cases,independentFields:true,mirrors:true,emptyGroups:true,undoBaseline:true};
})(w.HobunjiHairScaleCore));
