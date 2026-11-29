// Real sanctum wall builder + spatial footprint index + shared forced-movement sweep.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname,'..',file),'utf8');
const window = { THREE:{ Vector3:class {} } };
vm.runInNewContext(read('docs/js/dev-random-ruin-solid-footprints.js'), {window,THREE:window.THREE});
vm.runInNewContext(read('docs/js/swept-move.js'), {window});
const footprints = window.DevRandomRuinSolidFootprints.createSet();
window.DevRandomRuinTileOccupancy = {addSolidBox:(...args)=>footprints.addBox(...args)};
const source = read('docs/js/dev-random-ruin-sanctum.js');
const start = source.indexOf('  function addWallBox(');
const end = source.indexOf('  function floorAndCeiling(',start);
assert(start>=0 && end>start);
let id = 0;
const s = {occluders:[]};
const stone = (_kit,geometry)=>({id:++id,geometry,userData:{},position:{set(){}}});
const build = new Function('window','s','stone','WALL_H','WALL_T',source.slice(start,end)+'\nreturn {addWallBox,wallRect};')(window,s,stone,4.2,.4);
const kit = {SCOPE:'sanctum-test',sharedBoxGeometry:(w,h,d)=>({w,h,d})};
const root = {add(){}};
build.wallRect(kit,root,{minX:0,maxX:14,minZ:0,maxZ:14},0,{east:[[6,8]]});
assert.equal(s.occluders.length,5,'Four walls with an intentional east-side doorway');
assert.equal(footprints.count(),5,'Every constructed structural wall has exactly one explicit collider');
assert(s.occluders.every(w=>w.userData.devRuinFootprintManaged),'Generic scan must not duplicate short wall runs');
const TILE=64, half=.32; // Actor extent in world tiles.
const canOccupy=(x,z)=>!footprints.blocksBox(x/TILE,z/TILE,half,.8);
window.SweptMove.init({stepPx:TILE*.25});
const shove=(x,z,dx,dz)=>window.SweptMove.sweptMove(x*TILE,z*TILE,(x+dx)*TILE,(z+dz)*TILE,canOccupy,true);
for(const [x,z,dx,dz] of [[7,2,0,-5],[7,12,0,5],[2,7,-5,0],[12,3,5,0],[12,11,5,0]]){
  const hit=shove(x,z,dx,dz);
  assert(hit.blockedAt,'Long/short sanctum masonry must stop a forced shove');
  assert(hit.x/TILE>=half-1e-6 && hit.x/TILE<=14-half+1e-6 && hit.y/TILE>=half-1e-6 && hit.y/TILE<=14-half+1e-6,'Actor remains wholly inside the wall face');
}
const door=shove(12,7,5,0);
assert(!door.blockedAt && Math.abs(door.x/TILE-17)<1e-6,'Intentional doorway stays passable');
assert(!footprints.blocksBox(7,-.2,half,5),'A different elevation is not blocked by the sanctum walls');
footprints.removeTag(kit.SCOPE);
assert.equal(footprints.count(),0,'Ruin scope cleanup removes all authored wall colliders');
console.log('Sanctum structural collision: long walls, wall clearance, knockback sweep, door gap, elevation and cleanup OK');
