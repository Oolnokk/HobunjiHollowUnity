'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const window = { addEventListener() {} };
const ctx = vm.createContext({window, console});
vm.runInContext(read('docs/js/world-action-input-claims.js'), ctx);
vm.runInContext(read('docs/js/action-prompt-ui.js'), ctx);
const {GameplayInputRouter: router, ActionPromptUI: prompt} = window;
const door = {action:'obj_door_toggle', navigationAction:true, inputAction:'action3', allowed:true};
const first = {action:'cut', allowed:true};
const second = {action:'slash', allowed:true};
for (const mode of ['tool','item','none']) {
  const only = prompt.createActionArchLayout([door], mode, false).slots;
  assert.equal(only[0], undefined);
  assert.equal(only[1], undefined);
  assert.equal(only[2], door);
  const mixed = prompt.createActionArchLayout([first,second,door], mode, false).slots;
  assert.equal(mixed[0], first);
  assert.equal(mixed[1], second);
  assert.equal(mixed[2], door);
  assert.equal(prompt.resolveWorldPromptInputs([door],{slots:mixed},'touch')[0].actionId,'action3');
}
let count=0;
router.setClaims('area-door-navigation',[{actionId:'enterTravel',priorityClass:'areaNavigation',label:'Open Door',onPress:()=>count++}]);
for(const source of ['keyboard:Space','controller:Button0','touch-arch:42','mouse:2']){
  for(const id of ['action1','action2','action3','dodge','jump','interact','interactA','interactB']) assert.equal(router.route(id,'press',{source}),false);
  assert.equal(router.route('enterTravel','press',{source}),true);
  router.route('enterTravel','press',{source});
  router.route('enterTravel','release',{source});
}
assert.equal(count,4);
assert.equal(router.isAttackBlocked(),false);
const game=read('docs/game.js');
const dodge=game.slice(game.indexOf('function performContextAction()'),game.indexOf('function performJumpAction()'));
assert(!dodge.includes('performTravel('));
assert(!game.includes("if (t && area === 'interior') startSceneTransition"));
assert(game.includes('if (isAreaNavigationAction(activeAction)) return;'));
const ruin=read('docs/js/dev-random-ruin-interactions.js');
assert(ruin.includes("inputAction:navigationAction?'action3'"));
assert(ruin.includes("manualDoor || kind === 'exit'"));
// Navigation must never discard the independently computed corpse or tool rows.
const ordinarySource = game.slice(game.indexOf('function computeActionButtonsImpl('),game.indexOf('// Fallback anchor for interactibles'));
assert(!ordinarySource.includes('if (siteDoor) return'), 'an aimed entrance must not short circuit ordinary actions');
assert(!ordinarySource.includes("action: 'use_spot'"), 'ordinary button provider must leave spot transitions to Enter / Travel');
assert(ordinarySource.includes("getCorpseObjectForAction('obj_loot_corpse', furnitureAim.col, furnitureAim.row)"), 'corpse overlapping an entrance can be offered from its approach');
const targetSource = game.slice(game.indexOf('function resolveObjActionTarget('),game.indexOf('function interruptBandagingForAction('));
const corpse={id:'corpse'}, furniture={id:'door'};
const target=vm.runInNewContext(targetSource+'\nresolveObjActionTarget', {
  getReticleTile:()=>({col:2,row:3}), getCorpseObjectForAction:()=>corpse,
  window:{FurnitureTableSystem:{objectAt:()=>furniture}}, currentArea:'zone'
});
assert.equal(target('obj_loot_corpse'),corpse);
assert.equal(target('obj_interact'),furniture);
const butcher={action:'obj_loot_corpse',allowed:true};
const overlap=prompt.createActionArchLayout([butcher,second,door],'tool',false).slots;
assert.equal(overlap[0],butcher);
assert.equal(overlap[1],second);
assert.equal(overlap[2],door);
assert(!game.includes('isChestAction?.(activeAction) && isPlayerInCombat()'), 'direct chest dispatch must not reintroduce the combat gate');
console.log('Enter / Travel input and third touch-slot checks passed.');
