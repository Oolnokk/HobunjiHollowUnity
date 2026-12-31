// Persistent world membership and residence entitlement. Pure save-model owner:
// onboarding and the Farm panel use the same transitions; no networking or
// frame polling is required. Physical cabin placement is a separate concern.
(() => {
  'use strict';
  const MAX_FARMHANDS = 3; // One owner plus three resident farmhands.
  const CABIN_SCALE = Object.freeze({ x: 0.5, y: 1, z: 0.5, interior: 1 });
  const PERMISSION_KEYS = Object.freeze(['storage', 'plant', 'harvest', 'placeFurniture', 'alterFarm', 'livestock', 'wagon']);

  function grantFor(world, id) {
    return (world?.farmhands || []).find(grant => grant.characterId === id) || null;
  }
  function roleOf(world, id) {
    if (!world || !id) return 'none';
    if (world.ownerCharacterId === id) return 'owner';
    if (grantFor(world, id)) return 'farmhand';
    return world.members?.[id]?.visiting === true ? 'visitor' : 'none';
  }
  function permissions(world, id) {
    const role = roleOf(world, id);
    const grant = role === 'farmhand' ? grantFor(world, id) : null;
    return Object.fromEntries(PERMISSION_KEYS.map(key => [key, role === 'owner' || grant?.permissions?.[key] === true]));
  }
  function ensureMember(world, id, createMember) {
    world.members ||= {};
    return world.members[id] ||= createMember();
  }
  function ensureResidence(world, id, createMember) {
    const role = roleOf(world, id);
    if (role !== 'owner' && role !== 'farmhand') return null;
    const member = ensureMember(world, id, createMember);
    if (member.residence) return member.residence;
    // A placed cabin's ID belongs to the building, not permanently to the
    // character. Keep the legacy ID unless it is now vacant or reassigned.
    const used = new Set(Object.values(world.members || {}).map(entry => entry?.residence?.id));
    for (const cabin of world.vacantCabins || []) used.add(cabin.id);
    for (const retiredId of world.retiredCabinIds || []) used.add(retiredId); // Never reuse a demolished nursery or home identity.
    const base = 'home:' + id;
    let homeId = base; // Stable residence namespace for layout and furnishings.
    for (let serial = 2; used.has(homeId); serial++) homeId = base + ':' + serial;
    return member.residence = {
      id: homeId,
      kind: role === 'owner' ? 'farmhouse' : 'cabin',
      placement: role === 'owner' ? 'placed' : 'pending',
    };
  }
  // Building identity survives departure. Only metadata moves; the layout,
  // room slots, fixtures, furniture and private home namespace stay intact.
  // Called as part of the future watchhouse transaction, not ordinary Leave.
  function unassignResidence(world, id, layout) {
    if (roleOf(world, id) !== 'farmhand') return { ok: false, message: 'Not a farmhand.' };
    const member = world.members?.[id], home = member?.residence;
    if (!home) return { ok: true };
    if (home.kind !== 'cabin' || !home.id) return { ok: false, message: 'Invalid cabin entitlement.' };
    // Require an authoritative layout inspection. A pending entitlement can
    // already have a placed starter because layout owns actual construction.
    if (!layout || !Array.isArray(layout.housePieces)) return { ok: false, message: 'Cabin layout unavailable.' };
    const placed = hasPlacedCabin(world, id, layout);
    if (placed) {
      world.vacantCabins ||= [];
      if (world.vacantCabins.some(cabin => cabin.id === home.id)) return { ok: false, message: 'Cabin is already vacant.' };
      world.vacantCabins.push({ ...home, placement: 'placed' });
    } else if (home.placement === 'placed') return { ok: false, message: 'Placed cabin could not be found.' };
    delete member.residence;
    return { ok: true, vacantHomeId: placed ? home.id : null };
  }
  function vacantResidence(world, homeId) {
    if (!homeId || Object.values(world?.members || {}).some(member => member?.residence?.id === homeId)) return null;
    return (world?.vacantCabins || []).find(cabin => cabin.id === homeId && cabin.kind === 'cabin') || null;
  }
  // The layout commits the physical demolition first, with a durable receipt.
  // Retire metadata only when that receipt and the absence of every room agree.
  // Safe to apply on Play or retry after a failed metadata write.
  function reconcileCabinDemolitions(world, layout) {
    if (!world || layout?.version !== 3 || !Array.isArray(layout.housePieces) || !Array.isArray(layout.demolishedCabins)) return false;
    const retired = (world.vacantCabins || []).filter(cabin => layout.demolishedCabins.includes(cabin.id)
      && vacantResidence(world,cabin.id) && !layout.housePieces.some(piece => piece.homeId === cabin.id)).map(cabin => cabin.id);
    if (!retired.length) return false;
    world.retiredCabinIds = [...new Set([...(world.retiredCabinIds || []), ...retired])];
    world.vacantCabins = world.vacantCabins.filter(cabin => !retired.includes(cabin.id));
    return true;
  }
  function assignVacantResidence(world, id, homeId, layout) {
    if (roleOf(world, id) !== 'farmhand') return { ok: false, message: 'Only accepted farmhands can receive a cabin.' };
    const member = world.members?.[id];
    const vacant = vacantResidence(world,homeId);
    if (!member || !vacant || vacant.kind !== 'cabin') return { ok: false, message: 'Vacant cabin not found.' };
    if (!layout || layout.demolishedCabins?.includes(homeId) || !Array.isArray(layout.housePieces) || !layout.housePieces.some(piece => piece.homeId === homeId && piece.id === 'cabin:' + homeId && piece.stage === 'built')) return { ok: false, message: 'Cabin layout unavailable.' };
    if (member.residence?.placement === 'placed' || hasPlacedCabin(world, id, layout)) return { ok: false, message: 'This farmhand already has a placed cabin.' };
    member.residence = { ...vacant, placement: 'placed' }; // The original home ID retains every furnished room.
    world.vacantCabins = world.vacantCabins.filter(cabin => cabin.id !== homeId);
    return { ok: true };
  }
  function joinVisitor(world, id, createMember) {
    if (!world || !id) return false;
    if (roleOf(world, id) === 'none') ensureMember(world, id, createMember).visiting = true;
    return true;
  }
  function acceptFarmhand(world, id, changes, createMember) {
    const role = roleOf(world, id);
    if (role !== 'visitor' && role !== 'farmhand') return { ok: false, message: 'This character must visit your world first.' };
    if (world.members?.[id]?.departure?.status === 'missing') return { ok:false, message:'They must return before you can accept them again.' };
    world.farmhands ||= [];
    let grant = grantFor(world, id);
    if (!grant && world.farmhands.length >= MAX_FARMHANDS) return { ok: false, message: 'All three farmhand places are taken.' };
    if (!grant) {
      grant = { characterId: id, permissions: permissions(world, id) };
      world.farmhands.push(grant);
    }
    grant.permissions = { ...permissions(world, id) };
    for (const key of PERMISSION_KEYS) if (Object.hasOwn(changes || {}, key)) grant.permissions[key] = changes[key] === true;
    const member = ensureMember(world, id, createMember);
    member.visiting = false; // Acceptance is distinct from any farming permission.
    ensureResidence(world, id, createMember);
    return { ok: true };
  }
  // FarmEditor owns the layout itself; save-select can inspect the same key
  // on explicit leave/delete actions without loading the entire game.
  function farmLayoutKey(worldId) { return 'hobunji_farm_layout_v3' + (worldId ? ':' + worldId : ''); }
  function hasPlacedCabin(world, id, layout) {
    const homeId = world?.members?.[id]?.residence?.id;
    return !!homeId && (layout?.housePieces || []).some(piece => piece.homeId === homeId);
  }
  function canLeave(world, id, layout) {
    const member = world?.members?.[id];
    const romance = member?.romanceState;
    // Do not silently strand a spouse/child or delete an established home.
    return !member?.displacedHousehold && !hasPlacedCabin(world, id, layout) && !romance?.spouse && !romance?.engagement && !romance?.family?.children?.length
      && !(member?.residence?.kind === 'cabin' && member.residence.placement === 'placed');
  }
  function revokeFarmhand(world, id, layout) {
    if (roleOf(world, id) !== 'farmhand') return { ok: false, message: 'Not a farmhand.' };
    if (!canLeave(world, id, layout)) return { ok: false, message: 'This resident has a household or engagement. It must be resolved before removing them.' };
    world.farmhands = world.farmhands.filter(grant => grant.characterId !== id);
    const member = world.members?.[id];
    if (member) {
      member.visiting = true;
      delete member.residence;
      // Keep friendship, inventory and skills, but no active date as a visitor.
      if (member.romanceState) member.romanceState.date = null;
      for (const relation of Object.values(member.npcRelationships || {})) {
        if (relation && typeof relation === 'object' && Object.hasOwn(relation, 'romance')) relation.romance = 0;
      }
    }
    return { ok: true };
  }
  // Displacement is distinct from divorce or ordinary Leave. The detached
  // spouse/family is the single canonical record until a new home or marriage.
  function departureEligible(world, id, reason) {
    const member = world?.members?.[id], role = roleOf(world, id);
    if (!member || (reason !== 'missing' && reason !== 'evicted')) return false;
    if (role === 'farmhand') return true;
    return role === 'visitor' && reason === 'missing' && ['evicted','returned'].includes(member.departure?.status) && !!member.displacedHousehold?.spouse?.npcId;
  }
  function releaseChildWork(child) {
    // No chore or carry slot follows a child out of a farmhouse.
    child.carryBy = null; child.carryPose = null; child.carrySpot = null;
    child.followPlayer = false; child.vatId = null;
  }
  function departFarmhand(world, id, reason, layout, now, parentAppearance) {
    if (!departureEligible(world, id, reason)) return { ok:false, message:'This character cannot be declared ' + reason + '.' };
    const member = world.members[id], romance = member.romanceState;
    const old = member.departure;
    const household = member.displacedHousehold || (romance?.spouse?.npcId
      ? { spouse: romance.spouse, family: romance.family || { children: [] } } : null);
    // No child is discarded even for malformed old saves.
    if (household && household.family?.children != null && !Array.isArray(household.family.children)) return {ok:false,message:'Invalid child records; no household was changed.'};
    if (!household && (romance?.family?.children?.length || romance?.family?.pendingBaby || romance?.family?.pendingAdoption)) return { ok:false, message:'The family record needs its NPC parent before it can be displaced.' };
    let vacantHomeId = old?.vacantHomeId || null;
    if (roleOf(world,id) === 'farmhand') {
      const vacant = unassignResidence(world,id,layout);
      if (!vacant.ok) return vacant;
      vacantHomeId = vacant.vacantHomeId || vacantHomeId;
      world.farmhands = world.farmhands.filter(grant => grant.characterId !== id);
    }
    member.visiting = true;
    if (household) {
      household.family ||= {children:[]};
      household.formerHomeId ||= vacantHomeId;
      for (const child of household.family.children || []) {
        releaseChildWork(child);
        child.originalParentCharacterId ||= id; // Preserve the pre-adoption parent even when custody changes.
      }
      if (household.family.pendingBaby) household.family.pendingBaby.originalParentCharacterId ||= id;
      household.family.farmChores = { livestock:'', processing:{} };
      const plan = household.family.pregnancy;
      if (plan && !plan.born && !household.family.pendingAdoption && !household.family.pendingBaby) {
        if (plan.announced && /^spouse_/.test(plan.kind || '')) {
          // An established NPC pregnancy/egg progresses in town with the
          // original biological parent's identity, even after remarriage.
          plan.townPregnancy = true;
          plan.originalParentCharacterId ||= id;
          plan.biologicalPlayerAppearance ||= parentAppearance || null;
        } else if (!Number.isFinite(plan.pausedAtRawDay) && Number.isFinite(now)) {
          plan.pausedAtRawDay = Math.floor((now - 6) / 24);
        }
      }
      member.displacedHousehold = household;
    }
    if (romance) {
      // Only a marriage survives this procedure, not an unfinished courtship.
      romance.spouse = null; romance.engagement = null; romance.family = null;
      if (!settleExpiredDate(romance, now)) romance.date = null;
      romance.outing = null; romance.kissBuff = null;
    }
    member.departure = {
      status:reason, serial:(Number.isSafeInteger(old?.serial) ? old.serial : 0) + 1,
      declaredHour:Number.isFinite(now) ? now : null, vacantHomeId,
      spouseId:household?.spouse?.npcId || null,
      childIds:(household?.family?.children || []).map(child => child.id),
      remarriedTo:null, reunion:null,
    };
    return { ok:true, vacantHomeId, message:reason === 'missing' ? 'The missing-person report has been filed.' : 'The household has been evicted.' };
  }
  function returnMissing(world, id, now) {
    const member = world?.members?.[id], record = member?.departure;
    if (record?.status !== 'missing') return false;
    record.status = 'returned';
    member.visiting = true; // Never reinstate a grant at Play.
    record.reunion = { serial:record.serial, spouseId:record.spouseId, childIds:[...(record.childIds || [])], movedOn:!!record.remarriedTo, returnedHour:Number.isFinite(now) ? now : null };
    // The spouse remains married until another wedding is actually saved.
    // Revoke any intervening dates/engagements, not an intervening marriage.
    const spouseId = member.displacedHousehold?.spouse?.npcId;
    if (spouseId && !record.remarriedTo) {
      for (const [otherId, other] of Object.entries(world.members)) {
        if (otherId === id) continue;
        const love = other?.romanceState;
        if (love?.date?.npcId === spouseId) {
          if (!settleExpiredDate(love,now)) love.date = null;
        }
        if (love?.engagement?.npcId === spouseId) love.engagement = null;
      }
    }
    return true;
  }
  function displacedHouseholds(world) {
    const list = []; // Includes a returning visitor's own family but never a simulated player.
    for (const [characterId, member] of Object.entries(world?.members || {})) {
      const romance = member?.displacedHousehold;
      if (romance?.spouse?.npcId) list.push({ characterId, homeId:null, displaced:true, status:member.departure?.status, romance });
    }
    return list;
  }
  function resetChildNursery(child,fromHomeId,toHomeId) {
    releaseChildWork(child);
    if (fromHomeId && fromHomeId === toHomeId && child.basketId) return; // Reassigned original cabin still contains the same basket.
    // The previous basket remains a furnishing of that cabin. A fresh
    // nursery ID is allocated by the new household instead of reusing it.
    child.basketId = null;
    child.needsHouseholdNursery = true;
  }
  function resumePausedPlan(family, now) {
    const plan = family?.pregnancy;
    if (!Number.isFinite(plan?.pausedAtRawDay) || !Number.isFinite(now)) return;
    const shift = Math.max(0, Math.floor((now - 6) / 24) - plan.pausedAtRawDay);
    for (const key of ['announceRawDay','dueRawDay','nextDreamRawDay']) if (Number.isFinite(plan[key])) plan[key] += shift;
    delete plan.pausedAtRawDay;
  }
  function rehouseDisplaced(world,id,layout,now) {
    const member = world?.members?.[id], family = member?.displacedHousehold;
    if (roleOf(world,id) !== 'farmhand' || !family || !['returned','evicted'].includes(member.departure?.status)) return false;
    const homeId = member.residence?.id;
    if (!homeId || !layout?.housePieces?.some(piece => piece.homeId === homeId && piece.id === 'cabin:' + homeId && piece.stage === 'built')) return false;
    member.romanceState ||= {};
    const romance = member.romanceState;
    if (romance.spouse || romance.engagement || romance.family?.children?.length) return false; // Fail closed on legacy inconsistent data.
    for (const child of family.family?.children || []) resetChildNursery(child,family.formerHomeId,homeId);
    resumePausedPlan(family.family,now);
    romance.spouse = family.spouse; romance.family = family.family;
    delete member.displacedHousehold;
    member.departure.status = 'rehoused';
    return true;
  }
  function stageRemarriage(world,id,npcId,now) {
    const member = world?.members?.[id], romance = member?.romanceState;
    if (!['owner','farmhand'].includes(roleOf(world,id)) || romance?.spouse?.npcId !== npcId) return { ok:false, message:'Marriage is not established.' };
    const sources = displacedHouseholds(world).filter(entry => entry.characterId !== id && entry.romance.spouse.npcId === npcId);
    if (!sources.length) return { ok:true, changed:false };
    if (sources.length !== 1 || sources[0].status !== 'missing') return { ok:false, message:'This spouse is still committed.' };
    const source = sources[0], previous = world.members[source.characterId], displaced = source.romance.family || { children:[] };
    const incoming = displaced.children || [];
    const existing = romance.family?.children || [];
    if (existing.some(child => incoming.some(entry => entry.id === child.id))) return { ok:false, message:'Duplicate child identity; marriage was not saved.' };
    // The spouse's existing children travel as the same records, with their
    // original appearance, name, birth day, parentage, skills and identity.
    const newHomeId = roleOf(world,id) === 'owner' ? null : member.residence?.id;
    for (const child of incoming) {
      resetChildNursery(child,source.romance.formerHomeId,newHomeId);
      child.adoptedByCharacterIds = [...new Set([...(child.adoptedByCharacterIds || []), id])];
    }
    const plan = displaced.pregnancy;
    if (displaced.pendingBaby) displaced.pendingBaby.adoptedByCharacterIds = [...new Set([...(displaced.pendingBaby.adoptedByCharacterIds || []),id])];
    if (plan?.townPregnancy && !plan.born) plan.adoptedByCharacterIds = [...new Set([...(plan.adoptedByCharacterIds || []),id])];
    if (plan && !plan.born && (/^player_/.test(plan.kind || '') || (!plan.announced && plan.kind !== 'adoption'))) {
      // A player-carried pregnancy cannot move to a different player. Retain
      // the paused plan in the biological parent's record, not the new spouse.
      previous.pausedFamilyPlan = plan;
      displaced.pregnancy = null;
    }
    resumePausedPlan(displaced,now);
    romance.family = { ...displaced, children:[...existing,...incoming] };
    previous.departure.remarriedTo = id;
    previous.departure.childIds = incoming.map(child => child.id);
    delete previous.displacedHousehold;
    return { ok:true, changed:true, family:romance.family, previousCharacterId:source.characterId };
  }
  // Read-only logical household roster. Do not synthesize a second family
  // save; each member's existing romanceState remains its authority.
  function otherHouseholds(world, characterId) {
    const result = [];
    for (const [id, member] of Object.entries(world?.members || {})) {
      if (id === characterId) continue;
      const role = roleOf(world, id);
      const romance = member?.romanceState;
      if ((role !== 'owner' && role !== 'farmhand') || !romance) continue;
      const homeId = role === 'owner' ? null : member.residence?.id;
      if (role === 'farmhand' && !homeId) continue;
      if (romance.spouse?.npcId || (Array.isArray(romance.family?.children) && romance.family.children.length)) result.push({ characterId: id, homeId, romance });
    }
    return result;
  }
  // Dates reserve the NPC only until their actual four-hour deadline. Old
  // saves used the civil hour, which wraps at midnight before the raw day.
  function absoluteHour() {
    const clock = window.CalendarSystem;
    const absolute = clock?.getAbsoluteGameHour?.();
    if (Number.isFinite(absolute)) return absolute;
    const day = clock?.getRawDay?.() ?? clock?.timeDebugSnapshot?.()?.rawDay;
    const hour = clock?.getHour?.();
    return Number.isFinite(day) && Number.isFinite(hour)
      ? day * 24 + hour + (hour < 6 ? 24 : 0) : NaN;
  }
  function legacyDateHour(stamp) {
    return Number.isFinite(stamp) && stamp % 24 < 6 ? stamp + 24 : stamp;
  }
  function dateDeadline(date) {
    if (!date?.npcId || !Number.isFinite(date.startHour) || !Number.isFinite(date.endHour) || date.endHour <= date.startHour) return NaN;
    return date.clock === 'absolute' ? date.endHour : legacyDateHour(date.startHour) + (date.endHour - date.startHour);
  }
  function migrateDateClock(date) {
    const end = dateDeadline(date);
    if (!Number.isFinite(end)) return false;
    if (date.clock !== 'absolute') {
      date.startHour = legacyDateHour(date.startHour);
      date.endHour = end;
      date.likeLastHour = Object.fromEntries(Object.entries(date.likeLastHour || {}).map(([key, hour]) => [key, legacyDateHour(hour)]));
      date.clock = 'absolute';
    }
    return true;
  }
  function settleExpiredDate(romance, now) {
    const date = romance?.date, deadline = dateDeadline(date);
    if (!Number.isFinite(now) || !Number.isFinite(deadline) || now < deadline) return false;
    // An absent character has no following NPC, position or simulated date
    // activities. Count the finished date once, without inventing rewards.
    romance.dateCounts ||= {};
    const count = Number(romance.dateCounts[date.npcId]);
    romance.dateCounts[date.npcId] = (Number.isFinite(count) ? count : 0) + 1;
    romance.date = null;
    return true;
  }
  function inactiveDateDeadlines(world, characterId) {
    const deadlines = new Map(); // NPC hold and next expiry share this small roster index.
    let next = Infinity;
    for (const [id, member] of Object.entries(world?.members || {})) {
      if (id === characterId) continue;
      const role = roleOf(world, id);
      if (role !== 'owner' && role !== 'farmhand') continue;
      const date = member?.romanceState?.date, deadline = dateDeadline(date);
      if (!Number.isFinite(deadline)) continue;
      deadlines.set(date.npcId, Math.max(deadlines.get(date.npcId) ?? -Infinity, deadline));
      next = Math.min(next, deadline);
    }
    return { deadlines, next };
  }
  function stageInactiveDates(world, characterId, now) {
    const changes = []; // Detached save transaction returns only actual expirations.
    for (const [id, member] of Object.entries(world?.members || {})) {
      if (id === characterId) continue;
      const role = roleOf(world, id);
      if (role !== 'owner' && role !== 'farmhand') continue;
      if (settleExpiredDate(member?.romanceState, now)) changes.push(id);
    }
    return changes;
  }
  function reservedNpcIds(world, characterId) {
    // Existing engagements/spouses are canonical even if their character is
    // not loaded. Preserve legacy reservations rather than choosing a winner.
    const ids = new Set(); // Cached by FarmAccess for command wheel previews.
    for (const [id, member] of Object.entries(world?.members || {})) {
      if (id === characterId) continue;
      const { engagement, spouse } = member?.romanceState || {};
      if (engagement?.npcId) ids.add(engagement.npcId);
      if (spouse?.npcId) ids.add(spouse.npcId);
      const displaced = member?.displacedHousehold?.spouse?.npcId;
      if (displaced && member.departure?.status !== 'missing') ids.add(displaced);
    }
    return ids;
  }

  window.FarmMembership = Object.freeze({ MAX_FARMHANDS, CABIN_SCALE, roleOf, grantFor, permissions,
    ensureResidence, unassignResidence, assignVacantResidence, vacantResidence, reconcileCabinDemolitions, joinVisitor, acceptFarmhand, farmLayoutKey, hasPlacedCabin, canLeave, revokeFarmhand, reservedNpcIds, otherHouseholds,
    absoluteHour, dateDeadline, migrateDateClock, settleExpiredDate, inactiveDateDeadlines, stageInactiveDates,
    departureEligible, departFarmhand, returnMissing, displacedHouseholds, rehouseDisplaced, stageRemarriage });
})();
