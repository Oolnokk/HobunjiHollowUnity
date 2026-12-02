#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict');
const C=require('../docs/js/world-collision.js');
const {performance}=require('node:perf_hooks');
const area='broad-phase-fixture'; // Synthetic regular layout, not a real-device benchmark.
for(let z=0;z<20;z++)for(let x=0;x<20;x++){
  const px=x*8+4,pz=z*8+4;
  C.registerCollider({area,id:x+':'+z,role:'solid',bounds:{minX:px-.5,maxX:px+.5,minZ:pz-.5,maxZ:pz+.5,minY:0,maxY:1}});
}
try {
  const sweep=()=>{for(let z=0;z<20;z++)for(let x=0;x<20;x++){
    // Four intersected buckets, but the body is above the sole local collider.
    assert(!C.blocksBox(area,x*8+4,z*8+4,.6,3));
  }};
  sweep();
  const before=C.performanceCounters(),start=performance.now();
  for(let i=0;i<10;i++)sweep();
  const elapsed=performance.now()-start,after=C.performanceCounters();
  const queries=after.staticQueries-before.staticQueries,candidates=after.staticCandidates-before.staticCandidates;
  assert.equal(queries,4000);
  assert(candidates>=queries&&candidates<=queries*4,'one unique collider in at most four buckets');
  assert(C.blocksBox(area,4,4,.2,.5),'real overlap still blocks');
  console.log('world-collision broad phase: '+queries+' queries; '+candidates+' visits; '+(candidates/queries).toFixed(2)+' visits/query; '+elapsed.toFixed(2)+' ms (synthetic fixture)');
} finally {C.clearArea(area);}
