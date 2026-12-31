(() => {
  'use strict';

  const owners = new Map(); // ownerId -> normalized claim records currently advertised by that world-interaction system.
  const pressed = new Map(); // actionId -> claim snapshot that consumed its press; keeps release paired even if proximity/UI changes before button-up.
  let revision = 0;
  let archRevision = 0; // Game's action-bar cache invalidates only when the winning visible contextual arch action changes.
  let archSignature = '[null,null,null,null,null]'; // Empty five-slot baseline; unrelated first claim must not invalidate HUD.
  const ARCH_INPUT_IDS = Object.freeze(['action1','action2','action3','action4','action5']); // Same five bound semantic inputs as the physical action arch.
  const WORLD_INPUT_IDS = Object.freeze(['enterTravel','interactA','interactB']); // Shared precedence for physical presses and their prompt hints.
  let combatResolver = () => false; // Injected player combat state; used to restrict non-loot world holds in combat.
  let contextResolver = () => false; // Injected visible action-arch override check; used to arbitrate combat even before a button is pressed.
  const interruptedHolds = new Set(); // World hold action kinds invalidated by combat until their original physical input is released.
  const contextPresses = new Map(); // Physical press ID -> captured Action 1/2 context; keeps attack suppression through prompt changes until button-up.
  const routedPresses = new Map(); // Physical source + action -> original world claim held until the correct release.
  const routedClaimCounts = new Map(); // Action -> active physical owners; legacy callbacks release only for the final owner.
  let torchArchReserved = false; // Cached reservation state invalidates the visible arch only on equip/stow transitions.
  let lastRoute = null; // Mobile-readable diagnostics for the latest resolved input and its owner.
  const exclusiveActionOwners = new Map(); // Semantic holds shared by native arch and ordinary device executors.
  const physicalPresses = new Map(); // Stable physical source -> press-time semantic action and executor, including unclaimed/default actions.
  let lastPhysical = null; // Last device edge, exposed without retaining DOM events.

  function canonicalActionId(actionId) {
    const id = String(actionId || '').trim(); // Item arch display aliases and actual physical bindings share the same owner.
    return id === 'itemAction1' ? 'action4' : id === 'itemAction2' ? 'action5' : id;
  }

  function configure(options = {}) {
    if (typeof options.isInCombat === 'function') combatResolver = options.isInCombat;
    if (typeof options.isContextOverride === 'function') contextResolver = options.isContextOverride;
  }

  function safeContextOverride(actionId) {
    try { return !!contextResolver(actionId); }
    catch (error) { console.warn('[GameplayInputRouter] context resolver failed', error); return false; }
  }

  function beginContextPress(pressId, actionId, label = actionId, holdTargetId = null) {
    pressId = String(pressId || '').trim();
    actionId = canonicalActionId(actionId);
    if (!pressId || (actionId !== 'action1' && actionId !== 'action2' && actionId !== 'interactA' && actionId !== 'interactB')) return false;
    if (contextPresses.has(pressId)) return true; // Repeats never replace the owner of an already-held button.
    contextPresses.set(pressId, Object.freeze({ actionId, label: String(label || actionId), chestInteraction: isChestAction(label), holdTargetId })); // Each press has a unique immutable identity, even when the same physical source is reused.
    revision++;
    return true;
  }

  // Continuous world holds must own a real Interact A/B press, not a stale arch label or ordinary attack.
  function getWorldContextPress(label) {
    for (const press of contextPresses.values()) {
      if ((press.actionId === 'interactA' || press.actionId === 'interactB') && press.label === label) return press;
    }
    return null;
  }
  function hasWorldContextPress(label) { return getWorldContextPress(label) !== null; }

  function endContextPress(pressId) {
    const changed = contextPresses.delete(String(pressId || ''));
    if (changed) revision++;
    return changed;
  }

  function isAttackBlocked() {
    // The first two contextual action slots suppress *all* attacks, including when
    // their original press outlives the visible prompt. Action 3/other claims do not.
    if (contextPresses.size) return true;
    for (const id of ['action1','action2','interactA','interactB']) if (pressed.has(id)) return true;
    return isClaimed('action1') || isClaimed('action2')
      || safeContextOverride('action1') || safeContextOverride('action2');
  }

  function isInCombat() {
    try { return !!combatResolver(); }
    catch (error) { console.warn('[GameplayInputRouter] combat resolver failed', error); return false; }
  }

  const WORLD_HOLD_ACTION_IDS = new Set(['nest_take', 'bandit_tent_interact', 'corpse_hold_loot', 'hive_harvest']); // Loot/collection holds use separate world inputs and are permitted during combat.
  const CHEST_ACTION_IDS = new Set(['obj_open_treasure_chest','obj_pick_cave_cache','obj_balcony_open','obj_pick_bandit_chest','obj_pick_fort_chest','obj_claim_puzzle_treasure']); // Locked world chests and puzzle rewards.
  function isChestAction(button) {
    const id = typeof button === 'string' ? button : String(button?.action || '');
    return CHEST_ACTION_IDS.has(id) || button?.chestInteraction === true || (id.startsWith('dev_ruin_world_') && window.DevRandomRuinInteractions?.isChestAction?.(id) === true);
  }
  function canOfferWorldAction(button) {
    const actionId = typeof button === 'string' ? button : String(button?.action || '');
    const hold = WORLD_HOLD_ACTION_IDS.has(actionId) || (button && typeof button === 'object'
      && button.worldInteraction === true && (button.holdToCommit === true || button.requiresHold === true || Number(button.holdSeconds) > 0));
    if (typeof button?.holdTargetId === 'string' && button.holdTargetId.startsWith('wagon-repair:')) return true; // Repair stages are permanent; attacks interrupt the hold, not the progress.
    const recall = button?.combatRestricted === true || (typeof button?.holdTargetId === 'string' && button.holdTargetId.startsWith('companion-totem:')); // Root Totem recall is not corpse loot.
    if (recall) return !isInCombat();
    return isChestAction(button) || WORLD_HOLD_ACTION_IDS.has(actionId) || !hold || !isInCombat();
  }

  function canContinueHold(kind, held) {
    kind = String(kind || '').trim();
    if (!kind) return false;
    if (!held) { interruptedHolds.delete(kind); return false; }
    if (kind !== 'companion_revive' && !WORLD_HOLD_ACTION_IDS.has(kind) && isInCombat()) interruptedHolds.add(kind); // Only unrelated restricted holds latch on combat entry.
    return !interruptedHolds.has(kind); // Combat ending mid-press must not resume a restricted hold.
  }

  function resolve(actionId) {
    actionId = canonicalActionId(actionId);
    const active = pressed.get(actionId);
    if (active) return { actionId, ownerId: active.ownerId, kind: 'owned', label: active.label };
    const claim = claimFor(actionId);
    if (claim) return { actionId, ownerId: claim.ownerId, kind: 'claim', label: claim.label };
    for (const [pressId, press] of contextPresses) {
      if (press.actionId === actionId) return { actionId, ownerId: pressId, kind: 'context-press', label: press.label };
    }
    if (safeContextOverride(actionId)) return { actionId, ownerId: 'visible-context', kind: 'context', label: actionId };
    return { actionId, ownerId: 'gameplay', kind: 'default', label: actionId };
  }

  function route(actionId, phase = 'press', detail = null, fallback = null) {
    actionId = canonicalActionId(actionId);
    if (!actionId) return false;
    const source = String(detail?.source || 'gameplay'); // Physical source from the keyboard, controller, mouse, or touch adapter.
    const key = JSON.stringify([source, actionId]); // Paired source/action identity prevents one device releasing another's claim.
    const owned = routedPresses.get(key);
    const resolution = resolve(actionId);
    if (phase === 'release' || phase === 'cancel') {
      if (owned) {
        routedPresses.delete(key);
        const remaining = (routedClaimCounts.get(actionId) || 1) - 1; // Keep the legacy claim active for other devices.
        if (remaining > 0) routedClaimCounts.set(actionId, remaining);
        else {
          routedClaimCounts.delete(actionId);
          dispatch(actionId, phase, detail);
        }
        lastRoute = { ...resolution, phase, claimed: true, source, ownerId: owned.ownerId };
        return true;
      }
      if (routedClaimCounts.has(actionId)) {
        lastRoute = { ...resolution, phase, claimed: false, source }; // Unpaired releases cannot end another press.
        return false;
      }
      const claimed = dispatch(actionId, phase, detail); // Legacy direct claim callbacks remain compatible.
      lastRoute = { ...resolution, phase, claimed, source };
      return claimed || (typeof fallback === 'function' && fallback() === true);
    }
    if (owned) {
      lastRoute = { ...resolution, phase, claimed: true, source, ownerId: owned.ownerId };
      return true;
    }
    const existing = pressed.get(actionId);
    const claim = claimFor(actionId);
    if (claim) { // New device presses must not inherit a vanished prompt merely because another device still owns its earlier press.
      const count = routedClaimCounts.get(actionId) || 0; // Repeat/parallel presses share one world onPress event.
      const claimed = count > 0 || dispatch(actionId, phase, detail);
      if (claimed) {
        routedPresses.set(key, { source, actionId, ownerId: (existing || claim).ownerId });
        routedClaimCounts.set(actionId, count + 1);
        lastRoute = { ...resolution, phase, claimed: true, source };
        return true;
      }
    }
    lastRoute = { ...resolution, phase, claimed: false, source };
    return typeof fallback === 'function' ? fallback() === true : false;
  }

  // The outer input boundary owns physical edges; route() below that boundary
  // arbitrates contextual world claims. Device adapters may supply a gesture
  // executor, but never get to reinterpret the original action on release.
  function detachPhysical(press) {
    if(physicalPresses.get(press.source)!==press)return;
    physicalPresses.delete(press.source);
    if(exclusiveActionOwners.get(press.actionId)===press.source)exclusiveActionOwners.delete(press.actionId);
  }

  // Only physical edges and actual claim callbacks are measured, never held-input frames.
  function traceInputCallback(label, callback, eventTimestamp) {
    const recorder = window.GameplayHitchRecorder; // Existing opt-in interval recorder; no new scheduler.
    let token = null;
    try { token = recorder?.beginActivity?.(label,eventTimestamp); } catch (_) { /* Diagnostics cannot block input. */ }
    try { return callback(); }
    finally { try { recorder?.endActivity?.(token); } catch (_) { /* Preserve callback result/error. */ } }
  }

  function runPhysicalExecutor(press, phase, detail, asMethod = false) {
    const executor = press.executor; // Preserve the original direct-call receiver on press/error-cancel and method receiver on release.
    const recorder = window.GameplayHitchRecorder; // Avoid labels and closure allocation when tracing is disabled.
    if (!recorder?.isEnabled?.()) return asMethod ? press.executor(press.actionId, phase, detail) : executor(press.actionId, phase, detail);
    return traceInputCallback(`input: ${press.source} ${phase} -> ${press.actionId}`, () =>
      asMethod ? press.executor(press.actionId, phase, detail) : executor(press.actionId, phase, detail),detail?.event?.timeStamp);
  }

  function routePhysical(actionId, phase, detail, executor) {
    const source = String(detail?.source || ''); // Stable physical source across remaps, HUD changes and browser duplicate releases.
    if (!source || !['press','release','cancel'].includes(phase)) return false;
    const owned = physicalPresses.get(source);
    if (phase === 'press') {
      if (owned) return true;
      if (!actionId || typeof executor !== 'function') return false;
      actionId=canonicalActionId(actionId);
      if(detail.exclusive && exclusiveActionOwners.has(actionId))return false;
      const press = { source, actionId, executor }; // The same executor gets the release even when the binding changes.
      physicalPresses.set(source, press);
      if(detail.exclusive)exclusiveActionOwners.set(actionId,source);
      lastPhysical = { source, actionId: press.actionId, phase };
      try { if (runPhysicalExecutor(press, phase, detail) === false) { detachPhysical(press); return false; } }
      catch (error) {
        detachPhysical(press);
        try { runPhysicalExecutor(press, 'cancel', {source}); } catch (_) { /* Preserve the original exception. */ }
        throw error;
      }
      return true;
    }
    if (!owned) return false; // An unmatched/duplicate release must never start or commit gameplay.
    detachPhysical(owned);
    lastPhysical = { source, actionId: owned.actionId, phase };
    runPhysicalExecutor(owned, phase, detail, true);
    return true;
  }

  function tapPhysical(actionId, detail, executor) {
    if (hasPhysicalSource(detail?.source)) return false; // A synthetic tap must not terminate an existing hold.
    if (!routePhysical(actionId, 'press', detail, executor)) return false;
    return routePhysical(null, 'release', detail);
  }

  function routeClaimInput(actionId, phase, detail) {
    return routePhysical(actionId, phase, detail, (id, edge, eventDetail) => route(id, edge, eventDetail));
  }

  // A feature may retain its gesture math, but all press/release/cancel edges
  // pass through the same physical owner. The adapter owns no second lifecycle.
  function bindPointerGesture(target, actionId, namespace, handlers) {
    if (!target?.addEventListener) return;
    const sourceFor = event => namespace + ':' + event.pointerId; // Shared identity for capture, loss and physical release.
    target.addEventListener('pointerdown', event => {
      routePhysical(actionId, 'press', {source:sourceFor(event),event,exclusive:handlers.exclusive===true}, (_id, phase, detail) => {
        if (phase === 'press') return handlers.press(detail.event);
        const terminal = detail.event || {pointerId:event.pointerId,type:'pointercancel'};
        return phase === 'release' ? handlers.release?.(terminal) : handlers.cancel?.(terminal);
      });
    });
    if (handlers.move) target.addEventListener('pointermove', event => {
      if (hasPhysicalSource(sourceFor(event))) handlers.move(event);
    });
    target.addEventListener('pointerup', event => routePhysical(null,'release',{source:sourceFor(event),event}));
    const cancel = event => routePhysical(null,'cancel',{source:sourceFor(event),event});
    target.addEventListener('pointercancel', cancel);
    target.addEventListener('lostpointercapture', cancel);
  }

  function hasPhysicalSource(source) { return physicalPresses.has(String(source)); }
  function ownsPhysicalWorldInput(source) { return isWorldInput(physicalPresses.get(String(source))?.actionId); }

  function cancelPhysical(prefix = '') {
    for (const source of [...physicalPresses.keys()]) {
      if (!source.startsWith(prefix)) continue;
      try { routePhysical(null, 'cancel', { source }); }
      catch (error) { console.warn('[GameplayInputRouter] physical cancellation failed', source, error); }
    }
  }

  // Target providers supply already-tested geometry and reach. The router owns
  // input precedence, not raycasting or the choice of which object is hittable.
  const CLAIM_PRIORITY = Object.freeze({
    festivalPickup:65, npcCommand:500, mounted:990, equippedUtility:1000,
    ruinControl:1000, ruinNavigation:10000, areaNavigation:100000,
  }); // Named precedence bands; legacy numeric priorities remain supported.
  function claimPriority(raw) {
    const category = raw?.priorityClass; // Semantic category declared by the provider.
    const local = Number(raw?.priority) || 0; // Existing local control order, e.g. within a ruin.
    return Object.hasOwn(CLAIM_PRIORITY, category) ? CLAIM_PRIORITY[category] + local : local;
  }
  function isNavigationClaim(claim) {
    return claim?.actionId === 'enterTravel' && (claim.priorityClass === 'areaNavigation' || claim.priorityClass === 'ruinNavigation');
  }
  function outranks(claim, best) {
    if (!best) return true;
    const navigation = isNavigationClaim(claim), previousNavigation = isNavigationClaim(best); // Navigation reservation must agree with the arch.
    if (navigation !== previousNavigation) return navigation;
    return claim.priority > best.priority || (claim.priority === best.priority && claim.order < best.order);
  }
  function selectNavigationRows(rows, keepWinner = false) {
    const navigation = rows.find(row => row.navigationAction); // Providers rank geometric candidates before this input-policy step.
    return {navigation, rows: navigation ? rows.filter(row => (keepWinner && row === navigation)
      || (!row.navigationAction && (row.inputAction !== 'action3' || (row.controlState && row.fixedInput === true)))) : rows}; // A control state reserves its own physical Action 3; travel is independent.
  }
  function orderActionButtons(buttons, navigation, promoteHarvest = true) {
    // Mutates only the caller's newly built candidate array, never a provider's cached rows.
    if (promoteHarvest) {
      const harvestIndex = buttons.findIndex(button => button.action === 'harvest' && button.allowed);
      if (harvestIndex > 0) buttons.unshift(buttons.splice(harvestIndex, 1)[0]);
    }
    if (navigation) buttons.push(navigation);
    return buttons;
  }
  function dungeonJumpOwnsButton(device, button, heldShift, bindings, area) {
    return device === 'controller' && !!button && !heldShift?.bindings?.[button]
      && area === 'map_i_dev_random_ruin'
      && (bindings?.jump === button || (!bindings?.jump && bindings?.interact === button));
  }
  function worldInputForSlot(actionId) {
    return actionId === 'action1' ? 'interactA' : actionId === 'action2' ? 'interactB' : actionId;
  }
  function isWorldInput(actionId) { return WORLD_INPUT_IDS.includes(actionId); }

  // Resolve logical world ownership before equipment or touch-arch placement.
  // Equipment actions retain authored slots even when the touch arch is displaced.
  function resolveEquipmentButton(slot, visible, equipped, isWorldAction) {
    if (visible && !visible.navigationAction) {
      if (isWorldAction(visible)) {
        if (slot >= 3 && !isWorldInput(visible.worldInput || worldInputForSlot(visible.inputAction))) return visible;
      } else if (visible.contextualHeldItem || !equipped.some(button => button.action === visible.action)) {
        return visible; // Specialized held-item/utility actions retain their own provider.
      }
    }
    return equipped[slot - 1] || null;
  }

  function assignWorldInputs(buttons, isWorldAction) {
    const used = new Set(); // Explicit provider assignments reserve logical slots.
    for (const button of buttons) {
      if (!isWorldAction(button) || button.allowed === false) continue;
      const id = worldInputForSlot(button.worldInput || button.inputAction);
      if (id === 'interactA' || id === 'interactB') used.add(id);
    }
    return buttons.map(button => {
      if (!isWorldAction(button)) return button;
      const explicit = worldInputForSlot(button.worldInput || button.inputAction);
      if (explicit === 'interactA' || explicit === 'interactB') return { ...button, worldInput: explicit };
      if (explicit && explicit !== 'interact') return button; // Native and additional explicit controls retain their bindings.
      const id = ['interactA','interactB'].find(candidate => !used.has(candidate));
      if (id && button.allowed !== false) used.add(id);
      return { ...button, worldInput: id || null };
    });
  }

  function resolveWorldBindingAction(button, bindings, available, shiftedAction) {
    if (!button) return null;
    for (const actionId of WORLD_INPUT_IDS) {
      if ((bindings?.[actionId] === button || shiftedAction === actionId) && available(actionId)) return actionId;
    }
    return null;
  }

  function resolveBindingAction(device, button, heldShift, bindings, actionContext, area, pickupAvailable, worldAvailable) {
    const shiftedAction = heldShift?.bindings?.[button]; // The held mode may supply either a world input or an ordinary fallback.
    const worldAction = worldAvailable && resolveWorldBindingAction(button, bindings, worldAvailable, shiftedAction);
    if (worldAction) return worldAction;
    if (shiftedAction && (!worldAvailable || !isWorldInput(shiftedAction))) return shiftedAction;
    if (dungeonJumpOwnsButton(device, button, null, bindings, area)) return 'jump'; // Any eligible shifted action already won above.
    // Pads have no Jump binding of their own, so while a mount or wagon claims Jump the confirm button does it.
    if (device === 'controller' && !bindings.jump && bindings.interact === button && isClaimed('jump')) return 'jump';
    if (bindings.toolSelect === button && pickupAvailable?.()) return 'toolSelect';
    return Object.keys(bindings).find(actionId => bindings[actionId] === button && actionContext(actionId) === 'gameplay') || null;
  }
  function canStartSelector(actionId, available) {
    return !isClaimed(actionId) && available(); // A selector cannot take a registered contextual action; lazily evaluate its eligibility.
  }
  function resolveVisibleSlotButton(buttons, slotIndex, heldMode, sitInteraction, element, jugHeld, torchHeld) {
    if (buttons.some(button => button.navigationAction)) return createActionArchLayout(buttons, heldMode, sitInteraction).slots[slotIndex - 1] || null;
    if ((jugHeld && slotIndex <= 3) || (torchHeld && slotIndex <= 2)) return buttons[slotIndex - 1] || null;
    const action = element?.classList.contains('abt-hidden') ? null : element?.dataset.action; // Use the rendered contextual action only if it still exists.
    return element ? (action && buttons.find(button => button.action === action)) || null : buttons[slotIndex - 1] || null;
  }
  let archClaimsCache = {revision:-1,buttons:null}; // Cached projected claims; renderers do not scan providers every frame.
  function getArchRevision() {
    const held = window.AdventuringTools?.isHoldingTorch?.() === true; // Only equip/stow changes can invalidate this reservation.
    if (held !== torchArchReserved) { torchArchReserved = held; refreshArchRevision(); }
    return archRevision;
  }
  function archClaimFor(actionId) {
    const claim = claimFor(actionId);
    const interaction = worldInputForSlot(actionId);
    if (interaction === actionId || window.AdventuringTools?.isHoldingTorch?.()) return claim;
    const worldClaim = claimFor(interaction); // World holds may use the same touch slot as a tool action.
    return worldClaim?.showInArch ? worldClaim : claim;
  }

  function activeArchClaimButtons() {
    const revision = getArchRevision();
    if (archClaimsCache.revision === revision) return archClaimsCache.buttons;
    const buttons = ARCH_INPUT_IDS.map(actionId => {
      const claim = archClaimFor(actionId);
      return claim?.showInArch ? {action:'context_arch_' + actionId,inputAction:claim.actionId,
        label:claim.label,icon:claim.hudIcon,style:'secondary',allowed:true,worldInteraction:true} : null;
    });
    archClaimsCache = {revision,buttons};
    return buttons;
  }

  // Seated controls are a physical state, not world claims. The optional
  // third control is contextual to the seat; prayer takes precedence at a temple.
  function overflowButton(kind, choices, controlState=null) {
    const world=kind==='world';
    return {action:'overflow_'+kind,label:'More…',icon:'⋯',style:'secondary',
      allowed:choices.some(b=>b.allowed!==false),overflowChoices:choices,
      inputAction:world?'interactB':'action3',worldInput:world?'interactB':null,
      worldInteraction:world,controlState,fixedInput:!world,promptRoot:choices[0]?.promptRoot||null};
  }
  function projectWorldOverflow(buttons,isWorldAction) {
    const candidates=buttons.filter(b=>isWorldAction(b)&&
      (!b.worldInput||['interactA','interactB'].includes(b.worldInput))&&
      (!b.inputAction||['interact','action1','action2','interactA','interactB'].includes(b.inputAction)));
    if(candidates.length<=2)return buttons;
    const eligible=b=>b.allowed!==false&&canOfferWorldAction(b); // Combat-ineligible holds cannot take the primary slot.
    const first=candidates.find(b=>b.worldInput==='interactA'&&eligible(b))||candidates.find(eligible)||candidates[0];
    const remaining=candidates.filter(b=>b!==first).map(b=>canOfferWorldAction(b)?b:{...b,allowed:false});
    let inserted=false; // Keep equipment and dedicated travel/native rows in their original order.
    return buttons.flatMap(b=>{
      if(!candidates.includes(b))return [b];
      if(inserted)return [];
      inserted=true;return [{...first,worldInput:'interactA',allowed:eligible(first)},overflowButton('world',remaining)];
    });
  }
  function projectControlOverflow(buttons,state) {
    const controls=buttons.filter(b=>b.controlState===state);
    if(controls.length<=3)return buttons;
    const more=overflowButton('control',controls.slice(2),state);
    return buttons.flatMap(b=>b===controls[2]?[more]:controls.indexOf(b)>2?[]:[b]);
  }
  function stickForOverflowOpener(source) {
    return window.ControllerSelectionUI?.stickForOpener?.(source) ?? (/^(?:controller:)?(?:Button(?:[0-3]|9|11)|RightStick(?:Left|Right|Up|Down))$/.test(source||'')?'left':'right');
  }
  function overflowNeedsHold(b) {
    return !!(b.requiresHold||b.holdToCommit||Number(b.holdSeconds)>0||['nest_take','corpse_hold_loot','hive_harvest','bandit_tent_interact','campfire_menu'].includes(b.action));
  }
  function seatedControlButtons(seat, waitAvailable, prayer, meal) {
    if (!seat) return [];
    const ready = seat.phase === 'active'; // Prevent actions during sit/stand animation.
    const extras = ready ? [prayer,meal].filter(Boolean) : []; // One optional physical Action 3.
    return [
      {icon:'🧍',label:'Stand',action:'obj_stand',style:'primary',allowed:ready},
      {icon:'⏳',label:'Wait',action:'calendar_wait',style:'secondary',allowed:ready && !!waitAvailable},
      ...extras,
    ].map((button,index) => ({...button, inputAction:'action'+(index+1), fixedInput:true,
      controlState:'seated',worldInput:null,worldInteraction:false,promptRoot:null}));
  }

  function createSeatedControlExecutor(seat, getSeat, getButton, execute) {
    let selected = null; // Capture action and seat on press; never reinterpret a stale release.
    return (actionId,phase) => {
      if (phase === 'press') {
        selected = getButton(actionId);
        return true; // An empty slot still consumes the seated input.
      }
      if (phase === 'release' && selected?.allowed !== false && selected && getSeat() === seat && seat.phase === 'active') {
        const current = getButton(actionId);
        if (current?.action === selected.action && current.allowed !== false) execute(current);
      }
      selected = null;
      return true;
    };
  }

  // Exclusive rope controls reserve the arch; the native Dodge owns jump-off.
  function ropeControlButtons(ride) {
    if (!ride) return [];
    return [{icon:'✋',label:ride.shaftRopeId?'Hold to Brake':'Hold to Stop / Adjust Rope',
      action:'rope_brake',style:'secondary',allowed:true,inputAction:'action2',fixedInput:true,
      controlState:'rope',worldInput:null,worldInteraction:false,promptRoot:null}];
  }

  function createRopeControlExecutor(ride, getRide, getButton, brake) {
    const rideEpoch = ride.rideEpoch; // Each catch, including a re-catch of the same rope, has its own press lifetime.
    const stillRiding = () => getRide()===ride && ride.rideEpoch===rideEpoch;
    let braking = false; // Captured press owns only its original ride's brake.
    return (actionId,phase) => {
      if (phase === 'press') {
        const button=getButton(actionId);
        if (stillRiding() && button?.allowed !== false && button?.action==='rope_brake') {
          braking=brake(ride,true)===true;
        }
      } else if (braking) {
        if (stillRiding()) brake(ride,false,phase==='cancel');
        braking=false;
      }
      return true; // Empty slots also consume input rather than attack.
    };
  }

  function createActionArchLayout(buttons, heldMode, sitInteraction) {
    const nonClimbBtns = buttons.filter(b => b.action !== 'climb_branch' && b.nativeInput !== true); // Only these occupy the five physical action buttons.
    const exclusiveState = sitInteraction ? 'seated' : nonClimbBtns.some(button=>button.controlState==='rope') ? 'rope' : null; // Exclusive control states bypass claims and equipment overlays.
    if (exclusiveState) {
      const slots = new Array(5);
      for (const button of nonClimbBtns) {
        const slot = ARCH_INPUT_IDS.indexOf(button.inputAction);
        if (button.controlState === exclusiveState && slot >= 0 && slot < 3) slots[slot] = button;
      }
      return {nonClimbBtns,toolBtns:nonClimbBtns,itemBtns:[],slots};
    }
    const isItemButton = b => b.inputAction === 'itemAction1' || b.inputAction === 'itemAction2'
      || b.action === 'consume_held_item' || b.action === 'consume_food_item' || b.action === 'play_instrument'
      || b.action.startsWith('alchemy_flask_') || b.action.startsWith('plant_')
      || b.action.startsWith('place_') || b.action.startsWith('spawn_'); // Item-owned actions use separate arch slots in tool mode.
    const {navigation, rows: ordinary} = selectNavigationRows(nonClimbBtns); // Reserve Action 3 without consuming Action 1/2 or item slots.
    const toolBtns = ordinary.filter(b => !isItemButton(b)); // Used by active-action selection and the physical tool arch.
    const itemBtns = ordinary.filter(isItemButton); // Used by the physical item arch.
    const slots = heldMode === 'item' && !sitInteraction
      ? (navigation ? [ordinary[0], ordinary[1], navigation, ordinary[2], ordinary[3]] : [ordinary[0], ordinary[1], ordinary[2], ordinary[3], ordinary[4]])
      : [toolBtns[0], toolBtns[1], toolBtns[2], itemBtns[0], itemBtns[1]]; // One layout supplies both the buttons and their floating hints.
    if (navigation) slots[2] = navigation;
    // Explicit provider-owned controls already have physical slots assigned.
    // Keep those slots even when a lower-numbered control is absent or filtered.
    if (ordinary.some(button => button.fixedInput === true)) {
      const pinned = new Set(); // Only fixed physical controls, never ordinary item-mode metadata.
      const fixedSlots = new Array(5);
      const controlOwnsAction3 = ordinary.some(button => button.controlState && button.fixedInput && canonicalActionId(button.inputAction)==='action3'); // Control-state overflow must retain Action 3.
      if (navigation && !controlOwnsAction3) fixedSlots[2] = navigation;
      for (const button of ordinary) {
        if (button.fixedInput !== true) continue;
        const index = ARCH_INPUT_IDS.indexOf(canonicalActionId(button.inputAction));
        if (index < 0) continue;
        pinned.add(button);
        if (!fixedSlots[index]) fixedSlots[index] = button;
      }
      if (navigation && controlOwnsAction3) {
        const travelSlot = [3,4].find(index=>!fixedSlots[index]); // Dedicated travel retains a touch slot without stealing Action 3.
        if (travelSlot!==undefined) fixedSlots[travelSlot]=navigation;
      }
      const freeTools = toolBtns.filter(button=>!pinned.has(button));
      const freeItems = itemBtns.filter(button=>!pinned.has(button));
      let nextTool=0,nextItem=0,nextOrdinary=0;
      const freeOrdinary = ordinary.filter(button=>!pinned.has(button));
      for (let index=0;index<5;index++) {
        if (!fixedSlots[index]) fixedSlots[index] = heldMode === 'item' && !sitInteraction ? freeOrdinary[nextOrdinary++]
          : index < 3 ? freeTools[nextTool++] : freeItems[nextItem++];
        slots[index] = fixedSlots[index];
      }
    }
    const contextualButtons = activeArchClaimButtons(); // Cached by router revision so this adds no per-frame claim-owner scans.
    for (let i = 0; i < contextualButtons.length; i++) {
      if (contextualButtons[i] && !(navigation && (i === 2 || slots[i]?.navigationAction))) slots[i] = contextualButtons[i]; // A lower-priority contextual arch overlay cannot hide the reserved door.
      // The actual callback and priority remain owned by the canonical input router.
    }
    return { nonClimbBtns, toolBtns, itemBtns, slots };
  }

  function normalize(ownerId, raw, index) {
    const actionId=canonicalActionId(raw?.actionId);
    if(!actionId)return null;
    return {
      ownerId,
      actionId,
      label:String(raw?.label||actionId),
      hudIcon:String(raw?.hudIcon || '✋'), // Shared action arch renders this icon for opt-in contextual world actions.
      chestInteraction:raw?.chestInteraction === true, // Identifies chest claims in the shared interaction registry.
      showInArch:raw?.showInArch === true && (ARCH_INPUT_IDS.includes(actionId) || isWorldInput(actionId)), // HUD claims must use real physical tool slots.
      priorityClass:Object.hasOwn(CLAIM_PRIORITY, raw?.priorityClass) ? raw.priorityClass : null, // Named input precedence shown in mobile diagnostics.
      priority:claimPriority(raw),
      order:index,
      onPress:typeof raw?.onPress==='function'?raw.onPress:null,
      onRelease:typeof raw?.onRelease==='function'?raw.onRelease:null,
    };
  }

  function setClaims(ownerId, claims = []) {
    ownerId=String(ownerId||'').trim();
    if(!ownerId)return false;
    const normalized=(Array.isArray(claims)?claims:[]).map((claim,index)=>normalize(ownerId,claim,index)).filter(Boolean);
    if(normalized.length)owners.set(ownerId,normalized);
    else owners.delete(ownerId);
    revision++;
    refreshArchRevision(); // Changing a claim can expose or conceal a higher-priority contextual HUD action.
    return true;
  }

  function clearClaims(ownerId) {
    ownerId=String(ownerId||'').trim();
    if(!ownerId)return false;
    const changed=owners.delete(ownerId);
    if(changed){revision++;refreshArchRevision();}
    return changed;
  }

  function claimFor(actionId) {
    actionId=canonicalActionId(actionId);
    if ((actionId === 'action1' || actionId === 'action2') && window.AdventuringTools?.isHoldingTorch?.()) return null; // Torch owns these slots without manufacturing a competing claim.
    let best=null;
    for(const claims of owners.values()){
      for(const claim of claims){
        if(claim.actionId!==actionId)continue;
        if(outranks(claim,best))best=claim;
      }
    }
    return best;
  }

  function refreshArchRevision() {
    const next = ARCH_INPUT_IDS.map(actionId => {
      const claim = archClaimFor(actionId);
      return claim?.showInArch ? [claim.actionId,claim.ownerId,claim.label,claim.hudIcon,claim.priority] : null;
    }); // Only changes to the winning visible claims affect the rendered HUD; invisible claims do not churn its cache.
    const signature = JSON.stringify(next);
    if (signature === archSignature) return;
    archSignature = signature;
    archRevision++;
  }

  function isClaimed(actionId) {
    return !!claimFor(actionId);
  }

  function dispatch(actionId, phase = 'press', detail = null) {
    actionId=canonicalActionId(actionId);
    if(!actionId)return false;
    if(phase==='release'){
      const active=pressed.get(actionId);
      if(!active)return false; // Do not swallow a weapon release if that weapon owned the original press before a nearby interaction appeared.
      pressed.delete(actionId);
      try{active.onRelease?.(detail);}catch(error){console.warn('[WorldActionInputClaims] release failed',active.ownerId,actionId,error);}
      return true;
    }
    if(phase==='cancel'){
      const active=pressed.get(actionId);
      if(!active)return false;
      pressed.delete(actionId);
      try{active.onRelease?.({...detail,canceled:true});}catch(error){console.warn('[WorldActionInputClaims] cancel failed',active.ownerId,actionId,error);}
      return true;
    }
    if(pressed.has(actionId))return true; // Press ownership survives prompt disappearance and keyboard/controller repeat.
    const claim=claimFor(actionId);
    if(!claim)return false;
    window.BandageSystem?.cancel?.('world-interaction', { action:actionId, owner:claim.ownerId }); // Only actual new presses interrupt; claim queries and releases do not.
    pressed.set(actionId,claim);
    try{
      if (window.GameplayHitchRecorder?.isEnabled?.()) traceInputCallback(`input claim: ${claim.ownerId} ${actionId} press`, () => claim.onPress?.(detail));
      else claim.onPress?.(detail);
    }catch(error){console.warn('[WorldActionInputClaims] press failed',claim.ownerId,actionId,error);}
    return true;
  }

  function snapshot() {
    const claims=[];
    for(const [ownerId,list] of owners)for(const claim of list)claims.push({ownerId,actionId:claim.actionId,label:claim.label,priority:claim.priority,priorityClass:claim.priorityClass,showInArch:claim.showInArch});
    return {
      revision,
      claims,
      pressed:[...pressed.entries()].map(([actionId,claim])=>({actionId,ownerId:claim.ownerId,label:claim.label})),
      interruptedHolds:[...interruptedHolds],
      contextPresses:[...contextPresses.entries()].map(([pressId,press]) => ({ pressId, ...press })),
      routedPresses:[...routedPresses.values()].map(press => ({ ...press })),
      attackBlocked:isAttackBlocked(),
      lastRoute,
      exclusiveActionOwners:[...exclusiveActionOwners.entries()].map(([actionId,source])=>({actionId,source})),
      physicalPresses:[...physicalPresses.values()].map(({source,actionId}) => ({source,actionId})),
      lastPhysical,
    };
  }

  const router=Object.freeze({
    configure,
    projectWorldOverflow, projectControlOverflow, stickForOverflowOpener, overflowNeedsHold,
    seatedControlsOwned: true, // Legacy DOM interception bridges defer to canonical physical routing.
    seatedControlButtons,
    createSeatedControlExecutor,
    ropeControlButtons,
    createRopeControlExecutor,
    canonicalActionId,
    worldInputForSlot,
    assignWorldInputs,
    resolveEquipmentButton,
    isWorldInput,
    resolveWorldBindingAction,
    isNavigationClaim,
    route,
    routePhysical,
    tapPhysical,
    routeClaimInput,
    bindPointerGesture,
    cancelPhysical,
    hasPhysical: hasPhysicalSource,
    ownsPhysicalWorldInput,
    resolve,
    beginContextPress,
    hasWorldContextPress,
    getWorldContextPress,
    endContextPress,
    isAttackBlocked,
    isInCombat,
    canOfferWorldAction,
    isChestAction,
    canContinueHold,
    setClaims,
    clearClaims,
    isClaimed,
    hasClaim:isClaimed, // Backward-compatible semantic used by early selector arbitration in game.js; keeps potion/ammo/item selectors from pre-empting a visible world interaction.
    claimFor,
    getRevision: () => revision, // General input claim version for diagnostics.
    getArchRevision,
    createActionArchLayout,
    selectNavigationRows,
    orderActionButtons,
    resolveBindingAction,
    dungeonJumpOwnsButton,
    canStartSelector,
    resolveVisibleSlotButton,
    dispatch,
    snapshot,
  });
  window.GameplayInputRouter=router; // Canonical shared gameplay input arbitration (device-neutral).
  window.WorldActionInputClaims=router; // Existing world-interaction providers keep their established claim API.
  window.addEventListener?.('blur', () => {
    cancelPhysical();
    for (const press of [...routedPresses.values()]) route(press.actionId, 'cancel', { source: press.source });
    for (const id of [...pressed.keys()]) dispatch(id, 'cancel', { source: 'window-blur' });
    interruptedHolds.clear();
    contextPresses.clear();
  });
  if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', () => {
    if (!document.hidden) return;
    cancelPhysical();
    for (const press of [...routedPresses.values()]) route(press.actionId, 'cancel', { source: press.source });
    for (const id of [...pressed.keys()]) dispatch(id, 'cancel', { source: 'hidden' });
    interruptedHolds.clear();
    contextPresses.clear();
  });
})();
