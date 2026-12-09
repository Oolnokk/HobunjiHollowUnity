#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const listeners = new Map(); // Simulated browser lifecycle events.
const window = {addEventListener(name, callback) {listeners.set(name, callback);}};
const document = {hidden:false,addEventListener(name, callback) {listeners.set(name, callback);}};
vm.runInNewContext(fs.readFileSync('docs/js/world-action-input-claims.js','utf8'), {window,document,console});
const router = window.GameplayInputRouter; // Actual production router.
assert.equal(router, window.WorldActionInputClaims);
const edges = []; // Captures each dispatched physical edge.
const execute = (id,phase,detail) => {edges.push([id,phase,detail.source]);};
const route = (id,phase,source,executor=execute) => router.routePhysical(id,phase,{source},executor);
assert.equal(route('action1','press','keyboard:KeyA'),true);
assert.equal(route('action2','press','keyboard:KeyA'),true);
assert.equal(route('action2','release','keyboard:KeyA'),true);
assert.equal(route('action2','release','keyboard:KeyA'),false);
assert.equal(JSON.stringify(edges),JSON.stringify([['action1','press','keyboard:KeyA'],['action1','release','keyboard:KeyA']]));
assert.equal(route('dodge','press','touch:7'),true);
assert.equal(route('jump','press','controller:0'),true);
router.cancelPhysical('controller:');
assert.equal(router.hasPhysical('touch:7'),true);
assert.equal(router.hasPhysical('controller:0'),false);
assert.equal(edges.at(-1)[1],'cancel');
listeners.get('blur')();
assert.equal(router.hasPhysical('touch:7'),false);
assert.equal(edges.at(-1)[1],'cancel');
assert.equal(route('action3','press','mouse:2',()=>false),false);
assert.equal(router.hasPhysical('mouse:2'),false);
let presses=0, releases=0; // Claim callbacks must retain ownership across disappearance.
router.setClaims('door',[{actionId:'action3',onPress(){presses++;},onRelease(){releases++;}}]);
const claim=(id,phase,detail)=>router.route(id,phase,detail);
assert.equal(route('action3','press','mouse:2',claim),true);
router.clearClaims('door');
assert.equal(route(null,'release','mouse:2'),true);
assert.equal(presses,1);
assert.equal(releases,1);
assert.equal(router.snapshot().physicalPresses.length,0);
console.log('ok: shared physical input ownership, remap, cancellation and claims');

// Specialized gesture adapters retain their original source and share the same cancellation path.
const gestureListeners = new Map();
const target = {addEventListener(type, callback){gestureListeners.set(type,callback);}};
const gestureEdges = [];
router.bindPointerGesture(target,'toolSelect','test-tool',{
  press(event){gestureEdges.push(['press',event.pointerId]);},
  move(event){gestureEdges.push(['move',event.pointerId]);},
  release(event){gestureEdges.push(['release',event.pointerId]);},
  cancel(event){gestureEdges.push(['cancel',event.pointerId]);},
});
gestureListeners.get('pointerup')({pointerId:4});
assert.equal(gestureEdges.length,0);
gestureListeners.get('pointerdown')({pointerId:4});
gestureListeners.get('pointermove')({pointerId:5});
gestureListeners.get('pointermove')({pointerId:4});
router.cancelPhysical('test-tool:');
gestureListeners.get('pointerup')({pointerId:4});
assert.equal(JSON.stringify(gestureEdges),JSON.stringify([['press',4],['move',4],['cancel',4]]));
assert.equal(router.snapshot().physicalPresses.length,0);
let tapEdges=[];
router.tapPhysical('interact',{source:'test-tap'},(id,phase)=>tapEdges.push(id+':'+phase));
assert.equal(tapEdges.join(','),'interact:press,interact:release');
console.log('ok: shared gesture and tap adapters');

const exclusiveEdges=[];
const exclusiveExecutor=(id,phase,detail)=>exclusiveEdges.push([id,phase,detail.source]);
assert.equal(router.routePhysical('action1','press',{source:'mouse:0',exclusive:true},exclusiveExecutor),true);
assert.equal(router.routePhysical('action1','press',{source:'touch-arch:7',exclusive:true},exclusiveExecutor),false);
assert.equal(router.tapPhysical('action1',{source:'mouse:0',exclusive:true},exclusiveExecutor),false,'tap cannot release an existing hold');
assert.equal(router.routePhysical(null,'release',{source:'touch-arch:7'}),false);
assert.equal(router.hasPhysical('mouse:0'),true);
router.routePhysical(null,'cancel',{source:'mouse:0'});
assert.equal(router.routePhysical('action1','press',{source:'touch-arch:7',exclusive:true},exclusiveExecutor),true);
router.routePhysical(null,'release',{source:'touch-arch:7'});
assert.equal(exclusiveEdges.map(x=>x.join(':')).join(','),'action1:press:mouse:0,action1:cancel:mouse:0,action1:press:touch-arch:7,action1:release:touch-arch:7');
assert.equal(router.snapshot().exclusiveActionOwners.length,0);
let recoveryEdges=[];
try{router.routePhysical('action2','press',{source:'throwing-press',exclusive:true},(id,phase)=>{recoveryEdges.push(phase);if(phase==='press')throw Error('press failed');});}catch(error){assert.equal(error.message,'press failed');}
assert.equal(recoveryEdges.join(','),'press,cancel');
assert.equal(router.hasPhysical('throwing-press'),false);
assert.equal(router.snapshot().exclusiveActionOwners.length,0);
console.log('ok: exclusive action ownership, synthetic-tap isolation and throwing press recovery');

const trace = []; // Optional recorder must never alter input ownership or callback results.
window.GameplayHitchRecorder = {
  isEnabled:()=>true,
  beginActivity(label){trace.push('start:'+label);return label;},
  endActivity(token){trace.push('end:'+token);}
};
router.setClaims('trace-door',[{actionId:'interactB',onPress(){trace.push('claim');}}]);
assert.equal(route('interactB','press','controller:Button3',claim),true);
assert.equal(route(null,'release','controller:Button3'),true);
assert.ok(trace.includes('start:input: controller:Button3 press -> interactB'));
assert.ok(trace.includes('start:input claim: trace-door interactB press'));
assert.ok(trace.includes('end:input: controller:Button3 release -> interactB'));
assert.equal(trace.filter(x=>x==='claim').length,1);
router.clearClaims('trace-door');
window.GameplayHitchRecorder.beginActivity=()=>{throw Error('recorder unavailable');};
window.GameplayHitchRecorder.endActivity=()=>{throw Error('recorder unavailable');};
assert.equal(route('action1','press','controller:Button3'),true);
assert.equal(route(null,'release','controller:Button3'),true);
assert.equal(router.hasPhysical('controller:Button3'),false);
console.log('ok: opt-in physical and claim trace is transparent to input');
