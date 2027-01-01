// Rotating ruin cubes are turned by shooting them, so the player can stand back and see the whole
// puzzle. A cube is any ordinary ruin control record that carries `rangedHit` (a function turning
// it once): js/dev-random-ruin-interior-map.js, js/ruin-v50-native-mechanisms.js and
// js/ruin-side-treasures.js add those, so a cube's lifetime is its control's lifetime.
//
// js/dev-random-ruin-hit-puzzles.js sweeps live projectiles through projectileHit() and ticks the
// sigil pulse. The projectile stops on the cube it hits (one cube per projectile), and that cube's
// sigils flash on every face so the player can tell which one they hit.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RuinCubeTargets = api;
})(typeof self !== 'undefined' ? self : globalThis, function (host) {
  'use strict';

  // Half-width of a cube's hit box. The cubes sit inside posts and compartments whose faces stop a
  // projectile before it reaches the cube itself, so the box has to reach out past those faces.
  const HALF = .66;
  const PULSE_S = 1.4;
  const glowTextures = new Map(); // Sigil image path -> shared glowing silhouette texture.
  const glowSets = new WeakMap(); // Cube segment -> its overlay planes, built on first hit.
  const pulses = new Map(); // Cube segment -> pulse start (ms).
  const volleyCubes = new WeakMap(); // Volley -> cubes it has already turned.
  const boxes = new WeakMap(); // Cube segment -> hit box; the cubes only ever turn in place.

  function hitBox(segment) {
    let box = boxes.get(segment);
    if (box) return box;
    const THREE = host.THREE;
    segment.updateWorldMatrix?.(true, true);
    const bounds = new THREE.Box3().setFromObject(segment);
    if (bounds.isEmpty()) return null;
    const x = (bounds.min.x + bounds.max.x) / 2, z = (bounds.min.z + bounds.max.z) / 2;
    box = { minX: x - HALF, maxX: x + HALF, minY: bounds.min.y, maxY: bounds.max.y, minZ: z - HALF, maxZ: z + HALF };
    boxes.set(segment, box);
    return box;
  }

  // Fraction along start->end where the segment first enters the box, or null.
  function entry(start, end, box) {
    let enter = 0, exit = 1;
    for (const [axis, min, max] of [['x', box.minX, box.maxX], ['y', box.minY, box.maxY], ['z', box.minZ, box.maxZ]]) {
      const delta = end[axis] - start[axis];
      if (Math.abs(delta) < 1e-9) {
        if (start[axis] < min || start[axis] > max) return null;
        continue;
      }
      let a = (min - start[axis]) / delta, b = (max - start[axis]) / delta;
      if (a > b) [a, b] = [b, a];
      enter = Math.max(enter, a);
      exit = Math.min(exit, b);
      if (enter > exit) return null;
    }
    return enter;
  }

  function inScene(object, scene) {
    let node = object;
    while (node && node !== scene) {
      if (node.visible === false) return false;
      node = node.parent;
    }
    return !!node;
  }

  // The one cube this swept segment reaches first, or null.
  function nearest(start, end, controls, scene) {
    let best = null;
    for (const control of controls || []) {
      if (!control?.rangedHit || !inScene(control.object, scene)) continue;
      const box = hitBox(control.object);
      const t = box ? entry(start, end, box) : null;
      if (t == null || (best && t >= best.t)) continue;
      best = { control, t };
    }
    return best;
  }

  // Turns the cube a player's projectile struck. A scatter volley is one shot: its other pellets
  // must not keep turning a cube the first one already turned.
  function strike(control, projectile, now = performance.now()) {
    if (projectile && projectile.team !== 'player') return false; // Enemy arrows never scramble a puzzle.
    const volley = projectile?.attackOutcomeGroup;
    if (volley) {
      let turned = volleyCubes.get(volley);
      if (!turned) volleyCubes.set(volley, turned = new Set());
      if (turned.has(control.object)) return false;
      turned.add(control.object);
    }
    if (control.rangedHit() === false) return false;
    pulse(control.object, now);
    return true;
  }

  // A flare covering the cube face: an amber burst with the sigil's own shape white-hot in the middle.
  // Plain (not additive) blending, because light added to the pale plaques washes out to nothing.
  function glowTexture(path) {
    let texture = glowTextures.get(path);
    if (texture) return texture;
    const THREE = host.THREE, canvas = host.document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const Surface = host.HobunjiSpritePngSurface;
    texture = Surface?.makeCanvasTexture ? Surface.makeCanvasTexture(THREE, canvas, 'ruin-cube-sigil-glow') : new THREE.CanvasTexture(canvas);
    glowTextures.set(path, texture);
    const image = new host.Image();
    image.crossOrigin = 'anonymous'; // Set before src: a tainted canvas would silently fail to upload.
    image.onload = () => {
      const size = canvas.width, sigil = host.document.createElement('canvas');
      sigil.width = sigil.height = size;
      const mask = sigil.getContext('2d');
      const fit = Math.min(size * .54 / image.width, size * .54 / image.height);
      const w = image.width * fit, h = image.height * fit;
      mask.drawImage(image, (size - w) / 2, (size - h) / 2, w, h);
      mask.globalCompositeOperation = 'source-in';
      mask.fillStyle = '#fffbe8';
      mask.fillRect(0, 0, size, size);
      const ctx = canvas.getContext('2d'), burst = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
      burst.addColorStop(0, 'rgba(255,150,20,1)');
      burst.addColorStop(.72, 'rgba(255,140,10,.95)');
      burst.addColorStop(1, 'rgba(255,120,0,0)');
      ctx.clearRect(0, 0, size, size);
      ctx.fillStyle = burst;
      ctx.fillRect(0, 0, size, size);
      ctx.shadowColor = '#fff2a8';
      ctx.shadowBlur = 12;
      ctx.drawImage(sigil, 0, 0);
      ctx.drawImage(sigil, 0, 0); // Twice: a brighter halo, readable from across the room.
      texture.needsUpdate = true;
    };
    image.src = path;
    return texture;
  }

  function buildGlows(segment) {
    const THREE = host.THREE, sigils = [], glows = [];
    segment.traverse(node => { if (node.isMesh && node.userData?.decalImagePath) sigils.push(node); });
    for (const sigil of sigils) {
      const material = new THREE.MeshBasicMaterial({
        map: glowTexture(sigil.userData.decalImagePath), transparent: true, opacity: 0, depthWrite: false,
        side: THREE.DoubleSide, toneMapped: false,
        polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
      });
      const glow = new THREE.Mesh(sigil.geometry, material);
      glow.name = 'ruin-cube-sigil-glow';
      glow.scale.set(1.55, 1.55, 1); // Sigil plane -> about the whole cube face.
      glow.userData.devRuinFootprintIgnore = true;
      glow.renderOrder = (sigil.renderOrder || 0) + 1;
      sigil.add(glow);
      glows.push(glow);
    }
    return glows;
  }

  function pulse(segment, now = performance.now()) {
    let glows = glowSets.get(segment);
    if (!glows) glowSets.set(segment, glows = buildGlows(segment));
    pulses.set(segment, now);
    apply(glows, 0);
  }

  // Two beats that die away over PULSE_S.
  function strength(age) {
    if (!(age >= 0) || age >= PULSE_S) return 0;
    const t = age / PULSE_S;
    return Math.abs(Math.sin(t * Math.PI * 2 + Math.PI / 6)) * (1 - t * .5);
  }

  function apply(glows, age) {
    const amount = strength(age);
    for (const glow of glows) {
      glow.visible = amount > 0;
      glow.material.opacity = amount;
    }
  }

  function tick(now = performance.now()) {
    for (const [segment, startedAt] of pulses) {
      const age = (now - startedAt) / 1000;
      apply(glowSets.get(segment) || [], age);
      if (age >= PULSE_S) pulses.delete(segment);
    }
  }

  return Object.freeze({ HALF, PULSE_S, nearest, strike, pulse, tick, entry, strength });
});
