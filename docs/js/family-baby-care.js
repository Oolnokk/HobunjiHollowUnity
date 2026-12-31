// Newborn parenting policy for the existing RomanceFamily and shared FamilyBabyBurdens runtime.
// Kept separate from family life-cycle, NPC schedule and Shattercasks physics implementations.
(() => {
  'use strict';
  if (window.FamilyBabyCare) return;
  const lastDecision = new Map(); // Baby ID -> latest care plan for mobile debugging, not an animation tick.

  const residentCarries = new Map(); // Child ID -> visible, disposable care copy; saved household records stay read-only.
  const residentTrips = new Map(); // Child ID -> logical nursery-to-farm or leisure trip; no rig references or durable custody writes.

  function context() { return window.RomanceFamily?.careContext?.() || null; }
  function isNewborn(child, ctx) { return ctx?.phaseOf?.(child) === 'basket'; }

  function careShift(hour) {
    return { sleeping: hour >= 22 || hour < 7, stayHome: hour >= 7 && hour < 22 && (hour < 8 || hour >= 18) };
  }
  function planFor(child, ctx = context()) {
    const H = ctx?.helpers, R = ctx?.romance; // Existing family clock/romance API remains the only schedule authority.
    const spouse = R?.getSpouse?.();
    if (!isNewborn(child, ctx) || window.FamilyMeals?.tableCareFor?.(child.id) || !spouse || spouse.npcId !== child.otherParentId
        || child.carryBy === 'player' || child.followPlayer || R.isOnDateWith?.(spouse.npcId)
        || R.activeSpouseOuting?.()?.npcId === spouse.npcId) return null;
    const walker = H?.findWalker?.(spouse.npcId); // Physical caregiver for same-area pickup and attachment.
    if (!walker?.root) return null;
    const hour = H.clockHour(); // 22–07 sleep, 08–18 ordinary job block, other hours at home.
    const { sleeping, stayHome } = careShift(hour);
    const farmwork = !!window.NpcFarmPlots?.targetFor?.(walker.rec, { familyOnly: true }); // Only unfinished, affordable family work stows the baby on the back; once done, it is back in arms.
    const slot = Math.floor(H.hourStamp() * 2); // Half-hour holds feel natural without any per-frame random rerolls.
    const takingBreak = H.hashInt(child.id + ':' + slot + ':holding-break') % 4 === 0;
    const pose = farmwork ? 'back' : !sleeping && !takingBreak ? 'arms' : null;
    return { child, spouse: walker, hour, farmwork, sleeping, slot,
      pose, stayHome }; // Off-schedule hours are spent with the baby.
  }

  function tick() {
    const ctx = context();
    if (!ctx?.family?.children) return;
    for (const child of ctx.family.children) {
      const plan = planFor(child, ctx);
      if (!plan) continue;
      lastDecision.set(child.id, { pose: plan.pose || 'basket', hour: plan.hour, farmwork: plan.farmwork, stayHome: plan.stayHome });
      const parent = plan.spouse, baby = ctx.walkerFor(child);
      if (plan.pose) {
        if (!baby?.root) continue; // Unloaded infants retain their family record; don't summon an off-map clone.
        if (child.carryBy !== 'spouse') {
          if (parent.area !== baby.area) continue; // Retrieve an infant from their saved safe landing spot, not only from the farmhouse.
          const dx = parent.root.position.x - baby.root.position.x;
          const dz = parent.root.position.z - baby.root.position.z;
          if (Math.hypot(dx, dz) > 2.4) continue; // The parent walks up to the basket before picking up.
        }
        window.FamilyBabyBurdens?.spouseCarry?.(child, baby, parent, plan.pose, ctx.persist);
      } else if (child.carryBy === 'spouse' && parent.area === 'interior') {
        window.FamilyBabyBurdens?.returnToBasket?.(child, ctx.basketObject(child)); // Pass the actual furniture coordinates so the real infant is seated in the cup.
      }
    }
  }

  function spouseTarget(rec, extras = {}) {
    const ctx = context();
    if (!ctx || !rec?.id) return null;
    const child = ctx.family.children.find(c => c.otherParentId === rec.id && isNewborn(c, ctx) && c.carryBy !== 'player');
    if (!child) return null; // When the player holds/stows the baby, the spouse behaves completely normally.
    const plan = planFor(child, ctx);
    if (!plan) return null;
    const needPickup = !!plan.pose && child.carryBy !== 'spouse';
    const needReturnHome = plan.sleeping && child.carryBy === 'spouse';
    if (!plan.stayHome && !needPickup && !needReturnHome) return null; // Farmwork and authored shifts keep their normal destinations.
    const landing = needPickup && child.carrySpot && window.FamilyBabyBurdens?.isAllowedArea?.(child.carrySpot.area)
      ? child.carrySpot : null; // A put-down infant may be resting in the farm or town, not in the empty cup.
    const basket = ctx.basketObject(child);
    const anchor = landing ? { area: landing.area, c: landing.c, r: landing.r }
      : basket ? { area: 'interior', c: basket.col, r: basket.row }
      : (extras.bedSpot || ctx.helpers.bedSpot)?.();
    if (!anchor) return null;
    return { ...anchor, stationId: 'spouse_newborn_care',
      activity: child.carryBy === 'spouse' ? 'caring for the baby' : 'staying close to the baby',
      wanderMode: 'radius', wanderRadiusTiles: 1 };
  }

  function residentNewborn(rec, household, ctx) {
    const children = household?.romance?.family?.children; // Legacy saves may have malformed roster entries.
    return Array.isArray(children) ? children.find(c => c?.id && c.otherParentId === rec?.id && isNewborn(c, ctx)
      && !c.carryBy && !c.followPlayer && !window.NpcFollowing?.isCompanion?.(c.id)) : null;
  }
  function residentBasket(child, homeId, D) {
    return (D.getInteriorFurniture?.(homeId) || []).find(obj => obj.id === child.basketId && obj.key === 'babyBasket');
  }

  function canResidentOuting(household) {
    const ctx = context(), D = ctx?.helpers?.deps?.(), homeId = household?.homeId;
    const children = household?.romance?.family?.children; // Count only real saved children, including malformed legacy rosters safely.
    const newborns = Array.isArray(children) ? children.filter(child => child?.id && isNewborn(child, ctx)) : [];
    const child = residentNewborn({ id:household?.romance?.spouse?.npcId }, household, ctx);
    if (!D || newborns.length !== 1 || !child || ctx.family?.children?.some(c => c.id === child.id)) return false;
    const basket = residentBasket(child, homeId, D);
    return !!basket && D.homeAtInteriorCell?.(basket.col, basket.row) === homeId;
  }

  function residentCarrierSpot(parent, homeId, D, outingTrip = false) {
    const pos = parent?.root?.position; // Actual carrier position, never the chore's destination.
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.z)) return null;
    const c = Math.floor(pos.x), r = Math.floor(pos.z), area = parent.area;
    if (area === 'farm' || (outingTrip && window.FamilyAgenda?.isResidentOutingArea?.(area)) || (area === 'interior' && D?.homeAtInteriorCell?.(c, r) === homeId))
      return { area, c, r };
    return null;
  }
  function observedSpot(spot, homeId, D) {
    if (!spot || D?.getCurrentArea?.() !== spot.area || D.isAreaSettled?.() === false
        || window.__hobunjiGameStarted === false) return false;
    if (spot.area !== 'interior') return true;
    const player = D.getPlayerTilePosition?.();
    return !!player && D.homeAtInteriorCell?.(Math.floor(player.x), Math.floor(player.z)) === homeId;
  }
  function tripFor(child, household) {
    const trip = residentTrips.get(child.id); // Membership and home identity survive roster object replacements.
    return trip?.characterId === household.characterId && trip.homeId === household.homeId ? trip : null;
  }
  function residentPlan(rec, household, hour, ctx = context(), reservedOverride) {
    const H = ctx?.helpers, D = H?.deps?.(), homeId = household?.homeId;
    if (!rec?.id || !H || !D || (homeId && !window.HousePieces?.cabinForHome?.(homeId))
        || rec.id === ctx.romance?.getSpouse?.()?.npcId) return null;
    const child = residentNewborn(rec, household, ctx);
    if (!child || ctx.family?.children?.some(c => c.id === child.id)) return null;
    const fixture = residentBasket(child, homeId, D);
    const basket = fixture && D.homeAtInteriorCell?.(fixture.col, fixture.row) === homeId ? fixture : null;
    const parent = H.findWalker(rec.id);
    const record = parent?.rec || rec; // Use the real NPC identity when it is resident in the scheduler.
    const shift = careShift(hour), pregnancy = household.romance.family?.pregnancy;
    const egg = pregnancy?.announced && !pregnancy.born && /_egg$/.test(pregnancy.kind || '');
    const reserved = reservedOverride ?? !!(egg || window.FamilyMeals?.inactiveTargetFor?.(record, household)
      || window.FamilyAgenda?.weeklyEvent?.(record, household));
    // Only the committed, unfinished paid farm job can take a newborn onto the farm.
    // An ordinary village shift is not a childcare trip.
    const work = !!basket && !reserved && !shift.sleeping && !shift.stayHome && household.lastInactiveTask?.worker === rec.id
      && !!window.NpcFarmPlots?.inactiveTargetFor?.(record, household);
    const trip = basket ? tripFor(child, household) : null;
    const outing = basket && !reserved && !work && shift.stayHome && hour >= 19 && hour < 20
      ? window.FamilyAgenda?.residentOuting?.(household) : null; // Same deterministic evening visit used by older children.
    const kind = work ? 'work' : outing ? 'outing' : null; // An existing trip must finish before a different kind starts.
    const continuing = !!trip && trip.kind === kind;
    const spot = residentCarrierSpot(parent, homeId, D, trip?.kind === 'outing');
    const fallback = basket ? null : H.bedSpot(homeId); // Preserve nursery rest when durable fixture reconciliation is pending.
    const anchor = basket ? { area:'interior', c:basket.col, r:basket.row }
      : fallback ? { area:fallback.area, c:fallback.c, r:fallback.r } : null;
    const holding = shift.stayHome && !reserved && H.hashInt(child.id + ':' + Math.floor(H.hourStamp() * 2) + ':holding-break') % 4 !== 0;
    return { child, basket, parent, spot, anchor, trip, work, outing, kind, continuing, holding, reserved, shift, homeId, D };
  }

  // The same nursery trip plan drives both actors. Fetch at the real
  // nursery before leaving, even if the parent is already on the farm.
  // Offscreen pickup is logical; return before a meal, event or sleep.
  function offlineSpouseTarget(rec, household, hour, reserved) {
    const ctx = context(), plan = residentPlan(rec, household, hour, ctx, reserved);
    if (!plan?.anchor) return null;
    const { trip, kind, continuing, outing, anchor, shift, D, homeId } = plan;
    const returning = trip && !continuing;
    const fetching = kind && !trip;
    if (continuing && outing) { // Keep the existing in-arms hold at the authored visit station, standing.
      // An inn visit is authored on a stool, which nobody can stand on: without open floor
      // beside it the parent has no route and waits at the door for the whole visit.
      const floor = outing.furnitureId || outing.pose === 'sit' ? ctx.helpers.nearestWalkable?.(outing.area, outing.c, outing.r, 2) : null;
      return { ...outing, ...(floor ? { c:floor.c, r:floor.r } : {}), pose:'stand' };
    }
    if (continuing) return null; // Ordinary farmwork owns the route after pickup.
    if (!returning && !fetching && (!shift.stayHome || plan.reserved)) return null;
    const adjacent = (returning || fetching) && ctx.helpers.nearestWalkable?.('interior', anchor.c, anchor.r, 1);
    const destination = adjacent && D.homeAtInteriorCell?.(adjacent.c, adjacent.r) === homeId
      ? { ...anchor, c:adjacent.c, r:adjacent.r } : anchor; // Use the ordinary collision-aware stand tile by the actual cup.
    return { ...destination, stationId:'spouse_newborn_care', activity:returning ? 'bringing the baby home' : fetching ? (kind === 'outing' ? 'getting the baby ready for an outing' : 'getting the baby ready for work') : 'caring for the baby',
      wanderMode:'radius', wanderRadiusTiles: returning || fetching ? 0 : 1 };
  }

  function offlineChildTarget(child, household, hour) {
    const spouse = household?.romance?.spouse?.npcId;
    if (!spouse || child.otherParentId !== spouse || !tripFor(child, household)) return null;
    const plan = residentPlan({ id:spouse }, household, hour);
    if (plan?.child.id !== child.id || !plan.spot || !plan.trip) return null;
    // This is a placement for the hidden source rig, not independent walking.
    return { ...plan.spot, residentCarry:true, activity:plan.continuing ? (plan.work ? 'riding on a parent’s back' : 'out with a parent') : 'being carried home' };
  }

  function releaseResident(id, basket = null) {
    const live = residentCarries.get(id); // Never discard another household's registered player burden.
    if (!live) return;
    if (basket) window.FamilyBabyBurdens?.returnToBasket?.(live.child, basket, true);
    window.FamilyBabyBurdens?.discardResident?.(id);
    residentCarries.delete(id);
  }
  function nearBasket(parent, basket) {
    const pos = parent?.root?.position;
    return !!pos && Math.hypot(pos.x - (basket.col + .5), pos.z - (basket.row + .5)) <= 2.4;
  }

  // The normal family lifecycle owns trip decisions; only settled, observed
  // carrier/baby pairs can allocate the original disposable visual attachment.
  function tickInactive() {
    const ctx = context(), H = ctx?.helpers, D = H?.deps?.(), api = window.FamilyBabyBurdens;
    if (!H || !D || !api) { clearResident(); return; }
    const households = window.FarmAccess?.otherHouseholds?.() || [];
    if (!households.length) { clearResident(); return; }
    const hour = H.clockHour(), shift = careShift(hour), nurseryObserved = D.getCurrentArea?.() === 'interior' && shift.stayHome;
    const outingWindow = hour >= 19 && hour < 20; // Avoid scanning nursery fixtures during ordinary town schedules.
    const retained = new Set(), trips = new Set(); // One bounded logical trip and at most one observed proxy per child.
    for (const household of households) {
      const spouseId = household.romance?.spouse?.npcId;
      if (!spouseId) continue;
      // Most ticks outside a nursery have no infant work, no live
      // attachment and no trip to reconcile: skip furniture/actor lookups.
      if (!nurseryObserved && !outingWindow && !residentCarries.size && !residentTrips.size
          && (shift.stayHome || shift.sleeping || household.lastInactiveTask?.worker !== spouseId)) continue;
      const plan = residentPlan({ id:spouseId }, household, hour, ctx);
      if (!plan?.basket) continue;
      const { child, basket, parent, spot, homeId, kind, continuing, work, holding } = plan;
      let trip = plan.trip;
      if (!spot) { if (trip) trips.add(child.id); continue; } // Preserve logical custody through an unloaded carrier transition.
      if (trip && !continuing && spot.area === 'interior' && nearBasket(parent, basket) && D.isAreaSettled?.() !== false) {
        if (!holding) releaseResident(child.id, basket);
        residentTrips.delete(child.id); trip = null; // Off-duty care can keep the existing arms attachment without rebuilding it.
      }
      if (!trip && kind && spot.area === 'interior' && nearBasket(parent, basket)
          && !observedSpot(spot, homeId, D) && D.isAreaSettled?.() !== false && window.__hobunjiGameStarted !== false) {
        // Logical pickup only upon reaching the actual unobserved nursery.
        // No farm-side teleport, off-area child rig or saved custody mutation.
        trip = { characterId:household.characterId, homeId, kind };
        residentTrips.set(child.id, trip);
      }
      if (trip) trips.add(child.id);
      if (!observedSpot(spot, homeId, D) || !parent.root.parent) continue;
      const baby = ctx.walkerFor(child);
      const babySpot = residentCarrierSpot(baby, homeId, D, trip?.kind === 'outing');
      if (!baby?.root?.parent || babySpot?.area !== spot.area) continue;
      const old = residentCarries.get(child.id);
      if (old && (old.characterId !== household.characterId || old.homeId !== homeId || old.baby !== baby || old.parent !== parent
        || old.babyRoot !== baby.root || old.parentRoot !== parent.root)) releaseResident(child.id);
      const carrying = !!trip || ((kind || holding) && spot.area === 'interior');
      if (!carrying) { releaseResident(child.id, spot.area === 'interior' ? basket : null); continue; }
      let live = residentCarries.get(child.id);
      if (!live) {
        const dx = parent.root.position.x - baby.root.position.x, dz = parent.root.position.z - baby.root.position.z;
        if (!trip && Math.hypot(dx, dz) > 2.4) continue; // Observed pickup must reach the real infant.
        live = { child:{ ...child }, characterId:household.characterId, homeId, baby, parent,
          babyRoot:baby.root, parentRoot:parent.root }; // Runtime copy only.
      }
      if (api.spouseCarry?.(live.child, baby, parent, work && (!trip || continuing) ? 'back' : 'arms', null, true)) {
        residentCarries.set(child.id, live);
        retained.add(child.id);
        if (kind && !trip) {
          residentTrips.set(child.id, { characterId:household.characterId, homeId, kind });
          trips.add(child.id);
        }
      } else api.discardResident?.(child.id);
    }
    for (const id of residentCarries.keys()) if (!retained.has(id)) releaseResident(id);
    for (const id of residentTrips.keys()) if (!trips.has(id)) residentTrips.delete(id);
  }

  function clearResident() {
    for (const id of residentCarries.keys()) releaseResident(id);
    residentTrips.clear();
  }

  function commandOptionsFor(walker) {
    const ctx = context(), id = walker?.rec?.id;
    if (!ctx || !id) return [];
    const child = ctx.family.children.find(c => c.id === id && ['basket', 'toddler'].includes(ctx.phaseOf(c))); // Carry commands include toddlers, not automatic newborn care.
    if (child) return [{
      id: 'hold_baby', icon: '🍼', label: ctx.phaseOf(child) === 'toddler' ? 'Hold Toddler' : 'Hold Baby',
      run: () => {
        const ok = window.FamilyBabyBurdens?.takeIntoArms?.(child, walker, ctx.persist) === true;
        if (!ok) ctx.helpers.toast?.('You need free hands and your child nearby.', false);
        return ok;
      },
    }, ...(ctx.phaseOf(child) === 'toddler' && child.followPlayer ? [{ id: 'stop_carry_follow', icon: '👋', label: 'Go play', run: () => window.RomanceFamily?.releaseCarryFollow?.(child.id) }] : [])]; // A put-down toddler can return to their normal routine.
    const newborns = ctx.family.children.filter(c => c.otherParentId === id && ['basket', 'toddler'].includes(ctx.phaseOf(c))); // Parent handoff/stow commands use the same carryable stages.
    if (!newborns.length) return [];
    const options = []; // Extra commands share the ordinary hold-for-more action wheel.
    for (const baby of newborns) {
      if (baby.carryBy === 'spouse') options.push({
        id: 'hold_baby_' + baby.id, icon: '🍼', label: 'Ask to Hold ' + baby.name,
        run: () => window.FamilyBabyBurdens?.takeIntoArms?.(baby, ctx.walkerFor(baby), ctx.persist) === true,
      });
      else if (baby.carryBy === 'player' && window.Shattercasks?.heldBurdenInfo?.()?.id === 'family_baby_' + baby.id)
        options.push({ id: 'stow_baby_' + baby.id, icon: '🎒', label: ctx.phaseOf(baby) === 'toddler' ? 'Stow Toddler on Back' : 'Stow Baby on Back',
          run: () => window.Shattercasks?.stowOnBack?.() === true });
    }
    return options;
  }

  function clear() { clearResident(); lastDecision.clear(); }
  window.FamilyBabyCare = Object.freeze({
    tick, tickInactive, spouseTarget, canResidentOuting, hasResidentTrip: (child, household) => !!tripFor(child, household), offlineSpouseTarget, offlineChildTarget, releaseResident, commandOptionsFor, planFor, clear,
    snapshot: () => [...[...lastDecision].map(([id, value]) => ({ id, ...value })),
      ...[...residentCarries].map(([id, live]) => ({ id, pose:live.child.carryPose, homeId:live.homeId, area:live.parent.area, residentOnly:true, farmTrip:residentTrips.get(id)?.kind === 'work', outingTrip:residentTrips.get(id)?.kind === 'outing' })),
      ...[...residentTrips].filter(([id]) => !residentCarries.has(id)).map(([id, trip]) => ({ id, homeId:trip.homeId, residentOnly:true, farmTrip:trip.kind === 'work', outingTrip:trip.kind === 'outing', pose:'unobserved' }))],
  });
})();
