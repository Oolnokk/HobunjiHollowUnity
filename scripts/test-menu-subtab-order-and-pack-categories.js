'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const gameSource = fs.readFileSync('docs/game.js', 'utf8'); // Supplies the production pack category classifier to these checks.
const navSource = fs.readFileSync('docs/js/controller-ui-nav.js', 'utf8'); // Supplies controller section priorities without duplicating their logic.
const inventorySource = fs.readFileSync('docs/js/inventory-ui.js', 'utf8'); // Confirms clothing participates in its new Pack tab.
const htmlSource = fs.readFileSync('docs/index.html', 'utf8'); // Confirms the authored category buttons and section ids are present.

function between(source, start, end) {
  const from = source.indexOf(start); // First boundary locates the exact production function/constant.
  const until = source.indexOf(end, from + start.length); // Next declaration is the end of the extracted unit.
  assert(from >= 0 && until > from, `Could not find source boundaries for ${start}`);
  return source.slice(from, until);
}

const itemDefs = { // Representative existing and future item families exercise overlapping filters.
  fish: { cat: 'material', tags: ['Fish'] },
  copperOre: { cat: 'material', tags: ['Ore'] },
  bronzeBar: { cat: 'material', tags: ['Metal Bar'] },
  herb: { cat: 'material', tags: ['Reagent', 'Alchemy'] },
  meat: { cat: 'material', tags: ['Meat'] },
  bread: { cat: 'processed', tags: ['Food'] },
  seeds: { cat: 'seed', tags: [] },
  crate: { cat: 'livestock', tags: ['Livestock'] },
  pick: { cat: 'tool', tags: ['Tool'] },
  lyre: { cat: 'instrument', tags: ['Instrument'] },
  scroll: { cat: 'scroll', tags: ['Scroll'] },
  deed: { cat: 'buildingPlan', tags: ['Deed'] },
  dye: { cat: 'dye', tags: ['Dye'] },
  log: { cat: 'material', tags: ['Wood'] },
  unknown: { cat: 'curiosity', tags: [] },
  taggedOther: { cat: 'other', tags: ['Food'] },
  potionRecipe: { cat: 'processed', tags: ['Alchemy', 'Recipe'] },
  barnPlan: { cat: 'processed', tags: ['Building Plan'] },
  nonReagentPotion: { cat: 'processed', tags: ['Alchemy'] },
  animalBaby: { cat: 'material', tags: [] },
  cookedMeal: { cat: 'food', tags: ['Cooked Food'] },
  trinket: { cat: 'trinket', tags: ['Trinket'] },
  rangedWeapon: { cat: 'tool', tags: ['Ranged Weapon'] },
  meleeWeapon: { cat: 'tool', tags: ['Weapon'] },
};
const classifierSource = between(gameSource, '      function matchesPackCategory(cat, key) {', '      function getInventoryStackKeys(cat = \'all\') {'); // Uses actual shipping/pack classification helper.
const matches = vm.runInNewContext(classifierSource + '\n matchesPackCategory', { ITEM_DEFS: itemDefs }); // Test the real function against an intentionally small catalog.
for (const [category, key, expected] of [
  ['all', 'fish', true], ['fish', 'fish', true], ['fish', 'log', false],
  ['food', 'fish', true], ['food', 'cookedMeal', true],
  ['ore', 'copperOre', true], ['ore', 'bronzeBar', true], ['reagent', 'herb', true],
  ['food', 'bread', true], ['food', 'meat', true], ['processed', 'bread', true],
  ['material', 'fish', true], ['seed', 'seeds', true], ['livestock', 'crate', true],
  ['tool', 'pick', true], ['tool', 'lyre', true], ['plans', 'scroll', true],
  ['equipment', 'trinket', true], ['equipment', 'rangedWeapon', true], ['equipment', 'meleeWeapon', true], ['equipment', 'log', false],
  ['equipment', 'pick', true], ['weapon', 'pick', false], ['weapon', 'rangedWeapon', true], ['trinket', 'trinket', true], ['other', 'trinket', false], ['misc', 'trinket', false],
  ['foodFarm', 'seeds', true], ['foodFarm', 'fish', true], ['resources', 'bronzeBar', true], ['resources', 'log', true], ['misc', 'deed', true],
  ['plans', 'deed', true], ['dye', 'dye', true], ['other', 'unknown', true],
  ['other', 'log', false], ['clothing', 'fish', false],
  ['other', 'taggedOther', false], ['food', 'taggedOther', true],
  ['plans', 'potionRecipe', true], ['plans', 'barnPlan', true],
  ['reagent', 'nonReagentPotion', false],
]) {
  assert.equal(matches(category, key), expected, `${category} correctly filters ${key}`);
}

// Learnable literature is registered by its owning combat systems, so validate
// the real generated definitions against the real Pack classifier. A synthetic
// { cat: 'scroll' } alone misses the regression where actual tablets are materials.
const masterySource = fs.readFileSync('docs/js/combat/combat-progression.js', 'utf8'); // Production mastery item registration under test.
const techniqueSource = fs.readFileSync('docs/js/combat/technique-scrolls.js', 'utf8'); // Production technique scroll/manual registration under test.
const archSource = fs.readFileSync('docs/js/item-arch-category-colors.js', 'utf8'); // Uses the item arch's own classifier, not a duplicate.
const registeredItems = { ITEM_DEFS: itemDefs, inventoryItems: [], inventory: {} }; // Shared live-style item catalog exercises all three literature families.
// Load the complete owner instead of slicing registration out of its closure.
const masteryWindow = { Combat: {}, ObjectSpriteCatalog: { applyAll() {} } };
vm.runInNewContext(masterySource, { window: masteryWindow, document: { addEventListener() {} } });
const masteryAPI = masteryWindow.CombatProgression;
masteryAPI.registerItems(registeredItems);
const tacticRegistration = between(techniqueSource, '  function registerBattleTacticItems(deps){', '  function ownedBattleTacticItem(key){');
const techniqueRegistration = tacticRegistration + between(techniqueSource, '  function registerItems(deps) {', '  function captureItemDeps(deps) {');
const techniqueAPI = vm.runInNewContext(techniqueRegistration + '\nregisterItems', {
  SCROLLS: { 1: { key: 'techniqueScrollTier1', icon: '📜', label: 'Tier 1 Technique Scroll', desc: 'Learn a technique.' } },
  allManuals: () => [{ key: 'combatManualQuick', icon: '📜', label: 'Quick Attack Manual', abilityId: 'quickAttack', desc: 'Learn an attack.' }],
  allComboManeuverManuals: () => [{ key: 'combatManualComboWhirl', icon: '📕', label: 'Whirl Combo Manual', abilityId: 'comboWhirl', desc: 'Learn a combo maneuver.' }],
  window: {
    CombatProgression: masteryAPI,
    BattleTactics: { UNLOCK_ITEMS:{beastTrap:{key:'battleTacticBeastTrap',label:'Beast Trap',cat:'scroll',icon:'trap'},flaskHolster:{key:'battleTacticFlaskHolster',label:'Flask Holster',cat:'scroll',icon:'flask'},vault:{key:'battleTacticVaultScroll',label:'Vault Scroll',cat:'scroll',icon:'scroll'}}, TACTICS:{beastTrap:{label:'Beast Trap'},flaskHolster:{label:'Flask Holster'},vault:{label:'Vault'}} }, // Verify registration and sorting of both item forms.
    ObjectSpriteCatalog: { applyAll() {} },
    HobunjiInventoryActionMetadataBridge: { refresh() {} },
  },
});
techniqueAPI(registeredItems);
assert.equal(itemDefs.battleTacticBeastTrap.battleTacticUnlock,'beastTrap');
assert.equal(itemDefs.battleTacticVaultScroll.battleTacticUnlock,'vault');
assert(!matches('material','battleTacticBeastTrap'));
assert(matches('plans','battleTacticBeastTrap'));
assert(matches('plans','battleTacticFlaskHolster'));
assert(matches('plans','battleTacticVaultScroll'));
const literatureKeys = Object.keys(itemDefs).filter(key => /^mastery(?:Tablet|Scroll):/.test(key)).concat('techniqueScrollTier1', 'combatManualQuick', 'combatManualComboWhirl', 'battleTacticBeastTrap', 'battleTacticFlaskHolster', 'battleTacticVaultScroll'); // Captures all generated ranks/types plus both secondary literature classes.
const retiredKeys = literatureKeys.filter(key => key.startsWith('mastery') && !itemDefs[key].masteryUnlock); // Legacy literature stays in the Pack but does not teach a lesson.
const retiredEffects = [
  ['blunt', 'debuff_durationS_1_id_knockdown'],
  ['sharp', 'aff_shatteredStamina_0p4675'],
  ['sharp', 'aff_shatteredStamina_0p385'],
]; // Each retired identity keeps all five saved tablet/scroll pairs.
const expectedRetired = retiredEffects.flatMap(([type, id]) =>
  [1, 2, 3, 4, 5].flatMap(rank => ['Tablet', 'Scroll'].map(form => `mastery${form}:${type}:${rank}:${id}`)));
assert.deepEqual(retiredKeys.slice().sort(), expectedRetired.slice().sort());
for (const key of retiredKeys) {
  assert.equal(itemDefs[key].masteryUnlock, undefined);
  assert.ok(itemDefs[key].sellPrice > 0, 'retired literature remains sellable');
}
const expectedActive = []; // Canonical shared lessons and separately stored legacy item aliases.
for (const effect of masteryAPI.getEffectCatalog()) {
  const shared = effect.types.length === 2;
  for (let rank = 1; rank <= 5; rank++) for (const form of ['tablet', 'scroll']) {
    const types = shared ? ['shared', 'sharp', 'blunt'] : effect.types;
    for (const type of types) {
      const key = `mastery${form === 'tablet' ? 'Tablet' : 'Scroll'}:${type}:${rank}:${effect.id}`;
      expectedActive.push(key);
      assert.equal(itemDefs[key]?.masteryUnlock?.type, shared ? 'shared' : type, 'legacy books teach the same shared lesson');
    }
    if (shared) assert.equal(masteryAPI.itemKey('sharp', rank, effect.id, form), masteryAPI.itemKey('blunt', rank, effect.id, form));
  }
}
assert.deepEqual(literatureKeys.filter(key => itemDefs[key].masteryUnlock).sort(), expectedActive.sort());
for (const key of literatureKeys) {
  assert.equal(itemDefs[key].cat, key.startsWith('masteryTablet:') ? 'tablet' : 'scroll', `registered ${key} retains its actual scroll/tablet form`);
  assert(matches('plans', key), `Pack Plans & Scrolls includes ${key}`);
  assert(!matches('other', key), `learnable literature ${key} does not leak into Other`);
  assert(!matches('material', key), `learnable literature ${key} is not sorted as raw materials`);
}
// Exercise the actual owned-stack list used by Pack; matching individual keys alone
// does not catch a future regression in list filtering or catalog integration.
const ownedLiterature = Object.fromEntries(literatureKeys.map(key => [key, 1])); // Every generated lesson is owned, like a save containing many unsold drops.
ownedLiterature.log = 2; // Ordinary material control must remain outside Plans & Scrolls.
const stackBuilderSource = between(gameSource, '      function matchesPackCategory(cat, key) {', '      function getInventoryStackItems() {'); // Real game-owned filter and stack builder, not a reconstruction.
const getInventoryStackKeys = vm.runInNewContext(stackBuilderSource + '\ngetInventoryStackKeys', { ITEM_DEFS: itemDefs, inventory: ownedLiterature, inventoryItems: registeredItems.inventoryItems });
const planStackKeys = Array.from(getInventoryStackKeys('plans')); // Full Pack result for the user's Plans & Scrolls selection.
assert.deepEqual(planStackKeys.slice().sort(), literatureKeys.slice().sort(), 'Pack Plans & Scrolls lists every owned mastery tablet, scroll, technique scroll, and combat manual');
assert.equal(getInventoryStackKeys('material').includes('log'), true, 'ordinary material still appears under Materials');
assert.equal(getInventoryStackKeys('material').some(key => literatureKeys.includes(key)), false, 'learnable literature never leaks into Materials');
assert.equal(getInventoryStackKeys('other').some(key => literatureKeys.includes(key)), false, 'learnable literature never leaks into Other');

const archClassifierSource = archSource.slice(archSource.indexOf('  const CATEGORY_STYLES ='), archSource.indexOf('  function injectStyles() {')); // Includes the real classification helpers and their constants.
const archCategoryFor = vm.runInNewContext(archClassifierSource + '\ncategoryForDefinition');
for (const key of literatureKeys) {
  const expected = retiredKeys.includes(key) ? 'other' : 'technique'; // Only active, learnable literature belongs in Combat Lessons.
  assert.equal(archCategoryFor(key, itemDefs[key]), expected, `item arch categorizes ${key} as ${expected}`);
}

const itemArchJumpSource = between(archSource, '  function nextCategoryIndex(', '  function currentRuntimeOwnedKeys() {'); // Executes the real live-item category jump algorithm.
const jumpDefinitions = { // A rotated grouped inventory tests the wrap seam and both shortcut directions.
  seedA:{cat:'seed'}, seedB:{cat:'seed'}, cropA:{cat:'crop'}, cropB:{cat:'crop'}, fishA:{cat:'material',tags:['Fish']},
};
const nextItemCategory = vm.runInNewContext(archClassifierSource + '\n' + itemArchJumpSource + '\nitemDeps.ITEM_DEFS = jumpDefinitions; nextCategoryIndex', { jumpDefinitions }); // Reuses the production category resolver.
const rotatedStacks = ['seedB', 'cropA', 'cropB', 'fishA', 'seedA'].map(key => ({ key })); // Simulates preserve-active-index grouping rotation across the start/end boundary.
assert.equal(nextItemCategory(rotatedStacks, 0, 1), 1, 'next from the rotated seed tail enters Crops');
assert.equal(nextItemCategory(rotatedStacks, 0, -1), 3, 'previous from the rotated seed tail enters Fish');
assert.equal(nextItemCategory(rotatedStacks, 2, -1), 4, 'previous reaches the first Seeds entry across the cyclic seam');
assert.equal(nextItemCategory(rotatedStacks, 3, 1), 4, 'next wraps from Fish to the first Seeds entry');
assert.equal(nextItemCategory(rotatedStacks, 4, 1), 1, 'next skips the cyclic continuation of the same Seeds group');
assert.equal(nextItemCategory(rotatedStacks, 4, -1), 3, 'previous from Seeds reaches Fish');
assert.equal(nextItemCategory([{key:'cropA'},{key:'cropB'}], 0, 1), -1, 'single-category inventory is a no-op');
assert.equal(nextItemCategory(rotatedStacks, 99, 1), -1, 'out-of-date inventory indices are safely rejected');
assert.equal(nextItemCategory([], 0, 1), -1, 'empty inventory never selects an invalid item');
const archControls = fs.readFileSync('docs/js/action-arc-ui.js', 'utf8'); // Checks desktop/touch button prompts share one real category-jump API.
const controllerSelector = fs.readFileSync('docs/js/controller-selection-ui.js', 'utf8'); // Guards A/Y selector routing and the release-to-commit contract.
assert.match(archControls, /jumpItemCategory\(dir\).*_jumpItemCategory\(dir\)/, 'shared wheel exports category-level navigation');
assert.match(archControls, /item-category-mobile-arrow[\s\S]*@media \(pointer:coarse\)/, 'mobile shows stacked square arrows instead of desktop prompts');
assert.match(archControls, /document\.addEventListener\('pointerdown'[\s\S]*event\.pointerType !== 'mouse'/, 'desktop mouse buttons are captured only while browsing an item wheel');
assert.match(controllerSelector, /frame\.pressed\?\.has\?\.\('Button0'\)[\s\S]*frame\.pressed\?\.has\?\.\('Button3'\)/, 'A/Y use press edges rather than per-frame held repeats');
assert.match(controllerSelector, /!stepItemCategoryButtons\(frame\)[\s\S]*updateArch\(frame, pad, frame\.now\)/, 'category jumps integrate without replacing ordinary analog wheel movement');


const mapSource = between(navSource, '  const MENU_SUBTAB_PRIORITY_BY_PANE = Object.freeze({', '  const subtabsByGroup = new Map();'); // Preserves the real per-pane configuration.
const sorterSource = between(navSource, '  function prioritizeMenuSubtabs(group, sections) {', '  function prepareSubtabs(group, panel, selectedId = null, offset = 0) {'); // Uses the real LB/RB sequence sorter.
const prioritize = vm.runInNewContext(mapSource + '\n' + sorterSource + '\n prioritizeMenuSubtabs'); // Tests navigation without mounting a browser.
function ordered(paneId, ids) {
  const fakeOwner = { closest: () => ({ id: paneId }) }; // Models a group's owning pause-menu pane.
  return Array.from(prioritize(fakeOwner, ids.map(id => ({ id }))), section => section.id);
}
assert.deepEqual(ordered('mpFarm', ['farmSectionCustomize', 'farmSectionStorage', 'farmSectionLayout', 'farmSectionLivestock']), ['farmSectionLayout', 'farmSectionLivestock', 'farmSectionStorage', 'farmSectionCustomize']);
assert.deepEqual(ordered('mpTasks', ['tasksSectionWanted', 'tasksSectionRumors', 'tasksSectionQuestLog']), ['tasksSectionQuestLog', 'tasksSectionRumors', 'tasksSectionWanted']);
assert.deepEqual(ordered('mpSettings', ['settingsSection0', 'settingsSection7', 'settingsSectionAudio']), ['settingsSectionAudio', 'settingsSection7', 'settingsSection0']);
assert.deepEqual(ordered('unknown', ['first', 'second']), ['first', 'second'], 'Unconfigured/dynamic pane orders remain untouched');

const NAV_VISIBILITY_SHIM = 'function invalidateVisibility() {}\nfunction navClassAdd(node, name) { node.classList.add(name); }\nfunction navClassRemove(node, name) { node.classList.remove(name); }\n'; // Production helpers (visibility memo + class writers) that the sliced nav functions call.
const restoreSource = NAV_VISIBILITY_SHIM + between(navSource, '  function restoreSubtabs(group) {', '  function subtabMemoryKey(group, panel) {'); // Exercise real section cleanup when a pane closes.
const memorySource = between(navSource, '  function subtabMemoryKey(group, panel) {', '  function localSubtabs(panel) {'); // Real controller remembered-section selector and entry code.
const navigation = vm.runInNewContext(`
  const subtabsByGroup = new Map(); // Live group state is discarded on closing a menu.
  const lastSubtabByGroupKey = new Map(); // Pane-specific last visited section must survive that close.
  const SUBTAB_SELECTOR = '.menu-section';
  const isGroup = () => true;
  const isNavTarget = () => true;
  const groupTarget = () => null;
  const directTargets = group => group.children || []; // Child sections have no nested pages in the lightweight DOM fixture.
` + mapSource + '\n' + restoreSource + '\n' + memorySource + `
  ({ prepareSubtabs, prepareSubtabsWithMemory, restoreSubtabs, subtabsByGroup, lastSubtabByGroupKey })
`); // Mocks only DOM target discovery, not the implementation of section persistence.
function fakePane(id, sectionIds) {
  const css = () => ({ add(){}, remove(){} });
  const pane = { id, children:[], classList:css(), closest:() => pane };
  pane.children = sectionIds.map(id => ({ id, classList:css(), matches:()=>true, querySelectorAll:()=>[] }));
  return pane;
}
const firstFarm = fakePane('mpFarm', ['farmSectionLayout', 'farmSectionStorage', 'farmSectionLivestock']);
const settingsPane = fakePane('mpSettings', ['settingsSectionAudio', 'settingsSection7', 'settingsSection6']);
navigation.prepareSubtabs(firstFarm, firstFarm);
navigation.prepareSubtabsWithMemory(firstFarm, firstFarm, 'farmSectionStorage', 0, false); // Simulates deliberate bumper navigation.
navigation.prepareSubtabs(settingsPane, settingsPane);
navigation.restoreSubtabs(firstFarm); // Menu close must discard presentation state, not the remembered section.
const reopenedFarm = fakePane('mpFarm', ['farmSectionLayout', 'farmSectionStorage', 'farmSectionLivestock']);
navigation.prepareSubtabs(reopenedFarm, reopenedFarm);
assert.equal(navigation.subtabsByGroup.get(reopenedFarm)?.selected.id, 'farmSectionStorage', 'Farm returns to its own last section on reopen');
assert.equal(navigation.subtabsByGroup.get(settingsPane)?.selected.id, 'settingsSectionAudio', 'Settings keeps an independent section');
navigation.prepareSubtabsWithMemory(reopenedFarm, reopenedFarm, 'farmSectionLivestock', 0, false);
assert.equal(navigation.subtabsByGroup.get(reopenedFarm)?.selected.id, 'farmSectionLivestock', 'Explicit section jumps override memory');
assert.equal(navigation.lastSubtabByGroupKey.get('mpFarm')?.id, 'farmSectionLivestock', 'Explicit jumps become the next remembered section');


// Execute the actual controller page-turn handler with the Stable page active.
// The game's configured uiTabPrev/uiTabNext inputs both reach cycleTabs; no
// second gamepad polling/physical-button mapping should be added for Stable.
const stableCycleSource = between(navSource, '  function cycleTabs(delta) {', '  // ── on-screen button hint bar'); // Executes the production nav branch unchanged.
let activeStableRole = 'companion'; // Fake button click updates the selected role as the real Stable renderer does.
let stablePageClicks = 0; // Confirms configured controller input operates the same touch buttons.
let stablePageFocused = '';
let stableTabSelected = true;
let focusInsideStable = true; // Focus on the top menu tab bar must restore ordinary main-tab bumper behavior.
let focusOnStableRoleStrip = false; // Native role buttons keep the original role-switch behavior.
let stableAgeScope = null; // A real entered age group borrows bumpers only while inside its content.
const stableAgePages = [{ id: 'adult' }, { id: 'baby' }];
const stableAgeState = { sections: stableAgePages, selected: stableAgePages[0] };
const ageOwner = { id: 'stableList' };
const stableRoleButtons = ['companion', 'mount', 'shoulderPet'].map(role => ({
  dataset: { stableRole: role },
  getAttribute: key => key === 'aria-pressed' ? String(activeStableRole === role) : null,
  click() { activeStableRole = role; stablePageClicks++; },
}));
const stableTestPanel = {
  id: 'menuPanel',
  querySelector: selector => selector === '.mp-tab.active[data-mpanel="stable"]' && stableTabSelected ? {} : null,
  querySelectorAll: selector => selector === '#stableRoleTabs > .stable-role-tab' ? stableRoleButtons : [],
};
const stableControllerContext = vm.createContext({
  activePanel: () => stableTestPanel,
  currentTarget: { closest: selector => (selector === '#mpStable' && focusInsideStable) || (selector === '#stableRoleTabs' && focusOnStableRoleStrip) ? {} : null },
  panelOwnsAction: () => false,
  localSubtabs: () => stableAgeScope,
  subtabsByGroup: new Map([[ageOwner, stableAgeState]]),
  selectLocalSection: (owner, panel, index) => { assert.equal(owner, ageOwner); assert.equal(panel, stableTestPanel); stableAgeState.selected = stableAgePages[index]; },
  findTabGroup: () => null, // An absent menu-bar fallback means other pages must not turn Stable categories.
  clearGroups() {},
  setFocus: node => { stablePageFocused = node.dataset.stableRole; },
});
vm.runInContext(NAV_VISIBILITY_SHIM + stableCycleSource + '\nthis.cycleStablePage = cycleTabs', stableControllerContext);
stableControllerContext.cycleStablePage(1);
assert.equal(activeStableRole, 'mount', 'controller Next selects the Mounts page through its actual button');
assert.equal(stablePageFocused, 'mount', 'focus returns to the newly rendered role-page button');
stableControllerContext.cycleStablePage(-1);
assert.equal(activeStableRole, 'companion', 'controller Previous returns to Animal Companions');
stableControllerContext.cycleStablePage(-1);
assert.equal(activeStableRole, 'shoulderPet', 'category page turning wraps backward');
focusInsideStable = false;
stableControllerContext.cycleStablePage(1);
assert.equal(stablePageClicks, 3, 'top-level menu tab focus keeps its ordinary controller page-turn behavior');
stableTabSelected = false;
stableControllerContext.cycleStablePage(1);
assert.equal(stablePageClicks, 3, 'other main menu tabs do not borrow Stable role navigation');
stableTabSelected = true;
focusInsideStable = true;
stableAgeScope = { node: ageOwner };
stableControllerContext.cycleStablePage(1);
assert.equal(stableAgeState.selected.id, 'baby', 'inside a Stable age page, bumpers reach the baby page instead of switching role');
assert.equal(stablePageClicks, 3, 'age navigation never changes the animal role');
stableControllerContext.cycleStablePage(-1);
assert.equal(stableAgeState.selected.id, 'adult');
focusOnStableRoleStrip = true;
stableControllerContext.cycleStablePage(1);
assert.equal(activeStableRole, 'companion', 'role strip retains its configured role shortcut even when age pages exist');
assert.equal(stablePageClicks, 4);


// A selected Pack row borrows bumpers without dropping the entered Inventory pane.
// This fixture invokes the actual controller handler, not a copied navigation rule.
const mockPackButton = (id, active = false, hidden = false) => ({
  id, hidden, classList: { contains: name => name === 'active' && active }, matches: () => true,
});
const packBroadRow = { id:'invPackBroadTabs', children:[mockPackButton('all',true),mockPackButton('recent'),mockPackButton('equipment')] };
const packLeafRow = { id:'invPackFilterTabs', children:[mockPackButton('equipment',true),mockPackButton('hiddenFood',false,true),mockPackButton('weapon')] };
const singleLeafRow = { id:'invPackFilterTabs', children:[mockPackButton('recent',true),mockPackButton('hiddenFood',false,true)] };
let packRow = packBroadRow, packRoot = packBroadRow, packFocus = null;
let packClicks = [], packClears = 0, packPageTurns = 0;
const packScope = vm.createContext({
  activePanel: () => ({id:'menuPanel',querySelector:()=>null}),
  panelOwnsAction:()=>false, localSubtabs:()=>({node:'inventory'}),
  currentTarget:{closest:selector=>selector.includes('#invPackBroadTabs')?packRow:null},
  subtabsByGroup:new Map([['inventory',{sections:['pack','keys'],selected:'pack'}]]),
  selectLocalSection:()=>packPageTurns++, findTabGroup:()=>null,
  isNavTarget:()=>true, isVisible:()=>true, isDisabled:()=>false, NAV_SELECTOR:'button',
  clickOnScreen:button=>{packClicks.push(button.id);return true;},
  clearGroups:()=>packClears++, navigationRoot:()=>packRoot,
  projectSingleChild:group=>group, groupTarget:group=>group,
  setFocus:node=>{packFocus=node;},
});
vm.runInContext(NAV_VISIBILITY_SHIM+stableCycleSource+'\nthis.cyclePackRow = cycleTabs',packScope);
packScope.cyclePackRow(1);
assert.equal(packFocus.id,'recent','Bumper selection stays inside the entered broad row');
packRow=packLeafRow; packRoot=packLeafRow;
packScope.cyclePackRow(1);
assert.equal(packFocus.id,'weapon','Hidden subcategory is skipped');
packScope.cyclePackRow(-1);
assert.equal(packFocus.id,'weapon','Backward cycling skips the hidden subcategory as well');
packRow=singleLeafRow; packRoot=singleLeafRow;
packScope.cyclePackRow(1);
assert.deepEqual(packClicks,['recent','weapon','weapon'],'Single visible filter never rebuilds on a bumper press');
assert.equal(packClears,0,'Pack category cycling preserves entered parent navigation groups');
packRow=null;
packScope.cyclePackRow(1);
assert.equal(packPageTurns,1,'Outside filter rows, bumpers retain normal Inventory page behavior');


const categories = [...htmlSource.matchAll(/class="inv-cat(?: active)?" data-cat="([^"]+)"/g)].map(match => match[1]); // Matches the real Pack filter bar, not the shipping filters.
assert.equal(new Set(categories).size, 23, 'Original filters plus broad aggregates and weapon/trinket leaves remain available');
const broadCategories = [...htmlSource.matchAll(/data-pack-group="([^"]+)"/g)].map(match => match[1]); // DOM order drives controller navigation.
assert.deepEqual(broadCategories, ['all','recent','equipment','foodFarm','resources','misc'], 'Prominent broad filters are ordered and unique');
assert.equal(categories[0], 'all', 'All remains the default and first choice');
for (const category of ['food', 'fish', 'ore', 'reagent', 'livestock', 'tool', 'clothing', 'plans', 'dye', 'other']) {
  assert(categories.includes(category), `Pack filter ${category} is reachable`);
}
for (const sectionId of ['tasksSectionQuestLog', 'tasksSectionWanted', 'tasksSectionRumors', 'invGridArea']) {
  assert(htmlSource.includes(`id="${sectionId}"`), `Stable navigation target ${sectionId} exists`);
}
const mainTabs = [...htmlSource.matchAll(/class="mp-tab(?: active)?"\s+data-mpanel="([^"]+)"/g)].map(match => match[1]); // DOM order drives actual bumper navigation between main pages.
assert.deepEqual(mainTabs.slice(0, 12), ['inventory', 'loadout', 'progress', 'crafting', 'map', 'worldProgress', 'tasks', 'calendar', 'farm', 'stable', 'relationships', 'settings'], 'Main tabs keep Character, World, Home and System destinations together, with Town Progress between Map and Tasks');
assert.equal(new Set(mainTabs).size, mainTabs.length, 'No main tab is duplicated or lost');
assert(inventorySource.includes("activeCategory === 'clothing'"), 'Clothing tiles appear on their dedicated filter');
assert(inventorySource.includes('const searchQuery = window.InventorySearch?.query'), 'Clothing respects the Pack search field');


class ClothingButton {
  constructor(uid, label) {
    this.uid = uid; this.textContent = label; this.children = []; this.clicks = 0;
  }
  getAttribute(key) { return key === 'data-key' ? this.uid : null; }
  querySelector() { return null; }
  click() { this.clicks++; }
}
class ClothingTile {
  constructor() {
    this.dataset = {}; this.style = {}; this.className = '';
    this.classList = { add() {}, remove() {} };
    this.children = []; this.handlers = {};
  }
  setAttribute(key, value) { if (key === 'data-key') this.dataset.key = value; }
  appendChild(child) { this.children.push(child); }
  addEventListener(name, handler) { this.handlers[name] = handler; }
  click() { this.handlers.click(); }
  remove() { const index = clothingGrid.tiles.indexOf(this); if (index >= 0) clothingGrid.tiles.splice(index, 1); }
}
let sourceButtons = [new ClothingButton('jacket-1', 'Émbroidered Jacket')]; // First authoring pass, later replaced with a new DOM button with the same appearance.
let activeCategory = 'clothing'; // Simulates Pack tab/filter selection.
let clothingSearch = ''; // Simulates the shared normalized inventory search query.
const clothingSource = { querySelectorAll: () => sourceButtons }; // Mirrors the hidden live clothing renderer.
const clothingGrid = {
  dataset: {}, tiles: [],
  querySelectorAll(selector) { return selector === '.pack-clothing-tile' ? this.tiles : []; },
  querySelector() { return null; },
  appendChild(tile) {
    if (tile.isFragment) { for (const child of tile.children) this.appendChild(child); return; } // The Pack renderer commits all clothing clones at once.
    tile.parentNode = this; this.tiles.push(tile);
  },
};
const clothingDocument = {
  getElementById(id) { return id === 'invPackClothing' ? clothingSource : id === 'invGrid' ? clothingGrid : null; },
  querySelector() { return { dataset:{ cat:activeCategory } }; },
  querySelectorAll() { return []; },
  createElement() { return new ClothingTile(); },
  createDocumentFragment() { return { isFragment:true, children:[], appendChild(tile) { this.children.push(tile); } }; }, // Mirrors real DOM fragment insertion for the updated Pack renderer.
};
const clothingWindow = { InventorySearch:{
  get query() { return clothingSearch; },
  matches(key, def) { return (key + ' ' + def.label).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').includes(clothingSearch); },
} };
const clothingSourceCode = between(inventorySource, '  function syncPackClothingTiles() {', '  function decoratePackSlots() {'); // Exercises the real Pack clothing tile synchronization.
const syncClothingTiles = vm.runInNewContext(clothingSourceCode + '\n syncPackClothingTiles', { document:clothingDocument, window:clothingWindow });
syncClothingTiles();
assert.equal(clothingGrid.tiles.length, 1, 'Clothing appears even when the stack grid has no items');
const originalButton = sourceButtons[0]; // Captured only for verifying it is no longer used after a rebuild.
sourceButtons = [new ClothingButton('jacket-1', 'Émbroidered Jacket')]; // Identical visual fingerprint, new action owner.
syncClothingTiles();
clothingGrid.tiles[0].click();
assert.equal(sourceButtons[0].clicks, 1, 'Tile invokes the current clothing action after rerender');
assert.equal(originalButton.clicks, 0, 'Tile does not invoke stale clothing actions');
activeCategory = 'equipment';
syncClothingTiles();
assert.equal(clothingGrid.tiles[0].style.display, '', 'Equipment includes Pack clothing');
activeCategory = 'recent';
clothingWindow.PackRecent = { has: (kind, key) => kind === 'clothing' && key === 'jacket-1' };
syncClothingTiles();
assert.equal(clothingGrid.tiles[0].style.display, '', 'Recent includes the acquired garment');
clothingWindow.PackRecent.has = () => false;
syncClothingTiles();
assert.equal(clothingGrid.tiles[0].style.display, 'none', 'Recent excludes older garments');
activeCategory = 'other';
syncClothingTiles();
assert.equal(clothingGrid.tiles[0].style.display, 'none', 'Other does not show clothing');
activeCategory = 'clothing'; clothingSearch = 'embroidered';
syncClothingTiles();
assert.equal(clothingGrid.tiles[0].style.display, '', 'Clothing search uses accented-name normalization');
clothingSearch = 'not-present';
syncClothingTiles();
assert.equal(clothingGrid.tiles[0].style.display, 'none', 'Unmatched clothing search hides tile');
clothingSearch = ''; // Restore the default Pack view before checking stack projection.
sourceButtons = [new ClothingButton('jacket-1', 'Émbroidered Jacket ×3')];
sourceButtons[0].children.push({
  className: 'iib-count ipc-stack-count', textContent: '×3',
  cloneNode() { return { className: this.className, textContent: this.textContent }; },
});
syncClothingTiles();
assert.equal(clothingGrid.tiles.length, 1, 'three identical garments project as one visible Pack tile');
assert.equal(clothingGrid.tiles[0].children[0]?.textContent, '×3', 'stack count badge survives source-to-grid DOM cloning');
sourceButtons = [new ClothingButton('jacket-1', 'Émbroidered Jacket ×2')];
sourceButtons[0].children.push({
  className: 'iib-count ipc-stack-count', textContent: '×2',
  cloneNode() { return { className: this.className, textContent: this.textContent }; },
});
syncClothingTiles();
assert.equal(clothingGrid.tiles[0].children[0]?.textContent, '×2', 'selling one garment updates the projected grid badge');
clothingGrid.tiles[0].click();
assert.equal(sourceButtons[0].clicks, 1, 'the re-rendered stacked tile still forwards selection to its live action');
assert(gameSource.includes('const packClothingVisible'), 'Empty-state messaging handles searches containing only clothing');

console.log('Pack categories, live clothing actions/search, and frequency-first menu navigation passed');
