const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..');const window={};vm.runInNewContext(fs.readFileSync(path.join(root,'docs/js/enemy-target-gaze.js'),'utf8'),{window});
const G=window.EnemyTargetGaze,out={yawDeg:0,pitchDeg:0};
G.solve(out,0,10,0,5,10);assert.equal(out.yawDeg,0);assert.ok(out.pitchDeg<0&&out.pitchDeg>=-25);
G.solve(out,0,-10,10,-100,1);assert.equal(out.yawDeg,30);assert.equal(out.pitchDeg,25);
assert.equal(G.guardsClear({health:1}),true);assert.equal(G.guardsClear({health:1,prone:true}),false);
assert.equal(G.visible({},false,2),false,'behind camera never gaze-visible');assert.equal(G.visible({},true,9),true);assert.equal(G.visible({},false,9),false);assert.equal(G.visible({_denHidden:true},true,1),false);
const c={health:1,creatureKey:'grehlr'};assert.equal(G.startWarningDisplay(c,10),true);
const d={hopY:0,shakeDeg:0};assert.equal(G.stepWarningDisplay(c,d,10.2,2),true);assert.ok(d.hopY>0);
assert.equal(G.stepWarningDisplay(c,d,11,2),false);assert.equal(d.hopY,0);
assert.equal(G.startWarningDisplay({health:1,creatureKey:'honeyfuzzle'},0),false);
const c2={health:1,creatureKey:'moot',herdKey:'h'};assert.equal(G.startWarningDisplay(c2,0),false);
// speech expiry via bandit helper source contract executed in hostile parity; here solver priority guards
assert.equal(G.guardsClear({health:1,_maskboundHeadtakerNeckControlled:true}),false);
for(const f of ['_animalSleeping','_cliffClimb','_cliffRouteTravel','_hookCaptured','_wagonBoarding','_lichRadialCurl','_enemyDodgePending'])assert.equal(G.guardsClear({health:1,[f]:true}),false,f);
assert.equal(G.guardsClear({health:1,onBranch:true}),false);assert.equal(G.guardsClear({health:1,onBranch:true},true),true,'perch exception');
assert.equal(G.visible({_wildlifeVisualLodHidden:true},true,1),false);assert.equal(G.visible({avatarRef:{group:{visible:false}}},true,1),false);
// Wiring contracts: chief face mode, tzatzul clear-else, speech priority, early visibility.
const game=fs.readFileSync(path.join(root,'docs/game.js'),'utf8'),pora=fs.readFileSync(path.join(root,'docs/js/porakaneki-camps-runtime.js'),'utf8'),tz=fs.readFileSync(path.join(root,'docs/js/tzatzul-flight-runtime.js'),'utf8');
assert(game.includes('c._gazeVisible = _areaScopeDepth === 0'));assert(game.includes('updateSpeechLook?.(c, entityDt, performance.now()))\n              || window.BanditCombat?.updateMovementHeadLook'));
assert(pora.includes("faceWalker: walker, faceMode: 'head'"));assert(!pora.includes('walker._speechLook'));
assert(tz.includes('else window.PerpRotation?.clearHeadtrackHint?.(bird.perpState)'));
assert(game.includes('c._warningHopY'));assert(!game.includes('c._warningDisplay && c.group'));
// Head aim holds one sight verdict instead of tracing every frame of a chase; a new foe is always asked about.
let traces=0,clear=true;window.RangedWeapons={hasLineOfSight:()=>{traces++;return clear;}};
const looker={id:7,health:1},foe={},other={};
for(let t=0;t<200;t+=16)assert.equal(G.seesTarget(looker,foe,t),true);
assert.equal(traces,1,'one trace while the verdict holds');
clear=false;assert.equal(G.seesTarget(looker,other,201),false);assert.equal(traces,2,'another foe is a new question');
clear=true;assert.equal(G.seesTarget(looker,other,201+400),true,'a held verdict expires');
delete window.RangedWeapons;assert.equal(G.seesTarget({},foe,0),true);
console.log('enemy target gaze passed');
