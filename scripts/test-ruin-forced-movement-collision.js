// Regression for the shipped ruin voxel movement and independent jump-shaft platform sides.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8'); // Reads real game sources for integration tests.
const runtime=read('docs/js/dev-random-ruin-interior-map.js');
const start=runtime.indexOf('  const SHAFT_BODY_HEIGHT =');
const end=runtime.indexOf('  function shaftCreatureCanEnter(',start);
assert(start>=0&&end>start,'the runtime voxel/body and flight helpers must exist');
const collisionCode=runtime.slice(start,end); // Reuses actual functions without starting the browser-only game runtime.
const makeCollision=new Function('ruin','deps','window','MAP_ID',collisionCode+'\nreturn {shaftBodyBlocksAt,shaftVoxelBlocksAt,flightClear,flightLandingY};');
const TILE=64; // Game pixels per world tile in these forced movement fixtures.
const blocks=new Set(['5,2,0','5,2,1','5,2,2','5,2,3','5,2,5']); // A wing border wall with one upper-story cell.
const grid={
  cols:12,rows:8,levels:8,
  xToCol:x=>Math.floor(x),zToRow:z=>Math.floor(z),yToLevel:y=>Math.floor(y),
  colToX:c=>c,rowToZ:r=>r,
  isSolid:(c,r,l)=>blocks.has(c+','+r+','+l),
}; // Mutable voxels prove gate openings immediately update both collision and flight.
const area='map_i_dev_random_ruin';
const ruin={supportY:1,shaftGrids:new Map([['wing',{grid,contains:x=>x<5}]])}; // Walkable area deliberately excludes the actual border stone.
const deps={player:{},getCurrentArea:()=>area};
const scope={DevRandomRuinTileOccupancy:{solidAt:()=>null}};
const collision=makeCollision(ruin,deps,scope,area);
assert(collision.shaftBodyBlocksAt(4.85,2.5,.2,1),'near-face wall blocks a player lunge');
assert(collision.shaftBodyBlocksAt(5.5,2.5,.2,1),'border stone outside the walkable mask still blocks');
assert(!collision.shaftBodyBlocksAt(4.3,2.5,.2,1),'adjacent clear floor stays available');
assert(!collision.shaftBodyBlocksAt(5.5,2.5,.2,7),'lower masonry cannot obstruct an upper story');
assert(collision.shaftBodyBlocksAt(5.5,2.5,.2,5),'upper masonry blocks only at its own height');
assert(collision.shaftBodyBlocksAt(5.5,2.5,.1,null),'heightless player bodies collide with stone above their feet');
assert(!collision.shaftBodyBlocksAt(5.5,2.5,.1,4.4),'a point-sized shot below the upper wall clears the stone');
assert(collision.shaftBodyBlocksAt(5.5,2.5,.1,5.05),'a shot actually inside the upper wall is stopped');
assert(!collision.flightClear(4,1.5,2.5,6,1.5,2.5),'Skeeri cannot cross a solid wall');
assert(collision.flightClear(4,7,2.5,6,7,2.5),'Skeeri can cross clear air above the wall');
blocks.clear();
assert(collision.flightClear(4,1.5,2.5,6,1.5,2.5),'opened stone permits flight immediately');
scope.RuinJumpShaft={flightBlockedAt:(x,z,radius,y)=>x>=5&&x<=5.5&&z===2.5&&y>=2.5&&y<=3}; // A solid raised slab crossed by this bird.
assert(!collision.flightClear(4,2.7,2.5,6,2.7,2.5),'Skeeri cannot fly through a jump-shaft slab');
delete scope.RuinJumpShaft;
const deck=new Set(['3,2','4,2']),roof=new Set(['3,2','4,2','5,2']); // One intentional floorless rope-pit cell, still roofed.
ruin.shaftGrids.get('wing').flightShell={floorY:1,ceilingY:4.6,floorCells:deck,ceilingCells:roof};
assert(!collision.flightClear(3.5,2,2.5,3.5,0,2.5),'wing floor stops downward flight');
assert(!collision.flightClear(3.5,0,2.5,3.5,2,2.5),'wing floor stops upward flight');
assert(!collision.flightClear(3.5,3,2.5,3.5,6,2.5),'wing ceiling stops upward flight');
assert(!collision.flightClear(5.5,6,2.5,5.5,3,2.5),'rope-pit room retains its ceiling');
assert(collision.flightClear(5.5,2,2.5,5.5,0,2.5),'deliberate rope pit has no fictitious floor');
assert(collision.flightClear(3.5,2,2.5,4.5,2,2.5),'room interior remains flyable');
assert(!collision.flightClear(3.5,4.25,2.5,4.5,4.25,2.5,.18,.5),'size-scaled body hits the roof before its center crosses');
assert(collision.flightClear(3.5,4.25,2.5,4.5,4.25,2.5,.18,.18),'a smaller body still clears the roof');
assert(!collision.flightClear(3.5,NaN,2.5,4.5,2,2.5),'invalid flight coordinates fail closed');
assert.equal(collision.flightLandingY(3.5,2.5,3),1,'fall lands on the deck, not the roof overhead');
assert.equal(collision.flightLandingY(3.5,2.5,6),4.6,'fall from outside stops on the roof');
assert.equal(collision.flightLandingY(5.5,2.5,3),null,'no landing plane inside the actual rope pit');
scope.DynamicSurfaces={sampleSupport:(_x,_z,{maxY})=>({y:maxY>=3?3:0})};
assert.equal(collision.flightLandingY(3.5,2.5,3.5),3,'a real raised platform wins over the lower deck');
delete scope.DynamicSurfaces;
delete ruin.shaftGrids.get('wing').flightShell;
assert(!collision.shaftBodyBlocksAt(5.5,2.5,.2,1),'opened stone permits player motion immediately');
const duplicateWall={...grid,isSolid:(c,r,l)=>c===5&&r===2&&l===1}; // An uncarved wing allocation overlaps the real open hub portal.
ruin.shaftGrids=new Map([
  ['shaft-hub',{grid,contains:()=>true}],
  ['wing-overlap',{grid:duplicateWall,contains:()=>true}],
]);
scope.RuinLayerPlayable={selectGrid:grids=>grids.get('shaft-hub').grid}; // Same hub-first ownership as the shipped layered ruin.
assert(!collision.shaftBodyBlocksAt(5.5,2.5,.2,null),
  'a correctly open shaft portal cannot become an invisible wall from the overlapping wing allocation');
assert(collision.flightClear(4,1.5,2.5,6,1.5,2.5),
  'Skeeri may cross a real open shaft/wing junction even if an unowned grid still has border stone');
scope.RuinLayerPlayable={selectGrid:()=>null};
assert(collision.shaftBodyBlocksAt(5.5,2.5,.2,null),
  'unowned border stone still blocks where no playable grid claims the aperture');
// A nearest-base selector can prefer an upper wing although the body is inside the lower wall.
ruin.shaftGrids=new Map([
  ['lower-wing',{grid:duplicateWall,contains:()=>true}],
  ['upper-wing',{grid,contains:()=>true}],
]);
scope.RuinLayerPlayable={selectGrid:grids=>grids.get('upper-wing').grid};
assert(!collision.flightClear(4,1.5,2.5,6,1.5,2.5),'stacked wing flight checks lower wall even when upper wing is selected');
delete scope.RuinLayerPlayable;
ruin.shaftGrids=new Map([['wing',{grid,contains:x=>x<5}]]);
blocks.add('5,2,1');
const movementContext={window:{}};
vm.runInNewContext(read('docs/js/swept-move.js'),movementContext,{filename:'swept-move.js'});
const swept=movementContext.window.SweptMove.sweptMove(4*TILE,2.5*TILE,7*TILE,2.5*TILE,
  (x,z)=>!collision.shaftBodyBlocksAt(x/TILE,z/TILE,.2,1),true); // Full three-tile lunge through real voxel collision.
assert(swept.blockedX,'long combat lunge stops at the first stone wall');
assert(swept.x/TILE<4.81,'lunge may not emerge beyond the wall');
assert(!swept.blockedY,'straight lunge cannot invent a sideways collision');
const clear=movementContext.window.SweptMove.sweptMove(4*TILE,4*TILE,7*TILE,4*TILE,
  (x,z)=>!collision.shaftBodyBlocksAt(x/TILE,z/TILE,.2,1),true);
assert(!clear.blockedX,'clear hallways still permit a full lunge');
const jump=require('../docs/js/ruin-jump-shaft.js'); // Invokes the actual exported slab policy.
const p={x:4,z:4,w:2,d:2,y:3};
assert(jump.platformSlabBlocksAt([p],3,4,.2,2.7),'rolling into the raised slab side is blocked');
assert(jump.platformSlabBlocksAt([p],4,4,.2,2.7),'a body in slab masonry cannot pass');
assert(!jump.platformSlabBlocksAt([p],3,4,.2,3),'standing on the top does not block walking');
assert(!jump.platformSlabBlocksAt([p],4,4,.2,1),'walking below a floating slab is allowed');
assert(!jump.platformSlabBlocksAt([p],4,4,.1,2.1,.1),'a height-aware shot clears the underside of the slab');
assert(jump.platformSlabBlocksAt([p],4,4,.1,2.7,.1),'a shot inside the slab itself is blocked');
assert(!jump.platformSlabBlocksAt([p],8,4,.2,2.7),'faraway slab does not block');
assert(!jump.platformSlabBlocksAt([p],4,4,.2,NaN),'undefined height never causes false collision');
const jumpSource=read('docs/js/ruin-jump-shaft.js');
const connector=read('docs/js/ruin-shaft-connector.js');
assert(jumpSource.includes('footprintBlockers?.register?.(slabBlockerId,'),'shaft sides are wired into shared collision');
assert.equal(typeof jump.flightBlockedAt,'function','Skeeri slab collision uses the actual mounted jump shaft');
assert(jumpSource.includes('footprintBlockers?.remove?.(slabBlockerId)'),'shaft side colliders are cleaned up on exit');
assert(connector.includes('tradition:ruin.theme,getPlayerY'),'shaft side collision receives the actual player story height');
const skeeri=read('docs/js/skeeri-ruins.js');
const locationStart=skeeri.indexOf('  function flightHeight('); // actorLocation uses the shared height helper, also consumed by the eye-light projection.
const locationEnd=skeeri.indexOf('  function point(',locationStart);
assert(locationStart>=0&&locationEnd>locationStart,'Skeeri real actorLocation implementation must be present');
const actorLocation=new Function('deps',skeeri.slice(locationStart,locationEnd)+'return actorLocation;')({TILE});
assert.equal(actorLocation({x:TILE,y:TILE,branchSurfaceY:0},{nest:{y:20}}).y,0,'Y=0 is valid flight height');
assert.equal(actorLocation({x:TILE,y:TILE,branchSurfaceY:null},{nest:{y:20}}).y,20,'null flight height uses nest fallback');
assert.equal(actorLocation({x:TILE,y:TILE,branchSurfaceY:NaN},{nest:{y:20}}).y,20,'nonfinite flight height uses nest fallback');
assert.equal(actorLocation({x:TILE,y:TILE,branchSurfaceY:3.5},{nest:{y:20}}).y,3.5,'positive flight height remains unchanged');
assert.equal(actorLocation({x:TILE,y:TILE,shaftSupportY:12,branchSurfaceY:0,_knockbackLedgeFall:{visualSurfaceY:13}},{nest:{y:20}}).y,13,'falling Skeeri eye light follows physical descent');
assert.equal(actorLocation({x:TILE,y:TILE,shaftSupportY:12,branchSurfaceY:0},{nest:{y:20}}).y,12.18,'landed flight starts from its true deck');
// Run the actual gameplay knockback and airborne fall functions with a stacked-floor fixture.
const game=read('docs/game.js');
const section=(start,end)=>game.slice(game.indexOf(start),game.indexOf(end,game.indexOf(start)+start.length));
const releases=[]; // Both ordinary hits and prone transitions must relinquish the old flight support.
const fallScope={
  DevRandomRuin:{flightLandingY:()=>12},
  SkeeriRuins:{flightLandingY:(...args)=>fallScope.DevRandomRuin.flightLandingY(...args)}, // Game code asks SkeeriRuins, which delegates to the ruin outside mine flocks.
  PerchSupport:{release(a){releases.push(a);a.onBranch=null;a.onPerch=null;a.branchSurfaceY=0;}},
  FormatUtils:{clamp:(v,a,b)=>Math.max(a,Math.min(b,v))},KnockbackCollisionImpact:{cancel(){}},
};
const makeFall=new Function('window','player','TILE','PLATEAU_UNIT','KNOCKBACK_LEDGE_HEIGHT_EPSILON','knockbackSurfaceAtPixel',
  section('function applyKnockback(','function startProneThrow(')+'\n'+
  section('function beginProneAirFall(','// The same full breakThrow knockdown')+
  '\nreturn {applyKnockback,beginProneAirFall};');
const fall=makeFall(fallScope,{},TILE,1,.05,()=>0);
const bird=(prone=false)=>({isRuinSkeeri:true,onBranch:{},onPerch:{},branchSurfaceY:14,x:TILE,y:TILE,health:20,prone});
const normal=bird();fall.applyKnockback(normal,0,0,200);
const prone=bird(true);assert(fall.beginProneAirFall(prone,false));
for(const actor of [normal,prone]){
  assert.equal(actor._knockbackLedgeFall.startSurfaceY,14,'fall starts at the actual flight height');
  assert.equal(actor._knockbackLedgeFall.endSurfaceY,12,'fall stops on the correct wing floor rather than flat terrain');
  assert.equal(actor.shaftSupportY,12,'landing retains the wing elevation after visual fall ends');
}
assert.equal(releases.length,2,'both interrupted flight supports are released exactly once');
fallScope.DevRandomRuin.flightLandingY=()=>null;
let voidShoves=0;fallScope.SkeeriRuins={...fallScope.SkeeriRuins,knockbackOverVoid(){voidShoves++;}};
const voidBird=bird();fall.applyKnockback(voidBird,0,0,200);
assert.equal(voidShoves,1,'an airborne bird over a genuine void uses its collision-aware shove');
assert(voidBird.onBranch&&!voidBird._knockbackLedgeFall,'no unsupported flat-map fall is created');
const voidProne=bird(true);assert(fall.beginProneAirFall(voidProne,false));
assert(voidProne._skeeriUnsupportedProne&&voidProne.onBranch,'prone in a void defers to pit-loot recovery at the real height');
assert.equal(releases.length,2,'void shoves do not discard the real elevation');
const fog=read('docs/js/cloud-forest-fog.js');
const rooms=read('docs/js/ruin-room-system.js');
assert(fog.includes('const mistActive = active;'),'Kanthic uses real Cloud Forest mist instead of suppressing its 3D layers');
// Verify the actual selection expression across traditions, not the old pre-mist source text.
const depthFogSelection=fog.match(/syncUndergroundFog\((underground && mistActive[^\n]+?)\);/);
assert(depthFogSelection,'shared underground depth-fog call must remain');
const chooseDepthFog=new Function('underground','mistActive','ruinMist','kanthicMist','activeScene','return '+depthFogSelection[1]);
const sentinel={};
assert.equal(chooseDepthFog(true,true,true,true,sentinel),sentinel,'Kanthic mist retains depth fog');
assert.equal(chooseDepthFog(true,true,true,false,sentinel),null,'ordinary dungeon mist must not add opaque depth fog');
assert.equal(chooseDepthFog(true,true,false,false,sentinel),sentinel,'ordinary caves retain depth fog');
assert.equal(chooseDepthFog(true,false,true,true,sentinel),null,'disabled mist cannot leave residual depth fog');
assert(rooms.includes('withLightRegion(_ctx,_project,draw)')&&rooms.includes('roomIsolated:!!active'),
  'all ruin traditions isolate light sources by room without any projected screen-space frames');
console.log('ruin-forced-movement-collision: wall borders, upper stories, swept lunges, Skeeri and shaft slabs OK');
