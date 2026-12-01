#!/usr/bin/env node
'use strict';
// Regression: Garanki's three-stone exchange, world-persistent diggable vault,
// fixed zero-puzzle interior, bird decal path, and proximity signal.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = name => fs.readFileSync('docs/js/' + name + '.js', 'utf8'); // Authoritative shipped modules, never copied logic.
for (const name of ['key-item-system','delvers-guild-story','ruin-sites','dev-random-ruin-interior-map','delvers-vault-signal']) {
  new vm.Script(source(name), {filename:name+'.js'}); // Check parser compatibility for every new runtime seam.
}

// The actual Guild module sees the same live quest and inventory adapters game.js provides.
(async () => {
  let world = {delversGuild:{invited:true,member:true,trusted:true}}; // Shared world story store persists quest phases.
  const quests = {}; // TasksPanel's actual kind/status/progress shape is reused.
  const inventory = {}; // Story keys no longer occupy ordinary material Pack stacks.
  const defs = {}, items = [], scenes = [], toasts = []; // Inventory catalog, cutscenes, and diagnostics from the real code.
  let saves = 0; // Ensures every physical transfer persists.
  const profile = {worldId:'story-vault-world',characterId:'player',isWorldOwner:true};
  let meta = {characters:[{id:'player',gearInventory:{keyItems:[]}}],worlds:[{id:'story-vault-world',keyItems:[]}]}; // Persistent save owners for real KeyItemSystem.
  const storage = {getItem:key=>key==='hobunjiSaveMeta'?JSON.stringify(meta):null,setItem:(key,value)=>{if(key==='hobunjiSaveMeta')meta=JSON.parse(value);}}; // Simulated browser storage.
  const window = {
    __hobunjiPlayerProfile:profile,__hobunjiGameStarted:true,localStorage:storage,
    OpeningStoryCutscene:{
      getStory:()=>world,
      updateStory:(_profile,patch)=>{world={...world,...patch};return true;},
    },
    ArtifactCollection:{unlocked:()=>true,value:()=>4},
    LocalDBOverrides:{loadDatabase:async()=>({npcs:[{id:'garanki_gabu'}]})},
    AuthoredCutsceneRuntime:{
      async run(scene,callbacks) {
        scenes.push(scene);
        const key = scene.title.includes('Talisman') ? 'talisman_final' : 'vault_report_final';
        callbacks.onDialogueContinue(scene.stages.find(stage=>stage.id===key));
      },
    },
    TasksPanel:{render(){}},DoorstepVisits:{registerProvider(){}},
    DevCompanion:{registerStateProvider(){}},
    RuinSites:{syncMapMarkers(){}},setTimeout:callback=>callback(),__farmLog(){},
  };
  const context = vm.createContext({window,document:{addEventListener(){}},console});
  vm.runInContext(source('key-item-system'),context);
  vm.runInContext(source('delvers-guild-story'),context);
  const guild = window.DelversGuild; // This is the production API tested by the real dialogue handoff.
  for(const id of ['delversStone','azgarlu_key_stone','nanahi_key_stone','imlao_key_stone']) assert.equal(window.KeyItemSystem.grant(id).ok,true); // Three defeated lich rewards + member license.
  guild.bindInventoryDeps({ITEM_DEFS:defs,inventoryItems:items,inventory,
    saveMemberWorldData(){saves++;},buildInventoryGrid(){},showToast(message){toasts.push(message);}});
  guild.bindQuestDeps({getQuestProgress:()=>quests});
  guild.syncQuest();
  assert.equal(quests[guild.QUEST_ID].progress.ready,true);
  assert.equal(guild.dialogueTree().id,'garanki_talisman_handoff');
  assert.equal(await guild.runHandoff('assemble'),true);
  assert.equal(guild.hasTalisman(),true);
  assert.equal(window.KeyItemSystem.has(guild.TALISMAN_KEY),true);
  assert(guild.KEY_STONES.every(key=>!window.KeyItemSystem.has(key.id)));
  assert.equal(Object.keys(inventory).length,0,'no story keys in material inventory');
  assert.equal(guild.grantKeyStone('azgarlu'),false,'the same guardian cannot re-award a consumed quest component');
  window.KeyItemSystem.revoke(guild.TALISMAN_KEY); // Simulate a crash after story phase changed but before key persistence.
  inventory[guild.TALISMAN_KEY] = 1; // Older saves may also contain the talisman as a normal Pack stack.
  inventory.azgarlu_key_stone = 1; // Stale pre-assembly material components must not survive handoff.
  assert.equal(guild.restoreTalisman(),true,'saved search phase must recover the physical talisman on reload');
  assert.equal(inventory[guild.TALISMAN_KEY],undefined,'talisman migration must clear its obsolete Pack stack');
  assert.equal(inventory.azgarlu_key_stone,undefined,'assembly clears obsolete material components');
  assert.equal(window.KeyItemSystem.has(guild.TALISMAN_KEY),true);
  assert.equal(guild.vaultPhase(),'search');
  assert.match(quests[guild.QUEST_ID].progress.objective,/Western Slope/);
  assert.equal(await guild.runHandoff('assemble'),false); // A second handoff cannot silently mint a new talisman.
  assert.equal(window.KeyItemSystem.has(guild.TALISMAN_KEY),true);

  assert.equal(guild.saveVaultSite({zoneId:guild.VAULT_ZONE,col:24,row:26,cycle:3,revealed:false}),true);
  assert.equal(guild.uncoverVault(),true);
  assert.equal(guild.investigateVault(),true);
  assert.equal(guild.vaultPhase(),'report');
  assert.match(quests[guild.QUEST_ID].progress.objective,/Return to Garanki/);
  assert.equal(guild.dialogueTree().nodes[0].choices[0].label,'--explain what you saw--'); // Ordinary NPC dialogue uses choices/label; options/text is reserved for authored cutscenes.
  assert.equal(guild.dialogueTree().nodes[0].choices[1].actions[0].pool,'garankiEnchanting','vault report dialogue keeps the confiscated-items inventory accessible');
  assert.equal(await guild.runHandoff('report'),true);
  assert.equal(window.KeyItemSystem.has(guild.TALISMAN_KEY),false);
  assert.equal(guild.vaultPhase(),'complete');
  assert.equal(quests[guild.QUEST_ID].status,'complete');
  assert.equal(await guild.runHandoff('report'),false);
  assert.equal(scenes.length,2);
  assert(scenes[1].stages.some(stage=>String(stage.text).includes('bird footprints')));
  assert(saves>=3); // Quest objective/status changes still persist via the authoritative member adapter.

  // A separate RuinSites instance gets only its own infrastructure and the real
  // DelversGuild-style world-scoped site protocol, not a precomputed hole.
  let year = 1, phase = 'inactive', site = null; // Emulates a Tothal Shift without clearing world quest state.
  const zone = 'map_western_slope', trench = 'trench';
  const grid = () => Array.from({length:55},()=>Array.from({length:55},()=>({type:'grass',water:0})));
  let zoneScene = {grid:grid(),cols:55,rows:55,scene:null};
  zoneScene.grid[15][15].type='path'; // Force the candidate picker to offer a non-diggable road first.
  zoneScene.grid[16][16].type='stream'; // Waterway type must be rejected even without a water flag.
  const zones = new Map([[zone,zoneScene]]);
  const layouts = new Map([[zone,{objects:[],dens:[],buildings:[],localeInstances:[]}]]);
  const story = {
    vaultPhase:()=>phase,hasTalisman:()=>true,vaultSite:()=>site,
    saveVaultSite:newSite=>{site=newSite;return true;},
    uncoverVault:()=>{site={...site,revealed:true};return true;},
  };
  const ruinWindow = {THREE:{},RuinSiteLocales:{CATEGORY:'ruin_entrance',
    hashString(text){let n=2166136261;for(const char of text)n=Math.imul(n^char.charCodeAt(0),16777619)>>>0;return n;}},
    AuthoredFurniture:{load:()=>Promise.resolve({})},
    WildTreasure:{syncZoneInteractivity(){}},DelversGuild:story,
    WildernessObjectFootprints:require('../docs/js/wilderness-object-footprints.js')};
  const localStorage = {getItem:()=>null,setItem(){}};
  const siteContext = vm.createContext({window:ruinWindow,localStorage,setTimeout:fn=>fn(),console});
  vm.runInContext(source('wilderness-placement-rules'),siteContext);
  vm.runInContext(source('ruin-sites'),siteContext);
  const sites = ruinWindow.RuinSites;
  sites.init({_zoneScenes:zones,_zoneLayouts:layouts,tothalWorldId:()=>profile.worldId,
    currentTothalYear:()=>year,TileType:{TRENCH:trench,GRASS:'grass',WEEDS:'weeds',PATH:'path',STREAM:'stream',ROCK:'rock',RAMP:'ramp'},
    findZoneFlatEmptyTiles:()=>year===1?[{col:15,row:15},{col:16,row:16},{col:20,row:23},{col:25,row:26},{col:30,row:30}]:[{col:35,row:36}],
    getCurrentArea:()=>zone,showToast(){},refreshActionBar(){}});
  phase='search'; // Init performs a normal marker sync; activate the quest afterward to test a truly unassigned vault.
  assert.equal(sites.knownBuriedReservations(zone).length,0,'camp reservation query cannot create a new story vault');
  assert.equal(site,null);
  assert.equal(sites.storyVaultSite().col,20);
  assert.equal(site.revealed,false);
  zoneScene.grid[23][20].type='path'; // Simulate a legacy world whose saved entrance is underneath a road.
  assert.equal(sites.storyVaultSite().col,25,'same-cycle blocked entrance must repair without waiting for a Shift');
  assert.equal(site.row,26);
  assert.equal(site.cycle,1);
  assert.equal(site.revealed,false);
  assert.equal(zoneScene.grid[23][20].type,'path','repair must not excavate or overwrite the road');
  assert.equal(sites.storyVaultSite().col,25,'valid repaired save stays put');
  assert.equal(sites.knownBuriedReservations(zone)[0].col,25,'read-only query returns the existing hidden vault');
  const oldLayout=layouts.get(zone),camp={id:'legacy-camp',site:{x:25,y:26,w:1,h:1}};
  ruinWindow.WildernessObjectFootprints.reserveTemporaryLocale(oldLayout,camp);
  assert.equal(sites.storyVaultSite().col,30,'legacy camp overlap repairs the vault even if the runtime tile is still grass');
  assert.equal(zoneScene.grid[26][25].type,'grass','repair does not dig or bulldoze the campsite');
  ruinWindow.WildernessObjectFootprints.releaseTemporaryLocale(oldLayout,camp);
  zoneScene.grid[30][30].type=trench;
  zoneScene.grid[30][30].water=.5; // A flooded excavation is still the correct dig site.
  ruinWindow.WildTreasure.syncZoneInteractivity(zone); // Exactly the normal post-dig terrain callback.
  assert.equal(site.revealed,true);
  assert(layouts.get(zone).localeInstances.some(entry=>entry.localeId==='garanki_story_vault'));
  sites.registerWorkspace(zone,{localeInstances:[]}); // The original registered terrain belongs to year one.
  year=2;
  assert.equal(sites.storyVaultSite(),null,'old active grid must not generate a new-cycle vault');
  sites.registerWorkspace(zone,{localeInstances:[]});
  assert.equal(sites.storyVaultSite(),null,'new layout registration does not make the old scene current');
  zones.set(zone,zoneScene={grid:grid(),cols:55,rows:55,scene:null});
  assert.equal(sites.storyVaultSite().col,35);
  assert.equal(site.revealed,true);
  assert.equal(zoneScene.grid[36][35].type,trench); // Excavated locale stays open when the world shifts.
  phase='complete';
  sites.syncMapMarkers();
  assert.equal(sites.storyVaultSite(),null);
  assert(!layouts.get(zone).localeInstances.some(entry=>entry.localeId==='garanki_story_vault'));

  // The fixed interior uses the real ruin renderer's building-scene slot,
  // but never calls V50, never rolls a puzzle, and never registers the
  // fractured great door as a collision blocker.
  class Node {
    constructor() {
      this.children=[];this.parent=null;this.userData={};this.visible=true;this.name='';
      this.position={set(){}};
      this.rotation={x:0,y:0,z:0};
      this.scale={set(){},setScalar(){}};
    }
    add(...nodes){for(const n of nodes){n.parent=this;this.children.push(n);}}
    remove(n){this.children=this.children.filter(child=>child!==n);n.parent=null;}
    traverse(fn){fn(this);for(const child of this.children)child.traverse(fn);}
  }
  class Mesh extends Node {constructor(geometry,material){super();this.isMesh=true;this.geometry=geometry;this.material=material;}}
  const T={Group:Node,Scene:Node,Mesh,BoxGeometry:class{},PlaneGeometry:class{},MeshBasicMaterial:class{
    constructor(raw){Object.assign(this,raw);}
  },Box3:class{},Color:class{},DoubleSide:2,SRGBColorSpace:'srgb'};
  let area=zone, imageSource=null;
  const buildingScenes=new Map(),player={x:22*32,y:23*32,vx:0,vy:0};
  const DS={clearScope(){},registerSurface(){},sampleSupport:()=>({id:'floor',y:0}),addBeforeRenderClient(){}};
  let shaftMounts=0; // Tests the fixed vault's additional composed hub without requiring three.js or GPU geometry.
  const ShaftHub={
    compose({originX,originZ}){
      const grid={cols:1,rows:1,baseY:0,
        colToX:col=>originX+col,rowToZ:row=>originZ+row,
        xToCol:x=>Math.floor(x-originX),zToRow:z=>Math.floor(z-originZ),
        inBounds:(col,row,level)=>col===0&&row===0&&level===0,
        floorLevelAt:()=>0,yToLevel:()=>0};
      return {ok:true,grid,entrance:{col:0,row:0}};
    },
    mount(hub,{DevRandomRuin}){
      shaftMounts++;
      DevRandomRuin.registerShaftGrid('shaft-hub',hub.grid,()=>{});
      return {floors:1,surfaces:3};
    },
  };
  const RuinShaftConnector={
    connect({ruin}){
      shaftMounts++;
      ruin.shaftHub=true;
      ruin.shaftConnection={physical:true,floorCount:4,length:3,totalWingsPlanned:4,braziersPlanned:4};
      ruin.shaftConnectorCleanup=()=>{};
      return {plan:{floorCount:4},route:{ok:true}};
    },
  }; // The story-vault unit fixture asserts connector wiring; full geometry is covered by test-shaft-hub.js.
  const ruinRuntimeWindow={
    DynamicSurfaces:DS,DevSpawner:{init(){}},GridTileAccessors:{init(){}},
    DevRandomRuinTileOccupancy:{},DevRandomRuinSolvability:{},
    DelversGuild:{hasTalisman:()=>true,vaultPhase:()=> 'search'},ShaftHub,RuinShaftConnector,
  };
  const areaDeps={player,TILE:32,getCurrentArea:()=>area,setCurrentArea:id=>{area=id;},
    startSceneTransition:callback=>callback(),getActiveScene:()=>buildingScenes.get(area)?.scene||null,
    showToast(){},refreshActionBar(){},closeMenu(){},_snapCameraTarget(){},setCurrentBuildingMapId(){},
    TileType:{GRASS:'grass',ROCK:'rock'}};
  class ImageStub {set src(src){imageSource=src;}} // We test path/orientation, not browser PNG decoding in Node.
  const runtimeContext=vm.createContext({window:ruinRuntimeWindow,document:{readyState:'loading',addEventListener(){},getElementById(){return null;}},
    THREE:T,performance:{now:()=>1000},Image:ImageStub,localStorage:{getItem:()=>null},setTimeout,console});
  vm.runInContext(source('dev-random-ruin-interior-map'),runtimeContext);
  ruinRuntimeWindow.GridTileAccessors.init({_buildingScenes:buildingScenes});
  ruinRuntimeWindow.DevSpawner.init(areaDeps);
  const ruin=ruinRuntimeWindow.DevRandomRuin;
  assert.equal(await ruin.generateStoryVault({returnAnchor:{area:zone,x:player.x,y:player.y}}),true);
  const current=ruin.getRuntimeContext();
  assert.equal(area,'map_i_dev_random_ruin');
  assert.equal(current.floorSet.size,135); // Mock connector leaves all 135 authored vault tiles intact; real corridor expansion has its own geometry test.
  assert.equal(current.shaftHub,true);
  assert.equal(shaftMounts,1,'fixed story vault must invoke the physical shaft connector exactly once');
  const names=[];
  current.root.traverse(node=>{if(node.name)names.push(node.name);});
  assert.equal(names.filter(n=>n.startsWith('hachutu_bird_footprint_')).length,66);
  assert.equal(names.filter(n=>n.startsWith('noncolliding_great_door_fragment_')).length,18);
  assert(names.includes('story_vault_empty_altar'));
  assert.equal(ruin.getInteractionControls().length,1);
  assert(!ruin.getInteractionControls().some(c=>c.kind==='shaft-passage'),'story vault must not offer teleport prompts');
  assert(ruin.getState().shaftConnection?.physical,'story vault must expose a physical connector');
  assert.equal(imageSource,'assets/textures/decals/footprint_hachutu.png');
  assert.equal(current.puzzleOptions.sanctum,undefined);
  assert.equal(current.specialBoss,false);
  const gridData=buildingScenes.get('map_i_dev_random_ruin').grid;
  assert.equal(gridData[13][6].type,'grass'); // Shattered threshold is walkable even while debris is visible.

  // Pure signal cadence: strictly faster near the target, without revealing bearing.
  let signalNow=1000,signalArea=zone; // Control the real update loop instead of only testing its period formula.
  const signalPlayer={x:9.9,y:10.5},signalScene=new Node(); // Cross the exact tile boundary without needing GPU geometry.
  const signalWindow={BanditCombat:{init(){}},RuntimeFrameScheduler:{register(){}},DevCompanion:{registerStateProvider(){}},
    THREE:{...T,TorusGeometry:class{},SphereGeometry:class{},AdditiveBlending:1},
    RuinSites:{storyVaultSite:()=>({col:10,row:10})},
    DelversGuild:{vaultPhase:()=> 'search',hasTalisman:()=>true}};
  const signalContext=vm.createContext({window:signalWindow,document:{readyState:'loading',addEventListener(){}},performance:{now:()=>signalNow},console});
  vm.runInContext(source('delvers-vault-signal'),signalContext);
  const signal=signalWindow.DelversVaultSignal;
  assert.equal(signal.periodForDistance(0),380);
  assert.equal(signal.periodForDistance(95),3700);
  assert(signal.periodForDistance(7)<signal.periodForDistance(30));
  assert(signal.periodForDistance(30)<signal.periodForDistance(85));
  assert.equal(signal.periodForDistance(0,true),190,'exact tile doubles center pulse frequency');
  assert.equal(signal.periodForDistance(.5,true),signal.periodForDistance(.5)/2,'same distance receives exactly double frequency only inside target tile');
  signalWindow.BanditCombat.init({player:signalPlayer,TILE:1,getCurrentArea:()=>signalArea,getActiveScene:()=>signalScene,getActiveGrid:()=>[]});
  signal.update();
  assert.equal(signal.debugSnapshot().pulses,1);
  signalPlayer.x=10.5;signalNow=1020;signal.update();
  assert.equal(signal.debugSnapshot().pulses,2,'entry interrupts the previous slower timer immediately');
  assert.equal(signal.debugSnapshot().periodMs,190);
  signalNow=1209;signal.update();
  assert.equal(signal.debugSnapshot().pulses,2);
  signalNow=1210;signal.update();
  assert.equal(signal.debugSnapshot().pulses,3,'the next pulse occurs exactly at the doubled frequency');
  signalPlayer.x=9.9;signalNow=1220;signal.update();
  assert.equal(signal.debugSnapshot().onVaultTile,false);
  assert(signal.debugSnapshot().periodMs>380);
  signalNow=1400;signal.update();
  assert.equal(signal.debugSnapshot().pulses,3,'leaving cancels the pending accelerated interval');
  signalArea='other';signal.update();
  assert.equal(signal.debugSnapshot().periodMs,null,'off-zone search feedback clears');

  assert(fs.existsSync('docs/assets/textures/decals/footprint_hachutu.png'),
    'the authored toe-up bird footprint asset must be present on the branch');
  const index=require('./classic-script-group-index.js').expandClassicScriptGroups();
  assert(index.includes('js/delvers-vault-signal.js'));
  assert(index.includes('js/delvers-guild-story.js'));
  assert(fs.readFileSync('docs/js/dev-random-ruin-bootstrap.js','utf8')
    .includes('js/dev-random-ruin-interior-map.js'));
  console.log('Delver story vault: talisman, dialogue, persistent shifting burrow, fixed ruin, decals, prompts and pulse cadence passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
