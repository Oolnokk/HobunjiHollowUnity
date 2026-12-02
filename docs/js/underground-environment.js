// Shared underground environment authority. One descriptor tells every
// darkness, hazard and creature system what kind of underground place the
// player is in, so they do not each hardcode the Random Test Ruin's map id:
//
//   { kind: 'ruin' | 'mine' | 'den' | null, areaId, tradition, planar,
//     mineFloor, mineTier }
//
// tradition is 'tothal' | 'hronal' | 'kanthic' | null. Ruins report their
// lich's seeded tradition; mine floors 61-90 are planar bands (Tothium ice,
// Hronium lava, Kanthium plasm) and report the matching tradition.
(function (global) {
  'use strict';

  const RUIN_AREA_ID = 'map_i_dev_random_ruin';
  const MINE_FLOOR_PREFIX = 'map_i_town_mine_f_';
  const TRADITIONS = Object.freeze(['tothal', 'hronal', 'kanthic']);
  const MINE_PLANAR_BANDS = Object.freeze([
    Object.freeze({ fromFloor: 61, toFloor: 70, tradition: 'tothal', metalKey: 'tothium' }),
    Object.freeze({ fromFloor: 71, toFloor: 80, tradition: 'hronal', metalKey: 'hronium' }),
    Object.freeze({ fromFloor: 81, toFloor: 90, tradition: 'kanthic', metalKey: 'kanthium' }),
  ]);

  function mineFloorOf(areaId) {
    const id = String(areaId || '').toLowerCase();
    if (!id.startsWith(MINE_FLOOR_PREFIX)) return null;
    const floor = Number(id.slice(MINE_FLOOR_PREFIX.length));
    return Number.isInteger(floor) && floor > 0 ? floor : null;
  }
  function mineBandForFloor(floor) {
    const f = Number(floor);
    return MINE_PLANAR_BANDS.find(band => f >= band.fromFloor && f <= band.toFloor) || null;
  }
  function mineTraditionForFloor(floor) { return mineBandForFloor(floor)?.tradition || null; }
  function ruinTradition() {
    const theme = global.DevRandomRuinLichThemes?.activeTheme?.() || global.DevRandomRuin?.getRuntimeContext?.()?.theme || null;
    return TRADITIONS.includes(theme) ? theme : null;
  }
  function currentAreaId() {
    return global.__hobunjiFurnitureDebug?.getCurrentArea?.() || null;
  }

  function describe(areaId = currentAreaId()) {
    const id = String(areaId || '').toLowerCase();
    if (id === RUIN_AREA_ID) {
      const tradition = ruinTradition();
      return { kind: 'ruin', areaId: id, tradition, planar: !!tradition, mineFloor: null, mineTier: null };
    }
    const mineFloor = mineFloorOf(id);
    if (mineFloor || id === 'map_i_town_mine_safe') {
      const tradition = mineFloor ? mineTraditionForFloor(mineFloor) : null;
      const mineTier = mineFloor ? Math.max(1, Math.min(10, Math.floor((mineFloor - 1) / 10) + 1)) : null;
      return { kind: 'mine', areaId: id, tradition, planar: !!tradition, mineFloor, mineTier };
    }
    if (id.startsWith('map_i_den_')) return { kind: 'den', areaId: id, tradition: null, planar: false, mineFloor: null, mineTier: null };
    return { kind: null, areaId: id || null, tradition: null, planar: false, mineFloor: null, mineTier: null };
  }
  const traditionOf = areaId => describe(areaId).tradition;
  const isPlanarMine = areaId => { const d = describe(areaId); return d.kind === 'mine' && d.planar; };

  global.UndergroundEnvironment = Object.freeze({
    RUIN_AREA_ID, TRADITIONS, MINE_PLANAR_BANDS,
    describe, traditionOf, isPlanarMine, mineFloorOf, mineBandForFloor, mineTraditionForFloor,
  });
})(window);
