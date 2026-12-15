'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/js/overwear-hand-occlusion.js','utf8');
const scene = {}, parent = {parent:scene};
const frontTex={},backTex={}; // Owner portrait materials; the other actor must never be submitted.
const portrait={parent,geometry:{attributes:{skinIndex:{}},groups:[{materialIndex:0},{materialIndex:1}]},
  isSkinnedMesh:true,material:[{map:frontTex,skinning:true},{map:backTex,skinning:true}]};
const root={userData:{sourceCanvas:{width:2,height:2},backCanvas:{},frontTexture:frontTex,backTexture:backTex}};
let disposed=0, bakes=0, footFinishes=0;
const material=(options={})=>({depthTest:true,depthWrite:true,stencilWrite:false,stencilWriteMask:255,stencilFunc:1,stencilRef:0,
  stencilFuncMask:255,stencilFail:2,stencilZFail:2,stencilZPass:2,...options,dispose(){disposed++;}});
const T={FrontSide:0,AlwaysStencilFunc:1,KeepStencilOp:2,ReplaceStencilOp:3,ZeroStencilOp:4,NotEqualStencilFunc:5,
  MeshBasicMaterial:class{constructor(options){Object.assign(this,material(options));}}};
const gates=[]; // Control asynchronous wardrobe bakes so stale work cannot win.
const canvas=()=>({alpha:0,getContext(){return {getImageData:()=>({data:Uint8Array.of(0,0,0,this.alpha)})};}});
const window={document:{createElement:canvas},PNGPlaneAvatar:{
  makePortraitTexture:()=>({dispose(){disposed++;}}),makeVariantCanvas:c=>c,portraitFaceMeshes:()=>[portrait]},
  NpcAvatarPreview:{renderProfileToCanvas(c,profile,opts){
    assert.equal(opts.onlyOverwear,true);bakes++;
    const complete=()=>{c.alpha=profile.alpha??255;c.hobunjiOverwearOnly=true;};
    if(profile.defer)return new Promise(resolve=>gates.push(()=>{complete();resolve();}));
    complete();return Promise.resolve();
  }},
  PantsGarmentRenderer:{finishFootOcclusion(){footFinishes++;window.HobunjiOverwearHandOcclusion.finish();}}
};
vm.runInNewContext(source,{window});
const M=window.HobunjiOverwearHandOcclusion;
const coat={armCosmetic:{id:'coat',slot:'overwear'}};
const rig=M.create(T,root,null);
const wing={},m=material();rig.attach(wing);rig.attach(wing);
const draws=[];let stencil=0,failRelease=false;
const gpu={stencil:true,drawObjectNow(obj,mat,_scene,_camera,group){
  assert.equal(obj,portrait,'only owner portrait');
  assert.equal(mat.colorWrite,false);assert.equal(mat.depthWrite,false);
  draws.push([group.materialIndex,mat.stencilZPass,mat.skinning]);
  if(failRelease&&mat.stencilZPass===4)return false;
  stencil=mat.stencilZPass===3?2:0;return true;
}};
const before=(renderer=gpu)=>wing.onBeforeRender(renderer,scene,{},null,m,null);
const after=()=>wing.onAfterRender();
(async()=>{
  before();after();assert.equal(draws.length,0);assert.equal(footFinishes,0,'bare wing avoids extra work');
  assert.equal(await rig.refresh(coat),true);assert.equal(bakes,2);
  const previewFaces=M.previewFaces(root,scene);
  assert.equal(previewFaces.length,2,'fragment preview uses both exact owner mask groups');
  assert.equal(previewFaces[0].mesh,portrait);assert.equal(previewFaces[0].face.stamp.map,previewFaces[0].face.texture);
  root.userData.hobunjiPreviewDisableOverwearStencil=true;
  before();after();assert.equal(draws.length,0,'lab can isolate the original wing independently of mask readiness');
  delete root.userData.hobunjiPreviewDisableOverwearStencil;
  before();assert.equal(stencil,2);assert.equal(m.stencilFunc,5);assert.equal(m.depthWrite,true);
  after();assert.equal(stencil,0);assert.equal(m.stencilWrite,false);
  assert.deepEqual(draws,[[0,3,true],[1,3,true],[0,4,true],[1,4,true]]);
  before();M.finish();assert.equal(stencil,0);assert.equal(m.stencilWrite,false,'interrupted render restores material');after();
  assert.equal(bakes,2,'no per-frame alpha bakes');
  before({...gpu,stencil:false});after();assert.equal(draws.length,8,'stencil-less renderer falls back');
  m.stencilWrite=true;m.stencilFunc=5;before();after();assert.equal(draws.length,8,'existing stencil comparison preserved');
  m.stencilWrite=false;m.stencilFunc=1;
  const obsolete=rig.refresh({...coat,defer:true});
  await rig.refresh(null);for(const complete of gates)complete();
  assert.equal(await obsolete,false);assert.equal(rig.debug().status,'none');
  before();after();assert.equal(draws.length,8,'late bake cannot restore unequipped clothing');
  assert.equal(await rig.refresh({...coat,alpha:0}),false);assert.equal(rig.debug().status,'empty');
  before();after();assert.equal(draws.length,8,'empty masks cost no submissions');
  assert.equal(await rig.refresh(coat),true);before();failRelease=true;after();
  assert.equal(m.stencilWrite,false);assert.equal(window.HobunjiOwnerStencilUnsafeRenderers.has(gpu),true,'failed GPU release quarantines shared bit');
  const count=draws.length;before();after();assert.equal(draws.length,count,'unsafe renderer does not borrow bit again');
  rig.dispose();assert.equal(M.previewFaces(root,scene).length,0,'disposed owner exposes no masks');assert.equal(disposed,12,'each completed nonempty pair releases both textures and four materials');
  console.log('Overwear hand stencil ownership, cleanup, empty and stale masks: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
