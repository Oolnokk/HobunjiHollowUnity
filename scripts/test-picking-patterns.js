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
const pattern = api.normalize({id:'custom:x',name:'T',steps:[{voices:['mel','r0','bogus']},{voices:['f1'],accent:'soft'},{}]});
const table = {mel:60,r0:48,f1:67};
const meter = {measureQuarterBeats:3,quarterUnitsPerBeat:1,groupStarts:[0]};
const steps = plain(api.compile(pattern,table,meter));
assert.equal(steps.length,12,'a 3/4 bar is twelve sixteenths');
assert.deepEqual(steps[0],{type:'chord',midis:[60,48],velocity:1});
assert.deepEqual(steps[1],{type:'chord',midis:[67],velocity:.5});
assert.deepEqual(steps[2],{type:'rest'});
assert.equal(api.compile({...pattern,cycle:'pattern'},table,meter).length,3,'longer patterns keep their own length');
// An eighth-note loop of 4 steps is 8 sixteenths: unrolled over 2 bars of 12 so its drift shows.
const drawn = plain(api.describe([[48],[],[99],[]],2,table,12));
assert.equal(drawn.steps.length,24);
assert.deepEqual(drawn.steps.flatMap((cell,slot) => cell.voices.length ? [slot] : []),[0,8,16]);
assert.equal(drawn.missed,3,'pitches with no row are reported');
const fine = api.regrid(pattern,8);
assert.equal(api.normalize(fine).division,8,'thirty-second grids survive saving');
assert.equal(api.compile(fine,table,meter).length,24,'a 3/4 bar is twenty-four thirty-seconds');
assert.deepEqual(plain(api.regrid(fine,4).steps),plain(pattern.steps),'finer and back keeps the rhythm');
console.log('Picking pattern format passed.');
