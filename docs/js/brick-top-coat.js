// Snow or moss lying on the up-facing sides of WallBuilder bricks.
//
// One effect for every exterior brick building. It is render-only: each brick
// keeps its geometry, and its upper faces are re-textured with the same PNG,
// unlit like the ground's snow cap (js/environment-surface-micro-plateau.js
// owns that texture), stretched once over the face through the brick's own UVs.
//
//   snow       always covered                (Western Slope)
//   shiftSnow  follows the Tothal Shift snow (houses, barns, zone buildings)
//   moss       always covered, green         (Southern Cloud Forest forts)
//
// Structure builders pass `topCoat: BrickTopCoat.kindFor(area, { fort })` to
// HousePieceGen, which calls apply(). Shingle roofs are coated too with ?roofSnow=1. Interiors and path bricks pass nothing
// and keep the untouched shared brick material.
(() => {
  'use strict';
  if (typeof window === 'undefined' || window.BrickTopCoat) return;

  const KINDS = Object.freeze({
    snow: Object.freeze({ tint: [1, 1, 1], amount: () => 1 }),
    shiftSnow: Object.freeze({ tint: [1, 1, 1], amount: () => window.TothalBlizzard?.currentState?.().snow || 0 }),
    moss: Object.freeze({ tint: [0.40, 0.53, 0.20], amount: () => 1 }),
  });
  // A face is covered once its upward tilt (1 = level) passes a limit that
  // falls from BARE to FULL as the coat builds up; noise frays the edge.
  const BARE = 1.2, FULL = 0.5, FRAY = 0.3, SOFT = 0.03, NOISE_PER_TILE = 5;
  // The PNG's black ink border would fill most of a narrow ledge, so faces are
  // stretched over the art inside it.
  const INK_INSET = 0.1;

  // Preview: `?roofSnow=1` also coats shingle roofs. Off by default.
  const ROOFS = new URLSearchParams(window.location?.search || '').get('roofSnow') === '1';

  const states = {};   // kind -> { amount: { value } }, shared by every coat of that kind
  const coats = new Map(); // shared source material -> { kind: coat }; one or two brick templates only
  const kindOf = new WeakMap(); // coated material -> kind
  let snowMap = null;  // { value } uniform holding the ground's snow texture
  let bound = false;

  function kindFor(area, { fort = false } = {}) {
    if (area === 'map_western_slope') return 'snow';
    if (fort) return area === 'map_southern_cloud_forest' ? 'moss' : null;
    return 'shiftSnow';
  }

  function stateFor(kind) {
    return states[kind] ||= { amount: { value: KINDS[kind].amount() } };
  }

  function textureUniform() {
    if (!snowMap) {
      const THREE = window.THREE;
      const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); // Until the PNG arrives.
      white.minFilter = white.magFilter = THREE.LinearFilter; // Node graphs built against it keep a real sampler.
      white.wrapS = white.wrapT = THREE.RepeatWrapping;
      white.needsUpdate = true;
      snowMap = { value: white };
    }
    return snowMap;
  }

  // Requests the snow PNG only once something is actually covered.
  function bindTexture() {
    if (bound || !window.EnvironmentSurfaceMicroPlateau?.bindSnowTexture) return;
    const uniform = textureUniform();
    bound = window.EnvironmentSurfaceMicroPlateau.bindSnowTexture({ set map(map) { if (map) uniform.value = map; } });
  }

  function patchShader(shader, kind) {
    shader.uniforms.uBrickCoatMap = textureUniform();
    shader.uniforms.uBrickCoatAmount = stateFor(kind).amount;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBrickCoatNormal;\nvarying vec2 vBrickCoatPlace;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          vec3 coatNormal = normal;
          vec4 coatPlace = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            mat3 coatBasis = mat3(instanceMatrix);
            coatNormal = coatBasis * (coatNormal / vec3(dot(coatBasis[0], coatBasis[0]), dot(coatBasis[1], coatBasis[1]), dot(coatBasis[2], coatBasis[2])));
            coatPlace = instanceMatrix * coatPlace;
          #endif
          vBrickCoatNormal = mat3(modelMatrix) * coatNormal;
          vBrickCoatPlace = (modelMatrix * coatPlace).xz;
        }`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vBrickCoatNormal;
        varying vec2 vBrickCoatPlace;
        uniform sampler2D uBrickCoatMap;
        uniform float uBrickCoatAmount;
        float brickCoatHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        float brickCoatNoise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(brickCoatHash(i), brickCoatHash(i + vec2(1.0, 0.0)), f.x),
                     mix(brickCoatHash(i + vec2(0.0, 1.0)), brickCoatHash(i + vec2(1.0, 1.0)), f.x), f.y);
        }`)
      .replace('#include <opaque_fragment>', `{
          float coatUp = normalize(vBrickCoatNormal).y + (brickCoatNoise(vBrickCoatPlace * ${NOISE_PER_TILE.toFixed(1)}) - 0.5) * ${FRAY.toFixed(3)};
          float coatLimit = mix(${BARE.toFixed(3)}, ${FULL.toFixed(3)}, uBrickCoatAmount);
          #ifdef USE_MAP
            vec2 coatUv = mix(vec2(${INK_INSET.toFixed(3)}), vec2(${(1 - INK_INSET).toFixed(3)}), vMapUv);
          #else
            vec2 coatUv = vBrickCoatPlace;
          #endif
          vec3 coat = texture2D(uBrickCoatMap, coatUv).rgb * vec3(${KINDS[kind].tint.map(n => n.toFixed(3)).join(', ')});
          outgoingLight = mix(outgoingLight, coat, smoothstep(coatLimit - ${SOFT.toFixed(3)}, coatLimit + ${SOFT.toFixed(3)}, coatUp));
        }
        #include <opaque_fragment>`);
  }

  // Adds the coat to a material this caller owns.
  function install(material, kind) {
    if (kindOf.has(material)) return material;
    kindOf.set(material, kind);
    const previousCompile = material.onBeforeCompile, previousKey = material.customProgramCacheKey;
    material.onBeforeCompile = function brickCoatCompile(shader, renderer) {
      previousCompile?.call(this, shader, renderer);
      patchShader(shader, kind);
    };
    material.customProgramCacheKey = function brickCoatKey() { return `${previousKey?.call(this) || ''}|brick-coat:${kind}`; };
    // WebGPURenderer twin of patchShader (js/node-material-ports.js).
    const ports = window.HobunjiNodePorts;
    ports?.extend(material, 'setupLighting', 'brick-coat:' + kind, function brickCoatNode(builder, base) {
      const { vec2, vec3, float, dot, sin, floor, fract, mix, smoothstep, normalWorld, positionWorld, texture } = window.THREE.TSL;
      const lit = base();
      const place = positionWorld.xz, p = place.mul(NOISE_PER_TILE), i = floor(p).toVar(), raw = fract(p).toVar();
      const f = raw.mul(raw).mul(float(3).sub(raw.mul(2))).toVar();
      const hash = (x, y) => fract(sin(dot(i.add(vec2(x, y)), vec2(12.9898, 78.233))).mul(43758.5453));
      const noise = mix(mix(hash(0, 0), hash(1, 0), f.x), mix(hash(0, 1), hash(1, 1), f.x), f.y);
      const amount = this.brickCoatAmountNode;
      const limit = mix(float(BARE), float(FULL), amount);
      // Not ports.textureFromDrawn: its placeholder would merge this with the brick map that farm tints read that way.
      const map = texture(textureUniform().value).onObjectUpdate(() => textureUniform().value);
      const coat = map.sample(this.map ? ports.drawnMapUv().mul(1 - 2 * INK_INSET).add(INK_INSET) : place).rgb.mul(vec3(...KINDS[kind].tint));
      return mix(lit, coat, smoothstep(limit.sub(SOFT), limit.add(SOFT), normalWorld.y.add(noise.sub(0.5).mul(FRAY))));
    });
    // WebGPURenderer skips uniform updates on unmoving meshes unless their material holds a node.
    if (ports?.enabled()) material.brickCoatAmountNode = ports.fromDrawn(0, () => stateFor(kind).amount.value);
    const baseClone = material.clone; // Material.copy drops the patches: clones (fades) get them again.
    material.clone = function () { return install(baseClone.call(this), kind); };
    material.needsUpdate = true;
    return material;
  }

  function sync(source, coat) {
    if (coat.map !== source.map) { coat.map = source.map; coat.needsUpdate = true; }
    for (const key of ['vertexColors', 'metalness', 'roughness']) { // A shingle tint changes these too.
      if (coat[key] !== source[key]) { coat[key] = source[key]; coat.needsUpdate = true; }
    }
    if (source.color && !coat.color.equals(source.color)) coat.color.copy(source.color);
  }

  // The shared brick template is also used indoors and on paths, so it gets a
  // coated copy per kind; update() passes on a texture tint that lands later.
  function coated(source, kind) {
    if (kindOf.has(source)) return source;
    let byKind = coats.get(source);
    if (!byKind) coats.set(source, byKind = {});
    const coat = byKind[kind] ||= install(source.clone(), kind);
    sync(source, coat);
    return coat;
  }

  function isShingle(mesh, group) {
    for (let node = mesh; node && node !== group; node = node.parent) if (node.userData.surfaceFoliageRole === 'shingles') return true;
    return false;
  }

  // Coats every brick in a built structure. `owned`: its brick materials are
  // private to it already (farm colours), so they are patched in place.
  function apply(group, kind, { owned = false, ownedShingles = owned } = {}) {
    if (!KINDS[kind] || !group?.traverse || !window.THREE) return group;
    stateFor(kind);
    if (kind !== 'shiftSnow') bindTexture();
    group.traverse(mesh => {
      if (!mesh.isMesh) return;
      const brick = mesh.isInstancedMesh && mesh.parent?.userData.isWallBricks;
      if (!brick && !(ROOFS && isShingle(mesh, group))) return;
      const change = material => ((brick ? owned : ownedShingles) ? install(material, kind) : coated(material, kind));
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(change) : change(mesh.material);
    });
    return group;
  }

  function update() {
    for (const kind in states) states[kind].amount.value = KINDS[kind].amount();
    if (!bound && states.shiftSnow?.amount.value > 0) bindTexture();
    for (const [source, byKind] of coats) for (const kind in byKind) sync(source, byKind[kind]);
  }

  window.BrickTopCoat = Object.freeze({
    KINDS, kindFor, apply, update,
    snapshot: () => ({ amounts: Object.fromEntries(Object.entries(states).map(([kind, s]) => [kind, s.amount.value])), sharedSources: coats.size, textureBound: bound }),
  });
  window.RuntimeFrameScheduler?.register?.('brick-top-coat', update, {
    owner: 'BrickTopCoat',
    description: 'Keeps snow on house and barn bricks in step with the Tothal Shift clock.',
  });
})();
