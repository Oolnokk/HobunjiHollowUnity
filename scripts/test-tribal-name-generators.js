// Regression tests for the two chief-inspired tribal naming cultures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8'); // Shipped scripts, not copied logic.
const win = {}; // Shared browser namespace.
const context = vm.createContext({ window: win, console });
for (const file of ['docs/config/scratchbones-config.js','docs/js/scratchbones-name-generator.js','docs/js/tribal-great-camps.js']) {
  vm.runInContext(read(file), context, { filename: file });
}
const api = win.SCRATCHBONES_NAME_GENERATOR; // Public culture API used by the camp runtime.
const config = win.SCRATCHBONES_CONFIG.game.nameGeneration; // Authored phonology and species mapping.
for (const tribe of ['porakaneki','omgurku']) {
  assert.equal(config.aiCultureSelection.speciesToCultureId[tribe],tribe);
  const reserved = new Set(config.cultures[tribe].tribalRules.reservedNames.map(n=>n.toLowerCase())); // Canon identities cannot be generated.
  const seen = new Set(); // Measures variety across independent seeds.
  for (let i=0;i<2500;i++) {
    const seed = tribe+':'+i; // Independent reproducible name seed.
    const name = api.generateTribalNameFromSeed(seed,tribe); // Same identity across rig rebuilds.
    assert.equal(name,api.generateIdentityFromSeed(seed,'male',tribe));
    assert.equal(name,api.generateIdentityFromSeed(seed,'female',tribe));
    assert(!reserved.has(name.toLowerCase()));
    if(tribe==='porakaneki') assert.match(name,/^(?:[nkrphtmw][aeiou]){3,5}$/i);
    else assert.match(name,/^(?:hr|gr|[hkgmntr])?[aeiou][nkmgrth][aeiou][kmnrg]$/i);
    assert(!name.includes('-'), 'Honorifics must never be assigned to ordinary generated individuals');
    seen.add(name);
  }
  assert(seen.size>1500,tribe+' name variety');

}
assert.equal(api.generateTribalNameFromSeed('seed','mao_ao'),null);
assert(api.generateIdentityFromSeed('seed','male','slagothim').includes(' '));
const records = [{id:'porakaneki_chief',name:'Chief Nakaraka',appearance:{}},{id:'omgurku_chief',name:'Chief Unek-tai',appearance:{}},{id:'porakaneki_great_camp_shaman',name:'Authored Shaman',appearance:{}},{id:'omgurku_great_camp_merchant',name:'Omgurku Trophy Trader',appearance:{}}]; // Include both authored and legacy records.
win.TribalGreatCamps.prepareRecords(records);
assert.equal(records.length,10);
assert.equal(records[0].name,'Chief Nakaraka');
assert.equal(records[1].name,'Chief Unek-tai', 'Authored honorifics must survive unchanged');
for (const rec of records.filter(r=>r.id.startsWith('omgurku_great_camp_'))) assert(!rec.name.includes('-'), 'Generated service actors have no honorifics');
assert.equal(records[2].name,'Authored Shaman');
assert.equal(records[3].name,api.generateTribalNameFromSeed(records[3].id,'omgurku')+', Trophy Trader');
const before = records.map(r=>r.name).join('|'); // Seasonal preparation must be idempotent.
win.TribalGreatCamps.prepareRecords(records);
assert.equal(records.map(r=>r.name).join('|'),before);
const runtime = read('docs/js/porakaneki-camps-runtime.js'); // Both factions use the same resident creation/materialization path.
assert(runtime.includes('name: residentName(id)'));
assert(runtime.includes('nameOverride: hunter.name || title'));
assert(runtime.includes('name: residentName(hunter.id, nextGeneration)'));
console.log('Porakaneki and Omgurku culture names, seed stability, variety and great-camp migration passed.');
