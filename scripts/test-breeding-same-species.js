'use strict';
// Breeding is same-species only: the shared rule, and both places that can act on a pair.
const assert = require('node:assert/strict');
const fs = require('node:fs');

const animals = fs.readFileSync('docs/js/farm-animals.js', 'utf8');
const start = animals.indexOf('  function sameSpecies(');
const window = { CreatureGenetics: { SPECIES_ALIAS: { 'uumkaoii-wild': 'uumkaoii' } } };
const sameSpecies = new Function('window', animals.slice(start, animals.indexOf('  function refsEqual(', start)) + 'return sameSpecies;')(window);
assert.equal(sameSpecies('uumkaoii', 'uumkaoii'), true);
assert.equal(sameSpecies('uumkaoii', 'uumkaoii-wild'), true, 'variant kinds count as their base species');
assert.equal(sameSpecies('uumkaoii', 'grehlr'), false);
assert.equal(sameSpecies(undefined, undefined), false, 'a missing parent never matches');

// Execute the real setBreedingPair against small boundaries.
const panel = fs.readFileSync('docs/js/farm-panel-core.js', 'utf8');
const from = panel.indexOf('  function setBreedingPair(');
const source = panel.slice(from, panel.indexOf('\n  }\n', from) + 4);
const kinds = { a: 'uumkaoii', b: 'grehlr', c: 'uumkaoii-wild' };
let saved = [];
window.FarmAnimals = {
  sameSpecies, refsEqual: (x, y) => x.id === y.id,
  resolveBreedingParent: ref => ({ kind: kinds[ref.id] }),
};
const deps = {
  hasFarmPermission: () => true, showToast() {}, calendar: { day: 1 },
  _loadWorldLivestock: () => [], _loadWorldBreedingPairs: () => saved.slice(), _saveWorldBreedingPairs: list => { saved = list; },
};
const setBreedingPair = new Function('window', 'deps', source + 'return setBreedingPair;')(window, deps);
setBreedingPair({ id: 'a' }, { id: 'b' });
assert.equal(saved.length, 0, 'a mixed-species pair is refused');
setBreedingPair({ id: 'a' }, { id: 'c' });
assert.equal(saved.length, 1, 'a same-species pair is saved');
console.log('breeding same-species rule: ok');
