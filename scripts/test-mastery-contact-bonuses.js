// Basic attack types apply their rank-2/4 mastery bonuses on contact, once per cooldown per target,
// and each attack type scales its per-hit affliction buildup.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

let now = 1000;
const applied = [];
const player = {};
const window = {
  Combat: { deps: { player, currentWeaponKey: () => 'axe', weaponDamageTypeForTool: () => 'sharp', toolMasteryLevel: () => 5, spendMotesOfProwess: () => true } },
  ResourceSystem: {
    attackPowerForAttack: () => 10,
    addAffliction: (target, id, amount) => applied.push([id, amount]),
    applyTimedDebuff: (target, id, durationS, opts) => applied.push([id, opts.stacks]),
    bleedOut: (target, amount) => applied.push(['bleedout', amount]),
  },
  dispatchEvent() {},
};
const context = vm.createContext({ window, console, performance: { now: () => now }, document: { addEventListener() {} }, localStorage: { getItem: () => null }, CustomEvent: class {} });
for (const file of ['combat-attack-events', 'combat-progression']) vm.runInContext(fs.readFileSync(`docs/js/combat/${file}.js`, 'utf8'), context);
const progression = window.CombatProgression;

const row = progression.getTree('swingCombo', 'sharp')[1];
const index = row.findIndex(option => option.quickBonusDebuff?.id === 'exposed');
assert.ok(index >= 2, 'rank 2 of a basic combo offers the Quick bonuses as lessons');
assert.ok(progression.getTree('pokeCombo', 'sharp')[3].some(option => option.quickBonusDebuff), 'and rank 4');
assert.equal(progression.getTree('swingCombo', 'sharp')[2].filter(option => option.quickBonusDebuff).length, 0, 'other ranks do not');

window.__hobunjiPlayerProfile = {};
const effectId = row[index].effectId;
// Demonstration preview is the public way to apply a choice without owning its lesson.
progression.beginPreview('axe', 'swingCombo', 2, index, { demonstration: true });
const target = { health: 50 };
const hit = () => window.CombatAttackEvents.hit(null, { attacker: player, target, abilityId: 'swingCombo', weaponKey: 'axe', actualDamage: 3 });
hit();
hit();
assert.deepEqual(applied, [['exposed', 2]], 'one proc per cooldown per target');
now += 4001;
hit();
assert.equal(applied.length, 2);
window.CombatAttackEvents.hit(null, { attacker: {}, target: { health: 5 }, abilityId: 'swingCombo', weaponKey: 'axe' });
assert.equal(applied.length, 2, 'another actor never borrows the player weapon mastery');

// A Hyped/Echoed pair splits the bonus: each strike applies its share, stack counts rounded up.
now += 4001;
applied.length = 0;
const paired = window.CombatAttackEvents.hit(null, { attacker: player, target, abilityId: 'swingCombo', weaponKey: 'axe', actualDamage: 3, metadata: { feyHypedShare: 0.58 } });
paired.feyEchoBonus();
assert.deepEqual(applied, [['exposed', 2], ['exposed', 2]], '2 stacks x 58% rounds up on each strike');

const heavyExposed = progression.getTree('chargedBreaker', 'sharp')[1].find(option => option.quickBonusDebuff?.id === 'exposed');
assert.equal(heavyExposed.quickBonusDebuff.stacks, undefined, 'only combos are lightened; held attacks keep the standard contact grant');

assert.ok(progression.abilityScale('chargedBreaker') > 1 && progression.abilityScale('acceleratingFlurry') < 1);
console.log('mastery contact bonuses: ok');
