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
  const rules = config.cultures[tribe].tribalRules; // Data-driven rhythm and phonology.
  const endings = new Set(); // Confirms all requested Omgurku vowel suffixes appear.
  let clustered = 0; // Counts Omgurku medial r + plosive clusters.
  let shNames = 0; // Confirms sh is used in real generated names.
  let ikaNames = 0; // Ensure the unproven ika hypothesis does not become a blanket ban.
  let preferredStress = 0; // Count names whose penultimate onset supports the preferred accent.
  let preferredVowel = 0; // Count names whose penultimate vowel supports the preferred accent.
  let threePlosives = 0; // Check that Pakapohi-like rhythms remain possible.
  let disfavoredFinals = 0; // Measure how often unapproved T/N/M releases occur.
  let medialNTM = 0; // Ensure N/T/M remain available away from the closing syllable.
  for (let i=0;i<2500;i++) {
    const seed = tribe+':'+i; // Independent reproducible name seed.
    const name = api.generateTribalNameFromSeed(seed,tribe); // Same identity across rig rebuilds.
    assert.equal(name,api.generateIdentityFromSeed(seed,'male',tribe));
    assert.equal(name,api.generateIdentityFromSeed(seed,'female',tribe));
    assert(!reserved.has(name.toLowerCase()));
    if (tribe === 'porakaneki') {
      assert.match(name,/^(?:[nkrphtm][aeio]){3,4}[nkrphtm][ai]$/i);
      const consonants = name.toLowerCase().replace(/[aeiou]/g,''); // Whole plosive cadence.
      const vowels = name.toLowerCase().replace(/[^aeiou]/g,''); // Whole vowel cadence.
      assert(rules.onsetMotifs.includes(consonants));
      assert(rules.vowelMotifs[consonants.length].includes(vowels));
      assert((name.match(/[kpt]/gi)||[]).length >= 2);
      assert(/[nrhm]/i.test(name),'Plosives require at least one softer consonant');
      if (rules.cadence.preferredStressedOnsets.includes(consonants.at(-2))) preferredStress++;
      if (rules.cadence.preferredStressedVowels.includes(vowels.at(-2))) preferredVowel++;
      if (/[kpt]{3}/.test(consonants)) threePlosives++;
      if (/ika$/i.test(name)) ikaNames++;
      if (/[ntm][ai]$/i.test(name)) disfavoredFinals++;
      if (/[ntm]/i.test(consonants.slice(0,-1))) medialNTM++;
      assert(!rules.excludedExamples.includes(name));
    } else {
      assert.match(name,/^(?:ghr|sh|hr|gr|kr|br|dr|tr|pr|[hkgmntrdbp])?[aeiou](?:r[tkpdgb]|rsh|sh|kt|[nkmgrthdpb])(?:ai|ei|u|[aeiou](?:[kmntp]|(?:sh|[ktnmp])(?:ai|ei|u)))$/i);
      assert.doesNotMatch(name,/[rg]$/i);
      assert.doesNotMatch(name,/^r[aeiou]r/i);
      assert.doesNotMatch(name,/shet$/i);
      assert(!rules.excludedExamples.includes(name));
      const suffix = name.match(/(?:ai|ei|u)$/i); // Open suffixes are not honorifics.
      if (suffix) endings.add(suffix[0].toLowerCase());
      if (/r[tkpdgb]/i.test(name)) clustered++;
      if (/sh/i.test(name)) shNames++;
    }
    assert(!name.includes('-'), 'Honorifics must never be assigned to ordinary generated individuals');
    seen.add(name);
  }
  assert(seen.size>(tribe==='porakaneki'?450:1500),tribe+' name variety');
  if (tribe === 'porakaneki') {
    assert(ikaNames>0,'Do not blanket-ban an unconfirmed sound combination');
    assert(threePlosives>0,'Pakapohi-like sequences must remain possible');
    assert(preferredStress>1500,'Favor the confirmed penultimate consonant cadence');
    assert(preferredVowel>1600,'Favor the hypothesized stressed vowel cadence');
    assert(disfavoredFinals<30,'Strongly disfavor T/N/M in the final unstressed syllable');
    assert(!Object.hasOwn(rules.cadence.finalReleaseOverrides,'pomi'),'Do not give PO-mi an exception after corrected author feedback');
    for (const rejected of ['Pikarahi','Takapomi','Pikahapi','Mokatari','Konaparoka','Ripanaka','Pakamopa']) assert(rules.excludedExamples.includes(rejected));
    assert(medialNTM>500,'Do not ban N/T/M elsewhere');
  }
  if (tribe === 'omgurku') {
    assert.equal(endings.size,3);
    assert(clustered>500,'r + plosive clusters should be common');
    assert(shNames>200,'sh should be common');
  }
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
