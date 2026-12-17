// Mine keystone chambers (floors 10..90): the two-room layout reserved inside
// the cavern carve, its furniture placement, the per-tier runic inscriptions, and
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
//          1-5     . . . . . . .     cipher hall, 7 wide; pillars at (3, ±2), (5, ±2)
//         -1-0       . . .           throat into the existing tunnel
//
// TownMine calls footprint()/place(); game.js decorates built pieces and initializes their presentation.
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
    pillarFarLeft: [5, -2],
    pillarFarRight: [5, 2],
  });
  const DOOR_HALF_SPAN = 2; // The door's posts sit ±1.78 tiles from its centre; block the whole span.
  const PIECE_KEYS = Object.freeze(['mineGreatDoor', 'mineKeystoneTerminal', 'mineCipherPillar']);
  const CIPHER_GLOW_HEX = 0x6fe3ff;
  const CIPHER_PULSE = .18; // One-second synchronized brightness variation.
  const CIPHER_ART_COUNT = 4; // Uploaded 1086 × 1448 source sheets.
  const CIPHER_ROOT_HZ = 87.3; // F2, one octave below the ruin hum's lowest tone.
  const FIFTH = 2 ** (7 / 12); // Perfect fifth in equal temperament.
  const PILLAR_NOTES = Object.freeze([CIPHER_ROOT_HZ, CIPHER_ROOT_HZ * FIFTH, CIPHER_ROOT_HZ * 2, CIPHER_ROOT_HZ * FIFTH * 2]);
  const SCHEDULER_ID = 'mine-keystone-inscriptions'; // Shared presentation frame subscription.
  const inscriptionsByScene = new WeakMap(); // Live inscribed props belong to their scene.
  let presentationDeps = null, activeScene = null, mixer = null, lastAudioAt = -Infinity; // Active listener state.
  let activeRecords = null, schedulerRegistered = false; // Current scene's records and one-time scheduler registration.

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
    for (const name of ['terminal', 'pillarLeft', 'pillarRight', 'pillarFarLeft', 'pillarFarRight']) if (!floorKeys.has(at(name).join(','))) return null;
    const piece = (id, itemKey, [col, row], extra = {}) => ({ id, itemKey, col, row, rotY, postX: 0, postY: 0, postZ: 0, postScale: 1,
      mineChamberPiece: true, mineChamberTier: tier, ...extra });
    const furniture = [
      piece('f_mine_keystone_door', 'mineGreatDoorFurniture', at('door'), { mineChamberSealed: !!sealed }),
      piece('f_mine_keystone_terminal', 'mineKeystoneTerminalFurniture', at('terminal')),
      piece('f_mine_cipher_pillar_l', 'mineCipherPillarFurniture', at('pillarLeft'), { mineCipherSlot: 0 }),
      piece('f_mine_cipher_pillar_r', 'mineCipherPillarFurniture', at('pillarRight'), { mineCipherSlot: 1 }),
      piece('f_mine_cipher_pillar_far_l', 'mineCipherPillarFurniture', at('pillarFarLeft'), { mineCipherSlot: 2 }),
      piece('f_mine_cipher_pillar_far_r', 'mineCipherPillarFurniture', at('pillarFarRight'), { mineCipherSlot: 3 }),
    ];
    const colliders = [];
    for (let l = -DOOR_HALF_SPAN; l <= DOOR_HALF_SPAN; l++) colliders.push(tileAt(chamber, [SLOTS.door[0], l]));
    colliders.push(at('terminal'), at('pillarLeft'), at('pillarRight'), at('pillarFarLeft'), at('pillarFarRight'));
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

  // ── Runic artwork and fifth chord ─────────────────────────────────────
  function cipherImage(tier, kind = 'pillar', slot = 0, face = 0) {
    const index = ((Math.trunc(Number(tier) || 1) - 1 + Math.trunc(Number(slot) || 0) + Math.trunc(Number(face) || 0) + (kind === 'terminal' ? 2 : 0)) % CIPHER_ART_COUNT + CIPHER_ART_COUNT) % CIPHER_ART_COUNT;
    return 'docs/assets/textures/decals/runic_coding_' + (index + 1) + '.png';
  }
  function humFrequency(kind, slot = 0) {
    return kind === 'terminal' ? CIPHER_ROOT_HZ : PILLAR_NOTES[slot] ?? CIPHER_ROOT_HZ;
  }

  // Mine inscriptions reuse the shared decal material and exact surface pose.
  // Only their bounded geometry is specialized, keeping one draw per face.
  function imagePlaneGeometry(width, height, record) {
    const THREE = global.THREE; // Geometry constructors shared with the existing decal renderer.
    const aspect = Number(record?.imageAspect), fit = record?.imageFit;
    if (!Number.isFinite(aspect) || aspect <= 0 || (fit !== 'contain' && fit !== 'tileY')) {
      return new THREE.PlaneGeometry(width, height);
    }
    const sheetHeight = Math.min(height, width / aspect), sheetWidth = sheetHeight * aspect;
    const count = Math.ceil(height / sheetHeight - 1e-9);
    if (fit === 'contain' || count <= 1 || count > 64) return new THREE.PlaneGeometry(sheetWidth, sheetHeight);
    const positions = [], normals = [], uvs = [], indices = []; // One draw with independent full/clipped UVs.
    for (let i = 0; i < count; i++) {
      const top = height / 2 - i * sheetHeight, bottom = Math.max(-height / 2, top - sheetHeight);
      const fraction = (top - bottom) / sheetHeight;
      const left = -sheetWidth / 2, right = sheetWidth / 2, v = i * 4;
      positions.push(left,bottom,0, right,bottom,0, left,top,0, right,top,0);
      normals.push(0,0,1, 0,0,1, 0,0,1, 0,0,1);
      uvs.push(0,1-fraction, 1,1-fraction, 0,1, 1,1);
      indices.push(v,v+1,v+2, v+2,v+1,v+3);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    return geometry;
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
    for (const mesh of old) {
      mesh.parent?.remove(mesh);
      mesh.geometry?.dispose?.();
      mesh.material?.dispose?.(); // The shared texture stays in the decal runtime's cache.
    }
    const keep = (group.userData.authoredDecalMeshes || []).filter(mesh => !old.includes(mesh));
    if (group.userData.glowDecalMeshes) group.userData.glowDecalMeshes = group.userData.glowDecalMeshes.filter(mesh => !old.includes(mesh));
    // Use the authored local surface frames, not a camera-facing plane.
    const slot = Number(placement.mineCipherSlot) || 0;
    const records = data.decals.filter(record => isCipherId(record.id)).map((record, face) => {
      const imageName = cipherImage(tier, kind, slot, face);
      return { ...record, sourceType: 'image', tankanText: undefined, imageName,
        imageSource: '../../../' + imageName, runtimeImageSource: imageName,
        imageAspect: .75, imageFit: kind === 'pillar' ? 'tileY' : 'contain',
        width: .96, height: .96, offsetU: 0, offsetV: 0, normalOffset: .0002,
        glow: { off: ['#6fe3ff'], on: ['#6fe3ff'], cycleSeconds: 1, pulse: CIPHER_PULSE } };
    });
    if (!records.length) return 0;
    runtime.addDecals(group, { ...data, decals: records });
    const added = group.userData.authoredDecalMeshes || [];
    for (const mesh of added) {
      const record = records.find(r => r.id === mesh.userData?.decalId);
      const geometry = mesh.geometry;
      const { width, height } = geometry?.parameters || {};
      if (!record || !Number.isFinite(width) || !Number.isFinite(height)) continue;
      mesh.geometry = imagePlaneGeometry(width, height, record);
      geometry.dispose?.(); // Keep the shared renderer's material, UV-alpha port, surface pose and depth policy intact.
    }
    group.userData.authoredDecalMeshes = [...keep, ...added];
    group.userData.authoredDecalCount = keep.length + added.length;
    group.userData.authoredTankanDecalCount = keep.filter(mesh => mesh.userData?.decalSourceType === 'tankanText').length;
    group.userData.mineCipherImages = records.map(record => record.imageName);
    return added.length;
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
  function registerInscription(group, light, kind, slot) {
    const scene = group.parent;
    if (!scene) return;
    let records = inscriptionsByScene.get(scene);
    if (!records) { records = []; inscriptionsByScene.set(scene, records); }
    const existing = records.findIndex(entry => entry.object === group);
    const entry = { object: group, light, baseIntensity: kind === 'terminal' ? .55 : .45,
      frequency: humFrequency(kind, slot), offsetY: (kind === 'terminal' ? .85 : 1.3) * (Number(group.scale?.y) || 1), kind, slot };
    if (existing < 0) records.push(entry); else records[existing] = entry;
  }

  function updatePresentation({ timestamp: now }) {
    const area = presentationDeps?.getCurrentArea?.();
    const mine = global.TownMine;
    const scene = (mine?.isBoundaryFloor?.(mine.floorFromMapId?.(area)) ? presentationDeps?.getScene?.() : null) || null;
    if (scene !== activeScene) {
      mixer?.clear();
      activeScene = scene;
      activeRecords = scene ? inscriptionsByScene.get(scene) || null : null;
      lastAudioAt = -Infinity;
    }
    if (scene && !activeRecords) activeRecords = inscriptionsByScene.get(scene) || null;
    if (!activeRecords?.length) return;
    const brightness = 1 - CIPHER_PULSE * .5 * (1 + Math.sin((now % 1000) / 1000 * Math.PI * 2));
    for (let i = activeRecords.length - 1; i >= 0; i--) {
      const entry = activeRecords[i];
      if (entry.object.parent !== scene) { activeRecords.splice(i, 1); continue; }
      global.FurnitureDecalRuntime?.updateGlow?.(entry.object, now);
      if (entry.light) entry.light.intensity = entry.baseIntensity * brightness;
    }
    if (!activeRecords.length) { mixer?.clear(); return; }
    if (now - lastAudioAt < 50) return; // Smooth gain ramps permit 20 Hz positional audio sampling.
    lastAudioAt = now;
    mixer ||= global.DevRandomRuinTargetHum?.createSpatialHum?.({ maxVoices: 5, gainScale: .65 });
    mixer?.update(activeRecords, presentationDeps?.getPlayerWorld?.(), presentationDeps?.getCamera?.());
  }

  function init(deps) {
    presentationDeps = deps;
    if (schedulerRegistered || !global.RuntimeFrameScheduler?.register) return;
    global.RuntimeFrameScheduler.register(SCHEDULER_ID, updatePresentation, {
      phase: 'pre-render', owner: 'MineKeystoneChamber',
      description: 'Synchronized inscription brightness and low spatial fifth chord.',
    });
    schedulerRegistered = true;
  }
  function snapshot() {
    return { inscriptions: (activeRecords || []).map(entry => ({ kind: entry.kind, slot: entry.slot,
      frequency: entry.frequency, images: entry.object.userData.mineCipherImages, lightIntensity: entry.light?.intensity ?? null })),
      hum: mixer?.snapshot?.() || null };
  }

  // One generation-time clearance pass, using the cavern's indexed roof
  // sampler. All four pillars retain the same proportions and height.
  function fitPillarHeadroom(chamber, mesh, surface) {
    const roofHeightAt = global.CavernGenerator?.roofHeightAt;
    if (!chamber || !roofHeightAt || !mesh?.positions || !mesh?.indices) return;
    const pillars = chamber.furniture.filter(piece => piece.itemKey === 'mineCipherPillarFurniture');
    let scale = 1;
    for (const piece of pillars) {
      const x = piece.col + .5, z = piece.row + .5;
      const floor = Number(surface?.byTile?.[`${piece.col},${piece.row}`]) || 0;
      // The authored cap is .84 tiles wide and the total pillar height is
      // 2.57. Probe its full unscaled footprint, conservatively retaining
      // a small clearance even after the proportional reduction.
      for (const dx of [-.43,0,.43]) for (const dz of [-.43,0,.43]) {
        const roof = roofHeightAt(mesh, x + dx, z + dz, floor + .6);
        if (Number.isFinite(roof)) scale = Math.min(scale, (roof - floor - .06) / 2.57);
      }
    }
    scale = Math.max(.2, Math.min(1, scale));
    for (const piece of pillars) piece.postScale = scale;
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
      if (result.inscribed) {
        const light = addGlowLight(group, kind === 'terminal' ? [0, 1.05, 0] : [0, 1.5, 0.55], kind === 'terminal' ? 0.55 : 0.45, kind === 'terminal' ? 2.6 : 2.2)
          || group.getObjectByName?.('mine_chamber_glyph_light');
        registerInscription(group, light, kind, Number(placement.mineCipherSlot) || 0);
      }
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
    footprint, tileAt, facingDegrees, place, cipherImage, humFrequency, imagePlaneGeometry, fitPillarHeadroom, decorate, init, snapshot,
  });
  global.PixelProbeReports?.register('Mine inscriptions', ({ area } = {}) => global.TownMine?.isBoundaryFloor?.(global.TownMine.floorFromMapId(area)) ? 'Mine inscriptions: ' + JSON.stringify(snapshot()) : null, { atClick: true });
})(window);
