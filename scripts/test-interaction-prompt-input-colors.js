#!/usr/bin/env node
'use strict';

const fs = require('fs');
const assert = require('assert');

const read = path => fs.readFileSync(path, 'utf8'); // Used to inspect the shipped source without needing a browser runtime.
const game = read('docs/game.js'); // Used to verify semantic input selection and structured prompt wiring.
const popup = read('docs/js/world-popup-text.js'); // Used to verify the segmented world-space row renderer.
const slotColors = read('docs/js/action-arch-slot-colors.js'); // Used to verify the shared action/dodge palette.
const style = read('docs/style.css'); // Used to verify the touch dodge button shares its prompt color.

assert(slotColors.includes("dodge: '#A78BFA'"), 'dodge has a distinct electric-violet input color');
assert(slotColors.includes('inputColors: INPUT_COLORS'), 'semantic prompt colors are exposed by the action arch');
assert(style.includes('var(--dodge-input-color, #A78BFA)'), 'the touch dodge arch uses the shared dodge color');
assert(game.includes('window.ActionPromptUI.resolveWorldPromptInputs(promptButtons, archLayout, lastInputDevice, worldInputForButton)'), 'game routes prompts through the extracted input resolver');
assert(game.includes('window.ActionPromptUI.createActionArchLayout(btns, heldMode, sitInteraction)'), 'game uses the extracted physical arch layout');
assert(game.includes("applyAbt('btnItemAction2', archLayout.slots[4]"), 'rendered item arch slots come from that same layout');
assert(game.includes('promptInputs,'), 'world prompt synchronization receives structured input hints');
assert(popup.includes('makeInteractionPlane'), 'interaction rows use segmented canvas rendering');
assert(popup.includes('INTERACTION_VERB_COLOR'), 'interaction verbs have a dedicated uncoded emphasis color');
assert(popup.includes('const mainFontPx = 98'), 'interaction inputs, verbs, and object words share the larger font');
assert(popup.includes('const connectorFontPx = 78'), 'connector words retain the former prompt size');
assert(popup.includes('const gapPx = 34'), 'interaction inputs have an extra separating space');
assert(popup.includes('const wordGapPx = 22'), 'zone entrance words have a visible separating space');
assert(!popup.includes('detailFontPx') && !popup.includes('verbFontPx') && !popup.includes('inputFontPx'), 'interaction rows use exactly two font sizes');
assert(popup.includes('INTERACTION_LIST_SCALE = 0.25'), 'interaction rows preserve the former physical baseline');
assert(popup.includes('INTERACTION_OBJECT_COLOR'), 'interaction object words use a separate color');
assert(popup.includes('verbAfterToIndex'), 'labels such as Hold to Take Egg emphasize the actual action verb');
assert(popup.includes('inputActionId: promptInput?.actionId'), 'interaction debug data preserves the semantic input ID');
assert(popup.includes('INTERACTION_CLEAR_GRACE_MS = 120'), 'transient empty action refreshes receive a short anti-flicker grace window');
assert(popup.includes('scheduleInteractionPromptClear()'), 'world prompt synchronization can defer only transient empty clears');
assert(popup.includes("if (options.enabled === false) clearInteractionPrompts();"), 'explicitly disabled world prompts still clear immediately');
assert(popup.includes('cancelInteractionPromptClear();'), 'a valid prompt refresh cancels any pending transient clear');


const between = (source,start,end) => { // Extracts production input paths for executable regression coverage.
  const a=source.indexOf(start),b=source.indexOf(end,a+start.length);
  assert(a>=0&&b>a,'Missing live prompt seam: '+start);
  return source.slice(a,b);
};
const live={controller:{interact:'Button0',toolSelect:'Button5',action1:'RightTrigger',action2:'LeftTrigger',action3:'Button2',enterTravel:'Button0'},desktop:{interact:'KeyE',enterTravel:'Space'}}; // Simulated player remaps.
let device='controller',faced=true,torch=true; // Changed by tests to cover touch, keyboard and owned controller presses.
const win={InputBindings:{
  getCurrentBindings:()=>live,
  buttonLabel:code=>({Button0:'A',Button5:'RB',Button2:'X',Button9:'Start',RightTrigger:'RT',LeftTrigger:'LT',KeyE:'E',Space:'Space'})[code]||'',
  resolveActionForButton:(dev,code)=>dev==='controller'?(code==='Button0'?'jump':Object.entries(live.controller).find(([,v])=>v===code)?.[0]||null):null,
},ActionArchSlotColors:{inputColors:{interact:'#aaa',jump:'#bbb',toolSelect:'#ccc',action1:'#ddd'}}}; // Same controller A Jump priority as the game.
const promptSource=read('docs/js/action-prompt-ui.js'); // Actual binding-label implementation.
new Function('window',read('docs/js/world-action-input-claims.js'))(win);
new Function('window','document',promptSource)(win,{getElementById:id=>id==='dialogueChoiceSelectionStyle'?{}:null}); // Ignore unrelated DOM CSS initialization.
win.ActionPromptUI.init({getLastInputDevice:()=>device,inputBindings:live});
assert.equal(win.ActionPromptUI.actionPromptGlyph('interact'),'','Jump-owned A is not shown for Interact');
assert.equal(win.ActionPromptUI.requiresInteractFallback('controller'),true,'Jump-owned Interact requires a physical arch fallback');
assert.equal(win.ActionPromptUI.controllerActionAvailable('toolSelect',true),true,'strict Tool Select availability resolves to actual owner');
assert.equal(win.ActionPromptUI.actionPromptGlyph('toolSelect'),'RB','Tool Select uses its rebound controller button');
assert.equal(win.ActionPromptUI.resolveWorldPromptInputs([{action:'climb_branch'}],null,'touch')[0].label,'Jump','popup-only climb keeps its Jump hint on touch');
device='desktop';assert.equal(win.ActionPromptUI.actionPromptGlyph('interact'),'E','desktop keeps E');
const ids=(buttons,mode='tool')=>win.ActionPromptUI.resolveWorldPromptInputs(
  buttons,win.ActionPromptUI.createActionArchLayout(buttons,mode,false),device).map(x=>x.actionId); // Actual shared production layout and input resolver.
const climb={action:'climb_branch'},first={action:'obj_first'},item={action:'consume_held_item'}; // Prompts that occupy different physical slots.
const rubble={action:'shattercask_collect',inputAction:'interact'}; // Interact is Jump on pad inside the ruin.
const torchSwing={action:'torch_swing'},torchThrow={action:'torch_throw'},door={action:'dev_ruin_world_door_0',inputAction:'action3',navigationAction:true}; // Torch reserves first two arch slots.
device='controller';
assert.deepEqual(ids([climb,first]),['jump','action1'],'popup-only Jump does not shift Action 1');
assert.deepEqual(ids([first,item]),['action1','itemAction1'],'item and tool slots stay separate');
assert.equal(win.ActionPromptUI.resolveWorldPromptInputs([first,item],win.ActionPromptUI.createActionArchLayout([first,item],'tool',false),'touch')[1].label,'Item Action 1','touch item hint names the actual item arch button');
assert.deepEqual(win.ActionPromptUI.createActionArchLayout([first,item],'item',false).slots.slice(0,2),[first,item],'item mode fills consecutive physical slots');
assert.deepEqual(win.ActionPromptUI.createActionArchLayout([climb,first],'tool',false).slots.slice(0,2),[first,undefined],'climb-only actions never occupy the physical arch');
assert.deepEqual(ids([rubble]),['action1'],'rubble now shows RT rather than Jump A');
assert.deepEqual(ids([torchSwing,torchThrow,door]),['action1','action2','enterTravel'],'torch door keeps its separate controller binding');
live.controller.enterTravel=null;
assert.equal(win.ActionPromptUI.resolveWorldPromptInputs([door],null,'controller')[0].label,'','unbound travel has no controller hint');
live.controller.enterTravel='Button0';live.controller.interact='Button9';
assert.deepEqual(ids([rubble]),['interact'],'working remapped Interact stays available');
device='touch';live.controller.interact='Button0';
assert.deepEqual(ids([rubble]),['action1'],'touch uses physical Action 1, not nonexistent Interact button');
assert.deepEqual(ids([torchSwing,torchThrow,door]),['action1','action2','action3'],'touch torch door uses third arch slot');
device='desktop';
assert.deepEqual(ids([rubble]),['interact'],'keyboard keeps Interact E');
assert.equal(ids(Array.from({length:6},(_,i)=>({action:'obj_'+i})))[5],'','overflow cannot invent Action 6');

const shatter=read('docs/js/shattercasks.js'); // Real pickup prompt owner.
const vase={id:'v',exploded:false,carried:false,promptButtons:[{label:'Pick up Shattercask',inputAction:'interact'}]}; // A nearby physical shattercask.
const burMap=new Map([['ruin',{vases:new Map([['v',vase]])}]]); // Active area used for pickup validation.
const pickup=new Function('window','held','promptClaim','records','area','facedShattercask','playerPosition',
  between(shatter,'  function promptButtons() {','  function baseHeight(')+'return promptButtons;')(
  {...win,WorldActionInputClaims:{claimFor:()=>({ownerId:'shattercask'})}},
  null,'vase:v',burMap,()=> 'ruin',()=>faced?vase:null,()=>({})); // Real faced-target and claim logic.
device='controller';
assert.equal(pickup()[0].inputAction,'toolSelect','Shattercask pickup uses Tool Select while A jumps');
live.controller.toolSelect='Button0';
assert.equal(pickup(),null,'remapped Tool Select on Jump cannot be offered');
live.controller.toolSelect='Button5';live.controller.interact='Button9';
assert.equal(pickup()[0].inputAction,'interact','working remapped Interact remains usable');
live.controller.interact=null;
assert.equal(pickup()[0].inputAction,'toolSelect','unbound Interact falls back to selector');
device='touch';faced=false;
assert.equal(pickup(),null,'touch selector only offers faced target');
faced=true;assert.equal(pickup()[0].inputAction,'toolSelect','touch offers its real tool button');
device='desktop';assert.equal(pickup()[0].inputAction,'interact','keyboard pickup remains E');

const ruin=read('docs/js/dev-random-ruin-interactions.js'); // Separate V50 popup bridge.
assert(!ruin.includes('function bindingLabel(') && !ruin.includes('TOUCH_PROMPT_LABELS'), 'native ruin no longer duplicates binding labels or touch input vocabulary');
assert.equal(win.ActionPromptUI.worldPromptLabel('action3','touch'),'Action 3','native touch input names its physical third button');
assert.equal(win.ActionPromptUI.worldPromptLabel('itemAction1','touch'),'Item Action 1','item half of touch arch is named accurately');
live.controller.action4='Button9'; live.desktop.action4='KeyE'; live.controller.interact=null; live.desktop.interact=null;
assert.equal(win.ActionPromptUI.worldPromptLabel('itemAction1','controller'),'Start','the display alias resolves the actual remapped fourth physical action');
assert.equal(win.ActionPromptUI.worldPromptLabel('itemAction1','desktop'),'E');
assert.equal(win.ActionPromptUI.worldPromptLabel('action4','touch'),'Item Action 1');
delete live.controller.action4;delete live.desktop.action4;live.controller.interact='Button0';live.desktop.interact='KeyE';
assert.equal(win.ActionPromptUI.worldPromptLabel('interact','touch'),'','no standalone touch Interact button is advertised');
assert.equal(win.ActionPromptUI.worldPromptLabel('interact','controller'),'','ruin controller A cannot be Interact while Jump owns it');
let result=null; // Captures real bridge output without rendering a scene.
const deps={window:{...win,AdventuringTools:{isHoldingTorch:()=>torch},WorldPopupText:{syncInteractionPrompts:o=>{result=o;}}},
  actionButtonsFromRows:rows=>rows.map(r=>({action:r.action,inputAction:r.inputAction||'action1',navigationAction:r.navigationAction===true,worldInput:win.GameplayInputRouter.worldInputForSlot(r.inputAction||'action1'),worldInteraction:true})),
  PROXIMITY_DOOR_KINDS:new Set(['transitdoor']),promptAnchor:{parent:true},lastAnchor:null,
  ruinRoot:()=>null,currentDevice:()=>device,inRuin:()=>true,activeScene:()=>null}; // Minimal scene-independent test inputs.
const syncRuin=new Function(...Object.keys(deps),
  between(ruin,'  function syncWorldPopup(rows) {','  function refreshRows(')+'return syncWorldPopup;')(...Object.values(deps));
const row={kind:'transitdoor',action:'dev_ruin_world_door_0',inputAction:'action3',navigationAction:true},other={kind:'mechanism',action:'dev_ruin_world_1'}; // Door and unrelated action controls.
const nativeIds=rows=>{syncRuin(rows);return result.promptInputs.map(p=>p.actionId);}; // Real bridge hints.
device='controller';assert.deepEqual(nativeIds([row]),['enterTravel'],'native controller torch door uses travel');
assert.deepEqual(nativeIds([other,row]),['interactA','enterTravel'],'world binding remains visible while holding a torch');
device='touch';assert.deepEqual(nativeIds([other,row]),['action3'],'touch keeps the equipped torch slots');
assert.deepEqual(nativeIds([row]),['action3'],'native touch torch door shows third action');
device='keyboard';assert.deepEqual(nativeIds([row]),['enterTravel'],'keyboard door uses its own binding');
torch=false;assert.deepEqual(nativeIds([row]),['enterTravel'],'normal door also uses travel');

// Exercise the shipped palette and binding resolver for default keys, remaps, and overlapping prompts.
new Function('window','document',slotColors)(win,{readyState:'loading',addEventListener(){}});
new Function('window',read('docs/js/input-bindings.js'))(win);
win.InputBindings.init({INPUT_DEFAULTS:{actions:['enterTravel','interactA','interactB'].map(id=>({id,context:'world'}))},getInputBindings:()=>live});
Object.assign(live.desktop,{interactA:'KeyE',interactB:'KeyR',action3:'KeyF'});
Object.assign(live.controller,{interactA:'Button2',interactB:'Button3'});
const interactions = [{action:'inspect',label:'Inspect Lever',worldInput:'interactA'},
  {action:'take',label:'Take Rope',worldInput:'interactB'}]; // Real logical prompt IDs, independent of the displayed key names.
const promptHints = (rows,device) => win.ActionPromptUI.resolveWorldPromptInputs(rows,null,device).map(({label,color})=>[label,color]); // Physical input segment only.
assert.deepEqual(promptHints(interactions,'desktop'),[['E','#66B7FF'],['R','#FFD23F']]);
assert.deepEqual(promptHints(interactions,'controller'),[['X','#66B7FF'],['Y','#FFD23F']]);
const overflow={action:'obj_extra',worldInput:null};
assert.equal(win.ActionPromptUI.resolveWorldPromptInputs([overflow],{slots:[overflow]},'controller')[0].label,'','unassigned world row cannot advertise RT');
assert.deepEqual(promptHints([...interactions,door],'controller'),[['X','#66B7FF'],['Y','#FFD23F'],['A','#B8C5C0']]);
assert.deepEqual(promptHints([door],'desktop'),[['Space','#B8C5C0']]);
live.desktop.jump='Space';
assert.deepEqual(promptHints([climb,door],'desktop'),[['','#6EE7B7'],['Space','#B8C5C0']],'a door owns Space over Jump');
assert.deepEqual(promptHints([climb],'desktop'),[['Space','#6EE7B7']],'Jump resumes as soon as travel is unavailable');
live.controller.enterTravel='Button2';
assert.deepEqual(promptHints([...interactions,door],'controller'),[['','#66B7FF'],['Y','#FFD23F'],['X','#B8C5C0']],'travel owns a remapped shared X');
live.desktop.interactA='KeyR';
live.desktop.interactB='KeyE';
assert.deepEqual(promptHints(interactions,'desktop'),[['R','#66B7FF'],['E','#FFD23F']],'the color follows the semantic action after remapping');
live.desktop.interactB='KeyR';
assert.deepEqual(promptHints(interactions,'desktop'),[['R','#66B7FF'],['','#FFD23F']],'only the winning action shows a shared binding');
assert.deepEqual(promptHints([{...interactions[0],allowed:false},interactions[1]],'desktop'),[['','#66B7FF'],['R','#FFD23F']],'a blocked action cannot conceal the usable binding');

const html=read('docs/index.html'),bootstrap=read('docs/js/dev-random-ruin-bootstrap.js'); // Both script loaders must invalidate stale cached builds.
const hasVersionTag=(source,file)=>{ // Token value is intentionally not pinned: the cache-bust checker verifies it changed with the module.
  const tail=source.split(file+'?v=')[1];
  return !!tail && /^[A-Za-z0-9_-]+/.test(tail);
};
for(const file of ['game.js','js/action-prompt-ui.js','js/world-popup-text.js','js/shattercasks.js'])
  assert(hasVersionTag(html,file),file+' needs a versioned loader entry');
assert(hasVersionTag(bootstrap,'js/dev-random-ruin-interactions.js'),'ruin adapter needs a versioned bootstrap entry');

console.log('interaction prompt colors and real input routes: PASS');
