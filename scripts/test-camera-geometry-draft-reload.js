'use strict';
// Execute both real author mounts with persisted drafts. Before this fix the
// eager refresh attempted to read the uninitialized side / selection locals.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const store=new Map([
  ['hobunji_shoulder_view_offsets_draft_v2',JSON.stringify({profiles:{'kenkari::male':{mirror:true,left:{4:[.12,0,0]}}}})],
  ['hobunji_portrait_shrinkwrap_draft_v1',JSON.stringify({profiles:{'kenkari::male':{mirror:true,left:{4:{c:[.12,0,0],r:.2,w:1}}}}})],
]);
const context={console,performance:{now:()=>0},localStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v)}};
context.window=context;vm.createContext(context);
for(const file of ['docs/vendor/three/three.global.min.js','docs/js/portrait-torso-wrap.js','docs/js/shoulder-view-offsets.js','docs/js/portrait-shrinkwrap.js','docs/tools/camera-geometry-lab/shoulder-offset-author.js','docs/tools/camera-geometry-lab/shrinkwrap-author.js']){
  vm.runInContext(fs.readFileSync(file,'utf8'),context,{filename:file});
}
function host(){
  const children=new Map();
  return {innerHTML:'',querySelector(id){
    if(!children.has(id))children.set(id,{checked:true,value:'',textContent:'',innerHTML:'',addEventListener(){},querySelectorAll(){return [];}});
    return children.get(id);
  },querySelectorAll(){return [];}};
}
const T=context.THREE,scene=new T.Scene(),camera=new T.PerspectiveCamera(),renderer={domElement:{addEventListener(){}}};
const three={avatarModel:new T.Group()};three.avatarModel.userData={speciesId:'kenkari',gender:'male'};
const views=context.HobunjiShoulderOffsetAuthor.mount({THREE:T,three,host:host(),renderer,scene,camera});
assert.equal(views.getSide(),'left');
assert.equal(views.getDraft().profiles['kenkari::male'].left[4][0],.12);
const wrap=context.HobunjiShrinkwrapAuthor.mount({THREE:T,three,host:host(),renderer,scene,camera,views});
assert.equal(wrap.getDraft().profiles['kenkari::male'].left[4].r,.2);
assert.equal(wrap.getDraft().profiles['kenkari::male'].left[4].w,1);
console.log('Camera Geometry Lab persisted shoulder and shrinkwrap drafts mount without initialization errors.');
