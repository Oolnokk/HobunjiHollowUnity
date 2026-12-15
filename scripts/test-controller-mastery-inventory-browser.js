'use strict';
// Real MutationObservers are essential: isolated DOM stubs missed this controller/icon feedback loop.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
let chromium;
try { ({ chromium } = require('playwright')); }
catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  console.log('skip: playwright not installed (browser-only test)');
  process.exit(0);
}
if (!process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH && !fs.existsSync(chromium.executablePath())) {
  console.log('skip: Chromium not installed (browser-only test)');
  process.exit(0);
}
const root = path.resolve(__dirname, '..');
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
    args: process.env.HOBUNJI_BROWSER_ARGS ? JSON.parse(process.env.HOBUNJI_BROWSER_ARGS) : ['--no-sandbox'],
  });
  try {
    const page = await browser.newPage();
    for (const glyphMode of ['fallback', 'native']) {
      await page.goto('about:blank');
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.setContent(`<div id="menuPanel" data-ctrl-panel class="open">
        <div id="mpInventory" class="mp-pane active">
          <div id="invGridArea" class="inv-grid-area" aria-label="Pack"><div id="invGrid"></div></div>
          <div id="invKeySection" class="inv-key-section"><button>Key item</button></div>
          <div id="invInfo" class="inv-info" data-ctrl-detail-panel>
            <div id="iiEmpty">Select an item</div><div id="iiDetail">
            <div id="iiIcon"></div><div id="iiName"></div><div id="iiPrice"></div>
            <div id="iiQuality"></div><div id="iiTags"></div><div id="iiDesc"></div><div id="iiActions"></div>
          </div></div>
        </div></div>`);
      await page.addStyleTag({ content: '.ctrl-nav-subtab-hidden{display:none!important}' });
      await page.evaluate(glyphMode => {
        // Model a device without the newer stone glyph, independently of CI's installed fonts.
        const fillText = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
          return fillText.call(this, text === '🪨' ? (glyphMode === 'fallback' ? '\u{10FFFF}' : 'O') : text, ...args);
        };
        window.__observerLoops = [];
        const Observer = MutationObserver;
        window.MutationObserver = class extends Observer {
          constructor(callback) {
            let calls = 0;
            let resetQueued = false;
            const origin = new Error().stack;
            super((records, observer) => {
              // Break a failing build's microtask starvation so the test can report the failure.
              if (++calls > 200) {
                window.__observerLoops.push(origin);
                observer.disconnect();
                return;
              }
              if (!resetQueued) {
                resetQueued = true;
                setTimeout(() => { calls = 0; resetQueued = false; }, 0);
              }
              callback(records, observer);
            });
          }
        };
        window.__clothingClicks = 0;
        window.EquipmentPanel = { init() {}, previewPackClothingItem(uid) { // Browser adapter verifies that focus calls preview, not clothing's click handler.
          window.__clothingPreviewUid = uid;
          delete document.getElementById('iiDetail').dataset.itemKey;
          document.getElementById('iiDetail').dataset.itemKind = 'clothing';
          document.getElementById('iiName').textContent = 'Traveler Coat';
        } };
        window.Combat = { deps: {} };
        window.InventoryStacks = { applyHeadIcon() {} };
        window.CookingSystem = { valueMultiplierForStars: () => 1 };
        window.ControllerInput = { PRIORITY: { menuNav: 10 }, subscribe(_id, callback) { window.__pollController = callback; }, normalizeStick: (x, y) => ({ x, y }) };
        window.InputBindings = { getCurrentBindings: () => ({ controller: { uiConfirm: 'Button0', uiCancel: 'Button1' } }) };
        let now = 0;
        window.__pressController = (action, heldFrames = 1) => {
          const code = action === 'confirm' ? 'Button0' : 'Button1';
          const frame = down => ({ now: now += 16, focused: true, pad: { axes: [0,0,0,0], buttons: [{ pressed: down }] }, isDown: binding => down && binding === code });
          window.__pollController(frame(false));
          for (let i = 0; i < heldFrames; i++) window.__pollController(frame(true));
          window.__pollController(frame(false));
        };
      }, glyphMode);
      for (const file of ['item-processing.js', 'inventory-held-override.js', 'generic-hud-icons.js', 'combat/combat-progression.js']) {
        await page.addScriptTag({ path: path.join(root, 'docs/js', file) });
      }
      const gameSource = fs.readFileSync(path.join(root, 'docs/game.js'), 'utf8');
      const first = gameSource.indexOf('function selectInventoryItem(key, skipGridUpdate, selectedStack = null)');
      const last = gameSource.indexOf('function disposeAvatarGroup(', first);
      assert(first >= 0 && last > first);
      await page.evaluate(selectionSource => {
        const items = { ITEM_DEFS: {}, inventoryItems: [], inventory: {} };
        window.CombatProgression.registerItems(items);
        const tablet = window.CombatProgression.itemKey('sharp', 1, 'stat_rangeMul_0p12');
        const scroll = window.CombatProgression.itemKey('sharp', 1, 'stat_rangeMul_0p12', 'scroll');
        items.ITEM_DEFS.apple = { label: 'Apple', icon: '🍎', cat: 'material', sellPrice: 1, tags: ['Fruit'], desc: 'A piece of fruit.' };
        for (const key of ['apple', tablet, scroll]) items.inventory[key] = 1;
        window.__items = items;
        window.__lessonKeys = [tablet, scroll];
        window.ItemProcessing.init({ ITEM_DEFS: items.ITEM_DEFS, getInventoryItems: () => items.inventoryItems, PROCESSING_METHODS: [] });
        window.EquipmentPanel.init(items);
        // Execute the actual Pack renderer; only unrelated artwork/save/gameplay adapters are stubbed.
        const select = new Function('deps', `
          let invSelectedKey = null, invSelectedStack = null, activeItemIndex = 0, heldMode = 'tool';
          const inventory = deps.inventory, ITEM_DEFS = deps.ITEM_DEFS, TOOL_ITEM_DEFS = {}, gearInventory = {tools:{}}, equipmentSlots = {};
          const LIVESTOCK_ITEM_KINDS = {}, QUALITY_DESCRIPTORS = {}, MYSTERY_DYE_POOL_BY_ITEM_KEY = {};
          const clampInventoryStack = () => {}, starGlyphs = () => '', qualityDisplayForItem = () => '';
          const itemDescriptionWithFlavor = (key, def) => def.desc, itemIconForKey = key => ITEM_DEFS[key].icon;
          const applyItemSpriteIcon = () => {}, getManualHeldItem = () => null, setManualHeldItem = () => {};
          const getInventoryStackItems = () => [], showToast = () => {}, saveMemberWorldData = () => {};
          const refreshActionBar = () => {}, closeMenu = () => {}, spGoldAmount = null;
          ${selectionSource}
          return selectInventoryItem;
        `)(items);
        for (const key of ['apple', tablet, scroll]) {
          const tile = document.createElement('button');
          tile.className = 'inv-item-box';
          tile.dataset.key = key;
          tile.dataset.stackId = key + '|plain|0';
          tile.dataset.ctrlDetail = 'invInfo';
          tile.textContent = items.ITEM_DEFS[key].label;
          const stack = { key, count: items.inventory[key], stackId: tile.dataset.stackId }; // Captured exact stack identity is used by click and passive focus.
          tile.onclick = () => select(key, false, stack);
          tile.addEventListener('hobunji-controller-focus', () => select(key, true, stack));
          document.getElementById('invGrid').appendChild(tile);
        }
      }, gameSource.slice(first, last));
      await page.addScriptTag({ path: path.join(root, 'docs/js/controller-menu-dismissal.js') }); // Match the shipped controller dependency order.
      await page.addScriptTag({ path: path.join(root, 'docs/js/controller-ui-nav.js') });
      await page.addScriptTag({ path: path.join(root, 'docs/js/inventory-ui.js') });
      await page.evaluate(() => window.InventoryUI.init({ isDevMode: () => false }));
      await page.evaluate(() => window.dispatchEvent(new Event('gamepadconnected')));
      // Pad navigation changes the detail before Confirm and never enters the action group.
      const previews = await page.evaluate(() => {
        window.ControllerUI.showSection('mpInventory', 'invGridArea');
        const startingGroup = window.ControllerUI.debugState().groupId; // This controller nests Pack beneath the Inventory group.
        const snapshots = [];
        for (const tile of document.querySelectorAll('#invGrid .inv-item-box[data-key]')) {
          tile.dispatchEvent(new CustomEvent('hobunji-controller-focus', { bubbles: true })); // Exercises every stack without an activation click.
          snapshots.push({
            key: tile.dataset.key,
            name: document.getElementById('iiName').textContent,
            selected: tile.classList.contains('selected'),
            selectedIdentity: document.querySelector('#invGrid .inv-item-box.selected')?.dataset?.key || null,
            group: window.ControllerUI.debugState().groupId,
            count: window.__items.inventory[tile.dataset.key],
            debugKey: window.InventoryUI.debugSnapshot().lastControllerPackPreview?.key,
            kind: document.getElementById('iiDetail').dataset.itemKind,
          });
        }
        window.ControllerUI.showSection('mpInventory', 'invGridArea');
        const focused = window.ControllerUI.focusedElement();
        return { snapshots, startingGroup, focusedKey: focused?.dataset.key, focusedName: document.getElementById('iiName').textContent };
      });
      assert.equal(previews.snapshots.length, 3);
      for (const preview of previews.snapshots) {
        assert.ok(preview.name.endsWith(' ×1'), 'every hovered item renders its own stack detail');
        if (preview.key === 'apple') assert.equal(preview.name, 'Apple ×1');
        else assert.notEqual(preview.name, 'Apple ×1');
        assert.equal(preview.selected, false, 'controller highlight must not select an item');
        assert.equal(preview.selectedIdentity, null, 'no implicit selection is created by controller navigation');
        assert.equal(preview.group, previews.startingGroup, 'preview must not change the active controller navigation group');
        assert.equal(preview.count, 1, 'highlight must not consume or use an item');
        assert.equal(preview.debugKey, preview.key);
        assert.equal(preview.kind, 'pack', 'ordinary items are marked separately from clothing');
      }
      if (previews.focusedKey) assert.equal(previews.focusedName, previews.snapshots.find(row => row.key === previews.focusedKey).name);

      const selectedWhilePreviewing = await page.evaluate(() => { // A previously confirmed selection survives a new highlight.
        const apple = document.querySelector('#invGrid .inv-item-box[data-key="apple"]');
        apple.click();
        const tablet = Array.from(document.querySelectorAll('#invGrid .inv-item-box[data-key]')).find(tile => tile.dataset.key !== 'apple');
        tablet.dispatchEvent(new CustomEvent('hobunji-controller-focus', { bubbles: true }));
        return { selected: document.querySelector('#invGrid .inv-item-box.selected')?.dataset.key, previewKey: document.getElementById('iiDetail').dataset.itemKey, name: document.getElementById('iiName').textContent };
      });
      assert.equal(selectedWhilePreviewing.selected, 'apple', 'controller focus must preserve the last explicitly selected item');
      assert.ok(selectedWhilePreviewing.previewKey && selectedWhilePreviewing.previewKey !== 'apple', 'direct-use binds to the item currently shown in details');
      assert.notEqual(selectedWhilePreviewing.name, 'Apple ×1', 'the details follow preview rather than the last selection');

      const clothingPreview = await page.evaluate(() => {
        const source = document.createElement('div'); // Mirrors the hidden Pack clothing source that InventoryUI clones into the grid.
        source.id = 'invPackClothing';
        const coat = document.createElement('button');
        coat.className = 'inv-pcloth-item';
        coat.dataset.key = 'coat-preview';
        coat.textContent = 'Traveler Coat';
        coat.addEventListener('click', () => { window.__clothingClicks++; document.getElementById('iiName').textContent = 'Traveler Coat'; });
        source.appendChild(coat);
        document.getElementById('mpInventory').appendChild(source);
        window.InventoryUI.decorate();
        const tile = document.querySelector('#invGrid .pack-clothing-tile');
        tile.dispatchEvent(new CustomEvent('hobunji-controller-focus', { bubbles: true }));
        return {
          name: document.getElementById('iiName').textContent,
          selected: tile.classList.contains('selected'),
          preview: window.InventoryUI.debugSnapshot().lastControllerPackPreview,
          group: window.ControllerUI.debugState().groupId,
          oldSelection: document.querySelector('#invGrid .inv-item-box.selected')?.dataset.key,
          clicks: window.__clothingClicks,
          uid: window.__clothingPreviewUid,
        };
      });
      assert.equal(clothingPreview.name, 'Traveler Coat', 'clothing clones must preview through the same source as clicking');
      assert.equal(clothingPreview.selected, false, 'focus does not actively select clothing');
      assert.equal(clothingPreview.oldSelection, 'apple', 'clothing preview preserves the explicit Pack selection');
      assert.equal(clothingPreview.clicks, 0, 'clothing preview must not synthesize a click');
      assert.equal(clothingPreview.uid, 'coat-preview');
      assert.equal(clothingPreview.preview.key, 'coat-preview');
      assert.equal(clothingPreview.preview.clothing, true);
      assert.equal(await page.evaluate(() => document.getElementById('iiDetail').dataset.itemKind), 'clothing');
      assert.equal(clothingPreview.group, previews.startingGroup, 'clothing preview also remains in the same navigation group');
      // Even a garment named like a usable scroll must not inherit its Read button.
      await page.evaluate(() => {
        document.getElementById('iiName').textContent = window.__items.ITEM_DEFS[window.__lessonKeys[0]].label + ' ×1';
        document.getElementById('iiDetail').dataset.itemKind = 'clothing';
      });
      await page.waitForTimeout(75);
      assert.equal(await page.evaluate(() => !!document.getElementById('inventoryDirectUseBtn')), false,
        'clothing with the same label as a tablet must not gain its direct-use action');
      const directionalPreview = await page.evaluate(() => {
        window.ControllerUI.showSection('mpInventory', 'invGridArea');
        window.ControllerUI.press('right'); // Real directional navigation must emit the focus preview without Confirm.
        return {
          key: window.ControllerUI.focusedElement()?.dataset?.key,
          name: document.getElementById('iiName').textContent,
          group: window.ControllerUI.debugState().groupId,
        };
      });
      if (directionalPreview.key) {
        assert.equal(directionalPreview.group, previews.startingGroup, 'directional focus never enters the item action group');
        assert.equal(directionalPreview.name, directionalPreview.key === 'coat-preview' ? 'Traveler Coat' :
          previews.snapshots.find(row => row.key === directionalPreview.key)?.name, 'directional focus previews the item without Confirm');
      }

      const keys = await page.evaluate(() => window.__lessonKeys);
      for (const key of [keys[1], 'apple', ...keys, 'apple', ...keys]) {
        await page.evaluate(key => {
          window.ControllerUI.showSection('mpInventory', 'invGridArea');
          Array.from(document.querySelectorAll('#invGrid [data-key]')).find(tile => tile.dataset.key === key).focus();
          window.__pressController('confirm', 3);
        }, key);
        // A timer must run after the observers settle; the old build hits the guard first.
        await page.waitForTimeout(75);
        const result = await page.evaluate(() => ({
          loops: window.__observerLoops,
          group: window.ControllerUI.debugState().groupId,
          name: document.getElementById('iiName').textContent,
          actionKey: document.getElementById('inventoryDirectUseBtn')?.dataset.itemKey,
          iconKind: document.querySelector('#inventoryDirectUseBtn [data-generic-hud-icon]')?.dataset.genericHudIcon,
        }));
        assert.deepEqual(result.loops, [], 'controller detail selection must settle without an observer feedback loop');
        assert.equal(result.group, 'invInfo');
        assert.ok(result.name.endsWith(' ×1'));
        if (key !== 'apple') assert.equal(result.actionKey, key);
        if (key === keys[0]) assert.equal(result.iconKind, glyphMode === 'fallback' ? 'item' : 'item-native', 'the test must exercise the intended platform glyph path');
        await page.evaluate(() => window.__pressController('cancel'));
        assert.equal(await page.evaluate(() => window.ControllerUI.focusedElement()?.dataset.key), key, 'Back returns to the selected stack');
      }
      // Read the scroll through the controller and verify its identity/consumption.
      await page.evaluate(() => {
        document.getElementById('inventoryDirectUseBtn').focus();
        window.__pressController('confirm', 3);
      });
      assert.equal(await page.evaluate(key => window.__items.inventory[key], keys[1]), 0);
      assert.equal(await page.evaluate(key => window.__items.inventory[key], keys[0]), 1);
      await page.evaluate(key => {
        window.ControllerUI.showSection('mpInventory', 'invGridArea');
        Array.from(document.querySelectorAll('#invGrid [data-key]')).find(tile => tile.dataset.key === key).focus();
        window.__pressController('confirm');
      }, keys[0]);
      await page.waitForTimeout(75);
      assert.equal(await page.locator('#inventoryDirectUseBtn').isDisabled(), true, 'a duplicate lesson disables Read after learning its effect');
      assert.match(await page.locator('#inventoryDirectUseBtn').innerText(), /Already learned/);
      assert.equal(await page.evaluate(key => window.__items.inventory[key], keys[0]), 1);
      assert.deepEqual(await page.evaluate(() => window.__observerLoops), []);
      // Inventory readability should update a changed Pack detail without rescanning unrelated menu pages.
      const readabilityBefore = await page.evaluate(() => window.InventoryUI.debugSnapshot().menuReadability.fullPasses);
      await page.evaluate(() => {
        const tinyLabel = document.createElement('span'); // The in-browser scan must raise a newly injected 8px text label to the menu floor.
        tinyLabel.id = 'inventoryPerformanceTinyLabel';
        tinyLabel.textContent = 'Tiny inventory label';
        tinyLabel.style.fontSize = '8px';
        document.getElementById('invGridArea').appendChild(tinyLabel);
      });
      await page.waitForTimeout(100);
      const readabilityAfter = await page.evaluate(() => ({
        fullPasses: window.InventoryUI.debugSnapshot().menuReadability.fullPasses,
        fontPx: parseFloat(getComputedStyle(document.getElementById('inventoryPerformanceTinyLabel')).fontSize),
      }));
      assert.equal(readabilityAfter.fullPasses, readabilityBefore, 'single Pack subtree mutation does not request a full-menu readability scan');
      assert(readabilityAfter.fontPx >= 11, 'scoped readability still applies the 11px menu font floor');
      // Real mode clicks, not a direct call to decorate(), must trigger lazy Gear layout building.
      await page.evaluate(() => {
        const pane = document.getElementById('mpInventory'); // Existing observer and click bridge own this fixture.
        const section = document.createElement('div'); // Gear rows mimic the section emitted by EquipmentPanel.
        section.id = 'invEquipSection';
        for (const heading of ['Tool Slots', 'Owned Tools', 'Clothing', 'Owned Clothing']) {
          const label = document.createElement('div');
          label.className = 'inv-equip-label';
          label.textContent = heading;
          const row = document.createElement('div');
          row.className = 'inv-equip-row';
          section.append(label, row);
        }
        pane.appendChild(section);
        const gearButton = document.createElement('button');
        gearButton.id = 'invTabGear';
        gearButton.textContent = 'Gear';
        gearButton.addEventListener('click', () => pane.classList.add('inv-mode-gear'));
        pane.appendChild(gearButton);
        gearButton.click();
      });
      await page.waitForTimeout(125);
      assert.equal(await page.evaluate(() => !!document.querySelector('#invEquipSection > .gear-loadout-grid')), true,
        'mode click automatically builds the Gear loadout when it first becomes visible');
      assert.deepEqual(await page.evaluate(() => window.__observerLoops), [],
        'lazy Gear decoration never starts an inventory mutation feedback loop');
      // Use the actual equipment owner, rather than the legacy clothing-clone adapter,
      // to exercise the two disclosure levels with semantic controller A/B actions.
      await page.addScriptTag({ path: path.join(root, 'docs/js/equipment-panel.js') });
      const nested = await page.evaluate(() => {
        const pane = document.getElementById('mpInventory');
        pane.classList.remove('inv-mode-gear');
        const grid = document.getElementById('invGrid');
        grid.replaceChildren();
        grid.style.cssText = '--inv-col:12px;--inv-row:12px;--inv-gap:4px;--inv-pad:4px;display:grid;grid-template-columns:repeat(7,minmax(40px,1fr));gap:4px;width:490px;';
        const articles = [
          { uid:'plain-1', label:'Test Coat', baseLabel:'Test Coat', cosmeticId:'test-coat', slot:'overwear' },
          { uid:'plain-2', label:'Test Coat', baseLabel:'Test Coat', cosmeticId:'test-coat', slot:'overwear' },
          { uid:'woven-1', label:'Test Coat', baseLabel:'Test Coat', cosmeticId:'test-coat', slot:'overwear', weaving:{pattern:{motifDataUrl:'data:test'}} },
          { uid:'hood-1', label:'Test Hood', baseLabel:'Test Hood', cosmeticId:'test-hood', slot:'hood' },
        ];
        window.EquipmentPanel.__test.setCrownTestDeps({getPackClothing:()=>articles,clearInvSelection(){},clearInventoryDetail(){}});
        window.EquipmentPanel.previewPackClothingItem = () => {}; // This fixture exercises focus scope, not the detail transaction.
        window.InventoryUI.refreshPackClothing();
        const [coat,hood] = grid.querySelectorAll(':scope > .clothing-nest-pack');
        const isOpen = node => node.querySelector(':scope > [data-ctrl-group-open]').getAttribute('aria-expanded') === 'true';
        const focus = node => { node.tabIndex = 0; node.focus(); };
        window.ControllerUI.showSection('mpInventory','invGridArea');
        focus(coat);
        window.ControllerUI.press('confirm');
        const openedParent = isOpen(coat);
        const plain = coat.querySelector('.clothing-nest-body > .clothing-nest');
        if (!plain) return {openedParent, missingPlain:true,debug:window.ControllerUI.debugState()};
        focus(plain);
        window.ControllerUI.press('confirm');
        const openedChild = isOpen(plain);
        window.ControllerUI.press('cancel');
        const backToParent = isOpen(coat) && !isOpen(plain) && window.ControllerUI.focusedElement() === plain;
        window.ControllerUI.press('cancel');
        const backToGrid = !isOpen(coat) && window.ControllerUI.focusedElement() === coat;
        focus(hood);
        window.ControllerUI.press('confirm');
        const unrelatedOnly = isOpen(hood) && !isOpen(coat);
        window.ControllerUI.showSection('mpInventory','invGridArea');
        return {openedParent,openedChild,backToParent,backToGrid,unrelatedOnly,sectionClosed:!isOpen(hood),articleCount:articles.length};
      });
      assert.deepEqual(nested,{openedParent:true,openedChild:true,backToParent:true,backToGrid:true,unrelatedOnly:true,sectionClosed:true,articleCount:4}, 'A opens and B collapses exactly one real clothing nest; section changes leave none open');
      assert.deepEqual(errors, []);
    }
    // Exercise the shipped Gear owner and trinket actions with real Chromium scroll
    // ranges, actual MutationObservers, and the two-stage inventory decoration.
    const gearPage = await browser.newPage({ viewport: { width: 900, height: 500 } });
    const gearErrors = []; // Report asynchronous renderer failures as test failures.
    gearPage.on('pageerror', error => gearErrors.push(error.message));
    await gearPage.setContent(`<div id="menuPanel" class="open" data-ctrl-panel>
      <div id="mpInventory" class="mp-pane active inv-mode-gear" style="position:relative;width:820px;height:240px;--inv-col:16px;--inv-row:18px;--inv-gap:4px;--inv-pad:4px;--inv-radius:4px;--inv-font-xs:11px">
        <div id="invEquipSection" class="inv-equip-section"></div>
      </div>
    </div>`);
    for (const file of ['equipment-panel.js', 'trinket-system.js', 'inventory-ui.js', 'inventory-gear-compact-effects.js', 'controller-menu-dismissal.js', 'controller-ui-nav.js']) {
      await gearPage.addScriptTag({ path: path.join(root, 'docs/js', file) });
    }
    // Constrain the fixture's scrollers without replacing any production render code.
    await gearPage.addStyleTag({ content: `
      #menuPanel #mpInventory.inv-mode-gear #invEquipSection {position:relative!important;top:0!important;left:0!important;bottom:auto!important;width:700px!important;height:180px!important;grid-template-columns:230px 460px!important;}
      #menuPanel #mpInventory #invEquipSection > .gear-summary-panel,
      #menuPanel #mpInventory #invEquipSection > .gear-middle-inventory {height:180px!important;box-sizing:border-box;overflow-y:auto!important;}
      .ctrl-nav-subtab-hidden{display:none!important}
    ` });
    await gearPage.evaluate(() => {
      const defs = Object.values(window.TrinketSystem.DEFINITIONS); // Distinct definitions generate a realistically long trinket list.
      const gear = { tools: {}, clothing: {}, clothingItems: [], starterPantsGranted: true,
        trinkets: defs.flatMap(def => [0, 1].map(i => ({ uid: def.id + '-' + i, id: def.id }))), equippedTrinkets: [] };
      window.__scrollTestGear = gear;
      window.TrinketSystem._setFallbackGear(gear);
      window.WhistleEquip = { build() {} };
      window.EquipmentPanel.__test.setCrownTestDeps({
        getGearInventory: () => gear, getActiveTool: () => 'weapon', equipmentSlots: {},
        TOOL_ITEM_DEFS: {}, saveGearInventory() {}, getPackClothing: () => [],
      });
      window.InventoryUI.init({ isDevMode: () => false });
      window.EquipmentPanel.buildEquipmentSlots();
    });
    await gearPage.waitForFunction(() => {
      const owned = document.querySelector('.gear-middle-inventory');
      const summary = document.querySelector('.gear-summary-panel');
      return owned && summary && owned.scrollHeight > owned.clientHeight + 200 && summary.scrollHeight > summary.clientHeight;
    });
    const beforeEquip = await gearPage.evaluate(() => {
      const owned = document.querySelector('.gear-middle-inventory');
      const summary = document.querySelector('.gear-summary-panel');
      const buttons = [...owned.querySelectorAll('.trinket-inventory-row button:not(:disabled)')];
      const button = buttons[Math.floor(buttons.length / 2)]; // Choose a middle available stack, not the first item.
      owned.scrollTop += button.getBoundingClientRect().top - owned.getBoundingClientRect().top - 40;
      summary.scrollTop = 65;
      const before = { owned: owned.scrollTop, summary: summary.scrollTop };
      button.focus({ preventScroll: true });
      window.__oldOwned = owned;
      button.click(); // Actual trinket Equip handler -> EquipmentPanel -> deferred compact layout.
      return before;
    });
    assert(beforeEquip.owned > 100 && beforeEquip.summary > 0, 'fixture starts with both real Gear rails scrolled');
    await gearPage.waitForFunction(before => {
      const owned = document.querySelector('.gear-middle-inventory');
      const summary = document.querySelector('.gear-summary-panel');
      return owned && summary && owned !== window.__oldOwned &&
        Math.abs(owned.scrollTop - before.owned) <= 1 && Math.abs(summary.scrollTop - before.summary) <= 1;
    }, beforeEquip);
    assert.equal(await gearPage.evaluate(() => window.__scrollTestGear.equippedTrinkets.length), 1);
    const beforeUnequip = await gearPage.evaluate(() => {
      const owned = document.querySelector('.gear-middle-inventory');
      const summary = document.querySelector('.gear-summary-panel');
      const button = owned.querySelector('.trinket-inventory-row.active-slot button');
      owned.scrollTop += button.getBoundingClientRect().top - owned.getBoundingClientRect().top - 10;
      const before = { owned: owned.scrollTop, summary: summary.scrollTop };
      button.focus({ preventScroll: true });
      window.__oldOwned = owned;
      button.click();
      window.EquipmentPanel.buildEquipmentSlots(); // Second rebuild before the first deferred layout completes.
      return before;
    });
    await gearPage.waitForFunction(before => {
      const owned = document.querySelector('.gear-middle-inventory');
      const summary = document.querySelector('.gear-summary-panel');
      return owned && summary && owned !== window.__oldOwned &&
        Math.abs(owned.scrollTop - Math.min(before.owned, owned.scrollHeight - owned.clientHeight)) <= 1 &&
        Math.abs(summary.scrollTop - before.summary) <= 1;
    }, beforeUnequip);
    assert.equal(await gearPage.evaluate(() => window.__scrollTestGear.equippedTrinkets.length), 0);
    const manualTop = await gearPage.evaluate(() => {
      const owned = document.querySelector('.gear-middle-inventory');
      owned.scrollTop = 160;
      return owned.scrollTop;
    });
    await gearPage.waitForTimeout(100);
    assert.equal(await gearPage.evaluate(() => document.querySelector('.gear-middle-inventory').scrollTop), manualTop,
      'subsequent presentation passes cannot undo deliberate scrolling');
    assert.deepEqual(gearErrors, []);
    await gearPage.close();
    console.log('controller mastery inventory browser tests passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
