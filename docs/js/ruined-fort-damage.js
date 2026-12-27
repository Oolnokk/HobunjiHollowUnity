// Severe damage to ruined forts, so no two read alike: whole sections fallen or
// torn away, and the whole structure sunk into the ground on one side and
// leaning that way, outside and in. A "torn" kind also shrinks the footprint,
// so ground too tight for a whole fort can still hold a ragged one (or two).
// js/ruined-forts.js builds from the plan this changes. Loaded before it.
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

  const SINK = 1.45;        // Most the footprint's low side drops below its high side, in tiles.
  const STEEPEST = 0.13;    // Small footprints tilt no harder than this.
  const UNROOFED = 0.4;     // This much of the fall, on the low side, has shed its roofs.
  const BURIED = 0.05;      // Even the high side is bedded a little.
  const LEAN = 2.2;          // Wall tops travel this many times the slope, so the tilt reads from afar.
  const INDOOR_SLOPE = 0.115, INDOOR_LEAN = 0.14;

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

    const [dipX, dipZ] = kind.dip, reach = Math.abs(dipX) * plan.W + Math.abs(dipZ) * plan.H;
    const drop = Math.min(SINK, STEEPEST * reach);
    const gx = -drop * dipX / reach, gz = -drop * dipZ / reach;
    plan.settle = { gx, gz, c: -BURIED - Math.max(0, gx * plan.W) - Math.max(0, gz * plan.H) };
    plan.damage = kind.id;
    // Roofs on the low side have slid off: bare walls there against shingles up the slope.
    const corners = [[0, 0], [plan.W, 0], [0, plan.H], [plan.W, plan.H]].map(([x, z]) => sunk(plan, x, z));
    const line = Math.min(...corners) + (Math.max(...corners) - Math.min(...corners)) * UNROOFED;
    for (const q of plan.sections) if (sunk(plan, q.x + q.w / 2, q.y + q.h / 2) < line) q.roofless = true;
    return plan;
  }

  // How far the ground under (x, z) has given way; never above zero.
  const sunk = (plan, x, z) => (plan.settle ? plan.settle.c + plan.settle.gx * x + plan.settle.gz * z : 0);
  // A point of the structure, in local tiles, after it sank and leaned.
  function settle(plan, p) {
    const s = plan.settle;
    return s ? [p[0] - LEAN * s.gx * p[1], p[1] + sunk(plan, p[0], p[2]), p[2] - LEAN * s.gz * p[1]] : p;
  }
  // The same as a matrix over world coordinates, for meshes built upright.
  function worldMatrix(THREE, plan, anchorX, anchorY, elevationY) {
    const { gx, gz, c } = plan.settle, kx = LEAN * gx, kz = LEAN * gz;
    return new THREE.Matrix4().set(1, -kx, 0, kx * elevationY, gx, 1, gz, c - gx * anchorX - gz * anchorY,
      0, -kz, 1, kz * elevationY, 0, 0, 0, 1);
  }

  // The interior's floor plane (same fall as outside, resting on zero at its
  // low corner) and how far its walls lean per tile of height.
  function indoor(index, cols, rows) {
    const kind = KINDS[index];
    if (!kind) return null;
    // Indoors the camera mostly faces north, where a north-south fall alone would
    // hardly show, so there is always a fair share of sideways roll.
    const dipZ = kind.dip[1], dipX = Math.sign(kind.dip[0]) * Math.max(Math.abs(kind.dip[0]), Math.abs(dipZ) * 0.8);
    const length = Math.hypot(dipX, dipZ);
    const sx = -INDOOR_SLOPE * dipX / length, sz = -INDOOR_SLOPE * dipZ / length;
    return { sx, sz, off: -Math.min(0, sx * cols) - Math.min(0, sz * rows),
      lx: INDOOR_LEAN * dipX / length, lz: INDOOR_LEAN * dipZ / length };
  }
  // Shears a finished, upright group (walls, ceiling) onto that plane.
  function shear(group, lie) {
    group.matrix.set(1, lie.lx, 0, 0, lie.sx, 1, lie.sz, lie.off, 0, lie.lz, 1, 0, 0, 0, 0, 1);
    group.matrixAutoUpdate = false;
    group.matrixWorldNeedsUpdate = true;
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

  root.RuinedFortDamage = { KINDS, WHOLE, apply, sunk, settle, worldMatrix, indoor, shear, rubble, LEAN };
})(typeof window !== 'undefined' ? window : globalThis);
