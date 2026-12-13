#!/usr/bin/env node
'use strict';

// Three species modules each wrap Object.entries during character creation to
// reach onboarding-core's private species table, and retire the wrapper on
// hobunjiPlayerReady. Only the outermost layer could restore Object.entries at
// that moment; the layers under it stayed installed as pass-throughs for the
// whole session, so every Object.entries call in the game (per-frame affliction
// and ring-HUD scans included) went through extra JS frames. A retired layer now
// unhooks the first time it is reached on top. This runs each module's real
// install function, stacked in load order, and checks the stack fully unwinds.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const modules = [
  ['docs/js/onboarding-character-creation-mashtzarr-female.js', 'installSpeciesTableCapture'],
  ['docs/js/nuhongan-species-runtime.js', 'installOnboardingSpeciesTableCapture'],
  ['docs/js/longoran-species-runtime.js', 'installOnboardingSpeciesTableCapture'],
];

function extractFunction(source, name, file) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${file} defines ${name}`);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`unterminated ${name} in ${file}`);
}

const listeners = [];
const context = vm.createContext({
  document: { addEventListener: (type, fn) => { if (type === 'hobunjiPlayerReady') listeners.push(fn); } },
  hydrated: 0,
});
const nativeEntries = vm.runInContext('Object.entries', context);
for (const [file, name] of modules) {
  const fn = extractFunction(fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8'), name, file);
  // The species table never passes through here, as for a returning player who skips the creator.
  vm.runInContext(`(() => { let entriesWrapped = false; const status = {};
    function hydrateOnboardingSpeciesTable() { hydrated++; return false; }
    function hydratePrivateSpeciesTable() { hydrated++; return false; }
    ${fn}
    ${name}(); })();`, context);
}
assert.notEqual(vm.runInContext('Object.entries', context), nativeEntries, 'the captures are installed during creation');
assert.equal(vm.runInContext('JSON.stringify(Object.entries({ a: 1 }))', context), '[["a",1]]', 'wrapped entries still behave natively');

for (const fn of listeners) fn(); // Gameplay starts: every layer retires, in registration order.
assert.equal(listeners.length, modules.length);
const hydratedBefore = vm.runInContext('hydrated', context);
for (let i = 0; i < modules.length; i++) vm.runInContext('Object.entries({ b: 2 })', context);
assert.equal(vm.runInContext('Object.entries', context), nativeEntries, 'every stacked layer unhooks; gameplay calls the native Object.entries');
assert.equal(vm.runInContext('hydrated', context), hydratedBefore, 'retired layers never probe for the species table');
assert.equal(vm.runInContext('JSON.stringify(Object.entries({ c: 3 }))', context), '[["c",3]]');
console.log('species Object.entries captures unwind after gameplay starts: ok');
