'use strict';
// Crouch toggle, its real body volume from RangedWeapons.actorHitbox's rules, and the bindings it moved.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = file => fs.readFileSync(file, 'utf8');

const win = {};
vm.runInNewContext(read('docs/js/player-crouch.js'), { window: win });
const C = win.PlayerCrouch, player = {};
let can = true, acting = false;
C.init({ getPlayer: () => player, canCrouch: () => can, isActing: () => acting });
const run = s => { for (let t = 0; t < s; t += 0.05) C.update(0.05); };

run(0.5); assert.equal(C.poseLevel(), 0);
assert.equal(C.toggle(), false, 'off by default'); run(0.5); assert.equal(C.poseLevel(), 0);
C.setEnabled(true); assert.equal(C.toggle(), true); C.setEnabled(false); assert.equal(C.isCrouched(), false, 'switching it off stands up');
C.setEnabled(true);
assert.equal(C.toggle(), true); run(0.5);
assert.equal(player.crouchLevel, 1); assert.equal(C.speedMultiplier(), C.TUNING.speedMul);

// Whatever the body, a crouched head ends under low cover, and a standing centre clears that cover.
for (const [centre, height] of [[0.6, 0.6], [0.862, 0.784], [1.1, 1.0]]) {
  const cover = centre * C.TUNING.coverShare;
  assert(centre + height / 2 - C.bodyDrop(player, centre, height) < cover); assert(cover < centre);
}
assert.equal(C.bodyDrop({}, 0.862, 0.784), 0, 'only an actor that crouches is lowered');

acting = true; run(0.3); assert.equal(player.crouchLevel, 0, 'rises to attack'); assert.equal(C.isCrouched(), true);
acting = false; run(1); assert.equal(player.crouchLevel, 1, 'and ducks back');
can = false; run(0.5); assert.equal(player.crouchLevel, 0); assert.equal(C.isCrouched(), false);
assert.equal(C.toggle(), false);
can = true; run(0.5); assert.equal(player.crouchLevel, 0, 'a jump or dodge stands up for good');

// Bindings: left stick click crouches, mount moves to D-pad down, and saved remaps are left alone.
function load(saved) {
  const context = { window: { addEventListener() {}, dispatchEvent() {} }, CustomEvent: class {}, setInterval() {},
    localStorage: { getItem: () => saved ? JSON.stringify(saved) : null, setItem() {} } };
  vm.runInNewContext(read('docs/config/scratchbones-config.js'), context);
  vm.runInNewContext(read('docs/js/input-bindings.js'), context);
  const input = context.window.SCRATCHBONES_CONFIG.game.input;
  const map = device => Object.fromEntries(input.actions.filter(a => a[device]).map(a => [a.id, a[device]]));
  context.window.InputBindings.init({ INPUT_DEFAULTS: { ...input, desktop: map('desktop'), controller: map('controller') } });
  return context.window.InputBindings.loadInputBindings();
}
const pick = b => [b.controller.crouch, b.controller.toggleMount, b.desktop.crouch];
assert.deepEqual(pick(load(null)), ['Button10', 'Button13', 'KeyX']);
assert.deepEqual(pick(load({ controller: { toggleMount: 'Button10' }, desktop: {} })), ['Button10', 'Button13', 'KeyX'], 'an old default moves');
assert.deepEqual(pick(load({ controller: { toggleMount: 'Button10', swapTarget: 'Button13' }, desktop: { dodge: 'KeyX' } })), [null, 'Button10', null], 'no room: nothing is stolen');
assert.deepEqual(pick(load({ controller: { toggleMount: 'Button9' }, desktop: {} })), ['Button10', 'Button9', 'KeyX'], 'a remapped mount stays');
assert.deepEqual(pick(load({ controller: { toggleMount: 'Button10', crouch: null }, desktop: { crouch: null } })), [null, 'Button10', null], 'a later choice is kept');
console.log('player crouch OK');
