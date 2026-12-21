(() => {
  'use strict';

  // NPC Activity Planner: the orchestrator (design doc §46's "activity
  // scoring, replanning, interruptions, fallbacks, free-time behavior,
  // personality modifiers"). This is the module npc-scheduling.js's
  // resolveNpcScheduleTarget bridge actually calls.
  //
  // Responsibilities, in the order a single resolveNpcTarget() call walks
  // through them:
  //   1. Ask npc-agenda.js which of this NPC's beats are eligible right now.
  //   2. If a compelling nearby social stimulus exists and the top beat
  //      isn't critical, suspend it in favor of free time (which will very
  //      likely — but isn't guaranteed to — pick watchPerformance itself).
  //   3. Otherwise try to resolve the top beat, then lower-priority
  //      eligible beats, via npc-activities.js.
  //   4. Anything that doesn't resolve falls through to the free-time
  //      planner, which — for an NPC that actually has a walker — always
  //      returns *something* (worst case: local wander). A destination
  //      target is never bare null for an NPC already living in the world.
  //
  // One deliberate simplification, called out because it's easy to assume
  // otherwise from the design doc's "SUSPEND WORK ↓ WATCH PERFORMANCE ↓ ...
  // ↓ RESUME WORK" diagram (§22): there is no persistent suspended-activity
  // state machine here. Every call recomputes the best current beat fresh
  // from scratch (exactly like the legacy resolver already did every
  // tick) and only *additionally* asks "is something more interesting
  // happening right now". "Resume" isn't a stored transition — it's simply
  // what happens automatically the next tick the interruption gate doesn't
  // fire, because the same time-window beat is, again, the best eligible
  // one. memory.suspendedBeatId exists purely so the debug panel and logs
  // can say what's suspended; nothing reads it to decide behavior. This is
  // the "keep the math simple, don't build a heavy simulation" tradeoff
  // design doc §42/§55 explicitly asks for.
  //
  // In addition to explicit leisure commitments and social sessions,
  // memory.offscreenCache (design doc §2/§54): an NPC the player currently
  // cannot see gets a full fresh replan only every OFFSCREEN_RECHECK_INTERVAL_MS,
  // not every call — this redesign adds real planning work on top of what
  // the legacy resolver already did every frame for every NPC regardless of
  // area, so without this the net effect would be *more* off-screen cost,
  // the opposite of what §54 asks for. A visible NPC (or one with no walker
  // yet) is never throttled.
  let deps = null;
  function init(injectedDeps) {
    deps = injectedDeps;
    memoryByNpcId.clear();
    invitationsByNpc.clear(); childPlayByNpc.clear();
    familiarity.clear();
    familiarityOwner = null;
  }

  function nowMs() { return typeof performance !== 'undefined' ? performance.now() : Date.now(); }
  function clamp01(x) { return Math.max(0, Math.min(1, x)); }
  function sceneObserved(area) {
    return window.OffAreaNpcTick?.isSceneObserved?.(area) ?? (area === deps?.getCurrentArea?.());
  }
  function currentGameMinutes() { return Math.round(window.CalendarSystem.getHour() * 60); }

  // A no-agenda NPC's one and only beat: "whatever the legacy resolver
  // says". obligation 'duty' matches the legacy system's own behavior —
  // always follow the schedule rigidly — as closely as an obligation label
  // can; the point of this tier isn't to *change* legacy behavior, it's to
  // make its failures recoverable instead of freezing (see the
  // hasExistingWalker branch below).
  const LEGACY_BEATS = Object.freeze([Object.freeze({
    id: 'legacy', activity: 'legacyScheduleActivity', obligation: 'duty', alwaysEligible: true, activityLabel: '',
  })]);

  function getBeatsForRec(rec) {
    return (Array.isArray(rec?.agenda) && rec.agenda.length) ? rec.agenda : LEGACY_BEATS;
  }

  // ── Per-NPC short-term memory (design doc §32) ──────────────────────
  // Ephemeral, in-memory only (never persisted/saved) — ordinary
  // moment-to-moment activity state is exactly what design doc §4 says
  // should *not* survive beyond the current session. A page reload clears
  // it, same as every other runtime-only NPC walker state today.
  const memoryByNpcId = new Map();
  function getMemory(npcId) {
    let m = memoryByNpcId.get(npcId);
    if (!m) {
      m = {
        lastActivityId: null, lastPartnerId: null, lastBeatId: null, lastObligation: null,
        lastStatus: null, lastSource: null, lastReason: '', lastReplanAtMin: null,
        recentStationIds: [], suspendedBeatId: null,
        lastInterruptCheckMs: 0, lastInterruptResult: null,
        noticedStimulusId: null, noticedAtMs: 0,
        cooldownUntilMs: {}, lastOpportunityScores: [],
      };
      memoryByNpcId.set(npcId, m);
    }
    return m;
  }

  const COOLDOWN_MS = 4000; // How long a specific failed beat is skipped before retrying — long enough not to spam loadBuildingScene/logs every frame, short enough that a WAITING_FOR_WORLD beat picks back up quickly once its area finishes loading.
  const OFFSCREEN_RECHECK_INTERVAL_MS = 2500; // How stale a cached target may get for an NPC the player currently cannot see (design doc §2/§54) — imperceptible off-screen, but keeps a full replan from running every frame for every NPC in the game regardless of visibility.
  function isOnCooldown(memory, beatId, t) { return (memory.cooldownUntilMs[beatId] || 0) > t; }
  function setCooldown(memory, beatId, t) { memory.cooldownUntilMs[beatId] = t + COOLDOWN_MS; }

  // Logged once per exact (npc, beat, status, reason) tuple, ever — an
  // authoring bug (a renamed station, a typo'd role) doesn't fix itself by
  // waiting, so re-logging it every few seconds forever would only be
  // noise (design doc §50: "do not spam continuously every frame").
  const _loggedFailureKeys = new Set();
  function logFailure(npcId, beat, res) {
    const key = `${npcId}|${beat.id}|${res.status}|${res.reason}`;
    if (_loggedFailureKeys.has(key)) return;
    _loggedFailureKeys.add(key);
    const level = res.status === 'WAITING_FOR_WORLD' ? 'info' : 'warn';
    window.__farmLog?.(`[planner] ${npcId}: "${beat.activity}" (beat "${beat.id}") → ${res.status}${res.reason ? ` — ${res.reason}` : ''}`, level);
  }

  function buildCtx(rec, walker) {
    const absolute = window.CalendarSystem?.getAbsoluteGameHour?.();
    const day = window.CalendarSystem?.civilDayForRawDay?.() ?? (Number.isFinite(absolute) ? Math.floor(absolute/24) : deps.calendar.day); // Agenda seeds track the midnight civil day, not the raw simulation day that advances at 06:00.
    const weekdayName = window.CalendarSystem.weekdayNameForDay?.(day) ?? window.CalendarSystem.currentWeekdayName();
    const nowMin = currentGameMinutes();
    return {
      rec, npcId: rec?.id, walker, area: walker?.area || null,
      now: { nowMin, day, weekdayName },
      planner: window.NpcActivityPlanner,
    };
  }

  // ── Stimulus interruption gate (design doc §22-25) ──────────────────
  const INTERRUPT_CHECK_INTERVAL_MS = 500; // Throttled — never a per-frame stimulus scan (design doc §54).
  const INTEREST_THRESHOLD = 0.28;
  // A crowd should gather gradually — "one NPC looks over, one approaches,
  // another sits nearby..." (design doc §43) — not everyone converging the
  // instant a stimulus clears the interest bar. NOTICE_DELAY_BASE_MS..+SPREAD_MS
  // is how long an NPC "sits with" a compelling stimulus before actually
  // committing, individually varied per (npc, stimulus instance) so the
  // most drawn-in react first and the rest trickle in over the next few
  // seconds instead of all at once.
  const NOTICE_DELAY_BASE_MS = 600;
  const NOTICE_DELAY_SPREAD_MS = 5000;
  function checkStimulusInterruption(rec, walker, topBeat, memory) {
    if (topBeat.interruptibility === 0) return null;
    const t = nowMs();
    const key=walker.area+':'+topBeat.id;
    if (memory.interruptContext===key && t - memory.lastInterruptCheckMs < INTERRUPT_CHECK_INTERVAL_MS) return memory.lastInterruptResult;
    if (memory.interruptContext!==key) {memory.interruptContext=key;memory.noticedStimulusId=null;memory.lastInterruptResult=null;}
    memory.lastInterruptCheckMs = t;
    window.NpcSocialStimuli?.pollPlayerMusic?.();
    const pos = walker.root.position;
    const found = window.NpcSocialStimuli?.strongestNear?.(walker.area, pos.x, pos.z,['music','dance','performance']);
    if (!found) { memory.noticedStimulusId = null; memory.lastInterruptResult = null; return null; }
    const personality = rec?.personality || {};
    const musicalInterest = clamp01(personality.musicalInterest ?? 0.5);
    const sociability = clamp01(personality.sociability ?? 0.5);
    const obligationResistance = window.NpcAgenda.obligationWeight(topBeat.obligation) / window.NpcAgenda.obligationWeight('critical');
    const interest = found.proximity * found.stimulus.strength * (0.5 + 0.5 * musicalInterest) * (0.7 + 0.3 * sociability) - obligationResistance * 0.4 - (0.5 - clamp01(topBeat.interruptibility ?? 0.5)) * 0.18;
    if (interest <= INTEREST_THRESHOLD) { memory.noticedStimulusId = null; memory.lastInterruptResult = null; return null; }

    const stimId = found.stimulus.id;
    if (memory.noticedStimulusId !== stimId) { memory.noticedStimulusId = stimId; memory.noticedAtMs = t; }
    const noticeDelayMs = NOTICE_DELAY_BASE_MS + window.NpcAgenda.dailySeed(rec?.id, 0, `notice:${stimId}`) * NOTICE_DELAY_SPREAD_MS * (1 - 0.5 * clamp01(interest));
    const result = (t - memory.noticedAtMs >= noticeDelayMs) ? found : null;
    memory.lastInterruptResult = result;
    return result;
  }

  // ── Free-time planner (design doc §16/§42/§44) ──────────────────────
  // Every gap, break, failure, or spontaneous moment funnels through here.
  // Opportunity primitives (never call back into runFreeTime — see the
  // module comment above about avoiding recursion) each contribute a
  // scored candidate; the highest wins, with `wander` always present as an
  // unconditional floor so this function can never come back empty
  // (design doc §17's terminal-fallback invariant).
  const FREE_TIME_BASE = { wander: 5, sit: 12, chat: 18, watchPerformance: 22 };
  const FREE_TIME_LABELS = { wander: 'Wandering', sit: 'Sitting', chat: 'Chatting', watchPerformance: 'Watching a performance' };
  function seedNoise(npcId, day, salt) { return (window.NpcAgenda.dailySeed(npcId, day, `freetime:${salt}`) - 0.5) * 4; }

  // Social history is world scoped and bounded. It never rewrites authored kinship,
  // marriage or friendship tags; familiarity is a separate, modest preference.
  const familiarity = new Map();
  let matureFriends = new Map(); // Indexed learned friendships; no per-NPC scan of the persistent pair ledger.
  function indexFamiliarity() {
    matureFriends = new Map();
    for (const [key,value] of familiarity) {
      if(value<6)continue;
      try {
        const [a,b]=JSON.parse(key);
        if(typeof a!=='string'||typeof b!=='string')continue;
        for (const [id,other] of [[a,b],[b,a]]) {
          if(!matureFriends.has(id))matureFriends.set(id,new Set());
          matureFriends.get(id).add(other);
        }
      } catch (_) {}
    }
  }
  let familiarityOwner = null;
  function historyKey(a, b) { return JSON.stringify([String(a), String(b)].sort()); }
  function restoreFamiliarity(worldId) {
    familiarityOwner = worldId ? String(worldId) : null; // Explicit reset even when restoring the same world's earlier save.
    invitationsByNpc.clear(); childPlayByNpc.clear(); memoryByNpcId.clear();
    familiarity.clear();
    const data = window.WorldMetaStore?.loadNpcFamiliarity?.(familiarityOwner) || [];
    for (const pair of Array.isArray(data) ? data.slice(-512) : []) {
      if (!Array.isArray(pair)) continue;
      const [key, value] = pair;
      if (typeof key === 'string' && Number.isFinite(value)) familiarity.set(key, Math.max(0, Math.min(8, value)));
    }
    indexFamiliarity();
  }
  function ensureHistory() {
    const owner = String(window.__hobunjiPlayerProfile?.worldId || 'local');
    if (owner !== familiarityOwner) restoreFamiliarity(owner);
  }
  function captureFamiliarity(world) {
    // The existing clock/member/folder capture owns the durable write; a
    // completed conversation must not synchronously rewrite megabytes of save data.
    if (world?.id && String(world.id) === familiarityOwner) world.npcFamiliarity = [...familiarity];
  }
  function recordEncounter(a, b) {
    if (!a || !b || a===b) return;
    // Relationship progress requires two actual, nearby, fully simulated participants.
    // Schedule-only staging and quest-owned off-map exceptions cannot earn it.
    const fullDetail = window.OffAreaNpcTick?.isFullDetail;
    if (fullDetail && (!fullDetail(deps?.findNpcWalker?.(a)) || !fullDetail(deps?.findNpcWalker?.(b)))) return;
    if (deps?.findNpcWalker?.(a)?.rec?.socialPreferences?.avoidNpcIds?.includes(b)
      || deps?.findNpcWalker?.(b)?.rec?.socialPreferences?.avoidNpcIds?.includes(a)) return;
    ensureHistory();
    const key = historyKey(a, b);
    const value = Math.min(8, (familiarity.get(key) || 0) + 1);
    familiarity.delete(key);
    familiarity.set(key, value);
    if (familiarity.size > 512) familiarity.delete(familiarity.keys().next().value);
    indexFamiliarity();
  }
  function familiarityFor(a, b) { ensureHistory(); return familiarity.get(historyKey(a, b)) || 0; }
  function relationshipBonus(rec, otherId) {
    const prefs = rec?.socialPreferences;
    if (prefs?.avoidNpcIds?.includes(otherId)) return -30;
    const tags = window.NpcSocialSeating?.relationTags?.(rec?.id, otherId) || [];
    const bond = tags.includes('partner') ? 14 : tags.includes('family') ? 11 : tags.includes('friend') ? 8 : 0;
    return bond + (prefs?.preferNpcIds?.includes(otherId) ? 8 : 0) + familiarityFor(rec?.id, otherId);
  }

  // A two-party commitment, not a side effect of scoring candidates.
  // Both indexes refer to the same session; expiry/removal releases both.
  const invitationsByNpc = new Map();
  const INVITATION_TTL_MS = 6000;
  const SOCIAL_APPROACH_MS = 25000;
  let nextSessionId = 0;
  function available(walker, allowChildPlay = false) {
    const id = walker?.rec?.id;
    return !!id && !!walker.root?.position && !walker.rec.dead && !walker.rec.deceased
      && !walker.animalDef && !walker.rec.visitorPresence && walker.root.visible !== false
      && walker.state!=='alcohol-blackout' && !walker._bedLieActive && !walker._npcCliffClimb && walker.pause !== Infinity
      && !walker._familyBabyFollowing && !walker._npcRunning && !walker.combatTutorialSuspended
      && !(walker._wildlifeThreatUntil > nowMs())
      && !window.NpcInteractionPolicy?.isPassiveGreatFey?.(id)
      && !window.RomanceFamily?.isBasketBaby?.(id)
      && !window.FamilyBabyAmbientVoice?.isProxyActive?.(id)
      && !window.NpcConversations?.isBusy?.(walker)
      && !window.GuardSystem?.isPursuing?.(id)
      && !window.HobunjiDrunkGameplayBridge?.isNpcBlackedOut?.(id)
      && !window.CharacterActionLocks?.isLocked?.('npc:' + id, 'movement')
      && !window.CharacterActionLocks?.isLocked?.('npc:' + id, 'pose')
      && !window.FestivalWheelDanceRuntime?.isPartner?.(walker)
      && !window.FestivalDialogue?.isStorytellingSpeaker?.(id)
      && (!walker.currentScheduleTarget?.overrideOwner || (allowChildPlay && walker.currentScheduleTarget.overrideOwner === 'romance-family'))
      && (allowChildPlay || !walker.currentScheduleTarget?.childPlayId)
      && !walker.currentScheduleTarget?.socialDance;
  }
  function endSession(session, completed = false) {
    if (!session) return;
    for (const id of session.ids) {
      if (invitationsByNpc.get(id) === session) invitationsByNpc.delete(id);
      const memory = getMemory(id);
      memory.socialCooldownUntil = nowMs() + (completed ? 18000 : 8000);
      memory.lastPartnerId = session.ids.find(other => other !== id);
    }
    if (completed) recordEncounter(...session.ids);
  }
  function arrived(walker, session) {
    const slot = session.slots[walker.rec.id];
    return walker.currentScheduleTarget?.socialSessionId === session.id
      && Math.hypot(walker.root.position.x - slot.c - 0.5, walker.root.position.z - slot.r - 0.5) <= 0.35;
  }
  function liveSession(id) {
    const session = invitationsByNpc.get(id);
    if (!session) return null;
    const t = nowMs();
    const elapsedSincePoll = t - (session.lastObservedAt ?? t);
    session.lastObservedAt=t;
    const walkers = session.ids.map(npc => deps.findNpcWalker(npc));
    const invalid = elapsedSincePoll>2500 || walkers.some(w => !available(w) || w.area !== session.area)
      || !sceneObserved(session.area)
      || t >= session.untilMs;
    if (invalid) { endSession(session, elapsedSincePoll<=2500 && !walkers.some(w => !available(w) || w.area !== session.area) && session.phase === 'farewell' && sceneObserved(session.area) && t >= session.untilMs); return null; }
    if (session.phase === 'approaching' && walkers.every(w => arrived(w, session))) {
      session.phase = 'talking';
      session.startedAt = t;
      session.untilMs = t + 25000 + window.NpcAgenda.dailySeed(session.ids[0], 0, 'chat-length:' + session.id) * 18000;
    } else if (session.phase === 'talking' && (!walkers.every(w => arrived(w, session)))) {
      endSession(session);
      return null;
    } else if (session.phase === 'talking' && t >= session.untilMs - 4000) {
      session.phase = 'farewell';
    }
    return session;
  }
  function meetingFor(ctx, other) {
    const p = ctx.walker.root.position, q = other.root.position;
    const area = ctx.walker.area;
    const c = Math.floor((p.x + q.x) / 2), r = Math.floor((p.z + q.z) / 2);
    const path = window.NpcPathfinding;
    // Try adjacent, distinct slots on the same unobstructed patch. Restrict
    // attempts to a small neighborhood; normal walker routing handles travel.
    for (const [dc, dr] of [[0,0],[1,0],[-1,0],[0,1],[0,-1]]) {
      for (const [dx,dz] of [[1,0],[0,1],[-1,0],[0,-1]]) {
        const a = { c:c+dc, r:r+dr }, b = { c:c+dc+dx, r:r+dr+dz };
        if (path?.isNpcTileWalkable && (!path.isNpcTileWalkable(area,a.c,a.r) || !path.isNpcTileWalkable(area,b.c,b.r))) continue;
        if (path?.canNpcBeeline && (!path.canNpcBeeline(area,a.c+.5,a.r+.5,b.c,b.r) ||
          !path.canNpcBeeline(area,p.x,p.z,a.c,a.r) || !path.canNpcBeeline(area,q.x,q.z,b.c,b.r))) continue;
        const conflicts = (deps.listNpcWalkersInArea?.(area) || []).some(w => {
          if (w === ctx.walker || w === other) return false;
          const target = w.currentScheduleTarget;
          return [a,b].some(slot => (target?.area === area && target.c === slot.c && target.r === slot.r)
            || (Math.floor(w.root?.position?.x) === slot.c && Math.floor(w.root?.position?.z) === slot.r));
        });
        if (conflicts) continue;
        return { id: ++nextSessionId, ids:[ctx.npcId,other.rec.id], area,
          slots:{ [ctx.npcId]:a,[other.rec.id]:b }, phase:'invited', untilMs:nowMs()+INVITATION_TTL_MS };
      }
    }
    return null;
  }
  function chatResult(ctx, session) {
    const partnerId = session.ids.find(id => id !== ctx.npcId);
    const slot = session.slots[ctx.npcId], other = session.slots[partnerId];
    const rotY = 90 - Math.atan2(other.r-slot.r,other.c-slot.c)*180/Math.PI;
    return window.NpcActivities.ready({
      area:session.area, ...slot, rotY, pose:'stand', id:'chat-with-'+partnerId,
      activity:session.phase === 'invited' ? 'Meeting someone' : session.phase === 'approaching' ? 'Meeting ' + (deps.findNpcWalker(partnerId)?.rec?.name || partnerId) : 'Chatting',
      semanticActivity:'chat', socialSessionId:session.id, socialPartnerId:partnerId, socialPhase:session.phase,
    }, session.phase === 'invited' ? 'invited to chat' : 'chat with invited partner (' + session.phase + ')');
  }
  function heldChat(ctx) {
    const session = liveSession(ctx.npcId);
    return session && (session.phase !== 'invited' || session.ids[0] === ctx.npcId) ? chatResult(ctx, session) : null;
  }
  function chooseChat(ctx, chosen) {
    const existing = liveSession(ctx.npcId);
    if (existing) {
      if (existing.phase !== 'invited' || existing.ids[0] === ctx.npcId || existing.ids[0] !== chosen.partnerId) return null;
      existing.phase = 'approaching';
      existing.untilMs = nowMs() + SOCIAL_APPROACH_MS;
      return chatResult(ctx, existing);
    }
    const other = deps.findNpcWalker(chosen.partnerId);
    if (!available(other) || other.area !== ctx.walker.area || liveSession(other.rec.id)) return null;
    const session = meetingFor(ctx, other);
    if (!session) return null;
    for (const id of session.ids) invitationsByNpc.set(id, session);
    return chatResult(ctx, session);
  }
  function childLike(rec) { return !!(rec?.isChild || rec?.tags?.includes('child')); }
  // Reciprocal child play reuses walkable adjacent meeting slots, then
  // gives both children synchronized waypoints around a small square.
  // It is a post-schedule decoration, never an override of school/work,
  // bedtime, baby care, festivals, or a child's trip back to the farm.
  const childPlayByNpc = new Map();
  function playEligible(walker,target) {
    return childLike(walker?.rec) && (!walker.rec.childGrowthStage || walker.rec.childGrowthStage==='child')
      && available(walker,true) && walker.area==='town' && target?.area==='town'
      && (target.overrideOwner==null || target.overrideOwner==='romance-family')
      && target.obligation!=='critical' && target.obligation!=='duty' && target.interruptibility!==0
      && /play|visiting friends/i.test(target.activity||'');
  }
  function endPlay(session, completed) {
    if (!session) return;
    for (const id of session.ids) {
      childPlayByNpc.delete(id);
      getMemory(id).childPlayCooldown=nowMs()+25000;
    }
    if (completed) recordEncounter(...session.ids);
  }
  function childPlayTarget(rec,target) {
    const id=rec?.id;
    if (!childLike(rec)) return target;
    const walker=deps?.findNpcWalker?.(id);
    let session=childPlayByNpc.get(id);
    if (!playEligible(walker,target) || !sceneObserved('town')) {
      endPlay(session,false);
      return target;
    }
    if (session && session.ids.some(other=>other!==id && !playEligible(deps.findNpcWalker(other),deps.findNpcWalker(other)?.currentScheduleTarget))) {
      endPlay(session,false);session=null;
    }
    if (session && nowMs()>=session.until) {endPlay(session,session.steps>=3);return target;}
    if (!session) {
      if ((getMemory(id).childPlayCooldown||0)>nowMs()) return target;
      const peer=(deps.listNpcWalkersInArea?.('town')||[]).find(w=>w!==walker && playEligible(w,w.currentScheduleTarget)
        && !childPlayByNpc.has(w.rec.id) && (getMemory(w.rec.id).childPlayCooldown||0)<=nowMs()
        && Math.hypot(w.root.position.x-walker.root.position.x,w.root.position.z-walker.root.position.z)<=6);
      if (!peer) return target;
      const meeting=meetingFor({npcId:id,walker},peer);
      if (!meeting) return target;
      const a=meeting.slots[id],b=meeting.slots[peer.rec.id],dx=b.c-a.c,dz=b.r-a.r;
      const square=[a,b,{c:b.c-dz,r:b.r+dx},{c:a.c-dz,r:a.r+dx}];
      const path=window.NpcPathfinding;
      if (square.some((slot,i)=>path?.isNpcTileWalkable?.('town',slot.c,slot.r)===false
        || path?.canNpcBeeline?.('town',slot.c+.5,slot.r+.5,square[(i+1)%4].c,square[(i+1)%4].r)===false)) return target;
      session={id:meeting.id,ids:meeting.ids,square,steps:0,nextAt:nowMs()+1800,until:nowMs()+30000};
      for(const childId of session.ids) {endSession(invitationsByNpc.get(childId));childPlayByNpc.set(childId,session);}
    }
    const at=(childId)=>session.square[(session.steps+session.ids.indexOf(childId)*2)%4];
    if(nowMs()>=session.nextAt && session.ids.every(childId=>{
      const w=deps.findNpcWalker(childId),slot=at(childId);
      return w.currentScheduleTarget?.childPlayId===session.id && Math.hypot(w.root.position.x-slot.c-.5,w.root.position.z-slot.r-.5)<=.35;
    })) {session.steps++;session.nextAt=nowMs()+1800;}
    const slot=at(id);
    return {...target,...slot,pose:'stand',rotY:undefined,stationId:undefined,wanderMode:undefined,wanderRadiusTiles:0,
      activity:'Playing together',semanticActivity:'play',childPlayId:session.id,socialPartnerId:session.ids.find(other=>other!==id)};
  }
  function chatCandidates(ctx, base, extraScore, noise) {
    if (ctx.beat?.obligation === 'critical' || ctx.beat?.interruptibility === 0 || !available(ctx.walker) || (getMemory(ctx.npcId).socialCooldownUntil || 0) > nowMs()) return [];
    const personality = ctx.rec?.personality || {};
    const pos = ctx.walker.root.position;
    const incoming = liveSession(ctx.npcId);
    const result = [];
    const social = (personality.sociability ?? 0.5) * 10 - (personality.shyness ?? 0.5) * 6;
    for (const w of deps.listNpcWalkersInArea?.(ctx.walker.area) || []) {
      const id = w.rec?.id;
      if (id === ctx.npcId || childLike(w.rec) !== childLike(ctx.rec) || !available(w) || w.area !== ctx.walker.area) continue;
      if (incoming && incoming.ids[0] !== id) continue;
      const otherSession = liveSession(id);
      if (otherSession && otherSession !== incoming) continue;
      const target = w.currentScheduleTarget;
      if (target?.obligation === 'critical' || target?.obligation === 'duty' || target?.interruptibility === 0 || target?.pose === 'lie') continue;
      if (!incoming && (getMemory(id).socialCooldownUntil || 0) > nowMs()) continue;
      const otherHold=getMemory(id).freeHold || getMemory(id).zoneHold;
      if (!incoming && otherHold?.untilMs>nowMs() && !['wander','visit'].includes(otherHold.key)) continue;
      const d = Math.hypot(pos.x-w.root.position.x,pos.z-w.root.position.z);
      const bond = relationshipBonus(ctx.rec,id);
      if (d > 9 || bond < -20) continue;
      const repetition = getMemory(ctx.npcId).lastPartnerId === id ? -8 : 0;
      result.push({key:'chat',partnerId:id,score:base+extraScore+social+bond-d*.5+repetition+(incoming?15:0)+noise(id)});
    }
    return result;
  }

  function runFreeTime(ctx, opts = {}) {
    const { npcId, walker } = ctx;
    if (!walker) return window.NpcActivities.noPlan('free-time requires a live walker');
    const day = ctx.now?.day;
    const memory = getMemory(npcId);
    const personality = ctx.rec?.personality || {};
    const held = ctx.beat?.obligation === 'critical' || ctx.beat?.interruptibility === 0 ? null : heldChat(ctx);
    if (held && !opts.preferOpportunity) return held;
    if (opts.preferOpportunity) endSession(liveSession(npcId));
    const hold = memory.freeHold;
    const incoming = liveSession(npcId);
    const mayHearInvitation = incoming?.phase==='invited' && incoming.ids[1]===npcId && ['wander','visit'].includes(hold?.key);
    const beatId = ctx.beat?.id || 'free';
    if (!opts.preferOpportunity && !mayHearInvitation && hold && hold.visible === (sceneObserved(walker.area)) && zoneHoldValid(hold, { ...ctx, beat: {id:beatId} }, walker.area)) {
      return window.NpcActivities.ready({...hold.target}, 'still ' + hold.key);
    }
    const candidates = [{ key: 'wander', score: FREE_TIME_BASE.wander + seedNoise(npcId, day, 'wander') }];

    // Off-screen NPCs skip the rich (station/partner/stimulus-scanning)
    // evaluation entirely — nobody can see the result, so it's pure cost
    // with no payoff (design doc §3/§54). They still always get a valid
    // wander fallback from the line above.
    const isVisible = !!walker && sceneObserved(walker.area);
    if (isVisible) {
      const pos = walker.root.position;
      const found = ctx.opportunityStimulus ? { stimulus: ctx.opportunityStimulus, proximity: 1 } : window.NpcSocialStimuli?.strongestNear?.(walker.area, pos.x, pos.z,['music','dance','performance']);

      const allSitStations = deps.findStationsByRole?.('sit', { area: walker.area }) || [];
      const sitStations = allSitStations.filter(s => !window.NpcActivities.isStationOccupied(s, ctx));
      if (sitStations.length) {
        let nearest = null, nearestD = Infinity;
        for (const s of sitStations) {
          const d = Math.hypot(pos.x - (s.c + 0.5), pos.z - (s.r + 0.5));
          if (d < nearestD) { nearestD = d; nearest = s; }
        }
        if (nearest && nearestD <= 10) {
          const rep = memory.lastActivityId === 'sit' ? -6 : 0;
          // A free bench near an ongoing performance is a much more
          // attractive seat than a random one — "another walks out of
          // nearby activity, sits nearby" (design doc §43) falls out of
          // this naturally: sit and watchPerformance just compete on score
          // like any other pair of opportunities, no separate mechanism.
          let stimBonus = 0;
          if (found) {
            const s = found.stimulus;
            const dStim = Math.hypot((nearest.c + 0.5) - s.x, (nearest.r + 0.5) - s.z);
            if (dStim <= (s.radius || 8)) stimBonus = 10 * (1 - dStim / (s.radius || 8));
          }
          candidates.push({
            key: 'sit', stationId: nearest.stationId || nearest.id,
            score: FREE_TIME_BASE.sit + (personality.restfulness ?? 0.5) * 6 - nearestD * 0.4 + rep + stimBonus + seedNoise(npcId, day, 'sit'),
          });
        }
      }

      candidates.push(...chatCandidates(ctx, FREE_TIME_BASE.chat, 0, id => seedNoise(npcId, day, 'chat:'+id)));

      if (found) {
        const rep = memory.lastActivityId === 'watchPerformance' ? -4 : 0;
        candidates.push({
          key: 'watchPerformance', stimulus: found.stimulus,
          score: FREE_TIME_BASE.watchPerformance * found.proximity * (0.4 + 0.6 * clamp01(personality.musicalInterest ?? 0.5)) + rep + seedNoise(npcId, day, 'watch'),
        });
      }
    }

    if (opts.preferOpportunity) {
      const c = candidates.find(c => c.key === opts.preferOpportunity);
      if (c) c.score += 1000; // A stimulus-interrupt call already decided watchPerformance should win the tie against e.g. an equally-scored chat.
    }
    candidates.sort((a, b) => b.score - a.score);
    memory.lastOpportunityScores = candidates.map(c => ({ key: c.key, score: Math.round(c.score * 10) / 10 }));

    for (const chosen of candidates) {
      const beat = window.NpcAgenda.normalizeAgendaBeat(
        { id: `freetime-${chosen.key}`, activity: chosen.key, obligation: 'leisure', activityLabel: FREE_TIME_LABELS[chosen.key] || chosen.key }, 0);
      const res = chosen.key === 'chat' ? chooseChat(ctx, chosen) : window.NpcActivities.resolveDestination(beat, {
        ...ctx, opportunityStationId: chosen.stationId, opportunityPartnerId: chosen.partnerId, opportunityStimulus: chosen.stimulus, opportunityMeetingPoint: chosen.meetingPoint,
      });
      if (res?.status === window.NpcActivities.STATUS.READY) {
        if (chosen.key !== 'chat') {
          res.target.semanticActivity=chosen.key;
          endSession(liveSession(npcId));
          const range = ZONE_HOLD_MS[chosen.key] || ZONE_HOLD_MS.wander;
          memory.freeHold = {beatId, area:walker.area, visible:sceneObserved(walker.area), key:chosen.key, stationId:res.target.stationId,
            stimulusId:chosen.stimulus?.id, target:{...res.target}, durationMs:range[0], arrivedAt:chosen.key==='wander'?nowMs():null, untilMs:nowMs()+(chosen.key==='wander'?range[0]:45000)};
        } else memory.freeHold = null;
        return res;
      }
      // wander is always last (lowest guaranteed base score) and can only
      // fail this way if there's genuinely no walker to wander around —
      // i.e. runFreeTime was reached without a live NPC at all, which
      // resolveNpcTarget's hasExistingWalker gate is specifically meant to
      // prevent. Keep looping the (short) candidate list regardless so a
      // transient failure of a *higher*-scored opportunity still tries the
      // next one instead of giving up immediately.
    }
    return window.NpcActivities.noPlan('free-time: no opportunity (including wander) could resolve — no walker?');
  }

  // ── Zone life (the 'spendTime' activity, see npc-activities.js) ───────
  // An NPC already inside its beat's area decides what to do there from
  // what the place offers and what it wants, then commits to that choice for
  // a while instead of re-scoring every frame (which would make a seated NPC
  // stand up the moment a chat partner walks past). Off-screen NPCs only
  // consider places (seats, role spots, wandering): people and performances
  // are judged once the player is there to see it.
  const ZONE_BASE = { sit: 10, chat: 14, watchPerformance: 18, visit: 8, wander: 5 };
  const ZONE_HOLD_MS = { sit: [60000, 150000], chat: [25000, 50000], watchPerformance: [40000, 90000], visit: [40000, 90000], wander: [20000, 45000] };
  const ZONE_LABELS = { sit: 'sitting', chat: 'chatting', watchPerformance: 'watching a performance', visit: '', wander: 'wandering' };

  function seatAtTable(area, station) {
    if (station.tableId) return true;
    try { return !!window.FurnitureTableSystem?.tableForSeat?.(area, station); } catch (_) { return false; }
  }

  function zoneHoldValid(hold, ctx, area) {
    const { walker, npcId } = ctx;
    if (!hold || hold.area !== area || hold.beatId !== ctx.beat.id || nowMs() >= hold.untilMs) return false;
    if (hold.arrivedAt == null && walker?.root?.position && walker.currentScheduleTarget?.area===area
      && Math.hypot(walker.root.position.x-hold.target.c-.5,walker.root.position.z-hold.target.r-.5)<=.65) {
      hold.arrivedAt=nowMs();hold.untilMs=hold.arrivedAt+hold.durationMs;
    }
    if (hold.key === 'sit') {
      const station = deps.resolveNpcStationTarget?.(hold.stationId);
      return !!station && !window.NpcActivities.isStationOccupied(station, ctx);
    }
    if (hold.key === 'chat') return false; // Shared session owns the commitment.
    if (hold.key === 'watchPerformance') {
      const p = walker.root.position;
      const found = window.NpcSocialStimuli?.strongestNear?.(walker.area, p.x, p.z,['music','dance','performance']);
      return !!found && found.stimulus.id === hold.stimulusId;
    }
    return true; // visit/wander: a place, nothing to go stale.
  }

  function runZoneLife(ctx, area) {
    const { npcId, walker, beat } = ctx;
    const day = ctx.now?.day;
    const memory = getMemory(npcId);
    const chat = beat.obligation === 'critical' || beat.interruptibility === 0 ? null : heldChat(ctx);
    if (chat) return chat;
    const hold = memory.zoneHold;
    const incoming=liveSession(npcId);
    const mayHearInvitation=incoming?.phase==='invited' && incoming.ids[1]===npcId && ['wander','visit'].includes(hold?.key);
    if (!mayHearInvitation && zoneHoldValid(hold, ctx, area)) {
      return window.NpcActivities.ready({ ...hold.target }, `still ${hold.key} (${Math.round((hold.untilMs - nowMs()) / 1000)}s left)`);
    }
    const wants = new Set(Array.isArray(beat.wants) ? beat.wants : []);
    const preferRoles = Array.isArray(beat.preferRoles) ? beat.preferRoles : [];
    const personality = ctx.rec?.personality || {};
    const pos = walker.root.position;
    const visible = sceneObserved(walker.area);
    const decision = (memory.zoneDecisions = (memory.zoneDecisions || 0) + 1);
    const noise = salt => seedNoise(npcId, day, `zone:${beat.id}:${salt}:${decision}`);
    const repeat = key => (hold && hold.key === key ? -4 : 0); // A fresh decision leans toward something different.
    const currentStationId = walker.currentScheduleTarget?.stationId || null; // Arrival seat or last choice: staying put is natural.
    const candidates = [{ key: 'wander', score: ZONE_BASE.wander + (wants.has('wander') ? 10 : 0) + repeat('wander') + noise('wander') }];

    // Seats: one best free seat, valued by what this NPC came to do.
    const seats = window.NpcActivities.stationsInArea(area, ['sit']);
    let bestSeat = null;
    for (const seat of seats) {
      const id = seat.stationId || seat.id;
      if (window.NpcActivities.isStationOccupied(seat, ctx)) continue;
      const atTable = (wants.has('eat') || wants.has('drink')) && seatAtTable(area, seat);
      const roleBonus = preferRoles.some(r => seat.roles?.includes(r)) ? 12 : 0;
      const d = Math.hypot(pos.x - (seat.c + 0.5), pos.z - (seat.r + 0.5));
      const score = ZONE_BASE.sit + (wants.has('sit') ? 6 : 0) + (atTable ? 10 : 0) + roleBonus
        + (personality.restfulness ?? 0.5) * 6 - d * 0.25 + (id === currentStationId ? 8 : 0) + repeat('sit') + noise('seat:' + id);
      if (!bestSeat || score > bestSeat.score) bestSeat = { key: 'sit', stationId: id, score };
    }
    if (bestSeat) candidates.push(bestSeat);

    // Non-seat spots the area advertises for this kind of visit (the square, the temple grounds).
    for (const spot of window.NpcActivities.stationsInArea(area, preferRoles)) {
      if (spot.pose === 'sit' || window.NpcActivities.isStationOccupied(spot, ctx)) continue;
      const id = spot.stationId || spot.id;
      const d = Math.hypot(pos.x - (spot.c + 0.5), pos.z - (spot.r + 0.5));
      const score = ZONE_BASE.visit + (wants.has('visit') ? 6 : 0) - d * 0.15 + (id === currentStationId ? 6 : 0) + repeat('visit') + noise('spot:' + id);
      if (!candidates.some(c => c.key === 'visit' && c.score >= score)) {
        const at = candidates.findIndex(c => c.key === 'visit');
        if (at >= 0) candidates.splice(at, 1);
        candidates.push({ key: 'visit', stationId: id, score });
      }
    }

    if (visible) {
      candidates.push(...chatCandidates(ctx, ZONE_BASE.chat, wants.has('chat') ? 6 : 0, id => noise('chat:'+id)));
      const found = window.NpcSocialStimuli?.strongestNear?.(walker.area, pos.x, pos.z,['music','dance','performance']);
      if (found) {
        candidates.push({ key: 'watchPerformance', stimulus: found.stimulus,
          score: ZONE_BASE.watchPerformance * found.proximity * (0.4 + 0.6 * clamp01(personality.musicalInterest ?? 0.5)) + (wants.has('music') ? 8 : 0) + repeat('watchPerformance') + noise('watch') });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    memory.lastOpportunityScores = candidates.map(c => ({ key: c.key, score: Math.round(c.score * 10) / 10 }));
    for (const chosen of candidates) {
      const label = beat.activityLabel || ZONE_LABELS[chosen.key] || chosen.key;
      const choiceBeat = chosen.key === 'visit'
        ? { id: `${beat.id}:visit`, activity: 'goToStation', destinationStationId: chosen.stationId, obligation: beat.obligation, activityLabel: label }
        : { id: `${beat.id}:${chosen.key}`, activity: chosen.key, obligation: beat.obligation, activityLabel: label };
      const res = chosen.key === 'chat' ? chooseChat(ctx, chosen) : window.NpcActivities.resolveDestination(window.NpcAgenda.normalizeAgendaBeat(choiceBeat, 0), {
        ...ctx, opportunityStationId: chosen.stationId, opportunityPartnerId: chosen.partnerId, opportunityStimulus: chosen.stimulus, opportunityMeetingPoint: chosen.meetingPoint,
      });
      if (res?.status !== window.NpcActivities.STATUS.READY) continue;
      if (chosen.key === 'chat') { memory.zoneHold = null; return res; }
      endSession(liveSession(npcId));
      res.target.semanticActivity=chosen.key;
      const range = ZONE_HOLD_MS[chosen.key] || ZONE_HOLD_MS.wander;
      const holdMs = range[0] + window.NpcAgenda.dailySeed(npcId, day, `zone-hold:${beat.id}:${decision}`) * (range[1] - range[0]);
      memory.zoneHold = { beatId: beat.id, area, key: chosen.key, stationId: chosen.stationId || null, partnerId: chosen.partnerId || null,
        stimulusId: chosen.stimulus?.id || null, target: { ...res.target }, durationMs:holdMs, arrivedAt:chosen.key==='wander'?nowMs():null, untilMs:nowMs()+(chosen.key==='wander'?holdMs:45000) };
      return { ...res, reason: `chose ${chosen.key} in ${area}` };
    }
    return window.NpcActivities.noPlan('zone life: nothing in ' + area + ' could resolve');
  }

  // ── Main entry point ─────────────────────────────────────────────────
  function finalize(memory, result, source, beat, walker) {
    const target = result?.target || null;
    if (target) {
      target.semanticActivity = target.semanticActivity || target.activity || beat?.activity || 'idle';
      target.obligation = beat?.obligation || 'leisure';
      target.interruptibility = beat?.interruptibility ?? 1;
      target.plannerStatus = result.status;
      target.plannerReason = result.reason || '';
      target.plannerSource = source;
      target.beatId = beat?.id || null;
    }
    const session = walker && invitationsByNpc.get(walker.rec?.id);
    if (session && target?.socialSessionId !== session.id) endSession(session);
    if (source !== 'free-time' && source !== 'activity-failure-fallback' && !['break','freeTime','socialize','visit'].includes(beat?.activity)) memory.freeHold = null;
    if (beat?.activity !== 'spendTime') memory.zoneHold = null;
    // Always refreshed, whether or not this NPC is currently visible — so
    // the off-screen throttle above has an up-to-date answer ready the
    // instant this NPC drops out of view.
    memory.offscreenCache = { target: target ? { ...target } : null, area: walker?.area ?? null, visible: sceneObserved(walker?.area), at: nowMs() };
    memory.lastStatus = result?.status || null;
    memory.lastSource = source;
    memory.lastReason = result?.reason || '';
    memory.lastBeatId = beat?.id || null;
    memory.lastObligation = target?.obligation || null;
    if (target) {
      memory.lastActivityId = target.semanticActivity;
      if (target.stationId) memory.recentStationIds = [target.stationId, ...memory.recentStationIds.filter(s => s !== target.stationId)].slice(0, 3);
    }
    return target;
  }

  function resolveLegacyBeforeSpawn(rec, callerCtx, legacyResolve) {
    if (!legacyResolve) return null;
    const result = window.NpcActivities.resolveDestination(LEGACY_BEATS[0], { ...callerCtx, legacyResolve }); // Uses the same reactive seating decoration as live NPCs from their first appearance.
    return result.status === window.NpcActivities.STATUS.READY ? result.target : null;
  }

  function resolveNpcTarget(rec, extra = {}) {
    ensureHistory();
    const { legacyResolve } = extra;
    const npcId = rec?.id;
    let hasExistingWalker = !!extra.hasExistingWalker;
    let walker = hasExistingWalker ? deps.findNpcWalker(npcId) : null;
    if (hasExistingWalker && !walker) hasExistingWalker = false; // defensive — treat as pre-spawn if the lookup disagrees.

    // Off-screen throttle (design doc §2/§54): a walker nobody can see still
    // needs *some* valid target every frame (its own update() keeps moving
    // it toward one, and things like catchNpcsOnPlayerAreaTransition read
    // it), but nothing requires that target to be freshly replanned every
    // single frame — nobody is watching closely enough to notice a couple
    // seconds of lag. A visible NPC (or one with no walker yet) always gets
    // a fully fresh resolution below; this only ever shortcuts the
    // expensive path for NPCs the player currently cannot see. Returns a
    // shallow clone, never the cached object itself, so this stays
    // consistent with every other branch here always handing back a target
    // nothing downstream should assume it can safely mutate long-term.
    if (hasExistingWalker && !sceneObserved(walker.area)) {
      const memory = getMemory(npcId);
      const cache = memory.offscreenCache;
      if (cache && cache.area === walker.area && (nowMs() - cache.at) < OFFSCREEN_RECHECK_INTERVAL_MS) {
        return cache.target ? { ...cache.target } : null;
      }
    }

    const ctx0 = { ...buildCtx(rec, walker), deferUnoccupied: !!extra.deferUnoccupied };
    const beats = getBeatsForRec(rec);
    const eligible = window.NpcAgenda.pickEligibleBeats(beats, ctx0.now);

    // ── Pre-spawn: preserve existing semantics exactly ──────────────────
    // spawnScheduledNpcs()/_retrySpawnDeferredNpcs() already have a
    // purpose-built "keep retrying every second, give up after ~30s"
    // mechanism for a null result — see npc-scheduling.js's bridge for the
    // full reasoning. Two things must NOT change here:
    //   - an NPC authored with genuinely no schedule content at all
    //     (no rules, no defaults, no agenda — several quest/story NPCs in
    //     the roster are like this on purpose) must keep never spawning;
    //   - an NPC whose real first destination just hasn't loaded yet must
    //     keep waiting for it, not pop into existence at a generic wander
    //     tile and only *then* start walking to where they actually belong.
    // So: no free-time synthesis before an NPC has ever had a walker — free
    // time/wander fundamentally can't produce one anyway (every opportunity
    // in runFreeTime, wander included, needs a live walker position to
    // resolve around). That means an agenda whose eligible beat *right at
    // boot* is a pure free-time beat (activity:'break', or 'idle' with no
    // destination — see design doc §44's break/gap/leisure beats) would
    // otherwise defer this NPC forever if the player happens to load during
    // exactly that window. legacyResolve is the fix: every converted NPC
    // still carries its original scheduleHooks untouched specifically as
    // this safety net (its defaultStationId/defaultPosition/legacy path),
    // so falling back to it here — same as a no-agenda NPC already does —
    // guarantees a sane bootstrap position without inventing one.
    if (!hasExistingWalker) {
      if (!(Array.isArray(rec?.agenda) && rec.agenda.length)) return resolveLegacyBeforeSpawn(rec, ctx0, legacyResolve);
      for (const beat of eligible) {
        const res = window.NpcActivities.resolveDestination(beat, { ...ctx0, legacyResolve });
        if (res.status === window.NpcActivities.STATUS.READY) return {...res.target, semanticActivity:beat.activity, obligation:beat.obligation, interruptibility:beat.interruptibility};
      }
      return resolveLegacyBeforeSpawn(rec, ctx0, legacyResolve);
    }

    // ── Live: this NPC already exists in the world ──────────────────────
    const memory = getMemory(npcId);
    memory.lastReplanAtMin = ctx0.now.nowMin;
    liveSession(npcId);
    const topBeat = eligible[0] || null;

    if (topBeat && topBeat.obligation !== 'critical' && topBeat.interruptibility !== 0 && sceneObserved(walker.area)) {
      const interrupt = checkStimulusInterruption(rec, walker, topBeat, memory);
      if (interrupt) {
        memory.suspendedBeatId = topBeat.id;
        const result = runFreeTime({ ...ctx0, legacyResolve, opportunityStimulus: interrupt.stimulus }, { preferOpportunity: 'watchPerformance' });
        return finalize(memory, result, 'stimulus-interrupt', topBeat, walker);
      }
    }
    memory.suspendedBeatId = null;

    let attempts = 0;
    for (const beat of eligible) {
      if (attempts >= 4) break; // Bounded — this loop can never spin unboundedly even with a pathological agenda.
      if (isOnCooldown(memory, beat.id, nowMs()) && memory.offscreenCache?.area === walker.area && memory.offscreenCache?.visible === (sceneObserved(walker.area))) continue;
      attempts++;
      const res = window.NpcActivities.resolveDestination(beat, { ...ctx0, legacyResolve });
      if (res.status === window.NpcActivities.STATUS.READY) return finalize(memory, res, beat === topBeat ? 'agenda' : 'agenda-fallback', beat, walker);
      if (res.status !== window.NpcActivities.STATUS.NO_PLAN) {
        logFailure(npcId, beat, res);
        setCooldown(memory, beat.id, nowMs());
      }
    }

    const free = runFreeTime({ ...ctx0, legacyResolve });
    return finalize(memory, free, eligible.length ? 'activity-failure-fallback' : 'free-time', null, walker);
  }

  // ── Debug (design doc §49) ───────────────────────────────────────────
  function debugSnapshot(npcId) {
    const walker = deps.findNpcWalker(npcId);
    if (!walker) return null;
    const rec = walker.rec;
    const memory = memoryByNpcId.get(npcId) || null;
    const ctx = buildCtx(rec, walker);
    const eligible = window.NpcAgenda.pickEligibleBeats(getBeatsForRec(rec), ctx.now);
    const topBeat = eligible[0] || null;
    return {
      npcId, name: rec?.name || npcId, area: walker.area,
      hasAgenda: Array.isArray(rec?.agenda) && rec.agenda.length > 0,
      currentActivity: walker.currentScheduleTarget?.semanticActivity || walker.currentScheduleTarget?.activity || '(none)',
      source: memory?.lastSource || '(none)',
      status: memory?.lastStatus || '(none)',
      failureReason: memory?.lastReason || '',
      intendedBeatId: topBeat?.id || null,
      intendedActivityLabel: topBeat ? (topBeat.activityLabel || topBeat.activity) : null,
      intendedWindow: topBeat ? window.NpcAgenda.resolveBeatWindow(topBeat, { npcId, day: ctx.now.day }) : null,
      suspendedBeatId: memory?.suspendedBeatId || null,
      lastReplanAtMin: memory?.lastReplanAtMin ?? null,
      dailySeed: window.NpcAgenda.dailySeed(npcId, ctx.now.day, 'debug'),
      recentStationIds: memory?.recentStationIds || [],
      opportunityScores: memory?.lastOpportunityScores || [],
      socialSession: invitationsByNpc.get(npcId) ? {...invitationsByNpc.get(npcId)} : null,
      socialCooldownMs: Math.max(0,(memory?.socialCooldownUntil || 0)-nowMs()),
    };
  }

  window.NpcActivityPlanner = { init, resolveNpcTarget, runFreeTime, runZoneLife, debugSnapshot,
    socialSessionFor: id => liveSession(id),
    sociallyAvailable: available, familiarityFor, recordEncounter, relationshipBonus, restoreFamiliarity, captureFamiliarity,
    learnedFriends: id=>{ensureHistory();return [...(matureFriends.get(id)||[])];},
    childPlayTarget, playSessionFor: id => childPlayByNpc.get(id)||null,
    walkerFor: id => deps?.findNpcWalker?.(id), currentArea: () => deps?.getCurrentArea?.(),
  };
})();
