const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../docs/js/combat/combat-enchantments.js'), 'utf8');
const gear = { tools: { test: true }, weaponEnchantments: {} };
const effects = [];
const window = {
  Combat: { deps: { getGearInventory: () => gear } },
  ResourceSystem: {
    addAttackAffliction: (target, id, n) => { effects.push({ id, n }); return n; },
    addEnhancedResource: (target, id, n) => { effects.push({ id, n }); return n; },
    AFFLICTIONS: new Proxy({}, { get: (_, id) => ({ name: id }) }),
  },
};
new Function('window', source)(window);
const es = window.EnchantmentSystem;
const key = es.rangedKey('test');
const attacker = { health: 100 }, target = { health: 100 };
assert(es.equipBase('test', 0, 'frostbitten', { deferSave: true }));
assert(es.equipBase(key, 0, 'burning', { deferSave: true }));
assert(es.setFlourish(key, 'headshot', 'stormRenewal', { deferSave: true }));
assert(!es.setFlourish('test', 'headshot', 'stormRenewal', { deferSave: true }));
es.applyRangedImpact(attacker, target, 'test', 10, false);
const body = effects.splice(0);
es.applyRangedImpact(attacker, target, 'test', 20, true);
const head = effects.splice(0);
assert.equal(body.length, 1);
assert.equal(body[0].id, 'burningHealth');
assert.equal(head.length, 2);
assert.equal(head[0].n, body[0].n * 2);
assert.equal(head[1].id, 'currentStamina');
const saved = JSON.parse(JSON.stringify(es.serialize()));
es.load(saved);
assert.equal(es.stateFor(key).flourishes.headshot, 'stormRenewal');
assert.deepEqual(es.stateFor('test').base, ['frostbitten']);
console.log('Ranged enchantment separation, headshot scaling, Flourish gating and persistence passed.');
