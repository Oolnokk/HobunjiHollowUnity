// Perception/Farmwork silhouette renderer. Owns mask materials, GPU resources,
// transient layer swaps and debug readback; no gameplay registries or mode state.
(() => {
  'use strict';
  function create(THREE, COLORS) {
    const LAYER = globalThis.HobunjiRenderLayers?.PERCEPTION_MODE ?? 25; // Shares bit 25 with held-object-render-order.js's transient PORTRAIT_WATER_MASK; see js/render-layers.js.
    const maskMaterials = new WeakMap(); // source material -> Map(category -> MeshBasicMaterial)
    let maskRT = null;
    let postScene = null, postCamera = null, postMaterial = null;
    let lastRenderer = null; // Used only by explicit diagnostic mask readback.

    function sourceMap(material) {
      return material?.map || material?.uniforms?.map?.value || material?.uniforms?.tMap?.value || material?.uniforms?.uMap?.value
        || material?.uniforms?.uGrassTex?.value || null; // ReagentPlants' leaf silhouettes are custom grass shaders; preserve their texture alpha in the glow.
    }

    // Fury alpha encodes into mask alpha [0.51, 0.99] (1.0 stays ordinary
    // targets); quantized to 8 buckets so the material cache stays bounded
    // through the ramp. Pure-red color distinguishes it in the post shader.
    function encodeAlpha(alpha) {
      if (!Number.isFinite(alpha)) return null;
      const norm = Math.max(0, Math.min(1, (alpha - 0.34) / 0.56));
      return 0.51 + 0.48 * (Math.round(norm * 7) / 7);
    }

    function maskMaterialFor(source, category, skinned, customColor = null, pairedAnimalFace = false, alpha = null) {
      let byCategory = maskMaterials.get(source);
      if (!byCategory) { byCategory = new Map(); maskMaterials.set(source, byCategory); }
      // Opposite-facing animal cards must keep their normal face culling even
      // in the depth-independent mask, otherwise both mirrored heads appear.
      const side = pairedAnimalFace ? (source.side ?? THREE().FrontSide) : THREE().DoubleSide; // Other targets retain their two-sided reveal.
      const encodedAlpha = encodeAlpha(alpha);
      const key = category + ':' + (customColor || '') + (skinned ? ':s' : '') + ':' + side + (encodedAlpha === null ? '' : ':a' + encodedAlpha.toFixed(3)); // Separate colors, skinning and culling even with shared source materials.
      let mat = byCategory.get(key);
      const map = sourceMap(source);
      if (!mat) {
        mat = new (THREE().MeshBasicMaterial)({
          color: customColor || COLORS[category],
          map,
          alphaTest: map ? Math.max(0.35, Number(source?.alphaTest) || 0) * (encodedAlpha === null ? 1 : encodedAlpha) : 0, // Encoded fury alpha multiplies diffuse alpha; scale the cutout so the silhouette shape survives.
          transparent: false,
          opacity: encodedAlpha === null ? 1 : encodedAlpha, // Written to mask RT alpha even unblended; post decodes fury strength.
          depthTest: false, // Visible through obstacles.
          depthWrite: false,
          fog: false,
          side,
          skinning: !!skinned, // r128 needs this flag for SkinnedMesh.
          toneMapped: false,
        });
        // Flat category colour: keep only the source texture's alpha (for the
        // sprite cutout) instead of multiplying its colours in.
        mat.onBeforeCompile = shader => {
          shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>',
            '#ifdef USE_MAP\n  diffuseColor.a *= texture2D( map, vUv ).a;\n#endif');
        };
        mat.customProgramCacheKey = () => 'perception-mask';
        window.HobunjiNodePorts?.mapAlphaOnly(mat, 'perception-mask', encodedAlpha, encodedAlpha); // WebGPURenderer twin; encoded alpha multiplies map alpha there.
        byCategory.set(key, mat);
      } else if (mat.map !== map) {
        // Sprite animations can swap the source's texture; follow it.
        const toggled = !mat.map !== !map;
        mat.map = map;
        mat.alphaTest = map ? Math.max(0.35, Number(source?.alphaTest) || 0) * (encodedAlpha === null ? 1 : encodedAlpha) : 0; // Same encoded scaling as creation; frame swaps must not erode the silhouette.
        if (toggled) mat.needsUpdate = true;
      }
      return mat;
    }

    function maskSlot(source, category, skinned, color, pairedAnimalFace, alpha = null) {
      // A cached mesh may have become invisible or acquired non-rendering slots.
      // Use null for excluded slots; Three skips missing group materials.
      if (!source || source.visible === false || source.colorWrite === false || (source.transparent && source.opacity < 0.05)) return null;
      return maskMaterialFor(source, category, skinned, color, pairedAnimalFace, alpha);
    }

    // ── Rendering ────────────────────────────────────────────────────────
    function ensurePost() {
      if (postScene) return;
      const T = THREE();
      maskRT = new T.WebGLRenderTarget(1, 1, { minFilter: T.LinearFilter, magFilter: T.LinearFilter, format: T.RGBAFormat, depthBuffer: false });
      postScene = new T.Scene();
      postCamera = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      postMaterial = window.HobunjiNodePorts?.enabled() ? nodePostMaterial(T, maskRT) : new T.ShaderMaterial({
        uniforms: { tMask: { value: null }, uTexel: { value: new T.Vector2(1, 1) }, uTime: { value: 0 } },
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        // Inside a silhouette: a soft pulsing tint. Just outside: a bright
        // glow edge that fades over a few mask texels.
        fragmentShader: `
          uniform sampler2D tMask; uniform vec2 uTexel; uniform float uTime;
          varying vec2 vUv;
          void main() {
            vec4 c = texture2D(tMask, vUv);
            bool fury = c.r > 0.9 && c.g < 0.05 && c.b < 0.05;
            if (c.a > 0.5) {
              float fill = fury && c.a < 0.995 ? 0.34 + 0.56 * clamp((c.a - 0.51) / 0.48, 0.0, 1.0)
                : 0.34 + 0.08 * sin(uTime * 3.0);
              gl_FragColor = vec4(c.rgb, fill); return;
            }
            float best = 0.0; vec3 col = vec3(0.0);
            for (int i = 0; i < 8; i++) {
              float ang = float(i) * 0.7853982;
              vec2 dir = vec2(cos(ang), sin(ang)) * uTexel;
              for (int r = 1; r <= 3; r++) {
                vec4 s = texture2D(tMask, vUv + dir * float(r));
                bool sFury = s.r > 0.9 && s.g < 0.05 && s.b < 0.05;
                float sStrength = sFury && s.a > 0.5 && s.a < 0.995 ? 0.34 + 0.56 * clamp((s.a - 0.51) / 0.48, 0.0, 1.0) : s.a;
                float w = sStrength * (r == 1 ? 1.0 : (r == 2 ? 0.85 : 0.45));
                if (w > best) { best = w; col = s.rgb; }
              }
            }
            if (best <= 0.01) discard;
            gl_FragColor = vec4(col, best);
          }
        `,
        transparent: true, depthTest: false, depthWrite: false,
      });
      const quad = new T.Mesh(new T.PlaneGeometry(2, 2), postMaterial);
      quad.frustumCulled = false;
      postScene.add(quad);
    }

    // WebGPURenderer version of the post shader above: same taps and weights.
    // Render-target texture, sampled at texture-space V (js/outline-composite-material.js).
    function nodePostMaterial(T, target) {
      const { Fn, If, Discard, texture, uniform, uv, vec2, vec3, vec4, float, sin, select, positionGeometry } = T.TSL;
      const material = new T.NodeMaterial();
      Object.assign(material, { name: 'hobunji_perception_mask_post', transparent: true, depthTest: false, depthWrite: false, toneMapped: false });
      const tMask = texture(target.texture);
      const u = material.uniforms = {
        tMask: { get value() { return tMask.value; }, set value(v) { if (v) tMask.value = v; } },
        uTexel: uniform(new T.Vector2(1, 1)), uTime: uniform(0),
      };
      material.vertexNode = vec4(positionGeometry.xy, 0, 1);
      material.fragmentNode = Fn(() => {
        const coord = vec2(uv().x, uv().y.oneMinus()).toVar();
        const c = tMask.sample(coord).toVar();
        const fury = c.r.greaterThan(0.9).and(c.g.lessThan(0.05)).and(c.b.lessThan(0.05));
        const furyFill = c.a.sub(0.51).div(0.48).clamp(0, 1).mul(0.56).add(0.34);
        const fill = select(fury.and(c.a.greaterThan(0.5)).and(c.a.lessThan(0.995)), furyFill, sin(u.uTime.mul(3)).mul(0.08).add(0.34));
        const result = vec4(c.rgb, fill).toVar();
        If(c.a.lessThanEqual(0.5), () => {
          const best = float(0).toVar(), col = vec3(0).toVar();
          for (let i = 0; i < 8; i++) {
            const ang = i * 0.7853982;
            for (let r = 1; r <= 3; r++) {
              const s = tMask.sample(coord.add(vec2(Math.cos(ang) * r, Math.sin(ang) * r).mul(u.uTexel))).toVar();
              const sFury = s.r.greaterThan(0.9).and(s.g.lessThan(0.05)).and(s.b.lessThan(0.05));
              const sStrength = select(sFury.and(s.a.greaterThan(0.5)).and(s.a.lessThan(0.995)),
                s.a.sub(0.51).div(0.48).clamp(0, 1).mul(0.56).add(0.34), s.a);
              const w = sStrength.mul(r === 1 ? 1 : (r === 2 ? 0.85 : 0.45)).toVar();
              col.assign(select(w.greaterThan(best), s.rgb, col));
              best.assign(select(w.greaterThan(best), w, best));
            }
          }
          If(best.lessThanEqual(0.01), () => { Discard(); });
          result.assign(vec4(col, best));
        });
        return result;
      })();
      return material;
    }

    const _size = { v: null };
    const _clear = { color: null };
    const seen = new Set(); // Reused per overlay pass; cleared even when preparation or rendering fails.
    // Called by game.js's renderWorldPasses once the frame is on the canvas
    // (after the outline/painterly composite, or after the direct render with
    // outlines off), so post-processing never smears the highlight.
    function renderOverlay(renderer, scene, camera, targets) {
      if (!targets.length || !renderer || !scene || !camera) return 0;
      lastRenderer = renderer;
      ensurePost();
      const T = THREE();
      if (!_size.v) _size.v = new T.Vector2();
      if (!_clear.color) _clear.color = new T.Color();
      renderer.getDrawingBufferSize(_size.v);
      const w = Math.max(1, Math.floor(_size.v.x / 2)), h = Math.max(1, Math.floor(_size.v.y / 2));
      if (maskRT.width !== w || maskRT.height !== h) maskRT.setSize(w, h);
      postMaterial.uniforms.uTexel.value.set(1 / w, 1 / h);
      postMaterial.uniforms.uTime.value = performance.now() / 1000;

      const swapped = []; // One original state record per mesh, restored before compositing.
      const previousTarget = renderer.getRenderTarget();
      const previousAutoClear = renderer.autoClear;
      renderer.getClearColor(_clear.color);
      const previousClearAlpha = renderer.getClearAlpha();
      const previousMask = camera.layers.mask;
      const previousBackground = scene.background;
      const previousOverride = scene.overrideMaterial;
      const shadowMap = renderer.shadowMap;
      const previousShadowAuto = !!shadowMap?.autoUpdate;
      let maskStarted = false; // Renderer state is only mutated after mesh preparation succeeds.
      let maskRendered = false; // Composite only a complete mask.
      try {
        for (const target of targets) {
          for (const mesh of target.meshes || []) {
            if (!mesh.parent || seen.has(mesh)) continue;
            seen.add(mesh); // The first collected target owns the shared mesh's category.
            const original = mesh.material;
            if (!original) continue;
            const skinned = !!mesh.isSkinnedMesh;
            const face = mesh.userData?.hobunjiPlaneFace; // Survives weighted animal head-rig replacement.
            const pairedAnimalFace = face === 'front' || face === 'back';
            const replacement = Array.isArray(original)
              ? original.map(m => maskSlot(m, target.category, skinned, target.color, pairedAnimalFace, target.alpha))
              : maskSlot(original, target.category, skinned, target.color, pairedAnimalFace, target.alpha);
            if (!replacement || (Array.isArray(replacement) && !replacement.some(Boolean))) continue;
            const originalLayers = mesh.layers.mask; // Restore all layer bits exactly, including preexisting perception membership.
            const originalVisible = mesh.visible; // Distinguish authored-hidden and temporary batch-hidden meshes.
            swapped.push({ mesh, original, originalLayers, originalVisible });
            mesh.material = replacement;
            mesh.layers.enable(LAYER);
            if (originalVisible === false && mesh.userData?.hobunjiDrawProxyHidden === true) mesh.visible = true;
          }
        }
        if (!swapped.length) return 0;
        maskStarted = true;
        scene.background = null;
        scene.overrideMaterial = null;
        if (shadowMap?.enabled) shadowMap.autoUpdate = false;
        renderer.setRenderTarget(maskRT);
        renderer.setClearColor(0x000000, 0);
        renderer.clear(true, false, false);
        renderer.autoClear = false;
        camera.layers.set(LAYER);
        const prune = window.AuxPassRootPrune; // Reuse the existing fail-open static scenery pruning shared by auxiliary passes.
        if (prune?.isEnabled?.() && !prune.passActive?.()) {
          const protectedRoots = new Set(); // Temporary layer swaps were not present when the cached layer unions were built.
          for (const entry of swapped) {
            let node = entry.mesh;
            while (node.parent && node.parent !== scene) node = node.parent;
            if (node.parent === scene) protectedRoots.add(node);
          }
          try {
            prune.beginPass(scene, 1 << LAYER, protectedRoots);
            renderer.render(scene, camera);
          } finally { prune.restore(); }
        } else renderer.render(scene, camera);
        maskRendered = true;
      } finally {
        // Protect preparation as well as drawing: a material/texture failure
        // halfway through the swaps must not corrupt the normal world render.
        for (const entry of swapped) {
          entry.mesh.material = entry.original;
          entry.mesh.layers.mask = entry.originalLayers;
          entry.mesh.visible = entry.originalVisible;
        }
        seen.clear();
        if (maskStarted) {
          camera.layers.mask = previousMask;
          scene.background = previousBackground;
          scene.overrideMaterial = previousOverride;
          try {
            renderer.setClearColor(_clear.color, previousClearAlpha);
            renderer.setRenderTarget(previousTarget);
            if (maskRendered) {
              postMaterial.uniforms.tMask.value = maskRT.texture;
              renderer.render(postScene, postCamera);
            }
          } finally {
            renderer.autoClear = previousAutoClear;
            if (shadowMap) shadowMap.autoUpdate = previousShadowAuto;
            renderer.setRenderTarget(previousTarget);
          }
        }
      }
      return swapped.length;
    }

    // Dev/test only: reads back the last silhouette mask and counts covered texels by colour.
    function debugMaskCoverage(targets) {
      if (!lastRenderer || !maskRT) return null;
      const w = maskRT.width, h = maskRT.height;
      const px = new Uint8Array(w * h * 4);
      lastRenderer.readRenderTargetPixels(maskRT, 0, 0, w, h, px);
      const out = { width: w, height: h, covered: 0, byColor: {}, bbox: null };
      for (let i = 0; i < px.length; i += 4) {
        if (px[i + 3] < 128) continue;
        out.covered++;
        const x = (i / 4) % w, y = h - 1 - Math.floor(i / 4 / w); // Top-left origin, mask texels (half the canvas resolution).
        const bb = out.bbox || (out.bbox = { x0: x, y0: y, x1: x, y1: y });
        bb.x0 = Math.min(bb.x0, x); bb.y0 = Math.min(bb.y0, y); bb.x1 = Math.max(bb.x1, x); bb.y1 = Math.max(bb.y1, y);
        const key = `${px[i]},${px[i + 1]},${px[i + 2]}`;
        out.byColor[key] = (out.byColor[key] || 0) + 1;
      }
      out.targets = targets.map(t => ({
        category: t.category, dist: Math.round(t.dist * 10) / 10,
        meshes: (t.meshes || []).slice(0, 6).map(m => {
          const mat = Array.isArray(m.material) ? m.material[0] : m.material;
          return { type: m.type, mat: mat?.type, map: !!sourceMap(mat), alphaTest: mat?.alphaTest, attached: !!m.parent, visible: m.visible };
        }),
      }));
      return out;
    }

    return Object.freeze({ renderOverlay, debugMaskCoverage });
  }
  window.PerceptionMaskRenderer = Object.freeze({ create });
})();
