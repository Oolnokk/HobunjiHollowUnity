'use strict';
// A planned chestpiece is meant to be about a third of the maximum outfit weight, so everything wearable today (every slot in
// Heavy Wool, plus the heaviest forged piece per metal slot) stays within the other two thirds. A heavier item fails here on purpose.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const weaving = read('docs/js/clothing-weaving-system.js');
const tuning = name => Number(new RegExp(`${name}: ([\\d.]+)`).exec(weaving)[1]);
const minTakenMul = tuning('minKnockbackTakenMul');
assert.equal(minTakenMul, 0.25, 'outfit knockback resistance caps at 75%');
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
const perUnit = tuning('knockbackResistancePerUnit');
const freeUnits = tuning('knockbackFreeWeightUnits');
const heaviestResistance = (heaviestUnits - freeUnits) * perUnit;
const capUnits = freeUnits + (1 - minTakenMul) / perUnit;
assert(heaviestUnits <= capUnits * 2 / 3, `heaviest current outfit (${heaviestUnits.toFixed(1)} units) exceeds two thirds of the ${capUnits.toFixed(1)}-unit maximum`);
console.log(`PASS heaviest current outfit: ${heaviestUnits.toFixed(1)} units -> ${(100 * heaviestResistance).toFixed(1)}% resistance; cap at ${capUnits.toFixed(1)} units`);
