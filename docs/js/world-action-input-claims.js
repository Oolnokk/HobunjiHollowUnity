(() => {
  'use strict';

  const owners = new Map(); // ownerId -> normalized claim records currently advertised by that world-interaction system.
  const pressed = new Map(); // actionId -> claim snapshot that consumed its press; keeps release paired even if proximity/UI changes before button-up.
  let revision = 0;
  let archRevision = 0; // Game's action-bar cache invalidates only when the winning visible contextual arch action changes.
  let archSignature = '[null,null,null,null,null]'; // Empty five-slot baseline; unrelated first claim must not invalidate HUD.
  const ARCH_INPUT_IDS = Object.freeze(['action1','action2','action3','action4','action5']); // Same five bound semantic inputs as the physical action arch.
  let combatResolver = () => false; // Injected player combat state; used to prevent beginning or resuming world hold interactions in combat.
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

  function configure(options = {}) {
    if (typeof options.isInCombat === 'function') combatResolver = options.isInCombat;
    if (typeof options.isContextOverride === 'function') contextResolver = options.isContextOverride;
  }

  function safeContextOverride(actionId) {
    try { return !!contextResolver(actionId); }
    catch (error) { console.warn('[GameplayInputRouter] context resolver failed', error); return false; }
  }

  function beginContextPress(pressId, actionId, label = actionId) {
    pressId = String(pressId || '').trim();
    actionId = String(actionId || '').trim();
    if (!pressId || (actionId !== 'action1' && actionId !== 'action2')) return false;
    if (contextPresses.has(pressId)) return true; // Repeats never replace the owner of an already-held button.
    contextPresses.set(pressId, { actionId, label: String(label || actionId), chestInteraction: isChestAction(label) });
    revision++;
    return true;
  }

  function endContextPress(pressId) {
    const changed = contextPresses.delete(String(pressId || ''));
    if (changed) revision++;
    return changed;
  }

  function isAttackBlocked() {
    // The first two contextual action slots suppress *all* attacks, including when
    // their original press outlives the visible prompt. Action 3/other claims do not.
    for (const press of contextPresses.values()) if (!press.chestInteraction || !isInCombat()) return true;
    for (const id of ['action1','action2']) if (pressed.has(id) && (!pressed.get(id).chestInteraction || !isInCombat())) return true;
    return isClaimed('action1') || isClaimed('action2')
      || safeContextOverride('action1') || safeContextOverride('action2');
  }

  function isInCombat() {
    try { return !!combatResolver(); }
    catch (error) { console.warn('[GameplayInputRouter] combat resolver failed', error); return false; }
  }

  const WORLD_HOLD_ACTION_IDS = new Set(['nest_take', 'bandit_tent_interact', 'corpse_hold_loot']); // Known den, tent, corpse, hive and companion-revival holds.
  const CHEST_ACTION_IDS = new Set(['obj_open_treasure_chest','obj_pick_cave_cache','obj_balcony_open','obj_pick_bandit_chest','obj_claim_puzzle_treasure']); // Locked world chests and puzzle rewards.
  function isChestAction(button) {
    const id = typeof button === 'string' ? button : String(button?.action || '');
    return CHEST_ACTION_IDS.has(id) || button?.chestInteraction === true || (id.startsWith('dev_ruin_world_') && window.DevRandomRuinInteractions?.isChestAction?.(id) === true);
  }
  function canOfferWorldAction(button) {
    const actionId = typeof button === 'string' ? button : String(button?.action || '');
    const hold = WORLD_HOLD_ACTION_IDS.has(actionId) || (button && typeof button === 'object'
      && button.worldInteraction === true && (button.holdToCommit === true || button.requiresHold === true || Number(button.holdSeconds) > 0));
    return !(hold || isChestAction(button)) || !isInCombat(); // Remove a combat-ineligible hold from Action 1/2, restoring normal attacks instead of trapping the player.
  }

  function canContinueHold(kind, held) {
    kind = String(kind || '').trim();
    if (!kind) return false;
    if (!held) { interruptedHolds.delete(kind); return false; }
    if (isInCombat()) interruptedHolds.add(kind);
    return !interruptedHolds.has(kind); // Combat ending mid-press must not let a previously interrupted loot hold resume.
  }

  function resolve(actionId) {
    actionId = String(actionId || '');
    const active = pressed.get(actionId);
    if (active && (!active.chestInteraction || !isInCombat())) return { actionId, ownerId: active.ownerId, kind: 'owned', label: active.label };
    const claim = claimFor(actionId);
    if (claim) return { actionId, ownerId: claim.ownerId, kind: 'claim', label: claim.label };
    for (const [pressId, press] of contextPresses) {
      if (press.actionId === actionId && (!press.chestInteraction || !isInCombat())) return { actionId, ownerId: pressId, kind: 'context-press', label: press.label };
    }
    if (safeContextOverride(actionId)) return { actionId, ownerId: 'visible-context', kind: 'context', label: actionId };
    return { actionId, ownerId: 'gameplay', kind: 'default', label: actionId };
  }

  function route(actionId, phase = 'press', detail = null, fallback = null) {
    actionId = String(actionId || '');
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

  function routePhysical(actionId, phase, detail, executor) {
    const source = String(detail?.source || ''); // Stable physical source across remaps, HUD changes and browser duplicate releases.
    if (!source || !['press','release','cancel'].includes(phase)) return false;
    const owned = physicalPresses.get(source);
    if (phase === 'press') {
      if (owned) return true;
      if (!actionId || typeof executor !== 'function') return false;
      actionId=String(actionId);
      if(detail.exclusive && exclusiveActionOwners.has(actionId))return false;
      const press = { source, actionId, executor }; // The same executor gets the release even when the binding changes.
      physicalPresses.set(source, press);
      if(detail.exclusive)exclusiveActionOwners.set(actionId,source);
      lastPhysical = { source, actionId: press.actionId, phase };
      try { if (executor(press.actionId, phase, detail) === false) { detachPhysical(press); return false; } }
      catch (error) {
        detachPhysical(press);
        try { executor(press.actionId, 'cancel', {source}); } catch (_) { /* Preserve the original exception. */ }
        throw error;
      }
      return true;
    }
    if (!owned) return false; // An unmatched/duplicate release must never start or commit gameplay.
    detachPhysical(owned);
    lastPhysical = { source, actionId: owned.actionId, phase };
    owned.executor(owned.actionId, phase, detail);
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
      routePhysical(actionId, 'press', {source:sourceFor(event),event}, (_id, phase, detail) => {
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

  function cancelPhysical(prefix = '') {
    for (const source of [...physicalPresses.keys()]) {
      if (!source.startsWith(prefix)) continue;
      try { routePhysical(null, 'cancel', { source }); }
      catch (error) { console.warn('[GameplayInputRouter] physical cancellation failed', source, error); }
    }
  }

  function normalize(ownerId, raw, index) {
    const actionId=String(raw?.actionId||'').trim();
    if(!actionId)return null;
    return {
      ownerId,
      actionId,
      label:String(raw?.label||actionId),
      hudIcon:String(raw?.hudIcon || '✋'), // Shared action arch renders this icon for opt-in contextual world actions.
      chestInteraction:raw?.chestInteraction === true, // Gate cached ruin claims before dispatch.
      showInArch:raw?.showInArch === true && ARCH_INPUT_IDS.includes(actionId), // HUD claims must use real physical tool slots.
      priority:Number(raw?.priority)||0,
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
    actionId=String(actionId||'');
    if ((actionId === 'action1' || actionId === 'action2') && window.AdventuringTools?.isHoldingTorch?.()) return null; // Torch owns these slots without manufacturing a competing claim.
    let best=null;
    for(const claims of owners.values()){
      for(const claim of claims){
        if(claim.actionId!==actionId || (claim.chestInteraction && isInCombat()))continue;
        if(!best||claim.priority>best.priority||(claim.priority===best.priority&&claim.order<best.order))best=claim;
      }
    }
    return best;
  }

  function refreshArchRevision() {
    const next = ARCH_INPUT_IDS.map(actionId => {
      const claim = claimFor(actionId);
      return claim?.showInArch ? [actionId,claim.ownerId,claim.label,claim.hudIcon,claim.priority] : null;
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
    actionId=String(actionId||'');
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
    try{claim.onPress?.(detail);}catch(error){console.warn('[WorldActionInputClaims] press failed',claim.ownerId,actionId,error);}
    return true;
  }

  function snapshot() {
    const claims=[];
    for(const [ownerId,list] of owners)for(const claim of list)claims.push({ownerId,actionId:claim.actionId,label:claim.label,priority:claim.priority,showInArch:claim.showInArch});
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
    route,
    routePhysical,
    tapPhysical,
    routeClaimInput,
    bindPointerGesture,
    cancelPhysical,
    hasPhysical: hasPhysicalSource,
    resolve,
    beginContextPress,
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
    getArchRevision: () => {
      const held = window.AdventuringTools?.isHoldingTorch?.() === true; // Constant-time state read; scan claims only when reservation changes.
      if (held !== torchArchReserved) { torchArchReserved = held; refreshArchRevision(); }
      return archRevision;
    }, // HUD-specific version is stable across unrelated input-claim changes.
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
