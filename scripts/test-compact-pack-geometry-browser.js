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
const html = read('docs/index.html');
const start = source.indexOf('style.textContent = ' + String.fromCharCode(96)); // Actual injected stylesheet; no gameplay bootstrap needed.
const end = source.indexOf(String.fromCharCode(96) + ';', start + 21);
assert(start >= 0 && end > start);
const injected = source.slice(start + 'style.textContent = '.length + 1, end).replaceAll('${DEBUG_BUTTON_ID}', 'inventoryUiDebugButton');
const panelStart = html.indexOf('<div id="menuPanel"');
const paneEnd = html.indexOf('</div><!-- /mpInventory -->', panelStart);
assert(panelStart >= 0 && paneEnd > panelStart);
const panel = html.slice(panelStart, paneEnd + '</div><!-- /mpInventory -->'.length) + '</div></div>'; // Real header, inventory controls, and detail pane.
const ordinary = '<button class="inv-item-box"><span class="iib-icon">x</span><span class="iib-count">5★ ×99</span></button>';
const garment = '<button class="inv-item-box pack-clothing-tile">Coat</button>';
const empty = '<div class="inv-item-box empty"></div>';
const nest = (id, children) => '<div id="' + id + '" class="clothing-nest clothing-nest-pack" data-ctrl-group><button class="inv-item-box pack-clothing-tile clothing-nest-toggle" data-ctrl-group-open>Coats</button><div class="clothing-nest-body" hidden>' + children + '</div></div>';
const items = ordinary + garment + nest('outer', nest('inner', garment.repeat(12)) + garment.repeat(4)) + ordinary.repeat(60) + empty.repeat(4); // Two actual levels, enough rows to scroll.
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
      await page.setContent('<!doctype html><html><head>' + (lateBase ? sheet(injected) : sheet(base)+sheet(theme)+sheet(injected)) + '</head><body>' +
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
      await page.waitForFunction(() => getComputedStyle(document.querySelector('#menuPanel')).transform === 'matrix(1, 0, 0, 1, 0, 0)');
      const measure = () => page.evaluate(() => {
        const grid = document.querySelector('#invGrid');
        const area = document.querySelector('#invGridArea');
        const rect = node => { const r=node.getBoundingClientRect(); return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}; };
        const categories = document.querySelector('.inv-cats'); // Actual filter grid, with every category in the DOM.
        return {categories:rect(categories), categoryScrollWidth:categories.scrollWidth, categoryClientWidth:categories.clientWidth,
          tabs:[...categories.children].map(rect), search:rect(document.querySelector('#invSearch')),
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
        assert.equal(v.tabs.length,18,'All categories remain in the navigation order');
        assert(v.categoryScrollWidth <= v.categoryClientWidth + 1,'Category grid has no horizontal scroll');
        for (const tab of v.tabs) {
          assert(tab.width > 0 && tab.height > 0 && tab.left >= v.categories.left - 1 && tab.right <= v.categories.right + 1 && tab.bottom <= v.categories.bottom + 1, 'Every tab fits inside the visible category grid');
        }
        assert(v.categories.bottom <= v.search.top + 1 && v.search.bottom <= v.area.top + 1,'Categories, search and item grid do not overlap');
        assert(v.area.bottom <= v.pane.bottom + 1.1, 'Scrollable Pack ends inside the pane');
        assert(v.clientHeight > 0 && v.scrollHeight > v.clientHeight, 'Populated Pack can scroll');
        assert(v.gridWidth <= v.gridClient + 1, 'Grid has no horizontal overflow');
        close(v.ordinary.width,v.ordinary.height,'Ordinary slot is square');
        assert(v.ordinary.width >= 35, 'Compact slots remain usable on mobile');
        for (const other of [v.clothing,v.empty,v.outer]) {
          close(v.ordinary.width,other.width,'Tile widths match');
          close(v.ordinary.height,other.height,'Tile heights match');
        }
      };
      const wide = await measure();
      close(wide.menu.width, Math.min(36*size.col,size.width-24), 'Fluid width wins in either stylesheet order');
      close(wide.backdrop.width,size.width,'Backdrop covers entire window width');
      close(wide.backdrop.height,size.height,'Backdrop covers entire window height');
      validate(wide);
      await page.evaluate(width => { document.querySelector('#menuPanel').style.width=width+'px'; }, 27*size.col);
      const narrow = await measure();
      validate(narrow);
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
      await page.close();
    }
    console.log('compact Pack geometry and startup cascade passed');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
