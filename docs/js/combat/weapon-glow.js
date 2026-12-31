// Weapon glow — the single owner of weapon-silhouette glow presentation.
//
// A scaled, additive, alpha-silhouette copy of the real held-weapon mesh(es),
// parented directly to each real mesh with an identity local transform, so the
// glow inherits the weapon's final render position/rotation even if the
// weapon moves later in the frame. This is the presentation language Counter
// Shield introduced in combat-counter-shield.js (four under-layers, faint
// over-layer(s), GLSL + TSL dual materials); this module generalises it so
// condition (buff/debuff) glow, Counter Shield and offensive charge glow can
// share one owner instead of stacking competing silhouette copies.
//
// Arbitration is per holder: the highest-priority live request wins and is
// the only one drawn; when it is released the next request resumes. Callers
// therefore never need to know about each other — they request, and release
// when their effect ends.
//
//   const handle = WeaponGlow.request(holder, {
//     sources: [weaponMesh, ...],        // or getSources: () => [weaponMesh]
//     lanes: [{ conditionId: 'burning', color: 0xff7733, weight: 2 },
//             { conditionId: 'chilled', color: 0x66ccff, weight: 1 }],
//     priority: 10,
//     token: 'condition-glow:actor-7',   // optional stable identity
//   });
//   WeaponGlow.release(handle);          // or WeaponGlow.release(token)
//   WeaponGlow.clearHolder(holder);      // actor teardown: every request
//   WeaponGlow.update(nowSeconds);       // per frame; idle is one Map check
//
// Two-tone lanes: the four under-layers are split between lanes in
// proportion to weight (largest remainder); the dominant lane takes the
// innermost under-layers and the faint over-layer, secondary lanes form the
// outer halo. A single lane gets every layer.
//
// Geometry and textures are BORROWED from the source meshes and are never
// disposed here. Glow meshes/materials are pooled and reused across holders.
(function (global) {
  'use strict';
  if (global.WeaponGlow) return;

  // Condition profile: Counter Shield's four under-layers verbatim, plus one
  // faint over-layer. Counter profile: Counter Shield's exact ten layers
  // (four under + six tiered over), so combat-counter-shield.js can delegate
  // its silhouette to this owner without a visual change; its motion trails
  // and overlay timing stay there and arrive here as style options.
  const PROFILES = {
    condition: [
      { kind: 'under', scale: 1.025, opacity: 0.72, pulse: 0.05 },
      { kind: 'under', scale: 1.065, opacity: 0.44, pulse: 0.08 },
      { kind: 'under', scale: 1.125, opacity: 0.25, pulse: 0.11 },
      { kind: 'under', scale: 1.205, opacity: 0.12, pulse: 0.15 },
      { kind: 'over', scale: 1.012, opacity: 0.18, pulse: 0 },
    ],
    counter: [
      { kind: 'under', scale: 1.025, opacity: 0.72, pulse: 0.05 },
      { kind: 'under', scale: 1.065, opacity: 0.44, pulse: 0.08 },
      { kind: 'under', scale: 1.125, opacity: 0.25, pulse: 0.11 },
      { kind: 'under', scale: 1.205, opacity: 0.12, pulse: 0.15 },
      { kind: 'over', tier: 1, scale: 1.008, opacity: 0.28, pulse: 0 },
      { kind: 'over', tier: 1, scale: 1.018, opacity: 0.20, pulse: 0 },
      { kind: 'over', tier: 2, scale: 1.028, opacity: 0.17, pulse: 0 },
      { kind: 'over', tier: 2, scale: 1.040, opacity: 0.14, pulse: 0 },
      { kind: 'over', tier: 3, scale: 1.052, opacity: 0.12, pulse: 0 },
      { kind: 'over', tier: 3, scale: 1.066, opacity: 0.10, pulse: 0 },
    ],
  };
  const MAX_GLOW_MESHES_PER_HOLDER = 40; // 8 weapon parts x 5 condition layers.
  const MAX_POOLED_MESHES = 80; // Detached pool bound; overflow disposes only our own material.
  const DEFAULT_COLOR = 0xffffff;

  const holders = new Map(); // holder -> { holder, requests: Map, active, sources, layers, truncated }
  const tokenIndex = new Map(); // token -> request record (release by token)
  const handleIndex = new WeakMap(); // handle -> request record (identity-checked release)
  const pool = []; // { mesh, kind: 'node' | 'shader' | 'basic' }
  let requestSeq = 0;
  let lastTimeS = 0;

  // Reused scratch for per-frame source refresh: no steady-state allocation.
  const scratchSources = [];
  const scratchSeen = new Set();
  const scratchStack = [];

  function clamp01(value) { return Math.max(0, Math.min(1, Number(value) || 0)); }
  function three() { return global.THREE; }

  // ---- source filtering -------------------------------------------------
  // Conventions found in the existing weapon visual owners:
  // - our own glow + Counter Shield glow + charge trails are silhouette
  //   copies, never sources (userData flags / names in combat-counter-shield).
  // - enchantment motes: group userData.weaponEnchantmentVfx, batch mesh
  //   userData.weaponEnchantmentMoteBatch / name weapon_enchantment_*.
  // - weapon fire: group userData.weaponInterleavedVfx / name
  //   weapon_interleaved_fire_* (weapon-layer-effects.js); dungeon fire
  //   group userData.dungeonFireVisual / name dungeonFire_*.
  // - dual-wield originals stay in the tree with every material
  //   visible=false while the visible duplicates (dual_wield_*_weapon,
  //   userData.hobunjiDualWieldDuplicate) are the drawn weapon; assembly
  //   source layers are hidden the same way. Material-hidden = not drawn =
  //   not a glow source. Hidden (visible=false) subtrees are not drawn.
  const EXCLUDED_FLAGS = [
    'weaponGlowSilhouette',
    'counterShieldSilhouetteGlow',
    'weaponChargeMotionTrail',
    'weaponEnchantmentVfx',
    'weaponEnchantmentMoteBatch',
    'weaponInterleavedVfx',
    'dungeonFireVisual',
    'hobunjiDrawHookOnly',
  ];
  const EXCLUDED_NAMES = new Set([
    'weapon-condition-glow',
    'counter-shield-weapon-glow',
    'counter-shield-weapon-silhouette-glow',
    'weapon-charge-motion-trail',
    'weapon_enchantment_mote_batch',
    'weapon_enchantment_metal_particles',
  ]);
  const EXCLUDED_NAME_PREFIXES = ['weapon_enchantment_', 'weapon_interleaved_fire_', 'dungeonFire_'];

  function isExcludedNode(node) {
    const ud = node?.userData;
    if (ud) {
      for (let i = 0; i < EXCLUDED_FLAGS.length; i++) if (ud[EXCLUDED_FLAGS[i]]) return true;
      if (Array.isArray(ud.fireEmitterVisuals) && ud.fireEmitterVisuals.length) return true;
    }
    const name = node?.name;
    if (name) {
      if (EXCLUDED_NAMES.has(name)) return true;
      for (let i = 0; i < EXCLUDED_NAME_PREFIXES.length; i++) {
        if (name.startsWith(EXCLUDED_NAME_PREFIXES[i])) return true;
      }
    }
    return false;
  }

  function hasVisibleMaterial(mesh) {
    const material = mesh?.material;
    if (!material) return false;
    if (Array.isArray(material)) return material.some(m => m && m.visible !== false);
    return material.visible !== false;
  }

  // Ancestor-aware eligibility for a mesh handed to us directly.
  function isEligibleSource(mesh) {
    if (!mesh?.isMesh || !mesh.geometry || !hasVisibleMaterial(mesh)) return false;
    for (let node = mesh; node; node = node.parent) {
      if (node.visible === false || isExcludedNode(node)) return false;
    }
    return true;
  }

  // Expand caller-supplied roots (weapon meshes, tool-plane groups, holders'
  // children) into eligible source meshes, pruning excluded/hidden subtrees.
  // A material-hidden mesh (dual-wield original) is skipped as a source but
  // its children are still visited: they can still be drawn.
  function collectSources(roots, out, seen) {
    out.length = 0;
    seen.clear();
    scratchStack.length = 0;
    if (!roots) return out;
    const list = Array.isArray(roots) ? roots : [roots];
    for (let i = list.length - 1; i >= 0; i--) if (list[i]) scratchStack.push(list[i]);
    while (scratchStack.length) {
      const node = scratchStack.pop();
      if (!node || node.visible === false || isExcludedNode(node)) continue;
      if (node.isMesh && node.geometry && hasVisibleMaterial(node) && !seen.has(node)) {
        seen.add(node);
        out.push(node);
      }
      const children = node.children;
      if (children) for (let i = children.length - 1; i >= 0; i--) scratchStack.push(children[i]);
    }
    return out;
  }

  function filterSources(roots) {
    return collectSources(roots, [], new Set()).slice();
  }

  function sourceTexture(source) {
    const mats = Array.isArray(source?.material) ? source.material : [source?.material];
    for (const material of mats) {
      if (material?.map) return material.map;
      if (material?.alphaMap) return material.alphaMap;
    }
    return null;
  }

  // ---- lanes ------------------------------------------------------------
  function normalizeColor(color) {
    if (Number.isFinite(Number(color)) && color !== null && color !== '' && typeof color !== 'object') {
      return Number(color) >>> 0;
    }
    if (color && typeof color.getHex === 'function') return color.getHex() >>> 0;
    if (color && Number.isFinite(color.r)) {
      const to255 = v => Math.max(0, Math.min(255, Math.round(clamp01(v) * 255)));
      return (to255(color.r) << 16) | (to255(color.g) << 8) | to255(color.b);
    }
    if (typeof color === 'string') {
      const hex = color.trim().replace(/^#/, '');
      if (/^[0-9a-fA-F]{6}$/.test(hex)) return parseInt(hex, 16);
      if (/^[0-9a-fA-F]{3}$/.test(hex)) return parseInt(hex.split('').map(c => c + c).join(''), 16);
    }
    return DEFAULT_COLOR;
  }

  // Dominant-first copy; caller mutation of the lanes array cannot leak in.
  function normalizeLanes(lanes) {
    const out = [];
    if (Array.isArray(lanes)) {
      for (let i = 0; i < lanes.length; i++) {
        const lane = lanes[i];
        const weight = Number(lane?.weight ?? 1);
        if (!lane || !(weight > 0)) continue;
        out.push({
          conditionId: lane.conditionId ?? null,
          color: normalizeColor(lane.color),
          weight,
          order: i,
        });
      }
    }
    out.sort((a, b) => (b.weight - a.weight) || (a.order - b.order));
    return out;
  }

  // Split `underCount` under-layers between dominant-first lanes by weight
  // (largest remainder, ties to the more dominant lane). Returns the lane
  // index for each under-layer, innermost first: dominant lanes fill from
  // the weapon outward, secondary lanes form the outer halo. Over-layers
  // always belong to the dominant lane (index 0).
  function allocateUnderLayers(lanes, underCount) {
    const allocation = new Array(underCount).fill(0);
    if (!lanes.length || underCount <= 0) return allocation;
    if (lanes.length === 1) return allocation;
    let total = 0;
    for (const lane of lanes) total += lane.weight;
    const counts = lanes.map(lane => Math.floor((lane.weight / total) * underCount));
    let assigned = counts.reduce((sum, n) => sum + n, 0);
    const remainders = lanes
      .map((lane, i) => ({ i, frac: (lane.weight / total) * underCount - counts[i] }))
      .sort((a, b) => (b.frac - a.frac) || (a.i - b.i));
    for (let k = 0; assigned < underCount; k = (k + 1) % remainders.length) {
      counts[remainders[k].i]++;
      assigned++;
    }
    let layer = 0;
    for (let laneIndex = 0; laneIndex < lanes.length; laneIndex++) {
      for (let n = 0; n < counts[laneIndex] && layer < underCount; n++) allocation[layer++] = laneIndex;
    }
    return allocation;
  }

  // ---- materials (GLSL + TSL dual, following combat-counter-shield) -----
  // WebGPURenderer: one shared TSL node graph whose uniform values are read
  // from the drawn material each draw (HobunjiNodePorts.fromDrawn). A graph
  // per material would rebuild WGSL for every glow layer.
  let sharedFragmentNode = null;
  function silhouetteFragmentNode() {
    if (sharedFragmentNode) return sharedFragmentNode;
    const THREE = three();
    const ports = global.HobunjiNodePorts;
    const { Fn, If, Discard, uv, vec4, pow, sin, mix } = THREE.TSL;
    const value = (key, fallback) => ({ material }) => material?.uniforms?.[key]?.value ?? fallback;
    const map = ports.textureFromDrawn(({ material }) => material?.uniforms?.map?.value);
    const glowColor = ports.fromDrawn(new THREE.Color(DEFAULT_COLOR), value('glowColor'));
    const glowOpacity = ports.fromDrawn(0, value('glowOpacity', 0));
    const flowTime = ports.fromDrawn(0, value('flowTime', 0));
    const flowStrength = ports.fromDrawn(0, value('flowStrength', 0));
    const flowSpeed = ports.fromDrawn(0, value('flowSpeed', 0));
    sharedFragmentNode = Fn(() => {
      const vUv = uv();
      const a = map.sample(vUv).a.toVar();
      If(a.lessThan(0.01), () => { Discard(); });
      const tongue = pow(sin(vUv.y.mul(15).sub(flowTime.mul(flowSpeed))).mul(0.5).add(0.5), 3);
      const tipLift = mix(0.78, 1.16, vUv.y);
      const flow = mix(1, tongue.mul(0.72).add(0.62).mul(tipLift), flowStrength).toVar();
      return vec4(glowColor.mul(flow), a.mul(glowOpacity).mul(flow));
    })();
    return sharedFragmentNode;
  }

  function makeNodeMaterial(texture, opacity) {
    const THREE = three();
    const material = new THREE.NodeMaterial();
    Object.assign(material, {
      transparent: true, depthWrite: false, depthTest: false,
      side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false, lights: false,
    });
    let boundMap = texture;
    material.uniforms = {
      // Disposal writes null; keep the last real texture bound (as Counter
      // Shield does) so a pooled node material never samples a null map.
      map: { get value() { return boundMap; }, set value(v) { if (v) boundMap = v; } },
      glowColor: { value: new THREE.Color(DEFAULT_COLOR) },
      glowOpacity: { value: opacity },
      flowTime: { value: 0 }, flowStrength: { value: 0 }, flowSpeed: { value: 0 },
    };
    material.fragmentNode = silhouetteFragmentNode();
    return material;
  }

  function makeShaderMaterial(texture, opacity) {
    const THREE = three();
    return new THREE.ShaderMaterial({
      uniforms: {
        map: { value: texture },
        glowColor: { value: new THREE.Color(DEFAULT_COLOR) },
        glowOpacity: { value: opacity },
        flowTime: { value: 0 }, flowStrength: { value: 0 }, flowSpeed: { value: 0 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D map;
        uniform vec3 glowColor;
        uniform float glowOpacity;
        uniform float flowTime;
        uniform float flowStrength;
        uniform float flowSpeed;
        varying vec2 vUv;
        void main() {
          float a = texture2D(map, vUv).a;
          if (a < 0.01) discard;
          // Weapon art is authored base->tip on local V; the negative time
          // phase makes bright tongues travel toward the tip.
          float tongue = pow(0.5 + 0.5 * sin(vUv.y * 15.0 - flowTime * flowSpeed), 3.0);
          float tipLift = mix(0.78, 1.16, vUv.y);
          float flow = mix(1.0, (0.62 + tongue * 0.72) * tipLift, flowStrength);
          gl_FragColor = vec4(glowColor * flow, a * glowOpacity * flow);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
  }

  function makeBasicMaterial(opacity) {
    const THREE = three();
    // No alpha texture to silhouette against: a plain additive copy, as
    // Counter Shield falls back for untextured weapon parts.
    return new THREE.MeshBasicMaterial({
      color: DEFAULT_COLOR,
      transparent: true,
      opacity,
      depthWrite: false,
      depthTest: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
  }

  function materialKindFor(texture) {
    if (!texture) return 'basic';
    return global.HobunjiNodePorts?.enabled?.() ? 'node' : 'shader';
  }

  // ---- mesh pool ----------------------------------------------------------
  function acquireLayerMesh(source, texture) {
    const kind = materialKindFor(texture);
    for (let i = pool.length - 1; i >= 0; i--) {
      if (pool[i].kind !== kind) continue;
      const entry = pool.splice(i, 1)[0];
      entry.mesh.geometry = source.geometry; // Borrowed; never disposed here.
      if (entry.mesh.material.uniforms?.map) entry.mesh.material.uniforms.map.value = texture;
      return entry;
    }
    const material = kind === 'node' ? makeNodeMaterial(texture, 0)
      : kind === 'shader' ? makeShaderMaterial(texture, 0)
        : makeBasicMaterial(0);
    const mesh = new (three().Mesh)(source.geometry, material);
    mesh.name = 'weapon-condition-glow';
    mesh.userData.weaponGlowSilhouette = true;
    mesh.userData.sharedToolGeometry = true; // Borrowed geometry: teardown must not dispose it.
    mesh.raycast = () => {}; // Cosmetic only; never a targeting hit.
    return { mesh, kind };
  }

  function recycleLayer(layer) {
    const { mesh } = layer;
    mesh.parent?.remove?.(mesh);
    mesh.visible = false;
    mesh.geometry = null; // Drop the borrowed geometry reference.
    // Drop the borrowed texture reference where the material allows it; the
    // node material's map setter deliberately keeps its last texture bound.
    if (mesh.material?.uniforms?.map && layer.kind === 'shader') mesh.material.uniforms.map.value = null;
    if (pool.length < MAX_POOLED_MESHES) pool.push(layer);
    else mesh.material?.dispose?.(); // Our own material only, never geometry/texture.
  }

  function recycleLayers(state) {
    for (const layer of state.layers) recycleLayer(layer);
    state.layers.length = 0;
    state.sources.length = 0;
    state.truncated = false;
  }

  // ---- style application --------------------------------------------------
  function overlayOpacityScale(spec, overlayIndex, style) {
    if (spec.kind !== 'over') return 1;
    if (style.overlayMode === 'stepped') return style.overlayLevel >= (spec.tier || 0) ? 1 : 0;
    if (style.overlayMode === 'linear') {
      const start = Math.max(0, overlayIndex) * 0.08;
      return clamp01((style.overlayProgress - start) / 0.58);
    }
    // Condition profile's single over-layer is always faintly on; the
    // counter profile's tiered over-layers stay dark until driven.
    return style.profile === 'counter' ? 0 : 1;
  }

  function applyStyle(state, timeS) {
    const record = state.active;
    if (!record) return;
    const style = record.style;
    for (const layer of state.layers) {
      const { source, mesh, spec } = layer;
      // A detached source renders nothing (the glow is its child), but style
      // is still applied so reattachment never shows a stale colour.
      if (mesh.parent !== source) source.add(mesh);
      // Exact alignment is structural: identity local transform on the real
      // weapon mesh; only the silhouette scale breathes.
      mesh.position.set(0, 0, 0);
      mesh.quaternion.identity();
      const pulse = style.pulse
        ? 1 + Math.sin(timeS * 5.2 + layer.phase) * (spec.pulse || 0)
        : 1;
      const expansion = 1 + (spec.scale - 1) * style.expansion;
      mesh.scale.setScalar(expansion * pulse * (1 + style.flare * 0.075));
      mesh.renderOrder = spec.kind === 'over'
        ? Number(source.renderOrder || 0) + 4 + layer.layerIndex
        : Number(source.renderOrder || 0) - 8 - layer.layerIndex;
      mesh.visible = source.visible !== false;
      const opacityPulse = style.pulse ? 0.90 + Math.sin(timeS * 4.8 + layer.phase) * 0.10 : 1;
      const opacity = spec.opacity * style.intensity * opacityPulse
        * overlayOpacityScale(spec, layer.overlayIndex, style)
        * (1 + style.flare * 1.9);
      const uniforms = mesh.material.uniforms;
      if (uniforms?.glowOpacity) {
        uniforms.glowOpacity.value = opacity;
        uniforms.glowColor?.value?.setHex?.(layer.color);
        if (uniforms.flowTime) uniforms.flowTime.value = timeS;
        if (uniforms.flowStrength) uniforms.flowStrength.value = style.flowStrength;
        if (uniforms.flowSpeed) uniforms.flowSpeed.value = style.flowSpeed;
      } else {
        mesh.material.opacity = opacity;
        mesh.material.color?.setHex?.(layer.color);
      }
    }
  }

  // (Re)build the drawn layers for the winning request. Reuses pooled
  // meshes/materials; sources beyond the per-holder cap are truncated whole
  // (never a partial layer stack on a weapon part).
  function buildLayers(state, sources) {
    recycleLayers(state);
    const record = state.active;
    if (!record || !record.lanes.length) return;
    const specs = PROFILES[record.style.profile] || PROFILES.condition;
    const maxSources = Math.floor(MAX_GLOW_MESHES_PER_HOLDER / specs.length);
    const used = Math.min(sources.length, maxSources);
    state.truncated = sources.length > used;
    const underCount = specs.reduce((n, spec) => n + (spec.kind === 'under' ? 1 : 0), 0);
    const underLanes = allocateUnderLayers(record.lanes, underCount);
    let underIndex = 0;
    let overlayIndex = 0;
    const laneForSpec = specs.map(spec => (spec.kind === 'under' ? underLanes[underIndex++] : 0));
    for (let s = 0; s < used; s++) {
      const source = sources[s];
      state.sources.push(source);
      const texture = sourceTexture(source);
      for (let i = 0; i < specs.length; i++) {
        const spec = specs[i];
        const lane = record.lanes[laneForSpec[i]];
        const entry = acquireLayerMesh(source, texture);
        const mesh = entry.mesh;
        mesh.userData.weaponGlowLayerKind = spec.kind;
        mesh.userData.weaponGlowLayerIndex = i;
        mesh.userData.weaponGlowConditionId = lane.conditionId;
        mesh.visible = true;
        source.add(mesh);
        state.layers.push({
          source, mesh, kind: entry.kind, spec,
          layerIndex: i,
          overlayIndex: spec.kind === 'over' ? overlayIndex++ : -1,
          phase: s * 0.47 + i * 0.91,
          color: lane.color,
          conditionId: lane.conditionId,
          laneIndex: laneForSpec[i],
          texture,
        });
      }
      overlayIndex = 0;
    }
    applyStyle(state, lastTimeS);
  }

  function resolveRequestSources(record) {
    const roots = typeof record.getSources === 'function' ? record.getSources() : record.sources;
    return collectSources(roots, scratchSources, scratchSeen);
  }

  // Refresh the winning request's sources (weapon swap, dual-wield toggle,
  // material-hidden original appearing/disappearing, texture swap). Rebuilds
  // only when the eligible source set actually changed.
  function refreshState(state) {
    const record = state.active;
    if (!record) { if (state.layers.length) recycleLayers(state); return; }
    const sources = resolveRequestSources(record);
    const specs = PROFILES[record.style.profile] || PROFILES.condition;
    const cappedLength = Math.min(
      sources.length, Math.floor(MAX_GLOW_MESHES_PER_HOLDER / specs.length));
    let same = state.sources.length === cappedLength;
    for (let i = 0; same && i < cappedLength; i++) same = state.sources[i] === sources[i];
    if (!same) {
      buildLayers(state, sources);
      return;
    }
    state.truncated = sources.length > cappedLength;
    // Same meshes: follow texture swaps (metal/mastery) in place. A texture
    // appearing/disappearing changes the material kind, so rebuild then.
    for (const layer of state.layers) {
      const texture = sourceTexture(layer.source);
      if (texture === layer.texture) continue;
      if (materialKindFor(texture) !== layer.kind) { buildLayers(state, sources); return; }
      layer.texture = texture;
      if (layer.mesh.material.uniforms?.map) layer.mesh.material.uniforms.map.value = texture;
    }
  }

  // ---- arbitration --------------------------------------------------------
  function winnerFor(state) {
    let best = null;
    for (const record of state.requests.values()) {
      if (!record.lanes.length || record.style.intensity <= 0) continue;
      if (!best || record.priority > best.priority
        || (record.priority === best.priority && record.seq > best.seq)) best = record;
    }
    return best;
  }

  function arbitrate(state) {
    const winner = winnerFor(state);
    if (winner !== state.active) {
      state.active = winner;
      if (winner) buildLayers(state, resolveRequestSources(winner).slice());
      else recycleLayers(state);
    } else if (winner) {
      refreshState(state);
      applyStyle(state, lastTimeS);
    }
  }

  function stateFor(holder) {
    let state = holders.get(holder);
    if (!state) {
      state = { holder, requests: new Map(), active: null, sources: [], layers: [], truncated: false };
      holders.set(holder, state);
    }
    return state;
  }

  function normalizeStyle(options) {
    return {
      profile: PROFILES[options.profile] ? options.profile : 'condition',
      intensity: options.intensity == null ? 1 : clamp01(options.intensity),
      expansion: options.expansion == null ? 1 : clamp01(options.expansion),
      pulse: options.pulse !== false,
      flare: clamp01(options.flare ?? 0),
      flowStrength: clamp01(options.flowStrength ?? 0),
      flowSpeed: Math.max(0, Number(options.flowSpeed) || 0),
      overlayMode: options.overlayMode || 'none',
      overlayProgress: clamp01(options.overlayProgress ?? 0),
      overlayLevel: Math.max(0, Math.floor(Number(options.overlayLevel) || 0)),
    };
  }

  // Request glow on a holder. Re-requesting with the same token updates that
  // request in place (lanes/priority/style/sources) and returns the same
  // handle; a token moved to another holder releases its old holder first.
  function request(holder, options = {}) {
    if (!holder || !three()) return null;
    const token = options.token ?? null;
    let record = token != null ? tokenIndex.get(token) : null;
    if (record && record.holder !== holder) releaseRecord(record);
    if (!record) {
      record = { holder, token, handle: null, seq: ++requestSeq };
      record.handle = {
        holder,
        token,
        release: () => release(record.handle),
        isActive: () => holders.get(holder)?.active === record,
      };
      handleIndex.set(record.handle, record);
      if (token != null) tokenIndex.set(token, record);
    }
    const wasActive = holders.get(holder)?.active === record;
    record.holder = holder;
    record.priority = Number.isFinite(Number(options.priority)) ? Number(options.priority) : 0;
    record.seq = ++requestSeq; // A refreshed request wins priority ties.
    record.lanes = normalizeLanes(options.lanes);
    record.sources = options.sources ?? null;
    record.getSources = typeof options.getSources === 'function' ? options.getSources : null;
    record.style = normalizeStyle(options);
    const state = stateFor(holder);
    state.requests.set(record, record);
    // A refreshed winner may have new lanes/profile: force a rebuild (pooled
    // meshes are reused) instead of only re-applying style to stale layers.
    if (wasActive) state.active = null;
    arbitrate(state);
    return record.handle;
  }

  function releaseRecord(record) {
    const state = holders.get(record.holder);
    if (record.token != null && tokenIndex.get(record.token) === record) tokenIndex.delete(record.token);
    if (!state || !state.requests.has(record)) return false;
    state.requests.delete(record);
    if (!state.requests.size) {
      recycleLayers(state);
      holders.delete(record.holder);
    } else {
      arbitrate(state); // The previous request resumes.
    }
    return true;
  }

  // Release by handle (identity-checked: a stale handle whose token was
  // reused by a newer request is a no-op) or by token. Unknown/stale
  // releases are no-ops.
  function release(handleOrToken) {
    if (handleOrToken == null) return false;
    const byHandle = (typeof handleOrToken === 'object' || typeof handleOrToken === 'function')
      ? handleIndex.get(handleOrToken)
      : null;
    if (byHandle) return releaseRecord(byHandle);
    const byToken = tokenIndex.get(handleOrToken);
    return byToken ? releaseRecord(byToken) : false;
  }

  // Actor teardown: drop every request for the holder and recycle its glow.
  function clearHolder(holder) {
    const state = holders.get(holder);
    if (!state) return false;
    for (const record of state.requests.values()) {
      if (record.token != null && tokenIndex.get(record.token) === record) tokenIndex.delete(record.token);
    }
    recycleLayers(state);
    holders.delete(holder);
    return true;
  }

  function clearAll() {
    for (const holder of [...holders.keys()]) clearHolder(holder);
  }

  // Per-frame tick. Idle cost is a single Map size check; active holders
  // refresh their (small) source set and pulse/flow uniforms. No allocation
  // in steady state beyond what a caller's getSources() itself allocates —
  // prefer a stable sources array or a cached getSources result.
  function update(nowS) {
    if (!holders.size) return false;
    lastTimeS = Number.isFinite(Number(nowS)) ? Number(nowS) : (global.performance?.now?.() ?? 0) / 1000;
    for (const state of holders.values()) {
      if (!state.active) continue;
      refreshState(state);
      applyStyle(state, lastTimeS);
    }
    return true;
  }

  function snapshot() {
    let glowMeshes = 0;
    let requests = 0;
    const holderSummaries = [];
    for (const state of holders.values()) {
      glowMeshes += state.layers.length;
      requests += state.requests.size;
      const active = state.active;
      holderSummaries.push({
        requests: state.requests.size,
        activeToken: active && (typeof active.token === 'string' || typeof active.token === 'number')
          ? active.token : null,
        activePriority: active ? active.priority : null,
        lanes: active ? active.lanes.map(lane => ({
          conditionId: lane.conditionId, color: lane.color, weight: lane.weight,
        })) : [],
        sources: state.sources.length,
        glowMeshes: state.layers.length,
        truncated: state.truncated,
      });
    }
    return {
      holders: holders.size,
      requests,
      glowMeshes,
      pooledMeshes: pool.length,
      maxGlowMeshesPerHolder: MAX_GLOW_MESHES_PER_HOLDER,
      holderSummaries,
    };
  }

  global.WeaponGlow = {
    request,
    release,
    clearHolder,
    clearAll,
    update,
    snapshot,
    isEligibleSource,
    filterSources,
    PROFILES,
    MAX_GLOW_MESHES_PER_HOLDER,
    _test: { allocateUnderLayers, normalizeLanes, poolSize: () => pool.length },
  };
})(typeof window !== 'undefined' ? window : globalThis);
