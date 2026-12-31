// Shared per-node transform ownership for actor rigs.
// Absolute animators (IK, facing, authored stances) supply the base pose; named
// effects contribute removable local position/Euler or quaternion deltas.
// The player's body composer shares this authority's channel registry, while
// retaining its render-only transaction and special world-space body solver.
(function (global) {
  'use strict';
  if (global.RigTransformLayers) return;

  const records = new WeakMap(); // Per-node records never keep a disposed rig alive.
  const nativeEulerScratch = new WeakMap(); // Partial native gaze/facing updates read clean Euler angles only when an additive rotation is active.
  const axisDeltaScratch = new WeakMap(); // Reused local axis-angle quaternions avoid per-frame allocations.
  const leased = new Set(); // Only active leased slots are held for interruption recovery.
  const channelStores = new Map(); // Shared named stores used by body-root compositor adapters.
  const matrixClaims = new WeakMap(); // Manual presentation matrices are distinct from logical navigation TRS.
  let activeMatrixClaims = 0; // Mobile diagnostic for leaked worker/attachment ownership.
  const renderPoses = new WeakMap(); // Reusable snapshots for draw-only root placement.
  let activeRenderPoses = 0; // Cheap early exit for render-time solvers on ordinary frames.
  const RENDER_PROPERTIES = Object.freeze(['position', 'quaternion', 'scale']); // Optional precise transform selection for scale-only/rotation-only draw owners.
  const absoluteClaims = new WeakMap(); // Node -> named absolute position/quaternion/scale owner; action sessions hold their own references.
  const overlayClaims = new WeakMap(); // Per-node hand overlay records share the absolute claim registry instead of maintaining private dance baselines.
  const overlayStats = { overlayWrites: 0, overlayBaseRefreshes: 0, overlayBaseReuses: 0, overlayReleases: 0, overlayConflicts: 0, overlayPostWrites: 0, solverPublications: 0, solverConflicts: 0 }; // Inspect render-pass ownership without DevTools.

  let activeAbsoluteClaims = 0; // Mobile ownership count used to spot an interrupted actor pose that never released.
  const absoluteOwnerCounts = new Map(); // Action name -> active property-claim count, reported by mobile rig diagnostics.
  function changeAbsoluteOwnerCount(owner, delta) {
    const count = (absoluteOwnerCounts.get(owner) || 0) + delta; // Recomputed only on action acquire/release, never on animation ticks.
    if (count > 0) absoluteOwnerCounts.set(owner, count);
    else absoluteOwnerCounts.delete(owner);
  }
  const absoluteStats = { captures: 0, restored: 0, skipped: 0, conflicts: 0, invalidated: 0 }; // Debug counters for paired-pose handoffs.

  const stats = {
    writes: 0, clears: 0, externalTakeovers: 0, outOfBandWrites: 0,
    invalidInputs: 0, activeLayers: 0, slotsCreated: 0, leasesExpired: 0,
    quaternionWrites: 0, lastOutOfBand: null,
  }; // In-game diagnostics distinguish stale-pose protection from ordinary releases.
  const EPSILON = 1e-7;
  const MAX_LEASE_MS = 5000;

  function nowMs() {
    return global.performance?.now?.() ?? Date.now();
  }

  function valid(node, property, axis) {
    return !!node && (property === 'position' || property === 'rotation' || property === 'scale')
      && (axis === 'x' || axis === 'y' || axis === 'z')
      && Number.isFinite(node[property]?.[axis]);
  }

  function slotsFor(node, create) {
    let slots = records.get(node);
    if (!slots && create) { slots = new Map(); records.set(node, slots); }
    return slots;
  }

  function slotFor(node, property, axis, create) {
    const slots = slotsFor(node, create);
    if (!slots) return null;
    const key = property + '.' + axis;
    let slot = slots.get(key);
    if (!slot && create) {
      slot = { node, key, property, axis, base: node[property][axis],
        applied: node[property][axis], owners: new Map(), quaternion: false };
      slots.set(key, slot);
      stats.slotsCreated++;
    }
    return slot;
  }

  function quaternionValid(q) {
    return !!q && Number.isFinite(q.x) && Number.isFinite(q.y)
      && Number.isFinite(q.z) && Number.isFinite(q.w);
  }

  function quaternionSlot(node, create) {
    if (!quaternionValid(node?.quaternion) || typeof node.quaternion.clone !== 'function'
      || typeof node.quaternion.copy !== 'function' || typeof node.quaternion.multiply !== 'function') return null;
    const slots = slotsFor(node, create);
    if (!slots) return null;
    let slot = slots.get('quaternion');
    if (!slot && create) {
      slot = { node, key: 'quaternion', property: 'quaternion', axis: null,
        base: node.quaternion.clone(), applied: node.quaternion.clone(),
        baseEuler: cloneEuler(node), // The Euler the native writer authored; Quaternion.copy() alone would re-derive it.
        owners: new Map(), quaternion: true };
      slots.set('quaternion', slot);
      stats.slotsCreated++;
    }
    return slot;
  }

  // q and -q describe the same physical rotation. Angular distance is not
  // inferred from Euler values, which can wrap or change representation.
  function rotationMatches(a, b) {
    const dot = Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w);
    return Math.abs(1 - dot) <= EPSILON;
  }

  function matches(node, slot) {
    return slot.quaternion
      ? rotationMatches(node.quaternion, slot.applied)
      : Math.abs(node[slot.property][slot.axis] - slot.applied) <= EPSILON;
  }

  function captureValue(node, slot) {
    return slot.quaternion ? node.quaternion.clone() : node[slot.property][slot.axis];
  }

  // Gameplay writes only `rotation.y` for a facing. Writing the clean base back through `quaternion.copy()` would
  // re-derive Euler as (+/-PI, PI - yaw, +/-PI) for any heading past +/-90 degrees, and every later yaw would then
  // face the mirrored way. The ledger therefore keeps the authored Euler beside the clean base quaternion.
  function cloneEuler(node) {
    const rotation = node?.rotation;
    return rotation && typeof rotation.clone === 'function' && typeof rotation.copy === 'function' ? rotation.clone() : null;
  }

  // Per-frame paths copy into the slot's existing Euler; only the first capture allocates.
  function storeBaseEuler(node, slot, source = node?.rotation) {
    if (!source || typeof source.copy !== 'function') { slot.baseEuler = null; return; }
    if (slot.baseEuler) slot.baseEuler.copy(source);
    else slot.baseEuler = typeof source.clone === 'function' ? source.clone() : null;
  }

  function restoreSlotBase(node, slot) {
    if (slot.quaternion) restoreQuaternionKeepingEuler(node, slot.base, slot.baseEuler);
    else node[slot.property][slot.axis] = slot.base;
  }

  function noteOutsideWrite(slot) {
    stats.externalTakeovers++;
    stats.outOfBandWrites++;
    stats.lastOutOfBand = {
      node: String(slot.node.name || slot.node.type || 'unnamed rig node'),
      property: slot.key,
      owners: Array.from(slot.owners.keys()),
    }; // Shown through RigTransformLayers.getDebug() on mobile.
  }

  function reconcile(node, slot) {
    if (!slot.owners.size) {
      const current = captureValue(node, slot); // Refresh the clean base only when an absolute solver has no competing layer.
      // Without an active effect, the ordinary absolute solver may advance its
      // pose. That clean solved pose is the base for subsequent contributions.
      slot.base = current;
      slot.applied = slot.quaternion ? current.clone() : current;
      if (slot.quaternion) storeBaseEuler(node, slot);
      return;
    }
    if (matches(node, slot)) return;
    // An unregistered writer changed a node WHILE a layer owned it. Its output
    // may contain an abandoned additive deformation. Never promote that value
    // into the clean baseline. Revert to the last known clean pose, drop all
    // stale claims and report the conflict for migration to an explicit owner.
    noteOutsideWrite(slot);
    stats.activeLayers -= slot.owners.size;
    slot.owners.clear();
    leased.delete(slot);
    restoreSlotBase(node, slot);
    slot.applied = slot.quaternion ? slot.base.clone() : slot.base;
  }

  function write(node, slot) {
    if (slot.quaternion) {
      if (!slot.owners.size) restoreQuaternionKeepingEuler(node, slot.base, slot.baseEuler); // Clean pose: hand back the native Euler, not a re-derived one.
      else {
        node.quaternion.copy(slot.base);
        for (const layer of slot.owners.values()) node.quaternion.multiply(layer.value);
      }
      slot.applied.copy(node.quaternion);
      stats.quaternionWrites++;
    } else {
      let result = slot.base;
      for (const layer of slot.owners.values()) result += layer.value;
      node[slot.property][slot.axis] = result;
      slot.applied = result;
    }
    stats.writes++;
  }

  function leaseDeadline(options) {
    const ms = Number(options?.leaseMs);
    return Number.isFinite(ms) && ms > 0 ? nowMs() + Math.min(ms, MAX_LEASE_MS) : null;
  }

  function trackLease(slot) {
    for (const layer of slot.owners.values()) {
      if (layer.expiresAtMs !== null) { leased.add(slot); return; }
    }
    leased.delete(slot);
  }

  function hasAbsolutePoseOwner(node, property) {
    return absoluteClaims.get(node)?.has(property) === true; // Scoped choreography/hand presentation always outranks optional additive effects.
  }

  // A render transaction may outlive a lease expiry or a named layer refresh.
  // Keep those changes in the canonical ledger until the draw has rolled back.
  function deferRenderLayer(node, slot) {
    if (!renderOwnsProperty(node, slot.property)) return false;
    const pose = renderPoses.get(node);
    const deferred = pose.deferredSlots ||= new Set(); // Allocated only when a draw actually overlaps a layer update.
    if (deferred.has(slot)) return true;
    deferred.add(slot);
    const saved = slot.quaternion ? pose.quaternion : pose[slot.property][slot.axis]; // Pre-draw value, never the temporary visible pose.
    if (!slot.owners.size) {
      slot.base = slot.quaternion ? saved.clone() : saved;
      slot.applied = slot.quaternion ? saved.clone() : saved;
      if (slot.quaternion) storeBaseEuler(node, slot, pose.rotation || null); // Pre-draw native Euler, not the temporary visible pose's.
    } else {
      const matchesSaved = slot.quaternion ? rotationMatches(saved, slot.applied) : Math.abs(saved - slot.applied) <= EPSILON;
      if (!matchesSaved) {
        noteOutsideWrite(slot); // Same unknown-writer policy as reconcile(), but never mutate the drawing rig.
        stats.activeLayers -= slot.owners.size;
        slot.owners.clear();
        leased.delete(slot);
      }
    }
    return true;
  }

  function commitLayer(node, slot, owner, value, options) {
    const held = hasAbsolutePoseOwner(node, slot.property) || deferRenderLayer(node, slot); // Named effects wait beneath both scoped action and draw owners.
    if (!held) reconcile(node, slot);
    const hadOwner = slot.owners.has(owner);
    const isIdentity = slot.quaternion
      ? rotationMatches(value, { x: 0, y: 0, z: 0, w: 1 })
      : value === 0;
    if (isIdentity) {
      if (slot.owners.delete(owner)) stats.activeLayers--;
    } else {
      if (hadOwner && slot.quaternion) {
        const existing = slot.owners.get(owner);
        existing.value.copy(value); // A frequently refreshed joint sway does not allocate a quaternion every frame.
        existing.expiresAtMs = leaseDeadline(options);
      } else {
        slot.owners.set(owner, { value: slot.quaternion ? value.clone() : value, expiresAtMs: leaseDeadline(options) });
      }
      if (!hadOwner) stats.activeLayers++;
    }
    trackLease(slot);
    if (!held) write(node, slot); // Recompose suspended effects only when the absolute session releases its property.
    return true;
  }

  function setAxis(node, owner, property, axis, offset, options) {
    if (!valid(node, property, axis) || typeof owner !== 'string' || !owner || !Number.isFinite(offset)) {
      stats.invalidInputs++;
      return false;
    }
    // On a real Three.js rig, Euler and quaternion write to the SAME rotation.
    // Route both through one quaternion store to prevent yawn X rotations and
    // drunken quaternion sway from independently capturing each other as base.
    if (property === 'rotation' && node.quaternion?.isQuaternion
      && typeof node.quaternion.clone === 'function' && typeof node.quaternion.set === 'function') {
      const h = offset / 2; // Local axis-angle half-angle for a quaternion contribution.
      const s = Math.sin(h); // Rotation component about the chosen local axis.
      let delta = axisDeltaScratch.get(node); // Same scratch reused across successive authored axis contributions.
      if (!delta) { delta = node.quaternion.clone(); axisDeltaScratch.set(node, delta); }
      delta.set(axis === 'x' ? s : 0, axis === 'y' ? s : 0, axis === 'z' ? s : 0, Math.cos(h));
      return setQuaternion(node, owner, delta, options);
    }
    let slot = slotFor(node, property, axis, false);
    if (!slot && offset === 0) return true;
    if (!slot) slot = slotFor(node, property, axis, true);
    return commitLayer(node, slot, owner, offset, options);
  }

  function setPosition(node, owner, offset, options) {
    const x = Number(offset?.x ?? 0); // X component of this owner's local translation.
    const y = Number(offset?.y ?? 0); // Y component of this owner's local translation.
    const z = Number(offset?.z ?? 0); // Z component of this owner's local translation.
    if (!offset || typeof owner !== 'string' || !owner || !valid(node, 'position', 'x')
      || !valid(node, 'position', 'y') || !valid(node, 'position', 'z')
      || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      stats.invalidInputs++;
      return false;
    }
    setAxis(node, owner, 'position', 'x', x, options);
    setAxis(node, owner, 'position', 'y', y, options);
    setAxis(node, owner, 'position', 'z', z, options);
    return true;
  }

  function setQuaternion(node, owner, delta, options) {
    if (typeof owner !== 'string' || !owner || !quaternionValid(delta)) {
      stats.invalidInputs++;
      return false;
    }
    const slot = quaternionSlot(node, true);
    if (!slot || typeof delta.clone !== 'function') {
      stats.invalidInputs++;
      return false;
    }
    return commitLayer(node, slot, owner, delta, options);
  }

  // An absolute solver that intentionally takes over a managed axis must use
  // this explicit handoff; no unknown mutation can change a claimed baseline.
  function setAbsoluteBase(node, property, axis, value, authoredEuler) {
    const ownedProperty = property === 'rotation' && node?.quaternion?.isQuaternion ? 'quaternion' : property; // Euler writes and quaternion writes target the same Three.js absolute rotation claim.
    if (hasAbsolutePoseOwner(node, ownedProperty) || renderOwnsProperty(node, ownedProperty)) {
      overlayStats.solverConflicts++;
      return false; // A competing absolute handoff cannot silently replace a live scripted pose.
    }
    if (property === 'rotation' && node?.quaternion?.isQuaternion) {
      // An absolute Euler handoff must update the SAME quaternion slot used by
      // additive neck/body rotations. Otherwise the old claimed quaternion
      // can silently reappear when the next additive animator samples it.
      const slot = quaternionSlot(node, true);
      const baseEuler = node.rotation?.clone?.(); // Temporary absolute-pose solver, not a retained live owner.
      if (!slot || !['x', 'y', 'z'].includes(axis) || !Number.isFinite(value)
        || !baseEuler?.setFromQuaternion || !slot.base?.clone) {
        stats.invalidInputs++;
        return false;
      }
      if (slot.baseEuler) baseEuler.copy(slot.baseEuler); // setFromQuaternion would pick the (PI, PI - yaw, PI) branch past +/-90 degrees.
      else baseEuler.setFromQuaternion(slot.base, node.rotation.order);
      baseEuler[axis] = value;
      const nextQuaternion = slot.base.clone().setFromEuler(baseEuler); // Reconstruct neutral without stale additive layers.
      return setAbsoluteBase(node, 'quaternion', null, nextQuaternion, baseEuler);
    }
    if (property !== 'quaternion' && !valid(node, property, axis)) {
      stats.invalidInputs++;
      return false;
    }
    const slot = property === 'quaternion' ? quaternionSlot(node, true)
      : slotFor(node, property, axis, true);
    if (!slot || !(slot.quaternion ? quaternionValid(value) : Number.isFinite(value))) {
      stats.invalidInputs++;
      return false;
    }
    stats.activeLayers -= slot.owners.size;
    stats.clears += slot.owners.size;
    slot.owners.clear();
    leased.delete(slot);
    slot.base = slot.quaternion ? value.clone() : value;
    if (slot.quaternion) storeBaseEuler(node, slot, authoredEuler || (value === node.quaternion ? node.rotation : null));
    write(node, slot);
    return true;
  }

  function clear(node, owner) {
    if (!node || typeof owner !== 'string' || !owner) return false;
    const slots = slotsFor(node, false);
    if (!slots) return false;
    let changed = false;
    for (const slot of slots.values()) {
      if (!slot.owners.has(owner)) continue;
      const held = hasAbsolutePoseOwner(node, slot.property) || deferRenderLayer(node, slot); // A disappearing effect must not cancel a draw or scripted pose.
      if (!held) reconcile(node, slot);
      if (slot.owners.delete(owner)) {
        stats.activeLayers--;
        stats.clears++;
        trackLease(slot);
        if (!held) write(node, slot);
        changed = true;
      }
    }
    return changed;
  }

  function clearAll(node) {
    const slots = node && slotsFor(node, false);
    if (!slots) return false;
    let changed = false;
    for (const slot of slots.values()) {
      const drawHeld = deferRenderLayer(node, slot); // Preserve this record until draw rollback even when all layers are cleared.
      const held = hasAbsolutePoseOwner(node, slot.property) || drawHeld;
      if (!held) reconcile(node, slot);
      if (slot.owners.size) {
        stats.clears += slot.owners.size;
        stats.activeLayers -= slot.owners.size;
        slot.owners.clear();
        leased.delete(slot);
        if (!held) write(node, slot);
        changed = true;
      }
      if (!drawHeld) slots.delete(slot.key);
    }
    return changed;
  }

  function expireStale(timeMs = nowMs()) {
    let removed = 0;
    for (const slot of leased) {
      let slotRemoved = 0; // Only recomposes this node if one of its own owners expired.
      const held = hasAbsolutePoseOwner(slot.node, slot.property) || deferRenderLayer(slot.node, slot); // Lease expiry never changes the active draw pose.
      if (!held) reconcile(slot.node, slot);
      for (const [owner, layer] of slot.owners) {
        if (layer.expiresAtMs == null || layer.expiresAtMs > timeMs) continue;
        slot.owners.delete(owner);
        stats.activeLayers--;
        stats.clears++;
        stats.leasesExpired++;
        removed++;
        slotRemoved++;
      }
      trackLease(slot);
      if (slotRemoved && !held) write(slot.node, slot);
    }
    return removed;
  }


  function propertySlots(node, property) {
    const all = slotsFor(node, false); // Existing per-node slot ledger; action transitions do not allocate new owners.
    if (!all) return [];
    if (property === 'quaternion') return [all.get('quaternion')].filter(Boolean);
    if (property !== 'position' && property !== 'scale') return [];
    return ['x', 'y', 'z'].map(axis => all.get(property + '.' + axis)).filter(Boolean);
  }

  function cleanClaimBaseline(node, property) {
    const clean = node[property].clone(); // An absolute action must capture CLEAN IK, not the preceding drunk/yawn additive result.
    for (const slot of propertySlots(node, property)) {
      if (!slot.owners.size) { reconcile(node, slot); continue; }
      if (!matches(node, slot)) reconcile(node, slot); // Reject an out-of-band prior pose before taking over.
      if (!slot.owners.size) continue;
      if (slot.quaternion) clean.copy(slot.base);
      else clean[slot.axis] = slot.base;
    }
    return clean;
  }

  function settleAbsoluteProperty(node, property, restored) {
    for (const slot of propertySlots(node, property)) {
      if (restored) {
        // The owning session restored a clean baseline. Apply only STILL-ACTIVE
        // effects; expired/cleared effects must never reappear after a kiss.
        slot.base = slot.quaternion ? node.quaternion.clone() : node[property][slot.axis];
        if (slot.quaternion) storeBaseEuler(node, slot);
        write(node, slot);
      } else {
        // A newer action, rig generation, or physics writer took over: discard
        // the old suspended effects without writing anything over its pose.
        stats.activeLayers -= slot.owners.size;
        stats.clears += slot.owners.size;
        slot.owners.clear();
        leased.delete(slot);
        const current = captureValue(node, slot); // Native takeover now supplies the undisputed clean baseline.
        slot.base = current;
        slot.applied = slot.quaternion ? current.clone() : current;
        if (slot.quaternion) storeBaseEuler(node, slot);
      }
    }
  }

  // Quaternion.copy() re-derives node.rotation, and the XYZ Euler of a pure yaw past +/-90 degrees is
  // (+/-PI, PI - yaw, +/-PI). Gameplay writes only `root.rotation.y` (the player's body yaw, NPC headings), so
  // those stale +/-PI X/Z terms would turn every later yaw into PI - yaw: the body, and anything reflected
  // across it such as the dual-wield offhand, then turned the opposite way after a kiss or dance. Hand back the
  // Euler the node was claimed with whenever it still describes the restored rotation.
  function restoreQuaternionKeepingEuler(node, base, euler) {
    node.quaternion.copy(base);
    if (!euler || typeof node.rotation?.copy !== 'function') return;
    node.rotation.copy(euler);
    if (!rotationMatches(node.quaternion, base)) node.quaternion.copy(base); // The claimed Euler included an additive effect that is not part of the clean baseline.
  }

  // Ordinary facing maintenance writes only `root.rotation.y`. While an absolute session has authored a
  // tilt, that partial write preserves the tilt in the Euler X/Z terms, so the result is neither the
  // session's stamped pose nor its clean baseline: treating it as a takeover cancels the action and
  // adopting it as the new baseline strands the actor tilted. A partial yaw write is recognizable
  // without Euler branch/gimbal hazards: current = Euler(x, newYaw, z) and applied = Euler(x, oldYaw, z)
  // exactly when the world-frame delta (current * applied^-1) has no X component and the local-frame
  // delta (applied^-1 * current) has no Z component. The authored pose must also actually deviate
  // from the clean baseline's up direction, or there is no leaked tilt to reclaim and a clean pure-yaw
  // replacement stays a legitimate external facing change. XYZ Euler order only (Three's default;
  // a YXZ node's rotation.y write is not recognized), and at applied Euler yaw near +/-90 degrees
  // the invariants admit a wider family, bounded for dance roots by the tilt guard. Allocation-free.
  function isPartialYawWrite(current, applied, base) {
    if (!quaternionValid(current) || !quaternionValid(applied) || !quaternionValid(base)) return false;
    const worldDeltaX = current.x * applied.w - current.w * applied.x
      - current.y * applied.z + current.z * applied.y; // X component of current * applied^-1.
    const localDeltaZ = -applied.z * current.w + applied.w * current.z
      - applied.x * current.y + applied.y * current.x; // Z component of applied^-1 * current.
    if (Math.abs(worldDeltaX) > 5e-4 || Math.abs(localDeltaZ) > 5e-4) return false;
    // Up vectors (rotation-matrix middle column) of the authored pose and the clean baseline.
    const appliedUpX = 2 * (applied.x * applied.y - applied.w * applied.z);
    const appliedUpY = 1 - 2 * (applied.x * applied.x + applied.z * applied.z);
    const appliedUpZ = 2 * (applied.y * applied.z + applied.w * applied.x);
    const baseUpX = 2 * (base.x * base.y - base.w * base.z);
    const baseUpY = 1 - 2 * (base.x * base.x + base.z * base.z);
    const baseUpZ = 2 * (base.y * base.z + base.w * base.x);
    return appliedUpX * baseUpX + appliedUpY * baseUpY + appliedUpZ * baseUpZ < 0.99995; // Authored tilt past ~0.6 degrees.
  }

  // Failure-path diagnostics only: the XYZ Euler (degrees) a Three.js node.rotation would report.
  function quaternionEulerDeg(q) {
    if (!quaternionValid(q)) return null;
    const m13 = 2 * (q.x * q.z + q.w * q.y);
    const deg = 180 / Math.PI;
    if (Math.abs(m13) >= 0.9999999) {
      return { x: Math.atan2(2 * (q.y * q.z + q.w * q.x), 1 - 2 * (q.x * q.x + q.z * q.z)) * deg,
        y: Math.asin(Math.max(-1, Math.min(1, m13))) * deg, z: 0 };
    }
    return { x: Math.atan2(-2 * (q.y * q.z - q.w * q.x), 1 - 2 * (q.x * q.x + q.y * q.y)) * deg,
      y: Math.asin(Math.max(-1, Math.min(1, m13))) * deg,
      z: Math.atan2(-2 * (q.x * q.y - q.w * q.z), 1 - 2 * (q.y * q.y + q.z * q.z)) * deg };
  }

  // Scoped, ABSOLUTE authored pose ownership for paired actions, captures, and
  // choreography. Unlike additive layers these actors move to complete world
  // poses. A session keeps the pose before the action, stamps only the values
  // written by its own solver, and restores only if the rig and its last pose
  // still match. New owners never get overwritten by late cancellation.
  function createAbsoluteSession(owner) {
    if (typeof owner !== 'string' || !owner) return null;
    const entries = []; // Small, stable set of node/property claims captured once at action start.
    const restoredByNode = new WeakMap(); // Release-only ownership evidence for avoiding secondary IK/hand resets on displaced actors.
    let released = false; // Guards repeated cancellation and partial-start cleanup.
    let valid = true; // Turns false on unclaimed nodes, parent replacement, or external takeover.

    function propertyState(node, property) {
      const value = node?.[property];
      return value && typeof value.clone === 'function'
        && typeof value.copy === 'function'
        && ['position', 'quaternion', 'scale'].includes(property)
        ? value : null;
    }

    function equivalent(a, b, property) {
      if (property === 'quaternion') return rotationMatches(a, b);
      return Math.abs(a.x - b.x) <= EPSILON
        && Math.abs(a.y - b.y) <= EPSILON
        && Math.abs(a.z - b.z) <= EPSILON;
    }

    function capture(node, properties = ['position', 'quaternion']) {
      if (released || !valid || !node || !Array.isArray(properties) || !properties.length) return false;
      if (matrixClaims.has(node) || renderPoseOwner(node) || properties.some(property => renderOwnsProperty(node, property))) { absoluteStats.conflicts++; return false; }
      const seen = new Set(); // Duplicated property names cannot create duplicate claims.
      for (const property of properties) {
        if (seen.has(property)) continue;
        seen.add(property);
        const current = propertyState(node, property);
        if (!current) return false;
        const claims = absoluteClaims.get(node);
        const existing = claims?.get(property);
        if (existing && existing.session !== session) {
          absoluteStats.conflicts++;
          return false; // Never silently steal a locked pose from another active action.
        }
      }
      let claims = absoluteClaims.get(node);
      if (!claims) { claims = new Map(); absoluteClaims.set(node, claims); }
      for (const property of seen) {
        if (claims.has(property)) continue;
        const current = node[property];
        const entry = {
          session, node, property, parent: node.parent || null,
          base: cleanClaimBaseline(node, property), applied: current.clone(),
          baseEuler: property === 'quaternion'
            ? (slotsFor(node, false)?.get('quaternion')?.baseEuler?.clone?.() || cloneEuler(node)) : null, // The exact Euler gameplay was writing, not one re-derived from the quaternion; beneath a live named layer the node's own Euler is the composed one, so use the ledger's authored Euler.
        }; // The authored baseline and most recent action output stay separate.
        entries.push(entry);
        claims.set(property, entry);
        activeAbsoluteClaims++;
        changeAbsoluteOwnerCount(owner, 1);
        absoluteStats.captures++;
      }
      return true;
    }

    function entryStillOwned(entry, checkAncestors = true) {
      const claim = absoluteClaims.get(entry.node)?.get(entry.property);
      if (claim !== entry || (entry.node.parent || null) !== entry.parent) return false;
      const current = propertyState(entry.node, entry.property);
      if (!current || !equivalent(current, entry.applied, entry.property)) return false;
      if (!checkAncestors) return true;
      // A newly moved/reparented parent invalidates this action's child pose
      // too, even if the child's local quaternion happened not to change.
      // Avoid restoring an old neck or leg below a body now owned by a new action.
      for (let parent = entry.node.parent; parent; parent = parent.parent) {
        const claims = absoluteClaims.get(parent);
        if (!claims) continue;
        for (const ancestor of claims.values()) {
          if (ancestor.session === session && !entryStillOwned(ancestor, false)) return false;
        }
      }
      return true;
    }

    function owns() {
      if (released || !valid) return false;
      for (const entry of entries) {
        if (!entryStillOwned(entry)) {
          valid = false;
          absoluteStats.invalidated++;
          return false;
        }
      }
      return true;
    }

    function ownsProperty(node, property) {
      const entry = absoluteClaims.get(node)?.get(property); // A late writer can validate one protected property before writing a pose.
      return !released && valid && entry?.session === session && entryStillOwned(entry, false);
    }

    function canStamp(allowedChangedNodes = null) {
      if (released || !valid) return false;
      // Rendering can legitimately rewrite only an explicit subset of a paired
      // pose. Refuse to adopt an unrelated NPC/root takeover during that pass.
      // Normal simulation still calls stamp() with no restriction after its own solver.
      for (const entry of entries) {
        const value = propertyState(entry.node, entry.property);
        if (!value || absoluteClaims.get(entry.node)?.get(entry.property) !== entry
          || (entry.node.parent || null) !== entry.parent
          || (allowedChangedNodes && !allowedChangedNodes.has(entry.node)
            && !entryStillOwned(entry, false))) {
          valid = false;
          absoluteStats.invalidated++;
          return false;
        }
      }
      return true;
    }

    function stamp(allowedChangedNodes = null) {
      if (!canStamp(allowedChangedNodes)) return false;
      // Check every claim before updating ANY checkpoint: otherwise a failed
      // late render could partially publish the very transforms it must reject.
      for (const entry of entries) entry.applied.copy(entry.node[entry.property]);
      return true;
    }

    function acceptExpectedOverwrites(accept) {
      if (released || !valid || typeof accept !== 'function') return false;
      const changes = []; // Validated native resets can occur between the paired solver and the next simulation tick.
      for (const entry of entries) {
        const current = propertyState(entry.node, entry.property);
        if (!current || absoluteClaims.get(entry.node)?.get(entry.property) !== entry
          || (entry.node.parent || null) !== entry.parent) return false;
        if (!equivalent(current, entry.applied, entry.property)) {
          if (!accept(entry.node, entry.property, current, entry.base, entry.applied)) return false;
          changes.push(entry);
        }
      }
      for (const entry of changes) entry.applied.copy(entry.node[entry.property]); // Rebase the checkpoint only after every reset has passed validation.
      return true;
    }

    function release(options = {}) {
      if (released) return { restored: 0, skipped: 0 };
      released = true;
      let restored = 0, skipped = 0;
      const displacedNodes = new WeakSet(); // Default release keeps all fields of externally replaced nodes under their new owner.
      const reparentedNodes = new WeakSet(); // A moved rig generation never receives its old child's local pose.
      for (const entry of entries) {
        if (!entryStillOwned(entry, false)) displacedNodes.add(entry.node);
        if ((entry.node.parent || null) !== entry.parent) reparentedNodes.add(entry.node);
      } // Snapshot before modifying claims so release order cannot revive sibling or descendant fields.
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i]; // Children release before parents so replaced roots also protect nested neck and leg poses.
        const claims = absoluteClaims.get(entry.node);
        if (claims?.get(entry.property) !== entry) { skipped++; continue; }
        const restoreUnaffected = options.restoreUnaffectedProperties === true; // Opt-in for synchronized dances: restore unchanged twists after ordinary root travel resumes.
        // Opt-in (paired dance): a partial rotation.y write that preserved this session's authored tilt
        // is ordinary facing maintenance, not a new pose owner. Reclaim the clean baseline instead of
        // adopting the tilted result; a full replacement (or a newer absolute session, which would hold
        // the claim checked above) still keeps its transform. Position behavior is unchanged.
        const partialYaw = options.restorePartialYawWrites === true && entry.property === 'quaternion'
          && (entry.node.parent || null) === entry.parent
          && isPartialYawWrite(entry.node.quaternion, entry.applied, entry.base);
        let owned = (restoreUnaffected || partialYaw || !displacedNodes.has(entry.node))
          && (entryStillOwned(entry, false) || partialYaw); // restorePartialYawWrites alone suffices; it need not be paired with restoreUnaffectedProperties.
        for (let parent = entry.node.parent; owned && parent; parent = parent.parent) {
          if (reparentedNodes.has(parent) || (!restoreUnaffected && displacedNodes.has(parent))) owned = false;
        } // A reparented rig stays untouched; unchanged local rotations may be restored after a position-only reset.
        claims.delete(entry.property);
        activeAbsoluteClaims--;
        changeAbsoluteOwnerCount(owner, -1);
        if (!claims.size) absoluteClaims.delete(entry.node);
        if (owned) {
          if (entry.property === 'quaternion') restoreQuaternionKeepingEuler(entry.node, entry.base, entry.baseEuler);
          else entry.node[entry.property].copy(entry.base);
          settleAbsoluteProperty(entry.node, entry.property, true); // Reapply live named effects after authored pose handback.
          let properties = restoredByNode.get(entry.node);
          if (!properties) { properties = new Set(); restoredByNode.set(entry.node, properties); }
          properties.add(entry.property);
          restored++;
        } else {
          settleAbsoluteProperty(entry.node, entry.property, false); // Old additive effects cannot be replayed onto a newer owner.
          skipped++; // A newly authored pose or rebuilt parent must keep its current transform.
        }
      }
      absoluteStats.restored += restored;
      absoluteStats.skipped += skipped;
      entries.length = 0;
      return { restored, skipped };
    }

    function wasRestored(node, property) {
      return released && restoredByNode.get(node)?.has(property) === true;
    }

    const session = Object.freeze({ capture, owns, ownsProperty, canStamp, stamp, acceptExpectedOverwrites, release, wasRestored, owner });
    return session;
  }

  // Render-last presentation overlays (NPC dance hands) are a special kind
  // of named pose owner: the ordinary procedural hand driver may overwrite its
  // baseline between renders, and the next same-frame outline/depth pass must
  // NOT add the overlay a second time. The registry stores the last clean
  // driver output and the last composed output for each owned socket.
  // Authoritative procedural hand/leg IK supplies a fresh absolute baseline,
  // without clearing named effects. Only nodes with a registered additive
  // contribution require recomposition: the no-slot path is a cheap WeakMap
  // lookup, not another per-bone hierarchy rebuild in crowded towns.
  // Native solvers publish complete local targets before mutating a claimed joint.
  function canWriteSolvedTransform(node, property) {
    if (!node || (property !== 'quaternion' && property !== 'position' && property !== 'scale')) return false;
    return !matrixClaims.has(node) && !hasAbsolutePoseOwner(node, property) && !renderOwnsProperty(node, property) && !renderPoseOwner(node);
  }

  function setSolvedEuler(node, x, y, z, order) {
    if (!node?.rotation?.set || !node.quaternion || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      stats.invalidInputs++; return false;
    }
    if (!canWriteSolvedTransform(node, 'quaternion')) { overlayStats.solverConflicts++; return false; }
    node.rotation.set(x, y, z, order || node.rotation.order); // Preserve authored Euler representation.
    return setSolvedBase(node, 'quaternion', node.quaternion);
  }

  function setSolvedEulerAxes(node, x, y, z, order) {
    if (!node?.rotation || !canWriteSolvedTransform(node, 'quaternion')) return false;
    let base = node.rotation; // With no named rotation contribution, the current authored representation is exact.
    const slot = slotsFor(node, false)?.get('quaternion');
    if (slot?.owners.size && matches(node, slot) && node.rotation.clone) {
      let scratch = nativeEulerScratch.get(node);
      if (!scratch) { scratch = node.rotation.clone(); nativeEulerScratch.set(node, scratch); }
      if (slot.baseEuler && scratch.copy) base = scratch.copy(slot.baseEuler); // The authored Euler, not the (PI, PI - yaw, PI) branch setFromQuaternion would pick.
      else if (scratch.setFromQuaternion) base = scratch.setFromQuaternion(slot.base, order || node.rotation.order);
    }
    return setSolvedEuler(node, x ?? base.x, y ?? base.y, z ?? base.z, order || base.order);
  }

  function setSolvedQuaternion(node, solved) {
    if (!node?.quaternion?.copy || !quaternionValid(solved)) { stats.invalidInputs++; return false; }
    if (!canWriteSolvedTransform(node, 'quaternion')) { overlayStats.solverConflicts++; return false; }
    node.quaternion.copy(solved);
    return setSolvedBase(node, 'quaternion', node.quaternion);
  }

  // A native author changing only one vector component must not absorb
  // another axis's additive result into its own baseline.
  function solvedAxis(node, property, axis) {
    if (!valid(node, property, axis) || property === 'rotation') return undefined;
    const slot = slotFor(node, property, axis, false);
    return slot?.owners.size && matches(node, slot) ? slot.base : node[property][axis];
  }

  function setSolvedAxis(node, property, axis, value) {
    if (!valid(node, property, axis) || property === 'rotation' || !Number.isFinite(value)) { stats.invalidInputs++; return false; }
    if (!canWriteSolvedTransform(node, property)) { overlayStats.solverConflicts++; return false; }
    const slot = slotFor(node, property, axis, false);
    if (slot) { slot.base = value; write(node, slot); }
    else node[property][axis] = value;
    overlayStats.solverPublications++;
    return true;
  }

  function setSolvedVector(node, property, x, y, z) {
    if ((property !== 'position' && property !== 'scale') || !node?.[property]?.set
      || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      stats.invalidInputs++; return false;
    }
    if (!canWriteSolvedTransform(node, property)) { overlayStats.solverConflicts++; return false; }
    node[property].set(x, y, z);
    return setSolvedBase(node, property, node[property]);
  }

  function setSolvedBase(node, property, solved) {
    const isRotation = property === 'quaternion';
    const isVector = property === 'position' || property === 'scale';
    const validValue = isRotation ? quaternionValid(solved)
      : isVector && ['x', 'y', 'z'].every(axis => Number.isFinite(solved?.[axis]));
    if (!node || !validValue) { stats.invalidInputs++; return false; }
    if (renderOwnsProperty(node, property)) return false; // Draw-only IK cannot publish a persistent simulation baseline.
    const claim = absoluteClaims.get(node)?.get(property);
    if (claim && !claim.overlay) {
      // The solver may already have written directly before invoking this
      // publishing hook. Reinstate the still-owned action pose instead of
      // letting that incidental write poison its next ownership comparison.
      if (claim.applied && node[property]?.copy) node[property].copy(claim.applied);
      overlayStats.solverConflicts++;
      return false;
    }
    const slots = slotsFor(node, false);
    if (isRotation) {
      const slot = slots?.get('quaternion');
      if (slot) {
        slot.base.copy(solved);
        storeBaseEuler(node, slot, solved === node.quaternion ? node.rotation : null); // Captured before any recomposition replaces the solver's Euler.
        if (!slot.owners.size && solved === node.quaternion) slot.applied.copy(solved); // No redundant quaternion-to-Euler round trip.
        else write(node, slot); // Recompose all named quaternion effects over the newly solved IK orientation.
      }
    } else {
      for (const axis of ['x', 'y', 'z']) {
        const slot = slots?.get(property + '.' + axis);
        if (!slot) continue;
        slot.base = solved[axis];
        write(node, slot);
      }
    }
    overlayStats.solverPublications++;
    return true;
  }

  function restoreSolvedBase(node, property) {
    // Only read the canonical IK base on a node with active named offsets.
    // Hover/blended solvers must not interpolate FROM the previous frame's
    // already-composed yawn/drunk/other additive quaternion.
    const slots = node && slotsFor(node, false);
    if (!slots || absoluteClaims.get(node)?.has(property)) return false;
    const drawOnly = renderOwnsProperty(node, property); // Recover clean solver input without reconciling a temporary pose into persistent claims.
    if (property === 'quaternion') {
      const slot = slots.get('quaternion');
      if (!slot?.owners.size) return false;
      if (!matches(node, slot)) {
        if (rotationMatches(node.quaternion, slot.base)) return true; // A second pre-solve call sees the already clean baseline, not a takeover.
        if (!drawOnly) reconcile(node, slot); // A draw transaction never changes persistent ownership.
        return false;
      }
      restoreQuaternionKeepingEuler(node, slot.base, slot.baseEuler);
      return true;
    }
    if (property !== 'position' && property !== 'scale') return false;
    let changed = false;
    for (const axis of ['x', 'y', 'z']) {
      const slot = slots.get(property + '.' + axis);
      if (!slot?.owners.size) continue;
      if (!matches(node, slot)) {
        if (Math.abs(node[property][axis] - slot.base) <= EPSILON) {
          changed = true; // Repeated preparation remains idempotent while the layer is still registered.
          continue;
        }
        if (!drawOnly) reconcile(node, slot); // Unknown IK writes cannot be laundered into the clean solved baseline.
        continue;
      }
      node[property][axis] = slot.base;
      changed = true;
    }
    return changed;
  }

  function captureCleanOverlayBase(node, property, target) {
    target.copy(node[property]); // Reuse one neutral hand-socket scratch per property, not new vectors for every dancer and frame.
    const slots = slotsFor(node, false); // The ordinary hand driver already published these anatomical solver baselines.
    if (!slots) return target;
    if (property === 'quaternion') {
      const slot = slots.get('quaternion'); // Shared quaternion ledger includes all named elbow/yawn/drunken wrist effects.
      if (slot?.owners.size && matches(node, slot)) target.copy(slot.base);
    } else {
      for (const axis of ['x', 'y', 'z']) {
        const slot = slots.get(property + '.' + axis); // Preserve only active, genuinely composed offsets in the neutral snapshot.
        if (slot?.owners.size && matches(node, slot)) target[axis] = slot.base;
      }
    }
    return target;
  }

  function applyPoseOverlay(node, owner, apply) {
    if (!node?.position?.clone || !node?.quaternion?.clone
      || !node.position.copy || !node.quaternion.copy
      || typeof owner !== 'string' || !owner || typeof apply !== 'function') {
      stats.invalidInputs++;
      return false;
    }
    if (matrixClaims.has(node) || renderOwnsProperty(node, 'position') || renderOwnsProperty(node, 'quaternion') || renderPoseOwner(node)) {
      overlayStats.overlayConflicts++;
      return false; // A draw-only transform cannot become a persistent hand baseline.
    }
    let overlays = overlayClaims.get(node);
    let entry = overlays?.get(owner);
    if (entry && (node.parent || null) !== entry.parent) {
      releasePoseOverlay(node, owner); // A replacement socket's old parent/pose belongs to the previous avatar generation.
      entry = null;
    }
    const claims = absoluteClaims.get(node);
    for (const property of ['position', 'quaternion']) {
      const claim = claims?.get(property);
      if (claim && claim !== entry?.claims[property]) {
        overlayStats.overlayConflicts++;
        return false; // A paired scripted action has priority over NPC hand dance presentation.
      }
    }
    if (!entry) {
      if (!overlays) { overlays = new Map(); overlayClaims.set(node, overlays); }
      const existing = absoluteClaims.get(node) || new Map();
      if (!absoluteClaims.has(node)) absoluteClaims.set(node, existing);
      entry = {
        node, owner, parent: node.parent || null,
        basePos: node.position.clone(), baseQuat: node.quaternion.clone(),
        cleanPos: node.position.clone(), cleanQuat: node.quaternion.clone(),
        appliedPos: node.position.clone(), appliedQuat: node.quaternion.clone(),
        claims: {},
      }; // One retained baseline and one last output per owned socket, reused for every draw.
      captureCleanOverlayBase(node, 'position', entry.cleanPos);
      captureCleanOverlayBase(node, 'quaternion', entry.cleanQuat); // Do not permanently preserve earlier additive effects in an authored dance baseline.
      const session = { owner }; // Shared owner identity permits other scoped sessions to reject conflicting claims.
      for (const property of ['position', 'quaternion']) {
        const claim = { session, overlay: true };
        existing.set(property, claim);
        entry.claims[property] = claim;
        activeAbsoluteClaims++;
        changeAbsoluteOwnerCount(owner, 1);
      }
      overlays.set(owner, entry);
    }
    const positionRefresh = Math.abs(node.position.x - entry.appliedPos.x) > EPSILON
      || Math.abs(node.position.y - entry.appliedPos.y) > EPSILON
      || Math.abs(node.position.z - entry.appliedPos.z) > EPSILON;
    const rotationRefresh = !rotationMatches(node.quaternion, entry.appliedQuat);
    if (positionRefresh) {
      entry.basePos.copy(node.position);
      captureCleanOverlayBase(node, 'position', entry.cleanPos); // Ordinary grip moves update the CLEAN return pose too.
    }
    if (rotationRefresh) {
      entry.baseQuat.copy(node.quaternion);
      captureCleanOverlayBase(node, 'quaternion', entry.cleanQuat);
    }
    if (positionRefresh || rotationRefresh) overlayStats.overlayBaseRefreshes++;
    else overlayStats.overlayBaseReuses++;
    node.position.copy(entry.basePos);
    node.quaternion.copy(entry.baseQuat);
    try {
      apply(node, entry.basePos, entry.baseQuat); // Existing choreography modifies neutral joints without owning another frame loop.
    } catch (error) {
      node.position.copy(entry.basePos);
      node.quaternion.copy(entry.baseQuat);
      releasePoseOverlay(node, owner);
      throw error;
    }
    entry.appliedPos.copy(node.position);
    entry.appliedQuat.copy(node.quaternion);
    overlayStats.overlayWrites++;
    return true;
  }

  function stampPoseOverlay(node, property = 'quaternion') {
    // A later, legitimate forearm-alignment pass may refine the dance pose.
    // Record its final authored quaternion under the SAME named socket owner,
    // so cancellation restores the true neutral hand instead of leaving the
    // last extra forearm twist behind on a culled or unloaded NPC.
    const claim = node && absoluteClaims.get(node)?.get(property);
    if (!claim?.overlay) return false;
    const entry = overlayClaims.get(node)?.get(claim.session?.owner);
    if (!entry || entry.parent !== (node.parent || null) || entry.claims[property] !== claim) return false;
    if (property === 'quaternion') entry.appliedQuat.copy(node.quaternion);
    else if (property === 'position') entry.appliedPos.copy(node.position);
    else return false;
    overlayStats.overlayPostWrites++;
    return true;
  }

  function releasePoseOverlay(node, owner) {
    const overlays = node && overlayClaims.get(node);
    const entry = overlays?.get(owner);
    if (!entry) return false;
    const claims = absoluteClaims.get(node);
    const attached = (node.parent || null) === entry.parent;
    const claimedPosition = claims?.get('position') === entry.claims.position; // A reparented old socket still needs its suspended offsets discarded.
    const claimedRotation = claims?.get('quaternion') === entry.claims.quaternion;
    const ownsPosition = attached && claimedPosition;
    const ownsRotation = attached && claimedRotation;
    // The visible dance base may already contain other additive layers; restore
    // the CLEAN IK pose before recomposing only effects that are still active.
    const restorePosition = ownsPosition && Math.abs(node.position.x - entry.appliedPos.x) <= EPSILON
      && Math.abs(node.position.y - entry.appliedPos.y) <= EPSILON
      && Math.abs(node.position.z - entry.appliedPos.z) <= EPSILON;
    const restoreRotation = ownsRotation && rotationMatches(node.quaternion, entry.appliedQuat);
    if (restorePosition) node.position.copy(entry.cleanPos);
    if (restoreRotation) node.quaternion.copy(entry.cleanQuat);
    for (const property of ['position', 'quaternion']) {
      if (claims?.get(property) !== entry.claims[property]) continue;
      claims.delete(property);
      activeAbsoluteClaims--;
      changeAbsoluteOwnerCount(owner, -1);
    }
    if (claims && !claims.size) absoluteClaims.delete(node);
    if (claimedPosition && !hasAbsolutePoseOwner(node, 'position'))
      settleAbsoluteProperty(node, 'position', restorePosition); // Hand back without layering the old dance twice.
    if (claimedRotation && !hasAbsolutePoseOwner(node, 'quaternion'))
      settleAbsoluteProperty(node, 'quaternion', restoreRotation);
    overlays.delete(owner);
    if (!overlays.size) overlayClaims.delete(node);
    overlayStats.overlayReleases++;
    return true;
  }

  function renderOwnsProperty(node, property) {
    if (!activeRenderPoses || !node) return false; // No additional registry lookup in ordinary animation frames.
    const pose = renderPoses.get(node);
    const index = RENDER_PROPERTIES.indexOf(property);
    return !!pose?.owner && index >= 0 && !!(pose.mask & (1 << index));
  }

  // Capture only the properties a draw-only anatomical solver modifies.
  // Independent draw owners cannot overlap. One explicit caller may reuse
  // its own claim in the SAME undo stack (sequential body/deadzone/aim passes).
  // Never reuse a nested render's outer claim or expand its property mask.
  function captureRenderTransforms(nodes, owner, undo, placement = false, properties = null, reuse = false) {
    if (!owner || !Array.isArray(nodes) || !Array.isArray(undo)) return false;
    let requestedMask = 7; // Default is position, quaternion and scale when the node has one.
    if (properties !== null) {
      if (!Array.isArray(properties) || !properties.length) return false;
      requestedMask = 0;
      for (const property of properties) {
        const index = RENDER_PROPERTIES.indexOf(property);
        if (index < 0) return false;
        requestedMask |= 1 << index;
      }
    }
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (!node || nodes.indexOf(node) !== i || matrixClaims.has(node)) return false;
      const prior = renderPoses.get(node);
      if (prior?.owner) {
        if (reuse && prior.owner === owner && prior.scope === undo && prior.placement === placement
          && (prior.mask & requestedMask) === requestedMask) continue;
        return false;
      }
      for (let index = 0; index < RENDER_PROPERTIES.length; index++) {
        if (!(requestedMask & (1 << index))) continue;
        const property = RENDER_PROPERTIES[index], value = node[property];
        if (!value && index === 2 && properties === null) continue; // Lightweight position/quaternion fixtures have no scale.
        if (!value?.clone || !value?.copy || hasAbsolutePoseOwner(node, property)) return false;
      }
    }
    for (const node of nodes) {
      let pose = renderPoses.get(node); // One reusable snapshot per live node, allocated only on first claim.
      if (pose?.owner) continue; // Preflight allowed reuse only in this same scope.
      if (!pose) {
        pose = { owner: null, placement: false, mask: 0, restore() {
          if (!pose.owner) return; // Idempotent cleanup if a failed render already unwound.
          try {
            if (pose.mask & 1) node.position.copy(pose.position);
            if (pose.mask & 2) restoreQuaternionKeepingEuler(node, pose.quaternion, pose.rotation);
            if (pose.mask & 4) node.scale.copy(pose.scale);
            if (pose.deferredSlots?.size) for (const slot of pose.deferredSlots) write(node, slot); // Recompose only effects that changed during this draw.
            if (pose.placement) node.updateWorldMatrix?.(true, true);
          } finally {
            pose.deferredSlots?.clear();
            pose.owner = null; pose.scope = null; pose.placement = false; pose.mask = 0;
            activeRenderPoses--;
          }
        } };
        renderPoses.set(node, pose);
      }
      pose.mask = requestedMask & (node.scale ? 7 : 3);
      for (let index = 0; index < RENDER_PROPERTIES.length; index++) {
        if (!(pose.mask & (1 << index))) continue;
        const property = RENDER_PROPERTIES[index]; // Capture just the requested components, leaving unrelated pose properties alone on release.
        if (!pose[property]) pose[property] = node[property].clone();
        else pose[property].copy(node[property]);
      }
      if (pose.mask & 2) {
        if (!pose.rotation) pose.rotation = node.rotation?.clone?.();
        else pose.rotation.copy(node.rotation);
      }
      undo.push(pose.restore);
      pose.owner = owner;
      pose.scope = undo; // Scope identity distinguishes nested renders from serial phases in the same draw.
      pose.placement = placement;
      activeRenderPoses++;
    }
    return true;
  }

  // A draw-only root placement never changes a simulation claim or IK baseline.
  function applyRenderPose(node, owner, position, quaternion, undo) {
    if (!node?.isObject3D || node.matrixAutoUpdate === false
      || !captureRenderTransforms([node], owner, undo, true)) return false;
    node.position.copy(position);
    node.quaternion.copy(quaternion);
    node.updateWorldMatrix(true, true);
    return true;
  }

  function renderPoseOwner(node) {
    if (!activeRenderPoses) return null;
    for (let root = node; root; root = root.parent) {
      const pose = renderPoses.get(root); // Only complete actor placements suppress inherited draw-time solvers.
      if (pose?.owner && pose.placement) return pose.owner;
    }
    return null;
  }

  // A long-lived matrix presentation (e.g. a vat worker) leaves logical TRS
  // intact. Unlike a TRS session, it preserves shear and does not restore a
  // stale navigation position. Release recomposes the latest logical TRS.
  function createMatrixSession(node, owner) {
    if (!owner || !node?.matrix?.clone || !node.matrix.copy || !node.matrix.equals
      || !node.matrixAutoUpdate || matrixClaims.has(node) || absoluteClaims.get(node)?.size
      || renderPoses.get(node)?.owner || renderPoseOwner(node)) {
      absoluteStats.conflicts++;
      return null;
    }
    node.updateMatrix?.();
    const parent = node.parent; // Reparenting invalidates subsequent writes, but cleanup can still restore the ordinary matrix mode.
    const applied = node.matrix.clone(); // Reused exact last manual matrix, including shear.
    let released = false;
    const ownsMatrix = () => !released && matrixClaims.get(node) === session
      && node.matrixAutoUpdate === false && node.matrix.equals(applied);
    const session = Object.freeze({
      owner,
      apply(matrix) {
        if (!matrix?.elements && !matrix?.equals) return false;
        if (!ownsMatrix() || node.parent !== parent) return false;
        node.matrix.copy(matrix);
        applied.copy(node.matrix);
        node.matrixWorldNeedsUpdate = true;
        return true;
      },
      owns() { return ownsMatrix() && node.parent === parent; },
      release() {
        if (released) return false;
        const restore = ownsMatrix();
        released = true;
        if (matrixClaims.get(node) === session) {
          matrixClaims.delete(node);
          activeMatrixClaims--;
        }
        if (!restore) return false; // Do not overwrite a newer independent manual matrix or mode.
        node.matrixAutoUpdate = true;
        node.updateMatrix?.();
        node.matrixWorldNeedsUpdate = true;
        return true;
      },
    });
    matrixClaims.set(node, session);
    activeMatrixClaims++;
    node.matrixAutoUpdate = false;
    return session;
  }

  function absoluteOwner(node, property) {
    return matrixClaims.get(node)?.owner || absoluteClaims.get(node)?.get(property)?.session?.owner || null;
  }

  // Read the uncomposed landmark frame without changing any live node or ownership.
  // Only the two branches below their common ancestor matter: shared body motion
  // is inherited by both the portrait and the limb and must not be added twice.
  function copyRelativeAnchorFrame(node, reference, out, scratch) {
    if (!node?.isObject3D || !reference?.isObject3D || !out?.identity || !scratch) return false;
    let common = node;
    for (; common; common = common.parent) {
      let other = reference;
      while (other && other !== common) other = other.parent;
      if (other) break;
    }
    if (!common) return false;
    const { position, quaternion, scale, local, referenceMatrix } = scratch;
    function cleanLocal(n) {
      if (n.matrixAutoUpdate === false) return local.copy(n.matrix); // Preserve authored shear/reflection.
      const draw = renderPoses.get(n); // A late draw's saved value precedes temporary camera/body effects.
      const claims = absoluteClaims.get(n);
      const slots = slotsFor(n, false);
      for (const property of RENDER_PROPERTIES) {
        const target = property === 'position' ? position : property === 'quaternion' ? quaternion : scale;
        const saved = draw?.owner && draw.mask & (1 << RENDER_PROPERTIES.indexOf(property)) ? draw[property] : n[property];
        target.copy(saved);
        const claim = claims?.get(property);
        if (claim && claim.parent === n.parent) {
          const equal = property === 'quaternion' ? rotationMatches(saved, claim.applied) :
            Math.abs(saved.x-claim.applied.x)<=EPSILON && Math.abs(saved.y-claim.applied.y)<=EPSILON && Math.abs(saved.z-claim.applied.z)<=EPSILON;
          if (equal) { target.copy(claim.base); continue; }
        }
        if (property === 'quaternion') {
          const slot = slots?.get('quaternion');
          if (slot?.owners.size && rotationMatches(saved, slot.applied)) target.copy(slot.base);
        } else {
          for (const axis of ['x','y','z']) {
            const slot = slots?.get(property + '.' + axis);
            if (slot?.owners.size && Math.abs(saved[axis]-slot.applied)<=EPSILON) target[axis] = slot.base;
          }
        }
      }
      return local.compose(position, quaternion, scale);
    }
    out.identity();
    for (let n = node; n !== common; n = n.parent) out.premultiply(cleanLocal(n));
    referenceMatrix.identity();
    for (let n = reference; n !== common; n = n.parent) referenceMatrix.premultiply(cleanLocal(n));
    out.premultiply(referenceMatrix.invert());
    return true;
  }

  function channelStore(name) {
    const key = String(name || '');
    if (!key) return null;
    if (!channelStores.has(key)) channelStores.set(key, new Map());
    return channelStores.get(key);
  }

  const compositor = Object.freeze({
    applyRenderPose, captureRenderTransforms, renderPoseOwner, renderOwnsProperty, createMatrixSession, copyRelativeAnchorFrame,
    setAxis, setPosition, setQuaternion, setAbsoluteBase,
    clear, clearAll, expireStale, channelStore, createAbsoluteSession, absoluteOwner, isPartialYawWrite, quaternionEulerDeg, canWriteSolvedTransform, setSolvedEuler, setSolvedEulerAxes, setSolvedQuaternion, solvedAxis, setSolvedAxis, setSolvedVector, setSolvedBase, restoreSolvedBase, applyPoseOverlay, stampPoseOverlay, releasePoseOverlay,
    getDebug() {
      return { ...stats, ...absoluteStats, ...overlayStats, activeAbsoluteClaims, activeRenderPoses, activeMatrixClaims,
        absoluteOwners: Array.from(absoluteOwnerCounts, ([owner, claims]) => ({ owner, claims })), // Only enumerated on explicit mobile diagnostics.
        leasedSlots: leased.size };
    },
  });
  // Both names are compatibility APIs over ONE ownership authority.
  global.ActorRigCompositor = compositor;
  global.RigTransformLayers = compositor;
})(window);
