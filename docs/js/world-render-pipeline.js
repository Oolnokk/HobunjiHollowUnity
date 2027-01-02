// World render pipeline (window.WorldRenderPipeline), extracted from game.js.
//
// This file owns WHAT IS DRAWN EACH FRAME AND IN WHICH ORDER for the gameplay
// renderer: the main colour pass, the outline passes and their materials, the
// offscreen targets, the composite, the reticle target highlight, and the list
// of render-scoped culls/batches that hide or merge objects for the duration of
// one frame. Read docs/architecture/visual-render-pipeline.md before changing
// pass order, layers or materials here.
//
// ── ONE FRAME, IN ORDER (renderFrame(now), called once per gameLoop frame) ──
//   1. Render scopes suspend, in SCOPES order (farm tile batches, zone prop
//      batches, NPC view cull, grass chunks, instanced-mesh cull, wilderness
//      distance cull). Each returns its own restore function.
//   2. RenderHooks.beginWorldFrame(): presentation hooks with scope 'frame'
//      (player body composer, crop billboards, NPC dance sway, ...) apply once
//      on the first render call below and are undone in step 9.
//   3. ActorRenderOcclusion.beginFrame(): covered/offscreen actors suppressed.
//   With outlines ON (default):
//   4. main     — activeScene -> mainRT (colour + depth/stencil). Held items,
//                 hands and feet are drawn by held-object-render-order.js's
//                 wrapper INSIDE this call (its "held replays").
//   5. pngDepth — PNG avatars' depth-only replay (layer PNG_OCCLUDER) so
//                 outlines behind sprites are hidden; then actor occlusion
//                 probes read that depth (no draw).
//   6. shell    — layer SHELL_OUTLINE with the inverted-hull material
//                 (held-object-render-order.js adds x-ray shells here).
//   7. target   — layer TARGET_HIGHLIGHT, farm scene, only with a reticle target.
//   8. screenInkBeforeAtmosphere + screenInkCopy (screen mode, active atmosphere),
//                 then mist and Kanthic darkness/glyphs over the existing ink.
//   9. seamId   — layer MATERIAL_SEAM_ID into edgeIdRT; off by default.
//  10. composite — mainRT -> canvas (OutlineCompositeMaterial + painterly).
//  11. Perception Mode overlay.
//   With outlines OFF: main pass straight to the canvas, probes, target pass,
//   Perception Mode.
//  12. worldText — final popup/dialogue and actor-masked active puzzle notes.
//  13. finally: ActorRenderOcclusion.endFrame(), RenderHooks.endWorldFrame(),
//      scopes restore in reverse order — nothing render-only leaks into
//      gameplay, raycasts or the next frame.
//
// ── WHERE TO MAKE A VISUAL CHANGE ──
//   * Outline thickness/colours: docs/config/outline-rendering.json (applied
//     by applyOutlineRenderingConfig below, no shader recompile).
//   * Whether a mesh gets a shell outline: markShellOutline(obj) /
//     userData.noOutline. PNG planes never do (their art carries its ink).
//   * Render-time pose/transform tweaks: register a RenderHooks hook
//     (js/render-hooks.js), never wrap renderer.render.
//   * Hide/merge objects for drawing only: registerRenderScope() below.
//   * Layer numbers: js/render-layers.js (window.HobunjiRenderLayers).
//
// ── DEBUGGING ──
//   WorldRenderPipeline.snapshot()       cheap counters for the last frame.
//   WorldRenderPipeline.captureFrame()   records every native render call of
//                                        the next frame (pass, layers by name,
//                                        override material, target, draws,
//                                        triangles, ms); read lastCapture().
//   WorldRenderPipeline.setScopeEnabled(id, false) A/B one render scope.
(() => {
  'use strict';

  if (window.WorldRenderPipeline) return;

  const LAYERS = window.HobunjiRenderLayers || {};
  const SHELL_LAYER = LAYERS.SHELL_OUTLINE ?? 1;
  const TARGET_LAYER = LAYERS.TARGET_HIGHLIGHT ?? 2;
  const PNG_OCCLUDER_LAYER = LAYERS.PNG_OCCLUDER ?? 4; // Only for AuxPassRootPrune's pass mask; png-plane-outline-occluder.js owns the pass.
  const SEAM_ID_LAYER = LAYERS.MATERIAL_SEAM_ID ?? 3;

  let deps = null; // Set by init(); tagging helpers below work before it.
  let THREE = window.THREE;

  // ── Outline rendering tuning (config/outline-rendering.json) ──────
  // Every numeric/color knob across the three outline sources below
  // (shell, colored target highlight, furniture material-seam) is
  // overwritten in place onto the already-created materials/uniforms once
  // the config loads — rendering never blocks on the fetch.
  const OUTLINE_RENDERING_DEFAULTS = Object.freeze({
    shell: Object.freeze({ thicknessNdc: 0.006 }),
    targetHighlight: Object.freeze({ thicknessNdc: 0.009, allyColor: '#14f22e', hostileColor: '#f21f14' }),
    materialSeam: Object.freeze({ hueStep: 0.6180339887, saturation: 0.85, lightness: 0.55, colorDistanceThreshold: 0.1, occlusionToleranceDepth: 0.05 }),
  });
  let outlineRenderingConfig = {
    shell: { ...OUTLINE_RENDERING_DEFAULTS.shell },
    targetHighlight: { ...OUTLINE_RENDERING_DEFAULTS.targetHighlight },
    materialSeam: { ...OUTLINE_RENDERING_DEFAULTS.materialSeam },
  };

  // Created by init(). Names kept from game.js so its old comments still match.
  let shellOutlineMat = null;
  const DEFAULT_GENERATED_OUTLINE_MODE = 'screen'; // User-selected shipped default and settings reset authority.
  let generatedOutlineMode = DEFAULT_GENERATED_OUTLINE_MODE; // Experimental generated-outline selector; master Outlines still controls the composite.
  let depthOutlineDistanceTaper = false; // Persisted experimental screen-ink width.
  let depthOutlineWobble = false; // Persisted experimental world-anchored ink variation.
  let outlineClipToWorld = null; // Lazily allocated matrix; reused on enabled frames.
  let shellMaskMaterial = null; // Unexpanded, front-facing geometry for the selective screen-space mode.
  let shellMaskRT = null; // Allocated only in screen-space mode, reused between frames.
  let targetOutlineGreenMat = null;
  let targetOutlineRedMat = null;
  let _furnitureIdMat = null;
  let _mainRT = null;
  let _edgeIdRT = null;
  let _postScene = null;
  let _postCamera = null;
  let _postMat = null;
  let atmosphereInkRT = null; // Lazy color-only scratch, never aliases sampled scene depth.
  let atmosphereInkScene = null; // Isolated fullscreen precomposite.
  let atmosphereCopyScene = null; // Copies ink back preserving mainRT depth/stencil.
  let atmosphereCopyMat = null; // Reused fullscreen copy sampler.

  function applyOutlineRenderingConfig(raw) {
    const finiteOr = (v, fb) => Number.isFinite(Number(v)) ? Number(v) : fb;
    const hexOr = (v, fb) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.trim())) ? v.trim() : fb;
    const shell = raw?.shell || {};
    const target = raw?.targetHighlight || {};
    const seam = raw?.materialSeam || {};
    outlineRenderingConfig = {
      shell: { thicknessNdc: finiteOr(shell.thicknessNdc, OUTLINE_RENDERING_DEFAULTS.shell.thicknessNdc) },
      targetHighlight: {
        thicknessNdc: finiteOr(target.thicknessNdc, OUTLINE_RENDERING_DEFAULTS.targetHighlight.thicknessNdc),
        allyColor: hexOr(target.allyColor, OUTLINE_RENDERING_DEFAULTS.targetHighlight.allyColor),
        hostileColor: hexOr(target.hostileColor, OUTLINE_RENDERING_DEFAULTS.targetHighlight.hostileColor),
      },
      materialSeam: {
        hueStep: finiteOr(seam.hueStep, OUTLINE_RENDERING_DEFAULTS.materialSeam.hueStep),
        saturation: finiteOr(seam.saturation, OUTLINE_RENDERING_DEFAULTS.materialSeam.saturation),
        lightness: finiteOr(seam.lightness, OUTLINE_RENDERING_DEFAULTS.materialSeam.lightness),
        colorDistanceThreshold: finiteOr(seam.colorDistanceThreshold, OUTLINE_RENDERING_DEFAULTS.materialSeam.colorDistanceThreshold),
        occlusionToleranceDepth: finiteOr(seam.occlusionToleranceDepth, OUTLINE_RENDERING_DEFAULTS.materialSeam.occlusionToleranceDepth),
      },
    };
    if (!shellOutlineMat) return; // Materials not built yet; init() applies the stored config.
    // Shader source never needs recompiling: the literals are uniforms.
    shellOutlineMat.uniforms.uThickness.value = outlineRenderingConfig.shell.thicknessNdc;
    targetOutlineGreenMat.uniforms.uThickness.value = outlineRenderingConfig.targetHighlight.thicknessNdc;
    targetOutlineRedMat.uniforms.uThickness.value = outlineRenderingConfig.targetHighlight.thicknessNdc;
    try { targetOutlineGreenMat.uniforms.uColor.value.set(outlineRenderingConfig.targetHighlight.allyColor); } catch {}
    try { targetOutlineRedMat.uniforms.uColor.value.set(outlineRenderingConfig.targetHighlight.hostileColor); } catch {}
    _postMat.uniforms.uSeamColorDistThresh.value = outlineRenderingConfig.materialSeam.colorDistanceThreshold;
    _postMat.uniforms.uSeamOcclusionTolerance.value = outlineRenderingConfig.materialSeam.occlusionToleranceDepth;
  }
  function loadOutlineRenderingConfig() {
    if (typeof fetch !== 'function') return;
    fetch('config/outline-rendering.json')
      .then(r => r.ok ? r.json() : null)
      .then(cfg => { if (cfg) applyOutlineRenderingConfig(cfg); })
      .catch(() => {});
  }

  // The black inverted-hull shell outline material. A standalone factory so
  // editors (tools/enemy-loadout-editor) can build the exact live material
  // without initialising the pipeline.
  function createShellOutlineMaterial(THREE) {
    if (window.OutlineNodeMaterials?.enabled(THREE)) return window.OutlineNodeMaterials.shell(THREE); // WebGPURenderer: TSL twin.
    // ── Inverted shell outline ────────────────────────────────────
    // Second render pass: back faces only, vertices extruded along
    // normals → solid black border on every mesh edge. No render
    // targets or screen-space sampling required.
    return new THREE.ShaderMaterial({
      side: THREE.BackSide,
      skinning: true, // Three r128 compiles the skinning branch only for SkinnedMesh draws.
      userData: { hobunjiGeneratedShellOutline: true }, // Owner-local portrait stencil also protects legacy shell ink.
      // fog:true + the merged UniformsLib.fog entries below are the
      // standard (only) way three.js feeds a raw ShaderMaterial the
      // active scene's actual fog uniforms — refreshed automatically from
      // whichever scene is being rendered (farm's light 0.018 fog, a
      // wilderness zone's own, or the Cloud Forest's dense white one).
      // The shader below does the actual color-mix by hand rather than
      // relying on the built-in fog_vertex/fog_fragment #include chunks,
      // since those assume a varying named exactly `mvPosition`, which
      // this shader computes as `viewPos` instead.
      fog: true,
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        { uThickness: { value: 0.006 } },  // NDC units → constant screen-pixel width
      ]),
      vertexShader: `
        // NOTE: do not redeclare "attribute mat4 instanceMatrix" here — for a
        // regular (non-Raw) ShaderMaterial, three.js's WebGLProgram already
        // injects that exact declaration into the vertex shader prefix
        // whenever USE_INSTANCING is defined. Redeclaring it is a duplicate
        // attribute and fails to compile/link, which silently dropped the
        // outline for every InstancedMesh (wall bricks) using this material.
        uniform float uThickness;
        varying float vFogDepth;
        #include <skinning_pars_vertex>
        void main() {
          vec3 objectNormal = normal;
          vec3 transformed = position;
          #include <skinbase_vertex>
          #include <skinnormal_vertex>
          #include <skinning_vertex>
          #ifdef USE_INSTANCING
            mat4 mvMatrix = modelViewMatrix * instanceMatrix;
            // Wall-brick instances are only ever rotated/shifted per
            // instance, never non-uniformly scaled (see WallBuilder's
            // brickJitter), so the linear part of mvMatrix itself still
            // transforms a normal correctly here.
            vec3 viewNormal = normalize(mat3(mvMatrix) * objectNormal);
          #else
            mat4 mvMatrix = modelViewMatrix;
            // normalMatrix (three.js's own inverse-transpose of
            // modelViewMatrix's linear part, supplied automatically) is
            // required here rather than mat3(mvMatrix) directly —
            // furniture placed in a building interior can carry a
            // non-uniform per-instance scale (see loadBuildingScene's
            // postSX/postSY/postSZ), and naively transforming a normal
            // through a non-uniformly-scaled matrix stops being
            // perpendicular to the actual scaled surface — confirmed live
            // as a rescaled interior bench's shell outline bleeding onto
            // the player sprite regardless of actual depth (not a
            // depth-test bug at all: the shell geometry itself was wrong).
            vec3 viewNormal = normalize(normalMatrix * objectNormal);
          #endif
          vec4 viewPos = mvMatrix * vec4(transformed, 1.0);
          vec4 clip  = projectionMatrix * viewPos;
          vec4 clipN = projectionMatrix * (viewPos + vec4(viewNormal, 0.0));

          vec2 dir = clipN.xy / clipN.w - clip.xy / clip.w;
          float len = length(dir);
          dir = (len > 1e-5) ? dir / len : vec2(0.0, 0.0);
          clip.xy    += dir * uThickness * clip.w;
          gl_Position = clip;
          // Same depth convention THREE's own fog_vertex chunk uses (the
          // view-space position's negated Z), computed here by hand since
          // this shader's view-space variable is named viewPos, not the
          // mvPosition that chunk expects.
          vFogDepth = -viewPos.z;
        }
      `,
      fragmentShader: `
        uniform vec3 fogColor;
        #ifdef FOG_EXP2
          uniform float fogDensity;
        #else
          uniform float fogNear;
          uniform float fogFar;
        #endif
        varying float vFogDepth;
        void main() {
          vec3 outlineColor = vec3(0.0);
          #ifdef USE_FOG
            #ifdef FOG_EXP2
              float fogFactor = 1.0 - exp(- fogDensity * fogDensity * vFogDepth * vFogDepth);
            #else
              float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
            #endif
            outlineColor = mix(outlineColor, fogColor, fogFactor);
          #endif
          gl_FragColor = vec4(outlineColor, 1.0);
        }
      `,
      // depthWrite off: shell only reads the scene depth, never corrupts it.
      // LessDepth: coplanar back faces (adjacent tiles share the same Z plane)
      // would pass LEQUAL and splat black everywhere — LESS rejects equal depth.
      depthWrite: false,
      depthFunc:  THREE.LessDepth,
    });
  }

  // Per-object outline strength, 0..1 (js/zone-tree-fade.js ramps Cloud Forest
  // trees); everything else is 1.
  const outlineInkOf = object => object?.userData?.hobunjiOutlineInk ?? 1;

  // Screen mode: the mask's depth picks the outlined pixels, its red channel
  // carries each object's ink strength to the composite.
  function createShellMaskMaterial(THREE) {
    if (window.OutlineNodeMaterials?.enabled(THREE)) return window.OutlineNodeMaterials.mask(THREE);
    const material = new THREE.ShaderMaterial({
      side: THREE.FrontSide, skinning: true, morphTargets: true,
      uniforms: { uInk: { value: 1 } },
      vertexShader: `
        #include <common>
        #include <morphtarget_pars_vertex>
        #include <skinning_pars_vertex>
        #include <logdepthbuf_pars_vertex>
        void main() {
          #include <skinbase_vertex>
          #include <begin_vertex>
          #include <morphtarget_vertex>
          #include <skinning_vertex>
          #include <project_vertex>
          #include <logdepthbuf_vertex>
        }
      `,
      fragmentShader: `
        uniform float uInk;
        #include <logdepthbuf_pars_fragment>
        void main() {
          #include <logdepthbuf_fragment>
          gl_FragColor = vec4(uInk, uInk, uInk, 1.0);
        }
      `,
    });
    material.onBeforeRender = (renderer, scene, camera, geometry, object) => {
      const ink = outlineInkOf(object);
      if (material.uniforms.uInk.value === ink) return;
      material.uniforms.uInk.value = ink;
      material.uniformsNeedUpdate = true;
    };
    return material;
  }

  // Shell mode: a partial ink strength thins the hull instead. The object's own
  // hook runs first and may have set uThickness (hand/feet parity adapters), so
  // scale that value and undo only our own write on the next draw.
  function installShellInk(material) {
    if (!material.uniforms?.uThickness || material.isNodeMaterial) return; // The TSL twin scales in its own graph.
    let scaled = null, unscaled = 0;
    material.onBeforeRender = (renderer, scene, camera, geometry, object) => {
      const uniform = material.uniforms.uThickness;
      if (scaled !== null && uniform.value === scaled) { uniform.value = unscaled; material.uniformsNeedUpdate = true; }
      scaled = null;
      const ink = outlineInkOf(object);
      if (ink >= 1) return;
      unscaled = uniform.value;
      uniform.value = scaled = unscaled * ink;
      material.uniformsNeedUpdate = true;
    };
  }

  function createOutlineMaterials() {
    shellOutlineMat = createShellOutlineMaterial(THREE);
    installShellInk(shellOutlineMat);
    shellMaskMaterial = createShellMaskMaterial(THREE);
    shellMaskMaterial.userData ||= {};
    shellMaskMaterial.userData.hobunjiScreenOutlineMask = true; // Existing matrix-reuse owner identifies this secondary pass.

    // Shared vertex shader used for coloured target outlines (supports instancing)
    const _targetOutlineVert = `
      // See shellOutlineMat above — three.js's own vertex-shader prefix
      // already declares "attribute mat4 instanceMatrix" under
      // USE_INSTANCING for ShaderMaterial, so it must not be redeclared here.
      uniform float uThickness;
      void main() {
        #ifdef USE_INSTANCING
          mat4 mvMatrix = modelViewMatrix * instanceMatrix;
          vec3 viewNormal = normalize(mat3(mvMatrix) * normal);
        #else
          mat4 mvMatrix = modelViewMatrix;
          // See shellOutlineMat's own comment on this same substitution —
          // required for correctness under non-uniform scale.
          vec3 viewNormal = normalize(normalMatrix * normal);
        #endif
        vec4 viewPos = mvMatrix * vec4(position, 1.0);
        vec4 clip  = projectionMatrix * viewPos;
        vec4 clipN = projectionMatrix * (viewPos + vec4(viewNormal, 0.0));
        vec2 dir = clipN.xy / clipN.w - clip.xy / clip.w;
        float len = length(dir);
        dir = (len > 1e-5) ? dir / len : vec2(0.0, 0.0);
        clip.xy += dir * uThickness * clip.w;
        gl_Position = clip;
      }
    `;
    // Thickness/colors default from OUTLINE_RENDERING_DEFAULTS above and
    // are overwritten in place once config/outline-rendering.json loads
    // (see loadOutlineRenderingConfig) — created with the built-in
    // defaults so rendering never blocks on that fetch.
    const _targetOutlineFrag = `
      uniform vec3 uColor;
      void main() { gl_FragColor = vec4(uColor, 1.0); }
    `;
    if (window.OutlineNodeMaterials?.enabled(THREE)) { // WebGPURenderer: TSL twins (js/outline-node-materials.js).
      targetOutlineGreenMat = window.OutlineNodeMaterials.target(THREE, 0x14f22e);
      targetOutlineRedMat = window.OutlineNodeMaterials.target(THREE, 0xf21f14);
      _furnitureIdMat = window.OutlineNodeMaterials.materialId(THREE);
      return;
    }
    targetOutlineGreenMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: { uThickness: { value: 0.009 }, uColor: { value: new THREE.Color(0x14f22e) } },
      vertexShader: _targetOutlineVert,
      fragmentShader: _targetOutlineFrag,
      depthWrite: false, depthFunc: THREE.LessDepth,
    });
    targetOutlineRedMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: { uThickness: { value: 0.009 }, uColor: { value: new THREE.Color(0xf21f14) } },
      vertexShader: _targetOutlineVert,
      fragmentShader: _targetOutlineFrag,
      depthWrite: false, depthFunc: THREE.LessDepth,
    });
    // Flat-unlit material shared by every material-seam part during the
    // ID-buffer pass; each part's onBeforeRender (see stampSeamIdColor) stamps
    // its own colour into the shared uniform right before its draw call.
    _furnitureIdMat = new THREE.ShaderMaterial({
      uniforms: { uIdColor: { value: new THREE.Color(0, 0, 0) } },
      vertexShader: `
        void main() {
          #ifdef USE_INSTANCING
            gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          #else
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          #endif
        }
      `,
      fragmentShader: `
        uniform vec3 uIdColor;
        void main() { gl_FragColor = vec4(uIdColor, 1.0); }
      `,
    });
  }

  // ── Layer tagging (callable before init) ─────────────────────────────
  // Enable SHELL_OUTLINE on a mesh (or every mesh inside a Group) so the
  // shell outline pass picks it up. Flat floor slabs, water, and grass
  // billboards stay on layer 0 only and are never outlined. Meshes tagged
  // userData.noOutline (textured leaf cards — see foliage-generator.js's
  // getLeafCardMaterial usage) are skipped even inside an otherwise-outlined
  // group: the inverted-hull technique needs real volume, correct normals,
  // and a depth-writing main pass to produce a thin border. A leaf card is a
  // flat, depthWrite:false alpha-cutout plane with no computed normals, so a
  // back-facing card's shell has the card's own depth, passes LessDepth, and
  // paints its full quad solid black (the "black leaf rectangles" bug).
  function markShellOutline(obj) {
    if (!obj || typeof obj.isMesh === 'undefined' && !obj.isGroup) return;
    // PNG planes already contain their authored outline ink. Never enroll
    // them (or a parent group containing them) in the inverted-hull shell
    // pass, which is reserved for volumetric 3D geometry.
    if (obj.userData?.isPngPlane === true) return;
    if (obj.isMesh) {
      if (!obj.userData.noOutline && obj.userData.isPngPlane !== true) obj.layers.enable(SHELL_LAYER);
      return;
    }
    obj.traverse(child => {
      if (child.isMesh && !child.userData.noOutline && child.userData.isPngPlane !== true) child.layers.enable(SHELL_LAYER);
    });
  }

  // Tags a mesh for the material-seam ID pass with a fixed colour. Every
  // tagged mesh shares one material during that pass, so the renderer's
  // "material unchanged since last draw" cache would otherwise skip
  // re-uploading the uniform this hook mutates — only the first part drawn
  // each frame would reach the GPU; hence uniformsNeedUpdate.
  function stampSeamIdColor(mesh, idColor) {
    if (!mesh) return;
    mesh.layers.enable(SEAM_ID_LAYER);
    // Chain onto the mesh's own hook instead of replacing it: replacing silently froze the persistent waterfall
    // sheet, whose hook advances its scroll clock (zone-terrain-features.js). Re-stamping wraps the original once.
    const current = mesh.onBeforeRender;
    const own = current?.__hobunjiSeamIdHook === true ? current.__hobunjiSeamChained
      : (typeof current === 'function' && current !== (THREE || window.THREE).Object3D.prototype.onBeforeRender ? current : null);
    const hook = function (renderer, scene, camera, geometry, material, group) {
      if (own) own.call(this, renderer, scene, camera, geometry, material, group);
      if (!_furnitureIdMat || material !== _furnitureIdMat) return;
      _furnitureIdMat.uniforms.uIdColor.value.copy(idColor);
      _furnitureIdMat.uniformsNeedUpdate = true;
    };
    hook.__hobunjiSeamIdHook = true;
    hook.__hobunjiSeamChained = own;
    // The seam part only writes the seam pass's override material, so held-object replays may prune around it
    // (held-object-render-order.js) unless the chained hook itself is not known to be uniform-only.
    hook.__hobunjiReplaySafeHook = !own || own.__hobunjiReplaySafeHook === true;
    mesh.onBeforeRender = hook;
  }

  // Furniture parts: every mesh child gets its own unique ID colour
  // (golden-ratio hue steps), so a seam appears wherever two differently
  // tagged meshes touch (chair leg vs seat, a GLB foot's claw vs pad).
  let _furnitureEdgeIdSeq = 0;
  function markMaterialSeamId(obj) {
    if (!obj) return;
    const apply = (m) => {
      const seamCfg = outlineRenderingConfig.materialSeam;
      const hue = (_furnitureEdgeIdSeq++ * seamCfg.hueStep) % 1;
      stampSeamIdColor(m, new (THREE || window.THREE).Color().setHSL(hue, seamCfg.saturation, seamCfg.lightness));
    };
    if (obj.isMesh) { apply(obj); return; }
    obj.traverse(child => { if (child.isMesh) apply(child); });
  }

  // ── Reticle target highlight (TARGET_HIGHLIGHT layer) ────────────────
  let targetMeshes = [];
  let targetAllowed = true;
  function setTargetHighlights(meshes, allowed) {
    clearTargetHighlights();
    targetMeshes = Array.isArray(meshes) ? meshes : [];
    targetAllowed = allowed !== false;
    for (const mesh of targetMeshes) mesh.layers.enable(TARGET_LAYER);
  }
  function clearTargetHighlights() {
    for (const mesh of targetMeshes) mesh.layers.disable(TARGET_LAYER);
    targetMeshes = [];
  }

  // ── Offscreen targets ────────────────────────────────────────────────
  // Main colour pass render target — keeps a depth texture around so the
  // composite shader can read real per-pixel scene depth.
  function makeSceneRT(w, h, needsStencil = false) {
    const rt = new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, format: THREE.RGBAFormat,
      stencilBuffer: needsStencil,
    });
    rt.depthTexture = new THREE.DepthTexture(w, h);
    if (needsStencil) {
      // HeldObjectRenderOrder uses two stencil bits while rendering the
      // gameplay scene into this offscreen target: bit 1 is temporary owner
      // pants/foot coverage, bit 0 identifies water tint, and bits 2–7
      // carry the held-object portrait owner IDs.
      // A plain DepthTexture leaves WebGLRenderTarget with no stencil
      // attachment, so those masks silently cannot work while outlines are on.
      rt.depthTexture.format = THREE.DepthStencilFormat;
      rt.depthTexture.type = THREE.UnsignedInt248Type;
    }
    return rt;
  }

  function resize(pixelW, pixelH) {
    if (!_mainRT) return;
    const seamOn = !!deps.settings.seamOutlines() && window.OutlineRenderPerformance?.nonShellOutlinesSuppressed !== true; // Retired seam output cannot justify a target switch, clear or full-size ID buffer.
    _mainRT.setSize(pixelW, pixelH);
    if (shellMaskRT) shellMaskRT.setSize(pixelW, pixelH);
    // The material-ID buffer stays 1x1 while seam outlines are off.
    _edgeIdRT.setSize(seamOn ? pixelW : 1, seamOn ? pixelH : 1);
    _postMat.uniforms.uTexel.value.set(1 / pixelW, 1 / pixelH);
  }

  // ── Render scopes ────────────────────────────────────────────────────
  // Objects hidden or merged for drawing only. suspend(ctx) runs before the
  // frame's first pass and returns a restore function (or nothing); restores
  // run in reverse order in the frame's finally, before any gameplay reads
  // the scene again. Lower order suspends first.
  const scopes = [];
  function registerRenderScope(spec) {
    if (!spec?.id || typeof spec.suspend !== 'function') throw new Error('registerRenderScope needs { id, suspend }');
    if (scopes.some(scope => scope.id === spec.id)) return;
    scopes.push({ id: spec.id, owner: spec.owner || '', order: Number.isFinite(spec.order) ? spec.order : 5000, suspend: spec.suspend, enabled: true, errors: 0, lastError: null });
    scopes.sort((a, b) => a.order - b.order);
  }
  // Built-in scopes (same order and arguments game.js used to hard-code).
  // The farm's ~1,000 per-tile ground meshes draw as merged 8x8-tile batches
  // (js/farm-tile-render-batches.js); the tiles stay the authority for edits
  // and raycasts. Outside zones the same scope merges tagged static groups
  // (town NPC farm plots, authored house faces).
  registerRenderScope({ id: 'farm-tile-batches', owner: 'farm-tile-render-batches.js', order: 100,
    suspend: ctx => window.FarmTileRenderBatches?.suspendForRender?.(ctx.scene, { isZone: ctx.isZone }) });
  // Still wilderness props (tents, totems, herbs, berry bushes, camp
  // furniture, cliff-door caves) draw as merged 8x8-tile batches.
  registerRenderScope({ id: 'zone-prop-batches', owner: 'zone-prop-render-batches.js', order: 200,
    suspend: ctx => window.ZonePropRenderBatches?.suspendForRender?.(ctx.scene, { isZone: ctx.isZone }) });
  // Procedural wilderness trees/bushes on camera (and not fading) draw as one
  // BatchedMesh per shared material.
  registerRenderScope({ id: 'wilderness-tree-instancing', owner: 'wilderness-tree-instancer.js', order: 250,
    suspend: ctx => window.WildernessTreeInstancer?.suspendForRender?.(ctx.scene, { isZone: ctx.isZone, camera: ctx.camera }) });
  // The Cloud Forest's dense shadewood wall: drawn, non-fading chunk parts
  // draw as one InstancedMesh per part across chunks (background scenery, so
  // never inside a held/x-ray replay).
  registerRenderScope({ id: 'dense-forest-wall-batches', owner: 'dense-forest-wall-batches.js', order: 270,
    suspend: ctx => window.DenseForestWallBatches?.suspendForRender?.(ctx.scene, { isZone: ctx.isZone, camera: ctx.camera }) });
  // Walkers have a floor-anchored root but skinned/limb children that disable
  // Three's own frustum culling: off-camera NPC visuals are suspended.
  registerRenderScope({ id: 'npc-view-cull', owner: 'npc-view-frustum-cull.js', order: 300,
    suspend: ctx => window.NpcViewFrustumCull?.suspendForRender?.(ctx.walkers, ctx.scene, ctx.camera) });
  // Instanced brick walls/paths and grass, which r128 cannot frustum-cull:
  // farm/town grass swaps to spatial chunks first, then off-camera tagged
  // instanced meshes are hidden.
  registerRenderScope({ id: 'grass-chunks', owner: 'grass-billboard-render-chunks.js', order: 400,
    suspend: ctx => window.GrassBillboardRenderChunks?.suspendForRender?.(ctx.scene) });
  // Whole far brick meshes (house walls, path chunks) draw a 12-triangle
  // octant hull of the default brick instead of its 70 triangles.
  registerRenderScope({ id: 'instanced-brick-lod', owner: 'instanced-brick-lod.js', order: 450,
    suspend: ctx => window.InstancedBrickLod?.suspendForRender?.(ctx.scene, ctx.camera) });
  registerRenderScope({ id: 'instanced-view-cull', owner: 'instanced-mesh-view-cull.js', order: 500,
    suspend: ctx => window.InstancedMeshViewCull?.suspendForRender?.(ctx.scene, ctx.camera) });
  // Static wilderness objects outside the vegetation corridor can stay
  // GPU-visible deep into the fog: far world geometry is hidden.
  registerRenderScope({ id: 'wilderness-distance-cull', owner: 'wilderness-distance-cull.js', order: 600,
    suspend: ctx => window.WildernessDistanceCull?.suspendForRender?.(ctx.scene, ctx.camera, ctx.playerTile, { isZone: ctx.isZone }) });
  // The engravings of each marked wilderness pillar draw as one mesh. After the
  // distance cull: a carving goes with its hidden stone.
  registerRenderScope({ id: 'engraving-batches', owner: 'engraving-render-batches.js', order: 620,
    suspend: ctx => window.EngravingRenderBatches?.suspendForRender?.(ctx.scene) });
  // Cloud Forest Coldmuck slush chunks beyond the draw distance (in the mist)
  // are hidden from every world pass, replays and outlines included.
  registerRenderScope({ id: 'slush-distance-limit', owner: 'slush-distance-limit.js', order: 650,
    suspend: ctx => window.SlushDistanceLimit?.suspendForRender?.(ctx.scene, ctx.camera, ctx.playerTile, ctx.area, deps.settings.cloudForestFog() && window.CloudForestFog?.isActive?.() === true) });
  // Each character's single-sided portrait/body card that faces away from the
  // camera draws no pixels; it is left out of every pass instead of being
  // submitted for the GPU to cull. Off by default; the scope only arms the
  // frame, the cards are judged in the module's late 'frame' render hook.
  registerRenderScope({ id: 'portrait-backface-skip', owner: 'portrait-backface-skip.js', order: 700,
    suspend: ctx => window.PortraitBackfaceSkip?.suspendForRender?.(ctx.camera, ctx.area) });

  function suspendScopes(ctx, restores, captureTimings = null) {
    for (const scope of scopes) {
      if (!scope.enabled) continue;
      const startedAt = captureTimings ? performance.now() : 0; // Time scope preparation only on an explicitly captured frame.
      const profiler = window.PerfProfiler; // Reuse the existing opt-in timing owner.
      const scopePerf = (profiler?.isTimingActive?.() || window.ProbePerformanceCapture?.active || profiler?.isEnabled?.()) ? profiler?.begin('render scope: '+scope.id) : null;
      let failed = false; // Distinguish a failed scope from a no-op.
      try {
        const restore = scope.suspend(ctx);
        if (typeof restore === 'function') restores.push(restore);
      } catch (error) {
        failed = true;
        scope.errors++;
        scope.lastError = String(error?.message || error);
        if (scope.errors <= 3) console.warn(`[WorldRenderPipeline] scope ${scope.id} failed`, error);
      } finally {
        if (captureTimings) captureTimings.push({ id: scope.id, ms: Number((performance.now() - startedAt).toFixed(3)), failed });
        if (scopePerf) profiler.end(scopePerf);
      }
    }
  }
  function restoreScopes(restores) {
    for (let i = restores.length - 1; i >= 0; i--) {
      try { restores[i](); } catch (error) { console.warn('[WorldRenderPipeline] scope restore failed', error); }
    }
    restores.length = 0;
  }

  // ── Main-pass matrix reuse ───────────────────────────────────────────
  // three.js re-walks every scene matrix on each render() while scene.autoUpdate is on. The
  // pipeline's outline passes (shell / screen mask / target / seam ID) redraw the same scene from
  // the same camera right after the main pass, so they draw with the matrices it just computed,
  // as the PNG-depth pass already does (png-plane-outline-occluder.js). outline-render-performance.js
  // has a sequence-based version of this, but it only opens on a MASK_ALL 'base' render, which the
  // pipeline's WORLD-layer main pass never is, so before this the screen mask paid a second full
  // walk every frame (town, headless: 2 walks/frame -> 1, final frame pixel-identical).
  // A/B: WorldRenderPipeline.setReuseMainPassMatrices(false); counters in snapshot().mainPassMatrixReuse.
  let reuseMainPassMatrices = true;
  let mainPassMatricesFresh = null; // The scene whose matrices this frame's main pass walked; null until it completes.
  const matrixReuseStats = { reused: 0, skippedStale: 0 };
  function withMainPassMatrices(scene, draw) {
    if (!reuseMainPassMatrices || !scene || scene.autoUpdate !== true) return draw();
    if (mainPassMatricesFresh !== scene) { matrixReuseStats.skippedStale++; return draw(); } // Main pass failed or drew another scene.
    scene.autoUpdate = false;
    matrixReuseStats.reused++;
    try { return draw(); }
    finally { scene.autoUpdate = true; }
  }

  // ── Diagnostics ──────────────────────────────────────────────────────
  const stats = { frames: 0, lastFrame: null };
  let currentPass = 'idle';
  let captureArmed = false;
  let capture = null; // Last captured frame.
  let captureRecords = null;
  let captureMainCensus = null; // One draw-state graph census, after render scopes and presentation hooks.
  let captureMainCensusError = null; // Diagnostic errors must not prevent rendering.
  let captureStaticWallAudit = null; // Audit after native main matrices, before probe/auxiliary draws invalidate readiness.
  function recordPassStart(ctx) {
    const worldScene = ctx.scene === scopeCtx.scene; // Excludes other scenes and fullscreen composite.
    if (currentPass === 'main' && worldScene && ctx.camera === scopeCtx.camera && !captureMainCensus && !captureMainCensusError) {
      try { captureMainCensus = sceneMatrixCensus(ctx.scene); }
      catch (error) { captureMainCensusError = String(error?.message || error); }
    }
    // At the last capture hook before native r128 rendering, true requests a full scene matrix walk.
    const info = ctx.renderer?.info?.render;
    return { startedAt: performance.now(), pass: currentPass, worldScene, sceneAutoUpdate: ctx.scene?.autoUpdate === true,
      draws0: Number(info?.drawCalls ?? info?.calls) || 0, triangles0: Number(info?.triangles) || 0 };
  }
  // renderFrame turns autoReset off so counters total the frame, and WebGPU
  // never resets them itself: there a pass's count is end minus start. WebGL
  // with autoReset clears them as each render() begins, so the end value is it.
  function passDelta(renderer, end, start) {
    const value = Number(end);
    if (!Number.isFinite(value)) return null;
    const accumulates = renderer?.info?.autoReset === false || renderer?.isWebGPURenderer === true;
    return accumulates ? Math.max(0, value - start) : value;
  }
  function recordPassEnd(ctx, state) {
    if (!captureRecords || !state) return;
    const renderer = ctx.renderer;
    const scene = ctx.scene;
    const rt = renderer.getRenderTarget?.();
    const describe = window.HobunjiRenderLayers?.describe;
    captureRecords.push({
      pass: state.pass,
      depth: ctx.depth,
      worldScene: state.worldScene,
      sceneAutoUpdate: state.sceneAutoUpdate,
      scene: scene?.name || (scene === deps?.getActiveScene?.() ? 'activeScene' : scene?.type || '?'),
      layers: describe ? describe(ctx.camera?.layers?.mask) : ctx.camera?.layers?.mask,
      override: scene?.overrideMaterial ? (scene.overrideMaterial.name || scene.overrideMaterial.type) : null,
      target: rt ? `${rt.width}x${rt.height}` : 'canvas',
      // Per-pass counts (see passDelta).
      draws: passDelta(renderer, renderer.info?.render?.drawCalls ?? renderer.info?.render?.calls, state.draws0),
      triangles: passDelta(renderer, renderer.info?.render?.triangles, state.triangles0),
      ms: Number((performance.now() - state.startedAt).toFixed(3)),
    });
    if (state.pass === 'main' && state.worldScene && state.sceneAutoUpdate &&
        ctx.camera === scopeCtx.camera && captureStaticWallAudit === null) {
      try {
        const owner = window.DenseForestWallBatches;
        const audit = owner?.auditStaticMatrixBranches?.(scene);
        if (audit) captureStaticWallAudit = { ...owner.staticMatrixSnapshot(), audit };
      } catch (error) { captureStaticWallAudit = { error: String(error?.message || error) }; }
    }
  }
  function captureFrame() { captureArmed = true; return true; }

  // ── The frame ─────────────────────────────────────────────────────────
  const scopeRestores = [];
  const playerTile = { x: 0, z: 0 };
  const scopeCtx = { scene: null, camera: null, isZone: false, playerTile, walkers: null, renderer: null, area: null };
  const occlusionFrame = { renderer: null, camera: null, scene: null, walkers: null, hostiles: null, area: null, playerPosition: playerTile };

  function pass(name) { currentPass = name; }

  function renderFrame(now) {
    const { renderer, camera } = deps;
    const PerfProfiler = window.PerfProfiler;
    // Native render CPU/pass measures individual hook-observed submissions;
    // this bucket includes the complete world render pipeline per frame.
    const renderPassPerf = PerfProfiler?.begin('render passes');
    mainPassMatricesFresh = null; // Each frame's outline passes may only reuse that frame's own main-pass walk.
    // Whole-frame draw totals. WebGL zeroes info.render per render() call (autoReset) and WebGPU only
    // resets it inside three's own animation loop, so neither reports "draws this frame" on its own:
    // hold the reset for the frame and read the totals when it ends.
    const info = renderer.info;
    const infoAutoReset = info ? info.autoReset : undefined;
    if (info?.reset) { info.autoReset = false; info.reset(); }
    const activeScene = deps.getActiveScene();
    const area = deps.getCurrentArea();
    window.ProbePerformanceCapture?.markArea?.(area);
    window.DynamicSurfaces?.runBeforeRender?.(activeScene, camera); // Apply mechanisms once before visibility scopes and all world draws.
    const isZone = deps.isZoneArea(area);
    deps.getPlayerTile(playerTile);
    scopeCtx.scene = activeScene; scopeCtx.camera = camera; scopeCtx.isZone = isZone;
    scopeCtx.walkers = deps.npcWalkers; scopeCtx.renderer = renderer; scopeCtx.area = area;
    const outlines = !!deps.settings.outlines();
    const seamOn = !!deps.settings.seamOutlines() && window.OutlineRenderPerformance?.nonShellOutlinesSuppressed !== true; // Retired seam output cannot justify a target switch, clear or full-size ID buffer.

    let captureHookOff = null;
    if (captureArmed && window.RenderHooks?.register) {
      captureArmed = false;
      captureRecords = [];
      captureMainCensus = null;
      captureMainCensusError = null;
      captureStaticWallAudit = null;
      captureHookOff = window.RenderHooks.register({
        id: 'world-render-pipeline-capture', owner: 'world-render-pipeline.js', order: 1e9,
        before: recordPassStart, afterRender: recordPassEnd,
      });
    }
    const hooks = window.RenderHooks;
    let worldFrame = null;
    const captureTimings = captureHookOff ? [] : null; // No extra timing arrays or walks in ordinary gameplay.
    let completed = false; // Mark a failed native submission as an incomplete capture.
    let screenInkBeforeAtmosphere = false; // Last-frame diagnostic for the pre-lighting ink path.
    let finishWorldText = null; // Owned by this frame; released even if a native draw throws.
    suspendScopes(scopeCtx, scopeRestores, captureTimings);
    const auxFramePerf = renderPassPerf ? PerfProfiler.begin('render: auxiliary prune revalidation') : null;
    try { window.AuxPassRootPrune?.beginFrame?.(activeScene); } // Existing round-robin layer-union revalidation.
    finally { PerfProfiler?.end(auxFramePerf); }
    try {
      worldFrame = hooks?.beginWorldFrame?.({ renderer, scene: activeScene, camera, captureNative: window.GameplayHitchRecorder?.isCapturingFrame?.() === true }) || null;
      // Frame-scoped whole-actor suppression; simulation still runs before and
      // after this render. Existing frustum culling handles camera-offscreen
      // walkers; this adds covered NPCs and hostile humanoids.
      occlusionFrame.renderer = renderer; occlusionFrame.camera = camera; occlusionFrame.scene = activeScene;
      occlusionFrame.walkers = deps.npcWalkers; occlusionFrame.hostiles = deps.hostileObjects; occlusionFrame.area = area;
      window.ActorRenderOcclusion?.beginFrame?.(occlusionFrame);
      window.CloudForestFog?.prepareDungeonMistFrame?.(now,deps.settings.cloudForestFog()); // Independent of the legacy cloud-forest update toggle.
      const piercingPreparePerf = renderPassPerf ? PerfProfiler.begin('render: darkness piercing preparation') : null; // Includes ghost proxy traversal when the march is visible.
      try { window.CloudForestFog?.prepareKanthicGlyphFrame?.(activeScene,now,camera); }
      finally { PerfProfiler?.end(piercingPreparePerf); } // Hide base-pass glow; only the occupied region receives depth-tested emission.
      const overlayOwner = window.OutlineRenderPerformance;
      if (overlayOwner?.prepareWorldTextOverlay) {
        const activeScores = window.PuzzleCaveEntrances?.activeScoreMeshes?.(area, activeScene); // Authoritative plate state, both render modes.
        finishWorldText = overlayOwner.prepareWorldTextOverlay(renderer, activeScene, camera, activeScores);
      }
      if (outlines) screenInkBeforeAtmosphere = renderOutlinedPasses(renderer, camera, activeScene, seamOn, area);
      else renderDirectPasses(renderer, camera, activeScene, area, !!finishWorldText);
      pass('worldText');
      finishWorldText?.(true); // The final color writer, after painterly and Perception Mode.
      completed = true;
    } finally {
      finishWorldText?.(false); // Idempotent; release reservations if any earlier pass failed.
      pass('cleanup');
      window.CloudForestFog?.endKanthicGlyphFrame?.(); // Restore authored visibility before resuming gameplay.
      window.ActorRenderOcclusion?.endFrame?.(); // Release all render-only hostile/NPC suppressions before resuming game systems.
      const nativeRenders = worldFrame?.renders ?? null;
      hooks?.endWorldFrame?.(); // Undo 'frame' presentation hooks (composed body, crop/NPC sway) before gameplay resumes.
      const restorePerf = renderPassPerf ? PerfProfiler.begin('render: scope restoration') : null;
      try { restoreScopes(scopeRestores); } // Batches, culls and hidden walkers are back to their real state.
      finally { PerfProfiler?.end(restorePerf); }
      if (captureHookOff) {
        captureHookOff();
        capture = { at: now, area, outlines, completed, passes: captureRecords, scopeTimings: captureTimings,
          mainMatrixCensus: captureMainCensus, mainMatrixCensusError: captureMainCensusError,
          mainStaticWallAudit: captureStaticWallAudit };
        captureRecords = null;
        captureMainCensus = null;
        captureMainCensusError = null;
        captureStaticWallAudit = null;
      }
      pass('idle');
      if (info?.render) {
        const r = info.render;
        stats.frameDraws = { draws: Number(r.drawCalls ?? r.calls) || 0, triangles: Math.round(Number(r.triangles) || 0), renderCalls: Number(r.frameCalls ?? nativeRenders) || 0 };
        info.autoReset = infoAutoReset;
      }
      window.GameplayHitchRecorder?.noteRender?.(camera,area,info?.render ? stats.frameDraws : null,completed,worldFrame?.nativeDiagnostics || null,info?.memory);
      stats.frames++;
      stats.lastFrame = { area, outlines, generatedOutlineMode: outlines ? generatedOutlineMode : 'master-off', screenInkBeforeAtmosphere,
        depthOutlineDistanceTaper: completed && outlines && _postMat.uniforms.uDepthOutlineDistanceTaper.value === 1,
        depthOutlineWobble: completed && outlines && _postMat.uniforms.uDepthOutlineWobble.value === 1,
        seamOutlines: seamOn, targetHighlights: targetMeshes.length, nativeRenders, scopes: scopes.filter(s => s.enabled).length };
    }
    PerfProfiler?.end(renderPassPerf);
    window.MobileRenderBudget?.sample(now, !deps.isPaused() && !window.PixelProbe?.armed && !window.PixelProbe?.recording);
  }

  // A self-contained scene (js/vehicles/wagon-workshop.js) drawn with the world's outline passes and nothing
  // world-bound: no render scopes, frame hooks, reticle target, mist or Perception Mode.
  function renderStageScene(scene) {
    const { renderer, camera } = deps;
    if (deps.settings.outlines()) { renderOutlinedPasses(renderer, camera, scene, false, null, true); return; }
    renderer.setRenderTarget(null);
    renderer.render(scene, camera);
  }

  function renderTargetPass(renderer, camera) {
    // Coloured target outline pass (TARGET_HIGHLIGHT — green allowed, red blocked).
    // Always the farm scene: targets only exist on the farm.
    const scene = deps.farmScene;
    scene.overrideMaterial = targetAllowed ? targetOutlineGreenMat : targetOutlineRedMat;
    camera.layers.set(TARGET_LAYER);
    withMainPassMatrices(scene, () => renderer.render(scene, camera)); // Reuses only when the farm is the scene the main pass walked.
    camera.layers.enableAll();
    scene.overrideMaterial = null;
  }

  function setGeneratedOutlineMode(mode) {
    if (!['shell', 'screen', 'none'].includes(mode)) return generatedOutlineMode;
    generatedOutlineMode = mode;
    if (mode !== 'screen' && shellMaskRT) { shellMaskRT.dispose(); shellMaskRT = null; }
    if (mode !== 'screen' && atmosphereInkRT) { atmosphereInkRT.dispose(); atmosphereInkRT = null; atmosphereCopyMat.uniforms.tSource.value = null; }
    return generatedOutlineMode;
  }

  function setDepthOutlineDistanceTaper(on) {
    return depthOutlineDistanceTaper = on === true;
  }

  function setDepthOutlineWobble(on) {
    return depthOutlineWobble = on === true;
  }

  function renderScreenOutlineMask(renderer, camera, scene) {
    // Same resolution/precision as world depth. Only shell-tagged curved surfaces
    // are submitted, without expansion or the shell X-ray depth replay.
    if (!shellMaskRT) shellMaskRT = makeSceneRT(_mainRT.width, _mainRT.height, true);
    const oldTarget = renderer.getRenderTarget();
    const oldMask = camera.layers.mask;
    const oldMaterial = scene.overrideMaterial;
    const oldBackground = scene.background;
    const oldColorClear = renderer.autoClearColor, oldDepthClear = renderer.autoClearDepth;
    const oldAutoClear = renderer.autoClear;
    try {
      renderer.setRenderTarget(shellMaskRT);
      renderer.autoClear = false;
      scene.background = null;
      renderer.clear(true, true, true);
      scene.overrideMaterial = shellMaskMaterial;
      camera.layers.set(SHELL_LAYER);
      withMainPassMatrices(scene, () => renderer.render(scene, camera));
    } finally {
      window.PantsGarmentRenderer?.finishFootOcclusion?.(); window.MinionCombat?.finishRuinFrontOcclusion?.(); // Recover an interrupted owner-mask draw before switching targets.
      scene.overrideMaterial = oldMaterial;
      scene.background = oldBackground;
      camera.layers.mask = oldMask;
      renderer.setRenderTarget(oldTarget);
      renderer.autoClear = oldAutoClear;
      renderer.autoClearColor = oldColorClear;
      renderer.autoClearDepth = oldDepthClear;
    }
  }

  function prepareCompositeInputs(camera, activeScene, seamOn) {
    _postMat.uniforms.tColor.value = _mainRT.texture;
    _postMat.uniforms.tEdgeId.value = _edgeIdRT.texture;
    _postMat.uniforms.tEdgeIdDepth.value = _edgeIdRT.depthTexture;
    _postMat.uniforms.tSceneDepth.value = _mainRT.depthTexture;
    _postMat.uniforms.uCameraNear.value = camera.near;
    _postMat.uniforms.uCameraFar.value = camera.far;
    _postMat.uniforms.uSeamOutlinesOn.value = seamOn ? 1 : 0;
    _postMat.uniforms.uDepthOutlinesOn.value = generatedOutlineMode === 'screen' && shellMaskRT ? 1 : 0;
    _postMat.uniforms.tShellMaskDepth.value = shellMaskRT?.depthTexture || _mainRT.depthTexture;
    _postMat.uniforms.tShellMaskInk.value = shellMaskRT?.texture || _mainRT.texture; // Read only with screen ink on.
    _postMat.uniforms.uOrthographic.value = camera.isOrthographicCamera ? 1 : 0;
    const screenInk = _postMat.uniforms.uDepthOutlinesOn.value === 1; // Same for early and final ink resolves.
    _postMat.uniforms.uDepthOutlineDistanceTaper.value = screenInk && depthOutlineDistanceTaper ? 1 : 0;
    const useWobble = screenInk && depthOutlineWobble && !!camera.matrixWorld && !!camera.projectionMatrixInverse;
    _postMat.uniforms.uDepthOutlineWobble.value = useWobble ? 1 : 0;
    if (useWobble) {
      // Actual gameplay camera, never the fullscreen post camera. The base
      // render has already updated camera matrices; no per-pixel CPU work.
      if (!outlineClipToWorld) outlineClipToWorld = new THREE.Matrix4();
      outlineClipToWorld.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
      _postMat.uniforms.uOutlineClipToWorld.value = outlineClipToWorld;
    }
    if (generatedOutlineMode === 'screen') {
      const fog = activeScene.fog; // Fade ink towards the same scene fog as the shell shader.
      _postMat.uniforms.uDepthFogMode.value = fog?.isFogExp2 ? 2 : fog?.isFog ? 1 : 0;
      if (fog?.color) _postMat.uniforms.uDepthFogColor.value.copy(fog.color);
      _postMat.uniforms.uDepthFogNear.value = fog?.near ?? 0;
      _postMat.uniforms.uDepthFogFar.value = fog?.far ?? 1;
      _postMat.uniforms.uDepthFogDensity.value = fog?.density ?? 0;
    }
  }

  // Resolve ink offscreen to avoid sampling the main framebuffer while writing
  // to it. Copy color only back to mainRT, retaining its real world depth for
  // mist and Kanthic glyph occlusion. No extra world geometry draws.
  function compositeScreenInkBeforeAtmosphere(renderer) {
    if (!atmosphereInkRT) atmosphereInkRT = new THREE.WebGLRenderTarget(_mainRT.width, _mainRT.height, {
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false,
    });
    if (atmosphereInkRT.width !== _mainRT.width || atmosphereInkRT.height !== _mainRT.height) {
      atmosphereInkRT.setSize(_mainRT.width, _mainRT.height);
    }
    if (!atmosphereInkScene) {
      const geometry = _postScene.children[0].geometry; // Share the existing fullscreen quad.
      atmosphereInkScene = new THREE.Scene();
      atmosphereInkScene.name = 'world_screen_ink_pre_atmosphere';
      atmosphereInkScene.userData.hobunjiOutlineSequenceNeutral = true;
      atmosphereInkScene.add(new THREE.Mesh(geometry, _postMat));
      atmosphereCopyMat = window.OutlineCompositeMaterial.createCopy(THREE); // GLSL or TSL by renderer.
      atmosphereCopyScene = new THREE.Scene();
      atmosphereCopyScene.name = 'world_screen_ink_copy';
      atmosphereCopyScene.userData.hobunjiOutlineSequenceNeutral = true;
      atmosphereCopyScene.add(new THREE.Mesh(geometry, atmosphereCopyMat));
    }
    const target = renderer.getRenderTarget();
    const autoClear = renderer.autoClear, color = renderer.autoClearColor;
    const depth = renderer.autoClearDepth, stencil = renderer.autoClearStencil;
    const u = _postMat.uniforms;
    const seam = u.uSeamOutlinesOn.value;
    const paint = u.uHobunjiPaintMode; // Patched by painterly after its first canvas presentation.
    const paintValue = paint?.value;
    const paintSampler=u.tHobunjiPaint; // Avoid stale or aliased sampler bindings even in the disabled GLSL branch.
    const oldPaintTexture=paintSampler?.value;
    try {
      renderer.autoClear = renderer.autoClearColor = renderer.autoClearDepth = renderer.autoClearStencil = false;
      u.uSeamOutlinesOn.value = 0;
      if (paint) paint.value = 0; // Never sample previous-frame paint.
      if(paintSampler)paintSampler.value=_mainRT.texture;
      pass('screenInkBeforeAtmosphere');
      renderer.setRenderTarget(atmosphereInkRT);
      renderer.render(atmosphereInkScene, _postCamera);
      pass('screenInkCopy');
      atmosphereCopyMat.uniforms.tSource.value = atmosphereInkRT.texture;
      renderer.setRenderTarget(_mainRT);
      renderer.render(atmosphereCopyScene, _postCamera);
    } finally {
      u.uSeamOutlinesOn.value = seam;
      if (paint) paint.value = paintValue;
      if(paintSampler)paintSampler.value=oldPaintTexture;
      renderer.setRenderTarget(target);
      renderer.autoClear = autoClear; renderer.autoClearColor = color;
      renderer.autoClearDepth = depth; renderer.autoClearStencil = stencil;
    }
  }

  function renderOutlinedPasses(renderer, camera, activeScene, seamOn, area, stage = false) {
    const PerfProfiler = window.PerfProfiler;
    // Colour + depth into an offscreen target so the composite can read real
    // per-pixel depth — rendering straight to the canvas would lose that
    // depth buffer the moment the fullscreen composite quad overwrites it.
    pass('main');
    const rpMainPerf = PerfProfiler?.begin('render: main scene');
    renderer.setRenderTarget(_mainRT);
    try { renderer.render(activeScene, camera); mainPassMatricesFresh = activeScene; } // Later outline passes may draw with these matrices.
    finally { window.PantsGarmentRenderer?.finishFootOcclusion?.(); window.MinionCombat?.finishRuinFrontOcclusion?.(); PerfProfiler?.end(rpMainPerf); }

    // Preserve the colour/depth result while PNG silhouettes add only the
    // missing occlusion depth needed by both outline systems.
    renderer.autoClearColor = false;
    renderer.autoClearDepth = false;
    pass('pngDepth');
    const rpPngOccluderPerf = PerfProfiler?.begin('render: png occluder depth');
    let endPngPrune;
    try {
      const prunePerf = rpPngOccluderPerf ? PerfProfiler.begin('png depth: prune roots') : null;
      try { endPngPrune = window.AuxPassRootPrune?.beginPass?.(activeScene, 1 << PNG_OCCLUDER_LAYER); }
      finally { PerfProfiler?.end(prunePerf); }
      window.PngPlaneOutlineOccluder.renderDepth(activeScene);
    } finally {
      const restorePerf = rpPngOccluderPerf ? PerfProfiler.begin('png depth: restore roots') : null;
      try { endPngPrune?.(); }
      finally { PerfProfiler?.end(restorePerf); PerfProfiler?.end(rpPngOccluderPerf); }
    }
    pass('actorProbes');
    const actorProbePerf = PerfProfiler?.begin('render: actor occlusion probes');
    window.ActorRenderOcclusion?.probeAfterBase?.(); // Use existing world + PNG depth; no extra world redraw.
    PerfProfiler?.end(actorProbePerf);

    if (generatedOutlineMode === 'shell') {
      // Selective shell outline pass (SHELL_OUTLINE objects only).
      pass('shell');
      const rpShellPerf = PerfProfiler?.begin('render: shell outline');
      activeScene.overrideMaterial = shellOutlineMat;
      camera.layers.set(SHELL_LAYER);
      const endShellPrune = window.AuxPassRootPrune?.beginPass?.(activeScene, 1 << SHELL_LAYER); // Roots with no shell-tagged descendant.
      try { withMainPassMatrices(activeScene, () => renderer.render(activeScene, camera)); }
      finally { window.PantsGarmentRenderer?.finishFootOcclusion?.(); window.MinionCombat?.finishRuinFrontOcclusion?.(); endShellPrune?.(); camera.layers.enableAll(); activeScene.overrideMaterial = null; PerfProfiler?.end(rpShellPerf); }
    } else if (generatedOutlineMode === 'screen') {
      pass('screenOutlineMask');
      const maskPerf = PerfProfiler?.begin('render: screen outline mask');
      const endMaskPrune = window.AuxPassRootPrune?.beginPass?.(activeScene, 1 << SHELL_LAYER); // Roots with no shell-tagged descendant.
      try { renderScreenOutlineMask(renderer, camera, activeScene); }
      finally { window.PantsGarmentRenderer?.finishFootOcclusion?.(); endMaskPrune?.(); PerfProfiler?.end(maskPerf); }
    }

    if (!stage && targetMeshes.length > 0) {
      pass('target');
      const rpTargetPerf = PerfProfiler?.begin('render: target outline');
      renderTargetPass(renderer, camera);
      PerfProfiler?.end(rpTargetPerf);
    }

    // Generated ink must be present before mist/darkness, like authored PNG
    // ink. Preserve the explicit paint-first benchmark override for comparison.
    const mistActive = !stage && (deps.settings.cloudForestFog() || window.CloudForestFog?.isDungeonMistActive?.()) && window.CloudForestFog?.isActive?.();
    const kanthicLighting = !stage && window.CloudForestFog?.hasKanthicLightingPass?.() === true;
    prepareCompositeInputs(camera, activeScene, seamOn);
    const screenInkBeforeAtmosphere = generatedOutlineMode === 'screen' && !!shellMaskRT
      && !!(mistActive || kanthicLighting) && window.PainterlyPostprocess?.getOutlineFirst?.() !== false;
    if (screenInkBeforeAtmosphere) compositeScreenInkBeforeAtmosphere(renderer);

    // Blend mist back over the outlines using their existing depth buffer.
    if (mistActive) {
      pass('mist');
      const rpMistPerf = PerfProfiler?.begin('render: cloud mist');
      window.CloudForestFog.renderOutlineMist(renderer, camera, activeScene);
      PerfProfiler?.end(rpMistPerf);
    }
    pass('kanthicEngraving');
    const piercingPerf = PerfProfiler?.begin('render: darkness piercing replay');
    try { if (!stage) window.CloudForestFog?.renderKanthicGlyphFrame?.(renderer,camera,activeScene); } // World depth is still intact in mainRT.
    finally { PerfProfiler?.end(piercingPerf); }
    if (!stage) { pass('impactRefraction'); try { window.ImpactRefraction?.renderPass(renderer, camera, _mainRT, activeScene); } catch (_) { /* Cosmetic pass fails closed; composite must still run. */ } } // Pre-composite: painterly processes refracted image as one picture.
    renderer.autoClearColor = true;
    renderer.autoClearDepth = true;

    // Material-ID buffer (MATERIAL_SEAM_ID objects only) — feeds the seam
    // edge detection in the composite. Skipped while seam outlines are off;
    // the composite's uSeamOutlinesOn uniform also zeroes its contribution,
    // so leaving _edgeIdRT stale here is safe.
    if (seamOn) {
      pass('seamId');
      const rpSeamPerf = PerfProfiler?.begin('render: furniture seam');
      renderer.setRenderTarget(_edgeIdRT);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, true, false);
      camera.layers.set(SEAM_ID_LAYER);
      activeScene.overrideMaterial = _furnitureIdMat;
      withMainPassMatrices(activeScene, () => renderer.render(activeScene, camera));
      activeScene.overrideMaterial = null;
      camera.layers.enableAll();
      PerfProfiler?.end(rpSeamPerf);
    }

    // Composite: blend material-seam outlines over the rendered scene,
    // straight to the canvas.
    pass('composite');
    const rpCompositePerf = PerfProfiler?.begin('render: composite');
    renderer.setRenderTarget(null);
    _postMat.uniforms.uSeamOutlinesOn.value = seamOn ? 1 : 0;
    _postMat.uniforms.uDepthOutlinesOn.value = screenInkBeforeAtmosphere ? 0 : (generatedOutlineMode === 'screen' && shellMaskRT ? 1 : 0);
    _postMat.userData||={};
    _postMat.userData.hobunjiScreenInkBeforeAtmosphere=screenInkBeforeAtmosphere; // Painterly diagnostics must recognize ink already baked into tColor.
    try {
      const painterly = window.PainterlyPostprocess; // Only the final world composite can run the paint passes.
      if (painterly?.renderComposite) painterly.renderComposite(renderer, _postMat, _postScene, _postCamera);
      else renderer.render(_postScene, _postCamera);
    }
    finally {_postMat.userData.hobunjiScreenInkBeforeAtmosphere=false;PerfProfiler?.end(rpCompositePerf);}
    // Perception Mode silhouettes go on top of the finished composite so the
    // painterly/outline post-process can't smear them.
    pass('perception');
    if (!stage) window.PerceptionMode?.renderOverlay(renderer, activeScene, camera);
    return screenInkBeforeAtmosphere;
  }

  function renderDirectPasses(renderer, camera, activeScene, area, worldTextManaged) {
    const PerfProfiler = window.PerfProfiler;
    const scoreMeshes = worldTextManaged ? null : window.PuzzleCaveEntrances?.activeScoreMeshes?.(area, activeScene); // Compatibility for hosts without the explicit overlay API.
    const finishScore = worldTextManaged ? null : window.OutlineRenderPerformance?.prepareDirectScoreOverlay?.(renderer, activeScene, camera, scoreMeshes);
    let worldPresented = false; // Release the temporary layer on error without drawing an overlay over an incomplete frame.
    try {
      window.PngPlaneOutlineOccluder.prune(); // Outlines off skips the pass that otherwise compacts this registry every frame.
      pass('main');
      renderer.setRenderTarget(null);
      try { renderer.render(activeScene, camera); mainPassMatricesFresh = activeScene; }
      finally { window.PantsGarmentRenderer?.finishFootOcclusion?.(); window.MinionCombat?.finishRuinFrontOcclusion?.(); }
      pass('actorProbes');
      const actorProbePerf = PerfProfiler?.begin('render: actor occlusion probes');
      window.ActorRenderOcclusion?.probeAfterBase?.(); // Same visibility checks even with all shell outlines disabled.
      PerfProfiler?.end(actorProbePerf);
      if (targetMeshes.length > 0) {
        pass('target');
        renderer.autoClearColor = false;
        renderer.autoClearDepth = false;
        renderTargetPass(renderer, camera);
        renderer.autoClearColor = true;
        renderer.autoClearDepth = true;
      }
      pass('kanthicEngraving');
      const piercingPerf = PerfProfiler?.begin('render: darkness piercing replay');
      try { window.CloudForestFog?.renderKanthicGlyphFrame?.(renderer,camera,activeScene,true); }
      finally { PerfProfiler?.end(piercingPerf); }
      worldPresented = true;
    } finally {
      finishScore?.(worldPresented);
    }
    pass('perception');
    window.PerceptionMode?.renderOverlay(renderer, activeScene, camera);
  }

  // ── init ────────────────────────────────────────────────────────────
  // deps: { THREE, renderer, camera, farmScene, getActiveScene, getCurrentArea,
  //         isZoneArea, getPlayerTile(out), npcWalkers, hostileObjects,
  //         isPaused, settings: { outlines, seamOutlines, cloudForestFog } }
  function init(injectedDeps) {
    deps = injectedDeps;
    THREE = deps.THREE || window.THREE;
    createOutlineMaterials();
    _mainRT = makeSceneRT(1, 1, true);
    // Material-ID buffer — alpha 0 means "nothing tagged here". Carries its
    // own depth texture (depth of the tagged objects only) so the composite
    // can tell whether a tagged surface is the frontmost thing at a pixel
    // before drawing its seam.
    _edgeIdRT = makeSceneRT(1, 1);
    _postScene = new THREE.Scene();
    _postScene.name = 'world_render_composite';
    _postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    _postMat = window.OutlineCompositeMaterial.create(THREE);
    _postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), _postMat));
    applyOutlineRenderingConfig(outlineRenderingConfig);
    loadOutlineRenderingConfig();
    return api;
  }

  // On-demand matrix-work census for Pixel Probe, never called by renderFrame.
  // Three r128's native updateMatrixWorld visits hidden descendants too; this
  // measures their count, not their CPU time or whether any particular node is safe to freeze.
  function sceneMatrixCensus(scene = deps?.getActiveScene?.()) {
    if (!scene?.isScene) return null;
    const totals = { nodes: 0, meshes: 0, hiddenNodes: 0, hiddenMeshes: 0, autoLocalMatrices: 0, hiddenAutoLocalMatrices: 0, renderProxyNodes: 0 };
    const groups = new Map(); // Aggregates top-level scene branches by their existing runtime category.
    function count(node, inheritedHidden, inheritedProxy, bucket) {
      const hidden = inheritedHidden || node.visible === false;
      const data = node.userData || {};
      const proxy = inheritedProxy || data.hobunjiRenderProxy === true || data.hobunjiZonePropBatchHolder === true;
      for (const target of [totals, bucket]) {
        target.nodes++;
        if (node.isMesh) target.meshes++;
        if (hidden) {
          target.hiddenNodes++;
          if (node.isMesh) target.hiddenMeshes++;
        }
        if (node.matrixAutoUpdate !== false) {
          target.autoLocalMatrices++;
          if (hidden) target.hiddenAutoLocalMatrices++;
        }
        if (proxy) target.renderProxyNodes++;
      }
      for (const child of node.children || []) count(child, hidden, proxy, bucket);
    }
    for (const root of scene.children || []) {
      const data = root.userData || {};
      const category = data.hobunjiZonePropBatchHolder ? 'prop batch holder'
        : data.denseForestWall ? 'dense forest wall'
        : data.terrainRenderChunkSource ? 'terrain chunk source'
        : data.hobunjiStaticBatchGroup ? 'static batch group'
        : data.backgroundScenery ? 'background scenery'
        : data.wildernessChunk === true || /^WildernessChunk_/i.test(root.name || '') ? 'wilderness chunk'
        : String(root.name || root.type || 'unnamed').replace(/[_-]\d+(?:[_-]\d+)*$/,'');
      let bucket = groups.get(category);
      if (!bucket) {
        bucket = { category, roots: 0, nodes: 0, meshes: 0, hiddenNodes: 0, hiddenMeshes: 0, autoLocalMatrices: 0, hiddenAutoLocalMatrices: 0, renderProxyNodes: 0 };
        groups.set(category,bucket);
      }
      bucket.roots++;
      count(root,scene.visible === false,false,bucket);
    }
    return { ...totals, rootCount: scene.children?.length || 0,
      largestBranches: [...groups.values()].sort((a,b)=>b.nodes-a.nodes).slice(0,12) };
  }

  const api = {
    init,
    renderFrame, renderStageScene,
    sceneMatrixCensus,
    resize,
    // Tagging
    markShellOutline,
    markMaterialSeamId,
    stampSeamIdColor,
    createShellOutlineMaterial,
    // Reticle target highlight
    setTargetHighlights,
    clearTargetHighlights,
    hasTargetHighlights: () => targetMeshes.length > 0,
    // Render scopes
    registerRenderScope,
    setScopeEnabled(id, enabled) {
      const scope = scopes.find(entry => entry.id === id);
      if (scope) scope.enabled = enabled !== false;
      return !!scope;
    },
    // Read-only views for diagnostics/tests
    get materials() { return { shell: shellOutlineMat, targetAllowed: targetOutlineGreenMat, targetBlocked: targetOutlineRedMat, seamId: _furnitureIdMat, composite: _postMat }; },
    get targets() { return { main: _mainRT, seamId: _edgeIdRT }; },
    get outlinesEnabled() { return deps?.settings.outlines() ?? null; }, // Settings and diagnostics can read the live toggle before the next frame.
    get camera() { return deps?.camera || null; }, // The gameplay camera every world pass uses (diagnostics).
    getActiveScene: () => deps?.getActiveScene?.() || null, // On-demand scene access without retaining a retired scene in the profiler.
    defaultGeneratedOutlineMode: DEFAULT_GENERATED_OUTLINE_MODE,
    getGeneratedOutlineMode: () => generatedOutlineMode,
    setGeneratedOutlineMode,
    getDepthOutlineDistanceTaper: () => depthOutlineDistanceTaper,
    setDepthOutlineDistanceTaper,
    getDepthOutlineWobble: () => depthOutlineWobble,
    setDepthOutlineWobble,
    getOutlineRenderingConfig: () => JSON.parse(JSON.stringify(outlineRenderingConfig)),
    applyOutlineRenderingConfig,
    currentPass: () => currentPass,
    frameDraws: () => stats.frameDraws || null, // See renderFrame: whole-frame totals, not the last render() call's.
    frameCount: () => stats.frames, // Allocation-free world-frame counter (RenderQualityGovernor tells rendered frames from throttled ones).
    captureFrame,
    lastCapture: () => capture,
    setReuseMainPassMatrices(on) { reuseMainPassMatrices = on !== false; return reuseMainPassMatrices; }, // A/B for outline-pass matrix reuse.
    getReuseMainPassMatrices: () => reuseMainPassMatrices,
    snapshot: () => ({
      initialized: !!deps,
      generatedOutlineMode, // Mobile diagnostics and A/B mode verification.
      depthOutlineDistanceTaper, // Requested experiment state, independent of mode.
      depthOutlineWobble,
      frames: stats.frames,
      lastFrame: stats.lastFrame ? { ...stats.lastFrame } : null,
      frameDraws: stats.frameDraws ? { ...stats.frameDraws } : null, // Draws/triangles/render() calls of the last whole world frame, both backends.
      scopes: scopes.map(scope => ({ id: scope.id, owner: scope.owner, order: scope.order, enabled: scope.enabled, errors: scope.errors, lastError: scope.lastError })),
      renderHooks: window.RenderHooks?.list?.() || null,
      mainPassMatrixReuse: { enabled: reuseMainPassMatrices, ...matrixReuseStats },
    }),
  };

  // Long-standing global used by procedural-leg-animation.js and
  // procedural-hand-attachments.js to tag meshes from outside game.js.
  window.HobunjiOutlines = { markShellOutline, markMaterialSeamId };
  window.WorldRenderPipeline = api;
})();
