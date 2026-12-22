'use strict';
// The outfit knockback cap must leave exactly 1 tile of travel from the hardest innate sharp combo hit.
// Every factor is read from its real owner, so a balance change there fails here until KNOCKBACK_CAP follows.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const env = { console };
env.window = env;
vm.createContext(env);
const load = p => vm.runInContext(read(p), env, { filename: p });
load('docs/js/combat/combo-maneuvers.js');
load('docs/config/modular-weapons.js');
load('docs/js/combat/weapon-shape-stats.js');

const attacks = JSON.parse(read('docs/config/combat/attack-values.json'));
const game = read('docs/game.js');
const gameNumber = name => Number(new RegExp(`const ${name}\\s*=\\s*([\\d.]+)`).exec(game)[1]);
const TILE = gameNumber('TILE');
const DURATION = gameNumber('KNOCKBACK_DUR_S');
const config = read('docs/config/scratchbones-config.js');
const typeKnockback = type => Number(new RegExp(`"${type}":\\s*\\{[^}]*?"knockback":\\s*([\\d.]+)`).exec(config.slice(config.indexOf('damageTypeMultipliers')))[1]);
assert.equal(typeKnockback('sharp'), 1, 'sharp is the unmodified damage type');
assert(typeKnockback('blunt') > 1, 'blunt is the buffed one');

// Sweep weapons finish with Cleave, thrust weapons with Long Lunge. Each custom finisher scales its own form's step.
const steps = JSON.stringify(attacks);
const stepMul = name => Number(new RegExp(`"name":"${name}"[^}]*?"knockbackMul":([\\d.]+)`).exec(steps)[1]);
const finisher = { sweep: stepMul('Cleave'), thrust: stepMul('Long Lunge') };
const maneuver = Math.max(...env.ComboManeuvers.list('finisher').flatMap(d => d.impacts.map(i => i.knockback)));

// Strongest sharp weapon per form: fixed shapes from game.js, plus every Foundry haft/head pair.
const power = { sweep: 0, thrust: 0 };
for (const [, key, style, dmg] of game.matchAll(/^\s*(\w+):\s*\{ label:[^\n]*?animStyle: '(sweep|thrust)'[^\n]*?dmgType: '(sharp|blunt)'/gm)) {
  if (dmg === 'sharp') power[style] = Math.max(power[style], env.WeaponShapeStats.forShape(key).power);
}
const { shafts, heads } = env.MODULAR_WEAPON_CONFIG;
for (const shaft of Object.values(shafts)) {
  for (const [headKey, head] of Object.entries(heads)) {
    if (head.editorOnly || shaft.editorOnly || shaft.overrides?.[headKey]?.disallow || head.dmgType !== 'sharp') continue;
    const h = env.WeaponShapeStats.forShape(head.sourceShape).power;
    const combined = env.WeaponShapeStats.forShape(shaft.sourceShape).power * (1 + env.WeaponShapeStats.HEAD_INFLUENCE * (h - 1));
    // A Foundry weapon keeps its haft's animation form.
    const style = new RegExp(`^\\s*${shaft.sourceShape}:\\s*\\{[^\\n]*?animStyle: 'thrust'`, 'm').test(game) ? 'thrust' : 'sweep';
    power[style] = Math.max(power[style], combined);
  }
}

const basePxS = attacks.weaponAbilities.cut.knockbackPxS;
const hardestPxS = basePxS * maneuver * Math.max(finisher.sweep * power.sweep, finisher.thrust * power.thrust);

const weaving = read('docs/js/clothing-weaving-system.js');
const block = /const KNOCKBACK_CAP = Object\.freeze\((\{[\s\S]*?\})\);/.exec(weaving)[1];
const cap = vm.runInNewContext(`(${block})`);
assert.equal(cap.tilePx, TILE);
assert.equal(cap.impulseS, DURATION);
const minTakenMul = (cap.travelTiles * cap.tilePx) / (cap.basePxS * cap.finisherMul * cap.maneuverMul * cap.weaponPower * cap.impulseS);
const travelTiles = hardestPxS * minTakenMul * DURATION / TILE;
assert(Math.abs(travelTiles - 1) < 1e-9, `capped wearer travels ${travelTiles} tiles, expected 1`);
console.log(`PASS knockback cap: ${hardestPxS.toFixed(1)} px/s hardest sharp hit -> ${(100 * (1 - minTakenMul)).toFixed(2)}% max outfit resistance`);
