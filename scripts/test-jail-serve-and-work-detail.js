#!/usr/bin/env node
'use strict';
// Runs the real js/jail-system.js and js/jail-work-detail.js: serving out a term,
// who may call a work detail, and the fence moving to the rock yard.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

(async () => {
  let now = 100, wall = 0, bounty = false;
  const skipped = [], places = [], handlers = {}, interactables = new Map();
  const me = { id: 'me' }, friend = { id: 'friend' };
  const vector = () => ({ set() {}, multiplyScalar() {}, y: 0 });
  class Mesh { constructor() { this.position = vector(); this.scale = vector(); this.rotation = {}; } }
  const townScene = { add: mesh => { mesh.parent = townScene; }, remove: mesh => { mesh.parent = null; } };
  const sandbox = { performance: { now: () => (wall += 1000) }, THREE: { Mesh, DodecahedronGeometry: class {}, MeshLambertMaterial: class {} }, TownTheft: { hasBounty: () => bounty } };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const file of ['jail-system.js', 'jail-work-detail.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', file), 'utf8'), sandbox);
  const { JailSystem: jail, JailWorkDetail: detail } = sandbox;
  let others = null;
  jail.init({
    hour: () => now, save: () => true, toast() {}, owner: () => 'me', canPlace: () => true,
    enterCell: async () => { places.push('cell'); return true; }, enterSite: async () => { places.push('yard'); return true; },
    custodies: () => others ? [jail.remainingHours(), ...others] : [jail.remainingHours()],
    skipHours: async hours => { skipped.push(hours); now += hours; return true; },
  });
  jail.registerFacility('cell', { mapId: 'watch', col: 1, row: 1, gateCol: 1, gateRow: 2, bounds: { minX: 0, maxX: 2, minZ: 0, maxZ: 2 },
    workSite: { area: 'town', col: 5, row: 5, bounds: { minX: 4, maxX: 8, minZ: 4, maxZ: 8 } } });
  detail.init({ players: () => [me, friend], localPlayer: () => me, isLocal: p => p === me, unclothed: () => false,
    townScene: () => townScene, groundY: () => 0, markOutline() {}, interactables });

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
  await new Promise(resolve => setImmediate(resolve));
  assert.strictEqual(places.at(-1), 'yard');
  assert.ok(jail.inside('town', { x: 5, z: 5 }) && !jail.inside('watch', { x: 1, z: 1 }));
  detail.sync();
  assert.strictEqual(interactables.size, 5);
  const rock = [...interactables.values()][0];
  for (let i = 0; i < 3; i++)  rock.onAction('obj_break_rock');
  assert.ok(Math.abs(jail.remainingHours() - 27) < 0.01, 'a broken rock takes an hour off');
  friend.jailRemainingHours = 5;
  assert.strictEqual(detail.send(friend, false), 0, 'a jailed player cannot command the watch');
  delete friend.jailRemainingHours;
  assert.strictEqual(detail.send(friend, false), 1);
  detail.sync();
  assert.strictEqual(interactables.size, 0);
  now += 40; jail.scan(now * 1000, 'watch', { x: 1, z: 1 });
  assert.strictEqual(jail.active(), false);
  friend.jailRemainingHours = 10;
  assert.strictEqual(detail.offer({ id: 'spearhead_unumanuk' }, dc), true);
  bounty = true;
  assert.strictEqual(detail.offer({ id: 'spearhead_unumanuk' }, dc), false, 'a wanted player is not upstanding');
  console.log('jail serve and work detail: ok');
})().catch(error => { console.error(error); process.exit(1); });
