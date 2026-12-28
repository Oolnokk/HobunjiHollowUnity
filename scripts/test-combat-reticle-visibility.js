#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

const melee = fs.readFileSync('docs/js/combat/melee-hud-reticle.js', 'utf8'); // Used to verify melee sight suppression and visibility wiring.
const ranged = fs.readFileSync('docs/js/combat/ranged-hud-reticle.js', 'utf8'); // Used to verify ranged sight suppression and visibility wiring.
const index = require('./classic-script-group-index.js').expandClassicScriptGroups(); // Used to verify both changed HUD modules are cache-invalidated.
const inputSettings = fs.readFileSync('docs/js/input-settings-panel.js', 'utf8'); // Used to ensure Settings cannot reload a stale unversioned ranged reticle over the parser-loaded module.

for (const [label, source] of [['melee', melee], ['ranged', ranged]]) {
  const predicate = source.match(/function gameplayReticleSuppressed\([^)]*\) \{[\s\S]*?\n  \}/)?.[0] || ''; // Checked term-by-term so declaration order inside the predicate does not matter.
  assert.ok(predicate, `${label} reticle must define gameplayReticleSuppressed()`);
  const context={window:{AuthoredCutsceneRuntime:{isActive:()=>true}},document:{getElementById:()=>null}};
  vm.runInNewContext(predicate+'\nsuppressed=gameplayReticleSuppressed;',context);
  assert.equal(context.suppressed(),true,`${label} cutscene action cards suppress the reticle without dialogue`);
  context.window.AuthoredCutsceneRuntime.isActive=()=>false;
  context.document.getElementById=id=>id==='introductionLoadingScreen'?{}:null;
  assert.equal(context.suppressed(),true,`${label} introduction loading suppresses the reticle`);
  context.document.getElementById=()=>null;
  assert.equal(context.suppressed(),false,`${label} cleanup restores ordinary visibility`);
  context.window.MusicMinigame={state:{active:true,instrumentMode:'puzzle'}}; // Music overlay's real state getter is authoritative, even if an instrument is still drawn.
  assert.equal(context.suppressed(),true,`${label} reticle hides during the instrument's puzzle mode`);
  context.window.MusicMinigame.state={active:true,instrumentMode:'performance'};
  assert.equal(context.suppressed(),true,`${label} reticle stays hidden when switching to performance mode`);
  context.window.MusicMinigame={state:null,ambientActive:true};
  assert.equal(context.suppressed(),false,`${label} ambient NPC performances do not hide the player's combat reticle`);
  context.window.MusicMinigame.state={active:false};
  assert.equal(context.suppressed(),false,`${label} inactive music sessions restore the reticle`);
  let plateActive=true; // Test the separate timed-score ownership before the instrument interface opens.
  context.window.Combat={deps:{getCurrentArea:()=> 'puzzle-cave'}};
  context.window.MelodyCameraFraming={isPlateActive:area=>area==='puzzle-cave'&&plateActive};
  assert.equal(context.suppressed(),true,`${label} reticle hides on a timed melody plate before opening the instrument`);
  plateActive=false;
  assert.equal(context.suppressed(),false,`${label} reticle returns after stepping off the plate`);
  plateActive=true;
  context.window.Combat.deps.getCurrentArea=()=> 'farm';
  assert.equal(context.suppressed(),false,`${label} other-area melodies do not suppress the reticle`);

  for (const [pattern, what] of [
    [/isDialogueOpen\?\.\(\)/, 'authoritative dialogue-open state'],
    [/getElementById\('npcDialogue'\)[\s\S]*classList\.contains\('open'\)/, 'visible dialogue fallback'],
    [/HOBUNJI_CHARACTER_VIEW_STATUS\?\.enabled/, 'Character View'],
    [/sitInteraction\.phase !== 'out'/, 'seated state'],
  ]) {
    assert.match(predicate, pattern, `${label} reticle must suppress itself for ${what}`);
  }
}

assert.match(
  melee,
  /const visible = !!root && meleeWeaponDrawn\(\) && !gameplayReticleSuppressed\(\);/,
  'melee reticle visibility must honor the shared suppression predicate',
);
// Ranged and utility visibility share suppression; executed through the real module below.
assert.match(index, /ranged-hud-reticle\.js\?v=[A-Za-z0-9_-]+/, 'ranged reticle change must be cache-invalidated');
assert.match(index, /melee-hud-reticle\.js\?v=[A-Za-z0-9_-]+/, 'melee reticle change must be cache-invalidated');
assert.doesNotMatch(
  inputSettings,
  /RUNTIME_HELPER_SCRIPTS[\s\S]{0,800}['"]js\/combat\/ranged-hud-reticle\.js['"]/,
  'Settings must not dynamically reload ranged-hud-reticle.js from an unversioned URL',
);

// Exercise the actual HUD module with a minimal DOM and no drawn ranged weapon.
{
  let held = false, suppressed = false, current = null, hitChecks = 0;
  const host = { appendChild(node) { current = node; node.isConnected = true; } };
  const world = {
    AdventuringTools: { isThrowAiming: () => held },
    RangedWeapons: { equippedRangedKey: () => 'hatchet', wouldHitHostile: () => { hitChecks++; return false; }, wouldHitShattercask: () => false },
    AuthoredCutsceneRuntime: { isActive: () => suppressed },
    RuntimeFrameScheduler: { register() {}, unregister() {} },
  };
  const document = { readyState:'complete', getElementById: id => id === 'canvasWrap' ? host : id === 'rangedHudReticle' ? current : null,
    createElement: () => ({ style:{}, setAttribute(){}, addEventListener(){}, remove(){this.isConnected=false;} }) };
  vm.runInNewContext(ranged, {window:world, document});
  assert.equal(current.style.display, 'none', 'stowed ranged slot does not display a sight');
  held = true; world.RangedHudReticle.refresh();
  assert.equal(current.style.display, 'block', 'held torch displays existing ranged sight');
  assert.ok(hitChecks > 0, 'visible torch uses the existing prediction hook');
  suppressed = true; world.RangedHudReticle.refresh();
  assert.equal(current.style.display, 'none', 'cutscene still suppresses torch sight');
  suppressed = false; held = false; world.RangedHudReticle.refresh();
  assert.equal(current.style.display, 'none', 'release or cancel immediately hides torch sight');
}
// Gameplay is authoritative even when movement skips updating the quick-switch HUD.
{
  let activeTool = 'ranged', heldMode = 'tool', equipped = 'crossbow';
  let torch = false, torchAim = false, dialogue = false, buttonActive = false, buttonLabel = 'Switch to ranged weapon';
  let current = null, hitChecks = 0, shatterChecks = 0, hostileHit = false, shatterHit = false;
  const host = { appendChild(node) { current = node; node.isConnected = true; } };
  const button = { classList: { contains: () => buttonActive }, getAttribute: () => buttonLabel };
  const deps = { getHeldMode: () => heldMode, getActiveTool: () => activeTool, isDialogueOpen: () => dialogue };
  const world = {
    Combat: { deps },
    AdventuringTools: { isHoldingTorch: () => torch, isThrowAiming: () => torchAim },
    RangedWeapons: {
      equippedRangedKey: () => equipped,
      wouldHitHostile: () => { hitChecks++; return hostileHit; },
      wouldHitShattercask: () => { shatterChecks++; return shatterHit; },
    },
    RuntimeFrameScheduler: { register() {}, unregister() {} },
  };
  const document = { readyState: 'complete', getElementById: id => id === 'canvasWrap' ? host : id === 'rangedHudReticle' ? current : id === 'btnWeaponSwitch' ? button : null,
    createElement: () => ({ style: {}, setAttribute(){}, addEventListener(){}, remove(){this.isConnected=false;} }) };
  vm.runInNewContext(ranged, {window:world, document});
  const api = world.RangedHudReticle;
  assert.equal(current.style.display, 'block', 'drawn ranged sight ignores stale inactive switch button and wrong label');
  const white = current.style.filter;
  hostileHit = true; api.refresh();
  assert.notEqual(current.style.filter, white, 'hostile hit changes sight color');
  const red = current.style.filter;
  current.remove(); api.refresh();
  assert.equal(current.style.filter, red, 'recreated image restores retained hostile hit color');
  hostileHit = false; shatterHit = true; api.refresh();
  assert.notEqual(current.style.filter, white, 'shattercask hit changes sight color');
  assert.notEqual(current.style.filter, red, 'shattercask color differs from hostile color');
  const orange = current.style.filter;
  current.remove(); api.refresh();
  assert.equal(current.style.filter, orange, 'recreated image restores retained shattercask hit color');
  hostileHit = true; api.refresh();
  assert.equal(current.style.filter, red, 'hostile hit takes priority over shattercask');
  hostileHit = false; shatterHit = false; api.refresh();
  assert.equal(current.style.filter, white, 'clear aim restores neutral color');
  buttonActive = true; buttonLabel = 'Switch to melee weapon';
  heldMode = 'none'; api.refresh();
  assert.equal(current.style.display, 'none', 'holster wins over stale active ranged switch');
  const checks = hitChecks + shatterChecks;
  api.refresh();
  assert.equal(hitChecks + shatterChecks, checks, 'hidden sight performs no hit prediction');
  heldMode = null; activeTool = null; api.refresh();
  assert.equal(current.style.display, 'none', 'explicitly empty authoritative state never falls back to stale HUD');
  heldMode = 'tool'; activeTool = 'weapon'; api.refresh();
  assert.equal(current.style.display, 'none', 'melee selection hides ranged sight');
  activeTool = 'ranged'; equipped = null; api.refresh();
  assert.equal(current.style.display, 'none', 'empty ranged slot hides sight');
  equipped = 'crossbow'; dialogue = true; api.refresh();
  assert.equal(current.style.display, 'none', 'dialogue suppresses a drawn ranged sight');
  assert.equal(api.diagnostics().suppressed, true, 'mobile diagnostics report suppression');
  assert.equal(api.diagnostics().activeTool, 'ranged', 'mobile diagnostics report actual selection');
  dialogue = false; torch = true; api.refresh();
  assert.equal(current.style.display, 'none', 'held torch overrides stale ranged selection');
  torchAim = true; api.refresh();
  assert.equal(current.style.display, 'block', 'torch aiming still shows the sight');
  torch = false; torchAim = false; world.Combat.deps = {};
  api.refresh();
  assert.equal(current.style.display, 'block', 'pre-init compatibility fallback still works');
  api.dispose();
  assert.equal(api.diagnostics().connected, false, 'disposing the HUD disconnects its image');
}
// The same HUD node switches to a neutral utility ring without invoking combat prediction.
{
  let slot = 'adventuring', mode = 'tool', jug = true, torchAim = false, suppressed = false, planning = false;
  let current = null, hitChecks = 0, created = 0, writes = 0, suppressionChecks = 0;
  const equipmentSlots = {shovel:'shovel1', hoe:'hoe1', axe:'axe1', pick:'pick1', harpoon:'harpoon1', machete:'machete1'}; // Live gear map used by the EquipmentPanel bridge.
  const host = { appendChild(node) { current = node; node.isConnected = true; } };
  const world = {
    Combat: { deps: { getActiveTool: () => slot, getHeldMode: () => mode, equipmentSlots } },
    FarmworkUI: { isPlanning: () => planning },
    AdventuringJug: { held: () => jug && slot === 'adventuring' && mode === 'tool' },
    AdventuringTools: { isThrowAiming: () => torchAim },
    RangedWeapons: { equippedRangedKey: () => 'crossbow', wouldHitHostile: () => { hitChecks++; return true; } },
    AuthoredCutsceneRuntime: { isActive: () => { suppressionChecks++; return suppressed; } },
    RuntimeFrameScheduler: { register() {}, unregister() {} },
  };
  const document = { readyState: 'complete', getElementById: id => id === 'canvasWrap' ? host : id === 'rangedHudReticle' ? current : null,
    createElement: () => {
      created++;
      const style = new Proxy({}, {set(obj,key,value){writes++;obj[key]=value;return true;}}); // Count even redundant writes in the utility hot path.
      return new Proxy({style,setAttribute(){},addEventListener(){},remove(){this.isConnected=false;}}, {set(obj,key,value){if(key==='src')writes++;obj[key]=value;return true;}});
    } };
  vm.runInNewContext(ranged, {window:world, document});
  const api = world.RangedHudReticle;
  const circle = current.src;
  assert.match(decodeURIComponent(circle), /<circle[^>]*fill="none"/, 'jug has a hollow circle');
  assert.equal(current.style.display, 'block');
  assert.equal(current.style.left, '50%');
  assert.equal(current.style.top, '50%');
  assert.equal(current.style.filter, 'none');
  assert.equal(api.diagnostics().utilityVisible, true);
  assert.equal(api.diagnostics().jugHeld, true);
  assert.equal(hitChecks, 0, 'utility aim never queries combat hits');
  const beforeWrites = writes, beforeSuppression = suppressionChecks;
  for (let frame=0; frame<60; frame++) api.refresh();
  assert.equal(writes, beforeWrites, 'steady jug aim performs zero DOM/source writes');
  assert.equal(suppressionChecks - beforeSuppression, 60, 'suppression runs once per visible frame');
  for (const tool of ['shovel', 'hoe', 'axe', 'pick', 'harpoon', 'machete']) {
    slot = tool; api.refresh();
    assert.equal(current.src, circle, tool + ' shares the utility circle');
    assert.equal(current.style.display, 'block');
  }
  assert.equal(created, 1, 'tool changes reuse one HUD node');
  slot = 'shovel'; equipmentSlots.shovel = null; api.refresh();
  assert.equal(current.style.display, 'none', 'empty selected slot is not a held tool');
  equipmentSlots.shovel = 'shovel2'; api.refresh();
  assert.equal(current.style.display, 'block', 'equipping the selected slot restores the sight');
  planning = true; api.refresh();
  assert.equal(current.style.display, 'none', 'farm planning owns its own tile targeting');
  planning = false; api.refresh();
  assert.equal(current.style.display, 'block', 'normal tool sight returns after planning');
  slot = 'weapon'; api.refresh();
  assert.equal(current.style.display, 'none', 'melee owns its own sight');
  slot = 'ranged'; api.refresh();
  assert.equal(current.src, 'assets/hud/hud_reticle.png');
  assert.notEqual(current.style.filter, 'none');
  assert.ok(hitChecks > 0, 'ranged hit prediction preserved');
  slot = 'adventuring'; jug = false; torchAim = true; api.refresh();
  assert.equal(current.src, 'assets/hud/hud_reticle.png', 'torch throw retains combat art');
  torchAim = false; api.refresh();
  assert.equal(current.style.display, 'none', 'idle torch preserves original behavior');
  jug = true; api.refresh();
  assert.equal(current.src, circle);
  current.remove(); api.refresh();
  assert.equal(current.src, circle, 'recreated node restores the utility circle');
  assert.equal(current.style.filter, 'none');
  suppressed = true; api.refresh();
  assert.equal(current.style.display, 'none');
  suppressed = false; api.refresh();
  assert.equal(current.style.display, 'block');
  mode = 'item'; api.refresh();
  assert.equal(current.style.display, 'none', 'held inventory item does not display tool sight');
  mode = 'none'; api.refresh();
  assert.equal(current.style.display, 'none', 'holstering hides sight');
  world.__hobunjiFurnitureDebug = {sitInteraction: {phase: 'active'}};
  let bowl = true;
  world.FamilyMeals = {hasUneatenBowl: () => bowl};
  mode = 'tool'; slot = 'ranged';
  const beforeMealChecks = hitChecks;
  api.refresh();
  assert.equal(current.src, circle, 'seated meal gets the neutral gameplay ring, even if a ranged weapon was drawn');
  assert.equal(current.style.display, 'block');
  assert.equal(hitChecks, beforeMealChecks, 'seated meal never triggers combat prediction');
  suppressed = true; api.refresh();
  assert.equal(current.style.display, 'none', 'cutscene still suppresses the meal sight');
  suppressed = false; bowl = false; api.refresh();
  assert.equal(current.style.display, 'none', 'no meal sight after eating');
  api.dispose();
  assert.equal(api.diagnostics().connected, false);
}
console.log('Combat and utility reticle visibility checks passed.');
