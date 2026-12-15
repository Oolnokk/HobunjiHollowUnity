// Regression: permanent geometry is cached; only the committed attack can authorize an uncapped lunge.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const window = {Combat:{loadout:{getSlot:s=>({tap1:'swingCombo',tap2:'jab'})[s]},
comboData:{RANGE_SCALE:.6,LUNGE_SCALE:1.5,swingCombo:[{rangeMul:1,lungeMul:2,halfConeDeg:30}]},
quickAttackData:{TECHNIQUES:{jab:{}},getReachProfile:()=>({rangePx:32,baseLungePx:64,halfConeRad:.5})}},
WeaponShapeStats:{current:()=>({range:1.2})},CombatProgression:{getEffects:()=>({stats:{lungeMul:.5}})}};
vm.runInNewContext(fs.readFileSync('docs/js/combat/player-attack-reach.js','utf8'),{window});
const deps={player:{},TILE:64,weaponAbility:()=>({rangePx:100}),currentWeaponKey:()=>'axe'};
const a=window.Combat.playerAttackReach;
assert.equal(a.getAttack('swingCombo',0,0,deps).reachPx,360);
assert.equal(a.getAttack('jab',0,0,deps).reachPx,96);
a.getSnapshot(deps);assert.equal(a.debugSnapshot().builds,1);
a.invalidate();a.getSnapshot(deps);assert.equal(a.debugSnapshot().builds,2);
const enemy={id:'enemy',health:100,box:{min:{x:2.8,y:0,z:0},max:{x:3,y:1,z:1}}};
deps.hostileObjects=[enemy];deps.getPlayerMeleeAimDirection=()=>({x:1,y:0,z:0});
window.RangedWeapons={actorHitbox:t=>t===deps.player?{center:{x:0,y:0,z:0}}:{box:t.box}};
window.Combat.meleeHit=()=>true;
const opts={isAttackable:()=>true,isVisible:()=>true},hit={rangePx:64,halfConeRad:.5};
assert(a.canReachReticleEnemy(deps,128,hit,1,opts));
assert(!a.canReachReticleEnemy(deps,64,hit,1,opts));
assert(!a.canReachReticleEnemy(deps,128,hit,1,{...opts,isVisible:()=>false}));
assert(!a.canReachReticleEnemy(deps,128,hit,1,{...opts,isAttackable:()=>false}));
assert(!a.canReachReticleEnemy(deps,128,hit,.5,opts));
window.Combat.meleeHit=(_p,_a,o)=>o.halfConeRad <= Math.PI/15 && o.direction.x>0;
assert(a.canReachReticleEnemy(deps,128,hit,1,opts));
deps.getPlayerMeleeAimDirection=()=>({x:-1,y:0,z:0});
assert(!a.canReachReticleEnemy(deps,128,hit,1,opts));
assert(!a.canReachReticleEnemy(deps,128,hit,1,{...opts,reticle:{actor:{health:100,_hookCaptured:true,box:enemy.box}}}));
deps.getPlayerMeleeAimDirection=()=>({x:1,y:0,z:0});
for(let i=0;i<100;i++){a.getHudProfiles(deps);a.getQuickProjection(deps,'jab');}
assert.equal(a.debugSnapshot().builds,2);
assert.equal(a.debugSnapshot().projectionBuilds,1);
assert.equal(a.getQuickProjection(deps,'jab').horizontalRangePx,32);
const oldProfile=a.getQuickProjection(deps,'jab');
a.invalidate();assert.notEqual(a.getQuickProjection(deps,'jab'),oldProfile);
assert.equal(a.debugSnapshot().builds,3);
window.ResourceSystem={movementMultiplier:()=>.5};
assert.equal(a.getQuickProjection(deps,'jab').reachPx,64);
assert.equal(a.debugSnapshot().builds,3);
assert.equal(a.debugSnapshot().projectionBuilds,3);
window.Combat.meleeLungeProfile=(d,p)=>({distancePx:d*.5*Math.cos(p),verticalTravelUnits:d*.5*Math.sin(p)/64});
deps.getPlayerMeleeAimDirection=()=>({x:1,y:1,z:0});
assert(!a.canReachReticleEnemy(deps,128,hit,1,opts),'upward travel falloff cannot grant an unreachable long lunge');
deps.getPlayerMeleeAimDirection=()=>({x:1,y:0,z:0});
assert(!a.canReachReticleEnemy(deps,Infinity,hit,1,opts));
console.log('Player attack reach regressions passed.');
