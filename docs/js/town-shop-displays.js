// Town shop displays: fort wall shelves stocked each day from their shop's own
// pool, and the General Store's wooden mannequins dressed from its clothing
// rotation. Everything on them can be stolen (js/town-theft.js keeps the books).
// Maps place them with `shopShelves: [{col,row,wall}]` and
// `shopMannequins: [{col,row,speciesId,gender}]`.
(function (root) {
  'use strict';

  const SERVICE = 'shopGoods';
  const STEAL_COLOR = '#ff5248';
  const POTION_SHOP = 'kunjiPotionWares';
  const DAILY_DRINKS = 3, DAILY_FLASKS = 3;
  const DRINK_PRICE = 200, GREATER_PRICE = 380, FLASK_PRICE = 160;
  const SHELF_FILL = 0.75, PRECIOUS = 60; // A precious good lies alone, not in a heap.
  const OUTFIT_HOLD_S = 2; // Same search as a cave skeleton's body (js/cave-site-system.js).
  const WOOD = Object.freeze({ finish: 'crate_side.png', role: 'wood', baseColor: '#a97848' });
  const TINTS = Object.freeze({ hat: 'HAT', hood: 'HOOD', torso: 'TORSO', overwear: 'CLOTH', pants: 'PANTS' });
  const BARE_PANTS = 'pants_basic';
  const HAIRLESS = Object.freeze({ hairFront: 'none', hairBack: 'none', hairSide: 'none', hairSideL: 'none', facialHair: 'none', upperFace: 'none' });

  let deps = null, taken = {}, takenDay = null;
  const maps = new Map(); // mapId -> the live displays of its current scene.
  const interactables = new Map(); // "map,col,row" -> mannequin hold target.

  const kit = () => root.RuinedFortLoot.kit;
  const rngFor = text => kit().makeRng(kit().hash(text));
  const today = () => Number(deps?.day?.()) || 0;
  function rollDay() {
    if (takenDay !== today()) { takenDay = today(); taken = {}; }
  }
  const stealButton = extra => ({ allowed: true, style: 'primary', labelColor: STEAL_COLOR, verbColor: STEAL_COLOR, ...extra });

  function init(injected) {
    deps = injected;
    root.FurnitureTableSystem?.registerService?.(SERVICE, {
      buttons: target => {
        const loot = target.placement.loot;
        return loot ? [stealButton({ icon: loot.icon, label: 'Steal ' + loot.name, action: 'obj_shop_steal' })] : [];
      },
      onAction(action, target) {
        const loot = target.placement.loot;
        if (action !== 'obj_shop_steal' || !loot || !target.holder.parent) return { ok: false, message: 'Nothing left to steal.' };
        if (!loot.take()) return { ok: false, message: 'You cannot carry that.' };
        // Aiming anywhere at a heap takes the piece on top, so nothing is left floating.
        const holder = loot.heap ? topOfHeap(target.holder.parent, loot.heap) : target.holder;
        holder.parent.remove(holder);
        root.FurnitureTableSystem.invalidateFocus?.();
        return { ok: true, message: '' };
      },
    });
  }
  const topOfHeap = (layer, id) => layer.children.filter(h => h.userData.surfacePlacement?.loot?.heap === id)
    .reduce((top, h) => (h.userData.surfacePlacement.loot.order > top.userData.surfacePlacement.loot.order ? h : top));

  // ── Stock ─────────────────────────────────────────────────────────
  // Today's potions and flasks at the Kunjis', on top of their standing wares.
  function dailyPotionGoods(day = today()) {
    const recipes = Object.entries(root.AlchemySystem?.RECIPE_DEFS || {});
    const standing = new Set((deps?.getShopStock?.()?.[POTION_SHOP]?.goods || []).map(item => item.alchemyRecipeId).filter(Boolean));
    const rng = rngFor('potions:' + day);
    const draw = (mode, count) => {
      const pool = recipes.filter(([id, recipe]) => recipe.useMode === mode && !standing.has(id));
      const out = [];
      while (out.length < count && pool.length) out.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]);
      return out;
    };
    return [...draw('drink', DAILY_DRINKS), ...draw('throw', DAILY_FLASKS)].map(([id, recipe]) => ({
      key: 'daily_' + id, name: recipe.label, icon: recipe.icon || '🧪', desc: recipe.desc || 'Today\'s brew.',
      price: recipe.useMode === 'throw' ? FLASK_PRICE : id.startsWith('greater') ? GREATER_PRICE : DRINK_PRICE,
      alchemyRecipeId: id, quantity: 1, conditions: {},
    }));
  }

  // The shop trading in a building, and everything that can sit on its shelves.
  function shopFor(mapId) {
    const shops = Object.entries(deps.getShopStock?.() || {}).filter(([, shop]) => shop.dialogueAccess?.businessMaps?.includes(mapId));
    if (!shops.length) return null;
    const owners = [...new Set(shops.flatMap(([, shop]) => shop.dialogueAccess.sellerIds || []))];
    const world = deps.lootShopWorldState();
    const eligible = entry => root.ConditionRegistry?.entryEligible?.(entry, world) !== false;
    const goods = [];
    const add = (key, price, extra) => {
      if (key && (deps.ITEM_DEFS[key] || deps.TOOL_ITEM_DEFS[key])) goods.push({ key, price: Math.max(1, Math.round(price) || 5), ...extra });
    };
    for (const [id, shop] of shops) {
      const listed = [...(shop.goods || []), ...(id === POTION_SHOP ? dailyPotionGoods() : [])].filter(eligible);
      for (const item of listed) {
        if (item.givesTool) add(item.givesTool, item.price, { tool: true });
        if (item.givesTrinket) add((root.TrinketSystem?.LOOT_KEY_PREFIX || 'trinket_') + item.givesTrinket, item.price);
        const units = Object.values(item.gives || {}).reduce((sum, n) => sum + (Number(n) || 0), 0);
        for (const key of Object.keys(item.gives || {})) add(key, Number(item.price) / units || (deps.ITEM_DEFS[key]?.sellPrice || 0) * 2);
        if (item.alchemyRecipeId) add(root.AlchemySystem?.ensureRecipeItemDef?.(item.alchemyRecipeId, Math.max(0, Number(item.alchemyPotencyTier) || 0)), item.price, { potion: true });
      }
      for (const plan of [...Object.values(shop.tiers || {}), ...Object.values(shop.additions || {})].filter(eligible)) add(plan.planItem, plan.price);
    }
    return { goods, owners };
  }

  function addToPack(entry) {
    const have = Math.max(0, Number(deps.inventory[entry.key]) || 0);
    if (have + 1 > (root.InventoryStacks?.MAX_TOTAL ?? 9999)) return false;
    deps.inventory[entry.key] = have + 1;
    if (entry.potion) root.AlchemySystem?.recordPotionAcquisition?.(entry.key, 1);
    if (entry.tool) {
      const gear = deps.getGear?.();
      // Found, not learned: owning it must not teach its shape to the forge (js/modular-weapons.js).
      if (gear && !gear.tools?.[entry.key]) (gear.foundWeapons ||= {})[entry.key] = true;
    }
    return true;
  }
  const nameOf = entry => (entry.tool ? deps.TOOL_ITEM_DEFS[entry.key]?.label : deps.ITEM_DEFS[entry.key]?.label) || entry.key;
  const iconOf = entry => (entry.tool ? deps.TOOL_ITEM_DEFS[entry.key]?.icon : deps.ITEM_DEFS[entry.key]?.icon) || '📦';

  // ── Shelves ───────────────────────────────────────────────────────
  async function shelfRecords(shop, shelfId, mapId) {
    if (!shop?.goods.length) return [];
    const { SLOT_U, placement, itemSprite, weaponSprite, arrangeBoard, stands, heap, cluster, heapRotation } = kit();
    const rng = rngFor(today() + ':' + shelfId);
    const jobs = [];
    SLOT_U.forEach((u, slot) => {
      if (rng() >= SHELF_FILL) return;
      const entry = shop.goods[Math.floor(rng() * shop.goods.length)];
      const def = entry.tool ? deps.TOOL_ITEM_DEFS[entry.key] : deps.ITEM_DEFS[entry.key];
      const art = () => (entry.tool && def.sprite ? weaponSprite(def) : itemSprite(entry.key));
      const slotId = shelfId + '.' + slot, upright = !entry.tool && stands(entry.key, def);
      const count = entry.price > PRECIOUS ? 1 : 2 + Math.floor(rng() * 2);
      const loot = (piece, extra) => ({
        key: entry.key, name: nameOf(entry), icon: iconOf(entry), ...extra,
        take() {
          if (!addToPack(entry)) return false;
          taken[piece] = (Number(taken[piece]) || 0) + 1;
          root.TownTheft?.recordTheft([{ key: entry.key, qty: 1, price: entry.price }], shop.owners);
          deps.showToast?.('Stole ' + nameOf(entry) + '.', true);
          deps.refresh?.();
          deps.save?.();
          return true;
        },
      });
      const add = (record) => jobs.push(record.then(r => Object.assign(r, { service: SERVICE })));
      if (upright) {
        const spots = cluster(count, rng, entry.price > PRECIOUS ? 0 : 0.05);
        spots.forEach((at, i) => {
          const piece = slotId + '.' + i;
          if (taken[piece]) return;
          add(placement(art(), 'shelf-top', loot(piece), { u: u + at.u, v: at.v, size: 0.17, icon: iconOf(entry), half: 0.05, high: 0.17 }));
        });
        return;
      }
      const spots = heap(count, rng, count > 1 ? 0.05 : 0);
      spots.slice(0, Math.max(0, spots.length - (Number(taken[slotId]) || 0))).forEach(at => add(placement(art(), 'shelf-top',
        loot(slotId, { heap: slotId, order: at.order }), { u: u + at.u, v: at.v, normal: at.normal, size: 0.17, preset: 'flat',
          icon: iconOf(entry), rotation: heapRotation(at), half: 0.085, high: 0.09, low: -0.02 })));
    });
    const records = (await Promise.all(jobs)).filter(Boolean);
    return arrangeBoard(records, rngFor(mapId + shelfId + 'turn'), { u0: -0.45, u1: 0.45, v0: -0.12, v1: 0.125 });
  }

  async function buildShelves(view) {
    const { mapId, scene, floorAt, mapData } = view;
    const spots = mapData.shopShelves || [];
    if (!spots.length) return;
    const data = await root.AuthoredFurniture?.load?.('fortWallShelf');
    if (!data || !view.alive()) return;
    const shop = shopFor(mapId);
    const { SHELF_HEIGHTS, against } = kit();
    await Promise.all(spots.flatMap((spot, i) => SHELF_HEIGHTS.map(async (height, level) => {
      const id = 'shop:' + mapId + ':' + i + '.' + level;
      const floorY = floorAt(spot.col, spot.row);
      const at = against(scene, floorY, spot.col, spot.row, spot.wall, height);
      const group = root.AuthoredFurniture.buildGroup(data, 0x8a5a30);
      group.name = 'ShopShelf_' + id;
      group.position.set(at.x, floorY + height, at.z);
      group.rotation.y = at.rotY * Math.PI / 180;
      deps.markOutline?.(group); // Before the PNG goods are added: they are never outlined.
      scene.add(group);
      const prop = root.WorldCollision?.registerPhysicalProp?.({ area: mapId, id, owner: group, mesh: group });
      view.disposers.push(() => { root.FurnitureTableSystem?.unregisterPlacement?.(mapId, id); prop?.dispose?.(); group.parent?.remove(group); });
      const surfaceItems = await shelfRecords(shop, id, mapId);
      if (!view.alive()) return;
      root.FurnitureTableSystem?.registerPlacement?.(mapId, { id, key: 'fortWallShelf', col: spot.col, row: spot.row, rotY: at.rotY,
        serviceId: SERVICE, nonColliding: true, surfaceItems }, group, { fw: 1, fd: 1, walkable: true });
    })));
  }

  // ── Mannequins ────────────────────────────────────────────────────
  function outfitFor(mapId, index) {
    const world = deps.lootShopWorldState();
    const pieces = (deps.getClothingPieces?.() || []).filter(piece => root.ConditionRegistry?.entryEligible?.(piece, world) !== false);
    const rng = rngFor('outfit:' + today() + ':' + mapId + ':' + index);
    const pick = list => list[Math.floor(rng() * list.length)];
    const catalog = root.DyeSystem.getCatalog();
    const dyeFor = (piece, channel) => {
      const group = channel === 'A' ? root.ClothingDyeGroups?.groupFor(piece, 'A') || 'cloth' : 'cloth';
      const palette = root.ClothingDyeGroups?.palette(group, catalog) || catalog;
      return palette.length ? pick(palette) : null;
    };
    const of = (...slots) => pieces.filter(piece => slots.includes(piece.category));
    const chosen = [of('pants'), of('torso', 'overwear'), rng() < 0.6 ? of('hat', 'hood') : []].filter(list => list.length).map(pick);
    return chosen.map((piece, n) => {
      const dyeA = dyeFor(piece, 'A'), dyeB = piece.usesB ? dyeFor(piece, 'B') : null;
      const dyeLabel = [dyeA?.label, dyeB?.label].filter(Boolean).join(' & ');
      return {
        uid: 'citem_mq_' + today() + '_' + index + '_' + n, cosmeticId: piece.id, slot: piece.category,
        label: (dyeLabel ? dyeLabel + ' ' : '') + piece.label, baseLabel: piece.label,
        colorA: dyeA && root.DyeSystem.toClothingColor(dyeA), colorB: dyeB && root.DyeSystem.toClothingColor(dyeB),
        price: piece.price, sellPrice: Math.floor(piece.price * 0.4), sprite: deps.clothingSpriteForCosmetic?.(piece.id),
        dyeIds: { a: dyeA?.id || null, b: dyeB?.id || null },
      };
    });
  }
  function recordFor(spec, outfit) {
    const appliedDyes = {};
    for (const item of outfit) {
      const key = TINTS[item.slot];
      if (item.dyeIds?.a) appliedDyes[key] = item.dyeIds.a;
      if (item.dyeIds?.b) appliedDyes[key + '_B'] = item.dyeIds.b;
    }
    return {
      name: 'Mannequin', equippedCosmetics: outfit.map(item => item.cosmeticId), appliedDyes,
      appearance: { speciesId: spec.speciesId, gender: spec.gender, cosmetics: { ...HAIRLESS }, randomSeed: 'mannequin:' + spec.speciesId + ':' + spec.gender },
    };
  }
  // Mannequins have blank faces. Done on the built profile: eyes are mandatory for living fighters, so a saved 'none' is ignored.
  const blankEyes = profile => { profile.eyes = { id: 'none', tintSlot: null, layers: [] }; profile.omitSpeciesEyes = true; };
  const carve = (record, view) => root.HobunjiStatueCarving.create(record, { ...WOOD, prepareProfile: blankEyes, isCanceled: () => !view.alive() });

  // The painted pixels the clothes add over the bare portrait.
  function clothesOnly(dressed, bare) {
    const { width, height } = dressed;
    const canvas = root.document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bare, 0, 0, width, height);
    const under = ctx.getImageData(0, 0, width, height).data;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(dressed, 0, 0);
    const image = ctx.getImageData(0, 0, width, height), data = image.data;
    for (let i = 0; i < data.length; i += 4) {
      if (Math.abs(data[i] - under[i]) + Math.abs(data[i + 1] - under[i + 1]) + Math.abs(data[i + 2] - under[i + 2]) + Math.abs(data[i + 3] - under[i + 3]) < 12) data[i + 3] = 0;
    }
    ctx.putImageData(image, 0, 0);
    return canvas;
  }
  // Keeps only the dressed carving's body, head and pants surfaces and repaints
  // them with the clothes' own colours, to lie just over the bare wood figure.
  function clothingShell(figure, bare) {
    const THREE = root.THREE;
    const front = clothesOnly(figure.portrait.front, bare.portrait.front), back = clothesOnly(figure.portrait.back, bare.portrait.back);
    const pants = figure.native.pants?.canvas || null;
    const drop = [], paint = [];
    figure.model.traverse(mesh => {
      if (!mesh.isMesh) return;
      const id = mesh.userData.authoredPart?.id || mesh.parent?.userData?.authoredPart?.id;
      const rear = !mesh.userData.authoredPart && !!mesh.parent?.userData?.authoredPart; // A statue sprite's back face is its unnamed child.
      if (id === 'statue_body' || id === 'statue_head') paint.push([mesh, rear ? back : front, rear]);
      else if (id === 'statue_pants' && pants) paint.push([mesh, pants, rear]);
      else if (mesh.userData.authoredPart) drop.push(mesh); // Wooden hands and feet already stand on the bare figure.
    });
    for (const [mesh, canvas, rear] of paint) {
      const texture = new THREE.CanvasTexture(canvas);
      const old = mesh.material;
      mesh.material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, alphaTest: 0.3, side: old.side, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
      old.map?.dispose?.(); old.dispose();
      mesh.position.z += rear ? -0.001 : 0.002; // Clear of the wood it lies on.
    }
    for (const mesh of drop) {
      mesh.userData.glbDisposed = true;
      mesh.parent?.remove(mesh);
      mesh.traverse(node => { node.userData.glbDisposed = true; });
    }
    return figure.model;
  }

  async function buildMannequin(view, spec, index) {
    const { mapId, scene, floorAt, registerInteractable } = view;
    const id = 'mannequin:' + mapId + ':' + index;
    const holder = new root.THREE.Group();
    holder.name = 'ShopMannequin_' + id;
    const floorY = floorAt(spec.col, spec.row);
    holder.position.set(spec.col + 0.5, floorY, spec.row + 0.5);
    holder.rotation.y = (Number(spec.rotY ?? 180)) * Math.PI / 180;
    scene.add(holder);
    let prop = null, models = [];
    view.disposers.push(() => {
      prop?.dispose?.();
      for (const model of models) root.HobunjiStatueCarving.disposeModel(model);
      holder.parent?.remove(holder);
      interactables.delete(mapId + ',' + spec.col + ',' + spec.row);
    });
    // Solid from the first frame; the carving itself arrives when its art has baked.
    prop = root.WorldCollision?.registerPhysicalProp?.({ area: mapId, id, owner: holder, standable: false,
      bounds: { minX: spec.col + 0.25, maxX: spec.col + 0.75, minY: floorY, maxY: floorY + 1.4, minZ: spec.row + 0.3, maxZ: spec.row + 0.7 } });

    const outfit = taken[id] ? [] : outfitFor(mapId, index);
    const bare = await carve(recordFor(spec, [{ cosmeticId: BARE_PANTS, slot: 'pants' }]), view);
    if (!view.alive()) return root.HobunjiStatueCarving.disposeModel(bare.model);
    const scale = 1 / (bare.native.fit || 1); // The statue bake fits a figure into its piece; undo that to stand it life size.
    bare.model.scale.setScalar(scale);
    holder.add(bare.model);
    models.push(bare.model);
    let shell = null;
    if (outfit.length) {
      const dressed = await carve(recordFor(spec, outfit), view);
      if (!view.alive()) return root.HobunjiStatueCarving.disposeModel(dressed.model);
      shell = clothingShell(dressed, bare);
      shell.scale.setScalar((1 / (dressed.native.fit || 1)) * 1.004);
      shell.visible = !taken[id];
      holder.add(shell);
      models.push(shell);
    }
    holder.traverse(node => {
      const part = node.userData.authoredPart;
      if (part?.kind === 'statueSprite') { node.userData.isPngPlane = true; for (const child of node.children) if (!child.userData.authoredPart) child.userData.isPngPlane = true; }
      else if (part?.kind === 'glb') deps.markOutline?.(node); // Only the rounded wooden hands and feet; the portrait and pants keep their painted ink.
    });

    const strip = () => {
      if (taken[id] || !outfit.length) return { ok: false, message: 'There is nothing to take.' };
      const pack = deps.getPackClothing();
      const shopOwners = shopFor(mapId)?.owners || [];
      const stolen = outfit.map(({ dyeIds, ...item }, n) => ({ ...item, uid: item.uid + '_' + Date.now().toString(36) + n }));
      pack.push(...stolen);
      taken[id] = 1;
      if (shell) shell.visible = false;
      root.TownTheft?.recordTheft(stolen.map(article => ({ article, price: article.price })), shopOwners);
      deps.refresh?.();
      deps.save?.();
      return { ok: true, message: 'Stole ' + stolen.map(item => item.label).join(', ') + '.' };
    };
    const target = {
      id, col: spec.col, row: spec.row, mesh: holder, type: 'shop_mannequin', label: 'Mannequin',
      holdSeconds: OUTFIT_HOLD_S, holdLabel: 'Stealing outfit…',
      getButtons: () => (taken[id] || !outfit.length ? [] : [stealButton({ icon: '👘', label: 'Steal Outfit',
        action: 'corpse_hold_loot', holdTargetId: id, requiresHold: true, worldInteraction: true, promptRoot: holder })]),
      onAction: action => (action === 'obj_loot_corpse' ? strip() : { ok: false, message: 'Hold to steal the outfit.' }),
    };
    interactables.set(mapId + ',' + spec.col + ',' + spec.row, target);
    registerInteractable?.(spec.col, spec.row, target);
  }

  // The hold target js/corpse-hold-loot.js searches, when the reticle is on a dressed mannequin.
  function holdTarget(mapId, col, row) {
    const target = interactables.get(mapId + ',' + col + ',' + row);
    return target && !taken[target.id] && target.getButtons().length ? target : null;
  }

  // ── Scenes ────────────────────────────────────────────────────────
  function teardown(mapId) {
    const view = maps.get(mapId);
    if (!view) return;
    view.dead = true;
    for (const dispose of view.disposers) dispose();
    maps.delete(mapId);
  }
  function build(context) {
    teardown(context.mapId);
    const view = { ...context, disposers: [], dead: false, day: today() };
    view.alive = () => !view.dead && context.alive?.() !== false;
    maps.set(view.mapId, view);
    const warn = error => deps.debugLog?.('[shop displays] ' + view.mapId + ': ' + error.message, 'warn');
    const mannequins = view.mapData.shopMannequins || [];
    // Mannequins bake in the background, one at a time, so entering the shop never waits on them.
    mannequins.reduce((chain, spec, i) => chain.then(() => (view.alive() ? buildMannequin(view, spec, i) : null)).catch(warn), Promise.resolve());
    return buildShelves(view).catch(warn);
  }
  // Called while a building's scene is built. Resolves once its shelves stand.
  function decorate(context) {
    if (!deps || !(context.mapData?.shopShelves?.length || context.mapData?.shopMannequins?.length)) return Promise.resolve();
    rollDay();
    return build(context);
  }
  // A new day restocks every shop that has been built.
  function onNewDay() {
    rollDay();
    for (const view of [...maps.values()]) if (view.day !== today()) build(view);
  }

  function serialize() { return { day: takenDay, taken: { ...taken } }; }
  function restore(saved) {
    for (const mapId of [...maps.keys()]) teardown(mapId); // Another character's thefts must not carry over.
    takenDay = saved?.day ?? null;
    taken = { ...(saved?.taken || {}) };
  }

  root.TownShopDisplays = Object.freeze({ init, decorate, discard: teardown, onNewDay, holdTarget, dailyPotionGoods, shopFor, serialize, restore,
    getDebug: () => ({ day: takenDay, taken: { ...taken }, maps: [...maps.keys()], mannequins: [...interactables.keys()] }) });
})(typeof window !== 'undefined' ? window : globalThis);
