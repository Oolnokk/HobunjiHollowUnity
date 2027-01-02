(() => {
  'use strict';

  // Farm livestock: barn day/night homing, daytime station-wander AI, the
  // per-species animal factories (uumkao'ii + pattern-layer species),
  // adding/housing/collecting livestock, the milking/venom/stink-oil
  // harvest interaction, breeding, and the per-frame animal mesh update.
  //
  // Extracted out of game.js following the same window.<Namespace> +
  // init(deps) pattern already used by js/wild-treasure.js and
  // js/dew-vats.js. Generic furniture chair-sitting sat interleaved in the
  // same game.js section (resolveSeatWorldTransform/beginSitInteraction/
  // endSitInteraction/updateSitInteraction/makeSitInteractable — nothing
  // livestock-specific) and stayed behind in game.js rather than being
  // dragged along here; it still needs to know whether a harvest
  // interaction is in progress (to block sitting), so that's exposed via
  // isHarvesting(). LIVESTOCK_ITEM_KINDS/DEN_MOTHER_DEFS/DEN_MOTHER_ITEM_KEYS
  // stay declared in game.js (both are read from outside this system too —
  // the Inventory panel and the wild den-mother nest system respectively)
  // and are threaded through as plain deps instead. grid/farmBuildings/
  // stable/currentArea/BARN_TIERS/_playerData are all reassigned wholesale
  // at various points in game.js, so they're threaded through as getters
  // rather than captured references, same reasoning as js/dye-system.js's
  // gearInventory getter. activeCameraMode/activeCameraTarget/facingAngle
  // are both read AND written here (the harvest interaction zooms the
  // camera in and restores it after), so those three get getter+setter
  // pairs instead.
  let deps = null;
  function init(injectedDeps) { deps = injectedDeps; }

  // Livestock interaction must follow the *rendered* animal, not its tile
  // reservation. A wandering animal moves the worldObjects key at the start of
  // a hop, while its PNG planes take several frames to reach the new tile.
  const LIVESTOCK_INTERACTION_REACH = 2.25; // Maximum player-to-visible-hit ground distance, in farm tiles.
  let interactionRaycaster = null; // Lazy Three.js raycaster reused by the farm action-arch and press dispatch.
  const interactionRayHits = []; // Reused mesh-hit buffer for all visible animals within reach.
  let aimedAnimalFrame = NaN; // Last game frame for which the camera ray was tested.
  let aimedAnimalRay = null, aimedPlayerX = NaN, aimedPlayerZ = NaN; // Revalidate if camera or player changes between HUD and press.
  let aimedAnimalCache = null; // Selection shared by action buttons, prompts, and the press handler in that frame.
  const livestockAlphaMasks = new WeakMap(); // Cached, reduced-resolution opacity data per decoded sprite image; shared across the entire herd.
  let livestockUvScratch = null; // Reused UV coordinate for checking the actual alpha at each Three.js mesh hit.
  const LIVESTOCK_ALPHA_MASK_SIZE = 192; // Caps readback/memory for full-resolution animal sprite sheets.
  const LIVESTOCK_ALPHA_FALLBACK_INSET = 0.18; // If cross-origin pixels are unreadable, allow only the sprite's central body rather than its transparent rectangle.

  function _livestockAlphaMask(texture) {
    const image = texture?.image; // Actual loaded frame (plain PNG or genotype CanvasTexture) currently visible on the plane.
    const width = Number(image?.width), height = Number(image?.height); // Source dimensions used to build a bounded mask once per image.
    if (!image || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
    if (livestockAlphaMasks.has(image)) return livestockAlphaMasks.get(image);
    let mask = null;
    try {
      const longest = Math.max(width, height); // Scales all species uniformly without allocating one full-resolution RGBA copy per livestock frame.
      const maskWidth = Math.max(1, Math.round(width / longest * LIVESTOCK_ALPHA_MASK_SIZE)); // Horizontal sample count after downscaling.
      const maskHeight = Math.max(1, Math.round(height / longest * LIVESTOCK_ALPHA_MASK_SIZE)); // Vertical sample count after downscaling.
      const canvas = document.createElement('canvas'); // Temporary scratch used only on the first hit of each decoded image.
      canvas.width = maskWidth;
      canvas.height = maskHeight;
      const context = canvas.getContext('2d', { willReadFrequently: true }); // Same opaque-pixel readback approach as den-nest-system.js.
      if (context) {
        context.drawImage(image, 0, 0, maskWidth, maskHeight);
        mask = { width: maskWidth, height: maskHeight, data: context.getImageData(0, 0, maskWidth, maskHeight).data }; // Used by _livestockHitOpaque; canvas itself can be collected.
      }
    } catch (error) {
      window.__farmLog?.(`[livestock-ray] alpha mask unavailable for ${texture?.name || 'sprite'}: ${error?.message || error}`, 'warn');
    }
    livestockAlphaMasks.set(image, mask); // Cache both successful masks and unreadable sources; never retry a tainted image every frame.
    return mask;
  }

  function _livestockHitOpaque(hit, avatar) {
    const mesh = hit?.object; // Exact front/back plane returned by Three.js raycasting, not the animal's reserved logical tile.
    const uv = hit?.uv; // Mesh UVs follow even a skinned head rig; a rectangular geometry intersection alone does NOT test PNG transparency.
    const texture = mesh?.material?.map; // This is the frame actually rendered (idle/run, genotype, blink, or plain texture).
    if (!texture || !uv || !Number.isFinite(uv.x) || !Number.isFinite(uv.y)) return false;
    const mask = _livestockAlphaMask(texture);
    if (!mask) { // Missing/CORS-tainted pixel data: conservatively target the body, not the entire invisible rectangular plane.
      return uv.x >= LIVESTOCK_ALPHA_FALLBACK_INSET && uv.x <= 1 - LIVESTOCK_ALPHA_FALLBACK_INSET
        && uv.y >= LIVESTOCK_ALPHA_FALLBACK_INSET && uv.y <= 1 - LIVESTOCK_ALPHA_FALLBACK_INSET;
    }
    if (!livestockUvScratch) livestockUvScratch = new THREE.Vector2(); // Reused instead of allocating Vector2s for every potentially visible animal hit.
    // PNGPlaneAvatar mirrors a shared front map on the back card in its vertex shader.
    // When the back uses a separate pre-flipped map, Texture.transformUv itself supplies the mirror instead.
    const isShaderMirroredBack = mesh === avatar.backPlane && texture === avatar.frontPlane?.material?.map; // Detects the shared-face shader's horizontal flip.
    livestockUvScratch.set(isShaderMirroredBack ? 1 - uv.x : uv.x, uv.y);
    texture.transformUv?.(livestockUvScratch); // Honors repeat/offset and flipY from the actual active texture.
    const u = livestockUvScratch.x, v = livestockUvScratch.y; // Transformed image coordinates from 0 to 1.
    if (!Number.isFinite(u) || !Number.isFinite(v)) return false;
    const x = Math.min(mask.width - 1, Math.max(0, Math.floor(u * mask.width))); // One bounded alpha pixel, with no canvas readback on subsequent rays.
    const y = Math.min(mask.height - 1, Math.max(0, Math.floor(v * mask.height))); // Canvas/ImageData uses top-left row 0 after texture flipY is applied.
    const alpha = mask.data[(y * mask.width + x) * 4 + 3]; // The same alpha channel that the PNG-plane material uses for its visible silhouette.
    return alpha >= Math.max(16, Math.round((Number(mesh.material?.alphaTest) || 0.35) * 255)); // Match the visual material's cutout threshold, ignoring transparent background.
  }

  function aimedAnimal() {
    if (!deps || deps.getCurrentArea?.() !== 'farm') {
      aimedAnimalFrame = NaN; aimedAnimalRay = null; aimedAnimalCache = null;
      window.DebugHitboxes?.clearInteractionFocus?.('livestock');
      return null;
    }
    const targeting = window.InteractionTargeting; // The neutral world-ray authority owns normalization and hit ordering.
    const frame = Number(deps.getInteractionFrameTime?.());
    const ray = deps.getPlayerInteractionRay?.(); // Same immutable camera ray as other providers.
    const playerX = Number(deps.player?.x) / Number(deps.TILE), playerZ = Number(deps.player?.y) / Number(deps.TILE);
    if (Number.isFinite(frame) && frame > 0 && frame === aimedAnimalFrame
        && targeting.sameRay(ray, aimedAnimalRay) && playerX === aimedPlayerX && playerZ === aimedPlayerZ
        && (!aimedAnimalCache || (aimedAnimalCache.avatarRef?.group?.visible && aimedAnimalCache.avatarRef.group.parent
          && !aimedAnimalCache._barnHome && !aimedAnimalCache._vatWorkPose && !aimedAnimalCache._harvestFrozen))) return aimedAnimalCache;
    aimedAnimalFrame = frame;
    aimedAnimalRay = ray; aimedPlayerX = playerX; aimedPlayerZ = playerZ;
    aimedAnimalCache = null;
    interactionRaycaster = targeting.raycasterFor(ray, Infinity, interactionRaycaster);
    if (!interactionRaycaster || !Number.isFinite(playerX) || !Number.isFinite(playerZ)) {
      window.DebugHitboxes?.clearInteractionFocus?.('livestock');
      return null;
    }
    const focus = targeting.nearestMeshHit(deps.animalObjects, animal => {
      const avatar = animal?.avatarRef;
      const root = avatar?.group;
      if (!root?.visible || !root.parent || animal._barnHome || animal._vatWorkPose || animal._harvestFrozen) return null;
      const scale = Math.max(Math.abs(Number(root.scale?.x) || 1), Math.abs(Number(root.scale?.y) || 1), Math.abs(Number(root.scale?.z) || 1));
      const visualExtent = Math.hypot(Number(animal.modelWidth) || 1, Number(animal.modelHeight) || 1) * scale * 0.5;
      if (Math.hypot((Number(root.position?.x) || 0) - playerX, (Number(root.position?.z) || 0) - playerZ) > LIVESTOCK_INTERACTION_REACH + visualExtent) return null;
      root.updateMatrixWorld?.(true); // Live rig transform, not the logical reservation tile.
      interactionRayHits.length = 0;
      if (avatar.frontPlane?.isMesh && avatar.frontPlane.visible) interactionRaycaster.intersectObject(avatar.frontPlane, false, interactionRayHits);
      if (avatar.backPlane?.isMesh && avatar.backPlane.visible) interactionRaycaster.intersectObject(avatar.backPlane, false, interactionRayHits);
      return interactionRayHits; // Reused by the next candidate only after the shared picker has consumed it.
    }, (hit, animal) => hit?.point && _livestockHitOpaque(hit, animal.avatarRef)
      && Math.hypot(hit.point.x-playerX,hit.point.z-playerZ) <= LIVESTOCK_INTERACTION_REACH,
    (hit,animal)=>targeting.meshSightClear(interactionRaycaster,hit,animal.avatarRef.group)); // Transparent margins and solid obstructions cannot claim input.
    if (focus) {
      aimedAnimalCache = focus.candidate;
      window.DebugHitboxes?.noteInteractionFocus?.({
        candidate: { type: 'livestock', id: aimedAnimalCache.livestockId },
        point: focus.point, distanceWorld: focus.distanceWorld,
      });
    } else window.DebugHitboxes?.clearInteractionFocus?.('livestock');
    return aimedAnimalCache;
  }

  // ── Heart levels (0-5, in 1/5-heart steps) ──────────────────────────
  // A housed animal's heart level rises or falls by one step per day
  // depending on whether its assigned trough held feed it actually eats
  // (see tickHearts) — see collectResource for the quality/cooldown
  // payoff and tickBreedingProgress for the offspring-rarity/gestation-speed one.
  const HEART_MAX = 5;
  const HEART_STEP = 1 / 5;
  const HEART_DEFAULT = 2; // Starting point for newly released/born livestock — neither neglected nor doted on yet.

  function dietFor(kind) {
    return deps.LIVESTOCK_DIET?.[kind] || 'omnivore';
  }
  // Which barn-trough feed item keys a given diet will actually eat.
  function feedKeysForDiet(diet) {
    if (diet === 'predator') return ['meatFodder'];
    if (diet === 'prey') return ['plantFodder'];
    return ['plantFodder', 'meatFodder'];
  }
  const coopGuest = () => (window.CoopFarmAnimals?.isGuest() ? window.CoopFarmAnimals : null); // A co-op guest asks the host instead of changing its copy.
  const TROUGH_CAPACITY = 7; // "up to a week's feed in advance"

  // Lazily creates/resizes a barn's troughs array to match its tier's
  // slot count — barns built before this feature (or a tier whose slot
  // count later changed) just grow/shrink to fit instead of erroring.
  // Each trough is itself TROUGH_CAPACITY (7) individual feed slots —
  // "akin to farm storage" but non-stacking, one fodder unit per slot —
  // rather than a flat {plantFodder,meatFodder} count, so a trough can
  // genuinely be picked apart/refilled slot by slot from its panel.
  function _ensureBarnTroughs(barn) {
    const slots = deps.getBarnTiers()[barn.tier]?.slots || 0;
    if (!Array.isArray(barn.troughs)) barn.troughs = [];
    while (barn.troughs.length < slots) barn.troughs.push({ slots: Array(TROUGH_CAPACITY).fill(null) });
    if (barn.troughs.length > slots) barn.troughs.length = slots;
    for (const trough of barn.troughs) {
      if (Array.isArray(trough.slots)) continue;
      // Migrate a pre-slot-inventory trough ({plantFodder,meatFodder}
      // counts) into filled slots instead of just dropping its contents.
      const migrated = [];
      for (let i = 0; i < (trough.plantFodder || 0) && migrated.length < TROUGH_CAPACITY; i++) migrated.push('plantFodder');
      for (let i = 0; i < (trough.meatFodder || 0) && migrated.length < TROUGH_CAPACITY; i++) migrated.push('meatFodder');
      while (migrated.length < TROUGH_CAPACITY) migrated.push(null);
      trough.slots = migrated;
      delete trough.plantFodder; delete trough.meatFodder;
    }
    return barn.troughs;
  }
  function troughTotal(trough) {
    return trough?.slots ? trough.slots.filter(Boolean).length : 0;
  }

  // Deposits up to `amount` held Plant/Meat Fodder into a specific barn
  // trough's empty slots (one unit per slot, never stacked) — called from
  // the trough's in-world panel (see game.js's openTroughPanel). source: 'bag', 'storage', or 'given' (by a co-op guest, from their own bag).
  function depositFeedToTrough(barnId, troughIndex, itemKey, amount = 1, source = 'bag') {
    if (!deps.hasFarmPermission('livestock')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can manage livestock." };
    if (itemKey !== 'plantFodder' && itemKey !== 'meatFodder') return { ok: false, message: 'Troughs only hold Plant Fodder or Meat Fodder.' };
    const farmBuildings = deps.getFarmBuildings();
    const barn = farmBuildings.find(b => b.id === barnId && b.kind === 'barn');
    if (!barn) return { ok: false, message: 'Barn not found.' };
    const troughs = _ensureBarnTroughs(barn);
    const trough = troughs[troughIndex];
    if (!trough) return { ok: false, message: 'No trough there.' };
    const storage = source === 'storage' ? window.FarmProduction?.familyStorageAccess?.() : null; // Family workers use farm fodder, never the player's held stack.
    if (source === 'storage' && !storage) return { ok: false, message: 'Storage permission required.' };
    const given = source === 'given', stock = storage ? storage.load() : given ? { [itemKey]: amount } : deps.inventory;
    if (!Number.isSafeInteger(amount) || amount < 1) return { ok: false, message: 'Choose a positive whole quantity.' };
    const held = stock[itemKey] || 0;
    const empty = []; // Reserve slots without mutating the trough until storage commits.
    for (let i = 0; i < trough.slots.length && empty.length < amount && empty.length < held; i++) if (trough.slots[i] == null) empty.push(i);
    const moved = empty.length;
    if (moved <= 0) return { ok: false, message: troughTotal(trough) >= TROUGH_CAPACITY ? 'That trough is full.' : `No ${deps.ITEM_DEFS[itemKey]?.label || itemKey} to add.` };
    if (source === 'bag' && coopGuest()) return coopGuest().feed(barnId, troughIndex, itemKey, moved);
    const originalStock = storage ? { ...stock } : null; // Retain original feed stock for a failed layout write.
    if (storage) {
      if (storage.save({ ...stock, [itemKey]: held - moved }) === false) return { ok: false, message: 'Could not save fodder withdrawal.' };
    } else if (!given) { stock[itemKey] -= moved; deps.clampInventoryStack(itemKey); }
    for (const index of empty) trough.slots[index] = itemKey;
    const layoutSaved = deps.saveFarmLayout() !== false;
    const bagSaved = storage || given || (layoutSaved && deps.saveMemberWorldData?.() !== false);
    if (!layoutSaved || !bagSaved) {
      for (const index of empty) trough.slots[index] = null;
      if (storage) {
        if (storage.save(originalStock) === false) deps.debugLog?.('Family fodder rollback could not restore storage; check saved farm data.','error');
      } else stock[itemKey] = held;
      if (layoutSaved && deps.saveFarmLayout() === false) deps.debugLog?.('Trough layout rollback failed. Check farm data.','error');
      return { ok: false, message: 'Could not save trough refill.' };
    }
    deps.refreshTroughVisual?.(barnId, troughIndex);
    if (source === 'bag') {
      const assigned = deps.loadWorldLivestock().find(entry => entry.barnId === barnId && entry.troughIndex === troughIndex);
      window.HobunjiActivityEvents?.emit('farm_trough_filled', { itemKey, amount: moved, livestockId: assigned?.id });
    }
    return { ok: true, moved, message: `Added ${moved} ${deps.ITEM_DEFS[itemKey]?.label || itemKey} to the trough (${troughTotal(trough)}/${TROUGH_CAPACITY}).` };
  }

  // Takes one specific slot's fodder back out of a trough and returns it
  // to the player's bag — called from the trough panel's "Take" button.
  function withdrawFeedFromTrough(barnId, troughIndex, slotIndex, guest = null) { // guest: { goods, left } receives it instead of this player's bag.
    if (!deps.hasFarmPermission('livestock')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can manage livestock." };
    const farmBuildings = deps.getFarmBuildings();
    const barn = farmBuildings.find(b => b.id === barnId && b.kind === 'barn');
    if (!barn) return { ok: false, message: 'Barn not found.' };
    const troughs = _ensureBarnTroughs(barn);
    const trough = troughs[troughIndex];
    if (!trough) return { ok: false, message: 'No trough there.' };
    const indices = slotIndex == null ? trough.slots.map((_, i) => i) : [slotIndex]; // Null means take all that fits, in slot order.
    if (coopGuest()) {
      const room = {}; // By fodder, what this bag still takes.
      for (const index of indices) { const key = trough.slots[index]; if (key) room[key] = Math.max(0, window.InventoryStacks.MAX_TOTAL - (deps.inventory[key] || 0)); }
      if (!Object.values(room).some(count => count > 0)) return { ok: false, message: 'No fodder to take, or your bag is full.' };
      return coopGuest().emptyTrough(barnId, troughIndex, slotIndex, room);
    }
    const previous = {}; // Original counts for rollback if the layout write fails.
    const moved = [];
    for (const index of indices) {
      const key = trough.slots[index];
      if (!key || (guest ? !(guest.left[key] > 0) : (deps.inventory[key] || 0) >= window.InventoryStacks.MAX_TOTAL)) continue;
      if (guest) { guest.left[key]--; guest.goods[key] = (guest.goods[key] || 0) + 1; }
      else {
        if (!(key in previous)) previous[key] = deps.inventory[key];
        deps.inventory[key] = (deps.inventory[key] || 0) + 1;
      }
      trough.slots[index] = null;
      moved.push([index, key]);
    }
    if (!moved.length) return { ok: false, message: 'No fodder to take, or your bag is full.' };
    const layoutSaved = deps.saveFarmLayout() !== false;
    if (!layoutSaved || (!guest && deps.saveMemberWorldData?.() === false)) {
      if (guest) for (const key of Object.keys(guest.goods)) delete guest.goods[key];
      for (const [index, key] of moved) trough.slots[index] = key;
      for (const [key, count] of Object.entries(previous)) {
        if (count === undefined) delete deps.inventory[key]; else deps.inventory[key] = count;
      }
      if (layoutSaved && deps.saveFarmLayout() === false) deps.debugLog?.('Trough layout rollback failed. Check farm data.','error');
      return { ok: false, message: 'Could not save trough withdrawal.' };
    }
    deps.refreshTroughVisual?.(barnId, troughIndex);
    return { ok: true, message: 'Took ' + moved.length + ' fodder from the trough.' };
  }

  // Re-homes a housed animal to a different trough within its own barn
  // (or clears its assignment with troughIndex null) — separate from
  // assignToBarn, which only auto-picks the first free trough.
  function assignToTrough(livestockId, troughIndex) {
    if (!deps.hasFarmPermission('livestock')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can manage livestock." };
    const list = deps.loadWorldLivestock();
    const rec = list.find(l => l.id === livestockId);
    if (!rec || !rec.barnId) return { ok: false, message: 'That animal is not housed in a barn.' };
    const farmBuildings = deps.getFarmBuildings();
    const barn = farmBuildings.find(b => b.id === rec.barnId && b.kind === 'barn');
    if (!barn) return { ok: false, message: 'Barn not found.' };
    const troughs = _ensureBarnTroughs(barn);
    if (troughIndex != null) {
      if (!troughs[troughIndex]) return { ok: false, message: 'No trough there.' };
      const takenBy = list.find(l => l.barnId === rec.barnId && l.troughIndex === troughIndex && l.id !== livestockId);
      if (takenBy) return { ok: false, message: `That trough is already ${takenBy.name}'s.` };
    }
    rec.troughIndex = troughIndex;
    deps.saveWorldLivestock(list);
    return { ok: true, message: troughIndex != null ? `${rec.name} assigned to trough ${troughIndex + 1}.` : `${rec.name} unassigned from its trough.` };
  }

  // kind|frame|sig|blink -> {front, back} CanvasTexture, so every distinct
  // genotype/blink combo gets composited and uploaded to the GPU exactly
  // once and is then reused forever — the same cache-by-signature pattern
  // game.js's own _getGenotypeTextures uses for wild/companion creatures.
  // Without this, every single blink toggle (see _tickFarmAnimalBlink,
  // which fires repeatedly for as long as a genotype-bearing animal is
  // alive) minted a brand-new CanvasTexture pair and dropped the previous
  // pair's material.map reference without ever calling .dispose() on it —
  // a real, unbounded WebGL texture leak whose rate scales with both how
  // many genotype animals a save has accumulated (bred up over long play
  // sessions) and how long the farm stays loaded, which is exactly what
  // was crashing long-lived saves on mobile from GPU-memory exhaustion.
  const _farmGenotypeTexCache = new Map();
  const _farmTextureResidency = window.CreatureTextureCache.create('farm', null, _farmGenotypeTexCache, { frameSetOf: window.CreatureTextureCache.genotypeFrameSetKey }); // Shares the lifecycle/idle-memory policy used by wild animals.
  const _farmGenotypeTexPending = new Map(); // Shares one compose/upload among animals requesting the same signature concurrently.
  window.HobunjiCacheAudit?.register('FarmAnimals.genotypeTexCache', () => _farmGenotypeTexCache.size);

  // Composites a genotype's textures onto an animal's front/back planes —
  // shared by both factories' initial one-shot compose below and their
  // per-frame frame/blink recompose (_tickFarmAnimalFrame): the composite
  // is reapplied whenever the idle/run frame or window.CreatureBlink's
  // eyes-open/shut state actually changes. Resolves true once a real
  // composited texture got applied, false otherwise (no genotype, no
  // renderer, or a failed compose) — callers use this to know whether to
  // retry.
  function _applyGenotypeCompositeTexture(avatarRef, kind, frame, genotype, blinkShut) {
    if (!genotype || !window.CreatureGeneticsRender) return Promise.resolve(false);
    const sig = window.CreatureGeneticsRender.genotypeSignature(kind, genotype);
    const key = `${kind}|${frame}|${sig}|${window.CreatureGeneticsRender.eyeStateKey?.(blinkShut) || (blinkShut ? 'b' : 'o')}`;
    const applyCached = (tex) => {
      if (window.CreatureTextureCache.isDisposed(avatarRef)) return false; // A late compose must not attach textures to a despawned animal.
      tex = _farmTextureResidency.get(key) || _farmTextureResidency.put(key, tex); // A completed request may have waited through an idle-cache eviction.
      _farmTextureResidency.retain(avatarRef, key);
      for (const child of avatarRef.group.children) {
        if (!child.material) continue;
        const hadMap = !!child.material.map; // Preserve initial shader setup while avoiding recompilation on blink swaps.
        if (child.name.endsWith('_front_plane')) { child.material.map = tex.front; }
        else if (child.name.endsWith('_back_plane')) { child.material.map = window.PNGPlaneAvatar?.backMapFor?.(child.material, tex) || tex.back; } // Mirror-capable back cards reuse the front texture.
        if (!hadMap && child.material.map) child.material.needsUpdate = true;
      }
      return true;
    };
    const cached = _farmTextureResidency.get(key);
    if (cached) return Promise.resolve(applyCached(cached));
    if (_farmGenotypeTexPending.has(key)) return _farmGenotypeTexPending.get(key).then(tex => tex ? applyCached(tex) : false);
    const p = window.Combat?.deps?.player, tile = window.Combat?.deps?.TILE; // World-space tile position converted to the same pixels used by wildlife.
    const pos = avatarRef.group?.position;
    const distanceSquared = Number.isFinite(tile) && tile > 0 && pos && avatarRef.group.parent === window.GridTileAccessors?.getActiveScene?.() ? (pos.x*tile-p?.x)**2+(pos.z*tile-p?.y)**2 : Infinity;
    const pending = window.CreatureGeneticsRender.composeFrame(kind, frame, genotype, blinkShut, { priority: 'farm', distanceSquared }).then(canvas => { // One GPU texture pair per key even when multiple animals blink together.
      if (!canvas) return null;
      canvas = window.CreatureTextureCache.fitGeneratedCanvas?.(canvas) || canvas; // Cached at display size, not native sprite size.
      const frontTex = new THREE.CanvasTexture(canvas); frontTex.colorSpace = THREE.SRGBColorSpace;
      const backTex = new THREE.CanvasTexture(canvas); backTex.colorSpace = THREE.SRGBColorSpace;
      backTex.wrapS = THREE.RepeatWrapping; backTex.repeat.set(-1, 1); backTex.offset.set(1, 0);
      const tex = { front: frontTex, back: backTex };
      return _farmTextureResidency.put(key, tex);
    }).catch(() => null).finally(() => _farmGenotypeTexPending.delete(key));
    _farmGenotypeTexPending.set(key, pending);
    return pending.then(tex => tex ? applyCached(tex) : false);
  }

  // ── Locomotion frames (idle ↔ run1/run2) ─────────────────────────────
  // Wild creatures swap between their idle and run sprites as they move
  // (game.js updateCreatureAnimFrame). Farm livestock use the same species
  // art, so they cycle the same frames while a station-wander / barn-homing
  // hop is actually moving them, using RUN_FRAME_STRIDE_PX as the equal-frame distance unit
  // (30px of a 55px tile), weighted by the shared run pose ratio.
  const FARM_ANIMAL_RUN_STRIDE_TILES = 30 / 55;
  const FARM_ANIMAL_IDLE_SETTLE_SEC = 0.12; // Holds the walk frame through a one-frame stall so hop-to-hop hand-offs don't flicker to idle.
  const FARM_ANIMAL_TELEPORT_TILES = 2; // A bigger single-frame jump (barn wake-up, re-spawn) is a reposition, not a walk.

  // Plain (no genotype) frames are static PNGs; a frame is only bound once it
  // has loaded so a not-yet-decoded sprite never blanks the animal.
  const _farmPlainFrameCache = new Map(); // url -> { front, back, ready }
  window.HobunjiCacheAudit?.register('FarmAnimals.plainFrameCache', () => _farmPlainFrameCache.size);
  function _farmPlainFrame(url) {
    let entry = _farmPlainFrameCache.get(url);
    if (entry) return entry;
    entry = { ready: false };
    const front = new THREE.TextureLoader().load(url, () => { entry.ready = true; });
    front.colorSpace = THREE.SRGBColorSpace;
    const back = front.clone(); // Shares the decoded image; only uploads if a non-mirroring back card binds it.
    back.wrapS = THREE.RepeatWrapping; back.repeat.set(-1, 1); back.offset.set(1, 0);
    entry.front = front; entry.back = back;
    _farmPlainFrameCache.set(url, entry);
    return entry;
  }
  function _applyPlainFrameTexture(avatarRef, url) {
    const entry = _farmPlainFrame(url);
    if (!entry.ready || window.CreatureTextureCache.isDisposed(avatarRef)) return false;
    for (const child of avatarRef.group.children) {
      if (!child.material) continue;
      const hadMap = !!child.material.map;
      if (child.name.endsWith('_front_plane')) child.material.map = entry.front;
      else if (child.name.endsWith('_back_plane')) child.material.map = window.PNGPlaneAvatar?.backMapFor?.(child.material, entry) || entry.back;
      else continue;
      if (!hadMap) child.material.needsUpdate = true;
    }
    return true;
  }

  // Sprite set for a livestock kind: the shared CREATURE_DB def first, then the
  // genetics renderer's base art. Returns null when a kind has no run frames.
  function _farmAnimalSprites(kind) {
    const def = deps.CREATURE_DB?.[kind]?.sprites;
    if (def?.idle && def.run?.length) return def;
    const base = window.CreatureGeneticsRender?.SPECIES?.[kind]?.base;
    if (base?.idle && base.run1) return { idle: base.idle, run: [base.run1, base.run2].filter(Boolean) };
    return null;
  }

  // Distance-driven walk cycle: advances the run frame by ground actually
  // covered since the last call (never by elapsed time), so a standing animal
  // idles and a walking one animates at a pace that matches its speed.
  function _updateFarmAnimalLocomotion(animal, dt, forceIdle) {
    const lastX = animal._locoLastX ?? animal.wx, lastZ = animal._locoLastZ ?? animal.wz;
    const moved = Math.hypot(animal.wx - lastX, animal.wz - lastZ);
    animal._locoLastX = animal.wx; animal._locoLastZ = animal.wz;
    if (forceIdle || !(moved > 1e-4) || moved > FARM_ANIMAL_TELEPORT_TILES) {
      animal._locoIdleT = (animal._locoIdleT || 0) + Math.max(0, dt || 0);
      if (forceIdle || animal._locoIdleT >= FARM_ANIMAL_IDLE_SETTLE_SEC) { animal._locoWalking = false; animal._locoDist = 0; }
      return;
    }
    animal._locoIdleT = 0;
    if (!animal._locoWalking) { animal._locoWalking = true; animal._locoDist = 0; }
    animal._locoDist = (animal._locoDist || 0) + moved;
    const sprites = _farmAnimalSprites(animal.animalKey);
    const frames = sprites?.run?.length || 0;
    if (!frames) return;
    let stride = FARM_ANIMAL_RUN_STRIDE_TILES * (window.CreatureGait?.frameSpan(animal._locoRunFrame || 0, frames) ?? 1); // Share the 70:30 poses while preserving the farm's full cycle distance.
    while (animal._locoDist >= stride) {
      animal._locoDist -= stride;
      animal._locoRunFrame = ((animal._locoRunFrame || 0) + 1) % frames;
      stride = FARM_ANIMAL_RUN_STRIDE_TILES * (window.CreatureGait?.frameSpan(animal._locoRunFrame, frames) ?? 1);
    }
  }

  // Applies whichever sprite frame the animal should currently show (idle or
  // the current run frame, plus eye-blink for genotype animals) and recomposes
  // only when that frame/blink combination actually changed. One compose at a
  // time per animal (_frameComposePending) so requests can't overlap or land
  // out of order; the previous frame stays on screen until the next is ready.
  function _tickFarmAnimalFrame(animal, dt, forceIdle) {
    _updateFarmAnimalLocomotion(animal, dt, forceIdle);
    if (animal._frameComposePending || (animal._frameRetryAt && performance.now() < animal._frameRetryAt)) return; // Avoid a failed asset retry becoming a per-frame load/log storm.
    const sprites = _farmAnimalSprites(animal.animalKey);
    const walking = !!animal._locoWalking && !!sprites?.run?.length;
    const runIdx = walking ? (animal._locoRunFrame || 0) % sprites.run.length : 0;
    const frameKey = walking ? 'run' + (runIdx + 1) : 'idle';
    const genotypeAnimal = !!animal.genotype && !!window.CreatureGeneticsRender;
    const blinkShut = genotypeAnimal ? (window.CreatureBlink?.getVisualState?.(animal, animal.animalKey, performance.now()) ?? false) : false;
    if (animal._frameAppliedKey === frameKey && animal._blinkAppliedShut === blinkShut) return;
    if (genotypeAnimal) {
      animal._frameComposePending = true;
      _applyGenotypeCompositeTexture(animal.avatarRef, animal.animalKey, frameKey, animal.genotype, blinkShut).then(applied => {
        animal._frameComposePending = false;
        if (applied) {
          animal._frameAppliedKey = frameKey; animal._blinkAppliedShut = blinkShut;
          animal._frameRetryAt = 0; // Successful complete art resumes normal animated frame changes immediately.
        } else {
          animal._frameRetryAt = performance.now() + 2000; // Missing art or a failed compose can recover after a short cooldown.
        }
      }, error => {
        animal._frameComposePending = false;
        animal._frameRetryAt = performance.now() + 2000;
        window.__farmLog?.('[genotype-render] livestock frame application retry: ' + (error?.message || error), 'warn');
      });
      return;
    }
    // Plain-sprite animal: nothing to swap unless it has distinct art to show.
    if (!sprites) return;
    if (!walking && animal._frameAppliedKey === undefined) { animal._frameAppliedKey = frameKey; animal._blinkAppliedShut = blinkShut; return; } // Spawned art is already the idle frame; don't rebind it until the animal first walks.
    const url = walking ? sprites.run[runIdx] : sprites.idle;
    if (_applyPlainFrameTexture(animal.avatarRef, url)) { animal._frameAppliedKey = frameKey; animal._blinkAppliedShut = blinkShut; }
  }

  // Blink-only tick for animals that are held still (dialogue / harvest): the
  // frame logic above handles blink too, so this is just "stand and idle".
  function _tickFarmAnimalBlink(animal, dt) {
    _tickFarmAnimalFrame(animal, dt, true);
  }

  function canSpawnAt(col, row) {
    const grid = deps.getGrid();
    const tile = grid[row]?.[col];
    if (!tile || deps.getWorldObjectAt(col, row)) return false;
    if (tile.crop || deps.isSolid(tile.type) || tile.type === deps.TileType.TRENCH || tile.type === deps.TileType.RIVER || tile.type === deps.TileType.STREAM) return false;
    return true;
  }

  // ── Barn day/night + resource collection, shared by every farm-
  // livestock factory (makeUumkaoiiAnimal, makePatternLivestockAnimal).
  // At night, an animal assigned to a barn walks toward it and "goes
  // inside" (hidden + its tile freed) until morning, when it re-emerges
  // beside the barn. Unassigned (stasis) livestock never spawn at all
  // (see addFromItem), so this only ever runs for housed ones.
  function _farmAnimalBarnTick(animal) {
    const night = window.Music?.isNightTime() || (window.TothalBlizzard?.currentState?.()?.storm || 0) > 0.01; // Housed livestock reuse their existing barn-home path during the extreme storm.
    if (animal._barnHome) {
      if (!night) _farmAnimalWakeUp(animal);
      return true;
    }
    const rec = deps.loadWorldLivestock().find(l => l.id === animal.livestockId);
    const farmBuildings = deps.getFarmBuildings();
    const barn = rec?.barnId ? farmBuildings.find(b => b.id === rec.barnId && b.kind === 'barn') : null;
    if (!night || !barn) return false; // no barn, or daytime — fall through to normal wander
    _farmAnimalStepTowardBarn(animal, barn);
    return true;
  }

  // ── Co-op: one window walks the livestock, the others follow it (js/coop-farm-objects.js) ──
  let herdFollowed = false; // True while another window decides where these animals go.
  function setHerdFollowed(followed) { herdFollowed = followed; }
  const ownsTile = animal => deps.worldObjects.get(animal.col + ',' + animal.row) === animal;
  function followTo(animal, col, row, home) { // Same walk as a local hop: the tile changes at once and update() walks there.
    if (animal._vatWorkPose || animal._harvestFrozen || animal._dialogueFrozen || !deps.getGrid()[row]?.[col]) return;
    const group = animal.avatarRef?.group, woke = animal._barnHome && !home;
    if (home) {
      if (animal._barnHome) return;
      if (ownsTile(animal)) deps.worldObjects.delete(animal.col + ',' + animal.row);
      animal._barnHome = true;
      if (group) group.visible = false;
      return;
    }
    if (!woke && animal.col === col && animal.row === row) return;
    if (ownsTile(animal)) deps.worldObjects.delete(animal.col + ',' + animal.row);
    const dx = col + 0.5 - animal.wx, dz = row + 0.5 - animal.wz;
    if (woke || Math.hypot(dx, dz) > FOLLOW_SNAP_TILES) { animal.wx = col + 0.5; animal.wz = row + 0.5; }
    else if (Math.hypot(dx, dz) > 0.05) animal.targetRot = -Math.atan2(dz, dx) + Math.PI / 2;
    animal.col = animal.targetCol = animal.homeCol = col; animal.row = animal.targetRow = animal.homeRow = row;
    animal.wanderTargetCol = animal.wanderTargetRow = animal._wanderPath = null; // Nothing stale to walk back to if this window takes over.
    animal._barnHome = false;
    if (woke && group) group.visible = true;
    if (!deps.worldObjects.has(col + ',' + row)) deps.worldObjects.set(col + ',' + row, animal);
  }
  const FOLLOW_SNAP_TILES = 4;
  function removeLive(livestockId) { // Only its body; the record is the caller's business.
    for (const animal of deps.animalObjects) {
      if (animal.livestockId !== livestockId) continue;
      if (ownsTile(animal)) deps.worldObjects.delete(animal.col + ',' + animal.row);
      deps.animalObjects.delete(animal);
      animal.reset?.();
    }
  }

  // Takes exactly one greedy tile-hop toward (targetCol,targetRow) —
  // shared by barn-homing (_farmAnimalStepTowardBarn) and daytime
  // station-wander (_farmAnimalWanderTick) so there's one place that
  // knows how to move an animal one tile, instead of two hand-copies.
  // Prefers the diagonal-ish direction first, then straightens out along
  // whichever single axis still has distance left. Urgent barn homing may
  // opt into unrelated cardinal fallbacks; daytime roaming does not, so a
  // blocked animal paths around the obstruction instead of wandering away
  // from its chosen station. onStep, if given, runs after a successful hop
  // with the tile the animal just left (uumkao'ii's dew-pile drop uses this).
  // Returns true if it actually moved, false if every direction was
  // blocked (caller decides what "stuck" means for it).
  function _farmAnimalStepToward(animal, targetCol, targetRow, onStep, isBlocked, allowUnrelatedFallback = true) {
    const dc = Math.sign(targetCol - animal.col), dr = Math.sign(targetRow - animal.row);
    const directDirs = [{ dc, dr }, { dc, dr: 0 }, { dc: 0, dr }]; // Used to keep station travel aimed at its chosen destination.
    const fallbackDirs = allowUnrelatedFallback ? [{ dc: 1, dr: 0 }, { dc: -1, dr: 0 }, { dc: 0, dr: 1 }, { dc: 0, dr: -1 }] : []; // Used only by urgent barn homing.
    const dirs = directDirs.concat(fallbackDirs)
      .filter(d => d.dc || d.dr);
    for (const d of dirs) {
      const nc = animal.col + d.dc, nr = animal.row + d.dr;
      if (!deps.getGrid()[nr]?.[nc]) continue;
      if (!canSpawnAt(nc, nr)) continue;
      if (isBlocked?.(nc, nr)) continue;
      if (window.AreaFootprintBlockers?.blocksBox?.('farm', nc + 0.5, nr + 0.5, 0.3)) continue; // Parked carts and other sub-tile solids.
      const oldCol = animal.col, oldRow = animal.row;
      deps.worldObjects.delete(animal.col + ',' + animal.row);
      animal.col = nc; animal.row = nr; animal.targetCol = nc; animal.targetRow = nr;
      deps.worldObjects.set(nc + ',' + nr, animal);
      animal.targetRot = -Math.atan2(d.dr, d.dc) + Math.PI / 2;
      onStep?.(oldCol, oldRow);
      return true;
    }
    return false;
  }

  // A barn's rendered structure (roof eaves, foundation slab) visually
  // extends past its own reserved w×h footprint tiles, so a wandering
  // animal standing on the tile immediately outside that footprint can
  // still end up rendered behind/underneath the barn from the camera —
  // effectively invisible despite never having stepped onto an occupied
  // tile. This is the same 1-tile "personal space" ring the night
  // barn-homing walk already uses to decide when it's close enough to
  // go inside (see _farmAnimalStepTowardBarn's own touchingBarn check
  // below) — station-wander reuses it too so daytime wandering can never
  // park an animal somewhere that visual overlap could hide it.
  function _tileTouchesAnyBarn(col, row) {
    for (const barn of deps.getFarmBuildings()) {
      if (col >= barn.col - 1 && col <= barn.col + barn.w && row >= barn.row - 1 && row <= barn.row + barn.h) return true;
    }
    return false;
  }

  function _farmAnimalStepTowardBarn(animal, barn) {
    // Same hop gate as station-wander. Without it barn homing hopped on
    // every 5 Hz AI tick, far faster than the rendered walk, so the logical
    // animal reached the barn (and hid) while its body was tiles behind.
    if (!_farmAnimalNearTargetTile(animal, FARM_ANIMAL_HOP_CHAIN_TILES)) return;
    const cx = barn.col + barn.w / 2, cz = barn.row + barn.h / 2;
    const touchingBarn = animal.col >= barn.col - 1 && animal.col <= barn.col + barn.w
      && animal.row >= barn.row - 1 && animal.row <= barn.row + barn.h;
    if (touchingBarn) {
      deps.worldObjects.delete(animal.col + ',' + animal.row);
      animal.avatarRef.group.visible = false;
      animal._barnHome = true;
      return;
    }
    _farmAnimalStepToward(animal, Math.round(cx - 0.5), Math.round(cz - 0.5));
  }

  // ── Daytime station wander ───────────────────────────────────────────
  // Replaces the old "re-roll a brand new random direction almost every
  // tick" wander (which produced visible jitter/reversal, since a fresh
  // decision could interrupt a hop that hadn't even finished lerping
  // yet), with something closer to NPC scheduling: pick one random nearby
  // tile as a "station", walk there one tile at a time (never starting
  // the next hop until the previous one has visually finished), rest
  // there for a random duration, then pick a new station and repeat.
  // Bounded to a radius around the animal's own spawn tile (its "pen",
  // even though there's no literal fence data) rather than its current
  // position, so repeated station-hops can't slowly drift it across the
  // whole farm.
  const FARM_ANIMAL_WANDER_CONFIG = window.SCRATCHBONES_CONFIG?.game?.livestock?.wander || {}; // Used by target selection and station-rest timing below.
  const FARM_ANIMAL_WANDER_RADIUS_TILES = Math.max(1, Number(FARM_ANIMAL_WANDER_CONFIG.radiusTiles) || 6);
  const FARM_ANIMAL_WANDER_MIN_TRAVEL_TILES = Math.min(FARM_ANIMAL_WANDER_RADIUS_TILES, Math.max(1, Number(FARM_ANIMAL_WANDER_CONFIG.minTravelTiles) || 3));
  const FARM_ANIMAL_WANDER_WAIT_MIN_SEC = Math.max(0, Number(FARM_ANIMAL_WANDER_CONFIG.waitMinSeconds) || 10);
  const FARM_ANIMAL_WANDER_WAIT_MAX_SEC = Math.max(FARM_ANIMAL_WANDER_WAIT_MIN_SEC, Number(FARM_ANIMAL_WANDER_CONFIG.waitMaxSeconds) || 15);
  const FARM_ANIMAL_MOVE_TILES_PER_SEC = Math.max(0.2, Number(FARM_ANIMAL_WANDER_CONFIG.moveTilesPerSecond) || 1.6);
  // A hop is "done enough" to chain the next one once the rendered animal is
  // this close to its current tile center. Must exceed one AI tick of travel
  // (5 Hz, see performance-loop-optimizations.js) so the next hop is always
  // chosen before the animal reaches the center and stops. Waiting for a full
  // stop (the old 0.04 check against an exponential ease) made every tile its
  // own start-decelerate-stop, so a multi-tile trip read as single-tile hops.
  const FARM_ANIMAL_HOP_CHAIN_TILES = Math.max(0.45, FARM_ANIMAL_MOVE_TILES_PER_SEC * 0.25);

  function _farmAnimalNearTargetTile(animal, epsilon) {
    return Math.abs(animal.wx - (animal.targetCol + 0.5)) < epsilon
      && Math.abs(animal.wz - (animal.targetRow + 0.5)) < epsilon;
  }

  // Constant-speed walk toward the current target tile center (replaces the
  // per-frame `wx += (tx - wx) * dt * 4` ease-out, which decelerated to a near
  // stop at every tile). Vertical placement keeps its easing.
  function _farmAnimalMoveTowardTarget(animal, dt) {
    const dx = animal.targetCol + 0.5 - animal.wx;
    const dz = animal.targetRow + 0.5 - animal.wz;
    const dist = Math.hypot(dx, dz);
    const step = FARM_ANIMAL_MOVE_TILES_PER_SEC * Math.max(0, dt);
    if (dist <= step || dist < 1e-6) {
      animal.wx = animal.targetCol + 0.5;
      animal.wz = animal.targetRow + 0.5;
    } else {
      animal.wx += dx / dist * step;
      animal.wz += dz / dist * step;
    }
  }

  const LIVESTOCK_LOOK_RANGE_TILES = 3.75;
  // Livestock use the same face-height contract as wild companions, but this
  // module owns a separate tile-space update loop (farm animals are not in
  // hostileObjects).  The game supplies the player's smoothed portrait face
  // point in farm-world units so these animals never aim at the feet/body
  // center by accident.
  function _farmAnimalHeadWorldY(animal) {
    // See docs/js/creature-head-cache.js — same formula, now shared and
    // cached per-frame rather than a hand copy local to this module.
    return window.CreatureHeadCache?.getHeadWorld(animal, 'animal')?.worldY ?? (Number(animal.wy) || 0);
  }

  function _farmAnimalFaceLook(animal, dt) {
    animal._facingPlayer = false; // Set true below only while actually turned toward the player; wander/hop movement pauses on it.
    const target = deps.getPlayerFaceTarget?.();
    if (!target) return null;
    const targetZ = Number.isFinite(Number(target.z)) ? Number(target.z) : Number(target.y);
    const dx = Number(target.x) - Number(animal.wx);
    const dz = targetZ - Number(animal.wz);
    const distance = Math.hypot(dx, dz);
    // "Stare back if you focus on their head" — the player's own aim/cursor
    // ray (the same one "Show Interaction Raycast" already visualizes)
    // landing on this animal's actual head point overrides the normal
    // proximity gate below, same as it does for ground companions
    // (game.js's _isPlayerFocusedOnHead).
    const headWorld = { x: Number(animal.wx) || 0, y: _farmAnimalHeadWorldY(animal), z: Number(animal.wz) || 0 };
    const focused = !!deps.isPlayerFocusedOnHead?.(headWorld);
    if (!focused && (!Number.isFinite(distance) || distance > LIVESTOCK_LOOK_RANGE_TILES)) return null;
    animal._facingPlayer = true;

    const targetWorldY = Number(target.worldY);
    if (typeof animal.avatarRef?.updateHeadRotation === 'function' && Number.isFinite(targetWorldY)) {
      const horizontal = Math.max(0.15, distance);
      // Negated — this rig's own convention is negative degrees = up,
      // positive = down (confirmed via the vocalization head-nod, see
      // png-plane-avatar.js's applyDegrees), the opposite of what a plain
      // atan2 of the vertical delta gives.
      const pitchDeg = -Math.atan2(targetWorldY - _farmAnimalHeadWorldY(animal), horizontal) * 180 / Math.PI;
      animal.avatarRef.updateHeadRotation(pitchDeg, dt);
      // Feeds the "Show Interaction Raycast" debug overlay (docs/js/debug-hitboxes.js) —
      // already in Three.js world (tile) units, unlike game.js's own
      // _setLookAtDebug which converts from raw pixels.
      animal._lookAtDebug = {
        head: headWorld,
        target: { x: Number(target.x), y: targetWorldY, z: targetZ },
      };
    }
    return -Math.atan2(dz, dx) + Math.PI / 2;
  }

  function _restoreFarmAnimalHead(animal, dt) {
    window.PerpRotation?.clearHeadtrackHint(animal.perpState);
    const restDeg = Number(animal.avatarRef?.headRig?.rig?.restDeg);
    animal._lookAtDebug = null;
    if (typeof animal.avatarRef?.updateHeadRotation === 'function') {
      animal.avatarRef.updateHeadRotation(Number.isFinite(restDeg) ? restDeg : 0, dt);
    }
  }

  function _farmAnimalLookTarget(animal, dt, idle) {
    const faceTargetRot = _farmAnimalFaceLook(animal, dt);
    if (faceTargetRot !== null) {
      window.PerpRotation?.setHeadtrackHint(animal.perpState, faceTargetRot); // Farm livestock shares NPC gaze priority when watching the player.
      return faceTargetRot;
    }
    _restoreFarmAnimalHead(animal, dt);
    return idle ? deps.nearestAngleAmong(animal.groupRot, deps.cameraRelativePerps()) : animal.targetRot;
  }

  function _reportFarmAnimalMovementHint(animal) {
    const dx = animal.wx - (animal.perpState.previousFarmX ?? animal.wx); // Actual tile-space displacement feeds movement priority without treating idle hops as travel.
    const dz = animal.wz - (animal.perpState.previousFarmZ ?? animal.wz); // Paired with dx for the world-bearing convention used by PerpRotation.
    animal.perpState.previousFarmX = animal.wx;
    animal.perpState.previousFarmZ = animal.wz;
    window.PerpRotation?.setMovementHint(animal.perpState, Math.hypot(dx, dz) > 1e-6 ? Math.atan2(dx, dz) : null);
  }

  function _updateFarmAnimalFacing(animal, dt, idle) {
    if (animal._harvestFrozen) {
      animal._lookAtDebug = null;
      return;
    }
    _reportFarmAnimalMovementHint(animal);
    const lookTarget = _farmAnimalLookTarget(animal, dt, idle);
    const { effectiveTarget, snapTo } = deps.perpClamp(animal.perpState, lookTarget, deps.cameraRelativeCreaturePerps(), deps.CREATURE_PERP_DEAD_RAD);
    if (snapTo !== null) animal.groupRot = effectiveTarget;
    else animal.groupRot += deps.angleDiff(effectiveTarget, animal.groupRot) * 0.18;
    animal.avatarRef.group.rotation.y = animal.groupRot;
  }

  function _farmAnimalPickWanderTarget(animal) {
    for (let attempt = 0; attempt < 16; attempt++) {
      const dc = Math.round((deps.rnd() * 2 - 1) * FARM_ANIMAL_WANDER_RADIUS_TILES);
      const dr = Math.round((deps.rnd() * 2 - 1) * FARM_ANIMAL_WANDER_RADIUS_TILES);
      if (!dc && !dr) continue;
      const nc = animal.homeCol + dc, nr = animal.homeRow + dr;
      if (!deps.getGrid()[nr]?.[nc]) continue;
      const travelTiles = Math.hypot(nc - animal.col, nr - animal.row); // Used to reject tiny one-tile shuffles that made livestock look indecisive.
      if (travelTiles < FARM_ANIMAL_WANDER_MIN_TRAVEL_TILES) continue;
      if (!canSpawnAt(nc, nr) || _tileTouchesAnyBarn(nc, nr)) continue;
      animal.wanderTargetCol = nc;
      animal.wanderTargetRow = nr;
      animal.wanderPhase = 'travel';
      return;
    }
    // Pen's momentarily crowded/blocked in every sampled spot — try
    // again shortly instead of re-rolling every single tick.
    animal.wanderPhase = 'retry';
    animal.wanderWaitT = 0.5 + deps.rnd() * 0.5;
  }

  // Followers use existing tile reservations and farm pathfinding; one refresh
  // per 0.75 s keeps save-backed breeding pairs out of the per-frame loop.
  const BREEDING_MATE_GAP_TILES = 1.75; // Minimum rendered separation used by follower movement below.
  const BREEDING_MATE_CACHE_MS = 750; // Limits pair/animal lookup work during AI ticks.
  const BREEDING_MATE_PATH_RETRY_MS = 1200; // Prevents pathfinding every AI tick when a pen is blocked.
  let breedingFollowerById = new Map(); // Live world-only parentB -> parentA map used by the daytime wander override.
  let breedingWorldParentIds = new Set(); // Shared timed cache for held Fertility contextual prompts, including mixed Stable/world pairs.
  let breedingFollowerRefreshAt = 0; // Next allowed breeding-map rebuild in milliseconds.

  function invalidateBreedingFollowCache() {
    breedingFollowerRefreshAt = 0; // Newly paired, sold, or respawned livestock is discovered on its next AI tick.
    breedingFollowerById.clear();
    breedingWorldParentIds.clear();
  }

  function breedingFollowerMap() {
    const now = performance.now(); // Stable real-time cache clock; breeding progress itself remains game-hour based.
    if (now < breedingFollowerRefreshAt) return breedingFollowerById;
    breedingFollowerRefreshAt = now + BREEDING_MATE_CACHE_MS;
    const liveById = new Map(); // Indexed once per refresh, instead of scanning live animals per follower.
    for (const animal of deps.animalObjects) if (animal?.livestockId) liveById.set(animal.livestockId, animal);
    const followers = new Map(); // Only live farm/world parents can pair-follow; personal Stable companions never do.
    const worldParentIds = new Set(); // Allows prompt filtering without loading breeding pairs on every render frame.
    for (const pair of deps._loadWorldBreedingPairs?.() || []) {
      if (pair?.parentA?.source === 'world') worldParentIds.add(pair.parentA.id);
      if (pair?.parentB?.source === 'world') worldParentIds.add(pair.parentB.id);
      if (pair?.parentA?.source !== 'world' || pair?.parentB?.source !== 'world') continue;
      const leader = liveById.get(pair.parentA.id), follower = liveById.get(pair.parentB.id);
      if (!leader || !follower || leader === follower || followers.has(follower.livestockId)) continue;
      followers.set(follower.livestockId, leader);
    }
    breedingFollowerById = followers;
    breedingWorldParentIds = worldParentIds;
    return followers;
  }

  function isActiveWorldBreedingParent(livestockId) {
    breedingFollowerMap(); // Shares the 750 ms save parse/map refresh already used by daytime partner following.
    return breedingWorldParentIds.has(livestockId);
  }

  function _farmAnimalFollowMateTick(animal, onStep) {
    const mate = breedingFollowerMap().get(animal.livestockId); // Parent A leads; parent B follows only while both are visible on the farm.
    if (!mate) {
      if (animal._breedingMateId) {
        animal._breedingMateId = null;
        animal._mateFollowPath = null;
        animal._wanderPath = null; // A stale station detour must not resume when the breeding pair expires.
        animal.wanderTargetCol = null; animal.wanderTargetRow = null;
        animal.wanderWaitT = 0; animal.wanderPhase = 'pick';
      }
      return false;
    }
    if (animal._breedingMateId !== mate.livestockId) {
      animal._breedingMateId = mate.livestockId;
      animal._mateFollowPath = null;
      animal._wanderPath = null; // Discard a pre-pair station detour before allowing the mate to lead.
      animal.wanderTargetCol = null; animal.wanderTargetRow = null;
      animal.wanderWaitT = 0; animal.wanderPhase = 'following';
      animal._mateFollowRetryAt = 0;
    }
    if (mate._barnHome || mate._vatWorkPose || mate._harvestFrozen || mate._dialogueFrozen || !mate.avatarRef?.group?.visible) {
      animal._mateFollowPath = null; // The mate is temporarily busy/hidden: stay nearby, do not revert to random wandering.
      return true;
    }
    if (animal._facingPlayer) return true; // Retain existing focused-head pause instead of overriding it.
    const mateHopBlocked = (col, row) => _tileTouchesAnyBarn(col, row) // Existing barn personal-space rule.
      || (col !== animal.col && row !== animal.row
        && (!canSpawnAt(col, animal.row) || !canSpawnAt(animal.col, row)
          || _tileTouchesAnyBarn(col, animal.row) || _tileTouchesAnyBarn(animal.col, row))); // Prevent diagonal corner clipping, as the shared A* planner already does.
    const takePlannedHop = hop => _farmAnimalStepToward(animal, hop.col, hop.row, onStep,
      (col, row) => col !== hop.col || row !== hop.row || mateHopBlocked(col, row), false); // Never silently substitute an axis hop for a blocked diagonal A* waypoint.
    if (Math.hypot(animal.wx - mate.wx, animal.wz - mate.wz) <= BREEDING_MATE_GAP_TILES) {
      animal._mateFollowPath = null; // Close enough: wait beside the moving mate instead of entering their occupied tile.
      return true;
    }
    if (!_farmAnimalNearTargetTile(animal, FARM_ANIMAL_HOP_CHAIN_TILES)) return true;
    const leaderTile = mate.col + ',' + mate.row; // Detours must be replanned if the leader moves.
    if (animal._mateFollowLeaderTile !== leaderTile) animal._mateFollowPath = null;
    animal._mateFollowLeaderTile = leaderTile;
    if (animal._mateFollowPath?.length) {
      const hop = animal._mateFollowPath[0];
      if (takePlannedHop(hop)) {
        animal._mateFollowPath.shift();
        return true;
      }
      animal._mateFollowPath = null;
    }
    if (_farmAnimalStepToward(animal, mate.col, mate.row, onStep, mateHopBlocked, false)) return true;
    const now = performance.now(); // Blocked paths are retried at most once per throttle interval.
    if (now < (animal._mateFollowRetryAt || 0)) return true;
    animal._mateFollowRetryAt = now + BREEDING_MATE_PATH_RETRY_MS;
    const isWalkable = (col, row) => canSpawnAt(col, row) && !_tileTouchesAnyBarn(col, row); // Reuses ordinary farm tile legality.
    const candidates = []; // Open neighboring tiles keep the destination beside, not inside, the leader.
    for (let dc = -1; dc <= 1; dc++) for (let dr = -1; dr <= 1; dr++) {
      if (!dc && !dr) continue;
      const col = mate.col + dc, row = mate.row + dr;
      if (isWalkable(col, row)) {
        candidates.push({ col, row, distance: Math.hypot(col - animal.col, row - animal.row) });
      }
    }
    candidates.sort((a, b) => a.distance - b.distance);
    for (const candidate of candidates) { // Try all nearby sides of the mate; the three closest Euclidean tiles may all be unreachable behind a barn.
      const path = window.TilePathfinding?.findPath?.(animal.col, animal.row, candidate.col, candidate.row, isWalkable, {
        bounds: window.TilePathfinding.boxAround(animal.col, animal.row, candidate.col, candidate.row, 5),
        maxNodes: 200, // A bounded local search keeps even blocked pens safe on lower-end phones.
      });
      if (!path?.length) continue;
      if (takePlannedHop(path[0])) {
        path.shift();
        animal._mateFollowPath = path;
        break;
      }
    }
    return true; // Paired animals never drift away to an independent random station while the mate is outdoors.
  }

  function _farmAnimalWanderTick(animal, dt, onStep) {
    if (_farmAnimalFollowMateTick(animal, onStep)) return;
    if (animal._facingPlayer) return; // Stopped to look at the player: no new hops and the rest timer holds until they look away.
    if (animal.wanderWaitT > 0) {
      animal.wanderPhase = 'rest';
      animal.wanderWaitT = Math.max(0, animal.wanderWaitT - dt);
      return;
    }
    if (animal.wanderTargetCol == null) { _farmAnimalPickWanderTarget(animal); return; }
    if (animal.col === animal.wanderTargetCol && animal.row === animal.wanderTargetRow) {
      // Logical tile occupancy changes at the start of the final hop. Do not
      // start consuming the 10–15 second rest until the rendered animal has
      // actually reached that tile too.
      const visiblyArrived = Math.abs(animal.wx - (animal.wanderTargetCol + 0.5)) < 0.04
        && Math.abs(animal.wz - (animal.wanderTargetRow + 0.5)) < 0.04;
      if (!visiblyArrived) return;
      animal.wanderTargetCol = null;
      animal.wanderTargetRow = null;
      animal._wanderPath = null;
      animal.wanderWaitT = FARM_ANIMAL_WANDER_WAIT_MIN_SEC
        + deps.rnd() * (FARM_ANIMAL_WANDER_WAIT_MAX_SEC - FARM_ANIMAL_WANDER_WAIT_MIN_SEC);
      animal.wanderPhase = 'rest';
      return;
    }
    // Chain the next hop once the current one is nearly finished (see
    // FARM_ANIMAL_HOP_CHAIN_TILES) — early enough that the walk never stops
    // mid-trip, late enough that a new decision can't yank the animal
    // backwards across the tile it's still entering.
    if (!_farmAnimalNearTargetTile(animal, FARM_ANIMAL_HOP_CHAIN_TILES)) return;
    // Once a detour path exists, follow it to the end. Retrying the greedy
    // hop first (as this used to) undid every detour step: the greedy hop
    // stepped straight back toward the station, dropped the path, the next
    // tick re-pathed forward again, and the animal ping-ponged between the
    // same two tiles forever whenever anything sat between it and its
    // station — the "only ever moves one tile" livestock bug.
    if (animal._wanderPath && animal._wanderPath.length) {
      const hop = animal._wanderPath[0];
      if (_farmAnimalStepToward(animal, hop.col, hop.row, onStep, _tileTouchesAnyBarn, false)) {
        animal._wanderPath.shift();
        return;
      }
      animal._wanderPath = null; // Detour itself got blocked (e.g. another animal) — re-plan below.
    } else if (_farmAnimalStepToward(animal, animal.wanderTargetCol, animal.wanderTargetRow, onStep, _tileTouchesAnyBarn, false)) {
      return;
    }
    // The direct/greedy hop is fully blocked (e.g. a barn now sits between
    // here and the station) — try a real grid path around it before giving
    // up on this station outright. Cheap: only runs once movement actually
    // stalls, and is bounded to a small local box since farm wander targets
    // are always nearby (see FARM_ANIMAL_WANDER_RADIUS_TILES).
    const isWalkable = (c, r) => canSpawnAt(c, r) && !_tileTouchesAnyBarn(c, r);
    const path = window.TilePathfinding?.findPath(animal.col, animal.row, animal.wanderTargetCol, animal.wanderTargetRow, isWalkable, {
      bounds: window.TilePathfinding.boxAround(animal.col, animal.row, animal.wanderTargetCol, animal.wanderTargetRow, 5),
    });
    if (path && path.length && _farmAnimalStepToward(animal, path[0].col, path[0].row, onStep, _tileTouchesAnyBarn, false)) {
      path.shift();
      animal._wanderPath = path;
      return;
    }
    // Still nothing — give up on this station and rest briefly before
    // trying a new one, rather than spinning in place.
    animal._wanderPath = null;
    animal.wanderTargetCol = null;
    animal.wanderTargetRow = null;
    animal.wanderPhase = 'retry';
    animal.wanderWaitT = 0.5 + deps.rnd() * 0.5;
  }

  function _farmAnimalWakeUp(animal) {
    const rec = deps.loadWorldLivestock().find(l => l.id === animal.livestockId);
    const farmBuildings = deps.getFarmBuildings();
    const barn = rec?.barnId ? farmBuildings.find(b => b.id === rec.barnId && b.kind === 'barn') : null;
    const spot = (barn && deps.findOpenTileNearBarn(barn)) || (canSpawnAt(animal.col, animal.row) ? { col: animal.col, row: animal.row } : null);
    if (!spot) return; // no room to emerge yet — stay home another tick
    animal.col = spot.col; animal.row = spot.row; animal.targetCol = spot.col; animal.targetRow = spot.row;
    animal.wx = spot.col + 0.5; animal.wz = spot.row + 0.5;
    // Re-centers the station-wander pen on wherever it actually emerges
    // beside its barn each morning, not its original (possibly far-off)
    // spawn tile, and drops any stale station target/rest timer left
    // over from before it went inside for the night.
    animal.homeCol = spot.col; animal.homeRow = spot.row;
    animal.wanderTargetCol = null; animal.wanderTargetRow = null; animal.wanderWaitT = 0; animal.wanderPhase = 'pick';
    deps.worldObjects.set(spot.col + ',' + spot.row, animal);
    animal.avatarRef.group.visible = true;
    animal._barnHome = false;
  }

  function additionalResourceDefs(kind) {
    const defs = window.SCRATCHBONES_CONFIG?.game?.livestock?.additionalResources?.[kind]; // Authored independent resource definitions, currently Nazgraku milk alongside eggs.
    return Array.isArray(defs) ? defs : [];
  }

  function _farmAnimalGetButtons(animal, label, icon) {
    if (animal._vatWorkPose) return []; // Used to prevent interacting with an animal while its rendered body is working at a vat.
    const rec = deps.loadWorldLivestock().find(l => l.id === animal.livestockId);
    const resDef = rec ? deps.LIVESTOCK_RESOURCE_DEFS[rec.kind] : null;
    const buttons = [];
    const mayCollect = !window.CoopFarmAnimals?.isGuest() || deps.hasFarmPermission?.('livestock') === true; // A co-op visitor may talk and pet.
    let resourceReady = !!(rec?.resourceReady && resDef && mayCollect); // Includes any independently ready dairy product for the Talk action priority.

    // A ready product is Interact A and Talk is Interact B.
    // When the product is collected, Talk takes Interact A.
    if (resourceReady) {
      const itemLabel = deps.ITEM_DEFS[resDef.itemKey]?.label || resDef.itemKey;
      const verb = resDef.verb || deps.LIVESTOCK_RESOURCE_VERB[rec.kind] || 'Collect';
      buttons.push({ icon: deps.ITEM_DEFS[resDef.itemKey]?.icon || icon, label: `${verb} ${itemLabel}`, action: 'obj_collect_' + animal.id, style: 'primary', allowed: true });
    }
    if (rec && mayCollect) for (const extraDef of additionalResourceDefs(rec.kind)) {
      if (!rec.additionalResources?.[extraDef.itemKey]?.ready) continue;
      const itemLabel = deps.ITEM_DEFS[extraDef.itemKey]?.label || extraDef.itemKey;
      buttons.push({ icon: deps.ITEM_DEFS[extraDef.itemKey]?.icon || icon, label: `${extraDef.verb || 'Collect'} ${itemLabel}`,
        action: 'obj_collect_' + animal.id + ':' + extraDef.itemKey, style: resourceReady ? 'secondary' : 'primary', allowed: true });
      resourceReady = true;
    }
    const talkName = rec?.name || label;
    buttons.push({ icon: '💬', label: `Talk to ${talkName}`, action: 'obj_talk_' + animal.id, style: resourceReady ? 'secondary' : 'primary', allowed: true });
    buttons.push({ icon: '🤚', label: `Pet ${talkName}`, action: 'obj_pet_' + animal.id, style: 'secondary', allowed: true });

    const heldKey = deps.getHeldItemKey?.(); // Actual held Pack or wheel item; re-read at administration time.
    const heldPayload = heldKey && (window.AlchemySystem?.POTION_ITEMS?.[heldKey] || window.AlchemySystem?.parseBrewedItemKey?.(heldKey)); // Stored recipe/tier payload.
    const heldRecipe = heldPayload?.recipeId && window.AlchemySystem?.RECIPE_DEFS?.[heldPayload.recipeId]; // Explicit use-mode definition.
    if (rec && heldRecipe?.useMode === 'livestock' && (deps.inventory[heldKey] || 0) > 0) {
      const canFertilize = heldRecipe.application !== 'reduceBreedingDays' || isActiveWorldBreedingParent(animal.livestockId); // Only active breeding parents expose Fertility; the 750 ms lookup cache avoids per-frame save parsing.
      if (canFertilize && deps.hasFarmPermission?.('livestock') !== false) {
        buttons.unshift({ icon: heldRecipe.icon, label: `Administer ${heldRecipe.label}`, action: `obj_alchemy_${animal.id}`, worldInteraction: true, style: 'primary', allowed: true }); // Holding a livestock potion prioritizes Interact A; other animal actions remain in the world overflow.
      }
    }
    return buttons;
  }

  function _farmAnimalOnAction(animal, action, fallbackMessage) {
    if (action === 'obj_talk_' + animal.id) {
      const rec = deps.loadWorldLivestock().find(l => l.id === animal.livestockId);
      if (!rec) return { ok: false, message: 'Livestock not found.' };
      const lines = window.AnimalVocalizations?.dialogueLinesFor?.(animal) || [];
      const line = lines.length ? lines[Math.floor(deps.rnd() * lines.length)] : '...';
      const opened = deps.openLivestockDialogue?.(animal, rec, [line]); // Only a successfully started livestock conversation triggers curiosity.
      if (opened) window.HobunjiEmojiReactions?.trigger?.(animal.avatarRef?.group, 'curious', { avatarRef: animal.avatarRef, height: animal.modelHeight, width: animal.modelWidth, creatureKind: animal.animalKey });
      return { ok: true }; // Preserve the preexisting contextual action result contract.
    }
    if (action === 'obj_alchemy_' + animal.id) return administerBreedingPotion(animal.livestockId, deps.getHeldItemKey?.());
    if (action === 'obj_pet_' + animal.id) {
      const rec = petAnimal(animal.livestockId);
      window.HobunjiActivityEvents?.emit('animal_petted', { farm: true, kind: rec?.kind || null, livestockId: animal.livestockId });
      window.HobunjiEmojiReactions?.trigger?.(animal.avatarRef?.group, 'love', { avatarRef: animal.avatarRef, height: animal.modelHeight, width: animal.modelWidth, creatureKind: animal.animalKey }); // Petting animates the animal rather than an unrelated HUD icon.
      return { ok: true, message: `🤚 You give ${rec?.name || 'them'} a good scratch. They lean right into it.` };
    }
    if (action === 'obj_collect_' + animal.id) {
      const rec = deps.loadWorldLivestock().find(l => l.id === animal.livestockId);
      const resDef = rec ? deps.LIVESTOCK_RESOURCE_DEFS[rec.kind] : null;
      if (resDef?.interactive) { beginHarvestInteraction(animal); return { ok: true }; }
      return collectResource(animal.livestockId);
    }
    const collectPrefix = 'obj_collect_' + animal.id + ':'; // Distinguishes a secondary product without changing old action identifiers.
    if (typeof action === 'string' && action.startsWith(collectPrefix)) { // Ignore malformed/controller-canceled inputs safely.
      const rec = deps.loadWorldLivestock().find(l => l.id === animal.livestockId);
      const itemKey = action.slice(collectPrefix.length); // Only exact authored secondary resource keys may be harvested.
      const extraDef = additionalResourceDefs(rec?.kind).find(def => def.itemKey === itemKey);
      if (!extraDef) return { ok: false, message: 'Unknown livestock resource.' };
      if (extraDef.interactive) { beginHarvestInteraction(animal, itemKey); return { ok: true }; }
      return collectResource(animal.livestockId, itemKey);
    }
    return { ok: false, message: fallbackMessage };
  }

  function petAnimal(livestockId) { // Only the record; returns it.
    const list = deps.loadWorldLivestock();
    const rec = list.find(l => l.id === livestockId);
    if (rec && Number.isFinite(deps.calendar?.day)) {
      if (coopGuest()) { if (rec.lastPettedDay !== deps.calendar.day) coopGuest().pet(livestockId); return rec; }
      rec.lastPettedDay = deps.calendar.day; // Read by livestockStatus (Perception Mode's "Petted today").
      deps.saveWorldLivestock(list);
    }
    return rec;
  }
  function renameLivestock(livestockId, name) {
    if (!deps.hasFarmPermission('livestock')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can manage livestock." };
    const trimmed = String(name || '').trim().slice(0, 30);
    const list = deps.loadWorldLivestock(), rec = list.find(l => l.id === livestockId);
    if (!trimmed || !rec) return { ok: false, message: trimmed ? 'Livestock not found.' : 'Enter a name.' };
    if (coopGuest()) return coopGuest().rename(livestockId, trimmed);
    rec.name = trimmed;
    deps.saveWorldLivestock(list);
    return { ok: true, message: `Renamed to ${trimmed}.` };
  }
  function spendPotion(itemKey) {
    deps.inventory[itemKey]--;
    deps.clampInventoryStack(itemKey);
  }

  function administerBreedingPotion(livestockId, itemKey, given = false) { // given: a co-op guest already paid for it.
    const payload = window.AlchemySystem?.POTION_ITEMS?.[itemKey] || window.AlchemySystem?.parseBrewedItemKey?.(itemKey); // Permanent brewed potency payload.
    const definition = payload?.recipeId && window.AlchemySystem?.RECIPE_DEFS?.[payload.recipeId]; // Authoritative administration mode.
    if (definition?.useMode !== 'livestock') return { ok: false, message: 'That item cannot be administered to livestock.' };
    if (deps.hasFarmPermission?.('livestock') === false) return { ok: false, message: 'You cannot manage breeding livestock on this farm.' };
    if (definition.application === 'reduceBreedingDays') {
      const ref = { source: 'world', id: livestockId }; // Farm-world parent reference used by existing breeding-pair identity checks.
      const pair = deps._loadWorldBreedingPairs().find(entry => refsEqual(entry.parentA, ref) || refsEqual(entry.parentB, ref));
      if (!pair) return { ok: false, message: 'That animal is not in an active breeding pair.' };
      return administerFertilityPotion(pair.id, itemKey, given);
    }
    if (definition.application !== 'nextOffspringSize' || !Number.isFinite(definition.sizeShift)) return { ok: false, message: 'That item cannot be administered to livestock.' };
    if (!given && (deps.inventory[itemKey] || 0) < 1) return { ok: false, message: 'That potion is no longer in your bag.' };
    const list = deps.loadWorldLivestock();
    const rec = list.find(entry => entry.id === livestockId);
    if (!rec) return { ok: false, message: 'Livestock not found.' };
    if (coopGuest()) return coopGuest().potion('potion', livestockId, itemKey);
    rec.pendingOffspringSizeShift = Math.sign(definition.sizeShift); // Exactly one pending next-offspring class shift.
    if (!given) spendPotion(itemKey);
    deps.saveWorldLivestock(list);
    if (!given) deps.saveMemberWorldData?.();
    deps.refreshItemScroll?.();
    window.InventoryHeldOverride?.clearExhaustedBagHold?.(itemKey); // Release a spent Pack Hold immediately; do not disturb a remaining stack or ordinary wheel selection.
    deps.refreshActionBar?.();
    return { ok: true, message: `${definition.icon} ${definition.label} will affect ${rec.name || 'this animal'}'s next offspring.` };
  }

  function administerFertilityPotion(pairId, itemKey, given = false) {
    const payload = window.AlchemySystem?.POTION_ITEMS?.[itemKey] || window.AlchemySystem?.parseBrewedItemKey?.(itemKey); // Stored recipe identity, not the bottle's display label.
    const definition = payload?.recipeId && window.AlchemySystem?.RECIPE_DEFS?.[payload.recipeId]; // Authored one-day effect shared by Farm UI and animal interaction.
    if (definition?.useMode !== 'livestock' || definition.application !== 'reduceBreedingDays' || !(definition.daysReduced > 0)) return { ok: false, message: 'Select a Potion of Fertility.' };
    if (deps.hasFarmPermission?.('livestock') === false) return { ok: false, message: 'You cannot manage breeding livestock on this farm.' };
    if (!given && (deps.inventory[itemKey] || 0) < 1) return { ok: false, message: 'That potion is no longer in your bag.' };
    const pairs = deps._loadWorldBreedingPairs();
    const pair = pairs.find(entry => entry.id === pairId);
    if (!pair) return { ok: false, message: 'That breeding pair is no longer active.' };
    if (coopGuest()) return coopGuest().potion('fertility', pairId, itemKey); // The host knows both parents.
    const livestock = deps.loadWorldLivestock();
    const stableCache = new Map(); // Resolves mixed and Stable parents under the same ownership rules as hourly gestation.
    const resolveParent = window.FarmAnimals?.resolveBreedingParent || resolveBreedingParent; // Use the Nursery's installed adulthood guard, not the unwrapped private resolver.
    const parentA = resolveParent(pair.parentA, livestock, stableCache);
    const parentB = resolveParent(pair.parentB, livestock, stableCache);
    if (!parentA || !parentB) return { ok: false, message: 'A parent in that breeding pair is unavailable or too young.' };
    const progress = normalizeBreedingProgress(pair); // Migrates older readyDay/startDay pairs without discarding their elapsed time.
    if (progress >= 1) return { ok: false, message: 'That pair is already ready to give birth.' };
    const avgHeart = (parentHeartLevel(parentA) + parentHeartLevel(parentB)) / 2;
    const dayProgress = (definition.daysReduced / LIVESTOCK_GESTATION_DAYS) * breedingSpeedMultiplier(avgHeart); // Equivalent to one full day of current heart-adjusted hourly ticks.
    pair.progress = Math.min(1, progress + dayProgress);
    deps._saveWorldBreedingPairs(pairs);
    if (!given) { spendPotion(itemKey); deps.saveMemberWorldData?.(); }
    deps.refreshItemScroll?.();
    if (pair.progress >= 1) window.FarmAnimals.tickBreedingProgress(0); // Immediate birth goes through Nursery's existing wrapper and baby registration.
    window.InventoryHeldOverride?.clearExhaustedBagHold?.(itemKey); // Farm tab and world administration share last-bottle cleanup.
    deps.refreshActionBar?.();
    return { ok: true, message: pair.progress >= 1 ? '🥚 The breeding pair is ready!' : '🥚 Breeding time shortened by one in-game day.' };
  }

  function makeUumkaoiiAnimal(col, row, livestockId, genotype) {
    const ANIMAL_W = 1.275 * (600 / 1375) / (451 / 641); // Use the real 641x451 source aspect, keeping the legacy animal height/ground-anchor calibration.
    const ANIMAL_H = ANIMAL_W * (deps.CREATURE_DB.uumkaoii?.spriteAspect || (451 / 641)); // Match the new authored locomotion sheets instead of the retired single sprite.
    const sizeScale = window.CreatureGenetics.creatureSizeScale('uumkaoii', genotype); // Uses the Animation Author's class-specific proportions.
    const authoredGroundOffset = window.CreatureGenetics.creatureGroundOffset('uumkaoii', genotype); // Optional absolute floor-to-origin lift measured in Rigging.
    const halfH = ANIMAL_H * sizeScale.y / 2; // Existing automatic baseline and physical half-height.
    const groundLift = Number.isFinite(authoredGroundOffset) ? authoredGroundOffset : halfH; // Manual values replace automatic half-height placement instead of stacking with it.

    const spriteUrl = "assets/creaturesprites/uumkao'ii_idle.png";
    const avatarRef = window.PNGPlaneAvatar.buildAnimalPlaneAvatarModel(THREE, spriteUrl, {
      modelWidth: ANIMAL_W, modelHeight: ANIMAL_H,
      name: 'uumkaoii_' + col + '_' + row,
      creatureId: 'uumkaoii',
      headRig: window.CreatureGeneticsRender?.headRigForKind?.('uumkaoii') || undefined,
    });
    avatarRef.frontPlane = avatarRef.group.children[0] || null;
    avatarRef.backPlane  = avatarRef.group.children[1] || null;
    window.CreatureGenetics.applyCreatureBillboardScale(avatarRef.group, sizeScale); // Rotated animal planes expose their visual width on group Z.

    const grid = deps.getGrid();
    const initSurfY = deps.tileSurfaceY(grid[row][col].type);
    avatarRef.group.position.set(col + 0.5, initSurfY + groundLift, row + 0.5);
    avatarRef.group.rotation.y = Math.PI / 2; // start facing east
    deps._markPngPlane(avatarRef.group);
    deps.scene.add(avatarRef.group);
    // Ground-anchor the visible art on its own real opaque bottom pixel
    // (see makeCreatureEntity/creaturePlaneGroundOffset) instead of the
    // raw sprite rectangle's edge, without moving the prism itself --
    // shoulderGrip/saddle attachment anchors are authored relative to
    // the prism's own frame, so leaving it untouched (only the plane
    // meshes shift within it) keeps them landing on the exact same
    // pixels regardless of this correction.
    deps.resolveCreatureGroundAnchorRatio(spriteUrl, (bottomRatio) => {
      const offsetY = deps.creaturePlaneGroundOffset(ANIMAL_H, bottomRatio);
      if (avatarRef.frontPlane) avatarRef.frontPlane.position.y = offsetY;
      if (avatarRef.backPlane) avatarRef.backPlane.position.y = offsetY;
    });

    // Composites the always-on fur+plates layers onto the plain base —
    // see CreatureGeneticsRender.SPECIES.uumkaoii and makeDefaultGenotype's
    // uumkaoii branch. Mirrors makePatternLivestockAnimal's one-shot
    // idle-only composite below (a farm animal never runs, so there's no
    // per-frame retry loop to wire up the way the wild/companion
    // CREATURE_DB path needs via updateCreatureAnimFrame).
    if (genotype && window.CreatureGeneticsRender) _applyGenotypeCompositeTexture(avatarRef, 'uumkaoii', 'idle', genotype, false);

    const animal = {
      id: 'uumkaoii_' + col + '_' + row + '_' + (performance.now() | 0),
      livestockId: livestockId || ('livestock_' + Math.random().toString(36).slice(2, 10)),
      type: 'animal', animalKey: 'uumkaoii', genotype,
      col, row, targetCol: col, targetRow: row,
      homeCol: col, homeRow: row, // station-wander pen center — see _farmAnimalWanderTick
      wanderTargetCol: null, wanderTargetRow: null, wanderWaitT: 0, wanderPhase: 'pick',
      wx: col + 0.5, wz: row + 0.5, wy: initSurfY + groundLift,
      halfHeight: halfH, groundLift, modelWidth: ANIMAL_W, modelHeight: ANIMAL_H, avatarRef,
      groupRot: Math.PI / 2, targetRot: Math.PI / 2,
      perpState: {},

      getButtons() {
        return _farmAnimalGetButtons(this, "Uumkao’ii", '\u{1F986}');
      },
      onAction(action) {
        return _farmAnimalOnAction(this, action, "The uumkao’ii ignores you.");
      },
      tick(dt) {
        if (herdFollowed || this._vatWorkPose) return;
        if (this._harvestFrozen || this._dialogueFrozen) return;
        if (_farmAnimalBarnTick(this)) return;
        // Drops a persistent dew pile on whichever tile a station-wander
        // hop happens to leave next, once this uumkao'ii's dew cooldown
        // has reset (see window.DewVats.drop) — opportunistic rather than
        // urgent, since the wander cycle already produces hops regularly
        // enough.
        _farmAnimalWanderTick(this, dt || 0, (oldCol, oldRow) => {
          const livestockList = deps.loadWorldLivestock();
          const rec = livestockList.find(l => l.id === this.livestockId);
          if (rec?.dewReady && !window.CoopWorld?.isGuest() && window.DewVats.drop(oldCol, oldRow, rec.dewColor || deps.UUMKAOII_DEFAULT_DEW_COLOR)) {
            rec.dewReady = false;
            rec.dewDaysUntil = deps.UUMKAOII_DEW_COOLDOWN_DAYS;
            rec.dewReadyStaleDays = 0;
            deps.saveWorldLivestock(livestockList);
          }
        });
      },
      update(dt) {
        if (_applyVatWorkPose(this)) return;
        if (this._dialogueFrozen) { _tickFarmAnimalBlink(this, dt); return; }
        const tx = this.targetCol + 0.5, tz = this.targetRow + 0.5;
        const grid = deps.getGrid();
        const tile = grid[this.targetRow]?.[this.targetCol];
        const ty = tile ? deps.tileSurfaceY(tile.type) + (this.groundLift ?? this.halfHeight) : this.wy;
        const sp = Math.min(1, dt * 4);
        if (!this._facingPlayer) _farmAnimalMoveTowardTarget(this, dt); // Holds still mid-hop too while turned toward the player.
        this.wy += (ty - this.wy) * sp;
        this.avatarRef.group.position.set(this.wx, this.wy, this.wz);
        window.CreatureGenetics.applyCreatureBillboardScale(this.avatarRef.group, sizeScale, window.CreatureGenetics.creatureBreathScaleY(this.avatarRef, performance.now()));
        _tickFarmAnimalFrame(this, dt); // Idle/run frame + blink; js header 'Locomotion frames'.

        // Once it's settled at its target tile (not mid-hop), an animal has no
        // specific direction to look — let it rest broadside to the camera.
        const idle = Math.abs(tx - this.wx) < 0.02 && Math.abs(tz - this.wz) < 0.02;
        _updateFarmAnimalFacing(this, dt, idle);
      },
      reset() {
        releaseAnimalVatPose(this); // A sale/despawn cannot leave a manual matrix claim live.
        if (this._voiceActor) window.AnimalVocalizations?.releaseCreature?.(this._voiceActor); // Removes the stable actor from the scheduler's strong tracking set on sale/despawn.
        deps.scene.remove(avatarRef.group);
        avatarRef.dispose();
      },
    };
    return animal;
  }

  // Farm-display width per pattern-layer livestock species — deliberately
  // its own scale from CREATURE_DB's wild-creature modelWidth (a farm
  // pen animal reads better a bit smaller/denser than its full-size wild
  // counterpart), so it can't just read CREATURE_DB[kind].modelWidth
  // directly. A kind missing here falls back to dabinggi-hound's 1.7
  // rather than silently mis-sizing — add an entry for any new
  // pattern-layer species instead of expanding a size ternary.
  const LIVESTOCK_ANIMAL_WIDTH = window.SCRATCHBONES_CONFIG?.game?.livestock?.animalWidths || {};

  // Pattern-layer species (gar-wolf, dabinggi-hound) as placeable farm
  // livestock — same tile-hopping wander/no-combat shape as
  // makeUumkaoiiAnimal, but with its genotype actually rendered via
  // creature-genetics-render.js's recolor+composite pipeline (falls
  // back to the plain uncolored sprite, already loaded synchronously
  // below, until that async compose resolves).
  function makePatternLivestockAnimal(kind, label, icon, col, row, livestockId, genotype) {
    genotype = window.VoorgAssRegistration?.displayGenotypeFor?.(kind, genotype) ?? genotype; // Only legacy Voorg-Ass livestock without saved genes gets a stable coat-colored visual fallback.
    const ANIMAL_W = LIVESTOCK_ANIMAL_WIDTH[kind] || 1.7;
    const ANIMAL_H = ANIMAL_W * (deps.CREATURE_DB[kind]?.spriteAspect || (600 / 1375));
    const sizeScale = window.CreatureGenetics.creatureSizeScale(kind, genotype); // Uses the Animation Author's class-specific proportions.
    const authoredGroundOffset = window.CreatureGenetics.creatureGroundOffset(kind, genotype); // Optional absolute floor-to-origin lift measured in Rigging.
    const halfH = ANIMAL_H * sizeScale.y / 2; // Existing automatic baseline and physical half-height.
    const groundLift = Number.isFinite(authoredGroundOffset) ? authoredGroundOffset : halfH; // Manual values replace automatic half-height placement instead of stacking with it.
    const baseUrl = window.CreatureGeneticsRender?.SPECIES?.[kind]?.base?.idle || `assets/creaturesprites/${kind}_idle.png`;

    const avatarRef = window.PNGPlaneAvatar.buildAnimalPlaneAvatarModel(THREE, baseUrl, {
      modelWidth: ANIMAL_W, modelHeight: ANIMAL_H,
      name: kind.replace(/-/g, '_') + '_' + col + '_' + row,
      creatureId: kind,
      headRig: window.CreatureGeneticsRender?.headRigForKind?.(kind) || undefined,
    });
    avatarRef.frontPlane = avatarRef.group.children[0] || null;
    avatarRef.backPlane  = avatarRef.group.children[1] || null;
    window.CreatureGenetics.applyCreatureBillboardScale(avatarRef.group, sizeScale); // Rotated animal planes expose their visual width on group Z.

    const grid = deps.getGrid();
    const initSurfY = deps.tileSurfaceY(grid[row][col].type);
    avatarRef.group.position.set(col + 0.5, initSurfY + groundLift, row + 0.5);
    avatarRef.group.rotation.y = Math.PI / 2; // start facing east
    deps._markPngPlane(avatarRef.group);
    deps.scene.add(avatarRef.group);
    // Ground-anchor on the sprite's own real opaque bottom pixel (see
    // makeCreatureEntity/creaturePlaneGroundOffset) rather than the raw
    // sprite rectangle's edge, without moving the prism itself -- a
    // genotype recolor (composed further below) only changes color, not
    // the base silhouette, so scanning baseUrl stays correct regardless
    // of genotype, and leaving the prism untouched keeps this species'
    // shoulderGrip/saddle attachment anchors (authored relative to the
    // prism, and shared with the wild/companion creature path for the
    // same kind) landing on the exact same pixels as before.
    deps.resolveCreatureGroundAnchorRatio(baseUrl, (bottomRatio) => {
      const offsetY = deps.creaturePlaneGroundOffset(ANIMAL_H, bottomRatio);
      if (avatarRef.frontPlane) avatarRef.frontPlane.position.y = offsetY;
      if (avatarRef.backPlane) avatarRef.backPlane.position.y = offsetY;
    });

    if (genotype && window.CreatureGeneticsRender) _applyGenotypeCompositeTexture(avatarRef, kind, 'idle', genotype, false);

    const animal = {
      id: kind + '_' + col + '_' + row + '_' + (performance.now() | 0),
      livestockId: livestockId || ('livestock_' + Math.random().toString(36).slice(2, 10)),
      type: 'animal', animalKey: kind, genotype,
      col, row, targetCol: col, targetRow: row,
      homeCol: col, homeRow: row, // station-wander pen center — see _farmAnimalWanderTick
      wanderTargetCol: null, wanderTargetRow: null, wanderWaitT: 0, wanderPhase: 'pick',
      wx: col + 0.5, wz: row + 0.5, wy: initSurfY + groundLift,
      halfHeight: halfH, groundLift, modelWidth: ANIMAL_W, modelHeight: ANIMAL_H, avatarRef,
      groupRot: Math.PI / 2, targetRot: Math.PI / 2,
      perpState: {},

      getButtons() {
        return _farmAnimalGetButtons(this, label, icon);
      },
      onAction(action) {
        return _farmAnimalOnAction(this, action, `The ${label.toLowerCase()} ignores you.`);
      },
      tick(dt) {
        if (herdFollowed || this._vatWorkPose) return;
        if (this._harvestFrozen || this._dialogueFrozen) return;
        if (_farmAnimalBarnTick(this)) return;
        _farmAnimalWanderTick(this, dt || 0);
      },
      update(dt) {
        if (_applyVatWorkPose(this)) return;
        if (this._dialogueFrozen) { _tickFarmAnimalBlink(this, dt); return; }
        const tx = this.targetCol + 0.5, tz = this.targetRow + 0.5;
        const grid = deps.getGrid();
        const tile = grid[this.targetRow]?.[this.targetCol];
        const ty = tile ? deps.tileSurfaceY(tile.type) + (this.groundLift ?? this.halfHeight) : this.wy;
        const sp = Math.min(1, dt * 4);
        if (!this._facingPlayer) _farmAnimalMoveTowardTarget(this, dt); // Holds still mid-hop too while turned toward the player.
        this.wy += (ty - this.wy) * sp;
        this.avatarRef.group.position.set(this.wx, this.wy, this.wz);
        window.CreatureGenetics.applyCreatureBillboardScale(this.avatarRef.group, sizeScale, window.CreatureGenetics.creatureBreathScaleY(this.avatarRef, performance.now()));
        _tickFarmAnimalFrame(this, dt); // Idle/run frame + blink; js header 'Locomotion frames'.

        const idle = Math.abs(tx - this.wx) < 0.02 && Math.abs(tz - this.wz) < 0.02;
        _updateFarmAnimalFacing(this, dt, idle);
      },
      reset() {
        releaseAnimalVatPose(this); // A sale/despawn cannot leave a manual matrix claim live.
        if (this._voiceActor) window.AnimalVocalizations?.releaseCreature?.(this._voiceActor); // Removes the stable actor from the scheduler's strong tracking set on sale/despawn.
        deps.scene.remove(avatarRef.group);
        avatarRef.dispose();
      },
    };
    return animal;
  }
  function makeGarWolfAnimal(col, row, livestockId, genotype) {
    return makePatternLivestockAnimal('gar-wolf', 'Gar-wolf', '🐺', col, row, livestockId, genotype);
  }
  function makeDabinggiHoundAnimal(col, row, livestockId, genotype) {
    return makePatternLivestockAnimal('dabinggi-hound', 'Dabinggi-hound', '🐕', col, row, livestockId, genotype);
  }
  function makeGrehlrAnimal(col, row, livestockId, genotype) {
    return makePatternLivestockAnimal('grehlr', 'Grehlr', '🐾', col, row, livestockId, genotype);
  }
  function makeDrenkirraAnimal(col, row, livestockId, genotype) {
    return makePatternLivestockAnimal('drenkirra', 'Drenkirra', '🪿', col, row, livestockId, genotype);
  }
  function makePuktukAnimal(col, row, livestockId, genotype) {
    return makePatternLivestockAnimal('puktuk', 'Puktuk', '🦊', col, row, livestockId, genotype);
  }
  function makeVoorgAssAnimal(col, row, livestockId, genotype) {
    return makePatternLivestockAnimal('voorg-ass', 'Voorg-Ass', '🫏', col, row, livestockId, genotype);
  }
  function makeNelkAnimal(col, row, livestockId, genotype) {
    return makePatternLivestockAnimal('nelk', 'Nelk', '🦎', col, row, livestockId, genotype);
  }
  function makeNazgrakuAnimal(col, row, livestockId, genotype) {
    return makePatternLivestockAnimal('nazgraku', 'Nazgraku', '🐟', col, row, livestockId, genotype);
  }
  function makeMootAnimal(col, row, livestockId, genotype) {
    return makePatternLivestockAnimal('moot', 'Moot', '🐾', col, row, livestockId, genotype); // Enables barn placement and save restoration for the former Ranch starter placeholder.
  }
  function makePingdortAnimal(col, row, livestockId, genotype) {
    return makePatternLivestockAnimal('pingdort', 'Pingdort', '🐦', col, row, livestockId, genotype); // Reuses farm housing, breeding, size genetics and egg production without a second farm model.
  }
  function makeSkeeriAnimal(col, row, livestockId, genotype) {
    return makePatternLivestockAnimal('skeeri', 'Skeeri', '🐦', col, row, livestockId, genotype); // Exactly the same barn wander/housing and resource rules as Pingdort.
  }

  // Livestock kind → factory, so restoring saved livestock on world load
  // can dispatch by kind without hardcoding uumkao'ii — the array this
  // reads is meant to grow into other livestock types later.
  const LIVESTOCK_FACTORIES = { uumkaoii: makeUumkaoiiAnimal, 'gar-wolf': makeGarWolfAnimal, 'dabinggi-hound': makeDabinggiHoundAnimal, grehlr: makeGrehlrAnimal, drenkirra: makeDrenkirraAnimal, puktuk: makePuktukAnimal, 'voorg-ass': makeVoorgAssAnimal, nelk: makeNelkAnimal, nazgraku: makeNazgrakuAnimal, moot: makeMootAnimal, pingdort: makePingdortAnimal, skeeri: makeSkeeriAnimal };

  // itemKey -> FIFO queue of genotypes carried by not-yet-hatched units of
  // that item — populated when a Den-Mother's nest grants an egg/baby
  // (see game.js's updateNestInteraction), so the resulting
  // livestock/companion shares its pack's exact genes instead of rolling
  // a fresh random one. Not persisted: this only bridges "just took it
  // from the nest" to "added it to the farm/stable this same session" —
  // a stack of eggs carried across a save/reload falls back to a fresh
  // roll, same as any item whose instance-level data isn't part of the
  // save format.
  const _pendingLivestockGenotypes = {};
  function queueItemGenotype(itemKey, genotype) {
    if (!genotype) return;
    (_pendingLivestockGenotypes[itemKey] || (_pendingLivestockGenotypes[itemKey] = [])).push(genotype);
    window.__farmLog?.(`[genotype] queued a carried genotype for ${itemKey} (${_pendingLivestockGenotypes[itemKey].length} pending)`, 'wildlife');
  }
  function _consumeLivestockItemGenotype(itemKey) {
    const genotype = _pendingLivestockGenotypes[itemKey]?.shift() || null;
    window.__farmLog?.(`[genotype] addFromItem/addToStable(${itemKey}): ${genotype ? 'used a carried genotype from the nest queue' : 'no carried genotype pending — rolling a fresh one'}`, 'wildlife');
    return genotype;
  }

  // Adds a creature from an undeployed crate item to the farm's
  // livestock — the only way to do so now (see the Farm tab's Livestock
  // panel). Previously this fired directly off "using" the item on a
  // targeted tile with no ownership check; it's now gated behind the
  // 'livestock' farmhand permission like every other farm-alteration
  // action, and always picks its own open tile rather than a reticle
  // target, since it's invoked from the menu rather than the world.
  // Adding livestock no longer spawns it directly — with barns in the
  // picture, a released creature starts unassigned ("stasis": no world
  // presence, resource cooldown paused) until assigned to a built barn
  // with an open slot from the Farm tab's Livestock panel (see
  // assignToBarn), which is what actually spawns it.
  function addFromItem(itemKey, options = {}) {
    if (!deps.hasFarmPermission('livestock')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can add livestock." };
    const kind = deps.LIVESTOCK_ITEM_KINDS[itemKey];
    if (!kind) return { ok: false, message: 'That item cannot be added to the farm.' };
    const given = options.given === true; // By a co-op guest, out of their own bag.
    if (!given && (deps.inventory[itemKey] || 0) < 1) return { ok: false, message: 'None of that item in bag.' };
    if (options.inventoryVariant != null && !window.LivestockItemGenotypePersistence?.groupsFor(itemKey, deps.inventory[itemKey])?.some(group => group.variant === options.inventoryVariant && group.count > 0)) return { ok: false, message: 'That animal stack is no longer available.' };
    const genotype = (Object.prototype.hasOwnProperty.call(options, 'carriedGenotype') ? options.carriedGenotype : _consumeLivestockItemGenotype(itemKey)) || window.CreatureGenetics.makeDefaultGenotype(kind);
    if (!given) { deps.inventory[itemKey]--; deps.clampInventoryStack(itemKey); }
    if (coopGuest()) return coopGuest().add(itemKey, genotype);
    // Livestock belongs to the world, not this character — persisted
    // separately from saveMemberWorldData() so it stays behind for
    // anyone who plays this world, not just whoever added it.
    const livestock = deps.loadWorldLivestock();
    const id = 'livestock_' + Math.random().toString(36).slice(2, 10);
    livestock.push({
      id, kind, barnId: null, troughIndex: null, releasedAt: Date.now(),
      name: window.CreatureGenetics.defaultLivestockName(kind), genotype,
      daysUntilResource: deps.LIVESTOCK_RESOURCE_DEFS[kind]?.cooldownDays ?? null, resourceReady: false,
      heartLevel: HEART_DEFAULT,
      ...(kind === 'uumkaoii' ? { dewColor: deps.UUMKAOII_DEFAULT_DEW_COLOR, dewDaysUntil: deps.UUMKAOII_DEW_COOLDOWN_DAYS, dewReady: false } : {}),
    });
    deps.saveWorldLivestock(livestock);
    return { ok: true, message: `🦆 ${window.CreatureGenetics.defaultLivestockName(kind)} is waiting in stasis — assign it to a barn from the Farm tab to bring it out.` };
  }

  // Assigns unhoused (or re-homes already-housed) livestock to a built
  // barn with an open slot — this is what actually spawns it into the
  // world; see addFromItem/demolishBarn/unassignFromBarn for the other
  // transitions in/out of stasis.
  function assignToBarn(livestockId, barnId) {
    if (!deps.hasFarmPermission('livestock')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can manage livestock." };
    const farmBuildings = deps.getFarmBuildings();
    const barn = farmBuildings.find(b => b.id === barnId && b.kind === 'barn' && b.stage === 'built');
    if (!barn) return { ok: false, message: 'That barn is not built yet.' };
    const list = deps.loadWorldLivestock();
    const rec = list.find(l => l.id === livestockId);
    if (!rec) return { ok: false, message: 'Livestock not found.' };
    if (window.SCRATCHBONES_CONFIG?.game?.livestock?.housing?.[rec.kind]) return { ok: false, message: `A ${window.CreatureGenetics.defaultLivestockName(rec.kind)} cannot live in a barn — it needs its own Honeyfuzzle House.` };
    if (rec.barnId === barnId) return { ok: true, message: `${rec.name} is already housed there.` };
    const tier = deps.getBarnTiers()[barn.tier];
    const occupants = list.filter(l => l.barnId === barnId).length;
    if (occupants >= tier.slots) return { ok: false, message: `${tier.label} is full (${tier.slots} slots).` };
    const wasAssigned = !!rec.barnId;
    const prevBarn = wasAssigned ? farmBuildings.find(b => b.id === rec.barnId && b.kind === 'barn') : null;
    if (prevBarn) { const prevTroughs = _ensureBarnTroughs(prevBarn); if (rec.troughIndex != null && prevTroughs[rec.troughIndex]) rec.troughIndex = null; }
    rec.barnId = barnId;
    if (rec.heartLevel == null) rec.heartLevel = HEART_DEFAULT;
    // Auto-pick the first trough in this barn no other housed animal has
    // claimed — a farmhand can move it later via assignToTrough.
    const troughs = _ensureBarnTroughs(barn);
    const takenIndices = new Set(list.filter(l => l.barnId === barnId && l.id !== rec.id && l.troughIndex != null).map(l => l.troughIndex));
    rec.troughIndex = troughs.findIndex((_, i) => !takenIndices.has(i));
    if (rec.troughIndex < 0) rec.troughIndex = null;
    if (rec.daysUntilResource == null) rec.daysUntilResource = deps.LIVESTOCK_RESOURCE_DEFS[rec.kind]?.cooldownDays ?? null;
    if (rec.kind === 'uumkaoii' && rec.dewDaysUntil == null) {
      rec.dewColor = rec.dewColor || deps.UUMKAOII_DEFAULT_DEW_COLOR;
      rec.dewDaysUntil = deps.UUMKAOII_DEW_COOLDOWN_DAYS;
      rec.dewReady = false;
    }
    deps.saveWorldLivestock(list);
    deps.saveFarmLayout();
    if (!wasAssigned) {
      const spot = deps.findOpenTileNearBarn(barn);
      if (spot) {
        const factory = LIVESTOCK_FACTORIES[rec.kind];
        const animal = factory ? factory(spot.col, spot.row, rec.id, rec.genotype) : null;
        if (animal) { deps.worldObjects.set(spot.col + ',' + spot.row, animal); deps.animalObjects.add(animal); }
      }
    }
    return { ok: true, message: `${rec.name} assigned to the ${tier.label}.` };
  }

  // Sends a housed animal back to stasis — despawns it if currently in
  // the world, pauses its resource cooldown, but keeps the record (and
  // its genotype/name) so re-assigning it later just picks up again.
  function unassignFromBarn(livestockId) {
    if (!deps.hasFarmPermission('livestock')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can manage livestock." };
    const list = deps.loadWorldLivestock();
    const rec = list.find(l => l.id === livestockId);
    if (!rec) return { ok: false, message: 'Livestock not found.' };
    rec.barnId = null;
    rec.troughIndex = null;
    rec.assignedVatId = null; // can't work a vat while unhoused — same gate as dew/egg cooldowns
    if (rec.kind === 'uumkaoii') {
      // Re-arm the dew cooldown so a ready-but-unclaimed dew doesn't fire
      // on the very next tick after being re-housed — stasis should pause
      // dew progress, not just delay collection of an already-armed drop.
      rec.dewReady = false;
      rec.dewDaysUntil = deps.UUMKAOII_DEW_COOLDOWN_DAYS;
      rec.dewReadyStaleDays = 0;
    }
    deps.saveWorldLivestock(list);
    const animal = [...deps.animalObjects].find(a => a.livestockId === livestockId);
    if (animal) { deps.worldObjects.delete(animal.col + ',' + animal.row); deps.animalObjects.delete(animal); animal.reset && animal.reset(); }
    return { ok: true, message: `${rec.name} moved to stasis.` };
  }

  const resourceHearts = rec => Number.isFinite(rec.heartLevel) ? rec.heartLevel : HEART_DEFAULT;
  const familyResourceQuality = (rec, baseStars) => Math.max(1, Math.min(5, baseStars + Math.round((resourceHearts(rec) - 2.5) / (HEART_MAX / 2))));
  const resourceCooldown = (rec, def) => Math.max(1, Math.round(def.cooldownDays * (1 - resourceHearts(rec) * 0.08)));
  // The same ready-resource transition is used by live and detached household collections.
  function stageFamilyResource(rec, itemKey, stars, stock) {
    const primary = deps.LIVESTOCK_RESOURCE_DEFS[rec.kind];
    const extra = itemKey !== primary?.itemKey && additionalResourceDefs(rec.kind).find(def => def.itemKey === itemKey);
    const def = extra || primary;
    const extraState = extra && rec.additionalResources?.[itemKey];
    if (!def || def.itemKey !== itemKey || !(extra ? extraState?.ready : rec.resourceReady)) return null;
    if (!window.CookingSystem?.stageStorageOutput?.(stock, itemKey, stars, 1)) return null;
    const updated = { ...rec }, nextDays = resourceCooldown(rec, def);
    if (extra) updated.additionalResources = { ...rec.additionalResources, [itemKey]: { ...extraState, ready: false, daysUntilResource: nextDays } };
    else { updated.resourceReady = false; updated.daysUntilResource = nextDays; }
    return updated;
  }

  function findReadyResource(livestockId, itemKey) { // { list, rec, resDef, extraState } or { error }.
    const list = deps.loadWorldLivestock();
    const rec = list.find(l => l.id === livestockId);
    if (!rec) return { error: { ok: false, message: 'Livestock not found.' } };
    const primary = deps.LIVESTOCK_RESOURCE_DEFS[rec.kind]; // Legacy primary product (Nazgraku eggs) keeps its save fields.
    const extra = itemKey && itemKey !== primary?.itemKey
      ? additionalResourceDefs(rec.kind).find(def => def.itemKey === itemKey) : null; // Secondary product (Nazgraku milk) has an independent saved cooldown.
    if (itemKey && itemKey !== primary?.itemKey && !extra) return { error: { ok: false, message: 'Unknown livestock resource.' } };
    const resDef = extra || primary;
    const extraState = extra ? rec.additionalResources?.[extra.itemKey] : null;
    if (!resDef || !(extra ? extraState?.ready : rec.resourceReady)) return { error: { ok: false, message: 'Nothing to collect yet.' } };
    return { list, rec, resDef, extraState };
  }
  function startResourceCooldown({ list, rec, resDef, extraState }) {
    // Higher hearts also shorten the regen cooldown — up to 40% faster at
    // a full 5 hearts, never below 1 day.
    const nextDays = resourceCooldown(rec, resDef); // Shared husbandry timing for both resource channels.
    if (extraState) { extraState.ready = false; extraState.daysUntilResource = nextDays; }
    else { rec.resourceReady = false; rec.daysUntilResource = nextDays; }
    deps.saveWorldLivestock(list);
  }
  function takeReadyResource(livestockId, itemKey) { // Co-op host: a guest collects this; their own window puts it in their bag (receiveResource).
    const found = findReadyResource(livestockId, itemKey);
    if (found.error) return found.error;
    const hearts = resourceHearts(found.rec);
    startResourceCooldown(found);
    return { ok: true, hearts };
  }
  function receiveResource(kind, itemKey, hearts) { // Into this player's bag, graded with their skills. hearts: the animal's.
    const resDef = [deps.LIVESTOCK_RESOURCE_DEFS[kind], ...additionalResourceDefs(kind)].find(def => def?.itemKey === itemKey);
    if (!resDef) return { ok: false, message: 'Unknown livestock resource.' };
    // A well-cared-for (well-fed, high-heart) animal nudges its own
    // product quality up on top of whatever Farming rolls — every full
    // heart above 2.5 (the "content" midpoint) is one extra guaranteed
    // star, every full heart below it is one fewer, clamped to 1-5.
    // Husbandry (Farming perk) makes that heart swing count for more
    // without replacing it — hearts stay relevant at every rank.
    const husbandryRank = window.PerkSystem?.rank('farming', 'husbandry') || 0; // 0-5
    const heartStars = Math.round(((Number.isFinite(hearts) ? hearts : HEART_DEFAULT) - 2.5) / (HEART_MAX / 2) * (1 + husbandryRank * 0.15));
    const stars = Math.max(1, Math.min(5, (deps.rollItemStars?.('farming') || 3) + heartStars));
    deps.inventory[itemKey] = (deps.inventory[itemKey] || 0) + 1;
    deps.recordItemQuality?.(itemKey, stars, 1);
    deps.awardFarmingXp?.(); // Family usefulness is awarded only by the chore scheduler; manual collection retains personal Farming XP.
    return { ok: true, message: `Collected ${deps.starRatingText?.(stars) || ''} 1 ${deps.ITEM_DEFS[itemKey]?.label || itemKey}.` };
  }

  // Gives the ready resource item and resets the cooldown — called from
  // the animal's own "Collect" action button (see _farmAnimalOnAction).
  function collectResource(livestockId, itemKey = null, workerId = null) {
    const found = findReadyResource(livestockId, itemKey);
    if (found.error) return found.error;
    const { list, rec, resDef } = found;
    if (!workerId) {
      if ((deps.inventory[resDef.itemKey] || 0) >= window.InventoryStacks.MAX_TOTAL) return { ok: false, message: 'Your bag is full.' };
      if (coopGuest()) return coopGuest().collect(livestockId, resDef.itemKey, rec.kind);
      const result = receiveResource(rec.kind, resDef.itemKey, resourceHearts(rec));
      startResourceCooldown(found);
      return result;
    }
    const stars = familyResourceQuality(rec, window.RomanceFamily?.rollWorkQuality?.(workerId) ?? 1); // Family quality excludes player perks.
    const storage = window.FarmProduction?.familyStorageAccess?.(); // Requires the same world storage permission as processor loads.
    if (!storage || !deps.hasFarmPermission?.('livestock')) return { ok: false, message: 'Storage or livestock permission required.' };
    const stock = { ...storage.load() }; // Stage the exact grade in shared storage, independent of the player's Pack.
    const updated = stageFamilyResource(rec, resDef.itemKey, stars, stock); // Do not mutate cached/live readiness until persistence succeeds.
    if (!updated) return { ok: false, message: 'Could not stage livestock goods.' };
    const nextList = list.map(entry => entry === rec ? updated : entry); // Only the collected animal changes.
    if (!deps.saveLivestockAndStorage?.(nextList, stock)) return { ok: false, message: 'Could not deliver livestock goods to Farm Storage.' };
    window.NpcFarmPlots?.invalidateFamilyChoreJobs?.();
    window.FarmPanel?.refreshProductionViews?.();
    return { ok: true, message: `Collected ${deps.starRatingText?.(stars) || ''} 1 ${deps.ITEM_DEFS[resDef.itemKey]?.label || resDef.itemKey} to Farm Storage.` };
  }

  // Enumerate actionable jobs only on the existing half-second family planner, never the animal frame loop.
  function familyJobs(detached = null) {
    if (!detached && coopGuest()) return []; // The household works in the host's window.
    if (!deps || !(detached ? detached.permissions.livestock : deps.hasFarmPermission?.('livestock'))) return [];
    const jobs = [], list = detached ? detached.list : deps.loadWorldLivestock();
    const barns = detached?.barns || new Map((deps.getFarmBuildings() || []).filter(b => b.kind === 'barn' && b.stage === 'built' && !b.nursery && b.tier !== 'nursery').map(b => [b.id, b]));
    const live = new Map(); // Avoid temporary arrays while reading the live herd.
    for (const animal of deps.animalObjects || []) if (animal?.livestockId) live.set(animal.livestockId, animal);
    const storage = detached ? detached.permissions.storage : window.FarmProduction?.familyStorageAccess?.(); // Explicit resident grant, never the currently loaded player's permission.
    const stock = detached ? detached.stock : storage?.load() || {};
    const farmVisible = deps.getCurrentArea?.() === 'farm'; // Visible work must target an actual spawned animal.
    const seenTroughs = new Set(); // A shared trough receives a single claim regardless of herd size.
    for (const rec of list) {
      if (!rec?.id || rec.lifeStage === 'baby' || !rec.barnId) continue; // Stored/stabled animals cannot produce phantom farm jobs.
      const animal = live.get(rec.id), barn = barns.get(rec.barnId);
      const canHandle = !!barn && !animal?._harvestFrozen && !animal?._vatWorkPose && !rec.assignedVatId && (!farmVisible || !!animal);
      const c = Math.floor(animal?.col ?? barn?.col ?? rec.col), r = Math.floor(animal?.row ?? barn?.row ?? rec.row);
      if (!Number.isFinite(c) || !Number.isFinite(r)) continue;
      const common = { source: 'livestock', livestockId: rec.id, c, r };
      if (canHandle && !rec.outdoorProductionLocked && !isHarvesting()) {
        const products = [deps.LIVESTOCK_RESOURCE_DEFS[rec.kind], ...additionalResourceDefs(rec.kind)].filter(Boolean);
        for (const product of products) {
          const primary = product === deps.LIVESTOCK_RESOURCE_DEFS[rec.kind];
          if (storage && (primary ? rec.resourceReady : rec.additionalResources?.[product.itemKey]?.ready))
            jobs.push({ ...common, key: 'livestock:' + rec.id + ':' + product.itemKey, job: 'livestockCollect', itemKey: product.itemKey, activity: 'collecting livestock goods' });
        }
      }
      if (canHandle && Number.isFinite(deps.calendar?.day) && rec.lastPettedDay !== deps.calendar.day)
        jobs.push({ ...common, key: 'livestock:' + rec.id + ':pet', job: 'livestockPet', activity: 'petting livestock' });
      if (storage && barn && rec.troughIndex != null && (!detached || detached.barns)) { // Detached barn snapshots permit safe trough staging.
        const key = 'trough:' + barn.id + ':' + rec.troughIndex;
        const trough = _ensureBarnTroughs(barn)[rec.troughIndex];
        const itemKey = feedKeysForDiet(dietFor(rec.kind)).find(item => stock[item] > 0);
        if (!seenTroughs.has(key) && itemKey && trough?.slots?.some(slot => slot == null)) {
          seenTroughs.add(key);
          jobs.push({ ...common, key, job: 'livestockFeed', barnId: barn.id, troughIndex: rec.troughIndex, itemKey, c: barn.col + Math.floor((barn.w || 1) / 2), r: barn.row + (barn.h || 1) - 1, activity: 'refilling livestock troughs' });
        }
      }
    }
    return jobs;
  }
  // A paid chore identifies the real barn/animal. This does not read stock,
  // check readiness, pet, feed or collect again.
  function inactiveWorkSite(task) {
    const barn = (deps?.getFarmBuildings?.() || []).find(b => b.id === task.barnId && b.kind === 'barn' && b.stage === 'built' && !b.nursery && b.tier !== 'nursery');
    if (!barn) return null;
    const front = { c:barn.col + Math.floor((barn.w || 1) / 2), r:barn.row + (barn.h || 1) - 1 };
    if (task.job === 'livestockFeed') return barn.troughs?.[task.troughIndex] ? front : null;
    for (const animal of deps.animalObjects || []) {
      if (animal?.livestockId !== task.livestockId) continue;
      if (animal._harvestFrozen || animal._vatWorkPose) return null;
      const c = Math.floor(animal.col), r = Math.floor(animal.row);
      return Number.isFinite(c) && Number.isFinite(r) ? { c, r } : null;
    }
    // Route an off-area resident toward the farm, but never animate petting
    // a non-existent animal in an observed farm scene.
    return deps.getCurrentArea?.() === 'farm' ? null : front;
  }

  function applyFamilyJob(job, workerId) {
    if (!workerId) return false;
    const current = familyJobs().find(candidate => candidate.key === job.key && candidate.job === job.job && candidate.itemKey === job.itemKey);
    if (!current || current.c !== job.c || current.r !== job.r) return false; // Moving animals and edited buildings invalidate the old claim.
    if (job.job === 'livestockCollect') return collectResource(job.livestockId, job.itemKey, workerId).ok === true;
    if (job.job === 'livestockFeed') return depositFeedToTrough(job.barnId, job.troughIndex, job.itemKey, 1, 'storage').ok === true;
    if (job.job !== 'livestockPet') return false;
    const list = deps.loadWorldLivestock(), rec = list.find(entry => entry.id === job.livestockId);
    if (!rec || rec.lastPettedDay === deps.calendar.day) return false;
    rec.lastPettedDay = deps.calendar.day; deps.saveWorldLivestock(list); return true;
  }

  // One bounded chore per inactive household per represented work hour.
  // Resource collection and petting commit metadata directly; feeding carries
  // a durable layout patch alongside the stock debit and worker ledger.
  function stageInactiveLivestockJobs(world, activeId, info) {
    const budget = window.WorkBudget, family = window.RomanceFamily;
    const day = Number(info?.day), hour = Number(info?.hour);
    if (!deps || !budget?.inWorkDay?.(hour) || !Number.isSafeInteger(day) || !Number.isSafeInteger(hour) || !Array.isArray(world.livestock)) return [];
    if (window.FamilyMeals?.MEALS?.some(meal => meal.hour === hour)) return []; // Meals outrank chores.
    const completed = [], stamp = day * 24 + hour; // Per-member receipt prevents another chore if a saved clock edge repeats.
    // Copy the barn data once, only when a real layout adapter is available.
    const barns = deps.getBarnTiers && window.FarmEditor?.validateInactiveLayoutPatch && !world.pendingInactivePlotJob
      ? new Map((deps.getFarmBuildings() || []).filter(b => b.kind === 'barn' && b.stage === 'built' && !b.nursery && b.tier !== 'nursery')
        .map(b => [b.id, { id:b.id, kind:b.kind, tier:b.tier, stage:b.stage, col:b.col, row:b.row, w:b.w, h:b.h, troughs: JSON.parse(JSON.stringify(b.troughs || [])) }])) : null;
    const changedBarns = new Map(); // Final absolute trough state per touched barn.
    for (const household of window.FarmMembership.otherHouseholds(world, activeId)) {
      const { characterId, homeId, romance } = household;
      const member = world.members[characterId], worker = romance.family?.farmChores?.livestock;
      const permissions = window.FarmMembership.permissions(world, characterId);
      if (!worker || !permissions.livestock || (homeId && !window.HousePieces?.cabinForHome?.(homeId))) continue;
      if (!romance.spouse?.npcId || window.NpcFollowing?.isCompanion?.(worker) || window.FamilyAgenda?.savedEventBusy?.(household, worker)) continue;
      const pregnancy = romance.family?.pregnancy;
      if (worker === romance.spouse.npcId && pregnancy?.announced && !pregnancy.born && /_egg$/.test(pregnancy.kind || '')) continue;
      if (romance.family?.children?.some?.(child => child?.id === worker && child.vatId)) continue;
      const eater = family?.savedMealEaters?.(romance, day)?.find(entry => entry.id === worker);
      if (!eater) continue; // Only the household's spouse and sufficiently old children may work.
      const work = member.npcFarmPlotState?.work;
      if (!work || Number(work.lastInactiveLivestockHour ?? -1) >= stamp || Number(work.lastInactivePlotHour ?? -1) >= stamp) continue;
      const stock = { ...world.storage }, list = world.livestock; // Copy-on-write; quality staging clones the affected grade ledger.
      const points = budget.savedRemaining(member, worker, eater.level); // One budget snapshot for this hourly job search.
      if (points < budget.costOf('livestockPet')) continue;
      const jobs = familyJobs({ list, stock, permissions, barns }).filter(job => points >= budget.costOf(job.job) && !window.NpcFarmPlots?.hasFamilyChoreClaim?.(job.key));
      const job = jobs.find(entry => entry.job === 'livestockCollect') || jobs.find(entry => entry.job === 'livestockFeed') || jobs.find(entry => entry.job === 'livestockPet');
      if (!job) continue;
      const rec = list.find(entry => entry.id === job.livestockId);
      if (!rec) continue;
      const stars = job.job === 'livestockCollect' ? familyResourceQuality(rec, family.rollWorkQualityForLevel(eater.level)) : null;
      let updated = rec; // Refill changes the barn, not the animal's own cooldown or feeding day.
      if (job.job === 'livestockFeed') {
        const barn = barns?.get(job.barnId), trough = barn?.troughs?.[job.troughIndex];
        const slot = trough?.slots?.findIndex(value => value == null), held = Number(stock[job.itemKey]);
        if (!(slot >= 0) || !Number.isSafeInteger(held) || held < 1) continue;
        if (held === 1) delete stock[job.itemKey]; else stock[job.itemKey] = held - 1;
        trough.slots[slot] = job.itemKey;
        changedBarns.set(barn.id, { id:barn.id, tier:barn.tier, after:barn.troughs });
      } else updated = job.job === 'livestockCollect' ? stageFamilyResource(rec, job.itemKey, stars, stock) : { ...rec, lastPettedDay: day };
      if (!updated) continue;
      const detail = job.itemKey ? { label: `${job.job === 'livestockFeed' ? 'Refilled' : 'Collected'} ${budget.itemName(job.itemKey)}` } : null;
      if (!budget.chargeSaved(member, worker, eater.level, job.job, detail, day)) return []; // Abort the detached transaction, including staged trough slots.
      work.lastInactiveLivestockHour = stamp;
      family.awardSavedWork(romance, worker, job.job, day);
      if (updated !== rec) world.livestock = list.map(entry => entry === rec ? updated : entry);
      world.storage = stock;
      completed.push({ characterId, worker, job: job.job, livestockId: rec.id, barnId: rec.barnId, troughIndex: job.troughIndex ?? null, itemKey: job.itemKey || null, stars });
    }
    if (changedBarns.size && !window.WorldMetaStore?.stageInactiveLayoutPatch?.(world, { troughs:[...changedBarns.values()] })) return [];
    return completed;
  }

  function applyInactiveTroughChanges(changes) {
    const barns = deps?.getFarmBuildings?.() || [];
    const pairs = changes.map(patch => [barns.find(b => b.id === patch.id && b.kind === 'barn' && b.stage === 'built' && b.tier === patch.tier), patch]);
    if (pairs.some(([barn, patch]) => !barn || !Array.isArray(patch.after))) return false;
    for (const [barn, patch] of pairs) barn.troughs = JSON.parse(JSON.stringify(patch.after));
    for (const [barn] of pairs) try {
      for (let i = 0; i < barn.troughs.length; i++) deps.refreshTroughVisual?.(barn.id, i);
    } catch (error) { console.warn('Inactive trough visual refresh failed', error); }
    return true;
  }

  function onInactiveHouseholdHour(info) {
    const profile = window.__hobunjiPlayerProfile;
    if (window.__hobunjiGameStarted !== true || !profile?.worldId || !profile.characterId || !window.WorkBudget?.inWorkDay?.(Number(info?.hour))) return;
    if (window.FamilyMeals?.MEALS?.some(meal => meal.hour === Number(info?.hour))) return;
    if (!window.FarmAccess?.otherHouseholds?.().some(household => !!household.romance.family?.farmChores?.livestock)) return;
    const result = window.WorldMetaStore?.runInactiveLivestockJobs?.(profile.worldId, profile.characterId, info);
    lastInactiveLivestock = result || { ok: false, jobs: [] };
    if (result?.ok && result.jobs.length) {
      window.NpcFarmPlots?.invalidateFamilyChoreJobs?.(); // Revalidate any current worker's cached availability.
      window.FarmPanel?.refreshProductionViews?.();
    }
  }
  let lastInactiveLivestock = null; // Latest hourly result for the mobile farm diagnostics.

  // Advances every housed animal's resource cooldown by one day — called
  // from game.js's advanceDay()/sleepInBed() alongside tickCropDay().
  // Unassigned (stasis) livestock simply aren't touched here, which is
  // the "cooldown paused" behavior — no separate bookkeeping needed.
  function tickResources() {
    const list = deps.loadWorldLivestock();
    let changed = false;
    list.forEach(l => {
      const resDef = deps.LIVESTOCK_RESOURCE_DEFS[l.kind];
      if (resDef && l.barnId && !l.resourceReady) {
        if (l.daysUntilResource == null) l.daysUntilResource = resDef.cooldownDays;
        l.daysUntilResource--;
        if (l.daysUntilResource <= 0) l.resourceReady = true;
        changed = true;
      }
      if (l.barnId) for (const extraDef of additionalResourceDefs(l.kind)) {
        const saved = l.additionalResources || (l.additionalResources = {}); // Persist independent readiness alongside existing egg/resource fields.
        const state = saved[extraDef.itemKey] || (saved[extraDef.itemKey] = { ready: false, daysUntilResource: extraDef.cooldownDays }); // Old saves initialize lazily on the first housed-day tick.
        if (state.ready) continue;
        if (!Number.isFinite(state.daysUntilResource)) state.daysUntilResource = extraDef.cooldownDays;
        state.daysUntilResource--;
        if (state.daysUntilResource <= 0) state.ready = true;
        changed = true;
      }
      // Uumkao'ii dew cooldown — separate from the egg resource above;
      // see UUMKAOII_DEW_COOLDOWN_DAYS.
      if (l.kind === 'uumkaoii' && l.barnId) {
        if (!l.dewReady) {
          if (l.dewDaysUntil == null) l.dewDaysUntil = deps.UUMKAOII_DEW_COOLDOWN_DAYS;
          l.dewDaysUntil--;
          if (l.dewDaysUntil <= 0) { l.dewReady = true; l.dewReadyStaleDays = 0; }
          changed = true;
        }
        if (l.dewReady) {
          // Assigned-to-a-vat takes priority over dropping a pile at all:
          // the dew goes straight into squeezed milk/curds instead of
          // needing to be dug up first. See window.DewVats.autoSqueezeAtVat
          // — falls through to the ordinary pile-drop behavior below if
          // the vat was since demolished (also clears the stale
          // assignment so it doesn't keep trying every day).
          if (l.assignedVatId) {
            const squeezeStatus = window.DewVats.autoSqueezeAtVat(l.assignedVatId, l.dewColor || deps.UUMKAOII_DEFAULT_DEW_COLOR); // Used to distinguish a valid busy vat from a demolished one.
            if (squeezeStatus === 'started') {
              l.dewReady = false;
              l.dewDaysUntil = deps.UUMKAOII_DEW_COOLDOWN_DAYS;
              changed = true;
              return;
            }
            if (squeezeStatus === 'busy') return;
            l.assignedVatId = null;
          }
          // The pile ideally appears from inside the live uumkao'ii's own
          // tick() (see makeUumkaoiiAnimal) as it wanders — but that only
          // runs while the player is actually on the farm AND the animal
          // isn't mid barn-homing/asleep (_farmAnimalBarnTick short-
          // circuits wandering entirely at night), so waiting on it
          // indefinitely can leave dewReady stuck true forever if that
          // alignment never happens to occur — this was reported as
          // "never found one" despite the mechanic otherwise working.
          // First tick it's ready: give the live wander-hop a chance to
          // produce the nicer "dropped at its feet" flourish, same as
          // before, but ONLY when actually on the farm to see it — off-
          // farm still resolves immediately like it always has. Every
          // subsequent tick it's STILL unresolved (l.dewReadyStaleDays
          // counts real advanceDay/sleepInBed calls, not frames), force
          // the same random-open-tile placement regardless of area
          // instead of leaving it stuck another indefinite stretch.
          if (l.dewReadyStaleDays == null) l.dewReadyStaleDays = 0;
          const forceDrop = deps.getCurrentArea() !== 'farm' || l.dewReadyStaleDays >= 1;
          if (forceDrop && window.DewVats.dropOnRandomOpenTile(l.dewColor || deps.UUMKAOII_DEFAULT_DEW_COLOR)) {
            l.dewReady = false;
            l.dewDaysUntil = deps.UUMKAOII_DEW_COOLDOWN_DAYS;
            l.dewReadyStaleDays = 0;
          } else {
            l.dewReadyStaleDays++;
          }
          changed = true;
        }
      }
    });
    if (changed) deps.saveWorldLivestock(list);
  }

  // Daily feed consumption + heart-level tick — called from game.js's
  // advanceDay()/sleepInBed() alongside tickResources() (breeding is now
  // hourly — see tickBreedingProgress).
  // Every housed animal assigned to a trough eats 1 unit/day of whichever
  // fodder type(s) its diet allows (see feedKeysForDiet); eating raises
  // its heart level by one 1/5 step (capped at HEART_MAX), no food it can
  // eat in its trough drops it by one step (floored at 0). An animal with
  // no trough assignment at all (e.g. a barn built before this feature)
  // counts as unfed, same as an empty trough.
  function tickHearts() {
    const list = deps.loadWorldLivestock();
    const farmBuildings = deps.getFarmBuildings();
    const barnsById = new Map(farmBuildings.filter(b => b.kind === 'barn').map(b => [b.id, b]));
    let changed = false;
    const troughsToRefresh = []; // [{barnId, troughIndex}] — visuals refreshed once after saveFarmLayout below.
    list.forEach(l => {
      if (!l.barnId) return; // stasis — no upkeep, no decay
      const barn = barnsById.get(l.barnId);
      const troughs = barn ? _ensureBarnTroughs(barn) : null;
      const trough = troughs && l.troughIndex != null ? troughs[l.troughIndex] : null;
      const eatableKeys = feedKeysForDiet(dietFor(l.kind));
      const eatenSlot = trough?.slots ? trough.slots.findIndex(s => s && eatableKeys.includes(s)) : -1;
      if (l.heartLevel == null) l.heartLevel = HEART_DEFAULT;
      const heartsBefore = l.heartLevel; // Reward feedback uses only the care gain that fits below the cap.
      if (eatenSlot >= 0) {
        trough.slots[eatenSlot] = null;
        troughsToRefresh.push({ barnId: l.barnId, troughIndex: l.troughIndex });
        l.heartLevel = Math.min(HEART_MAX, l.heartLevel + HEART_STEP);
        if (l.heartLevel > heartsBefore) window.WorldPopupText?.queueSocialGain?.('livestockFavor', l.heartLevel - heartsBefore, l.name || l.kind, l.id);
      } else {
        l.heartLevel = Math.max(0, l.heartLevel - HEART_STEP);
      }
      changed = true;
    });
    if (changed) deps.saveWorldLivestock(list);
    if (troughsToRefresh.length) {
      deps.saveFarmLayout();
      for (const { barnId, troughIndex } of troughsToRefresh) deps.refreshTroughVisual?.(barnId, troughIndex);
    }
  }

  // Read-only care summary for one or more live livestock records, used by
  // Perception Mode's info lists. "fed" means the animal's assigned trough
  // holds feed its diet eats, i.e. tickHearts will feed it tonight.
  function livestockStatus(livestockIds) {
    const wanted = new Set(livestockIds || []);
    const out = new Map();
    if (!wanted.size || !deps) return out;
    const list = deps.loadWorldLivestock();
    const barnsById = new Map((deps.getFarmBuildings() || []).filter(b => b.kind === 'barn').map(b => [b.id, b]));
    const today = deps.calendar?.day;
    for (const rec of list) {
      if (!wanted.has(rec.id)) continue;
      const barn = rec.barnId ? barnsById.get(rec.barnId) : null;
      const troughs = barn ? _ensureBarnTroughs(barn) : null;
      const trough = troughs && rec.troughIndex != null ? troughs[rec.troughIndex] : null;
      const eatable = feedKeysForDiet(dietFor(rec.kind));
      const feedDays = trough?.slots ? trough.slots.filter(slot => slot && eatable.includes(slot)).length : 0;
      const resDef = deps.LIVESTOCK_RESOURCE_DEFS[rec.kind] || null;
      out.set(rec.id, {
        name: rec.name || rec.kind,
        kind: rec.kind,
        hearts: Number.isFinite(rec.heartLevel) ? rec.heartLevel : HEART_DEFAULT,
        heartMax: HEART_MAX,
        hasTrough: !!trough,
        fed: feedDays > 0,
        feedDays,
        pettedToday: Number.isFinite(today) && rec.lastPettedDay === today,
        resourceLabel: resDef ? (deps.ITEM_DEFS[resDef.itemKey]?.label || resDef.itemKey) : null,
        resourceReady: !!(resDef && rec.resourceReady),
        daysUntilResource: resDef && !rec.resourceReady && Number.isFinite(rec.daysUntilResource) ? Math.max(0, rec.daysUntilResource) : null,
        additionalResources: additionalResourceDefs(rec.kind).map(def => ({
          itemKey: def.itemKey, label: deps.ITEM_DEFS[def.itemKey]?.label || def.itemKey,
          ready: !!rec.additionalResources?.[def.itemKey]?.ready,
          daysUntilResource: Number.isFinite(rec.additionalResources?.[def.itemKey]?.daysUntilResource)
            ? Math.max(0, rec.additionalResources[def.itemKey].daysUntilResource) : def.cooldownDays,
        })), // Perception consumers can inspect every independently ready animal product.
        housed: !!rec.barnId,
        dewReady: rec.kind === 'uumkaoii' ? !!rec.dewReady : null,
        dewDaysUntil: rec.kind === 'uumkaoii' && !rec.dewReady && Number.isFinite(rec.dewDaysUntil) ? Math.max(0, rec.dewDaysUntil) : null,
      });
    }
    return out;
  }

  // ── Livestock harvest interaction (milking/venom/stink-oil extraction) ──
  // Modeled on the NPC dialogue system's own player-staging
  // (game.js's updateNpcDialogueStaging/faceNpcDialogueParticipants):
  // while the interaction runs, game.js's updateMovement is fully
  // replaced by updateHarvestInteraction, which quick-lerps (not snaps —
  // see HARVEST_TRANSITION_S) the player into the authored handler
  // position relative to the animal, holds there for the interaction's
  // duration, grants the resource, then lerps back to wherever the
  // player started. The animal itself is frozen in place for the whole
  // thing (`_harvestFrozen`, checked at the top of both farm-animal
  // tick()s) so it can't wander out from under the player mid-interaction.
  let harvestInteraction = null;
  const HARVEST_TRANSITION_S = 0.35; // matches MOUNT_TRANSITION_S's quick-lerp feel
  const HARVEST_ACTIVE_DURATION_S = 2; // matches the authored milking/stink-oil templates' own duration

  // Player stand-spot offset (tile units, in the animal's own unrotated
  // local frame — rotated by the animal's current groupRot into world
  // space), extracted from the animation-author tool's authored
  // two-actor templates: gar-wolf/dabinggi-hound from
  // AUTHORED_MILKING_TEMPLATE's farmerBaseTransform+
  // animalAnchorTransform (dabinggi-hound additionally offset by
  // venomExtractionHandlerDelta, since venom reuses the milking track —
  // see applyVenomExtractionPreset), grehlr from
  // AUTHORED_STINK_OIL_GREHLR_TEMPLATE_V1524's handler.baseTransform.
  // Only the ground-plane (x/z) position is representable here — the
  // templates' full 3D handler rotation (a crouched/kneeling pose) has
  // no equivalent on a flat 2.5D billboard character, so the player
  // instead just faces the animal directly once in position.
  const HARVEST_HANDLER_OFFSET = {
    'gar-wolf': { x: -0.243, z: 0.249 },
    'moot': { x: -0.243, z: 0.249 }, // Reuse the authored milk-harvest handler approach until a species-specific clip exists.
    'nazgraku': { x: -0.243, z: 0.249 }, // Ditto, without changing the independent egg collection action.
    'dabinggi-hound': { x: -0.493, z: 0.429 },
    'grehlr': { x: 0.064, z: -0.86 },
  };

  function isHarvesting() {
    return !!harvestInteraction;
  }

  function beginHarvestInteraction(animal, itemKey = null) {
    if (harvestInteraction || !animal) return;
    const offset = HARVEST_HANDLER_OFFSET[animal.animalKey];
    if (!offset) { collectResource(animal.livestockId, itemKey); return; } // no authored spot — just collect instantly
    const theta = animal.groupRot;
    const dx = offset.x * Math.cos(theta) + offset.z * Math.sin(theta);
    const dz = -offset.x * Math.sin(theta) + offset.z * Math.cos(theta);
    const animalPxX = animal.wx * deps.TILE, animalPxY = animal.wz * deps.TILE;
    const targetX = animalPxX + dx * deps.TILE, targetY = animalPxY + dz * deps.TILE;
    const targetAngle = Math.atan2(animalPxY - targetY, animalPxX - targetX);
    animal._harvestFrozen = true;
    harvestInteraction = {
      animal, livestockId: animal.livestockId, itemKey, // The player finishes harvesting the same good they selected, even if another becomes ready.
      phase: 'in', t: 0,
      startX: deps.player.x, startY: deps.player.y, startAngle: deps.getFacingAngle(),
      targetX, targetY, targetAngle,
      prevCameraMode: deps.getCameraMode(), prevCameraTarget: deps.getCameraTarget(),
    };
    // Auto-zooms onto the animal the same way opening NPC dialogue swaps
    // in its own tighter camera mode (see game.js's openNpcDialogue) — no
    // separate tween function needed, the existing per-frame follow-lerp
    // in the main loop (updateCameraPosition's camLerp) eases the camera
    // into the new mode's framing smoothly over the 'in' transition below.
    deps.setCameraMode('harvestInteraction');
    deps.setCameraTarget(animal.avatarRef?.group || null);
  }

  function updateHarvestInteraction(dt) {
    const h = harvestInteraction;
    if (!h) return;
    deps.player.vx = 0; deps.player.vy = 0;
    if (h.phase === 'active') {
      deps.setFacingAngle(h.targetAngle); deps.player.angle = deps.getFacingAngle();
      h.t += dt;
      if (h.t >= HARVEST_ACTIVE_DURATION_S) {
        const result = collectResource(h.livestockId, h.itemKey);
        if (result?.message) deps.showToast(result.message, !!result.ok);
        h.phase = 'out'; h.t = 0;
      }
      return;
    }
    h.t = Math.min(1, h.t + dt / HARVEST_TRANSITION_S);
    const e = h.t;
    const [fromX, fromY, fromAngle, toX, toY, toAngle] = h.phase === 'in'
      ? [h.startX, h.startY, h.startAngle, h.targetX, h.targetY, h.targetAngle]
      : [h.targetX, h.targetY, h.targetAngle, h.startX, h.startY, h.startAngle];
    deps.player.x = fromX + (toX - fromX) * e;
    deps.player.y = fromY + (toY - fromY) * e;
    deps.setFacingAngle(fromAngle + deps.angleDiff(toAngle, fromAngle) * e);
    deps.player.angle = deps.getFacingAngle();
    if (e >= 1) {
      if (h.phase === 'in') { h.phase = 'active'; h.t = 0; }
      else {
        if (h.animal) h.animal._harvestFrozen = false;
        // Mirrors game.js's closeNpcDialogue own restore of camera mode/
        // target — the per-frame camLerp eases the camera back out to
        // wherever it was before the interaction zoomed in.
        deps.setCameraMode(h.prevCameraMode ?? (deps.cameraConfig().defaultMode || 'default'));
        deps.setCameraTarget(h.prevCameraTarget ?? null);
        harvestInteraction = null;
      }
    }
  }

  // Adds a creature from an item straight into the character's personal
  // stable — no farm/ownership involved at all (any character, anywhere,
  // can do this with their own bag item), unlike addFromItem() above. A
  // stabled animal is untradeable and can never be placed on any farm;
  // it becomes a nameable, eventually-levelable companion instead.
  function addToStable(itemKey, options = {}) {
    const kind = deps.LIVESTOCK_ITEM_KINDS[itemKey];
    if (!kind) return { ok: false, message: 'That item cannot be added to a stable.' };
    if ((deps.inventory[itemKey] || 0) < 1) return { ok: false, message: 'None of that item in bag.' };
    if (options.inventoryVariant != null && !window.LivestockItemGenotypePersistence?.groupsFor(itemKey, deps.inventory[itemKey])?.some(group => group.variant === options.inventoryVariant && group.count > 0)) return { ok: false, message: 'That animal stack is no longer available.' };
    deps.inventory[itemKey]--;
    deps.clampInventoryStack(itemKey);
    const entry = {
      id: 'stable_' + Math.random().toString(36).slice(2, 10),
      kind, name: window.CreatureGenetics.defaultLivestockName(kind), genotype: (Object.prototype.hasOwnProperty.call(options, 'carriedGenotype') ? options.carriedGenotype : _consumeLivestockItemGenotype(itemKey)) || window.CreatureGenetics.makeDefaultGenotype(kind),
      aiType: deps.companionAiTypeForKind(kind), level: 0, stabledAt: Date.now(),
    };
    deps.getStable().push(entry);
    deps._autoAssignStableRole(entry);
    deps.saveStable();
    return { ok: true, message: `${entry.name} added to your stable!`, entry };
  }

  // Recreates every animal this world's owner (or any farmhand) has ever
  // released, from the world's own saved livestock list — called once
  // per world load, after furniture placement so canSpawnAt's occupancy
  // check sees the final tile state.
  function respawnWorldLivestock() {
    const farmBuildings = deps.getFarmBuildings();
    const live = new Set(); // A second call only adds who is missing.
    for (const animal of deps.animalObjects) live.add(animal.livestockId);
    for (const entry of deps.loadWorldLivestock()) {
      const factory = LIVESTOCK_FACTORIES[entry.kind];
      if (!factory || live.has(entry.id)) continue;
      // Entries saved before barns existed have no 'barnId' property at
      // all (vs. the new stasis default of an explicit null) — treat
      // those as already-free-roaming and keep spawning them at their
      // saved spot, same as always. New-format entries only spawn when
      // actually housed in a still-existing, built barn.
      const isLegacyRoaming = !('barnId' in entry);
      let col = entry.col, row = entry.row;
      if (!isLegacyRoaming) {
        if (!entry.barnId) continue; // stasis — no world presence
        const barn = farmBuildings.find(b => b.id === entry.barnId && b.kind === 'barn' && b.stage === 'built');
        if (!barn) continue; // barn demolished/not yet built — stays in stasis until reassigned
        const spot = deps.findOpenTileNearBarn(barn);
        if (!spot) continue;
        col = spot.col; row = spot.row;
      } else if (!canSpawnAt(col, row)) {
        continue;
      }
      const animal = factory(col, row, entry.id, entry.genotype);
      if (!animal) continue;
      deps.worldObjects.set(col + ',' + row, animal);
      deps.animalObjects.add(animal);
    }
  }

  // Gestation length for a set breeding pair, in in-game days — resolved
  // hourly by tickBreedingProgress() (see GESTATION_HOURS_PER_DAY below).
  const LIVESTOCK_GESTATION_DAYS = 3;

  // A breeding-pair parent ref is { source: 'world'|'stable', id, characterId? }
  // — 'world' points into this farm's own livestock, 'stable' points into
  // a specific character's personal stable (characterId required so the
  // pair still resolves correctly even if a *different* character is the
  // one currently playing when gestation completes).
  // Only animals of one species can breed. Den-mother, wild and herd-mother
  // kinds count as their base species (the same aliasing genetics uses).
  function sameSpecies(kindA, kindB) {
    const base = kind => window.CreatureGenetics?.SPECIES_ALIAS?.[kind] || kind;
    return !!kindA && !!kindB && base(kindA) === base(kindB);
  }
  function refsEqual(a, b) {
    return !!a && !!b && a.source === b.source && a.id === b.id;
  }
  function currentCharacterId() {
    return (window.__hobunjiPlayerProfile || deps.getPlayerData())?.characterId || null;
  }
  function _loadCharacterStable(characterId) {
    try {
      const meta = JSON.parse(localStorage.getItem('hobunjiSaveMeta') || 'null');
      return (meta?.characters || []).find(c => c.id === characterId)?.stable ?? [];
    } catch { return []; }
  }
  function _saveCharacterStable(characterId, stableEntries) {
    try {
      const meta = JSON.parse(localStorage.getItem('hobunjiSaveMeta') || 'null');
      const character = (meta?.characters || []).find(entry => entry.id === characterId);
      if (!character) return;
      character.stable = stableEntries;
      localStorage.setItem('hobunjiSaveMeta', JSON.stringify(meta));
    } catch { /* A malformed legacy profile must not break the day tick. */ }
  }
  function resolveBreedingParent(ref, worldLivestock, stableCache) {
    if (!ref) return null;
    if (ref.source === 'stable') {
      const stable = stableCache?.get(ref.characterId) || _loadCharacterStable(ref.characterId);
      stableCache?.set(ref.characterId, stable);
      return stable.find(s => s.id === ref.id) || null;
    }
    return worldLivestock.find(l => l.id === ref.id) || null;
  }

  function shiftedSizeClass(sizeClass, shift) {
    const classes = ['small', 'medium', 'large']; // Existing genotype Size vocabulary.
    const index = Math.max(0, classes.indexOf(String(sizeClass || 'medium').toLowerCase()));
    return classes[Math.max(0, Math.min(classes.length - 1, index + Math.sign(shift || 0)))];
  }

  // A well-hearted pair breeds faster and throws rarer traits more often —
  // 0 hearts (average of both parents) is the slow/plain end, 5 hearts the
  // fast/lucky end. Both scale linearly off the same avgHeart input so
  // "keep them fed" reads as one consistent payoff, not two unrelated dials.
  function breedingSpeedMultiplier(avgHeart) {
    return 0.6 + (avgHeart / HEART_MAX) * 0.9; // 0.6x .. 1.5x
  }
  function breedingMutationChance(avgHeart) {
    const base = window.CreatureGenetics.MUTATION_CHANCE || 0.05;
    return Math.min(0.85,base * (1 + (avgHeart / HEART_MAX) * 2) * (window.FestivalSystem?.fortuneMultiplier?.('breedingFortune') || 1)); // Kindred Fortune increases each existing independent genetic mutation roll.
  }
  function parentHeartLevel(parent) {
    return Number.isFinite(parent?.heartLevel) ? parent.heartLevel : HEART_DEFAULT; // Stable pets/legacy records carry no heart level — treat as the neutral default rather than penalizing them as starved.
  }

  // The game's "day" only actually models its waking hours (calendar's
  // MORNING_HOUR..NIGHT_HOUR span, see CalendarSystem.getHour) — night is
  // skipped straight through by sleeping rather than simulated — so that's
  // the unit hourly breeding progress is denominated in.
  const GESTATION_HOURS_PER_DAY = 16;

  // Resolves every breeding pair's progress by `dayFraction` (a fraction
  // of one full gestation *day*, not a whole day — see the two call
  // sites: game.js's updateCalendar ticks 1/GESTATION_HOURS_PER_DAY per
  // real in-game hour crossed during normal play, so a pair's bar visibly
  // creeps forward through the day instead of only jumping once at
  // morning; sleepInBed() instead passes whatever fraction of the day's
  // waking hours sleeping skipped over, so the two paths always sum to
  // the same one-day's-worth of progress regardless of how it was spent).
  // Sped up by the parents' average heart level (see setBreedingPair's
  // {startedDay, progress: 0} bar) and completes any pair that just
  // filled, the moment it crosses 100% rather than waiting for the next
  // morning: crosses the parents' genotypes (crossOffspring, itself
  // heart-boosted toward rarer traits), spawns the offspring on an open
  // tile, and appends it to world.livestock. Pairs are consumed on
  // resolution — a farmhand must re-pair to breed again.
  function normalizeBreedingProgress(pair) {
    if (pair.progress != null && Number.isFinite(Number(pair.progress))) return Math.max(0, Number(pair.progress));
    const rawDays = Number(pair.readyDay) - Number(pair.startedDay); // Old saves used a fixed readyDay rather than hourly progress.
    const totalDays = Number.isFinite(rawDays) ? Math.max(1, rawDays) : LIVESTOCK_GESTATION_DAYS;
    const elapsed = Number(deps.calendar?.day) - Number(pair.startedDay);
    return Math.min(0.999, (Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0) / totalDays);
  }

  function tickBreedingProgress(dayFraction = 1 / GESTATION_HOURS_PER_DAY) {
    const pairs = deps._loadWorldBreedingPairs();
    if (!pairs.length || !Number.isFinite(dayFraction) || dayFraction < 0) return;
    const livestock = deps.loadWorldLivestock();
    const stableCache = new Map(); // Persists pending modifiers for stable parents too.
    const remainingPairs = [];
    let changed = false;
    for (const pair of pairs) {
      const parentA = resolveBreedingParent(pair.parentA, livestock, stableCache);
      const parentB = resolveBreedingParent(pair.parentB, livestock, stableCache);
      if (!parentA || !parentB) { changed = true; continue; } // a parent was sold/removed/stable-emptied — pair quietly lapses
      if (!sameSpecies(parentA.kind, parentB.kind)) { // Mixed pairs saved before this rule end here instead of producing young.
        changed = true;
        deps.showToast(`${parentA.name || 'An animal'} and ${parentB.name || 'its mate'} are different species — their breeding pair was ended.`, false);
        continue;
      }
      // Migrate a pre-heart-level pair (readyDay, no progress field yet)
      // to an equivalent starting progress instead of losing its head start.
      pair.progress = normalizeBreedingProgress(pair);
      const avgHeart = (parentHeartLevel(parentA) + parentHeartLevel(parentB)) / 2;
      pair.progress += (dayFraction / LIVESTOCK_GESTATION_DAYS) * breedingSpeedMultiplier(avgHeart);
      changed = true;
      if (pair.progress < 1) { remainingPairs.push(pair); continue; }
      const kind = parentA.kind;
      const childGenotype = window.CreatureGenetics.crossOffspring(parentA.genotype, parentB.genotype, kind, breedingMutationChance(avgHeart));
      const shiftA = Math.sign(Number(parentA.pendingOffspringSizeShift) || 0); // Pending one-off parent A modifier.
      const shiftB = Math.sign(Number(parentB.pendingOffspringSizeShift) || 0); // Pending one-off parent B modifier.
      const resolvedShift = shiftA && shiftB ? (shiftA === shiftB ? shiftA : 0) : (shiftA || shiftB); // Same applies once; opposites cancel.
      if (resolvedShift) childGenotype.sizeClass = shiftedSizeClass(childGenotype.sizeClass, resolvedShift); // Genetics first, authored shift second.
      if (shiftA) parentA.pendingOffspringSizeShift = 0;
      if (shiftB) parentB.pendingOffspringSizeShift = 0;
      // Newborns start in stasis just like a freshly-released crate
      // animal — the owner assigns them to a barn from the Farm tab
      // when there's room, same as any other unhoused livestock.
      const parentSource = (ref, parent) => ({
        source:ref?.source || 'world',id:ref?.id || null,characterId:ref?.characterId || null,
        genotype:parent?.genotype ? JSON.parse(JSON.stringify(parent.genotype)) : null,
      }); // Birth-time genome snapshots survive later sale/removal of either parent and keep stable ownership unambiguous.
      const offspringProvenance = {
        source:'farm-breeding',species:kind,parents:[parentSource(pair.parentA,parentA),parentSource(pair.parentB,parentB)],
        averageParentHearts:avgHeart,mutationChance:breedingMutationChance(avgHeart),
        gestationDays:LIVESTOCK_GESTATION_DAYS,birthDay:Number.isFinite(Number(deps.calendar?.day))?Number(deps.calendar.day):null,
        genomeDerivedBy:'CreatureGenetics.crossOffspring',
      }; // Persisted in the same world livestock record: no separate unscoped localStorage identity or migration.
      livestock.push({
        id: 'livestock_' + Math.random().toString(36).slice(2, 10), kind, barnId: null, troughIndex: null, releasedAt: Date.now(),
        name: window.CreatureGenetics.defaultLivestockName(kind), genotype: childGenotype,
        offspringProvenance,
        daysUntilResource: deps.LIVESTOCK_RESOURCE_DEFS[kind]?.cooldownDays ?? null, resourceReady: false,
        heartLevel: HEART_DEFAULT,
      });
      deps.showToast(`🐣 A new ${window.CreatureGenetics.defaultLivestockName(kind)} was born! It's waiting in stasis until you assign it to a barn.`, true);
    }
    if (changed) {
      deps.saveWorldLivestock(livestock);
      stableCache.forEach((entries, characterId) => _saveCharacterStable(characterId, entries));
      deps._saveWorldBreedingPairs(remainingPairs);
      invalidateBreedingFollowCache(); // Completed/expired pair bindings must not follow for another 750 ms.
    }
  }

  function clearAnimalObjects() {
    invalidateBreedingFollowCache(); // Farm swaps must never retain references to disposed animal avatars.
    deps.animalObjects.forEach(obj => {
      deps.worldObjects.delete(obj.col + ',' + obj.row);
      obj.reset && obj.reset();
    });
    deps.animalObjects.clear();
  }

  function _applyVatWorkPose(animal) {
    const pose = animal._vatWorkPose;
    if (!pose) return false;
    const group = animal.avatarRef.group; // Used to apply the editor-equivalent world matrix without decomposing away warp scale/shear.
    if (pose.group !== group) { releaseAnimalVatPose(animal); return false; }
    if (pose.session) {
      if (!pose.session.apply(pose.matrix)) { releaseAnimalVatPose(animal); return false; }
    } else {
      group.matrixAutoUpdate = false;
      group.matrix.copy(pose.matrix);
      group.matrixWorldNeedsUpdate = true;
    }
    group.visible = true;
    return true;
  }

  // Temporarily pins the livestock assigned to a vat to its authored stomp
  // anchor. The animal keeps its logical farm tile/home untouched; only its
  // rendered body moves, then normal wandering resumes when the batch ends.
  // This deliberately mirrors furniture-avatar-author's hierarchy exactly:
  // stomp target * inverse(scaled shoulderGrip) * Small size scale. Keeping
  // the result as one matrix also preserves the vat's non-uniform stomp scale
  // instead of decomposing it into a drifting world-space position.
  function findAnimal(predicate) {
    for (const item of deps.animalObjects) if (predicate(item)) return item; // Searches the live Set directly instead of spreading it into a throwaway array first.
    return undefined;
  }

  function setVatWorkerPose(vatId, targetMatrix, anchorName = 'shoulderGrip') {
    if (!targetMatrix) return null;
    let animal = findAnimal(item => item._vatWorkPose?.vatId === vatId);
    let rec = animal?._vatWorkRecord;
    if (!animal) {
      const livestock = deps.loadWorldLivestock(); // Reuse the existing worker lookup; family and livestock share precedence.
      const worker = window.DewVats?.assignedWorkerForVat?.(vatId, livestock);
      if (worker?.external) {
        if (worker.familyWorker) return window.RomanceFamily?.setVatWorkerPose?.(vatId, targetMatrix, worker) || null;
        window.RomanceFamily?.clearVatWorkerPose?.(vatId);
        return null;
      }
      window.RomanceFamily?.clearVatWorkerPose?.(vatId);
      rec = worker || livestock.find(item => item.assignedVatId === vatId);
      animal = rec && findAnimal(item => item.livestockId === rec.id);
    }
    if (!rec || !animal) return null;
    if (window.DewVats?.vatCanAccept?.(rec.kind, rec.genotype) !== true) {
      clearVatWorkerPose(vatId);
      return null;
    }
    // The grip/size alignment only depends on this animal's kind/genotype/anchor,
    // which cannot change while a single vat batch runs (typically 12s+ at 60fps),
    // so it's computed once per job and reused instead of rebuilding two Matrix4s
    // (plus a Quaternion/Euler/two Vector3s) on every animation frame.
    let staticPose = animal._vatWorkStatic;
    if (!staticPose || staticPose.anchorName !== anchorName) {
      const grip = deps.creatureAttachmentAnchor(rec.kind, anchorName, rec.genotype);
      if (!grip) return null;
      const sizeScale = window.CreatureGenetics.creatureSizeScale(rec.kind, rec.genotype); // Used to mirror the editor's Small sizeRoot scale in the final pose matrix.
      const gripRotation = grip.rotationDeg || {};
      const gripQuaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(
        (gripRotation.x || 0) * Math.PI / 180,
        (gripRotation.y || 0) * Math.PI / 180,
        (gripRotation.z || 0) * Math.PI / 180,
        'XYZ'));
      const scaledGrip = new THREE.Vector3((grip.x || 0) * sizeScale.x, (grip.y || 0) * sizeScale.y, grip.z || 0); // Used as the editor-equivalent attachment position after size scaling.
      const gripMatrix = new THREE.Matrix4().compose(scaledGrip, gripQuaternion, new THREE.Vector3(1, 1, 1)).invert(); // Used to align shoulderGrip exactly onto the animated stomp point.
      const sizeMatrix = new THREE.Matrix4().makeScale(sizeScale.x, sizeScale.y, 1); // Used after grip alignment just like the editor's child sizeRoot.
      staticPose = { anchorName, gripMatrix, sizeMatrix };
      animal._vatWorkStatic = staticPose;
    }
    const group = animal.avatarRef.group;
    let pose = animal._vatWorkPose; // Reuse the full authored matrix and claim across a batch.
    if (pose && (pose.group !== group || pose.vatId !== vatId)) { releaseAnimalVatPose(animal); pose = null; }
    if (!pose) {
      const compositor = window.ActorRigCompositor;
      const session = compositor?.createMatrixSession(group, 'livestock-vat');
      if (compositor && !session) { delete animal._vatWorkStatic; return null; }
      const poseMatrix = targetMatrix.clone().multiply(staticPose.gripMatrix).multiply(staticPose.sizeMatrix);
      pose = animal._vatWorkPose = { vatId, group, session, matrix: poseMatrix,
        previousVisible: group.visible, previousMatrixAutoUpdate: group.matrixAutoUpdate,
        release: () => releaseAnimalVatPose(animal) };
      group.addEventListener?.('removed', pose.release);
    } else pose.matrix.copy(targetMatrix).multiply(staticPose.gripMatrix).multiply(staticPose.sizeMatrix);
    if (!_applyVatWorkPose(animal)) return null;
    animal._vatWorkRecord = rec; // Used to avoid reparsing livestock storage on every animation frame.
    return rec;
  }

  function releaseAnimalVatPose(animal) {
    const pose = animal._vatWorkPose;
    if (!pose) return;
    const group = pose.group; // Release the original group, not a replacement avatar.
    delete animal._vatWorkPose;
    group.removeEventListener?.('removed', pose.release);
    group.visible = pose.previousVisible !== false;
    if (pose.session) pose.session.release();
    else {
      group.matrixAutoUpdate = pose.previousMatrixAutoUpdate !== false;
      if (group.matrixAutoUpdate) group.updateMatrix();
      group.matrixWorldNeedsUpdate = true;
    }
    delete animal._vatWorkRecord;
    delete animal._vatWorkStatic;
  }

  function clearVatWorkerPose(vatId) {
    window.RomanceFamily?.clearVatWorkerPose?.(vatId);
    for (const animal of deps.animalObjects) {
      if (animal._vatWorkPose?.vatId === vatId) releaseAnimalVatPose(animal);
    }
  }

  function farmAnimalVoiceActor(animal) {
    // Stable scheduler identity; live position and area are refreshed each rendered frame.
    const actor = animal._voiceActor || (animal._voiceActor = {
      id: `farm-voice:${animal.livestockId || animal.id}`,
      creatureKey: animal.animalKey,
      health: 1,
      state: 'idle',
    });
    const tilePx = Number(deps.TILE) || 1; // Converts farm tile coordinates into AudioSystem pixel-space coordinates.
    actor.creatureKey = animal.animalKey;
    actor.genotype = animal.genotype || null;
    actor.avatarRef = animal.avatarRef || null; // Lets AudioSystem sample the live sprite group's world height for elevation-aware spatial audio.
    actor.areaId = deps.getCurrentArea?.() || window.GridTileAccessors?.getCurrentArea?.() || null;
    actor.x = Number(animal.wx) * tilePx;
    actor.y = Number(animal.wz) * tilePx;
    actor.wy = Number(animal.wy) || 0;
    actor.health = 1;
    actor.state = 'idle';
    return actor;
  }

  function updateAnimalMeshes(dt) {
    // .tick() drives wander/barn-homing steps (throttled internally via
    // each animal's own tickCounter); .update(dt) is the continuous
    // position/rotation lerp toward wherever tick() last moved it. One
    // loadWorldLivestock() read for the whole frame rather than one per
    // animal per tick -- in-place mutations (e.g. a dew drop resetting
    // rec.dewReady) stay visible to every other animal in this same pass
    // since it's the same array reference, and saveWorldLivestock still
    // persists it for real, so this is purely a read-dedup, not a
    // staleness risk.
    deps.setWorldLivestockFrameCache(deps.loadWorldLivestock());
    for (const animal of deps.animalObjects) {
      animal.tick && animal.tick(dt);
      animal.update(dt);
      // Out pulling a wagon (js/vehicles/wagon-garage.js): not on the farm as well.
      const away = !!window.WagonGarage?.isHitched(animal.livestockId);
      if (away || animal._wagonAway) {
        animal._wagonAway = away;
        const shown = !away && !animal._barnHome;
        if (animal.avatarRef?.group) animal.avatarRef.group.visible = shown;
        if (animal.groundShadow) animal.groundShadow.visible = shown;
      }
      const frozen = !!(animal._vatWorkPose || animal._harvestFrozen || animal._dialogueFrozen);
      window.AnimalVocalizations?.tickCreature?.(farmAnimalVoiceActor(animal), dt, { allowPassive: !frozen });
    }
    deps.setWorldLivestockFrameCache(null);
  }

  function offspringProvenanceFor(livestockId) {
    const entry = deps?.loadWorldLivestock?.()?.find?.(animal=>animal.id===livestockId)
      || deps?.getStable?.()?.find?.(animal=>animal.id===livestockId); // An animal sold or gifted from the world farm carries its genealogy to the new owner's personal stable.
    const data = entry?.offspringProvenance; // Read-only mobile inspect of an actual saved birth, never one inferred from its species.
    return data?.source === 'farm-breeding' ? JSON.parse(JSON.stringify(data)) : null;
  }

  window.FarmAnimals = {
    setHerdFollowed, followTo, removeLive,
    petAnimal, renameLivestock, takeReadyResource, receiveResource,
    recordsOf: ids => deps.loadWorldLivestock().filter(record => ids.includes(record.id)),
    offspringProvenanceFor,
    init,
    aimedAnimal,
    canSpawnAt,
    queueItemGenotype,
    addFromItem,
    assignToBarn,
    unassignFromBarn,
    assignToTrough,
    depositFeedToTrough,
    withdrawFeedFromTrough,
    ensureBarnTroughs: _ensureBarnTroughs,
    dietFor,
    feedKeysForDiet,
    tickResources,
    tickHearts,
    livestockStatus, familyJobs, inactiveWorkSite, applyFamilyJob, stageInactiveLivestockJobs, applyInactiveTroughChanges, onInactiveHouseholdHour, inactiveLivestockDebug: () => lastInactiveLivestock,
    isHarvesting,
    updateHarvestInteraction,
    addToStable,
    administerBreedingPotion,
    administerFertilityPotion,
    invalidateBreedingFollowCache,
    breedingFollowDebug: () => ({ followers: [...breedingFollowerMap()].map(([followerId, leader]) => ({ followerId, leaderId: leader.livestockId })) }), // Mobile farm-layout debug reads pair movement bindings without DevTools.
    respawnWorldLivestock,
    refsEqual,
    sameSpecies,
    currentCharacterId,
    resolveBreedingParent,
    shiftedSizeClass,
    tickBreedingProgress,
    GESTATION_HOURS_PER_DAY,
    clearAnimalObjects,
    updateAnimalMeshes,
    refreshGenotypeAvatar: (avatarRef, kind, genotype, frame = 'idle', blinkShut = false) =>
      _applyGenotypeCompositeTexture(avatarRef, kind, frame, genotype, blinkShut), // Dev Companion reuses the live farm/wild texture residency and both mirrored sprite planes.
    setVatWorkerPose,
    clearVatWorkerPose,
    GESTATION_DAYS: LIVESTOCK_GESTATION_DAYS,
    HEART_MAX,
    HEART_STEP,
    HEART_DEFAULT,
    TROUGH_CAPACITY,
  };
})();
