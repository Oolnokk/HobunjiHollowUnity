'use strict';
// checkTransitionSpots must re-resolve on tile/area change, key-item grant, latch rewrite, while a spot is pending,
// and after the TTL, but skip the latch compare + pool.find on idle frames. refreshActionBar keeps its old cadence.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const game = fs.readFileSync('docs/game.js', 'utf8');
const start = game.indexOf('let _spotLastArea');
const end = game.indexOf('      function _returnToFarmMeshes', start);
// state block + canUseRoofSpot + checkTransitionSpots are contiguous in game.js
assert(start > 0 && end > start, 'function present');
let scopeChecks = 0; // Counts area classification, independent of the transition array length.
let now = 0, finds = 0, bars = 0, listeners = {}, tileListener = null, hasKey = false;
const spot = { area: 'farm', col: 4, row: 4, target: 'interior', requiresKeyItem: 'k', targetCol: 1, targetRow: 1 };
const pool = new Proxy([spot], { get(t, p) { if (p === 'find') return fn => { finds++; return t.find(fn); }; const v = t[p]; return typeof v === 'function' ? v.bind(t) : v; } });
const sb = {
  performance: { now: () => now }, Math, Number,
  window: { PlayerTileEvents: { subscribe: f => { tileListener = f; } }, addEventListener: (n, f) => { listeners[n] = f; }, KeyItemSystem: { has: () => hasKey } },
  document: { addEventListener: (n, f) => { listeners[n] = f; } },
  player: { x: 0.5, y: 0.5 }, TILE: 1, currentArea: 'farm',
  _spotResolveDirty: true, _transitionLatch: null, _pendingSpotTransition: null,
  _travelAreaOf: a => a, _isBuildingArea: () => { scopeChecks++; return false; }, _isZoneArea: () => { scopeChecks++; return false; }, worldTransitions: pool, worldTownTransitions: [],
  canUseRoofSpot: () => true, refreshActionBar: () => { bars++; }, startSceneTransition() {}, performTravel() {}, _playerData: {},
};
vm.createContext(sb);
vm.runInContext(game.slice(start, end) + '\nthis.check = checkTransitionSpots;', sb);
const run = () => sb.check();

run(); assert.equal(finds, 1, 'first frame resolves');
for (let i = 0; i < 30; i++) { now += 5; run(); }
assert.equal(finds, 1, 'idle frames skip resolution');
assert.equal(bars, 31, 'action bar keeps refreshing every frame');

sb.player.x = 4.5; sb.player.y = 4.5; now += 5; run();
assert.equal(finds, 2, 'tile change re-resolves (without needing the event)');
assert.equal(sb._pendingSpotTransition, null, 'key-gated spot not available yet');
hasKey = true; for (let i = 0; i < 3; i++) { now += 5; run(); }
assert.equal(finds, 2, 'no re-resolve until a trigger or the TTL');
listeners['hobunji:key-item-granted']({}); run();
assert.equal(finds, 3, 'key-item grant re-resolves immediately');
assert.equal(sb._pendingSpotTransition, spot, 'spot becomes available');
const f = finds; for (let i = 0; i < 5; i++) { now += 5; run(); }
assert.equal(finds - f, 5, 'a pending spot re-resolves every frame, exactly as before');

sb.player.x = 0.5; sb.player.y = 0.5; now += 5; run();
assert.equal(sb._pendingSpotTransition, null, 'leaving the spot clears it');
const g = finds; hasKey = false; sb.player.x = 4.5; sb.player.y = 4.5; run();
hasKey = true; listeners['hobunji:key-item-granted']({}); run();
assert.equal(sb._pendingSpotTransition,spot,'a live offer exists before the latch is rewritten');
const barsBeforeLatch=bars;
sb._transitionLatch = 'farm:4,4'; sb._spotResolveDirty = true; run();
assert.equal(bars,barsBeforeLatch+1,'invalidating a live offer refreshes the HUD once');
assert.equal(sb._pendingSpotTransition, null, 'a rewritten latch suppresses the spot it was set on');
const b = bars; now += 5; run(); assert.equal(bars, b, 'latched frames do not touch the action bar (unchanged behaviour)');
sb._transitionLatch = null; hasKey = true; now += 300; run();
assert.equal(sb._pendingSpotTransition, spot, 'TTL re-resolve picks up changed state with no event');
tileListener({}); const h = finds; run(); assert.equal(finds, h + 1, 'tile event forces a resolve');
// Multiple same-tile offers remain ordered; in-place moves must not be hidden by a persistent index.
const original = pool[0];
const earlier = { ...original, requiresKeyItem: null, col: 99 };
pool.unshift(earlier, ...Array.from({length: 100}, (_,i) => ({ ...original, col: 100+i })));
const beforeScope = scopeChecks;
run();
assert.equal(sb._pendingSpotTransition, original);
assert.equal(scopeChecks-beforeScope, 2, 'area classification is constant per resolution');
earlier.col=4; run();
assert.equal(sb._pendingSpotTransition, earlier, 'same-size in-place relocation wins in original order');
pool.splice(0,1); run();
assert.equal(sb._pendingSpotTransition, original, 'removed offer is never retained');
console.log('PASS transition spot resolution: event/key/latch/pending/TTL triggers, idle skip, unchanged action-bar cadence');

// ---- Adaptive ore query: exact legacy row-major order in sparse and dense maps.
const oreStart=game.indexOf('const _senseOreCache');
const oreEnd=game.indexOf('\n      }\n',game.indexOf('function _nearbyOreRocksForSense'))+9;
assert(oreStart>0&&oreEnd>oreStart);
let oreEvent, oreNow=0;
const orePlayer={x:0,y:0}, oreMaps=new Map();
const oreContext={window:{PlayerTileEvents:{subscribe:f=>{oreEvent=f}},PerceptionMode:{RANGE_TILES:14}},
  _zoneMineableRockMeshes:oreMaps,performance:{now:()=>oreNow},player:orePlayer,TILE:1,currentArea:'zone'};
vm.createContext(oreContext);
vm.runInContext(game.slice(oreStart,oreEnd)+'\nthis.query=_nearbyOreRocksForSense;this.work=_senseOreWork;',oreContext);
for(const size of [3,50,105,106,200,1000]){
  const index=new Map();
  for(let i=size-1;i>=0;i--)index.set((i%37-18)+','+(Math.floor(i/37)-12),{id:i});
  index.set('01,0',{id:'noncanonical'});
  oreMaps.set('zone',index);
  for(const x of [-20,-4,0,5,20])for(const y of [-14,0,14]){
    orePlayer.x=x;orePlayer.y=y;oreNow+=17;oreEvent({});
    const expected=[];
    for(let r=y-14;r<=y+14;r++)for(let c=x-14;c<=x+14;c++){const v=index.get(c+','+r);if(v)expected.push(v.id);}
    const before = { ...oreContext.work }; // Compare exact diagnostic deltas to actual strategy work.
    const sparse = index.size * 8 <= 29 * 29;
    assert.deepEqual(Array.from(oreContext.query(),v=>v.id),expected,'ore query equals old square sweep');
    assert.equal(oreContext.work.tileLookups-before.tileLookups,sparse?expected.length:841,'batched count matches real lookups');
    assert.equal(oreContext.work.keysVisited-before.keysVisited,sparse?index.size:0);
    assert.equal(oreContext.work.sparseScans-before.sparseScans,sparse?1:0);
    assert.equal(oreContext.work.denseScans-before.denseScans,sparse?0:1);
    const after = { ...oreContext.work }; // Cache hits perform no new diagnostic work.
    oreContext.query();
    assert.deepEqual({...oreContext.work},after);
  }
}
assert(oreContext.work.sparseScans>0&&oreContext.work.denseScans>0,'both ore scan strategies exercised');
console.log('PASS adaptive ore query parity');

// ---- Fog block serialization: execute actual production codec and reveal helpers.
const mapSource=fs.readFileSync('docs/js/wilderness-map.js','utf8');
const encodeStart=mapSource.indexOf('const FOG_ENCODING_BLOCK');
const encodeEnd=mapSource.indexOf('function _base64ToBits',encodeStart);
const revealStart=mapSource.indexOf('function _fogReveal(');
const revealEnd=mapSource.indexOf('\n  }',revealStart)+4;
assert(encodeStart>0&&encodeEnd>encodeStart&&revealStart>0&&revealEnd>revealStart);
for(const mode of ['fallback','shim','native']){
  const codec={btoa:s=>Buffer.from(s,'binary').toString('base64')};
  vm.createContext(codec);
  if(mode==='native'&&!vm.runInContext("typeof Uint8Array.prototype.toBase64 === 'function'",codec)) continue; // Use real native encoding whenever the runner supports it.
  if(mode!=='native') vm.runInContext(mode==='shim'?"Uint8Array.prototype.toBase64=function(){return btoa(String.fromCharCode.apply(null,this));}":"Uint8Array.prototype.toBase64=undefined;",codec);
  vm.runInContext(mapSource.slice(encodeStart,encodeEnd)+mapSource.slice(revealStart,revealEnd)+
    '\nthis.encode=_encodedFogBits;this.reveal=_fogReveal;this.work=_fogEncodingWork;this.make=(cols,rows)=>({cols,rows,bits:new Uint8Array(Math.ceil(cols*rows/8))});',codec);
  for(const [cols,rows] of [[7,7],[32,48],[32,49],[64,64],[137,151]]){
    const entry=codec.make(cols,rows);
    assert.equal(codec.encode(entry),Buffer.from(entry.bits).toString('base64'));
    for(let i=0;i<100;i++){
      codec.reveal(entry,(i*13)%cols,(i*17)%rows);
      assert.equal(codec.encode(entry),Buffer.from(entry.bits).toString('base64'),'encoded dirty blocks match canonical full encoding');
    }
    const before={...codec.work};codec.encode(entry);
    assert.equal(codec.work.blocksEncoded,before.blocksEncoded,'unchanged encoding reuses all blocks');
    assert.equal(codec.work.bytesEncoded,before.bytesEncoded);
    assert.equal(codec.work.blocksReused-before.blocksReused,Math.ceil(entry.bits.length/192));
    assert.equal(codec.work.saves-before.saves,1);
    entry.bits=entry.bits.slice(); // Replacement buffer must rebuild the entire block cache.
    entry.bits[0]^=1;
    const old={...codec.work};
    assert.equal(codec.encode(entry),Buffer.from(entry.bits).toString('base64'));
    assert.equal(codec.work.bytesEncoded-old.bytesEncoded,entry.bits.length);
    assert.equal(codec.work.blocksEncoded-old.blocksEncoded,Math.ceil(entry.bits.length/192));
  }
  assert(codec.work.blocksReused>0);
}
console.log('PASS fog block encoding: native/fallback parity and reuse');
