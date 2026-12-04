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

This first implementation supports finite bursts/rate emitters, attached/released/targeted anchors, basic distribution and motion, color gradient, opacity/glow/size/speed lifetime keyframes, geometric and PNG particles, rings and existing furniture emitters. The preview is a schematic ground/anchor scene with environment lighting, not the entire game render pipeline. Seeded procedural playback is deterministic for identical tick sequences; the existing furniture renderer still uses its own randomness. Rock and snow presets reproduce the existing dig vocabulary (tetrahedral shape and authored canvas texture); the old dig/weapon/furniture gameplay owners have not been migrated. Ribbons, beams, weapon trails, animated actor previews, persistent condition effects, and full trinket catalog assignments remain future integration work. Normal-blend transparent instances do not individually depth-sort inside a batch; additive or sparse particles are preferable when overlap is significant.

The fast fixture verifies normalization, pool budgets, event playback, source ownership, scene change cleanup, and canonical fire cloning. Real Three.js shader compilation, gameplay visual parity, texture/outline appearance and device frame-time measurements must be checked before considering the full particle consolidation complete.

## Second implementation pass

Magic uses the native weapon sprite factory, its actual cached alpha shapes and shared planar motion sampler. The editor opens in playback and displays a representative frame after paused edits. A visible WebGL pixel regression exercises every enchantment form, ring, beam and geometric batch. The bounded native sprite budget counts optional glow halos. Beams span two live anchors; moving trails emit persistent world-space motes. The wildlife dig owner now uses the compositor with the original horizontal/vertical speed, size, life, radius and burst count ranges. Existing Grehlr attack telegraphs keep their specialized contraction behavior. The shipped combat-effect recipes cover dodge, knockback resistance, amplified hit damage, Footing, affliction, rebound and kill restoration where confirmed by the owning hook. This is not every passive trinket yet; actual event coverage depends on each gameplay owner's result contract. Preview scene remains schematic. Native magical sprites are capped to avoid unbounded draw calls; geometric particles remain instanced.

Continuous ribbons use a single bounded dynamic strip rather than isolated motes, and the editor can preview a sweeping source. Confirmed combat effects read actual Health, Footing and affliction changes because the ordinary damage handler has no numeric return.

The editor includes an optional authored weapon or NPC portrait reference. The latter uses the existing portrait authoring renderer, not a replacement humanoid rig. The real WebGL regression opens the actual mobile-sized editor and checks solo magical playback plus the shared shape thumbnail; it runs before the broad fast suite when selected.
