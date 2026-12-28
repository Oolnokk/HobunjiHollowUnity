// The one ledger for delegated work. Family members get work points from household meals (js/family-meals.js),
// held in a pool that is bigger with usefulness;
// Taku'a, when hired, spends wages the player has deposited instead. Both are charged per finished job by
// js/npc-farm-plots.js; a worker who cannot pay for another job is off duty and follows their ordinary schedule.
// Also owns Taku'a's mining order, which fills the daytime hours he has no farm job. Married to him, it still works
// and costs his family work points instead of wages.
(() => {
  'use strict';
  if (window.WorkBudget) return;

  const HIRED_ID = 'takua_ao_hakaru';
  const HIRED_NAME = 'Taku’a';
  const HIRED_QUALITY_LEVEL = 3; // Harvest quality for the hired hand; he has no family usefulness rank.
  const GOLD_PER_POINT = 2;
  const BASE_POINTS = 10, POINTS_PER_LEVEL = 20; // Pool size. Level 1 toddler: 30. Level 5: 110.
  const COSTS = { till: 3, dig: 4, seed: 2, harvest: 2, livestockFeed: 1, livestockPet: 1, livestockCollect: 2, processingLoad: 2, processingCollect: 2, mine: 5 };
  const WORK_DAY = [7, 20]; // Nobody is sent to work in the night; inside these hours points (or wages) decide when work ends.
  const MINE_PER_DAY = [2, 4, 8];
  const ORE_PER_LOAD = [1, 3];

  let deps = null;
  let day = 0; // Calendar day minedToday belongs to.
  let energy = {}; // worker id -> work points left from the meals they have eaten
  let purse = 0; // Taku'a's prepaid wages in gold.
  let mining = null; // { floor, perDay } or null
  let minedToday = 0;
  let log = {}; // day -> worker id -> what they did -> { count, points }; the Household tab's last-week list.
  const LOG_DAYS = 7;
  const JOB_NAME = { till: 'Tilled soil', dig: 'Dug a trench', seed: 'Sowed seeds', harvest: 'Harvested a crop', livestockFeed: 'Fed livestock', livestockPet: 'Petted livestock', livestockCollect: 'Collected livestock goods', processingLoad: 'Loaded a processor', processingCollect: 'Collected processed goods', mine: 'Mined ore' };
  const debug = { lastCharge: null, lastMine: null, miningBlocked: '' };

  const num = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;

  function init(injected) { deps = injected || {}; }
  function rollDay() {
    const today = num(deps?.calendar?.day, day);
    if (today === day) return;
    day = today; minedToday = 0;
  }
  const isOtherHousehold = id => !!window.FarmAccess?.otherHouseholdNpc?.(id); // An inactive family cannot spend the active member's budget.
  const isHired = id => id === HIRED_ID && !isOtherHousehold(id) && window.RomanceSystem?.getSpouse?.()?.npcId !== HIRED_ID; // Married to him, he is family and works for points.
  const costOf = job => COSTS[job] ?? 2;
  function capacity(id) { return BASE_POINTS + POINTS_PER_LEVEL * Math.max(1, Math.floor(num(window.RomanceFamily?.usefulnessInfo?.(id)?.level, 1))); }
  const remaining = id => isOtherHousehold(id) ? 0 : isHired(id) ? Math.floor(purse / GOLD_PER_POINT) : Math.max(0, Math.min(capacity(id), num(energy[id])));
  // A meal gives its potluck score in points; they carry over, but never past a full pool.
  function feed(id, points) {
    const before = remaining(id);
    if (!id || isOtherHousehold(id) || isHired(id)) return 0;
    energy[id] = Math.min(capacity(id), before + Math.max(0, Math.round(num(points))));
    changed();
    return energy[id] - before;
  }
  const canAfford = (id, job) => remaining(id) >= costOf(job);
  const trimLog = () => { for (const key of Object.keys(log)) if (Number(key) <= day - LOG_DAYS) delete log[key]; };
  // Family only: the hired hand is paid wages, not household work points.
  function record(id, what, points = 0, count = 1) {
    if (!id || !what || isOtherHousehold(id) || isHired(id)) return;
    rollDay(); trimLog();
    const entry = (((log[day] ||= {})[id] ||= {})[what] ||= { count: 0, points: 0 });
    entry.count += count; entry.points += points;
  }
  // Newest day first: [{ day, members: { id: [{ what, count, points }] } }].
  function activity() {
    rollDay(); trimLog();
    return Object.keys(log).map(Number).sort((a, b) => b - a).map(key => ({ day: key, members: Object.fromEntries(Object.entries(log[key])
      .map(([id, things]) => [id, Object.entries(things).map(([what, entry]) => ({ what, ...entry }))])) }));
  }
  const itemName = key => deps?.itemLabel?.(key) || key;
  function charge(id, job, detail = null) {
    if (!id || isOtherHousehold(id)) return false;
    rollDay();
    const cost = costOf(job);
    if (isHired(id)) purse = Math.max(0, purse - cost * GOLD_PER_POINT);
    else energy[id] = Math.max(0, remaining(id) - cost);
    record(id, detail?.label || JOB_NAME[job] || job, cost, detail?.count || 1);
    debug.lastCharge = { id, job, cost };
    changed();
    return true;
  }
  function inWorkDay(hour = num(window.CalendarSystem?.getHour?.(), 12)) { return hour >= WORK_DAY[0] && hour < WORK_DAY[1]; }
  function changed() { deps?.onChange?.(); }

  // Gold and wages are both member data, so one member save commits the whole transfer.
  function deposit(amount) {
    const gold = Math.floor(num(amount));
    const bag = deps?.inventory;
    if (isOtherHousehold(HIRED_ID)) return { ok: false, message: 'This worker belongs to another household.' };
    if (!bag || gold < 1) return { ok: false, message: 'Nothing to deposit.' };
    if (num(bag.gold) < gold) return { ok: false, message: `Not enough gold. Need ${gold}g.` };
    bag.gold = num(bag.gold) - gold; purse += gold;
    deps.refreshInventory?.(); deps.saveNow?.();
    return { ok: true, message: `Paid ${gold}g toward ${HIRED_NAME}'s wages.` };
  }
  function withdraw(amount = purse) {
    const gold = Math.min(purse, Math.floor(num(amount)));
    if (!deps?.inventory || gold < 1) return { ok: false, message: 'No wages to take back.' };
    purse -= gold; deps.inventory.gold = num(deps.inventory.gold) + gold;
    deps.refreshInventory?.(); deps.saveNow?.();
    return { ok: true, message: `Took back ${gold}g in unspent wages.` };
  }

  // Ore only comes from floors the player has built a ladder to.
  const mineFloors = () => window.TownMine?.hireableFloors?.() || [];
  function setMining(floor, perDay = mining?.perDay || MINE_PER_DAY[1]) {
    if (!floor) mining = null;
    else {
      if (isOtherHousehold(HIRED_ID) || !mineFloors().includes(Number(floor))) return false;
      mining = { floor: Number(floor), perDay: MINE_PER_DAY.includes(Number(perDay)) ? Number(perDay) : MINE_PER_DAY[1] };
    }
    deps?.saveNow?.();
    return true;
  }
  const away = () => !!(window.NpcFollowing?.isCompanion?.(HIRED_ID) || window.RomanceSystem?.isOnDateWith?.(HIRED_ID)); // He cannot mine while he is at your side.
  function miningActive() {
    rollDay();
    return !!mining && !away() && inWorkDay() && minedToday < mining.perDay && canAfford(HIRED_ID, 'mine') && mineFloors().includes(mining.floor);
  }
  // Called once for every in-game hour crossed (including Sleep/Wait), so ore keeps coming while the player is away.
  function onClockHour(info) {
    rollDay();
    const hour = num(info?.hour, -1);
    if (!mining || !inWorkDay(hour) || minedToday >= mining.perDay) return null;
    if (away()) { debug.miningBlocked = 'away with you'; return null; }
    const farming = info.source && info.source !== 'natural' ? window.NpcFarmPlots?.workedSkippedHour?.(HIRED_ID) : window.NpcFarmPlots?.isWorking?.(HIRED_ID); // A skipped hour is judged by what he actually did in it.
    if (farming) { debug.miningBlocked = 'farm work first'; return null; }
    if (!canAfford(HIRED_ID, 'mine')) { debug.miningBlocked = isHired(HIRED_ID) ? 'out of wages' : 'out of work points'; return null; }
    if (!mineFloors().includes(mining.floor)) { debug.miningBlocked = 'no ladder to that floor'; return null; }
    const oreKey = window.TownMine?.rollHiredOre?.(mining.floor);
    if (!oreKey) return null;
    const itemKey = deps.oreItemKey?.(oreKey) || 'ore_' + oreKey;
    const random = () => window.GameRandom?.random?.() ?? Math.random();
    const cap = window.InventoryStacks?.MAX_TOTAL || 999;
    const room = cap - num(deps.inventory?.[itemKey]);
    const count = Math.min(room, ORE_PER_LOAD[0] + Math.floor(random() * (ORE_PER_LOAD[1] - ORE_PER_LOAD[0] + 1)));
    if (count < 1) { debug.miningBlocked = 'bag full'; return null; } // Never charge for ore that would be thrown away.
    deps.inventory[itemKey] = num(deps.inventory[itemKey]) + count;
    minedToday += 1;
    charge(HIRED_ID, 'mine', { label: `Mined ${itemName(itemKey)}`, count });
    window.TownMine?.recordHeldOres?.([oreKey]); // First sight of an ore unlocks its recipes.
    debug.miningBlocked = ''; debug.lastMine = { itemKey, count, floor: mining.floor };
    deps.refreshInventory?.();
    deps.showToast?.(`⛏ ${HIRED_NAME} sent up ${count}× ${deps.itemLabel?.(itemKey) || oreKey} from Floor ${mining.floor}.`, true);
    deps.saveNow?.();
    return debug.lastMine;
  }

  function serialize() { rollDay(); return { day, energy: { ...energy }, purse, mining: mining ? { ...mining } : null, minedToday, log: JSON.parse(JSON.stringify(log)) }; }
  function restore(saved) {
    day = num(saved?.day);
    energy = saved?.energy && typeof saved.energy === 'object' ? { ...saved.energy } : {};
    purse = Math.max(0, Math.floor(num(saved?.purse)));
    mining = saved?.mining?.floor ? { floor: Number(saved.mining.floor), perDay: Number(saved.mining.perDay) || MINE_PER_DAY[1] } : null;
    minedToday = Math.max(0, num(saved?.minedToday));
    log = saved?.log && typeof saved.log === 'object' ? JSON.parse(JSON.stringify(saved.log)) : {};
  }

  window.WorkBudget = {
    HIRED_ID, HIRED_NAME, HIRED_QUALITY_LEVEL, GOLD_PER_POINT, COSTS, MINE_PER_DAY, WORK_DAY,
    init, isHired, costOf, capacity, remaining, feed, canAfford, charge, inWorkDay,
    deposit, withdraw, purse: () => purse, record, activity, itemName,
    mining: () => mining && { ...mining }, mineFloors, setMining, miningActive, onClockHour,
    serialize, restore, snapshot: () => ({ ...serialize(), debug: { ...debug } }),
  };
})();
