'use strict';
// The outfit knockback cap must leave exactly 1 tile of travel from the hardest innate Harlyao-sword combo hit.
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

// A custom finisher scales the sweep finisher step.
const steps = JSON.stringify(attacks);
const stepMul = name => Number(new RegExp(`"name":"${name}"[^}]*?"knockbackMul":([\\d.]+)`).exec(steps)[1]);
const finisher = stepMul('Cleave');
const maneuver = Math.max(...env.ComboManeuvers.list('finisher').flatMap(d => d.impacts.map(i => i.knockback)));

// Reference weapon: whichever Harlyao sword shoves harder. Both are sharp sweep weapons, so they finish with Cleave.
const swords = ['harlyaoLongsword', 'harlyaoBroadsword'];
for (const key of swords) assert(new RegExp(`${key}:\\s*\\{[^\\n]*?animStyle: 'sweep'[^\\n]*?dmgType: 'sharp'`).test(game), key + ' is a sharp sweep weapon');
const power = Math.max(...swords.map(key => env.WeaponShapeStats.forShape(key).power));

const basePxS = attacks.weaponAbilities.cut.knockbackPxS;
const referencePxS = basePxS * finisher * maneuver * power;

const weaving = read('docs/js/clothing-weaving-system.js');
const block = /const KNOCKBACK_CAP = Object\.freeze\((\{[\s\S]*?\})\);/.exec(weaving)[1];
const cap = vm.runInNewContext(`(${block})`);
assert.equal(cap.tilePx, TILE);
assert.equal(cap.impulseS, DURATION);
const minTakenMul = (cap.travelTiles * cap.tilePx) / (cap.basePxS * cap.finisherMul * cap.maneuverMul * cap.weaponPower * cap.impulseS);
const travelTiles = referencePxS * minTakenMul * DURATION / TILE;
assert(Math.abs(travelTiles - 1) < 1e-9, `capped wearer travels ${travelTiles} tiles, expected 1`);
// A planned chestpiece is meant to be about a third of the maximum weight, so everything wearable today (every slot in Heavy Wool,
// plus the heaviest forged piece per metal slot) stays within the other two thirds. A heavier item fails here on purpose.
const slotUnits = vm.runInNewContext(`(${/const STANDARD_WEIGHT_BY_SLOT = Object\.freeze\((\{.*?\})\);/.exec(weaving)[1]})`);
const heavyMul = Number(/heavy: Object\.freeze\(\{[^}]*?weightMul: ([\d.]+)/.exec(weaving)[1]);
const metal = read('docs/js/metal-armor-system.js');
const masses = Object.fromEntries([...metal.matchAll(/slot: '(\w+)',[\s\S]{0,60}?referenceSteelMassKg: ([\d.]+)/g)].map(m => [m[1] + ':' + m[2], Number(m[2])]));
const bySlot = {}; // Heaviest forged mass per slot.
for (const [key, kg] of Object.entries(masses)) bySlot[key.split(':')[0]] = Math.max(bySlot[key.split(':')[0]] || 0, kg);
assert.deepEqual(Object.keys(bySlot).sort(), ['hat', 'pauldron'], 'metal armor slots changed: recheck the knockback curve');
const densest = Math.max(...[...metal.matchAll(/(?:Copper|Bronze): (8\.\d+)/g)].map(m => Number(m[1])));
const kgPerUnit = 1.6 / 4;
const metalUnits = Object.values(bySlot).reduce((sum, kg) => sum + kg * densest / 7.85 / kgPerUnit, 0);
const heaviestUnits = Object.entries(slotUnits).reduce((sum, [, units]) => sum + units * heavyMul, 0) + metalUnits; // Over-counts: the helm replaces the headband's hat slot.
const perUnit = Number(/knockbackResistancePerUnit: ([\d.]+)/.exec(weaving)[1]);
const freeUnits = Number(/knockbackFreeWeightUnits: ([\d.]+)/.exec(weaving)[1]);
const heaviestResistance = (heaviestUnits - freeUnits) * perUnit;
const capUnits = freeUnits + (1 - minTakenMul) / perUnit;
assert(heaviestUnits <= capUnits * 2 / 3, `heaviest current outfit (${heaviestUnits.toFixed(1)} units) exceeds two thirds of the ${capUnits.toFixed(1)}-unit maximum`);
console.log(`PASS heaviest current outfit: ${heaviestUnits.toFixed(1)} units -> ${(100 * heaviestResistance).toFixed(1)}% resistance; cap at ${capUnits.toFixed(1)} units`);
console.log(`PASS knockback cap: ${referencePxS.toFixed(1)} px/s Harlyao Broadsword hit -> ${(100 * (1 - minTakenMul)).toFixed(2)}% max outfit resistance`);
