// Regression: named Grand Beard imports and Character Studio's runtime-derived options.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const db = JSON.parse(read('docs/config/npcs/hobunji-starter-npc-database.json'));
const mao = 'appearance::Mao-ao_M::mao-ao_grandbeard';
const mashtz = 'appearance::Mashtzarr_M::mashtz_grandbeard';
const tl = 'appearance::Tletingan_M::tl_grandbeard';
const kenk = 'appearance::Kenkari_M::kenk_grandbeard';
for (const [id, beard] of Object.entries({hreesh:mashtz,leaf:mao,father_hunundi_hodu:mao,gorobi_ginju:mao,kaboku_kunji:mao})) {
  const npc = db.npcs.find(n => n.id === id);
  assert.equal(npc.appearance.cosmetics.facialHair, beard, id);
  assert.equal(npc.avatarEditor.rawExport.appearance.cosmetics.facialHair, beard, id + ' raw export');
}
const leaf = db.npcs.find(n => n.id === 'leaf');
for (const appearance of [leaf.appearance, leaf.avatarEditor.rawExport.appearance]) {
  for (const color of ['A','B']) assert.deepEqual(appearance.bodyColors[color], {h:37,s:-0.6,v:-0.123});
}
const html = read('docs/tools/character-studio/index.html');
const start = html.indexOf('function appearanceSlotsFor(');
const end = html.indexOf('function renderCosmeticControls()', start);
assert(start >= 0 && end > start);
const ids = [mao, mashtz, tl, kenk];
const short = id => id.split('::').pop().replace(/^mao-ao_/, '');
const species = id => JSON.parse(read('docs/config/species/' + id + '.json'));
const getAllowed = id => {
  const s = species(id);
  return [...(s.parentSpecies ? getAllowed(s.parentSpecies) : []), ...(s.male?.allowedCosmetics || [])];
};
const fighters = ['mao-ao','engh-sho','tletingan','kenkari','mashtzarr','rakakoan','mammakhbuur','longoran','nuhongan','porakaneki','harlyao','omgurku'].map(speciesId => ({id:speciesId+'_male',speciesId,gender:'male'}));
const beardSlot = {slot:'facialHair',label:'Facial Hair',options:[{id:null,label:'None'}]};
const SPECIES_DATA = Object.fromEntries(fighters.map(f=>[f.speciesId,{male:{slots:[beardSlot]},female:{slots:[]}}]));
SPECIES_DATA['mao-ao'].male.slots = [{...beardSlot,options:[...beardSlot.options,{id:mao,label:'Grand Beard'}]}];
const cosmetics = {indexEntries:ids.map(id=>({id})),optionCache:new Map(ids.map(id=>[id,{id:short(id)}])),allowedCosmeticsByFighter:Object.fromEntries(fighters.map(f=>[f.id,{set:new Set(getAllowed(f.speciesId).map(short))}])),forcedCosmeticsByFighter:{},exclusiveCosmeticsByFighter:Object.fromEntries(fighters.map(f=>[f.id,species(f.speciesId).male?.exclusiveSlotCosmetics || {}]))};
// Execute the actual portrait resolver rather than emulating its priority order.
const portraitSource = read('docs/js/portrait-utils.js');
const portraitContext = vm.createContext({window:{},console});
vm.runInContext(portraitSource, portraitContext);
const speciesData = Object.fromEntries(fighters.map(f=>[f.speciesId,species(f.speciesId)]));
portraitContext.speciesData = speciesData;
portraitContext.fallbackGroups = JSON.parse(read('docs/config/species/cosmetic-fallback-groups.json'));
vm.runInContext('LAST_SPECIES_DATA_BY_ID = speciesData; LAST_COSMETIC_FALLBACK_GROUPS = fallbackGroups;', portraitContext);
for (const entry of JSON.parse(read('docs/config/cosmetics/index.json')).entries.filter(e=>ids.includes(e.id))) {
  const art = JSON.parse(read('docs/config/cosmetics/' + entry.path.replace('./','')));
  const option = portraitContext.portraitOptionFromJson(entry, art);
  assert(option.layers.length, entry.id + ' actual artwork');
  cosmetics.optionCache.set(entry.id, option);
}
// Porakaneki has an additional runtime clamp, not just inherited JSON permissions.
cosmetics.allowedCosmeticsByFighter.porakaneki_male.set = new Set(['tl_wildbeard']);
const context = vm.createContext({SPECIES_DATA,_cosmetics:cosmetics,window:{getPortraitFighters:()=>fighters},normalizeSpeciesKey:s=>String(s||'').toLowerCase().replace(/_/g,'-'),portraitVariantKeysForFighter:portraitContext.portraitVariantKeysForFighter});
vm.runInContext(html.slice(start,end),context);
const options = (id,gender='male')=>Array.from(context.appearanceSlotsFor(id,gender).find(s=>s.slot==='facialHair')?.options || [],o=>o.id);
for (const [id, expected] of Object.entries({'mao-ao':mao,'engh-sho':mao,tletingan:tl,kenkari:kenk,mashtzarr:mashtz,rakakoan:kenk,mammakhbuur:mashtz,longoran:tl,nuhongan:tl})) {
  assert.deepEqual(options(id),[null,expected],id);
}
for(const id of ['harlyao','omgurku','porakaneki']) assert.deepEqual(options(id),[null],id+' restricted');
assert.deepEqual(options('engh-sho','female'),[]);
SPECIES_DATA['engh-sho'].male.slots = [{...beardSlot,options:[...beardSlot.options,{id:mao,label:'Grand Beard'}]}];
cosmetics.forcedCosmeticsByFighter['engh-sho_male'] = {facialHair:'none'};
assert.deepEqual(options('engh-sho'),[null],'forced empty slot removes a stale static Grand Beard');
delete cosmetics.forcedCosmeticsByFighter['engh-sho_male'];
cosmetics.exclusiveCosmeticsByFighter['engh-sho_male'] = {facialHair:['none']};
assert.deepEqual(options('engh-sho'),[null],'exclusive empty slot removes stale static option');
delete cosmetics.exclusiveCosmeticsByFighter['engh-sho_male'];
assert.deepEqual(options('engh-sho'),[null,mao],'option restores when allowed');
assert.deepEqual(beardSlot.options,[{id:null,label:'None'}],'shared slot definitions remain immutable');
console.log('Named NPC grandbeards and inherited editor choices passed');
