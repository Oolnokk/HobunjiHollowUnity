#!/usr/bin/env node
'use strict';
// Measures the shipped Foundry builder inside the real menu CSS, not a DOM mock.
const assert = require('node:assert/strict'); // Geometry, tap, keyboard, and forge assertions.
const fs = require('node:fs'); // Checks browser availability alongside the shipped assets.
const path = require('node:path'); // Resolves CSS and module files from the checkout.
let chromium; // Playwright is installed by the regression workflow's browser phase.
try { ({ chromium } = require('playwright')); }
catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  console.log('skip: Playwright is not installed (browser-only test)'); process.exit(0);
}
if (!process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH && !fs.existsSync(chromium.executablePath())) {
  console.log('skip: Chromium is not installed (browser-only test)'); process.exit(0);
}
const root = path.resolve(__dirname, '..'); // Existing checkout, never deployed or cached website.
const itemKey = 'modular:shaft:head:copper'; // Example combined recipe generated through the real Foundry UI.
const longName = 'Extralongnonbreakingprefix'.repeat(6) + ' Hammer of the Great Long-Shafted Forgemasters'; // Stresses narrow text wrapping.
const sizes = [
  { width: 320, height: 568, row: 10, col: 10 }, // Worst-case letterboxed mobile portrait, very short game menu.
  { width: 412, height: 850, row: 13, col: 12.875 }, // Typical portrait touchscreen game grid.
  { width: 736, height: 414, row: 23, col: 23 }, // Landscape game grid.
  { width: 1920, height: 1080, row: 60, col: 60 }, // Desktop game grid.
];
function markup(size) {
  const html = fs.readFileSync(path.join(root, 'docs/index.html'), 'utf8'); // Use the actual shipped panel, not a pre-preview facsimile.
  const start = html.indexOf('<div class="mp-pane" id="mpMetalCraftShop">');
  const end = html.indexOf('<!-- /mpMetalCraftShop -->', start);
  assert(start >= 0 && end > start, 'production smith markup exists');
  const pane = html.slice(start,end).replace('class="mp-pane"', 'class="mp-pane active"');
  return '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>' +
    '<div id="menuPanel" class="open" style="--ox:0px;--oy:0px;--row:' + size.row + 'px;--col:' + size.col +
    'px;--glass-2:#181b1e;--border:#666;--border-bright:#888;--text:#eee;--muted:#bbb;--accent:#eed455">' +
    '<div class="mp-header"><div class="mp-tabs">Smithing</div></div><div class="mp-body">' + pane +
    '</div></div></body></html>';
}
(async () => {
  const browser = await chromium.launch({ // Test the same Chromium as the shipped game browser suite.
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ['--no-sandbox'],
  });
  try {
    for (const size of sizes) {
      const context = await browser.newContext({ viewport: { width: size.width, height: size.height },
        hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
      try {
        const page = await context.newPage(); // Real CSS layout and DOM; mock only unrelated gameplay/save adapters.
        const errors = []; // Browser errors are surfaced in the test, including mobile-only issues.
        page.on('pageerror', error => errors.push(error.stack || error.message));
        await page.setContent(markup(size));
        await page.addStyleTag({ path: path.join(root, 'docs/style.css') });
        await page.addStyleTag({ path: path.join(root, 'docs/gameplay-ui-theme.css') });
        await page.evaluate(({ itemKey, longName }) => {
          window.__gear = { tools: {} }; // The click must write to this real gear inventory object.
          window.__inventory = { gold: 200, bar_copper: 12, pineLog: 12 }; // All material costs are affordable.
          window.__toasts = []; // Captures the actual success/failed-forge notification.
          window.__forgedKey = itemKey; // The recipe the tap must forge and register at rank 1.
          const definition = { label: longName, dmgType: 'blunt', animStyle: 'sweep',
            slots: ['weapon'] }; // Long name stresses wrapping; full flail composition is covered by the separate preview regression.
          const cost = { gold: 40, bars: 5, wood: 5 }; // Stable test resource fixture.
          window.TownMine = { improvementStatus: () => ({ built: true }), hasImprovement: () => true };
          window.ModularWeapons = {
            unlockedParts: () => ({ shafts: ['shaft'], heads: ['head'] }),
            getConfig: () => ({ shafts: { shaft: { label: 'Long Wrapped Handle', sourceShape: 'shaft' } },
              heads: { head: { label: 'Complicated Composite Mace Head' } }, craftCost: cost }),
            isDisallowed: () => false, itemKey: () => itemKey, weaponDamageType: () => 'blunt',
            diagnostics: () => ({ hugeValue: 'unbrokenDiagnosticText'.repeat(220) }),
            settings: () => ({ normal: true }),
          };
          window.ToolMetalRecolor = { getRecoloredCanvas: async (sprite, options) => {
            const canvas = document.createElement('canvas'); canvas.width = 40; canvas.height = 100;
            const ctx = canvas.getContext('2d'); ctx.fillStyle = options?.authoredPattern ? '#67bca0' : '#b87333';
            ctx.fillRect(0,0,40,100); return canvas; // Real bitmap and crop/render pipeline, no network assets.
          } };
          window.HobunjiHandToolGrips = { weaponHandModeForTool: () => 'two-hand' };
          window.__foundryDeps = {
            inventory: window.__inventory, getGearInventory: () => window.__gear,
            TOOL_ITEM_DEFS: { [itemKey]: definition }, UNLOCKED_TOOL_SHAPES: ['shaft', 'head'],
            VERDIGRIS_METAL_KEYS: ['copper'], METAL_DEFS: { copper: { tier: 1, label: 'Copper', hex: '#b87333' } },
            metalBarItemKey: metal => 'bar_' + metal, clampInventoryStack() {}, saveGearInventory() {},
            setToolReinforcement(item, rank) { if (rank !== 0 || item !== window.__forgedKey) throw Error('New Foundry weapons must start unreforged (rank 1)'); }, // Real (itemKey, rank) save adapter is otherwise outside the isolated browser fixture.
            buildInventoryGrid() {}, buildEquipmentSlots() {}, saveMemberWorldData() {},
            showToast: (message, ok) => window.__toasts.push({ message, ok }),
            rerender() { // Production smith UI clears this exact list before refreshing, so selectors rebuild too.
              const list = document.querySelector('#metalCraftShopList');
              window.SmithyItemPreview.begin();
              list.replaceChildren();
              window.FoundryShop.render(list);
              window.SmithyItemPreview.finish();
            },
          };
        }, { itemKey, longName });
        await page.addScriptTag({ path: path.join(root, 'docs/js/metal-reinforcement.js') }); // Match real gameplay load order and use real tier-aware bar costs.
        await page.addScriptTag({ path: path.join(root, 'docs/js/smithy-menu-ui.js') });
        await page.addScriptTag({ path: path.join(root, 'docs/js/foundry-shop.js') });
        await page.addScriptTag({ path: path.join(root, 'docs/js/smithy-item-preview.js') });
        await page.addScriptTag({ path: path.join(root, 'docs/js/pattern-authoring.js') });
        await page.evaluate(() => {
          window.FoundryShop.init(window.__foundryDeps);
          window.__foundryDeps.rerender();
        });
        const button = page.locator('#mpMetalCraftShop .foundry-forge-button');
        assert.equal(await button.count(), 1, 'A Forge action must exist in the actual rendered Foundry menu');
        assert.equal(await button.isEnabled(), true, 'Affordable custom weapon must be craftable');
        await page.locator('#smithyPreviewImage').waitFor({state:'visible'});
        await page.locator('#smithyPreviewImage').evaluate(img => img.decode());
        const before = await page.evaluate(() => {
          const pane = document.querySelector('#mpMetalCraftShop');
          const section = pane.querySelector('.foundry-section');
          const button = pane.querySelector('.foundry-forge-button');
          const image = pane.querySelector('#smithyPreviewImage');
          const controls = pane.querySelector('#smithyShopControls');
          const preview = pane.querySelector('#smithyItemPreview');
          const caption = preview.querySelector('.loadout-preview-title');
          const status = preview.querySelector('#smithyPreviewStatus');
          const bounds = node => {
            const rect = node.getBoundingClientRect();
            return { left:rect.left, right:rect.right, top:rect.top, bottom:rect.bottom,
              width:rect.width, height:rect.height };
          };
          return { pane:bounds(pane), section:bounds(section), button:bounds(button),
            image:bounds(image), controls:bounds(controls), preview:bounds(preview), caption:bounds(caption), status:bounds(status),
            overflow:section.scrollWidth - section.clientWidth, controlsOverflow:controls.scrollWidth-controls.clientWidth,
            paneScroll:controls.scrollHeight-controls.clientHeight, previewOverflow:preview.scrollWidth-preview.clientWidth };
        });
        assert(before.controls.right <= before.preview.left + 1, 'Preview does not overlay the scrolling actions');
        assert(before.preview.right <= before.pane.right + 1 && before.preview.bottom <= before.pane.bottom + 1, 'Preview stays inside menu');
        assert(before.image.height >= 40 && before.image.width > 0, 'Long name cannot consume the whole image stage');
        assert(before.image.top >= before.preview.top && before.image.bottom <= before.preview.bottom + 1, 'Whole preview stage is visible');
        assert(before.status.bottom <= before.preview.bottom + 1, 'Status text remains in the panel');
        assert(before.controlsOverflow <= 2 && before.previewOverflow <= 2, 'Neither split column overflows horizontally');
        assert(before.button.width >= 100 && before.button.height >= 44, 'Forge button is touch-sized');
        assert(before.overflow <= 2, 'Long assembled names and diagnostics cannot force horizontal scrolling');
        assert(before.button.left >= before.controls.left - 2 && before.button.right <= before.controls.right + 2,
          'Forge stays within the menu pane horizontally');
        await button.scrollIntoViewIfNeeded(); // Real touch/keyboard can reach it even in a 140px-tall menu.
        const visible = await page.evaluate(() => {
          const pane = document.querySelector('#smithyShopControls');
          const b = pane.querySelector('.foundry-forge-button');
          const pr = pane.getBoundingClientRect(), br = b.getBoundingClientRect();
          const hit = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
          return { pane: { top:pr.top,bottom:pr.bottom }, button:{top:br.top,bottom:br.bottom},
            hittable:hit === b || b.contains(hit),
            scrollTop:pane.scrollTop };
        });
        assert(visible.button.top >= visible.pane.top - 2 && visible.button.bottom <= visible.pane.bottom + 2,
          'Forge can be scrolled completely into view, even on the smallest display');
        assert(visible.hittable, 'Forge is not obscured by another UI layer');
        // Keyboard/controller-style navigation from the last select must focus the same main action.
        await page.locator('#mpMetalCraftShop select[aria-label="Metal"]').focus();
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('foundry-forge-button')),
          true, 'The Forge action follows the final selector in keyboard navigation');
        await button.tap(); // Real mobile pointer gesture, not onclick() or a forced DOM click.
        const result = await page.evaluate(itemKey => ({
          owned:!!window.__gear.tools[itemKey], message:window.__toasts.at(-1),
          disabled:document.querySelector('.foundry-forge-button').disabled,
          label:document.querySelector('.foundry-forge-button').textContent,
          gold:window.__inventory.gold,
        }), itemKey);
        assert.equal(result.owned, true, 'Mobile tap crafts the selected weapon');
        assert.equal(result.message.ok, true, 'Craft success is reported');
        assert.equal(result.gold, 160, 'Forge debits the configured price exactly once');
        assert.equal(result.disabled, true, 'Already-forged recipe becomes disabled on rerender');
        assert.match(result.label, /Already forged/);
        // Add a long armor treatment row using the shipped quick-control builder, as the smith's real armor section does.
        await page.evaluate(({longName}) => {
          const list = document.querySelector('#metalCraftShopList');
          const row = document.createElement('div'); row.className = 'shop-row mc-metal-armor-treatment-row';
          row.innerHTML = '<div class="sh-icon">🛡</div><div class="sh-info"><div class="sh-name"></div><div class="mc-tool-controls"><select aria-label="Treatment"><option>Very long proposed library pattern name</option></select><button class="shop-buy-btn">Apply</button><button class="shop-buy-btn">Reinforce to the next exceptionally long named grade</button></div></div>';
          row.querySelector('.sh-name').textContent = longName;
          list.appendChild(row);
          let pattern = {frameScale:1, motifDataUrl:'data:motif'}; // Real randomization and manual controls, simulated save adapter.
          window.SmithyItemPreview.register(row,'armor:test',()=>({label:longName,sprite:'armor',options:{authoredPattern:pattern},note:'Current finish'}));
          const quick = window.PatternQuickControls.mount(row.querySelector('.sh-info'),{title:'Armor pattern placement',getPattern:()=>pattern,onChange:next=>{pattern=next;window.__savedFrame=next;window.SmithyItemPreview.saved('armor:test');}});
          quick.element.open = true;
        },{longName});
        const random = page.locator('.pattern-random-frame');
        await random.tap();
        assert(await page.evaluate(()=>Boolean(window.__savedFrame)), 'Touch reroll saves placement');
        await page.locator('#smithyPreviewImage').waitFor({state:'visible'});
        const checks = await page.evaluate(() => {
          const controls = document.querySelector('#smithyShopControls');
          const panel = document.querySelector('#smithyItemPreview');
          const row = document.querySelector('.mc-metal-armor-treatment-row');
          const cr = controls.getBoundingClientRect();
          const controlsToCheck = [...row.querySelectorAll('button,select,input,summary')];
          const bad = controlsToCheck.filter(el=>{const r=el.getBoundingClientRect();return r.left<cr.left-1||r.right>cr.right+1||r.width<=0;}).map(el=>el.getAttribute('aria-label')||el.textContent);
          const last = controlsToCheck.at(-1);
          last.focus(); last.scrollIntoView({block:'nearest',inline:'nearest'});
          const lr=last.getBoundingClientRect(), pr=panel.getBoundingClientRect();
          const hit=document.elementFromPoint(lr.left+lr.width/2,lr.top+lr.height/2);
          return {bad,overflow:controls.scrollWidth-controls.clientWidth,lastReachable:lr.top>=cr.top-1&&lr.bottom<=cr.bottom+1&&last.contains(hit),
            panelTop:pr.top,panelBottom:pr.bottom,scrollTop:controls.scrollTop};
        });
        assert.deepEqual(checks.bad,[], 'Expanded treatment controls fit inside left column');
        assert(checks.overflow<=2,'Expanded pattern controls do not force horizontal scrolling');
        assert(checks.lastReachable,'Final framing control can be focused and reached at the bottom of the list');
        assert(Math.abs(checks.panelTop-before.preview.top)<=1 && Math.abs(checks.panelBottom-before.preview.bottom)<=1,'Preview stays stationary while controls scroll');
        assert.deepEqual(errors, [], 'Foundry and pattern controls did not throw in Chromium');
        console.log('Foundry viewport ' + size.width + 'x' + size.height +
          ': PASS (button ' + Math.round(before.button.width) + 'x' + Math.round(before.button.height) +
          ', scrollTop ' + Math.round(visible.scrollTop) + ', touch craft succeeded)');
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
