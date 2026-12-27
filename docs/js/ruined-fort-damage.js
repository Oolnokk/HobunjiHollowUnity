// Severe damage to ruined forts, so no two read alike: whole sections fallen or
// torn away, and each surviving roof run sunk into the ground and tipped its own
// way (mostly toward one side of the fort), outside and in. A "torn" kind also
// shrinks the footprint, so ground too tight for a whole fort can still hold a
// ragged one (or two). js/ruined-forts.js builds from the plan this changes.
// Loaded before it.
(function (root) {
  'use strict';

  // `gone` pieces leave their ground behind as rubble. `torn` cuts the fort
  // down to what stands beside (`side`) and/or behind (`front`) its keep.
  // `dip` is the way it sinks (+x east, +y south).
  const KINDS = [
    { id: 'west-breach', gone: ['tower_nw', 'wall_w', 'tower_sw', 'range_w'], dip: [-1, 0.35] },
    { id: 'east-breach', gone: ['tower_ne', 'wall_e', 'tower_se', 'range_e'], dip: [1, 0.35] },
    { id: 'gatehouse-fallen', gone: ['gate_w', 'gate_e', 'wall_sw', 'wall_se', 'tower_sw', 'tower_se'], dip: [0.25, -1] },
    { id: 'back-breach', gone: ['tower_nw', 'wall_n', 'tower_ne'], dip: [-0.7, -0.7] },
    { id: 'west-torn', torn: { side: 'w' }, dip: [-1, -0.25] },
    { id: 'east-torn', torn: { side: 'e' }, dip: [1, -0.25] },
    { id: 'front-torn', torn: { front: true }, dip: [-0.3, 1] },
    { id: 'keep-remnant', torn: { side: 'w', front: true }, dip: [0.7, 0.7] },
  ];
  const WHOLE = 4; // Kinds 0..3 keep the whole footprint; the rest are torn.

  const DEEPEST = 1.1;      // No part of a segment sinks further, so none disappears into the dirt.
  const BURIED = 0.03;      // Even the shallowest corner is bedded a little.
  const UNROOFED = 0.65;    // Runs sunk past this share of the fort's range of depths have shed their roofs.
  const STEP = 0.25;        // A higher roof stays at least this far above a lower one it touches.
  const LEAN = 2.2;         // Wall tops travel this many times the slope, so the tilt reads from afar.
  const ROOM_SLOPE = [0.06, 0.115], ROOM_RISE = 0.55, ROOM_LEAN = 0.11;
  // The segment outside that each interior room belongs to (rooms as listed in
  // INTERIOR, js/ruined-forts.js); the first still standing sets its fall.
  const ROOM_SEGMENTS = [['gate_w', 'gate_e'], ['keep'], ['keep'], ['range_w', 'tower_sw', 'gate_w'], ['range_e', 'tower_se', 'gate_e'],
    ['keep'], ['wall_n', 'keep'], ['wall_w'], ['tower_nw'], ['wall_e'], ['tower_ne']];

  function random(seed) { // mulberry32
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), a | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Cuts, drops and re-anchors a fresh layout (see layout() in ruined-forts.js).
  function apply(plan, index) {
    const kind = KINDS[index];
    if (!kind) return plan;
    const keep = plan.pieces.find(p => p.id === 'keep');
    const window_ = { x0: 0, x1: plan.W, y1: plan.H };
    if (kind.torn?.side === 'w') window_.x0 = keep.x;
    if (kind.torn?.side === 'e') window_.x1 = keep.x + keep.w;
    if (kind.torn?.front) window_.y1 = keep.y + keep.h + 1; // The row before the keep door stays.
    const gone = new Set(kind.gone || []);
    const clip = q => {
      const x = Math.max(q.x, window_.x0), w = Math.min(q.x + q.w, window_.x1) - x, h = Math.min(q.y + q.h, window_.y1) - q.y;
      const tower = q.id.startsWith('tower_') || q.id.startsWith('gate_'); // Towers stand whole or not at all.
      if (gone.has(q.id) || w <= 0 || h <= 0 || (tower && (w < q.w || h < q.h))) return false;
      Object.assign(q, { x, w, h });
      return true;
    };
    const before = plan.pieces.map(q => ({ id: q.id, x: q.x, y: q.y, w: q.w, h: q.h }));
    plan.pieces = plan.pieces.filter(clip);
    const has = id => plan.pieces.some(q => q.id === id);
    const gateStands = has('gate_w') && has('gate_e') && window_.y1 === plan.H;
    plan.sections = plan.sections.filter(q => (q.id === 'gatehouse' ? gateStands : has(q.id)));
    if (!gateStands) plan.gate = null;

    // Move everything to the torn footprint's own corner.
    const dx = window_.x0;
    plan.W = window_.x1 - window_.x0;
    plan.H = window_.y1;
    for (const q of plan.sections.concat(plan.pieces.filter(p => !plan.sections.includes(p)))) q.x -= dx;
    for (const tilt of new Set(plan.sections.map(q => q.tilt))) tilt.cx -= dx;
    plan.door = { x: plan.door.x - dx, y: plan.door.y };
    if (plan.gate) plan.gate = { ...plan.gate, x: plan.gate.x - dx };
    plan.fallen = before.map(q => ({ ...q, x: q.x - dx })).filter(q => !has(q.id)
      && q.x >= 0 && q.y >= 0 && q.x + q.w <= plan.W && q.y + q.h <= plan.H); // Only rubble on ground the fort still holds.

    plan.solid = new Set();
    for (const p of plan.pieces) for (let y = p.y; y < p.y + p.h; y++) for (let x = p.x; x < p.x + p.w; x++) plan.solid.add(x + ',' + y);
    // Open ground is whatever can still be walked to from the keep door.
    const start = plan.door, seen = new Set([start.x + ',' + start.y]), queue = [start];
    plan.courtyard = [];
    for (let i = 0; i < queue.length; i++) {
      const { x, y } = queue[i];
      if (y < plan.H && !(Math.abs(x - plan.door.x) <= 1 && y <= plan.door.y)) plan.courtyard.push({ x, y });
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        const key = nx + ',' + ny;
        if (nx < 0 || ny < 0 || nx >= plan.W || ny >= plan.H || plan.solid.has(key) || seen.has(key)) continue;
        seen.add(key);
        queue.push({ x: nx, y: ny });
      }
    }

    plan.damage = kind.id;
    tip(plan, kind);
    return plan;
  }

  const planeOf = section => section.settle || section.tilt.settle;
  const heightOf = (plane, x, z) => plane.c + plane.gx * x + plane.gz * z;
  const cornersOf = boxes => boxes.flatMap(q => [[q.x, q.y], [q.x + q.w, q.y], [q.x, q.y + q.h], [q.x + q.w, q.y + q.h]]);

  // Gives every run of joined roof (they share a `tilt`, so walkers cross them
  // freely) its own sinking plane: deeper toward the fort's `dip`, tipped its
  // own way about that.
  function tip(plan, kind) {
    const rng = random(plan.seed ^ 0x5e77);
    const length = Math.hypot(...kind.dip), ux = kind.dip[0] / length, uz = kind.dip[1] / length;
    const along = cornersOf([{ x: 0, y: 0, w: plan.W, h: plan.H }]).map(([x, z]) => x * ux + z * uz);
    const low = Math.min(...along), span = Math.max(...along) - low;
    const runs = new Map();
    for (const q of plan.sections) if (q.id !== 'gatehouse') runs.set(q.tilt, (runs.get(q.tilt) || []).concat(q));
    const depths = [];
    for (const [tilt, run] of runs) {
      const corners = cornersOf(run), xs = corners.map(p => p[0]), zs = corners.map(p => p[1]);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
      const angle = Math.atan2(uz, ux) + (rng() - 0.5) * 2.2; // Which way this run tips.
      const reach = Math.abs(Math.cos(angle)) * (Math.max(...xs) - Math.min(...xs)) + Math.abs(Math.sin(angle)) * (Math.max(...zs) - Math.min(...zs));
      const slope = Math.min(0.06 + rng() * 0.08, 0.6 / reach);
      const gx = -slope * Math.cos(angle), gz = -slope * Math.sin(angle), half = slope * reach / 2;
      const wanted = 0.1 + 0.75 * (cx * ux + cz * uz - low) / span + (rng() - 0.5) * 0.2;
      const depth = Math.max(BURIED + half, Math.min(DEEPEST - half, wanted));
      tilt.settle = { gx, gz, c: -depth - gx * cx - gz * cz };
      depths.push([depth, run]);
    }
    // The arch rests on the gate towers, so it goes where they do.
    const arch = plan.sections.find(q => q.id === 'gatehouse');
    if (arch) {
      const [w, e] = ['gate_w', 'gate_e'].map(id => planeOf(plan.sections.find(q => q.id === id)));
      arch.settle = { gx: (w.gx + e.gx) / 2, gz: (w.gz + e.gz) / 2, c: (w.c + e.c) / 2 };
    }
    keepSteps(plan, runs);
    const deep = depths.map(d => d[0]), line = Math.min(...deep) + (Math.max(...deep) - Math.min(...deep)) * UNROOFED;
    for (const [depth, run] of depths) if (depth > line) for (const q of run) q.roofless = true;
  }

  // Ladders climb from a lower roof to a higher one it touches: sinking must
  // not turn that round.
  function keepSteps(plan, runs) {
    const roof = (q, x, z) => q.height + q.tilt.sx * (x - q.tilt.cx) + q.tilt.sz * (z - q.tilt.cz) + heightOf(planeOf(q), x, z);
    for (let pass = 0; pass < 3; pass++) for (const a of plan.sections) for (const b of plan.sections) {
      if (a.id === 'gatehouse' || b.id === 'gatehouse' || a.height <= b.height) continue;
      const x0 = Math.max(a.x, b.x), x1 = Math.min(a.x + a.w, b.x + b.w), z0 = Math.max(a.y, b.y), z1 = Math.min(a.y + a.h, b.y + b.h);
      if (x1 < x0 || z1 < z0 || (x1 === x0 && z1 === z0)) continue;
      let need = STEP - Math.min(roof(a, x0, z0) - roof(b, x0, z0), roof(a, x1, z1) - roof(b, x1, z1));
      if (need <= 0) continue;
      const depths = run => cornersOf(runs.get(run.tilt)).map(([x, z]) => heightOf(run.tilt.settle, x, z));
      const raise = Math.max(0, Math.min(need, -BURIED - Math.max(...depths(a))));
      a.tilt.settle.c += raise;
      need -= raise;
      b.tilt.settle.c -= Math.max(0, Math.min(need, DEEPEST + Math.min(...depths(b))));
    }
  }

  // The segment whose plane a point of the structure moves with.
  function sectionAt(plan, x, z) {
    const away = q => Math.hypot(Math.max(q.x - x, 0, x - q.x - q.w), Math.max(q.y - z, 0, z - q.y - q.h));
    return plan.sections.reduce((best, q) => (away(q) < away(best) ? q : best), plan.sections[0]);
  }
  // How far the ground under (x, z) has given way; never above zero there.
  const sunk = (plan, x, z, section = null) => (plan.damage ? heightOf(planeOf(section || sectionAt(plan, x, z)), x, z) : 0);
  // A point of the structure, in local tiles, after its segment sank and leaned.
  function settle(plan, p, section = null) {
    if (!plan.damage) return p;
    const s = planeOf(section || sectionAt(plan, p[0], p[2]));
    return [p[0] - LEAN * s.gx * p[1], p[1] + heightOf(s, p[0], p[2]), p[2] - LEAN * s.gz * p[1]];
  }
  // The height within the upright structure of the settled point [x, y, z]: what settle() started from.
  function uprightY(plan, x, y, z, section) {
    if (!plan.damage) return y;
    const { gx, gz, c } = planeOf(section);
    return (y - c - gx * x - gz * z) / (1 + LEAN * (gx * gx + gz * gz));
  }
  // The other way: how high above the fort's ground that level stands over (x, z).
  function settledY(plan, x, up, z, section) {
    if (!plan.damage) return up;
    const { gx, gz, c } = planeOf(section);
    return up * (1 + LEAN * (gx * gx + gz * gz)) + c + gx * x + gz * z;
  }
  // The same as a matrix over world coordinates, for meshes built upright.
  function worldMatrix(THREE, plane, anchorX, anchorY, elevationY) {
    const { gx, gz, c } = plane, kx = LEAN * gx, kz = LEAN * gz;
    return new THREE.Matrix4().set(1, -kx, 0, kx * elevationY, gx, 1, gz, c - gx * anchorX - gz * anchorY,
      0, -kz, 1, kz * elevationY, 0, 0, 0, 1);
  }

  // How each interior room has tipped: its floor falls { sx, sz } per tile and
  // its walls lean { lx, lz } per tile of height, one side (`overhang`) coming
  // in over the floor. Each follows its segment outside, give or take.
  function rooms(plan, list) {
    const kind = KINDS.find(k => k.id === plan.damage);
    if (!kind) return null;
    return list.map(([x0, y0, x1, y1], i) => {
      const rng = random(plan.seed ^ Math.imul(i + 1, 0x9e3779b1));
      const piece = ROOM_SEGMENTS[i].map(id => plan.pieces.find(q => q.id === id)).find(Boolean);
      const plane = piece && planeOf(plan.sections.find(q => q.id === piece.id));
      const fall = plane ? [-plane.gx, -plane.gz] : kind.dip; // A fallen segment's room goes with the fort.
      const angle = Math.atan2(fall[1], fall[0]) + (rng() - 0.5) * 1.2;
      let ux = Math.cos(angle), uz = Math.sin(angle);
      // The camera mostly faces north, where a north-south fall barely shows: always some roll.
      ux = (ux < 0 ? -1 : 1) * Math.max(Math.abs(ux), Math.abs(uz) * 0.6);
      const length = Math.hypot(ux, uz), w = x1 - x0 + 1, h = y1 - y0 + 1;
      ux /= length; uz /= length;
      const wanted = Math.max(ROOM_SLOPE[0], Math.min(ROOM_SLOPE[1], plane ? Math.hypot(plane.gx, plane.gz) * 1.3 : ROOM_SLOPE[1]));
      const slope = Math.min(wanted, ROOM_RISE / (Math.abs(ux) * w + Math.abs(uz) * h));
      // Walls lean along one axis only, and only in rooms roomy enough to keep
      // furniture clear of the side that comes in.
      const alongX = Math.abs(ux) >= Math.abs(uz), leans = w >= 4 && h >= 4 && i !== 4; // The storeroom is packed to all its walls.
      let lx = leans && alongX ? ROOM_LEAN * (ux < 0 ? -1 : 1) : 0, lz = leans && !alongX ? ROOM_LEAN * (uz < 0 ? -1 : 1) : 0;
      let overhang = lx ? (lx > 0 ? 'w' : 'e') : lz ? (lz > 0 ? 'n' : 's') : null;
      if (i === 0 && (overhang === 'n' || overhang === 'e')) { lx = lz = 0; overhang = null; } // The Life Sapling's corner.
      return { sx: -slope * ux, sz: -slope * uz, lx, lz, overhang };
    });
  }

  const smooth = t => Math.max(0, Math.min(1, t));

  // Bends a finished, level-built group (walls, lintels, ceiling) onto the
  // tipped floor. `sample(x, z)` is the floor height; walls stand straight
  // beside a doorway so they never close over its upright frame.
  function drape(THREE, group, { sample, list, lies, doors }) {
    const gap = ([x0, y0, x1, y1], x, z) => Math.hypot(Math.max(x0 - x, 0, x - x1 - 1), Math.max(y0 - z, 0, z - y1 - 1));
    const shearAt = (x, z) => {
      let room = 0;
      for (let i = 1; i < list.length; i++) if (gap(list[i], x, z) < gap(list[room], x, z)) room = i;
      const { sx, sz, lx, lz } = lies[room];
      const free = smooth(Math.min(...doors.map(([c, r]) => Math.hypot(x - c - 0.5, z - r - 0.5)), 9) - 0.8);
      return new THREE.Matrix4().set(1, lx * free, 0, 0, sx, 1, sz, sample(x, z) - sx * x - sz * z, 0, lz * free, 1, 0, 0, 0, 0, 1);
    };
    group.updateMatrixWorld(true);
    const toGroup = new THREE.Matrix4().copy(group.matrixWorld).invert(), at = new THREE.Vector3();
    const found = [];
    group.traverse(o => { if (o.isMesh) found.push(o); });
    for (const mesh of found) {
      const local = new THREE.Matrix4().multiplyMatrices(toGroup, mesh.matrixWorld), back = new THREE.Matrix4().copy(local).invert();
      if (mesh.isInstancedMesh) {
        const m = new THREE.Matrix4();
        for (let i = 0; i < mesh.count; i++) {
          mesh.getMatrixAt(i, m);
          m.premultiply(local);
          at.setFromMatrixPosition(m);
          mesh.setMatrixAt(i, m.premultiply(shearAt(at.x, at.z)).premultiply(back));
        }
        mesh.instanceMatrix.needsUpdate = true;
        mesh.boundingSphere = mesh.boundingBox = null;
      } else if (mesh.geometry?.attributes?.position) {
        const geometry = mesh.geometry.clone().applyMatrix4(local), position = geometry.attributes.position;
        for (let i = 0; i < position.count; i++) {
          at.fromBufferAttribute(position, i);
          at.applyMatrix4(shearAt(at.x, at.z));
          position.setXYZ(i, at.x, at.y, at.z);
        }
        geometry.applyMatrix4(back);
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();
        mesh.geometry = geometry;
      }
    }
  }

  // Broken masonry where pieces fell, as boxes [x0, z0, x1, z1, height]. One
  // stump per fallen piece is tall enough to block; the rest is stepped over.
  function rubble(plan, rng, busy) {
    const out = [];
    const open = (x, z) => !busy.has(Math.floor(x) + ',' + Math.floor(z))
      && !(Math.abs(Math.floor(x) - plan.door.x) <= 1 && z >= plan.door.y);
    const stone = (piece, w, height) => {
      const x = piece.x + rng() * Math.max(0, piece.w - w), z = piece.y + rng() * Math.max(0, piece.h - w);
      if (open(x, z) && open(x + w, z + w)) out.push([x, z, x + w, z + w, height]);
    };
    for (const piece of plan.fallen || []) {
      stone(piece, 0.7, 0.4 + rng() * 0.45);
      for (let i = 2 + Math.ceil(piece.w * piece.h / 2); i > 0; i--) stone(piece, 0.2 + rng() * 0.35, 0.08 + rng() * 0.11);
    }
    // A torn fort spills along its open ground.
    for (const t of KINDS.find(k => k.id === plan.damage)?.torn ? plan.courtyard : []) {
      if (rng() < 0.35) stone({ x: t.x, y: t.y, w: 1, h: 1 }, 0.2 + rng() * 0.3, 0.07 + rng() * 0.12);
    }
    return out;
  }

  root.RuinedFortDamage = { KINDS, WHOLE, DEEPEST, apply, planeOf, sunk, settle, uprightY, settledY, worldMatrix, rooms, drape, rubble, LEAN };
})(typeof window !== 'undefined' ? window : globalThis);
