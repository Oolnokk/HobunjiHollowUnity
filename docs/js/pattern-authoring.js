// Pattern authoring — a small full-screen modal for hand-drawing a motif,
// then placing/tiling it across some other system's surface. Deliberately
// knows nothing about verdigris, metal, dye, or clothing: it just produces a
// JSON placement definition (see PATTERN_DEFAULTS below) plus a black-on-
// transparent motif image, and hands both back through onSave. The caller
// supplies a renderPreview(patternData) hook that turns that definition into
// an actual preview image on whatever surface it owns — that's the only
// coupling point, so the same editor works for the smithy's authored
// verdigris-removal patterns today (see metal-craft-shop.js) and for the
// loom's weaving patterns (see clothing-weaving-system.js). A caller that
// also passes renderPreviewBehind gets a "Behind view" toggle on the
// preview panel (see clothing-weaving-system.js's hasBehindView) — omit it
// and the toggle simply doesn't appear.
(() => {
  'use strict';

  const SKETCH_SIZE = 192; // motif working resolution, px — the marked/drawable area a brush's own input coordinate is confined to.
  // A brush stroke's rendered ink is a full-width circle/line centered on the
  // input coordinate, so a stroke aimed right at the SKETCH_SIZE edge still
  // needs BRUSH_MAX_SIZE/2 px of canvas beyond that edge to render its far
  // half without the canvas's own boundary silently clipping it. SKETCH_PAD
  // is that margin; the sketch canvas is SKETCH_SIZE + 2*SKETCH_PAD square,
  // with the inner SKETCH_SIZE region marked by a dotted line (see
  // .pa-sketchBoundary) so the bleed margin is visible instead of being an
  // unmarked dead zone. The frame canvas (see FRAME_SHAPES below) shares
  // this same size so the two tools line up pixel-for-pixel.
  const BRUSH_MAX_SIZE = 35;
  const SKETCH_PAD = Math.ceil(BRUSH_MAX_SIZE / 2) + 1;
  const SKETCH_CANVAS_SIZE = SKETCH_SIZE + SKETCH_PAD * 2;
  const UNDO_LIMIT = 20; // Sketch snapshots are ~200KB each (SKETCH_CANVAS_SIZE^2 * 4 bytes) — capped so a long session's history can't grow unbounded.
  const PATTERN_SCALE_MIN = 0.4; // Used by the Pattern scale slider; renders at the former 0.10 physical mesh scale after normalization.
  const PATTERN_SCALE_MAX = 3.2; // Used by the Pattern scale slider; renders at the former 0.80 physical mesh scale after normalization.
  const OVERPASS_CLEARANCE_MIN = 3; // Current knot-gap behavior; player/dev authoring cannot make the invisible mask narrower than this.
  const OVERPASS_CLEARANCE_MAX = 12; // Four times the current 3× gap, matching the authored upper limit requested for slot 2.

  const PATTERN_DEFAULTS = Object.freeze({
    motifScale: 1, // source-ink zoom inside the fixed frame crop; pixels outside the frame are clipped
    motifRotationDeg: 0,
    tiling: true,
    invert: false, // swap which side of the motif stays vs. clears (see tool-metal-recolor.js)
    // Signed source-motif contour offset applied before frame/mesh scaling:
    // positive values thin inward, negative values thicken outward, and 0
    // preserves the authored footprint. Kept as motifThinPx for save compatibility.
    motifThinPx: 0,
    // The frame is a crop window laid over the drawn ink, in the same
    // coordinate space the motif is sketched in: frameX/frameY/
    // frameRotationDeg/frameScale move, rotate, and resize that window —
    // smaller than the ink crops into it, larger leaves space around it,
    // off-center or rotated samples a different region/angle of the
    // drawing. Whatever falls inside becomes the single repeating unit;
    // frameShape (see FRAME_SHAPES below) then tessellates copies of
    // exactly that crop. This replaces the old auto-fit triangle/grid
    // geometry (repeatMode/trianglePadding/gridSpacing/patternScale/
    // patternRotationDeg/translateX/translateY), which used to compute the
    // tightest-fitting shape around the ink automatically instead of
    // letting the player place it themselves.
    frameShape: 'square',
    frameX: 0,
    frameY: 0,
    frameRotationDeg: 0,
    frameScale: 1,
    frameRandomBaseScale: null, // Retained only for randomized instance frames; a new library load or manual resize resets it.
    // meshScale/meshRotationDeg are a SEPARATE control from the frame
    // above: once the cell is cropped, these zoom/rotate the whole
    // repeating mesh of tiled cells as one unit on the actual garment —
    // named "Pattern scale/rotation" in the UI, but not stored as
    // patternScale/patternRotationDeg to avoid colliding with those
    // legacy pre-frame-tool field names (see legacyFrameFields below).
    meshScale: 1, // Normalized whole-pattern scale: 1.00 renders at the pre-normalization 0.25 mesh scale.
    meshRotationDeg: 0,
    usageOffsetX: 0, // Per-instance completed-pattern translation survives an Author Pattern round trip.
    usageOffsetY: 0, // Used by the placement renderer and external quick controls.
    overpassClearanceMultiplier: OVERPASS_CLEARANCE_MIN, // Used only when this pattern occupies slot 2; measured against that usage's normal black-outline width.
  });

  // Mirrors clothing-weaving-system.js's/tool-metal-recolor.js's own
  // FRAME_SHAPES exactly (including the polygon clip each cell stamps
  // through) — kept in sync by hand (see this codebase's convention of
  // duplicating small algorithm tables per independent module rather than
  // cross-importing) so the outline drawn here always matches what the
  // real renderer will actually cut the ink to. The actual tiled render
  // itself is always the real caller's own renderPreview, never computed
  // in this file.
  const FRAME_SHAPES = Object.freeze({
    // Every shape (including these two) now clips to its own rectangle —
    // the frame is a hard crop boundary, not just a tiling-pitch guide —
    // so a motif zoomed larger than the frame is cut at that edge rather
    // than extending into neighboring cells (see each renderer's drawCell
    // polygon clip in clothing-weaving-system.js/tool-metal-recolor.js).
    square: { label: 'Square', paired: false, basis: (w, h) => ({ u: { x: w, y: 0 }, v: { x: 0, y: h } }), polygon: (w, h) => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }] },
    brick: { label: 'Brick', paired: false, basis: (w, h) => ({ u: { x: w, y: 0 }, v: { x: w / 2, y: h } }), polygon: (w, h) => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }] },
    diamond: {
      label: 'Diamond', paired: false,
      basis: (w, h) => ({ u: { x: w / 2, y: h / 2 }, v: { x: w / 2, y: -h / 2 } }),
      polygon: (w, h) => [{ x: w / 2, y: 0 }, { x: w, y: h / 2 }, { x: w / 2, y: h }, { x: 0, y: h / 2 }],
    },
    triangle: {
      label: 'Triangle', paired: true,
      basis: (w, h) => ({ u: { x: w, y: 0 }, v: { x: 0, y: h } }),
      polygon: (w, h) => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }],
    },
    trapezoid: {
      label: 'Trapezoid', paired: true,
      basis: (w, h) => ({ u: { x: w, y: 0 }, v: { x: 0, y: h } }),
      polygon: (w, h) => { const cutFrac = 0.25, cut = h * cutFrac; return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h - cut }, { x: 0, y: cut }]; },
    },
  });
  function frameShapeFor(id) {
    return FRAME_SHAPES[id] || FRAME_SHAPES.square;
  }

  // Patterns saved before the frame tool existed have no frameShape at all
  // — just the old repeatMode/patternScale/patternRotationDeg/translateX/Y
  // fields. Mirrors clothing-weaving-system.js's/tool-metal-recolor.js's
  // own legacyFrameFields exactly, so a pattern re-opened for editing shows
  // the same placement the real renderer already migrates it to, instead
  // of silently resetting to PATTERN_DEFAULTS' bare defaults (square,
  // centered, unscaled, unrotated) just because the old field names don't
  // exist on this object.
  function legacyFrameFields(patternDef) {
    if (!patternDef || patternDef.frameShape) return patternDef;
    return {
      ...patternDef,
      frameShape: patternDef.repeatMode === 'grid' ? 'square' : 'triangle',
      frameScale: patternDef.patternScale,
      frameRotationDeg: patternDef.patternRotationDeg,
      frameX: patternDef.translateX,
      frameY: patternDef.translateY,
    };
  }

  let stylesInjected = false;
  function injectStyles() {
    if (stylesInjected) return;
    stylesInjected = true;
    const style = document.createElement('style');
    style.textContent = `
      .pa-overlay{position:fixed;inset:0;z-index:9500;background:rgba(6,10,12,.72);display:flex;align-items:center;justify-content:center;padding:14px;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif}
      .pa-modal{width:min(900px,100%);max-height:100%;overflow:auto;background:linear-gradient(180deg,#121a20,#0f161c);border:1px solid #294039;border-radius:16px;box-shadow:0 20px 60px rgba(0,0,0,.5);color:#eaf5f3}
      .pa-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 16px;border-bottom:1px solid rgba(255,255,255,.1)}
      .pa-head h2{margin:0;font-size:16px}
      .pa-close{border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);color:#eaf5f3;border-radius:10px;width:30px;height:30px;cursor:pointer;font-size:15px;line-height:1}
      .pa-body{display:grid;grid-template-columns:minmax(190px,230px) minmax(420px,1fr);gap:12px;padding:12px 14px;align-items:start}
      @media(max-width:680px){.pa-body{grid-template-columns:1fr}}
      .pa-col{min-width:0}
      .pa-rightCol{position:relative}
      .pa-stickyTop{position:sticky;top:0;z-index:3;background:linear-gradient(180deg,#121a20,#0f161c);padding-top:2px;padding-bottom:6px;margin:-2px 0 0}
      .pa-toolsRow{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:8px}
      @media(max-width:560px){.pa-toolsRow{grid-template-columns:1fr}}
      .pa-card{background:rgba(255,255,255,.04);border:1px solid #294039;border-radius:12px;padding:8px 9px;margin-bottom:8px}
      .pa-card h3{margin:0 0 5px;display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;text-transform:uppercase;letter-spacing:.3px;color:#cfe9e4}
      .pa-row{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px}
      .pa-field{margin-bottom:5px}
      .pa-field label{display:flex;justify-content:space-between;font-size:10px;font-weight:700;color:#9cb3ae;margin-bottom:2px}
      .pa-field input[type=range]{width:100%;display:block;height:16px}
      .pa-check{display:flex;align-items:center;gap:6px;color:#9cb3ae;font-size:11px;font-weight:700;margin-bottom:4px}
      .pa-check input{accent-color:#7fc7bc}
      .pa-btn{border:1px solid rgba(127,199,188,.38);background:rgba(127,199,188,.13);color:#eaf5f3;border-radius:10px;padding:6px 10px;font-weight:800;cursor:pointer;font-size:12px}
      .pa-btn.secondary{border-color:rgba(255,255,255,.16);background:rgba(255,255,255,.055)}
      .pa-btn.good{border-color:rgba(129,214,154,.42);background:rgba(129,214,154,.14)}
      .pa-btn:disabled{opacity:.4;cursor:default}
      .pa-canvasWrap{position:relative;width:100%;max-width:${SKETCH_CANVAS_SIZE}px;aspect-ratio:1/1;margin:0 auto;border-radius:12px;border:1px solid rgba(255,255,255,.12);background-image:linear-gradient(45deg,rgba(255,255,255,.06) 25%,transparent 25%),linear-gradient(-45deg,rgba(255,255,255,.06) 25%,transparent 25%),linear-gradient(45deg,transparent 75%,rgba(255,255,255,.06) 75%),linear-gradient(-45deg,transparent 75%,rgba(255,255,255,.06) 75%);background-size:16px 16px;background-position:0 0,0 8px,8px -8px,-8px 0}
      .pa-canvasWrap canvas{position:absolute;inset:0;display:block;width:100%;height:100%;touch-action:none;image-rendering:pixelated}
      .pa-sketch{cursor:crosshair}
      .pa-frameCanvas{cursor:grab}
      .pa-sketchBoundary{position:absolute;inset:calc(${SKETCH_PAD} / ${SKETCH_CANVAS_SIZE} * 100%);border:1px dashed rgba(255,255,255,.45);border-radius:2px;pointer-events:none}
      .pa-previewWrap{display:grid;place-items:center;min-height:160px;border-radius:13px;border:1px solid #294039;background:#0a0e11;background-image:linear-gradient(45deg,rgba(255,255,255,.045) 25%,transparent 25%),linear-gradient(-45deg,rgba(255,255,255,.045) 25%,transparent 25%),linear-gradient(45deg,transparent 75%,rgba(255,255,255,.045) 75%),linear-gradient(-45deg,transparent 75%,rgba(255,255,255,.045) 75%);background-size:20px 20px;background-position:0 0,0 10px,10px -10px,-10px 0}
      .pa-previewWrap canvas,.pa-previewWrap img{position:static;inset:auto;width:auto;height:auto;max-width:100%;max-height:min(220px,32vh);image-rendering:pixelated}
      .pa-hint{font-size:10px;line-height:1.35;color:#9cb3ae;margin:0 0 6px}
      .pa-libraryList{display:flex;flex-direction:column;gap:5px;max-height:130px;overflow:auto;margin-bottom:2px}
      .pa-libraryRow{display:flex;align-items:center;gap:5px}
      .pa-libraryRow .pa-libLabel{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:#eaf5f3}
      .pa-libraryRow .pa-btn{padding:4px 8px;font-size:10px}
      .pa-libraryName{flex:1;min-width:0;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.16);border-radius:8px;color:#eaf5f3;padding:5px 7px;font-size:11px}
      .pa-foot{display:flex;justify-content:flex-end;gap:8px;padding:10px 14px;border-top:1px solid rgba(255,255,255,.1)}
      .pa-toolToggle.active{outline:2px solid #7fc7bc;background:rgba(127,199,188,.18)!important}
      .pa-shapeToggle.active{outline:2px solid #7fc7bc;background:rgba(127,199,188,.18)!important}
      .pa-frameReadout{font-size:10px;color:#9cb3ae;text-align:center;margin-top:4px}
      .pa-behindToggle{min-height:24px;padding:3px 9px;font-size:10px;text-transform:none;letter-spacing:0;font-weight:700;border-radius:8px;border:1px solid #3a564d;background:#17232a;color:#eaf5f3;cursor:pointer}
      .pa-behindToggle.active{outline:2px solid #7fc7bc;background:rgba(127,199,188,.18)}
    `;
    document.head.appendChild(style);
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  // Moves a freshly authored motif's pixel data out to MotifStore (see
  // docs/js/motif-store.js) for callers that opt into compact local storage.
  // A caller can pass offloadCustomMotif:false when the resulting object must
  // own its pixels (the loom does this because a crafted garment is literal
  // item state). Library-loaded patterns also skip this path. Falls back to
  // returning `data` unchanged if storage is unavailable or the write fails.
  async function offloadMotif(data) {
    if (!data?.motifDataUrl || typeof window.MotifStore?.saveMotif !== 'function') return data;
    const customMotifId = await window.MotifStore.saveMotif(data.motifDataUrl).catch(() => null);
    if (!customMotifId) return data;
    const { motifDataUrl, ...rest } = data;
    return { ...rest, customMotifId };
  }

  // Finds the ink's own tight opaque bounds on a SKETCH_CANVAS_SIZE-square
  // ImageData, measured on each opaque pixel's position AFTER rotating it
  // by rad around the image's own center (rad=0 is a plain, unrotated
  // bounds search) — matching buildPatternMask/buildAuthoredClearedMask's
  // own srcCtx.rotate step (see clothing-weaving-system.js), which rotates
  // the WHOLE sketch by motifRotationDeg before ever measuring the ink's
  // bounds. Skipping this rotation (as the frame tool used to) made its
  // on-screen frame sized and centered for the UNROTATED ink while the
  // real renderer cropped the ROTATED one — a mismatch that grows with the
  // rotation angle and was the source of both the "auto-detect clips the
  // edges" and "an empty-looking frame still catches ink" reports. Returns
  // bounds in the SAME coordinate frame as the input (origin at its
  // top-left, pivot at its own center) rather than a separate rotated
  // canvas, so frameCenterScreen()'s existing frameX/frameY math (and the
  // real renderer's winCenterX/winCenterY) stay directly comparable. Works
  // in float space rather than snapping to a rasterized pixel grid the way
  // the real renderer's own findOpaqueBounds does, so bounds can differ
  // from the real crop by roughly a pixel — a rotated raster's own
  // nearest-neighbor sampling doesn't land anywhere more precise either.
  function rotatedOpaqueBounds(imageData, rad) {
    const { data, width, height } = imageData;
    const cx = width / 2, cy = height / 2, c = Math.cos(rad), s = Math.sin(rad);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, count = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (data[(y * width + x) * 4 + 3] <= 16) continue;
        count++;
        const dx = x - cx, dy = y - cy;
        const rx = dx * c - dy * s + cx, ry = dx * s + dy * c + cy; // Same forward rotation ctx.rotate(rad) applies when drawing.
        if (rx < x0) x0 = rx; if (rx > x1) x1 = rx;
        if (ry < y0) y0 = ry; if (ry > y1) y1 = ry;
      }
    }
    return count ? { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 } : null;
  }

  function openEditor(options = {}) {
    injectStyles();
    const cfg = { ...PATTERN_DEFAULTS, ...legacyFrameFields(options.initialPattern) };
    cfg.meshScale = clamp(Number(cfg.meshScale) || 1, PATTERN_SCALE_MIN, PATTERN_SCALE_MAX); // Keeps loaded/legacy values in the normalized Pattern scale range without migrating the saved number.
    cfg.overpassClearanceMultiplier = clamp(Number(cfg.overpassClearanceMultiplier) || OVERPASS_CLEARANCE_MIN, OVERPASS_CLEARANCE_MIN, OVERPASS_CLEARANCE_MAX); // Player-authored knot gap is always between the old 3× behavior and four times that amount.
    if (options.forceTiling === false) cfg.tiling = false; // Garment-owned trim masks use this to stay one fixed, non-repeating authored overlay instead of becoming a reusable textile pattern.
    let closed = false;
    let brushMode = 'brush'; // 'brush' | 'eraser'
    let brushSize = 30;
    let drawing = false;
    let lastPt = null;
    let previewToken = 0;
    let motifLoadRevision = 0; // Invalidates a pending PNG load when a newer selection or sketch edit takes precedence.
    let motifLoadPending = false; // Prevents saving a previous sketch while a selected library motif is still loading.
    let motifLoadError = ''; // Persist PNG import errors in the editor's preview/status area on mobile.
    let previewView = 'front'; // 'front' | 'behind' — only meaningful when options.renderPreviewBehind exists.
    // Tracks whether the pattern currently loaded is an UNMODIFIED library
    // entry (options.initialPatternLibraryId at open, or a "Load" click) —
    // cleared by any edit (a stroke, a placement change, reset, clear).
    // Passed as onSave's 2nd argument so a caller can store just the
    // reference instead of a full duplicate copy of the pattern; see
    // clothing-weaving-system.js/metal-craft-shop.js.
    let loadedLibraryId = options.initialPatternLibraryId || null;

    // ── Sketch undo/redo ─────────────────────────────────────────────────
    // Whole-canvas ImageData snapshots, pushed just BEFORE each mutation
    // (a stroke starting, Clear, or loading a motif) so undo restores the
    // state right before that action. Any push clears the redo stack, same
    // as every ordinary undo/redo history.
    let undoStack = [];
    let redoStack = [];

    const overlay = document.createElement('div');
    overlay.className = 'pa-overlay';
    overlay.innerHTML = `
      <div class="pa-modal" role="dialog" aria-modal="true">
        <div class="pa-head"><h2>${escapeHtml(options.title || 'Author a pattern')}</h2><button type="button" class="pa-close" aria-label="Close">✕</button></div>
        <div class="pa-body">
          <div class="pa-col pa-leftCol">
            <div class="pa-card">
              <h3>Pattern settings</h3>
              <div class="pa-check"><input type="checkbox" class="pa-in" data-field="tiling" ${cfg.tiling ? 'checked' : ''} ${options.forceTiling === false ? 'disabled' : ''}><label>${options.forceTiling === false ? 'Repeat (locked off for garment trim)' : 'Repeat (tile the motif)'}</label></div>
              <div class="pa-check"><input type="checkbox" class="pa-in" data-field="invert" ${cfg.invert ? 'checked' : ''}><label>Invert pattern</label></div>
              <div class="pa-field"><label><span>Motif thinning / thickening</span><span class="pa-val" data-for="motifThinPx"></span></label><input type="range" class="pa-in" data-field="motifThinPx" min="-12" max="12" step="1" value="${cfg.motifThinPx}"></div>
              <p class="pa-hint">0 keeps the motif footprint unchanged. Move right / positive to thin inward; move left / negative to thicken outward. Units are pixels in the motif itself, before Pattern scale, frame scale, or mesh scale are applied; the black outline is drawn afterward.</p>
              <div class="pa-field"><label><span>Overpass mask gap</span><span class="pa-val" data-for="overpassClearanceMultiplier"></span></label><input type="range" class="pa-in" data-field="overpassClearanceMultiplier" min="${OVERPASS_CLEARANCE_MIN}" max="${OVERPASS_CLEARANCE_MAX}" step="0.25" value="${cfg.overpassClearanceMultiplier}"></div>
              <p class="pa-hint">Used only when this pattern is pattern 2 / the overpass. 3× is the original minimum gap; 12× is the maximum. The value multiplies the normal black-outline width for the current use (clothing, animal paint, or verdigris).</p>
            </div>
            ${options.library ? `
            <div class="pa-card">
              <h3>Library</h3>
              <p class="pa-hint">${escapeHtml(options.library.readOnly ? 'Load a repo-authored pattern. Saving back to the repo is handled by this tool’s export buttons.' : 'Save this pattern to reuse later, or load one you’ve already saved or unlocked. Loading replaces the current motif and settings.')}</p>
              <div class="pa-libraryList"></div>
              ${options.library.readOnly ? '' : `
              <div class="pa-row" style="margin-top:9px">
                <input type="text" class="pa-libraryName" placeholder="Pattern name" maxlength="60">
                <button type="button" class="pa-btn secondary" data-act="saveToLibrary">Save to library</button>
              </div>`}
            </div>` : ''}
          </div>
          <div class="pa-col pa-rightCol">
            <div class="pa-stickyTop">
              <div class="pa-card">
                <h3><span>Preview</span><button type="button" class="pa-behindToggle" data-act="toggleBehindView" style="display:none">Behind view</button></h3>
                <p class="pa-hint pa-previewStatus">Draw a motif to preview.</p>
                <div class="pa-previewWrap"><canvas class="pa-preview" width="1" height="1"></canvas></div>
              </div>
            </div>
            <div class="pa-toolsRow">
                <div class="pa-card">
                  <h3>Motif</h3>
                  <p class="pa-hint">${escapeHtml(options.motifHint || 'Draw a solid black motif. This is the shape that gets placed and repeated.')}</p>
                  <div class="pa-canvasWrap"><canvas class="pa-sketch" width="${SKETCH_CANVAS_SIZE}" height="${SKETCH_CANVAS_SIZE}"></canvas><div class="pa-sketchBoundary"></div></div>
                  <p class="pa-hint" style="margin-top:5px">The dashed line marks where the brush's own input is confined — a stroke aimed right at that line still paints its full width, bleeding into the margin outside it instead of being clipped in half. The eraser isn't confined to it.</p>
                  <div class="pa-row" style="margin-top:9px">
                    <button type="button" class="pa-btn secondary pa-toolToggle active" data-tool="brush">Brush</button>
                    <button type="button" class="pa-btn secondary pa-toolToggle" data-tool="eraser">Eraser</button>
                    <button type="button" class="pa-btn secondary" data-act="clearSketch">Clear</button>
                  </div>
                  <div class="pa-row">
                    <button type="button" class="pa-btn secondary" data-act="undo" disabled>↶ Undo</button>
                    <button type="button" class="pa-btn secondary" data-act="redo" disabled>↷ Redo</button>
                  </div>
                  <div class="pa-field"><label><span>Brush size</span><span class="pa-brushSizeVal">${brushSize}px</span></label><input type="range" class="pa-brushSize" min="25" max="35" step="1" value="${brushSize}"></div>
                </div>
                <div class="pa-card">
                  <h3>Frame</h3>
                  <p class="pa-hint">Drag the middle to move this crop window over your drawing, drag the corner to rotate/resize it — or use the Frame sliders below for exact values. Smaller than the ink crops into it; larger leaves space around it. Whatever falls inside becomes the repeating unit; pick a shape below for how it tessellates.</p>
                  <div class="pa-canvasWrap"><canvas class="pa-frameCanvas" width="${SKETCH_CANVAS_SIZE}" height="${SKETCH_CANVAS_SIZE}"></canvas></div>
                  <p class="pa-frameReadout" data-frame-readout></p>
                  <div class="pa-row" style="margin-top:9px">
                    ${Object.entries(FRAME_SHAPES).map(([id, shape]) => `<button type="button" class="pa-btn secondary pa-shapeToggle${cfg.frameShape === id ? ' active' : ''}" data-shape="${id}">${escapeHtml(shape.label)}</button>`).join('')}
                  </div>
                  <div class="pa-field"><label><span>Frame X</span><span class="pa-val" data-for="frameX"></span></label><input type="range" class="pa-in" data-field="frameX" min="${-SKETCH_CANVAS_SIZE}" max="${SKETCH_CANVAS_SIZE}" step="1" value="${cfg.frameX}"></div>
                  <div class="pa-field"><label><span>Frame Y</span><span class="pa-val" data-for="frameY"></span></label><input type="range" class="pa-in" data-field="frameY" min="${-SKETCH_CANVAS_SIZE}" max="${SKETCH_CANVAS_SIZE}" step="1" value="${cfg.frameY}"></div>
                  <div class="pa-field"><label><span>Frame rotation</span><span class="pa-val" data-for="frameRotationDeg"></span></label><input type="range" class="pa-in" data-field="frameRotationDeg" min="-180" max="180" step="1" value="${cfg.frameRotationDeg}"></div>
                  <div class="pa-field"><label><span>Frame scale</span><span class="pa-val" data-for="frameScale"></span></label><input type="range" class="pa-in" data-field="frameScale" min="0.1" max="6" step="0.01" value="${cfg.frameScale}"></div>
                  <div class="pa-field"><label><span>Motif scale</span><span class="pa-val" data-for="motifScale"></span></label><input type="range" class="pa-in" data-field="motifScale" min="0.1" max="3" step="0.01" value="${cfg.motifScale}"></div>
                  <div class="pa-field"><label><span>Motif rotation</span><span class="pa-val" data-for="motifRotationDeg"></span></label><input type="range" class="pa-in" data-field="motifRotationDeg" min="-180" max="180" step="1" value="${cfg.motifRotationDeg}"></div>
                  <p class="pa-hint">Motif scale zooms the source ink inside the frame's fixed crop. Above 1× shows a larger portion of the ink but anything outside the frame is clipped; below 1× leaves more empty space inside the same cell. It never changes frame size or lattice spacing.</p>
                  <div class="pa-row">
                    <button type="button" class="pa-btn secondary" data-act="autoDetect">Auto-detect fit</button>
                    <button type="button" class="pa-btn secondary" data-act="randomFrame">Randomize framing</button>
                    <button type="button" class="pa-btn secondary" data-act="resetPlacement">Reset placement</button>
                  </div>
                  <p class="pa-hint">Auto-detect rotates the motif to whatever angle makes its own tight bounding box smallest, then resets the frame to a centered, ungapped crop at that angle — a quick starting point to drag from, not a final answer.</p>
                  <div class="pa-field"><label><span>Pattern scale</span><span class="pa-val" data-for="meshScale"></span></label><input type="range" class="pa-in" data-field="meshScale" min="${PATTERN_SCALE_MIN}" max="${PATTERN_SCALE_MAX}" step="0.01" value="${cfg.meshScale}"></div>
                  <div class="pa-field"><label><span>Pattern rotation</span><span class="pa-val" data-for="meshRotationDeg"></span></label><input type="range" class="pa-in" data-field="meshRotationDeg" min="-180" max="180" step="1" value="${cfg.meshRotationDeg}"></div>
                  <p class="pa-hint">Pattern scale/rotation zoom and turn the WHOLE tiled result as it sits on the item, after cropping — separate from the frame above, which only decides what one repeating unit contains.</p>
                </div>
            </div>
          </div>
        </div>
        <div class="pa-foot">
          <button type="button" class="pa-btn secondary" data-act="cancel">Cancel</button>
          <button type="button" class="pa-btn good" data-act="save">Save pattern</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const sketchCanvas = overlay.querySelector('.pa-sketch');
    const sketchCtx = sketchCanvas.getContext('2d', { willReadFrequently: true }); // This canvas is sampled repeatedly by motif detection, frame fitting, undo, and export.
    sketchCtx.lineCap = 'round';
    sketchCtx.lineJoin = 'round';
    const frameCanvas = overlay.querySelector('.pa-frameCanvas');
    const frameCtx = frameCanvas.getContext('2d');
    const frameReadout = overlay.querySelector('[data-frame-readout]');
    const undoBtn = overlay.querySelector('[data-act="undo"]');
    const redoBtn = overlay.querySelector('[data-act="redo"]');
    const previewCanvas = overlay.querySelector('.pa-preview');
    const previewCtx = previewCanvas.getContext('2d');
    const previewStatus = overlay.querySelector('.pa-previewStatus');
    const previewController = options.mountPreview?.(previewCanvas.parentElement); // Optional caller-owned interactive surface; image previews retain their existing path.
    const behindToggleBtn = overlay.querySelector('[data-act="toggleBehindView"]');
    if (typeof options.renderPreviewBehind === 'function') behindToggleBtn.style.display = '';

    function updateValLabels() {
      overlay.querySelectorAll('.pa-val').forEach(el => {
        const field = el.dataset.for;
        if (field === 'motifScale' || field === 'frameScale' || field === 'meshScale') el.textContent = `${Number(cfg[field]).toFixed(2)}×`;
        else if (field === 'overpassClearanceMultiplier') el.textContent = `${Number(cfg[field]).toFixed(2)}× outline`;
        else if (field === 'motifThinPx') {
          const amount = Math.round(Number(cfg[field]) || 0);
          el.textContent = amount > 0 ? `Thin ${amount} motif px` : amount < 0 ? `Thicken ${Math.abs(amount)} motif px` : '0 motif px';
        } else if (field === 'frameX' || field === 'frameY') el.textContent = `${Math.round(Number(cfg[field]) || 0)}px`;
        else el.textContent = `${cfg[field]}°`;
      });
    }
    syncInputsFromCfg(); // Initial full-circle rotation must also appear correctly in the signed slider.
    updateValLabels();

    function hasMotifInk() {
      try {
        const data = sketchCtx.getImageData(0, 0, SKETCH_CANVAS_SIZE, SKETCH_CANVAS_SIZE).data;
        for (let i = 3; i < data.length; i += 4) if (data[i] > 16) return true;
      } catch { /* ignore */ }
      return false;
    }

    function currentPatternData() {
      return {
        motifDataUrl: hasMotifInk() ? sketchCanvas.toDataURL('image/png') : null,
        motifScale: Number(cfg.motifScale),
        motifRotationDeg: Number(cfg.motifRotationDeg),
        tiling: options.forceTiling === false ? false : !!cfg.tiling, // Some callers (authored garment trim) deliberately own one fixed overlay and may never serialize a tiled motif.
        invert: !!cfg.invert,
        motifThinPx: Number(cfg.motifThinPx) || 0,
        frameShape: FRAME_SHAPES[cfg.frameShape] ? cfg.frameShape : 'square',
        frameX: Number(cfg.frameX) || 0,
        frameY: Number(cfg.frameY) || 0,
        frameRotationDeg: Number(cfg.frameRotationDeg) || 0,
        frameScale: Number(cfg.frameScale) || 1,
        ...(Number(cfg.frameRandomBaseScale) > 0 && Number.isFinite(Number(cfg.frameRandomBaseScale)) ? {frameRandomBaseScale:Number(cfg.frameRandomBaseScale)} : {}), // Preserve the pre-roll scale through the full author/save round trip.
        meshScale: clamp(Number(cfg.meshScale) || 1, PATTERN_SCALE_MIN, PATTERN_SCALE_MAX),
        meshRotationDeg: Number(cfg.meshRotationDeg) || 0,
        usageOffsetX: clamp(Number(cfg.usageOffsetX) || 0, -4096, 4096), // Keep saved instance placement when reopening the full author.
        usageOffsetY: clamp(Number(cfg.usageOffsetY) || 0, -4096, 4096),
        overpassClearanceMultiplier: clamp(Number(cfg.overpassClearanceMultiplier) || OVERPASS_CLEARANCE_MIN, OVERPASS_CLEARANCE_MIN, OVERPASS_CLEARANCE_MAX), // Saved on the pattern so every shared renderer and future unlocked slot-2 UI reads the same player-authored gap.
      };
    }

    let previewTimer = 0;
    function schedulePreview() {
      ++previewToken; // Reject an older asynchronous preview immediately, rather than waiting for the 160ms redraw debounce.
      window.clearTimeout(previewTimer);
      previewTimer = window.setTimeout(runPreview, 160);
    }

    async function runPreview() {
      const token = ++previewToken; // Even an empty sketch invalidates older asynchronous render results.
      const data = currentPatternData();
      const renderFn = previewView === 'behind' ? options.renderPreviewBehind : options.renderPreview;
      if (!data.motifDataUrl || typeof renderFn !== 'function' && !previewController) {
        if (!data.motifDataUrl) previewCtx.clearRect(0, 0, previewCanvas.width, previewCanvas.height); // Do not display an old preview beside a loading/failed motif.
        previewStatus.textContent = motifLoadPending ? 'Loading motif artwork…'
          : motifLoadError || (data.motifDataUrl ? 'Rendering preview…' : 'Draw a motif to preview.');
        return;
      }
      previewStatus.textContent = 'Rendering preview…';
      try {
        const rendered = previewController ? await previewController.update(data) : await renderFn(data);
        if (previewController) { if (!closed && token === previewToken) previewStatus.textContent = rendered?.status || options.previewHint || ''; return; }
        if (closed || token !== previewToken || !rendered) return;
        previewCanvas.width = rendered.width;
        previewCanvas.height = rendered.height;
        previewCtx.imageSmoothingEnabled = false;
        previewCtx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
        previewCtx.drawImage(rendered, 0, 0);
        previewStatus.textContent = '';
      } catch (err) {
        if (closed || token !== previewToken) return;
        previewStatus.textContent = `Preview failed: ${err.message || err}`;
        console.error('[PatternAuthoring] preview render failed', err);
      }
    }

    behindToggleBtn.addEventListener('click', () => {
      previewView = previewView === 'behind' ? 'front' : 'behind';
      behindToggleBtn.classList.toggle('active', previewView === 'behind');
      behindToggleBtn.textContent = previewView === 'behind' ? 'Front view' : 'Behind view';
      schedulePreview();
    });

    // ── Frame tool ───────────────────────────────────────────────────────
    // Draws the current motif (dimmed, for reference) plus the chosen
    // FRAME_SHAPES cell — a parallelogram spanned by basisU/basisV sized
    // from the ink's own tight bounds, exactly like buildPatternMask itself
    // computes it — transformed by frameX/frameY/frameRotationDeg/
    // frameScale, with two drag handles: the middle dot moves it (frameX/Y),
    // the corner dot rotates+scales it (frameRotationDeg/frameScale) in one
    // gesture, same as a resize handle in most drawing/slide tools.
    const FRAME_HANDLE_RADIUS = 7;
    let frameDrag = null; // { mode: 'translate'|'transform', startX, startY, startFrameX, startFrameY, baseCorner }

    // Ink bounds are measured AFTER rotating by motifRotationDeg (see
    // rotatedOpaqueBounds above) so this tool's own size/position reference
    // always matches what buildPatternMask/buildAuthoredClearedMask will
    // actually crop, whatever angle the motif is drawn at.
    function currentBasis() {
      let bbox = null;
      try {
        const rad = ((Number(cfg.motifRotationDeg) || 0) * Math.PI) / 180;
        bbox = rotatedOpaqueBounds(sketchCtx.getImageData(0, 0, SKETCH_CANVAS_SIZE, SKETCH_CANVAS_SIZE), rad);
      } catch { /* ignore */ }
      const w = bbox?.w || SKETCH_SIZE * 0.4, h = bbox?.h || SKETCH_SIZE * 0.4;
      const shape = frameShapeFor(cfg.frameShape);
      const { u, v } = shape.basis(w, h);
      return { shape, u, v, bbox, w, h };
    }

    // The frame's own (0,0) origin is the ink's own rotated-bounds center —
    // NOT the raw sketch canvas center — exactly matching
    // buildPatternMask's winCenterX/winCenterY (bbox.x0+bbox.w/2+frameX).
    // Anchoring on the canvas center instead (as this used to) drifts from
    // the real crop for any motif not drawn dead-center, which is how a
    // frame that visually looked clear of the ink could still catch a
    // sliver of it in the real render.
    function frameCenterScreen(bbox) {
      const originX = bbox ? bbox.x0 + bbox.w / 2 : SKETCH_CANVAS_SIZE / 2;
      const originY = bbox ? bbox.y0 + bbox.h / 2 : SKETCH_CANVAS_SIZE / 2;
      return { x: originX + (Number(cfg.frameX) || 0), y: originY + (Number(cfg.frameY) || 0) };
    }
    function rotatePoint(x, y, rad) {
      const c = Math.cos(rad), s = Math.sin(rad);
      return { x: x * c - y * s, y: x * s + y * c };
    }

    function drawFrameCanvas() {
      frameCtx.clearRect(0, 0, SKETCH_CANVAS_SIZE, SKETCH_CANVAS_SIZE);
      frameCtx.globalAlpha = 0.35;
      frameCtx.drawImage(sketchCanvas, 0, 0);
      frameCtx.globalAlpha = 1;

      const { shape, u, v, bbox, w, h } = currentBasis();
      const scale = Math.max(0.05, Number(cfg.frameScale) || 1);
      const rad = ((Number(cfg.frameRotationDeg) || 0) * Math.PI) / 180;
      const center = frameCenterScreen(bbox);
      const toScreen = (localX, localY) => {
        const spun = rotatePoint(localX * scale, localY * scale, rad);
        return { x: center.x + spun.x, y: center.y + spun.y };
      };
      // Corners of the full basisU/basisV rectangle, centered on the
      // frame's own origin — used for the drag handles always, and (for a
      // shape with no polygon of its own, e.g. square/brick) the outline.
      const rectCorner = (bu, bv) => toScreen(u.x * bu + v.x * bv, u.y * bu + v.y * bv);
      const p11 = rectCorner(0.5, 0.5);

      function tracePolygon(points) {
        frameCtx.beginPath();
        points.forEach((p, i) => {
          const pt = toScreen(p.x - w / 2, p.y - h / 2);
          if (i === 0) frameCtx.moveTo(pt.x, pt.y); else frameCtx.lineTo(pt.x, pt.y);
        });
        frameCtx.closePath();
      }
      // Filling ONLY the primary polygon (never its paired 180°-partner)
      // is what actually makes a triangle/trapezoid frame look like the
      // shape it's named after — the crop window is that one shape, full
      // stop. Filling both halves used to be how this drew (to prove the
      // pairing tiles seamlessly), but for a paired shape that always
      // covers the whole bounding rectangle either way, so it read as "a
      // square with a diagonal," not a triangle — exactly backwards from
      // what this tool is for now that the frame IS the crop, not just a
      // tiling-pitch guide. The partner still gets a thin, unfilled
      // outline so its existence isn't hidden, just not confused with the
      // frame itself.
      const polygon = shape.polygon ? shape.polygon(w, h) : null;
      frameCtx.save();
      frameCtx.lineWidth = 1.5;
      frameCtx.setLineDash([4, 3]);
      if (polygon) {
        if (shape.paired) {
          // The 180°-partner — this same polygon rotated about the cell's
          // own center (w/2,h/2), mirroring exactly how buildPatternMask/
          // buildAuthoredClearedMask stamp it — outlined only, dimmer than
          // the frame itself, so it reads as "also tiles here" rather than
          // "also part of the crop."
          tracePolygon(polygon.map(p => ({ x: w - p.x, y: h - p.y })));
          frameCtx.strokeStyle = 'rgba(255,255,255,.28)';
          frameCtx.stroke();
        }
        tracePolygon(polygon);
        frameCtx.fillStyle = 'rgba(90,140,235,.45)';
        frameCtx.strokeStyle = '#5a8ceb';
        frameCtx.fill();
        frameCtx.stroke();
      } else {
        tracePolygon([{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }]);
        frameCtx.strokeStyle = '#7fc7bc';
        frameCtx.stroke();
      }
      frameCtx.restore();

      // Translate handle (center) and rotate+scale handle (far corner).
      frameCtx.fillStyle = '#7fc7bc';
      frameCtx.beginPath(); frameCtx.arc(center.x, center.y, FRAME_HANDLE_RADIUS, 0, Math.PI * 2); frameCtx.fill();
      frameCtx.fillStyle = '#e8b34a';
      frameCtx.beginPath(); frameCtx.arc(p11.x, p11.y, FRAME_HANDLE_RADIUS, 0, Math.PI * 2); frameCtx.fill();

      frameReadout.textContent = `${shape.label} · ${scale.toFixed(2)}× · ${Math.round((Number(cfg.frameRotationDeg) || 0))}°`;
    }

    function frameCanvasPoint(evt) {
      const rect = frameCanvas.getBoundingClientRect();
      return {
        x: ((evt.clientX - rect.left) / rect.width) * SKETCH_CANVAS_SIZE,
        y: ((evt.clientY - rect.top) / rect.height) * SKETCH_CANVAS_SIZE,
      };
    }

    frameCanvas.addEventListener('pointerdown', evt => {
      evt.preventDefault();
      const pt = frameCanvasPoint(evt);
      const { u, v, bbox } = currentBasis();
      const center = frameCenterScreen(bbox);
      const scale = Math.max(0.05, Number(cfg.frameScale) || 1);
      const rad = ((Number(cfg.frameRotationDeg) || 0) * Math.PI) / 180;
      const baseCorner = { x: (u.x + v.x) / 2, y: (u.y + v.y) / 2 }; // Unrotated, unscaled — the reference the corner handle's drag is measured against.
      const cornerLocal = rotatePoint(baseCorner.x * scale, baseCorner.y * scale, rad);
      const cornerScreen = { x: center.x + cornerLocal.x, y: center.y + cornerLocal.y };
      const distTo = p => Math.hypot(pt.x - p.x, pt.y - p.y);
      try { frameCanvas.setPointerCapture?.(evt.pointerId); } catch { /* not every pointer sequence supports capture */ }
      if (distTo(cornerScreen) <= FRAME_HANDLE_RADIUS * 2.2) {
        frameDrag = { mode: 'transform', center, baseCorner };
      } else {
        frameDrag = { mode: 'translate', startPt: pt, startFrameX: Number(cfg.frameX) || 0, startFrameY: Number(cfg.frameY) || 0 };
      }
    });
    frameCanvas.addEventListener('pointermove', evt => {
      if (!frameDrag) return;
      evt.preventDefault();
      const pt = frameCanvasPoint(evt);
      loadedLibraryId = null;
      if (frameDrag.mode === 'translate') {
        cfg.frameX = frameDrag.startFrameX + (pt.x - frameDrag.startPt.x);
        cfg.frameY = frameDrag.startFrameY + (pt.y - frameDrag.startPt.y);
      } else {
        const vec = { x: pt.x - frameDrag.center.x, y: pt.y - frameDrag.center.y };
        const baseAngle = Math.atan2(frameDrag.baseCorner.y, frameDrag.baseCorner.x);
        const baseLen = Math.hypot(frameDrag.baseCorner.x, frameDrag.baseCorner.y) || 1;
        const pointerAngle = Math.atan2(vec.y, vec.x);
        cfg.frameRotationDeg = Math.round(((pointerAngle - baseAngle) * 180) / Math.PI);
        cfg.frameScale = clamp(Math.hypot(vec.x, vec.y) / baseLen, 0.1, 6);
        cfg.frameRandomBaseScale = null; // Explicitly resizing establishes a fresh authored baseline.
      }
      syncInputsFromCfg();
      updateValLabels();
      drawFrameCanvas();
      schedulePreview();
    });
    function endFrameDrag() { frameDrag = null; }
    frameCanvas.addEventListener('pointerup', endFrameDrag);
    frameCanvas.addEventListener('pointerleave', endFrameDrag);
    frameCanvas.addEventListener('pointercancel', endFrameDrag);

    overlay.querySelectorAll('.pa-shapeToggle').forEach(btn => {
      btn.addEventListener('click', () => {
        cfg.frameShape = btn.dataset.shape;
        loadedLibraryId = null;
        overlay.querySelectorAll('.pa-shapeToggle').forEach(b => b.classList.toggle('active', b === btn));
        drawFrameCanvas();
        schedulePreview();
      });
    });

    // ── Sketch undo/redo ─────────────────────────────────────────────────
    function snapshotSketch() {
      try { return sketchCtx.getImageData(0, 0, SKETCH_CANVAS_SIZE, SKETCH_CANVAS_SIZE); } catch { return null; }
    }
    function restoreSketch(imageData) {
      if (!imageData) return;
      sketchCtx.clearRect(0, 0, SKETCH_CANVAS_SIZE, SKETCH_CANVAS_SIZE);
      sketchCtx.putImageData(imageData, 0, 0);
    }
    function updateUndoRedoButtons() {
      undoBtn.disabled = !undoStack.length;
      redoBtn.disabled = !redoStack.length;
    }
    // Called right BEFORE any sketch-mutating action so that action can be
    // undone back to this exact state.
    function pushUndo() {
      const snap = snapshotSketch();
      if (!snap) return;
      undoStack.push(snap);
      if (undoStack.length > UNDO_LIMIT) undoStack.shift();
      redoStack = [];
      updateUndoRedoButtons();
    }
    undoBtn.addEventListener('click', () => {
      if (!undoStack.length) return;
      motifLoadRevision++;
      motifLoadPending = false;
      motifLoadError = '';
      const current = snapshotSketch();
      const previous = undoStack.pop();
      if (current) redoStack.push(current);
      restoreSketch(previous);
      loadedLibraryId = null;
      updateUndoRedoButtons();
      drawFrameCanvas();
      schedulePreview();
    });
    redoBtn.addEventListener('click', () => {
      if (!redoStack.length) return;
      motifLoadRevision++;
      motifLoadPending = false;
      motifLoadError = '';
      const current = snapshotSketch();
      const next = redoStack.pop();
      if (current) undoStack.push(current);
      restoreSketch(next);
      loadedLibraryId = null;
      updateUndoRedoButtons();
      drawFrameCanvas();
      schedulePreview();
    });

    // ── Motif sketch input ──────────────────────────────────────────────
    // The brush's own input coordinate is confined to the marked inner
    // SKETCH_SIZE square (see .pa-sketchBoundary) — the rendered stroke
    // still bleeds up to SKETCH_PAD px beyond that into the margin, since
    // the canvas itself is SKETCH_CANVAS_SIZE and nothing clips it there.
    // The eraser isn't confined, so any ink that bled into the margin is
    // still reachable to clean up.
    function sketchPoint(evt) {
      const rect = sketchCanvas.getBoundingClientRect();
      let x = ((evt.clientX - rect.left) / rect.width) * SKETCH_CANVAS_SIZE;
      let y = ((evt.clientY - rect.top) / rect.height) * SKETCH_CANVAS_SIZE;
      if (brushMode !== 'eraser') {
        x = clamp(x, SKETCH_PAD, SKETCH_PAD + SKETCH_SIZE);
        y = clamp(y, SKETCH_PAD, SKETCH_PAD + SKETCH_SIZE);
      }
      return { x, y };
    }
    function strokeTo(pt) {
      sketchCtx.globalCompositeOperation = brushMode === 'eraser' ? 'destination-out' : 'source-over';
      sketchCtx.strokeStyle = '#000';
      sketchCtx.fillStyle = '#000';
      sketchCtx.lineWidth = brushSize;
      sketchCtx.beginPath();
      if (lastPt) {
        sketchCtx.moveTo(lastPt.x, lastPt.y);
        sketchCtx.lineTo(pt.x, pt.y);
        sketchCtx.stroke();
      } else {
        sketchCtx.arc(pt.x, pt.y, brushSize / 2, 0, Math.PI * 2);
        sketchCtx.fill();
      }
      lastPt = pt;
    }
    sketchCanvas.addEventListener('pointerdown', evt => {
      evt.preventDefault();
      motifLoadRevision++;
      motifLoadPending = false;
      motifLoadError = '';
      pushUndo();
      drawing = true;
      lastPt = null;
      try { sketchCanvas.setPointerCapture?.(evt.pointerId); } catch { /* not every pointer sequence supports capture */ }
      strokeTo(sketchPoint(evt));
    });
    sketchCanvas.addEventListener('pointermove', evt => {
      if (!drawing) return;
      evt.preventDefault();
      strokeTo(sketchPoint(evt));
      drawFrameCanvas();
    });
    function endStroke() {
      if (!drawing) return;
      drawing = false;
      lastPt = null;
      loadedLibraryId = null;
      drawFrameCanvas();
      schedulePreview();
    }
    sketchCanvas.addEventListener('pointerup', endStroke);
    sketchCanvas.addEventListener('pointerleave', endStroke);
    sketchCanvas.addEventListener('pointercancel', endStroke);

    // Shared by the initial load below and by "Load" in the Library card —
    // NOT used by "Reset placement", which deliberately leaves whatever is
    // currently drawn on the sketchpad untouched.
    function drawMotifImageIntoSketch(source) {
      const revision = ++motifLoadRevision;
      motifLoadPending = !!source;
      motifLoadError = '';
      pushUndo();
      sketchCtx.clearRect(0, 0, SKETCH_CANVAS_SIZE, SKETCH_CANVAS_SIZE); // A new selection replaces the old sketch immediately; failed imports cannot reuse its pixels.
      previewCtx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
      drawFrameCanvas();
      schedulePreview();
      if (!source) return;
      const img = new Image();
      img.crossOrigin = 'anonymous'; // Repo-unlocked patterns use PNG URLs; their pixels must stay readable for saving and previewing.
      img.onload = () => {
        if (closed || revision !== motifLoadRevision) return;
        sketchCtx.clearRect(0, 0, SKETCH_CANVAS_SIZE, SKETCH_CANVAS_SIZE);
        sketchCtx.globalCompositeOperation = 'source-over';
        // Drawn at native size, centered on the canvas — a legacy SKETCH_SIZE
        // (192x192) motif from before this margin existed lands centered
        // inside the dashed boundary exactly where it always was, rather than
        // being stretched to fill the new, larger canvas.
        const w = img.naturalWidth || img.width || SKETCH_SIZE, h = img.naturalHeight || img.height || SKETCH_SIZE;
        sketchCtx.drawImage(img, (SKETCH_CANVAS_SIZE - w) / 2, (SKETCH_CANVAS_SIZE - h) / 2, w, h);
        motifLoadPending = false;
        drawFrameCanvas();
        schedulePreview();
      };
      img.onerror = () => {
        if (closed || revision !== motifLoadRevision) return;
        motifLoadPending = false;
        loadedLibraryId = null;
        motifLoadError = 'Could not load motif artwork. Check your connection and try Load again.';
        previewStatus.textContent = motifLoadError;
      };
      img.src = source;
    }
    function syncInputsFromCfg() {
      overlay.querySelectorAll('.pa-in[data-field]').forEach(input => {
        const field = input.dataset.field;
        if (input.type === 'checkbox') input.checked = cfg[field];
        else if (field === 'frameRotationDeg') input.value = ((Number(cfg[field]) + 180) % 360 + 360) % 360 - 180; // Display the equivalent signed angle for saved full-circle rolls.
        else input.value = cfg[field];
      });
      overlay.querySelectorAll('.pa-shapeToggle').forEach(btn => btn.classList.toggle('active', btn.dataset.shape === cfg.frameShape));
    }
    // Replaces the motif AND every placement setting with a previously
    // saved/unlocked library entry (or, at open time, this session's own
    // initialPattern) — the same merge-onto-defaults cfg already got built
    // with, so a library pattern authored before some newer field existed
    // still loads sane values for it.
    function applyPatternData(data) {
      Object.assign(cfg, PATTERN_DEFAULTS, { motifDataUrl: null, motifUrl: null }, legacyFrameFields(data) || {}); // Clear the previous image source: repo PNGs must not reuse a preceding saved motif's embedded data URL.
      cfg.meshScale = clamp(Number(cfg.meshScale) || 1, PATTERN_SCALE_MIN, PATTERN_SCALE_MAX); // Library/legacy loads retain their stored normalized value when valid and clamp only outside the authored range.
      cfg.overpassClearanceMultiplier = clamp(Number(cfg.overpassClearanceMultiplier) || OVERPASS_CLEARANCE_MIN, OVERPASS_CLEARANCE_MIN, OVERPASS_CLEARANCE_MAX); // Old patterns without the field inherit the former fixed 3× behavior.
      syncInputsFromCfg();
      updateValLabels();
      drawMotifImageIntoSketch(cfg.motifDataUrl || cfg.motifUrl);
    }

    if (cfg.motifDataUrl || cfg.motifUrl) drawMotifImageIntoSketch(cfg.motifDataUrl || cfg.motifUrl);
    else drawFrameCanvas();
    updateUndoRedoButtons();

    overlay.querySelectorAll('.pa-toolToggle').forEach(btn => {
      btn.addEventListener('click', () => {
        brushMode = btn.dataset.tool;
        overlay.querySelectorAll('.pa-toolToggle').forEach(b => b.classList.toggle('active', b === btn));
      });
    });
    overlay.querySelector('.pa-brushSize').addEventListener('input', evt => {
      brushSize = Number(evt.target.value) || 1;
      overlay.querySelector('.pa-brushSizeVal').textContent = `${brushSize}px`;
    });
    overlay.querySelector('[data-act="clearSketch"]').addEventListener('click', () => {
      motifLoadRevision++;
      motifLoadPending = false;
      motifLoadError = '';
      pushUndo();
      sketchCtx.clearRect(0, 0, SKETCH_CANVAS_SIZE, SKETCH_CANVAS_SIZE);
      loadedLibraryId = null;
      drawFrameCanvas();
      schedulePreview();
    });

    overlay.querySelectorAll('.pa-in[data-field]').forEach(input => {
      input.addEventListener('input', () => {
        const field = input.dataset.field;
        if (input.type === 'checkbox') cfg[field] = input.checked;
        else if (input.tagName === 'SELECT') cfg[field] = input.value;
        else cfg[field] = Number(input.value);
        if (field === 'frameScale') cfg.frameRandomBaseScale = null; // Manual scale changes supersede prior randomization.
        loadedLibraryId = null;
        updateValLabels();
        drawFrameCanvas();
        schedulePreview();
      });
    });

    // Finds the rotation angle (0-175°, checked every 5°) that makes the
    // ink's own axis-aligned bounding box smallest — a "rotating calipers"
    // tight fit, in spirit the same thing the old auto-fit triangle search
    // did automatically (find the orientation the ink sits most snugly at)
    // without resurrecting that convex-hull/minimum-triangle machinery.
    // Applied as motifRotationDeg (not frameRotationDeg) because that's the
    // field the bbox measurement itself is actually taken *after* applying
    // (see buildPatternMask's prepare()) — the tightest bbox at this angle
    // becomes the frame's own reference size once frameScale resets to 1.
    overlay.querySelector('[data-act="autoDetect"]').addEventListener('click', () => {
      let imageData;
      try { imageData = sketchCtx.getImageData(0, 0, SKETCH_CANVAS_SIZE, SKETCH_CANVAS_SIZE); } catch { return; }
      const { data, width, height } = imageData;
      const pts = [];
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 16) pts.push({ x, y });
      if (!pts.length) return;
      const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length, cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
      let best = null;
      for (let deg = 0; deg < 180; deg += 5) {
        const rad = (deg * Math.PI) / 180, c = Math.cos(rad), s = Math.sin(rad);
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const p of pts) {
          const dx = p.x - cx, dy = p.y - cy;
          const rx = dx * c - dy * s, ry = dx * s + dy * c; // Same forward rotation ctx.rotate(rad) applies when drawing.
          if (rx < minX) minX = rx; if (rx > maxX) maxX = rx;
          if (ry < minY) minY = ry; if (ry > maxY) maxY = ry;
        }
        const area = (maxX - minX) * (maxY - minY);
        if (!best || area < best.area) best = { deg, area };
      }
      cfg.motifRotationDeg = best.deg;
      cfg.frameShape = PATTERN_DEFAULTS.frameShape;
      cfg.frameX = PATTERN_DEFAULTS.frameX;
      cfg.frameY = PATTERN_DEFAULTS.frameY;
      cfg.frameRotationDeg = PATTERN_DEFAULTS.frameRotationDeg;
      cfg.frameScale = PATTERN_DEFAULTS.frameScale;
      cfg.frameRandomBaseScale = null; // Auto-fit restores an authored scale instead of a previous motif's baseline.
      loadedLibraryId = null;
      syncInputsFromCfg();
      updateValLabels();
      drawFrameCanvas();
      schedulePreview();
    });

    overlay.querySelector('[data-act="randomFrame"]').addEventListener('click', () => {
      // Manual resizing and motif loads explicitly reset the persisted baseline.
      Object.assign(cfg, randomizeFrame(cfg));
      syncInputsFromCfg();
      loadedLibraryId = null;
      updateValLabels();
      drawFrameCanvas();
      schedulePreview();
    });

    overlay.querySelector('[data-act="resetPlacement"]').addEventListener('click', () => {
      Object.assign(cfg, {
        motifScale: PATTERN_DEFAULTS.motifScale,
        motifRotationDeg: PATTERN_DEFAULTS.motifRotationDeg,
        frameShape: PATTERN_DEFAULTS.frameShape,
        frameX: PATTERN_DEFAULTS.frameX,
        frameY: PATTERN_DEFAULTS.frameY,
        frameRotationDeg: PATTERN_DEFAULTS.frameRotationDeg,
        frameScale: PATTERN_DEFAULTS.frameScale,
        frameRandomBaseScale: null, // Reset placement must also forget the previous randomization baseline.
      });
      loadedLibraryId = null;
      syncInputsFromCfg();
      updateValLabels();
      drawFrameCanvas();
      schedulePreview();
    });

    // ── Library (only wired up when the caller passes options.library —
    // see pattern-library.js and metal-craft-shop.js) ───────────────────
    function renderLibraryList() {
      const container = overlay.querySelector('.pa-libraryList');
      if (!container || !options.library) return;
      const entries = options.library.list?.() || [];
      container.innerHTML = '';
      if (!entries.length) {
        container.innerHTML = '<p class="pa-hint" style="margin:0">No saved or unlocked patterns yet.</p>';
        return;
      }
      entries.forEach(entry => {
        const row = document.createElement('div');
        row.className = 'pa-libraryRow';
        row.innerHTML = `
          <span class="pa-libLabel">${escapeHtml(entry.label)}${entry.source === 'catalog' ? ' 🔓' : ''}</span>
          <button type="button" class="pa-btn secondary" data-lib-load="${escapeHtml(entry.id)}">Load</button>
          ${entry.removable && !options.library.readOnly ? `<button type="button" class="pa-btn secondary" data-lib-remove="${escapeHtml(entry.id)}">✕</button>` : ''}
        `;
        container.appendChild(row);
      });
      container.querySelectorAll('[data-lib-load]').forEach(btn => {
        btn.addEventListener('click', () => {
          const data = options.library.get?.(btn.dataset.libLoad);
          if (data) { applyPatternData(data); loadedLibraryId = btn.dataset.libLoad; }
        });
      });
      container.querySelectorAll('[data-lib-remove]').forEach(btn => {
        btn.addEventListener('click', () => {
          options.library.remove?.(btn.dataset.libRemove);
          renderLibraryList();
        });
      });
    }
    if (options.library) {
      renderLibraryList();
      overlay.querySelector('[data-act="saveToLibrary"]')?.addEventListener('click', () => {
        if (motifLoadPending) { previewStatus.textContent = 'Motif is still loading; save once it appears.'; return; }
        const data = currentPatternData();
        if (!data.motifDataUrl) { previewStatus.textContent = 'Draw a motif before saving to the library.'; return; }
        const nameInput = overlay.querySelector('.pa-libraryName');
        const label = nameInput.value.trim() || 'Untitled pattern';
        options.library.save?.(label, data);
        nameInput.value = '';
        renderLibraryList();
      });
    }

    function close() {
      if (closed) return;
      closed = true;
      motifLoadRevision++;
      motifLoadPending = false;
      window.clearTimeout(previewTimer);
      previewController?.dispose?.(); // Release caller-owned WebGL resources on save, cancel, Escape, or backdrop close.
      overlay.remove();
      document.removeEventListener('keydown', onKeydown);
    }
    function onKeydown(evt) {
      if (evt.key === 'Escape') { options.onCancel?.(); close(); }
    }
    document.addEventListener('keydown', onKeydown);

    overlay.querySelector('.pa-close').addEventListener('click', () => { options.onCancel?.(); close(); });
    overlay.querySelector('[data-act="cancel"]').addEventListener('click', () => { options.onCancel?.(); close(); });
    overlay.addEventListener('click', evt => { if (evt.target === overlay) { options.onCancel?.(); close(); } });

    overlay.querySelector('[data-act="save"]').addEventListener('click', async () => {
      if (motifLoadPending) { previewStatus.textContent = 'Motif is still loading; save once it appears.'; return; }
      const data = currentPatternData();
      if (!data.motifDataUrl) { previewStatus.textContent = 'Draw a motif before saving.'; return; }
      if (typeof options.onSave !== 'function') { close(); return; }
      const outgoing = loadedLibraryId || options.offloadCustomMotif === false ? data : await offloadMotif(data);
      const result = await options.onSave(outgoing, loadedLibraryId);
      if (result !== false) close();
    });

    schedulePreview();
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  // Same shrink-only frame scale and full-circle rotation used by BanditRankWardrobe.
  // A reroll uses the last manually/authored scale rather than shrinking indefinitely.
  function randomizeFrame(pattern, rnd = Math.random, baseScale = pattern?.frameRandomBaseScale ?? pattern?.frameScale ?? pattern?.patternScale) {
    if (!pattern) return null;
    const migrated = legacyFrameFields(pattern); // Preserve legacy offsets when introducing the modern frame shape.
    const baseline = Math.max(0.05, Number(baseScale) || 1); // Saved on the instance so reopening a menu cannot cause cumulative shrinkage.
    return { ...migrated,
      frameRandomBaseScale: baseline,
      frameScale: Number(Math.max(.05, baseline * (0.4 + 0.6 * rnd())).toFixed(4)),
      frameRotationDeg: Math.round(rnd() * 3600) / 10,
    };
  }

  function createFrameReroller() {
    let previous = null, baseline = 1; // The last roll and its authored scale, used only during this menu's lifetime.
    return (pattern, rnd = Math.random) => {
      if (!pattern) return null;
      const migrated = legacyFrameFields(pattern); // Compare the same representation used by rendering.
      const identity = [migrated.repoPatternId, migrated.customMotifId, migrated.motifUrl, migrated.motifDataUrl, migrated.frameShape, migrated.frameX, migrated.frameY];
      const sameSource = previous && identity.every((value, index) => value === previous.identity[index]);
      if (!sameSource) baseline = pattern.frameRandomBaseScale ?? migrated.frameScale ?? 1;
      else if (migrated.frameScale !== previous.scale || migrated.frameRotationDeg !== previous.rotation) {
        baseline = migrated.frameScale ?? 1; // A manual frame edit establishes a new baseline.
      }
      const next = randomizeFrame(pattern, rnd, baseline);
      previous = { identity, scale: next.frameScale, rotation: next.frameRotationDeg };
      return next;
    };
  }

  // Instance-only pattern placement tweaks. Crafting menus keep the motif/library source intact.
  const QUICK_TRANSFORMS = Object.freeze([
    { key: 'meshScale', label: 'Pattern scale', min: .4, max: 3.2, step: .05, fallback: 1, unit: '×' },
    { key: 'motifScale', label: 'Motif scale', min: .1, max: 3, step: .05, fallback: 1, unit: '×' },
    { key: 'usageOffsetY', label: 'Translate pattern Y', min: -512, max: 512, step: 4, fallback: 0, unit: 'px' },
    { key: 'usageOffsetX', label: 'Translate pattern X', min: -512, max: 512, step: 4, fallback: 0, unit: 'px' },
    { key: 'meshRotationDeg', label: 'Rotate pattern', min: -180, max: 180, step: 5, fallback: 0, unit: '°' },
  ]);
  const quickClamp = (value, spec) => Math.min(spec.max, Math.max(spec.min, Number.isFinite(Number(value)) ? Number(value) : spec.fallback)); // Shared numeric validation for text and controller inputs.

  function addArrowButtons(host) {
    if (!host) return;
    for (const input of host.querySelectorAll('input[type="range"]')) {
      if (input.dataset.arrowButtons === 'yes') continue;
      input.dataset.arrowButtons = 'yes';
      const wrap = document.createElement('span'); // Keeps the existing range slider between two controller-focusable step buttons.
      wrap.style.cssText = 'display:inline-flex;align-items:center;gap:4px;max-width:100%;';
      input.before(wrap); wrap.appendChild(input);
      for (const direction of [-1, 1]) {
        const button = document.createElement('button'); // Native buttons participate in controller/keyboard focus navigation.
        button.type = 'button'; button.textContent = direction < 0 ? '‹' : '›';
        button.setAttribute('aria-label', (direction < 0 ? 'Decrease ' : 'Increase ') + (input.getAttribute('aria-label') || 'pattern setting'));
        button.style.cssText = 'min-width:30px;min-height:30px;padding:2px 6px;border:1px solid #78908b;border-radius:6px;background:#22302f;color:#fff;cursor:pointer;';
        button.addEventListener('click', () => {
          if (input.disabled) return;
          const step = Number(input.step) > 0 ? Number(input.step) : .1; // Re-read step and limits because editors update range bounds on selection.
          const min = Number.isFinite(Number(input.min)) && input.min !== '' ? Number(input.min) : -Infinity;
          const max = Number.isFinite(Number(input.max)) && input.max !== '' ? Number(input.max) : Infinity;
          const next = Math.min(max, Math.max(min, Number((Number(input.value) + direction * step).toFixed(5))));
          input.value = String(next);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        });
        if (direction < 0) wrap.prepend(button); else wrap.appendChild(button);
      }
    }
  }

  function mountQuickControls(host, options = {}) {
    if (!host || typeof options.getPattern !== 'function' || typeof options.onChange !== 'function') return null;
    const details = document.createElement('details'); // Visible outside Author Pattern; expandable without losing controller focus.
    details.open = false; // Advanced manual placement is opt-in; the simple reroll is always outside this disclosure.
    details.className = 'pattern-quick-controls';
    details.style.cssText = 'margin:7px 0;padding:7px;border:1px solid #627d78;border-radius:8px;color:inherit;';
    const summary = document.createElement('summary'); // A normal focusable disclosure for compact/mobile menus.
    summary.textContent = options.summary || ('Advanced: ' + (options.title || 'Pattern placement')); // Callers may name the disclosure in their own words.
    summary.style.cssText = 'cursor:pointer;font-weight:650;margin-bottom:6px;';
    details.appendChild(summary);
    let reroll = createFrameReroller(); // Independent per pattern role; reset when this assignment is cleared.
    const randomButton = document.createElement('button');
    randomButton.type = 'button';
    randomButton.className = 'pattern-random-frame';
    const roleName = String(options.title || '').replace(/\s+placement$/i, ''); // Distinguishes primary, overpass and fused motifs without requiring the advanced controls.
    randomButton.textContent = options.randomLabel || (roleName ? 'Randomize framing — ' + roleName : 'Randomize framing');
    randomButton.style.cssText = 'min-height:30px;padding:4px 8px;margin-bottom:4px;border:1px solid #78908b;border-radius:6px;background:#22302f;color:#fff;cursor:pointer;';
    randomButton.addEventListener('click', () => {
      const updated = reroll(options.getPattern());
      if (!updated) return;
      options.onChange(updated);
      refresh();
    });
    (options.randomHost || host).appendChild(randomButton); // Native standalone action, never inside Author Pattern or the manual placement disclosure.
    const inputs = new Map(); // Keyed controls are refreshed after a source pattern is selected or an editor save completes.
    for (const spec of QUICK_TRANSFORMS) {
      const row = document.createElement('div'); // Every quick setting is individually keyboard/controller accessible.
      row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:5px;margin:5px 0;';
      const label = document.createElement('label');
      label.textContent = spec.label;
      label.style.cssText = 'font-size:12px;flex:1 1 115px;';
      const group = document.createElement('span');
      group.style.cssText = 'display:inline-flex;align-items:center;gap:3px;';
      const input = document.createElement('input'); // Numeric entry allows precise adjustments on touch/desktop as well as buttons.
      input.type = 'number'; input.min = spec.min; input.max = spec.max; input.step = spec.step;
      input.setAttribute('aria-label', spec.label);
      input.style.cssText = 'box-sizing:border-box;width:70px;min-height:30px;padding:3px;background:#182625;color:#fff;border:1px solid #718d87;border-radius:5px;';
      inputs.set(spec.key, input);
      const change = value => {
        const pattern = options.getPattern();
        if (!pattern) return;
        const updated = { ...pattern, [spec.key]: quickClamp(value, spec) }; // Snapshot override, never mutating a library definition.
        options.onChange(updated);
        refresh();
      };
      input.addEventListener('change', () => change(input.value));
      for (const direction of [-1, 1]) {
        const button = document.createElement('button');
        button.type = 'button'; button.textContent = direction < 0 ? '‹' : '›';
        button.setAttribute('aria-label', (direction < 0 ? 'Decrease ' : 'Increase ') + spec.label);
        button.style.cssText = 'min-width:30px;min-height:30px;padding:2px 6px;border:1px solid #78908b;border-radius:6px;background:#22302f;color:#fff;cursor:pointer;';
        button.addEventListener('click', () => change(quickClamp(inputs.get(spec.key).value, spec) + direction * spec.step));
        if (direction < 0) group.appendChild(button);
        else { group.appendChild(input); group.appendChild(button); }
      }
      const unit = document.createElement('span'); unit.textContent = spec.unit; unit.style.fontSize = '11px';
      group.appendChild(unit); row.append(label, group); details.appendChild(row);
    }
    host.appendChild(details);
    function refresh() {
      const pattern = options.getPattern();
      details.hidden = !pattern;
      randomButton.disabled = !pattern;
      randomButton.hidden = !pattern;
      randomButton.style.display = pattern ? '' : 'none';
      if (!pattern) reroll = createFrameReroller();
      for (const spec of QUICK_TRANSFORMS) {
        const input = inputs.get(spec.key);
        input.disabled = !pattern;
        if (pattern && document.activeElement !== input) input.value = String(quickClamp(pattern[spec.key] ?? spec.fallback, spec));
      }
    }
    refresh();
    return { element: details, randomButton, refresh };
  }

  window.PatternQuickControls = Object.freeze({ mount: mountQuickControls, addArrowButtons, randomizeFrame, createFrameReroller });

  window.PatternAuthoring = { openEditor };
})();
