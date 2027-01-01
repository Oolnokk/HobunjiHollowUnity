#!/usr/bin/env node
'use strict';
// The co-op server program (server/hobunji-server.js) and both ends of js/coop-relay.js over real sockets.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const vm = require('node:vm');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.join(__dirname, '..');
if (typeof WebSocket !== 'function') { console.log('co-op relay: skipped, this Node.js has no WebSocket client (22 or newer has)'); process.exit(0); }
const { createServer } = require('../server/hobunji-server.js');

const key = 'k'.repeat(24), token = 't'.repeat(24);
const ctx = vm.createContext({ console: { warn() {} }, WebSocket, URL, btoa, atob, TextEncoder, TextDecoder, crypto: globalThis.crypto, setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 1000) / 20 + (ms > 10000 ? 10000 : 0)), clearTimeout, performance });
ctx.window = ctx;
for (const file of ['coop-webrtc', 'coop-relay']) vm.runInContext(fs.readFileSync(path.join(root, `docs/js/${file}.js`), 'utf8'), ctx);
const relay = ctx.CoopRelay;
const until = async (test, what) => { for (let i = 0; i < 400; i++) { if (test()) return; await new Promise(r => setTimeout(r, 10)); } throw new Error('never happened: ' + what); };
const listen = (server, port = 0) => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve(server.address().port)); });

function newHost(port, useKey = key) {
  const seen = { info: null, links: new Map(), got: [], gone: [], states: [] };
  seen.relay = relay.host(port + '-' + useKey, {
    onInfo: info => { seen.info = info; }, onGuest: (number, link) => seen.links.set(number, link), onMessage: (number, message) => seen.got.push([number, message]),
    onGone: number => { seen.links.delete(number); seen.gone.push(number); }, onState: (state, note) => seen.states.push([state, note]),
  });
  return seen;
}
function newGuest(port, useToken = token) {
  const seen = { got: [], states: [] };
  seen.link = relay.join(relay.makeInvite('http://127.0.0.1:' + port, useToken), { onMessage: message => seen.got.push(message), onState: (state, note) => seen.states.push([state, note]) });
  return seen;
}
const last = list => list[list.length - 1];

(async () => {
  // Invites: https only (or this computer), and not confused with direct invites.
  const invite = 'https://x.test/docs/coop.html#' + relay.makeInvite('https://abc.trycloudflare.com/', token);
  assert.equal(relay.readInvite(invite).address, 'wss://abc.trycloudflare.com/');
  for (const bad of ['http://abc.test', 'javascript:1', 'file:///x']) assert.equal(relay.readInvite(relay.makeInvite(bad, token)), null);
  assert.equal(relay.readInvite('hello'), null);
  assert.throws(() => relay.host('nonsense', {}), /not a server code/);

  let server = createServer({ key, token });
  const port = await listen(server.server);

  const friend = newGuest(port); // May come before the host.
  await until(() => last(friend.states)[0] === 'waiting', 'waiting for the host');
  const host = newHost(port);
  await until(() => last(friend.states)[0] === 'open' && host.links.size === 1, 'both there');
  assert.equal(host.info.token, token); assert.equal(host.info.url, null);
  server.setPublicUrl('https://abc.trycloudflare.com'); await until(() => host.info.url, 'address');

  // Both ways, big messages with emoji on the cut, cleaned, and only to the one they are for.
  const second = newGuest(port);
  await until(() => host.links.size === 2, 'second friend');
  const [one, two] = [...host.links.keys()], big = 'a'.repeat(199998 - 8) + '🌾'.repeat(90000);
  friend.link.send({ big }); friend.link.send({ late: 1 }, { reliable: false }); // A position behind a big message is dropped.
  await until(() => host.got.length, 'big message'); friend.link.send({ html: '<b>' }, { reliable: false });
  await until(() => host.got.length === 2, 'guest to host');
  assert.equal(host.got[0][0], one); assert.ok(host.got[0][1].big.startsWith('aaa')); assert.equal(host.got[0][1].big.includes('\ufffd'), false); assert.equal(host.got[1][1].html, '‹b›');
  host.links.get(two).send({ hi: 2 }); host.links.get(one).send({ big }, { json: JSON.stringify({ big }) });
  await until(() => friend.got.length && second.got.length, 'host to guests');
  assert.equal(second.got[0].hi, 2); assert.equal(friend.got.length, 1); assert.equal(friend.got[0].big.length, host.got[0][1].big.length);

  // The host sends one away; the host's game reloads and the other friend stays.
  host.links.get(two).close(); await until(() => server.status().guests === 1 || last(second.states)[0] === 'connecting', 'sent away'); second.link.close();
  host.relay.stop(); await until(() => last(friend.states)[0] === 'waiting', 'host gone');
  assert.deepEqual(host.links.size, 0);
  const again = newHost(port); await until(() => last(friend.states)[0] === 'open' && again.links.size === 1, 'host back');

  // Another window takes over hosting: the friend is told to start afresh, the old window does not fight back.
  const states = friend.states.length, other = newHost(port);
  await until(() => last(again.states)[0] === 'refused' && other.links.size === 1, 'take-over');
  assert.match(last(again.states)[1], /took over/);
  assert.deepEqual(friend.states.slice(states).map(entry => entry[0]), ['waiting', 'open']);

  // Wrong codes are refused for good. Rubbish on the socket harms nobody.
  const thief = newHost(port, 'x'.repeat(24)), stranger = newGuest(port, 'y'.repeat(24));
  await until(() => last(thief.states)[0] === 'refused' && last(stranger.states)[0] === 'refused', 'refusals');
  const raw = async data => { const socket = net.connect(port, '127.0.0.1'); socket.on('error', () => {}); let all = ''; socket.on('data', d => { all += d.toString('latin1'); });
    socket.write('GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
    await until(() => all.includes('\r\n\r\n'), 'handshake'); assert.match(all, /s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/); socket.write(data); await until(() => socket.destroyed || socket.readableEnded, 'closed'); socket.destroy(); };
  await Promise.all([raw(Buffer.from([0x81, 0x01, 0x41])), raw(Buffer.from([0x81, 0xff, 0, 0, 1, 0, 0, 0, 0, 0, 1, 2, 3, 4])), raw(Buffer.from([0xf1, 0x80, 0, 0, 0, 0]))]);
  await until(() => server.status().sockets === 2, 'only host and friend left');

  // The server restarts on the same port: everybody comes back by themselves.
  server.stop(); await until(() => last(friend.states)[0] === 'connecting' && last(other.states)[0] === 'connecting', 'both notice');
  server = createServer({ key, token }); await new Promise(r => setTimeout(r, 400)); await listen(server.server, port); // Long enough that the tries have reached their longest pause.
  await until(() => last(friend.states)[0] === 'open' && last(other.states)[0] === 'open' && other.links.size === 1, 'both back');

  // No more than three friends.
  const crowd = [newGuest(port), newGuest(port), newGuest(port)];
  await until(() => crowd.some(guest => last(guest.states)[0] === 'refused'), 'full');
  assert.equal(server.status().guests, 3);
  for (const guest of [friend, ...crowd]) guest.link.close();
  other.relay.stop(); server.stop();

  // The program itself: finds the tunnel's address, keeps its codes, and is reachable from this computer only.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hobunji-relay-')), codes = path.join(dir, 'codes.json');
  const tunnel = path.join(dir, 'tunnel.js');
  fs.writeFileSync(tunnel, '#!/usr/bin/env node\nconsole.error("https://api.trycloudflare.com");setTimeout(()=>console.error("INF |  https://some-words-here.trycloudflare.com  |"),50);setInterval(()=>{},1000)\n', { mode: 0o755 });
  const probe = net.createServer(), free = await listen(probe); probe.close();
  const run = env => { const child = spawn(process.execPath, [path.join(root, 'server/hobunji-server.js'), '--port', String(free), '--codes', codes], { env: { ...process.env, ...env } }); child.text = ''; child.stdout.on('data', d => { child.text += d; }); return child; };
  try {
    if (process.platform !== 'win32') {
      const first = run({ HOBUNJI_CLOUDFLARED: tunnel });
      await until(() => /Ready/.test(first.text), 'the program is ready');
      const code = /code:\s+(\d+-[\w-]+)/.exec(first.text)[1], user = newHost(code.split('-')[0], code.slice(code.indexOf('-') + 1));
      await until(() => user.info?.url, 'address from the tunnel');
      assert.equal(user.info.url, 'https://some-words-here.trycloudflare.com');
      user.relay.stop(); first.kill(); await new Promise(r => first.once('close', r));
      const next = run({ HOBUNJI_CLOUDFLARED: path.join(dir, 'missing') });
      await until(() => /not installed/.test(next.text), 'says what is missing');
      assert.ok(next.text.includes(code), 'the code stays the same'); next.kill(); await new Promise(r => next.once('close', r));
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  console.log('co-op relay: ok');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
