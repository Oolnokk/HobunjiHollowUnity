'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Real arrival module: the twins stay out of town until Hunundi's second-week visit; Taku'a's mining offer waits for a ladder.
const done = {}, ensured = [], staged = [], providers = [];
let day = 1, floors = [];
const win = {
  __hobunjiGameStarted: true,
  DoorstepVisits: { registerProvider: p => providers.push(p), isDone: k => !!done[k], markDone: k => { done[k] = 1; } },
  TownMine: { hireableFloors: () => floors },
};
const ctx = vm.createContext({ window: win, console, setTimeout: fn => fn() });
vm.runInContext(fs.readFileSync('docs/js/newcomer-arrival.js', 'utf8'), ctx);
const arrival = win.NewcomerArrival;
arrival.init({ getDay: () => day, ensureWalker: async id => ensured.push(id), stageWalker: id => staged.push(id), releaseStaged: () => {} });
const [intro, mining] = providers;

intro.sync();
assert.ok(arrival.isAbsent('takua_ao_hakaru') && arrival.isAbsent('namui_u_hakaru'), 'not arrived in week one');
assert.equal(arrival.isAbsent('father_hunundi_hodu'), false);
assert.equal(intro.next(), null);
assert.equal(staged.length + ensured.length, 0);

day = 8;
intro.sync();
assert.equal(staged.length, 2, 'hidden rigs built for the visit');
assert.ok(arrival.isAbsent('takua_ao_hakaru'), 'still absent until introduced');
const visit = intro.next();
assert.equal(visit.npcId, 'father_hunundi_hodu');
assert.deepEqual([...visit.companions].sort(), ['namui_u_hakaru', 'takua_ao_hakaru']);
assert.match(visit.tree.nodes.map(n => n.text).join(' '), /secretary at the watchhouse[\s\S]*bird coop/);
floors = [10];
assert.equal(mining.next(), null, 'mining offer waits for the introduction');
assert.equal(intro.onComplete(visit), true);
assert.equal(arrival.isAbsent('takua_ao_hakaru'), false);
assert.equal(intro.next(), null);
assert.ok(ensured.includes('namui_u_hakaru'));

assert.equal(mining.next().npcId, 'takua_ao_hakaru');
floors = [];
assert.equal(mining.next(), null, 'no ladder, no offer');
floors = [10];
mining.onComplete();
assert.equal(mining.next(), null);

// A save that already knows him keeps him.
delete done.newcomers_introduced;
win.DialogueContent = { npcDlgState: new Map([['takua_ao_hakaru', { memory: ['x'] }]]) };
assert.equal(arrival.isAbsent('takua_ao_hakaru'), false);

// A different local character already introduced the twins in this world.
win.DialogueContent = { npcDlgState:new Map() };
win.FarmAccess = {worldNewcomersIntroduced:()=>true};
assert.equal(arrival.isAbsent('namui_u_hakaru'),false);
assert.equal(intro.next(),null);
// Data: Namu'i works the watchhouse desk, and both still sleep in their temple rooms.
const npcs = JSON.parse(fs.readFileSync('docs/config/npcs/hobunji-starter-npc-database.json', 'utf8')).npcs;
for (const id of ['takua_ao_hakaru', 'namui_u_hakaru']) {
  const sleep = npcs.find(n => n.id === id).scheduleHooks.rules.find(rule => rule.activity === 'sleeping');
  assert.equal(sleep.mapId, 'map_i_temple_basement_twins');
}
assert.equal(npcs.find(n => n.id === 'namui_u_hakaru').scheduleHooks.rules[0].mapId, 'map_i_watchhouse');
console.log('newcomer arrival ok');

// Only a job's own seat is named in a schedule; other seating names a room and
// is picked at runtime.
{
  const read = file => require('node:fs').readFileSync(require('node:path').join(__dirname, '..', file), 'utf8');
  const text = read('docs/config/npcs/hobunji-starter-npc-database.json') + read('docs/config/npcs/schedule-overrides.json');
  require('node:assert/strict').deepEqual([...new Set(text.match(/furniture_chair_[A-Za-z0-9_]+/g))],
    ['furniture_chair_map_i_watchhouse_f_watch_chair']);
}
