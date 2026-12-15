// Character-scoped Compendium discoveries. Only gameplay events can add entries.
(() => {
  'use strict';
  if (window.CompendiumDiscovery) return;
  const LORE = Object.freeze([
    ['Hobunji Hollow','Hollow','Hobunji'], ['Harugasirri Highlands','Harugasirri','Highlands'],
    ['Nanjiri Farmstead'], ['Northern Cliffs'], ['Western Slope'], ['Eastern Mire'],
    ['Imperial Khanibarri Mining Company','Imperial Khannibarri Mining Company','Mining Company','The Company'],
    ['Harlyao Ghost Army','Ghost Army'], ['Harlyao'], ['Great Fey'], ['Fey'],
    ['Slagothim'], ['Porakaneki'], ['Omgurku'], ['Baruhi'], ['Mashtzarr'], ['Engh-sho','Engh-Sho'],
    ['Unumanuk'], ['Ikthi'], ['Banubu the Sleeping Grehlr','Lord Banubu','Banubu'],
    ['Old Man Nohuknuk','Nohuknuk'], ['Mother Rahayobi','Rahayobi'], ['Hiki-hiki'],
    ['Eldress Teacup','Eldress Teacup Unumanuk','Teacup'], ['Father Hunundi','Father Hunundi Hodu','Hunundi'], ['Surveyor Harkhanash','Harkhanash'],
    ['Spearhead','Spearhead Unumanuk','Captain Spearhead'], ['Jubmir'], ['Garanki Gabu','Professor Gabu','Garanki'],
    ['Pahu'], ['Mistress Ginju'], ['Kzubug'], ['Sloomi'], ['Hreesh','Hreesh Nakheez'], ['Inishka'],
    ['Tower of Learning'], ["Delver's Guild"], ["Delver's Stone"], ['King Khanibarr'],
    ['Kumapirra'], ['Azgarlu'], ['Nanahi the Unsleeping','Nanahi'], ['Imlao the Sightless','Imlao'],
    ['Harlyao Key Talisman'], ["Nao'ung"], ['Naoungine'], ['Oliphanti'], ['Omgurku Exodus'],
    ['Highplains'], ['Spirit Communions'], ['Gorkunash'], ['Hachutukara','Hachutukaya'],
    ['The Breath','Breath'], ['Hronu'], ['Kruru'], ['Muunu'], ['Naru'], ['Tothu'], ['Uung'], ['Anan'],
    ['Drenkirra'], ['Fey-knot'], ['Three-Fish Pie'], ['Nine Leaf Tea'], ['Boney Shinjimi'],
    ['Cloud Forest'], ['Tanka'], ['Mao’ao','Mao-ao'], ['Kenkari'], ['Tletingan'], ['Rakakoan'],
    ['Grehlr'], ['Dabinggi-hound'], ['Gar-wolf'], ['Uumkao’ii','Uumkaoii'], ['Puktuk'], ['Pingdort'], ['Skeeri'], ['Tzatzul'],
    ['Moot'], ['Voorg-Ass'], ['Honeyfuzzle'], ['Nazgraku'], ['Hronal'], ['Tothal'], ['Kanthic'], ['Ohthic'],
    ['Leaf'], ['Tea Grinder'], ['Shattercasks','Shattercask'], ['Hrekemgi'], ['Pakapohi'],
    ['Gorobi Ginju','Gorobi'], ['Gikali Ginju','Gikali'], ['Aliri Ginju','Aliri'],
    ['Gantami Ginju','Gantami'], ['Furunji Funji','Furunji'], ['Foroji Funji','Foroji'],
    ['Namu’i u Hakaru','Namu’i'], ['Taku’a ao Hakaru','Taku’a'], ['Kaboku Kunji','Kaboku'],
    ['Kinami Kunji','Kinami'], ['Dzibim Khibu','Dzibim'], ['Dzahiri Khibu','Dzahiri'],
    ['Nashka Khibu','Nashka','Nashkha'], ['Binding Hatayap','Binding'], ['Oddclaw','Oddclaw Unumanuk'],
    ['Tooth Hatayap','Tooth'], ['Hammerhead Tuhupnuk','Hammerhead'], ['Talisman Hatayap'],
    ['Bowstring Hatayap','Bowstring'], ['Bird Bone'], ['Khazud'], ['Chief Unek-tai','Chief Unek-tai of the Hrekemgi Omgurku','Unek-tai'],
    ['Chief Nakaraka','Chief Nakaraka of the Pakapohi Porakaneki','Nakaraka'], ['Hrekemgi Omgurku'], ['Pakapohi Porakaneki'],
  ].map(([title,...aliases]) => Object.freeze({ title, description: '', aliases: [title,...aliases] }))); // Authored names and aliases; descriptions deliberately blank.
  const ENCHANT_EFFECTS = Object.freeze({
    fury: ['furiousStamina'], moralized: ['moralizedStamina'],
    resolve: ['resoluteFooting','resoluteHealth'], burning: ['burningHealth'],
    frostbitten: ['frostbittenStamina'], mirrored: ['mirroredHealth'],
    livingFlame: ['burningHealth','kindlingHealth'],
    feyDementedStamina: ['dementedStamina'],
    feyPanickedStamina: ['panickedStamina'], feyHypedPulse: ['hypedStamina'],
    feyTurnabout: ['falseBearing'], feyDreadPulse: ['dread'], sicced: ['sicced'],
  }); // Legacy enchantments whose produced resource IDs are implemented by their trigger handlers rather than definition fields.
  const normalize = text => String(text || '').normalize('NFC').replace(/[’‘]/g, "'"); // Ordinary leaf, tooth, hollow and binding are not lore.
  const escape = text => text.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
  const loreNames = new Map(); // Canonical titles shared by spelling variants.
  for (const entry of LORE) for (const alias of entry.aliases) loreNames.set(normalize(alias), entry.title);
  const lorePattern = new RegExp('(?<![\\p{L}\\p{N}])(?:' +
    [...loreNames.keys()].sort((a,b) => b.length-a.length).map(escape).join('|') +
    ')(?![\\p{L}\\p{N}])', 'gu'); // Longest match avoids unlocking incidental substrings.
  let identity = null; // Active character ID; no cross-character discoveries.
  let state = null; // Character's in-memory discovery sets.
  let observed = new WeakMap(); // Cache the exact appearance refs seen for each encountered specimen.
  let batchDepth = 0; // Coalesce a burst into one saved snapshot.
  let dirty = false; // Only first-time additions require save work.
  let lastEvent = null; // Mobile diagnostics.
  let lastError = null; // Optional discovery hooks report failures without breaking gameplay transactions.
  const validStrings = list => (Array.isArray(list) ? list.filter(value => typeof value === 'string' && value.length > 0 && value.length <= 200) : []);
  function load() {
    const profile = window.__hobunjiPlayerProfile;
    const id = profile?.characterId;
    if (!id || window.__hobunjiCutscenePreview) return null;
    if (identity === id && state) return state;
    try { window.RewardReadout?.clearDiscoveries?.(); } catch (error) { lastError = String(error); }
    identity = id;
    observed = new WeakMap();
    dirty = false;
    let raw = profile.compendiumDiscoveries;
    if (!raw) try {
      raw = JSON.parse(localStorage.getItem('hobunjiSaveMeta') || 'null')?.characters?.find(ch => ch.id === id)?.compendiumDiscoveries;
    } catch (_) {}
    state = { effects: new Set(validStrings(raw?.effects)), lore: new Set(validStrings(raw?.lore)), wildlife: new Map() };
    for (const [kind, row] of Object.entries(raw?.wildlife && typeof raw.wildlife === 'object' ? raw.wildlife : {})) {
      if (!kind || !row || typeof row.label !== 'string') continue;
      state.wildlife.set(kind, { label: row.label, patterns: new Set(validStrings(row.patterns)), primary: new Set(validStrings(row.primary)), secondary: new Set(validStrings(row.secondary)) });
    }
    return state;
  }
  function snapshot() {
    const s = load();
    if (!s) return { version: 1, effects: [], lore: [], wildlife: {} };
    return { version: 1, effects: [...s.effects], lore: [...s.lore], wildlife: Object.fromEntries([...s.wildlife].map(([kind,row]) =>
      [kind,{ label: row.label, patterns:[...row.patterns], primary:[...row.primary], secondary:[...row.secondary] }])) };
  }
  function persist() {
    if (!dirty || batchDepth) return;
    const profile = window.__hobunjiPlayerProfile;
    if (!profile || profile.characterId !== identity) return;
    const record = snapshot(); // Shared character save helper includes pending changes in folder/cloud captures.
    profile.compendiumDiscoveries = record;
    try { window.CharacterMetaSave?.schedule?.({ compendiumDiscoveries: record }); dirty = false; }
    catch (error) { lastError = String(error); } // Keep the live record and retry at the next discovery batch.
  }
  function batch(callback) {
    batchDepth++;
    try { return callback(); } finally { batchDepth--; persist(); }
  }
  function changed(label, notify) {
    dirty = true;
    lastEvent = label;
    if (notify !== false && window.__hobunjiGameStarted === true) {
      try { window.RewardReadout?.enqueueDiscovery?.(label); } catch (error) { lastError = String(error); }
    }
    persist();
  }
  function discoverEffect(id, notify = true) {
    const rs = window.ResourceSystem;
    const def = rs?.AFFLICTIONS?.[id] || rs?.TIMED_DEBUFFS?.[id];
    const s = load();
    if (!s || !def || s.effects.has(id)) return false;
    s.effects.add(id);
    changed(def.name || id, notify);
    return true;
  }
  function playerEffect(entity, id) {
    if (entity && entity === window.Combat?.deps?.player && window.__hobunjiGameStarted === true) discoverEffect(id);
  }
  function masteryOption(option, notify) {
    if (!option) return;
    for (const id of [...Object.keys(option.afflictions || {}), ...Object.keys(option.quickBonusAfflictions || {}), option.quickBonusDebuff?.id].filter(Boolean)) discoverEffect(id, notify);
  }
  function enchantments(raw, notify) {
    if (!raw) return;
    const es = window.EnchantmentSystem;
    const clean = es?.cleanWeaponState?.(raw) || raw;
    for (const id of [...(clean.base || []), ...Object.values(clean.flourishes || {})]) {
      const def = es?.DEFINITIONS?.[id];
      if (!def) continue;
      const fey = window.FeyIllusions?.EFFECTS?.[id]; // Reuse the authored Fey source where available.
      for (const effect of [...(ENCHANT_EFFECTS[id] || []), def.hitAffliction?.id, def.grantAffliction?.id, fey?.affliction, fey?.grant, fey?.debuff].filter(Boolean)) discoverEffect(effect, notify);
    }
  }
  function inventoryItem(key, def, notify = true) {
    if (!load()) return;
    batch(() => {
      if (def?.masteryUnlock) window.CombatProgression?.discoverLessonEffects?.(def.masteryUnlock, notify);
      if (notify && window.SCRATCHBONES_CONFIG?.game?.livestock?.itemKinds?.[key] && (def?.tags?.includes('Baby') || def?.tags?.includes('Fertile'))) offspring(key, null); // Generic new offspring reveal species only; the lineage transaction records exact traits.
      if (typeof key === 'string' && (def?.harlyaoBoundRelic || /^(captainBound_|harlyaoBound_|feyBound_)/.test(key))) {
        const relic = key.startsWith('captainBound_') ? window.BanditCaptainArmaments?.decodeBoundKey?.(key) : window.HarlyaoRelics?.decodeBoundKey?.(key);
        enchantments(relic?.enchantments, notify);
      }
    });
  }
  function gearChanged(gear, notify = true) {
    if (!load() || !gear) return;
    batch(() => {
      window.CombatProgression?.discoverDefaultEffects?.(gear, notify);
      for (const [key, raw] of Object.entries(gear.weaponEnchantments || {})) if (gear.tools?.[window.EnchantmentSystem?.itemKeyFor?.(key) || key]) enchantments(raw, notify);
      for (const entry of gear.trinkets || []) {
        const effects = window.TrinketSystem?.DEFINITIONS?.[entry?.id]?.effects;
        for (const id of Object.keys(effects?.afflictions || {})) discoverEffect(id, notify);
        for (const id of Object.keys(effects?.timedDebuffs || {})) discoverEffect(id, notify);
      }
    });
  }
  function seedOwned(gear, inventory, definitions) {
    batch(() => {
      gearChanged(gear, false);
      for (const [key, count] of Object.entries(inventory || {})) if (Number(count) > 0) inventoryItem(key, definitions?.[key], false);
      window.CombatProgression?.discoverLearnedEffects?.(false);
      const player = window.Combat?.deps?.player;
      for (const [id, amount] of Object.entries(player?.afflictions || {})) if (amount > 0) discoverEffect(id, false);
      for (const effect of window.ResourceSystem?.getTimedDebuffs?.(player) || []) if (effect.remainingS > 0) discoverEffect(effect.id, false);
    });
  }
  function dialogue(text) {
    const s = load();
    if (!s || window.__hobunjiGameStarted !== true || !text) return;
    const message = normalize(text).replace(/<[^>]*>/g, '');
    batch(() => {
      for (const match of message.matchAll(lorePattern)) {
        const title = loreNames.get(match[0]);
        if (!title || s.lore.has(title)) continue;
        s.lore.add(title);
        changed(title, true);
      }
    });
  }
  function observe(actor) {
    const s = load();
    if (!window.__hobunjiGameStarted || !s || !actor || actor.isBandit || actor.isCompanion || actor.combatTutorialTarget) return;
    const previous = observed.get(actor); // A later-assigned genotype or rendered palette must be discoverable on the next valid encounter.
    if (previous && previous.genotype === actor.genotype && previous.skeeriPalette === actor.skeeriPalette && previous.tzatzulIdentity === actor.tzatzulIdentity) return;
    const raw = actor.creatureKey;
    if (!raw || actor.def?.humanoid || actor.isMinion || /skeleton|lich|bandit|maskbound|rootledoot/i.test(raw)) return;
    const genetics = window.CreatureGenetics;
    const kind = /^skeeri-(small|medium|large)$/.test(raw) ? 'skeeri' : genetics?.SPECIES_ALIAS?.[raw] || raw;
    const hasAnimalTraits = actor.genotype || actor.skeeriPalette || actor.tzatzulIdentity || genetics?.PATTERN_DEFS?.[kind] || actor.def?.diet;
    if (!hasAnimalTraits) return;
    let traits = null; // Uninitialized genetics must not interrupt world updates.
    try { if (actor.genotype) traits = genetics?.genotypeTraits?.(kind, actor.genotype); } catch (_) { return; }
    if (actor.genotype && !traits && !actor.skeeriPalette && !actor.tzatzulIdentity) return;
    const colors = traits?.colors || [];
    const expressed = (traits?.patterns || []).filter(layer => layer.enabled); // Carried but unexpressed alleles are not observations.
    const patterns = expressed.map(layer => layer.label || layer.id);
    const primary = colors.filter(color => color.id === 'base').map(color => color.color);
    // Legacy saves may store the secondary pigment on the expressed pattern, not the secondary gene.
    const primarySet = new Set(primary.map(color => String(color || '').toLowerCase())); // Exclude markings rendered in the primary pigment.
    const secondary = expressed.map(layer => layer.color).filter(color => color && !primarySet.has(String(color).toLowerCase()));
    for (const color of colors) {
      if (color.id === 'secondary' && expressed.some(layer => String(layer.color || '').toLowerCase() === String(color.color || '').toLowerCase())) secondary.push(color.color);
    }
    if (actor.skeeriPalette) { primary.push(actor.skeeriPalette.body); if (actor.skeeriPalette.pattern) { secondary.push(actor.skeeriPalette.pattern); patterns.push('Skeeri markings'); } }
    if (actor.tzatzulIdentity?.tintHex) primary.push(actor.tzatzulIdentity.tintHex);
    observed.set(actor, {genotype:actor.genotype, skeeriPalette:actor.skeeriPalette, tzatzulIdentity:actor.tzatzulIdentity});
    batch(() => {
      let row = s.wildlife.get(kind);
      if (!row) {
        const label = kind === 'skeeri' ? 'Skeeri' : actor.def?.label && raw === kind ? actor.def.label : kind.replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
        row = { label, patterns: new Set(), primary: new Set(), secondary: new Set() };
        s.wildlife.set(kind, row);
        changed(label + ' (Wildlife)', true);
      }
      const add = (set, values, label, color = false) => {
        for (let value of values) {
          if (color && !/^#[0-9a-f]{6}$/i.test(value || '')) continue;
          if (typeof value !== 'string' || !value) continue;
          if (color) value = value.toLowerCase();
          if (set.has(value)) continue;
          set.add(value);
          changed(row.label + ' — ' + label + ': ' + value, true);
        }
      };
      add(row.patterns, patterns, 'pattern');
      add(row.primary, primary, 'primary color', true);
      add(row.secondary, secondary, 'secondary color', true);
    });
  }
  // Only successful gameplay interactions, never a world/visibility tick.
  function wildlifeCombat(target, attacker) {
    const player = window.Combat?.deps?.player; // Local player identity; AI battles and remote players do not teach us.
    if (!player || !target || !attacker) return;
    if (attacker === player) observe(target);
    else if (target === player) observe(attacker);
  }
  function offspring(itemKey, genotype) {
    if (!window.__hobunjiGameStarted) return;
    const kinds = window.SCRATCHBONES_CONFIG?.game?.livestock?.itemKinds; // Canonical hatchable and baby item mapping.
    const kind = kinds?.[itemKey] || (itemKey === 'tzatzulEgg' ? 'tzatzul' : null);
    if (!kind) return; // Ordinary eggs, hides, meat and unrelated pickups are not offspring.
    const skeeriPalette = kind === 'skeeri' && genotype?.base?.color
      ? { body:genotype.base.color, pattern:genotype.skeeriPattern || genotype.secondary?.color } : null; // Saved brood colors, not a new roll.
    observe({creatureKey:kind, genotype, skeeriPalette, def:{diet:'offspring'}});
  }
  window.CompendiumDiscovery = Object.freeze({
    playerEffect, discoverEffect, masteryOption, inventoryItem, gearChanged, seedOwned, dialogue, wildlifeCombat, wildlifeLoot: observe, offspring,
    hasEffect: id => load()?.effects.has(id) === true,
    loreEntries: () => { const s = load(); return LORE.filter(entry => s?.lore.has(entry.title)).map(({title,description}) => ({title,description})); },
    wildlifeEntries: () => Object.values(snapshot().wildlife),
    snapshot, debugSnapshot: () => ({...snapshot(), characterId: identity, lastEvent, lastError}),
  });
})();