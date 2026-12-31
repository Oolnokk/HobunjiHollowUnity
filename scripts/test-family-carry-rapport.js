'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
let day = 30, minute = 0, arms = null, back = null, skipping = false;
let saves = 0, clockReads = 0, attempts = 0, initialized = true;
let friends = ['friend'];
const gains = new Map();
const window = {
  addEventListener() {},
  CalendarSystem: { isTimePassageActive: () => skipping, isInitialized: () => initialized },
  SCRATCHBONES_CONFIG: { game: { socialRelationships: { relationships: [] } } },
  Shattercasks: { heldBurdenInfo: () => arms, backCarriedInfo: () => back },
  NpcRapport: {
    absoluteGameMinute() { clockReads++; return minute; },
    adjust(id, points, reason) {
      attempts++;
      assert.equal(reason, 'carry_family_child');
      const old = gains.get(id) || 0;
      const next = Math.min(100, old + points);
      gains.set(id, next);
      return next - old;
    },
  },
};
vm.runInNewContext(fs.readFileSync('docs/js/romance-family.js', 'utf8'), {
  window, console, clearTimeout() {}, performance: { now: () => 0 },
});
const R = window.RomanceFamily;
R.init({ helpers: {
  rawDay: () => day, cfg: () => ({ family: { childTown: { friendNpcIds: friends } } }), deps: () => ({ scheduleMemberSave: () => saves++ }),
  persist() {}, toast() {}, findWalker: () => null,
}, getSpouse: () => null });
const children = [{ id: 'baby', bornRawDay: 29 }, { id: 'toddler', bornRawDay: 0 }, { id: 'older', bornRawDay: -200 }];
R.restore({ children });
const carry = id => ({ kind: 'familyBaby', id: 'family_baby_' + id });
const pulse = R._test.tickCarryRapport;
function advance(n) { for (let i = 0; i < n; i++) { minute++; pulse(); } }
const gain = id => gains.get(id) || 0;

pulse();
assert.equal(clockReads, 0, 'no carry means no clock work');
arms = { kind: 'crate', id: 'family_baby_baby' }; pulse();
assert.equal(clockReads, 0, 'ordinary burdens do not qualify');
arms = carry('baby'); pulse();
advance(4);
back = arms; arms = null; pulse(); advance(5);
assert.equal(gain('baby'), 5, 'swapping arms to back preserves elapsed care');
assert.equal(saves, 1);
arms = carry('toddler'); pulse(); advance(9);
assert.equal(gain('baby'), 10);
assert.equal(gain('toddler'), 5, 'both distinct child slots receive credit');
assert.equal(saves, 2, 'simultaneous awards schedule one save');
arms = back; pulse(); advance(9);
assert.equal(gain('baby'), 15, 'same ID cannot receive double credit');
assert.equal(gain('toddler'), 5, 'dropped child ceases to earn');
arms = null; back = null; pulse(); advance(40);
assert.equal(gain('baby'), 15);
arms = carry('baby'); pulse(); advance(8);
assert.equal(gain('baby'), 15, 'pickup does not retroactively credit the gap');
advance(1); assert.equal(gain('baby'), 20);
advance(9); pulse(); pulse();
assert.equal(gain('baby'), 25, 'stationary clock does not accrue');
minute += 480; pulse();
assert.equal(gain('baby'), 25, 'large clock jump is not care');
skipping = true; advance(30);
skipping = false; pulse(); advance(9);
assert.equal(gain('baby'), 30, 'animated wait/sleep does not grant rapport');
gains.set('baby', 100); const before = saves;
advance(9); assert.equal(saves, before, 'capped awards do not save');
gains.set('baby', 0); advance(9); assert.equal(gain('baby'), 5, 'can accrue after daily cap resets');
arms = carry('older'); pulse(); const beforeOlder = attempts; advance(30);
assert.equal(attempts, beforeOlder, 'older children never qualify');
arms = carry('toddler'); pulse(); advance(4); day = 200; advance(5);
assert.equal(gain('toddler'), 5, 'growth retires a still-carried child before award');
day = 30; arms = carry('baby'); pulse(); advance(8);
R.restore({ children }); pulse(); advance(1);
assert.equal(gain('baby'), 5, 'restored family cannot inherit transient care progress');
assert.equal(R.snapshot().carryRapport.lastGain, null, 'mobile diagnostics clear on restore');
advance(7); // 8 minutes since the fresh session.
R.resetCarryRapportFor('baby'); pulse(); advance(1);
assert.equal(gain('baby'), 5, 'a real release/pickup between polls cannot reuse prior progress');
back = carry('toddler'); pulse(); advance(7);
R.resetCarryRapportFor('baby'); pulse(); advance(2);
assert.equal(gain('toddler'), 10, 'resetting one carry slot preserves the other');
initialized = false; advance(30);
initialized = true; pulse(); advance(8);
assert.equal(gain('baby'), 5, 'uninitialized clock cannot produce carry credit');
advance(1); assert.equal(gain('baby'), 10);
const graph = window.SCRATCHBONES_CONFIG.game.socialRelationships.relationships;
const initialEdge = graph[0];
R._test.syncChildFriendships();
assert.equal(graph[0], initialEdge, 'steady-state friendship checks leave graph records untouched');
friends[0] = 'replacement';
R._test.syncChildFriendships();
assert.equal(graph[0].members[1], 'replacement', 'in-place friend authoring changes invalidate cached IDs');
const nextGraph = [];
window.SCRATCHBONES_CONFIG.game.socialRelationships.relationships = nextGraph;
R._test.syncChildFriendships();
assert.equal(nextGraph.filter(edge => edge.familyChildFriend).length, children.length, 'a replacement graph gets the same friendship links even with unchanged IDs');
assert.ok(nextGraph.some(edge => edge.familyChildKin && children.every(child => edge.members.includes(child.id))), 'a replacement graph also retains sibling kinship');
assert.equal(R.snapshot().carryRapport.minutesPerAward, 9);
assert.equal(R.snapshot().carryRapport.pointsPerAward, 5);
assert.equal(R.snapshot().carryRapport.minutesPerPoint, 1.8);
console.log('Passive child carry rapport: slot swap, two children, no idle work, drop, skips, cap, growth and restore passed');

// Integration: use the production Rapport bridge and the public family tick.
{
  let rawMinute = 30 * 1440 + 18 * 60 - 9; // Raw day begins at 06:00; civil midnight is 18 hours later.
  let slot = carry('infant'), realSaves = 0;
  const records = new Map();
  const realWindow = {
    addEventListener() {},
    CalendarSystem: {
      isInitialized: () => true, isTimePassageActive: () => false,
      getRawDay: () => Math.floor(rawMinute / 1440),
      getRawTime01: () => (rawMinute % 1440) / 1440,
      civilDayForRawDay: () => Math.floor((rawMinute + 360) / 1440),
    },
    Shattercasks: { heldBurdenInfo: () => slot, backCarriedInfo: () => null },
    DialogueContent: {
      getNpcDlgState(id) {
        if (!records.has(id)) records.set(id, { favor: 0, memory: [] });
        return records.get(id);
      },
    },
  };
  for (const file of ['npc-social-relationship-bridge-v2', 'romance-family']) {
    vm.runInNewContext(fs.readFileSync('docs/js/' + file + '.js', 'utf8'), {
      window: realWindow, console, clearTimeout() {}, performance: { now: () => 0 },
    });
  }
  const family = realWindow.RomanceFamily, rapport = realWindow.NpcRapport;
  family.init({ helpers: {
    rawDay: realWindow.CalendarSystem.getRawDay, cfg: () => ({}),
    deps: () => ({ scheduleMemberSave: () => realSaves++ }),
    persist() {}, toast() {}, findWalker: () => null,
  }, getSpouse: () => null });
  family.restore({ children: [{ id: 'infant', bornRawDay: 29 }] });
  rapport.adjust('infant', 100, 'test_daily_cap');
  family.tick();
  for (let i = 0; i < 18; i++) { rawMinute += .5; family.tick(); }
  assert.equal(rapport.get('infant'), 5, 'real civil midnight resets the cap and accepts the next batched care award');
  assert.equal(records.get('infant').favor, 10, 'actual Rapport bridge converts the previous day into Favor');
  assert.equal(records.get('infant').memory.filter(event => event.reason === 'carry_family_child').length, 1);
  assert.equal(realSaves, 1, 'public family tick saves the successful real relationship award');
  slot = null; rawMinute += 1; family.tick();
  for (let i = 0; i < 18; i++) { rawMinute += .5; family.tick(); }
  assert.equal(rapport.get('infant'), 5, 'real tick never awards when the child is no longer held');

  rapport.adjust('infant', -5, 'test_reset');
  slot = carry('infant'); family.tick();
  for (let i = 0; i < 359; i++) { rawMinute += .5; family.tick(); }
  assert.equal(rapport.get('infant'), 95, 'below the cap until three full natural game hours');
  rawMinute += .5; family.tick();
  assert.equal(rapport.get('infant'), 100, 'three natural game hours fill the real daily Rapport bar exactly');
  const savesAtCap = realSaves;
  for (let i = 0; i < 18; i++) { rawMinute += .5; family.tick(); }
  assert.equal(rapport.get('infant'), 100, 'continued carry respects the daily cap');
  assert.equal(realSaves, savesAtCap, 'no extra member save after reaching the cap');
}
