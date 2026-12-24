'use strict';
// The "Howl" picking pattern is playable by the instrument but only listed for a character who has learned it.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', 'docs', file), 'utf8');

const storage = new Map([['hobunjiSaveMeta', JSON.stringify({ characters: [{ id: 'c1' }, { id: 'c2' }] })]]);
const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) };
const window = { __hobunjiPlayerProfile: { characterId: 'c1' } };
const context = vm.createContext({ window, localStorage, document: { addEventListener() {} } });
context.globalThis = context;
vm.runInContext(read('js/picking-patterns.js'), context);
vm.runInContext(read('js/instrument-pattern-loadout.js'), context);

const [howl] = window.PickingPatterns.LEARNABLE;
assert.equal(howl.id, 'custom:howl');
assert.equal(howl.steps.length, 48);
assert.deepEqual(JSON.parse(JSON.stringify(window.PickingPatterns.normalize(howl).steps.map(step => step.voices.length))),
  JSON.parse(JSON.stringify(howl.steps.map(step => step.voices.length))), 'every authored voice id is a real one');

// The same listing rule music-minigame.js uses.
window.MusicMinigame = { patternOptions: () => window.PickingPatterns.LEARNABLE.filter(p => window.InstrumentPatternLoadout.hasLearned(p.id)).map(p => [p.id, p.name]) };
const loadout = window.InstrumentPatternLoadout;
assert.equal(loadout.setSlot('flute', 0, howl.id), false, 'unlearned patterns cannot be assigned');
assert.equal(loadout.learn(howl.id), true);
assert.equal(loadout.learn(howl.id), false);
assert.equal(loadout.setSlot('flute', 0, howl.id), true);
const saved = JSON.parse(storage.get('hobunjiSaveMeta')).characters;
assert.deepEqual(saved[0].learnedPickingPatterns, [howl.id]);
assert.equal(saved[1].learnedPickingPatterns, undefined);

window.__hobunjiPlayerProfile = { characterId: 'c2' };
assert.equal(loadout.hasLearned(howl.id), false, 'learning is per character');
window.__hobunjiPlayerProfile = { characterId: 'c1', ...saved[0] };
loadout.loadFromProfile(window.__hobunjiPlayerProfile);
assert.equal(loadout.getSlots('flute')[0], howl.id, 'a saved Howl slot survives reload');
console.log('Howl pattern unlock: OK');
