// Jury-rigged wall construction: irregular vertical boards, each knocked askew
// about its own foot, over horizontal cross-planks that sag about one end and
// show through the gaps. A wall style beside bricks and stacked logs: takes the
// same panels as StackedLogWalls (wallStyle 'juryrigged'). With `decks`, level
// panels are laid too, as floorboards along their longer side over a dark underside.
(function (root) {
  'use strict';

  function hash(text) {
    let h = 2166136261;
    const s = String(text);
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  }
  function makeRng(seed) {
    let a = hash(seed);
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), a | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function panelCorners(THREE, panel) {
    if (panel.corners?.length >= 3) return panel.corners.map(p => new THREE.Vector3(...p));
    const w = panel.width / 2, h = panel.height;
    const euler = new THREE.Euler(...(panel.rotationDeg || [0, 0, 0]).map(d => d * Math.PI / 180), 'XYZ');
    const origin = new THREE.Vector3(...(panel.position || [0, 0, 0]));
    return [[-w, 0], [w, 0], [w, h], [-w, h]].map(([x, y]) => new THREE.Vector3(x, y, 0).applyEuler(euler).add(origin));
  }

  // Where the line u = const crosses the panel polygon: [lowest v, highest v].
  function spanAt(points, u) {
    let lo = Infinity, hi = -Infinity;
    points.forEach((a, i) => {
      const b = points[(i + 1) % points.length];
      if (Math.abs(b.u - a.u) < 1e-6 || u < Math.min(a.u, b.u) || u > Math.max(a.u, b.u)) return;
      const v = a.v + (b.v - a.v) * (u - a.u) / (b.u - a.u);
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    });
    return hi - lo > 0.05 ? [lo, hi] : null;
  }

  const textureUrl = typeof document !== 'undefined' && document.currentScript?.src // Works from tool pages too.
    ? new URL('../assets/textures/carved_smooth.png', document.currentScript.src).href : null;
  let ownMaterial = null, underside = null;

  // The fence posts' wood; tool pages without the porch material load the same PNG.
  function defaultMaterial(THREE) {
    const shared = root.HobunjiPorchSurfaceMaterial?.materialForTag?.('railing');
    if (shared) return shared;
    if (!ownMaterial) {
      ownMaterial = new THREE.MeshLambertMaterial({ color: 0x635544 });
      if (textureUrl) new THREE.TextureLoader().load(textureUrl, texture => { ownMaterial.map = texture; ownMaterial.color.set(0xffffff); ownMaterial.needsUpdate = true; });
    }
    return ownMaterial;
  }

  // options: seed, material, excludeQuads (door and window openings), decks,
  // jitter (how askew, 1 = a bandit's gate), tone (brightness).
  let boardGeometry = null; // One shape for every board, so a fort's decks can share a batch (batch() in js/ruined-forts.js).
  function sharedBoardGeometry(THREE) {
    if (!boardGeometry) {
      boardGeometry = new THREE.BoxGeometry(1, 1, 1);
      boardGeometry.translate(0, 0.5, 0); // Local origin at the foot, so rotation swings about it.
    }
    return boardGeometry;
  }

  function buildGroup(THREE, panels, options = {}) {
    const group = new THREE.Group();
    group.name = 'JuryRiggedWalls';
    const matrices = [];
    const behind = new Set(); // Cross-plank instance indices.
    const jitter = options.jitter ?? 1;
    const rad = d => d * Math.PI / 180 * jitter;

    (panels || []).filter(Boolean).forEach((panel, panelIndex) => {
      const corners = panelCorners(THREE, panel);
      const normal = new THREE.Vector3();
      corners.forEach((a, i) => { // Newell: sound for wonked and triangular faces alike.
        const b = corners[(i + 1) % corners.length];
        normal.x += (a.y - b.y) * (a.z + b.z);
        normal.y += (a.z - b.z) * (a.x + b.x);
        normal.z += (a.x - b.x) * (a.y + b.y);
      });
      if (normal.lengthSq() < 1e-8) return;
      normal.normalize();
      const deck = Math.abs(normal.y) > 0.92;
      if (deck && !options.decks) return; // Floors and wall tops are not boarded.
      let U, V;
      if (deck) {
        const extent = axis => Math.max(...corners.map(p => p[axis])) - Math.min(...corners.map(p => p[axis]));
        const along = new THREE.Vector3(extent('x') >= extent('z') ? 1 : 0, 0, extent('x') >= extent('z') ? 0 : 1);
        V = along.addScaledVector(normal, -along.dot(normal)).normalize();
        U = V.clone().cross(normal).normalize();
      } else {
        U = new THREE.Vector3(0, 1, 0).cross(normal).normalize();
        V = normal.clone().cross(U).normalize();
      }
      const origin = corners[0];
      const flat = point => ({ u: point.clone().sub(origin).dot(U), v: point.clone().sub(origin).dot(V) });
      const points = corners.map(flat);
      const openings = (options.excludeQuads || []).map(quad => quad.map(p => new THREE.Vector3(...p)))
        .filter(quad => quad.every(p => Math.abs(p.clone().sub(origin).dot(normal)) < 0.4))
        .map(quad => {
          const f = quad.map(flat);
          return { u0: Math.min(...f.map(p => p.u)), u1: Math.max(...f.map(p => p.u)), v0: Math.min(...f.map(p => p.v)), v1: Math.max(...f.map(p => p.v)) };
        });
      const rng = makeRng((options.seed || 'jury') + '|' + (panel.id || '') + '|' + panelIndex);
      const uMin = Math.min(...points.map(p => p.u)), uMax = Math.max(...points.map(p => p.u));

      // A plank whose foot (the middle of its starting end) stays put while it swings.
      function plank(u, v, depth, along, length, width, thick, swing, twist) {
        const axis = along.clone().applyAxisAngle(normal, swing);
        const side = axis.clone().cross(normal).normalize().applyAxisAngle(axis, twist);
        const face = side.clone().cross(axis).normalize();
        const foot = origin.clone().addScaledVector(U, u).addScaledVector(V, v).addScaledVector(normal, depth);
        matrices.push(new THREE.Matrix4().makeBasis(side.multiplyScalar(width), axis.multiplyScalar(length), face.multiplyScalar(thick)).setPosition(foot));
      }

      for (let u = uMin; u < uMax - 0.06;) {
        const width = Math.min(uMax - u, 0.16 + rng() * 0.16), middle = u + width / 2;
        const span = spanAt(points, middle);
        u += width + 0.008 + rng() * 0.035 * jitter;
        if (!span) continue;
        if (deck) { // Short staggered boards that stop at the edges.
          for (let v = span[0], next = v + 0.4 + rng() * 1.8; v < span[1] - 0.05; v = next + 0.015, next = v + 1.2 + rng() * 1.2) {
            const to = Math.min(span[1], next);
            plank(middle, v, rng() * 0.035 * jitter, V, to - v, width, 0.06, rad((rng() * 2 - 1) * 3), rad((rng() * 2 - 1) * 7));
          }
          continue;
        }
        const [short, long] = panel.reach || [0.9, 1.07]; // How far up the panel a board stops, as fractions of it.
        let runs = [[span[0], span[0] + (span[1] - span[0]) * (short + rng() * (long - short))]];
        for (const o of openings) {
          if (middle < o.u0 || middle > o.u1) continue;
          runs = runs.flatMap(([a, b]) => [[a, Math.min(b, o.v0)], [Math.max(a, o.v1), b]]);
        }
        for (const [from, to] of runs) {
          if (to - from < 0.12) continue;
          plank(middle, from, rng() * 0.035, V, to - from, width, 0.06, rad((rng() * 2 - 1) * (rng() < 0.15 ? 12 : 6)), rad((rng() * 2 - 1) * 7));
        }
      }

      if (deck) { // Nothing shows through the gaps but shadow.
        underside ||= new THREE.MeshLambertMaterial({ color: 0x2a2119, side: THREE.DoubleSide });
        const flatPoints = corners.map(p => p.clone().addScaledVector(normal, -0.045));
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(flatPoints.flatMap(p => [p.x, p.y, p.z]), 3));
        geometry.setIndex(flatPoints.slice(2).flatMap((_, i) => [0, i + 1, i + 2]));
        geometry.computeVertexNormals();
        group.add(new THREE.Mesh(geometry, underside));
        return;
      }

      // Cross-planks behind the boards.
      const vMin = Math.min(...points.map(p => p.v)), height = Math.max(...points.map(p => p.v)) - vMin;
      const rows = Math.max(2, Math.round(height / 0.8));
      for (let row = 0; row < rows; row++) {
        const v = vMin + height * (row + 0.6) / (rows + 0.2);
        for (let u = uMin; u < uMax - 0.2;) {
          const length = Math.min(uMax - u, 1.1 + rng() * 1.2), start = u;
          u += length - 0.12;
          const covered = openings.some(o => v > o.v0 && v < o.v1 && start < o.u1 && start + length > o.u0);
          const ends = [start + 0.05, start + length - 0.05].map(at => spanAt(points, at));
          if (covered || ends.some(s => !s || v < s[0] || v > s[1])) { u = start + 0.25; continue; }
          behind.add(matrices.length);
          plank(start, v, -0.09 - rng() * 0.02, U, length, 0.17, 0.07, rad((rng() * 2 - 1) * 6), rad((rng() * 2 - 1) * 6));
        }
      }
    });

    if (matrices.length) {
      const boards = new THREE.InstancedMesh(sharedBoardGeometry(THREE), options.material || defaultMaterial(THREE), matrices.length);
      const shade = new THREE.Color();
      matrices.forEach((m, i) => {
        boards.setMatrixAt(i, m);
        if (behind.size || options.tone) boards.setColorAt(i, shade.setScalar((behind.has(i) ? 0.62 : 1) * (options.tone ?? 1))); // Shadowed cross-planks read through the gaps.
      });
      boards.name = 'JuryRiggedBoards';
      boards.castShadow = boards.receiveShadow = true;
      boards.layers.enable(1); // Outlined like other hard-edged woodwork.
      boards.userData.farmMaterialRole = 'wood';
      root.InstancedMeshBounds?.tag(boards);
      group.add(boards);
    }
    return group;
  }

  root.JuryRiggedWalls = { buildGroup };
})(window);
