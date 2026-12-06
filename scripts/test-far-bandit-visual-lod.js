'use strict';
// Far bandits share the wildlife visual LOD: a bandit with no player target hides (avatar,
// shadow and both weapon holders) beyond the calm/combat release radii; anyone fighting a
// player, tribe hunters and sealed cave bodies stay pinned; a hidden bandit dies visibly.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const context = {
  Math, performance: { now: () => 0 }, localStorage: { getItem: () => null, setItem() {} },
  window: {
    SCRATCHBONES_CONFIG: { game: { wildlifeStreaming: { wakeRadiusTiles: 14, releaseRadiusTiles: 18, combatReleaseRadiusTiles: 32 } } },
  },
};
vm.runInNewContext(fs.readFileSync('docs/js/entity-distance-lod.js', 'utf8'), context);
vm.runInNewContext(fs.readFileSync('docs/js/wildlife-visual-lod.js', 'utf8'), context);
const lod = context.window.WildlifeVisualLod;
const bandit = extra => Object.assign({
  isBandit: true, health: 30, state: 'idle',
  avatarRef: { group: { visible: true } }, groundShadow: { visible: true },
  _banditToolHolder: { visible: true }, _banditRangedToolHolder: { visible: false },
}, extra);

const calm = bandit({ state: 'station-wander' });
assert.equal(lod.update(calm, 17), false, 'inside the calm release radius');
assert.equal(lod.update(calm, 20), true, 'a calm far bandit hides');
assert.equal(calm.avatarRef.group.visible, false);
assert.equal(calm.groundShadow.visible, false);
assert.equal(calm._banditToolHolder.visible, false, 'the melee weapon holder hides with the body');
assert.equal(lod.update(calm, 15), true, 'hysteresis: still hidden between wake and release');
assert.equal(lod.update(calm, 14), false, 'wakes at the wake radius');
assert.equal(calm.avatarRef.group.visible, true);
assert.equal(calm._banditToolHolder.visible, true);
assert.equal(calm._banditRangedToolHolder.visible, false, 'an unequipped ranged holder stays hidden on wake');

const brawler = bandit({ state: 'patrol-chase', targetCreature: { health: 10 } });
assert.equal(lod.update(brawler, 25), false, 'fighting wildlife keeps the wider combat radius');
assert.equal(lod.update(brawler, 33), true, 'a far fight with animals hides');

const duelist = bandit({ state: 'chase', targetPlayer: { id: 'p' } });
assert.equal(lod.update(duelist, 60), false, 'a bandit fighting a player is never hidden');
const hunter = bandit({ state: 'patrol-chase', isTribeHunter: true });
assert.equal(lod.update(hunter, 60), false, 'tribe hunters keep their own visibility owner');
const sealed = bandit({ _caveCoffinSealed: true });
sealed.avatarRef.group.visible = false;
assert.equal(lod.update(sealed, 60), false);
assert.equal(sealed.avatarRef.group.visible, false, 'a sealed cave body is never re-shown by the LOD');

assert.equal(lod.update(brawler, 40), true);
brawler.health = 0;
assert.equal(lod.revealHiddenBandit(brawler), true);
assert.equal(brawler.avatarRef.group.visible, true, 'a bandit killed far away leaves a visible corpse');
assert.equal(brawler._wildlifeVisualLodHidden, false);

context.window.__hobunjiFarBanditLod = false;
const pinned = bandit({ state: 'idle' });
assert.equal(lod.update(pinned, 80), false, 'A/B switch restores the old always-visible bandits');
console.log('far bandit visual LOD: ok');
