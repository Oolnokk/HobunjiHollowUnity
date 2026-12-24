#!/usr/bin/env node
'use strict';
// Real Chromium coverage for menu-preserving status references and controller Back.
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
const source = name => fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', name), 'utf8');
(async () => {
  const pinned = '/opt/pw-browsers/chromium'; // Existing CI browser binary, when supplied.
  const browser = await chromium.launch(fs.existsSync(pinned) ? { executablePath: pinned } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 820, height: 480 } });
    await page.setContent(`<style>
      body{background:#172018;color:#efeee1;font-family:sans-serif}
      #menuPanel{position:relative;width:780px;height:430px;display:flex;flex-direction:column;overflow:hidden;background:#16251c}
      .mp-tabs{display:flex;gap:8px;height:42px}.mp-tab{color:#fff;background:#345;padding:5px}
      .mp-body{position:relative;flex:1;min-height:0}.mp-pane{display:none;position:absolute;inset:0;overflow:auto}
      .mp-pane.active{display:block}.loadout-option-btn{display:block;width:450px;text-align:left;padding:8px;background:#354;color:#eee}
      .loadout-option-btn:disabled{opacity:.6}.loadout-option-desc{padding-top:4px}
      #mpLoadout .filler{height:350px}.compendium-entry{padding:8px}
    </style><div id="menuPanel" class="open" role="dialog" data-ctrl-panel>
      <div class="mp-header"><div class="mp-tabs" role="tablist" data-ctrl-tabs>
        <button class="mp-tab active" data-mpanel="loadout" role="tab">Loadout</button>
        <button class="mp-tab" data-mpanel="inventory" role="tab">Inventory</button>
        <button class="mp-tab" data-mpanel="settings" role="tab">Settings</button>
      </div></div><div class="mp-body">
        <div class="mp-pane active" id="mpLoadout">
          <div class="filler"></div><div class="loadout-options">
            <button id="unlocked" class="loadout-option-btn"><strong>Opened Wound</strong><div class="loadout-option-desc">Applies Bleeding Health.</div></button>
            <button id="locked" class="loadout-option-btn" disabled><strong>Locked choice</strong><div class="loadout-option-desc">Applies Exposed and Lingering.</div></button>
          </div>
        </div>
        <div class="mp-pane" id="mpInventory"><div class="ii-desc">Wounded Stamina.</div></div>
      </div></div>`);
    await page.evaluate(() => {
      window.ResourceSystem = {
        AFFLICTIONS: {
          bleedingHealth: { name: 'Bleeding Health', desc: 'Bleeding Health can cause Exposed when damaged.', resource:'health', family:'damage', recovers:false },
          woundedStamina: { name: 'Wounded Stamina', desc: 'Spending through wounded stamina causes Health damage.', resource:'stamina', family:'damage', recovers:true },
        },
        TIMED_DEBUFFS: {
          exposed: { name: 'Exposed', desc:'Direct Health damage taken increases.', maxStacks:40 },
          lingering: { name: 'Lingering', desc:'Affliction buildup is weakened.', maxStacks:40 },
        },
      };
      window.CompendiumDiscovery = {hasEffect:() => false};
      window.__choiceCount = 0;
      document.getElementById('unlocked').addEventListener('click', () => window.__choiceCount++);
    });
    await page.addScriptTag({ content: source('controller-menu-dismissal.js') });
    await page.addScriptTag({ content: source('controller-ui-nav.js') });
    await page.addScriptTag({ content: source('compendium-context-links.js') });
    await page.addScriptTag({ content: source('compendium-ui.js') });
    await page.waitForFunction(() => document.querySelectorAll('.compendium-option-status-link').length === 3);
    const first = page.locator('.compendium-option-status-link[data-compendium-effect-id="bleedingHealth"]');
    await first.click();
    assert.equal(await page.evaluate(() => window.ControllerUI.activePanel()?.id), 'compendiumQuickReference', 'the overlay immediately owns controller inputs');
    assert.equal(await page.locator('#menuPanel .mp-body').getAttribute('aria-hidden'), 'true', 'underlying menu is shielded from assistive technology');
    assert.equal(await page.locator('#menuPanel .mp-body').getAttribute('inert'), '', 'underlying menu is not interactable');
    const scrollAtOpen = await page.locator('#mpLoadout').evaluate(node => node.scrollTop); // Exact source scroll snapshot is preserved while the reader owns the page.
    assert.equal(await page.evaluate(() => window.__choiceCount), 0, 'opening a status must not select its underlying mastery');
    assert.equal(await page.locator('#compendiumQuickReference .compendium-entry-title').innerText(), 'Bleeding Health');
    await page.locator('#compendiumQuickReference .compendium-entry-copy .compendium-effect-link[data-compendium-effect-id="exposed"]').click();
    assert.equal(await page.evaluate(() => window.CompendiumContextLinks.debug().history.length), 2);
    await page.evaluate(() => window.ControllerUI.press('cancel'));
    assert.equal(await page.locator('#compendiumQuickReference .compendium-entry-title').innerText(), 'Bleeding Health', 'B returns one reference level');
    await page.evaluate(() => window.ControllerUI.press('cancel'));
    assert.equal(await page.locator('#compendiumQuickReference').isHidden(), true, 'second B returns to source menu');
    await page.waitForFunction(() => document.activeElement?.dataset?.compendiumEffectId === 'bleedingHealth');
    assert.equal(await page.locator('#menuPanel .mp-body').getAttribute('aria-hidden'), null, 'original accessibility state is restored');
    assert.equal(await page.locator('#menuPanel .mp-body').getAttribute('inert'), null, 'menu is interactive again');
    assert.equal(await page.locator('#mpLoadout').evaluate(node => node.scrollTop), scrollAtOpen, 'exact source scroll restored');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.compendiumEffectId), 'bleedingHealth', 'original reference focus is restored');
    assert.equal(await page.evaluate(() => window.__choiceCount), 0, 'return cannot purchase a mastery');

    const locked = page.locator('.compendium-option-status-link[data-compendium-effect-id="exposed"]');
    assert.equal(await page.locator('#locked').isDisabled(), true, 'locked mastery stays locked');
    await locked.click();
    assert.equal(await page.locator('#compendiumQuickReference .compendium-entry-title').innerText(), 'Exposed');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => !!document.activeElement?.closest('#compendiumQuickReference')), true, 'keyboard Tab stays inside the reference panel');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#compendiumQuickReference').isHidden(), true);
    assert.equal(await page.locator('#menuPanel').getAttribute('class'), 'open', 'Escape must not close the original menu');

    await page.evaluate(() => {
      document.querySelector('#locked .loadout-option-desc').textContent = 'Applies Wounded Stamina.';
    });
    await page.waitForFunction(() => document.querySelectorAll('#mpLoadout .compendium-option-status-link[data-compendium-effect-id="woundedStamina"]').length === 1);
    assert.equal(await page.locator('#mpLoadout .compendium-option-status-link').count(), 2, 'rerender removes old references without leaving duplicate rows');
    const stale = await page.evaluate(() => window.CompendiumContextLinks.debug());
    assert.equal(stale.errors.length, 0);
    console.log('Contextual Compendium browser/controller regression passed.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
