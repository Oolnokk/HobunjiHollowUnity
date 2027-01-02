#!/usr/bin/env node
'use strict';
// Runs the shipped smith counter (metal-craft-shop.js + smithy-menu-ui.js) in the
// real menu markup and CSS: tab pages, picture pickers, and the My Gear detail
// whose Reforge action must stay above the pattern placement controls and whose
// finish dropdown must open on the weapon's real current finish.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
let chromium;
try { ({ chromium } = require('playwright')); }
catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  console.log('skip: Playwright is not installed (browser-only test)'); process.exit(0);
}
if (!process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH && !fs.existsSync(chromium.executablePath())) {
  console.log('skip: Chromium is not installed (browser-only test)'); process.exit(0);
}
const root = path.resolve(__dirname, '..');
function markup() {
  const html = fs.readFileSync(path.join(root, 'docs/index.html'), 'utf8');
  const start = html.indexOf('<div class="mp-pane" id="mpMetalCraftShop">');
  const end = html.indexOf('<!-- /mpMetalCraftShop -->', start);
  assert(start >= 0 && end > start, 'production smith markup exists');
  return '<!doctype html><html><body><div id="menuPanel" class="open" style="--row:13px;--col:13px;--text:#eee;--muted:#bbb;--accent:#eed455;--border:#666;--border-bright:#888">' +
    '<div class="mp-body">' + html.slice(start, end).replace('class="mp-pane"', 'class="mp-pane active"') + '</div></div></body></html>';
}
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.stack || error.message));
    await page.setContent(markup());
    await page.addStyleTag({ path: path.join(root, 'docs/style.css') });
    await page.evaluate(() => {
      window.setInterval = () => 0; // No hourly texture watcher in this fixture.
      window.ToolMetalRecolor = { getRecoloredCanvas: async () => {
        const canvas = document.createElement('canvas'); canvas.width = 20; canvas.height = 60;
        canvas.getContext('2d').fillRect(0, 0, 20, 60); return canvas;
      } };
      window.PatternLibrary = { listAvailable: () => [{ id: 'leaf', label: 'Leaf' }], getById: id => id === 'leaf' ? { label: 'Leaf', frameScale: 1 } : null };
      const metals = { copper: { tier: 1, label: 'Copper', hex: '#b87333', verdigrisHex: '#4a8' }, tin: { tier: null, label: 'Tin', hex: '#ccc' } };
      const shapes = { axe: { label: 'Axe', icon: '🪓', baseSprite: 'missing-axe.png' }, flail: { label: 'Flail', icon: '🪝', sprite: 'missing-flail.png' } };
      const defs = { axe_copper: { label: 'Copper Axe', metalKey: 'copper', sprite: 'axe.png', shapeKey: 'axe', slots: ['weapon'], icon: '🪓' },
        flail_copper: { label: 'Copper Flail', metalKey: 'copper', sprite: 'flail.png', shapeKey: 'flail', slots: ['weapon'], icon: '🪝' } };
      const gear = window.__gear = { tools: { axe_copper: true }, toolReinforcement: { axe_copper: { version: 3, rank: 0 } },
        toolPlating: { axe_copper: { mode: 'pattern', patternLibraryId: 'leaf', pattern: null } } };
      window.__deps = {
        inventory: { gold: 100, bar_copper: 9 }, getGearInventory: () => gear, METAL_DEFS: metals, VERDIGRIS_METAL_KEYS: ['copper'],
        TOOL_SHAPE_DEFS: shapes, TOOL_ITEM_DEFS: defs, UNLOCKED_TOOL_SHAPES: ['axe', 'flail'], craftedToolItemKey: (s, m) => s + '_' + m,
        metalBarItemKey: k => 'bar_' + k, metalOreItemKey: k => 'ore_' + k, esc: s => String(s),
        toolPlating: k => gear.toolPlating[k] || null, toolMasteryLevel: () => 2, toolVerdigrisFraction: () => .4,
        toolVerdigrisPatternEligible: () => false, // Below Mastery 5, yet the weapon already carries a library pattern.
        toolReinforcementProgress: k => window.MetalReinforcement.status('copper', gear.toolReinforcement[k], ['copper']),
        setToolVerdigrisPattern: (k, p, id) => { gear.toolPlating[k] = { mode: 'pattern', pattern: id ? null : p, patternLibraryId: id || null }; },
        refreshMetalToolWorldTexture() {}, saveMemberWorldData() {}, saveGearInventory() {}, buildInventoryGrid() {}, buildEquipmentSlots() {},
        clampInventoryStack() {}, setToolReinforcement() {}, showToast() {},
      };
    });
    for (const file of ['docs/js/menu-panel-renderers.js', 'docs/js/metal-reinforcement.js', 'docs/js/smithy-menu-ui.js', 'docs/js/smithy-item-preview.js', 'docs/js/pattern-authoring.js', 'docs/js/metal-craft-shop.js'])
      await page.addScriptTag({ path: path.join(root, file) });
    await page.evaluate(() => { window.MetalCraftShop.init(window.__deps); window.MetalCraftShop.render(); });

    const forge = await page.evaluate(() => ({
      tabs: [...document.querySelectorAll('#metalCraftShopList button[data-smithy-tab]')].map(b => b.dataset.smithyTab),
      picks: [...document.querySelectorAll('#metalCraftShopList .smithy-pick')].map(b => ({ name: b.title, img: !!b.querySelector('img') })),
      smith: document.querySelectorAll('#metalCraftShopList .shop-row .shop-buy-btn').length,
    }));
    assert.deepEqual(forge.tabs, ['forge', 'gear'], 'Forge and My Gear pages (no Foundry/Armor modules loaded)');
    assert.deepEqual(forge.picks.map(p => p.name), ['Axe — 1/1 metals', 'Flail'], 'shapes are picture buttons with ownership counts');
    assert(forge.picks.every(p => p.img), 'every shape, gift-registered ones included, gets artwork');
    assert.equal(forge.smith, 1, 'one recipe card, not a row per metal');

    await page.click('button[data-smithy-tab="gear"]');
    const gear = await page.evaluate(() => {
      const detail = document.querySelector('.smithy-detail');
      const titles = [...detail.querySelectorAll('.smithy-subsection-title')].map(n => n.textContent);
      const select = detail.querySelector('.mc-plate-select');
      const reforge = detail.querySelector('.mc-reinforce-btn');
      const placement = detail.querySelector('.smithy-pattern-placement');
      return { titles, value: select.value, text: select.selectedOptions[0]?.textContent, apply: detail.querySelector('.mc-plate-btn').textContent,
        applyDisabled: detail.querySelector('.mc-plate-btn').disabled, reforgeAbovePlacement: !!(reforge.compareDocumentPosition(placement) & Node.DOCUMENT_POSITION_FOLLOWING) };
    });
    assert.deepEqual(gear.titles.slice(0, 2), ['Reforge', 'Finish'], 'the upgrade action comes first');
    assert.equal(gear.value, 'library-pattern:leaf', 'dropdown opens on the current pattern, never blank');
    assert.equal(gear.text, 'Current: Leaf');
    assert.deepEqual([gear.apply, gear.applyDisabled], ['Current finish', true], 'no paid action for the current state');
    assert(gear.reforgeAbovePlacement, 'pattern placement cannot push Reforge out of view');

    // Fiddle with the instant placement controls, then confirm Reforge is still there and still first.
    await page.evaluate(() => { document.querySelector('.pattern-quick-controls').open = true; });
    for (let i = 0; i < 6; i++) await page.locator('.pattern-quick-controls button').nth(i % 4).click();
    await page.click('.pattern-random-frame');
    const after = await page.evaluate(() => ({ reforge: document.querySelectorAll('.smithy-detail .mc-reinforce-btn').length, plating: window.__gear.toolPlating.axe_copper.mode }));
    assert.deepEqual(after, { reforge: 1, plating: 'pattern' }, 'placement edits keep the paid pattern and the Reforge action');
    await page.selectOption('.smithy-detail .mc-plate-select', 'clear');
    assert.equal(await page.textContent('.smithy-detail .mc-plate-btn'), 'Strip back to live verdigris', 'the button names the chosen action');
    // An owned weapon acquired after the axe is now equipped. It must lead the
    // My Gear page on page changes and reopening, but manual choices survive redraws.
    await page.evaluate(() => {
      window.__gear.tools.flail_copper = true;
      window.__gear.toolReinforcement.flail_copper = { version:3, rank:0 };
      window.EquipmentPanel = { equippedGearSnapshot: () => ({ toolKeys:new Set(['flail_copper']), clothingKeys:new Set() }) };
      window.MenuPanelRenderers.register('metalCraftShop', () => window.MetalCraftShop.render());
    });
    await page.click('button[data-smithy-tab="forge"]');
    await page.click('button[data-smithy-tab="gear"]');
    assert.match(await page.locator('.smithy-pick').first().getAttribute('title'), /Copper Flail.*Equipped/);
    assert.match(await page.locator('.smithy-pick.selected').getAttribute('title'), /Copper Flail/);
    await page.locator('.smithy-pick').filter({hasText:'Copper Axe'}).click();
    await page.evaluate(() => window.MetalCraftShop.render());
    assert.match(await page.locator('.smithy-pick.selected').getAttribute('title'), /Copper Axe/);
    await page.evaluate(() => window.MenuPanelRenderers.render('metalCraftShop'));
    assert.match(await page.locator('.smithy-pick.selected').getAttribute('title'), /Copper Flail/);
    assert.deepEqual(errors, []);
    console.log('Smithy tabbed menu: picture pickers, Reforge-first gear detail, current-finish dropdown and placement edits passed.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
