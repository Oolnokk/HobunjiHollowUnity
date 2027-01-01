#!/usr/bin/env node
'use strict';
// The co-op server for a player's own computer (see "Your own server" in MULTIPLAYER.md). One file, no installs besides
// Node.js 18 or newer:   node hobunji-server.js
//
// It only passes messages between the host's game and the friends' games. The world still runs in the host's browser and
// is saved there; this program never looks into a message and stores nothing but its two codes (hobunji-server.json).
//
// Friends reach it through a tunnel, which gives this computer an https address without touching the router. If
// `cloudflared` is installed it is started automatically. Other ways:
//   --public https://name.example   the address friends can reach this program at (Tailscale Funnel, your own domain)
//   --no-tunnel                     do not start cloudflared
//   --port 8790                     another port
//
// Wire format, WebSocket text messages:
//   first from a client   !{"host":"<key>"} or !{"guest":"<token>","resume":"<random>"}
//   server to a client    !{...} about the connection (see tell())
//   game traffic          <kind><data>, kind '0' whole, '1' piece, 'f' may be dropped. With the host each one is prefixed with
//                         the guest's number: 12|0{...}
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const MAX_GUESTS = 3, MAX_SOCKETS = 24, HELLO_MS = 8000;
const PING_MS = 25000;                // Tunnels close quiet connections after about 100 seconds.
const MAX_FRAME = 1 << 20;            // The game cuts messages into far smaller pieces.
const MAX_BACKLOG = 48 << 20, FAST_BACKLOG = 1 << 18; // Bytes waiting for a slow receiver: give up / drop positions.
const GUEST_BYTES_PER_S = 2 << 20, GUEST_BURST = 24 << 20;

// ── WebSocket, the small part this needs ────────────────────────────────
function frame(opcode, body) {
  const size = body.length, head = Buffer.alloc(size < 126 ? 2 : size < 65536 ? 4 : 10);
  head[0] = 0x80 | opcode;
  if (size < 126) head[1] = size;
  else if (size < 65536) { head[1] = 126; head.writeUInt16BE(size, 2); }
  else { head[1] = 127; head.writeBigUInt64BE(BigInt(size), 2); }
  return Buffer.concat([head, body]);
}

function createClient(socket, onText, onClose) {
  let chunks = [], held = 0, parts = [], partSize = 0, closed = false, alive = true;
  const client = {
    get backlog() { return socket.writableLength; },
    send(text) { if (!closed) { socket.write(frame(1, Buffer.from(text))); if (socket.writableLength > MAX_BACKLOG) client.close(); } },
    ping() { if (!alive) { client.close(); return; } alive = false; if (!closed) socket.write(frame(9, Buffer.alloc(0))); },
    close(code = 1000) {
      if (closed) return;
      closed = true;
      const body = Buffer.alloc(2); body.writeUInt16BE(code);
      socket.end(frame(8, body)); setTimeout(() => socket.destroy(), 1000).unref();
      onClose();
    },
  };
  const gone = () => { if (!closed) { closed = true; socket.destroy(); onClose(); } };

  // Returns false when more bytes are needed.
  function read() {
    if (held < 2) return false;
    if (chunks.length > 1) chunks = [Buffer.concat(chunks)];
    const data = chunks[0], opcode = data[0] & 15, final = !!(data[0] & 128);
    let size = data[1] & 127, at = 2;
    if ((data[0] & 0x70) || !(data[1] & 128)) { client.close(1002); return false; } // Clients must mask; no extensions were agreed.
    if (size === 126) { if (held < 4) return false; size = data.readUInt16BE(2); at = 4; }
    else if (size === 127) { if (held < 10) return false; const big = data.readBigUInt64BE(2); size = big > BigInt(MAX_FRAME) ? MAX_FRAME + 1 : Number(big); at = 10; }
    if (size > MAX_FRAME || partSize + size > MAX_FRAME) { client.close(1009); return false; }
    if (held < at + 4 + size) return false;
    const mask = data.subarray(at, at + 4), body = Buffer.from(data.subarray(at + 4, at + 4 + size));
    for (let i = 0; i < size; i++) body[i] ^= mask[i & 3];
    held -= at + 4 + size;
    chunks = held ? [data.subarray(at + 4 + size)] : [];
    alive = true;
    if (opcode === 8) client.close();
    else if (opcode === 9) socket.write(frame(10, body));
    else if (opcode === 1 || opcode === 0) {
      if ((opcode === 1) === parts.length > 0) { client.close(1002); return false; }
      parts.push(body); partSize += size;
      if (final) { const text = Buffer.concat(parts).toString('utf8'); parts = []; partSize = 0; onText(text, text.length); }
    } else if (opcode !== 10) client.close(1003);
    return !closed;
  }
  socket.setNoDelay(true);
  socket.on('data', chunk => { if (closed) return; chunks.push(chunk); held += chunk.length; while (read()); });
  socket.on('error', gone); socket.on('close', gone); socket.on('end', gone);
  return client;
}

// ── The relay ───────────────────────────────────────────────────────────
function createServer({ key, token, log = () => {} }) {
  const equal = (a, b) => typeof a === 'string' && crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());
  const tell = (client, about) => client.send('!' + JSON.stringify(about));
  const guests = new Map(), everybody = new Set();
  let host = null, serial = 0, publicUrl = null;

  const hostInfo = () => ({ ready: true, url: publicUrl, token });

  function becomeHost(client) {
    const before = host;
    host = client;
    if (before) { for (const guest of guests.values()) tell(guest, { host: false }); tell(before, { refused: 'Another window took over hosting on your server.' }); before.close(4001); }
    tell(client, hostInfo());
    for (const [number, guest] of guests) { tell(client, { joined: number }); tell(guest, { host: true }); }
    log('The host’s game is connected.');
    return {
      text(text) {
        const at = text.indexOf('|'), guest = at > 0 && at < 12 ? guests.get(Number(text.slice(0, at))) : null;
        if (!guest) return;
        if (text[at + 1] === '!') { guest.close(4000); return; } // The host sends somebody away.
        if (text[at + 1] === 'f' && guest.backlog > FAST_BACKLOG) return;
        guest.send(text.slice(at + 1));
      },
      closed() {
        if (host !== client) return;
        host = null;
        for (const guest of guests.values()) tell(guest, { host: false });
        log('The host’s game is gone. Friends stay connected and go on when it is back.');
      },
    };
  }

  function becomeGuest(client, resume) {
    for (const other of guests.values()) if (resume && other.resume === resume) { other.close(4002); break; } // The same page, back after an interruption.
    if (guests.size >= MAX_GUESTS) { tell(client, { refused: 'The game is full.' }); client.close(4003); return null; }
    const number = ++serial;
    let allowance = GUEST_BURST, at = Date.now();
    client.resume = resume;
    guests.set(number, client);
    tell(client, { host: !!host });
    if (host) tell(host, { joined: number });
    log(`A friend connected (${guests.size} now).`);
    return {
      text(text, size) {
        const now = Date.now();
        allowance = Math.min(GUEST_BURST, allowance + (now - at) / 1000 * GUEST_BYTES_PER_S) - size; at = now;
        if (allowance < 0) { client.close(1008); return; }
        if (!host || text[0] === '!' || (text[0] === 'f' && host.backlog > FAST_BACKLOG)) return;
        host.send(number + '|' + text);
      },
      closed() { guests.delete(number); if (host) tell(host, { left: number }); log(`A friend left (${guests.size} now).`); },
    };
  }

  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    response.end('The Hobunji Hollow co-op server is running. Open the game to play.\n');
  });
  server.on('upgrade', (request, socket) => {
    const secret = request.headers['sec-websocket-key'];
    if (request.headers.upgrade?.toLowerCase() !== 'websocket' || typeof secret !== 'string' || everybody.size >= MAX_SOCKETS) { socket.on('error', () => {}); socket.end('HTTP/1.1 503 Busy\r\nConnection: close\r\n\r\n'); return; }
    socket.setTimeout(0);
    const accept = crypto.createHash('sha1').update(secret + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    let member = null;
    const client = createClient(socket, (text, size) => {
      if (member) { member.text(text, size); return; }
      let hello = null;
      try { hello = text[0] === '!' && text.length < 500 ? JSON.parse(text.slice(1)) : null; } catch (_) {}
      if (equal(hello?.host, key)) member = becomeHost(client);
      else if (equal(hello?.guest, token)) member = becomeGuest(client, typeof hello.resume === 'string' ? hello.resume : null);
      else { tell(client, { refused: hello?.host !== undefined ? 'The server does not know that code. Copy it from the server window again.' : 'This link no longer works. Ask the host for a new one.' }); client.close(4003); }
      if (member) clearTimeout(late);
    }, () => { clearTimeout(late); everybody.delete(client); member?.closed(); });
    const late = setTimeout(() => { if (!member) client.close(1008); }, HELLO_MS);
    everybody.add(client);
  });
  const pings = setInterval(() => { for (const client of Array.from(everybody)) client.ping(); }, PING_MS);
  pings.unref();

  return {
    server,
    setPublicUrl(url) { publicUrl = url; if (host) tell(host, hostInfo()); },
    status: () => ({ host: !!host, guests: guests.size, sockets: everybody.size }),
    stop() { clearInterval(pings); for (const client of Array.from(everybody)) client.close(1001); server.close(); },
  };
}

// ── The program ─────────────────────────────────────────────────────────
function loadCodes(file) {
  const good = value => typeof value === 'string' && /^[\w-]{20,}$/.test(value);
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (_) {}
  if (good(saved.key) && good(saved.token)) return saved;
  const fresh = { key: crypto.randomBytes(18).toString('base64url'), token: crypto.randomBytes(18).toString('base64url') };
  try { fs.writeFileSync(file, JSON.stringify(fresh, null, 2) + '\n', { mode: 0o600 }); } catch (error) { console.log('Could not save the codes, so they change next time: ' + error.message); }
  return fresh;
}

function startTunnel(port, onUrl, onMissing) {
  const beside = path.join(__dirname, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
  const command = process.env.HOBUNJI_CLOUDFLARED || (fs.existsSync(beside) ? beside : 'cloudflared');
  let child = null, stopped = false, wait = 2000;
  function run() {
    let missing = false, tail = '';
    child = spawn(command, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const look = data => {
      tail = (tail + data).slice(-4000);
      const url = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/.exec(tail)?.[0];
      if (url) { tail = ''; wait = 2000; onUrl(url); }
    };
    child.stdout.on('data', look); child.stderr.on('data', look);
    child.on('error', error => { missing = error.code === 'ENOENT'; if (missing) onMissing(); else console.log('The tunnel did not start: ' + error.message); });
    child.on('close', () => {
      if (stopped || missing) return;
      onUrl(null);
      console.log(`The tunnel stopped. Trying again in ${Math.round(wait / 1000)} seconds…`);
      setTimeout(() => { if (!stopped) run(); }, wait); wait = Math.min(60000, wait * 2);
    });
  }
  run();
  return () => { stopped = true; child?.kill(); };
}

function main(argv) {
  const option = name => { const at = argv.indexOf(name); return at >= 0 ? argv[at + 1] : undefined; };
  const port = Number(option('--port') || 8790);
  if (!Number.isInteger(port) || port < 1 || port > 65535) { console.log('--port needs a number from 1 to 65535.'); process.exit(1); }
  let fixed = null;
  if (option('--public')) {
    try { fixed = new URL(option('--public')); if (fixed.protocol !== 'https:') throw 0; } catch (_) { console.log('--public needs an address that starts with https://'); process.exit(1); }
  }
  const codes = loadCodes(option('--codes') || path.join(__dirname, 'hobunji-server.json'));
  const relay = createServer({ ...codes, log: text => console.log(new Date().toLocaleTimeString() + '  ' + text) });
  let stopTunnel = null;
  const quit = () => { stopTunnel?.(); relay.stop(); setTimeout(() => process.exit(0), 200); };
  process.on('SIGINT', quit); process.on('SIGTERM', quit);
  relay.server.on('error', error => { console.log(error.code === 'EADDRINUSE' ? `Port ${port} is in use. Is the server already running in another window?` : error.message); process.exit(1); });
  relay.server.listen(port, '127.0.0.1', () => { // Only this computer; friends come in through the tunnel.
    console.log(`\nHobunji Hollow co-op server\n\n  Your server code:  ${port}-${codes.key}\n\nIn the game: Settings > Play online with a friend > Invite, and paste that code once.\nKeep the code to yourself: whoever has it can take over hosting. Leave this window open while you play.\n`);
    if (fixed) { relay.setPublicUrl(fixed.href); console.log('Friends reach this computer at ' + fixed.href); return; }
    if (argv.includes('--no-tunnel')) { console.log('No tunnel: friends on other computers cannot connect.'); return; }
    console.log('Opening the way in for friends…');
    stopTunnel = startTunnel(port, url => { relay.setPublicUrl(url); if (url) console.log(`${new Date().toLocaleTimeString()}  Ready. The invite link in the game now works.`); },
      () => console.log('\ncloudflared is not installed, so friends cannot reach this computer yet. Install it, then start this again:\n  Windows:  winget install --id Cloudflare.cloudflared\n  Mac:      brew install cloudflared\n  Linux:    see https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/'));
  });
}

module.exports = { createServer };
if (require.main === module) main(process.argv.slice(2));
