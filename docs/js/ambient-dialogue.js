// Proximity-driven world dialogue: NPC chathead greetings, companion calls,
// and reusable crowd cheer/jeer hooks. Visuals are adapted from the stored
// HobunjiAmbientDialoguePreviewV2 reference without opening the main dialogue UI.
(() => {
  'use strict';

  const FONT = "'KhymeryyanRomanLetters+Numbers', 'DM Mono', monospace";
  const DEFAULTS = {
    enabled: true,
    greetingRadiusTiles: 2.6,
    greetingCooldownMs: 1300,
    durationMs: 4200,
    textWorldHeight: 0.28,
    chatheadWorldSize: 0.48,
    anchorLiftTiles: 0.18,
    friendGroups: [],
    npcNicknames: {},
    npcGreetings: {},
    weekdayGreetings: {}, // Optional shared, calendar-keyed proximity greeting lines.
    npcAlcoholOffers: {
      default: {
        acceptMode: 'always',
        acceptConditions: {},
        acceptLines: ['Gladly.', "Don't mind if I do.", 'Just one swig.'],
        refuseLines: ['No, thank you.', 'Not right now.'],
      },
    },
    greetingTemplates: ['{targetName}! Good to see you.', 'Hello, {targetName}!', 'Ah, {targetName} — there you are!'],
    companionTreasureLines: {
      'dabinggi-hound': ['Arf! Arf!', 'Rrruf!', 'Snff-snff… arf!'],
      'gar-wolf': ['Rrrrowf!', 'Awrf!', 'Snrrf…!'],
      'grehlr': ['Hrrrmm!', 'Mrrup!', 'Hrru-hrru!'],
      'drenkirra': ['Krrik-krrik!', 'Chrrup!', 'Tik-tik-tik!'],
      default: ['?!', 'Hrrm!', 'Snff-snff!'],
    },
    crowdLines: {
      cheer: ['Hooray!', 'Again!', 'Wonderful!', 'Bravo!'],
      jeer: ['Boo!', 'Oh, come on!', 'Was that it?', 'Try again!'],
    },
  };

  const state = {
    deps: null,
    dialogueDeps: null,
    settings: structuredCloneSafe(DEFAULTS),
    active: [],
    greeted: new Set(),
    proximity: new Map(),
    lastGreetingAt: 0,
    lastDay: null,
    ledgerKey: null,
    renderQueue: Promise.resolve(),
    lastFacingDebug: null, // Used by AmbientDialogue.getDebug and Pixel Probe to report the most recent greeting head-turn decision on mobile.
    lastAddressDebug: null, // Used by mobile debugging to inspect the last spoken nickname without browser devtools.
    lastBabySpeech: null, // Most recently rendered newborn babble, anchor and carry state, exposed to the existing mobile diagnostics.
  };

  const runtimeGreetings = new Map(); // Runtime child greeting pools survive async authored config loads without mutating canonical JSON.

  function structuredCloneSafe(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function mergeSettings(authored) {
    return {
      ...structuredCloneSafe(DEFAULTS),
      ...(authored || {}),
      companionTreasureLines: { ...DEFAULTS.companionTreasureLines, ...(authored?.companionTreasureLines || {}) },
      crowdLines: { ...DEFAULTS.crowdLines, ...(authored?.crowdLines || {}) },
      npcNicknames: { ...DEFAULTS.npcNicknames, ...(authored?.npcNicknames || {}) },
      npcGreetings: { ...DEFAULTS.npcGreetings, ...(authored?.npcGreetings || {}) },
      npcAlcoholOffers: {
        ...DEFAULTS.npcAlcoholOffers,
        ...(authored?.npcAlcoholOffers || {}),
        default: { ...DEFAULTS.npcAlcoholOffers.default, ...(authored?.npcAlcoholOffers?.default || {}) },
      },
    };
  }

  async function loadSettings() {
    try {
      const response = await fetch('config/dialogue/ambient-dialogue.json', { cache: 'no-store' }); // Fresh authored NPC greetings on next launch; one startup request, never per bubble.
      state.settings = mergeSettings(response.ok ? await response.json() : null);
    } catch (_) {
      state.settings = mergeSettings(null);
    }
    for (const [id, greetings] of runtimeGreetings) state.settings.npcGreetings[id] = greetings; // Newborn/toddler dynamic pools win even if their registration raced the async settings fetch.
    return structuredCloneSafe(state.settings);
  }

  // DialogueContent already owns every condition input used by its phrase-pool
  // selector. Capture that injected dependency bag once so ambient {targetName}
  // can consult the same nickname pools without duplicating those inputs in game.js.
  function installDialogueDependencyBridge() {
    const dialogue = window.DialogueContent;
    if (!dialogue?.init || dialogue.__ambientNicknameBridgeWrapped) return;
    const originalInit = dialogue.init; // Used to preserve DialogueContent's normal initialization after capturing the dependency bag.
    dialogue.init = function ambientAwareDialogueInit(injectedDeps) {
      state.dialogueDeps = injectedDeps;
      return originalInit.call(dialogue, injectedDeps);
    };
    dialogue.__ambientNicknameBridgeWrapped = true;
  }
  installDialogueDependencyBridge();

  function seededIndex(seed, length) {
    let hash = 2166136261;
    for (const ch of String(seed)) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619);
    return length ? (hash >>> 0) % length : 0;
  }

  function pick(lines, seed = Math.random()) {
    const list = Array.isArray(lines) && lines.length ? lines : ['…'];
    return list[seededIndex(seed, list.length)];
  }

  const WEEKDAY_EXCLUDED_TRIBES = new Set(['porakaneki', 'omgurku', 'baruhi', 'barbarian']); // Tribal identity markers, including the legacy Omgurku name.

  function excludesWeekdayGreeting(walker) {
    const rec = walker.rec; // Authored NPC roles/tags and generated walker flags both identify excluded speakers.
    if (state.settings.weekdayGreetingExcludedNpcIds?.includes(rec.id)) return true; // Named speakers whose authored voice or routine does not fit the generic workweek pool.
    if (rec.isChild || rec.role === 'child' || rec.tags?.includes('child')) return true;
    return !!(walker.isBarbarian || rec.isBarbarian || walker.isTribeHunter || walker.isPorakanekiHunter
      || WEEKDAY_EXCLUDED_TRIBES.has(walker.tribeId) || WEEKDAY_EXCLUDED_TRIBES.has(rec.tribeId)
      || WEEKDAY_EXCLUDED_TRIBES.has(rec.role)
      || WEEKDAY_EXCLUDED_TRIBES.has(String(rec.species || '').toLowerCase())
      || WEEKDAY_EXCLUDED_TRIBES.has(rec.appearance?.speciesId)
      || rec.tags?.some(tag => WEEKDAY_EXCLUDED_TRIBES.has(tag))
      || /^(?:porakaneki|omgurku|baruhi)(?:[_:-]|$)/i.test(String(rec.id || ''))); // Stable tribal IDs also cover generated residents before all record flags arrive.
  }

  function weekdayGreetingFor(walker, targetId, day) {
    const speakerId = walker?.rec?.id; // Stable speaker/day identity for the occasional weekday greeting.
    if (!speakerId || targetId !== 'player' || excludesWeekdayGreeting(walker) || window.RomanceSystem?.spouseDialogueFor?.(speakerId)?.greetings?.length) return null;
    const weekday = state.deps?.getWeekDay?.(day); // Uses the same authoritative in-game calendar as greeting placeholders.
    const lines = state.settings.weekdayGreetings?.[weekday]; // Only the current day's authored pool is eligible.
    if (!Array.isArray(lines) || !lines.length) return null;
    const seed = `weekday:${speakerId}:${day}`; // One deterministic opportunity per NPC per in-game day.
    if (seededIndex(seed, 4) !== 0) return null; // Roughly one quarter of ordinary player greetings; no extra scan or timer.
    const line = pick(lines, seed + ':line'); // Separate seed for variation within the eligible weekday.
    return typeof line === 'string' && line.trim() ? line : null;
  }

  function ambientVoiceFor(speakerId) {
    const id = speakerId === 'leaf' ? 'leaf' : /^porakaneki(?:[_:-]|$)/i.test(String(speakerId || '')) ? 'porakaneki' : null; // Existing NPC IDs distinguish the two authored voices, including generated tribal hunters.
    return id ? state.settings.voicePools?.[id] : null;
  }

  function greetingLinesFor(speakerId, targetId) {
    const spouseLines = targetId === 'player' ? window.RomanceSystem?.spouseDialogueFor?.(speakerId)?.greetings : null; // Only the player's married partner receives the post-wedding pool.
    if (spouseLines?.length) return spouseLines;
    const authored = state.settings.npcGreetings?.[speakerId];
    if (targetId === 'player' && authored?.player?.length) return authored.player;
    if (targetId !== 'player' && authored?.friends?.[targetId]?.length) return authored.friends[targetId];
    return ambientVoiceFor(speakerId)?.greetings || state.settings.greetingTemplates;
  }

  const PLAYER_GREETING_NAME_EXCEPTIONS = new Set([
    'father_hunundi_hodu',
    'teacup_unumanuk',
    'spearhead_unumanuk',
    'jubmir',
  ]); // Used to preserve familiar/protective forms of address below +1 favor for the four authored exceptions.

  function playerGreetingFavor(walker) {
    return Number(window.DialogueContent?.getNpcDlgState?.(walker?.rec?.id)?.favor) || 0;
  }

  function playerGreetingSpeciesId() {
    return state.dialogueDeps?.getPlayerData?.()?.appearance?.speciesId
      || state.deps?.getPlayerSpecies?.()
      || '';
  }

  function playerGreetingPolicy(walker) {
    const npcId = walker?.rec?.id; // Used to apply the two NPC-specific greeting thresholds and the four actual-name exceptions in one event-time lookup.
    const favor = playerGreetingFavor(walker); // Used for both greeting eligibility and actual-name eligibility so favor is not fetched twice.
    if (window.RomanceSystem?.spouseDialogueFor?.(npcId) || window.SpouseSocialLife?.relationshipFor?.(npcId)) return { allowed: true, mayUseActualName: true }; // Married-in relatives may address the player by name regardless of their old Favor.
    const playerSpeciesId = npcId === 'kinami_kunji' ? playerGreetingSpeciesId() : ''; // Used only for Kinami's Mao'ao exception, avoiding a species lookup for every other NPC.
    let allowed = true; // Used by tryGreeting to decide whether this already-dwelled proximity entry may actually fire.
    if (npcId === 'takua_ao_hakaru') allowed = favor >= 1;
    else if (npcId === 'kinami_kunji' && playerSpeciesId !== 'mao-ao') allowed = favor >= 2;
    return {
      allowed,
      mayUseActualName: PLAYER_GREETING_NAME_EXCEPTIONS.has(npcId) || favor >= 1,
    };
  }

  function omitGreetingTargetName(source) {
    const stripped = String(source || '') // Used to preserve the authored greeting while removing only the player-name placeholder and punctuation it leaves behind.
      .replace(/,\s*\{targetName\}/g, '')
      .replace(/\{targetName\}/g, '')
      .replace(/\s+([,.;:!?])/g, '$1')
      .replace(/,\s*([.!?])/g, '$1')
      .replace(/^\s*[,.;:!?—–-]+\s*/, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    return stripped || 'Hello!';
  }

  function configuredPlayerGreetingName() {
    return state.dialogueDeps?.getPlayerData?.()?.nickname
      || state.deps?.getPlayerName?.()
      || '';
  }

  function rewriteResolvedGreetingTargetName(source, currentName, replacementName = '') {
    const name = String(currentName || '').trim(); // Used to identify the already-resolved player name embedded by request call-over generators.
    if (!name) return String(source || '').trim();
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); // Used to match the actual name literally even when it contains regular-expression punctuation.
    const templated = String(source || '').replace(new RegExp(escapedName, 'gi'), '{targetName}'); // Used to convert the baked-in actual name back into the shared greeting placeholder.
    const replacement = String(replacementName || '').trim(); // Used to preserve an NPC-specific nickname below +1 when one exists.
    return replacement ? templated.replace(/\{targetName\}/g, replacement) : omitGreetingTargetName(templated);
  }

  function templateLine(targetName, speakerId, targetId, day, options = {}) {
    const values = {
      targetName: String(targetName || 'friend'),
      weekDay: String(state.deps?.getWeekDay?.(day) || 'day'),
      dayPart: String(state.deps?.getDayPart?.() || 'day'),
    }; // Used here and by diagnostics to resolve every supported greeting placeholder.
    const pickedSource = options.weekdayLine || pick(greetingLinesFor(speakerId, targetId), `${speakerId}:${targetId}:${day}`); // Used as the unchanged authored greeting before optional low-favor name removal.
    const source = options.omitTargetName ? omitGreetingTargetName(pickedSource) : pickedSource; // Used for placeholder diagnostics and final greeting interpolation.
    const unresolved = [...source.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)]
      .map(match => match[1]).filter(key => !(key in values));
    if (unresolved.length) state.deps?.debugLog?.(`[ambient-dialogue] Unknown placeholder(s) for ${speakerId}: ${[...new Set(unresolved)].join(', ')}`, 'warn');
    const standardGreeting = source.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (token, key) => key in values ? values[key] : token);
    const line = targetId === 'player' && options.walker?.rec
      ? window.DialogueContent?.contextGreeting?.(options.walker.rec, { standardGreeting, targetName: values.targetName, day, omitTargetName: !!options.omitTargetName }) || standardGreeting
      : standardGreeting; // Context providers still override weekday greetings.
    if (options.selection) options.selection.weekday = !!options.weekdayLine && line === standardGreeting; // Tracks the source after interpolation.
    return line;
  }

  function friendSetFor(npcId) {
    const set = new Set();
    for (const group of state.settings.friendGroups || []) {
      if (!Array.isArray(group) || !group.includes(npcId)) continue;
      group.forEach(id => { if (id !== npcId) set.add(id); });
    }
    Object.keys(state.settings.npcGreetings?.[npcId]?.friends || {}).forEach(id => set.add(id));
    for (const id of window.NpcSocialSeating?.relatedIds?.(npcId) || []) set.add(id);
    return set;
  }

  function firstNameWord(name) {
    return String(name || '').trim().split(/\s+/)[0] || 'friend';
  }

  function dialogueWorldStateFor(rec, walker) {
    const deps = state.dialogueDeps;
    const dlgState = window.DialogueContent?.getNpcDlgState?.(rec?.id) || {};
    const scheduleTarget = walker?.currentScheduleTarget || null; // Used so nickname station conditions see the ambient speaker's station rather than an inactive dialogue walker.
    return {
      weekdays: deps?.currentWeekdayName?.(),
      seasons: deps?.currentSeason?.()?.name,
      weather: deps?.calendar?.weather,
      timesOfDay: deps?.fishingTimeOfDay?.(),
      encounter: (dlgState.heardTrees || []).length ? 'returning' : 'first',
      maps: deps?.getCurrentArea?.(),
      stations: scheduleTarget ? (deps?.normalizeStationLabel?.(scheduleTarget.label) || '') : '',
      playerSpecies: deps?.getPlayerData?.()?.appearance?.speciesId || '',
      relationship: dlgState.favor ?? 0,
    };
  }

  function nicknamePoolFor(rec) {
    return (rec?.phrasePools || []).find(pool => {
      const label = `${pool?.id || ''} ${pool?.name || ''}`; // Used to recognize the per-NPC "Nicknames" phrase pool authored by the main Dialogue Editor.
      return /(?:^|[\s_-])nicknames?(?:$|[\s_-])/i.test(label);
    }) || null;
  }

  function pickConditionedPoolEntry(pool, rec, walker) {
    if (!pool?.entries?.length || !window.ConditionRegistry?.pickBestEntry) return null;
    const dlgState = window.DialogueContent?.getNpcDlgState?.(rec?.id) || {};
    return window.ConditionRegistry.pickBestEntry(
      pool.entries,
      dialogueWorldStateFor(rec, walker),
      dlgState.heardPoolEntries || []
    );
  }

  function resolveDialogueNicknameTokens(text, rec, walker, depth = 0) {
    const deps = state.dialogueDeps;
    const player = deps?.getPlayerData?.() || null;
    const playerName = player?.nickname || state.deps?.getPlayerName?.() || 'Farmer';
    const gender = player?.appearance?.gender || 'male';
    const pr1 = gender === 'female' ? 'she' : gender === 'neutral' ? 'they' : 'he';
    const pr2 = gender === 'female' ? 'her' : gender === 'neutral' ? 'them' : 'him';
    const pr3 = gender === 'female' ? 'her' : gender === 'neutral' ? 'their' : 'his';
    const prSelf = gender === 'female' ? 'herself' : gender === 'neutral' ? 'themself' : 'himself';
    const vowels = new Set('aeiouAEIOU');
    let firstL2V1 = '';
    for (const ch of playerName) { firstL2V1 += ch; if (vowels.has(ch)) break; }
    const dlgState = window.DialogueContent?.getNpcDlgState?.(rec?.id) || {};
    const playerNickname = window.CharacterNicknames?.addressPlayer?.(playerName, rec?.id, { favor: dlgState.favor, gender }) || playerName; // Relationship nickname for the generic token; authored overrides remain local.
    const localNickname = window.CharacterNicknames?.addressPlayer?.(playerName, rec?.id, { favor: dlgState.favor, customNickname: dlgState.localNickname, gender })
      || window.RomanceSystem?.spouseDialogueFor?.(rec?.id)?.nickname || dlgState.localNickname || playerName; // Same player form of address as normal conversations.
    let out = String(text || '')
      .replace(/\{\{npcName\}\}/g, rec?.name || '')
      .replace(/\{\{playerName\}\}/g, playerName)
      .replace(/\{\{playerNickname\}\}/g, playerNickname)
      .replace(/\{\{playerLocalNickname\}\}/g, localNickname)
      .replace(/\{\{playerPronoun1\}\}/g, pr1)
      .replace(/\{\{playerPronoun2\}\}/g, pr2)
      .replace(/\{\{playerPronoun3\}\}/g, pr3)
      .replace(/\{\{playerPronounSelf\}\}/g, prSelf)
      .replace(/\{\{playerFirstL2V1\}\}/g, firstL2V1)
      .replace(/\{\{role\}\}/g, rec?.role || '')
      .replace(/\{\{npcSpecies\}\}/g, rec?.appearance?.speciesId || rec?.species || '')
      .replace(/\{\{playerSpecies\}\}/g, player?.appearance?.speciesId || '');
    if (depth < 4) {
      out = out.replace(/\{\{pool:([^}]+)\}\}/g, (_token, poolId) => {
        const nested = (rec?.phrasePools || []).find(pool => pool.id === poolId.trim() || pool.name === poolId.trim());
        const entry = pickConditionedPoolEntry(nested, rec, walker);
        return entry ? resolveDialogueNicknameTokens(entry.text, rec, walker, depth + 1) : '';
      });
    }
    return out;
  }

  function configuredPlayerGender() {
    return state.dialogueDeps?.getPlayerData?.()?.appearance?.gender || window.__hobunjiPlayerProfile?.appearance?.gender || 'female'; // Target player gender used by world greetings and saved-date forms.
  }

  function conditionedPlayerNicknameFor(walker) {
    const rec = walker?.rec; // Used to find this NPC's conditioned Nicknames phrase pool.
    const parentTitle = window.RomanceFamily?.parentTitleFor?.(rec?.id, 'player'); // The player's own children say Mama/Papa at any favor.
    if (parentTitle) return parentTitle;
    const intimateNickname = window.CharacterNicknames?.isAffectionateSpeaker?.(rec?.id)
      ? window.CharacterNicknames.forRelationship(configuredPlayerGreetingName(), 'affectionate', configuredPlayerGender()) : null; // Most recent date and spouse outrank conditioned address pools.
    if (intimateNickname) return intimateNickname;
    const spouseNickname = window.RomanceSystem?.spouseDialogueFor?.(rec?.id)?.nickname; // Legacy fallback when the nickname module has not loaded.
    if (spouseNickname) return spouseNickname;
    const pool = nicknamePoolFor(rec); // Used to preserve authored/conditioned nicknames even when the actual player name is relationship-gated.
    const entry = pickConditionedPoolEntry(pool, rec, walker); // Used to choose the same context-sensitive nickname normal ambient greetings already use.
    if (entry) {
      const resolved = resolveDialogueNicknameTokens(entry.text, rec, walker).trim(); // Used as the low-favor form of address when the nickname pool supplies one.
      if (resolved) return resolved;
    }
    const localNickname = String(window.DialogueContent?.getNpcDlgState?.(rec?.id)?.localNickname || '').trim(); // Used to preserve a dialogue-assigned NPC-specific nickname even without a matching pool entry.
    const actualName = configuredPlayerGreetingName(); // Used only to avoid treating the player's ordinary configured name as an NPC-specific nickname.
    return localNickname && localNickname !== actualName ? localNickname : '';
  }

  function playerNicknameFor(walker) {
    const special = conditionedPlayerNicknameFor(walker); // Preserves authored terms and the spouse/last-date affectionate form.
    if (special) return special;
    const full = configuredPlayerGreetingName() || 'neighbor'; // Actual player name used only when ordinary greeting policy allows it.
    return window.CharacterNicknames?.addressPlayer?.(full, walker?.rec?.id, { favor: playerGreetingFavor(walker), gender: configuredPlayerGender() }) || full;
  }

  function resolveTargetName(walker, target) {
    if (target?.id === 'player') return playerNicknameFor(walker);
    const speakerId = walker?.rec?.id; // Directional NPC-NPC relation source.
    const targetId = target?.id; // Directional nickname and social-graph lookup key.
    const authored = state.settings.npcNicknames?.[speakerId]?.[targetId]; // Family/personal names such as Dad, Mom, Sis and Tak always win.
    if (String(authored || '').trim()) return String(authored).trim();
    const parentTitle = window.RomanceFamily?.parentTitleFor?.(speakerId, targetId); // Runtime-born children cannot appear in the authored nickname table.
    if (parentTitle) return parentTitle;
    const name = firstNameWord(target?.name); // Neutral NPC greeting retains its previous given-name behavior.
    if (/^(?:Father|Eldress)\s+\S/i.test(String(target?.name || '').trim())) return name; // Honorifics are titles, not syllables: Namu'i still calls Father Hunundi 'Father'.
    const bond = window.CharacterNicknames?.npcBond?.(speakerId, targetId); // Canonical social relationship tags also cover partners who do not share a greeting group.
    const relationship = bond === 'partner' ? 'affectionate' : (bond === 'friend' || friendSetFor(speakerId).has(targetId) ? 'friend' : 'other');
    const targetGender = target?.rec?.appearance?.gender || target?.rec?.avatarEditor?.rawExport?.appearance?.gender
      || target?.rec?.gender || target?.gender || 'female'; // Gender of the NPC being addressed, not the speaking walker.
    return window.CharacterNicknames?.forRelationship?.(name, relationship, targetGender) || name;
  }

  // Off-screen follow tuning for chatheads directed at the player: how far
  // into the frustum a point must sit to count as "on camera" again, how
  // close to the true edge the off-screen indicator is pinned, and how fast
  // the displayed position/scale eases toward wherever it currently belongs.
  const EDGE_ON_SCREEN_MARGIN = 0.92;
  const EDGE_PIN_MARGIN = 0.86;
  const EDGE_MIN_MARGIN = 0.22; // floor so a long text bubble can't invert/collapse the pin margin
  const EDGE_LERP_SPEED = 7;
  // Fixed camera-relative depth for the off-screen "locked" spot — deliberately
  // NOT tied to the speaker's real distance. A constant depth (with the
  // bubble's own world-space size already fixed) makes its on-screen size and
  // position fully deterministic, like a real screen-space HUD icon, and the
  // easing of world position from the true anchor's own depth down to this
  // fixed one is what reads as the bubble collapsing out of 3D into a flat
  // 2D marker (and expanding back out of it when the speaker returns to view).
  const EDGE_LOCK_DEPTH = 3;
  const EDGE_SCALE = 0.6; // how much smaller the whole chathead+text bubble renders while pinned off-screen

  // Reports whether `anchor` is inside the camera's frustum (with margin);
  // when it isn't, also hands back the camera-relative vector to it so the
  // caller can work out which screen edge is closest without projecting twice.
  function cameraVisibility(anchor, camera) {
    const THREE = state.deps.THREE;
    const toAnchor = anchor.clone().sub(camera.position);
    const forward = camera.getWorldDirection(new THREE.Vector3());
    if (toAnchor.dot(forward) > 0.1) {
      const ndc = anchor.clone().project(camera);
      if (Math.abs(ndc.x) <= EDGE_ON_SCREEN_MARGIN && Math.abs(ndc.y) <= EDGE_ON_SCREEN_MARGIN && ndc.z < 1) {
        return { onScreen: true };
      }
    }
    return { onScreen: false, toAnchor };
  }

  // Persistent HUD chrome the screen-locked marker must never sit under.
  // Measured live (rather than hand-guessed as fixed margins) so it tracks
  // the game's actual responsive layout and only reserves space for pieces
  // that are currently laid out and visible. Every piece of this game's
  // persistent chrome sits in a horizontal band pinned to the top or bottom
  // of the screen (never a left/right column), so exclusion is modeled as
  // two bands rather than a general per-edge inset — that avoids a wide,
  // short top element (like the status bar) getting misread as needing its
  // whole column blocked all the way down the screen.
  const UI_SAFE_SELECTORS = ['#statusBar', '#navigationCompass', '#buffBar', '#menuBtn', '#farmEditBtn', '#devSpawnBtn', '#actionPrompt'];
  const UI_SAFE_REFRESH_MS = 400;
  let _uiSafeBox = null;

  // Unions the top-band and bottom-band footprint of every currently-visible
  // chrome element into one measurement, cached briefly since
  // getBoundingClientRect forces layout and this chrome barely ever moves
  // frame-to-frame.
  function uiSafeNdcBox(now) {
    if (_uiSafeBox && now - _uiSafeBox.atMs < UI_SAFE_REFRESH_MS) return _uiSafeBox;
    const vh = window.innerHeight;
    let topSafePx = 0, bottomSafePx = vh;
    for (const selector of UI_SAFE_SELECTORS) {
      const el = document.querySelector(selector);
      if (!el) continue;
      const style = getComputedStyle(el);
      if (style.display === 'none' || parseFloat(style.opacity || '1') < 0.05) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      // Whichever half of the screen this element's center falls in is the
      // band it's reserving; only that band's boundary needs to move.
      if ((rect.top + rect.bottom) / 2 < vh / 2) topSafePx = Math.max(topSafePx, rect.bottom);
      else bottomSafePx = Math.min(bottomSafePx, rect.top);
    }
    const pad = 0.02; // small breathing room past the measured chrome, in NDC
    _uiSafeBox = {
      atMs: now,
      top: 1 - 2 * (topSafePx / vh) - pad,
      bottom: -1 + 2 * ((vh - bottomSafePx) / vh) + pad,
      left: -1 + pad,
      right: 1 - pad,
    };
    return _uiSafeBox;
  }

  // Finds the screen-locked point closest to the direction the camera would
  // need to turn to actually see the speaker. Sits at a fixed depth (see
  // EDGE_LOCK_DEPTH) so its screen position and size are fully deterministic,
  // inset first by the bubble's own half-width/half-height (at its off-screen
  // render scale) so the whole bubble — chathead included — stays inside the
  // frustum, then clamped again against the game's actual HUD chrome so nothing
  // ever renders underneath it.
  function screenEdgePoint(camera, toAnchor, bubbleHalfWidth, bubbleHalfHeight, now) {
    const THREE = state.deps.THREE;
    const localDir = toAnchor.clone().normalize().applyQuaternion(camera.quaternion.clone().invert());
    const yaw = Math.atan2(localDir.x, -localDir.z);
    const pitch = Math.atan2(localDir.y, -localDir.z);
    const halfVFov = THREE.MathUtils.degToRad(camera.fov) / 2;
    const halfHFov = Math.atan(Math.tan(halfVFov) * camera.aspect);
    const depth = EDGE_LOCK_DEPTH;
    const angularHalfWidth = (bubbleHalfWidth * EDGE_SCALE / depth) / Math.tan(halfHFov);
    const angularHalfHeight = (bubbleHalfHeight * EDGE_SCALE / depth) / Math.tan(halfVFov);
    const marginX = Math.max(EDGE_MIN_MARGIN, EDGE_PIN_MARGIN - angularHalfWidth);
    const marginY = Math.max(EDGE_MIN_MARGIN, EDGE_PIN_MARGIN - angularHalfHeight);
    const sxRaw = yaw / halfHFov;
    const syRaw = pitch / halfVFov;
    const pinScale = Math.min(marginX / Math.max(Math.abs(sxRaw), 1e-6), marginY / Math.max(Math.abs(syRaw), 1e-6));
    let sx = sxRaw * pinScale;
    let sy = syRaw * pinScale;
    const safe = uiSafeNdcBox(now);
    const safeMinX = safe.left + angularHalfWidth, safeMaxX = safe.right - angularHalfWidth;
    const safeMinY = safe.bottom + angularHalfHeight, safeMaxY = safe.top - angularHalfHeight;
    if (safeMaxX >= safeMinX) sx = THREE.MathUtils.clamp(sx, safeMinX, safeMaxX);
    if (safeMaxY >= safeMinY) sy = THREE.MathUtils.clamp(sy, safeMinY, safeMaxY);
    const local = new THREE.Vector3(sx * Math.tan(halfHFov) * depth, sy * Math.tan(halfVFov) * depth, -depth);
    return local.applyMatrix4(camera.matrixWorld);
  }

  function anchorFor(root) {
    const THREE = state.deps?.THREE;
    if (!THREE || !root) return null;
    root.updateWorldMatrix?.(true, true);
    const box = new THREE.Box3().setFromObject(root);
    if (box.isEmpty()) {
      const fallback = new THREE.Vector3();
      root.getWorldPosition?.(fallback);
      fallback.y += 1.1;
      return fallback;
    }
    const center = box.getCenter(new THREE.Vector3());
    center.y = box.max.y + state.settings.anchorLiftTiles;
    return center;
  }

  function canvasTexture(canvas) {
    const THREE = state.deps.THREE;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    return texture;
  }

  // Premeasure whole words once so syllable-by-syllable typewriter reveals
  // keep their original layout instead of causing a reflow on every tick.
  function wrappedTextRanges(context, text, maxWidthPx = 950, preserveLineBreaks = false) {
    if (preserveLineBreaks && text.includes('\n')) {
      let offset = 0; // Map each verse line's local word-wrap spans back into the original complete couplet.
      return text.split('\n').flatMap(line => {
        const spans = wrappedTextRanges(context, line, maxWidthPx).map(span=>({start:span.start+offset,end:span.end+offset}));
        offset += line.length+1;
        return spans;
      });
    }
    const words = [...String(text).matchAll(/\S+/g)]; // Word offsets are retained for drawing each partial line.
    if (!words.length) return [{ start: 0, end: 0 }];
    const lines = []; // Original-text spans used by the canvas renderer during each reveal.
    let start = words[0].index; // Index of the first word on the current line.
    let end = start + words[0][0].length; // Last character of the last word that fits.
    for (let index = 1; index < words.length; index++) {
      const nextEnd = words[index].index + words[index][0].length; // Candidate width including the next word.
      if (context.measureText(text.slice(start, nextEnd)).width > maxWidthPx) {
        lines.push({ start, end });
        start = words[index].index;
      }
      end = nextEnd;
    }
    lines.push({ start, end });
    return lines;
  }

  function textPlane(text, preserveLineBreaks = false) {
    const THREE = state.deps.THREE;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    const fontPx = 58;
    const singleLineHeight = 92; // Keeps existing text size unchanged for both short and wrapped dialogue.
    const lineAdvance = 76; // Adds space for additional lines without shrinking the font.
    context.font = `400 ${fontPx}px ${FONT}`;
    const lines = wrappedTextRanges(context, text, 950, preserveLineBreaks); // Fixed wrap positions for the entire typewriter event.
    const longest = Math.max(...lines.map(line => context.measureText(text.slice(line.start, line.end)).width)); // Canvas fits the longest wrapped line.
    canvas.width = Math.max(128, Math.ceil(longest + 30));
    canvas.height = singleLineHeight + (lines.length - 1) * lineAdvance;
    const texture = canvasTexture(canvas);
    const geometry = new THREE.PlaneGeometry(canvas.width / singleLineHeight, canvas.height / singleLineHeight);
    const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false, fog: false, side: THREE.DoubleSide });
    const plane = new THREE.Mesh(geometry, material);
    plane.renderOrder = 1210;
    plane.frustumCulled = false;
    return { canvas, context, texture, geometry, material, plane, fontPx, lines, lineAdvance };
  }

  function drawRevealedText(event, visibleText, completeText) {
    drawText(event, visibleText);
    if (event.directedAtPlayer && visibleText === completeText) window.CompendiumDiscovery?.dialogue?.(completeText);
  }

  function drawText(event, visibleText) {
    if (event.textPart.disposed) return; // Never touch a texture whose disposal is already queued.
    const { canvas, context, fontPx, text, lines, lineAdvance } = event.textPart;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.font = `400 ${fontPx}px ${FONT}`;
    context.textAlign = 'left';
    context.textBaseline = 'middle';
    context.lineJoin = 'round';
    context.lineWidth = 8;
    context.strokeStyle = '#000';
    context.fillStyle = event.tone === 'jeer' ? '#ffb4a8' : event.tone === 'cheer' ? '#ffe68b' : event.tone === 'quest' ? '#c9a0ff' : '#fff6be';
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]; // Span into the original text, not a reflowed partial string.
      const shown = visibleText.slice(line.start, line.end); // Empty until the corresponding syllables are revealed.
      const y = canvas.height / 2 + (index - (lines.length - 1) / 2) * lineAdvance; // Vertical center for every wrapped line.
      context.strokeText(shown, 15, y);
      context.fillText(shown, 15, y);
    }
    event.textPart.texture.needsUpdate = true;
    event.visibleChars = visibleText.length;
    event.textPart.plane.visible = visibleText.length > 0;
    event.textPart.plane.userData.fullText = text; // Mobile Pixel Probe/debug inspection hook.
  }

  function makeHeadPart() {
    const THREE = state.deps.THREE;
    const canvas = document.createElement('canvas');
    canvas.width = 200;
    canvas.height = 200;
    const texture = canvasTexture(canvas);
    const geometry = new THREE.PlaneGeometry(1, 1);
    const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false, fog: false, side: THREE.DoubleSide });
    const plane = new THREE.Mesh(geometry, material);
    plane.renderOrder = 1211;
    plane.frustumCulled = false;
    return { canvas, texture, geometry, material, plane, nextFrameAt: 0, busy: false };
  }

  function portraitBounds(canvas) {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    const width = canvas.width, height = canvas.height;
    const pixels = context.getImageData(0, 0, width, height).data;
    let minX = width, minY = height, maxX = -1, maxY = -1;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (pixels[(y * width + x) * 4 + 3] < 8) continue;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    }
    return maxX < 0 ? { x: 0, y: 0, width, height }
      : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
  }

  function buildChatheadProfile(profile) {
    if (!profile?.fighter) return profile;
    return {
      ...profile,
      fighter: {
        ...profile.fighter,
        id: `ambient-head-only:${profile.fighter.id || 'fighter'}`,
        headUrl: String(profile.fighter.headUrl || '').replace(/([^/]+)$/, './$1'),
        bodyLayers: [],
      },
      torsoCosmetic: null,
      armCosmetic: null,
    };
  }

  function revealSchedule(text) {
    const cfg = window.SCRATCHBONES_CONFIG?.game?.npcDialogue?.text?.typewriter || {};
    if (cfg.enabled === false) return [];
    return window.DialogueSpeechCadence?.buildSchedule(text, cfg) || [];
  }

  // Remove from the scene immediately, but defer GPU disposal by two frames
  // (plus WebGPU queue completion when reachable): disposing a 200x200
  // chathead texture while its last submission is still in flight makes
  // WebGPU report a destroyed texture. Runs once per bubble end, never
  // per frame, so the closures below are not frame-loop allocations.
  function disposePart(part) {
    if (!part || part.disposed) return;
    part.disposed = true; // Guards needsUpdate/draw paths racing this disposal.
    part.plane.parent?.remove(part.plane);
    const release = () => {
      part.geometry.dispose();
      part.material.dispose();
      part.texture.dispose();
    };
    const afterFrames = (framesLeft) => {
      if (framesLeft <= 0) {
        const queue = window.__hobunjiGameRenderer?.backend?.device?.queue;
        if (queue?.onSubmittedWorkDone) queue.onSubmittedWorkDone().then(release, release);
        else release();
        return;
      }
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => afterFrames(framesLeft - 1));
      else setTimeout(() => afterFrames(framesLeft - 1), 17);
    };
    afterFrames(2);
  }

  function playerHeadMaxYawRad() {
    const sharedMaxDeg = Number(window.PlayerBodyTransformComposer?.getHeadMaxYawDeg?.()); // Shared player physical neck limit keeps ambient NPC greetings on the same yaw cap.
    const maxDeg = Number.isFinite(sharedMaxDeg) ? sharedMaxDeg : 65; // Fallback preserves the player's current authored limit if the combat module has not loaded yet.
    return maxDeg * Math.PI / 180;
  }

  function shortestYawDelta(targetYaw, currentYaw) {
    const delta = targetYaw - currentYaw; // Raw body-relative target difference is wrapped below so turning across ±PI takes the short path.
    return Math.atan2(Math.sin(delta), Math.cos(delta));
  }

  // Dialogue staging and an authored station lookAt (game.js's
  // _applyNpcAmbientLook) both own the NPC's neck while active; a greeting
  // glance must never fight them for it, nor zero it when it ends.
  function greetingMayOwnNeck(walker) {
    const participant = 'npc:' + String(walker?.rec?.id || 'unknown'); // Shared actor identity for paired and scripted gaze locks.
    const compositor = window.ActorRigCompositor;
    return !state.deps?.isDialogueOpen?.() && !walker?._ambientLookActive
      && !window.CharacterActionLocks?.isLocked?.(participant,'head')
      && !window.CharacterActionLocks?.isLocked?.(participant,'pose')
      && !walker?.neckJoint?.userData?.maskboundHeadtakerNeckControlled
      && (!compositor || !walker?.neckJoint?.quaternion || compositor.canWriteSolvedTransform(walker.neckJoint,'quaternion'));
  }

  function applyGreetingHeadTurn(walker, targetPosition) {
    if (!greetingMayOwnNeck(walker)) return false;
    const neckJoint = walker?.neckJoint; // Existing NPC neck bone is the only transform ambient player greetings are allowed to steer.
    if (!neckJoint?.rotation || !walker?.root?.position || !targetPosition) return false;
    const dx = Number(targetPosition.x) - Number(walker.root.position.x); // Horizontal target delta drives the same +Z-forward yaw convention as normal NPC facing.
    const dz = Number(targetPosition.z) - Number(walker.root.position.z); // Depth target delta pairs with dx for world-space greeting direction.
    if (!Number.isFinite(dx) || !Number.isFinite(dz) || (Math.abs(dx) < 1e-6 && Math.abs(dz) < 1e-6)) return false;
    const targetYaw = -Math.atan2(dz, dx) + Math.PI / 2; // World yaw toward the greeting target without mutating walker/body facing.
    const bodyYaw = Number.isFinite(Number(walker.rot)) ? Number(walker.rot) : (Number(walker.root.rotation?.y) || 0); // Current locomotion/seat yaw stays authoritative while the head turns independently.
    const requestedYaw = shortestYawDelta(targetYaw, bodyYaw); // Unclamped local neck yaw is retained for diagnostics and the shared-limit decision.
    const maxYaw = playerHeadMaxYawRad(); // Same ±65° physical yaw limit currently used by the player's ordinary head turn.
    const renderedYaw = Math.max(-maxYaw, Math.min(maxYaw, requestedYaw)); // Keep a directed greeting on its target through the camera deadzone.
    const compositor = window.ActorRigCompositor;
    if (compositor && neckJoint.quaternion) { if (!compositor.setSolvedEulerAxes(neckJoint,undefined,renderedYaw)) return false; }
    else neckJoint.rotation.y = renderedYaw;
    state.lastFacingDebug = {
      speakerId: String(walker.rec?.id || ''),
      mode: 'head',
      bodyYawDeg: bodyYaw * 180 / Math.PI,
      targetYawDeg: targetYaw * 180 / Math.PI,
      requestedYawDeg: requestedYaw * 180 / Math.PI,
      renderedYawDeg: renderedYaw * 180 / Math.PI,
      maxYawDeg: maxYaw * 180 / Math.PI,
      seated: !!walker._seatedStationKey || String(walker.currentScheduleTarget?.pose || '').toLowerCase() === 'sit',
    }; // Mobile-copyable snapshot distinguishes walking versus seated greeting head turns.
    return true;
  }

  function releaseGreetingHeadTurn(event) {
    const neckJoint = event?.faceMode === 'head' && event.ownsNeck ? event.faceWalker?.neckJoint : null; // Only a greeting that still owns the neck may clear the channel it authored.
    if (neckJoint?.rotation && greetingMayOwnNeck(event.faceWalker)) {
      const compositor = window.ActorRigCompositor;
      if (compositor && neckJoint.quaternion) compositor.setSolvedEulerAxes(neckJoint,undefined,0);
      else neckJoint.rotation.y = 0;
    }
  }

  function releaseSocialListener(event) {
    const listener=event.listenWalker;
    if (!event.ownsListener || !greetingMayOwnNeck(listener)) return;
    const neck=listener.neckJoint;
    if (!neck?.rotation) return;
    if (window.ActorRigCompositor && neck.quaternion) window.ActorRigCompositor.setSolvedEulerAxes(neck,0,0);
    else {neck.rotation.x=0;neck.rotation.y=0;}
    event.ownsListener=false;
  }
  function updateSocialListener(event,now) {
    const listener=event.listenWalker, source=event.faceWalker;
    if (!listener || !source || !greetingAvailable(listener) || listener.area!==source.area || listener.state!=='idle'
        || !greetingMayOwnNeck(listener) || state.active.some(e=>e!==event&&e.speakerId===listener.rec.id)) {
      releaseSocialListener(event);return;
    }
    if (!applyGreetingHeadTurn(listener,source.root.position)) return;
    event.ownsListener=true;
    // One small acknowledgment near the middle of an actual speaking turn.
    const progress=(now-event.startedAt)/event.durationMs;
    const wave=Math.max(0,1-Math.abs(progress-.58)/.12);
    const pitch=.12*Math.sin(wave*Math.PI/2);
    const neck=listener.neckJoint;
    if (window.ActorRigCompositor && neck.quaternion) window.ActorRigCompositor.setSolvedEulerAxes(neck,pitch,undefined);
    else neck.rotation.x=pitch;
  }

  function dispose(event) {
    releaseGreetingHeadTurn(event);
    releaseSocialListener(event);
    for (const timer of event.cadenceTimers || []) clearTimeout(timer);
    event.group.parent?.remove(event.group);
    disposePart(event.textPart);
    if (event.headPart) disposePart(event.headPart);
  }

  // Crops sourceCanvas down to its visible-pixel bounding box (padded) and
  // scales that into a square drawn onto targetContext — the composite step
  // shared by the world chathead bubble (renderChathead, below) and any 2D
  // DOM chathead icon (renderChatheadImage, exported — see its own use in
  // js/relationships-panel.js). Returns the bounds actually used.
  function compositeChatheadSquare(sourceCanvas, targetContext, size, padding = 7, knownBounds = null) {
    targetContext.clearRect(0, 0, size, size);
    targetContext.imageSmoothingEnabled = false;
    const bounds = knownBounds || portraitBounds(sourceCanvas);
    const sourceSize = sourceCanvas.width;
    const sx = Math.max(0, bounds.x - padding), sy = Math.max(0, bounds.y - padding);
    const sw = Math.min(sourceSize - sx, bounds.width + padding * 2);
    const sh = Math.min(sourceSize - sy, bounds.height + padding * 2);
    const drawableSize = size * 0.96;
    const scale = Math.min(drawableSize / sw, drawableSize / sh);
    const dw = sw * scale, dh = sh * scale;
    targetContext.drawImage(sourceCanvas, sx, sy, sw, sh, (size - dw) / 2, (size - dh) / 2, dw, dh);
    return bounds;
  }

  function renderChathead(event, now, force = false) {
    if (!event.headPart || event.headPart.disposed || !event.profile || event.headPart.busy || (!force && now < event.headPart.nextFrameAt)) return;
    const source = event.headSource || (event.headSource = Object.assign(document.createElement('canvas'), { width: 200, height: 200 }));
    event.headPart.busy = true;
    const portraitFps = Math.max(1, Number(window.SCRATCHBONES_CONFIG?.game?.npcDialogue?.portrait?.maxFps) || 30);
    event.headPart.nextFrameAt = now + 1000 / portraitFps;
    state.renderQueue = state.renderQueue.then(async () => {
      await window.NpcAvatarPreview?.renderProfileToCanvas(source, event.chatheadProfile || event.profile, {
        seatId: event.seatId,
        breathingComposer: window.portraitBreathingComposer || null,
      });
      if (!state.active.includes(event) || event.headPart.disposed) return; // Disposed mid-render: no composite, no needsUpdate.
      // Fit every visible head/head-cosmetic pixel into the square; torso, arms,
      // and body cosmetics were omitted from the render-only profile above.
      // The crop box is rescanned (a full-canvas getImageData) only every couple
      // of seconds: breathing/emote frames stay inside the padding, and a
      // steady crop keeps the head from jittering in the square.
      const scanNow = performance.now();
      const reuse = event.headBounds && scanNow - (event.headBoundsAt || 0) < 2000 ? event.headBounds : null;
      const bounds = compositeChatheadSquare(source, event.headPart.canvas.getContext('2d'), 200, 7, reuse);
      if (!reuse) { event.headBounds = bounds; event.headBoundsAt = scanNow; }
      event.headPart.plane.userData.portraitBounds = { ...bounds }; // Mobile Pixel Probe/debug inspection hook.
      event.headPart.texture.needsUpdate = true;
    }).catch(error => state.deps?.debugLog?.(`[ambient-dialogue] chathead render failed: ${error?.message || error}`, 'warn'))
      .finally(() => { event.headPart.busy = false; });
  }

  // Renders the same head-cropped chathead image ambient dialogue shows
  // above an NPC's head, but onto an arbitrary 2D DOM <canvas> instead of a
  // 3D world plane — for UI lists that want an NPC's chathead as their row
  // icon (see js/relationships-panel.js). One-shot, not on the ambient
  // render queue/FPS throttle (those exist to spread cost across many
  // simultaneously-talking NPCs in the world; a UI list renders a handful
  // of icons once each). Resolves true on success, false if there was
  // nothing to render.
  async function renderChatheadImage(targetCanvas, profile, options = {}) {
    if (!targetCanvas || !profile || !window.NpcAvatarPreview?.renderProfileToCanvas) return false;
    const source = Object.assign(document.createElement('canvas'), { width: 200, height: 200 });
    await window.NpcAvatarPreview.renderProfileToCanvas(source, buildChatheadProfile(profile), {
      seatId: options.seatId,
      forceEyesOpen: true,
    });
    compositeChatheadSquare(source, targetCanvas.getContext('2d'), targetCanvas.width || 200);
    return true;
  }

  function show(root, text, options = {}) {
    if (window.NpcInteractionPolicy?.isPassiveGreatFey?.(options.speakerId)) return null; // Last-resort guard for ambient speech from the four Great Fey, including direct/queued pet callers; authored Talk/quest dialogue uses DialogueContent.
    const THREE = state.deps?.THREE;
    const scene = options.scene || state.deps?.getActiveScene?.();
    const originalMessage = String(text || '').trim(); // Preserve the authored source; only the ambient bubble is rephrased.
    const isNewborn = !!options.speakerId && !!window.RomanceFamily?.isBasketBaby?.(options.speakerId); // Authoritative saved age, not an inferred baby-looking sprite.
    const carriedBaby = options.speakerId ? window.FamilyBabyAmbientVoice?.anchorFor?.(options.speakerId) : null; // Reuse the visible baby burden in either parent's arms/back.
    if (options.speakerId && window.FamilyBabyAmbientVoice?.isProxyActive?.(options.speakerId) && !carriedBaby) return null; // A thrown or temporarily hidden infant must never babble from the invisible basket walker.
    const speechRoot = carriedBaby?.group || root; // A carried infant's NPC walker is deliberately hidden at the old basket spot.
    let message = isNewborn
      ? (options.babyAmbient === true && originalMessage ? originalMessage
        : window.RomanceFamily?.babyAmbientSound?.(options.speakerId) || '')
      : originalMessage; // Missing infant syllables must silence the bubble, never expose an adult line; ordinary Talk is separate.
    if (!isNewborn && options.vocabulary !== false && options.speakerId) {
      try {
        message = window.AmbientVocabulary?.rewrite?.(originalMessage, options.speakerId, Math.random, undefined, undefined, options.vocabularyProtectedNames, options.greeting !== true) || originalMessage; // One substitution pass BEFORE cadence, textures, timing, tracing and the event payload.
      } catch (error) {
        message = originalMessage;
        state.deps?.debugLog?.('[ambient-vocabulary] Using authored fallback: ' + (error?.message || error), 'warn'); // Mobile diagnostics, never a crashed dialogue bubble.
      }
    }
    if (!THREE || !speechRoot || !scene || !message || state.settings.enabled === false) return null;
    const mode = options.mode === 'overhead' ? 'overhead' : 'chathead';
    if (window.DevCompanion?.isConnected?.()) { // Dev Companion "Now" tab: what was just said ambiently and which config it came from.
      window.DevCompanion.trace('ambient', {
        speakerId: options.speakerId || null,
        text: message,
        originalText: originalMessage, // Mobile trace can compare displayed and authored variants.
        vocabularyChanged: message !== originalMessage,
        mode,
        tone: options.tone || null,
        greeting: !!options.greeting,
        directedAtPlayer: !!options.directedAtPlayer,
        source: options.traceSource || 'config/dialogue/ambient-dialogue.json',
      });
    }
    const textPart = textPlane(message, options.preserveLineBreaks === true);
    textPart.text = message;
    textPart.plane.scale.setScalar(state.settings.textWorldHeight);
    const group = new THREE.Group();
    group.name = `ambient_dialogue_${options.speakerId || 'speaker'}`;
    group.add(textPart.plane);
    const headPart = mode === 'chathead' && options.profile ? makeHeadPart() : null;
    if (headPart) {
      headPart.plane.scale.setScalar(state.settings.chatheadWorldSize);
      group.add(headPart.plane);
    }
    const textWidth = textPart.geometry.parameters.width * state.settings.textWorldHeight; // Wrapped geometry keeps the original font scale.
    const headWidth = headPart ? state.settings.chatheadWorldSize : 0;
    const gap = headPart ? state.settings.chatheadWorldSize * 0.14 : 0; // Used below to reproduce the demo's 7–14 px gap relative to its 60–90 px head.
    const totalWidth = headWidth + gap + textWidth;
    textPart.plane.position.x = -totalWidth / 2 + headWidth + gap + textWidth / 2;
    if (headPart) headPart.plane.position.x = -totalWidth / 2 + headWidth / 2;
    scene.add(group);
    const now = performance.now();
    const speechSchedule = options.instantText === true ? [] : revealSchedule(message); // Stage recitals display each complete couplet immediately; normal ambient speech keeps its syllable cadence.
    const lastSyllableAtMs = speechSchedule.length ? speechSchedule[speechSchedule.length - 1].revealAtMs : 0; // Do not fade before the last syllable appears.
    const minimumReadableMs = Math.max(message.length * 42 + 1800, lastSyllableAtMs / 0.75 + 1000); // Long sentences get a readable hold after their final speech tick.
    const event = {
      root: speechRoot, group, textPart, headPart, profile: options.profile || null,
      chatheadProfile: headPart ? buildChatheadProfile(options.profile) : null,
      faceWalker: options.faceWalker || null,
      autonomousSocial: options.traceSource === 'ambient autonomous conversation',
      listenWalker: options.listenWalker || null, ownsListener:false,
      faceTarget: options.faceTarget || null,
      faceMode: options.faceMode === 'head' ? 'head' : 'body', // Ambient greetings can opt into neck-only tracking while non-greeting reactions retain body-facing behavior.
      ownsNeck: options.faceMode === 'head' && greetingMayOwnNeck(options.faceWalker), // True only while this greeting is the neck's current writer.
      speakerId: options.speakerId || null,
      greeting: options.greeting === true,
      directedAtPlayer: options.directedAtPlayer === true,
      // Bubble's own half-width/half-height in world units (the chathead
      // included), so the off-screen edge follow can inset by the bubble's
      // actual footprint instead of just its center pivot.
      bubbleHalfWidth: totalWidth / 2,
      bubbleHalfHeight: Math.max(textPart.geometry.parameters.height * state.settings.textWorldHeight, headWidth) / 2, // Clamp edge speech using the full wrapped height.
      displayPos: null,
      displayScale: 1,
      seatId: `ambient:${options.speakerId || 'speaker'}:${Math.round(now)}`,
      tone: options.tone || 'greeting', startedAt: now,
      durationMs: Number(options.durationMs) || Math.max(state.settings.durationMs, minimumReadableMs), // Explicit scripted durations remain authoritative.
      revealSchedule: speechSchedule, // Shared syllable cadence keeps text and mouth pulses synchronized.
      cadenceTimers: [],
      visibleChars: -1,
    };
    state.active.push(event);
    if (isNewborn) state.lastBabySpeech = { speakerId: options.speakerId, text: message, carried: !!carriedBaby, root: speechRoot?.name || null }; // Updated only for a rendered bubble, never for unsupported render attempts.
    window.HobunjiEmojiReactions?.reactToDialogue?.(speechRoot, { ...options, tone: event.tone }); // NPC greeting, acceptance/refusal and personality reactions reuse the one emoji owner.
    drawText(event, '');
    if (!event.revealSchedule.length) {
      drawText(event, message);
      if (event.directedAtPlayer) window.CompendiumDiscovery?.dialogue?.(message);
    } else {
      let visibleText = '';
      for (const unit of event.revealSchedule) {
        event.cadenceTimers.push(setTimeout(() => {
          if (!state.active.includes(event)) return;
          visibleText += unit.text;
          drawRevealedText(event, visibleText, message);
        }, unit.revealAtMs));
        for (let index = 0; index < unit.vowels.length; index++) {
          const pulseAtMs = unit.revealAtMs + (unit.pulseOffsetsMs[index] || 0);
          event.cadenceTimers.push(setTimeout(() => {
            if (!state.active.includes(event)) return;
            window.DialogueContent?.playSpeechTick?.(unit.vowels[index], event.profile, event.speakerId); // Family age uses the exact speaker ID, not the portrait display profile.
            if (event.headPart) window.portraitBreathingComposer?.triggerYap(event.seatId);
          }, pulseAtMs));
        }
      }
    }
    if (headPart) {
      renderChathead(event, now, true);
    }
    window.dispatchEvent(new CustomEvent('hobunji-ambient-dialogue', { detail: { speakerId: options.speakerId || null, text: message, mode, tone: event.tone } }));
    return event;
  }

  function updateActive(now) {
    const camera = state.deps?.camera;
    if (!camera) return;
    const dt = state.lastActiveUpdateAt != null ? Math.min(0.1, Math.max(0, (now - state.lastActiveUpdateAt) / 1000)) : 0;
    state.lastActiveUpdateAt = now;
    for (let index = state.active.length - 1; index >= 0; index--) {
      const event = state.active[index];
      const progress = (now - event.startedAt) / event.durationMs;
      const anchor = anchorFor(event.root);
      if (!anchor || progress >= 1 || (event.autonomousSocial && (!greetingAvailable(event.faceWalker) || event.faceWalker.area !== state.deps?.getCurrentArea?.()))) {
        dispose(event);
        state.active.splice(index, 1);
        continue;
      }
      if (event.directedAtPlayer) {
        // Ambient speech aimed at the player stays reachable even when the
        // speaker is off-screen: it shrinks and eases into a fixed,
        // screen-locked spot on whichever edge is closest to them (fully
        // clear of the HUD, chathead included), then eases back out to full
        // size at its true position above their head the moment that
        // position re-enters view.
        const visibility = cameraVisibility(anchor, camera);
        const targetScale = visibility.onScreen ? 1 : EDGE_SCALE;
        const targetPos = visibility.onScreen ? anchor
          : screenEdgePoint(camera, visibility.toAnchor, event.bubbleHalfWidth, event.bubbleHalfHeight, now);
        if (!event.displayPos) {
          event.displayPos = targetPos.clone();
          event.displayScale = targetScale;
        } else {
          const alpha = dt > 0 ? 1 - Math.exp(-EDGE_LERP_SPEED * dt) : 1;
          event.displayPos.lerp(targetPos, alpha);
          event.displayScale += (targetScale - event.displayScale) * alpha;
        }
        event.group.position.copy(event.displayPos);
        event.group.scale.setScalar(event.displayScale);
      } else {
        event.group.position.copy(anchor);
      }
      event.group.quaternion.copy(camera.quaternion);
      if (event.faceWalker && event.faceTarget) {
        const targetPosition = event.faceTarget.root?.position || event.faceTarget; // Live target position keeps the greeting glance tracking a moving player.
        if (event.faceMode === 'head') {
          event.ownsNeck = applyGreetingHeadTurn(event.faceWalker, targetPosition); // Hands the neck back the moment dialogue or a station lookAt takes it.
        } else {
          const angle = -Math.atan2(targetPosition.z - event.faceWalker.root.position.z, targetPosition.x - event.faceWalker.root.position.x) + Math.PI / 2; // Legacy whole-body facing remains for NPC-to-NPC and non-greeting ambient reactions.
          event.faceWalker.applyFacingDeadzone?.(angle, 0.34);
        }
      }
      if (event.listenWalker) updateSocialListener(event,now);
      const opacity = progress < 0.78 ? 1 : Math.max(0, (1 - progress) / 0.22);
      event.textPart.material.opacity = opacity;
      if (event.headPart) {
        event.headPart.material.opacity = opacity;
        renderChathead(event, now);
      }
    }
  }

  function greetPairKey(day, speakerId, targetId) {
    const characterId = state.deps?.getCharacterId?.() ?? window.__hobunjiPlayerProfile?.characterId;
    const recipient = targetId === 'player' && characterId ? 'player:' + encodeURIComponent(characterId) : targetId;
    return `${state.lastDay ?? day}:${speakerId}>${recipient}`;
  }

  function hasActiveGreetingFor(speakerId) {
    return state.active.some(event => event.greeting && event.speakerId === speakerId);
  }

  function ensureGreetingLedger(day) {
    const worldId = String(state.deps?.getWorldId?.() || 'local');
    const absoluteHour = window.CalendarSystem?.getAbsoluteGameHour?.();
    if (Number.isFinite(absoluteHour)) day = Math.floor(absoluteHour / 24);
    const ledgerKey = `hobunjiAmbientGreetings.v1:${worldId}`;
    if (state.ledgerKey === ledgerKey && state.lastDay === day) return;
    state.ledgerKey = ledgerKey;
    state.lastDay = day;
    state.proximity.clear();
    try {
      const saved = JSON.parse(localStorage.getItem(ledgerKey) || 'null');
      state.greeted = new Set(saved?.day === day && Array.isArray(saved.keys) ? saved.keys : []);
    } catch (_) {
      state.greeted = new Set();
    }
  }

  function saveGreetingLedger(day) {
    if (!state.ledgerKey) return;
    try {
      localStorage.setItem(state.ledgerKey, JSON.stringify({ day: state.lastDay ?? day, keys: [...state.greeted] }));
    } catch (_) {}
  }

  // Do not consume a once-a-day greeting from actors who cannot actually respond.
  function greetingAvailable(walker, babyAnchor = null) {
    const id = walker?.rec?.id;
    if (!id || walker.rec.dead || walker.rec.deceased
      || window.HobunjiDrunkGameplayBridge?.isNpcBlackedOut?.(id)) return false;
    // A visible carried baby speaks from its burden, not the paused cradle walker.
    if (babyAnchor) return !!babyAnchor.group && babyAnchor.group.visible !== false;
    return walker.root?.visible !== false && !!walker.root?.position
      && !walker._bedLieActive && walker.pause !== Infinity && !walker.combatTutorialSuspended
      && !window.NpcConversations?.isBusy?.(walker)
      && !window.CharacterActionLocks?.isLocked?.('npc:'+id,'pose');
  }

  let babyGreetingWorldPosition = null; // Reused for carried baby world-space distance checks at the normal 5 Hz ambient greeting cadence.
  function tryGreeting(walker, target, now, day, override = null) {
    const speakerId = walker?.rec?.id;
    if (window.NpcInteractionPolicy?.isPassiveGreatFey?.(speakerId)) return false; // Great Fey use scripted conversations, not proximity greetings (player or NPC).
    if (walker?.rec?.ambientGreetings === false) return false; // Dynamic family NPCs now use the normal greeting pipeline at each age.
    const newborn = !!walker?.rec?.isChild && !!window.RomanceFamily?.isBasketBaby?.(speakerId); // Only saved basket-phase babies use this path.
    const babyAnchor = walker?.rec?.isChild ? window.FamilyBabyAmbientVoice?.anchorFor?.(speakerId) : null; // When carried, the real walker can remain at the original cradle.
    if (walker?.rec?.isChild && window.FamilyBabyAmbientVoice?.isProxyActive?.(speakerId) && !babyAnchor) return false; // The 5 Hz greeting scan must not fire while the newborn proxy is airborne or invisible.
    if (!speakerId || (babyAnchor?.mapId || walker.area) !== state.deps.getCurrentArea()) return false;
    if (!greetingAvailable(walker,babyAnchor)) return false;
    // The active event remains in this list through its final opacity fade,
    // so this releases the NPC only after the prior greeting is fully gone.
    if (hasActiveGreetingFor(speakerId) || (!newborn && state.active.some(event => event.speakerId === speakerId)) || window.FestivalDialogue?.isStorytellingSpeaker?.(speakerId)) return false;
    const targetId = target.id;
    const proximityKey = `${speakerId}>${targetId}`; // Used by the existing dwell timer; relationship policy is intentionally deferred until a greeting is otherwise ready to fire.
    const key = greetPairKey(day, speakerId, targetId);
    if (state.greeted.has(key)) return false;
    const three = state.deps?.THREE || window.THREE; // Reuses the active scene's Vector3 for correct world-space positions of parented baby burdens.
    const location = babyAnchor?.group?.getWorldPosition && three?.Vector3
      ? babyAnchor.group.getWorldPosition(babyGreetingWorldPosition || (babyGreetingWorldPosition = new three.Vector3()))
      : walker.root?.position;
    if (!location) return false;
    const distance = Math.hypot(location.x - target.x, location.z - target.z);
    const inRange = distance <= state.settings.greetingRadiusTiles;
    // Swept only for someone close enough to greet: a festival scan pairs every
    // guest with every friend in town, and each sweep ran the whole way between them.
    const obstructed = inRange && !babyAnchor && !walker._seatedStationKey && !target.seated
      && window.NpcPathfinding?.canNpcBeeline?.(walker.area,location.x,location.z,Math.floor(target.x),Math.floor(target.z),true) === false;
    if (!inRange || obstructed) {
      state.proximity.delete(proximityKey);
      return false;
    }
    const enteredAt = state.proximity.get(proximityKey) ?? now;
    state.proximity.set(proximityKey, enteredAt);
    if (now - enteredAt < 300 || now - state.lastGreetingAt < state.settings.greetingCooldownMs) return false;
    const playerPolicy = targetId === 'player' && !newborn ? playerGreetingPolicy(walker) : null; // The player's newborn needn't pass adult rapport/name gates.
    if (playerPolicy && !playerPolicy.allowed) {
      state.proximity.set(proximityKey, Number.POSITIVE_INFINITY); // Blocks repeated policy evaluation until the player leaves this NPC's greeting radius and the existing distance path clears the entry.
      return false;
    }
    const babyLine = newborn ? window.RomanceFamily?.babyAmbientSound?.(speakerId) : null; // Selected on the actual greeting, not on every proximity scan.
    if (newborn) {
      if (!babyLine) return false;
      const renderedBaby = show(babyAnchor?.group || walker.root, babyLine, {
        speakerId, profile: walker.profile, mode: 'chathead', greeting: true,
        directedAtPlayer: targetId === 'player', babyAmbient: true,
        traceSource: 'config/romance-config.js family.babyAmbientNoises',
      }); // No borrowed adult greeting, nickname, or attempted head-turn of the hidden infant rig.
      if (!renderedBaby) return false; // Missing/disabled scenes cannot consume this baby's only greeting opportunity for the day.
      state.greeted.add(key);
      saveGreetingLedger(day);
      state.lastGreetingAt = now;
      return true;
    }

    // A pending-request override (see getPendingRequestGreeting) replaces the
    // ordinary nickname-templated line with the quest-giver's own purple
    // call-over line, so it can't be mistaken for a random ambient greeting.
    const mayUseActualPlayerName = !playerPolicy || playerPolicy.mayUseActualName; // Used to suppress only the actual player name below +1; nicknames remain allowed.
    const lowFavorNickname = targetId === 'player' && !mayUseActualPlayerName ? conditionedPlayerNicknameFor(walker) : ''; // Used only for a greeting that is firing now, never during the recurring proximity scan.
    const targetName = mayUseActualPlayerName ? resolveTargetName(walker, target) : lowFavorNickname; // Uses an NPC-specific nickname below +1 when available, otherwise leaves the name slot empty.
    const omitTargetName = targetId === 'player' && !mayUseActualPlayerName && !lowFavorNickname; // Used to clean punctuation only when neither an actual name nor a nickname may be spoken.
    state.lastAddressDebug = { speakerId, targetId, targetName, relation: targetId === 'player'
      ? (window.CharacterNicknames?.isAffectionateSpeaker?.(speakerId) ? 'affectionate' : (playerGreetingFavor(walker) >= 2 ? 'friend' : 'other'))
      : (window.CharacterNicknames?.npcBond?.(speakerId, targetId) || (friendSetFor(speakerId).has(targetId) ? 'friend' : 'other')) }; // Captured only for an actual greeting, not during the proximity scan.
    const weekdayLine = override?.text ? null : weekdayGreetingFor(walker, targetId, day); // Quest call-outs keep priority over calendar chatter.
    const selection = {}; // Used to distinguish rendered weekday templates from contextual overrides.
    const line = override?.text
      ? (mayUseActualPlayerName ? override.text : rewriteResolvedGreetingTargetName(override.text, configuredPlayerGreetingName(), lowFavorNickname))
      : templateLine(targetName, speakerId, targetId, day, { omitTargetName, walker, weekdayLine, selection });
    const isWeekdayGreeting = selection.weekday === true;
    const rendered = show(walker.root, line, {
      speakerId,
      vocabulary: isWeekdayGreeting ? false : undefined, // Preserve recognizable weekday sayings exactly.
      vocabularyProtectedNames: targetName ? [targetName] : [], // The resolved greeting addressee is a proper name, not a vocabulary source word.
      profile: walker.profile,
      mode: 'chathead',
      greeting: true,
      tone: override ? 'quest' : undefined,
      durationMs: override ? Math.max(state.settings.durationMs, 5600) : undefined,
      directedAtPlayer: targetId === 'player',
      faceWalker: walker,
      faceTarget: target.root ? { root: target.root } : { x: target.x, z: target.z },
      faceMode: 'head', // Walking and seated greetings to either the player or another NPC preserve body/seat heading and use only the neck.
      traceSource: override ? 'pending-request call-over line (procedural task)' : isWeekdayGreeting ? 'config/dialogue/ambient-dialogue.json weekdayGreetings' : (window.RomanceSystem?.spouseDialogueFor?.(speakerId) && targetId === 'player' ? 'config/romance-config.js married spouse greeting' : `config/dialogue/ambient-dialogue.json greeting template${lowFavorNickname ? ' + NPC "Nicknames" phrase pool (below +1 heart)' : ''}`),
    });
    if (!rendered) return false;
    if (!babyAnchor) applyGreetingHeadTurn(walker,target); // Only a successfully rendered greeting may own the neck.
    state.greeted.add(key);
    saveGreetingLedger(day);
    state.lastGreetingAt = now;
    return true;
  }

  function playerGreetingWaitMsForWalker(walker, now = performance.now()) {
    const speakerId = String(walker?.rec?.id || ''); // Speaker whose pet reaction is deciding whether an ordinary player greeting still has priority.
    if (!speakerId || window.NpcInteractionPolicy?.isPassiveGreatFey?.(speakerId) || !state.deps || walker?.area !== state.deps.getCurrentArea?.()) return 0; // No deferred greeting priority for excluded Great Fey.
    if (!greetingAvailable(walker) || state.deps.isDialogueOpen?.() || state.deps.isPaused?.()) return 0;
    const player = state.deps.getPlayerPosition?.();
    if (!player) return 0;
    const day = Number(state.deps.getDay?.()) || 1;
    ensureGreetingLedger(day);
    const activeGreeting = state.active.find(event => event.greeting && event.speakerId === speakerId); // Existing rendered greeting always owns the speaker until its fade completes.
    if (activeGreeting) return Math.max(0, activeGreeting.startedAt + activeGreeting.durationMs - now);
    const key = greetPairKey(day, speakerId, 'player');
    if (state.greeted.has(key)) return 0; // This NPC already completed/started today's player greeting, so pet speech no longer needs to yield.
    const distance = Math.hypot(walker.root?.position?.x - player.x, walker.root?.position?.z - player.z);
    if (!Number.isFinite(distance) || distance > state.settings.greetingRadiusTiles) return 0;
    const policy = playerGreetingPolicy(walker);
    if (!policy.allowed) return 0;
    const proximityKey = `${speakerId}>player`;
    const enteredAt = state.proximity.get(proximityKey);
    const dwellRemaining = enteredAt == null ? 500 : Math.max(0, 300 - (now - enteredAt)); // No entry means the next 5 Hz greeting scan still needs to register proximity, then satisfy its 300 ms dwell.
    const cooldownRemaining = Math.max(0, state.settings.greetingCooldownMs - (now - state.lastGreetingAt)); // Global greeting cooldown can legitimately postpone this NPC well beyond the old fixed 700 ms pet grace.
    const wait = Math.max(dwellRemaining, cooldownRemaining);
    return wait > 0 ? wait + 250 : 250; // One 5 Hz scan of slack lets the private greeting claim its ledger synchronously before a queued pet line may flush.
  }

  const socialTurns = new Map(); // Bound to the current area; each group has at most one live utterance.
  let socialArea = null;
  const socialLines = Object.freeze({
    opener: ['How have you been?', 'How is your day going?', 'Have a moment to talk?'],
    reply: ['Quite well, thank you.', 'Keeping busy, as usual.', 'It has been a long day.'],
    followup: ['It is nice to catch up.', 'Good to hear from you.', 'I am glad we had a chance to talk.'],
    farewell: ['See you later.', 'Until next time.', 'Take care.'],
    play: ['Over here!', 'Your turn!', 'Come on!'],
  }); // Short neutral exchanges use the existing NPC voice and mouth cadence; authored greetings remain untouched.
  function socialTurn(walkers, key, ordered, now, day, farewell = false) {
    const group = ordered.map(id => walkers.find(w => w.rec.id === id));
    if (group.some(w => !greetingAvailable(w) || state.active.some(e => e.speakerId === w.rec.id))) return false;
    const progress = socialTurns.get(key) || {turn:0,next:0};
    if (now < progress.next || (farewell ? progress.farewell : progress.turn >= 3)) return false;
    const speaker = group[progress.turn % group.length], listener = group[(progress.turn+1)%group.length];
    const pool = farewell ? socialLines.farewell : speaker.rec.isChild || speaker.rec.tags?.includes('child') ? socialLines.play
      : progress.turn === 0 ? socialLines.opener : progress.turn === 1 ? socialLines.reply : socialLines.followup;
    const line = pick(pool, key+':'+day+':'+progress.turn);
    const event = show(speaker.root,line,{speakerId:speaker.rec.id,profile:speaker.profile,mode:'chathead',
      faceWalker:speaker,faceTarget:{root:listener.root},listenWalker:listener,faceMode:'head',tone:'social',
      traceSource:'ambient autonomous conversation'});
    if (!event) return false;
    progress.turn++;
    progress.next = now + event.durationMs + 900;
    if (farewell) progress.farewell = true;
    socialTurns.set(key,progress);
    if (socialTurns.size > 160) socialTurns.delete(socialTurns.keys().next().value);
    return true;
  }
  function updateSocialSpeech(walkers, player, area, now, day) {
    if (area !== socialArea) {socialTurns.clear();socialArea=area;}
    if (!player) return false;
    const nearby = walkers.filter(w => greetingAvailable(w) && !w.animalDef
      && !window.NpcInteractionPolicy?.isPassiveGreatFey?.(w.rec.id)
      && Math.hypot(w.root.position.x-player.x,w.root.position.z-player.z) <= 9);
    for (const w of nearby) {
      const session = window.NpcActivityPlanner?.socialSessionFor?.(w.rec.id);
      const play = window.NpcActivityPlanner?.playSessionFor?.(w.rec.id);
      if (play?.ids[0]===w.rec.id && play.steps>0 && socialTurn(nearby,'play:'+play.id,play.ids,now,day)) return true;
      if (!session || session.ids[0] !== w.rec.id || !['talking','farewell'].includes(session.phase)) continue;
      if (socialTurn(nearby,'chat:'+session.id,session.ids,now,day,session.phase==='farewell')) return true;
    }
    // Seated companions talk without standing up or sacrificing their chairs.
    // Group by actual table; maintain one short exchange per game-time outing.
    const tables = new Map();
    for (const w of nearby) {
      const t = w.currentScheduleTarget;
      if (t?.pose !== 'sit' || !w._seatedStationKey || w.state !== 'idle'
        || t.obligation === 'critical' || t.obligation === 'duty' || t.interruptibility === 0) continue;
      const table = t.tableId || window.FurnitureTableSystem?.tableForSeat?.(area,t)?.id;
      if (!table) continue;
      if (!tables.has(table)) tables.set(table,[]);
      tables.get(table).push(w.rec.id);
    }
    const hour = window.CalendarSystem?.getAbsoluteGameHour?.();
    const bucket = Number.isFinite(hour) ? Math.floor(hour*60/45) : Math.floor(now/45000);
    for (const [table,ids] of tables) {
      if (ids.length < 2) continue;
      ids.sort();
      const group=ids.slice(0,4);
      const key = 'table:'+table+':'+bucket+':'+JSON.stringify(group);
      const progress = socialTurns.get(key);
      if (progress?.turn===3 && !progress.awarded && now>=progress.next) {
        progress.awarded=true; // Only after the final rendered turn finished, with the same seated participants.
        const pairs=new Set();
        for(let i=0;i<3;i++) {
          const pair=[group[i%group.length],group[(i+1)%group.length]].sort();
          const k=JSON.stringify(pair);
          if(!pairs.has(k))window.NpcActivityPlanner?.recordEncounter?.(...pair);
          pairs.add(k);
        }
      }
      if (socialTurn(nearby,key,group,now,day)) return true;
    }
    return false;
  }

  // Reuse the existing autonomous cup/bowl animation. Only an authored
  // leisure meal/drink at a real table can trigger it; never fake an item
  // in the player's Pack or modify inventory. One serving per meal bucket.
  function updateOrdinaryMeals(walkers, area, now) {
    const hour = window.CalendarSystem?.getAbsoluteGameHour?.();
    if (!Number.isFinite(hour)) return;
    const bucket = Math.floor(hour*60/40);
    for (const w of walkers) {
      const t = w.currentScheduleTarget;
      const kind = /\b(eat|eating|meal|lunch|dinner|breakfast)\b/i.test(t?.activity || '') ? 'festival_bowl'
        : /\b(drink|drinking|having a drink)\b/i.test(t?.activity || '') ? 'festival_cup' : null;
      const active = greetingAvailable(w) && !w.animalDef && !w.rec.isChild && !w.rec.tags?.includes('child') && w.area === area
        && !t?.overrideOwner && !t?.socialSessionId && t?.pose === 'sit' && w._seatedStationKey && w.state === 'idle'
        && (t.tableId || window.FurnitureTableSystem?.tableForSeat?.(area,t)) && kind;
      if (w._ordinaryMeal && now >= w._ordinaryMeal.until) w._ordinaryMeal = null;
      if (!active) {
        if (w._ordinaryMeal) window.NpcDrinkInteraction?.stopAutonomous?.(w,w._ordinaryMeal.kind);
        w._ordinaryMeal = null;
        continue;
      }
      if (w._ordinaryMeal || w._ordinaryMealBucket === bucket || (w._ordinaryMealRetry || 0) > now
        || state.active.some(event=>event.speakerId===w.rec.id)) continue;
      if (kind==='festival_cup' && (window.HobunjiDrunkGameplayBridge?.npcDrunkFraction?.(w.rec.id)||0)>.5) continue;
      w._ordinaryMealRetry = now+1500;
      const ms = window.NpcDrinkInteraction?.playAutonomous?.(w,kind,kind==='festival_cup'
        ? ()=>window.HobunjiDrunkGameplayBridge?.addNpcDrunkenness?.(w.rec.id,8,kind) : undefined,
        {reason:kind==='festival_cup'?'having a drink':'eating a meal',allowWalking:true,preserveFacing:true});
      if (ms>0) {w._ordinaryMealBucket=bucket;w._ordinaryMeal={kind,until:now+ms};}
    }
  }

  // Acknowledge noteworthy events through the existing ambient speaker
  // without converting a frightened NPC into a performance spectator.
  // Combat/weather use actual live state; other subsystems may publish
  // named stimuli on the established social bulletin board.
  const witnessed = new Map();
  let lastWitnessAt = -Infinity;
  const witnessLines = {danger:'Watch out!',noise:'What was that?',magic:'Did you see that?',cry:'Is everything all right?',celebration:'Wonderful!',storm:'That storm is getting fierce.'};
  function updateWorldWitness(walkers,player,area,now) {
    if (!player || now-lastWitnessAt<12000) return false;
    const stimuli = (window.NpcSocialStimuli?.getActive?.(area)||[]).filter(s=>witnessLines[s.type]);
    const combat = window.Combat?.deps;
    for (const enemy of combat?.hostileObjects||[]) {
      const p=enemy.root?.position;
      if (enemy.health>0 && enemy.areaId===area && p && !enemy._denHidden && /chase|attack|lunge/i.test(enemy.state||''))
        stimuli.push({id:'danger:'+String(enemy.id||enemy.entityId||enemy.creatureKey||'encounter'),type:'danger',x:p.x,z:p.z,radius:5});
    }
    if (state.deps?.getWeather?.()==='storm' && /^(town|farm|wilderness)/.test(area)) {
      stimuli.push({id:'storm:'+state.lastDay,type:'storm',x:player.x,z:player.z,radius:6});
    }
    for(const event of stimuli) {
      if (!Number.isFinite(event.x)||!Number.isFinite(event.z) || (witnessed.get(event.id)||-Infinity)>now || Math.hypot(event.x-player.x,event.z-player.z)>10)continue;
      const source={x:event.x,z:event.z};
      const candidates=walkers.filter(w=>greetingAvailable(w)&&!w.animalDef&&!w.rec.isChild
        && !w._npcRunning&&!w.currentScheduleTarget?.socialSessionId&&!w.currentScheduleTarget?.childPlayId
        && w.currentScheduleTarget?.obligation!=='critical' && w.currentScheduleTarget?.interruptibility!==0
        && !state.active.some(e=>e.speakerId===w.rec.id)
        && !window.NpcInteractionPolicy?.isPassiveGreatFey?.(w.rec.id)
        && !window.FestivalDialogue?.isStorytellingSpeaker?.(w.rec.id)
        && Math.hypot(w.root.position.x-source.x,w.root.position.z-source.z)<=(event.radius||5)
        && (w._seatedStationKey || window.NpcPathfinding?.canNpcBeeline?.(area,w.root.position.x,w.root.position.z,Math.floor(source.x),Math.floor(source.z),true)!==false))
        .sort((a,b)=>(b.rec.personality?.sociability??.5)-(a.rec.personality?.sociability??.5));
      const w=candidates[0];
      if(!w)continue;
      const rendered=show(w.root,witnessLines[event.type],{speakerId:w.rec.id,profile:w.profile,mode:'chathead',
        faceWalker:w,faceTarget:source,faceMode:'head',tone:'social',traceSource:'ambient witnessed '+event.type});
      if(rendered) {
        witnessed.set(event.id,now+60000);lastWitnessAt=now;
        if(witnessed.size>128)witnessed.delete(witnessed.keys().next().value);
        return true;
      }
    }
    return false;
  }

  function updateGreetings(now) {
    const paused = !!(state.deps?.isDialogueOpen?.() || state.deps?.isPaused?.() || window.AuthoredCutsceneRuntime?.isActive?.()); // Story speech shares the normal ambient pause policy.
    if (paused) {
      window.FestivalDialogue?.updateStory?.(now, { area:state.deps?.getCurrentArea?.(), walkers:state.deps?.getNpcWalkers?.(), player:state.deps?.getPlayerPosition?.(), paused:true });
      return;
    }
    const day = Number(state.deps?.getDay?.()) || 1;
    ensureGreetingLedger(day);
    const area = state.deps.getCurrentArea();
    const walkers = (state.deps.getNpcWalkers?.() || []).filter(walker => walker.area === area
      || (walker.rec?.isChild && window.FamilyBabyAmbientVoice?.anchorFor?.(walker.rec.id)?.mapId === area)); // Carried infants may be in a new zone while their hidden walker is still by the basket.
    const player = state.deps.getPlayerPosition?.();
    window.FestivalDialogue?.updateStory?.(now, { area, walkers, player, paused:false }); // Reuse the 200ms ambient scan; no new frame loop.
    window.JailSystem?.scan?.(now, area, player); // Shared custody enforcement runs at the existing 5 Hz cadence.
    window.GuardSystem?.scan?.(now, area, walkers, player);
    if (state.deps?.isDialogueOpen?.()) return; // Capture can open dialogue synchronously.
    if (window.PublicIndecency?.scan?.(now, area, walkers, player)) return;
    updateOrdinaryMeals(walkers,area,now);
    if (updateWorldWitness(walkers,player,area,now)) return;
    if (player) {
      for (const walker of walkers) {
        if (window.GuardSystem?.isPursuing?.(walker.rec?.id)) continue;
        const questLine = state.deps.getPendingRequestGreeting?.(walker.rec?.id);
        const override = questLine ? { text: questLine } : null;
        if (tryGreeting(walker, { id: 'player', name: state.deps.getPlayerName?.() || 'neighbor', ...player }, now, day, override)) return;
      }
    }
    if (updateSocialSpeech(walkers,player,area,now,day)) return;
    for (const walker of walkers) {
      if (window.GuardSystem?.isPursuing?.(walker.rec?.id)) continue;
      const friends = friendSetFor(walker.rec?.id);
      for (const other of walkers) {
        if (walker === other || !greetingAvailable(other) || window.GuardSystem?.isPursuing?.(other.rec?.id) || !friends.has(other.rec?.id)
          || (other.rec?.isChild && window.FamilyBabyAmbientVoice?.anchorFor?.(other.rec.id))) continue; // Do not aim another NPC's conversation at a hidden baby walker.
        if (tryGreeting(walker, { id: other.rec.id, name: other.rec.name, rec: other.rec, seated:!!other._seatedStationKey, x: other.root.position.x, z: other.root.position.z, root: other.root }, now, day)) return;
      }
    }
  }

  function companionTreasure(companion) {
    if (!companion?.avatarRef?.group) return null;
    const lines = state.settings.companionTreasureLines[companion.creatureKey]
      || state.settings.companionTreasureLines.default;
    return show(companion.avatarRef.group, pick(lines, `${companion.id}:${state.deps?.getDay?.()}`), {
      speakerId: companion.id,
      mode: 'overhead',
      durationMs: 3600,
      tone: 'companion',
    });
  }

  function crowd(root, tone = 'cheer', options = {}) {
    const normalizedTone = tone === 'jeer' ? 'jeer' : 'cheer';
    const lines = options.lines || ambientVoiceFor(options.speakerId)?.crowd?.[normalizedTone] || state.settings.crowdLines[normalizedTone]; // Scripted overrides remain authoritative; otherwise use the speaker's own crowd voice.
    return show(root, options.text || pick(lines), { ...options, mode: 'overhead', tone: normalizedTone });
  }

  function alcoholConditionWorld(walker) {
    return {
      weekdays: state.deps?.getWeekDay?.(state.deps?.getDay?.()),
      seasons: state.deps?.getSeason?.(),
      weather: state.deps?.getWeather?.(),
      timesOfDay: state.deps?.getDayPart?.(),
      maps: state.deps?.getCurrentArea?.(),
      stations: walker?.currentScheduleTarget?.activity || walker?.currentScheduleTarget?.label || null,
      playerSpecies: state.deps?.getPlayerSpecies?.(),
      relationship: state.deps?.getNpcRelationship?.(walker?.rec?.id),
    };
  }

  function resolveAlcoholOffer(walker) {
    const fallback = state.settings.npcAlcoholOffers?.default || DEFAULTS.npcAlcoholOffers.default;
    const authored = state.settings.npcAlcoholOffers?.[walker?.rec?.id] || {};
    const voice = ambientVoiceFor(walker?.rec?.id)?.alcohol; // Only the spoken response changes, not acceptance mode or conditions.
    const cfg = { ...fallback, ...voice, ...authored };
    const mode = cfg.acceptMode === 'never' ? 'never' : cfg.acceptMode === 'conditional' ? 'conditional' : 'always';
    const accepted = mode === 'always' || (mode === 'conditional'
      && (window.ConditionRegistry?.entryEligible?.({ conditions: cfg.acceptConditions || {} }, alcoholConditionWorld(walker)) ?? true));
    const lines = accepted ? cfg.acceptLines : cfg.refuseLines;
    return {
      accepted,
      text: pick(lines, `${walker?.rec?.id || 'npc'}:${state.deps?.getDay?.() || 1}:${accepted ? 'accept' : 'refuse'}`),
      config: structuredCloneSafe(cfg),
    };
  }

  function showSocialResponse(walker, response = resolveAlcoholOffer(walker)) {
    if (!walker?.root || !response?.text) return null;
    // Explicit interaction speech replaces that speaker's incidental greeting
    // so the accepted/refused line is never hidden under a second chathead.
    for (let index = state.active.length - 1; index >= 0; index--) {
      if (state.active[index].speakerId !== walker.rec?.id) continue;
      dispose(state.active[index]);
      state.active.splice(index, 1);
    }
    const player = state.deps?.getPlayerPosition?.();
    if (player) {
      const angle = -Math.atan2(player.z - walker.root.position.z, player.x - walker.root.position.x) + Math.PI / 2;
      walker.applyFacingDeadzone?.(angle, 0.34);
    }
    return show(walker.root, response.text, {
      speakerId: walker.rec?.id,
      profile: walker.profile,
      mode: 'chathead',
      durationMs: state.settings.durationMs,
      tone: response.accepted ? 'accept' : 'refuse',
      vocabulary: response.vocabulary,
      vocabularyProtectedNames: response.vocabularyProtectedNames,
      directedAtPlayer: true,
      faceWalker: walker,
      faceTarget: player || null,
    });
  }

  // updateGreetings does an O(walkers^2) friend-pair scan; nothing about
  // when a greeting is allowed to fire depends on checking every single
  // frame (tryGreeting already cooldown-gates on state.lastGreetingAt in
  // the seconds range), so it's throttled to ~5Hz here — imperceptible
  // against that cooldown, but cuts the scan rate by roughly 90%+ at 60fps.
  let _lastGreetingsScan = 0;
  function update(now = performance.now()) {
    updateActive(now);
    if (now - _lastGreetingsScan >= 200) {
      _lastGreetingsScan = now;
      updateGreetings(now);
    }
  }

  function clear() {
    window.FestivalDialogue?.resetStory?.();
    state.active.splice(0).forEach(dispose);
    state.proximity.clear();
    socialTurns.clear(); socialArea = null; witnessed.clear(); lastWitnessAt=-Infinity;
    state.lastBabySpeech = null; // Reset world-scoped baby-babble diagnostics alongside the active bubble list.
  }

  function init(deps) {
    state.deps = deps;
    loadSettings();
    return api;
  }

  const api = {
    init,
    update,
    show,
    isActive: event => state.active.includes(event), // Scripted sequences wait for the actual fade, not a guessed duration.
    hasSpeechFor: id => state.active.some(event => event.speakerId === id), // Prevent overlap with an incidental greeting.
    dismiss(event) { // Only the owning sequence's bubble is removed; unrelated ambient speech survives.
      const index = state.active.indexOf(event);
      if (index < 0) return false;
      state.active.splice(index, 1); dispose(event); return true;
    },
    companionTreasure,
    crowd,
    cheer: (root, options) => crowd(root, 'cheer', options),
    jeer: (root, options) => crowd(root, 'jeer', options),
    resolveAlcoholOffer,
    showSocialResponse,
    showAlcoholOfferResponse: showSocialResponse, // Existing drink callers share the same directed ambient response owner.
    // Runtime NPCs (children from js/romance-family.js) have no authored
    // ambient-dialogue.json entry; this registers their greeting pool.
    setNpcGreetings(npcId, greetings) {
      const id = String(npcId || '');
      if (!id || !state.settings?.npcGreetings) return false;
      if (greetings) { runtimeGreetings.set(id, greetings); state.settings.npcGreetings[id] = greetings; }
      else { runtimeGreetings.delete(id); delete state.settings.npcGreetings[id]; } // Restoring a different family cannot leave old child voices registered.
      return true;
    },
    friendIdsFor: npcId => [...friendSetFor(npcId)], // Shared meal/group planning reuses authored friendship circles.
    playerGreetingWaitMsForWalker,
    clear,
    loadSettings,
    resolveTargetName,
    renderChatheadImage,
    getDebug() {
      return {
        active: state.active.map(event => ({ speakerId: event.speakerId, greeting: event.greeting, directedAtPlayer: event.directedAtPlayer, faceMode: event.faceMode })),
        autonomousGroups: [...socialTurns].map(([key,value])=>({key,...value})),
        lastFacing: state.lastFacingDebug ? { ...state.lastFacingDebug } : null,
        lastAddress: state.lastAddressDebug ? { ...state.lastAddressDebug } : null, // Current address choice exposed through existing mobile diagnostics.
        publicIndecency: window.PublicIndecency?.getDebug?.() || null,
        lastBabySpeech: state.lastBabySpeech ? { ...state.lastBabySpeech } : null, // Confirms the bubble used baby phonetics and followed the carried mesh.
        vocabulary: window.AmbientVocabulary?.getDebug?.() || null, // Mobile readout includes loaded status and latest synonym selection.
        spouseId: window.RomanceSystem?.getSpouse?.()?.npcId || null, // Mobile debug shows whether the wedding state was restored.
      };
    },
  };
  window.AmbientDialogue = api;
})();
