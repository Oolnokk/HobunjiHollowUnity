// Named ground bite using the native attachment lifecycle, not a parallel combat scheduler.
(() => {
  'use strict';
  const attach=window.Combat?.attach;
  if(!attach)return;
  const ID='hipGrip', SLOW=.4, VULNERABILITY=.5, AFFIX_PER_HEALTH=2;
  const TICK_S=.5, DAMAGE_SCALE=.15, RELEASE_DAMAGE_PER_TILE=4; // Provisional: 30% ordinary bite damage per second; body-impact damage per lost tile.
  const SPECIES=new Set(['gar-wolf','gar-wolf-alpha','gar-wolf-den-mother','dabinggi-hound','puktuk']);
  const riders=new Set(); // Only reserved/attached actors, never the wildlife roster.
  let last=null; // Mobile diagnostics contain scalar identifiers only.
  const kind=c=>c?.creatureKey||'';
  const eligible=c=>SPECIES.has(kind(c))&&!c._downed&&c.stableRole!=='shoulderPet'&&c.stableRole!=='mount';
  function withDefinition(key,def){return def&&SPECIES.has(key)&&!def.attacks?.includes(ID)?{...def,attacks:[...(def.attacks||[]),ID]}:def;}
  function grips(host,approach=false,includeStale=false){
    const out=[];for(const c of host?._attachedBy||[]){const a=c._attachment;if(a?.id===ID&&a.host===host&&(includeStale||validPair(c,host))&&(approach||a.stage==='attached'))out.push(c);}return out;
  }
  function activeCount(host,source){
    if(!host?._attachedBy||!liveHost(host))return 0;let count=0; // No allocation or global roster scan on the stat hot path.
    for(const c of host._attachedBy){const a=c._attachment;if(c!==source&&a?.id===ID&&a.host===host&&a.stage==='attached'&&validPair(c,host))count++;}
    return Math.min(2,count);
  }
  const movementMultiplier=host=>Math.max(.2,1-SLOW*activeCount(host));
  const incomingMultiplier=(host,opts)=>opts?.hipGripRelease?1:1+VULNERABILITY*activeCount(host,opts?.attacker);
  const afflictionId=c=>kind(c)==='dabinggi-hound'?'poisonedHealth':'bleedingHealth';
  const liveHost=h=>h&&h.health>0&&!h._downed&&!h._deathTransitionStarted&&!h._denHidden&&!h._inCutscene&&!h._timeKnockedOut&&h.stableRole!=='shoulderPet';
  const areaOf=c=>window.ActorRegistry?.areaOf?.(c)||c?.areaId||c?.area||null;
  const sameArea=(c,h)=>!areaOf(c)||!areaOf(h)||areaOf(c)===areaOf(h);
  const validPair=(c,h)=>liveHost(h)&&c?.health>0&&!c._downed&&!c._deathTransitionStarted&&!c._denHidden&&sameArea(c,h)&&!h.onBranch&&!h._cliffClimb;
  const facing=h=>Number.isFinite(h.facing)?h.facing:Number(h.angle)||0;
  function freeSide(c,h){
    const occupied=grips(h,true).map(a=>a._attachment.slot),angle=facing(h);
    const side=(-Math.sin(angle)*(c.x-h.x)+Math.cos(angle)*(c.y-h.y))>=0?1:-1;
    return !occupied.includes(side)?side:!occupied.includes(-side)?-side:null;
  }
  function reserveSlot(c,h){const side=freeSide(c,h);if(side!=null)riders.add(c);return side;}
  function slotFree(c,h){return eligible(c)&&liveHost(h)&&c!==h&&sameArea(c,h)&&!c._attachment&&!h._attachment&&!c.onBranch&&!c._cliffClimb&&!c._cliffRouteTravel&&!h.onBranch&&!h._cliffClimb&&(h._attachedBy?.size??0)<2&&freeSide(c,h)!==null;}
  function canStart(c,h){
    if(!slotFree(c,h))return false;
    const tile=Number(window.Combat.deps?.TILE)||64,reach=Math.max(tile*.45,Number(c.def?.attackRangePx)||tile*.85);
    return Math.hypot(c.x-h.x,c.y-h.y)<=reach;
  }
  function resolvePose(c,h,d,cfg,visualOnly){
    const side=c._attachment?.slot||1,angle=facing(h),width=Number(h.visualModelWidth||h.def?.modelWidth)||.75,body=Number(c.visualModelWidth||c.def?.modelWidth)||.75;
    const radius=Math.max(.35,width*.27+body*.34)*d.TILE; // Grounded side-offset fallback; authored mouth/hip IK comes in a separate phase.
    const x=h.x-Math.sin(angle)*side*radius,y=h.y+Math.cos(angle)*side*radius;
    const worldY=visualOnly?Number(c.avatarRef?.group?.position?.y)||0:(Number(d.worldSurfaceY?.(x,y))||0)+(Number(c.groundLift??c.halfHeight)||.3);
    return {x,y,facing:Math.atan2(h.y-y,h.x-x),hop:0,worldY,snapXZ:true};
  }
  function ordinaryWildlifeGrip(c,h){
    return c._animalAttack?.ctx?.wildlifeTarget===true && window.WildlifeSpawn?.isLethalWildlifeEncounter?.(c,h)===false;
  }
  function onTick(c,h){
    const d=window.Combat.deps,amount=Math.max(.1,(Number(c.def?.attackDamage)||1)*DAMAGE_SCALE);
    const opts={attacker:c,tag:kind(c)==='dabinggi-hound'?'poison':'sharp',hipGripTick:true,attachTick:true,noStagger:true,footingDamageMultiplier:0,friendlyFire:true,factionCombat:true,animalAttackId:ID};
    if(ordinaryWildlifeGrip(c,h)){
      window.WildlifeSpawn.applyWildlifeSkirmishDamage(c,h,amount,{knockback:0,options:{...opts,friendlyFire:false,factionCombat:false}});
      if(h.health<=h.maxHealth*.3||h.state==='fleeing-low-health'||h.state==='herd-panic')releaseRider(c,'prey disengaged'); // Ambient hunts still end when the prey flees.
      return;
    }
    const scaled=window.CompanionOffense?.scaleHit?.(c,h,amount,opts)??amount;
    if(window.DamageAuthority?.hit)window.DamageAuthority.hit(h,scaled,c.x,c.y,0,opts);
    else if(h===d.player)d.damagePlayer(amount,c.x,c.y,0,opts);else d.damageCreature(h,amount,c.x,c.y,0,opts);
  }
  function buildupForLoss(h,opts,lost){return opts?.hipGripTick&&lost>0&&eligible(opts.attacker)?{id:afflictionId(opts.attacker),amount:lost*AFFIX_PER_HEALTH}:null;}
  function releaseAll(h,reason='released'){
    const list=grips(h,true,true);for(const c of list)releaseRider(c,reason);return list.length;
  }
  function releaseRider(c,reason){const state=c._attachment?.state;if(c._attachment?.id!==ID){riders.delete(c);return;}if(c._animalAttack)window.Combat.animalAttacks.cancel(c);else if(state)attach.endManual(c,state,reason);}
  function pruneInvalid(){for(const c of riders){const a=c._attachment;if(a?.id!==ID){riders.delete(c);continue;}if(!validPair(c,a.host))releaseRider(c,'host-lost');}}
  function releaseForKnockback(h,speed,duration,tile){
    if(!(speed>0)||!(tile>0))return null;const list=grips(h);if(!list.length)return null;
    const remainingSpeed=speed*.5,lostTiles=(speed-remainingSpeed)*Math.max(0,Number(duration)||0)/tile;
    const raw=lostTiles*RELEASE_DAMAGE_PER_TILE,each=raw/list.length,bonus=1+VULNERABILITY*(list.length-1),fixedAfflictionBuildup={};
    for(const c of list){const id=afflictionId(c);fixedAfflictionBuildup[id]=(fixedAfflictionBuildup[id]||0)+each*AFFIX_PER_HEALTH*bonus;}
    const floor=list.every(c=>ordinaryWildlifeGrip(c,h))?window.WildlifeSpawn?.skirmishHealthFloor?.(h):0; // Only an independently lethal grip may authorize lethal conversion.
    const result={speed:remainingSpeed,damage:raw,opts:{tag:'sharp',attacker:list[0],hipGripRelease:true,environmentalImpact:true,noStagger:true,footingDamageMultiplier:0,fixedAfflictionBuildup,...(floor>0?{wildlifeSkirmishFloor:floor}:{})},lostTiles};
    releaseAll(h,'knockback');last={event:'knockback release',host:h.id||h.creatureKey||'player',count:list.length,lostTiles,damage:raw,affliction:{...fixedAfflictionBuildup}};
    window.__farmLog?.('[hip grip] '+JSON.stringify(last),'combat');return result;
  }
  attach.register(ID,{label:'Hip Grip',durationS:6,cooldownS:2,tickIntervalS:TICK_S,maxPerHost:2,immuneToHost:false,staggerImmune:false,groundApproach:true,detachOnHostDodge:true,canStart,reserveSlot,
    validateHost:validPair,canLatch:(c,h)=>!h.dodging&&!h._enemyDodge&&!(h.dodgeT>0)&&!(h.invulnUntil>performance.now()),resolvePose,onTick,
    onAttach(c,h){if(h===window.Combat.deps?.player)window.Combat.deps?.showToast?.('Hip grip! Funded dodge or knock it off!');last={event:'attached',attacker:c.id||kind(c),host:h.id||h.creatureKey||'player',slot:c._attachment?.slot};window.__farmLog?.('[hip grip] '+JSON.stringify(last),'combat');},
    onDetach(c,h,reason){riders.delete(c);window.HipGripPose?.release(c);last={event:'detached',attacker:c.id||kind(c),host:h?.id||h?.creatureKey||'player',reason};window.__farmLog?.('[hip grip] '+JSON.stringify(last),'combat');}});
  function tryWildlife(c,h,distance){
    const api=window.Combat.animalAttacks,def=c?.def;
    if(!def?.attacks?.includes(ID)||c.herdKey&&c.herdKey===h?.herdKey||api.isBusy(c)||c.attackCooldownT>0||!window.WildlifeSpawn?.applyWildlifeSkirmishDamage||h?.isNpcWalker||h?.isPlayer||!canStart(c,h)||!Number.isFinite(distance))return false;
    if(window.WildlifeSpawn.isLethalWildlifeEncounter(c,h)===false&&h.health<=h.maxHealth*.3)return false; // Do not repeatedly grip already defeated ambient prey.
    const cost=Math.max(0,Number(def.attackStaminaCost)||0)*(window.AnimalAttackMastery?.stat(c,ID,'staminaCostMul')??1);
    const tax=Math.max(0,Number(window.ResourceSystem?.timedDebuffModifier?.(c,'staminaCost')??1));
    if(!Number.isFinite(c.stamina)||c.stamina<cost*tax)return false;
    const ctx=api.fundSpecialBase(c,ID,{target:h,wildlifeTarget:true},cost,'wildlife hip grip');
    if(!api.start(c,ID,ctx)){window.FeyHypedAttacks?.clearCredit?.(c,'creatureSpecial');return false;}c.attackCooldownT=def.attackCooldownS||1;return true;
  }
  window.HipGrip=Object.freeze({id:ID,eligible,withDefinition,canStart,slotFree,activeCount,movementMultiplier,incomingMultiplier,buildupForLoss,releaseForKnockback,releaseAll,tryWildlife,pruneInvalid,forEachRider:fn=>riders.forEach(fn),snapshot:()=>last&&({...last})});
})();
