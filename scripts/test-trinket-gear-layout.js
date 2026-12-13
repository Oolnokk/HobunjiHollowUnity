#!/usr/bin/env node
'use strict';

// Regression coverage for the trinket renderer and its placement in the compact Gear workspace.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const trinketSource = fs.readFileSync('docs/js/trinket-system.js', 'utf8'); // Evaluates the real trinket renderer against the lightweight DOM below.
const inventoryUiSource = fs.readFileSync('docs/js/inventory-ui.js', 'utf8'); // Checks that Gear decoration adopts the section instead of leaving grid siblings.
const compactSource = fs.readFileSync('docs/js/inventory-gear-compact-effects.js', 'utf8'); // Keeps the two-column, middle-scroller layout contract covered.

class Element {
  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
    this.className = '';
    this.children = [];
    this.parentElement = null;
    this.style = {};
    this._innerHTML = '';
  }

  get classList() {
    return { contains: name => this.className.split(/\s+/).includes(name), add: name => { if(!this.classList.contains(name)) this.className=(this.className+' '+name).trim(); } };
  }

  set innerHTML(value) {
    this._innerHTML = String(value);
    this.children = [];
  }

  get innerHTML() {
    return this._innerHTML;
  }

  appendChild(child) {
    child.remove();
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  append(...children) {
    children.forEach(child => this.appendChild(child));
  }

  replaceChildren(...children) {
    for(const child of this.children.slice())child.remove();
    this.append(...children);
  }

  get nextElementSibling(){
    const siblings=this.parentElement?.children||[];
    return siblings[siblings.indexOf(this)+1]||null;
  }

  remove() {
    if (!this.parentElement) return;
    const siblings = this.parentElement.children;
    const index = siblings.indexOf(this);
    if (index >= 0) siblings.splice(index, 1);
    this.parentElement = null;
  }

  querySelector(selector) {
    if (selector.startsWith(':scope > .')) {
      const name = selector.slice(':scope > .'.length);
      return this.children.find(child => child.classList.contains(name)) || null;
    }
    if (selector.startsWith('.')) {
      const name = selector.slice(1);
      for (const child of this.children) {
        if (child.classList.contains(name)) return child;
        const nested = child.querySelector(selector);
        if (nested) return nested;
      }
    }
    return null;
  }

  addEventListener(type, handler) { this['on' + type] = handler; }
  click() { if (!this.disabled) this.onclick?.({ stopPropagation() {} }); }
}

const documentStub = { createElement: tag => new Element(tag) }; // Supplies only the DOM operations the trinket module uses.
const windowStub = {}; // Isolated game APIs let the renderer exercise its own fallback gear collection.
const context = { window: windowStub, document: documentStub, console };
vm.createContext(context);
vm.runInContext(trinketSource, context, { filename: 'trinket-system.js' });

const trinkets = windowStub.TrinketSystem;
assert(trinkets?.renderEquipmentSection, 'trinket renderer is exported');
trinkets._setFallbackGear({
  trinkets: [
    { uid: 'one', id: 'iconNaoung' },
    { uid: 'two', id: 'harlyaoReachShard' },
    { uid: 'three', id: 'glassFang' },
    { uid: 'four', id: 'unstableBalance' },
  ],
  equippedTrinkets: ['one'],
});

const equipment = new Element('div'); // Simulates the undecorated section created by EquipmentPanel.
trinkets.renderEquipmentSection(equipment);
assert.equal(equipment.children.length, 1, 'undecorated Gear gets exactly one trinket group, not loose grid children');
const originalGroup = equipment.children[0];
assert(originalGroup.classList.contains('gear-owned-group'), 'trinkets share the existing owned-group styling');
assert(originalGroup.classList.contains('gear-owned-trinkets'), 'trinkets expose their own group marker');
assert(originalGroup.querySelector('.trinket-attunement-label'), 'attunement header stays inside its group');
const cards = originalGroup.querySelector('.trinket-inventory-list');
assert(cards, 'trinket card list stays within its group');
const rows = cards.children.filter(card => card.classList.contains('trinket-inventory-row')); // Keep the card assertion independent of new section labels.
assert.equal(rows.length, 4, 'all equipped and unequipped items remain visible');
assert.deepEqual(cards.children.filter(card => card.classList.contains('trinket-inventory-heading')).map(card => card.textContent), ['Equipped', 'Available — Combat']);
assert(rows[0].classList.contains('active-slot'), 'equipped trinkets are first');
assert.match(rows[1].innerHTML, /Harlyao Reach Shard/);
assert.match(rows[2].innerHTML, /Unstable Balance/, 'same-cost entries sort alphabetically');
assert.match(rows[3].innerHTML, /Glass Fang/, 'higher-cost entries follow lower-cost entries');
assert(originalGroup.querySelector('.trinket-debug'), 'trinket diagnostics remain inside the group');

const ownedSection = new Element('div'); // Simulates InventoryUI's completed owned-gear column.
ownedSection.className = 'gear-owned-section';
equipment.appendChild(ownedSection);
trinkets.renderEquipmentSection(equipment);
assert.equal(equipment.children.length, 1, 'direct rerender removes the stale top-level trinket group');
assert.equal(ownedSection.children.length, 1, 'direct rerender targets the existing scrollable owned-gear column');
assert(ownedSection.children[0].classList.contains('gear-owned-trinkets'), 'the new group is correctly nested');
trinkets.renderEquipmentSection(equipment);
assert.equal(ownedSection.children.length, 1, 'repeated refreshes do not duplicate trinket groups');

// Duplicate copies remain separate gear UIDs; only the presentation is grouped.
const stackGear = { trinkets: [
  { uid: 'a', id: 'glassFang' }, { uid: 'b', id: 'glassFang' },
  { uid: 'c', id: 'glassFang' }, { uid: 'd', id: 'unstableBalance' },
  { uid: 'e', id: 'glassFang' }, { uid: 'f', id: 'glassFang' },
], equippedTrinkets: ['a'] }; // Exercise pre-equipped duplicates and the real click/refresh path.
trinkets._setFallbackGear(stackGear);
windowStub.EquipmentPanel = { buildEquipmentSlots: () => trinkets.renderEquipmentSection(equipment) };
trinkets.renderEquipmentSection(equipment);
const currentRows = () => equipment.querySelector('.trinket-inventory-list').children.filter(card => card.classList.contains('trinket-inventory-row'));
const equippedRows = () => currentRows().filter(card => card.classList.contains('active-slot'));
const availableFang = () => currentRows().find(card => !card.classList.contains('active-slot') && /Glass Fang/.test(card.innerHTML));
const action = row => row.children.find(child => child.tagName === 'BUTTON');
assert.equal(currentRows().length, 3, 'one equipped copy, one duplicate stack, one distinct item');
assert.match(availableFang().innerHTML, /×4/);
assert.equal(availableFang().id, 'gear-trinket-stack-glassFang');
assert.equal(equippedRows()[0].id, 'gear-trinket-equipped-a');
assert.match(availableFang().style.cssText, /min-height:0!important/, 'trinkets override the square equipment tile minimum');
assert.match(action(availableFang()).style.cssText, /min-height:36px/, 'compact action remains usable on touch');
assert.equal(trinkets.usedAttunement(), 2);
action(availableFang()).click();
assert.equal(equippedRows().length, 2);
assert.match(availableFang().innerHTML, /×3/);
assert.equal(availableFang().id, 'gear-trinket-stack-glassFang', 'stack identity survives a changed representative UID and shifted row position');
assert.equal(equippedRows()[1].id, 'gear-trinket-equipped-b', 'separate copies have distinct controller identities');
assert.deepEqual(Array.from(stackGear.equippedTrinkets), ['a', 'b']); // Normalize the VM-created array into the test's Node realm.
action(availableFang()).click();
action(availableFang()).click();
assert.equal(equippedRows().length, 4);
assert.equal(trinkets.usedAttunement(), 8);
assert(!/trinket-stack-count/.test(availableFang().innerHTML), 'one remaining copy has no redundant count');
assert.equal(action(availableFang()).disabled, true, 'capacity still prevents equipping another copy');
action(availableFang()).click();
assert.equal(equippedRows().length, 4);
action(equippedRows()[1]).click();
assert.equal(equippedRows().length, 3);
assert.match(availableFang().innerHTML, /×2/, 'unequipped copy immediately rejoins the available stack');
assert.equal(trinkets.ownedEntries().length, 6, 'no owned item is lost or merged in storage');
assert.equal(trinkets.usedAttunement(), 6);
action(availableFang()).click();
assert.equal(trinkets.usedAttunement(), 8);
assert.equal(equippedRows().length, 4);
assert.equal(ownedSection.children.length, 1, 'click refresh does not duplicate groups');

// Test that the final available copy disappears on equip and returns on unequip.
trinkets._setFallbackGear({ trinkets: [{ uid: 'only', id: 'glassFang' }], equippedTrinkets: [] });
trinkets.renderEquipmentSection(equipment);
action(availableFang()).click();
assert.equal(availableFang(), undefined);
assert.equal(equippedRows().length, 1);
action(equippedRows()[0]).click();
assert(availableFang(), 'final copy returns to available section');
assert.equal(equippedRows().length, 0);

// Unknown legacy IDs remain distinct from real definitions, and are never equipable.
const legacyGear = { trinkets: [
  { uid: 'legacy1', id: 'removed-old-trinket', source: 'legacy' },
  { uid: 'legacy2', id: 'removed-old-trinket', source: 'legacy' },
  { uid: 'legacy3', id: 'another-removed-trinket' },
  { uid: 'known', id: 'glassFang', source: 'loot' },
], equippedTrinkets: ['legacy1'] }; // The old equipped copy must remain individually removable.
trinkets._setFallbackGear(legacyGear);
trinkets.renderEquipmentSection(equipment);
assert.equal(currentRows().length, 4);
const byId = id => currentRows().find(row => row.id === id);
assert.equal(action(byId('gear-trinket-stack-removed-old-trinket')).disabled, true);
action(byId('gear-trinket-equipped-legacy1')).click();
assert.match(byId('gear-trinket-stack-removed-old-trinket').innerHTML, /×2/);
assert(byId('gear-trinket-stack-another-removed-trinket'), 'different unknown IDs never coalesce');
trinkets._grantRegistered('glassFang', 'dev');
assert.match(availableFang().innerHTML, /×2/, 'new grants join an existing available stack');
assert.equal(legacyGear.trinkets.length, 5);
assert.equal(legacyGear.trinkets.find(entry => entry.uid === 'known').source, 'loot', 'per-copy metadata survives grouping');

trinkets._setFallbackGear({ trinkets: [], equippedTrinkets: [] });
trinkets.renderEquipmentSection(equipment);
assert.equal(ownedSection.children.length, 1, 'empty trinket inventory still occupies one well-formed group');
assert(ownedSection.querySelector('.inv-equip-empty'), 'empty-state text stays in the owned-gear scroller');

assert.match(inventoryUiSource, /const trinketGroup = directChild\(section, 'gear-owned-trinkets'\)/, 'decorator recognizes trinket groups');
assert.match(inventoryUiSource, /if \(trinketGroup\) used\.add\(trinketGroup\)/, 'decorator removes the trinket group from orphan leftovers');
assert.match(inventoryUiSource, /if \(trinketGroup\) ownedSection\.appendChild\(trinketGroup\)/, 'decorator moves trinkets into owned gear');
assert.match(inventoryUiSource, /\.gear-owned-trinkets \.trinket-inventory-row \{[^}]*flex:0 0 auto;[^}]*height:auto;/, 'trinket cards cannot shrink over adjacent rows');
assert.match(inventoryUiSource, /if \(slot\.classList\.contains\('trinket-inventory-row'\)\) return;/, 'trinket cards do not become inert nested controller buttons');
assert.match(inventoryUiSource, /orphanTrinketGroups:/, 'mobile diagnostics report misplaced trinket groups');
assert.match(compactSource, /\.gear-owned-section\.gear-middle-inventory \{[\s\S]*?overflow-y:auto !important;/, 'owned gear remains the independent scrolling column');
assert.match(compactSource, /\.inv-equip-section \{[\s\S]*?display:grid !important;/, 'the outer Gear workspace still has two columns');

console.log('Trinket Gear layout regression tests passed');

assert.match(inventoryUiSource,/if \(flaskLoadout\) used\.add\(flaskLoadout\)/,'flask loadout is not a third workspace grid row');
assert.match(inventoryUiSource,/if \(flaskLoadout\) loadout\.appendChild\(flaskLoadout\)/,'flask loadout belongs in the left Gear summary');
assert.match(compactSource,/summary\.replaceChildren\(slotPair, \.\.\.\(flaskLoadout\?\[flaskLoadout\]:\[\]\), toolStats, outfitStats\)/,'compact summary preserves flask loadout below equipment slots');

 // Exercise the actual two-stage Gear reparenting rather than only matching source text.
 {
   const gear=new Element('div');
   for(const label of ['Tool Slots','Owned Tools','Clothing','Owned Clothing']){
     const header=new Element('div');header.className='inv-equip-label';header.textContent=label;
     const row=new Element('div');row.className='inv-equip-row';
     gear.append(header,row);
   }
   const flasks=new Element('section');flasks.className='gear-flask-loadout';
   const controls=Array.from({length:4},()=>new Element('select')); // Four stable input nodes must survive both passes.
   flasks.append(...controls);
   const trinkets=new Element('div');trinkets.className='gear-owned-trinkets';
   gear.append(flasks,trinkets);
   const document={createElement:tag=>new Element(tag),getElementById:id=>id==='invEquipSection'?gear:null};
   const inventoryStart=inventoryUiSource.indexOf('  function buildGearLayout()');
   const inventoryEnd=inventoryUiSource.indexOf('  function renderToolStats(',inventoryStart);
   const compactStart=compactSource.indexOf('  function ensureGearWorkspace()');
   const compactEnd=compactSource.indexOf('  function releaseInventoryFontFloor(',compactStart);
   const build=vm.runInNewContext(inventoryUiSource.slice(inventoryStart,inventoryEnd)+'\nbuildGearLayout',{document,renderToolStats(){}});
   const compact=vm.runInNewContext(compactSource.slice(compactStart,compactEnd)+'\nensureGearWorkspace',{document});
   build();
   const summary=gear.children[0],owned=gear.children[1];
   assert.equal(gear.children.length,2,'only summary and owned rails are outer grid children');
   assert.equal(flasks.parentElement,summary);
   assert.equal(trinkets.parentElement,owned);
   const workspace=compact();
   assert.equal(workspace.summary,summary);
   assert.equal(summary.children[0].className,'gear-slot-pair');
   assert.equal(summary.children[1],flasks,'Flask Loadout sits below the two equipment slot groups inside the left rail');
   assert.deepEqual(flasks.children,controls);
   build();compact();
   assert.equal(gear.children.length,2,'repeated decoration cannot append an orphan third row');
   assert.equal(summary.children[1],flasks);
   assert.equal(flasks.children.length,4);
   console.log('Flask Loadout real two-stage Gear layout and idempotency passed');
 }
