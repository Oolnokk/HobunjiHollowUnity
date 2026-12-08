#!/usr/bin/env node
'use strict';
// Standalone sensitivity benchmark, not a CI assertion or a prediction of FPS.
const fs = require('node:fs'), vm = require('node:vm');
const { performance } = require('node:perf_hooks');
const window = {};
vm.runInNewContext(fs.readFileSync('docs/js/actor-registry.js', 'utf8'), {window, console});
const registry = window.ActorRegistry, roster = registry.createHostileRoster(), control = registry.hostileAreaIndex;
const getArea = () => 'a'; // Fixed current-area fixture.
let checksum = 0; // Retain observable work; verify both modes see identical local entities.
function load(local, far, uncertain) {
  control.setEnabled(false);
  roster.clear();
  for (let i = 0; i < local + far + uncertain; i++) {
    const actor = {areaId: i < local ? 'a' : 'b', health: 10, x: i};
    if (i < local + far) registry.markHostileAreaIndexable(actor);
    roster.add(actor);
  }
}
function timed(on, iterations, extraReads) {
  control.setEnabled(on);
  let sum = 0; // Candidate and extra area reads contribute identical sums across modes.
  const run = () => {
    for (const c of roster.candidatesForArea(getArea)) if (c.areaId === 'a' && c.health > 0) sum += c.x;
    for (let k = 0; k < extraReads; k++) for (const c of roster) if (c.areaId === 'a') sum += c.x;
  };
  for (let i = 0; i < 500; i++) run();
  const start = performance.now(); // Excludes setup; steady-state sensitivity only.
  for (let i = 0; i < iterations; i++) run();
  const us = (performance.now() - start) * 1000 / iterations;
  checksum += sum;
  return {us, sum};
}
const median = values => values.slice().sort((a,b)=>a-b)[Math.floor(values.length/2)];
const rows = [];
for (const [local, far, uncertain] of [[20,60,8],[40,160,12],[60,600,15],[80,1200,20],[80,0,20]]) {
  load(local, far, uncertain);
  for (const extraReads of [0,3]) {
    const off=[], on=[]; // Alternate test ordering to reduce warmup bias.
    for (let round=0;round<5;round++) {
      let a,b;
      if (round % 2) { b=timed(true,4000,extraReads); a=timed(false,4000,extraReads); }
      else { a=timed(false,4000,extraReads); b=timed(true,4000,extraReads); }
      if (a.sum !== b.sum) throw Error('Roster selection mismatch');
      off.push(a.us);on.push(b.us);
    }
    rows.push({local,far,uncertain,extraReads,offUs:+median(off).toFixed(2),onUs:+median(on).toFixed(2)});
  }
}
control.setEnabled(false);
console.table(rows);
console.log('Checksum:',checksum,'; synthetic steady-state measurements only; game A/B is required.');
