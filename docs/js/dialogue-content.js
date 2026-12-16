(() => {
  'use strict';

  // NPC dialogue CONTENT: text/token resolution, dialogue-tree and phrase-
  // pool selection, the typewriter effect, portrait rendering, and the
  // choice-button UI. Extracted out of game.js following the same
  // window.<Namespace> + init(deps) pattern as the previous passes.
  //
  // Deliberately narrower than "all NPC dialogue code": opening/closing a
  // conversation (openNpcDialogue/closeNpcDialogue) stays in game.js
  // because those two functions are tightly bound to systems that live
  // there too — camera mode/target, dialogue-zoom state, NPC staging, and
  // saveMemberWorldData() persistence — and pulling them out would mean
  // this module reaching back into camera/save internals rather than the
  // other way around. openNpcDialogue/closeNpcDialogue call into this
  // module's public methods (beginNpcConversation, renderDlgNode,
  // renderRelationshipHearts, stopNpcDialogueTypewriter, hideChoiceButtons,
  // dialogueSeatId) instead.
  let deps = null;
  function init(injectedDeps) { deps = injectedDeps; _registerCompanionPanel(); }

  const _npcDialogueEl      = document.getElementById('npcDialogue');
  const _npcDialogueNameEl  = document.getElementById('npcDialogueName');
  const _npcDialogueTextEl  = document.getElementById('npcDialogueText');
  const _npcDialogueHeartsEl = document.getElementById('npcDialogueHearts');
  const _arcContainerEl     = document.getElementById('arcContainer');

  // Dialogue-flow state — private to this module. (dialogueOpen and the
  // active walker reference stay in game.js since camera/staging code
  // there also reads/writes them — see deps.getDialogueOpen/
  // getDialogueWalker below.)
  let _dlgTree      = null;  // active tree object
  let _dlgNodeMap   = null;  // {id → node}
  let _dlgNode      = null;  // current node
  let _dlgNpcRec    = null;  // current NPC record
  let _dlgSeqStack  = [];    // [{seqNodeId, depthRemaining}]
  let _dialogueLines     = [];
  let _dialogueLineIdx   = 0;
  let _poolDialoguePages = []; // Remaining pages of the already-selected ordinary pool entry; never rerolls on Continue.
  let _npcDialogueTypeTimers = [];
  let _dialogueVisualTimer = null; // Owns one authored no-UI visual beat; resetDialogueState cancels it so closing dialogue cannot auto-advance afterward.
  let _npcDialogueSequenceId = 0;
  let _npcDialogueTypeText  = '';
  let _npcDialogueTypeIndex = 0;
  let _npcDialogueColorRuns = []; // Parsed color spans shared by partial reveals and skip-to-end.
  let _npcDialogueVisibleCharacters = 0; // Number of plain-text characters revealed by the existing cadence.
  let _npcDialogueTypeUnits = []; // Syllable reveal queue consumed by _setNpcDialogueText().
  const _npcDlgState = new Map(); // npcId → {visitedSeqSlots:{seqId:[slotIdx,...]}, localNickname}
  const _contextProviders = new Map(); // Event-owned content routed at conversation/greeting time, never per frame.
  const _dialogueTreeProviders = new Map(); // npcId → provider(rec), used by stateful systems that select an authored tree at interaction time.
  const _dialogueActionHandlers = new Map(); // action type → handler(action, context), used to extend choice actions without adding NPC-specific branches here.
  const _dialogueNodeEnterHandlers = new Map(); // npcId → handler(node, context), used by feature-owned world presentation when an authored node becomes current.
  const _npcBaseDispositions = {}; // npcId → baseDisposition from NPC database config
  let _favorRescaleApplied = true; // see loadNpcRelationships/_applyLegacyFavorRescale
  const _npcSpeechBySpeaker = new Map(); // One live vowel/utterance per NPC; new speech replaces the same speaker instead of layering over itself.
  const NPC_SPEECH_FADE_IN_S = 0.004; // Fast ramps remove onset clicks without making dialogue feel delayed.
  const NPC_SPEECH_FADE_OUT_S = 0.008; // Abrupt-but-clickless handoff when the next syllable arrives.

  function npcDialogueTextConfig() {
    return window.SCRATCHBONES_CONFIG?.game?.npcDialogue?.text || {};
  }

  function npcDialogueLetterSfxConfig(rec = _dlgNpcRec || deps.getDialogueWalker()?.rec) {
    const audioCfg = window.AudioSystem?.gameAudioConfig();
    const dialogueCfg = audioCfg.dialogueLetter || {};
    const npcOverrides = dialogueCfg.npcs || {};
    const speciesOverrides = dialogueCfg.species || {};
    const speciesId = rec?.appearance?.speciesId || rec?.speciesId || rec?.species || deps.getDialogueWalker()?.speciesId;
    return {
      ...dialogueCfg,
      ...(speciesId && speciesOverrides[speciesId] ? speciesOverrides[speciesId] : {}),
      ...(rec?.id && npcOverrides[rec.id] ? npcOverrides[rec.id] : {}),
      ...(rec?.dialogueLetterSfx || {})
    };
  }

  function npcDialogueTypewriterConfig() {
    const cfg = npcDialogueTextConfig().typewriter || {};
    // Keep malformed or unbounded authored values from turning one dialogue
    // into an accidentally glacial typewriter sequence.
    const finiteClamped = (value, fallback, min, max) => {
      const number = Number(value);
      return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
    };
    return {
      enabled: cfg.enabled !== false,
      msPerChar: finiteClamped(cfg.msPerChar, 22, 1, 250),
      syllablesPerSecond: finiteClamped(cfg.syllablesPerSecond, 10, 1, 20),
      punctuationPauseMs: finiteClamped(cfg.punctuationPauseMs, 120, 0, 2000),
      whitespacePauseMs: finiteClamped(cfg.whitespacePauseMs, 0, 0, 250)
    };
  }

  function _paginateNpcDialogueText(text) {
    const cfg = npcDialogueTextConfig();
    const emptyLine = cfg.emptyLine || '...';
    const runs = window.DialogueRichText.parse(String(text || '')); // Resolve markup before measuring the visible page length.
    const source = window.DialogueRichText.plain(runs);
    if (!source.trim()) return [emptyLine];
    const maxChars = Math.max(1, Number(cfg.maxCharsPerPage) || source.length);
    const pages = []; // Renderable text pages, each with balanced independent color spans.
    function pushPage(start, end) {
      let offset = 0; // Plain-text offset of the current color run.
      let page = '';
      for (const run of runs) {
        const next = offset + run.text.length;
        const part = run.text.slice(Math.max(0, start - offset), Math.max(0, end - offset));
        if (part) page += run.color ? '[color=' + run.color + ']' + part + '[/color]' : part;
        offset = next;
        if (offset >= end) break;
      }
      if (page) pages.push(page);
    }
    // An authored blank line begins a new page; long paragraphs wrap at words.
    let paragraphOffset = 0; // Advances over each paragraph and its exact separator.
    for (const paragraph of source.split(/(\n\s*\n)/)) {
      const offset = paragraphOffset;
      paragraphOffset += paragraph.length;
      if (!paragraph.trim()) continue;
      let pageStart = -1;
      let pageEnd = -1;
      for (const word of paragraph.matchAll(/\S+/g)) {
        const start = offset + word.index;
        const end = start + word[0].length;
        if (pageStart >= 0 && end - pageStart > maxChars) {
          pushPage(pageStart, pageEnd);
          pageStart = -1;
        }
        if (pageStart < 0) pageStart = start;
        pageEnd = end;
      }
      if (pageStart >= 0) pushPage(pageStart, pageEnd);
    }
    return pages.length ? pages : [emptyLine];
  }

  function _npcDialogueLines(rec) {
    if (!rec) return _paginateNpcDialogueText('');
    if (Array.isArray(rec.dialogueLines) && rec.dialogueLines.length) {
      return rec.dialogueLines.flatMap(line => _paginateNpcDialogueText(line));
    }
    // Bio and loreBackground are third-person editor notes, never NPC speech.
    // When no tree is eligible (for example, during a storm), reuse an authored
    // ordinary line instead of reading the character's backstory aloud.
    const fallback = (rec.dialogueTrees || []).find(tree => tree.id === `tree_${rec.id}_fallback`); // Used only when the normal tree selector found no eligible conversation.
    const entry = (fallback?.nodes || []).find(node => node.id === fallback.entryNode); // Used to recover this NPC's existing casual speech pool.
    const speech = (entry?.type === 'text' || entry?.type === 'line') && typeof entry.text === 'string' ? _resolveTokens(entry.text, rec) : ''; // Resolves authored dialogue in either supported spoken node format, without exposing character notes.
    return _paginateNpcDialogueText(speech);
  }

  function getNpcDlgState(npcId) {
    if (!_npcDlgState.has(npcId)) _npcDlgState.set(npcId, { visitedSeqSlots: {}, localNickname: null, favor: _npcBaseDispositions[npcId] ?? 0, memory: [], heardTrees: [], heardPoolEntries: [] });
    return _npcDlgState.get(npcId);
  }

  // NPC relationships/memory are world-scoped per character — they stay
  // behind in this world's member record rather than following the
  // character to another world. Loaded into the same _npcDlgState map
  // that already tracked visited dialogue nodes/local nicknames for the
  // current session, so NPCs remember what's been said across sessions too.
  function loadNpcRelationships(playerData) {
    _npcDlgState.clear();
    const rels = playerData?.npcRelationships || {};
    for (const [npcId, rel] of Object.entries(rels)) {
      if (npcId === '__factions') continue; // Member-scoped faction standings are not fake NPCs.
      _npcDlgState.set(npcId, {
        visitedSeqSlots: { ...(rel.visitedSeqSlots || {}) },
        localNickname:   rel.localNickname || null,
        favor:           rel.favor ?? (_npcBaseDispositions[npcId] ?? 0),
        memory:          [...(rel.memory || [])],
        heardTrees:      [...(rel.heardTrees || [])],
        heardPoolEntries:[...(rel.heardPoolEntries || [])],
      });
    }
    _favorRescaleApplied = !!playerData?.npcFavorRescaleApplied;
    if (!_favorRescaleApplied) {
      _applyLegacyFavorRescale(playerData);
      _favorRescaleApplied = true;
    }
  }

  // One-time migration for a world member saved before Friendship Tier was
  // unified onto the same -5..10 hearts scale favor already used
  // everywhere else (renderRelationshipHearts, authored dialogue
  // relationship:{min,max} conditions, npc-gifting.js's TIER_FAVOR, the
  // rapport→favor rollover) — see procedural-tasks.js. Such a save can
  // carry favor accumulated under the old, much larger tier thresholds
  // (single quest turn-ins of up to +85), which reads as nonsense/maxed-
  // out hearts now that both systems share one small scale. Every NPC's
  // favor resets to a clean 0; Kinami Kunji is the one authored exception
  // — she starts frosty (-2) toward anyone who isn't Mao'ao, same as
  // everyone else (0) if the player is. Runs once per member (gated by
  // npcFavorRescaleApplied, persisted alongside npcRelationships) — a
  // brand-new member is created with that flag already set, so it never
  // re-runs on saves made after this migration shipped.
  function _applyLegacyFavorRescale(playerData) {
    for (const st of _npcDlgState.values()) st.favor = 0;
    const isMaoAo = playerData?.appearance?.speciesId === 'mao-ao';
    getNpcDlgState('kinami_kunji').favor = isMaoAo ? 0 : -2; // force-create even if never met
  }

  function npcRelationshipsSnapshot() {
    const out = {};
    for (const [npcId, st] of _npcDlgState.entries()) {
      out[npcId] = {
        visitedSeqSlots: st.visitedSeqSlots,
        localNickname:   st.localNickname,
        favor:           st.favor || 0,
        memory:          st.memory || [],
        heardTrees:      st.heardTrees || [],
        heardPoolEntries:st.heardPoolEntries || [],
      };
    }
    return out;
  }

  // Appends a small memory entry an NPC "remembers" about this character —
  // ready for gift/dialogue-choice hooks to call into once those systems
  // record specific events, not just that a conversation happened.
  function recordNpcMemory(npcId, event) {
    if (!npcId) return;
    const st = getNpcDlgState(npcId);
    st.memory.push({ event, day: deps.calendar.day, ts: Date.now() });
    if (st.memory.length > 50) st.memory.shift();
  }

  // Household/workplace ties remain available for NPC seating and social decisions.
  // Group standing in favor-heart-balance.js has replaced all cross-NPC Favor propagation.
  function relatedNpcBonds(npcId) {
    const records = deps.getNpcRecords?.() || [];
    const source = records.find(record => record?.id === npcId);
    if (!source) return [];
    const bonds = new Map(); // Seating affinity is a maximum, never additive Favor.
    for (const other of records) {
      if (!other?.id || other.id === npcId) continue;
      const home = source.homeId && other.homeId === source.homeId;
      const workId = source.workBuildingId || source.scheduleHooks?.workBuildingId; // Top-level workplace IDs and schedule hooks describe the same social link.
      const work = workId && (other.workBuildingId || other.scheduleHooks?.workBuildingId) === workId;
      if (home || work) bonds.set(other.id, Math.max(bonds.get(other.id) || 0, home ? .25 : .15));
    }
    return [...bonds.entries()];
  }
  function adjustNpcFavor(npcId, amount, reason) {
    if (!npcId || !Number.isFinite(Number(amount))) return 0;
    const st = getNpcDlgState(npcId); // Used only if the canonical Favor-point module has not installed yet.
    const applied = Math.round(Number(amount) * (Number(amount) > 0 ? (window.AlchemySystem?.getPositiveFavorMultiplier?.() || 1) : 1) * 10000) / 10000;
    st.favor = (Number(st.favor) || 0) + applied;
    if (applied) window.WorldPopupText?.queueReward('favor', (applied > 0 ? '+' : '−') + Math.abs(applied) + ' Favor');
    recordNpcMemory(npcId, reason || (applied >= 0 ? 'favor_up' : 'favor_down'));
    return applied;
  }

  function _resolveTokens(text, npcRec, _depth = 0) {
    if (!text) return '';
    const p     = deps.getPlayerData();
    const name  = p?.nickname || 'Farmer';
    const gen   = p?.appearance?.gender || 'male';
    const pr1   = gen === 'female' ? 'she'     : gen === 'neutral' ? 'they'    : 'he';
    const pr2   = gen === 'female' ? 'her'     : gen === 'neutral' ? 'them'    : 'him';
    const pr3   = gen === 'female' ? 'her'     : gen === 'neutral' ? 'their'   : 'his';
    const prS   = gen === 'female' ? 'herself' : gen === 'neutral' ? 'themself': 'himself';
    const VOWELS = new Set('aeiouAEIOU');
    let fl2v1 = '';
    for (const ch of name) { fl2v1 += ch; if (VOWELS.has(ch)) break; }
    const st    = getNpcDlgState(npcRec?.id);
    const nickname = window.CharacterNicknames?.addressPlayer?.(name, npcRec?.id, { favor: st.favor, gender: gen }) || name; // Relationship-derived nickname for {{playerNickname}}, distinct from NPC-specific overrides.
    const local = window.CharacterNicknames?.addressPlayer?.(name, npcRec?.id, { favor: st.favor, customNickname: st.localNickname, gender: gen })
      || window.RomanceSystem?.spouseDialogueFor?.(npcRec?.id)?.nickname || st.localNickname || name; // The same event-time nickname is used in dialogue and ambient greetings.
    let out = text
      .replace(/\{\{npcName\}\}/g,            npcRec?.name || '')
      .replace(/\{\{playerName\}\}/g,          name)
      .replace(/\{\{playerNickname\}\}/g,      nickname)
      .replace(/\{\{playerLocalNickname\}\}/g, local)
      .replace(/\{\{playerPronoun1\}\}/g,      pr1)
      .replace(/\{\{playerPronoun2\}\}/g,      pr2)
      .replace(/\{\{playerPronoun3\}\}/g,      pr3)
      .replace(/\{\{playerPronounSelf\}\}/g,   prS)
      .replace(/\{\{playerFirstL2V1\}\}/g,     fl2v1)
      .replace(/\{\{role\}\}/g,                npcRec?.role || '')
      .replace(/\{\{npcSpecies\}\}/g,           npcRec?.appearance?.speciesId || npcRec?.species || '')
      .replace(/\{\{playerSpecies\}\}/g,        p?.appearance?.speciesId || '');
    // {{pool:<id>}} pulls a conditioned line from a phrase pool authored
    // in the dialogue editor's Phrase Pool Manager — resolved recursively
    // (a pool entry can itself use any token, including another pool),
    // capped at a few levels deep so an accidental pool-references-itself
    // loop can't hang the game.
    if (_depth < 4) {
      out = out.replace(/\{\{pool:([^}]+)\}\}/g, (m, poolId) => {
        const entry = _pickPoolEntry(poolId.trim(), npcRec);
        return entry ? _resolveTokens(entry.text, npcRec, _depth + 1) : '';
      });
    }
    return window.DialogueTemplates?.format(out, _dlgTree?.variables || {}) || out;
  }

  // A tree's (or phrase-pool entry's) conditions/excludeConditions are
  // authored in the dialogue editor (docs/tools/dialogue-editor/) as
  // { weekdays, seasons, weather, timesOfDay, encounter, maps, stations,
  // playerSpecies, relationship:{min,max} } — empty arrays/null bounds
  // mean "unrestricted" on that axis. "maps" matches currentArea
  // directly (editor's map ids — 'farm', 'town', 'map_i_general_store',
  // etc — are the same strings the world engine already uses).
  // "stations" matches the walker's current schedule-target label,
  // normalized the same way the existing General Store/Carpenter
  // on-duty checks do (see normalizeStationLabel). The axis list,
  // eligibility/specificity evaluation, and "most-specific-unheard-wins"
  // selection all live in the shared docs/js/condition-registry.js
  // module (window.ConditionRegistry) — also consumed by the Loot &
  // Shop system and its dev tool, so this is a thin wrapper that just
  // supplies dialogue's own world-state shape.

  // World state is shared by both tree selection and phrase-pool entry
  // resolution — "encounter" (first vs returning) is keyed off whichever
  // NPC state is passed in, so a pool entry picked mid-conversation with
  // a different NPC than the tree's still reads that NPC's own history.
  function _dlgWorldState(rec) {
    const st = getNpcDlgState(rec?.id);
    const target = deps.getDialogueWalker()?.currentScheduleTarget || null;
    return {
      weekdays:   deps.currentWeekdayName(),
      seasons:    deps.currentSeason().name,
      weather:    deps.calendar.weather,
      timesOfDay: deps.fishingTimeOfDay(),
      encounter:  (st.heardTrees || []).length ? 'returning' : 'first',
      maps:       deps.getCurrentArea(),
      stations:   target ? deps.normalizeStationLabel(target.label) : '',
      playerSpecies: deps.getPlayerData()?.appearance?.speciesId || '',
      relationship: st.favor,
    };
  }

  function _dlgEntryEligible(entry, world) {
    return window.ConditionRegistry.entryEligible(entry, world);
  }

  function _dlgEntrySpecificity(entry) {
    return window.ConditionRegistry.entrySpecificity(entry);
  }

  // Shared by dialogue-tree selection and phrase-pool entry resolution:
  // among entries whose conditions are met (and no-fly conditions
  // aren't), the most specifically-targeted one that has never been
  // heard before always wins — so a well-conditioned entry for "today"
  // plays before anything generic. Once every entry that matches the
  // exact current combination has been heard at least once, selection
  // among the remaining eligible entries is randomized instead of
  // repeating the same priority order every time. `entries` is any list
  // of { id, conditions, excludeConditions, priority? }; `heard` is the
  // array of already-heard ids to check/rank against.
  function _pickBestEntry(entries, world, heard) {
    return window.ConditionRegistry.pickBestEntry(entries, world, heard);
  }

  function registerTreeProvider(npcId, provider) {
    if (!npcId || typeof provider !== 'function') return false;
    _dialogueTreeProviders.set(String(npcId), provider);
    return true;
  }

  function registerContextProvider(id, provider) {
    if (!id) return false;
    if (provider) _contextProviders.set(String(id), provider);
    else _contextProviders.delete(String(id));
    return true;
  }

  function contextGreeting(rec, context) {
    for (const [id, provider] of _contextProviders) {
      try {
        const line = provider.greetingFor?.(rec, context);
        if (line) return line;
      } catch (error) { console.warn('[npc-dialogue] context greeting failed', id, error); }
    }
    return context.standardGreeting;
  }

  function registerActionHandler(type, handler) {
    if (!type || typeof handler !== 'function') return false;
    _dialogueActionHandlers.set(String(type), handler);
    return true;
  }

  function registerNodeEnterHandler(npcId, handler) {
    if (!npcId || typeof handler !== 'function') return false;
    _dialogueNodeEnterHandlers.set(String(npcId), handler);
    return true;
  }

  function _notifyDialogueNodeEnter(node, ended = false) {
    const npcId = String(_dlgNpcRec?.id || ''); // Used to route presentation only to the feature that owns the active NPC.
    const handler = _dialogueNodeEnterHandlers.get(npcId); // Used to avoid hard-coding any NPC-specific presentation semantics into dialogue core.
    if (!handler) return;
    try {
      handler(node, {
        npc: _dlgNpcRec,
        tree: _dlgTree,
        walker: deps.getDialogueWalker?.() || null,
        ended,
      });
    } catch (error) {
      console.warn('[npc-dialogue] node-enter handler failed', npcId, node?.id || '(end)', error);
    }
  }

  // ── Dev Companion trace ─────────────────────────────────────────────
  // What the Dev Companion shows as "the dialogue on screen": which config
  // the NPC record came from, the tree + node, and the condition checks that
  // made this tree win (ConditionRegistry.explainEntry). Only built while a
  // companion window is connected; dialogue transitions are rare events.
  let _dlgTraceSelection = null; // Explanation of how the active tree was chosen.
  const _dlgTracePools = []; // Pool entries resolved during the active conversation.

  function _traceActive() {
    return !!window.DevCompanion?.isConnected?.();
  }

  function _npcDatabaseSource() {
    const overrides = window.LocalDBOverrides;
    const local = overrides?.getSourceMode?.() === 'local' && overrides?.hasOverride?.('npcDatabase');
    return local ? 'local override: npcDatabase (hobunji_local_db_override_v1_npcDatabase)' : 'config/npcs/hobunji-starter-npc-database.json';
  }

  function _explainSelection(entries, world, heard, picked) {
    const registry = window.ConditionRegistry;
    const unheardEligible = [];
    const candidates = (entries || []).map(entry => {
      const explained = registry.explainEntry ? registry.explainEntry(entry, world) : { eligible: registry.entryEligible(entry, world), checks: [] };
      const wasHeard = (heard || []).includes(entry.id);
      if (explained.eligible && !wasHeard) unheardEligible.push(entry.id);
      return {
        id: entry.id,
        name: entry.name || entry.label || '',
        eligible: explained.eligible,
        specificity: explained.specificity ?? registry.entrySpecificity(entry),
        priority: entry.priority || 0,
        heard: wasHeard,
        picked: entry === picked,
        checks: explained.checks,
      };
    });
    const reason = !picked ? 'No eligible entry'
      : unheardEligible.length ? 'Most specific eligible entry not heard yet (specificity, then priority, then id)'
      : 'Every eligible entry was already heard — picked at random among eligible entries';
    return { world, candidates, reason };
  }

  function _traceDialogue(event, extra = {}) {
    if (!_traceActive()) return;
    const node = extra.node !== undefined ? extra.node : _dlgNode;
    window.DevCompanion.trace('dialogue', {
      event,
      npc: _dlgNpcRec ? { id: _dlgNpcRec.id, name: _dlgNpcRec.name || _dlgNpcRec.id } : null,
      source: _dlgTraceSelection?.source || _npcDatabaseSource(),
      tree: _dlgTree ? { id: _dlgTree.id, name: _dlgTree.name || _dlgTree.label || '', entryNode: _dlgTree.entryNode, trigger: _dlgTree.trigger || 'interact', visibility: _dlgTree.visibility || 'any', nodeCount: (_dlgTree.nodes || []).length } : null,
      node: node ? {
        id: node.id || null,
        type: node.type || 'line',
        text: node.text || '',
        resolvedText: extra.resolvedText ?? null, // Passed in, never re-resolved: {{pool:…}} tokens consume pool entries.
        next: node.next || null,
        cameraId: node.cameraId || null,
        choices: (node.choices || []).map(choice => ({ label: choice.label || '', next: choice.next || null, disabled: !!choice.disabled, actions: (choice.actions || []).map(action => action.type) })),
        raw: node,
      } : null,
      sequenceStack: _dlgSeqStack.map(frame => ({ seqNodeId: frame.seqNodeId, depthRemaining: frame.depthRemaining })),
      selection: _dlgTraceSelection,
      pools: _dlgTracePools.slice(-8),
      ...extra.more,
    });
  }

  // Conversation panel on the companion's "Now" tab: the NPC you're talking
  // to (or last talked to) plus the state that steers which tree they pick —
  // favor (relationship conditions) and what you've already heard (first vs
  // returning, unheard-first ordering). Edits here are direct test overrides:
  // no favor multipliers, spillover, or memory entries.
  let _lastNpcRec = null;

  function _favorPointsPerHeart() {
    return Number(window.NpcFavorBalance?.heartsToFavorPoints?.(1)) || 1;
  }

  function _registerCompanionPanel() {
    const companion = window.DevCompanion;
    if (!companion?.registerPanel) return;
    companion.registerPanel({
      id: 'conversation',
      title: '💬 Conversation state',
      order: 10,
      when: () => !!_lastNpcRec,
      render: () => {
        const rec = _lastNpcRec;
        const st = getNpcDlgState(rec.id);
        const hearts = (Number(st.favor) || 0) / _favorPointsPerHeart();
        const trees = (rec.dialogueTrees || []).filter(t => (t.trigger || 'interact') === 'interact');
        const heardTrees = trees.filter(t => (st.heardTrees || []).includes(t.id)).length;
        return {
          summary: `${rec.name || rec.id}${_dlgNpcRec === rec ? ' — talking now' : ' — last talked to'}`,
          rows: [
            ['Relationship', `${hearts.toFixed(2)} hearts (${Math.round(Number(st.favor) || 0)} favor)`],
            ['Encounter', (st.heardTrees || []).length ? 'returning' : 'first'],
            ['Trees heard', `${heardTrees} of ${trees.length}`],
            ['Pool lines heard', String((st.heardPoolEntries || []).length)],
            ['Shared voice family', rec.dialoguePersonalityFamily || 'none'], // Mobile diagnostics expose the same family used by ambient reactions.
            ['Scoped shared lines', String((rec.sharedDialogueTrees || []).length)], // Distinguishes a missing config from a heard/conditioned line.
          ],
          actions: [
            { id: 'favor', label: '−1 heart', args: { hearts: -1 }, group: 'Relationship' },
            { id: 'favor', label: '+1 heart', args: { hearts: 1 }, group: 'Relationship' },
            { id: 'reset-heard', label: 'Forget what was heard', title: 'Clears heard trees, pool lines and sequence progress for this NPC so tree selection starts over (encounter becomes "first").', group: 'Selection' },
          ],
          note: 'Test overrides: applied directly, saved with the game like normal progress. Quick load to undo.',
        };
      },
      onAction: (action, args) => {
        const rec = _lastNpcRec;
        if (!rec) return { ok: false, error: 'No NPC yet.' };
        const st = getNpcDlgState(rec.id);
        if (action === 'favor') {
          st.favor = Math.round(((Number(st.favor) || 0) + (Number(args.hearts) || 0) * _favorPointsPerHeart()) * 10) / 10;
          return { ok: true };
        }
        if (action === 'reset-heard') {
          st.heardTrees = [];
          st.heardPoolEntries = [];
          st.visitedSeqSlots = {};
          return { ok: true };
        }
        return { ok: false, error: `Unknown action ${action}` };
      },
    });
  }

  const queuedConversationTrees = new Map(); // One-shot scripted conversations, consumed before ordinary provider selection.
  function queueConversationTree(npcId, tree) {
    if (!npcId || !tree?.entryNode || !Array.isArray(tree.nodes)) return false;
    queuedConversationTrees.set(npcId, tree);
    return true;
  }
  function _hasUnheardAuthoredFallbackLine(rec, tree, world, heardPoolEntries) {
    const start = (tree?.nodes || []).find(node => node.id === tree.entryNode); // Only the spoken fallback node links to the NPC's ordinary phrase pool.
    const poolId = /\{\{pool:([^}]+)\}\}/.exec(String(start?.text || ''))?.[1]; // Existing dialogue-token syntax remains the authority for identifying the pool.
    if (!poolId) return false;
    const pool = (rec?.phrasePools || []).find(item => item.id === poolId || item.name === poolId); // Reuses this NPC's genuine authored phrases, never a second greeting catalog.
    const heard = heardPoolEntries || []; // The existing per-NPC pool history determines when family chatter becomes a supplement.
    return (Array.isArray(pool?.entries) ? pool.entries : []).some(entry => { // Malformed imported pool data is treated as empty, not as a reason to abort all dialogue.
      const line = String(entry?.text || '').trim(); // Author-facing <placeholder> hint copy does not indefinitely prevent family speech.
      return entry?.id && line && !/^<[^<>]+>$/.test(line)
        && !heard.includes(entry.id) && _dlgEntryEligible(entry, world);
    });
  }

  function _pickDialogueTree(rec, options = {}) {
    const chatOnly = options.chatOnly === true; // Used by Shop/Chat's Chat action to bypass generated shop menus for this conversation.
    if (queuedConversationTrees.has(rec?.id)) {
      const queued = queuedConversationTrees.get(rec.id); // Delete before playback so reopening cannot trap the player in a script.
      queuedConversationTrees.delete(rec.id);
      return queued;
    }
    const provider = _dialogueTreeProviders.get(String(rec?.id || '')); // Used to let a stateful feature choose one ordinary authored tree for this interaction.
    if (provider) {
      try {
        const provided = provider(rec, options); // Used as the already-routed tree; the provider owns its quest/state eligibility.
        if (provided) {
          if (_traceActive()) _dlgTraceSelection = { mode: 'provider', source: `tree provider registered for "${rec?.id}" (feature module), tree ${provided.id}`, reason: 'A feature-owned tree provider routed this interaction (quest/state logic), bypassing condition matching', world: _dlgWorldState(rec), candidates: [] };
          return provided;
        }
      } catch (error) {
        console.warn('[npc-dialogue] tree provider failed', rec?.id, error);
      }
    }
    // A tree can tag itself visibility: 'owner' or 'farmhand' to restrict
    // it to the world's protagonist or to non-owner members respectively;
    // omitted/'any' (the default) is visible to everyone.
    const all = (rec?.dialogueTrees || [])
      .filter(t => (t.trigger || 'interact') === 'interact' && deps.canAccessContent(t.visibility)
        && (!chatOnly || !t.generatedFromShopAccess));
    const world = _dlgWorldState(rec);
    const heard = getNpcDlgState(rec?.id).heardTrees || [];
    let picked = _pickBestEntry(all, world, heard);
    // Shop access and event-owned dialogue are chosen against the original
    // authored tree. A shared line must never disguise the fallback from
    // spouse, family, festival, or other context providers.
    if (!chatOnly && picked?.id === `tree_${rec?.id}_fallback`) {
      const shops = all.filter(t => t.generatedFromShopAccess && _dlgEntryEligible(t, world)); // Existing merchant fast access must remain available even once heard.
      if (shops.length) picked = _pickBestEntry(shops, world, heard);
    }
    for (const [id, context] of _contextProviders) {
      try {
        const provided = context.treeFor?.(rec, { world, defaultTree: picked, options }); // Authored choice, before optional personality supplementation.
        if (!provided) continue;
        if (_traceActive()) _dlgTraceSelection = { mode: 'context', source: id, reason: 'Contextual content replaced the normal fallback', world, candidates: [] };
        return provided;
      } catch (error) { console.warn('[npc-dialogue] context tree failed', id, rec?.id, error); }
    }

    const sharedEligible = (rec?.sharedDialogueTrees || []).filter(t => deps.canAccessContent(t.visibility) && _dlgEntryEligible(t, world)); // Only ordinary Talk uses inherited family or named lines.
    const characterSpeech = sharedEligible.filter(t => t.sharedDialogueScope === 'character'); // Character-specific copy has first opportunity.
    const familySpeech = sharedEligible.filter(t => t.sharedDialogueScope === 'personality'); // The existing reaction family is the secondary voice.
    const scopedSpeech = characterSpeech.some(t => !heard.includes(t.id)) ? characterSpeech
      : familySpeech.some(t => !heard.includes(t.id)) ? familySpeech
      : [...characterSpeech, ...familySpeech]; // Unheard named → unheard family → repeat either, per speaker.
    const isFallback = picked?.id === `tree_${rec?.id}_fallback`; // All other authored trees retain their priority, even when already heard.
    const stillHasNamedLines = isFallback && _hasUnheardAuthoredFallbackLine(rec, picked, world, getNpcDlgState(rec?.id).heardPoolEntries); // Do not replace unplayed, eligible personal greetings.
    const firstAuthoredFallback = isFallback && !heard.includes(picked.id); // Literal single-line fallback is still heard once.
    const sharedExhausted = scopedSpeech.length > 0 && scopedSpeech.every(t => heard.includes(t.id)); // Original character copy remains in the rotation on later repeats.
    const hasStandaloneLines = !picked && Array.isArray(rec?.dialogueLines) && rec.dialogueLines.some(line => typeof line === 'string' && line.trim() && !/^<[^<>]+>$/.test(line.trim())); // An NPC's explicit standalone dialogue is authored speech, not empty space for a personality replacement.
    const maySupplement = scopedSpeech.length > 0 && !hasStandaloneLines && (!picked || (isFallback && !stillHasNamedLines && !firstAuthoredFallback)); // No broad override of authored non-fallback or standalone character content.
    const keepAuthoredThisTime = maySupplement && isFallback && sharedExhausted && Math.random() < 0.5; // Randomize only when a family-versus-personal choice is actually needed.
    if (maySupplement && !keepAuthoredThisTime) {
      picked = _pickBestEntry(scopedSpeech, world, heard) || picked; // Standard unheard-first selector; shared history stays per NPC.
    }
    if (_traceActive()) _dlgTraceSelection = { mode: 'conditions', source: picked?.sharedDialogueScope ? `config/dialogue/shared-dialogue.json (${picked.sharedDialogueScope}:${picked.sharedDialogueOwner})` : _npcDatabaseSource(), heard: heard.slice(), ..._explainSelection([...all, ...scopedSpeech], world, heard, picked) };
    return picked;
  }

  function _markDialogueTreeHeard(rec, tree) {
    if (!rec || !tree) return;
    const st = getNpcDlgState(rec.id);
    if (!st.heardTrees.includes(tree.id)) st.heardTrees.push(tree.id);
  }

  // Resolves one {{pool:<id>}} reference against this NPC's own
  // phrasePools (pools are per-NPC, authored in the dialogue editor's
  // Phrase Pool Manager), tracking which entries have been heard the
  // same way dialogue trees are (see _markDialogueTreeHeard) so a pool
  // cycles through its unheard entries before repeating.
  function _pickPoolEntry(poolId, rec) {
    const pool = (rec?.phrasePools || []).find(p => p.id === poolId || p.name === poolId);
    if (!Array.isArray(pool?.entries) || !pool.entries.length) return null;
    const playable = pool.entries.filter(item => {
      const line = String(item?.text || '').trim(); // Writer-facing <placeholder> hints are not player dialogue until actually authored.
      return line && !/^<[^<>]+>$/.test(line);
    }); // Shares the same playable-line rule used when determining if personal speech remains before personality supplements.
    if (!playable.length) return null;
    const world = _dlgWorldState(rec);
    const st    = getNpcDlgState(rec?.id);
    const entry = _pickBestEntry(playable, world, st.heardPoolEntries || []);
    if (_traceActive()) {
      _dlgTracePools.push({ poolId, poolName: pool.name || pool.id, npcId: rec?.id || null, pickedId: entry?.id || null, pickedText: entry?.text || '', ..._explainSelection(playable, world, st.heardPoolEntries || [], entry) });
      if (_dlgTracePools.length > 20) _dlgTracePools.splice(0, _dlgTracePools.length - 20);
    }
    if (entry && !st.heardPoolEntries.includes(entry.id)) st.heardPoolEntries.push(entry.id);
    return entry;
  }

  // Shrinks a .dlg-opt-label's font-size (down from the CSS default) until its
  // 3-line-clamped content stops overflowing the option button's allotted height.
  function _fitDlgOptionLabel(el) {
    const label = el.querySelector('.dlg-opt-label');
    if (!label) return;
    const baseSize = 11, minSize = 3;
    let size = baseSize;
    label.style.fontSize = size + 'px';
    // Compare against the label's OWN (3-line-clamped) box height, not the
    // button's — with align-items:center the label never stretches to fill
    // the button, so checking the button's height let overflow through.
    while (size > minSize && label.scrollHeight > label.clientHeight) {
      size -= 1;
      label.style.fontSize = size + 'px';
    }
  }

  function _showDlgChoices(node) {
    const choices = node.choices || [];
    const optEls  = [1,2,3,4,5,6].map(i => document.getElementById(`dlgOpt${i}`));
    optEls.forEach(el => {
      if (!el) return;
      const label = el.querySelector('.dlg-opt-label');
      if (label) { label.textContent = ''; label.style.fontSize = ''; label.style.fontStyle = ''; }
      el.classList.remove('dlg-opt-visible');
      el.onclick = null;
      el.disabled = false;
    });
    choices.slice(0, 6).forEach((c, i) => {
      const el = optEls[i];
      if (!el) return;
      const label = el.querySelector('.dlg-opt-label');
      if (label) {
        label.textContent = _resolveTokens(c.label || '', _dlgNpcRec);
        label.style.fontStyle = c.italic === true ? 'italic' : ''; // Action descriptions can be italic without inserting literal asterisks.
      }
      el.classList.add('dlg-opt-visible');
      el.disabled = !!c.disabled;
      el.onclick = () => {
        if (!deps.getDialogueOpen() || c.disabled) return;
        let skipNav = false;
        (c.actions || []).forEach(act => {
          if (act.type === 'setLocalNickname') {
            const st = getNpcDlgState(_dlgNpcRec?.id);
            st.localNickname = _resolveTokens(act.value || '', _dlgNpcRec) || null;
          } else if (act.type === 'adjustRapport') {
            const amount = Number(act.amount); // Used to keep dialogue-authored positive/negative Rapport changes numeric and reject malformed values.
            if (Number.isFinite(amount) && amount !== 0) {
              window.NpcRapport?.adjust?.(_dlgNpcRec?.id, amount, `dialogue_choice:${_dlgTree?.id || 'synthetic'}:${node.id || i}`);
            }
          } else if (act.type === 'openShop') {
            if (window.FestivalSystem?.shopsClosedFor?.(_dlgNpcRec)) {
              deps.showToast('The shop is closed during the festival gathering.', false);
              skipNav = true;
              return;
            }
            // `pool` names a WARES_POOLS entry; omitted defaults to the
            // General Store for backward compatibility with any tree
            // authored before pools existed (bare {type:'openShop'}).
            const pool = deps.getWaresPools()[act.pool || 'generalStoreWares'];
            window.GeneralStore?.requestPool?.(act.pool || 'generalStoreWares'); // Roaming sellers have no businessMaps; the General Store surface renders exactly this pool.
            if (pool) { deps.closeNpcDialogue(); deps.openMenu(pool.menuId); }
            skipNav = true;
          } else if (act.type === 'openCraftMenu') {
            if (window.FestivalSystem?.shopsClosedFor?.(_dlgNpcRec)) {
              deps.showToast('The shop is closed during the festival gathering.', false);
              skipNav = true;
              return;
            }
            // Sloomi/Kzubug's smithing counter — craft/plate/reinforce
            // verdigris tools from dug-up metal bars (see
            // renderMetalCraftShopPage). Both smiths offer the identical
            // service, so there's no per-NPC pool indirection needed.
            deps.closeNpcDialogue(); deps.openMenu('metalCraftShop');
            skipNav = true;
          } else if (act.type === 'startChat') {
            _beginNpcConversation(_dlgNpcRec, { chatOnly: true, skipOptionalQuest: act.skipOptionalQuest });
            skipNav = true;
          } else if (act.type === 'acceptFavor') {
            deps.setQuestStatus(act.taskId, 'available', {});
            deps.showToast('📋 Favor accepted — check it from the Tasks tab.', true);
          } else if (act.type === 'declineFavor') {
            deps.setQuestStatus(act.taskId, 'declined', {});
          } else if (act.type === 'acceptRequest') {
            const res = window.ProceduralTasks.acceptRequest(act.taskId);
            if (!res.ok) {
              deps.showToast(res.message, false);
            } else {
              const acceptanceLine = window.ProceduralTasks.requestAcceptanceLine?.(act.taskId);
              if (acceptanceLine) {
                renderDlgNode({ type: 'line', text: acceptanceLine });
                skipNav = true;
              }
            }
          } else if (act.type === 'declineRequest') {
            window.ProceduralTasks.declineRequest(act.taskId);
          } else if (act.type === 'turnInTask') {
            const res = deps.turnInTask(act.taskId);
            if (!res.ok) deps.showToast(res.message, false);
          } else {
            const handler = _dialogueActionHandlers.get(String(act.type || '')); // Used to route feature-owned actions without hard-coding their semantics into dialogue core.
            if (!handler) return;
            try {
              const result = handler(act, { npc: _dlgNpcRec, tree: _dlgTree, node, choice: c }); // Used to give the registered feature enough authored context to validate its action.
              if (result?.message) deps.showToast(result.message, result.ok !== false);
              if (result?.skipNav) skipNav = true;
              if (result?.node) {
                renderDlgNode(result.node);
                skipNav = true;
              }
            } catch (error) {
              console.warn('[npc-dialogue] custom action failed', act.type, error);
              deps.showToast('That dialogue action could not be completed.', false);
              skipNav = true;
            }
          }
        });
        if (!skipNav) _navigateDlgTo(c.next);
      };
    });
    // Run after all options are flagged visible so each one's flex-allotted
    // height (which depends on how many siblings are showing) is settled.
    optEls.forEach(el => { if (el && el.classList.contains('dlg-opt-visible')) _fitDlgOptionLabel(el); });
    const continueBtn = document.getElementById('npcDialogueContinue');
    if (continueBtn) continueBtn.style.display = choices.length ? 'none' : '';
  }

  function hideChoiceButtons() {
    [1,2,3,4,5,6].forEach(i => {
      const el = document.getElementById(`dlgOpt${i}`);
      if (!el) return;
      const label = el.querySelector('.dlg-opt-label');
      if (label) { label.textContent = ''; label.style.fontSize = ''; label.style.fontStyle = ''; }
      el.classList.remove('dlg-opt-visible'); el.onclick = null;
    });
    const continueBtn = document.getElementById('npcDialogueContinue');
    if (continueBtn) continueBtn.style.display = '';
  }

  function npcDialoguePortraitConfig() {
    return window.SCRATCHBONES_CONFIG?.game?.npcDialogue?.portrait || {};
  }

  function _dialogueExpressionDurationMs(node) {
    const holdSeconds = Number(node?.expressionHold);
    if (Number.isFinite(holdSeconds) && holdSeconds > 0) return holdSeconds * 1000;
    return Number(window.SCRATCHBONES_CONFIG?.game?.portrait?.expressions?.durationMs) || 10000;
  }
  function dialogueSeatId(walker = deps.getDialogueWalker()) {
    return walker?.rec?.id || walker?.rec?.name || 'npcDialogue';
  }

  function ownsWorldPortrait(walker) {
    return !!walker && !!deps?.getDialogueOpen?.() && deps.getDialogueWalker?.() === walker; // Dialogue paints this same NPC's world-space canvas; suspend passive updates while it owns the face.
  }

  function _npcRestingExpression(rec = deps.getDialogueWalker()?.rec || _dlgNpcRec) {
    if (window.NpcAvatarPreview?.restingExpressionForRecord) return window.NpcAvatarPreview.restingExpressionForRecord(rec);
    const cfg = window.SCRATCHBONES_CONFIG?.game?.portrait?.expressions || {};
    const fallback = String(cfg.defaultResting || 'neutral').toLowerCase();
    const available = Array.isArray(cfg.available) ? cfg.available.map(value => String(value).toLowerCase()) : [];
    const authored = String(rec?.restingExpression || fallback).toLowerCase();
    return !available.length || available.includes(authored) ? authored : fallback;
  }

  function _npcSpeechOwnerKey(rec = _dlgNpcRec || deps?.getDialogueWalker?.()?.rec) {
    return window.CharacterVoiceOwner?.keyFor?.(rec) || String(rec?.id || rec?.name || 'npc-dialogue');
  }

  function _npcSpeechAudioContext() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = window._npcDialogueAudioCtx || (window._npcDialogueAudioCtx = new AudioCtx());
    if (ctx.state === 'suspended') ctx.resume?.().catch?.(() => {});
    return ctx;
  }

  function _finishNpcSpeechHandle(handle) {
    if (!handle || handle.finished) return;
    handle.finished = true;
    clearTimeout(handle.startTimer);
    clearTimeout(handle.stopTimer);
    if (handle.nativeFadeTimer) clearInterval(handle.nativeFadeTimer);
    handle.nativeFadeTimer = null;
    try { handle.audio?.pause?.(); } catch (_) {}
    try { if (handle.audio) handle.audio.currentTime = 0; } catch (_) {}
    try { handle.osc?.stop?.(); } catch (_) {}
    try { handle.source?.disconnect?.(); } catch (_) {}
    try { handle.osc?.disconnect?.(); } catch (_) {}
    try { handle.gain?.disconnect?.(); } catch (_) {}
    try { handle.wet?.send?.disconnect?.(); } catch (_) {}
    window.CharacterVoiceOwner?.release?.(handle.voiceClaim);
    if (_npcSpeechBySpeaker.get(handle.ownerKey) === handle) _npcSpeechBySpeaker.delete(handle.ownerKey);
  }

  function _fadeNpcSpeechHandle(handle, fadeOutS = NPC_SPEECH_FADE_OUT_S) {
    if (!handle || handle.finished || handle.stopping) return;
    handle.stopping = true;
    clearTimeout(handle.startTimer);
    const fade = Math.max(0, Number(fadeOutS) || 0);
    const ctx = handle.ctx;
    const param = handle.gain?.gain;
    if (!ctx || !param) {
      if (handle.audio && fade > 0) {
        const startVolume = Math.max(0, Number(handle.audio.volume) || Number(handle.volume) || 0);
        const startedAt = Date.now();
        handle.nativeFadeTimer = setInterval(() => {
          const t = Math.min(1, (Date.now() - startedAt) / Math.max(1, fade * 1000));
          try { handle.audio.volume = startVolume * (1 - t); } catch (_) {}
          if (t < 1) return;
          clearInterval(handle.nativeFadeTimer);
          handle.nativeFadeTimer = null;
          _finishNpcSpeechHandle(handle);
        }, 2);
        return;
      }
      _finishNpcSpeechHandle(handle);
      return;
    }
    const now = ctx.currentTime;
    try {
      if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(now);
      else {
        param.cancelScheduledValues?.(now);
        param.setValueAtTime(Math.max(0.0001, Number(param.value) || Number(handle.volume) || 0.0001), now);
      }
      param.linearRampToValueAtTime(0.0001, now + fade);
    } catch (_) {}
    handle.stopTimer = setTimeout(() => _finishNpcSpeechHandle(handle), Math.ceil(fade * 1000) + 2);
  }

  function _playNpcDialogueLetterSfx(char, rec = _dlgNpcRec || deps.getDialogueWalker()?.rec, speakerId = null) {
    const cfg = npcDialogueLetterSfxConfig(rec);
    const agePitchSemitones = Number(window.CombatVocalizations?.getAgePitchOffset?.(rec, speakerId)) || 0; // Same age offsets as combat/yawns; ambient ticks supply the real speaker ID.
    const agePitchRatio = Math.pow(2, agePitchSemitones / 12); // One constant frequency ratio per syllable, with no new decoding or per-frame work.
    if (cfg.enabled === false || !char || /\s/.test(char)) return;
    const audioCfg = window.AudioSystem?.gameAudioConfig();
    if (audioCfg.enabled === false) return;
    const volume = Math.max(0, Math.min(1, Number(cfg.volume) || 0.18)) * Math.max(0, Number(audioCfg.sfxVolume ?? 1));
    if (volume <= 0) return;

    const ownerKey = _npcSpeechOwnerKey(rec);
    const voicePriority = window.CharacterVoiceOwner?.priorities?.dialogue ?? 1.5;
    const voiceClaim = window.CharacterVoiceOwner?.request?.(rec, { kind: 'dialogue', priority: voicePriority, fadeOutS: NPC_SPEECH_FADE_OUT_S }) || null;
    if (window.CharacterVoiceOwner && !voiceClaim) return; // A pain/grunt already owns this NPC's mouth; dialogue waits for a later syllable.
    const previous = _npcSpeechBySpeaker.get(ownerKey) || null;
    if (!window.CharacterVoiceOwner && previous) _fadeNpcSpeechHandle(previous);
    const ctx = _npcSpeechAudioContext();
    const replaceDelayMs = Math.ceil(Math.max(previous ? NPC_SPEECH_FADE_OUT_S : 0, Number(voiceClaim?.handoffDelayS) || 0) * 1000);

    if (cfg.url) {
      const snd = new Audio(cfg.url);
      const authoredRate = Math.max(0.25, Number(cfg.playbackRate) || 1); // Adults retain their original authored rate even if it exceeds the young-voice compatibility range.
      snd.playbackRate = agePitchSemitones === 0 ? authoredRate : Math.max(0.25, Math.min(4, authoredRate * agePitchRatio)); // Clamp only age-transposed native short ticks.
      if (agePitchSemitones !== 0) {
        try { snd.preservesPitch = false; } catch (_) {}
        try { snd.mozPreservesPitch = false; } catch (_) {}
        try { snd.webkitPreservesPitch = false; } catch (_) {}
      } // Short recorded ticks use native resampling; unsupported browser-specific pitch toggles must never break dialogue.
      if (!ctx?.createMediaElementSource) {
        snd.volume = volume;
        const handle = { ownerKey, voiceClaim, audio: snd, ctx: null, gain: null, volume, startTimer: 0, stopTimer: 0, nativeFadeTimer: null, finished: false, stopping: false };
        _npcSpeechBySpeaker.set(ownerKey, handle);
        window.CharacterVoiceOwner?.bindStop?.(voiceClaim, fadeS => _fadeNpcSpeechHandle(handle, fadeS));
        snd.addEventListener?.('ended', () => _finishNpcSpeechHandle(handle), { once: true });
        handle.startTimer = setTimeout(() => snd.play().catch?.(() => _finishNpcSpeechHandle(handle)), replaceDelayMs);
        return;
      }
      snd.volume = 1;
      snd.dataset.environmentalReverb = 'off'; // This voice is routed into the room bus below; disable the HTMLMediaElement wet-copy wrapper to avoid double reverb.
      const source = ctx.createMediaElementSource(snd);
      const gain = ctx.createGain();
      gain.gain.value = 0.0001;
      source.connect(gain).connect(ctx.destination);
      const wet = window.EnvironmentalReverb?.connectWetNode?.(ctx, gain, { volume: 1 }) || null;
      const handle = { ownerKey, voiceClaim, audio: snd, source, ctx, gain, wet, volume, startTimer: 0, stopTimer: 0, nativeFadeTimer: null, finished: false, stopping: false };
      _npcSpeechBySpeaker.set(ownerKey, handle);
      window.CharacterVoiceOwner?.bindStop?.(voiceClaim, fadeS => _fadeNpcSpeechHandle(handle, fadeS));
      snd.addEventListener?.('ended', () => _finishNpcSpeechHandle(handle), { once: true });
      handle.startTimer = setTimeout(() => {
        if (handle.finished || handle.stopping) return;
        const at = ctx.currentTime;
        try {
          gain.gain.cancelScheduledValues?.(at);
          gain.gain.setValueAtTime(0.0001, at);
          gain.gain.linearRampToValueAtTime(volume, at + NPC_SPEECH_FADE_IN_S);
        } catch (_) { gain.gain.value = volume; }
        Promise.resolve(snd.play()).catch(() => _finishNpcSpeechHandle(handle));
      }, replaceDelayMs);
      return;
    }

    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const variance = Math.max(0, Number(cfg.frequencyVarianceHz) || 35);
    const base = Math.max(20, Number(cfg.frequencyHz) || 520);
    const durationS = Math.max(0.005, (Math.max(5, Number(cfg.durationMs) || 24) / 1000));
    const startAt = ctx.currentTime + replaceDelayMs / 1000;
    osc.type = cfg.waveform || 'square';
    osc.frequency.value = (base + (Math.random() * 2 - 1) * variance) * agePitchRatio;
    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.linearRampToValueAtTime(volume, startAt + Math.min(NPC_SPEECH_FADE_IN_S, durationS * 0.35));
    gain.gain.exponentialRampToValueAtTime(0.001, startAt + durationS);
    osc.connect(gain).connect(ctx.destination);
    const wet = window.EnvironmentalReverb?.connectWetNode?.(ctx, gain, { volume: 1 }) || null;
    const handle = { ownerKey, voiceClaim, osc, ctx, gain, wet, volume, startTimer: 0, stopTimer: 0, nativeFadeTimer: null, finished: false, stopping: false };
    _npcSpeechBySpeaker.set(ownerKey, handle);
    window.CharacterVoiceOwner?.bindStop?.(voiceClaim, fadeS => _fadeNpcSpeechHandle(handle, fadeS));
    osc.onended = () => _finishNpcSpeechHandle(handle);
    osc.start(startAt);
    osc.stop(startAt + durationS);
  }

  function stopNpcDialogueTypewriter(showFullText = false) {
    if (typeof _npcSpeechBySpeaker !== 'undefined' && typeof _npcSpeechOwnerKey === 'function') {
      const currentSpeech = _npcSpeechBySpeaker.get(_npcSpeechOwnerKey());
      if (currentSpeech) _fadeNpcSpeechHandle(currentSpeech);
    }
    _npcDialogueSequenceId++;
    for (const timer of _npcDialogueTypeTimers) clearTimeout(timer);
    _npcDialogueTypeTimers = [];
    if (showFullText && _npcDialogueTypeText) {
      window.DialogueRichText.render(_npcDialogueTextEl, _npcDialogueColorRuns);
      window.CompendiumDiscovery?.dialogue?.(_npcDialogueTypeText); // Skipping the typewriter displays the whole line.
    }
    _npcDialogueTypeText = '';
    _npcDialogueTypeIndex = 0;
    _npcDialogueTypeUnits = [];
  }

  // World of Warcraft's drunken speech filter is deliberately simple: every
  // S/s gains a lowercase h, then " ...hic!" is appended. Apply it only to
  // the final resolved NPC line so authored text stays pristine and inserted
  // tokens/phrase-pool output are slurred exactly like the surrounding words.
  function _wowDrunkifyNpcSpeech(text, rec = _dlgNpcRec || deps?.getDialogueWalker?.()?.rec) {
    const source = String(text || ''); // Used as the unchanged sober line and as the input to WoW's text transform.
    const npcId = rec?.id; // Used to query the existing NPC alcohol state instead of introducing a second drunkenness model.
    const drunkFraction = npcId ? (Number(window.HobunjiDrunkGameplayBridge?.npcDrunkFraction?.(npcId)) || 0) : 0; // Used only to gate the visual speech filter.
    if (!(drunkFraction > 0)) return source;
    return source.replace(/[Ss]/g, '$&h') + ' ...hic!';
  }

  function discoverNpcLore(text) {
    window.CompendiumDiscovery?.dialogue?.(text);
  }

  function _setNpcDialogueText(text, node = null) {
    stopNpcDialogueTypewriter(false);
    _npcDialogueColorRuns = window.DialogueRichText.parse(_wowDrunkifyNpcSpeech(text));
    const resolvedText = window.DialogueRichText.plain(_npcDialogueColorRuns); // Speech timing and mouth motion never count markup characters.
    _npcDialogueVisibleCharacters = 0;
    _applyNpcDialogueLinePresentation(resolvedText, node);
    const cfg = npcDialogueTypewriterConfig();
    if (!cfg.enabled) {
      window.DialogueRichText.render(_npcDialogueTextEl, _npcDialogueColorRuns);
      window.CompendiumDiscovery?.dialogue?.(resolvedText);
      window.portraitBreathingComposer?.scheduleYapSequence(
        dialogueSeatId(), resolvedText, npcDialoguePortraitConfig().yap || {}
      );
      return;
    }
    _npcDialogueTypeText = resolvedText;
    _npcDialogueTypeIndex = 0;
    _npcDialogueTypeUnits = window.DialogueSpeechCadence?.buildSchedule(resolvedText, cfg)
      || [...resolvedText].map((char, index) => ({ text: char, vowel: /[aeiou]/i.test(char) ? char : null, vowels: /[aeiou]/i.test(char) ? [char] : [], revealAtMs: index * 50 + 50, pulseOffsetsMs: [0] }));
    _npcDialogueTextEl.textContent = '';
    const sequenceId = _npcDialogueSequenceId;
    for (const unit of _npcDialogueTypeUnits) {
      _npcDialogueTypeTimers.push(setTimeout(() => {
        if (sequenceId !== _npcDialogueSequenceId || !deps.getDialogueOpen()) return;
        _npcDialogueVisibleCharacters += unit.text.length;
        window.DialogueRichText.render(_npcDialogueTextEl, _npcDialogueColorRuns, _npcDialogueVisibleCharacters);
        if (++_npcDialogueTypeIndex === _npcDialogueTypeUnits.length) discoverNpcLore(resolvedText);
      }, unit.revealAtMs));
      for (let index = 0; index < unit.vowels.length; index++) {
        const pulseAtMs = unit.revealAtMs + (unit.pulseOffsetsMs[index] || 0);
        _npcDialogueTypeTimers.push(setTimeout(() => {
          if (sequenceId !== _npcDialogueSequenceId || !deps.getDialogueOpen()) return;
          _playNpcDialogueLetterSfx(unit.vowels[index]);
          window.portraitBreathingComposer?.triggerYap(
            dialogueSeatId(), npcDialoguePortraitConfig().yap || {}
          );
        }, pulseAtMs));
      }
    }
    const finalUnit = _npcDialogueTypeUnits[_npcDialogueTypeUnits.length - 1];
    const finalPulseOffset = Math.max(0, ...(finalUnit?.pulseOffsetsMs || [0]));
    const completeAtMs = (finalUnit?.revealAtMs || 0) + finalPulseOffset + 1;
    _npcDialogueTypeTimers.push(setTimeout(() => {
      if (sequenceId !== _npcDialogueSequenceId) return;
      _npcDialogueTypeText = '';
      _npcDialogueTypeIndex = 0;
      _npcDialogueTypeUnits = [];
      _npcDialogueTypeTimers = [];
    }, completeAtMs));
  }

  function _applyNpcDialogueLinePresentation(text, node = null) {
    const walker = deps.getDialogueWalker(); // Used to limit animal-eye expressions to named animals with the creature renderer.
    const animal = walker?.animalKind ? walker.rec : null; // Used by the named-animal world plane and chathead for the current authored expression.
    if (animal) {
      const expression = String(node?.expression || '').toLowerCase();
      animal._animalDialogueEyesOpen = expression === 'eyes_closed' ? false
        : expression === 'eyes_open' ? true
        : animal.id === 'banubu' ? window.BanubuQuestline?.dialogueEyesOpen?.() !== false : true;
      animal._animalDialogueExpressionEyesClosed = expression === 'eyes_closed';
    }
    if (!window.portraitBreathingComposer) return;
    const seatId = dialogueSeatId();
    window.portraitBreathingComposer.setDefaultExpression(seatId, _npcRestingExpression());
    if (node && Object.hasOwn(node, 'expression') && node.expression) {
      const expression = String(node.expression).toLowerCase();
      window.portraitBreathingComposer.setExpression(seatId, expression, _dialogueExpressionDurationMs(node));
    } else {
      window.portraitBreathingComposer.clearExpression(seatId);
    }
  }

  const dialoguePortraitCanvasPools = new WeakMap(); // Per-walker reusable private canvases; overlapping renders cannot repaint the live wardrobe texture.
  const dialoguePortraitVersions = new WeakMap(); // Per-walker request epochs prevent late speech frames from replacing newer expressions.
  function borrowDialoguePortraitCanvas(walker, live) {
    let pool = dialoguePortraitCanvasPools.get(walker);
    if (!pool) { pool = []; dialoguePortraitCanvasPools.set(walker, pool); }
    let slot = pool.find(candidate => !candidate.busy);
    if (!slot) { slot = { canvas: document.createElement('canvas'), busy: false }; pool.push(slot); }
    slot.busy = true;
    if (slot.canvas.width !== live.width) slot.canvas.width = live.width;
    if (slot.canvas.height !== live.height) slot.canvas.height = live.height;
    return slot;
  }

  async function _renderNpcDialoguePortrait() {
    const walker = deps.getDialogueWalker();
    if (!deps.getDialogueOpen() || !walker?.profile || !window.NpcAvatarPreview) return false;
    if (walker.avatarGroup?.userData?.namedAnimalNpc) return false; // Named animals already animate their live creature plane; do not keep repainting an unused hidden portrait canvas.
    if (!walker.avatarFrontCanvas || !window.PNGPlaneAvatar?.refreshSinglePlaneAvatarModel) return false;
    const live = walker.avatarFrontCanvas, group = walker.avatarGroup, profile = walker.profile; // Wardrobe refreshes replace profile identity only after their private render commits.
    const request = (dialoguePortraitVersions.get(walker) || 0) + 1;
    dialoguePortraitVersions.set(walker, request);
    const slot = borrowDialoguePortraitCanvas(walker, live);
    try {
      const renderOptions = {
        breathingComposer: window.portraitBreathingComposer || null,
        seatId: dialogueSeatId(),
      };
      // Expressions/yap still update the real world avatar, but only by promoting
      // completed private art: an older dialogue job must not draw onto a newly
      // clothed NPC's live front canvas after the wardrobe has committed.
      if (await window.NpcAvatarPreview.renderProfileToCanvas(slot.canvas, profile, renderOptions) === false) return false;
      if (!deps.getDialogueOpen() || deps.getDialogueWalker() !== walker || walker.profile !== profile
          || walker.avatarGroup !== group || walker.avatarFrontCanvas !== live
          || dialoguePortraitVersions.get(walker) !== request) return false;
      if (live.width !== slot.canvas.width) live.width = slot.canvas.width;
      if (live.height !== slot.canvas.height) live.height = slot.canvas.height;
      const ctx = live.getContext('2d');
      if (!ctx) return false;
      ctx.clearRect(0, 0, live.width, live.height);
      ctx.drawImage(slot.canvas, 0, 0);
      live.hobunjiOverwearSplit=slot.canvas.hobunjiOverwearSplit||null; // Live avatar keeps the separate overwear layers.
      window.PNGPlaneAvatar.refreshSinglePlaneAvatarModel(group, live);
      return true;
    } finally {
      slot.busy = false; // Reuse this canvas for the next 12fps expression frame instead of allocating every tick.
    }
  }

  let _npcDialoguePortraitRenderPending = false;
  let _npcDialoguePortraitLastRenderMs = 0;
  function updateNpcDialoguePortrait(nowMs = performance.now()) {
    if (!deps.getDialogueOpen() || !deps.getDialogueWalker()?.profile || _npcDialoguePortraitRenderPending) return;
    const fps = Math.max(1, Number(npcDialoguePortraitConfig().maxFps) || 12);
    if (nowMs !== 0 && nowMs - _npcDialoguePortraitLastRenderMs < 1000 / fps) return;
    _npcDialoguePortraitRenderPending = true;
    _renderNpcDialoguePortrait()
      .catch(err => console.warn('[npc-dialogue] portrait render failed', err))
      .finally(() => {
        _npcDialoguePortraitLastRenderMs = performance.now();
        _npcDialoguePortraitRenderPending = false;
      });
  }

  function _clearDialogueVisualTimer() {
    if (_dialogueVisualTimer !== null) {
      globalThis.clearTimeout(_dialogueVisualTimer);
      _dialogueVisualTimer = null;
    }
  }

  function _setDialogueShellVisible(visible) {
    if (!_npcDialogueEl) return;
    _npcDialogueEl.classList.toggle('open', !!visible);
    _npcDialogueEl.setAttribute('aria-hidden', visible ? 'false' : 'true'); // Visual beats keep dialogue/camera state alive while removing the text/actions shell entirely.
  }

  function renderDlgNode(node) {
    _clearDialogueVisualTimer();
    _poolDialoguePages = [];
    if (!node) { deps.closeNpcDialogue(); return; }
    const appliedDialogueCamera = window.CinematicCameraRuntime?.applyDialogueNodeCamera?.(node); // Optional node.cameraId swaps authored world shots without reintroducing a portrait overlay.
    if (node.cameraId && appliedDialogueCamera) deps?.refreshDialogueStaging?.(); // Mid-conversation authored camera swaps can introduce or remove player staging; re-evaluate blocking immediately.
    _dlgNode = node;
    _notifyDialogueNodeEnter(node); // Feature-owned world presentation tracks the same node transition the player actually sees.
    if (node.type === 'end' || node.type === 'sequence' || node.type === 'visual') _traceDialogue('node');

    if (node.type === 'end') { deps.closeNpcDialogue(); return; }

    if (node.type === 'sequence') { _handleSequenceNode(node); return; }

    if (node.type === 'visual') {
      stopNpcDialogueTypewriter(false);
      hideChoiceButtons();
      _setDialogueShellVisible(false);
      const rawDurationMs = Number(node.durationMs ?? (Number(node.durationSec) * 1000));
      const durationMs = Number.isFinite(rawDurationMs) ? Math.max(50, Math.min(10000, rawDurationMs)) : 1000; // Authored silent beats are bounded so malformed content cannot strand a conversation.
      const visualNode = node;
      _dialogueVisualTimer = globalThis.setTimeout(() => {
        _dialogueVisualTimer = null;
        if (!deps.getDialogueOpen() || _dlgNode !== visualNode) return;
        _advanceDlgNode();
      }, durationMs);
      return;
    }

    _setDialogueShellVisible(true);
    const text = _resolveTokens(node.text || '', _dlgNpcRec);
    _traceDialogue('node', { resolvedText: text });
    // Only ordinary pool-only speech is automatically paged; authored choices, cutscenes and node chains keep their own flow.
    if ((node.type === 'text' || node.type === 'line') && /^\{\{pool:[^}]+\}\}$/.test(String(node.text || '').trim())) {
      _poolDialoguePages = _paginateNpcDialogueText(text);
      _setNpcDialogueText(_poolDialoguePages.shift(), node);
    } else {
      _setNpcDialogueText(text, node);
    }
    updateNpcDialoguePortrait(0);

    if (node.type === 'choice') {
      _showDlgChoices(node);
    } else {
      hideChoiceButtons();
    }
  }

  function _handleSequenceNode(seqNode) {
    const st       = getNpcDlgState(_dlgNpcRec?.id);
    const visited  = st.visitedSeqSlots[seqNode.id] || [];
    const slots    = seqNode.slots || [];
    const nextIdx  = slots.findIndex((_, i) => !visited.includes(i));

    if (nextIdx === -1) {
      // All slots exhausted
      _navigateDlgTo(seqNode.exhaustedNext);
      return;
    }

    const slot = slots[nextIdx];
    st.visitedSeqSlots[seqNode.id] = [...visited, nextIdx];
    _dlgSeqStack.push({ seqNodeId: seqNode.id, seqNode, depthRemaining: slot.depth });
    _navigateDlgTo(slot.nodeId);
  }

  function _navigateDlgTo(nodeId) {
    if (!nodeId) {
      // End of chain — pop sequence stack if any, otherwise end dialogue
      if (_dlgSeqStack.length > 0) {
        const frame = _dlgSeqStack.pop();
        _navigateDlgTo(frame.seqNode.next || null);
      } else {
        deps.closeNpcDialogue();
      }
      return;
    }
    const node = _dlgNodeMap?.[nodeId];
    if (!node) { deps.closeNpcDialogue(); return; }
    renderDlgNode(node);
  }

  function _advanceDlgNode() {
    if (!_dlgNode) return;
    if (_dlgNode.type === 'choice') return; // choices require clicking an option button
    const next = _dlgNode.next;
    if (_dlgSeqStack.length > 0) {
      const frame = _dlgSeqStack[_dlgSeqStack.length - 1];
      if (frame.depthRemaining <= 0) {
        _dlgSeqStack.pop();
        _navigateDlgTo(frame.seqNode.next || null);
        return;
      }
      frame.depthRemaining--;
    }
    _navigateDlgTo(next || null);
  }

  // Starts the actual conversation content (dialogue tree, or authored
  // spoken-line fallback) — shared by plain NPCs and by the "Chat" branch
  // of the merchant shop/chat choice in game.js's openNpcDialogue.
  function _beginNpcConversation(rec, options = {}) {
    if (rec?.id) _lastNpcRec = rec;
    _dlgTraceSelection = null;
    _dlgTracePools.length = 0;
    const tree = _pickDialogueTree(rec, options);
    if (tree) {
      _markDialogueTreeHeard(rec, tree);
      _dlgTree    = tree;
      _dlgNodeMap = Object.fromEntries((tree.nodes || []).map(n => [n.id, n]));
      _dlgNpcRec  = rec;
      _dlgSeqStack = [];
      _dialogueLines   = [];
      _dialogueLineIdx = 0;
      _navigateDlgTo(tree.entryNode);
    } else {
      _dlgTree = null; _dlgNodeMap = null; _dlgNode = null; _dlgNpcRec = rec;
      hideChoiceButtons();
      _dialogueLines   = _npcDialogueLines(rec);
      _dialogueLineIdx = 0;
      _traceDialogue('fallback-lines', { node: null, more: { fallbackLines: _dialogueLines.slice(0, 12), note: 'No dialogue tree was eligible, so authored spoken lines (never bio/lore) are shown.' } });
      _setNpcDialogueText(_dialogueLines[0]);
      updateNpcDialoguePortrait(0);
    }
  }

  function advanceNpcDialogue() {
    if (_dlgNode?.type === 'visual') return; // Silent visual beats advance only on their authored timer, never from hidden Continue input.
    if (_npcDialogueTypeText) { stopNpcDialogueTypewriter(true); return; }
    // Cutscene Preview drives its own talk/choice stage sequence instead
    // of an authored dialogueTree — see game.js's "Cutscene Preview Mode".
    if (deps.getCutscenePreviewActive()) { deps.getCutscenePreviewAdvance()?.(); return; }
    if (_dlgTree) {
      if (_poolDialoguePages.length) { _setNpcDialogueText(_poolDialoguePages.shift(), _dlgNode); return; }
      _advanceDlgNode(); return;
    }
    _dialogueLineIdx++;
    if (_dialogueLineIdx >= _dialogueLines.length) { deps.closeNpcDialogue(); return; }
    _setNpcDialogueText(_dialogueLines[_dialogueLineIdx]);
    updateNpcDialoguePortrait(0);
  }

  function renderRelationshipHearts(rec) {
    if (!rec?.relationship) return '';
    const score = Number(getNpcDlgState(rec.id).favor) || 0;
    const clamped = Math.max(-5, Math.min(10, score));
    const completedSteps = Math.max(0, Math.min(15, Math.floor(clamped + 5))); // Used to map -5..+10 favor onto the 15 visible relationship-heart slots.
    const hearts = [];
    for (let index = 0; index < 15; index++) {
      if (index < completedSteps) hearts.push(index < 5 ? '💜' : '❤️');
      else if (index === completedSteps && completedSteps < 15) hearts.push('🩶');
      else hearts.push('🤍');
    }
    return hearts.join('');
  }

  // Clears the active conversation's flow state — called by game.js's
  // closeNpcDialogue (which owns ending a conversation, including the
  // camera/staging teardown this module doesn't touch).
  function resetDialogueState() {
    _clearDialogueVisualTimer(); // Cancels pending auto-advance before feature cleanup so Escape/Leave during a visual beat is final.
    _notifyDialogueNodeEnter(null, true); // Gives feature-owned presentation a deterministic cleanup point when dialogue closes early or normally.
    _dialogueLines = [];
    _dialogueLineIdx = 0;
    _poolDialoguePages = [];
    if (_dlgNpcRec || _dlgTree) _traceDialogue('closed', { node: null });
    _dlgTree = null; _dlgNodeMap = null; _dlgNode = null; _dlgNpcRec = null; _dlgSeqStack = [];
    _dlgTraceSelection = null;
  }

  // Primes flow state for one of game.js's synthetic pre-choice screens
  // (task turn-in / favor ask / shop-counter fast-path) — those screens
  // bypass the NPC's authored dialogue tree entirely, so this just points
  // _dlgNpcRec at the right NPC (for token resolution) and clears any
  // leftover tree/sequence state before renderDlgNode renders the
  // synthetic choice node itself.
  function beginSyntheticChoice(rec) {
    if (rec?.id) _lastNpcRec = rec;
    _dlgNpcRec = rec; _dlgTree = null; _dlgNodeMap = null; _dlgSeqStack = [];
    if (_traceActive()) _dlgTraceSelection = { mode: 'synthetic', source: 'game.js synthetic screen (task turn-in / favor / shop counter) — not an authored tree', reason: 'Built at runtime by openNpcDialogue, not from config', candidates: [] };
  }

  window.DialogueContent = {
    init,
    beginNpcConversation: _beginNpcConversation,
    renderDlgNode,
    renderRelationshipHearts,
    advanceNpcDialogue,
    updateNpcDialoguePortrait,
    loadNpcRelationships,
    npcRelationshipsSnapshot,
    npcFavorRescaleApplied: () => _favorRescaleApplied,
    recordNpcMemory,
    adjustNpcFavor,
    stopNpcDialogueTypewriter,
    hideChoiceButtons,
    dialogueSeatId,
    ownsWorldPortrait,
    npcRestingExpression: _npcRestingExpression,
    getNpcDlgState,
    resetDialogueState,
    beginSyntheticChoice,
    renderNpcDialoguePortrait: _renderNpcDialoguePortrait,
    // Also used directly by game.js's Cutscene Preview Mode, which reuses
    // this module's dialogue-box/choice-button rendering for its own
    // scripted talk/choice stages instead of an authored dialogueTree.
    setNpcDialogueText: _setNpcDialogueText,
    wowDrunkifyNpcSpeech: _wowDrunkifyNpcSpeech,
    fitDlgOptionLabel: _fitDlgOptionLabel,
    playSpeechTick: _playNpcDialogueLetterSfx,
    npcDlgState: _npcDlgState,
    npcBaseDispositions: _npcBaseDispositions,
    hasQueuedConversationTree: npcId => queuedConversationTrees.has(npcId),
    queueConversationTree,
    relatedNpcBonds, // Household/workplace ties for seating only; no cross-NPC Favor changes.
    registerTreeProvider,
    registerContextProvider,
    contextGreeting,
    registerActionHandler,
    registerNodeEnterHandler,
  };
})();
