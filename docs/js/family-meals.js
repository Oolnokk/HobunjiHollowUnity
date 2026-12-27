// Household meals. During a meal's hour (breakfast, lunch, dinner) anyone in the household who sits down at a table
// is served: players, the spouse and the children. The spouse serves one dish for everyone: the food queued in the
// meal pot for that meal, else the favorite the player asked for, else something made from pantry stock that no saved
// favorite calls for. While the player is at home the spouse asks whether to make a favorite for the next meal. A
// player with a food buff running chooses between the dish's buffs and resetting their own; a player who missed the
// meal can eat leftovers from the pot. Players get the dish's
// food buffs; family members get work points equal to its Gorkunash potluck score (js/work-budget.js). Family members
// make for the dinner table (else the largest table, else any with a free chair); one who never reaches a chair is
// fed when the hour ends, so a blocked path or an unloaded farmhouse cannot stop all farmwork.
// The pot itself hangs over a hearth (js/hearth-meal-pot.js); it only stands on the floor in a house with no hearth.
// The pantry, pot queue and menu settings live in the world's Farm Storage record under their own keys, so they
// belong to the farm and never mix with ordinary storage stock. Also owns the meal pot panel and the bowl meshes.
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
  let served = { stamp: '', fed: new Set(), dish: false }; // Mirror of the saved state, so idle ticks read no storage.
  let stockCache = { at: 0, value: false };
  let bowlData = null; // Authored bowl, loaded once.
  const debug = { lastServe: null, blocked: '', seated: [], lastAsk: null };
  let leftStamp = ''; // The meal whose bowl the player left for later; cleared when they stand up.
  let askCheckAt = 0, leftoversCache = { at: 0, value: null };

  const esc = value => String(value ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const cooking = () => window.CookingSystem;
  const spouseId = () => window.RomanceSystem?.getSpouse?.()?.npcId || '';
  const copy = value => JSON.parse(JSON.stringify(value || {}));

  function read() {
    const store = deps.loadStore() || {};
    return { store, pantry: copy(store[PANTRY_KEY]), pot: copy(store[POT_KEY]), state: { cook: true, next: 0, tableId: '', stamp: '', dish: null, fed: [], ...copy(store[STATE_KEY]) } };
  }
  const withMeals = (store, { pantry, pot, state }) => ({ ...store, [PANTRY_KEY]: pantry, [POT_KEY]: pot, [STATE_KEY]: state });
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
  const hourNow = () => Math.floor(Number(window.CalendarSystem?.getHour?.())); // The clock reports fractional hours.
  const currentMeal = () => MEALS.find(meal => meal.hour === hourNow()) || null;
  const stampFor = meal => `${deps.calendar.day}:${meal.id}`;

  // The favorite the player asked the spouse to make for this meal, if any.
  const requestedFavorite = (data, meal) => (data.state.request?.stamp === stampFor(meal)
    && cooking().favoriteRecipes.find(entry => entry.id === data.state.request.id)) || null;

  // The queued pot food for this meal, else the next favorite the pantry can still make. Mutates `data` only on success.
  function takeDish(data, meal) {
    const slot = data.pot[meal.id];
    const queued = slot && stocked(slot)[0];
    if (queued) {
      const definition = slot.__foodStock?.[queued]?.definition?.value || deps.itemDefs()[queued];
      const stars = cooking().takeStorageQuality(slot, queued, 1)?.[0]?.stars;
      if (definition && stars) {
        delete data.pot[meal.id];
        return { source: 'pot', label: definition.label, stars, score: score(definition, stars), effects: cooking().ingredientEffectTotals(definition, stars) };
      }
    }
    if (!data.state.cook) return null;
    const cooked = (dish, source) => ({ source, label: dish.label, stars: dish.stars, score: score(dish.definition, dish.stars), effects: dish.effects });
    const favorite = requestedFavorite(data, meal);
    if (favorite) {
      const dish = cooking().cookFromStock(favorite, data.pantry);
      if (dish) { delete data.state.request; return cooked(dish, 'request'); }
    }
    const spare = cooking().cookSpare(data.pantry, data.state.next);
    if (!spare) return null;
    data.state.next = spare.next;
    return cooked(spare.dish, 'pantry');
  }

  const playerFedId = () => 'player:' + (deps.playerId?.() || ''); // Each co-op player is served once.

  // Serves one eater ('player' is the local player). The first serving of a meal takes or cooks its single dish.
  function serve(meal, eaterId) {
    if (!deps || !spouseId()) return null;
    const stamp = stampFor(meal), isPlayer = eaterId === 'player';
    const fedId = isPlayer ? playerFedId() : eaterId;
    if (isPlayer && (leftStamp === stamp || window.MealPrompt?.isOpen?.())) return null; // Already asked, or deciding.
    if (served.stamp === stamp && served.fed.has(fedId)) return null;
    const data = read();
    if (data.state.stamp !== stamp) Object.assign(data.state, { stamp, dish: null, fed: [] });
    served = { stamp, fed: new Set(data.state.fed), dish: !!data.state.dish };
    if (served.fed.has(fedId)) return null;
    data.state.dish ||= takeDish(data, meal);
    const dish = data.state.dish;
    if (!dish) { debug.blocked = 'nothing to serve'; return null; } // Retried while the hour lasts, so restocking still helps.
    if (isPlayer) {
      if (!write(data)) return null; // The dish exists from now on, whatever the player decides.
      served.dish = true;
      offerToPlayer(meal, stamp, dish, { title: meal.label, onLeave: () => { leftStamp = stamp; } });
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

  function offerToPlayer(meal, stamp, dish, { title, onLeave = () => {} }) {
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
      cancelLabel: 'Leave it for now', onCancel: onLeave,
    });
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
    if (!deps?.onFarm?.() || !spouseId() || !window.MealPrompt || window.MealPrompt.isOpen() || deps.busy?.()) return false;
    const hour = hourNow();
    if (!(hour >= 7 && hour < 22) || currentMeal()) return false;
    const { meal, stamp } = upcomingMeal();
    const data = read();
    if (!data.state.cook || data.state.askedStamp === stamp || stocked(data.pot[meal.id]).length) return false;
    const options = cooking().favoriteRecipes.filter(favorite => cooking().canCookFromStock(favorite, data.pantry));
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
    const now = Date.now();
    if (now - stockCache.at < 2000 && stockCache.meal === meal.id) return stockCache.value;
    const data = read();
    const value = (data.state.stamp === stampFor(meal) && !!data.state.dish) || !!stocked(data.pot[meal.id]).length
      || (data.state.cook && (cooking().canCookSpare(data.pantry) || !!requestedFavorite(data, meal) && cooking().canCookFromStock(requestedFavorite(data, meal), data.pantry)));
    stockCache = { at: now, meal: meal.id, value };
    return value;
  }

  // ── Tables ─────────────────────────────────────────────────────────────
  const tables = () => deps.furniture().filter(item => TABLE_KEYS.has(item.key));
  const tableArea = item => { const size = deps.furnitureSize(item.key, item.rotYDeg || 0, item); return size.fw * size.fd; };
  const chairsAt = table => deps.furniture().filter(item => item.tableId === table.id && item.area === table.area && deps.seatFurniture(item.key));

  // A free chair at the assigned dinner table, else at the largest table, else at any table with room.
  function freeSeat(id, assignedId) {
    const ordered = tables().sort((a, b) => (b.id === assignedId) - (a.id === assignedId) || tableArea(b) - tableArea(a));
    for (const table of ordered) for (const chair of chairsAt(table)) {
      const count = window.AuthoredFurniture?.seatCount?.(window.AuthoredFurniture.peek(chair.key)) || 1;
      for (let seatIndex = 0; seatIndex < count; seatIndex++) {
        const target = { area: chair.area, furnitureId: chair.id, furnitureKey: chair.key, c: chair.col, r: chair.row, seatIndex, rotY: chair.rotYDeg || 0, pose: 'sit' };
        if (!window.FurnitureTableSystem?.isSeatTaken?.(chair.area, target, id)) return target;
      }
    }
    return null;
  }

  // Schedule override for the spouse and children during a meal hour.
  function targetFor(rec) {
    const meal = deps && currentMeal();
    if (!meal || !family().includes(rec?.id) || !canServe(meal)) return null;
    const stamp = stampFor(meal);
    let seat = seats.get(rec.id);
    if (seat?.stamp !== stamp || window.FurnitureTableSystem?.isSeatTaken?.(seat.target.area, seat.target, rec.id)) {
      const target = freeSeat(rec.id, read().state.tableId);
      if (!target) return null;
      seats.set(rec.id, seat = { stamp, target });
    }
    window.FurnitureTableSystem?.setSeatTarget?.(rec.id, seat.target);
    return { ...seat.target, stationId: 'family_meal_' + rec.id, activity: 'eating with the family' };
  }

  // Twice a second during a meal hour: serve whoever has actually sat down, and set their bowl in front of them.
  function tick() {
    if (deps) syncPot();
    if (deps && Date.now() - askCheckAt >= 3000) { askCheckAt = Date.now(); maybeAsk(); }
    const meal = deps && spouseId() && currentMeal();
    if (!meal) { leftStamp = ''; if (bowls.size) clearBowls(); return; }
    const household = family();
    let playerSeated = false;
    for (const table of tables()) {
      for (const member of window.FurnitureTableSystem?.members?.(table.area, table.id) || []) {
        const isPlayer = member.id === 'player';
        if (!isPlayer && !household.includes(member.id)) continue;
        playerSeated ||= isPlayer;
        serve(meal, member.id);
        // The player's bowl is set down as soon as the dish exists, even while they are still choosing.
        if (served.stamp === stampFor(meal) && (isPlayer ? served.dish : served.fed.has(member.id))) setBowl(member.id, table, member.chairId, member.seatIndex);
      }
    }
    if (!playerSeated) leftStamp = ''; // Sitting down again offers the bowl again.
  }

  // ── Bowls ──────────────────────────────────────────────────────────────
  function setBowl(eaterId, table, chairId, seatIndex = 0) {
    const api = window.AuthoredFurniture, chair = deps.furniture().find(item => item.id === chairId);
    if (bowls.has(eaterId) || !table.mesh || !chair?.mesh) return;
    if (!bowlData) { api?.load?.('mealBowl').then(data => { bowlData = data; }); return; }
    const bowl = api.buildGroup(bowlData, '#906344');
    bowl.name = 'family_meal_bowl';
    const spot = bowlSpot(table, chair, seatIndex);
    bowl.position.copy(table.mesh.position);
    bowl.position.x = spot.x; bowl.position.z = spot.z;
    bowl.position.y = tabletopY(table.mesh, spot);
    bowl.scale.setScalar(0.75);
    deps.sceneFor(table.area).add(bowl);
    bowls.set(eaterId, bowl);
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
  function clearBowls() {
    for (const bowl of bowls.values()) bowl.parent?.remove(bowl);
    bowls.clear();
  }

  // The hour after a meal: family who never got to a chair are fed, and the table is cleared.
  function onClockHour(info) {
    if (!deps) return;
    ensurePot();
    const meal = MEALS.find(entry => entry.hour + 1 === Number(info?.hour));
    if (!meal) return;
    clearBowls();
    seats.clear();
    for (const id of family()) serve(meal, id);
  }

  // ── Meal pot fitting ───────────────────────────────────────────────────
  // Every married household gets one, hung over a hearth (js/hearth-meal-pot.js). Without any hearth it is set down
  // on a clear farmhouse tile instead, and moves onto the first hearth the house gets.
  const hearths = () => deps.hearths?.() || [];
  const floorPot = () => deps.furniture().find(item => item.key === POT_FURNITURE);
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
    if (!deps || !spouseId()) return false;
    if (hearths().length) { syncPot(); return false; }
    if (floorPot()) return false;
    const placed = deps.placeFixture(POT_FURNITURE);
    if (!placed?.id) return false;
    deps.showToast?.('🍲 A meal pot was set up in your farmhouse. Stock its pantry so your spouse can cook.', true);
    return true;
  }

  // Adds the Meals / "Move pot here" button to a hearth's Cook interaction.
  function hearthInteractable(hearthId, base) {
    if (!deps || !window.HearthMealPot) return base;
    return window.HearthMealPot.interactable(hearthId, base, {
      active: !!spouseId(), openMeals: open,
      extras: () => cachedLeftovers() ? [{ button: leftoversButton(), run: eatLeftovers }] : [],
    });
  }

  function interactableFor(item) {
    if (!deps || !item) return null;
    if (item.key !== POT_FURNITURE) return null;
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
  function pantryStock() { return deps?.onFarm?.() ? read().pantry : null; }
  // Spends one unit of each { key, stars }; all or nothing.
  function takeFromPantry(selections) {
    const data = read();
    if (!selections.every(({ key, stars }) => cooking().takeStorageQuality(data.pantry, key, 1, stars))) return false;
    stockCache.at = 0;
    return deps.commitStore(withMeals(data.store, data), data.store) !== false;
  }

  const stocked = store => Object.keys(store || {}).filter(key => !key.startsWith('__') && store[key] > 0);
  const labelIn = (store, key) => cooking().storedFoodLabel(store, key);
  const packIngredients = () => Object.keys(deps.inventory).filter(key => deps.inventory[key] > 0 && cooking().isPantryIngredient(key));

  function configure(changes) {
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
      <p style="opacity:.75">Sit at a table during a meal's hour and ${esc(name)} serves you. One dish feeds everyone: you get its food effects, and family get work points equal to its potluck score. If you miss it, eat the leftovers at the pot.</p>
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
    deps = injected || {};
    window.HearthMealPot?.init?.({
      hearths, savedId: savedHearthId, color: deps.potColor, markOutline: deps.markOutline,
      saveId: id => { configure({ hearthId: id }); savedHearth = { at: Date.now(), id }; deps.saveNow?.(); },
    });
    window.RuntimeFrameScheduler?.register?.('family-meals', tick, { everyMs: 500, owner: 'FamilyMeals', description: 'Serves household members who sit down at a table during a meal hour.' });
  }

  window.FamilyMeals = {
    MEALS, init, onClockHour, tick, serve, targetFor, maybeAsk, leftovers, eatLeftovers, pantryStock, takeFromPantry, ensurePot, interactableFor, hearthInteractable, transfer, configure, open, close,
    snapshot: () => ({ ...read().state, pantry: read().pantry, pot: read().pot, debug: { ...debug } }),
  };
})();
