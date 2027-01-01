#!/usr/bin/env node
'use strict';
// Online co-op without a browser: the invite codes, the cleaning of what another computer sends, cutting up big messages,
// the hub in the host's game (who may speak for whom) and the world given to a joining computer.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const same = (a, b, note) => assert.equal(JSON.stringify(a), JSON.stringify(b), note);

const sdp = ['v=0', 'a=ice-ufrag:AbC1', 'a=ice-pwd:abcdefghijklmnopqrstuvwx', 'a=fingerprint:sha-256 ' + Array(32).fill('0A').join(':'), 'a=mid:0',
  'a=candidate:1 1 udp 2113937151 192.0.2.7 50000 typ host generation 0', 'a=candidate:2 1 udp 1677729535 198.51.100.4 50001 typ srflx raddr 0.0.0.0 rport 0', 'a=candidate:3 1 tcp 1 192.0.2.7 9 typ host'].join('\r\n');
const store = new Map();
const localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), key: i => [...store.keys()][i] ?? null, get length() { return store.size; } };
const window = { location: { href: 'https://example.test/docs/index.html?x=1#y' }, __hobunjiGameStarted: true, __hobunjiPlayerProfile: { worldId: 'w1' } };
const warnings = [];
const ctx = vm.createContext({ window, localStorage, document: { readyState: 'complete', getElementById: () => null, addEventListener() {} }, btoa, atob, TextEncoder, TextDecoder, crypto, URL, performance, setInterval, clearInterval, setTimeout: () => 0, console: { ...console, warn: (...a) => warnings.push(a) } });
for (const file of ['coop-webrtc', 'coop-online']) vm.runInContext(read(`docs/js/${file}.js`), ctx);
const { CoopRtc: rtc, CoopOnline: online } = window;

// Codes: both ways, from a whole link, and nothing odd gets into the SDP.
const code = rtc.packCode('invite', 'id1', sdp), got = rtc.unpackCode('https://example.test/docs/coop.html#' + code, 'invite');
assert.ok(code.length < 400, 'short enough for a chat message'); assert.match(code, /^[\w-]+$/);
assert.equal(got.id, 'id1'); assert.equal(got.candidates.length, 2); assert.match(got.sdp, /a=ice-ufrag:AbC1\r\n/); assert.match(got.sdp, /0A:0A/); assert.match(got.candidates[1], /198\.51\.100\.4 50001 typ srflx/);
assert.throws(() => rtc.unpackCode(code, 'reply'), /not a reply code/); assert.throws(() => rtc.unpackCode('hello', 'invite'), /not an invite/);
const forged = body => Buffer.from(JSON.stringify(body)).toString('base64url');
assert.throws(() => rtc.unpackCode(forged([1, 'invite', 'x', 'u\r\na=evil', 'p', 'AA', '0', [[0, '192.0.2.1', 5, 1]]]), 'invite'), /not an invite/);
assert.throws(() => rtc.unpackCode(forged([9, 'invite']), 'invite'), /different versions/);

// What comes from another computer is plain data.
const dirty = JSON.parse('{"__proto__":{"a":1},"n":"<img src=x onerror=hi>","u":"https://evil.test/x.png","v":"//evil.test/x","j":" javascript:x","s":"data:image/svg+xml,x","p":"data:image/png;base64,AAAA","rel":"assets/a.png","k<b>":[1,null,true]}');
const clean = rtc.clean(dirty);
same(clean, { n: '‹img src=x onerror=hi›', u: '', v: '', j: '', s: '', p: 'data:image/png;base64,AAAA', rel: 'assets/a.png', 'k‹b›': [1, null, true] });
assert.equal(rtc.clean({ text: 'https://ok.test <3' }, { text: true }).text, 'https://ok.test ‹3', 'chat may mention a link');
let deep = {}; for (let i = 0; i < 100; i++) deep = { deep }; assert.throws(() => rtc.clean(deep), /too large/);

// Two links over a pair of fake channels.
const wire = onMessage => { const pc = { addEventListener() {}, close() {} }; return rtc.makeLink(pc, { onMessage, onState() {} }); };
const heard = [], a = wire(() => {}), b = wire(m => heard.push(m));
let lose = false;
for (const label of ['solid', 'fast']) {
  const ends = [0, 1].map(() => ({ label, readyState: 'open', bufferedAmount: 0 }));
  ends[0].send = data => { assert.ok(Buffer.byteLength(data) < 65536); if (!lose) ends[1].onmessage({ data }); }; ends[1].send = () => {};
  a.useChannel(ends[0]); b.useChannel(ends[1]);
}
assert.equal(a.state, 'open');
a.send({ big: '€'.repeat(100000) }); a.send({ n: 2 }, { reliable: false });
assert.equal(heard[0].big.length, 100000); assert.equal(heard[1].n, 2);
lose = true; a.send({ big: 'x'.repeat(50000) }); lose = false; a.send({ n: 3 }); assert.equal(heard.at(-1).n, 3);

// The world for a joining computer: no other player's pack, no host-only records, and a farmer's own only with their playerId.
store.set('hobunjiSaveMeta', JSON.stringify({ characters: [{ id: 'ana', playerId: 'pa', nickname: 'Ana', gold: 9 }, { id: 'bo', playerId: 'pb', nickname: 'Bo' }],
  worlds: [{ id: 'w1', ownerCharacterId: 'ana', shippingStock: {}, pendingSupplyOrders: [], storage: { wood: 1 }, members: { ana: { nonGearInventory: { wood: 7 }, residence: 'r' }, bo: { visiting: true, nonGearInventory: { stone: 2 } } } }, { id: 'w2' }] }));
store.set('hobunji_farm_layout_v3:w1', '{"cols":3}'); store.set('hobunji_farm_layout_v3:w2', '{}'); store.set('hobunjiRuinSites.v1', '{"w1":{"cycle":1},"w2":{"cycle":2}}'); store.set('hobunjiSaveCheckpoint.auto.v1', '{"w1":1}'); store.set('someSetting', '1');
let pack = online.packWorld([{ id: 'bo', playerId: 'pb' }, { id: 'ana', playerId: 'pa' }]);
same(pack.world.members, { ana: { residence: 'r' }, bo: { visiting: true, nonGearInventory: { stone: 2 } } });
assert.equal('shippingStock' in pack.world, false); same(Object.keys(pack.storage), ['hobunji_farm_layout_v3:w1', 'hobunjiRuinSites.v1']); same(pack.storage['hobunjiRuinSites.v1'], { part: { cycle: 1 } });
assert.ok(!/"playerId"|"gold"/.test(JSON.stringify(pack)));
pack = online.packWorld([{ id: 'bo', playerId: 'guess' }]); same(pack.world.members.bo, { visiting: true });

// The hub: one computer speaks for one player, and only hears what is meant for it.
(async () => {
  const session = [], local = { send: m => session.push(['local', m.type]), close() {}, stats: () => ({}) }, links = [];
  const ctxRtc = { ...rtc, invite: async handlers => { const link = { sent: [], send(m) { this.sent.push(m); }, close() { handlers.onState('closed'); }, stats: () => ({}) }; links.push({ ...handlers, link }); return { id: 'i' + links.length, code: 'c', link, accept: async () => {} }; } };
  window.CoopRtc = ctxRtc; window.CoopSession = { getStatus: () => ({ role: 'host' }) };
  const heardByHost = [], hub = online.attach(local, m => heardByHost.push(m));
  const made = await online.invite(); assert.equal(made.url, 'https://example.test/docs/coop.html#c');
  const [one] = links; one.onState('open'); await online.invite(); const two = links[1]; two.onState('open');
  one.onMessage({ v: 4, type: 'state', role: 'join', from: 'p1' }); assert.equal(heardByHost.length, 0, 'nothing before hello');
  one.onMessage({ v: 4, type: 'hello', role: 'join', from: 'p1' }); two.onMessage({ v: 4, type: 'hello', role: 'join', from: 'p2' });
  two.onMessage({ v: 4, type: 'hello', role: 'join', from: 'p1' }); two.onMessage({ v: 4, type: 'chat', role: 'join', from: 'p1' }); two.onMessage({ v: 4, type: 'beat', role: 'host', from: 'p2' });
  assert.equal(heardByHost.length, 2, 'nobody speaks for somebody else or as the host');
  two.onMessage({ v: 4, type: 'world', role: 'join', from: 'p2', by: 'p1' }); assert.equal(heardByHost.at(-1).by, 'p2');
  hub.send({ type: 'beat' }); hub.send({ type: 'welcome', to: 'p1' }); hub.send({ type: 'world', for: 'p2' });
  same(one.link.sent.map(m => m.type), ['beat', 'welcome']); same(two.link.sent.map(m => m.type), ['beat', 'world']);
  one.onMessage({ v: 4, type: 'hello', role: 'join', from: 'p3' }); same(heardByHost.slice(-2).map(m => [m.type, m.from]), [['bye', 'p1'], ['hello', 'p3']], 'a reloaded game');
  two.link.close(); same([heardByHost.at(-1).type, heardByHost.at(-1).from], ['bye', 'p2']); assert.equal(online.debug().length, 1);
  console.log('coop online: ok'); process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
