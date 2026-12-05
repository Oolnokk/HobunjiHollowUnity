// Hachutukara friendly bouts: one arena, one transient encounter, ordinary NPC paths and the named humanoid combat adapter.
(() => {
  'use strict';
  const roster = Object.freeze(['oddclaw_unumanuk','takua_ao_hakaru','namui_u_hakaru','sloomi','nashka_khibu']); // Younger competitors and player-challenge eligibility.
  const veterans = Object.freeze(['spearhead_unumanuk','furunji_funji']); // Veterans only fight each other in exhibitions.
  const rosterSet = new Set(roster); // Constant-time social eligibility.
  const HIT_LIMIT = 3, APPROACH_MS = 45000, BOUT_MS = 90000, REST_MS = 18000, YOUTH_BOUTS_PER_EXHIBITION = 3;
  let deps, match = null, nextAt = 0, lastResult = null, lastError = '';
  let pairDeck = [], lastYouthPair = null, youthSinceExhibition = 0; // Session-only shuffled cycle and veteran cadence; survive midnight and brief travel.
  const pairKey = ids => ids.slice().sort().join('|');
  const random = () => Math.max(0, Math.min(.999999999, Number(deps?.random?.() ?? Math.random()) || 0)); // Shared seeded RNG when supplied.
  function shuffledPairs(ids) {
    const pairs = []; // Each unordered pairing appears once per full cycle.
    for(let i=0;i<ids.length;i++)for(let j=i+1;j<ids.length;j++)pairs.push([ids[i],ids[j]]);
    for(let i=pairs.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[pairs[i],pairs[j]]=[pairs[j],pairs[i]];}
    return pairs;
  }
  function chooseYouthPair(byId) {
    if(!pairDeck.length)pairDeck=shuffledPairs(roster);
    const availablePairs=pairDeck.filter(ids=>ids.every(id=>byId.has(id))); // Unavailable residents keep their place in the cycle.
    // Keep the arena lively if a missing NPC blocks all remaining pairings, without discarding those outstanding pairs.
    const candidates=availablePairs.length?availablePairs:shuffledPairs(roster.filter(id=>byId.has(id)));
    return candidates.find(ids=>pairKey(ids)!==lastYouthPair)||candidates[0]||null;
  }
  function noteStarted(m) {
    if(m.playerBout)return; // Player challenges neither consume the autonomous cycle nor postpone the exhibition.
    if(m.exhibition){youthSinceExhibition=0;return;}
    const key=pairKey(m.walkers.map(w=>w.rec.id)), index=pairDeck.findIndex(ids=>pairKey(ids)===key);
    if(index>=0)pairDeck.splice(index,1); // Failed approaches or failed rig loads never consume a matchup.
    lastYouthPair=key;
    youthSinceExhibition=Math.min(YOUTH_BOUTS_PER_EXHIBITION,youthSinceExhibition+1);
  }
  const time = () => deps?.now?.() ?? window.SimClock?.now?.() ?? performance.now();
  const localPlayer = () => deps?.getPlayer?.();
  const label = w => w?.rec?.name || w?.rec?.displayName || w?.rec?.id || 'A duelist';
  function open() { return !!deps?.open?.() && deps.getArea() === 'town'; }
  function arena() {
    const p = deps?.getLayout?.()?.decor?.find(p => p.key === 'festivalDuelArena' && (p.festivalLocale || p.locale)?.kind === 'duel');
    if (!p) return null;
    const locale = p.festivalLocale || p.locale, width = Number(locale.width), depth = Number(locale.depth);
    const angle = (Number(p.rotY) || 0) * Math.PI / 180;
    const sx = Math.abs(Number(p.postSX ?? p.postScale ?? 1)), sz = Math.abs(Number(p.postSZ ?? p.postScale ?? 1));
    if (!(width > 0 && depth > 0 && sx > 0 && sz > 0)) return null;
    const x = p.col + 3 + (Number(p.postX) || 0), z = p.row + 2.5 + (Number(p.postZ) || 0);
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const world = (dx,dz) => ({x:x+dx*sx*cos-dz*sz*sin,z:z+dx*sx*sin+dz*sz*cos});
    const station = (dx,dz,rotY,activity) => {
      const pt = world(dx,dz);
      return {area:'town',c:pt.x-.5,r:pt.z-.5,rotY:((rotY+(Number(p.rotY)||0))%360+360)%360,pose:'stand',activity,overrideOwner:'festival-duels'};
    };
    return {key:[p.id,x,z,angle,sx,sz,width,depth].join(':'),x,z,cos,sin,halfX:width*sx/2,halfZ:depth*sz/2,
      west:station(-width/4,0,90,'Preparing for a friendly duel'),
      east:station(width/4,0,270,'Preparing for a friendly duel'),
      spectators:[station(-width/2-.5,-1,90,'Watching friendly duels'),station(width/2+.5,-1,270,'Watching friendly duels'),station(-width/2+.5,-depth/2-.5,180,'Watching friendly duels'),station(width/2-.5,-depth/2-.5,180,'Watching friendly duels')]};
  }
  function pointInside(a,x,z,margin=0) {
    const dx=x-a.x,dz=z-a.z;
    return Math.abs(dx*a.cos+dz*a.sin)<=a.halfX+margin && Math.abs(-dx*a.sin+dz*a.cos)<=a.halfZ+margin;
  }
  function ready(w,t) {
    return w?.area==='town' && !!w.root?.position && Math.hypot(w.root.position.x-t.c-.5,w.root.position.z-t.r-.5)<.65;
  }
  function playerReady(t) {
    const p=deps.getPlayerTile();
    return !!p && Math.hypot(p.c-t.c-.5,p.r-t.r-.5)<.75;
  }
  function available(w) {
    const rec=w?.rec;
    return !!rec?.id && !rec.dead && !rec.deceased && !w._doorstepVisitor && w.area==='town' && !!w.root?.parent
      && !w.combatTutorialSuspended && !window.FamilyBabyBurdens?.isProxyActive?.(rec.id)
      && (!w.currentScheduleTarget?.overrideOwner || ['festivals','festival-duels'].includes(w.currentScheduleTarget.overrideOwner));
  }
  function fighterAvailable(w) {
    return available(w) && (rosterSet.has(w.rec.id)||veterans.includes(w.rec.id)) && deps?.canFight?.(w.rec)!==false;
  }
  function canChallenge(w) { return open() && !match && rosterSet.has(w?.rec?.id) && fighterAvailable(w); }
  function reserve(m,w,target) {
    m.targets.set(w.rec.id,target);
    window.NpcSharedMeals?.interrupt?.(w.rec.id);
    window.NpcDrinkInteraction?.stopAutonomous?.(w);
    window.FurnitureTableSystem?.setSeatTarget?.(w.rec.id,null);
  }
  function makeMatch(walkers,playerBout,a,exhibition=false) {
    const m = {arena:a,walkers,playerBout,exhibition,player:playerBout?localPlayer():null,phase:'approach',startedAt:time(),
      targets:new Map(),actors:[],hits:new Map(),original:null,winner:null,reason:null}; // One encounter owns all temporary state.
    if (playerBout && !m.player) return null;
    match=m;
    if (playerBout) reserve(m,walkers[0],a.east);
    else { reserve(m,walkers[0],a.west); reserve(m,walkers[1],a.east); }
    const exclude=new Set([...walkers.map(w=>w.rec.id),'father_hunundi_hodu','foroji_funji','kaboku_kunji']);
    const audience=(deps.getWalkers()||[]).filter(w=>available(w)&&!exclude.has(w.rec.id));
    audience.sort((u,v)=>Math.hypot(u.root.position.x-a.x,u.root.position.z-a.z)-Math.hypot(v.root.position.x-a.x,v.root.position.z-a.z));
    let slot=0;
    for(const target of a.spectators) {
      if(slot>=audience.length)break;
      if(deps.canStandAt?.('town',target.c,target.r)===false)continue;
      reserve(m,audience[slot++],target);
    }
    return m;
  }
  function challenge(w) {
    if(!canChallenge(w)||deps.blocked?.()||deps.canStartPlayer?.()===false)return {ok:false,message:'The arena or that fighter is unavailable.'};
    const a=arena(); if(!a)return {ok:false,message:'The sparring arena is missing.'};
    const p=deps.getPlayerTile();
    if(!p||Math.hypot(p.c-w.root.position.x,p.r-w.root.position.z)>6)return {ok:false,message:'Approach the fighter first.'};
    const m=makeMatch([w],true,a);
    if(!m)return {ok:false,message:'The player is not ready.'};
    window.AmbientDialogue?.showSocialResponse?.(w,{text:'Meet me in the ring!',accepted:true,reason:'duel'});
    deps.toast?.('Meet '+label(w)+' at the west starting position.',true);
    return {ok:true};
  }
  function targetFor(rec) { return match?.targets.get(rec?.id) || null; }
  function finish(m,winner,reason) {
    if(match!==m || m.phase==='finishing')return false;
    m.winner=winner; m.reason=reason; m.phase='finishing';
    // Stop accepting hits immediately. Actual release waits until the current strike has unwound.
    for(const actor of m.actors)actor.combatTutorialHostile=false;
    return true;
  }
  function releaseActor(actor) {
    if(!actor)return;
    actor.combatTutorialHostile=false;
    actor._chunkCombatTarget=null;actor._festivalDuelOpponent=null;actor.targetPlayer=null;
    window.NpcCombatProfiles?.activate?.(actor,false);
    window.NpcCombatProfiles?.release?.(actor);
  }
  function cleanup(m,reason=m.reason || 'cancelled') {
    if(match!==m)return;
    match=null; // Invalidate async work before releasing owned actors.
    // Each actor and the player have independent cleanup; one disposal error must not strand the other fighter or borrowed gear.
    for(const actor of m.actors)try{releaseActor(actor);}catch(error){lastError=String(error?.message||error);window.__farmLog?.('[festival duels] cleanup: '+lastError,'combat');}
    if(m.original)try{deps.restorePlayer?.(m.original);}catch(error){lastError=String(error?.message||error);window.__farmLog?.('[festival duels] restore: '+lastError,'combat');}
    m.targets.clear();
    nextAt=time()+REST_MS;
    lastResult={fighters:m.walkers.map(w=>w.rec.id),playerBout:m.playerBout,exhibition:m.exhibition,winner:m.winner===m.player&&m.playerBout?'player':m.winner?.npcId||null,reason,scores:[...m.hits.values()]};
    if(m.playerBout)deps.toast?.(m.winner===m.player?'You won the friendly duel!':m.winner?'Your opponent wins the friendly duel.':'Friendly duel ended.',m.winner===m.player);
    else if(m.winner)window.__farmLog?.('[festival duels] '+m.winner.npcId+' won','social');
  }
  async function begin(m) {
    m.phase='loading'; m.startedAt=time();
    try {
      for(const w of m.walkers) {
        const target=m.targets.get(w.rec.id);
        const actor=await window.NpcCombatProfiles?.spawn?.(w.rec.id,{area:'town',c:target.c+.5,r:target.r+.5,festivalDuel:true});
        if(match!==m||!open()){releaseActor(actor);if(match===m)cleanup(m,'festival-closed');return;}
        if(!actor)throw Error('Combat rig unavailable: '+w.rec.id);
        actor._festivalDuel=true; actor.maxHealth=100;actor.health=100;actor.stamina=actor.maxStamina;actor.footing=actor.maxFooting;
        actor.facing=(target.rotY===90?0:Math.PI)+Math.atan2(m.arena.sin,m.arena.cos); // Replaced below by exact opponent bearing.
        actor.attackCooldownT=1;actor.afflictions={};m.actors.push(actor);
      }
      if(m.playerBout) {
        if(!playerReady(m.arena.west)||deps.blocked?.()||deps.canStartPlayer?.()===false) { cleanup(m,'player-left-start');return; }
        m.original=deps.capturePlayer();
        deps.preparePlayer(m.actors[0]);
      }
      const a=m.playerBout?m.player:m.actors[0],b=m.playerBout?m.actors[0]:m.actors[1];
      m.hits.set(a,0);m.hits.set(b,0);
      for(const actor of m.actors) {
        const opponent=actor===a?b:a;
        actor._festivalDuelOpponent=opponent;
        actor._chunkCombatTarget=opponent===m.player?null:opponent; // NPC-vs-NPC fights are not player aggro.
        actor.targetPlayer=opponent===m.player?opponent:null;
        actor.facing=Math.atan2(opponent.y-actor.y,opponent.x-actor.x);actor.state='chase';
        if(window.NpcCombatProfiles.activate(actor,true)===false)throw Error('Combat actor no longer registered: '+actor.npcId);
      }
      noteStarted(m);
      m.phase='fighting';m.startedAt=time();
      if(m.playerBout)deps.toast?.('Friendly duel — first to three landed hits!',true);
    } catch(error) {
      lastError=String(error?.message||error);window.__farmLog?.('[festival duels] '+lastError,'combat');
      if(match===m)cleanup(m,'spawn-failed');
    }
  }
  // Shared damage/targeting authority: an arena actor only exchanges hits with its assigned opponent.
  function canHit(attacker,target,opts) {
    const m=match;
    const playerInBout=!!(m?.playerBout&&m.original);
    const duelRelated=!!(target?._festivalDuel||attacker?._festivalDuel||(playerInBout&&(attacker===m.player||target===m.player)));
    if(!duelRelated)return true; // Ordinary combat has no arena-specific checks.
    if(!m||m.phase!=='fighting'||!open())return false;
    if(opts?.environmentalImpact===true&&!attacker)return m.hits.has(target); // Physical rail impacts are allowed but never count as a landed attack.
    if(!m.hits.has(attacker)||!m.hits.has(target)||attacker===target)return false; // Protect spectators and the actual duel from third parties.
    if(target?._festivalDuel)return m.actors.includes(target)&&target._festivalDuelOpponent===attacker;
    return m.actors.includes(attacker)&&attacker._festivalDuelOpponent===target;
  }
  function recordHit(attacker,target,amount,opts) {
    const m=match;
    if(!m||m.phase!=='fighting'||!(amount>0)||opts?.environmentalImpact||opts?.environmental||opts?.noStagger||!m.hits.has(attacker)||!m.hits.has(target)||attacker===target||!canHit(attacker,target,opts))return false;
    const score=m.hits.get(attacker)+1;m.hits.set(attacker,score);
    if(score>=HIT_LIMIT)finish(m,attacker,'three-hits');
    else if(m.playerBout)deps.toast?.('Duel: '+m.hits.get(m.player)+' – '+m.hits.get(m.actors[0]),true);
    return true;
  }
  function defeat(target) {
    const m=match;
    if(!m||!m.hits.has(target))return false;
    if(m.phase==='fighting'){
      const winner=[...m.hits.keys()].find(a=>a!==target);
      finish(m,winner,'health-depleted');
    }
    target.health=Math.max(1,Number(target.maxHealth)||1); // Never enter downed/death/corpse paths while the bout is settling.
    return true;
  }
  function update() {
    const now=time(),m=match;
    if(m) {
      if(m.phase==='finishing'){cleanup(m);return;}
      const a=arena();
      if(!open()||!a||a.key!==m.arena.key||m.walkers.some(w=>w.rec.dead||w.rec.deceased||w.area!=='town'||!w.root?.parent)){cleanup(m,'festival-or-area-changed');return;}
      if(deps.paused?.()){
        // SimClock is a synchronized wall-time clock. Pausing must not burn the approach or fight timer.
        if(m.pausedAt==null)m.pausedAt=now;
        return;
      }
      if(m.pausedAt!=null){m.startedAt+=Math.max(0,now-m.pausedAt);m.pausedAt=null;}
      if(m.phase==='approach') {
        if(now-m.startedAt>APPROACH_MS){cleanup(m,'approach-timeout');return;}
        if(!deps.blocked?.() && m.walkers.every(w=>ready(w,m.targets.get(w.rec.id)))&&(!m.playerBout||(deps.canStartPlayer?.()!==false&&playerReady(a.west))))void begin(m);
      } else if(m.phase==='loading') {
        if(now-m.startedAt>APPROACH_MS)cleanup(m,'load-timeout');
      } else if(m.phase==='fighting') {
        if(m.actors.some(actor=>actor._festivalDuelRemoved||!pointInside(a,actor.x/deps.tile,actor.y/deps.tile,.15))){cleanup(m,'fighter-left-ring');return;}
        if(m.playerBout){const p=deps.getPlayerTile();if(!p||!pointInside(a,p.c,p.r,.15)){cleanup(m,'player-left-ring');return;}}
        if(now-m.startedAt>BOUT_MS)cleanup(m,'time-limit');
      }
      return;
    }
    if(!open()||deps.paused?.()||deps.blocked?.()||now<nextAt)return;
    const a=arena();if(!a){nextAt=now+REST_MS;return;}
    const byId=new Map((deps.getWalkers()||[]).filter(fighterAvailable).map(w=>[w.rec.id,w])); // One roster scan per scheduling decision.
    const exhibition=youthSinceExhibition>=YOUTH_BOUTS_PER_EXHIBITION && veterans.every(id=>byId.has(id));
    const ids=exhibition?veterans:chooseYouthPair(byId);
    if(!ids){nextAt=now+4000;return;}
    const fighters=ids.map(id=>byId.get(id)); // Randomize which side each competitor starts on, including the veterans.
    if(random()<.5)fighters.reverse();
    makeMatch(fighters,false,a,exhibition);
  }
  function init(injected) { if(match)cleanup(match,'world-reset');deps=injected;nextAt=time()+8000;pairDeck=[];lastYouthPair=null;youthSinceExhibition=0;lastError='';lastResult=null; }
  function clear() { if(match)cleanup(match,'reset'); }
  window.FestivalDuels={init,clear,update,canChallenge,challenge,targetFor,canHit,recordHit,defeat,
    originalEquipment:()=>match?.original||null,removed:actor=>{if(actor?._festivalDuel)actor._festivalDuelRemoved=true;},
    playerCanTarget:actor=>!actor?._festivalDuel||canHit(localPlayer(),actor),
    playerActive:()=>!!(match?.playerBout&&match.original),
    cancel:()=>{if(match)cleanup(match,'cancelled');},
    diagnostics:()=>({roster:[...roster],veterans:[...veterans],exhibition:!!match?.exhibition,youthSinceExhibition,pairsRemaining:pairDeck.length,phase:match?.phase||'idle',fighters:match?.walkers.map(w=>w.rec.id)||[],playerBout:!!match?.playerBout,starts:match?{west:match.arena.west,east:match.arena.east}:null,scores:match?[...match.hits.values()]:[],spectators:match?[...match.targets.keys()].filter(id=>!match.walkers.some(w=>w.rec.id===id)):[],lastResult,lastError})};
})();
