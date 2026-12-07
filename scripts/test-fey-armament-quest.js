'use strict';

// Regression coverage for the Fey-knot quest's actual runtime modules.
// Run: node scripts/test-fey-armament-quest.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Element {
  constructor(tagName = 'div') {
    this.tagName = tagName; // Used to inspect real Garanki panel buttons and selects.
    this.children = []; // Collects controls created by the original render function.
    this.style = {}; // Matches the minimal style surface used by Garanki's rows.
    this.listeners = {}; // Allows the test to emulate player option changes.
    this.textContent = '';
    this.className = '';
    this.value = '';
    this.disabled = false;
  }
  set innerHTML(value) { this._innerHTML = value; this.children = []; }
  get innerHTML() { return this._innerHTML || ''; }
  appendChild(child) {
    this.children.push(child);
    if (this.tagName === 'select' && child.selected) this.value = child.value;
    return child;
  }
  append(...children) { for (const child of children) this.appendChild(child); }
  setAttribute(name, value) { (this.attributes ||= {})[name] = value; }
  addEventListener(event, fn) { (this.listeners[event] ||= []).push(fn); }
  dispatch(event) { for (const fn of this.listeners[event] || []) fn(); }
}

const list = new Element();
const goldDisplay = new Element();
const document = {
  addEventListener() {},
  createElement: tag => new Element(tag),
  getElementById(id) { return id === 'garankiEnchanterList' ? list : id === 'gkGoldDisplay' ? goldDisplay : null; },
};
const registered = { trees: {}, contexts: {}, nodes: {}, actions: {} };
const inventory = { gold: 30000 };
const gear = { tools: { sword: true }, harlyaoRelics: {}, toolMastery: {}, weaponEnchantments: {} };
const profile = { worldId: 'quest-test', questProgress: {} };
let txSaves = 0; // Counts combined character/member writes, separate from bound-item and dialogue member saves.
let saves = 0; // Verifies new weapon and quest persist together on first acquisition.
let failSave = false; // Simulates a canonical member-save rejection during grant and dialogue completion.
let gearSaves = 0; // Verifies enchanting uses the existing gear-save adapter.
const messages = [];
let custodyStory = { delversGuild: {} }; // Real checkpoint reads/writes this character's isolated world ledger.
let licensed = true; // Allows the regression to exercise both the Guild referral and legal reclaim.
const enchantments = {
  BASE_LIMIT: 2,
  DEFINITIONS: {
    feyMist: { id: 'feyMist', alignment: 'Fey', type: 'Base', displayName: 'Fey Mist', description: 'An illusory mist.' },
    hroFlame: { id: 'hroFlame', alignment: 'Hronal', type: 'Base', displayName: 'Hro Flame', description: 'A fire spell.' },
    feyFeint: { id: 'feyFeint', alignment: 'Fey', type: 'Flourish', displayName: 'Fey Feint', description: 'A phantom feint.' },
  },
  cleanWeaponState: state => state,
  stateFor(key, create) {
    return gear.weaponEnchantments[key] || (create ? (gear.weaponEnchantments[key] = { base: [], flourishes: {} }) : { base: [], flourishes: {} });
  },
  addBase(key, id) { this.stateFor(key, true).base.push(id); return true; },
  equipBase(key, index, id) {
    const state = this.stateFor(key, true);
    if (id) state.base[index] = id;
    else state.base.splice(index, 1);
    return true;
  },
  setFlourish(key, slot, id) { this.stateFor(key, true).flourishes[slot] = id; return true; },
  flourishForSlot(slot, key) { return this.stateFor(key).flourishes[slot]; },
  isBaseUnlocked(id) { return !!this.DEFINITIONS[id]; },
  isFlourishUnlocked(id) { return !!this.DEFINITIONS[id]; },
  unlockFromState: state => [...state.base],
  unlockedOptions: () => ({ base: ['feyMist', 'hroFlame'], flourish: [{ id: 'feyFeint', slotId: 'tap1' }] }),
  getWeaponImmundanity: () => 0,
  getEnchantmentPowerMultiplier: () => 1,
  getMasteryPowerMultiplier: () => 1,
  appliedEffectSummary: (_key,id) => `Applied effect for ${id}`,
  previewSelection(_key,id) {
    if (!this.DEFINITIONS[id]) return null;
    return { id, rank: 1, immundanity: id === 'hroFlame' ? 1 : 0, enchantmentPower: id === 'hroFlame' ? 1.1 : 1, masteryPower: id === 'hroFlame' ? .9 : 1, summary: id === 'hroFlame' ? '+3.85 Burning Health' : '+9 Illusory Stamina' };
  },
  logEvent() {},
};
const window = {
  __hobunjiPlayerProfile: profile,
  EnchantmentSystem: enchantments,
  DialogueContent: {
    registerTreeProvider(id, handler) { registered.trees[id] = handler; },
    registerContextProvider(id, handler) { registered.contexts[id] = handler; },
    registerNodeEnterHandler(id, handler) { registered.nodes[id] = handler; },
    registerActionHandler(id, handler) { registered.actions[id] = handler; },
  },
  OpeningStoryCutscene: { getStory: () => custodyStory, updateStory(_p, patch) { custodyStory = { ...custodyStory, ...patch }; return true; } },
  DelversGuild: { isMember: () => licensed, canEnchant: () => true, dialogueTree: () => null },
  WorldMetaStore: { loadArtifactCollection: () => ({ donated: [], pendingUnlocks: [] }), saveArtifactCollection: () => true },
  TasksPanel: { render() {} },
  CharacterMetaSave: { update(mutate) {
    if (failSave) return false;
    try { mutate({ id: 'test-character' }, { characters: [{ id: 'test-character' }] }); txSaves++; return true; }
    catch { return false; }
  } },
  setTimeout(fn) { fn(); },
};
const context = vm.createContext({ window, document, console, Date, Math, performance: { now: () => 0 } });
for (const path of ['docs/js/gear-member-transaction.js', 'docs/js/fey-armament-quest.js', 'docs/js/harlyao-relics.js', 'docs/js/town-magic-checkpoint.js', 'docs/js/artifact-collection.js']) {
  vm.runInContext(fs.readFileSync(path, 'utf8'), context, { filename: path });
}
const deps = {
  inventory,
  ITEM_DEFS: {},
  inventoryItems: [],
  TOOL_ITEM_DEFS: { sword: { label: 'Sword', slots: ['weapon'] } },
  getGearInventory: () => gear,
  getPackClothing: () => [],
  getQuestProgress: () => profile.questProgress,
  saveMemberWorldData() { saves++; return !failSave; },
  saveGearInventory() { gearSaves++; },
  showToast(message) { messages.push(message); },
  buildInventoryGrid() {},
  buildEquipmentSlots() {},
  tothalWorldId: () => profile.worldId,
};
const relics = window.HarlyaoRelics;
const quest = window.FeyArmamentQuest;
window.GearMemberTransaction.init({
  inventory, getGearInventory: () => gear, captureMemberWorldData: meta => meta,
  buildInventoryGrid() {}, buildEquipmentSlots() {}, showToast() {},
}); // The real combined-save module replaces separate gear/member saves for Garanki services.
relics.init(deps);
quest.bindQuestDeps(deps);
window.ArtifactCollection.init(deps);
window.ArtifactCollection = { unlocked: () => true, render() {} }; // Service tests bypass unrelated museum-donation milestones.

function treeForGaranki(options) { return registered.trees.garanki_gabu({ id: 'garanki_gabu' }, options); }
function showWeapon(npcId, tree, weaponKey = key) {
  const node = tree.nodes.find(n => n.choices?.some(c => c.actions?.some(a => a.type === 'showFeyArmament' && a.weaponKey === weaponKey)));
  const choice = node.choices.find(c => c.actions?.some(a => a.type === 'showFeyArmament' && a.weaponKey === weaponKey));
  return registered.actions.showFeyArmament(choice.actions[0], { npc: { id: npcId }, tree, node, choice });
}
function finish(npcId, tree) {
  const last = tree.nodes[tree.nodes.length - 1]; // Exercises the same entered end node that the real dialogue renderer publishes.
  const before = profile.questProgress[quest.QUEST_ID]?.stage; // Node listeners update state, and Garanki's composed handler does not return a value.
  registered.nodes[npcId](last, { npc: { id: npcId }, tree });
  return profile.questProgress[quest.QUEST_ID]?.stage !== before;
}
function allElements(root) {
  return [root, ...root.children.flatMap(allElements)];
}

assert.equal(quest.maybeStart(), false, 'no quest from ordinary weapons');
assert.equal(relics.grantBoundRelic({ shape: 'longsword', origin: 'Fey', uid: 'wrong1', enchantments: { base: ['feyMist'], flourishes: {} } }), null, 'mismatched Fey origin and Harlyao shape is invalid');
assert.equal(relics.grantBoundRelic({ shape: 'dagger', origin: 'Harlyao', uid: 'wrong2', enchantments: { base: ['hroFlame'], flourishes: {} } }), null, 'mismatched Harlyao origin and Fey shape is invalid');
assert.equal(saves, 0, 'invalid relic payloads must not touch member saves');
const failedRelic = { shape: 'dagger', origin: 'Fey', uid: 'failed1', enchantments: { base: ['feyMist'], flourishes: {} } }; // Exercises an attempted first acquisition that cannot be saved.
const failedKey = relics.encodeBoundKey(failedRelic);
failSave = true;
assert.equal(relics.grantBoundRelic(failedRelic), null, 'rejected save must fail the weapon grant');
assert.equal(inventory[failedKey], undefined, 'failed grant leaves no phantom inventory item');
assert.equal(profile.questProgress[quest.QUEST_ID], undefined, 'failed grant also rolls back the first quest');
failSave = false;
const key = relics.grantBoundRelic({ shape: 'dagger', origin: 'Fey', uid: 'abc123', enchantments: { base: ['feyMist'], flourishes: {} } });
assert.match(key, /^feyBound_/);
assert.equal(profile.questProgress[quest.QUEST_ID].stage, 0);
assert.equal(saves, 2, 'the real acquisition saves weapon and quest together only once');
assert.equal(relics.unbindPrice({ base: ['feyMist'], flourishes: {} }), 160);
assert.equal(relics.unbindPrice({ base: ['feyMist'], flourishes: {} }, 'Fey'), 320);
assert.equal(relics.unbind(key).reason, 'quest', 'service is unavailable until the player persuades Garanki');

relics.render();
assert.equal(allElements(list).some(el => el.textContent.includes('Pretend to unbind')), false, 'Fey weapons are hidden before the quest reward');
assert.equal(allElements(list).filter(el => el.tagName === 'option').some(el => el.textContent.includes('Fey Mist')), false, 'Fey enchantments are hidden before the quest reward');

const first = treeForGaranki();
assert.equal(first.id, 'fey_knot_garanki_first', 'quest gets Garanki dialogue without replacing the Guild provider');
registered.nodes.garanki_gabu(first.nodes[0], { npc: { id: 'garanki_gabu' }, tree: first });
assert.equal(profile.questProgress[quest.QUEST_ID].stage, 0, 'opening or abandoning a conversation does not advance the quest');
assert.equal(first.nodes[0].type, 'choice');
assert.equal(first.nodes[0].choices[0].label, `Show Garanki Gabu the ${deps.ITEM_DEFS[key].label}`);
assert.equal(first.nodes[0].choices[0].italic, true);
assert.notEqual(treeForGaranki({ skipOptionalQuest: quest.QUEST_ID })?.id, first.id, 'ordinary chat bypasses the optional quest');
assert.equal(finish('garanki_gabu', first), false, 'an endpoint alone cannot progress an unselected offer');
const abandoned = treeForGaranki();
assert.equal(showWeapon('garanki_gabu', abandoned).ok, true);
registered.nodes.garanki_gabu(null, { npc: { id: 'garanki_gabu' }, tree: abandoned, ended: true });
assert.equal(finish('garanki_gabu', abandoned), false, 'closing dialogue invalidates the selected weapon');
assert.equal(showWeapon('garanki_gabu', abandoned).ok, false, 'closed offers cannot be reused');
assert.equal(showWeapon('garanki_gabu', first).ok, true);
failSave = true;
assert.equal(finish('garanki_gabu', first), false, 'a rejected quest save cannot advance the first conversation');
assert.equal(profile.questProgress[quest.QUEST_ID].stage, 0);
failSave = false;
assert.equal(finish('garanki_gabu', first), true);
assert.equal(profile.questProgress[quest.QUEST_ID].stage, 1);

const jubmir = registered.contexts[quest.QUEST_ID].treeFor({ id: 'jubmir' });
assert.equal(jubmir.id, 'fey_knot_jubmir');
assert.equal(jubmir.nodes.filter(node => node.type === 'choice').length, 3);
assert.equal(jubmir.nodes[0].choices[0].label, `Show Jubmir the ${deps.ITEM_DEFS[key].label}`);
assert(jubmir.nodes[0].choices.some(c => c.actions?.some(a => a.pool === 'jubmirWares')));
assert.equal(registered.contexts[quest.QUEST_ID].treeFor({ id: 'jubmir' }, { options: { skipOptionalQuest: quest.QUEST_ID } }), null);
assert.equal(showWeapon('jubmir', jubmir).ok, true);
delete inventory[key];
assert.equal(quest.menuStatus().ready, false, 'Quest Log readiness updates when the weapon is lost');
assert.match(quest.menuStatus().objective, /Obtain another Fey-knotworked weapon/);
assert.match(quest.menuStatus().statusText, /Weapon missing/);
assert.equal(finish('jubmir', jubmir), false, 'cannot advance without a weapon');
gear.weaponEnchantments.sword = { base: ['feyMist'], flourishes: {} }; // A different eligible weapon must not silently replace the selected one.
assert.equal(finish('jubmir', jubmir), false, 'cannot substitute another owned Fey weapon after selection');
assert.equal(showWeapon('jubmir', jubmir).ok, false, 'stale weapon choice is rejected before dialogue');
delete gear.weaponEnchantments.sword;
assert.equal(profile.questProgress[quest.QUEST_ID].stage, 1);
assert.equal(quest.dialogueTreeFor('jubmir'), null);
inventory[key] = 1;
// Reproduce the mixed pack with a captain key whose catalog/decoder is not yet loaded.
const captainKey = 'captainBound_' + encodeURIComponent(JSON.stringify(['banditModular:dagger:dagger:nativeCopper:test', 5, 'Captain', { base: ['hroFlame'], flourishes: {} }, null]));
inventory[captainKey] = 1;
const checkpoint = window.TownMagicCheckpoint;
licensed = false;
assert.equal(checkpoint.pending().length, 2, 'both bound weapons are detected even without a captain catalog');
assert.equal(checkpoint.confiscate().count, 2);
assert.equal(inventory[key], undefined);
assert.equal(inventory[captainKey], undefined);
assert.equal(quest.menuStatus().ready, false, 'escrow does not count as carried gear');
assert.match(quest.menuStatus().objective, /joining the Delver/);
assert.match(quest.menuStatus().statusText, /custody/);
assert.equal(quest.dialogueTreeFor('garanki_gabu'), null, 'unlicensed player must retain the normal Guild introduction');
const savedQuest = profile.questProgress[quest.QUEST_ID]; // Simulate a legacy save with the weapon in escrow but no quest record.
delete profile.questProgress[quest.QUEST_ID];
profile.characterId = 'other';
assert.equal(quest.syncFromInventory(), false, 'another character cannot discover a Fey weapon from this character’s custody');
delete profile.characterId;
failSave = true;
assert.equal(quest.syncFromInventory(), false, 'failed recovery save leaves no phantom quest');
assert.equal(profile.questProgress[quest.QUEST_ID], undefined);
failSave = false;
assert.equal(quest.syncFromInventory(), true, 'existing custody recovers a missing quest record on load');
assert.equal(profile.questProgress[quest.QUEST_ID].stage, 0);
assert.equal(quest.syncFromInventory(), false, 'repeated loads do not reset an existing quest');
profile.questProgress[quest.QUEST_ID] = savedQuest; // Resume the original stage-one recovery case.

assert.equal(checkpoint.registerAndReturn('inventory:' + key).reason, 'license');
licensed = true;
const recovery = treeForGaranki();
assert.equal(recovery.id, 'fey_knot_custody_reclaim');
assert.equal(recovery.nodes[0].choices[0].actions[0].pool, 'garankiEnchanting');
assert.equal(quest.dialogueTreeFor('jubmir'), null, 'cannot show Jubmir an item in escrow');
assert.equal(checkpoint.registerAndReturn('inventory:' + captainKey).ok, true);
assert.equal(quest.menuStatus().ready, false, 'ordinary captain weapons do not satisfy the Fey quest');
failSave = true;
assert.equal(checkpoint.registerAndReturn('inventory:' + key).ok, false, 'rejected reclaim leaves the original weapon in escrow');
assert.equal(inventory[key], undefined);
assert.match(quest.menuStatus().statusText, /custody/);
assert.equal(profile.questProgress[quest.QUEST_ID].stage, 1);
failSave = false;
assert.equal(checkpoint.registerAndReturn('inventory:' + key).ok, true);
assert.equal(inventory[key], 1, 'the exact original Fey weapon is returned, still bound');
assert.equal(checkpoint.pending().length, 0, 'neither legally reclaimed weapon triggers another stop');
assert.equal(profile.questProgress[quest.QUEST_ID].stage, 1, 'reclaim preserves existing quest stage');
assert.equal(quest.menuStatus().ready, true, 'Quest Log readiness recovers as soon as another Fey weapon is owned');
const reclaimedConversation = registered.contexts[quest.QUEST_ID].treeFor({ id: 'jubmir' });
assert.equal(showWeapon('jubmir', reclaimedConversation).ok, true);
assert.equal(finish('jubmir', reclaimedConversation), true);
assert.equal(profile.questProgress[quest.QUEST_ID].stage, 2);

const returning = treeForGaranki();
assert.equal(returning.id, 'fey_knot_garanki_return');
assert.equal(finish('garanki_gabu', returning), false);
assert.equal(showWeapon('garanki_gabu', returning).ok, true);
failSave = true;
assert.equal(finish('garanki_gabu', returning), false, 'failed final save cannot unlock Fey services');
assert.equal(quest.completed(), false);
assert.equal(relics.unbind(key).reason, 'quest', 'Fey unbinding remains locked until the final quest save succeeds');
failSave = false;
assert.equal(finish('garanki_gabu', returning), true);
assert.equal(quest.completed(), true);
assert.equal(quest.maybeStart(), false, 'completed quest cannot restart');
assert.equal(profile.questProgress[quest.QUEST_ID].status, 'complete');
assert.equal(quest.menuStatus().active, false, 'Completed quest no longer offers another handoff');
const savesAfterCompletion = saves; // A restored completed quest must never repeat its initial grant or mutate the save.
assert.equal(quest.syncFromInventory(), false);
assert.equal(saves, savesAfterCompletion);
assert.equal(finish('garanki_gabu', returning), false, 'Stale dialogue callbacks cannot complete the quest twice');

relics.render();
const itemsAfterQuest = allElements(list);
assert(itemsAfterQuest.some(el => el.textContent === 'Pretend to unbind (320g)'), 'Fey unbinding appears with doubled fee');
const basePick = itemsAfterQuest.find(el => el.tagName === 'select' && el.children.some(o => o.value === 'feyMist'));
assert(basePick, 'learned Fey Base enchantment becomes selectable');
basePick.value = 'feyMist';
const beforePreviewGold = inventory.gold, beforePreviewGear = JSON.stringify(gear), beforePreviewSaves = txSaves;
basePick.dispatch('change');
assert(itemsAfterQuest.some(el => el.textContent.includes('Fey Mist Lv 1') && el.textContent.includes('+9 Illusory Stamina')), 'selected Fey preview refreshes alongside its price');
assert(itemsAfterQuest.some(el => el.textContent === 'Pretend to enchant (900g)'), 'Fey selected enchantment updates the button label and price');
basePick.value = 'hroFlame';
basePick.dispatch('change');
assert(itemsAfterQuest.some(el => el.textContent.includes('+3.85 Burning Health') && el.textContent.includes('Immundanity 1')), 'planar selection replaces the Fey preview and projected alignment');
assert(itemsAfterQuest.some(el => el.textContent === 'Apply (450g)'), 'planar selection restores standard fee');
basePick.value = '';
basePick.dispatch('change');
assert(!itemsAfterQuest.some(el => el.textContent.includes('+3.85 Burning Health')), 'cleared selection clears the preview');
assert.equal(inventory.gold,beforePreviewGold);
assert.equal(JSON.stringify(gear),beforePreviewGear);
assert.equal(txSaves,beforePreviewSaves);

const beforeUnbind = inventory.gold;
const unbound = relics.unbind(key);
assert.equal(unbound.ok, true);
assert.equal(unbound.price, 320);
assert.equal(inventory.gold, beforeUnbind - 320);
assert(gear.tools[unbound.toolKey], 'unbound Fey weapon goes to real gear inventory');

let before = inventory.gold;
assert.equal(relics.applyBase('sword', 0, 'feyMist').ok, true);
assert.equal(inventory.gold, before - 900, 'Fey Base enchantment costs double');
before = inventory.gold;
assert.equal(relics.clearSlot('sword', 'base', 0).ok, true);
assert.equal(inventory.gold, before - 80, 'Fey removal costs double');
before = inventory.gold;
assert.equal(relics.applyFlourish('sword', 'tap1', 'feyFeint').ok, true);
assert.equal(inventory.gold, before - 600, 'Fey Flourish enchanting costs double');
before = inventory.gold;
assert.equal(relics.clearSlot('sword', 'flourish', 'tap1').ok, true);
assert.equal(inventory.gold, before - 80, 'Fey Flourish removal also costs double');
before = inventory.gold;
assert.equal(relics.applyBase('sword', 0, 'hroFlame').ok, true);
assert.equal(inventory.gold, before - 450, 'Hronal enchanting keeps original price');
before = inventory.gold;
assert.equal(relics.clearSlot('sword', 'base', 0).ok, true);
assert.equal(inventory.gold, before - 40, 'Hronal removal keeps original price');

assert.equal(gearSaves, 0, 'enchanting does not trigger separate gear saves');
assert(txSaves >= 6, 'all Garanki enchant changes were saved as combined transactions');
assert.equal(quest.debugSnapshot().stage, 3, 'mobile diagnostics show the completed quest');
console.log('Fey Knotworked Armament: acquisition, dialogue, persistence, menu and fees passed.');

// Exercise real dialogue rendering, actions, navigation, bypass and close lifecycle together.
{
  const buttons = Array.from({length: 6}, () => {
    const label = {style: {}, textContent: '', scrollHeight: 0, clientHeight: 0};
    const classes = new Set();
    return {label, classList: {add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c)}, querySelector: () => label};
  });
  const dom = {addEventListener() {}, createElement: () => ({style: {}}), getElementById(id) {
    if (id === 'npcDialogueText') return speech;
    if (/^dlgOpt[1-6]$/.test(id)) return buttons[Number(id.slice(-1)) - 1];
    return null;
  }};
  const speech = {ownerDocument: dom, textContent: '', replaceChildren() { this.textContent = ''; }, appendChild(span) { this.textContent += span.textContent; }};
  const player = {worldId: 'dialogue-integration', questProgress: {}};
  const liveGear = {tools: {}, weaponEnchantments: {}};
  const toolDefs = {};
  for (let i = 1; i <= 7; i++) {
    const id = 'weapon' + i;
    liveGear.tools[id] = true;
    liveGear.weaponEnchantments[id] = {base: ['feyMist'], flourishes: {}};
    toolDefs[id] = {label: 'Test Weapon ' + i, slots: ['weapon']};
  }
  const menus = [];
  const notices = [];
  const priority = new Map();
  let open = true;
  const w = {__hobunjiPlayerProfile: player, EnchantmentSystem: enchantments,
    SCRATCHBONES_CONFIG: {game: {npcDialogue: {text: {typewriter: {enabled: false}}}}},
    NpcDialogueEntryRouter: {registerPriorityProvider(id, fn) { priority.set(id, fn); }}};
  const vmContext = vm.createContext({window: w, console, performance: {now: () => 0}, clearTimeout() {}, setTimeout() { return 0; }});
  vm.runInContext(fs.readFileSync('docs/js/condition-registry.js','utf8'), vmContext);
  vmContext.document = dom;
  for (const path of ['docs/js/dialogue-rich-text.js','docs/js/dialogue-content.js','docs/js/fey-armament-quest.js']) vm.runInContext(fs.readFileSync(path,'utf8'),vmContext,{filename:path});
  const dc = w.DialogueContent, fq = w.FeyArmamentQuest;
  dc.init({getDialogueOpen: () => open, getDialogueWalker: () => null, getPlayerData: () => player,
    currentWeekdayName: () => 'Anan', currentSeason: () => ({name: 'Stormtide'}), calendar: {weather:'sunny'},
    fishingTimeOfDay: () => 'evening', getCurrentArea: () => 'town', canAccessContent: () => true,
    getCutscenePreviewActive: () => false, getWaresPools: () => ({jubmirWares:{menuId:'trader'}}),
    closeNpcDialogue() { open = false; dc.resetDialogueState(); dc.hideChoiceButtons(); },
    openMenu: id => menus.push(id), showToast: msg => notices.push(msg)});
  fq.bindInventoryDeps({inventory: {}, TOOL_ITEM_DEFS: toolDefs, getGearInventory: () => liveGear, saveMemberWorldData: () => true});
  dc.registerTreeProvider('garanki_gabu', (_rec, options) => fq.dialogueTreeFor('garanki_gabu',options));
  dc.registerNodeEnterHandler('garanki_gabu', fq.onDialogueNode);
  const npc = id => ({id, name: id, dialogueTrees:[{id: 'ordinary_' + id, entryNode:'hello', nodes:[{id:'hello',type:'text',text:'Ordinary conversation.'}]}]});
  const garanki = npc('garanki_gabu'), jubmir = npc('jubmir');
  const begin = rec => { open = true; dc.beginNpcConversation(rec); };
  const click = label => { const button = buttons.find(b => b.label.textContent === label && b.onclick); assert(button, label); button.onclick(); };
  const stage = () => player.questProgress[fq.QUEST_ID].stage;
  const close = () => { open = false; dc.resetDialogueState(); dc.hideChoiceButtons(); };
  const advance = () => dc.advanceNpcDialogue();
  assert(fq.maybeStart());
  assert.equal(priority.get(fq.QUEST_ID)({id:'unrelated'}),false);
  assert.equal(priority.get(fq.QUEST_ID)(garanki),true);
  begin(garanki);
  assert.equal(buttons[0].label.style.fontStyle,'italic');
  assert.equal(buttons.find(b=>b.label.textContent==='Chat').label.style.fontStyle,'');
  click('Chat'); assert.equal(speech.textContent,'Ordinary conversation.'); assert.equal(stage(),0);
  assert(buttons.every(b=>b.label.style.fontStyle==='')); close();
  begin(garanki); click('More weapons'); click('More weapons'); click('More weapons');
  click('Show Garanki Gabu the Test Weapon 7'); close(); assert.equal(stage(),0);
  begin(garanki); click('Show Garanki Gabu the Test Weapon 1');
  for(let i=0;i<5;i++) advance(); assert.equal(stage(),1); assert.equal(open,false);
  begin(jubmir); click('See Wares'); assert.deepEqual(menus,['trader']); assert.equal(stage(),1);
  begin(jubmir); click('Chat'); assert.equal(speech.textContent,'Ordinary conversation.'); assert.equal(stage(),1); close();
  begin(jubmir); click('Show Jubmir the Test Weapon 1'); advance(); click('Fey-blessed?');
  for(let i=0;i<4;i++) advance(); click("I showed him, and he told me it wasn't magical.");
  for(let i=0;i<3;i++) advance(); assert.equal(stage(),2);
  begin(garanki); click('Show Garanki Gabu the Test Weapon 1'); advance();
  click('He says it is enchanted with Fey magic, but you would need to unbind it.');
  for(let i=0;i<4;i++) advance(); assert.equal(stage(),3); assert(fq.completed());
  begin(garanki); assert.equal(speech.textContent,'Ordinary conversation.'); close();
  console.log('Fey Armament: real dialogue choice rendering, paging, bypass, shop and all three handoffs passed.');
}
