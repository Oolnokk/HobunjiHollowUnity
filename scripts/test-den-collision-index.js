#!/usr/bin/env node
'use strict';
// The den spatial index (docs/js/grid-tile-accessors.js) must answer every tile exactly as the full scan does:
// legacy shells with their doorway gaps, cliff-backed entrance swathes, collapsed dens, and authored collision
// rects/bounds that extend beyond the den footprint (including across index cell edges).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = { console };
context.window = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync('docs/js/grid-tile-accessors.js', 'utf8'), context, { filename: 'grid-tile-accessors.js' });
const api = context.GridTileAccessors;

let seed = 7;
const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const area = 'zone';
const dens = [];
const authored = new Map();
for (let i = 0; i < 400; i++) {
  const den = { x: Math.floor(rand() * 300), y: Math.floor(rand() * 300), w: 2 + Math.floor(rand() * 6), h: 2 + Math.floor(rand() * 5) };
  den.mouthAnchor = { x: den.x + Math.floor(den.w / 2), y: den.y + den.h };
  if (rand() < 0.2) den.collapsed = true;
  if (rand() < 0.2) { den.cliffBacked = true; den.mouthAnchor.y = den.y + 1; }
  if (rand() < 0.3) { // Authored collider straddling a 16-tile cell boundary beyond the footprint.
    const rect = { x: den.x - 3, y: den.y + den.h, w: 4, h: 3 };
    authored.set(den, { rects: [rect], bounds: { x: den.x - 3, y: den.y, w: den.w + 3, h: den.h + 3 }, useLegacyCave: rand() < 0.5 });
  }
  dens.push(den);
}
context.ZoneDenTotemFeatures = { denEntranceCollisionState: den => authored.get(den) || null, denCollisionGeneration: () => 1 };
api.init({ _zoneLayouts: new Map([[area, { dens }]]) });

function sweep() {
  const out = [];
  for (let row = -2; row < 312; row++) for (let col = -4; col < 312; col++) out.push(api.isAnimalDenCollisionTile(col, row, area) ? 1 : 0);
  return out;
}
api.setDenIndexEnabled(false);
const full = sweep();
api.setDenIndexEnabled(true);
const indexed = sweep();
assert.ok(full.some(Boolean), 'fixture has solid den tiles');
assert.deepEqual(indexed, full, 'indexed den collision matches the full scan on every tile');
const snap = api.debugSnapshot().denIndex;
assert.ok(snap.builds >= 1 && snap.candidates < snap.queries * 2, `queries test only nearby dens (${JSON.stringify(snap)})`);

// The list changing (a den appended) rebuilds the index at once.
const added = { x: 500, y: 500, w: 3, h: 3, mouthAnchor: { x: 501, y: 503 } };
dens.push(added);
assert.equal(api.isAnimalDenCollisionTile(500, 500, area), true, 'a den added to the list collides immediately');
console.log('den collision index: ok');
