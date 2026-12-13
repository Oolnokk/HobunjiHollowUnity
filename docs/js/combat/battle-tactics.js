// Character-scoped battle tactic selection and bounded local combat sessions.
(() => {
  'use strict';
  const TACTICS = Object.freeze({
    vault: Object.freeze({label:'Vault',description:'Pole haft · vault upward; a downward strike transfers the fall impact.',implemented:true}),
    beastTrap: Object.freeze({label:'Beast Trap',description:'Immobilize a grounded enemy and turn prevented knockback into bladed collision damage.',implemented:true}),
    hook: Object.freeze({label:'Hook',description:'Hooked weapon head · capture a weaker enemy.',implemented:false}),
    quickThrow: Object.freeze({label:'Quick-throw',description:'One-handed throwable weapon · throw the offhand weapon.',implemented:false}),
  });
  const POLE = new Set(['bshuakauitl','fishingspear','spear','hachututorchstaff']); // Shaft donors determine pole eligibility.
  const HOOKED = new Set(['hatchet','grappleflail']); // Only a hooked head confers this trait on a modular weapon.
  const TRAP = Object.freeze({radiusTiles:0.48,armedS:20,heldS:5}); // Provisional bounded trap tuning; no additional global frame loop.
  let deps = null, vault = null, trap = null, lastEvent = null;
  let pendingFall = null, resolvingTrapImpact = false; // Defer self-impact until native landing has completed; suppress recursive trap impacts.
  function init(injected) { deps = injected; }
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
  function selected() { const id=deps?.getGearInventory?.()?.battleTactic; return TACTICS[id]?id:null; }
  function assign(id) {
    const gear=deps?.getGearInventory?.();
    if(!gear || (id!==null && !TACTICS[id]?.implemented))return false;
    gear.battleTactic=id; deps.saveGearInventory?.(); return true;
  }
  function renderControls(parent) {
    if(!parent||!deps?.getGearInventory?.())return;
    const row=document.createElement('section');row.className='loadout-slot';
    const title=document.createElement('h3');title.textContent='Battle Tactic';row.appendChild(title);
    const picker=document.createElement('select');picker.setAttribute('aria-label','Battle tactic');
    for(const id of [null,...Object.keys(TACTICS)]) {
      const option=document.createElement('option');option.value=id||'';
      option.textContent=id?TACTICS[id].label+(TACTICS[id].implemented?'':' (in development)'):'None';
      option.disabled=!!id&&!TACTICS[id].implemented;picker.appendChild(option);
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
  function noteHit(actor,target,opts) {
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
  function makeTrapVisual(x,y,z){
    const T=deps.THREE,scene=deps.getActiveScene?.();
    if(!T||!scene||!T.Group||!T.TorusGeometry)return null;
    const group=new T.Group();
    const ring=new T.Mesh(new T.TorusGeometry(0.35,0.045,6,18),new T.MeshStandardMaterial({color:0x65615b,metalness:.55,roughness:.6}));
    ring.rotation.x=-Math.PI/2;group.add(ring);
    for(let i=0;i<8;i++){
      const angle=i*Math.PI/4;
      const tooth=new T.Mesh(new T.ConeGeometry(.055,.14,4),new T.MeshStandardMaterial({color:0x9d9b94,metalness:.65,roughness:.55}));
      tooth.position.set(Math.cos(angle)*.35,.065,Math.sin(angle)*.35);group.add(tooth);
    }
    group.position.set(x,y+.035,z);scene.add(group);return group;
  }
  function startTrap(actor){
    if(trap)return false; // One live trap until it expires; avoid unbounded deployable accumulation.
    const tile=deps.TILE||64, angle=Number(actor.angle)||0;
    const x=actor.x+Math.cos(angle)*tile*.65,y=actor.y+Math.sin(angle)*tile*.65;
    const ground=deps.getGroundY?.(x,y);
    if(!Number.isFinite(ground)||deps.canPlaceTrap?.(x,y)!==true)return false;
    trap={area:deps.getCurrentArea(),x,y,ground,remaining:TRAP.armedS,target:null,visual:makeTrapVisual(x/tile,ground,y/tile)};
    lastEvent={kind:'trap-deployed',x,y};return true;
  }
  function tick(dt,area) {
    if(pendingFall){const p=pendingFall;pendingFall=null;if(p.area===area&&p.actor.health>0)deps.resolveFall?.(p.actor,p.drop,false);}
    if(vault&&(!validVault(vault.actor)||(vault.landingY===null&&(!vault.transferred?vault.actor._freeJump?.vault!==vault:!vault.actor.lunging&&!Number.isFinite(vault.actor.lungeFlightWorldY)))))vault=null;
    if(!trap)return;
    if(trap.area!==area||!Number.isFinite(dt)||trap.target&&(trap.target.health<=0||trap.target.areaId!==area)){disposeTrap();return;}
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
    if(!actor||!TACTICS[id]?.implemented||!eligibility(id)||deps.canActivate?.()!==true){deps?.showToast?.('Battle tactic unavailable');return false;}
    const ok=id==='vault'?startVault(actor):id==='beastTrap'?startTrap(actor):false;
    if(ok)deps.onActivated?.(id);else deps.showToast?.(TACTICS[id].label+' unavailable');
    return ok;
  }
  window.BattleTactics={init,TACTICS,traits,eligibility,selected,assign,renderControls,activateSelected,noteVaultHeight,attackStarted,vaultGravity,takeVaultForLunge,noteHit,attackFinished,vaultLanding,cancelVault,tick,trapOwnsMovement,preventKnockback,
    hasTransferredVault:actor=>vault?.actor===actor&&vault.transferred===true,hasTrap:()=>!!trap,debugSnapshot:()=>({selected:selected(),lastEvent,trap:trap?{area:trap.area,remaining:trap.remaining,target:trap.target?.id||null}:null,vault:vault?{height:vault.height,peakY:vault.peakY,downward:vault.downward,hit:vault.hit?.id||null,transferred:vault.transferred}:null})};
})();
