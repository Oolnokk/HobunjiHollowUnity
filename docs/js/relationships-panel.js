(() => {
  'use strict';

  // Relationships menu tab — lists every NPC the player has talked to, with
  // their friendship tier/favor progress. Extracted out of game.js following
  // the same window.<Namespace> + init(deps) pattern as its sibling panel
  // renders. window.DialogueContent/window.ProceduralTasks are left as
  // direct references (already global by the time this ever renders), same
  // treatment other extractions give already-extracted sibling modules.
  let deps = null;
  function init(injectedDeps) {
    deps = injectedDeps;
    ensureKeepsakeStyles();
  }

  // Per-NPC chathead icon — the same head-cropped image ambient dialogue
  // shows floating above them in the world (see js/ambient-dialogue.js's
  // renderChatheadImage/buildChatheadProfile), rendered once onto an
  // offscreen canvas and cached as a data URL so re-opening/re-rendering
  // this tab doesn't redo the render for every NPC every time.
  const chatheadCache = new Map(); // npcId -> data URL ('' once resolved-but-unavailable, null while in flight)

  function ensureChathead(npcId, profile) {
    if (chatheadCache.has(npcId) || !profile || !window.AmbientDialogue?.renderChatheadImage) return;
    chatheadCache.set(npcId, null);
    const canvas = document.createElement('canvas');
    canvas.width = 64; canvas.height = 64;
    window.AmbientDialogue.renderChatheadImage(canvas, profile, { seatId: npcId })
      .then(ok => {
        chatheadCache.set(npcId, ok ? canvas.toDataURL() : '');
        renderRelationshipsPanel(); // Refresh now that this one NPC's chathead is ready.
      })
      .catch(() => chatheadCache.set(npcId, ''));
  }

  function chatheadIconHtml(npcId) {
    const cached = chatheadCache.get(npcId);
    return cached
      ? `<img class="sh-icon npc-chathead" src="${cached}" alt="">`
      : `<div class="sh-icon">💬</div>`;
  }

  // Keepsakes are deliberately a display-only, auto-packed grid. Mabinogi's
  // inventory made visually large/awkward items consume correspondingly large
  // rectangular footprints; here we reuse that visual language without adding
  // manual inventory management to a relationship-history screen.
  const KEEPSAKE_GRID_COLUMNS = 18;
  const KEEPSAKE_MIN_ROWS = 4;
  const KEEPSAKE_TARGET_CELLS = 5;
  const KEEPSAKE_MAX_ITEM_CELLS = 4;
  const KEEPSAKE_WEAPON_TILE_SCALE = 3; // Used by footprintForKeepsake to enlarge weapon-trust keepsakes without changing future provider sizing.
  const KEEPSAKE_ALPHA_THRESHOLD = 16; // Used by spriteVisualInfo to ignore effectively invisible fringe/noise pixels when finding visual bounds.
  const KEEPSAKE_ALPHA_TRIM_FRACTION = 0.0005; // Used by spriteVisualInfo to ignore negligible isolated alpha mass at the outside edges.
  const KEEPSAKE_ALPHA_TRIM_MIN_MASS = 2; // Used by spriteVisualInfo so one or two stray opaque pixels cannot define an otherwise-empty edge.
  const KEEPSAKE_PREVIEW_MAX_PX = 256;
  const keepsakeProviders = new Set(); // Extra systems (quests/hearts/etc.) register providers here instead of patching this renderer.
  const spriteVisualCache = new Map(); // sprite+rotation -> cropped preview/opaque bounds; used for layout and rendering.
  let keepsakeRerenderQueued = false;
  let keepsakeStylesInstalled = false;

  function ensureKeepsakeStyles() {
    if (keepsakeStylesInstalled || document.getElementById('relationshipKeepsakeStyles')) return;
    keepsakeStylesInstalled = true;
    const style = document.createElement('style');
    style.id = 'relationshipKeepsakeStyles';
    style.textContent = `
      #relationshipsList .relationship-row {
        display: grid;
        grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
        align-items: stretch;
        gap: 0;
        padding: 0;
        overflow: hidden;
      }
      #relationshipsList .relationship-summary {
        min-width: 0;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px;
      }
      #relationshipsList .relationship-keepsakes {
        min-width: 0;
        overflow: hidden;
        padding: 7px 8px 8px;
        border-left: 1px solid var(--border);
        background: transparent;
      }
      #relationshipsList .relationship-keepsakes-title {
        margin-bottom: 5px;
        font-size: 8px;
        font-weight: 700;
        letter-spacing: .08em;
        text-transform: uppercase;
        color: var(--muted);
      }
      #relationshipsList .relationship-keepsake-grid {
        position: relative;
        display: grid;
        grid-template-columns: repeat(${KEEPSAKE_GRID_COLUMNS}, minmax(0, 1fr));
        width: 100%;
        max-width: 100%;
        min-width: 0;
        min-height: 0;
        border: 0;
        border-radius: 7px;
        overflow: hidden;
        background: transparent;
      }
      #relationshipsList .relationship-keepsake-item {
        position: relative;
        z-index: 1;
        display: flex;
        align-items: center;
        justify-content: center;
        min-width: 0;
        min-height: 0;
        padding: 2px;
        pointer-events: auto;
      }
      #relationshipsList .relationship-keepsake-item img {
        display: block;
        width: 100%;
        height: 100%;
        object-fit: contain;
        object-position: center;
        user-select: none;
        -webkit-user-drag: none;
        transition: filter .16s ease, opacity .16s ease, transform .16s ease;
      }
      #relationshipsList .relationship-keepsake-item.css-rotate {
        overflow: hidden;
      }
      #relationshipsList .relationship-keepsake-item.css-rotate img {
        position: absolute;
        left: 50%;
        top: 50%;
        width: calc(100% * var(--ks-fallback-width-scale));
        height: calc(100% * var(--ks-fallback-height-scale));
        max-width: none;
        max-height: none;
        translate: -50% -50%;
        rotate: 90deg;
      }
      #relationshipsList .relationship-keepsake-item.locked img {
        filter: brightness(0);
        opacity: .90;
      }
      #relationshipsList .relationship-keepsake-item.unlocked img {
        filter: none;
        opacity: 1;
      }
      #relationshipsList .relationship-keepsake-item.unlocked:hover img {
        transform: scale(1.04);
      }
      #relationshipsList .relationship-keepsake-fallback {
        width: 74%;
        height: 74%;
        border-radius: 38% 22% 42% 28%;
        background: #000;
        opacity: .85;
      }
      @media (max-width: 760px) {
        #relationshipsList .relationship-summary {
          gap: 6px;
          padding: 6px;
        }
        #relationshipsList .relationship-keepsakes {
          padding: 6px;
        }
        #relationshipsList .relationship-keepsakes-title {
          font-size: 7px;
          margin-bottom: 3px;
        }
      }
    `;
    document.head?.appendChild(style);
  }

  function scheduleKeepsakeRerender() {
    if (keepsakeRerenderQueued) return;
    keepsakeRerenderQueued = true;
    const run = () => {
      keepsakeRerenderQueued = false;
      renderRelationshipsPanel();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 0);
  }

  function fallbackSpriteVisual(keepsake) {
    return {
      ratio: 1,
      previewSrc: String(keepsake?.sprite || ''),
      opaqueWidth: null,
      opaqueHeight: null,
      rotated: !!keepsake?.rotate90,
      preRotated: false,
    };
  }

  function spriteVisualInfo(keepsake) {
    const src = String(keepsake?.sprite || '').trim();
    if (!src) return fallbackSpriteVisual(keepsake);
    const rotate90 = !!keepsake?.rotate90;
    const cacheKey = `${rotate90 ? 'r90' : 'r0'}:${src}`;
    const cached = spriteVisualCache.get(cacheKey);
    if (cached) return cached;
    if (cached === null) return fallbackSpriteVisual(keepsake);

    spriteVisualCache.set(cacheKey, null);
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.decoding = 'async';
    image.onload = () => {
      const naturalWidth = Math.max(1, Number(image.naturalWidth) || 1);
      const naturalHeight = Math.max(1, Number(image.naturalHeight) || 1);
      let minX = 0;
      let minY = 0;
      let maxX = naturalWidth - 1;
      let maxY = naturalHeight - 1;
      let previewSrc = src;
      let preRotated = false;

      try {
        const scan = document.createElement('canvas');
        scan.width = naturalWidth;
        scan.height = naturalHeight;
        const scanCtx = scan.getContext('2d', { willReadFrequently: true });
        if (!scanCtx) throw new Error('2d canvas unavailable');
        scanCtx.clearRect(0, 0, naturalWidth, naturalHeight);
        scanCtx.drawImage(image, 0, 0);
        const pixels = scanCtx.getImageData(0, 0, naturalWidth, naturalHeight).data;
        const rowAlphaMass = new Float64Array(naturalHeight); // Accumulates meaningful opacity by row for edge-noise-resistant crop bounds.
        const colAlphaMass = new Float64Array(naturalWidth); // Accumulates meaningful opacity by column for edge-noise-resistant crop bounds.
        let totalAlphaMass = 0;
        let foundOpaque = false;
        minX = naturalWidth;
        minY = naturalHeight;
        maxX = -1;
        maxY = -1;
        for (let y = 0; y < naturalHeight; y++) {
          for (let x = 0; x < naturalWidth; x++) {
            const alpha = pixels[((y * naturalWidth + x) * 4) + 3];
            if (alpha < KEEPSAKE_ALPHA_THRESHOLD) continue;
            const alphaMass = alpha / 255;
            rowAlphaMass[y] += alphaMass;
            colAlphaMass[x] += alphaMass;
            totalAlphaMass += alphaMass;
            foundOpaque = true;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
        if (!foundOpaque) {
          minX = 0; minY = 0; maxX = naturalWidth - 1; maxY = naturalHeight - 1;
        } else {
          const rawMinX = minX;
          const rawMinY = minY;
          const rawMaxX = maxX;
          const rawMaxY = maxY;
          // Ignore only a tiny amount of opacity mass at each outer edge. This
          // preserves legitimate thin weapon tips while preventing one stray
          // nearly/fully opaque pixel from expanding the crop across empty PNG.
          const trimMass = Math.min(
            totalAlphaMass * 0.10,
            Math.max(KEEPSAKE_ALPHA_TRIM_MIN_MASS, totalAlphaMass * KEEPSAKE_ALPHA_TRIM_FRACTION),
          );
          const lowerMeaningfulIndex = masses => {
            let mass = 0;
            for (let i = 0; i < masses.length; i++) {
              mass += masses[i];
              if (mass > trimMass) return i;
            }
            return 0;
          };
          const upperMeaningfulIndex = masses => {
            let mass = 0;
            for (let i = masses.length - 1; i >= 0; i--) {
              mass += masses[i];
              if (mass > trimMass) return i;
            }
            return masses.length - 1;
          };
          const trimmedMinX = lowerMeaningfulIndex(colAlphaMass);
          const trimmedMaxX = upperMeaningfulIndex(colAlphaMass);
          const trimmedMinY = lowerMeaningfulIndex(rowAlphaMass);
          const trimmedMaxY = upperMeaningfulIndex(rowAlphaMass);
          if (trimmedMinX <= trimmedMaxX && trimmedMinY <= trimmedMaxY) {
            minX = Math.max(rawMinX, trimmedMinX);
            maxX = Math.min(rawMaxX, trimmedMaxX);
            minY = Math.max(rawMinY, trimmedMinY);
            maxY = Math.min(rawMaxY, trimmedMaxY);
          }
        }

        const cropWidth = Math.max(1, maxX - minX + 1);
        const cropHeight = Math.max(1, maxY - minY + 1);
        const rotatedWidth = rotate90 ? cropHeight : cropWidth;
        const rotatedHeight = rotate90 ? cropWidth : cropHeight;
        const scale = Math.min(1, KEEPSAKE_PREVIEW_MAX_PX / Math.max(rotatedWidth, rotatedHeight));
        const outputWidth = Math.max(1, Math.round(rotatedWidth * scale));
        const outputHeight = Math.max(1, Math.round(rotatedHeight * scale));
        const preview = document.createElement('canvas');
        preview.width = outputWidth;
        preview.height = outputHeight;
        const previewCtx = preview.getContext('2d');
        if (!previewCtx) throw new Error('preview 2d canvas unavailable');
        previewCtx.imageSmoothingEnabled = true;
        if (rotate90) {
          previewCtx.translate(outputWidth / 2, outputHeight / 2);
          previewCtx.rotate(Math.PI / 2);
          previewCtx.drawImage(
            image,
            minX, minY, cropWidth, cropHeight,
            -(cropWidth * scale) / 2, -(cropHeight * scale) / 2,
            cropWidth * scale, cropHeight * scale,
          );
        } else {
          previewCtx.drawImage(image, minX, minY, cropWidth, cropHeight, 0, 0, outputWidth, outputHeight);
        }
        previewSrc = preview.toDataURL('image/png');
        preRotated = rotate90;
      } catch (err) {
        // Same-origin game sprites take the opaque-pixel path above. External
        // provider images may be canvas-tainted; keep them usable with an
        // orientation-aware CSS fallback rather than breaking the panel.
        window.__farmLog?.(`[Relationships] Keepsake sprite analysis fallback for ${src}: ${err?.message || err}`, 'warn', 'ui');
        minX = 0; minY = 0; maxX = naturalWidth - 1; maxY = naturalHeight - 1;
      }

      const opaqueWidth = Math.max(1, maxX - minX + 1);
      const opaqueHeight = Math.max(1, maxY - minY + 1);
      const displayWidth = rotate90 ? opaqueHeight : opaqueWidth;
      const displayHeight = rotate90 ? opaqueWidth : opaqueHeight;
      spriteVisualCache.set(cacheKey, {
        ratio: Math.max(.15, Math.min(6, displayWidth / displayHeight)),
        previewSrc,
        opaqueWidth,
        opaqueHeight,
        rotated: rotate90,
        preRotated,
      });
      scheduleKeepsakeRerender();
    };
    image.onerror = () => {
      spriteVisualCache.set(cacheKey, {
        ...fallbackSpriteVisual(keepsake),
        ratio: 1,
      });
      scheduleKeepsakeRerender();
    };
    image.src = src;
    return fallbackSpriteVisual(keepsake);
  }

  function footprintForKeepsake(keepsake) {
    const explicitW = Number(keepsake?.gridW);
    const explicitH = Number(keepsake?.gridH);
    if (Number.isFinite(explicitW) && Number.isFinite(explicitH) && explicitW > 0 && explicitH > 0) {
      return {
        w: Math.max(1, Math.min(KEEPSAKE_GRID_COLUMNS, Math.round(explicitW))),
        h: Math.max(1, Math.min(KEEPSAKE_MAX_ITEM_CELLS, Math.round(explicitH))),
      };
    }

    const ratio = spriteVisualInfo(keepsake).ratio;
    const w = Math.max(1, Math.min(KEEPSAKE_MAX_ITEM_CELLS, Math.round(Math.sqrt(KEEPSAKE_TARGET_CELLS * ratio))));
    const h = Math.max(1, Math.min(KEEPSAKE_MAX_ITEM_CELLS, Math.round(Math.sqrt(KEEPSAKE_TARGET_CELLS / ratio))));
    const tileScale = keepsake?.source === 'weapon-trust' ? KEEPSAKE_WEAPON_TILE_SCALE : 1;
    return {
      w: Math.min(KEEPSAKE_GRID_COLUMNS, w * tileScale),
      h: h * tileScale,
    };
  }

  function weaponTrustKeepsakes(npcId) {
    const trust = window.WeaponTrustVisits;
    const gifts = Array.isArray(trust?.config?.gifts) ? trust.config.gifts : [];
    if (!gifts.length) return [];

    // Combat exposes the same mutable TOOL_ITEM_DEFS table used by inventory,
    // equipment, smithing and ranged dual-role setup. Resolve the gift's actual
    // item definition from shape + metal so the keepsake automatically uses the
    // canonical weapon sprite instead of maintaining a second asset map here.
    const toolDefs = window.Combat?.deps?.TOOL_ITEM_DEFS || {};
    const definitions = Object.entries(toolDefs);
    return gifts
      .filter(gift => gift?.npcId === npcId)
      .map(gift => {
        const exact = definitions.find(([, def]) => def?.shapeKey === gift.shapeKey && def?.metalKey === gift.giftMetalKey);
        const shapeFallback = exact || definitions.find(([, def]) => def?.shapeKey === gift.shapeKey);
        const [itemKey, def] = shapeFallback || ['', null];
        return {
          id: `weapon-trust:${gift.id}`,
          npcId,
          label: def?.label || gift.dialogueLabel || gift.shapeKey || 'Keepsake',
          sprite: def?.sprite || '',
          unlocked: !!trust.giftCompleted?.(gift),
          source: 'weapon-trust',
          itemKey,
          rotate90: true,
        };
      });
  }

  function normalizeKeepsake(raw, npcId, providerIndex, itemIndex) {
    if (!raw || (raw.npcId != null && raw.npcId !== npcId)) return null;
    const id = String(raw.id || `provider-${providerIndex}:${npcId}:${itemIndex}`);
    return {
      ...raw,
      id,
      npcId,
      label: String(raw.label || 'Keepsake'),
      sprite: String(raw.sprite || ''),
      unlocked: !!raw.unlocked,
    };
  }

  function getKeepsakesForNpc(npcId) {
    const all = weaponTrustKeepsakes(npcId);
    let providerIndex = 0;
    for (const provider of keepsakeProviders) {
      try {
        const provided = provider(npcId);
        const items = Array.isArray(provided) ? provided : (provided ? [provided] : []);
        items.forEach((item, itemIndex) => {
          const normalized = normalizeKeepsake(item, npcId, providerIndex, itemIndex);
          if (normalized) all.push(normalized);
        });
      } catch (err) {
        window.__farmLog?.(`[Relationships] Keepsake provider failed: ${err?.message || err}`, 'error', 'ui');
      }
      providerIndex++;
    }

    const seen = new Set();
    return all.filter(item => {
      const normalized = normalizeKeepsake(item, npcId, -1, seen.size);
      if (!normalized || seen.has(normalized.id)) return false;
      seen.add(normalized.id);
      Object.assign(item, normalized);
      return true;
    });
  }

  function packKeepsakes(keepsakes) {
    const prepared = keepsakes.map((keepsake, originalIndex) => ({
      keepsake,
      originalIndex,
      ...footprintForKeepsake(keepsake),
    }));
    // Larger/less-flexible shapes first produces the compact "fit around each
    // other" arrangement the user wants while remaining deterministic.
    prepared.sort((a, b) => (b.w * b.h) - (a.w * a.h) || Math.max(b.w, b.h) - Math.max(a.w, a.h) || a.originalIndex - b.originalIndex);

    const occupied = [];
    const placements = [];
    const cellTaken = (row, col) => !!occupied[row]?.[col];
    const canPlace = (row, col, w, h) => {
      if (col + w > KEEPSAKE_GRID_COLUMNS) return false;
      for (let r = row; r < row + h; r++) {
        for (let c = col; c < col + w; c++) if (cellTaken(r, c)) return false;
      }
      return true;
    };
    const occupy = (row, col, w, h) => {
      for (let r = row; r < row + h; r++) {
        if (!occupied[r]) occupied[r] = [];
        for (let c = col; c < col + w; c++) occupied[r][c] = true;
      }
    };

    for (const item of prepared) {
      let placed = false;
      for (let row = 0; !placed; row++) {
        for (let col = 0; col < KEEPSAKE_GRID_COLUMNS; col++) {
          if (!canPlace(row, col, item.w, item.h)) continue;
          occupy(row, col, item.w, item.h);
          placements.push({ ...item, row, col });
          placed = true;
          break;
        }
      }
    }

    const rows = Math.max(KEEPSAKE_MIN_ROWS, ...placements.map(item => item.row + item.h), 0);
    return { placements, rows };
  }

  function escAttr(value) {
    return deps?.esc ? deps.esc(String(value ?? '')) : String(value ?? '')
      .replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  }

  function keepsakesHtml(npcId) {
    const keepsakes = getKeepsakesForNpc(npcId);
    const { placements, rows } = packKeepsakes(keepsakes);
    const itemsHtml = placements.map(({ keepsake, row, col, w, h }) => {
      const unlocked = keepsake.unlocked;
      const title = unlocked ? keepsake.label : 'Locked keepsake';
      const visual = spriteVisualInfo(keepsake);
      const sprite = keepsake.sprite
        ? `<img src="${escAttr(visual.previewSrc || keepsake.sprite)}" alt="" loading="eager">`
        : '<span class="relationship-keepsake-fallback" aria-hidden="true"></span>';
      const cssRotate = keepsake.rotate90 && !visual.preRotated ? ' css-rotate' : '';
      const fallbackWidthScale = h / Math.max(1, w);
      const fallbackHeightScale = w / Math.max(1, h);
      return `<div class="relationship-keepsake-item ${unlocked ? 'unlocked' : 'locked'}${cssRotate}" data-keepsake-id="${escAttr(keepsake.id)}" data-keepsake-source="${escAttr(keepsake.source || '')}" style="--ks-span-w:${w};--ks-span-h:${h};--ks-fallback-width-scale:${fallbackWidthScale};--ks-fallback-height-scale:${fallbackHeightScale};grid-column:${col + 1} / span ${w};grid-row:${row + 1} / span ${h}" title="${escAttr(title)}" aria-label="${escAttr(title)}">${sprite}</div>`;
    }).join('');

    return `
      <div class="relationship-keepsakes">
        <div class="relationship-keepsakes-title">Keepsakes</div>
        <div class="relationship-keepsake-grid" style="grid-template-rows:repeat(${rows}, minmax(0, 1fr));aspect-ratio:${KEEPSAKE_GRID_COLUMNS} / ${rows}" data-keepsake-count="${keepsakes.length}">
          ${itemsHtml}
        </div>
      </div>
    `;
  }

  function registerKeepsakeProvider(provider) {
    if (typeof provider !== 'function') return () => {};
    keepsakeProviders.add(provider);
    scheduleKeepsakeRerender();
    return () => {
      keepsakeProviders.delete(provider);
      scheduleKeepsakeRerender();
    };
  }

  function debugKeepsakes(npcId = null) {
    const ids = npcId
      ? [npcId]
      : [...new Set((window.WeaponTrustVisits?.config?.gifts || []).map(gift => gift?.npcId).filter(Boolean))];
    const report = {};
    for (const id of ids) {
      report[id] = packKeepsakes(getKeepsakesForNpc(id)).placements.map(item => {
        const visual = spriteVisualInfo(item.keepsake);
        return {
          id: item.keepsake.id,
          unlocked: item.keepsake.unlocked,
          sprite: item.keepsake.sprite,
          alphaThreshold: KEEPSAKE_ALPHA_THRESHOLD,
          opaquePixels: visual.opaqueWidth && visual.opaqueHeight ? `${visual.opaqueWidth}x${visual.opaqueHeight}` : 'pending/fallback',
          rotation: item.keepsake.rotate90 ? 90 : 0,
          footprint: `${item.w}x${item.h}`,
          at: `${item.col},${item.row}`,
        };
      });
    }
    window.__farmLog?.(`[Relationships] Keepsake layout ${JSON.stringify(report)}`, 'info', 'ui');
    return report;
  }

  // Dialogue memory also belongs to temporary visitors and quest actors.
  // Only canonical NPCs and relationship-capable generated walkers qualify.
  function relationshipRoster() {
    const dialogue = window.DialogueContent;
    const records = new Map((deps?.getNpcRecords?.() || []).filter(rec => rec?.id && rec.relationship !== false).map(rec => [rec.id, rec])); // Canonical roster independent of the active area.
    const walkers = new Map(); // Live profiles and generated family members, indexed once per render.
    for (const walker of deps?.npcWalkers || []) {
      const rec = walker?.rec;
      if (!rec?.id || walker._doorstepVisitor || rec.relationship === false) continue;
      walkers.set(rec.id, walker);
      if (rec.relationship && !records.has(rec.id)) records.set(rec.id, rec);
    }
    const ids = new Set(window.SpouseSocialLife?.relatedNpcIds?.() || []); // Married relatives appear even before meeting.
    for (const [id, state] of dialogue?.npcDlgState || []) {
      if (!state?.memory?.length) continue;
      if (!records.has(id)) {
        // A carried infant or temporarily unloaded child may have no live walker.
        const child = window.RomanceFamily?.wardrobeRecordFor?.(id);
        if (child?.id === id && child.isChild && child.relationship) records.set(id, child);
      }
      if (records.has(id)) ids.add(id);
    }
    return [...ids].map(npcId => {
      const walker = walkers.get(npcId);
      return { npcId, rec: walker?.rec || records.get(npcId), profile: walker?.profile };
    });
  }

  function debugRoster() {
    const shown = relationshipRoster().map(entry => entry.npcId); // Used to diagnose admitted and excluded dialogue IDs.
    const shownSet = new Set(shown);
    const hidden = [...(window.DialogueContent?.npcDlgState || [])]
      .filter(([id, state]) => state?.memory?.length && !shownSet.has(id)).map(([id]) => id);
    const report = { shown, hidden };
    window.__farmLog?.(`[Relationships] Roster ${JSON.stringify(report)}`, 'info', 'ui');
    return report;
  }

  function renderRelationshipsPanel() {
    const list = document.getElementById('relationshipsList');
    if (!list) return;
    ensureKeepsakeStyles();
    list.innerHTML = '';
    const roster = relationshipRoster(); // Used for both the empty state and personal relationship rows.
    const factions = window.NpcFavorBalance?.factionStandings?.() || []; // Group standings have their own rank; individual friendship is never copied to other members.
    if (factions.length) {
      const section = document.createElement('div'); // Renders standing in the existing Relationships tab for mobile/controller players.
      section.className = 'shop-row relationship-row';
      section.setAttribute?.('data-ctrl-item', ''); // Controller focus steps card by card and scrolls each into view.
      const heading = document.createElement('div'); // Labels the group ledger without replacing personal NPC rows.
      heading.className = 'sh-name';
      heading.textContent = 'Group Reputation';
      section.appendChild(heading);
      for (const group of factions) {
        const line = document.createElement('div'); // One ranked household, workplace or authored faction.
        line.className = 'sh-desc';
        const points = Math.round(group.points * 100) / 100; // UI rounds display only; underlying saved reputation retains precision.
        line.textContent = group.label + ' · Rank ' + (group.rank > 0 ? '+' : '') + group.rank
          + ' · ' + points + ' reputation · ×' + group.multiplier.toFixed(2) + ' Favor gains';
        section.appendChild(line);
      }
      list.appendChild(section);
    }
    if (!roster.length) {
      if (!factions.length) list.innerHTML = '<div class="delivery-row"><span class="dr-icon">💬</span><span class="dr-name">You haven\'t talked to anyone yet.</span><span class="dr-eta">—</span></div>';
      return;
    }
    roster
      .map(entry => ({ ...entry, relation: window.SpouseSocialLife?.relationshipFor?.(entry.npcId) || null, ...window.ProceduralTasks.friendshipTierProgress(entry.npcId) }))
      .sort((a, b) => Number(b.relation === 'Spouse') - Number(a.relation === 'Spouse') || b.favor - a.favor)
      .forEach(({ npcId, rec, profile, tier, favor, next, relation }) => {
        ensureChathead(npcId, profile);
        const name = rec?.name || npcId.split('_').map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(' '); // Missing remote walker records still render readable family names.
        const favorDisplay = Math.round(favor * 10) / 10;
        const progressNote = next != null ? `${Math.round((next - favor) * 10) / 10} favor to Tier ${tier + 1}` : 'max tier';
        // Same renderer the dialogue box's heart readout uses (see
        // dialogue-content.js's renderRelationshipHearts) — the Friendship
        // Tier label and this heart row are two views of the identical
        // favor number/scale, not separate trackers.
        const heartsHtml = rec ? window.DialogueContent?.renderRelationshipHearts?.(rec) || '' : ''; // An absent visitor may not have an active NPC walker.
        const rapport = Math.max(0, Math.min(100, Number(window.NpcRapport?.get?.(npcId) || 0))); // Used to render the NPC's temporary daily social affinity without altering permanent friendship sorting.
        const rapportPct = Number.isFinite(rapport) ? rapport : 0; // Used as the clamped width/value for the 0–100 rapport bar.
        const row = document.createElement('div');
        row.className = 'shop-row relationship-row';
        row.setAttribute?.('data-ctrl-item', ''); // Controller focus steps card by card and scrolls each into view.
        row.dataset.npcId = npcId;
        row.innerHTML = `
          <div class="relationship-summary">
            ${chatheadIconHtml(npcId)}
            <div class="sh-info">
              <div class="sh-name">${deps.esc(name)} — Friendship Tier ${tier}${heartsHtml ? ` ${heartsHtml}` : ''}</div>
              ${relation ? `<div class="sh-desc" style="font-weight:700;margin:3px 0">${relation === 'Spouse' ? '💍' : '🏡'} ${deps.esc(relation)}</div>` : ''}
              <div class="sh-desc">${favorDisplay} favor (${progressNote})</div>
              <div class="sh-desc" style="margin-top:5px;display:flex;align-items:center;gap:7px">
                <span style="min-width:78px">Bonding ${Math.round(rapportPct)}/100</span>
                <span role="progressbar" aria-label="Daily bonding" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(rapportPct)}" style="display:inline-block;flex:1;min-width:72px;max-width:190px;height:7px;border:1px solid rgba(255,255,255,.2);border-radius:999px;overflow:hidden;background:rgba(0,0,0,.2)">
                  <span style="display:block;height:100%;width:${rapportPct}%;background:currentColor;opacity:.72"></span>
                </span>
              </div>
              <div class="sh-desc">${discoveredGiftTraitsHtml(npcId)}</div>
            </div>
          </div>
          ${keepsakesHtml(npcId)}
        `;
        list.appendChild(row);
      });
  }

  // Gift-preference traits actually learned about this NPC so far (see
  // js/npc-gifting.js's discoveredPrefs — recorded the moment a gift's
  // reaction reveals one, not spoiled from their gifts.json data up
  // front). Loved/liked render green, disliked/hated render red, same
  // color convention as the gift prompt's own dislike/hate warning.
  function discoveredGiftTraitsHtml(npcId) {
    const found = window.NpcGifting?.getDiscoveredGiftTraits?.(npcId);
    if (!found) return '';
    const label = id => deps.esc(window.NpcGifting?.getPreferenceLabel?.(id) || window.ItemTraits?.getTraitLabel?.(id) || id);
    const group = (ids, color) => ids.length
      ? `<span style="color:${color}">${ids.map(label).join(', ')}</span>` : '';
    const parts = [
      group(found.loved, '#34d399'),
      group(found.liked, '#6aa7ff'),
      group(found.disliked, '#fbbf24'),
      group(found.hated, '#fb7185'),
    ].filter(Boolean);
    return parts.length ? `Known preferences: ${parts.join(' · ')}` : 'No known gift preferences yet — try gifting them something.';
  }

  // Trust gifts can complete while the relationship panel is closed. If a
  // future UI path leaves it open, this still flips the silhouette immediately
  // from black to its normal sprite without waiting for a menu reopen.
  document.addEventListener('hobunji-weapon-trust-gift', scheduleKeepsakeRerender);

  window.RelationshipsPanel = {
    init,
    render: renderRelationshipsPanel,
    registerKeepsakeProvider,
    getKeepsakesForNpc,
    debugKeepsakes,
    debugRoster,
  };
})();
