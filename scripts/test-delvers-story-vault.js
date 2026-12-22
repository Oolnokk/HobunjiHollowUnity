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
      this.position={set(x,y,z){Object.assign(this,{x,y,z});}};
      this.rotation={x:0,y:0,z:0};
      this.scale={set(x,y,z){Object.assign(this,{x,y,z});},setScalar(){}};
    }
    add(...nodes){for(const n of nodes){n.parent=this;this.children.push(n);}}
    remove(n){this.children=this.children.filter(child=>child!==n);n.parent=null;}
    traverse(fn){fn(this);for(const child of this.children)child.traverse(fn);}
    updateMatrixWorld(){}
  }
  class Mesh extends Node {constructor(geometry,material){super();this.isMesh=true;this.geometry=geometry;this.material=material;}}
  class Geometry {
    constructor(){this.attributes={};}
    setAttribute(key,value){this.attributes[key]=value;}
    setIndex(value){this.index=value;}
  }
  class Attribute {constructor(array,itemSize){this.array=array;this.itemSize=itemSize;}}
  // Bounds-only geometry: translate/scale keep min<=max (a negative scale mirrors), so torn halves can be placed.
  const boundsGeometry=(b,g=new Geometry())=>Object.assign(g,{boundingBox:b,computeBoundingBox(){},computeBoundingSphere(){},dispose(){},
    translate(x,y,z){for(const v of [b.min,b.max]){v.x+=x;v.y+=y;v.z+=z;}},
    scale(x,y,z){for(const [k,f] of [['x',x],['y',y],['z',z]]){const a=b.min[k]*f,c=b.max[k]*f;b.min[k]=Math.min(a,c);b.max[k]=Math.max(a,c);}}});
  class BoxGeometry extends Geometry {constructor(x=1,y=1,z=1){super();this.attributes.position={count:24};boundsGeometry({min:{x:-x/2,y:-y/2,z:-z/2},max:{x:x/2,y:y/2,z:z/2}},this);}}
  class Box3 { // Axis-aligned from local bounds plus position; the fixture ignores the pillars' small lean.
    setFromObject(mesh){const b=mesh.geometry.boundingBox,p=mesh.position;
      this.min={x:p.x+b.min.x,y:(p.y||0)+b.min.y,z:p.z+b.min.z};this.max={x:p.x+b.max.x,y:(p.y||0)+b.max.y,z:p.z+b.max.z};return this;}
  }
  const T={Group:Node,Scene:Node,Mesh,BoxGeometry,PlaneGeometry:class{},BufferGeometry:Geometry,BufferAttribute:Attribute,MeshBasicMaterial:class{
    constructor(raw){Object.assign(this,raw);}
    clone(){return new this.constructor({...this});}
  },Box3,Color:class{},DoubleSide:2,SRGBColorSpace:'srgb'};
  let area=zone;const imageSources=[],footprintImages=[];
  const buildingScenes=new Map(),player={x:22*32,y:23*32,vx:0,vy:0};
  const staticBlockers=[]; // Capture real registered blockers and exercise their height filters against the trail.
  const DS={clearScope(scope){for(let i=staticBlockers.length-1;i>=0;i--)if(staticBlockers[i].scope===scope)staticBlockers.splice(i,1);},
    registerSurface(){},registerBlocker(record){staticBlockers.push(record);},
    sampleSupport:()=>({id:'floor',y:0}),addBeforeRenderClient(){},debugSnapshot:()=>({})};
  let shaftMounts=0; // The vault is one sealed hall: any shaft mount or connector call is a regression.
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
  const authoredBuilds=[],materialRequests=[]; // Observe production calls with real shipped furniture definitions and the real face mesher.
  const ruinRuntimeWindow={
    RuinWallFaces:require('../docs/js/ruin-wall-faces.js'),
    RuinRoomSystem:{WALL_HEIGHT:3.6},
    ProceduralFurniture:{makePartMaterial(part){materialRequests.push(part);return new T.MeshBasicMaterial({map:{userData:{furnitureTexture:part.materialTexture}}});}},
    AuthoredFurniture:{
      load:async key=>JSON.parse(fs.readFileSync('docs/config/furniture-authored/'+key+'.json','utf8')),
      buildGroup(data){authoredBuilds.push(data);const group=new Node();for(const part of data.parts){const mesh=new Mesh(null,null);mesh.name=part.id;group.add(mesh);}return group;},
    },
    DynamicSurfaces:DS,DevSpawner:{init(){}},GridTileAccessors:{init(){}},
    DevRandomRuinTileOccupancy:{},DevRandomRuinSolvability:{},
    DelversGuild:{hasTalisman:()=>true,vaultPhase:()=> 'search'},ShaftHub,RuinShaftConnector,
  };
  const areaDeps={player,TILE:32,getCurrentArea:()=>area,setCurrentArea:id=>{area=id;},
    startSceneTransition:callback=>callback(),getActiveScene:()=>buildingScenes.get(area)?.scene||null,
    showToast(){},refreshActionBar(){},closeMenu(){},_snapCameraTarget(){},setCurrentBuildingMapId(){},
    TileType:{GRASS:'grass',ROCK:'rock'}};
  class ImageStub {set src(src){imageSources.push(src);footprintImages.push(this);}} // Observe both asynchronous requests without browser PNG decoding.
  const damageCalls=[]; // Exercise actual vault wiring with a deterministic geometry stub; not a live V50 fracture test.
  let damageFailure=false;
  const debrisApi={sourceSha256:'038a5d54c66b0ae2a9ceeb66967b9e5c32b616040f40b503eec59d5331885f40',
    damageStaticSlab(request){
      damageCalls.push(request);
      if(damageFailure&&damageCalls.length%4===2)throw new Error('fixture fracture failure');
      const g=boundsGeometry({min:{x:-2,y:0,z:-1},max:{x:2,y:1.2,z:1}});g.attributes.position={count:12};return g;
    }};
  const runtimeContext=vm.createContext({window:ruinRuntimeWindow,document:{readyState:'loading',addEventListener(){},getElementById(){return null;},
    body:{appendChild(frame){frame.isConnected=true;}},createElement(){return {style:{},setAttribute(){},remove(){},contentWindow:{DebrisifierV50:debrisApi}};}},
    THREE:T,performance:{now:()=>1000},Image:ImageStub,localStorage:{getItem:()=>null},setTimeout,clearTimeout,console});
  vm.runInContext(source('dev-random-ruin-interior-map'),runtimeContext);
  ruinRuntimeWindow.GridTileAccessors.init({_buildingScenes:buildingScenes});
  ruinRuntimeWindow.DevSpawner.init(areaDeps);
  const ruin=ruinRuntimeWindow.DevRandomRuin;
  assert.equal(await ruin.generateStoryVault({returnAnchor:{area:zone,x:player.x,y:player.y}}),true);
  const current=ruin.getRuntimeContext();
  assert.equal(area,'map_i_dev_random_ruin');
  assert.equal(current.floorSet.size,135); // Exactly the 135 authored vault tiles: no shaft corridor is carved into it.
  assert(!current.shaftHub,'the story vault is a single hall, not a shaft dungeon');
  assert.equal(shaftMounts,0,'the story vault must not mount a shaft hub or connector');
  const names=[];
  current.root.traverse(node=>{if(node.name)names.push(node.name);});
  assert.equal(names.filter(n=>n.startsWith('hachutu_bird_footprint_')).length,66);
  const prints=[];current.root.traverse(node=>{if(node.name?.startsWith('hachutu_bird_footprint_'))prints.push(node);});
  const materialsBySide={left:new Set(),right:new Set()};
  for(const [i,node] of prints.entries()){
    const side=i%2===0?'left':'right',center=i<33?6.04:6.95,yaw=i<33?0:Math.PI;
    assert.equal(node.userData.footprintSide,side);
    assert.equal(node.rotation.y,yaw);
    assert(Math.abs(node.position.x-(center+(side==='left'?-.14:.14)*Math.cos(yaw)))<1e-9);
    materialsBySide[side].add(node.children[0].material);
  }
  assert.equal(materialsBySide.left.size,1);assert.equal(materialsBySide.right.size,1);
  assert([...materialsBySide.left][0]!==[...materialsBySide.right][0],'each side must have its own mask material');
  assert.equal(ruin.getState().storyVault.footprintAssets.left.count,33);
  assert.equal(ruin.getState().storyVault.footprintAssets.right.count,33);
  assert.equal(names.filter(n=>n.startsWith('story_vault_door_rubble_')).length,0,'no rubble heaps: the door was torn, not smashed');
  assert.equal(names.filter(n=>n.startsWith('story_vault_ancient_breach_')).length,0);
  assert.deepEqual(names.filter(n=>n.startsWith('story_vault_torn_door_')).sort(),['story_vault_torn_door_left','story_vault_torn_door_right']);
  assert.equal(names.filter(n=>n.startsWith('story_vault_cracked_pillar_')).length,4,'two pillars, each cracked into two halves');
  const leafPart=JSON.parse(fs.readFileSync('docs/config/furniture-authored/ruinGreatDoor.json','utf8')).parts.find(p=>p.id==='leaf').transform;
  assert.equal(damageCalls.length,6);
  assert.equal(new Set(damageCalls.map(c=>c.seed)).size,6);
  assert(damageCalls.every(c=>c.recipe.rubble===0&&c.recipe.upperMode==='discard'&&c.recipe.axis==='x'),'vertical tears with no loose rubble');
  assert(damageCalls.slice(0,2).every(c=>c.size[1]===leafPart.sy&&c.size[2]===leafPart.sz),'door halves keep the full leaf height and thickness');
  const breach=ruin.getState().storyVault.visuals.breach;
  assert.equal(breach.clusters,6);assert.equal(breach.fallback,false);assert.equal(breach.triangles,24);
  assert.equal(breach.roots.state,'failed','without the root runtime the roots fail softly, after entry');
  const breachBounds=[];
  current.root.traverse(node=>{
    if(!node.userData.ancientBreach)return;
    const b=node.userData.worldBounds||{min:{x:node.position.x+node.geometry.boundingBox.min.x,y:node.geometry.boundingBox.min.y},
      max:{x:node.position.x+node.geometry.boundingBox.max.x,y:node.geometry.boundingBox.max.y}};
    breachBounds.push({name:node.name,minX:b.min.x,maxX:b.max.x,height:b.max.y-b.min.y});
    assert(b.max.x<=5.82+1e-6||b.min.x>=7.18-1e-6,node.name+' stays outside the footprint trail');
    assert(node.userData.ruinNoPattern&&node.userData.devRuinFootprintIgnore);
  });
  for(const side of ['left','right']){ // Each half is flush with its own jamb and as tall as the frame.
    const half=breachBounds.find(b=>b.name==='story_vault_torn_door_'+side);
    assert(Math.abs((side==='left'?half.minX:half.maxX)-(side==='left'?4.98:8.02))<1e-6,side+' half is flush with its jamb');
    assert(half.height>2.9,side+' half is full height');
  }
  for(const b of breachBounds.filter(b=>b.name.includes('cracked_pillar')))
    assert(Math.abs(b.minX-5.02)<1e-6||Math.abs(b.maxX-7.98)<1e-6,b.name+' rests against its wall');
  for(const node of prints)assert(breachBounds.every(b=>node.position.x<b.minX-.05||node.position.x>b.maxX+.05),'footprint decals stay visible beside the torn stone');
  assert(names.includes('story_vault_empty_altar'));
  assert(names.includes('story_vault_shattered_great_door'));
  assert(!names.includes('leaf'),'shattered door must not contain an intact blocking slab');
  assert.equal(authoredBuilds.filter(data=>data.key==='ruinRubblePile').length,0);
  assert.equal(authoredBuilds.filter(data=>data.key==='ruinPassageDoor').length,2);
  assert.equal(authoredBuilds.filter(data=>data.key==='ruinTargetPillar').length,4);
  assert.equal(authoredBuilds.filter(data=>data.key==='ruinStandingBrazier').length,2);
  assert(authoredBuilds.filter(data=>data.key==='ruinPassageDoor').every(data=>data.parts.every(p=>!['leaf','sill','recess'].includes(p.id))));
  const accents=ruin.getState().storyVault.visuals.accents;
  assert.equal(accents.passageFrames,2);assert.equal(accents.pilasters,4);assert.equal(accents.unlitBraziers,2);
  assert.equal(breach.blockers,6,'torn door halves and cracked pillar halves are solid stone');
  assert.equal(accents.blockers+breach.blockers,staticBlockers.length);
  assert.equal(accents.missing.length,0);
  const blocked=(x,z,feet=0,radius=.28)=>staticBlockers.some(record=>{
    const b=record.bounds;
    return x>=b.minX-radius&&x<=b.maxX+radius&&z>=b.minZ-radius&&z<=b.maxZ+radius&&
      record.blocksAt(x,z,1.25,record,radius,{worldY:feet});
  });
  for(let z=6.45;z<=26.9;z+=.05)for(const x of [6.18,6.5,6.81]) // The torn door narrows the way to the trail itself.
    assert(!blocked(x,z),'the aisle along the footprint trail stays open at '+x+','+z);
  assert(blocked(5.4,12.95),'the left torn door half is solid');
  assert(blocked(7.6,12.95),'the right torn door half is solid');
  assert(blocked(5.15,16)&&blocked(7.85,21),'cracked pillar halves are solid');
  assert(!blocked(5.15,16,3.1),'cracked pillar blockers respect their height');
  assert(blocked(6.5,5.4),'the empty altar is solid');
  assert(!blocked(6.5,6.45),'the altar approach remains clear');
  assert(blocked(4,4.25),'standing brazier has a ground-level blocker');
  assert(!blocked(4,4.25,2),'brazier blocker respects elevation');
  assert(blocked(6.5,18.5,2.5),'passage lintel blocks the upper body at its actual height');
  assert(!blocked(6.5,18.5,0),'open arch remains walkable at floor level');
  assert.deepEqual(Array.from(authoredBuilds[0].parts,p=>p.id),['post_left','post_right','lintel']);
  assert(authoredBuilds.every(data=>!data.puzzle&&!data.decals.length&&!data.itemPlacements.length),'story furniture must be inert, empty and undecorated');
  assert.equal(materialRequests.length,1,'reuse one stone material request for the entire fixed shell');
  assert.equal(materialRequests[0].materialTexture,'carved_smooth.png');
  assert.equal(materialRequests[0].materialLighting,'unlit');
  assert.equal(materialRequests[0].materialFillMode,'never');
  const nodes=[];current.root.traverse(node=>nodes.push(node));
  const floorNode=nodes.find(node=>node.name==='story_vault_floor');
  const roofNode=nodes.find(node=>node.name==='story_vault_ceiling');
  const areaOf=mesh=>{
    const p=mesh.geometry.attributes.position.array,idx=mesh.geometry.index.array;
    let area=0;for(let i=0;i<idx.length;i+=3){
      const a=idx[i]*3,b=idx[i+1]*3,c=idx[i+2]*3;
      area+=Math.abs((p[b]-p[a])*(p[c+2]-p[a+2])-(p[c]-p[a])*(p[b+2]-p[a+2]))/2;
    }return area;
  }; // Check real emitted triangles, not just the expected number of cells.
  assert.equal(areaOf(floorNode),135);
  assert.equal(areaOf(roofNode),135);
  assert.equal(floorNode.geometry.attributes.normal.array[1],1);
  assert.equal(roofNode.geometry.attributes.normal.array[1],-1);
  assert(!nodes.some(node=>node.name==='story_vault_exit_lintel'),'no shaft opening: the south wall is sealed');
  assert.equal(ruin.getState().storyVault.visuals.wallPatterns,false);
  assert(nodes.filter(node=>node.name.startsWith('story_vault_wall_')).every(node=>node.userData.ruinNoPattern));
  assert.equal(ruin.getTitle(),'Forgotten Harlyao Vault');
  assert.equal(ruin.getInteractionControls().map(c=>c.kind).join(),'story-vault-pedestal,exit','investigate the pedestal, and climb back out');
  assert(!ruin.getInteractionControls().some(c=>c.kind==='shaft-passage'),'story vault must not offer teleport prompts');
  assert(!ruin.getState().shaftConnection,'story vault has no shaft connection');
  assert.deepEqual(imageSources,['assets/textures/decals/footprint_hachutu-left.png','assets/textures/decals/footprint_hachutu-right.png']);
  footprintImages[0].onerror(); // Failed left asset must be identified without hiding or mislabeling the right asset.
  assert(ruin.getState().storyVault.decalError.includes('footprint_hachutu-left.png'));
  assert.equal(ruin.getState().storyVault.footprintAssets.right.error,null);
  assert.equal(current.puzzleOptions.sanctum,undefined);
  assert.equal(ruin.getState().storyVault.visuals.floorCells,135);
  assert.equal(ruin.getState().storyVault.visuals.ceilingY,3.6);
  assert.equal(current.specialBoss,false);
  const gridData=buildingScenes.get('map_i_dev_random_ruin').grid;
  assert.equal(gridData[13][6].type,'grass'); // Shattered threshold is walkable even while debris is visible.
  damageFailure=true; // A failure midway through generation must leave the story accessible, without a partial mesh.
  assert.equal(await ruin.generateStoryVault(),true);
  const fallback=ruin.getState().storyVault.visuals.breach;
  assert.equal(fallback.fallback,true);assert.equal(fallback.triangles,0);
  assert(fallback.error.includes('fixture fracture failure'));
  assert.equal(fallback.clusters,6,'plain stone halves keep the torn-door and cracked-pillar silhouette');assert.equal(fallback.blockers,6);
  const fallbackNames=[];ruin.getRuntimeContext().root.traverse(node=>fallbackNames.push(node.name));
  assert.equal(fallbackNames.filter(n=>String(n).startsWith('story_vault_torn_door_')).length,2);
  assert.equal(fallbackNames.filter(n=>String(n).startsWith('story_vault_door_rubble_')).length,0);
  assert.equal(ruin.getInteractionControls().length,2);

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

  for(const side of ['left','right'])assert(fs.existsSync('docs/assets/textures/decals/footprint_hachutu-'+side+'.png'),
    'the authored toe-up '+side+' bird footprint asset must be present on the branch');
  { // The pedestal investigation narrates in the game's standard, controller-navigable dialogue window.
    const story=source('delvers-guild-story');
    const investigation=story.slice(story.indexOf('function playVaultInvestigation()'),story.indexOf('function handoffScene('));
    assert(investigation.includes("getElementById('npcDialogue')"),'investigation must use the standard #npcDialogue window');
    assert(!investigation.includes("createElement('div')")&&!investigation.includes('delversVaultInvestigation'),'no custom-styled investigation overlay');
    assert(investigation.includes("'#npcDialogueContinue,#npcDialogueLeave'"),'Continue and Leave (controller A/B) drive the investigation');
    const html=fs.readFileSync('docs/index.html','utf8');
    assert(/id="npcDialogue"[^>]*data-ctrl-panel/.test(html)&&/id="npcDialogueLeave"[^>]*data-ctrl-cancel/.test(html),'the standard window stays controller-registered');
  }
  const index=require('./classic-script-group-index.js').expandClassicScriptGroups();
  assert(index.includes('js/delvers-vault-signal.js'));
  assert(index.includes('js/delvers-guild-story.js'));
  assert(fs.readFileSync('docs/js/dev-random-ruin-bootstrap.js','utf8')
    .includes('js/dev-random-ruin-interior-map.js'));
  console.log('Delver story vault: talisman, dialogue, persistent shifting burrow, fixed ruin, torn door, cracked pillars, decals, prompts and pulse cadence passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
