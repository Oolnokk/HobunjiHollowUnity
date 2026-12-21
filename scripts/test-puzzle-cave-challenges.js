// Headless integration test of the REAL layered challenge composer, not only
// the isolated note judge. Stubs only THREE presentation and event delivery.
'use strict';
const assert=require('node:assert/strict');
const Song=require('../docs/js/puzzle-cave-melody.js'); // The authored procedural score and timing judge are the actual browser module.
const {compose}=require('../docs/js/ruin-layer-challenges.js'); // Same composed chamber code loaded in the game.
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'); // Load the real game movement occupancy registry into a standalone test context.
const footprintContext={window:{}};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../docs/js/area-footprint-blockers.js'),'utf8'),footprintContext);
const areaFootprints=footprintContext.window.AreaFootprintBlockers; // The same blocksBox(area,x,z,half,worldY) API used by game.js.

class Object3D {
  constructor(){this.children=[];this.parent=null;this.userData={};this.isObject3D=true;this.visible=true;this.position={x:0,y:0,z:0,
    set(x,y,z){this.x=x;this.y=y;this.z=z;}};}
  add(child){if(child.parent)child.parent.remove(child);this.children.push(child);child.parent=this;}
  remove(child){this.children=this.children.filter(item=>item!==child);if(child.parent===this)child.parent=null;}
}
class Group extends Object3D {}
class Geometry {dispose(){this.disposed=true;}}
class Mesh extends Object3D {constructor(geometry,material){super();this.geometry=geometry;this.material=material;}}
class Material {
  constructor(opts={}){this.hex=opts.color;this.color={setHex:color=>{this.hex=color;}};}
  dispose(){this.disposed=true;}
}
const THREE={Group,Mesh,MeshBasicMaterial:Material,BoxGeometry:Geometry,CylinderGeometry:Geometry,
  ConeGeometry:Geometry,PlaneGeometry:Geometry,DoubleSide:2}; // Runtime-facing geometry and materials needed by composed Puzzle Caves.

function eventBus(){
  const listeners=new Map(); // Registered music events are removed when the cave scene is destroyed.
  return {
    addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn);},
    removeEventListener(name,fn){listeners.get(name)?.delete(fn);},
    dispatch(name,detail){for(const fn of listeners.get(name)||[])fn({detail});},
    count(name){return listeners.get(name)?.size||0;},
  };
}

const room={x:3,z:5,w:9,d:9};
const area='puzzle_cave_test';
const parent=new Group();
let activeArea=area; // Scoped collider test switches maps without unloading the cached cave scene.
const blockers=new Map(); // Minimal DynamicSurfaces adapter records and releases the ONE authoritative cave gate blocker.
const dynamicSurfaces={registerBlocker:record=>{assert(!blockers.has(record.id),'duplicate cave collider ID');blockers.set(record.id,record);},
  remove:id=>blockers.delete(id)};

let lit=0,completed=0;
const hot=new Set(); // Fire patches with the same area-scoped positions that PersistentGroundFire.intersects receives.
const registeredFireTargets=new Map(); // Mirrors DungeonFire's registration lifecycle; its actual melee/projectile sweeps are exercised in test-dungeon-fire.js.
globalThis.DungeonFire={
  registerTarget(record){
    assert(record.object.isObject3D,'the shared fire target must use the real stone sconce mesh');
    assert(!registeredFireTargets.has(record.id),'cave target ids must be unique');
    registeredFireTargets.set(record.id,record);
    return record.id;
  },
  unregisterTarget:id=>registeredFireTargets.delete(id),
  hasTarget:id=>registeredFireTargets.has(id),
};
const torchEmitters=[]; // Stand-in for the shared authored campfire renderer; asserts both sconces reuse it and dispose it.
const puzzleFireVisuals={attachCampfireFlame(anchor,options){
  assert(anchor instanceof Group,'sconce flames use emitter anchors rather than triangle/cone geometry');
  assert(options.rateScale>0);
  const record={anchor,updates:0,disposed:false,update(){this.updates++;},dispose(){this.disposed=true;}};
  torchEmitters.push(record);return record;
}};
const fire=compose({THREE,parent,room,id:'fire-test',kind:'fireSconces',y:0,area,authoredCliffDoor:true,
  isActive:()=>activeArea===area,onSolved:()=>{completed++;},DynamicSurfaces:dynamicSurfaces,AreaFootprintBlockers:areaFootprints,
  groundFire:{intersects:(scope,x,z)=>scope===area&&hot.has(x+','+z)},puzzleFireVisuals,
  onSconceLit:()=>{lit++;},
  getPlayerPosition:()=>({x:0,z:0}),getPlayerY:()=>0,
});
assert.equal(fire.sconces.length,2);
assert.equal(torchEmitters.length,2,'two authored campfire emitters replace the old conical fire visuals');
assert(torchEmitters.every(record=>record.anchor.visible===false),'unlit torches do not emit fire');
assert(fire.sconces.every(s=>s.flame.userData.torchIgnitionBounds?.length===6&&!s.flame.visible),
  'fixed outgoing ignition sources must be hidden with unlit flames');
assert.deepEqual(fire.sconces[0].flame.userData.torchIgnitionBounds,[-.32,-.28,-.32,.32,.52,.32],
  'sconce contact is a fixed local volume rather than an invisible mesh');
assert.equal(blockers.size,2,'fire cave has one opening slab and one permanent carved stone wall, both physically registered');
const fireCollider=[...blockers.values()].find(record=>!record.id.endsWith(':permanent-rock'));
const stoneCollider=[...blockers.values()].find(record=>record.id.endsWith(':permanent-rock'));
assert(stoneCollider?.enabled(),'unbreakable rock surrounds the actual puzzle doorway');
assert(fireCollider.enabled(),'an unsolved fire cave gate blocks movement in its map');
const gateX=room.x+room.w/2,gateZ=room.z+room.d-2.8; // The sealed rock wall leaves a walkable treasure alcove behind it.
assert(areaFootprints.blocksBox(area,gateX,gateZ,.18),'player movement physically collides with a locked fire-sconce gate');
assert(!areaFootprints.blocksBox('other_map',gateX,gateZ,.18),'other maps can use the same tile coordinates without colliding with this cave');
assert(areaFootprints.blocksBox(area,room.x+.65,gateZ,.18),'the rock flank closes the left passage even while the puzzle is locked');
assert(areaFootprints.blocksBox(area,room.x+room.w-.65,gateZ,.18),'the rock flank closes the right passage even while the puzzle is locked');
assert(areaFootprints.blocksBox(area,gateX,gateZ,.18,2.5),'midair movement cannot bypass the still-taller locked stone slab');
assert(!areaFootprints.blocksBox(area,gateX,gateZ,.18,10),'high projectiles pass over the short stone gate');
activeArea='other_map';
assert(!fireCollider.enabled(),'cached cave collision never leaks into another map');
activeArea=area;
fire.tick(.016);
assert.equal(registeredFireTargets.size,2,'the live cave registers both stone sconces with shared DungeonFire');
assert.equal(completed,0,'unlit sconces cannot raise the stone gate');
hot.add(fire.sconces[0].x+','+fire.sconces[0].z);
fire.tick(.016);
assert.equal(lit,1,'actual ground fire lights the first sconce');
assert.equal(completed,0,'one live flame is insufficient');
hot.clear();
fire.tick(.016);
assert(fire.sconces[0].lit,'the first torch remains lit when its splash expires');
assert(fire.sconces[0].flame.visible,'Shattercask-lit sconce becomes a reusable torch ignition source');
assert(!fire.sconces[1].flame.visible,'the other sconce cannot give fire until lit');
hot.add(fire.sconces[1].x+','+fire.sconces[1].z);
fire.tick(.016);
assert.equal(completed,1,'second torch unlocks the gate exactly once');
assert(fire.solved,'the shared challenge records the solve');
fire.animate(1);
assert(fire.door.position.y>1.75,'opening raises the physical stone slab visual');
assert.equal(fire.backdrop,null,'the walk-through fire gate never constructs a black doorway plane');
assert(!fireCollider.enabled(),'the collider opens only after the animated gate clears the threshold');
assert(!areaFootprints.blocksBox(area,gateX,gateZ,.18),'player movement also clears the opened stone gate');
assert(areaFootprints.blocksBox(area,room.x+.65,gateZ,.18),'solving the puzzle does not open the unbreakable left flank');
assert(areaFootprints.blocksBox(area,room.x+room.w-.65,gateZ,.18),'solving the puzzle does not open the unbreakable right flank');
assert(!areaFootprints.blocksBox(area,gateX,gateZ+1.3,.18),'the reward alcove is accessible through the opened doorway');
fire.tick(.016);
assert.equal(completed,1,'a solved fire cave cannot award its treasure again');
fire.dispose();
assert.equal(registeredFireTargets.size,0,'cave teardown unregisters both DungeonFire targets');
assert(torchEmitters.every(record=>record.disposed),'cave teardown disposes both authored flame emitters');
assert.equal(blockers.size,0,'retiring the scene unregisters its physical collision');
assert.equal(areaFootprints.providerIds().length,0,'retiring the cave removes its authoritative player and NPC footprint blocker');
assert.equal(parent.children.length,0,'cave teardown removes mechanism meshes');

// Both torch contact paths use DungeonFire.onBurn, while fire flasks continue to use PersistentGroundFire.
let torchLit=0,torchSolved=0; // Distinguish this new cave's melee and thrown ignition from the ground-fire test above.
const torchCave=compose({THREE,parent,room,id:'torch-fire-test',kind:'fireSconces',y:0,area,authoredCliffDoor:true,
  isActive:()=>activeArea===area,onSolved:()=>torchSolved++,onSconceLit:()=>torchLit++,
  DynamicSurfaces:dynamicSurfaces,AreaFootprintBlockers:areaFootprints,
  groundFire:{intersects:()=>false},puzzleFireVisuals,
  getPlayerPosition:()=>({x:0,z:0}),getPlayerY:()=>0,
});
torchCave.tick(.016);
assert.equal(registeredFireTargets.size,2,'a fresh cave registers two contact targets without duplicating retired cave targets');
registeredFireTargets.clear(); // Simulates DungeonFire.clear() after exiting a Harlyao ruin with this cave scene still cached.
torchCave.tick(.016);
assert.equal(registeredFireTargets.size,2,'returning to a cached cave restores both torch contacts after the global fire registry was cleared');
const [swingTarget,throwTarget]=[...registeredFireTargets.values()];
assert.equal(swingTarget.object,torchCave.sconces[0].bracket,'melee tests the authored stone sconce, not its invisible particle emitter');
assert.equal(throwTarget.object,torchCave.sconces[1].bracket,'projectile sweep tests that same physical contact mesh');
activeArea='another_map';
assert.equal(swingTarget.isActive(),false,'torch contact never leaks into another area');
activeArea=area;
assert.equal(swingTarget.isActive(),true);
assert.equal(swingTarget.onBurn({projectile:{team:'player',dungeonFire:true}}),true,'a swung lit torch lights the first sconce through DungeonFire');
assert.equal(torchLit,1);
assert.equal(swingTarget.isActive(),false,'an already-lit stone cup is not targetable again');
assert.equal(swingTarget.onBurn({projectile:{team:'player',dungeonFire:true}}),false,'repeated contact cannot replay ignition rewards');
assert.equal(torchSolved,0,'one lit torch is insufficient to unlock the door');
assert.equal(throwTarget.onBurn({projectile:{team:'player',dungeonFire:true}}),true,'a thrown torch lights the second sconce through the same receiver');
assert.equal(torchLit,2);
assert.equal(torchSolved,1,'mixed swung and thrown contact completes the cave exactly once');
assert.equal(throwTarget.isActive(),false,'solved caves stop accepting projectile impacts');
torchCave.dispose();
assert.equal(registeredFireTargets.size,0,'tearing down a solved cave also unregisters the contact targets');
assert.equal(blockers.size,0,'the separate torch cave leaves no movement blockers');

const events=eventBus(); // The existing music bridge emits these exact instrument-input events.
const timedPickBeats=[]; // Actual composed timed cave plates emit the shared mine-pick metronome events.
globalThis.RuinInteractionAudio={metronomeTick:beat=>timedPickBeats.push(beat)};
let playing=0,closed=0,awarded=0;
const music={beginPlayerSession(){playing++;return true;},close(){closed++;}};
let player={x:room.x+room.w/2,z:room.z+room.d/2-1.6};
let floorSamples=0; // A carved floor is sampled when the cave is built.
const timed=compose({THREE,parent,room,id:'music-test',kind:'timedMelody',y:0,area,authoredCliffDoor:true,
  sampleCaveFloorY:(x,z)=>{
    floorSamples++;
    assert.deepEqual({x,z},player,'sample the floor directly below the melody plate');
    return .28;
  },
  isActive:()=>activeArea===area,onSolved:()=>awarded++,getPlayerPosition:()=>player,getPlayerY:()=>0,
  music,events,puzzleCaveMelody:Song,songOptions:{difficulty:5},DynamicSurfaces:dynamicSurfaces,AreaFootprintBlockers:areaFootprints,
});
assert.equal(floorSamples,1);
assert.equal(timed.plate.position.y,.28+.08,'melody slab sits on its carved floor tile');
assert.equal(timed.melodyPlate.y,.28,'camera framing uses the raised plate datum');
assert.equal(timed.song.measures,4,'highest-tier cave melodies occupy four full measures');
const chamber=parent.children.find(child=>child.name==='ruin-layer-challenge-music-test');
const musicPosts=chamber.children.filter(child=>/^puzzle-cave-melody-pillar-\d+$/.test(child.name));
assert.equal(musicPosts.length,2,'a cave melody has two symmetrical freestanding carved pillars');
assert.equal(musicPosts[0].position.y,musicPosts[1].position.y,'both music posts have identical heights');
assert(Math.abs(musicPosts[0].position.x+musicPosts[1].position.x-2*gateX)<.001,
  'both musical pillars are equally spaced on opposite sides of the cave doorway');
assert(timed.scorePanel?.children.length===timed.song.notes.length,
  'headless fallback still places every numbered note on the paired pillars');
for(let i=0;i<timed.song.notes.length;i++)assert.equal(timed.glyphs[i].position.x,musicPosts[i%2].position.x,
  'all fallback glyphs use authored pillar columns in their real melody order');
assert.equal(blockers.size,2,'music cave registers both the lockable slab and permanently unbreakable stone flanks');
const timedCollider=[...blockers.values()].find(record=>!record.id.endsWith(':permanent-rock'));
assert(timedCollider.enabled(),'the music gate starts physically locked');
assert(areaFootprints.blocksBox(area,gateX,gateZ,.18),'the stone-song gate blocks real player movement until solved');
assert.equal(events.count('hobunji-kurraya-puzzle-note'),1,'only real instrument notes reach the score');
timed.tick(0);
assert.equal(timedPickBeats.length,1,'standing on the music plate starts exactly one mine-pick metronome beat');
assert.equal(timedPickBeats[0].downbeat,true,'the immediate first pick accent is on beat one');
assert.equal(playing,0,"the pressure plate must not open or equip the player's instrument");
assert(timed.scorePanel?.visible||timed.inscription?.group.visible,'the glowing Scratchbone score appears while on the plate');
assert.equal(timed.glyphs[1].material.hex,0xeaf5ff,'a non-current interior note is softly white');
const frozenGlyphLocations=timed.glyphs.map(glyph=>({...glyph.position})); // Physical carvings remain in their authored coordinates for all timing transitions.
const frozenGlyphGeometries=timed.glyphs.map(glyph=>glyph.geometry); // Only halo brightness/radius can change, never the carved numeral plane.
timed.tick(.10);
assert.notEqual(timed.glyphs[0].material.hex,0xeaf5ff,
  'the current indoor note gradually shifts from inactive white toward strong yellow');
assert.equal(timed.glyphs[1].material.hex,0xeaf5ff,
  'the next note remains neutral white rather than growing a fake larger engraving');
const firstNote=timed.song.notes[0].index;
events.dispatch('hobunji-kurraya-puzzle-note',{area:'wrong_map',noteIndex:firstNote});
assert.equal(timed.session.snapshot().progress,0,'an instrument in another map cannot solve the cave');
events.dispatch('hobunji-kurraya-puzzle-note',{area,noteIndex:(firstNote+1)%8});
assert.equal(timed.session.snapshot().progress,0,'wrong notes invalidate the attempt');
assert.equal(timed.glyphs[0].material.hex,0xff6666,
  'the current interior carving flashes red immediately for an incorrect played pitch');
assert(timed.glyphs.every((glyph,index)=>glyph.geometry===frozenGlyphGeometries[index]&&
    glyph.position.x===frozenGlyphLocations[index].x&&glyph.position.y===frozenGlyphLocations[index].y),
  'white-yellow-red focus transitions must never alter physical carved geometry or placement');
player={x:room.x,z:room.z};
timed.tick(.016);
assert.equal(closed,0,'leaving the plate must not close a player-owned instrument');
assert(!timed.scorePanel?.visible&&!timed.inscription?.group.visible,'the score hides again after leaving the plate');
events.dispatch('hobunji-kurraya-puzzle-note',{area,noteIndex:firstNote});
assert.equal(timed.session.snapshot().progress,0,'off-plate notes have no effect');
player={x:room.x+room.w/2,z:room.z+room.d/2-1.6};
timed.tick(0);
assert.equal(playing,0,'returning to the pressure plate still must not commandeer the instrument');
assert(timed.scorePanel?.visible||timed.inscription?.group.visible,'the same clue reappears on the plate');
let elapsed=0; // Total score time advanced through the actual composed chamber tick.
for(let index=0;index<timed.song.notes.length;index++){
  const note=timed.song.notes[index];
  const target=(note.startTick+.10)*timed.song.secondsPerTick;
  while(elapsed<target-1e-8){
    const amount=Math.min(.05,target-elapsed);
    timed.tick(amount);
    elapsed+=amount;
  }
  assert.equal(timed.session.activeIndex(),index,'the composed chamber lights the expected note');
  events.dispatch('hobunji-kurraya-puzzle-note',{area,noteIndex:note.index});
}
assert.equal(awarded,1,'a complete correct performance grants treasure once');
assert(timed.solved,'the authored gate is unlocked');
assert(areaFootprints.blocksBox(area,gateX,gateZ,.18),'the gate remains physically solid during its opening animation');
timed.animate(.52);
assert(areaFootprints.blocksBox(area,gateX,gateZ,.18),'the still-rising music slab cannot be walked through');
timed.animate(.35);
assert.equal(timed.backdrop,null,'the walk-through instrument gate never constructs a black doorway plane');
assert(!areaFootprints.blocksBox(area,gateX,gateZ,.18),'the fully raised music slab no longer blocks player movement');
assert(areaFootprints.blocksBox(area,room.x+.65,gateZ,.18),"the music gate\'s unbreakable rock flanks persist after unlocking");
assert.equal(closed,0,'finishing the song must not close a manually equipped instrument');
timed.dispose();
for(const [tier,difficulty] of [['cave',3],['hole',4],['lich',5]]){
  const ruin=compose({THREE,parent,room,id:'ruin-music-difficulty-test',kind:'timedMelody',y:0,
    isActive:()=>false,onSolved:()=>{},puzzleCaveMelody:Song,ruinTier:tier}); // Same chamber ID, different parent ruin rarity.
  assert.equal(ruin.song.difficulty,difficulty,'layered ruin song difficulty follows the supplied ruin tier');
  assert(ruin.song.measures>=2,'layered ruin melodies preserve the cave composer\'s multi-bar rhythm');
  ruin.dispose();
}
assert.equal(blockers.size,0,'music cave disposes the registered collider');
assert.equal(areaFootprints.providerIds().length,0,'music cave also unregisters the movement collider');
assert.equal(events.count('hobunji-kurraya-puzzle-note'),0,'cave teardown unregisters live music events');
assert.equal(parent.children.length,0,'cave teardown has no permanent authored scene nodes');
{
  let highCompleted=0; // Count only the new high-tier puzzle solve.
  const high=compose({THREE,parent,room,id:'world-level-fire',kind:'fireSconces',y:0,area,authoredCliffDoor:true,sconceCount:4,
    isActive:()=>true,onSolved:()=>{highCompleted++;},DynamicSurfaces:dynamicSurfaces,AreaFootprintBlockers:areaFootprints,
    groundFire:{intersects:(scope,x,z)=>scope===area&&hot.has(x+','+z)},
    getPlayerPosition:()=>({x:0,z:0}),getPlayerY:()=>0,
  });
  assert.equal(high.sconces.length,4,'late world fire puzzles contain four targets');
  for(const s of high.sconces.slice(2)){
    assert.equal(s.bracket.position.y,.16,'without a floor sampler a freestanding cup rests on the room floor');
    assert(Math.abs(s.flame.position.y-.38)<1e-9,'freestanding flame moves with its cup');
  }
  assert(high.sconces.every(s=>Math.abs(s.x-(room.x+room.w/2))>=2.5),'extra targets never occupy the central passage');
  for(const sconce of high.sconces.slice(0,3)){hot.add(sconce.x+','+sconce.z);high.tick(.016);hot.clear();}
  assert.equal(highCompleted,0,'three targets cannot open a four-target gate');
  const last=high.sconces[3];
  hot.add(last.x+','+last.z);high.tick(.016);hot.clear();
  assert.equal(highCompleted,1,'the fourth target opens the gate exactly once');
  high.dispose();
}
// Exercise distinct floor heights at each side-aisle brazier, with both higher-difficulty counts.
for(const count of [3,4]){
  const samples=[]; // The existing floor sampler records world coordinates, not the door's elevation.
  const sampleCaveFloorY=(x,z)=>{samples.push([x,z]);return x<room.x+room.w/2 ? .24 : -.11;};
  const cave=compose({THREE,parent,room,id:'grounded-fire-'+count,kind:'fireSconces',y:0,area,
    authoredCliffDoor:true,sconceCount:count,sampleCaveFloorY,isActive:()=>true,onSolved:()=>{},
    DynamicSurfaces:dynamicSurfaces,AreaFootprintBlockers:areaFootprints,
    groundFire:{intersects:()=>false},getPlayerPosition:()=>({x:0,z:0}),getPlayerY:()=>0});
  for(const s of cave.sconces){
    const floor=s.x<room.x+room.w/2 ? .24 : -.11; // Deliberately different support under left and right cups, including negative terrain.
    const expected=s.index<2?1.20:floor+.16;
    assert(Math.abs(s.bracket.position.y-expected)<1e-9,'only freestanding cups follow their local floor');
    assert(Math.abs(s.flame.position.y-expected-.22)<1e-9,'flame and outgoing ignition bounds follow cup');
    if(s.index>=2){
      assert(samples.some(([x,z])=>x===s.x&&z===s.z),'support sampled at the actual cup position');
      assert.equal(s.x,room.x+room.w/2+(s.index===2?-3:3),'ground cup stays on the generator-reserved side-aisle tile');
      assert(Math.abs(s.z-(room.z+room.d/2))<1e-9,'ground cup stays centered along the reserved row');
      for(const coordinate of [s.x,s.z])assert(Math.floor(coordinate-.32)===Math.floor(coordinate+.32),'the entire cup base sits on a single tile');
    }
  }
  cave.tick(.016);
  assert.equal(registeredFireTargets.size,count,'all grounded and wall-mounted cups remain ignition targets');
  for(const s of cave.sconces)assert([...registeredFireTargets.values()].some(target=>target.object===s.bracket),'incoming ignition uses the relocated mesh');
  cave.dispose();
  assert.equal(registeredFireTargets.size,0,'grounded cups release ignition targets');
}
console.log('Puzzle Cave chambers: manual instrument notes, plate-only score reveal, dual fire sconces, gate rising, one-shot solve and disposal PASS.');

// Generated cavities use the shared allocator, so the trigger checks must follow
// the materialized plate and cup positions rather than the old fixed coordinates.
{
  let actor={x:0,z:0},solves=0;
  const relocated=compose({THREE,parent,room,id:'allocated-cave',ruinSeed:1942,kind:'cavePressurePlate',
    authoredCliffDoor:true,y:0,area,isActive:()=>true,getPlayerPosition:()=>actor,getPlayerY:()=>.2,
    sampleCaveFloorY:()=>.2,onSolved:()=>solves++,DynamicSurfaces:dynamicSurfaces,AreaFootprintBlockers:areaFootprints});
  assert(relocated.slotLayout?.plate);
  relocated.tick(.05);assert.equal(solves,0);
  actor={x:relocated.plate.position.x,z:relocated.plate.position.z};
  assert.equal(relocated.plate.position.y,.28);
  relocated.tick(.05);assert.equal(solves,1,'the relocated physical plate unlocks its own cave');
  relocated.dispose();
  const allocated=compose({THREE,parent,room,id:'allocated-fire-cave',ruinSeed:57,kind:'fireSconces',
    authoredCliffDoor:true,y:0,area,sconceCount:4,isActive:()=>true,getPlayerPosition:()=>actor,getPlayerY:()=>0,
    sampleCaveFloorY:()=>.22,onSolved:()=>solves++,DynamicSurfaces:dynamicSurfaces,AreaFootprintBlockers:areaFootprints,
    groundFire:{intersects:(scope,x,z)=>scope===area&&hot.has(x+','+z)}});
  for(const [i,s] of allocated.sconces.entries()){
    assert.equal(s.x,allocated.slotLayout.sconces[i].x);
    assert.equal(s.z,allocated.slotLayout.sconces[i].z);
    assert(Math.abs(s.bracket.position.y-(s.mounted?1.20:.38))<1e-8);
    hot.add(s.x+','+s.z);
  }
  allocated.tick(.05);assert.equal(solves,2);
  hot.clear();allocated.dispose();assert.equal(blockers.size,0);assert.equal(registeredFireTargets.size,0);
}

// Restoring a completed fire cave is silent, removes its gate obstruction,
// and immediately reflects the already-lit sconces without registering heat targets.
{
  let solves=0;
  const loaded=compose({THREE,parent,room,id:'saved-fire-cave',kind:'fireSconces',authoredCliffDoor:true,y:0,area,
    isActive:()=>true,getPlayerPosition:()=>({x:0,z:0}),getPlayerY:()=>0,onSolved:()=>solves++,
    DynamicSurfaces:dynamicSurfaces,AreaFootprintBlockers:areaFootprints});
  loaded.restorePuzzle();loaded.restorePuzzle();
  assert(loaded.solved&&loaded.doorRise===1&&loaded.sconces.every(s=>s.lit&&s.flame.visible));
  assert(!blockers.get(loaded.colliderId).enabled(),'the saved gate is physically open');
  assert(blockers.get(loaded.stoneColliderId).enabled(),'permanent stone flanks stay solid');
  loaded.tick(.05);assert.equal(registeredFireTargets.size,0);
  assert.equal(solves,0,'no duplicate reward or progress callback');
  loaded.dispose();assert.equal(blockers.size,0);
}
