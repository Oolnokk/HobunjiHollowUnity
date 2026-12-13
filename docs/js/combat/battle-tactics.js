// Character-scoped battle tactic selection and bounded local combat sessions.
(() => {
  'use strict';
  const TACTICS = Object.freeze({
    vault: Object.freeze({label:'Vault',description:'Pole haft · vault upward; a downward strike transfers the fall impact.',implemented:true}),
    beastTrap: Object.freeze({label:'Beast Trap',description:'Immobilize a grounded enemy and turn prevented knockback into bladed collision damage.',implemented:true}),
    hook: Object.freeze({label:'Hook',description:'Hooked weapon head · catch a weaker enemy, then Action 1 sweeps them away.',implemented:true}),
    quickThrow: Object.freeze({label:'Quick-throw',description:'One-handed throwable weapon · automatic ranged headshot; half melee damage until the offhand weapon returns in 10 seconds.',implemented:true}),
  });
  const UNLOCK_ITEMS = Object.freeze({
    beastTrap:Object.freeze({key:'battleTacticBeastTrap',label:'Beast Trap',icon:'🪤',cat:'material',source:'General Store',verb:'Use',sellPrice:90}),
    vault:Object.freeze({key:'battleTacticVaultScroll',label:'Monastic Technique: Vault',icon:'📜',cat:'scroll',source:'Rare Slagothim caravan stock',verb:'Read',sellPrice:120}),
    hook:Object.freeze({key:'battleTacticHookScroll',label:'Technique: Hook',icon:'📜',cat:'scroll',source:'Gullet Fish',verb:'Read',sellPrice:120}),
    quickThrow:Object.freeze({key:'battleTacticQuickThrowScroll',label:'Technique: Quick-throw',icon:'📜',cat:'scroll',source:'Buried chests or Gullet Fish',verb:'Read',sellPrice:120}),
  }); // These unique consumables are deliberately outside the ordinary technique-manual pools.
  const POLE = new Set(['bshuakauitl','fishingspear','spear','hachututorchstaff']); // Shaft donors determine pole eligibility.
  const HOOKED = new Set(['hatchet','grappleflail']); // Only a hooked head confers this trait on a modular weapon.
  const TRAP = Object.freeze({radiusTiles:0.48,armedS:20,heldS:5}); // Provisional bounded trap tuning; no additional global frame loop.
  const QUICK_THROW_WINDUP_S = .22, QUICK_THROW_STRIKE_S = .10, QUICK_THROW_FOLLOW_S = .18, QUICK_THROW_RETRIEVE_S = .32; // Offhand-only gesture timeline in simulation seconds.
  const QUICK_THROW_RECOVERY_S = 10; // Simulation-time replacement delay; independent of loadout and area transitions.
  let quickThrow = null; // One local offhand replacement session, never a per-enemy timer.
  let deps = null, vault = null, trap = null, hook = null, lastEvent = null; // Hook owns at most one transient live actor.
  let pendingFall = null, resolvingTrapImpact = false; // Defer self-impact until native landing has completed; suppress recursive trap impacts.
  function init(injected) { deps = injected; window.AuthoredFurniture?.load?.('beastTrap'); } // Warm the authored furniture cache before the first deployment.
  function shapes(key, definition) {
    const modular = window.ModularWeapons?.decode?.(key);
    if (modular) {
      const cfg = window.ModularWeapons.getConfig();
      return {shaft:cfg?.shafts?.[modular.shaft]?.sourceShape, head:cfg?.heads?.[modular.head]?.sourceShape};
    }
    const shape = definition?.shapeKey || definition?.sourceShape || String(key||'').replace(/_(nativeCopper|lowTinBronze|tinBronze|highTinBronze|arsenicalBronze|leadedBronze)$/,'');
    return {shaft:shape,head:shape};
  }
  function traits(key, definition) {
    const {shaft,head}=shapes(key,definition);
    return {pole:POLE.has(String(shaft||'').toLowerCase()),hooked:HOOKED.has(String(head||'').toLowerCase()),
      throwable:definition?.slots?.includes('ranged')===true && window.HobunjiHandToolGrips?.isDualWieldWeapon?.(shaft||key)===true};
  }
  function eligibility(id,key=deps?.currentWeaponKey?.()) {
    if(!TACTICS[id]||!key)return false;
    const t=traits(key,deps?.getWeaponDefinition?.(key));
    return id==='vault'?t.pole:id==='hook'?t.hooked:id==='quickThrow'?t.throwable:true;
  }
  function quickThrowOffhandMissing(key=deps?.currentWeaponKey?.()) {
    return quickThrow?.phase==='away' && quickThrow.actor===deps?.getPlayer?.() && quickThrow.key===key;
  }
  function meleeDamageMultiplier(actor) {
    return quickThrow?.phase==='away' && quickThrow.actor===actor && actor ? .5 : 1;
  }
  function quickThrowGesture() {
    const s=quickThrow;
    if(!s||s.actor!==deps.getPlayer()||s.key!==deps.currentWeaponKey()||s.area!==deps.getCurrentArea())return null;
    // The long ordinary recovery has no pose work, even when sync runs for both hands.
    if(s.phase==='away'&&s.remaining<=QUICK_THROW_RECOVERY_S-QUICK_THROW_FOLLOW_S&&s.remaining>QUICK_THROW_RETRIEVE_S)return null;
    if(deps.canActivate?.()!==true)return null;
    if(s.phase==='release')return {from:'windup',to:'strike',t:1};
    if(s.phase==='windup'){
      if(s.elapsed<QUICK_THROW_WINDUP_S)return {from:'neutral',to:'windup',t:s.elapsed/QUICK_THROW_WINDUP_S};
      return {from:'windup',to:'strike',t:Math.min(1,(s.elapsed-QUICK_THROW_WINDUP_S)/QUICK_THROW_STRIKE_S)};
    }
    const away=QUICK_THROW_RECOVERY_S-s.remaining;
    if(away<QUICK_THROW_FOLLOW_S)return {from:'strike',to:'neutral',t:away/QUICK_THROW_FOLLOW_S};
    if(s.remaining<=QUICK_THROW_RETRIEVE_S){
      // Reach back and return to neutral with an empty hand before the replacement appears.
      const t=1-s.remaining/QUICK_THROW_RETRIEVE_S;
      return t<.5?{from:'neutral',to:'windup',t:t*2}:{from:'windup',to:'neutral',t:(t-.5)*2};
    }
    return null;
  }
  function clearQuickThrow(reason) {
    const key=quickThrow?.key;
    quickThrow=null;
    lastEvent={kind:reason,key};
    deps.refreshQuickThrowVisual?.();
  }
  function startQuickThrow(actor) {
    if(quickThrow||typeof deps.launchQuickThrow!=='function')return false;
    const key=deps.currentWeaponKey();
    quickThrow={actor,key,area:deps.getCurrentArea(),phase:'windup',elapsed:0,remaining:0};
    lastEvent={kind:'quick-throw-windup',key};
    return true;
  }
  function tickQuickThrow(dt) {
    const s=quickThrow;
    if(!s)return;
    if(s.actor!==deps.getPlayer()||s.actor.health<=0||s.actor._downed){clearQuickThrow('quick-throw-interrupted');return;}
    if(s.phase==='windup'){
      if(selected()!=='quickThrow'||s.area!==deps.getCurrentArea()||s.key!==deps.currentWeaponKey()||deps.canActivate?.()!==true){
        clearQuickThrow('quick-throw-interrupted');return;
      }
      if(!Number.isFinite(dt)||dt<=0)return;
      s.elapsed+=dt;
      if(s.elapsed+1e-6<QUICK_THROW_WINDUP_S+QUICK_THROW_STRIKE_S)return;
      s.phase='release'; // The synchronous launch samples the final offhand strike matrix before hiding it.
      if(deps.launchQuickThrow(s.key)!==true){
        clearQuickThrow('quick-throw-missed-launch');deps.showToast?.('Quick-throw unavailable');return;
      }
      s.phase='away';s.remaining=QUICK_THROW_RECOVERY_S;
      lastEvent={kind:'quick-throw',key:s.key};
      deps.refreshQuickThrowVisual?.();
      return; // Recovery begins on the actual release frame, not on input.
    }
    if(s.phase!=='away'||!Number.isFinite(dt)||dt<=0)return;
    s.remaining-=dt;
    if(s.remaining<=1e-6)clearQuickThrow('quick-throw-retrieved');
  }
  function available(id){return TACTICS[id]?.implemented===true;}
  function isUnlocked(id){return available(id)&&window.TechniqueScrolls?.isBattleTacticUnlocked?.(id)===true;}
  function selected() { const id=deps?.getGearInventory?.()?.battleTactic; return isUnlocked(id)?id:null; }
  function assign(id) {
    const gear=deps?.getGearInventory?.();
    if(!gear || (id!==null && !isUnlocked(id)))return false;
    if(id!=='hook'&&hook)releaseHook('tactic-changed');
    gear.battleTactic=id; deps.saveGearInventory?.(); return true;
  }
  function renderControls(parent) {
    if(!parent||!deps?.getGearInventory?.())return;
    const row=document.createElement('section');row.className='loadout-slot';
    const title=document.createElement('h3');title.textContent='Battle Tactic';row.appendChild(title);
    const picker=document.createElement('select');picker.setAttribute('aria-label','Battle tactic');
    for(const id of [null,...Object.keys(TACTICS).filter(available)]) {
      const option=document.createElement('option');option.value=id||'';
      option.textContent=id?TACTICS[id].label+(isUnlocked(id)?'':' — Locked: '+UNLOCK_ITEMS[id].source):'None';
      option.disabled=!!id&&!isUnlocked(id);picker.appendChild(option);
    }
    const info=document.createElement('p');info.className='loadout-slot-combo-note';
    function sync(){const id=selected();picker.value=id||'';info.textContent=id?TACTICS[id].description+(eligibility(id)?'':' — incompatible equipped weapon'):'Tap the combat input with a melee weapon drawn.';}
    picker.addEventListener('change',()=>{assign(picker.value||null);sync();});
    row.appendChild(picker);row.appendChild(info);sync();parent.appendChild(row);
  }
  function validVault(actor) {
    if(!vault||vault.actor!==actor)return null;
    if(vault.area!==deps.getCurrentArea()||actor.health<=0){vault=null;return null;}
    return vault;
  }
  function startVault(actor) {
    if(validVault(actor))return false;
    const key=deps.currentWeaponKey();
    const height=deps.getVaultHeight?.(key);
    if(!Number.isFinite(height)||height<=0)return false;
    const state={actor,area:deps.getCurrentArea(),height,peakY:-Infinity,attack:null,downward:false,hit:null,landingY:null,transferred:false};
    if(!window.PlayerJump?.startVault?.(height,state))return false;
    vault=state;lastEvent={kind:'vault-start',height};
    return true;
  }
  function noteVaultHeight(actor,y){const s=validVault(actor);if(s&&Number.isFinite(y))s.peakY=Math.max(s.peakY,y);}
  function attackStarted(actor,action,pitch) {
    const s=validVault(actor);
    if(!s||s.attack||s.landingY!==null)return;
    s.attack=action;if(!s.transferred)s.downward=Number(pitch)<-0.12; // Deliberate downward aim; a near-horizontal swing is not a dive.
    lastEvent={kind:'vault-attack',downward:s.downward};
  }
  function vaultGravity(actor,flight,dt){
    const s=validVault(actor);
    if(!s||flight.vault!==s||s.attack||actor.prone)return 1;
    if(flight.vy>0)return 1; // Native fast launch; low gravity applies at the apex.
    flight.vaultHoverS=(flight.vaultHoverS||0)+dt;
    return flight.vaultHoverS<0.9?0.08:1;
  }
  function takeVaultForLunge(actor,pitch) {
    const s=validVault(actor);
    if(!s||actor.prone||actor._freeJump?.vault!==s)return null;
    const y=actor._freeJump.feetY;
    if(!Number.isFinite(y))return null;
    if(!s.attack)s.downward=Number(pitch)<-0.12; // Existing combo/quick attack starts movement before registering the stage.
    s.transferred=true;noteVaultHeight(actor,y);
    window.PlayerJump.reset();
    return {y,downward:s.downward};
  }
  function noteHit(actor,target,opts,amount,knockback) {
    const s=validVault(actor);
    if(!s||!s.downward||!s.attack||s.strikeDone||s.hit||!target||opts?.ranged||opts?.environmentalImpact)return;
    s.hit=target; // First accepted victim owns the collision; a cleave cannot multiply one fall.
  }
  function finishVault(actor,s) {
    if(vault!==s||s.landingY===null||s.downward&&!s.strikeDone)return;
    vault=null;
    if(!s.downward||s.hit)return;
    const drop=Math.max(0,s.peakY-s.landingY);
    if(drop>0)pendingFall={actor,drop,area:s.area};
    lastEvent={kind:'vault-miss',drop};
  }
  function attackFinished(actor,action) {
    const s=validVault(actor);
    if(!s||s.attack!==action||s.strikeDone)return;
    s.strikeDone=true;
    if(s.downward&&s.hit) {
      const target=s.hit;const ground=deps.getGroundY?.(target.x,target.y);
      const drop=Math.max(0,s.peakY-(Number.isFinite(ground)?ground:s.launchY));
      if(target.health>0&&(target.areaId==null||target.areaId===s.area)&&drop>0)deps.resolveFall?.(target,drop,true);
      lastEvent={kind:'vault-hit',target:target.id||target.name||null,drop};
    }
    finishVault(actor,s);
  }
  function vaultLanding(actor,y) {
    const s=validVault(actor);
    if(!s)return false;
    s.landingY=y;
    if(!s.attack)s.strikeDone=true; // A movement-only handoff cannot leave an unresolved strike forever.
    const dive=s.downward;
    finishVault(actor,s);
    return dive; // A dive owns its cliff impact; ordinary falls continue through the native solver.
  }
  function cancelVault(actor){if(vault?.actor===actor)vault=null;}
  function disposeTrap(){
    if(!trap)return;
    trap.visual?.parent?.remove?.(trap.visual);
    trap.visual?.traverse?.(node=>{node.geometry?.dispose?.();node.material?.dispose?.();});
    trap=null;
  }
  function grounded(c){return !c.onBranch&&!c.onPerch&&!c.climbing&&!c._cliffClimb&&!c._knockbackLedgeFall&&!c.tzatzulCapturedBy&&!c._denHidden&&!c._downed&&!c.isCompanion&&!c.banditCompanion&&!c.def?.isFlyingSpecies&&c.health>0;}
  const HOOK_LUNGE_S = .24; // Uses the existing combat lunge solver, not a teleport.
  const HOOK_REACH_TILES = .9; // Contact allowance after the one-tile lunge; no distant capture.
  function weakHookTarget(c) {
    if (!c || !grounded(c) || trap?.target===c || c._deathTransitionStarted || c.combatTutorialTarget || c._attachment || c._inCutscene || c._festivalDuel
        || c.dodging || c._enemyDodge || c.isDenMother || c.veteran || c.isHarlyaoLich
        || c.isGhoulShadowknight || c.mineWyrmWitchType || c.maskboundTroop || c.enemyClass==='harlyao-lich' || c.lichType) return false;
    if (c.isBandit) {
      const species = String(c.avatarRef?.speciesId || c.speciesId || '').toLowerCase();
      if (c.isMinion || c.ruinSkeletonTheme) return true;
      if (c.isMineGhoul || species === 'ghoul') return true;
      return c.enemyClass === 'bandit' && c.banditRank !== 'lieutenant' && c.banditRank !== 'captain';
    }
    if (c.def?.swarm || !c.creatureKey) return false;
    const size = deps?.creatureSize?.(c);
    return size === 'small' || size === 'medium';
  }
  let hookFlight=null; // At most one detached live actor in flight; capture cannot start again until it lands.
  function hookOwnsMovement(c) { return !!c && (hook?.target===c||hookFlight?.target===c); }
  function hookOwnsAttacks(){return !!hook?.target;}
  function finishHookFlight(reason,hit=null){
    const s=hookFlight;if(!s)return false;hookFlight=null; // Release movement before collision damage can reenter death cleanup.
    deps.finishHookFlight?.(s,reason,hit);
    lastEvent={kind:'hook-throw-end',reason,target:s.target.id||null,traveled:s.traveled,remaining:Math.max(0,s.distance-s.traveled),other:hit?.actor?.id||null};return true;
  }
  function releaseHook(reason = 'released', target = null) {
    const session = hook;
    if (!session || (target && session.target !== target)) return target&&hookFlight?.target===target?finishHookFlight(reason):false;
    hook = null; // Release authority before damage/death callbacks can reenter.
    session.throwAction?.cancel?.();
    if (session.target) deps.releaseHookTarget?.(session.target, session.lastSafe, reason);
    lastEvent = {kind:'hook-release',reason,target:session.target?.id||null};
    return true;
  }
  function startHook(actor) {
    if (hook||hookFlight)return false; // Q cannot drop the captive or launch another while one is airborne.
    const key = deps.currentWeaponKey();
    const tile = deps.TILE || 64;
    if (!deps.startHookLunge?.(tile, HOOK_LUNGE_S)) return false;
    hook = {actor,key,area:deps.getCurrentArea(),target:null,remaining:HOOK_LUNGE_S+.2,lastSafe:null,throwAction:null,releasePending:false};
    lastEvent = {kind:'hook-lunge'};
    return true;
  }
  function tickHook(dt,area) {
    tickHookFlight(dt,area);
    const session = hook;
    if (!session) return;
    if (session.area !== area || session.actor.health <= 0 || session.actor.prone || session.actor.dodging
        || deps.currentWeaponKey() !== session.key || deps.hookEquipmentActive?.() !== true) {
      releaseHook('interrupted');return;
    }
    if (session.target) {
      if (session.target.health <= 0 || session.target._deathTransitionStarted || session.target.areaId !== area)
        releaseHook('target-lost');
      return;
    }
    session.remaining -= Math.max(0,dt);
    if (session.actor.lunging && session.remaining > 0) return;
    const target = deps.findHookTarget?.(HOOK_REACH_TILES * (deps.TILE || 64), weakHookTarget);
    if (!weakHookTarget(target) || target.areaId !== area || deps.captureHookTarget?.(target) !== true) {
      releaseHook('miss');return;
    }
    session.target = target;
    deps.cancelHookAttackInputs?.(); // Disarm any press or alignment buffered before capture.
    session.lastSafe = {x:target.x,y:target.y}; // Release uses the most recent valid ground footprint.
    lastEvent = {kind:'hook-caught',target:target.id||target.name||null};
  }
  function startHookThrow(){
    const s=hook;
    if(!s?.target||s.throwAction||s.releasePending||deps.canActivate?.()!==true)return false;
    // The staged action owns the animation/strike clock; release is sampled after the final weapon transforms.
    const action=deps.startHookThrowAction?.(s.key,stats=>{
      if(hook===s){s.throwStats=stats;s.releasePending=true;}
    },()=>{if(hook===s&&!s.releasePending)s.throwAction=null;});
    if(!action||action.cancelled)return false;
    s.throwAction=action;lastEvent={kind:'hook-throw-windup'};return true;
  }
  function hookVisualTick() {
    const s=hook;
    if(!s?.target)return;
    const target=s.target;
    if(s.area!==deps.getCurrentArea()||deps.hookEquipmentActive?.()!==true||deps.currentWeaponKey()!==s.key||s.actor.health<=0||target.health<=0){releaseHook('interrupted');return;}
    const anchor=deps.getHookHead?.(s.key);
    if(!anchor||![anchor.x,anchor.y,anchor.z].every(Number.isFinite)){releaseHook('head-lost');return;}
    const tile=deps.TILE||64,x=anchor.x*tile,y=anchor.z*tile;
    target.x=x;target.y=y;
    if((!s.lastSafe||Math.hypot(x-s.lastSafe.x,y-s.lastSafe.y)>.08*tile)&&deps.safeHookGround?.(target,x,y))s.lastSafe={x,y};
    if(deps.presentHookTarget?.(target,anchor)!==true){releaseHook('pose-lost');return;}
    if(!s.releasePending)return;
    const stats=s.throwStats,aim=stats?.aim;
    const len=Math.hypot(aim?.x||0,aim?.z||0);
    const distance=Number(stats?.distance);
    if(!(len>1e-5)||!(distance>0)||!Number.isFinite(distance)){releaseHook('invalid-throw');return;}
    const flight={target,area:s.area,stats,distance,traveled:0,elapsed:0,duration:Math.max(.32,Math.min(1.3,distance/tile/7)),dirX:aim.x/len,dirY:aim.z/len,
      start:{x:anchor.x,y:anchor.y,z:anchor.z},point:{x:anchor.x,y:anchor.y,z:anchor.z},peakY:anchor.y,lastSafe:s.lastSafe};
    hook=null;hookFlight=flight; // Presentation/AI ownership transfers atomically at the strike.
    if(deps.beginHookFlight?.(flight)!==true){finishHookFlight('pose-lost');return;}
    lastEvent={kind:'hook-thrown',distance,target:target.id||null};
  }
  function tickHookFlight(dt,area){
    const s=hookFlight;if(!s)return;
    if(s.area!==area||s.target.health<=0||s.target._deathTransitionStarted){finishHookFlight('interrupted');return;}
    if(!Number.isFinite(dt)||dt<=0)return;
    const tile=deps.TILE||64,old=s.elapsed;s.elapsed=Math.min(s.duration,old+dt);
    const t=s.elapsed/s.duration,range=s.distance/tile;
    const next={x:s.start.x+s.dirX*range*t,z:s.start.z+s.dirY*range*t,
      y:s.start.y+Math.sin(Math.PI*t)*Math.min(.85,range*.15)+(Number(s.stats.aim.y)||0)*range*t*.35};
    // At the end of travel, descend to the destination's real terrain height.
    const floor=deps.getGroundY?.(next.x*tile,next.z*tile);
    if(Number.isFinite(floor))next.y=next.y*(1-t*t*t)+ (floor+(s.stats.radius||.2))*t*t*t;
    const hit=deps.sweepHookFlight?.(s,s.point,next);
    const fraction=hit?Math.max(0,Math.min(1,Number(hit.t)||0)):1;
    const point={x:s.point.x+(next.x-s.point.x)*fraction,y:s.point.y+(next.y-s.point.y)*fraction,z:s.point.z+(next.z-s.point.z)*fraction};
    s.traveled+=Math.hypot(point.x-s.point.x,point.z-s.point.z)*tile;
    s.point=point;s.peakY=Math.max(s.peakY,point.y);s.target.x=point.x*tile;s.target.y=point.z*tile;
    if(deps.safeHookGround?.(s.target,s.target.x,s.target.y))s.lastSafe={x:s.target.x,y:s.target.y};
    if(deps.presentHookFlight?.(s,Math.max(0,(s.elapsed-old)*fraction))!==true){finishHookFlight('pose-lost');return;}
    if(hit){finishHookFlight('collision',hit);return;}
    if(t>=1)finishHookFlight('landed');
  }
  function makeTrapVisual(x,y,z){
    const scene=deps.getActiveScene?.(),asset=window.AuthoredFurniture?.peek?.('beastTrap');
    if(!scene||!asset||!window.AuthoredFurniture?.buildGroup||!window.FurniturePuzzleRuntime?.applyMechanism)return null;
    const group=window.AuthoredFurniture.buildGroup(asset,0xaa8050);
    group.position.set(x,y,z);scene.add(group);
    // Use the existing authored OFF/ON transform player without registering a transient combat
    // deployable as a map puzzle or subscribing it to unrelated puzzle channels.
    const data=group.userData;
    data.puzzleRestTransform={position:group.position.clone(),quaternion:group.quaternion.clone(),scale:group.scale.clone()};
    data.puzzlePartMeshes=data.meshById;
    window.FurniturePuzzleRuntime.applyMechanism(group,0);
    return group;
  }
  function updateTrapVisual(dt){
    if(!trap?.target||!trap.visual||trap.visualProgress>=1)return;
    const duration=trap.visual.userData.furniturePuzzle?.motion?.durationSeconds||.12;
    trap.visualProgress=Math.min(1,trap.visualProgress+Math.max(0,dt)/duration);
    window.FurniturePuzzleRuntime?.applyMechanism?.(trap.visual,trap.visualProgress);
  }
  function startTrap(actor){
    if(trap)return false; // One live trap until it expires; avoid unbounded deployable accumulation.
    const tile=deps.TILE||64, angle=Number(actor.angle)||0;
    const x=actor.x+Math.cos(angle)*tile*.65,y=actor.y+Math.sin(angle)*tile*.65;
    const ground=deps.getGroundY?.(x,y);
    if(!Number.isFinite(ground)||deps.canPlaceTrap?.(x,y)!==true)return false;
    const visual=makeTrapVisual(x/tile,ground,y/tile);
    if(deps.getActiveScene?.()&&!visual)return false; // Never arm an invisible trap while art is loading or unavailable.
    trap={area:deps.getCurrentArea(),x,y,ground,remaining:TRAP.armedS,target:null,visual,visualProgress:0};
    lastEvent={kind:'trap-deployed',x,y};return true;
  }
  function tick(dt,area) {
    tickQuickThrow(dt);
    tickHook(dt,area);
    if(pendingFall){const p=pendingFall;pendingFall=null;if(p.area===area&&p.actor.health>0)deps.resolveFall?.(p.actor,p.drop,false);}
    if(vault&&(!validVault(vault.actor)||(vault.landingY===null&&(!vault.transferred?vault.actor._freeJump?.vault!==vault:!vault.actor.lunging&&!Number.isFinite(vault.actor.lungeFlightWorldY)))))vault=null;
    if(!trap)return;
    if(trap.area!==area||!Number.isFinite(dt)||trap.target&&(trap.target.health<=0||trap.target.areaId!==area)){disposeTrap();return;}
    updateTrapVisual(dt);
    trap.remaining-=Math.max(0,dt);if(trap.remaining<=0)disposeTrap();
  }
  function trapOwnsMovement(c,area){
    if(!trap||trap.area!==area)return false;
    if(trap.target===c)return c.health>0;
    if(trap.target||!grounded(c)||c.prone||c.dodging||c._enemyDodge)return false;
    const ground=deps.getGroundY?.(c.x,c.y);
    if(!Number.isFinite(ground)||Math.abs(ground-trap.ground)>.45||Math.hypot(c.x-trap.x,c.y-trap.y)>TRAP.radiusTiles*(deps.TILE||64))return false;
    trap.target=c;trap.remaining=TRAP.heldS;
    resolvingTrapImpact=true;
    try{deps.stopTrappedActor?.(c);}finally{resolvingTrapImpact=false;}
    lastEvent={kind:'trap-caught',target:c.id||c.name||null};
    return true;
  }
  function preventKnockback(c,speed,duration,fromX,fromY,credit){
    if(hookOwnsMovement(c))return true; // The weapon owns displacement until release.
    if(!trap||trap.target!==c||!(speed>0)||!(duration>0))return false;
    const descriptor={kind:'metal',label:'Beast Trap',bladedHazard:true};
    const strength=speed*duration/(deps.TILE||64);
    if(resolvingTrapImpact)return true;
    resolvingTrapImpact=true;
    try{deps.resolveTrapImpact?.(c,descriptor,strength,fromX,fromY,credit);}finally{resolvingTrapImpact=false;}
    lastEvent={kind:'trap-impact',strength,target:c.id||c.name||null};
    return true;
  }
  function activateSelected(){
    const id=selected(),actor=deps?.getPlayer?.();
    if(!actor||!available(id)||!eligibility(id)||deps.canActivate?.()!==true){deps?.showToast?.('Battle tactic unavailable');return false;}
    const ok=id==='vault'?startVault(actor):id==='beastTrap'?startTrap(actor):id==='hook'?startHook(actor):id==='quickThrow'?startQuickThrow(actor):false;
    if(ok)deps.onActivated?.(id);else deps.showToast?.(TACTICS[id].label+' unavailable');
    return ok;
  }
  window.BattleTactics={init,TACTICS,UNLOCK_ITEMS,isUnlocked,traits,eligibility,selected,assign,renderControls,activateSelected,noteVaultHeight,attackStarted,vaultGravity,takeVaultForLunge,noteHit,attackFinished,vaultLanding,cancelVault,tick,trapOwnsMovement,preventKnockback,
    quickThrowOffhandMissing,quickThrowGesture,meleeDamageMultiplier,hookOwnsMovement,hookOwnsAttacks,startHookThrow,releaseHook,weakHookTarget,hookVisualTick,hasHook:()=>!!hook||!!hookFlight,hasTransferredVault:actor=>vault?.actor===actor&&vault.transferred===true,hasTrap:()=>!!trap,debugSnapshot:()=>({selected:selected(),lastEvent,quickThrow:quickThrow?{key:quickThrow.key,phase:quickThrow.phase,elapsed:quickThrow.elapsed,remaining:Math.max(0,quickThrow.remaining),meleeDamageMultiplier:meleeDamageMultiplier(quickThrow.actor)}:null,hook:hook?{area:hook.area,key:hook.key,target:hook.target?.id||null,action:hook.throwAction?.id||null,releasePending:hook.releasePending}:null,hookFlight:hookFlight?{target:hookFlight.target.id||null,distance:hookFlight.distance,traveled:hookFlight.traveled,elapsed:hookFlight.elapsed}:null,trap:trap?{area:trap.area,remaining:trap.remaining,target:trap.target?.id||null}:null,vault:vault?{height:vault.height,peakY:vault.peakY,downward:vault.downward,hit:vault.hit?.id||null,transferred:vault.transferred}:null})};
})();
