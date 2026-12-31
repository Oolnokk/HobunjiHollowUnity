const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..');const window={};vm.runInNewContext(fs.readFileSync(path.join(root,'docs/js/enemy-target-gaze.js'),'utf8'),{window});
const G=window.EnemyTargetGaze,out={yawDeg:0,pitchDeg:0};
G.solve(out,0,10,0,5,10);assert.equal(out.yawDeg,0);assert.ok(out.pitchDeg<0&&out.pitchDeg>=-25);
G.solve(out,0,-10,10,-100,1);assert.equal(out.yawDeg,30);assert.equal(out.pitchDeg,25);
assert.equal(G.guardsClear({health:1}),true);assert.equal(G.guardsClear({health:1,prone:true}),false);
assert.equal(G.visible({},false,2),true);assert.equal(G.visible({},false,9),false);assert.equal(G.visible({_denHidden:true},true,1),false);
const c={health:1,creatureKey:'grehlr'};assert.equal(G.startWarningDisplay(c,10),true);
const d={hopY:0,shakeDeg:0};assert.equal(G.stepWarningDisplay(c,d,10.2,2),true);assert.ok(d.hopY>0);
assert.equal(G.stepWarningDisplay(c,d,11,2),false);assert.equal(d.hopY,0);
assert.equal(G.startWarningDisplay({health:1,creatureKey:'honeyfuzzle'},0),false);
const c2={health:1,creatureKey:'moot',herdKey:'h'};assert.equal(G.startWarningDisplay(c2,0),false);
// speech expiry via bandit helper source contract executed in hostile parity; here solver priority guards
assert.equal(G.guardsClear({health:1,_maskboundHeadtakerNeckControlled:true}),false);
console.log('enemy target gaze passed');
