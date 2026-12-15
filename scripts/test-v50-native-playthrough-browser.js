#!/usr/bin/env node
'use strict';
// Standalone Playwright replay of the REAL V50 multi-floor game, using the
// instrumented solver in v50-native-playthrough-browser.js. This launches
// one browser, not the Hachutu or independent composed-trial fixtures.
// HOBUNJI_V50_PLAYTHROUGH_SEEDS=4,17 reproduces named seeds sequentially.
const assert=require('node:assert/strict');
const fs=require('node:fs'); // Serves exactly the same Three.js r128 dependencies as production and the parent test.
const {chromium}=require('playwright');
const autoplay=require('./v50-native-playthrough-browser.js');
const url=process.env.HOBUNJI_TEST_URL||'http://127.0.0.1:8000/index.html?skipIntro=1';
const supplied=process.env.HOBUNJI_V50_PLAYTHROUGH_SEEDS||'4'; // Used to reproduce bad V50 seeds without changing the committed test.
const seeds=supplied.split(',').map(text=>Number(text.trim()));
assert(seeds.length>0&&seeds.length<=4&&seeds.every(seed=>Number.isInteger(seed)&&seed>=0&&seed<=0xffffffff),
  'HOBUNJI_V50_PLAYTHROUGH_SEEDS must contain one to four unsigned 32-bit integers');
const cdn={
  'https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js':'three/build/three.min.js',
  'https://unpkg.com/three@0.128.0/build/three.min.js':'three/build/three.min.js',
  'https://unpkg.com/three@0.128.0/examples/js/controls/TransformControls.js':'three/examples/js/controls/TransformControls.js',
  'https://unpkg.com/three@0.128.0/examples/js/controls/OrbitControls.js':'three/examples/js/controls/OrbitControls.js',
  'https://unpkg.com/three@0.128.0/examples/js/loaders/GLTFLoader.js':'three/examples/js/loaders/GLTFLoader.js',
  'https://unpkg.com/three@0.128.0/examples/js/exporters/GLTFExporter.js':'three/examples/js/exporters/GLTFExporter.js',
};
(async()=>{
  const browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:1024,height:768}});
  const pageErrors=[],results=[]; // Aggregate page crashes and every reproduced seed for one CI summary.
  page.on('pageerror',error=>pageErrors.push(String(error?.stack||error)));
  for(const [external,file] of Object.entries(cdn))
    await page.route(external,route=>route.fulfill({contentType:'application/javascript',body:fs.readFileSync(require.resolve(file))}));
  try{
    await page.addInitScript(()=>{
      window.__hobunjiPlayerProfile={
        playerId:'v50-autoplay-player',characterId:'v50-autoplay-character',
        worldId:'v50-autoplay-world',worldLabel:'V50 Puzzle Playthrough',
        worldOwnerCharacterId:'v50-autoplay-character',isWorldOwner:true,
        nickname:'V50 Autoplay',farmhandPermissions:{},
        appearance:{speciesId:'mao-ao',gender:'male',cosmetics:{}},
        equippedCosmetics:[],appliedDyes:{},nonGearInventory:{},
        packClothing:[],npcRelationships:{},questProgress:{},isNewWorld:false,
      };
      localStorage.setItem('hobunjiOpeningStory.v1:v50-autoplay-world','complete');
      localStorage.setItem('hobunjiOpeningStory.v1:v50-autoplay-world:farm-tour','complete');
      localStorage.setItem('hobunjiDevMode','1'); // Required for read-only authored record inspection and guarded torch test callbacks.
    });
    await page.goto(url,{waitUntil:'domcontentloaded',timeout:90000});
    await page.waitForFunction(()=>window.__hobunjiGameStarted&&window.DevRandomRuin?.generate&&window.DevRandomRuin?.getNativeV50TestRuntime,
      null,{timeout:120000});
    await page.waitForFunction(()=>window.GridTileAccessors?.getCurrentArea?.()==='interior',
      null,{timeout:120000});
    await page.evaluate(()=>window.HobunjiTitleScreen?.start?.());
    await page.waitForFunction(()=>!window.HobunjiTitleScreen?.isActive?.(),null,{timeout:15000});
    // This harness injects an already-loaded profile; onboarding belongs to a separate UI flow.
    // Use the same watched hidden attribute as the ruin walls/input browser smoke test.
    await page.evaluate(()=>{
      const overlay=document.getElementById('ob-overlay');
      if(overlay){
        overlay.hidden=true;
        overlay.style.setProperty('display','none','important');
      }
    });
    await page.waitForFunction(()=>window.ControllerUI?.activePanel?.()?.id!=='ob-overlay',null,{timeout:15000,polling:100});
    // The playthrough advances puzzle owners directly; software-WebGL redraws add minutes without coverage.
    const rendererPaused=await page.evaluate(()=>{
      const renderer=window.__hobunjiGameRenderer;
      if(!renderer||typeof renderer.render!=='function')return false;
      window.__v50AutoplayOriginalRender=renderer.render;
      renderer.render=()=>{};
      return true;
    });
    assert(rendererPaused,'V50 autoplay requires the live renderer before suspending software-WebGL drawing');
    for(const seed of seeds){
      const start=Date.now(); // Per-seed generation + puzzle runtime budget is visible in CI failure logs.
      const built=await page.evaluate(async selectedSeed=>{
        const ok=await window.DevRandomRuin.generate(selectedSeed,
          {theme:'hronal',rootMechanisms:false,stoneAge:false});
        return {ok,area:window.GridTileAccessors.getCurrentArea?.(),
          progress:window.DevRandomRuin.getGenerationProgress?.(),
          state:window.DevRandomRuin.getState?.()?.nativeV50Runtime||null};
      },seed);
      assert(built.ok&&built.area==='map_i_dev_random_ruin'&&built.state?.floors>=2,
        'A complete real native V50 multi-story dungeon must generate before autoplay: '+JSON.stringify({seed,built}));
      const readiness=await page.evaluate(()=>{
        const native=window.DevRandomRuin.getNativeV50TestRuntime?.(),hit=window.DevRandomRuinHitPuzzles;
        const initialized=hit?.debugEnsureRuntimeReady?.(); // This is exactly the production before-render callback; software Chromium may not have compiled its first heavy dungeon frame yet.
        return {initialized,storyCount:native?.records?.length||0,
          area:window.GridTileAccessors?.getCurrentArea?.()||null,
          playerGroundY:window.DevRandomRuin.getPlayerGroundSupportY?.()??null,
          hit:hit?.snapshot?.()||null,
          gameStarted:window.__hobunjiGameStarted===true};
      });
      console.log('V50_AUTOPLAY_RUNTIME_READY '+JSON.stringify({seed,readiness}));
      if(!readiness.initialized||readiness.storyCount<2){
        await page.waitForFunction(()=>{
          const hit=window.DevRandomRuinHitPuzzles;
          return hit?.debugEnsureRuntimeReady?.()===true&&
            (window.DevRandomRuin.getNativeV50TestRuntime?.()?.records?.length||0)>=2;
        },null,{timeout:90000,polling:200}).catch(async error=>{
          const diagnostics=await page.evaluate(()=>({
            area:window.GridTileAccessors?.getCurrentArea?.()||null,
            gameStarted:!!window.__hobunjiGameStarted,
            native:window.DevRandomRuin.getState?.()?.nativeV50Runtime||null,
            devMode:localStorage.getItem('hobunjiDevMode'),
            liveTestRecords:window.DevRandomRuin.getNativeV50TestRuntime?.()?.records?.length||null,
            scene:window.GridTileAccessors?.getActiveScene?.()?.children?.filter(object=>/^dev_v50_ruin_/.test(object.name||'')).map(object=>object.name)||[],
            hit:window.DevRandomRuinHitPuzzles?.snapshot?.()||null,
          }));
          throw new Error('Native V50 hit runtime failed to attach to the real map: '+JSON.stringify({seed,readiness,diagnostics}),{cause:error});
        });
      }
      const illegalTeleport=await page.evaluate(()=>window.DevRandomRuin.getInteractionControls()
        .some(control=>control.kind==='shaft-passage'||control.label==='Enter Shaft Hub'));
      assert.equal(illegalTeleport,false,'physical V50 shaft must not contain an escape teleport');
      // Test a real generated upper-story seat, including its floor-relative posterior height.
      const benchAudit=await page.evaluate(()=>{
        const snapshot=window.RuinStoneBenches.snapshot(),api=window.DevRandomRuin;
        const upper=snapshot.benches.filter(s=>s.id.startsWith('ruin-benches-native-'));
        const controls=api.getInteractionControls().filter(c=>c.kind==='ruinStoneBench');
        return {upper,controls:controls.length,rejected:snapshot.rejected,registered:upper.every(s=>!!window.FurnitureTableSystem.seatTransform('map_i_dev_random_ruin',{furnitureId:s.id,seatIndex:0}))};
      });
      assert(benchAudit.upper.length>0&&benchAudit.controls===benchAudit.upper.length*2&&benchAudit.registered,'Native floors must mount usable two-seat benches: '+JSON.stringify(benchAudit));
      const bench=benchAudit.upper[0]; // Reserve a real front approach, and remember the entrance for the existing puzzle solver.
      const approach=await page.evaluate(b=>{
        const api=window.DevRandomRuin;
        window.PlayerJump?.reset?.(); // A test teleport is not a jump landing: discard any previous flight owner before setting the new grounded point.
        const moved=api.setPlayerWorldPoint({x:b.x,z:b.z+(b.yaw===0?1:-1)*.8,y:b.y},{grounded:true,snapCamera:false});
        const control=api.getInteractionControls().find(c=>c.kind==='ruinStoneBench'&&c.object?.name===b.id);
        return {moved,diagnostic:control?.seatDebug?.()};
      },bench);
      assert(approach.moved,'Could not set the grounded bench approach: '+JSON.stringify({bench,approach}));
      await page.waitForFunction(id=>window.DevRandomRuin.getInteractionControls().find(c=>c.kind==='ruinStoneBench'&&c.object?.name===id)?.available?.(),bench.id,{timeout:15000,polling:100}).catch(async error=>{
        const diagnostic=await page.evaluate(id=>window.DevRandomRuin.getInteractionControls().find(c=>c.kind==='ruinStoneBench'&&c.object?.name===id)?.seatDebug?.(),bench.id);
        throw new Error('Generated bench never became available: '+JSON.stringify({bench,approach,diagnostic}),{cause:error});
      });
      const pose=await page.evaluate(id=>{
        window.DevRandomRuin.getInteractionControls().find(c=>c.kind==='ruinStoneBench'&&c.object?.name===id).onPress();
        const sit=window.__hobunjiFurnitureDebug.sitState;
        return {id:sit?.furnitureId,relative:sit?.seatWorldY,absolute:sit?.seatAbsoluteWorldY};
      },bench.id);
      assert.equal(pose.id,bench.id);
      assert(Math.abs(pose.relative-.234)<.015&&Math.abs(pose.absolute-bench.y-.234)<.015,'Upper-story seat must not add story height twice: '+JSON.stringify({pose,bench}));
      await page.evaluate(()=>window.__hobunjiFurnitureDebug.endSit());
      await page.waitForFunction(()=>!window.__hobunjiFurnitureDebug.sitState,null,{timeout:15000});
      await page.evaluate(()=>{const api=window.DevRandomRuin,spawn=api.getRuntimeContext().spawn;api.setPlayerWorldPoint(spawn,{grounded:true,snapCamera:false});});
      const report=await autoplay(page);
      assert.equal(report.floors,report.braziers,'the game must light every authentic V50 floor brazier');
      assert(report.stages>=report.floors*2,'a puzzle-less multi-story ruin cannot satisfy this test');
      const exit=await page.evaluate(async()=>{
        await window.DevRandomRuin.leave();
        const dynamic=window.DynamicSurfaces.debugSnapshot();
        const leaked=[...dynamic.surfaces,...dynamic.blockers,...dynamic.pits]
          .filter(record=>String(record.scope).startsWith('ruin-native-v50-story-'));
        return {map:window.DevRandomRuin.getState(),leaked,
          controls:window.DevRandomRuin.getInteractionControls().filter(control=>String(control.kind).startsWith('v50Native')).length,
          hitRoots:window.DevRandomRuinHitPuzzles?.getNativeRoots?.().length||0,
          benches:window.RuinStoneBenches.snapshot().benches.length,
          registeredSeats:window.FurnitureTableSystem.snapshot('map_i_dev_random_ruin').placements.filter(p=>p.id.startsWith('ruin-benches-')).length};
      });
      assert.equal(exit.map,null,'leaving V50 dungeon must free the generated native floor runtime');
      assert.equal(exit.controls,0,'no native V50 interaction controls may survive map exit');
      assert.equal(exit.hitRoots,0,'no stale original V50 glyph/torch roots may survive map exit');
      assert.equal(exit.benches+exit.registeredSeats,0,'no generated seating or seat registration may survive map exit');
      assert.equal(exit.leaked.length,0,'all V50 native dynamic collision and support records must be released: '+JSON.stringify(exit.leaked));
      results.push({seed,ms:Date.now()-start,floors:report.floors,
        stages:report.stages,braziers:report.braziers,
        events:report.steps,limitations:report.limitations});
      console.log('V50_AUTOPLAY_SEED_PASS '+JSON.stringify(results.at(-1)));
    }
    assert.deepEqual(pageErrors,[],'browser raised unhandled errors: '+JSON.stringify(pageErrors.slice(-10)));
    console.log('V50_NATIVE_AUTOPLAY_COMPLETE '+JSON.stringify({seeds:results.map(row=>row.seed),
      floors:results.reduce((n,row)=>n+row.floors,0),
      stages:results.reduce((n,row)=>n+row.stages,0),
      braziers:results.reduce((n,row)=>n+row.braziers,0)}));
  }catch(error){
    console.error('V50_NATIVE_AUTOPLAY_FAILURE '+String(error?.stack||error));
    try{
      await page.evaluate(()=>{
        const renderer=window.__hobunjiGameRenderer;
        if(renderer&&window.__v50AutoplayOriginalRender)
          renderer.render=window.__v50AutoplayOriginalRender;
      });
      await page.screenshot({path:'/tmp/v50-native-playthrough-failure.png',fullPage:true,timeout:15000});
    }
    catch(_){/* Retain the explicit failure trace even when software-WebGL cannot screenshot. */}
    throw error;
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
