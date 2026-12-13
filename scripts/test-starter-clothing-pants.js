'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = file => fs.readFileSync(file, 'utf8'); // Production source for wardrobe tests.
const win = { document: {} }; // Isolated real garment registry.
win.window = win;
vm.createContext(win);
for (const file of ['docs/config/pants-rigs.js', 'docs/js/pants-rig-core.js', 'docs/js/pants-garment-renderer.js']) vm.runInContext(read(file), win);
const renderer = win.PantsGarmentRenderer; // Same resolver used by gameplay and creation.
for (const speciesId of ['mao-ao', 'tletingan', 'harlyao', 'nuhongan']) {
  for (const gender of ['male', 'female']) {
    const cosmetics = Object.freeze(['rugged_poncho']); // Fallback must not change any inventory or NPC wardrobe.
    const result = renderer.resolvePresentation({ speciesId, gender, cosmetics });
    assert.equal(result.garmentId, 'pants_basic');
    assert.equal(result.appearance.primaryHex, '#FFF0CC');
    assert.equal(result.fallback, true);
    assert.equal(result.appearance.fit, 'thigh'); // Cream underwear rides the thigh, cuffs at the knee (still nude for PublicIndecency).
    assert.equal(cosmetics.length, 1);
  }
}
for (const speciesId of ['kenkari', 'rakakoan', 'rakako-an', "rakako'an", 'porakaneki', 'omgurku', 'nohuknuk']) {
  assert.equal(renderer.resolvePresentation({ speciesId, gender: 'male' }), null, speciesId);
}
assert.equal(renderer.resolvePresentation({ speciesId: 'mao-ao', gender: 'female', noPants: true }), null);
const explicit = renderer.resolvePresentation({ speciesId: 'kenkari', gender: 'male', cosmetics: ['draped_pants'], bodyColors: { PANTS: { hex: '#336699' } } });
assert.equal(explicit.garmentId, 'draped_pants');
assert.equal(explicit.fallback, false);
assert.equal(explicit.appearance.primaryHex, '#336699');
assert.equal(explicit.appearance.fit, null); // Real garments use the full leg; syncPresentation re-attaches when fit changes.
const woven = { cosmeticId: 'unique-woven-id', baseCosmeticId: 'draped_pants', colorA: { hex: '#abcdef' }, colorB: { hex: '#987654' }, weaving: { patternId: 'test' } }; // Physical woven items resolve their base, not their unique instance ID.
const physical = renderer.resolvePresentation({ speciesId: 'mao-ao', gender: 'female', item: woven });
assert.equal(physical.garmentId, 'draped_pants');
assert.equal(physical.appearance.primaryHex, '#abcdef');
assert.equal(physical.appearance.secondaryHex, '#987654');
assert.equal(physical.appearance.weaving, woven.weaving);
assert.equal(renderer.resolvePresentation({ speciesId: 'mao-ao', gender: 'female', item: { ...woven, archived: true } }).fallback, true);
const source = read('docs/onboarding-core.js'); // Run the actual creator eligibility helper.
const start = source.indexOf('  function starterClothingAllowed(');
const end = source.indexOf('  function starterEquippedCosmetics(', start);
assert(start >= 0 && end > start);
const allowed = vm.runInNewContext(source.slice(start, end) + ';starterClothingAllowed;', { window: win });
const appearance = { speciesId: 'mao-ao', gender: 'male' };
assert(!allowed({ id: 'fur_lined_hood', label: 'Fur-lined Hood', price: 0 }, appearance));
assert(!allowed({ id: 'fur_hood', label: 'Fur Hood', price: 25 }, appearance));
assert(allowed({ id: 'simple_hood', label: 'Simple Hood', price: 25 }, appearance));
assert(allowed({ id: 'pants_basic', category: 'pants', price: 25 }, appearance));
assert(!allowed({ id: 'pants_basic', category: 'pants', price: 25 }, { speciesId: 'omgurku', gender: 'male' }));
vm.runInContext(read('docs/config/scratchbones-config.js'), win);
const catalog = win.SCRATCHBONES_CONFIG.game.account.shopCatalog; // Verify the actual catalogs, not only synthetic options.
const stock = JSON.parse(read('docs/config/shops/shop-stock.json')).shops.generalStoreWares.clothingRotation.pieces;
assert(catalog.filter(x => /fur/i.test(x.id + ' ' + x.label)).every(x => !allowed(x, appearance)));
assert(stock.every(x => !/fur/i.test(x.id + ' ' + x.label)));
const profileStart = source.indexOf('  function buildPreviewProfile()');
const profileEnd = source.indexOf('  function schedulePreviewRender()', profileStart);
const dyeStart = source.indexOf('  function starterClothDyes()');
const dyeEnd = source.indexOf('  function swatchStyle(', dyeStart);
const itemEnd = source.indexOf('  // Character stats', end);
const fixture = vm.runInNewContext(`
  let _state, _creatorSession, _clothDyeAId=null, _clothDyeBId=null, _pantsDyeId=null;
  const FIVE_BLOSSOM_CROWN_ID='crown', CLOTHING_USES_B=new Set(['rugged_poncho','fine_poncho','fine_hood']);
  const _cosmetics={optionCache:new Map()};
  ${source.slice(start,itemEnd)} ${source.slice(dyeStart,dyeEnd)} ${source.slice(profileStart,profileEnd)}
  ({ makeClothingItem, build(state,dye,secondary,session){_state=state;_pantsDyeId=dye;_clothDyeBId=secondary;_creatorSession=session;return buildPreviewProfile()}, selected(state){_state=state;return starterEquippedCosmetics()} });
`, { window: win });
win.getPortraitFighters=()=>[{id:'M',speciesId:'mao-ao',gender:'male'}];
win.randomPortraitProfileSeeded=(_rng,fighters)=>({fighter:fighters[0],bodyColors:{}});
const state={appearance:{...appearance,cosmetics:{},bodyColors:{}},equippedCosmetics:[],appliedDyes:{}};
assert.equal(fixture.build(state,null,null,null).pantsPresentation.appearance.primaryHex,'#FFF0CC');
const dyes=win.SCRATCHBONES_CONFIG.game.dyes.catalog;
const primary=dyes.find(d=>d.id==='dye:CLOTH:dusty_green_blue'), secondary=dyes.find(d=>d.id==='dye:CLOTH:brown');
for(const id of ['pants_basic','draped_pants','layered_skirt']){
  const selected={...state,equippedCosmetics:[id]};
  const p=fixture.build(selected,primary.id,secondary.id,null).pantsPresentation;
  const item=fixture.makeClothingItem(catalog.find(i=>i.id===id),{...primary.color,hex:primary.hex,label:primary.label,dyeId:primary.id},{...secondary.color,hex:secondary.hex,label:secondary.label,dyeId:secondary.id});
  assert.equal(p.garmentId,id);
  assert.equal(p.appearance.primaryHex,item.colorA.hex);
  assert.equal(p.appearance.secondaryHex,item.colorB?.hex || item.colorA.hex, id + ' preview uses exactly the saved dye channels');
  assert.equal(fixture.selected(selected)[0],id);
}
const groom=fixture.build({...state,previewGearInventory:{clothing:{pants:woven}}},null,null,{cosmeticsOnly:true}).pantsPresentation;
assert.equal(groom.garmentId,'draped_pants');
assert.equal(groom.appearance.primaryHex,'#abcdef');
assert(read('docs/js/onboarding-character-creation-redesign.js').includes('profile?.pantsPresentation'));
{
 // The real leg adapter is isolated from GPU geometry construction so swaps, updates and teardown run without WebGL.
 const rendererSource = read('docs/js/pants-garment-renderer.js');
 const adapterStart=rendererSource.indexOf('  function attachToLegs('), adapterEnd=rendererSource.indexOf('  // Dye/weave inputs',adapterStart);
 const events=[]; // Records one native update and one garment update per live leg handle.
 const attach=(_three,{legHandle,garmentId,appearance})=>({
   garmentId,appearance,disposed:false,
   update(){events.push('pants:'+garmentId);},
   dispose(){if(this.disposed)return;this.disposed=true;if(legHandle.pants===this)legHandle.pants=null;},
   setAppearance(next){this.appearance=next;return Promise.resolve(true);},
   setOverlayMask(mask){events.push('mask:'+mask);}
 });
 const api=vm.runInNewContext(rendererSource.slice(adapterStart,adapterEnd)+';({attachToLegs,syncPresentation});',{attach,boundLegHandles:new WeakSet()});
 const legs={update(){events.push('legs');return 7;},dispose(){events.push('leg-dispose');}};
 const cream={garmentId:'pants_basic',appearance:{primaryHex:'#FFF0CC'}}, draped={garmentId:'draped_pants',appearance:{primaryHex:'#111111'}};
 const first=api.syncPresentation({},legs,cream), update=legs.update, dispose=legs.dispose;
 const second=api.syncPresentation({},legs,draped);
 assert(first.disposed);
 assert.equal(legs.update,update);
 assert.equal(legs.dispose,dispose);
 const dyed={...draped,appearance:{primaryHex:'#222222'}};
 assert.equal(api.syncPresentation({},legs,dyed),second);
 assert.equal(second.appearance.primaryHex,'#222222');
 assert.equal(legs.update(),7);
 assert.deepEqual(events,['legs','pants:draped_pants']);
 api.syncPresentation({},legs,null);
 assert(second.disposed);
 assert.equal(legs.pants,null);
 api.syncPresentation({},legs,cream);
 legs.dispose();
 assert.equal(legs.pants,null);
 assert.equal(events.filter(x=>x==='leg-dispose').length,1);
}
console.log('Starter clothing eligibility, visual-only pants defaults, and wardrobe lifecycle passed.');
