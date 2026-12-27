// Loot and purpose rooms in ruined forts: armories, a larder, a kitchen spit and
// an alchemy room. Things lie on authored furniture through the Furniture
// Author's surface placements (AuthoredFurniture.setItemPlacements) and are
// taken by aiming at them (FurnitureTableSystem service 'fortLoot').
// Floor pieces are laid out by js/ruined-fort-furnishing.js; js/ruined-forts.js
// owns the saved fort state. Loaded before js/ruined-forts.js.
(function (root) {
  'use strict';

  const SERVICE = 'fortLoot';
  // Indices into the interior room lists in js/ruined-forts.js. Which room is the
  // armory, larder, alchemy room or kitchen is RuinedFortFurnishing.purposes().
  const FORT_QUARTERS = [3, 7, 9, 5, 1]; // Barracks, inside the walls, captain's chamber, hall: odd pouches, unless given a purpose.
  const TOWER_GUARDROOM = 1;
  // Floor pieces this file draws (the rest of the furnishing plan is ordinary game furniture).
  const FLOOR = {
    fortFoodShelfFurniture: 'fortFoodShelf', fortCaskStackFurniture: 'fortCaskStack', fortWeaponTableFurniture: 'tableSmall',
  };
  const SHELF_HEIGHTS = [0.42, 0.8], HOOK_Y = 0.95, SLOT_U = [-0.33, -0.11, 0.11, 0.33], CASK_BOTTLES = 3;
  const SHELF_CAPS = { armory: 10, alchemy: 8 };

  const COMMON = [['fishingspear', 20], ['hatchet', 20], ['workhammer', 20], ['dagger', 20], ['fishingmace', 8]];
  const RARE = ['kylie', 'warCleaver', 'daggerSword', 'plainsSword', 'bshuakauitl', 'harlyaoLongsword', 'harlyaoBroadsword', 'warhammer'];
  const SHAPE_WEIGHTS = COMMON.concat(RARE.map(shape => [shape, 1.5]));
  const METAL_WEIGHTS = [['nativeCopper', 12], ['lowTinBronze', 18], ['tinBronze', 22], ['highTinBronze', 20], ['arsenicalBronze', 16], ['leadedBronze', 12]];
  const TABLE_ONLY = new Set(['dagger', 'fishingmace']);
  const SIDEWAYS = new Set(['fishingspear', 'bshuakauitl', 'plainsSword']); // Two-holder rack.
  // What must clear the bricks behind each holder: its weapon's reach across and up.
  const SEAT = { fortWeaponRack: { halfWidth: 0.62, seat: { proud: true, lifts: [-0.12, 0, 0.12], steps: 5 } },
    fortWeaponHook: { halfWidth: 0.16, seat: { proud: true, lifts: [-0.7, -0.45, -0.2, 0, 0.3], steps: 1 } } };
  const HEAD_UP = new Set(['hatchet', 'workhammer', 'warhammer', 'kylie', 'warCleaver']); // Turned over; the rest hang blade down.

  const SPECIAL_AMMO = [
    { name: 'Ammo Pouch', icon: '👝', amount: 2, sprite: 'pouch.png', color: 0x8a5a30 },
    { name: 'Powder Pouch', icon: '👝', amount: 2, sprite: 'pouch.png', color: 0x55606a },
    { name: 'Bolt Pouch', icon: '👝', amount: 3, sprite: 'pouch.png', color: 0x6b3a2a },
  ];
  // Larder stock: an item key, or a processing method and its input.
  const FOODS = [['heftroot'], ['needlegrain'], ['ongyums'], ['garlink'], ['drying', 'drenkirraMeat'], ['drying', 'drenkirraMeat'],
    ['vaseAging', 'garWolfMilk']];
  // What keeps its feet on a shelf, by its art: vessels, pouches, bunches, wheels, ore
  // and heaps. Other art (berries, fish, roots, ingots, mushrooms, scrolls, tablets)
  // lies flat in stacks. Things with no art are flat unless they are bulbs or buds.
  const STANDING_ART = new Set(['bottle_potion.png', 'bottle_wine.png', 'cheese.png', 'garlink_bunch.png', 'jar_empty.png',
    'jar_liquid.png', 'ongyum.png', 'ore.png', 'pile_dew.png', 'pile_needlegrain.png', 'pouch.png', 'powder.png', 'throwing_flask.png']);
  const stands = (key, def) => def?.spriteIcon ? STANDING_ART.has(def.spriteIcon) : /Bulb|Bud/.test(key);
  // Size differs a hair between made things, more between loose or grown ones, and
  // wildly between pouches and loose piles: no two should look alike at a glance.
  const MADE_ART = new Set(['bottle_potion.png', 'bottle_wine.png', 'throwing_flask.png', 'jar_empty.png', 'jar_liquid.png',
    'cheese.png', 'ingot.png', 'scroll.png', 'scroll_binding.png', 'stone_tablet.png']);
  const WILD_ART = new Set(['pouch.png', 'pile_needlegrain.png', 'pile_dew.png', 'powder.png']);
  const variation = art => (WILD_ART.has(art) ? 0.4 : MADE_ART.has(art) ? 0.025 : 0.12);
  const ART_PX = 128; // Longest side of a shelf sprite; heaps repeat these many times over.
  const DRINKS = [['barrelAging', 'needlegrain'], ['barrelAging', 'heftroot'], ['barrelAging', 'garWolfMilk']];
  const POTIONS = ['healingPotion', 'healingPotion', 'greaterHealingPotion', 'staminaPotion'];

  function hash(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return h >>> 0;
  }
  function makeRng(seed) {
    let a = seed >>> 0;
    return () => {
      a = a + 0x6d2b79f5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  const pick = (list, rng) => list[Math.floor(rng() * list.length)];
  function weighted(entries, rng) {
    let roll = rng() * entries.reduce((sum, [, w]) => sum + w, 0);
    for (const [value, w] of entries) if ((roll -= w) < 0) return value;
    return entries[entries.length - 1][0];
  }

  // Several things in one shelf slot, as offsets along (u) and across (v) the board.
  // A heap is laid outermost first: each next piece is higher and nearer the middle,
  // tipped up on its inner side as though leaning on what is under that edge, and
  // turned any old way. A cluster is standing things bunched a little unevenly.
  function heap(count, rng, radius = 0.06, rise = 0.016) {
    const start = rng() * Math.PI * 2;
    let height = 0.004;
    return Array.from({ length: count }, (_, i) => {
      const inward = count > 1 ? i / (count - 1) : 1;
      const r = radius * (1 - inward) * (0.8 + rng() * 0.4), a = start + i * 2.4 + (rng() - 0.5) * 0.7;
      return { u: Math.cos(a) * r, v: Math.sin(a) * r * 0.75, normal: i ? (height += rise * (0.7 + rng() * 0.6)) : height,
        angle: a, lean: 5 + rng() * 12, spin: rng() * 360, wobble: (rng() - 0.5) * 10, order: i };
    });
  }
  function cluster(count, rng, spread = 0.065) {
    return Array.from({ length: count }, (_, i) => ({
      u: (count > 1 ? i / (count - 1) * 2 - 1 : 0) * spread + (rng() - 0.5) * 0.025,
      v: (i % 2 ? -0.04 : 0.03) + (rng() - 0.5) * 0.025, order: i,
    }));
  }
  // Gives standing sprites on one board any facing at all without paint passing
  // through paint. From above each is a line, half its width either side of
  // (u, v); yaw is in degrees about the board's upright. columns, left to right,
  // give the [low, high] its art covers there (null where clear), so clear
  // margins may cross. A piece tries its own spot first, then wanders; one that
  // still has no room is left out (null). blocked: pieces already there (heaps).
  const GAP = 0.008, SOLID = Array(24).fill([0, 1]);
  const lineOf = ({ u, v, half, yaw }) => {
    const x = Math.cos(yaw * Math.PI / 180) * half, z = -Math.sin(yaw * Math.PI / 180) * half;
    return [u - x, v - z, u + x, v + z];
  };
  // Whether any painted column of a comes within GAP of painted column of b at a shared height.
  function touches(a, b) {
    const [px, py, qx, qy] = b.line, dx = qx - px, dy = qy - py, length = dx * dx + dy * dy || 1;
    return a.columns.some((column, i) => {
      if (!column) return false;
      const t = (i + 0.5) / a.columns.length;
      const x = a.line[0] + (a.line[2] - a.line[0]) * t, y = a.line[1] + (a.line[3] - a.line[1]) * t;
      const along = Math.max(0, Math.min(1, ((x - px) * dx + (y - py) * dy) / length));
      if (Math.hypot(x - px - dx * along, y - py - dy * along) >= GAP) return false;
      const other = b.columns[Math.min(b.columns.length - 1, Math.floor(along * b.columns.length))];
      return !!other && column[0] < other[1] && other[0] < column[1];
    });
  }
  const clash = (a, b) => touches(a, b) || touches(b, a);
  function settle(pieces, rng, bounds, blocked = []) {
    const taken = blocked.slice();
    return pieces.map(piece => {
      for (let attempt = 0; attempt < 80; attempt++) {
        const reach = attempt / 80 * 0.09;
        const spot = { half: piece.half, yaw: rng() * 360, u: piece.u + (rng() - 0.5) * reach, v: piece.v + (rng() - 0.5) * reach };
        const line = lineOf(spot), body = { line, columns: piece.columns || SOLID };
        if (Math.min(line[0], line[2]) < bounds.u0 || Math.max(line[0], line[2]) > bounds.u1
          || Math.min(line[1], line[3]) < bounds.v0 || Math.max(line[1], line[3]) > bounds.v1) continue;
        if (taken.some(other => clash(body, other))) continue;
        taken.push(body);
        return spot;
      }
      return null;
    });
  }
  const profiles = new WeakMap(); // Canvas -> painted [low, high] per column, as shares of its height.
  function profile(canvas) {
    let columns = profiles.get(canvas);
    if (columns) return columns;
    const { width, height } = canvas, pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    columns = SOLID.map((_, i) => {
      const x0 = Math.floor(i * width / SOLID.length), x1 = Math.max(x0 + 1, Math.floor((i + 1) * width / SOLID.length));
      let top = height, bottom = -1;
      for (let x = x0; x < x1; x++) for (let y = 0; y < height; y++) if (pixels[(y * width + x) * 4 + 3] >= 8) {
        top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
      return bottom < 0 ? null : [(height - bottom - 1) / height, (height - top) / height];
    });
    profiles.set(canvas, columns);
    return columns;
  }
  // Applies settle() to a board's surface records; heaps stay where they are.
  function arrangeBoard(records, rng, bounds) {
    const heaps = [];
    for (const r of records) if (r.loot?.heap) { // A low square round each lying piece.
      const { u, v, normal } = r.position, h = r.scale * 0.4, columns = SOLID.map(() => [0, normal + 0.02]);
      for (const line of [[u - h, v - h, u + h, v - h], [u + h, v - h, u + h, v + h], [u + h, v + h, u - h, v + h], [u - h, v + h, u - h, v - h]])
        heaps.push({ line, columns });
    }
    const upright = records.filter(r => !r.loot?.heap);
    const spots = settle(upright.map(r => ({ u: r.position.u, v: r.position.v, half: r.scale * r.aspect / 2,
      columns: profile(r.canvas).map(c => c && [c[0] * r.scale, c[1] * r.scale]) })), rng, bounds, heaps);
    upright.forEach((r, i) => {
      if (!spots[i]) return;
      Object.assign(r.position, { u: spots[i].u, v: spots[i].v });
      r.rotation = { x: 0, y: spots[i].yaw, z: 0 };
    });
    return records.filter(r => r.loot?.heap || spots[upright.indexOf(r)]);
  }

  // Holder rotation, in degrees, of a flat sprite in a heap.
  function heapRotation(at) {
    const THREE = root.THREE, DEG = Math.PI / 180;
    const inner = { x: -Math.cos(at.angle), z: -Math.sin(at.angle) };
    const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(-inner.z, 0, inner.x), at.lean * DEG)
      .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler((-90 + at.wobble) * DEG, 0, 0)))
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), at.spin * DEG));
    const euler = new THREE.Euler().setFromQuaternion(turn);
    return { x: euler.x / DEG, y: euler.y / DEG, z: euler.z / DEG };
  }

  // One or, in the best forts, two weapons; where each goes.
  function weaponRolls(seed, tier) {
    const rng = makeRng(hash(seed + ':weapons')), two = tier >= 7 ? 0.4 : tier === 6 ? 0.15 : 0;
    const count = rng() < two ? 2 : 1, out = [];
    for (let i = 0; i < count; i++) {
      const shape = weighted(SHAPE_WEIGHTS, rng), metal = weighted(METAL_WEIGHTS, rng);
      const onTable = TABLE_ONLY.has(shape) || rng() < 0.4;
      out.push({ shape, metal, place: onTable ? 'table' : SIDEWAYS.has(shape) ? 'rack' : 'hook', turn: rng() * 360 });
    }
    return out;
  }

  // Free wall tiles of one room, in a seeded order.
  function wallSpots(interior, room, busy, rng) {
    const [x0, y0, x1, y1] = interior.rooms[room], spots = [];
    for (let c = x0; c <= x1; c++) spots.push([c, y0, 'n'], [c, y1, 's']);
    for (let r = y0; r <= y1; r++) spots.push([x0, r, 'w'], [x1, r, 'e']);
    const doors = [...interior.doors, interior.exit];
    // Never on a wall that leans in, nor hard beside a doorway where the jamb stands.
    const open = spots.filter(([c, r, wall]) => !busy.has(c + ',' + r) && wall !== interior.overhang?.[room]
      && !doors.some(([x, y]) => Math.abs(x - c) <= 1 && Math.abs(y - r) <= 1));
    for (let i = open.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [open[i], open[j]] = [open[j], open[i]]; }
    return open;
  }

  // Whether a wall spot is at the end of its wall, where a rack's long weapon would run into the side wall.
  const cornered = ([x0, y0, x1, y1], [c, r, wall]) => (wall === 'n' || wall === 's' ? c === x0 || c === x1 : r === y0 || r === y1);

  // Which walls take shelves and weapon holders. Depends only on the map, so the
  // torches can keep off them. tall: tiles with tall furniture against the wall.
  function wallPlan(mapId, interior, uses, tall) {
    const rng = makeRng(hash(mapId + ':lootwalls')), busy = new Set(tall);
    for (const [c, r] of (interior.levers || []).concat((interior.ladderSpots || []).map(l => l.at))) busy.add(c + ',' + r);
    const out = [], used = new Set(); // Wall faces (tile + side) already taken.
    const take = (room, limit, kind, purpose) => {
      let taken = 0;
      const spots = wallSpots(interior, room, busy, rng);
      if (kind === 'weapon') spots.sort((a, b) => cornered(interior.rooms[room], a) - cornered(interior.rooms[room], b));
      for (const [col, row, wall] of spots) {
        if (taken >= limit) break;
        if (used.has(col + ',' + row + wall)) continue;
        used.add(col + ',' + row + wall);
        out.push({ kind, purpose, col, row, wall });
        taken++;
      }
    };
    const tower = mapId.includes('tower-'), shared = uses.armory !== null && uses.armory === uses.alchemy;
    if (uses.armory !== null) {
      take(uses.armory, 2, 'weapon', 'armory');
      take(uses.armory, shared ? 3 : SHELF_CAPS.armory / 2, 'shelf', 'armory');
    }
    if (uses.alchemy !== null) take(uses.alchemy, SHELF_CAPS.alchemy / 2, 'shelf', 'alchemy');
    if (!tower) for (const room of FORT_QUARTERS.filter(r => !Object.values(uses).includes(r))) take(room, 1, 'shelf', 'common');
    else if (![uses.armory, uses.alchemy, uses.kitchen].includes(TOWER_GUARDROOM)) take(TOWER_GUARDROOM, 1, 'shelf', 'common');
    return out;
  }

  // ── Runtime ───────────────────────────────────────────────────────
  let deps = null;
  const spriteCache = new Map();

  function init(injected) {
    deps = injected;
    root.FurnitureTableSystem?.registerService?.(SERVICE, {
      buttons: target => {
        const loot = target.placement.loot;
        return loot ? [{ icon: loot.icon, label: loot.label, action: 'obj_fort_take', allowed: true, style: 'primary' }] : [];
      },
      onAction(action, target) {
        const loot = target.placement.loot;
        if (action !== 'obj_fort_take' || !loot || !target.holder.parent) return { ok: false, message: 'Nothing left to take.' };
        const message = loot.take();
        if (!message) return { ok: false, message: loot.refused || 'You cannot carry that.' };
        // Aiming anywhere at a heap takes the piece on top, so nothing is left floating.
        const holder = loot.heap ? topOfHeap(target.holder.parent, loot.heap) : target.holder;
        holder.parent.remove(holder); // Sprite art is shared (js/authored-furniture-runtime.js) and stays cached.
        root.FurnitureTableSystem.invalidateFocus?.();
        deps.showToast?.(message, true);
        return { ok: true, message: '' };
      },
    });
  }

  const topOfHeap = (layer, id) => layer.children.filter(h => h.userData.surfacePlacement?.loot?.heap === id)
    .reduce((top, h) => (h.userData.surfacePlacement.loot.order > top.userData.surfacePlacement.loot.order ? h : top));

  function addItem(key, amount = 1) {
    const have = Math.max(0, Number(deps.inventory[key]) || 0), max = root.InventoryStacks?.MAX_TOTAL ?? 9999;
    const given = Math.min(amount, max - have);
    if (given <= 0) return 0;
    deps.inventory[key] = have + given;
    return given;
  }
  function gained() {
    deps.refresh?.();
    deps.save?.();
  }

  // Item key for a FOODS/DRINKS entry, registering its definition if it is made by processing.
  function itemKey([first, input]) {
    if (!input) return deps.ITEM_DEFS[first] ? first : null;
    const output = deps.ITEM_DEFS[input] && root.ItemProcessing?.getProcessingOutput?.(first, input);
    if (!output) return null;
    root.ItemProcessing.ensureProcessedItemDef(output);
    return output.key;
  }
  const itemLabel = key => deps.ITEM_DEFS[key]?.label || key;

  // A transparent canvas cut down to its painted pixels, so placement and size follow the art.
  function trimmed(source, tint, maxSide = 512) {
    const w = source.naturalWidth || source.width, h = source.naturalHeight || source.height;
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, 0, 0);
    if (tint) { // Take the tint's hue whatever the art's own colour, then deepen it.
      ctx.globalCompositeOperation = 'color';
      ctx.fillStyle = tint; ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = '#ffd2a0'; ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(source, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
    }
    const pixels = ctx.getImageData(0, 0, w, h).data;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (pixels[(y * w + x) * 4 + 3] >= 8) {
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    if (x1 < 0) return null;
    const out = document.createElement('canvas');
    const scale = Math.min(1, maxSide / Math.max(x1 - x0 + 1, y1 - y0 + 1));
    out.width = Math.max(1, Math.round((x1 - x0 + 1) * scale)); out.height = Math.max(1, Math.round((y1 - y0 + 1) * scale));
    out.getContext('2d').drawImage(canvas, x0, y0, x1 - x0 + 1, y1 - y0 + 1, 0, 0, out.width, out.height);
    return { canvas: out, aspect: out.width / out.height };
  }
  // A standing thing's base is its widest unbroken row of paint (the lowest of equals),
  // not its lowest pixel: that row rests on the board and what hangs under it is cut off.
  function baseRow(pixels, width, height) {
    let row = height - 1, widest = 0;
    for (let y = height - 1; y >= 0; y--) {
      let run = 0;
      for (let x = 0; x < width; x++) {
        run = pixels[(y * width + x) * 4 + 3] >= 8 ? run + 1 : 0;
        if (run > widest) { widest = run; row = y; }
      }
    }
    return row;
  }
  const standing = new WeakMap(); // Art -> the same art cut at its base; kept: the share of its height left.
  function atBase(art) {
    let cut = standing.get(art);
    if (cut) return cut;
    const { width, height } = art.canvas;
    const rows = baseRow(art.canvas.getContext('2d').getImageData(0, 0, width, height).data, width, height) + 1;
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = rows;
    canvas.getContext('2d').drawImage(art.canvas, 0, 0);
    standing.set(art, cut = { canvas, aspect: width / rows, kept: rows / height });
    return cut;
  }
  function emojiArt(icon) {
    return sprite('emoji|' + icon, async () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 160;
      const ctx = canvas.getContext('2d');
      ctx.font = '120px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(icon, 80, 80);
      return trimmed(canvas, null, ART_PX);
    });
  }
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.crossOrigin = 'anonymous'; // Canvas and WebGL both need an origin-clean source.
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('No image ' + src));
      image.src = src;
    });
  }
  function sprite(id, make) {
    if (!spriteCache.has(id)) spriteCache.set(id, make().catch(error => {
      spriteCache.delete(id);
      deps.debugLog?.('Fort loot art unavailable: ' + error.message, 'warn');
      return null;
    }));
    return spriteCache.get(id);
  }
  function objectSprite(file, color, mode = 'keyed') {
    const path = 'assets/objectsprites/' + file;
    return sprite(path + '|' + color + '|' + mode, async () => trimmed(color == null || !root.SpriteRecolor
      ? await loadImage(path) : await root.SpriteRecolor.getRecoloredCanvas(path, Number(color), mode), null, ART_PX));
  }
  async function itemSprite(key) {
    const def = deps.ITEM_DEFS[key];
    const art = def?.spriteIcon ? await objectSprite(def.spriteIcon, def.spriteColor, def.spriteMode || 'direct') : null;
    return art || emojiArt(def?.icon || '📦');
  }
  function weaponSprite(def) {
    const metal = deps.METAL_DEFS[def.metalKey];
    return sprite('weapon|' + def.sprite + '|' + def.metalKey, async () => trimmed(
      metal && root.ToolMetalRecolor ? await root.ToolMetalRecolor.getRecoloredCanvas(def.sprite, { targetHex: metal.hex, verdigrisHex: metal.verdigrisHex, oxidationAmount: 0 })
        : await loadImage(def.sprite)));
  }

  // A surface placement record. size is the largest side in world units.
  async function placement(art, surfaceId, loot, { u = 0, v = 0, normal = 0.004, size = 0.16, rotation, preset = 'tall', half = 0.11, high = 0.22, low = 0, icon = '📦' } = {}) {
    const whole = await art || await emojiArt(icon);
    const image = preset === 'tall' && whole ? atBase(whole) : whole;
    const aspect = image?.aspect || 1;
    return {
      itemKey: loot?.key || 'fortLootDisplay', itemName: loot?.name || '', icon, canvas: image?.canvas || null, aspect,
      surfaceId, position: { u, v, normal }, scale: size / Math.max(1, whole?.aspect || 1) * (image?.kept || 1), rotation: rotation || { x: 0, y: 0, z: 0 },
      placementPreset: preset, service: loot ? SERVICE : null, loot,
      targetHalf: half, targetHeight: high, targetBase: low,
    };
  }

  function ammoLoot(ammo, taken) {
    return {
      key: 'specialAmmo', name: ammo.name, icon: ammo.icon, label: 'Take ' + ammo.name,
      refused: 'You cannot hold any more special ammo.',
      take() {
        const got = root.RangedWeapons?.grantSpecialAmmo?.(ammo.amount, false) || 0;
        if (!got) return '';
        taken();
        return ammo.name + ': +' + got + ' Special Ammo';
      },
    };
  }
  function goodsLoot(key, amount, taken, after) {
    return {
      key, name: itemLabel(key), icon: deps.ITEM_DEFS[key]?.icon || '📦', label: 'Take ' + itemLabel(key) + (amount > 1 ? ' ×' + amount : ''),
      take() {
        const given = addItem(key, amount);
        if (!given) return '';
        after?.(key, given);
        taken(); gained();
        return '+' + given + ' ' + itemLabel(key);
      },
    };
  }
  function weaponLoot(key, taken) {
    const def = deps.TOOL_ITEM_DEFS[key];
    return {
      key, name: def.label, icon: def.icon || '⚔️', label: 'Take ' + def.label,
      take() {
        if (!addItem(key, 1)) return '';
        const gear = deps.getGearInventory?.();
        // Found, not learned: owning it must not teach its shape to the forge (js/weapon-trust-visits.js, js/modular-weapons.js).
        if (gear && !gear.tools?.[key]) (gear.foundWeapons ||= {})[key] = true;
        taken(); gained();
        return def.label + ' added to your Pack. Transfer it to Gear to use it.';
      },
    };
  }

  // The meat a zone would roast: one of its own small creatures, else drenkirra.
  function spitCreature(zoneId) {
    const zone = deps.EXTERIOR_ZONES?.[zoneId] || {};
    const species = [].concat(zone.packSpecies || [], zone.herbivoreSpecies || [], zone.roamingForagerSpecies || [], zone.roamingHerdSpecies || []);
    const meatOf = id => deps.ITEM_DEFS[id + 'Meat'] ? id + 'Meat' : null;
    const id = species.find(s => deps.CREATURE_DB[s]?.defaultSizeClass === 'small' && meatOf(s)) || 'drenkirra';
    return { id, meat: meatOf(id), def: deps.CREATURE_DB[id] };
  }

  const WALL = { n: [0, -1, 0], s: [0, 1, 180], w: [-1, 0, 90], e: [1, 0, -90] }; // dx, dz, rotY facing the room.

  // Where a wall-backed piece stands: on the wall face of `col,row`, clear of the bricks.
  // Where a fitting goes so that its back, `back` behind its origin, meets the masonry.
  function against(scene, floorY, col, row, wall, height, along = 0, back = 0, halfWidth = 0.39, seat) {
    const [dx, dz, rotY] = WALL[wall];
    const x = col + 0.5 + Math.abs(dz) * along, z = row + 0.5 + Math.abs(dx) * along;
    const reach = (root.RuinedFortLocks?.wallSeat?.(root.THREE, scene, { x, y: floorY + height, z }, dx, dz, halfWidth, seat) ?? 0.5) - back;
    return { x: x + dx * reach, z: z + dz * reach, rotY };
  }

  async function decorate({ mapId, scene, interior, purposes, pieces, state, floorAt, registerInteractable, alive = () => true }) {
    if (!deps || !state) return;
    const load = key => root.AuthoredFurniture?.load?.(key);
    const rng = makeRng(hash(mapId + ':loot')), tier = state.hideoutGang?.tier ?? 4;
    const takenSet = () => (state.lootTaken ||= {});
    const isTaken = id => !!state.lootTaken?.[id];
    const mark = id => () => { takenSet()[id] = true; deps.save?.(); };
    const inRoom = (piece, index) => { const [x0, y0, x1, y1] = interior.rooms[index]; return piece.col >= x0 && piece.col <= x1 && piece.row >= y0 && piece.row <= y1; };

    // Builds one authored piece, fills its surfaces and lets the aim find them.
    async function stand(id, key, at, items) {
      const data = await load(key);
      if (!data || !alive()) return null;
      const group = root.AuthoredFurniture.buildGroup(data, 0x8a5a30);
      group.name = 'RuinedFort_' + key;
      group.position.set(at.x, at.y, at.z);
      group.rotation.y = at.rotY * Math.PI / 180;
      deps.markOutline?.(group); // Before the PNG items are added: they are never outlined.
      scene.add(group);
      // Solid to the touch and standable; measured before the stock is added. Hooks and racks are thin.
      if (/fortWallShelf|fortFoodShelf|fortCaskStack|tableSmall/.test(key)) root.WorldCollision?.registerPhysicalProp?.({ area: mapId, id: 'fortloot:' + id, owner: group, mesh: group });
      const surfaceItems = (await Promise.all(items)).flat().filter(Boolean);
      if (!alive()) return group;
      root.FurnitureTableSystem?.registerPlacement?.(mapId, { id: 'fortloot:' + id, key, col: at.col, row: at.row, rotY: at.rotY,
        serviceId: SERVICE, hostId: at.hostId || null, nonColliding: true, surfaceItems }, group, { fw: at.fw || 1, fd: 1, walkable: true });
      return group;
    }

    // ── Weapons ─────────────────────────────────────────────────────
    const weapons = (purposes.armory === null ? [] : weaponRolls(hash(mapId), tier)).map((roll, i) => {
      const key = roll.shape + '_' + roll.metal;
      return { ...roll, key, id: 'weapon' + i, def: deps.TOOL_ITEM_DEFS[key] };
    }).filter(w => w.def);
    const tableSpot = pieces.find(p => p.itemKey === 'fortWeaponTableFurniture');
    const tall = pieces.filter(p => !p.walkable && p.itemKey !== 'bedrollFurniture') // Shelves hang low enough to meet any other piece.
      .flatMap(p => root.RuinedFortFurnishing.tilesOf(p)).map(([c, r]) => c + ',' + r);
    const walls = wallPlan(mapId, interior, purposes, tall);
    const weaponWalls = walls.filter(s => s.kind === 'weapon');
    const onTable = [], onWall = [];
    for (const weapon of weapons) {
      if (weapon.place !== 'table' && onWall.length < weaponWalls.length) onWall.push(weapon);
      else if (tableSpot) onTable.push(weapon);
    }

    const jobs = [];
    const holderAt = (spot, key) => {
      const floorY = floorAt(spot.col, spot.row);
      return { ...against(scene, floorY, spot.col, spot.row, spot.wall, HOOK_Y, 0, 0, SEAT[key].halfWidth, SEAT[key].seat), y: floorY + HOOK_Y, col: spot.col, row: spot.row };
    };
    onWall.forEach((weapon, i) => {
      const spot = weaponWalls[i], rack = weapon.place === 'rack';
      if (isTaken(weapon.id)) return; // The empty holder stays.
      const length = rack ? 1.25 : 1.05;
      const turn = rack ? 90 : HEAD_UP.has(weapon.shape) ? 180 : 0;
      // The sconce holds below the grips (blade down) or below the head (head up).
      const drop = rack ? 0 : -0.2 * length;
      const item = placement(weaponSprite(weapon.def), 'hook-face', weaponLoot(weapon.key, mark(weapon.id)), {
        v: drop, normal: rack ? 0.055 : 0.078, preset: 'flat', icon: weapon.def.icon,
        rotation: { x: 0, y: 0, z: turn }, half: rack ? 0.45 : 0.16, high: rack ? 0.3 : 0.9, low: rack ? -0.15 : -0.45,
      }).then(record => { record.scale = length; return record; }); // Authored height is the weapon's length, however it is turned.
      const holder = rack ? 'fortWeaponRack' : 'fortWeaponHook';
      jobs.push(stand(weapon.id, holder, holderAt(spot, holder), [item]));
    });
    // An unused weapon holder still hangs, so the armory reads as one.
    weaponWalls.slice(onWall.length).forEach((spot, i) => jobs.push(stand('empty' + i, 'fortWeaponHook', holderAt(spot, 'fortWeaponHook'), [])));

    // ── Shelf stock ─────────────────────────────────────────────────
    const reagents = Object.keys(root.AlchemySystem?.REAGENT_DEFS || {}).filter(key => deps.ITEM_DEFS[key]);
    // A stock entry makes one piece: its art and what taking it gives.
    const goods = (key, after) => key && { stands: stands(key, deps.ITEM_DEFS[key]), vary: variation(deps.ITEM_DEFS[key].spriteIcon), art: () => itemSprite(key),
      icon: deps.ITEM_DEFS[key].icon, loot: taken => goodsLoot(key, 1, taken, after) };
    const ammunition = SPECIAL_AMMO.map(ammo => ({ stands: true, vary: variation(ammo.sprite), icon: ammo.icon, art: () => objectSprite(ammo.sprite, ammo.color),
      loot: taken => ammoLoot(ammo, taken) }));
    // Throwing flasks sit among the pouches as the real items, each under its own recipe's name.
    const flasks = Object.entries(root.AlchemySystem?.RECIPE_DEFS || {}).filter(([, recipe]) => recipe.useMode === 'throw')
      .map(([recipe]) => goods(root.AlchemySystem.ensureRecipeItemDef?.(recipe, 0), (key, n) => root.AlchemySystem.recordPotionAcquisition?.(key, n))).filter(Boolean);
    // Pouches repeat once per flask type, so a fort offers three pouches to every flask whatever the recipe count.
    const munitions = flasks.length ? flasks.flatMap(flask => [...ammunition, flask]) : ammunition;
    const potions = [...new Set(POTIONS)].map(recipe => goods(root.AlchemySystem?.ensureRecipeItemDef?.(recipe, 0),
      (key, n) => root.AlchemySystem.recordPotionAcquisition?.(key, n))).filter(Boolean);
    const foods = FOODS.map(itemKey).map(key => goods(key)).filter(Boolean);
    const herbs = reagents.map(key => goods(key));
    const POOLS = { alchemy: potions.concat(potions, herbs), armory: munitions, common: munitions, larder: foods };
    const FILL = { alchemy: 0.7, armory: 0.6, common: 0.35, larder: 0.75 };

    // One slot of a board: a heap of one flat thing, or a mixed cluster of standing ones.
    function slotItems({ pool, fill, surfaceId, u, v = 0, id, size, scale = 1 }) {
      if (!pool.length || rng() >= fill) return [];
      const lead = pick(pool, rng);
      const sized = (entry, base) => base * (1 + (rng() * 2 - 1) * entry.vary);
      const ammo = pool === munitions;
      if (!lead.stands) {
        const spots = heap(3 + Math.floor(rng() * 4), rng, 0.06 * scale);
        const left = spots.length - (Number(state.lootTaken?.[id]) || 0);
        const take = () => { takenSet()[id] = (Number(takenSet()[id]) || 0) + 1; deps.save?.(); };
        return spots.slice(0, Math.max(0, left)).map(at => placement(lead.art(), surfaceId,
          Object.assign(lead.loot(take), { heap: id, order: at.order }), {
            u: u + at.u, v: v + at.v, normal: at.normal, size: sized(lead, size * 0.9), preset: 'flat', icon: lead.icon,
            rotation: heapRotation(at), half: size * 0.45, high: 0.09, low: -0.02,
          }));
      }
      const mix = pool.filter(entry => entry.stands);
      const spots = cluster(ammo ? 1 + Math.floor(rng() * 3) : 2 + Math.floor(rng() * 3), rng, 0.065 * scale);
      return spots.map((at, i) => {
        let entry = i ? pick(mix, rng) : lead;
        if (i === 1 && entry === lead && mix.length > 1) entry = mix[(mix.indexOf(lead) + 1) % mix.length]; // At least two kinds together.
        const piece = id + '.' + i;
        if (isTaken(piece)) return null;
        return placement(entry.art(), surfaceId, entry.loot(mark(piece)), {
          u: u + at.u, v: v + at.v, size: sized(entry, size), icon: entry.icon,
          half: 0.05 * scale, high: size,
        });
      }).filter(Boolean);
    }

    const board = (list, id, bounds) => Promise.all(list).then(records => arrangeBoard(records.filter(Boolean), makeRng(hash(mapId + id + 'turn')), bounds));
    walls.filter(s => s.kind === 'shelf').forEach((spot, i) => {
      const levels = spot.purpose === 'common' ? [SHELF_HEIGHTS[0]] : SHELF_HEIGHTS;
      levels.forEach((height, level) => {
        const id = 'shelf' + i + '.' + level;
        const items = SLOT_U.flatMap((u, slot) => slotItems({ pool: POOLS[spot.purpose], fill: FILL[spot.purpose], surfaceId: 'shelf-top', u, id: id + '.' + slot, size: 0.17 }));
        const y = floorAt(spot.col, spot.row);
        jobs.push(stand(id, 'fortWallShelf', { ...against(scene, y, spot.col, spot.row, spot.wall, height), y: y + height, col: spot.col, row: spot.row },
          [board(items, id, { u0: -0.45, u1: 0.45, v0: -0.12, v1: 0.125 })]));
      });
    });

    // ── Floor pieces: larder shelves, casks, the weapon table ───────
    const drinks = DRINKS.map(itemKey).filter(Boolean);
    pieces.filter(p => FLOOR[p.itemKey]).forEach((piece, i) => {
      const tiles = root.RuinedFortFurnishing.tilesOf(piece);
      const cx = tiles.reduce((s, [c]) => s + c + 0.5, 0) / tiles.length, cz = tiles.reduce((s, [, r]) => s + r + 0.5, 0) / tiles.length;
      const floorY = floorAt(piece.col, piece.row), key = FLOOR[piece.itemKey];
      if (key === 'tableSmall') {
        const items = onTable.filter(w => !isTaken(w.id)).map((weapon, n) => placement(weaponSprite(weapon.def), 'table-top', weaponLoot(weapon.key, mark(weapon.id)), {
          u: onTable.length > 1 ? (n ? 0.18 : -0.18) : 0, normal: 0.012 + n * 0.012, preset: 'flat', icon: weapon.def.icon,
          rotation: { x: -90, y: 0, z: weapon.turn }, half: 0.3, high: 0.2,
        }).then(record => { record.scale = 0.9; return record; }));
        jobs.push(stand('table' + i, key, { x: cx, y: floorY, z: cz, rotY: piece.rotY, col: piece.col, row: piece.row }, items));
        return;
      }
      // Back to the wall: the piece's front is its rotY, its back the opposite side.
      const wall = { 0: 'n', 180: 's', 90: 'w', 270: 'e' }[piece.rotY];
      const spot = against(scene, floorY, piece.col, piece.row, wall, key === 'fortCaskStack' ? 0.4 : 1, (tiles.length - 1) * 0.5, key === 'fortCaskStack' ? 0.17 : 0);
      const at = { ...spot, y: floorY, col: piece.col, row: piece.row, fw: 2 };
      if (key === 'fortFoodShelf') {
        const items = [1, 2, 3].map(level => board([-0.66, -0.22, 0.22, 0.66].flatMap((u, slot) =>
          slotItems({ pool: POOLS.larder, fill: FILL.larder, surfaceId: 'shelf-' + level, u, v: 0.08, id: 'larder' + i + '.' + level + '.' + slot, size: 0.22, scale: 1.5 })),
          'larder' + i + '.' + level, { u0: -0.92, u1: 0.92, v0: -0.005, v1: 0.2 }));
        jobs.push(stand('larder' + i, key, at, items));
        return;
      }
      jobs.push(stand('casks' + i, key, at, []).then(group => {
        if (!group || !drinks.length) return;
        const id = 'casks' + i, drink = pick(drinks, makeRng(hash(mapId + id)));
        const left = () => CASK_BOTTLES - (Number(state.lootTaken?.[id]) || 0);
        const object = (col, row) => ({
          id: 'fort-' + id + ':' + mapId, col, row, mesh: group, type: 'fort_casks', label: 'Casks',
          getButtons: () => (left() > 0 ? [{ icon: '🍶', label: 'Draw ' + itemLabel(drink), action: 'obj_fort_cask', allowed: true, style: 'primary', worldInteraction: true, promptRoot: group }] : []),
          onAction(action) {
            if (action !== 'obj_fort_cask' || left() <= 0) return { ok: false, message: 'The casks are dry.' };
            if (!addItem(drink, 1)) return { ok: false, message: 'You cannot carry that.' };
            takenSet()[id] = CASK_BOTTLES - left() + 1;
            gained();
            deps.showToast?.('+1 ' + itemLabel(drink), true);
            return { ok: true, message: '' };
          },
        });
        for (const [col, row] of tiles) registerInteractable?.(col, row, object(col, row));
      }));
    });

    // ── Kitchen spit ────────────────────────────────────────────────
    const fire = purposes.kitchen !== null && pieces.find(p => p.itemKey === 'campfireFurniture' && inRoom(p, purposes.kitchen));
    if (fire) {
      const catchOf = spitCreature(state.zoneId), jerky = catchOf.meat && itemKey(['drying', catchOf.meat]);
      const items = [];
      if (jerky && !isTaken('spit')) {
        const label = catchOf.def?.label || catchOf.id;
        const art = sprite('roast|' + catchOf.id, async () => trimmed(await loadImage(catchOf.def.sprites.idle), '#d0701f'));
        items.push(placement(art, 'spit-rod', {
          key: jerky, name: label, icon: '🍖', label: 'Carve ' + itemLabel(jerky) + ' ×3',
          take() {
            const given = addItem(jerky, 3);
            if (!given) return '';
            mark('spit')(); gained();
            return '+' + given + ' ' + itemLabel(jerky);
          },
        }, { normal: 0, size: 0.66, preset: 'flat', half: 0.36, high: 0.45, low: -0.2, icon: '🍖' }));
      }
      const host = 'fort_f' + pieces.filter(p => !FLOOR[p.itemKey]).indexOf(fire); // The campfire's placement id (makeMapData).
      jobs.push(stand('spit', 'fortBronzeSpit', { x: fire.col + 0.5, y: floorAt(fire.col, fire.row), z: fire.row + 0.5, rotY: fire.rotY, col: fire.col, row: fire.row, hostId: host }, items));
    }
    await Promise.all(jobs);
  }

  // Shelf-stock layout and art, shared with the town shop shelves (js/town-shop-displays.js).
  const kit = Object.freeze({ SHELF_HEIGHTS, SLOT_U, placement, itemSprite, weaponSprite, arrangeBoard, against, stands, heap, cluster, heapRotation, makeRng, hash });

  root.RuinedFortLoot = { kit, init, decorate, wallPlan, weaponRolls, heap, cluster, stands, variation, baseRow, settle, isLootPiece: piece => !!FLOOR[piece.itemKey], COMMON, RARE, SHAPE_WEIGHTS };
})(typeof window !== 'undefined' ? window : globalThis);
