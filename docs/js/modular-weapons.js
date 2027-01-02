// Foundry composition and deterministic gear definitions. No per-frame composition work.
(function (global) {
  'use strict';
  const SCHEMA = 'hobunji_modular_weapons.v2'; // Validated editor import format.
  const DRAFT_KEY = 'hobunji.modularWeapons.v5'; // New authored companion mounts and explicit pair layering.
  const KYLIE_TOOL_MIGRATION_KEY = 'hobunji.modularWeapons.kylieToolWorthy.v1'; // Upgrade old local drafts once without permanently locking the editor checkbox.
  const PICK_SHAFT_MIGRATION_KEY = 'hobunji.modularWeapons.pickShovelForgeable.v1'; // One-time editor-only lift for saved local drafts; later explicit authoring is respected.
  const WAR_CLEAVER_SHAFT_MIGRATION_KEY = 'hobunji.modularWeapons.warCleaverForgeable.v1'; // Enable the shipped War-cleaver haft in old browser drafts without repeatedly overriding editor choices.
  const COMPANION_TANG_DIRECTION_MIGRATION_KEY = 'hobunji.modularWeapons.companionTangDirection.v1'; // Prevents replaying the one-time arrow repair over subsequent author edits.
  const SPIKED_SWEEP_MIGRATION_KEY = 'hobunji.modularWeapons.spikedHeadSweep.v1'; // Correct stale local thrust settings once without locking future intentional edits.
  const PAIR_FIT_MIGRATION_KEY = 'hobunji.modularWeapons.authoredPerpendicularPairFits.v1'; // Adopt the new neutral-angle pair fits only once for preexisting browser drafts.
  const CORRECTED_COMPANION_TANG_SHAFTS = new Set(['fishing-mace', 'warhammer', 'bgungku', 'hatchet', 'hoe', 'pick-shovel']); // Only the six shipped automatically generated sideways tangs require reversed arrow direction.
  const PAIR_VISUAL_FIELDS = Object.freeze(["scaleX","scaleY","flipX","flipY","x","y","rotation","layerOrder"]); // Source-to-head corrections only; weapon behavior, bridges and authored art remain independent.
  const LEGACY_PAIR_VISUALS = Object.freeze({
    "fishing-mace": {
      "dagger": {
        "scaleX": 0.7,
        "scaleY": 0.6,
        "x": 35,
        "y": -15,
        "rotation": -90,
        "layerOrder": "haft-over-head"
      },
      "harlyao-broadsword": {
        "scaleX": 1.05,
        "scaleY": 0.5,
        "x": 35,
        "y": -40,
        "rotation": -90,
        "layerOrder": "haft-over-head"
      },
      "harlyao-longsword": {
        "scaleX": 1.05,
        "scaleY": 0.5,
        "x": 40,
        "y": -35,
        "rotation": -90,
        "layerOrder": "haft-over-head"
      },
      "pick-shovel-pick": {
        "flipX": true,
        "flipY": true,
        "x": 35,
        "y": -25,
        "rotation": -90,
        "layerOrder": "head-over-haft"
      },
      "pickshovel-scoop": {
        "x": 5,
        "y": 30,
        "layerOrder": "haft-over-head"
      },
      "plains-blade": {
        "scaleX": 1.1,
        "scaleY": 0.35,
        "x": -65,
        "y": -30,
        "rotation": -90,
        "layerOrder": "haft-over-head"
      },
      "war-cleaver": {
        "x": 5,
        "y": 30,
        "layerOrder": "haft-over-head"
      }
    },
    "warhammer": {
      "dagger-sword": {
        "x": 12,
        "y": 5,
        "layerOrder": "haft-over-head"
      },
      "dagger": {
        "scaleX": 0.9,
        "scaleY": 0.75,
        "x": 40,
        "y": -90,
        "rotation": -90,
        "layerOrder": "haft-over-head"
      },
      "fishing-spear": {
        "scaleY": 1.2,
        "flipX": true,
        "x": -40,
        "y": -90,
        "rotation": -90,
        "layerOrder": "haft-over-head"
      },
      "harlyao-broadsword": {
        "scaleX": 1.35,
        "scaleY": 0.8,
        "x": 25,
        "y": -100,
        "rotation": -90,
        "layerOrder": "haft-over-head"
      },
      "harlyao-longsword": {
        "scaleX": 1.65,
        "x": 5,
        "layerOrder": "haft-over-head"
      },
      "pick-shovel-pick": {
        "scaleX": 1.05,
        "scaleY": 1.05,
        "flipX": true,
        "flipY": true,
        "x": 40,
        "y": -75,
        "rotation": -90,
        "layerOrder": "head-over-haft"
      },
      "pickshovel-scoop": {
        "x": 5,
        "layerOrder": "haft-over-head"
      },
      "plains-blade": {
        "scaleX": 1.2,
        "scaleY": 0.75,
        "x": 5,
        "layerOrder": "haft-over-head"
      }
    }
  }); // Exact pre-fix appearances on the two sleeve-first hafts, used only to recognize old draft presets.
  const OLD_DRAFT_KEY = 'hobunji.modularWeapons.v4'; // Preserve existing v2 authoring lines while upgrading shipped mounts.
  const LEGACY_DRAFT_KEY = 'hobunji.modularWeapons.v3'; // Original v1 socket/draft backup.
  const NEUTRAL = Object.freeze({ scaleX: 1, scaleY: 1, flipX: false, flipY: false, x: 0, y: 0, rotation: 0, animation: 'sweep', layerOrder: 'haft-over-head' }); // Default sprite stacking draws heads before the haft.
  const transforms = ['scaleX', 'scaleY', 'flipX', 'flipY', 'x', 'y', 'rotation']; // Inheritable head placement fields.
  const images = new Map(); // CORS image promises reused across combinations.
  const alphaBounds = new WeakMap(); // Each source bitmap is scanned once when finding visible composition bounds.
  const canvases = new Map(); // Bounded composed sprites, created only when requested.
  const boredCanvases = new Map(); // One regenerated source-art image per edited shaft and revision, shared by all head/metal combinations.
  // The donor and haft PNG headers were verified to be 450 × 1204 for these pairs.
  // Convert donor item-local bands at authoring time (900 px per world unit, origin 225/602).
  // Only bands and minimum strain are copied; assembled-head contact is traced independently.
  const DONOR_BAND_PRESET='same-canvas-donor-bands-20261126-v1'; // One-time upgrade of pre-band Foundry drafts.
  const DONOR_BANDS={
    "bshuakauitl":{"shorteningBands":[{"x0":123.489,"x1":231.273,"y0":365.651,"y1":824.201}],"minShorteningScale":0.65},
    "dagger-sword":{"shorteningBands":[{"x0":139.662,"x1":249.237,"y0":660.563,"y1":879.947}],"minShorteningScale":0.65},
    "dagger":{"shorteningBands":[{"x0":161.217,"x1":247.437,"y0":424.997,"y1":595.826}],"minShorteningScale":0.65},
    "fishing-mace":{"shorteningBands":[{"x0":146.844,"x1":249.237,"y0":532.889,"y1":840.392}],"minShorteningScale":0.65},
    "fishing-spear":{"shorteningBands":[{"x0":155.826,"x1":252.828,"y0":245.168,"y1":714.509}],"minShorteningScale":0.65},
    "harlyao-broadsword":{"shorteningBands":[{"x0":161.217,"x1":234.864,"y0":509.507,"y1":662.363}],"minShorteningScale":0.65},
    "harlyao-longsword":{"shorteningBands":[{"x0":152.235,"x1":238.455,"y0":495.125,"y1":683.945}],"minShorteningScale":0.65},
    "war-cleaver":{"shorteningBands":[{"x0":145.044,"x1":276.183,"y0":487.934,"y1":834.992}],"minShorteningScale":0.65},
    "warhammer":{"shorteningBands":[{"x0":139.662,"x1":256.419,"y0":457.361,"y1":887.147}],"minShorteningScale":0.75},
    "hatchet":{"shorteningBands":[{"x0":130.68,"x1":261.81,"y0":418.976,"y1":967.445}],"minShorteningScale":0.9},
    "hoe":{"shorteningBands":[{"x0":132.471,"x1":254.628,"y0":462.752,"y1":869.165}],"minShorteningScale":0.65},
    "kylie":{"shorteningBands":[{"x0":87.561,"x1":401.931,"y0":430.388,"y1":921.311}],"minShorteningScale":0.65},
    "pick-shovel":{"shorteningBands":[{"x0":155.826,"x1":238.455,"y0":349.469,"y1":836.792}],"minShorteningScale":0.65},
    "plains-sword":{"shorteningBands":[{"x0":127.08,"x1":249.237,"y0":110.303,"y1":403.415}],"minShorteningScale":0.65},
    "grapple-flail":{"shorteningBands":[{"x0":112.716,"x1":276.183,"y0":259.55,"y1":959.075}],"minShorteningScale":0.65}
  };
  function seedDonorBands(catalog){
    if(catalog.donorBandPreset===DONOR_BAND_PRESET)return;
    for(const [key,entry] of Object.entries(DONOR_BANDS)){
      const shaft=catalog.shafts?.[key];
      if(shaft&&!shaft.shorteningBands?.length){shaft.shorteningBands=entry.shorteningBands.map(b=>({...b}));shaft.minShorteningScale=entry.minShorteningScale;}
    }
    catalog.donorBandPreset=DONOR_BAND_PRESET;
  }
  let config = global.MODULAR_WEAPON_CONFIG; // Current authored attachment data.
  seedDonorBands(config);
  if(config.shafts?.hatchet)config.shafts.hatchet.minShorteningScale=DONOR_BANDS.hatchet.minShorteningScale;
  config.hatchetBandPreset='hatchet-band-minimum-90-v1'; // Preserve later Foundry edits after this narrow migration.
  let headKeys = new WeakMap(Object.entries(config.heads).map(([key,head])=>[head,key])); // Resolve pair-only mount mode for object-based matching calls.
  let revision = 0; // Discards stale preview renders after edits.
  let draftPersistence = {ok:null,error:null}; // Last attempted browser save; independent of the live validated rig.
  function persistDraft() {
    try {
      const storage=global.localStorage; // Access itself can throw when storage is disabled.
      if(!storage)throw new Error('Browser storage is unavailable.');
      storage.setItem(DRAFT_KEY,JSON.stringify(config));
      draftPersistence={ok:true,error:null};
    } catch(error) {
      draftPersistence={ok:false,error:error?.message || String(error)};
      global.__farmLog?.('[Foundry] Draft applied in memory, browser save failed: '+draftPersistence.error,'warn');
    }
    return {...draftPersistence}; // Report durable persistence separately from successful validation and rendering.
  }
  let migratedPairFits = 0; // Counts upgraded old presets for the existing in-game diagnostic surface.

  function finite(value, fallback, min, max) {
    const number = Number(value); // Rejects malformed editor transforms.
    return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
  }
  function point(raw) {
    return { x: finite(raw?.x, 225, 0, 450), y: finite(raw?.y, 602, 0, 1204) };
  }
  // Junction pieces: small metal sprites (assets/toolsprites/modular_pieces/weaponjunction_<name>.png) placed between a
  // head and haft to bridge them at any angle. Placed centred on (x, y) in composed-frame source pixels.
  const JUNCTIONS = ['band', 'block', 'sphere']; // Bundled pieces; the editor can discover later uploads.
  const junctionPath = name => 'assets/toolsprites/modular_pieces/weaponjunction_' + name + '.png';
  function cleanJunction(raw) {
    if (!/^[a-z0-9_-]{1,40}$/i.test(raw.junction)) return null;
    return { junction: raw.junction, x: finite(raw.x, 225, -2400, 2850), y: finite(raw.y, 602, -2400, 3604),
      rotation: finite(raw.rotation, 0, -360, 360), scale: finite(raw.scale, 1, 0.1, 8),
      ...(raw.behind === true ? { behind: true } : {}) };
  }
  // Inward ink preserves alpha, frame, grip, contact and collision hull. Each component
  // is inked before compositing, so a foreground primitive also outlines its seam.
  const COMPONENT_OUTLINE_WIDTH = 8; // Inward bitmap pixels, substantially thicker than the original one-pixel ink.
  function outlineComponentPixels(rgba, width, height, thickness = COMPONENT_OUTLINE_WIDTH) {
    const limit = Math.max(1, Math.min(32, Math.round(thickness) || COMPONENT_OUTLINE_WIDTH));
    const distance = new Uint8Array(width * height); // Saturated chessboard distance to transparency or bitmap edge.
    const far = limit + 1; // Distances beyond the requested band need not be tracked.
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (rgba[i * 4 + 3] < 128) continue;
      let d = x === 0 || y === 0 || x === width-1 || y === height-1 ? 1 : far;
      if (x) d = Math.min(d, distance[i-1]+1);
      if (y) {
        d = Math.min(d, distance[i-width]+1);
        if (x) d = Math.min(d, distance[i-width-1]+1);
        if (x+1<width) d = Math.min(d, distance[i-width+1]+1);
      }
      distance[i] = d;
    }
    let changed = 0; // Skip GPU/canvas uploads if the source is already inked.
    for (let y = height-1; y >= 0; y--) for (let x = width-1; x >= 0; x--) {
      const i = y * width + x;
      let d = distance[i];
      if (!d) continue; // Alpha and transparent RGB remain exactly as authored.
      if (x+1<width) d = Math.min(d, distance[i+1]+1);
      if (y+1<height) {
        d = Math.min(d, distance[i+width]+1);
        if (x) d = Math.min(d, distance[i+width-1]+1);
        if (x+1<width) d = Math.min(d, distance[i+width+1]+1);
      }
      distance[i] = d;
      const j = i * 4; // Inward-only ink, including diagonal boundaries, with no geometry changes.
      if (d <= limit && (rgba[j] || rgba[j+1] || rgba[j+2])) {
        rgba[j] = rgba[j+1] = rgba[j+2] = 0;
        changed++;
      }
    }
    return changed;
  }
  const outlinedSources = new WeakMap(); // Separate moving-head variants, never mutate the original PNG.
  function outlinedImage(source) {
    if (!source) return source;
    if (outlinedSources.has(source)) return outlinedSources.get(source);
    try {
      const canvas = document.createElement('canvas'); // Native dimensions keep all layer-local anchors unchanged.
      canvas.width = source.naturalWidth || source.width;
      canvas.height = source.naturalHeight || source.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(source, 0, 0);
      const raster = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const result = outlineComponentPixels(raster.data, canvas.width, canvas.height) ? canvas : source;
      if (result === canvas) ctx.putImageData(raster, 0, 0);
      outlinedSources.set(source, result);
      return result;
    } catch (error) {
      global.__farmLog?.('[Foundry] Component outline unavailable: ' + error.message, 'warn');
      global.console?.warn?.('Modular weapon component outline unavailable:', error);
      return source;
    }
  }
  function componentPainter(canvas) {
    let scratch = null, rasterCtx = null; // One temporary bitmap per composition, released after the cached result is built.
    return function paint(context, bounds, draw) {
      const t = context.getTransform(); // Include every authored transform before measuring or inking.
      const corners = [[bounds.left,bounds.top],[bounds.right,bounds.top],
        [bounds.left,bounds.bottom],[bounds.right,bounds.bottom]].map(([x,y]) =>
        [t.a*x+t.c*y+t.e,t.b*x+t.d*y+t.f]);
      const x = Math.max(0, Math.floor(Math.min(...corners.map(p=>p[0]))) - 2);
      const y = Math.max(0, Math.floor(Math.min(...corners.map(p=>p[1]))) - 2);
      const right = Math.min(canvas.width, Math.ceil(Math.max(...corners.map(p=>p[0]))) + 2);
      const bottom = Math.min(canvas.height, Math.ceil(Math.max(...corners.map(p=>p[1]))) + 2);
      const width = right - x, height = bottom - y; // Read only the transformed artwork's padded rectangle.
      if (width <= 0 || height <= 0) return;
      if (!scratch) {
        scratch = document.createElement('canvas');
        scratch.width = canvas.width; scratch.height = canvas.height;
        rasterCtx = scratch.getContext('2d', { willReadFrequently: true });
      }
      rasterCtx.setTransform(1,0,0,1,0,0);
      rasterCtx.clearRect(x,y,width,height);
      rasterCtx.save();
      try {
        rasterCtx.setTransform(t.a,t.b,t.c,t.d,t.e,t.f);
        rasterCtx.imageSmoothingEnabled = context.imageSmoothingEnabled;
        rasterCtx.imageSmoothingQuality = context.imageSmoothingQuality;
        draw(rasterCtx);
      } finally { rasterCtx.restore(); }
      const pixels = rasterCtx.getImageData(x,y,width,height); // Immutable alpha is also the per-component ownership mask.
      if (outlineComponentPixels(pixels.data,width,height)) rasterCtx.putImageData(pixels,x,y);
      context.save();
      try {
        context.setTransform(1,0,0,1,0,0);
        context.drawImage(scratch,x,y,width,height,x,y,width,height); // Preserve caller's foreground/behind composite operation.
      } finally { context.restore(); }
    };
  }

  function drawJunction(ctx, image, piece, paint = null) { // ctx already maps source pixels; draws the piece centred and rotated.
    ctx.save();
    if (piece.behind) ctx.globalCompositeOperation = 'destination-over'; // Slips under existing pixels.
    ctx.translate(piece.x, piece.y); ctx.rotate(piece.rotation * Math.PI / 180); ctx.scale(piece.scale, piece.scale);
    const x = -image.width / 2, y = -image.height / 2; // Junction source coordinates.
    if (paint) paint(ctx, {left:x,top:y,right:-x,bottom:-y}, target => target.drawImage(image,x,y));
    else ctx.drawImage(image,x,y);
    ctx.restore();
  }
  function cleanBox(raw) {
    const box = { x0: finite(raw?.x0, 0, -2400, 2850), y0: finite(raw?.y0, 0, -2400, 3604), x1: finite(raw?.x1, 0, -2400, 2850), y1: finite(raw?.y1, 0, -2400, 3604) };
    return raw && box.x1 - box.x0 >= 4 && box.y1 - box.y0 >= 4 ? box : null;
  }
  // One validated bridge-brush step. A recipe step ({recipe, box}) places a saved recipe into a box; recipes
  // themselves hold plain steps only (allowRecipe false), so they can never nest.
  function cleanOp(stroke, allowRecipe = true) {
    return typeof stroke?.recipe === 'string' ? (allowRecipe && /^[a-z0-9_-]{1,40}$/i.test(stroke.recipe) && cleanBox(stroke.box)
        ? { recipe: stroke.recipe, box: cleanBox(stroke.box), ...(stroke.uniform === true ? { uniform: true } : {}), ...(stroke.flipX === true ? { flipX: true } : {}) } : null)
      : typeof stroke?.junction === 'string' ? cleanJunction(stroke)
      : stroke?.revertPoint === true ? { revertPoint: true } // Marks what the revert brush eases back to.
      : stroke?.even === true ? { even: true, amount: finite(stroke.amount, 0.6, 0, 1) } // Whole-weapon outline wobble averaging.
      : stroke?.style === true ? { style: true, amount: finite(stroke.amount, 0.6, 0, 1), pool: finite(stroke.pool, 0, 0, 2000) } // Clean up to style.
      : stroke?.clean === true ? { clean: true, smoothing: finite(stroke.smoothing, 2, 0, 12), speck: finite(stroke.speck, 40, 0, 2000) } // Whole-weapon clean-up.
      : stroke?.shading === true ? { shading: true, tolerance: finite(stroke.tolerance, 0.2, 0, 0.5), pool: Math.round(finite(stroke.pool, 5, 1, 32)) }
      : stroke?.tool !== undefined && !['revert', 'plow', 'puff', 'clean'].includes(stroke.tool) ? null // Unknown tools are dropped.
      : ({
      r: finite(stroke?.r, 16, 1, 160),
      ...(stroke?.closed === true ? { closed: true } : {}), // Auto-bridge polygons.
      ...(stroke?.smudge === true ? { smudge: true } : {}), // Metal smudge strokes, replayed in order.
      ...(['revert', 'plow', 'puff', 'clean'].includes(stroke?.tool) ? { tool: stroke.tool, strength: finite(stroke.strength, 0.5, 0, 1),
        seed: Math.round(finite(stroke.seed, 1, 0, 2147483647)) } : {}), // Other smudge-family tools.
      ...(stroke?.tool === 'clean' ? { smoothing: finite(stroke.smoothing, 2, 0, 12), speck: finite(stroke.speck, 40, 0, 2000) } : {}),
      points: (Array.isArray(stroke?.points) ? stroke.points : []).slice(0, 2000)
        .filter(pt => Array.isArray(pt) && pt.length === 2 && pt.every(Number.isFinite))
        .map(([x, y]) => [finite(x, 0, -2400, 2850), finite(y, 0, -2400, 3604)])
    });
  }
  const validOp = stroke => stroke && (stroke.recipe || stroke.junction || stroke.shading || stroke.revertPoint || stroke.clean || stroke.even || stroke.style || stroke.points?.length);
  // Saved recipes: named lists of plain bridge-brush steps made inside a box, plus (optionally) the haft mount the
  // box was made around (anchor) so it can be placed at the same spot on other pairs automatically.
  function cleanRecipes(raw) {
    const out = {};
    for (const [name, recipe] of Object.entries(raw && typeof raw === 'object' ? raw : {}).slice(0, 64)) {
      const box = cleanBox(recipe?.box);
      if (!/^[a-z0-9_-]{1,40}$/i.test(name) || !box) continue;
      const ops = (Array.isArray(recipe.ops) ? recipe.ops : []).slice(0, 512).map(op => cleanOp(op, false)).filter(validOp);
      if (!ops.length) continue;
      const m = recipe.anchor?.mount, mount = m && [m.x, m.y, m.ax, m.ay, m.len].every(Number.isFinite) && m.len > 0
        ? { x: finite(m.x, 0, -2400, 2850), y: finite(m.y, 0, -2400, 3604), ax: finite(m.ax, 1, -1, 1), ay: finite(m.ay, 0, -1, 1), len: finite(m.len, 1, 1, 4000) } : null;
      out[name] = { ...(typeof recipe.label === 'string' ? { label: recipe.label.slice(0, 60) } : {}), box, ops,
        ...(mount ? { anchor: { rank: Math.round(finite(recipe.anchor.rank, 0, 0, 16)), count: Math.round(finite(recipe.anchor.count, 1, 1, 16)), mount } } : {}) };
    }
    return out;
  }
  // The pair's steps with recipe boxes expanded in place: each is the recipe's steps re-mapped into the box.
  function expandOps(strokes) {
    const fill = global.ModularWeaponBridgeFill;
    return strokes.flatMap(op => {
      if (!op.recipe) return [op];
      const recipe = config.recipes?.[op.recipe];
      return recipe && fill?.mapOps ? fill.mapOps(recipe.ops, recipe.box, op.box, { uniform: op.uniform, flipX: op.flipX }) : [];
    });
  }
  function cleanBridges(raw) {
    // Pair-specific bridge brush strokes, in source-pixel coordinates of the composed frame (see compose()).
    if (!raw || !Array.isArray(raw.strokes)) return null;
    const strokes = raw.strokes.slice(0, 512).map(stroke => cleanOp(stroke)).filter(validOp);
    if (!strokes.length) return null;
    const light = raw.light === null ? null : Array.isArray(raw.light) && raw.light.length === 2
      ? [finite(raw.light[0], 0, -1, 1), finite(raw.light[1], -1, -1, 1)] : [0, -1];
    return { strokes, outline: Math.round(finite(raw.outline, 10, 0, 32)), light,
      shade: finite(raw.shade, 0.3, 0, 1), seed: Math.round(finite(raw.seed, 1, 0, 2147483647)) };
  }
  function rigBridgeOperations(shaft, strokes) {
    // A placed recipe is one selectable child group: every expanded step inherits
    // the area containing its authored placement box, not each individual point.
    const expanded = strokes.flatMap(saved => {
      const isRecipe=Boolean(saved.recipe && saved.box); // Even UNSELECTED recipes must stay a single group.
      const centroid=isRecipe ? {x:(saved.box.x0+saved.box.x1)/2,y:(saved.box.y0+saved.box.y1)/2} : null;
      return expandOps([saved]).map(op => ({ op, isRecipe, groupRegion:isRecipe ? regionAt(shaft,centroid) : null }));
    });
    const parent=shaftRigTransform(shaft);
    return expanded.map(({op,isRecipe,groupRegion}) => {
      const center = op.junction ? {x:op.x,y:op.y} : op.points?.length
        ? {x:op.points.reduce((n,p)=>n+p[0],0)/op.points.length,
           y:op.points.reduce((n,p)=>n+p[1],0)/op.points.length} : null;
      const region=isRecipe ? groupRegion : (center && regionAt(shaft,center)); // Never select individual steps of an unselected placed recipe.
      const area=region ? duplicateTransform(region.transform) : duplicateTransform();
      const sx=parent.scaleX*area.scaleX,sy=parent.scaleY*area.scaleY;
      const mean=Math.sqrt(sx*sy);
      if (op.junction) return { ...op, _rigJunction:true, _rigRegionId:region?.id||null };
      if (!op.points) return { ...op }; // Region cleanup/revert markers operate on their changed pixels in order.
      return { ...op, _rigRegionId:region?.id||null,
        points:op.points.map(([x,y])=>{
          const p=rigPoint(shaft,{x,y},region);return [p.x,p.y];
        }),
        r:op.r*mean,rX:op.r*sx,rY:op.r*sy,
        ...(op.smoothing!=null?{smoothing:op.smoothing*mean}:{}),
        ...(op.speck!=null?{speck:op.speck*mean*mean}:{}),
      };
    }); // Saved operations and shared recipes stay unchanged when their area is transformed.
  }
  function applyBridges(canvas, frame, bridges, junctionImages = {}, shaft = null, paint = null) {
    // One-time pass when a pair is composed (the result is cached with the canvas), never per frame.
    const fill = global.ModularWeaponBridgeFill;
    if (!fill || !bridges?.strokes?.length) return;
    const ops = rigBridgeOperations(shaft, bridges.strokes); // Recipe expansion happens FIRST; all resulting strokes/junctions inherit the rig.
    if (!ops.length) return;
    const sx = canvas.width / frame.width, sy = canvas.height / frame.height; // Logical source pixels → bitmap pixels.
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const toPixel = (x, y) => ({ x: (x - frame.left) * sx, y: (y - frame.top) * sy });
    // Strokes replay in the order they were made: each run of bridge strokes fills together, each smudge stroke
    // moves metal and rebuilds the outline on its own.
    let pending = [];
    const flush = () => {
      if (!pending.length) return;
      const mask = new Uint8Array(canvas.width * canvas.height);
      for (const stroke of pending) fill.stampStroke(mask, canvas.width, canvas.height, stroke, toPixel, sx);
      pending = [];
      try {
        const result = fill.fillBridge(image.data, mask, canvas.width, canvas.height, {
          outlineThickness: Math.round(bridges.outline * sx), lightDirection: bridges.light,
          shadeWidth: bridges.shade, seed: bridges.seed });
        image.data.set(result.pixels);
      } catch (error) { global.console?.warn?.('Modular weapon bridge skipped:', error.message); }
    };
    let reference = null; // The image before the first smudge-family stroke: what the revert brush eases back to.
    const base = ops.some(op => op.clean || op.even || op.style) ? new Uint8ClampedArray(image.data) : null; // Before any brush work.
    for (const stroke of ops) {
      if (stroke.shading) { flush(); fill.separateShading(image.data, canvas.width, canvas.height, stroke); continue; }
      if (stroke.revertPoint) { flush(); reference = new Uint8ClampedArray(image.data); continue; }
      if (stroke.even || stroke.style) { // Whole-weapon operations on everything brush work has changed.
        flush();
        const worked = fill.changedRegion(image.data, base);
        if (!worked) continue;
        if (stroke.even) fill.evenOutline(image.data, canvas.width, canvas.height, worked, { amount: stroke.amount });
        else fill.styleCleanup(image.data, canvas.width, canvas.height, worked, { amount: stroke.amount, pool: stroke.pool * sx * sx });
        continue;
      }
      if (stroke.clean) {
        flush();
        const worked = fill.changedRegion(image.data, base); // Only where brush work changed the weapon.
        if (worked) fill.cleanOutline(image.data, canvas.width, canvas.height, worked, { smoothing: stroke.smoothing * sx, speck: stroke.speck * sx * sx });
        continue;
      }
      if (stroke.junction) {
        flush();
        const piece = junctionImages[stroke.junction];
        if (!piece) continue; // Missing upload: skip this piece, keep everything else.
        ctx.putImageData(image, 0, 0);
        ctx.save(); ctx.setTransform(sx, 0, 0, sy, -frame.left * sx, -frame.top * sy);
        if (shaft) {
          const parent = attachmentRig(shaft).parent; // Junction is nested under the overall parent and optional selected area.
          ctx.transform(parent.a, parent.b, parent.c, parent.d, parent.e, parent.f);
          const area=(shaft.rigRegions||[]).find(region=>region.id===stroke._rigRegionId);
          if (area) {const t=regionAffine(area);ctx.transform(t.a,t.b,t.c,t.d,t.e,t.f);}
        }
        drawJunction(ctx, piece, stroke, paint); ctx.restore();
        image = ctx.getImageData(0, 0, canvas.width, canvas.height);
        continue;
      }
      if (!stroke.smudge && !stroke.tool) { pending.push(stroke); continue; }
      flush();
      if (!reference) reference = new Uint8ClampedArray(image.data);
      fill.toolStroke(image.data, canvas.width, canvas.height, stroke, toPixel, sx, { reference });
    }
    flush();
    if (global.ModularWeaponsKeepReference) canvas.modularReference = reference; // Editor only: live revert previews.
    outlineComponentPixels(image.data, canvas.width, canvas.height); // Finish exposed brush-generated edges without undoing intentionally blended seams.
    ctx.putImageData(image, 0, 0);
  }
  function cleanTransform(raw, partial = false, fallbackAnimation = 'sweep') {
    const result = {}; // Sparse overrides preserve unchecked inheritance.
    for (const key of transforms) {
      if (partial && !Object.hasOwn(raw || {}, key)) continue;
      result[key] = key.startsWith('flip') ? raw?.[key] === true
        : finite(raw?.[key], key.startsWith('scale') ? 1 : 0, key.startsWith('scale') ? 0.05 : -2400, key.startsWith('scale') ? 8 : 2400);
    }
    if (['auto','tang','eye','both','normal','opposite'].includes(raw?.mountTypeMode)) result.mountTypeMode = raw.mountTypeMode; // Pair-specific compatibility, not a new head mounting arrow.
    if (raw?.layerOrder === 'haft-over-head' || raw?.layerOrder === 'head-over-haft') result.layerOrder = raw.layerOrder; // Pair-specific painter order, validated against the two supported options.
    if (raw?.flailHeadAnchor && Number.isFinite(raw.flailHeadAnchor.x) && Number.isFinite(raw.flailHeadAnchor.y)) {
      result.flailHeadAnchor = point(raw.flailHeadAnchor); // Pair-local contact on a hanging rigid head, never the original rigid mounting line.
    }
    if (Object.hasOwn(raw || {}, 'flailHeadScale')) {
      result.flailHeadScale = finite(raw.flailHeadScale, 1, 0.05, 8); // Only this shaft/head pairing uses this hanging scale.
    }
    if (raw?.groundRestAngleDeg === 'inherit' || (Number.isFinite(raw?.groundRestAngleDeg) && raw.groundRestAngleDeg >= 0 && raw.groundRestAngleDeg <= 90)) {
      result.groundRestAngleDeg = raw.groundRestAngleDeg; // Pair-local floor angle; explicit inherit restores the automatic default.
    }
    if (raw?.dmgType === 'sharp' || raw?.dmgType === 'blunt' || raw?.dmgType === 'inherit') {
      result.dmgType = raw.dmgType; // Explicit 'inherit' can turn off a shipped blunt override for this pair only.
    }
    if (raw?.animation === 'thrust' || raw?.animation === 'sweep') result.animation = raw.animation;
    else if (!partial) result.animation = fallbackAnimation;
    const bridges = cleanBridges(raw?.bridges); // Optional pair-specific bridge brush strokes.
    if (bridges) result.bridges = bridges;
    else if (raw?.bridges === null) result.bridges = null; // Explicit removal, so committed strokes aren't re-inherited.
    return result;
  }
  function line(raw, kind, fallback) {
    const source = raw && typeof raw === 'object' ? raw : fallback; // Only valid authored directed lines may replace shipped geometry.
    const type = kind === 'head'
      ? (['weight', 'blade', 'flail'].includes(source?.type) ? source.type : fallback.type)
      : (['tang', 'eye', 'rope'].includes(source?.type) ? source.type : fallback.type); // Rope mounts control connector reach only: they never fit/scal e a rigid head.
    const start = point(source?.start || fallback.start), end = point(source?.end || fallback.end); // Fixed sprite reference coordinates.
    if (Math.hypot(end.x - start.x, end.y - start.y) < 1) return { ...fallback, start: point(fallback.start), end: point(fallback.end) };
    return { type, start, end };
  }
  function duplicateTransform(raw) {
    return {
      scaleX: finite(raw?.scaleX, 1, 0.05, 8), scaleY: finite(raw?.scaleY, 1, 0.05, 8),
      x: finite(raw?.x, 0, -2400, 2400), y: finite(raw?.y, 0, -2400, 2400),
    }; // Attachment-rig-only transform about the 450x1204 shaft reference center; not applied to the shaft sprite.
  }
  function duplicatePoint(point, layout) {
    return { x: (point.x - 225) * layout.scaleX + 225 + layout.x,
      y: (point.y - 602) * layout.scaleY + 602 + layout.y };
  }
  function shaftRigTransform(shaft) {
    return duplicateTransform(shaft?.attachmentRigTransform || shaft?.duplicateTransform);
  } // All shafts, not only duplicates, have an independent attachment parent; old duplicateTransform drafts still work.
  function shaftArtTransform(shaft) {
    const raw = shaft?.shaftArtTransform;
    return { ...duplicateTransform(raw), enabled: raw?.enabled === true }; // Independent, opt-in sprite transform; flame source inherits it.
  }
  function cleanShorteningBands(raw) {
    if(!Array.isArray(raw))return [];
    const out=[]; // Disjoint longitudinal bands, each with its own horizontal extent.
    const sorted=raw.slice(0,16).filter(v=>v&&[v.x0,v.x1,v.y0,v.y1].every(Number.isFinite))
      .map(v=>({x0:Math.max(0,v.x0),x1:Math.min(450,v.x1),y0:Math.max(0,v.y0),y1:Math.min(1204,v.y1)}))
      .sort((a,b)=>a.y0-b.y0);
    for(const v of sorted)if(v.x1-v.x0>=1&&v.y1-v.y0>=1&&(!out.length||v.y0>=out[out.length-1].y1))out.push(v);
    return out;
  }
  function cleanRigRegions(raw) {
    if (!Array.isArray(raw)) return [];
    const used = new Set();
    return raw.slice(0, 12).flatMap((region, index) => {
      const box = region?.box;
      if (!box || ![box.x0,box.y0,box.x1,box.y1].every(Number.isFinite)) return [];
      const x0 = finite(box.x0,0,-2400,2850), y0 = finite(box.y0,0,-2400,3604);
      const x1 = finite(box.x1,0,-2400,2850), y1 = finite(box.y1,0,-2400,3604); // Regions may select attached head/bridge art beyond the 450×1204 donor image.
      if (x1-x0 < 8 || y1-y0 < 8) return [];
      const id = typeof region.id === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(region.id)
        ? region.id : 'area'+index;
      if (used.has(id)) return [];
      used.add(id);
      return [{ id, label: String(region.label || 'Region '+(index+1)).slice(0,64),
        box:{x0,y0,x1,y1}, transform:duplicateTransform(region.transform) }];
    }); // Regions are independently transformed selections of the mounting rig's children.
  }
  function regionAt(shaft, point) {
    const regions = shaft?.rigRegions || [];
    for (let i=regions.length-1;i>=0;i--) {
      const region = regions[i], b=region.box;
      if (point.x>=b.x0 && point.x<=b.x1 && point.y>=b.y0 && point.y<=b.y1) return region;
    }
    return null; // Later areas win when selections overlap; this remains stable after transforms move their contents.
  }
  function regionAffine(region) {
    if (!region) return {a:1,b:0,c:0,d:1,e:0,f:0};
    const box=region.box, t=duplicateTransform(region.transform);
    const cx=(box.x0+box.x1)/2,cy=(box.y0+box.y1)/2;
    return {a:t.scaleX,b:0,c:0,d:t.scaleY,e:cx+t.x-cx*t.scaleX,f:cy+t.y-cy*t.scaleY};
  } // Each region is a child of the overall attachment parent, pivoting at the selected box center.
  function affinePoint(matrix, p) {
    return {x:matrix.a*p.x+matrix.c*p.y+matrix.e,y:matrix.b*p.x+matrix.d*p.y+matrix.f};
  }
  function rigPoint(shaft, p, region = regionAt(shaft,p)) {
    return duplicatePoint(affinePoint(regionAffine(region),p),shaftRigTransform(shaft));
  } // Transform each selected child's endpoints under its area, then under the overall parent.
  function shaftMounts(shaft) {
    return (shaft?.mounts || []).map(mount => {
      const region=regionAt(shaft,{x:(mount.start.x+mount.end.x)/2,y:(mount.start.y+mount.end.y)/2});
      return {type:mount.type,start:rigPoint(shaft,mount.start,region),end:rigPoint(shaft,mount.end,region)};
    }); // A selected mounting primitive travels with its area, rather than only the whole rig.
  }
  function isFlailHead(head) {
    return !!(head?.flailAssembly || head?.mount?.type === 'flail'); // Flail-head identity, not a normal shaft-owned flexible weapon with a rigid head.
  }
  function inverseShaftArtPoint(shaft, point) {
    const art = shaftArtTransform(shaft);
    if (!art.enabled) return { ...point };
    return { x: (point.x - 225 - art.x) / art.scaleX + 225,
      y: (point.y - 602 - art.y) / art.scaleY + 602 }; // Drilled image coordinates must invert the paint transform to land on the EXACT rendered connector.
  }
  function authoredFlailAnchor(shaft, head) {
    const rope = shaftMounts(shaft).find(mount => mount.type === 'rope'); // Unlike head fitting arrows, rope mounts inherit the selected rig/region transform.
    if (rope) return inverseShaftArtPoint(shaft, rope.start);
    const authored = flailTemplate(head?.flailAssembly || shaft?.flailAssembly)?.flail?.haftAnchor; // Tool Hub owns the attachment for old flails.
    const fallback = shaft?.flailHaftAnchor || authored;
    return fallback && Number.isFinite(fallback.x) && Number.isFinite(fallback.y) ? { ...fallback } : null;
  }
  function flailGuide(shaftKey, headKey) {
    const shaft = config.shafts[shaftKey], head = config.heads[headKey];
    if (!shaft || !head || (!!shaft.flailAssembly && !!head.flailAssembly)) return null; // Both flail owners show connector guides; drilling remains flail-HEAD-only.
    const template = flailTemplate(head.flailAssembly || shaft.flailAssembly);
    if (!template) return null;
    const rope = shaftMounts(shaft).find(mount => mount.type === 'rope');
    const start = authoredFlailAnchor(shaft, head); // Exactly the same shaft-art point used by the runtime and the bore compositor.
    if (!start) return null;
    const end = rope ? inverseShaftArtPoint(shaft, rope.end) : { x: start.x, y: start.y +
      (Number(template.flail.chain.lengthPx) || 160) * (Number(template.flail.chain.scaleY ?? template.flail.chain.scale) || 1) };
    return { start, end, length: Math.hypot(end.x - start.x, end.y - start.y),
      explicitMount: !!rope, recipeId: head.flailAssembly || shaft.flailAssembly };
  }
  function defaultRigidMountType(head) {
    return head?.mount?.type==='blade'?'tang':head?.mount?.type==='weight'?'eye':'';
  }
  function normalizeMountTypeMode(mode,head) {
    if (['auto','tang','eye','both'].includes(mode)) return mode;
    if (mode==='normal') return 'auto';
    if (mode==='opposite') {
      const type=defaultRigidMountType(head); // Migrate old relative choices to their literal destination.
      return type==='tang'?'eye':type==='eye'?'tang':'auto';
    }
    return undefined;
  }
  function rigidMountMode(shaft,head,values) {
    return normalizeMountTypeMode(values?.mountTypeMode ?? shaft?.overrides?.[headKeys.get(head)]?.mountTypeMode,head);
  }
  function matchesRigidMount(shaft,head,mount,values) {
    const required=defaultRigidMountType(head); // Original source arrow remains authoritative.
    if(!required || (mount?.type!=='tang' && mount?.type!=='eye'))return false;
    const mode=rigidMountMode(shaft,head,values);
    return mode==='both' || mount.type===(mode==='tang'||mode==='eye'?mode:required);
  }
  function rigidMountAssignments(shaft,head,values) {
    const seen=new Set(); // Same directed local geometry means the same region, parent and fitted head.
    return (shaft?.mounts || []).flatMap((mount,index)=>{
      if(!matchesRigidMount(shaft,head,mount,values))return [];
      const key=[mount.start.x,mount.start.y,mount.end.x,mount.end.y].join(':');
      if(seen.has(key))return [];
      seen.add(key);
      return [{mount,index}]; // Preserve authored index for editor guides.
    });
  }
  function matchingMounts(shaft, head, values) {
    const mounts = shaftMounts(shaft); // Rig-adjusted geometry for ordinary head/haft fitting.
    if (head?.flailAssembly || shaft?.flailAssembly) {
      const rope = mounts.filter(mount => mount.type === 'rope');
      if (rope.length) return rope;
      // Flexible heads require NO modular head arrow: derive a virtual connector from the author's exact Tool Hub attachment.
      const anchor = authoredFlailAnchor(shaft, head);
      if (!anchor) return [];
      const art = shaftArtTransform(shaft);
      const start = art.enabled ? duplicatePoint(anchor, art) : anchor;
      const template = flailTemplate(head.flailAssembly || shaft.flailAssembly);
      const length = (Number(template?.flail?.chain?.lengthPx) || 160)
        * (Number(template?.flail?.chain?.scaleY ?? template?.flail?.chain?.scale) || 1);
      return [{ type: 'rope', start, end: { x: start.x, y: start.y + length }, authored: true }];
    }
    return rigidMountAssignments(shaft,head,values).map(entry=>mounts[entry.index]); // Same predicate used by the actual fitting rig.
  }
  function renderingMounts(shaft, head) {
    const compatible = matchingMounts(shaft, head); // Only same-kind arrows are valid for newly crafted combinations.
    return compatible.length ? compatible : shaftMounts(shaft).slice(0, 1); // Existing saved legacy weapons keep a visual head if a past combination becomes incompatible.
  }
  function legacyLine(pivot, type, rotation = 0) {
    const start = point(pivot), angle = rotation * Math.PI / 180; // Migrates legacy pivot and socket rotation into directed lines.
    const end = { x: start.x + Math.sin(angle) * 80, y: start.y - Math.cos(angle) * 80 };
    return { type, start, end };
  }
  function addCompanionsToPreviousDraft(raw) {
    const upgraded = JSON.parse(JSON.stringify(raw)); // Migrate once; do not overwrite current v5 user edits.
    if (upgraded.schema !== SCHEMA) return upgraded; // v1 drafts are converted separately.
    for (const [shaftKey, shaft] of Object.entries(upgraded.shafts || {})) {
      if (!Array.isArray(shaft.mounts)) continue;
      const originalEyes = shaft.mounts.filter(mount => mount?.type === 'eye');
      for (const eye of originalEyes) {
        const dx = eye.end.x - eye.start.x, dy = eye.end.y - eye.start.y;
        const length = Math.hypot(dx, dy);
        if (length < 1) continue;
        const center = { x: (eye.start.x + eye.end.x) / 2, y: (eye.start.y + eye.end.y) / 2 };
        const alreadyPaired = shaft.mounts.some(mount => mount.type === 'tang' &&
          Math.hypot((mount.start.x + mount.end.x) / 2 - center.x, (mount.start.y + mount.end.y) / 2 - center.y) < 2);
        if (alreadyPaired) continue; // An author may already have placed a companion by hand.
        const offsetX = -dy / 4, offsetY = dx / 4; // Tang length is half eye length; perpendicular and centered.
        const reverse = CORRECTED_COMPANION_TANG_SHAFTS.has(shaftKey); // Legacy handmade families retain their original companion handedness.
        const companion = { type: 'tang',
          start: { x: center.x + (reverse ? offsetX : -offsetX), y: center.y + (reverse ? offsetY : -offsetY) },
          end: { x: center.x + (reverse ? -offsetX : offsetX), y: center.y + (reverse ? -offsetY : offsetY) } }; // Only known-bad generated tangs reverse; all endpoints remain centered and perpendicular.
        if ([companion.start, companion.end].every(p => p.x >= 0 && p.x <= 450 && p.y >= 0 && p.y <= 1204))
          shaft.mounts.push(companion); // Preserve adjusted eye location and orientation from prior saved drafts.
      }
    }
    if (upgraded.heads?.['pick-shovel-pick']) {
      upgraded.heads['pick-shovel-pick'].mount = JSON.parse(JSON.stringify(global.MODULAR_WEAPON_CONFIG.heads['pick-shovel-pick'].mount)); // Reset only the pick head's old manual rotation, as requested.
    }
    return upgraded;
  }
  function repairLegacyCompanionTangDirections(draft) {
    if (draft?.schema !== SCHEMA) return false;
    const samePoint = (a, b) => a && b && Math.abs(a.x - b.x) < 1e-7 && Math.abs(a.y - b.y) < 1e-7; // Exact old-arrow fingerprint, allowing JSON float round-trip.
    let changed = false; // Signals whether the browser draft needs saving after the repair.
    for (const key of CORRECTED_COMPANION_TANG_SHAFTS) {
      const shaft = draft.shafts?.[key], shipped = global.MODULAR_WEAPON_CONFIG.shafts[key];
      if (!Array.isArray(shaft?.mounts) || !shipped) continue;
      const eye = shipped.mounts.find(m => m.type === 'eye');
      const referenceTang = shipped.mounts.find(m => m.type === 'tang' &&
        Math.hypot((m.start.x + m.end.x - eye.start.x - eye.end.x) / 2,
          (m.start.y + m.end.y - eye.start.y - eye.end.y) / 2) < 1e-7);
      if (!referenceTang) continue;
      if (!shaft.mounts.some(m => m.type === 'eye' && samePoint(m.start, eye.start) && samePoint(m.end, eye.end))) continue;
      const backwards = shaft.mounts.find(m => m.type === 'tang' &&
        samePoint(m.start, referenceTang.end) && samePoint(m.end, referenceTang.start));
      if (!backwards) continue; // Retain manually repositioned/rotated lines even if perpendicular.
      [backwards.start, backwards.end] = [backwards.end, backwards.start];
      changed = true;
    }
    return changed;
  }

  function migrateOldPairFits(draft) {
    if (draft?.schema !== SCHEMA) return 0;
    const equalVisual = (pair, legacy) => PAIR_VISUAL_FIELDS.every(key =>
      Object.hasOwn(pair, key) === Object.hasOwn(legacy, key) &&
      (!Object.hasOwn(legacy, key) || pair[key] === legacy[key])); // Never overwrite a distinct visual correction authored in a draft.
    let count = 0; // Number of old head/haft pair fits updated in this draft.
    for (const [shaftKey, oldPairs] of Object.entries(LEGACY_PAIR_VISUALS)) {
      for (const [headKey, oldVisual] of Object.entries(oldPairs)) {
        const pair = draft.shafts?.[shaftKey]?.overrides?.[headKey];
        if (!pair || typeof pair !== 'object') continue;
        if (equalVisual(pair, oldVisual)) {
          const shipped = global.MODULAR_WEAPON_CONFIG.shafts[shaftKey]?.overrides?.[headKey] || {};
          for (const field of PAIR_VISUAL_FIELDS) {
            delete pair[field]; // Only replaces unchanged old visual fields; nonvisual settings, bridges and exclusions survive.
            if (Object.hasOwn(shipped, field)) pair[field] = shipped[field];
          }
          count++;
        } else if (pair.rotation === -90) {
          delete pair.rotation; // Custom pair edits retain their other authored corrections, without the obsolete -90° override.
          count++;
        }
      }
    }
    return count;
  }

  function convertLegacy(raw, reference) {
    const converted = JSON.parse(JSON.stringify(reference)); // Never trust a legacy import's sprite paths or catalog records.
    for (const [key, head] of Object.entries(converted.heads)) {
      const previous = raw.heads?.[key];
      if (previous?.attach) head.mount = legacyLine(previous.attach, head.mount.type);
      if (typeof previous?.editorOnly === 'boolean') head.editorOnly = previous.editorOnly;
    }
    for (const [key, shaft] of Object.entries(converted.shafts)) {
      const old = raw.shafts?.[key];
      if (!old) continue;
      if (typeof old.editorOnly === 'boolean') shaft.editorOnly = old.editorOnly;
      if (Array.isArray(old.attachments) && old.attachments.length) {
        const kind = shaft.mounts[0]?.type || 'tang'; // Preserve original socket order, including double-headed tools.
        shaft.mounts = old.attachments.slice(0, shaft.maxAttachments || 8).map(p =>
          legacyLine(p, kind, finite(p?.rotation, 0, -360, 360)));
      }
      for (const head of Object.keys(converted.heads)) {
        const effective = { ...(old.defaults || {}), ...(old.overrides?.[head] || {}) }; // Global legacy defaults become *per-pair* corrections.
        const correction = {};
        for (const field of [...transforms, 'animation', 'layerOrder']) { // Legacy v1 exports are normally missing layerOrder; omitted fields use the new default.
          if (Object.hasOwn(effective, field)) correction[field] = effective[field];
        }
        if (typeof effective.disallow === 'boolean') correction.disallow = effective.disallow;
        if (Object.keys(correction).length) shaft.overrides[head] = correction;
      }
    }
    return addCompanionsToPreviousDraft(converted); // Imported legacy socket-only shafts also receive compatible eye/tang mount pairs.
  }
  const UTILITY_SLOTS = new Set(['axe', 'pick', 'shovel', 'hoe', 'harpoon', 'fishing', 'instrument']); // Only actual tool channels; weapon/ranged slots cannot be granted by a head.
  function partText(value, fallback) {
    const text = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, 96) : '';
    return text || fallback; // Missing old-draft fields retain newly shipped part labels, not stale donor weapon names.
  }
  function flailTemplate(id) {
    const template = global.WEAPON_SPRITE_ASSEMBLY_CONFIG?.weapons?.[id]; // Multi-sprite Tool Hub is the sole rope/chain and animation authoring authority.
    return template?.flail?.chain && template.flail.head ? template : null;
  }
  function cleanFlailReference(id) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return null;
    return global.WEAPON_SPRITE_ASSEMBLY_CONFIG && !flailTemplate(id) ? null : id; // Preserve saved assembly IDs when their optional visual registry has not loaded yet.
  }
  function cleanBores(raw, previousAnchor = null) {
    if (!Array.isArray(raw)) return [];
    const ids = new Set(); // Stable bore identities drive selection, undo and regenerated previews without mixing one aperture with another.
    return raw.slice(0, 12).flatMap((item, index) => {
      if (!item || typeof item !== 'object') return [];
      const id = /^[a-z0-9_-]{1,40}$/i.test(String(item.id || '')) ? String(item.id) : 'bore-' + (index + 1);
      if (ids.has(id)) return []; ids.add(id);
      const oldX = Number(item.x), oldY = Number(item.y); // Historical drafts stored absolute hole centers instead of connector-relative offsets.
      const offsetX = Number.isFinite(item.offsetX) ? item.offsetX
        : (Number.isFinite(oldX) && previousAnchor ? oldX - previousAnchor.x : 0);
      const offsetY = Number.isFinite(item.offsetY) ? item.offsetY
        : (Number.isFinite(oldY) && previousAnchor ? oldY - previousAnchor.y : 0);
      return [{ id, offsetX: finite(offsetX, 0, -450, 450),
        offsetY: finite(offsetY, 0, -1204, 1204),
        rx: finite(item.rx, 10, 2, 160), ry: finite(item.ry, 10, 2, 160), // Defaults are 20px width/height, not 20px radii.
        rotation: finite(item.rotation, 0, -360, 360),
        rim: finite(item.rim, 5, 0.5, 24), outline: finite(item.outline, 3, 1, 12),
        shade: finite(item.shade, 0.65, 0, 1), warp: finite(item.warp, 1.5, 0, 6),
        lightX: finite(item.lightX, -0.6, -1, 1), lightY: finite(item.lightY, -0.8, -1, 1),
        enabled: item.enabled !== false }];
    });
  }
  function resolvedBores(shaft, head) {
    if (!shaft?.bores?.length || !isFlailHead(head) || (!!shaft.flailAssembly && !!head.flailAssembly)
      || !flailTemplate(head?.flailAssembly || shaft?.flailAssembly)) return []; // No bore without a valid selected flail head and its actual authoring recipe.
    const anchor = authoredFlailAnchor(shaft, head);
    if (!anchor) return []; // Never drill at a guessed point when the connector isn't attached.
    return shaft.bores.filter(bore => bore.enabled !== false).map(bore => ({
      ...bore, x: anchor.x + bore.offsetX, y: anchor.y + bore.offsetY,
    })); // Store offsets, not absolute world/source-art positions; all connected heads share the true attachment.
  }
  function boreShaft(shaft, source, head = null, keyed = false) {
    const bores = resolvedBores(shaft, head);
    if (!bores.length || !global.ModularWeaponBridgeFill?.borePixels || !source) return source;
    const cacheKey = revision + ':' + keyed + ':' + shaft.sprite + ':' + JSON.stringify(bores); // A pair's exact anchor and edited offsets identify its own regenerated source art.
    if (boredCanvases.has(cacheKey)) return boredCanvases.get(cacheKey);
    const canvas = document.createElement('canvas');
    canvas.width = 450; canvas.height = 1204; // Bores live in the ORIGINAL untransformed shaft image's coordinate frame.
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return source;
    ctx.drawImage(source, 0, 0, 450, 1204);
    const image = ctx.getImageData(0, 0, 450, 1204);
    image.data.set(global.ModularWeaponBridgeFill.borePixels(image.data, 450, 1204, bores)); // Shared sprite/brush engine paints a shaded, outlined bore at the connector point.
    ctx.putImageData(image, 0, 0);
    boredCanvases.set(cacheKey, canvas);
    if (boredCanvases.size > 24) boredCanvases.delete(boredCanvases.keys().next().value);
    return canvas;
  }
  function flailRecipe(shaftKey, headKey) {
    const shaft = config.shafts[shaftKey], head = config.heads[headKey]; // Both stable part IDs are looked up without guessing from their names.
    if (!shaft || !head || (!!shaft.flailAssembly && !!head.flailAssembly)) return null;
    const template = flailTemplate(head.flailAssembly || shaft.flailAssembly);
    if (!template) return null;
    const recipe = JSON.parse(JSON.stringify(template)); // Never mutate the Tool Hub's shared recipe while fitting another custom weapon.
    recipe.sprite = shaft.sprite; // Base plane remains the selected modular haft, keeping its grip, idle stance and dimensions.
    recipe.layers = []; // No extra rigid head or legacy base overlays: the hanging head is the only head rendered.
    delete recipe.base; // A donor's special fuel VFX must not attach to an unrelated modular haft.
    if (shaft.fireAssembly) recipe.base = global.WEAPON_SPRITE_ASSEMBLY_CONFIG?.weapons?.[shaft.fireAssembly]?.base || undefined; // Preserve a living shaft's own authored flames (Torch-Staff) while changing only its head.
    const ropeMount = shaft.mounts?.find(candidate => candidate.type === 'rope'); // Only the SHAFT mount selects connector reach; head mounting lines are irrelevant.
    const anchor = authoredFlailAnchor(shaft, head);
    if (!anchor) return null;
    recipe.flail.haftAnchor = anchor; // Single authoritative point shared with the bore and editor guide.
    if (ropeMount) {
      const transformed = shaftMounts(shaft).find(mount => mount.type === 'rope');
      recipe.flail.chain.mountLengthPx = Math.max(2, Math.min(2048, Math.hypot(
        transformed.end.x - transformed.start.x, transformed.end.y - transformed.start.y))); // The rope alone adopts this length; never head size or connector diameter.
    }
    if (!head.flailAssembly) {
      const authoredHead = recipe.flail.head; // The Tool Hub still owns the rope, physics and its original dedicated grapple head.
      const pair = shaft.overrides?.[headKey] || {}; // Custom contact belongs to THIS flexible shaft/head combination, never the shared head rig.
      const mountContact = head.mount?.type === 'blade' ? head.mount.start : head.mount?.end; // Tang at START; sleeve/weight at END.
      const contact = pair.flailHeadAnchor || mountContact; // Keep rigid head.mount authoritative until THIS pair is explicitly adjusted.
      const values = settings(shaftKey, headKey); // Existing pair-specific flip/scale/rotate/translation authoring now drives flexible heads too.
      recipe.flail.head = {
        anchorSpace: 'layer', anchorLayer: 'modular-head',
        groundRestAngleDeg: Number.isFinite(pair.groundRestAngleDeg) ? pair.groundRestAngleDeg
          : (weaponDamageType(shaftKey, headKey) === 'blunt' || head.sourceShape === 'porakanekiGreatclub') ? 30 : 5, // Bludgeons, including the spiked club, rest higher; dedicated flail heads bypass this branch.
        anchor: point(contact || { x: 225, y: 602 }), // Layer-local source pixel: both Three.js and the full 2D preview use it.
        scale: finite(pair.flailHeadScale, head.flailHeadScale || authoredHead.scale || 1, 0.05, 8),
        visualTransform: Object.fromEntries(transforms.map(key => [key, values[key]])), // Pair-only artwork adjustment around the rope contact; never stretches the chain.
        layerOrder: values.layerOrder === 'haft-over-head' ? 'haft-over-head' : 'head-over-haft', // One pair controls whether its moving head appears in front of the shaft.
        layers: [{ id: 'modular-head', sprite: head.sprite, material: 'metal' }],
      };
    } // Head-owned flails retain their entire original Tool Hub head and untouched authored contact.
    recipe.flail.head.modularOutline = true; // Separate moving layers use cached inward ink in both runtime and rest-pose previews.
    const shaftArt = shaftArtTransform(shaft); // A moved/scaled shaft PNG moves its physical rope contact with it, not the separate attachment rig.
    if (shaftArt.enabled && Number.isFinite(recipe.flail.haftAnchor?.x) && Number.isFinite(recipe.flail.haftAnchor?.y)) {
      recipe.flail.haftAnchor = duplicatePoint(recipe.flail.haftAnchor, shaftArt);
    }
    return recipe;
  }
  function weaponDamageType(shaftKey, headKey) {
    const shaft = config.shafts[shaftKey], head = config.heads[headKey]; // Pair-aware damage metadata for combat definitions and Foundry labels.
    if (!shaft || !head) return null;
    const pair = shaft.overrides?.[headKey]; // Only a rope-bearing shaft with a rigid head may change that head's damage classification.
    return shaft.flailAssembly && !head.flailAssembly && (pair?.dmgType === 'sharp' || pair?.dmgType === 'blunt')
      ? pair.dmgType : head.dmgType;
  }
  function weaponName(shaftKey, headKey, metalLabel = '') {
    const shaft = config.shafts[shaftKey], head = config.heads[headKey];
    if (!shaft || !head) return '';
    const placement = shaft.namePosition === 'suffix' ? 'suffix' : 'prefix'; // Only the shaft chooses which of the head's two grammatical forms is used.
    const headName = partText(head.weaponNames?.[placement], head.label);
    const affix = partText(shaft.nameAffix, shaft.label);
    return [metalLabel, ...(placement === 'prefix' ? [affix, headName] : [headName, affix])]
      .filter(Boolean).join(' ').replace(/-\s+/g, '-').replace(/\s+/g, ' ').trim(); // A trailing authored hyphen joins directly to the next word; ordinary prefix/suffix boundaries retain spaces.
  }
  function replace(data, persist = false) {
    if (!data?.heads || !data?.shafts || ![SCHEMA, 'hobunji_modular_weapons.v1'].includes(data.schema))
      throw new Error('Invalid modular weapon attachment file.');
    const reference = global.MODULAR_WEAPON_CONFIG; // Committed catalog owns sprites, metadata, and keys.
    const incoming = data.schema === SCHEMA ? data : convertLegacy(data, reference); // Preserve old editor drafts and imported v1 exports.
    const next = JSON.parse(JSON.stringify(reference));
    for (const [key, raw] of Object.entries(incoming.shafts || {})) {
      if (Object.hasOwn(next.shafts, key) || Object.hasOwn(Object.prototype, key)) continue; // Imported clones cannot turn reserved prototype names into valid part IDs.
      if (!/^[a-z][a-zA-Z0-9_-]{1,63}$/.test(key) || Object.keys(next.shafts).length >= 60) continue;
      const donor = Object.hasOwn(next.shafts, raw?.duplicateFrom) ? next.shafts[raw.duplicateFrom] : null; // Reject inherited keys as donors just as decode() rejects inherited part IDs.
      if (!donor || !/^[a-zA-Z0-9_./'-]+\.(?:png|webp)$/i.test(raw?.sprite || '')) continue;
      next.shafts[key] = { ...JSON.parse(JSON.stringify(donor)), label: String(raw.label || key).slice(0,96),
        sprite: raw.sprite, sourceShape: donor.sourceShape, duplicateFrom: raw.duplicateFrom };
    }
    for (const [key, head] of Object.entries(next.heads)) {
      const raw = incoming.heads[key] || head;
      head.mount = line(raw.mount, 'head', head.mount);
      if (typeof raw.editorOnly === 'boolean') head.editorOnly = raw.editorOnly;
      if (raw.weaponNames && typeof raw.weaponNames === 'object') { // Old v2 browser drafts have none of this metadata: keep today's committed names.
        head.label = partText(raw.label, head.label);
        head.weaponNames = {
          prefix: partText(raw.weaponNames.prefix, head.weaponNames?.prefix || head.label),
          suffix: partText(raw.weaponNames.suffix, head.weaponNames?.suffix || head.label),
        };
        head.toolSlots = [...new Set((Array.isArray(raw.toolSlots) ? raw.toolSlots : head.toolSlots || [])
          .filter(slot => UTILITY_SLOTS.has(slot)))]; // Whitelist real tool slots so malformed JSON cannot create arbitrary equipment types.
        if (Object.hasOwn(raw, 'flailAssembly')) head.flailAssembly = cleanFlailReference(raw.flailAssembly); // Clearing an authored rope link must work.
        if (raw.flailHeadAnchor) head.flailHeadAnchor = point(raw.flailHeadAnchor);
        head.flailHeadScale = finite(raw.flailHeadScale, head.flailHeadScale || 1, 0.05, 8);
      }
    }
    for (const [key, shaft] of Object.entries(next.shafts)) {
      const raw = incoming.shafts[key] || shaft; // Missing imports use committed lines and pair settings.
      if (typeof raw.editorOnly === 'boolean') shaft.editorOnly = raw.editorOnly;
      if (raw.namePosition === 'prefix' || raw.namePosition === 'suffix') { // Older drafts keep the latest committed names and craft roles.
        shaft.label = partText(raw.label, shaft.label);
        shaft.namePosition = raw.namePosition;
        shaft.nameAffix = partText(raw.nameAffix, shaft.nameAffix || shaft.label);
        shaft.toolWorthy = raw.toolWorthy === true;
        if (Object.hasOwn(raw, 'flailAssembly')) shaft.flailAssembly = cleanFlailReference(raw.flailAssembly); // Unlinking restores ordinary rigid assembly.
        if (raw.flailHaftAnchor) shaft.flailHaftAnchor = point(raw.flailHaftAnchor);
      }
      const oldEmpty=incoming.donorBandPreset!==DONOR_BAND_PRESET&&!!DONOR_BANDS[key]&&!raw.shorteningBands?.length; // Old empty drafts predate donor-band defaults; later explicit clears survive.
      shaft.shorteningBands=cleanShorteningBands(oldEmpty?shaft.shorteningBands:raw.shorteningBands??shaft.shorteningBands); // Original 450×1204 haft coordinates, independent of head/metal.
      shaft.minShorteningScale=finite(oldEmpty?shaft.minShorteningScale:raw.minShorteningScale,shaft.minShorteningScale??.65,.1,1);
      shaft.rigRegions = cleanRigRegions(raw.rigRegions || shaft.rigRegions); // Region selections are validated and persist in exported drafts.
      shaft.shaftArtTransform = { ...duplicateTransform(raw.shaftArtTransform || shaft.shaftArtTransform),
        enabled: (raw.shaftArtTransform || shaft.shaftArtTransform)?.enabled === true }; // Explicit opt-in, neutral for old saves.
      if (raw.attachmentRigTransform || raw.duplicateTransform || shaft.attachmentRigTransform || shaft.duplicateTransform) {
        // Apply to both original and cloned shafts. Older browser drafts use duplicateTransform;
        // newer edits store attachmentRigTransform without changing the shaft sprite itself.
        shaft.attachmentRigTransform = duplicateTransform(
          raw.attachmentRigTransform || raw.duplicateTransform || shaft.attachmentRigTransform || shaft.duplicateTransform);
      }
      shaft.mounts = (Array.isArray(raw.mounts) && raw.mounts.length ? raw.mounts : shaft.mounts)
        .slice(0, shaft.maxAttachments || 8).map((mount, index) => line(mount, 'shaft', shaft.mounts[Math.min(index, shaft.mounts.length - 1)]));
      const flailHead = Object.values(next.heads).find(head => head.flailAssembly); // Anchor for migrating OLD absolute bore centers without moving the saved drilled hole.
      shaft.bores = cleanBores(Object.hasOwn(raw, 'bores') ? raw.bores : shaft.bores,
        authoredFlailAnchor(shaft, flailHead)); // New bores store offsets; historical center points are translated exactly once.
      const shipped = shaft.overrides; // Keep committed explicit pair exclusions when older imports omit them.
      shaft.overrides = {};
      for (const [head, pair] of Object.entries(raw.overrides || {})) if (Object.hasOwn(next.heads, head)) {
        shaft.overrides[head] = cleanTransform(pair, true);
        const mode=normalizeMountTypeMode(pair?.mountTypeMode,next.heads[head]); // Preserve previous pair choices through import.
        if(mode)shaft.overrides[head].mountTypeMode=mode;
        if (typeof pair?.disallow === 'boolean') shaft.overrides[head].disallow = pair.disallow;
      }
      for (const [head, pair] of Object.entries(shipped || {})) {
        if (typeof pair.disallow === 'boolean' && typeof shaft.overrides[head]?.disallow !== 'boolean') {
          if (!shaft.overrides[head]) shaft.overrides[head] = {};
          shaft.overrides[head].disallow = pair.disallow;
        }
        if (pair.mountTypeMode && !Object.hasOwn(raw.overrides?.[head] || {},'mountTypeMode')) {
          (shaft.overrides[head] ||= {}).mountTypeMode = normalizeMountTypeMode(pair.mountTypeMode,next.heads[head]); // Older imports inherit explicitly shipped pair settings.
        }
        if (pair.layerOrder && !shaft.overrides[head]?.layerOrder) {
          if (!shaft.overrides[head]) shaft.overrides[head] = {};
          shaft.overrides[head].layerOrder = pair.layerOrder; // Missing values from old exports inherit each explicitly authored layer choice.
        }
        if (pair.dmgType && !Object.hasOwn(raw.overrides?.[head] || {}, 'dmgType')) {
          if (!shaft.overrides[head]) shaft.overrides[head] = {};
          shaft.overrides[head].dmgType = pair.dmgType; // Legacy uploads still inherit newly shipped blunt-pick flail classification.
        }
        if (Number.isFinite(pair.groundRestAngleDeg) && !Object.hasOwn(raw.overrides?.[head] || {}, 'groundRestAngleDeg')) {
          (shaft.overrides[head] ||= {}).groundRestAngleDeg = pair.groundRestAngleDeg; // Older imports retain shipped resting angles; explicit inherit can reset them.
        }
        if (pair.bridges && !Object.hasOwn(raw.overrides?.[head] || {}, 'bridges') && !shaft.overrides[head]?.bridges) {
          const bridges = cleanBridges(pair.bridges); // Imports predating bridge strokes keep the committed ones.
          if (bridges) (shaft.overrides[head] ||= {}).bridges = bridges;
        }
      }
    }
    next.donorBandPreset=DONOR_BAND_PRESET;
    if(incoming.hatchetBandPreset!=='hatchet-band-minimum-90-v1'&&next.shafts?.hatchet)next.shafts.hatchet.minShorteningScale=DONOR_BANDS.hatchet.minShorteningScale;
    next.hatchetBandPreset='hatchet-band-minimum-90-v1';
    next.recipes = cleanRecipes(Object.hasOwn(incoming, 'recipes') ? incoming.recipes : reference.recipes);
    config = next;
    headKeys = new WeakMap(Object.entries(config.heads).map(([key,head])=>[head,key]));
    revision++;
    canvases.clear();
    boredCanvases.clear(); // Any renamed/moved/reshaped bore recomposes from the original source art.
    if (persist) persistDraft(); // A full/disabled store must never prevent returning the validated in-memory configuration.
    return config;
  }
  function decode(key) {
    const match = /^(?:modular:([^:]+):([^:]+):([^:]+)|banditModular:([^:]+):([^:]+):([^:]+):([a-z0-9_-]+))$/.exec(String(key || '')); // Unique captain loot shares the real Foundry haft/head/metal codec without becoming a forge recipe.
    const shaft = match?.[1] || match?.[4], head = match?.[2] || match?.[5], metal = match?.[3] || match?.[6]; // Both key families resolve to the same authored modular donor identity.
    return match && Object.hasOwn(config.shafts, shaft) && Object.hasOwn(config.heads, head)
      ? { shaft, head, metal } : null; // Inherited prototype fields are not catalog parts.
  }
  function itemKey(shaft, head, metal) { return `modular:${shaft}:${head}:${metal}`; }
  function sourceShape(key) {
    const parts = decode(key); // Grip, scale, hand mode, and pose always use the donor shaft.
    return parts ? config.shafts[parts.shaft].sourceShape : null;
  }
  function settings(shaft, head) { return { ...NEUTRAL, ...(config.shafts[shaft]?.overrides[head] || {}) }; } // Only selected combination's corrections.
  function isDisallowed(shaft, head) {
    return !Object.hasOwn(config.shafts, shaft) || !Object.hasOwn(config.heads, head) ||
      config.heads[head].craftDisabled === true || // Retired heads still render on saved gear, but cannot form new forgeable pairs.
      (config.heads[head].mount?.type === 'flail' && !config.heads[head].flailAssembly && !config.shafts[shaft].flailAssembly) || // A flexible-only head must not silently become a baked rigid head.
      (!!config.shafts[shaft].flailAssembly && !!config.heads[head].flailAssembly) || // One rope owner per final weapon; no nested/double flails.
      (!!config.shafts[shaft].flailAssembly && !flailTemplate(config.shafts[shaft].flailAssembly)) ||
      (!!config.heads[head].flailAssembly && !flailTemplate(config.heads[head].flailAssembly)) ||
      !matchingMounts(config.shafts[shaft], config.heads[head]).length ||
      config.shafts[shaft].overrides[head]?.disallow === true;
  }
  function loadImage(path, base = '') {
    const url = base + path; // Editors supply the docs-relative prefix.
    if (!images.has(url)) images.set(url, new Promise((resolve, reject) => {
      const image = new Image(); // Reused original bitmap; CORS must precede src.
      image.crossOrigin = 'anonymous';
      image.onload = () => resolve(image);
      image.onerror = () => { images.delete(url); reject(new Error(`Could not load ${path}`)); };
      image.src = url;
    }));
    return images.get(url);
  }
  function headTransform(mount, values, headMount) {
    const src = headMount, target = mount; // Head/source and shaft/destination directed lines.
    const hx = src.end.x - src.start.x, hy = src.end.y - src.start.y; // Direction and physical authored length of the head's tang/eye.
    const tx = target.end.x - target.start.x, ty = target.end.y - target.start.y; // Matching directed haft mount.
    const srcLength = Math.hypot(hx, hy), targetLength = Math.hypot(tx, ty); // Uniform automatic scale follows line-length ratio.
    if (srcLength < 1 || targetLength < 1) throw new Error('Mount arrows must be at least one pixel long.');
    const baseAngle = Math.atan2(ty, tx) - Math.atan2(hy, hx); // Rotate the head's arrow exactly onto the haft's arrow.
    const ratio = targetLength / srcLength; // Automatic stretch is applied ONLY along the head's drawn mounting axis.
    const ux = hx / srcLength, uy = hy / srcLength; // Unit tangent of the original head arrow.
    const delta = ratio - 1; // Rank-one axis stretch leaves the perpendicular dimension untouched.
    const fitA = 1 + delta * ux * ux, fitB = delta * ux * uy; // First column and off-diagonal of the head-axis fit.
    const fitC = fitB, fitD = 1 + delta * uy * uy; // Second column of the axis-only fit.
    const angle = baseAngle + values.rotation * Math.PI / 180; // Pair rotation is an additional correction.
    const sx = values.scaleX * (values.flipX ? -1 : 1), sy = values.scaleY * (values.flipY ? -1 : 1); // Pair scale/flip follows fitting.
    const cos = Math.cos(angle), sin = Math.sin(angle); // Final rotation aligns directed arrows.
    const a = cos * sx * fitA - sin * sy * fitB, b = sin * sx * fitA + cos * sy * fitB;
    const c = cos * sx * fitC - sin * sy * fitD, d = sin * sx * fitC + cos * sy * fitD;
    const shaftAxis = Math.atan2(ty, tx) + Math.PI / 2; // Pair offsets are in the haft's local axes, preserving legacy socket offsets.
    const ox = Math.cos(shaftAxis) * values.x - Math.sin(shaftAxis) * values.y;
    const oy = Math.sin(shaftAxis) * values.x + Math.cos(shaftAxis) * values.y;
    return { a, b, c, d, e: target.start.x + ox - a * src.start.x - c * src.start.y,
      f: target.start.y + oy - b * src.start.x - d * src.start.y }; // Exact Canvas affine matrix.
  }
  function multiplyAffine(parent, child) {
    // Compose a primitive's local transform underneath the attachment rig, never underneath the shaft sprite.
    return {
      a: parent.a * child.a + parent.c * child.b,
      b: parent.b * child.a + parent.d * child.b,
      c: parent.a * child.c + parent.c * child.d,
      d: parent.b * child.c + parent.d * child.d,
      e: parent.a * child.e + parent.c * child.f + parent.e,
      f: parent.b * child.e + parent.d * child.f + parent.f,
    };
  }
  function attachmentRig(shaft, head, values) {
    const layout = shaftRigTransform(shaft);
    const parent = {
      a: layout.scaleX, b: 0, c: 0, d: layout.scaleY,
      e: 225 + layout.x - 225 * layout.scaleX,
      f: 602 + layout.y - 602 * layout.scaleY,
    }; // Parent attachment primitive transform; shaft image and shaft VFX are intentionally siblings, not children.
    if (!head) return { kind: 'attachmentRig', parent, children: [], shaftOutsideRig: true }; // Operation/junction-only callers need the parent, without a fitted head.
    if (shaft?.flailAssembly || head?.flailAssembly) {
      const ropes = (shaft.mounts || []).map((mount,index)=>({mount,index})).filter(entry=>entry.mount.type==='rope');
      const anchor = authoredFlailAnchor(shaft,head); // No use of head.mount or headTransform for a flexible head.
      const authored = flailTemplate(head.flailAssembly || shaft.flailAssembly)?.flail?.chain;
      const length = (Number(authored?.lengthPx)||160)*(Number(authored?.scaleY??authored?.scale)||1);
      const guides = ropes.length ? ropes : anchor
        ? [{mount:{type:'rope',start:anchor,end:{x:anchor.x,y:anchor.y+length}},index:-1}] : [];
      return { kind:'flailSuspensionRig',parent,shaftOutsideRig:true,
        children:guides.map(({mount,index})=>({
          kind:'rope',index,type:'rope',children:[],localMount:mount,
          worldMount:{type:'rope',start:rigPoint(shaft,mount.start),end:rigPoint(shaft,mount.end)}
        })) }; // The Tool Hub attachment replaces ANY modular-head mount, even for old flails without a rope line.
    }
    const compatible = rigidMountAssignments(shaft,head,values); // Same deduplicated selection as Foundry.
    const mode=rigidMountMode(shaft,head,values); // Explicit choices never silently fall back.
    const selected = compatible.length || mode ? compatible : (shaft?.mounts || []).map((mount,index)=>({mount,index})).filter(entry=>entry.mount.type!=='rope').slice(0,1); // Retain legacy saved-weapon fallback for untouched pairs only.
    const children = selected.map(({ mount, index }) => {
      const region = regionAt(shaft,{x:(mount.start.x+mount.end.x)/2,y:(mount.start.y+mount.end.y)/2});
      const regionMatrix=regionAffine(region); // Mount and fitted primitive are descendants of this local area.
      const localMatrix = headTransform(mount, values, head.mount); // Fit first; inherit region and overall rig parents afterward.
      return {
        kind: 'mount', index, type: mount.type, localMount: mount, regionId:region?.id||null, regionMatrix,
        worldMount: { type: mount.type, start: rigPoint(shaft,mount.start,region), end: rigPoint(shaft,mount.end,region) },
        children: [{
          kind: 'primitive', source: 'head', localMatrix,
          worldMatrix: multiplyAffine(multiplyAffine(parent,regionMatrix), localMatrix),
        }],
      };
    }); // Rig owns every fitted head primitive and tang/eye fitting as descendants, not just transformed coordinates.
    return { kind: 'attachmentRig', parent, children, shaftOutsideRig: true };
  }
  function compositionFrame(shaft, head, bounds, values, bridgeOps = [], junctionImages = {}, rig = attachmentRig(shaft,head,values)) {
    let left = 0, top = 0, right = 450, bottom = 1204; // Neutral shaft footprint is preserved for existing held poses.
    const shaftArt=shaftArtTransform(shaft);
    if (shaftArt.enabled) for(const x of [0,450]) for(const y of [0,1204]){
      const p=duplicatePoint({x,y},shaftArt);
      left=Math.min(left,p.x);top=Math.min(top,p.y);right=Math.max(right,p.x);bottom=Math.max(bottom,p.y);
    } // Opt-in shaft artwork may extend outside its fixed, original 450x1204 footprint.
    for (const mount of rig.children) {
      for (const primitive of mount.children) {
        const matrix = primitive.worldMatrix; // Same parent*child transform that the canvas renderer uses.
        for (const x of [bounds.left, bounds.right]) for (const y of [bounds.top, bounds.bottom]) {
          const px = matrix.a * x + matrix.c * y + matrix.e, py = matrix.b * x + matrix.d * y + matrix.f;
          left = Math.min(left, px); top = Math.min(top, py); right = Math.max(right, px); bottom = Math.max(bottom, py);
        }
      }
    }
    // A moved junction or bridge can extend further than the attached head. Include these children before allocating the bitmap.
    const parent = attachmentRig(shaft).parent;
    for (const op of bridgeOps) {
      if (op.junction) {
        const piece = junctionImages[op.junction];
        if (!piece) continue;
        const halfW = piece.width / 2 * op.scale, halfH = piece.height / 2 * op.scale;
        const angle = op.rotation * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
        for (const x of [-halfW, halfW]) for (const y of [-halfH, halfH]) {
          const localX = op.x + cos * x - sin * y, localY = op.y + sin * x + cos * y;
          const region=(shaft.rigRegions||[]).find(region=>region.id===op._rigRegionId);
          const matrix=region ? multiplyAffine(parent,regionAffine(region)) : parent;
          const px = matrix.a * localX + matrix.c * localY + matrix.e;
          const py = matrix.b * localX + matrix.d * localY + matrix.f;
          left = Math.min(left, px); top = Math.min(top, py); right = Math.max(right, px); bottom = Math.max(bottom, py);
        }
      } else if (op.points) {
        for (const [x,y] of op.points) {
          const rx = Math.max(0, op.rX || op.r || 0), ry = Math.max(0, op.rY || op.r || 0);
          left = Math.min(left, x-rx); right = Math.max(right, x+rx);
          top = Math.min(top, y-ry); bottom = Math.max(bottom, y+ry);
        }
      }
    }
    left = Math.floor(left) - 4; top = Math.floor(top) - 4;
    return { left, top, width: Math.ceil(right) + 4 - left, height: Math.ceil(bottom) + 4 - top };
  }
  function visibleBounds(image) {
    if (alphaBounds.has(image)) return alphaBounds.get(image);
    const sample = document.createElement('canvas'); // Read original source alpha in its authored coordinate frame.
    sample.width = 450; sample.height = 1204;
    const context = sample.getContext('2d', { willReadFrequently: true }); // One-time scan, never part of a render frame.
    context.drawImage(image, 0, 0, 450, 1204);
    const pixels = context.getImageData(0, 0, 450, 1204).data; // Include even faint authored pixels to avoid silently trimming material.
    let left = 450, top = 1204, right = 0, bottom = 0; // Nonzero-alpha source envelope.
    for (let y = 0; y < 1204; y++) for (let x = 0; x < 450; x++) if (pixels[(y * 450 + x) * 4 + 3]) {
      left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
    }
    const bounds = right ? { left, top, right, bottom } : { left: 0, top: 0, right: 0, bottom: 0 }; // Empty assets still retain the donor frame.
    alphaBounds.set(image, bounds);
    return bounds;
  }
  function planeLayout(canvas, referenceWidth = 0.5) {
    const frame = canvas?.modularFrame || { left: 0, top: 0, width: 450, height: 1204 }; // Layout uses logical authoring pixels, independent of bitmap downsampling.
    const unit = referenceWidth / 450; // Same world units per authored pixel as every original weapon.
    return { width: frame.width * unit, height: frame.height * unit,
      x: (frame.left + frame.width / 2 - 225) * unit,
      y: -(frame.top + frame.height / 2 - 602) * unit };
  }
  function fitPlaneGeometry(geometry, canvas, referenceWidth = 0.5) {
    const layout = planeLayout(canvas, referenceWidth); // Updates a shared quad, preserving its identity for dual-wield/NPC copies.
    const fittedGeometry=geometry; // Async composition/recolor must never overwrite the first four vertices of the private fitted mesh.
    geometry=global.HeldGroundPose?.originalGeometryFor?.(geometry)||geometry;
    if (geometry.userData?.modularLayout && Object.keys(layout).every(key => geometry.userData.modularLayout[key] === layout[key])) return false;
    global.HeldGroundPose?.prepareGeometryUpdate?.(fittedGeometry);
    const position = geometry.attributes.position; // A one-segment PlaneGeometry has these four corners and unchanged UVs.
    position.setXYZ(0, layout.x - layout.width / 2, layout.y + layout.height / 2, 0);
    position.setXYZ(1, layout.x + layout.width / 2, layout.y + layout.height / 2, 0);
    position.setXYZ(2, layout.x - layout.width / 2, layout.y - layout.height / 2, 0);
    position.setXYZ(3, layout.x + layout.width / 2, layout.y - layout.height / 2, 0);
    position.needsUpdate = true;
    geometry.parameters.width = layout.width; geometry.parameters.height = layout.height;
    if (!geometry.userData) geometry.userData = {};
    geometry.userData.modularLayout = layout;
    geometry.computeBoundingBox(); geometry.computeBoundingSphere();
    return true;
  }
  async function compose(shaftKey, headKey, base = '', { keyed = false } = {}) {
    const cacheKey = `${revision}:${base}:${shaftKey}:${headKey}:${keyed}`; // Metal is recolored later through the existing pipeline.
    const art = path => keyed && global.ToolMaterials ? global.ToolMaterials.keyedPath(path) : path; // Keyed only for the recolour pipeline.
    if (canvases.has(cacheKey)) return canvases.get(cacheKey);
    const shaft = config.shafts[shaftKey], head = config.heads[headKey]; // Validated manifest entries.
    if (!shaft || !head) throw new Error('Unknown weapon parts.');
    const values = settings(shaftKey,headKey); // Snapshot pair settings with the source parts before async image loads.
    const flail = flailRecipe(shaftKey, headKey); // Animated assemblies must not receive a baked rigid head in their base PNG.
    const pieces = flail ? [] : [...new Set(expandOps(values.bridges?.strokes || []).filter(op => op.junction).map(op => op.junction))];
    const junctionsReady = Promise.all(pieces.map(name => loadImage(junctionPath(name), base).then(image => [name, image],
      () => { global.console?.warn?.('Modular weapon junction piece missing:', name); return [name, null]; })));
    const task = Promise.all([loadImage(art(shaft.sprite), base), flail ? Promise.resolve(null) : loadImage(art(head.sprite), base), junctionsReady]).then(([shaftImage, headImage, junctionList]) => {
      const rig=flail?null:attachmentRig(shaft,head,values); // Compute once for bounds, painting and preview provenance.
      const frame = flail ? { left: 0, top: 0, width: 450, height: 1204 }
        : compositionFrame(shaft, head, visibleBounds(headImage), values,
          rigBridgeOperations(shaft, values.bridges?.strokes || []), Object.fromEntries(junctionList),rig); // Animated heads are separate Three.js planes; the base keeps its 450×1204 authored socket coordinates.
      let pixelScale = Math.min(1, 2048 / Math.max(frame.width, frame.height), Math.sqrt(2097152 / (frame.width * frame.height))); // Bound mobile texture memory without cropping logical geometry.
      if (pixelScale < 1) {
        const padding = Math.ceil(4 / pixelScale); // Retain several bitmap pixels of outline clearance even after extreme downsampling.
        frame.left -= padding; frame.top -= padding; frame.width += padding * 2; frame.height += padding * 2;
        pixelScale = Math.min(1, 2048 / Math.max(frame.width, frame.height), Math.sqrt(2097152 / (frame.width * frame.height)));
      }
      const canvas = document.createElement('canvas'); // Bitmap resolution may shrink for extreme authoring; the donor frame and world scale never change.
      canvas.width = Math.max(1, Math.ceil(frame.width * pixelScale)); canvas.height = Math.max(1, Math.ceil(frame.height * pixelScale));
      canvas.modularFrame = frame;
      if(global.ModularWeaponsKeepReference && rig){
        canvas.modularAttachmentRig=rig; // Editor-only diagnostics identify the exact painted rig.
        canvas.modularMountTypeMode=rigidMountMode(shaft,head,values)||'auto';
      }
      const ctx = canvas.getContext('2d'); // All drawing remains in original source-pixel coordinates.
      const paint = componentPainter(canvas); // Rasterize and outline each independent primitive at final bitmap resolution.
      ctx.scale(canvas.width / frame.width, canvas.height / frame.height);
      ctx.translate(-frame.left, -frame.top);
      const protectedCanvas = shaft.fireAssembly ? document.createElement('canvas') : null; // Preserve nonmetal living-shaft pixels when the forged HEAD receives metal/verdigris.
      if (protectedCanvas) { protectedCanvas.width = canvas.width; protectedCanvas.height = canvas.height; }
      const protectedCtx = protectedCanvas?.getContext('2d') || null; // Bound to this composition, not per-frame.
      if (protectedCtx) {
        protectedCtx.scale(canvas.width / frame.width, canvas.height / frame.height);
        protectedCtx.translate(-frame.left, -frame.top);
      }
      function paintHaft() {
        const fire = shaft.fireAssembly && global.WEAPON_SPRITE_ASSEMBLY_CONFIG?.weapons?.[shaft.fireAssembly]?.base;
        const artImage = fire?.material === 'marker'
          ? global.HobunjiLayeredWeaponEffects?.recolorMarker?.(shaftImage, fire.sourceHex, fire.targetHex) || shaftImage
          : shaftImage; // The shaft's fixed artwork is recolored, but never scaled or translated with its mounting rig.
        const image = boreShaft(shaft, artImage, head, keyed); // Apply transparent, shaded bores to the shaft before any head overlays or manual pair brush operations.
        const art=shaftArtTransform(shaft); // Optional shaft-only scale/translation; head primitives remain under their separate rig.
        for (const context of [ctx, protectedCtx].filter(Boolean)) {
          context.save();
          if (art.enabled) {
            context.translate(225+art.x,602+art.y);
            context.scale(art.scaleX,art.scaleY);context.translate(-225,-602);
          }
          const draw = target => { // Crop inside the isolated component so its cut edge receives ink too.
            if (shaft.crop) {
              target.beginPath(); target.rect(shaft.crop.x, shaft.crop.y, shaft.crop.width, shaft.crop.height); target.clip();
            }
            target.drawImage(image, 0, 0, 450, 1204);
          };
          if (context === ctx) paint(context, visibleBounds(image), draw);
          else draw(context); // The original alpha-only nonmetal protection mask needs no RGB processing.
          context.restore(); // Shaft-art transform also applies to the nonmetal mask; forged heads stay independent.
        }
      }
      function paintHeads() {
        const needsParent = rig.parent.a !== 1 || rig.parent.d !== 1 || rig.parent.e !== 0 || rig.parent.f !== 0;
        const drawChildren = (context, eraseShaft = false) => {
          context.save(); // Parent is active ONLY around rig children, never around paintHaft().
          if (eraseShaft) context.globalCompositeOperation = 'destination-out';
          if (needsParent) {
            const t = rig.parent;
            context.transform(t.a, t.b, t.c, t.d, t.e, t.f); // One parent scaling rig; all primitives and sockets are its children.
          }
          for (const mounting of rig.children) for (const primitive of mounting.children) {
            const t = primitive.localMatrix, area=mounting.regionMatrix; // Selected area is a parent of the fitted head primitive.
            context.save();
            if (mounting.regionId) context.transform(area.a, area.b, area.c, area.d, area.e, area.f);
            context.transform(t.a, t.b, t.c, t.d, t.e, t.f);
            if (eraseShaft) context.drawImage(headImage, 0, 0, 450, 1204);
            else paint(context, visibleBounds(headImage), target => target.drawImage(headImage, 0, 0, 450, 1204));
            context.restore();
          }
          context.restore();
        };
        drawChildren(ctx);
        if (protectedCtx && values.layerOrder === 'head-over-haft') {
          drawChildren(protectedCtx, true); // The same parent and descendants occlude only covered nonmetal-shaft pixels.
        }
      }
      if (flail) paintHaft(); // Rope/head are separate runtime children; never duplicate them in the held base texture.
      else {
        if (values.layerOrder === 'head-over-haft') { paintHaft(); paintHeads(); } // Specific pair opts into foreground heads.
        else { paintHeads(); paintHaft(); } // Default: all repeated heads behind the single, intact haft.
        applyBridges(canvas, frame, values.bridges, Object.fromEntries(junctionList), shaft, paint); // All strokes and expanded recipes follow the same parent rig as head primitives.
      }
      if (protectedCtx) {
        const rgba = protectedCtx.getImageData(0, 0, canvas.width, canvas.height).data;
        const mask = new Uint8Array(canvas.width * canvas.height); // One byte per protected shaft pixel; head metal remains exposed.
        for (let i = 0; i < mask.length; i++) mask[i] = rgba[i * 4 + 3] > 0 ? 1 : 0;
        canvas.modularNonMetalMask = mask; // ToolMetalRecolor restores original full-shaft colors after tinting only metal head pixels.
      }
      return canvas;
    });
    canvases.set(cacheKey, task);
    task.catch(() => canvases.delete(cacheKey));
    if (canvases.size > 64) canvases.delete(canvases.keys().next().value);
    return task;
  }
  const SIDE_TANG_SLOPE = Math.tan(Math.PI / 6); // A tang leaning at least 30° from the haft's vertical axis is a sideways blade mount.
  function effectiveAttackAnimation(shaftKey, headKey, source) {
    const animation = settings(shaftKey, headKey).animation; // Preserve authored pair choices for straight-mounted weapons.
    const shaft = config.shafts[shaftKey], head = config.heads[headKey]; // Resolve the physical mounting geometry for this assembled weapon.
    if (animation !== 'thrust' || source?.animStyle !== 'sweep' || head?.mount?.type !== 'blade'
        || shaft?.flailAssembly || head?.flailAssembly) return animation;
    // A normally sweeping haft cannot thrust with a blade set across its length, regardless of the head donor's style.
    return matchingMounts(shaft, head).some(mount => {
      const dx = mount.end.x - mount.start.x, dy = mount.end.y - mount.start.y; // Effective tang direction after authored rig adjustments.
      return Math.abs(dx) >= Math.abs(dy) * SIDE_TANG_SLOPE;
    }) ? 'sweep' : animation;
  }
  function registerDefinitions(defs, shapes, metals, metalKeys) {
    for (const [shaftKey, shaft] of Object.entries(config.shafts)) {
      if (shaft.editorOnly) continue; // Incomplete upload previews cannot create forgeable weapon items.
      const source = shapes[shaft.sourceShape] || { animStyle: 'sweep', weaponIdleClass: 'heavy' }; // Future/relic source shapes still get a usable baseline.
      for (const [headKey, head] of Object.entries(config.heads)) for (const metalKey of metalKeys) {
        if (head.editorOnly) continue; // Uncalibrated previews lack definitions; craftDisabled heads retain definitions for existing saved weapons.
        const key = itemKey(shaftKey, headKey, metalKey); // Pre-register metadata only; no image loads for unowned combinations.
        const animation = effectiveAttackAnimation(shaftKey, headKey, source); // Angled tangs on sweeping hafts cannot inherit an axial thrust.
        const toolSlots = shaft.toolWorthy === true ? (head.toolSlots || []).filter(slot => UTILITY_SLOTS.has(slot)) : []; // Ordinary tool roles still require a tool-worthy haft and matching head.
        if (shaft.toolWorthy === true && shaftKey === 'pick-shovel') toolSlots.push('pick'); // Its reversible working end makes any compatible mounted head a mining pick, independent of head toolSlots.
        const assembly = flailRecipe(shaftKey, headKey); // Dynamic head/rope config rides the existing gameplay and editor renderer.
        defs[key] = { ...source, animStyle: animation, comboStyle: animation,
          label: weaponName(shaftKey, headKey, metals[metalKey]?.label || metalKey), icon: '⚒️', sprite: key,
          slots: ['weapon', ...new Set(toolSlots)], dmgType: weaponDamageType(shaftKey, headKey), spinning: false,
          shapeKey: shaft.sourceShape, metalKey, itemKey: key,
          modular: { shaft: shaftKey, head: headKey }, ...(assembly ? { weaponAssembly: assembly } : {}),
          weaponIdleClass: source.weaponIdleClass || 'light' };
      }
    }
  }
  function unlockedParts(unlockedShapes, gear, defs) {
    const sources = new Set(unlockedShapes || []); // Existing smith unlock authority also covers discovery and trust gifts.
    for (const [key, owned] of Object.entries(gear?.tools || {})) {
      if (!owned || defs[key]?.modular || gear?.foundWeapons?.[key]) continue; // Looted fort weapons give no modular pieces.
      if (defs[key]?.shapeKey) sources.add(defs[key].shapeKey);
      if (config.heads[key] || config.shafts[key]) sources.add(key);
    }
    for (const record of Object.values(gear?.harlyaoRelics || {})) {
      if (record.shape === 'longsword') sources.add('harlyaoLongsword');
      if (record.shape === 'warhammer') sources.add('warhammer');
      if (record.shape === 'broadsword') sources.add('harlyaoBroadsword');
    }
    const shafts = Object.keys(config.shafts).filter(key => !config.shafts[key].editorOnly && sources.has(config.shafts[key].sourceShape)); // Known donor shapes only.
    const heads = Object.keys(config.heads).filter(key => !config.heads[key].editorOnly && !config.heads[key].craftDisabled && sources.has(config.heads[key].sourceShape)
      && shafts.some(shaft => !isDisallowed(shaft, key))); // Avoid exposing heads incompatible with every unlocked shaft.
    return { heads, shafts: shafts.filter(shaft => heads.some(head => !isDisallowed(shaft, head))) };
  }
  try {
    const storage = global.localStorage; // Shared browser draft storage, if available.
    const recent = storage?.getItem(DRAFT_KEY), prior = storage?.getItem(OLD_DRAFT_KEY);
    const oldest = storage?.getItem(LEGACY_DRAFT_KEY); // Existing draft preference stays v5 > v4 > v3.
    const needsKylieUpgrade = storage?.getItem(KYLIE_TOOL_MIGRATION_KEY) !== '1'; // One-time migration preserves future explicit checkbox edits.
    const needsPickShaftUpgrade = storage?.getItem(PICK_SHAFT_MIGRATION_KEY) !== '1'; // Previously stored catalog drafts still allow the newly forgeable Pick-Shovel shaft.
    const needsWarCleaverUpgrade = storage?.getItem(WAR_CLEAVER_SHAFT_MIGRATION_KEY) !== '1'; // Old local imports otherwise hide the now-authorized War-cleaver grip.
    const needsTangDirectionUpgrade = storage?.getItem(COMPANION_TANG_DIRECTION_MIGRATION_KEY) !== '1'; // Existing v5 drafts may contain the old reversed automatic arrows.
    const needsPairFitUpgrade = storage?.getItem(PAIR_FIT_MIGRATION_KEY) !== '1'; // Authored neutral-angle presets must supersede only their matching old copies.
    const needsSpikedSweepUpgrade=storage?.getItem(SPIKED_SWEEP_MIGRATION_KEY)!=='1'; // A browser draft may predate the authored sweep correction.
    if (recent || prior || oldest) {
      const draft = recent ? JSON.parse(recent) : prior ? addCompanionsToPreviousDraft(JSON.parse(prior)) : JSON.parse(oldest); // Preserve every other authored setting.
      if (needsKylieUpgrade && draft.shafts?.kylie) draft.shafts.kylie.toolWorthy = true; // Old drafts must not mask the new shipped Kylie capability.
      if (needsPickShaftUpgrade && draft.shafts?.['pick-shovel']) draft.shafts['pick-shovel'].editorOnly = false; // Enables old user-authored drafts without altering their mounts or pair art.
      if (needsWarCleaverUpgrade && draft.shafts?.['war-cleaver']) draft.shafts['war-cleaver'].editorOnly = false; // One-time migration; pair exclusions and authored transforms stay untouched.
      const repairedTangDirection = needsTangDirectionUpgrade && repairLegacyCompanionTangDirections(draft); // Only repair unchanged backwards companion arrows.
      migratedPairFits = needsPairFitUpgrade ? migrateOldPairFits(draft) : 0; // Keep deliberately edited pair corrections intact.
      let repairedSpikedSweep=false; // Only the Spiked Wooden Head's accidental thrust settings are migrated.
      if(needsSpikedSweepUpgrade)for(const shaft of Object.values(draft.shafts||{})){
        const pair=shaft.overrides?.['porakaneki-greatclub'];
        if(pair?.animation==='thrust'){pair.animation='sweep';repairedSpikedSweep=true;}
      }
      replace(draft, !recent || needsKylieUpgrade || needsPickShaftUpgrade || needsWarCleaverUpgrade || repairedTangDirection || migratedPairFits > 0 || repairedSpikedSweep);
    }
    // Never mark a draft migration complete if its updated configuration could not be stored.
    if(draftPersistence.ok!==false) {
      if (needsKylieUpgrade) storage?.setItem(KYLIE_TOOL_MIGRATION_KEY, '1');
      if (needsPickShaftUpgrade) storage?.setItem(PICK_SHAFT_MIGRATION_KEY, '1');
      if (needsWarCleaverUpgrade) storage?.setItem(WAR_CLEAVER_SHAFT_MIGRATION_KEY, '1');
      if (needsTangDirectionUpgrade) storage?.setItem(COMPANION_TANG_DIRECTION_MIGRATION_KEY, '1');
      if (needsPairFitUpgrade) storage?.setItem(PAIR_FIT_MIGRATION_KEY, '1');
      if (needsSpikedSweepUpgrade) storage?.setItem(SPIKED_SWEEP_MIGRATION_KEY, '1');
    }
  } catch (error) { global.__farmLog?.(`[Foundry] Ignored invalid attachment draft: ${error.message}`, 'warn'); }
  global.ModularWeapons = { getConfig: () => config, replace, persistDraft, draftPersistence:()=>({...draftPersistence}), settings, isDisallowed, transforms, decode, itemKey, sourceShape, weaponName, weaponDamageType, flailRecipe, flailGuide, authoredFlailAnchor, isFlailHead, resolvedBores, boreShaft, cleanBores, headTransform, compositionFrame, planeLayout, fitPlaneGeometry, compose, loadImage, outlineComponentPixels, outlinedImage, registerDefinitions, unlockedParts, matchingMounts, matchesRigidMount, rigidMountAssignments, rigidMountMode,
    duplicateTransform, duplicatePoint, shaftRigTransform, shaftArtTransform, cleanShorteningBands, cleanRigRegions, regionAt, regionAffine, affinePoint, rigPoint, shaftMounts, attachmentRig, rigBridgeOperations, multiplyAffine, JUNCTIONS, junctionPath, drawJunction, expandOps,
    diagnostics: key => ({ parts: decode(key), gripSource: sourceShape(key),
      name: decode(key) ? weaponName(decode(key).shaft, decode(key).head, decode(key).metal) : null,
      flailOwner: decode(key) ? (config.heads[decode(key).head].flailAssembly ? 'head' : config.shafts[decode(key).shaft].flailAssembly ? 'haft' : null) : null,
      cachedSprites: canvases.size, migratedPairFits, revision }) };
})(window);
