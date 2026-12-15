#!/usr/bin/env node
'use strict';

// Focused regression for the Random Test Ruin's shared occupancy snapshot.
// Requires a local docs/ server plus Playwright/Chromium.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const fs = require('node:fs');

const TEST_URL = process.env.HOBUNJI_TEST_URL || 'http://127.0.0.1:8000/index.html?skipIntro=1';

(async () => {
  const browser = await chromium.launch({ headless:true });
  const page = await browser.newPage({ viewport:{width:800,height:600} });
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  // Use the same saved-profile bootstrap as the passing Hachutu and ruin construction browser checks.
  for(const [url,file] of Object.entries({
    'https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js':'three/build/three.min.js',
    'https://unpkg.com/three@0.128.0/build/three.min.js':'three/build/three.min.js',
    'https://unpkg.com/three@0.128.0/examples/js/controls/TransformControls.js':'three/examples/js/controls/TransformControls.js',
    'https://unpkg.com/three@0.128.0/examples/js/controls/OrbitControls.js':'three/examples/js/controls/OrbitControls.js',
    'https://unpkg.com/three@0.128.0/examples/js/loaders/GLTFLoader.js':'three/examples/js/loaders/GLTFLoader.js',
    'https://unpkg.com/three@0.128.0/examples/js/exporters/GLTFExporter.js':'three/examples/js/exporters/GLTFExporter.js',
  }))await page.route(url,route=>route.fulfill({contentType:'application/javascript',body:fs.readFileSync(require.resolve(file))}));
  await page.addInitScript(()=>{
    window.__hobunjiPlayerProfile={
      playerId:'ruin-collision-browser-player',characterId:'ruin-collision-browser-character',
      worldId:'ruin-collision-browser-world',worldLabel:'Ruin Collision Browser',
      worldOwnerCharacterId:'ruin-collision-browser-character',isWorldOwner:true,
      nickname:'Ruin Collision Browser',farmhandPermissions:{},
      appearance:{speciesId:'mao-ao',gender:'male',cosmetics:{}},
      equippedCosmetics:[],appliedDyes:{},nonGearInventory:{},
      packClothing:[],npcRelationships:{},questProgress:{},isNewWorld:false,
    };
    localStorage.setItem('hobunjiOpeningStory.v1:ruin-collision-browser-world','complete');
    localStorage.setItem('hobunjiOpeningStory.v1:ruin-collision-browser-world:farm-tour','complete');
    localStorage.setItem('hobunjiDevMode','1');
    localStorage.removeItem('hobunji.devRandomRuinPuzzleOptions.v2');
  });
  await page.goto(TEST_URL, { waitUntil:'domcontentloaded', timeout:30000 });
  await page.waitForFunction(() => window.__hobunjiGameStarted === true && !!window.DevRandomRuin?.generate && !!window.DevRandomRuinTileOccupancy && !!window.DevRandomRuinCollisionPrecision, null, { timeout:120000, polling:250 });
  await page.waitForFunction(() => window.GridTileAccessors?.getCurrentArea?.() === 'interior', null, { timeout:120000, polling:250 });
  await page.evaluate(() => window.HobunjiTitleScreen?.start?.());
  await page.waitForFunction(() => !window.HobunjiTitleScreen?.isActive?.(), null, { timeout:15000, polling:250 });
  const generated = await page.evaluate(async () => {
    const ok = await window.DevRandomRuin.generate(0x5eed1234);
    return { ok, audit:window.DevRandomRuin.getLastSolvabilityAudit?.() || null, area:window.GridTileAccessors?.getCurrentArea?.() };
  });
  assert.equal(generated.ok, true, `fixed ruin seed should generate: ${JSON.stringify(generated.audit, null, 2)}`);
  const enteredRuin = () => window.GridTileAccessors?.getCurrentArea?.() === 'map_i_dev_random_ruin';
  // Generation already awaits entry. Check the live result before scheduling a browser poll:
  // heavily loaded software WebGL can starve Playwright's polling even when the predicate is true.
  if (!await page.evaluate(enteredRuin)) await page.waitForFunction(enteredRuin, null, { timeout:30000, polling:250 }).catch(async error => {
    if (await page.evaluate(enteredRuin)) return; // The area really did change; the poll simply missed it.
    const entry = await page.evaluate(() => ({
      area:window.GridTileAccessors?.getCurrentArea?.(),
      gameStarted:window.__hobunjiGameStarted,
      generation:window.DevRandomRuin?.getGenerationProgress?.(),
      hasRuin:!!window.DevRandomRuin?.getRuntimeContext?.(),
      titleActive:window.HobunjiTitleScreen?.isActive?.(),
    }));
    throw new Error('Ruin generation did not enter its map: '+JSON.stringify({generated,entry,pageErrors:errors.slice(-12)}), {cause:error});
  });
  const ruinReadiness = () => {
    const render = window.DevRandomRuinWallRenderProxy?.snapshot?.();
    const root = window.DevRandomRuin?.getRuntimeContext?.()?.root;
    let hiddenPatternOverlays = 0; // Intentionally hidden pattern:sides helper geometry is not an activator surface players should see.
    root?.traverse?.(node => {
      if (node.userData?.devRuinNativeRenderKind === 'activator'
        && node.name === 'pattern:sides' && node.visible === false) hiddenPatternOverlays++;
    });
    const collision=window.DevRandomRuin?.getShaftCollisionMap?.(0); // The new entry has one real V50 room with no forced puzzle door or activator.
    return render?.sourceWalls>0 && render.visibleWallSources===render.sourceWalls
      && render.visibleDoorSources===render.sourceDoorMeshes
      && render.visibleActivatorSources+hiddenPatternOverlays===render.sourceActivatorMeshes
      && collision?.blocked?.length>0&&render.totalProxyCount===0;
  }; // One identical predicate for polling and timeout verification prevents stale readiness diagnoses.
  if (!await page.evaluate(ruinReadiness)) await page.waitForFunction(ruinReadiness, null, { timeout:60000, polling:500 }).catch(async error => { // Avoid scheduling a redundant poll for an already-ready scene; retain all collision and visibility checks.
    // Keep the original assertion, but report the exact failed counts when CI
    // cannot display WebGL. These are also available from Pixel Probe in-game.
    const sceneDebug = await page.evaluate(() => ({
      render:window.DevRandomRuinWallRenderProxy?.snapshot?.() || null,
      collision:(() => {
        const grid = window.DevRandomRuin?.getShaftCollisionMap?.(0); // Explain whether floor-zero voxel readiness, rather than render visibility, caused the timeout.
        return grid ? {floor:grid.floor, floorCount:grid.floorCount, blocked:grid.blocked?.length ?? null, open:grid.open?.length ?? null} : null;
      })(),
      shaftNavigation:window.DevRandomRuin?.getState?.()?.shaftNavigation || null, // Show registered shaft grids if the collision map has not been populated.
      occupancy:window.DevRandomRuin?.getOccupancySnapshot?.()?.revision ?? null,
      area:window.GridTileAccessors?.getCurrentArea?.() || null,
      ruin:window.DevRandomRuin?.getState?.()?.materialStats || null,
      hiddenActivatorSources:(() => {
        const root=window.DevRandomRuin?.getRuntimeContext?.()?.root;
        const hidden=[];
        root?.traverse?.(node => {
          if (node.userData?.devRuinNativeRenderKind !== 'activator') return;
          const replacement=node.userData?.devRuinGlyphPlaque || null;
          let invisible=null;
          for(let parent=replacement||node;parent;parent=parent.parent) {
            if(parent.visible===false){invisible=parent;break;}
            if(parent===root)break;
          }
          if (invisible) hidden.push({
            name:node.name,hiddenName:invisible.name,hiddenOwn:invisible===node,
            replacer:!!replacement,replacementVisible:replacement?.visible,
            activatorType:node.parent?.userData?.activatorType || null,
          });
        });
        return {count:hidden.length,examples:hidden.slice(0,20),byHiddenName:Object.fromEntries([...new Set(hidden.map(h=>h.hiddenName))].slice(0,15).map(k=>[k,hidden.filter(h=>h.hiddenName===k).length]))};
      })(),
    }));
    console.error('[ruin collision smoke] wall proxy readiness:', JSON.stringify(sceneDebug));
    console.error('[ruin collision smoke] page errors:', JSON.stringify(errors.slice(-12)));
    const readyAtTimeout = await page.evaluate(ruinReadiness); // Heavy generation can delay the final poll despite a fully populated collision scene.
    console.error('[ruin collision smoke] readiness at timeout:', readyAtTimeout);
    if (readyAtTimeout) return; // The downstream assertions still validate all actual gameplay and rendered state.
    throw error;
  });

  const result = await page.evaluate(() => {
    const first = window.DevRandomRuin.getOccupancySnapshot();
    const dynamic = window.DynamicSurfaces.debugSnapshot();
    const aggregate = dynamic.blockers.filter(record => record.id === 'devruin-tile-occupancy');
    const legacy = dynamic.blockers.filter(record => /^devruin-(?:wall|solid|door|push|transit-door)-/.test(record.id));
    const blockedKey=first.blocked[0]||null;
    const [blockedCol,blockedRow]=blockedKey?blockedKey.split(',').map(Number):[-1,-1];
    const blockedHit=blockedKey?window.DynamicSurfaces.blockerAt(blockedCol+.5,blockedRow+.5,{radius:.05,actorHeight:1.25}):null;
    const openKey = first.floor.find(tileKey => !first.blocked.includes(tileKey));
    const [openCol, openRow] = openKey.split(',').map(Number);
    const openHit = window.DynamicSurfaces.blockerAt(openCol + .5, openRow + .5, { radius:.05, actorHeight:1.25 });

    window.WildernessMap.renderMapPanel();
    const canvas = document.getElementById('wildernessMapCanvas');
    const legend=document.querySelector('#mpMap .wmap-legend')?.textContent||'';
    const voxel=window.DevRandomRuin?.getShaftCollisionMap?.(0)||null; // Actual 3D collision must be present even if V50's vestibule has no puzzle doors.
    const menu=document.getElementById('menuPanel');
    const mapPane=document.getElementById('mpMap');
    menu.classList.add('open');mapPane.classList.add('active'); // Controller focus is only possible when the menu/map pane is visible. Rendering an invisible panel is not a valid focus test.
    const floorTabs=[...document.querySelectorAll('#wmapZoneTabs [data-ruin-floor]')]; // Query only the map panel; other UIs also use data-ruin-floor.
    const floorTabCount=floorTabs.length;
    const nextFloor=floorTabs[1]||null;
    let floorSelectionWorks=false,focusPreserved=false,initialFocus=false;
    if(nextFloor){
      nextFloor.focus();initialFocus=document.activeElement===nextFloor;
      nextFloor.click();
      floorSelectionWorks=canvas.dataset.ruinFloor==='1'
        &&nextFloor.classList.contains('active');
      focusPreserved=initialFocus&&document.activeElement===nextFloor
        &&document.querySelector('#wmapZoneTabs [data-ruin-floor="1"]')===nextFloor;
      floorTabs[0].click(); // Restore the entrance before testing V50's original red occupancy and diagnostic legend.
    }

    // Move one authored push block by a full runtime tile and refresh explicitly;
    // its red source must move without registering a new object blocker.
    const sourceRoot = window.DevRandomRuin.getRuntimeContext()?.root; // TileOccupancy indexes floor-zero V50 only; upper story push blocks have separate height-aware blocker registrations.
    let push = null;
    sourceRoot?.traverse?.(object => { if (!push && object.userData?.pushable && object.userData?.previewMotion?.type === 'pushPuzzleBlock') push = object; });
    let pushChange = null;
    if (push) {
      const sourceId = push.userData.__devRuinOccupancySource;
      const beforeTiles = Object.keys(first.sources).filter(tileKey => first.sources[tileKey].includes(sourceId));
      push.position.x += .5;
      push.updateMatrixWorld?.(true);
      window.DevRandomRuinTileOccupancy.refresh();
      const after = window.DevRandomRuin.getOccupancySnapshot();
      const afterTiles = Object.keys(after.sources).filter(tileKey => after.sources[tileKey].includes(sourceId));
      pushChange = { sourceId, beforeTiles, afterTiles, revisionBefore:first.revision, revisionAfter:after.revision };
    }

    const probe = window.DevRandomRuinCollisionPrecision.snapshot();
    const render = window.DevRandomRuinWallRenderProxy.snapshot();
    let hiddenPatternOverlays = 0; // Invisible pattern:sides decoration remains in the source-mesh inventory but is not player-facing activator geometry.
    window.DevRandomRuin?.getRuntimeContext?.()?.root?.traverse?.(node => {
      if (node.userData?.devRuinNativeRenderKind === 'activator'
        && node.name === 'pattern:sides' && node.visible === false) hiddenPatternOverlays++;
    });
    return {
      hiddenPatternOverlays,
      counts:{blocked:first.blocked.length,causes:first.causes.length,effects:first.effects.length},
      voxelBlocked:voxel?.blocked?.length||0,voxelFloorCount:voxel?.floorCount||0,
      floorTabCount,floorSelectionWorks,focusPreserved,initialFocus,
      aggregate:aggregate.length,
      legacy:legacy.length,
      blockedHit:blockedHit?.id || null,
      openHit:openHit?.id || null,
      mapRevision:Number(canvas.dataset.ruinOccupancyRevision),
      mapFog:canvas.dataset.ruinFog,
      legend,
      pushChange,
      probe,
      render,
    };
  });

  assert.ok(result.counts.blocked>0||result.voxelBlocked>0,JSON.stringify(result));
  assert.ok(result.voxelBlocked>0&&result.voxelFloorCount>=3,JSON.stringify(result));
  assert.equal(result.floorTabCount,result.voxelFloorCount,JSON.stringify(result));
  assert(result.floorSelectionWorks,'the map must actually select an upper floor');
  assert(result.focusPreserved,'switching floors must not destroy the focused controller button');
  assert.equal(result.aggregate, 1, JSON.stringify(result));
  assert.equal(result.legacy, 0, JSON.stringify(result));
  if(result.counts.blocked>0)assert.equal(result.blockedHit,'devruin-tile-occupancy',JSON.stringify(result));
  assert.equal(result.openHit, null, JSON.stringify(result));
  assert.equal(result.mapRevision, result.pushChange?.revisionBefore ?? result.probe.revision, JSON.stringify(result));
  assert.equal(result.mapFog, 'disabled', JSON.stringify(result));
  assert.match(result.legend,/blocked/i);
  assert.match(result.legend,/3D wall/i);
  assert.match(result.legend, /Activator/);
  assert.match(result.legend, /Mechanism/);
  if (result.pushChange) {
    assert.ok(result.pushChange.sourceId, JSON.stringify(result.pushChange));
    assert.notDeepEqual(result.pushChange.afterTiles, result.pushChange.beforeTiles, JSON.stringify(result.pushChange));
    assert.ok(result.pushChange.revisionAfter > result.pushChange.revisionBefore, JSON.stringify(result.pushChange));
  }
  assert.equal(result.probe.aggregateBlockers, 1, JSON.stringify(result.probe));
  assert.ok(result.render.sourceWalls>0,JSON.stringify(result.render));
  assert.equal(result.render.visibleDoorSources, result.render.sourceDoorMeshes, JSON.stringify(result.render));
  assert.ok(result.render.sourceDoorArchMeshes>=0,JSON.stringify(result.render));
  assert.equal(result.render.visibleDoorArchSources, result.render.sourceDoorArchMeshes, JSON.stringify(result.render));
  if(result.render.sourceDoorMeshes>0)assert.ok(result.render.normalizedDoorAssemblies>0,JSON.stringify(result.render));
  // The one-room V50 vestibule deliberately does not spawn legacy activators; upper-floor puzzles use their own original V50 roots.
  assert.equal(result.render.visibleActivatorSources + result.hiddenPatternOverlays, result.render.sourceActivatorMeshes, JSON.stringify({render:result.render,hiddenPatternOverlays:result.hiddenPatternOverlays}));
  assert.equal(result.render.totalProxyCount, 0, JSON.stringify(result.render));
  assert.equal(result.render.wallFrustumExemptSources, result.render.sourceWalls, JSON.stringify(result.render));
  assert.equal(result.render.frustumCulledSources + result.render.wallFrustumExemptSources, result.render.nativeSourceMeshCount, JSON.stringify(result.render));
  assert.equal(result.render.unsafeCulledInstances, 0, JSON.stringify(result.render));
  assert.equal(result.render.allNativeMainRealmMaterials, result.render.nativeSourceMeshCount, JSON.stringify(result.render));

  await page.evaluate(() => {
    const canvas = window.__hobunjiGameRenderer.domElement; // The public probe control listens for the next pointer on the live renderer.
    const rect = canvas.getBoundingClientRect(); // Capture a real pixel through the normal diagnostic entry point.
    const arm = document.getElementById('debugProbeArmBtn'); // Activate it explicitly, as required by its settings-menu click-through guard.
    arm.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    arm.click();
    if (!window.PixelProbe.armed) throw new Error('Pixel Probe rejected the explicit pointer activation.');
    canvas.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
    }));
  });
  await page.waitForFunction(() => /^Pixel Probe report/.test(document.getElementById('debugProbeResult')?.textContent || '')
    || /^Pixel Probe failed:/.test(document.getElementById('pixelProbeHint')?.textContent || ''),
    null, { timeout: 45000, polling: 250 });
  const probeFailure = await page.locator('#pixelProbeHint').textContent();
  assert.doesNotMatch(probeFailure, /^Pixel Probe failed:/);
  const probeText = await page.locator('#debugProbeResult').textContent(); // The mobile report should already include occupancy when published.
  assert.match(probeText, /Random Test Ruin tile occupancy diagnostics/, probeText);
  assert.match(probeText, /aggregateGameplayBlockers=1/, probeText);
  assert.match(probeText, /^Static collision capture: \d+ queries, \d+ visits,/m, 'the armed collision window is published in the mobile report');
  assert.match(probeText, /Native puzzle render: doors=/, probeText);

  if (errors.length) throw new Error(`Page errors: ${errors.join(' | ')}`);
  console.log(JSON.stringify(result, null, 2));
  await browser.close();
})().catch(error => {
  console.error(error);
  process.exit(1);
});
