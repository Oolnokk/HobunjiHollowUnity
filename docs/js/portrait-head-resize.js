// Head resize at portrait assembly (window.PortraitHeadResize): adults only (player, townsfolk and other NPCs).
//
// Head size is applied to the head ART (head, hair, hats, hoods, both arm sprites), never to the rig, so it cannot pull on
// shoulders or clothes:
//  * portrait-utils.js records its normal draw sequence as head/body runs (`recorder`) while it paints the usual full
//    composite. The composite stays the source for every measurement and for 2D portraits.
//  * This module flattens the runs back into the one portrait texture, with each head run sized and moved about the neck
//    pivot by whatever the head-scale bone holds. png-plane-avatar.js rigs that single plane with no head-scale skin weight.
//  * js/hat-overflow-plane.js shows head art that lands outside the square portrait.
// Children and unmarked profiles (split two-card enemies, statues) keep the ordinary scaled rig.
(function (global) {
  'use strict';
  if (global.PortraitHeadResize) return;

  // ── Compositor side ─────────────────────────────────────────────

  // Flags a profile whose renders must record runs; `record` is its NPC record, if any. Call before the first render.
  function mark(profile, record) {
    const child = !!record && !!global.PNGPlaneAvatar?.childScaleFor?.({ npcRecord: record }); // Children keep the scaled rig.
    if (profile) { if (child) delete profile.portraitHeadResize; else profile.portraitHeadResize = true; }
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
        const head = group !== 'body'; // 'arm' is sized with the head.
        const arm = group === 'arm';
        if (current && current.head === head && current.arm === arm) return ctx;
        const target = runCanvas(store, runs.length, canvas.width, canvas.height);
        target.hobunjiPortraitTarget = canvas; // Per-render lookups (arm clips) are keyed by the canvas being rendered.
        target.hobunjiBreathingRects = canvas.hobunjiBreathingRects; // Same list, so GPU breathing still finds the torso rect.
        ctx = target.getContext('2d', { willReadFrequently: true });
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, target.width, target.height);
        ctx.setTransform(transform);
        current = { head, arm, canvas: target };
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
      return { head: run.head, arm: run.arm, canvas };
    });
    return true;
  }

  // The recorded runs, or null when the canvas has no usable recording.
  function runsOf(canvas) {
    const runs = canvas?.hobunjiPortraitRuns;
    return runs?.some(run => !run.head) ? runs : null; // Body only is usable: a severed head leaves no head art.
  }

  // ── World side ──────────────────────────────────────────────────

  // spec: { skinnedPlane, headScaleJoint, neckLocal, modelWidth, modelHeight, headCanvas,
  //         paint(face, canvas, { silhouette }) — draws a flattened composite into that face's texture, onResize() }
  function attach(spec) {
    const { skinnedPlane, headScaleJoint, neckLocal, modelWidth, modelHeight } = spec;
    const scratch = [null, null]; // One reused composite per face.
    let front = null, back = null, silhouette = false, shown = null;
    const api = { version: 0, meshes: [] };

    function headTransform() {
      const base = headScaleJoint.userData?.hobunjiHeadOffsetBaseY;
      return { sx: headScaleJoint.scale.x, sy: headScaleJoint.scale.y, dy: Number.isFinite(base) ? headScaleJoint.position.y - base : 0 };
    }
    api.headTransform = headTransform;
    // The unsized head art (no arms or body) behind the texture now on screen; js/hat-overflow-plane.js cuts its
    // overflow from it, so the two always show the same animation frame.
    api.headArt = view => {
      const runs = view === 'behind' ? back : front;
      if (!runs) return null;
      const canvas = document.createElement('canvas');
      canvas.width = runs[0].canvas.width; canvas.height = runs[0].canvas.height;
      const ctx = canvas.getContext('2d');
      for (const run of runs) if (run.head && !run.arm) ctx.drawImage(run.canvas, 0, 0);
      return canvas;
    };

    function flatten(face, runs, t) {
      const width = runs[0].canvas.width, height = runs[0].canvas.height;
      const canvas = scratch[face] || (scratch[face] = document.createElement('canvas'));
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true }); // Painted into CPU-backed texture canvases; a GPU scratch would be read back.
      const pivotX = (neckLocal.x / modelWidth + .5) * width, pivotY = (.5 - neckLocal.y / modelHeight) * height;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, width, height);
      for (const run of runs) {
        if (run.head) ctx.setTransform(t.sx, 0, 0, t.sy, pivotX * (1 - t.sx), pivotY * (1 - t.sy) - t.dy / modelHeight * height);
        else ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(run.canvas, 0, 0);
      }
      return canvas;
    }
    // `faces` limits the work to what changed: a blink or breath only redraws the front.
    function repaint(t, faces = { front: true, back: true }) {
      const resized = !shown || t.sx !== shown.sx || t.sy !== shown.sy || t.dy !== shown.dy;
      shown = t;
      const all = resized; // A new head size or offset moves the art on both faces.
      if (front && (all || faces.front)) spec.paint('front', flatten(0, front, t), {});
      if (back) { if (all || faces.back) spec.paint('back', flatten(1, back, t), {}); }
      else if (front && silhouette && (all || faces.back)) spec.paint('back', flatten(0, front, t), { silhouette: true });
      api.version++; // Carried proxies copy the art; tell them to rebuild.
      if (resized && (t.sx !== 1 || t.sy !== 1 || t.dy !== 0)) spec.onResize?.(); // Art that now leaves the square needs its overflow plane.
    }
    function refresh() {
      const t = headTransform();
      if (front && (t.sx !== shown.sx || t.sy !== shown.sy || t.dy !== shown.dy)) repaint(t);
    }
    api.refresh = refresh;
    // Repaints from canvases that carry runs; false leaves the current art (a caller painted without them).
    api.sync = (nextFront, nextBack, options = {}) => {
      const f = runsOf(nextFront), b = runsOf(nextBack);
      if (!f && !b) return false;
      if (f) front = f;
      if (b) { back = b; silhouette = false; }
      else if (options.silhouette) { back = null; silhouette = true; }
      repaint(headTransform(), { front: !!f, back: !!b || !!options.silhouette });
      return !!f;
    };
    // Cheap compare each frame; repaints only when the head bone's size or offset changed.
    const updateMatrixWorld = skinnedPlane.updateMatrixWorld;
    skinnedPlane.updateMatrixWorld = function (force) { refresh(); updateMatrixWorld.call(this, force); };

    // Landmarks painted on the bare head (eyes, mouth, face centre) move with the head art; all others stay with the body.
    let headAlpha = null, headWidth = 0, headHeight = 0;
    try {
      headWidth = spec.headCanvas?.width || 0; headHeight = spec.headCanvas?.height || 0;
      if (headWidth && headHeight) headAlpha = spec.headCanvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, headWidth, headHeight).data;
    } catch (_) { headAlpha = null; }
    api.isHeadPixel = (x, y, width, height) => {
      if (!headAlpha) return false;
      const px = Math.floor(x / width * headWidth), py = Math.floor(y / height * headHeight);
      return px >= 0 && py >= 0 && px < headWidth && py < headHeight && headAlpha[(py * headWidth + px) * 4 + 3] > 24;
    };
    return api;
  }

  global.PortraitHeadResize = Object.freeze({ mark, recorder, copy, runsOf, attach });
})(typeof window === 'undefined' ? globalThis : window);
