'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../docs/tools/furniture-avatar-author/index.html'), 'utf8');
// Execute the actual editor functions without starting its browser-only renderer.
const start = html.indexOf('function selectedGeometryRanges(');
const end = html.indexOf('function calculatedPartGroupCentroid(', start);
assert.ok(start >= 0 && end > start);
const source = html.slice(start, end);
const plan = new Function(source + ';return planFurnitureVerticalDrops;')();
const range = (id, bottom, top, carrier = false) => ({id, bottom, top, carrier});
function check(ranges, ground, closeLayers, expected, gaps) {
  const result = plan(ranges, ground, closeLayers);
  assert.deepEqual(Object.fromEntries(result.drops), expected);
  assert.equal(result.gaps, gaps);
  return result;
}
check([range('base',0,1),range('top',2,3)],0,true,{top:1},1);
check([range('base',0,1),range('top',2,3),range('bridge',.5,2.5)],0,true,{},0);
check([range('a',0,1),range('b',1,2),range('c',2,3)],0,true,{},0);
check([range('a',2,3),range('b',4,5),range('c',7,8)],0,true,{a:2,b:3,c:5},3);
check([range('a',2,3),range('b',4,5)],0,false,{a:2,b:2},1);
check([range('a',-.5,.5),range('b',1,2)],0,true,{b:.5},1);
check([range('a',0,1),range('b',1+1e-8,2)],0,true,{},0);
check([range('a',3,4),range('b',5,6)],2,true,{a:1,b:2},2);
check([range('base',0,1),range('top',2,3),range('carrier',.5,2.5,true)],0,true,{},0);
check([range('carrier',2,3,true)],0,true,{},0);
check([range('a',0,1),range('b',2,3),range('c',2.5,4)],0,true,{b:1,c:1},1);
const floating = [range('a',2,3),range('b',4,5),range('c',7,8)];
const {drops} = plan(floating,0,true);
check(floating.map(r=>({...r,bottom:r.bottom-drops.get(r.id),top:r.top-drops.get(r.id)})),0,true,{},0);
console.log('Furniture vertical grounding: 12 regression cases passed.');
