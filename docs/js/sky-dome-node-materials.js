// TSL (node material) versions of js/sky-dome.js's GLSL sky shaders, for
// WebGPURenderer (?renderer=webgpu, js/renderer-backend.js), which runs only
// node materials. sky-dome.js calls these instead of building its
// ShaderMaterials when HobunjiRenderer.nodeMaterials is true. Each material
// keeps the GLSL version's `uniforms` object and names (sky-dome.js writes
// `material.uniforms.X.value` every frame), and the math follows the GLSL
// line for line: keep the two in step.
//
// Differences from the GLSL:
// - gl_FragCoord → screenUV, which three keeps top-left-origin on both of
//   WebGPURenderer's backends, so NDC y is 1 - 2v.
// - viewMatrix transpose → cameraWorldMatrix's rotation (same thing for an
//   unscaled camera).
// - mod(x + 0.5, 1) → fract(x + 0.5): equal for every x, and avoids WGSL's
//   truncating float `%`.
// - The sky-layer depth override (setSkyLayerDepth's onBeforeCompile) becomes
//   a vertexNode; WebGPU's NDC depth is [0, 1], so the [-1, 1] slot is
//   remapped. Celestial sprites keep their real depth (radius 197, still
//   behind every cloud shell).
(() => {
  'use strict';
  if (window.SkyDomeNodeMaterials) return;

  const TAU = 6.28318530718;
  const PI = 3.14159265359;

  function enabled(THREE) {
    return !!(THREE?.TSL && window.HobunjiRenderer?.nodeMaterials);
  }

  function screenSkyUniforms(THREE) {
    const { uniform } = THREE.TSL;
    return {
      uSkyResolution: uniform(new THREE.Vector2(1, 1)), // Kept for sky-dome.js's per-frame sync; screenUV needs no resolution.
      uSkyProjectionScale: uniform(new THREE.Vector2(1, 1)),
      uSkyCenterU: uniform(0),
    };
  }

  // hobunjiWrapSigned / hobunjiSkyUvFromScreen (SCREEN_SKY_UV_GLSL in sky-dome.js).
  const wrapSigned = (TSL, value) => TSL.fract(value.add(0.5)).sub(0.5);
  function skyUvFromScreen(THREE, u) {
    const { screenUV, vec2, vec3, vec4, max, abs, normalize, cameraWorldMatrix, atan, asin, clamp } = THREE.TSL;
    const ndc = vec2(screenUV.x.mul(2).sub(1), screenUV.y.mul(-2).add(1));
    const projectionScale = max(abs(u.uSkyProjectionScale), vec2(0.000001));
    const viewDir = normalize(vec3(ndc.x.div(projectionScale.x), ndc.y.div(projectionScale.y), -1));
    const worldDir = normalize(cameraWorldMatrix.mul(vec4(viewDir, 0)).xyz).toVar();
    const rawU = atan(worldDir.z, worldDir.x.negate()).div(TAU);
    const skyU = u.uSkyCenterU.add(wrapSigned(THREE.TSL, rawU.sub(u.uSkyCenterU)));
    const skyV = asin(clamp(worldDir.y, -1, 1)).div(PI).add(0.5);
    return vec2(skyU, clamp(skyV, 0, 1)).toVar();
  }

  function baseMaterial(THREE, name, options) {
    const material = new THREE.NodeMaterial();
    material.name = name;
    Object.assign(material, { side: THREE.BackSide, fog: false, lights: false }, options);
    return material;
  }

  function sky(THREE) {
    const { Fn, If, uniform, vec2, vec3, vec4, fract, floor, dot, step, smoothstep, length, mix, sin, mod } = THREE.TSL;
    const material = baseMaterial(THREE, 'hobunji_sky_dome', { depthTest: false, depthWrite: false, transparent: false });
    const u = material.uniforms = {
      ...screenSkyUniforms(THREE),
      uTop: uniform(new THREE.Color(0x203b67)),
      uMid: uniform(new THREE.Color(0x5f8fb8)),
      uBottom: uniform(new THREE.Color(0x8b776b)),
      uNight: uniform(0),
      uStars: uniform(0),
    };
    const hash12 = p => {
      const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar();
      p3.addAssign(dot(p3, p3.yzx.add(33.33)));
      return fract(p3.x.add(p3.y).mul(p3.z));
    };
    const starField = uv => {
      const cell = vec2(uv.x.mul(190), uv.y.mul(108));
      const rawId = floor(cell);
      const gv = fract(cell).sub(0.5);
      // Second mod sees a non-negative value, so even a truncating mod agrees with GLSL here.
      const id = vec2(mod(mod(rawId.x, 190).add(190), 190), rawId.y).toVar();
      const rnd = hash12(id).toVar();
      const mask = step(0.9785, rnd);
      const jitter = vec2(hash12(id.add(13.1)), hash12(id.add(37.4))).sub(0.5).mul(0.34);
      const d = length(gv.add(jitter));
      const core = smoothstep(0.042, 0, d);
      const halo = smoothstep(0.17, 0, d).mul(0.38);
      const twinkle = sin(fract(uv.x).mul(67).add(uv.y).add(rnd).mul(TAU)).mul(0.18).add(0.82);
      const tint = mix(vec3(0.92, 0.96, 1), vec3(1, 0.96, 0.9), hash12(id.add(17.2)));
      return tint.mul(mask).mul(core.add(halo)).mul(twinkle).mul(smoothstep(0.18, 0.34, uv.y));
    };
    material.fragmentNode = Fn(() => {
      const skyUv = skyUvFromScreen(THREE, u);
      const upper = smoothstep(0.48, 0.92, skyUv.y);
      const lower = smoothstep(0.16, 0.53, skyUv.y).oneMinus();
      const day = mix(mix(u.uMid, u.uTop, upper), u.uBottom, lower.mul(0.62));
      const night = mix(vec3(0.018, 0.025, 0.075), vec3(0.035, 0.055, 0.13), smoothstep(0.2, 0.85, skyUv.y));
      const rgb = mix(day, night, u.uNight).toVar();
      If(u.uStars.greaterThan(0), () => { rgb.addAssign(starField(skyUv).mul(u.uStars)); }); // Uniform branch: daytime skips the star hash.
      return vec4(rgb, 1);
    })();
    return material;
  }

  function cloudSampleUv(THREE, skyUv, offset, delta) {
    const { vec2, clamp } = THREE.TSL;
    return delta
      ? vec2(skyUv.x.add(offset.x).add(delta.x), clamp(skyUv.y.add(offset.y).add(delta.y), 0, 1))
      : vec2(skyUv.x.add(offset.x), clamp(skyUv.y.add(offset.y), 0, 1));
  }

  function cloud(THREE, map) {
    const { Fn, If, Discard, uniform, texture, vec3, vec4, abs, max, cos, sqrt, smoothstep } = THREE.TSL;
    const material = baseMaterial(THREE, 'hobunji_cloud_shell', { transparent: true, depthTest: true, depthWrite: false });
    const u = material.uniforms = {
      ...screenSkyUniforms(THREE),
      uMap: texture(map), // A TextureNode: `.value` is the texture, as on the ShaderMaterial uniform.
      uOffset: uniform(new THREE.Vector2()),
      uBrightness: uniform(1), uOpacity: uniform(1),
      uSunUV: uniform(new THREE.Vector2()), uSunLight: uniform(0),
      uMoonUV: uniform(new THREE.Vector2()), uMoonLight: uniform(0),
    };
    const skyDist = (a, b) => {
      const lat = abs(a.y.sub(0.5)).mul(3.14159265);
      const dx = abs(wrapSigned(THREE.TSL, a.x.sub(b.x))).mul(max(0.22, cos(lat)));
      const dy = a.y.sub(b.y);
      return sqrt(dx.mul(dx).add(dy.mul(dy)));
    };
    material.fragmentNode = Fn(() => {
      const skyUv = skyUvFromScreen(THREE, u);
      const tex = u.uMap.sample(cloudSampleUv(THREE, skyUv, u.uOffset)).toVar();
      If(tex.a.lessThan(0.004), () => { Discard(); });
      const sun = smoothstep(0.018, 0.16, skyDist(skyUv, u.uSunUV)).oneMinus();
      const moon = smoothstep(0.015, 0.13, skyDist(skyUv, u.uMoonUV)).oneMinus();
      const rgb = tex.rgb.mul(u.uBrightness)
        .add(vec3(1, 0.78, 0.43).mul(sun).mul(u.uSunLight).mul(max(tex.a, 0.34)))
        .add(vec3(0.58, 0.72, 1).mul(moon).mul(u.uMoonLight).mul(max(tex.a, 0.3)));
      return vec4(rgb, tex.a.mul(u.uOpacity));
    })();
    return material;
  }

  function depthMaskBase(THREE) {
    return baseMaterial(THREE, 'hobunji_cloud_depth_mask', {
      colorWrite: false, depthTest: true, depthWrite: true, blending: THREE.NoBlending,
    });
  }

  // Pre-eroded single-channel mask (sky-dome.js buildErodedCloudMaskTexture).
  function erodedDepthMask(THREE, maskTexture, cutoff) {
    const { Fn, If, Discard, uniform, texture, vec4 } = THREE.TSL;
    const material = depthMaskBase(THREE);
    const u = material.uniforms = {
      ...screenSkyUniforms(THREE),
      uMask: texture(maskTexture),
      uOffset: uniform(new THREE.Vector2()),
      uCutoff: uniform(cutoff),
    };
    material.fragmentNode = Fn(() => {
      const skyUv = skyUvFromScreen(THREE, u);
      If(u.uMask.sample(cloudSampleUv(THREE, skyUv, u.uOffset)).r.lessThan(u.uCutoff), () => { Discard(); });
      return vec4(0);
    })();
    return material;
  }

  // Nine-tap erosion fallback (sky-dome.js makeCloudDepthMaskMaterial).
  function depthMask(THREE, map, texelSize, erodePx, cutoff) {
    const { Fn, If, Discard, uniform, texture, vec2, vec4, min } = THREE.TSL;
    const material = depthMaskBase(THREE);
    const u = material.uniforms = {
      ...screenSkyUniforms(THREE),
      uMap: texture(map),
      uOffset: uniform(new THREE.Vector2()),
      uTexel: uniform(texelSize),
      uErodePx: uniform(erodePx),
      uCutoff: uniform(cutoff),
    };
    material.fragmentNode = Fn(() => {
      const skyUv = skyUvFromScreen(THREE, u);
      const d = u.uTexel.mul(u.uErodePx).toVar();
      const tap = (x, y) => u.uMap.sample(cloudSampleUv(THREE, skyUv, u.uOffset, vec2(d.x.mul(x), d.y.mul(y)))).a;
      const a = min(min(min(tap(0, 0), tap(1, 0)), min(tap(-1, 0), tap(0, 1))),
        min(min(tap(0, -1), tap(1, 1)), min(min(tap(-1, 1), tap(1, -1)), tap(-1, -1))));
      If(a.lessThan(u.uCutoff), () => { Discard(); });
      return vec4(0);
    })();
    return material;
  }

  // setSkyLayerDepth for node materials: clip z = w * depth, where depth is the
  // WebGL [-1, 1] NDC slot sky-dome.js picks; remapped for WebGPU's [0, 1].
  function setLayerDepth(THREE, material, depthNdc) {
    const { Fn, vec4, modelViewProjection } = THREE.TSL;
    material.vertexNode = Fn(builder => {
      const zeroToOne = builder.renderer?.coordinateSystem === THREE.WebGPUCoordinateSystem;
      const clip = modelViewProjection.toVar();
      return vec4(clip.xy, clip.w.mul(zeroToOne ? (depthNdc + 1) / 2 : depthNdc), clip.w);
    })();
    material.needsUpdate = true;
  }

  window.SkyDomeNodeMaterials = { enabled, sky, cloud, erodedDepthMask, depthMask, setLayerDepth };
})();
