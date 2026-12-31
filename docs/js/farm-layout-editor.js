(() => {
  'use strict';

  // Farm Layout editor. Reuses the shared House/Barn layout modal
  // (FarmPanel.openLayoutEditor, docs/js/farm-panel-core.js) with an adapter
  // whose pieces are whole farm structures: the assembled house, each
  // connected barn (its rooms plus attached incubators), every production
  // building and the shipping box. Pieces drag-move in the live top-down
  // view; barns and production buildings also turn in quarter steps. Every change goes
  // through the structure's own authority (HousePieces.moveHouse,
  // FarmBuildings.moveGroup, FarmProduction.move/rotate,
  // FarmCrates.moveShippingBox), so saves, meshes and occupancy stay coherent.
  // Individual house rooms and barn incubators stay in their own editors.

  let deps = null; // getHousePieces, getFarmBuildings, hasFarmPermission, showToast, esc, COLS, ROWS (game.js).

  function init(injectedDeps) { deps = injectedDeps; }

  const canAlter = () => deps?.hasFarmPermission?.('alterFarm') === true;
  const productionDefs = () => window.FARM_SPECIALIZATIONS_CONFIG?.buildings || {};

  function boundsOf(rects) {
    let minC = Infinity, minR = Infinity, maxC = -Infinity, maxR = -Infinity;
    for (const rect of rects) {
      minC = Math.min(minC, rect.col); minR = Math.min(minR, rect.row);
      maxC = Math.max(maxC, rect.col + rect.w); maxR = Math.max(maxR, rect.row + rect.h);
    }
    return { col: minC, row: minR, w: maxC - minC, h: maxR - minR };
  }

  function housePiece() {
    const rooms = (deps.getHousePieces() || []).filter(room => !room.homeId);
    if (!rooms.length) return null;
    return { id: 'farm_house', kind: 'house', ...boundsOf(rooms), rooms: rooms.length, foundation: rooms.some(room => room.stage === 'foundation') };
  }

  function cabinPieces() {
    const rooms = deps.getHousePieces() || []; // One draggable structure per household, including all its rooms.
    return rooms.filter(room => room.homeId && room.id === 'cabin:' + room.homeId)
      .map(starter => {
        const parts = rooms.filter(room => room.homeId === starter.homeId);
        return { id: starter.id, homeId: starter.homeId, kind: 'cabin', ...boundsOf(parts), rooms: parts.length,
          rects: parts.map(({id,col,row,w,h}) => ({id,col,row,w,h})) };
      });
  }

  function barnPieces() {
    const seen = new Set(), out = []; // A connected barn appears once, however many rooms it has.
    for (const barn of deps.getFarmBuildings() || []) {
      if (barn.kind !== 'barn' || seen.has(barn.id)) continue;
      const rooms = window.FarmBuildings?.connectedBarnRooms?.(barn.id) || [barn];
      rooms.forEach(room => seen.add(room.id));
      const parts = window.BarnIncubator?.createBarnLayoutAdapter?.(barn.id)?.getPieces?.() || rooms; // Rooms plus attached incubators, in farm coordinates.
      const rects = parts.map(part => ({ id: part.id, col: part.col, row: part.row, w: part.w, h: part.h }));
      out.push({ id: 'farm_barn_' + barn.id, kind: 'barn', anchorId: barn.id, roomIds: rooms.map(room => room.id), rects, ...boundsOf(rects),
        rooms: rooms.length, rot: barn.rot || 0, foundation: rooms.some(room => room.stage === 'foundation') });
    }
    return out;
  }

  function productionPieces() {
    const api = window.FarmProduction;
    return (api?.entries?.() || []).map(entry => ({ id: entry.id, kind: 'production', key: entry.key, rot: entry.rot || 0,
      col: entry.col, row: entry.row, ...api.footprint(entry) }));
  }

  function shippingPiece() {
    const box = window.FarmCrates?.getShippingBox?.();
    return box ? { id: box.id, kind: 'shipping', col: box.col, row: box.row, w: box.w, h: box.h, label: box.label } : null;
  }

  function label(piece) {
    if (piece.kind === 'cabin') return 'Farmhand Cabin';
    if (piece.kind === 'house') return 'House' + (piece.rooms > 1 ? ` (${piece.rooms} rooms)` : '') + (piece.foundation ? ' · unbuilt rooms' : '');
    if (piece.kind === 'barn') {
      const room = deps.getFarmBuildings().find(entry => entry.id === piece.anchorId);
      const name = piece.rooms > 1 ? `Barn (${piece.rooms} rooms)` : (room ? window.FarmBuildings?.label?.(room) : null) || 'Barn';
      return name + (piece.foundation ? ' (foundation)' : '');
    }
    if (piece.kind === 'production') return productionDefs()[piece.key]?.label || 'Building';
    return String(piece.label || 'Shipping Box').replace(/^\S+\s/, '');
  }

  function icon(piece) {
    if (piece.kind === 'house' || piece.kind === 'cabin') return '🏠';
    if (piece.kind === 'barn') return '🏚';
    if (piece.kind === 'production') return productionDefs()[piece.key]?.icon || '🏗';
    return piece.kind === 'coop' ? '🕊️' : '📦';
  }

  function canMove(piece, col, row) {
    if (!canAlter() || !Number.isInteger(col) || !Number.isInteger(row)) return false;
    if (piece.kind === 'cabin') return window.FarmAccess?.isFarmOwner?.() ? null : false; // Validate the actual footprint on release.
    if (piece.kind === 'house') return window.FarmAccess?.isFarmOwner?.() === false ? false : null; // HousePieces.moveHouse validates every room on release.
    if (piece.kind === 'barn') {
      const dCol = col - piece.col, dRow = row - piece.row;
      const travelling = new Set(piece.rects.map(rect => rect.id)); // The barn never collides with its own current tiles.
      return piece.rects.every(rect => window.FarmBuildings.canPlaceAt(rect.col + dCol, rect.row + dRow, rect.w, rect.h, travelling));
    }
    if (piece.kind === 'production') return window.FarmProduction.canPlace(piece.key, col, row, piece.id, piece.rot);
    return window.FarmBuildings.canPlaceAt(col, row, piece.w, piece.h, piece.id);
  }

  function move(piece, col, row) {
    if (!canAlter()) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can rearrange the farm." };
    if (col === piece.col && row === piece.row) return { ok: false, message: 'Already there.' };
    if (piece.kind === 'cabin') {
      const starter = window.HousePieces.cabinForHome(piece.homeId); // Move from the displayed cluster bounds, not just the starter's corner.
      return starter ? window.HousePieces.moveCabin(piece.id, starter.col + col - piece.col, starter.row + row - piece.row) : { ok: false, message: 'Cabin not found.' };
    }
    if (piece.kind === 'house') {
      const starter = deps.getHousePieces().find(room => room.id === 'house_starter');
      return starter ? window.HousePieces.moveHouse(starter.col + col - piece.col, starter.row + row - piece.row) : { ok: false, message: 'House not found.' };
    }
    if (piece.kind === 'barn') {
      if (!canMove(piece, col, row)) return { ok: false, message: 'Cannot move the barn there — every room and incubator needs clear ground.' };
      const result = window.FarmBuildings.moveGroup(piece.roomIds, col - piece.col, row - piece.row, piece.rects.map(rect => rect.id));
      return result;
    }
    if (piece.kind === 'production') return window.FarmProduction.move(piece.id, col, row);
    if (piece.kind === 'coop') return window.MessengerCoop.move(col, row);
    return window.FarmCrates.moveShippingBox(col, row);
  }

  function rotate(piece) {
    if (!canAlter()) return { ok: false, message: 'Building permission required.' };
    if (piece.kind === 'barn') return window.FarmBuildings.rotateGroup(piece.anchorId);
    if (piece.kind === 'production') return window.FarmProduction.rotate(piece.id);
    return { ok: false, message: 'This structure cannot be rotated here.' };
  }

  function previewPlacement(world, mode) {
    if (mode?.type !== 'placeFarmPlan') return null;
    const size = mode.kind === 'cabin' ? { w: window.HousePieces.CABIN_SIZE, h: window.HousePieces.CABIN_SIZE } : mode.kind === 'barn' ? window.FarmBuildings.pieceDefForTier(mode.key) : productionDefs()[mode.key];
    if (!size) return null;
    const col = Math.round(world.x - size.w / 2), row = Math.round(world.z - size.h / 2);
    const valid = mode.kind === 'cabin' ? window.HousePieces.canPlaceCabinAt(col, row) : window.FarmBuildings.canPlaceAt(col, row, size.w, size.h);
    return { col, row, w: size.w, h: size.h, valid: canAlter() && valid };
  }

  function createAdapter(selectedId = null, initialPlacement = null) {
    let cached = null;
    const pieces = () => cached || (cached = [housePiece(), ...cabinPieces(), ...barnPieces(), ...productionPieces(), shippingPiece(), window.MessengerCoop?.piece?.()].filter(Boolean));
    const find = id => pieces().find(piece => piece.id === id) || null;
    return {
      kind: 'farm', title: 'Farm Layout', listTitle: 'Structures', selectedId, initialPlacement, previewPlacement,
      noPermissionHint: "Only the farm's owner (or a granted farmhand) can rearrange the farm.",
      getPieces: pieces,
      refresh: () => { cached = null; },
      getViewPieces: () => {
        const { minCol = 0, cols = deps.COLS, rows = deps.ROWS } = window.FarmExpansion?.bounds || {};
        return [{ col: minCol, row: 0, w: cols - minCol, h: rows }]; // Frame the whole farm.
      },
      label, icon,
      canDrag: piece => canAlter() && (!['cabin','house'].includes(piece?.kind) || window.FarmAccess?.isFarmOwner?.()),
      resolveMove: (piece, col, row) => ({ col, row, w: piece.w, h: piece.h }),
      canMove, move, rotate,
      place(world, mode) {
        if (mode?.type === 'placeFarmPlan') {
          const spot = previewPlacement(world, mode);
          if (!spot?.valid) return { ok: false, message: 'Choose clear ground for the entire footprint.' };
          if (mode.kind === 'cabin') return window.HousePieces.placeCabin(mode.key, spot.col, spot.row);
          return mode.kind === 'barn' ? window.FarmBuildings.placePlan(mode.key, spot.col, spot.row) : window.FarmProduction.placePlan(mode.key, spot.col, spot.row);
        }
        const piece = mode?.type === 'moveStructure' ? find(mode.id) : null; // Tap-to-move fallback for controller and keyboard users.
        if (!piece) return { ok: false, message: 'Structure not found.' };
        const result = move(piece, Math.round(world.x - piece.w / 2), Math.round(world.z - piece.h / 2));
        return { ...result, addition: result.ok ? piece : null }; // Keeps the moved structure selected.
      },
      getHint: mode => mode?.type === 'placeFarmPlan' ? 'Choose a green footprint. Click or use Tile Cursor and A to place the plan.' : mode?.type === 'moveStructure' ? `Tap where the ${label(find(mode.id) || {})} should go.`
        : 'Drag a structure to move it. Tap one to select it; barns and production buildings can also be rotated.',
      debugSnapshot: () => ({ pieces: pieces().map(({ rects, ...piece }) => ({ ...piece, parts: rects?.length || 1 })) }),
      renderSidebar(ui) {
        ui.actions.innerHTML = ''; ui.architecture.innerHTML = ''; ui.deeds.innerHTML = '';
        if (ui.mode?.type === 'placeFarmPlan') {
          const button = document.createElement('button');
          button.type = 'button'; button.className = 'settings-small-btn'; button.textContent = 'Cancel Placement';
          button.onclick = () => ui.arm(null); ui.actions.appendChild(button);
          return;
        }
        const piece = find(ui.selectedId);
        if (!piece) return;
        const button = (text, action, disabled = false) => {
          const node = document.createElement('button');
          node.type = 'button'; node.className = 'settings-small-btn'; node.textContent = text; node.disabled = disabled;
          node.addEventListener('click', action); ui.actions.appendChild(node); return node;
        };
        const report = result => { deps.showToast(result.message, result.ok); ui.refresh(); window.FarmPanel?.render?.(); };
        const moving = ui.mode?.type === 'moveStructure' && ui.mode.id === piece.id;
        button(moving ? 'Cancel Move' : 'Move (tap)', () => ui.arm(moving ? null : { type: 'moveStructure', id: piece.id }), !canAlter() || (['cabin','house'].includes(piece.kind) && !window.FarmAccess?.isFarmOwner?.()));
        if (piece.kind === 'production' || piece.kind === 'barn') button('Rotate 90°', () => report(rotate(piece)), !canAlter());
        if ((piece.kind === 'house' && window.FarmAccess?.ownsHome?.(null)) || (piece.kind === 'cabin' && window.FarmAccess?.householdHomeId?.() === piece.homeId && window.FarmAccess?.ownsHome?.(piece.homeId))) button('Edit Rooms', () => window.FarmPanel.openLayoutEditor());
        if (piece.kind === 'barn' && !piece.foundation) button('Edit Barn', () => window.BarnIncubator?.openBarnEditor?.(piece.anchorId));
        if (piece.kind === 'house' || piece.kind === 'barn') {
          const note = document.createElement('div');
          note.className = 'farm-note';
          note.textContent = piece.kind === 'house' ? 'The house moves as one structure. Rotate individual rooms from Edit Rooms.'
            : 'The barn moves and rotates as one structure, carrying its connected rooms and incubators.';
          ui.architecture.appendChild(note);
        }
      },
    };
  }

  function open(selectedId = null) {
    if (!window.FarmPanel?.openLayoutEditor) return { ok: false, message: 'Layout editor is not ready.' };
    window.FarmPanel.openLayoutEditor(createAdapter(selectedId));
    return { ok: true, message: 'Opened the farm layout editor.' };
  }

  function openPlan(kind, key) {
    if (!canAlter() || !window.FarmPanel?.openLayoutEditor) return { ok: false, message: 'Building permission required.' };
    if (kind === 'cabin' && !window.FarmAccess?.cabinEntitlement?.(key)) return { ok: false, message: 'An accepted farmhand is required.' };
    window.FarmProduction?.cancelPlacement?.(); window.FarmPanel.cancelBarnPlacement?.();
    window.FarmPanel.openLayoutEditor(createAdapter(null, { type: 'placeFarmPlan', kind, key }));
    return { ok: true };
  }

  // One row at the top of the Farm tab's buildings list.
  function renderLauncher(list) {
    if (!deps || !list) return;
    const row = document.createElement('div');
    row.className = 'farm-row';
    row.dataset.farmBuildingKind = 'farmLayout';
    const name = document.createElement('span');
    name.className = 'farm-row-name'; name.textContent = '🗺 Farm Layout';
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'settings-small-btn'; btn.textContent = 'Edit Layout';
    btn.addEventListener('click', () => open());
    row.append(name, btn);
    list.appendChild(row);
  }

  window.FarmLayoutEditor = { init, open, openPlan, createAdapter, renderLauncher };
})();
