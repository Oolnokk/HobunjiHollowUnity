'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function childCollection() {
  // Browser HTMLCollection is iterable and indexable but has no Array.some().
  // Keep other array helpers used by this test's lightweight DOM fixture.
  return new Proxy([], { get(target, key, receiver) {
    return key === 'some' ? undefined : Reflect.get(target, key, receiver);
  } });
}

class FakeElement {
  constructor(tagName = 'div') {
    this.tagName = String(tagName).toUpperCase();
    this.children = childCollection();
    this.parentNode = null;
    this.style = {};
    this.dataset = {};
    this.attributes = {};
    this.listeners = {};
    this.className = '';
    this.textContent = '';
    this.value = '';
    this.disabled = false;
    this._innerHTML = '';
    this._synthetic = Object.create(null);
  }

  set innerHTML(value) {
    this._innerHTML = String(value ?? '');
    this.children = childCollection();
    this._synthetic = Object.create(null);
    if (this._innerHTML.includes('farm-companion-btn')) {
      const button = new FakeElement('button');
      button.className = 'settings-small-btn farm-companion-btn';
      this._synthetic['.farm-companion-btn'] = button;
    }
    if (this._innerHTML.includes('stable-favorite-btn')) {
      const button = new FakeElement('button'); // Gives the new pin button a real click path in this lightweight DOM fixture.
      button.className = 'settings-small-btn stable-favorite-btn';
      this._synthetic['.stable-favorite-btn'] = button;
    }
    if (this._innerHTML.includes('farm-row-name')) {
      const input = new FakeElement('input');
      input.className = 'farm-row-name';
      const match = this._innerHTML.match(/class="farm-row-name" value="([^"]*)"/);
      input.value = match ? match[1] : '';
      this._synthetic['.farm-row-name'] = input;
    }
  }

  get innerHTML() { return this._innerHTML; }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  addEventListener(type, listener) { this.listeners[type] = listener; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name]; }

  querySelector(selector) {
    if (this._synthetic[selector]) return this._synthetic[selector];
    if (selector.startsWith('.')) {
      const className = selector.slice(1);
      const queue = [...this.children];
      while (queue.length) {
        const child = queue.shift();
        if (String(child.className || '').split(/\s+/).includes(className)) return child;
        queue.push(...(child.children || []));
      }
    }
    return null;
  }

  remove() {
    if (!this.parentNode) return;
    const index = this.parentNode.children.indexOf(this);
    if (index >= 0) this.parentNode.children.splice(index, 1);
    this.parentNode = null;
  }

  get classList() {
    return { contains: value => String(this.className || '').split(/\s+/).includes(value) };
  }
}

function descendantsByClass(root, className) {
  const out = [];
  const queue = [...(root?.children || [])];
  while (queue.length) {
    const current = queue.shift();
    if (String(current.className || '').split(/\s+/).includes(className)) out.push(current);
    queue.push(...(current.children || []));
  }
  return out;
}

function stableRowById(root, stableId) {
  const rows = descendantsByClass(root, 'stable-training-row'); // Used to find the native row after any Stable rerender.
  return rows.find(row => row.dataset.stableTrainingId === stableId) || null;
}

function allText(root) {
  const parts = [];
  const queue = [root];
  while (queue.length) {
    const current = queue.shift();
    if (current?.textContent) parts.push(current.textContent);
    if (current?._innerHTML) parts.push(current._innerHTML);
    queue.push(...(current?.children || []));
  }
  return parts.join('\n');
}

const stable = [
  { id: 'hound1', kind: 'dabinggi-hound', name: 'Moro', role: 'companion', lifeStage: 'baby', level: 0, stableXp: 0, petRapport: 0, animalPerks: {} },
  { id: 'hound2', kind: 'dabinggi-hound', name: 'Tavi', role: 'companion', lifeStage: 'adult', level: 1, stableXp: 5, petRapport: 12.2, animalPerks: {} },
  { id: 'mount1', kind: 'gar-wolf', name: 'Grubble', role: 'mount', lifeStage: 'adult', level: 2, stableXp: 9, petRapport: 400, animalPerks: {} },
];
let activeCompanionId = null;
let activeMountId = null;
let saveCount = 0;
let growthCount = 0; // Counts native Stable growth requests delegated through AnimalGrowth.
let writtenCoreScript = '';
const stableList = new FakeElement('div');
const stablePane = { scrollTop: 0 }; // Represents the Stable pane's shared scroll position.

const document = {
  // This is the important part of the regression: in a real parser-inserted
  // external script, document.write() queues the inserted script token; it does
  // NOT execute farm-panel-core.js before farm-panel.js itself returns.
  readyState: 'loading',
  head: new FakeElement('head'),
  createElement: tagName => new FakeElement(tagName),
  getElementById: id => id === 'stableList' ? stableList : id === 'mpStable' ? stablePane : null,
  write(html) { writtenCoreScript += String(html || ''); },
};

const companionGeneral = { id: 'rapportBond', name: 'Trusted Company', maxRank: 5, desc: '+6% positive NPC rapport per rank.' };
const companionSpecies = { id: 'species_dabinggi_toxicPounce', name: 'Toxic Pounce', maxRank: 3, desc: '+10% attack damage per rank.' };
const mountSpeed = { id: 'mountSpeed', name: 'Fleet Stride', maxRank: 5, desc: '+4% base riding speed per rank.' };

const progression = {
  maxLevel: 30,
  install() {},
  maxLevelForEntry: entry => entry.role === 'companion' ? 30 : 10,
  roleForEntry: entry => entry.role,
  normalizeEntry(entry) {
    entry.level = Math.max(0, Math.min(this.maxLevelForEntry(entry), Math.floor(Number(entry.level) || 0)));
    entry.stableXp = Math.max(0, Math.floor(Number(entry.stableXp) || 0));
    entry.animalPerks ||= {};
    return entry;
  },
  perkDefsForEntry(entry) {
    return entry.role === 'companion' ? [companionGeneral, companionSpecies] : [mountSpeed];
  },
  perkRank(entry, id) { return Math.max(0, Math.floor(Number(entry.animalPerks?.[id]) || 0)); },
  availablePoints(entry) {
    const spent = Object.values(entry.animalPerks || {}).reduce((sum, rank) => sum + Math.max(0, Math.floor(Number(rank) || 0)), 0);
    return Math.max(0, entry.level - spent);
  },
  xpToNext(level) { return 40 + level * 20; },
  spendPoint(entryId, perkId) {
    const entry = stable.find(candidate => candidate.id === entryId);
    const def = this.perkDefsForEntry(entry).find(candidate => candidate.id === perkId);
    if (!entry || !def || this.availablePoints(entry) <= 0) return { ok: false, message: 'No point available.' };
    entry.animalPerks[perkId] = this.perkRank(entry, perkId) + 1;
    return { ok: true, message: 'Trained.' };
  },
};

const petRapport = {
  maxPetRapportHearts: 10,
  install() {},
  normalizeEntry(entry) {
    entry.petRapport = Math.max(0, Math.min(400, Number(entry.petRapport) || 0));
    return entry;
  },
  getPetRapport: entry => Number(entry?.petRapport) || 0,
  getPetHearts: entry => (Number(entry?.petRapport) || 0) / 40,
  maxPetRapportPoints: () => 400,
  pointsPerHeart: () => 40,
  isKnownByTown: entry => (Number(entry?.petRapport) || 0) >= 400,
};

const refinements = {
  maxLevel: 30,
  install() {},
  ensureStableCaps() {
    stable.forEach(entry => { entry.level = Math.max(0, Math.min(progression.maxLevelForEntry(entry), entry.level)); if (entry.level >= progression.maxLevelForEntry(entry)) entry.stableXp = 0; });
  },
  syncCompanionCombatPerks() {},
  appendTacticalLoadout(panel, entry) {
    const loadout = new FakeElement('div'); // Verifies the native Stable renderer calls the tactical builder inside the correct animal's detail panel.
    loadout.className = 'stable-tactical-loadout';
    loadout.textContent = 'Tactical Loadout for ' + entry.id;
    panel.appendChild(loadout);
  },
  appendAttackMasteries(panel, entry) {
    const editor = new FakeElement('div'); // Proves the real native Stable invokes the shared mastery editor for this animal.
    editor.className = 'companion-attack-masteries';
    editor.textContent = 'Attack masteries for ' + entry.id;
    panel.appendChild(editor);
    return true;
  },
  companionCombatModifiers() { return { damage: 1, cooldown: 1, range: 1, staminaCost: 1 }; },
};

const animalGrowth = {
  CONFIG: {
    item: { label: 'Growth Tonic', icon: '🧪' },
    stable: { growAndEquipOnRoleClick: true },
  },
  isBaby: entry => entry?.lifeStage === 'baby',
  normalizeStableLifeStages() {},
  growthTonicCount: () => 2,
  growStableBaby(stableId, options = {}) {
    const entry = stable.find(candidate => candidate.id === stableId); // Used to reproduce AnimalGrowth's Stable lookup.
    if (!entry || entry.lifeStage !== 'baby') return { ok: false, message: 'That Stable baby was not found.' };
    entry.lifeStage = 'adult';
    growthCount++;
    if (options.equip) {
      if (entry.role === 'mount') activeMountId = entry.id;
      else activeCompanionId = entry.id;
    }
    context.FarmPanel.renderStablePanel();
    return { ok: true, entry, equipped: !!options.equip, message: `${entry.name} grew up.` };
  },
};

const legacyFarmPanel = { init() {}, renderStablePanel() { throw new Error('legacy Stable renderer should have been replaced'); } };
const context = {
  window: null,
  document,
  console,
  StableAnimalProgression: progression,
  StableAnimalTownFamiliarity: petRapport,
  StableAnimalTrainingRefinements: refinements,
  AnimalGrowth: animalGrowth,
  FarmAnimals: {
    addToStable() {
      const entry = { id: `incoming_${stable.length}`, kind: 'gar-wolf', name: 'New animal', role: 'mount', lifeStage: 'adult', level: 0, stableXp: 0, animalPerks: {} }; // Represents the existing inventory-to-Stable intake path.
      stable.push(entry);
      return { ok: true, entry, message: 'Added to Stable.' };
    },
  },
  CreatureGenetics: {
    stableEntryRole: entry => entry.role,
    defaultLivestockName: kind => kind,
    genotypeTraits(kind) {
      return {
        size: { sizeClass: kind === 'gar-wolf' ? 'large' : 'medium', label: kind === 'gar-wolf' ? 'Large' : 'Medium', roleLabel: kind === 'gar-wolf' ? 'Mount' : 'Companion', isNonDefault: false },
        colors: [],
        patterns: [],
      };
    },
  },
  CREATURE_DB: { 'dabinggi-hound': { label: 'Dabinggi Hound' }, 'gar-wolf': { label: 'Gar-wolf' } },
};
context.window = context;

// Simulate the existing livestock-nursery bridge already owning FarmPanel's
// parser-time setter. farm-panel.js must chain through this instead of replacing
// it, because the real game needs both installers at the same publication.
let bridgePending = null;
let bridgeInstallCount = 0;
Object.defineProperty(context, 'FarmPanel', {
  configurable: true,
  enumerable: true,
  get() { return bridgePending; },
  set(value) {
    bridgePending = value;
    Object.defineProperty(context, 'FarmPanel', {
      configurable: true,
      enumerable: true,
      writable: true,
      value,
    });
    bridgeInstallCount++;
  },
});

vm.createContext(context);
const source = fs.readFileSync('docs/js/farm-panel.js', 'utf8');
vm.runInContext(source, context, { filename: 'farm-panel.js' });

assert.match(writtenCoreScript, /farm-panel-core\.js/, 'farm-panel.js queues the core script while the HTML parser is paused');
assert.equal(context.FarmPanel, null, 'queued parser script has not executed yet when farm-panel.js returns');

// Now reproduce what the browser does next: the parser reaches the written
// external script and farm-panel-core.js publishes window.FarmPanel. The armed
// setter must delegate to the nursery bridge and install the native renderer in
// the same synchronous handoff.
context.FarmPanel = legacyFarmPanel;
assert.equal(bridgeInstallCount, 1, 'existing FarmPanel publication bridge still receives the core API');
assert.equal(context.FarmPanel.__nativeStableTrainingRenderer, true, 'native Stable renderer installs when the delayed core actually publishes');
assert.equal(context.FarmPanel.__stableAnimalProgressionWrapped, true, 'legacy progression decorator is blocked from wrapping the native renderer');
assert.equal(context.FarmPanel.__stableTrainingRefinementsWrapped, true, 'legacy refinement decorator is blocked from wrapping the native renderer');

context.FarmPanel.init({
  getStable: () => stable,
  getActiveCompanionId: () => activeCompanionId,
  setActiveCompanionId: id => { activeCompanionId = id; },
  getActiveMountId: () => activeMountId,
  setActiveMountId: id => { activeMountId = id; },
  getActiveShoulderPetId: () => null,
  setActiveShoulderPetId() {},
  saveStable: () => { saveCount++; },
  showToast() {},
  esc: value => String(value),
});
assert.equal(stableList.children.some, undefined, 'Stable DOM fixture models HTMLCollection without Array.some');
context.FarmPanel.renderStablePanel();
assert.match(allText(stableList), /2 in this category · Available: 2 · Optional storage: 0/, 'Companion availability summary excludes the Mount category');

const roleButtons = descendantsByClass(stableList, 'stable-role-tab'); // Actual native page controls, shared with controller bumper actions.
assert.equal(roleButtons.length, 3, 'Stable exposes Companion, Mount and Shoulder Pet pages');
assert.deepEqual(roleButtons.map(button => button.dataset.stableRole), ['companion', 'mount', 'shoulderPet']);
assert.equal(context.FarmPanel.stableTrainingDebug().selectedRole, 'companion');
assert.equal(stableRowById(stableList, 'mount1').hidden, true, 'off-page mounts are retained but not visible or controller-selectable');
assert.equal(stableRowById(stableList, 'hound2').hidden, false, 'selected Companion page is visible');

const ageSections = descendantsByClass(stableList, 'stable-age-section'); // Used to verify the native renderer owns both age groups.
assert.equal(ageSections.length, 2, 'native Stable renderer creates Baby and Adult sections');
assert.match(allText(ageSections[0]), /Baby Animals/, 'first Stable age group is the baby section');
assert.match(allText(ageSections[1]), /Adult Animals/, 'second Stable age group is the adult section');
assert.equal(descendantsByClass(ageSections[0], 'stable-training-row').length, 1, 'baby section contains only Stable babies');
assert.equal(descendantsByClass(ageSections[1], 'stable-training-row').length, 2, 'adult section contains only Stable adults');
assert.equal(ageSections[0].children[0].getAttribute('aria-expanded'), 'false', 'Stable baby inventory is collapsed by default');
assert.equal(ageSections[0].children[1].hidden, true, 'Stable baby inventory hides both guidance and rows while collapsed');
ageSections[0].children[0].listeners.click();
let toggledBabySection = descendantsByClass(stableList, 'stable-age-section')[0]; // Re-read the baby section after its native rerender.
assert.equal(toggledBabySection.children[0].getAttribute('aria-expanded'), 'true', 'Stable baby inventory can be expanded');
assert.equal(toggledBabySection.children[1].hidden, false, 'expanded baby inventory reveals all of its contents');
toggledBabySection.children[0].listeners.click();
assert.equal(descendantsByClass(stableList, 'stable-age-section')[0].children[1].hidden, true, 'Stable baby inventory can be fully collapsed again');

let babyRow = stableRowById(stableList, 'hound1'); // Re-read after each native rerender because rows are rebuilt.
let companionRow = stableRowById(stableList, 'hound2'); // Used for companion training expansion assertions.
let mountRow = stableRowById(stableList, 'mount1'); // Used for mount training expansion assertions.
assert.ok(babyRow && companionRow && mountRow, 'all saved Stable animals render inside an age section');
assert.match(babyRow.innerHTML, /Baby · Companion · Lv\. 0\/30/, 'baby row is visibly labeled and keeps the level cap');
assert.equal(descendantsByClass(babyRow, 'stable-grow-btn').length, 1, 'baby row exposes the Growth Tonic maturation control');
assert.match(companionRow.innerHTML, /Companion · Lv\. 1\/30/, 'adult companion directly shows the level-30 companion cap');
assert.doesNotMatch(companionRow.innerHTML, /leveling coming soon/i, 'authoritative Stable row no longer contains the placeholder');
assert.equal(descendantsByClass(companionRow, 'stable-entry-perk-tree').length, 0, 'tree starts collapsed');

const trainingToggle = descendantsByClass(companionRow, 'stable-training-toggle')[0]; // Exercises the controller-discoverable action rather than a pointer-only blank row click.
assert.ok(trainingToggle, 'each Stable animal has an explicit Training / Perks action');
assert.equal(trainingToggle.getAttribute('aria-expanded'), 'false');
assert.equal(trainingToggle.getAttribute('data-ctrl-detail'), 'stableTrainingDetail_hound2');
trainingToggle.listeners.click({ stopPropagation() {} });
companionRow = stableRowById(stableList, 'hound2');
mountRow = stableRowById(stableList, 'mount1');
assert.equal(descendantsByClass(companionRow, 'stable-entry-perk-tree').length, 1, 'tapping an adult companion expands its tree');
assert.equal(descendantsByClass(mountRow, 'stable-entry-perk-tree').length, 0, 'other adult animal remains collapsed');
assert.equal(descendantsByClass(companionRow, 'stable-tactical-loadout').length, 1, 'native companion detail mounts the tactical loadout');
assert.equal(descendantsByClass(companionRow, 'companion-attack-masteries').length, 1, 'native Stable renders exactly one mastery editor');
assert.match(allText(companionRow), /General Companion Training/, 'expanded companion shows general training');
assert.match(allText(companionRow), /Dabinggi Hound Combat/, 'expanded companion shows its species combat branch');
assert.match(allText(companionRow), /Toxic Pounce/, 'species combat perk is rendered inside the actual card');

const companionTree = descendantsByClass(companionRow, 'stable-entry-perk-tree')[0];
assert.equal(companionTree.id, trainingToggle.getAttribute('data-ctrl-detail'), 'training action links to the rendered tree');
assert.equal(companionTree.getAttribute('data-ctrl-detail-panel'), '', 'tree uses the shared Confirm/Back detail navigation authority');
assert.equal(descendantsByClass(companionRow, 'stable-training-toggle')[0].getAttribute('aria-expanded'), 'true');
const rapportSections = descendantsByClass(companionTree, 'stable-pet-rapport');
assert.equal(rapportSections.length, 1, 'expanded Stable entry shows exactly one Pet Rapport section');
assert.match(allText(rapportSections[0]), /Pet Bonding/, 'relationship block uses Pet Bonding terminology');
assert.match(allText(rapportSections[0]), /12\.2\/400/, 'Pet Rapport block exposes point progress without calling it Favor');
const rapportHeartRows = descendantsByClass(rapportSections[0], 'stable-pet-rapport-hearts');
assert.equal(rapportHeartRows.length, 1, 'Pet Rapport section has one heart row');
assert.match(rapportHeartRows[0].innerHTML, /width:30\.5%/, '12.2 Pet Rapport uses the same gradual 30.5% heart fill as relationship Favor');
assert.match(rapportHeartRows[0].innerHTML, /💛/, 'Pet Rapport uses yellow filled hearts');
const rapportIndex = companionTree.children.indexOf(rapportSections[0]);
const trainingIndex = companionTree.children.findIndex(child => child.textContent === 'General Companion Training');
assert(rapportIndex >= 0 && trainingIndex > rapportIndex, 'Pet Rapport appears above the perk sections');

const purchasablePerk = descendantsByClass(companionTree, 'stable-perk-btn').find(button => !button.disabled); // Executes the native purchase handler and its full Stable rerender.
assert.ok(purchasablePerk, 'an adult with a training point has a purchasable perk');
const spentPerkId = purchasablePerk.getAttribute('data-key'); // Stable identity must match the progression owner's registered perk.
const oldRank = progression.perkRank(stable.find(entry => entry.id === 'hound2'), spentPerkId); // Baseline for the single purchase.
purchasablePerk.listeners.click({ stopPropagation() {} });
companionRow = stableRowById(stableList, 'hound2');
mountRow = stableRowById(stableList, 'mount1');
assert.equal(progression.perkRank(stable.find(entry => entry.id === 'hound2'), spentPerkId), oldRank + 1, 'one perk activation purchases exactly one rank');
assert.equal(descendantsByClass(companionRow, 'stable-entry-perk-tree').length, 1, 'buying a perk keeps this animal tree expanded after rerender');
assert.equal(descendantsByClass(companionRow, 'stable-training-toggle')[0].getAttribute('data-ctrl-detail'), 'stableTrainingDetail_hound2', 'purchase retains the exact controller return action');

stablePane.scrollTop = 250;
descendantsByClass(stableList, 'stable-role-tab').find(button => button.dataset.stableRole === 'mount').listeners.click(); // Same action used by touch and controller navigation.
assert.equal(context.FarmPanel.stableTrainingDebug().selectedRole, 'mount', 'role page button changes the actual visible list');
assert.match(allText(stableList), /1 in this category · Available: 1 · Optional storage: 0/, 'Mount availability summary excludes the Companion category');
assert.equal(stablePane.scrollTop, 0, 'switching roles from deep in a roster reveals the top of the new page');
assert.equal(stableRowById(stableList, 'mount1').hidden, false, 'mount becomes visible on its own page');
assert.equal(stableRowById(stableList, 'hound2').hidden, true, 'companion is hidden without removing its entry');
mountRow = stableRowById(stableList, 'mount1');
mountRow.listeners.click({ target: { closest: () => null } });
companionRow = stableRowById(stableList, 'hound2');
mountRow = stableRowById(stableList, 'mount1');
assert.equal(descendantsByClass(companionRow, 'stable-entry-perk-tree').length, 0, 'opening another animal collapses the first tree');
assert.equal(descendantsByClass(mountRow, 'stable-entry-perk-tree').length, 1, 'second adult animal tree opens');
assert.match(allText(mountRow), /Mount Training/, 'mount card renders its riding tree');
const mountHearts = descendantsByClass(mountRow, 'stable-pet-rapport-hearts')[0];
assert.equal((mountHearts.innerHTML.match(/💛/gu) || []).length, 10, 'max Pet Rapport renders ten full yellow hearts');

mountRow.listeners.click({ target: { closest: () => null } });
mountRow = stableRowById(stableList, 'mount1');
assert.equal(descendantsByClass(mountRow, 'stable-entry-perk-tree').length, 0, 'tapping the open animal collapses it');
assert.equal(context.FarmPanel.stableTrainingDebug().expandedStableId, null, 'debug state agrees that every tree is collapsed');
assert.equal(context.FarmPanel.stableTrainingDebug().babyCount, 1, 'Stable diagnostics report the saved baby count');
assert.equal(context.FarmPanel.stableTrainingDebug().adultCount, 2, 'Stable diagnostics report the saved adult count');
assert.equal(context.FarmPanel.stableTrainingDebug().animals.find(entry => entry.id === 'hound2').petRapport, 12.2, 'Stable diagnostics include Pet Rapport points');
assert.equal(saveCount, 1, 'only the one-time stowed-state migration saved; expanding/collapsing UI does not save');

babyRow = stableRowById(stableList, 'hound1');
const growButton = descendantsByClass(babyRow, 'stable-grow-btn')[0]; // Used to prove the native baby control delegates to AnimalGrowth.
growButton.listeners.click({ stopPropagation() {} });
assert.equal(growthCount, 1, 'native Stable Grow Up delegates exactly once to AnimalGrowth');
assert.equal(stable.find(entry => entry.id === 'hound1').lifeStage, 'adult', 'delegated Stable growth moves the baby into the adult life stage');
assert.equal(context.FarmPanel.stableTrainingDebug().babyCount, 0, 'native age groups refresh after a baby grows up');
assert.equal(context.FarmPanel.stableTrainingDebug().adultCount, 3, 'grown Stable baby immediately appears in the adult count');

for (let index = 0; index < 6; index++) context.FarmAnimals.addToStable(`animal_${index}`); // Checks that a nine-animal roster remains accessible without forced storage.
context.FarmPanel.renderStablePanel();
assert.equal(context.FarmPanel.stableTrainingDebug().outsideStorageLimit, null, 'Stable debug reports no accessible-animal limit');
assert.equal(context.FarmPanel.stableTrainingDebug().outsideStorageCount, 9, 'Stable keeps all nine acquired animals accessible by default');
assert.equal(context.FarmPanel.stableTrainingDebug().stowedCount, 0, 'newly acquired animals are not forced into storage');
assert.equal(stable.at(-1).stowed, false, 'a new animal remains available even when there are already eight');
for (const id of ['mount1', 'incoming_3', 'incoming_4']) { // Exercise real favorite-button handlers on three Mounts.
  const row = stableRowById(stableList, id);
  assert.ok(row, id + ' has a Stable role row');
  row.querySelector('.stable-favorite-btn').listeners.click({ stopPropagation() {} });
}
assert.equal(context.FarmPanel.stableTrainingDebug().favoritesPerRole.mount, 3, 'three favorite Mounts are saved and pinned');
const beforeOverLimit = saveCount;
stableRowById(stableList, 'incoming_5').querySelector('.stable-favorite-btn').listeners.click({ stopPropagation() {} });
assert.equal(context.FarmPanel.stableTrainingDebug().favoritesPerRole.mount, 3, 'fourth favorite is rejected for that category');
assert.equal(saveCount, beforeOverLimit, 'rejected favorite does not dirty the save');
assert.equal(stable.find(entry => entry.id === 'mount1').stableFavorite, true, 'pin uses the existing Stable animal record');
const orderedMounts = descendantsByClass(stableList, 'stable-training-row').filter(row => row.dataset.stableRole === 'mount' && row.dataset.stableLifeStage === 'adult');
assert.deepEqual(orderedMounts.slice(0, 3).map(row => row.dataset.stableTrainingId), ['mount1', 'incoming_3', 'incoming_4'], 'pinned Mounts sort first, then other Mounts by level');
assert.doesNotMatch(source, /MAX_OUT_OF_STORAGE_STABLE_ANIMALS|installStableStorageAcquisitionGuard/, 'old capacity and auto-stow intake guard are fully removed');

let mountRowForStowing = stableRowById(stableList, 'mount1'); // Used to prove the user can stow and later withdraw an existing animal.
descendantsByClass(mountRowForStowing, 'stable-stow-btn')[0].listeners.click({ stopPropagation() {} });
assert.equal(stable.find(entry => entry.id === 'mount1').stowed, true, 'the Stable action moves an animal into stowage');
assert.equal(context.FarmPanel.stableTrainingDebug().outsideStorageCount, 8, 'stowing one animal only changes its availability');
assert.match(allText(stableList), /7 in this category · Available: 6 · Optional storage: 1/, 'Mount summary reflects only accessible/stowed mounts after storage');
let stowageToggle = descendantsByClass(stableList, 'stable-inventory-toggle').find(button => String(button.textContent).includes('Stowed Animals'));
stowageToggle.listeners.click();
let stowedMountRow = stableRowById(stableList, 'mount1');
descendantsByClass(stowedMountRow, 'stable-stow-btn')[0].listeners.click({ stopPropagation() {} });
assert.equal(stable.find(entry => entry.id === 'mount1').stowed, false, 'a stowed animal can be withdrawn again');
assert.equal(context.FarmPanel.stableTrainingDebug().outsideStorageCount, 9, 'stowed animals can be withdrawn regardless of roster size');
activeMountId = 'mount1'; // Simulates an older/corrupt save that marks a currently deployed animal as stowed.
stable.find(entry => entry.id === 'mount1').stowed = true;
context.FarmPanel.renderStablePanel();
assert.equal(stable.find(entry => entry.id === 'mount1').stowed, false, 'normalization keeps a deployed animal outside storage');
assert.equal(context.FarmPanel.stableTrainingDebug().outsideStorageCount, 9, 'preserving a deployed animal does not enforce a cap');

assert.doesNotMatch(source, /leveling coming soon/i, 'farm-panel.js itself contains no obsolete leveling placeholder');
assert.match(source, /function renderStablePanelNative\(/, 'Stable UI is rendered directly by farm-panel.js, not by a post-render decorator');
assert.match(source, /stableAgeSection\('🐣 Baby Animals'/, 'native Stable renderer owns the baby grouping instead of relying on a retired decorator');
assert.match(source, /api\?\.growStableBaby\?\.\(entry\.id/, 'native Stable growth delegates to the shared AnimalGrowth lifecycle');
assert.match(source, /stable-pet-rapport-partial-heart/, 'Stable Pet Rapport reuses gradual clipped-heart presentation');
assert.match(source, /armNativeInstallOnFarmPanelPublication/, 'browser parser timing is handled at the FarmPanel publication boundary');

// Browser-like collection and empty-Stable regression: category buttons remain usable
// even before the player adopts their first animal.
const savedStableForEmptyCase = stable.splice(0); // Restored immediately after this isolated empty-inventory render check.
context.FarmPanel.renderStablePanel();
assert.equal(descendantsByClass(stableList, 'stable-role-tab').length, 3, 'empty Stable still exposes all three category pages');
assert.match(allText(stableList), /Your stable is empty/, 'empty Stable retains its acquisition guidance');
stable.push(...savedStableForEmptyCase);

const portraitCalls = []; // Tracks only actual visible-page portrait requests, not stowed/off-page background work.
context.InventoryStacks = { applyHeadIcon(element, kind) { portraitCalls.push(kind); } };
context.FarmPanel.renderStablePanel();
const visibleRole = context.FarmPanel.stableTrainingDebug().selectedRole;
assert.equal(portraitCalls.length, stable.filter(entry => entry.role === visibleRole).length, 'only the selected Stable role composes animal portraits');

console.log('Native Stable panel training, unlimited roster, optional stowage, and collapsible baby-inventory regression tests passed.');
