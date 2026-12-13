(() => {
  'use strict';

  // Render scope 'portrait-backface-skip' (world-render-pipeline.js, order 700)
  // plus a 'frame' render hook of the same id (js/render-hooks.js, order 7000).
  //
  // Every character's PNG portrait (and an animal's body card) is a front/back
  // pair of single-sided planes. Whichever card faces away from the camera
  // draws no pixels: the GPU culls every triangle. The CPU still submits it in
  // each pass it belongs to (main + PNG depth replay), and a skinned card also
  // uploads its bone matrices. With many enemies on screen that is two wasted
  // draws per character per frame. The frame hook hides, for that frame only,
  // each card that is provably back-facing, so nothing that was drawn changes.
  //
  // Proof per card (checked when the card is scanned, twice a second; the hook
  // and overlay conditions again every frame):
  //   * mesh, single material with side FrontSide (back faces are GPU-culled);
  //   * flat bind-pose geometry in its local XY plane (a PlaneGeometry or the
  //     portrait skin grid), so the drawn side is the one cross(X, Y) points to,
  //     mirrored scales included;
  //   * no render-time hook that moves it (Omgurku lower cards, shoulder pets and
  //     bipedal monster cards turn themselves in onBeforeRender): only the stock
  //     no-op or the portrait outline-parity matrix capture is accepted;
  //   * not a shoulder-split overlay.
  // Per frame, on the pose the frame's passes draw, the card's world matrix
  // (and a skinned card's bones) is refreshed first. A rigid card is hidden when the eye is behind its plane (exact for a
  // flat plane). A skinned card bends, so it is skinned on the CPU and hidden
  // only when every triangle faces away (only tried when its bind plane does).
  //
  // Hidden cards are flagged userData.hobunjiDrawProxyHidden so Perception Mode
  // still draws them into its (two-sided) glow mask, as before.

  // Off by default: in a headless 16-enemy arena the exact skinned test cost
  // about as much CPU (~0.6 ms/frame) as the ~16 draws it removed; switch on in
  // Settings → Render optimizations to A/B on a device (perf log, 13 Dec 2026).
  let enabled = false;
  const RESCAN_MS = 500; // Portrait rebuilds (skinned replacement, cosmetics) are picked up within this.
  const RIGID_MARGIN = 0.02; // cos of the eye-to-plane angle; only guards float noise for a flat card.
  const SKIN_PREFILTER = 0; // A skinned card is only skinned on the CPU when its bind plane already faces away.
  const EDGE_ON = 1e-4; // A skinned triangle within this cos of edge-on counts as camera-facing.
  const MAX_FLATNESS = 0.02; // Bind-pose |z| extent relative to the plane's width/height.
  const NAME_PATTERN = /_(?:front|back)_plane$/;

  const cache = new WeakMap(); // root → { at, cards }
  const geometryFlat = new WeakMap(); // geometry → { start, count, corners: [x0,y0,x1,y1,zMid] | null }
  const hidden = [];
  const stats = { frames: 0, characters: 0, cards: 0, hidden: 0, enabled: true };
  let THREE = null, protoBefore = null, protoAfter = null, scratch = null;

  function ensureThree() {
    if (scratch) return true;
    THREE = window.THREE;
    if (!THREE?.Matrix4 || !THREE?.Vector3) return false;
    protoBefore = THREE.Object3D?.prototype?.onBeforeRender || null;
    protoAfter = THREE.Object3D?.prototype?.onAfterRender || null;
    scratch = { m: new THREE.Matrix4(), boneMats: new Float64Array(16 * 16), tri: new Float64Array(9) };
    return true;
  }

  // Bind-pose XY corners of a flat geometry whose every drawn triangle faces
  // local +Z, or null. The player's skin grid carries a reversed rear group
  // (drawn from behind); hostile cards restrict drawRange to the front group.
  // The draw range is part of the key: a later setDrawRange re-proves it.
  function flatCorners(geometry) {
    if (!geometry) return null;
    const range = geometry.drawRange || { start: 0, count: Infinity };
    const known = geometryFlat.get(geometry);
    if (known && known.start === range.start && known.count === range.count) return known.corners;
    let corners = null;
    const position = geometry.getAttribute?.('position');
    if (position && position.count >= 3) {
      if (!geometry.boundingBox) geometry.computeBoundingBox?.();
      const box = geometry.boundingBox;
      if (box) {
        const w = box.max.x - box.min.x, h = box.max.y - box.min.y, d = box.max.z - box.min.z;
        if (w > 0 && h > 0 && d <= MAX_FLATNESS * Math.max(w, h) && trianglesFaceFront(geometry, position, range)) {
          corners = [box.min.x, box.min.y, box.max.x, box.max.y, (box.min.z + box.max.z) / 2];
        }
      }
    }
    geometryFlat.set(geometry, { start: range.start, count: range.count, corners });
    return corners;
  }

  function trianglesFaceFront(geometry, position, range) {
    const index = geometry.index;
    const total = index ? index.count : position.count;
    const start = Math.max(0, range.start | 0), end = Math.min(total, start + (Number.isFinite(range.count) ? range.count : total));
    let faces = 0;
    for (let i = start; i + 2 < end; i += 3) {
      const a = index ? index.getX(i) : i, b = index ? index.getX(i + 1) : i + 1, c = index ? index.getX(i + 2) : i + 2;
      const ax = position.getX(a), ay = position.getY(a);
      const cross = (position.getX(b) - ax) * (position.getY(c) - ay) - (position.getX(c) - ax) * (position.getY(b) - ay);
      if (cross < 0) return false; // A rear-facing (or mirrored) triangle: the card is not single-sided toward +Z.
      if (cross > 0) faces++;
    }
    return faces > 0;
  }

  function isCard(object) {
    if (!object?.isMesh || object.isInstancedMesh || Array.isArray(object.material)) return false;
    const material = object.material, ud = object.userData || {};
    if (!material || material.side !== THREE.FrontSide) return false;
    if (!(NAME_PATTERN.test(object.name || '') || ud.hobunjiPlaneFace === 'front' || ud.hobunjiPlaneFace === 'back')) return false;
    if (!drawsAsIs(object)) return false;
    if (object.isSkinnedMesh && !skinnedCardOk(object)) return false;
    return !!flatCorners(object.geometry);
  }

  // Re-checked every frame as well: a hook or overlay flag can arrive between
  // scans (e.g. a temporary forced onBeforeRender).
  function drawsAsIs(object) {
    if (object.userData?.hobunjiShoulderSplitOverlay === true) return false;
    const before = object.onBeforeRender;
    const hookOk = !before || before === protoBefore || object.__hobunjiXrayBoundParity?.hook === before; // Parity hook installed first: it only records/locks matrices.
    return hookOk && (!object.onAfterRender || object.onAfterRender === protoAfter || !!object.__hobunjiXrayBoundParity);
  }

  // CPU skinning below assumes an attached bind and bones that are the card's
  // own descendants (refreshed with it; the portrait skin rig is built so).
  function skinnedCardOk(mesh) {
    const bones = mesh.skeleton?.bones;
    if (!bones?.length || (mesh.bindMode !== undefined && mesh.bindMode !== 'attached') || !mesh.geometry?.attributes?.skinWeight) return false;
    for (const bone of bones) {
      let under = false;
      for (let node = bone?.parent; node; node = node.parent) if (node === mesh) { under = true; break; }
      if (!under) return false;
    }
    return true;
  }

  function cardsFor(root, now) {
    let entry = cache.get(root);
    if (entry && now - entry.at < RESCAN_MS) {
      let valid = true;
      for (const card of entry.cards) if (!card.parent) { valid = false; break; } // Removed by a rebuild.
      if (valid) return entry.cards;
    }
    const cards = [];
    root.traverse(object => { if (isCard(object)) cards.push(object); });
    if (!entry) { entry = { at: now, cards }; cache.set(root, entry); }
    else { entry.at = now; entry.cards = cards; }
    return cards;
  }

  // Rigid card: the eye is behind the plane. Exact for a flat plane; three.js
  // flips the front face for a mirrored (negative-determinant) transform.
  function rigidBackFacing(card, corners, margin = RIGID_MARGIN) {
    const e = card.matrixWorld.elements;
    const nx = e[1] * e[6] - e[2] * e[5], ny = e[2] * e[4] - e[0] * e[6], nz = e[0] * e[5] - e[1] * e[4]; // cross(X, Y)
    const flip = determinant3(e) < 0 ? -1 : 1;
    const nLen = Math.hypot(nx, ny, nz);
    if (!(nLen > 1e-12)) return false;
    let vx, vy, vz;
    if (frameOrtho) { vx = eye[3]; vy = eye[4]; vz = eye[5]; }
    else {
      const lx = (corners[0] + corners[2]) / 2, ly = (corners[1] + corners[3]) / 2, lz = corners[4]; // A point on the plane.
      vx = eye[0] - (e[0] * lx + e[4] * ly + e[8] * lz + e[12]);
      vy = eye[1] - (e[1] * lx + e[5] * ly + e[9] * lz + e[13]);
      vz = eye[2] - (e[2] * lx + e[6] * ly + e[10] * lz + e[14]);
    }
    const vLen = Math.hypot(vx, vy, vz);
    if (!(vLen > 1e-9)) return false;
    return flip * (nx * vx + ny * vy + nz * vz) / (nLen * vLen) < -margin;
  }

  function determinant3(e) {
    return e[0] * (e[5] * e[10] - e[6] * e[9]) - e[4] * (e[1] * e[10] - e[2] * e[9]) + e[8] * (e[1] * e[6] - e[2] * e[5]);
  }

  // Skinned card: the spine bends it and its head can lean, so it is not one
  // plane. Skin every drawn vertex on the CPU with this frame's bones and
  // require every triangle to face away (the same winding test the GPU culls
  // by). Positions are Σ w·(bone.matrixWorld · boneInverse · bindMatrix)·v for
  // an attached bind. The first camera-facing triangle stops the test.
  function skinnedBackFacing(card) {
    const geometry = card.geometry, skeleton = card.skeleton, bones = skeleton.bones, inverses = skeleton.boneInverses;
    const position = geometry.attributes.position, skinIndex = geometry.attributes.skinIndex, skinWeight = geometry.attributes.skinWeight;
    if (!position?.array || !skinIndex?.array || !skinWeight?.array || position.isInterleavedBufferAttribute
        || skinIndex.isInterleavedBufferAttribute || skinWeight.isInterleavedBufferAttribute
        || position.itemSize !== 3 || skinIndex.itemSize !== 4 || skinWeight.itemSize !== 4) return false;
    let boneMats = scratch.boneMats;
    if (boneMats.length < bones.length * 16) boneMats = scratch.boneMats = new Float64Array(bones.length * 16);
    for (let b = 0; b < bones.length; b++) {
      if (!bones[b] || !inverses[b]) return false;
      scratch.m.multiplyMatrices(bones[b].matrixWorld, inverses[b]).multiply(card.bindMatrix);
      boneMats.set(scratch.m.elements, b * 16);
    }
    const flip = determinant3(card.matrixWorld.elements) < 0 ? -1 : 1;
    const pos = position.array, si = skinIndex.array, sw = skinWeight.array, index = geometry.index?.array || null;
    const total = index ? index.length : position.count;
    const range = geometry.drawRange, start = Math.max(0, range.start | 0);
    const end = Math.min(total, start + (Number.isFinite(range.count) ? range.count : total));
    const p = scratch.tri; // 9 numbers: one skinned triangle in world space.
    for (let i = start; i + 2 < end; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = index ? index[i + k] : i + k;
        const x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
        let ox = 0, oy = 0, oz = 0;
        for (let j = 0; j < 4; j++) {
          const w = sw[v * 4 + j];
          if (!w) continue;
          const o = si[v * 4 + j] * 16;
          ox += w * (boneMats[o] * x + boneMats[o + 4] * y + boneMats[o + 8] * z + boneMats[o + 12]);
          oy += w * (boneMats[o + 1] * x + boneMats[o + 5] * y + boneMats[o + 9] * z + boneMats[o + 13]);
          oz += w * (boneMats[o + 2] * x + boneMats[o + 6] * y + boneMats[o + 10] * z + boneMats[o + 14]);
        }
        p[k * 3] = ox; p[k * 3 + 1] = oy; p[k * 3 + 2] = oz;
      }
      const ax = p[3] - p[0], ay = p[4] - p[1], az = p[5] - p[2], bx = p[6] - p[0], by = p[7] - p[1], bz = p[8] - p[2];
      const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      let vx, vy, vz;
      if (frameOrtho) { vx = eye[3]; vy = eye[4]; vz = eye[5]; }
      else { vx = eye[0] - p[0]; vy = eye[1] - p[1]; vz = eye[2] - p[2]; }
      const dot = flip * (nx * vx + ny * vy + nz * vz);
      // Nearly edge-on counts as facing (the GPU's rounding may rasterize it);
      // a collapsed, zero-area triangle (0 > -0 is false) draws nothing.
      if (dot > -EDGE_ON * Math.hypot(nx, ny, nz) * Math.hypot(vx, vy, vz)) return false;
    }
    return true;
  }

  const eye = [0, 0, 0, 0, 0, 1];
  let frameCards = 0, frameCharacters = 0, frameNow = 0, frameOrtho = false;
  function visitCharacter(_kind, root) {
    frameCharacters++;
    const cards = cardsFor(root, frameNow);
    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      if (card.visible === false || card.material?.visible === false || card.material?.side !== THREE.FrontSide || !drawsAsIs(card)) continue;
      frameCards++;
      const corners = flatCorners(card.geometry); // Cached; re-proved if the draw range changed.
      if (!corners) continue;
      // This frame's transform (and, for a skinned card, its bones: they are the
      // card's own children), ahead of Three's scene update in the first pass.
      card.updateWorldMatrix(true, card.isSkinnedMesh === true);
      if (!(card.isSkinnedMesh ? rigidBackFacing(card, corners, SKIN_PREFILTER) && skinnedBackFacing(card) : rigidBackFacing(card, corners))) continue;
      card.visible = false;
      card.userData.hobunjiDrawProxyHidden = true;
      hidden.push(card);
    }
  }

  function restore() {
    for (const card of hidden) {
      card.visible = true;
      delete card.userData.hobunjiDrawProxyHidden;
    }
    hidden.length = 0;
  }

  function readEye(camera) {
    camera.updateMatrixWorld?.(true);
    const m = camera.matrixWorld.elements;
    eye[0] = m[12]; eye[1] = m[13]; eye[2] = m[14];
    frameOrtho = camera.isOrthographicCamera === true;
    if (frameOrtho) {
      const len = Math.hypot(m[8], m[9], m[10]) || 1;
      eye[3] = m[8] / len; eye[4] = m[9] / len; eye[5] = m[10] / len;
    }
  }

  // The world render pipeline's scope (order 700) only arms the frame: frame
  // presentation hooks (terrain elevation, body composer, prone rescue, …) move
  // characters after scopes suspend, so the cards are judged in a late 'frame'
  // render hook, on the pose every pass of the frame will draw.
  let armedArea = null, armed = false;
  function suspendForRender(camera, area) {
    if (!enabled || !camera?.isCamera || !window.CharacterVisuals?.forEachCharacter || !ensureThree()) return null;
    armed = true;
    armedArea = area;
    return disarm;
  }
  function disarm() { armed = false; armedArea = null; restore(); } // Idempotent backstop if the frame hook's after() never ran.

  function hideBackFacingCards(camera) {
    if (!armed || !camera?.isCamera) return false;
    armed = false; // Once per frame, on its first world-scene render.
    readEye(camera);
    frameNow = performance.now();
    frameCards = 0; frameCharacters = 0;
    window.CharacterVisuals.forEachCharacter(armedArea, visitCharacter);
    stats.frames++; stats.characters = frameCharacters; stats.cards = frameCards; stats.hidden = hidden.length;
    return hidden.length > 0;
  }

  const HOOK_ORDER = 7000; // After every RenderHooks.ORDER presentation hook and frozen-portrait preparation (6000).
  window.RenderHooks?.register?.({
    id: 'portrait-backface-skip', owner: 'portrait-backface-skip.js', order: HOOK_ORDER, scope: 'frame',
    before: ctx => hideBackFacingCards(ctx.frame?.camera || ctx.camera),
    after: (_ctx, state) => { if (state) restore(); },
  });

  window.PortraitBackfaceSkip = Object.freeze({
    suspendForRender,
    setEnabled(value) { enabled = value !== false; stats.enabled = enabled; return enabled; },
    get enabled() { return enabled; },
    snapshot() { return { ...stats }; },
    constants: Object.freeze({ RESCAN_MS, RIGID_MARGIN, EDGE_ON, MAX_FLATNESS }),
    _internals: Object.freeze({ isCard, rigidBackFacing, skinnedBackFacing, flatCorners, setEye(camera) { readEye(camera); } }), // Tests.
  });
})();
