'use strict';
const assert = require('node:assert/strict'); // Checks production recall, torch stow and door dispatch behavior.
const fs = require('node:fs'); // Reads the actual shipped game/editor files.
const vm = require('node:vm'); // Runs focused production functions without booting the whole 3D world.
const read = path => fs.readFileSync(path, 'utf8'); // Shares one file reader across the integration probes.
const game = read('docs/game.js'); // Authoritative equipment and action-bar source.
const arch = read('docs/js/action-arc-ui.js'); // Shared keyboard/controller/touch tool recall presenter.
const ruin = read('docs/js/dev-random-ruin-interactions.js'); // World interaction owner for native transit doors.
const sourceBetween = (source, start, end) => { // Extracts whole existing function bodies from their real source.
  const from = source.indexOf(start), to = source.indexOf(end, from + start.length);
  assert(from >= 0 && to > from, 'missing integration seam: ' + start);
  return source.slice(from, to);
};

let lit = false, stows = 0, holsters = 0; // Verifies flame lifetime across temporary selections.
const equipment = {
  activeTool: 'shovel', heldMode: 'tool', activeAction: 'dig', lastHeldFarmTool: 'shovel',
}; // Mutable game state used by the production setActiveTool closure.
const toolActions = { shovel: ['dig'], adventuring: ['torch_swing', 'torch_throw'], weapon: ['slash'] }; // Action validation fixture mirrors real tool slot IDs.
const equipmentSlots = { shovel: 'shovel', adventuring: 'torch', weapon: 'plainssword' }; // Equipment slots are never cleared by a temporary switch.
const buttonListeners = {}; // Touch events captured from ActionArcUI, not rewritten gesture logic.
const toolBtn = {
  style: {}, setPointerCapture() {},
  addEventListener(name, callback) { buttonListeners[name] = callback; },
}; // Minimal tool button to exercise an actual pointer tap.
const win = {
  AdventuringTools: { stow() { stows++; } }, // Stowing cancels the held pose but preserves the shared flame clock.
  Spyglass: { stow() {} },
  HudUpdate: { refreshItemScroll() {} },
  SCRATCHBONES_CONFIG: { game: { mobileControls: {} } },
}; // Shared browser namespace for both real integration functions.
const gameContext = vm.createContext({
  window: win, WHEEL_SLOTS: ['shovel'], equipmentSlots, toolActions,
  TOOL_ITEM_DEFS: { shovel: { label: 'Shovel' }, torch: { label: 'Torch' }, plainssword: { label: 'Sword' } },
  equipmentSelectionEpoch: 0, activeTool: equipment.activeTool, heldMode: equipment.heldMode, activeAction: equipment.activeAction,
  lastHeldFarmTool: equipment.lastHeldFarmTool, pendingAction: null,
  combatSwingAnim: null, combatSwingPose: null, combatSwingCone: null, toolSwingT: 0, combatSwingBurdenCarry: false,
  toolBtnIcon: {}, toolBtnLabel: {}, toolMeshMap: {},
  toolHolder: { remove() {}, add() {} },
  toolSelectIconHTML() { return ''; }, refreshActionBar() {}, refreshWeaponSwitchBtn() {},
  saveEquipmentSlots() {}, showToast() {}, cancelWeaponSwingHold() {},
}); // Supplies only dependencies actually read by game.js's existing selector.
const activeToolSource = sourceBetween(game, '      function setActiveTool(tool, opts = {}) {', '\n      // Weapon quick-switch icon');
const clothingReleaseSource = sourceBetween(game, '      function releaseManualClothingForEquipmentSwitch() {', '\n      function setManualHeldItem(item) {'); // Real helper invoked by setActiveTool when replacing a held garment.
const setActiveTool = vm.runInContext('let manualHeldItem = null, manualHeldClothingVisual = null;\n' + clothingReleaseSource + '\n' + activeToolSource + '\nsetActiveTool', gameContext); // Extracts the production dependency with the selector rather than mocking it.

const doc = {
  getElementById() { return null; },
  addEventListener() {},
}; // The test calls the tool button directly; unrelated item/utility controls are absent.
const touchContext = vm.createContext({
  window: win, document: doc, setTimeout: () => 17, clearTimeout() {},
  performance: { now: () => 0 },
}); // Timer stub prevents a tap from accidentally becoming a long selector hold.
vm.runInContext(read('docs/js/world-action-input-claims.js'),touchContext);
vm.runInContext(arch, touchContext);
win.ActionArcUI.init({
  toolBtn, WHEEL_SLOTS: ['shovel'], equipmentSlots,
  getActiveTool: () => gameContext.activeTool,
  getHeldMode: () => gameContext.heldMode,
  setHeldMode: mode => { if (mode !== 'tool') win.AdventuringTools.stow(); gameContext.heldMode = mode; },
  getLastHeldFarmTool: () => gameContext.lastHeldFarmTool,
  setLastHeldFarmTool: value => { gameContext.lastHeldFarmTool = value; },
  setActiveTool,
  putAwayHeldEquipment: () => { holsters++; gameContext.heldMode = 'none'; win.AdventuringTools.stow(); },
  refreshActionBar() {}, toolSelectIconHTML() { return ''; },
}); // Uses the real shared ActionArcUI and the real setActiveTool callback.
const tapTool = () => {
  const event = { pointerId: 11, clientX: 5, clientY: 5, preventDefault() {} }; // Stable pointer identity exercises tap-not-hold.
  buttonListeners.pointerdown(event);
  buttonListeners.pointerup(event);
}; // Routes the mobile touch button through production listeners.

setActiveTool('adventuring', { silent: true }); // Selecting Torch in the adventuring gateway sets the recall target.
assert.equal(gameContext.lastHeldFarmTool, 'adventuring');
lit = true;
setActiveTool('weapon', { silent: true }); // Quick weapon draw stows a still-burning torch without replacing tool recall.
assert.equal(lit, true, 'switching to a weapon leaves the portable flame burning');
assert.equal(gameContext.lastHeldFarmTool, 'adventuring');
const stowsBeforeRecall = stows; // Re-equipping an already-burning torch must not trigger another stow.
tapTool();
assert.equal(gameContext.activeTool, 'adventuring', 'tap while holding a temporary sword draws the selected torch');
assert.equal(gameContext.heldMode, 'tool');
assert.equal(stows, stowsBeforeRecall);
assert.equal(lit, true, 'restored torch retains the same flame');
lit = true;
tapTool();
assert.equal(gameContext.heldMode, 'none', 'tapping the selected torch again holsters it');
assert.equal(lit, true, 'holstering leaves a burning torch on the belt');
assert.equal(holsters, 1);
setActiveTool('adventuring', { silent: true });
lit = true;
win.AdventuringTools.stow();
gameContext.heldMode = 'item'; // Mirrors ActionArcUI's real setHeldMode('item') bridge; no re-ignition on recall.
tapTool();
assert.equal(gameContext.activeTool, 'adventuring');
assert.equal(gameContext.heldMode, 'tool', 'tool tap recalls after an inventory item was held');
assert.equal(lit, true, 'item-to-tool recall keeps the same flame');
setActiveTool('shovel', { silent: true });
assert.equal(gameContext.lastHeldFarmTool, 'shovel', 'explicitly changing the selected farm tool replaces torch recall');
setActiveTool('weapon', { silent: true });
assert.equal(win._desktopSelectionArc.recallLastTool(), 'shovel');
assert.equal(gameContext.activeTool, 'shovel');
vm.runInContext("manualHeldItem = { kind: 'clothing', uid: 'pack-hood' }; manualHeldClothingVisual = { key: 'pack-clothing:pack-hood' };", gameContext);
setActiveTool('shovel', { silent: true });
assert.equal(vm.runInContext('manualHeldItem', gameContext), null, 'drawing a tool releases a manually held garment');
assert.equal(vm.runInContext('manualHeldClothingVisual', gameContext), null, 'the tool switch also clears its visual hand slot');
assert.match(arch, /if \(deps\.WHEEL_SLOTS\.includes\(slot\.data\)\) deps\.setLastHeldFarmTool\(slot\.data\)/, 'wheel-selected weapons cannot clobber selected tools');

// Run the real shared navigation provider alongside the existing torch and jug
// action provider. Keep the old recall checks above; no duplicated door dispatch.
const navigationSource = sourceBetween(game, '      function isAreaNavigationAction(action) {', '      function eligibleWorldButtons(buttons) {');
const torchSource = sourceBetween(game, '      function adventuringToolActionButtons() {', '      function campfireActionButtons(');
const siteSource = sourceBetween(game, '      function ruinEntranceAt(', '      function computeActionButtonsImpl(');
const worldClassifier = sourceBetween(game, '      function isWorldActionButton(button) {', '      function worldInputForButton(');
let opens=0, saves=0, exits=0, travels=0, notices=0;
const wood = {
  navigationDoor: true,
  getButtons: () => [{action:'obj_door_toggle', label:'Open Door', icon:'🚪', allowed:true}],
  onAction(action){assert.equal(action,'obj_door_toggle');opens++;return {ok:true,message:'Opened the door.'};},
};
const entrance = {type:'ruin_door', promptRoot:{}, getButtons:()=>[{action:'obj_ruin_site_door',label:'Enter the ruin',allowed:true}],
  onAction(action){assert.equal(action,'obj_ruin_site_door');opens++;return {ok:true};}};
const doorWindow = {
  addEventListener(){}, GridTileAccessors:{getActiveGrid:()=>[[{}]]},
  HudUpdate:{contextualActionLabel:action=>action},
  FurnitureTableSystem:{objectAt:()=>wood},
  AdventuringTools:{isHoldingTorch:()=>true},
  DevRandomRuinInteractions:{getDoorActionButtons:()=>[]},
};
const dc = vm.createContext({
  areaLoadingGeneration: () => 0,
  window:doorWindow, console, performance:{now:()=>0},
  currentArea:'farm', player:{x:16,y:16}, TILE:32, activeTool:'adventuring', heldMode:'tool',
  menuOpen:false, dialogueOpen:false, paused:false, farmEditMode:false, sceneTransDir:0, sitInteraction:null,
  PLAYER_ACTION_LOCK_ID:'player', _pendingSpotTransition:null, _spotLastArea:'farm',
  _travelAreaOf:area=>area, canUseRoofSpot:()=>true, areaNavigationClaimKey:'',
  _interiorExitTiles:new Set(), _farmhouseDoorInteractables:new Map([['0,0',wood]]),
  _buildingInteractables:new Map([['building,0,0',wood]]),
  getReticleTile:()=>({col:0,row:0}), _isBuildingArea:id=>['building','map_i_den_test','map_i_dev_random_ruin'].includes(id),
  _isCavernBuildingArea:id=>id==='map_i_den_test', furniturePlacementModeArmed:()=>false,
  toolActions, actionLabels:{torch_swing:['🔥'],torch_throw:['🔥']}, attackActionIconHTML:(_tool,action)=>action, canUseAction:()=>true,
  showToast(){notices++;}, saveMemberWorldData(){saves++;}, refreshActionBar(){},
  exitInterior(){exits++;}, startSceneTransition(fn){fn();}, performTravel(){travels++;},
});
vm.runInContext(read('docs/js/world-action-input-claims.js'),dc);
vm.runInContext(read('docs/js/action-prompt-ui.js'),dc);
vm.runInContext(navigationSource+'\n'+torchSource+'\n'+siteSource+'\n'+worldClassifier+'\nfunction computeActionButtonsImpl(){return adventuringToolActionButtons();}',dc);
const buttons=()=>vm.runInContext('computeActionButtons()',dc);
const route=doorWindow.GameplayInputRouter.route;
const claim=()=>vm.runInContext('syncAreaNavigationClaim(areaNavigationButton())',dc);
const press=(id,source='keyboard:test')=>{const result=route(id,'press',{source});route(id,'release',{source});return result;};
const names=rows=>Array.from(rows,row=>row.action);
function assertDoor(rows, action){
  assert.deepEqual(names(rows),['torch_swing','torch_throw',action]);
  assert.equal(rows[2].inputAction,'action3');
  assert.equal(rows[2].navigationAction,true);
  assert.equal(doorWindow.ActionPromptUI.createActionArchLayout(rows,'tool',false).slots[2],rows[2]);
}
assertDoor(buttons(),'obj_door_toggle');
claim();
assert.equal(press('action1'),false);
assert.equal(press('dodge'),false);
assert.equal(press('interact'),false);
assert.equal(press('action3'),false);
assert.equal(opens,0);
assert.equal(press('enterTravel'),true);assert.equal(opens,1);assert.equal(saves,1);assert.equal(notices,1);
dc.currentArea='interior';assertDoor(buttons(),'obj_door_toggle');
claim();assert.equal(press('enterTravel','touch-arch:1'),true);assert.equal(opens,2);
dc.currentArea='building';assertDoor(buttons(),'obj_door_toggle');
claim();dc.menuOpen=true;assert.equal(press('enterTravel'),true);assert.equal(opens,2,'stale press cannot open a door under a modal');dc.menuOpen=false;
dc.currentArea='zone-test';doorWindow.FurnitureTableSystem.objectAt=()=>null;
dc.player.x=96;dc.player.y=64;
doorWindow.RuinSites={objectAt:(area,col,row)=>area==='zone-test'&&col===3&&row===2?entrance:null};
assertDoor(buttons(),'obj_ruin_site_door');assert.equal(buttons()[2].promptRoot,entrance.promptRoot);
claim();assert.equal(press('enterTravel','controller:Button0'),true);assert.equal(opens,3);
dc.player.x=160;claim();assert.equal(buttons().length,2);assert.equal(press('enterTravel'),false,'walk away removes the entrance claim');
let burrowEntries=0;
const burrow={type:'ruin_hole',getButtons:()=>[{action:'obj_ruin_hole',label:'Climb down into the ruin',allowed:true}],onAction(action){assert.equal(action,'obj_ruin_hole');burrowEntries++;return {ok:true};}};
doorWindow.RuinSites={objectAt:(area,col,row)=>area==='zone-test'&&col===5&&row===2?burrow:null};
assertDoor(buttons(),'obj_ruin_hole');claim();
assert.equal(press('action1'),false);assert.equal(press('interact'),false);assert.equal(burrowEntries,0);
assert.equal(press('enterTravel'),true);assert.equal(burrowEntries,1,'dug-up burrow uses Enter / Travel');
assert.equal(vm.runInContext("isAreaNavigationAction('obj_ruin_hole')",dc),true,'generic Action 1 dispatcher rejects burrow entry');
dc.currentArea='map_i_den_test';
let caveDoor=entrance;
doorWindow.CaveSiteSystem={ruinDoorAt:()=>caveDoor};
assertDoor(buttons(),'obj_ruin_site_door');
doorWindow.AdventuringJug={held:()=>true,buttons:()=>[{action:'jug_primary'},{action:'jug_secondary'},{action:'jug_third'}]};
const jug=buttons();assert.equal(jug.at(-1).inputAction,'action3');
const jugSlots=doorWindow.ActionPromptUI.createActionArchLayout(jug,'tool',false).slots;
assert.equal(jugSlots[0].action,'jug_primary');assert.equal(jugSlots[1].action,'jug_secondary');assert.equal(jugSlots[2].action,'obj_ruin_site_door');
delete doorWindow.AdventuringJug;
caveDoor=null;claim();assert.equal(buttons().length,2);
dc.currentArea='farm';dc.player.x=16;dc.player.y=16;
dc._pendingSpotTransition={col:0,row:0,target:'interior'};dc._spotLastArea='farm';claim();
assert.equal(press('action1'),false);assert.equal(press('dodge'),false);assert.equal(travels,0);
assert.equal(press('enterTravel'),true);assert.equal(travels,1);
dc.currentArea='building';dc._buildingInteractables.clear();claim();
assert.equal(press('enterTravel'),false,'a pending spot from another area cannot be reused');
dc.currentArea='interior';dc._pendingSpotTransition=null;dc._interiorExitTiles.add('0,0');claim();
assert.equal(press('enterTravel'),true);assert.equal(exits,1);

// Native ruin navigation uses the same semantic claim. Test the production
// dispatcher, stale-target rejection, and popup glyph, with actual router code.
const nativeRows=[{kind:'transitdoor',navigationAction:true,manualDoor:true,inputAction:'action3',action:'dev_ruin_world_door_0',key:'door',label:'Open Ruin Door',onPress(){opens++;}},
  {kind:'interactive',inputAction:'action1',action:'dev_ruin_world_1',key:'mechanism',label:'Mechanism',onPress(){throw Error('wrong mechanism');}}];
let liveNativeRows=nativeRows, lastPopup=null, torchHeld=true, available=true;
const nativeWindow={addEventListener(){}, AdventuringTools:{isHoldingTorch:()=>torchHeld},
  WorldPopupText:{syncInteractionPrompts(value){lastPopup=value;}},
  InputBindings:{getCurrentBindings:()=>({desktop:{enterTravel:'Space',interactA:'KeyE'}}),buttonLabel:code=>code.replace(/^Key/,'')}};
const nc=vm.createContext({window:nativeWindow,document:{getElementById:()=>({}),addEventListener(){}},console,inRuin:()=>true,currentRows:()=>liveNativeRows,refreshRows:()=>liveNativeRows,
  performance:{now:()=>100},lastRowsAt:100,lastRows:nativeRows,
  deps:{canUseAreaNavigation:()=>available},INPUT_CLAIM_OWNER:'dev-random-ruin',
  SLOT_ACTIONS:nativeWindow.ActionPromptUI?.archActions || ['action1','action2','action3','itemAction1','itemAction2'], // Production fixed-slot provider dependency.
  promptAnchor:{parent:true},lastAnchor:null,ruinRoot:()=>null,currentDevice:()=> 'desktop',activeScene:()=>({})});
vm.runInContext(read('docs/js/world-action-input-claims.js'),nc);
vm.runInContext(read('docs/js/action-prompt-ui.js'),nc);
nativeWindow.ActionPromptUI.init({getLastInputDevice:()=> 'desktop',inputBindings:{desktop:{enterTravel:'Space'}}});
const claimSource=sourceBetween(ruin,'  function liveClaimHandlers(row) {','  // Distance is deliberately left out:');
const popupSource=sourceBetween(ruin,'  function actionButtonsFromRows(rows) {','  function refreshRows(');
vm.runInContext(claimSource+'\n'+popupSource,nc);
const native=vm.runInContext('({'+sourceBetween(ruin,'    getDoorActionButtons() {','    invoke(index = 0) {')+'})',nc);
assert.deepEqual(names(native.getDoorActionButtons()),['dev_ruin_world_door_0']);
assert.equal(native.getDoorActionButtons()[0].inputAction,'action3');
assert.equal(native.invokeDoorAction('dev_ruin_world_door_0'),false);
assert.equal(native.invokeAction('dev_ruin_world_door_0'),false);
vm.runInContext('syncInputClaims(lastRows)',nc);
const nativeRoute=nativeWindow.GameplayInputRouter.route;
const nativePress=()=>{const result=nativeRoute('enterTravel','press',{source:'controller:Button0'});nativeRoute('enterTravel','release',{source:'controller:Button0'});return result;};
const beforeNative=opens;
assert.equal(nativeRoute('action1','press',{source:'touch:1'}),false,'held torch reserves Action 1');
assert.equal(nativeRoute('interact','press',{source:'keyboard:E'}),false);
assert.equal(nativePress(),true);assert.equal(opens,beforeNative+1);
liveNativeRows=[];assert.equal(nativePress(),true);assert.equal(opens,beforeNative+1,'turning away rejects stale door press');
liveNativeRows=nativeRows;available=false;nativePress();assert.equal(opens,beforeNative+1,'modal or character lock rejects stale native claim');
available=true;
vm.runInContext('syncWorldPopup(lastRows)',nc);
assert.equal(lastPopup.promptInputs.length,2,'physical world prompt remains visible beside the held torch');
assert.equal(lastPopup.promptInputs[1].actionId,'interactA');
assert.equal(lastPopup.promptInputs[1].label,'E');
assert.equal(lastPopup.promptInputs[0].actionId,'enterTravel');
assert.equal(lastPopup.promptInputs[0].label,'Space');
torchHeld=false;vm.runInContext('syncWorldPopup(lastRows);syncInputClaims(lastRows)',nc);
assert.equal(lastPopup.promptInputs[0].actionId,'enterTravel','stowing torch does not change door binding');
assert.equal(nativeWindow.GameplayInputRouter.claimFor('interactA')?.label,'Mechanism','stowing torch leaves the independent world binding available');
assert.match(game,/window\.AdventuringTools\?\.stow\?\.\(\)/,'holster paths retain torch stow callback');
console.log('torch recall and Enter / Travel door routing: PASS');
