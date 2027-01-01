(() => {
  'use strict';
  if (window.AnimalHides) return;

  // Hide rarity is a view of CreatureGenetics.sellValueFor, not a second rarity roll.
  const RARITY_STARS = Object.freeze({ Common: 1, Distinctive: 2, Striking: 3, Rare: 4, Exceptional: 5 });
  const HIDE_KEYS = new Set(['garWolfHide', 'alphaGarWolfHide', 'dabinggiHoundHide', 'grehlrHide', 'drenkirraHide']); // Known butcher outputs; new species can use the same Hide suffix.
  const debug = { recorded: 0, consumed: 0, transferred: 0, lastAction: 'not used', lastKey: null, errors: [] }; // Read from Shipping Box's mobile debug panel.
  let pack = Object.create(null); // Per-unit hides carried by the current world member, parallel to the count-based inventory.
  let shipping = Object.create(null); // Deposit-ordered Shipping Box slots, including nulls for legacy hides; keeps midnight eligibility tied to actual units.
  const recordSignatures = new WeakMap(); // Cache canonical signatures for immutable saved hide records during Pack/Shipping UI rebuilds.

  function isHide(key) {
    return typeof key === 'string' && (HIDE_KEYS.has(key) || /^[a-z][a-z0-9]*Hide$/i.test(key));
  }
  function clone(value) {
    if (value == null) return null;
    try { return JSON.parse(JSON.stringify(value)); }
    catch (error) { debug.errors.push('clone: ' + String(error?.message || error)); return null; }
  }
  function count(value) { return Math.max(0, Math.floor(Number(value) || 0)); }
  function price(value, fallback = 1) {
    const amount = Number(value);
    return Number.isFinite(amount) && amount > 0 ? Math.max(1, Math.round(amount)) : Math.max(1, Math.round(Number(fallback) || 1));
  }
  function bucket(scope) { return scope === 'shipping' ? shipping : pack; }
  function signature(record) {
    if (record == null || typeof record !== 'object') return 'generic';
    if (recordSignatures.has(record)) return recordSignatures.get(record);
    const value = window.InventoryStacks?.genotypeKey?.(record) || JSON.stringify(record); // Exact coat/paint/quality identity; not merely the five-star tier.
    recordSignatures.set(record, value);
    return value;
  }
  function variantFor(record) { return 'hide:' + signature(record); }
  function makeRecord(key, creature, baselinePrice) {
    const rawKind = creature?.creatureKey || creature?.animalKey || creature?.kind || null; // The dead specimen supplies its actual appearance, not a newly rolled animal.
    const kind = window.CreatureGenetics?.SPECIES_ALIAS?.[rawKind] || rawKind; // Alpha and den-mother variants use their underlying coat species.
    const normalized = creature?.genotype
      ? window.CreatureGenetics?.normalizeLegacyGenotype?.(kind, creature.genotype) || creature.genotype
      : null;
    const genotype = clone(normalized); // Future fur clothing can reconstruct every visible color/pattern and optional paint layer.
    const value = genotype ? window.CreatureGenetics?.sellValueFor?.(genotype, kind) : null; // The exact existing livestock rarity/value function.
    const animalValue = Number.isFinite(Number(value?.amount)) && Number(value.amount) >= 100 ? Number(value.amount) : 100;
    const rarityTier = RARITY_STARS[value?.tier] ? value.tier : 'Common';
    const traits = genotype ? window.CreatureGenetics?.genotypeTraits?.(kind, genotype) : null;
    const skeeriCoat = /^skeeri-(?:small|medium|large)$/.test(String(rawKind)) ? creature?.skeeriPalette : null; // Encounter palettes replace breeding genotypes for Skeeri.
    const tzatzulTint = /^tzatzul(?:-hatchling)?$/.test(String(rawKind)) && /^#[0-9a-f]{6}$/i.test(creature?.tzatzulIdentity?.tintHex || '')
      ? creature.tzatzulIdentity.tintHex : null; // Tzatzul keep their own unique body hue even without a breedable genotype.
    const coatColors = skeeriCoat && /^#[0-9a-f]{6}$/i.test(skeeriCoat.body || '')
      ? [{id:'base',label:'Fur',color:skeeriCoat.body}, ...(/^#[0-9a-f]{6}$/i.test(skeeriCoat.pattern || '') ? [{id:'markings',label:'Markings',color:skeeriCoat.pattern}] : [])]
      : []; // Individually dyed fur and markings survive butchering and shipping.
    const appearance = {
      baseColor: coatColors[0]?.color || tzatzulTint || genotype?.base?.color || null,
      colors: clone(coatColors.length ? coatColors : (tzatzulTint ? [{id:'base',label:'Fur',color:tzatzulTint}] : (traits?.colors || []))) || [],
      patterns: clone((traits?.patterns || []).filter(layer => layer.enabled)) || [],
      colorPoolPaint: clone(genotype?.colorPoolPaint || null),
    }; // Display-ready visible coat summary; complete genetic/paint data also stays in genotype.
    return {
      schema: 1, itemKey: key, sourceKind: rawKind, kind, genotype, appearance,
      ...(window.VeteranWildlife?.valid(creature?.veteran) ? {veteran:window.VeteranWildlife.valid(creature.veteran), veteranAdjective:window.VeteranWildlife.tier(creature.veteran).label} : {}),
      rarity: { tier: rarityTier, animalValue, comparison: value?.comparison || 'Plain specimen', contrastScore: Number(value?.contrastScore) || 0 },
      stars: RARITY_STARS[rarityTier],
      sellPrice: price(price(baselinePrice) * animalValue / 100),
    };
  }
  function recordFromCreature(key, creature, quantity, baselinePrice) {
    if (!isHide(key) || count(quantity) < 1) return null;
    const record = makeRecord(key, creature, baselinePrice);
    const list = pack[key] || (pack[key] = []); // One snapshot per acquired unit, even when a creature drops several hides.
    for (let i = 0; i < count(quantity); i++) list.push(clone(record));
    debug.recorded += count(quantity);
    debug.lastAction = 'butcher';
    debug.lastKey = key;
    return clone(record);
  }
  function groupsFor(key, total) {
    if (!isHide(key)) return null;
    const available = count(total); // The game's count inventory is authoritative for legacy/missing metadata.
    const records = (pack[key] || []).slice(0, available);
    const groups = new Map(); // Identical full genotypes/paint/rarity stack together, unlike merely matching stars.
    for (const record of records) {
      const variant = variantFor(record);
      const group = groups.get(variant);
      if (group) group.count++;
      else groups.set(variant, { variant, count: 1, stars: record.stars, hideRecord: clone(record) });
    }
    if (available > records.length) groups.set('hide:generic', { variant: 'hide:generic', count: available - records.length, stars: null, hideRecord: null }); // Legacy hides have no known star rating.
    return [...groups.values()];
  }
  function selectUnits(key, quantity, scope, baselinePrice, availableCount, variant = null, options = {}) {
    if (!isHide(key) || !['pack', 'shipping'].includes(scope)) return { ok: false, total: 0, records: [] };
    const wanted = count(quantity), available = count(availableCount);
    if (!wanted || wanted > available) return { ok: false, total: 0, records: [] };
    const list = bucket(scope)[key] || [];
    const choices = []; // Candidate units preserve physical shipping-slot order; legacy items retain null records.
    if (scope === 'shipping') {
      for (let i = 0; i < available; i++) {
        const record = list[i] || null;
        choices.push({ index: i, record, value: price(record?.sellPrice, baselinePrice), variant: record ? variantFor(record) : 'hide:generic' });
      }
    } else {
      for (let i = 0; i < Math.min(list.length, available); i++) {
        const record = list[i];
        choices.push({ index: i, record, value: price(record?.sellPrice, baselinePrice), variant: variantFor(record) });
      }
      for (let i = list.length; i < available; i++) choices.push({ index: -1, record: null, value: price(baselinePrice), variant: 'hide:generic' });
    }
    const eligibleCount = scope === 'shipping' && options.eligibleCount != null
      ? Math.min(available, count(options.eligibleCount)) : available; // Midnight sales may only touch the oldest pre-cutoff shipping slots.
    const eligible = choices.filter(unit => (variant == null || unit.variant === variant)
      && (scope !== 'shipping' || unit.index < eligibleCount));
    const pendingFirst = scope === 'shipping' ? Math.min(available, count(options.pendingFirst)) : 0; // Withdrawals reduce previously marked stock before fresh deposits.
    if (pendingFirst > 0) eligible.sort((a, b) => (a.index < pendingFirst ? 0 : 1) - (b.index < pendingFirst ? 0 : 1) || a.value - b.value || a.index - b.index);
    else if (variant == null) eligible.sort((a, b) => a.value - b.value || a.index - b.index); // Ordinary sales protect high-value specimens.
    if (wanted > eligible.length) return { ok: false, total: 0, records: [] };
    const units = eligible.slice(0, wanted);
    return {
      ok: true, total: units.reduce((sum, unit) => sum + unit.value, 0),
      records: units.filter(unit => unit.record).map(unit => clone(unit.record)),
      units: units.map(unit => (unit.record ? clone(unit.record) : null)), // Preserve generic slots when transferring into the Shipping Box.
      indices: units.filter(unit => unit.index >= 0).map(unit => unit.index),
      count: wanted,
      pendingConsumed: units.filter(unit => unit.index >= 0 && unit.index < pendingFirst).length,
    };
  }
  // Merchant previews need two numbers, not cloned specimens or sorted unit lists.
  function packSaleSummary(key, baselinePrice, availableCount) {
    const available = count(availableCount); // The count inventory remains authoritative for legacy and tracked hides.
    if (!isHide(key) || !Number.isFinite(available) || !available) return { ok: false, total: 0, lowest: 0, count: 0 };
    const list = pack[key] || [];
    const tracked = Math.min(list.length, available); // Ignore any metadata beyond the actual owned count.
    const genericPrice = price(baselinePrice);
    let total = (available - tracked) * genericPrice; // Price implicit legacy slots in constant time.
    let lowest = available > tracked ? genericPrice : Infinity;
    for (let i = 0; i < tracked; i++) {
      const value = price(list[i]?.sellPrice, baselinePrice);
      total += value;
      lowest = Math.min(lowest, value);
    }
    return { ok: true, total, lowest, count: available };
  }
  function quote(key, quantity, scope = 'pack', baselinePrice = 1, availableCount = quantity, variant = null, options = {}) {
    const result = selectUnits(key, quantity, scope, baselinePrice, availableCount, variant, options); // Read-only price preview for Pack, Store and Shipping.
    return { ok: result.ok, total: result.total, count: result.count || 0 };
  }
  function consume(key, quantity, scope = 'pack', baselinePrice = 1, availableCount = quantity, variant = null, options = {}) {
    const selection = selectUnits(key, quantity, scope, baselinePrice, availableCount, variant, options);
    if (!selection.ok) return selection;
    const store = bucket(scope);
    const list = store[key] || [];
    for (const index of selection.indices.sort((a, b) => b - a)) if (index < list.length) list.splice(index, 1); // Descending indices preserve the remaining physical slot order.
    if (!list.length) delete store[key];
    debug.consumed += selection.count;
    debug.lastAction = 'consume ' + scope;
    debug.lastKey = key;
    return selection; // Caller decrements the physical inventory count; final values must not receive another star multiplier.
  }
  function transfer(key, quantity, from, to, fromCount, baselinePrice = 1, options = {}) {
    if (!isHide(key) || from === to || !['pack', 'shipping'].includes(from) || !['pack', 'shipping'].includes(to)) return { ok: false, count: 0, total: 0 };
    const taken = consume(key, quantity, from, baselinePrice, fromCount, null, options);
    if (!taken.ok) return taken;
    const destination = bucket(to);
    const list = destination[key] || (destination[key] = []); // Existing inventory owns authoritative counts, this array owns each coat.
    if (to === 'shipping') taken.units.forEach(record => list.push(record)); // Nulls retain old/generic hides' deposit position through midnight.
    else taken.records.forEach(record => list.push(record)); // Pack's compact tracked list keeps legacy extras as implicit slots.
    debug.transferred += taken.count;
    debug.consumed -= taken.count; // Moving between inventories is not a sale or destruction.
    debug.lastAction = from + ' to ' + to;
    return taken;
  }
  function clearShipping() { shipping = Object.create(null); debug.lastAction = 'clear shipping'; }
  function commitFarmStorage(key, amount, direction, packCount, store, next, commit) {
    if (!isHide(key)) return commit(next, store);
    const prior = (pack[key] || []).slice(); // Immutable recorded coats, in their original acquisition order.
    const stored = (store.__animalHides?.[key] || []).slice(0, count(store[key]));
    while (stored.length < count(store[key])) stored.push(null);
    if (direction === 'deposit') {
      const selected = consume(key, amount, 'pack', 1, packCount);
      if (!selected.ok) return false;
      stored.push(...selected.units);
    } else {
      const taken = stored.splice(0, amount).filter(Boolean);
      if (taken.length) pack[key] = [...prior, ...taken];
    }
    next.__animalHides = { ...store.__animalHides };
    if (stored.length) next.__animalHides[key] = stored; else delete next.__animalHides[key];
    let saved = false;
    try { saved = commit(next, store) === true; } catch (_) {}
    if (!saved) { if (prior.length) pack[key] = prior; else delete pack[key]; }
    debug.lastAction = saved ? 'farm storage ' + direction : 'farm storage rollback';
    return saved;
  }
  function serializeShipping() { return clone(shipping) || {}; } // World-owned, not tied to the depositing member.
  function restoreShipping(saved, contents = {}) {
    shipping = Object.create(null);
    for (const [key, list] of Object.entries(saved || {})) {
      if (!isHide(key) || !Array.isArray(list)) continue;
      shipping[key] = clone(list.slice(0, count(contents[key])).map(record => record?.itemKey === key ? record : null)) || [];
    }
  }
  function serialize() {
    const records = {}; // World-member save payload includes the Pack's exact remaining hides, not the Shipping Box's unsaved counts.
    for (const [key, list] of Object.entries(pack)) if (isHide(key) && list.length) records[key] = clone(list);
    return { version: 1, pack: records };
  }
  function restore(data, inventory = {}) {
    pack = Object.create(null);
    shipping = Object.create(null); // The Shipping Box itself currently has no persisted contents, so never resurrect orphaned transit metadata.
    for (const [key, list] of Object.entries(data?.pack || {})) {
      if (!isHide(key) || !Array.isArray(list)) continue;
      const available = count(inventory[key]); // Never restore more records than actually owned items.
      const valid = list.slice(0, available).filter(record => record && typeof record === 'object' && record.itemKey === key && Number.isFinite(Number(record.sellPrice)));
      if (valid.length) pack[key] = clone(valid);
    }
    debug.lastAction = 'restore';
    return getDebug();
  }
  function describe(record) {
    if (!record) return 'Legacy hide; its original coat was not recorded.';
    const appearance = record.appearance || {};
    const colors = (appearance.colors || []).map(color => (color.label || color.id || 'Coat') + ' ' + (color.colorName || color.color || ''));
    const patterns = (appearance.patterns || []).map(layer => (layer.label || layer.id) + ' ' + (layer.colorName || layer.color || ''));
    const paint = appearance.colorPoolPaint ? ['custom coat paint preserved'] : [];
    return [record.veteranAdjective, record.rarity?.tier || 'Common', record.rarity?.comparison, ...colors, ...patterns, ...paint].filter(Boolean).join(' · ');
  }
  function getDebug() {
    const totals = state => Object.fromEntries(Object.entries(state).map(([key, list]) => [key, list.length]));
    return { ...debug, pack: totals(pack), shipping: totals(shipping), errors: debug.errors.slice(-8) };
  }
  // Put exact specimens back in the Pack (trade-crate take-back / rollback). Caller restores the count.
  function restoreUnits(key, records) {
    if (!isHide(key) || !Array.isArray(records)) return false;
    const valid = records.filter(record => record && record.itemKey === key);
    if (valid.length) pack[key] = [...(pack[key] || []), ...clone(valid)];
    return true;
  }
  window.AnimalHides = Object.freeze({ isHide, makeRecord, recordFromCreature, groupsFor, packSaleSummary, quote, consume, restoreUnits, transfer, clearShipping, commitFarmStorage, serializeShipping, restoreShipping, serialize, restore, describe, getDebug });
})();