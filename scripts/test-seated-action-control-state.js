'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = path => fs.readFileSync(path,'utf8');
const window = {};
vm.runInNewContext(read('docs/js/world-action-input-claims.js'),{window,console});
const router = window.GameplayInputRouter;
const seat = {phase:'active'};
const prayer = {action:'temple_pray',label:'Pray',allowed:true,worldInteraction:true,inputAction:'interactB'};
const meal = {action:'obj_eat_meal',label:'Eat',allowed:true,swigFraction:'9/10',worldInteraction:true};
const names = rows => Array.from(rows, row=>row?.action);
assert.equal(router.seatedControlsOwned,true);
router.setClaims('test-seat-world',[{actionId:'interactA',label:'Talk',showInArch:true,onPress(){throw Error('world claim leaked');}}]);
for(const heldMode of ['tool','item','none']){
  for(const [extra,expected] of [[null,undefined],[prayer,'temple_pray'],[meal,'obj_eat_meal']]){
    const rows=router.seatedControlButtons(seat,true,extra===prayer?prayer:null,extra===meal?meal:null);
    const layout=router.createActionArchLayout(rows,heldMode,seat);
    assert.deepEqual(names(layout.slots),['obj_stand','calendar_wait',expected,undefined,undefined]);
    for(const [i,row] of rows.entries()){
      assert.equal(row.inputAction,'action'+(i+1));
      assert.equal(row.worldInput,null);
      assert.equal(row.worldInteraction,false);
      assert.equal(row.controlState,'seated');
      assert.equal(row.allowed,true);
    }
  }
}
assert.equal(router.seatedControlButtons(seat,true,null,meal)[2].swigFraction,'9/10');
assert.deepEqual(names(router.projectControlOverflow(router.seatedControlButtons(seat,true,prayer,meal),'seated')),['obj_stand','calendar_wait','overflow_control']);
for(const phase of ['in','out']){
  const rows=router.seatedControlButtons({phase},true,prayer,meal);
  assert.deepEqual(names(rows),['obj_stand','calendar_wait']);
  assert(rows.every(row=>!row.allowed));
}
assert.equal(router.seatedControlButtons(seat,false,null,null)[1].allowed,false);
assert.equal(router.seatedControlButtons(null,true,prayer,meal).length,0);

let currentSeat=seat, currentExtra=meal, waitAvailable=true, commits=[];
const getButton=id=>router.seatedControlButtons(currentSeat,waitAvailable,null,currentExtra).find(b=>b.inputAction===id);
const open=()=>router.createSeatedControlExecutor(currentSeat,()=>currentSeat,getButton,b=>commits.push(b.action));
const press=(id,source)=>router.routePhysical(id,'press',{source,exclusive:true},open());
const end=(source,phase='release')=>router.routePhysical(null,phase,{source});
for(const [id,expected] of [['action1','obj_stand'],['action2','calendar_wait'],['action3','obj_eat_meal']]){
  assert(press(id,'pad:'+id));
  assert(end('pad:'+id));
  assert.equal(commits.pop(),expected);
  assert.equal(end('pad:'+id),false,'duplicate release ignored');
}
assert(press('action4','empty'));end('empty');assert.equal(commits.length,0);
assert(press('action2','cancel'));end('cancel','cancel');assert.equal(commits.length,0);
assert(press('action3','stale'));currentExtra=prayer;end('stale');assert.equal(commits.length,0);
assert(press('action2','new-seat'));currentSeat={phase:'active'};end('new-seat');assert.equal(commits.length,0);
currentSeat=seat;seat.phase='in';assert(press('action1','transition'));seat.phase='active';end('transition');assert.equal(commits.length,0);
assert(press('action2','unavailable'));waitAvailable=false;end('unavailable');assert.equal(commits.length,0);
assert(press('action1','standing'));seat.phase='out';end('standing');assert.equal(commits.length,0);
seat.phase='active';waitAvailable=true;
const game=read('docs/game.js');
assert.match(game,/if \(sitInteraction\) return context\?\.worldOnly \? \[\] : window\.GameplayInputRouter\.projectControlOverflow/);
// Sitting relinquishes every world input offer except "Eat" on the player's own meal bowl.
assert.match(game,/if \(sitInteraction\) return actionId === 'interactA' \|\| actionId === 'interactB' \? seatedWorldButton\(\) : null;/);
assert.match(game,/function seatedWorldButton\(\) \{[^}]*return window\.FamilyMeals\?\.bowlButton\?\.\(\) \|\| null;/);
assert.match(game,/enabled: \(!sitInteraction \|\| !!seatedBowl\) && !menuOpen && !dialogueOpen && !paused/);
assert.match(game,/_seatedPressExecutor = physicalGameplayExecutor\(id,/);
assert.match(game,/physicalGameplayExecutor\(actionId,source\)/);
assert.match(read('docs/js/calendar-system.js'),/if \(window\.GameplayInputRouter\?\.seatedControlsOwned\) return/);
assert.match(read('docs/js/controller-modern-flow-bridge.js'),/if \(window\.GameplayInputRouter\?\.seatedControlsOwned\) return false/);
assert.match(read('docs/js/temple-prayer-rest-blessings.js'),/if \(window\.GameplayInputRouter\?\.seatedControlsOwned\)/);
assert.match(read('docs/js/devotion-rest-buffs.js'),/seatedControlsOwned \|\| !prayerEligible\(\)/);
console.log('Seated control state: physical slots, suppression, contextual third action, press ownership and legacy bridges passed.');
