'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),window={};
vm.runInNewContext(fs.readFileSync('docs/js/actor-surface-effects.js','utf8'),{window});
const S=window.ActorSurfaceEffects;
const a=Uint8Array.from([1,0,0,1,0,0,0,0,1]),b=Uint8Array.from([0,0,0,1,1,0,0,1,1]);
const p=S.planMorph(a,b,9,1);
assert.equal(JSON.stringify(p.travel),'[[0,3]]');assert.equal(p.islands,2);
assert.equal(String(S.maskAt(a,b,9,1,p,0)),String(a));assert.equal(String(S.maskAt(a,b,9,1,p,1)),String(b));assert.ok(S.maskAt(a,b,9,1,p,.5)[2]);
// Compare the separable nearest-site solver against brute force, including diagonal distances.
for(let seed=1;seed<20;seed++){const w=9,h=7,sites=Uint8Array.from({length:w*h},(_,i)=>((i*37+seed*11)%23===0)?1:0),near=S.nearestSites(sites,w,h);const ds=(p,q)=>(p%w-q%w)**2+(Math.floor(p/w)-Math.floor(q/w))**2;for(let p=0;p<sites.length;p++){let min=Infinity;for(let q=0;q<sites.length;q++)if(sites[q])min=Math.min(min,ds(p,q));assert.ok(sites[near[p]]);assert.equal(ds(p,near[p]),min);}}
assert.equal(S.progress(1),0);assert.equal(S.progress(99),1);assert.equal(S.progress(50),.5);
const source=new Uint8Array(9*4).fill(255);
const atlas=S.bakeAtlas(source,9,1,{outline:0,color:'#aa0000',opacity:1},a,b);
function alphaAt(frame,x){return atlas.data[(Math.floor(frame/atlas.cols)*atlas.height/atlas.rows*atlas.width+(frame%atlas.cols)*9+x)*4+3];}
assert.ok(alphaAt(0,0));assert.equal(alphaAt(atlas.frames-1,0),0);assert.ok(alphaAt(atlas.frames-1,3));
const stationary=S.bakeAtlas(source,9,1,{outline:0},b,b);assert.equal(stationary.frames,0);assert.equal(stationary.data[3*4+3],1);
console.log('Ink morph endpoints, pool affinity, migration, bounded atlas and nearest-site distance verified');
