#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs'); // Reads shipped Potion Select loader sources for cache-buster regression coverage.
const path = require('path');

class FakeClassList {
  constructor(tokens = []) { this.tokens = new Set(tokens); }
  contains(token) { return this.tokens.has(token); }
  add(token) { this.tokens.add(token); }
  remove(token) { this.tokens.delete(token); }
  toggle(token, force) { if (force === false) this.tokens.delete(token); else if (force === true || !this.tokens.has(token)) this.tokens.add(token); else this.tokens.delete(token); }
}

class FakeSlot {
  constructor(entry, active = false) {
    this.entry = entry;
    this.dataset = {};
    this.title = entry.label || '';
    this.textContent = entry.label || '';
    this.classList = new FakeClassList([...(entry.className || '').split(/\s+/).filter(Boolean), ...(entry.disabled ? ['blocked'] : []), ...(active ? ['arc-active'] : [])]);
  }
  getAttribute(name) { return name === 'aria-label' ? (this.entry.label || '') : null; }
  querySelector(selector) { return selector === '.arc-label' ? { textContent:this.entry.label || '' } : null; }
}

let slots = []; // Current fake shared-arch DOM.
let mode = null; // Current fake game.js selector mode.
let activeIndex = -1; // Highlighted slot in the current selector.
let inventoryIndex = 0; // Authoritative ordinary-item index; starts on Control Remedy.
let heldMode = 'tool'; // Mirrors game.js heldMode.
let heldItemKey = null; // Exact ordinary item key committed by the fake game.js path.
let heldItemLabel = null; // Friendly label for assertions/debug.
let activeCombatSlot = 'ranged'; // Exact combat slot Potion Select must restore.
let weaponSwitchClicks = 0; // Confirms restoration uses the real quick-switch seam.
let bandageStarts = 0; // Confirms an untouched quick Potion Select tap routes to BandageSystem instead of Cancel.
const listeners = new Map(); // Minimal CustomEvent bus.
const injectedNodes = new Map(); // Minimal style-node registry for the selector's spacer CSS.
const itemName = { textContent:'Potion of Strength' }; // Deliberately stale: reproduces the old wrong-item bug.

function syncActive() {
  slots.forEach((slot, index) => slot.classList.toggle('arc-active', index === activeIndex));
}

function renderEntries(nextMode, entries, rawMode = false) {
  mode = rawMode ? nextMode : `entries:${nextMode}`;
  activeIndex = entries.findIndex(entry => entry.active);
  if (activeIndex < 0 && entries.length) activeIndex = Math.floor((entries.length - 1) / 2);
  slots = entries.map((entry, index) => new FakeSlot(entry, index === activeIndex));
}

const defs = {
  control:{ id:'control', useMode:'drink', label:'Control Remedy', icon:'🪨' },
  heal:{ id:'heal', useMode:'drink', label:'Healing Potion', icon:'💚' },
  stamina:{ id:'stamina', useMode:'drink', label:'Stamina Potion', icon:'💨' },
  clarity:{ id:'clarity', useMode:'drink', label:'Potion of Clarity', icon:'👁️' },
  strength:{ id:'strength', useMode:'drink', label:'Potion of Strength', icon:'💪' },
  speed:{ id:'speed', useMode:'drink', label:'Potion of Speed', icon:'🏃' },
  venom:{ id:'venom', useMode:'throw', label:'Venom Flask', icon:'☠️' },
  fire:{ id:'fire', useMode:'throw', label:'Fire Flask', icon:'🔥' },
};
const control = { itemKey:'alchemy_control_p0', payload:{recipeId:'control',potencyTier:0}, recipe:defs.control, count:1 };
const healing = { itemKey:'alchemy_heal_p0', payload:{recipeId:'heal',potencyTier:0}, recipe:defs.heal, count:2, score:100 };
const stamina = { itemKey:'alchemy_stamina_p1', payload:{recipeId:'stamina',potencyTier:1}, recipe:defs.stamina, count:1, score:40 };
const clarity = { itemKey:'alchemy_clarity_p0', payload:{recipeId:'clarity',potencyTier:0}, recipe:defs.clarity, count:1, score:50 };
const strength = { itemKey:'alchemy_strength_p0', payload:{recipeId:'strength',potencyTier:0}, recipe:defs.strength, count:1 };
const speed = { itemKey:'alchemy_speed_p0', payload:{recipeId:'speed',potencyTier:0}, recipe:defs.speed, count:1 };
const venom = { itemKey:'alchemy_venom_p0', payload:{recipeId:'venom',potencyTier:0}, recipe:defs.venom, count:3 };
const venomStrong = { itemKey:'alchemy_venom_p3', payload:{recipeId:'venom',potencyTier:3}, recipe:defs.venom, count:2 }; // Highest owned Venom potency must win despite appearing after weaker stacks.
const venomWeak = { itemKey:'alchemy_venom_p1', payload:{recipeId:'venom',potencyTier:1}, recipe:defs.venom, count:8 }; // A larger quantity must not take precedence over stronger potency.
const fireFlask = { itemKey:'alchemy_fire_p1', payload:{recipeId:'fire',potencyTier:1}, recipe:defs.fire, count:1 }; // Distinct flask recipes must remain independently selectable.
const allItems = [control, healing, strength, speed, clarity, stamina, venom, venomStrong, venomWeak, fireFlask];

function itemLabel(entry) {
  const tier = Math.max(0, Math.min(4, Number(entry.payload?.potencyTier) || 0));
  return `${entry.recipe.label}${tier ? ` · Potency ${tier + 1}` : ''}`;
}

function equipExact(entry) {
  heldMode = 'item';
  heldItemKey = entry.itemKey;
  heldItemLabel = itemLabel(entry);
}

let contextual = [healing, stamina]; // New root's useful restoratives.
let buffs = [strength, speed]; // New/legacy Buff list.
let flasks = [venom]; // New/legacy Flask list.
let cures = [clarity]; // Legacy exact-key Cure list used when Clarity is contextual.
let healingUseful = [healing]; // Legacy exact-key Healing list.

function categoryState() {
  return {
    healing:{ usefulItems:healingUseful },
    cures:{ usefulItems:cures },
    buffs:{ items:buffs, usefulItems:buffs },
    flasks:{ items:flasks },
  };
}

function openLegacyPotionItems(category) {
  const state = categoryState();
  const raw = category === 'healing' ? state.healing.usefulItems
    : category === 'cures' ? state.cures.usefulItems
      : category === 'buffs' ? state.buffs.items : state.flasks.items;
  const itemEntries = raw.map(entry => ({ id:entry.itemKey, label:itemLabel(entry), itemKey:entry.itemKey, disabled:false, onSelect:() => equipExact(entry) }));
  const cancel = { id:`cancel-${category}`, label:'Cancel', active:true, disabled:false, onSelect:() => arc.close() };
  const entries = category === 'healing' || category === 'buffs' ? [cancel, ...itemEntries] : [...itemEntries, cancel];
  renderEntries(`entries:potion-items-${category}`, entries, true);
}

function renderItemArc() {
  mode = 'item';
  slots = allItems.map((entry, index) => new FakeSlot({ label:itemLabel(entry), itemKey:entry.itemKey, type:'item' }, index === inventoryIndex));
  activeIndex = inventoryIndex;
}

const arc = {
  openEntries(nextMode, entries) { renderEntries(nextMode, entries); },
  openPotions() { renderEntries('entries:potion-root', [{id:'medicine',label:'Medicine'},{id:'utility',label:'Utility'}], true); },
  scrollEntries(dir) {
    if (mode === 'entries:potion-root') {
      renderEntries(dir < 0 ? 'entries:potion-medicine' : 'entries:potion-utility', [], true);
      return true;
    }
    if (mode === 'entries:potion-medicine' || mode === 'entries:potion-utility') {
      const category = mode.endsWith('medicine') ? (dir < 0 ? 'healing' : 'cures') : (dir < 0 ? 'buffs' : 'flasks');
      openLegacyPotionItems(category);
      return true;
    }
    if (!slots.length) return false;
    const delta = dir < 0 ? -1 : 1;
    if (mode?.startsWith('entries:potion-items-')) activeIndex = Math.max(0, Math.min(slots.length - 1, activeIndex + delta));
    else activeIndex = (activeIndex + delta + slots.length) % slots.length;
    syncActive();
    return true;
  },
  movePointer(x) {
    // The harness maps x to a slot region, emulating a root gateway whose
    // position maps to a different item after the category unfolds.
    activeIndex = Math.max(0, Math.min(slots.length - 1, Math.round(x / 20)));
    syncActive();
    return true;
  },
  releaseSelection() { return this.commit(); },
  commit() {
    if (mode === 'item') {
      equipExact(allItems[inventoryIndex]);
      this.close();
      return true;
    }
    const slot = slots[activeIndex];
    if (!slot || slot.entry.disabled) { this.close(); return false; }
    const previousMode = mode;
    slot.entry.onSelect?.();
    if (mode === previousMode) this.close();
    return true;
  },
  close() { mode = null; slots = []; activeIndex = -1; },
  openItem() { renderItemArc(); },
  scrollItem(dir) {
    inventoryIndex = (inventoryIndex + (dir < 0 ? -1 : 1) + allItems.length) % allItems.length;
    renderItemArc(); // Deliberately does NOT update #itemName; active arc slot is authoritative.
    return true;
  },
  beginHeldSelection() {}, endHeldSelection() {}, heldSelectionKind() { return 'potions'; },
  entryMenuOpen() { return mode?.startsWith('entries:') || false; },
};

const weaponSwitchButton = {
  click() {
    weaponSwitchClicks++;
    if (heldMode === 'item') {
      heldMode = 'tool';
      activeCombatSlot = 'weapon';
      return;
    }
    activeCombatSlot = activeCombatSlot === 'weapon' ? 'ranged' : 'weapon';
  },
};

const fakeHead = { appendChild(node) { if (node?.id) injectedNodes.set(node.id, node); } };
const fakeBody = { appendChild(node) { if (node?.id) injectedNodes.set(node.id, node); } };
global.document = {
  head:fakeHead, body:fakeBody,
  querySelector(selector) { return selector.includes('.arc-active') ? slots.find(slot => slot.classList.contains('arc-active')) || null : null; },
  querySelectorAll(selector) {
    if (selector.startsWith('.arc-slot')) return slots;
    if (selector.startsWith('#btnAction')) return [];
    return [];
  },
  getElementById(id) { return id === 'itemName' ? itemName : id === 'btnWeaponSwitch' ? weaponSwitchButton : injectedNodes.get(id) || null; },
  createElement() { return { id:'', textContent:'', style:{}, classList:new FakeClassList() }; },
  addEventListener(type, listener) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(listener); },
  dispatchEvent(event) { for (const listener of listeners.get(event.type) || []) listener(event); },
};
global.CustomEvent = class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } };
global.window = {
  _desktopSelectionArc:arc,
  SharedSelectionArch:arc,
  WeaponToolStances:{ debugSnapshot:() => ({ activeSlot:activeCombatSlot }) },
  BandageSystem:{
    start() { bandageStarts++; return true; },
    debugSnapshot() { return { lastError:null }; },
  },
};
let quickPending = null; // Simulated native animation callbacks.
const drinks = []; // Exact keys consumed at the simulated strike.
window.HobunjiDrunkGameplayBridge = {
  isQuickPotionActive: () => !!quickPending,
  queueQuickPotion(itemKey, onFinish) {
    if (quickPending) return false;
    quickPending = { itemKey, onFinish };
    return true;
  },
};
let quickFlaskPending = null; // Models the native exact-slot flask handoff, not synthetic DOM clicks.
window.AlchemyFlasks = {
  isQuickFlaskActive: () => !!quickFlaskPending,
  quickSelectionSnapshot: () => quickFlaskPending,
  selectQuickFlask(itemKey, onFinish) {
    const entry = allItems.find(item => item.itemKey === itemKey && item.count > 0);
    if (!entry || quickFlaskPending || heldMode !== 'tool') return false;
    quickFlaskPending = { itemKey, priorSlot: activeCombatSlot, onFinish };
    equipExact(entry);
    return true;
  },
};
function finishQuickFlask(reason = 'flask-release') {
  const pending = quickFlaskPending;
  assert.ok(pending, 'A flask must have been readied first');
  quickFlaskPending = null;
  heldMode = 'tool';
  heldItemKey = null;
  activeCombatSlot = pending.priorSlot;
  pending.onFinish({ reason, ok: reason === 'flask-release', restored: true, priorSlot: pending.priorSlot });
}
window.AlchemySystem = {
  RECIPE_DEFS:defs,
  POTION_ITEMS:Object.fromEntries(allItems.map(entry => [entry.itemKey, entry.payload])),
  parseBrewedItemKey:key => window.AlchemySystem.POTION_ITEMS[key] || null,
  contextualRestoratives:() => contextual,
  potionCategoryState:() => categoryState(),
  drinkPotion:itemKey => { drinks.push(itemKey); return { ok:true, itemKey }; },
};

require(path.join(__dirname, '..', 'docs/js/mobile-potion-category-drag.js'));
const selector = window._desktopSelectionArc;
const debug = () => window.ContextualPotionSelector.diagnostics();
const tapBandageWindowOpen = () => window.ContextualPotionSelector.isTapBandageWindowOpen(); // Verifies the public grace-window seam consumed by controller gameplay.
const alchemyFlasksSource = fs.readFileSync(path.join(__dirname, '..', 'docs/js/alchemy-flasks.js'), 'utf8'); // Guards the nested contextual-selector cache-buster.
const indexSource = fs.readFileSync(path.join(__dirname, '..', 'docs/index.html'), 'utf8'); // Guards the outer AlchemyFlasks cache-buster that must deliver the nested loader change.

assert.match(alchemyFlasksSource, /mobile-potion-category-drag\.js\?v=[A-Za-z0-9_.-]+/, 'AlchemyFlasks must cache-bust the moving-bandage selector adapter');
assert.match(indexSource, /alchemy-flasks\.js\?v=[A-Za-z0-9_-]+/, 'index must cache-bust AlchemyFlasks so the nested selector loader update reaches existing browsers');

// An untouched quick tap is now the free bandage gesture; it must close the
// root without changing held equipment or entering the potion hierarchy.
selector.openPotions();
const combatSlotBeforeBandage = activeCombatSlot;
assert.strictEqual(tapBandageWindowOpen(), true, 'newly opened untouched Potion Select exposes the quick-bandage grace window');
selector.releaseSelection();
assert.strictEqual(bandageStarts, 1, 'quick untouched Potion Select release must start bandaging');
assert.strictEqual(activeCombatSlot, combatSlotBeforeBandage, 'bandaging must preserve the current combat stance');
assert.strictEqual(debug().lastTapBandage.started, true, 'tap-to-bandage routing must be visible in diagnostics');
assert.strictEqual(tapBandageWindowOpen(), false, 'closing the selector clears the quick-bandage grace window');

function finishQuickPotion(itemKey) {
  assert.strictEqual(quickPending?.itemKey, itemKey);
  assert.strictEqual(heldMode, 'tool', 'selection must not change held mode');
  assert.strictEqual(heldItemKey, null, 'selection must not equip an inventory item');
  assert.strictEqual(debug().lastSelection.commitPath, 'animated-quick-drink');
  assert.strictEqual(drinks.includes(itemKey), false, 'selection must not consume before strike');
  window.AlchemySystem.drinkPotion(itemKey);
  const pending = quickPending;
  quickPending = null;
  pending.onFinish({ reason:'finished', ok:true });
  assert.strictEqual(drinks.filter(key => key === itemKey).length, 1);
  assert.strictEqual(weaponSwitchClicks, 0, 'no weapon switch is necessary');
  assert.strictEqual(activeCombatSlot, 'ranged');
  assert.strictEqual(debug().lastRestore.ok, true);
}

// Reproduce the reported bug: HUD text claims Strength while the underlying
// ordinary item index is Control Remedy. Exact-key routing must ignore it.
contextual = [];
buffs = [strength, speed];
flasks = [];
inventoryIndex = 0;
itemName.textContent = 'Potion of Strength';
selector.openPotions();
assert.deepStrictEqual(debug().rootOrder, ['Buffs', 'Cancel'], 'Buffs-only root must keep centered Cancel');
selector.scrollEntries(-1); // Enter Buffs.
selector.scrollEntries(-1); // Strength is nearest Cancel after display reversal.
assert.strictEqual(debug().active, 'Potion of Strength ×1', 'Strength must be the highlighted buff');
selector.releaseSelection();
assert.strictEqual(selector.openPotions(), false, 'Repeated selection cannot replace an active drink');
selector.releaseSelection();
assert.strictEqual(bandageStarts, 1, 'Repeated quick tap cannot bandage during the active drink');
finishQuickPotion(strength.itemKey);
assert.strictEqual(debug().lastSelection.itemKey, strength.itemKey, 'diagnostics must report the exact selected Strength key');

// Speed is the next buff farther counterclockwise and must resolve independently.
selector.openPotions();
selector.scrollEntries(-1);
selector.scrollEntries(-1);
selector.scrollEntries(-1);
assert.strictEqual(debug().active, 'Potion of Speed ×1', 'Speed must be independently highlightable');
selector.releaseSelection();
finishQuickPotion(speed.itemKey);

// Clarity is a contextual Cure and must not fall onto Control Remedy.
contextual = [clarity];
buffs = [];
flasks = [];
cures = [clarity];
inventoryIndex = 0;
itemName.textContent = 'Potion of Clarity';
selector.openPotions();
selector.scrollEntries(-1);
assert.strictEqual(debug().active, 'Potion of Clarity ×1', 'Clarity must be highlighted from contextual medicine');
selector.releaseSelection();
finishQuickPotion(clarity.itemKey);

// Stamina must queue its exact potency directly, regardless of the stale HUD label.
contextual = [stamina];
cures = [];
inventoryIndex = 0;
itemName.textContent = 'Stamina Potion · Potency 2';
selector.openPotions();
selector.scrollEntries(-1);
selector.releaseSelection();
finishQuickPotion(stamina.itemKey);

// Flask exact-key routing and post-release restoration remain intact.
contextual = [];
flasks = [venom];
selector.openPotions();
selector.scrollEntries(1);
selector.scrollEntries(1);
selector.releaseSelection();
assert.strictEqual(heldItemKey, venom.itemKey, 'Flask selection must equip the exact Flask key');
assert.strictEqual(debug().lastSelection.commitPath, 'quick-flask', 'Flasks must use native exact-key routing');
assert.strictEqual(heldMode, 'item', 'First selection only readies the flask');
assert.strictEqual(selector.openPotions(), false, 'Cannot replace a readied flask with a second quick gesture');
finishQuickFlask();
assert.strictEqual(activeCombatSlot, 'ranged', 'flask release must restore prior ranged slot');

// Flask choices collapse by recipe, but the exact strongest key must still route
// through the untouched legacy inventory list (where weaker copies remain).
flasks = [venom, fireFlask, venomStrong, venomWeak];
selector.openPotions();
assert.deepStrictEqual(debug().flasks.map(entry => entry.itemKey), [venomStrong.itemKey, fireFlask.itemKey],
  'Flask selection shows one strongest owned potency per recipe, preserving type order');
assert.strictEqual(debug().flaskCandidates, 4, 'diagnostics retain the original weaker flask stack count');
selector.scrollEntries(1); // Enter Flasks from the root's right side.
assert.strictEqual(debug().lastFlaskRecipeId, 'venom', 'recall is independent of exact potency');
assert.strictEqual(debug().active, 'Venom Flask · Potency 4 ×2', 'visible flask label uses actual strongest potency and quantity');
selector.releaseSelection();
assert.strictEqual(heldItemKey, venomStrong.itemKey, 'flask commit equips exact strongest owned potion stack');
assert.strictEqual(debug().lastSelection.commitPath, 'quick-flask', 'strongest flask still uses exact-key authoritative selection');
finishQuickFlask('flask-aim-cancel');
assert.strictEqual(debug().lastRestore.restored, true);
selector.openPotions();
selector.scrollEntries(1);
assert.strictEqual(debug().active, 'Venom Flask · Potency 4 ×2', 'canceling a throw retains the selected flask type');
selector.scrollEntries(1); // Move past Venom to the other available flask recipe.
assert.strictEqual(debug().active, 'Fire Flask · Potency 2 ×1', 'second type remains independently selectable');
selector.releaseSelection();
assert.strictEqual(heldItemKey, fireFlask.itemKey, 'other flask types still equip their exact item key');
finishQuickFlask();
assert.strictEqual(flasks.length, 4, 'filtering the wheel never removes weaker flasks from inventory');
venomStrong.count = 0; // Simulates the last strongest flask being thrown while weaker copies are still owned.
assert.deepStrictEqual(debug().flasks.map(entry => entry.itemKey), [venomWeak.itemKey, fireFlask.itemKey],
  'when the strongest potency runs out, the next-highest owned flask becomes selectable');
selector.openPotions();
selector.scrollEntries(1);
assert.strictEqual(debug().active, 'Fire Flask · Potency 2 ×1', 'last selected type wins over inventory order');
selector.scrollEntries(-1);
selector.releaseSelection();
assert.strictEqual(heldItemKey, venomWeak.itemKey, 'fallback flask selects its exact remaining inventory stack');
finishQuickFlask();
selector.openPotions();
selector.scrollEntries(1);
assert.strictEqual(debug().active, 'Venom Flask · Potency 2 ×8', 'recall tracks the remaining potency');
selector.close();
flasks = [fireFlask];
selector.openPotions();
selector.scrollEntries(1);
assert.strictEqual(debug().active, 'Cancel', 'missing remembered type falls back to Cancel');
selector.releaseSelection();
assert.strictEqual(debug().lastFlaskRecipeId, 'venom', 'Cancel does not erase recall');
flasks = [fireFlask, venom, venomWeak, venomStrong];
venomStrong.count = 2; // Restore the strongest potency with changed inventory ordering.
selector.openPotions();
selector.scrollEntries(1);
assert.strictEqual(debug().active, 'Venom Flask · Potency 4 ×2', 'recall survives reordered inventory and restocking');
selector.close();

// Pointer entry must not re-hit-test the recalled category at the old gateway
// coordinates, including small repeated touch movements. Deliberate movement
// and scroll still allow the other flask to be selected.
flasks = [venom, fireFlask, venomStrong];
selector.openPotions();
selector.movePointer(40, 0); // Root Flasks gateway; this x maps to Fire after unfolding.
assert.strictEqual(debug().active, 'Venom Flask · Potency 4 ×2');
selector.movePointer(42, 2);
assert.strictEqual(debug().active, 'Venom Flask · Potency 4 ×2', 'small touch jitter must not steal recall');
selector.movePointer(48, 0);
assert.strictEqual(debug().active, 'Fire Flask · Potency 2 ×1', 'deliberate movement can change selection');
selector.close();
selector.openPotions();
selector.movePointer(40, 0);
selector.scrollEntries(1);
assert.strictEqual(debug().active, 'Fire Flask · Potency 2 ×1', 'scroll navigation overrides pointer recall');
fireFlask.count = 0; // The visible stack becomes unavailable before confirmation.
selector.releaseSelection();
assert.strictEqual(debug().lastFlaskRecipeId, 'venom', 'a rejected flask selection cannot replace recall');
assert.strictEqual(quickFlaskPending, null, 'unavailable flask must not be equipped');
fireFlask.count = 1;
contextual = [healing];
selector.openPotions();
selector.scrollEntries(-1);
selector.releaseSelection();
finishQuickPotion(healing.itemKey);
assert.strictEqual(debug().lastFlaskRecipeId, 'venom', 'drinking a potion cannot replace flask recall');


// No-useful-medicine layouts retain centered/default Cancel and omit stale hierarchy labels.
contextual = [];
buffs = [];
flasks = [];
selector.openPotions();
assert.deepStrictEqual(debug().rootOrder, ['Cancel'], 'no useful medicine or utility must show only Cancel');
assert.strictEqual(debug().active, 'Cancel', 'empty selector must default to Cancel');
selector.scrollEntries(-1);
assert.strictEqual(debug().active, 'Cancel', 'empty counterclockwise side must bounce to Cancel');
selector.scrollEntries(1);
assert.strictEqual(debug().active, 'Cancel', 'empty clockwise side must bounce to Cancel');
assert.ok(!debug().rootOrder.some(label => /medicine|utility/i.test(label)), 'legacy Medicine/Utility labels must not leak into contextual root diagnostics');
selector.releaseSelection();

assert.strictEqual(weaponSwitchClicks, 0, 'Restoration never uses synthetic weapon-switch button clicks');
assert.strictEqual(debug().mode, 'hold-scroll-contextual', 'diagnostics must identify contextual selector mode');
console.log('Contextual potion selector exact-key tests passed.');
