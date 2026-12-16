#!/usr/bin/env node
'use strict';

// Keystone chamber: the two-room layout reserved inside the real cavern carve,
// its furniture/collider placement, per-tier runic inscriptions, live decoration,
// and the dark-grey authored variants of the ruin pieces. Executes the
// production sculptor, generator, chamber module and TownMine.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = p => fs.readFileSync(p, 'utf8');
const plain = v => JSON.parse(JSON.stringify(v));

// ── Authored variants ────────────────────────────────────────────────────
const index = JSON.parse(read('docs/config/furniture-authored/index.json')).furniture;
const editor = read('docs/tools/furniture-avatar-author/index.html');
const variants = { mineGreatDoor: 'ruinGreatDoor', mineKeystoneTerminal: 'stonePedestal', mineCipherPillar: 'ruinTargetPillar' };
const isDarkGrey = hex => {
  const n = parseInt(String(hex).slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  return Math.max(r, g, b) - Math.min(r, g, b) <= 6 && Math.max(r, g, b) <= 0x60 && Math.min(r, g, b) >= 0x30;
};
for (const [key, source] of Object.entries(variants)) {
  const data = JSON.parse(read(`docs/config/furniture-authored/${key}.json`));
  const base = JSON.parse(read(`docs/config/furniture-authored/${source}.json`));
  assert.equal(data.key, key);
  assert(index.some(e => e.key === key && e.file === `config/furniture-authored/${key}.json`), `${key} is in the authored index`);
  assert(editor.includes(`docs/config/furniture-authored/${key}.json`), `${key} is discoverable in the Furniture Author`);
  assert.deepEqual(data.parts.map(p => [p.id, p.kind, p.transform]), base.parts.map(p => [p.id, p.kind, p.transform]), `${key} keeps ${source}'s geometry`);
  for (const part of data.parts) {
    assert(isDarkGrey(part.color), `${key}.${part.id} is dark grey stone (${part.color})`);
    if ('substanceColor' in part) assert.equal(part.substanceColor, part.color);
    assert(part.materialFillEnabled === true && part.materialFillMode === 'always' && part.materialFillColor === part.color, `${key}.${part.id} tints its stone texture through the authored fill colour`);
    assert.equal(part.materialTexture, 'carved_smooth.png', 'authored stone texture retained (surface PNG stretch)');
  }
  assert(!data.puzzle, `${key} carries no ruin puzzle wiring`);
  for (const decal of data.decals) {
    assert(data.recognizedSurfaces.some(s => s.id === decal.surfaceId), `${key} decal ${decal.id} targets an authored surface`);
    assert(decal.glow?.off?.length && decal.glow?.on?.length, `${key} decal ${decal.id} glows`);
  }
}
const door = JSON.parse(read('docs/config/furniture-authored/mineGreatDoor.json'));
assert(door.chamberLeafOpen && door.chamberLeafOpen.y < 0, 'door keeps the ruin door\'s sunk-leaf pose for the open state');
for (const key of ['mineCipherPillar', 'mineKeystoneTerminal']) {
  const data = JSON.parse(read(`docs/config/furniture-authored/${key}.json`));
  assert(data.decals.some(d => d.id === 'cipher' && d.sourceType === 'image'), `${key} has a runic PNG decal`);
  for (const d of data.decals) {
    assert(fs.existsSync(d.imageName));
    const png = fs.readFileSync(d.imageName);
    assert.equal(png.readUInt32BE(16),1086);
    assert.equal(png.readUInt32BE(20),1448);
    assert.equal(png[25],6,'PNG carries RGBA transparency');
    assert.equal(d.imageAspect, .75);
    assert.equal(d.imageFit, key === 'mineCipherPillar' ? 'tileY' : 'contain');
    assert.equal(d.normalOffset, .0002);
    assert.equal(d.glow.cycleSeconds, 1);
    assert.equal(d.glow.pulse, .18);
  }
}
{
  const pillarData = JSON.parse(read('docs/config/furniture-authored/mineCipherPillar.json'));
  const faces = pillarData.decals.filter(d => /^cipher/.test(d.id)).map(d => pillarData.recognizedSurfaces.find(s => s.id === d.surfaceId));
  assert.equal(faces.length, 4, 'the pillar is inscribed on every tall face');
  assert.deepEqual(faces.map(f => f.localNormal.join(',')).sort(), ['-1,0,0', '0,0,-1', '0,0,1', '1,0,0'], 'front, back and both sides');
  for (const f of faces) {
    const [u, v, n] = [f.basisU, f.basisV, f.localNormal];
    assert.deepEqual([u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]].map(x => x + 0), n.map(x => x + 0), `${f.id}: script reads upright from outside`);
    assert(f.partId === 'shaft' && f.bounds.maxV - f.bounds.minV > 2, `${f.id} is a tall shaft face`);
  }
}

// ── game.js / index.html wiring ──────────────────────────────────────────
const game = read('docs/game.js'), html = read('docs/index.html');
for (const key of Object.keys(variants)) {
  assert(new RegExp(`\\b${key}:\\s*\\{ itemKey: '${key}Furniture',\\s+icon`).test(game), `${key} renders its own authored variant (no procKey)`);
  assert(new RegExp(`AUTHORED_FURNITURE_KEYS = new Set\\(\\[[\\s\\S]*'${key}'`).test(game), `${key} is preloaded`);
}
assert(/MineKeystoneChamber\?\.decorate\?\.\(model, f\)/.test(game), 'building furniture build decorates chamber pieces');
assert(html.indexOf('js/mine-keystone-chamber.js') > 0 && html.indexOf('js/mine-keystone-chamber.js') < html.indexOf('js/town-mine.js'), 'chamber module loads before TownMine');

// ── Real carve through TownMine ──────────────────────────────────────────
const config = JSON.parse(read('docs/config/town-mine.json'));
const ctx = { console, Date, Math, setTimeout, performance, fetch: async () => ({ ok: true, json: async () => config }) };
ctx.window = ctx;
vm.createContext(ctx);
for (const file of ['metal-reinforcement', 'cavern-sculptor', 'cavern-generator', 'mine-keystone-chamber', 'town-mine']) vm.runInContext(read(`docs/js/${file}.js`), ctx);
const K = ctx.MineKeystoneChamber, mine = ctx.TownMine;

// Deterministic four-sheet rotation and four distinct perfect-fifth chord voices.
assert.equal(K.cipherImage(3, 'pillar', 0), K.cipherImage(3, 'pillar', 0));
assert.notEqual(K.cipherImage(3, 'pillar', 0), K.cipherImage(4, 'pillar', 0));
assert.notEqual(K.cipherImage(3, 'pillar', 0), K.cipherImage(3, 'pillar', 1));
assert.equal(new Set([0,1,2,3].map(face => K.cipherImage(3, 'pillar', 1, face))).size, 4);
const pitches = [0,1,2,3].map(slot => K.humFrequency('pillar', slot));
assert.equal(new Set(pitches).size, 4);
assert(Math.abs(pitches[1]/pitches[0]-2**(7/12))<1e-9);
assert.equal(pitches[2], pitches[0]*2);
assert.equal(pitches[3], pitches[1]*2);
assert.equal(K.humFrequency('terminal'), pitches[0]);
assert.equal(K.facingDegrees([0, -1]), 0, 'a north chamber faces its door south, toward the default camera');
assert.equal(K.facingDegrees([1, 0]), -90);
assert.equal(K.facingDegrees([-1, 0]), 90);

(async () => {
  mine.init({ save() {}, inventory: {} });
  mine.restore({ deepestFloor: 20, unlockedShortcutTiers: [], unlockedMineTier: 2 });
  const started = Date.now();
  // Replay a known real carve instead of a wall-clock-dependent random layout.
  const seed = 'keystone-chamber-regression';
  const generator = ctx.CavernGenerator, realGenerate = generator.generateCavernFloor;
  let realFloor;
  generator.generateCavernFloor = (...args) => (realFloor = realGenerate(...args));
  const map = await mine.synthesizeFloorMapData(mine.mapIdForFloor(10), { seed });
  generator.generateCavernFloor = realGenerate;
  assert(realFloor, 'real sculptor was called');
  assert(map.mineKeystoneChamber, 'floor 10 must contain a progression chamber; seed=' + map.mineGenerationSeed);
  const elapsed = Date.now() - started;
  const info = map.mineKeystoneChamber;
  assert.equal(info.carved, true, 'the chamber was reserved inside the carve, not set against an arbitrary wall');
  const chamber = { anchor: info.anchor, forward: info.forward, lateral: [-info.forward[1], info.forward[0]] };
  const floorKeys = new Set(map.floor.map(t => t.join(',')));
  const colliderKeys = new Set(map.colliders.map(t => t.join(',')));
  const chamberTiles = K.footprint().map(slot => K.tileAt(chamber, slot).join(','));
  const onFloor = chamberTiles.filter(k => floorKeys.has(k)).length;
  assert(onFloor >= chamberTiles.length - 4, `chamber is carved walkable floor (${onFloor}/${chamberTiles.length})`);
  // Every room is reachable from the arrival tile around the collider pieces.
  const reach = new Set([`${map.exitCol},${map.exitRow}`]), queue = [[map.exitCol, map.exitRow]];
  for (let i = 0; i < queue.length; i++) for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const n = [queue[i][0] + dc, queue[i][1] + dr], k = n.join(',');
    if (floorKeys.has(k) && !colliderKeys.has(k) && !reach.has(k)) { reach.add(k); queue.push(n); }
  }
  for (const [name, slot] of [['in front of the door', [12, 0]], ['beside the terminal', [10, 1]], ['between the pillars', [3, 0]], ['the passage', [7, 0]]]) {
    assert(reach.has(K.tileAt(chamber, slot).join(',')), `${name} is reachable from the arrival`);
  }
  // Pieces sit on their slots and face back down the chamber.
  const byId = Object.fromEntries(map.furniture.map(f => [f.id, f]));
  assert.deepEqual(plain([byId.f_mine_keystone_terminal.col, byId.f_mine_keystone_terminal.row]), plain(K.tileAt(chamber, K.SLOTS.terminal)));
  assert.deepEqual(plain([byId.f_mine_keystone_door.col, byId.f_mine_keystone_door.row]), plain(K.tileAt(chamber, K.SLOTS.door)));
  const pillars = map.furniture.filter(f => f.itemKey === 'mineCipherPillarFurniture');
  assert.equal(pillars.length, 4);
  assert.deepEqual(plain(pillars.map(f => f.mineCipherSlot).sort()), [0,1,2,3]);
  for (const [i, slot] of ['pillarLeft','pillarRight','pillarFarLeft','pillarFarRight'].entries()) {
    const p = pillars.find(f => f.mineCipherSlot === i);
    assert.deepEqual(plain([p.col,p.row]), plain(K.tileAt(chamber,K.SLOTS[slot])));
    assert(colliderKeys.has(`${p.col},${p.row}`));
  }
  for (const f of map.furniture) {
    assert.equal(f.rotY, K.facingDegrees(info.forward));
    assert.equal(f.mineChamberTier, 1);
    assert.equal(f.mineChamberPiece, true);
  }
  for (let l = -K.DOOR_HALF_SPAN; l <= K.DOOR_HALF_SPAN; l++) {
    const k = K.tileAt(chamber, [K.SLOTS.door[0], l]).join(',');
    if (floorKeys.has(k)) assert(colliderKeys.has(k), 'the whole door span collides');
  }
  const chamberSet = new Set(chamberTiles);
  for (const e of [...map.oreRocks, ...map.mineEnemySpawns]) assert(!chamberSet.has(`${e.col},${e.row}`), 'no rock or enemy inside the chamber');
  assert.equal(map.mineCanDescend, false);

  // Force a missing chamber on the first attempt, then reuse the proven real
  // carve to exercise the runtime retry and accepted-candidate selection.
  const attempts = [];
  generator.generateCavernFloor = (layoutSeed, options) => {
    attempts.push(layoutSeed);
    assert.equal(options.exteriorMouth, false);
    return attempts.length === 1 ? { ...realFloor, floor: [[realFloor.exitCol, realFloor.exitRow]], chamber: null } : realFloor;
  };
  const recovered = await mine.synthesizeFloorMapData(mine.mapIdForFloor(10), { seed: 'keystone-recovery-regression' });
  generator.generateCavernFloor = realGenerate;
  assert.deepEqual(attempts, ['keystone-recovery-regression_layout', 'keystone-recovery-regression_retry_1_layout']);
  assert.equal(recovered.mineGenerationAttempt, 2);
  assert.equal(recovered.mineKeystoneChamber?.carved, true);
  assert.equal(recovered.mineGenerationIssues.length, 0);

  // ── Decoration (stubbed scene graph; real rendering is checked headless) ──
  const decalCalls = [];
  ctx.FurnitureDecalRuntime = {
    addDecals(group, data) { decalCalls.push(data.decals); const meshes = data.decals.map(d => ({ userData: { decalId: d.id } })); group.userData.authoredDecalMeshes = meshes; (group.userData.glowDecalMeshes ||= []).push(...meshes); return group; },
    setGlowState(group, p) { group.userData.decalGlowProgress = p; }, updateGlow() {},
  };
  ctx.THREE = { PointLight: function (color, intensity, distance) { this.color = color; this.intensity = intensity; this.distance = distance; this.userData = {}; this.position = { set: (x, y, z) => { this.p = [x, y, z]; } }; } };
  const registered = [];
  ctx.FurnitureLightRegistry = { register: l => registered.push(l) };
  const makeGroup = key => {
    const data = JSON.parse(read(`docs/config/furniture-authored/${key}.json`));
    const children = [];
    const oldCipher = { userData: { decalId: 'cipher' }, parent: { remove() { oldCipher.removed = true; } }, geometry: { dispose() {} }, material: { dispose() {} } };
    const leaf = { position: { y: 1.55 } };
    return { children, oldCipher, leaf, add: c => children.push(c), getObjectByName: n => children.find(c => c.name === n),
      userData: { authoredFurnitureKey: key, authoredFurnitureData: data, authoredDecalMeshes: key === 'mineGreatDoor' ? [] : [oldCipher], glowDecalMeshes: [oldCipher], meshById: new Map([['leaf', leaf]]) } };
  };
  const pillar = makeGroup('mineCipherPillar');
  const result = K.decorate(pillar, byId.f_mine_cipher_pillar_r);
  assert.equal(result.inscribed, 4, 'all four tall pillar faces are inscribed');
  assert(pillar.oldCipher.removed, 'placeholder inscription is replaced');
  assert.deepEqual(plain(decalCalls[0].map(d => d.imageName)), [0,1,2,3].map(face => K.cipherImage(1, 'pillar', 1, face)));
  assert.equal(new Set(decalCalls[0].map(d => d.imageName)).size, 4);
  assert(decalCalls[0].every(d => d.imageFit === 'tileY' && d.glow.cycleSeconds === 1 && d.glow.pulse === .18));
  assert(!pillar.userData.glowDecalMeshes.includes(pillar.oldCipher));
  assert.equal(registered.length, 1);
  assert.equal(registered[0].userData.furnitureLightMask, true, 'glyph light shows through the darkness compositor');
  assert.equal(K.decorate(makeGroup('mineCipherPillar'), { mineChamberPiece: false }), null, 'ordinary furniture is untouched');
  const terminal = makeGroup('mineKeystoneTerminal');
  assert.equal(K.decorate(terminal, byId.f_mine_keystone_terminal).inscribed, 1);
  assert.equal(decalCalls[1][0].surfaceId, 'pedestal_top:surface:top');
  assert.equal(decalCalls[1][0].imageFit, 'contain');
  const openDoor = makeGroup('mineGreatDoor');
  assert.equal(K.decorate(openDoor, byId.f_mine_keystone_door).open, true, 'tier 1 door stands open once tier 2 is unlocked');
  assert.equal(openDoor.leaf.position.y, door.chamberLeafOpen.y);
  assert.equal(openDoor.userData.decalGlowProgress, 1, 'open door lights its keystone seal');
  ctx.__hobunjiGameStarted = true;
  mine.init({ save: () => true, getCurrentArea: () => mine.SAFE_ROOM_ID, inventory: {} });
  assert.equal(mine.resetTierPermissions().ok, true, 'explicit reset closes the previously unlocked door on a fresh scene');
  mine.restore(mine.serialize());
  const shutDoor = makeGroup('mineGreatDoor');
  assert.equal(K.decorate(shutDoor, byId.f_mine_keystone_door).open, false);
  assert.equal(shutDoor.leaf.position.y, 1.55, 'a locked door stays shut');

  console.log(`Mine keystone chamber passed: carved ${onFloor}/${chamberTiles.length} chamber tiles (${info.forward.join(',')}), floor 10 in ${elapsed}ms, dark-grey variants, per-tier cipher.`);
})().catch(err => { console.error(err); process.exit(1); });
