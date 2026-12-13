'use strict';
const fs=require('node:fs');
const assert=require('node:assert/strict');
(function runChecks(load,assert,logger){
  const noop=()=>{};
  let activeWeapon='hatchet', activeItem=null, held=null;
  const profile={characterId:'A'};
  let meta={characters:[{id:'A'},{id:'B'}]};
  const events={}; // Capture actual player-ready hydration handlers in registration order.
  const document={addEventListener(name,fn){(events[name]??=[]).push(fn);},querySelector:()=>null,getElementById:()=>null};
  const storage={getItem:key=>key==='hobunjiSaveMeta'?JSON.stringify(meta):null,setItem:(key,value)=>{if(key==='hobunjiSaveMeta')meta=JSON.parse(value);}};
  const window={Combat:{deps:{currentWeaponKey:()=>activeWeapon,currentComboAbilityId:()=> 'swingCombo'}},CookingSystem:{init:noop},EquipmentPanel:{init:noop},MeleePoseSpacing:{},WeaponToolStances:{init:noop},__hobunjiPlayerProfile:profile,dispatchEvent:noop};
  const globals={window,document,localStorage:storage,requestAnimationFrame:fn=>fn(),CustomEvent:class{},Event:class{},console:logger};
  for(const p of ['combo-maneuvers.js','combat-loadout.js'])load('docs/js/combat/'+p,globals);
  window.Combat.abilities.register('exhaustCutter',{label:'Quick Attack',category:'quickAttack',slotFamily:'tap'});
  load('docs/js/combat/technique-scrolls.js',globals);
  const api=window.TechniqueScrolls, combo=window.ComboManeuvers, loadout=window.Combat.loadout;
  const inventory={}, ITEM_DEFS={}, inventoryItems=[]; // Actual generated items and stack consumption.
  window.CookingSystem.init({inventory,ITEM_DEFS,inventoryItems,getHeldMode:()=> 'item',getActiveInventoryItem:()=>activeItem,clampInventoryStack:noop,refreshItemScroll:noop,buildInventoryGrid:noop,refreshActionBar:noop,saveMemberWorldData:noop,showToast:noop});
  window.EquipmentPanel.init({inventory,getManualHeldItem:()=>held,setManualHeldItem:value=>{held=value;}});
  assert(api.allComboManeuverManuals().length===11,'11 manual-only items');
  assert(api.allManuals().length===1,'ordinary manual pool excludes maneuvers');
  assert(api.rollManualKey({random:()=>0})===api.manualKeyForAbility('exhaustCutter'),'ordinary drops unchanged');
  const key=api.manualKeyForAbility('comboWhirl');
  assert(ITEM_DEFS[key]?.combatManualAbilityId==='comboWhirl','canonical manual metadata');
  assert(!loadout.setComboManeuver('followUp','comboWhirl'),'locked selection rejected');
  inventory[key]=2;activeItem={key,...ITEM_DEFS[key]};
  assert(api.consumeManual(),'reading the owned manual unlocks it');
  assert(inventory[key]===1&&api.isUnlocked('comboWhirl'),'one consumed, permanently learned');
  assert(!api.consumeManual()&&inventory[key]===1,'duplicate not consumed');
  assert(!loadout.setComboManeuver('opener','comboWhirl'),'wrong role rejected');
  assert(loadout.setComboManeuver('followUp','comboWhirl'),'learned role can be equipped');
  assert(!loadout.setSlot('tap2','comboWhirl')&&!loadout.setSlot('hold1','comboWhirl')&&!loadout.setSlot('tap2','comboWhirl','mounted'),'manual-only IDs excluded from other actions');
  activeWeapon='dagger';
  assert(loadout.getComboManeuvers()[1]===combo.defaults[1],'weapon B independent default');
  assert(loadout.setComboManeuver('followUp','comboWhirl'),'global lesson works on dagger');
  activeWeapon='hatchet';
  assert(loadout.getComboManeuvers()[1]==='comboWhirl','weapon A choice survives swap');
  assert(api.unlockAbility('exhaustCutter'),'learn existing Quick Attack');
  assert(loadout.setSlot('tap2','exhaustCutter'),'equip existing Quick Attack');
  assert(loadout.getComboManeuvers()[1]==='comboWhirl','ordinary slot edit preserves combo choices');
  const saved=JSON.parse(JSON.stringify(meta.characters[0])); // Roundtrip canonical local storage.
  assert(saved.combatTechniqueUnlocks.includes('comboWhirl')&&saved.combatLoadout.hatchet.comboManeuvers[1]==='comboWhirl','both unlock and equipped choices persisted');
  function ready(data){window.__hobunjiPlayerProfile=data;for(const fn of events.hobunjiPlayerReady)fn({detail:data});}
  ready({characterId:'B'});
  assert(!api.isUnlocked('comboWhirl')&&loadout.getComboManeuvers().join()===combo.defaults.join(),'new character cannot inherit lessons');
  ready(saved);
  assert(api.isUnlocked('comboWhirl')&&loadout.getComboManeuvers()[1]==='comboWhirl','reload restores selection');
  assert(loadout.getSlot('tap2')==='exhaustCutter','ordinary action restored');
  ready({...saved,combatLoadout:{hatchet:{tap2:'comboWhirl',comboManeuvers:['comboWhirl','comboTripleStrike','comboCyclone']}}});
  assert(loadout.getSlot('tap2')===null,'invalid imported action rejected');
  assert(loadout.getComboManeuvers().join()===combo.defaults.join(),'wrong-role/unlearned selections revert to defaults');
})((path,globals)=>new Function(...Object.keys(globals),fs.readFileSync(path,'utf8'))(...Object.values(globals)),(value,message)=>assert.ok(value,message),console);
console.log('custom combo manual consumption, action gating and character persistence OK');
