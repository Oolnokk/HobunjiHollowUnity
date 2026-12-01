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
router.setClaims('area-door-navigation',[{actionId:'action3',label:'Open Door',onPress:()=>count++}]);
for(const source of ['keyboard:KeyF','controller:2','touch-arch:42','desktop-mouse:2']){
  for(const id of ['action1','dodge','interact']) assert.equal(router.route(id,'press',{source}),false);
  assert.equal(router.route('action3','press',{source}),true);
  router.route('action3','press',{source});
  router.route('action3','release',{source});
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
console.log('Area/door Action 3 input and layout checks passed.');
