// How ruined forts and towers are furnished. Loaded before js/ruined-forts.js.
//
// Room arrangements follow ordinary interior-design rules:
//  * Keep doorways clear: the three tiles in front of every door, plus the one
//    beyond the middle, never hold furniture (see clearTiles).
//  * Circulation first: walkways between a room's doors stay open and every
//    part of the fort stays reachable.
//  * Bulk goes against walls and into corners; open floor stays in the middle.
//  * Group things by use: chairs face their table, beds put their head to a
//    wall, stores line up in the storeroom.
//  * Give a room one focal point (the hall fire, the captain's desk), and the
//    captain sits in the "command position": facing the door, not in its line.
//  * Balance pairs either side of an important door.
// Symmetric rooms are sometimes mirrored, so two forts are not furnished alike.
(function (root) {
  'use strict';

  // Unrotated footprints, matching the furniture definitions in game.js.
  const SIZE = {
    bedrollFurniture: [1, 2], benchFurniture: [2, 1], benchLongFurniture: [3, 1], bookshelfFurniture: [2, 1],
    deskFurniture: [2, 1], wardrobeFurniture: [2, 1], rugFurniture: [2, 2], lifeSaplingFurniture: [1, 2],
    fortFoodShelfFurniture: [2, 1], fortCaskStackFurniture: [2, 1], // Drawn by js/ruined-fort-loot.js.
  };
  const WALKABLE = new Set(['rugFurniture']);
  // Too tall to stand under a wall that leans in (interior.overhang, one side per room).
  const TALL = new Set(['wardrobeFurniture', 'bookshelfFurniture', 'crateStackFurniture', 'copperBarrelFurniture', 'standingLampFurniture',
    'fortFoodShelfFurniture', 'fortCaskStackFurniture']);
  const FACE = { south: 0, east: 90, north: 180, west: 270 }; // rotY that turns a piece's front (+z at 0) that way.
  // A chair with nothing to sit at is left out.
  const TABLES = new Set(['tableSmallFurniture', 'deskFurniture']);
  const front = piece => { const a = piece.rotY * Math.PI / 180; return [piece.col + Math.round(Math.sin(a)), piece.row + Math.round(Math.cos(a))]; };

  // [itemKey, col, row, facing]; col/row is the north-west tile of the rotated footprint.
  const at = (key, col, row, facing = 'south') => [key + 'Furniture', col, row, facing];

  const FORT = [
    { pieces: [ // Entry hall: a guard post on the left, a waiting bench on the right below the Life Sapling's corner.
      at('standingLamp', 7, 19), at('tableSmall', 7, 20), at('chairSimple', 7, 21, 'north'), at('crateStack', 7, 22),
      at('bench', 11, 21, 'west'),
    ] },
    { mirror: true, pieces: [ // Great hall: meals in the corners, the cross of walkways open. Cooking has its own room.
      at('chairSimple', 6, 13, 'east'), at('tableSmall', 7, 13), at('chairSimple', 7, 14, 'north'),
      at('chairSimple', 12, 13, 'west'), at('tableSmall', 11, 13), at('chairSimple', 11, 14, 'north'),
      at('tableSmall', 11, 16), at('stool', 11, 17, 'north'),
    ] },
    { pieces: [ // Cross passage: benches and lamps hug the north wall, the walk stays clear.
      at('benchLong', 5, 10), at('benchLong', 11, 10),
    ] },
    { pieces: [ // Barracks: beds head to the west wall, kit at their feet and along the south wall.
      at('crateStack', 1, 13), at('bedroll', 1, 14, 'east'), at('bedroll', 1, 16, 'east'), at('crateStack', 1, 17),
      at('wardrobe', 2, 17, 'north'), at('stool', 4, 17, 'north'),
    ] },
    { pieces: [] }, // Storeroom: what it stores is a purpose, below.
    { mirror: true, pieces: [ // Captain's chamber: desk off the door line facing it, bed far off.
      at('bedroll', 5, 4, 'east'), at('standingLamp', 13, 4),
      at('rug', 6, 6), at('chairSimple', 11, 5), at('desk', 11, 6), at('chairSimple', 11, 7, 'north'),
      at('wardrobe', 5, 8, 'north'), at('crateStack', 13, 8),
    ] },
    { pieces: [ // Vault: hoard stacked either side of the chest.
      at('crateStack', 7, 0), at('copperBarrel', 7, 1), at('crateStack', 11, 0), at('copperBarrel', 11, 1),
    ] },
    // Inside the walls: stores against the outer side, the walk left open.
    { pieces: [at('crateStack', 0, 6), at('copperBarrel', 0, 7), at('standingLamp', 0, 4)] },
    { pieces: [at('crateStack', 0, 0)] }, // NW corner tower.
    { pieces: [at('crateStack', 18, 6), at('copperBarrel', 18, 7), at('standingLamp', 18, 4)] },
    { pieces: [] }, // NE corner tower.
  ];

  const TOWER = [
    { pieces: [] }, // Entry passage: two doorways, nothing else fits.
    { mirror: true, pieces: [ // Guardroom: bed on one side, table on the other.
      at('bedroll', 1, 11),
      at('tableSmall', 6, 10), at('chairSimple', 7, 10, 'west'),
    ] },
    { pieces: [ // Captain's chamber.
      at('bedroll', 1, 3, 'east'), at('standingLamp', 7, 3), at('chairSimple', 7, 4),
      at('desk', 6, 5), at('wardrobe', 1, 6, 'north'),
    ] },
    { pieces: [at('crateStack', 3, 0), at('crateStack', 5, 0)] },
  ];

  // What each purpose needs on the floor, per room that can take it. Wall shelves
  // and weapon holders follow in js/ruined-fort-loot.js.
  const FORT_PURPOSES = {
    4: { kitchen: [at('campfire', 17, 14, 'west')],
      larder: [at('fortFoodShelf', 17, 13, 'west'), at('fortFoodShelf', 17, 16, 'west'), at('fortCaskStack', 14, 17, 'north')],
      armory: [at('fortWeaponTable', 17, 13, 'west')], alchemy: [at('alchemyTable', 17, 17, 'west')] },
    7: { kitchen: [at('campfire', 0, 6, 'east')], larder: [at('fortFoodShelf', 0, 5, 'east'), at('fortCaskStack', 0, 7, 'east')],
      armory: [at('fortWeaponTable', 0, 6, 'east')], alchemy: [at('alchemyTable', 0, 6, 'east')] },
    8: { kitchen: [at('campfire', 0, 0, 'east')], larder: [at('fortFoodShelf', 3, 0, 'west'), at('fortCaskStack', 0, 0)],
      armory: [at('fortWeaponTable', 3, 0, 'west')], alchemy: [at('alchemyTable', 3, 0, 'west')] },
    9: { kitchen: [at('campfire', 18, 6, 'west')], larder: [at('fortFoodShelf', 18, 5, 'west'), at('fortCaskStack', 18, 7, 'west')],
      armory: [at('fortWeaponTable', 18, 6, 'west')], alchemy: [at('alchemyTable', 18, 6, 'west')] },
    10: { kitchen: [at('campfire', 18, 0, 'west')], larder: [at('fortFoodShelf', 15, 0, 'east'), at('fortCaskStack', 17, 0)],
      armory: [at('fortWeaponTable', 15, 0, 'east')], alchemy: [at('alchemyTable', 15, 0, 'east')] },
  };
  const TOWER_PURPOSES = {
    1: { kitchen: [at('campfire', 1, 10, 'east')], larder: [at('fortFoodShelf', 1, 8), at('fortCaskStack', 6, 8)],
      armory: [at('fortWeaponTable', 4, 10)], alchemy: [at('alchemyTable', 1, 11, 'east')] },
    2: { kitchen: [at('campfire', 1, 4, 'east')], larder: [at('fortFoodShelf', 1, 3), at('fortCaskStack', 6, 3)],
      armory: [at('fortWeaponTable', 2, 6, 'north')], alchemy: [at('alchemyTable', 1, 4, 'east')] },
  };
  const USES = ['kitchen', 'larder', 'armory', 'alchemy'];

  // Which room serves which purpose (null: the site has none). A fort has all
  // four, each in its own room shuffled among its five spare ones. A lone tower
  // gets any mix; its kitchen has one of the two rooms to itself and the rest
  // share the other. The campfire only ever burns in a kitchen.
  function purposes(tower, seed) {
    let a = (seed ^ 0x2b7e1516) >>> 0;
    const rng = () => { // mulberry32
      a = a + 0x6d2b79f5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
    if (!tower) {
      const rooms = [4, 7, 8, 9, 10];
      for (let i = rooms.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [rooms[i], rooms[j]] = [rooms[j], rooms[i]]; }
      return { kitchen: rooms[0], larder: rooms[1], armory: rooms[2], alchemy: rooms[3] };
    }
    const mix = 1 + Math.floor(rng() * 15), kitchen = mix & 8 ? 1 + Math.floor(rng() * 2) : null;
    const room = bit => (mix & bit ? (kitchen ? 3 - kitchen : 1 + Math.floor(rng() * 2)) : null);
    return { kitchen, larder: room(2), armory: room(1), alchemy: room(4) };
  }

  const key = (c, r) => c + ',' + r;

  function footprint(itemKey, col, row, rotY = 0) {
    const [w, d] = SIZE[itemKey] || [1, 1];
    return rotY === 90 || rotY === 270 ? { col, row, w: d, d: w } : { col, row, w, d };
  }
  function tilesOf(piece) {
    const f = footprint(piece.itemKey, piece.col, piece.row, piece.rotY), out = [];
    for (let y = f.row; y < f.row + f.d; y++) for (let x = f.col; x < f.col + f.w; x++) out.push([x, y]);
    return out;
  }

  // Tiles in front of every door (and the way out) that must stay empty.
  function clearTiles(doors, rooms) {
    const clear = new Set();
    for (const [c, r] of doors) for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
      const room = rooms.find(([x0, y0, x1, y1]) => c + dx >= x0 && c + dx <= x1 && r + dy >= y0 && r + dy <= y1);
      if (!room) continue;
      for (const side of [-1, 0, 1]) clear.add(key(c + dx + dy * side, r + dy + dx * side));
      clear.add(key(c + dx * 2, r + dy * 2));
    }
    return clear;
  }

  // Open tiles of a room that cannot be walked to from its doorways once `solid` is filled.
  function stranded([x0, y0, x1, y1], solid, clear) {
    const open = new Set();
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (!solid.has(key(x, y))) open.add(key(x, y));
    const queue = [...open].filter(k => clear.has(k)), seen = new Set(queue);
    while (queue.length) {
      const [x, y] = queue.pop().split(',').map(Number);
      for (const next of [key(x + 1, y), key(x - 1, y), key(x, y + 1), key(x, y - 1)]) {
        if (!seen.has(next) && open.has(next)) { seen.add(next); queue.push(next); }
      }
    }
    return open.size - seen.size;
  }

  // interior: { rooms, doors, exit, chest, reserved?, stashes? }; tower picks the plan.
  // Pieces that would break a rule are left out rather than placed badly.
  function furnish(interior, tower, seed) {
    const plan = tower ? TOWER : FORT, taken = new Set();
    const clear = clearTiles([...interior.doors, interior.exit], interior.rooms);
    for (const [c, r] of (interior.reserved || []).concat([interior.chest])) taken.add(key(c, r));
    const out = [], blocked = new Set([...(interior.stashes || []), interior.chest].map(([c, r]) => key(c, r))); // Chests and pieces.
    const uses = purposes(tower, seed), layouts = tower ? TOWER_PURPOSES : FORT_PURPOSES;
    // One Life Sapling a site (js/life-sapling.js), always in the same corner so it
    // can be found: trunk at the right-hand end of the far wall of the first room
    // with space for it (a fort's entry hall, a tower's guardroom), bowl toward you.
    const saplingRoom = tower ? 1 : 0;
    plan.forEach((room, index) => {
      const [x0, y0, x1, y1] = interior.rooms[index];
      const flip = !!room.mirror && !!(((seed >>> 0) >>> (index % 24)) & 1);
      const place = (itemKey, col, row, rotY) => {
        const piece = { itemKey, col, row, rotY, walkable: WALKABLE.has(itemKey) };
        const tiles = tilesOf(piece);
        const side = TALL.has(itemKey) && interior.overhang?.[index];
        const under = ([x, y]) => (side === 'w' && x === x0) || (side === 'e' && x === x1) || (side === 'n' && y === y0) || (side === 's' && y === y1);
        const fits = tiles.every(([x, y]) => x >= x0 && x <= x1 && y >= y0 && y <= y1 && !taken.has(key(x, y)) && !under([x, y])
          && (piece.walkable || !clear.has(key(x, y))));
        if (!fits) return false;
        if (!piece.walkable) {
          const solid = new Set([...blocked, ...tiles.map(([x, y]) => key(x, y))]);
          if (stranded(interior.rooms[index], solid, clear) > stranded(interior.rooms[index], blocked, clear)) return false; // It would wall off a corner or a lever.
          for (const [x, y] of tiles) { taken.add(key(x, y)); blocked.add(key(x, y)); }
        }
        out.push(piece);
        return true;
      };
      const mirrored = (itemKey, col, row, facing) => {
        let rotY = FACE[facing];
        if (flip) {
          if (rotY === 90 || rotY === 270) rotY = 360 - rotY;
          col = x0 + x1 - col - footprint(itemKey, col, row, rotY).w + 1;
        }
        return [itemKey, col, row, rotY];
      };
      // A piece the room's purpose depends on takes any other wall if its own spot is used up.
      const againstWall = itemKey => {
        for (let row = y0; row <= y1; row++) for (let col = x0; col <= x1; col++) {
          for (const [rotY, backed] of [[0, row === y0], [180, row === y1], [90, col === x0]]) {
            if (backed && place(itemKey, col, row, rotY)) return true;
          }
          const west = footprint(itemKey, col, row, 270);
          if (col + west.w - 1 === x1 && place(itemKey, col, row, 270)) return true;
        }
        return false;
      };
      // Any clear tile at all, facing south: the last resort for a piece crowded off a leaning wall.
      const anywhere = itemKey => {
        for (let row = y0; row <= y1; row++) for (let col = x0; col <= x1; col++) if (place(itemKey, col, row, 0)) return true;
        return false;
      };
      if (index === saplingRoom) place('lifeSaplingFurniture', x1, y0, FACE.south);
      // A room's purpose is furnished first; its ordinary pieces fit round that.
      const wanted = USES.filter(use => uses[use] === index).flatMap(use => layouts[index][use]);
      for (const spec of wanted) if (!place(...mirrored(...spec))) againstWall(spec[0]);
      // A tall piece whose spot is under a leaning wall moves to another one, once the rest have theirs.
      const crowded = room.pieces.filter(spec => !place(...mirrored(...spec)) && interior.overhang?.[index] && TALL.has(spec[0]));
      for (const spec of crowded) againstWall(spec[0]) || anywhere(spec[0]);
    });
    const tables = new Set(out.filter(p => TABLES.has(p.itemKey)).flatMap(tilesOf).map(([c, r]) => key(c, r)));
    return out.filter(p => p.itemKey !== 'chairSimpleFurniture' || tables.has(key(...front(p))));
  }

  const solidTiles = pieces => pieces.filter(p => !p.walkable).flatMap(tilesOf);

  root.RuinedFortFurnishing = { furnish, purposes, clearTiles, tilesOf, solidTiles, footprint };
})(typeof window !== 'undefined' ? window : globalThis);
