#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

// Small DOM contract used by the real guidance renderer. Menu action buttons
// retain their original disabled/loading state while the tutorial gates clicks.
class Element {
  constructor(id, dataset = {}) {
    this.id = id; this.dataset = dataset; this.attrs = new Map(); this.classes = new Set();
    this.classList = { add: key => this.classes.add(key), remove: key => this.classes.delete(key) };
    this.isConnected = true; this.disabled = false;
  }
  getAttribute(key) { return this.attrs.get(key) ?? null; }
  setAttribute(key, value) { this.attrs.set(key, String(value)); }
  removeAttribute(key) { this.attrs.delete(key); }
  closest(selector) { return selector === '.farm-guide-dim' && this.classes.has('farm-guide-dim') ? this : null; }
  getClientRects() { return [1]; }
  matches() { return false; }
}
const good = new Element('good', { farmStorageAction: JSON.stringify(['storage','ongyumsSeeds',null,null,'move']) });
const bad = new Element('bad', { farmStorageAction: JSON.stringify(['storage','stone',null,null,'move']) });
const native = new Element('native'); native.disabled = true;
const close = new Element('close');
let rows = [good, bad, native];
let capture = null;
const document = {
  getElementById: () => null, querySelector: () => null,
  querySelectorAll: selector => selector === '#farmStorageBody button' ? rows : [],
  createElement: () => new Element('style'), head: { appendChild() {} },
};
const window = {
  __hobunjiGameStarted: true, __hobunjiPlayerProfile: { worldId:'w', characterId:'c', isWorldOwner:true },
  CalendarSystem: { currentSeason: () => ({ name:'Stormtide' }) },
  OpeningStoryCutscene: { readProgress: () => 'complete', hasCompletedFarmTour: () => true, isRunning: () => false },
  FarmExpansion: { bounds: { minCol:0, cols:1, rows:1 } },
  addEventListener(type, fn, phase) { if (type === 'click' && phase) capture = fn; },
};
const context = vm.createContext({ window, document, console, performance, queueMicrotask, getComputedStyle:()=>({visibility:'visible'}) });
for (const name of ['quest-progress-store','farm-tutorial']) vm.runInContext(fs.readFileSync(require('node:path').resolve(__dirname, '../docs/js/'+name+'.js'),'utf8'), context);
const tutorial = window.FarmTutorial;
const inventory = {}, stock = { __farmTutorialSuppliesV1:1, __farmTutorialBarnV1:1, ongyumsSeeds:6, growthTonic:4, uumkaoiiEgg:1 };
window.QuestProgressStore.init({saveMemberWorldData:()=>true});
tutorial.init({inventory,cropData:{ongyums:{seedKey:'ongyumsSeeds',cropKey:'ongyums'}},itemDefs:{ongyumsSeeds:{label:'Ongyums Seeds'}},loadStorage:()=>stock,loadLivestock:()=>[],getGrid:()=>[],getBuildings:()=>[],getDay:()=>1});
tutorial.sync(performance.now(), true); tutorial.guide();
assert(good.classes.has('farm-guide-glow'));
assert(bad.classes.has('farm-guide-dim'));
assert.equal(bad.getAttribute('aria-disabled'),'true');
assert.equal(native.getAttribute('aria-disabled'),null);
assert.equal(close.getAttribute('aria-disabled'),null);
let blocked = false;
capture({target:bad,preventDefault(){blocked=true},stopImmediatePropagation(){}});
assert(blocked,'window capture must prevent dimmed row actions before document handlers');
tutorial.setPaused(true);
assert(!bad.classes.has('farm-guide-dim'));
assert.equal(bad.getAttribute('aria-disabled'),null);
assert(native.disabled);
tutorial.setPaused(false);
assert(bad.classes.has('farm-guide-dim'));
rows = [bad,native]; good.isConnected=false; tutorial.guide();
assert(!bad.classes.has('farm-guide-dim'),'no target visible, do not trap user in a filtered menu');
assert(!good.classes.has('farm-guide-glow'),'replaced menu row releases guide state');
rows = [good,bad,native]; good.isConnected=true; tutorial.guide();
inventory.ongyumsSeeds=6; tutorial.sync(performance.now(),true); tutorial.guide();
assert(!good.classes.has('farm-guide-glow'),'next step must clear the old emphasis');
assert.equal(bad.getAttribute('aria-disabled'),null);
console.log('Farm tutorial guidance: temporary disable, click capture, missing target recovery, pause, and objective transitions passed.');
