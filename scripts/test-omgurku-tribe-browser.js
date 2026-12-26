'use strict';
// Omgurku as an enemy tribe in the full game: compound hostile avatar, mounted
// weapon, Porakaneki-vs-Omgurku ecology fight, and the two tribes' camp networks.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
let chromium;
try { ({ chromium } = require('playwright')); }
catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  console.log('skip: playwright not installed (browser-only test)');
  process.exit(0);
}
const root=path.resolve(__dirname,'..');
const types={'.js':'text/javascript','.html':'text/html','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.glb':'model/gltf-binary','.css':'text/css'};
const server=http.createServer((req,res)=>{
  const relative=decodeURIComponent((req.url||'/').split('?')[0]).replace(/^\/+/,'');
  const absolute=path.resolve(root,relative);
  if(!absolute.startsWith(root+path.sep)){res.writeHead(403);return res.end();}
  fs.readFile(absolute,(error,data)=>{
    if(error){res.writeHead(404);return res.end('Missing '+relative);}
    res.setHeader('Content-Type',types[path.extname(absolute)]||'application/octet-stream');
    res.end(data);
  });
});
// A wedged Chromium (software WebGL under load) must not keep this process alive after the result is known: the test printed
// "passed" and then hung until the CI step was killed. Bound the close, then exit explicitly with the real result code.
async function closeBounded(browser){
  try{await Promise.race([browser.close(),new Promise(resolve=>setTimeout(resolve,20000))]);}catch(_){/* already closed */}
}
function exitWithResult(){setImmediate(()=>process.exit(process.exitCode||0));}
(async()=>{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,args:['--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  try{
    const SHOTS=process.env.OMGURKU_TRIBE_SHOTS||''; // Use a full-size viewport only for visual review.
    const page=await browser.newPage({viewport:SHOTS?{width:1200,height:800}:{width:480,height:320}});
    const startedAt=Date.now(); // Time each stage so a slow CI run shows where it waited.
    const logStage=stage=>console.log(`[Omgurku tribe +${((Date.now()-startedAt)/1000).toFixed(1)}s] ${stage}`);
    // Optional installed Three.js package makes this smoke test independent of CDN access.
    if(process.env.HOBUNJI_THREE_TEST_ROOT)await page.route('https://esm.sh/**',async route=>{
      const suffix=new URL(route.request().url()).pathname.replace(/^\/three@[^/]+\/?/,'');
      const relative=suffix||'build/three.module.js'; // Use the same version as the game's configured CDN module.
      const base=path.resolve(process.env.HOBUNJI_THREE_TEST_ROOT);
      const file=path.resolve(base,relative);
      if(!file.startsWith(base+path.sep))return route.abort();
      try{await route.fulfill({contentType:'text/javascript',body:fs.readFileSync(file,'utf8').replace(/from ['"']three['"']/g,"from 'https://esm.sh/three@0.128.0'")});}
      catch(error){await route.abort();}
    });
    if(process.env.HOBUNJI_THREE_TEST_ROOT)await page.route('https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js',route=>route.fulfill({contentType:'text/javascript',body:fs.readFileSync(path.join(process.env.HOBUNJI_THREE_TEST_ROOT,'build/three.min.js'))}));
    await page.route('https://unpkg.com/three@0.128.0/**',async route=>{
      const relative=new URL(route.request().url()).pathname.replace('/three@0.128.0/',''); // Serve the game dependencies without a CDN dependency.
      const base=process.env.HOBUNJI_THREE_TEST_ROOT;
      if(!base)return route.continue();
      try{await route.fulfill({contentType:'text/javascript',body:fs.readFileSync(path.join(base,relative))});}catch(_){await route.abort();}
    });
    await page.addInitScript(()=>{
      window.__hobunjiPlayerProfile={playerId:'tribe-test',characterId:'tribe-test',worldId:'tribe-test',worldLabel:'Tribe QA',
        worldOwnerCharacterId:'tribe-test',isWorldOwner:true,nickname:'Tribe QA',farmhandPermissions:{},
        appearance:{speciesId:'mao-ao',gender:'male',cosmetics:{}},equippedCosmetics:[],appliedDyes:{},nonGearInventory:{},
        packClothing:[],npcRelationships:{},questProgress:{},isNewWorld:false};
      localStorage.setItem('hobunjiOpeningStory.v1:tribe-test','complete');
      localStorage.setItem('hobunjiOpeningStory.v1:tribe-test:farm-tour','complete');
    });
    await page.route('**/config/npcs/hobunji-starter-npc-database.json*',route=>{
      const database=JSON.parse(fs.readFileSync(path.join(root,'docs/config/npcs/hobunji-starter-npc-database.json'),'utf8')); // Keep this full-game fixture focused on the actors it creates.
      database.npcs=[];return route.fulfill({contentType:'application/json',body:JSON.stringify(database)});
    });
    const errors=[]; // Report newly raised exceptions during actor creation separately from baseline game initialization.
    page.on('pageerror',error=>{errors.push(String(error));console.error('game page error:',String(error));});
    await page.goto('http://127.0.0.1:'+server.address().port+'/docs/index.html?skipIntro=1&skipRescue=1&skipMeeting=1',
      {waitUntil:'domcontentloaded',timeout:60000});
    await page.waitForFunction(()=>window.__hobunjiGameStarted&&window.RomanceSystem?.helpers.deps(),null,{timeout:180000});
    await page.evaluate(()=>window.HobunjiTitleScreen?.start?.());
    await page.waitForFunction(()=>window.GridTileAccessors.getCurrentArea()==='interior',null,{timeout:120000});
    const baseline=errors.length;
    logStage('Game started');
    // Keep the real frame loop running without saturating software WebGL in the wilderness.
    // Restore rendering before the optional visual screenshot below.
    await page.evaluate(()=>{const renderer=window.__hobunjiGameRenderer;window.__tribeRestoreRender=renderer.render;renderer.render=function(){};});
    console.log('Omgurku tribe: checking generated wilderness camps');
    // One real wilderness entry waits for the startup Tothal Shift, including its
    // final hostile wipe. Both networks place camps from layouts for all four
    // maps, so the other three maps do not need to build full 3D scenes.
    const wildernessZones=await page.evaluate(()=>window.WildernessMapGenerator.zoneMapIds());
    assert.equal(wildernessZones.length,4,'the fixture covers the four wilderness maps');
    const entryZone=wildernessZones[0]; // The single transition smoke also serves as the startup generation barrier.
    await page.evaluate(async id=>{
      window.__hobunjiPlayerProfile.isWorldOwner=false; // Bypass the opening-story travel gate in this fixture.
      await window.__hobunjiFurnitureDebug.enterZoneDebug(id);
    },entryZone);
    assert.equal(await page.evaluate(()=>window.GridTileAccessors.getCurrentArea()),entryZone,
      'zone transition completes after startup wilderness generation');
    const campReadiness=()=>page.evaluate(()=>{ // Mobile/CI-safe snapshot isolates a stuck config load from a missed combat initialization hook.
      const describe=api=>{
        if(!api)return{exists:false};
        try {
          const s=api.debugSnapshot();
          return{exists:true,configReady:s.configReady,localesReady:s.localesReady,
            combatDepsReady:s.combatDepsReady,schedulingDepsReady:s.schedulingDepsReady,
            updateTicks:s.updateTicks,lastReason:s.lastReason,zoneCount:Object.keys(s.zones||{}).length};
        }catch(error){return{exists:true,error:String(error)};}
      };
      return{area:window.GridTileAccessors?.getCurrentArea?.(),
        porakaneki:describe(window.PorakanekiCamps),omgurku:describe(window.OmgurkuCamps),
        registeredTribes:window.TribeCamps?.list?.().map(tribe=>tribe.tribeId)||[],
        failedScriptGroups:window.HobunjiClassicScriptGroups?.failedGroups||[]};
    });
    const campsAreReady=snapshot=>[snapshot.porakaneki,snapshot.omgurku].every(
      camp=>camp.exists&&camp.configReady&&camp.localesReady&&camp.combatDepsReady
    ); // Validate the actual network snapshots on Node's clock; software WebGL can starve page-side polling.
    let readiness=await campReadiness(); // Reuse this first snapshot for both diagnostics and the readiness assertion.
    console.log('Omgurku camp readiness on entry:',JSON.stringify(readiness));
    const readyDeadline=Date.now()+60000; // Bound a genuinely missing or still-loading camp network.
    try {
      while(!campsAreReady(readiness)&&Date.now()<readyDeadline){
        await new Promise(resolve=>setTimeout(resolve,1000));
        readiness=await campReadiness();
      }
      assert(campsAreReady(readiness),'both real camp networks must load config, locales and combat dependencies');
    }catch(error){
      console.error('Omgurku camp readiness timeout:',JSON.stringify(readiness));
      console.error('Browser page errors:',JSON.stringify(errors.slice(-12)));
      throw error; // Never turn an actual missing network into a green test.
    }
    const camps=await page.evaluate(zones=>{
      const pora=window.PorakanekiCamps,omg=window.OmgurkuCamps; // Read the real networks against generated layouts.
      pora.ensureWorldCamps();
      omg.ensureWorldCamps();
      const poraState=pora.debugSnapshot(),omgState=omg.debugSnapshot();
      const missing=zones.filter(id=>!window.Combat.deps.zoneLayouts.has(id)||!poraState.zones[id]||!omgState.zones[id]);
      const withoutOmgurkuCamp=zones.filter(id=>!(omgState.zones[id]?.smallCampCount>0)); // Report any map with no hunting camp.
      const overlap=zones.flatMap(id=>{
        const occupied=new Set(pora.reservedCampChunks(id)); // Compare reservations within each wilderness map.
        // The chiefs are never there in the same season and share one pad on purpose.
        const chief=pora.chiefReservation(id)?.site,size=window.WildernessChunks.constants.CHUNK_TILES; // Same span reservedCampChunks uses.
        if(chief)for(let y=Math.floor(chief.y/size);y<=Math.floor((chief.y+chief.h-1)/size);y++)
          for(let x=Math.floor(chief.x/size);x<=Math.floor((chief.x+chief.w-1)/size);x++)occupied.delete(x+','+y);
        return omg.reservedCampChunks(id).filter(key=>occupied.has(key)).map(key=>id+':'+key);
      });
      const splitChiefs=zones.filter(id=>{const a=pora.chiefReservation(id)?.site,b=omg.chiefReservation(id)?.site;return a&&b&&(a.x!==b.x||a.y!==b.y);});
      return {tribes:window.TribeCamps.list().map(t=>t.tribeId),missing,withoutOmgurkuCamp,overlap,splitChiefs,
        omgSmall:omgState.totalSmallCamps,poraSmall:poraState.totalSmallCamps,
        chiefs:[poraState.chiefZoneId,omgState.chiefZoneId]};
    },wildernessZones);
    assert.deepEqual(camps.tribes,['porakaneki','omgurku']);
    assert.deepEqual(camps.missing,[],'both tribe camp networks initialize on all four generated wilderness maps');
    assert.deepEqual(camps.withoutOmgurkuCamp,[],'every wilderness map keeps at least one Omgurku hunting camp');
    assert(Math.abs(camps.omgSmall-camps.poraSmall)<=4,`rival tribes get comparable hunting camps (${camps.omgSmall} Omgurku / ${camps.poraSmall} Porakaneki)`);
    assert.deepEqual(camps.overlap,[],'Omgurku hunting camps never share a stream chunk with Porakaneki camps');
    assert.deepEqual(camps.splitChiefs,[],'both chief camps use the same pad');
    assert(camps.chiefs.every(id=>wildernessZones.includes(id)),'both chief camps have wilderness maps');
    assert.notEqual(camps.chiefs[0],camps.chiefs[1],'the two chief camps are on different maps');
    logStage('Wilderness camp placement verified');

    console.log('Omgurku tribe: building the arena fighters');
    await page.evaluate(()=>window.DevSpawner.teleportToDevArena());
    await page.waitForFunction(()=>window.GridTileAccessors.getCurrentArea()==='map_dev_arena',null,{timeout:60000});
    await page.evaluate(()=>{window.__spawnTribeQa=async()=>{
      const deps=window.Combat.deps,cfg=await window.BanditCombat.loadGangConfig();
      const chunkSize=window.PorakanekiCamps.__test.streamChunkSizeTiles();
      const chunkCol=Math.floor(deps.player.x/deps.TILE/chunkSize),chunkRow=Math.floor(deps.player.y/deps.TILE/chunkSize);
      const centerCol=Math.max(chunkCol*chunkSize+1.5,Math.min(deps.player.x/deps.TILE,(chunkCol+1)*chunkSize-1.5));
      const centerRow=Math.max(chunkRow*chunkSize+1.5,Math.min(deps.player.y/deps.TILE,(chunkRow+1)*chunkSize-1.5));
      const spawn=async(tribeId,dx)=>{
        const x=(centerCol+dx)*deps.TILE,y=centerRow*deps.TILE;
        const entity=await window.BanditCombat.makeEntity({...cfg,speciesWeights:{[tribeId]:1},weaponShapePool:['hatchet'],rangedWeaponChanceByRank:{grunt:0,lieutenant:0,captain:0}},'grunt',0,x,y,{
          zoneId:'map_dev_arena',nameOverride:tribeId+' QA',
          defOverride:{weaponKey:'hatchet',weaponShapeKey:'hatchet'},
          extra:{homeX:x,homeY:y,state:'idle',isTribeHunter:true,tribeId,isPorakanekiHunter:tribeId==='porakaneki',porakanekiCampId:tribeId+'_qa_camp',_porakanekiPlannerControlled:true}});
        if(!entity?._banditToolHolder)throw new Error(`${tribeId} spawned without its ${entity?.def?.weaponKey||'hatchet'} holder`);
        entity.def.aggroRangePx=0;deps.hostileObjects.add(entity);return entity;
      };
      const omg=await spawn('omgurku',-0.4),pora=await spawn('porakaneki',0.4); // Start within hatchet reach so the smoke tests attack dispatch, not arena navigation.
      window.__tribeQa={omg,pora,sawMutualTargets:false,aiCalls:{omg:0,pora:0},toolCalls:{omg:0,pora:0},lastAi:{},aiErrors:[]}; // A game-loop catch must not turn an actual AI ReferenceError into a silent 12s visual-wait timeout. // Live counters distinguish a skipped hostile frame from a blocked melee decision.
      if (!window.__tribeQaObserverInstalled) {
        const originalAi=window.BanditCombat.updateCombatAI,originalToolMesh=window.BanditCombat.updateToolMesh; // Production implementations stay untouched; the browser QA only observes their dispatches.
        window.BanditCombat.updateCombatAI=function(actor,dt,target,...rest){
          const qa=window.__tribeQa;
          if(actor===qa?.omg||actor===qa?.pora) {
            const id=actor===qa.omg?'omg':'pora';
            qa.aiCalls[id]++;
            qa.lastAi[id]={dt,lastTargetIsRival:target===(id==='omg'?qa.pora:qa.omg),lastTargetIsPlayer:target===window.Combat?.deps?.player,atMs:performance.now()};
          }
          try { return originalAi.call(this,actor,dt,target,...rest); }
          catch(error) {
            if(actor===qa?.omg||actor===qa?.pora) {
              const id=actor===qa.omg?'omg':'pora';
              qa.aiErrors.push({actor:id,message:String(error),stack:String(error?.stack||'').slice(0,1800)}); // The failing actor, not a generic idle snapshot, now identifies the broken production helper.
            }
            throw error; // Preserve real game-loop exception semantics; the test observes without suppressing failures.
          }
        };
        window.BanditCombat.updateToolMesh=function(actor,...rest) {
          const qa=window.__tribeQa;
          if(actor===qa?.omg)qa.toolCalls.omg++;
          else if(actor===qa?.pora)qa.toolCalls.pora++;
          return originalToolMesh.call(this,actor,...rest);
        };
        const poseScale = window.HobunjiSpeciesPoseScale;
        const methods = Object.getOwnPropertyDescriptors(poseScale); // Preserve live readiness getters while observing placement.
        methods.transformPosePoint.value = function (point, options, cache) {
          const result = poseScale.transformPosePoint(point, options, cache);
          const qa = window.__tribeQa;
          if (qa && point === qa.omg._banditToolHolder?.position) {
            const { gripPose, gripToolKey, gripContext, speciesId, gender } = options;
            const percent = poseScale.canonicalPercentForPose(gripPose, gripToolKey, gripContext, gripPose?.mirrorBlend);
            const orbit = poseScale.measuredOrbit(options);
            const reach = cache?.gripPercentActive ? cache.gripReach : null;
            qa.mountedGrip = { percent, orbit, speciesId, gender, gripToolKey, gripContext,
              reach: reach ? JSON.parse(JSON.stringify(reach)) : null,
              yawRad: options.yawRad, originX: options.cx, originZ: options.cz };
          }
          return result;
        };
        window.HobunjiSpeciesPoseScale = Object.defineProperties({}, methods);
        window.__tribeQaObserverInstalled=true;
      }
      const poseScale = window.HobunjiSpeciesPoseScale;
      await poseScale.ensureCanonicalGripFrame(); // Exercise the normalized path even on a cold boot.
      const ref=omg.avatarRef;
      const rider=new THREE.Vector3(); // Reused during an observational wait for the real hostile tool-pose update.
      const toolPoseReady=()=>{
        ref.riderMount.riderFrame.updateWorldMatrix?.(true,false);
        ref.riderMount.riderFrame.getWorldPosition(rider);
        const holder=omg._banditToolHolder?.position;
        return !!holder && !!window.__tribeQa.mountedGrip?.percent && window.__tribeQa.toolCalls.omg>0
          && Math.hypot(holder.x-rider.x,holder.z-rider.z)<0.9;
      }; // The three-RAF heuristic was nondeterministic on software WebGL; accept the pose only after gameplay really updated it.
      const poseDeadline=performance.now()+12000; // Bounded browser wait; failures remain failures and report the real missing hostile update.
      while(!toolPoseReady()&&performance.now()<poseDeadline) {
        if(window.__tribeQa.aiErrors.length) throw new Error('Rival fighter AI failed before its tool pose was updated: '+JSON.stringify(window.__tribeQa.aiErrors.slice(0,3)));
        await new Promise(resolve=>requestAnimationFrame(resolve));
      }
      const toolHolder = omg._banditToolHolder;
      const holder = toolHolder?.position;
      const sample = window.__tribeQa.mountedGrip;
      let gripCheck = null; // Compare the rendered material point with its authored shoulder-relative position.
      if (sample?.percent && sample.orbit) {
        const { percent, orbit, speciesId, gender, gripToolKey, gripContext, yawRad, originX, originZ } = sample;
        const materialGrip = window.HobunjiHandToolGrips.primaryGripHolderPointForTool(gripToolKey, gripContext, { speciesId, gender });
        const floorY = ref.group.position.y - omg.halfHeight;
        const riderScale = Number(ref.riderMount.upper.scale.x) || 1;
        const sinkWorld = Number(omg._banditMountedSinkWorld) || 0;
        const signedAxis = axis => Math.max(-100, Math.min(100, percent[axis])) * orbit.radius / 100;
        const offset = new THREE.Vector3(signedAxis('x'), signedAxis('y'), signedAxis('z'))
          .applyAxisAngle(new THREE.Vector3(0, 1, 0), yawRad);
        // Observe the constrained pre-mount material point, not the unreachable
        // Cartesian corner. The independent orbit unit test verifies the arm projection.
        const materialPoint = sample.reach?.resolved || {x:orbit.center.x+offset.x,y:orbit.center.y+offset.y,z:orbit.center.z+offset.z};
        const expected = new THREE.Vector3(
          materialPoint.x - originX,
          materialPoint.y - floorY - sinkWorld,
          materialPoint.z - originZ,
        ).multiplyScalar(riderScale).add(rider);
        const actual = materialGrip && toolHolder.localToWorld(new THREE.Vector3(materialGrip.x, materialGrip.y, materialGrip.z));
        gripCheck = { expected: expected.toArray(), actual: actual?.toArray(), error: actual?.distanceTo(expected),
          radius: orbit.radius, percent, riderScale, reach:sample.reach };
      }
      return {omg:!!omg,pora:!!pora,species:omg.rosterRecord?.appearance?.speciesId,compound:!!ref.riderMount,
        areaIds:[omg.areaId,pora.areaId],activeArea:window.GridTileAccessors.getCurrentArea(),
        aiCalls:window.__tribeQa.aiCalls,toolCalls:window.__tribeQa.toolCalls,
        aiFrozen:window.DevTestingSwitchbox?.flags?.noNpcBehavior===true||window.DevInspectTools?.enemiesFrozen?.()===true,
        isProne:[!!omg.prone,!!pora.prone],knockback:[omg.knockbackT,pora.knockbackT],
        poseReady:toolPoseReady(),lastAi:window.__tribeQa.lastAi,
        enemyClass:omg.enemyClass,backChildren:ref.backPlane.children.length,
        holderToRider:holder?Math.hypot(holder.x-rider.x,holder.z-rider.z):null,
        gripCheck,
        openingBudgets:[omg,pora].map(c=>({max:c.def.maxStamina,cost:c.def.attackStaminaCost})), // Capture the real spawn-time budget before combat; diagnostics catch impossible attack costs immediately.
        live:window.HobunjiOmgurkuSpecies.debugSnapshot().liveCount};
    };});
    // Retry if a world reset removes the fighters while the smoke is running.
    const explainStall=async(stage,error)=>{ // A bare "Timeout exceeded" says nothing about WHY the fighters never fought.
      const state=await page.evaluate(()=>{const {omg,pora}=window.__tribeQa||{},live=window.Combat.deps.hostileObjects,T=window.Combat.deps.TILE;
        const pick=(e,rival)=>{if(!e)return null;
          const slot=window.BanditCombat?.attackSlots?.find?.(s=>s.bandit===e);
          const queued=window.BanditCombat?.queueRings?.find?.(s=>s.bandit===e);
          const alignment=rival?window.Combat?.attackAlignmentStep?.(e,rival,0):null; // Read-only probe: zero dt cannot rotate the actor during a diagnostic snapshot.
          const rivalSlots=window.BanditCombat?.attackSlots?.filter?.(s=>s.target===rival)||[];
          const qa=window.__tribeQa,id=e===qa?.omg?'omg':'pora';
          return {state:e.state,hp:e.health+'/'+e.maxHealth,inHostileSet:live.has(e),avatarAttached:!!e.avatarRef?.group?.parent,
            areaId:e.areaId,isBandit:e.isBandit,prone:!!e.prone,knockbackT:e.knockbackT,ledgeFall:!!e._knockbackLedgeFall,
            isPlayerTarget:e.targetPlayer===window.Combat?.deps?.player,hasPlayerLock:!!e.targetPlayer,aiCalls:qa?.aiCalls?.[id],
            toolCalls:qa?.toolCalls?.[id],lastAi:qa?.lastAi?.[id],
            hasWeaponHolder:!!e._banditToolHolder,targetsRival:e._chunkCombatTarget===rival,attackBusy:!!e._enemyAttackBusyLastFrame,
            stamina:e.stamina,staminaCost:e.def?.attackStaminaCost,cooldown:e.attackCooldownT,retreat:e.retreatT,comboStep:e._banditComboIndex,
            stagedAction:!!e._banditAction,rangeTiles:+(Number(e.def?.attackRangePx||0)/T).toFixed(2),
            distanceToRival:rival?+(Math.hypot(e.x-rival.x,e.y-rival.y)/T).toFixed(2):null,x:+(e.x/T).toFixed(2),y:+(e.y/T).toFixed(2),
            tactic:e._banditTactic,enemyLoadoutKind:e.enemyLoadoutKind,standoffTiles:e.def?.banditStandoffMaxTiles,
            loadout:e.def?.banditAbilityLoadout,hasMeleeSlot:!!slot,sector:slot?.sector??null,queueRing:queued?.ringIndex??null,
            competingSlots:rivalSlots.map(s=>s.bandit?.id||s.bandit?.name||'?'),npcDuel:!!e._npcDuel,
            facing:Number(e.facing?.toFixed?.(3)),toward:rival?Number(Math.atan2(rival.y-e.y,rival.x-e.x).toFixed(3)):null,
            alignment:alignment?{eligible:alignment.eligible,aligned:alignment.aligned,desiredFacing:alignment.desiredFacing,deltaRad:alignment.deltaRad}:null,
            otherCombatTarget:e.targetPlayer===rival};};
        return {omg:pick(omg,pora),pora:pick(pora,omg),area:window.GridTileAccessors.getCurrentArea(),hostiles:live.size,
          noNpcBehavior:window.DevTestingSwitchbox?.flags?.noNpcBehavior===true,
          devEnemiesFrozen:window.DevInspectTools?.enemiesFrozen?.()===true,
          gameStarted:window.__hobunjiGameStarted===true};}).catch(()=>null);
      return new Error(`${error.message}\n[${stage}] fighter state at timeout: ${JSON.stringify(state)}`); // New Error: a mutated message would not show in the already-captured stack that console.error prints.
    };
    const discardStalledPair=async()=>{ // A timed-out pair must not crowd or consume attack slots during a retry.
      await page.evaluate(()=>{
        const qa=window.__tribeQa;
        if(!qa)return;
        for(const entity of [qa.omg,qa.pora]){
          if(!entity)continue;
          window.Combat.deps.hostileObjects.delete(entity);
          window.BanditCombat.discardEntity(entity);
        }
        delete window.__tribeQa;
      });
    };
    let fought=false,spawned=null,fight=null;
    try{
      for(let attempt=0;attempt<3&&!fought;attempt++){
        spawned=await page.evaluate(()=>window.__spawnTribeQa());
        if(spawned.holderToRider==null)continue; // Wiped between spawn and measurement.
        assert(spawned.omg&&spawned.pora,'both tribe hunters build through BanditCombat');
        assert(spawned.areaIds.every(id=>id===spawned.activeArea),'arena actors must be registered in the same area as updateHostiles: '+JSON.stringify(spawned.areaIds)+' vs '+spawned.activeArea);
        assert(!spawned.aiFrozen,'tribe duel cannot run while a dev AI-freeze setting is enabled');
        assert(spawned.openingBudgets.every(({max,cost})=>Number.isFinite(max)&&Number.isFinite(cost)&&cost>0&&max>=cost*2),
          'tribe duelists must spawn with capacity for two opening attacks: '+JSON.stringify(spawned.openingBudgets)); // Fail before three 30s timeouts when stamina scaled below a weapon cost.
        assert.equal(spawned.species,'omgurku');
        assert(spawned.compound,'Omgurku hostile keeps a compound rider+quadruped avatar');
        assert.equal(spawned.enemyClass,'omgurku-hunter');
        assert.equal(spawned.backChildren,0,'no rigid back plane is extracted from the compound');
        assert(spawned.poseReady,`Omgurku must receive a real hostile-frame tool update before its rider weapon is validated (tool ticks ${JSON.stringify(spawned.toolCalls)}, AI ticks ${JSON.stringify(spawned.aiCalls)}, distance ${spawned.holderToRider})`);
        assert(spawned.holderToRider<0.9,`Omgurku weapon stays at the mounted rider (${spawned.holderToRider})`);
        assert(spawned.gripCheck?.radius>0, 'mounted Omgurku must derive an orbit from the two shoulder targets');
        assert(spawned.gripCheck.reach?.armLength>0 && spawned.gripCheck.reach.resolvedLength<=spawned.gripCheck.reach.armLength+1e-8,
          'mounted grip projection must obey the owning arm length');
        assert(Number.isFinite(spawned.gripCheck.error)&&spawned.gripCheck.error<0.02,
          'mounted weapon material grip must follow the authored orbit in saddle space: '+JSON.stringify(spawned.gripCheck));
        let outcome;
        try{
          const result=await page.waitForFunction(()=>{
            const qa=window.__tribeQa; // Track engagement even if a hit breaks targeting.
            const {omg,pora}=qa,live=window.Combat.deps.hostileObjects;
            if(!live.has(omg)||!live.has(pora))return {wiped:true};
            qa.sawMutualTargets ||= omg._chunkCombatTarget===pora&&pora._chunkCombatTarget===omg;
            const hit=omg.health<omg.maxHealth||pora.health<pora.maxHealth;
            return qa.sawMutualTargets&&hit&&{neutral:[omg._porakanekiPlannerControlled,pora._porakanekiPlannerControlled],health:[omg.health,pora.health]};
          },null,{timeout:30000}); // Sample every frame so short-lived targeting still counts.
          outcome=await result.jsonValue();
        }catch(error){
          const stall=await explainStall('waiting for rival targeting and damage (attempt '+(attempt+1)+'/3)',error);
          if(attempt===2)throw stall; // A reproducible no-hit duel is still a genuine regression.
          console.warn(stall.message); // Retain the full combat readiness snapshot for CI debugging.
          await discardStalledPair(); // Rebuild only the duel; leave the generated world and real combat system intact.
          continue;
        }
        if(outcome.wiped){await discardStalledPair();continue;}
        fought=true;
        fight=outcome;
      }
      assert(fought,'the two tribe hunters spawn armed, engage and trade a hit within three spawn attempts');
    }finally{
      await page.evaluate(()=>{
        window.__hobunjiGameRenderer.render=window.__tribeRestoreRender;
        delete window.__tribeRestoreRender;
      }).catch(()=>{});
    }
    logStage('First hit landed');
    if(SHOTS){
      await page.evaluate(()=>{for(const id of ['ob-overlay','save-startup-gate'])document.getElementById(id)?.style.setProperty('display','none');if(window.Combat.deps.playerMesh)window.Combat.deps.playerMesh.visible=false;}); // Review-only: reveal the fighters under the new-world overlay and behind the player.
      await page.screenshot({path:path.join(SHOTS,'tribe-fight.png')});
    }
    assert.deepEqual(fight.neutral,[true,true],'tribe-vs-tribe fighting keeps both neutral to the player');
    const removed=await page.evaluate(()=>{
      const {omg,pora}=window.__tribeQa;
      const before=window.HobunjiOmgurkuSpecies.debugSnapshot().liveCount; // Discard the still-live compound immediately after combat.
      for(const entity of [omg,pora]){window.Combat.deps.hostileObjects.delete(entity);window.BanditCombat.discardEntity(entity);}
      delete window.__tribeQa;
      return {before,after:window.HobunjiOmgurkuSpecies.debugSnapshot().liveCount};
    });
    assert.equal(removed.after,removed.before-1,'discarding the hostile releases its compound avatar');
    assert.deepEqual(errors.slice(baseline),[],'tribe spawning, fighting and cleanup raise no exceptions');
    console.log('Omgurku tribe browser smoke passed',JSON.stringify({fight,camps}));
  }finally{await closeBounded(browser);server.close();}
})().catch(error=>{console.error(error);server.close();process.exitCode=1;}).finally(exitWithResult);
