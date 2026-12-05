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
// Each patch must match exactly once, or the build fails.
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
];

export const r128SourcePatches = {
  name: 'hobunji-r128-source-patches',
  setup(build) {
    build.onLoad({ filter: /[\\/]three[\\/]build[\\/]three\.module\.js$/ }, async args => {
      let source = await readFile(args.path, 'utf8');
      for (const [from, to] of PATCHES) {
        const count = source.split(from).length - 1;
        if (count !== 1) throw new Error(`r128 source patch matched ${count} times (expected 1): ${from}`);
        source = source.replace(from, to);
      }
      return { contents: source, loader: 'js' };
    });
  },
};
