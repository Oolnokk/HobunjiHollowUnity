# three-vendor

Builds `docs/vendor/three/three.global.min.js`: three.js as one classic
script that sets a mutable `window.THREE`, with `THREE.GLTFLoader`,
`THREE.TransformControls` and the r128 compatibility layer.

```bash
cd scripts/three-vendor && npm ci && node build.mjs
```

- `entry.js` — what the bundle contains.
- `r128-compat.js` — runtime part of the compatibility layer.
- `r128-source-patches.mjs` — build-time patches to three's WebGL renderer
  (sRGB textures decoded in the shader). Each must match exactly once, or the
  build fails.

After a rebuild: bump the script tag's `?v=` token
(`node scripts/check-cache-busts.js --fix`), run
`node scripts/test-three-vendor-compat.js`, and headless-test the game.
Why each compat item exists, and when it goes away, is in
`docs/architecture/webgpu-migration.md`.
