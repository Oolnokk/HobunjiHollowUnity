#!/usr/bin/env node
'use strict';
// Runs the real compositor: which of the replica helm's sprites draw next to other worn clothing, front and behind.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const context = vm.createContext({ window: {}, console, Image: class {} });
for (const file of ['config/scratchbones-config.js', 'js/metal-armor-system.js', 'js/portrait-utils.js']) {
  vm.runInContext(fs.readFileSync(path.join(root, 'docs', file), 'utf8'), context);
}
const draws = [];
context.draws = draws;
vm.runInContext('loadImg = async url => ({ url }); drawPortraitLayer = (ctx, img) => draws.push(img.url);', context);
const option = (id, file) => context.portraitOptionFromJson({ id }, JSON.parse(fs.readFileSync(path.join(root, 'docs/config/cosmetics', file), 'utf8')));
const helm = option('replica_bzabag_helm', 'clothes/hat/replica_bzabag_helm.json');
const canvas = { width: 200, height: 200, getContext: () => ({ clearRect() {}, save() {}, restore() {}, scale() {} }) };

// The compositor only reads id/layers from these, so a stand-in is enough to trigger the id rules.
const stand = id => ({ id, layers: [] });
const cases = [
  ['alone', {}, true, true],
  ['hood', { hood: option('simple_hood', 'simple_hood.json') }, false, true],
  ['facewrap', { hood: option('facewrap', 'facewrap.json') }, true, true],
  ['mask', { mask: option('festivalmask_grehlr', 'clothes/masks/festivalmask_grehlr.json') }, true, false],
  ['hood and mask', { hood: stand('fine_hood'), mask: option('festivalmask_grehlr', 'clothes/masks/festivalmask_grehlr.json') }, false, false],
  ['headband', { upperFace: stand('appearance::hat::basic_headband') }, true, false],
  ['circlet', { upperFace: stand('tangedcirclet') }, true, false],
  ['flower crown', { upperFace: stand('appearance::hat::five_blossom_crown') }, true, false],
];

(async () => {
  for (const [name, worn, cloth, metal] of cases) {
    for (const view of ['front', 'behind']) {
      draws.length = 0;
      await context.renderProfile(canvas, { fighter: { speciesId: 'mao-ao', gender: 'male' }, hairFront: null, hat: helm, ...worn }, { portraitView: view, forceEyesOpen: true });
      const drew = part => draws.some(url => url.includes("bzabag's_helm-" + part));
      assert.equal(drew('cap'), cloth, `${name} ${view}: cloth cap`);
      assert.equal(drew(view === 'front' ? 'faceguard' : 'band'), metal, `${name} ${view}: metal`);
      if (view === 'front' && worn.mask && cloth) {
        const index = part => draws.findIndex(url => url.includes(part));
        assert(index('festivalmask') > index('helm-cap'), `${name}: the mask layers over the helm`);
      }
      if (view === 'front' && worn.hood?.layers.length) {
        const hoodAt = draws.findIndex(url => /hood|facewrap/.test(url)), guardAt = draws.findIndex(url => url.includes('faceguard'));
        assert(hoodAt >= 0, `${name}: the hood draws`);
        assert(guardAt < hoodAt, `${name}: covers the faceguard`);
      }
      if (view === 'behind' && cloth) assert(draws.some(url => url.includes('helm-cap_m_behind')), 'rear view uses the bent cap');
    }
  }
  // Oliphanti hoods redraw the trunk over the cloth; the tang repeats above that trunk, and in no other case.
  const circlet = option('tangedcirclet', 'clothes/hat/tangedcirclet.json');
  vm.runInContext("LAST_SPECIES_DATA_BY_ID = { mammakhbuur: { parentSpecies: 'mashtzarr' } };", context); // Mammakhbuur inherit Mashtzarr hoods and circlets, as the loaded species files make them.
  for (const speciesId of ['mashtzarr', 'mammakhbuur', 'mao-ao']) for (const gender of ['male', 'female']) for (const hat of [helm, circlet]) {
    for (const [name, hood] of [['none', null], ['fine_hood', option('fine_hood', 'fine_hood.json')], ['facewrap', option('facewrap', 'facewrap.json')]]) {
      for (const view of ['front', 'behind']) {
        draws.length = 0;
        await context.renderProfile(canvas, { fighter: { speciesId, gender }, hairFront: null, hat, hood }, { portraitView: view, forceEyesOpen: true });
        const label = `${speciesId} ${gender} ${hat.id} ${name} ${view}`;
        const tang = draws.findIndex(url => url.includes('-tang_')), trunk = draws.findIndex(url => url.includes('exposed_trunk'));
        assert.equal(tang >= 0, speciesId !== 'mao-ao' && name === 'fine_hood' && view === 'front', `${label}: tang layer`);
        if (tang >= 0) assert(trunk >= 0 && tang > trunk, `${label}: tang over the trunk`);
      }
    }
  }
  await maskSlot();
  console.log("Bzabag helm rear art and worn-clothing overrides passed.");
})().catch(error => { console.error(error); process.exitCode = 1; });

// The helm worn in the mask slot: a faceplate whose cap gives way to whatever is on the head or a hood.
async function maskSlot() {
  const armor = context.window.MetalArmorSystem;
  const item = (uid, slot = 'hat') => ({ uid, cosmeticId: 'replica_bzabag_helm', baseCosmeticId: 'replica_bzabag_helm', slot, materialKind: 'metal', metalKey: 'nativeCopper', colorA: { hex: '#a33b2b' } });
  const clothing = { hat: item('home'), mask: item('face'), hood: null };
  const worn = armor.wornArticles(clothing);
  assert.deepEqual(Array.from(worn, piece => piece.slot), ['hat', 'mask'], 'each article reports the slot it is worn in');
  assert.equal(clothing.mask.slot, 'hat', 'the saved article keeps its home slot');
  assert.deepEqual(Array.from(armor.wearSlotsFor(item('x'))), ['hat', 'mask']);
  assert.deepEqual(Array.from(armor.wearSlotsFor({ cosmeticId: 'tangedcirclet', slot: 'hat' })), ['hat']);
  const colors = pieces => armor.decorateBodyColorsWithMetalArmor({}, pieces);
  const onMask = colors(armor.wornArticles({ mask: item('face') }));
  const both = colors(worn);
  const hats = {
    none: null,
    kasa: option('riverlandskasa_wide', 'riverlandskasa_wide.json'),
    headband: option('basic_headband', 'basic_headband.json'),
    circlet: option('tangedcirclet', 'clothes/hat/tangedcirclet.json'),
    crown: option('five_blossom_crown', 'five_blossom_crown.json'),
    helm,
  };
  for (const [name, hat] of Object.entries(hats)) for (const hoodName of ['none', 'hood']) for (const view of ['front', 'behind']) {
    const label = `mask slot, ${name} hat, ${hoodName}, ${view}`;
    const hood = hoodName === 'hood' ? option('simple_hood', 'simple_hood.json') : null;
    draws.length = 0;
    await context.renderProfile(canvas, { fighter: { speciesId: 'tletingan', gender: 'male' }, hairFront: null, hat, hood, bodyColors: name === 'helm' ? both : onMask }, { portraitView: view, forceEyesOpen: true });
    const all = fragment => draws.map((url, i) => url.includes(fragment) ? i : -1).filter(i => i >= 0);
    const plate = all(view === 'front' ? 'helm-faceguard' : 'helm-band'), cap = all('helm-cap');
    assert.equal(plate.length, 1, `${label}: one faceplate, the mask slot's`);
    // Cloth: the hat-slot helm's if there is one; otherwise the faceplate's own cap only on a bare head.
    assert.equal(cap.length, !hood && (name === 'none' || name === 'helm') ? 1 : 0, `${label}: cap`);
    const under = { headband: 'headband', circlet: 'tangedcirclet', crown: 'flowercrown' }[name];
    if (under && view === 'front') assert(all(under).length && Math.max(...all(under)) < plate[0], `${label}: worn beneath the faceplate`);
    if (name === 'kasa' && view === 'front') assert(all('kasa').some(i => i > plate[0]), `${label}: kasa over the faceplate`);
    if (hood && view === 'front') assert(all('hood').some(i => i > plate[0]), `${label}: hood over the faceplate`);
  }
}
