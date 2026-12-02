#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/js/compendium-discovery.js','utf8');
const notices = [], saves = [];
const player = {};
const w = {
  __hobunjiPlayerProfile: {characterId:'a'}, __hobunjiGameStarted:true,
  ResourceSystem: {AFFLICTIONS:{burningHealth:{name:'Burning Health'}, weightlessStamina:{name:'Weightless Stamina'}, pactHealth:{name:'Pact Health'}, soulweightedHealth:{name:'Soulweighted Health'}}, TIMED_DEBUFFS:{exposed:{name:'Exposed'}}},
  Combat:{deps:{player}},
  CharacterMetaSave:{schedule: value=>saves.push(value)},
  RewardReadout:{enqueueDiscovery: value=>notices.push(value), clearDiscoveries:()=>{notices.length=0;}},
  EnchantmentSystem:{DEFINITIONS:{burning:{}, ancestralSight:{grantAffliction:{id:'weightlessStamina'}}, blackBargain:{grantAffliction:{id:'pactHealth'}}}, cleanWeaponState:r=>r},
  CreatureGenetics:{genotypeTraits:()=>({colors:[{id:'base',color:'#112233'},{id:'secondary',color:'#445566'}],patterns:[{id:'visible',label:'Stripe',enabled:true,color:'#445566'},{id:'carrier',label:'Hidden',enabled:false,color:'#778899'}]})},
  SCRATCHBONES_CONFIG:{game:{livestock:{itemKinds:{wolfBaby:'gar-wolf'}}}}
};
const context = vm.createContext({window:w, localStorage:{getItem:()=>null}});
vm.runInContext(fs.readFileSync('docs/js/compendium-lore-data.js','utf8'),context);
// Give an authored entry a nonblank description without modifying the shipped catalog.
w.CompendiumLoreData.find(row=>row.title==='Spearhead').description='A test description.';
vm.runInContext(source,context);
const api = w.CompendiumDiscovery;
const state = ()=>JSON.parse(JSON.stringify(api.snapshot()));
api.playerEffect({},'burningHealth');
assert.equal(api.hasEffect('burningHealth'),false,'enemy effects do not reveal player statuses');
api.playerEffect(player,'burningHealth');
api.playerEffect(player,'burningHealth');
assert.equal(notices.filter(n=>n==='Burning Health').length,1);
assert.equal(api.hasEffect('burningHealth'),true);
api.masteryOption({quickBonusDebuff:{id:'exposed'}},true);
assert.equal(api.hasEffect('exposed'),true);
api.gearChanged({tools:{enemy:false},weaponEnchantments:{enemy:{base:['ancestralSight']}}});
assert.equal(api.hasEffect('weightlessStamina'),false);
api.gearChanged({tools:{owned:true},weaponEnchantments:{owned:{base:['ancestralSight']}}});
assert.equal(api.hasEffect('weightlessStamina'),true);
api.gearChanged({tools:{owned:true},weaponEnchantments:{owned:{base:[],flourishes:{tap1:'blackBargain'}}}});
assert.equal(api.hasEffect('pactHealth'),true,'Black Bargain grants Pact Health');
assert.equal(api.hasEffect('soulweightedHealth'),false,'Black Bargain must not reveal another enchantment’s affliction');
api.dialogue("I picked up a leaf and hurt my tooth in the hollow.");
assert.equal(state().lore.length,0,'common nouns must not unlock proper-noun entries');
api.dialogue("Spearhead warned me about the Harlyao Ghost Army.");
api.dialogue("The Ghost Army, again.");
assert.deepEqual(state().lore,['Spearhead','Harlyao Ghost Army']);
assert.equal(api.loreEntries().find(r=>r.title==='Spearhead').description,'A test description.');
assert.equal(api.loreEntries().find(r=>r.title==='Harlyao Ghost Army').description,w.CompendiumLoreData.find(r=>r.title==='Harlyao Ghost Army').description);
assert.ok(!api.loreEntries().some(r=>r.title==='Kenkari'),'authored lore remains hidden until discovered');
const actor={creatureKey:'gar-wolf',def:{label:'Gar-wolf'},genotype:{},areaId:'forest',health:20,x:3,y:0,avatarRef:{group:{visible:true,position:{x:0,y:0,z:0}}}};
assert.equal(api.scanWildlife,undefined,'there is no proximity discovery API');
api.wildlifeCombat(actor,{});
assert.equal(Object.keys(state().wildlife).length,0,'AI combat is not discovery');
api.wildlifeCombat(actor,player);
const seen=state().wildlife['gar-wolf'];
assert.deepEqual(seen.patterns,['Stripe']);
assert.deepEqual(seen.primary,['#112233']);
assert.deepEqual(seen.secondary,['#445566']);
const before=saves.length;
api.wildlifeCombat(player,actor);
api.wildlifeLoot(actor);
assert.equal(saves.length,before,'repeat interactions cannot save or notify');
const second={...actor,creatureKey:'grehlr',def:{label:'Grehlr'}};
api.wildlifeCombat(player,second);
assert.ok(state().wildlife.grehlr,'incoming attacks teach the attacker');
api.wildlifeLoot({...actor,creatureKey:'puktuk',def:{label:'Puktuk'}});
assert.ok(state().wildlife.puktuk,'butchering teaches the actual specimen');
api.offspring('wolfBaby',{});
api.offspring('tzatzulEgg',null);
assert.ok(state().wildlife.tzatzul,'successful egg acquisition teaches species without inventing coat colors');
assert.deepEqual(state().wildlife.tzatzul.primary,[]);
api.offspring('ordinaryEgg',{});
assert.equal(Object.keys(state().wildlife).length,4);
// Older coats can express a secondary pigment without an explicit secondary-gene chip.
w.CreatureGenetics.genotypeTraits=()=>({colors:[{id:'base',color:'#102030'}],patterns:[{label:'Spot',enabled:true,color:'#aabbcc'},{label:'Beard',enabled:true,color:'#102030'},{label:'Carrier',enabled:false,color:'#ffffff'}]});
api.wildlifeLoot({...actor,creatureKey:'pingdort'});
assert.deepEqual(state().wildlife.pingdort.secondary,['#aabbcc']);
assert.deepEqual(state().wildlife.pingdort.patterns,['Spot','Beard']);
w.RewardReadout.enqueueDiscovery=()=>{throw Error('HUD unavailable');};
api.dialogue('Kenkari');
assert.ok(state().lore.includes('Kenkari'),'HUD failure cannot lose a discovery');
assert.match(api.debugSnapshot().lastError,/HUD unavailable/);
// A species can be encountered before a late-mounted visual identity is assigned.
const bird={creatureKey:'tzatzul',def:{diet:'predator'}};
api.wildlifeCombat(bird,player);
bird.tzatzulIdentity={tintHex:'#334455'};
api.wildlifeLoot(bird);
assert.deepEqual(state().wildlife.tzatzul.primary,['#334455']);
const saved=state();
w.__hobunjiPlayerProfile={characterId:'b'};
assert.equal(api.hasEffect('burningHealth'),false);
assert.equal(state().lore.length,0);
w.__hobunjiPlayerProfile={characterId:'a',compendiumDiscoveries:saved};
assert.equal(api.hasEffect('burningHealth'),true);
assert.deepEqual(state().wildlife['gar-wolf'],seen);
// Adjectival mentions and saved former keys resolve to the same canonical lore entries.
w.__hobunjiPlayerProfile={characterId:'c',compendiumDiscoveries:{lore:['Naoungine','Tothal','Hronal','Kanthic','Ohthic','Kanth']}};
api.seedOwned({}, {}, {});
assert.deepEqual(state().lore,["Nao'ung",'Tothus','Hronus','Kanth','Ohth']);
assert.deepEqual(Array.from(w.__hobunjiPlayerProfile.compendiumDiscoveries.lore),state().lore);
w.__hobunjiPlayerProfile={characterId:'d'};
api.dialogue("Nao'ungine, Tothal, Hronal, Kanthic and Ohthic.");
assert.deepEqual(state().lore,["Nao'ung",'Tothus','Hronus','Kanth','Ohth']);
api.dialogue("Nao’ung, Tothus, Hronus, Kanth and Ohth.");
assert.equal(state().lore.length,5);
assert.equal(api.discoverLore('unknown title'),false);
assert.equal(api.discoverLore('Harugasirri Highlands'),true);
assert.equal(api.discoverLore('Harugasirri Highlands'),false);
assert.match(api.loreEntries().find(r=>r.title==='Harugasirri Highlands').description,/Nestled in the very corner of Northern Tanka/);
w.__hobunjiPlayerProfile={characterId:'e',isWorldOwner:true};
w.OpeningStoryCutscene={readProgress:()=> 'pending'};
api.seedOwned({}, {}, {});
assert.equal(state().lore.length,0);
w.OpeningStoryCutscene={readProgress:()=> 'complete'};
api.seedOwned({}, {}, {});
assert.deepEqual(state().lore,['Harugasirri Highlands']);
assert.equal(notices.length,0,'existing owners receive silent backfill');
console.log('Compendium discovery ledger passed.');
