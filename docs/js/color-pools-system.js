(() => {
  'use strict';

  if (Number(window.ColorPoolsSystem?.version) >= 1) return;

  const VERSION = 1;
  const ACCESS_KEY_ID = 'color_pools_key';
  const MAP_ID = 'map_i_color_pools';
  const PAINT_KEY = 'colorPoolPaint';
  const MAX_FUSED_PATTERNS = 6; // Primary plus at most five same-ink motifs per genetic region.

  let deps = {};
  let overlay = null;
  let selectedStableId = null;
  let draftLayers = {};
  let previewToken = 0; // Invalidates superseded async previews when a user edits or changes animals.
  let previewWork = null; // Serializes expensive animal compositing so sliding controls cannot launch overlapping renders.
  let previewNeedsAnotherPass = false; // Records the latest draft requested while an earlier raster is still running.
  let previewCoalesced = 0; // Mobile debug counter for avoided redundant render requests.
  let previewComposed = 0; // Mobile debug counter for the actual number of composed previews.
  let stylesInjected = false;
  let lastError = null;

  const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
  const title = value => String(value || '').replace(/[-_]+/g, ' ').replace(/\b\w/g, ch => ch.toUpperCase());

  function init(injected = {}) {
    deps = { ...deps, ...injected };
    return api;
  }

  function ownsAccessKey() {
    return !!window.KeyItemSystem?.has?.(ACCESS_KEY_ID);
  }

  function progression() {
    return window.StableAnimalProgression || null;
  }

  function stableMaxLevel(entry) {
    // Companions cap at 30 while mounts/shoulder pets cap at 10, so the
    // altar gate is each animal's own role cap, never the bare global.
    const value = Number((entry && progression()?.maxLevelForEntry?.(entry)) || progression()?.maxLevel);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 10;
  }

  function roleCapText() {
    return 'max level for its role (companion 30, mount/shoulder pet 10)';
  }

  function stableEntries() {
    const list = progression()?.stableEntries?.();
    return Array.isArray(list) ? list : [];
  }

  function canonicalKind(entry) {
    const raw = String(entry?.kind || entry?.species || '').trim().toLowerCase().replace(/_/g, '-');
    return window.CreatureGenetics?.SPECIES_ALIAS?.[raw] || raw;
  }

  function regionsFor(entry) {
    const genotype = entry?.genotype;
    const kind = canonicalKind(entry);
    const spec = window.CreatureGeneticsRender?.SPECIES?.[kind];
    if (!genotype || !spec) return [];
    const regions = [];
    if (genotype.base?.color) regions.push({ id: 'base', label: 'Base coat', color: window.CreatureGeneticsRender?.baseTintColor?.(kind, genotype) || genotype.base.color });
    for (const patternId of spec.patterns || []) {
      if (spec.baseColorPatterns?.includes(patternId)) continue; // Grehlr beard shares the base coat dye and motif; never offer an independent paintable beard region.
      const layer = genotype[patternId];
      if (!layer || layer.enabled === false || !(Number(layer.copies) > 0)) continue;
      const tint = window.CreatureGeneticsRender?.patternTintColor?.(kind, patternId, genotype) || (genotype.secondary?.color ? (spec.primaryColorPatterns?.includes(patternId) ? genotype.base?.color : genotype.secondary.color) : layer.color); // Same inherited pigment as the rendered pattern, not its compatibility mirror.
      if (tint) regions.push({ id: patternId, label: title(patternId), color: tint });
    }
    return regions;
  }

  function eligibleStableAnimals() {
    return stableEntries().filter(entry => Number(entry?.level) >= stableMaxLevel(entry) && entry?.genotype && regionsFor(entry).length);
  }

  function ownedDyes() {
    window.DyeSystem?.ensureCollection?.();
    const catalog = window.DyeSystem?.getCatalog?.() || [];
    return catalog.filter(dye => (dye.group || 'cloth') === 'cloth' && window.DyeSystem?.owns?.(dye.id));
  }

  function availablePatterns() {
    return window.PatternLibrary?.listAvailable?.() || [];
  }
  function overpassUnlocked() {
    const quest = window.BanubuQuestline?.ensureQuestState?.(); // Only the final Quest 2 dialogue commits this world/member progression.
    return Number(quest?.stage) >= 3; // Stage three follows Quest 2's committed turn-in; any future Banubu quest stages retain the earned overpass.
  }
  function paintPatternStack(paint) {
    const primary = paint?.pattern || paint?.patterns?.[0] || (paint?.patternLibraryId ? snapshotPattern(paint.patternLibraryId) : null);
    if (!primary) return [];
    const overpass = (Array.isArray(paint?.patterns) ? paint.patterns[1] : null)
      || (paint?.overpassPatternLibraryId ? snapshotPattern(paint.overpassPatternLibraryId) : null);
    return overpass ? [primary, overpass] : [primary]; // Old single-pattern saves remain valid.
  }

  function selectedEntry() {
    return eligibleStableAnimals().find(entry => String(entry.id) === String(selectedStableId)) || null;
  }

  function paintDescriptor(regionId) {
    return draftLayers?.[regionId] || null;
  }

  function injectStyles() {
    if (stylesInjected) return;
    stylesInjected = true;
    const style = document.createElement('style');
    style.textContent = `
      .cp-overlay{position:fixed;inset:0;z-index:9450;background:rgba(4,7,10,.78);display:flex;align-items:center;justify-content:center;padding:12px;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#eef6f4}
      .cp-modal{width:min(980px,100%);max-height:100%;overflow:auto;border:1px solid rgba(140,205,190,.28);border-radius:16px;background:linear-gradient(180deg,#13201e,#0e1718);box-shadow:0 22px 70px rgba(0,0,0,.58)}
      .cp-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:13px 15px;border-bottom:1px solid rgba(255,255,255,.1)}
      .cp-head h2{font-size:17px;margin:0}.cp-close,.cp-btn{border:1px solid rgba(140,205,190,.32);background:rgba(140,205,190,.11);color:#eef6f4;border-radius:9px;padding:7px 10px;font-weight:750;cursor:pointer}
      .cp-close{width:32px;height:32px;padding:0}.cp-btn.secondary{background:rgba(255,255,255,.055);border-color:rgba(255,255,255,.14)}.cp-btn.good{background:rgba(95,190,130,.14);border-color:rgba(95,190,130,.38)}
      .cp-body{display:grid;grid-template-columns:minmax(260px,340px) minmax(0,1fr);gap:12px;padding:12px}.cp-body>div{min-width:0}.cp-preview-column{position:sticky;top:12px;align-self:start;z-index:2}.cp-card{border:1px solid rgba(255,255,255,.11);background:rgba(255,255,255,.035);border-radius:12px;padding:10px;margin-bottom:9px}
      .cp-card h3{margin:0 0 8px;font-size:12px;text-transform:uppercase;letter-spacing:.35px;color:#bcd5cf}.cp-help{font-size:11px;color:#9eb6b1;line-height:1.4}
      .cp-preview{display:grid;place-items:center;min-width:0;min-height:260px;overflow:hidden;background:#090d0f;border:1px solid rgba(255,255,255,.1);border-radius:12px;background-image:linear-gradient(45deg,rgba(255,255,255,.04) 25%,transparent 25%),linear-gradient(-45deg,rgba(255,255,255,.04) 25%,transparent 25%),linear-gradient(45deg,transparent 75%,rgba(255,255,255,.04) 75%),linear-gradient(-45deg,transparent 75%,rgba(255,255,255,.04) 75%);background-size:18px 18px;background-position:0 0,0 9px,9px -9px,-9px 0}
      .cp-preview canvas{position:static;inset:auto;width:min(360px,100%);height:auto;pointer-events:none;image-rendering:pixelated}.cp-region{border-top:1px solid rgba(255,255,255,.09);padding-top:9px;margin-top:9px}.cp-region:first-child{border-top:0;margin-top:0;padding-top:0}
      .cp-region-title{display:flex;align-items:center;gap:7px;font-size:12px;font-weight:800;margin-bottom:7px}.cp-swatch{width:18px;height:18px;border-radius:50%;border:1px solid rgba(255,255,255,.4)}
      .cp-grid{display:grid;grid-template-columns:1fr 1fr;gap:7px}.cp-grid label{font-size:10px;color:#9eb6b1}.cp-grid select{width:100%;margin-top:3px;background:#111b1c;color:#eef6f4;border:1px solid rgba(255,255,255,.14);border-radius:8px;padding:7px}
      .cp-row{display:flex;gap:7px;flex-wrap:wrap;margin-top:7px}.cp-foot{display:flex;justify-content:flex-end;gap:8px;padding:10px 14px;border-top:1px solid rgba(255,255,255,.1)}
      .cp-fused-row{padding:6px 0 6px 9px;border-left:2px solid rgba(140,205,190,.35);margin-top:7px}.cp-fused-row .cp-row{align-items:center;justify-content:space-between}.cp-fused-select{flex:1;min-width:110px;background:#111b1c;color:#eef6f4;border:1px solid rgba(255,255,255,.14);border-radius:8px;padding:7px}.cp-empty{padding:24px 10px;text-align:center;color:#a8bbb7}.cp-debug{white-space:pre-wrap;word-break:break-word;font:10px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;color:#8fa8a3}
      @media(max-width:700px){.cp-body{display:flex;flex-direction:column}.cp-preview-column{order:-1;top:0;width:100%;padding:6px;border:1px solid rgba(140,205,190,.3);border-radius:12px;background:#111c1b;box-shadow:0 7px 18px rgba(0,0,0,.45)}.cp-preview{min-height:105px;max-height:27dvh}.cp-preview canvas{width:auto;max-width:100%;max-height:25dvh}.cp-grid{grid-template-columns:1fr}}
    `;
    document.head.appendChild(style);
  }

  function close() {
    if (!overlay) return;
    previewToken++; // Close invalidates an in-flight preview before its result can touch another overlay.
    overlay.remove();
    overlay = null;
    selectedStableId = null;
    draftLayers = {};
    deps.setInteractionBlocked?.(false);
  }

  function loadDraft(entry) {
    selectedStableId = entry?.id || null;
    draftLayers = clone(entry?.genotype?.[PAINT_KEY]?.layers || {});
  }

  function ensurePaint(regionId) {
    if (!draftLayers[regionId]) draftLayers[regionId] = {};
    return draftLayers[regionId];
  }

  function snapshotPattern(libraryId) {
    const pattern = libraryId ? window.PatternLibrary?.getById?.(libraryId) : null;
    return pattern ? clone(pattern) : null;
  }

  function setLibraryPattern(regionId, libraryId) {
    const paint = ensurePaint(regionId);
    if (!libraryId) {
      delete paint.patternLibraryId;
      delete paint.pattern;
      delete paint.patterns;
      delete paint.mergedPatterns;
      delete paint.overpassPatternLibraryId;
      if (!paint.dyeId && !paint.dyeHex) delete draftLayers[regionId];
      return;
    }
    const priorOverpass = paintPatternStack(paint)[1]; // A primary replacement retains its earned secondary motif.
    paint.patternLibraryId = libraryId;
    paint.pattern = snapshotPattern(libraryId); // Owns an independent motif snapshot after the library is altered.
    const savedFused = Array.isArray(paint.pattern?.mergedPatterns) ? paint.pattern.mergedPatterns : null;
    if (savedFused) {
      // A saved fused pattern restores its whole same-ink group; the motifs
      // live beside the primary, not inside it, so Apply data stays canonical.
      paint.mergedPatterns = clone(savedFused).slice(0, MAX_FUSED_PATTERNS - 1);
      delete paint.pattern.mergedPatterns;
      delete paint.pattern.fusedPattern;
    }
    if (priorOverpass) paint.patterns = [paint.pattern, priorOverpass];
    else delete paint.patterns;
  }

  function fusedPatternData(regionId) {
    const paint = paintDescriptor(regionId);
    const primary = paintPatternStack(paint)[0];
    const merged = (Array.isArray(paint?.mergedPatterns) ? paint.mergedPatterns : [])
      .filter(pattern => pattern && typeof pattern === 'object').slice(0, MAX_FUSED_PATTERNS - 1);
    if (!primary || !merged.length) return null;
    const data = clone(primary);
    delete data.inkColorHex; // Fused group ink is whichever dye the applying region chooses.
    data.mergedPatterns = clone(merged);
    data.fusedPattern = true;
    return data;
  }

  function saveFusedPattern(regionId, label) {
    const data = fusedPatternData(regionId);
    if (!data || typeof window.PatternLibrary?.saveToLibrary !== 'function') return null;
    const fallback = `${title(data.repoPatternId || data.label || data.id || 'Pattern')} fused`;
    return window.PatternLibrary.saveToLibrary(String(label || '').trim() || fallback, data);
  }

  function addFusedPattern(regionId, libraryId) {
    const paint = ensurePaint(regionId);
    const motif = snapshotPattern(libraryId);
    if (!paintPatternStack(paint)[0] || !motif) return false;
    const existing = Array.isArray(paint.mergedPatterns) ? paint.mergedPatterns : []; // Individual motif placement; all use the primary ink.
    if (existing.length >= MAX_FUSED_PATTERNS - 1) return false;
    paint.mergedPatterns = [...existing, motif];
    return true;
  }

  function removeFusedPattern(regionId, index) {
    const paint = paintDescriptor(regionId);
    if (!Array.isArray(paint?.mergedPatterns) || !Number.isInteger(index) || index < 0 || index >= paint.mergedPatterns.length) return false;
    paint.mergedPatterns.splice(index, 1);
    if (!paint.mergedPatterns.length) delete paint.mergedPatterns;
    return true;
  }

  function setFusedPatternPlacement(regionId, index, pattern) {
    const paint = paintDescriptor(regionId);
    if (!Array.isArray(paint?.mergedPatterns) || !paint.mergedPatterns[index] || !pattern) return false;
    paint.mergedPatterns[index] = clone(pattern);
    return true;
  }

  function setOverpassPattern(regionId, libraryId) {
    if (!overpassUnlocked()) return false; // Quest gate also guards direct UI calls.
    const paint = ensurePaint(regionId), primary = paintPatternStack(paint)[0];
    const second = libraryId ? snapshotPattern(libraryId) : null;
    if (!primary || !second) { delete paint.patterns; delete paint.overpassPatternLibraryId; return false; }
    paint.overpassPatternLibraryId = libraryId;
    paint.patterns = [primary, second]; // Standard shared two-motif renderer.
    return true;
  }
  function setOverpassDye(regionId, dyeId) {
    if (!overpassUnlocked()) return;
    const paint = ensurePaint(regionId), dye = window.DyeSystem?.getById?.(dyeId);
    if (!dye) { delete paint.overpassDyeId; delete paint.overpassDyeHex; return; }
    paint.overpassDyeId = dye.id;
    paint.overpassDyeHex = dye.hex; // Saved on this animal without changing the primary paint color.
  }

  function setDye(regionId, dyeId) {
    const paint = ensurePaint(regionId);
    const dye = window.DyeSystem?.getById?.(dyeId);
    if (!dye) {
      delete paint.dyeId;
      delete paint.dyeHex;
      return;
    }
    paint.dyeId = dye.id;
    paint.dyeHex = dye.hex;
  }

  function cleanDraft() {
    const out = {};
    for (const [regionId, paint] of Object.entries(draftLayers || {})) {
      const pattern = paint?.pattern || (paint?.patternLibraryId ? snapshotPattern(paint.patternLibraryId) : null);
      const dyeHex = paint?.dyeHex || window.DyeSystem?.getById?.(paint?.dyeId)?.hex;
      if (!pattern || !dyeHex) continue;
      const stack = paintPatternStack(paint);
      const mergedPatterns = (Array.isArray(paint.mergedPatterns) ? paint.mergedPatterns : []).filter(pattern => pattern && typeof pattern === 'object').slice(0, MAX_FUSED_PATTERNS - 1).map(clone); // Fused placements persist independently of overpasses.
      const secondary = overpassUnlocked() && stack[1] ? clone(stack[1]) : null;
      if (secondary) secondary.inkColorHex = paint.overpassDyeHex || window.DyeSystem?.getById?.(paint.overpassDyeId)?.hex || secondary.inkColorHex || dyeHex; // Preserve saved two-color paint even if dye catalog changes.
      const primarySnapshot = clone(pattern);
      delete primarySnapshot.mergedPatterns; // Fused motifs persist once, beside the primary.
      delete primarySnapshot.fusedPattern;
      out[regionId] = { ...clone(paint), dyeHex, pattern: primarySnapshot, patterns: secondary ? [clone(primarySnapshot), secondary] : [clone(primarySnapshot)], mergedPatterns }; // Existing single paint remains the default.

    }
    return out;
  }

  function previewPrimaryPatternPaint(currentPaint, draftPattern) {
    const draft = clone(draftPattern); // Unsaved authoring preview must replace the primary motif in the renderable pattern stack.
    const second = Array.isArray(currentPaint?.patterns) ? currentPaint.patterns[1] : null; // Preserves the saved overpass and its separate ink.
    return { ...clone(currentPaint), pattern: draft, patterns: second ? [draft, clone(second)] : [draft] };
  }

  function invalidateLiveAnimal(entry) {
    const actors = [
      ...(window.Combat?.deps?.companionObjects || []),
      ...(window.Combat?.deps?.shoulderPetObjects || []), // Repaint perched attachments without restoring combat membership.
      window.Mounts?.rideEntity,
    ].filter(Boolean);
    for (const actor of actors) {
      const sameGenotype = actor.genotype === entry.genotype;
      const sameStableId = String(actor.stableId || actor.stabledId || actor.stableEntryId || '') === String(entry.id || '');
      if (!sameGenotype && !sameStableId) continue;
      actor._genotypeReadyFrames = null;
      actor._genotypeLogged = new Set(); // game.js calls .has()/.add() on this per-frame genotype diagnostic cache after repaint.
      actor.currentFrameUrl = null;
      actor._blinkAppliedShut = null;
    }
    window.dispatchEvent(new CustomEvent('hobunji:stable-animal-appearance-changed', { detail: { stableId: entry.id } }));
  }

  function drawPreview() {
    previewToken++;
    if (previewWork) {
      previewNeedsAnotherPass = true;
      previewCoalesced++;
      return previewWork; // Only one render at a time; any number of rapid edits collapse into one latest-draft refresh.
    }
    previewWork = (async () => {
      do {
        previewNeedsAnotherPass = false;
        await drawPreviewFrame();
      } while (previewNeedsAnotherPass && overlay?.isConnected);
    })().finally(() => { previewWork = null; });
    return previewWork;
  }

  async function drawPreviewFrame() {
    const canvas = overlay?.querySelector('#colorPoolsPreviewCanvas');
    const status = overlay?.querySelector('#colorPoolsPreviewStatus');
    const entry = selectedEntry();
    if (!canvas || !entry) return;
    const token = previewToken; // Captured at the start of the currently serialized preview pass.
    try {
      const genotype = clone(entry.genotype);
      genotype[PAINT_KEY] = { version: 1, layers: cleanDraft() };
      const kind = canonicalKind(entry);
      previewComposed++;
      const source = await window.CreatureGeneticsRender?.composeFrame?.(kind, 'idle', genotype, false);
      if (token !== previewToken || !overlay?.isConnected || !source) return;
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const sw = source.naturalWidth || source.width, sh = source.naturalHeight || source.height;
      const scale = Math.min((canvas.width - 24) / sw, (canvas.height - 24) / sh);
      const dw = sw * scale, dh = sh * scale;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(source, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
      if (status) status.textContent = `${entry.name || entry.kind} · level ${entry.level}/${stableMaxLevel(entry)} · ${regionsFor(entry).length} paintable genetic regions`;
      lastError = null;
      refreshDebug();
    } catch (error) {
      if (token !== previewToken || !overlay?.isConnected) return; // A superseded/closed panel must not show stale render errors.
      lastError = String(error?.message || error);
      if (status) status.textContent = 'Preview failed: ' + lastError;
      refreshDebug();
    }
  }

  function refreshDebug() {
    const el = overlay?.querySelector('#colorPoolsDebug');
    const entry = selectedEntry();
    const snapshot = {
      accessKey: ownsAccessKey(),
      stableCap: entry ? stableMaxLevel(entry) : null,
      selectedStableId: entry?.id || null,
      kind: entry ? canonicalKind(entry) : null,
      eligibleCount: eligibleStableAnimals().length,
      regions: entry ? regionsFor(entry).map(region => region.id) : [],
      paintedRegions: Object.keys(cleanDraft()),
      fusedMotifCounts: Object.fromEntries(Object.entries(draftLayers).map(([id, paint]) => [id, paint?.mergedPatterns?.length || 0])), // On-page mobile debug.
      overpassUnlocked: overpassUnlocked(),
      previewComposed,
      previewCoalesced,
      previewRunning: !!previewWork, // All visible in the panel's existing mobile debug section.
      lastError,
    };
    if (el) el.textContent = JSON.stringify(snapshot, null, 2);
    window.__colorPoolsDebug = snapshot;
  }

  function renderRegions() {
    const holder = overlay?.querySelector('#colorPoolsRegions');
    const entry = selectedEntry();
    if (!holder || !entry) return;
    const dyes = ownedDyes();
    const patterns = availablePatterns();
    const regions = regionsFor(entry);
    holder.innerHTML = regions.map(region => {
      const paint = paintDescriptor(region.id) || {};
      const patternId = paint.patternLibraryId || '';
      const patternKnown = patternId && patterns.some(pattern => pattern.id === patternId);
      const overpassId = paint.overpassPatternLibraryId || '';
      const overpassKnown = overpassId && patterns.some(pattern => pattern.id === overpassId);
      const overpassDyeId = paint.overpassDyeId || paint.dyeId || '';
      const fused = (Array.isArray(paint.mergedPatterns) ? paint.mergedPatterns : []).slice(0, MAX_FUSED_PATTERNS - 1); // Show archived motifs even if removed from catalog.
      return `
        <div class="cp-region" data-region="${esc(region.id)}">
          <div class="cp-region-title"><span class="cp-swatch" style="background:${esc(region.color)}"></span>${esc(region.label)} <span class="cp-help">genetic ${esc(region.color)}</span></div>
          <div class="cp-grid">
            <label>Paint dye<select data-field="dye">
              <option value="">No dye</option>
              ${dyes.map(dye => `<option value="${esc(dye.id)}" ${paint.dyeId === dye.id ? 'selected' : ''}>${esc(dye.label || dye.id)}</option>`).join('')}
            </select></label>
            <label>Pattern<select data-field="pattern">
              <option value="">No pattern</option>
              ${!patternKnown && patternId ? `<option value="${esc(patternId)}" selected>Saved snapshot (${esc(patternId)})</option>` : ''}
              ${patterns.map(pattern => `<option value="${esc(pattern.id)}" ${patternId === pattern.id ? 'selected' : ''}>${esc(pattern.label || pattern.id)}${pattern.fused ? ' (fused)' : ''}</option>`).join('')}
            </select></label>
          </div>
          ${overpassUnlocked() ? `<div class="cp-grid" style="margin-top:7px">
            <label>Overpass pattern<select data-field="overpass" ${paintPatternStack(paint)[0] ? '' : 'disabled'}>
              <option value="">No overpass</option>
              ${!overpassKnown && overpassId ? `<option value="${esc(overpassId)}" selected>Saved snapshot (${esc(overpassId)})</option>` : ''}
              ${patterns.map(pattern => `<option value="${esc(pattern.id)}" ${overpassId === pattern.id ? 'selected' : ''}>${esc(pattern.label || pattern.id)}${pattern.fused ? ' (fused)' : ''}</option>`).join('')}
            </select></label>
            <label>Overpass ink<select data-field="overpass-dye" ${paintPatternStack(paint)[1] ? '' : 'disabled'}>
              ${dyes.map(dye => `<option value="${esc(dye.id)}" ${overpassDyeId === dye.id ? 'selected' : ''}>${esc(dye.label || dye.id)}</option>`).join('')}
            </select></label>
          </div>` : '<p class="cp-help" style="margin-top:6px">Overpass painting unlocks after completing Banubu’s second request (Nine Leaf Tea).</p>'}
          <div class="cp-help" style="margin-top:9px"><b>Fused motifs</b> · Same primary dye; intersections share one outline, never overpass.</div>
          ${fused.map((motif, index) => `<div class="cp-fused-row" data-fused-index="${index}">
            <div class="cp-row"><span class="cp-help">${esc(title(motif.repoPatternId || motif.label || motif.id || `Motif ${index + 2}`))}</span>
            <button class="cp-btn secondary" type="button" data-act="remove-fused">Remove</button></div>
          </div>`).join('')}
          <div class="cp-row"><select class="cp-fused-select" data-field="add-fused" ${!paintPatternStack(paint)[0] || fused.length >= MAX_FUSED_PATTERNS - 1 ? 'disabled' : ''}>
            ${patterns.map(pattern => `<option value="${esc(pattern.id)}">${esc(pattern.label || pattern.id)}${pattern.fused ? ' (fused)' : ''}</option>`).join('')}
          </select><button class="cp-btn secondary" type="button" data-act="add-fused" ${!paintPatternStack(paint)[0] || !patterns.length || fused.length >= MAX_FUSED_PATTERNS - 1 ? 'disabled' : ''}>Add fused motif</button></div>
          ${fused.length ? `<div class="cp-row">
            <input class="cp-fused-select" data-field="fused-name" maxlength="60" placeholder="Name this fused pattern" aria-label="Fused pattern name">
            <button class="cp-btn secondary" type="button" data-act="save-fused">Save fused pattern</button>
          </div>` : ''}
          <div class="cp-row">
            <button class="cp-btn secondary" type="button" data-act="edit">Author / edit pattern</button>
            <button class="cp-btn secondary" type="button" data-act="clear">Clear this region</button>
          </div>
        </div>`;
    }).join('');

    holder.querySelectorAll('.cp-region').forEach(row => {
      const regionId = row.dataset.region;
      for (const field of ['dye','overpass-dye']) window.GameChoicePalette?.bindDye(row.querySelector('[data-field="' + field + '"]'),{title:field==='dye'?'Paint dye':'Overpass ink'});
      for (const field of ['pattern','overpass','add-fused']) window.GameChoicePalette?.bindPattern(row.querySelector('[data-field="' + field + '"]'),{
        title:field==='pattern'?'Paint pattern':field==='overpass'?'Overpass pattern':'Fused motif',
        getPattern:id=>{const paint=paintDescriptor(regionId);return (field==='pattern' && id===paint?.patternLibraryId ? paintPatternStack(paint)[0] : field==='overpass' && id===paint?.overpassPatternLibraryId ? paintPatternStack(paint)[1] : null) || window.PatternLibrary?.getById?.(id);}
      });
      row.querySelector('[data-field="dye"]')?.addEventListener('change', event => {
        setDye(regionId, event.target.value);
        drawPreview();
        refreshDebug();
      });
      row.querySelector('[data-field="pattern"]')?.addEventListener('change', event => {
        setLibraryPattern(regionId, event.target.value);
        renderRegions(); // Refreshes secondary enablement and preserved color after choosing or clearing the first pattern.
        drawPreview();
        refreshDebug();
      });
      row.querySelector('[data-field="overpass"]')?.addEventListener('change', event => {
        setOverpassPattern(regionId, event.target.value);
        row.querySelector('[data-field="overpass-dye"]').disabled = !event.target.value;
         overpassQuick?.refresh(); // Show slot-2 controls after selecting its first motif.
        drawPreview(); refreshDebug();
      });
      row.querySelector('[data-field="overpass-dye"]')?.addEventListener('change', event => {
        setOverpassDye(regionId, event.target.value);
        drawPreview(); refreshDebug();
      });
      row.querySelector('[data-act="add-fused"]')?.addEventListener('click', () => {
         if (addFusedPattern(regionId, row.querySelector('[data-field="add-fused"]')?.value)) { renderRegions(); drawPreview(); refreshDebug(); }
       });
       row.querySelectorAll('[data-fused-index]').forEach(fusedRow => {
         const index = Number(fusedRow.dataset.fusedIndex); // Index resets after a region rerender.
         fusedRow.querySelector('[data-act="remove-fused"]')?.addEventListener('click', () => {
           if (removeFusedPattern(regionId, index)) { renderRegions(); drawPreview(); refreshDebug(); }
         });
         window.PatternQuickControls?.mount(fusedRow, {
           title: `Fused motif ${index + 2} placement`,
           getPattern: () => paintDescriptor(regionId)?.mergedPatterns?.[index] || null,
           onChange: pattern => {
             if (setFusedPatternPlacement(regionId, index, pattern)) { drawPreview(); refreshDebug(); }
           },
         });
       });
       row.querySelector('[data-act="save-fused"]')?.addEventListener('click', () => {
         const id = saveFusedPattern(regionId, row.querySelector('[data-field="fused-name"]')?.value);
         if (id) {
           deps.showToast?.('🎨 Saved fused pattern to your pattern library.', true);
           renderRegions(); // The saved group now appears in every pattern picker.
           refreshDebug();
         } else {
           deps.showToast?.('Could not save that fused pattern.', false);
         }
       });
       row.querySelector('[data-act="clear"]')?.addEventListener('click', () => {
        delete draftLayers[regionId];
        renderRegions();
        drawPreview();
        refreshDebug();
      });
      const primaryQuick = window.PatternQuickControls?.mount(row, {
         title: 'Primary pattern placement',
         getPattern: () => paintPatternStack(paintDescriptor(regionId))[0] || null,
         onChange: pattern => {
           const paint = ensurePaint(regionId), overpass = paintPatternStack(paint)[1]; // The existing second slot remains unchanged.
           paint.pattern = clone(pattern);
           if (overpass) paint.patterns = [paint.pattern, overpass];
           drawPreview(); refreshDebug();
         },
       });
       const overpassQuick = overpassUnlocked() ? window.PatternQuickControls?.mount(row, {
         title: 'Overpass pattern placement',
         getPattern: () => paintPatternStack(paintDescriptor(regionId))[1] || null,
         onChange: pattern => {
           const paint = ensurePaint(regionId), primary = paintPatternStack(paint)[0];
           if (!primary) return;
           paint.patterns = [primary, clone(pattern)]; // Secondary paint retains its own dye without altering the library.
           drawPreview(); refreshDebug();
         },
       }) : null;
       row.querySelector('[data-act="edit"]')?.addEventListener('click', async () => {
        const paint = ensurePaint(regionId);
        const initial = paint.pattern || (paint.patternLibraryId ? snapshotPattern(paint.patternLibraryId) : null);
        window.PatternAuthoring?.openEditor?.({
          title: `Paint ${regionsFor(entry).find(region => region.id === regionId)?.label || regionId} — ${entry.name || entry.kind}`,
          motifHint: 'This motif will be clipped to this one genetic body-color region.',
          initialPattern: clone(initial),
          initialPatternLibraryId: paint.patternLibraryId || null,
          library: window.PatternLibrary ? {
            list: () => window.PatternLibrary.listAvailable(),
            get: id => window.PatternLibrary.getById(id),
            save: (label, data) => window.PatternLibrary.saveToLibrary(label, data),
            remove: id => window.PatternLibrary.removeSaved(id),
          } : null,
          renderPreview: async patternData => {
            const temp = clone(entry.genotype);
            const layers = cleanDraft();
            const dye = paint.dyeHex || window.DyeSystem?.getById?.(paint.dyeId)?.hex || ownedDyes()[0]?.hex || '#ffffff';
            const previous = layers[regionId] || clone(paint); // cleanDraft() already resolved the saved overpass's independent ink.
            layers[regionId] = previewPrimaryPatternPaint({ ...previous, dyeHex: dye }, patternData); // Draft replaces the compositor's real first slot.
            temp[PAINT_KEY] = { version: 1, layers };
            return window.CreatureGeneticsRender?.composeFrame?.(canonicalKind(entry), 'idle', temp, false);
          },
          onSave: async (patternData, libraryId) => {
            paint.patternLibraryId = libraryId || '';
            const priorOverpass = paintPatternStack(paint)[1]; // Authoring the first slot must preserve its secondary.
            paint.pattern = clone(patternData); // Keep edited instance placement; libraryId remains provenance, never overrides the authored snapshot.
            if (priorOverpass) paint.patterns = [paint.pattern, priorOverpass];
            else delete paint.patterns;
            if (!paint.dyeHex && !paint.dyeId) {
              const firstDye = ownedDyes()[0];
              if (firstDye) { paint.dyeId = firstDye.id; paint.dyeHex = firstDye.hex; }
            }
            renderRegions();
            await drawPreview();
            return true;
          },
        });
      });
    });
  }

  function renderAnimalPicker() {
    const select = overlay?.querySelector('#colorPoolsAnimalSelect');
    if (!select) return;
    const animals = eligibleStableAnimals();
    select.innerHTML = animals.map(entry => `<option value="${esc(entry.id)}">${esc(entry.name || entry.kind)} · Lv ${esc(entry.level)}</option>`).join('');
    if (!animals.length) return;
    if (!animals.some(entry => String(entry.id) === String(selectedStableId))) loadDraft(animals[0]);
    select.value = String(selectedStableId);
    select.onchange = () => {
      const entry = animals.find(candidate => String(candidate.id) === String(select.value));
      if (!entry) return;
      loadDraft(entry);
      renderRegions();
      drawPreview();
      refreshDebug();
    };
  }

  function open() {
    injectStyles();
    if (overlay?.isConnected) return true;
    const animals = eligibleStableAnimals();
    deps.setInteractionBlocked?.(true);
    overlay = document.createElement('div');
    overlay.className = 'cp-overlay';
    overlay.setAttribute?.('data-ctrl-panel', ''); // Native browser dialog registration; optional on minimal test DOM stubs.
    overlay.innerHTML = `
      <div class="cp-modal" role="dialog" aria-modal="true">
        <div class="cp-head"><h2>Color Pools</h2><button type="button" class="cp-close" aria-label="Close">✕</button></div>
        <div class="cp-body">
          <div>
            <div class="cp-card">
              <h3>Stable animal</h3>
              ${animals.length ? '<select id="colorPoolsAnimalSelect" style="width:100%;background:#111b1c;color:#eef6f4;border:1px solid rgba(255,255,255,.14);border-radius:8px;padding:8px"></select>' : `<div class="cp-empty">Only Stable animals at ${roleCapText()} can use the altar.</div>`}
              <p class="cp-help" style="margin-top:8px">Choose each inherited body-color region separately. Pattern ink is clipped to that region, so paint cannot spill into a different genetic coat or body-pattern layer.</p>
            </div>
            <div class="cp-card"><h3>Region paint</h3><div id="colorPoolsRegions"></div></div>
          </div>
          <div class="cp-preview-column">
            <div class="cp-preview"><canvas id="colorPoolsPreviewCanvas" width="420" height="340"></canvas></div>
            <div class="cp-help" id="colorPoolsPreviewStatus" style="margin:7px 2px 10px">Select an animal.</div>
            <details class="cp-card"><summary>Debug</summary><pre id="colorPoolsDebug" class="cp-debug"></pre></details>
          </div>
        </div>
        <div class="cp-foot">
          <button type="button" class="cp-btn secondary" data-act="clear-all">Clear all paint</button>
          <button type="button" class="cp-btn good" data-act="apply" ${animals.length ? '' : 'disabled'}>Apply to animal</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('.cp-close').onclick = close;
    overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
    const onKey = event => { if (event.key === 'Escape' && overlay?.isConnected) { document.removeEventListener('keydown', onKey); close(); } };
    document.addEventListener('keydown', onKey);
    overlay.querySelector('[data-act="clear-all"]')?.addEventListener('click', () => {
      draftLayers = {};
      renderRegions();
      drawPreview();
      refreshDebug();
    });
    overlay.querySelector('[data-act="apply"]')?.addEventListener('click', () => {
      const entry = selectedEntry();
      if (!entry?.genotype) return;
      entry.genotype[PAINT_KEY] = { version: 1, layers: cleanDraft() };
      progression()?.saveStable?.();
      invalidateLiveAnimal(entry);
      deps.showToast?.(`🎨 Painted ${entry.name || entry.kind} at the Color Pools.`, true);
      lastError = null;
      drawPreview();
      refreshDebug();
    });
    if (animals.length) {
      loadDraft(animals[0]);
      renderAnimalPicker();
      renderRegions();
      drawPreview();
    }
    refreshDebug();
    return true;
  }

  function makeAltarInteractable() {
    return {
      getButtons() {
        return [{ icon: '🎨', label: 'Use Color Pools', action: 'obj_color_pools', style: 'primary', allowed: true }];
      },
      onAction(action) {
        if (action !== 'obj_color_pools') return { ok: false, message: 'Unknown action.' };
        const animals = eligibleStableAnimals();
        if (!animals.length) return { ok: false, message: `Only a Stable animal at ${roleCapText()} can be painted here.` };
        open();
        return { ok: true, message: 'Opened the Color Pools altar.' };
      },
    };
  }

  function debugSnapshot() {
    return window.__colorPoolsDebug || {
      accessKey: ownsAccessKey(),
      stableCap: null,
      eligibleCount: eligibleStableAnimals().length,
      selectedStableId,
      lastError,
    };
  }

  const api = Object.freeze({
    version: VERSION,
    init,
    open,
    close,
    ownsAccessKey,
    overpassUnlocked,
    stableMaxLevel,
    eligibleStableAnimals,
    regionsFor,
    makeAltarInteractable,
    debugSnapshot,
    __test: Object.freeze({ invalidateLiveAnimal, paintPatternStack, setLibraryPattern, fusedPatternData, saveFusedPattern, addFusedPattern, removeFusedPattern, setFusedPatternPlacement, setOverpassPattern, setOverpassDye, setDye, cleanDraft, previewPrimaryPatternPaint }),
  });

  window.ColorPoolsSystem = api;
})();
