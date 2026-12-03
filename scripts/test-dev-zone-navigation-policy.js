#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
let dev=false, fades=0, travels=0, timers=0, cleared=0, hardwarePolls=0;
const logs=[];
const toast={textContent:'',classList:{add(){},remove(){}}};
const document={getElementById(id){return id==='settingDevMode'?{checked:dev}:id==='toast'?toast:null;},
  addEventListener(){throw Error('a destination policy must not install input handlers');}};
const window={addEventListener(){throw Error('a destination policy must not install input handlers');},
  setTimeout(){return ++timers;},__farmLog(message){logs.push(message);}};
const navigator={getGamepads(){hardwarePolls++;return [];}};
const eastern={target:'zone',targetMapId:'map_eastern_mire'};
const western={target:'zone',targetMapId:'map_western_slope'};
let button={action:'use_spot',allowed:true,transition:eastern}; // Actual executor consumes the revalidated button.
const context=vm.createContext({window,document,navigator,console,clearTimeout(){cleared++;},
  areaNavigationButton:()=>button,startSceneTransition(callback){fades++;callback();},performTravel(){travels++;}});
vm.runInContext(fs.readFileSync('docs/js/dev-zone-gate.js','utf8'),context,{filename:'dev-zone-gate.js'});
const gate=window.DevZoneGate;
const game=fs.readFileSync('docs/game.js','utf8');
const start=game.indexOf('      function executeAreaNavigation() {');
const end=game.indexOf('      function syncAreaNavigationClaim(',start);
assert(start>=0&&end>start,'locate the actual semantic navigation executor');
vm.runInContext(game.slice(start,end),context,{filename:'game.js:executeAreaNavigation'});
const navigate=()=>vm.runInContext('executeAreaNavigation()',context);
navigate();
assert.equal(fades,0,'blocked travel does not start an iris');
assert.equal(travels,0);
assert.equal(toast.textContent,'That zone is under construction.');
assert.equal(gate.getDebug().blockedAttempts,1);
navigate();
assert.equal(cleared,1,'retry replaces existing toast timer');
assert.equal(gate.getDebug().blockedAttempts,2);
assert.equal(logs.filter(message=>message.includes('blocked navigation')).length,2);
dev=true;
navigate();
assert.equal(fades,1);
assert.equal(travels,1,'Dev Mode grants the same destination');
dev=false;
button={action:'use_spot',allowed:true,transition:western};
navigate();
assert.equal(fades,2);
assert.equal(travels,2,'Western Slope is still available');
assert.equal(gate.allowTransition({target:'building',targetMapId:'map_eastern_mire'}),true);
button={action:'use_spot',allowed:false,transition:eastern};
navigate();
assert.equal(fades,2);
assert.equal(gate.getDebug().blockedAttempts,2);
assert.equal(hardwarePolls,0,'travel policy never polls hardware');
console.log('dev-zone semantic policy: block before fade, retry, Dev Mode, other destination and no input hooks passed');
