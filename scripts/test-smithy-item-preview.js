#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const nodes = {};
for (const id of ['smithyPreviewName','smithyPreviewImage','smithyPreviewStatus']) nodes['#'+id] = { removeAttribute(key) { delete this[key]; } };
const host = { querySelector: selector => nodes[selector] };
const row = () => ({ listeners:{}, classList:{ add(){},remove(){} }, addEventListener(name,fn){this.listeners[name]=fn;},querySelector(){return null;} });
const calls = [];
const window = { ToolMetalRecolor: { getRecoloredCanvas(sprite, options) {
  return new Promise(resolve => calls.push({ sprite, options, resolve }));
}} };
const document = { getElementById: () => host };
vm.runInNewContext(fs.readFileSync('docs/js/smithy-item-preview.js','utf8'),{window,document});
const preview = window.SmithyItemPreview;
const tick = () => new Promise(resolve => setImmediate(resolve));
const canvas = id => ({ toDataURL: () => id });
(async () => {
  let pattern = {frameScale:1}; // Mock the authoritative saved pattern changed by quick controls.
  let a = row(), b = row();
  const visual = choice => ({label:'Axe',sprite:'axe',options:{authoredPattern:pattern,choice}});
  preview.begin(); preview.register(a,'tool:axe',visual); preview.register(b,'armor:1',()=>({label:'Armor',sprite:'armor',options:{}})); preview.finish();
  await tick(); assert.equal(calls.length,1);
  a.listeners.focusin(); a.listeners.pointerdown(); await tick(); assert.equal(calls.length,1,'repeated focus does not recolor');
  pattern = {frameScale:.8}; preview.saved('tool:axe'); await tick();
  assert.equal(calls[1].options.authoredPattern.frameScale,.8);
  calls[1].resolve(canvas('new')); await tick(); calls[0].resolve(canvas('old')); await tick();
  assert.equal(nodes['#smithyPreviewImage'].src,'new','late old frame cannot win');
  preview.choose('tool:axe','resistant'); await tick(); assert.equal(calls[2].options.choice,'resistant');
  pattern = {frameScale:.5}; preview.saved('tool:axe'); await tick(); assert.equal(calls[3].options.choice,undefined);
  b.listeners['hobunji-controller-focus'](); await tick(); calls[4].resolve(canvas('armor')); await tick();
  calls[3].resolve(canvas('axe')); await tick();
  assert.equal(nodes['#smithyPreviewImage'].src,'armor','switching rows invalidates prior preview');
  preview.begin(); a=row(); b=row(); preview.register(a,'tool:axe',visual); preview.register(b,'armor:1',()=>({label:'Armor',sprite:'armor',options:{}})); preview.finish();
  await tick(); assert.equal(calls[5].sprite,'armor','selection survives shop rerender');
  calls[5].resolve(canvas('armor')); await tick();
  // Flexible weapon layers must receive the same current treatment as the base.
  const rendered = [];
  window.ModularWeapons = { loadImage: async sprite => ({ sprite }), outlinedImage: image => image };
  window.ModularWeaponFullAssembly = {
    layout: (assembly, haft, connector, heads) => ({assembly,haft,connector,heads}),
    render: (target, plan, guides) => { rendered.push({plan,guides}); target.toDataURL = () => 'complete-flail'; },
  };
  document.createElement = () => ({});
  const assembly = { flail: { chain: {sprite:'rope',material:'natural'}, head:{layers:[{sprite:'head',material:'metal'}]} } };
  const c = row();
  preview.begin(); preview.register(c,'tool:flail',()=>({label:'Flail',sprite:'haft',assembly,options:{authoredPattern:pattern}})); preview.finish();
  await tick(); assert.equal(calls[6].sprite,'haft'); calls[6].resolve(canvas('haft')); await tick();
  assert.equal(calls[7].sprite,'head'); assert.equal(calls[7].options.authoredPattern.frameScale,.5);
  calls[7].resolve(canvas('head')); await tick();
  assert.equal(rendered[0].guides,false);
  assert.equal(nodes['#smithyPreviewImage'].src,'complete-flail');
  const smith=fs.readFileSync('docs/js/metal-craft-shop.js','utf8'), armor=fs.readFileSync('docs/js/metal-armor-system.js','utf8');
  assert.match(smith,/updateToolPatternPlacement\(itemKey, pattern\)\) window\.SmithyItemPreview\?\.saved\(previewKey\)/);
  assert.match(armor,/commitTreatment\(item, \{ \.\.\.active, pattern: clone\(pattern\) \}, null, \{ rerenderSmith: false \}\);[^\n]*\n\s*window\.SmithyItemPreview\?\.saved\(previewKey\)/);
  console.log('Smithy preview selection, saved pattern, asynchronous race, and rerender tests passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
