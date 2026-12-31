#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict'); // Exercises production modules and authored layouts.
const fs = require('node:fs'); // Loads the exact shipped files.
const vm = require('node:vm'); // Isolated calendar, inventory, and save state.
const town = JSON.parse(fs.readFileSync('docs/config/maps/hobunji_hollow_town.map.json')); // Authored base and five complete variants.
const load = (context, name) => vm.runInContext(fs.readFileSync(`docs/js/${name}.js`, 'utf8'), context, { filename: name }); // Shared production loader.
let civilDay = 1, year = 1155, time = 100, area = 'town', blocked = false; // Deterministic world/civil calendar and action state.
let hour=12, suspended=false; // Serving tables follow the ordinary evening schedule; other festival fixtures keep noon.
let rejectOfferingSave = false; // Inject a failed canonical write without faking the offering logic.
let position = { c: 0, r: 0 }, saved = 0, dancing = false, duelQuest = null, costume = null; // Observable runtime boundaries.
const festivalScheduleOverrides = new Map(); // Captures real FestivalSystem destination providers for weekday/daytime host tests.
const inventory = { meal: 3, keepsake: 2, gold: 500, forbidden: 1, wine: 0 }; // Inventory totals must agree with tracked quality.
const defs = { meal: { label: 'Feast dish', isCookedFood: true }, keepsake: { label: 'Carved stone' }, gold: { label: 'Gold' }, forbidden: { label: 'Quest item', isQuestItem: true }, wine: { label: 'Wine' } }; // Realistic narrow item metadata.
const buckets = { meal: { 1: 1, 3: 1, 5: 1 }, keepsake: { 2: 1, 5: 1 } }; // Exact mixed-quality stacks.
const npcs = [{ id: 'friend', name: 'Friend', homeId: 'inn' }, { id: 'newfriend', homeId: 'temple' }, { id: 'farfriend', homeId: 'elsewhere' }, { id: 'deadfriend', homeId: 'hatayap_clan_deceased' }, { id: 'spearhead_unumanuk', homeId: 'unumanuk_household' }, { id: 'father_hunundi_hodu', homeId: 'temple' }]; // Includes remote and unavailable records.
const favors = { friend: 120, newfriend: 119, farfriend: 160, deadfriend: 200 }; // Forty Favor per heart, matching NpcFavorBalance.
const deltas = []; // Records actual favor mutations, not UI promises.
const window = { InventoryStacks: { MAX_TOTAL: 9999 }, DialogueContent: { getNpcDlgState: id => ({ favor: favors[id] || 0 }), adjustNpcFavor: (id, amount, reason) => deltas.push({ id, amount, reason }) }, NpcGifting: { isItemGiftable: ({ key }) => !!defs[key] }, NpcWardrobe: { registerAppearanceDecorator: (id, fn) => { costume = fn; }, slotForCosmetic: id => id.includes('hood') ? 'hood' : 'body', refreshWalkerAppearance() {} }, NpcScheduling: { registerTargetOverride(id, provider) { festivalScheduleOverrides.set(id, provider); } }, EffectBuffBar: { registerProvider() {}, refresh() {} }, FestivalUI: { close() {}, update() {} }, SocialActionWheel: { startDance: () => (dancing = true), stopDance: () => { dancing = false; }, getDebug: () => ({ dancing }) }, MusicMinigame: { beginPlayerSession() {} }, HobunjiDrunkGameplayBridge: { isAlcoholDef: def => def.label === 'Wine' }, CombatTutorial: { active: () => false, start: quest => { duelQuest = quest; return true; } } }; // Public integrations; production festival logic itself is not mocked.
const context = vm.createContext({ window, document: { hidden: false }, performance: { now: () => time }, console }); // No browser or network needed.
load(context, 'festival-calendar'); load(context, 'map-layout-system');
vm.runInContext(fs.readFileSync('docs/config/scratchbones-config.js', 'utf8'), context); // Actual catalog.
window.DyeSystem = { getCatalog: () => window.SCRATCHBONES_CONFIG.game.dyes.catalog, getById: id => window.SCRATCHBONES_CONFIG.game.dyes.catalog.find(dye => dye.id === id), toClothingColor: dye => dye ? {...dye.color,hex:dye.hex,dyeId:dye.id,label:dye.label} : null }; // Catalog adapter for real color classification.
load(context, 'item-traits');
window.CalendarSystem = { isInitialized: () => true, monthNumber: () => Math.floor((civilDay - 1) / 28) + 1, dayOfMonth: () => (civilDay - 1) % 28 + 1, aotYearNumber: () => year, getHour: () => hour, currentWeekdayName: () => 'Anan' }; // Assigned after MapLayoutSystem so its real civil bridge isn't installed around a stub.
window.CookingSystem = {
  registerCookedDefinition: (key, def) => { defs[key] = { ...def, isCookedFood: true }; },
  recordItemQuality: (key, stars, count) => { (buckets[key] ||= {})[stars] = (buckets[key]?.[stars] || 0) + count; },
  availableQualityEntries: key => Object.entries(buckets[key] || {}).filter(([, count]) => count > 0).map(([stars, count]) => ({ stars: Number(stars), count })),
  consumeQuality: (key, stars, count) => { if (!(buckets[key]?.[stars] >= count) || !(inventory[key] >= count)) return false; buckets[key][stars] -= count; inventory[key] -= count; return true; },
};
window.AlchemySystem = { RECIPE_DEFS: { healing: { id: 'healing', useMode: 'drink', traits: { drive: 'restore' } } }, ensureRecipeItemDef: (id, tier) => { const key = `${id}_${tier}`; defs[key] = { label: 'Potent healing' }; return key; } }; // Existing potion definition/grant contract.
load(context, 'festival-potluck-contest'); load(context, 'festival-offering-ritual'); load(context, 'festival-system');
let heldChoice=null; // The ordinary held-item selection drives direct meal contribution.
window.CookingSystem.peekLowestQuality=key=>key==='meal'?3:key==='grehlrBaby'?2:undefined; // Babies' stars are keyed by species item, not specific genotype.
const mealServices=new Map(); // Captures providers while the separate table-system regression exercises real targeting.
window.FurnitureTableSystem={registerService:(id,provider)=>mealServices.set(id,provider)};
const api = window.FestivalSystem, calendar = window.FestivalCalendar; // Production APIs under test.
api.init({ getHeldMealChoice:()=>heldChoice, inventory, getItemDefs: () => defs, getNpcs: () => npcs, getWalkers: () => npcs.map(rec => ({ rec, area: 'town' })), getTownMap: () => town, getArea: () => area, getPlayerTile: () => position, getDecorSize: key => ({ fw: key === 'tableLong' ? 4 : key === 'rug' ? 2 : 1, fd: key === 'rug' ? 2 : 1 }), isBlocked: () => blocked, isFestivalSuspended:()=>suspended, refresh() {}, save: () => { if (rejectOfferingSave) return false; saved++; return true; }, toast() {}, grantMask: () => true, tellStory: () => ({ ok: true }) });
function visit(id, type) {
  hour=17; // Within every ordinary festival gathering, including Hachutukara's evening window.
  const def = calendar.get(id); // Move time and feet to the real authored interaction anchor.
  civilDay = calendar.ordinal(def.month, def.day);
  if(id==='gorkunash'&&type==='potluck')return {id:'gorkunash_feast',activity:{type:'potluck'},directMeal:true};
  const prop = api.activityProps().find(p => p.activity.type === type);
  assert(prop, `${id} has working ${type} anchor`);
  position = { c: prop.col + (prop.key === 'tableLong' ? 2 : prop.key === 'rug' ? 1 : .5) + (prop.postX || 0), r: prop.row + (prop.key === 'rug' ? 1 : .5) + (prop.postZ || 0) };
  return prop;
}
function perform(prop, data = {}) { if(prop.directMeal){heldChoice=data;return mealServices.get('gorkunash-feast').onAction('obj_contribute_meal',{placement:{service:{kind:'meal'}}});} return api.perform(prop.activity.type, { propId: prop.id, ...data }); }
// Every festival has exactly seven days and a complete, automatically selected editable layout.
for (const festival of calendar.festivals) {
  const start = calendar.ordinal(festival.month, festival.day);
  for (let offset = 0; offset < 7; offset++) {
    assert.equal(calendar.forOrdinal(start + offset)?.id, festival.id);
    const active = window.MapLayoutSystem.getEffectiveMapData(town, { dateOrdinal: start + offset, minutes: 720, weekday: 'Anan' });
    assert.equal(active.activeLayoutId, `festival_${festival.id}`);
    if(['gorkunash','five_blossoms'].includes(festival.id)) {
      const serviceId=festival.id==='gorkunash'?'gorkunash-feast':'five-blossoms-feast'; // Distinct service, shared interaction model.
      assert(active.decor.some(p=>p.serviceId===serviceId),festival.id+' has a real serving table');
      assert(active.decor.some(p=>p.festivalLocale?.kind==='dance'),festival.id+' has a movable paired-dance floor');
      assert(!active.decor.some(p=>p.activity?.type==='welcome'),festival.id+' has no activity board');
    } else if(festival.id==='hachutukara') { assert(!active.decor.some(p=>p.activity),'no activity anchor'); assert(active.decor.some(p=>p.festivalLocale?.kind==='dance')); assert(active.decor.some(p=>p.festivalLocale?.kind==='bandstand')); } else for (const type of festival.activities) assert(active.decor.some(p => p.activity?.type === type), festival.id+'/'+type+' missing');
    assert.strictEqual(active.transitions, town.transitions, 'all exits stay unchanged');
    assert.strictEqual(active.buildings, town.buildings, 'all original buildings stay open');
    assert.strictEqual(active.routes, town.routes, 'all original roads stay unchanged');
  }
  assert.notEqual(calendar.forOrdinal(start - 1)?.id, festival.id);
  assert.notEqual(calendar.forOrdinal(start + 7)?.id, festival.id);
}
assert.equal(calendar.festivals.reduce((count, festival) => count + 7, 0), 35);
const normalDay = window.MapLayoutSystem.getEffectiveMapData(town, { dateOrdinal: 1 });
assert.equal(normalDay.activeLayoutId, 'default', 'ordinary date must leave festival layout');
assert.equal(normalDay.decor.length, town.decor.length, 'normal day restores authored base decor without retired floating signs');
assert(!normalDay.decor.some(prop => prop.festivalLocale || prop.festivalLocaleParent || prop.activity?.type === 'welcome'), 'festival-only dressing must not persist on an ordinary day');
// Test the actual region/calendar conversion; visual months must not move regional seasons.
const actualCalendar = vm.createContext({ window: {}, THREE: { Color: class { setHSL() { return this; } } }, console });
load(actualCalendar, 'calendar-system');
const cs = actualCalendar.window.CalendarSystem;
assert.equal(cs.seasonForDay(calendar.ordinal(9, 14) - 84).name, 'Deadgrass');
assert.equal(cs.seasonForDay(calendar.ordinal(9, 15) - 84).name, 'Longpour');
assert.equal(cs.seasonForDay(calendar.ordinal(5, 8) - 84).name, 'Stormtide');
// Gift thresholds, remote friends, capacity rejection, exactly-once persistence, and annual renewal.
let prop = visit('mountaindawn', 'gifts');
load(context, 'npc-interaction-policy');
const sleepingFriend = { rec: npcs[0], _bedLieActive: true }; // Same eligible friend, but asleep.
assert.equal(api.npcRewardAction(sleepingFriend), null);
assert.equal(api.receiveNpcReward(sleepingFriend, 'festival_npc_gift').ok, false);
assert.equal(api.claimed('gift:friend'), false);
sleepingFriend._bedLieActive = false;
assert(api.npcRewardAction(sleepingFriend), 'festival gift action returns after waking');
assert.equal(api.giftMultiplier(), 2);
assert.equal(perform(prop, { npcId: 'newfriend' }).ok, false);
assert.equal(perform(prop, { npcId: 'deadfriend' }).ok, false);
inventory.healing_2 = 9998;
assert.equal(perform(prop, { npcId: 'friend' }).ok, false);
assert.equal(api.claimed('gift:friend'), false);
inventory.healing_2 = 0;
assert.equal(perform(prop, { npcId: 'friend' }).ok, true);
assert.equal(inventory.healing_2, 2);
assert.equal(perform(prop, { npcId: 'friend' }).ok, false);
assert.equal(perform(prop, { npcId: 'farfriend' }).ok, true, 'eligible friends outside town also have a gift');
const snapshot = api.serialize(); api.restore(snapshot);
assert.equal(perform(prop, { npcId: 'friend' }).ok, false, 'reload does not reset annual claims');
year++; assert.equal(perform(prop, { npcId: 'friend' }).ok, true, 'next year gives a new gift');
// Potluck consumes the selected quality, grants everyone the announced reward, and rejects stale/malformed choices.
prop = visit('gorkunash', 'potluck');
assert.equal(api.giftMultiplier(), 1);
assert.equal(api.feastMenu().length,7,'six rotating NPC pots and one player pot are present for all seven days');
assert.equal(api.feastMenu()[6].id,'reserved','the seventh pot is empty until a player enters');
assert.equal(perform(prop, { key: 'meal', stars: 4 }).ok, false);
assert.equal(inventory.meal, 3);
assert.equal(perform(prop, { key: 'meal', stars: 5 }).ok, true);
assert.equal(inventory.meal, 2); assert.equal(buckets.meal[1], 1); assert.equal(buckets.meal[5], 0);
assert.equal(api.feastMenu()[6].score,5,'old cooked foods still score from their known quality');
assert.equal(deltas.filter(d => d.reason === 'festival_potluck').length, 0, 'entry itself gives no guaranteed favor; only winning the judged contest rewards residents');
assert.equal(api.serialize().potluckContests[`${year}:gorkunash`].favorAwarded, false, 'new contest remains awaiting its seven-day result');
assert.equal(perform(prop, { key: 'meal', stars: 1 }).ok, false);
// The game supplies only the held key; CookingSystem supplies its selected tier.
year++;
assert.equal(perform(prop, { key: 'meal' }).ok, true);
assert.equal(buckets.meal[3], 0, 'donation consumes the selected tier');
assert.equal(api.feastMenu().length,7,"another year's festival retains the seven physical pots");
assert.equal(buckets.meal[1], 1, 'unselected tier survives');
// Offerings validate choice before consumption, persist exact quality, and expire after one full year.
prop = visit('tzizkhanash', 'offering');
// Quality buckets belong to an item key, not to an individual lineage. Cross-product rows would double-count babies.
inventory.grehlrBaby=3; // Two inheritable bloodlines, three living animals.
defs.grehlrBaby={label:'Grehlr Baby',tags:['Baby','Livestock']}; // Registered hatchable item used only by this offering test.
buckets.grehlrBaby={2:1,5:2}; // Two quality tiers must not create six selectable animals.
window.SCRATCHBONES_CONFIG.game.livestock.itemKinds.grehlrBaby='grehlr'; // Preserve the actual dye catalog for later mask tests.
const lineageA={base:{color:'#aabbcc'},sizeClass:'small'}; // Distinguishes the first saved genome.
const lineageB={base:{color:'#ddeeff'},sizeClass:'medium'}; // Distinguishes the other two genetically identical animals.
window.LivestockItemGenotypePersistence={groupsFor:(key,count)=>key==='grehlrBaby' && count===3
  ? [{variant:'gene-a',count:1,genotype:lineageA},{variant:'gene-b',count:2,genotype:lineageB}]:null};
const animalEntries=api.qualityChoices('offering').filter(entry=>entry.key==='grehlrBaby');
assert.deepEqual(Array.from(animalEntries,entry=>entry.variant),['gene-a','gene-b'],
  'the ancestor screen lists one row per saved genome instead of a combined species stack');
assert.deepEqual(Array.from(animalEntries,entry=>entry.count),[1,2],
  'identical animals share their real counts, while different genotypes never merge');
assert.deepEqual(Array.from(animalEntries,entry=>entry.stars),[2,2],
  'a shared next-available quality tier prevents fabricating variant-specific quality data');
assert(animalEntries.every(entry=>entry.sharedQuality===true),
  'the UI acknowledges that item-wide stars are not associated with individual animals');
assert.equal(api.offeringPreview('grehlrBaby',2,'gone'),null,
  'stale genotypes cannot preview or sacrifice a different animal');

assert(!api.qualityChoices('offering').some(entry => ['gold', 'forbidden'].includes(entry.key)));
assert.equal(perform(prop, { key: 'keepsake', stars: 0, stat: 'madeup' }).ok, false);
assert.equal(inventory.keepsake, 2);
const shrinePreview=api.offeringPreview('keepsake',5);
assert.equal(shrinePreview.stat,'treasureFortune','a keepsake grants focused treasure fortune, not a generic relationship increase');
assert.equal(shrinePreview.level,3,'ordinary five-star keepsake gets no unmeasured scarcity bonus');
rejectOfferingSave = true;
const previousBlessing = api.serialize().blessing;
assert.equal(perform(prop,{key:'keepsake',stars:5}).ok,false,'failed persistence must not claim a successful offering');
assert.equal(inventory.keepsake,2,'a rejected offering refunds its inventory unit');
assert.equal(buckets.keepsake[5],1,'a rejected offering refunds the exact quality');
assert.equal(api.claimed('offering'),false,'a rejected offering remains retryable');
assert.deepEqual(api.serialize().blessing,previousBlessing,'the prior blessing survives a rejected offering');
rejectOfferingSave = false;
assert.equal(perform(prop, { key:'keepsake',stars:5,stat:'speed' }).ok,true,
  'an obsolete client-supplied stat cannot override the item-derived blessing');
assert.equal(inventory.keepsake,1);
assert.equal(api.fortuneMultiplier('treasureFortune'),1.27,'three levels of treasure fortune multiply cache mastery odds by the tuned nine percent each');
assert.equal(api.fortuneBonus('fishingFortune'),0,'unrelated fortune probabilities never change');
assert.equal(api.blessingMultiplier('goodwill'),1,'new fortunes cannot grant unrelated old positive Favor buffs');
const blessingSave=api.serialize();
assert.equal(blessingSave.blessing.sourceItem,'keepsake');
assert.equal(blessingSave.blessing.stat,'treasureFortune');
api.restore(blessingSave); assert.equal(api.fortuneMultiplier('treasureFortune'),1.27);
const receipt = blessingSave.claims[year+':tzizkhanash'].offering;
assert.equal(blessingSave.activeOfferingEvent,year+':tzizkhanash','the actual replacement event is persisted');
assert.equal(receipt.expiresDay,blessingSave.blessing.expiresDay,'annual receipt preserves the exact expiration');
const futureReceipt = {...receipt,stat:'miningFortune'}; // A carried future-year sandbox claim need not be the most recent offering.
api.restore({...blessingSave,blessing:null,claims:{...blessingSave.claims,[(year+1)+':tzizkhanash']:{offering:futureReceipt}}});
assert.equal(api.serialize().blessing.stat,'treasureFortune','recover the active receipt instead of a higher festival year');
assert.equal(api.serialize().blessing.expiresDay,receipt.expiresDay,'missing blessing recovers without extending its date');
assert.equal(api.fortuneMultiplier('treasureFortune'),1.27);
const oldReceipt = JSON.parse(JSON.stringify(blessingSave)); delete oldReceipt.claims[year+':tzizkhanash'].offering.expiresDay;
api.restore({...oldReceipt,blessing:null}); assert.equal(api.serialize().blessing,null,'ambiguous old claim cannot invent an expiry');
api.restore(blessingSave);
year++;civilDay--;assert.equal(api.fortuneMultiplier('treasureFortune'),1.27,'year-crossing date retains the 336-day buff');
civilDay++;assert.equal(api.fortuneMultiplier('treasureFortune'),1,'fortune expires after 336 calendar days');
api.restore({...blessingSave,blessing:null}); assert.equal(api.serialize().blessing,null,'expired receipt cannot resurrect a blessing');
api.restore({ blessing: { stat: 'goodwill', level: 3, expiresDay: year*336+calendar.ordinal(7,22) + 10 } });
assert.equal(api.blessingMultiplier('goodwill'),1.15,'older ancestor blessings still restore with their original meaning');
api.restore({ blessing: { stat: 'speed', level: 'broken', expiresDay: Infinity } }); assert.equal(api.blessingMultiplier('speed'), 1);
// Hachutukara has no activity UI. Ordinary Talk owns annual gifts; masks stay render copies.
Object.assign(context.document,{documentElement:{dataset:{}},addEventListener(){}}); // Real pattern and weaving modules in the headless fixture.
load(context,'pattern-authoring'); load(context,'clothing-weaving-system');
civilDay=calendar.ordinal(1,22);hour=17;position={c:30,r:30};
npcs[0].gifts={liked:['hueBlue','hueGreen','muted','dark','bright'],disliked:['hueRed'],hated:['hot']}; // Muted preferences must remain respected.
const original={id:'friend',equippedCosmetics:['old_hood','robe'],appliedDyes:{MASK:'old',TORSO:'untouched'},appearance:{speciesId:'mao-ao',bodyColors:{__hobunjiWovenClothing:[{slot:'mask',weaving:{}},{slot:'torso',weaving:{}}]}}};
const dressed=costume(original);assert.notStrictEqual(dressed,original);assert.deepEqual(original.equippedCosmetics,['old_hood','robe']);
assert(dressed.equippedCosmetics.some(id=>id.startsWith('festivalmask_')));
const maskChannels = Object.keys(dressed.appliedDyes).filter(key=>key.startsWith('MASK')); // A/B plus authored C accent.
assert.equal(maskChannels.length,dressed.equippedCosmetics.includes('festivalmask_grehlr')?3:2);
assert.equal(new Set(maskChannels.map(key=>dressed.appliedDyes[key])).size,maskChannels.length);
assert.equal(window.DyeSystem.getById(dressed.appliedDyes.MASK).group,'varnish','wooden primary is independent of color preferences');
const allowedMaskWood = new Set(['amber','warm_brown','reddish_brown','dark_brown','gray_brown','near_black'].map(shade=>'dye:VARNISH:'+shade)); // Expected medium-to-dark generated mask palette.
const originalMaskYear = year; // Restore fixture calendar after sampling seeded costume rolls.
for (let offset=0;offset<24;offset++) {
  year=originalMaskYear+offset;
  assert(allowedMaskWood.has(costume(original).appliedDyes.MASK),'worn festival mask never rolls light wood');
}
year=originalMaskYear;
assert(window.ClothingDyeGroups.palette('varnish').some(dye=>dye.id==='dye:VARNISH:pale_tan'),'light finishes remain craftable');
assert.equal(window.ClothingDyeGroups.defaultFor('varnish').id,'dye:VARNISH:honey','starter finish remains unchanged');
for (const key of maskChannels.filter(key=>key!=='MASK')) {
  const tags=window.ItemTraits.colorTraitsForHsv(window.ItemTraits.resolveHsv(dressed.appliedDyes[key]));
  assert(tags.every(tag=>npcs[0].gifts.liked.includes(tag)),'all dye classifications are liked');
  assert(tags.includes('muted')&&!tags.includes('hot'),'hated saturation excluded');
}
assert.deepEqual(costume(original).appliedDyes,dressed.appliedDyes,'repeatable palette');
assert.equal(original.appliedDyes.MASK,'old','canonical wardrobe unchanged');
assert.equal(dressed.appliedDyes.TORSO,'untouched');
assert.equal(original.appearance.bodyColors.__hobunjiWovenClothing.length,2);
assert.equal(dressed.appearance.bodyColors.__hobunjiWovenClothing.length,2,'old mask weaving replaced without removing torso weaving');
const wornWeaving = avatar => avatar.appearance.bodyColors.__hobunjiWovenClothing.find(item=>item.slot==='mask').weaving; // Actual NPC rendering descriptor.
const maskPattern = weaving => Object.values(weaving.layers)[0].pattern; // Exactly one patterned wooden layer.
const authoredRoots = JSON.parse(fs.readFileSync('docs/config/patterns/pattern_winding_roots.json','utf8'));
const wornPattern = maskPattern(wornWeaving(dressed));
assert.equal(wornPattern.repoPatternId, authoredRoots.id);
assert.equal(wornPattern.motifUrl, authoredRoots.motifPng);
assert.equal(wornPattern.frameRandomBaseScale, authoredRoots.settings.frameScale);
assert(wornPattern.frameScale >= authoredRoots.settings.frameScale * .4 - .0001 && wornPattern.frameScale <= authoredRoots.settings.frameScale + .0001);
assert(wornPattern.frameRotationDeg >= 0 && wornPattern.frameRotationDeg <= 360);
assert.equal(wornWeaving(dressed).crossDyePatterns,true);
assert.deepEqual(wornWeaving(costume(original)),wornWeaving(dressed),'portrait refresh never rerolls framing');
const frames = new Set(); // Distinct years must not reuse a single authored frame.
for (let offset=0;offset<24;offset++) {
  year=originalMaskYear+offset;
  const pattern=maskPattern(wornWeaving(costume(original)));
  frames.add(pattern.frameScale+':'+pattern.frameRotationDeg);
}
year=originalMaskYear;
assert(frames.size>1,'festival framing varies across years');
// Cold and warm repository caches must yield the same authored, portable snapshot.
const coldWeaving = wornWeaving(costume(original));
window.RepoPatternLibrary = {getCachedById:id=>id===authoredRoots.id?{...authoredRoots.settings,repoPatternId:id,motifUrl:'https://example.invalid/docs/'+authoredRoots.motifPng}:null};
assert.deepEqual(wornWeaving(costume(original)),coldWeaving,'warming the catalog cannot change a worn mask or bake a host URL into it');
delete window.RepoPatternLibrary;
const {patternInkHexForLayer,resolvePatternHex} = window.ClothingWeavingSystem.__test; // Actual renderer ink routing.
const testedMaskIds = new Set(); // Four consecutive character codes cover all four mask selections.
for (let i=0;i<4;i++) {
  const rec={id:'mask-probe-'+i,homeId:'elsewhere'};
  npcs.push(rec);
  try {
    const avatar=costume({id:rec.id,equippedCosmetics:[],appearance:{bodyColors:{}}});
    const maskId=avatar.equippedCosmetics.find(id=>id.startsWith('festivalmask_'));
    assert(maskId,'visiting NPC receives a mask');
    testedMaskIds.add(maskId);
    const descriptor=avatar.appearance.bodyColors.__hobunjiWovenClothing.find(item=>item.slot==='mask');
    const config=JSON.parse(fs.readFileSync('docs/config/cosmetics/clothes/masks/'+maskId+'.json','utf8'));
    const [role]=Object.keys(descriptor.weaving.layers);
    assert.equal(Object.keys(descriptor.weaving.layers).length,1);
    assert.equal(config.palette.layers[role],'A','only authored varnished wood is patterned, including swapped Gar-wolf');
    assert.equal(window.ClothingWeavingSystem.patternStackForLayer(descriptor.weaving,role)[0].repoPatternId,'winding_roots');
    assert.equal(patternInkHexForLayer(descriptor.weaving,role,config.palette.layers[role],resolvePatternHex(descriptor.colorA),resolvePatternHex(descriptor.colorB),resolvePatternHex(descriptor.colorC)),resolvePatternHex(descriptor.colorB),'paint dye is the motif ink');
    for (const otherRole of Object.keys(config.palette.layers).filter(key=>key!==role)) assert.equal(window.ClothingWeavingSystem.patternStackForLayer(descriptor.weaving,otherRole).length,0,'accent/eyes/paint stay unchanged');
  } finally { npcs.pop(); }
}
assert.equal(testedMaskIds.size,4,'all four authored festival masks tested');
const visiting={id:'farfriend',equippedCosmetics:['robe'],appearance:{speciesId:'mao-ao'}};
const visitorCostume=costume(visiting); // Unseeded visitors receive vivid fallback dyes.
assert(visitorCostume.equippedCosmetics.some(id=>id.startsWith('festivalmask_')),'visiting NPC wears a mask too');
assert(visitorCostume.appliedDyes.MASK&&visitorCostume.appliedDyes.MASK_B);
assert.notEqual(visitorCostume.appliedDyes.MASK,visitorCostume.appliedDyes.MASK_B);
assert.equal(window.DyeSystem.getById(visitorCostume.appliedDyes.MASK).group,'varnish');
assert(window.ItemTraits.colorTraitsForHsv(window.ItemTraits.resolveHsv(visitorCostume.appliedDyes.MASK_B)).includes('hot'));
const donor={rec:npcs[0],area:'town',root:{position:{x:30,z:30}}};
suspended=true;assert.strictEqual(costume(original),original,'flood suspension removes costumes');assert.equal(api.greetHachutukara(donor),false,'suspended festival does not grant masks');suspended=false;
assert.equal(api.actionButton(),null);assert.equal(api.activityProps().length,0);assert.equal(api.npcRewardAction(donor),null);
assert.equal(api.perform('duel',{propId:'festival_hachutukara_18'}).ok,false);assert.equal(duelQuest,null);
hour=14.99;assert.equal(api.greetHachutukara(donor),false);assert.strictEqual(costume(original),original);
let receivedMask; // Capture the actual physical gift rather than the legacy ID-only grant.
window.EquipmentPanel={grantPackClothing:article=>{receivedMask=article;return {uid:'gift-mask'};}};
hour=15;assert.equal(api.greetHachutukara(donor),true);assert.equal(inventory.festivalSweet,3);assert.equal(buckets.festivalSweet[5],3);assert.equal(defs.festivalSweet.foodEffects.strength,20);
assert(allowedMaskWood.has(receivedMask.colorA.dyeId),'received physical gift uses medium-to-dark wood');
assert.equal(window.DyeSystem.getById(receivedMask.colorB.dyeId).group,'cloth');
assert.equal(maskPattern(receivedMask.weaving).repoPatternId,'winding_roots');
assert.notDeepEqual(maskPattern(receivedMask.weaving),wornPattern,'gift rolls its own framing independently of the worn mask');
assert.deepEqual(Object.keys(receivedMask.weaving.layers),[receivedMask.cosmeticId==='festivalmask_gar-wolf'?'trim':'base']);
delete window.EquipmentPanel;
assert.equal(api.greetHachutukara(donor),false);assert.equal(api.receiveNpcReward(donor,'festival_npc_sweet').ok,false);
const tradeDye = window.DyeSystem.getCatalog().find(dye=>{const tags=window.ItemTraits.colorTraitsForHsv(window.ItemTraits.resolveHsv({dyeId:dye.id,hex:dye.hex}));return (dye.group || 'cloth') === 'cloth' && tags.length && tags.every(tag=>npcs[0].gifts.liked.includes(tag));}); // An actually liked color.
let tradeItem={uid:'trade-mask',cosmeticId:'festivalmask_gar-wolf',slot:'mask',label:'Gar Wolf Festival Mask',colorA:window.DyeSystem.toClothingColor(window.ClothingDyeGroups.defaultFor('varnish')),colorB:window.DyeSystem.toClothingColor(tradeDye),colorC:window.DyeSystem.toClothingColor(tradeDye),weaving:{layers:{base:{pattern:{patternLabel:'Festival weave'}}}}};
const oldGifting = window.NpcGifting; // Load the production reaction scoring, then restore existing fixture for later festival tests.
delete window.NpcGifting; load(context,'npc-gifting');
window.EquipmentPanel={festivalMaskForTrade:()=>tradeItem,exchangeFestivalMask:(uid,article)=>{if(uid!==tradeItem?.uid)return false;tradeItem={...article,uid};return true;}};
assert(api.socialOptionsFor(donor).some(option=>option.id==='trade-masks'));
favors.friend=79;assert.equal(api.tradeMask(donor).ok,false,'requires at least two hearts');
favors.friend=80;const disliked=window.DyeSystem.getCatalog().find(dye=>window.ItemTraits.colorTraitsForHsv(window.ItemTraits.resolveHsv({dyeId:dye.id,hex:dye.hex})).includes('hot')&&window.ItemTraits.colorTraitsForHsv(window.ItemTraits.resolveHsv({dyeId:dye.id,hex:dye.hex})).includes('hueRed'));
const likedCopy=tradeItem;tradeItem={...tradeItem,colorB:window.DyeSystem.toClothingColor(disliked),colorC:window.DyeSystem.toClothingColor(disliked)};
assert.equal(api.tradeMask(donor).ok,false,'unliked colors rejected');
tradeItem=likedCopy;const beforeTrade=costume(original);assert.equal(api.tradeMask(donor).ok,true);
assert.equal(tradeItem.cosmeticId,beforeTrade.equippedCosmetics.find(id=>id.startsWith('festivalmask_')));
assert.equal(tradeItem.colorA.dyeId,beforeTrade.appliedDyes.MASK);
assert.deepEqual(tradeItem.weaving,wornWeaving(beforeTrade),'trading receives the exact visible generated frame');
assert.equal(costume(original).appliedDyes.MASK,likedCopy.colorA.dyeId,'NPC now wears offered dye');
api.restore(api.serialize());assert.equal(costume(original).appliedDyes.MASK,likedCopy.colorA.dyeId,'trade survives reload');
assert.deepEqual(JSON.parse(JSON.stringify(costume(original).appearance.bodyColors.__hobunjiWovenClothing.find(item=>item.slot==='mask').weaving)),likedCopy.weaving,'woven pattern follows the exchanged mask after reload');
assert.equal(api.tradeMask(donor).ok,true,'trade back');assert.deepEqual(JSON.parse(JSON.stringify(tradeItem.weaving)),likedCopy.weaving,'returned Pack mask retains its pattern');
donor._bedLieActive=true;assert(!api.socialOptionsFor(donor).some(option=>option.id==='trade-masks'),'sleeping NPC gets no mask-trade offer');assert.equal(api.tradeMask(donor).ok,false,'stale mask trade cannot wake a sleeper');delete donor._bedLieActive;
favors.friend=120;window.NpcGifting=oldGifting;delete window.EquipmentPanel;
assert.equal(api.greetHachutukara({...donor,rec:npcs[1],root:{position:{x:100,z:100}}}),false);
hour=22;assert.equal(api.greetHachutukara({...donor,rec:npcs[1]}),false);assert.strictEqual(costume(original),original);assert.strictEqual(costume(visiting),visiting,'visitor restores ordinary clothing at closing');
// Five Blossoms is a static buffet and free-form dancing; the board cannot grant an old flat Favor reward.
civilDay=calendar.ordinal(9,15);hour=17;
assert.equal(api.actionButton(),null,'Five Blossoms has no activity board');
const fixedMenu=JSON.stringify(api.feastMenu().map(dish=>({id:dish.id,label:dish.label,effects:dish.foodEffects}))); // The whole week shares the same prepared food and buffs.
assert.equal(api.feastMenu().length,7);
assert(api.feastMenu().every(dish=>dish.id.startsWith('blossoms:')),'every pot is filled without contributions');
civilDay+=3;
assert.equal(JSON.stringify(api.feastMenu().map(dish=>({id:dish.id,label:dish.label,effects:dish.foodEffects}))),fixedMenu,'the buffet never rotates');
assert.equal(api.claimed('dance'),false,'old marked-dance Favor reward is gone');
// Uung is the seventh weekday; a completed blossom hunt should not strand Father Hunundi in his temple.
const host = npcs.find(npc => npc.id === 'father_hunundi_hodu'); // The real festival scheduler sees a temple resident, not a special test-only actor.
const festivalTarget = festivalScheduleOverrides.get('festivals'); // Registered by production FestivalSystem.init.
assert.equal(typeof festivalTarget,'function');
let blossomReady = false; // Simulates the real quest's five packed key items.
window.FestivalBlossomHunt = {menuStatus:()=>({ready:blossomReady})};
civilDay = calendar.ordinal(9,21); hour = 8; // Last Feast day is Uung; the evening gathering has not begun.
assert.equal(api.festival()?.id,'five_blossoms');
assert.equal(api.festivalHours(),false);
assert.equal(festivalTarget(host),null,'before collecting all blossoms Hunundi keeps his ordinary morning routine');
blossomReady = true;
const morningHost = festivalTarget(host); // The host should be findable in town even before dinner opens.
assert.equal(morningHost?.area,'town');
assert.equal(morningHost?.activity,'receiving the Five Blossoms');
const festivalStage = window.MapLayoutSystem.getEffectiveMapData(town,{dateOrdinal:civilDay,minutes:8*60,weekday:'Uung'})
  .decor.find(piece=>piece.key==='festivalStage'&&piece.festivalLocale?.kind==='bandstand'); // The same movable stage used by the crown ceremony.
assert(festivalStage,'Uung Feast layout includes its bandstand');
assert(Math.hypot(morningHost.c-festivalStage.col,morningHost.r-festivalStage.row)<6,'the hand-in meeting is near the authored stage');
// NPC pathfinding (not just general terrain checks) must reject crowded festival furniture.
const blockedHostCells = new Set(); // Models a bandstand whose nearby tiles are occupied by festival props.
for(let dr=-2;dr<=2;dr++)for(let dc=-2;dc<=2;dc++)
  blockedHostCells.add((morningHost.c+dc)+','+(morningHost.r+dr));
let hostCollisionChecks = 0; // Counts narrow NPC walkability probes so this test exercises the real collision API.
window.NpcPathfinding = {isNpcTileWalkable(area,col,row){
  assert.equal(area,'town','host probes use the actual town area');
  hostCollisionChecks++;
  return !blockedHostCells.has(col+','+row);
}};
const clearPlazaHost = festivalTarget(host);
assert(clearPlazaHost,'a clear plaza spot beyond the nearest two tile rings should still be found');
assert.equal(Math.max(Math.abs(clearPlazaHost.c-morningHost.c),Math.abs(clearPlazaHost.r-morningHost.r)),3,
  'the host expands to a collision-clear tile only when the nearby bandstand is obstructed');
assert(!blockedHostCells.has(clearPlazaHost.c+','+clearPlazaHost.r),'never route Hunundi into an occupied stage tile');
assert(hostCollisionChecks>9,'the NPC pathfinder is consulted rather than a general canStandAt fallback');
window.NpcPathfinding = {isNpcTileWalkable:()=>false};
assert.equal(festivalTarget(host),null,'fully blocked plaza does not assign an impossible NPC target');
window.NpcPathfinding = null; // Restores the no-pathfinder editor/test fallback for independent festival checks.
hour = 17;
assert.equal(festivalTarget(host)?.activity,'receiving the Five Blossoms','Hunundi remains findable during feast hours');
civilDay = calendar.ordinal(9,22); hour = 8;
assert.equal(festivalTarget(host),null,'the special attendance ends with the festival');
civilDay = calendar.ordinal(5,8); hour = 17;
assert.equal(festivalTarget(host),null,'Gorkunash still sends Hunundi out of town');
blossomReady = false; window.FestivalBlossomHunt = null; // Restore test defaults for subsequent independent festival checks.
// Remembrance is a real interrupted/completed local observance, not a no-op menu item.
area='town'; // The preceding stale-action assertion deliberately left the player in the farm.
prop = visit('tzizkhanash', 'remembrance');
assert.equal(perform(prop).ok,true);
const favorBeforeRemembrance=deltas.length; // Completion grants an annual reward, entering the circle does not.
for(let i=0;i<59;i++){time+=200;api.update();}
assert.equal(api.claimed('remembrance'),false,'no reward before twelve full seconds');
time+=400;api.update();
assert.equal(api.claimed('remembrance'),true,'Tzizkhanash remembrance completes in the world');
assert(deltas.length>favorBeforeRemembrance,'completed remembrance rewards the player for joining');
year++;prop=visit('tzizkhanash','remembrance');
assert.equal(perform(prop).ok,true);
position.c+=10;time+=200;api.update();
assert.equal(api.diagnostics().remembrance,null,'leaving a remembrance locale cancels completion');
assert.equal(api.claimed('remembrance'),false,'canceled observance cannot claim its reward');
// Music now uses normal participation, not the obsolete marked-activity claim.
civilDay=calendar.ordinal(9,15);hour=17;time+=1000;api.update();
assert.equal(api.actionButton(),null,'music does not resurrect an activity prompt');
assert.equal(api.claimed('music'),false,'old music completion reward is gone');
// Hachutukara's social Fun survives reload, caps once per event, and cannot steal the later Gorkunash payout.
year++;civilDay=calendar.ordinal(1,22);hour=17;api.restore({});time+=1000;api.update();
const hEvent=year+':hachutukara:friend',gEvent=year+':gorkunash:friend';
assert.equal(api.addFestivalFun('friend',96),96);
api.restore(api.serialize());assert.equal(api.addFestivalFun('friend',1),0,'reloading cannot reset Hachutukara cap');
const beforeH=deltas.length;civilDay++;time+=1000;api.update();
assert.equal(api.serialize().festivalFunPaid[hEvent],19.2);assert.equal(deltas.slice(beforeH).filter(d=>d.reason==='festival_fun_rollover').reduce((n,d)=>n+d.amount,0),19.2);
civilDay=calendar.ordinal(5,8);time+=1000;api.update();assert.equal(api.addFestivalFun('friend',25),25);
const beforeG=deltas.length;api.restore(api.serialize());civilDay++;time+=1000;api.update();
assert.equal(api.serialize().festivalFunPaid[gEvent],5);assert.equal(api.serialize().festivalFunPaid[hEvent],19.2);
assert.equal(deltas.slice(beforeG).filter(d=>d.reason==='festival_fun_rollover').reduce((n,d)=>n+d.amount,0),5);
civilDay=calendar.ordinal(1,22);hour=17;year++;position={c:30,r:30};
inventory.festivalSweet=9998;
assert.equal(api.greetHachutukara(donor),false,'missing physical grant cannot consume the annual mask claim through an ID-only fallback');
assert.equal(api.claimed('mask'),false);
let retryArticle; // Capture the exact physical reward on failed and successful grant attempts.
window.EquipmentPanel={grantPackClothing:article=>{retryArticle=JSON.stringify(article);return null;}};
assert.equal(api.greetHachutukara(donor),false,'rejected Pack insertion leaves the mask retryable');
assert.equal(api.claimed('mask'),false);
window.EquipmentPanel.grantPackClothing=article=>{
  assert.equal(JSON.stringify(article),retryArticle,'retry does not reroll the gifted mask');
  assert.equal(maskPattern(article.weaving).repoPatternId,'winding_roots');
  return {...article,uid:'retry-gift-mask'};
};
assert.equal(api.greetHachutukara(donor),true,'free patterned mask may still fit');
assert.equal(api.claimed('mask'),true);
assert.equal(api.claimed('sweet:friend'),false,'full bag never consumes candy claim');
delete window.EquipmentPanel;
inventory.festivalSweet=0;assert.equal(api.greetHachutukara(donor),true);assert.equal(api.claimed('sweet:friend'),true);
assert.equal(inventory.festivalSweet,3);assert.equal(api.greetHachutukara(donor),false);
// Actual cooked-food engine, not the festival inventory stub.
{
  let foodHour=17;const foodInventory={festivalSweet:3},foodDefs={},inventoryItems=[];
  const candyWindow={CalendarSystem:{isInitialized:()=>true,getRawClock:()=>({rawDay:Math.floor(foodHour/24),time01:foodHour%24/24}),getHour:()=>foodHour%24}};
  const foodContext=vm.createContext({window:candyWindow,document:{getElementById:()=>({})},console});
  load(foodContext,'cooking-system');
  const cooking=candyWindow.CookingSystem;
  cooking.init({ITEM_DEFS:foodDefs,inventory:foodInventory,inventoryItems,clampInventoryStack(){},refreshItemScroll(){},buildInventoryGrid(){},refreshActionBar(){},saveMemberWorldData(){}});
  cooking.registerCookedDefinition('festivalSweet',api.SWEET_DEFINITION);cooking.recordItemQuality('festivalSweet',5,3);
  assert.equal(cooking.eat('festivalSweet',5).ok,true);assert.equal(foodInventory.festivalSweet,2);
  for(const [key,value] of Object.entries(api.SWEET_DEFINITION.foodEffects))assert.equal(cooking.getFoodEffectStacks(key),value);
  assert.equal(cooking.getSpeedMultiplier(),1.2);assert.equal(cooking.getStaminaRegenMultiplier(),1.8);
  foodHour+=12;const midCandy=cooking.serialize();cooking.restore(midCandy);
  assert.equal(cooking.getFoodEffectStacks('strength'),20);assert.equal(cooking.availableQualityEntries('festivalSweet')[0].count,2);
  foodHour+=11.99;assert.equal(cooking.getFoodEffectStacks('strength'),20);
  foodHour+=.02;assert.equal(cooking.getFoodEffectStacks('strength'),0);assert.equal(foodInventory.festivalSweet,2);
}
defs.festivalSweet.foodEffects={vigor:1};assert.equal(api.refreshSavedCandy(),true);assert.equal(defs.festivalSweet.foodEffects.strength,20);assert.equal(inventory.festivalSweet,3);
console.log('Festival calendars, buffs, fixed Five Blossoms menu, annual rewards, Hachutukara save and remembrance passed.');
