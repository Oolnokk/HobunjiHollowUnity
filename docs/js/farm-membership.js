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
  function assignVacantResidence(world, id, homeId, layout) {
    if (roleOf(world, id) !== 'farmhand') return { ok: false, message: 'Only accepted farmhands can receive a cabin.' };
    const member = world.members?.[id];
    const vacant = (world.vacantCabins || []).find(cabin => cabin.id === homeId);
    if (!member || !vacant || vacant.kind !== 'cabin') return { ok: false, message: 'Vacant cabin not found.' };
    if (!layout || !Array.isArray(layout.housePieces) || !layout.housePieces.some(piece => piece.homeId === homeId && piece.id === 'cabin:' + homeId && piece.stage === 'built')) return { ok: false, message: 'Cabin layout unavailable.' };
    if (member.residence?.placement === 'placed' || hasPlacedCabin(world, id, layout)) return { ok: false, message: 'This farmhand already has a placed cabin.' };
    if (Object.values(world.members).some(entry => entry?.residence?.id === homeId)) return { ok: false, message: 'Cabin is already assigned.' };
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
    return !hasPlacedCabin(world, id, layout) && !romance?.spouse && !romance?.engagement && !romance?.family?.children?.length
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
    }
    return ids;
  }

  window.FarmMembership = Object.freeze({ MAX_FARMHANDS, CABIN_SCALE, roleOf, grantFor, permissions,
    ensureResidence, unassignResidence, assignVacantResidence, joinVisitor, acceptFarmhand, farmLayoutKey, hasPlacedCabin, canLeave, revokeFarmhand, reservedNpcIds, otherHouseholds,
    absoluteHour, dateDeadline, migrateDateClock, settleExpiredDate, inactiveDateDeadlines, stageInactiveDates });
})();
