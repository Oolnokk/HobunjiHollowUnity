'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),window={};
vm.runInNewContext(fs.readFileSync('docs/js/actor-surface-effects.js','utf8'),{window});
const S=window.ActorSurfaceEffects;
const source=Uint8Array.from([255,255,255,255,0,0,0,255,255,255,255,0,255,255,255,255]);
const painted=S.bakeStatic(source,4,1,{outline:0,color:'#aa0000',opacity:1},Uint8Array.from([1,1,1,0]));
assert.deepEqual(Array.from(painted),[170,0,0,255,0,0,0,255,255,255,255,0,255,255,255,255]);
assert.equal(painted.byteLength,source.byteLength);
assert.equal(S.progress(0),0);assert.equal(S.progress(1),1);assert.equal(S.progress(99),1);
assert.equal(S.planMorph,undefined);assert.equal(S.bakeAtlas,undefined);
assert.equal(S.normalize({maskA:'assets/a.png',maskB:'assets/b.png'}).maskB,'assets/b.png');
assert.equal(S.normalize({maskA:'assets/a.png'}).maskB,'assets/a.png');
// A second condition cannot erase an earlier mask or original ink/alpha.
const second=S.bakeStatic(painted,4,1,{outline:0,color:'#3366aa',opacity:1},Uint8Array.from([0,1,0,1]));
assert.deepEqual(Array.from(second),[170,0,0,255,0,0,0,255,255,255,255,0,51,102,170,255]);
console.log('Static skin mask, original ink/alpha, legacy mask import and single texture verified');
