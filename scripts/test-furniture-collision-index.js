#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict'); // Checks indexed queries against the same production collision authority without its broad phase.
const fs=require('node:fs'), vm=require('node:vm'); // Loads actual furniture and puzzle modules in isolated browser namespaces.
function runtime(indexed,source=fs.readFileSync('docs/js/furniture-table-system.js','utf8')) {
  const window={}; // Minimal game namespace; no WebGL is needed for oriented footprint queries.
  for(const path of ['furniture-puzzle-properties','interior-furniture-grid'])vm.runInNewContext(fs.readFileSync(`docs/js/${path}.js`,'utf8'),{window});
  vm.runInNewContext(fs.readFileSync('docs/js/player-furniture-collision.js','utf8'),{window});
  vm.runInNewContext(source,{window});
  let frame=1; // Explicit frame advancement exercises live editing and per-frame invalidation.
  window.FurnitureTableSystem.init({frameId:indexed?()=>frame:undefined});
  return {api:window.FurnitureTableSystem,next:()=>frame++};
}
function piece(api,id,x,z,yaw=0,w=1,d=1,options={}) {
  const record={id,key:'chairSimple',col:x,row:z,rotY:yaw,...options}; // Live saved record used for mutation checks.
  const root={parent:{},position:{x,z,y:0},scale:{x:1,y:1,z:1},userData:{}}; // Ordinary placed root, with transforms read by production placementFrame.
  api.registerPlacement('town',record,root,{fw:w,fd:d});
  return {record,root};
}
const indexed=runtime(true), reference=runtime(false); // Reference executes production SAT tests through the uncached editor path.
for(const target of [indexed,reference]) {
  for(let i=0;i<180;i++)piece(target.api,`p${i}`,(i%18)*4-35.9,Math.floor(i/18)*4-19.9,i*17,1+(i%3),.4+(i%2));
  piece(target.api,'wide',-4,-4,37,14,2);
  piece(target.api,'stage',2,2,0,5,4,{walkableElevation:true});
  piece(target.api,'door',7,7,0,2,2,{key:'woodenDoor'});
  piece(target.api,'mechanism',8,8,0,2,2,{puzzle:{role:'mechanism',blocksMovement:true}});
}
let seed=71; // Deterministic sampling covers negative cells, rotations, borders, body radii and projectile heights.
function random(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;}
for(let i=0;i<12000;i++) {
  const args=['map_hobunji_town',random()*90-45,random()*65-30,i%3===0?random()*3:0,i%5===0?2:null]; // Large boxes span buckets; no misses or duplicated semantics allowed.
  assert.equal(indexed.api.blocksBox(...args),reference.api.blocksBox(...args),`query ${i}`);
}
const stats=indexed.api.snapshot('town').collision; // Work-count regression guards the hot path independently of machine timing.
assert.equal(stats.builds,1);
assert.equal(stats.classifications,184,'mechanism classification runs once per placement, not per query');
assert(stats.candidates<12000*184/10,'broad phase rejects at least 90% of the all-furniture scan');
for(const target of [indexed,reference]) {
  target.api.clearArea('town');
  const moved=piece(target.api,'moving',-.5,-.5); // Next-frame root movement and collision-flag edits must be visible.
  assert.equal(target.api.blocksBox('town',-.5,-.5),true);
  moved.root.position.x=16;target.next();
  assert.equal(target.api.blocksBox('town',-.5,-.5),false);
  assert.equal(target.api.blocksBox('town',16,-.5),true);
  moved.record.nonColliding=true;target.next();
  assert.equal(target.api.blocksBox('town',16,-.5),false);
  piece(target.api,'added',20,20);
  assert.equal(target.api.blocksBox('town',20,20),true,'same-frame addition invalidates index');
  piece(target.api,'added',24,24);
  assert.equal(target.api.blocksBox('town',20,20),false,'same-frame replacement removes stale bounds');
  assert.equal(target.api.blocksBox('town',24,24),true);
  target.api.clearArea('town');
  assert.equal(target.api.blocksBox('town',24,24),false,'cleared areas retain no colliders');
  assert.equal(target.api.blocksBox('town',Infinity,0),false);
  assert.equal(target.api.blocksBox('town',0,0,-1),false);
}
console.log(`Collision equivalence: 12,000 probes; ${stats.candidates} candidates instead of up to ${12000*184}.`);

for (const target of [runtime(true),runtime(false)]) {
  const tall=piece(target.api,'scaled',0,0); // Projectile height follows the same scale as visible furniture.
  tall.root.scale.y=3;target.next();
  assert.equal(target.api.blocksBox('town',0,0,0,2),true);
  tall.root.scale.y=.25;target.next();
  assert.equal(target.api.blocksBox('town',0,0,0,.5),false);
}

for(const target of [runtime(true),runtime(false)]){
  // A wide table footprint containing two thin authored legs, not a solid tile.
  const entry=piece(target.api,'precise',0,0,0,2,2);
  const identity=(x,y,z)=>[1,0,0,0,0,1,0,0,0,0,1,0,x,y,z,1];
  function leg(x,z){
    const geometry={boundingBox:{min:{x:-.1,y:0,z:-.1},max:{x:.1,y:.75,z:.1}}};
    return {parent:entry.root,visible:true,userData:{authoredPart:{kind:'legRound'}},geometry,
      matrix:{elements:identity(x,0,z)},matrixWorld:{elements:identity(x,0,z)}};
  }
  entry.root.userData.meshById=new Map([['left',leg(-.75,0)],['right',leg(.75,0)]]);
  target.api.refreshPlayerGeometry(entry.root);
  const before=target.api.snapshot('town').collision;
  assert.equal(target.api.blocksPlayerBox('town',25,25,.16,0),false);
  assert.equal(target.api.snapshot('town').collision.playerPreparations,before.playerPreparations,'far player does not prepare parts');
  assert(target.api.hasPrecisePlacement('town','precise'));
  assert(!target.api.hasPreciseRoot(undefined));
  const builds=target.api.snapshot('town').collision.playerIndexBuilds;
  const candidates=target.api.snapshot('town').collision.playerCandidates;
  for(let i=0;i<10;i++){target.next();assert(!target.api.blocksPlayerBox('town',25,25,.16,0));}
  assert.equal(target.api.snapshot('town').collision.playerIndexBuilds,builds,'distant movement never rebuilds the player index on frame changes');
  assert.equal(target.api.snapshot('town').collision.playerCandidates,candidates+(builds?0:10),'indexed distant queries visit no furniture candidates');
  assert.equal(target.api.snapshot('town').collision.playerPreparations,before.playerPreparations,'tile-owner readiness never prepares distant parts');
  assert.equal(target.api.blocksBox('town',0,0,.16),true,'NPC and projectile footprint unchanged');
  assert.equal(target.api.blocksPlayerBox('town',0,0,.16,0),false,'player fits between legs');
  assert.equal(target.api.blocksPlayerBox('town',.75,0,.16,0),true,'leg stops body');
  assert.equal(target.api.blocksPlayerBox('town',.75,0,.16,.8),false,'body above part clears it');
  assert(target.api.hasPrecisePlacement('town','precise'));
  assert.equal(target.api.playerSupportAt('town',.75,0,1)?.y,.75,'land on individual part top');
  assert.equal(target.api.playerSupportAt('town',0,0,1),null,'no aggregate floating support in the gap');
  assert.equal(target.api.playerSupportAt('town',.75,0,.7),null,'cannot land on a top above the descending feet');
  assert(target.api.playerCanUseTile('town',{npcFurnitureCollider:true,playerFurnitureTileOwners:['precise']}));
  assert(!target.api.playerCanUseTile('town',{npcFurnitureCollider:true,playerFurnitureTileOwners:['precise','missing']}),'missing owner must retain tile collision');
  assert(!target.api.playerCanUseTile('town',{npcFurnitureCollider:false,playerFurnitureTileOwners:['precise']}),'structural tile cannot bypass');
  assert(target.api.hasPreciseRoot(entry.root));
  const previous=target.api.snapshot('town').collision;
  target.api.blocksBox('town',.75,0,.16);
  assert.equal(target.api.snapshot('town').collision.playerPreparations,previous.playerPreparations,'NPC query never invokes narrow phase');
  entry.root.userData.meshById.set('overhang',leg(2.25,0));
  target.api.refreshPlayerGeometry(entry.root);
  assert(target.api.blocksPlayerBox('town',2.25,0,.16,0),'overhanging authored parts remain in player broad phase');
  assert(!target.api.blocksBox('town',2.25,0,.16),'overhang does not change NPC footprint');
  entry.root.position.x=10;
  for(const mesh of entry.root.userData.meshById.values())mesh.matrixWorld.elements[12]+=10;
  target.api.refreshPlayerGeometry(entry.root);
  assert(!target.api.blocksPlayerBox('town',.75,0,.16,0),'explicit placement refresh removes old cells');
  assert(target.api.blocksPlayerBox('town',10.75,0,.16,0),'explicit placement refresh indexes new cells');
  target.api.unregisterPlacement('town','precise');
  assert(!target.api.blocksPlayerBox('town',.75,0,.16,0),'removed furniture has no ghost blocker');
  assert(!target.api.hasPrecisePlacement('town','precise'));
  piece(target.api,'fallback',0,0);
  assert(target.api.blocksPlayerBox('town',0,0,.16,0),'unavailable geometry keeps coarse collision');
}

/* The real game sweep must preserve one query for a short stride and stop before thin geometry. */
{
  const game=fs.readFileSync('docs/game.js','utf8');
  const start=game.indexOf('      function sweepPlayerWalkAxis('),end=game.indexOf('      function canPlayerOccupy(',start);
  assert(start>=0&&end>start,'shipping movement helper exists');
  let calls=0;
  const sweep=new Function('PLAYER_RADIUS','canPlayerOccupy',game.slice(start,end)+'\\nreturn sweepPlayerWalkAxis;'.replace('\\n','\n'))(16,(x,z)=>{calls++;return x<32||x>56;});
  assert(sweep(0,0,96,true)<32,'long stride cannot skip a narrow obstacle');
  calls=0;assert.equal(sweep(0,0,8,true),8);assert.equal(calls,1,'ordinary stride retains one query');
}
{
  const window={FurnitureTableSystem:{blocksBox:()=>true,blocksPlayerBox:()=>false}};
  vm.runInNewContext(fs.readFileSync('docs/js/world-collision.js','utf8'),{window,self:window});
  assert(window.WorldCollision.blocksBox('town',0,0,.17),'legacy collision still blocks NPCs');
  assert(!window.WorldCollision.playerBlocksBox('town',0,0,.17,0),'player channel selects exact furniture');
}

/* Static jail panels are indexed ONLY by the player channel. */
for(const target of [runtime(true),runtime(false)]){
  const root={parent:{},position:{x:0,y:0,z:0},scale:{x:1,y:1,z:1},userData:{}}; // Dedicated static fixture.
  const identity=(x,y,z)=>[1,0,0,0,0,1,0,0,0,0,1,0,x,y,z,1];
  const bar=x=>({parent:root,visible:true,userData:{authoredPart:{kind:'box'}},geometry:{boundingBox:{min:{x:-.05,y:0,z:-.065},max:{x:.05,y:1.75,z:.065}}},matrix:{elements:identity(x,0,0)},matrixWorld:{elements:identity(x,0,0)}});
  root.userData.meshById=new Map([['a',bar(-.4)],['b',bar(.4)]]);
  const id='interior_jail_bars_0_0'; // Production tile owner contract.
  target.api.registerPlayerPlacement('cells',{id,key:'jailBars'},root,{fw:1,fd:1});
  assert.equal(target.api.snapshot('cells').placements.length,0,'no ordinary furniture registration');
  assert.equal(target.api.snapshot('cells').collision.playerOnlyPlacements,1);
  const before=target.api.snapshot('cells').collision;
  assert(!target.api.blocksBox('cells',.4,0,.1),'grid owns NPC/projectile collision; no duplicate furniture blocker');
  assert.equal(target.api.snapshot('cells').collision.builds,before.builds,'no NPC index built for an area of only bars');
  assert(target.api.hasPrecisePlacement('cells',id));
  assert(target.api.playerCanUseTile('cells',{npcFurnitureCollider:true,playerFurnitureTileOwners:[id]}));
  assert(!target.api.blocksPlayerBox('cells',0,0,.1,0),'empty space between bars is walkable');
  assert(target.api.blocksPlayerBox('cells',.4,0,.1,0),'bar stops the player');
  assert(!target.api.blocksPlayerBox('cells',.4,0,.1,1.8),'above bar is clear');
  target.api.unregisterPlayerPlacement('cells',id);
  assert(!target.api.hasPrecisePlacement('cells',id));
  assert(!target.api.blocksPlayerBox('cells',.4,0,.1,0),'discard removes blocker');
  target.api.registerPlayerPlacement('cells',{id,key:'jailBars'},root,{fw:1,fd:1});
  target.api.clearArea('cells');
  assert(!target.api.hasPrecisePlacement('cells',id),'scene teardown clears dedicated collision');
}
console.log('Player-only static jail collision: indexed and immediate paths, precise gap, teardown and no NPC index.');

/* Walkable festival decks/arches/rugs have precise authored geometry even
   though solid() is false: hasPreciseRoot must report it so PlayerJump drops
   their aggregate cover circle, while the tile-bypass gate stays solid-only. */
for(const target of [runtime(true),runtime(false)]){
  const record={id:'deck',key:'festivalStage',col:0,row:0,walkableElevation:true,nonColliding:true};
  const root={parent:{},position:{x:0,z:0,y:0},scale:{x:1,y:1,z:1},userData:{}};
  target.api.registerPlacement('town',record,root,{fw:2,fd:2,walkable:true});
  const identity=(x,y,z)=>[1,0,0,0,0,1,0,0,0,0,1,0,x,y,z,1];
  const slab={parent:root,visible:true,userData:{authoredPart:{kind:'box',walkableElevation:true}},
    geometry:{boundingBox:{min:{x:-1.8,y:0,z:-1.2},max:{x:1.8,y:.27,z:1.2}}},
    matrix:{elements:identity(0,0,0)},matrixWorld:{elements:identity(0,0,0)}};
  root.userData.meshById=new Map([['slab',slab]]);
  target.api.refreshPlayerGeometry(root);
  assert(target.api.hasPreciseRoot(root,0,0,.17),'walkable deck precise geometry supersedes its aggregate cover');
  assert(!target.api.hasPrecisePlacement('town','deck'),'tile bypass still requires a solid owner');
  assert(!target.api.playerCanUseTile('town',{npcFurnitureCollider:true,playerFurnitureTileOwners:['deck']}),
    'walkable deck cannot authorize an interior tile bypass');
  assert(!target.api.blocksPlayerBox('town',0,0,.17,0),'walkable deck remains non-blocking for ground movement');
  assert(!target.api.blocksBox('town',0,0,.17),'walkable deck remains non-blocking for NPCs');
  root.userData.meshById=new Map(); // Authored upgrade not ready: no precise geometry yet.
  target.api.refreshPlayerGeometry(root);
  assert(!target.api.hasPreciseRoot(root,0,0,.17),'no precise geometry, no aggregate suppression');
}
