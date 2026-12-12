'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = file => fs.readFileSync(file, 'utf8'); // Production source for wardrobe tests.
const win = { document: {} }; // Isolated real garment registry.
win.window = win;
vm.createContext(win);
for (const file of ['docs/config/pants-rigs.js', 'docs/js/pants-rig-core.js', 'docs/js/pants-garment-renderer.js']) vm.runInContext(read(file), win);
const renderer = win.PantsGarmentRenderer; // Same resolver used by gameplay and creation.
for (const speciesId of ['mao-ao', 'tletingan', 'harlyao', 'nuhongan']) {
  for (const gender of ['male', 'female']) {
    const cosmetics = Object.freeze(['rugged_poncho']); // Fallback must not change any inventory or NPC wardrobe.
    const result = renderer.resolvePresentation({ speciesId, gender, cosmetics });
    assert.equal(result.garmentId, 'pants_basic');
    assert.equal(result.appearance.primaryHex, '#FFF0CC');
    assert.equal(result.fallback, true);
    assert.equal(cosmetics.length, 1);
  }
}
for (const speciesId of ['kenkari', 'rakakoan', 'rakako-an', "rakako'an", 'porakaneki', 'omgurku', 'nohuknuk']) {
  assert.equal(renderer.resolvePresentation({ speciesId, gender: 'male' }), null, speciesId);
}
assert.equal(renderer.resolvePresentation({ speciesId: 'mao-ao', gender: 'female', noPants: true }), null);
const explicit = renderer.resolvePresentation({ speciesId: 'kenkari', gender: 'male', cosmetics: ['draped_pants'], bodyColors: { PANTS: { hex: '#336699' } } });
assert.equal(explicit.garmentId, 'draped_pants');
assert.equal(explicit.fallback, false);
assert.equal(explicit.appearance.primaryHex, '#336699');
const source = read('docs/onboarding-core.js'); // Run the actual creator eligibility helper.
const start = source.indexOf('  function starterClothingAllowed(');
const end = source.indexOf('  function starterEquippedCosmetics(', start);
assert(start >= 0 && end > start);
const allowed = vm.runInNewContext(source.slice(start, end) + ';starterClothingAllowed;', { window: win });
const appearance = { speciesId: 'mao-ao', gender: 'male' };
assert(!allowed({ id: 'fur_lined_hood', label: 'Fur-lined Hood', price: 0 }, appearance));
assert(!allowed({ id: 'fur_hood', label: 'Fur Hood', price: 25 }, appearance));
assert(allowed({ id: 'simple_hood', label: 'Simple Hood', price: 25 }, appearance));
assert(allowed({ id: 'pants_basic', category: 'pants', price: 25 }, appearance));
assert(!allowed({ id: 'pants_basic', category: 'pants', price: 25 }, { speciesId: 'omgurku', gender: 'male' }));
assert(read('docs/js/onboarding-character-creation-redesign.js').includes('profile?.pantsPresentation'));
console.log('Starter clothing eligibility and visual-only pants defaults passed.');
