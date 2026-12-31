// Shared scheduled sparring venues: independent programme/save state, one combat lifecycle and paper reader.
(() => {
  'use strict';
  function createVenue(config) {
  const areaId=config.area, title=config.title, venueId=config.id; // Venue identity scopes geometry, time, seeded pairings and reservations.
  const roster = Object.freeze(['oddclaw_unumanuk','takua_ao_hakaru','namui_u_hakaru','sloomi','nashka_khibu']); // Younger competitors and player-challenge eligibility.
  const veterans = Object.freeze(['spearhead_unumanuk','furunji_funji']); // Veterans only fight each other in exhibitions.
  const rosterSet = new Set(roster); // Constant-time social eligibility.
  const HIT_LIMIT = 3, APPROACH_MS = 60000, BOUT_MS = 90000, RETRY_MS = 4000;
  const MAX_AUTONOMOUS_APPROACH_HOURS = 1.5; // Allow an interior-to-arena walk across a slot boundary.
  const FIRST_SLOT_MINUTE=config.firstMinute, CLOSE_MINUTE=config.closeMinute, SLOT_INTERVAL_MINUTES=45, SLOT_COUNT=Math.ceil((CLOSE_MINUTE-FIRST_SLOT_MINUTE)/SLOT_INTERVAL_MINUTES); // Final partial slot ends at venue closing.
  let pendingRigLoads=0; // Tutorial acquisition waits for any cancelled asynchronous named combat rig to finish releasing.
  let deps, match = null, nextCheckAt = 0, lastResult = null, lastError = '', waitingFor = '';
  let schedule = null; // One seeded program per civil date. Only bouts that reach combat consume their slot.
  let restoredProgram = null; // Small save snapshot, consumed when the seeded program for that day is reconstructed.
  let signup = null; // Persist the player's selected predecessor and assigned opponent for the civil day.
  let unregisterClock; // Release the midnight handler if the festival runtime is initialized again.
  let arenaLayout, arenaRecipe, cachedArena, clubBoard=null; // Recompute world-space positions only when the effective layout changes.
  function prepareSchedule() {
    const day = deps?.day?.();
    if (!Number.isFinite(day) || schedule?.day === day) return;
    const seedKey = `${config.seedKey||venueId}:${window.__hobunjiPlayerProfile?.worldId || ''}:${day}`;
    let seed = 0; // Hash the world and civil date before opening an independent RNG stream.
    for (let i=0; i<seedKey.length; i++) seed = Math.imul(31,seed) + seedKey.charCodeAt(i) | 0;
    const random = window.VegetationCropRendering.mbRng(seed);
    const pairs = [];
    for (let i=0; i<roster.length; i++) for (let j=i+1; j<roster.length; j++) pairs.push([roster[i],roster[j]]);
    for (let i=pairs.length-1; i>0; i--) {
      const j = Math.floor(random() * (i+1));
      [pairs[i],pairs[j]] = [pairs[j],pairs[i]];
    }
    const slots = Array.from({length:SLOT_COUNT}, (_, index) => {
      const exhibition = index % 4 === 3;
      const fighters = (exhibition ? veterans : pairs.shift()).slice();
      if (random() < .5) fighters.reverse();
      return {minute:FIRST_SLOT_MINUTE + index * SLOT_INTERVAL_MINUTES, fighters, exhibition};
    });
    const restored = restoredProgram?.day===day ? restoredProgram : null;
    schedule = {day,slots,started:new Set(restored?.started||[]),completed:new Set(restored?.completed||[])};
    restoredProgram=null;
    if (signup?.day !== day) signup = null;
    nextCheckAt = 0;
    waitingFor = 'first scheduled bout';
  }
  function dueSlot() {
    const minute = deps.hour() * 60 + 1e-7; // Treat floating-point calendar edges as the authored minute.
    const index = Math.floor((minute - FIRST_SLOT_MINUTE) / SLOT_INTERVAL_MINUTES);
    return Number.isFinite(index) && !schedule?.started.has(index) ? schedule?.slots[index] : null;
  }
  const time = () => deps?.now?.() ?? window.SimClock?.now?.() ?? performance.now();
  const localPlayer = () => deps?.getPlayer?.();
  const label = w => w?.rec?.name || w?.rec?.displayName || w?.rec?.id || 'A duelist';
  function open() { return !!deps?.open?.() && deps.getArea() === areaId; }
  function arena() {
    if(config.interior) {
      if(cachedArena)return cachedArena;
      const station=(x,z,rotY,activity)=>({area:areaId,c:x-.5,r:z-.5,rotY,pose:'stand',activity,overrideOwner:'festival-duels'});
      // The existing trial room has a 16x16 floor; leave benches, stairs and perimeter paths untouched.
      return cachedArena={key:venueId,x:10.5,z:10.5,cos:1,sin:0,halfX:4,halfZ:3.5,board:null,
        west:station(8.5,10.5,90,'Preparing for a friendly duel'),east:station(12.5,10.5,270,'Preparing for a friendly duel'),
        spectators:[station(5.5,9.5,90,'Watching friendly duels'),station(15.5,9.5,270,'Watching friendly duels'),station(7.5,6.5,0,'Watching friendly duels'),station(13.5,6.5,0,'Watching friendly duels')]};
    }
    const layout = deps?.getLayout?.();
    const recipe = window.AuthoredFurniture?.peek?.('festivalDuelArena'); // The rendered paper, not a duplicated editor offset, defines the interaction anchor.
    if (layout === arenaLayout && recipe === arenaRecipe) return cachedArena;
    arenaLayout = layout; arenaRecipe=recipe;
    cachedArena = null;
    const p = layout?.decor?.find(p => p.key === 'festivalDuelArena' && (p.festivalLocale || p.locale)?.kind === 'duel');
    if (!p) return null;
    const locale = p.festivalLocale || p.locale, width = Number(locale.width), depth = Number(locale.depth);
    const angle = (Number(p.rotY) || 0) * Math.PI / 180;
    const signedX=Number(p.postSX ?? p.postScale ?? 1), signedZ=Number(p.postSZ ?? p.postScale ?? 1);
    const sx = Math.abs(signedX), sz = Math.abs(signedZ);
    if (!(width > 0 && depth > 0 && sx > 0 && sz > 0)) return null;
    const x = p.col + 3 + (Number(p.postX) || 0), z = p.row + 2.5 + (Number(p.postZ) || 0);
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const world = (dx,dz) => ({x:x+dx*sx*cos+dz*sz*sin,z:z-dx*sx*sin+dz*sz*cos}); // Three.js positive Y rotation.
    const station = (dx,dz,rotY,activity) => {
      const pt = world(dx,dz);
      return {area:'town',c:pt.x-.5,r:pt.z-.5,rotY:((rotY+(Number(p.rotY)||0))%360+360)%360,pose:'stand',activity,overrideOwner:'festival-duels'};
    };
    const paper=recipe?.parts?.find(part=>part.id==='duel-schedule-paper')?.transform;
    const bx=Number(paper?.x??-2.9)*signedX, bz=Number(paper?.z??2.482)*signedZ; // Fallback agrees with the authored sheet before the furniture cache loads.
    const board=(paper||!window.AuthoredFurniture?.peek)&&Number.isFinite(bx)&&Number.isFinite(bz)?{x:x+bx*cos+bz*sin,z:z-bx*sin+bz*cos}:null;
    return cachedArena = {key:[p.id,x,z,angle,sx,sz,width,depth].join(':'),x,z,cos,sin,halfX:width*sx/2,halfZ:depth*sz/2,
      board,
      west:station(-width/4,0,90,'Preparing for a friendly duel'),
      east:station(width/4,0,270,'Preparing for a friendly duel'),
      spectators:[station(-width/2-.5,-1,90,'Watching friendly duels'),station(width/2+.5,-1,270,'Watching friendly duels'),station(-width/2+.5,-depth/2-.5,180,'Watching friendly duels'),station(width/2-.5,-depth/2-.5,180,'Watching friendly duels')]};
  }
  function nearBoard() {
    if ((!config.interior&&!deps?.isFestivalDay?.()) || deps?.getArea?.() !== areaId) return false;
    const a=arena(), p=deps.getPlayerTile(); // The interior provider reads the live authored mesh; the exterior uses its cached placement.
    const board=config.interior?(typeof clubBoard==='function'?clubBoard():clubBoard):a?.board;
    return !!board&&!!p&&Number.isFinite(board.x)&&Number.isFinite(board.z)&&Math.hypot(p.c-board.x,p.r-board.z)<=1.65;
  }
  function canOpenBoard() { return nearBoard()&&!deps.blocked?.()&&!deps.paused?.(); } // Read access and signup access differ while the reader owns the pause.
  function watching(a=arena()) {
    const p=deps?.getPlayerTile?.();
    return !!a && deps.getArea()===areaId && !!p && pointInside(a,p.c,p.r,4);
  }
  function recordsById() {
    // Build once on a board read or infrequent opponent recovery, never per fighter/per frame.
    return new Map([...(deps?.getNpcs?.()||[]),...(deps?.getWalkers?.()||[]).filter(w=>!w._doorstepVisitor).map(w=>w.rec)].filter(rec=>rec?.id).map(rec=>[rec.id,rec]));
  }
  function fighterName(id,records=recordsById()) {
    return label({rec:records.get(id)||{id:id.replace(/_/g,' ')}});
  }
  function validOpponent(rec) {
    return !!rec&&!rec.dead&&!rec.deceased&&deps.canFight?.(rec)!==false;
  }
  function chooseOpponent(index,records=recordsById()) {
    const eligible=roster.filter(id=>!schedule.slots[index].fighters.includes(id)&&validOpponent(records.get(id)));
    return eligible.length?eligible[(schedule.day+index)%eligible.length]:null;
  }
  function afterClosing() { return deps.hour()*60+1e-7>=CLOSE_MINUTE; }
  function slotEnd(slot) { return Math.min(CLOSE_MINUTE,slot.minute+SLOT_INTERVAL_MINUTES); }
  function markReady(reason) {
    if(!signup||signup.ready||signup.done||afterClosing())return false;
    signup.ready=true; signup.readyReason=reason;
    return true;
  }
  function clockLabel(minute) {
    const local=((minute%1440)+1440)%1440; // Overnight meetings retain an unwrapped internal clock but display ordinary hours.
    return String(Math.floor(local/60)).padStart(2,'0')+':'+String(local%60).padStart(2,'0');
  }
  function boardData() {
    if(!deps?.isFestivalDay?.()) return config.interior?{venueId,title,rows:[],next:-1,closed:true,canSign:false,notice:'Meetings every Naru and Hronu, 21:00–02:00.'}:null;
    prepareSchedule();
    if (!schedule) return null;
    const minute=deps.hour()*60+1e-7, closed=afterClosing(), records=recordsById();
    const activeIndex=match?.slot ? schedule.slots.indexOf(match.slot) : -1;
    const next=activeIndex>=0 ? activeIndex : schedule.slots.findIndex((s,i)=>!schedule.started.has(i) && slotEnd(s)>minute);
    const rows=schedule.slots.map((s,i)=>({index:i, time:clockLabel(s.minute), fighters:s.fighters.map(id=>fighterName(id,records)), exhibition:s.exhibition,
      status:i===activeIndex?(match.phase==='approach'?'Preparing':'In progress'):schedule.completed.has(i)?'Played':schedule.started.has(i)?'Interrupted':slotEnd(s)<=minute?'Elapsed':'Upcoming',
      signable:!closed&&(i===activeIndex||(!schedule.started.has(i)&&slotEnd(s)>minute))}));
    return {venueId,title,closeMinute:CLOSE_MINUTE,notice:config.notice,rows, next, closed, suspended:!!deps.suspended?.(), signup:signup?{...signup,active:!!match?.signup,expired:closed&&!signup.done&&!match?.signup,opponentName:fighterName(signup.opponent,records),time:clockLabel(signup.dueMinute)}:null,
      canSign:nearBoard()&&next>=0&&!closed&&!deps.suspended?.()&&!signup};
  }
  function saveReservation() {
    try {
      if(deps.save?.()!==false)return true;
      lastError='Duel reservation save rejected';
    } catch(error) { lastError=String(error?.message||error); }
    window.__farmLog?.('[festival duels] '+lastError,'warn');
    return false;
  }
  function signUp(after) {
    const data=boardData(); // Revalidate on the actual interaction, not the displayed snapshot.
    if (!data?.canSign) return {ok:false,message:'No open signup is available today.'};
    const index=after===undefined?data.next:after; // Default to the next bout; later upcoming bouts may also be chosen.
    if (!Number.isInteger(index)||!data.rows[index]?.signable) return {ok:false,message:'Choose an upcoming bout.'};
    const predecessor=schedule.slots[index];
    const records=recordsById(), opponent=chooseOpponent(index,records); // Stable seed; veterans never enter a player signup.
    if (!opponent) return {ok:false,message:'No eligible opponent is available.'};
    signup={day:schedule.day,after:index,opponent,dueMinute:slotEnd(predecessor),ready:false,done:false};
    if(!saveReservation()){signup=null;return {ok:false,message:'Could not save your signup. Please try again.'};}
    return {ok:true,message:'Signed up against '+fighterName(opponent,records)+'.'};
  }
  function cancelSignup() {
    if (!nearBoard() || !signup || signup.done || match?.signup || afterClosing()) return {ok:false,message:'No pending signup to cancel.'};
    const previous=signup; // A failed withdrawal must not silently discard a saved reservation.
    signup=null;
    if(!saveReservation()){signup=previous;return {ok:false,message:'Could not save your withdrawal. Please try again.'};}
    return {ok:true,message:'Signup withdrawn.'};
  }
  function restoreSignup(saved) {
    signup=null;
    if (!saved || !Number.isFinite(saved.day) || !Number.isInteger(saved.after) || saved.after<0 || saved.after>=SLOT_COUNT ||
      !rosterSet.has(saved.opponent) || !Number.isFinite(saved.dueMinute)) return;
    signup={day:saved.day,after:saved.after,opponent:saved.opponent,dueMinute:Math.min(CLOSE_MINUTE,FIRST_SLOT_MINUTE+(saved.after+1)*SLOT_INTERVAL_MINUTES),ready:!!saved.ready,done:!!saved.done,readyReason:['observed','elapsed'].includes(saved.readyReason)?saved.readyReason:null};
  }
  function serializeProgram() {
    return schedule?{day:schedule.day,started:[...schedule.started],completed:[...schedule.completed]}:restoredProgram;
  }
  function restoreProgram(saved) {
    restoredProgram=null;
    if(!Number.isFinite(saved?.day))return;
    const indexes=value=>Array.isArray(value)?[...new Set(value.filter(i=>Number.isInteger(i)&&i>=0&&i<SLOT_COUNT))]:[];
    const started=indexes(saved.started);
    restoredProgram={day:saved.day,started,completed:indexes(saved.completed).filter(i=>started.includes(i))};
  }
  function pointInside(a,x,z,margin=0) {
    const dx=x-a.x,dz=z-a.z;
    return Math.abs(dx*a.cos-dz*a.sin)<=a.halfX+margin && Math.abs(dx*a.sin+dz*a.cos)<=a.halfZ+margin;
  }
  function ready(w,t) {
    return w?.area===areaId && !!w.root?.parent && Math.hypot(w.root.position.x-t.c-.5,w.root.position.z-t.r-.5)<.65;
  }
  function playerReady(t) {
    const p=deps.getPlayerTile();
    return !!p && Math.hypot(p.c-t.c-.5,p.r-t.r-.5)<.75;
  }
  function available(w, allowTravel = false) {
    const rec=w?.rec;
    return !!rec?.id && !rec.dead && !rec.deceased && !w._doorstepVisitor && !!w.root && (allowTravel || (w.area===areaId && !!w.root.parent))
      && !w.combatTutorialSuspended && !w._npcUpdateError && !window.FamilyBabyBurdens?.isProxyActive?.(rec.id) && !window.NpcInteractionPolicy?.isSleeping?.(w)
      && (!w.currentScheduleTarget?.overrideOwner || ['festivals','festival-duels','fight-club'].includes(w.currentScheduleTarget.overrideOwner));
  }
  function canInvite(w) {
    return open() && deps.canAcquire?.()!==false && !!arena() && rosterSet.has(w?.rec?.id) && available(w) && deps.canFight?.(w.rec)!==false;
  }
  // Sleep is revalidated for the whole approach, not just at invitation:
  // a fighter who falls asleep on the way to the ring (or while its combat
  // rig loads) cancels the bout instead of fighting as a lying rig. The
  // sleeper is never woken; cleanup releases the reservation and any rig.
  function fighterAsleep(m) {
    return m.walkers.some(w=>window.NpcInteractionPolicy?.isSleeping?.(w));
  }
  function autonomousBlocked() {
    return deps.blocked?.() || window.NpcCommandWheel?.isOpen?.();
  }
  function ringFreeForInvitation() {
    return !match || (!match.playerBout && match.phase === 'approach');
  }
  function reserve(m,w,target) {
    m.targets.set(w.rec.id,target);
    m.reserved.push(w); // Invalidate these same walker leases when the bout releases its stations.
    w._npcScheduleDecision = null; // Replace a leased meal, home or wandering target immediately.
    window.NpcSharedMeals?.interrupt?.(w.rec.id);
    window.NpcDrinkInteraction?.stopAutonomous?.(w);
    window.FurnitureTableSystem?.setSeatTarget?.(w.rec.id,null);
  }
  function makeMatch(walkers,playerBout,a,slot=null) {
    const m = {arena:a,walkers,playerBout,slot,day:deps.day(),schedule:slot?schedule:null,exhibition:!!slot?.exhibition,player:playerBout?localPlayer():null,phase:'approach',startedAt:time(),calledHour:slot?deps.hour():null,
      targets:new Map(),actors:[],hits:new Map(),original:null,winner:null,reason:null,reserved:[]}; // One encounter owns all temporary state.
    if (playerBout && !m.player) return null;
    match=m;
    if (playerBout) reserve(m,walkers[0],a.east);
    else { reserve(m,walkers[0],a.west); reserve(m,walkers[1],a.east); }
    const exclude=new Set([...walkers.map(w=>w.rec.id),'father_hunundi_hodu','foroji_funji','kaboku_kunji']);
    const audience=(deps.getWalkers()||[]).filter(w=>available(w)&&!exclude.has(w.rec.id));
    audience.sort((u,v)=>Math.hypot(u.root.position.x-a.x,u.root.position.z-a.z)-Math.hypot(v.root.position.x-a.x,v.root.position.z-a.z));
    let audienceIndex=0;
    for(const target of a.spectators) {
      if(audienceIndex>=audience.length)break;
      if(deps.canStandAt?.(areaId,target.c,target.r)===false)continue;
      reserve(m,audience[audienceIndex++],target);
    }
    return m;
  }
  function challenge(w) {
    const reject = message => { deps?.toast?.(message,false); return {ok:false,message}; };
    if (match?.signup) return reject('Your scheduled duel is already being prepared.');
    if (!ringFreeForInvitation()) return reject('The arena is busy. Ask again after the duel.');
    if (!canInvite(w) || deps.blocked?.() || deps.canStartPlayer?.()===false || !localPlayer()) return reject('You or that fighter is unavailable.');
    const p = deps.getPlayerTile();
    if (!p || Math.hypot(p.c-w.root.position.x,p.r-w.root.position.z)>6) return reject('Approach the fighter first.');
    if (match) cleanup(match,'invitation-took-priority'); // An approaching scheduled pair can still fight later in its slot.
    makeMatch([w],true,arena());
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
    for (const w of m.reserved) w._npcScheduleDecision = null;
    nextCheckAt=time()+RETRY_MS;
    lastResult={fighters:m.walkers.map(w=>w.rec.id),playerBout:m.playerBout,exhibition:m.exhibition,winner:m.winner===m.player&&m.playerBout?'player':m.winner?.npcId||null,reason,scores:[...m.hits.values()]};
    const completed=m.enteredCombat&&(!!m.winner||reason==='time-limit'||reason==='fighter-left-ring');
    if(completed&&m.slot)m.schedule.completed.add(m.schedule.slots.indexOf(m.slot));
    if (signup && signup.day===m.day && reason!=='reset' && deps.day()===m.day) {
      let changed=false; // Save only after the borrowed player combat state has been released.
      if (completed && m.slot===schedule?.slots[signup.after] && watching(m.arena)) changed=markReady('observed');
      if (m.signup && m.enteredCombat && !signup.done) { signup.done=true; changed=true; }
      if(changed&&!saveReservation())deps.toast?.('Duel progress could not be saved. Save again before leaving the game.',false);
    }
    if(m.playerBout&&reason!=='reset')deps.toast?.(m.winner===m.player?'You won the friendly duel!':m.winner?'Your opponent wins the friendly duel.':'Friendly duel ended.',m.winner===m.player);
    else if(m.winner)window.__farmLog?.('[festival duels] '+m.winner.npcId+' won','social');
  }
  async function begin(m) {
    if(fighterAsleep(m)) { cleanup(m,'fighter-asleep'); return; } // Fell asleep at the ring: no rig, no borrowed gear, no wake.
    m.phase='loading'; m.startedAt=time();
    try {
      for(const w of m.walkers) {
        const target=m.targets.get(w.rec.id);
        let actor;
        pendingRigLoads++;
        try { actor=await window.NpcCombatProfiles?.spawn?.(w.rec.id,{area:areaId,c:target.c+.5,r:target.r+.5,festivalDuel:true}); }
        finally { pendingRigLoads--; }
        if(match!==m||!open()||deps.day()!==m.day||((m.slot||m.signup)&&!watching(m.arena))||deps.paused?.()||deps.blocked?.()||fighterAsleep(m)){
          releaseActor(actor);
          if(match===m)cleanup(m,fighterAsleep(m)?'fighter-asleep':'loading-interrupted');
          return;
        } // Asset loading is asynchronous: revalidate attendance, modal ownership and sleep before activation.
        if(!actor)throw Error('Combat rig unavailable: '+w.rec.id);
        actor._festivalDuel=true; actor.maxHealth=100;actor.health=100;actor.stamina=actor.maxStamina;actor.footing=actor.maxFooting;
        actor.facing=(target.rotY===90?0:Math.PI)+Math.atan2(m.arena.sin,m.arena.cos); // Replaced below by exact opponent bearing.
        actor.attackCooldownT=1;actor.afflictions={};m.actors.push(actor);
      }
      if(fighterAsleep(m)) { cleanup(m,'fighter-asleep'); return; } // Last check before borrowing the player's equipment / entering combat.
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
      if (m.slot) m.schedule.started.add(m.schedule.slots.indexOf(m.slot));
      m.phase='fighting';m.enteredCombat=true;m.startedAt=time();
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
      if(!open()||deps.day()!==m.day||!a||a.key!==m.arena.key||m.walkers.some(w=>w.rec.dead||w.rec.deceased||
        ((m.phase!=='approach'||(m.playerBout&&!m.signup))&&(w.area!==areaId||!w.root?.parent)))){cleanup(m,'festival-or-area-changed');return;}
      if(m.slot && !watching(a)){cleanup(m,'player-left-arena');return;} // Away from the ring the programme advances abstractly, without simulating hidden combat.
      if(m.signup && m.phase==='approach' && !watching(a)){cleanup(m,'player-left-approach');return;} // Preserve the reservation without an invisible or remote fight.
      if((m.phase==='approach'||m.phase==='loading')&&fighterAsleep(m)){cleanup(m,'fighter-asleep');return;} // Fell asleep approaching/loading: release reservation and any rig, never wake them into combat.
      if(deps.paused?.()){
        // SimClock is a synchronized wall-time clock. Pausing must not burn the approach or fight timer.
        if(m.pausedAt==null)m.pausedAt=now;
        return;
      }
      if(m.pausedAt!=null){m.startedAt+=Math.max(0,now-m.pausedAt);m.pausedAt=null;}
      if(m.phase==='approach') {
        const timedOut = (m.slot || m.signup) ? deps.hour() - m.calledHour >= MAX_AUTONOMOUS_APPROACH_HOURS : now - m.startedAt > APPROACH_MS;
        if (timedOut) { cleanup(m,'approach-timeout'); return; }
        if(!(m.playerBout ? deps.blocked?.() : autonomousBlocked()) && m.walkers.every(w=>ready(w,m.targets.get(w.rec.id)))&&(!m.playerBout||(deps.canStartPlayer?.()!==false&&playerReady(a.west))))void begin(m);
      } else if(m.phase==='loading') {
        if(now-m.startedAt>APPROACH_MS)cleanup(m,'load-timeout');
      } else if(m.phase==='fighting') {
        if(m.actors.some(actor=>actor._festivalDuelRemoved||!pointInside(a,actor.x/deps.tile,actor.y/deps.tile,.15))){cleanup(m,'fighter-left-ring');return;}
        if(m.playerBout){const p=deps.getPlayerTile();if(!p||!pointInside(a,p.c,p.r,.15)){cleanup(m,'player-left-ring');return;}}
        if(now-m.startedAt>BOUT_MS)cleanup(m,'time-limit');
      }
      return;
    }
    if (!deps?.isFestivalDay?.()) {
      // Retire the prior schedule and reservation when the venue's date advances.
      if((signup&&signup.day!==deps?.day?.())||(schedule&&schedule.day!==deps?.day?.())||(restoredProgram&&restoredProgram.day!==deps?.day?.())){
        signup=null;schedule=null;restoredProgram=null;waitingFor='';
      }
      return;
    }
    prepareSchedule(); // Restores and debug jumps can arrive after midnight.
    if (deps.paused?.() || now < nextCheckAt) return;
    if (signup && deps.hour()*60+1e-7>=signup.dueMinute && markReady('elapsed')) {
      if(!saveReservation())deps.toast?.('Duel progress could not be saved. Save again before leaving the game.',false); // A missed or interrupted predecessor advances on its 45-minute boundary; never invent a winner.
    }
    if (!open() || !watching() || afterClosing() || deps.canAcquire?.()===false) return; // No offscreen combat; only the programme clock advances away from the ring.
    if (signup?.ready && !signup.done && watching() && !autonomousBlocked() && deps.canStartPlayer?.()!==false && localPlayer()) {
      nextCheckAt=now+RETRY_MS;
      const a=arena(), walkers=deps.getWalkers()||[];
      let w=walkers.find(w=>w.rec?.id===signup.opponent&&available(w,true));
      if(!w||!validOpponent(w.rec)) {
        const records=recordsById(), record=records.get(signup.opponent);
        // Reassign only a permanently invalid known fighter, not a temporarily travelling/leased walker.
        if(record&&!validOpponent(record)) {
          const replacement=chooseOpponent(signup.after,records);
          if(replacement&&replacement!==signup.opponent) {
            signup.opponent=replacement;
            if(!saveReservation())deps.toast?.('Your replacement opponent could not be saved. Save again before leaving the game.',false);
            deps.toast?.('Your new scheduled opponent is '+fighterName(replacement,records)+'.',true);
            w=walkers.find(w=>w.rec?.id===replacement&&available(w,true));
          }
        }
      }
      if (a && w && validOpponent(w.rec)) {
        const called=makeMatch([w],true,a);
        if(called) { called.signup=true; called.calledHour=deps.hour(); deps.toast?.('Your scheduled duel is ready! Meet '+label(w)+' at the west starting position.',true); }
      }
      if(!match)waitingFor='waiting for scheduled opponent '+signup.opponent;
      // Missing opponents must not starve the ordinary program. Try again after the normal retry interval.
      if(match) return;
    }
    const slot = dueSlot();
    if (!slot) { waitingFor = 'next scheduled bout'; return; }
    if (autonomousBlocked()) { waitingFor = 'arena busy'; return; }
    nextCheckAt = now + RETRY_MS;
    const a = arena();
    if (!a) { waitingFor = 'arena missing'; return; }
    const rosterWalkers = deps.getWalkers() || [];
    const fighters = slot.fighters.map(id => rosterWalkers.find(w => w.rec?.id === id && available(w,true)));
    const missing = slot.fighters.filter((id,i) => !fighters[i] || deps.canFight?.(fighters[i].rec)===false);
    if (missing.length) { waitingFor = 'waiting for '+missing.join(', '); return; }
    waitingFor = '';
    makeMatch(fighters,false,a,slot);
  }
  function clear() {
    if (match) cleanup(match,'reset');
    schedule = null;
    restoredProgram = null;
    signup = null;
    nextCheckAt = 0;
    lastResult = null;
    lastError = waitingFor = '';
    arenaLayout = arenaRecipe = cachedArena = null;
  }
  function init(injected) {
    clear();
    deps = injected;
    unregisterClock?.();
    unregisterClock = !config.interior?window.CalendarSystem?.registerClockHandlers?.({
      onHour: ({hour}) => { if (hour === 0 && deps.isFestivalDay()) prepareSchedule(); },
    }):null;
  }
  const attendance=new Map([...roster,...veterans].map((id,index)=>[id,{area:areaId,c:index<4?5:15,r:5+(index%4)*2,rotY:index<4?90:270,pose:'stand',activity:'Attending fight club',overrideOwner:'fight-club'}])); // Seven distinct, clear perimeter positions.
  function attendanceTarget(rec) {
    if(!config.interior||!attendance.has(rec?.id)||!deps?.isFestivalDay?.()||deps.hour()*60<FIRST_SLOT_MINUTE||afterClosing()||deps.suspended?.()||rec?.dead||rec?.deceased||rec?.visitorPresence)return null;
    return attendance.get(rec?.id)||null;
  }
  return {init,clear,prepareSchedule,update,canInvite,challenge,targetFor,attendanceTarget,canHit,recordHit,defeat,nearBoard,canOpenBoard,boardData,signUp,cancelSignup,restoreSignup,
    setBoardPosition:position=>{clubBoard=typeof position==='function'?position:position?{x:position.x,z:position.z}:null;},
    ownsMatch:()=>!!match,hasPendingRig:()=>pendingRigLoads>0,
    serializeProgram,restoreProgram,
    // A save during an already-started player bout must not offer the same bout again on reload.
    serializeSignup:()=>signup?{...signup,done:signup.done||!!(match?.signup&&match.enteredCombat)}:null,
    originalEquipment:()=>match?.original||null,removed:actor=>{if(actor?._festivalDuel)actor._festivalDuelRemoved=true;},
    playerCanTarget:actor=>!actor?._festivalDuel||canHit(localPlayer(),actor),
    playerActive:()=>!!(match?.playerBout&&match.original),
    cancel:()=>{if(match)cleanup(match,'cancelled');},
    diagnostics:()=>({roster:[...roster],veterans:[...veterans],phase:match?.phase||'idle',fighters:match?.walkers.map(w=>w.rec.id)||[],
      exhibition:!!match?.exhibition,playerBout:!!match?.playerBout,starts:match?{west:match.arena.west,east:match.arena.east}:null,
      scores:match?[...match.hits.values()]:[],spectators:match?[...match.targets.keys()].filter(id=>!match.walkers.some(w=>w.rec.id===id)):[],
      scheduleDay:schedule?.day,schedule:schedule?.slots.map((slot,index)=>({...slot,fighters:[...slot.fighters],started:schedule.started.has(index),completed:schedule.completed.has(index)})),
      signup:signup?{...signup}:null,waitingFor:match?'':waitingFor,lastResult,lastError})};
  }
  const festival=createVenue({id:'hachutukara',seedKey:'hachutukara-duels',title:'Hachutukara · Friendly duels',area:'town',firstMinute:915,closeMinute:1320});
  const club=createVenue({id:'watchhouse',title:'Watch House · Fight club',area:'map_i_watchhouse_arena',firstMinute:1260,closeMinute:1560,interior:true,notice:'Every Naru and Hronu · 21:00–02:00'});
  let sharedDeps; // Common combat, save and calendar adapters are injected once by FestivalSystem.
  const clubArea='map_i_watchhouse_arena';
  const clubSelected=()=>sharedDeps?.getArea?.()===clubArea;
  const venue=()=>clubSelected()?club:festival;
  const matchOwner=()=>festival.ownsMatch()?festival:club.ownsMatch()?club:null;
  const meetingWeekdays=new Set(['Naru','Hronu']);
  // The calendar keeps the opening date and weekday until 06:00. Use its
  // continuous hour so midnight advances the same meeting rather than reseeding it.
  function clubHour() { return sharedDeps.representedHour(); }
  function clubMeetingDay() { return meetingWeekdays.has(sharedDeps.weekday()); }
  function clubSuspended() { return !!(window.CombatTutorial?.active?.()||window.CombatTutorial?.originalEquipment?.()); } // Includes tutorial loading/travel before its room becomes active.
  const canAcquire=()=>!festival.hasPendingRig()&&!club.hasPendingRig()&&!clubSuspended(); // Both venues wait for outstanding civilian rig cleanup and tutorial ownership before acquiring a new encounter.
  window.FestivalDuels={
    ...festival,
    init(deps){sharedDeps=deps;festival.init({...deps,canAcquire});club.init({...deps,canAcquire,hour:clubHour,isFestivalDay:clubMeetingDay,suspended:clubSuspended,
      open:()=>clubMeetingDay()&&clubHour()>=21&&clubHour()<26&&!clubSuspended()});},
    clear(){festival.clear();club.clear();},
    update(){// Clean the previous area's encounter before allowing the current venue to acquire actors.
      if(clubSelected()){festival.update();club.update();}else{club.update();festival.update();}
    },
    nearBoard:()=>venue().nearBoard(),canOpenBoard:()=>venue().canOpenBoard(),boardData:()=>venue().boardData(),
    signUp:index=>venue().signUp(index),cancelSignup:()=>venue().cancelSignup(),
    canInvite:w=>(!matchOwner()||matchOwner()===venue())&&venue().canInvite(w),
    challenge:w=>matchOwner()&&matchOwner()!==venue()?{ok:false,message:'Another duel is ending.'}:venue().challenge(w),
    targetFor:rec=>festival.targetFor(rec)||club.targetFor(rec),
    clubAttendance:rec=>club.attendanceTarget(rec),
    setClubBoard:position=>club.setBoardPosition(position),
    canHit:(...args)=>(matchOwner()||venue()).canHit(...args),
    recordHit:(...args)=>matchOwner()?.recordHit(...args)||false,
    defeat:actor=>matchOwner()?.defeat(actor)||false,
    playerCanTarget:actor=>(matchOwner()||venue()).playerCanTarget(actor),
    playerActive:()=>!!matchOwner()?.playerActive(),
    originalEquipment:()=>matchOwner()?.originalEquipment()||null,
    cancel:()=>matchOwner()?.cancel(),
    prepareTutorial(){
      // Release borrowed equipment and civilian rig ownership before the tutorial captures its own player snapshot.
      const owner=matchOwner();if(owner)owner.cancel();
      return !festival.hasPendingRig()&&!club.hasPendingRig();
    },
    serializeClub:()=>({program:club.serializeProgram(),signup:club.serializeSignup()}),
    restoreClub:saved=>{club.restoreProgram(saved?.program);club.restoreSignup(saved?.signup);},
    diagnostics:()=>({...venue().diagnostics(),venue:clubSelected()?'watchhouse':'hachutukara',club:club.diagnostics()})
  };
})();
