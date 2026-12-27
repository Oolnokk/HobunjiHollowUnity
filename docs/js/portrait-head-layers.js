// Portrait head layers (window.PortraitHeadLayers): the player, townsfolk and other NPCs, and children.
//
// The head-scale bone's falloff reaches a little past the head, so with the whole portrait on one
// plane, resizing the head also pulled shoulders and clothes along. The same art is therefore an
// ordered stack:
//
//   ... back hair (head) < torso/arms/clothes (body) < face/hair/beard/hood/hat (head) < ...
//
//  * portrait-utils.js records its normal draw sequence as head/body runs (`recorder`) while it
//    paints the usual full composite. The composite stays the source for every measurement.
//  * png-plane-avatar.js puts the first body run on the ordinary skinned plane (which then has
//    no head-scale influence at all) and this module hangs one plane per remaining run on it.
//    Every plane has the portrait's full size, coordinates, grid and skeleton. Head runs use the
//    ordinary portrait skin, head-scale falloff included; body runs use it without head scale.
//
// Runs alternate, so level k relative to the first body run is head when odd, body when even.
// Every level rides the same torso-wrapped surface, one small step apart along the portrait
// normal, so the painted order always wins the depth test from both sides.
// A profile that was never marked (split two-card enemies, statues) keeps the single composite.
(function (global) {
  'use strict';
  if (global.PortraitHeadLayers) return;
  const STEP_BASE = 0.003, STEP_HEIGHT = 0.006; // Level spacing in world units / fraction of portrait height: above depth noise and grid sagitta, too small to read as parallax.
  const RENDER_ORDER = 2, RENDER_ORDER_STEP = 0.001; // Blended edges draw back to front, inside the portrait's existing slot.

  // ── Compositor side ─────────────────────────────────────────────

  // Flags a profile whose renders must record runs; `record` is its NPC record, if any. Call before the first render.
  function mark(profile, record) {
    global.PortraitYoungBody?.mark(profile, record); // Babies and toddlers also wear the shared young body.
    if (profile) profile.portraitHeadLayers = true;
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
    if (base < 0) return null; // Body only is usable: a severed head leaves its planes empty.
    return new Map(runs.map((run, index) => [index - base, run.canvas]));
  }

  // ── World side ──────────────────────────────────────────────────

  // Moves a portrait plane to another draw slot together with its head planes (sleeping, carried Burdens).
  function setRenderOrder(plane, order) {
    plane.renderOrder = order;
    for (const child of plane.children || []) {
      if (child.userData?.portraitHeadLayer != null) child.renderOrder = order + child.userData.portraitHeadLayer * RENDER_ORDER_STEP;
    }
  }

  // spec: { skinnedPlane, headScaleJoint, neckLocal, modelHeight, headCanvas,
  //         buildGeometry({ head, z }), makeTexture(canvas, face, options), makeMaterial(texture, name), drawVariant(target, source, options) }
  function attach(THREE, spec) {
    const { skinnedPlane, headScaleJoint } = spec;
    const step = STEP_BASE + STEP_HEIGHT * spec.modelHeight;
    const levels = new Map(); // level -> { mesh, faces: { front, back } }
    const api = { step, version: 0, meshes: [], headMesh: null, frontZ: step * 5 }; // frontZ: in front of every head level (hat overflow).

    // Head size and height offset live on the head-scale bone, but act on the head planes' vertices (not through skin
    // weights), so a head plane bends exactly like the body plane under it and the two can never cut through each other.
    function headTransform() {
      const base = headScaleJoint.userData?.hobunjiHeadOffsetBaseY;
      return { sx: headScaleJoint.scale.x, sy: headScaleJoint.scale.y, dy: Number.isFinite(base) ? headScaleJoint.position.y - base : 0 };
    }
    api.headTransform = headTransform;
    function refreshHead(level, entry) {
      const t = headTransform(), was = entry.transform;
      if (was && was.sx === t.sx && was.sy === t.sy && was.dy === t.dy) return;
      entry.transform = t;
      const next = spec.buildGeometry({ z: level * step, transform: t });
      for (const name of ['position', 'skinIndex', 'skinWeight']) {
        const attribute = entry.mesh.geometry.attributes[name];
        attribute.array.set(next.attributes[name].array);
        attribute.needsUpdate = true;
      }
      next.dispose();
    }

    function materialFor(level, face) {
      // Same names as the base plane: render passes recognise portrait faces by them.
      // Built with the base plane's texture: the shared PNG material only gets its solid-ink edge when it is created with art.
      const material = spec.makeMaterial([].concat(skinnedPlane.material)[0]?.map || null, `npc_avatar_skinned_${face}_material`);
      material.map = null; // Its own art comes with the first sync.
      material.skinning = true;
      material.visible = false; // Until this face has art at this level.
      material.userData.portraitLevel = level;
      return material;
    }
    function levelFor(level) {
      let entry = levels.get(level);
      if (entry) return entry;
      const head = level % 2 !== 0;
      const geometry = spec.buildGeometry({ z: level * step });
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
      mesh.bind(skinnedPlane.skeleton, skinnedPlane.bindMatrix);
      global.HobunjiPortraitTorsoWrap?.attachLayer?.(THREE, mesh, skinnedPlane, null);
      if (skinnedPlane.userData.isPngPlane) global.PngPlaneOutlineOccluder?.markPngPlane?.(mesh); // Outfit gained a level after the avatar was tagged.
      entry = { mesh, materials, textures: [null, null], shown: [false, false] }; // shown: has art; other systems may hide the material meanwhile.
      levels.set(level, entry);
      if (head) {
        const updateMatrixWorld = mesh.updateMatrixWorld;
        entry.refresh = () => refreshHead(level, entry);
        mesh.updateMatrixWorld = function (force) { entry.refresh(); updateMatrixWorld.call(this, force); }; // Cheap compare each frame; rebuilds only on change.
        entry.refresh();
      }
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
        if (!entry.shown[index]) { entry.shown[index] = material.visible = true; api.version++; }
      }
      for (const [level, entry] of levels) {
        if (canvases.has(level) || !entry.shown[index]) continue;
        entry.shown[index] = entry.materials[index].visible = false; // That piece was taken off.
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
      if (!(px >= 0 && py >= 0 && px < headWidth && py < headHeight && headAlpha[(py * headWidth + px) * 4 + 3] > 24)) return null;
      levels.get(1)?.refresh?.(); // A query can land between a size change and the next frame.
      return api.headMesh;
    };
    return api;
  }

  global.PortraitHeadLayers = Object.freeze({ mark, recorder, copy, levelsOf, setRenderOrder, attach });
})(typeof window === 'undefined' ? globalThis : window);
