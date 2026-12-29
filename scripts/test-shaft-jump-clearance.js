// Regression: descending past a shaft slab's top must not trigger a false wall ejection.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Shaft = require('../docs/js/ruin-jump-shaft.js');
const AREA = 'map_i_dev_random_ruin', TILE = 55; // The production area's tile scale.
const slab = {x:5,z:4,w:2,d:2,y:3}; // Target raised shaft platform, with a genuine solid side below its top.
const source = {x:2,z:4,w:2,d:2,y:2.45}; // Lower launch platform used by the full-jump regression.

function setup(x, y, inputX, area=AREA) {
  const player = {x:x*TILE,y:4*TILE,health:100};
  const window = {};
  const context = {window,console,performance:{now:()=>0}};
  for (const file of ['area-footprint-blockers','dynamic-surfaces','player-jump']) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../docs/js',file+'.js'),'utf8'),context,{filename:file+'.js'});
  }
  const blockers = window.AreaFootprintBlockers;
  // Mount the production provider, including its recovery policy and its ordinary volume convention.
  const detach = blockers.register('shaft-obelisks-platform-slabs',Shaft.platformSlabBlocker([source,slab],()=>player.physicalFeetY,()=>true));
  window.DynamicSurfaces.registerSurface({id:'shaft-obelisks-target',topY:slab.y,priority:4,
    bounds:{minX:4,maxX:6,minZ:3,maxZ:5}});
  const grid = Array.from({length:10},()=>Array.from({length:10},()=>({type:'void'})));
  const jump = window.PlayerJump;
  jump.init({player,TILE,getCurrentArea:()=>area,getActiveGrid:()=>grid,
    getMovementInput:()=>({x:inputX,y:0}),getMountRideState:()=> 'none',
    isSolid:()=>false,worldSurfaceY:()=>0,canPlayerOccupyAtHeight:()=>true});
  jump.beginFlight({x,y,z:4,vx:0,vy:-.3,vz:0},{source:'test shaft jump',noGrab:true});
  return {player,jump,blockers,detach,surfaces:window.DynamicSurfaces};
}

{
  const {player,jump}=setup(3.83,3.10,0);
  assert(jump.canOccupyAir(player.x/TILE,4,3.10),'feet above the stone top clear the slab');
  const before=player.x;
  assert.equal(jump.easeOutOfWall(3.10),false,'air above the slab is not a wall that needs an ejection');
  assert.equal(player.x,before,'a clear descending body is not pushed away from its landing');
}
{
  const {player,jump}=setup(3.78,3.18,1);
  for(let i=0;i<20 && player._freeJump?.phase==='air';i++)jump.tick(1/60);
  assert.equal(player._freeJump?.phase,'supported','a valid late-descent approach reaches the slab');
  assert.equal(player.physicalFeetY,3,'the landing settles at the exact stone top');
}
{
  const {player,jump}=setup(3.92,2.8,0);
  assert(!jump.canOccupyAir(player.x/TILE,4,2.8),'the actual slab wall remains solid below the top');
  assert.equal(jump.easeOutOfWall(2.8),true,'a body embedded in a real slab side is still pushed clear');
  assert(jump.canOccupyAir(player.x/TILE,4,2.8),'the ejection ends at a valid collision-tested position');
}

{
  // Full, player-initiated jump from a typical 0.55-rise shaft step over a one-tile gap.
  const {player,jump,surfaces}=setup(2.4,2.45,1);
  surfaces.registerSurface({id:'shaft-obelisks-source',topY:2.45,
    bounds:{minX:1,maxX:3,minZ:3,maxZ:5}});
  player._freeJump={area:AREA,phase:'supported',feetY:2.45,launchGround:2.45,vx:0,vy:0,vz:0};
  player.physicalFeetY=2.45;
  assert(jump.start(),'ordinary jump starts on the lower shaft step');
  for(let i=0;i<60 && player._freeJump?.phase==='air';i++)jump.tick(1/60);
  assert.equal(player._freeJump?.phase,'supported','ordinary step-to-step jump lands');
  assert.equal(player.physicalFeetY,3,'ordinary jump lands at the actual higher platform');
}

{
  // The original fort wall slide must keep its exact foot-height probe, not the sphere-center offset.
  const area = 'fort-test';
  const {player,jump,blockers}=setup(3.83,3.10,0,area);
  const samples = []; // Record only the recovery-sized footprint, not the ordinary jump-validity probe.
  blockers.register('legacy-fort-wall',{area,blocksBox(x,z,half,worldY){
    if(half!==.2)return false;
    samples.push(worldY);
    return x>3.7 && worldY<3.2; // Like a battered wall, wider at the foot slice than above it.
  }});
  assert.equal(jump.easeOutOfWall(3.10),true,'the original fort wall recovery still ejects a body that the higher slice would miss');
  assert(player.x/TILE<=3.7,'legacy wall recovery finds a clear position');
  assert(samples.length>1 && samples.every(y=>Math.abs(y-3.15)<1e-9),'all legacy recovery queries preserve feet + .05 exactly');
}

{
  // The new query honors the same provider lifetime, area isolation and short-circuit as the original registry.
  const {blockers,detach}=setup(3.83,3.10,0);
  const x=4.1,z=4,half=.2,above=3.1;
  assert.equal(blockers.blocksBox(AREA,x,z,half,above),true,'ordinary finite volume probes still detect overlap below their center');
  assert.equal(blockers.wallRecoveryBlocks(AREA,x,z,half,above),false,'wall recovery translates physical feet only for the slab');
  assert.equal(blockers.wallRecoveryBlocks(AREA,x,z,half,2.8),true,'wall recovery retains genuine slab sides');
  assert.equal(blockers.wallRecoveryBlocks('elsewhere',x,z,half,2.8),false,'shaft collider cannot block a different area');
  assert.equal(blockers.wallRecoveryBlocks(AREA,x,z,half,NaN),false,'non-finite recovery height cannot create a phantom wall');
  const disabled = blockers.register('disabled',{area:AREA,enabled:()=>false,
    blocksBox:()=>{throw Error('disabled normal query');},wallRecoveryBlocks:()=>{throw Error('disabled recovery query');}});
  assert.equal(blockers.wallRecoveryBlocks(AREA,x,z,half,above),false);
  const unrelated = blockers.register('legacy-other',{area:AREA,blocksBox:()=>true});
  assert.equal(blockers.wallRecoveryBlocks(AREA,x,z,half,above),true,'a clear slab does not exempt an independent legacy wall');
  unrelated();disabled();detach();
  assert.equal(blockers.wallRecoveryBlocks(AREA,x,z,half,2.8),false,'unmounting the slab clears its recovery collider');
}

{
  // Both real shaft layouts mount and remove the very same recovery provider.
  // Minimal rendering shims leave the real collision registry, generated plan and runtime intact.
  const Rope = require('../docs/js/ruin-rope-shaft.js');
  class Node {
    constructor(){this.children=[];this.userData={};this.visible=true;
      this.position={x:0,y:0,z:0,set(x,y,z){Object.assign(this,{x,y,z});}};
      this.rotation={x:0,y:0,z:0};this.layers={disable(){}};}
    add(child){this.children.push(child);child.parent=this;}
    remove(child){this.children=this.children.filter(item=>item!==child);child.parent=null;}
    traverse(fn){fn(this);for(const child of this.children)child.traverse(fn);}
  }
  class Geometry {dispose(){}}
  class Material {dispose(){}}
  class Mesh extends Node {constructor(geometry,material){super();this.geometry=geometry;this.material=material;}}
  const THREE={Group:Node,Mesh,BoxGeometry:Geometry,PlaneGeometry:Geometry,MeshBasicMaterial:Material};
  const {blockers,surfaces,detach}=setup(3.83,3.10,0);
  detach();
  const previous=globalThis.AreaFootprintBlockers;
  try {
    globalThis.AreaFootprintBlockers=blockers;
    for(const layout of [Shaft,Rope]){
      const plan=layout.compose({shaft:37,spacing:10,floors:2,seed:73,theme:'kanthic'});
      assert(plan.ok,'generated shaft is valid before mounting');
      const runtime=layout.mount(plan,{THREE,DynamicSurfaces:surfaces,parent:new Node(),tradition:'kanthic'});
      try {
        const p=plan.platforms[0];
        assert(blockers.providerIds().includes('shaft-obelisks-platform-slabs'),'shaft mount publishes the real registered provider');
        assert(!blockers.wallRecoveryBlocks(AREA,p.x,p.z,.2,p.y+.10),'mounted platform air is clear');
        assert(blockers.wallRecoveryBlocks(AREA,p.x,p.z,.2,p.y-.20),'mounted slab remains solid below its top');
        assert.equal(surfaces.sampleSupport(p.x,p.z,{minY:p.y-.01,maxY:p.y+.01})?.y,p.y,'landing surface remains at the authored top');
      } finally {runtime.dispose();}
      assert(!blockers.providerIds().includes('shaft-obelisks-platform-slabs'),'shaft teardown removes the exact provider');
    }
  } finally {
    if(previous===undefined)delete globalThis.AreaFootprintBlockers;
    else globalThis.AreaFootprintBlockers=previous;
  }
}

console.log('shaft-jump-clearance: clear air, descending landing, genuine slab sides, legacy fort probes, and registry lifecycle OK');
