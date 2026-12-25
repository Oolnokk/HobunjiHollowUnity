(() => {
  'use strict';

  // Shared, tile-independent chair geometry for gameplay and furniture editors.
  const finite = (value, fallback) => {
    if (value == null || (typeof value === 'string' && !value.trim())) return fallback;
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  };
  function normalize(descriptor) {
    if (!descriptor || typeof descriptor !== 'object') return null;
    const numeric = value => value == null || value === '' || Number.isFinite(Number(value));
    if (!numeric(descriptor.distance)) return null;
    const distance = Math.max(0, Math.min(4, finite(descriptor.distance, 0.65)));
    if (descriptor.mode === 'orbit') {
      if (!numeric(descriptor.angleDeg)) return null;
      return { mode: 'orbit', angleDeg: ((finite(descriptor.angleDeg, 0) % 360) + 360) % 360, distance };
    }
    if (descriptor.mode === 'edge' && ['front', 'back', 'left', 'right'].includes(descriptor.side)) {
      if (!numeric(descriptor.along)) return null;
      return { mode: 'edge', side: descriptor.side, along: Math.max(0, Math.min(1, finite(descriptor.along, 0.5))), distance };
    }
    return null;
  }
  function modeForTable(key) {
    return /round/i.test(String(key || '')) ? 'orbit' : 'edge';
  }
  // ── Seat slots ─────────────────────────────────────────────────────────
  // Players pick slots, never free angles or distances. Each table side is cut into one slot per tile of its length
  // (pizza slices of that side's quarter turn on a round table), listed clockwise seen from above, starting at the
  // north (local -z) side. A seat wider than one tile takes that many neighbouring slots on one side.
  const SIDE_ORDER = Object.freeze(['back', 'right', 'front', 'left']); // Clockwise.
  const SIDE_ANGLE = Object.freeze({ back: 180, right: 90, front: 0, left: 270 }); // localPosition's atan2(x, z) angles.
  const SIDE_NAMES = Object.freeze({ back: 'North', right: 'East', front: 'South', left: 'West' }); // For an unrotated table.
  // Seats tuck in just behind the authored watchhouse desk chair (distance 0.06).
  const SEAT_DISTANCE = 0.1;
  // Share of a seat's tile footprint its mesh really fills (chairs are about half a tile), used for clearance tests.
  const SEAT_BODY = 0.7;
  const sideLength = (side, width, depth) => Math.max(1, Math.round(side === 'back' || side === 'front' ? width : depth));

  function slots(tableKey, width, depth, seatWidth = 1) {
    const mode = modeForTable(tableKey), span = Math.max(1, Math.round(finite(seatWidth, 1))), out = [];
    for (const side of SIDE_ORDER) {
      const count = sideLength(side, width, depth);
      for (let index = 0; index + span <= count; index++) { // index counts clockwise along the side.
        const middle = (index + span / 2) / count;
        const descriptor = mode === 'orbit'
          ? { mode, angleDeg: (SIDE_ANGLE[side] - (middle - 0.5) * 90 + 360) % 360, distance: SEAT_DISTANCE }
          : { mode, side, along: side === 'back' || side === 'right' ? middle : 1 - middle, distance: SEAT_DISTANCE };
        out.push({ id: `${side}:${index}`, side, index, span, count, descriptor,
          label: `${SIDE_NAMES[side]} side${count > span ? `, seat ${index + 1}` : ''}` });
      }
    }
    return out;
  }

  // Player saves from before seats tucked in keep their side and slot, but move up to the current distance.
  function tuckIn(descriptor) {
    const placement = normalize(descriptor);
    return placement && { ...placement, distance: Math.min(placement.distance, SEAT_DISTANCE) };
  }

  // Which side and slots a saved attachment covers (also for chairs placed before slots existed).
  function coverage(descriptor, width, depth, seatWidth = 1) {
    const placement = normalize(descriptor);
    if (!placement) return null;
    let side, middle;
    if (placement.mode === 'orbit') {
      side = ['front', 'right', 'back', 'left'][Math.floor(((placement.angleDeg + 45) % 360) / 90)];
      let offset = placement.angleDeg - SIDE_ANGLE[side];
      if (offset > 180) offset -= 360;
      if (offset < -180) offset += 360;
      middle = 0.5 - offset / 90;
    } else {
      side = placement.side;
      middle = side === 'back' || side === 'right' ? placement.along : 1 - placement.along;
    }
    const count = sideLength(side, width, depth), span = Math.min(count, Math.max(1, Math.round(finite(seatWidth, 1))));
    const first = Math.max(0, Math.min(count - span, Math.round(middle * count - span / 2)));
    return { side, ids: Array.from({ length: span }, (_, i) => `${side}:${first + i}`) };
  }

  // Table-local centres of the one-tile-deep strip that must be clear along a side.
  function sideCells(side, width, depth) {
    const count = sideLength(side, width, depth);
    return Array.from({ length: count }, (_, i) => {
      const along = i + 0.5 - count / 2;
      if (side === 'back') return { x: along, z: -depth / 2 - 0.5 };
      if (side === 'front') return { x: along, z: depth / 2 + 0.5 };
      return { x: (side === 'right' ? 1 : -1) * (width / 2 + 0.5), z: along };
    });
  }

  function localPosition(descriptor, width, depth) {
    const placement = normalize(descriptor);
    if (!placement) return null;
    const w = Math.max(0.1, finite(width, 1));
    const d = Math.max(0.1, finite(depth, 1));
    if (placement.mode === 'orbit') {
      const angle = placement.angleDeg * Math.PI / 180;
      const radius = Math.max(w, d) / 2 + placement.distance;
      return { x: Math.sin(angle) * radius, z: Math.cos(angle) * radius };
    }
    const x = (placement.along - 0.5) * w;
    const z = (placement.along - 0.5) * d;
    switch (placement.side) {
      case 'front': return { x, z: d / 2 + placement.distance };
      case 'back': return { x, z: -d / 2 - placement.distance };
      case 'right': return { x: w / 2 + placement.distance, z };
      default: return { x: -w / 2 - placement.distance, z };
    }
  }
  function apply(chair, table, descriptor, footprint = {}) {
    if (!chair || !table || !window.THREE?.Vector3 || !chair.position?.set || !table.localToWorld) return false;
    table.updateWorldMatrix?.(true, false);
    const scale = table.getWorldScale?.(new window.THREE.Vector3(1, 1, 1)) || table.scale || { x: 1, z: 1 };
    const sx = Math.max(1e-4, Math.abs(scale.x || 1));
    const sz = Math.max(1e-4, Math.abs(scale.z || 1));
    // Compute edge clearance in world tiles, then undo table scale before localToWorld applies it.
    const placement = localPosition(descriptor,
      Math.max(0.1, finite(footprint.width, 1)) * sx,
      Math.max(0.1, finite(footprint.depth, 1)) * sz);
    if (!placement) return false;
    const target = table.localToWorld(new window.THREE.Vector3(placement.x / sx, 0, placement.z / sz));
    // Round tables: face the centre. Flat tables: sit square to the edge, so neighbours never turn into each other.
    const normal = normalize(descriptor);
    const center = normal.mode === 'edge'
      ? table.localToWorld(new window.THREE.Vector3(
        normal.side === 'front' || normal.side === 'back' ? placement.x / sx : 0, 0,
        normal.side === 'left' || normal.side === 'right' ? placement.z / sz : 0))
      : table.getWorldPosition(new window.THREE.Vector3());
    const currentWorld = chair.getWorldPosition ? chair.getWorldPosition(new window.THREE.Vector3()) : chair.position;
    target.y = currentWorld.y; // Seating height comes from the existing furniture grounding, never the tabletop.
    let localTarget = target, localCenter = center;
    if (chair.parent?.worldToLocal) {
      chair.parent.updateWorldMatrix?.(true, false);
      localTarget = chair.parent.worldToLocal(target.clone());
      localCenter = chair.parent.worldToLocal(center.clone());
    }
    chair.position.set(localTarget.x, localTarget.y, localTarget.z);
    chair.rotation.y = Math.atan2(localCenter.x - localTarget.x, localCenter.z - localTarget.z);
    chair.updateWorldMatrix?.(true, false);
    return true;
  }

  // Separating-axis test for two oriented physical footprints; attached chairs still collide despite not owning a tile.
  function overlapsFootprints(a, b) {
    if (![a, b].every(p => p && [p.x, p.z, p.width, p.depth, p.yaw].every(Number.isFinite))) return false;
    const basis = p => {
      const cos = Math.cos(p.yaw), sin = Math.sin(p.yaw);
      return [{ x: cos, z: -sin }, { x: sin, z: cos }];
    };
    const axesA = basis(a), axesB = basis(b);
    const separation = { x: b.x - a.x, z: b.z - a.z };
    const dot = (u, v) => u.x * v.x + u.z * v.z;
    for (const axis of [...axesA, ...axesB]) {
      const radiusA = Math.abs(dot(axis, axesA[0])) * a.width / 2 + Math.abs(dot(axis, axesA[1])) * a.depth / 2;
      const radiusB = Math.abs(dot(axis, axesB[0])) * b.width / 2 + Math.abs(dot(axis, axesB[1])) * b.depth / 2;
      if (Math.abs(dot(separation, axis)) >= radiusA + radiusB - 1e-6) return false;
    }
    return true;
  }

  // Registration passes the changed id, avoiding redundant NPC station writes during full-map restores.
  function refreshArea(area, entries, changedId = null) {
    const byId = new Map(Array.from(entries || [], entry => [String(entry.id), entry]));
    const selectedId = changedId == null ? null : String(changedId);
    let moved = 0;
    for (const entry of byId.values()) {
      const record = entry.record;
      if (selectedId !== null && String(entry.id) !== selectedId && String(record?.tableId) !== selectedId) continue;
      const descriptor = normalize(record?.tableAttachment);
      const parent = byId.get(String(record?.tableId));
      if (!descriptor || !parent?.root?.parent || !entry.root?.parent || entry === parent) continue;
      const before = entry.root.position.clone();
      const priorYaw = entry.root.rotation.y;
      if (!apply(entry.root, parent.root, descriptor, { width: parent.def?.fw || 1, depth: parent.def?.fd || 1 })) continue;
      const changed = before.distanceToSquared
        ? before.distanceToSquared(entry.root.position) > 1e-10
        : Math.abs(before.x - entry.root.position.x) + Math.abs(before.y - entry.root.position.y)
          + Math.abs(before.z - entry.root.position.z) > 1e-5;
      if (changed || Math.abs(priorYaw - entry.root.rotation.y) > 1e-5) {
        if (!String(area).startsWith('preview:')) window.HobunjiFurnitureTableAttachmentMoved?.(record); // Editor previews never modify game NPC stations.
        moved++;
      }
    }
    return moved;
  }
  window.TableChairPlacement = Object.freeze({ normalize, tuckIn, modeForTable, slots, coverage, sideCells, SEAT_BODY, localPosition, overlapsFootprints, apply, refreshArea });
})();
