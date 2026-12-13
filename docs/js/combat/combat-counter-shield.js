// Combat counter shield — the weapon tool's hold-slot defensive stance.
// While held it drains stamina; incoming hits are absorbed and can trigger a
// short automatic riposte. Presentation helpers below are cosmetic only.
(() => {
  "use strict";
  if (!window.Combat?.abilities) {
    console.error('combat-counter-shield.js requires combat-core.js + combat-loadout.js to load first');
    return;
  }

  let DRAIN_PER_S = 20;
  const STAMINA_REGEN_BLOCK_SOURCE = 'counter-shield-hold'; // Used to own only Counter Shield's entry in ResourceSystem's composable Stamina-regeneration blocker registry.
  let MIN_STAMINA_TO_RAISE = 6;
  let COUNTER_COOLDOWN_S = 0.62;
  let COUNTER_DAMAGE_MUL = 4.4;
  let COUNTER_RANGE_MUL = 1.7;
  let COUNTER_HALF_CONE_DEG = 8;
  let COUNTER_KNOCKBACK_MUL = 2.25;

  const BLOCK_POSE = {
    neutral: { x: 0, y: 0,    z: 0.16, pitch: 0,  yaw: 0, bodyYaw: 0, secondaryGrip: { enabled: false, percent: 50, primaryPercent: 50 }, dualWield: { enabled: true } },
    windup:  { x: 0, y: 0.05, z: 0.30, pitch: 14, yaw: 0, bodyYaw: -20, secondaryGrip: { enabled: true, percent: 50, primaryPercent: 50 }, dualWield: { enabled: true } },
    strike:  { x: 0, y: 0.05, z: 0.30, pitch: 14, yaw: 0, bodyYaw: -20, secondaryGrip: { enabled: true, percent: 50, primaryPercent: 50 }, dualWield: { enabled: true } },
  };
  let BLOCK_WINDUP_S = 0.12, BLOCK_STRIKE_S = 0.12;
  let COUNTER_WINDUP_S = 0.0525, COUNTER_STRIKE_S = 0.16, COUNTER_HOLD_S = 0.49125;

  // Counter Shield keeps four under-weapon layers. Offensive holds reuse
  // those plus six initially-transparent over-layers (two per Charged
  // Breaker milestone); the over-layers can also rise continuously for Flurry.
  const FIELD_COLOR = 0x75d9ff;
  const GLOW_LAYERS = [
    { kind: 'under', scale: 1.025, opacity: 0.72, pulse: 0.05 },
    { kind: 'under', scale: 1.065, opacity: 0.44, pulse: 0.08 },
    { kind: 'under', scale: 1.125, opacity: 0.25, pulse: 0.11 },
    { kind: 'under', scale: 1.205, opacity: 0.12, pulse: 0.15 },
    { kind: 'over', tier: 1, scale: 1.008, opacity: 0.28 },
    { kind: 'over', tier: 1, scale: 1.018, opacity: 0.20 },
    { kind: 'over', tier: 2, scale: 1.028, opacity: 0.17 },
    { kind: 'over', tier: 2, scale: 1.040, opacity: 0.14 },
    { kind: 'over', tier: 3, scale: 1.052, opacity: 0.12 },
    { kind: 'over', tier: 3, scale: 1.066, opacity: 0.10 },
  ];
  const TRAIL_LIFETIME_S = 0.16; // Short weapon-shaped afterimages live only during an active offensive swing.
  const TRAIL_MIN_ANGULAR_SPEED = 3.4; // rad/s; rejects Charged Breaker's slow windup but catches actual swings.
  const TRAIL_MIN_LINEAR_SPEED = 1.1; // world units/s; catches fast translational weapon movement as a fallback.

  function now() { return window.Combat.playerAttackClockSeconds?.() ?? performance.now() / 1000; }

  function findPlayerToolHolder(deps) {
    const scene = deps?.getActiveScene?.();
    if (!scene?.children) return null;
    for (const child of scene.children) {
      if (!child || child.name === 'banditToolHolder') continue;
      if (child.children?.some(mesh => !!mesh?.userData?.toolPlane)) return child;
    }
    return null;
  }

  const previousCombatInit = window.Combat.init;
  if (typeof previousCombatInit === 'function') {
    window.Combat.init = function initWithPlayerToolHolder(injectedDeps) {
      if (injectedDeps && typeof injectedDeps.toolHolder !== 'function') {
        injectedDeps.toolHolder = () => findPlayerToolHolder(injectedDeps);
        injectedDeps.toolHolderDebugSource = 'active-scene-toolPlane-scan';
      }
      return previousCombatInit(injectedDeps);
    };
  }

  if (!window.Combat._heavyTelegraphIterableCompatInstalled) {
    const previousCombatUpdate = window.Combat.update;
    window.Combat.update = function heavyTelegraphIterableCompatUpdate(dt) {
      const result = previousCombatUpdate(dt);
      const deps = window.Combat.deps;
      const visualApi = window.Combat.heavyTelegraphVisuals;
      const hostiles = deps?.hostileObjects;
      if (
        visualApi?.update &&
        !visualApi.acceptsIterableHostiles &&
        deps?.player &&
        hostiles &&
        !Array.isArray(hostiles) &&
        typeof hostiles[Symbol.iterator] === 'function'
      ) {
        deps.hostileObjects = Array.from(hostiles);
        try {
          visualApi.update(dt);
        } finally {
          deps.hostileObjects = hostiles;
        }
      }
      return result;
    };
    window.Combat._heavyTelegraphIterableCompatInstalled = true;
    window.__farmLog?.('[heavy-telegraph] iterable hostile collection compatibility tick installed.', 'info', 'combat');
  }

  const silhouetteByHolder = new Map();
  const offensiveGlowByOwner = new Map(); // Used by held offensive techniques to reuse Counter Shield's weapon-silhouette language without particle emitters.
  const trailGhosts = []; // Active weapon-shape afterimages; never updated while no offensive glow request is active.
  const trailGhostPool = []; // Detached mesh/material pairs can be reused across actors and scenes.
  const MAX_MOTION_TRAILS = 32; // Global draw/heap budget even when many hostile Charged Breakers swing together.
  const trailSampleBySource = new WeakMap(); // Last sampled world transform per real weapon mesh while an offensive attack is active.
  let trailScratch = null; // Lazily initialized once; no per-sample THREE transform allocations.
  let externalWeaponGlowActive = false; // Set by enemy heavy presentation only while a bandit heavy/Counter Shield is actually active.
  let cleanupVisualsNextTick = false; // Runs one final disposal pass immediately after an effect ends, then returns to the idle O(1) gate.
  const OFFENSIVE_CHARGE_COLOR = 0xffc85a; // Used by bandit Charged Breaker so its shared silhouette glow matches the player's authored charge color.

  function clamp01(value) { return Math.max(0, Math.min(1, Number(value) || 0)); }

  function setOffensiveWeaponGlow(owner, intensity, options = {}) {
    if (!owner) return;
    const strength = clamp01(intensity);
    if (strength <= 0) { offensiveGlowByOwner.delete(owner); return; }
    offensiveGlowByOwner.set(owner, {
      owner,
      intensity: strength,
      expansion: clamp01(options.expansion ?? strength),
      color: Number.isFinite(Number(options.color)) ? Number(options.color) : 0xffc85a,
      label: options.label || owner,
      flowStrength: clamp01(options.flowStrength ?? 0),
      flowSpeed: Math.max(0, Number(options.flowSpeed) || 0),
      overlayMode: options.overlayMode || 'none',
      overlayProgress: clamp01(options.overlayProgress ?? 0),
      overlayLevel: Math.max(0, Math.floor(Number(options.overlayLevel) || 0)),
      flare: clamp01(options.flare ?? 0),
      motionTrail: !!options.motionTrail,
    });
  }

  function clearOffensiveWeaponGlow(owner) {
    if (owner) offensiveGlowByOwner.delete(owner);
    cleanupVisualsNextTick = true;
  }

  function strongestOffensiveGlow() {
    let strongest = null;
    for (const glow of offensiveGlowByOwner.values()) {
      if (!strongest || glow.intensity > strongest.intensity) strongest = glow;
    }
    return strongest;
  }

  function setExternalWeaponGlowActive(active) {
    const next = !!active;
    if (externalWeaponGlowActive && !next) cleanupVisualsNextTick = true;
    externalWeaponGlowActive = next;
  }

  function toolPlaneSources(holder, style = {}) {
    const isPlayer = holder === window.Combat?.deps?.toolHolder?.();
    const shield = isPlayer && window.HobunjiShieldEquipment?.active?.();
    if (isPlayer && window.HobunjiShieldEquipment && style.label === 'Counter Shield' && !window.CombatTutorial?.active?.()) return window.HobunjiShieldVisuals?.glowSources?.() || []; // No mainhand glow, even during shield texture loading.
    const roots = (holder?.children || []).filter(child =>
      !!child?.userData?.toolPlane &&
      child.name !== 'counter-shield-weapon-glow' &&
      !child?.userData?.counterShieldSilhouetteGlow
    );
    const sources = [];
    for (const root of roots) {
      root.traverse?.(obj => {
        if (
          obj?.isMesh &&
          obj.geometry &&
          obj.material &&
          !obj.userData?.counterShieldSilhouetteGlow
        ) sources.push(obj);
      });
    }
    return shield ? sources.filter(source => { for (let n=source;n&&n!==holder;n=n.parent) if (n.userData?.hobunjiDualWieldRoot && n.userData.side==='off') return false; return true; }) : sources;
  }

  function sourceTexture(source) {
    const mats = Array.isArray(source?.material) ? source.material : [source?.material];
    for (const material of mats) {
      if (material?.map) return material.map;
      if (material?.alphaMap) return material.alphaMap;
    }
    return null;
  }

  // WebGPURenderer: the silhouette shader below in TSL, same uniform names.
  // Every silhouette material shares ONE node graph whose values are read from
  // the drawn material each draw (HobunjiNodePorts.fromDrawn). A graph per
  // material made three build a fresh node graph + WGSL for every glow layer:
  // 10 layers x each weapon part, about 48 builds (36 ms) in one combat frame.
  let sharedSilhouetteFragment = null;
  function silhouetteFragmentNode() {
    if (sharedSilhouetteFragment) return sharedSilhouetteFragment;
    const ports = window.HobunjiNodePorts;
    const { Fn, If, Discard, uv, vec4, pow, sin, mix } = THREE.TSL;
    const value = (key, fallback) => ({ material }) => material?.uniforms?.[key]?.value ?? fallback;
    const map = ports.textureFromDrawn(({ material }) => material?.uniforms?.map?.value);
    const glowColor = ports.fromDrawn(new THREE.Color(FIELD_COLOR), value('glowColor'));
    const glowOpacity = ports.fromDrawn(0, value('glowOpacity', 0));
    const flowTime = ports.fromDrawn(0, value('flowTime', 0));
    const flowStrength = ports.fromDrawn(0, value('flowStrength', 0));
    const flowSpeed = ports.fromDrawn(0, value('flowSpeed', 0));
    sharedSilhouetteFragment = Fn(() => {
      const vUv = uv();
      const a = map.sample(vUv).a.toVar();
      If(a.lessThan(0.01), () => { Discard(); });
      const tongue = pow(sin(vUv.y.mul(15).sub(flowTime.mul(flowSpeed))).mul(0.5).add(0.5), 3);
      const tipLift = mix(0.78, 1.16, vUv.y);
      const flow = mix(1, tongue.mul(0.72).add(0.62).mul(tipLift), flowStrength).toVar();
      return vec4(glowColor.mul(flow), a.mul(glowOpacity).mul(flow));
    })();
    return sharedSilhouetteFragment;
  }
  function makeNodeSilhouetteMaterial(texture, opacity) {
    const material = new THREE.NodeMaterial();
    Object.assign(material, { transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false, lights: false });
    let boundMap = texture;
    material.uniforms = {
      map: { get value() { return boundMap; }, set value(v) { if (v) boundMap = v; } }, // Disposal writes null; keep the last real texture bound.
      glowColor: { value: new THREE.Color(FIELD_COLOR) }, glowOpacity: { value: opacity },
      flowTime: { value: 0 }, flowStrength: { value: 0 }, flowSpeed: { value: 0 },
    };
    material.fragmentNode = silhouetteFragmentNode();
    return material;
  }

  function makeSilhouetteMaterial(texture, opacity) {
    if (texture && window.HobunjiNodePorts?.enabled()) return makeNodeSilhouetteMaterial(texture, opacity);
    if (texture) {
      return new THREE.ShaderMaterial({
        uniforms: {
          map: { value: texture },
          glowColor: { value: new THREE.Color(FIELD_COLOR) },
          glowOpacity: { value: opacity },
          flowTime: { value: 0 },
          flowStrength: { value: 0 },
          flowSpeed: { value: 0 },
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
            // Weapon art is authored base→tip on local V. The negative time
            // phase makes bright tongues travel from V=0 toward V=1 instead
            // of breathing outward around the silhouette.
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
    return new THREE.MeshBasicMaterial({
      color: FIELD_COLOR,
      transparent: true,
      opacity,
      depthWrite: false,
      depthTest: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
  }

  function disposeSilhouetteEntry(entry) {
    for (const layer of entry?.layers || []) {
      layer.mesh.parent?.remove(layer.mesh);
      layer.mesh.material?.dispose?.();
    }
  }

  function rebuildWeaponSilhouette(holder, sources) {
    const old = silhouetteByHolder.get(holder);
    if (old) disposeSilhouetteEntry(old);
    const layers = [];
    sources.forEach((source, sourceIndex) => {
      const texture = sourceTexture(source);
      GLOW_LAYERS.forEach((spec, layerIndex) => {
        const material = makeSilhouetteMaterial(texture, spec.opacity);
        const mesh = new THREE.Mesh(source.geometry, material);
        mesh.name = 'counter-shield-weapon-silhouette-glow';
        mesh.userData.counterShieldSilhouetteGlow = true;
        mesh.userData.baseOpacity = spec.opacity;
        mesh.userData.baseScaleFactor = spec.scale;
        mesh.userData.pulseAmount = spec.pulse || 0;
        mesh.userData.layerIndex = layerIndex;
        mesh.userData.layerKind = spec.kind;
        mesh.userData.layerTier = spec.tier || 0;
        mesh.userData.overlayIndex = spec.kind === 'over' ? Math.max(0, layerIndex - 4) : -1;
        mesh.userData.phase = sourceIndex * 0.47 + layerIndex * 0.91;
        // Parent directly to the REAL rendered weapon mesh. Identity local
        // transform means the glow inherits the weapon's final render
        // position/rotation automatically, even if the weapon moves later in
        // the frame after Combat.update.
        mesh.position.set(0, 0, 0);
        mesh.quaternion.identity();
        mesh.scale.setScalar(1);
        mesh.renderOrder = spec.kind === 'over'
          ? Number(source.renderOrder || 0) + 4 + layerIndex
          : Number(source.renderOrder || 0) - 8 - layerIndex;
        source.add(mesh);
        layers.push({ source, mesh });
      });
    });
    const entry = { holder, sources, layers };
    silhouetteByHolder.set(holder, entry);
    return entry;
  }

  function sameSources(a, b) {
    if (!a || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  function rootSceneForSource(source) {
    let node = source;
    while (node?.parent) node = node.parent;
    return node?.isScene ? node : window.Combat.deps?.getActiveScene?.();
  }

  function recycleTrailGhost(ghost) {
    ghost.mesh.parent?.remove(ghost.mesh);
    ghost.mesh.visible = false;
    ghost.mesh.geometry = null; // Don't retain old actors' weapon geometries across zone unloads.
    ghost.holder = null; // Drop the producer identity when the reusable ghost returns to the pool.
    if (ghost.mesh.material.uniforms?.map) ghost.mesh.material.uniforms.map.value = null;
    if (trailGhostPool.length < MAX_MOTION_TRAILS) trailGhostPool.push(ghost);
    else ghost.mesh.material?.dispose?.();
  }

  function clearTrailGhosts() {
    while (trailGhosts.length) recycleTrailGhost(trailGhosts.pop());
  }

  function updateTrailGhosts(timeS) {
    for (let i = trailGhosts.length - 1; i >= 0; i--) {
      const ghost = trailGhosts[i];
      const age = Math.max(0, timeS - ghost.bornAt);
      if (age >= TRAIL_LIFETIME_S) {
        recycleTrailGhost(ghost);
        trailGhosts.splice(i, 1);
        continue;
      }
      const fade = 1 - age / TRAIL_LIFETIME_S;
      const opacity = ghost.baseOpacity * fade * fade;
      if (ghost.mesh.material.uniforms?.glowOpacity) ghost.mesh.material.uniforms.glowOpacity.value = opacity;
      else ghost.mesh.material.opacity = opacity;
    }
  }

  function maybeSpawnMotionTrail(holder, source, style, timeS, color) {
    if (!style.motionTrail || !source?.parent) return;
    if (!trailScratch) trailScratch = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), scale: new THREE.Vector3() };
    source.updateWorldMatrix?.(true, false);
    const { position, quaternion, scale } = trailScratch;
    source.matrixWorld.decompose(position, quaternion, scale);

    let previous = trailSampleBySource.get(source);
    if (!previous) {
      previous = { position: position.clone(), quaternion: quaternion.clone(), sampledAt: timeS };
      trailSampleBySource.set(source, previous);
      return;
    }
    const dt = Math.max(1 / 240, timeS - previous.sampledAt);
    const angularSpeed = previous.quaternion.angleTo(quaternion) / dt;
    const linearSpeed = previous.position.distanceTo(position) / dt;
    previous.position.copy(position);
    previous.quaternion.copy(quaternion);
    previous.sampledAt = timeS;
    if (angularSpeed < TRAIL_MIN_ANGULAR_SPEED && linearSpeed < TRAIL_MIN_LINEAR_SPEED) return;
    if (trailGhosts.length >= MAX_MOTION_TRAILS) return;

    const scene = rootSceneForSource(source);
    if (!scene?.add) return;
    const texture = sourceTexture(source);
    const needsShader = !!texture;
    let poolIndex = -1;
    for (let i = trailGhostPool.length - 1; i >= 0; i--) {
      if (!!trailGhostPool[i].mesh.material.uniforms?.map === needsShader) { poolIndex = i; break; }
    }
    let ghost;
    if (poolIndex >= 0) {
      ghost = trailGhostPool.splice(poolIndex, 1)[0];
    } else {
      const material = makeSilhouetteMaterial(texture, 0.20);
      const mesh = new THREE.Mesh(source.geometry, material);
      mesh.name = 'weapon-charge-motion-trail';
      mesh.userData.weaponChargeMotionTrail = true;
      ghost = { mesh, bornAt: timeS, baseOpacity: 0 };
    }
    const mesh = ghost.mesh;
    mesh.geometry = source.geometry; // Geometry is borrowed from the live weapon and never disposed by the ghost.
    if (mesh.material.uniforms?.map) mesh.material.uniforms.map.value = texture;
    if (mesh.material.uniforms?.glowColor) mesh.material.uniforms.glowColor.value.setHex(color);
    if (mesh.material.uniforms?.flowStrength) mesh.material.uniforms.flowStrength.value = clamp01(style.flowStrength ?? 0);
    if (mesh.material.uniforms?.flowSpeed) mesh.material.uniforms.flowSpeed.value = Math.max(0, Number(style.flowSpeed) || 0);
    if (mesh.material.uniforms?.flowTime) mesh.material.uniforms.flowTime.value = timeS;
    if (mesh.material.color) mesh.material.color.setHex?.(color);
    mesh.position.copy(position);
    mesh.quaternion.copy(quaternion);
    mesh.scale.copy(scale).multiplyScalar(1.02 + clamp01(style.intensity) * 0.025);
    mesh.renderOrder = Number(source.renderOrder || 0) + 1;
    mesh.visible = true;
    scene.add(mesh);
    ghost.holder = holder; // Disposal retires active borrowers before releasing the held weapon.
    ghost.bornAt = timeS;
    ghost.baseOpacity = 0.20 + clamp01(style.intensity) * 0.16;
    trailGhosts.push(ghost);
  }

  function overlayOpacityScale(mesh, style) {
    if (mesh.userData.layerKind !== 'over') return 1;
    if (style.overlayMode === 'stepped') {
      return Number(style.overlayLevel || 0) >= Number(mesh.userData.layerTier || 0) ? 1 : 0;
    }
    if (style.overlayMode === 'linear') {
      const index = Math.max(0, Number(mesh.userData.overlayIndex) || 0);
      const start = index * 0.08;
      return clamp01((clamp01(style.overlayProgress) - start) / 0.58);
    }
    return 0;
  }

  function syncWeaponSilhouette(holder, timeS, style = {}) {
    const sources = toolPlaneSources(holder, style);
    let entry = silhouetteByHolder.get(holder);
    if (!entry || !sameSources(entry.sources, sources)) entry = rebuildWeaponSilhouette(holder, sources);
    const intensity = clamp01(style.intensity ?? 1);
    const expansion = clamp01(style.expansion ?? intensity);
    const color = Number.isFinite(Number(style.color)) ? Number(style.color) : FIELD_COLOR;
    const isOffensive = style.label !== 'Counter Shield';
    const opacityScale = isOffensive ? Math.max(0.025, intensity) : 1;
    const expansionScale = isOffensive ? expansion : 1;
    const flare = clamp01(style.flare ?? 0);

    for (const source of entry.sources) maybeSpawnMotionTrail(holder, source, style, timeS, color);

    for (const layer of entry.layers) {
      const { source, mesh } = layer;
      if (!source.parent) {
        mesh.visible = false;
        continue;
      }
      // Exact alignment is structural, not sampled: the glow is a child of
      // the real weapon mesh with an identity local transform.
      if (mesh.parent !== source) source.add(mesh);
      mesh.position.set(0, 0, 0);
      mesh.quaternion.identity();

      const pulseAmount = isOffensive ? 0 : mesh.userData.pulseAmount;
      const pulse = 1 + Math.sin(timeS * 5.2 + mesh.userData.phase) * pulseAmount;
      const authoredExpansion = 1 + (mesh.userData.baseScaleFactor - 1) * expansionScale;
      const flareScale = 1 + flare * 0.075;
      mesh.scale.setScalar(authoredExpansion * pulse * flareScale);

      const layerIndex = Number(mesh.userData.layerIndex || 0);
      mesh.renderOrder = mesh.userData.layerKind === 'over'
        ? Number(source.renderOrder || 0) + 4 + layerIndex
        : Number(source.renderOrder || 0) - 8 - layerIndex;
      mesh.visible = source.visible !== false;

      const opacityPulse = isOffensive ? 1 : 0.90 + Math.sin(timeS * 4.8 + mesh.userData.phase) * 0.10;
      const overlayScale = overlayOpacityScale(mesh, style);
      const opacity = mesh.userData.baseOpacity * opacityScale * opacityPulse * overlayScale * (1 + flare * 1.9);
      if (mesh.material.uniforms?.glowOpacity) {
        mesh.material.uniforms.glowOpacity.value = opacity;
        mesh.material.uniforms.glowColor?.value?.setHex?.(color);
        if (mesh.material.uniforms.flowTime) mesh.material.uniforms.flowTime.value = timeS;
        if (mesh.material.uniforms.flowStrength) mesh.material.uniforms.flowStrength.value = clamp01(style.flowStrength ?? 0);
        if (mesh.material.uniforms.flowSpeed) mesh.material.uniforms.flowSpeed.value = Math.max(0, Number(style.flowSpeed) || 0);
      } else {
        mesh.material.opacity = opacity;
        mesh.material.color?.setHex?.(color);
      }
    }
    entry.style = {
      intensity, expansion, color, label: style.label || 'Counter Shield',
      overlayMode: style.overlayMode || 'none',
      overlayProgress: clamp01(style.overlayProgress ?? 0),
      overlayLevel: Math.max(0, Math.floor(Number(style.overlayLevel) || 0)),
      flare,
      motionTrail: !!style.motionTrail,
    };
    return entry;
  }

  function collectNamedVisible(scene, name) {
    const found = [];
    scene?.traverse?.(obj => {
      if (obj?.name === name && obj.visible !== false) found.push(obj);
    });
    return found;
  }

  function hideCounterShieldFields(scene) {
    scene?.traverse?.(obj => {
      if (obj?.name === 'counter-shield-field') obj.visible = false;
    });
  }

  function syncAuthoredCounterShieldVisuals() {
    // This is the only per-frame gate while idle. No holder/source discovery,
    // scene traversal, shader updates, or trail sampling happens until one of
    // the relevant heavy effects is actually active.
    if (!offensiveGlowByOwner.size && !externalWeaponGlowActive && !cleanupVisualsNextTick) return;

    const timeS = performance.now() / 1000;
    const liveHolders = new Set();

    if (externalWeaponGlowActive) {
      const activeVisuals = window.Combat.heavyTelegraphVisuals?.activeVisuals?.();
      if (activeVisuals) {
        for (const visual of activeVisuals) {
          if (visual.fieldGroup) visual.fieldGroup.visible = false;
          if (!visual?.holder || (!visual.defensive && !visual.offensive)) continue;
          liveHolders.add(visual.holder);
          if (visual.defensive) {
            syncWeaponSilhouette(visual.holder, timeS, {
              intensity: 1,
              expansion: 1,
              color: FIELD_COLOR,
              label: 'Counter Shield',
            });
          } else {
            const targetCharge = clamp01(visual.actor?._banditSwingPoseScale ?? 1);
            const action = visual.actor?._banditAction;
            const windupProgress = action?.windupS > 0
              ? clamp01((Number(action.t) || 0) / action.windupS)
              : 1;
            const liveCharge = visual.actor?.telegraphState === 'windup'
              ? targetCharge * windupProgress
              : targetCharge;
            const readyPose = Number(window.Combat.chargedBreakerData?.MIN_READY_POSE) || 0.48;
            const overlayLevel = liveCharge >= 0.999 ? 3 : liveCharge >= 0.5 ? 2 : liveCharge >= readyPose ? 1 : 0;
            syncWeaponSilhouette(visual.holder, timeS, {
              intensity: Math.max(0.025, liveCharge),
              expansion: liveCharge,
              color: OFFENSIVE_CHARGE_COLOR,
              label: 'Charged Breaker',
              flowStrength: 1,
              flowSpeed: 8.5,
              overlayMode: 'stepped',
              overlayLevel,
              overlayProgress: liveCharge,
              motionTrail: true,
            });
          }
          if (visual.weaponGlowGroup) visual.weaponGlowGroup.visible = false;
        }
      }
    }

    const offensiveGlow = strongestOffensiveGlow();
    const playerHolder = offensiveGlow ? window.Combat.deps?.toolHolder?.() || null : null;
    if (offensiveGlow && playerHolder && !liveHolders.has(playerHolder)) {
      liveHolders.add(playerHolder);
      syncWeaponSilhouette(playerHolder, timeS, offensiveGlow);
    }

    updateTrailGhosts(timeS);

    for (const [holder, entry] of silhouetteByHolder) {
      if (liveHolders.has(holder)) continue;
      disposeSilhouetteEntry(entry);
      silhouetteByHolder.delete(holder);
    }

    if (!offensiveGlowByOwner.size && !externalWeaponGlowActive) clearTrailGhosts();
    cleanupVisualsNextTick = false;
  }

  function releaseHolder(holder) {
    const entry = silhouetteByHolder.get(holder); // Explicit owner teardown, independent of the next combat update.
    if (entry) {
      disposeSilhouetteEntry(entry);
      for (const source of entry.sources) trailSampleBySource.delete(source);
      silhouetteByHolder.delete(holder);
    }
    for (let i = trailGhosts.length - 1; i >= 0; i--) {
      if (trailGhosts[i].holder !== holder) continue;
      recycleTrailGhost(trailGhosts[i]);
      trailGhosts.splice(i, 1);
    }
  }

  function authoredVisualSnapshot() {
    const scene = window.Combat.deps?.getActiveScene?.();
    let fieldObjects = 0;
    let visibleFieldObjects = 0;
    scene?.traverse?.(obj => {
      if (obj?.name !== 'counter-shield-field') return;
      fieldObjects++;
      if (obj.visible !== false) visibleFieldObjects++;
    });
    let glowMeshCount = 0;
    for (const entry of silhouetteByHolder.values()) glowMeshCount += entry.layers.length;
    return {
      presentation: 'weapon-glow-only',
      fieldObjects,
      visibleFieldObjects,
      silhouetteHolders: silhouetteByHolder.size,
      silhouetteGlowMeshes: glowMeshCount,
      glowLayersPerWeaponMesh: GLOW_LAYERS.length,
      glowLayering: 'weapon-child under+over layers',
      activeMotionTrailGhosts: trailGhosts.length,
      pooledMotionTrailGhosts: trailGhostPool.length,
      maxMotionTrailGhosts: MAX_MOTION_TRAILS,
      runtimeActive: !!offensiveGlowByOwner.size || externalWeaponGlowActive,
      offensiveGlowRequests: [...offensiveGlowByOwner.values()].map(glow => ({ ...glow })),
    };
  }

  if (!window.Combat._counterShieldAuthoredVisualsInstalled) {
    const previousCombatUpdate = window.Combat.update;
    window.Combat.update = function counterShieldAuthoredPresentationUpdate(dt) {
      const result = previousCombatUpdate(dt);
      if (offensiveGlowByOwner.size || externalWeaponGlowActive || cleanupVisualsNextTick) {
        syncAuthoredCounterShieldVisuals();
      }
      return result;
    };
    window.Combat._counterShieldAuthoredVisualsInstalled = true;
  }
  window.Combat.counterShieldAuthoredVisuals = {
    update: syncAuthoredCounterShieldVisuals,
    releaseHolder,
    snapshot: authoredVisualSnapshot,
  };
  window.Combat.weaponChargeGlow = {
    set: setOffensiveWeaponGlow,
    clear: clearOffensiveWeaponGlow,
    setExternalActive: setExternalWeaponGlowActive,
    snapshot: () => ({
      requests: [...offensiveGlowByOwner.values()].map(glow => ({ ...glow })),
      silhouette: authoredVisualSnapshot(),
    }),
  };

  function register() {
    let active = false;
    let guardItemKey = null; // Capture the shield identity when raised; never redirect a pending riposte to a newly assigned item.
    const guardKey = deps => guardItemKey || deps.currentWeaponKey(); // Legacy isolated fixtures and loan tutorials keep their existing weapon identity.
    const guardStats = deps => window.WeaponShapeStats?.forKey?.(guardKey(deps), deps.getWeaponDefinition?.(guardKey(deps))) || window.WeaponShapeStats?.current?.() || { power: 1, speed: 1, range: 1, efficiency: 1 };
    const stillEquipped = deps => !window.HobunjiShieldEquipment || window.CombatTutorial?.active?.() || window.HobunjiShieldEquipment.active(deps)?.key === guardItemKey;
    let counterReadyAt = -99; // Lockout snapshots the previous counter's committed speed rather than the next attempted speed.
    let counterPending = false; // A second incoming hit cannot replace an unresolved counter's pose.
    let presentationSceneBackup = null;
    let presentationSceneHadOwn = false;
    let presentationSceneBridged = false;
    let presentationSceneReady = false;
    let lastPresentationLogSignature = '';
    let reassertBlockAt = -1;

    function resolvePlayerPresentationScene(deps) {
      const activeScene = deps.getActiveScene?.();
      if (activeScene?.isScene) return activeScene;
      let node = deps.toolHolder?.() || null;
      while (node?.parent) node = node.parent;
      return node?.isScene ? node : null;
    }

    function bridgePlayerPresentationScene(deps) {
      const scene = resolvePlayerPresentationScene(deps);
      presentationSceneReady = !!scene;
      if (!scene || !deps.player) return false;
      if (!presentationSceneBridged) {
        presentationSceneHadOwn = Object.prototype.hasOwnProperty.call(deps.player, 'scene');
        presentationSceneBackup = deps.player.scene;
        presentationSceneBridged = true;
      }
      deps.player.scene = scene;
      return true;
    }

    function restorePlayerPresentationScene(deps) {
      if (!presentationSceneBridged || !deps?.player) {
        presentationSceneReady = false;
        return;
      }
      if (presentationSceneHadOwn) deps.player.scene = presentationSceneBackup;
      else delete deps.player.scene;
      presentationSceneBackup = null;
      presentationSceneHadOwn = false;
      presentationSceneBridged = false;
      presentationSceneReady = false;
    }

    function getPresentationSnapshot() {
      const heavyEntries = window.Combat.heavyTelegraphVisuals?.snapshot?.() || [];
      const heavyRenderer = heavyEntries.find(entry => entry.actor === 'player') || null;
      const holder = window.Combat.deps?.toolHolder?.() || null;
      const hostileCollection = window.Combat.deps?.hostileObjects;
      return {
        active,
        sceneBridged: presentationSceneBridged,
        sceneReady: presentationSceneReady,
        holderReady: !!holder,
        holderSource: window.Combat.deps?.toolHolderDebugSource || 'combat-init',
        holderName: holder?.name || null,
        holderChildren: holder?.children?.length ?? 0,
        hostileCollectionType: hostileCollection?.constructor?.name || typeof hostileCollection,
        rendererCompatInstalled: !!window.Combat._heavyTelegraphIterableCompatInstalled,
        heavyRenderer,
        authoredVisuals: authoredVisualSnapshot(),
      };
    }

    function logPresentationSnapshot(reason, force = false) {
      const snapshot = getPresentationSnapshot();
      const signature = JSON.stringify(snapshot);
      if (!force && signature === lastPresentationLogSignature) return snapshot;
      lastPresentationLogSignature = signature;
      window.__farmLog?.(`[counter-shield-vfx] ${reason} ${signature}`, 'info', 'combat');
      return snapshot;
    }

    function raiseBlockPose(deps, reassert=false) {
      const shapeStats = guardStats(window.Combat.deps); // Defensive raise uses the weapon's real animation speed.
      const authored = window.HeldActionAnimations?.counterShield; // Read the shared editor-authored stance at the actual presentation boundary.
      const hasAuthoredPose = !!authored?.poses; // Isolated combat fixtures may omit the held-action library.
      const fallbackDuration = BLOCK_WINDUP_S + BLOCK_STRIKE_S;
      deps.triggerWeaponHoldVisual((hasAuthoredPose && authored.durationS) || fallbackDuration / shapeStats.speed, {
        anim: hasAuthoredPose ? authored.style || 'sweep' : 'sweep',
        pose: hasAuthoredPose ? authored.poses : BLOCK_POSE,
        offhandStance: reassert?'counterShieldReassert':'counterShield', // A riposte returns to the raised guard; don't drop it during the reassert.
        meleeSpacing: false, // Defensive raised-block stance is not an attack; the automatic thrust counter still receives normal melee spacing.
        windupFrac: (hasAuthoredPose ? authored.windupFrac : null) ?? BLOCK_WINDUP_S / fallbackDuration,
        strikeFrac: (hasAuthoredPose ? authored.strikeFrac : null) ?? 1,
      });
    }

    function tryAbsorb(amount, fromX, fromY) {
      if (!active) return false;
      const deps = window.Combat.deps;
      if (!stillEquipped(deps)) { onHoldEnd(); return false; }
      const effects = window.CombatProgression?.getEffects(guardKey(deps), 'counterShield')
        || { afflictions: {}, stats: {} };
      const staminaCost = (Math.max(MIN_STAMINA_TO_RAISE, amount * 0.5) * (1 + (effects.stats.absorbMul || 0)) / (guardStats(deps).efficiency || 1));
      window.ResourceSystem?.spendStamina(deps.player, staminaCost, 'Counter Shield block');
      deps.playCounterShieldBlockSfx?.(deps.player.x, deps.player.y, deps.getCurrentArea(), deps.player);
      deps.showToast(`Blocked! (-${Math.round(staminaCost)} stamina)`, true);
      window.CombatTutorial?.observe?.('block', { abilityId: 'counterShield' });
      window.CombatAttackEvents?.defensive?.({
        attacker: deps.player,
        weaponKey: guardKey(deps),
        abilityId: 'counterShield',
        target: window.CombatAttackEvents?.resolveIncomingSource?.(fromX, fromY, deps) || null,
        defensiveResult: 'block',
        metadata: { incomingAmount: amount, fromX, fromY },
      }); // The interceptor itself is the authoritative successful-block seam; enchantments do not reproduce collision checks.
      deps.spawnBurstEffect({ color: '#40ccff', rangePx: deps.TILE * 1.8 });
      triggerCounter(effects);
      return true;
    }

    function triggerCounter(effects) {
      const t = now();
      if (counterPending || t < counterReadyAt) return;
      const shapeStats = guardStats(window.Combat.deps); // Separate counter lockout must follow the visual attack tempo.
      const counterSpeed = (window.Combat.playerAttackSpeed?.(shapeStats.speed, 1) ?? ((window.ResourceSystem?.getExhaustionSpeed?.(window.Combat.deps?.player) ?? 1) * (shapeStats.speed) * (window.DoubleEdgedCombatTrinkets?.attackSpeed?.() || 1) * (1))); // Snapshot the same tempo for counter cooldown, windup, strike and hold.
      const cooldownS = COUNTER_COOLDOWN_S * (1 + (effects.stats.cooldownMul || 0)) / counterSpeed;
      const deps = window.Combat.deps;
      if (window.Combat.isStaggered(deps.player)) return;
      counterReadyAt = t + cooldownS;
      const counterItemKey = guardKey(deps); // Stable key captured by the staged counter below.
      const damageType = deps.weaponDamageTypeForTool?.(counterItemKey) || deps.currentWeaponDamageType();
      const baseAbil = deps.weaponAbility('cut', counterItemKey)
        || { damage: 14, rangePx: deps.TILE * 1.05, knockbackPxS: 360 };
      const baseDamage = baseAbil.damage * COUNTER_DAMAGE_MUL * (1 + (effects.stats.damageMul || 0)); // Existing riposte payload before cross-cutting enchantment modifiers.
      const rangePx = baseAbil.rangePx * COUNTER_RANGE_MUL * shapeStats.range;
      const halfConeRad = Math.min(Math.PI, COUNTER_HALF_CONE_DEG * Math.PI / 180 * shapeStats.range * (1 + (effects.stats.coneWidthMul || 0)));
      const baseKnockbackPxS = baseAbil.knockbackPxS * COUNTER_KNOCKBACK_MUL;
      const attackContext = window.CombatAttackEvents?.prepare?.({
        attacker: deps.player,
        weaponKey: guardKey(deps),
        abilityId: 'counterShield',
        damage: baseDamage,
        afflictionBonuses: effects.afflictions,
        knockbackPxS: baseKnockbackPxS,
        rangePx,
        halfConeRad,
        metadata: { attackAngle: deps.player.angle },
      }) || { modifiers: { damage: 1, footingDamage: 1, affliction: 1, knockback: 1 }, afflictionBonuses: effects.afflictions };
      let damage = Math.round((attackContext.damage ?? baseDamage) * (attackContext.modifiers?.damage || 1));
      let knockbackPxS = (attackContext.knockbackPxS ?? baseKnockbackPxS) * (attackContext.modifiers?.knockback || 1);
      let attackAfflictions = window.CombatAttackEvents?.scaleAfflictions?.(attackContext.afflictionBonuses || effects.afflictions, attackContext.modifiers?.affliction || 1)
        || effects.afflictions;
      const counterDurationS = (COUNTER_WINDUP_S + COUNTER_STRIKE_S) / counterSpeed;

      deps.triggerWeaponSwingVisual(counterDurationS, {
        anim: 'thrust',
        offhandStance: 'counterRiposte', // Start at the raised guard and finish at its independent strike pose.
        windupFrac: COUNTER_WINDUP_S / Math.max(0.001, COUNTER_WINDUP_S + COUNTER_STRIKE_S), // Preserve the authored windup fraction when Bloodrush shortens both phases equally.
        strikeFrac: 1,
        holdS: COUNTER_HOLD_S / counterSpeed,
        afflictionIds: Object.keys(attackAfflictions),
        coneRangePx: rangePx,
        coneHalfConeRad: halfConeRad,
        coneAngle: deps.player.angle,
      });
      const counterReturnTailS = Math.max(0.12, counterDurationS * 0.35);
      reassertBlockAt = now() + counterDurationS + counterReturnTailS + COUNTER_HOLD_S / counterSpeed;

      counterPending = true;
      window.Combat.beginStagedAction({
        playerAttackTiming: true,
        onComplete: () => { counterPending = false; },
        onCancel: () => { counterPending = false; },
        windupS: COUNTER_WINDUP_S / counterSpeed,
        strikeS: COUNTER_STRIKE_S / counterSpeed,
        recoverS: 0,
        attackContext,
        onStrike: () => {
          if (window.HobunjiShieldEquipment && !window.CombatTutorial?.active?.() && window.HobunjiShieldEquipment.active(deps)?.key !== counterItemKey) return;
          if (window.EnchantmentSystem?.beginLivingGustImpact?.(attackContext)) {
            damage = Math.round((attackContext.damage ?? baseDamage) * (attackContext.modifiers?.damage || 1));
            knockbackPxS = (attackContext.knockbackPxS ?? baseKnockbackPxS) * (attackContext.modifiers?.knockback || 1);
            attackAfflictions = window.CombatAttackEvents?.scaleAfflictions?.(attackContext.afflictionBonuses || effects.afflictions, attackContext.modifiers?.affliction || 1)
              || effects.afflictions;
          }
          deps.clearVegetationInAttackCone?.(
            deps.player.x, deps.player.y, deps.player.angle, rangePx, halfConeRad
          );
          let hits = 0, lastName = '';
          const ordinaryHitTargets = new Set(); // Used by Living Gust after the riposte's real cone decides ordinary hits.
          for (const c of deps.hostileObjects) {
            if (c.health <= 0 || c.areaId !== deps.getCurrentArea()) continue;
            if (!deps.inCone(
              deps.player.x, deps.player.y, deps.player.angle,
              c.x, c.y, rangePx, halfConeRad
            )) continue;
            const healthBefore = Math.max(0, Number(c.health) || 0); // Used for Mirrored Health's post-mitigation award.
            deps.damageCreature(
              c, damage, deps.player.x, deps.player.y, knockbackPxS,
              {
                attacker: deps.player, // Explicit source for Attack Power and Tempered Footing.
                abilityId: 'counterShield',
                shieldItemKey: counterItemKey,
                tag: damageType,
                category: 'defensiveHold',
                footingDamageMultiplier: attackContext.modifiers?.footingDamage || 1,
                afflictionBonuses: attackAfflictions,
              }
            );
            ordinaryHitTargets.add(c);
            window.CombatAttackEvents?.hit?.(attackContext, {
              target: c,
              actualDamage: Math.max(0, healthBefore - (Number(c.health) || 0)),
              afflictionBonuses: attackAfflictions,
            });
            deps.playWeaponHitSfx?.(
              damageType, c.x, c.y, c.areaId, undefined, 'large', false, c
            );
            hits++;
            lastName = c.def.label;
          }
          window.EnchantmentSystem?.applyPeripheralGust?.(attackContext, ordinaryHitTargets);
          if (hits > 0) {
            deps.showToast(
              `Shield Counter Riposte: hit ${hits > 1 ? hits + ' creatures' : 'the ' + lastName}!`,
              true
            );
            deps.awardWeaponMasteryXp();
          }
        },
        data: {
          meleeThreat: window.Combat.playerMeleeThreat(rangePx, halfConeRad, {
            yaw: deps.player.angle,
            source: 'Counter Shield',
          }),
        },
      });
    }

    function onHoldStart() {
      const deps = window.Combat.deps;
      const shield = window.HobunjiShieldEquipment?.active?.(deps);
      if (window.HobunjiShieldEquipment && !shield && !window.CombatTutorial?.active?.()) return;
      guardItemKey = shield?.key || deps.currentWeaponKey();
      if (deps.player.stamina <= (MIN_STAMINA_TO_RAISE / (guardStats(deps).efficiency || 1))) {
        restorePlayerPresentationScene(deps);
        logPresentationSnapshot('raise-failed', true);
        deps.showToast('Counter Shield failed: no stamina.', false);
        return;
      }
      bridgePlayerPresentationScene(deps);
      active = true;
      reassertBlockAt = -1;
      window.ResourceSystem?.setStaminaRegenBlocked?.(deps.player, STAMINA_REGEN_BLOCK_SOURCE, true);
      window.Combat.setPlayerDamageInterceptor(tryAbsorb);
      deps.showToast('Counter Shield raised: blocks and counters on contact.', true);
      raiseBlockPose(deps);
      logPresentationSnapshot('raised', true);
    }

    function onHoldUpdate(_slot, dt) {
      if (!active) return;
      const deps = window.Combat.deps;
      if (!stillEquipped(deps)) { onHoldEnd(); return; }
      bridgePlayerPresentationScene(deps);
      logPresentationSnapshot('state-change');
      const drainMul = 1 + (
        window.CombatProgression?.getEffects(guardKey(deps), 'counterShield')?.stats.drainMul || 0
      );
      window.ResourceSystem?.spendStamina(
        deps.player,
        Math.min(deps.player.stamina, (DRAIN_PER_S * drainMul * dt / (guardStats(deps).efficiency || 1))),
        'Counter Shield (holding)'
      );
      if (deps.player.stamina <= 0) {
        active = false;
        window.ResourceSystem?.setStaminaRegenBlocked?.(deps.player, STAMINA_REGEN_BLOCK_SOURCE, false);
        window.Combat.setPlayerDamageInterceptor(null);
        restorePlayerPresentationScene(deps);
        logPresentationSnapshot('dropped-empty', true);
        deps.showToast('Counter Shield dropped: stamina empty.', false);
        return;
      }
      if (reassertBlockAt > 0 && now() >= reassertBlockAt && !(window.Combat.deps?.getWeaponAttackTimeline?.()?.remainingS > 0)) {
        reassertBlockAt = -1;
        raiseBlockPose(deps,true);
      }
    }

    function onHoldEnd() {
      if (!active) return;
      active = false;
      reassertBlockAt = -1;
      const deps = window.Combat.deps;
      window.ResourceSystem?.setStaminaRegenBlocked?.(deps.player, STAMINA_REGEN_BLOCK_SOURCE, false);
      deps.cancelWeaponSwingHold();
      window.Combat.setPlayerDamageInterceptor(null);
      restorePlayerPresentationScene(deps);
      logPresentationSnapshot('lowered', true);
      deps.showToast('Counter Shield lowered.', false);
    }

    window.Combat.abilities.register('counterShield', {
      label: 'Counter Shield',
      slotFamily: 'hold',
      category: 'defensiveHold',
      onHoldStart,
      onHoldUpdate,
      onHoldEnd,
      isActive: () => active,
    });

    window.Combat.counterShieldPlayerPresentation = {
      isRaised: key => active&&guardItemKey===key, // Cheap pose continuity query; no debug snapshot allocation.
      snapshot: getPresentationSnapshot,
      logSnapshot: (reason = 'manual') => logPresentationSnapshot(reason, true),
      resolveToolHolder: () => window.Combat.deps?.toolHolder?.() || null,
    };
  }

  register();

  window.Combat.counterShieldData = {
    COUNTER_DAMAGE_MUL,
    COUNTER_RANGE_MUL,
    COUNTER_HALF_CONE_DEG,
    COUNTER_KNOCKBACK_MUL,
  };

  window.Combat.applyCounterShieldConfig = function (cfg) {
    if (!cfg) return;
    if (cfg.DRAIN_PER_S != null) DRAIN_PER_S = cfg.DRAIN_PER_S;
    if (cfg.MIN_STAMINA_TO_RAISE != null) MIN_STAMINA_TO_RAISE = cfg.MIN_STAMINA_TO_RAISE;
    if (cfg.COUNTER_COOLDOWN_S != null) COUNTER_COOLDOWN_S = cfg.COUNTER_COOLDOWN_S;
    if (cfg.COUNTER_DAMAGE_MUL != null) COUNTER_DAMAGE_MUL = cfg.COUNTER_DAMAGE_MUL;
    if (cfg.COUNTER_RANGE_MUL != null) COUNTER_RANGE_MUL = cfg.COUNTER_RANGE_MUL;
    if (cfg.COUNTER_HALF_CONE_DEG != null) COUNTER_HALF_CONE_DEG = cfg.COUNTER_HALF_CONE_DEG;
    if (cfg.COUNTER_KNOCKBACK_MUL != null) COUNTER_KNOCKBACK_MUL = cfg.COUNTER_KNOCKBACK_MUL;
    if (cfg.BLOCK_WINDUP_S != null) BLOCK_WINDUP_S = cfg.BLOCK_WINDUP_S;
    if (cfg.BLOCK_STRIKE_S != null) BLOCK_STRIKE_S = cfg.BLOCK_STRIKE_S;
    if (cfg.COUNTER_WINDUP_S != null) COUNTER_WINDUP_S = cfg.COUNTER_WINDUP_S;
    if (cfg.COUNTER_STRIKE_S != null) COUNTER_STRIKE_S = cfg.COUNTER_STRIKE_S;
    if (cfg.COUNTER_HOLD_S != null) COUNTER_HOLD_S = cfg.COUNTER_HOLD_S;
    Object.assign(window.Combat.counterShieldData, {
      COUNTER_DAMAGE_MUL,
      COUNTER_RANGE_MUL,
      COUNTER_HALF_CONE_DEG,
      COUNTER_KNOCKBACK_MUL,
    });
  };
})();
