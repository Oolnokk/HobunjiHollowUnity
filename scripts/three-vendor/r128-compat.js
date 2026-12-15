// r128 compatibility layer for the vendored three.js global build.
//
// The game was authored against three.js r128. Current three.js changed three
// defaults that would alter every frame, and removed one API the game (and the
// still-r128 tool pages that share docs/js modules) uses everywhere. Rather
// than retune ~1000 files at once, this layer restores r128 behavior in one
// place. Each item is listed in docs/architecture/webgpu-migration.md with the
// step that removes it; WebGPURenderer ignores the GLSL chunk patches, so
// lighting is retuned for real when the game moves to it.
//
// 1. Color management: r152+ converts hex/CSS colors from sRGB to linear.
//    r128 did not, so it is switched off.
// 2. Output: WebGLRenderer now defaults to sRGB output; r128 defaulted to
//    linear and the game renderer never changed it.
// 3. Texture.encoding / renderer.outputEncoding (+ sRGBEncoding,
//    LinearEncoding) were removed in r162 in favor of colorSpace. They are
//    mapped onto colorSpace so shared modules work under r128 and r187.
// 3b. Scene.autoUpdate was renamed matrixWorldAutoUpdate (r144). The game turns
//    it off for passes that reuse matrices the main pass already walked; without
//    the alias those passes re-walked the whole scene graph on every render.
// 4. Lighting: r155 dropped "legacy lights". r128 multiplied every punctual,
//    ambient, hemisphere and lightmap contribution by PI, and point/spot lights
//    used a linear range falloff (no attenuation without a range) with a
//    default decay of 1. The lighting GLSL chunks are patched back to that.

const SRGB_ENCODING = 3001;
const LINEAR_ENCODING = 3000;

function patchChunk(ShaderChunk, name, replacements) {
  let source = ShaderChunk[name];
  if (typeof source !== 'string') throw new Error(`r128-compat: missing shader chunk ${name}`);
  for (const [from, to] of replacements) {
    if (!source.includes(from)) throw new Error(`r128-compat: shader chunk ${name} no longer contains: ${from}`);
    source = source.replace(from, to);
  }
  ShaderChunk[name] = source;
}

export function installR128Compat(THREE) {
  // The real constants, captured before item 9 hides SRGBColorSpace from game code.
  const { SRGBColorSpace, NoColorSpace, LinearSRGBColorSpace } = THREE;

  // 1. Colors are used as authored, as in r128.
  THREE.ColorManagement.enabled = false;

  // 3. encoding <-> colorSpace.
  THREE.sRGBEncoding = SRGB_ENCODING;
  THREE.LinearEncoding = LINEAR_ENCODING;
  Object.defineProperty(THREE.Texture.prototype, 'encoding', {
    configurable: true,
    get() { return this.colorSpace === SRGBColorSpace ? SRGB_ENCODING : LINEAR_ENCODING; },
    set(value) { this.colorSpace = value === SRGB_ENCODING ? SRGBColorSpace : NoColorSpace; },
  });
  Object.defineProperty(THREE.WebGLRenderer.prototype, 'outputEncoding', {
    configurable: true,
    get() { return this.outputColorSpace === SRGBColorSpace ? SRGB_ENCODING : LINEAR_ENCODING; },
    set(value) { this.outputColorSpace = value === SRGB_ENCODING ? SRGBColorSpace : LinearSRGBColorSpace; },
  });

  // 3b. Scene.autoUpdate <-> matrixWorldAutoUpdate.
  Object.defineProperty(THREE.Scene.prototype, 'autoUpdate', {
    configurable: true,
    get() { return this.matrixWorldAutoUpdate; },
    set(value) { this.matrixWorldAutoUpdate = value; },
  });

  // 2. Linear output by default.
  const BaseWebGLRenderer = THREE.WebGLRenderer;
  class WebGLRenderer extends BaseWebGLRenderer {
    constructor(parameters) {
      super(parameters);
      this.outputColorSpace = LinearSRGBColorSpace;
    }
  }
  THREE.WebGLRenderer = WebGLRenderer;

  // 4a. r128 point/spot lights defaulted to decay 1.
  const BasePointLight = THREE.PointLight;
  class PointLight extends BasePointLight {
    constructor(color, intensity, distance = 0, decay = 1) { super(color, intensity, distance, decay); }
  }
  THREE.PointLight = PointLight;
  const BaseSpotLight = THREE.SpotLight;
  class SpotLight extends BaseSpotLight {
    constructor(color, intensity, distance = 0, angle = Math.PI / 3, penumbra = 0, decay = 1) {
      super(color, intensity, distance, angle, penumbra, decay);
    }
  }
  THREE.SpotLight = SpotLight;

  // 4b. Legacy-lights shading (r128 without physicallyCorrectLights).
  const { ShaderChunk } = THREE;
  const attenuation = /float getDistanceAttenuation\([^)]*\) \{[\s\S]*?\n\}\n/;
  if (!attenuation.test(ShaderChunk.lights_pars_begin)) throw new Error('r128-compat: getDistanceAttenuation not found');
  ShaderChunk.lights_pars_begin = ShaderChunk.lights_pars_begin.replace(attenuation, [
    'float getDistanceAttenuation( const in float lightDistance, const in float cutoffDistance, const in float decayExponent ) {',
    '\tif ( cutoffDistance > 0.0 && decayExponent > 0.0 ) return pow( saturate( - lightDistance / cutoffDistance + 1.0 ), decayExponent );',
    '\treturn 1.0;',
    '}',
    '',
  ].join('\n'));
  patchChunk(ShaderChunk, 'lights_pars_begin', [
    ['vec3 irradiance = ambientLightColor;', 'vec3 irradiance = ambientLightColor * PI;'],
    ['light.color = directionalLight.color;', 'light.color = directionalLight.color * PI;'],
    ['light.color = pointLight.color;', 'light.color = pointLight.color * PI;'],
    ['light.color = spotLight.color * spotAttenuation;', 'light.color = spotLight.color * spotAttenuation * PI;'],
    ['vec3 irradiance = mix( hemiLight.groundColor, hemiLight.skyColor, hemiDiffuseWeight );', 'vec3 irradiance = mix( hemiLight.groundColor, hemiLight.skyColor, hemiDiffuseWeight ) * PI;'],
  ]);
  patchChunk(ShaderChunk, 'lights_fragment_maps', [
    ['vec3 lightMapIrradiance = lightMapTexel.rgb * lightMapIntensity;', 'vec3 lightMapIrradiance = lightMapTexel.rgb * lightMapIntensity * PI;'],
  ]);

  // 5. Shader-patch vocabulary (onBeforeCompile code written against r128).
  //    r151 gave each map its own varying (vMapUv + mapTransform) and only
  //    declares vUv / USE_UV when a material's own defines ask for it; r128
  //    always had vUv = uvTransform * uv for any map-bearing material. For a
  //    built-in material with a map (and no USE_UV of its own) alias the r128
  //    names to the map's. uv_vertex writes vUv (now vMapUv) before vMapUv, so
  //    the map transform still wins, and patches injected after it see it.
  const uvAlias = [
    '',
    '#if defined( USE_MAP ) && ! defined( USE_UV ) && ! defined( USE_ANISOTROPY )',
    '\t#define vUv vMapUv',
    '\t#define uvTransform mapTransform',
    '\t#define USE_UV',
    '#endif',
    '',
  ].join('\n');
  ShaderChunk.uv_pars_vertex += uvAlias;
  ShaderChunk.uv_pars_fragment += uvAlias;
  //    r128's per-map decode helper. With the storage patch (item 8) an sRGB
  //    map is decoded in the shader exactly when DECODE_VIDEO_TEXTURE is set.
  ShaderChunk.common += [
    '',
    '#ifdef DECODE_VIDEO_TEXTURE',
    '\t#define mapTexelToLinear( texel ) sRGBTransferEOTF( texel )',
    '#else',
    '\t#define mapTexelToLinear( texel ) ( texel )',
    '#endif',
    '',
  ].join('\n');

  // 8. sRGB textures decoded in the shader, as in r128, so game shaders that
  //    sample them directly read the same values they did in r128. Storage
  //    and the DECODE_VIDEO_TEXTURE define are patched at build time
  //    (r128-source-patches.mjs); map_fragment and emissivemap_fragment
  //    already decode under that define. Points sample their map separately.
  patchChunk(ShaderChunk, 'map_particle_fragment', [
    ['diffuseColor *= texture2D( map, uv );', '#ifdef DECODE_VIDEO_TEXTURE\n\tdiffuseColor *= sRGBTransferEOTF( texture2D( map, uv ) );\n\t#else\n\tdiffuseColor *= texture2D( map, uv );\n\t#endif'],
  ]);

  // 6. Resized texture images. r128 re-specified a texture (texImage2D) on
  //    every upload, so resizing a CanvasTexture's canvas and setting
  //    needsUpdate just worked. r150+ allocates immutable storage once and
  //    then only uploads into it, which fails ("Offset overflows texture
  //    dimensions") at a new size. Dispose the GPU copy when the image size
  //    changes so the next upload allocates at the new size.
  const needsUpdate = Object.getOwnPropertyDescriptor(THREE.Texture.prototype, 'needsUpdate');
  const imageSize = image => image ? [image.videoWidth || image.width || 0, image.videoHeight || image.height || 0, image.depth || 0] : null;
  Object.defineProperty(THREE.Texture.prototype, 'needsUpdate', {
    configurable: true,
    get: needsUpdate.get,
    set(value) {
      if (value === true && !this.isRenderTargetTexture) {
        const size = imageSize(this.image);
        const last = this.__hobunjiUploadSize;
        if (size && last && (size[0] !== last[0] || size[1] !== last[1] || size[2] !== last[2])) this.dispose();
        this.__hobunjiUploadSize = size;
      }
      needsUpdate.set.call(this, value);
    },
  });

  // 7. Non-finite raycast hits. The game hides instances (removed wall
  //    bricks) with NaN instance matrices. r128's Mesh.raycast rejected such a
  //    transform at its bounding-sphere test; r151+ lets the NaN ray through
  //    and reports hits whose point and distance are NaN, which then poison
  //    whatever placed itself on the hit (shrinkwrapped foliage, camera boom).
  //    InstancedMesh.raycast runs Mesh.raycast per instance, so filtering here
  //    covers both. Only the hits this call appended are inspected.
  const meshRaycast = THREE.Mesh.prototype.raycast;
  THREE.Mesh.prototype.raycast = function raycast(raycaster, intersects) {
    const before = intersects.length;
    meshRaycast.call(this, raycaster, intersects);
    for (let i = intersects.length - 1; i >= before; i--) {
      if (!(intersects[i].distance >= 0)) intersects.splice(i, 1);
    }
  };

  // 10. Texture clones. r142+ clones share one Source (and one GPU upload)
  //     with the original, and `texture.image = x` writes into that shared
  //     Source, so swapping a clone's image also swaps the original's. r128
  //     clones were independent. Assigning a different image now gives this
  //     texture its own Source; clones that never swap images keep sharing.
  //     A texture that was already uploaded (version > 0) releases its GPU
  //     texture first, while the old Source is still attached: WebGLTextures
  //     keeps a texture's GL object across a Source change, and the new,
  //     never-uploaded Source would re-allocate that immutable storage
  //     (GL_INVALID_OPERATION: glTexStorage2D: Texture is immutable).
  const imageProperty = Object.getOwnPropertyDescriptor(THREE.Texture.prototype, 'image');
  Object.defineProperty(THREE.Texture.prototype, 'image', {
    configurable: true,
    get: imageProperty.get,
    set(value) {
      if (this.source.data === value) return;
      if (this.version > 0 && !this.isRenderTargetTexture) {
        this.dispose();
        this.__hobunjiUploadSize = undefined;
      }
      this.source = new THREE.TextureSource(value);
    },
  });

  // 11. Instanced and skinned bounds. r128 culled and pre-tested an
  //     InstancedMesh or SkinnedMesh by its base geometry's bounds, and
  //     raycast every instance with no whole-mesh test; the game's own
  //     instance-aware, NaN-safe bounds (js/instanced-mesh-bounds.js) and
  //     frustumCulled settings are built on that. r151+ computes one sphere
  //     around all instances / the posed skeleton, lazily and only once: a
  //     NaN-hidden brick makes it NaN (the whole wall then never raycasts and
  //     may cull), and instances or bones that move later leave it stale.
  const geometryBox = function computeBoundingBox() {
    const geometry = this.geometry;
    if (geometry.boundingBox === null) geometry.computeBoundingBox();
    this.boundingBox = (this.boundingBox || new THREE.Box3()).copy(geometry.boundingBox);
  };
  const geometrySphere = function computeBoundingSphere() {
    const geometry = this.geometry;
    if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
    this.boundingSphere = (this.boundingSphere || new THREE.Sphere()).copy(geometry.boundingSphere);
  };
  for (const Type of [THREE.InstancedMesh, THREE.SkinnedMesh]) {
    Type.prototype.computeBoundingBox = geometryBox;
    Type.prototype.computeBoundingSphere = geometrySphere;
  }
  const instanceMesh = new THREE.Mesh();
  const instanceLocal = new THREE.Matrix4();
  const instanceWorld = new THREE.Matrix4();
  const instanceHits = [];
  THREE.InstancedMesh.prototype.raycast = function raycast(raycaster, intersects) {
    instanceMesh.geometry = this.geometry;
    instanceMesh.material = this.material;
    if (instanceMesh.material === undefined) return;
    for (let instanceId = 0; instanceId < this.count; instanceId++) {
      this.getMatrixAt(instanceId, instanceLocal);
      instanceMesh.matrixWorld = instanceWorld.multiplyMatrices(this.matrixWorld, instanceLocal);
      instanceMesh.raycast(raycaster, instanceHits);
      for (const hit of instanceHits) {
        hit.instanceId = instanceId;
        hit.object = this;
        intersects.push(hit);
      }
      instanceHits.length = 0;
    }
  };

  // 13. One draw per transparent double-sided object. r146+ draws a
  //     transparent DoubleSide material twice, back faces then front faces
  //     (unless material.forceSinglePass); r128 drew it once. Every PNG
  //     portrait, pants grid, 3D hand and foot, crop and leaf card the game
  //     authored that way therefore cost two draw submissions in every pass
  //     (both WebGLRenderer and WebGPURenderer read the flag). Material's
  //     constructor assigns forceSinglePass = false, so the default comes from
  //     an accessor: true (r128), unless the material opts in to the two-pass
  //     order with userData.hobunjiTwoPassTransparent = true. Assignments are
  //     ignored; nothing in the game sets it.
  Object.defineProperty(THREE.Material.prototype, 'forceSinglePass', {
    configurable: true,
    get() { return this.userData?.hobunjiTwoPassTransparent !== true; },
    set(_) {},
  });

  // 9. THREE.SRGBColorSpace did not exist in r128, so the ~90 places that
  //    set `texture.colorSpace = THREE.SRGBColorSpace` (often guarded by
  //    `if (THREE.SRGBColorSpace)`) did nothing and those PNGs drew their raw
  //    colors. Now the property is live and would decode them (darker). Expose
  //    it to game code as NoColorSpace (falsy, so guards skip as before).
  //    Three's own code and the bundled GLTFLoader use their imported
  //    constant; sRGB decoding is still requested via texture.encoding (item 3).
  THREE.SRGBColorSpace = NoColorSpace;

  THREE.__hobunjiR128Compat = Object.freeze({ version: 1, encoding: true, linearOutput: true, legacyLights: true, shaderVocabulary: true, resizableTextures: true, finiteRaycastHits: true, shaderSrgbDecode: true, hiddenSrgbColorSpace: true, independentCloneImages: true, geometryBounds: true, singlePassTransparent: true, realSrgbColorSpace: SRGBColorSpace });
}
