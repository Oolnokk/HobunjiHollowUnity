'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/js/dev-companion-visual-configs.js', 'utf8');
const profile = (species, gender) => ({ species, gender, anatomy: { portraitScale: .8, handScale: 1, footScale: 1, headScale: 1 }, anchors: { shoulderPerch: { scale: { x: 1, y: 1, z: 1 } } } });
const characters = { 'mao-ao::male': profile('mao-ao','male'), 'mao-ao::female': profile('mao-ao','female'), 'ghoul::male': profile('ghoul','male') };
let panel, rebuilds = 0;
const window = { DevCompanion: { registerCheatPanel(spec) { panel = spec; } },
  HOBUNJI_ATTACHMENT_RIG_PROFILES: { characters }, hobunjiTransformSpeciesId: s => s === 'ghoul' ? 'mao-ao' : s,
  SCRATCHBONES_CONFIG: { game: { assets: { pngPlaneAvatar: { portraitScaleBySpecies: {'mao-ao': .8} } } } },
  __hobunjiPlayerProfile: { appearance: { speciesId: 'mao-ao', gender: 'male' } },
  EquipmentPanel: { async refreshPlayerAvatar() { rebuilds++; } } };
vm.runInNewContext(source, {window, console});
(async () => {
  assert.equal(panel.tab, 'visual');
  const actions = panel.render().actions;
  assert(actions.every(a => a.path?.length));
  assert(actions.some(a => a.id === 'set|mao-ao::female|perch'));
  assert.equal((await panel.onAction('set|mao-ao::male|portraitScale',{value:'1.2'})).ok, true);
  assert.equal(characters['mao-ao::male'].anatomy.portraitScale, 1.2);
  assert.equal(characters['mao-ao::female'].anatomy.portraitScale, .8);
  assert.equal(window.SCRATCHBONES_CONFIG.game.assets.pngPlaneAvatar.portraitScaleBySpecies['mao-ao'].default,.8);
  assert.equal(rebuilds,1);
  assert.equal((await panel.onAction('set|ghoul::male|perch',{value:'1.5'})).ok, true);
  assert.equal(characters['ghoul::male'].anchors.shoulderPerch.scale.z,1.5);
  assert.equal(characters['mao-ao::male'].anchors.shoulderPerch.scale.z,1);
  assert.equal((await panel.onAction('set|mao-ao::male|portraitScale',{value:'Infinity'})).ok,false);
  assert.equal((await panel.onAction('set|__proto__|perch',{value:'2'})).ok,false);
  assert.equal((await panel.onAction('reset')).ok,true);
  assert.equal(characters['mao-ao::male'].anatomy.portraitScale,.8);
  assert.equal(window.SCRATCHBONES_CONFIG.game.assets.pngPlaneAvatar.portraitScaleBySpecies['mao-ao'], .8, 'restore exact scalar shape, not a permanent gender override');
  assert.equal(characters['ghoul::male'].anchors.shoulderPerch.scale.z,1);
  assert.equal(window.DevCompanionVisualConfigs.editedCount,0);
  const cfg = window.SCRATCHBONES_CONFIG.game.assets.pngPlaneAvatar;
  cfg.portraitScaleBySpecies['mao-ao'] = { male: .9, female: .7 };
  assert.equal(panel.render().actions.find(a => a.id === 'set|mao-ao::male|portraitScale').value, .9, 'display actual runtime value after external edit');
  assert.equal((await panel.onAction('set|mao-ao::male|portraitScale',{value:1.1})).ok,true);
  assert.equal((await panel.onAction('set|mao-ao::female|portraitScale',{value:1.3})).ok,true);
  assert.equal((await panel.onAction('reset')).ok,true);
  assert.equal(JSON.stringify(cfg.portraitScaleBySpecies['mao-ao']), JSON.stringify({male:.9,female:.7}));
  assert.equal((await panel.onAction('set|ghoul::male|portraitScale',{value:1.2})).ok,true);
  assert.equal(cfg.portraitScaleBySpecies.ghoul.male,1.2,'derived species can author independent portrait size');
  assert.equal((await panel.onAction('reset')).ok,true);
  assert.equal(Object.hasOwn(cfg.portraitScaleBySpecies,'ghoul'),false,'temporary inherited override is removed');
  console.log('Dev Companion visual configuration regression checks passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
