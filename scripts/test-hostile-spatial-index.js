'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const index=require('../docs/js/combat/hostile-spatial-index.js');
assert.equal(index.isEnabled(),false,'experimental index must be opt-in before any actor is modified');
index.setEnabled(true);
const roster=index.createRoster(64,{adaptive:false});
const actors=Array.from({length:256},(_,id)=>({id,x:(id%16)*128-800,y:Math.floor(id/16)*128-800,areaId:id%2?'a':'b'}));
for(const a of actors)roster.add(a);
assert(roster instanceof Set);
assert.equal(roster.add(actors[0]),roster);
assert.equal(roster.size,256);
const exact=(iter,x,y,r,area)=>[...iter].filter(a=>a&&a.areaId===area&&Math.hypot(a.x-x,a.y-y)<=r).map(a=>a.id);
for(let i=0;i<2000;i++){
  const a=actors[(i*73)%actors.length];
  a.x=((i*97)%2000)-1000;a.y=((i*43)%2000)-1000;
  if(i%11===0)a.areaId=a.areaId==='a'?'b':'a';
  const x=((i*11)%1800)-900,y=((i*37)%1800)-900,r=50+(i%5)*20,area=i%2?'a':'b';
  assert.deepEqual(exact(roster.querySquare(x,y,r),x,y,r,area),exact(roster,x,y,r,area));
}
const stats=index.debugSnapshot();
assert(stats.indexedQueries>0&&stats.cellMoves>0);
assert(stats.candidatesReturned<stats.linearEquivalent);
const a=actors[0];a.x=-64;a.y=64;
assert([...roster.querySquare(-64,64,0)].includes(a));
const b={id:999,x:-64,y:64,areaId:'a'};
roster.add(b);assert([...roster.querySquare(-64,64,0)].includes(b));
roster.delete(a);roster.add(a);
assert([...roster.querySquare(-64,64,0)].indexOf(b)<[...roster.querySquare(-64,64,0)].indexOf(a));
const unknown={id:1000,get x(){return 8000;},y:8000,areaId:'a'};
roster.add(unknown);assert([...roster.querySquare(0,0,1)].includes(unknown));
a.x=NaN;assert([...roster.querySquare(0,0,1)].includes(a));
a.x=0;a.y=0;assert([...roster.querySquare(0,0,1)].includes(a));
assert.equal(JSON.parse(JSON.stringify(a)).x,0);
assert.equal(roster.querySquare(0,0,Infinity),roster);
assert.equal(roster.querySquare(0,0,1e6),roster);
assert.equal(index.setEnabled(false),false);
assert.equal(roster.querySquare(0,0,1),roster);
assert(Object.getOwnPropertyDescriptor(a,'x').writable);
a.x=500;
index.setEnabled(true);
assert([...roster.querySquare(500,0,1)].includes(a));
roster.clear();
assert.equal(roster.size,0);
assert.equal(index.debugSnapshot().tracked,0);
assert(Object.getOwnPropertyDescriptor(a,'x').writable);
for(const a of actors.slice(0,12))roster.add(a);
assert.equal(roster.querySquare(0,0,1),roster);
assert.equal(index.debugSnapshot().active,false);
// In the normal game, sustained narrow queries must pay for the movement observers.
const adaptive=index.createRoster(64);
for(const a of actors)adaptive.add(a);
for(let f=0;f<20;f++){adaptive.querySquare(0,0,32);adaptive.advanceFrame();}
assert.equal(adaptive.snapshot().active,false);
for(let f=0;f<6;f++){for(let q=0;q<20;q++)adaptive.querySquare(q*16,0,32);adaptive.advanceFrame();}
assert.equal(adaptive.snapshot().active,true);
const beforeReapply=adaptive.snapshot();
index.setForced(false);
assert.equal(adaptive.snapshot().active,true,'reapplying unchanged force setting must not retire a useful index');
assert.equal(adaptive.snapshot().deactivations,beforeReapply.deactivations);
const owned=adaptive.querySquare(0,0,32);
assert.notEqual(owned,adaptive,'fixture must exercise an indexed snapshot');
const saved=[...owned];
adaptive.querySquare(500,500,32);
assert.deepEqual(owned,saved,'subsequent queries cannot overwrite a previous candidate snapshot');
for(let f=0;f<12;f++)adaptive.advanceFrame();
assert.equal(adaptive.snapshot().active,false);
assert(Object.getOwnPropertyDescriptor(actors[0],'x').writable);
index.setForced(true);adaptive.querySquare(0,0,32);
assert.equal(adaptive.snapshot().active,true);
index.setForced(false);assert.equal(adaptive.snapshot().active,false);
index.setEnabled(false);assert.equal(adaptive.querySquare(0,0,32),adaptive);
index.setEnabled(true);
adaptive.clear();
// Near the minimum roster size, sustained ordinary demand is deliberately insufficient.
const small=index.createRoster(64);
for(let i=0;i<48;i++)small.add({id:i,x:i*256,y:0});
for(let f=0;f<6;f++){for(let q=0;q<16;q++)small.querySquare(0,0,16);small.advanceFrame();}
assert.equal(small.snapshot().active,false);
for(let f=0;f<6;f++){for(let q=0;q<32;q++)small.querySquare(0,0,16);small.advanceFrame();}
assert.equal(small.snapshot().active,true);
// Low selective demand must not keep tracking alive indefinitely.
for(let f=0;f<12;f++){for(let q=0;q<14;q++)small.querySquare(0,0,16);small.advanceFrame();}
assert.equal(small.snapshot().active,false);
assert(small.snapshot().retryFrames>0);
small.clear();
const dense=index.createRoster(64);
for(let i=0;i<128;i++)dense.add({id:i,x:0,y:0});
for(let f=0;f<18;f++){for(let q=0;q<32;q++)dense.querySquare(0,0,16);dense.advanceFrame();}
assert.equal(dense.snapshot().active,false,'dense fallbacks must retire the grid despite high query counts');
assert(dense.snapshot().retryFrames>0);
dense.clear();
index.setEnabled(false);
const game=fs.readFileSync(path.join(__dirname,'../docs/game.js'),'utf8');
const hud=fs.readFileSync(path.join(__dirname,'../docs/js/combat/quick-attack-bonus-indicator.js'),'utf8');
const html=fs.readFileSync(path.join(__dirname,'../docs/index.html'),'utf8');
assert(game.includes('HostileSpatialIndex?.createRoster'));
assert((game.match(/hostileObjects\.querySquare\?\./g)||[]).length>=6);
assert(hud.includes('hostileObjects?.querySquare?.'));
assert(html.indexOf('js/combat/hostile-spatial-index.js?v=')<html.indexOf('src="game.js?v='));
console.log('hostile spatial index: 2,000 movement/query parity cases, lifecycle, order, fallbacks and production wiring passed');
