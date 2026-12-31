// Newborn parenting policy for the existing RomanceFamily and shared FamilyBabyBurdens runtime.
// Kept separate from family life-cycle, NPC schedule and Shattercasks physics implementations.
(() => {
  'use strict';
  if (window.FamilyBabyCare) return;
  const lastDecision = new Map(); // Baby ID -> latest care plan for mobile debugging, not an animation tick.

  const residentCarries = new Map(); // Child ID -> visible, disposable care copy; saved household records stay read-only.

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
    return household?.romance?.family?.children?.find(c => c?.id && c.otherParentId === rec?.id && isNewborn(c, ctx)
      && !c.carryBy && !c.followPlayer && !window.NpcFollowing?.isCompanion?.(c.id));
  }
  function residentBasket(child, homeId, H) {
    return (H.deps()?.getInteriorFurniture?.(homeId) || []).find(obj => obj.id === child.basketId && obj.key === 'babyBasket');
  }

  // Logical nursery schedule for another resident, sharing the physical care policy below.
  function offlineSpouseTarget(rec, household, hour) {
    if (!rec?.id || !household || !careShift(hour).stayHome) return null;
    const ctx = context();
    const child = residentNewborn(rec, household, ctx);
    if (!child) return null;
    const H = ctx.helpers, homeId = household.homeId;
    const basket = residentBasket(child, homeId, H);
    const anchor = basket ? { area:'interior', c:basket.col, r:basket.row } : H.bedSpot(homeId);
    return anchor ? { area:anchor.area, c:anchor.c, r:anchor.r, stationId:'spouse_newborn_care', activity:'caring for the baby',
      wanderMode:'radius', wanderRadiusTiles:1 } : null;
  }

  function releaseResident(id, basket = null) {
    const live = residentCarries.get(id); // Never discard another household's registered player burden.
    if (!live) return;
    if (basket) window.FamilyBabyBurdens?.returnToBasket?.(live.child, basket, true);
    window.FamilyBabyBurdens?.discardResident?.(id);
    residentCarries.delete(id);
  }

  // Called by the existing family lifecycle even in a visitor session. Only
  // the observed nursery can create an attachment; no saved-state mutation,
  // off-map rig build, custody change, extra frame loop or storage write.
  function tickInactive() {
    const ctx = context(), H = ctx?.helpers, D = H?.deps?.();
    const api = window.FamilyBabyBurdens;
    const player = D?.getPlayerTilePosition?.();
    const observed = D?.getCurrentArea?.() === 'interior' && player && D.isAreaSettled?.() !== false
      && window.__hobunjiGameStarted !== false && D.homeAtInteriorCell;
    if (!observed || !api) {
      for (const id of residentCarries.keys()) releaseResident(id);
      return;
    }
    const homeId = D.homeAtInteriorCell(Math.floor(player.x), Math.floor(player.z)) ?? null;
    const inHome = walker => {
      const pos = walker?.root?.position;
      return walker?.area === 'interior' && pos && walker.root.parent
        && D.homeAtInteriorCell(Math.floor(pos.x), Math.floor(pos.z)) === homeId;
    };
    const hour = H.clockHour(), slot = Math.floor(H.hourStamp() * 2);
    const retained = new Set(); // Only actually attached children survive this lifecycle tick.
    for (const household of window.FarmAccess?.otherHouseholds?.() || []) {
      if (household.homeId !== homeId || (homeId && !window.HousePieces?.cabinForHome?.(homeId))) continue;
      const spouseId = household.romance?.spouse?.npcId;
      if (!spouseId || spouseId === ctx.romance?.getSpouse?.()?.npcId) continue;
      const parent = H.findWalker(spouseId);
      if (!inHome(parent)) continue;
      const child = residentNewborn(parent.rec, household, ctx);
      if (!child || ctx.family?.children?.some(c => c.id === child.id)) continue;
      const baby = ctx.walkerFor(child), basket = residentBasket(child, homeId, H);
      if (!inHome(baby) || !basket || D.homeAtInteriorCell(basket.col, basket.row) !== homeId) continue;
      const old = residentCarries.get(child.id);
      if (old && (old.characterId !== household.characterId || old.homeId !== homeId || old.baby !== baby || old.parent !== parent
        || old.babyRoot !== baby.root || old.parentRoot !== parent.root)) releaseResident(child.id);
      const pregnancy = household.romance.family?.pregnancy;
      const egg = pregnancy?.announced && !pregnancy.born && /_egg$/.test(pregnancy.kind || '');
      const reserved = egg || window.FamilyMeals?.inactiveTargetFor?.(parent.rec, household)
        || window.FamilyAgenda?.weeklyEvent?.(parent.rec, household);
      const holding = careShift(hour).stayHome && !reserved && H.hashInt(child.id + ':' + slot + ':holding-break') % 4 !== 0;
      if (!holding) { releaseResident(child.id, basket); continue; }
      let live = residentCarries.get(child.id);
      if (!live) {
        const dx = parent.root.position.x - baby.root.position.x, dz = parent.root.position.z - baby.root.position.z;
        if (Math.hypot(dx, dz) > 2.4) continue;
        live = { child: { ...child }, characterId: household.characterId, homeId, baby, parent,
          babyRoot: baby.root, parentRoot: parent.root }; // Runtime copy only, discarded when observation ends.
      }
      if (api.spouseCarry?.(live.child, baby, parent, 'arms', null, true)) {
        residentCarries.set(child.id, live);
        retained.add(child.id);
      } else api.discardResident?.(child.id); // Failed rig/pickup cannot strand any partially created proxy.
    }
    for (const id of residentCarries.keys()) if (!retained.has(id)) releaseResident(id);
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

  function clear() { for (const id of residentCarries.keys()) releaseResident(id); lastDecision.clear(); }
  window.FamilyBabyCare = Object.freeze({
    tick, tickInactive, spouseTarget, offlineSpouseTarget, commandOptionsFor, planFor, clear,
    snapshot: () => [...[...lastDecision].map(([id, value]) => ({ id, ...value })),
      ...[...residentCarries].map(([id, live]) => ({ id, pose:live.child.carryPose, homeId:live.homeId, residentOnly:true }))],
  });
})();
