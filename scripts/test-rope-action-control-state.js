'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = path => fs.readFileSync(path,'utf8');
const window = {};
vm.runInNewContext(read('docs/js/world-action-input-claims.js'),{window,console});
const router=window.GameplayInputRouter;
const ride={shaftRopeId:null,braking:false,rideEpoch:1};
let currentRide=ride, available=true;
const calls=[];
const getButton=id=>available?router.ropeControlButtons(currentRide).find(b=>b.inputAction===id):null;
const executor=()=>router.createRopeControlExecutor(currentRide,()=>currentRide,getButton,
  (r,held,canceled)=>{calls.push([r,held,!!canceled]);r.braking=held;return true;});
const press=(id,source)=>router.routePhysical(id,'press',{source,exclusive:true},executor());
const end=(source,phase='release')=>router.routePhysical(null,phase,{source});
const names=rows=>Array.from(rows,row=>row?.action);
router.setClaims('nearby-world',[{actionId:'action3',label:'Open',showInArch:true},{actionId:'interactA',label:'Talk',showInArch:true}]);
for(const mode of ['tool','item','none']){
  const rows=router.ropeControlButtons(ride);
  const unrelated={action:'unrelated_tool',inputAction:'action3',allowed:true,fixedInput:true};
  assert.deepEqual(names(router.createActionArchLayout([...rows,unrelated],mode,null).slots),[undefined,'rope_brake',undefined,undefined,undefined]);
  for(const row of rows){
    assert.equal(row.inputAction,'action2');
    assert.equal(row.controlState,'rope');
    assert.equal(row.worldInput,null);
    assert.equal(row.worldInteraction,false);
    assert.equal(row.fixedInput,true);
  }
}
assert.equal(router.ropeControlButtons({shaftRopeId:'shaft'})[0].label,'Hold to Brake');
assert.equal(router.ropeControlButtons(null).length,0);
for(const source of ['keyboard:KeyF','controller:RightTrigger','touch-arch:7']){
  assert(press('action2',source));assert(ride.braking);
  assert(press('action2',source),'repeat is owned by the original physical edge');
  assert.equal(calls.length,1);
  assert(end(source));assert.equal(ride.braking,false);
  assert.equal(calls.length,2);
  calls.length=0;
}
assert(press('action2','cancel'));assert(ride.braking);
assert(end('cancel','cancel'));assert.equal(ride.braking,false);
assert.equal(calls[1][2],true);
calls.length=0;
assert(press('action2','old-ride'));
currentRide={braking:false};ride.braking=false;
assert(end('old-ride'));assert.equal(calls.length,1,'old release must not touch another rope');
assert.equal(currentRide.braking,false);
currentRide=ride;calls.length=0;
assert(press('action2','old-attachment'));
ride.rideEpoch++;ride.braking=false; // Dismount and re-catch the same rope before the old physical release.
assert(end('old-attachment'));assert.equal(calls.length,1,'old release cannot adjust a new attachment to the same rope');
assert.equal(ride.braking,false);calls.length=0;
assert(press('action2','new-attachment'));assert(ride.braking);assert(end('new-attachment'));assert.equal(ride.braking,false);calls.length=0;
available=false;assert(press('action2','blocked'));assert(end('blocked'));assert.equal(calls.length,0);
available=true;assert(press('action4','empty'));assert(end('empty'));assert.equal(calls.length,0);
assert(press('action1','unused'));assert(end('unused'));assert.equal(calls.length,0,'Action 1 must not dismount or attack');
assert(press('action2','brake'));assert(ride.braking);
currentRide=null;ride.braking=false; // Native Dodge owns the actual dismount; simulate its resulting state transition.
assert(end('brake'));assert.equal(calls.length,1,'old brake release cannot act on the flight');
assert.equal(ride.braking,false);

const game=read('docs/game.js');
// The shared gameplay adapter must preserve both branches' ownership while
// using the real rope executor. No mock dispatcher duplicates its precedence.
const executorStart=game.indexOf('      function physicalGameplayExecutor(');
const executorEnd=game.indexOf('      function tapGameplayInput(',executorStart);
assert(executorStart>=0&&executorEnd>executorStart);
let heldWorldStick='left', activeRide=null, blockedWeaponActions=0, brakeEdges=[];
const dispatchContext={
  window:{GameplayInputRouter:router,_desktopSelectionArc:{entryControllerStick:()=>heldWorldStick}},
  heldOverflowSelection:null, ridingRopeControl:()=>activeRide,
  ropeButtonForAction:id=>router.ropeControlButtons(activeRide).find(button=>button.inputAction===id),
  setRopeControlBrake:(active,pressed)=>{assert.equal(active,activeRide);brakeEdges.push(pressed);return true;},
  executePhysicalGameplayAction:()=>{blockedWeaponActions++;return true;},
};
vm.runInNewContext(game.slice(executorStart,executorEnd),dispatchContext);
dispatchContext.physicalGameplayExecutor('action2','keyboard:KeyR')('action2','press');
assert.equal(blockedWeaponActions,0,'a second device cannot dispatch a weapon beneath an opener-aware world arch');
heldWorldStick=null;activeRide={rideEpoch:1};
const brakeExecutor=dispatchContext.physicalGameplayExecutor('action2','keyboard:KeyR');
brakeExecutor('action2','press');
brakeExecutor('action2','release');
assert.deepEqual(brakeEdges,[true,false],'rope input retains Action 2 after the held arch is closed');
assert.equal(blockedWeaponActions,0,'a rope brake never falls back to a weapon action');
assert.match(game,/if\(ride\)return context\?\.worldOnly\?\[\]:window\.GameplayInputRouter\.ropeControlButtons\(ride\)/);
assert.match(game,/if \(ridingRopeControl\(\)\) return null; \/\/ Overlapping world bindings/);
assert.match(game,/enabled: \(!sitInteraction \|\| !!seatedBowl\) && !menuOpen && !dialogueOpen && !paused && !ropeRide/);
assert.match(game,/createRopeControlExecutor\(ropeRide,ridingRopeControl,ropeButtonForAction,setRopeControlBrake\)/);
assert.match(game,/sitInteraction \? seatedButtonForAction\(id\) : ropeButtonForAction\(id\)/);
assert.match(read('docs/js/dev-random-ruin-interactions.js'),/const rows=riding\?\[\]:currentRows\(\)/);
assert.match(game,/if \(actionId === 'dodge'\) \{ performContextAction\(\); return; \}/);
assert.match(game,/ropeRide \? 'Jump Off Rope' : 'Dodge'/);
console.log('Rope control state: Action 2 held brake, native Dodge dismount, cancellation, stale ownership and modal guards passed.');
