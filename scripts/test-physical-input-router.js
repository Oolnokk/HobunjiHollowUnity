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
