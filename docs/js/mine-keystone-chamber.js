// Mine keystone chambers (floors 10..90): the two-room layout reserved inside
// the cavern carve, its furniture placement, the per-tier Tankan cipher, and
// the live decoration of the three authored pieces (mineGreatDoor,
// mineKeystoneTerminal, mineCipherPillar — dark-grey variants of the ruin
// door, stone pedestal and target pillar).
//
// Layout, in [forward, lateral] tiles from the anchor tunnel tile (forward
// runs away from the cave into rock; see CavernSculptor's reserveChamber):
//
//   forward 13   . . D D D D D . .   Great Door on the sanctum's back row
//           ..   . . . . . . . . .
//           10   . . . . T . . . .   keystone terminal
//         8-13   sanctum, 9 wide
//          6-7       . . .           passage, 3 wide
//          1-5     . . . . . . .     cipher hall, 7 wide; pillars at (3, ±2)
//         -1-0       . . .           throat into the existing tunnel
//
// Everything here is data plus pure helpers; game.js calls decorate() once
// per built chamber piece, TownMine calls footprint()/place().
(function (global) {
  'use strict';

  const ROOMS = Object.freeze([
    { name: 'throat', forward: [-1, 0], lateral: [-1, 1] },
    { name: 'hall', forward: [1, 5], lateral: [-3, 3] },
    { name: 'passage', forward: [6, 7], lateral: [-1, 1] },
    { name: 'sanctum', forward: [8, 13], lateral: [-4, 4] },
  ]);
  const SLOTS = Object.freeze({
    door: [13, 0],
    terminal: [10, 0],
    pillarLeft: [3, -2],
    pillarRight: [3, 2],
  });
  const DOOR_HALF_SPAN = 2; // The door's posts sit ±1.78 tiles from its centre; block the whole span.
  const PIECE_KEYS = Object.freeze(['mineGreatDoor', 'mineKeystoneTerminal', 'mineCipherPillar']);
  const CIPHER_GLOW_HEX = 0x6fe3ff;

  let cachedFootprint = null;
  function footprint() {
    if (cachedFootprint) return cachedFootprint;
    const tiles = [];
    for (const room of ROOMS) {
      for (let f = room.forward[0]; f <= room.forward[1]; f++) for (let l = room.lateral[0]; l <= room.lateral[1]; l++) tiles.push([f, l]);
    }
    return (cachedFootprint = Object.freeze(tiles.map(t => Object.freeze(t))));
  }

  // Grid tile for a [forward, lateral] slot in a carved chamber frame.
  function tileAt(chamber, [f, l]) {
    const [ac, ar] = chamber.anchor, [fx, fz] = chamber.forward, [lx, lz] = chamber.lateral;
    return [ac + fx * f + lx * l, ar + fz * f + lz * l];
  }
  // Furniture faces back toward the anchor (local +Z = -forward); rotY in degrees.
  function facingDegrees(forward) {
    const deg = Math.round(Math.atan2(-forward[0], -forward[1]) * 180 / Math.PI);
    return deg === -0 ? 0 : deg;
  }

  // Furniture, colliders and reserved cells for a carved chamber. floorTiles
  // is the final walkable floor; returns null if the carve lost a slot.
  function place(chamber, { floor, tier, floorNumber, sealed }) {
    if (!chamber?.anchor || !chamber.forward || !chamber.lateral) return null;
    const floorKeys = new Set((floor || []).map(t => t.join(',')));
    const rotY = facingDegrees(chamber.forward);
    const at = name => tileAt(chamber, SLOTS[name]);
    for (const name of ['terminal', 'pillarLeft', 'pillarRight']) if (!floorKeys.has(at(name).join(','))) return null;
    const piece = (id, itemKey, [col, row], extra = {}) => ({ id, itemKey, col, row, rotY, postX: 0, postY: 0, postZ: 0, postScale: 1,
      mineChamberPiece: true, mineChamberTier: tier, ...extra });
    const furniture = [
      piece('f_mine_keystone_door', 'mineGreatDoorFurniture', at('door'), { mineChamberSealed: !!sealed }),
      piece('f_mine_keystone_terminal', 'mineKeystoneTerminalFurniture', at('terminal')),
      piece('f_mine_cipher_pillar_l', 'mineCipherPillarFurniture', at('pillarLeft'), { mineCipherSlot: 0 }),
      piece('f_mine_cipher_pillar_r', 'mineCipherPillarFurniture', at('pillarRight'), { mineCipherSlot: 1 }),
    ];
    const colliders = [];
    for (let l = -DOOR_HALF_SPAN; l <= DOOR_HALF_SPAN; l++) colliders.push(tileAt(chamber, [SLOTS.door[0], l]));
    colliders.push(at('terminal'), at('pillarLeft'), at('pillarRight'));
    const reserved = new Set(chamber.tiles ? chamber.tiles.map(t => t.join(',')) : []);
    for (const tile of colliders) reserved.add(tile.join(','));
    const [doorCol, doorRow] = at('door');
    return {
      info: { floor: floorNumber, tier, doorCol, doorRow, sealed: !!sealed, carved: true, rotY,
        terminal: at('terminal'), anchor: chamber.anchor.slice(), forward: chamber.forward.slice() },
      furniture,
      colliders: colliders.filter(t => floorKeys.has(t.join(','))),
      reserved,
    };
  }

  // ── Per-tier Tankan cipher ────────────────────────────────────────────────
  // Densely packed seeded letters (the Tankan font maps Latin letters to its
  // glyphs), one vertical column per word. Deterministic per tier and slot,
  // so every visit to a tier reads the same inscription.
  function seededRng(seedText) {
    let state = 2166136261;
    for (let i = 0; i < seedText.length; i++) state = Math.imul(state ^ seedText.charCodeAt(i), 16777619) >>> 0;
    return () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
  }
  const CIPHER_SHAPES = Object.freeze({ pillar: { columns: 5, length: 12 }, terminal: { columns: 6, length: 6 } });
  function cipherText(tier, kind = 'pillar', slot = 0) {
    const shape = CIPHER_SHAPES[kind] || CIPHER_SHAPES.pillar;
    const rnd = seededRng(`mine-keystone-cipher:${tier}:${kind}:${slot}`);
    const letters = 'abcdefghijklmnopqrstuvwxyz';
    const words = [];
    for (let w = 0; w < shape.columns; w++) {
      let word = '';
      const length = shape.length - Math.floor(rnd() * 3); // Ragged column ends read as worn script, not a grid.
      for (let i = 0; i < length; i++) word += letters[Math.floor(rnd() * letters.length)];
      words.push(word);
    }
    return words.join(' ');
  }

  // ── Live decoration of a built chamber piece ──────────────────────────────
  function cipherKindFor(furnitureKey) {
    return furnitureKey === 'mineKeystoneTerminal' ? 'terminal' : furnitureKey === 'mineCipherPillar' ? 'pillar' : null;
  }
  const isCipherId = id => typeof id === 'string' && /^cipher(_|$)/.test(id); // 'cipher', 'cipher_back', 'cipher_east', ...
  function inscribe(group, placement, kind) {
    const runtime = global.FurnitureDecalRuntime;
    const data = group?.userData?.authoredFurnitureData;
    if (!runtime?.addDecals || !data?.decals?.length) return 0;
    const tier = Number(placement.mineChamberTier) || 1;
    const old = (group.userData.authoredDecalMeshes || []).filter(mesh => isCipherId(mesh.userData?.decalId));
    if (!old.length) return 0;
    for (const mesh of old) {
      mesh.parent?.remove(mesh);
      mesh.geometry?.dispose?.();
      mesh.material?.dispose?.(); // The shared texture stays in the decal runtime's cache.
    }
    const keep = (group.userData.authoredDecalMeshes || []).filter(mesh => !old.includes(mesh));
    if (group.userData.glowDecalMeshes) group.userData.glowDecalMeshes = group.userData.glowDecalMeshes.filter(mesh => !old.includes(mesh));
    // Every cipher face (all four tall pillar faces; the terminal's top) reads its own seeded text.
    const slot = Number(placement.mineCipherSlot) || 0;
    const records = data.decals.filter(record => isCipherId(record.id))
      .map((record, face) => ({ ...record, tankanText: cipherText(tier, kind, slot * 4 + face) }));
    runtime.addDecals(group, { ...data, decals: records });
    group.userData.authoredDecalMeshes = [...keep, ...(group.userData.authoredDecalMeshes || [])];
    group.userData.mineCipherText = records.map(record => record.tankanText);
    return records.length;
  }
  // A fake-light pool lets the glowing glyphs read through the mine darkness
  // compositor; the 3D materials stay unlit like every other authored piece.
  function addGlowLight(group, position, intensity, distance) {
    const THREE = global.THREE;
    if (!THREE?.PointLight || group.getObjectByName?.('mine_chamber_glyph_light')) return null;
    const light = new THREE.PointLight(CIPHER_GLOW_HEX, intensity, distance, 2);
    light.name = 'mine_chamber_glyph_light';
    light.position.set(position[0], position[1], position[2]);
    light.userData.intentionalFakeLightSource = true;
    light.userData.furnitureLightMask = true;
    global.FurnitureLightRegistry?.register?.(light);
    group.add(light);
    return light;
  }
  function doorIsOpen(tier) {
    const mine = global.TownMine;
    return !!mine?.unlockedMineTier && mine.unlockedMineTier() > tier;
  }
  function decorate(group, placement) {
    if (!group || !placement?.mineChamberPiece) return null;
    const key = group.userData?.authoredFurnitureKey || null;
    const tier = Number(placement.mineChamberTier) || 1;
    const kind = cipherKindFor(key);
    const result = { key, tier, inscribed: 0, open: false };
    if (kind) {
      result.inscribed = inscribe(group, placement, kind);
      addGlowLight(group, kind === 'terminal' ? [0, 1.05, 0] : [0, 1.5, 0.55], kind === 'terminal' ? 0.55 : 0.45, kind === 'terminal' ? 2.6 : 2.2);
    } else if (key === 'mineGreatDoor') {
      result.open = !placement.mineChamberSealed && doorIsOpen(tier);
      if (result.open) {
        const leafPose = group.userData.authoredFurnitureData?.chamberLeafOpen;
        const leaf = group.userData.meshById?.get?.('leaf');
        if (leaf && Number.isFinite(Number(leafPose?.y))) leaf.position.y = Number(leafPose.y); // Same sunk pose as the ruin door's opened motion.
        global.FurnitureDecalRuntime?.setGlowState?.(group, 1);
        global.FurnitureDecalRuntime?.updateGlow?.(group);
        addGlowLight(group, [0, 1.6, 0.6], 0.35, 3);
      }
    }
    group.userData.mineChamberDecoration = result;
    return result;
  }

  global.MineKeystoneChamber = Object.freeze({
    ROOMS, SLOTS, PIECE_KEYS, DOOR_HALF_SPAN,
    footprint, tileAt, facingDegrees, place, cipherText, decorate,
  });
})(window);
