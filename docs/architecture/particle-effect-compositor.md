# Particle & Effect Compositor

Open Tools → Particle & Effect Compositor, or `docs/tools/particle-compositor/index.html`. The tool is an isolated Three.js r128 scene, not a separate particle implementation. It uses the same `window.ParticleCompositor` runtime as the game.

## Authoring and installation

1. Choose a preset, add multiple layers, edit their timing and appearance, and preview with Play/Restart, Step, Loop or the timeline.
2. Import a transparent PNG (up to 2048×2048, approximately 1 MB) or enter a repository-relative `assets/…png` path. Geometric particles support the same texture and color controls. The game's connected-surface UV mapper is used for faceted geometry where available; artist-authored perimeter ink remains the source of hard-edge outlines. Magical forms reuse the real weapon enchantment shape cache, with independent color and glow.
3. Import a composition JSON or furniture JSON containing `particleEmitters`. Nonfire furniture emitters use AuthoredFurniture.createEmitterVisual; imported fire is mapped to the canonical campfire emitter and permits color/scale/placement changes only. Part-specific anchors are deliberately replaced by named composition anchors.
4. Save Draft stores the composition locally. Export JSON writes a self-contained version-1 recipe, including any embedded PNG. Install it as `docs/config/particle-effects/<effect-id>.json`. A preset ID is not a gameplay event: the owner of the corresponding gameplay event must request that recipe.

`trinket-dodge.json` is the first shipped event recipe. It plays once on the existing dodge leading edge when an equipped trinket actually contributes to a modified dodge duration or invulnerability window. It deliberately does not change trinket balance or add a new gameplay polling loop.

## API and ownership

- `ParticleCompositor.normalize(def)`: validates version, clamps limits, resolves defaults.
- `ParticleCompositor.create(def, {scene, camera, anchors, assetBase, fireTemplate})`: manually driven instance for tools. The owner calls update(dt, camera) and dispose(). Anchors may be Object3D, scene-local Vector3 or [x,y,z].
- `ParticleCompositor.load(id)`: deduplicated asynchronous fetch of a repository recipe (and canonical campfire when needed).
- `ParticleCompositor.register(id, def)`: registers an already loaded or externally supplied recipe.
- `ParticleCompositor.play(idOrDef, {scene, camera, getCamera, anchors})`: world effect using one lazily installed pre-render scheduler subscription. Scene changes retire world effects.
- `ParticleCompositor.playAtAnchor(id, exactActorRoot, options)`: captures the birth position at the event, provides the live source anchor and checks area ownership if a load finishes later. No actor singleton is consulted by the renderer.
- `ParticleCompositor.clear(scene)` and `debugSnapshot()`: explicit cleanup and on-demand diagnostics. Pixel Probe includes compositor totals after first playback.

New procedural layers allocate bounded pools, batch each emitter into one InstancedMesh, and reuse reference-counted primitive geometry/PNG sources. The shared enchantment textures are borrowed, not disposed. Imported furniture playback retains its existing renderer and lifecycle. No scene raycast or generated outline is added for compositor geometry/PNG sprites. Renderer-specific material and texture work happens on creation, not every frame. New visual effects must be cosmetic; no game state may depend on their success.

## Current coverage and follow-ups

The compositor supports finite bursts/rate emitters; attached, released, targeted and two-anchor effects; geometric debris, magic/PNG sprites, ground rings, beams, motes and continuous ribbons; layer timing, color gradients, and opacity/glow/size/speed curves. Native magical particles reuse the exact weapon SpriteMaterial factory, shape cache and motion sampler. Geometric emitters remain instanced; magical sprites and their optional glow halos have a separate hard global draw budget. Ribbons use one bounded dynamic strip. Imported fire and furniture still use the canonical furniture renderer.

The editor opens in live playback, has a solo mode and real shared magical-shape thumbnails, and can show an authored weapon or a complete shared-renderer NPC as a scale reference. Sweeping, moving and source-to-target scenarios provide animated anchors; the full NPC includes shared skinned portrait, procedural hands, feet, and garment rig; the editor does not run complete gameplay AI. Seeded procedural effects repeat for identical tick sequences; canonical furniture emitters still use their own randomness. The mobile preview pauses while offscreen. Preview and game use the same effect runtime, not separate particle renderers.

Wildlife dig bursts now call the compositor and retain the original randomized launch speed, radius, size and lifetime ranges. Grehlr attack telegraphs retain their specialized ring-contraction behavior. Existing weapon and furniture consumers still own their own gameplay emission sites; the shared sprite factory, motion sampler and furniture renderer are reused rather than duplicating their effects. Seven shipped trinket recipes cover dodge, knockback resistance, damage, Footing, affliction, rebound and kill restoration. Combat feedback uses actual resource changes instead of assuming a hit returns numeric damage. Passive and other specialized trinket channels still need individual event integration; no stats or balance are changed.

The fast lifecycle fixture verifies validation, limits, cleanup, shared textures and furniture ownership. The actual WebGL regression measures visible pixel output for every enchantment form, geometry, ring, beam and ribbon; it also loads the real mobile-size editor, selects a magic preset and checks solo playback. Real game/device visual parity and performance remain acceptance checks. Normal-blend ribbon vertex colors taper brightness, not per-vertex transparency; sparse or additive effects are preferred when overlap is substantial.

## Anatomical status authoring

The status catalogue is keyed to ResourceSystem.AFFLICTIONS and TIMED_DEBUFFS, with separate entries for enhanced reserves and exhaustion/black stamina. Each of the 54 entries (37 resource afflictions including enhanced resources, 15 timed debuffs, two exhaustion states) has a named, editable JSON composition inspired by nonliteral medical-ad visual metaphors. Opening one selects the full NPC reference. The tool uses the same portrait skin, procedural leg, hand and pants rendering APIs as makeNpcWalker. Anchors resolve the live skinned source pixels and actual joint/socket objects; shoulder and elbow queries use the hand solver. Surface emission uses visible portrait alpha pixels and the skinned surface. Mouth uses the existing authored mouth-point registry where available; eyes and missing mouth points are estimated within the detected head mask. Elbows use the authored pose or a live shoulder/wrist midpoint for legacy poses. Weapon grip and tip require a supplied live weapon socket provider. Surface sampling currently covers the skinned portrait plane, not separate limb meshes. The source/target body anchor dropdowns, multi-anchor emitters, local rotation/scale/velocity flags and clickable viewport guides operate on this same semantic schema. Full NPC reference loads lazily; standalone weapon reference remains independent. Status entries are authored previews, not automatically persistent gameplay VFX (existing burning and other status owners are unchanged).
