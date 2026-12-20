'use strict';
// Actual Chromium + Three.js integration: game startup, carved Puzzle Cave
// music/fire mechanisms, collision and scene teardown, with mobile-sized UI.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {chromium}=require('playwright');
const URL=process.env.HOBUNJI_TEST_URL||'http://127.0.0.1:8000/index.html?skipIntro=1';

async function main(){
  const browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:800,height:600},hasTouch:true,isMobile:true});
  const errors=[]; // Browser errors are surfaced in CI output, since this must be testable without desktop DevTools.
  page.on('pageerror',error=>errors.push(String(error)));
  try{
    const modules={
      'https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js':'three/build/three.min.js',
      'https://unpkg.com/three@0.128.0/build/three.min.js':'three/build/three.min.js',
      'https://unpkg.com/three@0.128.0/examples/js/controls/TransformControls.js':'three/examples/js/controls/TransformControls.js',
      'https://unpkg.com/three@0.128.0/examples/js/controls/OrbitControls.js':'three/examples/js/controls/OrbitControls.js',
      'https://unpkg.com/three@0.128.0/examples/js/loaders/GLTFLoader.js':'three/examples/js/loaders/GLTFLoader.js',
      'https://unpkg.com/three@0.128.0/examples/js/exporters/GLTFExporter.js':'three/examples/js/exporters/GLTFExporter.js',
    }; // Established local substitutes for the game's externally hosted Three r128 modules.
    for(const [url,file] of Object.entries(modules))
      await page.route(url,route=>route.fulfill({contentType:'application/javascript',body:fs.readFileSync(require.resolve(file))}));
    await page.addInitScript(()=>{
      window.__hobunjiPlayerProfile={
        playerId:'puzzle-cave-browser-player',characterId:'puzzle-cave-browser-character',
        worldId:'puzzle-cave-browser-world',worldLabel:'Puzzle Cave Browser Fixture',
        worldOwnerCharacterId:'puzzle-cave-browser-character',isWorldOwner:true,nickname:'Puzzle Cave Test',
        farmhandPermissions:{},appearance:{speciesId:'mao-ao',gender:'male',cosmetics:{}},
        equippedCosmetics:[],appliedDyes:{},nonGearInventory:{},packClothing:[],
        npcRelationships:{},questProgress:{},isNewWorld:false,
      };
      localStorage.setItem('hobunjiOpeningStory.v1:puzzle-cave-browser-world','complete');
      localStorage.setItem('hobunjiOpeningStory.v1:puzzle-cave-browser-world:farm-tour','complete');
    });
    let releaseRenderer; // Hold the renderer download to exercise cold startup.
    const rendererGate=new Promise(resolve=>{releaseRenderer=resolve;});
    await page.route(/\/vendor\/three\/three(?:\.webgpu)?\.global\.min\.js(?:\?|$)/,async route=>{
      await rendererGate;
      await route.continue();
    });
    let releaseAfterTitle; // Reproduce a real slow startup after the title appears but before the lore loader.
    const afterTitleGate=new Promise(resolve=>{releaseAfterTitle=resolve;});
    await page.route(/\/js\/building-entry-spawn\.js(?:\?|$)/,async route=>{
      await afterTitleGate;
      await route.continue();
    });
    const navigation=page.goto(URL,{waitUntil:'domcontentloaded',timeout:90000});
    navigation.catch(()=>{}); // Avoid an unhandled rejection while waiting for the splash.
    try{
      await page.waitForFunction(()=>{
        const splash=document.getElementById('hobunjiBootSplash');
        return splash&&document.body.dataset.hobunjiBootShell==='1'
          &&getComputedStyle(splash).display==='flex'
          &&splash.getBoundingClientRect().height>=innerHeight
          &&performance.getEntriesByName('first-contentful-paint').length>0
          &&!window.THREE&&!window.LoadingScreenRuntime;
      },null,{timeout:30000});
    }finally{releaseRenderer();}
    try {
      await page.waitForFunction(()=>{
        const title=window.HobunjiTitleScreen?.getDebug?.();
        const splash=document.getElementById('hobunjiBootSplash');
        return title?.active && title.inputArmed && title.titleSky?.drawCount>0
          && splash && getComputedStyle(splash).display==='none' && !window.LoadingScreenRuntime;
      },null,{timeout:30000});
      await page.keyboard.press('Enter');
      await page.waitForFunction(()=>{
        const splash=document.getElementById('hobunjiBootSplash');
        return !window.HobunjiTitleScreen?.isActive?.() && splash
          && getComputedStyle(splash).display==='flex'
          && document.getElementById('hobunjiBootProgress')?.textContent.includes('resources loaded')
          && !window.LoadingScreenRuntime;
      },null,{timeout:10000});
    }finally{releaseAfterTitle();}
    await navigation;
    assert.equal(await page.locator('#hobunjiBootSplash').count(),0,'canonical loader must remove the early splash');
    assert.equal(await page.evaluate(()=>document.body.dataset.hobunjiBootShell),undefined,'early-body marker must not survive startup');
    await page.waitForFunction(()=>window.__hobunjiGameStarted===true
      &&!!window.RuinLayerChallenges?.compose &&!!window.PuzzleCaveMelody?.generate
      &&!!window.AreaFootprintBlockers?.blocksBox &&!!window.PersistentGroundFire
      &&!!window.CaveSiteSystem?.tickPuzzleRuntime &&!!window.PuzzleCaveEntrances,
      null,{timeout:120000});
    const result=await page.evaluate(async()=>{
      const THREE=window.THREE;
      if(!THREE?.Group||!window.RuinLayerChallenges?.compose)throw Error('Real Three/ruin composer missing');
      // Exercise the real Three mesh + shared daylight registry in independent scenes.
      const daylight=window.DaylightWindowRuntime, entrance=window.CavernEntranceLight;
      if(!daylight?.getCavernEntrance||!entrance?.build)throw Error('Cave daylight runtime missing');
      const caveScene=new THREE.Scene(), otherCave=new THREE.Scene();
      const mouthTiles=new Set(['4,8','5,8']);
      const caveMap={exits:[{tiles:[[4,8],[5,8]]}],mesh:{positions:[4,.2,9,5,3,9,6,.2,9]}};
      const buildMouth=scene=>entrance.build({THREE,scene,entranceTiles:mouthTiles,mapData:caveMap,surfaceYAt:()=>.2});
      const mouth=await buildMouth(caveScene), otherMouth=await buildMouth(otherCave);
      if(!mouth?.isGroup||mouth.children.length!==2||mouth.children.some(s=>!s.isSprite||s.material.depthWrite||!s.material.depthTest||s.material.blending!==THREE.AdditiveBlending)||mouth.position.x!==5||mouth.position.z!==10)
        throw Error('Cave daylight is not a stationary Lich-heart-style mote centered in the recess');
      const facade=caveScene.getObjectByName('CavernExitFacade');
      if(!facade?.isMesh||facade.rotation.y!==Math.PI||!caveScene.userData.cavernExitLocale.facadeReady)
        throw Error('Interior exit does not reuse inward-facing wilderness cave model');
      const features=window.ZoneDenTotemFeatures;
      const denLocale=await features.loadAnimalDenEntranceLocale();
      const den=denLocale.objects.find(o=>o.key==='cave_small');
      const box=facade.geometry.boundingBox;
      const density=window.WildernessMapGenerator.generationTileScale;
      const expected=features.denFacadeScale(den.w*density,den.h*density,Math.max(box.max.x-box.min.x,box.max.z-box.min.z),den.visual);
      if(facade.scale.toArray().some((v,i)=>Math.abs(v-expected[i])>1e-8))throw Error('Exit GLB is not standard den size');
      if(await buildMouth(caveScene)!==mouth)throw Error('Cave mouth idempotence failed');
      if(daylight.getActiveSources(caveScene).length!==1||daylight.getActiveSources(otherCave)[0]?.mesh!==otherMouth)
        throw Error('Cave daylight leaked into another scene');
      daylight.updatePaneTint({r:255,g:180,b:100,a:0},caveScene);
      const dayColors=mouth.children.map(s=>s.material.color.clone());
      daylight.updatePaneTint({r:40,g:60,b:120,a:.8},caveScene);
      if(dayColors.some(c=>c.r<=c.b)||mouth.children.some(s=>s.material.color.b<=s.material.color.r))
        throw Error('Cave aperture does not follow outdoor tint');
      JSON.stringify(caveScene.userData); // Scene metadata remains serializable; Three mesh references belong to the weak registry.
      mouth.visible=false;
      if(daylight.getActiveSources(caveScene).length)throw Error('Hidden cave mouth still emits light');
      mouth.visible=true;
      const spriteMaterials=mouth.children.map(s=>s.material),spriteGeometries=mouth.children.map(s=>s.geometry);
      let disposedMaterials=0,disposedGeometries=0;
      spriteMaterials.forEach(m=>m.addEventListener('dispose',()=>disposedMaterials++));
      spriteGeometries.forEach(g=>g.addEventListener('dispose',()=>disposedGeometries++));
      if(spriteGeometries.some(g=>otherMouth.children.some(s=>s.geometry===g)))throw Error('Cave sprites share disposable geometry across scenes');
      caveScene.remove(mouth);
      if(disposedMaterials!==2||disposedGeometries!==2)throw Error('Detached mote did not release scene-owned GPU resources');
      if(daylight.getActiveSources(caveScene).length||daylight.getCavernEntrance(caveScene))throw Error('Removed cave mouth still emits light');
      const rebuiltMouth=await buildMouth(caveScene);
      if(rebuiltMouth===mouth||daylight.getActiveSources(caveScene)[0]?.mesh!==rebuiltMouth)throw Error('Cave mouth failed to rebuild after removal');
      for(const mote of [otherMouth,rebuiltMouth])mote.parent?.remove(mote);
      // Measure the actual authored cup/altar geometry against the real carved room.
      const colorLocale=await window.CavernGenerator.loadLocaleCavernDefinition('map_i_color_pools');
      const colorMap=window.CavernGenerator.synthesizeLocaleCavernMapData(colorLocale);
      if(colorMap.furniture.length!==4)throw Error('Color Pools missing fixtures');
      for(const fixture of colorMap.furniture){
        const object=colorLocale.objects.find(o=>o.id===fixture.id);
        const recipe=await window.AuthoredFurniture.load(object.key);
        if(!recipe)throw Error('Missing authored fixture '+object.key);
        const model=window.AuthoredFurniture.buildGroup(recipe,0x808080);
        model.position.set(fixture.col+object.w/2,colorMap.floorSurfaceByTile[fixture.col+','+fixture.row],fixture.row+object.h/2);
        const report=window.InteriorSceneBuilder.seatCavernFurniture(THREE,model,fixture,colorMap);
        const actualBottom=new THREE.Box3().setFromObject(model).min.y;
        if(!report||Math.abs(actualBottom-report.bottomY)>1e-6||actualBottom>report.floorMinY||report.floorMaxY-actualBottom>.025)
          throw Error('Color Pools fixture floating or buried: '+fixture.id);
        model.traverse(node=>node.geometry?.dispose?.());
      }
      const group=new THREE.Group(); // Detached 3D test scene never interferes with the saved player's world.
      const caveShell=new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshBasicMaterial({color:0x514c44}));
      caveShell.userData.interiorCavernMaterialParity='farm-cliffs'; // Model the already-built native shell as the authoritative wall texture.
      group.add(caveShell);
      const area='puzzle_cave_browser_test';
      const room={x:3,z:5,w:9,d:9};
      const gateX=room.x+room.w/2,gateZ=room.z+room.d-2.8; // The center opening connects the chamber to an actual walkable treasure alcove.
      const collision=window.AreaFootprintBlockers;
      const countBefore=collision.providerIds().length; // Ensure the test frees only its own colliders, not cached game systems.
      const state={phase:'fire',solved:0,lit:0};
      const hot=new Set(); // Sconce contact is driven by actual authored coordinates, not a hard-coded gate location.
      let fire=null,music=null,simple=null; // Each real authored cave challenge is disposed independently after its collision test.
      const waitFor=async(check,label)=>{
        for(let count=0;count<120;count++){ // Asset/font availability remains bounded on mobile CI.
          if(check())return;
          await new Promise(resolve=>setTimeout(resolve,50));
        }
        throw Error('Timed out waiting for '+label);
      };
      const roofHeight=12; // Test a cave whose carved puzzle ceiling rises above the old nine-tile permanent wall.
      const assertTallSideWalls=(challenge,label)=>{
        const wall=challenge.rockSurround; // The actual fused rock shoulder geometry (not merely the collision proxy).
        if(!wall?.geometry?.getAttribute?.('position'))throw Error(label+' has no sculpted gate side walls');
        wall.geometry.computeBoundingBox();
        if(wall.userData?.caveSeparatorHeight<roofHeight||wall.geometry.boundingBox?.max?.y<roofHeight-.5)
          throw Error(label+' rock shoulders stop below the raised cavern roof');
        if(!collision.blocksBox(area,room.x+.65,gateZ,.18,roofHeight-1.5)
          ||!collision.blocksBox(area,room.x+room.w-.65,gateZ,.18,roofHeight-1.5))
          throw Error(label+' left/right stone flank collision stops below the raised roof');
        if(collision.blocksBox(area,gateX,gateZ,.18,roofHeight-1.5))
          throw Error(label+' elevated central passage is blocked by the permanent stone shoulders');
      };
      const assertAuthoredGate=async(challenge,kind)=>{
        await waitFor(()=>challenge.authoredGate || challenge.disposed,kind+' authored cliffGate model');
        if(!challenge.authoredGate)throw Error(kind+' authored gate was disposed before it loaded');
        if(challenge.authoredGate.userData?.meshById?.has?.('cliff_gate_darkness'))
          throw Error(kind+' authored gate still contains black backing geometry');
        if(challenge.door.visible)throw Error(kind+' authored gate did not replace the placeholder slab');
      };
      try{
        fire=window.RuinLayerChallenges.compose({
          THREE,parent:group,room,id:'browser-fire-test',kind:'fireSconces',area,y:0,authoredCliffDoor:true,caveRoofHeight:roofHeight,
          isActive:()=>state.phase==='fire',onSolved:()=>state.solved++,
          groundFire:{intersects:(map,x,z)=>map===area&&hot.has(x+','+z)},
          onSconceLit:()=>state.lit++,getPlayerY:()=>0,getPlayerPosition:()=>({x:0,z:0}),
        });
        if(!collision.blocksBox(area,gateX,gateZ,.18))throw Error('Closed fire slab is not physically collidable');
        if(collision.blocksBox('other-map',gateX,gateZ,.18))throw Error('Interior slab leaked into another area');
        if(!collision.blocksBox(area,room.x+.65,gateZ,.18)||!collision.blocksBox(area,room.x+room.w-.65,gateZ,.18))
          throw Error('Rock flanks do not seal the full cave room width');
        for(const sconce of fire.sconces){hot.add(sconce.x+','+sconce.z);fire.tick(.016);hot.clear();}
        if(!fire.solved||state.solved!==1||state.lit!==2)throw Error('Two real sconces did not unlock the stone door');
        fire.animate(1);
        if(collision.blocksBox(area,gateX,gateZ,.18))throw Error('Raised fire gate still blocks player');
        if(!collision.blocksBox(area,room.x+.65,gateZ,.18))throw Error('Player can bypass opened door through unbreakable rock');
        if(!fire.rockSurround?.geometry?.getAttribute?.('position'))throw Error('Sculpted permanent cave wall is missing from the real Three scene');
        if(fire.rockSurround.material!==caveShell.material||!fire.rockSurround.userData.caveSharedWallMaterial)
          throw Error('Carved rock wall did not inherit the exact surrounding cave-shell material');
        if(fire.rockSurround.userData.naturalSurfaceUvOwner==='legacy-continuous-rock-uv')
          throw Error('Cave wall was mislabeled as a legacy ore texture, overriding natural surface metadata');
        if(fire.backdrop!==null)throw Error('Fire gate should not construct any fake black passage');
        assertTallSideWalls(fire,'fire gate');
        await assertAuthoredGate(fire,'fire'); // Verify the async authored asset contains no black backing geometry.
        fire.dispose();fire=null;
        if(collision.providerIds().length!==countBefore)throw Error('Fire cave leaked collision provider on disposal');

        // Exercise the real DungeonFire contact owner with authored Three.js stone cups, not direct onBurn callbacks.
        const dungeonFire=window.DungeonFire;
        if(!dungeonFire?.contactMelee||!dungeonFire?.contactProjectile||!dungeonFire?.hasTarget)
          throw Error('Shared lit-torch contact runtime is unavailable in the running game');
        state.phase='torch-fire';
        let torchLit=0,torchSolved=0; // Independent fire-mechanism outcome verifies melee and thrown contact without changing the older ground-fire counts.
        fire=window.RuinLayerChallenges.compose({
          THREE,parent:group,room,id:'browser-torch-fire-test',kind:'fireSconces',area,y:0,authoredCliffDoor:true,
          isActive:()=>state.phase==='torch-fire',onSolved:()=>torchSolved++,
          groundFire:{intersects:()=>false},onSconceLit:()=>torchLit++,
          getPlayerY:()=>0,getPlayerPosition:()=>({x:0,z:0}),
        });
        fire.tick(.016); // One game tick registers both real stone vessels with DungeonFire.
        const [first,second]=fire.sconces;
        const idFor=index=>'puzzle-cave-fire-'+area+'-browser-torch-fire-test-'+index;
        if(!dungeonFire.hasTarget(idFor(0))||!dungeonFire.hasTarget(idFor(1)))
          throw Error('Live cave sconces were not registered as fire-contact targets');
        const struck=dungeonFire.contactMelee(object=>object===first.bracket
          ?new THREE.Vector3(first.x,1.2,first.z):null);
        if(!struck||torchLit!==1||torchSolved!==0||!first.lit)
          throw Error('A lit swung torch did not ignite exactly one sconce through melee fire contact');
        const sweepFrom=new THREE.Vector3(second.x,1.1,second.z-2);
        const sweepTo=new THREE.Vector3(second.x,1.1,second.z+.2);
        const thrown={team:'player',dungeonFire:true}; // DungeonFire accepts the same flame-bearing projectile fields produced by RangedWeapons.
        dungeonFire.contactProjectile(thrown,sweepFrom,sweepTo,.15,.05);
        if(second.lit)throw Error('Thrown torch flame ignited a sconce behind a clipped cover sweep');
        if(!dungeonFire.contactProjectile(thrown,sweepFrom,sweepTo,1,.05)
          ||!second.lit||torchLit!==2||torchSolved!==1||!fire.solved)
          throw Error('Lit thrown torch failed to ignite the second sconce and unlock the cave');
        fire.dispose();fire=null;
        if(dungeonFire.hasTarget(idFor(0))||dungeonFire.hasTarget(idFor(1)))
          throw Error('Detached puzzle cave left orphaned shared torch contact targets');
        if(collision.providerIds().length!==countBefore)
          throw Error('Thrown-torch cave leaked movement collision providers');

        // Real projectile bounds must follow lowered cups, not remain at the old floating height.
        state.phase='ground-torch-fire';
        fire=window.RuinLayerChallenges.compose({
          THREE,parent:group,room,id:'browser-ground-torch-fire',kind:'fireSconces',area,y:0,
          authoredCliffDoor:true,sconceCount:4,sampleCaveFloorY:x=>x<gateX ? .24 : -.11,
          isActive:()=>state.phase==='ground-torch-fire',onSolved:()=>{},
          groundFire:{intersects:()=>false},getPlayerY:()=>0,getPlayerPosition:()=>({x:0,z:0}),
        });
        fire.tick(.016);
        for(const sconce of fire.sconces.slice(2)){
          const height=sconce.bracket.position.y; // Projectile crosses the actual ground cup, not the mounted cup height.
          const towardCenter=sconce.x<gateX?1:-1;
          const start=new THREE.Vector3(sconce.x+towardCenter,height,sconce.z);
          const end=new THREE.Vector3(sconce.x,height,sconce.z);
          const aboveStart=start.clone(),aboveEnd=end.clone();
          aboveStart.y=aboveEnd.y=2.5;
          if(dungeonFire.contactProjectile(thrown,aboveStart,aboveEnd,1,.05)||sconce.lit)
            throw Error('Projectile high above a grounded cup incorrectly ignited it');
          if(!dungeonFire.contactProjectile(thrown,start,end,1,.05)||!sconce.lit||!sconce.flame.visible)
            throw Error('Real low projectile did not ignite grounded cup '+sconce.index);
        }
        if(fire.solved||fire.sconces.slice(0,2).some(s=>s.lit))
          throw Error('Ground cup ignition incorrectly solved the gate or lit mounted cups');
        fire.dispose();fire=null;
        for(let index=0;index<4;index++)
          if(dungeonFire.hasTarget('puzzle-cave-fire-'+area+'-browser-ground-torch-fire-'+index))
            throw Error('Grounded cup left an orphaned fire target');
        if(collision.providerIds().length!==countBefore)
          throw Error('Grounded cup test leaked collision providers');

        state.phase='simple';
        const stepper={x:room.x,z:room.z}; // Live player position is moved onto the fallback plate only after checking the closed gate.
        simple=window.RuinLayerChallenges.compose({
          THREE,parent:group,room,id:'browser-simple-plate-test',kind:'cavePressurePlate',area,y:0,authoredCliffDoor:true,caveRoofHeight:roofHeight,
          isActive:()=>state.phase==='simple',onSolved:()=>state.solved++,
          getPlayerY:()=>0,getPlayerPosition:()=>stepper,
        });
        if(!collision.blocksBox(area,gateX,gateZ,.18))throw Error('Closed fallback pressure-plate gate is not collidable');
        simple.tick(.016);
        if(simple.solved)throw Error('The fallback plate opened without a player standing on it');
        stepper.x=room.x+room.w/2;stepper.z=room.z+room.d/2-1.6;
        const surfaces=window.DynamicSurfaces;
        const plateAt=(x,z,testArea=area)=>surfaces.samplePressurePlate(testArea,x,z,0,.25);
        const initialSupport=plateAt(stepper.x,stepper.z);
        if(!simple.plate.userData.walkableElevation||Math.abs((initialSupport?.y??0)-.155)>1e-5)
          throw Error('Pressure plate support must match the stone top, excluding the engraved decal');
        if(plateAt(stepper.x+.4,stepper.z+.4)||plateAt(stepper.x,stepper.z,'other-map'))
          throw Error('Circular plate support leaked outside the slab or cave');
        simple.plate.position.y-=.04;
        if(Math.abs((plateAt(stepper.x,stepper.z)?.y??0)-.115)>1e-5)
          throw Error('Plate support did not follow a depressed slab');
        simple.plate.position.y+=.04;
        simple.tick(.016);
        if(!simple.solved||state.solved!==2)throw Error('A single plate step did not latch the indoor cave gate open');
        simple.animate(1);
        if(collision.blocksBox(area,gateX,gateZ,.18))throw Error('Solved fallback plate still blocks the treasure alcove');
        if(!collision.blocksBox(area,room.x+.65,gateZ,.18))throw Error('Fallback bypasses the permanent cave wall');
        assertTallSideWalls(simple,'pressure-plate gate');
        await assertAuthoredGate(simple,'pressure plate');
        if(!plateAt(stepper.x,stepper.z))throw Error('A solved plate stopped supporting the player');
        simple.dispose();simple=null;
        if(plateAt(stepper.x,stepper.z))throw Error('Cave teardown left an invisible pressure plate');
        if(collision.providerIds().length!==countBefore)throw Error('Fallback cave leaked collision providers');

        state.phase='music';
        let opened=0,closed=0,player={x:room.x+room.w/2,z:room.z+room.d/2-1.6};
        let scoreClockMs=performance.now(); // The browser smoke advances an authored score without waiting through its full real-time duration.
        music=window.RuinLayerChallenges.compose({
          THREE,parent:group,room,id:'browser-music-test',kind:'timedMelody',area,y:0,authoredCliffDoor:true,caveRoofHeight:roofHeight,
          isActive:()=>state.phase==='music',onSolved:()=>state.solved++,
          music:{beginPlayerSession:()=>{opened++;return true;},close:()=>{closed++;}},
          puzzleCaveMelody:window.PuzzleCaveMelody,songOptions:{difficulty:5},
          getPlayerY:()=>0,getPlayerPosition:()=>player,
          clockMs:()=>scoreClockMs, // Keeps the real score/judge on the same deterministic monotonic clock during manual tick(dt) tests.
        });
        if(music.song.bpm>88||music.song.bpm<60||music.song.measures!==4||music.song.notes.some(note=>note.lengthTicks<2))throw Error('Generated score violates slower eighth-note/four-measure constraints');
        const songBpm=music.song.bpm; // Preserved after teardown for the mobile Chromium smoke result.
        if(!collision.blocksBox(area,gateX,gateZ,.18))throw Error('Closed melody slab is not collidable');
        music.tick(0);
        if(opened!==0||closed!==0)throw Error('Stepping on a song plate must never open or close the player instrument');
        if(music.backdrop!==null)throw Error('Melody gate should not construct any fake black passage');
        if(music.plate.userData.puzzleCavePlateTexture!=='carved_smooth.png'||
          music.plate.userData.puzzleCaveTankanText!=="Hao'uun")
          throw Error('Melody plate is missing authored carved_smooth material or Tankan hao\'uun inscription');
        await waitFor(()=>music.plate.userData.puzzleCaveTankanReady||music.plate.userData.puzzleCaveTankanError,
          'Tankan glyph canvas and actual furniture font');
        if(music.plate.userData.puzzleCaveTankanError)
          throw Error('Real Tankan lettering failed: '+music.plate.userData.puzzleCaveTankanError);
        const label=music.plate.children.find(child=>child.name==='puzzle-cave-tankan-hao-uun');
        const canvas=label?.material?.map?.image;
        if(!label?.visible||!canvas?.getContext)
          throw Error('The Tankan inscription exists only as metadata; no rendered lettering is visible');
        const up=new THREE.Vector3(0,0,1).applyQuaternion(label.quaternion); // The top-facing decal must point up, not through the plate.
        const readTop=new THREE.Vector3(0,1,0).applyQuaternion(label.quaternion); // Canvas top must aim toward the locked doorway.
        if(up.y<.99||readTop.z<.99)
          throw Error('Tankan plate lettering is upside down from the cave approach or faces through the floor');
        const pixels=canvas.getContext('2d',{willReadFrequently:true}).getImageData(0,0,canvas.width,canvas.height).data;
        let visiblePixels=0;
        for(let i=3;i<pixels.length;i+=4)if(pixels[i]>0)visiblePixels++;
        if(!visiblePixels)throw Error('The Tankan font loaded but the inscription canvas is blank');
        await waitFor(()=>music.plate.material?.map?.image?.width>0,
          'carved_smooth.png plate texture');
        if(music.plate.material.map.userData?.furnitureTexture!=='carved_smooth.png')
          throw Error('Plate does not use the furniture material texture pipeline');
        if(music.glyphs.length!==music.song.notes.length||
          !(music.inscription?.group.visible||music.scorePanel?.visible))
          throw Error('The full glowing Scratchbone clue did not appear on the fixed wall while standing on the plate');
        const scoreDiagnostics=music.inscription?.diagnostics(); // The cave gate scores two freestanding pillars, each with one upright note column.
        if(scoreDiagnostics?.kind!=='pillarPair'||scoreDiagnostics.columns.length!==2||!scoreDiagnostics.columns.every(column=>column?.vertical))
          throw Error('The production melody decal system failed to mount the score on an upright stone face');
        for(const post of scoreDiagnostics.posts)
          if(post.x<room.x+.5||post.x>room.x+room.w-.5)
            throw Error('A score pillar sits outside the cave room and may clip out of the rock');
        let elapsed=0;
        for(let index=0;index<music.song.notes.length;index++){
          const note=music.song.notes[index],target=(note.startTick+.10)*music.song.secondsPerTick;
          while(elapsed<target-1e-8){const dt=Math.min(.04,target-elapsed);scoreClockMs+=dt*1000;music.tick(dt);elapsed+=dt;}
          if(music.session.activeIndex()!==index)throw Error('Glyph beat/tick diverged from the authored melody');
          window.dispatchEvent(new CustomEvent('hobunji-kurraya-puzzle-note',{
            detail:{area,noteIndex:note.index}
          }));
        }
        if(!music.solved||state.solved!==3)throw Error('Written melody did not unlock the real stone door');
        music.animate(1);
        if(collision.blocksBox(area,gateX,gateZ,.18))throw Error('Raised melody slab still blocks player');
        if(!collision.blocksBox(area,room.x+room.w-.65,gateZ,.18))throw Error('Right rock flank bypasses melody puzzle');
        assertTallSideWalls(music,'melody gate');
        await assertAuthoredGate(music,'melody'); // The actual loaded gate must still have no black plane after the solve.
        music.dispose();music=null;
        group.remove(caveShell);caveShell.geometry.dispose();caveShell.material.dispose();
        if(collision.providerIds().length!==countBefore||group.children.length!==0)
          throw Error('Composed cave mechanisms leaked scene geometry or collision providers');
        // Exercise the actual cave-site scene constructor: the direct challenge tests
        // above do not enter buildPuzzleCaveChallenge, where fireAvailable used to throw.
        const caveSystem=window.CaveSiteSystem;
        const legacyId='map_i_den_browser_legacy_music'; // Isolated test map, never a player's cave.
        const caveSignature=Array.from({length:64},(_,i)=>'browser-legacy-cave-'+i)
          .find(value=>caveSystem.__test.hashSeed(value+':outdoor-song')%2===0);
        if(!caveSignature)throw Error('Could not prepare a deterministic exterior-music legacy fixture');
        const legacyProfile={
          mapId:legacyId,signature:caveSignature,source:'independent_cliff',
          zoneId:'map_test_wilds',denId:'browser-legacy',contents:'puzzle_cave',inhabitant:'none',
        }; // The same real profile shape used for save identity and exterior melody selection.
        const legacyPlan={profile:legacyProfile,puzzleCave:{
          id:'puzzle-cave:'+legacyId,col:room.x+4,row:room.z+4,
          kind:'fireSconces',difficulty:5,sconceCount:4,
        },puzzleTreasure:null,mushrooms:[]}; // Modern regenerated interior, even when the saved original was music.
        const legacyFloorSamples={}; // Every potential slot has an explicit carved-floor elevation, not only the old prescribed cup tiles.
        for(let row=room.z;row<room.z+room.d;row++)for(let col=room.x;col<room.x+room.w;col++)legacyFloorSamples[`${col},${row}`]=col<room.x+room.w/2?.24:-.11;
        const legacyMap={id:legacyId,mesh:{vaultCeiling:{topY:roofHeight}},floorSurfaceByTile:legacyFloorSamples,
          caveTraps:[],caveMushrooms:[],caveProps:[{id:'puzzle-cave-boundary-exit',key:'cliffGate',
            col:room.x+1,row:room.z+4,rotY:90,offsetX:-.69,scaleX:.65,scaleY:1.5,alwaysOpen:true,
            puzzleExitWall:{col:room.x+1,row:room.z+4,side:'west',dx:-1,dz:0}}]}; // Exercise the actual boundary gate builder with nonzero ground height.
        const legacyScene=new THREE.Group(); // Separate from the direct mechanism test's now-disposed scene.
        const registry=caveSystem.__test;
        registry.ensureStateLoaded();
        registry.sitesByMapId.set(legacyId,legacyProfile);
        registry.plansByMapId.set(legacyId,legacyPlan);
        registry.runtimeStateBySignature.set(caveSignature,{
          discovered:true,outdoorPuzzleSolved:true,puzzleSolved:true,
          puzzleRewardTier:2,puzzleRewardClaimed:false,
        }); // A prior solve must reopen the physical slab without consuming the reward.
        try{
          await caveSystem.buildInteriorProps(legacyId,legacyMap,legacyScene);
          const boundaryExit=legacyScene.getObjectByName('puzzle-cave-boundary-exit');
          const exitRock=boundaryExit?.userData?.puzzleExitRock;
          const exitModel=boundaryExit?.children.find(child=>child!==exitRock);
          const exitSlab=exitModel?.userData?.meshById?.get('cliff_gate_slab');
          if(!exitRock?.geometry?.getAttribute('position')||!exitSlab||exitSlab.scale.z>.002)throw Error('Boundary gate must use real permanent rock and fully open authored slab');
          if(Math.abs(exitModel.position.y-.24)>1e-6)throw Error('Boundary stone gate is not grounded on its real floor');
          const ray=new THREE.Raycaster(new THREE.Vector3(room.x+1.5,.24+.8,room.z+4.5),new THREE.Vector3(-1,0,0));
          legacyScene.updateMatrixWorld(true);
          if(ray.intersectObject(exitRock).length)throw Error('Boundary gate rock blocks the carved opening');
          const fireInterior=registry.puzzleChallengesByMapId.get(legacyId)?.challenge;
          if(fireInterior?.kind!=='fireSconces'||!fireInterior.solved||fireInterior.doorRise!==1)
            throw Error('Real cave-site builder failed to restore a solved exterior-music cave with fire interior');
          if(fireInterior.sconces.length!==4)throw Error('Real cave builder did not create all four fire cups');
          for(const sconce of fireInterior.sconces){
            const bounds=new THREE.Box3().setFromObject(sconce.bracket); // Actual rendered geometry, not a mocked cylinder center.
            const mounted=sconce.mounted===true;
            const expected=mounted?1.04:legacyFloorSamples[`${Math.floor(sconce.x)},${Math.floor(sconce.z)}`];
            if(!Number.isFinite(expected)||Math.abs(bounds.min.y-expected)>1e-6)throw Error('Cave cup bottom does not match its intended support: '+sconce.index);
            if(!mounted&&(Math.floor(bounds.min.x)!==Math.floor(bounds.max.x)||Math.floor(bounds.min.z)!==Math.floor(bounds.max.z)))
              throw Error('Ground cup base straddles adjacent floor elevations');
            if(Math.abs(sconce.flame.position.y-bounds.max.y-.06)>1e-6||!sconce.flame.visible)
              throw Error('Restored flame is not aligned with the grounded or mounted cup');
          }
          legacyPlan.puzzleCave.kind='timedMelody'; // Simulate the old interior selection behind the same exterior music gate.
          await caveSystem.buildInteriorProps(legacyId,legacyMap,legacyScene);
          if(boundaryExit.parent||legacyScene.children.filter(child=>child.name==='puzzle-cave-boundary-exit').length!==1)
            throw Error('Boundary stone gate leaked or duplicated on rebuild');
          const adapted=registry.puzzleChallengesByMapId.get(legacyId)?.challenge;
          if(adapted?.kind!=='cavePressurePlate'||!adapted.solved||adapted.doorRise!==1)
            throw Error('Real cave-site builder failed to migrate a saved legacy melody to a solved pressure plate');
          if(!fireInterior.disposed)throw Error('Legacy scene rebuild retained its previous fire challenge');
          if(!adapted.rockSurround?.geometry?.getAttribute?.('position'))
            throw Error('Migrated interior lost the permanent stone gate surround');

          // Enter through the real game loader with a deterministic carved-floor sample.
          const floorY=.28,plateRow=Math.floor(adapted.plate.position.z),plateCol=Math.floor(adapted.plate.position.x),spawnCol=plateCol-1; // Follow the seeded plate rather than the former fixed center.
          const floor=[]; // Clear tiles around the plate, including an adjacent bare tile.
          for(let row=room.z;row<room.z+room.d;row++)
            for(let col=room.x;col<room.x+room.w;col++)floor.push([col,row]);
          const generator=window.CavernGenerator;
          const originalGenerate=generator.generateCavernFloorAsync;
          const originalSynthesize=generator.synthesizeCavernMapData;
          try{
            generator.generateCavernFloorAsync=(id,...args)=>id===legacyId?Promise.resolve(null):originalGenerate(id,...args);
            generator.synthesizeCavernMapData=(id,...args)=>id===legacyId?{
              ...legacyMap,schema:'hobunji_building_interior.v1',wallStyle:'cavern',cols:15,rows:17,floor,exits:[],
              floorSurfaceY:.24,floorSurfaceByTile:{[plateCol+','+plateRow]:floorY},
              mesh:{...legacyMap.mesh,positions:[3,.24,5,3,.24,14,12,.24,5,12,.24,14],indices:[0,1,2,2,1,3]},
            }:originalSynthesize(id,...args);
            const debug=window.__hobunjiFurnitureDebug;
            await debug.loadBuildingScene(legacyId);
            debug.enterBuilding(legacyId,spawnCol,plateRow);
            const live=registry.puzzleChallengesByMapId.get(legacyId)?.challenge;
            const actor=window.ActorRegistry.getLocalPlayer();
            const avatar=window.PlayerBodyTransformComposer.getPlayerMesh();
            if(!live?.plate||live===adapted||!actor||!avatar)throw Error('Live cave or local player did not mount');
            const tileSize=actor.x/(spawnCol+.5); // Use the live game's actor coordinates to derive its grid scale.
            await waitFor(()=>Math.abs(actor.physicalFeetY-.24)<.002,'bare cave floor footing');
            actor.x=live.plate.position.x*tileSize;
            actor.y=live.plate.position.z*tileSize;
            const center=live.plate.position;
            const expectedTop=floorY+.155;
            const support=window.DynamicSurfaces.samplePressurePlate(legacyId,center.x,center.z,floorY,floorY+.25);
            if(!support||Math.abs(support.y-expectedTop)>1e-5)
              throw Error('Live plate support must rise above its sampled cave floor: floor='+floorY+' support='+support?.y);
            await waitFor(()=>Math.abs(actor.physicalFeetY-expectedTop)<.002
              &&Math.abs(avatar.position.y-expectedTop)<.025,'live feet and avatar on the plate');
            actor.x=(spawnCol+.5)*tileSize;
            actor.y=(plateRow+.5)*tileSize;
            await waitFor(()=>Math.abs(actor.physicalFeetY-.24)<.002,'stepping back down onto the bare cave floor');
          }finally{
            generator.generateCavernFloorAsync=originalGenerate;
            generator.synthesizeCavernMapData=originalSynthesize;
          }
        }finally{
          registry.puzzleChallengesByMapId.get(legacyId)?.challenge?.dispose?.();
          registry.puzzleChallengesByMapId.delete(legacyId);
          registry.plansByMapId.delete(legacyId);
          registry.sitesByMapId.delete(legacyId);
          registry.runtimeStateBySignature.delete(caveSignature);
          window.CaveTripwireTraps?.dispose?.(legacyId);
          legacyScene.clear();
        }
        if(collision.providerIds().length!==countBefore)
          throw Error('Real cave-site builder leaked a collider after legacy cave reconstruction');
        return {passed:true,automaticInstrumentSessions:opened,gatesSolved:state.solved,sconces:state.lit,bpm:songBpm,tankanPixels:visiblePixels};
      }finally{
        fire?.dispose?.();simple?.dispose?.();music?.dispose?.();
      }
    });
    assert.equal(result.passed,true);
    assert.equal(result.gatesSolved,3);
    assert.equal(result.sconces,2);
    assert(!errors.some(error=>/climb-system|BARN_TIERS|Cannot read properties of null \(reading 'getHour'\)|puzzle-cave-melody|ruin-layer-challenges/i.test(error)),
      'No startup errors from previously broken climbing, shop stock, music or Puzzle Cave modules: '+errors.slice(-20).join(' | '));
    console.log('PASS real mobile-sized Chromium Puzzle Caves: startup, Three.js music/fire, physical gates and cleanup',JSON.stringify(result));
  }catch(error){
    console.error('Puzzle Cave browser failure:',error);
    console.error('Recent browser errors:',errors.slice(-30).join('\n'));
    throw error;
  }finally{await browser.close();}
}
main().catch(()=>{process.exitCode=1;});
