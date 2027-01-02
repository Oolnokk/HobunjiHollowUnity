#!/usr/bin/env node
'use strict';
// Real Chromium geometry of the production Pack markup and both stylesheet orders.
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
const root = path.resolve(__dirname, '..'); // Uses the current checkout, never a cached website.
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const base = read('docs/style.css');
const theme = read('docs/gameplay-ui-theme.css');
const source = read('docs/js/inventory-ui.js');
const gearSource = read('docs/js/inventory-gear-compact-effects.js'); // Real Gear layout stylesheet, measured alongside Pack.
const gearCss = gearSource.split('style.textContent = \`')[1].split('\`;')[0];
const html = read('docs/index.html');
const game = read('docs/game.js'); // The browser fixture runs the real category-selection owner.
const bindStart = game.indexOf('      function bindPackCategoryTabs(');
const bindEnd = game.indexOf('      bindPackCategoryTabs(document', bindStart);
assert(bindStart >= 0 && bindEnd > bindStart);
const start = source.indexOf('style.textContent = ' + String.fromCharCode(96)); // Actual injected stylesheet; no gameplay bootstrap needed.
const end = source.indexOf(String.fromCharCode(96) + ';', start + 21);
assert(start >= 0 && end > start);
const injected = source.slice(start + 'style.textContent = '.length + 1, end).replaceAll('${DEBUG_BUTTON_ID}', 'inventoryUiDebugButton');
// The inventory sizing rules key on #menuPanel.inv-pane-active, which inventory-ui.js mirrors from #mpInventory.active
// (it replaced a CSS :has() rule). Run that real sync code too, not just the stylesheet.
const syncStart = source.indexOf('  let inventoryPaneClassObserver = null;');
const syncEnd = source.indexOf('  function init(', syncStart);
assert(syncStart >= 0 && syncEnd > syncStart);
const paneClassSync = source.slice(syncStart, syncEnd) + '\ninstallInventoryPaneClassSync();';
const panelStart = html.indexOf('<div id="menuPanel"');
const paneEnd = html.indexOf('</div><!-- /mpInventory -->', panelStart);
assert(panelStart >= 0 && paneEnd > panelStart);
const panel = html.slice(panelStart, paneEnd + '</div><!-- /mpInventory -->'.length) + '</div></div>'; // Real header, inventory controls, and detail pane.
const ordinary = '<button class="inv-item-box"><span class="iib-icon">x</span><span class="iib-count">5★ ×99</span></button>';
const garment = '<button class="inv-item-box pack-clothing-tile">Coat</button>';
const empty = '<div class="inv-item-box empty"></div>';
const nest = (id, children) => '<div id="' + id + '" class="clothing-nest clothing-nest-pack" data-ctrl-group><button class="inv-item-box pack-clothing-tile clothing-nest-toggle" data-ctrl-group-open>Coats</button><div class="clothing-nest-body" hidden>' + children + '</div></div>';
const items = ordinary + garment + nest('outer', nest('inner', garment.repeat(12)) + garment.repeat(4)) + ordinary.repeat(320) + empty.repeat(4); // Two actual levels, enough rows to scroll.
const fixtures = [
  { width:1668, height:828, col:46, row:46 },
  { width:2560, height:1080, col:60, row:60 },
  { width:736, height:414, col:23, row:23 },
  { width:412, height:850, col:12.875, row:12.875 },
]; // Screenshot, ultrawide, handset landscape and portrait.
const close = (a,b,message) => assert(Math.abs(a-b) <= 1.1, message + ': ' + a + ' vs ' + b);
(async () => {
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,args:['--no-sandbox']});
  try {
    for (const size of fixtures) for (const lateBase of [true,false]) {
      const page = await browser.newPage({viewport:{width:size.width,height:size.height}});
      // Early startup moved base CSS into body, after injected head styles in document order.
      const sheet = css => '<style>' + css + '</style>';
      await page.setContent('<!doctype html><html><head>' + (lateBase ? sheet(injected)+sheet(gearCss) : sheet(base)+sheet(theme)+sheet(injected)+sheet(gearCss)) + '</head><body>' +
        (lateBase ? sheet(base)+sheet(theme) : '') + '<div id="menuBackdrop" class="open"></div>' + panel + '</body></html>');
      await page.evaluate(({width,height,col,row,items}) => {
        const root = document.documentElement; // The same virtual 32x18 grid used in gameplay.
        for (const [k,v] of Object.entries({col,row,ox:(width-32*col)/2,oy:(height-18*row)/2,gw:32*col,gh:18*row})) root.style.setProperty('--'+k,v+'px');
        document.querySelector('#menuPanel').classList.add('open');
        const pane=document.querySelector('#mpInventory');
        pane.classList.add('ctrl-nav-subtabs'); // Production Pack page selected via controller section navigation.
        document.querySelector('#invGridArea').classList.add('ctrl-nav-subtab-selected');
        document.querySelector('#invKeySection').classList.add('ctrl-nav-subtab-hidden');
        document.querySelector('#invGrid').innerHTML=items;
      }, {...size,items});
      await page.addScriptTag({content: paneClassSync});
      assert(await page.evaluate(() => document.querySelector('#menuPanel').classList.contains('inv-pane-active')), 'real sync marks the open inventory pane');
      await page.waitForFunction(() => getComputedStyle(document.querySelector('#menuPanel')).transform === 'matrix(1, 0, 0, 1, 0, 0)');
      await page.addScriptTag({content: game.slice(bindStart,bindEnd) + '\nwindow.bindPackCategoryTabs = bindPackCategoryTabs;'});
      await page.evaluate(() => window.bindPackCategoryTabs(document.getElementById('mpInventory'), () => {}));
      const measure = () => page.evaluate(() => {
        const grid = document.querySelector('#invGrid');
        const area = document.querySelector('#invGridArea');
        const rect = node => { const r=node.getBoundingClientRect(); return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}; };
        const categories = [...document.querySelectorAll('.inv-cats')]; // Both actual filter rows.
        return {categoryRows:categories.map(row => ({rect:rect(row),scrollWidth:row.scrollWidth,clientWidth:row.clientWidth,
          tabs:[...row.children].filter(tab=>!tab.hidden).map(tab=>({...rect(tab),label:tab.getAttribute('aria-label'),clipped:tab.scrollWidth>tab.clientWidth+1 || tab.scrollHeight>tab.clientHeight+1}))})), search:rect(document.querySelector('#invSearch')),
          menu:rect(document.querySelector('#menuPanel')), backdrop:rect(document.querySelector('#menuBackdrop')),
          pane:rect(document.querySelector('#mpInventory')), info:rect(document.querySelector('#invInfo')), area:rect(area),
          columns:getComputedStyle(grid).gridTemplateColumns.split(' ').length,
          scrollHeight:area.scrollHeight, clientHeight:area.clientHeight, gridWidth:grid.scrollWidth, gridClient:grid.clientWidth,
          ordinary:rect(grid.children[0]), clothing:rect(grid.children[1]), empty:rect(grid.lastElementChild),
          outer:rect(grid.querySelector('#outer > button')), inner:rect(grid.querySelector('#inner > button')),
          innerBody:rect(grid.querySelector('#inner > .clothing-nest-body')),
          leaf:rect(grid.querySelector('#inner .clothing-nest-body > button'))};
      });
      const validate = v => {
        close(v.pane.right,v.info.right,'Item detail stays inside the actual pane');
        assert(v.area.right <= v.info.left, 'Pack and detail do not overlap');
        assert.equal(v.categoryRows.length,2,'Both category levels are visible');
        const [broad,specific] = v.categoryRows;
        assert.equal(broad.tabs.length,6,'All broad categories remain visible');
        assert(specific.tabs.length >= 1 && specific.tabs.length <= 7,'Only the selected group appears in the second row');
        close(broad.rect.width,specific.rect.width,'Both rows use the original equal width');
        close(broad.rect.width,v.pane.width*26/54,'Original category width is preserved');
        for (const row of v.categoryRows) {
          assert(row.scrollWidth <= row.clientWidth + 1,'Neither bar scrolls horizontally');
          for (const tab of row.tabs) {
            assert(tab.width > 0 && tab.height > 0 && tab.left >= row.rect.left - 1 && tab.right <= row.rect.right + 1 && tab.bottom <= row.rect.bottom + 1,'Every visible tab fits its row');
            assert(!tab.clipped,'Visible category text fits: '+tab.label);
          }
        }
        assert(broad.rect.bottom <= specific.rect.top+1 && specific.rect.bottom <= v.area.top+1,'The two rows and item grid do not overlap');
        assert(broad.rect.right <= v.search.left+1 && specific.rect.right <= v.search.left+1 && v.search.bottom <= v.area.top+1,'Search stays alongside the bars');
        assert(v.area.bottom <= v.pane.bottom + 1.1, 'Scrollable Pack ends inside the pane');
        assert(v.clientHeight > 0 && v.scrollHeight > v.clientHeight, 'Populated Pack can scroll');
        assert(v.gridWidth <= v.gridClient + 1, 'Grid has no horizontal overflow');
        close(v.ordinary.width,v.ordinary.height,'Ordinary slot is square');
        assert(v.ordinary.width >= 27, 'Compact tiles retain the small-screen floor');
        for (const other of [v.clothing,v.empty,v.outer]) {
          close(v.ordinary.width,other.width,'Tile widths match');
          close(v.ordinary.height,other.height,'Tile heights match');
        }
      };
      const wide = await measure();
      const gap = Math.max(2, Math.min(5, .10 * size.row)); // Original Pack grid gap.
      const pad = Math.max(3, Math.min(8, .12 * size.row));
      const oldEdge = Math.min(Math.max(1, 33 * wide.pane.width / 54 - 2 * pad - 16), Math.max(36, (33 * size.col / 2 - 8 * gap - 2 * pad) / 7));
      close(wide.ordinary.width, Math.max(28, .75 * oldEdge), 'Pack edge is 75% of the original with a mobile floor');
      close(wide.menu.width, Math.min(36*size.col,size.width-24), 'Fluid width wins in either stylesheet order');
      close(wide.backdrop.width,size.width,'Backdrop covers entire window width');
      close(wide.backdrop.height,size.height,'Backdrop covers entire window height');
      validate(wide);
      await page.evaluate(width => { document.querySelector('#menuPanel').style.width=width+'px'; }, 27*size.col);
      const narrow = await measure();
      validate(narrow);
      // Mouse/touch mode exposes Key Items and the grid simultaneously; neither may cover the other.
      await page.evaluate(() => {
        document.querySelector('#mpInventory').classList.remove('ctrl-nav-subtabs');
        document.querySelector('#invGridArea').classList.remove('ctrl-nav-subtab-selected');
        document.querySelector('#invKeySection').classList.remove('ctrl-nav-subtab-hidden');
      });
      const mouseGeometry = await page.evaluate(() => {
        const key=document.getElementById('invKeySection').getBoundingClientRect();
        const grid=document.getElementById('invGridArea').getBoundingClientRect();
        const filters=document.getElementById('invPackFilterTabs').getBoundingClientRect();
        return {keyTop:key.top,keyBottom:key.bottom,gridTop:grid.top,gridHeight:grid.height,filterBottom:filters.bottom};
      });
      assert(mouseGeometry.keyTop >= mouseGeometry.filterBottom-1 && mouseGeometry.gridTop >= mouseGeometry.keyBottom-1 && mouseGeometry.gridHeight>0,'Mouse/touch Key Items, category rows and grid are independently visible');
      await page.evaluate(() => {
        document.querySelector('#mpInventory').classList.add('ctrl-nav-subtabs');
        document.querySelector('#invGridArea').classList.add('ctrl-nav-subtab-selected');
        document.querySelector('#invKeySection').classList.add('ctrl-nav-subtab-hidden');
      });
      const groupCounts = {all:1,recent:1,equipment:5,foodFarm:7,resources:5,misc:4}; // Exercise every broad category at the smallest tested pane width.
      for (const [group,count] of Object.entries(groupCounts)) {
        await page.evaluate(group => document.querySelector('[data-pack-group="'+group+'"]').click(),group);
        const selected = await measure();
        validate(selected);
        assert.equal(selected.categoryRows[1].tabs.length,count,'Correct subcategory count for '+group);
      }
      close(narrow.ordinary.width,wide.ordinary.width,'More room adds tracks, not larger tiles');
      if (size.width >= 1668) assert(wide.columns > narrow.columns,'Extra desktop width adds more columns');
      await page.evaluate(() => {
        for (const id of ['outer','inner']) {
          const nest=document.getElementById(id);
          nest.classList.add('clothing-nest-open');
          nest.querySelector(':scope > .clothing-nest-body').hidden=false;
        }
      });
      const open = await measure();
      validate(open);
      for (const other of [open.inner,open.leaf]) {
        close(open.ordinary.width,other.width,'Nested clothing tile width matches');
        close(open.ordinary.height,other.height,'Nested clothing tile height matches');
      }
      assert(open.innerBody.width > open.ordinary.width*1.5, 'Second-level opened nest spans more than one tile');
      const scrolled = await page.evaluate(() => {
        const area=document.querySelector('#invGridArea');
        area.scrollTop=area.scrollHeight;
        return {top:area.scrollTop,bottom:area.getBoundingClientRect().bottom,last:document.querySelector('#invGrid').lastElementChild.getBoundingClientRect().bottom};
      });
      assert(scrolled.top > 0 && scrolled.last <= scrolled.bottom + 1.1,'Last row remains reachable through native scrolling');
      await page.evaluate(() => {
        const pane=document.querySelector('#mpInventory');
        pane.classList.replace('inv-mode-pack','inv-mode-gear');
        document.querySelector('#invGridArea').classList.remove('ctrl-nav-subtab-selected');
      });
      assert.equal(await page.locator('#invGridArea').evaluate(el=>getComputedStyle(el).display),'none','Gear still hides the Pack grid');
      for (const id of ['invPackBroadTabs','invPackFilterTabs']) assert.equal(await page.locator('#'+id).evaluate(el=>getComputedStyle(el).display),'none','Gear hides both Pack category bars');
      // Existing Gear nodes retain their types: equipped and owned squares, nested stacks,
      // archive actions and non-square trinket rows. Test both stylesheet orders.
      const gearTile = '<div class="inv-equip-slot gear-archiveable-cell"><span class="ies-label gear-item-name">Bronze Fishing Spear</span><span class="ies-mastery">Mastery 2/5</span><button class="settings-small-btn gear-archive-action">Stow</button></div>';
      const gearNest = '<div class="clothing-nest clothing-nest-gear clothing-nest-open"><button class="inv-equip-slot clothing-nest-toggle">Coats</button><div class="clothing-nest-body">' + gearTile + '</div></div>';
      await page.evaluate(({tile,nest}) => {
        const section=document.getElementById('invEquipSection');
        section.innerHTML='<div class="gear-loadout-grid gear-summary-panel"><div class="gear-slot-pair"><div class="gear-loadout-column gear-slot-column"><div class="inv-equip-row"><div class="inv-equip-slot occupied"><span class="ies-label">Axe</span></div></div></div><div class="gear-loadout-column gear-slot-column"><div class="inv-equip-row"><div class="inv-equip-slot">Hat</div></div></div></div></div><div class="gear-owned-section gear-middle-inventory"><div class="gear-owned-group"><div class="inv-equip-row">'+tile+nest+'</div><div class="gear-archive-section"><div class="inv-equip-row">'+tile+'</div></div></div><div class="gear-owned-trinkets"><div class="trinket-inventory-row inv-equip-slot" style="width:100%;height:auto;min-height:0!important">Trinket row</div></div></div>';
      }, {tile:gearTile,nest:gearNest});
      const gear = await page.evaluate(() => {
        const rect = el => { const r=el.getBoundingClientRect(); return {width:r.width,height:r.height,right:r.right,left:r.left}; };
        const owned=document.querySelector('.gear-middle-inventory');
        return {slots:[...document.querySelectorAll('#invEquipSection .inv-equip-slot:not(.trinket-inventory-row)')].map(rect),
          owned:rect(owned), detail:rect(document.querySelector('#invInfo')), workspace:rect(document.querySelector('#invEquipSection')),
          nameFont:parseFloat(getComputedStyle(owned.querySelector('.gear-item-name')).fontSize), masteryFont:parseFloat(getComputedStyle(owned.querySelector('.ies-mastery')).fontSize),
          nameLineClamp:getComputedStyle(owned.querySelector('.gear-item-name')).webkitLineClamp, nameWrap:getComputedStyle(owned.querySelector('.gear-item-name')).whiteSpace,
          trinket:rect(owned.querySelector('.trinket-inventory-row')), horizontalOverflow:owned.scrollWidth-owned.clientWidth};
      });
      assert(gear.slots.length >= 5 && gear.slots[0].width > 0,'Equipped and owned Gear tiles are visible');
      for (const slot of gear.slots) {
        close(slot.width,slot.height,'Every Gear item block is square');
        close(slot.width,gear.slots[0].width,'Equipped, nested and archived tiles share one edge');
      }
      const previousGearEdge = Math.min(Math.max(64, Math.min(76, 3 * (16 - 1.18) * size.row / 28)), Math.max(28, 13 * narrow.pane.width / 54 - 15)); // Previous compact Gear edge at the same viewport and pane width.
      close(gear.slots[0].width, .95 * previousGearEdge, 'Gear edge is 95% of the previous compact size');
      assert(gear.masteryFont < gear.nameFont && gear.nameLineClamp === '2' && gear.nameWrap === 'normal','Gear names wrap to two lines with smaller mastery text');
      assert(gear.workspace.right <= gear.detail.left+1,'Narrow Gear workspace does not overlap expanded item details');
      assert(gear.horizontalOverflow <= 1,'Gear collection fits without sideways scrolling');
      assert(gear.trinket.width > gear.trinket.height, 'Trinket actions remain text rows rather than square tiles');
      await page.close();
    }
    console.log('compact Pack geometry and startup cascade passed');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
