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

// Integration: the actual ruin model registers its real area provider, and
// game.js's actual occupancy + forced-motion functions consume that provider.
const area='map_i_dev_random_ruin';
window.DynamicSurfaces={registerBlocker(){},remove(){}};
window.GridTileAccessors={getCurrentArea:()=>area,getActiveCols:()=>64,getActiveRows:()=>64};
window.WildernessMap={renderMapPanel(){}};
vm.runInNewContext(read('docs/js/area-footprint-blockers.js'),{window});
vm.runInNewContext(read('docs/js/dev-random-ruin-tile-occupancy.js'),{window,THREE:window.THREE,document:{getElementById:()=>null}});
const model=window.DevRandomRuinTileOccupancy.create({mapId:area,scope:kit.SCOPE,cols:64,rows:64});
build.wallRect(kit,root,{minX:10,maxX:24,minZ:10,maxZ:24},0,{east:[[16,18]]});
assert.equal(model.footprints.count(),5);
const game=read('docs/game.js');
const slice=(a,b)=>{const i=game.indexOf(a),j=game.indexOf(b,i);assert(i>=0&&j>i);return game.slice(i,j);};
const runtime=read('docs/js/dev-random-ruin-interior-map.js');
const creatureStart=runtime.indexOf('  function shaftCreatureCanEnter(');
const creatureEnd=runtime.indexOf('  function syncShaftCreatureFloor(',creatureStart);
assert(creatureStart>=0&&creatureEnd>creatureStart);
const ruin={shaftGrids:new Map(),floorSet:new Set()};
const creatureCanEnter=new Function('ruin','deps','window','MAP_ID',runtime.slice(creatureStart,creatureEnd)+'\nreturn shaftCreatureCanEnter;')(ruin,{TILE,getCurrentArea:()=>area},window,area);
const boss={isRuinSanctumBoss:true,x:17*TILE,y:10.5*TILE};
assert(!creatureCanEnter(boss,boss.x,10.1*TILE),'Normal boss retreat cannot embed its body in the north wall');
assert(creatureCanEnter(boss,boss.x,11*TILE),'The boss can retreat away from a wall');
assert(!creatureCanEnter(boss,boss.x,8*TILE),'Long low-frame-rate movement cannot tunnel across thin masonry');
assert(!creatureCanEnter(boss,10.1*TILE,17*TILE,true),'Pathfinding also observes full boss footprint');
assert(creatureCanEnter({...boss,isRuinSanctumBoss:false},boss.x,10.1*TILE),'Other actor movement policy remains unchanged');
const doorwayBoss={isRuinSanctumBoss:true,x:23*TILE,y:17*TILE};
assert(creatureCanEnter(doorwayBoss,25*TILE,17*TILE),'Intentional opening remains clear');
const occupancy=new Function('window','currentArea','TILE','tileSpeedAt',slice('      function canOccupyAt(','      function canPlayerOccupyAtHeight(')+'\nreturn canOccupyAt;')(window,area,TILE,()=>1);
const force=new Function('window','currentArea','TILE','sweptMove','player','hostileObjects','companionObjects','animalObjects','corpseObjects','tryStartKnockbackLedgeTransit',slice('      function sweepKnockbackMotion(','      function beginKnockbackLedgeFall(')+'\nreturn sweepKnockbackMotion;')(window,area,TILE,window.SweptMove.sweptMove,{},new Set(),new Set(),new Set(),new Set(),()=>false);
const hit=force(boss,boss.x,6*TILE,.32*TILE,0,-1000,(x,z)=>occupancy(x,z,.32*TILE));
assert(hit.blockedAt && hit.y/TILE>=10.32,'Actual gameplay knockback entry point stops at the registered wall');
assert(occupancy(hit.x,hit.y,.32*TILE),'Knockback leaves the actor in an occupiable position');
const diagonal=force({x:11*TILE,y:11*TILE},8*TILE,8*TILE,.32*TILE,-1000,-1000,(x,z)=>occupancy(x,z,.32*TILE));
assert(diagonal.blockedAt&&diagonal.x/TILE>=10.32&&diagonal.y/TILE>=10.32,'Actual forced-movement sweep stops at a corner');
model.destroy();
assert(!window.AreaFootprintBlockers.blocksBox(area,17,9.8,.32),'Destroyed ruin leaves no ghost collision provider');
console.log('Sanctum integration: real area registry, boss walking/pathing, ordinary knockback, diagonal corner and teardown OK');
