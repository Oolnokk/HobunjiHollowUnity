#!/usr/bin/env node
'use strict';
// Bird's-eye PNG of each wilderness zone's folded grid and road network, for
// tuning js/wilderness-roads.js without opening the game. Also walks every road
// anchor with the game's movement rules and exits non-zero if one is cut off.
//
//   node scripts/render-wilderness-overview.js <outDir> [seed,seed,...] [zoneId]
//
// Yellow = level road, orange = ramp, brown = cliff face, blue = water,
// purple = reserved chief camp ground, red squares = road anchors.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const zones = require('./wilderness-road-harness.js');

function png(file, width, height, rgb) {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buf => { let c = 0xffffffff; for (const x of buf) c = table[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (name, data) => {
    const length = Buffer.alloc(4), check = Buffer.alloc(4), body = Buffer.concat([Buffer.from(name), data]);
    length.writeUInt32BE(data.length); check.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, check]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) rgb.copy(raw, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

function draw(file, merged, workspace) {
  const S = 3, W = merged.cols * S, H = merged.rows * S, buf = Buffer.alloc(W * H * 3);
  const camp = workspace.runtimeClearings.find(c => c.use === 'big');
  let top = 1;
  for (const t of merged.tiles.values()) top = Math.max(top, t.elevTier || 0);
  const paint = (x, y, color) => { if (x >= 0 && y >= 0 && x < W && y < H) Buffer.from(color.map(Math.round)).copy(buf, (y * W + x) * 3); };
  for (const t of merged.tiles.values()) {
    const h = zones.tileHeight(t) / top;
    let color = [50 + h * 170, 90 + h * 140, 50 + h * 150];
    if (t.incline) color = [90 + h * 60, 70 + h * 50, 55 + h * 40];
    if (['river', 'stream', 'waterfall'].includes(t.type)) color = [60, 110, 200];
    if (t.type === 'path') color = [190, 160, 110];
    if (t.mapBoundary) color = [40, 35, 35];
    if (camp && t.c >= camp.x && t.c < camp.x + camp.w && t.r >= camp.y && t.r < camp.y + camp.h) color = [170, 80, 170];
    if (t.road) color = t.type === 'ramp' ? [255, 150, 40] : [255, 220, 90];
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) paint(t.c * S + x, t.r * S + y, color);
  }
  for (const p of Object.values(merged.roads.anchors)) {
    for (let y = -7; y <= 7; y++) for (let x = -7; x <= 7; x++) if (Math.max(Math.abs(x), Math.abs(y)) > 4) paint(p.col * S + x, p.row * S + y, [255, 0, 0]);
  }
  png(file, W, H, buf);
}

const [outDir, seeds = 'a', onlyZone] = process.argv.slice(2);
if (!outDir) { console.error('usage: node scripts/render-wilderness-overview.js <outDir> [seeds] [zoneId]'); process.exit(2); }
fs.mkdirSync(outDir, { recursive: true });
let failures = 0;
for (const zoneId of onlyZone ? [onlyZone] : zones.zoneIds) for (const seed of seeds.split(',')) {
  const { merged, workspace } = zones.build(zoneId, seed);
  const problems = zones.check(merged, workspace);
  failures += problems.length;
  draw(path.join(outDir, `${zoneId}_${seed}.png`), merged, workspace);
  console.log(zoneId, seed, Object.keys(merged.roads.anchors).join(','), problems.join('; ') || 'ok');
}
process.exit(failures ? 1 : 0);
