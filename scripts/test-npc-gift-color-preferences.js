#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {
  traitsForDye,
  wornColorTraitsForNpc,
  deriveGiftPreferences,
} = require('./seed-npc-gift-preferences.js');

const db = JSON.parse(fs.readFileSync('docs/config/npcs/hobunji-starter-npc-database.json', 'utf8'));
assert.equal(db.npcs.length, 39, 'starter NPC database still has the expected roster');

for (const npc of db.npcs) {
  const expected = deriveGiftPreferences(npc);
  assert.deepEqual(npc.gifts, expected, `${npc.name} gift color preferences match the actually worn outfit`);

  const worn = wornColorTraitsForNpc(npc);
  for (const hue of worn.hues) {
    assert.equal((npc.gifts.disliked || []).includes(hue), false, `${npc.name} cannot dislike a hue they currently wear`);
  }
  for (const saturation of worn.saturations) {
    assert.equal((npc.gifts.hated || []).includes(saturation), false, `${npc.name} cannot hate a saturation trait they currently wear`);
  }
}

const byId = new Map(db.npcs.map(npc => [npc.id, npc]));
const mixedMutedCases = [
  'pahu',
  'foroji_funji',
  'jubmir',
  'father_hunundi_hodu',
  'kinami_kunji',
  'tooth_hatayap',
];
for (const id of mixedMutedCases) {
  const npc = byId.get(id);
  assert.ok(npc, `${id} exists`);
  assert.deepEqual(new Set(wornColorTraitsForNpc(npc).saturations), new Set(['hot', 'muted']), `${npc.name} visibly mixes hot and muted clothing`);
  assert.deepEqual(npc.gifts.hated, [], `${npc.name} hates neither saturation category while wearing both`);
}

const gorobi = byId.get('gorobi_ginju');
assert.deepEqual(wornColorTraitsForNpc(gorobi).saturations, ['muted'], 'Gorobi actually wears only runtime-muted dyes');
assert.deepEqual(gorobi.gifts.hated, ['hot'], 'Gorobi hates hot rather than the muted colors he wears');
assert.ok(gorobi.gifts.liked.includes('muted'), 'Gorobi likes the muted saturation present in his outfit');

assert.equal(traitsForDye('dye:CLOTH:muted_indigo').saturation, 'hot', 'named muted_* dyes remain runtime-hot at 60% saturation');
assert.equal(traitsForDye('dye:CLOTH:dark_muted_blue').saturation, 'hot', 'named dark_muted_* dyes remain runtime-hot at 60% saturation');
assert.equal(traitsForDye('dye:CLOTH:dusty_indigo').saturation, 'muted', 'dusty dyes are runtime-muted at 30% saturation');
assert.equal(traitsForDye('dye:CLOTH:smoky_green').saturation, 'muted', 'smoky dyes are runtime-muted at 30% saturation');


const takua = byId.get('takua_ao_hakaru');
assert.ok(takua.gifts.loved.includes('hat'), 'Taku’a loves actual hats');
const itemTraits = JSON.parse(fs.readFileSync('docs/config/items/item-traits.json', 'utf8'));
const cosmetics = JSON.parse(fs.readFileSync('docs/config/cosmetics/index.json', 'utf8'));
for (const entry of cosmetics.entries.filter(entry => /kasa|headband/i.test(entry.id))) {
  assert.equal((itemTraits.items[entry.id]?.traits || []).includes('hat'), /kasa/i.test(entry.id), entry.id + ': distinguish hats from headbands');
}
const bindingSpeech = byId.get('binding_hatayap').phrasePools.find(pool => pool.id === 'pool_binding_greetings').entries.find(entry => entry.id === 'pe_binding_soil_and_trust');
assert.equal(bindingSpeech.text.split('\n\n').length, 4, 'Binding’s story remains one four-paragraph entry');
const takuaSpeech = takua.phrasePools.find(pool => pool.id === 'pool_takua_greetings').entries;
assert.match(takuaSpeech.find(entry => entry.id === 'pe_takua_fey_and_hats').text, /\[color=#8bd5ff\]Not that I wouldn't appreciate one as a gift, though\.\[\/color\]$/);
assert.ok(takuaSpeech.some(entry => entry.id === 'pe_takua_the_shift'), 'shift dialogue is independently selectable');

// Run the production trait and gifting modules against ordinary and unique loom IDs.
(async () => {
  const vm = require('node:vm');
  const runtime = { LocalDBOverrides: { loadDatabase: async () => itemTraits } };
  vm.runInNewContext(fs.readFileSync('docs/js/item-traits.js', 'utf8'), { window: runtime });
  await runtime.ItemTraits.init({ getItemDefs: () => ({}) });
  vm.runInNewContext(fs.readFileSync('docs/js/npc-gifting.js', 'utf8'), { window: runtime, console });
  for (const entry of cosmetics.entries.filter(entry => /kasa|headband/i.test(entry.id))) {
    for (const article of [{ cosmeticId: entry.id, slot: 'hat' }, { cosmeticId: entry.id + '#loom:test', baseCosmeticId: entry.id, slot: 'hat' }, { cosmeticId: entry.id + '#loom:legacy', slot: 'hat' }]) {
      const evaluation = runtime.NpcGifting.evaluateHeldGift(takua, { kind: 'clothing', instance: article });
      assert.equal(evaluation.matches.loved.includes('hat'), /kasa/i.test(entry.id), article.cosmeticId);
      assert.equal(evaluation.tier, /kasa/i.test(entry.id) ? 'loved' : 'neutral', article.cosmeticId);
    }
  }
  console.log('NPC worn-outfit gift color preferences passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
