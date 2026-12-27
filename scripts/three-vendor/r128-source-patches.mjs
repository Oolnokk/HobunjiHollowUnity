// Build-time patches to three's WebGL renderer, part of the r128 compatibility
// layer (see r128-compat.js and docs/architecture/webgpu-migration.md, item 8).
//
// r128 stored "sRGB" textures as plain RGBA8 and decoded them inside the
// built-in shaders (mapTexelToLinear). r152+ stores them as SRGB8_ALPHA8 so the
// GPU decodes on every read. Built-in materials end up the same, but every
// game shader that samples such a texture itself (onBeforeCompile patches,
// ShaderMaterials) now reads linear instead of the sRGB values it was written
// for, and renders darker. three already does the r128 thing for video
// textures (RGBA8 storage + DECODE_VIDEO_TEXTURE); these patches apply that
// path to every 8-bit RGBA texture.
//
// Each patch must match its expected number of times (default once), or the
// build fails.
import { readFile } from 'node:fs/promises';

const PATCHES = [
  [
    // Storage: 8-bit RGBA textures are never SRGB8_ALPHA8.
    'const transfer = forceLinearTransfer ? LinearTransfer : ColorManagement.getTransfer( colorSpace );',
    'const transfer = ( forceLinearTransfer || glType === _gl.UNSIGNED_BYTE ) ? LinearTransfer : ColorManagement.getTransfer( colorSpace ); /* Hobunji r128 compat: sRGB decoded in shader */',
  ],
  [
    // Decode: built-in materials decode an sRGB map in the shader.
    'decodeVideoTexture: HAS_MAP && ( material.map.isVideoTexture === true ) && ( ColorManagement.getTransfer( material.map.colorSpace ) === SRGBTransfer ),',
    'decodeVideoTexture: HAS_MAP && ( ColorManagement.getTransfer( material.map.colorSpace ) === SRGBTransfer ), /* Hobunji r128 compat */',
  ],
  [
    'decodeVideoTextureEmissive: HAS_EMISSIVEMAP && ( material.emissiveMap.isVideoTexture === true ) && ( ColorManagement.getTransfer( material.emissiveMap.colorSpace ) === SRGBTransfer ),',
    'decodeVideoTextureEmissive: HAS_EMISSIVEMAP && ( ColorManagement.getTransfer( material.emissiveMap.colorSpace ) === SRGBTransfer ), /* Hobunji r128 compat */',
  ],
  [
    // Culling: an object built by a different three.js copy (the r128 modules
    // tool pages import from esm.sh) has no Object3D.intersectsFrustum; r187
    // threw on it every frame. Test its geometry bounds instead, as r128 did
    // (Frustum.intersectsObject). Shadow pass, sprites and meshes.
    'object.intersectsFrustum( ',
    '/* Hobunji r128 compat */ hobunjiIntersectsFrustum( object, ',
    3,
  ],
  [
    // Buffers: r128 uploaded an attribute array of any typed-array type without
    // checking its constructor. r187 picks the GL type with `array instanceof
    // Float32Array` etc. and throws for the rest, so geometry whose arrays were
    // made in another realm (the ruin generator iframe builds path-brick and
    // furniture UVs that way) failed to draw. Identify the array by its class
    // tag instead; gl.bufferData already accepts a typed array of any realm.
    'throw new Error( \'THREE.WebGLAttributes: Unsupported buffer data format: \' + array );',
    `/* Hobunji r128 compat: typed array from another realm */
			type = hobunjiForeignArrayType( gl, array, attribute );
			if ( type === undefined ) throw new Error( 'THREE.WebGLAttributes: Unsupported buffer data format: ' + array );`,
  ],
  [
    'function WebGLAttributes( gl ) {',
    `function hobunjiForeignArrayType( gl, array, attribute ) {
	switch ( Object.prototype.toString.call( array ).slice( 8, -1 ) ) {
		case 'Float32Array': return gl.FLOAT;
		case 'Uint16Array': return attribute.isFloat16BufferAttribute ? gl.HALF_FLOAT : gl.UNSIGNED_SHORT;
		case 'Int16Array': return gl.SHORT;
		case 'Uint32Array': return gl.UNSIGNED_INT;
		case 'Int32Array': return gl.INT;
		case 'Int8Array': return gl.BYTE;
		case 'Uint8Array': case 'Uint8ClampedArray': return gl.UNSIGNED_BYTE;
		case 'Float16Array': return gl.HALF_FLOAT;
	}
	return undefined;
}

function WebGLAttributes( gl ) {`,
  ],
  [
    'class WebGLRenderer {',
    `function hobunjiIntersectsFrustum( object, frustum ) {
	return typeof object.intersectsFrustum === 'function' ? object.intersectsFrustum( frustum )
		: object.isSprite ? frustum.intersectsSprite( object ) : frustum.intersectsObject( object );
}

class WebGLRenderer {`,
  ],
];

// Node lighting (WebGPURenderer): r128 legacy point/spot falloff, the same
// getDistanceAttenuation the GLSL chunk gets in r128-compat.js item 4b.
// (The PI on every light colour is applied in entry-webgpu.js.)
const TSL_PATCHES = [
  [
    `	const distanceFalloff = lightDistance.pow( decayExponent ).max( 0.01 ).reciprocal();

	return cutoffDistance.greaterThan( 0 ).select(
		distanceFalloff.mul( lightDistance.div( cutoffDistance ).pow4().oneMinus().clamp().pow2() ),
		distanceFalloff
	);`,
    `	/* Hobunji r128 compat: legacy linear range falloff, none without a range */
	return cutoffDistance.greaterThan( 0 ).and( decayExponent.greaterThan( 0 ) ).select(
		lightDistance.div( cutoffDistance ).negate().add( 1 ).clamp().pow( decayExponent ),
		float( 1 )
	);`,
  ],
];

// WebGPURenderer (build/three.webgpu.js). Not r128 compat: robustness.
const WEBGPU_PATCHES = [
  [
    // A lost device (a GPU process crash reads "A valid external Instance
    // reference no longer exists") rejects every popErrorScope() still
    // pending, and three leaves those promises uncaught: one "Uncaught (in
    // promise) OperationError" per pipeline. A lost device's scope holds no
    // error worth reporting; the device-loss handler (entry-webgpu.js) owns
    // what happens next.
    'device.popErrorScope().then( ( err ) => {',
    'device.popErrorScope().catch( () => null ).then( ( err ) => { /* Hobunji: no uncaught rejection on device loss */',
    2,
  ],
  [
    'const errorScopePromise = device.popErrorScope();',
    'const errorScopePromise = device.popErrorScope().catch( () => null ); /* Hobunji: no uncaught rejection on device loss */',
    2,
  ],
  // Scene projection runs over the whole graph in every pass of a frame. These
  // keep its result and skip work: a mesh is recognised first instead of after
  // five failed type lookups, and a hidden child, or a childless one on none of
  // the camera's layers, is passed over without a call.
  [
    `		const visible = object.layers.test( camera.layers );

		if ( visible ) {

			if ( object.isGroup ) {`,
    `		const visible = object.layers.test( camera.layers );

		if ( visible ) {

			const isMesh = object.isMesh === true; /* Hobunji: cheaper scene projection */

			if ( isMesh === false && object.isGroup ) {`,
  ],
  [
    `			} else if ( object.isLOD ) {

				if ( object.autoUpdate === true ) object.update( camera );

			} else if ( object.isLight ) {

				renderList.pushLight( object );

			} else if ( object.isSprite ) {`,
    `			} else if ( isMesh === false && object.isLOD ) {

				if ( object.autoUpdate === true ) object.update( camera );

			} else if ( isMesh === false && object.isLight ) {

				renderList.pushLight( object );

			} else if ( isMesh === false && object.isSprite ) {`,
  ],
  [
    `			} else if ( object.isLineLoop ) {

				error( 'Renderer: Objects of type THREE.LineLoop are not supported. Please use THREE.Line or THREE.LineSegments.' );

			} else if ( object.isMesh || object.isLine || object.isPoints ) {`,
    `			} else if ( isMesh === false && object.isLineLoop ) {

				error( 'Renderer: Objects of type THREE.LineLoop are not supported. Please use THREE.Line or THREE.LineSegments.' );

			} else if ( isMesh || object.isLine || object.isPoints ) {`,
  ],
  [
    `		//

		const children = object.children;

		for ( let i = 0, l = children.length; i < l; i ++ ) {

			this.project( children[ i ], camera, groupOrder, renderList, clippingContext );`,
    `		//

		const children = object.children;
		const cameraMask = camera.layers.mask;

		for ( let i = 0, l = children.length; i < l; i ++ ) {

			const child = children[ i ];
			if ( child.visible === false || ( ( child.layers.mask & cameraMask ) === 0 && child.children.length === 0 ) ) continue;
			this.project( child, camera, groupOrder, renderList, clippingContext );`,
  ],
];

function applyPatches(source, patches, label) {
  for (const [from, to, expected = 1] of patches) {
    const count = source.split(from).length - 1;
    if (count !== expected) throw new Error(`r128 ${label} patch matched ${count} times (expected ${expected}): ${from}`);
    source = source.split(from).join(to);
  }
  return source;
}

export const r128SourcePatches = {
  name: 'hobunji-r128-source-patches',
  setup(build) {
    build.onLoad({ filter: /[\\/]three[\\/]build[\\/]three\.module\.js$/ }, async args => {
      let source = await readFile(args.path, 'utf8');
      for (const [from, to, expected = 1] of PATCHES) {
        const count = source.split(from).length - 1;
        if (count !== expected) throw new Error(`r128 source patch matched ${count} times (expected ${expected}): ${from}`);
        source = source.split(from).join(to);
      }
      return { contents: source, loader: 'js' };
    });
    build.onLoad({ filter: /[\\/]three[\\/]build[\\/]three\.webgpu\.js$/ }, async args => {
      const source = applyPatches(await readFile(args.path, 'utf8'), WEBGPU_PATCHES, 'WebGPU source');
      return { contents: source, loader: 'js' };
    });
    build.onLoad({ filter: /[\\/]three[\\/]build[\\/]three\.tsl\.js$/ }, async args => {
      const source = applyPatches(await readFile(args.path, 'utf8'), TSL_PATCHES, 'TSL source');
      return { contents: source, loader: 'js' };
    });
  },
};
