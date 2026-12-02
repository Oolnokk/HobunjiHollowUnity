#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const read=name=>fs.readFileSync('docs/js/'+name+'.js','utf8');
let polls=0,reads=0,dev=false,pending=true; // Hardware, binding and gate state for the real runtime.
const buttons=Array.from({length:16},()=>({pressed:false,touched:false,value:0}));
buttons[0]={pressed:true,touched:true,value:1};
const pad={index:0,id:'fixture',connected:true,buttons,axes:[.8,0,0,0]};
const native=()=>{polls++;return [pad];};
const navigator={getGamepads:native};
const document={readyState:'complete',hidden:false,hasFocus:()=>true,addEventListener(){},getElementById:id=>id==='settingDevMode'?{checked:dev}:null};
const window={RuntimeFrameScheduler:{register(){return ()=>{};}},addEventListener(){},dispatchEvent(){},setTimeout(){return 0;},
  SCRATCHBONES_CONFIG:{game:{input:{actions:[]}}},
  __climbDebug:{getPendingSpotTransition:()=>pending?{target:'zone',targetMapId:'map_eastern_mire'}:null},
  InputBindings:{getCurrentBindings(){reads++;return {controller:{action3:'Button0'}};}}};
const context=vm.createContext({window,document,navigator,performance:{now:()=>100},console,
  localStorage:{getItem(){throw Error('initialized live bindings must avoid storage');}},CustomEvent:class{},clearTimeout(){}});
for(const name of ['controller-input','dev-zone-gate'])vm.runInContext(read(name),context,{filename:name});
const C=window.ControllerInput;
assert.equal(navigator.getGamepads,native,'runtime gate never replaces native polling');
C.pumpFrame(100);
assert.equal(polls,1);
assert.equal(reads,1);
assert.equal(C.frame().rawPads[0],pad);
assert.equal(C.frame().rawPads[0].buttons[0].value,1);
assert.equal(C.frame().pads[0].buttons[0].value,0);
assert.equal(C.frame().pads[0].axes[0],.8);
assert.equal(C.frame().isDown('Button0'),false);
const filter=pads=>pads.map(p=>C.projectPad(p,{axes:[0,0,0,0]})); // Preview-like mask.
const old=C.registerPadFilter('fixture',filter);
const current=C.registerPadFilter('fixture',filter);
assert.equal(old(),false,'re-registering the same callback creates a new owner identity');
C.pumpFrame(116);
assert.equal(polls,2,'multiple filters still poll hardware only once per frame');
assert.equal(C.frame().pad.buttons[0].value,0,'button and axis masks compose');
assert.equal(C.frame().move.magnitude,0);
assert.equal(C.frame().rawPads[0].axes[0],.8);
assert(current());
dev=true;
C.pumpFrame(132);
assert.equal(C.frame().pad,pad);
assert.equal(C.frame().isDown('Button0'),true);
pending=false;
dev=false;
C.pumpFrame(148);
assert.equal(C.frame().pad,pad);
assert.equal(reads,2,'inactive gates do not resolve or load bindings');
const remove=C.registerPadFilter('broken',()=>{throw Error('fixture');});
C.pumpFrame(164);
assert.equal(C.frame().pad,null,'broken mask does not leak blocked input');
assert.equal(C.getDebug().padFilters.find(f=>f.name==='broken').errors,1);
assert(remove());
C.pumpFrame(180);
assert.equal(C.frame().pad,pad);
assert.equal(polls,6);
console.log('controller pad masks: one poll, composed controls, original input, live remaps, disposal and fail-closed behavior passed');
