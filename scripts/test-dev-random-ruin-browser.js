#!/usr/bin/env node
'use strict';

// End-to-end Random Test Ruin smoke. Requires Playwright + Chromium and a local
// server rooted at docs/. Example:
//   python3 -m http.server 8000 --directory docs
//   node scripts/test-dev-random-ruin-browser.js
// Optional diagnostics:
//   HOBUNJI_RUIN_FIXED_SEEDS=0x2468ace0 HOBUNJI_RUIN_AUDIT_SEEDS=0 node ...

const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');
const fs = require('node:fs'); // Serves the exact pinned Three.js dependencies to both gameplay and the embedded generator.
const { chromium } = require('playwright');

const TEST_URL = process.env.HOBUNJI_TEST_URL || 'http://127.0.0.1:8000/index.html?skipIntro=1';
const DEFAULT_FIXED_SEEDS = [0x5eed1234, 0x13579bdf, 0x2468ace0, 0x0badc0de];
function parseFixedSeeds(value) {
  if (!value) return DEFAULT_FIXED_SEEDS;
  const parsed = value.split(',').map(token => Number(token.trim())).filter(Number.isFinite).map(value => value >>> 0);
  if (!parsed.length) throw new Error('HOBUNJI_RUIN_FIXED_SEEDS contained no valid numeric seeds.');
  return parsed;
}
const FIXED_SEEDS = parseFixedSeeds(process.env.HOBUNJI_RUIN_FIXED_SEEDS);
const auditRaw = process.env.HOBUNJI_RUIN_AUDIT_SEEDS;
const AUDIT_SEEDS = auditRaw == null ? 8 : Math.max(0, Number(auditRaw) || 0);

(async () => {
  const browser = await chromium.launch({ headless:true });
  const page = await browser.newPage({ viewport:{ width:800, height:600 } }); // Keep real WebGL draws affordable on software-rendered CI workers.
  const dependencyFiles = { // Explicit URL/file pairs keep CI independent of CDN timing without intercepting game assets.
    'https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js': 'three/build/three.min.js',
    'https://unpkg.com/three@0.128.0/build/three.min.js': 'three/build/three.min.js',
    'https://unpkg.com/three@0.128.0/examples/js/controls/TransformControls.js': 'three/examples/js/controls/TransformControls.js',
    'https://unpkg.com/three@0.128.0/examples/js/controls/OrbitControls.js': 'three/examples/js/controls/OrbitControls.js',
    'https://unpkg.com/three@0.128.0/examples/js/loaders/GLTFLoader.js': 'three/examples/js/loaders/GLTFLoader.js',
    'https://unpkg.com/three@0.128.0/examples/js/exporters/GLTFExporter.js': 'three/examples/js/exporters/GLTFExporter.js',
  };
  for (const [url, file] of Object.entries(dependencyFiles)) await page.route(url, route => route.fulfill({ contentType:'application/javascript', body:fs.readFileSync(require.resolve(file)) }));
  const pageErrors = [];
  const consoleMessages = [];
  const forbiddenEmbeddedRequests = [];

  page.on('pageerror', error => pageErrors.push(String(error)));
  page.on('console', message => {
    consoleMessages.push(`[${message.type()}] ${message.text()}`);
    if (consoleMessages.length > 240) consoleMessages.shift();
  });
  page.on('request', request => {
    const url = request.url();
    let frameUrl = '';
    try { frameUrl = request.frame()?.url?.() || ''; } catch (_) {}
    if (frameUrl.includes('/tools/debris-ifier/') && /(?:api\.github\.com|raw\.githubusercontent\.com)/i.test(url)) {
      forbiddenEmbeddedRequests.push({ url, frameUrl });
    }
  });

  await page.addInitScript(() => {
    // A gameplay interaction test needs an actual player; the onboarding/title-only scene has no live interaction camera.
    window.__hobunjiPlayerProfile = {
      playerId:'ruin-browser-player', characterId:'ruin-browser-character',
      worldId:'ruin-browser-world', worldLabel:'Ruin Browser',
      worldOwnerCharacterId:'ruin-browser-character', isWorldOwner:true,
      nickname:'Ruin Browser', farmhandPermissions:{},
      appearance:{ speciesId:'mao-ao', gender:'male', cosmetics:{} },
      equippedCosmetics:[], appliedDyes:{}, nonGearInventory:{},
      packClothing:[], npcRelationships:{}, questProgress:{}, isNewWorld:false,
    };
    // This fixture represents an established world, so rescue/farm-tour cinematics cannot redirect a generated test ruin.
    localStorage.setItem('hobunjiOpeningStory.v1:ruin-browser-world', 'complete');
    localStorage.setItem('hobunjiOpeningStory.v1:ruin-browser-world:farm-tour', 'complete');
    localStorage.setItem('hobunjiDevMode', '1');
    localStorage.setItem('hobunjiRuinDebugBadge', '1'); // This smoke test asserts the opt-in badge; enable it explicitly.
    localStorage.setItem('hobunjiRuinDebugBadge', '1'); // This browser test asserts the optional on-screen ruin diagnostics.
    localStorage.removeItem('hobunjiDevRandomRuinWallPlanes');
    localStorage.removeItem('hobunji.devRandomRuinDarkness.v1');
    localStorage.removeItem('hobunji.devRandomRuinPuzzleOptions.v2');
  });
  await page.goto(TEST_URL, { waitUntil:'domcontentloaded', timeout:30000 });
  await page.waitForFunction(() =>
    !!window.DevRandomRuin &&
    !!window.DevRandomRuinPrototypeHooks &&
    !!window.DevRandomRuinHitPuzzles &&
    !!window.DevRandomRuinTileOccupancy &&
    !!window.DevRandomRuinWallPlanes &&
    !!window.DevRandomRuinMotionRuntime &&
    !!window.DevRandomRuinSimplePuzzles &&
    !!window.DevRandomRuinRuntimeCoverage,
  null, { timeout:30000 });
  await page.waitForFunction(() => window.__hobunjiGameStarted === true, null, { timeout:120000 });
  await page.waitForFunction(() => window.GridTileAccessors.getCurrentArea() === 'interior', null, { timeout:120000 }); // Login's async farmhouse placement must finish before the test changes maps.
  await page.evaluate(() => window.HobunjiTitleScreen?.start?.());
  await page.waitForFunction(() => !window.HobunjiTitleScreen?.isActive?.(), null, { timeout:15000, polling:100 });
  await page.evaluate(() => {
    const renderer = window.__hobunjiGameRenderer; // Observe the real camera after initialization without replacing THREE.WebGLRenderer.
    const render = renderer.render;
    renderer.render = function(scene, camera) {
      if (scene === window.GridTileAccessors.getActiveScene() && window.GridTileAccessors.getCurrentArea() === 'map_i_dev_random_ruin') window.__ruinBrowserCamera = camera;
      return render.call(this, scene, camera);
    };
    window.__ruinBrowserAimAtPoint = async point => {
      const container = document.getElementById('threeContainer'); // Aim through the ordinary shoulder-camera mouse-look handler.
      const degreesPerPixel = Number(window.SCRATCHBONES_CONFIG?.game?.desktopControls?.cameraRotateDegPerPx) || .15;
      for (let attempt = 0; attempt < 32; attempt++) { // Orbiting around the player converges more slowly than rotating a camera in place for nearby targets.
        const camera = window.__ruinBrowserCamera; // The actual gameplay camera, including collision adjustments made after teleporting.
        if (!camera) throw new Error('Interaction smoke has no gameplay camera');
        camera.updateMatrixWorld(true);
        const local = point.clone().applyMatrix4(camera.matrixWorldInverse); // Angular screen-center error becomes a real mouse-look movement.
        const yaw = THREE.MathUtils.radToDeg(Math.atan2(local.x, -local.z));
        const pitch = THREE.MathUtils.radToDeg(Math.atan2(local.y, Math.hypot(local.x, local.z)));
        if (Math.abs(yaw) < .25 && Math.abs(pitch) < .25) break;
        container.dispatchEvent(new MouseEvent('mousemove', { bubbles:true, shiftKey:true, movementX:yaw/degreesPerPixel, movementY:-pitch/degreesPerPixel }));
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      }
      const camera=window.__ruinBrowserCamera;
      const rect=container.getBoundingClientRect();
      container.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2})); // Normal-camera interactions also need the ordinary desktop cursor on the centered reticle.
      return { target:point.toArray(), camera:camera.position.toArray(), local:point.clone().applyMatrix4(camera.matrixWorldInverse).toArray() };
    };
  });

  // A live cave ruin has TWO doors on F2, unlike the generic four-doors-
  // per-story laboratory used by the original shaft tests. Confirm that the
  // browser's REAL flat movement tiles and height-aware voxel grids agree for
  // every stone tunnel cell and that a player standing there is not snapped out.
  const cavePortals=await page.evaluate(async ()=>{
    const requestedSeed=3687055066; // The reported impassable F2 dungeon seed.
    await window.DevRandomRuin.generate(requestedSeed,{tier:'cave',theme:'tothal'});
    const api=window.DevRandomRuin,state=api.getState(),ctx=api.getRuntimeContext();
    const floor=state?.shaftLayerPlan?.wings?.[1]; // Second story in the actual generated ruin, not a synthetic layout.
    if(!floor||floor.sides.length!==2)throw new Error('F2 cave must have two doors: '+JSON.stringify(state?.shaftLayerPlan));
    const tier=window.RuinLayerPlan.tierOptions('cave'),wall=window.RuinLayerPlan.DEFAULTS.shaftWall;
    const offset=Math.max(1,Math.min(8,Math.floor((tier.shaftSize-1)/2)-Math.floor(tier.shaftSize*.19)-2));
    const radius=Math.floor((tier.shaftSize+wall*2)/2),anchor=state.shaftLayerPlan.anchor;
    const section=api.getShaftCollisionMap(1);
    const open=new Set(section?.open||[]); // The actual F2 3D collision projection, not the flat map alone.
    const failures=[],probe=[]; // Detailed assertion evidence is returned on failure, useful without browser devtools.
    const directions={N:[0,-1],E:[1,0],S:[0,1],W:[-1,0]};
    const sleep=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    for(const side of floor.sides){
      const [dx,dz]=directions[side],x0=anchor.x+dx*radius+(dx?0:offset);
      const z0=anchor.z+dz*radius+(dx?offset:0);
      for(let depth=0;depth<=wall;depth++){
        const x=x0-dx*depth,z=z0-dz*depth,k=x+','+z;
        const flat=ctx.grid[z]?.[x]?.type,covered=ctx.floorSet.has(k),voxel=open.has(k);
        const surface=window.DynamicSurfaces?.sampleSupport?.(x+.5,z+.5,
          {minY:section.y-.1,maxY:section.y+.12,pad:.02}); // Every passage cell must offer real walkable support to normal player physics, not only an open voxel.
        const supported=Number.isFinite(surface?.y)&&Math.abs(surface.y-section.y)<.1;
        // The shared heightless movement blockers use the player's current story, not an arbitrary
        // probe Y. Put the real player on F2 BEFORE sampling each passage cell; otherwise ground-floor
        // masonry looks like an F2 obstruction even though standing at the F2 portals works.
        const stoodHere=api.setPlayerWorldPoint({x:x+.5,z:z+.5,y:section.y},{grounded:true,snapCamera:false});
        await sleep();
        const settledY=api.getPlayerGroundSupportY?.();
        const movement=window.MovementBlockDebug?.reasonsAt?.(x+.5,z+.5,.28,section.y,{
          TILE:window.Combat?.deps?.TILE||64,area:'map_i_dev_random_ruin',
          tileSpeedAt:window.__climbDebug?.tileSpeedAt,
        }); // This probes the SAME tile, footprint, door and dynamic blocker authorities ordinary player movement calls.
        if(!Array.isArray(movement))throw new Error('Live MovementBlockDebug was unavailable for F2 passage validation');
        if(!stoodHere||Math.abs(settledY-section.y)>.08||!covered||flat==='rock'||!voxel||!supported||movement.length)
          failures.push({side,depth,x,z,flat,covered,voxel,supported,stoodHere,settledY,surfaceY:surface?.y??null,movement});
      }
      // The inner and outer tunnel endpoints must also survive the actual
      // player's ruin reconciliation at F2 elevation, not just be clear on maps.
      for(const depth of [wall,0]){
        const x=x0-dx*depth+.5,z=z0-dz*depth+.5;
        const teleported=api.setPlayerWorldPoint({x,z,y:section.y},{grounded:true,snapCamera:false});
        await sleep();
        const player=window.Combat?.deps?.player,scale=window.Combat?.deps?.TILE;
        const collision=api.debugPlayerCollision?.();
        const held=!!player&&!!scale&&Math.hypot(player.x/scale-x,player.y/scale-z)<.08;
        const y=api.getPlayerGroundSupportY?.();
        probe.push({side,depth,teleported,held,y,voxelBlocked:collision?.grid?.blockedHere??null});
        if(!teleported||!held||Math.abs(y-section.y)>.08||collision?.grid?.blockedHere===true)
          failures.push({side,depth,teleported,held,y,voxelBlocked:collision?.grid?.blockedHere??null});
      }
    }
    // These are the real V50 entrance-wall meshes, not decorative lookalikes.
    // At least one rendered entrance wall MUST have a structural, height-aware collision footprint.
    const wallCollision={rendered:0,blocked:0,instanced:0};
    const entranceRoot=api.getRuntimeContext()?.root;
    entranceRoot?.traverse?.(node=>{
      if(!node.isMesh||!node.userData?.ruinInteriorWall||node.visible===false||wallCollision.rendered>=120)return;
      const geometry=node.geometry;if(!geometry)return;
      geometry.computeBoundingBox?.();if(!geometry.boundingBox)return;
      node.updateWorldMatrix?.(true,false);
      const center=geometry.boundingBox.getCenter(new THREE.Vector3());
      if(node.isInstancedMesh){
        if(node.count<1)return;
        const matrix=new THREE.Matrix4();
        node.getMatrixAt(0,matrix);
        center.applyMatrix4(matrix);
        wallCollision.instanced++;
      }
      center.applyMatrix4(node.matrixWorld);
      wallCollision.rendered++;
      const hit=window.DevRandomRuinTileOccupancy?.solidAt?.(center.x,center.z,.03,center.y);
      if(hit?.tag==='v50-structural-wall')wallCollision.blocked++;
    });
    const network=api.getShaftNetworkState(),broods=(network?.hiddenDiscoveries||[]).filter(entry=>entry.babies>0);
    const controls=window.DenNestSystem.externalNestSnapshot().filter(n=>n.areaId==='map_i_dev_random_ruin'); // Actual shared hold registry, not just room metadata.
    const palette=window.SkeeriRuins.dungeonPalette(state.theme,state.seed);
    const broodAudit={count:network?.skeeriBroods,diagnosticCount:api.getState().shaftLayerRuntime?.skeeriBroods,
      controls:controls.length,broods,matched:broods.every(b=>['body','pattern','eyes'].every(k=>b.nestPalette?.[k]===palette[k])),
      supported:broods.every(b=>{const p=b.nestPosition;return p&&Math.abs((window.DynamicSurfaces.sampleSupport(p.x,p.z,{minY:b.floorY-.1,maxY:b.floorY+.1})?.y??Infinity)-b.floorY)<.1;}),
      noActionOverride:controls.every(c=>c.liveBirth&&c.holdSeconds===5&&c.itemKey===window.SkeeriLivestockRegistration.BABY_ITEM)&&!api.getInteractionControls().some(c=>c.kind==='ruinSkeeriNest')};
    return {seed:state.seed,requestedSeed,portals:floor.sides,checked:floor.sides.length*(wall+1),probe,failures,wallCollision,broodAudit};
  });
  assert.deepEqual(cavePortals.failures,[], 'real two-door F2 cave remains physically blocked: '+JSON.stringify(cavePortals));
  assert(cavePortals.wallCollision.rendered>0 && cavePortals.wallCollision.blocked>0,
    'visible V50 entrance masonry must participate in the actual collision-footprint registry: '+JSON.stringify(cavePortals.wallCollision));

  assert(cavePortals.broodAudit.count>=1&&cavePortals.broodAudit.count===cavePortals.broodAudit.controls&&cavePortals.broodAudit.diagnosticCount===cavePortals.broodAudit.count&&cavePortals.broodAudit.matched&&cavePortals.broodAudit.supported&&cavePortals.broodAudit.noActionOverride,'generated cave must have a supported and correctly colored interactive brood: '+JSON.stringify(cavePortals.broodAudit));
  await page.waitForFunction(()=>{const broods=window.DevRandomRuin.getShaftNetworkState()?.hiddenDiscoveries?.filter(b=>b.babies>0)||[];const holds=window.DenNestSystem.externalNestSnapshot();return broods.length>0&&broods.every(b=>b.nestLoaded===b.babiesRemaining&&holds.some(h=>h.id===b.id&&h.ready===b.babiesRemaining));},null,{timeout:60000}); // Confirm actual asynchronous hatchling rigs, not only metadata.
  console.log('[F2 portal probe passed]',JSON.stringify({seed:cavePortals.seed,portals:cavePortals.portals,checked:cavePortals.checked}));

  // Use actual generated blocks, native push controls, live support and shared nest hold registry.
  const broodAccess=await page.evaluate(async()=>{
    const api=window.DevRandomRuin,player=window.Combat?.deps?.player,tile=window.Combat?.deps?.TILE||64;
    const brood=api.getShaftNetworkState()?.hiddenDiscoveries?.find(b=>b.babies>0);
    const controls=api.getInteractionControls();
    const pushes=[0,1].map(i=>controls.find(c=>c.kind==='pushBlock'&&c.object?.userData?.broodStep===true&&c.object.name.endsWith(brood?.id+'-'+i)));
    const nest=()=>window.DenNestSystem.externalNestSnapshot().find(n=>n.id===brood?.id);
    if(!player||!brood||pushes.some(p=>!p)||!nest())return {missing:true,brood,pushes:pushes.map(Boolean),nest:!!nest()};
    const original={x:player.x/tile,z:player.y/tile,y:api.getPlayerGroundSupportY(),angle:player.angle};
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const result={steps:[],ready:nest().ready,expectedReady:brood.babiesRemaining};
    try{
      if(!Array.isArray(brood.broodRoutes)||brood.broodRoutes.length!==2)return {missingRoute:true,brood};
      for(let i=0;i<pushes.length;i++){
        const push=pushes[i],block=push.object,position=()=>block.getWorldPosition(new THREE.Vector3());
        const expected=brood.floorY+[.82,1.64][i],route=brood.broodRoutes[i]; // Actual generated course, including lateral moves.
        let pushCount=0,expectedCount=0,allPushed=true,allFinished=true,allApproaches=true,allDistances=true;
        for(const waypoint of route){
          let before=position();
          const dx=waypoint.x-before.x,dz=waypoint.z-before.z;
          if(Math.abs(dx)>.01&&Math.abs(dz)>.01){allPushed=false;break;}
          const sx=Math.abs(dx)>.01?Math.sign(dx):0,sz=Math.abs(dz)>.01?Math.sign(dz):0;
          const steps=Math.round((Math.abs(dx)+Math.abs(dz))/.5);
          expectedCount+=steps;
          for(let j=0;j<steps;j++){
            before=position();
            const stance={x:before.x-sx*.72,z:before.z-sz*.72,y:brood.floorY};
            api.setPlayerWorldPoint(stance,{grounded:true,snapCamera:false});
            allApproaches&&=Math.hypot(player.x/tile-stance.x,player.y/tile-stance.z)<.06;
            const started=push.onPress()===true;
            allPushed&&=started;
            if(!started)break;
            pushCount++;
            for(let n=0;n<80&&api.isSlidingPushBlock(block);n++)await frame();
            const after=position();
            allFinished&&=!api.isSlidingPushBlock(block);
            allDistances&&=Math.hypot(after.x-before.x-sx*.5,after.z-before.z-sz*.5)<.05;
          }
          if(!allPushed)break;
        }
        const after=position(),goal=route.at(-1),direction=Math.sign(brood.nestPosition.z-after.z);
        if(i===0){
          const bounds=block.userData.broodPushBounds;
          const outward=Math.abs(after.x-bounds.minX)<.01?-1:1; // The assembled short stone lies at the lateral safety margin.
          const stance={x:after.x-outward*.72,z:after.z,y:brood.floorY};
          api.setPlayerWorldPoint(stance,{grounded:true,snapCamera:false});
          result.wallPushDenied=Math.hypot(player.x/tile-stance.x,player.y/tile-stance.z)<.06
            &&push.onPress()===false&&!api.isSlidingPushBlock(block)&&Math.abs(position().x-after.x)<.01;
        }
        api.setPlayerWorldPoint({x:after.x,z:after.z-direction*.72,y:brood.floorY},{grounded:true,snapCamera:false});
        const belowDenied=!nest().available;
        player.angle=Math.atan2(direction,0);
        const ledge=window.ClimbSystem.getWorldClimbTarget?.()?.ledge;
        const noClimb=!ledge||Math.abs(ledge.topY-expected)>.08;
        const support=window.DynamicSurfaces.sampleSupport(after.x,after.z,{minY:expected-.04,maxY:expected+.04});
        api.setPlayerWorldPoint({x:after.x,z:after.z,y:expected},{grounded:true,snapCamera:false});
        await frame();await frame();
        result.steps.push({registered:brood.broodBlocks[i]?.registered,belowDenied,pushCount,expectedCount,allPushed,allFinished,allApproaches,allDistances,
          goalReached:Math.hypot(after.x-goal.x,after.z-goal.z)<.05,noClimb,surfaceNoClimb:support?.record?.noClimb===true,
          blockSupport:api.getPlayerGroundSupportY(),expected,blockDenied:!nest().available});
      }
      api.setPlayerWorldPoint(brood.nestPosition,{grounded:true,snapCamera:false});
      await frame();await frame();
      result.shelfSupport=api.getPlayerGroundSupportY();
      result.shelfAvailable=nest().available;
      result.expectedShelf=brood.floorY+2.2;
      return result;
    }finally{
      api.setPlayerWorldPoint(original,{grounded:true,snapCamera:false});
      player.angle=original.angle;
    }
  });
  assert(broodAccess.wallPushDenied&&broodAccess.steps?.length===2&&broodAccess.ready===broodAccess.expectedReady&&broodAccess.steps.every(s=>
    s.registered&&s.belowDenied&&s.allPushed&&s.allFinished&&s.allApproaches&&s.allDistances&&s.goalReached&&s.pushCount===s.expectedCount&&s.noClimb&&s.surfaceNoClimb
    &&Math.abs(s.blockSupport-s.expected)<.08&&s.blockDenied)
    &&Math.abs(broodAccess.shelfSupport-broodAccess.expectedShelf)<.08&&broodAccess.shelfAvailable,
    'both real brood blocks complete every generated push, reject mantle, support feet and enforce grounded nest access: '+JSON.stringify(broodAccess));
  console.log('[Skeeri brood access passed]',JSON.stringify(broodAccess));


  // Reproduce the original F2 balcony failure through the ACTUAL game updateMovement loop:
  // PlayerJump preserves vertical physics, then native game.js must still consume the dodge dash/timer.
  const airborneDodge=await page.evaluate(async()=>{
    const api=window.DevRandomRuin,player=window.Combat?.deps?.player,tile=window.Combat?.deps?.TILE||64;
    const jump=window.PlayerJump,info=api.getState()?.shaftLayerPlan?.wings?.[1];
    const directions={N:[0,-1],E:[1,0],S:[0,1],W:[-1,0]};
    const [dx,dz]=directions[info?.sides?.at(-1)]||[0,1];
    const start={x:player.x/tile,z:player.y/tile,y:api.getPlayerGroundSupportY?.()};
    const flight=jump.beginFlight({x:start.x,z:start.z,y:start.y+.3,vy:0,vx:0,vz:0},
      {source:'F2 real midair dodge regression',deliberate:false});
    if(!flight)return {started:false};
    player.dodging=true;player.dodgeT=.22;
    player.dodgeDirX=-dx;player.dodgeDirY=-dz; // Dash inward through the already audited, open shaft portal.
    for(let i=0;i<6;i++)await new Promise(resolve=>requestAnimationFrame(resolve));
    const report={started:true,nativeTimerAdvanced:player.dodgeT<.22,
      remaining:player.dodgeT,horizontalTravel:Math.hypot(player.x/tile-start.x,player.y/tile-start.z),
      feetY:player.physicalFeetY,upperY:start.y,retainedFlight:player._freeJump===flight};
    player.dodging=false;player.dodgeT=0;
    jump.reset?.(player,'F2 dodge test finished');
    api.setPlayerWorldPoint(start,{grounded:true,snapCamera:false});
    return report;
  });
  assert(airborneDodge.started&&airborneDodge.nativeTimerAdvanced
    &&airborneDodge.horizontalTravel>.015&&airborneDodge.retainedFlight
    &&airborneDodge.feetY>=airborneDodge.upperY-.1,
    'F2 midair dodge must move at native dash speed, advance its timer and preserve upper-floor height: '+JSON.stringify(airborneDodge));
  console.log('[F2 midair dodge passed]',JSON.stringify(airborneDodge));

  const puzzlePanel = await page.evaluate(() => {
    const details = document.getElementById('devRandomRuinPuzzleOptions');
    return {
      present:!!details,
      open:!!details?.open,
      checkboxCount:details?.querySelectorAll?.('[data-ruin-puzzle-option]')?.length || 0,
      maxPresent:!!details?.querySelector?.('#devRandomRuinMaxPuzzlesPerRoom'),
      darknessEnabled:document.getElementById('devRandomRuinDarknessEnabled')?.checked ?? null,
      darknessSeverity:Number(document.getElementById('devRandomRuinDarknessSeverity')?.value),
    };
  });
  assert.equal(puzzlePanel.present, true, JSON.stringify(puzzlePanel));
  assert.equal(puzzlePanel.open, false, JSON.stringify(puzzlePanel));
  assert.equal(puzzlePanel.checkboxCount, 6, JSON.stringify(puzzlePanel)); // The disliked projectile hallway traps are no longer configurable.
  assert.equal(puzzlePanel.maxPresent, true, JSON.stringify(puzzlePanel));
  assert.equal(puzzlePanel.darknessEnabled, false, JSON.stringify(puzzlePanel));
  assert.equal(puzzlePanel.darknessSeverity, 100, JSON.stringify(puzzlePanel));

  // Exercise the stripped-down generator before the normal smoke seeds:
  // only the proven projectile glyph family, with every parent-runtime simple
  // family disabled. Old V50 mechanism families must remain hard-off.
  const projectileOnlySettings = await page.evaluate(() => {
    const details = document.getElementById('devRandomRuinPuzzleOptions');
    for (const checkbox of details.querySelectorAll('[data-ruin-puzzle-option]')) {
      checkbox.checked = checkbox.dataset.ruinPuzzleOption === 'glyphObelisk';
      checkbox.dispatchEvent(new Event('change', { bubbles:true }));
    }
    const maxInput = details.querySelector('#devRandomRuinMaxPuzzlesPerRoom');
    maxInput.value = '1';
    maxInput.dispatchEvent(new Event('input', { bubbles:true }));
    return window.DevRandomRuin.getPuzzleGenerationOptions();
  });
  assert.deepEqual(projectileOnlySettings, {
    pressurePlate:false,brazier:false,glyphObelisk:true,stackedObelisk:false,linkedCubePillars:false,nestedRoom:false,
    safePath:false,ropeSwing:false,ropeChain:false,hallwayTraps:false,lavaBasin:false,sanctum:false,maxPerRoom:1,
  }, JSON.stringify(projectileOnlySettings));
  const constrainedSeed = 0x51a7cafe;
  const constrainedEntry = await page.evaluate(async seed => { // Observe scene entry in the same task that finishes the awaited transition, before shader warmup.
    const ok = await window.DevRandomRuin.generate(seed);
    return { ok, area:window.GridTileAccessors.getCurrentArea() };
  }, constrainedSeed);
  assert.equal(constrainedEntry.ok, true);
  assert.equal(constrainedEntry.area, 'map_i_dev_random_ruin');
  const constrained = await page.evaluate(() => {
    const state = window.DevRandomRuin.getState();
    const scene = window.GridTileAccessors.getActiveScene();
    const activatorTypes = new Set();
    let bypassed = 0;
    const baseV50=scene?.children?.find?.(object => /^dev_v50_ruin_/.test(object?.name||'')); // These Settings belong only to floor zero; native upper stories author their own puzzle families.
    baseV50?.traverse?.(object => {
      if (object.userData?.activatorType) activatorTypes.add(object.userData.activatorType);
      if (object.userData?.runtimePuzzleBypass) bypassed++;
    });
    return {
      theme:state?.theme || null,
      puzzleOptions:state?.puzzleOptions || null,
      counts:Object.values(state?.puzzleGeneration?.countsByRoom || {}).map(Number),
      activatorTypes:[...activatorTypes].sort(),
      bypassed,
      solvability:state?.solvability || null,
      generationAttempt:state?.generationAttempt || 0,
      badge:document.getElementById('devRandomRuinBadge')?.textContent || '',
      darkness:window.DevRandomRuin.getDarknessSettings?.() || null,
      darknessDebug:window.CloudForestFog?.getDebugState?.() || null,
    };
  });
  assert.equal(constrained.puzzleOptions?.glyphObelisk, true, JSON.stringify(constrained));
  for (const key of ['pressurePlate','brazier','stackedObelisk','linkedCubePillars','nestedRoom','safePath','ropeSwing','hallwayTraps','lavaBasin','sanctum']) {
    assert.equal(constrained.puzzleOptions?.[key], false, JSON.stringify(constrained));
  }
  assert.equal(constrained.puzzleOptions?.maxPerRoom, 1, JSON.stringify(constrained));
  assert.ok(constrained.counts.every(count => count <= 1), JSON.stringify(constrained));
  assert.ok(constrained.activatorTypes.every(type => type === 'glyphObelisk' || type === 'alwaysLitTorch' || type === 'projectile'), JSON.stringify(constrained)); // 'projectile' = authored ruinGlyphTarget plaques mounted over glyph decals.

  // A glyph-only option permits zero placed glyph rooms for a particular ordinary-layout seed.
  // Test the authored glyph decals against a forced *native V50* room instead of assuming that the random floor contains one.
  const glyphLab=await page.evaluate(async seed=>window.DevRandomRuin.generate(seed,{
    singleRoomTrial:true,puzzleType:'nativeGlyphObelisk',
  }),constrainedSeed);
  assert.equal(glyphLab,true,'forced native V50 glyph room must generate for the projectile decal test');
  await page.waitForFunction(()=>window.DevRandomRuinHitPuzzles?.snapshot?.()?.glyphs?.total>0,
    null,{timeout:90000,polling:100});

  const glyphVisuals = await page.evaluate(async () => {
    const scene=window.GridTileAccessors.getActiveScene();
    const roots=[];
    const inVisibleScene=object=>{ // Exclude authored glyphs on inactive native V50 floors.
      for(let node=object;node;node=node.parent)if(node.visible===false)return false;
      return true;
    };
    scene?.traverse?.(object=>{
      if(object.userData?.activatorType!=='glyphObelisk'||!inVisibleScene(object))return;
      let nested=false;
      object.traverse?.(child=>{ if(child!==object && child.userData?.activatorType==='glyphObelisk') nested=true; });
      if(!nested)roots.push(object);
    });
    const summarize=root=>{
      let decalMeshes=0;
      const authoredGlowDecals=[]; // Live authored plaque meshes are the authoritative visible rune, not legacy V50 material flags.
      root.traverse?.(child=>{
        if(child.userData?.furnitureDecal)decalMeshes++;
        if(child.isMesh&&child.userData?.furnitureDecal&&child.userData?.decalGlow&&inVisibleScene(child)){
          authoredGlowDecals.push({ color:child.material?.color?.getHexString?.()||null,
            glow:true, source:child.userData?.decalSourceType||null });
        }
      });
      return {
        id:root.id,
        profile:root.userData?.obeliskProfile||root.userData?.targetProfile||null,
        concealed:root.userData?.concealedStoneFinish===true,
        decalAssets:[...(root.userData?.decalAssets||[])],
        decalMeshes,authoredGlowDecals,
        decalMaterials:(root.userData?.decalMaterials||[]).map(material=>({
          color:material.color?.getHexString?.()||null,
          opacity:Number(material.opacity),
          blending:Number(material.blending),
          glow:material.userData?.devRuinGlyphGlow===true,
          image:material.userData?.decalImagePath||null,
        })),
      };
    };
    const before=roots.map(summarize);
    const proxyBefore=window.DevRandomRuinWallRenderProxy?.snapshot?.()||null;
    const target=roots[0]||null;
    const activated=!!target && window.DevRandomRuinHitPuzzles?.debugActivateGlyph?.(target)===true; // Used to exercise the same persistent glyph state mutation reached by a real ranged projectile.
    window.DevRandomRuinWallRenderProxy?.prepare?.();
    await new Promise(resolve=>setTimeout(resolve,90));
    window.DevRandomRuinWallRenderProxy?.prepare?.();
    const after=target?summarize(target):null;
    const proxyAfter=window.DevRandomRuinWallRenderProxy?.snapshot?.()||null;
    return {before,after,proxyBefore,proxyAfter,activated,additive:Number(THREE.AdditiveBlending)};
  });
  assert.ok(glyphVisuals.before.length>0,'projectile-only test must generate at least one glyph target: '+JSON.stringify(glyphVisuals));
  assert.equal(glyphVisuals.activated,true,'projectile glyph diagnostic must enter the same authoritative active state as a real projectile hit: '+JSON.stringify(glyphVisuals));
  assert.ok(glyphVisuals.before.every(glyph=>glyph.concealed===false&&glyph.decalAssets.length>0&&glyph.decalMeshes>0&&glyph.decalMaterials.length>0),'every projectile glyph target must visibly carry authored face decals: '+JSON.stringify(glyphVisuals));
  assert.ok((glyphVisuals.proxyBefore?.glyphDecalSourceCount||0)>0,'native game-realm glyph sources must include authored decal planes: '+JSON.stringify(glyphVisuals.proxyBefore));
  assert.ok(glyphVisuals.after?.authoredGlowDecals?.some(decal=>decal.glow&&isStruckGlyphColor(decal.color)),
    'activated glyph must show green or brief hit-flash white on a visible authored plaque decal (FurnitureDecalRuntime drives the glow, not the retired V50 additive-blending flag): '+JSON.stringify(glyphVisuals.after));
  assert.ok((glyphVisuals.proxyAfter?.glowingGlyphDecalSourceCount||0)>0,'activated glyph glow must remain visible on the native game-realm source: '+JSON.stringify(glyphVisuals.proxyAfter));

  assert.equal(constrained.solvability?.ok, true, JSON.stringify(constrained));
  assert.equal(constrained.solvability?.unsolvedMechanisms?.length, 0, JSON.stringify(constrained.solvability));
  assert.ok(constrained.solvability?.rooms?.every(room => room.reachable), JSON.stringify(constrained.solvability));
  assert.match(constrained.badge, /solvable ✓/, constrained.badge);
  assert.match(constrained.badge, /puzzles \d+\/1 max-room/, constrained.badge);
  assert.deepEqual(constrained.darkness, { enabled:false, severity:1 }, JSON.stringify(constrained));
  const constrainedBaseDarkness={hronal:.24,tothal:.22,kanthic:1}[constrained.theme];
  assert.ok(Number.isFinite(constrainedBaseDarkness),'constrained ruin must use a recognized lich theme: '+JSON.stringify(constrained));
  assert.ok(Math.abs(constrained.darknessDebug?.undergroundDarknessOverlayAlpha-constrainedBaseDarkness)<.002,
    'ruin default lighting must follow its lich theme instead of the retired bright-mode default: '+JSON.stringify(constrained.darknessDebug));
  assert.match(constrained.badge, /dark themed/, 'default ruin darkness badge must identify the active lich-theme baseline: '+constrained.badge);

  const darknessCycle = await page.evaluate(async () => {
    const enabled=document.getElementById('devRandomRuinDarknessEnabled');
    const severity=document.getElementById('devRandomRuinDarknessSeverity');
    severity.value='50';
    severity.dispatchEvent(new Event('input',{bubbles:true}));
    enabled.checked=true;
    enabled.dispatchEvent(new Event('change',{bubbles:true}));
    await new Promise(resolve=>setTimeout(resolve,30));
    const on={settings:window.DevRandomRuin.getDarknessSettings(),debug:window.CloudForestFog.getDebugState(),label:document.getElementById('devRandomRuinDarknessSeverityValue')?.textContent||''};
    enabled.checked=false;
    enabled.dispatchEvent(new Event('change',{bubbles:true}));
    await new Promise(resolve=>setTimeout(resolve,30));
    const off={settings:window.DevRandomRuin.getDarknessSettings(),debug:window.CloudForestFog.getDebugState()};
    return {on,off};
  });
  assert.equal(darknessCycle.on.settings.enabled,true,JSON.stringify(darknessCycle));
  assert.equal(darknessCycle.on.settings.severity,0.5,JSON.stringify(darknessCycle));
  assert.equal(darknessCycle.on.label,'50%',JSON.stringify(darknessCycle));
  assert.ok(Math.abs(darknessCycle.on.debug.undergroundDarknessOverlayAlpha-constrainedBaseDarkness*.5)<.002,
    '50% test severity must halve the active lich lighting baseline: '+JSON.stringify(darknessCycle));
  assert.equal(darknessCycle.off.settings.enabled,false,JSON.stringify(darknessCycle));
  assert.ok(Math.abs(darknessCycle.off.debug.undergroundDarknessOverlayAlpha-constrainedBaseDarkness)<.002,
    'disabling the test override must restore the original lich-themed darkness: '+JSON.stringify(darknessCycle));
  const mistCycle=await page.evaluate(async()=>{
    const panel=document.getElementById('devDungeonMistControls');
    const theme=panel.querySelector('[data-mist-theme]');
    theme.value='hronal';theme.dispatchEvent(new Event('change'));
    const opacity=panel.querySelector('[data-mist-field="opacity0"]');
    opacity.value='31';opacity.dispatchEvent(new Event('input'));
    const hue=panel.querySelector('[data-mist-field="h"]');
    hue.value='120';hue.dispatchEvent(new Event('input'));
    // Capture the actual Blob produced by the export button without opening the download UI.
    let blob;const oldURL=URL.createObjectURL,oldClick=HTMLAnchorElement.prototype.click,oldRevoke=URL.revokeObjectURL;
    try {
      URL.createObjectURL=b=>{blob=b;return 'blob:mist-test';};
      URL.revokeObjectURL=()=>{};HTMLAnchorElement.prototype.click=function(){};
      panel.querySelector('[data-mist-export]').click();
    } finally {URL.createObjectURL=oldURL;URL.revokeObjectURL=oldRevoke;HTMLAnchorElement.prototype.click=oldClick;}
    const json=await blob.text();
    if(!json.endsWith('\n'))throw Error('Mist export must end with a real newline');
    const data=JSON.parse(json);
    panel.querySelector('[data-mist-reset]').click();
    return {data,reset:window.CloudForestFog.getDungeonMistProfile('hronal')};
  });
  assert.equal(mistCycle.data.schema,'hobunji.dungeon-mist.v1');
  assert.equal(mistCycle.data.profiles.hronal.opacity[0],.31);
  assert.equal(mistCycle.data.profiles.hronal.h,120);
  assert.equal(mistCycle.reset.opacity[0],.10);
  assert.equal(mistCycle.reset.h,23);
  const toggleCycle=await page.evaluate(()=>{
    const input=document.getElementById('settingDungeonMist');
    const api=window.CloudForestFog;
    const initial=input.checked;
    input.checked=false;input.dispatchEvent(new Event('change',{bubbles:true}));
    const off={enabled:api.getDungeonMistEnabled(),stored:localStorage.getItem('hobunji.dungeonMist.enabled')};
    input.checked=true;input.dispatchEvent(new Event('change',{bubbles:true}));
    return {initial,off,on:{enabled:api.getDungeonMistEnabled(),stored:localStorage.getItem('hobunji.dungeonMist.enabled')}};
  });
  assert.deepEqual(toggleCycle,{initial:true,off:{enabled:false,stored:'0'},on:{enabled:true,stored:'1'}});
  await page.evaluate(async () => window.DevRandomRuin.leave());
  await page.waitForFunction(() => window.GridTileAccessors.getCurrentArea() !== 'map_i_dev_random_ruin', null, { timeout:30000 });

  // Restore the simple-mode defaults before running broad fixed-seed coverage.
  const restoredSimpleSettings = await page.evaluate(() => {
    const details = document.getElementById('devRandomRuinPuzzleOptions');
    for (const checkbox of details.querySelectorAll('[data-ruin-puzzle-option]')) {
      checkbox.checked = true;
      checkbox.dispatchEvent(new Event('change', { bubbles:true }));
    }
    const maxInput = details.querySelector('#devRandomRuinMaxPuzzlesPerRoom');
    maxInput.value = '0';
    maxInput.dispatchEvent(new Event('input', { bubbles:true }));
    return window.DevRandomRuin.getPuzzleGenerationOptions();
  });
  assert.equal(restoredSimpleSettings.safePath,true,JSON.stringify(restoredSimpleSettings));
  assert.equal(restoredSimpleSettings.ropeSwing,true,JSON.stringify(restoredSimpleSettings));
  assert.equal(restoredSimpleSettings.hallwayTraps,false,JSON.stringify(restoredSimpleSettings)); // Retired hallway trap stays disabled even after enabling every available checkbox.
  assert.equal(restoredSimpleSettings.lavaBasin,true,JSON.stringify(restoredSimpleSettings));
  assert.equal(restoredSimpleSettings.sanctum,true,JSON.stringify(restoredSimpleSettings));
  for(const key of ['pressurePlate','brazier','stackedObelisk','linkedCubePillars','nestedRoom']) assert.equal(restoredSimpleSettings[key],false,JSON.stringify(restoredSimpleSettings));

  function isStruckGlyphColor(hex) { // ON green (#4dff6e) pulses down by 30% (#36b34d); the idle orange remains red-dominant, while the struck flash may be white.
    if (!/^[0-9a-f]{6}$/i.test(String(hex || ''))) return false;
    const value = parseInt(hex, 16);
    const r = (value >> 16) & 255, g = (value >> 8) & 255, b = value & 255;
    return g >= 0xa0 && g >= r && g >= b; // A glowing ON decal must remain green/white even at the trough of its authored pulse.
  }

  async function failureDiagnostics(seed) {
    return page.evaluate(value => {
      const frame = document.getElementById('devRandomRuinGeneratorFrame');
      const generator = frame?.contentWindow?.DebrisifierV50;
      const state = generator?.getState?.();
      return {
        seed:value,
        area:window.GridTileAccessors?.getCurrentArea?.() || null,
        gameState:window.DevRandomRuin?.getState?.() || null,
        wallPlanes:window.DevRandomRuinWallPlanes?.snapshot?.() || null,
        badge:document.getElementById('devRandomRuinBadge')?.textContent || null,
        generatorPresent:!!generator,
        transport:frame?.contentWindow?.__debrisifierEmbeddedTransport || null,
        localeStatus:frame?.contentDocument?.getElementById('localeStatus')?.textContent || null,
        furnitureStatus:frame?.contentDocument?.getElementById('furnitureRepoStatus')?.textContent || null,
        generatorDebug:frame?.contentDocument?.getElementById('debug')?.textContent || null,
        generatedSeed:state?.locale?.seed || null,
        generatedEnvironment:state?.locale?.meta?.environment || null,
        runtimeWallPlanes:state?.runtimeWallPlanes || null,
        runtimeHallways:state?.runtimeHallways || null,
        solvability:window.DevRandomRuin?.getLastSolvabilityAudit?.() || null,
        puzzleOptions:state?.puzzleOptions || null,
        puzzleGeneration:state?.puzzleGeneration || null,
      };
    }, seed);
  }

  const activeRuns = [];
  for (const seed of FIXED_SEEDS) {
    const entry = await page.evaluate(async value => { // The generator guarantees a completed transition; no animation-frame polling is needed to verify its result.
      const ok = await window.DevRandomRuin.generate(value);
      return { ok, area:window.GridTileAccessors.getCurrentArea() };
    }, seed);
    if (!entry.ok) {
      const diagnostics = await failureDiagnostics(seed);
      throw new Error(
        `generate(${seed}) failed\nDIAGNOSTICS\n${JSON.stringify(diagnostics, null, 2)}` +
        `\nPAGE ERRORS\n${pageErrors.join('\n') || '(none)'}` +
        `\nRECENT CONSOLE\n${consoleMessages.slice(-80).join('\n') || '(none)'}` +
        `\nFORBIDDEN REQUESTS\n${JSON.stringify(forbiddenEmbeddedRequests, null, 2)}`,
      );
    }
    assert.equal(entry.area, 'map_i_dev_random_ruin', 'successful generation must complete its actual scene transition');
    // Software WebGL can starve in-page polling. Read runtime readiness
    // with separate browser calls on a host-side deadline, and identify any
    // provider that really did not mount rather than masking activation failures.
    const readyDeadline = Date.now() + 90000;
    let providers;
    do {
      providers = await page.evaluate(() => ({
        hooks: window.DevRandomRuinPrototypeHooks.snapshot().active,
        hit: window.DevRandomRuinHitPuzzles.snapshot().active,
        motion: window.DevRandomRuinMotionRuntime.snapshot().active,
        simple: window.DevRandomRuinSimplePuzzles.snapshot().active,
        coverage: window.DevRandomRuinRuntimeCoverage.snapshot().active,
      }));
      if (Object.values(providers).every(Boolean)) break;
      await sleep(250);
    } while (Date.now() < readyDeadline);
    assert.ok(Object.values(providers).every(Boolean), `ruin ${seed} runtime did not activate: ${JSON.stringify(providers)}`);

    const active = await page.evaluate(() => {
      const scene = window.GridTileAccessors.getActiveScene();
      const root = scene?.children?.find?.(object => /^dev_v50_ruin_/.test(object?.name || '')) || null;
      const hooks = window.DevRandomRuinPrototypeHooks.snapshot();
      const hit = window.DevRandomRuinHitPuzzles.snapshot();
      const motion = window.DevRandomRuinMotionRuntime.snapshot();
      const simple = window.DevRandomRuinSimplePuzzles.snapshot();
      const coverage = window.DevRandomRuinRuntimeCoverage.snapshot();
      const wallPlaneControl = window.DevRandomRuinWallPlanes.snapshot();
      const wallRender = window.DevRandomRuinWallRenderProxy.snapshot();
      const occupancy = window.DevRandomRuin.getOccupancySnapshot();
      const dynamic = window.DynamicSurfaces.debugSnapshot();
      const frame = document.getElementById('devRandomRuinGeneratorFrame');
      const shell = window.DevRandomRuin.getRuntimeContext()?.meta || null; // The embedded generator may now show a detached upper floor.
      const transport = frame?.contentWindow?.__debrisifierEmbeddedTransport || null;
      const furnitureStatus = frame?.contentDocument?.getElementById('furnitureRepoStatus')?.textContent || '';
      const levels = Object.values(shell?.plateauModel?.levelByCell || {}).map(Number);
      let ladders = 0;
      const puzzleTowers = [];
      const ropeCeilingBeams = {}; // Actual authored geometry, indexed by the owning layered rope room.
      scene?.traverse?.(object => {
        if (object.userData?.generatedAccessType === 'stoneLadder') ladders++;
        const beam = /^ruin-abyss-ceiling-beam-(.+)$/.exec(object.name || '');
        if (beam) {
          const bounds = new THREE.Box3().setFromObject(object);
          ropeCeilingBeams['layer_' + beam[1]] = {bottom:bounds.min.y,top:bounds.max.y};
        }
      });
      root?.traverse?.(object => { // Entrance-floor towers use the 2D blocker set checked below. Shaft wings have their own 3D navigation.
        if (object.userData?.activatorType === 'stackedObelisk' || object.userData?.activatorType === 'linkedCubePillars') {
          const position = new THREE.Vector3();
          object.updateWorldMatrix?.(true, false);
          object.getWorldPosition?.(position);
          puzzleTowers.push({ id:object.id, type:object.userData.activatorType, x:position.x, z:position.z, blockerPurpose:object.userData.blockerPurpose||null, interactive3D:object.userData.interactive3D===true });
        }
      });

      // Sample the actual game collision registry along the center of every
      // hallway body, excluding the first/last cell where closed doors belong.
      const hallwayCollision = [];
      if (root && shell) {
        const cell = Number(shell.cellSize) || .5;
        for (const hall of shell.hallways || []) {
          const alongCells = hall.axis === 'x' ? Number(hall.w) : Number(hall.h);
          const blocked = [];
          let samples = 0;
          for (let i = 1; i <= alongCells - 2; i++) {
            const c = hall.axis === 'x' ? Number(hall.col) + i + .5 : Number(hall.col) + Number(hall.w) / 2;
            const r = hall.axis === 'z' ? Number(hall.row) + i + .5 : Number(hall.row) + Number(hall.h) / 2;
            const local = new THREE.Vector3(c * cell - Number(shell.worldWidth) / 2, 0, r * cell - Number(shell.worldDepth) / 2);
            const world = root.localToWorld(local);
            samples++;
            const hitRecord = window.DynamicSurfaces?.blockerAt?.(world.x, world.z, { radius:.28, actorHeight:1.25 }) || null;
            if (hitRecord) blocked.push({ i, id:hitRecord.id, x:+world.x.toFixed(3), z:+world.z.toFixed(3) });
          }
          hallwayCollision.push({ id:hall.id, axis:hall.axis, crossCells:hall.axis === 'x' ? hall.h : hall.w, samples, blocked });
        }
      }

      const nativeCrackedPillars = (() => {
        const context=window.DevRandomRuin?.getRuntimeContext?.();
        const theme=context?.theme || null;
        const report={theme,mixedRooms:0,expected:0,actual:0,invalidCracks:[],targetModified:0,genericInTargetRoom:0};
        if(theme!=='hronal'||!context?.root||!context.meta?.rooms)return report;
        const cell=(Number(context.meta.cellSize)||.5)*2,rooms=context.meta.rooms.map(entry=>({
          id:String(entry.id),minX:2+entry.col*cell,maxX:2+(entry.col+entry.w)*cell,
          minZ:2+entry.row*cell,maxZ:2+(entry.row+entry.h)*cell,
          supports:[],targets:[]
        }));
        const roomFor=position=>rooms.find(room=>position.x>=room.minX&&position.x<room.maxX&&position.z>=room.minZ&&position.z<room.maxZ);
        const p=new THREE.Vector3();
        context.root.updateWorldMatrix(true,true);
        context.root.traverse(node=>{
          const d=node.userData||{};
          const target=d.squarePillarHousing===true&&d.hiddenActivatorMount==='pillarNiche'&&d.activatorType==='glyphObelisk'&&!!d.linkedMechanismId;
          const support=d.squarePillar===true&&/ceiling support pillar/i.test(String(d.interiorRuinRole||''))&&d.usedAuthoredPillarSquare===true;
          if(!target&&!support)return;
          const room=roomFor(node.getWorldPosition(p));if(!room)return;
          if(target)room.targets.push(node);else room.supports.push(node);
        });
        for(const room of rooms){
          if(!room.targets.length)continue;
          if(room.supports.length){report.mixedRooms++;report.expected+=Math.ceil(room.supports.length*.4);}
          for(const target of room.targets)target.traverse(node=>{if(node.name==='hronal_crack_decal')report.targetModified++;});
          for(const support of room.supports){
            let shafts=0,crackStages=0;
            support.traverse(node=>{
              if(node.isMesh&&/square tapered shaft/i.test(node.name||''))shafts++;
              if(node.name==='hronal_crack_decal'){
                crackStages++;
                if(node.parent?.name!=='Square Tapered Shaft'||!node.userData?.ruinCrackStage)report.invalidCracks.push('unaligned crack mesh');
              }
            });
            if(crackStages) {
              report.actual++;
              if(shafts<1||crackStages!==3)report.invalidCracks.push('wrong original shaft/crack count');
            }
          }
        }
        scene.traverse(node=>{
          if(node.name!=='hronal_exploding_pillar')return;
          const position=node.getWorldPosition(new THREE.Vector3());
          const room=roomFor(position);
          if(room?.targets.length)report.genericInTargetRoom++;
        });
        return report;
      })();

      return {
        area:window.GridTileAccessors.getCurrentArea(),
        building:window.GridTileAccessors.isBuildingArea(),
        sceneName:scene?.name || null,
        hasRoot:!!root,
        hooks,
        hit,
        motion,
        simple,
        coverage,
        wallPlaneControl,
        wallRender,
        materialStats:window.DevRandomRuin.getState()?.materialStats || null,
        occupancy,
        occupancyBlockers:dynamic.blockers.filter(record => record.id === 'devruin-tile-occupancy').length,
        legacyRuinBlockers:dynamic.blockers.filter(record => /^devruin-(wall|solid|door|push)-/.test(record.id)).length,
        transport,
        furnitureStatus,
        ladders,
        puzzleTowers,
        ropeCeilingBeams,
        transitDoorCount:window.DevRandomRuin.getState()?.transitDoors?.length || 0,
        shaftLayerPlan:window.DevRandomRuin.getState()?.shaftLayerPlan || null,
        entranceRoomCount:window.DevRandomRuin.getState()?.rooms ?? null, // Distinguishes an intentional V50 vestibule from a missing mandatory hallway.
        nativeCrackedPillars,
        negativeLevels:levels.filter(level => level < 0).length,
        runtimeWallPlanes:window.DevRandomRuin.getState()?.runtimeWallPlanes || null,
        runtimeHallways:window.DevRandomRuin.getState()?.runtimeHallways || null, // The generator's hidden preview has already handed every floor root to the game; these are its accepted entrance-floor audit values.
        solvability:window.DevRandomRuin.getState()?.solvability || null,
        generationAttempt:window.DevRandomRuin.getState()?.generationAttempt || 0,
        acceptedSeed:window.DevRandomRuin.getState()?.seed ?? null,
        wallStyle:window.DevRandomRuin.getState()?.wallStyle || null,
        hallwayCollision,
      };
    });

    assert.equal(active.area, 'map_i_dev_random_ruin', JSON.stringify(active));
    assert.equal(active.building, true, JSON.stringify(active));
    assert.equal(active.sceneName, 'map_i_dev_random_ruin', JSON.stringify(active));
    assert.equal(active.hasRoot, true, JSON.stringify(active));
    assert.equal(active.wallStyle, 'cavern', 'Random Test Ruin must use the game\'s combat-interior classification');
    if(active.nativeCrackedPillars?.theme==='hronal'){
      const cracked=active.nativeCrackedPillars;
      assert.equal(cracked.actual,cracked.expected,'real V50 mixed rooms must convert the expected subset of original support pillars: '+JSON.stringify(cracked));
      assert.equal(cracked.targetModified,0,'no genuine projectile target housing may receive erupting-crack meshes: '+JSON.stringify(cracked));
      assert.equal(cracked.genericInTargetRoom,0,'no generic box pillar may spawn in a genuine target-pillar room: '+JSON.stringify(cracked));
      assert.deepEqual(cracked.invalidCracks,[],'cracks must attach to authored shaft meshes in three stages: '+JSON.stringify(cracked));
    }
    assert.equal(active.solvability?.ok, true, JSON.stringify(active.solvability));
    assert.equal(active.solvability?.unsolvedMechanisms?.length, 0, JSON.stringify(active.solvability));
    assert.ok(active.solvability?.rooms?.length > 0, JSON.stringify(active.solvability));
    assert.ok(active.solvability.rooms.every(room => room.reachable), JSON.stringify(active.solvability));
    assert.ok(active.generationAttempt >= 1 && active.generationAttempt <= 6, JSON.stringify(active));
    assert.equal(active.hit.active, true, JSON.stringify(active.hit));
    assert.equal(active.motion.active, true, JSON.stringify(active.motion));
    assert.equal(active.simple.active, true, JSON.stringify(active.simple));
    const hasSafeGrid = active.simple.safeGrids.length === 1; // Selects the matching generated traversal assertions below.
    const ropeChains = (active.simple.ropeChains || []).filter(chain => !chain.optional); // Whole-layer rope chains supersede the old safe-path pressure grid for some seeds.
    assert.ok((active.simple.ropeChains || []).filter(chain => chain.optional).every(chain => chain.ropeCount === 1 &&
      chain.checkpoints?.start && chain.checkpoints?.end &&
      active.simple.ropes.filter(rope => rope.roomId === 'layer_' + chain.hallId).length === 1),
      'a side-room swing has its one rope and both checkpoints: '+JSON.stringify(active.simple.ropeChains));
    const compactVestibule = active.entranceRoomCount === 1 &&
      active.shaftLayerPlan?.floorCount >= 2 &&
      active.shaftLayerPlan?.wings?.some(floor => floor.sides?.length > 0); // The V50 entry room has no hallway; its connected shaft wings provide mandatory traversal.
    if (hasSafeGrid) {
      assert.ok(active.simple.safeGrids[0]?.hallId && active.simple.safeGrids[0]?.mandatoryTraversal, 'safe-path pressure grid must occupy a mandatory hallway traversal: '+JSON.stringify(active.simple.safeGrids[0]));
    } else {
      assert.equal(active.simple.safeGrids.length, 0, 'a pressure grid cannot be duplicated or partially placed: '+JSON.stringify(active.simple));
      assert.ok(ropeChains.length > 0 || compactVestibule,
        'a grid-free multiroom entrance needs a rope chain; a V50 vestibule must connect to actual shaft wings: '+JSON.stringify({entranceRoomCount:active.entranceRoomCount,shaftLayerPlan:active.shaftLayerPlan,simple:active.simple}));
      assert.ok(ropeChains.every(chain => chain.ropeCount >= 2 && chain.checkpoints?.start && chain.checkpoints?.end &&
        active.simple.ropes.filter(rope => rope.roomId === String(chain.hallId) ||
          rope.roomId === 'layer_' + chain.hallId).length === chain.ropeCount),
        'each hallway or layer rope-chain abyss must have its authored rope count and both endpoint checkpoints: '+JSON.stringify(active.simple));
      assert.ok(ropeChains.every(chain => active.simple.modules.some(module =>
        String(module.slotId) === String(chain.hallId) &&
        ((module.slotKind === 'hallway' && module.type === 'ropeChainAbyss') ||
         (module.slotKind === 'layer' && module.type === 'layerRopeChainAbyss')))),
        'every generated rope chain must be registered under its actual hallway or layer slot: '+JSON.stringify(active.simple.modules)); // Empty chain lists are valid only for the separately verified single-room V50 vestibule.
    }
    if(!active.simple.ropes.length && !compactVestibule){
      assert.ok(active.simple.composers?.ropeVariants?.rejects?.length>0 &&
        active.simple.safeGrids.length===1 && active.simple.modules.some(m=>m.type==='safePathGrid'),
        'a seed without a geometrically valid rope must show explicit layout rejections and preserve another mandatory traversal: '+JSON.stringify(active.simple));
    }
    const swappableHallwayModules=active.simple.modules.filter(module=>
      (module.slotKind==='hallway'&&['layerRopeChainAbyss','ropeChainAbyss','timedMelodyTrigger','hallwayGlyphGate'].includes(module.type)) ||
      (module.slotKind==='layer'&&module.type==='layerRopeChainAbyss')); // Layer puzzle modules serve the same mandatory traversal purpose.
    assert.ok(swappableHallwayModules.length >= 1 || compactVestibule,
      'multiroom simple mode must fill a hallway; a compact V50 vestibule must have authored shaft wings: '+JSON.stringify({modules:active.simple.modules,shaftLayerPlan:active.shaftLayerPlan}));
    assert.ok(active.simple.checkpoints.doorwayCount > 0 || ropeChains.length > 0 || compactVestibule,
      'generated ruin must expose a doorway or rope-chain checkpoint route: '+JSON.stringify(active.simple.checkpoints));
    assert.equal(active.simple.checkpoints.triggered.includes('ruin-entry'), true, 'entering the ruin must immediately establish the first checkpoint');
    assert.equal(active.coverage.effectiveUnhandled.length, 0, JSON.stringify(active.coverage));
    assert.ok(active.coverage.torchSourceCoverage.complete, JSON.stringify(active.coverage.torchSourceCoverage));
    assert.equal(active.transport?.active, true, JSON.stringify(active.transport));
    assert.equal(active.transport?.sameOrigin, true, JSON.stringify(active.transport));
    assert.equal(active.transport?.expectedFurniturePaths, 11, JSON.stringify(active.transport));
    assert.ok(active.transport?.patchedBindings >= 31, JSON.stringify(active.transport)); // The 31 essential V50 patches must remain; multi-floor reservations add bindings without invalidating the bridge.
    assert.equal(active.transport?.runtimePuzzleGenerationOptions, true, JSON.stringify(active.transport));
    assert.equal(active.transport?.headlessEmbeddedPreview, true, JSON.stringify(active.transport));
    assert.deepEqual(active.transport?.runtimeHallwayWidthCells, [5,6], JSON.stringify(active.transport));
    assert.equal(active.transport?.runtimeDoorwayUsesAuthoredWidth, true, JSON.stringify(active.transport));
    assert.match(
      active.furnitureStatus,
      /11 JSONs.*1 Runtime Authored.*10 Furniture Model Data/,
      active.furnitureStatus,
    );
    assert.ok(active.runtimeWallPlanes?.count > 0, JSON.stringify(active.runtimeWallPlanes));
    assert.equal(active.runtimeWallPlanes.visible, active.runtimeWallPlanes.count, JSON.stringify(active.runtimeWallPlanes));
    assert.equal(active.runtimeWallPlanes.doubleSided, active.runtimeWallPlanes.count, JSON.stringify(active.runtimeWallPlanes));
    assert.equal(active.wallPlaneControl.enabled, true, JSON.stringify(active.wallPlaneControl));
    assert.equal(active.wallPlaneControl.count, active.runtimeWallPlanes.count, JSON.stringify(active.wallPlaneControl));
    assert.equal(active.wallPlaneControl.meshVisible, active.wallPlaneControl.count, JSON.stringify(active.wallPlaneControl));
    assert.equal(active.wallPlaneControl.blockerCount, 0, JSON.stringify(active.wallPlaneControl));
    assert.ok(active.occupancy?.blocked?.length > 0, JSON.stringify(active.occupancy));
    assert.ok(active.occupancy?.gridBlocked?.length > 0, 'generated blockers must be stamped into the ordinary interior grid: '+JSON.stringify(active.occupancy));
    assert.ok((active.materialStats?.occlusionMeshes||0)>0, 'generated walls/pillars must register with the normal map_i_* camera boom: '+JSON.stringify(active.materialStats));
    assert.equal(active.occupancyBlockers, 1, JSON.stringify(active));
    assert.equal(active.legacyRuinBlockers, 0, JSON.stringify(active));
    assert.ok(active.wallRender.sourceWalls > 0, JSON.stringify(active.wallRender));
    if (active.transitDoorCount > 0) {
      assert.ok(active.wallRender.sourceDoorMeshes > 0, JSON.stringify(active.wallRender));
      assert.ok(active.wallRender.normalizedDoorAssemblies > 0, JSON.stringify(active.wallRender));
    }
    assert.equal(active.wallRender.visibleDoorSources, active.wallRender.sourceDoorMeshes, JSON.stringify(active.wallRender));
    assert.ok(active.wallRender.sourceDoorArchMeshes > 0, JSON.stringify(active.wallRender));
    assert.equal(active.wallRender.visibleDoorArchSources, active.wallRender.sourceDoorArchMeshes, JSON.stringify(active.wallRender));
    assert.equal(active.wallRender.visibleActivatorSources, active.wallRender.sourceActivatorMeshes, JSON.stringify(active.wallRender));
    assert.equal(active.wallRender.renderProxyCount, 0, JSON.stringify(active.wallRender));
    assert.equal(active.wallRender.totalProxyCount, 0, JSON.stringify(active.wallRender));
    assert.equal(active.wallRender.wallFrustumExemptSources, active.wallRender.sourceWalls, JSON.stringify(active.wallRender));
    assert.equal(active.wallRender.frustumCulledSources + active.wallRender.wallFrustumExemptSources, active.wallRender.nativeSourceMeshCount, JSON.stringify(active.wallRender));
    assert.equal(active.wallRender.unsafeCulledInstances, 0, JSON.stringify(active.wallRender));
    assert.ok(active.wallRender.nativeBoundedInstances > 0, 'actual V50 floor needs all-instance renderer bounds');
    // Check real generator and backing instances against the renderer's actual sphere.
    const floorBounds = await page.evaluate(() => {
      const ctx = window.DevRandomRuin.getRuntimeContext();
      const T = window.THREE, batches = [];
      ctx.root.traverse(mesh => { if (mesh.isInstancedMesh && mesh.userData?.hobunjiRuinFloorSurface) batches.push(mesh); });
      const backing = ctx.scene.children.find(mesh => mesh.name === 'ruin-supported-floor-gap-backing');
      if (backing) batches.push(backing);
      const hall=ctx.scene.children.find(mesh=>mesh.name==='ruin-physical-shaft-connector');
      hall?.traverse(mesh=>{if(mesh.isInstancedMesh&&mesh.count>0)batches.push(mesh);});
      return batches.map(mesh => {
        const aggregate = new T.Box3(), box = new T.Box3(), matrix = new T.Matrix4();
        mesh.geometry.computeBoundingBox();
        mesh.geometry.computeBoundingSphere();
        mesh.updateWorldMatrix(true,false);
        const baseSphere = mesh.geometry.boundingSphere.clone().applyMatrix4(mesh.matrixWorld); // Reproduce the pre-fix single-prototype bound.
        const sample = new T.Vector3(), farthest = new T.Vector3();
        let farthestDistance = -1;
        for (let i = 0; i < mesh.count; i++) {
          mesh.getMatrixAt(i, matrix);
          box.copy(mesh.geometry.boundingBox).applyMatrix4(matrix);
          if (!Number.isFinite(box.min.x + box.min.y + box.min.z + box.max.x + box.max.y + box.max.z)) continue;
          aggregate.union(box);
          box.getCenter(sample).applyMatrix4(mesh.matrixWorld);
          const distance = sample.distanceToSquared(baseSphere.center);
          if (distance > farthestDistance) { farthestDistance = distance; farthest.copy(sample); }
        }
        const sphere = mesh.boundingSphere, expected = aggregate.getBoundingSphere(new T.Sphere());
        // Aim a narrow independent camera at a real distant instance from several angles.
        // No gameplay camera, player transform or mesh visibility is mutated.
        let oldMisses=0, correctedMisses=0;
        const camera = new T.OrthographicCamera(-.2,.2,.2,-.2,.1,10);
        const frustum = new T.Frustum(), projection = new T.Matrix4();
        for (const [dx,dz] of [[3,0],[-3,0],[0,3],[0,-3]]) {
          camera.position.copy(farthest).add(new T.Vector3(dx,3,dz));
          camera.lookAt(farthest); camera.updateMatrixWorld(true);
          projection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
          frustum.setFromProjectionMatrix(projection,camera.coordinateSystem);
          if (!frustum.intersectsSphere(baseSphere)) oldMisses++;
          if (!frustum.intersectsObject(mesh)) correctedMisses++;
        }
        return { name:mesh.name, count:mesh.count, tagged:mesh.userData.hobunjiInstanceBounds === true,
          covers:!!sphere && !aggregate.isEmpty() && sphere.center.distanceTo(expected.center) + expected.radius <= sphere.radius + .001,
          oldMisses,correctedMisses };
      });
    });
    const hallBounds=floorBounds.filter(batch=>batch.name.startsWith('ruin-corridor-'));
    assert.equal(floorBounds.length-hallBounds.length, 2, JSON.stringify(floorBounds));
    assert.ok(hallBounds.some(batch=>batch.name==='ruin-corridor-carved-floor'),'hall floor must be audited');
    assert.ok(hallBounds.some(batch=>batch.name.endsWith('-walls')),'hall walls must be audited');
    assert.ok(hallBounds.some(batch=>batch.oldMisses>0),'hall camera sweep must reproduce the old prototype-bound false negative');
    assert.ok(floorBounds.every(batch => batch.count > 0 && batch.tagged && batch.covers && batch.correctedMisses===0), JSON.stringify(floorBounds));
    assert.ok(floorBounds.some(batch=>batch.oldMisses>0), 'camera sweep must reproduce a real prototype-bound false negative: '+JSON.stringify(floorBounds));
    assert.equal(active.wallRender.allNativeMainRealmMaterials, active.wallRender.nativeSourceMeshCount, JSON.stringify(active.wallRender));
    assert.equal(active.materialStats?.remainingLit, 0, 'generated ruin root must contain zero lit materials: '+JSON.stringify(active.materialStats));
    assert.equal(active.materialStats?.legacyStone, 0, 'generated ruin root must contain zero old dark V50 stone materials: '+JSON.stringify(active.materialStats));
    assert.ok((active.materialStats?.stoneMeshes||0) > 0, 'generated ruin must rebuild V50 stone through the authored furniture path: '+JSON.stringify(active.materialStats));
    assert.ok((active.materialStats?.ceilingCells||0) > 0, 'generated ruin must build a real ceiling over the authored floor footprint: '+JSON.stringify(active.materialStats));
    assert.equal(active.materialStats?.ceilingTextured, true, 'generated ceiling must carry the canonical stone texture map: '+JSON.stringify(active.materialStats));
    assert.equal(active.materialStats?.ceilingMaterialTexture, 'carved_smooth.png', 'generated ceiling must use the same carved-smooth furniture PNG as ruin stone: '+JSON.stringify(active.materialStats));
    for (const rope of active.simple.ropes) {
      if (rope.roomId.startsWith('furniture_')) continue; // Independently authored ropes own their attachment geometry.
      if (rope.roomId.startsWith('layer_')) {
        const beam = active.ropeCeilingBeams[rope.roomId]; // The ceiling mount must intersect its own floor's beam, above the hanging end.
        assert.ok(beam && rope.anchor.y >= beam.bottom - .01 && rope.anchor.y <= beam.top + .01 &&
          Math.abs(rope.anchor.y - rope.ceilingY) < .01 && rope.bob.y < rope.anchor.y,
          'layered rope must hang from its own ceiling beam: '+JSON.stringify({rope,beam}));
      } else {
        const ceilingY = active.materialStats.ceilingY;
        assert.ok(Number.isFinite(ceilingY) && Math.abs(rope.anchor.y-ceilingY) < .11,
          'ground-floor rope must mount at the textured ceiling: '+JSON.stringify({rope,ceilingY}));
      }
    }
    assert.equal(active.wallRender.litSourceMaterials, 0, 'visible game-realm ruin sources must contain zero lit materials: '+JSON.stringify(active.wallRender));
    assert.equal(active.hallwayCollision.length, active.runtimeHallways?.count ?? 0,
      'hallway collision samples must come from the accepted entrance floor');
    if (active.runtimeHallways?.count > 0) {
      assert.ok(active.runtimeHallways.minCrossCells >= 5, JSON.stringify(active.runtimeHallways));
    } else {
      assert.ok(active.shaftLayerPlan?.floorCount > 1 &&
        active.shaftLayerPlan.wings.some(floor => floor.sides.length > 0),
        'a corridor-free entrance must lead into the layered shaft wings: '+JSON.stringify(active.shaftLayerPlan));
    }
    for (const hall of active.hallwayCollision) {
      assert.ok(hall.samples > 0, `hallway ${hall.id} produced no center-lane samples`);
      assert.equal(hall.blocked.length, 0, `hallway ${hall.id} center lane is blocked: ${JSON.stringify(hall)}`);
    }
    for (const tower of active.puzzleTowers) {
      assert.equal(tower.interactive3D, true, 'puzzle tower must be tagged as a world interactable: '+JSON.stringify(tower));
      assert.match(tower.blockerPurpose||'', /^puzzle_tower_(?:stackedObelisk|linkedCubePillars)$/, 'puzzle tower must feed the authoritative occupancy blocker set: '+JSON.stringify(tower));
    }

    // Wall planes are structural and their old visual toggle is now a no-op.
    // Applying it must not recreate any object-wide wall blockers.
    if (seed === FIXED_SEEDS[0]) {
      const simpleRuntime = await page.evaluate(async () => {
        const deps=window.Combat?.deps;
        const rs=window.ResourceSystem;
        const sleep=frames=>new Promise(resolve=>{
          let left=frames;
          const step=()=>{ if(--left<=0)resolve(); else requestAnimationFrame(step); };
          requestAnimationFrame(step);
        });
        const place=(point)=>{
          if(window.DevRandomRuin?.setPlayerWorldPoint?.(point,{grounded:true}))return; // Browser smoke teleports must update the ruin's accepted-position/support authority just like a legitimate grounded arrival.
          deps.player.x=point.x*deps.TILE;
          deps.player.y=point.z*deps.TILE;
          deps.player.vx=0;deps.player.vy=0;
          if(deps.playerMesh?.position){
            deps.playerMesh.position.x=point.x;
            deps.playerMesh.position.z=point.z;
            if(Number.isFinite(Number(point.y)))deps.playerMesh.position.y=Number(point.y);
          }
        };

        const initial=window.DevRandomRuinSimplePuzzles.snapshot();
        const grid=initial.safeGrids[0];
        const unsafe=grid?.unsafe?.[0]||null;
        let burningAfter=null,revealRow=null,revealMs=0;
        if(unsafe){
          const prior=Number(rs.getAffliction?.(deps.player,'burningHealth'))||0;
          if(prior>0)rs.removeAffliction?.(deps.player,'burningHealth',prior+1);
          place({x:unsafe.x,z:unsafe.z,y:deps.playerMesh?.position?.y||0});
          await sleep(3);
          burningAfter=Number(rs.getAffliction?.(deps.player,'burningHealth'))||0;

          const scene=window.GridTileAccessors.getActiveScene();
          const button=scene?.getObjectByName?.('dev_ruin_safe_path_button_'+grid.hallId);
          if(button){
            button.updateWorldMatrix?.(true,true);
            const box=new THREE.Box3().setFromObject(button);
            const center=box.getCenter(new THREE.Vector3());
            place({x:box.max.x+.45,z:center.z,y:center.y});
            await sleep(3);
            await window.__ruinBrowserAimAtPoint(center);
            window.DevRandomRuinInteractions.refresh();
            await sleep(3);
            const interaction=window.DevRandomRuinInteractions.snapshot();
            const index=interaction.rows.findIndex(row=>row.kind==='safepathreveal');
            revealRow=index>=0?interaction.rows[index]:null;
            if(index>=0)window.DevRandomRuinInteractions.invoke(index);
            await sleep(2);
            revealMs=window.DevRandomRuinSimplePuzzles.snapshot().safeGrids[0]?.revealMs||0;
          }
        }

        let checkpointAfterCross=null,respawn=null;
        const checkpointBefore=window.DevRandomRuinSimplePuzzles.snapshot().checkpoints;
        const door=checkpointBefore.doorways?.[0]||null;
        if(door){
          if(door.axis==='x'){
            place({x:door.x-.9,z:door.z,y:0});await sleep(2);
            place({x:door.x+.9,z:door.z,y:0});await sleep(3);
          }else{
            place({x:door.x,z:door.z-.9,y:0});await sleep(2);
            place({x:door.x,z:door.z+.9,y:0});await sleep(3);
          }
          checkpointAfterCross=window.DevRandomRuinSimplePuzzles.snapshot().checkpoints;
          const respawnsBefore=checkpointAfterCross.respawnCount;
          place({x:checkpointAfterCross.activePoint.x+2,z:checkpointAfterCross.activePoint.z+2,y:checkpointAfterCross.activePoint.y});
          const existingBurn=Number(rs.getAffliction?.(deps.player,'burningHealth'))||0;
          if(existingBurn>0)rs.removeAffliction?.(deps.player,'burningHealth',existingBurn+1);
          deps.player.health=1;
          rs.addAffliction?.(deps.player,'burningHealth',Number(deps.player.maxHealth)||100);
          window.PlayerVitals.updatePlayerVitals(1);
          const downedByBurn=window.PlayerDowned.isDowned(); // Lethal Burning Health now puts the player down (Second Wind) before any checkpoint recovery.
          window.PlayerDowned.update(window.PlayerDowned.CONFIG.bleedOutSeconds+1); // Bleed-out is the canonical path from downed to death/respawnPlayer.
          const healthAtRespawn=deps.player.health; // Capture the recovery result before ordinary rendered frames regenerate Health.
          await sleep(3);
          const cp=window.DevRandomRuinSimplePuzzles.snapshot().checkpoints;
          respawn={
            downedByBurn,
            handled:cp.respawnCount>respawnsBefore,
            reason:cp.lastReason,
            area:window.GridTileAccessors.getCurrentArea(),
            x:deps.player.x/deps.TILE,z:deps.player.y/deps.TILE,
            health:deps.player.health,maxHealth:deps.player.maxHealth,
            healthAtRespawn,
            activePoint:cp.activePoint,
            respawnCount:cp.respawnCount,
          };
          const directBefore=cp.respawnCount;
          const invulnWaitMs=Math.max(0,(Number(deps.player.invulnUntil)||0)-performance.now()+60); // Used so the second death test does not mistake the checkpoint's intentional 1.2s post-respawn invulnerability for a broken direct-hit death path.
          if(invulnWaitMs>0)await new Promise(resolve=>setTimeout(resolve,invulnWaitMs));
          place({x:cp.activePoint.x+1.6,z:cp.activePoint.z+1.6,y:cp.activePoint.y});
          deps.player.health=1;
          window.Combat.deps.damagePlayer?.((Number(deps.player.maxHealth)||100)*2);
          const downedByHit=window.PlayerDowned.isDowned();
          window.PlayerDowned.update(window.PlayerDowned.CONFIG.bleedOutSeconds+1);
          await sleep(3);
          const directCp=window.DevRandomRuinSimplePuzzles.snapshot().checkpoints;
          respawn.directHit={
            downedByHit,
            handled:directCp.respawnCount>directBefore,
            reason:directCp.lastReason,
            area:window.GridTileAccessors.getCurrentArea(),
            x:deps.player.x/deps.TILE,z:deps.player.y/deps.TILE,
            activePoint:directCp.activePoint,
          };
        }

        let ropeAttach=null;
        const rope=window.DevRandomRuinSimplePuzzles.snapshot().ropes?.[0]||null;
        if(rope){
          // This page never creates a farmer, so the creator overlay is still up behind the ruin. Rope controls rightly
          // ignore presses while a menu is open, a state a player cannot be in here.
          document.querySelector('.ob-overlay, #ob-overlay')?.remove();
          await sleep(2);
          if(window.ControllerUI?.isActive?.())throw new Error('A menu is still open over the rope probe: '+window.ControllerUI.activePanel()?.id);
          const weaponSwitch=document.getElementById('btnWeaponSwitch'); // Put a real weapon/tool in hand so rope auto-holster/restoration is exercised, not merely statically asserted.
          weaponSwitch?.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true,pointerId:811,pointerType:'touch',clientX:8,clientY:8}));
          await sleep(2);
          const beforeAttachEquipment=window.DevRandomRuinSimplePuzzles.snapshot().ropeEquipment;
          place({x:rope.bob.x+1,z:rope.bob.z,y:rope.bob.y}); // Nearby on foot: no rope prompt or Action 1 claim.
          await sleep(3);
          window.DevRandomRuinInteractions.refresh();
          await sleep(2);
          const grabInteraction=window.DevRandomRuinInteractions.snapshot();
          const grabPopup=window.WorldPopupText.debugSnapshot();
          const grabRow=grabInteraction.rows.find(row=>row.kind==='ropegrab')||null;
          const grabClaim=window.WorldActionInputClaims?.claimFor?.('action1')?.label||null;
          const grabArchText=document.getElementById('btnAction1')?.textContent||'';
          place(rope.bob); // Ground contact must not grab, including the previously broken shaft end.
          await sleep(4);
          const contactAttached=window.DevRandomRuinSimplePuzzles.snapshot().ropes[0]?.attached===true;
          const approach={x:rope.bob.x,y:rope.bob.y,z:rope.bob.z,
            vx:Math.cos(rope.yaw)*2,vy:1,vz:Math.sin(rope.yaw)*2};
          const airborne=window.PlayerJump?.beginFlight?.(approach,{source:'ruin rope airborne smoke'});
          const airborneAttached=!!airborne&&window.DevRandomRuinSimplePuzzles.catchAirborneRope(airborne);
          await sleep(4);
          const beforePump=window.DevRandomRuinSimplePuzzles.snapshot();
          const pumpSamples=[]; // Verify the pendulum across frames, not at a coincident endpoint.
          for(let frame=0;frame<20;frame++){
            const liveRope=window.DevRandomRuinSimplePuzzles.snapshot().ropes[0];
            const forward=liveRope.omega<0?-1:1; // RopeCore pumps in the current swing direction only.
            deps.player.inputX=Math.cos(liveRope.yaw)*forward;
            deps.player.inputY=Math.sin(liveRope.yaw)*forward;
            deps.player.inputStrength=1;
            await sleep(1);
            pumpSamples.push(window.DevRandomRuinSimplePuzzles.snapshot().ropes[0]?.omega||0);
          }
          const afterPump=window.DevRandomRuinSimplePuzzles.snapshot();
          deps.player.inputX=0;deps.player.inputY=0;deps.player.inputStrength=0;
          window.DevRandomRuinInteractions.refresh();
          deps.refreshActionBar?.();
          const interaction=window.DevRandomRuinInteractions.snapshot();
          const firstButton=document.getElementById('btnAction1'),brakeButton=document.getElementById('btnAction2'),releaseButton=document.getElementById('dodgeBtn');
          const ropeArch=[firstButton?.classList.contains('abt-hidden')?null:firstButton?.dataset.action,brakeButton?.dataset.action]; // Actual canonical touch slots, not old world rows.
          const worldRopePrompt=window.WorldPopupText.debugSnapshot().interactionRows?.some(row=>/Rope|Brake/.test(row.label))===true;
          const fire=(el,type,pointerId)=>el?.dispatchEvent(new PointerEvent(type,{bubbles:true,cancelable:true,pointerId,pointerType:'touch',clientX:8,clientY:8}));
          fire(brakeButton,'pointerdown',812);
          const brakeHeld=window.DevRandomRuinSimplePuzzles.getRidingRope()?.braking===true;
          fire(brakeButton,'pointerup',812);
          const brakeReleased=window.DevRandomRuinSimplePuzzles.getRidingRope()?.braking===false;
          fire(releaseButton,'pointerdown',813);
          fire(releaseButton,'pointerup',813); // Native Dodge jumps off; no action-arch release slot.
          await sleep(2);
          const afterRelease=window.DevRandomRuinSimplePuzzles.snapshot();
          ropeAttach={
            sourceId:rope.id,
            grabRow,
            airborneAttached,
            grabPopupVisible:grabPopup.interactionRows?.some(row=>row.label==='Grab Rope')===true,
            grabClaim,
            grabArchText,
            attached:beforePump.ropes[0]?.attached===true,
            thickMesh:beforePump.ropes[0]?.thickMesh===true,
            contactAttached,
            lavaVisible:beforePump.ropes[0]?.lavaVisible===true,
            ceilingMounted:beforePump.ropes[0]?.ceilingMounted===true,
            ceilingY:beforePump.ropes[0]?.ceilingY??null,
            anchorY:beforePump.ropes[0]?.anchor?.y??null,
            bobY:beforePump.ropes[0]?.bob?.y??null,
            grabY:beforePump.ropes[0]?.grabPoint?.y??null,
            startTopY:beforePump.ropes[0]?.startTopY??null,
            endTopY:beforePump.ropes[0]?.endTopY??null,
            weaponStowed:beforePump.ropeEquipment?.currentlyStowed===true && beforePump.ropeEquipment?.holstered>(beforeAttachEquipment?.holstered||0),
            pumpChangedOmega:pumpSamples.some(omega=>Math.abs(omega-(beforePump.ropes[0]?.omega||0))>.02), // Compare samples of actual input-driven momentum.
            ropeArch,brakeHeld,brakeReleased,worldRopePrompt,
            worldPopupVisible:interaction.worldPopupVisible,
            released:afterRelease.ropes[0]?.attached===false,
            weaponRestored:afterRelease.ropeEquipment?.currentlyStowed===false && afterRelease.ropeEquipment?.restored>(beforeAttachEquipment?.restored||0),
          };
        }

        await new Promise(resolve=>setTimeout(resolve,1100));
        await sleep(2);
        const final=window.DevRandomRuinSimplePuzzles.snapshot();
        return {initial,burningAfter,revealRow,revealMs,checkpointBefore,checkpointAfterCross,respawn,ropeAttach,final};
      });
      if (simpleRuntime.initial.safeGrids?.length) { // Run pressure-plate and doorway-checkpoint interactions only for generated pressure-grid layouts.
      assert.ok(simpleRuntime.burningAfter>=20,'unsafe pressure plate must apply Burning Health: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.revealRow?.label,'Reveal Safe Path','safe-path button must enter the ordinary world input list: '+JSON.stringify(simpleRuntime));
      assert.ok(simpleRuntime.revealMs>0,'safe-path button must temporarily reveal the safe plates: '+JSON.stringify(simpleRuntime));
      {
        const grid=simpleRuntime.final.safeGrids?.[0],entry=grid&&simpleRuntime.final.checkpoints?.doorways?.find(door=>door.id===grid.entryDoorId);
        assert.ok(grid?.entryDoorId&&entry,'safe-path diagnostics must identify the actual room-to-hall entrance doorway: '+JSON.stringify(simpleRuntime.final));
        const axis=grid.axis,buttonAlong=axis==='x'?grid.buttonPoint.x:grid.buttonPoint.z,entryAlong=axis==='x'?entry.x:entry.z;
        const plateAlong=grid.safe.concat(grid.unsafe).map(cell=>axis==='x'?cell.x:cell.z);
        const near=Math.min(...plateAlong),far=Math.max(...plateAlong),approachNear=Math.abs(entryAlong-near)<=Math.abs(entryAlong-far);
        assert.equal(grid.approachSide,approachNear?'min':'max','safe-path reveal control must be assigned to the hallway end the player actually approaches from: '+JSON.stringify({grid,entry}));
        assert.ok(approachNear?buttonAlong<near:buttonAlong>far,'safe-path reveal pedestal must sit before the pressure-plate field rather than beyond it: '+JSON.stringify({grid,entry,near,far}));
      }
      assert.match(simpleRuntime.checkpointAfterCross?.activeId||'',/^doorway-/,'crossing a doorway must advance the checkpoint: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.respawn?.downedByBurn,true,'lethal Burning Health must first put the player down: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.respawn?.handled,true,'ruin checkpoint recovery must handle death locally: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.respawn?.reason,'bleed-out','Burning Health death must go down, then route bleed-out through the real respawnPlayer checkpoint seam: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.respawn?.area,'map_i_dev_random_ruin','checkpoint death recovery must stay inside the generated ruin: '+JSON.stringify(simpleRuntime));
      assert.ok(Math.abs(simpleRuntime.respawn.x-simpleRuntime.respawn.activePoint.x)<.02&&Math.abs(simpleRuntime.respawn.z-simpleRuntime.respawn.activePoint.z)<.02,'checkpoint respawn must land at the last crossed doorway: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.respawn.healthAtRespawn,Math.max(1,Math.round(simpleRuntime.respawn.maxHealth*.5)),'checkpoint respawn should match the game half-Health recovery convention before regeneration: '+JSON.stringify(simpleRuntime));
      assert.ok(simpleRuntime.respawn.health>=simpleRuntime.respawn.healthAtRespawn&&simpleRuntime.respawn.health<=simpleRuntime.respawn.maxHealth,'post-respawn frames may regenerate Health within its normal bounds');
      assert.equal(simpleRuntime.respawn?.directHit?.downedByHit,true,'lethal direct hit must first put the player down: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.respawn?.directHit?.handled,true,'direct-hit death must pass through canonical respawnPlayer and stay at the ruin checkpoint: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.respawn?.directHit?.reason,'bleed-out','canonical direct-hit checkpoint recovery must identify the downed bleed-out death path: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.respawn?.directHit?.area,'map_i_dev_random_ruin','direct-hit checkpoint recovery must not send the player to a Root Totem/farm: '+JSON.stringify(simpleRuntime));
      assert.ok(Math.abs(simpleRuntime.respawn.directHit.x-simpleRuntime.respawn.directHit.activePoint.x)<.02&&Math.abs(simpleRuntime.respawn.directHit.z-simpleRuntime.respawn.directHit.activePoint.z)<.02,'direct-hit respawn must land on the active doorway checkpoint: '+JSON.stringify(simpleRuntime));
      } else {
        assert.ok(simpleRuntime.initial.ropeChains?.length || compactVestibule,
          'a grid-free multiroom entrance needs a traversable rope chain unless it is an authored single-room V50 vestibule');
        assert.equal(simpleRuntime.checkpointBefore?.activeId,'ruin-entry','the entry brazier remains the safe checkpoint before crossing a rope abyss');
        assert.equal(simpleRuntime.checkpointBefore?.whiteFireAuthority,true,'rope-chain layouts retain the white checkpoint authority');
        assert.ok(simpleRuntime.initial.ropeChains?.every(chain => chain.checkpoints?.start && chain.checkpoints?.end),
          'the rope-chain layout exposes checkpoint endpoints even without a doorway');
      }
      if(simpleRuntime.ropeAttach){
      const chainRope = simpleRuntime.initial.ropeChains?.some(chain =>
        simpleRuntime.ropeAttach.sourceId.startsWith('rope-layer_' + chain.hallId + '-')); // Whole-layer ropes do not have the older raised destination slab.
      assert.equal(simpleRuntime.ropeAttach?.grabRow,null,'a rope must never offer a grounded Grab Rope interaction: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.ropeAttach?.grabPopupVisible,false,'no floating Grab Rope prompt on foot: '+JSON.stringify(simpleRuntime));
      assert.notEqual(simpleRuntime.ropeAttach?.grabClaim,'Grab Rope','rope proximity must not steal weapon Action 1: '+JSON.stringify(simpleRuntime));
      assert.doesNotMatch(simpleRuntime.ropeAttach?.grabArchText||'',/Grab Rope/,'Action 1 must not advertise deleted grab interactions: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.ropeAttach?.contactAttached,false,'grounded contact cannot grab a rope: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.ropeAttach?.airborneAttached,true,'the PlayerJump airborne catch attaches the rope: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.ropeAttach?.attached,true,'airborne entry must own the rider: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.ropeAttach?.thickMesh,true,'rope must render as a real thick mesh rather than a one-pixel line: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.ropeAttach?.lavaVisible,true,'rope fall/burn volume must have a matching visible lava surface: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.ropeAttach?.pumpChangedOmega,true,'published movement input must pump the live rope pendulum: '+JSON.stringify(simpleRuntime));
      assert.deepEqual(simpleRuntime.ropeAttach?.ropeArch,[null,'rope_brake'],'rope brake occupies Action 2 and Action 1 is empty: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.ropeAttach?.brakeHeld,true,'Action 2 starts the held brake: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.ropeAttach?.brakeReleased,true,'Action 2 release ends the held brake: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.ropeAttach?.worldRopePrompt,false,'rope controls do not float over the rope: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.ropeAttach?.worldPopupVisible,false,'riding suppresses the ruin world popup: '+JSON.stringify(simpleRuntime));
      assert.ok(simpleRuntime.ropeAttach?.ceilingMounted===true || chainRope,'rope must have either a ceiling mount or the new layer-chain mounting scheme: '+JSON.stringify(simpleRuntime));
      assert.ok(Math.abs((simpleRuntime.ropeAttach?.ceilingY||0)-(simpleRuntime.ropeAttach?.anchorY||0))<.001,'rope line origin must equal the ceiling mount datum: '+JSON.stringify(simpleRuntime));
      const ropeBasin=simpleRuntime.initial.composers?.ropeRewards?.basins?.find(basin=>basin.ropes.includes(simpleRuntime.ropeAttach.sourceId));
      if(ropeBasin){
        const nodeIndex=ropeBasin.ropes.indexOf(simpleRuntime.ropeAttach.sourceId);
        assert.equal(simpleRuntime.ropeAttach.startTopY,ropeBasin.nodes[nodeIndex].topY,'basin rope starts at its authored launch pad');
        assert.equal(simpleRuntime.ropeAttach.endTopY,ropeBasin.nodes[nodeIndex+1].topY,'basin rope reaches its authored pillar across the lava gap');
      } else if (chainRope) {
        assert.ok(simpleRuntime.ropeAttach.grabY < simpleRuntime.ropeAttach.anchorY,
          'a layer-chain rope grip must be suspended below its ceiling anchor: '+JSON.stringify(simpleRuntime));
      } else {
        assert.ok((simpleRuntime.ropeAttach?.endTopY||0)-(simpleRuntime.ropeAttach?.startTopY||0)>.42,'hallway rope destination must be visibly above the ordinary ruin step limit: '+JSON.stringify(simpleRuntime));
      }
      if (!chainRope) assert.ok(Math.abs((simpleRuntime.ropeAttach?.grabY||0)-((simpleRuntime.ropeAttach?.startTopY||0)+.86))<.08,
        'legacy hallway rope grip must stay at reachable launch-side height instead of inheriting the raised destination: '+JSON.stringify(simpleRuntime));
      assert.ok((simpleRuntime.ropeAttach?.ceilingY||0)>(simpleRuntime.ropeAttach?.bobY||0),'rope must hang downward from the ceiling: '+JSON.stringify(simpleRuntime));
      assert.ok((simpleRuntime.final?.ropes?.[0]?.bottomY??-Infinity)>=(simpleRuntime.final?.ropes?.[0]?.minBobY??Infinity)-.02,'rope pendulum bottom must stay above its authored floor-clearance datum: '+JSON.stringify(simpleRuntime.final?.ropes?.[0]));
      assert.equal(simpleRuntime.ropeAttach?.weaponStowed,true,'grabbing the rope must put the drawn weapon/tool away: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.ropeAttach?.released,true,'Dodge must transfer the player into rope ballistic flight: '+JSON.stringify(simpleRuntime));
      assert.equal(simpleRuntime.ropeAttach?.weaponRestored,true,'jumping off the rope must restore the exact previously drawn tool/weapon snapshot: '+JSON.stringify(simpleRuntime));
      } // Geometric rope fitting is optional for this seed; all rope mechanics are still fully asserted where a rope exists.
      assert.equal(simpleRuntime.final.trapHallways.length,0,'the removed short fireball/poison-dart hallway course must never regenerate');
      assert.equal(simpleRuntime.final.liveProjectiles,0,'the removed hallway emitters must never spawn any projectiles');

      if(simpleRuntime.ropeAttach) await page.waitForFunction(() => !window.DevRandomRuinSimplePuzzles.snapshot().flight && !window.Combat.deps.player.dodging, null, { timeout:30000, polling:100 }); // Only wait for ballistic flight when a rope actually launched the player.
      if (active.transitDoorCount > 0) {
        const transitDoorRuntime = await page.evaluate(async () => {
          const sleep=frames=>new Promise(resolve=>{let left=frames;const step=()=>{if(--left<=0)resolve();else requestAnimationFrame(step);};requestAnimationFrame(step);});
          const door=window.DevRandomRuin.getState()?.transitDoors?.[0]||null;
          if(!door?.center)return null;
          const x=door.center.x-(door.axis==='x'?1.05:0),z=door.center.z-(door.axis==='z'?1.05:0); // Approach from the hall side; the reward brazier beyond this doorway otherwise intercepts the real reticle ray.
          window.DevRandomRuin.setPlayerWorldPoint?.({x,z},{grounded:true});
          await sleep(4);
          const control=window.DevRandomRuin.getInteractionControls().find(entry=>entry.kind==='transitDoor'&&entry.object?.id===door.id);
          if(!control?.object)throw new Error('Transit-door smoke has no interaction owner');
          const originalFocus=window.RangedWeapons?.focusCandidates; // Simulate the user's mobile camera missing the stone panel despite being within interaction reach.
          let withoutAim=null,popupWithoutAim=false;
          try{
            if(window.RangedWeapons)window.RangedWeapons.focusCandidates=()=>null;
            window.DevRandomRuinInteractions.refresh();
            withoutAim=window.DevRandomRuinInteractions.snapshot();
            popupWithoutAim=window.WorldPopupText.debugSnapshot()?.interactionRows?.some(entry=>entry.label==='Open Hallway Door')===true;
          }finally{
            if(window.RangedWeapons)window.RangedWeapons.focusCandidates=originalFocus;
          }
          control.object.updateWorldMatrix(true,true);
          const aim=await window.__ruinBrowserAimAtPoint(new THREE.Box3().setFromObject(control.object).getCenter(new THREE.Vector3()));
          window.DevRandomRuinInteractions.refresh();
          await sleep(2);
          const interaction=window.DevRandomRuinInteractions.snapshot();
          const rowIndex=interaction.rows.findIndex(row=>row.kind==='transitdoor');
          const row=rowIndex>=0?interaction.rows[rowIndex]:null;
          const beforeOcc=window.DevRandomRuin.getOccupancySnapshot?.();
          const sourceId='transit-door:'+door.id;
          const hasSource=snapshot=>Object.values(snapshot?.sources||{}).some(list=>Array.isArray(list)&&list.includes(sourceId));
          const sourceTiles=Object.entries(beforeOcc?.sources||{}).filter(([,list])=>Array.isArray(list)&&list.includes(sourceId)).map(([key])=>key);
          const grid=window.GridTileAccessors.getActiveGrid();
          const gridTypes=()=>sourceTiles.map(key=>{const [col,row]=key.split(',').map(Number);return grid[row]?.[col]?.type;});
          const beforeGridTypes=gridTypes();
          const panelHits=()=>sourceTiles.flatMap(key=>{const [col,row]=key.split(',').map(Number);const hit=window.DevRandomRuinTileOccupancy.solidAt(door.axis==='x'?door.center.x:col+.5,door.axis==='z'?door.center.z:row+.5,.02,.5);return hit?[{key,tag:hit.tag}]:[];}); // Exact panels and jambs block closed-door samples; navigation still uses tile sources.
          const beforePanelHits=panelHits();
          const popupBefore=window.WorldPopupText.debugSnapshot();
          const beforeBlocked=hasSource(beforeOcc);
          if(rowIndex>=0)window.DevRandomRuinInteractions.invoke(rowIndex);
          await sleep(28);
          const afterDoor=window.DevRandomRuin.getState()?.transitDoors?.find(entry=>entry.id===door.id)||null;
          const afterBlocked=hasSource(window.DevRandomRuin.getOccupancySnapshot?.());
          return {door,row,aim,focus:interaction.focus,withoutAimRow:withoutAim?.rows?.find(row=>row.kind==='transitdoor')||null,popupWithoutAim,player:{x:window.Combat.deps.player.x/window.Combat.deps.TILE,z:window.Combat.deps.player.y/window.Combat.deps.TILE},popupVisible:popupBefore.interactionRows?.some(entry=>entry.label==='Open Hallway Door')===true,beforeBlocked,sourceTiles,beforePanelHits,afterPanelHits:panelHits(),centerClear:!window.DevRandomRuinTileOccupancy.solidAt(door.center.x,door.center.z,.02,.5),beforeGridTypes,afterGridTypes:gridTypes(),afterDoor,afterBlocked};
        });
        assert.ok(transitDoorRuntime,'generated hallway must expose at least one plain transit-exit door: '+JSON.stringify(active));
        assert.equal(transitDoorRuntime.withoutAimRow,null,'closed hallway door must not offer an action without reticle focus: '+JSON.stringify(transitDoorRuntime));
        assert.equal(transitDoorRuntime.popupWithoutAim,false,'a nearby stone door must hide its mobile prompt without camera aim: '+JSON.stringify(transitDoorRuntime));
        assert.equal(transitDoorRuntime.row?.label,'Open Hallway Door','closed hallway transit door must expose the standard floating open-door prompt: '+JSON.stringify(transitDoorRuntime));
        assert.equal(transitDoorRuntime.popupVisible,true,'hallway door prompt must be rendered by the normal WorldPopupText action-bar path: '+JSON.stringify(transitDoorRuntime));
        assert.equal(transitDoorRuntime.beforeBlocked,true,'visibly closed hallway door must contribute authoritative collision: '+JSON.stringify(transitDoorRuntime));
        assert.ok((transitDoorRuntime.sourceTiles?.length||0)>1,'a visually wide hallway door must block its whole doorway run rather than one center tile: '+JSON.stringify(transitDoorRuntime));
        assert.equal(transitDoorRuntime.beforePanelHits?.length,transitDoorRuntime.sourceTiles?.length,'closed-door panel collision must cover the full visible doorway run: '+JSON.stringify(transitDoorRuntime));
        assert.ok((transitDoorRuntime.afterDoor?.open||0)>.78,'using the hallway door prompt must visibly retract the door: '+JSON.stringify(transitDoorRuntime));
        assert.equal(transitDoorRuntime.afterBlocked,false,'opened hallway door must release its occupancy blocker: '+JSON.stringify(transitDoorRuntime));
        assert.equal(transitDoorRuntime.centerClear,true,'opening the door must clear the center of the physical passage: '+JSON.stringify(transitDoorRuntime));
        assert.ok(transitDoorRuntime.afterPanelHits.length<transitDoorRuntime.beforePanelHits.length&&transitDoorRuntime.afterPanelHits.every(hit=>hit.tag!=='door'&&transitDoorRuntime.beforePanelHits.some(before=>before.key===hit.key&&before.tag===hit.tag)),'opening the panel preserves only the existing solid doorway jambs: '+JSON.stringify(transitDoorRuntime));
        assert.deepEqual(transitDoorRuntime.afterGridTypes,transitDoorRuntime.beforeGridTypes,'door motion preserves the underlying grid instead of replacing its tiles with coarse ROCK collision');
      }

      const towerInteraction = await page.evaluate(async () => {
        const entranceRoot=window.DevRandomRuin.getRuntimeContext()?.root;
        let tower=null;
        entranceRoot?.traverse?.(object=>{ if(!tower && (object.userData?.activatorType==='stackedObelisk'||object.userData?.activatorType==='linkedCubePillars')) tower=object; });
        if(!tower)return {present:false};
        tower.updateWorldMatrix?.(true,true);
        const box=new THREE.Box3().setFromObject(tower);
        const center=box.getCenter(new THREE.Vector3());
        const probeX=box.max.x+.34, probeZ=center.z;
        const deps=window.Combat?.deps;
        if(deps?.player && deps?.TILE){
          deps.player.x=probeX*deps.TILE; deps.player.y=probeZ*deps.TILE;
          if(deps.playerMesh?.position){deps.playerMesh.position.x=probeX;deps.playerMesh.position.z=probeZ;}
        }
        window.DevRandomRuinInteractions?.refresh?.();
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const interactions=window.DevRandomRuinInteractions?.snapshot?.()||null;
        const occupancy=window.DevRandomRuin.getOccupancySnapshot();
        const towerSources=Object.entries(occupancy?.sources||{}).filter(([,sources])=>sources.some(id=>String(id).includes('puzzle_tower_')));
        const buttons=[...document.querySelectorAll('#btnAction1,#btnAction2,#btnAction3,#btnItemAction1,#btnItemAction2')].map(button=>({action:button.dataset.action||null,hidden:button.classList.contains('abt-hidden'),label:button.getAttribute('aria-label')||button.textContent||''}));
        return {present:true,type:tower.userData.activatorType,interactions,towerSources,buttons};
      });
      if(towerInteraction.present){
        assert.ok(towerInteraction.towerSources.length>0,'puzzle tower must own blocked occupancy tiles: '+JSON.stringify(towerInteraction));
        assert.ok(towerInteraction.interactions?.rows?.some(row=>row.kind==='stackedobelisk'||row.kind==='linkedcube'),'puzzle tower must expose a nearby semantic input row: '+JSON.stringify(towerInteraction));
        assert.equal(towerInteraction.interactions?.worldPopupVisible,true,'puzzle tower interaction must use WorldPopupText: '+JSON.stringify(towerInteraction));
        assert.ok(towerInteraction.buttons.some(button=>/^dev_ruin_world_/.test(button.action||'')&&!button.hidden),'puzzle tower must expose a visible mobile action button: '+JSON.stringify(towerInteraction));
      }

      const rangedMobile = await page.evaluate(async () => {
        const context=window.DevRandomRuin.getRuntimeContext();
        const occupancy=window.DevRandomRuin.getOccupancySnapshot();
        const blocked=new Set(occupancy.blocked);
        const controls=window.DevRandomRuin.getInteractionControls().map(control=>{
          if(control.object){control.object.updateWorldMatrix(true,true);return {box:new THREE.Box3().setFromObject(control.object),range:Number(control.range)||2};}
          return {point:control.point,range:Number(control.range)||2};
        });
        const points=occupancy.floor.filter(key=>!blocked.has(key)).map(key=>{const [x,z]=key.split(',').map(Number);return {x:x+.5,z:z+.5};});
        points.sort((a,b)=>Math.hypot(a.x-context.spawn.x,a.z-context.spawn.z)-Math.hypot(b.x-context.spawn.x,b.z-context.spawn.z));
        const clearPoint=points.find(point=>!window.DynamicSurfaces.blockerAt(point.x,point.z,{radius:.2,actorHeight:1.25})&&controls.every(control=>{
          const x=control.box?Math.max(control.box.min.x,Math.min(control.box.max.x,point.x)):control.point?.x;
          const z=control.box?Math.max(control.box.min.z,Math.min(control.box.max.z,point.z)):control.point?.z;
          return !Number.isFinite(x)||!Number.isFinite(z)||Math.hypot(point.x-x,point.z-z)>control.range+.5;
        })); // Native weapon controls are only available when no nearby world interaction owns the same physical slot.
        if(!clearPoint||!window.DevRandomRuin.setPlayerWorldPoint(clearPoint,{grounded:true}))throw new Error('Ranged-control smoke could not reach clear floor space');
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        window.DevRandomRuinInteractions.refresh();
        const switchButton=document.getElementById('btnWeaponSwitch'); // Uses the same mobile combat-toggle control a touch player uses.
        for(let i=0;i<3 && window.Combat?.deps?.getActiveTool?.()!=='ranged';i++){
          switchButton?.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true,pointerId:700+i,pointerType:'touch',clientX:8,clientY:8}));
          await new Promise(resolve=>requestAnimationFrame(resolve));
        }
        window.Combat?.deps?.refreshActionBar?.();
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const buttons=[...document.querySelectorAll('#btnAction1,#btnAction2,#btnAction3')].map(button=>({
          id:button.id,
          action:button.dataset.action||null,
          hidden:button.classList.contains('abt-hidden'),
          label:button.querySelector('.abt-label')?.textContent||button.getAttribute('aria-label')||'',
        }));
        return {activeTool:window.Combat?.deps?.getActiveTool?.()||null,buttons};
      });
      assert.equal(rangedMobile.activeTool,'ranged',JSON.stringify(rangedMobile));
      assert.ok(rangedMobile.buttons.some(button=>button.action==='shoot'&&!button.hidden),'mobile ranged stance must expose a visible Shoot action: '+JSON.stringify(rangedMobile));
      assert.ok(rangedMobile.buttons.some(button=>button.action==='ammo_select'&&!button.hidden),'mobile ranged stance must expose a visible Ammo action: '+JSON.stringify(rangedMobile));

      const toggle = await page.evaluate(() => {
        window.DevRandomRuinWallPlanes.setVisible(false);
        const off = window.DevRandomRuinWallPlanes.snapshot();
        window.DevRandomRuinWallPlanes.setVisible(true);
        const on = window.DevRandomRuinWallPlanes.snapshot();
        return { off, on, checkbox:document.getElementById('settingDevRandomRuinWallPlanes')?.checked ?? null };
      });
      assert.equal(toggle.off.meshVisible, toggle.off.count, JSON.stringify(toggle));
      assert.equal(toggle.off.blockerCount, active.wallPlaneControl.blockerCount, JSON.stringify(toggle));
      assert.equal(toggle.off.enabled, true, JSON.stringify(toggle));
      assert.equal(toggle.on.meshVisible, toggle.on.count, JSON.stringify(toggle));
      assert.equal(toggle.on.blockerCount, active.wallPlaneControl.blockerCount, JSON.stringify(toggle));
      assert.equal(toggle.checkbox, null, JSON.stringify(toggle));
    }

    if (active.negativeLevels > 0) {
      assert.ok(active.ladders > 0, `negative floor tiers require ladder access: ${JSON.stringify(active)}`);
      const ladderStart = await page.evaluate(() => { // Used to prove one authored ladder starts the shared ClimbSystem path from the live generated ruin.
        const scene = window.GridTileAccessors.getActiveScene(); // Used to locate a live V50 stone-ladder root without relying on devtools.
        const basins=window.DevRandomRuinSimplePuzzles.snapshot().composers?.ropeRewards?.basins||[];
        const safeLanding=point=>basins.every(basin=>point.x<basin.bounds.minX-.25||point.x>basin.bounds.maxX+.25||point.z<basin.bounds.minZ-.25||point.z>basin.bounds.maxZ+.25);
        const candidate=window.DevRandomRuinInteractions.debugLadders().find(entry=>entry.endpoints&&safeLanding(entry.endpoints.top)&&safeLanding(entry.endpoints.bottom)); // A ladder into a lava basin correctly triggers recovery; height-persistence coverage needs safe endpoints.
        const ladder=candidate&&scene.getObjectByName(candidate.name);
        const endpoints=candidate?.endpoints;
        if(!endpoints||!window.DevRandomRuin.setPlayerWorldPoint(endpoints.top,{grounded:true}))throw new Error('Ladder smoke could not reach the authored upper landing'); // Start beside the ladder, rather than crossing the ruin from the previous combat test's position.
        const before = window.DevRandomRuin.getState()?.presentation || null; // Used to detect any post-climb snapback to the original floor.
        const started = !!ladder && window.DevRandomRuinInteractions.climbStoneLadder(ladder); // Used to require the same action path exposed to normal player input.
        return { started, climbing:window.ClimbSystem?.debug?.playerClimbing === true, before, targetY:endpoints.bottom.y };
      });
      assert.equal(ladderStart.started, true, 'authored ruin ladder must resolve endpoints and start traversal: '+JSON.stringify(ladderStart));
      assert.equal(ladderStart.climbing, true, 'authored ruin ladder must use the shared animated ClimbSystem path: '+JSON.stringify(ladderStart));
      await page.waitForFunction(() => window.ClimbSystem?.debug?.playerClimbing === false, null, { timeout:120000, polling:100 }); // A tallest 12-hop ladder is ~7 s of gameplay; software WebGL advances the clamped simulation slowly, and interval polling can observe completion independently of a delayed render frame.
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))); // Reconcile and render the completed landing before inspecting presentation; wall-clock time alone does not guarantee a software WebGL frame.
      const ladderAfter = await page.evaluate(() => window.DevRandomRuin.getState()?.presentation || null); // Used after reconciliation has resumed to prove the landing elevation remains authoritative.
      assert.ok(Number.isFinite(ladderAfter?.elevation) && Number.isFinite(ladderStart.before?.elevation), JSON.stringify({ ladderStart, ladderAfter }));
      assert.ok(Math.abs(ladderAfter.elevation - ladderStart.before.elevation) > .12, 'completed ladder traversal must remain on the opposite elevation instead of snapping back: '+JSON.stringify({ ladderStart, ladderAfter }));
      assert.ok(Math.abs(ladderAfter.elevation-ladderStart.targetY)<.12,'completed ladder traversal must settle onto the authored lower landing: '+JSON.stringify({ladderStart,ladderAfter}));
      assert.ok(Math.abs(ladderAfter.bodyY - ladderAfter.elevation) < .20, 'canonical player body must settle onto the ruin support elevation: '+JSON.stringify(ladderAfter));
      assert.equal(ladderAfter.resourceRingY, undefined,
        'the player no longer has a ground-projected resource ring in the ruin: '+JSON.stringify(ladderAfter));
    }
    activeRuns.push({
      seed,
      acceptedSeed:active.acceptedSeed,
      generationAttempt:active.generationAttempt,
      ladders:active.ladders,
      negativeLevels:active.negativeLevels,
      walls:active.runtimeWallPlanes.count,
      minHallwayCells:active.runtimeHallways?.count ? active.runtimeHallways.minCrossCells : null,
      hallways:active.hallwayCollision.length,
      furnitureStatus:active.furnitureStatus,
    });
  }

  let aggregate = null;
  if (AUDIT_SEEDS > 0) {
    const audit = await page.evaluate(async count => window.DevRandomRuinRuntimeCoverage.auditSeeds(count), AUDIT_SEEDS);
    assert.equal(audit.count, AUDIT_SEEDS, JSON.stringify(audit));
    assert.equal(audit.aggregate.unknown.length, 0, JSON.stringify(audit.aggregate.unknown));
    assert.ok(audit.aggregate.motions.length > 0, JSON.stringify(audit.aggregate));
    assert.ok(audit.aggregate.activators.length > 0, JSON.stringify(audit.aggregate));
    assert.ok(audit.aggregate.access.includes('stoneLadder'), JSON.stringify(audit.aggregate));
    for (const row of audit.results || []) {
      assert.ok(row.runtimeWallPlanes?.count > 0, JSON.stringify(row));
      assert.equal(row.runtimeWallPlanes.visible, row.runtimeWallPlanes.count, JSON.stringify(row));
      assert.equal(row.runtimeWallPlanes.doubleSided, row.runtimeWallPlanes.count, JSON.stringify(row));
      assert.ok(row.runtimeHallways?.minCrossCells >= 5, JSON.stringify(row));
    }
    aggregate = audit.aggregate;
  }
  assert.deepEqual(
    forbiddenEmbeddedRequests,
    [],
    `embedded V50 made forbidden live-repo requests: ${JSON.stringify(forbiddenEmbeddedRequests)}`,
  );
  if (pageErrors.length) throw new Error(`Page errors: ${pageErrors.join(' | ')}`);

  console.log(JSON.stringify({ activeRuns, transport:'same-origin', aggregate }, null, 2));
  await browser.close();
})().catch(error => {
  console.error(error);
  process.exit(1);
});
