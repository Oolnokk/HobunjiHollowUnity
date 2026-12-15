#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict');
const C=require('../docs/js/world-collision.js');
const area='adapter-test'; // Isolated fixture.
const owner={userData:{}};
const bounds={minX:0,maxX:1,minY:0,maxY:1,minZ:0,maxZ:1};
let invalidations=0;
globalThis.NearbyVolumeCollision={invalidate(){invalidations++;}};
globalThis.THREE={Box3:class {
  setFromObject(mesh){this.min=mesh.min;this.max=mesh.max;this.empty=mesh.empty;return this;}
  isEmpty(){return this.empty===true;}
}};
try {
  const mesh={min:{x:0,y:0,z:0},max:{x:1,y:1,z:1}};
  const first=C.registerPhysicalProp({area,id:'prop',owner,mesh,managedCover:true});
  assert(first);
  assert.equal(invalidations,1);
  assert.equal(owner.userData.worldCollisionManagedCover,true);
  assert(C.blocksBox(area,.5,.5));
  assert.equal(C.supportAt(area,.5,.5).y,1);
  const start={x:-1,y:.5,z:.5},end={x:2,y:.5,z:.5};
  assert.equal(C.segmentHit(area,start,end).object,owner);
  const next=C.registerPhysicalProp({area,id:'prop',owner,bounds,standable:false,blocksProjectiles:false});
  assert(next);
  assert.equal(first.dispose(),false);
  assert(C.blocksBox(area,.5,.5));
  assert.equal(C.supportAt(area,.5,.5),null);
  assert.equal(C.segmentHit(area,start,end),null);
  assert(!C.blocksBox(area,.5,.5,0,.5,'projectile'));
  next.bounds.maxY=99;
  assert.equal(C.debugSnapshot(area).records[0].bounds.maxY,1);
  assert.equal(C.registerPhysicalProp({area,id:'bad',owner,bounds:{...bounds,maxY:NaN}}),null);
  assert.equal(C.registerPhysicalProp({area,id:'empty',owner,mesh:{...mesh,empty:true}}),null);
  assert.equal(C.registerPhysicalProp({area,id:'inverted',owner,bounds:{...bounds,minX:2}}),null);
  assert.equal(C.debugSnapshot(area).records.length,1);
  assert(next.dispose());
  C.markManagedCover(owner);
  assert.equal(invalidations,2);
  assert(!C.blocksBox(area,.5,.5));
  const before=C.performanceCounters();
  C.blocksBox(area,0,0);
  const after=C.performanceCounters();
  assert.equal(after.staticQueries-before.staticQueries,1);
  assert.equal(after.staticCandidates-before.staticCandidates,0);
  assert(C.debugReportLines(area).some(line=>line.includes('candidates/staticQuery=')));
} finally {
  C.clearArea(area);
  delete globalThis.THREE;
  delete globalThis.NearbyVolumeCollision;
}
console.log('world-collision prop adapter ok');
