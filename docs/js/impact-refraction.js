// Localized air refraction for impacts (window.ImpactRefraction).
//
// Almost entirely GPU, per Benjamin's condition: the CPU writes ONE pooled
// record per impact (position, normal, tangent, birth, life, radius,
// strength) into preallocated instanced attributes and thereafter only
// advances a single clock uniform. Age, expansion, ripple, envelope and
// edge fade are all shader work (TSL + GLSL twins, following
// movement-streak-renderer.js / combat/lunge-trail-renderer.js). There is
// no per-frame CPU scan, allocation, scene traversal or matrix work: the
// pool is capped at 16 quads, ring-overwritten, and expiry is one O(1)
// comparison against the latest expiry in the pool (dead slots collapse
// to a degenerate quad in the vertex shader until overwritten).
//
// How a frame draws it (coordinator wiring, see renderPass below):
// WorldRenderPipeline calls renderPass() inside renderOutlinedPasses,
// after main/pngDepth/outline/target/screen-ink/mist/Kanthic and BEFORE
// seamId/composite, so the painterly composite processes the refracted
// image (and any already-baked screen ink) as one picture. The pass:
//   1. copies mainRT colour into a private scratch target (the
//      screenInkCopy precedent in world-render-pipeline.js; colour only,
//      depth/stencil of mainRT untouched, no feedback loop), then
//   2. draws the instanced quads from a PRIVATE scene (never added to
//      the world scene, so no main/held-replay/outline pass can draw
//      them) back into mainRT, sampling the scratch with a displaced UV,
//      depth-tested against mainRT's real scene depth (foreground
//      occluders hide the ripple; depthWrite off, so nothing occludes
//      anything else), autoClear off throughout, all renderer state
//      restored in finally.
// Both draws happen only on frames with a live impact (~0.4 s each).
// Outlines-off frames render straight to canvas with no mainRT colour to
// sample, so renderPass is a no-op there rather than forcing an offscreen
// pass the player turned off.
//
// Settings are SHARED with movement streaks: mode is read from
// MovementStreakRenderer.getModeSetting() whenever it is present (same
// Off/Reduced/Full select, same 'hobunji-condition-streaks' storage key
// as fallback), and the governor lever is min(own quality, streak
// quality), so the existing condition-streaks governor tier sheds
// refraction too. Reduced = cap 8, 0.55x strength; Full = cap 16. The scratch copy is
// half-resolution in ALL modes: the displaced sample is low-frequency,
// so full-res bought nothing for ~4x the copy bandwidth (the copy is
// the only fullscreen cost, and only while an impact lives).
//
// Flash-safe by construction: the effect adds no light. It only
// re-samples existing frame colour at a bounded UV offset (<= 0.016 UV,
// <= 0.009 in Reduced), under a smooth fade-in/out envelope, with
// strength/radius/life clamped at spawn. Output luminance is bounded by
// the source frame, so it cannot flash brighter than what was drawn.
//
// No PNG billboard, no generated outline (userData.noOutline, private
// scene, world layer only): visual-authoring.md has nothing to ink here.
//
// API:
//   spawn({ position|pos|{x,y,z}, normal, tangent, radius, strength,
//           life, scene }) -> slot index, or -1 when shed (Off, quality
//           0, non-finite position). normal defaults to world up,
//           tangent is orthogonalized against it (fallback: any
//           perpendicular). radius 0.15..2.5, strength 0..1, life
//           0.18..0.6 s, all clamped.
//   renderPass(renderer, camera, mainRT, scene, nowMs) -> drew?
//           Also accepts one object { renderer, camera, mainRT|target,
//           scene, now|nowMs }. Coordinator: call pre-composite (above).
//   update(nowMs)            -- advance the presentation clock (also
//           self-registers with RuntimeFrameScheduler pre-render and a
//           RenderHooks frame hook, enabled only while impacts live).
//   registerRenderHook()     -- (re)try scheduler/hook registration if
//           load order meant they were absent at module load.
//   setModeSetting/getModeSetting   -- shared with streaks (above).
//   setQualityScale/getQualityScale -- governor lever, 0..1.
//   clear() / dispose() / debugStats()
(() => {
  'use strict';
  const root = typeof window !== 'undefined' ? window : globalThis;
  if (root.ImpactRefraction) return;

  const CAP = 16;               // Hard live-impact ceiling (Full).
  const CAP_REDUCED = 8;        // Reduced setting ceiling.
  const SETTINGS_KEY = 'hobunji-condition-streaks'; // Shared with streaks.
  const SCHEDULER_ID = 'impact-refraction';
  const HOOK_ID = 'impact-refraction';
  const MAX_OFFSET_UV = 0.016;  // Flash-safe displacement ceiling (Full).
  const REDUCED_STRENGTH = 0.55;

  // Spawn-only records. Plain typed arrays exist before THREE does; the
  // instanced attributes wrap these same arrays, so spawn never allocates
  // and never waits on renderer construction.
  const originArr = new Float32Array(CAP * 3);
  const normalArr = new Float32Array(CAP * 3);
  const tangentArr = new Float32Array(CAP * 3);
  const paramsArr = new Float32Array(CAP * 4); // birth, life, radius, strength
  const slotLive = new Uint8Array(CAP);
  const slotExpiry = new Float64Array(CAP);

  let ownMode = loadModeSetting();
  let mode = ownMode;           // Effective mode, synced from streaks.
  let ownQuality = 1;
  let quality = 1;              // Effective: min(own, streak governor).
  let clockSec = 0;
  let lastNowMs = null;
  let cursor = 0;               // Ring cursor within the effective cap.
  let live = 0;
  let maxExpiry = -Infinity;    // Latest expiry; recomputed on kill so copies stop promptly.
  let minExpiry = Infinity;     // Earliest expiry; update scans only once it passes.
  let dirtyMin = Infinity, dirtyMax = -1;
  let spawned = 0, shed = 0, overwritten = 0, expired = 0, errors = 0;
  let passes = 0, copies = 0;
  let lastRenderResult = 'not-rendered'; // Mobile diagnostics distinguish pass execution from setting/target rejection.
  let batch = null;             // { scene, mesh, attrs, material, time, scratchTex, aspect, strengthScale, backend }
  let copyRig = null;           // { scene, camera, material }
  let scratchRT = null;
  let scratchScale = 0;
  let lastScene = null;
  let lastCamera = null;
  let schedulerRegistered = false, hookRegistered = false, integrationsActive = null;
  let warmedUp = false; // Batch/material built+compiled on an idle pipeline frame, not first impact.

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function finite(v, fallback) { const n = Number(v); return Number.isFinite(n) ? n : fallback; }
  function validMode(m) { return m === 'off' || m === 'reduced' || m === 'full'; }

  function loadModeSetting() {
    let stored = null;
    try {
      const raw = root.localStorage?.getItem(SETTINGS_KEY);
      if (raw) stored = raw[0] === '{' ? JSON.parse(raw)?.mode : raw;
    } catch (_) { stored = null; }
    let m = validMode(stored) ? stored : 'reduced';
    try {
      if (m === 'full' && root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) m = 'reduced';
    } catch (_) { /* Advisory only, as in movement-streak-renderer.js. */ }
    return m;
  }

  function effectiveCap() {
    if (mode === 'off' || quality <= 0) return 0;
    return Math.floor((mode === 'reduced' ? CAP_REDUCED : CAP) * quality);
  }
  function scratchScaleFor() {
    return 0.5; // Half-res in all modes (see header): soft sample, quarter bandwidth.
  }
  function strengthScaleFor() {
    return (mode === 'reduced' ? REDUCED_STRENGTH : 1) * (MAX_OFFSET_UV / 0.016);
  }

  // --- Shared settings / governor sync ------------------------------------
  // One string/number compare per spawn/update/render; no polling loop.
  // This is what makes the streaks select and governor tier drive this
  // module without editing either owner.
  function syncShared() {
    const streaks = root.MovementStreakRenderer;
    const sharedMode = streaks?.getModeSetting?.();
    const nextMode = validMode(sharedMode) ? sharedMode : ownMode;
    const streakQuality = streaks?.getQualityScale?.();
    const nextQuality = clamp(Math.min(ownQuality,
      Number.isFinite(streakQuality) ? streakQuality : 1), 0, 1);
    if (nextMode === mode && nextQuality === quality) return;
    mode = nextMode;
    quality = nextQuality;
    if (mode === 'off') { clearLive(); disposeScratch(); }
    else pruneToCap();
    syncIntegrations();
  }

  function markDirty(slot) {
    if (slot < dirtyMin) dirtyMin = slot;
    if (slot > dirtyMax) dirtyMax = slot;
  }

  function recomputeExpiry() {
    maxExpiry = -Infinity; minExpiry = Infinity;
    for (let slot = 0; slot < CAP; slot++) if (slotLive[slot]) {
      if (slotExpiry[slot] > maxExpiry) maxExpiry = slotExpiry[slot];
      if (slotExpiry[slot] < minExpiry) minExpiry = slotExpiry[slot];
    }
  }

  function killSlot(slot, reason) {
    if (!slotLive[slot]) return;
    slotLive[slot] = 0;
    live--;
    paramsArr[slot * 4 + 3] = 0; // Strength 0: shader collapses the quad.
    markDirty(slot);
    if (reason === 'overwritten') overwritten++;
    else if (reason === 'expired') expired++;
    else shed++;
    recomputeExpiry(); // Bounded 16-slot scan on kill events only, never per frame.
  }

  function clearLive(reason) {
    for (let slot = 0; slot < CAP; slot++) if (slotLive[slot]) killSlot(slot, reason || 'shed');
    live = 0;
    maxExpiry = -Infinity;
    minExpiry = Infinity;
    cursor = 0;
  }

  // Setting/governor changes only: bounded 16-slot scan, never per frame.
  function pruneToCap() {
    const cap = effectiveCap();
    for (let slot = cap; slot < CAP; slot++) if (slotLive[slot]) killSlot(slot, 'shed');
    if (cursor >= Math.max(1, cap)) cursor = 0;
  }

  // --- Materials: TSL + GLSL twins -----------------------------------------
  // Shared math (keep in step):
  //   age01    = clamp((clock - birth) / life, 0, 1)
  //   envelope = smoothstep(0, .18, age01) * (1 - smoothstep(.55, 1, age01))
  //   quad     = centre + normal*lift + (tangent*x + bitangent*y)
  //              * radius * (0.35 + 0.65 * easeOut(age01))   [vertex]
  //   r        = length(local * 2); edge = 1 - smoothstep(.62, 1, r)
  //              [FRAGMENT: edge is 0 at every quad vertex, so it must
  //              never ride a per-vertex alpha varying -- the streaks
  //              alpha-0 lesson. Only local position rides the varying.]
  //   wave     = sin((r * 2.2 - age01 * 2.0) * pi)  [outward ripple]
  //   offset   = screenDir(centre->fragment) * wave * edge * envelope
  //              * strength * strengthScale * 0.016 UV
  //   colour   = scratch(screenUV + offset), alpha = edge*envelope*0.9
  function makeMaterial(THREE, attrs) {
    const options = {
      transparent: true, depthTest: true, depthWrite: false,
      side: THREE.DoubleSide, blending: THREE.NormalBlending,
      fog: false, toneMapped: false,
    };
    if (root.HobunjiRenderer?.nodeMaterials && THREE.MeshBasicNodeMaterial && THREE.TSL?.instancedBufferAttribute) {
      const T = THREE.TSL;
      const { instancedBufferAttribute, uniform, texture, screenUV, positionGeometry,
        vec2, vec3, vec4, float, varying, smoothstep, sin, length, normalize, cross,
        select, modelViewMatrix, cameraProjectionMatrix } = T;
      const time = uniform(0);
      const aspect = uniform(1);
      const strengthScale = uniform(strengthScaleFor());
      // Render-target placeholder so TextureNode picks RT sampling/flip
      // behaviour at build time (outline-composite-material.js precedent).
      const placeholder = new (THREE.RenderTarget || THREE.WebGLRenderTarget)(1, 1, {
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
      });
      const scratchNode = texture(placeholder.texture);
      const scratchTex = {
        get value() { return scratchNode.value === placeholder.texture ? null : scratchNode.value; },
        set value(v) { if (v) scratchNode.value = v; },
      };
      const o = instancedBufferAttribute(attrs.origin);
      const n = instancedBufferAttribute(attrs.normal);
      const t = instancedBufferAttribute(attrs.tangent);
      const p = instancedBufferAttribute(attrs.params); // birth, life, radius, strength
      const age01 = time.sub(p.x).div(p.y.max(0.001)).clamp(0, 1);
      const alive = select(p.w.greaterThan(0), float(1), float(0))
        .mul(select(age01.lessThan(1), float(1), float(0)));
      const ease = float(1).sub(float(1).sub(age01).mul(float(1).sub(age01)));
      const scale = p.z.mul(float(0.35).add(ease.mul(0.65))).mul(alive);
      const bitangent = cross(n, t);
      const centre = o.add(n.mul(p.z.mul(0.06).add(0.02)));
      const worldPos = centre
        .add(t.mul(positionGeometry.x.mul(2).mul(scale)))
        .add(bitangent.mul(positionGeometry.y.mul(2).mul(scale)));
      const clipOf = world => cameraProjectionMatrix.mul(modelViewMatrix.mul(vec4(world, 1)));
      const envelope = smoothstep(0, 0.18, age01)
        .mul(float(1).sub(smoothstep(0.55, 1, age01))).mul(alive);
      const material = new THREE.MeshBasicNodeMaterial(options);
      material.positionNode = worldPos;
      const vLocal = varying(positionGeometry.xy, 'vImpactLocal');
      const vAge = varying(age01, 'vImpactAge');
      const vStrength = varying(p.w.mul(envelope), 'vImpactStrength');
      const vClip = varying(clipOf(worldPos), 'vImpactClip');
      const vCentreClip = varying(clipOf(centre), 'vImpactCentreClip');
      // Fragment stage from here: edge/ripple/displacement per pixel.
      const local2 = vLocal.mul(2);
      const r = length(local2);
      const edge = float(1).sub(smoothstep(0.62, 1, r));
      const wave = sin(r.mul(2.2).sub(vAge.mul(2)).mul(3.14159265)).mul(smoothstep(0, 0.25, r)); // Centre fade: no direction pinch at r=0.
      const ndc = vClip.xy.div(vClip.w.max(0.0001));
      const centreNdc = vCentreClip.xy.div(vCentreClip.w.max(0.0001));
      const delta = ndc.sub(centreNdc).mul(vec2(aspect, 1));
      const dir = normalize(delta.add(vec2(0.00001, 0)));
      const magnitude = wave.mul(edge).mul(vStrength).mul(strengthScale).mul(MAX_OFFSET_UV);
      const offset = vec2(dir.x.div(aspect.max(0.0001)), dir.y).mul(magnitude);
      // screenUV is top-left origin on both WebGPU-renderer backends
      // (sky-dome-node-materials.js); NDC y is up, texture y is down, so
      // the y offset flips sign versus the GLSL twin. Verify on device.
      const sampleUv = screenUV.add(vec2(offset.x, offset.y.negate()))
        .clamp(vec2(0.001), vec2(0.999));
      material.colorNode = scratchNode.sample(sampleUv).rgb;
      // Alpha: per-vertex envelope varying TIMES fragment edge. The edge
      // multiplication sits outside varying() -- see header lesson.
      material.opacityNode = varying(envelope.mul(0.9)).mul(edge);
      material.uniforms = { uClock: time, uScratch: scratchTex, uAspect: aspect, uStrengthScale: strengthScale };
      return { material, time, scratchTex, aspect, strengthScale, backend: 'TSL' };
    }
    const time = { value: 0 };
    const scratchTex = { value: null };
    const aspect = { value: 1 };
    const strengthScale = { value: strengthScaleFor() };
    // Raw ShaderMaterial: sampling mainRT colour and writing it back must
    // be an identity in colour space (no tone mapping / encoding step),
    // exactly like the screenInkCopy material.
    const material = new THREE.ShaderMaterial({
      ...options,
      uniforms: { uClock: time, uScratch: scratchTex, uAspect: aspect, uStrengthScale: strengthScale },
      vertexShader: `
        attribute vec3 impactOrigin;
        attribute vec3 impactNormal;
        attribute vec3 impactTangent;
        attribute vec4 impactParams;
        uniform float uClock;
        varying vec2 vImpactLocal;
        varying float vImpactAge;
        varying float vImpactStrength;
        varying float vImpactEnvelope;
        varying vec4 vImpactClip;
        varying vec4 vImpactCentreClip;
        void main() {
          float age01 = clamp((uClock - impactParams.x) / max(impactParams.y, 0.001), 0.0, 1.0);
          float alive = (impactParams.w > 0.0 && age01 < 1.0) ? 1.0 : 0.0;
          float ease = 1.0 - (1.0 - age01) * (1.0 - age01);
          float scale = impactParams.z * (0.35 + 0.65 * ease) * alive;
          vec3 bitangent = cross(impactNormal, impactTangent);
          vec3 centre = impactOrigin + impactNormal * (impactParams.z * 0.06 + 0.02);
          vec3 worldPos = centre
            + impactTangent * (position.x * 2.0 * scale)
            + bitangent * (position.y * 2.0 * scale);
          float envelope = smoothstep(0.0, 0.18, age01)
            * (1.0 - smoothstep(0.55, 1.0, age01)) * alive;
          vImpactLocal = position.xy;
          vImpactAge = age01;
          vImpactStrength = impactParams.w * envelope;
          vImpactEnvelope = envelope;
          vImpactClip = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
          vImpactCentreClip = projectionMatrix * modelViewMatrix * vec4(centre, 1.0);
          gl_Position = vImpactClip;
        }`,
      fragmentShader: `
        uniform sampler2D uScratch;
        uniform float uAspect;
        uniform float uStrengthScale;
        varying vec2 vImpactLocal;
        varying float vImpactAge;
        varying float vImpactStrength;
        varying float vImpactEnvelope;
        varying vec4 vImpactClip;
        varying vec4 vImpactCentreClip;
        void main() {
          // Edge fade per fragment from the interpolated local position:
          // it is 0 at all four vertices, so a vertex alpha would make
          // every quad invisible (movement-streak alpha-0 lesson).
          vec2 local2 = vImpactLocal * 2.0;
          float r = length(local2);
          float edge = 1.0 - smoothstep(0.62, 1.0, r);
          if (edge <= 0.0 || vImpactStrength <= 0.0) discard;
          float wave = sin((r * 2.2 - vImpactAge * 2.0) * 3.14159265) * smoothstep(0.0, 0.25, r); // Centre fade: no pinch at r=0.
          vec2 ndc = vImpactClip.xy / max(vImpactClip.w, 0.0001);
          vec2 centreNdc = vImpactCentreClip.xy / max(vImpactCentreClip.w, 0.0001);
          vec2 dir = normalize((ndc - centreNdc) * vec2(uAspect, 1.0) + vec2(0.00001, 0.0));
          float magnitude = wave * edge * vImpactStrength * uStrengthScale * ${MAX_OFFSET_UV};
          vec2 offset = vec2(dir.x / max(uAspect, 0.0001), dir.y) * magnitude;
          vec2 screenUv = ndc * 0.5 + 0.5;
          vec2 sampleUv = clamp(screenUv + offset, vec2(0.001), vec2(0.999));
          vec3 colour = texture2D(uScratch, sampleUv).rgb;
          gl_FragColor = vec4(colour, edge * 0.9 * vImpactEnvelope);
        }`,
    });
    material.customProgramCacheKey = () => 'hobunji-impact-refraction-v1';
    return { material, time, scratchTex, aspect, strengthScale, backend: 'GLSL' };
  }

  function ensureBatch() {
    if (batch) return batch;
    const THREE = root.THREE;
    if (!THREE?.InstancedBufferGeometry || !THREE?.Mesh || !THREE?.Scene) return null;
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(
      new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    const wrap = (array, size) => {
      const attr = new THREE.InstancedBufferAttribute(array, size);
      if (THREE.DynamicDrawUsage !== undefined) attr.setUsage?.(THREE.DynamicDrawUsage);
      return attr;
    };
    const attrs = {
      origin: wrap(originArr, 3), normal: wrap(normalArr, 3),
      tangent: wrap(tangentArr, 3), params: wrap(paramsArr, 4),
    };
    geometry.setAttribute('impactOrigin', attrs.origin);
    geometry.setAttribute('impactNormal', attrs.normal);
    geometry.setAttribute('impactTangent', attrs.tangent);
    geometry.setAttribute('impactParams', attrs.params);
    geometry.instanceCount = 0;
    if (THREE.Sphere && THREE.Vector3) geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
    const made = makeMaterial(THREE, attrs);
    const mesh = new THREE.Mesh(geometry, made.material);
    mesh.name = 'impact-refraction';
    mesh.frustumCulled = false; // Instances span the scene; cap is 16 quads.
    mesh.raycast = () => {};
    mesh.userData.noOutline = true;
    mesh.userData.hobunjiRenderProxy = true;
    mesh.userData.impactRefraction = true;
    const scene = new THREE.Scene(); // Private: only renderPass draws it.
    scene.name = 'impact_refraction';
    scene.add(mesh);
    batch = { scene, mesh, attrs, ...made };
    dirtyMin = 0; dirtyMax = CAP - 1; // First draw uploads the whole pool once.
    return batch;
  }

  function ensureCopyRig() {
    if (copyRig) return copyRig;
    const THREE = root.THREE;
    if (!THREE?.Scene || !THREE?.Mesh || !THREE?.OrthographicCamera || !THREE?.PlaneGeometry) return null;
    // Reuse the pipeline's fullscreen copy material (GLSL/TSL by backend)
    // rather than forking its texture-orientation handling.
    let material = root.OutlineCompositeMaterial?.createCopy?.(THREE) || null;
    if (!material) {
      if (root.HobunjiRenderer?.nodeMaterials) return null; // Fail closed: no GLSL on WebGPU.
      material = new THREE.ShaderMaterial({
        uniforms: { tSource: { value: null } },
        vertexShader: 'varying vec2 vUv; void main(){vUv=uv; gl_Position=vec4(position.xy,0.0,1.0);}',
        fragmentShader: 'uniform sampler2D tSource; varying vec2 vUv; void main(){gl_FragColor=texture2D(tSource,vUv);}',
        depthTest: false, depthWrite: false, toneMapped: false,
      });
    }
    const scene = new THREE.Scene();
    scene.name = 'impact_refraction_copy';
    scene.userData.hobunjiOutlineSequenceNeutral = true;
    scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material));
    copyRig = { scene, camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), material };
    return copyRig;
  }

  function ensureScratch(THREE, width, height) {
    const scale = scratchScaleFor();
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    if (!scratchRT) {
      const RT = THREE.WebGLRenderTarget || THREE.RenderTarget;
      if (!RT) return null;
      scratchRT = new RT(w, h, {
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false,
      });
      scratchScale = scale;
    } else if (scratchRT.width !== w || scratchRT.height !== h) {
      scratchRT.setSize(w, h);
      scratchScale = scale;
    }
    return scratchRT;
  }

  function disposeScratch() {
    scratchRT?.dispose?.();
    scratchRT = null;
    scratchScale = 0;
    if (batch) batch.scratchTex.value = null;
    if (copyRig) copyRig.material.uniforms.tSource.value = null;
  }

  function flushDirty() {
    if (!batch || dirtyMax < dirtyMin) return;
    for (const attr of [batch.attrs.origin, batch.attrs.normal, batch.attrs.tangent, batch.attrs.params]) {
      const size = attr.itemSize || 4;
      const offset = dirtyMin * size;
      const count = (dirtyMax - dirtyMin + 1) * size;
      if (typeof attr.addUpdateRange === 'function') attr.addUpdateRange(offset, count);
      else if (attr.updateRange) { attr.updateRange.offset = offset; attr.updateRange.count = count; }
      attr.needsUpdate = true;
    }
    dirtyMin = Infinity; dirtyMax = -1;
  }

  // --- Integration with the frame owners -----------------------------------
  function isActive() { return mode !== 'off' && live > 0; }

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
            phase: 'pre-render',
            owner: 'ImpactRefraction',
            description: 'Impact air-refraction clock; GPU animates the pooled quads.',
            enabled: false,
          });
        schedulerRegistered = true; newlyRegistered = true;
      } catch (_) { errors++; }
    }
    if (!hookRegistered && root.RenderHooks?.register) {
      try {
        root.RenderHooks.register({
          id: HOOK_ID, owner: 'ImpactRefraction', order: 860, scope: 'frame',
          appliesTo: ctx => !!ctx?.camera && (!ctx.frame || ctx.scene === ctx.frame.scene),
          before: ctx => {
            // Clock + camera/scene capture only. The draw itself must
            // wait for mainRT colour, so it lives in renderPass(), called
            // by the pipeline pre-composite -- a frame hook runs before
            // the main pass and cannot do it.
            lastCamera = ctx.camera;
            if (ctx.scene && lastScene && ctx.scene !== lastScene) clearLive();
            if (ctx.scene) lastScene = ctx.scene;
            update(root.performance?.now?.() ?? Date.now());
          },
        });
        hookRegistered = true; newlyRegistered = true;
      } catch (_) { errors++; }
    }
    if (newlyRegistered) integrationsActive = null;
    syncIntegrations();
    return hookRegistered;
  }

  // --- Public API -----------------------------------------------------------
  function readVec(v, fallback) {
    if (Array.isArray(v)) return [finite(v[0], fallback[0]), finite(v[1], fallback[1]), finite(v[2], fallback[2])];
    if (v && typeof v === 'object') return [finite(v.x, fallback[0]), finite(v.y, fallback[1]), finite(v.z, fallback[2])];
    return fallback;
  }

  function spawn(options) {
    const opts = options || {};
    ensureIntegrations();
    syncShared();
    const cap = effectiveCap();
    const scene = opts.scene || root.WorldRenderPipeline?.getActiveScene?.(); // Attribute the birth to the current visible world, including the first impact after an area change.
    if (scene && lastScene && scene !== lastScene) clearLive('shed');
    if (scene) lastScene = scene;
    const pos = readVec(opts.position || opts.pos || opts, [NaN, NaN, NaN]);
    if (cap <= 0 || !(finite(opts.strength, 0.6) > 0) || !Number.isFinite(pos[0]) || !Number.isFinite(pos[1]) || !Number.isFinite(pos[2])) {
      shed++;
      return -1;
    }
    // Normal/tangent frame, spawn-time only. Degenerate input falls back
    // to a ground-impact frame instead of poisoning the instanced draw.
    let [nx, ny, nz] = readVec(opts.normal, [0, 1, 0]);
    let nLen = Math.hypot(nx, ny, nz);
    if (!(nLen > 1e-6)) { nx = 0; ny = 1; nz = 0; nLen = 1; }
    nx /= nLen; ny /= nLen; nz /= nLen;
    let [tx, ty, tz] = readVec(opts.tangent, [NaN, NaN, NaN]);
    const dotNT = tx * nx + ty * ny + tz * nz; // Orthogonalize.
    tx -= dotNT * nx; ty -= dotNT * ny; tz -= dotNT * nz;
    let tLen = Math.hypot(tx, ty, tz);
    if (!(tLen > 1e-6)) {
      // Any perpendicular: cross with the least-aligned world axis.
      const ax = Math.abs(ny) < 0.9 ? 0 : 1, ay = Math.abs(ny) < 0.9 ? 1 : 0;
      tx = ny * 0 - nz * ay; ty = nz * ax - nx * 0; tz = nx * ay - ny * ax;
      tLen = Math.hypot(tx, ty, tz) || 1;
    }
    tx /= tLen; ty /= tLen; tz /= tLen;

    if (!live) lastNowMs = root.performance?.now?.() ?? Date.now(); // Idle time must not immediately consume the new ripple's visible lifetime.
    const slot = cursor;
    cursor = (cursor + 1) % cap; // Ring overwrite, oldest first in practice.
    if (slotLive[slot]) killSlot(slot, 'overwritten');
    const life = clamp(finite(opts.life, 0.38), 0.18, 0.6) * (mode === 'reduced' ? 0.85 : 1);
    const o3 = slot * 3, o4 = slot * 4;
    originArr[o3] = pos[0]; originArr[o3 + 1] = pos[1]; originArr[o3 + 2] = pos[2];
    normalArr[o3] = nx; normalArr[o3 + 1] = ny; normalArr[o3 + 2] = nz;
    tangentArr[o3] = tx; tangentArr[o3 + 1] = ty; tangentArr[o3 + 2] = tz;
    paramsArr[o4] = clockSec;
    paramsArr[o4 + 1] = life;
    paramsArr[o4 + 2] = clamp(finite(opts.radius, 0.7), 0.15, 2.5);
    paramsArr[o4 + 3] = clamp(finite(opts.strength, 0.6), 0, 1);
    slotLive[slot] = 1;
    slotExpiry[slot] = clockSec + life;
    if (slotExpiry[slot] > maxExpiry) maxExpiry = slotExpiry[slot];
    if (slotExpiry[slot] < minExpiry) minExpiry = slotExpiry[slot];
    live++;
    spawned++;
    markDirty(slot);
    syncIntegrations();
    return slot;
  }

  function update(nowMs) {
    const now = finite(nowMs, root.performance?.now?.() ?? Date.now());
    if (lastNowMs === null) lastNowMs = now;
    // Clamp hitch/tab-switch gaps: the ripple freezes briefly instead of
    // jumping (flash-safe) or expiring unseen.
    clockSec += clamp((now - lastNowMs) / 1000, 0, 0.1);
    lastNowMs = now;
    ensureIntegrations();
    syncShared();
    if (live > 0 && clockSec >= minExpiry) {
      for (let slot = 0; slot < CAP; slot++) {
        if (slotLive[slot] && clockSec >= slotExpiry[slot]) killSlot(slot, 'expired');
      }
      if (live === 0) disposeScratch(); // Free the copy target between impacts; half-res realloc is cheap.
    }
    if (batch) batch.time.value = clockSec;
    syncIntegrations();
    return live;
  }

  // Pre-composite pass. Coordinator calls this from
  // WorldRenderPipeline.renderOutlinedPasses after mist/Kanthic and
  // before seamId/composite, passing _mainRT. Returns false (no draws,
  // no state touched) when nothing is live, the setting is Off, or
  // there is no mainRT to sample (outlines-off direct-to-canvas frames).
  function renderPass(renderer, camera, mainRT, scene, nowMs) {
    if (renderer && typeof renderer === 'object' && !renderer.render) {
      const arg = renderer;
      renderer = arg.renderer; camera = arg.camera;
      mainRT = arg.mainRT || arg.target; scene = arg.scene;
      nowMs = arg.nowMs ?? arg.now;
    }
    if (nowMs !== undefined) update(nowMs);
    else { ensureIntegrations(); syncShared(); }
    if (!renderer?.render || !renderer?.setRenderTarget
        || !camera || !mainRT?.texture || !(mainRT.width > 0) || !(mainRT.height > 0)) {
      lastRenderResult = 'missing render target or camera';
      return false;
    }
    if (!isActive()) {
      // Idle warmup once: build/compile the batch on a quiet frame so the
      // first impact does not pay allocation + shader compile mid-combat.
      // Scratch stays unallocated until an impact actually lives.
      if (!warmedUp && mode !== 'off') {
        warmedUp = true;
        try {
          const b = ensureBatch();
          ensureCopyRig();
          if (b) renderer.compile?.(b.scene, camera);
        } catch (_) { errors++; }
      }
      return false;
    }
    if (scene && lastScene && scene !== lastScene) { clearLive(); syncIntegrations(); return false; }
    if (scene) lastScene = scene;
    lastCamera = camera;
    const THREE = root.THREE;
    let b, rig, scratch;
    try { // Cosmetic pass must fail closed: setup throws never break composite.
      b = ensureBatch();
      rig = ensureCopyRig();
      scratch = THREE && ensureScratch(THREE, mainRT.width, mainRT.height);
      if (!b || !rig || !scratch) { errors++; return false; }
      flushDirty();
    } catch (_) { errors++; return false; }
    b.time.value = clockSec;
    b.aspect.value = mainRT.width / mainRT.height;
    b.strengthScale.value = strengthScaleFor();
    b.mesh.geometry.instanceCount = effectiveCap();
    b.mesh.visible = true;

    const oldTarget = renderer.getRenderTarget?.() ?? null;
    const oldAutoClear = renderer.autoClear;
    const oldColor = renderer.autoClearColor;
    const oldDepth = renderer.autoClearDepth;
    const oldStencil = renderer.autoClearStencil;
    const oldMask = camera.layers?.mask;
    try {
      // Preserve mainRT colour/depth/stencil exactly (screenInkCopy rule).
      renderer.autoClear = renderer.autoClearColor = false;
      renderer.autoClearDepth = renderer.autoClearStencil = false;
      // 1. Scratch copy of mainRT colour (half-res in all modes).
      rig.material.uniforms.tSource.value = mainRT.texture;
      renderer.setRenderTarget(scratch);
      renderer.render(rig.scene, rig.camera);
      copies++;
      // 2. Refraction quads into mainRT, depth-tested against scene depth.
      b.scratchTex.value = scratch.texture;
      renderer.setRenderTarget(mainRT);
      if (camera.layers) camera.layers.mask = 1; // Private scene, WORLD bit.
      renderer.render(b.scene, camera);
      passes++;
      lastRenderResult = 'drawn';
      return true;
    } catch (_) {
      errors++;
      return false;
    } finally {
      if (camera.layers && oldMask !== undefined) camera.layers.mask = oldMask;
      renderer.setRenderTarget(oldTarget);
      renderer.autoClear = oldAutoClear;
      renderer.autoClearColor = oldColor;
      renderer.autoClearDepth = oldDepth;
      renderer.autoClearStencil = oldStencil;
      b.mesh.visible = false;
    }
  }

  function setModeSetting(next) {
    if (!validMode(next)) return mode;
    ownMode = next;
    // Shared select: the streaks owner persists and, on Off, releases
    // condition presentation. Delegating keeps one authority.
    if (root.MovementStreakRenderer?.setModeSetting) {
      root.MovementStreakRenderer.setModeSetting(next);
    } else {
      try { root.localStorage?.setItem(SETTINGS_KEY, next); } catch (_) { /* Private mode. */ }
    }
    lastNowMs = null; // No clock jump on re-enable.
    syncShared();
    if (mode === 'off') { clearLive(); disposeScratch(); }
    else pruneToCap();
    ensureIntegrations();
    syncIntegrations();
    return mode;
  }

  function setQualityScale(scale) {
    const value = Number(scale);
    if (!Number.isFinite(value)) return ownQuality;
    ownQuality = clamp(value, 0, 1);
    syncShared();
    pruneToCap(); // Shed immediately, oldest slots beyond the new cap.
    syncIntegrations();
    return ownQuality;
  }

  function clear() {
    clearLive();
    syncIntegrations();
  }

  function dispose() {
    clearLive();
    disposeScratch();
    if (batch) {
      batch.mesh.geometry.dispose?.();
      batch.mesh.material.dispose?.();
      batch = null;
    }
    if (copyRig) {
      copyRig.scene.children[0]?.geometry?.dispose?.();
      copyRig.material.dispose?.();
      copyRig = null;
    }
    lastScene = null;
    syncIntegrations();
  }

  function debugStats() {
    return {
      caps: { total: CAP, reduced: CAP_REDUCED, effective: effectiveCap() },
      active: { impacts: live, batch: !!batch, scratch: !!scratchRT, scratchScale },
      spawned, shed, overwritten, expired, errors, passes, copies, lastRenderResult,
      modeSetting: mode, qualityScale: quality, ownQualityScale: ownQuality,
      clockSec, backend: batch?.backend || null,
      schedulerRegistered, renderHookRegistered: hookRegistered,
      integrationsActive: !!integrationsActive,
    };
  }

  root.ImpactRefraction = Object.freeze({
    spawn, renderPass, update,
    registerRenderHook: ensureIntegrations,
    setModeSetting, getModeSetting: () => { syncShared(); return mode; },
    setQualityScale, getQualityScale: () => ownQuality,
    getEffectiveQualityScale: () => { syncShared(); return quality; },
    clear, dispose, debugStats, debugSnapshot: debugStats,
    CAPS: Object.freeze({ total: CAP, reduced: CAP_REDUCED }),
  });
  ensureIntegrations();
})();
