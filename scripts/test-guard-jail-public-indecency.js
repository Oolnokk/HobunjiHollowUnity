// Regression for the reusable guard and custody services (no renderer required).
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = p => fs.readFileSync(p, 'utf8');
(async () => {
  let hour = 100, now = 0, area = 'town', point = { x: 8, z: 1 }, visible = true;
  let saves = 0, arrests = 0, dialogue = 0, placed = 0, eligible = true, canArrest = true, targetProvider;
  let blackedOut = false, sightChecks = 0; // Track incapacitation and avoid unnecessary geometric queries.
  const window = {
    HobunjiDrunkGameplayBridge: { isNpcBlackedOut: id => id === 'other-guard' && blackedOut },
    NpcScheduling: { registerTargetOverride: (_, p) => { targetProvider = p; }, invalidateTargetDecisions() {} },
    NpcPathfinding: { isNpcTileWalkable: () => true },
    CharacterActionLocks: { acquire: () => ({ release() {} }) }
  };
  const context = vm.createContext({ window, performance: { now: () => now }, console });
  for (const f of ['jail-system','guard-system','public-indecency']) vm.runInContext(read('docs/js/' + f + '.js'), context);
  const J = window.JailSystem, G = window.GuardSystem, P = window.PublicIndecency;
  const west = { mapId: 'jail', col: 2, row: 2, gateCol: 2, gateRow: 4, bounds: { minX: 1, maxX: 4, minZ: 1, maxZ: 4 }, bedIds: ['roll'] };
  assert.equal(J.registerFacility('invalid', {}), false);
  assert.equal(J.registerFacility('west', west), true);
  assert.equal(J.isBed('jail', 'roll'), true);
  assert.equal(J.isBed('jail', 'other'), false);
  J.init({ hour: () => hour, save: () => { saves++; return true; }, toast() {}, prepareCell: async () => true, enterCell: async (_, valid) => { assert(valid()); placed++; return true; }, canPlace: () => true });
  assert.equal(await J.prepare('west'), true);
  assert.equal(P.isUnclothed({ clothing: {} }), true);
  for (const slot of ['hat','hood','mask','pauldron','torso','overwear','pants']) assert.equal(P.isUnclothed({ clothing: { [slot]: { cosmeticId: 'item' } } }), false, slot);
  assert.equal(P.isUnclothed({ clothing: { hat: { cosmeticId:'item', archived:true } } }), true);
  assert.equal(P.isUnclothed(null), false);
  assert.equal(P.publicArea('town'), true);
  assert.equal(P.publicArea('map_i_inn'), true);
  assert.equal(P.publicArea('map_i_inn_F2_R3'), false);
  assert.equal(P.publicArea('map_i_carpenters_F2_dzibim'), false);
  assert.equal(P.publicArea('farm'), false);
  assert(P.LINES.includes('Dear Breath, <playerName> put something on! A shirt, a hat, anything!'));
  const guard = { rec: { id:'other-guard' }, area, root: { parent: {}, position: { x:0, z:1 } } };
  G.init({ area: () => area, position: () => point, canArrest: () => canArrest, canWitness: () => { sightChecks++; return visible; }, catchDialogue: async (_, line) => { assert.equal(line,'Stop!'); dialogue++; return true; } });
  assert.equal(G.registerOffence('other-offence', { eligible: () => eligible, isGuard: w => w === guard, dialogue:'Stop!', onCapture: () => { arrests++; J.sentenceFor({ facilityId:'west', offenceId:'other-offence', hours:24 }); } }), true);
  point.x = 9; assert.equal(G.scan(now, area, [guard], point), false);
  point.x = 7; visible = false; assert.equal(G.scan(now, area, [guard], point), false);
  visible = true;
  blackedOut = true;
  const beforeBlackout = sightChecks; // A blacked-out guard never performs line of sight.
  assert.equal(G.scan(now, area, [guard], point), false);
  assert.equal(sightChecks, beforeBlackout);
  blackedOut = false;
  assert.equal(G.scan(now, area, [guard], point), true);
  assert.equal(dialogue, 0); assert.equal(targetProvider(guard.rec).run, true);
  assert.equal(targetProvider(guard.rec).c, 7); assert.equal(targetProvider({id:'different'}), null);
  visible = false; point.x = 10; now = 200; G.scan(now, area, [guard], point);
  assert.equal(targetProvider(guard.rec).c, 7, 'pursuit follows last seen location through occlusion, not the hidden player');
  now = 6000; assert.equal(G.scan(now, area, [guard], point), false); assert.equal(targetProvider(guard.rec), null);
  visible = true; point.x = 7; G.scan(now, area, [guard], point);
  eligible = false; assert.equal(G.scan(now+200, area, [guard], point), false);
  assert.equal(dialogue,0); eligible = true; G.scan(now+400, area,[guard],point);
  point.x = 1; blackedOut = true; G.scan(now+500,area,[guard],point); assert.equal(dialogue,0,'incapacitated pursuing guard cannot arrest'); blackedOut = false;
  canArrest = false; G.scan(now+600,area,[guard],point); assert.equal(dialogue,0);
  canArrest = true; G.scan(now+800,area,[guard],point); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.equal(dialogue,1); assert.equal(arrests,1); assert.equal(J.active(),true); assert.equal(J.locked('jail',2,4),true);
  assert.equal(J.locked('jail',3,4),false); assert.equal(J.locked('elsewhere',2,4),false);
  const pending = J.serialize(); assert.equal(pending.releaseHour,null);
  hour = 106; J.restore(pending); assert.equal(J.active(),true);
  assert.equal(await J.place({boot:true}),true); assert.equal(placed,1);
  assert.equal(J.serialize().releaseHour,130,'24 hours begin on arrival');
  J.restore(J.serialize()); hour = 129.99; assert.equal(J.active(),true);
  hour = 130; J.scan(now,'jail',{x:2.5,z:2.5}); assert.equal(J.active(),false); assert.equal(J.serialize(),null);
  assert.equal(J.locked('jail',2,4),false); assert(saves >= 3);
  let saveGear = null;
  J.init({ hour: () => hour, save: includeGear => { saveGear = includeGear; return false; } });
  assert.equal(J.sentenceFor({ facilityId:'west', offenceId:'other-offence', hours:24, includeGear:true }), false);
  assert.equal(saveGear,true); assert.equal(J.serialize(),null,'failed joint save cannot leave an active sentence');
  let captureValid, completeDialogue, owner = 'world-a';
  G.reset();
  G.init({ area: () => area, position: () => point, owner: () => owner, canArrest: () => true, canWitness: () => true, catchDialogue: (_, __, valid) => { captureValid = valid; return new Promise(resolve => { completeDialogue = resolve; }); } });
  point.x = 1; G.scan(now+1000, area, [guard], point);
  assert.equal(captureValid(),true); owner = 'world-b'; assert.equal(captureValid(),false);
  completeDialogue(true); await Promise.resolve(); await Promise.resolve();
  assert.equal(arrests,1,'stale dialogue must not capture another world member');
  const map = JSON.parse(read('docs/config/maps/map_i_watchhouse.json'));
  assert(map.jailDoorTiles.some(t => t[0] === 7 && t[1] === 6));
  assert(map.furniture.some(f => f.id === 'f_watch_cell_a_roll' && f.itemKey === 'bedrollFurniture'));
  console.log('Guard, clothing eligibility and jail lifecycle passed');
})().catch(e => { console.error(e); process.exitCode=1; });
