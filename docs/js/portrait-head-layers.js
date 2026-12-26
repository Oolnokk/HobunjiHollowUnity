// Portrait head layers (window.PortraitHeadLayers): babies, toddlers and children.
//
// An adult portrait is one composite PNG on one skinned plane, and the head-scale bone's
// falloff reaches a little past the head. A child's head is up to several times its body
// scale, so that falloff used to pull shoulders and clothes along with it and squash the
// lower edges of hoods and long beards. Children instead get the same art as an ordered stack:
//
//   ... back hair (head) < torso/arms/clothes (body) < face/hair/beard/hood/hat (head) < ...
//
//  * portrait-utils.js records its normal draw sequence as head/body runs (`recorder`) while it
//    paints the usual full composite. The composite stays the source for every measurement.
//  * png-plane-avatar.js puts the first body run on the ordinary skinned plane (which then has
//    no head-scale influence at all) and this module hangs one plane per remaining run on it.
//    Head runs scale rigidly with the head-scale bone and turn with the neck; body runs share
//    the body skin.
//
// Runs alternate, so level k relative to the first body run is head when odd, body when even.
// Every level rides the same torso-wrapped surface, one small step apart along the portrait
// normal, so the painted order always wins the depth test from both sides.
// Adults never get a recorder, a second plane or an extra bone.
(function (global) {
  'use strict';
  if (global.PortraitHeadLayers) return;
  const STEP_BASE = 0.003, STEP_HEIGHT = 0.006; // Level spacing in world units / fraction of portrait height: above depth noise and grid sagitta, too small to read as parallax.
  const RENDER_ORDER = 2, RENDER_ORDER_STEP = 0.001; // Blended edges draw back to front, inside the portrait's existing slot.

  // ── Compositor side ─────────────────────────────────────────────

  // Flags a profile whose renders must record runs. Renders of every other profile are unchanged.
  function mark(profile, record) {
    if (profile && record && global.PNGPlaneAvatar?.isChildAvatar?.({ npcRecord: record })) profile.portraitHeadLayers = true;
    return profile;
  }

  function storeFor(canvas) {
    return canvas.hobunjiPortraitRunStore || (canvas.hobunjiPortraitRunStore = []); // Reused scratch: a talking child repaints 12 times a second.
  }
  function runCanvas(store, index, width, height) {
    const canvas = store[index] || (store[index] = document.createElement('canvas'));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    return canvas;
  }

  function recorder(canvas, mainCtx) {
    const store = storeFor(canvas), runs = [];
    const transform = mainCtx.getTransform();
    let current = null, ctx = null;
    return {
      // Context that `group` art ('head' | 'body') must be painted into from here on.
      begin(group) {
        const head = group === 'head';
        if (current && current.head === head) return ctx;
        const target = runCanvas(store, runs.length, canvas.width, canvas.height);
        target.hobunjiPortraitTarget = canvas; // Per-render lookups (arm clips) are keyed by the canvas being rendered.
        target.hobunjiBreathingRects = canvas.hobunjiBreathingRects; // Same list, so GPU breathing still finds the torso rect.
        ctx = target.getContext('2d', { willReadFrequently: true });
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, target.width, target.height);
        ctx.setTransform(transform);
        current = { head, canvas: target };
        runs.push(current);
        return ctx;
      },
      // Flattens the runs into the ordinary composite and publishes them on the canvas.
      finish() {
        mainCtx.save();
        mainCtx.setTransform(1, 0, 0, 1, 0, 0);
        for (const run of runs) mainCtx.drawImage(run.canvas, 0, 0);
        mainCtx.restore();
        canvas.hobunjiPortraitRuns = runs;
        return mainCtx;
      },
    };
  }

  // Portrait pixels are staged on private canvases and copied to the live one; the runs go along.
  function copy(target, source) {
    const runs = source?.hobunjiPortraitRuns;
    if (!target) return false;
    if (!runs) { target.hobunjiPortraitRuns = null; return false; }
    if (runs === target.hobunjiPortraitRuns) return true;
    const store = storeFor(target);
    target.hobunjiPortraitRuns = runs.map((run, index) => {
      const canvas = runCanvas(store, index, run.canvas.width, run.canvas.height), ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(run.canvas, 0, 0);
      return { head: run.head, canvas };
    });
    return true;
  }

  // Runs keyed by level (first body run = 0), or null when the canvas has no usable recording.
  function levelsOf(canvas) {
    const runs = canvas?.hobunjiPortraitRuns, base = runs ? runs.findIndex(run => !run.head) : -1;
    if (base < 0 || !runs.some(run => run.head)) return null;
    return new Map(runs.map((run, index) => [index - base, run.canvas]));
  }

  // ── Fitting a much larger head onto a small body ────────────────
  // All in source pixel rows (down is positive). Scaling about the neck pivot is right for most art, but at a baby's
  // extreme ratios two things show: a skull painted to end above the pivot lifts off the body, and beards, tusks or hood
  // drapes painted below it would pass through the floor. Each face gets the smallest vertical remap that prevents that.
  const FIT_ALPHA = 48, NECK_HALF_WIDTH = .09, NECK_SOLID = .85, SEAM_OVERLAP = .03, DRAPE_FLOOR = .88;
  function rowExtent(canvases, x0, x1, solid = 0) { // solid: share of the span a row must fill (0 = any three pixels, so a stray fringe pixel is not an edge).
    let top = Infinity, bottom = -1;
    for (const canvas of canvases) {
      const { width, height } = canvas, data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, width, height).data;
      const from = Math.max(0, Math.floor(x0 * width)), to = Math.min(width, Math.ceil(x1 * width)), needed = Math.max(3, Math.round((to - from) * solid));
      for (let y = 0; y < height; y++) {
        let count = 0;
        for (let x = from; x < to && count < needed; x++) if (data[(y * width + x) * 4 + 3] > FIT_ALPHA) count++;
        if (count === needed) { top = Math.min(top, y); bottom = Math.max(bottom, y + 1); }
      }
    }
    return bottom < 0 ? null : { top, bottom };
  }
  // `pivot` {x, y} px, `scale` head size over body size, `floor` px row of the ground. mirrored: the canvas is flipped onto the plane.
  // Returns null (no change) or { rows, map(row) }, `rows` being the kinks the mesh grid must contain.
  function fitHead(levels, { width, pivot, scale, floor, mirrored = false }) {
    if (!levels || !(scale > 1)) return null;
    let head, neckHead, neckBody;
    try {
      const pick = odd => [...levels].filter(([level]) => (level % 2 !== 0) === odd).map(([, canvas]) => canvas);
      const cx = (mirrored ? width - pivot.x : pivot.x) / width;
      head = rowExtent(pick(true), 0, 1);
      neckHead = rowExtent(pick(true), cx - NECK_HALF_WIDTH, cx + NECK_HALF_WIDTH, NECK_SOLID);
      neckBody = rowExtent(pick(false), cx - NECK_HALF_WIDTH, cx + NECK_HALF_WIDTH, NECK_SOLID);
    } catch (_) { return null; } // Unreadable art: plain scaling.
    if (!head) return null;
    const drapeRoom = Math.max(0, (floor - pivot.y) * DRAPE_FLOOR), drape = Math.max(0, head.bottom - pivot.y) * scale;
    const drapeScale = drape > drapeRoom ? drapeRoom / drape : 1;
    const low = neckHead?.bottom, wanted = neckBody ? pivot.y + (neckBody.top + SEAM_OVERLAP * width - pivot.y) / scale : 0; // Row the skull must reach, before scaling.
    const seam = low < pivot.y && wanted > low ? { mid: (neckHead.top + low) / 2, low, to: Math.min(pivot.y, wanted) } : null;
    if (drapeScale === 1 && !seam) return null;
    return {
      rows: seam ? [seam.mid, seam.low, pivot.y] : [pivot.y],
      map(row) {
        if (row > pivot.y) return pivot.y + (row - pivot.y) * drapeScale;
        if (!seam || row <= seam.mid) return row;
        if (row <= seam.low) return seam.mid + (row - seam.mid) * (seam.to - seam.mid) / (seam.low - seam.mid);
        return seam.to + (row - seam.low) * (pivot.y - seam.to) / Math.max(1e-6, pivot.y - seam.low);
      },
    };
  }

  // ── World side ──────────────────────────────────────────────────

  // spec: { skinnedPlane, bones, headOffsetJoint, headScaleJoint, neckLocal, modelWidth, modelHeight, headCanvas, fits: { front, back },
  //         buildGeometry({ head, z, fits }), makeTexture(canvas, face, options), makeMaterial(texture, name), drawVariant(target, source, options) }
  function attach(THREE, spec) {
    const { skinnedPlane, headScaleJoint } = spec;
    const step = STEP_BASE + STEP_HEIGHT * spec.modelHeight;
    // Art below the neck pivot (beard, hood drape) scales with the head but does not swing with a head
    // turn, exactly like the adult blend. Sharing the vectors keeps both head bones one pose for every writer.
    const still = new THREE.Bone();
    still.name = `${headScaleJoint.name}_still`;
    for (const key of ['position', 'scale']) Object.defineProperty(still, key, { value: headScaleJoint[key], configurable: true, enumerable: true, writable: false });
    spec.headOffsetJoint.add(still);
    skinnedPlane.updateMatrixWorld(true); // The skeleton takes its bind pose from world matrices as it is constructed.
    const headSkeleton = new THREE.Skeleton([...spec.bones, still]);
    const levels = new Map(); // level -> { mesh, faces: { front, back } }
    const api = { step, version: 0, meshes: [], headMesh: null, frontZ: step * 5 }; // frontZ: in front of every head level (hat overflow).

    function materialFor(level, face) {
      // Same names as the base plane: render passes recognise portrait faces by them.
      const material = spec.makeMaterial(null, `npc_avatar_skinned_${face}_material`);
      material.skinning = true;
      material.visible = false; // Until this face has art at this level.
      material.userData.portraitLevel = level;
      return material;
    }
    function levelFor(level) {
      let entry = levels.get(level);
      if (entry) return entry;
      const head = level % 2 !== 0;
      const geometry = spec.buildGeometry({ head, z: level * step, fits: head ? spec.fits : null });
      const materials = [materialFor(level, 'front'), materialFor(level, 'back')];
      const mesh = new THREE.SkinnedMesh(geometry, materials);
      mesh.name = `${skinnedPlane.name}_${head ? 'head' : 'body'}_layer_${level}`;
      mesh.renderOrder = RENDER_ORDER + level * RENDER_ORDER_STEP;
      mesh.frustumCulled = false;
      mesh.raycast = function () {}; // Picking and hit tests keep using the base plane.
      mesh.userData.portraitHeadLayer = level;
      mesh.userData.noOutline = true; // Authored PNG ink only.
      mesh.userData.excludeFromAvatarBounds = true;
      geometry.boundingBox = new THREE.Box3(); // Empty, like the hat overflow plane: measurements come from the base plane.
      geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0);
      mesh.boundingBox = new THREE.Box3();
      mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0);
      skinnedPlane.add(mesh);
      mesh.bindMode = skinnedPlane.bindMode;
      mesh.updateMatrixWorld(true);
      if (head) mesh.bind(headSkeleton, skinnedPlane.bindMatrix); else mesh.bind(skinnedPlane.skeleton, skinnedPlane.bindMatrix);
      global.HobunjiPortraitTorsoWrap?.attachLayer?.(THREE, mesh, skinnedPlane, head ? { joint: headScaleJoint, x: spec.neckLocal.x, y: spec.neckLocal.y } : null);
      if (skinnedPlane.userData.isPngPlane) global.PngPlaneOutlineOccluder?.markPngPlane?.(mesh); // Outfit gained a level after the avatar was tagged.
      entry = { mesh, materials, textures: [null, null] };
      levels.set(level, entry);
      api.meshes.push(mesh);
      if (level === 1) api.headMesh = mesh;
      return entry;
    }
    function syncFace(index, canvases, options) {
      const face = index ? 'back' : 'front';
      for (const [level, canvas] of canvases) {
        if (level === 0) continue; // The base plane's own texture.
        const entry = levelFor(level), material = entry.materials[index];
        if (entry.textures[index]) { spec.drawVariant(entry.textures[index].image, canvas, options); entry.textures[index].needsUpdate = true; }
        else {
          entry.textures[index] = material.map = spec.makeTexture(canvas, face, options);
          material.needsUpdate = true;
        }
        if (!material.visible) { material.visible = true; api.version++; }
      }
      for (const [level, entry] of levels) {
        if (canvases.has(level) || !entry.materials[index].visible) continue;
        entry.materials[index].visible = false; // That piece was taken off.
        api.version++;
      }
    }
    // Repaints the faces whose canvases carry runs; the others keep what they show.
    api.sync = (front, back, options = {}) => {
      const frontLevels = levelsOf(front), backLevels = levelsOf(back);
      if (frontLevels) syncFace(0, frontLevels, {});
      if (backLevels) syncFace(1, backLevels, { flipX: true });
      else if (frontLevels && options.silhouette) syncFace(1, frontLevels, { blackSilhouette: true });
      return !!frontLevels;
    };

    // Landmarks painted on the bare head (eyes, mouth, face centre) follow the head plane; all others follow the body.
    let headAlpha = null, headWidth = 0, headHeight = 0;
    try {
      headWidth = spec.headCanvas?.width || 0; headHeight = spec.headCanvas?.height || 0;
      if (headWidth && headHeight) headAlpha = spec.headCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, headWidth, headHeight).data;
    } catch (_) { headAlpha = null; }
    api.meshForPixel = (x, y, width, height) => {
      if (!headAlpha || !api.headMesh) return null;
      const px = Math.floor(x / width * headWidth), py = Math.floor(y / height * headHeight);
      return px >= 0 && py >= 0 && px < headWidth && py < headHeight && headAlpha[(py * headWidth + px) * 4 + 3] > 24 ? api.headMesh : null;
    };
    return api;
  }

  global.PortraitHeadLayers = Object.freeze({ mark, recorder, copy, levelsOf, fitHead, attach });
})(typeof window === 'undefined' ? globalThis : window);
