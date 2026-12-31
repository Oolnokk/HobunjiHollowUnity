// Household meals. During a meal's hour (breakfast, lunch, dinner) anyone in the household who sits down at a table
// is served: players, the spouse and the children. Sitting down marks the diner's place on the table; the spouse walks
// to the meal pot, then to that place, and only then does the bowl appear. The spot is chosen once per meal. Family eat
// once their bowl is there; a player eats only by using "Eat" on their own bowl. The spouse serves one dish for everyone: the food queued in the
// meal pot for that meal, else the favorite the player asked for, else something made from pantry stock that no saved
// favorite calls for. While the player is at home the spouse asks whether to make a favorite for the next meal. A
// player with a food buff running chooses between the dish's buffs and resetting their own; a player who missed the
// meal can eat leftovers from the pot. Players get the dish's
// food buffs; family members get work points equal to its Gorkunash potluck score (js/work-budget.js). Family members
// make for the dinner table (else the largest table, else any with a free chair); one who never reaches a chair is
// fed when the hour ends, so a blocked path or an unloaded farmhouse cannot stop all farmwork.
// The pot itself hangs over a hearth (js/hearth-meal-pot.js); it only stands on the floor in a house with no hearth.
// The pantry, pot queue and menu settings live in the world's Farm Storage record under their own keys, so they
// belong to the farm and never mix with ordinary storage stock. The one exception to "pantry only": a favorite the
// player agreed to may draw what the pantry lacks from Farm Storage. Also owns the meal pot panel and the bowl meshes.
(() => {
  'use strict';
  if (window.FamilyMeals) return;

  const MEALS = [{ id: 'breakfast', hour: 7, label: 'Breakfast' }, { id: 'lunch', hour: 12, label: 'Lunch' }, { id: 'dinner', hour: 18, label: 'Dinner' }];
  const PANTRY_KEY = '__pantry', POT_KEY = '__mealPot', STATE_KEY = '__meals';
  const POT_FURNITURE = 'mealPot';
  const TABLE_KEYS = new Set(['tableLong', 'tableRound', 'tableSmall', 'servingTable', 'candleTable']);

  let deps = null;
  let panel = null;
  const bowls = new Map(); // eater id -> bowl mesh, for the meal in progress.
  const seats = new Map(); // family id -> chair claimed for the meal in progress.
  const orders = new Map(); // eater id -> bowl the spouse still has to bring: table spot, leg ('pot'|'table').
  let jobId = ''; // The order the spouse is working on.
  let late = null; // Closed admission window; until is null until the last eligible player receives a bowl.
  let tableStamp = ''; // Identifies the live service session, independent of the saved dish.
  const playerDiners = new Set(); // Player IDs admitted during the nominal hour, including players who stand up.
  const MEAL_GRACE_HOURS = 0.5; // In-game time after the later of nominal close and final player delivery.
  let served = { stamp: '', fed: new Set(), dish: false }; // Mirror of the saved state, so idle ticks read no storage.
  let stockCache = { at: 0, value: false };
  let inactiveTablePlan = null; // One forecast per represented meal; no storage reads per NPC schedule decision.
  let observedResident = null; // Only the currently observed resident household owns physical service.
  let residentPotChoice = null; // Cached private hearth choice even outside meal hours.
  let bowlData = null; // Authored bowl, loaded once.
  const debug = { lastServe: null, blocked: '', seated: [], lastAsk: null };
  let askCheckAt = 0, leftoversCache = { at: 0, value: null };

  const esc = value => String(value ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const cooking = () => window.CookingSystem;
  const spouseId = () => deps?.hasHousehold?.() === false ? '' : window.RomanceSystem?.getSpouse?.()?.npcId || '';
  const copy = value => JSON.parse(JSON.stringify(value || {}));
  const mayUseSharedStock = () => window.FarmAccess?.hasFarmPermission?.('storage') !== false; // The loaded household's own grant, including preview defaults.

  // Keep the original owner's fields intact; cabins have private meal
  // metadata alongside the same shared Farm Storage item stacks.
  const homeId = () => deps?.homeId?.() ?? null; // Fixed for the loaded local member.
  const mealKey = (key, home = homeId()) => home ? key + ':' + home : key;
  const pantryFromStore = (store, home = homeId()) => store?.[mealKey(PANTRY_KEY, home)] || {};
  function readFromStore(store, home) {
    return { store, home, pantry: copy(pantryFromStore(store, home)), pot: copy(store[mealKey(POT_KEY, home)]), state: { cook: true, tableId: '', stamp: '', dish: null, fed: [], ...copy(store[mealKey(STATE_KEY, home)]) } };
  }
  function read() { return readFromStore(deps.loadStore() || {}, homeId()); }
  const withMeals = (store, { home, pantry, pot, state }) => ({ ...store, [mealKey(PANTRY_KEY, home)]: pantry, [mealKey(POT_KEY, home)]: pot, [mealKey(STATE_KEY, home)]: state });
  const write = data => deps.saveStore(withMeals(data.store, data)) !== false;

  // ── Who eats ───────────────────────────────────────────────────────────
  function family() {
    const spouse = spouseId();
    if (!spouse) return [];
    const children = (window.RomanceFamily?.snapshot?.()?.children || []).filter(child => child?.id && (child.phase === 'toddler' || child.phase === 'child'));
    return [spouse, ...children.map(child => child.id)];
  }

  // ── Serving ────────────────────────────────────────────────────────────
  const score = (definition, stars) => Math.max(1, Math.round(window.FestivalPotluckContest?.scoreCooked?.(definition, stars, deps.itemDefs()) ?? stars));
  const exactHour = () => Number(window.CalendarSystem?.getHour?.()); // Fractional in-game clock for the serving deadline.
  const hourNow = () => Math.floor(exactHour());
  const currentMeal = () => MEALS.find(meal => meal.hour === hourNow()) || null;
  const stampFor = (meal, day = deps.calendar.day) => `${day}:${meal.id}`;
  // A save can survive an hour edge while the clock's next flush has not yet happened.
  // Never replace a newer dish with an older meal when that hour is replayed.
  function mealStampOrder(stamp) {
    const [day, meal] = String(stamp || '').split(':');
    const index = MEALS.findIndex(entry => entry.id === meal);
    return day && Number.isSafeInteger(Number(day)) && index >= 0 ? Number(day) * MEALS.length + index : -Infinity;
  }
  const openMeal = () => currentMeal()
    || (late && late.stamp === stampFor(late.meal) && exactHour() >= late.meal.hour + 1
      && (late.until === null || exactHour() < late.until) ? late.meal : null);

  // The favorite the player asked the spouse to make for this meal, if any.
  const requestedFavorite = (data, meal, saved = null, day = deps.calendar.day) => (data.state.request?.stamp === stampFor(meal, day)
    && (saved ? (Array.isArray(saved.favoriteRecipes) ? saved.favoriteRecipes : []) : cooking().favoriteRecipes).find(entry => entry?.id === data.state.request.id)) || null;

  // The queued pot food for this meal, else the next favorite the pantry can still make. Mutates `data` only on success.
  function takeDish(data, meal, { saved = null, day = deps.calendar.day, storageAllowed = mayUseSharedStock() } = {}) {
    const slot = data.pot[meal.id];
    const queued = slot && stocked(slot)[0];
    if (queued) {
      const definition = slot.__foodStock?.[queued]?.definition?.value || deps.itemDefs()[queued];
      const stars = definition && cooking().takeStorageQuality(slot, queued, 1)?.[0]?.stars;
      if (definition && stars) {
        delete data.pot[meal.id];
        return { source: 'pot', label: definition.label, stars, score: score(definition, stars), effects: cooking().ingredientEffectTotals(definition, stars) };
      }
    }
    if (!data.state.cook) return null;
    const cooked = (dish, source) => ({ source, label: dish.label, stars: dish.stars, score: score(dish.definition, dish.stars), effects: dish.effects });
    const favorite = requestedFavorite(data, meal, saved, day);
    if (favorite) {
      const dish = cooking().cookFromStock(favorite, data.pantry, storageAllowed ? data.store : null, saved); // Farm Storage supplies what the pantry lacks; saved with the dish.
      if (dish) { delete data.state.request; return cooked(dish, 'request'); }
    }
    const spare = cooking().cookSpare(data.pantry, saved); // The pantry meal worth the most work points.
    if (!spare) return null;
    return cooked(spare.dish, 'pantry');
  }

  const playerFedId = () => 'player:' + (deps.playerId?.() || ''); // Each co-op player is served once.

  // The meal's single dish, taken or cooked on first use. Returns the unsaved world record, or null with nothing to serve.
  function openDish(meal) {
    const data = read(), stamp = stampFor(meal);
    if (mealStampOrder(data.state.stamp) > mealStampOrder(stamp)) return null; // An older replay can never consume another dish.
    if (data.state.stamp !== stamp) Object.assign(data.state, { stamp, dish: null, fed: [] });
    served = { stamp, fed: new Set(data.state.fed), dish: !!data.state.dish };
    data.state.dish ||= takeDish(data, meal);
    if (!data.state.dish) { debug.blocked = 'nothing to serve'; return null; } // Retried while the hour lasts, so restocking still helps.
    return data;
  }

  // Serves one eater ('player' is the local player, asked only when they choose to eat).
  function serve(meal, eaterId) {
    if (!deps || !spouseId()) return null;
    const stamp = stampFor(meal), isPlayer = eaterId === 'player';
    const fedId = isPlayer ? playerFedId() : eaterId;
    if (isPlayer && window.MealPrompt?.isOpen?.()) return null; // Already deciding.
    if (served.stamp === stamp && served.fed.has(fedId)) return null;
    const data = openDish(meal);
    if (!data || served.fed.has(fedId)) return null;
    const dish = data.state.dish;
    if (isPlayer) {
      if (!write(data)) return null; // The dish exists from now on, whatever the player decides.
      served.dish = true;
      offerToPlayer(meal, stamp, dish, { title: meal.label });
      return served.fed.has(fedId) ? debug.lastServe : null;
    }
    data.state.fed.push(fedId);
    if (!write(data)) return null;
    served = { stamp, fed: new Set(data.state.fed), dish: true };
    window.WorkBudget?.feed?.(eaterId, dish.score);
    deps.showToast?.(`🥣 ${window.RomanceSystem?.helpers?.npcName?.(eaterId) || eaterId} ate ${dish.label} (+${dish.score} work points).`, true);
    finishServing(meal, eaterId, dish);
    return debug.lastServe;
  }

  function finishServing(meal, eaterId, dish) {
    stockCache.at = 0; leftoversCache.at = 0;
    debug.blocked = ''; debug.lastServe = { meal: meal.id, eater: eaterId, source: dish.source, label: dish.label, score: dish.score };
    deps.saveNow?.(); // Work points and food effects are member data.
    render();
  }

  // ── The player's bowl ──────────────────────────────────────────────────
  const effectLines = (effects, hours) => Object.entries(effects).map(([key, stacks]) =>
    `${cooking().formatEffectStrength?.(key, stacks) || `${key} +${stacks}`} — ${hours} h`);

  // `mode`: 'new' takes the dish's buffs in place of the running ones, 'keep' restarts the running ones instead.
  // With nothing running (or a dish with no buffs) there is nothing to choose.
  function eatDish(meal, stamp, dish, mode) {
    const data = read();
    if (data.state.stamp !== stamp || data.state.fed.includes(playerFedId())) return false; // A newer meal took its place.
    const effects = dish.effects || {};
    if (mode === 'keep') cooking().refreshFoodEffects();
    else if (Object.keys(effects).length && !(mode === 'new' ? cooking().replaceFoodEffects(effects) : cooking().applyFoodEffects(effects))) return false;
    data.state.fed.push(playerFedId());
    if (!write(data)) return false;
    served = { stamp, fed: new Set(data.state.fed), dish: true };
    deps.showToast?.(mode === 'keep' ? `🍲 ${meal.label}: you ate ${dish.label}. Your food buff is back to 24 hours.`
      : `🍲 ${meal.label}: you ate ${dish.label}. Food effects last 24 in-game hours.`, true);
    finishServing(meal, 'player', dish);
    deps.refreshInventory?.();
    return true;
  }

  function offerToPlayer(meal, stamp, dish, { title }) {
    const current = cooking().currentFoodEffects?.() || [];
    if (!current.length || !Object.keys(dish.effects || {}).length || !window.MealPrompt) return eatDish(meal, stamp, dish);
    const kept = current.map(effect => `${effectLines({ [effect.key]: effect.stacks }, 24)[0]} (now ${Math.max(1, Math.ceil(effect.remainingHours))} h)`);
    return window.MealPrompt.open({
      title: `🥣 ${title}: ${dish.label}`,
      text: 'You already have a food buff. Which do you want?',
      choices: [
        { label: 'Take the new buff', lines: effectLines(dish.effects, 24), run: () => { eatDish(meal, stamp, dish, 'new'); } },
        { label: 'Reset my current buff', lines: kept, run: () => { eatDish(meal, stamp, dish, 'keep'); } },
      ],
      cancelLabel: 'Leave it for now',
    });
  }

  // ── The bowl while seated ──────────────────────────────────────────────
  // The ordinary gameplay camera now reaches the tabletop, so both pointer and reticle
  // must aim at the bowl in 3D. Keep the original pointer's forgiving hit radius.
  function aimsAt({ ray }, at) {
    const o = ray.origin, d = ray.direction, to = { x: at.x - o.x, y: at.y + 0.1 - o.y, z: at.z - o.z };
    const lengthSquared = d.x * d.x + d.y * d.y + d.z * d.z;
    if (!(lengthSquared > 0)) return false;
    const along = (to.x * d.x + to.y * d.y + to.z * d.z) / lengthSquared;
    return along > 0 && Math.hypot(to.x - d.x * along, to.y - d.y * along, to.z - d.z * along) <= 0.3;
  }
  function hasUneatenBowl() {
    const meal = deps && openMeal(), bowl = bowls.get('player');
    return !!(meal && tableStamp === stampFor(meal) && bowl
      && (!deps.getCurrentArea || deps.getCurrentArea() === bowl.userData?.familyMealArea)
      && deps.canUseBowl?.() !== false && !window.MealPrompt?.isOpen?.()
      && !(served.stamp === tableStamp && served.fed.has(playerFedId())));
  }
  // "Eat" on the player's own uneaten bowl: the only way a player eats at the table.
  function bowlButton() {
    if (!hasUneatenBowl()) return null;
    const bowl = bowls.get('player');
    const aim = deps.seatedAim?.();
    if (!aim?.ray || !aimsAt(aim, bowl.position)) return null;
    return { icon: '🥣', label: 'Eat', action: 'obj_meal_choice', style: 'primary', allowed: true, worldInput: 'interactA', worldInteraction: true, promptRoot: bowl };
  }
  function chooseFromBowl() {
    const meal = deps && openMeal();
    if (!meal || !hasUneatenBowl() || (deps.seatedAim && !bowlButton())) return false; // Recheck the live ray on press, not just on prompt rendering.
    serve(meal, 'player');
    return true;
  }

  // ── Leftovers ──────────────────────────────────────────────────────────
  // The last meal's dish, for a player who did not eat it at the table. Gone after a day or once a new meal is served.
  function leftovers() {
    if (!deps || !spouseId()) return null;
    const { stamp, dish, fed } = read().state;
    const [day, mealId] = String(stamp).split(':');
    const meal = MEALS.find(entry => entry.id === mealId);
    if (!dish || !meal || fed.includes(playerFedId())) return null;
    const age = (deps.calendar.day - Number(day)) * 24 + hourNow() - meal.hour;
    return age >= 1 && age < 24 ? { meal, stamp, dish } : null; // During its own hour, sit down instead.
  }
  function cachedLeftovers() { // The action bar asks often.
    const now = Date.now();
    if (now - leftoversCache.at >= 1000) leftoversCache = { at: now, value: leftovers() };
    return leftoversCache.value;
  }
  function eatLeftovers() {
    const left = leftovers();
    if (!left) return { ok: false, message: 'There are no leftovers.' };
    offerToPlayer(left.meal, left.stamp, left.dish, { title: 'Leftover ' + left.meal.label.toLowerCase() });
    return { ok: true, message: '' };
  }
  const leftoversButton = () => ({ icon: '🥣', label: 'Eat leftovers', action: 'obj_leftovers', style: 'secondary', allowed: true });

  // ── Asking for a favorite ──────────────────────────────────────────────
  // The next meal still to come; breakfast is tomorrow's once dinner is past.
  function upcomingMeal() {
    const hour = hourNow(), meal = MEALS.find(entry => entry.hour > hour);
    return meal ? { meal, stamp: stampFor(meal) } : { meal: MEALS[0], stamp: `${deps.calendar.day + 1}:${MEALS[0].id}` };
  }

  // Once per meal, while the player is at home and the spouse is awake, between meal hours.
  function maybeAsk() {
    if (!deps?.onFarm?.() || !spouseId() || !window.MealPrompt || window.MealPrompt.isOpen() || deps.busy?.() || window.CalendarSystem?.isTimePassageActive?.()) return false; // Never over Sleep/Wait.
    const hour = hourNow();
    if (!(hour >= 7 && hour < 22) || currentMeal()) return false;
    const { meal, stamp } = upcomingMeal();
    const data = read();
    if (!data.state.cook || data.state.askedStamp === stamp || stocked(data.pot[meal.id]).length) return false;
    const options = cooking().favoriteRecipes.filter(favorite => cooking().canCookFromStock(favorite, data.pantry, mayUseSharedStock() ? data.store : null));
    if (!options.length) return false; // Asked later if the pantry is restocked in time.
    configure({ askedStamp: stamp });
    const spouse = spouseId(), mealName = meal.label.toLowerCase();
    const speaker = { name: window.RomanceSystem?.helpers?.npcName?.(spouse) || 'Your spouse', profile: deps.npcProfile?.(spouse), seatId: spouse };
    debug.lastAsk = { stamp, options: options.length };
    return window.MealPrompt.open({
      speaker,
      text: `Should I make you one of your favorites for ${mealName}?`,
      choices: [{ label: 'Yes, please', run: () => window.MealPrompt.open({
        speaker,
        text: `Which one should I make for ${mealName}?`,
        select: { label: 'Favorite', options: options.map(favorite => ({ value: favorite.id, label: cooking().favoriteLabel(favorite) })) },
        choices: [{ label: 'Make that one', run: id => {
          configure({ request: { stamp, id } });
          deps.showToast?.(`🍲 ${speaker.name} will make it for ${mealName}.`, true);
        } }],
        cancelLabel: 'Never mind',
      }) }],
      cancelLabel: 'No, thank you',
    });
  }

  // Is there anything the household could serve right now? Cached: the schedulers ask often.
  function canServe(meal) {
    const now = Date.now(), stamp = stampFor(meal);
    if (now - stockCache.at < 2000 && stockCache.meal === stamp) return stockCache.value;
    const data = read();
    const value = canServeData(data, meal);
    stockCache = { at: now, meal: stamp, value };
    return value;
  }

  function canServeData(data, meal, { saved = null, day = deps.calendar.day, storageAllowed = mayUseSharedStock() } = {}) {
    const stamp = stampFor(meal, day);
    if (mealStampOrder(data.state.stamp) > mealStampOrder(stamp)) return false;
    const favorite = requestedFavorite(data, meal, saved, day);
    return (data.state.stamp === stamp && !!data.state.dish) || !!stocked(data.pot[meal.id]).length
      || (data.state.cook && (cooking()?.canCookSpare?.(data.pantry, saved)
        || !!favorite && cooking()?.canCookFromStock?.(favorite, data.pantry, storageAllowed ? data.store : null, saved)));
  }

  // ── Tables ─────────────────────────────────────────────────────────────
  const tables = (furniture = deps.furniture()) => furniture.filter(item => TABLE_KEYS.has(item.key));
  const tableArea = item => { const size = deps.furnitureSize(item.key, item.rotYDeg || 0, item); return size.fw * size.fd; };
  const chairsAt = (table, furniture = deps.furniture()) => furniture.filter(item => item.tableId === table.id && item.area === table.area && deps.seatFurniture(item.key));

  // A free chair at the assigned dinner table, else at the largest table, else at any table with room.
  function freeSeat(id, assignedId, taken = null, furniture = deps.furniture()) {
    const ordered = tables(furniture).sort((a, b) => (b.id === assignedId) - (a.id === assignedId) || tableArea(b) - tableArea(a));
    for (const table of ordered) for (const chair of chairsAt(table, furniture)) {
      const count = window.AuthoredFurniture?.seatCount?.(window.AuthoredFurniture.peek(chair.key)) || 1;
      for (let seatIndex = 0; seatIndex < count; seatIndex++) {
        const target = { area: chair.area, furnitureId: chair.id, furnitureKey: chair.key, c: chair.col, r: chair.row, seatIndex, rotY: chair.rotYDeg || 0, pose: 'sit' };
        if (!taken?.has(`${chair.id}:${seatIndex}`) && !window.FurnitureTableSystem?.isSeatTaken?.(chair.area, target, id)) return target;
      }
    }
    return null;
  }

  // Schedule override for the spouse and children during a meal hour. Fetching bowls comes before the spouse's own seat.
  function targetFor(rec) {
    const meal = deps && openMeal();
    if (!meal || !family().includes(rec?.id)) return null;
    const available = canServe(meal); // Do not send the spouse to an empty pot before food becomes available.
    const seat = available ? seatFor(rec, meal) : null; // Family remain at the table throughout the extended meal.
    const service = rec.id === spouseId() && available ? babyStop() || serviceTarget(nextOrder()) : null;
    if (seat) window.FurnitureTableSystem?.setSeatTarget?.(rec.id, seat); // Their chair stays theirs while they serve.
    if (service) return service;
    return seat && { ...seat, stationId: 'family_meal_' + rec.id, activity: 'eating with the family' };
  }

  function seatFor(rec, meal) {
    const stamp = stampFor(meal);
    let seat = seats.get(rec.id);
    if (seat?.stamp !== stamp || window.FurnitureTableSystem?.isSeatTaken?.(seat.target.area, seat.target, rec.id)) {
      const target = freeSeat(rec.id, read().state.tableId);
      if (!target) return null;
      seats.set(rec.id, seat = { stamp, target });
    }
    return seat.target;
  }

  // Forecast all resident meals, but animate only the household actually being visited.
  function clearResidentService() {
    const plan = observedResident;
    if (!plan) return;
    for (const bowl of plan.bowls.values()) bowl.parent?.remove(bowl);
    window.NpcDrinkInteraction?.clearAmbientCarry?.(plan.carryOwner);
    plan.bowls.clear(); plan.orders.clear(); plan.places.clear(); plan.bites.clear(); plan.jobId = '';
    observedResident = null;
    window.NpcScheduling?.invalidateTargetDecisions?.();
  }
  function clearInactiveTablePlan() {
    clearResidentService();
    if (!inactiveTablePlan) return;
    for (const entry of inactiveTablePlan.homes.values()) for (const id of entry.seats.keys()) window.FurnitureTableSystem?.setSeatTarget?.(id, null);
    inactiveTablePlan = null;
  }
  function mealReceipt(data, stamp) {
    return data.state.stamp === stamp && Number(data.state.dish?.score) > 0 && Number.isFinite(Number(data.state.dish.score))
      && Array.isArray(data.state.fed) ? { stamp, fed: [...data.state.fed] } : null;
  }
  function inactiveMealPlan(meal) {
    const roster = window.FarmAccess?.otherHouseholds?.() || [], stamp = stampFor(meal);
    if (inactiveTablePlan?.stamp === stamp && inactiveTablePlan.roster === roster) return inactiveTablePlan;
    if (inactiveTablePlan?.stamp !== stamp) clearInactiveTablePlan();
    const previous = inactiveTablePlan?.homes || new Map(); // Preserve in-flight service across unrelated work/roster invalidations.
    const homes = new Map(), store = roster.length ? (deps.loadStore() || {}) : {};
    for (const household of roster) {
      const { characterId, homeId, romance, cookingState, storageAllowed } = household;
      if (!romance.spouse?.npcId || (homeId && !window.HousePieces?.cabinForHome?.(homeId))) continue;
      const eaters = window.RomanceFamily?.savedMealEaters?.(romance, deps.calendar.day) || [];
      if (!eaters.length) continue;
      const data = readFromStore(store, homeId);
      if (!canServeData(data, meal, { saved: cookingState || {}, storageAllowed: storageAllowed === true })) continue;
      const diners = new Set(eaters.map(eater => eater.id)), spouseId = romance.spouse.npcId;
      const old = previous.get(characterId);
      if (old && old.homeId === homeId && old.spouseId === spouseId && old.tableId === data.state.tableId
        && old.hearthId === data.state.hearthId && old.diners.size === diners.size && [...diners].every(id => old.diners.has(id))) {
        old.receipt = mealReceipt(data, stamp);
        homes.set(characterId, old);
      } else homes.set(characterId, { characterId, homeId, spouseId, tableId: data.state.tableId, hearthId: data.state.hearthId,
        diners, seats: new Map(), receipt: mealReceipt(data, stamp), orders: new Map(), bowls: new Map(), places: new Map(), bites: new Map(),
        jobId: '', carryOwner: 'resident-meal:' + characterId, wait: 0, retryAt: 0 });
    }
    for (const [id, old] of previous) if (homes.get(id) !== old) {
      if (observedResident === old) clearResidentService();
      for (const diner of old.seats.keys()) window.FurnitureTableSystem?.setSeatTarget?.(diner, null);
    }
    return inactiveTablePlan = { stamp, roster, homes };
  }
  function inactiveSeatFor(rec, plan, furniture) {
    let seat = plan.seats.get(rec.id);
    const chair = seat && furniture.find(item => item.id === seat.furnitureId); // A structural edit may move a previously promised chair.
    if (seat && (!chair?.tableId || chair.area !== seat.area || chair.col !== seat.c || chair.row !== seat.r || (chair.rotYDeg || 0) !== seat.rotY
      || !furniture.some(item => item.id === chair.tableId && TABLE_KEYS.has(item.key) && item.area === chair.area)
      || window.FurnitureTableSystem?.isSeatTaken?.(seat.area, seat, rec.id))) {
      forgetResidentOrder(plan, rec.id);
      plan.seats.delete(rec.id); seat = null;
      window.FurnitureTableSystem?.setSeatTarget?.(rec.id, null);
    }
    if (!seat) {
      const taken = new Set([...plan.seats.values()].map(target => target.furnitureId + ':' + target.seatIndex));
      seat = freeSeat(rec.id, plan.tableId, taken, furniture);
      if (!seat) return null;
      plan.seats.set(rec.id, seat);
    }
    window.FurnitureTableSystem?.setSeatTarget?.(rec.id, seat);
    return seat;
  }
  function inactiveTargetFor(rec, household) {
    const meal = deps && currentMeal();
    if (!meal || !household?.romance?.spouse?.npcId || !rec?.id) return null;
    const child = household.romance.family?.children?.find(entry => entry?.id === rec.id);
    if (child && (child.carryBy || child.followPlayer || window.NpcFollowing?.isCompanion?.(rec.id))) return null;
    const plan = inactiveMealPlan(meal).homes.get(household.characterId);
    if (!plan?.diners.has(rec.id)) return null; // Basket infants are not work-point eaters.
    const seat = inactiveSeatFor(rec, plan, deps.furniture(plan.homeId));
    if (plan === observedResident && rec.id === plan.spouseId) {
      const target = residentServiceTarget(plan);
      if (target) return target;
    }
    return seat && { ...seat, stationId: 'family_meal_' + rec.id,
      activity: plan === observedResident && !plan.bowls.has(rec.id) ? 'waiting for the meal' : 'eating with the family' };
  }

  function forgetResidentOrder(plan, id) {
    plan.bowls.get(id)?.parent?.remove(plan.bowls.get(id));
    plan.bowls.delete(id); plan.orders.delete(id); plan.places.delete(id); plan.bites.delete(id);
    if (plan.jobId === id) {
      plan.jobId = '';
      window.NpcDrinkInteraction?.clearAmbientCarry?.(plan.carryOwner);
    }
  }

  // Same real furniture and serving stops as the active household; never render
  // a bowl on an unloaded table or advance a trip interrupted by another agenda.
  function residentHearth(plan, furniture = deps.furniture(plan.homeId)) {
    // A legacy floor fixture is still real furniture. Do not spawn a second
    // pot or move another member's fixture while their character is absent.
    if (floorPot(furniture)) return null;
    const choices = deps.hearths?.(plan.homeId) || [];
    return choices.find(entry => entry.id === plan.hearthId) || choices[0];
  }
  function residentServiceTarget(plan, furniture = deps.furniture(plan.homeId), hearth = residentHearth(plan, furniture)) {
    const job = chooseOrder(plan.orders, plan.jobId, id => id === plan.spouseId ? 1 : 0);
    plan.jobId = job?.id || '';
    return serviceTarget(job, () => potPoint(hearth?.mesh || null, furniture), (area,c,r) => area === 'interior'
      && (!deps.homeAtInteriorCell || deps.homeAtInteriorCell(c,r) === plan.homeId),
      'resident_meal_' + plan.characterId);
  }
  function residentPlace(plan, id, chair, table, seatIndex) {
    if (plan.bowls.has(id) || plan.orders.has(id) || !chair?.mesh || !table?.mesh) return;
    loadBowl();
    plan.orders.set(id, { id, table, chair, tableMesh: table.mesh, chairMesh: chair.mesh,
      spot: bowlSpot(table, chair, seatIndex), col: chair.col, row: chair.row, yaw: chair.rotYDeg || 0, seatIndex: seatIndex || 0,
      leg: 'pot', stand: null, waited: 0 });
    window.NpcScheduling?.invalidateTargetDecisions?.();
  }
  function tickInactiveMeals() {
    const meal = currentMeal(), home = deps.observedHome?.();
    const household = home !== undefined && window.CalendarSystem?.getClockAuthority?.() !== 'guest'
      && (window.FarmAccess?.otherHouseholds?.() || []).find(entry => entry.homeId === home && entry.romance.spouse?.npcId);
    if (!household || (home && !window.HousePieces?.cabinForHome?.(home))) {
      clearResidentService(); residentPotChoice = null;
      window.HearthMealPot?.syncResident?.(null);
      return;
    }
    const plan = meal && inactiveMealPlan(meal).homes.get(household.characterId);
    if (plan !== observedResident) {
      clearResidentService();
      if (plan) { observedResident = plan; plan.wait = 0; plan.retryAt = 0; }
    }
    const furniture = deps.furniture(home);
    if (plan) residentPotChoice = { household, homeId: home, hearthId: plan.hearthId };
    else if (residentPotChoice?.household !== household) {
      residentPotChoice = { household, homeId: home, hearthId: readFromStore(deps.loadStore() || {}, home).state.hearthId };
    }
    const hearth = residentHearth(residentPotChoice, furniture);
    window.HearthMealPot?.syncResident?.(hearth);
    if (!plan) return;
    const potMesh = hearth?.mesh || floorPot(furniture)?.mesh; // A replaced fixture retires only cached pot stops.
    if (plan.potMesh !== potMesh) {
      plan.potMesh = potMesh;
      for (const job of plan.orders.values()) if (job.leg === 'pot') { job.stand = null; job.waited = 0; }
      window.NpcScheduling?.invalidateTargetDecisions?.();
    }
    const tableList = tables(furniture).filter(table => table.area === 'interior');
    const occupants = new Map(); // Actual seated residents, excluding visitors and the local player.
    for (const table of tableList) for (const member of window.FurnitureTableSystem?.members?.(table.area, table.id) || []) {
      if (plan.diners.has(member.id)) occupants.set(member.id, { ...member, table });
    }
    const stillPlaced = job => job && furniture.includes(job.table) && furniture.includes(job.chair)
      && job.table.mesh === job.tableMesh && job.chair.mesh === job.chairMesh && job.chair.tableId === job.table.id
      && job.chair.col === job.col && job.chair.row === job.row && (job.chair.rotYDeg || 0) === job.yaw;
    for (const [id, job] of plan.orders) {
      const member = occupants.get(id);
      if (!stillPlaced(job) || (id !== plan.spouseId && (!member || member.chairId !== job.chair.id || (member.seatIndex || 0) !== job.seatIndex)))
        forgetResidentOrder(plan,id);
    }
    for (const [id, bowl] of plan.bowls) {
      if (!stillPlaced(plan.places.get(id)) || !bowl.parent) forgetResidentOrder(plan, id);
    }
    for (const [id, member] of occupants) {
      if (id === plan.spouseId) continue;
      residentPlace(plan, id, furniture.find(item => item.id === member.chairId), member.table, member.seatIndex);
    }
    // Wait briefly for children to reach their chairs, but do not starve the
    // spouse's own service over a blocked chair or a child away from home.
    if (++plan.wait >= 20 || [...plan.diners].every(id => id === plan.spouseId || occupants.has(id))) {
      const seat = inactiveSeatFor({ id: plan.spouseId }, plan, furniture);
      const chair = furniture.find(item => item.id === seat?.furnitureId);
      residentPlace(plan, plan.spouseId, chair, tableList.find(table => table.id === chair?.tableId), seat?.seatIndex);
    }
    const target = residentServiceTarget(plan, furniture, hearth), job = plan.orders.get(plan.jobId);
    const walker = deps.walker?.(plan.spouseId), at = walker?.root?.position;
    const drinks = window.NpcDrinkInteraction;
    const arrived = target && at && walker.root.parent && walker.area === target.area
      && walker.currentScheduleTarget?.stationId === target.stationId
      && Math.hypot(at.x-target.c-.5, at.z-target.r-.5) <= .4;
    if (job?.leg === 'table' && target && walker?.currentScheduleTarget?.stationId === target?.stationId && walker.root?.parent && walker.area === target.area)
      drinks?.setAmbientCarry?.({ ownerId: plan.carryOwner, root: walker.root, avatarGroup: walker.avatarGroup, itemKey: 'festival_bowl' });
    else drinks?.clearAmbientCarry?.(plan.carryOwner);
    if (job && !arrived) job.waited = 0;
    if (job && arrived && ++job.waited >= 2) {
      job.waited = 0;
      if (job.leg === 'pot') {
        if (!plan.receipt?.fed.includes(job.id) && Date.now() >= plan.retryAt) {
          const profile = window.__hobunjiPlayerProfile;
          const result = window.WorldMetaStore?.serveInactiveHouseholdMeals?.(profile?.worldId, profile?.characterId, meal, deps.calendar.day, plan.characterId);
          debug.inactiveMeals = result || { ok: false, served: [] };
          if (result?.ok) plan.receipt = result.receipt;
          plan.retryAt = Date.now() + 2000; // Bound retry I/O after a failed save or empty pantry.
        }
        if (plan.receipt?.fed.includes(job.id)) {
          job.leg = 'table';
          window.NpcScheduling?.invalidateTargetDecisions?.();
        }
      } else {
        setBowl(job.id, job.table, job.spot, plan.bowls);
        if (plan.bowls.has(job.id)) {
          plan.places.set(job.id, job); // Keep the actual chair/table identity for later furniture edits.
          plan.orders.delete(job.id); plan.jobId = '';
          drinks?.clearAmbientCarry?.(plan.carryOwner);
          window.NpcScheduling?.invalidateTargetDecisions?.();
        }
      }
    }
    // The existing autonomous meal pose owns locks, hand grip and cleanup.
    // Bites are presentation only and never grant another work point.
    for (const [id, member] of occupants) if (plan.places.get(id)?.chair.id === member.chairId
      && plan.places.get(id)?.seatIndex === (member.seatIndex || 0) && Date.now() >= (plan.bites.get(id) || 0)) {
      const duration = drinks?.playAutonomous?.(member.actor || deps.walker?.(id), 'festival_bowl');
      plan.bites.set(id, Date.now() + (duration ? duration + 3500 : 1000));
    }
  }

  // ── Table service ──────────────────────────────────────────────────────
  // Marks the diner's place (once per meal) for the spouse to bring a bowl to.
  function order(meal, id, table, chairId, seatIndex = 0, isPlayer = false) {
    const stamp = stampFor(meal), chair = deps.furniture().find(item => item.id === chairId);
    if (bowls.has(id) || orders.has(id) || !table?.mesh || !chair?.mesh || (!isPlayer && !canServe(meal))) return;
    if (isPlayer) playerDiners.add(id); // A valid seated player is admitted even if the pantry is restocked later.
    loadBowl();
    const spot = bowlSpot(table, chair, seatIndex);
    const { state } = read(); // Already ate this meal (e.g. before a reload): the bowl is simply still there.
    if (state.stamp === stamp && state.fed.includes(id === 'player' ? playerFedId() : id)) {
      served = { stamp, fed: new Set(state.fed), dish: true };
      setBowl(id, table, spot);
    }
    if (!bowls.has(id)) orders.set(id, { id, stamp, table, spot, leg: 'pot', stand: null, waited: 0 });
  }

  // ── The baby's place ───────────────────────────────────────────────────
  // Before serving, the spouse sets a newborn in a chair with the family (any free table if theirs is full). It is
  // for show: the baby's bowl comes last and earns no work points.
  let cradle = null; // { id, stamp, stage: 'fetch' | 'carry' | 'seated' | 'gone', seat, waited }
  const careContext = () => window.RomanceFamily?.careContext?.() || null;
  const cradleChild = ctx => ctx?.family?.children?.find(child => child.id === cradle?.id) || null;
  const tableCareFor = id => cradle?.id === id && cradle.stage !== 'gone';
  const babyTarget = id => cradle?.id === id && cradle.stage === 'seated'
    ? { ...cradle.seat, stationId: 'family_meal_' + id, activity: 'at the family table' } : null;

  function moveBaby(ctx, child, c, r) {
    // Ending a carry always puts the child in the basket (FamilyBabyBurdens owns that), so move it on afterwards.
    if (child.carryBy === 'spouse') window.FamilyBabyBurdens?.returnToBasket?.(child);
    const walker = ctx.walkerFor(child);
    if (!walker?.root) return;
    if (walker.area !== 'interior') walker.transferToArea?.('interior', { c, r });
    walker.root.position.x = c + 0.5; walker.root.position.z = r + 0.5;
    child.carrySpot = null;
  }

  function releaseBaby() {
    const ctx = careContext(), child = cradleChild(ctx), was = cradle?.stage;
    cradle = null;
    if (!child) return;
    window.FurnitureTableSystem?.setSeatTarget?.(child.id, null);
    const basket = child.carryBy !== 'player' && was !== 'gone' && was !== 'fetch' && ctx.basketObject(child);
    if (basket) moveBaby(ctx, child, basket.col, basket.row);
  }

  function seatBaby() {
    const ctx = careContext(), child = cradleChild(ctx);
    if (!child) return;
    moveBaby(ctx, child, cradle.seat.c, cradle.seat.r);
    cradle.stage = 'seated';
  }

  // Where the spouse walks while fetching and carrying the baby.
  function babyStop() {
    if (cradle?.stage !== 'fetch' && cradle?.stage !== 'carry') return null;
    const ctx = careContext(), child = cradleChild(ctx), walker = child && ctx.walkerFor(child);
    const at = cradle.stage === 'carry' ? { area: cradle.seat.area, x: cradle.seat.c + 0.5, z: cradle.seat.r + 0.5 }
      : walker?.root && { area: walker.area, x: walker.root.position.x, z: walker.root.position.z };
    const tile = at && standNear(at.area, at);
    return tile ? { area: at.area, c: tile.c, r: tile.r, stationId: `family_meal_baby_${cradle.stage}`, activity: 'bringing the baby to the table' } : null;
  }

  function tickBaby(meal) {
    const ctx = careContext();
    if (!ctx) return;
    const stamp = stampFor(meal);
    if (cradle && cradle.stamp !== stamp) releaseBaby();
    if (!cradle) {
      const R = window.RomanceSystem; // A spouse out with you cannot settle the baby.
      if (!currentMeal() || !canServe(meal) || R?.isOnDateWith?.(spouseId()) || R?.activeSpouseOuting?.()?.npcId === spouseId()) return;
      const child = ctx.family.children.find(entry => ctx.phaseOf(entry) === 'basket' && entry.carryBy !== 'player' && !entry.followPlayer);
      if (!child) return;
      for (const id of family()) { // The family choose their chairs first.
        const chair = seatFor({ id }, meal);
        if (chair) window.FurnitureTableSystem?.setSeatTarget?.(id, chair);
      }
      const taken = new Set([...seats.values()].filter(seat => seat.stamp === stamp).map(seat => `${seat.target.furnitureId}:${seat.target.seatIndex}`));
      const seat = freeSeat(child.id, read().state.tableId, taken);
      if (!seat) return;
      window.FurnitureTableSystem?.setSeatTarget?.(child.id, seat);
      cradle = { id: child.id, stamp, stage: 'fetch', seat, waited: 0 };
    }
    const child = cradleChild(ctx);
    if (cradle.stage !== 'gone' && (!child || child.carryBy === 'player' || child.followPlayer)) { // The player has them now.
      cradle.stage = 'gone';
      orders.delete(cradle.id);
      window.FurnitureTableSystem?.setSeatTarget?.(cradle.id, null);
    }
    if (cradle.stage === 'gone') return;
    if (cradle.stage === 'seated') {
      const chair = deps.furniture().find(item => item.id === cradle.seat.furnitureId);
      order(meal, child.id, tables().find(table => table.id === chair?.tableId && table.area === chair.area), chair?.id, cradle.seat.seatIndex);
      return;
    }
    const spouse = deps.walker?.(spouseId()), baby = ctx.walkerFor(child), stop = babyStop();
    const carry = () => window.FamilyBabyBurdens?.spouseCarry?.(child, baby, spouse, 'arms', ctx.persist) === true;
    if (cradle.stage === 'carry' && !carry()) { seatBaby(); return; } // Out of sight there is no carry to show.
    const arrived = spouse && stop && spouse.area === stop.area && Math.hypot(spouse.root.position.x - stop.c - 0.5, spouse.root.position.z - stop.r - 0.5) <= 0.8;
    if (!spouse || !baby?.root || !stop || ++cradle.waited > 60) { seatBaby(); return; } // Half a minute: never hold up the meal.
    if (!arrived) return;
    if (cradle.stage === 'carry' || !carry()) seatBaby();
    else { cradle.stage = 'carry'; cradle.waited = 0; }
  }

  // The player first, then the children, the spouse, and the baby last. A trip to the table is finished once started.
  function nextOrder() {
    const spouse = spouseId(), rank = id => (id === cradle?.id ? 3 : playerDiners.has(id) ? 0 : id === spouse ? 2 : 1);
    const job = chooseOrder(orders, jobId, rank);
    jobId = job?.id || '';
    return job || null;
  }

  function chooseOrder(queue, currentId, rank) {
    const current = queue.get(currentId);
    return current?.leg === 'table' ? current : [...queue.values()].sort((a,b) => rank(a.id)-rank(b.id))[0];
  }

  // The walkable tile closest to a point on furniture.
  function standNear(area, point, allowed = () => true) {
    const walkable = window.NpcPathfinding?.isNpcTileWalkable, c = Math.floor(point.x), r = Math.floor(point.z);
    let best = null, bestDistance = Infinity;
    for (let reach = 1; reach <= 3 && !best; reach++) {
      for (let dr = -reach; dr <= reach; dr++) for (let dc = -reach; dc <= reach; dc++) {
        const distance = Math.hypot(c + dc + 0.5 - point.x, r + dr + 0.5 - point.z);
        if (distance < bestDistance && allowed(area,c+dc,r+dr) && (!walkable || walkable(area, c + dc, r + dr))) { best = { c: c + dc, r: r + dr }; bestDistance = distance; }
      }
    }
    return best;
  }

  // Just in front of the hearth the pot hangs over (its local +Z), or the floor pot in a house without one.
  function potPoint(hearth = window.HearthMealPot?.current?.()?.mesh, furniture = deps.furniture()) {
    if (!hearth) {
      const pot = floorPot(furniture);
      return pot?.mesh ? { area: pot.area, x: pot.mesh.position.x, z: pot.mesh.position.z } : null;
    }
    const at = hearth.getWorldPosition(new window.THREE.Vector3());
    const forward = hearth.getWorldDirection(new window.THREE.Vector3());
    return { area: 'interior', x: at.x + forward.x, z: at.z + forward.z };
  }

  // Where the spouse stands for the current leg of an order.
  function serviceTarget(job, getPotPoint = potPoint, allowed, station = "family_meal_serve") {
    if (!job) return null;
    if (job.stand?.leg !== job.leg) {
      const point = job.leg === 'pot' ? getPotPoint() : { area: job.table.area, ...job.spot };
      const tile = point && standNear(point.area, point, allowed);
      if (!tile) return null;
      job.stand = { leg: job.leg, area: point.area, c: tile.c, r: tile.r,
        rotY: Math.atan2(point.x - tile.c - 0.5, point.z - tile.r - 0.5) * 180 / Math.PI };
    }
    const { area, c, r, rotY } = job.stand;
    return { area, c, r, rotY, stationId: `${station}_${job.leg}`, activity: 'serving the meal' };
  }

  // Advances the spouse's trip: pot (the dish is dished up), then the marked spot (the bowl appears).
  function serveOrders(meal) {
    const job = nextOrder(), target = serviceTarget(job);
    if (!target) return;
    const walker = deps.walker?.(spouseId()), at = walker?.root?.position;
    if (!at || walker?.area !== target.area || Math.hypot(at.x - target.c - 0.5, at.z - target.r - 0.5) > 0.4) { job.waited = 0; return; }
    if (++job.waited < 2) return; // A beat at each stop.
    job.waited = 0;
    if (job.leg === 'pot') {
      if (!canServe(meal)) return; // Retain player orders while waiting for restocking.
      const data = openDish(meal);
      if (!data || !write(data)) { if (!playerDiners.has(job.id)) orders.delete(job.id); return; }
      served.dish = true;
      job.leg = 'table';
      return;
    }
    setBowl(job.id, job.table, job.spot);
    if (bowls.has(job.id)) {
      orders.delete(job.id);
      if (late?.until === null && allPlayersServed()) late.until = exactHour() + MEAL_GRACE_HOURS;
    }
  }

  const isPlayerMember = member => member.id === 'player' || window.ActorRegistry?.isPlayer?.(member.actor) === true;
  const allPlayersServed = () => [...playerDiners].every(id => bowls.has(id));
  function beginTable(meal) {
    const stamp = stampFor(meal);
    if (tableStamp && tableStamp !== stamp) clearTable(); // A new meal/day cannot inherit old bowls or waiting players.
    tableStamp = stamp;
  }
  function seatedDiners() {
    return tables().flatMap(table => (window.FurnitureTableSystem?.members?.(table.area, table.id) || [])
      .map(member => ({ ...member, table })));
  }
  function orderPlayer(meal, member) {
    order(meal, member.id, member.table, member.chairId, member.seatIndex, true);
  }
  function admitSeatedPlayers(meal) {
    if (!meal || !spouseId()) return;
    beginTable(meal);
    for (const member of seatedDiners()) if (isPlayerMember(member)) orderPlayer(meal, member);
  }
  function onPlayerSeated() {
    if (deps) admitSeatedPlayers(currentMeal());
  }

  // Twice a second: admit diners only during the advertised hour, then finish already accepted orders.
  function tick() {
    if (deps) { syncPot(); tickInactiveMeals(); }
    if (deps && Date.now() - askCheckAt >= 3000) { askCheckAt = Date.now(); maybeAsk(); }
    const meal = deps && spouseId() && openMeal();
    if (!meal) { clearTable(); return; }
    beginTable(meal);
    const household = family(), stamp = stampFor(meal);
    const admittingPlayers = !!currentMeal(); // Late arrivals cannot extend the already closed player roster.
    const diners = seatedDiners().filter(member => isPlayerMember(member) || household.includes(member.id));
    for (const member of diners) {
      if (isPlayerMember(member)) {
        if (admittingPlayers) orderPlayer(meal, member);
      } else if (member.id !== spouseId()) order(meal, member.id, member.table, member.chairId, member.seatIndex);
    }
    // The spouse's own bowl is marked when the others are served, so they fetch it before sitting down to eat.
    const own = seats.get(spouseId());
    if (own?.stamp === stamp && ![...orders.keys()].some(id => id !== cradle?.id)) {
      const chair = deps.furniture().find(item => item.id === own.target.furnitureId);
      order(meal, spouseId(), tables().find(table => table.id === chair?.tableId && table.area === chair.area), chair?.id, own.target.seatIndex);
    }
    tickBaby(meal);
    if (cradle?.stage !== 'fetch' && cradle?.stage !== 'carry') serveOrders(meal);
    for (const { id } of diners) if (!playerDiners.has(id) && household.includes(id) && bowls.has(id)) serve(meal, id);
  }

  // ── Bowls ──────────────────────────────────────────────────────────────
  function loadBowl() {
    if (!bowlData) window.AuthoredFurniture?.load?.('mealBowl').then(data => { bowlData = data; });
  }
  function setBowl(eaterId, table, spot, targetBowls = bowls) {
    const api = window.AuthoredFurniture;
    if (targetBowls.has(eaterId) || !table.mesh) return;
    if (!bowlData) { loadBowl(); return; }
    const scene = deps.sceneFor?.(table.area); // An unloaded room retries delivery without throwing or starting the grace timer.
    if (!scene) return;
    const bowl = api.buildGroup(bowlData, '#906344');
    bowl.name = 'family_meal_bowl';
    (bowl.userData ||= {}).familyMealArea = table.area; // Same-world ray coordinates can repeat in different rooms.
    bowl.position.copy(table.mesh.position);
    bowl.position.x = spot.x; bowl.position.z = spot.z;
    bowl.position.y = tabletopY(table.mesh, spot);
    bowl.scale.setScalar(0.75);
    scene.add(bowl);
    targetBowls.set(eaterId, bowl);
  }
  // A short reach straight ahead of the chair (which faces its table), shifted sideways to a bench sitter's own place.
  const BOWL_REACH = 0.35;
  function bowlSpot(table, chair, seatIndex) {
    const yaw = chair.mesh.rotation.y, forward = { x: Math.sin(yaw), z: Math.cos(yaw) }, at = chair.mesh.position;
    const seat = window.FurnitureTableSystem?.seatTransform?.(table.area, { furnitureId: chair.id, seatIndex });
    const aside = seat ? (seat.x - at.x) * forward.z - (seat.z - at.z) * forward.x : 0;
    return { x: at.x + forward.x * BOWL_REACH + forward.z * aside, z: at.z + forward.z * BOWL_REACH - forward.x * aside };
  }
  // The surface under the bowl, so a candle or centrepiece elsewhere on the table does not lift it.
  function tabletopY(mesh, spot) {
    const top = new window.THREE.Box3().setFromObject(mesh).max.y; // Measured: rendered height, not authored units.
    if (!window.THREE.Raycaster) return top;
    const solids = [];
    mesh.traverse(child => { if (child.isMesh) solids.push(child); });
    const ray = new window.THREE.Raycaster(new window.THREE.Vector3(spot.x, top + 1, spot.z), new window.THREE.Vector3(0, -1, 0));
    return ray.intersectObjects(solids, false)[0]?.point.y ?? top;
  }
  function clearTable() {
    for (const bowl of bowls.values()) bowl.parent?.remove(bowl);
    bowls.clear();
    orders.clear();
    for (const id of seats.keys()) window.FurnitureTableSystem?.setSeatTarget?.(id, null);
    seats.clear();
    playerDiners.clear();
    if (tableStamp) window.NpcScheduling?.invalidateTargetDecisions?.(); // End the meal schedule as soon as the table closes.
    tableStamp = '';
    jobId = '';
    late = null;
    if (cradle) releaseBaby();
  }

  // Called only inside WorldMetaStore's single detached world transaction.
  // No active player, renderer, cooked inventory, toast, or WorkBudget globals are switched.
  function stageInactiveMeals(world, activeId, meal, day, onlyCharacterId) {
    if (!deps || !Number.isSafeInteger(day) || !MEALS.includes(meal)) return [];
    const servedHouseholds = []; // One diagnostic result per changed household, no per-NPC writes.
    for (const household of window.FarmMembership.otherHouseholds(world, activeId)) {
      const { characterId, homeId, romance } = household;
      if (onlyCharacterId !== undefined && onlyCharacterId !== characterId) continue;
      if (!romance.spouse?.npcId || (homeId && !window.HousePieces?.cabinForHome?.(homeId))) continue;
      const member = world.members[characterId];
      const eaters = window.RomanceFamily?.savedMealEaters?.(romance, day) || [];
      const data = readFromStore(copy(world.storage), homeId), stamp = stampFor(meal, day);
      if (mealStampOrder(data.state.stamp) > mealStampOrder(stamp)) continue;
      if (data.state.stamp !== stamp) Object.assign(data.state, { stamp, dish: null, fed: [] });
      if (!Array.isArray(data.state.fed)) data.state.fed = [];
      const hungry = eaters.filter(({ id }) => !data.state.fed.includes(id));
      if (!hungry.length || !window.WorkBudget?.feedSaved) continue;
      data.state.dish ||= takeDish(data, meal, { saved: member.cookingState || {}, day, storageAllowed: window.FarmMembership.permissions(world, characterId).storage });
      const points = Number(data.state.dish?.score);
      if (!Number.isFinite(points) || points <= 0) continue; // No food means no work points and no debit.
      for (const { id, level } of hungry) {
        window.WorkBudget.feedSaved(member, id, points, level);
        data.state.fed.push(id);
      }
      world.storage = withMeals(data.store, data); // Food, fed markers and the member ledger all commit together.
      servedHouseholds.push({ characterId, homeId, stamp, eaters: hungry.map(({ id }) => id), points });
    }
    return servedHouseholds;
  }

  function inactiveMealReceipt(world, activeId, meal, day, characterId) {
    if (!Number.isSafeInteger(day) || !MEALS.includes(meal)) return null;
    const household = window.FarmMembership.otherHouseholds(world, activeId).find(entry => entry.characterId === characterId);
    if (!household?.romance.spouse?.npcId || (household.homeId && !window.HousePieces?.cabinForHome?.(household.homeId))) return null;
    return mealReceipt(readFromStore(world.storage || {}, household.homeId), stampFor(meal, day));
  }

  function serveInactiveAtHour(info) {
    const profile = window.__hobunjiPlayerProfile;
    if (window.__hobunjiGameStarted !== true || !profile?.worldId || !profile.characterId) return;
    const hour = Number(info?.hour);
    const meal = MEALS.find(entry => entry.hour + 1 === hour || (info?.source && info.source !== 'natural' && entry.hour === hour));
    if (!meal || !window.FarmAccess?.otherHouseholds?.().length) return;
    const result = window.WorldMetaStore?.serveInactiveHouseholdMeals?.(profile.worldId, profile.characterId, meal, Number(info.day ?? deps.calendar.day));
    debug.inactiveMeals = result || { ok: false, served: [] }; // Available through the existing mobile household snapshot.
  }

  // Skipped meals retain their existing offscreen work-point/leftovers behavior.
  // At the natural end of the admission hour, finish every admitted player's bowl;
  // the 30-minute eating window starts when the last arrives (or now if all already have bowls).
  function onClockHour(info) {
    if (!deps) return;
    serveInactiveAtHour(info); // Natural time, Wait and Sleep share the same hour edges.
    const startingMeal = MEALS.find(entry => entry.hour === Number(info?.hour));
    if (inactiveTablePlan && (!startingMeal || inactiveTablePlan.stamp !== stampFor(startingMeal))) {
      clearInactiveTablePlan(); // Release only these households' short chair leases.
      window.NpcScheduling?.invalidateTargetDecisions?.();
    }
    ensurePot();
    const starts = MEALS.find(entry => entry.hour === Number(info?.hour));
    const skipped = info?.source && info.source !== 'natural';
    if (starts) {
      if (tableStamp && tableStamp !== stampFor(starts)) clearTable();
      if (skipped) for (const id of family()) serve(starts, id);
      else admitSeatedPlayers(starts); // Already seated at the first instant of the advertised hour also counts.
      return;
    }
    const meal = MEALS.find(entry => entry.hour + 1 === Number(info?.hour));
    if (!meal) {
      if (late && (skipped || !openMeal())) clearTable();
      return;
    }
    for (const id of family()) serve(meal, id);
    if (skipped || tableStamp !== stampFor(meal) || !playerDiners.size || !canServe(meal)) { clearTable(); return; } // No dish exists to extend if the pantry stayed empty.
    late = { meal, stamp: tableStamp, until: allPlayersServed() ? meal.hour + 1 + MEAL_GRACE_HOURS : null };
  }

  // ── Meal pot fitting ───────────────────────────────────────────────────
  // Every married household gets one, hung over a hearth (js/hearth-meal-pot.js). Without any hearth it is set down
  // on a clear farmhouse tile instead, and moves onto the first hearth the house gets.
  const hearths = () => deps.hearths?.() || [];
  const floorPot = (furniture = deps.furniture()) => furniture.find(item => item.key === POT_FURNITURE);
  let savedHearth = { at: 0, id: '' }; // The pot is re-checked twice a second; storage is read far less often.

  function savedHearthId() {
    const now = Date.now();
    if (now - savedHearth.at > 5000) savedHearth = { at: now, id: read().state.hearthId || '' };
    return savedHearth.id;
  }

  function syncPot() {
    const married = !!spouseId();
    if (married && hearths().length && !deps.isRestoring?.()) {
      const legacy = floorPot(); // Saves from before the pot hung over a hearth.
      if (legacy) deps.removeFixture?.(legacy.id);
    }
    window.HearthMealPot?.sync(married);
  }

  function ensurePot() {
    if (!deps || !spouseId() || deps.hasHousehold?.() === false) return false;
    if (hearths().length) { syncPot(); return false; }
    if (floorPot()) return false;
    const placed = deps.placeFixture(POT_FURNITURE);
    if (!placed?.id) return false;
    deps.showToast?.('🍲 A meal pot was set up in your farmhouse. Stock its pantry so your spouse can cook.', true);
    return true;
  }

  // Adds the Meals / "Move pot here" button to a hearth's Cook interaction.
  function hearthInteractable(hearthId, base) {
    if (!deps || !window.HearthMealPot || !hearths().some(hearth => hearth.id === hearthId)) return base;
    return window.HearthMealPot.interactable(hearthId, base, {
      active: !!spouseId(), openMeals: open,
      extras: () => cachedLeftovers() ? [{ button: leftoversButton(), run: eatLeftovers }] : [],
    });
  }

  function interactableFor(item) {
    if (!deps || !item) return null;
    if (item.key !== POT_FURNITURE || (deps.ownsFurniture && !deps.ownsFurniture(item))) return null;
    return {
      interactIcon: '🍲', interactLabel: 'Meals',
      getButtons: () => [{ icon: '🍲', label: 'Meals', action: 'obj_meal', style: 'primary', allowed: true },
        ...(cachedLeftovers() ? [leftoversButton()] : [])],
      onAction(action) {
        if (action === 'obj_leftovers') return eatLeftovers();
        if (action !== 'obj_meal' && action !== 'obj_interact') return { ok: false, message: 'Unknown action.' };
        open();
        return { ok: true, message: 'Opened the meal pot.' };
      },
    };
  }

  // ── Stocking ───────────────────────────────────────────────────────────
  // Moves food between the Pack and the pantry or a pot slot, keeping grades; Pack and farm save together.
  function transfer(where, key, amount, direction, stars = null) {
    if (deps?.hasHousehold?.() === false) return { ok: false, message: 'You need your own household first.' };
    const data = read();
    const target = where === 'pantry' ? data.pantry : (data.pot[where] ||= {});
    if (where !== 'pantry' && direction === 'deposit' && Object.keys(target).some(k => !k.startsWith('__') && target[k] > 0)) return { ok: false, message: 'That meal already has food queued.' };
    const result = cooking().transferFarmFood(target, key, amount, direction, next => {
      if (where === 'pantry') data.pantry = next; else data.pot[where] = next;
      return deps.commitStore(withMeals(data.store, data), data.store);
    }, stars);
    if (result?.ok) { deps.refreshInventory?.(); return { ok: true, message: direction === 'deposit' ? 'Stored.' : 'Taken back.' }; }
    return result || { ok: false, message: 'That cannot go in there.' };
  }
  // The farmhouse hearth cooks from the pantry too (js/cooking-system.js). Null away from home.
  function pantryStock() { return deps?.onFarm?.() && deps.hasHousehold?.() !== false ? read().pantry : null; }
  // Spends one unit of each { key, stars }; all or nothing.
  function takeFromPantry(selections) {
    if (deps?.hasHousehold?.() === false || deps?.onFarm?.() === false) return false;
    const data = read();
    if (!selections.every(({ key, stars }) => cooking().takeStorageQuality(data.pantry, key, 1, stars))) return false;
    stockCache.at = 0;
    return deps.commitStore(withMeals(data.store, data), data.store) !== false;
  }

  const stocked = store => Object.keys(store || {}).filter(key => !key.startsWith('__') && store[key] > 0);
  const labelIn = (store, key) => cooking().storedFoodLabel(store, key);
  const packIngredients = () => Object.keys(deps.inventory).filter(key => deps.inventory[key] > 0 && cooking().isPantryIngredient(key));

  function configure(changes) {
    if (deps?.hasHousehold?.() === false) return;
    const data = read();
    Object.assign(data.state, changes);
    write(data);
    stockCache.at = 0;
  }

  // ── Panel ──────────────────────────────────────────────────────────────
  function ensurePanel() {
    if (panel) return panel;
    panel = document.createElement('div');
    panel.id = 'familyMealsPanel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('data-ctrl-panel', '');
    panel.style.cssText = 'position:fixed;inset:0;z-index:18000;background:rgba(8,10,13,.82);display:none;align-items:center;justify-content:center;padding:18px;font:14px system-ui;color:#eee';
    panel.innerHTML = '<style>#familyMealsPanel button,#familyMealsPanel select{font:inherit;color:#eee;background:#3a3f45;border:1px solid #777;border-radius:8px;padding:6px 10px;margin:0 2px 4px 0;cursor:pointer;max-width:100%}#familyMealsPanel .fm-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:0 0 4px}#familyMealsPanel .fm-row>span{flex:1;min-width:140px}</style><section style="width:min(560px,96vw);max-height:88vh;overflow:auto;background:#24272b;border:2px solid #8b6540;border-radius:12px;padding:18px;box-shadow:0 18px 60px #000"><div style="display:flex;align-items:center;gap:12px"><h2 style="margin:0;flex:1">🍲 Household Meals</h2><button data-ctrl-cancel data-close style="font-size:20px">Close</button></div><div data-body></div></section>';
    panel.addEventListener('click', event => {
      if (event.target === panel || event.target.closest?.('[data-close]')) return close();
      const button = event.target.closest?.('[data-meal]');
      if (!button) return;
      const [action, where, key, amount] = button.dataset.meal.split('|');
      let result = null;
      if (action === 'cook') configure({ cook: !read().state.cook });
      else if (action === 'queue') {
        const choice = panel.querySelector(`[data-queue="${where}"]`)?.value;
        if (choice) result = transfer(where, choice, 1, 'deposit');
      } else result = transfer(where, key, Number(amount), action);
      if (result) deps.showToast?.(result.message, result.ok);
      render();
    });
    panel.addEventListener('change', event => {
      if (event.target.matches?.('[data-table]')) { configure({ tableId: event.target.value }); render(); }
    });
    document.body.appendChild(panel);
    return panel;
  }

  function render() {
    if (!panel || panel.style.display === 'none') return;
    const data = read(), body = panel.querySelector('[data-body]');
    const spouse = spouseId();
    if (!spouse) { body.innerHTML = '<p>Meals are served by your spouse.</p>'; return; }
    const name = window.RomanceSystem?.helpers?.npcName?.(spouse) || 'Your spouse';
    const menu = cooking().favoriteRecipes.length;
    const cooked = cooking().listCookedInventory();
    const scroll = panel.querySelector('section').scrollTop;
    const queue = MEALS.map(meal => {
      const slot = data.pot[meal.id], key = stocked(slot)[0];
      return `<div class="fm-row"><span>${meal.label} (${meal.hour}:00): <b>${key ? esc(labelIn(slot, key)) : 'spouse cooks'}</b></span>${key
        ? `<button data-meal="withdraw|${meal.id}|${esc(key)}|1">Take back</button>`
        : `<select data-queue="${meal.id}"><option value="">Choose cooked food…</option>${cooked.map(food => `<option value="${esc(food.key)}">${esc(food.definition.label)} ×${food.count}</option>`).join('')}</select><button data-meal="queue|${meal.id}">Put in pot</button>`}</div>`;
    }).join('');
    const rows = (keys, store, action, verb, count) => keys.map(key => `<div class="fm-row"><span>${esc(store ? labelIn(store, key) : deps.itemDefs()[key]?.label || key)} ×${count(key)}</span><button data-meal="${action}|pantry|${esc(key)}|1">${verb} 1</button><button data-meal="${action}|pantry|${esc(key)}|${count(key)}">${verb} all</button></div>`).join('');
    body.innerHTML = `
      <p style="opacity:.75">Sit at a table during a meal's hour and ${esc(name)} brings you a bowl from the pot; use Eat on it. One dish feeds everyone: you get its food effects, and family get work points equal to its potluck score. If you miss it, eat the leftovers at the pot.</p>
      <h3>Meal pot</h3>${queue}
      <h3>Cooking</h3>
      <p><button data-meal="cook">${data.state.cook ? '✅' : '⬜'} ${esc(name)} cooks from the pantry</button><br><span style="opacity:.75">${menu ? `Uses only ingredients your ${menu} favorite${menu === 1 ? '' : 's'} do not need, and asks before making one of them.` : 'Favorite a recipe at your hearth to keep its ingredients aside.'}</span></p>
      <p><label>Dinner table <select data-table><option value="">Largest table with a free chair</option>${tables().map(item => `<option value="${esc(item.id)}" ${data.state.tableId === item.id ? 'selected' : ''}>${esc(deps.furnitureName(item.key))} (${item.col}, ${item.row})</option>`).join('')}</select></label></p>
      <h3>Pantry</h3>
      ${rows(stocked(data.pantry), data.pantry, 'withdraw', 'Take', key => data.pantry[key]) || '<p style="opacity:.75">The pantry is empty.</p>'}
      <h3>From your bag</h3>
      ${rows(packIngredients(), null, 'deposit', 'Store', key => deps.inventory[key]) || '<p style="opacity:.75">No cooking ingredients in your bag.</p>'}`;
    panel.querySelector('section').scrollTop = scroll;
  }

  function open() {
    cooking().hydrateStorageDefinitions?.(read().pantry);
    ensurePanel().style.display = 'flex';
    document.exitPointerLock?.();
    render();
  }
  function close() { if (panel) panel.style.display = 'none'; }

  function init(injected) {
    clearInactiveTablePlan();
    residentPotChoice = null;
    deps = injected || {};
    window.HearthMealPot?.init?.({
      hearths, savedId: savedHearthId, color: deps.potColor, markOutline: deps.markOutline,
      saveId: id => { configure({ hearthId: id }); savedHearth = { at: Date.now(), id }; deps.saveNow?.(); },
    });
    window.RuntimeFrameScheduler?.register?.('family-meals', tick, { everyMs: 500, owner: 'FamilyMeals', description: 'Has the spouse bring bowls to household members who sit down at a table during a meal hour.' });
  }

  window.FamilyMeals = {
    MEALS, init, onClockHour, onPlayerSeated, tick, babyTarget, tableCareFor, serve, targetFor, inactiveTargetFor, hasUneatenBowl, bowlButton, chooseFromBowl, maybeAsk, leftovers, eatLeftovers, pantryStock, takeFromPantry, ensurePot, interactableFor, hearthInteractable, transfer, configure, open, close,
    pantryFromStore, stageInactiveMeals, inactiveMealReceipt,
    snapshot: () => ({ homeId: homeId(), ...read().state, pantry: read().pantry, pot: read().pot, debug: { ...debug,
      admittedPlayers: [...playerDiners], graceUntil: late?.until ?? null, waitingForPlayers: !!late && late.until === null,
      residentService: observedResident && { characterId: observedResident.characterId, homeId: observedResident.homeId,
        receipt: observedResident.receipt, orders: [...observedResident.orders.values()].map(({id, leg, stand}) => ({id,leg,stand})), bowls: [...observedResident.bowls.keys()] },
      inactiveTables: [...(inactiveTablePlan?.homes || [])].map(([characterId, plan]) => ({ characterId, homeId: plan.homeId, seats: [...plan.seats].map(([id, target]) => ({ id, furnitureId: target.furnitureId, seatIndex: target.seatIndex })) })),
      orders: [...orders.values()].map(({ id, leg, spot, stand }) => ({ id, leg, spot, stand })), bowls: [...bowls.keys()] } }),
  };
})();
