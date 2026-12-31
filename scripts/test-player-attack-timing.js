'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = path => fs.readFileSync(path, 'utf8');
const coreSource = read('docs/js/combat/combat-core.js');
const gameSource = read('docs/game.js');
const player = {}, enemy = {}; // Actual stage ownership distinguishes the local clock from hostile simulation.
let now = 0, resource = 1, trinket = 1, playerHits = 0;
const clock = { now: () => now };
const host = { window: {}, THREE: { MathUtils: { degToRad: d => d*Math.PI/180 } }, performance: clock, console };
vm.runInNewContext(coreSource, host);
vm.runInNewContext(read('docs/js/combat/shared-attack-pose.js'), host);
const combat = host.window.Combat;
const pose = host.window.SharedAttackPose;
host.window.ResourceSystem = { getExhaustionSpeed: () => resource, spendStamina() {} };
host.window.DoubleEdgedCombatTrinkets = { attackSpeed: () => trinket };
const near = (a,b,label) => assert(Math.abs(a-b)<1e-7, label + ': '+a+' != '+b);
const visual = { window: { Combat: combat, FormatUtils: { clamp: (n,a,b) => Math.max(a,Math.min(b,n)) } },
  performance: clock, SharedAttackPose: pose, _swingTimelineScratch: {},
  activeTool: 'weapon', combatSwingAnim: 'sweep', combatSwingHeld: false, combatSwingPose: null,
  toolSwingDur: 0, toolSwingT: 0, toolSwingStartedAtMs: 0, combatSwingWindupFrac: 0, combatSwingStrikeFrac: 0,
  combatSwingHoldS: 0, combatSwingWindupPoseProgress: 0, combatSwingWindupSlowdown: 0 };
function extract(source, marker, endMarker) {
  const start = source.indexOf(marker), end = source.indexOf(endMarker,start+marker.length);
  assert(start>=0 && end>start,'production function is extractable: '+marker);
  return source.slice(start,end);
}
const timelineSource=extract(gameSource,'      function getWeaponAttackTimeline(', '\n      // Ranged actions supply');
const getTimeline=vm.runInNewContext(timelineSource+'\ngetWeaponAttackTimeline;',visual);
visual.combatSwingWindupDriver=null;visual.combatSwingBurdenCarry=false;visual.combatSwingBurdenAnimation=null; // Pose clock extracted with its driver state, as in game.js.
vm.runInNewContext(extract(gameSource,'      function advanceCombatSwingClock(','\n      function updateToolMesh('),visual);
const swingTick=extract(gameSource,'        let progress = 0;\n        if (toolSwingT > 0) {','\n        _qFac.setFromAxisAngle(_tUp, θ);');
const tickVisual=vm.runInNewContext('(dt => {\n'+swingTick+'\nreturn progress;\n})',visual);
const releaseSource=extract(gameSource,'      function releaseWeaponSwingHold(', '\n      // Abandons a held windup');
const release=vm.runInNewContext(releaseSource+'\nreleaseWeaponSwingHold;',visual);
combat.init({player,getWeaponAttackTimeline:getTimeline});
resource=.5; trinket=1.35;
near(combat.playerAttackSpeed(2,1.5),2.025,'all four speed factors multiply');
near(combat.playerAttackSpeed(NaN,0),.675,'invalid factors fail safely');
resource=trinket=1;
function initVisual(windup,strike,hold,startedAt=now,held=false) {
  const t=pose.swingTimeline({},windup+strike,windup/(windup+strike),1,hold);
  Object.assign(visual,{toolSwingDur:t.totalS,toolSwingT:t.totalS,toolSwingStartedAtMs:startedAt,
    combatSwingWindupFrac:t.wf,combatSwingStrikeFrac:t.sf,combatSwingHoldS:hold,combatSwingHeld:held});
}
function frame(realDt,simDt,scale=1) {
  now+=realDt*1000;
  combat.setPlayerAttackFrameDelta(combat.playerAttackFrameDelta(realDt,simDt*scale,simDt),now,scale);
  tickVisual(simDt*scale);
  combat.update(simDt*scale);
  combat.setPlayerAttackFrameDelta(null);
}
for(const fps of [60,30,25,20,13,10,4]) {
  const dt=1/fps,sim=Math.min(.04,dt);
  now=0;playerHits=0;initVisual(.345,.07,.43);
  const action=combat.beginStagedAction({playerAttackTiming:true,windupS:.415,onStrike(){playerHits++;}});
  const npc=combat.beginStagedAction({windupS:2,data:{isBandit:true,attacker:enemy}});
  near(action.totalS,.63,'core owns the midpoint recovery even without audio');
  let frames=0;
  while(combat.attackStartDelayS()>0 && frames++<100) {
    frame(dt,sim);
    if(action.t<.415-1e-7) assert.equal(playerHits,0,'no premature hit');
    if(action.phase!=='done') near(combat.attackStartDelayS(),getTimeline().activeRemainingS,'visual and stage gate agree');
  }
  assert.equal(playerHits,1);
  assert.equal(action.phase,'done');
  assert(now/1000>=.63-1e-8 && now/1000<=.63+dt+1e-8,'real cadence within one browser frame at '+fps);
  if(fps<=13) assert(npc.t<action.t,'enemy clock retains the simulation cap');
  combat.cancelStagedForAttacker(enemy);
}
now=990;initVisual(.345,.07,.43);playerHits=0;
const late=combat.beginStagedAction({playerAttackTiming:true,windupS:.415,onStrike(){playerHits++;}});
now=1000;combat.setPlayerAttackFrameDelta(.25,now,1);tickVisual(.04);combat.update(.04);combat.setPlayerAttackFrameDelta(null);
near(late.t,.01,'an input after a long stall receives only post-press time');
near(getTimeline().activeRemainingS,.62,'visual gets the same post-press fraction');
assert.equal(playerHits,0);
frame(.1,.04,.07);
near(late.t,.017,'hit-stop affects the same gameplay clock');
near(getTimeline().activeRemainingS,.613,'hit-stop also affects the visual');
combat.cancelAllStaged();
const clockBeforePause=combat.playerAttackClockSeconds();
now+=2000;combat.setPlayerAttackFrameDelta(0,now,0);combat.setPlayerAttackFrameDelta(null);
near(combat.playerAttackClockSeconds(),clockBeforePause,'pause does not advance cooldowns');
now+=100;combat.setPlayerAttackFrameDelta(.007,now,.07);combat.setPlayerAttackFrameDelta(null);
near(combat.playerAttackClockSeconds(),clockBeforePause+.007,'cooldown clock preserves hit-stop');
initVisual(.04,.06,.49);
const fastRepeat=combat.beginStagedAction({playerAttackTiming:true,useVisualRecovery:false,windupS:.1,recoverS:0});
near(fastRepeat.totalS,.1,'a fast repeat is not throttled by its decorative hold');
frame(.1,.04);
assert.equal(fastRepeat.phase,'done','fast repeat becomes ready at its authored interval');
combat.cancelAllStaged();
assert.equal(combat.playerAttackFrameDelta(2,.04,.04),.25,'long stalls are bounded');
assert.equal(combat.playerAttackFrameDelta(.1,0,.04),0,'zero simulation scale freezes local attacks');
now=3000;initVisual(4,.3,.5,now,true);
release({poseProgress:.7,strikeS:.15,holdS:.25});
near(getTimeline().strikeRemainingS,.15,'charged release retimes the strike to its actual speed');
near(getTimeline().activeRemainingS,.275,'charged recovery uses the same speed');
assert.equal(getTimeline().held,false);
assert.equal(getTimeline().startedAtMs,now);
const heavy=combat.beginStagedAction({playerAttackTiming:true,windupS:.15});
near(heavy.totalS,.275,'released heavy gate uses the retimed visual');
combat.cancelAllStaged();

const rangedSource=read('docs/js/combat/ranged-weapons.js');
const rangedFunctions=extract(rangedSource,'  function fireReleaseFrac(def) {','\n  function isLoaded(')
  +extract(rangedSource,'  function playerAttackSpeed(itemKey) {','\n  function restoreHeldThrownWeapon')
  +extract(rangedSource,'  function updatePlayerAction(dt) {','\n  function opaqueSpriteBounds');
let loaded=true,shots=0;
const rangedVisuals=[];
const rangedHost={window:host.window,performance:clock,MAX_FIRE_TRIGGER_TO_PROJECTILE_S:.12,RANGED_STAMINA_SCALE:.5,
  deps:{player,getPlayerAimAngle:()=>0,getPlayerAimPitch:()=>0,refreshActionBar(){}},
  playerAction:null,lastEvent:null,defFor:()=>({label:'Test',rangedType:'crossbow',fireDurationS:1,reloadDurationS:2,fireAtFrac:.1}),
  isLoaded:()=>loaded,setLoaded:(key,v)=>{loaded=v;},poseForAction:()=>({}),spendRangedLoadStamina(){},setRangedLoadRegenBlocked(){},
  triggerPlayerVisual:(duration,options)=>rangedVisuals.push({duration,options}),playRangedActionSfx(){},
  playerAimSolution:()=>({angle:0,pitch:0}),playerAmmoPayload:()=>null,spawnVolley:()=>{shots++;return [];},
  consumeSpecialAmmo(){},restoreHeldThrownWeapon(){},console};
host.window.WeaponShapeStats={forKey:key=>{assert.equal(key,'ranged-item','read the actual ranged equipment, not the melee slot');return {speed:2};}};
const ranged=vm.runInNewContext(rangedFunctions+'\n({startPlayerAction,updatePlayerAction,playerAttackSpeed,fireReleaseFrac});',rangedHost);
host.window.RangedWeapons=ranged;
resource=.5;trinket=1.5;now=4000;
assert(ranged.startPlayerAction('ranged-item'));
near(rangedHost.playerAction.durationS,2/3,'ranged fire uses shape, resource and trinket tempo');
near(rangedVisuals[0].duration,2/3,'ranged visual uses identical duration');
assert.equal(rangedVisuals[0].options.startedAtMs,now);
assert.equal(ranged.startPlayerAction('ranged-item'),false,'busy ranged action cannot restart early');
now+=100;combat.setPlayerAttackFrameDelta(.1,now,1);ranged.updatePlayerAction(.04);combat.setPlayerAttackFrameDelta(null);
assert.equal(shots,1,'fire uses the shared local action delta');
for(let i=0;i<6;i++){now+=100;combat.setPlayerAttackFrameDelta(.1,now,1);ranged.updatePlayerAction(.04);combat.setPlayerAttackFrameDelta(null);}
assert.equal(rangedHost.playerAction,null,'fire recovery ends in real action time');
assert(ranged.startPlayerAction('ranged-item'));
near(rangedHost.playerAction.durationS,4/3,'reload uses identical speed policy');
assert.equal(shots,1,'reload cannot fire an extra projectile');
assert.match(gameSource,/setPlayerAttackFrameDelta\?\.\(attackDt, now,/,'game frame publishes the common scoped clock');
assert.match(gameSource,/Math\.max\(0, lungeDt\)/,'melee movement uses the same clock before impact');
// Execute the actual hit-stop interval owner. The 50ms stop begins and ends
// between two 100ms frames, so a point-in-time hitStopUntil check would miss it.
const feelSource=read('docs/js/game-feel.js');
const feelFunctions=extract(feelSource,'  function hitStop(seconds) {','\n  function frameDt(dt) {');
const feel=vm.runInNewContext('let hitStopUntil=0; const localHitStopWindows=[]; const HIT_STOP_SCALE=.07; let reveal=null; const debug={hitStops:0}; const shakeEnabled=()=>true;\n'+feelFunctions+'\n({hitStop,localAttackFrameDelta});',{performance:clock});
host.window.GameFeel=feel;
now=10010;feel.hitStop(.05);
near(feel.localAttackFrameDelta(.1,10100),.0535,'stop entirely between slow frames must still slow the local clock');
near(combat.playerAttackFrameDelta(.1,.04,.04,10100),.0535,'combat samples integrated hit-stop, not instantaneous world dt');
combat.setPlayerAttackFrameDelta(.0535,10100,1);
near(combat.getPlayerAttackFrameDelta(.04,10040),.0414,'late attack counts only the portion of hit-stop after its own start');
combat.setPlayerAttackFrameDelta(null);
now=10200;feel.hitStop(.05);now=10230;feel.hitStop(.05);
near(feel.localAttackFrameDelta(.1,10300),.0256,'overlapping hit-stop windows merge rather than double-count');
near(feel.localAttackFrameDelta(.1,10500),.1,'expired hit-stop cannot slow an unrelated later frame');
// The exact live combo timings and visual gate must leave at least 200ms
// after the worst ordinary stagger, even at the maximum permitted tempo.
const comboSource = read('docs/js/combat/combat-combo.js');
const limitSource = extract(comboSource,'  const STANDARD_COMBO_REACTION_S =','\n  const STANDARD_IMPACTS =');
const staggerConfig = read('docs/config/scratchbones-config.js');
const maximumStagger = Number(staggerConfig.match(/"maxDurationSeconds": ([\d.]+)/)[1]);
assert.equal(maximumStagger,.075);
const limit = vm.runInNewContext(limitSource+'\nstandardComboTempoLimit;', {window:{SCRATCHBONES_CONFIG:{game:{combat:{stagger:{maxDurationSeconds:maximumStagger}}}}}});
const config = JSON.parse(read('docs/config/combat/attack-values.json'));
for (const id of ['swingCombo','pokeCombo']) {
  const steps = config.combo[id];
  const cap = limit(steps,.75);
  assert(cap > 1.5, id+' supports +50% on neutral-speed weapons');
  for (const speed of [1.5, 2, 3, 10]) {
    const tempo=Math.min(speed,cap);
    for (let i=1;i<steps.length;i++) {
      const previous=steps[i-1], next=steps[i];
      const hit=(previous.windupS+previous.strikeS)/(.75*tempo);
      initVisual(previous.windupS/(.75*tempo),previous.strikeS/(.75*tempo),previous.holdS/tempo);
      const interval=getTimeline().activeRemainingS-hit+(next.windupS+next.strikeS)/(.75*tempo);
      assert(interval-maximumStagger >= .2-1e-8,id+' step '+i+' leaves a reaction window');
    }
  }
}
console.log('player attack speed, visual/stage parity, low-FPS cadence, hit-stop, late input, charged release, ranged timing and standard combo reaction windows passed');
