#!/usr/bin/env node
'use strict';

// Integration tests for the NPC Agenda + Activity Planner redesign:
// js/npc-agenda.js + npc-activities.js + npc-social-stimuli.js +
// npc-activity-planner.js loaded together in one sandbox, driven the same
// way npc-scheduling.js's resolveNpcScheduleTarget bridge and game.js's
// makeNpcWalker actually call them. Covers the invariants the design doc's
// own "Validation / Tests" section calls out: a broken/missing destination
// never freezes an already-spawned NPC, a not-yet-loaded area is treated
// differently from genuinely invalid content, breaks route through free
// time, relationship-aware `socialize` picks correctly, station/opportunity
// choices are deterministic (not flickering frame to frame), and a strong
// nearby social stimulus can pull a `duty` activity away but never a
// `critical` one.
//
// World/station knowledge is faked with plain Maps/arrays rather than the
// real npc-scheduling.js station registry — these modules only need the
// shape (resolveNpcStationTarget/findStationsByRole's contract), not the
// real map data, and faking it keeps this test fast and self-contained.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

let mockHour = 10, mockWeekday = 'Anan', mockNowMs = 1000;
const loggedMessages = [];
const sandbox = {
  console,
  performance: { now: () => mockNowMs },
  window: {
    CalendarSystem: { getHour: () => mockHour, currentWeekdayName: () => mockWeekday },
    __farmLog: (msg, level) => loggedMessages.push({ msg, level: level || 'info' }),
    MusicMinigame: { state: null },
  },
};
vm.createContext(sandbox);
for (const f of ['docs/js/npc-agenda.js', 'docs/js/npc-activities.js', 'docs/js/npc-social-stimuli.js', 'docs/js/npc-activity-planner.js']) {
  vm.runInContext(fs.readFileSync(f, 'utf8'), sandbox, { filename: f });
}
const { NpcAgenda: Agenda, NpcActivities: Activities, NpcSocialStimuli: Stimuli, NpcActivityPlanner: Planner } = sandbox.window;
const plain = x => JSON.parse(JSON.stringify(x));

const gameSource = fs.readFileSync('docs/game.js', 'utf8'); // Startup-order contract: area getters are injected into planner/social systems during game.js boot.
const currentAreaDeclaration = gameSource.indexOf("let currentArea = 'farm';"); // Canonical active-area declaration must precede any getter handoff.
const plannerInitIndex = gameSource.indexOf('window.NpcActivityPlanner.init({'); // Earliest planner handoff that exposes getCurrentArea to polling wrappers.
assert(currentAreaDeclaration >= 0 && plannerInitIndex >= 0 && currentAreaDeclaration < plannerInitIndex,
  'game.js initializes currentArea before NPC planner/social runtimes can observe getCurrentArea');

// ── fake world: stations, building-scene loading, walkers ──────────────
const stationsById = new Map();
function resolveNpcStationTarget(id) { const s = stationsById.get(id); return s ? { ...s, stationId: s.id } : null; }
function findStationsByRole(role, { area } = {}) {
  const out = [];
  for (const s of stationsById.values()) {
    if (!s.roles?.includes(role)) continue;
    if (area && s.area !== area) continue;
    out.push({ ...s, stationId: s.id });
  }
  return out;
}
function isBuildingArea(area) { return /^map_i_/.test(area || ''); }
const loadedBuildingAreas = new Set();
const loadBuildingSceneCalls = [];
function loadBuildingScene(area) { loadBuildingSceneCalls.push(area); }
function normalizeNpcArea(area) { return area || 'town'; }
const buildingScenes = { has: area => loadedBuildingAreas.has(area) };

let walkers = [];
function findNpcWalker(id) { return walkers.find(w => w.rec?.id === id) || null; }
function listNpcWalkersInArea(area) { return walkers.filter(w => w.area === area); }
function makeWalker(rec, area, x, z, extra) {
  return { rec, area, root: { position: { x, z } }, currentScheduleTarget: null, ...extra };
}

Activities.init({ resolveNpcStationTarget, findStationsByRole, isBuildingArea, buildingScenes, loadBuildingScene, normalizeNpcArea, findNpcWalker, listNpcWalkersInArea });
Planner.init({ calendar: { day: 14, time01: 0.5 }, getCurrentArea: () => mockCurrentArea, findNpcWalker, listNpcWalkersInArea, findStationsByRole, resolveNpcStationTarget });
Stimuli.init({ getPlayerPosition: () => mockPlayerPos, getCurrentArea: () => mockCurrentArea });
let mockCurrentArea = 'town';
let mockPlayerPos = { x: 0, z: 0 };

// ── A: no-agenda NPC, pre-spawn, working legacy schedule → passes straight through ──
{
  const rec = { id: 'plain_npc' };
  const legacyTarget = { area: 'town', c: 5, r: 5, activity: 'idle' };
  const result = Planner.resolveNpcTarget(rec, { legacyResolve: () => legacyTarget, hasExistingWalker: false });
  assert.equal(result, legacyTarget, 'no agenda + pre-spawn just returns whatever the legacy resolver says, unmodified');
}

// ── B: genuinely no schedule content at all, never spawned → stays null (dormant/quest-gated NPCs must not start spawning) ──
{
  const rec = { id: 'dormant_npc' };
  const result = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: false });
  assert.equal(result, null, 'pre-spawn + legacy resolver has nothing → null, exactly like today (spawnScheduledNpcs keeps deferring/never spawns)');
}

// ── C: an already-spawned NPC whose legacy schedule momentarily matches nothing → never freezes ──
{
  const rec = { id: 'gap_npc' };
  walkers.push(makeWalker(rec, 'town', 10.5, 10.5));
  mockCurrentArea = 'somewhere-else'; // off-screen: exercises the cheap wander-only free-time path
  const result = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  assert(result, 'an existing walker must always get a non-null target, even with no agenda and a legacy-schedule gap');
  assert.equal(result.area, 'town', 'free time never relocates an NPC to a different area');
  assert.equal(result.plannerSource, 'activity-failure-fallback');
  assert.equal(result.obligation, 'leisure');
}

// ── D: authored destinationRole with no matching station anywhere → logs loudly, still never freezes ──
{
  const rec = { id: 'kzubug_broken_role_test', agenda: [{ id: 'work', activity: 'work', obligation: 'duty', window: ['00:00', '23:59'], destinationRole: 'bronzeworks-anvil' }] };
  walkers.push(makeWalker(rec, 'smithy_area', 3.5, 3.5));
  mockCurrentArea = 'elsewhere';
  const before = loggedMessages.length;
  const result = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  assert(result, 'a missing destinationRole must fall through to free-time/wander, never a bare null');
  assert.equal(result.area, 'smithy_area');
  assert.equal(result.plannerSource, 'activity-failure-fallback');
  const newLogs = loggedMessages.slice(before);
  assert(newLogs.some(l => l.level === 'warn' && /ACTIVITY_UNAVAILABLE/.test(l.msg) && /bronzeworks-anvil/.test(l.msg)),
    'the exact design-doc Kzubug/bronzeworks-anvil scenario logs a loud, specific diagnostic — ' + JSON.stringify(newLogs));
}

// ── E: destinationRole with a real matching station → READY at that station ──
{
  stationsById.set('bench_1', { id: 'bench_1', label: 'Bench', area: 'town', c: 20, r: 20, pose: 'sit', roles: ['sit'] });
  const rec = { id: 'sitter', agenda: [{ id: 'sitbeat', activity: 'goToRole', obligation: 'plan', window: ['00:00', '23:59'], destinationRole: 'sit', destinationArea: 'town' }] };
  walkers.push(makeWalker(rec, 'town', 1, 1));
  const result = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  assert.equal(result.stationId, 'bench_1');
  assert.equal(result.plannerStatus, 'READY');
  assert.equal(result.plannerSource, 'agenda');
  assert.equal(result.obligation, 'plan');
}

// ── F: WAITING_FOR_WORLD vs pre-spawn null — the same unloaded-area beat behaves differently depending on hasExistingWalker ──
{
  const rec = { id: 'waiter', agenda: [{ id: 'w', activity: 'goToRole', obligation: 'duty', window: ['00:00', '23:59'], destinationRole: 'anvil', destinationArea: 'map_i_unloaded' }] };
  const liveResult = (() => {
    walkers.push(makeWalker(rec, 'town', 1, 1));
    mockCurrentArea = 'elsewhere';
    return Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  })();
  assert(liveResult, 'an existing walker keeps a valid position while waiting for the world to load');
  assert(loadBuildingSceneCalls.includes('map_i_unloaded'), 'the unloaded area gets warmed up, same as the legacy resolver already did for missing stationIds');
  assert(loggedMessages.some(l => l.level === 'info' && /WAITING_FOR_WORLD/.test(l.msg)), 'WAITING_FOR_WORLD logs at info, not warn — it is not an authoring bug');

  const preSpawnResult = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: false });
  assert.equal(preSpawnResult, null, 'pre-spawn: still null, letting spawnScheduledNpcs/_retrySpawnDeferredNpcs keep retrying instead of popping in at a wander tile');
}

// ── F2: an agenda NPC whose only eligible beat at boot is a pure free-time beat still gets a real spawn position (never defers forever) ──
// Free time/wander fundamentally needs an existing walker to resolve around
// (nothing to "wander near" without a current position), so it can never by
// itself produce a pre-spawn result. legacyResolve is the safety net: every
// converted NPC keeps its original scheduleHooks (defaultStationId etc.)
// specifically so this can never happen for real.
{
  const rec = {
    id: 'freetime_only_npc',
    agenda: [{ id: 'unstructured', activity: 'break', obligation: 'leisure', window: ['00:00', '23:59'] }],
  };
  const fallbackTarget = { area: 'town', c: 4, r: 4, stationId: 'station_home', activity: 'home' };
  const noFreeTimeResult = Planner.resolveNpcTarget(rec, { legacyResolve: () => fallbackTarget, hasExistingWalker: false });
  assert.equal(noFreeTimeResult, fallbackTarget, 'pre-spawn falls back to legacyResolve (the retained scheduleHooks safety net) instead of returning null, since free time alone cannot produce a bootstrap position');

  const noFallbackEither = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: false });
  assert.equal(noFallbackEither, null, 'and if there truly is no fallback at all, it still correctly stays null rather than inventing one — this is the case an author must give a defaultStationId for');
}

// ── G: break → free time, always resolves to a recognizable, valid opportunity ──
{
  stationsById.set('smithy_bench', { id: 'smithy_bench', label: 'Bench', area: 'smithy', c: 9, r: 9, pose: 'sit', roles: ['sit'] });
  const sloomiRec = { id: 'sloomi' };
  walkers.push(makeWalker(sloomiRec, 'smithy', 9.2, 8.8, { currentScheduleTarget: { obligation: 'plan' } }));
  const rec = { id: 'kzubug_break_test', agenda: [{ id: 'lunch-break', activity: 'break', obligation: 'leisure', window: ['00:00', '23:59'] }] };
  walkers.push(makeWalker(rec, 'smithy', 8.5, 8.5));
  mockCurrentArea = 'smithy'; // visible — exercises the full sit/chat/wander scoring, not just the cheap off-screen path
  const result = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  assert.equal(result.plannerStatus, 'READY');
  assert.equal(result.beatId, 'lunch-break');
  assert.equal(result.obligation, 'leisure');
  const looksLikeSit = result.stationId === 'smithy_bench';
  const looksLikeChat = result.id === 'chat-with-sloomi';
  const looksLikeWander = result.id === 'freetime-wander';
  assert(looksLikeSit || looksLikeChat || looksLikeWander, `break resolved to an unrecognized target: ${JSON.stringify(result)}`);
}

// ── H: socialize — relationship-aware live scoring (replaces the old presenceChoices precompiled-rule hack) ──
{
  stationsById.set('family_stool', { id: 'family_stool', label: 'Family Stool', area: 'carpenters', c: 13, r: 9, pose: 'sit', roles: [] });
  stationsById.set('inn_stool', { id: 'inn_stool', label: 'Inn Stool', area: 'inn', c: 16, r: 9, pose: 'sit', roles: [] });
  const prefs = { preferNpcIds: ['dzahiri'], preferArea: 'carpenters', preferStationId: 'family_stool', avoidNpcIds: ['kinami'], fallbackStationId: 'inn_stool', fallbackArea: 'inn' };
  const kabokuRec = { id: 'kaboku_test', agenda: [{ id: 'social', activity: 'socialize', obligation: 'plan', window: ['00:00', '23:59'], preferences: prefs }] };
  walkers.push(makeWalker(kabokuRec, 'carpenters', 1, 1));
  const dzahiriWalker = makeWalker({ id: 'dzahiri' }, 'carpenters', 0, 0);
  walkers.push(dzahiriWalker);
  mockCurrentArea = 'carpenters'; // visible — each call below must be a fresh recomputation, not the off-screen cache

  const withFamily = Planner.resolveNpcTarget(kabokuRec, { legacyResolve: () => null, hasExistingWalker: true });
  assert.equal(withFamily.stationId, 'family_stool', 'family present → visits them');
  assert.equal(withFamily.plannerReason, 'preferred company present');

  walkers.splice(walkers.indexOf(dzahiriWalker), 1); // family leaves
  const withoutFamily = Planner.resolveNpcTarget(kabokuRec, { legacyResolve: () => null, hasExistingWalker: true });
  assert.equal(withoutFamily.stationId, 'inn_stool', 'family absent → falls back to the inn, exactly like the old presenceChoices hack, but decided live instead of precompiled per-weekday');
  assert.equal(withoutFamily.plannerReason, 'preferred company absent');
}

// ── H2: untaken-seat bias — several visitors sharing one "living room" destinationRole each land on a different chair ──
{
  const livingRoomChairs = ['chair_1', 'chair_2', 'chair_3'].map((id, i) =>
    ({ id, area: 'living_room', c: i, r: 0, pose: 'sit', roles: ['living-room-seat'] }));
  livingRoomChairs.forEach(c => stationsById.set(c.id, c));
  const beat = { id: 'visit', activity: 'goToRole', obligation: 'plan', window: ['00:00', '23:59'], destinationRole: 'living-room-seat', destinationArea: 'living_room' };
  const visitorA = { id: 'visitor_a', agenda: [beat] };
  const visitorB = { id: 'visitor_b', agenda: [beat] };
  const visitorC = { id: 'visitor_c', agenda: [beat] };
  walkers.push(makeWalker(visitorA, 'living_room', 0, 0));

  const aRes = Planner.resolveNpcTarget(visitorA, { legacyResolve: () => null, hasExistingWalker: true });
  assert(livingRoomChairs.some(c => c.id === aRes.stationId), 'visitor A takes one of the three chairs');

  walkers.push(makeWalker(visitorB, 'living_room', 0, 0));
  const bRes = Planner.resolveNpcTarget(visitorB, { legacyResolve: () => null, hasExistingWalker: true });
  assert.notEqual(bRes.stationId, aRes.stationId, 'visitor B lands on a different, still-empty chair instead of stacking on A\'s');

  walkers.push(makeWalker(visitorC, 'living_room', 0, 0));
  const cRes = Planner.resolveNpcTarget(visitorC, { legacyResolve: () => null, hasExistingWalker: true });
  assert.notEqual(cRes.stationId, aRes.stationId);
  assert.notEqual(cRes.stationId, bRes.stationId, 'visitor C takes the last empty chair — all three now distinct');

  // A fourth visitor, once every chair is taken, still resolves (doubles up) rather than failing outright.
  const visitorD = { id: 'visitor_d', agenda: [beat] };
  walkers.push(makeWalker(visitorD, 'living_room', 0, 0));
  const dRes = Planner.resolveNpcTarget(visitorD, { legacyResolve: () => null, hasExistingWalker: true });
  assert(livingRoomChairs.some(c => c.id === dRes.stationId), 'once every seat is taken, a new visitor still resolves to *a* chair rather than failing');
}

// ── H3: socialize + preferRole — the real Kaboku/Khibu wiring: relationship-aware ──
// preference *and* untaken-seat bias composed together, not just goToRole alone.
{
  const khibuChairs = ['khibu_stool_dzibim', 'khibu_stool_dzahiri', 'khibu_stool_nashka', 'khibu_stool_guest'].map((id, i) =>
    ({ id, area: 'carpenters', c: 12 + (i % 2), r: 8 + Math.floor(i / 2), pose: 'sit', roles: ['khibu-living-room'] }));
  khibuChairs.forEach(c => stationsById.set(c.id, c));
  const prefs = { preferNpcIds: ['dzahiri'], preferArea: 'carpenters', preferRole: 'khibu-living-room', avoidNpcIds: ['kinami'], fallbackStationId: 'inn_stool', fallbackArea: 'inn' };
  const kabokuRec = { id: 'kaboku_role_test', agenda: [{ id: 'social', activity: 'socialize', obligation: 'plan', window: ['00:00', '23:59'], preferences: prefs }] };
  walkers.push(makeWalker(kabokuRec, 'carpenters', 1, 1));
  const dzahiriWalker = makeWalker({ id: 'dzahiri' }, 'carpenters', 0, 0);
  walkers.push(dzahiriWalker);
  mockCurrentArea = 'carpenters';

  const res = Planner.resolveNpcTarget(kabokuRec, { legacyResolve: () => null, hasExistingWalker: true });
  assert(khibuChairs.some(c => c.id === res.stationId), 'family present + preferRole → lands on one of the four Khibu stools');
  assert.equal(res.plannerReason, 'preferred company present');

  // Occupy that exact chair with another NPC — Kaboku should land on a *different* untaken stool, not stack.
  const occupantWalker = makeWalker({ id: 'occupant' }, 'carpenters', khibuChairs[0].c, khibuChairs[0].r,
    { currentScheduleTarget: { stationId: res.stationId } });
  walkers.push(occupantWalker);
  const res2 = Planner.resolveNpcTarget(kabokuRec, { legacyResolve: () => null, hasExistingWalker: true });
  assert(khibuChairs.some(c => c.id === res2.stationId), 'still lands on a Khibu stool');
  assert.notEqual(res2.stationId, res.stationId, 'the previously-chosen stool is now occupied, so Kaboku picks a different untaken one instead of stacking');
}

// ── I: deterministic choice among several equally-valid stations (no tick-to-tick flicker) ──
{
  stationsById.set('bench_a', { id: 'bench_a', area: 'town', c: 1, r: 1, pose: 'sit', roles: ['sit'] });
  stationsById.set('bench_b', { id: 'bench_b', area: 'town', c: 2, r: 2, pose: 'sit', roles: ['sit'] });
  const rec = { id: 'determ_npc', agenda: [{ id: 'sitbeat', activity: 'goToRole', obligation: 'plan', window: ['00:00', '23:59'], destinationRole: 'sit', destinationArea: 'town' }] };
  walkers.push(makeWalker(rec, 'town', 0, 0));
  mockCurrentArea = 'town'; // visible — each call must be a genuine fresh recomputation, not the off-screen cache from test J below
  const r1 = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  const r2 = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  const r3 = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  assert.equal(r1.stationId, r2.stationId);
  assert.equal(r2.stationId, r3.stationId, 'the same day always picks the same station among ties, instead of re-rolling every planner tick');
}

// ── I2: off-screen NPCs are throttled to a periodic recheck, not replanned every call (design doc §2/§54) ──
{
  stationsById.set('offscreen_bench', { id: 'offscreen_bench', label: 'Bench', area: 'offscreen_town', c: 4, r: 4, pose: 'sit', roles: ['sit'] });
  const rec = { id: 'offscreen_npc', agenda: [{ id: 'sitbeat', activity: 'goToRole', obligation: 'plan', window: ['00:00', '23:59'], destinationRole: 'sit', destinationArea: 'offscreen_town' }] };
  walkers.push(makeWalker(rec, 'offscreen_town', 0, 0));
  mockCurrentArea = 'nowhere-near-there'; // this NPC is off-screen for the whole test
  const first = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  assert.equal(first.stationId, 'offscreen_bench');

  stationsById.delete('offscreen_bench'); // the station vanishes entirely between calls
  const stillCached = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  assert.equal(stillCached.stationId, 'offscreen_bench', 'within the recheck window, an off-screen NPC keeps its last resolved target instead of replanning every call');

  mockNowMs += 5000; // past OFFSCREEN_RECHECK_INTERVAL_MS
  const rechecked = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  assert.notEqual(rechecked.stationId, 'offscreen_bench', 'once the recheck interval elapses, an off-screen NPC replans for real and notices the station is gone');
  assert.equal(rechecked.plannerSource, 'activity-failure-fallback');

  mockCurrentArea = 'offscreen_town'; // player walks in — this NPC is visible now
  stationsById.set('offscreen_bench', { id: 'offscreen_bench', label: 'Bench', area: 'offscreen_town', c: 4, r: 4, pose: 'sit', roles: ['sit'] });
  const visibleAgain = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  assert.equal(visibleAgain.stationId, 'offscreen_bench', 'becoming visible always gets a fully fresh resolution, ignoring any stale cache');
}

// ── J: critical obligation is never interrupted by even a very strong, point-blank stimulus ──
{
  Stimuli.emit({ id: 'test-music-critical', type: 'music', area: 'critical_area', x: 5, z: 5, radius: 10, strength: 1, durationMs: 60000 });
  const rec = { id: 'critical_npc', agenda: [{ id: 'quest', activity: 'idle', obligation: 'critical', window: ['00:00', '23:59'] }] };
  walkers.push(makeWalker(rec, 'critical_area', 5, 5));
  mockCurrentArea = 'critical_area';
  const result = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  assert.notEqual(result.plannerSource, 'stimulus-interrupt', 'critical progression-tied activities must never be pulled away by ordinary distraction');
  assert.equal(result.obligation, 'critical');
}

// ── K: a duty-level activity CAN be pulled away by a strong nearby stimulus, using the normal watchPerformance activity — but only after a brief, staggered "noticing" delay (design doc §43's gradual crowd growth) ──
{
  Stimuli.emit({ id: 'test-music-duty', type: 'music', area: 'duty_area', x: 8.5, z: 8.5, radius: 10, strength: 1, durationMs: 60000 });
  const rec = { id: 'duty_npc', agenda: [{ id: 'work', activity: 'idle', obligation: 'duty', window: ['00:00', '23:59'] }] };
  walkers.push(makeWalker(rec, 'duty_area', 8.5, 8.5));
  mockCurrentArea = 'duty_area';

  const firstLook = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  assert.notEqual(firstLook.plannerSource, 'stimulus-interrupt', 'a compelling stimulus is noticed but not committed to instantly — NPCs should trickle in, not all converge on the very first tick');

  mockNowMs += 6000; // past both the interrupt-check throttle and the longest possible notice delay
  const result = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  assert.equal(result.plannerSource, 'stimulus-interrupt', 'a strong point-blank stimulus should pull a duty-level activity away once the NPC has "noticed" it long enough to commit');
  const snap = Planner.debugSnapshot('duty_npc');
  assert.equal(snap.suspendedBeatId, 'work', 'the debug panel reports what got suspended');
}

// ── K2: NPCs with different personalities react at different distances, and joinPerformance stands closer than watchPerformance ──
{
  Stimuli.emit({ id: 'test-music-variety', type: 'music', area: 'variety_area', x: 10, z: 10, radius: 12, strength: 1, durationMs: 60000 });
  const boldRec = { id: 'bold_npc', personality: { shyness: 0, sociability: 1 } };
  const shyRec = { id: 'shy_npc', personality: { shyness: 1, sociability: 0 } };
  const boldWalker = makeWalker(boldRec, 'variety_area', 10, 10);
  const shyWalker = makeWalker(shyRec, 'variety_area', 10, 10);
  const stim = Stimuli.getActive('variety_area').find(s => s.id === 'test-music-variety');

  const boldRes = Activities.resolveDestination(
    { id: 'watch', activity: 'watchPerformance', obligation: 'leisure' },
    { rec: boldRec, npcId: 'bold_npc', walker: boldWalker, now: { day: 1 }, opportunityStimulus: stim });
  const shyRes = Activities.resolveDestination(
    { id: 'watch', activity: 'watchPerformance', obligation: 'leisure' },
    { rec: shyRec, npcId: 'shy_npc', walker: shyWalker, now: { day: 1 }, opportunityStimulus: stim });
  const boldDist = Math.hypot(boldRes.target.c - stim.x, boldRes.target.r - stim.z);
  const shyDist = Math.hypot(shyRes.target.c - stim.x, shyRes.target.r - stim.z);
  assert(boldDist < shyDist, `a bold/sociable NPC should watch closer than a shy one (bold=${boldDist}, shy=${shyDist})`);

  const joinRes = Activities.resolveDestination(
    { id: 'join', activity: 'joinPerformance', obligation: 'leisure' },
    { rec: boldRec, npcId: 'bold_npc', walker: boldWalker, now: { day: 1 }, opportunityStimulus: stim });
  const joinDist = Math.hypot(joinRes.target.c - stim.x, joinRes.target.r - stim.z);
  assert(joinDist < boldDist + 0.01, `joinPerformance should put an NPC at least as close as watchPerformance's boldest reaction (join=${joinDist}, boldWatch=${boldDist})`);
}

// ── L: Kurraya poll wires the player's own performance into a real stimulus, no bespoke NPC-facing hack ──
{
  sandbox.window.MusicMinigame.state = { active: true, area: 'town', npcId: null };
  mockPlayerPos = { x: 12, z: 34 };
  mockCurrentArea = 'town';
  Stimuli.pollPlayerMusic();
  const active = Stimuli.getActive('town');
  const musicStim = active.find(s => s.id === 'player-kurraya');
  assert(musicStim, 'playing Kurraya surfaces a real stimulus for NPCs to react to');
  assert.equal(musicStim.type, 'music');
  assert.equal(plain({ x: musicStim.x, z: musicStim.z }).x, 12);
  assert.equal(musicStim.sourceIsPlayer, true);
  sandbox.window.MusicMinigame.state = null;
  Stimuli.pollPlayerMusic();
  assert(!Stimuli.getActive('town').some(s => s.id === 'player-kurraya'), 'stimulus clears once the player stops playing');
}

// ── M: authoring mistakes are caught explicitly, not silently swallowed ──
{
  const res1 = Activities.resolveDestination({ id: 'x', activity: 'not-a-real-activity' }, { npcId: 'n', rec: {}, walker: null, now: { day: 1 } });
  assert.equal(res1.status, 'INVALID_CONTENT');
  const res2 = Activities.resolveDestination({ id: 'x', activity: 'work' }, { npcId: 'n', rec: {}, walker: null, now: { day: 1 } });
  assert.equal(res2.status, 'INVALID_CONTENT', 'work with neither destinationStationId nor destinationRole is an authoring error, not a silent no-op');
}

// ── N: NPC-to-NPC invitation — B independently discovers and accepts A's invitation at a shared meeting point (design doc §29/§30) ──
{
  const aRec = { id: 'invite_a' };
  const bRec = { id: 'invite_b' };
  const aWalker = makeWalker(aRec, 'invite_area', 0, 0);
  const bWalker = makeWalker(bRec, 'invite_area', 6, 6, { currentScheduleTarget: { obligation: 'plan' } }); // within the 9-tile chat-partner search radius
  walkers.push(aWalker, bWalker);
  mockCurrentArea = 'invite_area';

  // A has nothing better to do -> free time -> picks 'chat' with B, which proposes (not unilaterally commits to) a shared meeting point.
  const aRes = Planner.resolveNpcTarget(aRec, { legacyResolve: () => null, hasExistingWalker: true });
  assert.equal(aRes.id, 'chat-with-invite_b');

  // B's own, entirely separate planner tick should now see the incoming invitation and accept it as its own opportunity —
  // not because A told it to, but because B independently found a live invitation addressed to it.
  const bRes = Planner.resolveNpcTarget(bRec, { legacyResolve: () => null, hasExistingWalker: true });
  assert.equal(bRes.id, 'chat-with-invite_a');
  assert(/invited/.test(bRes.plannerReason || ''), `B's acceptance should be recorded as responding to an invitation, not an independent guess (reason: "${bRes.plannerReason}")`);

  // Both should converge on the *same* shared point instead of each independently walking toward
  // the other's original (8+ tile away) position — proving real coordination, not two unilateral guesses.
  const dist = Math.hypot(aRes.c - bRes.c, aRes.r - bRes.r);
  assert(dist <= 4, `A and B should land near the same shared meeting point (dist=${dist}), not each other's original ~8.5-tile-apart spots`);
}

// ── O: spendTime — no fixed tile; arrive somewhere the area offers, then decide there and commit ──
{
  loadedBuildingAreas.add('map_i_tavern');
  stationsById.set('tav_stool_1', { id: 'tav_stool_1', label: 'Stool', area: 'map_i_tavern', c: 2, r: 2, pose: 'sit', roles: ['sit'] });
  stationsById.set('tav_stool_2', { id: 'tav_stool_2', label: 'Stool', area: 'map_i_tavern', c: 8, r: 2, pose: 'sit', roles: ['sit'], tableId: 'table_a' });
  const beat = { id: 'evening', activity: 'spendTime', obligation: 'plan', window: ['00:00', '23:59'], destinationArea: 'map_i_tavern', wants: ['drink', 'sit'], activityLabel: 'having a drink' };
  const rec = { id: 'tavern_goer', agenda: [beat], personality: { restfulness: 0.6 } };

  // Pre-spawn: appears at a real spot the area has (a free seat), not an authored tile.
  const spawn = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: false });
  assert.equal(spawn.area, 'map_i_tavern');
  assert(['tav_stool_1', 'tav_stool_2'].includes(spawn.stationId), 'spawns at a seat the tavern actually has');

  // An arrival seat the area does not have is a preference, not a failure: another seat is chosen.
  const missingArrival = { ...beat, id: 'evening_missing_arrival', arrivalStationId: 'furniture_chair_map_i_tavern_40_40' };
  const fallbackSpawn = Planner.resolveNpcTarget({ ...rec, id: 'tavern_goer_2', agenda: [missingArrival] }, { legacyResolve: () => null, hasExistingWalker: false });
  assert.equal(fallbackSpawn?.area, 'map_i_tavern', 'a missing arrival seat falls through to the area\'s own seats');

  // Elsewhere with a walker: heads for the area (an arrival spot inside it).
  const w = makeWalker(rec, 'town', 1, 1);
  walkers.push(w);
  mockCurrentArea = 'town';
  const travelling = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  assert.equal(travelling.area, 'map_i_tavern', 'an NPC outside the area travels to it');

  // Inside, with the player there: chooses from what the place offers. Wanting a drink, the table seat wins.
  w.area = 'map_i_tavern'; w.root.position = { x: 5, z: 5 };
  mockCurrentArea = 'map_i_tavern';
  const first = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  assert.equal(first.stationId, 'tav_stool_2', 'a drinker prefers the seat at a table');
  assert.equal(first.pose, 'sit');
  assert.equal(first.activity, 'having a drink');
  w.currentScheduleTarget = first;

  // Committed: a chat partner arriving does not pull a just-seated NPC up every tick.
  const passer = makeWalker({ id: 'tavern_passer' }, 'map_i_tavern', 6, 3, { currentScheduleTarget: { obligation: 'leisure' } });
  walkers.push(passer);
  mockNowMs += 5000;
  const held = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  assert.equal(held.stationId, 'tav_stool_2', 'the seated choice is held for a while');
  assert(/still sit/.test(held.plannerReason), held.plannerReason);

  // If someone else takes the seat, the hold breaks and the NPC decides again.
  const taker = makeWalker({ id: 'seat_taker' }, 'map_i_tavern', 8, 2, { currentScheduleTarget: { stationId: 'tav_stool_2', pose: 'sit', area: 'map_i_tavern' } });
  walkers.push(taker);
  const after = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  assert.notEqual(after.stationId, 'tav_stool_2', 'a taken seat is not kept');
  walkers = walkers.filter(x => x !== taker && x !== passer && x !== w);

  // Hold expiry: after the longest hold a fresh decision is made.
  mockNowMs += 200000;
  walkers.push(w);
  const later = Planner.resolveNpcTarget(rec, { legacyResolve: () => null, hasExistingWalker: true });
  assert(later && later.area === 'map_i_tavern' && !/still/.test(later.plannerReason), 'decides again once the hold runs out: ' + later.plannerReason);
  walkers = walkers.filter(x => x !== w);

  // Missing area is an authoring error.
  const bad = Activities.resolveDestination({ id: 'x', activity: 'spendTime' }, { npcId: 'n', rec: {}, walker: null, now: { day: 1 } });
  assert.equal(bad.status, 'INVALID_CONTENT');
}

console.log('npc activity planner tests passed');

// Social audit: the decision and the actual physical encounter are separate.
function socialTick(w) {
  const result = Planner.resolveNpcTarget(w.rec, {legacyResolve:()=>null,hasExistingWalker:true});
  w.currentScheduleTarget = result;
  return result;
}
{
  const area='social-audit-phantom';
  const a=makeWalker({id:'audit_inviter',personality:{restfulness:1,sociability:0},socialPreferences:{avoidNpcIds:['audit_recipient']}},area,.5,.5);
  const b=makeWalker({id:'audit_recipient'},area,8.5,.5);
  walkers=[a,b]; mockCurrentArea=area;
  stationsById.set('audit_seat',{id:'audit_seat',area,c:0,r:0,pose:'sit',roles:['sit']});
  assert.equal(socialTick(a).stationId,'audit_seat');
  assert.equal(Planner.socialSessionFor(b.rec.id),null,'losing chat candidate cannot invite');
  assert.notEqual(socialTick(b).socialPartnerId,a.rec.id,'a seated committed NPC is not selected for an approach');
  for(let i=0;i<6;i++){mockNowMs+=160;assert.equal(socialTick(a).stationId,'audit_seat','free-time seat is held');}
}
{
  const area='social-audit-companions';
  const a=makeWalker({id:'audit_friendly',socialPreferences:{preferNpcIds:['audit_friend'],avoidNpcIds:['audit_stranger']}},area,.5,.5);
  const b=makeWalker({id:'audit_stranger'},area,1.5,.5);
  const c=makeWalker({id:'audit_friend'},area,3.5,.5);
  walkers=[a,b,c]; mockCurrentArea=area;
  const first=socialTick(a);
  assert.equal(first.socialPartnerId,c.rec.id,'preferred friend beats nearest avoided stranger');
  assert.equal(Planner.socialSessionFor(a.rec.id).phase,'invited');
  const second=socialTick(c);
  assert.equal(second.socialPartnerId,a.rec.id,'friend explicitly accepts');
  assert.notDeepEqual([first.c,first.r],[second.c,second.r],'meeting tiles must be distinct');
  assert.equal(Planner.socialSessionFor(a.rec.id).phase,'approaching');
  assert.equal(Planner.familiarityFor(a.rec.id,c.rec.id),0);
  for(const w of [a,c]) {w.root.position={x:w.currentScheduleTarget.c+.5,z:w.currentScheduleTarget.r+.5};}
  mockNowMs+=160;
  socialTick(a); socialTick(c);
  assert.equal(Planner.socialSessionFor(a.rec.id).phase,'talking','speech starts only after mutual arrival');
  const session=Planner.socialSessionFor(a.rec.id);
  for (let t=mockNowMs+1000;t<=session.untilMs+1000;t+=1000) {
    mockNowMs=t; socialTick(a);socialTick(c);
  }
  assert.equal(Planner.familiarityFor(a.rec.id,c.rec.id),1,'completed encounter changes familiarity once');
  assert.equal(Planner.socialSessionFor(a.rec.id),null);
}
{
  const area='social-audit-stale';
  const a=makeWalker({id:'audit_stale_a'},area,.5,.5);
  const b=makeWalker({id:'audit_stale_b'},area,1.5,.5);
  walkers=[a,b];mockCurrentArea=area;
  assert.equal(socialTick(a).socialPartnerId,b.rec.id);
  a.area=b.area=mockCurrentArea='new-area';
  mockNowMs+=500;
  assert.equal(socialTick(b).area,'new-area','stale invitation cannot send NPC back to an obsolete location');
  assert.equal(Planner.socialSessionFor(a.rec.id),null);
}
{
  const area='social-audit-full-seats';
  const a=makeWalker({id:'audit_no_seat',personality:{restfulness:1,sociability:0}},area,.5,.5);
  const b=makeWalker({id:'audit_taken'},area,.5,.5,{currentScheduleTarget:{stationId:'taken_seat',pose:'sit',obligation:'critical'}});
  stationsById.set('taken_seat',{id:'taken_seat',area,c:0,r:0,pose:'sit',roles:['sit']});
  walkers=[a,b];mockCurrentArea=area;
  assert.notEqual(socialTick(a).stationId,'taken_seat','never fall back to occupied seats');
}
{
  const area='social-audit-uninterruptible';
  const a=makeWalker({id:'audit_duty',personality:{musicalInterest:1,sociability:1},agenda:[{id:'work',activity:'work',obligation:'duty',interruptibility:0,window:['00:00','23:59'],destinationStationId:'audit_work'}]},area,.5,.5);
  stationsById.set('audit_work',{id:'audit_work',area,c:0,r:0,pose:'stand',roles:['work']});
  mockCurrentArea=area;walkers=[a];
  Stimuli.emit({id:'audit_music',type:'music',area,x:.5,z:.5,radius:10,strength:1,durationMs:100000});
  for(let i=0;i<30;i++){mockNowMs+=500;const t=socialTick(a);assert.equal(t.stationId,'audit_work');assert.equal(t.interruptibility,0);}
}
{
  const target={area:'town',c:4,r:4,activity:'playing',obligation:'leisure'};
  const a=makeWalker({id:'audit_child_a',isChild:true,childGrowthStage:'child',offlineHouseholdChild:true},'town',3.5,4.5,{currentScheduleTarget:target});
  const b=makeWalker({id:'audit_child_b',tags:['child']},'town',5.5,4.5,{currentScheduleTarget:target});
  walkers=[a,b];mockCurrentArea='town';
  a.currentScheduleTarget=Planner.childPlayTarget(a.rec,{...target,activity:'playing with a sibling',overrideOwner:'romance-family'});
  b.currentScheduleTarget=Planner.childPlayTarget(b.rec,target);
  assert.ok(a.currentScheduleTarget.childPlayId);
  assert.equal(a.currentScheduleTarget.childPlayId,b.currentScheduleTarget.childPlayId,'both free children share one play session');
  for(const w of walkers) w.root.position={x:w.currentScheduleTarget.c+.5,z:w.currentScheduleTarget.r+.5};
  mockNowMs+=2000;
  const next=Planner.childPlayTarget(a.rec,target);
  assert.notDeepEqual([next.c,next.r],[a.currentScheduleTarget.c,a.currentScheduleTarget.r],'play advances after mutual arrival');
  const duty={...target,activity:'working',obligation:'duty'};
  assert.equal(Planner.childPlayTarget(a.rec,duty),duty,'work cancels play');
  assert.equal(Planner.playSessionFor(b.rec.id),null,'both children released');
}
console.log('social audit invitation, arrival, commitment, seat, duty and child play regressions passed');
{
  const area='social-audit-wandering-invitation';
  const a=makeWalker({id:'audit_wandering_a',personality:{sociability:1}},area,.5,.5);
  const b=makeWalker({id:'audit_wandering_b',personality:{sociability:1}},area,2.5,.5);
  mockCurrentArea=area;walkers=[b];
  assert.equal(socialTick(b).semanticActivity,'wander','alone, the NPC commits to a local wander');
  walkers.push(a);
  const first=socialTick(a);
  assert.equal(first.socialPartnerId,b.rec.id,'unstructured wandering is available for an invitation');
  const accepted=socialTick(b);
  assert.equal(accepted.socialPartnerId,a.rec.id,'wander hold yields to a real incoming invitation');
  assert.equal(Planner.socialSessionFor(b.rec.id).phase,'approaching');
}
console.log('Wandering NPC invitation regression passed');
