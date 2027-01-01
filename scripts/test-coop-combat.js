'use strict';
// What fights leave behind, in two co-op windows (js/combat/coop-combat.js): traps, barricades, ground fire, flasks and
// blasts stand in both, and act once: on creatures from the window that runs them, on each player in their own.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = f => fs.readFileSync(path.join(__dirname, '../docs', f), 'utf8');
const TILE = 64, AREA = 'map_x';
let nowMs = 0;
const windows = [];

function makeWindow(id, rank) {
  const w = vm.createContext({ console, URL, performance: { now: () => nowMs }, CustomEvent: class { constructor(type, o) { Object.assign(this, { type }, o); } }, addEventListener() {}, localStorage: { getItem: () => null, setItem() {} } });
  w.window = w;
  w.document = { dispatchEvent() {}, addEventListener() {}, querySelector: () => null, getElementById: () => null, createElement: () => ({ dataset: {} }), head: { appendChild() {} } };
  for (const f of ['vendor/three/three.global.min.js', 'js/world-collision.js', 'js/world-events.js', 'js/jury-rigged-walls.js', 'js/combat/battle-barricades.js', 'js/combat/battle-tactics.js', 'js/persistent-ground-fire.js', 'js/alchemy-flasks.js', 'js/combat/coop-combat.js']) vm.runInContext(read(f), w, { filename: f });
  const T = w.THREE, scene = new T.Scene(), player = { x: 10.5 * TILE, y: 10.5 * TILE, angle: 0, health: 100, name: id };
  const t = { id, w, deps: null, scene, player, area: AREA, outbox: [], burns: [], splashes: [], hostiles: [], remote: { x: 0, y: 0, health: 100, coopOwner: 'x' } };
  w.HobunjiPorchSurfaceMaterial = { materialForTag: () => new T.MeshBasicMaterial() };
  w.FurniturePuzzleRuntime = { applyMechanism() {} };
  w.AuthoredFurniture = { load: async () => null, peek: () => ({}), buildGroup: () => { const g = new T.Group(); g.name = 'trap'; return g; } };
  w.ActorRegistry = { getLocalPlayer: () => player, isPlayer: a => a === player || a === t.remote, getPlayers: () => [player, t.remote] };
  w.ResourceSystem = { addAffliction: (actor, kind, amount) => { t.burns.push([actor, kind, amount]); return amount; }, AFFLICTIONS: {} };
  w.CoopCreatures = { refOf: c => c.num || null, copyOf: (author, n) => t.hostiles.find(c => c.coopCopy && c.n === n) || null };
  w.AlchemySystem = { DEFAULT_SPLASH_RADIUS_TILES: 1.5, RECIPE_DEFS: { frost: { id: 'frost', useMode: 'throw', application: 'affliction', afflictionId: 'x', splashRadius: 1.5 }, drink: { id: 'drink', useMode: 'drink' } }, ensureRecipeItemDef: k => 'flask_' + k,
    potencyMultiplier: tier => 1 + tier * 0.15, empowerFactor: () => 1, applyRecipeToEntity: (recipe, factor, actor) => { t.splashes.push([recipe, factor, actor]); return { ok: true }; } };
  w.RangedWeapons = { createThrownFlight: ({ origin, direction }) => ({ ...origin, vx: direction.x, vy: direction.y, vz: direction.z }), thrownLobDirection: () => ({ x: 2, y: 0, z: 0 }), predictThrownFlight: () => null,
    stepThrownFlight: (f, dt) => { f.x += f.vx * dt; return f.x >= 14 ? { kind: 'ground', point: { x: 14, y: 0, z: f.z } } : null; } };
  const deps = { THREE: T, TILE, getPlayer: () => player, getCurrentArea: () => t.area, getActiveScene: () => scene, getGearInventory: () => t, getGroundY: () => 0, getGroundYAtWorld: () => 0, getHostiles: () => t.hostiles, getPlayerHipHeight: () => 0.6,
    canPlaceBarricade: () => true, canPlaceTrap: () => true, movePlayerTo: (x, y) => { player.x = x; player.y = y; return true; }, canActivate: () => true, canStartTactic: () => true, inventory: {},
    getSplashEntities: (area, x, y, r) => [player, ...t.hostiles].filter(a => Math.hypot(a.x - x, a.y - y) <= r) };
  t.deps = deps;
  w.Combat = { deps: { ...deps, player }, meleeHit: (actor, _t, o) => Math.hypot(o.targetBox.min.x + 0.5 - actor.x / TILE, o.targetBox.min.z + 0.5 - actor.y / TILE) <= o.rangePx / TILE };
  w.BattleTactics.init(deps); w.AlchemyFlasks.init(deps);
  const link = { selfId: id, rank: () => rank, peers: () => windows.filter(o => o !== t).map(o => o.id), areaOf: other => windows.find(o => o.id === other).area, entityOf: () => t.remote,
    send: (body, target) => { for (const o of windows) if (o !== t && (!target || target === o.id)) t.outbox.push([o, JSON.parse(JSON.stringify(body))]); } };
  t.deliver = () => { for (const [o, m] of t.outbox.splice(0)) o.w.CoopCombat.receive(id, m); };
  t.tick = dt => { w.BattleTactics.tick(dt, t.area); w.AlchemyFlasks.update(dt); w.CoopCombat.frame(); };
  t.begin = () => w.CoopCombat.begin(link);
  return t;
}
const host = makeWindow('host', ''), guest = makeWindow('guest', 'guest');
windows.push(host, guest);
windows.forEach(t => t.begin());
const sync = () => { for (let i = 0; i < 4; i++) for (const t of windows) t.deliver(); assert.ok(windows.every(t => !t.outbox.length), 'nothing echoes back and forth'); };
const run = (s, step = 0.05) => { for (let at = 0; at < s - 1e-9; at += step) { nowMs += step * 1000; for (const t of windows) t.tick(step); sync(); } };
const walls = t => t.w.BattleBarricades.list(), traps = t => t.w.BattleTactics.liveTraps();
run(0.1);

// A barricade stands for both, is paid for by one, and counts everybody's hits.
assert.equal(guest.w.BattleBarricades.place(guest.player), true); sync();
assert.equal(walls(host).length, 1);
assert.deepEqual([walls(host)[0].col, walls(host)[0].dx, walls(host)[0].by], [11, 1, 'guest']);
assert.equal(host.w.WorldCollision.blocksBox(AREA, 11.5, 10.5, 0.2), true, 'solid in the other window too');
assert.equal(host.w.BattleBarricades.chargeStatus().charges, 6); assert.equal(host.w.BattleBarricades.chargeStatus().active, 0);
assert.equal(guest.w.BattleBarricades.chargeStatus().charges, 5);
const swing = (t, actor = t.player) => { nowMs += 500; return t.w.BattleBarricades.sweepMelee({ actor, rangePx: 1.6 * TILE, halfConeRad: 1 }); };
for (const t of [host, guest, host, guest]) { assert.equal(swing(t), true); sync(); }
assert.deepEqual([walls(host)[0].hits, walls(guest)[0].hits], [4, 4]);
swing(host); sync();
assert.deepEqual([walls(host).length, walls(guest).length], [0, 0], 'the fifth hit breaks it for both');
host.w.BattleBarricades.place(host.player); sync();
host.w.BattleBarricades.applyShared('lit', AREA, 11, 10); sync();
assert.ok(walls(guest)[0].burnLeft > 0, 'fire spreads to the other window’s copy');
run(5.2);
assert.deepEqual([walls(host).length, walls(guest).length], [0, 0]);

// A trap of the guest's catches the host's creature once, and its jaws shut for both.
const wolf = { num: 7, x: 30 * TILE, y: 10.5 * TILE, areaId: AREA, health: 50, def: {}, creatureKey: 'wolf' }, wolfCopy = { coopCopy: {}, coopOwner: 'host', n: 7, x: 30 * TILE, y: 10.5 * TILE, areaId: AREA, health: 50, def: {} };
host.hostiles.push(wolf); guest.hostiles.push(wolfCopy);
host.w.BattleTactics.mirrorTrap({ id: 'guest:900', by: 'guest', area: AREA, x: 20 * TILE, y: 10.5 * TILE, remaining: 20, shut: false });
guest.w.BattleTactics.mirrorTrap({ id: 'guest:900', by: 'x', area: AREA, x: 20 * TILE, y: 10.5 * TILE, remaining: 20, shut: false });
wolfCopy.x = 20 * TILE;
assert.equal(guest.w.BattleTactics.trapOwnsMovement(wolfCopy, AREA), false, 'a copy never springs a trap');
wolf.x = 20 * TILE;
assert.equal(host.w.BattleTactics.trapOwnsMovement(wolf, AREA), true); sync();
assert.equal(traps(host)[0].target, wolf); assert.equal(traps(guest)[0].shut, true);
run(1); assert.equal(wolf._battleTrapHeld, true);
run(1.2); assert.equal(wolf._battleTrapHeld, false); assert.deepEqual([traps(host).length, traps(guest).length], [0, 0]);

// Fire burns in both, and everyone just once.
for (const t of windows) { t.player.x = t.player.y = 10.5 * TILE; }
wolf.x = wolfCopy.x = 11.2 * TILE; wolf.y = wolfCopy.y = 10.5 * TILE;
guest.w.PersistentGroundFire.ignite({ area: AREA, x: 10.5, z: 10.5, y: 0, radius: 1.5, seconds: 1, burn: 2.5, source: 'fireFlask', killCreditAttacker: guest.player }); sync();
run(0.4);
assert.deepEqual(host.burns.map(b => b[0]), [host.player, wolf]); assert.deepEqual(guest.burns.map(b => b[0]), [guest.player], 'the copy is burned by its own window');
assert.equal(host.w.PersistentGroundFire.debugSnapshot().tileCount, guest.w.PersistentGroundFire.debugSnapshot().tileCount);
guest.w.PersistentGroundFire.extinguishTile({ area: AREA, x: 10, z: 10, y: 0 }); sync();
assert.equal(host.w.PersistentGroundFire.isBurningTile({ area: AREA, x: 10, z: 10, y: 0 }), false);
run(1.2); assert.equal(host.w.PersistentGroundFire.debugSnapshot().tileCount, 0);

// An enemy's flask flies in both windows and shatters where its own window says.
const bandit = { num: 9, x: 10.5 * TILE, y: 10.5 * TILE, areaId: AREA, health: 50 };
host.player.x = 20 * TILE; guest.player.x = 14.5 * TILE; wolf.x = wolfCopy.x = 40 * TILE;
assert.equal(host.w.AlchemyFlasks.throwFromEntity(bandit, 'frost', 2, 14 * TILE, 10.5 * TILE), true); sync();
assert.equal(guest.w.AlchemyFlasks.diagnostics().projectileCount, 1);
run(3);
assert.deepEqual([host.w.AlchemyFlasks.diagnostics().projectileCount, guest.w.AlchemyFlasks.diagnostics().projectileCount], [0, 0]);
assert.equal(host.splashes.length, 0);
assert.equal(guest.splashes.length, 1); assert.equal(guest.splashes[0][2], guest.player); assert.ok(Math.abs(guest.splashes[0][1] - 1.3) < 1e-9);

// Somebody who walks in finds what already stands and burns; who leaves does not take it along.
guest.area = 'farm'; run(0.2);
host.player.x = 10.5 * TILE; host.w.BattleBarricades.place(host.player); swing(host);
host.w.PersistentGroundFire.ignite({ area: AREA, x: 30.5, z: 30.5, y: 0, radius: 1.2, seconds: 20, burn: 5 }); sync();
assert.equal(walls(guest).length, 0);
guest.area = AREA; run(0.2);
assert.equal(walls(guest).length, 1); assert.equal(walls(guest)[0].hits, 1);
assert.equal(guest.w.PersistentGroundFire.debugSnapshot().tileCount, host.w.PersistentGroundFire.debugSnapshot().tileCount);

// Nonsense is refused.
for (const m of [{ k: 'c:wall', area: AREA, at: [1.5, 0, 1, 0] }, { k: 'c:flask', area: AREA, recipe: 'drink', id: 'a', o: [0, 0, 0], to: [0, 0, 0], s: 1, wait: 0, r: 1 }, { k: 'c:burst', area: AREA, recipe: 'constructor', p: [0, 0, 0], r: 1, f: 1 }, { k: 'c:none', area: AREA }, { k: 'constructor', area: AREA }]) guest.w.CoopCombat.receive('host', m);
assert.equal(walls(guest).length, 1); assert.equal(guest.w.AlchemyFlasks.diagnostics().projectileCount, 0);

// The guest's hook carries the host's creature: the host holds it still, puts it where it hangs, and has it back afterwards.
{
  const calls = [], beast = { num: 11, x: 12 * TILE, y: 12 * TILE, areaId: AREA, health: 50, def: {}, isBandit: true, isMinion: true }, copy = { coopCopy: { num: 11, author: 'host' }, coopOwner: 'host', n: 11, areaId: AREA };
  for (const t of windows) { t.w.CoopCreatures.ownOf = (author, n) => (t === host && n === 11 ? beast : null); t.w.BattleTactics.releaseHook = (why, c) => calls.push(['refused', why, c === copy]); }
  Object.assign(host.deps, { safeHookGround: (c, x) => x < 15 * TILE, captureHookTarget: (c, byOther) => { calls.push(['held', byOther]); return true; }, presentHookTarget: (c, p) => calls.push(['hangs', p.x, !!p.quaternion]),
    beginHookFlight: f => calls.push(['thrown', f.duration]), presentHookFlight: () => true, finishHookFlight: f => calls.push(['landed', f.lastSafe.x / TILE]), releaseHookTarget: (c, p, why) => calls.push(['let go', p.x / TILE, why]) });
  guest.hostiles.push(copy);
  const C = guest.w.CoopCombat;
  C.noteGrab(copy); sync(); assert.deepEqual(calls.pop(), ['held', true]); assert.equal(host.w.BattleTactics.hookOwnsMovement(beast), true); assert.equal(host.w.BattleTactics.hasHook(), true);
  C.noteHeld(copy, { x: 13, y: 1, z: 12 }, { x: 0, y: 0, z: 0, w: 1 }); sync(); assert.deepEqual(calls.pop(), ['hangs', 13, true]); assert.equal(beast.x, 13 * TILE);
  nowMs += 60; C.noteHeld(copy, { x: 14, y: 1, z: 12 }, null, 0.5); sync(); assert.deepEqual(calls.pop(), ['thrown', 0.5]);
  nowMs += 60; C.noteHeld(copy, { x: 16, y: 1, z: 12 }, null, 0.5); sync();
  C.noteLetGo(copy, { x: 14.5 * TILE, y: 12 * TILE }); sync(); assert.deepEqual(calls.pop(), ['landed', 14.5]); assert.equal(host.w.BattleTactics.hookOwnsMovement(beast), false);
  C.noteGrab(copy); sync(); run(1.5); assert.deepEqual(calls.pop(), ['let go', 16, 'co-op'], 'silence lets it go');
  beast.isMinion = false; beast.banditRank = 'captain'; C.noteGrab(copy); sync(); assert.deepEqual(calls.pop(), ['refused', 'refused', true], 'too strong there: the hook lets go here');
  guest.hostiles.pop();
}

// Swings, stamps, sounds and voices are shown to the others, and never come back.
{
  const seen = [];
  guest.w.Combat.spawnMeleeTrail = o => { seen.push(['trail', o.actor === guest.remote, o.showOnly, o.color]); guest.w.CoopCombat.noteTrail(o.actor, 0, 0, o); };
  guest.w.Combat.deps.stampLungeTrail = (x, y, z, color) => seen.push(['stamp', x, color]);
  guest.w.AudioSystem = { playWeaponSlashSfx: (pitch, step, who) => seen.push(['slash', pitch, step, who === guest.remote]), playWeaponHitSfx: (...a) => seen.push(['hit', a[0], a[3], a[7]]) };
  guest.w.CombatVocalizations = { hear: (who, kind, args) => seen.push([kind, who === guest.remote, args[0]]) };
  host.w.AudioSystem = { captureImpactHeight: o => o.h };
  const C = host.w.CoopCombat;
  C.noteTrail(host.player, 1, 0.2, { rangePx: 80, halfConeRad: 1, color: 0xff0000 }); C.noteStamp(AREA, 3, 0, 4, 0xff); C.noteVoice(host.player, 'pain', [2, 'direct']);
  C.noteSound('playWeaponSlashSfx', AREA, [undefined, 2, undefined]); C.noteSound('playWeaponHitSfx', AREA, ['blunt', 5, 6, AREA, undefined, 'small', false, { h: 1.5 }]); C.noteSound('constructor', AREA, []);
  C.quietly(() => C.noteSound('playWeaponSlashSfx', AREA, [1, 1, host.player]));
  sync();
  assert.deepEqual(JSON.parse(JSON.stringify(seen)), [['trail', true, true, 0xff0000], ['stamp', 3, 255], ['pain', true, 2], ['slash', null, 2, true], ['hit', 'blunt', AREA, 1.5]]);
}

// What a lich or headtaker of ours casts is cast by its copy in the other window; numbers are checked there.
{
  const lich = { num: 21, x: 9 * TILE, y: 9 * TILE, areaId: AREA, health: 50 }, copy = { coopCopy: { num: 21, author: 'host' }, coopOwner: 'host', n: 21, areaId: AREA, health: 50, x: 11 * TILE, y: 10.5 * TILE, maskboundTroop: 'headtaker' };
  guest.hostiles.push(copy);
  const seen = [], C = host.w.CoopCombat, prey = { isNetworkPlayer: true, coopOwner: 'guest' };
  guest.w.HarlyaoLichCombat = { allowArea() {}, showSpell: (kind, caster, victim, v) => seen.push([kind, caster === copy, victim === guest.player, v.length]) };
  guest.w.SpecialHarlyaoLiches = { showMagic: (kind, caster, v) => seen.push([kind, v[0]]) };
  guest.w.MaskboundHeadtaker = { showMagic: (kind, caster, v, victim) => seen.push([kind, victim === guest.player]) };
  guest.w.PlayerDowned = { dieImmediately: why => seen.push(['dead', why]) };
  C.noteMagic('bolt', lich, [1, 2, 3, 4, 5, 6], prey); C.noteMagic('stage', lich, [2]); C.noteMagic('head', lich, [], prey); C.noteMagic('behead', lich, [], prey); sync();
  assert.deepEqual(JSON.parse(JSON.stringify(seen)), [['bolt', true, true, 6], ['stage', 2], ['head', true], ['dead', 'maskbound-headtaker']]);
  seen.length = 0;
  C.noteMagic('bolt', lich, [1, 2, 3], prey); C.noteMagic('pillar', lich, [1, NaN]); C.noteMagic('constructor', lich, []); C.noteMagic('bolt', { coopCopy: {} }, [1, 2, 3, 4, 5, 6]); copy.x = 30 * TILE; C.noteMagic('behead', lich, [], prey); sync();
  assert.equal(seen.length, 0);
  guest.hostiles.pop();
}
console.log('co-op combat test passed');
