// Empty-save startup gate — keeps first-run browsers on save/restore choices
// instead of immediately dropping into character creation. The existing
// onboarding module still owns character creation and normal save selection;
// this module only wraps the otherwise-unavoidable fresh-start branch.
(() => {
  'use strict';

  const GATE_ID = 'hobunjiEmptySaveGate';
  const META_KEY = 'hobunjiSaveMeta';
  const SAVE_PORTRAIT_BACKING_SIZE = 200; // Matches portrait-utils' canonical backing canvas while CSS scales save-card portraits into their 80px frames.
  const SAVE_PORTRAIT_STYLE_ID = 'hobunjiSaveSelectPortraitLayoutFix'; // Used to install one scoped override for style.css's global absolute-positioned canvas rule.
  let creationChosen = false; // Used to keep the creator visible after the player explicitly chooses it.
  let observer = null; // Used to catch onboarding transitions such as deleting the final local character.
  let scheduled = false; // Used to coalesce mutation bursts into one gate refresh per frame.
  let saveSelectDateUpdates = 0; // Exposed in startup debug so mobile testing can confirm persisted dates replaced stale summary fields.
  let saveSelectPortraitRenders = 0; // Exposed in startup debug so mobile testing can confirm save portraits rendered on the canonical backing size.
  let saveSelectPortraitGearSyncs = 0; // Counts save-card portraits rebuilt from canonical gear clothing instead of stale creation-time clothing.
  let saveSelectPortraitGearSyncFailures = 0; // Exposed in debug so a bad legacy clothing record can be diagnosed without breaking save selection.
  let savePortraitCosmeticsPromise = null; // Reuses the portrait cosmetics index while canonical gear variants are resolved.

  let metaRawCache = null; // Last raw hobunjiSaveMeta string this module parsed.
  let metaValueCache = null; // Parsed result for metaRawCache, reused until the stored string actually changes.

  // refresh() runs on every coalesced document.body mutation for the whole
  // session, and several helpers below each want the metadata. Parsing the
  // full save blob per call made that a per-frame JSON.parse during ordinary
  // gameplay, so the parse is memoized against the raw string it came from.
  function readMeta() {
    try {
      const raw = localStorage.getItem(META_KEY);
      if (raw === metaRawCache) return metaValueCache;
      metaRawCache = raw;
      metaValueCache = raw ? JSON.parse(raw) : null;
      return metaValueCache;
    } catch {
      metaRawCache = null;
      metaValueCache = null;
      return null;
    }
  }

  function hasLocalCharacters() {
    const meta = readMeta();
    return Array.isArray(meta?.characters) && meta.characters.length > 0;
  }

  function getFreshCreatorCard() {
    const overlay = document.getElementById('ob-overlay');
    if (!overlay) return null;
    const card = overlay.querySelector(':scope > .ob-card:not(.sl-card)') || overlay.querySelector('.ob-card:not(.sl-card)');
    if (!card) return null;
    const title = card.querySelector('.ob-title')?.textContent || '';
    return title.includes('Create Your Farmer') ? card : null;
  }

  function installSaveSelectPortraitStyle() {
    if (document.getElementById(SAVE_PORTRAIT_STYLE_ID)) return;
    const style = document.createElement('style'); // Save cards show an ordinary image; their renderer canvas stays detached/hidden so global fullscreen-canvas CSS cannot affect layout.
    style.id = SAVE_PORTRAIT_STYLE_ID;
    style.textContent = `
#ob-overlay .sl-char-portrait-wrap { position: relative; }
#ob-overlay .sl-portrait-canvas { display: none !important; }
#ob-overlay .sl-portrait-image {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  image-rendering: pixelated;
}`;
    document.head.appendChild(style);
  }

  function savedWorldDay(world) {
    const calendarDay = Number(world?.calendar?.day); // Canonical persisted raw gameplay day written by CalendarSystem.
    if (Number.isFinite(calendarDay) && calendarDay >= 1) return Math.floor(calendarDay);
    const legacyDay = Number(world?.lastDay); // Compatibility fallback for saves created before world.calendar snapshots existed.
    return Number.isFinite(legacyDay) && legacyDay >= 1 ? Math.floor(legacyDay) : 1;
  }

  function savedWorldDateLabel(world) {
    const day = savedWorldDay(world); // Explicit saved day passed to the shared formatter so the live world's clock is never consulted.
    try {
      if (typeof window.CalendarSystem?.formatCalendarDate === 'function') return window.CalendarSystem.formatCalendarDate(day);
    } catch { /* Keep save selection usable if the calendar module failed to initialize. */ }
    return `Day ${day}`;
  }

  function syncSaveSelectDates() {
    const overlay = document.getElementById('ob-overlay'); // Existing save-selection DOM that onboarding-core replaces on every selection change.
    if (!overlay) return; // Checked before touching storage so ordinary gameplay frames do no save-metadata work at all.
    const meta = readMeta(); // Fresh metadata lets folder/cloud restores immediately show their own per-world calendar snapshots.
    if (!Array.isArray(meta?.worlds)) return;
    for (const card of overlay.querySelectorAll('[data-sl-world], [data-sl-world-join]')) {
      const worldId = card.getAttribute('data-sl-world') || card.getAttribute('data-sl-world-join') || ''; // Existing world id carried by both owned and joinable cards.
      const world = meta.worlds.find(entry => String(entry?.id || '') === worldId); // Persisted world record supplying this card's actual saved date.
      const metaLine = card.querySelector('.sl-world-meta'); // Existing metadata line updated in place without disturbing card listeners/layout.
      if (!world || !metaLine) continue;
      const dateLabel = savedWorldDateLabel(world); // Canonical HUD-style civil date derived from world.calendar.day.
      let nextText = dateLabel; // Final metadata text; joinable cards retain their owner prefix.
      if (card.hasAttribute('data-sl-world-join')) {
        const owner = (meta.characters || []).find(character => character.id === world.ownerCharacterId); // Existing local owner used by onboarding-core's joinable-card label.
        nextText = `${owner?.nickname || 'Unknown'}'s farm · ${dateLabel}`;
      }
      if (metaLine.textContent !== nextText) {
        metaLine.textContent = nextText;
        saveSelectDateUpdates++;
      }
    }
  }

  function savePortraitCharacter(canvas) {
    const characterId = canvas?.dataset?.charId;
    if (!characterId) return null;
    return (readMeta()?.characters || []).find(
      character => String(character?.id || '') === String(characterId)
    ) || null;
  }

  function clothingTintKeysForSlot(slot) {
    if (slot === 'hat') return ['HAT'];
    if (slot === 'hood') return ['HOOD', 'HOOD_B'];
    if (slot === 'mask') return ['MASK', 'MASK_B'];
    if (slot === 'pauldron') return ['PAULDRON'];
    if (slot === 'torso') return ['TORSO'];
    if (slot === 'overwear') return ['CLOTH', 'CLOTH_B'];
    if (slot === 'pants') return ['PANTS', 'PANTS_B'];
    return [];
  }

  function portraitTintColor(color) {
    if (!color || typeof color !== 'object') return null;
    const dyeCatalog = window.SCRATCHBONES_CONFIG?.game?.dyes?.catalog || [];
    const dye = color.dyeId ? dyeCatalog.find(entry => entry?.id === color.dyeId) : null;
    const resolved = { ...(dye?.color || {}), ...color };
    const hex = color.hex || dye?.hex;
    if (hex) {
      resolved.hex = hex;
      resolved.tintMode = resolved.tintMode || 'hexShadeFill';
    }
    return resolved;
  }

  function loadSavePortraitCosmetics() {
    if (savePortraitCosmeticsPromise) return savePortraitCosmeticsPromise;
    if (typeof window.loadPortraitCosmetics !== 'function') return Promise.resolve(null);
    savePortraitCosmeticsPromise = Promise.resolve(
      window.loadPortraitCosmetics('./config/')
    ).catch(error => {
      savePortraitCosmeticsPromise = null;
      throw error;
    });
    return savePortraitCosmeticsPromise;
  }

  function resolveSavePortraitClothingOption(cosmetics, slot, item, character) {
    const optionCache = cosmetics?.optionCache;
    const none = optionCache?.get('none') || { id: 'none', tintSlot: null, layers: [] };
    const rawId = item?.baseCosmeticId || item?.cosmeticId; // Older crafted snapshots may carry only the unique loom ID.
    const baseId = typeof rawId === 'string' ? rawId.split('#loom:')[0] : rawId; // Strip instance suffix before the alias resolver, which returns unchanged non-Kasa IDs.
    const cosmeticId = window.canonicalRiverlandKasaId?.(baseId) || baseId;
    if (!cosmeticId || !optionCache) return none;

    const catalog = window.SCRATCHBONES_CONFIG?.game?.account?.shopCatalog || [];
    const base = catalog.find(entry => entry?.id === cosmeticId);
    if (!base) return optionCache.get(cosmeticId) || none;

    const speciesId = character?.appearance?.speciesId || '';
    const normalizedSpecies = String(speciesId).replace(/_/g, '-');
    const gender = character?.appearance?.gender || '';
    const candidates = catalog.filter(entry =>
      entry?.category === slot &&
      entry?.label === base.label &&
      (entry?.material || null) === (base.material || null) &&
      String(entry?.species || '').replace(/_/g, '-') === normalizedSpecies &&
      (!entry?.gender || entry.gender === gender)
    );
    return [cosmeticId, ...candidates.map(entry => entry.id)]
      .map(id => optionCache.get(id))
      .find(Boolean) || none;
  }

  function savedPortraitClothing(gear) {
    if (!gear?.clothing || typeof gear.clothing !== 'object') return null;
    const owned = Array.isArray(gear.clothingItems) ? gear.clothingItems : []; // Gameplay reconnects equipped copies to the owned article by physical UID.
    const patterns = Array.isArray(gear.patternLibrary) ? gear.patternLibrary : []; // Before a world loads, use this character's own legacy pattern library, not the active player's.
    const slots = ['hat', 'hood', 'mask', 'pauldron', 'torso', 'overwear', 'pants']; // Same supported Gear slots as the live renderer.
    const clothing = {}; // Render-only snapshots; never modify the memoized save metadata or the owned garment.
    for (const slot of slots) {
      const worn = gear.clothing[slot];
      if (!worn) continue;
      const canonical = worn.uid && owned.find(item => item?.uid === worn.uid);
      const item = { ...(canonical || worn), slot };
      if (item.archived === true) continue;
      if (item.weaving?.layers) {
        const layers = { ...item.weaving.layers }; // Copy only the layers that need legacy library materialization.
        for (const [role, entry] of Object.entries(layers)) {
          if (!entry?.patternLibraryId || entry.pattern || Array.isArray(entry.patterns)) continue;
          const saved = patterns.find(pattern => pattern?.id === entry.patternLibraryId)?.pattern;
          if (saved) layers[role] = { ...entry, pattern: saved };
          else if (String(entry.patternLibraryId).startsWith('lib_')) {
            // A missing private pattern must not resolve against another character's active library.
            layers[role] = { ...entry, patternLibraryId: null };
          }
        }
        item.weaving = { ...item.weaving, layers };
      }
      clothing[slot] = item;
    }
    return clothing;
  }

  // Saved woven garments may carry custom motif file IDs or old repository references.
  // Resolve those before the compositor sees the garment, without initializing the
  // active character's PatternLibrary or touching the actual owned item.
  async function hydrateSaveClothingPatterns(item, diagnostics, sourceLoads) {
    if (!item?.weaving) return item;
    const resolved = { ...item, weaving: { ...item.weaving } }; // Render-only copy of the physical mask and its pattern settings.
    async function loadSource(key, load) {
      if (!sourceLoads.has(key)) sourceLoads.set(key, Promise.resolve().then(load).catch(() => null));
      return sourceLoads.get(key);
    }
    async function hydrate(pattern, role, libraryId = null) {
      let value = pattern;
      const repoId = value?.repoPatternId || (libraryId && !String(libraryId).startsWith('lib_') ? libraryId : null); // Recover legacy reference-only entries without consulting another character's library.
      if (repoId && !value?.motifUrl && !value?.motifDataUrl && !value?.customMotifId) {
        const definition = await loadSource('repo:' + repoId, () => window.RepoPatternLibrary?.getById?.(repoId));
        if (definition) value = { ...definition, ...value, motifUrl: definition.motifUrl, motifDataUrl: definition.motifDataUrl };
      }
      let customReady = false; // MotifStore caches the file in memory; preserve its compact ID and the gameplay raster cache identity.
      if (value?.customMotifId && !value.motifDataUrl && !value.motifUrl) {
        customReady = !!await loadSource('custom:' + value.customMotifId, () => window.MotifStore?.loadMotif?.(value.customMotifId));
      }
      const source = value?.motifDataUrl || customReady ? 'embedded/custom loaded' : value?.motifUrl ? 'image URL' : value?.customMotifId ? 'CUSTOM FILE MISSING' : 'NO MOTIF SOURCE';
      diagnostics?.push({ slot: item.slot, role, source, ...(value?.repoPatternId || libraryId ? { library: value?.repoPatternId || libraryId } : {}) });
      return value?.motifUrl || value?.motifDataUrl || customReady ? value : null;
    }
    const data = resolved.weaving; // Covers legacy single-pattern saves and current per-layer/overpass saves.
    if (data.layers) {
      const layers = {};
      await Promise.all(Object.entries(data.layers).map(async ([role, raw]) => {
        if (!raw) return;
        const entry = { ...raw };
        if (Array.isArray(entry.patterns)) entry.patterns = (await Promise.all(entry.patterns.map(pattern => hydrate(pattern, role)))).filter(Boolean);
        else if (entry.pattern || entry.patternLibraryId) {
          entry.pattern = await hydrate(entry.pattern, role, entry.patternLibraryId);
          if (!entry.pattern) entry.patternLibraryId = null; // Prevent lookup against another loaded character or caching a source-less pattern.
        }
        layers[role] = entry;
      }));
      data.layers = layers;
    } else if (Array.isArray(data.patterns)) data.patterns = (await Promise.all(data.patterns.map(pattern => hydrate(pattern, 'default')))).filter(Boolean);
    else if (data.pattern) data.pattern = await hydrate(data.pattern, 'default');
    return resolved;
  }

  async function syncSaveSelectPortraitProfile(canvas, profile, diagnostics = null) {
    const character = savePortraitCharacter(canvas);
    if (!character || !profile) return profile;

    const bodyColors = {
      ...(profile.bodyColors || {}),
      ...(character.appearance?.bodyColors || {}),
    };

    if (character.appearance?.eyeLook) profile.eyeLook = character.appearance.eyeLook; // Custom neutral eyes (js/custom-eyes.js).

    const gearClothing = savedPortraitClothing(character.gearInventory); // Same physical article as gameplay, without persisting migrations.
    if (!gearClothing || typeof gearClothing !== 'object') {
      profile.bodyColors = window.MetalArmorSystem?.decorateBodyColorsWithMetalArmor
        ? window.MetalArmorSystem.decorateBodyColorsWithMetalArmor(bodyColors, [])
        : bodyColors;
      return profile;
    }

    try {
      const cosmetics = await loadSavePortraitCosmetics();
      if (!cosmetics?.optionCache) {
        profile.bodyColors = bodyColors;
        return profile;
      }

      const profileKeyBySlot = {
        hat: 'hat',
        hood: 'hood',
        mask: 'mask',
        pauldron: 'pauldron',
        torso: 'torsoCosmetic',
        overwear: 'armCosmetic',
      };

      if (window.isPortraitMaskCosmeticId?.(gearClothing.hood?.baseCosmeticId || gearClothing.hood?.cosmeticId)) {
        gearClothing.mask ||= { ...gearClothing.hood, slot: 'mask' }; // Legacy hood-slot masks must use the mask descriptor, without mutating saved gear.
        gearClothing.hood = null;
      }
      const sourceLoads = new Map(); // Share cold motif lookups across all worn garments on this card.
      await Promise.all(Object.entries(gearClothing).map(async ([slot, item]) => {
        if (item?.weaving) gearClothing[slot] = await hydrateSaveClothingPatterns(item, diagnostics?.sources, sourceLoads);
      }));
      if (diagnostics) {
        const mask = gearClothing.mask; // Compact trace deliberately excludes raw image data and other save data.
        diagnostics.mask = mask ? { id: mask.baseCosmeticId || mask.cosmeticId, dyes: ['colorA','colorB','colorC'].map(key => mask[key]?.dyeId || mask[key]?.hex || null), crossDye: !!mask.weaving?.crossDyePatterns, roles: Object.keys(mask.weaving?.layers || {}) } : null;
      }
      for (const [slot, profileKey] of Object.entries(profileKeyBySlot)) {
        const item = gearClothing[slot] || null; // Already resolved by UID and filtered for storage state.
        profile[profileKey] = resolveSavePortraitClothingOption(cosmetics, slot, item, character);

        const [primaryKey, secondaryKey] = clothingTintKeysForSlot(slot);
        if (primaryKey) delete bodyColors[primaryKey];
        if (secondaryKey) delete bodyColors[secondaryKey];
        if (primaryKey) delete bodyColors[primaryKey + '_C']; // Clear stale accent dyes before the shared item decorator restores the worn article's third channel.

        if (item && !item.colorA && window.MetalArmorSystem?.isMetalArmor?.(item)) continue; // Hybrid helms still dye their cloth cap.
        // Metal pixels are authored by the material bridge; same-slot non-metal clothing still uses ordinary dyes below.
        const primary = portraitTintColor(item?.colorA);
        const secondary = portraitTintColor(item?.colorB);
        if (primaryKey && primary) bodyColors[primaryKey] = primary;
        if (secondaryKey && secondary) bodyColors[secondaryKey] = secondary;
        if (slot === 'hood' && item?.furTrimColorName && secondaryKey) {
          const naturalHex = window.FurHoodLeatherworking?.trimHexForName?.(item.furTrimColorName); // Natural B-channel tint also reaches the canonical portrait renderer directly.
          if (naturalHex) bodyColors[secondaryKey] = { hex: naturalHex, tintMode: 'hexShadeFill' };
        }
      }

      const wornItems = Object.values(gearClothing).filter(Boolean); // Actual worn instances, including each mask motif and the hide's natural trim name.
      const decorate = window.ClothingWeavingSystem?.decorateAvatarDataWithWovenItems; // Same pure descriptor builder used by the world avatar; runs before the downstream weaving renderer.
      if (decorate) {
        profile.bodyColors = decorate({ appearance: { bodyColors } }, wornItems).appearance.bodyColors;
      } else {
        profile.bodyColors = window.MetalArmorSystem?.decorateBodyColorsWithMetalArmor
          ? window.MetalArmorSystem.decorateBodyColorsWithMetalArmor(bodyColors, wornItems)
          : bodyColors;
      }
      saveSelectPortraitGearSyncs++;
    } catch (error) {
      saveSelectPortraitGearSyncFailures++;
      profile.bodyColors = bodyColors;
      console.warn('[save-select] could not sync canonical clothing into portrait', error);
    }
    return profile;
  }

  async function renderSaveSelectPortrait(canvas, profile, options = {}) {
    const renderer = window.renderPortraitProfile || window.renderProfile; // Resolve the live renderer at call time, after every startup module has installed its wrappers.
    if (typeof renderer !== 'function' || !canvas || !profile) return false;
    const frame = canvas.closest('.sl-char-portrait-wrap');
    if (!frame) return renderer(canvas, profile, options);

    canvas.style.setProperty('display', 'none', 'important');
    let image = frame.querySelector('.sl-portrait-image');
    if (!image) {
      image = document.createElement('img');
      image.className = 'sl-portrait-image';
      image.alt = '';
      image.setAttribute('aria-hidden', 'true');
      if (canvas.dataset.charId) image.dataset.charId = canvas.dataset.charId;
      frame.appendChild(image);
    }
    const renderToken = {}; // Only the newest render for this card may publish pixels or diagnostics.
    image.__savePortraitRenderToken = renderToken;
    const renderCanvas = document.createElement('canvas'); // Render off-DOM at canonical resolution, then publish only after all motif raster jobs finish.
    renderCanvas.width = SAVE_PORTRAIT_BACKING_SIZE;
    renderCanvas.height = SAVE_PORTRAIT_BACKING_SIZE;
    saveSelectPortraitRenders++;
    const renderStarted = Date.now(); // Per-card cold-start wall time, available in mobile diagnostics.
    const diagnostics = { sources: [], raster: [], weavingPriority: 3 }; // Save-card-only trace, not a gameplay-frame allocation.
    await syncSaveSelectPortraitProfile(canvas, profile, diagnostics); // MUST happen before any weaving wrapper acquires a read/write gate.
    if (!image.isConnected || image.__savePortraitRenderToken !== renderToken) return false; // Skip cards removed or superseded while gear was loading.
    const weaving = window.ClothingWeavingSystem; // Explicit stable entry, not dependent on global wrapper installation order.
    const descriptors = profile.bodyColors?.__hobunjiWovenClothing || [];
    image.dataset.wovenDescriptors = String(descriptors.length); // Save-card diagnostics distinguish absent metadata from absent rasterization.
    diagnostics.gearPreparationMs = Date.now() - renderStarted;
    const renderOptions = { ...options, weavingPixelPriority: diagnostics.weavingPriority }; // Optional tracing is confined to this save-card render, not shared gameplay tint code.
    if (diagnostics.mask && typeof window._imageForTint === 'function') {
      const tintBase = options.imageForTint || window._imageForTint.__clothingWeavingOriginal || window._imageForTint; // Avoid nesting the compatibility resolver inside itself.
      const seen = new Set(); // One entry per mask sprite and tint, including species variants.
      renderOptions.imageForTint = (img, sourceKey, tint) => {
        const key = String(sourceKey || '');
        if (/\/masks\/|festivalmask_|hachutu_binding_mask/.test(key) && !seen.has(key)) {
          seen.add(key);
          diagnostics.raster.push({ key, tint: tint?.mode || null, rgb: tint?.rgb || null });
        }
        return tintBase(img, sourceKey, tint);
      };
    }
    const result = typeof weaving?.renderProfileWithWovenPatterns === 'function'
      ? await weaving.renderProfileWithWovenPatterns(renderer, renderCanvas, profile, renderOptions)
      : await renderer(renderCanvas, profile, renderOptions);
    if (diagnostics.mask && window.location?.search?.includes('savePortraitDebug=1')) {
      try { diagnostics.lastWeavingError = weaving?.debugSnapshot?.()?.lastError || null; } catch (_) { /* Diagnostics must not prevent a portrait from being published. */ }
    }
    diagnostics.renderMs = Date.now() - renderStarted - diagnostics.gearPreparationMs; // Includes gate wait, pattern raster and redraw.
    if (image.isConnected && image.__savePortraitRenderToken === renderToken) {
      image.src = renderCanvas.toDataURL('image/png');
      diagnostics.totalMs = Date.now() - renderStarted;
      image.dataset.maskTrace = JSON.stringify(diagnostics); // Existing save startup debug report can recover the actual mask's source/ink/raster trace.
      if (window.location?.search?.includes('savePortraitDebug=1')) {
        let detail = frame.parentElement?.querySelector('.sl-mask-debug-trace');
        if (!detail && frame.parentElement) {
          detail = document.createElement('pre');
          detail.className = 'sl-mask-debug-trace';
          detail.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;font-size:11px;text-align:left;max-width:320px;max-height:240px;overflow:auto';
          frame.parentElement.appendChild(detail);
        }
        if (detail) detail.textContent = JSON.stringify(diagnostics, null, 2); // Opt-in screenshot-friendly diagnostics; no console needed.
      }
    }
    return result;
  }

  // Only onboarding owns save-card calls. A global portrait wrapper can run inside
  // a weaving read gate before its gear is synchronized, silently painting plain art.
  window.HobunjiSaveSelectPortraits = Object.freeze({ render: renderSaveSelectPortrait });

  function localFolderLabel() {
    const localSave = window.LocalSaveFolder;
    if (!localSave) return 'Local Folder Unavailable';
    const status = localSave.getStatus?.() || {};
    if (status.folderName) return `Load “${status.folderName}”`;
    return window.HobunjiBrowserDrive?.isSupported?.() ? 'Choose Save Folder (Local / Google Drive)' : 'Choose Local Save Folder';
  }

  async function loadLocalFolder(button) {
    const localSave = window.LocalSaveFolder;
    if (!localSave) return;
    const oldLabel = button.textContent;
    button.disabled = true;
    button.textContent = '…';
    try {
      let status = localSave.getStatus();
      if (!localSave.isSupported?.()) {
        alert('Local save folders are not supported in this browser. Browser saves still work. To access a Google Drive save folder, use the installed game or a browser with local-folder support.');
        return;
      }
      if (status.state !== 'ready') {
        status = status.folderName ? await localSave.reconnect() : await localSave.chooseFolder();
      }
      if (status.state !== 'ready') return;
      const result = await localSave.loadFromFolder();
      if (!result?.ok) {
        alert(result?.message || 'Nothing could be loaded from that folder.');
        return;
      }
      location.reload();
    } catch (error) {
      alert('Could not load the local save folder:\n' + String(error?.message || error));
    } finally {
      button.disabled = false;
      button.textContent = oldLabel;
    }
  }

  function removeGate({ revealCreator = true } = {}) {
    document.getElementById(GATE_ID)?.remove();
    const creator = getFreshCreatorCard();
    if (creator && revealCreator) creator.style.removeProperty('display');
  }

  function buildGate(creator) {
    const gate = document.createElement('div');
    gate.id = GATE_ID;
    gate.className = 'ob-card sl-card';
    gate.setAttribute('role', 'dialog');
    gate.setAttribute('aria-label', 'Save selection');
    gate.innerHTML = `
      <div class="ob-title">🌿 Hobunji Hollow</div>
      <div class="sl-section">
        <div class="sl-section-label">Save Selection</div>
        <div style="padding:12px 4px;line-height:1.45;color:var(--ob-muted,#aeb9bd);">
          No farmers are saved in this browser yet. Restore an existing save, or create a new farmer when you are ready.
        </div>
      </div>
      <div class="sl-section">
        <div class="sl-section-label">Restore</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;padding-top:6px;">
          <button type="button" class="ob-tab" id="hobunjiEmptySaveFolder">💾 ${localFolderLabel()}</button>
        </div>
      </div>
      <div class="sl-footer">
        <span style="font-size:11px;color:var(--ob-muted,#9aa8ae);">Browser storage remains the live offline save.</span>
        <a href="tools/preview-map/index.html" class="ob-tab" id="hobunjiEmptySavePreview"
           style="display:inline-flex;align-items:center;text-decoration:none;min-height:44px;">🧪 Preview Map</a>
        ${window.CoopJoinButton?.label() ? `<button type="button" class="ob-tab" id="hobunjiEmptySaveJoin">${window.CoopJoinButton.label()}</button>` : ''}
        <button type="button" class="ob-start-btn" id="hobunjiEmptySaveCreate">＋ Create New Farmer</button>
      </div>`;

    gate.querySelector('#hobunjiEmptySaveFolder')?.addEventListener('click', event => loadLocalFolder(event.currentTarget));
    gate.querySelector('#hobunjiEmptySaveJoin')?.addEventListener('click', event => window.CoopJoinButton.open(event.currentTarget));
    gate.querySelector('#hobunjiEmptySaveCreate')?.addEventListener('click', () => {
      creationChosen = true;
      removeGate({ revealCreator: true });
      creator.querySelector('#ob-nickname')?.focus?.();
    });
    return gate;
  }

  function refresh() {
    scheduled = false;
    if (!document.body) return;
    syncSaveSelectDates();

    if (hasLocalCharacters()) {
      removeGate({ revealCreator: true });
      return;
    }

    const creator = getFreshCreatorCard();
    if (!creator) {
      document.getElementById(GATE_ID)?.remove();
      return;
    }

    if (creationChosen) {
      creator.style.removeProperty('display');
      document.getElementById(GATE_ID)?.remove();
      return;
    }

    creator.style.display = 'none';
    if (!document.getElementById(GATE_ID)) {
      creator.parentNode?.appendChild(buildGate(creator));
    }
  }

  function scheduleRefresh() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(refresh);
  }

  // Everything refresh() reads or writes (the creator card, the gate,
  // #ob-overlay's world/join cards) lives inside #ob-overlay, which
  // onboarding-core.js creates later as a direct child of document.body and
  // eventually removes -- it isn't in static markup, so it can't be
  // `getElementById`'d up front. Watching document.body's entire subtree used
  // to mean any unrelated DOM change anywhere on the page queued a refresh
  // here too, for no reason. A much cheaper direct-children-only watch on
  // body (no subtree) is used just to notice the overlay appearing, then a
  // second observer scoped to #ob-overlay itself does the real work --
  // same two-tier pattern already used by folder-save-primary.js.
  function attachOverlayObserver(overlay) {
    if (!overlay || overlay.__saveStartupGateObserved) return;
    overlay.__saveStartupGateObserved = true;
    new MutationObserver(scheduleRefresh).observe(overlay, { childList: true, subtree: true });
  }

  function init() {
    installSaveSelectPortraitStyle();
    refresh();
    const overlay = document.getElementById('ob-overlay');
    if (overlay) attachOverlayObserver(overlay);
    else {
      observer = new MutationObserver(() => {
        const nowOverlay = document.getElementById('ob-overlay');
        if (nowOverlay) attachOverlayObserver(nowOverlay);
      });
      observer.observe(document.body, { childList: true });
    }
    window.LocalSaveFolder?.onChange?.(scheduleRefresh);
  }

  window.__hobunjiSaveStartupDebug = {
    state: () => ({
      hasLocalCharacters: hasLocalCharacters(),
      freshCreatorPresent: !!getFreshCreatorCard(),
      gatePresent: !!document.getElementById(GATE_ID),
      creationChosen,
      drive: window.HobunjiBrowserDrive?.getDebug?.() || null,
      localFolder: window.LocalSaveFolder?.getStatus?.() || null,
      saveSelect: {
        portraitBackingSize: SAVE_PORTRAIT_BACKING_SIZE,
        portraitRendersCorrected: saveSelectPortraitRenders,
        portraitGearSyncs: saveSelectPortraitGearSyncs,
        portraitGearSyncFailures: saveSelectPortraitGearSyncFailures,
        dateLabelsUpdated: saveSelectDateUpdates,
        portraitLayout: [...document.querySelectorAll('.sl-char-portrait-wrap')].map(frame => {
          const image = frame.querySelector('.sl-portrait-image');
          const canvas = frame.querySelector('.sl-portrait-canvas');
          const frameRect = frame.getBoundingClientRect();
          const imageRect = image?.getBoundingClientRect();
          const characterId = image?.dataset.charId || canvas?.dataset.charId || null;
          const character = (readMeta()?.characters || []).find(
            entry => String(entry?.id || '') === String(characterId || '')
          );
          return {
            characterId,
            rendererCanvasConnected: !!canvas?.isConnected,
            rendererCanvasDisplay: canvas ? getComputedStyle(canvas).display : null,
            imageReady: !!image?.src,
            wovenDescriptors: Number(image?.dataset?.wovenDescriptors) || 0, // Number of garment descriptors sent to the actual raster entry.
            maskTrace: image?.dataset?.maskTrace ? JSON.parse(image.dataset.maskTrace) : null,
            imageLeft: imageRect ? Math.round(imageRect.left) : null,
            imageTop: imageRect ? Math.round(imageRect.top) : null,
            imageWidth: imageRect ? Math.round(imageRect.width) : null,
            imageHeight: imageRect ? Math.round(imageRect.height) : null,
            frameLeft: Math.round(frameRect.left),
            frameTop: Math.round(frameRect.top),
            frameWidth: Math.round(frameRect.width),
            frameHeight: Math.round(frameRect.height),
            wornClothing: Object.fromEntries(
              Object.entries(savedPortraitClothing(character?.gearInventory) || {}).map(([slot, item]) => [
                slot,
                item ? {
                  cosmeticId: item.cosmeticId || null,
                  colorA: item.colorA?.dyeId || item.colorA?.hex || null,
                  colorB: item.colorB?.dyeId || item.colorB?.hex || null,
                  furTrimColorName: item.furTrimColorName || null, // Mobile diagnostics for natural trim and saved mask decoration.
                  woven: !!item.weaving,
                } : null,
              ])
            ),
          };
        }),
        worlds: (readMeta()?.worlds || []).map(world => ({
          id: world.id,
          rawDay: savedWorldDay(world),
          date: savedWorldDateLabel(world),
          hasCalendarSnapshot: Number.isFinite(Number(world?.calendar?.day)),
        })),
      },
    }),
    refresh,
    showCreator: () => {
      creationChosen = true;
      removeGate({ revealCreator: true });
    },
  };

  if (document.body && !document.body.dataset?.hobunjiBootShell) init();
  else document.addEventListener('DOMContentLoaded', init, { once: true });
})();
