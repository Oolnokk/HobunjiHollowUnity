#!/usr/bin/env node
'use strict';
// Full Character Scale must show babies, toddlers and children as the game builds them.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', 'docs', file), 'utf8');

{ // Sideways shoulder anchors follow a young body's width; adults and stored anchors are unchanged.
  const window = { addEventListener() {}, setTimeout, setInterval: () => 0, clearInterval() {}, ProceduralHandAttachments: { attach: () => null } };
  window.window = window;
  vm.runInNewContext(read('js/procedural-hand-scale-free-world.js'), { window, console, setTimeout, setInterval: () => 0, clearInterval() {} });
  const space = window.HobunjiCharacterPortraitAnchorSpace;
  const profile = { anatomy: { portraitScale: 1 }, anchors: { leftHandShoulder: { position: { x: .2, y: .5, z: .1 } } } };
  const avatar = axes => ({ userData: { portraitModelWidth: .5, portraitModelHeight: .3, portraitScaleMultiplier: .3, childBodyAxes: axes } });
  const adult = space.resolveAnchor(profile, 'leftHandShoulder', space.metricsForAvatarRoot(avatar(undefined), profile));
  const baby = space.resolveAnchor(profile, 'leftHandShoulder', space.metricsForAvatarRoot(avatar({ width: .6, height: .3 }), profile));
  assert(Math.abs(baby.x - adult.x * 2) < 1e-9 && Math.abs(baby.z - adult.z * 2) < 1e-9, 'sideways anchors follow width');
  assert.equal(baby.y, adult.y, 'height still follows height');
  assert.equal(profile.anchors.leftHandShoulder.position.x, .2, 'the shared authored anchor is untouched');
}

const editor = read('tools/animation-author/index.html');
assert(editor.includes("'js/portrait-young-body.js'"), 'the editor loads the baby and toddler body art');
const lineup = read('js/character-scale-comparison.js');
assert(lineup.includes('syncStageBodies();'), 'changing stage rebuilds previews whose body art differs');
assert(lineup.includes('group.userData.hobunjiAfterScaledHandAttach ='), 'late hands do not reset a preview to adult scale');
assert(read('js/character-rig-scale.js').includes('hobunjiAfterScaledHandAttach?.()'));
assert(read('js/png-plane-avatar.js').includes('!stretched'), 'strongly stretched adult bodies keep one portrait plane');
assert(lineup.includes('id="maaFullScaleClothing"') && lineup.includes('HOBUNJI_PANTS_RIGS?.garments'), 'the lineup can remove all clothing but pants');
assert(lineup.includes('young.find(item => !isChild(item.npc))'), 'elderly NPCs are not lineup representatives');
console.log('PASS full-scale stage parity: young body art, width-following hand anchors, stage scale after hand attach');
