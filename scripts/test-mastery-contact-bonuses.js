// Basic attack types apply their rank-2/4 bonuses on each accepted contact, including capped Bleedout,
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
    applyAttackAfflictions: (target, opts) => { assert.equal(opts.attacker, player); assert.equal(opts.unscaledWeaponAfflictions, true); for (const [id, mul] of Object.entries(opts.afflictionBonuses)) applied.push([id, mul * 10]); },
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
assert.doesNotMatch(row[index].desc, /once per|cooldown/i);
// Demonstration preview is the public way to apply a choice without owning its lesson.
progression.beginPreview('axe', 'swingCombo', 2, index, { demonstration: true });
const target = { health: 50 };
const hit = () => window.CombatAttackEvents.hit(null, { attacker: player, target, abilityId: 'swingCombo', weaponKey: 'axe', actualDamage: 3 });
hit();
now += 100;
hit();
assert.deepEqual(applied, [['exposed', 2], ['exposed', 2]], 'both hits build stacks within the old four-second cooldown');
now += 100;
hit();
assert.equal(applied.length, 3);
window.CombatAttackEvents.hit(null, { attacker: {}, target: { health: 5 }, abilityId: 'swingCombo', weaponKey: 'axe' });
assert.equal(applied.length, 3, 'another actor never borrows the player weapon mastery');

// A Hyped/Echoed pair splits the bonus: each strike applies its share, stack counts rounded up.
applied.length = 0;
const paired = window.CombatAttackEvents.hit(null, { attacker: player, target, abilityId: 'swingCombo', weaponKey: 'axe', actualDamage: 3, metadata: { feyHypedShare: 0.58 } });
paired.feyEchoBonus();
assert.deepEqual(applied, [['exposed', 2], ['exposed', 2]], '2 stacks x 58% rounds up on each strike');
const newTarget = {health: 50}; // Echo intersects a different target than the original.
progression.applyContactBonuses({...paired,target:newTarget, metadata:{feyHypedReplay:true,feyHypedShare:.58}},true);
assert.equal(applied.length,3);
progression.applyContactBonuses({...paired,target:newTarget, metadata:{feyHypedReplay:true,feyHypedShare:.58}});
assert.equal(applied.length,3,'ordinary replay event cannot duplicate a contact proc');
target.health=0;
paired.feyEchoBonus();
assert.equal(applied.length,3,'lethal echoes cannot add statuses to a corpse');
target.health=50;

// All basic ability contact paths (including fast flurry ticks) share this rule.
for (const abilityId of ['pokeCombo', 'chargedBreaker', 'acceleratingFlurry', 'counterShield']) {
  const options = progression.getTree(abilityId, 'sharp')[1];
  const pick = options.findIndex(option => option.quickBonusDebuff?.id === 'exposed');
  progression.beginPreview('axe', abilityId, 2, pick, { demonstration: true });
  applied.length = 0;
  for (let i = 0; i < 3; i++) window.CombatAttackEvents.hit(null, { attacker: player, target, abilityId, weaponKey: 'axe' });
  const stacks = abilityId === 'pokeCombo' ? 2 : 8;
  assert.deepEqual(applied, Array(3).fill(['exposed', stacks]), abilityId + ' builds on every hit');
}

// Burst afflictions also accumulate per hit, not just timed debuffs.
const burstIndex = row.findIndex(option => option.quickBonusAfflictions);
progression.beginPreview('axe', 'swingCombo', 2, burstIndex, { demonstration: true });
applied.length = 0;
hit();
hit();
assert.equal(applied.length, 2);
assert.ok(applied[0][1] > 0);
assert.deepEqual(applied[0], applied[1]);

// Bleedout converts a fixed amount of existing Bleeding Health on each hit.
const bleedoutIndex = row.findIndex(option => option.quickBonusInstantEffect?.id === 'bleedout');
assert.doesNotMatch(row[bleedoutIndex].desc, /once per|cooldown/i);
progression.beginPreview('axe', 'swingCombo', 2, bleedoutIndex, { demonstration: true });
applied.length = 0;
hit();
hit();
assert.deepEqual(applied, [['bleedout', 1.9], ['bleedout', 1.9]], 'two consecutive hits each request only the light amount');
const bleedPair = window.CombatAttackEvents.hit(null, { attacker: player, target, abilityId: 'swingCombo', weaponKey: 'axe', actualDamage: 3, metadata: { feyHypedShare: .5 } });
bleedPair.feyEchoBonus();
assert.deepEqual(applied.slice(-2), [['bleedout', .95], ['bleedout', .95]], 'paired strikes still split the requested amount');

const heavyExposed = progression.getTree('chargedBreaker', 'sharp')[1].find(option => option.quickBonusDebuff?.id === 'exposed');
assert.equal(heavyExposed.quickBonusDebuff.stacks, undefined, 'only combos are lightened; held attacks keep the standard contact grant');

assert.ok(progression.abilityScale('chargedBreaker') > 1 && progression.abilityScale('acceleratingFlurry') < 1);
console.log('mastery contact bonuses: ok');
