// Shipped game config must not bake in absolute CDN/preview-host URLs (raw.githack.com, rawcdn.githack.com, rawgit.com):
// authoring on a CDN-hosted preview build once wrote them into the temple map, so every player's first scene fetched
// pattern textures from a third-party host (blocked/offline => missing patterns, and it bypasses the game's asset preload).
// Use docs-relative paths such as "assets/patterns/motif_winding_roots.png" instead.
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const CONFIG_DIR = path.join(__dirname, '..', 'docs', 'config');
const BAD = /https?:\/\/(?:raw|rawcdn)\.githack\.com|https?:\/\/rawgit\.com/i;
const offenders = [];
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.json')) {
      const text = fs.readFileSync(full, 'utf8');
      const hits = text.split('\n').reduce((n, line) => n + (BAD.test(line) ? 1 : 0), 0);
      if (hits) offenders.push(`${path.relative(path.join(__dirname, '..'), full)} (${hits} line${hits === 1 ? '' : 's'})`);
    }
  }
})(CONFIG_DIR);
assert.deepStrictEqual(offenders, [], `absolute CDN URLs baked into shipped config:\n  ${offenders.join('\n  ')}`);
console.log('test-no-cdn-urls-in-config: ok');
