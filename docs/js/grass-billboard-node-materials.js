// TSL (node material) versions of js/vegetation-crop-rendering.js's grass
// billboard shaders, for WebGPURenderer (?renderer=webgpu,
// js/renderer-backend.js), which runs only node materials.
// vegetation-crop-rendering.js builds these instead of its ShaderMaterials when
// HobunjiRenderer.nodeMaterials is true. They keep the GLSL `uniforms` names
// (game.js and seasonal-vegetation-tint.js write `.uniforms.X.value`), and
// the decorative grass and the farm weeds share one uniforms object, as in
// GLSL. Keep the math in step with _grassBillVert/_grassBillFrag.
//
// Differences from the GLSL:
// - The sway runs in positionNode, after three's own instancing. The world-space
//   sway offset goes back through modelWorldMatrixInverse, and the instance
//   origin (seed and LOD distance) comes from the same instanceMatrix attribute
//   three instances with.
// - A blade thinned out by distance collapses to its origin (zero-area
//   triangles, never rasterised) instead of being moved past the far plane.
// - Fog is three's scene fog per fragment (material.fog), not a per-vertex
//   factor.
(() => {
  'use strict';
  if (window.GrassBillboardNodeMaterials) return;

  function enabled(THREE) {
    return !!(THREE?.TSL && window.HobunjiRenderer?.nodeMaterials);
  }

  // The shared uniforms object. lodVector is the module's live Vector3:
  // uniform() keeps the reference, so setGrassDistanceLod() still retunes every map.
  function uniforms(THREE, { texture: map, tint, lodVector }) {
    const { uniform, texture } = THREE.TSL;
    return {
      uGrassTex: texture(map),
      uTint: uniform(tint),
      uTime: uniform(0),
      uStrength: uniform(0.04),
      uDensity: uniform(1),
      uGrassLod: uniform(lodVector),
      // The GLSL fog slots, kept for API parity; node fog reads the scene directly.
      fogColor: { value: new THREE.Color() }, fogDensity: { value: 0 }, fogNear: { value: 1 }, fogFar: { value: 1000 },
    };
  }

  // Instance origin in world space (GLSL randomOrigin) and in mesh-local space.
  function instanceOrigin(THREE) {
    const { Fn, vec4, referenceAttribute, modelWorldMatrix } = THREE.TSL;
    const local = Fn(builder => (builder.object?.isInstancedMesh
      ? referenceAttribute('instanceMatrix', 'mat4').mul(vec4(0, 0, 0, 1))
      : vec4(0, 0, 0, 1)))().toVar();
    return { local, world: modelWorldMatrix.mul(local) };
  }

  // Sway (and optional distance thinning) as a positionNode, plus the per-blade
  // random as a varying for the fragment's seasonal-density discard.
  function setupVertex(THREE, material, u, lod) {
    const { Fn, If, uv, vec2, vec4, positionLocal, modelWorldMatrix, modelWorldMatrixInverse, cameraPosition,
      fract, sin, cos, dot, length, mix, smoothstep, varying } = THREE.TSL;
    const origin = instanceOrigin(THREE);
    const random = fract(sin(dot(origin.world.xz, vec2(12.9898, 78.233))).mul(43758.5453)).toVar();
    material.positionNode = Fn(() => {
      const position = positionLocal.toVar();
      const worldPos = modelWorldMatrix.mul(vec4(position, 1));
      const topFactor = uv().y;
      const phase = worldPos.x.mul(1.7).add(worldPos.z.mul(2.3));
      const sway = sin(u.uTime.mul(1.8).add(phase)).mul(u.uStrength).mul(topFactor);
      const sway2 = cos(u.uTime.mul(1.2).add(phase.mul(1.3))).mul(u.uStrength).mul(0.5).mul(topFactor);
      position.addAssign(modelWorldMatrixInverse.mul(vec4(sway, 0, sway2, 0)).xyz);
      if (lod) {
        const keep = u.uDensity.toVar();
        If(u.uGrassLod.y.greaterThan(u.uGrassLod.x), () => {
          const dist = length(origin.world.xz.sub(cameraPosition.xz));
          keep.mulAssign(mix(1, u.uGrassLod.z, smoothstep(u.uGrassLod.x, u.uGrassLod.y, dist)));
        });
        If(random.greaterThan(keep), () => { position.assign(origin.local.xyz); });
      }
      return position;
    })();
    return varying(random, 'vHobunjiGrassRandom');
  }

  function billboard(THREE, u, { name, lod = true } = {}) {
    const { Fn, If, Discard, uv, vec3, vec4, dot, mix, smoothstep } = THREE.TSL;
    const material = new THREE.NodeMaterial();
    Object.assign(material, { name, side: THREE.DoubleSide, depthWrite: true, transparent: false, fog: true, lights: false });
    material.uniforms = u;
    const vRandom = setupVertex(THREE, material, u, lod);
    material.fragmentNode = Fn(() => {
      If(vRandom.greaterThan(u.uDensity), () => { Discard(); });
      const texel = u.uGrassTex.sample(uv()).toVar();
      If(texel.a.lessThan(0.5), () => { Discard(); });
      // grass_1.png is mint-toned: desaturate and re-tint. Unlit like the ground tiles.
      const lum = dot(texel.rgb, vec3(0.299, 0.587, 0.114));
      const tinted = u.uTint.mul(lum.mul(0.8).add(0.7));
      // Drawn outline pixels (near-black source) stay pure black.
      return vec4(mix(vec3(0), tinted, smoothstep(0, 0.15, lum)), texel.a);
    })();
    return material;
  }

  // Additive highlight over a cuttable weed; shares uTime/uStrength/uDensity with the grass.
  function glow(THREE, grass, { color, alpha }) {
    const { Fn, If, Discard, uv, uniform, vec4 } = THREE.TSL;
    const material = new THREE.NodeMaterial();
    Object.assign(material, {
      name: 'hobunjiCuttableBillboardGlow', side: THREE.DoubleSide, transparent: true, depthWrite: false, depthTest: true,
      blending: THREE.AdditiveBlending, fog: false, lights: false,
    });
    const u = material.uniforms = {
      uGrassTex: grass.uGrassTex, uTime: grass.uTime, uStrength: grass.uStrength, uDensity: grass.uDensity,
      uColor: uniform(color), uAlpha: uniform(alpha),
    };
    const vRandom = setupVertex(THREE, material, u, false);
    material.fragmentNode = Fn(() => {
      If(vRandom.greaterThan(u.uDensity), () => { Discard(); });
      const texel = u.uGrassTex.sample(uv()).toVar();
      If(texel.a.lessThan(0.5), () => { Discard(); });
      return vec4(u.uColor, u.uAlpha.mul(texel.a));
    })();
    return material;
  }

  // game.js's reagent plants: the grass sway with a flat re-tint, no fog, no LOD
  // (getReagentPlantMaterial's GLSL).
  function reagentPlant(THREE, { texture: map, color }) {
    const { Fn, If, Discard, uv, uniform, texture, vec3, vec4, dot } = THREE.TSL;
    const material = new THREE.NodeMaterial();
    Object.assign(material, { side: THREE.DoubleSide, depthWrite: true, alphaTest: 0.5, fog: false, lights: false });
    const u = material.uniforms = { uGrassTex: texture(map), uTime: uniform(0), uStrength: uniform(0.04), uColor: uniform(new THREE.Color(color)) };
    setupVertex(THREE, material, u, false);
    material.fragmentNode = Fn(() => {
      const texel = u.uGrassTex.sample(uv()).toVar();
      If(texel.a.lessThan(0.5), () => { Discard(); });
      const lum = dot(texel.rgb, vec3(0.299, 0.587, 0.114));
      return vec4(u.uColor.mul(lum.mul(0.8).add(0.7)), 1);
    })();
    return material;
  }

  // vegetation-crop-rendering.js's shrub/weed slab (windVert/windFrag): the top
  // half sways in world space; a fixed view-space light shades it.
  function windSlab(THREE, { color, phase, height }) {
    const { Fn, uniform, vec3, vec4, positionLocal, modelWorldMatrixInverse, normalView, normalize, dot, max, sin, cos } = THREE.TSL;
    const material = new THREE.NodeMaterial();
    Object.assign(material, { side: THREE.DoubleSide, fog: false, lights: false });
    const u = material.uniforms = { uTime: uniform(0), uPhase: uniform(phase), uStrength: uniform(0.04), uColor: uniform(new THREE.Color(color)) };
    material.positionNode = Fn(() => {
      const topFactor = max(0, positionLocal.y.div(height));
      const sway = sin(u.uTime.mul(1.8).add(u.uPhase)).mul(u.uStrength).mul(topFactor);
      const sway2 = cos(u.uTime.mul(1.2).add(u.uPhase.mul(1.3))).mul(u.uStrength).mul(0.5).mul(topFactor);
      return positionLocal.add(modelWorldMatrixInverse.mul(vec4(sway, 0, sway2, 0)).xyz);
    })();
    material.fragmentNode = Fn(() => {
      const diff = max(dot(normalize(normalView), normalize(vec3(0.4, 1, 0.3))), 0).mul(0.6).add(0.4);
      return vec4(u.uColor.mul(diff), 1);
    })();
    return material;
  }

  window.GrassBillboardNodeMaterials = { enabled, uniforms, billboard, glow, reagentPlant, windSlab };
})();
