#!/usr/bin/env node
'use strict';
const fs = require('fs');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const read = path => fs.readFileSync(path, 'utf8');
const volume = read('docs/js/nearby-volume-collision.js');
const game = read('docs/game.js');
const ranged = read('docs/js/combat/ranged-weapons.js');
const bandits = read('docs/js/bandit-camps.js');
const popup = read('docs/js/world-popup-text.js');
const foliage = read('docs/js/foliage-generator.js');
const index = require('./classic-script-group-index.js').expandClassicScriptGroups();
const probe = read('docs/js/pixel-probe.js');

const scene = { children: [] }; // Minimal scene metadata exercises cover with no renderer or mesh.
const area = 'map_cover_test'; // Shared area for semantic and explicitly declared cover.
const player = { x: 0, y: 0 }; // Shared ranged hitbox input.
const part = { kind: 'box', transform: { y: 0.25, sx: 0.4, sy: 0.5, sz: 0.4 } }; // Local top is 0.5 before placement scale.
const browser = {
  ProceduralFurniture: { CATALOG: { bench: [part] } },
  RangedWeapons: { actorHitbox(actor) {
    assert.equal(actor, player);
    return { box: { max: { y: 3.5 } } };
  } },
};
const context = vm.createContext({ window: browser, performance, Map }); // Match browser Map identity for authored part metadata.
for (const file of ['world-collision.js', 'nearby-volume-collision.js']) {
  vm.runInContext(read('docs/js/' + file), context, { filename: file });
}
let combat = false; // Projectile cover activates in combat, while sight remains available outside it.
const cover = browser.NearbyVolumeCollision; // Exercise the public query and diagnostic APIs.
cover.init({ getActiveScene: () => scene, getCurrentArea: () => area, isCombatActive: () => combat, player, worldSurfaceY: () => 2 });
function addProp(name, x, userData = {}) {
  const node = { name, visible: true, parent: scene, position: { x, y: 2, z: 1 }, scale: { x: 1, y: 2, z: 1 }, userData }; // Elevated and scaled to exercise world bounds.
  scene.children.push(node);
  return node;
}
const authored = addProp('authored bench', 1, { authoredFurnitureKey: 'bench', partById: new Map([['seat', part]]) }); // Runtime furniture uses its live authored part metadata.
const procedural = addProp('procedural_furniture_bench', 3); // Procedural furniture uses the catalog for the same dimensions.
addProp('remote trunk', 101, { projectileCoverUsesTile: true }); // A remote candidate must stay out of short-query broad phase.
const start = { x: 0, y: 2.85, z: 1 }; // Between the unscaled and scaled tops of the bench.
const end = { x: 4, y: start.y, z: 1 }; // Crosses both benches and stops far short of the trunk.
assert.equal(cover.segmentHit(start, end), null, 'no projectile cover outside combat');
assert.equal(cover.segmentSightHit(start, end).object, authored, 'sight still finds scaled authored cover');
combat = true;
assert.equal(cover.segmentSightHit(start, end, 0, authored).object, procedural, 'ignoring one owner still hits the next prop');
const report = cover.debugSnapshot(); // The mobile report reflects the live spatial query and ranged hitbox.
assert.equal(report.algorithm, 'semantic-height');
assert.equal(report.candidates, 3);
assert.equal(report.lastSegmentCandidateCount, 2);
assert.equal(report.lastBlock.object, 'bench');
assert.equal(report.lastBlock.source, 'procedural-recipe');
assert.equal(report.lastBlock.headClearanceWorld, 1.5);
assert.equal(cover.segmentHit({ ...start, y: 3.2 }, { ...end, y: 3.2 }), null, 'shots over the scaled top are clear');
assert.equal(cover.segmentHit({ x: 100, y: 20, z: 1 }, { x: 102, y: 20, z: 1 }).kind, 'tree', 'solid tree tile keeps its tall cover');

const bounds = { minX: 0.9, maxX: 1.1, minY: 2, maxY: 2.5, minZ: 0.8, maxZ: 1.2 }; // Declared geometry is shorter than the old authored envelope.
const impactDescriptor = { kind: 'wood', label: 'managed bench' }; // Exact registered impact metadata.
const registration = browser.WorldCollision.registerPhysicalProp({ area, id: 'managed-bench', owner: authored, bounds, managedCover: true, impactDescriptor }); // Claims the whole prop for the physical collider owner.
assert.equal(cover.segmentHit(start, end).object, procedural, 'managed props never fall back to their larger scene envelope');
const lowerStart = { ...start, y: 2.3 }, lowerEnd = { ...end, y: 2.3 }; // Passes through the registered height.
assert.equal(cover.segmentHit(lowerStart, lowerEnd).key, 'managed-bench');
assert.equal(cover.segmentHit(lowerStart, lowerEnd).impactDescriptor, impactDescriptor, 'the winning cover carries its actual impact descriptor');
assert.equal(cover.segmentHit(start, end).impactDescriptor, undefined, 'nearby unrelated cover does not borrow the descriptor');
assert(registration.dispose());
assert.equal(cover.segmentHit(lowerStart, lowerEnd).object, procedural, 'disposal leaves the stale authored envelope suppressed');

assert.equal(cover.setOptions({ textureAlpha: true }).textureAlpha, false, 'semantic cover does not enable legacy alpha sampling');
for (const option of ['enabled', 'projectiles']) {
  cover.setOptions({ [option]: false });
  assert.equal(cover.segmentHit(start, end), null, `${option} disables projectile cover`);
  assert.equal(cover.segmentSightHit(start, end).object, procedural, `${option} does not disable NPC sight`);
  cover.setOptions({ [option]: true });
}

// Exercise the real arena recipe through the authored-parts cover path, not explicit test-only heights.
{
  const recipe = JSON.parse(read('docs/config/furniture-authored/festivalDuelArena.json'));
  const map = JSON.parse(read('docs/config/maps/hobunji_hollow_town.map.json'));
  const placement = map.layouts.find(l => l.id === 'festival_hachutukara').decor.find(p => p.key === recipe.key);
  const arena = addProp('authored arena', 20, {
    authoredFurnitureKey: recipe.key,
    partById: new Map(recipe.parts.map(part => [part.id, part])),
    townFestivalDeckId: 'festival-deck:town:' + placement.id,
  }); // Same root metadata that the town placement and authored upgrade use.
  cover.invalidate();
  const acrossStart = { x: 14, y: 2.5, z: 1 }, acrossEnd = { x: 26, y: 2.5, z: 1 };
  assert.equal(cover.segmentSightHit(acrossStart, acrossEnd)?.object, arena, 'arena sight envelope still exists');
  assert.equal(cover.segmentHit(acrossStart, acrossEnd)?.object, arena, 'arena projectile envelope still exists');
  assert.equal(cover.movementCoverNear(20, 1).length, 0, 'arena envelope cannot supply a phantom floor');
  assert(cover.movementCoverNear(3, 1).some(candidate => candidate.node === procedural),
    'ordinary unmarked furniture remains jumpable cover');
  // Positive control: the same cached arena candidate becomes movement cover if the deck marker is absent.
  const marker = arena.userData.townFestivalDeckId;
  delete arena.userData.townFestivalDeckId;
  const unmarked = cover.movementCoverNear(20, 1).find(candidate => candidate.node === arena);
  assert(unmarked && unmarked.topY > 2.5, 'without the marker the authored rails really produce an elevated aggregate');
  arena.userData.townFestivalDeckId = marker;
  assert.equal(cover.movementCoverNear(20, 1).length, 0, 'the same live candidate respects the restored marker without rebuilding');
  arena.parent = null;
  scene.children.pop();
  cover.invalidate();
}

// The Gorkunash bandstand/dancefloor recipes reduce to one aggregate circle
// each (stage top is its back rail, dancefloor radius reaches past the buffet).
// With the town deck marker they must not become movement cover or phantom
// support, while their sight/projectile envelope stays intact.
{
  const map = JSON.parse(read('docs/config/maps/hobunji_hollow_town.map.json'));
  const decor = map.layouts.find(l => l.id === 'festival_gorkunash').decor;
  for (const [key, x, minRadius] of [['festivalStage', 20, 2.7], ['festivalDanceFloor', 32, 4.3]]) {
    const recipe = JSON.parse(read(`docs/config/furniture-authored/${key}.json`));
    const placement = decor.find(p => p.key === key);
    const root = addProp('authored ' + key, x, {
      authoredFurnitureKey: key,
      partById: new Map(recipe.parts.map(part => [part.id, part])),
      townFestivalDeckId: 'festival-deck:town:' + placement.id,
    }); // Marker the town placement assigns to walkable festival decks.
    cover.invalidate();
    assert.equal(cover.movementCoverNear(x, 1).filter(c => c.node === root).length, 0,
      `${key} aggregate circle cannot block movement or supply phantom support`);
    assert.equal(cover.segmentSightHit({ x: x - 6, y: 2.1, z: 1 }, { x: x + 6, y: 2.1, z: 1 })?.object, root,
      `${key} sight envelope still exists`);
    const marker = root.userData.townFestivalDeckId;
    delete root.userData.townFestivalDeckId;
    const unmarked = cover.movementCoverNear(x, 1).find(c => c.node === root);
    assert(unmarked && unmarked.radius > minRadius,
      `without the marker ${key} really produces the oversized aggregate circle`);
    root.userData.townFestivalDeckId = marker;
    root.parent = null;
    scene.children.pop();
    cover.invalidate();
  }
}

assert(!volume.includes('new deps.THREE.Raycaster'), 'cover creates no raycaster');
assert(!volume.includes('intersectObjects'), 'cover performs no mesh ray intersection');
assert(!volume.includes('textureAlphaAt'), 'cover performs no texture alpha sampling');
assert(!volume.includes('.geometry'), 'cover never inspects render geometry');
assert(!volume.includes('boundingSphere'), 'cover never calculates mesh bounds');
assert(!volume.includes('boundingBox'), 'cover never calculates mesh bounds');
assert(!volume.includes('canPlayerOccupy'), 'rendered cover exposes no player-movement API');

assert(!game.includes('NearbyVolumeCollision?.canPlayerOccupy'), 'player movement no longer calls rendered collision');
assert(game.includes('tryPlayerTileSidestep'), 'blocked tile movement can sidestep around obstacles');
assert(game.includes('vegGroup.userData.projectileCoverUsesTile = true'), 'native tree trunks use their centered solid tile for projectile cover');
assert(game.includes('const sideOrder = [_playerTileSidestepSide, -_playerTileSidestepSide]'), 'sidestep direction remains stable across frames');
const reposition = read('docs/js/enemy-collision-reposition.js');
assert(reposition.includes('function tryEnemyCollisionReposition'), 'pinned combat enemies have a dedicated local collision-reposition helper');
assert(game.includes('window.EnemyCollisionReposition.init({ creatureCanEnterTile })'), 'game.js wires the extracted collision-reposition helper to its passability test');
assert(reposition.includes("(c.state !== 'chase' && c.state !== 'patrol-chase')"), 'collision repositioning stays scoped to active enemy pursuit rather than passive creature travel');
assert(reposition.includes("mode: 'sidestep'") && reposition.includes("mode: 'backoff'"), 'enemy collision recovery tries a lateral escape before a backoff escape');
assert(game.includes('remainingStep = Math.max(0, step - moved)'), 'collision repositioning cannot add a second full movement step after partial wall sliding');
assert(reposition.includes('c._collisionRepositionDebug = {'), 'collision escape attempts expose per-enemy mobile-readable debug state');
assert(foliage.includes('amp * originBlend'), 'procedural trunk/spine bases stay centered on their authored tile origin');
assert(!volume.includes('moveCreatureToward'), 'AI movement is not routed through cover collision');

assert(ranged.includes('nearestHostileHit(start, end, projectileRadius, p.areaId, p.owner, candidates)'), 'enemy projectiles test allied hostile bodies before reaching the player');
assert(ranged.includes('friendlyFireHits++'), 'allied enemy impacts are counted as friendly fire');
assert(ranged.includes('friendlyFire: true'), 'friendly-fire creature damage is explicitly tagged');
assert(ranged.includes("lastEvent = `friendly-fire:"), 'mobile ranged diagnostics identify friendly-fire impacts');
assert(ranged.includes('banditLosStatus(c, targetPlayer, def)'), 'loaded ranged AI checks LOS before firing');
assert(/repositionBanditForLos\(c, targetPlayer, def, dt, los\b/.test(ranged), 'blocked loaded ranged AI strafes for LOS');
assert(ranged.indexOf('if (!isLoaded(itemKey, c))') < ranged.indexOf('banditLosStatus(c, targetPlayer, def);'), 'LOS seeking only occurs after the weapon is loaded');
assert(ranged.includes('BANDIT_LOS_CACHE_MS = 80'), 'bandit LOS work is throttled per actor');
assert(ranged.includes('ACTOR_HITBOX_CACHE_MS = 16'), 'actor hitbox work is shared within a rendered frame');
assert(ranged.includes('WOULD_HIT_CACHE_MS = 50'), 'HUD hit prediction is throttled to 20 Hz');
assert(ranged.includes('coverHit.t <= nearest.interval.enter'), 'semantic cover wins only when it is in front of the nearest actor');
assert(ranged.includes('updateBanditAimLabel'), 'aiming updates the bandit identity label');
// Execute the shipping aim-label function for ordinary, tribal, Fey and tutorial targets.
{
  const start=ranged.indexOf('  function updateBanditAimLabel()');
  const end=ranged.indexOf('  function update(dt)',start);
  assert(start>=0&&end>start,'aim label implementation is available');
  let label='',candidate=null,aiming=true,now=0; // Advance past the production 80 ms decision throttle between cases.
  const world={BanditCombat:{RANK_LABEL:{grunt:'Bandit',lieutenant:'Bandit Lieutenant',captain:'Bandit Captain'}},
    WorldPopupText:{setAimLabel(_group,text){label=text;},clearAimLabel(){label='';}}};
  const update=vm.runInNewContext(ranged.slice(start,end)+'\nupdateBanditAimLabel;',{
    deps:{isWeaponAiming:()=>aiming},focusedHostile:()=>({candidate:{data:candidate}}),window:world,performance:{now:()=>now+=100}});
  function check(actor,expected){
    candidate={isBandit:true,avatarRef:{group:{}},...actor};
    update();assert.equal(label,expected);
  }
  check({name:'Named Bandit',banditRank:'captain'},'Named Bandit · Bandit Captain');
  check({name:'Oddclaw',combatRoleLabel:'Sparring Partner'},'Oddclaw - Sparring Partner');
  for(const [rank,name] of [['grunt','Rootledoot'],['lieutenant','Mighty Rootledoot'],['captain','Grand Rootledoot']]){
    check({name,def:{label:name},rootledoot:true,banditRank:rank},name);
  }
  check({name:'Porakaneki Hunter',banditRank:'grunt',isTribeHunter:true},'Porakaneki Hunter');
  check({name:'Omgurku Avenger',banditRank:'grunt',isTribeHunter:true},'Omgurku Avenger');
  check({name:'Legacy Hunter',banditRank:'grunt',isPorakanekiHunter:true},'Legacy Hunter');
  check({name:'Barbarian',banditRank:'grunt',isBarbarian:true},'Barbarian');
  aiming=false;update();assert.equal(label,'');
}

assert(bandits.includes('_applyBanditTentGridCollision'), 'standing tents stamp a cheap runtime collision footprint');
assert(bandits.includes('tile._banditTentCollisionId = obj.id'), 'tent collision stamps non-rendering tile metadata');
assert(!bandits.includes('tile.type = deps.TileType.ROCK'), 'tent collision never turns its footprint into visible rocks');
assert(game.includes('if (tile._banditTentCollisionId) return null;'), 'normal tile movement honors the tent collision marker');
assert(bandits.includes('_restoreBanditTentGridCollision'), 'burned/re-rolled tents restore their original grid tiles');
assert(/projectileCoverHeightTiles = \d+(\.\d+)?;/.test(bandits), 'tent supplies semantic height metadata for projectile cover');
assert(/projectileCoverRadiusTiles = \d+(\.\d+)?;/.test(bandits), 'tent supplies semantic footprint metadata for projectile cover');
assert(bandits.includes('window.NearbyVolumeCollision?.invalidate?.()'), 'tent add/remove invalidates the semantic cover index');

assert(popup.includes('setAimLabel, clearAimLabel'), 'world popup runtime exposes persistent aimed labels');
assert(index.indexOf('nearby-volume-collision.js') < index.indexOf('ranged-weapons.js'), 'cover runtime loads before ranged weapons');
assert(index.includes('settingVolumeCollisionMaster'), 'settings retain the master cover toggle');
assert(index.includes('settingVolumeCollisionProjectiles'), 'settings retain the projectile cover toggle');
assert(!index.includes('settingVolumeCollisionMovement'), 'removed movement collision cannot be re-enabled in settings');
assert(!index.includes('settingVolumeCollisionTrees'), 'removed out-of-combat tree mesh collision cannot be re-enabled');
assert(probe.includes('Nearby cover: enabled='), 'pixel probe reports cover diagnostics');

for (const [name, source] of [
  ['volume', volume], ['game', game], ['ranged', ranged], ['bandits', bandits],
  ['popup', popup], ['foliage', foliage], ['probe', probe],
]) {
  assert.doesNotThrow(() => new Function(source), name + ' parses');
}
console.log('height-only cover/tent collision/friendly-fire/LOS/performance contracts passed');

{
  const world = {};
  let probes = 0; // Recovery only probes plausible terrain and accepts a legal destination.
  vm.runInNewContext(read('docs/js/enemy-collision-reposition.js'), {window:world,performance:{now:()=>1000}});
  const recovery=world.EnemyCollisionReposition;
  const terrain=Array.from({length:7},()=>Array.from({length:7},()=>({incline:true,elevTier:0})));
  terrain[3][2]={elevTier:0};terrain[3][4]={elevTier:1};
  const actor={x:35,y:35,def:{},state:'chase'};
  recovery.init({creatureCanEnterTile(def,x,y,fromX,fromY,c){probes++;assert.equal(c,actor);return x===25||x===45;}});
  assert.equal(recovery.recoverEmbedded(actor,10,terrain),true);
  assert.equal(actor.x,25,'recovery prefers a legal lower-tier landing rather than teleporting onto the plateau');
  assert.equal(actor.y,35);
  const priorProbes=probes;
  assert.equal(recovery.recoverEmbedded(actor,10,terrain),false);
  assert.equal(probes,priorProbes,'failed/repeated recovery searches are throttled');
  const legal={x:25,y:35,def:{}};
  assert.equal(recovery.recoverEmbedded(legal,10,terrain),false,'an ordinary standable tile must never teleport');
  assert.equal(probes,priorProbes);
  assert.equal(recovery.recoverEmbedded(null,10,terrain),false);
  assert.equal(recovery.recoverEmbedded(actor,0,terrain),false);
}
