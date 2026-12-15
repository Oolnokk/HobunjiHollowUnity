'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/game.js', 'utf8');
const start = source.indexOf('function transitionCreatureToDeath(');
const end = source.indexOf('function damageCreature(', start);
assert(start >= 0 && end > start);
const makeActor = () => ({ id: 'flurry-captain', health: 0, x: 100, y: 100, isBandit: true });
for (const failing of ['telegraph', 'faction', 'voice', 'motes', 'combat XP', 'activity event', 'corpse begin', null]) {
  const c = makeActor(), hostileObjects = new Set([c]), companionObjects = new Set(), corpseObjects = new Set();
  const logs = [], calls = [];
  const step = name => { calls.push(name); if (name === failing) throw new Error('injected ' + name); };
  const context = { hostileObjects, companionObjects, TILE: 32, MOTES_PER_KILL: 1,
    awardMotesOfProwess: () => step('motes'),
    window: {
      __farmLog: msg => logs.push(msg),
      Combat: { telegraph: { cancel: () => step('telegraph') } },
      PorakanekiFactionRules: { noteCreatureDeath: () => step('faction') },
      AnimalVocalizations: { releaseCreature: () => step('voice') },
      PlayerDowned: { isTeamKill: () => true },
      SkillSystem: { awardCreatureKill: () => step('combat XP') },
      HobunjiActivityEvents: { emitCreatureKilled: () => step('activity event') },
      CreatureDeath: {
        begin(actor) { step('corpse begin'); corpseObjects.add(actor); actor.state = 'dying'; },
        recover(actor) { corpseObjects.add(actor); actor.state = 'corpse'; },
      },
    },
  };
  vm.runInNewContext(source.slice(start, end) + '\nthis.transition = transitionCreatureToDeath;', context);
  assert.equal(context.transition(c, 0, 0), true);
  assert.equal(hostileObjects.has(c), false);
  assert.equal(corpseObjects.has(c), true, 'a lethal hit always reaches corpse ownership: ' + failing);
  assert.equal(context.transition(c, 0, 0), false, 'repeated lethal strikes do not re-award or register');
  assert.equal(calls.filter(name => name === 'corpse begin').length, 1);
  if (failing && failing !== 'corpse begin') assert(logs.some(msg => msg.includes(failing)), 'failed optional callback is logged');
}
assert.match(source, /advanceKnockbackLedgeFall\(c, entityDt\);\s*if \(c\._deathTransitionStarted\) continue/);
assert.match(source, /resolveKnockbackCollision\(c, ckSwept,[^\n]+\n\s*c\.knockbackT = 0;\s*if \(c\._deathTransitionStarted\)/);
assert.match(source, /if \(!c\._downed && !c\._deathTransitionStarted\) transitionCreatureToDeath\(c, c.x, c.y\)/);
console.log('lethal knockback corpse handoff checks passed');
