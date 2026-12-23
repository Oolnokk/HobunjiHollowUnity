'use strict';
// Authored picking patterns resolve roles against a voice table and follow the sounding meter.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../docs/js/picking-patterns.js'),'utf8'),{window});
const api = window.PickingPatterns;
const plain = value => JSON.parse(JSON.stringify(value)); // Strips the vm realm's prototypes for deep comparison.

assert.equal(api.normalize({id:'arp-forward-8',steps:[{}]}),null,'authored patterns cannot shadow built-in figures');
assert.equal(api.normalize({id:'custom:x',division:3,cycle:'bar',steps:[{}]}).division,2,'bar cycles keep a drift-free subdivision');
const pattern = api.normalize({id:'custom:x',name:'T',division:2,cycle:'bar',steps:[{voices:['melody','low','bogus']},{strum:'up',accent:'soft'},{}]});
const table = {melody:60,low:48};
const meter = {measureQuarterBeats:3.5,quarterUnitsPerBeat:.5,groupStarts:[0,2,4]}; // 7/8
const steps = plain(api.compile(pattern,table,meter));
assert.equal(steps.length,7,'the figure fills one 7/8 bar');
assert.deepEqual(steps[0],{type:'chord',midis:[60,48],strum:'',velocity:1});
assert.deepEqual(steps[1],{type:'chord',midis:[],strum:'up',velocity:.5});
assert.deepEqual(steps[2],{type:'rest'});
assert.deepEqual(plain(api.describe(steps,table))[0].voices,['melody','low'],'compiled chords copy back to the same roles');
assert.equal(api.compile({...pattern,cycle:'pattern'},table,meter).length,3,'pattern cycles keep their own length');
console.log('Picking pattern format passed.');
