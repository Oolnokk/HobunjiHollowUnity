// Porakaneki Avengers: Nazgraku-mounted riders seeded at each wilderness map's
// first Porakaneki hunting camp ride down travelling Omgurku hunters and kill
// them. Executes the real camp runtime (both tribes) in a browser-shaped VM.
// Run with: node scripts/test-porakaneki-avengers.js
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const read = file => fs.readFileSync(file, 'utf8');
const cfg = JSON.parse(read('docs/config/porakaneki-camp.json')); // Avenger tuning lives with the Porakaneki camp config.
const omgurkuCfg = JSON.parse(read('docs/config/omgurku-camp.json')); // The quarry tribe has no band of its own.
const smallLocale = JSON.parse(read('docs/config/locales/locale_porakaneki_camp_small.json'));
const chiefLocale = JSON.parse(read('docs/config/locales/locale_porakaneki_camp_chief.json'));
const tent = JSON.parse(read('docs/config/pieces/porakaneki-hunting-tent.json'));
const ZONES = cfg.wildernessZones;

assert.equal(cfg.behavior.intermittentExpeditions, true);
assert.equal(omgurkuCfg.behavior.intermittentExpeditions, true);
cfg.behavior.intermittentExpeditions = false; // Keep forced tactical/casualty tests independent of calendar luck.
omgurkuCfg.behavior.intermittentExpeditions = false;
assert.equal(cfg.avengers.mountSpecies, 'nazgraku');
assert.equal(cfg.avengers.quarryTribe, 'omgurku');
assert.equal(cfg.avengers.quarryEscapeChance, 0.05, 'mounted riders rarely lose their quarry');
assert.equal(cfg.avengers.killsPerDay, 0, 'Avengers hunt without a daily limit by default');
assert.equal(cfg.avengers.escapeReprieveHours, 2);
assert(cfg.avengers.groupRadiusTiles > 0);
assert(omgurkuCfg.behavior.denHuntGroupMin > cfg.avengers.riders,
  'balance: a full Omgurku hunting party outnumbers a band, so Avengers prey on stragglers and the Omgurku are safest in groups');
assert.equal(cfg.avengers.retreatHours, 1);
assert.equal(cfg.avengers.riderLossChance, 0.1);
assert(cfg.avengers.rideSpeedTilesPerSecond > cfg.behavior.travelSpeedTilesPerSecond, 'mounted riders outpace walking hunters');
assert.equal(omgurkuCfg.avengers, undefined, 'only the Porakaneki keep an Avenger band');

const tribeReactionKeys = ['greetingLines', 'initialWarnings', 'escalationWarnings']; // Used to confirm both tribes retain distinct, parallel reaction pools.
for (const key of tribeReactionKeys) {
  const omgurkuLines = omgurkuCfg.reputation[key]; // Used to validate the Omgurku lines alongside the corresponding Porakaneki reactions.
  const porakanekiLines = cfg.reputation[key]; // Used to guard each original broken-English Porakaneki reaction from accidental replacement.
  assert.equal(omgurkuLines.length, porakanekiLines.length, `${key}: keep the same reaction choices for both tribes`);
  omgurkuLines.forEach((line, index) => assert.notEqual(line, porakanekiLines[index], `${key}[${index}]: Omgurku reactions must have distinct text`));
}
assert.deepEqual(omgurkuCfg.reputation.greetingLines, [
  "It's good to see you, friend.",
  "Welcome back. We're glad to have you at our camp.",
  "You're safe to walk here.",
], 'Omgurku friendly greetings use full, grammatical English without changing their meaning');
assert.deepEqual(omgurkuCfg.reputation.initialWarnings, [
  "Stay to your path, and we shall stay to ours, deceived one.",
  "You intrude upon our territory, deceived one. Go back the way you came, or face the consequences.",
  "Leave this place now and no blood shall be spilled. Stay, and it shall!",
], 'Omgurku territorial warnings use the three authored lines, retaining the exact wording and punctuation');
assert.deepEqual(omgurkuCfg.reputation.escalationWarnings, [
  "Leave, or we'll fight!",
  'We told you to go away. Leave. Now!',
], 'Omgurku escalation maintains the original threat and urgency');
assert.deepEqual(cfg.reputation.initialWarnings, [
  'Go way. No want trouble',
  'This our spot, not yours. Leave.',
  'No want fight. Go way.',
], 'Porakaneki retain their authored broken-English territorial warnings');
assert.deepEqual(cfg.reputation.escalationWarnings, [
  'Leave or we fight!',
  'We said go way. Go way. Now!',
], 'Porakaneki escalation remains unchanged');

assert.deepEqual([cfg.smallCamps.minResidents, cfg.smallCamps.maxResidents], [2, 4], 'Porakaneki former per-camp cohort retains its original 2–4 resident roll');
assert.deepEqual([omgurkuCfg.smallCamps.minResidents, omgurkuCfg.smallCamps.maxResidents], [2, 4], 'Omgurku former per-camp cohort retains its original 2–4 resident roll');

let currentArea = 'town'; // Player stays off every wilderness map, so the whole hunt runs abstractly.
let hour = 12;
let day = 3;
let townValue = 0; // World-level input for shared progression.
const hostileObjects = new Set();
const builds = []; // Captures every BanditCombat.makeEntity request.

function makeLayout() {
  return {
    cols: 96, rows: 96,
    tiles: Array.from({ length: 96 * 96 }, (_, i) => ({ c: i % 96, r: Math.floor(i / 96), type: 'grass', elevTier: 0 })),
    buildings: [],
    dens: [
      { id: 'animalDen_0', x: 8, y: 70, w: 4, h: 4, mouthAnchor: { x: 10, y: 75 } },
      { id: 'animalDen_1', x: 70, y: 8, w: 4, h: 4, mouthAnchor: { x: 74, y: 10 } },
      { id: 'animalDen_2', x: 70, y: 70, w: 4, h: 4, mouthAnchor: { x: 72, y: 75 } },
    ],
    decor: [], furniture: [], transitions: [], rootTotems: [], localeInstances: [],
    toTownExit: { col: 2, row: 2 },
  };
}
const zoneLayouts = new Map(ZONES.map(zoneId => [zoneId, makeLayout()]));
const huntingSitePreferences = new Map(); // Records per-tribe, per-zone requested map ends for cross-tribe placement assertions.
function fakeStamp(view, localeDef, opts) {
  view.__stampSeq = (view.__stampSeq || 0) + 1;
  const seq = view.__stampSeq;
  const isChief = localeDef.id === 'locale_porakaneki_camp_chief';
  const x = isChief ? 4 : 10 + (seq % 4) * 20, y = isChief ? 4 : 30 + Math.floor(seq / 4) * 20;
  const id = opts.instanceId;
  if (!isChief) huntingSitePreferences.set(id, opts.preferredPoint); // Exercises both tribes' actual placement requests despite using a fake stamp.
  for (const object of localeDef.objects) {
    view.objects.push({ id: `${id}_${object.id}`, type: object.kind === 'tent' ? 'tent' : object.kind, key: object.key,
      x: x + object.col, y: y + object.row, w: object.w, h: object.h, rot: object.rot || 0, temporaryLocaleInstanceId: id, destroyed: false });
  }
  return { id, site: { x, y, w: localeDef.cols, h: localeDef.rows }, removedObjectSnapshots: [], tileSnapshot: {} };
}

const contextWindow = {
  fetch: async url => {
    const value = String(url);
    const payload = value.includes('hunting-tent') ? tent : value.includes('omgurku-camp.json') ? omgurkuCfg
      : value.includes('porakaneki-camp.json') ? cfg : value.includes('chief') ? chiefLocale : smallLocale;
    return { ok: true, status: 200, json: async () => payload };
  },
  BanditCombat: {
    init(deps) { this.deps = deps; },
    discardEntity() {},
    async loadGangConfig() { return {}; },
    async makeEntity(_base, rank, tier, x, y, opts) { builds.push({ rank, tier, opts }); return null; },
  },
  NpcScheduling: { init() {}, registerNpcStations() {} },
  RuntimeFrameScheduler: { callbacks: [], register(_id, callback) { this.callbacks.push(callback); } }, // Production owner: one pre-game callback per tribe.
  TemporaryLocales: { stamp: fakeStamp },
  CalendarSystem: {
    getHour: () => hour, timeDebugSnapshot: () => ({ rawDay: day }), yearNumber: () => 1, tothalCycle: () => 1,
    currentSeason: () => ({ name: 'Stormtide' }),
  },
  TownMine: { getTownValue: () => townValue },
  DialogueContent: { getNpcDlgState: () => ({ favor: 0, memory: [] }) },
  NpcSocialStimuli: { strongestNear: () => null },
  __farmLog() {},
};
contextWindow.window = contextWindow;
let nowMs = 1000;
contextWindow.WildernessPlacementRules = require('../docs/js/wilderness-placement-rules.js');
vm.runInNewContext(read('docs/js/enemy-tier-progression.js'), { window: contextWindow });
vm.runInNewContext(read('docs/js/metal-rarity.js'), { window: contextWindow });
vm.runInContext(read('docs/js/porakaneki-camps-runtime.js'), vm.createContext({
  window: contextWindow, fetch: contextWindow.fetch, console, Date, Math, Set, Map, Promise, performance: { now: () => nowMs },
}), { filename: 'porakaneki-camps-runtime.js' });

let seed = 7;
const combatDeps = {
  TILE: 60, player: { x: 0, y: 0 }, calendar: { day: 3 },
  rnd: () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; },
  zoneLayouts, zoneScenes: new Map(),
  EXTERIOR_ZONES: Object.fromEntries(ZONES.map(zoneId => [zoneId, { cols: 96, rows: 96, entryCol: 2, entryRow: 2 }])),
  WATERWAY_TYPES: new Set(), TileType: { PATH: 'path', RAMP: 'ramp', WATERFALL: 'waterfall', SHRUB: 'shrub', ROCK: 'rock' },
  VERDIGRIS_METAL_KEYS: ['nativeCopper', 'lowTinBronze', 'tinBronze', 'highTinBronze', 'arsenicalBronze', 'leadedBronze'],
  HELD_SHAPE_DEFS: { fishingspear: {}, hatchet: {}, dagger: {} }, craftedToolItemKey: (shape, metal) => `${shape}_${metal}`,
  hostileObjects, getCurrentArea: () => currentArea,
  getActiveGrid: () => null, getActiveCols: () => 96, getActiveRows: () => 96, tileSurfaceYInArea: () => 0,
  characterGroundShadowSurfaceOffset: () => 0.01, showToast() {},
};
contextWindow.BanditCombat.init(combatDeps);
contextWindow.NpcScheduling.init({ npcWalkers: [] });
const tick = dt => {
  nowMs += dt * 1000;
  for (const callback of contextWindow.RuntimeFrameScheduler.callbacks) callback({ deltaMs: dt * 1000 });
};
const flush = () => new Promise(resolve => setImmediate(resolve));

(async () => {
  await flush(); await flush();
  const pora = contextWindow.PorakanekiCamps, omg = contextWindow.OmgurkuCamps;
  assert.equal(contextWindow.TribeCamps.get('omgurku'), omg);
  tick(0.21);

  // Independent golden values from the original multi-camp generation RNG:
  // tothalCycle() is 1 in this fixture. Do NOT derive the expected values
  // from historicalHuntingCohortsForZone; that would allow both the runtime
  // and its test to make the same population-regression mistake.
  const originalCohortsByTribe = { // Fixed results of the pre-consolidation 2-4 camps × 2-4 hunters rolls in all four zones.
    porakaneki: {
      map_northern_cliffs: [4, 4, 2, 4],
      map_southern_cloud_forest: [4, 4, 2, 4],
      map_western_slope: [4, 3, 4, 4],
      map_eastern_mire: [3, 2, 4, 4],
    },
    omgurku: {
      map_northern_cliffs: [2, 4],
      map_southern_cloud_forest: [3, 3, 2],
      map_western_slope: [2, 2],
      map_eastern_mire: [2, 2],
    },
  };
  for (const zoneId of ZONES) {
    assert.deepEqual(Array.from(pora.__test.historicalHuntingCohortsForZone(zoneId)), originalCohortsByTribe.porakaneki[zoneId],
      `${zoneId} Porakaneki cohorts exactly match the original seeded multi-camp generator`);
    assert.deepEqual(Array.from(omg.__test.historicalHuntingCohortsForZone(zoneId)), originalCohortsByTribe.omgurku[zoneId],
      `${zoneId} Omgurku cohorts exactly match the original seeded multi-camp generator`);
  }

  // Each map keeps only one hunting camp per tribe; Omgurku requests the edge
  // opposite the Porakaneki camp's ACTUAL placement, not just its planned edge.
  for (const zoneId of ZONES) {
    assert.equal(pora.debugSnapshot().zones[zoneId].smallCampCount, 1, `${zoneId} has one Porakaneki hunting camp`);
    assert.equal(omg.debugSnapshot().zones[zoneId].smallCampCount, 1, `${zoneId} has one Omgurku hunting camp`);
    const poraResidents = pora.debugSnapshot().zones[zoneId].camps.find(camp => camp.kind === 'small'); // Single-camp baseline used for ordinary residents, excluding the separate Avenger band.
    const omgResidents = omg.debugSnapshot().zones[zoneId].camps.find(camp => camp.kind === 'small'); // Rival single-camp baseline, independent of the Porakaneki chief.
    for (const [runtime, camp, tribeCfg] of [[pora, poraResidents, cfg], [omg, omgResidents, omgurkuCfg]]) {
      const cohortSizes = runtime.__test.historicalHuntingCohortsForZone(zoneId); // Exact previous per-camp population rolls.
      assert(cohortSizes.length >= 2 && cohortSizes.length <= 4, 'former 2-4 camps now share one site');
      assert.deepEqual(camp.cohortSizes, cohortSizes, 'each former population roll is retained');
      assert.equal(camp.residents, cohortSizes.reduce((sum, size) => sum + size, 0), 'former total hunters remain unchanged');
      assert.equal(camp.hunters.filter(h => h.role === 'resident').length, camp.residents, 'no duplicated residents or Avenger counts');
      assert.equal(camp.huntingParties.length, cohortSizes.length, 'one independent party per former camp');
      const seen = new Set(); // Verify independent party membership rather than duplicating the same hunter.
      for (const party of camp.huntingParties) {
        const members = camp.hunters.filter(h => h.huntPartyId === party.id);
        assert.equal(members.length, party.memberCount, 'party membership matches debug');
        assert(members.length >= 2 && members.length <= tribeCfg.behavior.denHuntGroupMax, 'original party-size bounds retained');
        assert(members.every(h => h.role === 'resident'), 'Avengers never enter a den party');
        for (const hunter of members) {
          assert(!seen.has(hunter.index), 'no resident belongs to two parties');
          seen.add(hunter.index);
        }
      }
    }
    const poraPoint = huntingSitePreferences.get(`porakaneki_small_${zoneId}_0`);
    const omgPoint = huntingSitePreferences.get(`omgurku_small_${zoneId}_0`);
    const rivalSite = pora.occupiedSites(zoneId)[0]; // The first site is always the small camp, not the seasonal chief.
    assert.equal(poraPoint.col, 0, 'first tribe prefers the west end of a square map');
    assert.equal(omgPoint.col, rivalSite.x + rivalSite.w / 2 < 48 ? 96 : 0,
      'second tribe prefers the map end farthest from its actual Porakaneki rival camp');
    assert.equal(omgPoint.row, rivalSite.y + rivalSite.h / 2, 'the rival camp keeps the transverse axis aligned');
  }

  // All independent patrols stop to sleep and re-form separately the next
  // morning without generating additional physical camps or losing residents.
  hour = 23;
  tick(0.21);
  for (const runtime of [pora, omg]) for (const zoneId of ZONES) {
    const camp = runtime.debugSnapshot().zones[zoneId].camps.find(c => c.kind === 'small');
    assert.equal(camp.huntingParties.length, 0, 'all hunting parties return home for nighttime sleep');
  }
  hour = 12;
  tick(0.21);
  for (const runtime of [pora, omg]) for (const zoneId of ZONES) {
    const camp = runtime.debugSnapshot().zones[zoneId].camps.find(c => c.kind === 'small');
    assert.equal(camp.huntingParties.length, camp.cohortSizes.length, 'all historical parties re-form independently the next morning');
    assert.equal(runtime.debugSnapshot().zones[zoneId].smallCampCount, 1, 'night/day cycle does not add new camp sites');
  }

  // One band per wilderness map, at that map's only Porakaneki hunting camp.
  let debug = pora.debugSnapshot();
  for (const zoneId of ZONES) {
    const camps = debug.zones[zoneId].camps;
    const homes = camps.filter(camp => camp.avengers);
    assert.equal(homes.length, 1, `${zoneId} has exactly one Avenger band`);
    assert.equal(homes[0].kind, 'small');
    const riders = homes[0].hunters.filter(hunter => hunter.role === 'avenger');
    assert.equal(riders.length, cfg.avengers.riders);
    assert(riders.every(rider => rider.mount === 'nazgraku'), 'every Avenger rides a Nazgraku');
    assert(riders.every(rider => cfg.avengers.weaponShapes.includes(rider.weapon)));
    assert.equal(homes[0].residents, homes[0].hunters.length - riders.length, 'riders join on top of the ordinary residents');
    assert(homes[0].huntingParties.every(party => homes[0].hunters.filter(h => h.huntPartyId === party.id).every(h => h.role === 'resident')),
      'Avengers never join any of the independent den-hunting parties');
  }
  for (const zoneId of ZONES) assert(omg.debugSnapshot().zones[zoneId].camps.every(camp => !camp.avengers), 'Omgurku camps keep no band');

  // An off-screen catch is a contest. Force each roll through the shared rnd seam.
  const seeded = combatDeps.rnd;
  const riderRows = () => Object.values(pora.debugSnapshot().zones).flatMap(zone => zone.camps.flatMap(camp => camp.hunters)).filter(h => h.role === 'avenger');
  combatDeps.rnd = () => cfg.avengers.riderLossChance / 2; // Below riderLossChance: the quarry kills a rider and escapes.
  for (let i = 0; i < 400 && pora.debugSnapshot().avengerLosses === 0; i++) tick(4.1);
  debug = pora.debugSnapshot();
  assert(debug.avengerLosses > 0, 'a cornered Omgurku can kill an Avenger');
  assert.equal(debug.avengerKills, 0, 'the quarry that kills a rider gets away');
  assert(riderRows().some(rider => rider.activity === 'slain'), 'the dead rider is marked slain');
  assert(debug.avengerEscapes >= debug.avengerLosses, 'a rider loss also counts as an escape');
  combatDeps.rnd = () => cfg.avengers.riderLossChance + cfg.avengers.quarryEscapeChance / 2; // Escape band: nobody dies.
  const lossesBefore = debug.avengerLosses, escapesBefore = debug.avengerEscapes;
  for (let i = 0; i < 400 && pora.debugSnapshot().avengerEscapes === escapesBefore; i++) tick(4.1);
  debug = pora.debugSnapshot();
  assert(debug.avengerEscapes > escapesBefore, 'a travelling Omgurku can simply escape');
  assert.equal(debug.avengerLosses, lossesBefore);
  assert.equal(debug.avengerKills, 0);
  // An escapee only gets a short reprieve before the band rides it down again.
  const escapedZone = ZONES.find(zone => pora.debugSnapshot().zones[zone].camps.find(camp => camp.avengers).avengers.lastEscapeId);
  const bandOf = () => pora.debugSnapshot().zones[escapedZone].camps.find(camp => camp.avengers).avengers;
  const escapedId = bandOf().lastEscapeId;
  assert(escapedId, 'the band reports which quarry got away');
  combatDeps.rnd = seeded;
  for (let i = 0; i < 5; i++) { tick(0.21); assert.notEqual(bandOf().quarryId, escapedId, 'the escapee is left alone during its reprieve'); }

  day += 2; // New day: escapees are fair game again and slain riders are replaced.
  tick(0.21);
  assert(riderRows().every(rider => rider.activity !== 'slain'), 'slain Avengers are replaced after a couple of days');
  assert.equal(riderRows().length, ZONES.length * cfg.avengers.riders);

  // Ride through the day: travelling Omgurku get chased down and slain off-screen.
  const zoneId = ZONES[0];
  for (let i = 0; i < 400 && pora.debugSnapshot().avengerKills === 0; i++) tick(4.1);
  debug = pora.debugSnapshot(); // Any of the four single-camp maps may produce the first catch; don't require one selected zone.
  assert(debug.avengerKills > 0, 'Avengers kill a travelling Omgurku');
  const slain = Object.values(omg.debugSnapshot().zones).flatMap(zone => zone.camps.flatMap(camp => camp.hunters)).filter(h => h.activity === 'slain');
  assert(slain.length >= 1, 'the slain Omgurku is marked dead in its own camp runtime');
  const travellers = ZONES.flatMap(zone => omg.travellingHunters(zone, 0));
  assert(travellers.every(hunter => !hunter.slain), 'a slain hunter is never offered as a traveller again');
  assert(/avengers-slew/.test(debug.lastReason) || debug.avengerKills > 0);

  // No daily limit: a band keeps hunting all day. Off-screen victims are replaced later.
  for (let i = 0; i < 300; i++) tick(4.1);
  const perBand = () => Object.values(pora.debugSnapshot().zones).map(zone => zone.camps.find(camp => camp.avengers).avengers.kills);
  assert(perBand().some(kills => kills > 1), `a band makes several kills in one day (${perBand()})`);
  const slainCount = () => Object.values(omg.debugSnapshot().zones).flatMap(zone => zone.camps.flatMap(camp => camp.hunters)).filter(h => h.activity === 'slain').length;
  const killsBefore = pora.debugSnapshot().avengerKills; // Lifetime kill count includes residents replaced after prior game days.
  assert(slainCount() > 0 && slainCount() <= killsBefore, 'the outstanding slain population cannot exceed lifetime Avenger kills');
  const slainIdsBefore = new Set(Object.values(omg.debugSnapshot().zones).flatMap(zone =>
    zone.camps.flatMap(camp => camp.hunters.filter(h => h.activity === 'slain').map(h => `${camp.id}:${h.index}`)))); // Follow exact victim slots rather than comparing cumulative kills with live deaths.
  day += 2;
  tick(0.21);
  const slainIdsAfter = new Set(Object.values(omg.debugSnapshot().zones).flatMap(zone =>
    zone.camps.flatMap(camp => camp.hunters.filter(h => h.activity === 'slain').map(h => `${camp.id}:${h.index}`))));
  assert([...slainIdsBefore].some(id => !slainIdsAfter.has(id)), 'slain residents are replaced in their camp slots after a couple of days');

  // Outnumbered: if the quarry's group is bigger than the band, the riders
  // break off and ride home to regroup instead of engaging.
  const groupRadius = cfg.avengers.groupRadiusTiles;
  cfg.avengers.groupRadiusTiles = 0; // Give a band a target before broadening the group's radius; otherwise it correctly refuses outnumbering upfront.
  let pursuing = null;
  for (let i = 0; i < 400 && !pursuing; i++) {
    tick(0.21);
    pursuing = ZONES.find(zone => omg.huntersNear(zone, 48, 48, 500) > cfg.avengers.riders
      && pora.debugSnapshot().zones[zone].camps.find(camp => camp.avengers).avengers.quarryId);
  }
  assert(pursuing, 'a band can lock a quarry in a zone with more rival hunters than its riders');
  const pursuer = () => pora.debugSnapshot().zones[pursuing].camps.find(camp => camp.avengers);
  const withdrawalsBefore = pora.debugSnapshot().avengerWithdrawals;
  cfg.avengers.groupRadiusTiles = 500; // The entire zone becomes the quarry's group, now larger than the selected band.
  tick(0.21);
  assert(pora.debugSnapshot().avengerWithdrawals > withdrawalsBefore, 'an outnumbered band withdraws');
  assert.equal(pursuer().avengers.retreating, true);
  assert.equal(pursuer().avengers.quarryId, null, 'it drops the quarry');
  assert(pursuer().hunters.filter(h => h.role === 'avenger').every(h => h.activity === 'withdraw'), 'every rider rides home');
  hour += cfg.avengers.retreatHours + 0.1;
  for (let i = 0; i < 20; i++) tick(4.1);
  assert.equal(pursuer().avengers.retreating, false, 'the band regroups after retreatHours');
  assert(ZONES.every(zone => !pora.debugSnapshot().zones[zone].camps.find(camp => camp.avengers).avengers.quarryId), 'a band never picks a quarry whose group outnumbers it');
  cfg.avengers.groupRadiusTiles = groupRadius;
  hour = 12;

  // An optional killsPerDay cap still holds when configured.
  cfg.avengers.killsPerDay = 1; // Same object the runtime loaded.
  day += 1;
  const capStart = perBand();
  for (let i = 0; i < 300; i++) tick(4.1);
  assert(perBand().every((kills, i) => kills - capStart[i] <= 1), `a configured daily cap holds (${capStart} -> ${perBand()})`);
  cfg.avengers.killsPerDay = 0;

  // Only hunters away from camp count as travelling; nobody travels at night.
  for (const traveller of ZONES.flatMap(zone => omg.travellingHunters(zone, 8))) {
    assert(['hunt-den', 'wander', 'investigate'].includes(traveller.activity));
    const center = traveller.camp.center;
    assert(Math.hypot(traveller.x - center.col, traveller.y - center.row) >= 8);
  }
  hour = 23;
  tick(0.21);
  assert.equal(omg.travellingHunters(zoneId, 0).length, 0, 'sleeping Omgurku are not travelling');
  assert(Object.values(pora.debugSnapshot().zones).every(zone => zone.camps.every(camp => !camp.avengers?.quarryId)), 'bands stand down at night');
  hour = 12;

  // Near the player, riders materialize mounted, tougher and faster.
  // Long-running stochastic off-screen battles may leave the first Avenger dead.
  // Materialization must be tested on a *living* rider, not a valid slain body
  // that the production planner rightly refuses to spawn.
  const liveRiderSite = ZONES.map(mapId => ({ // Uses the first surviving rider across all generated camps.
    mapId,
    camp: pora.debugSnapshot().zones[mapId].camps.find(camp => camp.avengers),
  })).flatMap(entry => (entry.camp?.hunters || []).filter(hunter => hunter.role === 'avenger' && hunter.activity !== 'slain')
    .map(rider => ({ mapId: entry.mapId, rider }))).at(0);
  assert(liveRiderSite, 'at least one living Avenger remains to test native materialization');
  currentArea = liveRiderSite.mapId;
  combatDeps.player.x = liveRiderSite.rider.x * combatDeps.TILE;
  combatDeps.player.y = liveRiderSite.rider.y * combatDeps.TILE;
  tick(0.21); await flush();
  const riderBuild = builds.find(build => build.opts.extra.isTribeAvenger);
  assert(riderBuild, 'a nearby Avenger materializes through BanditCombat');
  assert.equal(riderBuild.opts.mountSpecies, 'nazgraku');
  assert.equal(riderBuild.opts.nameOverride, 'Porakaneki Avenger');
  const rolledRider = pora.debugSnapshot().zones[currentArea].camps
    .find(camp => camp.id === riderBuild.opts.extra.porakanekiCampId)?.hunters
    .find(hunter => hunter.role === 'avenger' && hunter.index === riderBuild.opts.extra.porakanekiHunterIndex && hunter.dangerTier != null);
  assert(rolledRider, 'the Avenger danger roll is visible in mobile diagnostics');
  assert.equal(riderBuild.tier, rolledRider.dangerTier);
  assert.equal(riderBuild.opts.defOverride.weaponMetalKey, rolledRider.weaponMetal);
  const progressionCamp = { center: { col: 2, row: 2 }, zoneState: { view: { entry: { x: 2, y: 2 } } } }; // Fixed geography for paired Town Value samples.
  const samples = (runtime, value, role) => {
    townValue = value;
    return Array.from({ length: 256 }, (_, i) => {
      const hunter = { id: 'progression-test:' + i, camp: progressionCamp, role };
      const tier = runtime.__test.hunterCombatTier(hunter, {});
      assert(tier >= 0 && tier <= 7);
      const metal = runtime.__test.hunterCombatMetal(hunter, tier);
      assert(combatDeps.VERDIGRIS_METAL_KEYS.includes(metal));
      assert.equal(runtime.__test.hunterCombatMetal(hunter, 7), metal, 'rig rebuild must not change metal');
      return { tier, metal: combatDeps.VERDIGRIS_METAL_KEYS.indexOf(metal) };
    });
  };
  for (const [runtime, role] of [[pora, 'resident'], [omg, 'resident'], [pora, 'avenger']]) {
    const early = samples(runtime, 0, role), late = samples(runtime, 12, role);
    assert(late.reduce((sum, roll) => sum + roll.tier, 0) > early.reduce((sum, roll) => sum + roll.tier, 0), 'Town Value raises average tribal danger');
    assert(late.every((roll, i) => roll.tier >= early[i].tier), 'same seeded quantiles follow the increasing world curve');
    assert(late.reduce((sum, roll) => sum + roll.metal, 0) > early.reduce((sum, roll) => sum + roll.metal, 0), 'higher danger also favors rarer weapon metals');
  }
  const nearby = samples(pora, 0, 'resident');
  const mounted = samples(pora, 0, 'avenger');
  assert(mounted.every((roll, i) => roll.tier >= nearby[i].tier), 'Avenger bias shifts the same danger quantiles upward');
  const survivor = { id: 'survivor', camp: progressionCamp };
  townValue = 0;
  const originalTier = pora.__test.hunterCombatTier(survivor, {});
  townValue = 12;
  assert.equal(pora.__test.hunterCombatTier(survivor, {}), originalTier, 'existing resident does not level up when the town grows');
  townValue = 0;
  assert.equal(riderBuild.opts.extra.tribeId, 'porakaneki', 'riders fight Omgurku through the shared rival-tribe ecology');
  assert(builds.filter(build => !build.opts.extra.isTribeAvenger).every(build => !build.opts.mountSpecies), 'ordinary hunters stay on foot');

  // On screen, a withdrawing rider disengages from the shared ecology fight
  // (the Omgurku may still give chase).
  const T = combatDeps.TILE;
  const live = (id, extra) => ({ id, x: combatDeps.player.x, y: combatDeps.player.y, health: 20, maxHealth: 20, areaId: currentArea, isBandit: true, isTribeHunter: true, def: {}, ...extra });
  const riderEntity = live('rider', { tribeId: 'porakaneki', isTribeAvenger: true, _porakanekiPlannerControlled: true });
  const omgEntity = live('omg', { tribeId: 'omgurku', x: combatDeps.player.x + T, _porakanekiPlannerControlled: true });
  hostileObjects.add(riderEntity); hostileObjects.add(omgEntity);
  pora.__test.updateChunkEcology();
  assert.equal(riderEntity._chunkCombatTarget, omgEntity, 'an engaged rider fights the Omgurku');
  riderEntity._avengerRetreating = true;
  pora.__test.updateChunkEcology();
  assert.equal(riderEntity._chunkCombatTarget, null, 'a withdrawing rider breaks off');
  assert.equal(omgEntity._chunkCombatTarget, riderEntity, 'the Omgurku can still chase it');
  hostileObjects.delete(riderEntity); hostileObjects.delete(omgEntity);

  // Run the production temporary-locale finder and tribe placement policy,
  // not only fakeStamp: the actual camps must occupy opposite ends on square,
  // portrait and landscape wilderness maps, including after regeneration.
  contextWindow.WildernessObjectFootprints = require('../docs/js/wilderness-object-footprints.js'); // The real temporary-camp test uses the same rock footprint helper as browser production.
  const realPlacementContext = vm.createContext({ window: contextWindow, globalThis: contextWindow, console, Math, Set, Map, Object, Date }); // Shared window permits the real placement modules to replace the earlier test-only stamper.
  contextWindow.WildernessPlacementRules = require('../docs/js/wilderness-placement-rules.js');
  vm.runInContext(read('docs/js/temporary-locales.js'), realPlacementContext);
  vm.runInContext(read('docs/js/porakaneki-camp-placement-policy.js'), realPlacementContext);
  for (const { cols, rows } of [{ cols: 96, rows: 96 }, { cols: 64, rows: 96 }, { cols: 96, rows: 64 }]) {
    const zone = ZONES[0]; // A single test zone is regenerated repeatedly while the other zone states remain intact.
    const layout = makeLayout(); // Fresh map reference exercises the production regeneration path.
    layout.cols = cols;
    layout.rows = rows;
    layout.tiles = layout.tiles.filter(tile => tile.c < cols && tile.r < rows);
    layout.dens = [{ id: 'animalDen_placement', x: Math.floor(cols / 2), y: Math.floor(rows / 2), w: 3, h: 3 }];
    zoneLayouts.set(zone, layout);
    pora.ensureZoneState(zone);
    omg.ensureZoneState(zone);
    const poraSite = pora.occupiedSites(zone)[0]; // Porakaneki's first occupied site is its only hunting camp.
    const omgSite = omg.occupiedSites(zone)[0]; // Omgurku's first occupied site is its only hunting camp.
    assert.equal(pora.debugSnapshot().zones[zone].smallCampCount, 1, `Porakaneki single-camp count after regeneration on ${cols}x${rows}`);
    assert.equal(omg.debugSnapshot().zones[zone].smallCampCount, 1, `Omgurku single-camp count after regeneration on ${cols}x${rows}`);
    assert(poraSite && omgSite, 'both rival hunting camps received a legal site');
    const longAxisDistance = cols >= rows ? omgSite.x - poraSite.x : omgSite.y - poraSite.y; // Positive and broad separation along the map's long axis.
    assert(longAxisDistance > Math.max(cols, rows) / 2, `real opposing-end placement on ${cols}x${rows}`);
    const poraChunks = new Set(pora.reservedCampChunks(zone)); // Includes Porakaneki's seasonal chief reservation.
    const omgChunks = new Set(omg.reservedCampChunks(zone)); // Includes Omgurku's seasonal chief reservation.
    // The chiefs are never here in the same season and share one site; hunting camps stay apart.
    const chunksOf = site => {
      const size = pora.debugSnapshot().chunkSizeTiles, keys = [];
      for (let y = Math.floor(site.y / size); y <= Math.floor((site.y + site.h - 1) / size); y++)
        for (let x = Math.floor(site.x / size); x <= Math.floor((site.x + site.w - 1) / size); x++) keys.push(x + ',' + y);
      return keys;
    };
    assert(chunksOf(poraSite).every(chunk => !omgChunks.has(chunk)) && chunksOf(omgSite).every(chunk => !poraChunks.has(chunk)),
      'rival hunting camps never share a streamed wilderness chunk with the other tribe');
  }

  // In heavily obstructed wilderness, both tribes still get their minimum
  // legal 2x2 outpost when a normal 13x13 footprint cannot be accommodated.
  combatDeps.WATERWAY_TYPES.add('river');
  const blockedZoneId = ZONES[0]; // Regenerate one more map with deterministic scattered impassable water.
  const blockedLayout = makeLayout(); // Retains a few legal 2x2 clearings but no regular full-sized camp site.
  for (const tile of blockedLayout.tiles) {
    if ((tile.c * 97 + tile.r * 131 + 3 * 47) % 31 < 5) tile.type = 'river';
  }
  zoneLayouts.set(blockedZoneId, blockedLayout);
  pora.ensureZoneState(blockedZoneId);
  omg.ensureZoneState(blockedZoneId);
  assert.equal(pora.debugSnapshot().zones[blockedZoneId].smallCampCount, 1, 'Porakaneki minimum camp survives obstructed regeneration');
  assert.equal(omg.debugSnapshot().zones[blockedZoneId].smallCampCount, 1, 'Omgurku minimum camp survives obstructed regeneration');
  const fallbackPora = pora.occupiedSites(blockedZoneId)[0]; // Fallback site's real footprint, not an assumed 13x13 locale.
  const fallbackOmg = omg.occupiedSites(blockedZoneId)[0]; // Companion fallback site on the opposite edge.
  assert(fallbackPora && fallbackOmg && fallbackPora.x < fallbackOmg.x, 'real compact/tent-only recovery preserves opposite-end ordering');
  assert([...new Set(pora.reservedCampChunks(blockedZoneId))].every(chunk => !new Set(omg.reservedCampChunks(blockedZoneId)).has(chunk)),
    'fallback camps still enforce exclusive stream chunks');

  // A casualty must remove only that cohort's party, leaving the other
  // independent patrols untouched. When the existing replacement timer
  // restores the missing hunter, its original party reforms at the same camp.
  const casualtyZoneId = ZONES[1]; // Omgurku has a two-hunter last cohort here in the fixed cycle-1 fixture.
  zoneLayouts.set(casualtyZoneId, makeLayout()); // Fresh layout clears earlier battle losses without increasing physical camp count.
  pora.ensureZoneState(casualtyZoneId);
  omg.ensureZoneState(casualtyZoneId);
  currentArea = 'town'; // Keep test casualties abstract so slayHunter exercises normal off-screen replacement.
  tick(0.21);
  const intactCohorts = omg.debugSnapshot().zones[casualtyZoneId].camps.find(camp => camp.kind === 'small').cohortSizes; // Expected membership after regeneration.
  const casualtyCohort = intactCohorts.findIndex((size, index) => size === 2 && index > 0); // A minimum-sized patrol with no spare members.
  assert(casualtyCohort >= 0, 'the test fixture includes an independent two-member Omgurku party');
  const victim = omg.travellingHunters(casualtyZoneId, 0).find(hunter => hunter.cohortIndex === casualtyCohort); // A real resident rather than an Avenger or cloned test-only character.
  assert(victim, 'the casualty is an actual resident');
  townValue = 0;
  const oldTier = omg.__test.hunterCombatTier(victim, {}); // Give this real resident an already-rolled build before death.
  const oldMetal = omg.__test.hunterCombatMetal(victim, oldTier);
  const oldGeneration = victim.combatGeneration || 0;
  assert.equal(victim.combatMetalKey, oldMetal);
  assert(omg.slayHunter(victim, 'independent-party-regression'), 'one cohort hunter can die off-screen');
  tick(0.21);
  const reducedParties = omg.debugSnapshot().zones[casualtyZoneId].camps.find(camp => camp.kind === 'small').huntingParties;
  assert.equal(reducedParties.length, intactCohorts.length - 1, 'only the affected two-hunter party dissolves after a death');
  assert(reducedParties.every(party => party.cohortIndex !== casualtyCohort), 'other cohorts do not borrow the surviving hunter');
  day += 2;
  tick(0.21);
  const revivedCamp = omg.debugSnapshot().zones[casualtyZoneId].camps.find(camp => camp.kind === 'small');
  assert.equal(victim.combatGeneration, oldGeneration + 1, 'replacement receives a new combat seed');
  assert.equal(victim.combatTier, null, 'replacement cannot inherit the deceased hunter\'s danger tier');
  assert.equal(victim.combatMetalKey, null, 'replacement cannot inherit the deceased hunter\'s weapon metal');
  townValue = 12;
  const replacementTier = omg.__test.hunterCombatTier(victim, {});
  const replacementMetal = omg.__test.hunterCombatMetal(victim, replacementTier);
  assert(replacementTier >= 0 && replacementTier <= 7);
  assert(combatDeps.VERDIGRIS_METAL_KEYS.includes(replacementMetal));
  townValue = 0;
  assert.equal(revivedCamp.huntingParties.length, intactCohorts.length, 'a replaced hunter restores the missing independent patrol');
  assert.equal(revivedCamp.residents, intactCohorts.reduce((sum, n) => sum + n, 0), 'off-screen casualty does not change the target total population');
  assert.equal(omg.debugSnapshot().zones[casualtyZoneId].smallCampCount, 1, 'casualty replacement never builds an additional physical camp');

  // Validate the shipped schedule separately, using the real shared planner.
  cfg.behavior.intermittentExpeditions = true;
  omgurkuCfg.behavior.intermittentExpeditions = true;
  const counts = [0, 0, 0, 0]; // Neither, Porakaneki only, Omgurku only, both.
  for (let d = 0; d < 400; d++) for (const zone of ZONES) for (const h of [6, 10, 14, 18]) {
    const plan = pora.__test.zoneExpedition(zone, d, h, 1);
    counts[(plan.porakaneki ? 1 : 0) + (plan.omgurku ? 2 : 0)]++;
    assert.deepEqual(omg.__test.zoneExpedition(zone, d, h + 3.9, 1), plan, 'both tribes share a stable four-hour schedule');
  }
  const total = counts.reduce((sum, n) => sum + n, 0);
  [0.5, 0.2, 0.2, 0.1].forEach((expected, i) =>
    assert(Math.abs(counts[i] / total - expected) < 0.035, 'seeded distribution remains near intended weights'));
  for (const h of [0, 5.9, 22, 23.9]) {
    const plan = pora.__test.zoneExpedition(ZONES[0], day, h, 1);
    assert(!plan.porakaneki && !plan.omgurku, 'no scheduled expedition overnight');
  }
  const beforeSchedule = pora.debugSnapshot(); // Population and sites must survive schedule changes.
  let sawExpedition = false, sawQuiet = false;
  for (const h of [6, 10, 14, 18, 6, 10, 14, 18]) {
    if (h === 6) day++;
    hour = h;
    tick(4.1); // Remote camps use the existing coarse planner.
    for (const runtime of [pora, omg]) {
      const snapshot = runtime.debugSnapshot();
      for (const zone of ZONES) {
        const camps = snapshot.zones[zone].camps;
        const partyCount = camps.reduce((sum, camp) => sum + camp.huntingParties.length, 0);
        assert(partyCount <= 1, 'at most one hunting party per tribe and zone');
        sawExpedition ||= partyCount > 0;
        for (const camp of camps) {
          const plan = camp.expedition;
          if (plan.scheduledCohort < 0) {
            assert.equal(camp.huntingParties.length, 0, 'off-duty camp has no den patrol');
            sawQuiet = true;
          }
          assert(camp.huntingParties.every(p => p.cohortIndex === plan.scheduledCohort), 'only the chosen cohort leaves camp');
          if (camp.avengers && !plan.avengersAllowed && !camp.avengers.retreating) {
            assert.equal(camp.avengers.quarryId, null, 'off-duty band abandons abstract quarry selection');
            assert(camp.hunters.filter(hunter => hunter.role === 'avenger' && hunter.activity !== 'slain').every(hunter => hunter.activity === 'camp'), 'off-duty riders go home');
          }
          if (runtime === pora) assert.equal(camp.residents, beforeSchedule.zones[zone].camps.find(c => c.id === camp.id).residents);
        }
      }
    }
  }
  assert(sawExpedition && sawQuiet, 'the production planner exercises both quiet and expedition windows');
  // Exercise an actual open -> quiet transition with abstract movement, not
  // just the number of party records. Keep the calendar fixed while they walk.
  const returnZone = ZONES[0]; // Stable fixture zone used for a seeded quiet-window search.
  let activeWindow, quietWindow;
  for (let d = day + 1; d < day + 100 && !quietWindow; d++) {
    for (const h of [6, 10, 14, 18]) {
      const plan = pora.__test.zoneExpedition(returnZone, d, h, 1);
      if (plan.omgurku && !plan.porakaneki) activeWindow = { day: d, hour: h };
      else if (plan.porakaneki || plan.omgurku) continue; // Avoid losing the fixture quarry to concurrent Porakaneki sorties.
      else if (activeWindow) { quietWindow = { day: d, hour: h }; break; }
    }
  }
  assert(activeWindow && quietWindow, 'fixture finds successive active and quiet windows');
  day = activeWindow.day; hour = activeWindow.hour;
  zoneLayouts.set(returnZone, makeLayout()); // Fresh cohorts; prior casualty tests deliberately killed some of the old roster.
  pora.ensureZoneState(returnZone);
  omg.ensureZoneState(returnZone);
  for (let i = 0; i < 35; i++) tick(4.1);
  const beforeRecall = [pora, omg].map(runtime => runtime.debugSnapshot().zones[returnZone].camps);
  assert(beforeRecall.some(camps => camps.some(camp => camp.huntingParties.length > 0)), 'an actual party is out before recall');
  // Before either tribe's planner updates, a recalled quarry is no longer
  // eligible to the earlier-running Porakaneki band.
  const priorTravellers = omg.travellingHunters(returnZone, 0);
  assert(priorTravellers.length > 0, 'test has a real travelling Omgurku to invalidate');
  day = quietWindow.day; hour = quietWindow.hour;
  assert(priorTravellers.every(hunter => !omg.isTravellingHunter(hunter, 0)), 'owning tribe schedule invalidates stale quarry records before its tick');
  assert.equal(omg.travellingHunters(returnZone, 0).length, 0, 'recall stops exposing stale travellers immediately');
  tick(0.21);
  for (const runtime of [pora, omg]) {
    assert(runtime.debugSnapshot().zones[returnZone].camps.every(camp => camp.huntingParties.length === 0), 'quiet window recalls every expedition');
  }
  for (let i = 0; i < 60; i++) tick(4.1);
  for (const runtime of [pora, omg]) for (const camp of runtime.debugSnapshot().zones[returnZone].camps) {
    const living = camp.hunters.filter(hunter => hunter.activity !== 'slain' && hunter.health !== 0);
    assert(living.every(hunter => Math.hypot(hunter.x - camp.center.col, hunter.y - camp.center.row) <= 12.5),
      'off-duty abstract residents return to the camp social radius plus open-point fallback');
  }
  console.log('Porakaneki Avengers regression checks passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
