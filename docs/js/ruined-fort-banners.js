// Huge, ragged copies of the watchhouse wall banner hung on ruined forts: one on
// each outer side of every tower (where the fort first faced outward) and one
// either side of the door. A rod tilts with the wall it is fixed to, while its
// cloth still hangs straight down, cut away where it would cross the rod. Where the ruin has
// tipped a wall out over it there is room to blow to and fro, and where the wall
// has tipped the other way it lies against the stone. js/ruined-forts.js hands
// over the wall as it really stands. Loaded before it.
(function (root) {
  'use strict';

  const WIDTH = 0.92, HEIGHT = 2.3; // The watchhouse banner is 0.4 x 1.0.
  // Rod to the wall face at its height: far enough out that the battered foot of
  // an upright wall never props the cloth, so only a tipped one takes it off plumb.
  const STANDOFF = 0.3;
  const ROD = 0.09;                 // Thickness of the rod; the cloth starts under it.
  const GAP = 0.05;                 // Cloth never comes nearer the wall than this.
  const GUST = 0.14, WIDE = 0.6;    // Swing out from rest against a wall, and at most where it hangs free.
  const RECIPE = 'config/furniture-authored/watchhouseWallBanner.json';
  const PIXELS = 576;               // Atlas pixels per unit of the watchhouse banner (authored at 768; eased for a dozen huge ones).

  // Which way each tower's outer walls face.
  const NORMALS = { n: [0, -1], s: [0, 1], w: [-1, 0], e: [1, 0] };

  // Where the banners hang, in local tiles, as the fort first stood:
  // { piece, x, z (on the wall face), nx, nz (outward), width, height, top }.
  function sites(plan, towerHeight) {
    const out = [];
    const add = (piece, box, side, offset, width, height, top) => {
      const [nx, nz] = NORMALS[side];
      const x = nx ? (nx < 0 ? box.x : box.x + box.w) : box.x + box.w / 2 + offset;
      const z = nz ? (nz < 0 ? box.y : box.y + box.h) : box.y + box.h / 2 + offset;
      const length = nx ? box.h : box.w;
      if (length >= width + 0.3) out.push({ piece, box, x, z, nx, nz, width, height, top });
    };
    if (plan.variant === 'tower') {
      const box = { x: 1, y: 1, w: 5, h: 5 };
      for (const side of ['n', 'w', 'e']) add(null, box, side, 0, WIDTH, HEIGHT, towerHeight);
      for (const offset of [-1.55, 1.55]) add(null, box, 's', offset, WIDTH, HEIGHT, towerHeight);
      return out;
    }
    for (const piece of plan.pieces) {
      const outer = /^tower_([ns])([ew])$/.exec(piece.id);
      if (outer) for (const side of outer.slice(1)) add(piece, piece, side, 0, WIDTH, HEIGHT, piece.height - 0.1);
      if (piece.door === 's') {
        const middle = plan.door.x + 0.5 - (piece.x + piece.w / 2);
        for (const offset of [-1.3, 1.3]) add(piece, piece, 's', middle + offset, WIDTH, HEIGHT, piece.height - 0.1);
      }
    }
    return out;
  }

  // How a banner can move, from the wall under its rod. `wall(d)` is how far the
  // wall stands out past the rod at depth d below it (negative: behind the
  // cloth). Angles are from plumb, positive away from the wall.
  function swing(wall, height) {
    const clear = angle => {
      for (let i = 1; i <= 12; i++) {
        const along = height * i / 12;
        if (along * Math.sin(angle) - GAP < wall(along * Math.cos(angle))) return false;
      }
      return true;
    };
    let step = -30;
    while (step < 60 && !clear(step * 0.02)) step++;
    const low = step * 0.02; // Whole steps, so plumb is exactly zero.
    const rest = Math.max(0, low), room = rest - low; // Plumb unless the wall holds it out.
    const high = rest + Math.max(GUST, Math.min(WIDE, room));
    return { low, rest, high };
  }

  // The bottom edge after years of weather: points [x, y] across a w x h canvas,
  // ragged tongues with a few deep slits.
  function ragEdge(rng, w, h) {
    const points = [[0, h * (0.86 + rng() * 0.08)]];
    const slits = new Set([2 + (rng() * 4 | 0), 8 + (rng() * 4 | 0)]);
    for (let i = 1; i < 14; i++) {
      const x = w * (i + (rng() - 0.5) * 0.5) / 14;
      if (slits.has(i)) points.push([x - w * 0.035, h * 0.9], [x, h * (0.66 + rng() * 0.12)], [x + w * 0.035, h * 0.92]);
      else points.push([x, h * (i % 2 ? 0.93 + rng() * 0.065 : 0.82 + rng() * 0.09)]);
    }
    points.push([w, h * (0.86 + rng() * 0.08)]);
    return points;
  }

  // The part of a plumb cloth that would cross a tilted rod: a triangle off the
  // top corner under the rod's lower end, on a w x h canvas. `slope` is the
  // rod's rise per unit toward the canvas's right; null when the rod is level.
  function wedge(slope, width, height, w, h) {
    const drop = Math.abs(slope) * width / height * h;
    if (drop < 0.5) return null;
    const low = slope > 0 ? 0 : w, high = slope > 0 ? w : 0;
    return [[low, drop], [high, 0], [low, 0]]; // [cut from, cut to, corner]
  }

  // The banner art with its foot torn away (those pixels left clear) and black
  // ink along the tears and the hemmed sides.
  function raggify(source, rng, cut = null) {
    const canvas = document.createElement('canvas');
    const w = canvas.width = source.width, h = canvas.height = source.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(source, 0, 0);
    const edge = ragEdge(rng, w, h);
    const trace = () => edge.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.globalCompositeOperation = 'destination-out';
    if (cut) {
      ctx.beginPath();
      ctx.moveTo(...cut[0]);
      ctx.lineTo(...cut[1]);
      ctx.lineTo(...cut[2]);
      ctx.closePath();
      ctx.fill();
    }
    ctx.beginPath();
    trace();
    ctx.lineTo(w, h + 1);
    ctx.lineTo(0, h + 1);
    ctx.closePath();
    ctx.fill();
    ctx.globalCompositeOperation = 'source-atop'; // Ink lands only on cloth that is left.
    ctx.strokeStyle = '#000';
    ctx.lineWidth = w * 0.09;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace();
    ctx.stroke();
    ctx.lineWidth = w * 0.07;
    ctx.strokeRect(0, 0, w, h);
    if (cut) {
      ctx.lineWidth = w * 0.09;
      ctx.beginPath();
      ctx.moveTo(...cut[0]);
      ctx.lineTo(...cut[1]);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
    return canvas;
  }

  let recipe = null, art = null;
  async function cloth() {
    art ||= (async () => {
      recipe ||= await (await root.fetch(RECIPE)).json();
      const part = recipe.parts.find(p => p.kind === 'banner'), record = part.patternSurfaces[0];
      const size = [Math.round(part.transform.sx * PIXELS), Math.round(part.transform.sy * PIXELS), PIXELS / 256]; // 256: one motif tile (FurniturePatternSurfaces).
      return root.FurniturePatternSurfaces.renderTile(record, null, size);
    })().catch(error => { art = null; throw error; });
    return art;
  }

  function woodMaterial(T) { // A plank with its own inked rim, stretched over each face of the rod.
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 32;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, 128, 32);
    ctx.fillStyle = '#60452c';
    ctx.fillRect(3, 4, 122, 24);
    const map = new T.CanvasTexture(canvas);
    map.colorSpace = T.SRGBColorSpace || map.colorSpace;
    return new T.MeshBasicMaterial({ map });
  }

  const textureOf = (T, canvas) => {
    const texture = root.HobunjiSpritePngSurface?.makeCanvasTexture?.(T, canvas, 'fort-banner') || new T.CanvasTexture(canvas);
    texture.wrapS = texture.wrapT = T.ClampToEdgeWrapping;
    return texture;
  };

  // A sphere about the geometry's own origin (the rod) that holds it at every angle it can swing to.
  function turningSphere(T, geometry) {
    const p = geometry.attributes.position;
    let reach = 0;
    for (let i = 0; i < p.count; i++) reach = Math.max(reach, Math.hypot(p.getX(i), p.getY(i), p.getZ(i)));
    return new T.Sphere(new T.Vector3(), reach);
  }

  // Adds the banners to `group`. `wallAt(site, depthBelowTop)` returns the world
  // point of the wall face there, as sunk and leaned. userData.dispose frees
  // everything the banners own.
  async function hang(T, group, list, wallAt, rng) {
    if (!list.length) return null;
    const source = await cloth();
    const banners = new T.Group(), owned = [];
    banners.name = 'RuinedFortBanners';
    const wood = woodMaterial(T);
    owned.push(wood.map, wood);
    for (const site of list) {
      const top = new T.Vector3(...wallAt(site, 0));
      const out = new T.Vector3(site.nx, 0, site.nz); // Sinking and leaning shear the wall; level outward stays put.
      const rod = top.clone().addScaledVector(out, STANDOFF);
      // How far the wall at `d` below the rod stands out past it.
      const wall = d => {
        const point = new T.Vector3(...wallAt(site, d));
        return point.sub(rod).dot(out);
      };
      const move = swing(wall, site.height);
      const pivot = new T.Group();
      pivot.position.copy(rod);
      pivot.rotation.y = Math.atan2(out.x, out.z); // Local +z is away from the wall.
      const slope = site.slope || 0, roll = Math.atan(slope);
      const rail = new T.Group(); // Fixed to the wall, so it sits as tipped as the masonry courses.
      rail.rotation.z = roll;
      const beam = new T.Mesh(new T.BoxGeometry((site.width + 0.16) / Math.cos(roll), ROD, ROD), wood);
      const geometry = new T.PlaneGeometry(site.width, site.height);
      // The cloth's higher corner reaches up to the rod; the other is cut to its line.
      geometry.translate(0, -site.height / 2 - ROD / 2 + Math.abs(slope) * site.width / 2, 0);
      const texture = textureOf(T, raggify(source, rng, wedge(slope, site.width, site.height, source.width, source.height)));
      const options = { side: T.DoubleSide, alphaTest: 0.5 };
      const material = root.HobunjiSpritePngSurface?.makeMaterial?.(T, texture, 'fort-banner', options) || new T.MeshBasicMaterial({ ...options, map: texture });
      material.map = texture;
      const sheet = new T.Mesh(geometry, material);
      sheet.name = 'RuinedFortBannerCloth';
      const phase = rng() * Math.PI * 2, middle = move.rest, reach = Math.max(move.high - middle, middle - move.low);
      sheet.userData.swing = move;
      sheet.rotation.x = -middle;
      geometry.boundingSphere = turningSphere(T, geometry); // It turns about its rod after culling looked.
      sheet.onBeforeRender = () => {
        const time = root.performance.now() / 1000;
        const wind = Math.sin(time * 1.25 + phase) * 0.7 + Math.sin(time * 2.9 + phase * 2.3) * 0.3;
        sheet.rotation.x = -Math.max(move.low, Math.min(move.high, middle + wind * reach));
        sheet.updateMatrixWorld(true);
      };
      beam.raycast = sheet.raycast = () => {}; // Cloth stops neither arrows nor the camera.
      const arm = new T.BoxGeometry(ROD, ROD, STANDOFF); // Holds the rod off the wall, one at each end.
      const arms = [-1, 1].map(end => {
        const bracket = new T.Mesh(arm, wood);
        bracket.position.set(end * (site.width / 2 + 0.04) / Math.cos(roll), 0, -STANDOFF / 2);
        bracket.raycast = () => {};
        return bracket;
      });
      rail.add(beam, ...arms);
      pivot.add(rail, sheet);
      banners.add(pivot);
      owned.push(texture, material, geometry, beam.geometry, arm);
    }
    banners.userData.dispose = () => { for (const item of owned) item.dispose(); };
    group.add(banners);
    return banners;
  }

  root.RuinedFortBanners = { sites, swing, wedge, ragEdge, raggify, turningSphere, hang, WIDTH, HEIGHT, STANDOFF };
})(typeof window !== 'undefined' ? window : globalThis);
