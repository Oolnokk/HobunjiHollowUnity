// RuinJumpShaft — the shaft traversal for generated ruins: a staircase of
// free-jump platforms spiralling up the empty central chamber, from the ground
// (or the gallery of one story) to the gallery of the next. Replaces the
// reaching-obelisk timing puzzle with plain Zelda-style jumping.
//
//   compose()  pure layout + proof. Every hop is checked against the real
//              PlayerJump constants (launch speed, gravity, air speed).
//   mount()    stone slabs + DynamicSurfaces supports, plus the theme's hazards:
//                tothal   every platform is ice (slippery, drift-prone)
//                hronal   some platforms are exactly the pillar blast radius
//                         wide and carry an exploding pillar
//                kanthic  wide platforms almost fully covered in plasm, with
//                         clear entry/exit columns and single clear stepping
//                         tiles in between (a jump puzzle inside the jump puzzle)
//
// The runtime object deliberately exposes the same read surface the old
// obelisk runtime did (columns, isVoidAt, pitY, plan.physics, tradition,
// getState, tick, dispose) so the ruin's existing airborne/fall reconciler
// drives it unchanged. The ground story is a gallery over a death pit; landing on a
// platform or gallery after a fall is survivable (fall damage).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RuinJumpShaft = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';
  const root = typeof self !== 'undefined' ? self : globalThis;
  const supportPillars = typeof module === 'object' && module.exports
    ? require('./ruin-shaft-support-pillars.js') : root.RuinShaftSupportPillars; // Authoring-driven structural visuals; jump/pit physics remain here.
  const TRAVERSAL = 'jumpPlatforms';
  // PlayerJump.CONFIG (docs/js/player-jump.js). Duplicated on purpose: the
  // layout proof must run under node without the browser module.
  const LAUNCH_VY = 6.25 / Math.SQRT2, GRAVITY = 11.8, AIR_SPEED = 3.15;
  const RISE = 0.55; // Per-hop rise; PlayerJump's comfortable ledge rise is ~0.71.
  const THICKNESS = 0.45;
  const GALLERY = 5; // Same gallery width as ShaftHub (balcony thickness never changes).
  const EDGE = 0.45; // Clear strip between a platform edge and the gallery drop.
  const GAP = 1.0; // Preferred edge-to-edge gap (jump reach is ~1.9).
  const MIN_SIZE = 1.1, MAX_SIZE = 6; // Big chambers get big, forgiving slabs rather than long gaps.
  const PILLAR_RADIUS = 3.1; // js/dev-random-ruin-lich-themes.js PILLAR_RADIUS.
  const PILLAR_HEIGHT = 2.4;
  const FIXTURE_MARGIN = .12; // Keeps central fixtures inside each slab's walkable perimeter, including the smallest ice pads.
  const SAFE_GAP_FRACTION = 0.85;
  const FALL_SAFE_DROP = 3, FALL_DAMAGE_PER_UNIT = 3.2;
  const WING_DEATH_DEPTH = 3; // Preferred depth, reduced when a lower story's ceiling needs room.
  const PIT_BASIN_THICKNESS=.4, PIT_BASIN_CENTER_OFFSET=.22; // Shared visual basin dimensions.
  const PIT_UNDERSIDE=PIT_BASIN_THICKNESS/2+PIT_BASIN_CENTER_OFFSET;
  const WING_PIT_CLEARANCE=.25; // Minimum vertical air gap between basin underside and lower roof.
  const MIN_WING_PIT_DEPTH=.75; // The fatal plane is .5 below the bank; never build a shallower hazard than that.
  const DEATH_DEPTH = 8; // Pit bottom sits this far below the ground gallery.

  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
  const reach = rise => { // Horizontal travel of a jump that lands `rise` above take-off.
    const disc = LAUNCH_VY * LAUNCH_VY - 2 * GRAVITY * rise;
    return disc <= 0 ? 0 : AIR_SPEED * (LAUNCH_VY + Math.sqrt(disc)) / GRAVITY;
  };
  const SIDE_INDEX = { N: 0, E: 1, S: 2, W: 3 };

  // Point on the reference square's perimeter. Sides run N(west->east), E(north->south),
  // S(east->west), W(south->north), i.e. clockwise seen from above (+z is south).
  function perimeterPoint(u, half) {
    const side = half * 2, t = ((u % (side * 4)) + side * 4) % (side * 4), k = Math.floor(t / side), a = t - k * side;
    if (k === 0) return { x: -half + a, z: -half, side: 'N', axis: 'x' };
    if (k === 1) return { x: half, z: -half + a, side: 'E', axis: 'z' };
    if (k === 2) return { x: half - a, z: half, side: 'S', axis: 'x' };
    return { x: -half, z: half - a, side: 'W', axis: 'z' };
  }

  const edgeGap = (a, b) => {
    const gx = Math.max(0, Math.abs(a.x - b.x) - (a.w + b.w) / 2), gz = Math.max(0, Math.abs(a.z - b.z) - (a.d + b.d) / 2);
    return Math.hypot(gx, gz);
  };

  function compose(options = {}) {
    const o = { shaft: 19, wall: 8, spacing: 8, floors: 2, seed: 1, originX: 0, originZ: 0, baseY: 0, theme: null, entranceSide: 'S', ...options };
    if (!Number.isInteger(o.spacing) || o.spacing < 4 || o.shaft < 17 || o.floors < 2 || o.floors > 5)
      throw new Error('Jump shaft needs a 17+ cell shaft and 2-5 floors.');
    const centre = { x: o.originX + o.wall + o.shaft / 2, z: o.originZ + o.wall + o.shaft / 2 };
    const C = o.shaft - 2 * GALLERY; // Empty central chamber.
        const rises = Math.ceil(o.spacing / RISE), n = rises - 1, dy = o.spacing / rises;
    const theme = String(o.theme || '').toLowerCase();
    const entry = SIDE_INDEX[String(o.entranceSide || 'S').toUpperCase()] ?? 2;
    const platforms = [], routes = [];
    for (let story = 0; story < o.floors - 1; story++) {
      const y0 = o.baseY + story * o.spacing;
      // Item kinds along the loop. Hazard platforms avoid the first and last hop
      // (the player needs a plain, safe take-off and landing next to the gallery).
      const kinds = Array.from({ length: n }, () => 'plain');
      if (theme === 'tothal') kinds.fill('ice');
      else if (theme === 'hronal') {
        const count = clamp(Math.round(n / 5), 1, 3);
        for (let k = 0; k < count; k++) kinds[clamp(Math.round((k + 1) * (n + 1) / (count + 1)) - 1, 1, n - 2)] = 'pillar';
      } else if (theme === 'kanthic') {
        const count = clamp(Math.round(n / 6), 1, 3);
        for (let k = 0; k < count; k++) kinds[clamp(Math.round((k + 1) * (n + 1) / (count + 1)) - 1, 1, n - 2)] = 'plasm';
      }
      const wideLength = C >= 17 ? 7 : 5, wideCross = 3;
      const fixedSize = kind => kind === 'pillar' ? PILLAR_RADIUS : kind === 'plasm' ? wideLength : 0;
      // Plain platforms follow a square path whose half-side shrinks with their size
      // (their outer edge always sits EDGE from the gallery drop), so solve both together:
      //   8*(lim - p/2) = fixed + flex*p + (n+1)*gap
      const lim = C / 2 - EDGE;
      const fixedTotal = kinds.reduce((sum, k) => sum + fixedSize(k), 0), flexCount = kinds.filter(k => !fixedSize(k)).length;
      let gap = GAP, plain = (8 * lim - fixedTotal - (n + 1) * gap) / (flexCount + 4);
      if (plain < MIN_SIZE) { plain = MIN_SIZE; gap = Math.max(.55, (8 * lim - 4 * plain - fixedTotal - flexCount * plain) / (n + 1)); }
      if (plain > MAX_SIZE) { plain = MAX_SIZE; gap = (8 * lim - 4 * plain - fixedTotal - flexCount * plain) / (n + 1); }
      const pathHalf = lim - plain / 2, startSide = story === 0 ? entry : (entry + story) % 4;
      let u = startSide * pathHalf * 2 + pathHalf; // First platform: midpoint of the start side.
      const ids = [];
      // Place a platform of `kind` at path position u: slabs hug the gallery drop
      // (their outer edge sits EDGE inside it), wide plasm slabs align to whole tiles.
      const place = (kind, u, i) => {
        const ref = perimeterPoint(u, pathHalf), s = fixedSize(kind) || plain;
        let w = s, d = s;
        if (kind === 'plasm') { if (ref.axis === 'x') { w = wideLength; d = wideCross; } else { w = wideCross; d = wideLength; } }
        let px = clamp(ref.x, -(lim - w / 2), lim - w / 2), pz = clamp(ref.z, -(lim - d / 2), lim - d / 2);
        if (ref.side === 'N') pz = -(lim - d / 2); else if (ref.side === 'S') pz = lim - d / 2;
        else if (ref.side === 'E') px = lim - w / 2; else px = -(lim - w / 2);
        let x = centre.x + px, z = centre.z + pz;
        if (kind === 'plasm') { x = Math.round(x - w / 2) + w / 2; z = Math.round(z - d / 2) + d / 2; } // Plasm tiles are whole world tiles.
        return { id: `jf${story}-p${i}`, floor: story, index: i, kind, x, z, w, d, y: y0 + (i + 1) * dy, side: ref.side, axis: ref.axis };
      };
      // Lay the whole story out for a given kind list. Returns the records and whether every
      // wide plasm slab landed on a straight stretch (its long axis cannot turn a corner).
      const layout = (list) => {
        let cursor = u, previous = null, valid = true;
        const records = [];
        for (let i = 0; i < n; i++) {
          const kind = list[i];
          let record = place(kind, cursor, i);
          const target = gap + (kind === 'pillar' || previous?.kind === 'pillar' ? .35 : 0) // A pillar blast must not reach the previous slab.
            - (kind === 'plasm' || previous?.kind === 'plasm' ? .45 : 0); // Plasm slabs snap to whole tiles, which can add up to a tile of gap.
          if (previous) for (let guard = 0; guard < 4000 && edgeGap(previous, record) < target; guard++) record = place(kind, cursor += .05, i);
          if (kind === 'plasm') {
            const rel = record.axis === 'x' ? record.x - centre.x : record.z - centre.z, len = record.axis === 'x' ? record.w : record.d;
            if (Math.abs(rel) > lim - len / 2 - .6) valid = false;
          }
          records.push(record);
          previous = record;
        }
        return { records, valid };
      };
      let chosen = layout(kinds);
      if (theme === 'kanthic') {
        const wanted = kinds.map((k, i) => k === 'plasm' ? i : -1).filter(i => i >= 0);
        const plainKinds = kinds.map(() => 'plain');
        const slots = [];
        for (const base of wanted) {
          let picked = null;
          for (const shift of [0, 1, -1, 2, -2, 3, -3]) {
            const at = base + shift;
            if (at < 1 || at > n - 2 || slots.some(sl => Math.abs(sl - at) < 3)) continue;
            const trial = plainKinds.slice(); for (const sl of slots) trial[sl] = 'plasm'; trial[at] = 'plasm';
            if (layout(trial).valid) { picked = at; break; }
          }
          if (picked !== null) slots.push(picked);
        }
        const finalKinds = plainKinds.slice(); for (const sl of slots) finalKinds[sl] = 'plasm';
        chosen = layout(finalKinds);
      }
      for (const record of chosen.records) {
        if (record.kind === 'plasm') record.tiles = plasmTiles(record, record.axis, record.side === 'N' || record.side === 'E'); // N and E sides run toward +x/+z.
        const fixtureSize = Math.min(1.05, record.w - FIXTURE_MARGIN * 2, record.d - FIXTURE_MARGIN * 2); // Size shared by props on Tothal, Hronal and Kanthic platforms.
        record.fixtureSlot = { x: record.x, y: record.y, z: record.z, w: fixtureSize, d: fixtureSize,
          occupiedBy: record.kind === 'pillar' ? 'explodingPillar' : record.kind === 'plasm' ? 'plasm' : null }; // A pillar/plasm occupies the slot by default but can be replaced while composing.
        platforms.push(record);
        ids.push(record.id);
      }
      routes.push({ story, entryY: y0, exitY: y0 + o.spacing, platformIds: ids, rise: dy, startSide: ['N', 'E', 'S', 'W'][startSide] });
    }
    const plan = { method: TRAVERSAL, options: o, platforms, routes, centre, central: C,
      physics: { gravity: GRAVITY, reach: reach(dy), rise: dy }, pit: { bottomY: o.baseY - DEATH_DEPTH, style: 'tradition', depth: DEATH_DEPTH } }; // The ground story is a gallery over a death pit (as with the old obelisks).
    plan.checks = verify(plan);
    plan.ok = plan.checks.every(c => c.ok);
    return plan;
  }

  // Wide plasm slab, mostly plasm. Logical column a runs along the path
  // (a=0 is the entry end). Entry and exit each keep a couple of clear tiles;
  // single clear stepping tiles in between sit on alternating columns so every
  // hop is a short jump over plasm rather than a walk.
  function plasmTiles(p, axis, forward = true) {
    const along = axis === 'x' ? p.w : p.d, cross = axis === 'x' ? p.d : p.w;
    const x0 = Math.round(p.x - p.w / 2), z0 = Math.round(p.z - p.d / 2), tiles = [], clear = [];
    for (let a = 0; a < along; a++) for (let c = 0; c < cross; c++) {
      const col = forward ? a : along - 1 - a;
      const tx = axis === 'x' ? x0 + col : x0 + c, tz = axis === 'x' ? z0 + c : z0 + col;
      const isEntry = a === 0 && c <= 1, isExit = a === along - 1 && c >= cross - 2;
      const step = a > 0 && a < along - 1 && a % 2 === 0 && ((a / 2 - 1) % 2 === 0 ? c === Math.floor(cross / 2) : (c === 0 || c === cross - 1));
      if (isEntry || isExit || step) clear.push(tx + ',' + tz); else tiles.push({ x: tx, z: tz });
    }
    p.clearTiles = clear;
    return tiles;
  }


  function assignFixture(plan, platformId, fixtureKind) {
    // Hazard fixtures must be reserved before mount. Once a Hronal pillar or
    // Kanthic plasm slab exists, changing only the plan would leave the live
    // hazard behind. Harmless props on ice/plain slabs can be reserved later.
    const kind = String(fixtureKind || '').trim();
    if (!/^[a-z][a-z0-9-]{0,40}$/i.test(kind)) return null;
    const platform = plan?.platforms?.find?.(p => p.id === platformId);
    const slot = platform?.fixtureSlot;
    if (!slot || (slot.occupiedBy && !['explodingPillar', 'plasm', kind].includes(slot.occupiedBy))) return null;
    const replacesHazard = platform.kind === 'pillar' || platform.kind === 'plasm';
    if (replacesHazard && (plan.mounted || plan.hazardsMounted)) return null;
    if (slot.occupiedBy === kind) return slot;
    const old = {kind:platform.kind, originalKind:platform.originalKind, tiles:platform.tiles,
      clearTiles:platform.clearTiles, occupiedBy:slot.occupiedBy, checks:plan.checks, ok:plan.ok}; // Undo an invalid assignment atomically.
    if (replacesHazard) {
      platform.originalKind = platform.kind; // Debugging records whether a pillar or plasm patch was swapped.
      platform.kind = 'plain'; // Preserve every dimension and the already verified jump route.
      delete platform.tiles; delete platform.clearTiles;
    }
    slot.occupiedBy = kind;
    const checks = verify(plan);
    if (!checks.every(check => check.ok)) {
      platform.kind = old.kind;
      if (old.originalKind === undefined) delete platform.originalKind;
      else platform.originalKind = old.originalKind;
      if (old.tiles === undefined) delete platform.tiles; else platform.tiles = old.tiles;
      if (old.clearTiles === undefined) delete platform.clearTiles; else platform.clearTiles = old.clearTiles;
      slot.occupiedBy = old.occupiedBy;
      plan.checks = old.checks; plan.ok = old.ok;
      return null;
    }
    plan.checks = checks; plan.ok = true;
    return slot;
  }

  function verify(plan) {
    const checks = [], add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail || '' });
    const limit = plan.physics.reach * SAFE_GAP_FRACTION;
    for (const route of plan.routes) {
      const list = route.platformIds.map(id => plan.platforms.find(p => p.id === id));
      add(`story${route.story}-hasPlatforms`, list.length >= 3);
      add(`story${route.story}-rise`, route.rise <= RISE + 1e-6 && route.rise > .2, `rise ${route.rise.toFixed(3)}`);
      let worst = 0;
      for (let i = 1; i < list.length; i++) worst = Math.max(worst, edgeGap(list[i - 1], list[i]));
      add(`story${route.story}-hopGaps`, worst <= limit, `worst gap ${worst.toFixed(2)} of ${limit.toFixed(2)}`);
      const lim = plan.central / 2;
      add(`story${route.story}-inside`, list.every(p => Math.abs(p.x - plan.centre.x) + p.w / 2 <= lim + 1e-6 && Math.abs(p.z - plan.centre.z) + p.d / 2 <= lim + 1e-6));
      add(`story${route.story}-ends`, Math.abs(list[0].y - route.entryY - route.rise) < 1e-6 && Math.abs(route.exitY - list[list.length - 1].y - route.rise) < 1e-6);
      const pillars = list.filter(p => p.kind === 'pillar');
      add(`story${route.story}-pillarSpacing`, pillars.every(p => {
        const i = list.indexOf(p), prev = list[i - 1];
        return !prev || Math.hypot(prev.x - p.x, prev.z - p.z) >= PILLAR_RADIUS + .25; // The previous platform's centre is outside the blast.
      }));
      for (const p of list.filter(q => q.kind === 'plasm')) {
        const clearKeys = new Set(p.clearTiles), neighbour = [[1, 0], [-1, 0], [0, 1], [0, -1]];
        const ok = p.tiles.length >= p.clearTiles.length * 1.8 && p.clearTiles.length >= 5; // Mostly plasm: entry/exit tiles plus stepping tiles.
        add(`story${route.story}-${p.id}-plasmMostly`, ok, `${p.tiles.length} plasm / ${p.clearTiles.length} clear`);
        const hasIsland = p.clearTiles.some(k => { const [x, z] = k.split(',').map(Number); return !neighbour.some(([dx, dz]) => clearKeys.has((x + dx) + ',' + (z + dz))); });
        add(`story${route.story}-${p.id}-steppingTiles`, hasIsland);
      }
    }
    add('fixtureSlots', plan.platforms.every(p => p.fixtureSlot && p.fixtureSlot.w >= .8 && p.fixtureSlot.d >= .8 &&
      p.fixtureSlot.x === p.x && p.fixtureSlot.y === p.y && p.fixtureSlot.z === p.z &&
      p.fixtureSlot.w <= p.w - FIXTURE_MARGIN * 2 + 1e-6 && p.fixtureSlot.d <= p.d - FIXTURE_MARGIN * 2 + 1e-6));
    add('uniqueIds', new Set(plan.platforms.map(p => p.id)).size === plan.platforms.length);
    return checks;
  }

  // ---------------------------------------------------------------- runtime
  function platformSlabBlocksAt(platforms,x,z,half,feet,verticalRadius=null){
    if(!Number.isFinite(feet))return false;
    const radius=Math.max(0,Number(half)||0); // Shared mover half-width, also used by point/projectile probes.
    const pointHalf=verticalRadius==null?null:Math.max(.025,Number(verticalRadius)||0); // Height-aware callers are small volumes, not full-height bodies.
    const bottom=pointHalf===null?feet+.055:feet-pointHalf;
    const top=pointHalf===null?feet+1.25:feet+pointHalf; // A grounded actor can stand ON a slab; a projectile can clear it from below.
    for(const p of platforms||[]){
      if(bottom>=p.y-.001||top<=p.y-THICKNESS+.001)continue;
      if(x+radius<=p.x-p.w/2||x-radius>=p.x+p.w/2
        ||z+radius<=p.z-p.d/2||z-radius>=p.z+p.d/2)continue;
      return true; // An adjacent stone platform's sides block a roll/lunge at the actual platform height.
    }
    return false;
  }

  function platformSlabBlocker(platforms,getPlayerY,enabled){
    // The same provider handles both shaft layouts; no new collider or support registry.
    return {
      area:'map_i_dev_random_ruin',
      enabled,
      blocksBox:(x,z,half,worldY)=>{
        const explicitY=worldY!=null?Number(worldY):NaN; // Height-aware probes use their supplied volume center.
        if(Number.isFinite(explicitY))return platformSlabBlocksAt(platforms,x,z,half,explicitY,half);
        const supportY=Number(getPlayerY?.()); // Heightless forced movement uses the current player support.
        return platformSlabBlocksAt(platforms,x,z,half,supportY);
      },
      wallRecoveryBlocks:(x,z,half,feetY)=>{
        const verticalHalf=Math.max(.025,half); // Match the actual finite slab probe's minimum vertical radius.
        return platformSlabBlocksAt(platforms,x,z,half,feetY+verticalHalf+.055,verticalHalf);
      },
    };
  }

  function wingPitDepth(storySpacing,lowerCeilingHeight){
    if(![storySpacing,lowerCeilingHeight].every(Number.isFinite))throw new Error('Invalid wing pit clearance inputs');
    const available=storySpacing-lowerCeilingHeight-PIT_UNDERSIDE-WING_PIT_CLEARANCE;
    const depth=Math.min(WING_DEATH_DEPTH,Math.floor((available+1e-9)*100)/100); // Round down, never exceed clearance.
    if(depth<MIN_WING_PIT_DEPTH)throw new Error('Insufficient vertical clearance for a wing death pit: '+available);
    return depth;
  }

  // Both the shaft and wing rooms own this exact tradition-specific basin; the bed is never a walkable support.
  function buildDeathPit({THREE,group,owned,materials,DS,scope,id,bounds,topY,bottomY,tradition,seed=0,name='death-pit',plasmLabel=id,storyY}) {
    const basic=(color,extra={})=>{const m=new THREE.MeshBasicMaterial({color,...extra});materials.push(m);return m;};
    const makeStone=()=>root.ProceduralFurniture?.makePartMaterial?.({materialTexture:'carved_smooth.png',materialLighting:'unlit',materialFillMode:'never',color:'#726d63'})||new THREE.MeshBasicMaterial({color:0x726d63});
    const firstOwned=owned.length; // Mark only this basin's meshes as non-navigation geometry.
    const pitY = bottomY, sizeX = bounds.maxX-bounds.minX, sizeZ = bounds.maxZ-bounds.minZ; // Rectangular wings and square shafts share the same geometry.
    const cx=(bounds.minX+bounds.maxX)/2, cz=(bounds.minZ+bounds.maxZ)/2;
    const basin = new THREE.Mesh(new THREE.BoxGeometry(sizeX, PIT_BASIN_THICKNESS, sizeZ), basic(0x211c1b));
    basin.position.set(cx, pitY - PIT_BASIN_CENTER_OFFSET, cz); basin.name = name+'-death-pit'; group.add(basin); owned.push(basin);
    // The basin's four sides, from below its bed up to the ground gallery. Without them the 8-unit drop was open
    // to the black void on every side (and a fall showed straight past the gallery). Same patch-stretched carved
    // stone as the shaft masonry (RuinWallFaces); faces point into the pit only. Visual only: the pit stays fatal.
    const Faces = root.RuinWallFaces || (typeof module === 'object' && module.exports ? require('./ruin-wall-faces.js') : null);
    if (Faces?.pitWallQuads && THREE.BufferGeometry) {
      const wallStone = makeStone(); materials.push(wallStone); // Own material: the slab floor x-ray uniforms must not reach the pit walls.
      const pitWalls = new THREE.Mesh(Faces.toGeometry(THREE, Faces.pitWallQuads({ minX: bounds.minX, minZ: bounds.minZ, sizeX, sizeZ, bottom: pitY - PIT_UNDERSIDE, top: topY })), wallStone);
      pitWalls.name = name+'-death-pit-walls';
      pitWalls.layers?.disable?.(1); // Each stretched carved-stone patch carries its own ink: no generated shell outline.
      group.add(pitWalls); owned.push(pitWalls);
    }
    if (tradition !== 'kanthic') {
      const sheet = new THREE.Mesh(new THREE.PlaneGeometry(sizeX, sizeZ), basic(tradition === 'tothal' ? 0xb7ecfa : 0xff4215));
      sheet.rotation.x = -Math.PI / 2; sheet.position.set(cx, pitY + .03, cz); sheet.name = name+'-' + tradition + '-hazard'; group.add(sheet); owned.push(sheet);
    }
    if (tradition === 'tothal' && root.IceStalagmiteCoverage?.build) {
      const iceScale=Math.min(1,(topY-bottomY-.30-.04)/2.2); // Tips remain >= .30 below the bank, including their .04 lift.
      const ice = root.IceStalagmiteCoverage, tempMaterial = basic(0xffffff, { transparent: true, opacity: 0, depthWrite: false });
      const chunk = 8, width = Math.floor(sizeX), depth = Math.floor(sizeZ), baseX = cx-width/2, baseZ = cz-depth/2;
      for (let dz = 0; dz < depth; dz += chunk) for (let dx = 0; dx < width; dx += chunk) {
        const source = new THREE.Group(), cubes = [];
        for (let zz = dz; zz < Math.min(depth, dz + chunk); zz++) for (let xx = dx; xx < Math.min(width, dx + chunk); xx++) {
          const cube = new THREE.Mesh(new THREE.BoxGeometry(1, .02, 1), tempMaterial);
          cube.position.set(xx + .5, 0, zz + .5); cube.userData.authoredPartId = 'ice-death-cube-' + xx + '-' + zz; source.add(cube); cubes.push(cube);
        }
        const growth = ice.build(THREE, source, { kind: 'iceStalagmites', seed: seed + dx * 131 + dz * 17, count: Math.min(64, cubes.length), density: 1, iceCluster: 3, radius: .28,
          iceHeightMin: .65*iceScale, iceHeightMax: 2.2*iceScale, iceRoughness: .27, iceOpacity: .92, color: '#c2e8fb', iceEngulf: .45, iceFootprintPadding: .06, iceFacets: 5, iceTipSharpness: .84, iceLean: .14, target: 'all' });
        growth.position.set(baseX + dx, pitY + .04, baseZ + dz); group.add(growth);
        growth.traverse(node => { if (node.isMesh) {owned.push(node);if(node.material)materials.push(node.material);} });
        for (const cube of cubes) cube.geometry.dispose();
      }
    }
    for(let i=firstOwned;i<owned.length;i++){
      owned[i].userData ||= {};
      owned[i].userData.devRuinFootprintIgnore=true;
    }
    DS?.registerPit?.({id,scope,bounds,storyY,bottomY});
    let plasm=null; // The canonical Kanthic patch is mounted once the theme world exists.
    let disposed=false;
    return {
      attachPlasm(){
        if(disposed)return false;
        if(tradition!=='kanthic'||plasm)return true;
        const themes=root.DevRandomRuinLichThemes;
        if(themes?.activeTheme?.()!==tradition)return false;
        const tiles=[];
        for(let z=Math.floor(bounds.minZ);z<Math.ceil(bounds.maxZ);z++)for(let x=Math.floor(bounds.minX);x<Math.ceil(bounds.maxX);x++)tiles.push({x,z,y:bottomY});
        plasm=themes.createPlasmPatch?.(tiles,{permanent:true,ignoreClear:true,label:plasmLabel,...(Number.isFinite(storyY)?{parent:group}:{})})||null;
        return !!plasm;
      },
      plasmAttached:()=>!!plasm,
      dispose(){if(disposed)return;disposed=true;plasm?.dispose?.();plasm=null;DS?.remove?.(id);}
    };
  }

  function mount(plan, deps = {}) {
    if (!plan?.ok) throw new Error('Cannot mount an unverified jump shaft.');
    const { THREE, DynamicSurfaces: DS, parent } = deps;
    if (!THREE?.Group || !parent?.add || !DS?.registerSurface) throw new Error('Jump shaft runtime dependencies are missing.');
    const scope = deps.scope || 'shaft-obelisks'; // Same support id prefix the ruin's airborne reconciler already resolves.
    const group = new THREE.Group(); group.name = 'jump-shaft'; parent.add(group);
    const tradition = String(deps.tradition || plan.options.theme || 'hronal').toLowerCase();
    const owned = [], materials = [], columns = new Map();
    const platformEngravings=[]; // Each Kanthic slab owns its top-face glyph surfaces and disposable atlases.
    const makeStone = () => root.ProceduralFurniture?.makePartMaterial?.({ materialTexture: 'carved_smooth.png', materialLighting: 'unlit', materialFillMode: 'never', color: '#726d63' })
      || new THREE.MeshBasicMaterial({ color: 0x726d63 }); // Slabs and pillars reuse the same finish and cached PNG.
    const stone = makeStone(), pillarStone = makeStone(); // Floor x-ray uniforms affect slabs only.
    materials.push(stone, pillarStone);
    const basic = (color, extra = {}) => { const m = new THREE.MeshBasicMaterial({ color, ...extra }); materials.push(m); return m; };
    const iceMaterial = basic(0x8bcdf5, { transparent: true, opacity: .42, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const tradeTrim = { tothal: 0xb7ecfa, hronal: 0xff7a30 }[tradition] || 0xb7ecfa;
    const trimMaterial = tradition === 'kanthic' ? null : basic(tradeTrim, { transparent: true, opacity: .55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }); // Offset keeps the sheet from flickering against the slab top.
    const cx = plan.centre.x, cz = plan.centre.z, half = plan.central / 2;
    const deathPit = buildDeathPit({THREE, group, owned, materials, DS, scope, id:scope+'-death-pit',
      bounds:{minX:cx-half,maxX:cx+half,minZ:cz-half,maxZ:cz+half}, topY:plan.options.baseY,
      bottomY:plan.pit.bottomY, tradition, seed:plan.options.seed, name:'jump-shaft', plasmLabel:'shaft-pit'});
    for (const p of plan.platforms) {
      const holder = new THREE.Group(); holder.name = p.id; holder.position.set(p.x, p.y, p.z); group.add(holder);
      const slab = new THREE.Mesh(new THREE.BoxGeometry(p.w, THICKNESS, p.d), stone);
      slab.userData.hobunjiGroundTopFacesOnly = true; // Only the walkable face participates in same-level x-ray.
      slab.userData.ruinShaftPlatform = true; // Fog uses the physical slab's transformed bounds to clip wall engravings, even after TileSpan replaces its geometry.
      slab.position.y = -THICKNESS / 2; slab.name = p.id + '-stone';
      supportPillars?.stretchStoneFaces?.(slab);
      if(tradition==='kanthic'){
        const motifUrl=root.RuinEmblem?.MOTIFS?.kanthic||'assets/patterns/motif_harlyao_glyph_ignorance.png'; // Reuse the actual Kanthic tradition motif.
        root.FurniturePatternSurfaces?.applyPart?.(slab,{patternSurfaces:[{
          slot:'top',selector:'top',mode:'engraving',pattern:{motifUrl},
          scale:0.9,opacity:.55,palette:['#aaa1bc','#d9c8ff'],
          glowColor:'#d6c9ff',glowIntensity:1.35,glowPulseDepth:.06,
          maxAtlasPx:256,tilePx:192, // Bound individual slab textures and retain readable repeat density on mobile.
        }]});
        platformEngravings.push(...slab.children.filter(child=>child.userData?.furniturePattern));
      }
      holder.add(slab); owned.push(slab);
      // Kanthic slabs show the actual oil on hazardous tiles and bare stone on safe ones.
      // Hronal and Tothal use a top-facing trim so it is hidden from the floor below.
      if (trimMaterial) {
        const lip = new THREE.Mesh(new THREE.PlaneGeometry(p.w + .04, p.d + .04), p.kind === 'ice' ? iceMaterial : trimMaterial); // Carries the tradition's surface treatment.
        lip.userData.hobunjiGroundTopFacesOnly = true; // The ice/trim overlay follows the slab's floor replay.
        lip.rotation.x = -Math.PI / 2; lip.position.y = .014; lip.renderOrder = 2; lip.name = p.id + '-trim'; holder.add(lip); owned.push(lip);
      }
      const record = { ...p, width: Math.max(p.w, p.d), holder, baseY: p.y - THICKNESS, moving: false };
      columns.set(p.id, record);
      DS.registerSurface({ id: scope + '-' + p.id, scope, topY: p.y, priority: 4,
        bounds: { minX: p.x - p.w / 2, maxX: p.x + p.w / 2, minZ: p.z - p.d / 2, maxZ: p.z + p.d / 2 } });
    }
    const platformSupports = supportPillars?.mount?.(plan,{ THREE, parent: group, slabThickness: THICKNESS, material: pillarStone }); // Grounded authored pillar per slab, no new landing supports/blockers.
    let disposed = false, hazardsAttached = false, plasmHandles = [], fallEvents = 0;
    const slabBlockerId=scope+'-platform-slabs'; // Reuses the ordinary forced-movement blocker registry and is removed on disposal.
    const footprintBlockers=root.AreaFootprintBlockers; // One shared authority for walking, dodging, lunging and creatures.
    footprintBlockers?.register?.(slabBlockerId,platformSlabBlocker(plan.platforms,()=>deps.getPlayerY?.(),()=>!disposed));
    const pillarRecords = [], attachedPillars = new Set(), attachedPlasm = new Set(); // Retry an incomplete theme mount without duplicating hazards.
    // The theme composer (lich-themes) owns pillar/plasm behaviour; it may not
    // have built its world yet when the shaft mounts, so attach on first ticks.
    const attachHazards = () => {
      const themes = root.DevRandomRuinLichThemes;
      if (!themes || themes.activeTheme?.() !== tradition) return false;
      if (tradition === 'hronal') {
        for (const p of plan.platforms) if (p.kind === 'pillar' && !attachedPillars.has(p.id)) {
          const record = themes.addPlatformPillar?.({ x: p.x, z: p.z, y: p.y, height: PILLAR_HEIGHT, id: 'jump-' + p.id });
          if (!record) return false;
          attachedPillars.add(p.id); pillarRecords.push(record);
        }
      } else if (tradition === 'kanthic') {
        if (!deathPit.attachPlasm()) return false;
        for (const p of plan.platforms) if (p.kind === 'plasm' && !attachedPlasm.has(p.id)) {
          const handle = themes.createPlasmPatch?.(p.tiles.map(t => ({ x: t.x, z: t.z, y: p.y })), { permanent: true, ignoreClear: true });
          if (!handle) return false;
          attachedPlasm.add(p.id); plasmHandles.push(handle);
        }
      }
      plan.hazardsMounted = true; // Subsequent fixture assignments must not silently orphan mounted hazards.
      return true;
    };
    const playerOn = (p, x, z, y) => Math.abs(x - p.x) <= p.w / 2 + .05 && Math.abs(z - p.z) <= p.d / 2 + .05 && Math.abs(y - p.y) <= .35;
    const isIceAt = (x, z, y) => {
      for (const p of plan.platforms) if (p.kind === 'ice' && playerOn(p, x, z, Number.isFinite(y) ? y : p.y)) return true;
      return false;
    };
    const tick = () => {
      if (disposed || hazardsAttached) return;
      if (tradition === 'tothal' || attachHazards()) hazardsAttached = true; // Ice needs no external world.
    };
    const supportAt = (x, z, fromY = Infinity) => {
      let best = null;
      for (const p of columns.values()) if (Math.abs(x - p.x) < p.w / 2 && Math.abs(z - p.z) < p.d / 2 && p.y <= fromY + .5 && (!best || p.y > best.y)) best = { id: scope + '-' + p.id, y: p.y, pillar: p };
      return best;
    };
    const isVoidAt = (x, z) => Math.abs(x - cx) < half && Math.abs(z - cz) < half;
    const dispose = () => {
      if (disposed) return; disposed = true;
      plan.mounted = false; // The live scene no longer owns the slots, but hazardsMounted remains an explicit historical guard.
      deathPit.dispose();
      DS.clearScope(scope);
      footprintBlockers?.remove?.(slabBlockerId); // No slab side collision may outlive its jump-shaft geometry.
      for (const handle of plasmHandles) handle?.dispose?.();
      plasmHandles = [];
      platformSupports?.dispose?.(); // Free TileSpan's hidden geometries and prevent late load reattachment.
      group.parent?.remove(group);
      for(const engraving of platformEngravings){
        engraving.parent?.remove(engraving);
        engraving.geometry?.dispose?.();
        engraving.material?.dispose?.(); // Canonical material disposal also releases the atlas and paired glyph-glow pass.
      }
      platformEngravings.length=0;
      for (const node of owned) node.geometry?.dispose?.();
      for (const m of materials) m.dispose?.();
      columns.clear();
    };
    const state = () => ({ method: TRAVERSAL, active: false, beat: 0, measure: 0, moving: 0,
      // 'active' stays false: the ambient-music silencer keys on the obelisk beat clock.
      platforms: plan.platforms.length, engravedPlatformTops:platformEngravings.length, hazards: tradition, hazardsAttached, falls: fallEvents,
      fixtures: plan.platforms.filter(p => p.fixtureSlot?.occupiedBy
        && !['explodingPillar','plasm'].includes(p.fixtureSlot.occupiedBy)).map(p => [p.id, p.fixtureSlot.occupiedBy, p.originalKind || null]),
      route0: plan.platforms.filter(p => p.floor === 0).map(p => [p.kind, +p.x.toFixed(2), +p.z.toFixed(2), +p.y.toFixed(2), +p.w.toFixed(2), +p.d.toFixed(2)]), // Compact layout for on-device checks and headless drivers.
      pillars: pillarRecords.length, supportPillars: platformSupports?.getState?.() || null,
      plasmSlabs: plasmHandles.length+(deathPit.plasmAttached()?1:0), iceTiles: plan.platforms.filter(p => p.kind === 'ice').length, pit: 'death-pit' });
    plan.mounted = true; // Future Hronal/Kanthic requests cannot swap out already-rendered hazards.
    return {
      plan, method: TRAVERSAL, tick, dispose, columns, supportAt, isVoidAt, isIceAt, tradition, pitY: plan.pit.bottomY, softLanding: true,
      noteFall: () => { fallEvents++; }, getState: state,
      fallDamageFor: drop => drop <= FALL_SAFE_DROP ? 0 : (drop - FALL_SAFE_DROP) * FALL_DAMAGE_PER_UNIT,
    };
  }

  // Ice queries come from the theme's native movement (game.js asks lich-themes,
  // which asks here); only the currently mounted runtime answers.
  let active = null;
  const mountTracked = (plan, deps) => { active?.dispose?.(); const runtime = mount(plan, deps); const dispose = runtime.dispose; active = runtime; runtime.dispose = () => { if (active === runtime) active = null; dispose(); }; return runtime; };
  return Object.freeze({
    buildDeathPit, wingPitDepth, WING_DEATH_DEPTH, PIT_UNDERSIDE, WING_PIT_CLEARANCE, TRAVERSAL, RISE, GALLERY, PILLAR_RADIUS, reach, compose, verify, assignFixture, mount: mountTracked, plasmTiles, platformSlabBlocksAt, platformSlabBlocker, // Pure helper is also used by platform regression tests.
    THICKNESS, EDGE, FIXTURE_MARGIN, SAFE_GAP_FRACTION, DEATH_DEPTH, perimeterPoint, edgeGap, // Shared layout primitives for js/ruin-rope-shaft.js (same slabs, other layout).
    isIceAt: (x, z, y) => !!active?.isIceAt?.(x, z, y),
    flightBlockedAt:(x,z,radius,y,verticalRadius=radius)=>!!active&&platformSlabBlocksAt(active.plan.platforms,x,z,radius,y,verticalRadius), // Skeeri hit the same real slab volume as other flying projectiles.
    senseTargets: () => [],
  });
});
