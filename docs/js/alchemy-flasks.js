// Aimed splash flasks. AlchemySystem owns recipe gameplay and RangedWeapons owns
// flight and collision (the thrown-weapon model); this module owns aim state,
// presentation, the splash at the contact point, and exactly-once consumption.
(() => {
  'use strict';

  let deps = null; // Runtime/Three/inventory adapters injected by game.js.
  let aimState = null; // {itemKey,payload,definition,targetX,targetY,phase,releaseT}.
  const FLASK_CHARGES = Object.freeze({max:6,rechargeS:8}); // Shared by every player throwing-flask recipe and potency.
  let chargeOwner = null, flaskCharges = FLASK_CHARGES.max, flaskRecharge = 0; // Transient character-owned simulation timer.
  let renderedCharge = -1, renderedLevel = -1; // Publish only changed percentages/counts, never rebuild inventory for the timer.
  function syncChargeOwner() {
    const owner = deps?.getGearInventory?.() || deps?.getPlayer?.() || null;
    if (owner === chargeOwner) return;
    const previousOwner=chargeOwner; // Distinguish an initial bind from a real character/world change.
    chargeOwner = owner; flaskCharges = FLASK_CHARGES.max; flaskRecharge = 0;
    if(previousOwner){
      // The player object and map ID can be reused by another character; never resolve an old airborne flask against the new character.
      while(projectiles.length)disposeProjectile(projectiles.pop());
      while(projectileTrails.length)disposeProjectileTrail(projectileTrails.pop());
      while(impactEffects.length)disposeImpactEffect(impactEffects.pop());
      hasDelayedDrops=false;
      lastHolsterThrow=null;
      lastImpact=null;
    }
    // Do not restore an old character's equipment into the newly loaded record.
    const previousQuick=quickFlask, wasReleased=aimState?.phase==='recovering'; // Old character's launched shot remains spent.
    quickFlask=null;
    if (aimState) cancelAim('character-changed');
    previousQuick?.onFinish?.({reason:'character-changed',ok:wasReleased,restored:false,priorSlot:previousQuick.priorSlot});
  }
  function chargeStatus() {
    syncChargeOwner();
    return {charges:flaskCharges,maxCharges:FLASK_CHARGES.max,
      rechargeSeconds:flaskCharges === FLASK_CHARGES.max ? 0 : Math.max(0,FLASK_CHARGES.rechargeS-flaskRecharge),
      rechargeProgress:flaskCharges === FLASK_CHARGES.max ? 1 : flaskRecharge/FLASK_CHARGES.rechargeS};
  }
  function chargeDisplayCode() {
    return flaskCharges*101+Math.min(99,Math.floor(100*flaskRecharge/FLASK_CHARGES.rechargeS));
  }
  function applyChargeStyle(style){
    if(!style?.setProperty)return;
    const charging=flaskCharges<FLASK_CHARGES.max;
    style.setProperty('--flask-charge-level',(charging?chargeDisplayCode()%101:0)+'%');
    style.setProperty('--flask-charge-visible',charging?'1':'0');
    style.setProperty('--flask-charge-fraction','"'+flaskCharges+'/'+FLASK_CHARGES.max+'"');
  }
  function publishChargeUI() {
    const charging = flaskCharges < FLASK_CHARGES.max;
    const level = charging ? Math.min(99,Math.floor(100*flaskRecharge/FLASK_CHARGES.rechargeS)) : 0;
    if (renderedCharge === flaskCharges && renderedLevel === level) return;
    const styles=deps?.getFlaskChargeStyles?.() || (typeof document!=='undefined'?[document.documentElement?.style]:[]);
    // Even when no UI is visible, remember the published state; newly opened views initialize themselves.
    // Scope inherited variables to the actual inventory/arc roots in the game.
    for(const style of styles){
      if(!style?.setProperty)continue;
      if (renderedLevel !== level) style.setProperty('--flask-charge-level',level+'%');
      if (renderedCharge !== flaskCharges) {
        style.setProperty('--flask-charge-visible',charging ? '1' : '0');
        style.setProperty('--flask-charge-fraction','"'+flaskCharges+'/'+FLASK_CHARGES.max+'"');
      }
    }
    renderedCharge = flaskCharges; renderedLevel = level;
  }
  function tickCharges(dt) {
    syncChargeOwner();
    const wasEmpty = flaskCharges === 0;
    if (flaskCharges < FLASK_CHARGES.max) {
      flaskRecharge += dt;
      while (flaskCharges < FLASK_CHARGES.max && flaskRecharge + 1e-9 >= FLASK_CHARGES.rechargeS) {
        flaskCharges++; flaskRecharge = Math.max(0,flaskRecharge-FLASK_CHARGES.rechargeS);
      }
      if (flaskCharges === FLASK_CHARGES.max) flaskRecharge = 0;
    }
    publishChargeUI();
    if (wasEmpty && flaskCharges > 0) deps?.refreshActionBar?.();
  }
  function isThrowingFlask(itemKey) {
    const A = window.AlchemySystem;
    const payload = A?.POTION_ITEMS?.[itemKey] || A?.parseBrewedItemKey?.(itemKey);
    return A?.RECIPE_DEFS?.[payload?.recipeId]?.useMode === 'throw';
  }
  let quickFlask = null; // Owns only an arch-selected flask's temporary combat-slot handoff.
  const projectiles = []; // Active deterministic hand-to-ground flask flights.
  let hasDelayedDrops = false; // Only frames with a reserved holster drop need a release prepass.
  let targetRing = null; // Green ground ring shown only while aiming/releasing.
  let lastImpact = null; // Mobile-accessible impact diagnostic snapshot.
  let lastSfxCue = null; // Mobile-accessible proof that a decoupled sound cue fired.
  let lastNpcThrow = null; // Used by mobile diagnostics to inspect the most recent infinite-use enemy/NPC flask launch.
  const MAX_THROW_RADIUS_TILES = 14; // Shoulder-view interaction-ray range around the player.
  const INTERACTION_RAY_MAX_DISTANCE = 36; // World-unit terrain sampling limit used by shoulder aim.
  const INTERACTION_RAY_STEP = 0.22; // Fine enough to catch narrow raised terrain without per-frame mesh raycasts.
  const PROJECTILE_MIN_TRAVEL_S = 0.42; // Near throws remain responsive.
  const PROJECTILE_MAX_TRAVEL_S = 0.9; // Distant throws remain readable without feeling sluggish.
  const RELEASE_DELAY_S = 0.28; // Authored windup→strike release point.
  // Paces the holster drop and the landing cue fallback.
  function flightDuration(distanceTiles){
    return Math.min(PROJECTILE_MAX_TRAVEL_S,Math.max(PROJECTILE_MIN_TRAVEL_S,
      PROJECTILE_MIN_TRAVEL_S+Math.max(0,Number(distanceTiles)||0)*.034));
  }
  function groundDropPosition(origin,target,ratio){
    const t=Math.max(0,Math.min(1,Number(ratio)||0)); // A feet-targeted holster throw never arcs upward into overhead cover.
    return {x:origin.x+(target.x-origin.x)*t,y:origin.y+(target.y-origin.y)*t,z:origin.z+(target.z-origin.z)*t};
  }
  const LANDING_SHADOW_TERRAIN_STEPS = 8; // The shadow re-drapes over the terrain this many times per flight rather than every frame.
  const LANDING_SHADOW_MIN_OPACITY = 0.75; // The shared character-shadow opacity (~0.28) is too faint for a telegraph the player must read mid-fight.
  const LANDING_SHADOW_FADE_IN_S = 0.12; // Ground cue appears almost immediately at release, independent of flight length.
  const impactEffects = []; // Bounded, module-owned Three.js splash presentations.
  const projectileTrails = []; // Short luminous motes shed by active flask projectiles.
  const SFX_CUES = Object.freeze({ // Semantic placeholders; audio assets are intentionally configured outside this module.
    aimStart: 'flask_aim_start',
    release: 'flask_throw_release',
    impact: 'flask_impact',
  });

  function init(injectedDeps = {}) {
    deps = injectedDeps; // Used by every later render/gameplay operation.
    syncChargeOwner(); publishChargeUI();
    window.PersistentGroundFire?.init?.(injectedDeps); // Shared entity query and scene adapter, without a second game.js dependency bag.
  }

  function heldPayload() {
    const itemKey = deps?.getSelectedItemKey?.(); // Current ordinary held item.
    const payload = window.AlchemySystem?.POTION_ITEMS?.[itemKey] || window.AlchemySystem?.parseBrewedItemKey?.(itemKey); // Stored recipe/potency.
    const definition = payload && window.AlchemySystem?.RECIPE_DEFS?.[payload.recipeId]; // Explicit use-mode source.
    return itemKey && definition?.useMode === 'throw' && (deps?.inventory?.[itemKey] || 0) > 0 ? { itemKey, payload, definition } : null;
  }

  function selectQuickFlask(itemKey, onFinish) {
    const A = window.AlchemySystem; // Exact potency key must refer to an owned throwable.
    const payload = A?.POTION_ITEMS?.[itemKey] || A?.parseBrewedItemKey?.(itemKey);
    if (chargeStatus().charges <= 0 || quickFlask || aimState || A?.RECIPE_DEFS?.[payload?.recipeId]?.useMode !== 'throw'
        || !(deps?.inventory?.[itemKey] > 0)) return false;
    const priorSlot = deps.equipQuickFlask?.(itemKey); // Game's own inventory and equipment transition.
    if (!priorSlot) return false;
    quickFlask = { itemKey, priorSlot, area: deps.getCurrentArea?.(), selection:deps.getEquipmentSelectionToken?.(), selectedAt: Date.now(), onFinish };
    return true;
  }

  function ownsQuickSelection() {
    return !!quickFlask && (typeof deps.getEquipmentSelectionToken!=='function'||quickFlask.selection===deps.getEquipmentSelectionToken());
  }
  function quickFlaskCurrent() {
    return ownsQuickSelection() && deps.getSelectedItemKey?.() === quickFlask.itemKey;
  }

  function quickFlaskInterrupted() {
    return !!quickFlask && (quickFlask.area !== deps.getCurrentArea?.()
      || !ownsQuickSelection() || deps.canContinueQuickFlask?.() === false
      || (aimState?.phase !== 'recovering' && (!quickFlaskCurrent() || !(deps.inventory?.[quickFlask.itemKey] > 0))));
  }

  function finishQuickFlask(reason, released = false) {
    const session = quickFlask; // Capture before restoring equipment; callbacks cannot replay this session.
    if (!session) return false;
    // A native selection epoch survives a disappearing/reordered inventory stack. Explicit manual selection changes do not.
    const ownsSelection = ownsQuickSelection() && (typeof deps.getEquipmentSelectionToken==='function'||released||quickFlaskCurrent());
    quickFlask = null;
    const restored = ownsSelection && deps.restoreQuickFlask?.(session.priorSlot) === true;
    session.onFinish?.({ reason, ok: released, restored, priorSlot: session.priorSlot });
    return true;
  }

  function cancelQuickFlask(reason = 'cancelled') {
    if (!quickFlask) return false;
    if (aimState) return cancelAim(reason);
    return finishQuickFlask(reason);
  }

  function quickSelectionSnapshot() {
    if (!quickFlask) return null;
    const { itemKey, priorSlot, area, selectedAt } = quickFlask; // Plain diagnostics, never expose the callback.
    return { itemKey, priorSlot, area, selectedAt };
  }

  const RANGED_FLASK_SLOT_COUNT = 4; // Character gear loadout size; stores recipe IDs, not volatile potency stacks.
  let lastRangedThrow = null; // Mobile diagnostic for the ranged combat-input path.
  let lastHolsterThrow = null; // Mobile diagnostic for the random feet-targeted tactic.
  function ownedRangedFlasks() {
    const A = window.AlchemySystem; // Resolve live inventory only when opening/configuring/throwing, not on each frame.
    const byRecipe = new Map();
    // Do not run the contextual healing/cure recommendation pipeline just to resolve a throwable.
    // An unrelated obsolete recipe or restorative state must not prevent a valid flask from being drawn.
    for (const itemKey of Object.keys(deps?.inventory || {})) {
      if (!(deps.inventory[itemKey] > 0)) continue;
      const payload = A?.POTION_ITEMS?.[itemKey] || A?.parseBrewedItemKey?.(itemKey);
      const definition = A?.RECIPE_DEFS?.[payload?.recipeId];
      if (definition?.useMode !== 'throw') continue;
      const prior = byRecipe.get(payload.recipeId);
      if (!prior || (Number(payload.potencyTier)||0) > (Number(prior.payload.potencyTier)||0)) byRecipe.set(payload.recipeId, { itemKey, payload, definition });
    }
    return byRecipe;
  }
  function rangedLoadout() {
    const gear = deps?.getGearInventory?.(); // Character-scoped record shared with other gear loadouts.
    const slots = Array.from({length:RANGED_FLASK_SLOT_COUNT}, (_, i) => {
      const id = gear?.rangedFlaskLoadout?.[i];
      return window.AlchemySystem?.RECIPE_DEFS?.[id]?.useMode === 'throw' ? id : null;
    });
    const selected = Number.isInteger(gear?.rangedFlaskSelected) && gear.rangedFlaskSelected >= 0 && gear.rangedFlaskSelected < RANGED_FLASK_SLOT_COUNT ? gear.rangedFlaskSelected : 0;
    return {slots, selected};
  }
  function assignRangedFlask(index, recipeId) {
    const gear = deps?.getGearInventory?.();
    if (!gear || !Number.isInteger(index) || index < 0 || index >= RANGED_FLASK_SLOT_COUNT) return false;
    if (recipeId !== null && !ownedRangedFlasks().has(recipeId)) return false;
    const {slots, selected} = rangedLoadout();
    // A recipe occupies only one slot; moving it clears the previous slot.
    if (recipeId !== null) for (let i=0;i<slots.length;i++) if (slots[i] === recipeId) slots[i] = null;
    slots[index] = recipeId;
    gear.rangedFlaskLoadout = slots;
    gear.rangedFlaskSelected = slots[selected] ? selected : Math.max(0, slots.findIndex(Boolean));
    deps.saveGearInventory?.();
    return true;
  }
  function selectRangedFlask(index) {
    const gear = deps?.getGearInventory?.();
    const {slots} = rangedLoadout();
    if (!gear || !Number.isInteger(index) || !slots[index]) return false;
    gear.rangedFlaskSelected = index;
    deps.saveGearInventory?.();
    return true;
  }
  function rangedFlaskEntries() {
    const {slots, selected} = rangedLoadout();
    const owned = ownedRangedFlasks();
    return slots.map((recipeId,index) => {
      const entry = owned.get(recipeId);
      const definition = window.AlchemySystem?.RECIPE_DEFS?.[recipeId];
      return {id:'flask-slot-'+index, icon:definition?.icon || '🫙', label:definition ? definition.label + ' ×' + (entry ? deps.inventory[entry.itemKey] : 0) : 'Empty slot '+(index+1), active:index===selected, disabled:!entry, flaskCharge:!!definition, onSelect:()=>selectRangedFlask(index)};
    });
  }
  function renderRangedFlaskLoadout(parent) {
    if (!parent || !deps?.getGearInventory?.()) return;
    const panel = document.createElement('section'); // Rebuilt only when the equipment menu is rebuilt or a flask slot changes.
    panel.className = 'gear-flask-loadout';
    const heading = document.createElement('h3');
    heading.className = 'gear-loadout-heading';
    heading.textContent = 'Flask Loadout';
    panel.appendChild(heading);
    function render() {
      while (panel.children.length > 1) panel.lastChild.remove();
      const {slots, selected} = rangedLoadout();
      const owned = ownedRangedFlasks();
      slots.forEach((recipeId,index) => {
        const row = document.createElement('label');
        row.className = 'gear-flask-slot';
        const slotLabel=document.createElement('span'); // Stable short slot label keeps the select aligned in the narrow summary rail.
        slotLabel.textContent=String(index+1)+(index===selected?' •':'');
        slotLabel.title='Slot '+(index+1)+(index===selected?' (selected)':'');
        row.appendChild(slotLabel);
        const select = document.createElement('select');
        select.setAttribute('aria-label','Flask slot '+(index+1));
        const empty = document.createElement('option');
        empty.value = ''; empty.textContent = 'Empty'; select.appendChild(empty);
        const choices = new Set([...owned.keys(), ...(recipeId ? [recipeId] : [])]);
        for (const id of choices) {
          const option = document.createElement('option');
          option.value = id;
          option.textContent = window.AlchemySystem.RECIPE_DEFS[id].label + (owned.has(id) ? '' : ' (out of stock)');
          select.appendChild(option);
        }
        select.value = recipeId || '';
        select.addEventListener('change',()=>{ assignRangedFlask(index,select.value || null); render(); });
        row.appendChild(select);
        panel.appendChild(row);
      });
    }
    render();
    parent.appendChild(panel);
  }
  let lastRangedAttempt = null; // Rejected taps never overwrite the current throw's outcome.
  let lastRangedInput = null; // Distinguishes an undelivered input from a rejected flask or an interrupted throw.
  function recordRangedInput(source,phase,reason) {
    lastRangedInput={source,phase,reason,at:Date.now()};
  }
  function rejectRangedFlask(reason) {
    lastRangedAttempt = {ok:false,reason,at:Date.now()};
    return false;
  }
  function throwSelectedRangedFlask() {
    syncChargeOwner();
    if (flaskCharges <= 0) return rejectRangedFlask('no-charge');
    if (aimState || quickFlask) return rejectRangedFlask('flask-already-active');
    if (deps?.canThrowRangedFlask?.() !== true) return rejectRangedFlask('action-blocked');
    const {slots, selected} = rangedLoadout();
    if (!slots[selected]) return rejectRangedFlask('empty-selected-slot');
    const entry = ownedRangedFlasks().get(slots[selected]);
    const player = deps.getPlayer?.();
    if (!entry) return rejectRangedFlask('selected-flask-out-of-stock');
    if (!player) return rejectRangedFlask('player-unavailable');
    const record = {recipeId:entry.payload.recipeId,itemKey:entry.itemKey,ok:null,phase:'drawing',at:Date.now()}; // Mobile diagnostic follows the actual release, not the initial input.
    if (!selectQuickFlask(entry.itemKey, result => {
      const wasWindup=lastRangedThrow?.phase==='windup'&&lastRangedThrow.at===record.at; // Synchronous draw failures already have input feedback.
      lastRangedThrow = {...record,ok:result.ok,phase:result.ok?'released':'cancelled',reason:result.reason,restored:result.restored};
      if(wasWindup&&!result.ok && result.reason!=='character-changed')deps?.onRangedFlaskCancelled?.(result.reason);
    })) return rejectRangedFlask('equipment-handoff-rejected');
    lastRangedThrow = record;
    // Draw the real inventory bottle and reuse the authored held-item throw pose.
    // The quick-flask owner restores the original combat slot on launch or cancellation.
    if (!beginAim(true)) { cancelQuickFlask('ranged-flask-draw-failed'); return rejectRangedFlask('draw-failed'); }
    const angle = deps.getAimAngle?.() ?? (Number(player.angle) || 0);
    const tile = deps.TILE || 64;
    aimState.requestedX=player.x+Math.cos(angle)*MAX_THROW_RADIUS_TILES*tile;
    aimState.requestedY=player.y+Math.sin(angle)*MAX_THROW_RADIUS_TILES*tile;
    if (!confirmThrow()) { cancelQuickFlask('ranged-flask-release-failed'); return rejectRangedFlask('release-failed'); }
    lastRangedThrow = {...record,phase:'windup'};
    lastRangedAttempt = {ok:true,reason:'windup',at:Date.now()};
    return true;
  }

  function clampTarget(worldX, worldY) {
    const player = deps?.getPlayer?.(); // Throw-radius origin.
    const tile = deps?.TILE || 64; // World-pixel to tile conversion.
    const dx = Number(worldX) - Number(player?.x || 0); // Requested X offset in world pixels.
    const dy = Number(worldY) - Number(player?.y || 0); // Requested Y offset in world pixels.
    const distance = Math.hypot(dx, dy); // Used to clamp without changing direction.
    const maxDistance = MAX_THROW_RADIUS_TILES * tile; // Authored maximum throw radius.
    const scale = distance > maxDistance ? maxDistance / distance : 1; // Clamp ratio.
    return { x: Number(player?.x || 0) + dx * scale, y: Number(player?.y || 0) + dy * scale };
  }

  function emitSfx(cue, context = {}) {
    const cueId = SFX_CUES[cue]; // Stable semantic ID later mapped to a real asset by game/audio config.
    if (!cueId) return false;
    const detail = { cue, cueId, ...context }; // Shared payload for the injected adapter and optional event listeners.
    lastSfxCue = { ...detail, at: performance.now() };
    deps?.emitSfxCue?.(detail);
    document.dispatchEvent(new CustomEvent('hobunji-flask-sfx', { detail }));
    return true;
  }

  function shoulderViewActive() {
    const injected = deps?.isShoulderView?.(); // Preferred explicit runtime adapter when one is provided.
    return injected == null ? window.__hobunjiFurnitureDebug?.camState?.mode === 'shoulderSurf' : !!injected; // Existing camera diagnostic keeps the module independent from game.js state.
  }

  function interactionRayGroundTarget(exact = false) {
    if (!aimState || aimState.phase !== 'aim') return null;
    const ray = deps.getPlayerInteractionRay?.() || window.__hitboxDebug?.interactionRay; // Same centered ray used by shoulder-view world interaction and its debug overlay.
    if (!ray?.origin || !ray?.direction) return null;
    const tileSize = deps.TILE || 64; // Convert the exact surface point to the legacy horizontal pixel fields.
    const hit = window.ThrowCoverTrajectory?.surfaceTarget?.(ray, heldThrowOrigin(), MAX_THROW_RADIUS_TILES, exact);
    if (hit) return {x:hit.x*tileSize,y:hit.z*tileSize,height:hit.y};
    if (!shoulderViewActive()) return null; // Keep legacy cursor targeting if no physical surface is available.
    const origin = ray.origin; // Three.js world units.
    const direction = ray.direction; // Expected normalized Three.js direction.
    const horizontalLength = Math.hypot(Number(direction.x) || 0, Number(direction.z) || 0); // Used by the horizon fallback.
    if (horizontalLength < 0.0001) return null;
    let previous = null; // Previous above-ground sample used to refine the crossing.
    for (let distance = 0; distance <= INTERACTION_RAY_MAX_DISTANCE; distance += INTERACTION_RAY_STEP) {
      const x = Number(origin.x) + Number(direction.x) * distance; // Current ray sample in tile/world units.
      const z = Number(origin.z) + Number(direction.z) * distance; // Current ray sample in tile/world units.
      const rayY = Number(origin.y) + Number(direction.y) * distance; // Current ray height.
      const groundY = Number(deps.getGroundYAtWorld?.(x, z) ?? deps.getGroundY?.(x * (deps.TILE || 64), z * (deps.TILE || 64))); // Terrain adapter when available; current player surface is the safe flat-plane fallback.
      if (!Number.isFinite(groundY)) continue;
      if (rayY <= groundY + 0.035 && previous?.above) {
        const previousGap = Math.max(0, previous.rayY - previous.groundY); // Refines the coarse march at the surface crossing.
        const currentGap = Math.max(0, groundY - rayY); // Refines the coarse march at the surface crossing.
        const ratio = previousGap + currentGap > 0 ? previousGap / (previousGap + currentGap) : 1;
        return clampTarget((previous.x + (x - previous.x) * ratio) * (deps.TILE || 64), (previous.z + (z - previous.z) * ratio) * (deps.TILE || 64));
      }
      previous = { x, z, rayY, groundY, above: rayY > groundY + 0.035 };
    }
    // No surface under the ray (level or above the horizon): lob along the camera ray.
    const player = deps.getPlayer?.();
    const tile = deps.TILE || 64;
    const reach = Math.min(INTERACTION_RAY_MAX_DISTANCE, MAX_THROW_RADIUS_TILES / horizontalLength);
    const x = Number(origin.x) + Number(direction.x) * reach, z = Number(origin.z) + Number(direction.z) * reach;
    if (!player) return null;
    return { x: x * tile, y: z * tile, height: Number(origin.y) + Number(direction.y) * reach };
  }

  function heldThrowOrigin() {
    const tile = deps?.TILE || 64; // Converts the player-held world socket into the same world units as the throw arc.
    const held = deps?.getHeldWorldPosition?.();
    if (held && [held.x, held.y, held.z].every(Number.isFinite)) return held;
    const player = deps?.getPlayer?.();
    const x = Number(player?.x || 0) / tile, z = Number(player?.y || 0) / tile;
    return { x, y:groundAt(x, z) + 1.05, z }; // NPC-compatible fallback used before the held avatar is ready.
  }

  // Launch direction from the hand toward a requested aim point (tile units in, world units out).
  function launchDirection(origin, worldX, worldY, height = null, ray = null) {
    const tile = deps?.TILE || 64;
    const x = worldX / tile, z = worldY / tile, ground = groundAt(x, z);
    // A ground aim is raised to where the swept bottle actually touches down, so it is not short.
    const y = Number.isFinite(height) && height - ground > .2 ? height : ground + .2;
    return window.RangedWeapons?.thrownAimDirection?.(origin, {x,y,z}, ray) || null;
  }

  function predictedImpact(origin, direction, owner, team, area, actors) {
    return window.RangedWeapons?.predictThrownFlight?.({origin,direction,owner,team,areaId:area}, {actors}) || null;
  }

  function setAimTarget(worldX, worldY, height = null, exact = false) {
    if (!aimState) return false;
    const requested = Number.isFinite(height) ? {x:worldX,y:worldY} : clampTarget(worldX, worldY);
    const origin = heldThrowOrigin();
    const previous = aimState.aimSample;
    const now = performance.now();
    aimState.requestedHeight = height;
    aimState.requestedX = requested.x;
    aimState.requestedY = requested.y;
    // Reuse short-lived preview results while the camera and throw socket are still.
    if (!exact && previous && previous.height === height && now - previous.at < 120
      && Math.hypot(previous.x - requested.x, previous.y - requested.y) < 2
      && Math.hypot(previous.origin.x - origin.x, previous.origin.y - origin.y, previous.origin.z - origin.z) < 0.04) return true;
    const ray = shoulderViewActive() ? deps.getPlayerInteractionRay?.() || window.__hitboxDebug?.interactionRay : null;
    const direction = launchDirection(origin, requested.x, requested.y, height, ray);
    const hit = direction && predictedImpact(origin, direction, deps.getPlayer?.(), 'player', aimState.area, true);
    const tile = deps.TILE || 64;
    aimState.direction = direction;
    aimState.targetX = hit ? hit.point.x * tile : requested.x;
    aimState.targetY = hit ? hit.point.z * tile : requested.y;
    aimState.targetHeight = hit ? hit.point.y : height;
    aimState.contactKind = hit?.kind || null;
    aimState.aimSample = { height, x:requested.x, y:requested.y, origin:{x:origin.x,y:origin.y,z:origin.z}, at:now };
    return true;
  }

  function syncShoulderRayTarget(exact = false) {
    if (!aimState || aimState.phase !== 'aim') return false;
    const now = performance.now(); // Bound expensive surface/trajectory scans while aiming, matching physical Burden polling.
    const hasSurfaceAuthority = !!window.HobunjiRangedCameraFocus?.firstSurfacePoint;
    if (hasSurfaceAuthority && !exact && now - (aimState.raySampleAt ?? -Infinity) < 75) return false;
    aimState.raySampleAt = now;
    const target = interactionRayGroundTarget(exact);
    if (target) return setAimTarget(target.x, target.y, target.height, exact);
    if (Number.isFinite(aimState.requestedHeight)) { // A ray miss must retire the previous wall hit, not throw at stale coordinates.
      return setAimTarget(aimState.manualX ?? aimState.requestedX, aimState.manualY ?? aimState.requestedY, null, exact);
    }
    return false;
  }

  function groundAt(x, z) {
    return Number(deps.getGroundYAtWorld?.(x, z) ?? deps.getGroundY?.(x * (deps.TILE || 64), z * (deps.TILE || 64))) || 0;
  }

  function splashRadius(definition, playerOwned = true, flaskmasterRadius = null) {
    const rank = playerOwned ? (window.PerkSystem?.rank('alchemy', 'empowerFlasks') || 0) : 0; // Shared preview/impact perk authority.
    const trinketRadius = flaskmasterRadius ?? (playerOwned ? window.TrinketSystem?.combatMultiplier?.('flaskRadius') ?? 1 : 1); // NPC flasks never inherit the wearer's equipment; launched player flasks keep their release-time bonus.
    return (definition.splashRadius || window.AlchemySystem.DEFAULT_SPLASH_RADIUS_TILES) * (1 + rank * 0.1) * trinketRadius;
  }

  function makeTargetRing() {
    if (targetRing || !deps?.THREE) return targetRing;
    targetRing = window.ThrowCoverTrajectory?.makeSpherePreview?.(deps.THREE,0x55ff82);
    if (targetRing) return targetRing;
    const geometry = new deps.THREE.RingGeometry(0, 1, 48, 6); // Filled AoE plane with radial subdivisions for terrain projection.
    const material = new deps.THREE.MeshBasicMaterial({ color: 0x55ff82, transparent: true, opacity: 0.24, side: deps.THREE.DoubleSide, depthWrite: false }); // Aim-only presentation material.
    targetRing = new deps.THREE.Mesh(geometry, material);
    window.EnvironmentSurfaceMicroPlateau?.bindGroundProjection(targetRing);
    targetRing.rotation.x = -Math.PI / 2;
    targetRing.renderOrder = 40;
    window.ThrowCoverTrajectory?.attachOutline?.(targetRing, deps.THREE); // Matching black edge for both thrown-item ground reticles.
    return targetRing;
  }

  function syncTargetRing() {
    if(!aimState||aimState.phase==='recovering'){if(targetRing)targetRing.visible=false;return;}
    const ring = makeTargetRing(); // Lazily created aim presentation.
    if (!ring) return;
    const scene = deps.getActiveScene?.(); // Current zone/farm/building scene.
    if (ring.parent !== scene) { ring.parent?.remove?.(ring); scene?.add?.(ring); }
    ring.visible = !!aimState&&aimState.phase!=='recovering';
    if (!ring.visible) return;
    const tile = deps.TILE || 64; // World-pixel to Three-unit conversion.
    const groundY = aimState.targetHeight ?? groundAt(aimState.targetX / tile, aimState.targetY / tile); // Landing surface shared with the projectile.
    const radius = splashRadius(aimState.definition); // Preview includes the player's radius perk, just like impact.
    if (ring.name === 'throw_reticle_spherical_preview') {
      ring.position.set(aimState.targetX/tile,groundY,aimState.targetY/tile);
      ring.scale.setScalar(radius);
      return;
    }
    const changed = ring.userData?.targetX !== aimState.targetX || ring.userData?.targetY !== aimState.targetY || ring.userData?.radius !== radius || ring.userData?.groundY !== groundY; // Avoid resampling an unchanged aim plane every frame.
    ring.position.set(aimState.targetX / tile, groundY + 0.035, aimState.targetY / tile);
    ring.scale.setScalar(radius);
    if (changed) {
      const positions = ring.geometry.attributes.position; // Local XY plane rotates onto world XZ; local Z supplies terrain height.
      if (positions) {
        for (let index = 0; index < positions.count; index++) {
          positions.setZ(index, (groundAt(ring.position.x + positions.getX(index) * radius, ring.position.z - positions.getY(index) * radius) - groundY) / radius);
        }
        positions.needsUpdate = true;
        ring.geometry.computeBoundingSphere?.();
      }
      window.ThrowCoverTrajectory?.projectOutline?.(ring, radius, groundY, groundAt); // Outline follows the same elevated terrain as the filled disc.
      if (ring.userData) Object.assign(ring.userData, { targetX: aimState.targetX, targetY: aimState.targetY, radius, groundY });
    }
  }

  function beginAim(immediate = false) {
    syncChargeOwner();
    if (quickFlaskInterrupted()) { cancelQuickFlask('interrupted'); return false; }
    const held = heldPayload(); // Flask selected through the ordinary item flow.
    if (!held || aimState || chargeStatus().charges <= 0 || deps.canContinueFlaskThrow?.() === false) return false;
    const player = deps.getPlayer?.(); // Default target origin/direction.
    const direction = deps.getAimAngle?.() ?? (Number(player?.angle) || 0); // Existing targeting language.
    const distance = 3 * (deps.TILE || 64); // Readable initial aim distance.
    aimState = { ...held, area: deps.getCurrentArea?.(), targetX: player.x + Math.cos(direction) * distance, targetY: player.y + Math.sin(direction) * distance, phase: 'aim', releaseT: 0 };
    if (deps.startThrowWindup?.(held.itemKey) === false) { cancelAim('flask-pose-unavailable'); return false; } // Prepare the actual neutral bottle before sampling its release socket.
    aimState.selection=deps.getEquipmentSelectionToken?.(); // Stable ownership even when the final stack disappears.
    if(!immediate&&!syncShoulderRayTarget())setAimTarget(aimState.targetX, aimState.targetY);
    emitSfx('aimStart', { itemKey: held.itemKey, recipeId: held.definition.id });
    if(!immediate)syncTargetRing();
    deps.refreshActionBar?.();
    document.dispatchEvent(new CustomEvent('hobunji-alchemy-change', { detail: { type: 'flask-aim-start', itemKey: held.itemKey } }));
    return true;
  }

  function setTarget(worldX, worldY) {
    if (!aimState || aimState.phase !== 'aim' || !Number.isFinite(worldX) || !Number.isFinite(worldY)) return false;
    aimState.manualX = worldX; aimState.manualY = worldY; // Retain the legacy cursor fallback without replacing an active 3D hit between ray samples.
    if (Number.isFinite(aimState.requestedHeight)) return true;
    setAimTarget(worldX, worldY);
    syncTargetRing();
    return true;
  }

  function setTargetFromVector(dx, dy, magnitude = 1) {
    if (!aimState || ![dx, dy, magnitude].every(Number.isFinite)) return false;
    const player = deps.getPlayer?.(); // Controller/mobile cursor origin.
    const length = Math.hypot(dx, dy); // Direction normalization.
    if (length < 0.01) return true;
    const distance = Math.max(0.5, Math.min(1, magnitude)) * MAX_THROW_RADIUS_TILES * (deps.TILE || 64); // Stick/drag distance mapping.
    return setTarget(player.x + dx / length * distance, player.y + dy / length * distance);
  }

  function cancelAim(reason = 'flask-aim-cancel') {
    if (!aimState) return false;
    const itemKey = aimState.itemKey, released=aimState.phase==='recovering'; // Recovery can be interrupted, but a launched bottle is never refunded.
    aimState = null;
    if (targetRing) targetRing.visible = false;
    deps.cancelThrowWindup?.();
    finishQuickFlask(released?'flask-release':typeof reason === 'string' ? reason : 'flask-aim-cancel',released);
    deps.refreshActionBar?.();
    document.dispatchEvent(new CustomEvent('hobunji-alchemy-change', { detail: { type: 'flask-aim-cancel', itemKey } }));
    return true;
  }

  function confirmThrow() {
    syncChargeOwner();
    if (quickFlaskInterrupted()) { cancelQuickFlask('interrupted'); return false; }
    if (!aimState || aimState.phase !== 'aim' || deps.canContinueFlaskThrow?.()===false) return false;
    if (!syncShoulderRayTarget(true)) setAimTarget(aimState.requestedX ?? aimState.targetX, aimState.requestedY ?? aimState.targetY, aimState.requestedHeight, true); // Freeze the exact live hit once.
    syncTargetRing();
    aimState.phase = 'releasing';
    const timing=deps.confirmThrowAnimation?.(aimState.itemKey); // Authored tap timing returned by the real pose adapter.
    if(timing===false){cancelAim('flask-pose-unavailable');return false;}
    if(timing&&Number.isFinite(timing.durationS)&&timing.durationS>0&&Number.isFinite(timing.strikeFrac)&&timing.strikeFrac>0&&timing.strikeFrac<1&&typeof deps.sampleThrowAnimation==='function'){
      aimState.tap={elapsed:0,durationS:timing.durationS,strikeFrac:timing.strikeFrac}; // One simulation clock samples the exact strike before debiting.
    }else aimState.releaseT=RELEASE_DELAY_S; // Retain legacy isolated adapters.
    deps.refreshActionBar?.();
    return true;
  }

  function makeProjectile(record) {
    const THREE = deps.THREE; // Runtime Three namespace.
    const group = new THREE.Group(); // Actual authored flask, with a recipe-colored glow around its silhouette.
    const itemKey = window.AlchemySystem.ensureRecipeItemDef(record.definition.id, record.payload.potencyTier); // NPC and player throws use the same bottle definition.
    const mesh = deps.makeFlaskProjectile?.(itemKey); // Reuses held-item art, including brewed ingredient colors.
    if (mesh) group.add(mesh);
    const color = record.definition.particleColors?.[0] || '#7eea90'; // Glow follows the unchanged splash palette.
    const auraGeometry = new THREE.SphereGeometry(0.22, 10, 8); // Soft additive halo behind the visible bottle.
    const auraMaterial = new THREE.MeshBasicMaterial({ color, transparent:true, opacity:0.18, depthWrite:false, blending:THREE.AdditiveBlending }); // Recipe-colored glow without a particle core.
    group.add(new THREE.Mesh(auraGeometry, auraMaterial));
    record.sprite = mesh;
    record.visual = mesh ? 'authored-flask' : 'unavailable'; // Exposed by mobile diagnostics to detect missing sprite adapters.
    group.position.set(record.origin.x,record.origin.y,record.origin.z); // The first render is at the release point, even before the next update.
    deps.getActiveScene?.()?.add(group);
    record.mesh = group;
    record.disposables = [auraGeometry, auraMaterial]; // Released at impact with the projectile group.
    record.landingShadow = makeLandingShadow(record);
    const harmful = record.definition.application === 'blast' || record.definition.application === 'groundFire' || (record.definition.application === 'affliction' && window.ResourceSystem?.AFFLICTIONS?.[record.definition.afflictionId]?.family !== 'enhanced'); // Only offensive flasks can create a missed-attack opening.
    if (harmful && !record.showOnly) record.attackOutcome = window.ResourceSystem?.createAttackOutcome?.(record.sourceEntity); // Keep the thrower's committed attack unresolved until the actual splash.
    return record;
  }

  // Fixed (non-tracking) ground cue for an in-flight flask: the same soft disc
  // that sits under characters, fading in at the splash radius and contracting
  // over the flight to half the player's shadow so it "lands" with the flask.
  function makeLandingShadow(record) {
    const make = window.CharacterGroundShadow?.make; // Shared character-shadow material (color/opacity from config).
    const scene = deps.getActiveScene?.();
    if (!make || !scene || Math.abs(record.target.y-groundAt(record.target.x,record.target.z)) > .15) return null; // Do not draw a ground shadow at a wall/ceiling impact.
    const config = window.CharacterGroundShadow.config(); // Player shadow footprint the cue shrinks toward.
    const mesh = make('flask_landing_shadow');
    const radiusTiles = splashRadius(record.definition, record.playerOwned !== false, record.flaskmasterRadius); // Same radius as the aim ring and impact query.
    const baseOpacity = Math.max(mesh.material.opacity, LANDING_SHADOW_MIN_OPACITY); // Telegraph opacity reached after the quick fade-in; never fainter than a character shadow.
    const groundY = record.target.y; // Landing surface shared with the projectile.
    mesh.material.opacity = 0;
    mesh.position.set(record.target.x, groundY + window.CharacterGroundShadow.surfaceOffset(), record.target.z);
    mesh.scale.set(radiusTiles, 1, radiusTiles);
    scene.add(mesh);
    return { mesh, baseOpacity, groundY, terrainStep: -1, startX: radiusTiles, startZ: radiusTiles, endX: (config.radiusX ?? 0.34) * 0.5, endZ: (config.radiusZ ?? 0.22) * 0.5 };
  }

  function updateLandingShadow(projectile, ratio) {
    const shadow = projectile.landingShadow; // Null when the shared shadow factory is unavailable.
    if (!shadow) return;
    const scaleX = shadow.startX + (shadow.endX - shadow.startX) * ratio; // Linear contraction spans the whole flight.
    const scaleZ = shadow.startZ + (shadow.endZ - shadow.startZ) * ratio;
    shadow.mesh.scale.set(scaleX, 1, scaleZ);
    shadow.mesh.material.opacity = shadow.baseOpacity * Math.min(1, projectile.t / LANDING_SHADOW_FADE_IN_S);
    const terrainStep = Math.floor(Math.min(1, Math.max(0, ratio)) * LANDING_SHADOW_TERRAIN_STEPS); // Sampling terrain per vertex and re-uploading the buffer every frame is wasted on a slowly contracting disc.
    if (terrainStep === shadow.terrainStep) return;
    shadow.terrainStep = terrainStep;
    const positions = shadow.mesh.geometry.attributes?.position; // Unit disc in the XZ plane; local Y carries terrain height.
    if (!positions?.setY) return;
    const centerX = projectile.target.x; // Landing point in Three units.
    const centerZ = projectile.target.z;
    for (let index = 0; index < positions.count; index++) {
      positions.setY(index, groundAt(centerX + positions.getX(index) * scaleX, centerZ + positions.getZ(index) * scaleZ) - shadow.groundY);
    }
    positions.needsUpdate = true;
  }

  function disposeLandingShadow(projectile) {
    const shadow = projectile.landingShadow;
    if (!shadow) return;
    shadow.mesh.parent?.remove?.(shadow.mesh);
    shadow.mesh.geometry?.dispose?.();
    shadow.mesh.material?.dispose?.();
    projectile.landingShadow = null;
  }

  function launchPlayerFlask(state,origin,target,groundDrop=false,releaseDelayS=0,flight=null,flightS=null) {
    const distanceTiles = Math.hypot(target.x - origin.x, target.z - origin.z); // Scales flight time/arc for the extended shoulder range.
    const durationS = flightS > 0 ? flightS : flightDuration(distanceTiles); // Predicted flight time paces the landing cue; holster drops keep the distance curve.
    const flaskmasterPower = window.TrinketSystem?.combatMultiplier?.('flaskPower') || 1; // Captured at the wearer's throw release; swapping trinkets mid-flight cannot change the payload.
    const flaskmasterRadius = window.TrinketSystem?.combatMultiplier?.('flaskRadius') || 1; // Keeps the flight's impact footprint equal to its authored release-time bonus.
    const projectile=makeProjectile({ itemKey: state.itemKey, payload: state.payload, definition: state.definition, sourceEntity: deps.getPlayer?.(), area: deps.getCurrentArea?.(), t: 0, durationS, distanceTiles, trailAccumulator:0, origin: { x: origin.x, y: origin.y, z: origin.z }, target, flight, flaskmasterPower, flaskmasterRadius, groundDrop, releaseDelayS });
    if(releaseDelayS>0){
      // Reserve the bottle and its authored sprite now, but keep the second drop invisible until release.
      projectile.mesh.visible=false;
      if(projectile.landingShadow)projectile.landingShadow.mesh.visible=false;
      hasDelayedDrops=true;
      projectiles.splice(projectiles.length-1,0,projectile); // Keep the pair adjacent: reverse traversal resolves the immediate drop first.
    }else projectiles.push(projectile);
    window.CoopCombat?.noteFlask(projectile);
    flaskCharges--; publishChargeUI(); // Consume exactly one shared charge when a projectile is committed, including a reserved delayed drop.
    deps.inventory[state.itemKey]--; deps.clampInventoryStack?.(state.itemKey); // Debit only after the thrown sprite has captured the outgoing majority tint.
    if(releaseDelayS<=0)emitSfx('release', { itemKey: state.itemKey, recipeId: state.definition.id, x: origin.x, y: origin.y, z: origin.z });
  }

  function notifyPlayerFlaskRelease(itemKey,itemKeys){
    deps.refreshItemScroll?.(); deps.refreshActionBar?.(); deps.saveMemberWorldData?.();
    const detail={type:'flask-release',itemKey}; // Preserve the ordinary single-flask event contract.
    if(itemKeys)detail.itemKeys=itemKeys; // A holster batch notifies once with every reserved bottle (including duplicates).
    document.dispatchEvent(new CustomEvent('hobunji-alchemy-change', { detail }));
  }

  function throwRandomLoadoutFlaskAtFeet(dodge){
    syncChargeOwner();
    if(flaskCharges<=0||aimState||quickFlask||typeof dodge!=='function')return false;
    const player=deps?.getPlayer?.(); // Snapshot the feet before the dodge changes position.
    if(!player||!Number.isFinite(player.x)||!Number.isFinite(player.y))return false;
    const {slots}=rangedLoadout();
    if(!slots.some(Boolean))return false; // Empty loadout never scans the inventory.
    const recipes=[...new Set(slots.filter(Boolean))]; // Each equipped recipe has one vote, independent of its stock count.
    const choose=()=>{
      const owned=ownedRangedFlasks(); // Re-evaluate after the first debit so a depleted potency or recipe cannot be selected again.
      const choices=recipes.filter(id=>owned.has(id));
      return choices.length?owned.get(choices[Math.floor(Math.random()*choices.length)]):null;
    };
    const entry=choose();
    if(!entry)return false;
    const tile=deps.TILE||64;
    const x=player.x/tile,z=player.y/tile,y=deps.getGroundYAtWorld?.(x,z)??deps.getGroundY?.(player.x,player.y);
    if(!Number.isFinite(y))return false;
    if(!(deps.inventory[entry.itemKey]>0)||dodge()!==true)return false; // Failed dodge must not spend a bottle or shared charge.
    const target={x,y,z},origin={x,y:y+.8,z}; // Both downward drops stay at the pre-dodge ground point.
    const drops=[]; // Mobile diagnostic: independent rolls, exact bottle identities and their relative release offsets.
    const drop=(state,delayS)=>{
      launchPlayerFlask(state,origin,target,true,delayS);
      drops.push({recipeId:state.payload.recipeId,itemKey:state.itemKey,delayS});
    };
    drop(entry,0);
    if(flaskCharges>0){
      const second=choose(); // A fresh roll may pick the same recipe, including a lower stocked potency.
      const lagMs=window.HobunjiDualWieldWeaponVisuals?.constants?.MAIN_HAND_LAG_MS ?? 45; // Match the authored dual-wield lag, including isolated runtime tests.
      if(second)drop(second,lagMs/1000);
    }
    lastHolsterThrow={recipeId:entry.payload.recipeId,itemKey:entry.itemKey,targetX:x*tile,targetY:z*tile,height:y,at:Date.now(),drops};
    notifyPlayerFlaskRelease(entry.itemKey,drops.map(shot=>shot.itemKey));
    return true;
  }

  function releaseProjectile() {
    syncChargeOwner();
    if (!aimState || aimState.phase !== 'releasing') return false;
    const state = aimState; // Captured aim state becomes immutable projectile data.
    if (quickFlaskInterrupted()) { cancelQuickFlask('interrupted'); return false; }
    const isQuickRelease = quickFlask?.itemKey === state.itemKey; // Snapshot ownership before debiting the final bottle.
    if (chargeStatus().charges <= 0 || (deps.inventory?.[state.itemKey] || 0) < 1) { cancelAim('flask-stock-or-charge-lost'); return false; }
    // Build the flight sprite before debiting the inventory: a throw that changes the
    // stack's majority must retain the color of the bottle that was thrown.
    const origin = deps.getHeldWorldPosition?.() || { x: deps.getPlayer().x / (deps.TILE || 64), y: groundAt(deps.getPlayer().x/(deps.TILE||64),deps.getPlayer().y/(deps.TILE||64))+1.05, z: deps.getPlayer().y / (deps.TILE || 64) }; // Both ordinary and ranged shortcuts release from the visible bottle socket.
    const player = deps.getPlayer();
    const direction = launchDirection(origin, state.requestedX, state.requestedY, state.requestedHeight,
      shoulderViewActive() ? deps.getPlayerInteractionRay?.() || window.__hitboxDebug?.interactionRay : null) || state.direction;
    const flight = direction && window.RangedWeapons?.createThrownFlight?.({origin,direction,owner:player,team:'player',areaId:state.area});
    if (!flight) { cancelAim('flask-flight-unavailable'); return false; }
    // Telegraph the world-geometry landing; an actor in the way bursts it early.
    const landing = predictedImpact(origin, direction, player, 'player', state.area, false);
    const target = landing ? {...landing.point} : {x:origin.x,y:origin.y,z:origin.z};
    launchPlayerFlask(state,origin,target,false,0,flight,landing?.timeS);
    if(state.tap){state.phase='recovering';deps.sampleThrowAnimation(state.tap.strikeFrac,false,true);} // Finish the same pose cycle with an empty hand.
    else {aimState=null;if(isQuickRelease){deps.cancelThrowWindup?.();finishQuickFlask('flask-release',true);}}
    if (targetRing) targetRing.visible = false;
    notifyPlayerFlaskRelease(state.itemKey);
    return true;
  }

  function throwFromEntity(sourceEntity, recipeId, potencyTier = 0, targetX = null, targetY = null) {
    const definition = window.AlchemySystem?.RECIPE_DEFS?.[recipeId]; // Used to reject non-flask recipes before creating any projectile state.
    if (!sourceEntity || definition?.useMode !== 'throw') return false;
    const tile = deps?.TILE || 64; // Shared gameplay-pixel to Three-unit conversion.
    const sourceX = Number(sourceEntity.x); // Used as the independent NPC throw origin instead of the player position.
    const sourceY = Number(sourceEntity.y); // Used as the independent NPC throw origin instead of the player position.
    const requestedX = Number(targetX); // Used to aim at the live combat target without touching player aim state.
    const requestedY = Number(targetY); // Used to aim at the live combat target without touching player aim state.
    if (![sourceX, sourceY, requestedX, requestedY].every(Number.isFinite)) return false;
    const dx = requestedX - sourceX; // Used to preserve direction when clamping an NPC throw to the ordinary flask range.
    const dy = requestedY - sourceY; // Used to preserve direction when clamping an NPC throw to the ordinary flask range.
    const distancePx = Math.hypot(dx, dy); // Used by both range clamping and distance-scaled flight timing.
    const maxDistancePx = MAX_THROW_RADIUS_TILES * tile; // NPC Flaskers intentionally obey the same physical throw ceiling as the player.
    const clampScale = distancePx > maxDistancePx && distancePx > 0 ? maxDistancePx / distancePx : 1; // Used to clamp without changing aim direction.
    const landingX = sourceX + dx * clampScale; // Final gameplay-pixel landing X.
    const landingY = sourceY + dy * clampScale; // Final gameplay-pixel landing Y.
    const sourceGroundY = Number(deps.getGroundY?.(sourceX, sourceY) ?? 0); // Used to launch from a readable chest/hand height above local terrain.
    const origin = { x: sourceX / tile, y: sourceGroundY + 1.05, z: sourceY / tile }; // NPC hand approximation; no player held-item transform is required.
    const direction = window.RangedWeapons?.thrownLobDirection?.(origin, {x:landingX / tile, y:groundAt(landingX / tile, landingY / tile) + .5, z:landingY / tile}); // Lob to body height; only NPCs get drop compensation.
    const area = sourceEntity.areaId ?? deps.getCurrentArea?.();
    const flight = direction && window.RangedWeapons?.createThrownFlight?.({origin,direction,owner:sourceEntity,team:'enemy',areaId:area});
    if (!flight) return false;
    const landing = predictedImpact(origin, direction, sourceEntity, 'enemy', area, false);
    const target = landing ? {...landing.point} : {x:landingX / tile, y:sourceGroundY, z:landingY / tile};
    const distanceTiles = Math.hypot(target.x - origin.x, target.z - origin.z);
    const durationS = landing?.timeS > 0 ? landing.timeS : flightDuration(distanceTiles); // Paces the landing cue.
    const safeTier = Math.max(0, Math.min(4, Math.floor(Number(potencyTier) || 0))); // Used to keep enemy potency inside the stored potion-tier range.
    const projectile = makeProjectile({
      itemKey: `npc_flask_${recipeId}_p${safeTier}`,
      payload: { recipeId, potencyTier: safeTier },
      definition,
      area,
      flight,
      sourceEntity,
      flaskmasterPower: window.TrinketSystem?.statMultiplier?.(sourceEntity, 'flaskPower') || 1, // Snapshot the actual NPC's own gear at launch.
      flaskmasterRadius: window.TrinketSystem?.statMultiplier?.(sourceEntity, 'flaskRadius') || 1,
      playerOwned: false,
      t: 0,
      durationS,
      distanceTiles,
      trailAccumulator: 0,
      origin,
      target,
    });
    projectiles.push(projectile);
    window.CoopCombat?.noteFlask(projectile);
    lastNpcThrow = { recipeId, potencyTier: safeTier, sourceId: sourceEntity.id || null, targetX: target.x * tile, targetY: target.z * tile, at: performance.now() }; // Mobile-safe proof of Flasker loadout use.
    emitSfx('release', { itemKey: `npc_flask_${recipeId}_p${safeTier}`, recipeId, x: origin.x, y: origin.y, z: origin.z, npc: true });
    return true;
  }

  // ── Flasks of another co-op window (js/combat/coop-combat.js) ──
  // Flies here as it does there, but only its own window says where it shatters.
  function showFlight({ id, recipeId, tier, area, sourceEntity, origin, target, velocity, durationS, waitS, radius, playerOwned }) {
    if (!deps?.THREE || area !== deps.getCurrentArea?.()) return false;
    const definition = window.AlchemySystem.RECIPE_DEFS[recipeId];
    const flight = velocity && window.RangedWeapons?.createThrownFlight?.({ origin, direction: velocity, owner: sourceEntity, team: playerOwned ? 'player' : 'enemy', areaId: area });
    if (velocity && !flight) return false;
    const projectile = makeProjectile({ showOnly: id, itemKey: `coop_flask_${recipeId}`, payload: { recipeId, potencyTier: Math.max(0, Math.min(4, Math.floor(Number(tier) || 0))) }, definition, area, flight, sourceEntity, playerOwned: false, groundDrop: !velocity,
      flaskmasterRadius: radius, t: 0, durationS: Math.max(.05, durationS), distanceTiles: Math.hypot(target.x - origin.x, target.z - origin.z), trailAccumulator: 0, origin, target, releaseDelayS: waitS });
    if (waitS > 0) { projectile.mesh.visible = false; if (projectile.landingShadow) projectile.landingShadow.mesh.visible = false; hasDelayedDrops = true; }
    else emitSfx('release', { itemKey: projectile.itemKey, recipeId, x: origin.x, y: origin.y, z: origin.z, npc: true });
    projectiles.push(projectile);
    return true;
  }
  // It shattered there. Creatures were splashed by that window; what it does to our own player is ours to say.
  function showBurst({ id, recipeId, tier, area, target, radiusTiles, factor, sourceEntity }) {
    if (!deps || area !== deps.getCurrentArea?.()) return false;
    const index = projectiles.findIndex(entry => entry.showOnly === id);
    if (index >= 0) { disposeProjectile(projectiles[index]); projectiles.splice(index, 1); }
    const definition = window.AlchemySystem.RECIPE_DEFS[recipeId], player = deps.getPlayer?.(), tile = deps.TILE || 64;
    emitSfx('impact', { itemKey: `coop_flask_${recipeId}`, recipeId, x: target.x, y: target.y, z: target.z });
    if (definition.application === 'blast') window.AudioSystem?.playObjectSfxKeyAt?.('shattercaskBlast', target.x, target.z, area, target.y, { earshotTiles: 12, volumeScale: .65, pitch: 1.2 });
    spawnImpactEffect({ definition, area, target }, radiusTiles);
    if (definition.application === 'blast' || !(player?.health > 0) || player._away || window.PlayerDowned?.isDowned?.()) return true; // A blast arrives by itself (Shattercasks.blastOwnPlayer).
    const exact = window.ThrowCoverTrajectory?.actorDistance?.(player, target, tile);
    const distance = exact ?? Math.hypot(player.x / tile - target.x, player.y / tile - target.z);
    if (!Number.isFinite(distance) || distance > radiusTiles) return true;
    window.AlchemySystem.applyRecipeToEntity(recipeId, window.AlchemySystem.potencyMultiplier(tier) * factor, player, { splash: true, potencyTier: tier, skipEmpower: true, responsibleActor: sourceEntity, killCreditAttacker: null });
    return true;
  }

  function impact(projectile, groundLanding = false) { // Ground arrivals retain the final telegraph contraction.
    // Dispatch the preloaded shatter cue at contact, before any splash, terrain or particle work.
    emitSfx('impact', { itemKey: projectile.itemKey, recipeId: projectile.definition.id, x: projectile.target.x, y: projectile.target.y, z: projectile.target.z });
    if (groundLanding) updateLandingShadow(projectile, 1); // Finish the existing telegraph only after dispatching audio.
    const tile = deps.TILE || 64; // Three-unit to gameplay-pixel conversion.
    const x = projectile.target.x * tile; // Splash center X.
    const y = projectile.target.z * tile; // Splash center Y.
    const playerOwned = projectile.playerOwned !== false; // Existing release-time ownership; NPC throws cannot claim local credit.
    const responsibleActor = projectile.sourceEntity || (playerOwned ? deps.getPlayer?.() : null); // Thrower persists through flight and splash.
    const killCreditAttacker = responsibleActor; // Existing reward authority independently filters non-team sources.
    const radiusTiles = splashRadius(projectile.definition, playerOwned, projectile.flaskmasterRadius); // NPCs have no trinket, while player flight retains release-time potency.
    if(projectile.definition.application==='groundFire'){
      window.PersistentGroundFire?.ignite?.({area:projectile.area,x:projectile.target.x,z:projectile.target.z,y:projectile.target.y,
        radius:radiusTiles,seconds:6,burn:2.5,projectDown:true,source:'fireFlask',killCreditAttacker}); // At most half a Flame Shattercask's patch (12 s, 5 burn per tick).
    }
    let affected = 0; // Impact diagnostic count.
    const applySplash = () => {
      if(projectile.definition.application==='blast'){
        // Even at Potency 5 (x1.6; perk and gear buffs not counted) these stay at or below half a Shattercask's (34 damage, 220 knockback, 24 Footing, full shard buildup).
        const factor=window.AlchemySystem.potencyMultiplier(projectile.payload.potencyTier)*(projectile.flaskmasterPower||1)*(playerOwned?window.AlchemySystem.empowerFactor(projectile.definition):1); // Same potion potency, equipment and perk scaling as other flasks.
        affected=window.Shattercasks?.blastFromFlask?.(projectile.area,projectile.target.x,projectile.target.z,{
          y:projectile.target.y,radius:radiusTiles,terrainRadius:projectile.definition.splashRadius,
          damage:projectile.definition.amount*factor,minimumDamage:2.5*factor,knockbackPxS:68*factor,
          footingDamage:7.5*factor,afflictionScale:.31*factor,reason:'Blasting Flask',
          responsibleActor,killCreditAttacker,sourceId:projectile.itemKey,
          extraTargets:deps.getSplashEntities?.(projectile.area,x,y,radiusTiles*tile) // Reuse ordinary flask companion eligibility.
        })||0;
        return;
      }
      const entities = deps.getSplashEntities?.(projectile.area, x, y, radiusTiles * tile) || []; // Existing entity/friendly-fire query adapter.
      entities.forEach(entity => {
      const distance = window.ThrowCoverTrajectory?.actorDistance?.(entity,projectile.target,tile);
      if (distance != null && (!Number.isFinite(distance) || distance > radiusTiles)) return;
      const result = window.AlchemySystem.applyRecipeToEntity(projectile.definition.id, window.AlchemySystem.potencyMultiplier(projectile.payload.potencyTier) * (projectile.flaskmasterPower || 1), entity, { splash: true, potencyTier: projectile.payload.potencyTier, skipEmpower: !playerOwned, responsibleActor, killCreditAttacker }); // ResourceSystem-backed gameplay resolution; NPC throws never inherit player perk magnitude.
      if (result.ok) affected++;
      });
    };
    if (projectile.attackOutcome && window.ResourceSystem?.withAttackOutcome) {
      window.ResourceSystem.withAttackOutcome(projectile.attackOutcome, applySplash);
      window.ResourceSystem.finishAttackOutcome(projectile.attackOutcome); // Only initial actual harmful application counts; persistent fire ticks do not renew it.
    } else applySplash();
    if (deps.spawnImpactPresentation && Math.abs(projectile.target.y-groundAt(projectile.target.x,projectile.target.z))<.15) deps.spawnImpactPresentation({ x, y, radiusTiles, definition: projectile.definition }); // Legacy ground-only embellishment must not render below a wall blast.
    spawnImpactEffect(projectile, radiusTiles);
    window.CoopCombat?.noteBurst(projectile, radiusTiles, (projectile.flaskmasterPower || 1) * (playerOwned ? window.AlchemySystem.empowerFactor?.(projectile.definition) ?? 1 : 1));
    lastImpact = { recipeId: projectile.definition.id, x, y, height:projectile.target.y, radiusTiles, affected, flaskmasterPower: projectile.flaskmasterPower || 1, sourceId: responsibleActor?.id || null, at: performance.now() };
    disposeProjectile(projectile);
  }

  function disposeProjectile(projectile) {
    window.ResourceSystem?.finishAttackOutcome?.(projectile.attackOutcome, true); // An off-map retirement is not a missed attack; an already resolved impact is unchanged.
    projectile.mesh?.parent?.remove?.(projectile.mesh);
    disposeLandingShadow(projectile);
    projectile.disposables?.forEach(resource => resource?.dispose?.());
    deps.disposeFlaskProjectile?.(projectile.sprite, projectile.mesh);
  }

  function makePointCloud(color, count, radiusTiles, verticalBias) {
    const THREE = deps.THREE; // Runtime Three namespace.
    const positions = new Float32Array(count * 3); // Updated in place for one draw call per color layer.
    const velocities = new Float32Array(count * 3); // Per-particle outward/rising motion.
    for (let index = 0; index < count; index++) {
      const angle = Math.random() * Math.PI * 2; // Radial splash direction.
      const speed = radiusTiles * (0.7 + Math.random() * 1.4); // Reaches and briefly exceeds the gameplay radius.
      positions[index * 3 + 1] = 0.04 + Math.random() * 0.16;
      velocities[index * 3] = Math.cos(angle) * speed;
      velocities[index * 3 + 1] = verticalBias + Math.random() * 2.4;
      velocities[index * 3 + 2] = Math.sin(angle) * speed;
    }
    const geometry = new THREE.BufferGeometry(); // Shared particle geometry for this color layer.
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const material = new THREE.PointsMaterial({ color, size:0.13, transparent:true, opacity:0.95, depthWrite:false, blending:THREE.AdditiveBlending, sizeAttenuation:true }); // Bright splash droplets/mist.
    return { object:new THREE.Points(geometry, material), geometry, material, velocities };
  }

  function spawnImpactEffect(projectile, radiusTiles) {
    const THREE = deps.THREE; // Runtime Three namespace.
    const scene = deps.getActiveScene?.();
    if (!scene) return false;
    const colors = projectile.definition.particleColors?.length ? projectile.definition.particleColors.slice(0, 2) : ['#55ff82', '#d9ffe2']; // Recipe-authored two-tone burst.
    const intensity = Math.max(0.8, Number(projectile.definition.particleIntensity) || 1); // Authored dramatic multiplier.
    const group = new THREE.Group(); // One removable root prevents orphaned transient meshes.
    group.position.set(projectile.target.x, projectile.target.y, projectile.target.z);
    const clouds = colors.map((color, index) => makePointCloud(color, Math.round((30 + index * 14) * intensity), radiusTiles, index ? 0.35 : 1.15)); // Fast droplets plus slower rising mist.
    clouds.forEach(cloud => group.add(cloud.object));
    const rings = [0, 0.11, 0.22].map((delay, index) => {
      const geometry = new THREE.SphereGeometry(1,20,12); // Expanding spherical shock wave.
      const material = new THREE.MeshBasicMaterial({ color:colors[index % colors.length], transparent:true, opacity:0, side:THREE.DoubleSide, depthWrite:false, blending:THREE.AdditiveBlending }); // Additive shock-ring material.
      const mesh = new THREE.Mesh(geometry, material);
      mesh.userData.interactionAimIgnore = true; // Shock presentation cannot intercept reticle rays.
      group.add(mesh);
      return { mesh, geometry, material, delay };
    });
    const flashGeometry = new THREE.SphereGeometry(0.24, 14, 10); // Brief central bloom at shatter time.
    const flashMaterial = new THREE.MeshBasicMaterial({ color:colors[0], transparent:true, opacity:0.95, depthWrite:false, blending:THREE.AdditiveBlending }); // Central bloom material.
    const flash = new THREE.Mesh(flashGeometry, flashMaterial);
    flash.position.y = 0.16;
    group.add(flash);
    scene.add(group);
    impactEffects.push({ group, area:projectile.area, age:0, maxAge:1.15, radiusTiles, clouds, rings, flash, flashGeometry, flashMaterial });
    while (impactEffects.length > 6) disposeImpactEffect(impactEffects.shift());
    return true;
  }

  // Flask splash visuals for other shattering sources (Shattershot ammo).
  function shatterBurst(recipeId, { area, x, y, z, radiusTiles } = {}) {
    window.CoopCombat?.noteShatter(recipeId, { area, x, y, z, radiusTiles });
    const definition = window.AlchemySystem?.RECIPE_DEFS?.[recipeId];
    if (!definition || !deps?.THREE || area !== deps.getCurrentArea?.()) return false;
    return spawnImpactEffect({ definition, area, target: { x, y, z } }, radiusTiles);
  }

  function disposeImpactEffect(effect) {
    effect?.group?.parent?.remove?.(effect.group);
    effect?.clouds?.forEach(cloud => { cloud.geometry?.dispose?.(); cloud.material?.dispose?.(); });
    effect?.rings?.forEach(ring => { ring.geometry?.dispose?.(); ring.material?.dispose?.(); });
    effect?.flashGeometry?.dispose?.(); effect?.flashMaterial?.dispose?.();
  }

  function spawnProjectileTrail(projectile) {
    const THREE = deps.THREE; // Runtime Three namespace.
    const geometry = new THREE.SphereGeometry(0.035, 5, 4); // Tiny low-poly trail mote.
    const color = projectile.definition.particleColors?.[1] || projectile.definition.particleColors?.[0] || '#c8ffd3'; // Secondary recipe color.
    const material = new THREE.MeshBasicMaterial({ color, transparent:true, opacity:0.7, depthWrite:false, blending:THREE.AdditiveBlending }); // Luminous trail material.
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.copy(projectile.mesh.position);
    deps.getActiveScene?.()?.add(mesh);
    projectileTrails.push({ mesh, geometry, material, age:0, maxAge:0.32 });
    while (projectileTrails.length > 36) disposeProjectileTrail(projectileTrails.shift());
  }

  function disposeProjectileTrail(trail) {
    trail?.mesh?.parent?.remove?.(trail.mesh);
    trail?.geometry?.dispose?.(); trail?.material?.dispose?.();
  }

  function advanceTap(dt){
    const state=aimState,tap=state?.tap; // The same elapsed time drives windup, exact strike, and recovery.
    if(!tap)return;
    tap.elapsed=Math.min(tap.durationS,tap.elapsed+dt);
    const progress=tap.elapsed/tap.durationS;
    if(state.phase==='releasing'&&progress>=tap.strikeFrac){
      deps.sampleThrowAnimation(tap.strikeFrac,true,false);
      if(!releaseProjectile()||aimState!==state)return;
    }
    deps.sampleThrowAnimation(progress,false,state.phase==='recovering');
    if(progress>=1&&state.phase==='recovering'){aimState=null;deps.cancelThrowWindup?.();finishQuickFlask('flask-release',true);deps.refreshActionBar?.();}
  }

  function advanceDelayedDrops(dt){
    if(!hasDelayedDrops)return; // No second traversal for ordinary flasks or idle frames.
    hasDelayedDrops=false;
    const area=deps.getCurrentArea?.(); // Never emit a delayed release in a different area.
    for(let index=projectiles.length-1;index>=0;index--){
      const projectile=projectiles[index];
      if(!(projectile.releaseDelayS>0)||projectile.area!==area)continue;
      const remaining=projectile.releaseDelayS; // Exact sub-frame offset for the flight update below.
      if(remaining>dt+1e-9){projectile.releaseDelayS=remaining-dt;hasDelayedDrops=true;continue;}
      projectile.releaseDelayS=0;
      projectile.releaseFrameOffsetS=Math.min(dt,remaining);
      projectile.mesh.visible=true;
      if(projectile.landingShadow)projectile.landingShadow.mesh.visible=true;
      const {itemKey,definition,origin}=projectile;
      emitSfx('release',{itemKey,recipeId:definition.id,x:origin.x,y:origin.y,z:origin.z});
    }
  }

  function update(dt, attackDt=dt) {
    if (!Number.isFinite(dt) || dt < 0) return;
    tickCharges(dt);
    window.PersistentGroundFire?.update?.(dt); // Fire patches continue ticking with no flask in flight.
    if (quickFlaskInterrupted()) cancelQuickFlask('interrupted'); // Also handles a readied but not yet aimed flask.
    if (aimState && (aimState.area !== deps.getCurrentArea?.() || (typeof deps.getEquipmentSelectionToken==='function'&&aimState.selection!==deps.getEquipmentSelectionToken()) || deps.canContinueFlaskThrow?.()===false || (aimState.phase!=='recovering'&&heldPayload()?.itemKey !== aimState.itemKey))) cancelAim(); // Selection/map changes cannot launch a stale flask.
    const poseDt=Number.isFinite(attackDt)?Math.max(0,attackDt):0;
    if(aimState?.tap)advanceTap(poseDt);
    else if (aimState?.phase === 'releasing') {
      aimState.releaseT -= poseDt; // Windup→strike release countdown.
      if (aimState.releaseT <= 0) releaseProjectile();
    }
    if (!aimState && !projectiles.length && !projectileTrails.length && !impactEffects.length) return; // Idle combat pays no flask presentation cost.
    if(aimState?.phase==='aim'){syncShoulderRayTarget();syncTargetRing();} // Release/recovery uses the frozen target, not per-frame raycasts.
    advanceDelayedDrops(dt); // Due releases precede ground impacts even if a frame spans both events.
    for (let index = projectiles.length - 1; index >= 0; index--) {
      const projectile = projectiles[index]; // Active deterministic flight.
      if (deps.getCurrentArea?.() !== projectile.area) { disposeProjectile(projectile); projectiles.splice(index, 1); continue; } // Never render an old-area splash in the new scene.
      if(projectile.releaseDelayS>0)continue;
      if(projectile.showOnly&&(projectile.spent||projectile.t>projectile.durationS+4)){ // Waiting at what it struck for its own window's word.
        projectile.spent=(projectile.spent||0)+dt;projectile.mesh.visible=false;disposeLandingShadow(projectile);
        if(projectile.spent>2){disposeProjectile(projectile);projectiles.splice(index,1);}
        continue;
      }
      const flightDt=dt-(projectile.releaseFrameOffsetS||0); // Advance only for the portion of the frame after release.
      if(projectile.releaseFrameOffsetS){projectile.releaseFrameOffsetS=0;if(flightDt===0)continue;}
      const before = Math.min(1, projectile.t / projectile.durationS); // Previous drop progress for the holster cover sweep.
      projectile.t += flightDt;
      const ratio = Math.min(1, projectile.t / projectile.durationS);
      if (projectile.groundDrop) { // A holster drop is placed at the feet, not thrown: it keeps its short fall so the dodge can leave first.
        const next = groundDropPosition(projectile.origin, projectile.target, ratio);
        const coverHit = projectile.showOnly ? null : window.ThrowCoverTrajectory?.sweepFlight?.(projectile.origin, projectile.target, before, ratio, { deps, groundAt, flightPosition:groundDropPosition });
        if (coverHit) {
          projectile.target = { x:coverHit.x, y:coverHit.y, z:coverHit.z };
          projectile.mesh?.position?.set?.(coverHit.x, coverHit.y, coverHit.z);
          impact(projectile); projectiles.splice(index, 1);
          continue;
        }
        if (ratio >= 1 && projectile.showOnly) { projectile.spent = dt; continue; }
        if (ratio >= 1) { impact(projectile, true); projectiles.splice(index, 1); continue; }
        projectile.mesh?.position.set(next.x, next.y, next.z);
      } else {
        const contact = window.RangedWeapons.stepThrownFlight(projectile.flight, flightDt);
        if (contact && projectile.showOnly) { projectile.spent = dt; continue; }
        if (contact) { // The splash sphere is centred on whatever was struck.
          const onCue = contact.kind === 'ground' && Math.hypot(contact.point.x - projectile.target.x, contact.point.z - projectile.target.z) < .25;
          projectile.target = contact.point;
          projectile.mesh?.position?.set?.(contact.point.x, contact.point.y, contact.point.z);
          impact(projectile, onCue); projectiles.splice(index, 1);
          continue;
        }
        projectile.mesh?.position.set(projectile.flight.x, projectile.flight.y, projectile.flight.z);
      }
      projectile.mesh?.rotation.set(projectile.t * 8, 0, projectile.t * 5);
      updateLandingShadow(projectile, ratio);
      projectile.trailAccumulator += flightDt;
      if (projectile.trailAccumulator >= 0.045 && ratio < 0.96) { projectile.trailAccumulator = 0; spawnProjectileTrail(projectile); }
    }
    for (let index = projectileTrails.length - 1; index >= 0; index--) {
      const trail = projectileTrails[index]; // Short-lived projectile trail mote.
      trail.age += Math.max(0, dt);
      trail.mesh.material.opacity = 0.7 * Math.max(0, 1 - trail.age / trail.maxAge);
      trail.mesh.scale.setScalar(1 + trail.age * 2.6);
      if (trail.age >= trail.maxAge) { disposeProjectileTrail(trail); projectileTrails.splice(index, 1); }
    }
    for (let index = impactEffects.length - 1; index >= 0; index--) {
      const effect = impactEffects[index]; // Dramatic impact presentation with bounded lifetime.
      effect.age += Math.max(0, dt);
      const t = Math.min(1, effect.age / effect.maxAge); // Normalized effect lifetime.
      effect.clouds.forEach((cloud, cloudIndex) => {
        const positions = cloud.geometry.attributes.position.array; // Mutated in place, avoiding per-frame objects.
        for (let particleIndex = 0; particleIndex < positions.length / 3; particleIndex++) {
          positions[particleIndex * 3] += cloud.velocities[particleIndex * 3] * dt;
          positions[particleIndex * 3 + 1] += cloud.velocities[particleIndex * 3 + 1] * dt;
          positions[particleIndex * 3 + 2] += cloud.velocities[particleIndex * 3 + 2] * dt;
          cloud.velocities[particleIndex * 3] *= Math.pow(0.055, dt);
          cloud.velocities[particleIndex * 3 + 1] -= (cloudIndex ? 1.3 : 5.8) * dt;
          cloud.velocities[particleIndex * 3 + 2] *= Math.pow(0.055, dt);
        }
        cloud.geometry.attributes.position.needsUpdate = true;
        cloud.material.opacity = (cloudIndex ? 0.62 : 0.95) * Math.max(0, 1 - t);
        cloud.material.size = (cloudIndex ? 0.2 : 0.13) * (1 + t * (cloudIndex ? 1.2 : 0.2));
      });
      effect.rings.forEach(ring => {
        const localT = Math.max(0, Math.min(1, (effect.age - ring.delay) / 0.55)); // Staggered triple shockwave.
        ring.mesh.visible = effect.age >= ring.delay;
        ring.mesh.scale.setScalar(effect.radiusTiles * (0.18 + localT * 0.98));
        ring.material.opacity = Math.sin(Math.PI * localT) * 0.72;
      });
      effect.flash.scale.setScalar(1 + t * effect.radiusTiles * 2.1);
      effect.flashMaterial.opacity = 0.95 * Math.max(0, 1 - t * 4.2);
      if (effect.age >= effect.maxAge || deps.getCurrentArea?.() !== effect.area) { disposeImpactEffect(effect); impactEffects.splice(index, 1); }
    }
  }

  function heldActions() {
    syncChargeOwner();
    if (!heldPayload() && !aimState) return [];
    if (aimState) return [
      { icon: '🎯', label: aimState.phase === 'aim' ? 'Throw' : aimState.phase==='recovering'?'Recovering…':'Throwing…', action: 'alchemy_flask_primary', style: 'primary', allowed: aimState.phase === 'aim' },
      { icon: '✕', label: 'Cancel', action: 'alchemy_flask_cancel', style: 'secondary', allowed: aimState.phase === 'aim' },
    ];
    return [{ icon: '🎯', label: flaskCharges > 0 ? 'Throw' : 'Flask recharging', action: 'alchemy_flask_primary', style: 'primary', allowed: flaskCharges > 0 }];
  }

  function primaryAction() { return aimState ? confirmThrow() : beginAim(true) && confirmThrow(); }
  function diagnostics() { return { aiming: !!aimState, phase: aimState?.phase || null, tapProgress:aimState?.tap?aimState.tap.elapsed/aimState.tap.durationS:null, itemKey: aimState?.itemKey || null, target: aimState ? { x: aimState.targetX, y: aimState.targetY, height:aimState.targetHeight } : null, sharedCharges:chargeStatus(), latestChange:'Thrown flasks fly like thrown weapons and splash at the first thing they strike. Flask Holster independently rolls up to two stocked flasks, reserves one charge per bottle, and staggers the second by the dual-wield lag. Character changes retire old flask flights.', contactKind:aimState?.contactKind || null, previewRadius:aimState ? splashRadius(aimState.definition) : null, shoulderRayTargeting:!!(aimState && shoulderViewActive()), projectileCount: projectiles.length, projectileVisuals:projectiles.map(projectile => projectile.visual), pendingHolsterDrops:projectiles.filter(projectile=>projectile.releaseDelayS>0).length, trailCount:projectileTrails.length, impactEffectCount:impactEffects.length, lastNpcThrow, lastHolsterThrow, lastSfxCue, lastImpact, rangedFlask: {loadout:rangedLoadout(),lastThrow:lastRangedThrow,lastAttempt:lastRangedAttempt,lastInput:lastRangedInput} }; }

  addEventListener('blur', () => { if (!cancelQuickFlask('blur')) cancelAim(); }); // Losing input focus cancels without consuming a flask.
  document.addEventListener?.('visibilitychange', () => { if (document.hidden) cancelQuickFlask('hidden'); });

  window.AlchemyFlasks = { chargeStatus,chargeDisplayCode,applyChargeStyle,isThrowingFlask,flightDuration,init,rangedLoadout,assignRangedFlask,selectRangedFlask,rangedFlaskEntries,renderRangedFlaskLoadout,throwSelectedRangedFlask,throwRandomLoadoutFlaskAtFeet,recordRangedInput,rangedFlaskDebug:()=>({loadout:rangedLoadout(),lastThrow:lastRangedThrow,lastAttempt:lastRangedAttempt,lastInput:lastRangedInput}), selectQuickFlask, cancelQuickFlask, quickSelectionSnapshot, isQuickFlaskActive: () => !!quickFlask, shatterBurst, showFlight, showBurst, beginAim, setTarget, setTargetFromVector, cancelAim, confirmThrow, throwFromEntity, primaryAction, heldActions, update, diagnostics, SFX_CUES, get aiming() { return !!aimState; }, MAX_THROW_RADIUS_TILES };
})();

// The shared selector presentation and contextual Potion Select adapter both
// load after game.js has created window._desktopSelectionArc.
addEventListener('load', () => {
  if (!document.querySelector('script[data-quick-potion-arc-ui]')) {
    const presentation = document.createElement('script'); // Shared visual/radius/animation treatment for toggled selector arches.
    presentation.src = 'js/quick-potion-arc-ui.js?v=20261119cheapGeometry1';
    presentation.dataset.quickPotionArcUi = '1';
    presentation.async = false;
    document.head.appendChild(presentation);
  }
  if (!document.querySelector('script[data-mobile-potion-category-drag]')) {
    const mobileTap = document.createElement('script'); // Loads the shared contextual Potion Select adapter once the base action arc exists.
    mobileTap.src = 'js/mobile-potion-category-drag.js?v=20261213combatTactics1';
    mobileTap.dataset.mobilePotionCategoryDrag = '1';
    mobileTap.async = false;
    document.head.appendChild(mobileTap);
  }
}, { once:true });
