(() => {
  'use strict';

  // Experimental world-only paint stack. This patches the game's existing
  // fullscreen outline composite, so HUD/menus and the separately redrawn
  // world-space dialogue/chat text remain crisp and outside the effect.
  const STORAGE_KEY = 'hobunjiPainterlyPostprocessMode';
  const DEFAULT_MODE = 'medium'; // Used by loadMode() when no painterly preference has been saved yet.
  const MODE_TO_VALUE = Object.freeze({ off: 0, low: 1, medium: 2, high: 3 });
  const MODE_SAMPLE_COUNT = Object.freeze({ off: 0, low: 68, medium: 72, high: 76 });

  let mode = loadMode(); // Read by the settings control and shader uniforms.
  let compositeRendererSeen = false; // Standalone callers may supply a renderer without the gameplay global.
  let compositeSeenAt = 0; // Reported so mobile testing can confirm the post scene was found.
  let lastError = ''; // Shown in Settings when shader patching/attachment fails.
  const patchedMaterials = new Set(); // Updated by setMode() when the quality dropdown changes.

  let pipeline = null; // Reused low-resolution render targets/scenes; avoids per-frame GPU allocation.
  let outlineFirst = true; // Nonpersistent A/B override; the shipped order paints finished ink.
  let outlinedFrames = 0; // Mobile diagnostics: successful outline-before-paint submissions.
  let pipelineFrames = 0; // Reported by Pixel Probe to prove the screenshot-faithful stack is actually running.
  let lastPipelineSize = ''; // Reported by Pixel Probe so mobile can verify the internal preview-sized buffer.
  let lastPipelineMode = 'off'; // Reported by Pixel Probe to distinguish selected mode from the last completed paint pass.
  const SHARED_OIL_OFFSETS = Object.freeze([-10, -6.67, -3.33, 0, 3.33, 6.67, 10]); // Used by every active tier; spans the reference radius-10 neighborhood at fixed 7x7 live cost.
  const MODE_PROFILE = Object.freeze({
    low:    Object.freeze({ oilOffsets: SHARED_OIL_OFFSETS, waterRadius: 2, waterMix: 0.16, edgeStain: 1.00 }),
    medium: Object.freeze({ oilOffsets: SHARED_OIL_OFFSETS, waterRadius: 3, waterMix: 0.23, edgeStain: 1.00 }),
    high:   Object.freeze({ oilOffsets: SHARED_OIL_OFFSETS, waterRadius: 4, waterMix: 0.30, edgeStain: 1.00 }),
  });

  function normalizeMode(value) {
    return Object.prototype.hasOwnProperty.call(MODE_TO_VALUE, value) ? value : 'off';
  }

  function loadMode() {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      return stored == null ? DEFAULT_MODE : normalizeMode(stored);
    } catch (_) { return DEFAULT_MODE; }
  }

  function persistMode() {
    try { localStorage.setItem(STORAGE_KEY, mode); } catch (_) {}
  }

  function modeValue() {
    return MODE_TO_VALUE[mode] || 0;
  }

  const FULLSCREEN_VERTEX = `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = vec4(position.xy, 0.0, 1.0);
    }
  `;

  const FINAL_GLSL_HELPERS = `
    uniform float uHobunjiPaintMode;
    uniform sampler2D tHobunjiPaint;
    uniform vec2 uHobunjiPaintTexel;

    float hobunjiPaintLuma(vec3 c) {
      return dot(c, vec3(0.2126, 0.7152, 0.0722));
    }

    vec2 hobunjiPaintSafeUv(vec2 uv) {
      vec2 h = max(uHobunjiPaintTexel * 0.5, vec2(0.000001));
      return clamp(uv, h, vec2(1.0) - h);
    }

    vec3 hobunjiPaintRead(vec2 uv) {
      return texture2D(tHobunjiPaint, hobunjiPaintSafeUv(uv)).rgb;
    }

    vec3 hobunjiFinishReferenceStack(vec2 uv) {
      if (uHobunjiPaintMode < 0.5) return texture2D(tColor, uv).rgb;
      vec3 c = hobunjiPaintRead(uv);

      vec2 t = uHobunjiPaintTexel;
      vec3 tl = hobunjiPaintRead(uv + vec2(-t.x,  t.y));
      vec3 tc = hobunjiPaintRead(uv + vec2( 0.0,  t.y));
      vec3 tr = hobunjiPaintRead(uv + vec2( t.x,  t.y));
      vec3 ml = hobunjiPaintRead(uv + vec2(-t.x,  0.0));
      vec3 mr = hobunjiPaintRead(uv + vec2( t.x,  0.0));
      vec3 bl = hobunjiPaintRead(uv + vec2(-t.x, -t.y));
      vec3 bc = hobunjiPaintRead(uv + vec2( 0.0, -t.y));
      vec3 br = hobunjiPaintRead(uv + vec2( t.x, -t.y));

      float lTL = hobunjiPaintLuma(tl);
      float lTC = hobunjiPaintLuma(tc);
      float lTR = hobunjiPaintLuma(tr);
      float lML = hobunjiPaintLuma(ml);
      float lC = hobunjiPaintLuma(c);
      float lMR = hobunjiPaintLuma(mr);
      float lBL = hobunjiPaintLuma(bl);
      float lBC = hobunjiPaintLuma(bc);
      float lBR = hobunjiPaintLuma(br);

      float gx = -lTL + lTR - 2.0 * lML + 2.0 * lMR - lBL + lBR;
      float gy = -lTL - 2.0 * lTC - lTR + lBL + 2.0 * lBC + lBR;
      float edge = min(1.0, length(vec2(gx, gy)) / 1.647058824);
      float edgeMul = 1.0 - edge * 0.76;

      vec3 blur3 = (tl + tc + tr + ml + c + mr + bl + bc + br) / 9.0;
      float detail = (lC - hobunjiPaintLuma(blur3)) * 1.00;
      vec3 color = c * edgeMul + vec3(detail);
      color += c - blur3;

      // De-brown is 0.00 in the supplied reference.

      float maxc = max(color.r, max(color.g, color.b));
      float minc = min(color.r, min(color.g, color.b));
      float sat = maxc <= 0.000001 ? 0.0 : (maxc - minc) / maxc;
      float grey = dot(color, vec3(0.299, 0.587, 0.114));
      float revive = 0.80 * (1.0 - sat) * 0.90;
      color = vec3(grey) + (color - vec3(grey)) * (1.0 + revive);
      return clamp(color, 0.0, 1.0);
    }

    vec3 hobunjiPainterlyCompositeEdge(vec3 color, float edge) {
      if (uHobunjiPaintMode < 0.5) return mix(color, vec3(0.0), edge);
      return mix(color, color * 0.24, edge * 0.58);
    }
  `;

  function glslSafeUv(texelName = 'uWorkTexel') {
    return `
      vec2 safeUv(vec2 uv) {
        vec2 h = max(${texelName} * 0.5, vec2(0.000001));
        return clamp(uv, h, vec2(1.0) - h);
      }
    `;
  }

  function oilFragment(profile) {
    const calls = [];
    for (const y of profile.oilOffsets) {
      for (const x of profile.oilOffsets) {
        calls.push(`addOilSample(vec2(${x.toFixed(1)}, ${y.toFixed(1)}), sum0, sum1, sum2, count0, count1, count2);`);
      }
    }
    return `
      uniform sampler2D tSource;
      uniform vec2 uWorkTexel;
      varying vec2 vUv;
      ${glslSafeUv()}
      float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
      void addOilSample(
        vec2 pixelOffset,
        inout vec3 sum0, inout vec3 sum1, inout vec3 sum2,
        inout float count0, inout float count1, inout float count2
      ) {
        vec3 c = texture2D(tSource, safeUv(vUv + pixelOffset * uWorkTexel)).rgb;
        float bin = min(2.0, floor(clamp(luma(c), 0.0, 0.999999) * 3.0));
        if (bin < 0.5) { sum0 += c; count0 += 1.0; }
        else if (bin < 1.5) { sum1 += c; count1 += 1.0; }
        else { sum2 += c; count2 += 1.0; }
      }
      void main() {
        vec3 sum0 = vec3(0.0), sum1 = vec3(0.0), sum2 = vec3(0.0);
        float count0 = 0.0, count1 = 0.0, count2 = 0.0;
        ${calls.join('\n        ')}
        vec3 oil = sum0 / max(count0, 1.0);
        float best = count0;
        if (count1 > best) { best = count1; oil = sum1 / max(count1, 1.0); }
        if (count2 > best) { oil = sum2 / max(count2, 1.0); }
        vec3 source = texture2D(tSource, safeUv(vUv)).rgb;
        gl_FragColor = vec4(mix(source, oil, 0.27), 1.0);
      }
    `;
  }

  function horizontalWashFragment(radius) {
    const taps = [];
    for (let x = -radius; x <= radius; x++) taps.push(`sum += texture2D(tOil, safeUv(vUv + vec2(${x.toFixed(1)} * uWorkTexel.x, 0.0))).rgb;`);
    const count = radius * 2 + 1;
    return `
      uniform sampler2D tOil;
      uniform vec2 uWorkTexel;
      varying vec2 vUv;
      ${glslSafeUv()}
      void main() {
        vec3 sum = vec3(0.0);
        ${taps.join('\n        ')}
        gl_FragColor = vec4(sum / ${count.toFixed(1)}, 1.0);
      }
    `;
  }

  function verticalWashToneFragment(profile) {
    const radius = profile.waterRadius;
    const taps = [];
    for (let y = -radius; y <= radius; y++) taps.push(`sum += texture2D(tWashH, safeUv(vUv + vec2(0.0, ${y.toFixed(1)} * uWorkTexel.y))).rgb;`);
    const count = radius * 2 + 1;
    return `
      uniform sampler2D tOil;
      uniform sampler2D tWashH;
      uniform vec2 uWorkTexel;
      varying vec2 vUv;
      ${glslSafeUv()}
      void main() {
        vec3 sum = vec3(0.0);
        ${taps.join('\n        ')}
        vec3 wash = sum / ${count.toFixed(1)};
        vec3 src = texture2D(tOil, safeUv(vUv)).rgb;
        vec3 color = mix(src, wash, ${profile.waterMix.toFixed(2)});
        float diff = abs(src.r - wash.r) + abs(src.g - wash.g) + abs(src.b - wash.b);
        float edge = clamp(diff / 0.705882353, 0.0, 1.0);
        color *= 1.0 - (${profile.edgeStain.toFixed(2)} * edge) * 0.18;

        color = pow(max(color, vec3(0.0)), vec3(0.81));
        float avg = (color.r + color.g + color.b) / 3.0;
        float shadowGate = clamp((0.46 - avg) / 0.46, 0.0, 1.0);
        color = max(vec3(0.0), color - vec3(0.18 * shadowGate));
        color = clamp((color - vec3(0.5)) * 0.80 + vec3(0.5), 0.0, 1.0);

        float grey = dot(color, vec3(0.299, 0.587, 0.114));
        color = vec3(grey) + (color - vec3(grey)) * 0.68;

        vec3 paletteBase = color; // Used to preserve tan/ochre surfaces from the yellow-green palette correction.
        float paletteMax = max(color.r, max(color.g, color.b)); // Used by vividness gating below.
        float paletteMin = min(color.r, min(color.g, color.b)); // Used by vividness gating below.
        float paletteChroma = paletteMax - paletteMin; // Used to distinguish saturated weaving from muted tan/brown surfaces.
        float blueDeficit = clamp((min(color.r, color.g) - color.b) * 2.5, 0.0, 1.0); // Used to find yellow/green paint families.
        float greenLead = smoothstep(-0.015, 0.075, color.g - color.r); // Used to reject red-led tan/ochre while retaining yellow-green weaving.
        float vividGate = smoothstep(0.085, 0.22, paletteChroma); // Used to keep strong blue suppression off low-chroma tans.
        float yellowGreenGate = blueDeficit * greenLead * vividGate; // Used by yellow lift and blue suppression only.

        color.r += 0.08 * yellowGreenGate * 0.75;
        color.g += 0.08 * yellowGreenGate;
        color.b -= 0.67 * yellowGreenGate;

        // Softly restore the pre-palette hue where a warm surface has a blue
        // deficit but does not qualify as saturated yellow-green. This keeps
        // tan/khaki paint from drifting toward mustard without dulling the
        // intended yellow-green weaving accents.
        float tanProtection = blueDeficit * (1.0 - greenLead * vividGate); // Used to blend muted warm colors back toward paletteBase.
        color = mix(color, paletteBase, tanProtection * 0.86);

        // Teal shadows are 0.00 in the supplied reference.

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `;
  }

  // ── WebGPURenderer (js/renderer-backend.js): the three passes in TSL ──
  // Same uniforms names and math as the GLSL above. Inputs are render
  // targets, sampled in texture space (V flipped, js/outline-composite-material.js);
  // every tap pattern is symmetric, so offsets need no flip.
  function nodeTextureSlot(THREE, initial) {
    const placeholder = initial || new THREE.RenderTarget(1, 1).texture;
    const node = THREE.TSL.texture(placeholder);
    return { node, get value() { return node.value === placeholder && !initial ? null : node.value; }, set value(v) { if (v) node.value = v; } };
  }
  function nodeSafeSampler(THREE, slot, texel) {
    const { uv, vec2, max, clamp } = THREE.TSL;
    const coord = vec2(uv().x, uv().y.oneMinus());
    const h = max(texel.mul(0.5), vec2(0.000001));
    return offset => slot.node.sample(clamp(offset ? coord.add(offset) : coord, h, vec2(1).sub(h))).rgb;
  }
  const nodeFragments = {
    oil(THREE, u, profile) {
      const { Fn, vec2, vec3, vec4, dot, floor, clamp, min, max, step, mix, float, select } = THREE.TSL;
      return Fn(() => {
        const read = nodeSafeSampler(THREE, u.tSource, u.uWorkTexel);
        const sums = [vec3(0).toVar(), vec3(0).toVar(), vec3(0).toVar()];
        const counts = [float(0).toVar(), float(0).toVar(), float(0).toVar()];
        for (const y of profile.oilOffsets) for (const x of profile.oilOffsets) {
          const c = read(vec2(x, y).mul(u.uWorkTexel)).toVar();
          const bin = min(2, floor(clamp(dot(c, vec3(0.2126, 0.7152, 0.0722)), 0, 0.999999).mul(3))).toVar();
          const w0 = float(1).sub(step(0.5, bin)), w2 = step(1.5, bin), w1 = float(1).sub(w0).sub(w2);
          [w0, w1, w2].forEach((w, i) => { sums[i].addAssign(c.mul(w)); counts[i].addAssign(w); });
        }
        const oil = sums[0].div(max(counts[0], 1)).toVar(), best = counts[0].toVar();
        oil.assign(select(counts[1].greaterThan(best), sums[1].div(max(counts[1], 1)), oil));
        best.assign(max(best, counts[1]));
        oil.assign(select(counts[2].greaterThan(best), sums[2].div(max(counts[2], 1)), oil));
        return vec4(mix(read(null), oil, 0.27), 1);
      })();
    },
    washH(THREE, u, radius) {
      const { Fn, vec2, vec3, vec4 } = THREE.TSL;
      return Fn(() => {
        const read = nodeSafeSampler(THREE, u.tOil, u.uWorkTexel);
        let sum = vec3(0);
        for (let x = -radius; x <= radius; x++) sum = sum.add(read(vec2(u.uWorkTexel.x.mul(x), 0)));
        return vec4(sum.div(radius * 2 + 1), 1);
      })();
    },
    tone(THREE, u, profile) {
      const { Fn, vec2, vec3, vec4, abs, clamp, pow, max, min, dot, mix, smoothstep, float } = THREE.TSL;
      const radius = profile.waterRadius;
      return Fn(() => {
        const readWash = nodeSafeSampler(THREE, u.tWashH, u.uWorkTexel);
        let sum = vec3(0);
        for (let y = -radius; y <= radius; y++) sum = sum.add(readWash(vec2(0, u.uWorkTexel.y.mul(y))));
        const wash = sum.div(radius * 2 + 1).toVar();
        const src = nodeSafeSampler(THREE, u.tOil, u.uWorkTexel)(null).toVar();
        const color = mix(src, wash, profile.waterMix).toVar();
        const diff = abs(src.r.sub(wash.r)).add(abs(src.g.sub(wash.g))).add(abs(src.b.sub(wash.b)));
        const edge = clamp(diff.div(0.705882353), 0, 1);
        color.mulAssign(float(1).sub(edge.mul(profile.edgeStain).mul(0.18)));
        color.assign(pow(max(color, vec3(0)), vec3(0.81)));
        const avg = color.r.add(color.g).add(color.b).div(3);
        const shadowGate = clamp(float(0.46).sub(avg).div(0.46), 0, 1);
        color.assign(max(vec3(0), color.sub(vec3(shadowGate.mul(0.18)))));
        color.assign(clamp(color.sub(0.5).mul(0.8).add(0.5), 0, 1));
        const grey = vec3(dot(color, vec3(0.299, 0.587, 0.114))).toVar();
        color.assign(grey.add(color.sub(grey).mul(0.68)));
        const paletteBase = color.toVar();
        const paletteChroma = max(color.r, max(color.g, color.b)).sub(min(color.r, min(color.g, color.b)));
        const blueDeficit = clamp(min(color.r, color.g).sub(color.b).mul(2.5), 0, 1).toVar();
        const greenLead = smoothstep(-0.015, 0.075, color.g.sub(color.r)).toVar();
        const vividGate = smoothstep(0.085, 0.22, paletteChroma).toVar();
        const yellowGreenGate = blueDeficit.mul(greenLead).mul(vividGate).toVar();
        color.assign(color.add(vec3(yellowGreenGate.mul(0.08 * 0.75), yellowGreenGate.mul(0.08), yellowGreenGate.mul(-0.67))));
        const tanProtection = blueDeficit.mul(float(1).sub(greenLead.mul(vividGate)));
        color.assign(mix(color, paletteBase, tanProtection.mul(0.86)));
        return vec4(clamp(color, 0, 1), 1);
      })();
    },
  };

  function makeFullscreenPass(THREE, fragmentShader, uniforms, nodeFragment = null) {
    if (nodeFragment && window.HobunjiNodePorts?.enabled()) {
      const { uniform, vec4, positionGeometry } = THREE.TSL;
      const u = {};
      for (const [name, slot] of Object.entries(uniforms)) u[name] = name.startsWith('t') ? nodeTextureSlot(THREE, slot.value) : uniform(slot.value);
      const material = new THREE.NodeMaterial();
      Object.assign(material, { depthTest: false, depthWrite: false, fog: false, lights: false });
      material.uniforms = u;
      material.vertexNode = vec4(positionGeometry.xy, 0, 1);
      material.fragmentNode = nodeFragment(u);
      const scene = new THREE.Scene();
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
      scene.add(mesh);
      return { scene, camera, mesh, material };
    }
    const material = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: FULLSCREEN_VERTEX,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
    });
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    scene.add(mesh);
    return { scene, camera, mesh, material };
  }

  function ensurePipeline() {
    if (pipeline) return pipeline;
    const THREE = window.THREE;
    if (!THREE?.WebGLRenderTarget || !THREE?.ShaderMaterial) {
      lastError = 'Paint pipeline could not find THREE render-target/shader APIs.';
      updateStatus();
      return null;
    }

    const makeTarget = () => {
      const target = new THREE.WebGLRenderTarget(1, 1, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        stencilBuffer: false,
      });
      target.texture.generateMipmaps = false;
      return target;
    };

    pipeline = {
      oilRT: makeTarget(),
      washHRT: makeTarget(),
      toneRT: makeTarget(),
      profiles: Object.create(null),
      width: 1,
      height: 1,
    };
    return pipeline;
  }

  function ensureProfilePasses(modeName) {
    const p = pipeline;
    if (!p) return null;
    if (p.profiles[modeName]) return p.profiles[modeName];
    const THREE = window.THREE;
    const profile = MODE_PROFILE[modeName];
    if (!profile) return null;

    const oil = makeFullscreenPass(THREE, oilFragment(profile), {
      tSource: { value: null },
      uWorkTexel: { value: new THREE.Vector2(1, 1) },
    }, u => nodeFragments.oil(THREE, u, profile));
    const washH = makeFullscreenPass(THREE, horizontalWashFragment(profile.waterRadius), {
      tOil: { value: p.oilRT.texture },
      uWorkTexel: { value: new THREE.Vector2(1, 1) },
    }, u => nodeFragments.washH(THREE, u, profile.waterRadius));
    const tone = makeFullscreenPass(THREE, verticalWashToneFragment(profile), {
      tOil: { value: p.oilRT.texture },
      tWashH: { value: p.washHRT.texture },
      uWorkTexel: { value: new THREE.Vector2(1, 1) },
    }, u => nodeFragments.tone(THREE, u, profile));
    p.profiles[modeName] = { oil, washH, tone };
    return p.profiles[modeName];
  }

  function sourceDimensions(renderer, texture) {
    const image = texture?.image;
    let width = Number(image?.width) || 0;
    let height = Number(image?.height) || 0;
    if ((!width || !height) && renderer?.getDrawingBufferSize && window.THREE?.Vector2) {
      const size = renderer.getDrawingBufferSize(new window.THREE.Vector2());
      width = Number(size?.x) || width;
      height = Number(size?.y) || height;
    }
    return { width: Math.max(1, width || 1), height: Math.max(1, height || 1) };
  }

  function pipelineSize(renderer, texture) {
    const srcSize = sourceDimensions(renderer, texture);
    return {
      width: srcSize.width,
      height: srcSize.height,
    };
  }

  // GPU timing for the three full-screen passes, so a Pixel Probe report shows their real GPU cost (CPU timers cannot).
  // Uses EXT_disjoint_timer_query_webgl2 when the browser exposes it; sampled on every 4th frame; results are polled
  // asynchronously so it never stalls the pipeline. Reported as an EMA and a max in snapshot().
  const gpuTimer = { gl: null, ext: null, supported: null, pending: [], samples: 0, disjoint: 0, ema: { oil: 0, washH: 0, tone: 0 }, max: { oil: 0, washH: 0, tone: 0 } };
  function gpuTimerInit(renderer) {
    if (gpuTimer.supported !== null) return gpuTimer.supported;
    try {
      const gl = renderer.getContext?.();
      const ext = gl?.getExtension?.('EXT_disjoint_timer_query_webgl2');
      gpuTimer.supported = !!(gl && ext && typeof gl.createQuery === 'function');
      if (gpuTimer.supported) { gpuTimer.gl = gl; gpuTimer.ext = ext; }
    } catch (_) { gpuTimer.supported = false; }
    return gpuTimer.supported;
  }
  function gpuTimerPoll() {
    const { gl, ext, pending } = gpuTimer;
    if (!gl || !pending.length) return;
    let disjoint = false;
    try { disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT); } catch (_) { gpuTimer.supported = false; return; }
    while (pending.length) {
      const entry = pending[0];
      if (!gl.getQueryParameter(entry.query, gl.QUERY_RESULT_AVAILABLE)) break;
      pending.shift();
      if (disjoint) gpuTimer.disjoint++;
      else {
        const ms = gl.getQueryParameter(entry.query, gl.QUERY_RESULT) / 1e6;
        gpuTimer.ema[entry.name] = gpuTimer.samples ? gpuTimer.ema[entry.name] * 0.8 + ms * 0.2 : ms;
        gpuTimer.max[entry.name] = Math.max(gpuTimer.max[entry.name], ms);
        if (entry.name === 'tone') gpuTimer.samples++;
      }
      gl.deleteQuery(entry.query);
    }
  }
  function timedPass(name, sample, run) {
    if (!sample) { run(); return; }
    const { gl, ext } = gpuTimer;
    let query = null;
    try { query = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, query); }
    catch (_) { gpuTimer.supported = false; query = null; } // Timing must never be able to break the painterly passes.
    try { run(); }
    finally {
      if (query) {
        try { gl.endQuery(ext.TIME_ELAPSED_EXT); gpuTimer.pending.push({ name, query }); }
        catch (_) { gpuTimer.supported = false; }
      }
    }
  }

  // The tone target is dead until the final tone pass; oil consumes the
  // outlined source before tone overwrites it. No extra target or world draw.
  function renderOutlinedSource(renderer, p, material, scene, camera, sourceTexture) {
    const u = material.uniforms;
    const oldMode = u.uHobunjiPaintMode.value;
    const oldPaint = u.tHobunjiPaint.value;
    try {
      u.uHobunjiPaintMode.value = 0;
      // Even samplers in disabled GLSL branches must not alias the bound FBO.
      u.tHobunjiPaint.value = sourceTexture;
      renderer.setRenderTarget(p.toneRT);
      renderer.render(scene, camera);
    } finally {
      u.uHobunjiPaintMode.value = oldMode;
      u.tHobunjiPaint.value = oldPaint;
    }
    return p.toneRT.texture;
  }

  function runReferencePipeline(renderer, compositeMaterial, scene, camera) {
    if (mode === 'off') return null;
    const p = ensurePipeline();
    if (!p) return null;
    const passes = ensureProfilePasses(mode);
    const profile = MODE_PROFILE[mode];
    const sourceTexture = compositeMaterial?.uniforms?.tColor?.value;
    if (!passes || !profile || !sourceTexture) return null;

    const size = pipelineSize(renderer, sourceTexture);
    if (p.width !== size.width || p.height !== size.height) {
      p.width = size.width;
      p.height = size.height;
      p.oilRT.setSize(size.width, size.height);
      p.washHRT.setSize(size.width, size.height);
      p.toneRT.setSize(size.width, size.height);
    }

    const texelX = 1 / size.width;
    const texelY = 1 / size.height;
    const u = compositeMaterial.uniforms;
    // Shell outlines are already in tColor; none/off need no precomposite.
    const precompose = outlineFirst && (Number(u.uDepthOutlinesOn?.value) > 0.5
      || (Number(u.uSeamOutlinesOn.value) > 0.5 && window.OutlineRenderPerformance?.nonShellOutlinesSuppressed !== true));
    passes.oil.material.uniforms.tSource.value = sourceTexture;
    passes.oil.material.uniforms.uWorkTexel.value.set(texelX, texelY);
    passes.washH.material.uniforms.uWorkTexel.value.set(texelX, texelY);
    passes.tone.material.uniforms.uWorkTexel.value.set(texelX, texelY);

    const previousTarget = renderer.getRenderTarget?.() || null;
    const previousAutoClear = renderer.autoClear;
    const timing = gpuTimerInit(renderer);
    if (timing) gpuTimerPoll();
    // Render A/B owns elapsed-time queries during its frame/per-pass windows.
    // Starting another query here would end or corrupt its active GL query.
    const sample = timing && gpuTimer.supported && !window.RenderABBenchmark?.isRunning?.()
      && pipelineFrames % 4 === 0 && gpuTimer.pending.length < 12; // Bounded outstanding queries.
    try {
      renderer.autoClear = true;
      if (precompose) {
        // Offscreen: the existing canvas-only world-text hook waits for presentation.
        passes.oil.material.uniforms.tSource.value = renderOutlinedSource(renderer, p, compositeMaterial, scene, camera, sourceTexture);
      }
      renderer.setRenderTarget(p.oilRT);
      renderer.clear?.(true, false, false);
      timedPass('oil', sample, () => renderer.render(passes.oil.scene, passes.oil.camera));

      renderer.setRenderTarget(p.washHRT);
      renderer.clear?.(true, false, false);
      timedPass('washH', sample, () => renderer.render(passes.washH.scene, passes.washH.camera));

      renderer.setRenderTarget(p.toneRT);
      renderer.clear?.(true, false, false);
      timedPass('tone', sample, () => renderer.render(passes.tone.scene, passes.tone.camera));
    } finally {
      renderer.autoClear = previousAutoClear;
      renderer.setRenderTarget(previousTarget);
    }

    compositeMaterial.uniforms.tHobunjiPaint.value = p.toneRT.texture;
    compositeMaterial.uniforms.uHobunjiPaintTexel.value.set(texelX, texelY);
    pipelineFrames += 1;
    if (precompose || compositeMaterial.userData?.hobunjiScreenInkBeforeAtmosphere === true) outlinedFrames += 1;
    lastPipelineMode = mode;
    const reportedSize = `${size.width}x${size.height}`; // Refresh Settings after a completed first pass or resize.
    if (lastPipelineSize !== reportedSize) {
      lastPipelineSize = reportedSize;
      updateStatus();
    }
    return precompose;
  }

  function patchCompositeMaterial(material) {
    if (!material) return false;
    if (material.userData?.hobunjiPainterlyNode && material.uniforms?.uHobunjiPaintMode) { // TSL composite: the finish is built in.
      if (!patchedMaterials.has(material)) {
        material.uniforms.uHobunjiPaintMode.value = modeValue();
        patchedMaterials.add(material);
        compositeSeenAt = performance.now();
        lastError = '';
        updateStatus();
      }
      return true;
    }
    if (material.userData?.hobunjiPainterlyPatched) {
      patchedMaterials.add(material);
      return true;
    }

    const source = String(material.fragmentShader || '');
    const colorLine = 'vec3 color = texture2D(tColor, vUv).rgb;';
    const varyingLine = 'varying vec2 vUv;';
    const feyCompositeLine = 'gl_FragColor = vec4(feyBlur(mix(color, vec3(0.0), edge)), 1.0);';
    const hasFey=source.includes(feyCompositeLine); // Keep old tool preview materials compatible.
    const finalCompositeLine = hasFey?feyCompositeLine:'gl_FragColor = vec4(mix(color, vec3(0.0), edge), 1.0);';
    if (!source.includes(colorLine) || !source.includes(varyingLine) || !source.includes(finalCompositeLine)) {
      lastError = 'Paint shader patch skipped: outline composite signature changed.';
      updateStatus();
      return false;
    }

    const THREE = window.THREE;
    material.uniforms.uHobunjiPaintMode = { value: modeValue() };
    material.uniforms.tHobunjiPaint = { value: material.uniforms.tColor.value };
    material.uniforms.uHobunjiPaintTexel = { value: new THREE.Vector2(1, 1) };
    material.fragmentShader = source
      .replace(varyingLine, `${varyingLine}\n${FINAL_GLSL_HELPERS}`)
      .replace(colorLine, 'vec3 color = hobunjiFinishReferenceStack(vUv);')
      .replace(finalCompositeLine, hasFey?'gl_FragColor = vec4(feyBlur(hobunjiPainterlyCompositeEdge(color, edge)), 1.0);':'gl_FragColor = vec4(hobunjiPainterlyCompositeEdge(color, edge), 1.0);');

    material.userData ||= {};
    material.userData.hobunjiPainterlyPatched = true;
    material.needsUpdate = true;
    patchedMaterials.add(material);
    compositeSeenAt = performance.now();
    lastError = '';
    updateStatus();
    return true;
  }

  function setMode(nextMode) {
    mode = normalizeMode(nextMode);
    persistMode();
    const value = modeValue();
    for (const material of patchedMaterials) {
      if (material?.uniforms?.uHobunjiPaintMode) material.uniforms.uHobunjiPaintMode.value = value;
    }
    const select = document.getElementById('settingPainterlyPostprocess');
    if (select && select.value !== mode) select.value = mode;
    updateStatus();
  }

  function outlinesEnabled() {
    try {
      const value = window.WorldRenderPipeline?.outlinesEnabled; // The world pass reads the same live setting.
      return typeof value === 'boolean' ? value : null;
    } catch (_) {
      return null;
    }
  }

  function hasGameplayRenderer() {
    return compositeRendererSeen || !!window.__hobunjiGameRenderer;
  }

  function statusText() {
    if (lastError) return `Paint filter error: ${lastError}`;
    if (mode === 'off') return 'Off — no extra texture samples are executed.';
    if (outlinesEnabled() === false) return `${mode} selected. Enable Outlines to apply the paint filter.`;
    if (!hasGameplayRenderer()) return `${mode} selected — waiting for the gameplay renderer.`;
    if (!patchedMaterials.size) return `${mode} selected — waiting for the outline composite's first frame.`;
    return `${mode[0].toUpperCase() + mode.slice(1)} active — full-res radius-10/3-bin oil @ .27; watercolor=${MODE_PROFILE[mode]?.waterRadius || 0}px/${MODE_PROFILE[mode]?.waterMix?.toFixed(2) || '0'} mix, stain=1.00; internal=${lastPipelineSize || 'waiting'}; HUD/dialogue stay crisp.`;
  }

  function updateStatus() {
    const status = document.getElementById('painterlyPostprocessStatus');
    if (!status) return;
    const text = statusText(); // Avoid publishing the same status again on successive draws.
    if (status.textContent !== text) status.textContent = text;
  }

  function bindOutlineStatus() {
    const outlineInput = document.getElementById('settingOutlines'); // Refreshes the visible warning when the shared outline composite is toggled.
    if (!outlineInput || outlineInput.dataset.hobunjiPainterlyStatusBound === '1') return false;
    outlineInput.dataset.hobunjiPainterlyStatusBound = '1';
    outlineInput.addEventListener('change', () => setTimeout(updateStatus, 0));
    return true;
  }

  function bindSettingsControl() {
    const select = document.getElementById('settingPainterlyPostprocess');
    if (!select || select.dataset.hobunjiPainterlyBound === '1') return false;
    select.dataset.hobunjiPainterlyBound = '1';
    select.value = mode;
    select.addEventListener('change', () => setMode(select.value));
    updateStatus();
    return true;
  }

  function renderComposite(renderer, material, scene, camera) {
    compositeRendererSeen = true;
    if (!patchCompositeMaterial(material) || mode === 'off') return renderer.render(scene, camera);

    const precomposed = runReferencePipeline(renderer, material, scene, camera); // Signals which ink is already baked into the paint source.
    const uniforms = material.uniforms; // Restored after presenting the finished image, including when the draw throws.
    if (precomposed == null) {
      const selected = uniforms.uHobunjiPaintMode.value; // A missing input presents the unfiltered world for this draw.
      try {
        uniforms.uHobunjiPaintMode.value = 0;
        return renderer.render(scene, camera);
      } finally {
        uniforms.uHobunjiPaintMode.value = selected;
      }
    }
    if (!precomposed) return renderer.render(scene, camera);

    const depth = uniforms.uDepthOutlinesOn?.value; // Precomposed ink should appear exactly once.
    const seam = uniforms.uSeamOutlinesOn.value; // The next composite still reads the caller's seam setting.
    try {
      if (uniforms.uDepthOutlinesOn) uniforms.uDepthOutlinesOn.value = 0;
      uniforms.uSeamOutlinesOn.value = 0;
      return renderer.render(scene, camera);
    } finally {
      if (uniforms.uDepthOutlinesOn) uniforms.uDepthOutlinesOn.value = depth;
      uniforms.uSeamOutlinesOn.value = seam;
    }
  }

  window.PainterlyPostprocess = {
    setMode,
    renderComposite,
    getMode: () => mode,
    getOutlineFirst: () => outlineFirst,
    setOutlineFirst: enabled => { outlineFirst = enabled !== false; }, // Render A/B only; not a saved setting.
    snapshot: () => ({
      latestChange: 'Authored and generated ink share the painterly finish; atmospheric frames bake screen ink before darkness and mist, without drawing it twice.',
      outlineFirst,
      outlinedFrames,
      mode,
      sampleCount: MODE_SAMPLE_COUNT[mode],
      internalSize: lastPipelineSize || null,
      pipelineFrames,
      pipelineMode: lastPipelineMode,
      gpuTiming: { supported: gpuTimer.supported, samples: gpuTimer.samples, disjoint: gpuTimer.disjoint, pending: gpuTimer.pending.length,
        emaMs: { ...gpuTimer.ema }, maxMs: { ...gpuTimer.max } }, // Real GPU milliseconds per painterly pass when the browser exposes timer queries.
      referenceSettings: `oil 10/3/.27 all tiers; watercolor ${MODE_PROFILE[mode]?.waterRadius || 0}/${MODE_PROFILE[mode]?.waterMix?.toFixed(2) || '0'}/1.00/0; gamma .81; crush .18; contrast .80; saturation .68; yellow .08 + blue .67 on vivid yellow-green gate only; tan protection .86; teal 0; deblur 1; debrown 0; revive .80; edge .76; detail 1.00; grain 0`,
      rendererAttached: hasGameplayRenderer(),
      compositePatched: patchedMaterials.size > 0,
      compositeSeenAt,
      outlinesEnabled: outlinesEnabled(),
      lastError: lastError || null,
    }),
  };

  bindSettingsControl();
  bindOutlineStatus();
})();
