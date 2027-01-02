#!/usr/bin/env node
'use strict';
// Joining a friend from inside the game (js/coop-join-button.js), invite links made in the desktop app (js/coop-online.js), and
// a visiting farmer surviving the save folder that loads at the next start (js/coop-kept-farmers.js).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

function load(file, window, extra = {}) {
  const store = new Map();
  const localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
  const ctx = vm.createContext({ window, localStorage, document: { readyState: 'complete', getElementById: () => null }, URL, ...extra });
  vm.runInContext(read(`docs/js/${file}.js`), ctx);
  return { localStorage, ctx };
}

// ── Farmers ──
{
  const window = {}, { localStorage } = load('coop-kept-farmers', window), kept = window.CoopKeptFarmers;
  const META = 'hobunjiSaveMeta', JOURNAL = 'hobunjiOnlineFarmers.v1';
  const folder = characters => localStorage.setItem(META, JSON.stringify({ version: 1, characters, worlds: [{ id: 'w' }] }));
  const farmers = () => JSON.parse(localStorage.getItem(META)).characters;
  const ana = { id: 'ana', playerId: 'pa', level: 1, look: { a: 1, b: 2 } };

  assert.equal(kept.restore(), false, 'nothing to do without visits or saves');
  kept.keep({ ...ana, level: 2 }, ana); kept.keep({ ...ana, level: 3 }, ana); kept.keep({ id: 'new', playerId: 'pn' });
  folder([{ look: { b: 2, a: 1 }, level: 1, playerId: 'pa', id: 'ana' }, { id: 'bo' }]); // The folder writes fields in another order.
  assert.equal(kept.restore(), true);
  assert.deepEqual(farmers().map(c => [c.id, c.level, c.playerId]), [['ana', 3, 'pa'], ['bo', undefined, undefined], ['new', undefined, 'pn']]);
  assert.equal(JSON.parse(localStorage.getItem(META)).worlds.length, 1);

  folder([ana]); assert.equal(kept.restore(), true, 'the folder was not written yet: put back again');
  assert.equal(farmers()[0].level, 3);
  kept.keep({ ...ana, level: 4 }, { ...ana, level: 3 }); folder([ana]);
  assert.equal(kept.restore(), true, 'joined twice before the folder heard of it'); assert.equal(farmers()[0].level, 4);

  assert.equal(kept.restore(), false, 'the saves have them now'); assert.equal(localStorage.getItem(JOURNAL), null);
  kept.keep({ ...ana, level: 5 }, ana); folder([{ ...ana, level: 9 }]);
  assert.equal(kept.restore(), false, 'played on another computer meanwhile'); assert.equal(farmers()[0].level, 9); assert.equal(localStorage.getItem(JOURNAL), null);
  kept.keep({ id: 'new' }); kept.forget('new'); folder([]);
  assert.equal(kept.restore(), false, 'deleted farmers stay deleted');
  localStorage.setItem(JOURNAL, 'broken'); assert.equal(kept.restore(), false);
}

// ── The button ──
(async () => {
  const at = (window, search = '') => { const location = { href: 'index.html', search }; load('coop-join-button', window, { location }); return location; };
  let window = {}, location = at(window, '?renderer=webgl');
  assert.equal(window.CoopJoinButton.label(), 'Join a friend');
  await window.CoopJoinButton.open(); assert.equal(location.href, 'coop.html?renderer=webgl', 'nothing to save on the first screen');

  const calls = []; let saved = false;
  window = { __hobunjiGameStarted: true, FolderSaveQuitGuard: { async guardedQuit(button, { go }) { calls.push(button); if (saved) go(); } } };
  location = at(window);
  await window.CoopJoinButton.open('b'); assert.equal(location.href, 'index.html', 'stays when the save fails');
  saved = true; await window.CoopJoinButton.open('b'); assert.equal(location.href, 'coop.html'); assert.deepEqual(calls, ['b', 'b']);

  let left = 0;
  window = { HobunjiCoopGuest: { online: true }, parent: { HobunjiOnlineJoin: { leave() { left++; } } } }; location = at(window);
  assert.match(window.CoopJoinButton.label(), /own farm/); await window.CoopJoinButton.open(); assert.equal(left, 1); assert.equal(location.href, 'index.html');
  window = { HobunjiCoopGuest: { online: false } }; location = at(window);
  assert.equal(window.CoopJoinButton.label(), '', 'not in a two-window test'); await window.CoopJoinButton.open(); assert.equal(location.href, 'index.html');

  // ── Links ──
  for (const [page, expected] of [['hobunji://game/index.html?renderer=webgl', 'https://oolnokk.github.io/HobunjiHollowUnity/coop.html#CODE'],
    ['https://example.test/docs/index.html?x#y', 'https://example.test/docs/coop.html#CODE'], ['http://localhost:8080/index.html', 'http://localhost:8080/coop.html#CODE']]) {
    const link = { close() {} };
    const win = { location: { href: page }, CoopRtc: { invite: async () => ({ id: '1', code: 'CODE', link, accept() {} }) }, CoopSession: { getStatus: () => ({ role: 'host' }) } };
    load('coop-online', win, { sessionStorage: { getItem: () => null, removeItem() {} }, document: { readyState: 'complete', getElementById: () => null }, setInterval() {}, setTimeout, clearTimeout, console });
    assert.equal((await win.CoopOnline.invite()).url, expected);
  }
  console.log('Joining a friend from the game, app invite links and visiting farmers OK');
})().catch(error => { console.error(error); process.exit(1); });
