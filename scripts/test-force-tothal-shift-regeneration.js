'use strict';

const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const game = fs.readFileSync('docs/game.js', 'utf8');
const index = fs.readFileSync('docs/index.html', 'utf8');
const generatorManifest = fs.readFileSync('docs/js/bootstrap/classic-groups/wilderness-generation.js', 'utf8'); // The game owns its generator cache token in the feature manifest.

assert(game.includes('async function performTothalShift(year, { silent = false, forceRegenerate = false } = {})'),
  'performTothalShift must expose a forceRegenerate option');
assert(game.includes('const cachedZonesPromise = forceRegenerate ? null : window.TothalZoneCache.loadAll('),
  'forced shifts must bypass the same-year IndexedDB zone cache');
assert(game.includes('const forceRegenerate = force || forceQuery;'),
  'button/query forcing must map to forceRegenerate');
assert(game.includes('performTothalShift(year, { silent, forceRegenerate })'),
  'checkTothalShift must pass forceRegenerate into generation');
assert(game.includes('return completionPromise;'),
  'checkTothalShift must return the completion promise so the Force button can actually await it');
assert(game.includes('async function refreshForcedTothalActiveZone(mapId)'),
  'forced shifts need an active-zone visual refresh path');
// Execute the actual asynchronous force-reentry function. Its normal enterZone owner resolves the generation's gate,
 // and a remote occupant must prevent the local forced displacement.
const refreshStart=game.indexOf('      async function refreshForcedTothalActiveZone(mapId)');
const refreshEnd=game.indexOf('      // ── Exterior zones',refreshStart);
assert(refreshStart>=0&&refreshEnd>refreshStart);
async function verifyForcedReentry(){
  const zone='map_northern_cliffs',calls=[],removed=[];
  const ctx=vm.createContext({window:{CalendarSystem:{runScreenTransition:run=>run()}},currentArea:zone,_currentBuildingMapId:null,
    _dirtyZoneScenes:new Set([zone]),_zoneScenes:new Map([[zone,{scene:{remove:(...objects)=>removed.push(...objects)}}]]),
    tothalZoneOccupied:()=>false,enterZone:async(...args)=>calls.push({args,from:ctx.currentArea}),
    ...Object.fromEntries(['playerMesh','playerGroundShadow','toolHolder','reticleMesh','reticleCircleMesh','reticleRingMesh','reticleWavyGroup'].map(key=>[key,key]))});
  vm.runInContext(game.slice(refreshStart,refreshEnd)+';this.refresh=refreshForcedTothalActiveZone;',ctx);
  ctx.tothalZoneOccupied=()=>true;
  await ctx.refresh(zone);
  assert.equal(calls.length,0,'guest occupancy forbids a forced local move');
  assert.equal(ctx.currentArea,zone);
  ctx.tothalZoneOccupied=()=>false;
  await ctx.refresh(zone);
  assert.equal(removed.length,7,'player meshes are detached before old terrain retires');
  assert.deepEqual(calls,[{args:[zone],from:'town'}],'normal travel resolves the new gate after publishing its layout');
}

const generatorCacheKey = generatorManifest.match(/js\/wilderness-map-generator\.js\?v=(\d{8})[a-z0-9]*/i); // Versioned code moved out of index.
assert(index.includes('data-classic-group="wilderness-generation"') && generatorCacheKey && generatorCacheKey[1] >= '20260914' && !generatorManifest.includes('js/wilderness-map-generator.js?v=20260914a'),
  'generator script version must change so existing same-year caches are invalidated after the plateau export fix');

verifyForcedReentry().then(()=>console.log('Force Tothal Shift regeneration regression passed.')).catch(error=>{console.error(error);process.exitCode=1;});
