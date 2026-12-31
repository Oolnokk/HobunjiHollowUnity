const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const banubu = require('../docs/config/locales/locale_banubu_cave_interior.json');
const colorPools = require('../docs/config/locales/locale_color_pools_cave.json');
const index = require('../docs/config/locales/index.json');

for (const locale of [banubu, colorPools]) {
  assert.strictEqual(locale.schema, 'hobunji_locale.v1');
  assert.strictEqual(locale.category, 'cave_interior');
  assert(locale.cavern?.mapId && locale.cavern?.seed, locale.id + ' needs a stable runtime map id and fixed seed');
  assert(locale.cavern?.primaryEntranceConnectorId, locale.id + ' needs a primary physical cave opening');
  assert(Object.keys(locale.tiles || {}).length > 0, locale.id + ' needs a painted footprint');
  assert((locale.connectors || []).some(c => c.id === locale.cavern.primaryEntranceConnectorId), locale.id + ' primary connector must exist');
  const idx = index.locales.find(entry => entry.id === locale.id);
  assert(idx && idx.category === 'cave_interior' && idx.mapId === locale.cavern.mapId, locale.id + ' must be discoverable by mapId through the locale index');
}

assert.strictEqual(banubu.cavern.creatureKind, 'grehlr', 'Banubu cavern must use the Grehlr cave-surface family');
assert.strictEqual(banubu.cavern.surfaceMaterial, 'farm-cliff', 'Banubu main cavern keeps its proven farm-cliff surface path');
assert.strictEqual(colorPools.cavern.surfaceMaterial, 'farm-cliff', 'Color Pools uses the same proven farm-cliff surface path as Banubu');

const banubuDialogueCameras = banubu.cinematicCameras || [];
assert.strictEqual(banubuDialogueCameras.length, 3, 'Banubu cavern must author awake, sleeping, and Color Pools Key world-space dialogue shots');
assert(banubuDialogueCameras.every(camera => camera.fadePets === false), 'Banubu cinematic cameras do not request the pet-fade presentation that can read as a dark screen layer');
const awakeCamera = banubuDialogueCameras.find(camera => camera.id === 'banubu_dialogue_awake');
const sleepCamera = banubuDialogueCameras.find(camera => camera.id === 'banubu_dialogue_sleep');
const keyCamera = banubuDialogueCameras.find(camera => camera.id === 'banubu_key_ground');
assert.strictEqual(awakeCamera?.stagePlayer, true, 'Banubu awake camera must opt into authored player staging');
assert.deepStrictEqual(awakeCamera?.playerStage, { x: 6.5, z: 6.5 }, 'awake-camera player staging must place the player one tile directly in front of Banubu and between him and the cameras');
assert.strictEqual(sleepCamera?.stagePlayer, true, 'sleeping Banubu dialogue must use the same authored foreground player staging as the awake shot');
assert.deepStrictEqual(sleepCamera?.playerStage, { x: 6.5, z: 6.5 }, 'sleeping and awake Banubu shots must share the same foreground player position');
assert.strictEqual(keyCamera?.stagePlayer, false, 'key camera must preserve the position established by the awake shot instead of re-staging the player'); // Ground-level shot used while Banubu calls attention to the root-attached key sparkle emitter.
assert.deepStrictEqual(awakeCamera?.position, { x: 7.024, y: 0.75, z: 8.3 }, 'Banubu awake camera keeps its authored cavern-side position rather than adopting the discarded runtime-only awake-camera edit');
assert.strictEqual(awakeCamera?.fovDeg, 34, 'Banubu awake camera stays only slightly wider than the sleeping camera');
assert.deepStrictEqual(awakeCamera?.target, { x: 6.5, y: 0.65, z: 6 }, 'Banubu awake camera must frame the authored cavern-floor centroid instead of tracking Banubu’s head');
assert.strictEqual(awakeCamera?.targetNpcId, '', 'Banubu awake camera must use an absolute cavern-centered target');
assert.deepStrictEqual(sleepCamera?.position, { x: 7.024, y: 0.142, z: 8.3 }, 'Banubu sleeping camera ignores the discarded runtime-only sleep-camera edit');
assert.strictEqual(sleepCamera?.targetNpcId, 'banubu', 'sleeping dialogue may continue following Banubu’s live face');
assert.deepStrictEqual(keyCamera?.position, { x: 7.392, y: 0.85, z: 7.3 }, 'key camera must sit above the cave floor to reveal Banubu and the sparkling key');
assert.deepStrictEqual(keyCamera?.target, { x: 6.5, y: 0.4, z: 5.5 }, 'key camera must look above the stationary sparkle reveal spot instead of into the cave floor');
assert.strictEqual(keyCamera?.targetNpcId, '', 'Banubu key camera must not follow Banubu away from the stationary key sparkle');
const keyRevealHorizontalDistance = Math.hypot(keyCamera.position.x - 6.5, keyCamera.position.z - 5.5); // Used to verify the stationary floor-level sparkle remains on-screen after the camera lifts.
const keyRevealFloorAngleDeg = Math.atan2(0 - keyCamera.position.y, keyRevealHorizontalDistance) * 180 / Math.PI; // The sparkle is rooted at cave-floor height directly below the raised target.
const keyRevealAimAngleDeg = Math.atan2(keyCamera.target.y - keyCamera.position.y, keyRevealHorizontalDistance) * 180 / Math.PI; // Camera's authored vertical aim must keep the sparkle below center but within its field of view.
assert(keyRevealAimAngleDeg > keyRevealFloorAngleDeg, 'key camera must look above the sparkle anchor, showing more than bare cave floor');
assert(keyRevealAimAngleDeg - keyRevealFloorAngleDeg < keyCamera.fovDeg / 2, 'the floor-level sparkle must remain visible in the raised key-camera shot');
const secret = banubu.connectors.find(c => c.id === 'color_pools_door');
assert(secret, 'Banubu cave must author its hidden rear connector');
assert.strictEqual(secret.targetMap, 'map_i_color_pools');
assert.strictEqual(secret.targetSpotId, 'conn_banubu');
assert.strictEqual(secret.requiresKeyItem, 'color_pools_key');
assert.strictEqual(secret.hiddenUntilKeyItem, true);
assert.strictEqual(secret.doorFurnitureKey, 'door');

const back = colorPools.connectors.find(c => c.id === 'conn_banubu');
assert(back && back.targetMap === 'map_i_den_banubu' && back.targetSpotId === 'color_pools_door', 'Color Pools return connector must target Banubu\'s authored rear spot');

const pools = colorPools.cavern?.features?.colorPools || [];
assert.strictEqual(pools.length, 3, 'Color Pools cave needs red, green, and deep-blue pools');
assert.deepStrictEqual(pools.map(pool => pool.color), ['#a62f38', '#2e8b57', '#173f8f']);
const colorFloor = new Set(Object.keys(colorPools.tiles || {}));
for (const pool of pools) {
  assert.strictEqual(pool.tiles.length, 4, pool.id + ' must remain a 2x2 body of water');
  for (const [c, r] of pool.tiles) assert(colorFloor.has(c + ',' + r), pool.id + ' pool tiles must lie inside the authored cave footprint');
}
const altar = colorPools.objects.find(object => object.id === 'color_pools_altar');
assert(altar && altar.col === 5 && altar.row === 5, 'Color Pools altar remains authored at the compact room center');
assert(Object.keys(colorPools.tiles).length < Object.keys(banubu.tiles).length, 'Color Pools uses a smaller painted footprint');
assert.deepStrictEqual(colorPools.cavern.generation, banubu.cavern.generation, 'Both caves share proven carve clearance and resolution');
const basins = pools.map(pool => colorPools.objects.find(o => o.id === pool.objectId));
assert(basins.every(o => o && o.kind === 'furniture' && o.w === 2 && o.h === 2));
assert(basins[0].col+2 <= altar.col && basins[1].row+2 <= altar.row && basins[2].col > altar.col);
assert(basins.every((o,i) => pools[i].tiles.every(([c,r]) => c>=o.col && c<o.col+2 && r>=o.row && r<o.row+2)));

// Fast integration test: mock only the expensive SDF call and exercise the real
// locale -> building-map synthesis, proving authored footprint/connectors survive.
let carveCall = null;
const context = {
  console,
  Math,
  JSON,
  window: null,
  WildernessMapGenerator: { makeRng: () => () => 0.5 },
  CavernSculptor: {
    carveFootprintCavern(floor, options) {
      carveCall = { floor: JSON.parse(JSON.stringify(floor)), options: JSON.parse(JSON.stringify(options)) };
      return { mesh: { positions: new Float32Array([0, 0, 0]), indices: [] } };
    },
  },
};
context.window = context;
vm.createContext(context);
const stubCarve = context.CavernSculptor.carveFootprintCavern; // Preserve the lightweight mesh fixture while using the real clearance parser.
vm.runInContext(read('docs/js/cavern-sculptor.js'), context, { filename: 'cavern-sculptor.js' });
context.CavernSculptor.carveFootprintCavern = stubCarve;
vm.runInContext(read('docs/js/cavern-generator.js'), context, { filename: 'cavern-generator.js' });
const built = context.CavernGenerator.synthesizeLocaleCavernMapData(banubu);
assert.strictEqual(built.id, 'map_i_den_banubu');
assert.strictEqual(built.wallStyle, 'cavern');
assert.strictEqual(built.isLocaleCavern, true);
assert.strictEqual(built.denMotherKind, null, 'story cave locales must not inherit den encounter content');
assert.strictEqual(built.cavernCreatureKind, 'grehlr', 'locale synthesis must carry the authored creature habitat into runtime material selection');
assert.strictEqual(built.mesh.surfaceMaterial, 'farm-cliff', 'Banubu carved shell carries its authored farm-cliff material preset into the shared renderer');
assert.deepStrictEqual(JSON.parse(JSON.stringify(built.cinematicCameras)), JSON.parse(JSON.stringify(banubu.cinematicCameras)), 'locale cavern synthesis must preserve authored cinematic cameras');
assert.strictEqual(Object.keys(built.floorSurfaceByTile || {}).length, built.floor.length, 'every cavern floor tile must get a rendered-surface Y sample');
assert(Number.isFinite(built.floorSurfaceY), 'cavern synthesis must expose a finite fallback floor surface Y');
assert.strictEqual(built.floor.length, Object.keys(banubu.tiles).length);
assert.strictEqual(carveCall.floor.length, built.floor.length, 'the exact painted locale footprint must be handed to the cavern sculptor');
assert.deepStrictEqual(carveCall.options.entrance, { col: 6, row: 10, side: 'south' });
const basement = require('../docs/config/maps/map_i_watchhouse_arena.json');
const basementBuilt = context.CavernGenerator.synthesizeBuildingCavernMapData(basement); // Same locale synthesis call, with the actual authored building map.
assert.strictEqual(basementBuilt.id, basement.id);
assert.strictEqual(basementBuilt.wallStyle, basement.wallStyle, 'keep the original underground room classification');
assert.strictEqual(basementBuilt.floor, basement.floor, 'arena walkable tiles are unchanged');
assert.strictEqual(basementBuilt.furniture, basement.furniture, 'fight club board and benches retain all authored placement settings');
assert.strictEqual(basementBuilt.exits, basement.exits, 'stairs retain the exact original destination and door settings');
assert.strictEqual(basementBuilt.colliders, basement.colliders, 'unobstructed fixture preserves original colliders');
assert.deepStrictEqual(Array.from(basementBuilt.authoredCavernRockBlockers), [], 'empty test shell introduces no blockers');
assert.strictEqual(basementBuilt.mesh.surfaceMaterial, banubu.cavern.surfaceMaterial);
assert.strictEqual(basementBuilt.cavernSeed, basement.authoredCavern.seed);
assert.strictEqual(Object.keys(basementBuilt.floorSurfaceByTile).length, basement.floor.length);
assert.deepStrictEqual(carveCall.options.entrance, { col: 10, row: 18, side: 'south' });
assert.strictEqual(carveCall.floor.length, basement.floor.length);
assert(!basement.mesh, 'authored input must remain serializable and unmodified');
assert.strictEqual(context.CavernGenerator.synthesizeBuildingCavernMapData(basementBuilt), basementBuilt, 'already-generated rooms do not carve twice');
// The mine lobby uses the actual small SDF carve, not a mocked shell:
// verify that its preserved travel and furniture coordinates survive the rock rim.
{
  const lobby = require('../docs/config/maps/map_i_town_mine_safe.json'); // The only authored layout source for the permanent mine hub.
  const wilderness = read('docs/js/wilderness-map-generator.js'); // Match the canonical production seed sequence.
  const rngStart = wilderness.indexOf('  function hashSeed(text)');
  const rngEnd = wilderness.indexOf('  function randFloat(', rngStart);
  assert(rngStart >= 0 && rngEnd > rngStart);
  const makeRng = new Function(wilderness.slice(rngStart, rngEnd) + '\nreturn makeRng;')();
  const realWindow = {}; // Isolated production sculptor without replacing the other tests' fixtures.
  const realContext = vm.createContext({ window: realWindow, WildernessMapGenerator: { makeRng } });
  vm.runInContext(read('docs/js/cavern-sculptor.js'), realContext);
  vm.runInContext(read('docs/js/cavern-generator.js'), realContext);
  const carved = realWindow.CavernGenerator.synthesizeBuildingCavernMapData(lobby);
  assert.strictEqual(carved.id, 'map_i_town_mine_safe');
  assert.strictEqual(carved.wallStyle, 'mine', 'retain the mine lighting and runtime classification');
  assert.strictEqual(carved.mineSafeRoom, true);
  assert.strictEqual(carved.floor, lobby.floor);
  assert.strictEqual(carved.exits, lobby.exits);
  assert.strictEqual(carved.furniture, lobby.furniture);
  assert.strictEqual(carved.cavernSeed, lobby.authoredCavern.seed);
  assert.strictEqual(carved.mesh.surfaceMaterial, banubu.cavern.surfaceMaterial);
  assert.deepStrictEqual(lobby.authoredCavern.generation, banubu.cavern.generation);
  assert(carved.mesh.positions.length && carved.mesh.indices.length, 'real carved rock geometry must exist');
  assert.strictEqual(carved.mesh.exteriorMouth.side, 'south');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(carved.mesh.exteriorMouth.tiles)), [[4, 6]]);
  assert.strictEqual(Object.keys(carved.floorSurfaceByTile).length, lobby.floor.length);
  assert(Object.values(carved.floorSurfaceByTile).every(Number.isFinite), 'all furniture and character grounding samples must be finite');
  assert.strictEqual(lobby.exits.find(e => e.id === 'mine_ladder_floor_1').targetMap, 'map_i_town_mine_f_001');
  assert(!carved.denMotherKind && !carved.creatureSpawns?.length && !carved.oreRocks?.length, 'safe room must not acquire generated encounters or ore');

  const blocked = new Set(carved.colliders.map(tile => tile.join(','))); // Real SDF boundary obstructions.
  const walkable = new Set(carved.floor.map(tile => tile.join(',')).filter(key => !blocked.has(key)));
  const reached = new Set(['4,6']); // Existing town entrance, also the primary cavern opening.
  assert(walkable.has('4,6'));
  const queue = [[4,6]]; // Cardinal flood fill of the usable lobby.
  for (let i = 0; i < queue.length; i++) {
    const [c,r] = queue[i];
    for (const [dc,dr] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      const next = [c+dc,r+dr], key = next.join(',');
      if (!walkable.has(key) || reached.has(key)) continue;
      reached.add(key);
      queue.push(next);
    }
  }
  assert.strictEqual(reached.size, walkable.size, 'no walkable island may be isolated behind the carved rim');
  assert(reached.has('4,3'), 'mine floors return to the existing safe-room arrival tile');
  for (const exit of lobby.exits) for (const tile of exit.tiles) assert(reached.has(tile.join(',')), exit.id + ' must stay reachable');
  for (const fixture of lobby.furniture) assert(reached.has([fixture.col, fixture.row].join(',')), fixture.id + ' must stay clear of carved rock');
  assert.strictEqual(realWindow.CavernGenerator.synthesizeBuildingCavernMapData(carved), carved, 'already-carved rooms are not regenerated');
  assert(!lobby.mesh, 'the authored map stays serializable');
}
const normalFootprintCarver = context.CavernSculptor.carveFootprintCavern; // Restore the fixture before testing Color Pools.
context.CavernSculptor.carveFootprintCavern = () => ({
  // A single upward-facing rock slab covering a boundary tile, not the rest of the room.
  mesh: { positions: [3,1.5,3, 3,1.5,4, 4,1.5,4, 4,1.5,3], indices: [0,1,2,0,2,3] },
});
const obstructed = context.CavernGenerator.synthesizeBuildingCavernMapData({ ...basement, _interiorManualColliderKeys: [] });
assert.deepStrictEqual(JSON.parse(JSON.stringify(obstructed.authoredCavernRockBlockers)), [[3,3]]);
assert.deepStrictEqual(JSON.parse(JSON.stringify(obstructed.colliders)), [[3,3]]);
assert.deepStrictEqual(Array.from(obstructed._interiorManualColliderKeys), ['3,3'], 'rock cannot become a player-passable furniture collider');
assert.strictEqual(obstructed.floor, basement.floor, 'rock blocking preserves the painted floor for the renderer');
assert.strictEqual(obstructed.exits, basement.exits, 'rock blocking never replaces authored stairs');
context.CavernSculptor.carveFootprintCavern = normalFootprintCarver;
const builtColorPools = context.CavernGenerator.synthesizeLocaleCavernMapData(colorPools); // Run only after Banubu carve-call assertions so the second synthesis cannot overwrite that fixture.
assert.strictEqual(builtColorPools.mesh.surfaceMaterial, 'farm-cliff', 'Color Pools synthesized shell carries Banubu-compatible farm-cliff metadata into the shared renderer');
assert.strictEqual(builtColorPools.furniture.length,4);
assert(builtColorPools.furniture.every(f => f.groundContact === true), 'all four fixtures preserve explicit ground contact');
{
  // Directly exercise the production correction against uneven floor samples
  // and a mesh whose origin is above its actual bottom.
  const contactWindow={THREE:{},InteriorFurnitureGrid:{occupiedTiles:()=>[[2,5],[3,5],[2,6],[3,6]]}};
  vm.runInNewContext(read('docs/js/interior-scene-builder.js'),{window:contactWindow});
  const three={Box3:class {setFromObject(model){this.min={y:model.position.y-.2};return this;}}};
  const model={position:{y:.4},updateMatrixWorld(){}};
  const mapData={floorSurfaceByTile:{'2,5':.024,'3,5':.021,'2,6':.023,'3,6':.022}};
  const report=contactWindow.InteriorSceneBuilder.seatCavernFurniture(three,model,{groundContact:true},mapData);
  assert(Math.abs(model.position.y-.215)<1e-10);
  assert(Math.abs(report.bottomY-.015)<1e-10 && report.tilesSampled===4);
  assert(report.bottomY<report.floorMinY && report.floorMaxY-report.bottomY<.01);
  assert.equal(contactWindow.InteriorSceneBuilder.seatCavernFurniture(three,model,{},mapData),null,'ordinary furniture is not moved');
  assert.equal(contactWindow.InteriorSceneBuilder.seatCavernFurniture(three,model,{groundContact:true,wallAttachment:{}},mapData),null,'wall-mounted pieces are not moved');
}
assert.strictEqual(built.keyGatedDoors[0].requiresKeyItem, 'color_pools_key');
assert.deepStrictEqual(JSON.parse(JSON.stringify(built.entrySpots.color_pools_door)), { col: 6, row: 1, side: 'north' });
assert(built.npcStations.some(station => station.id === 'station_banubu_cave_sleep' && station.pose === 'lie'));
assert(built.npcStations.some(station => station.id === 'station_banubu_cave_sleep' && station.col === 6 && station.row === 5), 'Banubu sleeps on the cave centerline rather than beside the entrance');

const sculptorSource = read('docs/js/cavern-sculptor.js');
const generatorSource = read('docs/js/cavern-generator.js');
const gameSource = read('docs/game.js');
const gameIndexSource = require('./classic-script-group-index.js').expandClassicScriptGroups();
const dialogueSource = read('docs/js/dialogue-content.js');
const dialogueStyleSource = read('docs/style.css');
const cinematicCameraSource = read('docs/js/cinematic-camera-runtime.js');
const banubuQuestContentSource = read('docs/js/banubu-quest-content.js');
const editorSource = read('docs/tools/locale-editor/index.html');
const interiorBuilderSource = read('docs/js/interior-scene-builder.js');
assert(sculptorSource.includes('function carveFootprintCavern(') && sculptorSource.includes('carveMazeCavern, carveFootprintCavern'), 'shared cavern sculptor must expose footprint-driven generation');
assert(generatorSource.includes('loadLocaleCavernDefinition') && generatorSource.includes('synthesizeLocaleCavernMapData'), 'runtime must resolve cave interiors through locale files');
assert(!generatorSource.includes("seedText === 'map_i_den_banubu'"), 'generic generator must not special-case Banubu by seed/map id');
assert(!generatorSource.includes('isBanubuHome'), 'Banubu-specific interior synthesis must be removed');

assert(!gameIndexSource.includes('id="npcPortraitCanvas"') && !gameIndexSource.includes('id="npcPortraitWrap"'), 'legacy screen-space NPC portrait canvas must be removed from gameplay HTML');
assert(!dialogueStyleSource.includes('#npcPortraitCanvas') && !dialogueStyleSource.includes('#npcPortraitWrap'), 'legacy screen-space NPC portrait CSS must be removed');
assert(!gameSource.includes('_npcPortraitCanvas'), 'game runtime must not retain a viewport portrait canvas handle');
assert(!dialogueSource.includes('_npcPortraitCanvas'), 'dialogue renderer must not draw expressions into a viewport portrait canvas');
assert(dialogueSource.includes('renderProfileToCanvas(slot.canvas, profile, renderOptions)') &&
  dialogueSource.includes('ctx.drawImage(slot.canvas, 0, 0)') &&
  dialogueSource.includes('refreshSinglePlaneAvatarModel(group, live)'),
  'dialogue expression/yap rendering must stage privately, then promote into the existing world-space NPC avatar');
assert(gameIndexSource.indexOf('js/cinematic-camera-runtime.js') < gameIndexSource.indexOf('js/dialogue-content.js'), 'world-space camera runtime must load before dialogue content');
assert(gameSource.includes('function _namedAnimalFaceWorldPosition(walker)') && gameSource.includes('headBone.localToWorld(face)'), 'named-animal dialogue targeting must resolve the live transformed face rather than unscaled standing height');
assert(gameSource.includes('resolveSkinnedPixelWorldPosition(walker.avatarGroup, centroid)'), 'humanoid dialogue targeting must resolve the live skinned head centroid');
assert(gameSource.includes("setPlayerFacingInstant(-Math.PI / 2, { clearLook: true, syncCamera: true })"), 'Banubu async cave entry must reassert north across the complete facing authority');
assert(gameSource.includes('mouseLookAngle = nextFacing;') && gameSource.includes('controllerLookAngle = nextFacing;') && gameSource.includes('lastMoveAngle = nextFacing;'), 'instant entry facing must synchronize mouse, controller, and movement-facing authorities');
assert(cinematicCameraSource.includes('getNpcFacePosition') && cinematicCameraSource.includes("camera.targetNpcPoint === 'root'") && cinematicCameraSource.includes('npcRootWorldPoint'), 'NPC-targeted authored cameras must support both live face and root-point targeting');
assert(cinematicCameraSource.includes('stagePlayer: camera.stagePlayer === true'), 'cinematic camera player staging is opt-in and therefore off by default');
assert(cinematicCameraSource.includes('function shouldStagePlayer()'), 'cinematic runtime exposes its staging policy to ordinary dialogue opening');
assert(banubuQuestContentSource.includes("{ cameraId: 'banubu_dialogue_awake' }"), 'Banubu wake-up dialogue must switch to the authored awake world camera');
assert(banubuQuestContentSource.includes("cameraId: 'banubu_key_ground'"), 'Banubu Color Pools Key dialogue must switch to the authored ground-level key shot');
assert(gameSource.includes('loadLocaleCavernDefinition?.(mapId)') && gameSource.includes("loadSource = 'locale-cavern'"), 'building loader must prefer cave-interior locales');
assert(gameSource.includes('(!x.requiresKeyItem || !!window.KeyItemSystem?.has?.(x.requiresKeyItem))'), 'key-gated cave connectors must be mechanically inaccessible without their key');
assert(gameSource.includes('for (const door of (mapData.keyGatedDoors || []))'), 'key-gated cavern connectors must instantiate their authored door furniture in the live cave scene');
assert(gameSource.includes('window.AuthoredFurniture.buildGroup(doorData, 0x8b6540)'), 'key-gated cavern doors must render through the authored furniture asset');
assert(gameSource.includes("group.name = 'key_gated_cavern_door_'"), 'spawned cavern door furniture must carry a stable runtime identity');
assert(gameSource.includes("window.addEventListener('hobunji:key-item-granted'"), 'already-loaded secret cave doors must react immediately when the world key is granted');
assert(gameSource.includes('record.group.visible = true'), 'granting the matching key must reveal the existing door without requiring a cave reload');
assert(gameSource.includes("window.EntryTunnelDoorFurniture.attach("), 'ordinary keyed cave doors must reuse the canonical authored-door placement runtime');
assert(gameSource.includes("({ north: 'south', south: 'north', east: 'west', west: 'east' })[side]"), 'keyed cavern doors must invert connector-outward side to an inward-facing furniture side');
assert(gameSource.includes("bScene, doorCol, doorRow, inwardDoorSide"), 'canonical keyed cavern door attachment must receive the inward-facing side');
assert(gameSource.includes("group.position.set(doorCol + 0.5, doorSurfaceY, doorRow + 0.5)"), 'keyed cave furniture fallback must stay centered on the walkable connector tile instead of being buried at the carved boundary');
assert(gameSource.includes("({ south: 0, west: 90, north: 180, east: 270 })[inwardDoorSide]"), 'keyed cave door fallback must use the established authored-door convention after inward-side inversion');
assert(!gameSource.includes("if (side === 'north') z = Number(door.row) + 0.03"), 'keyed cave doors must not be pushed into the north wall shell');
assert(gameSource.includes("targetSpotId: exit.targetSpotId || ''") && gameSource.includes("_pendingEntrySpotId"), 'cave-to-cave travel must preserve named connector destinations across async generation');
assert(gameSource.includes('entranceLightTileSet'), 'secret exits must not affect the primary cave-mouth daylight');
assert(generatorSource.includes('function sampleMeshSurfaceAt(') && generatorSource.includes('floorSurfaceByTile: floorSurface.byTile'), 'cavern generation must sample the rendered shell and export per-tile ground Y');
assert(interiorBuilderSource.includes('function buildCavernFloorMesh(') && interiorBuilderSource.includes('cavernWalkableFloor'), 'caverns must render an explicit merged textured walkable floor');
assert(interiorBuilderSource.includes("root.HobunjiSurfaceStretchUV") && interiorBuilderSource.includes("interior-cavern-floor:current-surface"), 'all mine/den/cavern walkable floors must use the current connected-surface mapper instead of leaving world-tiled UVs');
assert(interiorBuilderSource.includes("map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping") && interiorBuilderSource.includes("map.repeat?.set?.(1, 1)"), 'mapped cavern floors must consume one full PNG domain instead of retaining RepeatWrapping/textureRepeat tiling');
assert(interiorBuilderSource.includes("terrainJigsawIgnore: true") && interiorBuilderSource.includes("naturalSurfaceUvOwner: 'HobunjiSurfaceStretchUV'"), 'mapped cavern floors must remain owned by the current mapper and stay out of Terrain Jigsaw');
assert(interiorBuilderSource.includes("farmCliffParity") && interiorBuilderSource.includes("natural.naturalizeMesh(mesh, 'rocks', 'planar-stretch')"), 'Banubu/Color Pools floors must additionally use the farm-cliff unlit rock material path');
assert(gameSource.includes("surfaceMaterial: mapData.mesh?.surfaceMaterial || ''"), 'runtime must pass each cavern shell surface preset into the explicit floor overlay');
assert(gameSource.includes('const exactSurfaceY = Number(tile?.surfaceY)') && gameSource.includes('bGrid[r][c].surfaceY = Number.isFinite(sampledSurfaceY)') && gameSource.includes('Number.isFinite(fallbackSurfaceY) ? fallbackSurfaceY : 0'), 'player tile grounding must preserve exact cavern floor samples while pinning ordinary interior floors to Y=0 before collider mutation');
assert.match(gameSource, /function cardTerrainYAt\(area,x,z\)[\s\S]{0,300}_isZoneArea\(area\)\)return surfaceYAtWorld\(area,x,z\)[\s\S]{0,300}tileSurfaceYInArea\(tile,area\)/, 'NPC building grounding must share the exact tier/ramp floor resolver with the player, before optional town subtle and walkable supports');
assert(!gameSource.includes('_isBuildingArea(area) ? 0 : npcSurfaceY(area, spawnPos.c, spawnPos.r)'), 'NPC building transfers must never force Y=0');
assert(gameSource.includes('InteriorSceneBuilder.buildCavernFloorMesh?.('), 'game cavern scenes must add the explicit textured walkable floor mesh');
assert(gameSource.includes('mapData.denMotherKind || mapData.cavernCreatureKind'), 'authored caverns must select texture family from their authored creature habitat');
assert(editorSource.includes('value="cave_interior"') && editorSource.includes('cavernSeed') && editorSource.includes('raw.cavern'), 'Locale Editor must author and preserve cave-interior generator metadata');
assert(editorSource.includes('cinematicCameras: Array.isArray(raw.cinematicCameras)') && editorSource.includes('cinematicCameras: Array.isArray(m.cinematicCameras)'), 'Locale Editor must preserve authored cinematic camera records through load/export');
assert.strictEqual(fs.existsSync(path.join(root, 'docs/config/maps/map_i_color_pools.json')), false, 'Color Pools must not retain a competing static rectangular map definition');

// Exercise real triangle sampling, including sub-tile tessellation and missing coverage.
const samplingLocale = { ...banubu, tiles: { '0,0': {}, '1,0': {}, '2,0': {} } }; // Tiny footprint isolates sample and fallback behavior.
const samplingMesh = { positions: [], indices: [] }; // Fixture contains a small flat floor and a steep wall below it.
function addSampleTriangle(vertices) {
  const offset = samplingMesh.positions.length / 3; // Vertex offset for this independently authored triangle.
  samplingMesh.positions.push(...vertices.flat());
  samplingMesh.indices.push(offset, offset + 1, offset + 2);
}
addSampleTriangle([[0.4, 2, 0.4], [0.5, 2, 0.7], [0.6, 2, 0.4]]);
addSampleTriangle([[0.4, 1, 0.4], [0.6, 1, 0.4], [0.5, 1, 0.7]]); // Downward-facing underside must not be chosen as the standable floor.
addSampleTriangle([[0, -10, 0], [1, 10, 0], [0.5, -10, 1]]);
addSampleTriangle([[1, 3, 0], [1.5, 3, 1], [2, 3, 0]]);
context.CavernSculptor.carveFootprintCavern = () => ({ mesh: samplingMesh });
const sampled = context.CavernGenerator.synthesizeLocaleCavernMapData(samplingLocale); // Real synthesis must preserve tiny floor faces and reject steep walls.
assert.strictEqual(sampled.floorSurfaceByTile['0,0'], 2, 'small horizontal triangles are valid regardless of projected area');
assert.strictEqual(sampled.floorSurfaceByTile['1,0'], 3, 'independent floor heights remain intact');
assert.strictEqual(sampled.floorSurfaceByTile['2,0'], 3, 'uncovered tiles use the valid-sample median');

// Count mesh reads instead of timing a machine-dependent benchmark.
let meshReads = 0; // Sampling should read each triangle only during index construction.
samplingMesh.positions = new Proxy(samplingMesh.positions, { get(target, key) {
  if (/^\d+$/.test(String(key))) meshReads++;
  return Reflect.get(target, key);
} });
context.CavernGenerator.synthesizeLocaleCavernMapData(banubu);
assert(meshReads <= samplingMesh.indices.length * 3, 'sampling must not reread every triangle for every tile');


{
  const cameraContext = { console, performance: { now: () => 100 }, window: null };
  cameraContext.window = cameraContext;
  vm.createContext(cameraContext);
  vm.runInContext(cinematicCameraSource, cameraContext, { filename: 'cinematic-camera-runtime.js' });
  const walker = { rec: { id: 'banubu' }, root: { position: { x: 6.5, y: 0, z: 5.5 } } };
  cameraContext.CinematicCameraRuntime.init({
    getCurrentArea: () => 'map_i_den_banubu',
    getNpcWalker: () => walker,
    getNpcFacePosition: () => ({ x: 6.5, y: 4.25, z: 5.5 }),
    getCompanionObjects: () => [],
    getPlayer: () => ({}),
  });
  cameraContext.CinematicCameraRuntime.registerArea('map_i_den_banubu', [{
    id: 'test_face',
    position: { x: 7.2, y: 0, z: 9.4 },
    target: { x: 0.25, y: 0.5, z: -0.25 },
    dialogueNpcId: 'banubu',
    targetNpcId: 'banubu',
  }, {
    id: 'test_root',
    position: { x: 6.9, y: 0.12, z: 7.3 },
    target: { x: 0, y: 0, z: 0 },
    targetNpcId: 'banubu',
    targetNpcPoint: 'root',
  }]);
  cameraContext.CinematicCameraRuntime.beginDialogue({ areaId: 'map_i_den_banubu', npcId: 'banubu', walker });
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(cameraContext.CinematicCameraRuntime.resolvedTarget())),
    { x: 6.75, y: 4.75, z: 5.25 },
    'world-space cinematic target resolves live face offsets instead of a screen-space portrait center'
  );
  assert.strictEqual(cameraContext.CinematicCameraRuntime.activeCamera().position.y, 0, 'authored camera runtime must preserve exact world Y=0');
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(cameraContext.CinematicCameraRuntime.resolvedTargetForCamera('map_i_den_banubu', 'test_face'))),
    { x: 6.75, y: 4.75, z: 5.25 },
    'Map Edit target inspection uses the same NPC-face-relative resolution as active playback'
  );
  cameraContext.CinematicCameraRuntime.updateCameraTransform('map_i_den_banubu', 'test_face', {
    position: { x: 8, y: 0.25, z: 9 },
    target: { x: 0.5, y: 0.25, z: -0.5 },
  });
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(cameraContext.CinematicCameraRuntime.activeCamera().position)),
    { x: 8, y: 0.25, z: 9 },
    'live authoring updates the exact camera record already consumed by dialogue playback'
  );
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(cameraContext.CinematicCameraRuntime.resolvedTarget())),
    { x: 7, y: 4.5, z: 5 },
    'editing a face-relative target immediately changes the active world-space aim point'
  );
  cameraContext.CinematicCameraRuntime.activate('map_i_den_banubu', 'test_root', { targetWalker: walker });
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(cameraContext.CinematicCameraRuntime.resolvedTarget())),
    { x: 6.5, y: 0, z: 5.5 },
    'root-targeted cinematic cameras follow the live NPC root shared by attached presentation emitters'
  );
  assert.strictEqual(cameraContext.CinematicCameraRuntime.debugSnapshot().targetNpcPoint, 'root', 'camera diagnostics expose whether the active NPC anchor is face or root');
}

console.log('Locale-authored cavern footprint, fixed-seed synthesis, keyed connector, and editor integration checks passed');
