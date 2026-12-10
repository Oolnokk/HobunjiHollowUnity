# Portrait wind rigidity: authoring and runtime mask contract

The Clothing Species Fit tool includes a Wind rigidity masks panel. Each record is keyed by the canonical asset-relative PNG path, at the PNG's original dimensions. Green automatic rigidity is a silhouette inset in native pixels; pink and blue are independent rigid/flexible overrides. Erasing manual paint restores the automatic result. Save each intended sprite (viewing alone does not create a record), then export the catalog to `docs/config/portrait-wind-masks.json`.

Runtime loads the catalog alongside cosmetic data. The empty catalog is a no-op. Each active authored sprite's mask is projected into the portrait's common coordinate space using the canonical layer rectangle, rear-facing transforms, and permanent body deformation. Unauthored visible art is rigid; overlapping masks union rather than subtract. The final canvas is exposed as `portraitCanvas.hobunjiPortraitWindRigidity.canvas`. Source masks and same-appearance combined masks are cached; no wind-related raster scans occur on the empty-catalog path.

**Scope:** This change establishes the authoring and static combined mask. It does not yet enable an animated UV/mesh wind deformation in the renderer. That next pass needs WebGPU/WebGL and alpha/depth replay parity, transient breathing alignment, hat overflow, and a wind-direction policy. The static mask intentionally does not follow transient expressions or breathing; test them before enabling displacement.

A dimension mismatch falls back to fully rigid art and increments `HobunjiPortraitWindRuntime.getDebugState().dimensionMismatches`. Catalog or composition errors fail open, retaining the ordinary portrait.

Audit: catalog hydration is shared per selected repository and completes before editing/export. Changed sprite dimensions require an explicit reset; manual paint is not silently rescaled. Generated metal URLs retain the authored source path for matching masks. These are static authoring guarantees, not animated rendering proof.
