// Bronze furniture parts take tin bronze's verdigris from game.js METAL_DEFS.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const read = file => fs.readFileSync(path.join(__dirname, '..', 'docs', file), 'utf8');
const hex = read('game.js').match(/tinBronze:\s*\{[^}]*verdigrisHex:\s*'(#[0-9A-Fa-f]{6})'/)[1];
const bronze = { fortCaskStack: /^Hoop/, fortBronzeSpit: /./, fortWeaponHook: /./, fortWeaponRack: /./, standingLamp: /^Bronze/, ruinDungeonChestT2: /Trim|Band|Lock/ };
for (const [key, names] of Object.entries(bronze)) {
  const parts = JSON.parse(read(`config/furniture-authored/${key}.json`)).parts.filter(p => names.test(p.name));
  assert(parts.length, key);
  for (const p of parts) assert(p.materialFillEnabled && p.materialTexture && p.materialFillColor === hex, `${key} ${p.name}`);
}
assert(read('js/ruined-fort-locks.js').includes(`'${hex}'`), 'fort fittings fall back to the same verdigris');
console.log('bronze verdigris OK');
