#!/usr/bin/env node
'use strict';
// Runs the real js/jail-system.js and js/jail-work-detail.js: serving out a term,
// who may call a work detail, and when it ends.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

(async () => {
  let now = 100, bounty = false;
  const skipped = [], places = [], handlers = {};
  const me = { id: 'me' }, friend = { id: 'friend' };
  const sandbox = { performance: { now: () => 0 }, TownTheft: { hasBounty: () => bounty } };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const file of ['jail-system.js', 'jail-work-detail.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', file), 'utf8'), sandbox);
  const { JailSystem: jail, JailWorkDetail: detail } = sandbox;
  let others = null;
  jail.init({
    hour: () => now, save: () => true, toast() {}, owner: () => 'me', canPlace: () => true,
    enterCell: async () => { places.push('cell'); return true; },
    custodies: () => others ? [jail.remainingHours(), ...others] : [jail.remainingHours()],
    skipHours: async hours => { skipped.push(hours); now += hours; return true; },
  });
  jail.registerFacility('cell', { mapId: 'watch', col: 1, row: 1, gateCol: 1, gateRow: 2, bounds: { minX: 0, maxX: 2, minZ: 0, maxZ: 2 } });
  detail.init({ players: () => [me, friend], localPlayer: () => me, isLocal: p => p === me, unclothed: () => false });

  assert.strictEqual(jail.servableHours(), 0, 'nothing to serve while free');
  assert.ok(jail.sentenceFor({ facilityId: 'cell', offenceId: 'theft', hours: 48 }));
  await jail.place();
  others = [0]; // A free player in the world blocks the skip.
  assert.strictEqual(await jail.serveTime(), false);
  others = [20]; // Everyone in custody: only the shortest term passes.
  assert.strictEqual(await jail.serveTime(), true);
  assert.deepStrictEqual(skipped, [20]);
  assert.strictEqual(jail.remainingHours(), 28);
  others = null;

  // A prisoner cannot call the detail; a free, clean player can, and only for someone else.
  const dc = { registerActionHandler: (id, fn) => { handlers[id] = fn; }, beginSyntheticChoice() {}, renderDlgNode() {} };
  assert.strictEqual(detail.offer({ id: 'spearhead_unumanuk' }, dc), false);
  assert.strictEqual(detail.send(friend, true), 1, 'a free friend takes the local prisoner out');
  assert.ok(jail.active() && !jail.confined() && !jail.locked('watch', 1, 2), 'the sentence runs on, without cell rules');
  const placed = places.length;
  jail.scan(10000, 'town', { x: 50, z: 50 }); await new Promise(resolve => setImmediate(resolve));
  assert.strictEqual(places.length, placed, 'free to go anywhere while an upstanding player is around');
  friend.jailRemainingHours = 5;
  assert.strictEqual(detail.send(friend, false), 0, 'a jailed player cannot command the watch');
  jail.scan(20000, 'town', { x: 50, z: 50 }); await new Promise(resolve => setImmediate(resolve));
  assert.ok(jail.confined(), 'back in the cell once nobody upstanding is left');
  assert.strictEqual(places.at(-1), 'cell');
  delete friend.jailRemainingHours;
  detail.send(friend, true);
  jail.restore(jail.serialize());
  assert.ok(jail.confined(), 'a reload starts in the cell');
  now += 40; jail.scan(30000, 'watch', { x: 1, z: 1 });
  assert.strictEqual(jail.active(), false);
  friend.jailRemainingHours = 10;
  assert.strictEqual(detail.offer({ id: 'spearhead_unumanuk' }, dc), true);
  bounty = true;
  assert.strictEqual(detail.offer({ id: 'spearhead_unumanuk' }, dc), false, 'a wanted player is not upstanding');
  console.log('jail serve and work detail: ok');
})().catch(error => { console.error(error); process.exit(1); });
