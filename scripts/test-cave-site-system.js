const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const path = require('path');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'docs/js/cave-site-system.js'), 'utf8');
const indexHtml = require('./classic-script-group-index.js').expandClassicScriptGroups(); // Parser order with group manifests expanded.

function rngFactory(seedText) {
  let h = 2166136261 >>> 0;
  for (const ch of String(seedText)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  let a = h || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const storage = new Map();
const context = {
  console,
  setTimeout,
  clearTimeout,
  Promise,
  URL,
  localStorage: {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
  },
};
context.window = context;
context.WildernessMapGenerator = context.window.WildernessMapGenerator = { makeRng: rngFactory };
context.__farmLog = () => {};
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'docs/js/cavern-sculptor.js'), 'utf8'), context);
// Placement fixtures use a flat floor and a downward-facing roof; the boundary integration test runs the real SDF carve.
context.CavernSculptor.carveFootprintCavern = floor => {
  const cols = Math.max(...floor.map(tile => tile[0])) + 1, rows = Math.max(...floor.map(tile => tile[1])) + 1; // Flat test surface covers every requested tile.
  return { mesh:{
    positions:[0,0,0, cols,0,0, 0,0,rows, cols,0,rows, 0,6,0, cols,6,0, 0,6,rows, cols,6,rows],
    indices:[0,2,1,1,2,3, 4,5,6,5,7,6],
  } };
};
vm.runInContext(fs.readFileSync(path.join(root, 'docs/js/cavern-generator.js'), 'utf8'), context);
const expandCavernMapData = context.CavernGenerator.expandCavernMapData; // Keep the real footprint/collision/grounding owner when testing later installation hooks.
vm.runInContext(fs.readFileSync(path.join(root, 'docs/js/cave-tripwire-traps.js'), 'utf8'), context, { filename: 'cave-tripwire-traps.js' });
vm.runInContext(source, context, { filename: 'cave-site-system.js' });
const Cave = context.CaveSiteSystem;
assert(Cave, 'CaveSiteSystem exports');
{
  const progSource = fs.readFileSync(path.join(root,'docs/js/enemy-tier-progression.js'),'utf8');
  let townValue=0; context.TownMine={getTownValue:()=>townValue};
  vm.runInContext(progSource,context);
  const fresh={signature:'world-level-fresh-cave'}, late={signature:'world-level-late-cave'};
  assert.equal(Cave.puzzleDifficultyFor(fresh,'interior',.52),2);
  townValue=12;
  assert.equal(Cave.puzzleDifficultyFor(late,'interior',.52),4);
  assert.equal(Cave.puzzleDifficultyFor(fresh,'interior',.52),2,'cached cave difficulty cannot change on re-entry');
  assert.equal(Cave.puzzleDifficultyFor(fresh,'exterior',.52),4,'exterior and interior are separately fixed');
  const persisted = {window:null,__hobunjiPlayerProfile:{worldId:'difficulty-save-test'},TownMine:{getTownValue:()=>townValue},setTimeout:()=>0,console};
  persisted.window=persisted; vm.createContext(persisted);vm.runInContext(progSource,persisted);vm.runInContext(source,persisted);
  townValue=0;
  const live=persisted.CaveSiteSystem;
  assert.equal(live.puzzleDifficultyFor(fresh,'interior',.52),2);
  assert.equal(live.puzzleDifficultyFor(fresh,'exterior',.999),5);
  const saved=live.serialize();
  assert.equal(saved.sites[fresh.signature].puzzleDifficulty,2);
  assert.equal(saved.sites[fresh.signature].outdoorPuzzleDifficulty,5);
  townValue=12;live.restore(saved);
  assert.equal(live.puzzleDifficultyFor(fresh,'interior',.52),2,'world reload retains the original difficulty even after progression');
  assert.equal(live.puzzleDifficultyFor(late,'interior',.52),4);
  assert.equal(live.serialize().sites[fresh.signature].outdoorPuzzleDifficulty,5,'adding a new site preserves other saved fields');
  delete context.EnemyTierProgression; delete context.TownMine; // Preserve legacy geometry fixtures below.
}

// Exercise the production roof sampler on a sloping vault and a raised floor.
function pillarFixture(withRoof = true) {
  const floor = [], floorSurfaceByTile = {};
  for (let row=0;row<13;row++) for (let col=0;col<13;col++) {
    floor.push([col,row]); floorSurfaceByTile[col+','+row]=.2;
  }
  return {floor,floorSurfaceByTile,colliders:[],exitCol:6,exitRow:0,exits:[{tiles:[[6,0]]}],
    mesh:{positions:[0,.2,0,13,.2,0,0,.2,13,13,.2,13,...(withRoof?[0,5,0,13,6,0,0,5,13,13,6,13]:[])],
      indices:[0,2,1,1,2,3,...(withRoof?[4,5,6,5,7,6]:[])]}};
}
function placePillars(map,shattercasks=[]) {
  return Cave.__test.addPuzzleCavePillars(map,{puzzleCave:{col:6,row:6},shattercasks});
}
{
  const map = pillarFixture(), shell = map.mesh;
  const pillars = placePillars(map,[{col:3,row:2}]); // First left candidate is too close to a flame charge.
  assert.equal(pillars.length,2,'one solid pillar on each available side of the puzzle');
  assert.equal(pillars[0].row,4,'occupied first slot uses the alternate side-aisle tile');
  assert.equal(map.colliders.length,2,'only visible pillars become solid tiles');
  assert.equal(map.mesh.positions.length-shell.positions.length,96,'two eight-sided columns add only 32 vertices');
  assert.equal(map.mesh.indices.length-shell.indices.length,96,'two columns add only 32 triangles');
  assert.equal(shell.positions.length,24,'cached carved rock is not mutated');
  for (const p of pillars) {
    assert(p.bottomY<p.groundY && p.topY>p.roofY,'both ends are embedded in the sampled surfaces');
    assert(map.colliders.some(([c,r])=>c===p.col&&r===p.row),'visual and collision share the same tile');
    assert(!Cave.__test.floorTiles(map).some(t=>t.col===p.col&&t.row===p.row),'placement helpers exclude the new solid tile');
  }
  // The first side triangle must face away from the column center (FrontSide cave material).
  const vertices=map.mesh.positions, [ia,ib,ic]=map.mesh.indices.slice(shell.indices.length,shell.indices.length+3).map(i=>i*3);
  const ab=[vertices[ib]-vertices[ia],vertices[ib+1]-vertices[ia+1],vertices[ib+2]-vertices[ia+2]];
  const ac=[vertices[ic]-vertices[ia],vertices[ic+1]-vertices[ia+1],vertices[ic+2]-vertices[ia+2]];
  const nx=ab[1]*ac[2]-ab[2]*ac[1],nz=ab[0]*ac[1]-ab[1]*ac[0];
  assert(nx*(vertices[ia]-pillars[0].col-.5)+nz*(vertices[ia+2]-pillars[0].row-.5)>0,'pillar triangles face outward');
  const noRoof = pillarFixture(false), bareShell=noRoof.mesh;
  assert.equal(placePillars(noRoof).length,0,'unknown ceiling produces no floating pillar');
  assert.equal(noRoof.colliders.length,0,'unknown ceiling produces no invisible blocker');
  assert.strictEqual(noRoof.mesh,bareShell,'no-op keeps original mesh');
  const obstructed=pillarFixture();
  assert.equal(placePillars(obstructed,[{col:3,row:3}]).length,1,'fully occupied side is skipped safely');
  const split=pillarFixture(); // Only the candidate tile connects two branches; a new column must not sever them.
  split.floor=[[0,3],[1,3],[2,3],[3,3],[4,3],[5,3],[3,2],[3,4]];
  split.exitCol=0;split.exitRow=3;split.exits=[{tiles:[[0,3]]}];
  // The first candidate has all four neighbors and is well outside exit clearance,
  // so only the reachability check can reject it. The second lacks neighbors.
  assert.equal(placePillars(split).length,0,'four-neighbor articulation tile cannot receive a column');
  assert.equal(split.colliders.length,0,'rejected connectivity candidate leaves no blocker');
}


// Existing den anchors are promoted in place, not replaced.
const workspace = {
  animalDens: [
    { id: 'animalDen_0', x: 10, y: 10, w: 3, h: 3, mouthAnchor: { x: 11, y: 13 } },
    { id: 'animalDen_1', x: 30, y: 12, w: 3, h: 3, mouthAnchor: { x: 31, y: 15 } },
    { id: 'animalDen_2', x: 52, y: 18, w: 3, h: 3, mouthAnchor: { x: 53, y: 21 } },
    { id: 'animalDen_3', x: 70, y: 25, w: 3, h: 3, mouthAnchor: { x: 71, y: 28 } },
  ],
};
const originalIds = workspace.animalDens.map(den => den.id);
const profilesA = Cave.applyWorkspaceProfiles('map_test_wilds', workspace);
assert.deepEqual(workspace.animalDens.map(den => den.id), originalIds, 'promoting caves preserves legacy den ids');
assert.equal(workspace.caveSites.length, workspace.animalDens.length, 'explicit caveSites mirrors every compatibility anchor');
assert(profilesA.some(profile => profile.layers.includes(Cave.TYPES.ANIMAL_DEN)), 'at least one animal den survives per generated cave set');
assert(workspace.animalDens.every(den => den.caveSite && typeof den.isAnimalDen === 'boolean'), 'compatibility records are tagged with cave semantics');
const deterministic = workspace.animalDens.map(den => Cave.__test.rollProfile('map_test_wilds', den).primary);
const deterministicAgain = workspace.animalDens.map(den => Cave.__test.rollProfile('map_test_wilds', den).primary);
assert.deepEqual(deterministic, deterministicAgain, 'profile rolls are deterministic');

// Two rooms joined by a single corridor tile give the separator finder an unambiguous mineable wall.
function twoRoomFloor() {
  const floor = [];
  for (let r = 1; r <= 5; r++) for (let c = 1; c <= 5; c++) floor.push([c, r]);
  floor.push([6, 3]);
  for (let r = 1; r <= 5; r++) for (let c = 7; c <= 11; c++) floor.push([c, r]);
  return floor;
}
function baseMap(id) {
  return {
    id,
    name: 'A Dark Burrow',
    cols: 13,
    rows: 7,
    floor: twoRoomFloor(),
    exitCol: 1,
    exitRow: 3,
    exits: [{ id: 'den_exit', label: 'Back outside', tiles: [[1,3]], targetMap: '' }],
    furniture: [],
    oreRocks: [{ col: 2, row: 1, oreKind: 'stone' }],
    creatureSpawns: [{ kind: 'gar-wolf', col: 4, row: 3 }],
    nestCol: 4,
    nestRow: 3,
    denMotherKind: 'gar-wolf-den-mother',
  };
}
// Real cave maps have solid rim/collider tiles on both edges of every corridor.
// That rim cannot prohibit the very wall-to-wall cut that defines a separator.
function withRockRim(map) {
  const floors = new Set(map.floor.map(tile => tile.join(','))); // Authoritative walkable footprint for synthetic cave boundary construction.
  const rim = new Set(); // Nonwalkable rock cells exactly surrounding the cavern, as produced by CavernGenerator.
  for (const [col, row] of map.floor) for (const [dc, dr] of [[1,0],[-1,0],[0,1],[0,-1]]) {
    const key = (col + dc) + ',' + (row + dr);
    if (!floors.has(key)) rim.add(key);
  }
  map.outerRimTiles = [...rim].map(key => key.split(',').map(Number));
  map.colliders = map.outerRimTiles.map(cell => [...cell]);
  return map;
}
const rimmed = withRockRim(baseMap('rimmed_separator_test'));
const rimReservations = new Set(rimmed.outerRimTiles.map(cell => cell.join(',')));
const rimPlan = { separator: null };
const wallSeedRng = rngFactory('rimmed-cave'); // Original seeded stream used to verify wall creation keeps its historical RNG draw.
let wallSeedDraws = 0; // Counts the retired wall-ore roll so later cave placements retain their seed sequence.
assert(Cave.__test.installMineableSeparator(rimmed, () => { wallSeedDraws++; return wallSeedRng(); }, rimReservations, rimPlan),
  'realistic rim/colliders no longer reject the cave corridor');
assert.equal(wallSeedDraws, 1, 'stone walls consume the former single ore roll to preserve seeded cave contents');
assert(rimPlan.separator.cells.some(tile => tile.layer === 5), 'the rimmed corridor still receives five contiguous mineable rock strata');
assert(rimReservations.has('6,3'), 'installed wall is reserved for later features');
const separator = Cave.__test.findMineableSeparator(baseMap('separator_test'));
assert(separator && separator.col === 6 && separator.row === 3, 'separator finder picks the existing corridor as a mineable partition');
assert(separator.nearKeys.length >= 20 && separator.farKeys.length >= 20, 'separator preserves substantial chambers on both sides');

// Real cavern corridors are usually 2-3 tiles wide: the wall must span the whole corridor.
const wideFloor = [];
for (let r = 1; r <= 6; r++) for (let c = 1; c <= 6; c++) wideFloor.push([c, r]);
wideFloor.push([7, 3], [7, 4], [8, 3], [8, 4]);
for (let r = 1; r <= 6; r++) for (let c = 9; c <= 14; c++) wideFloor.push([c, r]);
const wideSeparator = Cave.__test.findMineableSeparator({ ...baseMap('wide_separator_test'), cols: 16, rows: 8, floor: wideFloor });
assert(wideSeparator && wideSeparator.cells.length === 2, 'two-wide corridor gets a two-rock wall');
assert(wideSeparator.cells.every(cell => cell.col === 7 || cell.col === 8), 'wall sits in the corridor');
const wideFloorKeys = new Set(wideFloor.map(([c, r]) => `${c},${r}`));
for (const cell of wideSeparator.cells) wideFloorKeys.delete(`${cell.col},${cell.row}`);
assert.equal(wideSeparator.nearKeys.length + wideSeparator.farKeys.length, wideFloorKeys.size, 'wall fully partitions the cave');

function installProfile(profile) {
  Cave.__test.sitesByMapId.set(profile.mapId, JSON.parse(JSON.stringify(profile)));
}
function profile(mapId, contents, inhabitant = Cave.TYPES.NONE) {
  return {
    schema: 2, id: 'cave_manual', zoneId: 'map_test_wilds', denId: mapId,
    mapId, signature: `manual:${mapId}`,
    contents, inhabitant,
    layers: [contents, inhabitant].filter(type => type !== Cave.TYPES.NONE), exteriorLabel: 'Cave',
    discoveredLabel: Cave.__test.caveTitle(contents, inhabitant),
    mouthAnchor: { x: 1, y: 3 }, source: 'test',
  };
}
function decorate(p) {
  installProfile(p);
  const map = baseMap(p.mapId); // Multi-goal animal fixtures need a second room outside the new eight-tile nest berth.
  if (p.inhabitant === 'animal_den' || p.contents === 'ruin_entrance') for (let row = 6; row <= 15; row++) {
    for (let col = 1; col <= 5; col++) map.floor.push([col,row]);
    if (p.contents === 'ruin_entrance') for (let col = 7; col <= 11; col++) map.floor.push([col,row]);
  }
  return Cave.decorateCavernMapData(p.mapId, map);
}

// Two independent layers: every contents type and every inhabitant occurs.
const CONTENTS = ['ore_mine', 'trapped_cache', 'catacomb', 'ruin_entrance', 'mushroom_cave', 'puzzle_cave'];
const INHABITANTS = ['animal_den', 'bandit_hideout', 'none'];
const rolled = Array.from({ length: 400 }, (_, i) => Cave.__test.rollProfile('map_roll_zone', { id: `animalDen_${i}`, x: i * 7, y: i * 3 }));
for (const type of CONTENTS.filter(type => type !== 'puzzle_cave')) assert(rolled.some(p => p.contents === type), 'ordinary contents '+type+' can roll');
for (const type of INHABITANTS) assert(rolled.some(p => p.inhabitant === type), `inhabitant ${type} can roll`);
assert(rolled.every(p => CONTENTS.includes(p.contents) && INHABITANTS.includes(p.inhabitant)), 'every cave has exactly one contents and one inhabitant');
assert(rolled.every(p => p.contents !== 'puzzle_cave'), 'Puzzle Caves never consume an ordinary cave contents slot');
const independentShelves = Array.from({length:30},(_,i)=>({
  id:'mini_'+i,base:{footprint:[[1,1]]},
  footprint:[{c:i*5+2,r:10},{c:i*5+3,r:10},{c:i*5+2,r:11},{c:i*5+3,r:11}],
  x:i*5+2.5,z:10.5,y:2,width:2.2,depth:1.5,normal:{x:0,z:1},tangent:{x:1,z:0},
})); // Independent ledge fixtures: no animal den or ordinary cave anchor accompanies them.
const outdoor = Cave.registerOutdoorPuzzleSites('map_test_wilds',independentShelves);
assert(outdoor.length>=4 && outdoor.length<=24, 'generous independent cliff door population respects the cap');
assert(outdoor.every(site=>site.contents==='puzzle_cave'&&site.inhabitant==='none'&&site.source==='independent_cliff'),
  'outdoor sites are player-only puzzle caves without wildlife ownership');
assert.deepEqual(Cave.registerOutdoorPuzzleSites('map_test_wilds',independentShelves),outdoor,
  'independent cliff door rolls are stable within a world and Tothal cycle');
assert.equal(Cave.sitesForZone('map_test_wilds').length,workspace.animalDens.length,
  'outdoor puzzle density does not consume or duplicate ordinary cave anchors');
assert.equal(Cave.__test.caveTitle('mushroom_cave', 'animal_den'), 'Mushroom Cave — Animal Den', 'label names both layers');
assert.equal(Cave.__test.caveTitle('ore_mine', 'none'), 'Ore-rich Cave', 'uninhabited caves are named by contents only');

// Real Puzzle Cave generation must carve an accessible one-puzzle room instead
// of silently labelling a former den cave while leaving it empty.
const puzzleCaves=[]; // Seeded one-room caverns used to cover both authored puzzle mechanisms.
for(let i=0;i<32 && (!puzzleCaves.some(map=>map.cavePuzzle?.kind==='fireSconces') ||
                      !puzzleCaves.some(map=>map.cavePuzzle?.kind==='timedMelody'));i++){
  puzzleCaves.push(decorate(profile('map_i_test_puzzle_'+i,'puzzle_cave')));
}
assert(puzzleCaves.some(map=>map.cavePuzzle?.kind==='fireSconces'),
  'a fire-sconce Puzzle Cave can be generated');
assert(puzzleCaves.some(map=>map.cavePuzzle?.kind==='timedMelody'),
  'a timed-melody Puzzle Cave can be generated');
for(const map of puzzleCaves){
  const puzzle=map.cavePuzzle;
  assert(puzzle && puzzle.room.width===9 && puzzle.room.depth===9,
    'Puzzle Cave always receives its own nine-by-nine room');
  const originalHeight=context.CavernGenerator.caveShape().base; // Every puzzle-room carve must be twice as high as ordinary tunnels.
  assert(map.cavernTallTiles?.some(tile=>tile[0]===puzzle.col&&tile[1]===puzzle.row),
    'the puzzle center is registered as a tall vault point for the real SDF carver');
  assert(map.cavernPuzzleCeilingScale>=originalHeight*2,
    'the puzzle vault is at least twice ordinary cave height');
  assert(map.cavernCarvedHeightScale>=originalHeight*2,
    'the actual clearance recarve uses the requested double-height sculpt volume');
  const floorKeys=new Set(map.floor.map(tile=>tile.join(','))); // Source-of-truth carved floor validates puzzle placement.
  for(let row=puzzle.room.row;row<puzzle.room.row+9;row++)
    for(let col=puzzle.room.col;col<puzzle.room.col+9;col++)
      assert(floorKeys.has(col+','+row), 'the whole challenge room remains walkable after cavern collision carving');
  assert.equal(map.creatureSpawns.length,0,'Puzzle Cave contains no inherited Den-Mother spawns');
  const exitWall=map.puzzleCaveExitWall;
  assert(exitWall,'puzzle cave has a permanent boundary stone exit');
  const exit=map.exits.find(e=>e.id==='den_exit');
  assert(exit.puzzleCaveStoneExit && !exit.generateDoor,'no generic facade or wooden door on the stone exit');
  assert.deepEqual(JSON.parse(JSON.stringify(exit.tiles)),[[exitWall.col,exitWall.row]]);
  assert(floorKeys.has(exitWall.col+','+exitWall.row),'exit interaction remains on playable floor');
  assert(!floorKeys.has((exitWall.col+exitWall.dx)+','+(exitWall.row+exitWall.dz)),'door faces a nonwalkable cave boundary');
  assert(floorKeys.has((exitWall.col-exitWall.dx)+','+(exitWall.row-exitWall.dz)),'exit has an inward walkable approach');
  assert(!map.mesh.exteriorMouth,'stone exit does not carry generic daylight aperture metadata');
  assert.equal(map.entrySpots.den_exit.col,exitWall.col);
  assert.equal(map.entrySpots.den_exit.row,exitWall.row);
  const exitProp=map.caveProps.find(p=>p.id==='puzzle-cave-boundary-exit');
  assert(exitProp?.key==='cliffGate'&&exitProp.alwaysOpen&&exitProp.embedded,'reuse the permanently open authored interior gate');
  assert(!map.oreRocks.some(p=>(p.col===exitWall.col&&p.row===exitWall.row)||(p.col===exitWall.col-exitWall.dx&&p.row===exitWall.row-exitWall.dz)),'exit and inward step never overlap mineable rock');
  assert(map.oreRocks.every(rock=>rock.col<puzzle.room.col||rock.col>=puzzle.room.col+9||
    rock.row<puzzle.room.row||rock.row>=puzzle.room.row+9),'natural ore cannot occupy the puzzle chamber');
  assert(Object.values(puzzle.gateReachability).every(Boolean),'all generated puzzle variants pass the final closed/open traversal');
  const treasure=map.cavePuzzleTreasure; // The earned loot has a tangible authored chest even when it is initially concealed.
  assert(treasure&&floorKeys.has(treasure.col+','+treasure.row),'puzzle chest is on an actual carved floor tile');
  const gateZ=puzzle.room.row+9-2.8; // Same chamber gate depth used by the live puzzle compositor.
  assert(treasure.row+.5-gateZ>1.05,"the treasure is beyond the player\'s front-of-door interaction reach");
  assert(treasure.row+.5-gateZ<2,'the opened passage leads to a nearby, walkable reward alcove');
  assert(map.caveProps.some(prop=>prop.id===treasure.id&&prop.key==='ruinDungeonChestT2'),
    'both puzzle types build the ordinary authored bronze treasure chest');
  if(puzzle.kind==='fireSconces'){
    const charges=map.caveShattercasks.filter(charge=>charge.kind==='flameShattercask'&&charge.guaranteed);
    assert.equal(charges.length,2,'two usable flame charges prevent a one-use fire-sconce softlock');
    assert(charges.every(charge=>floorKeys.has(charge.col+','+charge.row)),
      'both flame charges are on rendered cave floor');
    assert(Math.hypot(charges[0].col-charges[1].col,charges[0].row-charges[1].row)>=2,
      'two charges do not overlap');
  }
}

// Generate actual late-world chambers, not just synthetic composer records.
{
  context.TownMine={getTownValue:()=>12};
  vm.runInContext(fs.readFileSync(path.join(root,'docs/js/enemy-tier-progression.js'),'utf8'),context);
  let high=null;
  for(let i=0;i<80&&!high;i++){
    const map=decorate(profile('map_i_test_late_fire_'+i,'puzzle_cave'));
    if(map.cavePuzzle?.kind==='fireSconces'&&map.cavePuzzle.difficulty===5)high=map;
  }
  assert(high,'high Town Value produces expert fire chambers');
  assert.equal(high.cavePuzzle.sconceCount,4,'expert chamber fits all four sconces');
  assert.equal(high.caveShattercasks.filter(c=>c.kind==='flameShattercask'&&c.guaranteed).length,4,'all four expert sconces have reachable supplies');
  assert(Object.values(high.cavePuzzle.gateReachability).every(Boolean),'expert chamber retains closed/open reachability');
  delete context.EnemyTierProgression;delete context.TownMine;
}

// Reproduce a cave whose entrance is on the high-row side of the old chamber:
 // its farthest floor is at low rows, so distance-only selection puts the player
 // behind the closed stone wall. Also cover a bent approach from the side.
for(const bent of [false,true]){
  const p=profile('map_i_test_gate_approach_'+bent,'puzzle_cave');
  installProfile(p);
  const map=baseMap(p.mapId);
  map.floor=[];
  for(let row=1;row<=8;row++)for(let col=1;col<=9;col++)map.floor.push([col,row]);
  for(let row=9;row<=17;row++)for(let col=4;col<=6;col++)map.floor.push([col,row]);
  if(bent)for(let row=15;row<=17;row++)for(let col=7;col<=14;col++)map.floor.push([col,row]);
  map.exitCol=bent?14:5;map.exitRow=17;map.exits[0].tiles=[[map.exitCol,map.exitRow]];
  map.cols=16;map.rows=19;map.oreRocks=[{col:5,row:16,oreKind:'stone'},{col:5,row:3,oreKind:'stone'}];
  const originalMaxRow=Math.max(...map.floor.map(tile=>tile[1]));
  Cave.decorateCavernMapData(map.id,map);
  const puzzle=map.cavePuzzle;
  assert(map.oreRocks.some(rock=>rock.row===3),'unrelated cave ore remains intact');
  assert(map.oreRocks.every(rock=>rock.col<puzzle.room.col||rock.col>=puzzle.room.col+9||
    rock.row<puzzle.room.row||rock.row>=puzzle.room.row+9),'reserved puzzle chamber contains no natural ore');
  assert(puzzle.row+2>originalMaxRow,'locked gate lies beyond the original floor, not across the entrance route');
  const walkable=new Set(Cave.__test.floorTiles(map).map(t=>t.col+','+t.row));
  const reach=opened=>{
    const gateRow=puzzle.row+2,seen=new Set([map.exitCol+','+map.exitRow]),queue=[ [map.exitCol,map.exitRow] ];
    for(let i=0;i<queue.length;i++){
      const [c,r]=queue[i];
      for(const [dc,dr] of [[-1,0],[1,0],[0,-1],[0,1]]){
        const x=c+dc,z=r+dr,key=x+','+z;
        if(!walkable.has(key)||seen.has(key))continue;
        if(z===gateRow&&Math.abs(x-puzzle.col)<=4&&(!opened||Math.abs(x-puzzle.col)>1))continue;
        seen.add(key);queue.push([x,z]);
      }
    }
    return seen;
  };
  const before=reach(false),after=reach(true);
  assert(before.has(puzzle.col+','+(puzzle.row-2)),'pressure plate can be reached with the slab closed');
  for(const dx of [-3,3])assert(before.has((puzzle.col+dx)+','+(puzzle.row+1)),'both note/sconce fixture approaches are reachable');
  const chest=map.cavePuzzleTreasure,colrow=chest.col+','+chest.row;
  assert(!before.has(colrow)&&after.has(colrow),'chest stays gated until the central passage opens');
  for(const charge of map.caveShattercasks||[])assert(before.has(charge.col+','+charge.row),'fire supplies are on the accessible side');
  assert(Object.values(puzzle.gateReachability).every(Boolean),'generation diagnostics agree with independent traversal');
}

// The real cave-site owner must not select an unplayable fire gate when a
// melody is unavailable but the cave lacks guaranteed flame charges.
{
  const map=decorate(profile('map_i_test_plate_fallback','puzzle_cave')); // Independent fixture avoids modifying reward tests' cave states.
  const plan=Cave.__test.plansByMapId.get(map.id);
  assert(plan?.puzzleCave,'fallback fixture has a normal 9x9 playable chamber');
  plan.puzzleCave.kind='timedMelody'; // Reproduces a saved music assignment when its runtime cannot be initialized.
  map.caveShattercasks=[]; // A melody cave did not generate the fire puzzle's consumable charges.
  const composed=[]; // Captures the same RuinLayerChallenges.compose arguments used by the actual cave scene loader.
  context.PersistentGroundFire={intersects:()=>false}; // Fire support alone cannot conjure supplies missing from a melody cave.
  context.RuinLayerChallenges={compose(options){
    const challenge={kind:options.kind,solved:false,doorRise:0,door:{position:{y:0}},
      plateSignal:{setActive(value){challenge.plateLit=!!value;}},
      dispose(){challenge.disposed=true;}};
    composed.push({options,challenge});
    return challenge;
  }};
  const scene={add(){}};
  Cave.buildInteriorProps(map.id,map,scene); // Real interior builder owns fallback choice and persisted completion restoration.
  assert.equal(composed.length,1);
  assert.equal(composed[0].options.kind,'cavePressurePlate',
    'music failure uses the one-step plate, never an unsupplied fire-sconce gate');
  composed[0].options.onSolved();
  assert.equal(Cave.__test.runtimeStateBySignature.get(Cave.profileForMapId(map.id).signature)?.puzzleSolved,true,
    'stepping on an interior fallback plate stores the canonical solved flag');
  Cave.buildInteriorProps(map.id,map,scene);
  assert.equal(composed.length,2);
  assert.equal(composed[1].challenge.kind,'cavePressurePlate');
  assert(composed[1].challenge.solved&&composed[1].challenge.plateLit&&composed[1].challenge.doorRise===1,
    're-entering a solved interior cave restores both raised gate and illuminated plate without another puzzle');
  assert.equal(composed[1].challenge.door.position.y,3.5,
    'the fallback gate is already physically raised on scene rebuild');
  assert.equal(composed[0].challenge.disposed,true,'old cave puzzle is disposed when its interior scene is rebuilt');
  delete context.RuinLayerChallenges;
  delete context.PersistentGroundFire;
}

// Small independent cave maps previously had no eligible room and silently
// produced neither an interior challenge nor the reward it should guard.
{
  const p=profile('map_i_test_cramped_puzzle','puzzle_cave');
  installProfile(p);
  const cramped=baseMap(p.mapId);
  cramped.floor=[[1,1],[1,2],[2,1],[2,2],[2,3]];
  cramped.cols=5;cramped.rows=5;cramped.exitCol=1;cramped.exitRow=1;
  cramped.exits[0].tiles=[[1,1]];
  cramped.oreRocks=[];cramped.creatureSpawns=[];
  Cave.decorateCavernMapData(cramped.id,cramped);
  assert.equal(cramped.cavePuzzle?.kind,'cavePressurePlate',
    'a floor too small to host a standard music/fire puzzle receives the single pressure-plate fallback');
  const keys=new Set(cramped.floor.map(tile=>tile.join(',')));
  for(let row=cramped.cavePuzzle.room.row;row<cramped.cavePuzzle.room.row+9;row++)
    for(let col=cramped.cavePuzzle.room.col;col<cramped.cavePuzzle.room.col+9;col++)
      assert(keys.has(col+','+row),'the fallback cave chamber is fully carved and walkable');
  assert(keys.has(cramped.cavePuzzleTreasure.col+','+cramped.cavePuzzleTreasure.row),
    'cramped fallback still has a reachable real chest beyond the plate-controlled stone gate');
}

const musicalCliff=outdoor.find(site=>Cave.exteriorPuzzleKind(site)==='timedMelody'); // Exterior and interior puzzle kinds share one deterministic seed.
assert(musicalCliff,'the outdoor fixture has a musical entrance');
const correspondingInterior=decorate(musicalCliff);
assert.equal(correspondingInterior.cavePuzzle?.kind,'fireSconces',
  'a musical exterior always selects a non-musical interior puzzle');
const simpleCliff=outdoor.find(site=>Cave.exteriorPuzzleKind(site)==='cavePressurePlate');
assert(simpleCliff,'the outdoor fixture also exercises its non-musical pressure-plate option');

 
// Regression: an old, entered cliff cave can have a music interior in its stored
// layout; the modern exterior-music rule selects fire or a safe plate instead.
// The cave scene builder must finish even if the optional fire runtime is absent.
{
  const map=correspondingInterior; // Already generated from a musical exterior, so the new interior selects fire.
  const plan=Cave.__test.plansByMapId.get(map.id); // Reuse the real deterministic placement and reward, not a synthetic map.
  const composed=[]; // Captures the actual challenge-kind decision made on each scene build.
  const scene={add(){}};
  context.RuinLayerChallenges={compose(options){
    const challenge={kind:options.kind,solved:false,doorRise:0,door:{position:{y:0}},
      plateSignal:{setActive(){}},dispose(){challenge.disposed=true;}};
    composed.push({options,challenge});
    return challenge;
  }};
  context.PersistentGroundFire={intersects:()=>false}; // The live fire hit-test is enough for the authored two-sconce puzzle.
  const loaded=Cave.buildInteriorProps(map.id,map,scene);
  assert.equal(typeof loaded?.then,'function','fire-sconce cave scene construction returns the ordinary loading promise');
  assert.equal(composed[0].options.kind,'fireSconces',
    'the exterior-music cave can construct a fire-sconce interior without an undefined-variable crash');

  delete context.PersistentGroundFire;
  assert.doesNotThrow(()=>Cave.buildInteriorProps(map.id,map,scene),
    'when persistent ground fire is missing, the cave loader must not throw or hang');
  assert.equal(composed[1].options.kind,'cavePressurePlate',
    'missing fire runtime uses the immediately playable plate instead of an unwinnable fire gate');

  plan.puzzleCave.kind='timedMelody'; // Emulates a pre-update cave first entered with an interior music challenge.
  context.PuzzleCaveMelody={generate(){},createSession(){}};
  context.PersistentGroundFire={intersects:()=>false};
  assert.doesNotThrow(()=>Cave.buildInteriorProps(map.id,map,scene),
    'a pre-update interior melody must still load after the puzzle-selection rule changes');
  assert.equal(composed[2].options.kind,'cavePressurePlate',
    'an existing music interior behind an exterior music puzzle migrates to a safe non-music plate');
  assert.equal(composed[0].challenge.disposed,true,'the old challenge is disposed before rebuilding the same cave scene');
  delete context.RuinLayerChallenges;
  delete context.PersistentGroundFire;
  delete context.PuzzleCaveMelody;
}

const mineMap = decorate(profile('map_i_test_mine', 'ore_mine'));
assert.equal(mineMap.denMotherKind, null, 'cave without an animal den strips Den-Mother');
assert.equal(mineMap.nestCol, null, 'cave without an animal den strips nest');
assert(mineMap.oreRocks.length >= 7, 'ore-rich cave reuses oreRock mechanic at rich density');
{
  context.TownMine = { unlockedMineTier: () => 4 };
  vm.runInContext(fs.readFileSync(path.join(root, 'docs/js/metal-reinforcement.js'), 'utf8'), context);
  const tiered = decorate(profile('map_i_test_mine', 'ore_mine')); // Same cave, now with a mine tier.
  const upgrade = tiered.oreRocks.filter(rock => context.MetalReinforcement.MATERIAL_BY_KEY[rock.oreKind]);
  assert(upgrade.length >= 2 && upgrade.length <= 3, 'ore cave holds 2-3 upgrade deposits, got ' + upgrade.length);
  assert(upgrade.every(rock => !rock.caveSeparator && context.MetalReinforcement.MATERIAL_BY_KEY[rock.oreKind].mineTier < 4));
  assert.equal(JSON.stringify(tiered.oreRocks.map(r => [r.col, r.row])), JSON.stringify(mineMap.oreRocks.map(r => [r.col, r.row])), 'layout is unchanged');
  delete context.TownMine; delete context.MetalReinforcement;
}

const catMap = decorate(profile('map_i_test_catacomb', 'catacomb'));
assert(catMap.caveProps.filter(item => item.key === 'ruinSanctumCoffin').length >= 3, 'catacomb places authored coffin props');
assert(!catMap.furniture.some(item => /^ruin/.test(item.itemKey)), 'authored ruin pieces stay out of FURNITURE_DEFS-keyed mapData.furniture');
assert(catMap.caveBodies.length >= 2 && catMap.caveBodies.length <= 17, 'compact catacomb has contained bodies');
const coffinProps=catMap.caveProps.filter(item=>item.key==='ruinSanctumCoffin');
assert(catMap.caveBodies.every(body=>coffinProps.some(coffin=>coffin.id===body.coffinId&&coffin.col===body.col&&coffin.row===body.row)), 'every skeleton belongs inside its own authored coffin');
assert.equal(new Set(catMap.caveBodies.map(body=>body.coffinId)).size,catMap.caveBodies.length,'no two bodies share a coffin');
assert.equal(catMap.caveBodies.length,coffinProps.length-(coffinProps.length>=6?1:0),'only the deliberate empty coffin lacks a planned occupant');
{
  const map={id:'dense-catacomb',floor:[]}; // Large open fixture isolates placement from unrelated cave features.
  for(let row=0;row<20;row++)for(let col=0;col<20;col++)map.floor.push([col,row]);
  const plan={};
  Cave.__test.addCatacombLayer(map,rngFactory(map.id),Cave.__test.floorTiles(map).filter(t=>t.col>1),new Set(['0,0']),plan);
  assert(plan.coffins.length>11&&plan.coffins.length<=18,'spacious catacombs exceed the original eleven-coffin cap');
  assert.equal(plan.bodies.length,plan.coffins.length-1,'one intended empty coffin, all others occupied');
  for(const coffin of plan.coffins)for(const exit of coffin.exits)
    assert(!plan.coffins.some(other=>Cave.__test.coffinBlocksBox(other,{openedCoffins:[other.id]},exit.col+.5,exit.row+.5,.32,null)),'dense placement keeps every exit clear even with all lids open');
  const first=Cave.__test.restlessBodyIds(plan,map.id);
  assert.equal(first.size,Math.ceil(plan.bodies.length*.35),'restless quota scales with population');
  assert.deepEqual([...first],[...Cave.__test.restlessBodyIds(plan,map.id)],'retry cannot reroll restless slots');
  const near=plan.bodies[0];
  const annex={...plan,separator:{farKeys:plan.bodies.slice(1).map(b=>b.col+','+b.row)}};
  assert(Cave.__test.restlessBodyIds(annex,map.id).has(near.id),'at least one restless skeleton is outside a sealed annex');
  assert(Cave.__test.restlessBodyIds({bodies:[near]},map.id).has(near.id),'even a single-body cave has a restless skeleton');
}
assert(!catMap.caveGhoulSpawns, 'ghouls are deep-mine morlocks, not catacomb guardians');
assert.equal(catMap.creatureSpawns.length, 0, 'cave without an animal den keeps no den creature spawns');

const denCatMap = decorate(profile('map_i_test_den_catacomb', 'catacomb', 'animal_den'));
assert.equal(denCatMap.denMotherKind, 'gar-wolf-den-mother', 'animal-den inhabitant keeps the Den-Mother');
assert.equal(denCatMap.nestCol, 4, 'animal-den inhabitant keeps the nest');
const nestFloor = new Set(denCatMap.floor.map(tile=>tile.join(','))); // Full three-tile berth must become actual walkable geometry.
for (let row=denCatMap.nestRow-3; row<=denCatMap.nestRow+4; row++) for(let col=denCatMap.nestCol-3; col<=denCatMap.nestCol+4; col++) {
  assert(nestFloor.has(`${col},${row}`),'nest has a complete 8x8 room');
  assert(!(denCatMap.colliders||[]).some(tile=>tile[0]===col&&tile[1]===row),'nest berth has no old wall colliders');
}
assert(denCatMap.caveProps.some(item => item.key === 'ruinSanctumCoffin'), 'contents coexist with an animal den');
assert(denCatMap.caveBodies.length > 0, 'bodies coexist with inhabitants when space allows');

const cacheMap = decorate(profile('map_i_test_cache', 'trapped_cache', 'bandit_hideout'));
assert(cacheMap.caveProps.some(item => item.key === 'ruinDungeonChestT2'), 'cache places the authored dungeon chest');
assert(cacheMap.caveCache && cacheMap.caveTraps.length >= 1, 'cache has functional runtime plan plus at least one trap');
assert(cacheMap.caveTraps.every(trap => trap.kind === 'swingingShattercask' && trap.span?.length >= 3),
  'hidden-cache traps are real, traversable wall-to-wall string spans with swinging shattercask payloads');
const wireFixture = cacheMap.caveTraps[0].span;
const wireMidX = (wireFixture.x1 + wireFixture.x2) / 2, wireMidZ = (wireFixture.z1 + wireFixture.z2) / 2;
const wireApproach = wireFixture.axis === 'x' ? { x: wireMidX, z: wireMidZ - 2 } : { x: wireMidX - 2, z: wireMidZ };
const wireBeyond = wireFixture.axis === 'x' ? { x: wireMidX, z: wireMidZ + 2 } : { x: wireMidX + 2, z: wireMidZ };
assert(context.CaveTripwireTraps.crossed(wireFixture, wireApproach, wireBeyond),
  'a high-speed crossing still triggers the physical rope without proximity-tick tunneling');
assert(!context.CaveTripwireTraps.crossed(wireFixture, wireApproach, wireApproach),
  'standing away from the rope does not trigger an invisible trap');
const wall = cacheMap.caveSitePlan.separatorRock;
assert(wall && wall.cells.length === cacheMap.oreRocks.filter(rock => rock.caveSeparator).length, 'hidden cache is sealed behind a wall of mineable ore rocks');
assert(wall.cells.some(cell => cell.layer === 5), 'sealed chamber uses five successive mineable strata');
assert(cacheMap.oreRocks.filter(rock=>rock.caveSeparator).every(rock=>Number.isInteger(rock.caveSeparatorLayer)), 'each wall rock records its layer for diagnostics');
assert(cacheMap.oreRocks.filter(rock=>rock.caveSeparator).every(rock=>rock.oreKind==='stone'), 'every hidden-chamber wall generates plain stone rather than a random metal ore');
assert.equal(cacheMap.caveSitePlan.separatorRock.oreKind,'stone','saved cave-wall metadata also identifies plain stone');
assert(cacheMap.caveShattercasks.some(charge=>charge.guaranteed), 'every mineable cave separator guarantees an entrance-side Shattercask');
const plan = Cave.__test.plansByMapId.get('map_i_test_cache');
assert(plan.separator.farKeys.includes(`${cacheMap.caveCache.col},${cacheMap.caveCache.row}`), 'cache sits behind the wall');
assert(cacheMap.caveShattercasks.filter(charge=>charge.guaranteed).every(charge =>
  plan.separator.nearKeys.includes(charge.col+','+charge.row)
  && !wall.cells.some(cell=>cell.col===charge.col&&cell.row===charge.row)
), 'guaranteed charge stays on the accessible side and never inside the wall');
assert(cacheMap.caveBanditSpawns.length >= 2 && cacheMap.caveBanditSpawns.every(s => plan.separator.nearKeys.includes(`${s.col},${s.row}`)), 'bandit inhabitants stay on the entrance side of the wall');

const mushroomMap = decorate(profile('map_i_test_mushroom', 'mushroom_cave'));
assert(mushroomMap.caveMushrooms.length >= 6 && mushroomMap.caveMushrooms.every(m => m.reagentKey === 'duskcapMushroom'), 'mushroom cave grows Duskcap Mushroom clusters');

// Compact test caves keep their original spawn budget instead of spending scarce
// floor tiles on an optional rock barricade. Real generated caves are bigger.
assert(catMap.floor.length < Cave.__test.MIN_OPTIONAL_EXTENSION_FLOOR && !catMap.caveSitePlan.extension, 'compact catacomb does not lose its minimum skeleton population');

// Wide paired chambers are a realistic fixture for the new optional extension.
// They leave room for the original content on both sides of the blastable wall.
function extendedCave(p) {
  installProfile(p);
  const map = baseMap(p.mapId);
  map.floor = [];
  for (let row = 1; row <= 11; row++) {
    for (let col = 1; col <= 11; col++) map.floor.push([col, row]);
    for (let col = 15; col <= 25; col++) map.floor.push([col, row]);
  }
  for (let col = 12; col <= 14; col++) for (let row = 5; row <= 6; row++) map.floor.push([col, row]);
  map.cols = 27; map.rows = 13;
  withRockRim(map); // Extend feature tests over a physical rock boundary, not an impossible rim-free cave.
  map.exitCol = 1; map.exitRow = 5;
  map.exits[0].tiles = [[1, 5]];
  return Cave.decorateCavernMapData(p.mapId, map);
}

// Any standard cave history can contain an optional blastable side chamber;
// contents-specific rewards must actually spawn on its inaccessible side.
// The deterministic extension stream must not depend on the ordinary loot RNG.
for (const contents of ['ore_mine', 'catacomb', 'mushroom_cave']) {
  let extended = null; // First eligible seeded cave exercising this history.
  for (let index = 0; index < 32 && !extended; index++) {
    const candidate = extendedCave(profile(`map_i_side_${contents}_${index}`, contents));
    if (candidate.caveSitePlan.separatorRock) extended = candidate;
  }
  assert(extended, `${contents}: multiple seeds can produce a mineable side chamber`);
  const plan = Cave.__test.plansByMapId.get(extended.id);
  const hidden = new Set(plan.separator.farKeys); // Confirms the reward lies behind the actual mined barrier, not just nearby.
  const far = item => hidden.has(item.col + ',' + item.row);
  assert(extended.caveSitePlan.extension?.contentType === contents, `${contents}: extension metadata is recorded`);
  assert(extended.oreRocks.some(rock => rock.caveSeparator && rock.caveSeparatorLayer === 1), `${contents}: its entrance wall is mineable`);
  assert(extended.caveShattercasks.some(charge => charge.guaranteed && plan.separator.nearKeys.includes(charge.col + ',' + charge.row)),
    `${contents}: reachable shattercask is provided on the entrance side`);
  if (contents === 'ore_mine') assert(extended.oreRocks.some(rock => !rock.caveSeparator && far(rock)), 'ore vein rewards the excavation');
  if (contents === 'catacomb') assert(extended.caveProps.some(prop => prop.key === 'ruinSanctumCoffin' && far(prop)), 'buried coffin rewards the excavation');
  if (contents === 'mushroom_cave') assert(extended.caveMushrooms.some(far), 'hidden grotto includes a pickable Duskcap');
}

// Mineable partitions must ALWAYS conceal an actual destination, not a vacant
// chamber or only ordinary mine/mushroom/crypt decoration. The doorway is
// reserved before those layers, and the backup chest uses normal lockpicking.
{
  let rockDoors = 0; // Count hidden puzzle-cave portals exercised across independent deterministic seeds.
  let surpriseCaches = 0; // Count chest-only fallbacks on non-cache cave histories.
  let walledChambers = 0; // Number of generated side chambers that must all have a real payoff.
  for (const contents of ['ore_mine', 'catacomb', 'mushroom_cave', 'ruin_entrance', 'trapped_cache']) {
    for (let index = 0; index < 14; index++) {
      const map = extendedCave(profile(`map_i_rewarded_wall_${contents}_${index}`, contents));
      const plan = Cave.__test.plansByMapId.get(map.id);
      if (!plan.separator) {
        assert(!map.oreRocks.some(rock => rock.caveSeparator), 'an omitted side chamber leaves no false mineable wall');
        continue;
      }
      walledChambers++;
      const hidden = new Set(plan.separator.farKeys);
      const hiddenRuin = !!(plan.ruinEntrance && hidden.has(plan.ruinEntrance.col + ',' + plan.ruinEntrance.row));
      const reward = hiddenRuin ? plan.ruinEntrance : (plan.puzzleDoor || plan.cache);
      assert(reward, `${map.id}: breakable walls never hide a rewardless chamber`);
      assert(hidden.has(reward.col + ',' + reward.row), `${map.id}: the reward is physically behind the barrier`);
      assert.equal(map.caveSitePlan.extension?.rewardType,
        hiddenRuin ? 'ruin_entrance' : plan.puzzleDoor ? 'puzzle_cave' : 'cache', `${map.id}: diagnostics disclose the actual destination`);
      assert(map.floor.some(([col,row]) => col === reward.col && row === reward.row),
        `${map.id}: destination stands on carved floor, not empty rock`);
      if (hiddenRuin) {
        assert(map.caveRuinEntrance?.id === reward.id, `${map.id}: the real full-size ruin threshold is retained`);
        assert(map.caveProps.some(prop => prop.id === reward.id && prop.key === 'ruinEntranceDoor'),
          `${map.id}: ruin destination uses the existing modeled ruin doorway`);
      } else if (plan.puzzleDoor) {
        rockDoors++;
        assert(map.exits.some(exit => exit.id === reward.id && exit.targetMap === reward.targetMapId),
          `${map.id}: puzzle doorway has a working native cave transition`);
        assert(map.caveProps.some(prop => prop.id === reward.id && prop.key === 'cliffDoor'),
          `${map.id}: the destination has a visible modeled door`);
      } else {
        if (contents !== 'trapped_cache') surpriseCaches++;
        assert(map.caveProps.some(prop => prop.id === reward.id && prop.key === 'ruinDungeonChestT2'),
          `${map.id}: backup destination is a visible physical chest`);
        assert(map.caveCache?.id === reward.id, `${map.id}: cache has the existing saved lockpicking identity`);
      }
    }
  }
  assert(walledChambers > 0, 'regression fixture exercises at least one destructible wall');
  assert(rockDoors > 0, 'spacious hidden chambers can contain genuine Puzzle Cave entrances');
  assert(surpriseCaches > 0, 'non-cache histories also generate the guaranteed secret cache outcome');
}

// A trapped-cache cave can have BOTH a sealed independent Puzzle Cave door and
// its normal cache. The optional chest must fall back to reachable cave floor,
// not remove the valid mined wall when the secret room is too crowded for both.
{
  const map = baseMap('bonus_cache_constrained_hidden_door');
  const plan = { separator:null, cache:null, traps:[] }; // Real builder fields needed for an extra lockpickable chest.
  const blocked = new Set(map.oreRocks.map(rock => rock.col + ',' + rock.row)); // Keep original ore out of chest footprints.
  assert(Cave.__test.installMineableSeparator(map, rngFactory('constrained-hidden-door'), blocked, plan),
    'fixture has a mineable wall separating substantial rooms');
  const far = new Set(plan.separator.farKeys); // All hidden tiles intentionally reserved by the independent door's other fixtures.
  for(const key of far) blocked.add(key);
  const allFloor = Cave.__test.floorTiles(map);
  assert.equal(Cave.__test.addCacheLayer(map, rngFactory('cache-behind-door'), allFloor, blocked, plan), false,
    'extra cache is impossible in a fully reserved hidden room');
  assert(Cave.__test.addCacheLayer(map, rngFactory('cache-near-side'), allFloor, blocked, plan, false, true),
    'normal chest can be placed on the accessible side without erasing the sealed Puzzle Cave destination');
  assert(plan.separator && map.oreRocks.some(rock => rock.caveSeparator),
    'the reward-protecting destructible wall still exists after the chest fallback');
  assert(plan.separator.nearKeys.includes(plan.cache.col + ',' + plan.cache.row),
    'the bonus cache is reachable without requiring an extra secret-room slot');
  assert(map.caveProps.some(prop => prop.id === plan.cache.id && prop.key === 'ruinDungeonChestT2'),
    'the accessible fallback is a physical lockpickable chest, not invisible loot');
}

// Ruin-door caves are also eligible, provided the extension doesn't wall off the
// mandatory doorway. Use an explicit near-side doorway fixture to isolate that
// safety rule from the more restrictive full SDF ruin-door placement.
{
  const ruinSide = baseMap('ruin_side_extension');
  const plan = { ruinEntrance: { col: 3, row: 3 }, separator: null };
  const reserved = new Set();
  assert(Cave.__test.EXTENSION_CHANCES.ruin_entrance > 0, 'ruin caves are eligible for side extensions');
  assert(Cave.__test.installMineableSeparator(ruinSide, rngFactory('ruin-side'), reserved, plan), 'near-side ruin door permits a mined annex');
  assert(plan.separator.nearKeys.includes('3,3'), 'the original ruin door remains accessible before any rock is broken');
  assert(!plan.separator.farKeys.includes('3,3'), 'the ruin doorway is never sealed behind the annex wall');

  const concealedRuin=baseMap('ruin_hidden_extension'); // Full doorway already occupies the far chamber of a connected two-room cave.
  const hiddenPlan={ruinEntrance:{col:9,row:3},separator:null}; // Existing fully generated ruin doorway; the wall is not allowed to fabricate one.
  assert(Cave.__test.installMineableSeparator(concealedRuin,rngFactory('ruin-hidden'),new Set(),hiddenPlan,true),
    'hidden-ruin mode can install a separator without inventing or relocating the doorway');
  assert(hiddenPlan.separator.farKeys.includes('9,3'),
    'the authentic ruin threshold can deliberately lie on the mined side when space permits');
  assert(!hiddenPlan.separator.nearKeys.includes('9,3'),
    'the full-size door cannot be reached before blasting the wall in hidden-ruin mode');

  // An animal Den-Mother and her eggs must never be locked inside a pocket:
  // the optional extension adds loot, it must not alter the boss encounter.
  const denSide = baseMap('den_side_extension');
  denSide.nestCol = 9; denSide.nestRow = 3;
  const denPlan = { ruinEntrance: null, separator: null };
  Cave.__test.installMineableSeparator(denSide, rngFactory('den-side'), new Set(), denPlan);
  assert(!denPlan.separator || denPlan.separator.nearKeys.includes('9,3'), 'Den-Mother nest is on the reachable side of any extension');
}


const ruinMap = decorate(profile('map_i_test_ruin', 'ruin_entrance'));
assert(ruinMap.caveProps.some(item => item.key === 'ruinEntranceDoor'), 'ruin cave places the authored ruin entrance door');
const ruinSeed = ruinMap.caveRuinEntrance?.seed;
assert(Number.isInteger(ruinSeed) && ruinSeed > 0 && ruinSeed === ruinSeed >>> 0, 'ruin threshold seed is a uint32 (DevRandomRuin coerces with Number(seed)>>>0)');
assert.equal(ruinSeed, Cave.decorateCavernMapData('map_i_test_ruin', baseMap('map_i_test_ruin')).caveRuinEntrance.seed, 'ruin seed is deterministic');

// Crowded caves must respect clearance even when that means fewer decorations.
function assertSpaced(map) {
  const features = [...map.oreRocks, ...(map.caveProps || []).filter(prop => !prop.embedded), ...(map.caveBodies || []), ...(map.caveMushrooms || []), ...(map.caveBanditSpawns || []), ...(map.caveTraps || [])]; // All feature centres used to check cross-layer spacing.
  for (let i = 0; i < features.length; i++) for (let j = i + 1; j < features.length; j++) {
    if (features[i].caveSeparator && features[j].caveSeparator) continue; // Five mineable wall strata deliberately touch each other.
    if([features[i],features[j]].some((body,k)=>body.coffinId===[features[j],features[i]][k].id&&[features[j],features[i]][k].key==='ruinSanctumCoffin'))continue; // Only a body and its own coffin may intentionally share a tile.
    assert(Math.hypot(features[i].col - features[j].col, features[i].row - features[j].row) >= 1.4, `${map.id}: ${JSON.stringify(features[i])} too close to ${JSON.stringify(features[j])}`);
  }
}
for (const contents of CONTENTS) for (const inhabitant of INHABITANTS) {
  const map = decorate(profile(`spacing_${contents}_${inhabitant}`, contents, inhabitant)); // Small two-room fixture exercises crowded placement.
  assertSpaced(map);
  if (inhabitant === 'animal_den') {
    for (const feature of [...(map.caveProps || []), ...(map.caveBodies || []), ...(map.caveMushrooms || []), ...map.oreRocks]) {
      for (let dc = 0; dc < 2; dc++) for (let dr = 0; dr < 2; dr++) assert(Math.hypot(feature.col - map.nestCol - dc, feature.row - map.nestRow - dr) >= 1.4, 'full nest footprint stays clear');
    }
  }
}
for (const inhabitant of INHABITANTS) {
  const map = decorate(profile(`ruin_clearance_${inhabitant}`, 'ruin_entrance', inhabitant)); // Verify opposite-end rules and oriented doorway geometry.
  const ruin = map.caveRuinEntrance;
  assert(ruin, 'two-room cave has room for a ruin entrance');
  assert.equal(map.wallHeightScale, 2.5, 'actual ruin entrances request substantially taller walls');
  const tunnel = map.caveProps.find(prop => prop.key === 'ruinEntranceTunnel'); // Rear extension belongs to the doorway assembly, not a separate floor feature.
  assert(tunnel?.embedded && tunnel.scaleZ === 1.5);
  assert.equal(ruin.tunnelTiles.length, 18, 'rear tunnel reserves six three-wide rows of solid rock');
  assert.equal(ruin.clearanceTiles.length, 42, 'door has a seven-wide clearing with five rows of approach');
  const floor = new Set(map.floor.map(([c, r]) => `${c},${r}`)); // Floor membership validates the authored door footprint.
  for (const tile of ruin.tunnelTiles) assert(!floor.has(`${tile.col},${tile.row}`), 'rear tunnel embeds in rock and never crosses another passage');
  for (const tile of ruin.clearanceTiles) {
    assert(floor.has(`${tile.col},${tile.row}`), 'door and approach fit completely on cave floor');
    for (const feature of [...map.oreRocks, ...(map.caveBanditSpawns || [])]) assert(Math.hypot(tile.col - feature.col, tile.row - feature.row) >= 1.4, 'approach has no rocks or bandits');
  }
  if (inhabitant === 'animal_den') assert(Math.hypot(ruin.col - map.nestCol - 0.5, ruin.row - map.nestRow - 0.5) >= 6, 'ruin is opposite the nest');
  if (inhabitant === 'bandit_hideout') {
    assert(map.caveBanditSpawns.length >= 2, 'hideout survives on the opposite end');
    for (const bandit of map.caveBanditSpawns) assert(Math.hypot(bandit.col - ruin.col, bandit.row - ruin.row) >= 5, 'bandits stay away from ruin');
  }
}

// Names are stable per incarnation, and resetting a slot discards all old content state.
const nameProfile=profile('map_i_name_test','trapped_cache'); // Seeded name fixture used independently of loot/inhabitants.
assert.equal(Cave.__test.generatedCaveName(nameProfile),Cave.__test.generatedCaveName(nameProfile));
assert.match(Cave.__test.generatedCaveName(nameProfile),/ Cave$/);
assert.equal(Cave.mapLabelFor('unentered'),'Unexplored cave');
Cave.__test.runtimeStateBySignature.set(nameProfile.signature,{discovered:true,cacheOpened:true,triggeredTraps:['trap'],lootedBodies:['body']});
Cave.__test.sitesByMapId.set(nameProfile.mapId,nameProfile);
Cave.__test.plansByMapId.set(nameProfile.mapId,{profile:nameProfile});
Cave.__test.banditPopulatedMaps.add(nameProfile.mapId);
Cave.resetCave(nameProfile.mapId);
assert(!Cave.__test.runtimeStateBySignature.has(nameProfile.signature),'discovery/loot/traps are removed');
assert(!Cave.__test.plansByMapId.has(nameProfile.mapId),'old placements are discarded');
assert(!Cave.__test.banditPopulatedMaps.has(nameProfile.mapId),'replacement bandits can populate again');

// Assignment-time hooks must capture dependencies before synchronous game initialization.
let seenDenCount = -1;
let seenCaveAnchors = -1;
const zoneLayouts = new Map([['map_test_wilds', { dens: workspace.animalDens, transitions: workspace.animalDens.map(den => ({ targetMapId: den.caveSite.mapId, label: 'A dark burrow' })) }]]);
context.WildlifeSpawn = {
  denCavernMapId(zoneId, denId) { return `map_i_den_${zoneId}_${denId}`; },
  init(deps) { this.deps = deps; },
  updateHostileSpawning() { seenDenCount = this.deps.zoneLayouts.get('map_test_wilds').dens.length; seenCaveAnchors = this.deps.zoneLayouts.get('map_test_wilds').caveAnchors?.length; },
  onZoneEntered() {},
  denNestCensus() { return { denCount: 999, nestTreesAlive: 0 }; },
};
context.CavernGenerator = { expandCavernMapData, synthesizeCavernMapData(id) { return baseMap(id); } };
context.DevSpawner = { init(deps) { this.deps = deps; } };
assert(Cave.installIntegrations(), 'integrations install against already-loaded subsystems');
const deps = {
  zoneLayouts,
  zoneScenes: new Map(),
  getCurrentArea: () => 'map_test_wilds',
  _isZoneArea: id => id === 'map_test_wilds',
  hostileObjects: new Set(),
  player: { x: 0, y: 0 },
  TILE: 32,
};
context.WildlifeSpawn.init(deps);
context.DevSpawner.init({ grantLoot() { return []; } });
context.WildlifeSpawn.updateHostileSpawning(0.1);
const expectedAnimalDens = workspace.animalDens.filter(den => den.isAnimalDen).length;
assert.equal(seenDenCount, expectedAnimalDens, 'legacy wildlife tick only sees caves that contain animal dens');
assert.equal(zoneLayouts.get('map_test_wilds').dens.length, workspace.animalDens.length, 'full compatibility cave anchor list is restored after wildlife tick');
assert.equal(seenCaveAnchors, workspace.animalDens.length, 'wildlife tick still sees every cave footprint (caveAnchors) for den relocation');
assert.equal(zoneLayouts.get('map_test_wilds').caveAnchors, undefined, 'caveAnchors only exists during the filtered tick');
context.WildlifeSpawn.onZoneEntered('map_test_wilds');
assert(zoneLayouts.get('map_test_wilds').transitions.every(transition => transition.label === 'Unexplored cave'), 'exterior transition label no longer advertises a den/burrow');
const census = context.WildlifeSpawn.denNestCensus('map_test_wilds');
assert.equal(census.caveCount, workspace.animalDens.length, 'wildlife diagnostics expose generic cave total');
assert.equal(census.denCount, expectedAnimalDens, 'wildlife diagnostics retain true animal-den count');

// Stone senses actual deterministic cave traditions without constructing interiors.
{
  const area='map_test_stone_sensing', id='map_i_den_map_test_stone_sensing_probe';
  const template=Cave.__test.sitesByMapId.get(ruinMap.id);
  const profile={...template,mapId:id,zoneId:area,denId:'probe',signature:'stone-sensing-probe',mouthAnchor:{x:8,y:9}};
  const den={id:'probe',x:0,y:0,mouthAnchor:{x:8,y:9},caveSite:profile};
  zoneLayouts.set(area,{dens:[den]});
  Cave.__test.sitesByZone.set(area,[profile]);
  Cave.__test.sitesByMapId.set(id,profile);
  const seed=Cave.__test.hashSeed(profile.signature+':ruin');
  const target=()=>Cave.stoneRuinTargets(area,()=>false);
  let result=target()[0];
  assert.equal(result.kind,'possible cave ruin');
  assert.equal(result.x,8.5);
  assert.equal(result.z,9.5);
  assert.equal(result.theme,['tothal','hronal','kanthic'][seed%3]);
  const actual=Cave.__test.sitesByMapId.get(id);
  Cave.__test.plansByMapId.set(id,{profile:actual,ruinEntrance:{seed,col:4,row:5}});
  result=target()[0];
  assert.equal(result.kind,'cave ruin');
  const inside=Cave.stoneRuinTargets(id,()=>false)[0];
  assert.equal(inside.x,4.5);
  assert.equal(inside.z,5.5);
  assert.equal(inside.theme,result.theme);
  assert.equal(Cave.stoneRuinTargets(area,(s,n)=>s===actual.signature&&n===seed).length,0);
  assert.equal(Cave.stoneRuinTargets(id,()=>true).length,0);
  Cave.__test.plansByMapId.set(id,{profile:actual,ruinEntrance:null});
  assert.equal(target().length,0,'actual cave without a valid doorway is not sensed');
  Cave.__test.plansByMapId.set(id,{profile:{...actual,signature:'retired'},ruinEntrance:null});
  assert.equal(target()[0].kind,'possible cave ruin','old cached plan cannot hide a new cave incarnation');
  den.collapsed=true;
  assert.equal(target().length,0);
  Cave.__test.plansByMapId.delete(id);
  Cave.__test.sitesByMapId.delete(id);
  Cave.__test.sitesByZone.delete(area);
  zoneLayouts.delete(area);
}

// Exercise the real aimed door prompt and explicit action, including all four orientations.
{
  const previousArea=deps.getCurrentArea;
  const entrance=Cave.__test.plansByMapId.get(ruinMap.id).ruinEntrance;
  const originalRotation=entrance.rotY, calls=[];
  const action='obj_ruin_site_door';
  context.RuinSites={enterCaveRuin(options){calls.push(options);return true;}};
  deps.getCurrentArea=()=>ruinMap.id;
  let aim;
  for(const rotY of [0,90,180,270]){
    entrance.rotY=rotY;
    const angle=rotY*Math.PI/180,dx=Math.sin(angle),dz=Math.cos(angle);
    deps.player.x=(entrance.col+.5+dx*1.75)*deps.TILE;
    deps.player.y=(entrance.row+.5+dz*1.75)*deps.TILE;
    aim={dir:{x:-dx,y:-dz}};
    const door=Cave.ruinDoorAt(ruinMap.id,aim);
    assert(door,'door is reachable from beyond the former 0.9-tile trigger');
    assert.equal(door.getButtons()[0].action,action);
    assert.equal(door.getButtons()[0].allowed,false,'unlicensed player still sees a locked prompt');
    assert.equal(door.getButtons()[0].showWhenUnavailable,true,'locked prompt survives the floating popup filter');
    assert.equal(door.onAction(action).ok,false);
    assert.equal(Cave.ruinDoorAt(ruinMap.id,{dir:{x:dx,y:dz}}),null,'looking away hides the prompt');
    assert.equal(Cave.ruinDoorAt(ruinMap.id,{dir:{x:dz,y:-dx}}),null,'looking sideways hides the prompt');
    deps.player.x=(entrance.col+.5+dx*3)*deps.TILE;
    deps.player.y=(entrance.row+.5+dz*3)*deps.TILE;
    assert.equal(Cave.ruinDoorAt(ruinMap.id,aim),null,'out of range');
    deps.player.x=(entrance.col+.5-dx)*deps.TILE;
    deps.player.y=(entrance.row+.5-dz)*deps.TILE;
    assert.equal(Cave.ruinDoorAt(ruinMap.id,{dir:{x:dx,y:dz}}),null,'embedded rear approach is rejected');
  }
  entrance.rotY=originalRotation;
  const angle=originalRotation*Math.PI/180,dx=Math.sin(angle),dz=Math.cos(angle);
  deps.player.x=(entrance.col+.5+dx*.8)*deps.TILE;
  deps.player.y=(entrance.row+.5+dz*.8)*deps.TILE;
  aim={dir:{x:-dx,y:-dz}};
  context.DelversGuild={hasStone:()=>true};
  Cave.updateCurrentCaveRuntime(1);
  assert.equal(calls.length,0,'even a licensed player never enters automatically');
  const door=Cave.ruinDoorAt(ruinMap.id,aim);
  assert.equal(door.getButtons()[0].allowed,true);
  assert.equal(door.onAction(action).ok,true);
  assert.equal(calls.length,1,'explicit interaction starts generation once');
  assert.equal(door.onAction(action).ok,false,'duplicate actions cannot start another generation');
  assert.equal(calls[0].seed,entrance.seed);
  assert.equal(calls[0].caveMapId,ruinMap.id);
  assert.equal(calls[0].canEnter(),true,'pending generation may enter this exact cave');
  const originalProfile=Cave.__test.sitesByMapId.get(ruinMap.id); // Normal zone registration replaces the profile object with a clone.
  Cave.__test.sitesByMapId.set(ruinMap.id,{...originalProfile});
  assert.equal(calls[0].canEnter(),true,'refreshing equivalent cave metadata must not cancel the entry');
  Cave.__test.sitesByMapId.set(ruinMap.id,{...originalProfile,signature:originalProfile.signature+'-new'});
  assert.equal(calls[0].canEnter(),false,'a different cave incarnation still cancels the entry');
  Cave.__test.sitesByMapId.set(ruinMap.id,originalProfile);
  assert.equal(Cave.markRuinCompleted(ruinMap.id,entrance.seed),true);
  assert.equal(door.getButtons()[0].allowed,false,'collapsed entrance displays a disabled prompt');
  assert.equal(door.getButtons()[0].showWhenUnavailable,true);
  assert.equal(calls[0].canEnter(),false,'completion invalidates a pending transition');
  assert.equal(door.onAction(action).ok,false);
  assert.equal(calls.length,1,'completed ruin cannot regenerate');
  deps.getCurrentArea=previousArea;
  assert.equal(calls[0].canEnter(),false,'abandoned cave cannot warp the player later');
  assert.equal(door.onAction(action).ok,false,'stale prompt cannot enter from another map');
  delete context.DelversGuild;
  delete context.RuinSites;
}

// Cave cache loot is no longer auto-granted while walking near its rendered chest.
// The existing aimed cave world action must claim a lock and wait for a victory.
{
  const started = []; // Pending Ring Tumblers callbacks inspected without synthetic successes in the cave tick.
  const lootGranted = []; // Real DevSpawner loot adapter receives the original cache reward only after success.
  context.ChestLockpicking = {
    open(options) { started.push(options); return true; },
  };
  context.DevSpawner.init({ grantLoot(gained) { lootGranted.push(gained); return Object.keys(gained); } });
  const chestTile = cacheMap.caveCache; // Authored cache and targeted tile are the same physical object.
  Object.assign(deps, { getCurrentArea: () => 'map_i_test_cache', showToast() {} });
  deps.player.x = (chestTile.col + .5) * deps.TILE;
  deps.player.y = (chestTile.row + .5) * deps.TILE;
  const cacheProfile = Cave.profileForMapId('map_i_test_cache'); // Saved state owner remains this cavern profile.
  assert.equal(Cave.__test.runtimeStateBySignature.get(cacheProfile.signature)?.cacheOpened || false, false);
  const chest = Cave.objectAt('map_i_test_cache', chestTile.col, chestTile.row);
  assert.equal(chest?.getButtons()?.[0]?.action, 'obj_pick_cave_cache', 'visible cache uses the ordinary targeted world-object action');
  assert.equal(chest?.onAction('wrong_action')?.ok, false, 'other actions never open the cache');
  assert.equal(chest.onAction('obj_pick_cave_cache').ok, false, 'starting Ring Tumblers does not immediately grant loot');
  assert.equal(started.length, 1);
  assert.equal(started[0].tier, 2, 'cave caches use the three-ring tier');
  const initialLockIdentity=JSON.parse(started[0].id.slice((chestTile.id+':site:').length));
  assert.equal(initialLockIdentity[0],cacheProfile.signature,'lock progress belongs to the exact saved cave incarnation');
  assert(initialLockIdentity[1].endsWith('|1'),'progress includes the Tothal cycle, not just the reusable map coordinates');
  const previousCalendar=context.CalendarSystem; // The same live model may remain mounted briefly at a shift.
  context.CalendarSystem={...previousCalendar,tothalCycle:()=>2};
  assert.equal(started[0].valid(),false,'an identical old scene cannot pay after the world cycle changes');
  assert.equal(chest.onAction('obj_pick_cave_cache').ok,false);
  assert.equal(started.length,1,'a stale prompt cannot even start a new lock in the next cycle');
  started[0].onSuccess();
  assert.equal(lootGranted.length,0);
  context.CalendarSystem=previousCalendar;
  assert.equal(started[0].resumeCompleted,false,'a physically sealed cache never plays a reward-ready animation');
  const activeArea=deps.getCurrentArea;
  deps.getCurrentArea=()=> 'other_area';
  assert.equal(started[0].valid(),false);
  started[0].onSuccess();
  assert.equal(lootGranted.length,0,'stale callbacks cannot award cache loot outside the original area');
  deps.getCurrentArea=activeArea;
  assert.equal(lootGranted.length, 0, 'mere presence or a pending lock cannot award cave loot');
  started[0].onCancel?.('cancelled');
  assert.equal(lootGranted.length, 0, 'cancelling cannot loot cave treasure');
  assert.equal(chest.onAction('obj_pick_cave_cache').ok, false, 'cancelled attempt can be retried');
  assert.equal(started.length, 2);
  assert.equal(started[1].id,started[0].id,'reopening the same incarnation keeps its earned progress');
  const previousWildlife=context.WildlifeSpawn; // Turnover can reuse the map and coordinates.
  context.WildlifeSpawn={...previousWildlife,denTurnoverStateForCavern:()=>({generation:9})};
  assert.equal(chest.onAction('obj_pick_cave_cache').ok,false);
  assert.equal(started.length,3);
  assert.notEqual(started[2].id,started[1].id,'a renewed cave cannot inherit an earlier generation’s lock sets');
  context.WildlifeSpawn=previousWildlife;
  started[1].onSuccess();
  assert.equal(Cave.__test.runtimeStateBySignature.get(cacheProfile.signature).cacheOpened, true, 'successful lock updates canonical cacheOpened state');
  assert.equal(lootGranted.length, 1, 'successful lock grants precisely one original cache reward');
  assert.equal(Cave.objectAt('map_i_test_cache', chestTile.col, chestTile.row), null, 'opened cache cannot be interacted with again');
  started[1].onSuccess(); // The original loot function guards its own saved cache flag.
  assert.equal(lootGranted.length, 1, 'repeating a stale win callback cannot duplicate rewards');
  deps.getCurrentArea = () => 'map_test_wilds';
}

// Puzzle treasure remains visibly claimable after solving rather than being silently auto-granted.
{
  const rewardMap=puzzleCaves.find(map=>map.cavePuzzleTreasure); // A generated chamber supplies both its chest and canonical save identity.
  const tile=rewardMap.cavePuzzleTreasure;
  const rewardProfile=Cave.profileForMapId(rewardMap.id);
  assert(rewardProfile,'the puzzle treasure fixture has an independent cave profile');
  const saved={discovered:true,puzzleSolved:true,puzzleRewardTier:2,puzzleRewardClaimed:false};
  Cave.__test.runtimeStateBySignature.set(rewardProfile.signature,saved); // Simulate the persisted just-solved cave without side-stepping the real interaction.
  deps.getCurrentArea=()=>rewardMap.id;
  deps.player.x=(tile.col+.5)*deps.TILE;
  deps.player.y=(rewardMap.cavePuzzle.room.row+9-2.8-.2)*deps.TILE;
  assert.equal(Cave.objectAt(rewardMap.id,tile.col,tile.row),null,
    'the chest cannot be claimed through the closed stone wall from its front side, even on a saved solved map');
  deps.player.y=(tile.row+.5)*deps.TILE;
  const chest=Cave.objectAt(rewardMap.id,tile.col,tile.row);
  assert.equal(chest?.getButtons()?.[0]?.action,'obj_claim_puzzle_treasure','the visible puzzle chest has a standard aimed action');
  assert.equal(chest.onAction('obj_claim_puzzle_treasure').ok,false,'missing trinket definitions do not consume earned treasure');
  assert.equal(saved.puzzleRewardPending,true,'unavailable reward is persisted as pending');
  const oldTrinkets=context.TrinketSystem,oldLoot=context.LootRolling;
  let claimed=0; // Ensures pressing a cached chest button twice cannot duplicate its single reward.
  context.TrinketSystem={DEFINITIONS:{cave_test:{}},claimLoot(gained){claimed++;return ['Cave Test Trinket'];}};
  context.LootRolling={getLootPools:()=>({puzzleCave:{entries:[{tier:2,itemKey:'trinket_cave_test'}]}}),
    rollLootPool:()=>({trinket_cave_test:1})};
  assert.equal(chest.onAction('obj_claim_puzzle_treasure').ok,true,'the earned chest can be claimed once definitions are available');
  assert.equal(saved.puzzleRewardClaimed,true,'claim persists the one-shot reward state');
  assert.equal(Cave.objectAt(rewardMap.id,tile.col,tile.row),null,'claimed chest cannot be reopened');
  assert.equal(chest.onAction('obj_claim_puzzle_treasure').ok,false,'stale button cannot award another trinket');
  assert.equal(claimed,1,'loot was granted exactly once');
  context.TrinketSystem=oldTrinkets;context.LootRolling=oldLoot;
  deps.getCurrentArea=()=> 'map_test_wilds';
}

// Cave Duskcaps now use ordinary aimed getButtons/onAction picking, never proximity harvest.
{
  const granted = []; // Captures the isolated legacy loot adapter when no game-owned lightweight grant is injected.
  let xp = 0; // Counts Foraging XP earned only by a successful explicit pick.
  context.DevSpawner.init({ grantLoot(gained) { granted.push(gained); return Object.keys(gained); } });
  const cluster = mushroomMap.caveMushrooms[0]; // Stable authored cave tile used to check aimed interaction and regrowth.
  Object.assign(deps, { getCurrentArea: () => 'map_i_test_mushroom', calendar: { day: 10 }, awardForagingXp: () => { xp++; }, bonusYieldChance: () => 0, showToast() {} });
  deps.player.x = (cluster.col + 0.5) * deps.TILE; deps.player.y = (cluster.row + 0.5) * deps.TILE;
  Cave.updateCurrentCaveRuntime(1);
  assert.equal(granted.length, 0, 'walking across a mushroom never picks it automatically');
  const mushroom = Cave.objectAt('map_i_test_mushroom', cluster.col, cluster.row); // Aimed cave world object used by the same action path as wild reagents.
  assert.equal(mushroom?.getButtons()?.[0]?.action, 'obj_pick_cave_mushroom', 'aiming at a cluster offers the explicit pick action');
  assert.equal(Cave.objectAt('map_test_wilds', cluster.col, cluster.row), null, 'another area cannot target a cave cluster');
  assert.equal(mushroom.onAction('wrong_action').ok, false, 'a wrong action cannot harvest a cave cluster');
  const picked = mushroom.onAction('obj_pick_cave_mushroom'); // Result controls the generic game obj_* save dispatcher.
  assert.equal(picked.ok, true, 'manual pick succeeds');
  assert.equal(picked.deferMemberSave, true, 'pickup defers generic synchronous world save');
  assert.deepEqual(granted, [{ duskcapMushroom: 1 }], 'manual pick grants one Duskcap using the existing loot fallback');
  assert.equal(xp, 1, 'manual pick awards Foraging XP');
  assert.equal(mushroom.onAction('obj_pick_cave_mushroom').ok, false, 'the stale button cannot harvest the same cluster twice');
  assert.equal(Cave.objectAt('map_i_test_mushroom', cluster.col, cluster.row), null, 'picked clusters no longer show their action prompt');
  Cave.updateCurrentCaveRuntime(1);
  assert.equal(granted.length, 1, 'the proximity tick cannot re-pick a harvested cluster');
  deps.calendar.day = 13;
  Cave.updateCurrentCaveRuntime(1);
  const regrown = Cave.objectAt('map_i_test_mushroom', cluster.col, cluster.row); // Restores the usual three-day cave mushroom cycle.
  assert(regrown, 'mushroom can be aimed at again after its three-day regrowth window');
  assert.equal(regrown.onAction('obj_pick_cave_mushroom').ok, true, 'regrown mushroom can be picked again manually');
  assert.equal(granted.length, 2, 'regrowth still grants a second harvest only after another action');
  deps.getCurrentArea = () => 'map_test_wilds';
}

// Cached Tothal layouts skip the generator capture; the lazy path must assign the same profiles.
const freshDens = workspace.animalDens.map(den => ({ id: den.id, x: den.x, y: den.y, w: den.w, h: den.h, mouthAnchor: den.mouthAnchor }));
zoneLayouts.set('map_cached_wilds', { dens: freshDens, transitions: [] });
const cachedSites = Cave.sitesForZone('map_cached_wilds');
const freshSites = Cave.applyWorkspaceProfiles('map_cached_wilds', { animalDens: freshDens.map(den => ({ ...den, caveSite: undefined })) });
assert.deepEqual(cachedSites.map(site => site.layers.join('+')), freshSites.map(site => site.layers.join('+')), 'cached and freshly generated zones get identical cave profiles');

// Load order: every wrapped subsystem must be loaded before this module, and this module before game.js.
const scriptIndex = name => indexHtml.search(new RegExp(`<script src="(?:js/)?${name.replace('.', '\\.')}\\?v=[A-Za-z0-9_-]+"`));
for (const dep of ['wildlife-spawn.js', 'dev-spawner.js', 'cavern-generator.js', 'cavern-ore-rocks.js', 'locale-cave-runtime.js']) {
  assert(scriptIndex(dep) >= 0 && scriptIndex(dep) < scriptIndex('cave-site-system.js'), `${dep} loads before cave-site-system.js`);
}
assert(scriptIndex('cave-tripwire-traps.js') < scriptIndex('cave-site-system.js'), 'physical tripwire planner loads before cave-site generation');
assert(scriptIndex('cave-site-system.js') < scriptIndex('game.js'), 'cave-site-system.js loads before game.js');

console.log(`PASS cave-site-system: ${workspace.animalDens.length} anchors -> ${expectedAnimalDens} animal den cave(s); contents x inhabitant layers; cache wall ${wall.cells.length} rock(s)`);

// Cavern ore rocks with a real ore look drop that ore (tile.oreKey, the Town
// Mine path); stone-look rocks stay stone-only. No iron/crystal looks remain.
{
  const oreSource = fs.readFileSync(path.join(root, 'docs/js/cavern-ore-rocks.js'), 'utf8');
  class Obj {
    constructor(geometry=null,material=null) {
      this.position = { set(x,y,z) { Object.assign(this,{x,y,z}); } };this.scale={set() {}};this.rotation={y:0};
      this.geometry=geometry;this.material=material;this.children = []; this.userData = {}; this.parent = null;
    }
    add(c) { this.children.push(c); c.parent = this; }
    remove(c) { this.children = this.children.filter(node => node !== c); c.parent = null; }
    traverse(fn) { fn(this); for (const child of this.children) child.traverse(fn); }
  }
  let fittedFaces = 0; // Verifies both random-cave builds reach the shared ore-rock face fitting helper.
  class RockGeometry {
    constructor(){this.disposed=false;this.attributes={};this.positions=Array.from({length:12},(_,i)=>[i/12-.5,(i%3)/4-.25,(i%5)/6-.35]);}
    getAttribute(key){if(key!=='position')return null;return {count:this.positions.length,
      getX:i=>this.positions[i][0],getY:i=>this.positions[i][1],getZ:i=>this.positions[i][2],
      setXYZ:(i,x,y,z)=>{this.positions[i]=[x,y,z];}};}
    setAttribute(name,attribute){this.attributes[name]=attribute;}
    computeVertexNormals(){}
    dispose(){this.disposed=true;}
  }
  class RockMaterial {constructor(){this.userData={};}dispose(){}}
  const oreCtx = { THREE: { Mesh: Obj, Group: Obj, MeshStandardMaterial: RockMaterial,
      MeshBasicMaterial:RockMaterial,IcosahedronGeometry:RockGeometry,BufferGeometry:RockGeometry,
      Float32BufferAttribute:class{constructor(array,itemSize){this.array=array;this.itemSize=itemSize;}},DoubleSide:2 },
    TerrainGeometry: { buildRockTileGeo: () => ({ stoneGeo: new RockGeometry() }) },
    OreRockTextures: { materialFor: (_three, key) => ({ key, userData: { sharedOreRockMaterial: true } }),
      fitRockMesh: () => { fittedFaces++; } } };
  oreCtx.window = oreCtx;
  vm.createContext(oreCtx);
  vm.runInContext(oreSource, oreCtx, { filename: 'cavern-ore-rocks.js' });
  const ORE_DEFS = { copper: {}, tinCopper: {}, mushistonite: {}, tin: {}, arsenic: {}, lead: {}, silver: {}, gold: {} };
  oreCtx.CavernOreRocks.init({ TileType: { ROCK: 'rock' }, markOutline() {}, zoneMineableRockMeshes: new Map(), oreDefs: ORE_DEFS });
  const grid = [[{surfaceY:.32}, {surfaceY:-.12}]];
  const oreScene = new Obj(); // Scene-local Sense Mode tests reject the old cave and accept only intact mounds.
  const groundedRocks = oreCtx.CavernOreRocks.build('map_i_den_test', { oreRocks: [{ col: 0, row: 0, oreKind: 'copper' }, { col: 1, row: 0, oreKind: 'stone' }] }, oreScene, grid);
  assert.equal(groundedRocks.get('0,0').position.y,.32,'raised cave rock follows walking surface');
  assert.equal(groundedRocks.get('1,0').position.y,-.12,'lower cave rock follows walking surface');
  assert.equal(oreCtx.CavernOreRocks.senseTargets(oreScene).length, 2, 'Sense Mode highlights every intact cave mound, including stone');
  assert.equal(oreCtx.CavernOreRocks.senseTargets(new Obj()).length, 0, 'stale cave scenes cannot leak highlights');
  assert.equal(grid[0][0].oreKey, 'copper', 'copper-look cavern rock drops copper ore');
  assert.equal(oreCtx.CavernOreRocks.CAVERN_ORE_TINTS.tin, 0xc8ccd0, 'Cassiterite rock cave swatch uses its contained tin metal color');
  assert.equal(oreCtx.CavernOreRocks.CAVERN_ORE_TINTS.copper, 0xb87333, 'Cave diagnostic swatch shows metallic copper underneath patina');
  assert.equal(oreCtx.CavernOreRocks.CAVERN_ORE_TINTS.tinCopper, 0xb66a2e, 'Crude bronze cave swatch uses low-tin bronze metal beneath patina');
  assert.equal(oreCtx.CavernOreRocks.CAVERN_ORE_TINTS.mushistonite, 0xcd7f32, 'Natural bronze cave swatch uses tin-bronze metal beneath patina');
  assert.equal(grid[0][1].oreKey, null, 'stone-look cavern rock drops stone only');
  assert.equal(oreCtx.CavernOreRocks.removeVisual('map_i_den_test', 0, 0), true);
  assert.equal(oreCtx.CavernOreRocks.senseTargets(oreScene).length, 1, 'mining removes that exact mound from Sense Mode');
  for (const kind of Object.keys(oreCtx.CavernOreRocks.CAVERN_ORE_TINTS)) assert(kind === 'stone' || ORE_DEFS[kind], `cavern tint ${kind} is a real ore`);
  const newGrid = [[{}, {}, {}]];
  oreCtx.CavernOreRocks.build('map_i_new_ores', { oreRocks: [{ col: 0, row: 0, oreKind: 'tinCopper' }, { col: 1, row: 0, oreKind: 'mushistonite' }, { col: 2, row: 0, oreKind: 'tin' }] }, new Obj(), newGrid);
  assert.equal(fittedFaces, 5, 'Ordinary cave resource rock mounds keep the UV-preserving fitting helper');
  assert.deepEqual(newGrid[0].map(cell => cell.oreKey), ['tinCopper', 'mushistonite', 'tin'], 'Wild-cave rocks preserve all three new ore identities and drops');
  const separatorScene=new Obj(),separatorGrid=[[{},{}]],separatorMap='map_i_cave_rock_wall';
  const caveShell=new Obj(null,{key:'actual-cave-wall-material'}); // Simulates the already-carved cavern shell; separators must reuse its material by identity.
  caveShell.isMesh=true;caveShell.userData.interiorCavernMaterialParity='farm-cliffs';separatorScene.add(caveShell);
  const originalSceneTraverse=separatorScene.traverse.bind(separatorScene); // Keeps the normal test scene walk while tracking expensive full-scene searches.
  let separatorSceneScans=0; // A mined tile must re-mesh without searching every scene object again.
  separatorScene.traverse=fn=>{separatorSceneScans++;originalSceneTraverse(fn);};
  const separatorGroups=oreCtx.CavernOreRocks.build(separatorMap,{oreRocks:[
    {col:0,row:0,oreKind:'gold',caveSeparator:true,caveSeparatorLayer:1}, // Legacy save with a metal wall must still mine only Stone.
    {col:1,row:0,oreKind:'stone',caveSeparator:true,caveSeparatorLayer:2},
  ]},separatorScene,separatorGrid); // Adjacent layers share a logical cave wall but each tile is a standalone diggable rock.
  const rock0=separatorGroups.get('0,0'),rock1=separatorGroups.get('1,0');

  const assertSealedStone=mesh=>{
    const vertices=mesh.geometry.attributes.position.array;
    const edges=new Map(); // Every triangulated cut must have both matching sides; an unmatched edge would reveal a literal hole.
    for(let i=0;i<vertices.length;i+=9){
      const corners=[0,3,6].map(offset=>[0,1,2].map(j=>Math.round(vertices[i+offset+j]*1e5)).join(','));
      for(let j=0;j<3;j++){
        const edge=[corners[j],corners[(j+1)%3]].sort().join('|');
        edges.set(edge,(edges.get(edge)||0)+1);
      }
    }
    assert([...edges.values()].every(count=>count===2),'fused stone is a sealed manifold with no open intersection or cut edges');
  };
  const fused=()=>separatorScene.children.filter(child=>child.userData?.caveSeparatorFused);
  assert.equal(fused().length,1,'touching rocks fuse into exactly one rendered rock wall, without overlapping clipped lobes');
  const oldMesh=fused()[0],oldGeo=oldMesh.geometry;
  assert.equal(oldMesh.material,caveShell.material,'the diggable wall reuses the exact cave-shell material, not an ore material');
  assert.equal(separatorSceneScans,1,'the shared cave-shell material is found once when building the wall');
  assert.equal(oldMesh.userData.caveSharedWallMaterial,true,'mobile scene diagnostics identify shared native cave-wall material');
  assert.notEqual(oldMesh.userData.naturalSurfaceUvOwner,'legacy-continuous-rock-uv','carved stone never inherits ore-only UV ownership');
  assert.equal(fittedFaces,5,'building a fused stone wall never runs the ore-mound UV fitter');
  assert.equal(separatorGrid[0][0].oreKind,'stone','legacy metal walls become plain stone on load');
  assert.equal(separatorGrid[0][0].oreKey,null,'the old metal wall cannot award ore');
  assert.equal(oldMesh.userData.caveSeparatorLiveTiles,2,'shared wall tracks both independently mineable tiles');
  assert(oldGeo.userData.caveFusedRockTriangles>0,'the wall is an actual triangulated solid');
  assertSealedStone(oldMesh);
  assert.equal(oldGeo.attributes.position.array.length,oldGeo.attributes.uv.array.length/2*3,'each fused stone vertex receives continuous stone UVs');
  assert(oreCtx.CavernOreRocks.probeRock(separatorMap,1,1,.5)<0,'the shared seam inside neighboring tiles is filled with uninterrupted rock');
  assert(oreCtx.CavernOreRocks.probeRock(separatorMap,.55,1,.5)<0,'the left mineable tile is initially solid');
  assert(oreCtx.CavernOreRocks.debugSnapshot(separatorMap)[0].height>=8,'the wall penetrates the highest ordinary cave ceiling rather than stopping as a mound');
  assert.equal(rock0.children.length,0,'a mineable tile is a collision/loot handle, not a second clipping visual');
  assert.equal(rock1.children.length,0,'neighboring tiles do not contribute their own overlapping visible surface');
  assert.equal(separatorGrid[0][0].rockKind,'diggableRockOre','rocky barrier uses the existing pickaxe mining tile contract');
  assert.equal(separatorGrid[0][1].caveSeparator,true,'adjacent barrier layers preserve the existing Shattercask blast contract');
  assert.equal(separatorGrid[0][0].projectileCoverHeightTiles,8,'the sculpted ceiling-high wall blocks projectiles above an ordinary ore mound');
  assert.equal(separatorGroups.delete('0,0'),true,'ordinary indexed pickaxe removal heals an exposed stone cut');
  assert.equal(separatorGrid[0][0].projectileCoverHeightTiles,undefined,'a mined wall tile loses its old tall projectile cover');
  assert.equal(separatorGroups.has('0,0'),false,'the mined tile is no longer registered as solid scene rock');
  assert.equal(separatorGroups.has('1,0'),true,'the neighbouring mineable wall rock remains intact');
  assert.equal(oldGeo.disposed,true,'old triangulations are disposed after remeshing, avoiding a mobile GPU leak');
  assert.equal(fused().length,1,'rebuilding replaces the wall mesh instead of leaving overlaid versions');
  assert.equal(fused()[0].userData.caveSeparatorLiveTiles,1,'only unbroken tiles contribute to the unified visible wall');
  assert.equal(fused()[0].material,caveShell.material,'exposed faces after mining keep the same cave-shell material');
  assert.equal(separatorSceneScans,1,'mining reuses the cached cave shell rather than scanning all NPCs and scene objects');
  assert(oreCtx.CavernOreRocks.probeRock(separatorMap,.55,1,.5)>0,'the mined gap is genuinely open, not an invisible overlapping mesh');
  assert(oreCtx.CavernOreRocks.probeRock(separatorMap,1.5,1,.5)<0,'remaining rock has a freshly sealed exposed rock face');
  assert.equal(oreCtx.CavernOreRocks.removeVisual(separatorMap,1,0),true,'Shattercask blasts can retire the next rock independently');
  assert.equal(fused().length,0,'a completely mined barrier leaves no empty rock mesh');

  const doorScene=new Obj(),doorMap='map_i_fused_secret_door',doorGrid=[[{},{},{},{}]];
  oreCtx.CavernOreRocks.build(doorMap,{oreRocks:[
    {col:1,row:0,oreKind:'stone',caveSeparator:true},
    {col:2,row:0,oreKind:'stone',caveSeparator:true},
  ],caveSitePlan:{puzzleDoor:{col:3,row:0}}},doorScene,doorGrid);
  const doorMesh=doorScene.children.find(child=>child.userData?.caveSeparatorFused);
  assert.equal(doorMesh.userData.caveSeparatorDoorOpening,true,'the hidden puzzle door is carved as a real opening in the fused stone');
  assert(oreCtx.CavernOreRocks.probeRock(doorMap,3.5,1,.5)>0,'the door center is air, not an overlaid rock plane');
  assert(oreCtx.CavernOreRocks.probeRock(doorMap,3.5,1,1.03)<0,'cutting the door heals the exposed stone jamb');
  assert(oreCtx.CavernOreRocks.probeRock(doorMap,3.5,2.6,.5)<0,'the carved passage has a solid stone lintel above the doorway');
  assert(doorMesh.geometry.userData.caveFusedRockTriangles>0,'the healed doorway is triangulated into the rock rather than a texture mask');
  assertSealedStone(doorMesh); // The rough stone donut must have a complete closed inner surface around its hole.
  assert.equal(oreCtx.CavernOreRocks.debugSnapshot(doorMap)[0].doorOpening,true,'the mobile diagnostics identify a carved door');
  const stagedScene=new Obj(),stagedMap='map_i_batch_wall',stagedGrid=[[{},{},{}]];
  oreCtx.CavernOreRocks.build(stagedMap,{oreRocks:[0,1,2].map(col=>({
    col,row:0,oreKind:'stone',caveSeparator:true,
  }))},stagedScene,stagedGrid);
  const stagedInitial=stagedScene.children.find(child=>child.userData?.caveSeparatorFused);
  oreCtx.CavernOreRocks.withBatchedCuts(()=>{
    oreCtx.CavernOreRocks.removeVisual(stagedMap,0,0);
    oreCtx.CavernOreRocks.withBatchedCuts(()=>oreCtx.CavernOreRocks.removeVisual(stagedMap,1,0));
    assert.equal(stagedInitial.geometry.disposed,false,'nested blast/restore cuts do not remesh before the final tile changes');
    assert.equal(stagedScene.children.find(child=>child.userData?.caveSeparatorFused),stagedInitial,
      'one continuous blast footprint retains its scene mesh until the batch ends');
  });
  assert.equal(stagedInitial.geometry.disposed,true,'the batched removals dispose the previous visual exactly once');
  assert.equal(stagedScene.children.filter(child=>child.userData?.caveSeparatorFused).length,1,
    'one final rock wall remains after clearing two adjacent tiles with a Shattercask');
  assert.equal(oreCtx.CavernOreRocks.debugSnapshot(stagedMap)[0].liveTiles,1,
    'multiple blasted cuts heal into a single surviving column');

  const gateScene=new Obj();
  const stoneGate=oreCtx.CavernOreRocks.carveStoneGate(gateScene,{
    x:5,y:0,z:7,openingWidth:4.78,openingHeight:3.55,sideThickness:1.24,roofHeight:9,
  });
  assert(stoneGate?.geometry?.userData?.caveFusedRockTriangles>0,
    'puzzle-locked fire and melody doors receive an actual sculpted, roof-height stone opening');
  assert.equal(stoneGate.userData.caveCarvedDoorOpening,true,
    'the gate geometry advertises its carved door for mobile visual diagnostics');
  assert.equal(stoneGate.userData.caveSeparatorHeight,9,'the stone gate rises through the cavern ceiling');
  assert.equal(gateScene.children.length,1,'one fused rock wall replaces a cluster of intersecting doorframe boulders');
  assertSealedStone(stoneGate);

  const mineKinds = new Set();
  for (let i = 0; i < 40; i++) {
    for (const rock of decorate(profile(`map_i_test_ores_${i}`, 'ore_mine')).oreRocks) mineKinds.add(rock.oreKind);
  }
  for (const kind of mineKinds) assert(kind === 'stone' || ORE_DEFS[kind], `ore-mine rock kind ${kind} is stone or a real ore`);
  console.log(`PASS cavern-ore-rocks: real ore drops; mine kinds ${[...mineKinds].sort().join(', ')}`);
}

// Cave mushrooms have their own visuals rather than a permanent worldObjects entry.
{
  const oldArea = deps.getCurrentArea; // Restored before the combat tests that follow.
  const mushroomScene = { add(group) { group.parent = this; } };
  context.THREE = { Group: class {
    constructor() { this.children = []; this.position = { set() {} }; this.userData = {}; this.parent = null; }
    add(child) { this.children.push(child); child.parent = this; }
  } };
  context.ReagentPlants = { buildReagentPlantMesh: () => ({ position: { set() {} }, scale: { multiplyScalar() {} } }) };
  deps.getCurrentArea = () => mushroomMap.id;
  deps.calendar.day = 30;
  Cave.buildInteriorProps(mushroomMap.id, mushroomMap, mushroomScene);
  assert.equal(Cave.senseTargets(mushroomScene).length, mushroomMap.caveMushrooms.length, 'every standing mushroom cluster glows green in Sense Mode');
  assert.equal(Cave.senseTargets({}).length, 0, 'no cave feature highlights in another scene');
  const mushroomState = Cave.__test.runtimeStateBySignature.get(profile(mushroomMap.id, 'mushroom_cave').signature);
  mushroomState.mushroomsPickedDay[mushroomMap.caveMushrooms[0].id] = 30;
  assert.equal(Cave.senseTargets(mushroomScene).length, mushroomMap.caveMushrooms.length - 1, 'recently harvested clusters do not glow');
  deps.getCurrentArea = oldArea;
}

// Catacomb bodies: laid out as settled corpses with a short loot hold; a
// restless one gets up a few seconds after the player first comes near.
(async () => {
  const corpseObjects = new Set();
  const despawned = [];
  let made = 0;
  let failBodyId=null; // One transient null creation exercises retry without duplicating successful slots.
  let pauseBodyId=null,resumeBody=null; // Controlled async cancellation of the second portrait build.
  let failRiseId=null; // Simulate failed live replacement without destroying the old corpse.
  context.MinionCombat = {
    async makeEntity(opts) {
      made++;
      if(opts.extra?.caveBodyId===pauseBodyId){pauseBodyId=null;await new Promise(resolve=>{resumeBody=resolve;});}
      if(opts.extra?.caveBodyId===failBodyId){failBodyId=null;return null;}
      if(opts.extra?.state==='chase'&&opts.extra?.caveBodyId===failRiseId){failRiseId=null;return null;}
      const vec=()=>({x:0,y:0,z:0,set(x,y,z){Object.assign(this,{x,y,z});}});
      return { id: `skel_${made}`, x: opts.x, y: opts.y, state: opts.extra?.state, health: 10, halfHeight:.7, avatarRef:{group:{position:vec(),rotation:vec(),scale:{y:.82}},legs:{update(){}}}, rosterRecord: opts.roster||{ name: opts.name, equippedCosmetics: ['rugged_poncho'] }, speciesId: opts.speciesId, def: { lootPool: opts.defOverride?.lootPool }, ...opts.extra };
    },
  };
  context.CreatureDeath = { settleAsCorpse(entity,opts) { entity.state = 'corpse'; entity.health = 0; entity.avatarRef.group.scale.y=1;entity.avatarRef.group.rotation.set(0,opts.yaw,Math.PI/2);entity.avatarRef.group.position.set(entity.x/deps.TILE,.084,entity.y/deps.TILE);corpseObjects.add(entity); return true; } };
  context.DevSpawner.init({ grantLoot() { return []; }, corpseObjects, despawnCreature(entity) { despawned.push(entity); } });
  const hostiles = new Set();
  Object.assign(deps, { getCurrentArea: () => 'map_i_test_catacomb', hostileObjects: hostiles, showToast() {} });
  const bodiesPlan = Cave.__test.plansByMapId.get('map_i_test_catacomb').bodies;
  pauseBodyId=bodiesPlan[1].id;
  deps.player.x=-10000;deps.player.y=-10000; // Keep existing risers unarmed while testing async population.
  Cave.updateCurrentCaveRuntime(1);
  const interrupted=Cave.__test.bodySpawnPromises.get('map_i_test_catacomb');
  await new Promise(resolve=>setImmediate(resolve));
  const published=Cave.__test.bodiesByMapId.get('map_i_test_catacomb');
  assert.equal(published.length,1,'first finished occupant is published before the second portrait completes');
  assert(Cave.debugSnapshot().currentPlan.bodyPopulation.pending,'mobile report distinguishes pending population');
  deps.getCurrentArea=()=> 'map_other';
  resumeBody();await interrupted;
  assert.strictEqual(Cave.__test.bodiesByMapId.get('map_i_test_catacomb'),published,'leaving mid-build retains completed occupants in the cached cave');
  assert(!despawned.includes(published[0].entity),'leaving during population does not destroy a published occupant');
  deps.getCurrentArea=()=> 'map_i_test_catacomb';
  failBodyId=bodiesPlan[bodiesPlan.length-1].id;
  Cave.updateCurrentCaveRuntime(1);
  await Cave.__test.bodySpawnPromises.get('map_i_test_catacomb');
  const partial=Cave.__test.bodiesByMapId.get('map_i_test_catacomb');
  assert.equal(partial.length,bodiesPlan.length-1,'one failed spawn leaves the successful records intact');
  const calls=made;
  Cave.updateCurrentCaveRuntime(1);
  assert.equal(made,calls,'missing body retry respects backoff');
  Cave.updateCurrentCaveRuntime(5);
  await Cave.__test.bodySpawnPromises.get('map_i_test_catacomb');
  const records = Cave.__test.bodiesByMapId.get('map_i_test_catacomb');
  assert.equal(made,calls+1,'only the missing skeleton is recreated');
  assert(partial.every(record=>records.includes(record)),'retry retains original record identity');
  assert.equal(records.filter(r=>r.riser).length,Math.ceil(records.length*.35),'runtime population uses guaranteed restless quota');
  const coffinAsset=JSON.parse(fs.readFileSync(path.join(root,'docs/config/furniture-authored/ruinSanctumCoffin.json'),'utf8')); // Shipped dimensions, not a synthetic coffin.
  const supports=new Map();
  context.HobunjiWalkableElevation={registerBox(bounds,opts){supports.set(opts.id,{bounds,opts});return opts.id;},unregister(id){supports.delete(id);},worldSurfaceTopAt(x,z,fallback,area){const matches=[...supports.values()].filter(s=>s.opts.area===area&&x>=s.bounds.minX&&x<=s.bounds.maxX&&z>=s.bounds.minZ&&z<=s.bounds.maxZ);return matches.length?Math.max(...matches.map(s=>s.bounds.topY)):fallback;}};
  const plan=Cave.__test.plansByMapId.get('map_i_test_catacomb');
  for(const coffin of plan.coffins)Cave.__test.registerCoffinSupports('map_i_test_catacomb',coffin,{},coffinAsset,{});
  assert.equal(supports.size,plan.coffins.length*coffinAsset.parts.length,'each authored floor, wall and closed lid registers as a walkable support');
  assert.equal(records.length, bodiesPlan.length, 'every planned body is laid out');
  assert(records.every(r=>r.entity.avatarRef.group.scale.y===.82),'settled bodies retain authored vertical scale');
  assert(records.every(r => r.entity.state === 'corpse' && !corpseObjects.has(r.entity) && r.entity._caveCoffinSealed), 'closed bodies are settled but cannot be targeted for loot');
  assert(records.every(r => r.entity.speciesId === 'mao-ao-skeleton' && r.entity.lootHoldSeconds === 2 && r.entity.keepCorpseAfterLoot), "Mao'ao skeleton bodies need a 2s hold and stay where they lie once searched");
  assert(records.every(r => r.entity.def.lootPool === 'caveSkeletonBody'), 'bodies roll the grave-goods loot pool');
  assert.equal(hostiles.size, 0, 'bodies are not live enemies until one rises');

  // Open one coffin and wait for the authored transition before search becomes available.
  for(const record of records)record.riser=false;
  const firstBody=records[0].body;
  deps.player.x=(firstBody.exitCol+.5)*deps.TILE;deps.player.y=(firstBody.exitRow+.5)*deps.TILE;
  const coffinAction=Cave.objectAt('map_i_test_catacomb',firstBody.col,firstBody.row);
  assert.equal(coffinAction.getButtons()[0].action,'obj_open_cave_coffin');
  deps.player.x=(firstBody.col+.5)*deps.TILE;deps.player.y=(firstBody.row+.5)*deps.TILE;deps.player.physicalFeetY=.45;
  assert(!coffinAction.onAction('obj_open_cave_coffin').ok,'closed lid cannot open underneath a standing player');
  deps.player.x=(firstBody.exitCol+.5)*deps.TILE;deps.player.y=(firstBody.exitRow+.5)*deps.TILE;delete deps.player.physicalFeetY;
  assert(coffinAction.onAction('obj_open_cave_coffin').ok);
  assert(!supports.has('cave-coffin:map_i_test_catacomb:'+firstBody.coffinId+':lid'),'moving lid no longer provides phantom support');
  assert(Math.abs(context.HobunjiWalkableElevation.worldSurfaceTopAt(firstBody.col+.5,firstBody.row+.5,0,'map_i_test_catacomb')-.0541)<.00001,'open center supports the actor at the actual plinth height');
  const closedCoffin=plan.coffins.find(c=>c.id!==firstBody.coffinId);
  assert(!Cave.__test.coffinBlocksBox(closedCoffin,{},closedCoffin.col+.5,closedCoffin.row+.5,.1,.50),'standing above the closed lid is not blocked by the old full-height envelope');
  assert(Cave.__test.coffinBlocksBox(closedCoffin,{},closedCoffin.col+.5,closedCoffin.row+.5,.1,.40),'closed lid remains solid at its true height');
  assert(!coffinAction.onAction('obj_open_cave_coffin').ok,'stale presses cannot restart opening');
  assert(!corpseObjects.has(records[0].entity),'animation must finish before search');
  Cave.updateCurrentCaveRuntime(1);
  assert(corpseObjects.has(records[0].entity)&&!records[0].entity._caveCoffinSealed,'open body becomes searchable');
  assert(Cave.canSearchBody(records[0].entity),'current open corpse can be searched');
  deps.getCurrentArea=()=> 'map_other';
  assert(!Cave.canSearchBody(records[0].entity),'stale interaction cannot loot from another map');
  deps.getCurrentArea=()=> 'map_i_test_catacomb';
  records[0].entity.corpseLooted = true;
  Cave.updateCurrentCaveRuntime(1);
  assert(Cave.debugSnapshot().currentState.lootedBodies.includes(records[0].body.id), 'searched bodies are remembered');

  // Make one body restless and walk up to it.
  for (const r of records) { r.riser = false; r.armedAt = null; } // An earlier update may already have armed a randomly chosen riser; start its timer fresh.
  const riser = records[1];
  riser.riser = true;
  deps.player.x = (riser.body.exitCol + 0.5) * deps.TILE; deps.player.y = (riser.body.exitRow + 0.5) * deps.TILE;
  Cave.updateCurrentCaveRuntime(1);
  assert(riser.armedAt != null && riser.delay >= 2 && riser.delay <= 6, 'walking close arms a 2-6s delay');
  const oldCorpse = riser.entity;
  Cave.updateCurrentCaveRuntime(riser.delay - 0.5);
  assert(!riser.risen && !riser.rising, 'nothing happens before the delay runs out');
  Cave.updateCurrentCaveRuntime(1);
  assert(!riser.risen && !riser.rising,'restless corpse first opens its own coffin');
  const exits=riser.body.exits;
  const blockers=exits.map(p=>({areaId:'map_i_test_catacomb',health:1,x:(p.col+.5)*deps.TILE,y:(p.row+.5)*deps.TILE}));
  for(const actor of blockers)hostiles.add(actor);
  Cave.updateCurrentCaveRuntime(1);
  assert(!riser.risen&&!riser.rising,'no emergence into occupied exits');
  for(const actor of blockers)hostiles.delete(actor);
  deps.player.x=(riser.body.col+.5)*deps.TILE;deps.player.y=(riser.body.row+.5)*deps.TILE; // Fixture frees every reserved exit.
  const claimant=records[0]; // A second skeleton in a dense catacomb may be walking toward the same aisle.
  claimant.emergence={phase:'walk',exit:exits[0]};
  assert(!Cave.__test.clearEmergenceExit('map_i_test_catacomb',riser,exits[0]),'an exit claimed by a walking skeleton cannot be chosen by another');
  claimant.emergence=null;
  assert(Cave.__test.clearEmergenceExit('map_i_test_catacomb',riser,exits[0]),'released exit is available again');
  failRiseId=riser.body.id;
  Cave.updateCurrentCaveRuntime(1);
  await new Promise(resolve => setImmediate(resolve));
  assert(!riser.rising&&!riser.risen&&riser.entity===oldCorpse,'failed emergence keeps the searchable original corpse');
  const failedRiseCalls=made;
  Cave.updateCurrentCaveRuntime(1);
  assert.equal(made,failedRiseCalls,'failed live portrait retry is throttled');
  Cave.updateCurrentCaveRuntime(5);
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert(riser.rising&&!riser.risen&&riser.emergence.phase==='rise','replacement starts prone at the coffin, not on the exit tile');
  const actor=riser.entity,group=actor.avatarRef.group,startX=actor.x,startY=actor.y,startHeight=group.position.y;
  assert.equal(group.rotation.z,Math.PI/2);
  Cave.updateCurrentCaveRuntime(.35);
  assert(group.rotation.z>0&&group.rotation.z<Math.PI/2,'body continuously rotates toward standing');
  assert(group.position.y>startHeight&&actor.x===startX&&actor.y===startY,'rise increases height without translating');
  assert(!hostiles.has(actor),'AI cannot interrupt the standing animation');
  Cave.updateCurrentCaveRuntime(.35);
  Cave.updateCurrentCaveRuntime(.15);
  assert(actor.x!==startX||actor.y!==startY,'walk translates continuously toward the exit');
  assert(!riser.risen,'walking does not activate AI prematurely');
  const walkingHeight=group.position.y;
  assert(walkingHeight>actor.halfHeight,'feet remain elevated while stepping out');
  const exit=riser.emergence.exit;
  const obstruction={areaId:'map_i_test_catacomb',health:1,x:(exit.col+.5)*deps.TILE,y:(exit.row+.5)*deps.TILE};
  hostiles.add(obstruction);
  const before=riser.emergence.walk;
  // Move the fixture player away from the return route, as a real player cannot stand inside the sealed coffin.
  deps.player.x=(riser.body.col+.5)*deps.TILE-3*deps.TILE;deps.player.y=(riser.body.row+.5)*deps.TILE;
  Cave.updateCurrentCaveRuntime(.05);
  assert(riser.emergence.walk<before,'blocked walking reverses rather than passing through the occupant');
  deps.getCurrentArea=()=> 'map_other';
  const paused=riser.emergence.walk;
  Cave.updateCurrentCaveRuntime(.2);
  assert.equal(riser.emergence.walk,paused,'off-map emergence pauses');
  deps.getCurrentArea=()=> 'map_i_test_catacomb';
  hostiles.delete(obstruction);
  let rimChecked=false;
  for(let i=0;i<40&&!riser.risen;i++){
    Cave.updateCurrentCaveRuntime(.025);
    const progress=riser.emergence?.walk;
    if(progress>=.65&&progress<=.8){rimChecked=true;assert(group.position.y-actor.halfHeight>=.4158,'feet stay above stone until the full footprint clears');}
  }
  assert(rimChecked,'test sampled the late rim crossing');
  assert(riser.risen,'the restless body finishes walking before combat');
  assert(hostiles.has(riser.entity) && riser.entity.state === 'chase', 'it comes up fighting');
  assert(riser.body.exits.some(p=>riser.entity.x===(p.col+.5)*deps.TILE&&riser.entity.y===(p.row+.5)*deps.TILE),'emerges beyond the solid coffin');
  if(riser.body.exits.length>1)assert.notEqual(riser.entity.x+','+riser.entity.y,deps.player.x+','+deps.player.y,'uses the alternate exit instead of spawning on the player');
  assert(Cave.__test.coffinBlocksBox({col:0,row:0,rotY:90,id:'test'}, {},.5,.5,.1,null),'coffin center is solid');
  assert(!Cave.__test.coffinBlocksBox({col:0,row:0,rotY:90,id:'test'}, {},1.5,.5,.1,null),'exit side stays clear');
  assert(Cave.__test.coffinBlocksBox({col:0,row:0,rotY:90,id:'test'}, {openedCoffins:['test']},-.5,.5,.1,null),'open lid is also solid');
  assert(!corpseObjects.has(oldCorpse) && despawned.includes(oldCorpse), 'the corpse is replaced where it lay');
  assert(!Cave.canSearchBody(oldCorpse),'replaced corpse cannot be searched');
  assert(!Cave.canSearchBody({...records[0].entity,corpseLooted:false}),'copied record cannot bypass spent state');
  assert.deepEqual(riser.entity.rosterRecord.equippedCosmetics, ['rugged_poncho'], 'an unsearched body rises in its own rags');
  Cave.resetCave('map_i_test_catacomb');
  assert.equal(supports.size,0,'cave renewal unregisters every coffin support');
  console.log(`PASS cave catacomb bodies: ${records.length} bodies, riser up after ${riser.delay.toFixed(1)}s`);
})().catch(error => { console.error(error); process.exitCode = 1; });

