'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const game=fs.readFileSync('docs/game.js','utf8');
const window={};
vm.runInNewContext(fs.readFileSync('docs/js/world-action-input-claims.js','utf8'),{window,console});
const router=window.GameplayInputRouter;
const row=(action,extra={})=>({action,label:action,icon:'!',allowed:true,...extra});
const isWorld=b=>b.world===true;
const names=rows=>Array.from(rows,b=>b.action);
const worldRows=[row('talk',{world:true,worldInput:'interactA'}),row('trade',{world:true,worldInput:'interactB'}),row('gift',{world:true}),row('offer',{world:true,allowed:false})];
const nav=row('door',{world:true,navigationAction:true,inputAction:'action3',worldInput:'enterTravel'});
const tool=row('swing');
for(let n=0;n<=4;n++){
 const rows=worldRows.slice(0,n);
 const result=router.projectWorldOverflow(rows,isWorld);
 if(n<=2)assert.equal(result,rows);
 else{
  assert.deepEqual(names(result),['talk','overflow_world']);
  assert.equal(result[1].worldInput,'interactB');
  assert.deepEqual(names(result[1].overflowChoices),names(rows.slice(1)));
 }
}
const mixed=router.projectWorldOverflow([tool,...worldRows,nav],isWorld);
assert.deepEqual(names(mixed),['swing','talk','overflow_world','door']);
assert.equal(mixed[3],nav);
assert.equal(mixed[2].overflowChoices[2].allowed,false);
const seat={phase:'active'};
const controls=router.seatedControlButtons(seat,true,row('temple_pray'),row('obj_eat_meal'));
assert.deepEqual(names(controls),['obj_stand','calendar_wait','temple_pray','obj_eat_meal']);
const projected=router.projectControlOverflow(controls,'seated');
assert.deepEqual(names(projected),['obj_stand','calendar_wait','overflow_control']);
assert.deepEqual(names(projected[2].overflowChoices),['temple_pray','obj_eat_meal']);
assert.equal(projected[2].inputAction,'action3');
assert.equal(projected[2].worldInteraction,false);
for(const code of ['Button0','Button1','Button2','Button3','Button9','Button11','RightStickLeft','RightStickRight','RightStickUp','RightStickDown'])assert.equal(router.stickForOverflowOpener('controller:'+code),'left');
for(const code of ['Button4','Button5','Button8','Button10','LeftTrigger','RightTrigger'])assert.equal(router.stickForOverflowOpener('controller:'+code),'right');
assert.equal(router.overflowNeedsHold(row('corpse_hold_loot')),true);
assert.equal(router.overflowNeedsHold(row('obj_trade')),false);
assert.equal(router.overflowNeedsHold(row('obj_hold',{holdSeconds:1})),true);
router.configure({isInCombat:()=>true});
const combatRows=[row('talk',{world:true}),row('trade',{world:true}),row('corpse_hold_loot',{world:true,worldInteraction:true,requiresHold:true})];
const combatWheel=router.projectWorldOverflow(combatRows,isWorld);
assert.equal(combatWheel[1].overflowChoices.find(b=>b.action==='corpse_hold_loot').allowed,false,'combat-ineligible hold remains visible but cannot be committed');
router.configure({isInCombat:()=>false});
const burden=controls.map(b=>({...b,controlState:'burden'}));
const burdenRows=router.projectControlOverflow([...burden,nav],'burden');
const layout=router.createActionArchLayout(burdenRows,'tool',null);
assert.equal(layout.slots[2].action,'overflow_control','independent travel must not steal control-state Action 3');
assert.equal(layout.slots[3].action,'door','travel still has a touch slot');
assert.equal(router.createActionArchLayout(burdenRows,'item',null).slots[2].action,'overflow_control','item mode preserves fixed control Action 3 too');
assert.equal(router.createActionArchLayout(burdenRows,'item',null).slots[3].action,'door');
assert.equal(router.createActionArchLayout([row('ordinary',{inputAction:'action3'}),nav],'tool',null).slots[2].action,'door','ordinary navigation precedence is unchanged');
router.setClaims('test-item-claim',[{actionId:'action4',showInArch:true,label:'Context',onPress(){}}]);
assert.equal(router.createActionArchLayout(burdenRows,'tool',null).slots[3].action,'door','an unrelated contextual overlay cannot hide relocated travel');
router.clearClaims('test-item-claim');

// Exercise the real physical overflow executor in isolation, not a copied implementation.
const start=game.indexOf('      let heldOverflowSelection=null;');
const end=game.indexOf('      function physicalGameplayExecutor(',start);
assert(start>=0&&end>start);
let mode=null,entries=[],selected=0,commits=[],toasts=[],aim={col:4,row:5},live=mixed[2];
window._desktopSelectionArc={
 openEntries(name,rows){mode='entries:'+name;entries=rows;selected=0;},
 currentMode:()=>mode, releaseSelection(){if(!entries[selected]?.disabled)entries[selected]?.onSelect?.();mode=null;},
 close(){mode=null;}
};
const scope={window,currentArea:'farm',sitInteraction:null,nearbyNpcWalker:null,
 getReticleTile:()=>aim,menuOpen:false,dialogueOpen:false,paused:false,farmEditMode:false,
 prepareWorldInput:()=>live,computeActionButtons:()=>projected,
 executeActionButton:b=>commits.push(b.action),executeSeatedControl:b=>commits.push(b.action),
 showToast:s=>toasts.push(s),heldWorldInputSource:null,heldChargeInputId:null,actionHeldDown:false,
 heldItemActionPresses:new Set(),campfireActionPresses:new Set(),beginHeldItemActionDescriptor:()=>false};
vm.createContext(scope);
vm.runInContext(game.slice(start,end)+'\nthis.openOverflow=overflowExecutor;',scope);
function open(button,source='controller:Button3'){const fn=scope.openOverflow(button,source);assert.equal(fn(button.inputAction,'press'),true);return fn;}
let fn=open(live);assert.equal(entries[0].id,'cancel');fn('interactB','release');assert.deepEqual(commits,[]);
fn=open(live);selected=1;fn('interactB','release');assert.deepEqual(commits,['trade']);
fn=open(live);selected=2;fn('interactB','cancel');assert.deepEqual(commits,['trade']);
fn=open(live);selected=2;aim={col:8,row:5};fn('interactB','release');assert.deepEqual(commits,['trade']);aim={col:4,row:5};
fn=open(live);selected=3;fn('interactB','release');assert.deepEqual(commits,['trade']);
const holdWheel={...live,overflowChoices:[row('corpse_hold_loot',{requiresHold:true})]};
live=holdWheel;fn=open(live);selected=1;fn('interactB','release');assert.equal(toasts.length,1);
fn=open(live);assert.deepEqual(commits,['trade','corpse_hold_loot']);fn('interactB','release');
scope.sitInteraction=seat;fn=open(projected[2]);selected=2;fn('action3','release');assert.deepEqual(commits,['trade','corpse_hold_loot','obj_eat_meal']);
console.log('PASS action overflow: capacity, dedicated slots, opener hand, cancellation, stale targets, hold-only choice and seated fourth action');
