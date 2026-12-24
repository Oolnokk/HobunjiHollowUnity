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
    deskFurniture: [2, 1], wardrobeFurniture: [2, 1], rugFurniture: [2, 2],
    fortFoodShelfFurniture: [2, 1], fortCaskStackFurniture: [2, 1], // Drawn by js/ruined-fort-loot.js.
  };
  const WALKABLE = new Set(['rugFurniture']);
  const FACE = { south: 0, east: 90, north: 180, west: 270 }; // rotY that turns a piece's front (+z at 0) that way.
  // A chair with nothing to sit at is left out.
  const TABLES = new Set(['tableSmallFurniture', 'deskFurniture']);
  const front = piece => { const a = piece.rotY * Math.PI / 180; return [piece.col + Math.round(Math.sin(a)), piece.row + Math.round(Math.cos(a))]; };

  // [itemKey, col, row, facing]; col/row is the north-west tile of the rotated footprint.
  const at = (key, col, row, facing = 'south') => [key + 'Furniture', col, row, facing];

  const FORT = [
    { mirror: true, pieces: [ // Entry hall: a guard post on one side, a waiting bench on the other.
      at('standingLamp', 7, 19), at('tableSmall', 7, 20), at('chairSimple', 7, 21, 'north'), at('crateStack', 7, 22),
      at('benchLong', 11, 20, 'west'),
    ] },
    { mirror: true, pieces: [ // Great hall: the fire is the focal point; meals in the corners, the cross of walkways open.
      at('campfire', 7, 16), at('stool', 7, 17, 'north'),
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
    { pieces: [ // Larder: tall food shelves along the east wall either side of its ladder, casks along the south.
      at('fortFoodShelf', 17, 13, 'west'), at('fortFoodShelf', 17, 16, 'west'), at('fortCaskStack', 14, 17, 'north'),
    ] },
    { mirror: true, pieces: [ // Captain's chamber: desk off the door line facing it, bed far off, statues flank the vault.
      at('statue', 7, 4), at('statue', 11, 4), at('bedroll', 5, 4, 'east'), at('standingLamp', 13, 4),
      at('rug', 6, 6), at('chairSimple', 11, 5), at('desk', 11, 6), at('chairSimple', 11, 7, 'north'),
      at('wardrobe', 5, 8, 'north'), at('crateStack', 13, 8),
    ] },
    { pieces: [ // Vault: hoard stacked either side of the chest.
      at('crateStack', 7, 0), at('copperBarrel', 7, 1), at('crateStack', 11, 0), at('copperBarrel', 11, 1),
    ] },
    // Inside the walls: stores against the outer side, the walk left open.
    { pieces: [at('crateStack', 0, 6), at('copperBarrel', 0, 7), at('standingLamp', 0, 4)] },
    { pieces: [at('crateStack', 0, 0), at('fortWeaponTable', 3, 0, 'west')] }, // Armory: its walls are left to shelves and weapon holders.
    { pieces: [at('crateStack', 18, 6), at('copperBarrel', 18, 7), at('standingLamp', 18, 4)] },
    { pieces: [at('alchemyTable', 15, 0)] }, // Alchemy room: a working cauldron; shelves of stock on the walls.
  ];

  const TOWER = [
    { pieces: [] }, // Entry passage: two doorways, nothing else fits.
    { mirror: true, pieces: [ // Guardroom: fire and bed on one side, table on the other.
      at('fortFoodShelf', 1, 8), at('campfire', 2, 10), at('bedroll', 1, 11), at('fortCaskStack', 6, 8),
      at('tableSmall', 6, 10), at('chairSimple', 7, 10, 'west'),
    ] },
    { pieces: [ // Captain's chamber.
      at('bedroll', 1, 3, 'east'), at('statue', 6, 3), at('standingLamp', 7, 3), at('chairSimple', 7, 4),
      at('desk', 6, 5), at('wardrobe', 1, 6, 'north'), at('fortWeaponTable', 2, 6, 'north'),
    ] },
    { pieces: [at('crateStack', 3, 0), at('crateStack', 5, 0)] },
  ];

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

  // interior: { rooms, doors, exit, chest, reserved? }; tower picks the plan.
  // Pieces that would break a rule are left out rather than placed badly.
  function furnish(interior, tower, seed) {
    const plan = tower ? TOWER : FORT, taken = new Set();
    const clear = clearTiles([...interior.doors, interior.exit], interior.rooms);
    for (const [c, r] of (interior.reserved || []).concat([interior.chest])) taken.add(key(c, r));
    const out = [];
    plan.forEach((room, index) => {
      const [x0, y0, x1, y1] = interior.rooms[index];
      const flip = !!room.mirror && !!(((seed >>> 0) >>> (index % 24)) & 1);
      for (let [itemKey, col, row, facing] of room.pieces) {
        let rotY = FACE[facing];
        if (flip) {
          if (rotY === 90 || rotY === 270) rotY = 360 - rotY;
          col = x0 + x1 - col - footprint(itemKey, col, row, rotY).w + 1;
        }
        const piece = { itemKey, col, row, rotY, walkable: WALKABLE.has(itemKey) };
        const tiles = tilesOf(piece);
        const fits = tiles.every(([x, y]) => x >= x0 && x <= x1 && y >= y0 && y <= y1 && !taken.has(key(x, y))
          && (piece.walkable || !clear.has(key(x, y))));
        if (!fits) continue;
        if (!piece.walkable) for (const [x, y] of tiles) taken.add(key(x, y));
        out.push(piece);
      }
    });
    const tables = new Set(out.filter(p => TABLES.has(p.itemKey)).flatMap(tilesOf).map(([c, r]) => key(c, r)));
    return out.filter(p => p.itemKey !== 'chairSimpleFurniture' || tables.has(key(...front(p))));
  }

  const solidTiles = pieces => pieces.filter(p => !p.walkable).flatMap(tilesOf);

  root.RuinedFortFurnishing = { furnish, clearTiles, tilesOf, solidTiles, footprint };
})(typeof window !== 'undefined' ? window : globalThis);
