#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const panelSource = fs.readFileSync(path.join(root, 'docs/js/relationships-panel.js'), 'utf8');
const dialogueSource = fs.readFileSync(path.join(root, 'docs/js/dialogue-content.js'), 'utf8');
function exercise(panelSource, dialogueSource) {
  const node = () => ({ dataset: {}, children: [], innerHTML: '', appendChild(child) { this.children.push(child); } });
  const list = node();
  const document = { getElementById: id => id === 'relationshipsList' ? list : null, createElement: node, head: node(), addEventListener() {} };
  const window = { ProceduralTasks: { friendshipTierProgress: () => ({ tier: 0, favor: 0, next: 80 }) } };
  const context = vm.createContext({ window, document, console, setTimeout });
  vm.runInContext(dialogueSource, context);
  const dialogue = window.DialogueContent;
  const records = [{ id: 'furunji_funji', name: 'Furunji Funji', relationship: true }, { id: 'offscreen', name: 'Offscreen NPC', relationship: true }, { id: 'relative', name: 'Unmet Relative', relationship: true }, { id: 'unmet', name: 'Unmet Stranger', relationship: true }];
  dialogue.init({ getNpcRecords: () => walkers.map(w => w.rec) }); // The real dialogue adapter includes transient walkers.
  const memory = id => dialogue.npcDlgState.set(id, { memory: ['talked'] });
  const ids = ['furunji_funji', 'offscreen', 'weapon_trust_visit:furunji_funji', 'slagothim_trader:caravan_60_1:0', 'other_internal_key', 'generated_child', 'offscreen_child'];
  ids.forEach(memory);
  const walkers = [
    { rec: { ...records[0] } },
    { _doorstepVisitor: true, rec: { id: 'weapon_trust_visit:furunji_funji', relationship: false } },
    { rec: { id: 'slagothim_trader:caravan_60_1:0', relationship: false } },
    { rec: { id: 'generated_child', name: 'Generated Child', relationship: true } },
  ];
  window.RomanceFamily = { wardrobeRecordFor: id => id === 'offscreen_child' ? { id, name: 'Offscreen Child', isChild: true, relationship: { canBefriend: true } } : null };
  window.SpouseSocialLife = { relatedNpcIds: () => ['relative', 'furunji_funji'], relationshipFor: () => null };
  let unlocked = false;
  window.WeaponTrustVisits = { config: { gifts: [{ id: 'gift', npcId: 'furunji_funji', shapeKey: 'sword' }] }, giftCompleted: () => unlocked };
  vm.runInContext(panelSource, context);
  const panel = window.RelationshipsPanel;
  panel.init({ npcWalkers: walkers, getNpcRecords: () => records, esc: String });
  const roster = panel.debugRoster();
  assert.deepEqual(Array.from(roster.shown).sort(), ['furunji_funji', 'generated_child', 'offscreen', 'offscreen_child', 'relative']);
  assert.deepEqual(Array.from(roster.hidden).sort(), ['other_internal_key', 'slagothim_trader:caravan_60_1:0', 'weapon_trust_visit:furunji_funji']);
  panel.render();
  assert.deepEqual(list.children.map(row => row.dataset.npcId).sort(), ['furunji_funji', 'generated_child', 'offscreen', 'offscreen_child', 'relative']);
  assert.match(list.children.find(row => row.dataset.npcId === 'offscreen').innerHTML, /Offscreen NPC/);
  assert.match(list.children.find(row => row.dataset.npcId === 'offscreen_child').innerHTML, /Offscreen Child/);
  assert.equal(panel.getKeepsakesForNpc('furunji_funji')[0].unlocked, false);
  unlocked = true;
  assert.equal(panel.getKeepsakesForNpc('furunji_funji')[0].unlocked, true);
  assert.equal(panel.getKeepsakesForNpc('weapon_trust_visit:furunji_funji').length, 0);
  walkers.splice(1, 2);
  assert.equal(panel.debugRoster().hidden.length, 3, 'saved temporary IDs remain hidden after despawn');
  for (const id of ids) assert.equal(dialogue.npcDlgState.get(id).memory[0], 'talked', 'display filtering must not destroy dialogue memory');
}
exercise(panelSource, dialogueSource);
console.log('Relationship roster regression passed');
