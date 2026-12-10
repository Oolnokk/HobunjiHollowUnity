'use strict';
const assert = require('node:assert/strict');
const {shouldPreload, PRELOAD_EXCLUSIONS} = require('./generate-full-preload-manifest');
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
console.log('Full preload manifest exclusion checks passed.');
