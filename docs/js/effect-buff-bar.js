(() => {
  'use strict';

  // Shared timed-effect renderer. Alchemy and cooking register independent
  // providers so neither system owns or overwrites the other's HUD entries.
  const providers = new Map(); // Used to gather active effects by source id.
  function createStripState() {
    return { lastRenderKey: null, lastBar: null, iconNodes: new Map() }; // Independent markup and countdown caches per strip.
  }
  const playerStrip = createStripState(); // Used by top-right player providers.
  const targetStrip = createStripState(); // Used by the locked enemy only.
  let targetDebugEntries = []; // Last visible target effects for diagnostics.
  const TIMED_DEBUFF_ICONS = Object.freeze({
    exposed: '🎯', sapped: '🔋', unsteady: '⚖️', reeling: '💥', heavy: '⚓',
    sluggish: '🐌', brittle: '🧊', taxed: '💧', enfeebled: '💔', inhibited: '🚫',
    sicced: '🐾', lingering: '⏳', aggravated: '🩸',
    disoriented: '💫', trembling: '〰️', startled: '❗', potionTolerance: '🧪', knockdown: '⬇️',
    tarred: '🛢️', falseBearing: '🧭',
  }); // Presentation palette for ResourceSystem's timed status IDs.
  const styleDebug = { refreshes: 0, rebuilds: 0, appliedWrites: 0, skippedWrites: 0 }; // Summarized in the mobile Pixel Probe report.

  function registerProvider(sourceId, provider) {
    if (!sourceId || typeof provider !== 'function') return false;
    providers.set(String(sourceId), provider);
    refresh(true);
    return true;
  }

  function unregisterProvider(sourceId) {
    const removed = providers.delete(String(sourceId)); // Used to report whether a provider existed.
    if (removed) refresh(true);
    return removed;
  }

  function appendEntries(entries, sourceId, supplied, onlyBanes = false) {
    for (const raw of supplied || []) {
      if (!raw || (onlyBanes && raw.kind !== 'bane') || (raw.persistent !== true && !(Number(raw.remainingS) > 0))) continue;
      const key = String(raw.key || raw.id || 'effect'); // Namespaces identical IDs from distinct providers.
      entries.push({ ...raw, sourceId, domId: `${sourceId}:${key}`, kind: raw.kind === 'bane' ? 'bane' : 'boon',
        glowColor: raw.glowColor || window.ConditionVisuals?.describe?.(key)?.colorCss || null,
        durationS: raw.persistent === true ? null : Math.max(0.001, Number(raw.durationS) || Number(raw.remainingS) || 1),
        remainingS: raw.persistent === true ? null : Math.max(0, Number(raw.remainingS) || 0),
        stacks: Math.max(1, Math.floor(Number(raw.stacks) || 1)) });
    }
  }

  function activeEntries() {
    const entries = []; // Used to flatten every provider into one stable HUD list.
    for (const [sourceId, provider] of providers) {
      let supplied = [];
      try { supplied = provider() || []; }
      catch (error) { window.__farmLog?.(`[buff-bar] ${sourceId} provider failed: ${error.message}`, 'error'); }
      appendEntries(entries, sourceId, supplied);
    }
    return entries;
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>'"]/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;',
    })[character]);
  }

  let lastPolledRefreshAt = -Infinity; // Per-frame callers poll refresh(false); countdown fills only change by tenths of a percent, so 10 Hz is visually identical.
  function refresh(forceRebuild = false) {
    if (!forceRebuild && typeof performance !== 'undefined') {
      const t = performance.now();
      if (t - lastPolledRefreshAt < 100) return; // Was an element lookup, an entries array and a renderKey string on every frame, even with no effects.
      lastPolledRefreshAt = t;
    }
    const bar = document.getElementById('buffBar'); // Used as the existing top-right effect container.
    if (!bar) return;
    styleDebug.refreshes++;
    renderStrip(bar, activeEntries(), playerStrip, forceRebuild, styleDebug);
  }

  function renderStrip(bar, entries, state, forceRebuild = false, debug = null) {
    const iconNodes = state.iconNodes; // Reuses the strip's existing DOM nodes.
    if (bar !== state.lastBar) { state.lastBar = bar; state.lastRenderKey = null; iconNodes.clear(); }
    const renderKey = entries.map(entry => `${entry.domId}:${entry.stacks}:${entry.label}:${entry.icon}:${entry.kind}:${entry.sourceLabel || entry.sourceId}:${entry.glowColor || ''}:${entry.fractionLabel ? 'with-fraction' : 'without-fraction'}`).join('|'); // Presence changes need a badge node; changing the fraction text alone does not rebuild it.
    if (forceRebuild || renderKey !== state.lastRenderKey) {
      if (debug) debug.rebuilds++;
      state.lastRenderKey = renderKey;
      bar.innerHTML = entries.map(entry => {
        const sourceLabel = entry.sourceLabel || entry.sourceId; // Used in the accessible tooltip.
        const stackBadge = entry.stacks > 1 ? `<span class="buff-icon-stacks">${entry.stacks}</span>` : '';
        const fractionBadge = entry.fractionLabel ? `<span class="buff-icon-fraction" data-fraction="${escapeHtml(entry.domId)}" style="position:absolute;bottom:-1.2em;left:50%;transform:translateX(-50%);font-size:9px;white-space:nowrap;text-shadow:0 1px 2px #000">${escapeHtml(entry.fractionLabel)}</span>` : ''; // Timed festival meals show in-game hours left out of their ten-portion duration.
        // --condition-glow carries the registry color (condition-visuals.js)
        // for streak/glow conditions; style.css owns how the icon uses it.
        const glowStyle = entry.glowColor ? ` style="--condition-glow:${escapeHtml(entry.glowColor)}"` : '';
        return `<div class="buff-icon ${entry.kind}" data-buff="${escapeHtml(entry.domId)}"${glowStyle} title="${escapeHtml(`${entry.label} · ${sourceLabel} · ${entry.stacks} stack${entry.stacks === 1 ? '' : 's'}${entry.persistent ? ' · '+(entry.remainingLabel || 'Conditional') : ''}`)}">
          <span class="buff-icon-glyph">${escapeHtml(entry.icon || '✦')}</span>${stackBadge}${fractionBadge}
          <div class="buff-icon-track"><div class="buff-icon-fill" data-fill="${escapeHtml(entry.domId)}"></div></div>
        </div>`;
      }).join('');
      iconNodes.clear();
      const fills = bar.querySelectorAll('.buff-icon-fill[data-fill]'); // Read only after structural rebuild, never during each countdown tick.
      const fractions = bar.querySelectorAll('.buff-icon-fraction[data-fraction]'); // Each fraction label is resolved once per markup revision.
      for (const fill of fills) iconNodes.set(fill.dataset.fill, { fill, fraction: null });
      for (const fraction of fractions) {
        const nodes = iconNodes.get(fraction.dataset.fraction);
        if (nodes) nodes.fraction = fraction;
      }
    }
    const display = entries.length ? 'flex' : 'none'; // Used to hide the strip without invalidating style on every refresh.
    if (bar.style.display !== display) { bar.style.display = display; if (debug) debug.appliedWrites++; }
    else if (debug) debug.skippedWrites++;
    for (const entry of entries) {
      const nodes = iconNodes.get(entry.domId); // Cached until the icon markup changes; includes both countdown and fraction-label nodes.
      if (!nodes) continue;
      const percentage = entry.persistent === true ? 100 : Math.round(Math.max(0, Math.min(100, entry.remainingS / entry.durationS * 100)) * 10) / 10; // Tenths of a percent avoid subpixel style churn for long buffs.
      const width = `${percentage}%`; // Used as the stable CSS width for unchanged active durations.
      if (nodes.fill) {
        if (nodes.fill.style.width !== width) { nodes.fill.style.width = width; if (debug) debug.appliedWrites++; }
        else if (debug) debug.skippedWrites++;
      }
      const fractionText = entry.fractionLabel || ''; // Used to retain live meal-fraction changes without rebuilding icons.
      if (nodes.fraction) {
        if (nodes.fraction.textContent !== fractionText) { nodes.fraction.textContent = fractionText; if (debug) debug.appliedWrites++; }
        else if (debug) debug.skippedWrites++;
      }
    }
  }

  // Resource-free stack buffs/debuffs (ResourceSystem stack effects) have no timer of their own.
  const STACK_ICONS = Object.freeze({ weightlessStamina: '🪶', windblownStamina: '🌊', leadboundStamina: '⛰', tempered: '◆' });
  function stackEntries(actor) {
    return (window.ResourceSystem?.getStackEffects?.(actor) || []).map(effect => ({
      key: effect.id, label: effect.name, icon: STACK_ICONS[effect.id] || '✦', kind: effect.buff ? 'boon' : 'bane',
      sourceLabel: effect.desc, stacks: effect.stacks, persistent: true, remainingLabel: 'Stacks',
      glowColor: window.ConditionVisuals?.describe?.(effect.id)?.colorCss || null,
    }));
  }

  function targetEntries(actor) {
    const entries = []; // Only actual actor statuses, never local player providers.
    if (!actor) return entries;
    const rs = window.ResourceSystem; // Authoritative timed stack and expiry owner.
    appendEntries(entries, 'combat', (rs?.getTimedDebuffs?.(actor) || []).map(effect => ({
      key: effect.id, label: effect.name || rs?.TIMED_DEBUFFS?.[effect.id]?.name || effect.id,
      icon: TIMED_DEBUFF_ICONS[effect.id] || '☣', kind: 'bane', sourceLabel: 'Combat',
      durationS: effect.durationS, remainingS: effect.remainingS, stacks: effect.stacks,
      glowColor: window.ConditionVisuals?.describe?.(effect.id)?.colorCss || null,
    })), true);
    appendEntries(entries, 'stacks', stackEntries(actor), true);
    appendEntries(entries, 'rangedImpact', window.RangedWeapons?.actorDebuffEntries?.(actor), true);
    appendEntries(entries, 'fey-illusions', (window.FeyIllusions?.actorSymptoms?.(actor) || []).map(effect =>
      effect.timeBasis === 'conditional' ? { ...effect, persistent: true } : effect), true);
    return entries;
  }

  function refreshTarget(bar, actor) {
    if (!bar) return;
    if (!actor && targetStrip.lastBar === bar && targetDebugEntries.length === 0) return;
    const entries = targetEntries(actor); // The selected actor is supplied by PlayerVitals.
    renderStrip(bar, entries, targetStrip);
    targetDebugEntries = entries;
  }

  providers.set('stacks', () => stackEntries(window.Combat?.deps?.player));

  window.EffectBuffBar = {
    registerProvider,
    unregisterProvider,
    refresh,
    getEntries: activeEntries,
    refreshTarget,
    getTargetDebug: () => targetDebugEntries.map(({ label, stacks, remainingS }) => ({ label, stacks, remainingS })),
    getDebug: () => ({ ...styleDebug, activeIcons: playerStrip.iconNodes.size }),
  };
})();
