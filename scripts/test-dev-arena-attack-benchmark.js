const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const window={Combat:{comboData:{swingCombo:[{},{}],pokeCombo:[{}]},quickAttackData:{TECHNIQUES:{test:{}}},chargedBreakerData:{},counterShieldData:{}},RangedWeapons:{config:{}}};
vm.runInNewContext(fs.readFileSync('docs/js/dev-arena-attack-benchmark.js','utf8'),{window});
const B=window.DevArenaAttackBenchmark;
assert.equal(B.active(),false);
assert.equal(B.ownsActor({}),false);
assert.equal(B.owns({},{}),false);
assert.equal(B.vfxOff('resourceRings'),false);
assert.equal(B.catalog().length,6);
assert.equal(B.snapshot(),null);
console.log('Arena benchmark catalog and idle gates passed');

const report={reason:'arena attack benchmark',schedulerBoundaryAvailable:true,completeFrames:30,interruptedFrames:0,skippedNonWorldFrames:0,areaAtArm:'map_dev_arena',areas:['map_dev_arena']};
assert.equal(B.captureReportValid(report,30),true);
for(const bad of [{reason:'limit'},{schedulerBoundaryAvailable:false},{completeFrames:29},{interruptedFrames:1},{skippedNonWorldFrames:1},{areas:[]},{areas:['map_dev_arena','farm']},{areaAtArm:'farm'}]) assert.equal(B.captureReportValid({...report,...bad},30),false);
assert.equal(B.captureReportValid(null,30),false);
console.log('Arena benchmark rejects incomplete and mixed probe captures');

assert.equal(B.animalTarget({}),null,'ordinary creatures have no benchmark target');
