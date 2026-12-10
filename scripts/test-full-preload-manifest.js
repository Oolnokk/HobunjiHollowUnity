'use strict';
const assert = require('node:assert/strict');
const {shouldPreload, PRELOAD_EXCLUSIONS, buildUsagePolicy, repositoryUsagePolicy, trackedAssets, hasAssetReference} = require('./generate-full-preload-manifest');
const manifest = require('../docs/config/full-preload-manifest.json');
for (const path of Object.keys(PRELOAD_EXCLUSIONS)) {
  assert.equal(shouldPreload('docs/'+path),false,path+' must stay out of startup');
  assert.ok(!manifest.entries.some(([entry])=>entry===path),path+' must not be in committed manifest');
}
for (const path of ['assets/models/Roughbrick1.glb','assets/models/trees/crowned_pine_01.glb','assets/audio/sfx/bgs/bgs_nightbugs1.ogg','assets/audio/sfx/bgs/bgs_river.ogg','assets/creaturesprites/gar-wolf_idle.png']) {
  assert.ok(shouldPreload('docs/'+path),path+' is a live gameplay asset');
  assert.ok(manifest.entries.some(([entry])=>entry===path),path+' must remain in committed manifest');
}
assert.ok(manifest.entries.every(([path])=>shouldPreload('docs/'+path)),'manifest and generator must agree');
// Verify actual registry membership and direct-reference exceptions.
const paths = trackedAssets();
const policy = repositoryUsagePolicy(paths);
const present = new Set(manifest.entries.map(([path])=>path));
for (const asset of policy.liveCues) assert.ok(present.has(asset), 'Registered cue must be preloaded: '+asset);
for (const asset of policy.retained) assert.ok(present.has(asset), 'Reviewed asset restored by gameplay must be preloaded: '+asset);
for (const asset of policy.excluded.keys()) assert.ok(!present.has(asset), 'Reviewed unused asset must stay out: '+asset);
for (const [path] of manifest.entries) assert.ok(shouldPreload('docs/'+path,policy), 'Manifest obeys live usage policy: '+path);
const legacy='assets/audio/music/cues/northern_cliffs/cc1.ogg';
const other='assets/audio/music/cues/farm+town/tdc1_nosilence.ogg';
const church='assets/models/recipes/structures/rooflesschurch.json';
const unknown='assets/creaturesprites/new_dynamic_idle.png';
const fixturePaths=[legacy,other,church,unknown].map(p=>'docs/'+p);
const fixtureRegistry=asset=>asset.endsWith('/cues/index.json')
  ? {indexes:[{file:'assets/audio/music/cues/northern_cliffs/index.json'}]}
  : {ambient_cues:[{file:'cc1.ogg'}]};
const fixture=buildUsagePolicy(fixturePaths,fixtureRegistry,asset=>asset===church);
assert.ok(shouldPreload('docs/'+legacy,fixture),'Re-registered legacy cue must return automatically');
assert.ok(!shouldPreload('docs/'+other,fixture),'Unregistered retired cue is excluded');
assert.ok(shouldPreload('docs/'+church,fixture),'Direct gameplay reference protects a reviewed editor asset');
assert.ok(shouldPreload('docs/'+unknown,fixture),'Dynamic unknown assets are retained');
assert.equal(hasAssetReference('revision="abc1cc1de"',legacy),false,'A hash fragment is not an asset reference');
assert.equal(hasAssetReference('play("../northern_cliffs/cc1.ogg")',legacy),true,'Relative asset URL is a reference');
assert.equal(hasAssetReference("cue = 'cc1'",legacy),true,'An exact cue identifier is a reference');
assert.throws(()=>buildUsagePolicy(fixturePaths,()=>({}),()=>false),/Invalid live cue registry/);
console.log('Full preload manifest exclusion and live cue registry checks passed.');
