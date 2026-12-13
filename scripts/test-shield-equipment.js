'use strict';
const assert = require('node:assert/strict');
const S = require('../docs/js/shield-equipment.js');
const defs = {
  dagger: {slots:['weapon','shield'], shieldProfile:S.DAGGER},
  roundshield: {slots:['shield'], shieldProfile:S.ROUND_SHIELD},
  hatchet: {slots:['weapon']},
  invalid: {slots:['shield'], shieldProfile:{animation:'hand',defense:NaN,offense:0.1}}
};
const slots = {weapon:'dagger', shield:'roundshield'};
const get = key => defs[key];
const canPair = key => key === 'dagger';
const resolve = (s=slots) => S.resolve(s,get,canPair);
assert.equal(resolve().profile.animation,'hand');
assert.equal(S.incomingMultiplier(resolve()),0.75);
assert.equal(S.outgoingMultiplier(resolve()),0.85);
assert.equal(resolve({...slots,shield:'dagger'}).profile.animation,'parry');
assert.equal(S.incomingMultiplier(resolve({...slots,shield:'dagger'})),0.9);
assert.equal(S.outgoingMultiplier(resolve({...slots,shield:'dagger'})),0.95);
for(const shield of [null,'hatchet','invalid','missing']) assert.equal(resolve({...slots,shield}),null);
assert.equal(resolve({...slots,weapon:'hatchet'}),null);
assert.equal(resolve({...slots,weapon:null}),null);
assert.equal(S.incomingMultiplier(null),1);
assert.equal(S.outgoingMultiplier(null),1);
globalThis.HobunjiHandToolGrips = {isDualWieldWeapon:canPair};
const deps = {equipmentSlots:slots,getWeaponDefinition:get,getActiveTool:()=> 'weapon',getHeldMode:()=> 'tool'};
assert.equal(S.active(deps).key,'roundshield');
assert.equal(S.active({...deps,getHeldMode:()=> 'item'}),null);
assert.equal(S.active({...deps,getActiveTool:()=> 'ranged'}),null);
globalThis.Mounts = {rideState:'mounted'};
assert.equal(S.active(deps),null);
delete globalThis.Mounts;
console.log('shield equipment role policy: passed');
