// In-game pants garment: a 2D garment PNG skinned onto the avatar's legs.
//
// The Pants Rig Author (docs/tools/pants-rig-author) produces, per garment, a beltline, leg bones and a five-channel
// weight map, and per species/gender a portrait beltline + leg thickness (window.HOBUNJI_PANTS_RIGS, see
// docs/config/pants-rigs.js). This module turns that data into a deformable mesh parented to the avatar and, every
// frame, aligns the garment's 2D thigh/calf bones onto the live procedural 3D leg bones (js/pants-rig-core.js does the
// maths) and skins the mesh with the painted weights. The belt-weighted part stays rigid with the body.
//
// Owners (game.js: NPC walkers, the player avatar) call attach() once the avatar and its procedural legs exist,
// update() each frame right after the legs tick, setAppearance() when the worn item is re-dyed or re-woven, and
// dispose() with the avatar. The garment's art is rendered through ClothingWeavingSystem.renderClothingLayers so dye
// and weaving behave exactly like every other cloth garment.
(function (global) {
  'use strict';

  if (global.PantsGarmentRenderer) return;

  const CUFF_CORE = 0.03, CUFF_FADE = 0.12; // Inflated pants: where a leg opening is fully opened to the ankle, and where that eases out.
  const HOOP_CORE = 0.03, HOOP_FADE = 0.07; // Distance (garment units) around an ankle spline that is fully rigid, and where that fades out.
  const DEFAULT_SEGMENTS = 24; // Standalone full-grid fallback: 576 triangles per leg, near the default player portrait's 616.
  const PANTS_REST_PLANE_Z = 0; // Garment rest art shares the portrait plane, rather than protruding through its front pixels.
  const NPC_SEGMENTS = 18; // Standalone NPC-grid fallback: 324 triangles per leg, near the default NPC portrait's 320.
  const segmentsForBudget = mode => global.PNGPlaneAvatar?.meshBudget?.resolve?.(mode)?.pantsSegments || (mode === 'npc' ? NPC_SEGMENTS : DEFAULT_SEGMENTS); // Shared budget owns both modes when loaded.
  const NPC_DEFAULT_PANTS_DYE = 'dye:CLOTH:brown'; // Same dye-reference format as the NPC overwear dye (appliedDyes.CLOTH).
  const PANTLESS_SPECIES = new Set(['omgurku', 'nohuknuk']); // Anatomies without ordinary humanoid pants geometry.
  const NO_DEFAULT_PANTS = new Set([...PANTLESS_SPECIES, 'kenkari', 'rakakoan', 'rakako-an', "rakako'an", 'rakako’an', 'porakaneki']); // Species that retain bare legs unless explicitly dressed.
  const DEFAULT_PANTS_APPEARANCE = Object.freeze({ primaryHex: '#FFF0CC', secondaryHex: '#FFF0CC', patternHex: '#ffffff', weaving: null, cut: 'underwear' }); // Cream underwear: visual-only, never an inventory article, and still nude for PublicIndecency.
  // Underwear hem, in each leg's own 2D thigh bone: fraction hip->knee where the hem crosses the bone. Kept above the art's
  // thigh/calf weight blend (pants_basic: pure thigh to v~0.53, calf by v~0.60), so the whole visible garment rides the thigh.
  const UNDERWEAR_HEM_T = 0.55;
  const UNDERWEAR_HEM_INK = 0.022; // Hem ink thickness as a fraction of art width (matches pants_basic's ~11px cuff outline at 500px).
  const DEFAULT_GARMENT_ID = 'pants_basic';
  const FALLBACK_CHARACTER_KEY = '__default'; // Species/gender without their own authored record share this fit.
  const DOUBLE_SIDE = 2;
  const MESH_NAME = 'PantsGarmentMesh';
  const handles = new Set(); // Live garments, for diagnostics.
  const boundLegHandles = new WeakSet(); // A wardrobe swap reuses one leg update/dispose wrapper rather than stacking another.
  const REST_RECHECK_FRAMES = 30; // A still garment re-checks its legs' rest stance this often (any leg motion checks at once).
  const LEG_SIDES = Object.freeze(['left', 'right']), LEG_JOINTS = Object.freeze(['hip', 'knee', 'ankle']), BONE_NAMES = Object.freeze(['thigh', 'calf']); // Shared per-frame loop lists (no per-frame array literals).

  const core = () => global.HobunjiPantsRig || null;
  const normalizeSpecies = value => String(value || '').trim().toLowerCase().replace(/_/g, '-');
  const isPantlessSpecies = speciesId => PANTLESS_SPECIES.has(normalizeSpecies(speciesId));
  const normalizeGender = value => String(value || '').trim().toLowerCase();
  const PORTRAIT_PRIORITY_SPECIES = new Set(['kenkari', 'rakakoan', 'rakako-an', "rakako'an", 'rakako’an', 'porakaneki']); // Kenkari clothing/portrait inheritors share this intra-actor layer.
  const portraitPriorityFor = species => PORTRAIT_PRIORITY_SPECIES.has(normalizeSpecies(species));
  const PORTRAIT_PRIORITY_PANTS_ORDER = 1.9; // Below both owner face stages (including the shoulder-pet stack); not a world-depth exemption.

  // The shoulder-pet color stack uses depth-tested, depth-write-free art to
  // let the later owner face win over a geometrically nearer paired sprite.
  // Scope the same state to the pants' native color draw, so all tools use
  // it without needing the gameplay compositor or an extra render pass.
  // Borrow the retired floor-reset bit for one owner's foot draw only.
  // Bit 0 remains water tint; bits 2–7 remain shared owner/ruin masks.
  const PANTS_FOOT_BIT = 0x02;
  const footStencilKeys = ['stencilWrite','stencilWriteMask','stencilFunc','stencilRef','stencilFuncMask','stencilFail','stencilZFail','stencilZPass'];
  const pantsStampKeys = ['colorWrite','depthWrite','depthTest','depthFunc',...footStencilKeys];
  let pendingFootOcclusion = null; // Synchronous direct-draw cleanup, never a scene-wide mask.
  const unsafeFootMaskRenderers = global.HobunjiOwnerStencilUnsafeRenderers ||= new WeakSet(); // A failed GPU release must not affect the next owner's feet.
  function pantsVisibleInFootPass(pants, camera) {
    const layers = pants.layers.mask; // World membership survives shell and water-only portrait passes.
    const overlay = 1 << (global.HobunjiRenderLayers?.HELD_OVERLAY ?? 29);
    return (layers & 1) !== 0 || (layers & overlay & (camera?.layers?.mask ?? 0)) !== 0;
  }
  function finishFootOcclusion() {
    // All existing world-pass cleanup sites already call this shared scratch-bit owner.
    global.HobunjiOverwearHandOcclusion?.finish?.();
    pendingFootOcclusion?.();
  }
  function beginFootOcclusion(THREE, handle, renderer, scene, camera, foot, drawMaterial) {
    finishFootOcclusion();
    if (!handle?.ready || handle.disposed || handle.footOcclusionSuspended || !drawMaterial) return false;
    const pants = handle.mesh, source = pants?.material; // Live skinned sprite, including its alpha and overlay mask.
    if (!source?.map || source === drawMaterial || source.visible === false || !pants.parent || !pantsVisibleInFootPass(pants, camera)) return false;
    let node = pants; // Reject hidden or detached clothing.
    while (node && node !== scene) { if (node.visible === false) return false; node = node.parent; }
    if (node !== scene) return false;
    const override = scene.overrideMaterial; // Only the actual foot or its generated outline may borrow the mask.
    if (override && (drawMaterial !== override || !(override.userData?.hobunjiGeneratedShellOutline || override.userData?.hobunjiScreenOutlineMask))) return false;
    if (!override && drawMaterial !== foot.material && !foot.material?.includes?.(drawMaterial)) return false;
    const stats = handle.footOcclusion ||= {maskedDraws:0,releases:0,fallbacks:0,failures:0,lastMode:'none'};
    const fallback = mode => { stats.fallbacks++; stats.lastMode=mode; return false; };
    if (unsafeFootMaskRenderers.has(renderer)) return fallback('unsafe-stencil');
    const gpu = typeof renderer.drawObjectNow === 'function'; // Existing WebGPU direct-draw bridge.
    const target = renderer.getRenderTarget?.(); // Inspect the active framebuffer.
    if (target ? !target.stencilBuffer : gpu ? renderer.stencil === false : !renderer.getContext?.()?.getContextAttributes?.()?.stencil) return fallback('no-stencil');
    if (!gpu && (!renderer.renderBufferDirect || !renderer.state?.buffers?.stencil)) return fallback('no-direct-draw');
    if (drawMaterial.stencilWrite && drawMaterial.stencilFunc !== THREE.AlwaysStencilFunc) return fallback('other-stencil-test');
    const saved = Object.fromEntries(footStencilKeys.map(key => [key, drawMaterial[key]])); // Preserve water replay's writes.
    const stamp = release => {
      const prior = Object.fromEntries(pantsStampKeys.map(key => [key, source[key]])); // Restore garment flags even on failure.
      try {
        Object.assign(source,{colorWrite:false,depthWrite:false,depthTest:!release,depthFunc:THREE.LessEqualDepth,
          stencilWrite:true,stencilWriteMask:PANTS_FOOT_BIT,stencilFunc:THREE.AlwaysStencilFunc,
          stencilRef:PANTS_FOOT_BIT,stencilFuncMask:PANTS_FOOT_BIT,stencilFail:THREE.KeepStencilOp,
          stencilZFail:THREE.KeepStencilOp,stencilZPass:release?THREE.ZeroStencilOp:THREE.ReplaceStencilOp});
        if (gpu) return renderer.drawObjectNow(pants,source,scene,camera) !== false;
        pants.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse,pants.matrixWorld);
        pants.normalMatrix.getNormalMatrix(pants.modelViewMatrix);
        renderer.renderBufferDirect(camera,scene,pants.geometry,source,pants,null);
        return true;
      } finally { Object.assign(source,prior); }
    };
    const clearFailedMask = () => {
      // Recover only the borrowed bit after an exceptional WebGL draw.
      if (gpu) return false; // Full GPU clear would destroy other owners' stencil bits.
      const buffer=renderer.state?.buffers?.stencil;
      if (!buffer) return false;
      try { buffer.setMask(PANTS_FOOT_BIT); buffer.setClear(0); renderer.clear(false,false,true); }
      finally { buffer.setMask(0xff); buffer.setTest(false); }
      return true;
    };
    pendingFootOcclusion = () => {
      pendingFootOcclusion = null;
      Object.assign(drawMaterial,saved);
      try {
        if (!stamp(true)) throw Error('pants stencil release unavailable');
        stats.releases++;
      } catch (_) {
        stats.failures++; stats.lastMode='release-failed';
        let cleared = false; // Only successful masked clear makes the bit reusable.
        try { cleared = clearFailedMask(); } catch (_) {}
        if (!cleared) unsafeFootMaskRenderers.add(renderer);
      }
    };
    try {
      if (!stamp(false)) { pendingFootOcclusion=null; return fallback('direct-draw-unavailable'); } // No submission to release.
      Object.assign(drawMaterial,{stencilWrite:true,stencilWriteMask:saved.stencilWrite?(saved.stencilWriteMask & ~PANTS_FOOT_BIT):0,
        stencilFunc:THREE.NotEqualStencilFunc,stencilRef:(saved.stencilWrite?saved.stencilRef & ~PANTS_FOOT_BIT:0)|PANTS_FOOT_BIT,
        stencilFuncMask:PANTS_FOOT_BIT,stencilFail:THREE.KeepStencilOp,
        stencilZFail:saved.stencilWrite?saved.stencilZFail:THREE.KeepStencilOp,
        stencilZPass:saved.stencilWrite?saved.stencilZPass:THREE.KeepStencilOp});
      stats.maskedDraws++; stats.lastMode='owner-mask';
      return true;
    } catch (_) { stats.failures++; finishFootOcclusion(); return fallback('mask-failed'); }
  }

  function installPortraitPriorityColor(mesh) {
    const before = mesh.onBeforeRender, after = mesh.onAfterRender;
    let pending = null; // The exact drawn material and its original flag (wardrobe/material replacement safe).
    const restore = () => { if (pending) { pending.material.depthWrite = pending.depthWrite; pending = null; } };
    mesh.onBeforeRender = function portraitPriorityPantsBefore(renderer, scene, camera, geometry, material, group) {
      restore(); // Recover even if the previous native draw failed before its after hook.
      before?.call(this, renderer, scene, camera, geometry, material, group);
      if (!material || scene?.overrideMaterial || !(Number(camera?.layers?.mask) & 1)
          || material.colorWrite === false || material.stencilWrite === true || material.depthTest === false) return;
      const frame = global.RenderHooks?.currentWorldFrame?.();
      const pass = frame?.renderer === renderer && frame.scene === scene ? global.WorldRenderPipeline?.currentPass?.() : null;
      if (pass && pass !== 'main' && pass !== 'idle') return; // Never modify dedicated depth/shell/ID draws.
      if (material.depthWrite) {
        pending = { material, depthWrite: material.depthWrite };
        material.depthWrite = false; // Only this garment, only while its color is submitted.
      }
    };
    mesh.onAfterRender = function portraitPriorityPantsAfter(...args) {
      try { restore(); } finally { after?.apply(this, args); }
    };
    return restore; // Also restored by handle disposal or a material replacement.
  }
  
  const characterKey = (speciesId, gender) => `${normalizeSpecies(speciesId)}::${normalizeGender(gender)}`;

  function rigConfig() {
    const source = global.HOBUNJI_PANTS_RIGS;
    return source && typeof source === 'object' ? source : { garments: {}, characters: {} };
  }

  function resolveCharacter(speciesId, gender) {
    const config = rigConfig(), key = characterKey(speciesId, gender); // Same normalized key for authored and automatic profiles.
    const seed = config.automaticCharacters?.[key], fallback = config.characters?.[FALLBACK_CHARACTER_KEY];
    const authored = config.characters?.[key];
    return authored ? { ...(seed || fallback), ...authored } : seed || fallback || null;
  }

  // The pants render parent can be a wrapper: find its child portrait's actual front canvas once at attachment.
  function portraitSourceCanvas(model, plane, supplied = null) {
    if (typeof supplied?.getContext === 'function') return supplied;
    const materials = Array.isArray(plane?.material) ? plane.material : [plane?.material]; // Read the same art for rigid or skinned portraits.
    const candidates = [model?.userData?.sourceCanvas, plane?.userData?.sourceCanvas,
      ...materials.map(material => material?.map?.image),
      plane?.parent?.userData?.sourceCanvas, plane?.parent?.parent?.userData?.sourceCanvas];
    const direct = candidates.find(canvas => typeof canvas?.getContext === 'function');
    if (direct) return direct;
    let nested = null; // One fallback traversal at garment creation, never per rendered frame.
    model?.traverse?.(node => { if (!nested && typeof node?.userData?.sourceCanvas?.getContext === 'function') nested = node.userData.sourceCanvas; });
    return nested;
  }

  const BELT_ALPHA_THRESHOLD = 128; // Ignore antialiased background when reading the actual visible torso width.

  // The authored five points specify where the waist belongs vertically, but may predate changes to the
  // species portrait. Compare against the *actual* connected opaque torso silhouette once at attach time.
  // Full Character Scale is applied on the common parent later, so it must not be applied to these points twice.
  function fitBeltToVisibleTorso(character, canvas) {
    const authored = character?.portraitBeltSpline; // Local portrait-normalized belt authoring, never mutated.
    if (!Array.isArray(authored) || authored.length !== 5 || !canvas?.getContext) return null;
    const width = Math.floor(Number(canvas.width)), height = Math.floor(Number(canvas.height)); // True source pixel grid, before whole-character scale.
    if (width < 8 || height < 8 || authored.some(p => !Number.isFinite(p?.x) || !Number.isFinite(p?.y))) return null;
    const leftX = Math.min(...authored.map(p => p.x)), rightX = Math.max(...authored.map(p => p.x)); // Reference belt span, not the garment art's fixed width.
    const authoredSpan = rightX - leftX; // Used to reject unrelated blobs and preserve intentional belt fit when no torso is measurable.
    if (!(authoredSpan > 0.05)) return null;
    const authoredCenter = (leftX + rightX) / 2; // Follows an asymmetrical torso instead of assuming portrait x=.5.
    const centerPixel = Math.max(0, Math.min(width - 1, Math.floor(authoredCenter * width))); // Seed for the connected alpha run.
    const authoredY = authored.reduce((sum, p) => sum + p.y, 0) / authored.length; // Waist's original vertical position remains authoritative.
    let ctx; // Portrait data source may be an image-backed or otherwise unreadable canvas; keep the authored fit in that case.
    try { ctx = canvas.getContext('2d', { willReadFrequently: true }); } catch (_) { return null; } // Read only small rows, not a whole 200x200 portrait.
    if (!ctx?.getImageData) return null;
    for (const offset of [0, 0.012, 0.025, 0.04, 0.06, 0.08]) { // A waist at the bottom image edge may require moving up to find connected torso pixels.
      const y = Math.max(0, Math.min(height - 1, Math.floor((authoredY - offset) * height))); // Search just above the authored belt, not near the head or arms.
      let pixels; // Current horizontal image row, read once for the candidate waist level.
      try { pixels = ctx.getImageData(0, y, width, 1).data; } catch (_) { return null; } // Tainted or unavailable 2D sources retain the authored fit.
      const solid = x => pixels[x * 4 + 3] >= BELT_ALPHA_THRESHOLD; // Find the torso's connected body, not isolated decorations.
      if (!solid(centerPixel)) continue;
      let left = centerPixel, right = centerPixel; // Grow a single connected silhouette outward from the belt centre.
      while (left > 0 && solid(left - 1)) left--;
      while (right < width - 1 && solid(right + 1)) right++;
      const span = (right + 1 - left) / width; // Width of real opaque pixels, normalized in the same space as authoring points.
      if (span < authoredSpan * 0.5 || span > authoredSpan * 1.8 || span >= 0.95) continue; // Skip centreline fragments, whole-row backdrops and arms.
      const center = (left + right + 1) / (2 * width); // Edge-to-edge centre, including the last opaque pixel's full width.
      const factor = span / authoredSpan; // Uniform x fit for all five points; retains the authored relative positions and y curvature.
      const fitted = authored.map(point => ({ x: center + (point.x - authoredCenter) * factor, y: point.y })); // Local width only; parent Full Character Scale remains separate.
      return { character: { ...character, portraitBeltSpline: fitted }, source: 'connected-torso-alpha', row: y, width: span, authoredWidth: authoredSpan, center, authoredCenter, factor }; // Preserve the original character; render-time taper consumes only these local X values.
    }
    return null; // Invisible/cropped/fragmented torso: prefer authored coordinates to guessing.
  }

  // Only the waist follows alpha width. Stop BEFORE the uppermost cuff spline (which may sit above the knee)
  // and its bilinear sample neighbours, or the foot-fit correction will inherit a wider cuff.
  function taperTorsoBeltPoint(portrait, garmentPoint, garment, torsoFit, prepared = null) {
    if (!torsoFit) return portrait;
    const belt = garment?.pantsBeltSpline; // Garment source-space waist curve used for the top of the tapered width field.
    if (!Array.isArray(belt) || belt.length < 2) return portrait;
    const points = prepared?.beltPoints || [...belt].sort((a, b) => a.x - b.x); // Render builds reuse a single sorted curve across the entire mesh.
    const x = garmentPoint.x; // Source image X, not deformed portrait X.
    let beltY = points[0].y; // Clamp outside the authored spline instead of extrapolating past its endpoints.
    for (let i = 1; i < points.length; i++) {
      if (x <= points[i].x) {
        const t = Math.max(0, Math.min(1, (x - points[i - 1].x) / Math.max(1e-9, points[i].x - points[i - 1].x)));
        beltY = points[i - 1].y + (points[i].y - points[i - 1].y) * t;
        break;
      }
      beltY = points[i].y;
    }
    const knees = prepared ? null : [garment?.legBones?.left?.knee?.y, garment?.legBones?.right?.knee?.y].filter(Number.isFinite); // Only resolve bones for stand-alone diagnostics calls.
    const kneeY = prepared ? prepared.kneeY : knees.length ? knees.reduce((sum, y) => sum + y, 0) / knees.length : beltY + 0.2; // No per-vertex bones allocation in the 65x65 garment mesh.
    const openings = prepared ? null : [...(garment?.legOpenings?.left || []), ...(garment?.legOpenings?.right || [])].map(p => p.y).filter(Number.isFinite); // An angled opening may reach ABOVE its knee.
    const openingMinY = prepared ? prepared.openingMinY : openings.length ? Math.min(...openings) : Infinity; // Earliest opening location in garment source space.
    const taperEndY = Math.min(kneeY, openingMinY - (prepared?.sampleMargin ?? 0.04)); // Stop BEFORE opening sample neighbours so cuff widths remain identical.
    const t = Math.max(0, Math.min(1, (garmentPoint.y - beltY) / Math.max(1e-6, taperEndY - beltY))); // 0 at waist, 1 before either calf ring begins.
    const influence = 1 - t * t * (3 - 2 * t); // Smooth taper joins the untouched leg fit without a hard seam.
    const desired = torsoFit.center + (portrait.x - torsoFit.authoredCenter) * torsoFit.factor; // Aligned to connected visible torso edges.
    return { x: portrait.x + (desired - portrait.x) * influence, y: portrait.y }; // Never modify the Y scale or depth used by the leg rig.
  }

  // The species' hip pivot and leg length in portrait-canvas terms, from the live legs through the portrait plane.
  function posteriorGeometry(THREE, model, plane, nodes) {
    const mapping = portraitMappingFor(THREE, model, plane);
    const hip = new THREE.Vector3(), ankle = new THREE.Vector3(), down = new THREE.Vector3();
    nodes.leftThigh.updateWorldMatrix?.(true, false);
    nodes.leftCalf.updateWorldMatrix?.(true, false);
    hip.setFromMatrixPosition(nodes.leftThigh.matrixWorld);
    const calfLength = Number(nodes.leftCalf.userData?.hobunjiCalfLength) > 0 ? Number(nodes.leftCalf.userData.hobunjiCalfLength) : Math.abs(nodes.leftCalf.position.y);
    down.set(0, -calfLength, 0).applyMatrix4(nodes.leftCalf.matrixWorld);
    ankle.copy(down);
    model.worldToLocal(hip);
    model.worldToLocal(ankle);
    const hipP = core().portraitPointForLocal(mapping, hip.x, hip.y), ankleP = core().portraitPointForLocal(mapping, ankle.x, ankle.y);
    return { posterior: hipP, ankleY: ankleP.y, legLength: Math.hypot(ankleP.x - hipP.x, ankleP.y - hipP.y) };
  }

  // A missing or invalid waist spline is not an authored waist, even if other fit properties exist.
  const hasAuthoredWaist = record => !!core()?.validateFivePointSpline(record?.portraitBeltSpline)
    && Math.max(...record.portraitBeltSpline.map(p => p.x)) - Math.min(...record.portraitBeltSpline.map(p => p.x)) > 1e-6;

  // The species' posterior (hip pivot) height as a portrait-canvas y: the live thigh origin through the portrait plane.
  function posteriorPortraitY(THREE, model, plane, nodes) {
    const mapping = portraitMappingFor(THREE, model, plane);
    nodes.leftThigh.updateWorldMatrix?.(true, false);
    const hip = new THREE.Vector3().setFromMatrixPosition(nodes.leftThigh.matrixWorld);
    model.worldToLocal(hip);
    return core().portraitPointForLocal(mapping, hip.x, hip.y).y;
  }

  function findPortraitPlane(model) {
    let preferred = null, fallback = null;
    model?.traverse?.(node => {
      if (!node?.isMesh || node.userData?.hobunjiPantsGarment || node.userData?.hobunjiPantsPreview || node.userData?.hobunjiAppliedPantsPreview) return;
      if (!fallback && node.geometry) fallback = node;
      const face = String(node.userData?.hobunjiPlaneFace || '').toLowerCase();
      const name = String(node.name || '').toLowerCase();
      if (!preferred && (face === 'front' || /front.*plane|plane.*front/.test(name) || node.isSkinnedMesh)) preferred = node;
    });
    return preferred || fallback;
  }

  function portraitDimensions(model, plane) {
    const parameters = plane?.geometry?.parameters || {};
    const width = Number(model?.userData?.portraitModelWidth) || Number(parameters.width) || 0.9;
    const height = Number(model?.userData?.portraitModelHeight) || Number(parameters.height) || width;
    return { width: Math.max(0.05, width), height: Math.max(0.05, height) };
  }

  function portraitsFlipped() {
    return global.PNGPlaneAvatar?.getPortraitsFlipped?.() === true; // The game mirrors every portrait texture by default; the garment geometry mirrors with it.
  }

  function findLegNodes(legHandle) {
    const group = legHandle?.group;
    if (!group?.getObjectByName) return null;
    const flipped = portraitsFlipped(); // Mirrored art puts the garment's image-left leg on the screen-right side, where the right_* nodes live.
    const nodes = {
      leftThigh: group.getObjectByName(flipped ? 'right_thigh' : 'left_thigh'),
      leftCalf: group.getObjectByName(flipped ? 'right_calf' : 'left_calf'),
      rightThigh: group.getObjectByName(flipped ? 'left_thigh' : 'right_thigh'),
      rightCalf: group.getObjectByName(flipped ? 'left_calf' : 'right_calf'),
    };
    return Object.values(nodes).every(Boolean) ? nodes : null;
  }

  // Where the portrait canvas sits in avatar-local space (Core.portraitMapping of its corners), through the real plane.
  function portraitMappingFor(THREE, model, plane) {
    const dimensions = portraitDimensions(model, plane);
    const flipped = portraitsFlipped();
    model.updateMatrixWorld?.(true);
    plane.updateMatrixWorld?.(true);
    const corner = (px, py) => {
      const point = new THREE.Vector3((flipped ? 0.5 - px : px - 0.5) * dimensions.width, (0.5 - py) * dimensions.height, 0.012);
      plane.localToWorld(point);
      model.worldToLocal(point);
      return { x: point.x, y: point.y };
    };
    return core().portraitMapping(corner(0, 0), corner(1, 0), corner(0, 1));
  }

  // Preserve every authored vertex, UV and triangle. Only the occupied index
  // prefix is submitted; the unused suffix retains topology for CPU normals.
  function compactGarmentAlphaIndices(segments, fullIndex, width, height, rgba) {
    const cells = segments * segments; // Original left-half then right-half traversal.
    if (!rgba || width <= 0 || height <= 0 || rgba.length !== width * height * 4)
      return { indices: fullIndex, count: fullIndex.length };
    const keep = new Uint8Array(cells); // Conservative occupancy of each bilinear-filtered UV cell.
    let cell = 0, kept = 0;
    for (const [from, to] of [[0, segments >> 1], [segments >> 1, segments]]) {
      for (let row = 0; row < segments; row++) {
        const y0 = Math.max(0, Math.floor(row * height / segments) - 1);
        const y1 = Math.min(height - 1, Math.ceil((row + 1) * height / segments) + 1);
        for (let col = from; col < to; col++, cell++) {
          const x0 = Math.max(0, Math.floor(col * width / segments) - 1);
          const x1 = Math.min(width - 1, Math.ceil((col + 1) * width / segments) + 1);
          let occupied = false;
          for (let y = y0; y <= y1 && !occupied; y++) {
            for (let x = x0; x <= x1; x++) {
              if (rgba[(y * width + x) * 4 + 3] !== 0) { occupied = true; break; }
            }
          }
          if (occupied) { keep[cell] = 1; kept++; }
        }
      }
    }
    // Empty/placeholder canvas: fail open and avoid zero-index GPU draws.
    if (!kept || kept === cells) return { indices: fullIndex, count: fullIndex.length };
    const indices = new fullIndex.constructor(fullIndex.length); // Same index type and vertex IDs.
    let visible = 0, hidden = kept * 6;
    for (let i = 0; i < cells; i++) {
      const start = i * 6, dest = keep[i] ? visible : hidden;
      for (let j = 0; j < 6; j++) indices[dest + j] = fullIndex[start + j];
      if (keep[i]) visible += 6; else hidden += 6;
    }
    return { indices, count: kept * 6 };
  }

  function updateGarmentAlphaDrawRange(THREE, handle, canvas, texture) {
    const geometry = handle.geometry, index = geometry.getIndex();
    if (!index || index.count !== handle.segments * handle.segments * 6) return;
    // Canonical PNGs use linear filtering, clamped UVs and no mipmaps.
    // Unreadable or other samplers retain the full grid instead.
    let rgba = null;
    const width = canvas?.width || 0, height = canvas?.height || 0;
    if (texture?.generateMipmaps === false && texture.minFilter === THREE.LinearFilter
        && texture.magFilter === THREE.LinearFilter && texture.wrapS === THREE.ClampToEdgeWrapping
        && texture.wrapT === THREE.ClampToEdgeWrapping && texture.flipY !== false) {
      try { rgba = canvas.getContext('2d')?.getImageData(0, 0, width, height).data || null; }
      catch (_) { /* Tainted or unsupported canvas: full coverage. */ }
    }
    const full = handle.fullGarmentIndex ||= index.array.slice(); // Restore original order for later appearances.
    const next = compactGarmentAlphaIndices(handle.segments, full, width, height, rgba);
    // Reuse the GPU index buffer; no geometry or attribute churn in the foot draw.
    if (index.array.some((value, i) => value !== next.indices[i])) {
      index.array.set(next.indices);
      index.needsUpdate = true;
    }
    geometry.setDrawRange(0, next.count);
    handle.alphaDrawTriangles = next.count / 3; // Existing mobile debug owner reports submitted grid size.
  }

  // Static part of the garment for one avatar: rest vertices, weights, 2D bones in avatar-local space.
  function buildGarmentData(THREE, Core, model, plane, garment, character, SEGMENTS = DEFAULT_SEGMENTS, torsoFit = null) {
    const transform = Core.solveAffine(garment.pantsBeltSpline, character.portraitBeltSpline); // The art's beltline laid onto the portrait's.
    if (!transform) return null;
    const dimensions = portraitDimensions(model, plane);
    const waistPrepared = torsoFit ? (() => { // One small author-data preparation per garment, never per vertex or frame.
      const kneeYs = [garment?.legBones?.left?.knee?.y, garment?.legBones?.right?.knee?.y].filter(Number.isFinite); // Existing rig knees determine the taper endpoint.
      const openingYs = [...(garment?.legOpenings?.left || []), ...(garment?.legOpenings?.right || [])].map(p => p.y).filter(Number.isFinite); // The uppermost cuff node may be above knee Y.
      return { beltPoints: [...garment.pantsBeltSpline].sort((a, b) => a.x - b.x), kneeY: kneeYs.length ? kneeYs.reduce((sum, y) => sum + y, 0) / kneeYs.length : 0.5, openingMinY: openingYs.length ? Math.min(...openingYs) : Infinity, sampleMargin: 1 / SEGMENTS + 0.005 }; // Reserve one mesh row for bilinear sampling around the first cuff node.
    })() : null;
    const weightGrid = garment.weightMap?.encoding === 'rle8' ? Core.decodeWeightGridRle(garment.weightMap) : garment.weightMap;
    const controls = Core.buildLegOpeningFitControls(garment, Number(character.legThickness) || 1);
    const flipped = portraitsFlipped();
    const vertexCount = (SEGMENTS + 1) * (SEGMENTS + 1);
    const positions = new Float32Array(vertexCount * 3);
    const basePositions = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const weights = new Float32Array(vertexCount * 5);
    const indices = [];
    model.updateMatrixWorld?.(true);
    plane.updateMatrixWorld?.(true);
    const point = new THREE.Vector3();
    const placed = new THREE.Vector3();
    const placeOnPlane = (u, v) => { // PNG point -> leg-thickness fit -> belt affine -> portrait plane -> avatar-local.
      const displacement = Core.inverseDistanceDisplacement({ x: u, y: v }, controls.source, controls.target, 2);
      const fitted = { x: Core.clamp(u + displacement.x), y: Core.clamp(v + displacement.y) };
      const portrait = taperTorsoBeltPoint(Core.applyAffine(transform, fitted), { x: u, y: v }, garment, torsoFit, waistPrepared); // Adjust belt width but not knees/ankles.
      point.set((flipped ? 0.5 - portrait.x : portrait.x - 0.5) * dimensions.width, (0.5 - portrait.y) * dimensions.height, PANTS_REST_PLANE_Z);
      placed.copy(point);
      plane.localToWorld(placed);
      model.worldToLocal(placed);
      return placed;
    };
    let vertex = 0;
    for (let row = 0; row <= SEGMENTS; row++) {
      const v = row / SEGMENTS;
      for (let col = 0; col <= SEGMENTS; col++, vertex++) {
        const u = col / SEGMENTS;
        placeOnPlane(u, v);
        basePositions[vertex * 3] = positions[vertex * 3] = placed.x;
        basePositions[vertex * 3 + 1] = positions[vertex * 3 + 1] = placed.y;
        basePositions[vertex * 3 + 2] = positions[vertex * 3 + 2] = placed.z;
        uvs[vertex * 2] = u;
        uvs[vertex * 2 + 1] = 1 - v;
        const sampled = Core.sampleWeights(weightGrid, u, v);
        let sum = 0;
        Core.WEIGHT_CHANNELS.forEach((channel, channelIndex) => {
          const value = Math.max(0, Number(sampled[channel]) || 0);
          weights[vertex * 5 + channelIndex] = value;
          sum += value;
        });
        if (!(sum > 0)) { weights[vertex * 5] = 1; sum = 1; }
        if (Math.abs(sum - 1) > 0.0001) for (let channelIndex = 0; channelIndex < 5; channelIndex++) weights[vertex * 5 + channelIndex] /= sum;
      }
    }
    // Draw order is index order within the mesh: the left half first, then the right half, so wherever the legs cross or run
    // parallel the right leg is drawn over the left.
    for (const [from, to] of [[0, SEGMENTS >> 1], [SEGMENTS >> 1, SEGMENTS]]) {
      for (let row = 0; row < SEGMENTS; row++) {
        for (let col = from; col < to; col++) {
          const a = row * (SEGMENTS + 1) + col, b = a + 1, c = a + SEGMENTS + 1, d = c + 1;
          indices.push(a, c, b, b, c, d);
        }
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.getAttribute('position').setUsage?.(THREE.DynamicDrawUsage);
    geometry.computeBoundingSphere();
    Core.sharpenWeights(weights, Math.min(8, Math.max(1, Number(character.skinSharpness) || 1.5))); // Strong initial 2D->3D alignment (see Core.sharpenWeights).
    // Everything at or above the beltline spline belongs to the belt (rigid, flat in the portrait plane, however the weights
    // were painted): the beltline never tilts or leaves the portrait's depth, even where no belt weight touches it.
    const beltPoints = [...garment.pantsBeltSpline].sort((p, q) => p.x - q.x);
    const beltYAt = u => {
      if (u <= beltPoints[0].x) return beltPoints[0].y;
      for (let i = 1; i < beltPoints.length; i++) {
        if (u <= beltPoints[i].x) { const t = (u - beltPoints[i - 1].x) / Math.max(1e-9, beltPoints[i].x - beltPoints[i - 1].x); return beltPoints[i - 1].y + (beltPoints[i].y - beltPoints[i - 1].y) * t; }
      }
      return beltPoints[beltPoints.length - 1].y;
    };
    for (let row = 0, v = 0; row <= SEGMENTS; row++) {
      for (let col = 0; col <= SEGMENTS; col++, v++) {
        if (row / SEGMENTS <= beltYAt(col / SEGMENTS) + 1e-6) { weights[v * 5] = 1; for (let c = 1; c < 5; c++) weights[v * 5 + c] = 0; }
      }
    }
    const legBones = Core.normalizeLegBones(garment.legBones);
    const bones2D = {};
    for (const side of ['left', 'right']) {
      bones2D[side] = {};
      for (const joint of ['hip', 'knee', 'ankle']) {
        const p = placeOnPlane(legBones[side][joint].x, legBones[side][joint].y);
        bones2D[side][joint] = { x: p.x, y: p.y, z: p.z };
      }
    }
    const beltCenter = { x: 0, y: 0 };
    for (const beltPoint of garment.pantsBeltSpline) {
      const p = placeOnPlane(beltPoint.x, beltPoint.y);
      beltCenter.x += p.x / garment.pantsBeltSpline.length;
      beltCenter.y += p.y / garment.pantsBeltSpline.length;
    }
    const beltSorted = [...garment.pantsBeltSpline].sort((p, q) => p.x - q.x);
    const beltEnds = { left: placeOnPlane(beltSorted[0].x, beltSorted[0].y).clone(), right: placeOnPlane(beltSorted[beltSorted.length - 1].x, beltSorted[beltSorted.length - 1].y).clone() };
    const origin = placeOnPlane(0, 0).clone();
    const across = placeOnPlane(1, 0).clone().sub(origin);
    const down = placeOnPlane(0, 1).clone().sub(origin);
    const normal = across.cross(down).normalize();
    const maskMapping = portraitMappingFor(THREE, model, plane); // portrait px/py (0..1) = inv * (local - origin)
    // Ankle rings: each leg opening (ankle spline) is a ring around its 3D bone like a ring around a tent pole. The ring's centre
    // vertex is kept ON the bone axis (see handle.update); this prepares which vertex that is and how strongly each other vertex
    // follows the correction (the leg's own half of the garment, easing in from the hip down to the knee, full from the knee down).
    const sampleAt = point => {
      const gx = Math.max(0, Math.min(1, point.x)) * SEGMENTS, gy = Math.max(0, Math.min(1, point.y)) * SEGMENTS;
      const x0 = Math.min(SEGMENTS - 1, Math.floor(gx)), y0 = Math.min(SEGMENTS - 1, Math.floor(gy));
      return { i: y0 * (SEGMENTS + 1) + x0, fx: gx - x0, fy: gy - y0 };
    };
    const rings = {};
    const smooth01 = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
    for (const side of ['left', 'right']) {
      const opening = garment.legOpenings?.[side];
      if (!Array.isArray(opening) || opening.length < 2) continue;
      const influence = new Float32Array(vertexCount);
      const hipV = legBones[side].hip.y, kneeV = legBones[side].knee.y;
      for (let row = 0, i = 0; row <= SEGMENTS; row++) {
        const t = smooth01(hipV, kneeV, row / SEGMENTS);
        for (let col = 0; col <= SEGMENTS; col++, i++) {
          const half = side === 'left' ? 1 - smooth01(0.42, 0.58, col / SEGMENTS) : smooth01(0.42, 0.58, col / SEGMENTS);
          influence[i] = t * half;
        }
      }
      // The ankle spline is a rigid hoop: every vertex on or near it belongs entirely to its leg's calf, so the five spline points
      // (and the art around them) all take the identical transform and keep their relationship to each other exactly.
      const polyline = opening.map(p => ({ x: p.x, y: p.y }));
      const calfChannel = side === 'left' ? 2 : 4;
      const hoop = new Float32Array(vertexCount);
      for (let row = 0, i = 0; row <= SEGMENTS; row++) {
        for (let col = 0; col <= SEGMENTS; col++, i++) {
          const u = col / SEGMENTS, v = row / SEGMENTS;
          let best = Infinity;
          for (let k = 0; k + 1 < polyline.length; k++) {
            const a = polyline[k], b = polyline[k + 1], abx = b.x - a.x, aby = b.y - a.y, len2 = abx * abx + aby * aby;
            const t = len2 > 1e-12 ? Math.max(0, Math.min(1, ((u - a.x) * abx + (v - a.y) * aby) / len2)) : 0;
            best = Math.min(best, Math.hypot(u - (a.x + abx * t), v - (a.y + aby * t)));
          }
          const mask = 1 - smooth01(HOOP_CORE, HOOP_FADE, best);
          if (mask <= 0) continue;
          hoop[i] = mask;
          for (let c = 0; c < 5; c++) weights[i * 5 + c] = weights[i * 5 + c] * (1 - mask) + (c === calfChannel ? mask : 0);
          influence[i] = Math.max(influence[i], mask);
        }
      }
      // The ring is looped around the pole where the 2D calf bone crosses the spline (not at a spline vertex).
      const crossing = Core.boneSplineCrossing(legBones[side].knee, legBones[side].ankle, polyline);
      rings[side] = { crossing, anchor: sampleAt(crossing), influence };
    }
    // Debug splines: the belt spline and the two ankle (leg opening) splines, as bilinear samples of the skinned grid so they
    // show exactly where those authored curves currently sit on the deformed garment.
    const splines = {
      belt: { color: 0x9cff00, samples: (garment.pantsBeltSpline || []).map(sampleAt) },
      leftAnkle: { color: 0xffad12, samples: (garment.legOpenings?.left || []).map(sampleAt) },
      rightAnkle: { color: 0xffad12, samples: (garment.legOpenings?.right || []).map(sampleAt) },
    };
    for (const side of ['left', 'right']) if (rings[side]) splines[`${side}Pole`] = { color: 0xffffff, samples: [rings[side].anchor, rings[side].anchor] }; // The point each ring is looped around the 3D bone at.
    return { geometry, basePositions, weights, bones2D, beltCenter, beltEnds, maskMapping, rings, splines, beltFit: transform, planeNormal: { x: normal.x, y: normal.y, z: normal.z } };
  }

  // How far in front of the portrait plane the procedural feet reach (avatar-local +z). The garment is lifted past that so
  // it draws over the foot models (x-ray through the feet) instead of being hidden behind them.
  function footFrontLift(THREE, model, feet) {
    model.updateMatrixWorld?.(true);
    const corner = new THREE.Vector3();
    let front = -Infinity;
    for (const foot of feet) {
      foot.updateWorldMatrix?.(true, true);
      const box = new THREE.Box3().setFromObject(foot);
      if (box.isEmpty()) continue;
      for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
        corner.set(x, y, z);
        model.worldToLocal(corner);
        front = Math.max(front, corner.z);
      }
    }
    return Number.isFinite(front) ? Math.max(0, Math.min(0.3, front - PANTS_REST_PLANE_Z + 0.01)) : 0;
  }

  // A cached homogeneous neck sample stores two weighted rest points (neck and head-scale child).
  // Apply the rotation-only matrix difference, leaving leg animation and the authored spine shift intact.
  function weightedNeckDelta(samples, offset, matrices, axis) {
    let delta = 0; // One model-space coordinate of the garment displacement.
    for (let bone = 0; bone < 2; bone++) {
      const s = offset + bone * 4, m = bone * 16 + axis;
      delta += samples[s] * matrices[m] + samples[s+1] * matrices[m+4]
        + samples[s+2] * matrices[m+8] + samples[s+3] * matrices[m+12];
    }
    return delta;
  }

  // ── GPU skinning ──────────────────────────────────────────────────────────────────────────────────────────────────────
  // The garment's per-frame deformation (linear-blend skin over the five weight channels, the two ankle-ring corrections and
  // the spine shift) runs in the vertex shader: the CPU only computes the four bone transforms and two ring shifts. The
  // position buffer holds the rest grid and is uploaded once per realignment instead of every frame the legs move. The
  // CPU path (Core.skinWeightedPositions) stays for debug splines, the rig author's preview (reads skinned positions), lit
  // garments (need fresh normals) and any material swapped in by another system (ghostify, mine-lit), whose shaders do not
  // carry the skinning code.
  const GPU_SKIN_VERTEX_DECLARATIONS = [
    'attribute vec3 pantsSpineShift;',
    'attribute vec4 pantsSkinW0;', // Weight channels belt, leftThigh, leftCalf, rightThigh (Core.WEIGHT_CHANNELS order).
    'attribute float pantsSkinW1;', // rightCalf.
    'attribute vec2 pantsRingInfluence;', // Left/right ankle-ring follow strength.
    'attribute vec2 pantsFootW;', // Inflated hems: left/right follow of the foot's own turn at the ankle (0 when inflation is off).
    'uniform mat3 uPantsFootM[2];',
    'uniform vec3 uPantsFootP[2];',
    'uniform float uPantsGpuSkin;',
    'uniform mat3 uPantsBoneM[4];',
    'uniform vec3 uPantsBoneT[4];',
    'uniform vec3 uPantsRingShift[2];',
  ].join('\n');
  const GPU_SKIN_VERTEX_BODY = [
    'if (uPantsGpuSkin > 0.5) {',
    '  transformed = mix(transformed, uPantsFootM[0] * (transformed - uPantsFootP[0]) + uPantsFootP[0], pantsFootW.x);', // Rest space, before the calf skin.
    '  transformed = mix(transformed, uPantsFootM[1] * (transformed - uPantsFootP[1]) + uPantsFootP[1], pantsFootW.y);',
    '  vec3 pantsSkinned = pantsSkinW0.x * transformed',
    '    + pantsSkinW0.y * (uPantsBoneM[0] * transformed + uPantsBoneT[0])',
    '    + pantsSkinW0.z * (uPantsBoneM[1] * transformed + uPantsBoneT[1])',
    '    + pantsSkinW0.w * (uPantsBoneM[2] * transformed + uPantsBoneT[2])',
    '    + pantsSkinW1 * (uPantsBoneM[3] * transformed + uPantsBoneT[3]);',
    '  pantsSkinned += uPantsRingShift[0] * pantsRingInfluence.x + uPantsRingShift[1] * pantsRingInfluence.y;',
    '  vPantsLocal = pantsSkinned.xy;', // The mask lives in portrait space: skinned, before the spine carries it.
    '  transformed = pantsSkinned + pantsSpineShift;',
    '} else {',
    '  vPantsLocal = position.xy - pantsSpineShift.xy;', // CPU path: the buffer already includes the spine shift.
    '}',
  ].join('\n');
  let gpuSkinGlobal = true; // A/B switch for diagnostics (PantsGarmentRenderer.setGpuSkinning).

  // WebGPURenderer: the same GPU skin and overlay mask in TSL (js/node-material-ports.js).
  // Pants materials share one compiled graph, so every uniform is read from the
  // drawn material's own maskUniforms each draw.
  const pantsUniformsByMaterial = new WeakMap();
  function installPantsNodePort(material, maskUniforms) {
    const ports = global.HobunjiNodePorts;
    if (!ports?.enabled()) return;
    pantsUniformsByMaterial.set(material, maskUniforms);
    const THREE = global.THREE, U = ({ material: drawn }) => ports.lookup(pantsUniformsByMaterial, drawn);
    const slot = (name, initial) => ports.fromDrawn(initial, frame => U(frame)?.[name]?.value);
    const arraySlot = (name, index, initial) => ports.fromDrawn(initial, frame => U(frame)?.[name]?.value?.[index]);
    let local = null; // vPantsLocal, shared by the position and opacity steps of one build.
    ports.extend(material, 'setupPosition', 'pants-gpu-skin', function pantsSkinNode(builder, base) {
      const { attribute, positionGeometry: restGeometry, vec2, varying, select } = THREE.TSL;
      const inflatedRest = this.positionNode || restGeometry; // js/portrait-inflation.js pre-sets this: rest position plus its depth, ahead of the skin (as in GLSL).
      const footW = attribute('pantsFootW', 'vec2'), footTurn = (pos, i, w) => { // Inflated hems follow the foot's turn at the ankle (rest space).
        const pivot = arraySlot('uPantsFootP', i, new THREE.Vector3());
        return pos.add(arraySlot('uPantsFootM', i, new THREE.Matrix3()).mul(pos.sub(pivot)).add(pivot).sub(pos).mul(w));
      };
      const positionGeometry = footTurn(footTurn(inflatedRest, 0, footW.x), 1, footW.y).toVar();
      const w0 = attribute('pantsSkinW0', 'vec4'), w1 = attribute('pantsSkinW1', 'float');
      const ring = attribute('pantsRingInfluence', 'vec2'), spine = attribute('pantsSpineShift', 'vec3');
      const bone = i => arraySlot('uPantsBoneM', i, new THREE.Matrix3()).mul(positionGeometry).add(arraySlot('uPantsBoneT', i, new THREE.Vector3()));
      const skinned = positionGeometry.mul(w0.x).add(bone(0).mul(w0.y)).add(bone(1).mul(w0.z)).add(bone(2).mul(w0.w)).add(bone(3).mul(w1))
        .add(arraySlot('uPantsRingShift', 0, new THREE.Vector3()).mul(ring.x)).add(arraySlot('uPantsRingShift', 1, new THREE.Vector3()).mul(ring.y)).toVar();
      const gpu = slot('uPantsGpuSkin', 0).greaterThan(0.5);
      // The mask lives in portrait space: skinned, before the spine carries it (CPU path: the buffer includes the shift).
      local = varying(select(gpu, skinned.xy, inflatedRest.xy.sub(spine.xy)), 'vPantsLocal');
      this.positionNode = select(gpu, skinned.add(spine), inflatedRest);
      return base();
    });
    ports.extend(material, 'setupDiffuseColor', 'pants-mask', function pantsMaskNode(builder, base) {
      const { vec2, float, step, select, materialOpacity } = THREE.TSL;
      const mask = ports.textureFromDrawn(frame => U(frame)?.uPantsMask?.value);
      const origin = slot('uPantsMaskO', new THREE.Vector2()), inv = slot('uPantsMaskInv', new THREE.Vector4());
      const pd = (local || vec2(0)).sub(origin);
      const pc = vec2(inv.x.mul(pd.x).add(inv.y.mul(pd.y)), inv.z.mul(pd.x).add(inv.w.mul(pd.y)));
      const inside = step(0, pc.x).mul(step(pc.x, 1)).mul(step(0, pc.y)).mul(step(pc.y, 1));
      const covered = inside.mul(mask.sample(vec2(pc.x, pc.y.oneMinus())).a);
      const base0 = this.opacityNode ? float(this.opacityNode) : materialOpacity;
      this.opacityNode = select(slot('uPantsMaskOn', 0).greaterThan(0.5), base0.mul(covered.oneMinus()), base0); // Before the alpha test, as in GLSL.
      return base();
    });
  }

  function installGpuSkin(THREE, handle, enabled) {
    const count = handle.basePositions.length / 3, weights = handle.weights;
    const w0 = new Float32Array(count * 4), w1 = new Float32Array(count), ring = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      w0[i * 4] = weights[i * 5]; w0[i * 4 + 1] = weights[i * 5 + 1]; w0[i * 4 + 2] = weights[i * 5 + 2]; w0[i * 4 + 3] = weights[i * 5 + 3];
      w1[i] = weights[i * 5 + 4];
      ring[i * 2] = handle.rings?.left?.influence?.[i] || 0;
      ring[i * 2 + 1] = handle.rings?.right?.influence?.[i] || 0;
    }
    handle.geometry.setAttribute('pantsSkinW0', new THREE.BufferAttribute(w0, 4));
    handle.geometry.setAttribute('pantsSkinW1', new THREE.BufferAttribute(w1, 1));
    handle.geometry.setAttribute('pantsRingInfluence', new THREE.BufferAttribute(ring, 2));
    handle.footW = footFollowWeights(handle); // Once per garment; null (all zero) unless portrait inflation is on.
    handle.geometry.setAttribute('pantsFootW', new THREE.BufferAttribute(handle.footW || new Float32Array(count * 2), 2));
    Object.assign(handle.maskUniforms, {
      uPantsFootM: { value: [new THREE.Matrix3(), new THREE.Matrix3()] },
      uPantsFootP: { value: [new THREE.Vector3(), new THREE.Vector3()] },
      uPantsGpuSkin: { value: 0 },
      uPantsBoneM: { value: [0, 1, 2, 3].map(() => new THREE.Matrix3()) },
      uPantsBoneT: { value: [0, 1, 2, 3].map(() => new THREE.Vector3()) },
      uPantsRingShift: { value: [new THREE.Vector3(), new THREE.Vector3()] },
    });
    handle.gpuSkinOption = enabled !== false;
    handle.gpuSkinActive = false;
    handle.baseVersion = 0;
    handle.uploadedBaseVersion = -1;
    handle.gpuScratch = { point: new Float32Array(3), corner: new Float32Array(3), shift: { x: 0, y: 0, z: 0 } };
  }

  // Pants inflate only in the full mode: js/portrait-inflation.js's simple mode keeps them flat (with their normal foot masking).
  const pantsInflate = () => { const I = global.HobunjiPortraitInflation; return I?.inflates ? I.inflates('pants') : I?.isEnabled?.() === true; };
  // Inflated hems (js/portrait-inflation.js) are bound to the feet: each grid vertex near a leg opening follows that leg's foot
  // turn at the ankle by the same cuff mask the flat hem uses, fully at the opening and easing out up the shin. Built once.
  function footFollowWeights(handle) {
    if (!pantsInflate() || handle.garmentId === 'layered_skirt') return null;
    const SEGMENTS = handle.segments, out = new Float32Array((SEGMENTS + 1) * (SEGMENTS + 1) * 2);
    const smooth = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
    let any = false;
    LEG_SIDES.forEach((side, s) => {
      const line = handle.garment?.legOpenings?.[side];
      if (!Array.isArray(line) || line.length < 2) return;
      for (let row = 0, i = 0; row <= SEGMENTS; row++) for (let col = 0; col <= SEGMENTS; col++, i++) {
        const u = col / SEGMENTS, v = row / SEGMENTS;
        let d = Infinity;
        for (let k = 0; k + 1 < line.length; k++) {
          const a = line[k], b = line[k + 1], abx = b.x - a.x, aby = b.y - a.y, len2 = abx * abx + aby * aby;
          const t = len2 > 1e-12 ? Math.max(0, Math.min(1, ((u - a.x) * abx + (v - a.y) * aby) / len2)) : 0;
          d = Math.min(d, Math.hypot(u - (a.x + abx * t), v - (a.y + aby * t)));
        }
        const w = (1 - smooth(CUFF_CORE, CUFF_FADE, d)) * (handle.rings?.[side]?.influence?.[i] ?? 1); // Only this leg's half.
        if (w > 0) { out[i * 2 + s] = w; any = true; }
      }
    });
    return any ? out : null;
  }

  // This frame's foot turn per side, in garment rest space about the rest ankle: D = Rcalf^-1 * Rfoot, where Rcalf is the
  // garment calf channel's rotation and Rfoot the live foot's orientation (avatar-local) relative to its leg root (the
  // levelled, unrolled stance a standing foot has). After the calf skin the hem then carries exactly the foot's orientation.
  const FOOT_IDENTITY = Object.freeze([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  function updateFootTurns(handle, transforms) {
    const turns = handle.footTurns ||= [{ m: FOOT_IDENTITY.slice(), p: { x: 0, y: 0, z: 0 }, on: false }, { m: FOOT_IDENTITY.slice(), p: { x: 0, y: 0, z: 0 }, on: false }];
    const THREE = global.THREE, scratch = handle.footScratch ||= THREE && { model: new THREE.Quaternion(), foot: new THREE.Quaternion(), root: new THREE.Quaternion(), m4: new THREE.Matrix4() };
    LEG_SIDES.forEach((side, s) => {
      const turn = turns[s], calf = side === 'left' ? handle.nodes?.leftCalf : handle.nodes?.rightCalf, t = transforms[s === 0 ? 2 : 4];
      const foot = calf?.children?.find?.(child => /_foot$/.test(child.name)), root = calf?.parent?.parent?.parent;
      turn.on = false;
      if (!handle.footW || !scratch || !foot || !root || !t?.m) return;
      handle.model.getWorldQuaternion(scratch.model).invert();
      foot.getWorldQuaternion(scratch.foot).premultiply(scratch.model);
      root.getWorldQuaternion(scratch.root).premultiply(scratch.model);
      scratch.foot.multiply(scratch.root.invert()); // Foot orientation relative to its standing (leg-root) orientation, avatar-local.
      const e = scratch.m4.makeRotationFromQuaternion(scratch.foot).elements; // Column-major.
      const f = [e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]], c = t.m; // Row-major.
      const det = c[0] * (c[4] * c[8] - c[5] * c[7]) - c[1] * (c[3] * c[8] - c[5] * c[6]) + c[2] * (c[3] * c[7] - c[4] * c[6]);
      if (!(Math.abs(det) > 1e-9)) return;
      const inv = [(c[4] * c[8] - c[5] * c[7]) / det, (c[2] * c[7] - c[1] * c[8]) / det, (c[1] * c[5] - c[2] * c[4]) / det,
        (c[5] * c[6] - c[3] * c[8]) / det, (c[0] * c[8] - c[2] * c[6]) / det, (c[2] * c[3] - c[0] * c[5]) / det,
        (c[3] * c[7] - c[4] * c[6]) / det, (c[1] * c[6] - c[0] * c[7]) / det, (c[0] * c[4] - c[1] * c[3]) / det];
      for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) turn.m[r * 3 + k] = inv[r * 3] * f[k] + inv[r * 3 + 1] * f[3 + k] + inv[r * 3 + 2] * f[6 + k];
      const rest = handle.rest?.[side], flat = handle.bones2D?.[side];
      if (!rest || !flat) return;
      turn.p.x = rest.ankle.x + flat.knee.x - rest.knee.x; turn.p.y = rest.ankle.y + flat.knee.y - rest.knee.y; turn.p.z = rest.ankle.z + flat.knee.z - rest.knee.z; // The calf channel's own pivot mapping.
      turn.on = true;
    });
    return turns;
  }
  // The foot turn applied to one rest vertex (CPU paths), into out[0..2].
  function footTurnVertex(handle, vertex, x, y, z, out) {
    out[0] = x; out[1] = y; out[2] = z;
    const w = handle.footW, turns = handle.footTurns;
    if (!w || !turns) return out;
    for (let s = 0; s < 2; s++) {
      const k = w[vertex * 2 + s], turn = turns[s];
      if (!(k > 0) || !turn.on) continue;
      const m = turn.m, p = turn.p, dx = out[0] - p.x, dy = out[1] - p.y, dz = out[2] - p.z;
      out[0] += (m[0] * dx + m[1] * dy + m[2] * dz + p.x - out[0]) * k;
      out[1] += (m[3] * dx + m[4] * dy + m[5] * dz + p.y - out[1]) * k;
      out[2] += (m[6] * dx + m[7] * dy + m[8] * dz + p.z - out[2]) * k;
    }
    return out;
  }

  function gpuSkinUsable(handle) {
    const mesh = handle.mesh;
    return gpuSkinGlobal && handle.gpuSkinOption && !handle.showSplines && !!mesh && mesh.material === handle.material && mesh.userData?.hobunjiPantsLitNormals !== true;
  }

  function writeBoneUniform(matrix, translation, transform) {
    if (transform && transform.m) {
      const m = transform.m;
      matrix.set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]); // Row-major, like Core.skinWeightedPositions.
      translation.set(transform.tx, transform.ty, transform.tz);
    } else if (transform) { // Planar affine: depth carried through.
      matrix.set(transform.a, transform.c, 0, transform.b, transform.d, 0, 0, 0, 1);
      translation.set(transform.tx, transform.ty, 0);
    } else {
      matrix.identity();
      translation.set(0, 0, 0);
    }
  }

  // One vertex of the CPU skin (identical maths to Core.skinWeightedPositions) plus the ring shifts applied so far.
  // The ring anchors are measured WITHOUT the inflated hem's foot turn (pass footTurn true to include it): the ring keeps the
  // calf's cuff on the bone axis, and the foot then turns the hem about the ankle on top of that.
  function skinVertexInto(handle, transforms, vertex, out, ringShifts, ringSidesDone, footTurn = false) {
    const base = handle.basePositions, weights = handle.weights;
    const turned = footTurn ? footTurnVertex(handle, vertex, base[vertex * 3], base[vertex * 3 + 1], base[vertex * 3 + 2], handle.footTurnScratch ||= new Float32Array(3)) : null;
    const x = turned ? turned[0] : base[vertex * 3], y = turned ? turned[1] : base[vertex * 3 + 1], z = turned ? turned[2] : base[vertex * 3 + 2];
    let ox = 0, oy = 0, oz = 0;
    for (let channel = 0; channel < 5; channel++) {
      const weight = weights[vertex * 5 + channel];
      if (!(weight > 0)) continue;
      const t = transforms[channel];
      if (t && t.m) { const m = t.m; ox += weight * (m[0] * x + m[1] * y + m[2] * z + t.tx); oy += weight * (m[3] * x + m[4] * y + m[5] * z + t.ty); oz += weight * (m[6] * x + m[7] * y + m[8] * z + t.tz); }
      else if (t) { ox += weight * (t.a * x + t.c * y + t.tx); oy += weight * (t.b * x + t.d * y + t.ty); oz += weight * z; }
      else { ox += weight * x; oy += weight * y; oz += weight * z; }
    }
    for (let s = 0; s < ringSidesDone; s++) {
      const k = handle.rings?.[LEG_SIDES[s]]?.influence?.[vertex] || 0;
      if (!k) continue;
      const shift = ringShifts[s];
      ox += shift.x * k; oy += shift.y * k; oz += shift.z * k;
    }
    out[0] = ox; out[1] = oy; out[2] = oz;
  }

  function writeGpuSkinUniforms(handle, transforms, aim) {
    const Core = core(), u = handle.maskUniforms;
    for (let channel = 1; channel < 5; channel++) writeBoneUniform(u.uPantsBoneM.value[channel - 1], u.uPantsBoneT.value[channel - 1], transforms[channel]);
    if (u.uPantsFootM && handle.footTurns) for (let s = 0; s < 2; s++) { // Identity unless an inflated hem follows this foot.
      const turn = handle.footTurns[s], m = turn.on ? turn.m : FOOT_IDENTITY;
      u.uPantsFootM.value[s].set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]);
      if (turn.on) u.uPantsFootP.value[s].set(turn.p.x, turn.p.y, turn.p.z); else u.uPantsFootP.value[s].set(0, 0, 0);
    }
    // The ankle rings are corrected in order (left, then right on top of it), exactly as the CPU path does: each needs the skinned
    // garment at its anchor, which is four vertices, so only those are skinned here.
    const stride = handle.segments + 1, scratch = handle.gpuScratch, p = scratch.point, c = scratch.corner, ringShifts = u.uPantsRingShift.value;
    for (let s = 0; s < 2; s++) {
      const side = LEG_SIDES[s], ring = handle.rings?.[side], shift = ringShifts[s];
      shift.set(0, 0, 0);
      if (!ring) continue;
      const sm = ring.anchor;
      p[0] = p[1] = p[2] = 0;
      for (let k = 0; k < 4; k++) { // Bilinear corners a, b (row below: c, d), as the CPU path samples them.
        const right = k & 1, below = k >> 1, weight = (right ? sm.fx : 1 - sm.fx) * (below ? sm.fy : 1 - sm.fy);
        skinVertexInto(handle, transforms, sm.i + right + below * stride, c, ringShifts, s);
        p[0] += c[0] * weight; p[1] += c[1] * weight; p[2] += c[2] * weight;
      }
      if (Core.offsetOntoAxis(p[0], p[1], p[2], aim[side].knee, aim[side].ankle, scratch.shift)) shift.set(scratch.shift.x, scratch.shift.y, scratch.shift.z);
    }
  }

  function makeScratch(THREE) {
    const joint = () => ({ x: 0, y: 0, z: 0 });
    const leg = () => ({ hip: joint(), knee: joint(), ankle: joint() });
    return { inverseModel: new THREE.Matrix4(), point: new THREE.Vector3(), bones3D: { left: leg(), right: leg() }, aim: { left: leg(), right: leg() }, ringShift: { x: 0, y: 0, z: 0 }, m4: new THREE.Matrix4(), frames: { left: { thigh: new Array(9).fill(0), calf: new Array(9).fill(0) }, right: { thigh: new Array(9).fill(0), calf: new Array(9).fill(0) } }, transforms: [null, null, null, null, null] };
  }

  // Validate joint positions in garment-local units, not in world coordinates. The
  // hostile portrait and its legs are siblings, so an incoherent transform can otherwise
  // turn a world translation into a thigh/calf translation (and a map-length triangle).
  function localJointsUsable(bones, limit) {
    if (!bones) return false;
    for (const side of LEG_SIDES) for (const joint of LEG_JOINTS) {
      const p = bones[side]?.[joint];
      if (!p || !(Math.abs(p.x) <= limit && Math.abs(p.y) <= limit && Math.abs(p.z) <= limit)) return false;
    }
    return true;
  }

  // Live 3D leg bones in avatar-local space. Hip = thigh origin, knee = calf origin, ankle = calf origin + calf-down * calfLength.
  function readLiveBones(handle) {
    const { model, nodes, scratch } = handle;
    model.updateWorldMatrix?.(true, false);
    const inverseModel = scratch.inverseModel.copy(model.matrixWorld).invert();
    if (!Number.isFinite(inverseModel.elements[15]) || inverseModel.elements[15] === 0) return null; // Three returns a zero inverse for a singular owner.
    for (const side of LEG_SIDES) {
      const left = side === 'left', thigh = left ? nodes.leftThigh : nodes.rightThigh, calf = left ? nodes.leftCalf : nodes.rightCalf; // The calf update already updates its thigh ancestor.
      calf.updateWorldMatrix?.(true, false);
      const bones = scratch.bones3D[side], frames = scratch.frames[side];
      // Reuse each relative matrix for both joint position and twist. Avoid the
      // original extra world/local point transformations and duplicate ancestor walk.
      for (const name of BONE_NAMES) {
        const isCalf = name === 'calf';
        const e = scratch.m4.multiplyMatrices(inverseModel, (isCalf ? calf : thigh).matrixWorld).elements, f = frames[name];
        const p = isCalf ? bones.knee : bones.hip;
        p.x = e[12]; p.y = e[13]; p.z = e[14];
        for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) f[row * 3 + col] = e[col * 4 + row];
        if (isCalf) {
          const length = Number(calf.userData?.hobunjiCalfLength) > 0 ? Number(calf.userData.hobunjiCalfLength) : Math.abs(calf.position.y);
          bones.ankle.x = p.x - e[4] * length; bones.ankle.y = p.y - e[5] * length; bones.ankle.z = p.z - e[6] * length;
        }
      }
    }
    return scratch.bones3D;
  }

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.crossOrigin = 'anonymous'; // Required so the canvas stays readable for the recolor and the WebGL upload.
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error(`Could not load pants texture ${url}`));
      image.src = url;
    });
  }

  function garmentImageUrl(garment) {
    const path = String(garment?.image || 'assets/cosmetics/clothes/legs/pants_basic.png');
    return /^(https?:|data:|\.\/|\/)/i.test(path) ? path : `./${path}`;
  }

  // The garment art for the current dye/weave: the same renderer every cloth garment uses, falling back to the raw PNG.
  async function renderGarmentCanvas(garmentId, garment, appearance) {
    const weaving = global.ClothingWeavingSystem;
    if (weaving?.renderClothingLayers) {
      try {
        const rendered = await weaving.renderClothingLayers(garmentId, {
          primaryHex: appearance.primaryHex || null,
          secondaryHex: appearance.secondaryHex || null,
          patternHex: appearance.patternHex || '#ffffff',
          weaving: appearance.weaving || null,
          view: 'front',
          speciesId: appearance.speciesId,
          gender: appearance.gender,
        });
        if (rendered?.canvas) return rendered.canvas;
      } catch (_) { /* falls through to the plain PNG */ }
    }
    const layers = appearance.imageUrl ? [{ url: appearance.imageUrl }] : (garment.imageLayers || [{ url: garmentImageUrl(garment) }]); // Plain-art fallback keeps both sprites and their alignment if weaving is unavailable.
    const images = await Promise.all(layers.map(layer => loadImage(layer.url))); // Loads once for this appearance, outside the animation tick.
    const canvas = document.createElement('canvas');
    canvas.width = garment.sourceSize?.width || images[0].naturalWidth || images[0].width || 1;
    canvas.height = garment.sourceSize?.height || images[0].naturalHeight || images[0].height || 1;
    const context = canvas.getContext('2d'); // Composites original art only when the normal dye/weave path failed.
    images.forEach((image, index) => {
      const layout = layers[index].layout; // Same authored placement used by the loom and inventory compositor.
      if (layout) context.drawImage(image, layout.x || 0, layout.y || 0, layout.drawWidth, layout.drawHeight);
      else context.drawImage(image, 0, 0);
    });
    return canvas;
  }

  // Shorten a pants texture into thigh-only underwear: below a hem perpendicular to each 2D thigh bone becomes transparent, and
  // the hem gets an ink band in the texture itself (authored-ink style, not a generated outline pass). Fully transparent grid
  // cells are then dropped by updateGarmentAlphaDrawRange, so the mesh shrinks with the art. Copies: the source may be a cached
  // weaving canvas. Runs only at appearance changes.
  function cutUnderwearCanvas(source, garment) {
    const bones = global.HobunjiPantsRig?.normalizeLegBones?.(garment?.legBones) || garment?.legBones;
    const w = source?.width || 0, h = source?.height || 0;
    if (!bones?.left?.hip || !bones?.right?.hip || !(w > 0 && h > 0)) return source;
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const context = canvas.getContext('2d');
    context.drawImage(source, 0, 0);
    const midX = (bones.left.hip.x + bones.right.hip.x) / 2 * w; // Each leg is cut only on its own half (the crotch gap sits above the hem).
    const ink = Math.max(1, UNDERWEAR_HEM_INK * w);
    const hems = [];
    for (const side of LEG_SIDES) {
      const hip = bones[side].hip, knee = bones[side].knee;
      const dx = (knee.x - hip.x) * w, dy = (knee.y - hip.y) * h, len = Math.hypot(dx, dy) || 1;
      const ux = dx / len, uy = dy / len; // Down the thigh.
      const px = hip.x * w + dx * UNDERWEAR_HEM_T, py = hip.y * h + dy * UNDERWEAR_HEM_T; // Hem crosses the bone here.
      const far = 2 * Math.hypot(w, h), nx = -uy, ny = ux; // Hem direction (perpendicular to the bone).
      const a = { x: px - nx * far, y: py - ny * far }, b = { x: px + nx * far, y: py + ny * far };
      hems.push({ side, a, b, ux, uy, far });
    }
    const clipHalf = side => { context.beginPath(); side === 'left' ? context.rect(0, 0, midX, h) : context.rect(midX, 0, w - midX, h); context.clip(); };
    context.save();
    context.globalCompositeOperation = 'destination-out'; // Erase everything past each hem, within that leg's half.
    for (const hem of hems) {
      context.save(); clipHalf(hem.side);
      context.beginPath();
      context.moveTo(hem.a.x, hem.a.y); context.lineTo(hem.b.x, hem.b.y);
      context.lineTo(hem.b.x + hem.ux * hem.far, hem.b.y + hem.uy * hem.far); context.lineTo(hem.a.x + hem.ux * hem.far, hem.a.y + hem.uy * hem.far);
      context.closePath(); context.fill();
      context.restore();
    }
    context.globalCompositeOperation = 'source-atop'; // Ink lands only on remaining cloth: half of a 2*ink band, i.e. one ink width at the hem.
    context.strokeStyle = '#000000';
    context.lineWidth = 2 * ink;
    context.lineCap = 'butt';
    for (const hem of hems) {
      context.save(); clipHalf(hem.side);
      context.beginPath(); context.moveTo(hem.a.x, hem.a.y); context.lineTo(hem.b.x, hem.b.y); context.stroke();
      context.restore();
    }
    context.restore();
    return canvas;
  }

  /**
   * Attach a pants garment to an avatar.
   * @param THREE            three.js namespace
   * @param opts.avatarGroup the avatar model (portrait plane lives under it); the garment mesh is parented to it
   * @param opts.legHandle   the ProceduralLegAnimation handle ({group, ...}) for this avatar
   * @param opts.speciesId, opts.gender
   * @param opts.appearance  {primaryHex, secondaryHex, patternHex, weaving}
   * @returns handle {update, setAppearance, dispose, mesh} or null when pants cannot be drawn for this avatar
   */
  function attach(THREE, { avatarGroup, legHandle, speciesId, gender, garmentId = DEFAULT_GARMENT_ID, appearance = {}, name = 'pants', overlayMask = null, garmentRecord = null, characterRecord = null, imageUrl = null, sourceCanvas = null, footObjects = null, debugSplines = false, spine = null, meshBudget = null, gpuSkin = true, transformCanvas = null } = {}) {
    if (!characterRecord && isPantlessSpecies(speciesId)) return null; // The author's live preview (explicit records) can still show them.
    const Core = core();
    const garment = garmentRecord || rigConfig().garments?.[garmentId]; // The editor passes its live, unsaved authoring records here.
    const config = rigConfig(), key = characterKey(speciesId, gender); // Resolve fit policy independently from the merged defaults.
    const authoredRecord = characterRecord || config.characters?.[key];
    const autoSeed = config.automaticCharacters?.[key];
    let character = characterRecord ? { ...(resolveCharacter(speciesId, gender) || {}), ...characterRecord } : resolveCharacter(speciesId, gender);
    const plane = findPortraitPlane(avatarGroup);
    const nodes = findLegNodes(legHandle);
    if (!THREE || !Core || !garment || !character || !plane || !nodes) return null;
    const fitCuffs = garmentId !== 'layered_skirt'; // A shared skirt has no independent ankle openings; keep its legacy hem deformation.
    const openingWidthRatioForFeet = () => { // Mirrors November 14's uniform body-X/Y average for procedural hands and feet.
      const factors = global.HobunjiCharacterRigScale?.bodyScaleFactorsFor?.(legHandle.group?.parent || avatarGroup);
      const x = Number(factors?.x), y = Number(factors?.y); // Body width/height scales from the existing character-rig owner.
      return x > 0 && y > 0 && Number.isFinite(x) && Number.isFinite(y) ? (x + y) / (2 * x) : 1;
    };
    const authoredWaist = hasAuthoredWaist(authoredRecord); // Explicit valid waistlines win; missing values automatically fit the torso.
    if (!authoredWaist) {
      const seedSpline = hasAuthoredWaist(autoSeed) ? autoSeed.portraitBeltSpline : Core.defaultBeltAtPosterior(posteriorPortraitY(THREE, avatarGroup, plane, nodes)); // Reuse historical anatomical starting proportions when available.
      character = { ...character, portraitBeltSpline: seedSpline };
    }
    const authoredXs = authoredWaist ? character.portraitBeltSpline.map(point => point.x) : null; // Normalized authored horizontal limits, reused on neutral rebinds.
    const authoredBounds = authoredXs ? { left: Math.min(...authoredXs), right: Math.max(...authoredXs) } : null; // Explicit width and centre are authoritative.
    const torsoSource = authoredWaist ? null : portraitSourceCanvas(avatarGroup, plane, sourceCanvas); // Avoid sampling pixels for an authored fit.
    const torsoFit = authoredWaist ? null : fitBeltToVisibleTorso(character, torsoSource);
    // Keep the authored character fit as the baseline; apply a separate width field to the torso, not the entire trousers.
    const feet = (footObjects || ['left_foot', 'right_foot'].map(foot => legHandle.group?.getObjectByName?.(foot))).filter(Boolean); // The procedural foot models.
    const footLift = footFrontLift(THREE, avatarGroup, feet);
    const segments = segmentsForBudget(meshBudget); // Resolve once for geometry construction and all later sampling.
    const data = buildGarmentData(THREE, Core, avatarGroup, plane, garment, character, segments);
    if (!data) return null;
    const dims = portraitDimensions(avatarGroup, plane); // Loose character-sized envelope, independent of map position.
    const localPoseLimit = 8 * Math.max(dims.width, dims.height, 0.05); // Reject grossly invalid local samples, not normal animations.
    if (!Number.isFinite(localPoseLimit) || !data.basePositions.every(value => Math.abs(value) <= localPoseLimit)) {
      data.geometry.dispose?.(); return null; // Initial geometry validation happens once, before any GPU upload.
    }
    const handle = {
      localPoseLimit, invalidPoseFrames: 0, invalidRestSamples: 0, invalidWaistSamples: 0, invalidCuffSamples: 0, // Existing mobile diagnostic snapshot exposes rejected inputs.
      name, garmentId, legHandle, model: avatarGroup, nodes, mesh: null, disposed: false, texture: null, material: null,
      portraitPriority: portraitPriorityFor(speciesId), // Intra-character color ordering, independent of authored fit and terrain X-ray.
      segments, geometry: data.geometry, basePositions: data.basePositions, weights: data.weights, bones2D: data.bones2D,
      beltCenter: data.beltCenter, beltEnds: data.beltEnds, beltFit: data.beltFit, torsoAlphaFit: torsoFit ? { source: torsoFit.source, row: torsoFit.row, width: torsoFit.width, authoredWidth: torsoFit.authoredWidth } : null, planeNormal: data.planeNormal, rings: data.rings, splineSpec: data.splines, debugLines: null, showSplines: !!debugSplines,
      legRollGain: Math.min(4, Math.max(1, Number(character.legRollGain) || 2)),
      openingWidthScale: 1, // Last applied X compensation; independent foot axes can change even without changing leg length.
      fitAnatomyRevision: null, // GLB replacements and late torso-only scans invalidate the neutral fit.
      measuredFit: null, // Mobile diagnostic: requested and achieved neutral mesh widths.
      maskMapping: data.maskMapping, footLift, rest: null, restRaw: null, rotationScale: { left: 1, right: 1 }, restFrames: { left: {}, right: {} },
      maskUniforms: { uPantsDepthBias: { value: 0 }, uPantsMask: { value: null }, uPantsMaskOn: { value: 0 }, uPantsMaskO: { value: new THREE.Vector2(data.maskMapping.ox, data.maskMapping.oy) }, uPantsMaskInv: { value: new THREE.Vector4(...data.maskMapping.inv) } },
      scratch: makeScratch(THREE), appearance: { ...appearance, speciesId, gender, imageUrl }, renderToken: 0, ready: false, garment,
      spineSource: spine, spineCurve: null, spineShift: null, // The portrait's spine curve (js/character-spine.js): the pants ride it like an extension of the portrait.
    };
    // Per-vertex shift the spine curve gives the garment (see rebuildSpineShift): zeros for an upright character. The GPU path adds
    // all three components to the skinned vertex; the mask lookup subtracts .xy in either path.
    handle.geometry.setAttribute('pantsSpineShift', new THREE.BufferAttribute(new Float32Array(handle.basePositions.length), 3));
    // Prepare the shared CPU/GPU seam constraints before their attributes are created.
    {
      const SEGMENTS = handle.segments, stride = SEGMENTS + 1;
      const top = Math.min(1, Math.max(...garment.pantsBeltSpline.map(p => p.y)) + 1 / SEGMENTS);
      const cuffY = Math.min(...['left', 'right'].flatMap(side => (garment.legOpenings?.[side] || []).map(p => p.y)));
      const kneeY = Math.min(...['left', 'right'].map(side => Number(garment.legBones?.[side]?.knee?.y) || .5));
      const end = Math.max(top + 1 / SEGMENTS, Math.min(kneeY, cuffY - 1 / SEGMENTS));
      handle.waistWidthInfluence = new Float32Array(stride * stride);
      for (let row = 0, i = 0; row < stride; row++) {
        const t = Math.max(0, Math.min(1, (row / SEGMENTS - top) / (end - top)));
        const waist = 1 - t * t * (3 - 2 * t);
        for (let col = 0; col < stride; col++, i++) {
          handle.waistWidthInfluence[i] = waist;
          for (const side of LEG_SIDES) if (handle.rings[side]) handle.rings[side].influence[i] *= 1 - waist;
        }
      }
      // Lock the bilinear cuff samples to their own width field, including samples
      // between grid vertices. Leave genuinely shared or waist-adjacent vertices alone.
      const waistOwners = new Uint8Array(stride * stride); // Belt spline interpolation must never blend a moving bone.
      for (const sample of handle.splineSpec.belt.samples) {
        for (const index of [sample.i, sample.i + 1, sample.i + stride, sample.i + stride + 1]) waistOwners[index] = 1;
      }
      const cuffOwners = new Uint8Array(stride * stride);
      for (let sideIndex = 0; fitCuffs && sideIndex < LEG_SIDES.length; sideIndex++) {
        const side = LEG_SIDES[sideIndex];
        for (const sample of handle.splineSpec[side + 'Ankle'].samples) {
          for (const index of [sample.i, sample.i + 1, sample.i + stride, sample.i + stride + 1]) cuffOwners[index] |= 1 << sideIndex;
        }
      }
      for (let i = 0; i < cuffOwners.length; i++) {
        if (waistOwners[i]) {
          for (let c = 0; c < 5; c++) handle.weights[i * 5 + c] = c === 0 ? 1 : 0;
          for (const side of LEG_SIDES) if (handle.rings[side]) handle.rings[side].influence[i] = 0;
          continue;
        }
        if (handle.waistWidthInfluence[i] > 0 || (cuffOwners[i] !== 1 && cuffOwners[i] !== 2)) continue;
        const calfChannel = cuffOwners[i] === 1 ? 2 : 4;
        for (let c = 0; c < 5; c++) handle.weights[i * 5 + c] = c === calfChannel ? 1 : 0;
        for (let sideIndex = 0; sideIndex < LEG_SIDES.length; sideIndex++) {
          const ring = handle.rings[LEG_SIDES[sideIndex]];
          if (ring) ring.influence[i] = cuffOwners[i] === (1 << sideIndex) ? 1 : 0;
        }
      }
    }
    installGpuSkin(THREE, handle, gpuSkin);

    const depthBiasLimits=new Map(); // Paired close-contact animations may limit the feet-behind-pants cosmetic push.
    let appliedFootDepthBias=0; // Report the current drawing-only foot offset in mobile diagnostics.
    const inflated=pantsInflate; // Inflated pants are thick enough to meet the feet: no foot masking.
    const applyFootDepthBias=()=>{
      let bias=inflated()?0:(handle.depthBiasBase||0); // Restores normal pants coverage automatically when animation scopes release.
      for(const value of depthBiasLimits.values())bias=Math.min(bias,value);
      appliedFootDepthBias=bias;
      handle.footOcclusionSuspended=inflated() || (depthBiasLimits.size>0 && bias===0); // Honor exact-contact animation scopes.
      handle.maskUniforms.uPantsDepthBias.value=bias;
      legHandle.setFootDepthPush?.(bias); // Do not move the garment or the physical foot placement.
    };
    handle.setDepthBiasLimit=(owner,limit=null)=>{
      if(!owner)return false;
      if(limit==null)depthBiasLimits.delete(owner);
      else if(Number.isFinite(limit)&&limit>=0)depthBiasLimits.set(owner,limit);
      else return false;
      applyFootDepthBias();
      return true;
    };
    handle.getFootDepthBiasDebug=()=>({base:handle.depthBiasBase||0,applied:appliedFootDepthBias,anatomyRevision:legHandle.anatomyRevision?.() ?? null,openingWidthScale:handle.openingWidthScale,beltFitKind:handle.beltFit?.kind,beltWidthScale:handle.beltFit?.a,beltHorizontalShear:handle.beltFit?.c,torsoAlphaFit:handle.torsoAlphaFit,measuredFit:handle.measuredFit,invalidPoseFrames:handle.invalidPoseFrames,invalidRestSamples:handle.invalidRestSamples,invalidWaistSamples:handle.invalidWaistSamples,invalidCuffSamples:handle.invalidCuffSamples,scopes:[...depthBiasLimits.keys()],footOcclusion:handle.footOcclusion||null}); // Diagnostic snapshot on mobile.
    // Inflated pants (js/portrait-inflation.js) are two shells over the same skinned grid: the front pushed toward +z, the rear
    // toward -z, meeting at the outline. Near each leg opening (the cuff's vertices) both shells go flat at the ankle's own
    // thickness, measured from that leg's foot model, so the hem thickens to meet the foot (still closed at the outline: no gap).
    let winding = 0;
    // The hem's thickness per texel, read from handle.hemFit (fitted to each foot's ankle profile in alignToRest), so a refit
    // only needs setFlatDepth to re-bake: nothing here runs per frame.
    const cuffFloor = rear => {
      const SEGMENTS = handle.segments;
      const smooth = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
      return (u, v) => {
        const fit = handle.hemFit;
        if (!fit) return null;
        let best = null;
        for (const side of LEG_SIDES) {
          const leg = fit[side], line = garment.legOpenings?.[side];
          if (!leg || !Array.isArray(line) || line.length < 2) continue;
          let d = Infinity;
          for (let k = 0; k + 1 < line.length; k++) {
            const a = line[k], b = line[k + 1], abx = b.x - a.x, aby = b.y - a.y, len2 = abx * abx + aby * aby;
            const t = len2 > 1e-12 ? Math.max(0, Math.min(1, ((u - a.x) * abx + (v - a.y) * aby) / len2)) : 0;
            d = Math.min(d, Math.hypot(u - (a.x + abx * t), v - (a.y + aby * t)));
          }
          const mask = 1 - smooth(CUFF_CORE, CUFF_FADE, d);
          if (!(mask > 0) || (best && best.mask >= mask)) continue;
          // Where this texel sits across the opening (rest grid X) -> the same fraction across the foot's ankle profile.
          const gx = Math.max(0, Math.min(1, u)) * SEGMENTS, gy = Math.max(0, Math.min(1, v)) * SEGMENTS;
          const x0 = Math.min(SEGMENTS - 1, Math.floor(gx)), y0 = Math.min(SEGMENTS - 1, Math.floor(gy));
          const x = Core.sampleGridX(handle.basePositions, SEGMENTS, { i: y0 * (SEGMENTS + 1) + x0, fx: gx - x0, fy: gy - y0 });
          const f = Math.max(0, Math.min(1, ((x - leg.cx) / (leg.half || 1) + 1) / 2)), arr = rear ? leg.back : leg.front, n = arr.length;
          const bin = Math.max(0, Math.min(n - 1, f * n - 0.5)), i0 = Math.floor(bin), i1 = Math.min(n - 1, i0 + 1);
          best = { mask, depth: arr[i0] + (arr[i1] - arr[i0]) * (bin - i0) };
        }
        return best;
      };
    };
    // Fits each hem to the foot under it: the opening's rest X span (already stretched to the foot width) maps across that
    // foot's ankle profile (js/procedural-leg-animation.js getFootAnkleProfile), in garment units. Called from alignToRest.
    const fitHems = (unit, mirrored) => {
      if (!legHandle.getFootAnkleProfile) { handle.hemFit = null; return; }
      const fit = {};
      for (const side of LEG_SIDES) {
        const profile = legHandle.getFootAnkleProfile(mirrored ? (side === 'left' ? 'right' : 'left') : side);
        const samples = handle.splineSpec[side + 'Ankle']?.samples;
        if (!profile || !samples?.length) continue;
        const xs = samples.map(sample => Core.sampleGridX(handle.basePositions, handle.segments, sample));
        const lo = Math.min(...xs), hi = Math.max(...xs);
        const depthPad = 0.06 * (Math.max(...profile.front) - Math.min(...profile.back)); // The cuff surrounds the ankle rather than grazing it.
        fit[side] = { cx: (lo + hi) / 2, half: Math.max(1e-6, (hi - lo) / 2),
          front: profile.front.map(z => Math.max(0, z * unit + depthPad * unit)), back: profile.back.map(z => Math.max(0, -z * unit + depthPad * unit)) };
      }
      const next = Object.keys(fit).length ? fit : null, prev = handle.hemFit;
      // alignToRest also runs on every rest-stance recheck (NPCs walking, sitting, being moved). Re-bake only when the fit
      // really changed: two depth bakes per refit were the largest CPU cost of the inflated pants.
      const close = (a, b, eps) => Math.abs(a - b) <= eps;
      const same = !!prev === !!next && (!next || LEG_SIDES.every(side => {
        const a = prev[side], b = next[side];
        if (!a || !b) return !a && !b;
        const eps = 0.005 * (Math.max(...b.front, ...b.back) || 1);
        return close(a.cx, b.cx, b.half * 0.1) && close(a.half, b.half, b.half * 0.05) && a.front.every((z, i) => close(z, b.front[i], eps)) && a.back.every((z, i) => close(z, b.back[i], eps));
      }));
      if (same) return; // Stance-width wobble moves the opening by a hair; the baked hem keeps the fit it has.
      handle.hemFit = next;
      const inflation = global.HobunjiPortraitInflation;
      for (const material of [handle.material, handle.rearMaterial]) if (material) inflation?.setFlatDepth?.(material, cuffFloor(material === handle.rearMaterial));
    };
    const geometryWinding = () => { // +1 when the grid's front faces look toward +z (the front of the avatar).
      if (winding) return winding;
      const index = handle.geometry.index?.array, pos = handle.geometry.attributes.position.array;
      let sum = 0;
      for (let t = 0; index && t + 2 < Math.min(index.length, 3000); t += 3) {
        const a = index[t] * 3, b = index[t + 1] * 3, c = index[t + 2] * 3;
        sum += (pos[b] - pos[a]) * (pos[c + 1] - pos[a + 1]) - (pos[b + 1] - pos[a + 1]) * (pos[c] - pos[a]);
      }
      return (winding = sum < 0 ? -1 : 1);
    };
    const createMesh = canvas => {
      const surface = global.HobunjiSpritePngSurface;
      const texture = surface?.makeCanvasTexture ? surface.makeCanvasTexture(THREE, canvas, `${name}-pants`) : new THREE.CanvasTexture(canvas);
      const inflation = pantsInflate() ? global.HobunjiPortraitInflation : null;
      const material = makePantsMaterial(texture, false, inflation);
      const rearMaterial = inflation ? makePantsMaterial(texture, true, inflation, material) : null;
      return { texture, material, rearMaterial };
    };
    const makePantsMaterial = (texture, rear, inflation, front = null) => {
      const surface = global.HobunjiSpritePngSurface;
      // Pants and the portrait share the exact rest plane. Favor the portrait on coplanar pixels
      // from EITHER camera direction; a negative polygon offset (and the old +0.012 local depth)
      // previously forced the garment in front of opaque portrait art. Animated legs still use
      // genuine 3D depth, while the separate foot camera-depth push keeps feet behind pants.
      const overrides = { side: DOUBLE_SIDE, depthTest: true, depthWrite: true, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 };
      const material = surface?.makeMaterial ? surface.makeMaterial(THREE, texture, `${name}-pants`, overrides) : new THREE.MeshBasicMaterial({ map: texture, transparent: true, alphaTest: 0.01, ...overrides });
      // Pixels covered by arm/overwear/pauldron/hood art stay in front of the pants: the portrait underneath shows through there.
      const previousCompile = material.onBeforeCompile; // Retain the shared PNG ink hook; garment coverage still runs before the alpha test.
      const previousCacheKey = material.customProgramCacheKey;
      material.onBeforeCompile = function pantsMaskCompile(shader, renderer) {
        previousCompile?.call(this, shader, renderer);
        Object.assign(shader.uniforms, handle.maskUniforms);
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', `#include <common>\nvarying vec2 vPantsLocal;\n${GPU_SKIN_VERTEX_DECLARATIONS}`)
          .replace('#include <begin_vertex>', `#include <begin_vertex>\n${GPU_SKIN_VERTEX_BODY}`); // No depth pull here: pants are pure 3D proximity against the avatar's own planes; the feet are pushed away instead.
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying vec2 vPantsLocal;\nuniform sampler2D uPantsMask;\nuniform float uPantsMaskOn;\nuniform vec2 uPantsMaskO;\nuniform vec4 uPantsMaskInv;')
          .replace('#include <alphatest_fragment>', 'if (uPantsMaskOn > 0.5) { vec2 pd = vPantsLocal - uPantsMaskO; vec2 pc = vec2(uPantsMaskInv.x * pd.x + uPantsMaskInv.y * pd.y, uPantsMaskInv.z * pd.x + uPantsMaskInv.w * pd.y); float pantsInside = step(0.0, pc.x) * step(pc.x, 1.0) * step(0.0, pc.y) * step(pc.y, 1.0); diffuseColor.a *= 1.0 - pantsInside * texture2D(uPantsMask, vec2(pc.x, 1.0 - pc.y)).a; }\n#include <alphatest_fragment>');
      };
      material.customProgramCacheKey = function pantsMaskCacheKey() {
        return 'pantsOverlayMaskSpineGpuSkin|' + (previousCacheKey?.call(this) || '');
      };
      installPantsNodePort(material, handle.maskUniforms);
      // Clothing-like: per-sprite settings under the sprite name 'pants' (js/portrait-inflation.js). Off: inert.
      global.HobunjiPortraitInflation?.attachMaterial(THREE, material, inflation ? { height: dims.height, early: true, defaultKind: 'inflate', defaultKey: 'pants',
        sign: rear ? -1 : 1, inside: (rear ? -1 : 1) * geometryWinding(), flatDepth: cuffFloor(rear), shareFrom: front } : // The rear reuses the front's measured surface: one measure per pants look.
        { height: dims.height, early: true, defaultKind: 'inflate', defaultKey: 'pants' });
      return material;
    };

    handle.setAppearance = async next => {
      handle.appearance = { ...handle.appearance, ...next };
      const token = ++handle.renderToken;
      let canvas;
      try {
        canvas = await renderGarmentCanvas(garmentId, garment, handle.appearance);
        if(transformCanvas&&!handle.disposed&&token===handle.renderToken)canvas=await transformCanvas(canvas); // Optional owner-specific postprocess, only at appearance changes.
        if (handle.appearance.cut === 'underwear') canvas = cutUnderwearCanvas(canvas, garment); // Default cream underwear: thigh-only.
      } catch (error) { console.warn('[PantsGarmentRenderer] could not render garment art', error); return false; }
      if (handle.disposed || token !== handle.renderToken) return false;
      const { texture, material, rearMaterial } = createMesh(canvas);
      updateGarmentAlphaDrawRange(THREE, handle, canvas, texture); // Once per appearance, not per stamp or frame.
      if (!handle.mesh) {
        const mesh = new THREE.Mesh(handle.geometry, material);
        mesh.name = MESH_NAME;
        mesh.renderOrder = handle.portraitPriority ? PORTRAIT_PRIORITY_PANTS_ORDER : 28;
        mesh.frustumCulled = false;
        mesh.userData.hobunjiPantsGarment = true;
        if (handle.portraitPriority) mesh.userData.hobunjiPantsPortraitPriority = true; // The world compositor keeps this garment in the paired body color pass.
        mesh.userData.hobunjiPantsPreview = true; // Also keeps the editor's Apply-to-NPC mesh builder from mistaking this for the portrait plane.
        mesh.userData.hobunjiXrayDeformPadding = 0.8; // Conservative GPU-leg-posed scissor margin consumed by held-object-render-order.js, in local garment units.
        avatarGroup.add(mesh);
        // One registration per live mesh shares the feet's road/ground exemption, solid-cover depth, and water tint.
        // If the compositor has not loaded, its scene scan can adopt this mesh from the semantic tag later.
        if (!global.HeldObjectRenderOrder?.markWaterOccludedMesh?.(mesh)) mesh.userData.hobunjiWaterOccludedBySurface = true;
        handle.mesh = mesh;
      } else {
        handle.restorePriorityColor?.(); // Restore an interrupted color draw before releasing the old material.
        handle.material?.dispose?.();
        handle.texture?.dispose?.();
        handle.mesh.material = material;
      }
      if (rearMaterial && !handle.rearMesh) { // The rear shell: same grid, same compositor tags, its own material.
        const rearMesh = new THREE.Mesh(handle.geometry, rearMaterial);
        rearMesh.name = `${MESH_NAME}Rear`;
        rearMesh.renderOrder = handle.mesh.renderOrder;
        rearMesh.frustumCulled = false;
        Object.assign(rearMesh.userData, handle.mesh.userData);
        avatarGroup.add(rearMesh);
        if (!global.HeldObjectRenderOrder?.markWaterOccludedMesh?.(rearMesh)) rearMesh.userData.hobunjiWaterOccludedBySurface = true;
        handle.rearMesh = rearMesh;
        if (handle.portraitPriority) handle.restoreRearPriorityColor = installPortraitPriorityColor(rearMesh);
      } else if (handle.rearMesh) {
        handle.restoreRearPriorityColor?.();
        handle.rearMaterial?.dispose?.();
        if (rearMaterial) handle.rearMesh.material = rearMaterial;
        else { handle.rearMesh.parent?.remove?.(handle.rearMesh); handle.rearMesh = null; handle.restoreRearPriorityColor = null; }
      }
      handle.rearMaterial = rearMaterial;
      if (handle.portraitPriority && !handle.restorePriorityColor) handle.restorePriorityColor = installPortraitPriorityColor(handle.mesh);
      handle.restorePriorityColor?.(); // Safe across asynchronous material swaps.
      handle.texture = texture;
      handle.material = material;
      handle.ready = true;
      applyFootDepthBias(); // Inflation may have turned the foot push off since the garment was built.
      legHandle.setPantsFootOcclusion?.(rearMaterial ? null : handle, rearMaterial ? handle : undefined); // Inflated pants are a tube the feet attach to: no foot mask.
      return true;
    };

    handle.setOverlayMask = canvas => {
      handle.maskTexture?.dispose?.();
      handle.maskTexture = null;
      handle.maskUniforms.uPantsMaskOn.value = 0;
      if (!canvas) return;
      const texture = new THREE.CanvasTexture(canvas);
      texture.minFilter = THREE.LinearFilter;
      texture.magFilter = THREE.LinearFilter;
      texture.generateMipmaps = false;
      handle.maskTexture = texture;
      handle.maskUniforms.uPantsMask.value = texture;
      handle.maskUniforms.uPantsMaskOn.value = 1;
    };

    // Rest pose: the legs' initial stance. The garment's initial warp maps its 2D bones onto this pose with a purely planar
    // deformation (flat, at the portrait plane's depth); only the legs' motion AWAY from it, including pitch, becomes 3D.
    // `rest` holds the amplified bones flattened to the garment's depth; `restRaw` keeps their true depth for the per-joint
    // depth correction applied to the live bones.
    const makeJoints = () => ({ left: { hip: { x: 0, y: 0, z: 0 }, knee: { x: 0, y: 0, z: 0 }, ankle: { x: 0, y: 0, z: 0 } }, right: { hip: { x: 0, y: 0, z: 0 }, knee: { x: 0, y: 0, z: 0 }, ankle: { x: 0, y: 0, z: 0 } } });
    // Analytic standing stance in avatar-local space (straight legs from each hip down to its idle foot), plus the orientation frame
    // of a leg pointing straight down (the leg group's own axes).
    const restScratch = { bones: { left: makeJoints().left, right: makeJoints().right }, frame: new Array(9).fill(0), signature: '' };
    const restStanceBones = h => {
      const raw = legHandle.getRestStance?.();
      if (!raw?.left?.hip || !raw?.left?.ankle || !raw?.right?.hip || !raw?.right?.ankle || !legHandle.group) return null;
      const legs = portraitsFlipped() ? { left: raw.right, right: raw.left } : raw; // Same left/right swap as findLegNodes: mirrored art puts the garment's left leg on the right_* leg.
      h.model.updateWorldMatrix?.(true, false);
      legHandle.group.updateWorldMatrix?.(true, false);
      const inverseModel = h.scratch.inverseModel.copy(h.model.matrixWorld).invert();
      if (!Number.isFinite(inverseModel.elements[15]) || inverseModel.elements[15] === 0) return null;
      const relative = h.scratch.m4.multiplyMatrices(inverseModel, legHandle.group.matrixWorld); // One matrix for all four neutral joints and the frame.
      const toModel = (p, out) => { h.scratch.point.set(p.x, p.y, p.z).applyMatrix4(relative); out.x = h.scratch.point.x; out.y = h.scratch.point.y; out.z = h.scratch.point.z; };
      for (const side of ['left', 'right']) {
        const bones = restScratch.bones[side];
        toModel(legs[side].hip, bones.hip);
        toModel(legs[side].ankle, bones.ankle);
        bones.knee.x = (bones.hip.x + bones.ankle.x) / 2; bones.knee.y = (bones.hip.y + bones.ankle.y) / 2; bones.knee.z = (bones.hip.z + bones.ankle.z) / 2;
      }
      const e = relative.elements;
      for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) restScratch.frame[row * 3 + col] = e[col * 4 + row];
      return localJointsUsable(restScratch.bones, h.localPoseLimit) && restScratch.frame.every(value => Math.abs(value) <= 1e6) ? restScratch : null;
    };
    handle.rest = makeJoints();
    handle.restRaw = makeJoints();
    handle.captureRest = (sample = null) => {
      // The rest stance is the legs' pose at this moment (a fresh avatar stands idle). The garment is bound to it: at rest every
      // vertex sits exactly where the art puts it, and only the motion away from this pose moves the garment.
      const stance = sample || restStanceBones(handle); // Reuse an already validated stance during the periodic recheck.
      // A temporarily invalid analytic stance must not be replaced with an animated bind.
      const measured = stance ? stance.bones : legHandle.getRestStance ? null : readLiveBones(handle);
      if (!localJointsUsable(measured, handle.localPoseLimit) || (!stance && LEG_SIDES.some(side => BONE_NAMES.some(name => !handle.scratch.frames[side][name].every(value => Math.abs(value) <= 1e6))))) {
        handle.invalidRestSamples++;
        return false;
      }
      if (stance) { handle.lastStance = []; for (const side of ['left', 'right']) for (const joint of ['hip', 'ankle']) handle.lastStance.push(stance.bones[side][joint].x, stance.bones[side][joint].y, stance.bones[side][joint].z); } // Raw stance the rebind check compares against.
      for (const side of ['left', 'right']) {
        for (const name of ['thigh', 'calf']) handle.restFrames[side][name] = (stance ? stance.frame : handle.scratch.frames[side][name]).slice();
        Core.amplifyLegRoll(measured[side], handle.legRollGain, handle.restRaw[side]);
        for (const joint of ['hip', 'knee', 'ankle']) {
          const raw = handle.restRaw[side][joint], flat = handle.rest[side][joint];
          flat.x = raw.x; flat.y = raw.y; flat.z = handle.bones2D[side][joint].z; // Flat, at the portrait plane's depth.
        }
      }
      // The whole garment, the ankle rings included, takes the bone's full rotation (no damping).
      handle.restCaptured = true;
      return true;
    };

    // Live bones for this frame: roll-amplified like the rest pose, with depth made relative to rest so that at rest they
    // coincide exactly with the flattened rest bones.
    // Comparing each joint and orientation component avoids cancellations between opposing legs.
    // A tiny tolerance ignores matrix round-off from a render-only turn of the entire avatar.
    const POSE_EPSILON = 1e-6; // Used by poseChanged to ignore numerical noise, not visible motion.
    const LEG_AXES = ['x', 'y', 'z']; // Reused for six joint reads per frame instead of allocating six axis lists.
    const POSE_COMPONENT_COUNT = LEG_SIDES.length * (LEG_JOINTS.length * LEG_AXES.length + BONE_NAMES.length * 9); // Both legs' joint positions and bone orientation matrices.
    const poseComponents = new Float64Array(POSE_COMPONENT_COUNT); // Scratch for the garment's live joint and orientation components.
    const lastPoseComponents = new Float64Array(POSE_COMPONENT_COUNT); // Last skin-uploaded pose, compared against poseComponents.
    let hasLastPose = false; // First frame must skin even if every live bone is in its rest orientation.
    const poseChanged = aim => {
      if (!aim) return null;
      let index = 0; // Same component order in both buffers, across left/right limbs.
      let moved = !hasLastPose; // Forces first upload and otherwise accumulates individual component changes.
      for (const side of LEG_SIDES) {
        const leg = aim[side], frames = handle.scratch.frames[side];
        for (const joint of LEG_JOINTS) {
          for (const axis of LEG_AXES) {
            const value = leg[joint][axis]; // Joint coordinate used by bone transforms and the pose-change test.
            poseComponents[index] = value;
            if (!(Math.abs(value) <= handle.localPoseLimit)) return null; // Reject NaN, infinity and map-scale local translations.
            if (Math.abs(value - lastPoseComponents[index]) > POSE_EPSILON) moved = true;
            index++;
          }
        }
        for (const name of BONE_NAMES) for (let k = 0; k < 9; k++) {
          const value = frames[name][k]; // Calf/thigh orientation component also affects garment twist.
          poseComponents[index] = value;
          if (!(Math.abs(value) <= 1e6)) return null; // Reject corrupt orientation scales without extra per-component work.
          if (Math.abs(value - lastPoseComponents[index]) > POSE_EPSILON) moved = true;
          index++;
        }
      }
      return moved;
    };
    handle.restRecheckIn = REST_RECHECK_FRAMES;
    // The roll amplification exaggerates a leg's sideways splay so face-on pants visibly follow it, but a sunk weapon stance splits the feet
    // fore/aft under a body twist, which leans that split into the sideways axis and doubles it: the pant legs drift off the bones. Fade the
    // exaggeration out as the stance sinks so the garment sits exactly on the real bones (legHandle.getStanceDrop, js/procedural-leg-animation.js).
    const effectiveRollGain = () => {
      const drop = Number(legHandle.getStanceDrop?.()) || 0;
      if (drop <= 0) return handle.legRollGain;
      const blend = Math.min(1, drop / Math.max(1e-6, (Number(legHandle.modelHeight) || 1) * 0.01));
      return handle.legRollGain + (1 - handle.legRollGain) * blend;
    };
    const aimAtLiveLegs = () => {
      const measured = readLiveBones(handle);
      if (!measured) return null;
      const aim = handle.scratch.aim;
      const gain = effectiveRollGain(); // Both legs use the same stance-derived roll gain.
      for (const side of LEG_SIDES) {
        Core.amplifyLegRoll(measured[side], gain, aim[side]);
        for (const joint of ['hip', 'knee', 'ankle']) aim[side][joint].z += handle.bones2D[side][joint].z - handle.restRaw[side][joint].z;
      }
      return aim;
    };
    // One fit: the art sits on the portrait exactly as authored (belt affine) and is bound to the 3D legs at their rest stance, so
    // at rest the pants are the art as placed and only the legs' motion since rest rotates them (about the art's own joints).
    const boneTransform = (side, from, to, aim) => Core.alignBoneBind(handle.bones2D[side][from], handle.rest[side][from], handle.rest[side][to], aim[side][from], aim[side][to], { rotationScale: handle.rotationScale[side], twist: Core.boneTwistAngle(handle.restFrames[side][from === 'hip' ? 'thigh' : 'calf'], handle.scratch.frames[side][from === 'hip' ? 'thigh' : 'calf']) }); // Rolling the bone about its own axis rolls what is bound to it (the ankle ring keeps its orientation relative to the calf).

    // Debug rendering of the belt and ankle splines on the deformed garment (lines + a dot per control point; the ankle ring
    // centres, the vertices locked to the 3D bones, are drawn larger).
    const ensureDebugLines = () => {
      if (handle.debugLines) return;
      handle.debugLines = {};
      for (const [name, spec] of Object.entries(handle.splineSpec)) {
        if (!spec.samples.length) continue;
        const count = spec.samples.length;
        const lineGeometry = new THREE.BufferGeometry();
        lineGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
        const line = new THREE.Line(lineGeometry, new THREE.LineBasicMaterial({ color: spec.color, depthTest: false, transparent: true }));
        const pointGeometry = new THREE.BufferGeometry();
        pointGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
        const points = new THREE.Points(pointGeometry, new THREE.PointsMaterial({ color: spec.color, size: 7, sizeAttenuation: false, depthTest: false, transparent: true }));
        for (const object of [line, points]) { object.renderOrder = 1000; object.frustumCulled = false; object.userData.hobunjiPantsDebug = true; handle.model.add(object); }
        handle.debugLines[name] = { line, points, lineGeometry, pointGeometry };
      }
    };
    const updateDebugSplines = () => {
      const SEGMENTS = handle.segments;
      ensureDebugLines();
      const pos = handle.geometry.getAttribute('position').array;
      const stride = SEGMENTS + 1;
      for (const [name, spec] of Object.entries(handle.splineSpec)) {
        const entry = handle.debugLines[name];
        if (!entry) continue;
        const lineArray = entry.lineGeometry.getAttribute('position').array, pointArray = entry.pointGeometry.getAttribute('position').array;
        spec.samples.forEach((sample, index) => {
          const a = sample.i * 3, b = (sample.i + 1) * 3, c = (sample.i + stride) * 3, d = (sample.i + stride + 1) * 3;
          for (let k = 0; k < 3; k++) {
            const top = pos[a + k] + (pos[b + k] - pos[a + k]) * sample.fx, bottom = pos[c + k] + (pos[d + k] - pos[c + k]) * sample.fx;
            lineArray[index * 3 + k] = pointArray[index * 3 + k] = top + (bottom - top) * sample.fy;
          }
        });
        entry.lineGeometry.getAttribute('position').needsUpdate = true;
        entry.pointGeometry.getAttribute('position').needsUpdate = true;
        entry.line.visible = entry.points.visible = true;
      }
    };
    handle.setDebugSplines = on => {
      handle.showSplines = !!on;
      handle.dirty = true;
      if (!handle.showSplines && handle.debugLines) for (const entry of Object.values(handle.debugLines)) entry.line.visible = entry.points.visible = false;
    };

    // The pants as an extension of the portrait: when the avatar has a spine (a hunch), every garment vertex is carried by the same curve the
    // portrait skin follows, looked up by the vertex's REST height in the portrait plane's frame. The waistband therefore moves exactly with the
    // portrait's lower edge (no seam, no separate plane), and everything at or below the posterior, where the curve is pinned to the root, is
    // unchanged. The overlay mask that keeps arm/overwear art in front of the pants lives in portrait space, so the shader samples it at the
    // vertex's un-displaced position (pantsSpineShift) to stay lined up with the portrait art, which has moved the same way.
    let neckPortraitRoot = global.PNGPlaneAvatar?.resolveSkinnedPortraitRoot?.(handle.model); // Current live portrait, if this garment has a humanoid skin.
    const neckCache = { mesh: null, geometry: null, weightVersion: -1, baseVersion: -1, entries: [], last: null, applied: false }; // Recompile only on a rest fit or actual portrait-weight change.
    let neckScratch = null; // Lazily allocated only for garments whose waist has nonzero neck influence.
    let spineBaseShift = null; // Unturned spine displacement, retained independently of the combined shader attribute.
    const spineProfile = () => (typeof handle.spineSource === 'function' ? handle.spineSource() : handle.spineSource) || handle.model.userData?.hobunjiSpine || global.HobunjiCharacterSpine?.fromRoot?.(handle.model) || null;
    const rebuildSpineShift = profile => {
      handle.spineCurve = profile?.curve || null;
      spineBaseShift = null;
      neckCache.last = null; neckCache.applied = false;
      const count = handle.basePositions.length / 3;
      const maskAttribute = handle.geometry.getAttribute('pantsSpineShift');
      maskAttribute.array.fill(0);
      maskAttribute.needsUpdate = true;
      if (!handle.spineCurve || !global.HobunjiCharacterSpine?.deformAt) { handle.spineShift = null; return; }
      const plane = findPortraitPlane(handle.model);
      if (!plane) { handle.spineShift = null; return; }
      handle.model.updateMatrixWorld?.(true);
      plane.updateMatrixWorld?.(true);
      const toPlane = new THREE.Matrix4().copy(plane.matrixWorld).invert().multiply(handle.model.matrixWorld); // Avatar-local -> portrait-plane-local.
      const rotation = new THREE.Matrix3().setFromMatrix4(toPlane), back = rotation.clone().invert();
      const point = new THREE.Vector3(), shift = new THREE.Vector3(), displacement = { x: 0, y: 0, z: 0 };
      const shifts = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        point.set(handle.basePositions[i * 3], handle.basePositions[i * 3 + 1], handle.basePositions[i * 3 + 2]).applyMatrix4(toPlane);
        global.HobunjiCharacterSpine.deformAt(profile, point.y, displacement);
        shift.set(displacement.x, displacement.y, displacement.z).applyMatrix3(back); // The curve is in plane axes; the garment's positions are avatar-local.
        shifts[i * 3] = shift.x; shifts[i * 3 + 1] = shift.y; shifts[i * 3 + 2] = shift.z;
        maskAttribute.array[i * 3] = shift.x; maskAttribute.array[i * 3 + 1] = shift.y; maskAttribute.array[i * 3 + 2] = shift.z;
      }
      handle.spineShift = spineBaseShift = shifts;
    };

    const restoreNeckShift = () => {
      if (!neckCache.applied) return false;
      const attr = handle.geometry.getAttribute('pantsSpineShift');
      if (spineBaseShift) attr.array.set(spineBaseShift); else attr.array.fill(0);
      attr.needsUpdate = true; handle.spineShift = spineBaseShift;
      neckCache.applied = false; neckCache.last = null;
      return true;
    };
    const updateNeckShift = () => {
      if (!neckPortraitRoot) return restoreNeckShift();
      if (neckPortraitRoot !== handle.model && !neckPortraitRoot.parent) {
        neckPortraitRoot = global.PNGPlaneAvatar?.resolveSkinnedPortraitRoot?.(handle.model); // Only revisit the hierarchy if the cached portrait detached.
      }
      const rig = neckPortraitRoot?.userData?.neckRig, mesh = rig?.skinnedPlane, neck = rig?.neckJoint;
      const geo = mesh?.geometry, sample = global.PNGPlaneAvatar?.compilePortraitNeckTurnSample;
      if (!sample || !geo || !neck?.parent || !mesh.skeleton?.boneInverses) return restoreNeckShift();
      const attr = handle.geometry.getAttribute('pantsSpineShift');
      let changed = false;
      const version = geo.getAttribute('skinWeight')?.version ?? 0;
      if (neckCache.mesh !== mesh || neckCache.geometry !== geo || neckCache.weightVersion !== version || neckCache.baseVersion !== handle.baseVersion) {
        changed = restoreNeckShift();
        Object.assign(neckCache, { mesh, geometry: geo, weightVersion: version, baseVersion: handle.baseVersion, last: null });
        handle.model.updateWorldMatrix?.(true, false);
        mesh.updateWorldMatrix?.(true, false);
        const toPlane = new THREE.Matrix4().copy(mesh.matrixWorld).invert().multiply(handle.model.matrixWorld);
        const point = new THREE.Vector3(), weighted = new Float64Array(8);
        const indices = [], samples = []; // Cached rest samples: only vertices in the existing waistband-to-knee fade.
        for (let i = 0; i < handle.waistWidthInfluence.length; i++) {
          const fade = handle.waistWidthInfluence[i];
          if (!(fade > 0)) continue;
          point.fromArray(handle.basePositions, i * 3).applyMatrix4(toPlane);
          if (!sample(neckPortraitRoot, point, weighted)) continue;
          indices.push(i);
          for (let k = 0; k < 8; k++) samples.push(weighted[k] * fade);
        }
        neckCache.entries = indices;
        handle.neckTurnSampleCount = indices.length; // Mobile diagnostic, updated only when the weight recipe changes.
        neckCache.samples = new Float64Array(samples);
      }
      // Most native waists are below the neck band. No per-frame vertex work,
      // skeleton traversal, buffer upload or new matrix scratch for those.
      if (!neckCache.entries.length) return changed;
      const q = neck.quaternion;
      if (Math.hypot(q.x, q.y, q.z) < 1e-8) return restoreNeckShift() || changed;
      neckScratch ||= {
        modelInverse: new THREE.Matrix4(), neutral: new THREE.Matrix4(), correction: new THREE.Matrix4(),
        toModel: new THREE.Matrix4(), bone: new THREE.Matrix4(), posed: new THREE.Matrix4(), unturned: new THREE.Matrix4(),
        identity: new THREE.Quaternion(), current: new Float64Array(32),
      };
      const s = neckScratch;
      // The same attached-bind matrix update used by portrait landmark queries.
      handle.model.updateWorldMatrix?.(true, false);
      neckPortraitRoot.updateWorldMatrix?.(true, false);
      mesh.updateMatrixWorld?.(true);
      s.modelInverse.copy(handle.model.matrixWorld).invert();
      s.toModel.copy(s.modelInverse).multiply(mesh.matrixWorld).multiply(mesh.bindMatrixInverse);
      // Remove only the live neck rotation in its real parent frame. Both the
      // rotation bone and its scaled child inherit this exact affine correction.
      s.neutral.compose(neck.position, s.identity, neck.scale).premultiply(neck.parent.matrixWorld);
      s.correction.copy(neck.matrixWorld).invert().premultiply(s.neutral);
      s.current.fill(0);
      const bones = mesh.skeleton.bones;
      for (let channel = 0; channel < 2; channel++) {
        const bone = channel === 0 ? neck : rig.headScaleJoint;
        const index = bones.indexOf(bone);
        if (index < 0) continue;
        s.bone.copy(bone.matrixWorld).multiply(mesh.skeleton.boneInverses[index]).multiply(mesh.bindMatrix);
        s.posed.copy(s.toModel).multiply(s.bone);
        s.unturned.copy(s.toModel).multiply(s.correction).multiply(s.bone);
        for (let k = 0; k < 16; k++) s.current[channel * 16 + k] = s.posed.elements[k] - s.unturned.elements[k];
      }
      if (!s.current.every(Number.isFinite)) return changed;
      if (neckCache.last && s.current.every((value, i) => Math.abs(value - neckCache.last[i]) < 1e-7)) return changed;
      neckCache.last ||= new Float64Array(32);
      neckCache.last.set(s.current);
      const dst = attr.array, entries = neckCache.entries;
      for (let n = 0; n < entries.length; n++) {
        const i = entries[n] * 3;
        for (let axis = 0; axis < 3; axis++) dst[i+axis] = (spineBaseShift?.[i+axis] || 0) + weightedNeckDelta(neckCache.samples, n * 8, s.current, axis);
      }
      attr.needsUpdate = true; handle.spineShift = dst; neckCache.applied = true;
      return true;
    };
    handle.update = (renderOnly = false) => { // Render-time joint offsets must skin the final visible pose without rebinding the neutral stance.
      const SEGMENTS = handle.segments;
      if (handle.disposed || !handle.mesh || !handle.model.parent) return;
      const visible = handle.model.visible !== false && legHandle.group?.visible !== false;
      if (handle.mesh.visible !== visible) handle.mesh.visible = visible;
      if (!visible) return;
      if (!handle.restCaptured && !handle.captureRest()) return;
      let aim = aimAtLiveLegs();
      // Standing still (most NPCs, most of the time) nothing about the legs changes: skip the skin + upload when this frame's
      // bones and orientation frames are identical to the last frame's.
      let moved = poseChanged(aim); // Detect each limb's translation and twist without canceling opposing steps.
      if (moved === null) { handle.invalidPoseFrames++; return; } // Retain the last valid CPU buffer/GPU uniforms; retry next tick.
      // The normal update owns all neutral fitting. Render-only calls never even resolve a scale profile.
      const widthScale = renderOnly ? handle.openingWidthScale : (fitCuffs ? legHandle.getFootWidthScaleX?.() ?? openingWidthRatioForFeet() : openingWidthRatioForFeet());
      if (!renderOnly && (Math.abs(widthScale - handle.openingWidthScale) > 1e-6 || (legHandle.anatomyRevision?.() ?? null) !== handle.fitAnatomyRevision)) {
        if (legHandle.getRestStance && !handle.captureRest()) return; // Do not commit an invalid neutral fit.
        handle.alignToRest(); // Rebuild from untouched art after a real anatomy change.
        rebuildSpineShift(spineProfile()); // The prior hunch offsets were sampled from the OLD rest vertices.
        handle.dirty = true;
        aim = aimAtLiveLegs(); moved = poseChanged(aim); // The new neutral bind changes depth correction.
        if (moved === null) { handle.invalidPoseFrames++; return; }
      }

      // The leg group may be repositioned/rescaled after attach (placement, seats): rebind to the stance as it is now. Moving
      // the group also moves the live bones (so the signature changes); a still NPC only re-checks every REST_RECHECK_FRAMES.
      if (!renderOnly && legHandle.getRestStance && handle.lastStance && (moved || handle.dirty || --handle.restRecheckIn <= 0)) {
        handle.restRecheckIn = REST_RECHECK_FRAMES;
        const stance = restStanceBones(handle);
        if (!stance) { handle.invalidRestSamples++; return; }
        let stanceDelta = 0, k = 0; // Max change in the standing bind joints, separate from the moving-pose flag.
        for (const side of ['left', 'right']) for (const joint of ['hip', 'ankle']) { const p = stance.bones[side][joint]; stanceDelta = Math.max(stanceDelta, Math.abs(p.x - handle.lastStance[k]), Math.abs(p.y - handle.lastStance[k + 1]), Math.abs(p.z - handle.lastStance[k + 2])); k += 3; }
        if (stanceDelta > 2e-4) { if (!handle.captureRest(stance)) return; handle.alignToRest(); rebuildSpineShift(spineProfile()); handle.dirty = true; aim = aimAtLiveLegs(); moved = poseChanged(aim); if (moved === null) { handle.invalidPoseFrames++; return; } } // aim offsets depend on the rest pose just captured.
      }
      const spine = spineProfile();
      if ((spine?.curve || null) !== handle.spineCurve) { rebuildSpineShift(spine); handle.dirty = true; } // A hunch applied (or changed) after attach reshapes the garment too.
      if (updateNeckShift()) handle.dirty = true; // Neck-only motion must invalidate the garment even if the legs are idle.
      const gpu = gpuSkinUsable(handle);
      // Only the authored GPU material can use the padded-rest-bounds replay optimization.
      // Foreign/CPU materials deform the position buffer itself, so they use exact live bounds.
      if (handle.mesh.userData.hobunjiPantsGpuBoundsSafe !== gpu) handle.mesh.userData.hobunjiPantsGpuBoundsSafe = gpu;
      if (gpu !== handle.gpuSkinActive) { // Switching paths: the position buffer holds rest vertices (GPU) or skinned ones (CPU), so redo this frame.
        handle.gpuSkinActive = gpu;
        handle.maskUniforms.uPantsGpuSkin.value = gpu ? 1 : 0;
        handle.uploadedBaseVersion = -1;
        handle.dirty = true;
      }
      if (handle.footW) { // A foot can turn while the legs hold still; the bound hem must follow it.
        const sig = handle.footSig ||= new Float32Array(8);
        let k = 0, changed = false;
        for (const calf of [handle.nodes?.leftCalf, handle.nodes?.rightCalf]) {
          const q = calf?.children?.find?.(child => /_foot$/.test(child.name))?.quaternion;
          for (const value of q ? [q.x, q.y, q.z, q.w] : [0, 0, 0, 1]) { if (Math.abs(sig[k] - value) > POSE_EPSILON) { sig[k] = value; changed = true; } k++; }
        }
        if (changed) moved = true;
      }
      if (!moved && !handle.dirty) return;
      lastPoseComponents.set(poseComponents); // Record precisely the pose used for this GPU/CPU skin update.
      hasLastPose = true;
      handle.dirty = false;
      const transforms = handle.scratch.transforms; // Channel order is Core.WEIGHT_CHANNELS: belt, leftThigh, leftCalf, rightThigh, rightCalf.
      transforms[0] = null; // Rigid relative to the legs; the separate portrait shift carries the waistband through neck/spine deformation.
      transforms[1] = boneTransform('left', 'hip', 'knee', aim);
      transforms[2] = boneTransform('left', 'knee', 'ankle', aim);
      transforms[3] = boneTransform('right', 'hip', 'knee', aim);
      transforms[4] = boneTransform('right', 'knee', 'ankle', aim);
      if (handle.footW) updateFootTurns(handle, transforms); // Inflated hems: the foot's own turn at the ankle.
      const position = handle.geometry.getAttribute('position');
      if (gpu) { // The vertex shader skins: only the bone and ring uniforms change per pose, the vertex buffer holds the rest grid.
        if (handle.uploadedBaseVersion !== handle.baseVersion) {
          position.array.set(handle.basePositions);
          position.needsUpdate = true;
          // Returning from CPU mode replaces skinned vertices with rest vertices; neither
          // the old CPU box nor the previous rest box may be reused by the x-ray scissor.
          handle.geometry.boundingBox = null;
          handle.geometry.boundingSphere = null;
          handle.uploadedBaseVersion = handle.baseVersion;
        }
        writeGpuSkinUniforms(handle, transforms, aim);
        return;
      }
      let skinBase = handle.basePositions;
      if (handle.footW && handle.footTurns) { // CPU parity for the inflated hem's foot turn.
        const turned = handle.footTurnBase && handle.footTurnBase.length === skinBase.length ? handle.footTurnBase : (handle.footTurnBase = new Float32Array(skinBase.length)), v3 = new Float32Array(3);
        for (let i = 0; i < skinBase.length / 3; i++) { footTurnVertex(handle, i, skinBase[i * 3], skinBase[i * 3 + 1], skinBase[i * 3 + 2], v3); turned[i * 3] = v3[0]; turned[i * 3 + 1] = v3[1]; turned[i * 3 + 2] = v3[2]; }
        skinBase = turned;
      }
      Core.skinWeightedPositions(skinBase, handle.weights, transforms, position.array);
      // The ring around the pole: slide each ankle ring's centre onto its 3D bone axis (closest point on the knee->ankle line) and
      // carry the rest of the ring, and the garment around it, along rigidly so the ring keeps its shape.
      const out = position.array;
      if (handle.footRingShifts) for (const shift of handle.footRingShifts) shift.x = shift.y = shift.z = 0;
      for (const side of ['left', 'right']) {
        const ring = handle.rings?.[side];
        if (!ring) continue;
        const shift = handle.scratch.ringShift, sm = ring.anchor, stride = SEGMENTS + 1;
        let ax, ay, az;
        if (handle.footW && handle.footTurns) { // Inflated hems: the anchor on the un-turned skin (see skinVertexInto), with the earlier ring's shift.
          const c3 = handle.footRingScratch ||= new Float32Array(3), done = side === 'left' ? 0 : 1, shifts = handle.footRingShifts ||= [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }];
          ax = ay = az = 0;
          for (let k = 0; k < 4; k++) {
            const right = k & 1, below = k >> 1, weight = (right ? sm.fx : 1 - sm.fx) * (below ? sm.fy : 1 - sm.fy);
            skinVertexInto(handle, transforms, sm.i + right + below * stride, c3, shifts, done);
            ax += c3[0] * weight; ay += c3[1] * weight; az += c3[2] * weight;
          }
        } else {
          const a = sm.i * 3, b = (sm.i + 1) * 3, c = (sm.i + stride) * 3, d = (sm.i + stride + 1) * 3;
          const px = out[a] + (out[b] - out[a]) * sm.fx, qx = out[c] + (out[d] - out[c]) * sm.fx;
          const py = out[a + 1] + (out[b + 1] - out[a + 1]) * sm.fx, qy = out[c + 1] + (out[d + 1] - out[c + 1]) * sm.fx;
          const pz = out[a + 2] + (out[b + 2] - out[a + 2]) * sm.fx, qz = out[c + 2] + (out[d + 2] - out[c + 2]) * sm.fx;
          ax = px + (qx - px) * sm.fy; ay = py + (qy - py) * sm.fy; az = pz + (qz - pz) * sm.fy; // Where the bone crosses the spline, on the skinned garment.
        }
        if (!Core.offsetOntoAxis(ax, ay, az, aim[side].knee, aim[side].ankle, shift)) continue;
        const dx = shift.x, dy = shift.y, dz = shift.z;
        if (handle.footRingShifts) Object.assign(handle.footRingShifts[side === 'left' ? 0 : 1], { x: dx, y: dy, z: dz }); // For the right ring's anchor.
        const influence = ring.influence;
        for (let i = 0; i < influence.length; i++) {
          const k = influence[i];
          if (k === 0) continue;
          out[i * 3] += dx * k; out[i * 3 + 1] += dy * k; out[i * 3 + 2] += dz * k;
        }
      }
      if (handle.spineShift) for (let i = 0; i < out.length; i++) out[i] += handle.spineShift[i]; // Carried by the portrait's spine curve (see rebuildSpineShift).
      if (handle.showSplines) updateDebugSplines();
      position.needsUpdate = true; // frustumCulled is off, so no per-frame bounding-sphere work.
      // CPU fallback moves vertex positions. Invalidate on a real pose change only;
      // the x-ray scissor recomputes exact live bounds lazily if this garment is visible.
      handle.geometry.boundingBox = null;
      handle.geometry.boundingSphere = null;
      if (handle.mesh.userData?.hobunjiPantsLitNormals) handle.geometry.computeVertexNormals(); // Lit ghoul trousers need current surface normals after each actual pose change, never per idle frame.
    };

    // Diagnostics: how exactly the garment's bones land on the live 3D bones this frame (depth-corrected, roll-amplified).
    handle.alignmentReport = () => {
      if (!handle.restCaptured && !handle.captureRest()) return {};
      const aim = aimAtLiveLegs();
      if (!localJointsUsable(aim, handle.localPoseLimit)) return {};
      const distance = (p, q) => Math.hypot(p.x - q.x, p.y - q.y, (p.z || 0) - (q.z || 0));
      const through = (t, p) => ({ x: t.m[0] * p.x + t.m[1] * p.y + t.m[2] * p.z + t.tx, y: t.m[3] * p.x + t.m[4] * p.y + t.m[5] * p.z + t.ty, z: t.m[6] * p.x + t.m[7] * p.y + t.m[8] * p.z + t.tz });
      const report = {};
      for (const side of ['left', 'right']) {
        const l = aim[side], f = handle.bones2D[side];
        const thigh = boneTransform(side, 'hip', 'knee', aim);
        const calf = boneTransform(side, 'knee', 'ankle', aim);
        report[side] = {
          length2D: { thigh: distance(f.hip, f.knee), calf: distance(f.knee, f.ankle) },
          length3D: { thigh: distance(l.hip, l.knee), calf: distance(l.knee, l.ankle) },
          stretch: { thigh: thigh.stretch, calf: calf.stretch },
          kneeMidpointError3D: distance(l.knee, Core.kneeAtMidpoint(l.hip, l.ankle)),
          hipError: distance(through(thigh, f.hip), l.hip),
          kneeErrorThigh: distance(through(thigh, f.knee), l.knee),
          kneeErrorCalf: distance(through(calf, f.knee), l.knee),
          ankleError: distance(through(calf, f.ankle), l.ankle),
          live3D: { hip: { ...l.hip }, knee: { ...l.knee }, ankle: { ...l.ankle } },
          rest2D: { hip: { ...f.hip }, knee: { ...f.knee }, ankle: { ...f.ankle } },
        };
      }
      return report;
    };

    handle.dispose = () => {
      if (handle.disposed) return;
      handle.disposed = true;
      legHandle.setPantsFootOcclusion?.(null,handle); // Old garments cannot unbind replacements.
      handle.restorePriorityColor?.();
      handles.delete(handle);
      if (legHandle.pants === handle) { legHandle.pants = null; legHandle.setFootDepthPush?.(0); } // Removing the garment also removes its render-only foot displacement.
      handle.mesh?.parent?.remove?.(handle.mesh);
      handle.restoreRearPriorityColor?.();
      handle.rearMesh?.parent?.remove?.(handle.rearMesh);
      handle.rearMaterial?.dispose?.();
      handle.geometry?.dispose?.();
      handle.material?.dispose?.();
      handle.texture?.dispose?.();
      handle.maskTexture?.dispose?.();
      if (handle.debugLines) for (const entry of Object.values(handle.debugLines)) {
        entry.line.parent?.remove?.(entry.line); entry.points.parent?.remove?.(entry.points);
        entry.lineGeometry.dispose?.(); entry.pointGeometry.dispose?.(); entry.line.material.dispose?.(); entry.points.material.dispose?.();
      }
      handle.debugLines = null;
      handle.mesh = null;
    };

    handle.model.updateMatrixWorld?.(true);
    const worldElements = handle.model.matrixWorld.elements;
    handle.depthBiasBase = footLift * Math.hypot(worldElements[0], worldElements[1], worldElements[2]); // How far the feet protrude toward the camera, in world units.
    handle.maskUniforms.uPantsDepthBias.value = handle.depthBiasBase; // Stored feet-covering distance (scoped limits can lower it); drives the feet's depth push, not the garment.
    if (!handle.captureRest()) { handle.dispose(); return null; } // Never bind a new garment to an invalid stance.
    applyFootDepthBias();
    handle.baseOriginal = new Float32Array(handle.basePositions); // The art as the portrait places it, before the alignment below (which is redone whenever the rest stance changes).
    let fitPlane = plane; // Cached live portrait used only during neutral refits; resolve a replacement if detached.
    // Opt-in lab depth (camera-geometry-lab quilt inflation): a per-vertex offset along the rest plane's depth axis,
    // added to the rest grid BEFORE skinning so it rides the bones. Applied as a delta, re-applied after every
    // realignment (which restarts from baseOriginal); null leaves the garment exactly as authored.
    handle.depthOffsets = null;
    handle.depthApplied = null;
    const writeDepth = next => {
      const base = handle.basePositions, prev = handle.depthApplied;
      for (let i = 0, n = base.length / 3; i < n; i++) base[i * 3 + 2] += (next ? next[i] : 0) - (prev ? prev[i] : 0);
      handle.depthApplied = next;
    };
    handle.setDepthOffsets = offsets => {
      const next = offsets ? Float32Array.from(offsets) : null;
      if (next && next.length !== handle.basePositions.length / 3) return false;
      handle.depthOffsets = next;
      if (!handle.restCaptured) return true; // alignToRest applies it once the rest stance exists.
      writeDepth(next);
      const rest = handle.geometry.getAttribute('position');
      rest.array.set(handle.basePositions);
      rest.needsUpdate = true;
      handle.geometry.boundingBox = null;
      handle.geometry.boundingSphere = null;
      handle.baseVersion = (handle.baseVersion || 0) + 1; // GPU path re-uploads the rest grid.
      handle.dirty = true;
      return true;
    };
    handle.alignToRest = () => {
      const SEGMENTS = handle.segments;
      handle.basePositions.set(handle.baseOriginal);
      handle.depthApplied = null;
      // Initial alignment (purely 2D): each leg is a quad whose top is the beltline and whose bottom is its leg opening. The belt
      // stays exactly where the portrait puts it and the opening (ankle spline, shape and width intact) is moved onto the 3D ankle
      // at rest; everything in between is carried proportionally down the quad, so the pants stretch or compress to fit the leg.
      {
        const stride = SEGMENTS + 1, base = handle.basePositions;
        const sortedByX = points => [...points].sort((p, q) => p.x - q.x);
        const yAt = (points, u) => { // Piecewise-linear y of an x-sorted polyline, clamped at its ends.
          if (u <= points[0].x) return points[0].y;
          for (let i = 1; i < points.length; i++) if (u <= points[i].x) { const t = (u - points[i - 1].x) / Math.max(1e-9, points[i].x - points[i - 1].x); return points[i - 1].y + (points[i].y - points[i - 1].y) * t; }
          return points[points.length - 1].y;
        };
        const belt = sortedByX(garment.pantsBeltSpline);
        const sides = ['left', 'right'].map(side => {
          const ring = handle.rings?.[side], anchor = ring?.anchor;
          if (!anchor) return null;
          // Where the opening sits ALONG the bone: the art's bone may run past its opening (shin below the hem), and the 3D leg is
          // treated the same way, so the opening lands at the same fraction of the 3D bone rather than on its end.
          const bone = Core.normalizeLegBones(garment.legBones)[side], bx = bone.ankle.x - bone.knee.x, by = bone.ankle.y - bone.knee.y;
          const along = Math.max(0, Math.min(1, ((ring.crossing.x - bone.knee.x) * bx + (ring.crossing.y - bone.knee.y) * by) / Math.max(1e-9, bx * bx + by * by)));
          const knee3 = handle.rest[side].knee, ankle3 = handle.rest[side].ankle;
          const rest = { x: knee3.x + (ankle3.x - knee3.x) * along, y: knee3.y + (ankle3.y - knee3.y) * along };
          const at = k => { const i = anchor.i * 3 + k, j = (anchor.i + 1) * 3 + k, m = (anchor.i + stride) * 3 + k, n = (anchor.i + stride + 1) * 3 + k; const top = base[i] + (base[j] - base[i]) * anchor.fx, bottom = base[m] + (base[n] - base[m]) * anchor.fx; return top + (bottom - top) * anchor.fy; };
          return { opening: sortedByX(garment.legOpenings[side]), dx: rest.x - at(0), dy: rest.y - at(1) };
        });
        if (sides[0] && sides[1]) {
          const smooth = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
          // The seam between the legs lies strictly between the two openings, so each opening moves with its own leg alone and
          // keeps its shape (blending the legs across an opening would shear it).
          const leftInner = Math.max(...sides[0].opening.map(p => p.x)), rightInner = Math.min(...sides[1].opening.map(p => p.x));
          const seam0 = rightInner > leftInner + 1e-3 ? leftInner : (leftInner + rightInner) / 2 - 0.01, seam1 = rightInner > leftInner + 1e-3 ? rightInner : (leftInner + rightInner) / 2 + 0.01;
          // Runs for every grid vertex and, while the legs group keeps moving, every frame: no per-vertex array or closure allocations.
          const displacement = [0, 0];
          const displace = (u, v) => {
            const leftShare = 1 - smooth(seam0, seam1, u);
            const top = yAt(belt, u);
            let dx = 0, dy = 0;
            for (let index = 0; index < sides.length; index++) {
              const side = sides[index];
              const t = Math.max(0, Math.min(1, (v - top) / Math.max(1e-3, yAt(side.opening, u) - top)));
              const share = index === 0 ? leftShare : 1 - leftShare;
              dx += side.dx * t * share; dy += side.dy * t * share;
            }
            displacement[0] = dx; displacement[1] = dy;
            return displacement; // Shared scratch pair: read immediately by the caller below.
          };
          // Fold the bound check into the existing neutral warp, not the per-frame skin.
          let safe = true;
          for (let row = 0, i = 0; row <= SEGMENTS && safe; row++) {
            for (let col = 0; col <= SEGMENTS; col++, i++) {
              const moved = displace(col / SEGMENTS, row / SEGMENTS), dx = moved[0], dy = moved[1];
              base[i * 3] += dx; base[i * 3 + 1] += dy;
              if (!(Math.abs(base[i * 3]) <= handle.localPoseLimit && Math.abs(base[i * 3 + 1]) <= handle.localPoseLimit)) { safe = false; break; }
            }
          }
          if (!safe) { base.set(handle.baseOriginal); handle.invalidRestSamples++; }
        }
        for (const side of ['left', 'right']) for (const joint of ['hip', 'knee', 'ankle']) { const r = handle.rest[side][joint]; handle.bones2D[side][joint] = { x: r.x, y: r.y, z: r.z }; } // The 2D bones now lie on the 3D rest bones.
      }
      // Independent neutral fits: exact horizontal waist edges and independent foot-local X widths.
      const measuredBounds = authoredWaist ? null : legHandle.getTorsoBeltBounds?.(); // Isolated base art is only a fallback for missing profiles.
      const bounds = authoredBounds || measuredBounds || (torsoFit && { left: torsoFit.center - torsoFit.width / 2, right: torsoFit.center + torsoFit.width / 2 });
      const beltSamples = handle.splineSpec.belt.samples;
      let waistTarget = null;
      if (bounds) {
        // The original plane can be replaced by a wardrobe/rig rebuild. A detached
        // mesh's world matrix is not in the current avatar's coordinate system.
        let ancestor = fitPlane;
        while (ancestor && ancestor !== handle.model) ancestor = ancestor.parent;
        if (!ancestor) {
          const candidate = findPortraitPlane(handle.model); // No hierarchy scan unless the cached portrait was actually detached.
          const face = String(candidate?.userData?.hobunjiPlaneFace || '').toLowerCase();
          const name = String(candidate?.name || '');
          if (candidate && (face === 'front' || /front.*plane|plane.*front/i.test(name) || (name && name === fitPlane.name))) fitPlane = candidate;
          else ancestor = null;
          if (fitPlane === candidate) ancestor = handle.model;
        }
        const livePlane = ancestor ? fitPlane : null;
        if (livePlane) {
          livePlane.updateWorldMatrix?.(true, false); // Updates the current avatar ancestors as well.
          const dimensions = portraitDimensions(handle.model, livePlane);
          const toX = x => {
            const p = new THREE.Vector3((portraitsFlipped() ? .5 - x : x - .5) * dimensions.width, 0, PANTS_REST_PLANE_Z);
            livePlane.localToWorld(p); handle.model.worldToLocal(p); return p.x;
          };
          const x1 = toX(bounds.left), x2 = toX(bounds.right);
          if (Math.abs(x1) <= handle.localPoseLimit && Math.abs(x2) <= handle.localPoseLimit) {
            const target = { left: Math.min(x1, x2), right: Math.max(x1, x2) };
            if (Core.fitWaistSpanX(handle.basePositions, SEGMENTS, beltSamples, target, handle.waistWidthInfluence, handle.localPoseLimit)) waistTarget = target;
            else handle.invalidWaistSamples++;
          } else handle.invalidWaistSamples++;
        } else handle.invalidWaistSamples++;
      }
      handle.openingWidthScale = fitCuffs ? legHandle.getFootWidthScaleX?.() ?? openingWidthRatioForFeet() : openingWidthRatioForFeet();
      handle.fitAnatomyRevision = legHandle.anatomyRevision?.() ?? null;
      let footTargets = null;
      if (fitCuffs && legHandle.getFootWidthX) {
        // Neutral leg-root X expressed in garment-model units; no animated foot world AABB.
        const frame = legHandle.getRestStance ? restScratch.frame : null; // Already captured by the same neutral bind; avoid a second matrix traversal.
        const unit = frame ? Math.hypot(frame[0], frame[3], frame[6]) : 1;
        const mirrored = portraitsFlipped();
        footTargets = { left: legHandle.getFootWidthX(mirrored ? 'right' : 'left') * unit, right: legHandle.getFootWidthX(mirrored ? 'left' : 'right') * unit };
      }
      const validFootTarget = width => width > 0 && width <= handle.localPoseLimit; // Invalid measurements cannot enter the coupled fit.
      if (footTargets) {
        for (const side of LEG_SIDES) if (!validFootTarget(footTargets[side])) {
          if (footTargets[side] > handle.localPoseLimit || !Number.isFinite(footTargets[side])) handle.invalidCuffSamples++;
          footTargets[side] = 0; // Keep an independently usable opposite foot.
        }
        if (!footTargets.left && !footTargets.right) footTargets = null;
      }
      const cuffTarget = footTargets || handle.openingWidthScale;
      const wantsCuffFit = typeof cuffTarget === 'object' || Math.abs(cuffTarget - 1) > 1e-8;
      if (wantsCuffFit && !Core.stretchLegOpeningSpans(handle.basePositions, SEGMENTS, handle.rings, handle.splineSpec, cuffTarget, handle.localPoseLimit)) handle.invalidCuffSamples++;
      if (fitCuffs && pantsInflate()) fitHems(legHandle.getRestStance ? Math.hypot(restScratch.frame[0], restScratch.frame[3], restScratch.frame[6]) : 1, portraitsFlipped()); // Inflated hems wrap the feet.
      const sampledWidth = samples => {
        if (!samples?.length) return null;
        const xs = samples.map(sample => Core.sampleGridX(handle.basePositions, SEGMENTS, sample));
        return Math.max(...xs) - Math.min(...xs);
      };
      handle.measuredFit = { waistSource: authoredWaist ? 'authored' : waistTarget ? (measuredBounds ? 'isolated-torso-lower-edge' : 'composite-fallback') : autoSeed ? 'automatic-seed' : 'generic-fallback', waistTarget: waistTarget && waistTarget.right - waistTarget.left, waistActual: sampledWidth(beltSamples), footTargets, cuffs: { left: sampledWidth(handle.splineSpec.leftAnkle.samples), right: sampledWidth(handle.splineSpec.rightAnkle.samples) } };
      if (handle.depthOffsets) writeDepth(handle.depthOffsets);
      const restPosition = handle.geometry.getAttribute('position'); // CPU/debug preview also sees the latest rest hem immediately.
      restPosition.array.set(handle.basePositions);
      restPosition.needsUpdate = true;
      // The x-ray scissor uses these cached geometric bounds. Refit only on a real rig-rest
      // realignment, not every animated frame, so replay bounds never use obsolete cuffs.
      handle.geometry.boundingBox = null;
      handle.geometry.boundingSphere = null;
      handle.baseVersion = (handle.baseVersion || 0) + 1; // The GPU path re-uploads the rest grid once per realignment, not per frame.

    };
    handle.alignToRest();
    handles.add(handle);
    handle.readyPromise = handle.setAppearance({}); // Hostile builders wait for the garment before applying ghost or mine-light materials.
    if (overlayMask) Promise.resolve(overlayMask).then(canvas => { if (!handle.disposed && !handle.maskRevision) handle.setOverlayMask(canvas); }).catch(() => {}); // Later wardrobe mask generations take priority.
    return handle;
  }

  // Coverage mask of the layers that must stay in front of the pants (arm clothing / overwear, pauldrons, hoods): the portrait
  // is rendered again without them and the pixels that differ are the mask. `fullCanvas` is the portrait as already
  // rendered for this avatar; `renderOptions` must match the options it was rendered with. Resolves null when the profile
  // wears none of those layers.
  async function buildOverlayMask(fullCanvas, profile, renderOptions = {}) {
    const preview = global.NpcAvatarPreview;
    const worn = group => !!group && (group.layers?.length || (group.id && group.id !== 'none'));
    if (!fullCanvas || !profile || !preview?.renderProfileToCanvas || !(worn(profile.armCosmetic) || worn(profile.torsoCosmetic) || worn(profile.pauldron) || worn(profile.hood))) return null;
    const width = fullCanvas.width, height = fullCanvas.height;
    const stripped = document.createElement('canvas');
    stripped.width = width;
    stripped.height = height;
    await preview.renderProfileToCanvas(stripped, { ...profile, armCosmetic: null, torsoCosmetic: null, pauldron: null, hood: null }, renderOptions);
    const full = fullCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, width, height).data;
    const base = stripped.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, width, height).data;
    const mask = document.createElement('canvas');
    mask.width = width;
    mask.height = height;
    const context = mask.getContext('2d');
    const out = context.createImageData(width, height);
    const firstRow = Math.floor(height * 0.35); // Pants never reach the head; ignore expression/hair differences up there.
    let covered = 0;
    for (let y = firstRow; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const delta = Math.abs(full[i] - base[i]) + Math.abs(full[i + 1] - base[i + 1]) + Math.abs(full[i + 2] - base[i + 2]) + Math.abs(full[i + 3] - base[i + 3]);
        if (delta > 24) { out.data[i + 3] = 255; covered++; }
      }
    }
    if (!covered) return null;
    context.putImageData(out, 0, 0);
    return mask;
  }

  // Attach pants to an avatar AND hook them into its procedural legs handle, so every existing place that ticks or
  // disposes the legs (NPC walkers, player, ragdoll playback, scene teardown) drives the garment without any other change:
  // legs.update() also updates the pants, legs.dispose() also disposes them.
  function attachToLegs(THREE, legs, options = {}) {
    if (!legs || (legs.pants && !legs.pants.disposed)) return legs?.pants || null;
    const pants = attach(THREE, { ...options, legHandle: legs });
    if (!pants) return null;
    legs.pants = pants;
    pants.presentationAppearance = options.appearance; // Compare only the visible dye/weave inputs, not renderer-internal identity fields.
    if (!boundLegHandles.has(legs)) {
      const originalUpdate = legs.update, originalDispose = legs.dispose; // Preserve the native rig lifecycle exactly once.
      boundLegHandles.add(legs);
      legs.update = function updateWithPants(...args) {
        const result = typeof originalUpdate === 'function' ? originalUpdate.apply(this, args) : undefined;
        legs.pants?.update();
        return result;
      };
      legs.dispose = function disposeWithPants(...args) {
        legs.pants?.dispose();
        legs.pants = null;
        return typeof originalDispose === 'function' ? originalDispose.apply(this, args) : undefined;
      };
    }
    return pants;
  }

  // Wardrobe edits run outside the animation tick. Reuse compatible geometry and dispose obsolete garments.
  function syncPresentation(THREE, legs, presentation, options = {}) {
    if (!legs) return null;
    const prior = legs.pants; // Current garment is the only owner of its geometry and async render token.
    if (!presentation || prior?.disposed || prior?.garmentId !== presentation.garmentId) {
      prior?.dispose();
      legs.pants = null;
      if (!presentation) return null;
      return attachToLegs(THREE, legs, { ...options, garmentId: presentation.garmentId, appearance: presentation.appearance });
    }
    if (!prior) return attachToLegs(THREE, legs, { ...options, garmentId: presentation.garmentId, appearance: presentation.appearance });
    const next = presentation.appearance; // Only change the texture when appearance actually changes.
    if (JSON.stringify(prior.presentationAppearance) !== JSON.stringify(next)) {
      prior.presentationAppearance = next;
      prior.readyPromise = prior.setAppearance(next);
    }
    const maskRevision = (prior.maskRevision || 0) + 1; // Prevent older wardrobe masks from overwriting newer ones.
    prior.maskRevision = maskRevision;
    if (options.overlayMask) Promise.resolve(options.overlayMask).then(mask => {
      if (!prior.disposed && legs.pants === prior && prior.maskRevision === maskRevision) prior.setOverlayMask(mask);
    }).catch(() => {});
    return prior;
  }

  // Dye/weave inputs for one worn garment. Player: the equipped gear item. NPC: the PANTS body color its record's appliedDyes produce.
  function appearanceFromItem(item) {
    if (!item) return {};
    return { primaryHex: item.colorA?.hex || null, secondaryHex: item.colorB?.hex || item.colorA?.hex || null, patternHex: item.colorC?.hex || '#ffffff', weaving: item.weaving || null };
  }
  function appearanceFromBodyColors(bodyColors) {
    const primary = bodyColors?.PANTS?.hex || null;
    const secondary = bodyColors?.PANTS_B?.hex || primary;
    return { primaryHex: primary, secondaryHex: secondary, patternHex: bodyColors?.PANTS_C?.hex || '#ffffff', weaving: null };
  }

  // Lookup for explicitly authored or physically equipped garments. Visual-only defaults are resolved separately.
  function garmentForCosmetics(cosmetics) {
    return (Array.isArray(cosmetics) ? cosmetics : []).find(id => !!rigConfig().garments?.[id]) || null;
  }

  // Resolve visual clothing without writing to equipped cosmetics, wardrobe records or inventory.
  function canWearPants(speciesId, gender, garmentId = DEFAULT_GARMENT_ID) {
    return !!normalizeSpecies(speciesId) && !isPantlessSpecies(speciesId) && !!rigConfig().garments?.[garmentId] && !!resolveCharacter(speciesId, gender);
  }

  function allowsDefaultPants(speciesId, gender) {
    return !NO_DEFAULT_PANTS.has(normalizeSpecies(speciesId)) && canWearPants(speciesId, gender);
  }

  function resolvePresentation({ speciesId, gender, item, cosmetics, bodyColors, noPants = false } = {}) {
    const wornItem = item?.archived !== true ? item : null; // Archived clothing is not a physical wearer.
    const garmentId = wornItem ? (wornItem.baseCosmeticId || wornItem.cosmeticId) : garmentForCosmetics(cosmetics); // Woven instances resolve through their authored base; archived articles are not worn.
    if (garmentId && canWearPants(speciesId, gender, garmentId)) {
      return { garmentId, appearance: { ...(wornItem ? appearanceFromItem(wornItem) : appearanceFromBodyColors(bodyColors)), cut: null }, fallback: false }; // Explicit cut:null: setAppearance merges, so a real garment must clear an earlier underwear cut.
    }
    if (noPants || !allowsDefaultPants(speciesId, gender)) return null;
    return { garmentId: DEFAULT_GARMENT_ID, appearance: DEFAULT_PANTS_APPEARANCE, fallback: true };
  }

  // Legacy equipment generator retained for hostile loot rolls; not the visual-only fallback.
  function ensureNpcPants(rec, { garmentId = DEFAULT_GARMENT_ID, isAnimal = false, preferSpeciesGarment = true } = {}) {
    if (!rec || isAnimal || rec.noPants === true || rec.kind === 'animal' || rec.avatarEditor || isPantlessSpecies(rec.appearance?.speciesId || rec.speciesId || rec.species)) return false;
    if (!Array.isArray(rec.equippedCosmetics)) rec.equippedCosmetics = [];
    if (garmentForCosmetics(rec.equippedCosmetics)) return false;
    if (preferSpeciesGarment && garmentId === DEFAULT_GARMENT_ID && String(rec.appearance?.speciesId || rec.speciesId || rec.species).toLowerCase().replace(/_/g, '-') === 'mao-ao'
        && String(rec.appearance?.gender || rec.gender).toLowerCase() === 'female') garmentId = 'layered_skirt';
    rec.equippedCosmetics = [...rec.equippedCosmetics, garmentId];
    if (!rec.appliedDyes || typeof rec.appliedDyes !== 'object') rec.appliedDyes = {};
    if (!rec.appliedDyes.PANTS) rec.appliedDyes.PANTS = rec.appliedDyes.CLOTH || NPC_DEFAULT_PANTS_DYE;
    return true;
  }

  global.PantsGarmentRenderer = Object.freeze({
    beginFootOcclusion, finishFootOcclusion,
    attach,
    attachToLegs,
    syncPresentation,
    buildOverlayMask,
    appearanceFromItem,
    appearanceFromBodyColors,
    ensureNpcPants,
    garmentForCosmetics,
    canWearPants,
    allowsDefaultPants,
    resolvePresentation,
    setGpuSkinning: enabled => { gpuSkinGlobal = enabled !== false; return gpuSkinGlobal; }, // Diagnostics/A-B: false forces every garment back onto the CPU skin.
    gpuSkinningEnabled: () => gpuSkinGlobal,
    liveHandles: () => [...handles], // Diagnostics: every garment currently attached (headless game checks read alignmentReport() from these).
    resolveCharacter,
    portraitPriorityFor, // Shared policy exposed for diagnostics and regression fixtures.
    segmentsForBudget, // Shared runtime and standalone-tool density diagnostic.
    compactGarmentAlphaIndices, // Pure alpha-index regression entry.
    fitBeltToVisibleTorso, // Pure portrait-alpha fitting entry for the in-file mobile diagnostics and regression harness.
    portraitSourceCanvas, // Mobile and headless diagnostics for nested NPC canvas lookup.
    taperTorsoBeltPoint, // Geometry regression hook to prove the same alpha width adjustment does not change knees/ankles.
    posteriorPortraitYForAvatar: (THREE, avatarGroup, legGroup) => { const plane = findPortraitPlane(avatarGroup), nodes = findLegNodes({ group: legGroup }); return plane && nodes ? posteriorPortraitY(THREE, avatarGroup, plane, nodes) : null; },
    hasRigFor: (speciesId, gender, garmentId = DEFAULT_GARMENT_ID) => !!(rigConfig().garments?.[garmentId] && resolveCharacter(speciesId, gender)),
    debugSnapshot: () => ({ live: handles.size, garments: Object.keys(rigConfig().garments || {}), characters: Object.keys(rigConfig().characters || {}), footDepthBias: [...handles].filter(h => !h.disposed).slice(0, 12).map(h => ({ name: h.name, ...h.getFootDepthBiasDebug?.(), neckTurnSamples: h.neckTurnSampleCount || 0, alphaDrawTriangles: h.alphaDrawTriangles ?? null, fullGridTriangles: 2 * h.segments * h.segments, portraitPriority: h.portraitPriority === true })), lastChange: 'Authored waistbands retain width and centre; missing waist values use automatic torso alpha fitting. Cuffs still fit the feet; waistband follows portrait neck rotation. Pants use roughly two default portraits worth of triangles; transparent cells are omitted from color and owner-foot stencil submissions.' }),
  });
})(window);
