'use strict';
// Unlisted songs must fit the 20-bar layout, carry a loadable figure, and stay out of the song list.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname,'..',file),'utf8');
const window = {};
for (const file of ['docs/js/picking-patterns.js','docs/js/kurraya-hidden-songs.js']) vm.runInNewContext(read(file),{window});
const engine = read('docs/assets/minigames/lyre-performance.html');

for (const [id,song] of Object.entries(window.HobunjiHiddenSongs)) {
  assert.equal(song.arrangement.introSteps.length,4,id);
  assert.equal(song.arrangement.bodySteps.length,16,id);
  assert.equal(song.notes.reduce((total,[,duration]) => total + duration,0),48,`${id} fills sixteen 3/4 bars`);
  const pattern = window.PickingPatterns.normalize(song.pattern);
  assert.equal(JSON.stringify(pattern),JSON.stringify(song.pattern),`${id}'s figure loads without losing notes`);
  assert.ok(!engine.includes(`data-song="${id}"`),`${id} has no song-list card`);
}
assert.match(engine,/songbookSongs = Object\.entries\(SONGBOOK\)\.filter\(\(\[id\]\) => !window\.HobunjiHiddenSongs/,'the gameplay song menu leaves them out');
console.log('Kurraya hidden songs passed.');
