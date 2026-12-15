// Crossbow-type ranged weapons are held in both hands: the default grip data gives them a trigger-hand grip on
// the stock and an enabled ranged offhand span on the rail, and the ranged context turns that span into a
// constant two-hand state (ranged poses have no 2H blend channel, so without this the offhand never attaches).
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');

const source = fs.readFileSync('docs/js/hand-tool-grips.js', 'utf8');

for (const key of ['crossbow', 'scatterbow']) {
  const entry = source.match(new RegExp(`\\n      ${key}: \\{([\\s\\S]*?)\\n      \\},`));
  assert.ok(entry, `${key} has a default grip entry`);
  assert.match(entry[1], /rangedSecondaryGripSpan: \{ enabled: true, startZ: 0\.0\d+, endZ: 0\.0\d+ \}/, `${key} offhand cups the rail ahead of the latch`);
  assert.match(entry[1], /rangedPrimaryGrip: \{ position: \{ x: -0\.04, y: -0\.04, z: -0\.1\d* \}/, `${key} trigger hand wraps the stock behind the latch`);
}

assert.match(source, /const RANGED_TWO_HAND_STATE = Object\.freeze\(\{ enabled: true, influence: 1, percent: 50, primaryPercent: 50 \}\);/);
assert.match(source, /if \(normalizeGripContext\(context\) === 'ranged'\) return secondaryGripSpanForTool\(value, context\) \? RANGED_TWO_HAND_STATE : null;/,
  'an enabled ranged offhand span yields a two-hand state in the ranged context');

console.log('crossbow two-hand grip: ok');
