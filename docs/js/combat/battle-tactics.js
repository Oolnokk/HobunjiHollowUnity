// Character-scoped battle tactic selection and bounded local combat sessions.
(() => {
  'use strict';
  const TACTICS = Object.freeze({
    vault: Object.freeze({label:'Vault',icon:'⬆️',description:'Pole haft · vault upward to create an opportunity for a descending attack.',implemented:true}),
    flaskHolster: Object.freeze({label:'Flask Holster',icon:'🧪',description:'Drop up to two independently random stocked flasks from your loadout at your feet and dodge in your movement direction, or backward when stationary. Uses one shared flask charge per bottle.',implemented:true}),
    beastTrap: Object.freeze({label:'Beast Trap',icon:'🪤',description:'Place up to three traps; regain one charge every 8 seconds. Catch grounded enemies for 2 seconds; enemies can dodge through. Stopped forced movement uses standard sharp collision effects.',implemented:true}),
    hook: Object.freeze({label:'Hook',icon:'🪝',description:'Hooked weapon head · catch a weaker enemy, then Action 1 sweeps them away.',implemented:true}),
    barricade: Object.freeze({label:'Barricade',icon:'🚧',description:'Raise a tile of scrap planking in front of you. Walk up its sloped back to fight over the top, step back to duck behind it; keep pressing to widen the wall. Six charges, one back every 10 seconds, six standing at once. Stops shots; falls to fire, blasts or five hits (melee strikes or knocked-back bodies).',implemented:true}),
    quickThrow: Object.freeze({label:'Quick-throw',icon:'🗡️',description:'One-handed throwable weapon · automatic ranged headshot; half melee damage until the offhand weapon returns in 10 seconds.',implemented:true}),
  });
  const UNLOCK_ITEMS = Object.freeze({
    beastTrap:Object.freeze({key:'battleTacticBeastTrap',label:'Beast Trap',icon:'🪤',cat:'scroll',source:'General Store',verb:'Use',sellPrice:90}),
    barricade:Object.freeze({key:'battleTacticBarricade',label:'Barricade Boards',icon:'🪵',cat:'scroll',source:'Ruined bandit fort chests',verb:'Use',sellPrice:90}),
    flaskHolster:Object.freeze({key:'battleTacticFlaskHolster',label:'Flask Holster',icon:'🧪',cat:'scroll',source:'Potion Shop',verb:'Use',sellPrice:90}),
    vault:Object.freeze({key:'battleTacticVaultScroll',label:'Monastic Technique: Vault',icon:'📜',cat:'scroll',source:'Rare Slagothim caravan stock',verb:'Read',sellPrice:120}),
    hook:Object.freeze({key:'battleTacticHookScroll',label:'Technique: Hook',icon:'📜',cat:'scroll',source:'Gullet Fish',verb:'Read',sellPrice:120}),
    quickThrow:Object.freeze({key:'battleTacticQuickThrowScroll',label:'Technique: Quick-throw',icon:'📜',cat:'scroll',source:'Buried chests or Gullet Fish',verb:'Read',sellPrice:120}),
  }); // These unique consumables are deliberately outside the ordinary technique-manual pools.
  const POLE = new Set(['bshuakauitl','fishingspear','spear','hachututorchstaff']); // Shaft donors determine pole eligibility.
  const HOOKED = new Set(['hatchet','grappleflail']); // Only a hooked head confers this trait on a modular weapon.
  const TRAP = Object.freeze({radiusTiles:0.68,armedS:20,heldS:2,maxCharges:3,maxActive:3,rechargeS:8}); // Authored trap footprint and simulation-time charge tuning.
  const QUICK_THROW_WINDUP_S = .22, QUICK_THROW_STRIKE_S = .10, QUICK_THROW_FOLLOW_S = .18, QUICK_THROW_RETRIEVE_S = .32; // Offhand-only gesture timeline in simulation seconds.
  const QUICK_THROW_RECOVERY_S = 10; // Simulation-time replacement delay; independent of loadout and area transitions.
  let quickThrow = null; // One local offhand replacement session, never a per-enemy timer.
  let deps = null, vault = null, hook = null, lastEvent = null; // Hook owns at most one transient live actor.
  const traps = []; // FIFO of at most three live, area-local deployables.
  let trapOwner = null, trapCharges = TRAP.maxCharges, trapRecharge = 0; // Character-owned transient charge pool; recharge is elapsed simulation time.
  let combatButton = null, combatIcon = null, combatFraction = null, combatLevel = null, renderedLevel = -1; // Cached arch nodes; no per-frame DOM lookups or redundant style writes.
  const trapVisualPool = []; // Reuse up to three detached authored groups; avoids repeated mesh/material construction.
  let renderedHudKey = null; // Scalar display identity: unchanged simulation ticks do no DOM work.
  let pendingFall = null, resolvingTrapImpact = false; // Defer self-impact until native landing has completed; suppress recursive trap impacts.
  function init(injected) { deps = injected; window.BattleBarricades?.init?.(injected); window.AuthoredFurniture?.load?.('beastTrap'); } // Warm the authored furniture cache before the first deployment.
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
    if(id==='beastTrap'||id==='flaskHolster'||id==='barricade')return true;
    const t=traits(key,deps?.getWeaponDefinition?.(key));
    return id==='vault'?t.pole:id==='hook'?t.hooked:id==='quickThrow'?t.throwable:true;
  }
  function quickThrowOffhandMissing(key) {
    return quickThrow?.phase==='away' && quickThrow.actor===deps?.getPlayer?.() && quickThrow.key===(key??deps?.currentWeaponKey?.());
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
  const DESCENT_EPSILON = .08; // Same minimum real ledge separation as knockback.
  function noteVaultHeight(actor,y){const s=validVault(actor);if(s&&!s.transferred&&Number.isFinite(y))s.peakY=Math.max(s.peakY,y);}
  function beginComboVault(actor) {
    const s=validVault(actor);
    if(actor!==deps?.getPlayer?.()||actor.health<=0)return null;
    // Each committed combo owns its own token, never an ambient global lock
    // that a different quick attack could accidentally consume.
    const token={actor,area:deps.getCurrentArea(),used:false}; // Bound to one paid multi-impact action.
    if(!s||s.strikeDone&&(s.hit||!s.downward)&&!s.comboCommitment)return token;
    if(s.attack||s.transferred||s.landingY!==null||s.comboCommitment)return null;
    s.comboCommitment=token;
    return token;
  }
  function finishComboVault(actor,commitment) {
    const s=validVault(actor);
    if(!commitment||!s||s.comboCommitment!==commitment)return;
    if(!s.attack&&!s.transferred){s.comboCommitment=null;return;}
    if(!s.strikeDone)completeVaultStrike(actor,s);
    s.comboCommitment=null; // A later independent aerial attack may claim new height, not this fall again.
  }
  function attackStarted(actor,action,pitch) {
    const s=validVault(actor);
    if(!s||s.attack||s.landingY!==null||(s.comboCommitment&&action.data?.vaultComboCommitment!==s.comboCommitment))return;
    s.attack=action; // Only a committed movement handoff arms a descent. Stationary downward swings merely stop Vault hover.
    lastEvent={kind:s.natural?'descending-lunge-attack':'vault-attack',downward:s.downward};
  }
  function vaultGravity(actor,flight,dt){
    const s=validVault(actor);
    if(!s||flight.vault!==s||s.attack||s.transferred||actor.prone)return 1;
    if(flight.vy>0)return 1;
    flight.vaultHoverS=(flight.vaultHoverS||0)+dt;
    return flight.vaultHoverS<0.9?0.08:1;
  }
  function takeVaultForLunge(actor,pitch,originY,lowerY,commitment) {
    if(!actor||actor!==deps?.getPlayer?.()||actor.prone||actor.health<=0)return null;
    let s=validVault(actor);
    const token=commitment?.actor===actor&&commitment.area===deps.getCurrentArea()?commitment:null; // Never borrow another attack's token.
    if(s&&actor._freeJump?.vault===s&&!s.transferred){
      if(s.comboCommitment&&s.comboCommitment!==token)return null;
      const y=actor._freeJump.feetY;
      if(!Number.isFinite(y))return null;
      s.downward=Number(pitch)<-0.12;
      s.transferred=true;s.dropStartY=y; // Current physical feet, not the earlier jump apex.
      if(token){s.comboCommitment=token;token.used=s.downward;} // Horizontal Vault movement does not spend a descending impact.
      window.PlayerJump.reset();
      return {y,downward:s.downward};
    }
    const descending=!(token?.used)&&Number(pitch)<-0.12&&Number.isFinite(originY)&&Number.isFinite(lowerY)&&originY-lowerY>DESCENT_EPSILON;
    if(s?.transferred&&descending&&((s.strikeDone&&s.hit&&!s.comboCommitment)||(!s.downward&&(!s.comboCommitment||s.comboCommitment===token)))){vault=null;s=null;} // Retire a paid receipt only when an independent new descent actually starts.
    if(s||!descending)return null;
    if(token)token.used=true;
    s={actor,area:deps.getCurrentArea(),natural:true,launchY:originY,peakY:originY,dropStartY:originY,attack:null,downward:true,hit:null,landingY:null,transferred:true,comboCommitment:token};
    vault=s;
    if(actor._freeJump)window.PlayerJump.reset();
    lastEvent={kind:'descending-lunge-start',height:originY,lowerY};
    return {y:originY,downward:true,natural:true};
  }
  function noteHit(actor,target,opts,amount,knockback) {
    const s=validVault(actor);
    if(!s||!s.downward||!s.transferred||!s.attack||s.strikeDone||s.hit||!target||target===actor||opts?.ranged||opts?.environmentalImpact||opts?.environmental||opts?.noStagger||opts?.fromCompanion||opts?.friendlyFire||opts?.hookCollateral)return;
    if(target.areaId!=null&&target.areaId!==s.area)return;
    if(window.Combat?.currentStagedStrike){
      const action=window.Combat.currentStagedStrike();
      if(!action||(action!==s.attack&&(!s.comboCommitment||action.data?.vaultComboCommitment!==s.comboCommitment)))return;
    }
    const feet=deps.getTargetFeetY?.(target)??deps.getGroundY?.(target.x,target.y);
    const drop=s.dropStartY-feet; // Capture at accepted contact, before ordinary knockback can relocate the victim.
    if(!Number.isFinite(drop)||drop<=DESCENT_EPSILON)return;
    s.hitDrop=drop;s.hit=target; // First accepted lower victim owns the collision, for Vault and natural descents alike.
  }
  function finishVault(actor,s) {
    if(vault!==s||s.landingY===null||s.downward&&!s.strikeDone)return;
    vault=null;
    if(!s.downward||s.hit)return;
    const drop=Math.max(0,s.dropStartY-s.landingY);
    if(drop>DESCENT_EPSILON)pendingFall={actor,drop,area:s.area};
    lastEvent={kind:s.natural?'descending-lunge-miss':'vault-miss',drop};
  }
  function attackFinished(actor,action) {
    const s=validVault(actor);
    if(!s||s.strikeDone)return;
    if(s.comboCommitment){
      if(action.data?.vaultComboCommitment===s.comboCommitment&&(s.hit||action.cancelled))completeVaultStrike(actor,s);
      return;
    }
    if(s.attack===action)completeVaultStrike(actor,s);
  }
  function completeVaultStrike(actor,s) {
    if(s.strikeDone)return;
    s.strikeDone=true;
    if(s.downward&&s.hit) {
      const target=s.hit,drop=s.hitDrop; // Contact snapshot is immutable even if the normal hit moved the victim.
      if(target.health>0&&(target.areaId==null||target.areaId===s.area)&&drop>0)deps.resolveFall?.(target,drop,true);
      lastEvent={kind:s.natural?'descending-lunge-hit':'vault-hit',target:target.id||target.name||null,drop};
    }
    finishVault(actor,s);
  }
  function vaultLanding(actor,y) {
    const s=validVault(actor);
    if(!s||!Number.isFinite(y)||s.landingY!==null)return false;
    s.landingY=y;
    if(!s.attack)s.strikeDone=true;
    const dive=s.downward;
    finishVault(actor,s);
    return dive;
  }
  function cancelVault(actor){if(vault?.actor===actor)vault=null;}
  function activeLungeReceipt(actor){
    const s=validVault(actor);
    return s?.transferred&&s.landingY===null?s:null; // Physical owner only; a landed combo may still be awaiting its later strike.
  }
  function disposeTrap(index){
    const trap=traps[index];
    if(!trap)return;
    traps.splice(index,1);
    if(trap.target)trap.target._battleTrapHeld=false;
    const visual=trap.visual;
    if(!visual)return;
    visual.parent?.remove?.(visual);
    if(trapVisualPool.length<TRAP.maxActive){trapVisualPool.push(visual);return;}
    visual.traverse?.(node=>{
      node.geometry?.dispose?.();
      if(Array.isArray(node.material))node.material.forEach(material=>material.dispose?.());
      else node.material?.dispose?.();
    });
  }
  function syncTrapOwner(){
    const owner=deps?.getGearInventory?.()||deps?.getPlayer?.()||null; // Stable character gear record, replaced on character load.
    if(owner===trapOwner)return;
    for(let i=traps.length-1;i>=0;i--)if(!traps[i].by)disposeTrap(i);
    const previousOwner=trapOwner;
    trapOwner=owner;trapCharges=TRAP.maxCharges;trapRecharge=0;
    // The player object is reused during character load; gear identity is the real lifetime boundary.
    if(previousOwner){if(hook)releaseHook('character-changed');if(hookFlight)finishHookFlight('interrupted');if(quickThrow)clearQuickThrow('quick-throw-character-changed');vault=null;pendingFall=null;}
  }
  function trapChargeStatus(){
    return {charges:trapCharges,maxCharges:TRAP.maxCharges,active:traps.reduce((n,trap)=>n+(trap.by?0:1),0),
      rechargeSeconds:trapCharges===TRAP.maxCharges?0:Math.max(0,TRAP.rechargeS-trapRecharge),
      rechargeProgress:trapCharges===TRAP.maxCharges?1:trapRecharge/TRAP.rechargeS};
  }
  function trappedBy(c){
    for(const trap of traps)if(trap.target===c)return trap;
    return null;
  }
  function refreshCombatArch(){
    if(typeof document==='undefined')return;
    const mode=deps?.getCombatInputMode?.();
    const id=mode==='weapon'?selected():null;
    const definition=TACTICS[id];
    const icon=mode==='ranged'?(deps.getRangedFlaskIcon?.()||'🧪'):definition?.icon||'⚔️';
    const flask=window.AlchemyFlasks;
    const usesFlaskCharges=mode==='ranged'||id==='flaskHolster'; // Same HUD pool for either way of throwing.
    const legacyStatus=usesFlaskCharges&&!flask?.chargeDisplayCode?flask?.chargeStatus?.():null;
    const code=usesFlaskCharges?(flask?.chargeDisplayCode?.()??(legacyStatus?legacyStatus.charges*101+Math.min(99,Math.floor(100*legacyStatus.rechargeProgress)): -1)):
      id==='beastTrap'?trapCharges*101+Math.min(99,Math.floor(100*trapRecharge/TRAP.rechargeS)):
      id==='barricade'?(window.BattleBarricades?.chargeDisplayCode()??-1):-1;
    // No strings, status objects, or DOM reads on unchanged normal frames.
    if(combatButton?.isConnected&&renderedHudKey&&renderedHudKey.mode===mode&&renderedHudKey.id===id&&renderedHudKey.icon===icon&&renderedHudKey.code===code)return;
    if(!combatButton?.isConnected){
      combatButton=document.getElementById('btnCombatInput');
      combatIcon=combatButton?.querySelector('.combat-tactic-icon');
      combatFraction=combatButton?.querySelector('.combat-tactic-fraction');
      combatLevel=combatButton?.querySelector('.combat-tactic-level');
      renderedLevel=-1;
    }
    if(!combatIcon||!combatFraction||!combatLevel)return;
    renderedHudKey={mode,id,icon,code};
    const showCharges=code>=0;
    const charges=showCharges?Math.floor(code/101):0;
    const maxCharges=usesFlaskCharges?(legacyStatus?.maxCharges??6):id==='barricade'?window.BattleBarricades.TUNING.maxCharges:TRAP.maxCharges;
    const fraction=showCharges?charges+'/'+maxCharges:'';
    const label=mode==='ranged'?'Ranged flask'+(showCharges?' · '+fraction+' charges':''):definition?definition.label+(showCharges?' · '+fraction+' charges':''):'Battle tactic or ranged flask';
    if(combatIcon.textContent!==icon)combatIcon.textContent=icon;
    if(combatFraction.textContent!==fraction)combatFraction.textContent=fraction;
    if(combatFraction.hidden===showCharges)combatFraction.hidden=!showCharges;
    const charging=showCharges&&charges<maxCharges;
    if(combatLevel.hidden===charging)combatLevel.hidden=!charging;
    if(charging){
      const level=code%101; // Quantized cosmetic water level; at most 100 style writes per recharge.
      if(renderedLevel!==level){combatLevel.style.setProperty('--trap-recharge',level+'%');renderedLevel=level;}
    }else renderedLevel=-1;
    if(combatButton.getAttribute('aria-label')!==label)combatButton.setAttribute('aria-label',label);
  }
  function tickTraps(dt,area){
    const step=Number.isFinite(dt)&&dt>0?dt:0;
    if(trapCharges<TRAP.maxCharges){
      trapRecharge+=step;
      while(trapCharges<TRAP.maxCharges&&trapRecharge+1e-9>=TRAP.rechargeS){
        trapCharges++;trapRecharge=Math.max(0,trapRecharge-TRAP.rechargeS);
      }
      if(trapCharges===TRAP.maxCharges)trapRecharge=0;
    }
    for(let i=traps.length-1;i>=0;i--){
      const trap=traps[i];
      if(trap.area!==area||trap.target&&(trap.target.health<=0||trap.target.areaId!==area)){disposeTrap(i);continue;}
      updateTrapVisual(trap,step);
      trap.remaining-=step;
      if(trap.remaining<=0)disposeTrap(i);
    }
    refreshCombatArch();
  }
  function grounded(c){return !c.onBranch&&!c.onPerch&&!c.climbing&&!c._cliffClimb&&!c._knockbackLedgeFall&&!c.tzatzulCapturedBy&&!c._denHidden&&!c._downed&&!c.isCompanion&&!c.banditCompanion&&!c.def?.isFlyingSpecies&&c.health>0;}
  const HOOK_LUNGE_S = .24; // Uses the existing combat lunge solver, not a teleport.
  const HOOK_REACH_TILES = .9; // Contact allowance after the one-tile lunge; no distant capture.
  function weakHookTarget(c) {
    if (!c || !grounded(c) || trappedBy(c) || c._deathTransitionStarted || c.combatTutorialTarget || c._attachment || c._inCutscene || c._festivalDuel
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
  function hookOwnsMovement(c) { return !!c && (hook?.target===c||hookFlight?.target===c||c._coopHeld===true); }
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
    if(session.throwStats?.attackContext)deps.finishHookImpact?.(session.throwStats.attackContext); // A paid strike still settles if its visual anchor was lost.
    lastEvent = {kind:'hook-release',reason,target:session.target?.id||null};
    return true;
  }
  function startHook(actor) {
    if (hook||hookFlight)return false; // Q cannot drop the captive or launch another while one is airborne.
    const key = deps.currentWeaponKey();
    const tile = deps.TILE || 64;
    const hookLungeS = HOOK_LUNGE_S / (window.Combat?.deps?.combatBurstSpeedScale ?? 1); // The capture window follows the slower swept approach.
    if (!deps.startHookLunge?.(tile, hookLungeS)) return false;
    const aim=Number.isFinite(actor.lungeDirX)&&Number.isFinite(actor.lungeDirY)?{x:actor.lungeDirX,z:actor.lungeDirY}:null; // Capture the actual committed motion bearing.
    hook = {actor,key,area:deps.getCurrentArea(),aim,target:null,remaining:hookLungeS+.2,lastSafe:null,throwAction:null,releasePending:false};
    lastEvent = {kind:'hook-lunge'};
    return true;
  }
  function tickHook(dt,area,localDt=dt,deferFlight=false) {
    if(!deferFlight)tickHookFlight(dt,area);
    if(held.size)tickHeld(area);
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
    if(!(localDt>0))return; // A local menu must not complete the player's unfinished lunge.
    session.remaining -= Math.max(0,localDt);
    if (session.actor.lunging && session.remaining > 0) return;
    const target = deps.findHookTarget?.(HOOK_REACH_TILES * (deps.TILE || 64), weakHookTarget,session.aim);
    if (!weakHookTarget(target) || target.areaId !== area || deps.captureHookTarget?.(target) !== true) {
      releaseHook('miss');return;
    }
    session.target = target;
    deps.cancelHookAttackInputs?.(); // Disarm any press or alignment buffered before capture.
    session.lastSafe = {x:target.x,y:target.y}; // Release uses the most recent valid ground footprint.
    lastEvent = {kind:'hook-caught',target:target.id||target.name||null};
  }
  // ── One of our creatures on the hook of a player in another co-op window (js/combat/coop-combat.js) ──
  // That window swings and throws it and tells us where it hangs; here it is only held still and placed there.
  const held=new Map(); // creature -> {at,flight,lastSafe}
  const HELD_SILENCE_MS=1200; // No word this long: whoever held it is gone.
  function holdForOther(c){
    if(held.has(c)||!weakHookTarget(c)||hookOwnsMovement(c)||deps.captureHookTarget?.(c,true)!==true)return false;
    c._coopHeld=true;held.set(c,{at:performance.now(),flight:null,lastSafe:{x:c.x,y:c.y}});return true;
  }
  function placeForOther(c,point,quaternion,flightS){
    const h=held.get(c);if(!h)return false;
    const tile=deps.TILE||64;
    h.at=performance.now();c.x=point.x*tile;c.y=point.z*tile;
    if(deps.safeHookGround?.(c,c.x,c.y)){h.lastSafe.x=c.x;h.lastSafe.y=c.y;}
    if(flightS&&!h.flight){
      h.flight={target:c,stats:{},duration:flightS,point:{x:0,y:0,z:0},distance:0,traveled:0,lastSafe:h.lastSafe};
      deps.beginHookFlight?.(h.flight);
    }
    if(h.flight){const last=h.flight.last??h.at;h.flight.last=h.at;Object.assign(h.flight.point,point);deps.presentHookFlight?.(h.flight,Math.min(.2,(h.at-last)/1000));}
    else deps.presentHookTarget?.(c,{x:point.x,y:point.y,z:point.z,quaternion});
    return true;
  }
  function releaseForOther(c,point=null){
    const h=held.get(c);if(!h)return false;
    held.delete(c);c._coopHeld=false;
    if(point&&deps.safeHookGround?.(c,point.x,point.y)){h.lastSafe.x=point.x;h.lastSafe.y=point.y;}
    if(h.flight)deps.finishHookFlight?.(h.flight,'co-op');else deps.releaseHookTarget?.(c,h.lastSafe,'co-op');
    return true;
  }
  function tickHeld(area){
    for(const [c,h] of held)if(performance.now()-h.at>HELD_SILENCE_MS||!(c.health>0)||c._deathTransitionStarted||c.areaId!==area)releaseForOther(c);
  }
  function startHookThrow(){
    const s=hook;
    if(!s?.target||s.throwAction||s.releasePending||deps.canActivate?.()!==true)return false;
    // The staged action owns the animation/strike clock; release is sampled after the final weapon transforms.
    const action=deps.startHookThrowAction?.(s.key,stats=>{
      if(hook!==s)return false;
      s.throwStats=stats;s.releasePending=true;return true;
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
    if(!anchor||!Number.isFinite(anchor.x)||!Number.isFinite(anchor.y)||!Number.isFinite(anchor.z)){releaseHook('head-lost');return;}
    const tile=deps.TILE||64,x=anchor.x*tile,y=anchor.z*tile;
    target.x=x;target.y=y;
    const sx=x-(s.lastSafe?.x??Infinity),sy=y-(s.lastSafe?.y??Infinity),safeThreshold=.08*tile;
    if(sx*sx+sy*sy>safeThreshold*safeThreshold&&deps.safeHookGround?.(target,x,y)){
      if(s.lastSafe){s.lastSafe.x=x;s.lastSafe.y=y;}else s.lastSafe={x,y};
    }
    if(deps.presentHookTarget?.(target,anchor)!==true){releaseHook('pose-lost');return;}
    if(!s.releasePending)return;
    const stats=s.throwStats,aim=stats?.aim;
    const len=Math.hypot(aim?.x||0,aim?.z||0);
    const distance=Number(stats?.distance);
    if(!(len>1e-5)||!(distance>0)||!Number.isFinite(distance)){releaseHook('invalid-throw');return;}
    const flight={target,area:s.area,stats,distance,traveled:0,elapsed:0,duration:Math.max(.32,Math.min(1.3,distance/tile/7)),dirX:aim.x/len,dirY:aim.z/len,
      start:{x:anchor.x,y:anchor.y,z:anchor.z},point:{x:anchor.x,y:anchor.y,z:anchor.z},next:{x:0,y:0,z:0},peakY:anchor.y,lastSafe:s.lastSafe}; // Reuse next/point for all simulation steps.
    hook=null;hookFlight=flight; // Presentation/AI ownership transfers atomically at the strike.
    const context=stats.attackContext;delete stats.attackContext; // Do not retain the attack's context during flight.
    try {
      if(deps.beginHookFlight?.(flight)!==true){finishHookFlight('pose-lost');return;}
      lastEvent={kind:'hook-thrown',distance,target:target.id||null};
    } finally {if(context)deps.finishHookImpact?.(context);}
  }
  function tickHookFlight(dt,area){
    const s=hookFlight;if(!s)return;
    if(s.area!==area||s.target.health<=0||s.target._deathTransitionStarted){finishHookFlight('interrupted');return;}
    if(!Number.isFinite(dt)||dt<=0)return;
    const tile=deps.TILE||64,old=s.elapsed;s.elapsed=Math.min(s.duration,old+dt);
    const t=s.elapsed/s.duration,range=s.distance/tile;
    const next=s.next;
    next.x=s.start.x+s.dirX*range*t;next.z=s.start.z+s.dirY*range*t;
    next.y=s.start.y+Math.sin(Math.PI*t)*Math.min(.85,range*.15)+(Number(s.stats.aim.y)||0)*range*t*.35;
    // At the end of travel, descend to the destination's real terrain height.
    const floor=deps.getGroundY?.(next.x*tile,next.z*tile);
    if(Number.isFinite(floor))next.y=next.y*(1-t*t*t)+ (floor+(s.stats.radius||.2))*t*t*t;
    const hit=deps.sweepHookFlight?.(s,s.point,next);
    const fraction=hit?Math.max(0,Math.min(1,Number(hit.t)||0)):1;
    const point=s.point,dx=(next.x-point.x)*fraction,dz=(next.z-point.z)*fraction;
    point.x+=dx;point.y+=(next.y-point.y)*fraction;point.z+=dz;
    s.traveled+=Math.hypot(dx,dz)*tile;
    s.peakY=Math.max(s.peakY,point.y);s.target.x=point.x*tile;s.target.y=point.z*tile;
    if(deps.safeHookGround?.(s.target,s.target.x,s.target.y)){
      if(s.lastSafe){s.lastSafe.x=s.target.x;s.lastSafe.y=s.target.y;}else s.lastSafe={x:s.target.x,y:s.target.y};
    }
    if(deps.presentHookFlight?.(s,Math.max(0,(s.elapsed-old)*fraction))!==true){finishHookFlight('pose-lost');return;}
    if(hit){finishHookFlight('collision',hit);return;}
    if(t>=1)finishHookFlight('landed');
  }
  function makeTrapVisual(x,y,z,scene,asset){
    if(!scene)return null;
    const group=trapVisualPool.pop()||window.AuthoredFurniture.buildGroup(asset,0xCD7F32);
    // Reset a recycled group's root before recording its new placement transform.
    group.quaternion.identity?.();group.scale.set?.(1,1,1);
    group.position.set(x,y,z);scene.add(group);
    // Use the existing authored OFF/ON transform player without registering a transient combat
    // deployable as a map puzzle or subscribing it to unrelated puzzle channels.
    const data=group.userData;
    data.puzzleRestTransform={position:group.position.clone(),quaternion:group.quaternion.clone(),scale:group.scale.clone()};
    data.puzzlePartMeshes=data.meshById;
    window.FurniturePuzzleRuntime.applyMechanism(group,0);
    return group;
  }
  function updateTrapVisual(trap,dt){
    if(!trap.target&&!trap.shut||!trap.visual||trap.visualProgress>=1||dt<=0)return;
    const duration=trap.visual.userData.furniturePuzzle?.motion?.durationSeconds||.12;
    trap.visualProgress=Math.min(1,trap.visualProgress+Math.max(0,dt)/duration);
    window.FurniturePuzzleRuntime?.applyMechanism?.(trap.visual,trap.visualProgress);
  }
  let lastTrapAudioError=null; // Mobile-readable audio faults must never abort trap gameplay.
  function safeTrapAudio(cue,play){
    try{play();}catch(error){lastTrapAudioError={cue,message:String(error?.message||error)};}
  }
  function playTrapLoadSfx(trap,semitones){
    const source={x:trap.x,y:trap.y,areaId:trap.area,worldY:trap.ground}; // Static emitter in combat pixel coordinates, independent of the caught actor.
    safeTrapAudio('mechanism:'+semitones,()=>window.AudioSystem?.playObjectSfxKeyIndependentPitch?.('beastTrapMechanism',Math.pow(2,semitones/12),1,source));
  }
  function finishTrapArmSfx(trap){
    if(!trap.armSfxPending)return;
    trap.armSfxPending=false;
    const owner=deps?.getGearInventory?.()||deps?.getPlayer?.()||null; // Reject deferred sounds from a previous character or area.
    if(owner===trapOwner&&trap.area===deps.getCurrentArea()&&traps.includes(trap))playTrapLoadSfx(trap,-4);
  }
  function playTrapPlacementSfx(trap){
    const tile=deps.TILE||64;
    safeTrapAudio('placement-impact',()=>window.AudioSystem?.playObjectSfxKeyAt?.('witchBombGroundHit',trap.x/tile,trap.y/tile,trap.area,trap.ground,{pitch:Math.pow(2,-9/12),earshotTiles:14}));
    trap.armSfxPending=true; // Separate the impact and mechanism onsets without a frame-loop check.
    if(typeof window.setTimeout==='function')window.setTimeout(()=>finishTrapArmSfx(trap),90);
    else finishTrapArmSfx(trap);
  }
  function startTrap(actor){
    syncTrapOwner();
    if(trapCharges<=0)return false; // No debit or eviction on a rejected deployment.
    const tile=deps.TILE||64, angle=Number(actor.angle)||0;
    const x=actor.x+Math.cos(angle)*tile*.65,y=actor.y+Math.sin(angle)*tile*.65;
    const ground=deps.getGroundY?.(x,y);
    if(!Number.isFinite(ground)||deps.canPlaceTrap?.(x,y)!==true)return false;
    const scene=deps.getActiveScene?.(),asset=window.AuthoredFurniture?.peek?.('beastTrap');
    if(scene&&(!asset||!window.AuthoredFurniture?.buildGroup||!window.FurniturePuzzleRuntime?.applyMechanism))return false; // Rejected placement never evicts or spends.
    const area=deps.getCurrentArea(); // Retire stale area visuals before counting the new deployment.
    for(let i=traps.length-1;i>=0;i--)if(traps[i].area!==area)disposeTrap(i);
    const own=traps.filter(trap=>!trap.by); // Another co-op player's do not count towards ours.
    if(own.length>=TRAP.maxActive){window.CoopCombat?.noteTrapGone(own[0]);disposeTrap(traps.indexOf(own[0]));} // Recycle the oldest group before building: at most three groups of our own.
    const visual=makeTrapVisual(x/tile,ground,y/tile,scene,asset);
    const trap={area,x,y,ground,remaining:TRAP.armedS,target:null,visual,visualProgress:0,armSfxPending:false}; // Placement owns exactly one impact and one arming cue.
    traps.push(trap);
    if(trapCharges===TRAP.maxCharges)trapRecharge=0;
    trapCharges--;
    playTrapPlacementSfx(trap);window.CoopCombat?.noteTrap(trap);
    lastEvent={kind:'trap-deployed',x,y};refreshCombatArch();return true;
  }
  // A trap laid in another co-op window (js/combat/coop-combat.js): it catches the creatures this window runs, and only those.
  function mirrorTrap({id,by,area,x,y,remaining,shut}){
    if(!deps||area!==deps.getCurrentArea()||traps.some(trap=>trap.id===id))return false;
    const tile=deps.TILE||64,ground=deps.getGroundY?.(x,y),scene=deps.getActiveScene?.(),asset=window.AuthoredFurniture?.peek?.('beastTrap');
    if(!Number.isFinite(ground))return false;
    const visual=asset&&window.AuthoredFurniture.buildGroup?makeTrapVisual(x/tile,ground,y/tile,scene,asset):null;
    const trap={id,by,area,x,y,ground,remaining,target:null,shut,visual,visualProgress:0,armSfxPending:false};
    traps.push(trap);
    if(!shut)playTrapPlacementSfx(trap);
    return true;
  }
  // Something the other window runs stepped in it.
  function shutMirroredTrap(id,c){
    const trap=traps.find(entry=>entry.id===id);
    if(!trap||trap.target||trap.shut)return false;
    trap.shut=true;trap.remaining=TRAP.heldS;
    finishTrapArmSfx(trap);playTrapLoadSfx(trap,5);
    return true;
  }
  function removeMirroredTrap(id){const i=traps.findIndex(trap=>trap.id===id);if(i>=0)disposeTrap(i);}
  function startBarricade(actor){
    if(window.BattleBarricades?.place(actor)!==true)return false;
    refreshCombatArch();return true;
  }
  function tick(dt,area,attackDt=dt,deferFlight=false) {
    syncTrapOwner(); // Reset all transient tactics before any action from the previous character can advance.
    tickQuickThrow(quickThrow?.phase==='windup'?attackDt:dt);
    tickHook(dt,area,attackDt,deferFlight);
    if(pendingFall){const p=pendingFall;pendingFall=null;if(p.area===area&&p.actor.health>0)deps.resolveFall?.(p.actor,p.drop,false);}
    if(vault&&(!validVault(vault.actor)||(vault.landingY===null&&(!vault.transferred?vault.actor._freeJump?.vault!==vault:!vault.actor.lunging&&!Number.isFinite(vault.actor.lungeFlightWorldY)&&vault.actor._freeJump?.vault!==vault))))vault=null;
    window.BattleBarricades?.tick(dt,area); // Before tickTraps, which refreshes the shared charge HUD.
    tickTraps(dt,area);
  }
  const TRAP_COLLISION=Object.freeze({kind:'metal',label:'Beast Trap',bladedHazard:true}); // Exactly the ordinary bladed surface profile.
  function trapEligible(c,forced=false){
    return !!c&&!c.coopCopy&&grounded(c)&&!c._festivalDuel&&!c.combatTutorialTarget&&!c._deathTransitionStarted&&!c._inCutscene&&!c._attachment&&!c._knockbackLedgeAir&&!c.mountedBy&&!c.rider&&!c._climbLeap&&!c._climbFall&&(forced||(!c.prone&&!c.dodging&&!c._enemyDodge))&&!hookOwnsMovement(c);
  }
  function committedLunge(c){
    const special=c._animalAttack; // Committed attack movement is intercepted by its own swept path.
    return c.lunging||c._banditLunging||special?.approach||special?.state?.stage==='leap'||special?.state?.stage==='lunge'||special?.id==='guardCharge'||special?.id==='mootCharge';
  }
  function trapRadius(){return TRAP.radiusTiles*(deps.TILE||64);}
  function canPullToTrap(c,trap,x,y){
    const ground=deps.getGroundY?.(x,y,trap.ground); // Sample the trap's own story, wherever the player is now.
    return Number.isFinite(ground)&&Math.abs(ground-trap.ground)<=.45&&deps.canPullToTrap?.(c,x,y,trap.x,trap.y)!==false;
  }
  // Segment/circle entry, including an actor already inside the trigger disk.
  function circleEntry(x,y,dx,dy,trap,radius){
    const ox=x-trap.x,oy=y-trap.y,offset=ox*ox+oy*oy-radius*radius;
    if(offset<=0)return 0;
    const a=dx*dx+dy*dy;
    if(!(a>0))return Infinity;
    const b=ox*dx+oy*dy,disc=b*b-a*offset;
    if(b>=0||disc<0)return Infinity;
    const t=(-b-Math.sqrt(disc))/a;
    return t>=0&&t<=1?t:Infinity;
  }
  function firstTrap(c,area,endX,endY,forced){
    if(!traps.length||area!==deps.getCurrentArea()||c?.areaId!==area||!trapEligible(c,forced)||trappedBy(c))return null;
    const x=c.x,y=c.y,dx=endX-x,dy=endY-y,radius=trapRadius();
    if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(dx)||!Number.isFinite(dy))return null;
    let chosen=null,entry=Infinity; // At most three disks, earliest reachable contact wins.
    for(const trap of traps){
      if(trap.target||trap.shut||trap.area!==area)continue;
      const t=circleEntry(x,y,dx,dy,trap,radius);
      if(t>=entry||!canPullToTrap(c,trap,x+dx*t,y+dy*t))continue;
      chosen=trap;entry=t;
    }
    return chosen?{trap:chosen,fraction:entry,x:x+dx*entry,y:y+dy*entry}:null;
  }
  function captureTrap(trap,c){
    trap.target=c;trap.remaining=TRAP.heldS;c._battleTrapHeld=true;
    finishTrapArmSfx(trap);
    playTrapLoadSfx(trap,5);window.CoopCombat?.noteTrapShut(trap,c);
    resolvingTrapImpact=true;
    try{deps.stopTrappedActor?.(c);}finally{resolvingTrapImpact=false;}
    // Resolve the existing shove at its actual contact point before the jaw pulls inward.
    if(c.health>0&&!c._deathTransitionStarted){c.x=trap.x;c.y=trap.y;}
    lastEvent={kind:'trap-caught',target:c.id||c.name||null};
  }
  function trapOwnsMovement(c,area){
    if(!traps.length||!c)return false;
    const owned=trappedBy(c);
    if(owned)return owned.area===area&&c.health>0;
    if(committedLunge(c)||c.knockbackT>0||c.proneThrowT>0)return false;
    const hit=firstTrap(c,area,c.x,c.y,false);
    if(!hit)return false;
    captureTrap(hit.trap,c);
    return true;
  }
  function interceptWalk(c,endX,endY){
    if(!c||committedLunge(c)||c.knockbackT>0||c.proneThrowT>0)return null;
    const hit=firstTrap(c,c.areaId,endX,endY,false);
    if(!hit)return null;
    const trap=hit.trap;
    if(deps.tryTrapDodge?.(c,trap.x,trap.y,trapRadius())===true){
      lastEvent={kind:'trap-dodged',target:c.id||c.name||null};
      return 'dodged';
    }
    c.x=hit.x;c.y=hit.y;captureTrap(trap,c);
    return 'caught';
  }
  function interceptKnockback(c,endX,endY){
    const hit=firstTrap(c,c?.areaId,endX,endY,true);
    if(!hit)return false;
    c.x=hit.x;c.y=hit.y;captureTrap(hit.trap,c);
    return true;
  }
  function interceptLunge(c,endX,endY,remainingPx,stepBudgetPx){
    if(!Number.isFinite(remainingPx)||!Number.isFinite(stepBudgetPx)||remainingPx<=0||stepBudgetPx<=0)return null;
    const hit=firstTrap(c,c?.areaId,endX,endY,true);
    if(!hit)return null;
    const x=c.x,y=c.y,entry=hit.fraction;
    c.x=hit.x;c.y=hit.y;
    const deficit=Math.max(0,remainingPx-stepBudgetPx*entry); // Only untraveled forced motion counts.
    captureTrap(hit.trap,c);
    if(c.health>0&&deficit>0)preventKnockback(c,deficit,1,x,y,true);
    lastEvent={kind:'trap-lunge-impact',target:c.id||c.name||null,strength:deficit/(deps.TILE||64),entry};
    return {fraction:entry,deficitPx:deficit};
  }
  function preventKnockback(c,speed,duration,fromX,fromY,credit){
    if(hookOwnsMovement(c))return true; // The weapon owns displacement until release.
    if(!traps.length||!c||!trappedBy(c)||!(speed>0)||!(duration>0))return false;
    const descriptor=TRAP_COLLISION;
    const strength=speed*duration/(deps.TILE||64);
    if(resolvingTrapImpact)return true;
    resolvingTrapImpact=true;
    try{deps.resolveTrapImpact?.(c,descriptor,strength,fromX,fromY,credit);}finally{resolvingTrapImpact=false;}
    lastEvent={kind:'trap-impact',strength,target:c.id||c.name||null};
    return true;
  }
  function activateSelected(){
    syncTrapOwner();
    const id=selected(),actor=deps?.getPlayer?.();
    if(!actor||!available(id)||!eligibility(id)||deps.canActivate?.()!==true||deps.canStartTactic?.()===false){deps?.showToast?.('Battle tactic unavailable');return false;}
    const ok=id==='vault'?startVault(actor):id==='beastTrap'?startTrap(actor):id==='barricade'?startBarricade(actor):id==='hook'?startHook(actor):id==='quickThrow'?startQuickThrow(actor):id==='flaskHolster'?window.AlchemyFlasks?.throwRandomLoadoutFlaskAtFeet?.(deps.dodgeForFlaskTactic)===true:false;
    if(ok){if(id==='flaskHolster'){lastEvent={kind:'flask-holster',x:actor.x,y:actor.y};refreshCombatArch();}deps.onActivated?.(id);}else deps.showToast?.(TACTICS[id].label+' unavailable');
    return ok;
  }
  window.BattleTactics={mirrorTrap,shutMirroredTrap,removeMirroredTrap,liveTraps:()=>traps,init,TACTICS,UNLOCK_ITEMS,isUnlocked,traits,eligibility,selected,assign,activateSelected,noteVaultHeight,beginComboVault,finishComboVault,attackStarted,vaultGravity,takeVaultForLunge,noteHit,attackFinished,vaultLanding,cancelVault,tick,trapOwnsMovement,interceptWalk,interceptKnockback,interceptLunge,preventKnockback,
    quickThrowOffhandMissing,quickThrowGesture,meleeDamageMultiplier,ownsAttackWindup:()=>quickThrow?.phase==='windup'||!!(hook&&!hook.target),hookOwnsMovement,hookOwnsAttacks,startHookThrow,releaseHook,weakHookTarget,hookVisualTick,holdForOther,placeForOther,releaseForOther,hasHook:()=>!!hook||!!hookFlight||held.size>0,hasHookFlight:()=>!!hookFlight,advanceHookFlight:tickHookFlight,hasTransferredVault:actor=>!!activeLungeReceipt(actor),activeLungeReceipt,hasTrap:()=>traps.length>0,trapChargeStatus,debugSnapshot:()=>({selected:selected(),lastEvent,lastTrapAudioError,hookCollision:deps?.hookCollisionDiagnostics?.()||null,quickThrow:quickThrow?{key:quickThrow.key,phase:quickThrow.phase,elapsed:quickThrow.elapsed,remaining:Math.max(0,quickThrow.remaining),meleeDamageMultiplier:meleeDamageMultiplier(quickThrow.actor)}:null,hook:hook?{area:hook.area,key:hook.key,target:hook.target?.id||null,action:hook.throwAction?.id||null,releasePending:hook.releasePending}:null,hookFlight:hookFlight?{target:hookFlight.target.id||null,distance:hookFlight.distance,traveled:hookFlight.traveled,elapsed:hookFlight.elapsed}:null,trap:traps.length?{area:traps[0].area,remaining:traps[0].remaining,target:traps[0].target?.id||null}:null,trapCharges:trapChargeStatus(),barricades:window.BattleBarricades?.debugSnapshot()||null,trapRadiusTiles:TRAP.radiusTiles,trapHoldSeconds:TRAP.heldS,traps:traps.map(t=>({area:t.area,x:t.x,y:t.y,remaining:t.remaining,target:t.target?.id||null})),vault:vault?{height:vault.height,peakY:vault.peakY,downward:vault.downward,hit:vault.hit?.id||null,transferred:vault.transferred,natural:vault.natural===true,dropStartY:vault.dropStartY??null,landingY:vault.landingY,hitDrop:vault.hitDrop??null}:null})};
})();
