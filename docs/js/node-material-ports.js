// TSL counterparts of onBeforeCompile patches (WebGPU migration stage 2,
// docs/architecture/webgpu-migration.md).
//
// WebGPURenderer draws a built-in material (MeshBasicMaterial, ...) by copying
// every enumerable property, own functions included, onto a fresh node material
// of the matching class (three's NodeLibrary.fromMaterial). It never runs
// onBeforeCompile. So a GLSL patch gets its WebGPU twin by giving the same
// material an own override of a node-material setup step (setupDiffuseColor,
// setupPosition, setupOutput, ...). WebGLRenderer never calls those, so the
// GLSL patch keeps running there unchanged.
//
//   HobunjiNodePorts.extend(material, 'setupDiffuseColor', 'ink:0.35', function (builder, base) {
//     base();                      // the node material's own step (or the previous port)
//     diffuseColor.a.assign(...);  // then the patch, in TSL
//   });
//
// `key` joins the material's customProgramCacheKey, which three uses as its
// shader cache key for converted materials. Put every value baked into the TSL
// in it, as the GLSL patches already do. Ports chain like onBeforeCompile
// patches do. Material.copy drops own properties, so callers that re-install
// their GLSL patch on clone() re-install the port the same way.
// Per-material values must come through fromDrawn()/textureFromDrawn(), never
// a closure: see below.
// extend() marks the material `hobunjiNodePort`, which stops the WebGPU bundle's
// "GLSL patch ignored" warning for it.
(() => {
  'use strict';
  if (window.HobunjiNodePorts) return;

  function enabled() {
    return !!(window.THREE?.TSL && window.HobunjiRenderer?.nodeMaterials);
  }

  function extend(material, method, key, fn) {
    if (!material || !enabled()) return material;
    const previous = Object.prototype.hasOwnProperty.call(material, method) ? material[method] : null;
    material[method] = function hobunjiNodePortStep(builder, ...rest) {
      const base = () => (previous || Object.getPrototypeOf(this)[method]).call(this, builder, ...rest);
      return fn.call(this, builder, base, ...rest);
    };
    const previousKey = material.customProgramCacheKey;
    material.customProgramCacheKey = function hobunjiNodePortKey() {
      return previousKey.call(this) + '|node:' + method + ':' + key;
    };
    material.hobunjiNodePort = true;
    material.needsUpdate = true;
    return material;
  }

  // Per-material values. Converted materials with equal cache keys share ONE
  // compiled node graph, so a port must never capture a material's own uniforms
  // in a closure. These nodes instead read the drawn material/object each draw
  // (onObjectUpdate): read({ material, object }) returns the value, or
  // null/undefined to keep the last one.
  function fromDrawn(initial, read) {
    return window.THREE.TSL.uniform(initial).onObjectUpdate(frame => read(frame) ?? undefined);
  }
  let placeholderTexture = null;
  function textureFromDrawn(read) {
    const THREE = window.THREE;
    if (!placeholderTexture) {
      // The graph is built against this placeholder, and three decides there how the texture is read: a
      // Nearest/Nearest texture counts as unfilterable and compiles to a sampler-less textureLoad with its
      // wrap mode baked in. DataTexture defaults (Nearest, clamp) therefore froze every drawn map to
      // clamped nearest-pixel reads, which hid tiled maps such as the 6x5 rain sheets. Linear filtering
      // keeps a real sampler, whose filter and wrap come from the texture bound at draw time.
      placeholderTexture = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
      placeholderTexture.minFilter = placeholderTexture.magFilter = THREE.LinearFilter;
      placeholderTexture.wrapS = placeholderTexture.wrapT = THREE.RepeatWrapping;
      placeholderTexture.needsUpdate = true;
    }
    return THREE.TSL.texture(placeholderTexture).onObjectUpdate(frame => read(frame) || placeholderTexture);
  }

  // The drawn material's `map` at the GLSL vUv (geometry uv through the map's
  // uvTransform), for patches that replace the built-in map lookup.
  // uvNode(defaultUv) may change the coordinate before the transform;
  // matrixRead(frame) may supply the transform instead of map.matrix.
  function drawnMapUv(uvNode = null, matrixRead = null) {
    const THREE = window.THREE, { uv, vec3 } = THREE.TSL;
    const matrix = fromDrawn(new THREE.Matrix3(), matrixRead || (({ material }) => {
      const texture = material.map;
      if (texture?.matrixAutoUpdate) texture.updateMatrix();
      return texture?.matrix;
    }));
    const coord = uvNode ? uvNode(uv()) : uv();
    return matrix.mul(vec3(coord, 1)).xy;
  }
  function drawnMap() {
    return textureFromDrawn(({ material }) => material.map);
  }
  function drawnMapSample(uvNode = null, matrixRead = null) {
    return drawnMap().sample(drawnMapUv(uvNode, matrixRead));
  }

  // Port of the common `map_fragment -> diffuseColor.a *= texture2D(map, vUv).a`
  // patch: the map supplies coverage only, color stays the material color.
  // noMapAlpha: the alpha with no map (the GLSL `#else diffuseColor.a = 0.0`),
  // or null to leave the material as it is.
  function mapAlphaOnly(material, key = 'map-alpha-only', noMapAlpha = null, alphaMul = null) {
    return extend(material, 'setupDiffuseColor', key + (noMapAlpha === null ? '' : ':' + noMapAlpha) + (alphaMul === null ? '' : ':mul' + alphaMul), function mapAlphaOnlyNode(builder, base) {
      const { vec4, materialReference } = window.THREE.TSL;
      // alphaMul carries the perception fury encoded alpha; GLSL gets it via
      // material opacity, WebGPU must multiply it into the map alpha here.
      if (this.map) this.colorNode = vec4(materialReference('color', 'color'), alphaMul === null ? drawnMapSample().a : drawnMapSample().a.mul(alphaMul));
      else if (noMapAlpha !== null) this.colorNode = vec4(materialReference('color', 'color'), noMapAlpha);
      return base();
    });
  }

  // A WebGL clip-space depth (NDC z in [-1, 1]) as the active backend's NDC z:
  // WebGPU's is [0, 1]. Works on numbers and on TSL float nodes.
  function ndcDepth(builder, depthNdc) {
    const zeroToOne = builder.renderer?.coordinateSystem === window.THREE.WebGPUCoordinateSystem;
    if (!zeroToOne) return depthNdc;
    return typeof depthNdc === 'number' ? (depthNdc + 1) / 2 : depthNdc.add(1).mul(0.5);
  }

  // Port of a vertex patch appended to main() that rewrites gl_Position:
  // clip(builder, clipNode) returns the new clip position (vec4).
  function clipPosition(material, key, clip) {
    return extend(material, 'setupVertex', key, function clipPositionNode(builder, base) {
      return clip.call(this, builder, base().toVar());
    });
  }

  // Port of a fog_vertex patch that rewrites vFogDepth: scene fog (Fog or
  // FogExp2, as three builds it) read at distance(builder, viewDistance)
  // instead of the eye distance.
  function fogDistance(material, key, distance) {
    return extend(material, 'setupFog', key, function fogDistanceNode(builder, base) {
      const fogNode = builder.fogNode;
      if (!fogNode) return base();
      const { context, positionView } = window.THREE.TSL;
      builder.fogNode = context(fogNode, { getViewZ: () => distance.call(this, builder, positionView.z.negate()).negate() });
      try { return base(); } finally { builder.fogNode = fogNode; }
    });
  }

  // A fullscreen-quad copy of an image/canvas texture (the GLSL
  // `gl_Position = vec4(position.xy, 0, 1); gl_FragColor = texture2D(t, vUv)`),
  // with `uniforms[name]` as a TextureNode (`.value` is the texture).
  function screenQuadMaterial(name, map, options = {}) {
    const THREE = window.THREE, { texture, positionGeometry, vec4, uv } = THREE.TSL;
    const material = new THREE.NodeMaterial();
    Object.assign(material, { fog: false, lights: false }, options);
    const node = texture(map);
    material.uniforms = { [name]: node };
    material.vertexNode = vec4(positionGeometry.xy, 0, 1);
    material.fragmentNode = node.sample(uv());
    return material;
  }

  // Code that builds a new material and copies `onBeforeCompile` /
  // `customProgramCacheKey` from a source (ghost, scorch and lit variants) calls
  // this too: it carries the node ports, and lookup() then resolves the copy to
  // its source, as the copied GLSL closures do.
  const portSources = new WeakMap();
  const SETUP_STEP = /^setup[A-Z]/;
  function copy(source, target) {
    if (!source?.hobunjiNodePort || !target || source === target) return target;
    for (const key of Object.keys(source)) if (SETUP_STEP.test(key) && typeof source[key] === 'function') target[key] = source[key];
    target.hobunjiNodePort = true;
    portSources.set(target, source);
    target.needsUpdate = true;
    return target;
  }
  // Per-material port data kept in a WeakMap keyed by the patched material.
  function lookup(map, material) {
    for (let m = material, hops = 0; m && hops < 8; m = portSources.get(m), hops++) {
      if (map.has(m)) return map.get(m);
    }
    return undefined;
  }

  window.HobunjiNodePorts = { enabled, extend, fromDrawn, textureFromDrawn, drawnMap, drawnMapUv, drawnMapSample, mapAlphaOnly, ndcDepth, clipPosition, fogDistance, screenQuadMaterial, copy, lookup };
})();
