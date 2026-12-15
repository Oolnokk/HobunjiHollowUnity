'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const frames = []; // Creator status/face-view RAF is independent of actual renderer submission.
const listeners = new Map();
const timers = [];
const root = { rotation: { y: -0.18 }, updateMatrixWorld() {} };
class Vec {
  constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z})}
  set(x,y,z){Object.assign(this,{x,y,z});return this}
  clone(){return new Vec(this.x,this.y,this.z)}
  copy(v){return this.set(v.x,v.y,v.z)}
}
const camera = {isCamera:true,position:new Vec(9,8,7),quaternion:new Vec(1,2,3),layers:{mask:1,set(n){this.mask=1<<n}},lookAt(){this.quaternion.set(0,0,0)},updateMatrixWorld(){}};
const scene = {overrideMaterial:null};
const draws=[];
let throwOnDraw=false;
function Renderer(){}
Renderer.prototype.render=function(_s,c){draws.push([root.rotation.y,c.position.y,c.layers.mask]);if(throwOnDraw)throw Error('render failure')};
const native=Renderer.prototype.render;
const win={THREE:{WebGLRenderer:Renderer}};
const context={window:win,document:{addEventListener(type,fn){listeners.set(type,fn)}},requestAnimationFrame:fn=>frames.push(fn),setTimeout:fn=>timers.push(fn)};
vm.createContext(context);
vm.runInContext(fs.readFileSync('docs/js/onboarding-character-creation-camera-composition.js','utf8'),context);
const owner=fs.readFileSync('docs/js/onboarding-character-creation-redesign.js','utf8');
const start=owner.indexOf('  function renderPreviewFrame(sceneState)');
const end=owner.indexOf('\n  }',start)+4;
assert(start>=0&&end>start);
vm.runInContext(owner.slice(start,end),context);
const renderer=new Renderer();
const state={renderer,scene,camera,root,shellOutlineMaterial:{}};
for(let i=0;i<11;i++)frames.shift()();
assert.equal(Renderer.prototype.render,native);
context.renderPreviewFrame(state);
assert.equal(draws.length,2);
assert(Math.abs(draws[0][0]-Math.PI/18)<1e-10);
assert.deepEqual(draws[0].slice(0,2),draws[1].slice(0,2),'both passes share exact camera and yaw');
assert.equal(draws[1][2],2);
assert.equal(root.rotation.y,-.18);
assert.equal(camera.position.y,8);
assert.equal(camera.layers.mask,1);
root.rotation.y+=.5;
context.renderPreviewFrame(state);
assert(Math.abs(draws[2][0]-(Math.PI/18+.5))<1e-10);
throwOnDraw=true;
assert.throws(()=>context.renderPreviewFrame(state),/render failure/);
assert.equal(camera.position.y,8);
assert.equal(root.rotation.y,.32);
throwOnDraw=false;
listeners.get('hobunjiPlayerReady')();timers.shift()();
context.renderPreviewFrame(state);
assert.equal(draws.at(-1)[0],root.rotation.y,'closed creator does not apply composition');
listeners.get('hobunji-creator-session')({detail:{phase:'open'}});
context.renderPreviewFrame(state);
assert(Math.abs(draws.at(-1)[0]-(Math.PI/18+.5))<1e-10,'grooming reopen re-arms composition');
assert.equal(Renderer.prototype.render,native);
console.log('Creator direct two-pass composition, drag, failure restore and reopen passed.');
