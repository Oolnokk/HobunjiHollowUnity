#!/usr/bin/env node
'use strict';
// Pixel Probe reports snow GPU and inactive frame overhead directly on mobile.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
let snapshot={installed:true,version:7,active:false,mode:'none',snowMeshCount:0,
  compactTiles:0,detailedTiles:0,triangleCount:0,skippedInactiveTicks:1190,
  thickness:0,opacity:null,chunkCount:0,buildCount:0,textureState:'not-requested'};
const win={EnvironmentSurfaceRuntime:{debugSnapshot:()=>({mode:'disabled',pendingJobs:0,ownerSurfaces:0})},
  EnvironmentSurfaceMicroPlateau:{debugSnapshot:()=>snapshot}};
const sandbox={window:win};
for(const file of ['pixel-probe-reports.js','environment-surface-pixel-probe.js']){
  vm.runInNewContext(fs.readFileSync('docs/js/'+file,'utf8'),sandbox,{filename:file});
}
const finish=win.PixelProbeReports.begin({hits:[]}); // The report reads this domain at publication, after the async capture.
const before=win.EnvironmentSurfacePixelProbe.formatLine();
assert.match(before,/micro=none/,'no surface is labeled inactive instead of waiting');
assert.match(before,/snowMeshes0/,'normal Cloud Forest does not hide a snow draw');
assert.match(before,/triangles0/,'normal Cloud Forest allocates no snow triangles');
assert.match(before,/idleSkipped1190/,'mobile debug exposes skipped frames');
snapshot={...snapshot,active:true,mode:'snow',compactTiles:9,detailedTiles:16,
  triangleCount:306,snowMeshCount:1,builtTiles:25,snowDepthUpdates:2,
  slushIndexedChunks:3,lastSnowDepthUpdateMs:.14,textureState:'raw-canvas-png'};
const during=win.EnvironmentSurfacePixelProbe.formatLine();
assert.match(during,/micro=snow/);
assert.match(during,/compact9\/detailed16\/triangles306\/snowMeshes1/);
assert.match(during,/slushIndexed3/);
assert.match(during,/depthUpdates2\/lastDepthUpdate0\.14ms/);
assert.equal(finish().join('\n'),
  during,'report remains copyable as ordinary Pixel Probe text');
// Atlas diagnostics must describe the sampled frame, not the later isolation draws.
let wet={enabled:true,uploads:7,frames:12,lastMaterials:3,portraitPatched:2,portraitTargets:2,
  earlyCovers:1,waterTiles:4,slushTiles:5,origin:[-6,2],reason:'active'};
win.WetSurfaceFragmentTint={snapshot:()=>wet};
const finishWet=win.PixelProbeReports.begin({hits:[]});
const atClick=win.EnvironmentSurfacePixelProbe.formatWetLine();
wet={...wet,uploads:99,waterTiles:0,reason:'isolation'};
snapshot={...snapshot,builtTiles:30};
const published=finishWet();
assert.equal(published.length,2,'one ordinary report and one wet-atlas report');
assert.equal(published[0],win.EnvironmentSurfacePixelProbe.formatLine(),'environment progress remains live');
assert.match(published[0],/tiles30/);
assert.equal(published[1],atClick,'atlas counters stay fixed at the sampled frame');
assert.match(published[1],/uploads7.*waterTiles4.*status=active/);
assert.doesNotMatch(published[1],/uploads99|isolation/);
console.log('Mobile snow GPU resource, triangle, skipped-frame and wet-atlas timing diagnostics passed.');
