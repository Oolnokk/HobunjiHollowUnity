// Movement streaks for buff/debuff conditions (window.MovementStreakRenderer).
//
// One pooled, instanced quad batch per occupied scene renders every actor's
// condition streaks: no per-actor meshes, no per-frame allocation in steady
// state, and no gameplay ownership. Callers (condition presentation) register
// an actor with its current colour lanes and movement mode; this module owns
// emission spacing, caps, culling, shedding and the GPU fade/drift, following
// the dual TSL/GLSL instanced pattern of combat/lunge-trail-renderer.js.
// Streaks are plain translucent ribbons: no PNG billboard, no generated
// outline (world layer only, userData.noOutline), depth-tested, no depth
// write, so they never occlude or ink anything.
//
// API:
//   register(actor, { scene, getPosition, isPlayer, mode, intensity, lanes })
//     lanes: [{ conditionId, color, kind: 'buff'|'debuff', weight }]
//     mode: 'roll' | 'lunge' | 'move'   (roll/lunge dense, move sparse)
//     getPosition(out) may fill `out` or return a world { x, y, z } (y up).
//     Re-registering the same actor updates it in place and returns the same
//     token, so condition changes are one call. Returns an opaque token.
//   unregister(tokenOrActor)  -- existing streaks fade out on their own.
//   update(nowMs[, camera])   -- manual tick; also self-registers with
//     RuntimeFrameScheduler (pre-render) and RenderHooks (camera capture /
//     fallback driver) when available, enabled only while active.
//   setModeSetting('off'|'reduced'|'full') / getModeSetting()
//     Persisted to localStorage 'hobunji-condition-streaks'; default
//     'reduced'. A prefers-reduced-motion client starts capped at 'reduced'
//     even over a stored 'full'; an explicit setModeSetting in-session wins.
//   setQualityScale(0..1)     -- render-governor lever; NPC streaks and NPC
//     emitters are shed before the player's reserve is touched.
//   debugStats()              -- caps / active / emitted / shed snapshot.
(() => {
  'use strict';
  const root = typeof window !== 'undefined' ? window : globalThis;
  if (root.MovementStreakRenderer) return;

  const CAP_TOTAL = 768;        // Hard live-streak ceiling across all scenes.
  const CAP_PER_ACTOR = 96;     // Hard live-streak ceiling per emitter.
  const CAP_EMITTERS = 12;      // Simultaneously emitting actors (full mode).
  const CAP_EMITTERS_REDUCED = 8;
  const MAX_LANES = 16;         // Colour lanes kept per actor (heaviest win).
  const MAX_BATCH_POOL = 2;     // Detached scene batches kept for reuse.
  const MAX_EMIT_PER_UPDATE = 32; // Teleport / hitch guard per emitter.
  const CULL_DISTANCE = 30;     // NPC emission stops beyond this (world units).
  const CULL_CADENCE_MS = 125;  // Selection + frustum/distance re-check rate.
  const TELEPORT_DISTANCE = 6;  // A longer jump re-anchors instead of streaking.
  const SETTINGS_KEY = 'hobunji-condition-streaks';
  const SCHEDULER_ID = 'movement-streak-renderer';
  const HOOK_ID = 'movement-streak-renderer';

  // Emission spacing (world units travelled per streak) and base alpha.
  const MODE_SPACING = { roll: 0.14, lunge: 0.17, move: 0.5 };
  const MODE_ALPHA = { roll: 0.85, lunge: 0.85, move: 0.55 };
  // Buff streaks are long and rise; debuff streaks are short, wide, sinking.
  const KIND = {
    buff:   { length: 1.05, width: 0.13, rise: 0.55, height: 0.55, lifeMove: 0.38, lifeFast: 0.45 },
    debuff: { length: 0.58, width: 0.17, rise: -0.38, height: 0.38, lifeMove: 0.25, lifeFast: 0.32 },
  };

  const emitters = [];            // Registered emitters, registration order.
  const byActor = new Map();      // actor -> emitter (re-register updates).
  const byToken = new WeakMap();  // token -> emitter.
  const batches = new Map();      // scene -> live batch (one draw per scene).
  const batchPool = [];           // Detached batches; no scene references.
  const sortScratch = [];         // Reused selection ordering buffer.
  // Vector-like scratch: callers legitimately hand `out` to
  // THREE.Object3D.getWorldPosition(out), which calls
  // out.setFromMatrixPosition(matrixWorld). A bare {x,y,z} threw there and
  // the throw was swallowed, so grouped actors never emitted.
  const posScratch = {
    x: 0, y: 0, z: 0,
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; },
    setFromMatrixPosition(m) {
      const e = m?.elements;
      if (e) { this.x = e[12]; this.y = e[13]; this.z = e[14]; }
      return this;
    },
  };
  const victimScratch = { batch: null, slot: -1 };
  const vpScratch = new Float32Array(16); // View-projection for frustum test.
  const camScratch = { x: 0, y: 0, z: 0 };
  const capScratch = { total: 0, npcTotal: 0, reserve: 0, perActorNpc: 0, perActorPlayer: 0 };
  let colorScratch = null;        // THREE.Color, created lazily on register.

  let modeSetting = loadModeSetting();
  let qualityScale = 1;
  let clockSec = 0;               // Presentation clock; shader birth reference.
  let lastNowMs = null;
  let lastCullMs = -Infinity;
  let selectionDirty = true;
  let totalLive = 0, playerLive = 0, npcLive = 0;
  let emitted = 0, shed = 0, overwritten = 0, expired = 0, errors = 0;
  let emitSeq = 0, emitterSeq = 0;
  let lastCamera = null;
  let schedulerRegistered = false, hookRegistered = false, integrationsActive = null;

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function finite(v, fallback) { const n = Number(v); return Number.isFinite(n) ? n : fallback; }

  function loadModeSetting() {
    let stored = null;
    try {
      const raw = root.localStorage?.getItem(SETTINGS_KEY);
      if (raw) {
        // Tolerate a JSON object form in case settings UI stores one later.
        stored = raw[0] === '{' ? JSON.parse(raw)?.mode : raw;
      }
    } catch (_) { stored = null; }
    let mode = stored === 'off' || stored === 'reduced' || stored === 'full' ? stored : 'reduced';
    // Reduced-motion clients start capped at reduced; explicitly choosing
    // full in-session (setModeSetting) still overrides for that session.
    try {
      if (mode === 'full' && root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) mode = 'reduced';
    } catch (_) { /* matchMedia is advisory only. */ }
    return mode;
  }

  // --- Colour lanes -------------------------------------------------------
  // Lane data lives in preallocated typed arrays per emitter so emission
  // never allocates; re-registering rewrites them in place.
  function writeLaneColor(emitter, lane, color) {
    const o = lane * 3;
    const THREE = root.THREE;
    if (Array.isArray(color)) {
      emitter.laneColor[o] = clamp(finite(color[0], 1), 0, 1);
      emitter.laneColor[o + 1] = clamp(finite(color[1], 1), 0, 1);
      emitter.laneColor[o + 2] = clamp(finite(color[2], 1), 0, 1);
      return;
    }
    if (color && typeof color === 'object' && 'r' in color) {
      emitter.laneColor[o] = clamp(finite(color.r, 1), 0, 1);
      emitter.laneColor[o + 1] = clamp(finite(color.g, 1), 0, 1);
      emitter.laneColor[o + 2] = clamp(finite(color.b, 1), 0, 1);
      return;
    }
    if (THREE?.Color) {
      // Reuse the renderer's own colour management, as lunge stamps do.
      colorScratch ||= new THREE.Color();
      try { colorScratch.set(color); } catch (_) { colorScratch.set(0xffffff); }
      emitter.laneColor[o] = colorScratch.r;
      emitter.laneColor[o + 1] = colorScratch.g;
      emitter.laneColor[o + 2] = colorScratch.b;
      return;
    }
    const hex = typeof color === 'number' ? color
      : parseInt(String(color || '').replace('#', ''), 16);
    const v = Number.isFinite(hex) ? hex : 0xffffff;
    emitter.laneColor[o] = ((v >> 16) & 255) / 255;
    emitter.laneColor[o + 1] = ((v >> 8) & 255) / 255;
    emitter.laneColor[o + 2] = (v & 255) / 255;
  }

  function setLanes(emitter, lanes) {
    const priorCounts = {}; // Condition-change only; keeps debug totals cumulative.
    const priorCurrent = {}; // Preserve weighted round-robin phase across refreshes.
    for (let i = 0; i < emitter.laneCount; i++) {
      if (emitter.laneIds[i]) {
        priorCounts[emitter.laneIds[i]] = emitter.laneEmitted[i];
        priorCurrent[emitter.laneIds[i]] = emitter.laneCurrent[i];
      }
    }
    emitter.laneCount = 0;
    emitter.totalWeight = 0;
    if (!Array.isArray(lanes)) return;
    // Keep the heaviest MAX_LANES without allocating a sorted copy: lanes
    // are few and this runs on condition change, never per frame.
    const order = [];
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i] && finite(lanes[i].weight, 1) > 0) order.push(i);
    }
    order.sort((a, b) => finite(lanes[b].weight, 1) - finite(lanes[a].weight, 1));
    const count = Math.min(order.length, MAX_LANES);
    for (let i = 0; i < count; i++) {
      const lane = lanes[order[i]];
      emitter.laneIds[i] = lane.conditionId != null ? String(lane.conditionId) : '';
      emitter.laneKind[i] = lane.kind === 'debuff' || lane.polarity === 'debuff' ? 1 : 0;
      emitter.laneWeight[i] = Math.max(0, finite(lane.weight, 1));
      emitter.laneCurrent[i] = priorCurrent[emitter.laneIds[i]] || 0;
      emitter.laneEmitted[i] = priorCounts[emitter.laneIds[i]] || 0;
      emitter.totalWeight += emitter.laneWeight[i];
      writeLaneColor(emitter, i, lane.color);
    }
    emitter.laneCount = count;
    // Intensity normalization: proportions are what matter, not raw stack /
    // reserve magnitudes (a 40-point reserve must not make the round-robin
    // phase or alpha depend on absolute points). Scale to mean weight 1.
    if (count && emitter.totalWeight > 0) {
      const scale = count / emitter.totalWeight;
      for (let i = 0; i < count; i++) {
        emitter.laneWeight[i] *= scale;
        emitter.laneCurrent[i] = clamp(emitter.laneCurrent[i], -count, count);
      }
      emitter.totalWeight = count;
    }
  }

  // Smooth weighted round-robin: exact long-run proportions per weight,
  // evenly interleaved, deterministic (no RNG state to seed or save).
  function pickLane(emitter) {
    let best = 0, bestValue = -Infinity;
    for (let i = 0; i < emitter.laneCount; i++) {
      emitter.laneCurrent[i] += emitter.laneWeight[i];
      if (emitter.laneCurrent[i] > bestValue) { bestValue = emitter.laneCurrent[i]; best = i; }
    }
    emitter.laneCurrent[best] -= emitter.totalWeight;
    return best;
  }

  // --- Scene batches ------------------------------------------------------
  function makeMaterial(THREE, origin, dir, color, params) {
    const options = {
      color: 0xffffff, transparent: true, opacity: 1, depthWrite: false,
      depthTest: true, side: THREE.DoubleSide, blending: THREE.NormalBlending,
      fog: false, toneMapped: false,
    };
    if (root.HobunjiRenderer?.nodeMaterials && THREE.MeshBasicNodeMaterial && THREE.TSL?.instancedBufferAttribute) {
      const { instancedBufferAttribute, uniform, positionGeometry, vec3, float, varying } = THREE.TSL;
      const time = uniform(0);
      const o = instancedBufferAttribute(origin);
      const d = instancedBufferAttribute(dir);      // dirX, dirZ, length, width
      const c = instancedBufferAttribute(color);    // r, g, b, alpha
      const p = instancedBufferAttribute(params);   // birth, life, rise, seed
      const age = time.sub(p.x).div(p.y).clamp(0, 1);
      const stretch = float(0.75).add(age.mul(0.55));
      const along = positionGeometry.x.mul(d.z).mul(stretch);
      const across = positionGeometry.y.mul(d.w).mul(float(1).sub(age.mul(0.45)));
      const material = new THREE.MeshBasicNodeMaterial(options);
      material.positionNode = vec3(
        o.x.add(d.x.mul(along)).sub(d.y.mul(across)),
        o.y.add(p.z.mul(age)).add(positionGeometry.x.mul(p.z).mul(0.35)),
        o.z.add(d.y.mul(along)).add(d.x.mul(across)),
      );
      // Soft ribbon edges from the unit quad alone; fade in fast, out slow.
      // The edge term MUST be evaluated per fragment: every quad vertex sits
      // at |local| = 0.5, so (1-(2x)^2)(1-(2y)^2) is 0 at all four vertices
      // and interpolating it as a varying alpha made every streak invisible.
      // Pass the local position itself as the varying and square it in the
      // fragment stage (outside the varying() call below).
      const local = varying(positionGeometry.xy, 'vStreakLocal');
      const sx = local.x.mul(2), sy = local.y.mul(2);
      const edge = float(1).sub(sx.mul(sx)).max(0).mul(float(1).sub(sy.mul(sy)).max(0));
      const fade = age.div(0.18).clamp(0, 1).mul(float(1).sub(age));
      material.colorNode = varying(vec3(c.x, c.y, c.z));
      material.opacityNode = varying(c.w.mul(fade)).mul(edge);
      return { material, time, backend: 'TSL' };
    }
    const material = new THREE.MeshBasicMaterial(options);
    const time = { value: 0 };
    material.onBeforeCompile = shader => {
      shader.uniforms.streakClock = time;
      shader.vertexShader =
        'attribute vec3 streakOrigin; attribute vec4 streakDir; attribute vec4 streakColor; attribute vec4 streakParams;\n' +
        'uniform float streakClock; varying vec3 vStreakColor; varying float vStreakAlpha; varying vec2 vStreakLocal;\n' +
        shader.vertexShader.replace('#include <begin_vertex>', `
          float streakAge = clamp((streakClock - streakParams.x) / streakParams.y, 0.0, 1.0);
          float streakAlong = position.x * streakDir.z * (0.75 + streakAge * 0.55);
          float streakAcross = position.y * streakDir.w * (1.0 - streakAge * 0.45);
          vec3 transformed = streakOrigin + vec3(
            streakDir.x * streakAlong - streakDir.y * streakAcross,
            streakParams.z * streakAge + position.x * streakParams.z * 0.35,
            streakDir.y * streakAlong + streakDir.x * streakAcross);
          float streakFade = clamp(streakAge / 0.18, 0.0, 1.0) * (1.0 - streakAge);
          vStreakColor = streakColor.rgb;
          vStreakAlpha = streakColor.a * streakFade;
          vStreakLocal = position.xy;
        `);
      // Edge fade per fragment (see the TSL path): the squared term is 0 at
      // every vertex, so it cannot ride a varying alpha.
      shader.fragmentShader = 'varying vec3 vStreakColor; varying float vStreakAlpha; varying vec2 vStreakLocal;\n' +
        shader.fragmentShader.replace('#include <color_fragment>',
          '#include <color_fragment>\n vec2 streakEdge = max(vec2(0.0), 1.0 - (vStreakLocal * 2.0) * (vStreakLocal * 2.0));\n diffuseColor.rgb *= vStreakColor; diffuseColor.a *= vStreakAlpha * streakEdge.x * streakEdge.y;');
    };
    material.customProgramCacheKey = () => 'hobunji-movement-streaks-v2';
    return { material, time, backend: 'GLSL' };
  }

  function newBatch(THREE) {
    const geometry = new THREE.InstancedBufferGeometry();
    // Unit quad centred on the origin; the shader orients/scales it.
    geometry.setAttribute('position', new THREE.BufferAttribute(
      new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    const attribute = size => {
      const attr = new THREE.InstancedBufferAttribute(new Float32Array(CAP_TOTAL * size), size);
      if (THREE.DynamicDrawUsage !== undefined) attr.setUsage?.(THREE.DynamicDrawUsage);
      return attr;
    };
    const origin = attribute(3), dir = attribute(4), color = attribute(4), params = attribute(4);
    geometry.setAttribute('streakOrigin', origin);
    geometry.setAttribute('streakDir', dir);
    geometry.setAttribute('streakColor', color);
    geometry.setAttribute('streakParams', params);
    geometry.instanceCount = 0;
    if (THREE.Sphere && THREE.Vector3) {
      geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
    }
    const { material, time, backend } = makeMaterial(THREE, origin, dir, color, params);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'movement-streaks';
    mesh.frustumCulled = false; // Instances span the scene; CPU culls emitters.
    mesh.renderOrder = 18;      // Over ground/actors, under world text.
    mesh.raycast = () => {};
    mesh.userData.noOutline = true;
    mesh.userData.hobunjiRenderProxy = true;
    mesh.userData.movementStreaks = true;
    return {
      mesh, origin, dir, color, params, time, backend,
      cursor: 0, highWater: 0, live: 0, dirty: false,
      dirtyMin: Infinity, dirtyMax: -1, // Slot range needing GPU upload.
      slotEmitter: new Array(CAP_TOTAL).fill(null),
      slotExpiry: new Float64Array(CAP_TOTAL),
      slotSeq: new Uint32Array(CAP_TOTAL),
      slotPlayer: new Uint8Array(CAP_TOTAL),
    };
  }

  function acquireBatch(scene) {
    let batch = batches.get(scene);
    if (batch) return batch;
    const THREE = root.THREE;
    if (!THREE?.InstancedBufferGeometry || !THREE?.Mesh || !scene?.add) return null;
    batch = batchPool.pop() || newBatch(THREE);
    batch.cursor = 0; batch.highWater = 0; batch.live = 0; batch.dirty = false;
    batch.dirtyMin = Infinity; batch.dirtyMax = -1;
    batch.mesh.visible = false;
    batch.time.value = clockSec;
    batches.set(scene, batch);
    scene.add(batch.mesh);
    return batch;
  }

  function releaseBatch(scene, batch) {
    batches.delete(scene);
    batch.mesh.parent?.remove?.(batch.mesh);
    batch.mesh.visible = false;
    batch.mesh.geometry.instanceCount = 0;
    batch.live = 0; batch.highWater = 0; batch.cursor = 0;
    batch.dirty = false; batch.dirtyMin = Infinity; batch.dirtyMax = -1;
    if (batchPool.length < MAX_BATCH_POOL) batchPool.push(batch);
    else { batch.mesh.geometry.dispose?.(); batch.mesh.material.dispose?.(); }
  }

  // --- Slot bookkeeping ---------------------------------------------------
  function killSlot(batch, slot, reason) {
    const owner = batch.slotEmitter[slot];
    if (!owner) return;
    batch.slotEmitter[slot] = null;
    batch.live--; totalLive--;
    if (batch.slotPlayer[slot]) playerLive--; else npcLive--;
    owner.live--;
    batch.dirty = true;
    if (reason === 'expired') expired++;
    else if (reason === 'overwritten') overwritten++;
    else if (reason === 'shed') shed++;
  }

  // Oldest live slot matching `match` (an emitter, or null for any NPC /
  // any streak), written into victimScratch. Bounded scan, only on cap hits.
  function findOldest(match, npcOnly) {
    victimScratch.batch = null; victimScratch.slot = -1;
    let bestSeq = Infinity;
    for (const batch of batches.values()) {
      for (let slot = 0; slot < batch.highWater; slot++) {
        const owner = batch.slotEmitter[slot];
        if (!owner || batch.slotSeq[slot] >= bestSeq) continue;
        if (match ? owner !== match : (npcOnly && batch.slotPlayer[slot])) continue;
        bestSeq = batch.slotSeq[slot];
        victimScratch.batch = batch; victimScratch.slot = slot;
      }
    }
    return victimScratch.batch ? victimScratch : null;
  }

  function caps() {
    const total = Math.floor(CAP_TOTAL * qualityScale);
    let players = 0;
    for (let i = 0; i < emitters.length; i++) if (emitters[i].isPlayer) players++;
    capScratch.perActorNpc = Math.floor(CAP_PER_ACTOR * qualityScale);
    // Governor pressure (quality 0.35) sheds NPC density first: the player
    // per-actor budget stays whole until quality drops under a quarter.
    capScratch.perActorPlayer = Math.floor(CAP_PER_ACTOR * Math.min(1, qualityScale * 4));
    // The reserve is exactly what the registered players can actually use,
    // carved out of the NPC budget first, so NPC crowds/governor pressure
    // can never starve the players' own streaks (nor block NPCs for a
    // reserve no player could fill at deep quality cuts).
    const reserve = Math.min(total, capScratch.perActorPlayer * Math.min(players, 4));
    capScratch.total = total;
    capScratch.npcTotal = players ? Math.max(0, total - reserve) : total;
    capScratch.reserve = reserve;
    return capScratch;
  }

  // Governor/reserve pressure is applied immediately, oldest NPC streaks
  // first, rather than waiting for natural expiry. Bounded by the slot cap;
  // in practice this only runs on a quality drop or a player joining a full
  // scene, since emission itself respects the caps.
  function pruneToCaps(cap) {
    while (npcLive > cap.npcTotal) {
      const victim = findOldest(null, true);
      if (!victim) break;
      killSlot(victim.batch, victim.slot, 'shed');
    }
    while (totalLive > cap.total) {
      const victim = findOldest(null, true) || findOldest(null, false);
      if (!victim) break;
      killSlot(victim.batch, victim.slot, 'shed');
    }
    for (let i = 0; i < emitters.length; i++) {
      const e = emitters[i];
      const perActor = e.isPlayer ? cap.perActorPlayer : cap.perActorNpc;
      while (e.live > perActor) {
        const victim = findOldest(e, false);
        if (!victim) break;
        killSlot(victim.batch, victim.slot, 'shed');
      }
    }
  }

  // Deterministic jitter from the emission sequence: varied streaks with no
  // RNG state and reproducible tests.
  function jitter(seq, salt) {
    let h = (seq * 2654435761 + salt * 40503) >>> 0;
    h ^= h >> 13; h = (h * 1274126177) >>> 0; h ^= h >> 16;
    return (h & 1023) / 1023 - 0.5; // -0.5..0.5
  }

  function emitOne(emitter, x, y, z, dirX, dirZ, cap) {
    // Cliff/mount NaN interaction guard: a non-finite actor position or
    // direction must never enter the GPU buffers (NaN vertices poison the
    // whole instanced draw on some drivers).
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)
        || !Number.isFinite(dirX) || !Number.isFinite(dirZ)) { shed++; return false; }
    const perActor = emitter.isPlayer ? cap.perActorPlayer : cap.perActorNpc;
    let batch = null, slot = -1;
    if (emitter.live >= perActor) {
      if (perActor <= 0) { shed++; return false; }
      const victim = findOldest(emitter, false); // Ring-overwrite own oldest.
      if (!victim) { shed++; return false; }
      batch = victim.batch; slot = victim.slot;
    } else if (!emitter.isPlayer && npcLive >= cap.npcTotal) {
      shed++; return false; // Reserve/quality shed: NPCs go first.
    } else if (totalLive >= cap.total) {
      // Full: a player overwrites the oldest NPC streak; with no player
      // present NPCs ring-overwrite their own oldest. Never the reverse.
      const victim = findOldest(null, true) || (emitter.isPlayer ? findOldest(null, false) : null);
      if (!victim) { shed++; return false; }
      batch = victim.batch; slot = victim.slot;
    }
    if (batch && batches.get(emitter.scene) !== batch) {
      // Victim lives in another scene's batch: retire it there and allocate
      // in this emitter's scene instead of drawing across scenes.
      killSlot(batch, slot, 'overwritten');
      batch = null; slot = -1;
    }
    if (!batch) {
      batch = acquireBatch(emitter.scene);
      if (!batch) { shed++; return false; }
      slot = batch.cursor;
      batch.cursor = (batch.cursor + 1) % CAP_TOTAL; // Physical ring.
    }
    if (batch.slotEmitter[slot]) killSlot(batch, slot, 'overwritten');

    const lane = pickLane(emitter);
    const kind = KIND[emitter.laneKind[lane] ? 'debuff' : 'buff'];
    const fast = emitter.mode !== 'move';
    const seq = ++emitSeq;
    const laneSpread = (lane - (emitter.laneCount - 1) / 2) * 0.14;
    const lateral = laneSpread + jitter(seq, 1) * 0.12;
    const life = clamp(
      (fast ? kind.lifeFast : kind.lifeMove) * (modeSetting === 'reduced' ? 0.85 : 1),
      0.25, 0.45);
    const alpha = MODE_ALPHA[emitter.mode]
      * (modeSetting === 'reduced' ? 0.7 : 1)
      / Math.sqrt(emitter.laneCount)
      * clamp(emitter.intensity, 0.25, 1.25);
    const length = kind.length * (fast ? 1.15 : 1)
      * (0.8 + 0.2 * clamp(emitter.intensity, 0, 2))
      * (1 + jitter(seq, 2) * 0.3);
    const o3 = slot * 3, o4 = slot * 4, c3 = lane * 3;
    batch.origin.array[o3] = x - dirZ * lateral;
    batch.origin.array[o3 + 1] = y + emitter.height + kind.height
      + (lane % 3) * 0.14 + jitter(seq, 3) * 0.1;
    batch.origin.array[o3 + 2] = z + dirX * lateral;
    batch.dir.array[o4] = dirX;
    batch.dir.array[o4 + 1] = dirZ;
    batch.dir.array[o4 + 2] = length;
    batch.dir.array[o4 + 3] = kind.width * (1 + jitter(seq, 4) * 0.25);
    batch.color.array[o4] = emitter.laneColor[c3];
    batch.color.array[o4 + 1] = emitter.laneColor[c3 + 1];
    batch.color.array[o4 + 2] = emitter.laneColor[c3 + 2];
    batch.color.array[o4 + 3] = alpha;
    batch.params.array[o4] = clockSec;
    batch.params.array[o4 + 1] = life;
    batch.params.array[o4 + 2] = kind.rise;
    batch.params.array[o4 + 3] = seq % 1024 / 1024;
    batch.slotEmitter[slot] = emitter;
    batch.slotExpiry[slot] = clockSec + life;
    batch.slotSeq[slot] = seq;
    batch.slotPlayer[slot] = emitter.isPlayer ? 1 : 0;
    if (slot >= batch.highWater) batch.highWater = slot + 1;
    if (slot < batch.dirtyMin) batch.dirtyMin = slot;
    if (slot > batch.dirtyMax) batch.dirtyMax = slot;
    batch.live++; batch.dirty = true;
    emitter.live++; totalLive++;
    if (emitter.isPlayer) playerLive++; else npcLive++;
    emitter.laneEmitted[lane]++;
    emitted++;
    return true;
  }

  // --- Positions ----------------------------------------------------------
  function samplePosition(emitter) {
    let p = null;
    if (emitter.getPosition) {
      posScratch.x = posScratch.y = posScratch.z = NaN;
      try { p = emitter.getPosition(posScratch); } catch (_) { errors++; return false; }
      if (!p && Number.isFinite(posScratch.x) && Number.isFinite(posScratch.z)) p = posScratch;
    }
    if (!p) {
      const actor = emitter.actor;
      const group = actor?.avatarRef?.group || actor?.group || actor?.root || actor?.mesh;
      if (group?.getWorldPosition) {
        try { group.getWorldPosition(posScratch); p = posScratch; }
        catch (_) { errors++; p = null; }
      }
      if (!p) p = actor?.position || actor?.root?.position || actor?.mesh?.position || actor;
    }
    if (!p || !Number.isFinite(Number(p.x))) return false;
    // World {x,y,z} with y up; a bare {x,y} actor is treated as ground-plane.
    const hasZ = Number.isFinite(Number(p.z));
    emitter.curX = Number(p.x);
    emitter.curZ = hasZ ? Number(p.z) : Number(p.y) || 0;
    emitter.curY = hasZ ? finite(p.y, 0) : 0;
    return true;
  }

  function resolveCamera(cameraArg) {
    return cameraArg || lastCamera || root.WorldRenderPipeline?.camera || null;
  }

  function cameraPosition(camera, out) {
    const p = camera?.position;
    if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) {
      out.x = p.x; out.y = finite(p.y, 0); out.z = p.z; return true;
    }
    const e = camera?.matrixWorld?.elements;
    if (e && Number.isFinite(e[12])) { out.x = e[12]; out.y = e[13]; out.z = e[14]; return true; }
    return false;
  }

  // Point frustum test against the view-projection matrix, with margin for
  // streak length. Cheaper and allocation-free versus building a Frustum.
  function prepareViewProjection(camera) {
    const proj = camera?.projectionMatrix?.elements;
    const view = camera?.matrixWorldInverse?.elements;
    if (!proj || !view) return false;
    camera.updateWorldMatrix?.(true, false);
    for (let col = 0; col < 4; col++) {
      for (let row = 0; row < 4; row++) {
        let sum = 0;
        for (let k = 0; k < 4; k++) sum += proj[k * 4 + row] * view[col * 4 + k];
        vpScratch[col * 4 + row] = sum;
      }
    }
    return true;
  }

  function outsideFrustum(x, y, z) {
    const e = vpScratch;
    const w = e[3] * x + e[7] * y + e[11] * z + e[15];
    if (!(w > 0)) return true; // Behind the camera.
    const nx = (e[0] * x + e[4] * y + e[8] * z + e[12]) / w;
    const ny = (e[1] * x + e[5] * y + e[9] * z + e[13]) / w;
    return nx < -1.25 || nx > 1.25 || ny < -1.25 || ny > 1.25;
  }

  // Selection (nearest-to-player, player reserved) + NPC culling, on a
  // cadence rather than every frame. Insertion sort over a reused buffer.
  function refreshSelectionAndCulling(camera) {
    const camPos = camScratch;
    const hasCamPos = cameraPosition(camera, camPos);
    const hasFrustum = !!camera && prepareViewProjection(camera);
    // Reference point: nearest player emitter, else the camera.
    let playerCount = 0;
    for (let i = 0; i < emitters.length; i++) {
      const e = emitters[i];
      e.refDist = Infinity;
      if (e.isPlayer && e.hasCur) playerCount++;
    }
    for (let i = 0; i < emitters.length; i++) {
      const e = emitters[i];
      if (!e.hasCur) continue;
      if (playerCount) {
        for (let j = 0; j < emitters.length; j++) {
          const p = emitters[j];
          if (!p.isPlayer || !p.hasCur) continue;
          const dx = e.curX - p.curX, dz = e.curZ - p.curZ;
          const d = dx * dx + dz * dz;
          if (d < e.refDist) e.refDist = d;
        }
      } else if (hasCamPos) {
        const dx = e.curX - camPos.x, dz = e.curZ - camPos.z;
        e.refDist = dx * dx + dz * dz;
      } else {
        e.refDist = e.order; // No reference: registration order.
      }
      e.refDist = Math.sqrt(e.refDist);
    }
    sortScratch.length = 0;
    for (let i = 0; i < emitters.length; i++) {
      const e = emitters[i];
      e.selected = false;
      if (e.laneCount && e.scene && e.intensity > 0) sortScratch.push(e);
    }
    for (let i = 1; i < sortScratch.length; i++) {
      const e = sortScratch[i];
      let j = i - 1;
      while (j >= 0) {
        const o = sortScratch[j];
        const before = (o.isPlayer !== e.isPlayer) ? o.isPlayer
          : (o.refDist !== e.refDist) ? o.refDist < e.refDist
          : o.order < e.order;
        if (before) break;
        sortScratch[j + 1] = o; j--;
      }
      sortScratch[j + 1] = e;
    }
    const limit = modeSetting === 'reduced' ? CAP_EMITTERS_REDUCED : CAP_EMITTERS;
    let selectedPlayers = 0, selectedNpcs = 0;
    for (let i = 0; i < sortScratch.length; i++) {
      if (sortScratch[i].isPlayer && selectedPlayers < limit) selectedPlayers++;
    }
    // Governor pressure removes NPC emitters before touching players.
    const npcAllowance = Math.floor((limit - selectedPlayers) * qualityScale);
    let playersTaken = 0;
    for (let i = 0; i < sortScratch.length; i++) {
      const e = sortScratch[i];
      if (e.isPlayer) {
        if (playersTaken < selectedPlayers) { e.selected = true; playersTaken++; }
      } else if (selectedNpcs < npcAllowance) {
        e.selected = true; selectedNpcs++;
      }
    }
    for (let i = 0; i < emitters.length; i++) {
      const e = emitters[i];
      if (e.isPlayer || !e.hasCur) { e.culled = false; continue; }
      const refX = hasCamPos ? camPos.x : null;
      let culled = false;
      if (refX !== null) {
        const dx = e.curX - camPos.x, dz = e.curZ - camPos.z;
        culled = dx * dx + dz * dz > CULL_DISTANCE * CULL_DISTANCE;
      } else if (playerCount) {
        culled = e.refDist > CULL_DISTANCE;
      }
      if (!culled && hasFrustum) culled = outsideFrustum(e.curX, e.curY + 0.6, e.curZ);
      e.culled = culled;
    }
    selectionDirty = false;
  }

  // --- Integration with the frame owners ----------------------------------
  function isActive() {
    return modeSetting !== 'off' && (emitters.length > 0 || totalLive > 0);
  }

  function syncIntegrations() {
    const active = isActive();
    if (active === integrationsActive) return;
    integrationsActive = active;
    try { root.RuntimeFrameScheduler?.setEnabled?.(SCHEDULER_ID, active); } catch (_) { errors++; }
    try { root.RenderHooks?.setEnabled?.(HOOK_ID, active); } catch (_) { errors++; }
  }

  function ensureIntegrations() {
    let newlyRegistered = false;
    if (!schedulerRegistered && root.RuntimeFrameScheduler?.register) {
      try {
        root.RuntimeFrameScheduler.register(SCHEDULER_ID,
          ctx => update(ctx?.timestamp), {
            phase: 'pre-render', // After simulation moved actors, before draw.
            owner: 'MovementStreakRenderer',
            description: 'Buff/debuff movement streak emission and expiry.',
            enabled: false,
          });
        schedulerRegistered = true; newlyRegistered = true;
      } catch (_) { errors++; }
    }
    if (!hookRegistered && root.RenderHooks?.register) {
      try {
        root.RenderHooks.register({
          id: HOOK_ID, owner: 'MovementStreakRenderer', order: 850, scope: 'frame',
          appliesTo: ctx => !!ctx?.camera && (!ctx.frame || ctx.scene === ctx.frame.scene),
          before: ctx => {
            lastCamera = ctx.camera;
            // Fallback driver only when the scheduler is unavailable; with
            // the scheduler this hook just captures the camera for culling.
            if (!schedulerRegistered && isActive()) {
              update(root.performance?.now?.() ?? Date.now(), ctx.camera);
            }
          },
        });
        hookRegistered = true; newlyRegistered = true;
      } catch (_) { errors++; }
    }
    if (newlyRegistered) integrationsActive = null; // Apply enabled state to the new registration.
    syncIntegrations();
  }

  // --- Public API ---------------------------------------------------------
  function register(actor, options) {
    if (!actor || (typeof actor !== 'object' && typeof actor !== 'function')) return null;
    const opts = options || {};
    ensureIntegrations();
    let emitter = byActor.get(actor);
    if (!emitter) {
      emitter = {
        actor, order: emitterSeq++, live: 0, selected: false, culled: false,
        hasCur: false, hasLast: false, curX: 0, curY: 0, curZ: 0,
        lastX: 0, lastY: 0, lastZ: 0, dirX: 1, dirZ: 0, distAcc: 0, refDist: Infinity,
        laneCount: 0, totalWeight: 0,
        laneIds: new Array(MAX_LANES).fill(''),
        laneKind: new Uint8Array(MAX_LANES),
        laneWeight: new Float32Array(MAX_LANES),
        laneCurrent: new Float32Array(MAX_LANES),
        laneColor: new Float32Array(MAX_LANES * 3),
        laneEmitted: new Uint32Array(MAX_LANES),
        token: Object.freeze({ movementStreakToken: emitterSeq }),
      };
      byActor.set(actor, emitter);
      byToken.set(emitter.token, emitter);
      emitters.push(emitter);
    }
    emitter.scene = opts.scene || emitter.scene || null;
    emitter.getPosition = typeof opts.getPosition === 'function' ? opts.getPosition : emitter.getPosition || null;
    emitter.isPlayer = opts.isPlayer !== undefined ? !!opts.isPlayer
      : (emitter.isPlayer ?? !!root.ActorRegistry?.isPlayer?.(actor));
    emitter.mode = MODE_SPACING[opts.mode] ? opts.mode : (emitter.mode || 'move');
    emitter.intensity = clamp(finite(opts.intensity, emitter.intensity ?? 1), 0, 2);
    emitter.height = finite(opts.height, emitter.height ?? 0);
    if (opts.lanes !== undefined) setLanes(emitter, opts.lanes);
    if (samplePosition(emitter)) {
      emitter.hasCur = true;
      if (!emitter.hasLast) {
        emitter.lastX = emitter.curX; emitter.lastY = emitter.curY; emitter.lastZ = emitter.curZ;
        emitter.hasLast = true;
      }
    }
    selectionDirty = true;
    syncIntegrations();
    return emitter.token;
  }

  function unregister(tokenOrActor) {
    const emitter = byToken.get(tokenOrActor) || byActor.get(tokenOrActor);
    if (!emitter) return false;
    byActor.delete(emitter.actor);
    byToken.delete(emitter.token);
    const i = emitters.indexOf(emitter);
    if (i >= 0) emitters.splice(i, 1);
    emitter.selected = false;
    selectionDirty = true;
    pruneBatches();
    syncIntegrations(); // Stays enabled until its live streaks expire.
    return true;
  }

  function clearStreaks() {
    // Release every batch: retaining scene -> batch entries while Off (or
    // after teardown) pins whole scenes that may have been evicted.
    for (const [scene, batch] of [...batches]) {
      for (let slot = 0; slot < batch.highWater; slot++) {
        if (batch.slotEmitter[slot]) killSlot(batch, slot, 'shed');
      }
      releaseBatch(scene, batch);
    }
  }

  // Drop batches whose scene no emitter uses and which hold no live
  // streaks, so scene references are never retained past their actors.
  function pruneBatches() {
    for (const [scene, batch] of batches) {
      if (batch.live) continue;
      let inUse = false;
      for (let i = 0; i < emitters.length; i++) {
        if (emitters[i].scene === scene) { inUse = true; break; }
      }
      if (!inUse) releaseBatch(scene, batch);
    }
  }

  function update(nowMs, cameraArg) {
    const now = finite(nowMs, root.performance?.now?.() ?? Date.now());
    if (lastNowMs === null) lastNowMs = now;
    const dt = clamp((now - lastNowMs) / 1000, 0, 1);
    lastNowMs = now;
    clockSec += dt;
    ensureIntegrations();
    if (modeSetting === 'off') { syncIntegrations(); return 0; }

    // Expiry sweep: bounded by the 768-slot cap per scene, no allocation.
    for (const [scene, batch] of batches) {
      for (let slot = 0; slot < batch.highWater; slot++) {
        if (batch.slotEmitter[slot] && batch.slotExpiry[slot] <= clockSec) {
          killSlot(batch, slot, 'expired');
        }
      }
      batch.time.value = clockSec;
      if (!batch.live) {
        let inUse = false;
        for (let i = 0; i < emitters.length; i++) {
          if (emitters[i].scene === scene) { inUse = true; break; }
        }
        if (!inUse) releaseBatch(scene, batch);
        else batch.mesh.visible = false;
      }
    }

    for (let i = 0; i < emitters.length; i++) {
      const e = emitters[i];
      e.hasCur = samplePosition(e);
      if (!e.hasCur) e.hasLast = false;
    }
    if (selectionDirty || now - lastCullMs >= CULL_CADENCE_MS) {
      lastCullMs = now;
      refreshSelectionAndCulling(resolveCamera(cameraArg));
    }

    const cap = caps();
    pruneToCaps(cap);
    const spacingMode = modeSetting === 'reduced' ? 1.7 : 1;
    for (let i = 0; i < emitters.length; i++) {
      const e = emitters[i];
      if (!e.hasCur) continue;
      if (!e.hasLast) {
        e.lastX = e.curX; e.lastY = e.curY; e.lastZ = e.curZ; e.hasLast = true;
        continue;
      }
      const dx = e.curX - e.lastX, dz = e.curZ - e.lastZ;
      const dist = Math.sqrt(dx * dx + dz * dz);
      const fromX = e.lastX, fromY = e.lastY, fromZ = e.lastZ;
      e.lastX = e.curX; e.lastY = e.curY; e.lastZ = e.curZ;
      if (dist > TELEPORT_DISTANCE) { e.distAcc = 0; continue; }
      if (!e.selected || e.culled || !e.laneCount || !e.scene || e.intensity <= 0) {
        e.distAcc = 0; // No catch-up burst when the actor becomes visible.
        continue;
      }
      if (dist > 1e-4) { e.dirX = dx / dist; e.dirZ = dz / dist; }
      e.distAcc += dist;
      // Governor pressure also thins NPC emission spacing; the player's
      // spacing is the last thing to change.
      const qualitySpacing = e.isPlayer
        ? 1 / (0.7 + 0.3 * qualityScale)
        : 1 / (0.35 + 0.65 * qualityScale);
      const spacing = MODE_SPACING[e.mode] * spacingMode * qualitySpacing
        / (0.5 + 0.5 * clamp(e.intensity, 0, 2));
      let count = Math.floor((e.distAcc + 1e-9) / spacing); // Epsilon: exact spacing multiples.
      if (count <= 0) continue;
      e.distAcc -= count * spacing;
      if (count > MAX_EMIT_PER_UPDATE) { shed += count - MAX_EMIT_PER_UPDATE; count = MAX_EMIT_PER_UPDATE; }
      for (let n = 0; n < count; n++) {
        const t = dist > 1e-4 ? (n + 1) / count : 1;
        emitOne(e,
          fromX + (e.curX - fromX) * t,
          fromY + (e.curY - fromY) * t,
          fromZ + (e.curZ - fromZ) * t,
          e.dirX, e.dirZ, cap);
      }
    }

    for (const batch of batches.values()) {
      // Shrink the drawn prefix past dead tail slots: instanceCount is the
      // vertex cost, and expired slots beyond the live tail must not keep
      // the batch at its historical high-water mark forever.
      while (batch.highWater > 0 && !batch.slotEmitter[batch.highWater - 1]) batch.highWater--;
      // Keep the ring cursor at the drawn prefix tail when it shrank, so
      // new streaks append there instead of re-extending instanceCount
      // over a gap of dead slots.
      if (batch.cursor > batch.highWater) batch.cursor = batch.highWater;
      if (batch.dirty && batch.dirtyMax >= batch.dirtyMin) {
        // Upload only the slots written since the last flush, not all
        // 768x15 floats. updateRange is the r128-era spelling (also read
        // by the WebGPU attribute path); addUpdateRange where present.
        for (const attr of [batch.origin, batch.dir, batch.color, batch.params]) {
          const size = attr.itemSize || 4;
          const offset = batch.dirtyMin * size;
          const count = (batch.dirtyMax - batch.dirtyMin + 1) * size;
          if (typeof attr.addUpdateRange === 'function') attr.addUpdateRange(offset, count);
          else if (attr.updateRange) { attr.updateRange.offset = offset; attr.updateRange.count = count; }
          attr.needsUpdate = true;
        }
      }
      batch.dirty = false; batch.dirtyMin = Infinity; batch.dirtyMax = -1;
      batch.mesh.geometry.instanceCount = batch.highWater;
      batch.mesh.visible = batch.live > 0;
      batch.time.value = clockSec;
    }
    syncIntegrations();
    return totalLive;
  }

  function setModeSetting(mode) {
    if (mode !== 'off' && mode !== 'reduced' && mode !== 'full') return modeSetting;
    if (mode !== modeSetting) {
      modeSetting = mode;
      selectionDirty = true;
      lastCullMs = -Infinity;
      if (mode === 'off') {
        clearStreaks();
        for (let i = 0; i < emitters.length; i++) emitters[i].distAcc = 0;
        // Off gates the whole condition presentation, not just streaks:
        // the lease owner releases weapon glow + movement leases too.
        try { root.ConditionVisuals?.handleVisualsOff?.(); } catch (_) { errors++; }
      }
      lastNowMs = null; // No time jump / emission burst on re-enable.
    }
    try { root.localStorage?.setItem(SETTINGS_KEY, mode); } catch (_) { /* Private mode etc. */ }
    ensureIntegrations();
    syncIntegrations();
    return modeSetting;
  }

  function setQualityScale(scale) {
    const value = Number(scale);
    if (!Number.isFinite(value)) return qualityScale;
    qualityScale = clamp(value, 0, 1);
    selectionDirty = true;
    pruneToCaps(caps()); // Shed NPC streaks immediately, player reserve last.
    return qualityScale;
  }

  function debugStats() {
    const cap = caps();
    let selected = 0, culled = 0, players = 0;
    const byCondition = {};
    const backends = [];
    for (let i = 0; i < emitters.length; i++) {
      const e = emitters[i];
      if (e.selected) selected++;
      if (e.culled) culled++;
      if (e.isPlayer) players++;
      for (let lane = 0; lane < e.laneCount; lane++) {
        if (e.laneIds[lane]) {
          byCondition[e.laneIds[lane]] = (byCondition[e.laneIds[lane]] || 0) + e.laneEmitted[lane];
        }
      }
    }
    for (const batch of batches.values()) backends.push(batch.backend);
    return {
      caps: {
        total: CAP_TOTAL, perActor: CAP_PER_ACTOR, maxEmitters: CAP_EMITTERS,
        effectiveTotal: cap.total, npcTotal: cap.npcTotal, playerReserve: cap.reserve,
        perActorNpc: cap.perActorNpc, perActorPlayer: cap.perActorPlayer,
      },
      active: {
        emitters: emitters.length, selectedEmitters: selected, culledEmitters: culled,
        playerEmitters: players, npcEmitters: emitters.length - players,
        streaks: totalLive, playerStreaks: playerLive, npcStreaks: npcLive,
        batches: batches.size, pooledBatches: batchPool.length,
      },
      emitted, shed, overwritten, expired, errors,
      emittedByCondition: byCondition,
      modeSetting, qualityScale, backends,
      schedulerRegistered, renderHookRegistered: hookRegistered,
      integrationsActive: !!integrationsActive,
    };
  }

  // Settings > Visual Effects select (index.html); bound once DOM exists.
  function bindSettingsSelect() {
    const select = root.document?.getElementById?.('settingConditionStreaks');
    if (!select || select.dataset.conditionStreaksBound) return;
    select.dataset.conditionStreaksBound = '1';
    select.value = modeSetting;
    select.addEventListener('change', () => setModeSetting(select.value));
  }
  if (root.document?.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', bindSettingsSelect, { once: true });
  else bindSettingsSelect();

  root.MovementStreakRenderer = Object.freeze({
    register, unregister, update,
    setModeSetting, getModeSetting: () => modeSetting,
    setQualityScale, getQualityScale: () => qualityScale,
    debugStats, debugSnapshot: debugStats,
    CAPS: Object.freeze({ total: CAP_TOTAL, perActor: CAP_PER_ACTOR, maxEmitters: CAP_EMITTERS }),
  });
  ensureIntegrations();
})();
