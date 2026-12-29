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
    // Same ID on every rejoin; world.id supplies its outer save scope.
    return member.residence ||= {
      id: 'home:' + id,
      kind: role === 'owner' ? 'farmhouse' : 'cabin',
      placement: role === 'owner' ? 'placed' : 'pending',
    };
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
    ensureResidence, joinVisitor, acceptFarmhand, farmLayoutKey, hasPlacedCabin, canLeave, revokeFarmhand, reservedNpcIds, otherHouseholds });
})();
