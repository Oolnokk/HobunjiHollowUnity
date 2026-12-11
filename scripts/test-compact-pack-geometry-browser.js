#!/usr/bin/env node
'use strict';
// Real Chromium layout regression for the shipped Pack CSS and startup stylesheet order.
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
const root = path.resolve(__dirname, '..'); // Reads the exact CSS shipped by the game.
const base = fs.readFileSync(path.join(root, 'docs/style.css'), 'utf8');
const source = fs.readFileSync(path.join(root, 'docs/js/inventory-ui.js'), 'utf8');
const start = source.indexOf('style.textContent = ' + String.fromCharCode(96)); // Extract the live injected stylesheet without starting gameplay.
const end = source.indexOf(String.fromCharCode(96) + ';', start + 21);
assert(start >= 0 && end > start);
const injected = source.slice(start + 'style.textContent = '.length + 1, end).replaceAll('${DEBUG_BUTTON_ID}', 'inventoryUiDebugButton');
const ordinary = '<button class="inv-item-box"><span class="iib-icon">x</span></button>'; // Enough rows to activate the native grid scrollbar.
const garment = '<button class="inv-item-box pack-clothing-tile">Coat</button>';
const nested = '<div class="clothing-nest clothing-nest-pack"><button class="inv-item-box pack-clothing-tile clothing-nest-toggle">Coats</button><div class="clothing-nest-body" hidden>' + garment.repeat(5) + '</div></div>';
const fixtures = [
  { width:1668, height:828, col:46, row:46 },
  { width:736, height:414, col:23, row:23 },
  { width:412, height:850, col:12.875, row:12.875 },
]; // Desktop screenshot, landscape handset, and portrait handset.
const close = (a,b,message) => assert(Math.abs(a-b) <= 1.1, message + ': ' + a + ' vs ' + b);
(async () => {
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,args:['--no-sandbox']});
  try {
    for (const size of fixtures) {
      const page = await browser.newPage({viewport:{width:size.width,height:size.height}});
      // Since the startup splash creates body early, the injected head CSS may precede the base body stylesheet.
      await page.setContent('<!doctype html><html><head><style>' + injected + '</style></head><body><style>' + base + '</style>' +
        '<div id="menuPanel" class="open" data-ctrl-panel><div class="mp-header">Inventory</div><div class="mp-body">' +
        '<div id="mpInventory" class="mp-pane active inv-mode-pack"><div id="invGridArea" class="inv-grid-area inv-grid-area--short"><div id="invGrid" class="inv-grid">' +
        ordinary + garment + nested + ordinary.repeat(60) + '</div></div><div id="invInfo" class="inv-info">Details</div></div></div></div></body></html>');
      await page.evaluate(({col,row}) => {
        document.documentElement.style.setProperty('--col', col + 'px');
        document.documentElement.style.setProperty('--row', row + 'px');
      }, size);
      const measure = () => page.evaluate(() => {
        const grid = document.querySelector('#invGrid'); // Read actual rendered tracks, not calculated guesses.
        const pane = document.querySelector('#mpInventory').getBoundingClientRect();
        const menu = document.querySelector('#menuPanel').getBoundingClientRect();
        const info = document.querySelector('#invInfo').getBoundingClientRect();
        const rect = node => { const r=node.getBoundingClientRect(); return [r.width,r.height]; };
        return {menu:menu.width, pane:pane.width, right:pane.right, infoRight:info.right,
          columns:getComputedStyle(grid).gridTemplateColumns.split(' ').length,
          ordinary:rect(grid.children[0]), clothing:rect(grid.children[1]),
          toggle:rect(grid.querySelector('.clothing-nest-toggle')),
          child:rect(grid.querySelector('.clothing-nest-body > button'))};
      });
      const wide = await measure();
      close(wide.menu, Math.min(36*size.col,size.width-24), 'Fluid width wins even with base stylesheet later');
      close(wide.right,wide.infoRight,'Item detail stays inside the real pane');
      close(wide.ordinary[0],wide.ordinary[1],'Ordinary slot is square');
      close(wide.ordinary[0],wide.clothing[0],'Clothing and ordinary widths match');
      close(wide.ordinary[1],wide.clothing[1],'Clothing and ordinary heights match');
      close(wide.ordinary[0],wide.toggle[0],'Collapsed clothing stack has same width');
      close(wide.ordinary[1],wide.toggle[1],'Collapsed clothing stack has same height');
      await page.evaluate(width => { document.querySelector('#menuPanel').style.width=width+'px'; }, 27*size.col);
      const narrow = await measure(); // Simulate legacy shell or an intentional custom size overriding the fluid shell.
      close(narrow.right,narrow.infoRight,'Detail uses actual narrow pane, not intended fluid width');
      assert(narrow.ordinary[0] <= wide.ordinary[0]+1.1,'Narrow menu never enlarges slots');
      if (size.width === 1668) {
        close(narrow.ordinary[0],wide.ordinary[0],'Extra desktop width increases columns, not tile size');
        assert(wide.columns > narrow.columns,'Extra desktop width adds more columns');
      }
      await page.evaluate(() => {
        const nest=document.querySelector('.clothing-nest-pack');
        nest.classList.add('clothing-nest-open');
        nest.querySelector('.clothing-nest-body').hidden=false;
      });
      const open = await measure();
      close(open.ordinary[0],open.toggle[0],'Expanded clothing stack keeps compact width');
      close(open.ordinary[0],open.child[0],'Expanded clothing tile shares compact width');
      close(open.ordinary[1],open.child[1],'Expanded clothing tile shares compact height');
      await page.close();
    }
    console.log('compact Pack geometry and startup cascade passed');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
