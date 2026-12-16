// Shared furniture puzzle metadata used by gameplay and all authoring tools.
// Keeping normalization here prevents each editor from inventing a subtly
// different activator/mechanism format.
(() => {
  'use strict';

  const ROLES = Object.freeze(['none', 'activator', 'mechanism']);
  const ACTIVATORS = Object.freeze(['interact', 'projectile', 'pressurePlate', 'burdenPlate', 'keyStatue', 'torch', 'brazier', 'glyphObelisk', 'stackedObelisk', 'linkedCubePillars', 'liquidVessel']);
  const MECHANISMS = Object.freeze(['toggle', 'stoneDoor', 'bridge', 'bridgeSequence', 'movingDais', 'collapsingStairs', 'pushPuzzleBlock', 'elevatorPushBlock', 'pressurePlate', 'witchBombDispenser', 'torch', 'brazier', 'signalObelisk', 'rotatingObelisk', 'linkedCubePair']);

  function text(value, fallback = '') { return String(value ?? fallback).trim(); }
  function number(value, fallback = 0) { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
  function vector(raw, fallback) {
    return { x:number(raw?.x, fallback.x), y:number(raw?.y, fallback.y), z:number(raw?.z, fallback.z) };
  }
  function color(value, fallback = '#000000') { return /^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value) : fallback; }
  function transitionState(raw, fallback = {}) {
    return {
      position:vector(raw?.position, fallback.position || { x:0, y:0, z:0 }),
      rotation:vector(raw?.rotation, fallback.rotation || { x:0, y:0, z:0 }),
      scale:vector(raw?.scale, fallback.scale || { x:1, y:1, z:1 }),
      emission:{
        color:color(raw?.emission?.color, fallback.emission?.color || '#000000'),
        intensity:Math.max(0, number(raw?.emission?.intensity, fallback.emission?.intensity || 0)),
        particleRateScale:Math.max(0, number(raw?.emission?.particleRateScale, fallback.emission?.particleRateScale || 0)),
        opacity:Math.max(0, Math.min(1, number(raw?.emission?.opacity, fallback.emission?.opacity ?? 1))),
      },
    };
  }
  function partTransform(raw, fallback = {}) {
    return {
      x:number(raw?.x, fallback.x || 0), y:number(raw?.y, fallback.y || 0), z:number(raw?.z, fallback.z || 0),
      rx:number(raw?.rx, fallback.rx || 0), ry:number(raw?.ry, fallback.ry || 0), rz:number(raw?.rz, fallback.rz || 0),
      sx:Math.max(.001, number(raw?.sx, fallback.sx ?? 1)), sy:Math.max(.001, number(raw?.sy, fallback.sy ?? 1)), sz:Math.max(.001, number(raw?.sz, fallback.sz ?? 1)),
    };
  }
  // Opt-in rigid pitch/yaw arcs shared by gameplay and the furniture preview. Other mechanisms are unchanged.
  function hingedPartPosition(states, t) {
    if (states?.pitchPivot) {
      const a = states.off, b = states.on, pivot = states.pitchPivot; // Shared furniture-space X hinge.
      const angle = (b.rx-a.rx)*Math.PI/180*t, cos = Math.cos(angle), sin = Math.sin(angle);
      const dy = a.y-pivot.y, dz = a.z-pivot.z;
      return { x:a.x, y:pivot.y+dy*cos-dz*sin, z:pivot.z+dy*sin+dz*cos };
    }
    if (!states?.yawPivot) return null;
    const a = states.off, b = states.on, pivot = states.yawPivot;
    const angle = (b.ry-a.ry)*Math.PI/180*t, cos = Math.cos(angle), sin = Math.sin(angle);
    const dx = a.x-pivot.x, dz = a.z-pivot.z;
    return { x:pivot.x+dx*cos+dz*sin, y:a.y+(b.y-a.y)*t, z:pivot.z-dx*sin+dz*cos };
  }
  function partTransitions(rawParts) {
    const result = {}; // Authored part ID -> absolute OFF/ON local transforms consumed by the editor and runtime.
    for (const [partId, raw] of Object.entries(rawParts && typeof rawParts === 'object' ? rawParts : {})) {
      const id = text(partId); if (!id || !raw || typeof raw !== 'object') continue;
      const off = partTransform(raw.off);
      const on = partTransform(raw.on, off); // Ordinary transitions keep their original interpolation.
      const pivot = raw.yawPivot;
      // Accept a hinge only when its authored ON endpoint agrees with the rigid rotation.
      // Otherwise an editor-adjusted endpoint remains authoritative and falls back to linear motion.
      const yawPivot = pivot && Number.isFinite(pivot.x) && Number.isFinite(pivot.z) ? { x:pivot.x, z:pivot.z } : null;
      const states = { off, on };
      const pitch = raw.pitchPivot; // Only a pure pitch rotation with matching endpoints is a rigid X-axis hinge.
      if (pitch && Number.isFinite(pitch.y) && Number.isFinite(pitch.z) && off.ry === on.ry && off.rz === on.rz && off.sx === on.sx && off.sy === on.sy && off.sz === on.sz) {
        const pitchPivot = { y:pitch.y, z:pitch.z };
        const endpoint = hingedPartPosition({ ...states, pitchPivot }, 1);
        if (Math.hypot(endpoint.x-on.x, endpoint.y-on.y, endpoint.z-on.z) < .002) states.pitchPivot = pitchPivot;
      }
      if (yawPivot && !states.pitchPivot) {
        const endpoint = hingedPartPosition({ ...states, yawPivot }, 1);
        if (Math.hypot(endpoint.x-on.x, endpoint.z-on.z) < .002) states.yawPivot = yawPivot;
      }
      result[id] = states;
    }
    return result;
  }
  function transition(rawMotion) {
    const motion = rawMotion && typeof rawMotion === 'object' ? rawMotion : {};
    const axis = ['x', 'y', 'z'].includes(motion.axis) ? motion.axis : 'y';
    const signedDistance = number(motion.distance, 1) * (motion.invert ? -1 : 1);
    const legacyOn = { position:{ x:0, y:0, z:0 }, rotation:{ x:0, y:0, z:0 }, scale:{ x:1, y:1, z:1 }, emission:{ color:'#000000', intensity:0, particleRateScale:1, opacity:1 } };
    legacyOn.position[axis] = signedDistance;
    const off = transitionState(motion.off, { emission:{ color:'#000000', intensity:0, particleRateScale:0, opacity:1 } });
    const on = transitionState(motion.on, legacyOn);
    const durationSeconds = Math.max(.05, number(motion.durationSeconds, .8));
    return {
      off, on, parts:partTransitions(motion.parts),
      durationSeconds,
      reversalSeconds:Math.max(0, number(motion.reversalSeconds, durationSeconds)),
      collisionOpenProgress:Math.max(0, Math.min(1, number(motion.collisionOpenProgress, .55))),
    };
  }
  // Event inputs: a node (mechanism or activator) reacts to a WorldEvents event without being wired to an
  // activator. { event, withinTiles?, targetId?, tag?, action, once, delaySeconds }. See
  // docs/architecture/ruin-capabilities.md. `event` is any lower-case event name (blast, struck, ...).
  const INPUT_ACTIONS = Object.freeze(['on', 'off', 'toggle']);
  const MAX_INPUTS = 8;
  function normalizeInputs(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object' || out.length >= MAX_INPUTS) continue;
      const event = text(item.event, 'blast').toLowerCase();
      if (!/^[a-z][a-z0-9:_-]{0,31}$/.test(event)) continue;
      const within = item.withinTiles === '' || item.withinTiles == null ? null : number(item.withinTiles, NaN);
      out.push({
        event,
        withinTiles: Number.isFinite(within) && within >= 0 ? within : null, // null: use the event's own radius when it has one
        targetId: text(item.targetId), // '' = any, 'self' = this node, otherwise a specific id
        tag: text(item.tag),
        action: INPUT_ACTIONS.includes(item.action) ? item.action : 'on',
        once: !!item.once,
        delaySeconds: Math.max(0, number(item.delaySeconds, 0)),
      });
    }
    return out;
  }
  function normalizePuzzle(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const role = ROLES.includes(raw.role) ? raw.role : 'none';
    if (role === 'none') return null;
    const allowed = role === 'activator' ? ACTIVATORS : MECHANISMS;
    const behavior = allowed.includes(raw.behavior) ? raw.behavior : allowed[0];
    return {
      version: 3,
      role,
      behavior,
      channel: text(raw.channel, 'A') || 'A',
      completionChannel: text(raw.completionChannel, 'B') || 'B',
      requiredBurdenKind: ['shattercask','soursap','keyStatue'].includes(text(raw.requiredBurdenKind, 'shattercask'))
        ? text(raw.requiredBurdenKind, 'shattercask') : 'shattercask',
      requiredLiquid:raw.requiredLiquid==='lifeWater'?'lifeWater':'water', // Jug receptacle content is explicit, never inferred from art.
      requiredLiquidUnits:Math.max(1,Math.min(12,Math.floor(number(raw.requiredLiquidUnits,3)))),
      liquidPartId:text(raw.liquidPartId,raw.payloadPartId||''),
      payloadSurfaceId: text(raw.payloadSurfaceId),
      payloadPartId: text(raw.payloadPartId),
      bombFuseSeconds: Math.max(1, Math.min(120, number(raw.bombFuseSeconds, 10))), // Per-generated-tube fuse duration in seconds; consumed by HronalWitchBombs.
      startsActive: !!raw.startsActive,
      blocksMovement: role === 'mechanism' && raw.blocksMovement !== false,
      // Used by FurniturePuzzleRuntime to expose the top face of a fully settled, animated furniture part as walkable terrain.
      standingSurface: role === 'mechanism' && text(raw.standingSurface?.partId)
        ? { partId:text(raw.standingSurface.partId), minProgress:Math.max(0,Math.min(1,number(raw.standingSurface.minProgress,.95))),
            topOffset:Math.max(-.1,Math.min(.1,number(raw.standingSurface.topOffset,0))) }
        : null,
      interactionRange: Math.max(.25, number(raw.interactionRange, 1.65)),
      activationSeconds: Math.max(0, number(raw.activationSeconds, 0)),
      resetSeconds: Math.max(0, number(raw.resetSeconds, 0)),
      prompt: text(raw.prompt),
      offPrompt: text(raw.offPrompt, 'Turn off'),
      onPrompt: text(raw.onPrompt, 'Turn on'),
      directInteraction: role === 'mechanism' && !!raw.directInteraction,
      inputs: normalizeInputs(raw.inputs),
      motion: transition(raw.motion),
    };
  }

  function normalizeWire(raw, index = 0) {
    const fromId = text(raw?.fromId);
    const toId = text(raw?.toId);
    if (!fromId || !toId || fromId === toId) return null;
    return {
      id: text(raw.id, `wire_${index + 1}`),
      fromId,
      toId,
      invert: !!raw.invert,
      delaySeconds: Math.max(0, number(raw.delaySeconds, 0)),
    };
  }

  function normalizeWiring(raw) {
    const records = Array.isArray(raw) ? raw : [];
    const seen = new Set();
    return records.map(normalizeWire).filter(wire => {
      if (!wire) return false;
      const key = `${wire.fromId}>${wire.toId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function validateWiring(nodes, rawWiring) {
    const byId = new Map((nodes || []).filter(Boolean).map(node => [String(node.id || ''), node]));
    const errors = [];
    const wiring = normalizeWiring(rawWiring);
    for (const wire of wiring) {
      const from = byId.get(wire.fromId), to = byId.get(wire.toId);
      if (!from) errors.push(`${wire.id}: missing activator ${wire.fromId}`);
      else if (normalizePuzzle(from.puzzle)?.role !== 'activator') errors.push(`${wire.id}: ${wire.fromId} is not an activator`);
      if (!to) errors.push(`${wire.id}: missing mechanism ${wire.toId}`);
      else if (normalizePuzzle(to.puzzle)?.role !== 'mechanism') errors.push(`${wire.id}: ${wire.toId} is not a mechanism`);
    }
    return { wiring, errors, valid: errors.length === 0 };
  }

  function applyToObject3D(object, rawPuzzle, furnitureKey = '') {
    const puzzle = normalizePuzzle(rawPuzzle);
    if (!object || !puzzle) return null;
    object.userData ||= {};
    object.userData.furnitureKey = furnitureKey || object.userData.furnitureKey || '';
    object.userData.furniturePuzzle = puzzle;
    object.userData.puzzleRole = puzzle.role;
    if (puzzle.role === 'activator') object.userData.activatorType = puzzle.behavior;
    else object.userData.previewMotion = { ...(object.userData.previewMotion || {}), type: puzzle.behavior };
    return puzzle;
  }

  window.FurniturePuzzleProperties = Object.freeze({
    schema: 'hobunji_furniture_puzzle.v3', ROLES, ACTIVATORS, MECHANISMS,
    normalizePuzzle, normalizeInputs, INPUT_ACTIONS, normalizeWiring, validateWiring, applyToObject3D, transitionState, partTransform, hingedPartPosition,
  });
})();
