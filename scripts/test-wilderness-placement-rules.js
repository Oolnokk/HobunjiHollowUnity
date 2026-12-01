'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const rules=require('../docs/js/wilderness-placement-rules.js');
const types={GRASS:'grass',WEEDS:'weeds',TRENCH:'trench',PATH:'path',RIVER:'river',STREAM:'stream',WATERFALL:'waterfall',ROCK:'rock',RAMP:'ramp',SHRUB:'shrub'}; // Shared terrain vocabulary used by all three excavation systems.
for(const type of ['grass','weeds']){
  assert.equal(rules.canPlaceBuried({type},types),true);
}
for(const type of ['path','river','stream','waterfall','rock','ramp','shrub','unknown']){
  assert.equal(rules.canPlaceBuried({type},types),false,type);
  assert.equal(rules.canPlaceBuried({type},types,true),false,type);
}
for(const flag of ['water','incline','skipFloor','mapBoundary']){
  assert.equal(rules.canPlaceBuried({type:'grass',[flag]:true},types),false,flag);
  assert.equal(rules.canPlaceBuried({type:'trench',[flag]:true},types,true),false,flag);
}
assert.equal(rules.canPlaceBuried(null,types),false);
assert.equal(rules.canPlaceBuried({}, {GRASS:'grass'}),false,'missing enum values cannot grant access');
assert.equal(rules.canPlaceBuried({type:'trench'},types),false);
assert.equal(rules.canPlaceBuried({type:'trench'},types,true),true);
assert.equal(rules.canKeepBuried({type:'trench',water:.5},types),true,'rain cannot relocate a dug entrance');
assert.equal(rules.canKeepBuried({type:'trench',skipFloor:true},types),false);
assert.equal(rules.canPlaceBuried({type:'grass',crop:'needlegrain'},types),false);
assert.equal(rules.canKeepBuried({type:'tilled'}, {...types,TILLED:'tilled'}),true);
assert.equal(rules.canKeepBuried({type:'raised',crop:'needlegrain'}, {...types,RAISED:'raised'}),false);
assert.equal(rules.inside(8,8,20,20,8),true);
assert.equal(rules.inside(12,8,20,20,8),false);
assert.equal(rules.inside(8.5,8,20,20,8),false);
assert.equal(rules.clearOf(0,0,[{col:3,row:4}],5),true,'exact margin is legal');
assert.equal(rules.clearOf(0,0,[{col:3,row:4}],6),false);
const zone={grid:[[{type:'path'},{type:'grass'},{type:'trench'}],[{type:'weeds',water:1},{type:'stream'}]]}; // Sparse row lengths must not invent extra coordinates.
assert.deepEqual(rules.blockedBuriedTiles(zone,types),[{col:0,row:0},{col:2,row:0},{col:0,row:1},{col:1,row:1}]);
assert.deepEqual(rules.blockedBuriedTiles(zone,types,true),[{col:0,row:0},{col:0,row:1},{col:1,row:1}]);
const index=require('./classic-script-group-index.js').expandClassicScriptGroups(); // Verify the actual game loader runs the shared owner before both callers.
for(const consumer of ['wild-treasure','ruin-sites']){
  assert(index.includes('js/'+consumer+'.js'));
  assert(index.indexOf('js/wilderness-placement-rules.js')>=0);
  assert(index.indexOf('js/wilderness-placement-rules.js')<index.indexOf('js/'+consumer+'.js'));
  assert(fs.readFileSync('docs/js/'+consumer+'.js','utf8').includes('WildernessPlacementRules'));
}
console.log('PASS shared wilderness placement rules: terrain, trenches, margins, exclusions and browser load order.');
