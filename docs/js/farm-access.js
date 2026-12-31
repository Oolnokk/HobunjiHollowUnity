// Farm name, ownership, and farmhand permissions (moved out of game.js).
//
// World data (non-gear inventory, NPC relationships, quest progress) stays
// behind in the world's per-character member record rather than following
// the character between worlds — the opposite of gear, skills, and stats,
// which live on the character record and always travel with them.
// isWorldOwner/membershipRole/farmhandPermissions are decided once at save-select time
// (onboarding.js) and carried on the session's player data; a real
// farmhand's grants only change between sessions until networking exists to
// push a live update.
//
// The farm name reuses world.label, the same field set at world creation in
// onboarding.js. Every write goes straight to the hobunjiSaveMeta record, the
// same pattern game.js's saveGearInventory uses.
//
// game.js calls init(deps) once and keeps local aliases of the exports.
(() => {
  'use strict';
  if (window.FarmAccess) return;

  const SAVE_META_KEY = 'hobunjiSaveMeta';
  const DEFAULT_FARM_NAME = 'Hobunji Hollow';

  let deps = null; // { getWorldId, getPlayerData, showToast }
  let householdCache = null; // Other residents' saved households, indexed once per local-character session.
  let commitmentCache = null; // Session-local NPC reservations for repeated command-wheel eligibility checks.
  let debugFarmRoleOverride = null; // Devtools-only role simulator state (see setDebugFarmRole).

  const worldId = () => deps?.getWorldId?.() || null;
  const playerData = () => deps?.getPlayerData?.() || null;

  function readSaveMeta() {
    return JSON.parse(localStorage.getItem(SAVE_META_KEY) || 'null');
  }

  function currentWorld(meta) {
    const id = worldId();
    return (meta?.worlds || []).find(w => w.id === id) || null;
  }

  function getFarmName() {
    if (!worldId()) return playerData()?.worldLabel || DEFAULT_FARM_NAME;
    try { return currentWorld(readSaveMeta())?.label || DEFAULT_FARM_NAME; } catch { return DEFAULT_FARM_NAME; }
  }

  function setFarmName(label) {
    const trimmed = String(label || '').trim();
    if (!worldId() || !trimmed) return;
    try {
      const meta = readSaveMeta();
      const world = currentWorld(meta);
      if (!world) return;
      world.label = trimmed.slice(0, 40);
      localStorage.setItem(SAVE_META_KEY, JSON.stringify(meta));
      const data = playerData();
      if (data) data.worldLabel = world.label;
    } catch {}
  }

  // Owning character's nickname, for the Farm tab header — looked up by
  // ownerCharacterId since livestock/world records only hold ids, not
  // display names (mirrors how char.nickname is read at save-select).
  function getFarmOwnerName() {
    try {
      const meta = readSaveMeta();
      const world = currentWorld(meta);
      const owner = (meta?.characters || []).find(c => c.id === world?.ownerCharacterId);
      return owner?.nickname || 'Unknown';
    } catch { return 'Unknown'; }
  }

  // The shared save-model owner also supplies permission defaults.
  function defaultFarmhandPermissions() { return window.FarmMembership.permissions(null, null); }

  function defaultWorldMemberState() {
    return {
      skillLevels: {}, skillExperience: {}, // This member earns independent progression in each world.
      nonGearInventory: {}, packClothing: [], npcRelationships: {}, questProgress: {},
      alcoholBottleSwigs: {}, npcAlcoholState: {}, npcWardrobeState: {}, npcDiscoveredGiftTraits: {},
      alchemyKnownEffects: {}, alchemyKnownRecipes: [], alchemyActiveEffects: [], alchemyPotionBatches: { version: 1, stacks: {} }, alchemyReagentState: {}, wildBerryState: {}, cookingState: {}, // Track potion color provenance per world member.
      // A brand-new member has no legacy favor to fix, so it starts
      // already "migrated" — see DialogueContent's loadNpcRelationships/
      // _applyLegacyFavorRescale. A member saved before this field
      // existed loads it as undefined/falsy, which is what triggers the
      // one-time reset.
      npcFavorRescaleApplied: true,
      joinedAt: Date.now(),
    };
  }

  function isFarmOwner() {
    if (debugFarmRoleOverride) return debugFarmRoleOverride.isOwner;
    const data = playerData();
    return data ? !!data.isWorldOwner : true; // no world context yet — don't lock out solo play
  }

  function membershipRole() {
    if (debugFarmRoleOverride) return debugFarmRoleOverride.role;
    const data = playerData();
    if (isFarmOwner()) return 'owner';
    // Save-select always provides the explicit role. Old preview/test profiles
    // with no role retain their former farmhand interpretation.
    return data?.membershipRole || 'farmhand';
  }

  function canRomance() { const role = membershipRole(); return role === 'owner' || role === 'farmhand'; }

  // Null is the owner's legacy farmhouse storage/geometry namespace. A
  // missing entitlement must not turn an accepted farmhand into the owner.
  function householdHomeId() {
    return membershipRole() === 'owner' ? null : ownCabinHomeId() || 'unplaced:' + (playerData()?.characterId || 'visitor');
  }
  // Entering a residence is not authority over its private fixtures or family.
  // Keep the original farmhouse visit behavior, even for unaccepted visitors.
  function canVisitHome(homeId) {
    if (homeId === null) return true;
    const role = membershipRole(); // Only accepted residents may visit cabin interiors.
    return (role === 'owner' || role === 'farmhand')
      && !!homeId && window.HousePieces?.cabinForHome?.(homeId)?.stage === 'built';
  }
  function ownsHome(homeId) {
    if (homeId === null) return membershipRole() === 'owner';
    return !!homeId && homeId === ownCabinHomeId() && canVisitHome(homeId);
  }
  function hasHousehold() { return ownsHome(householdHomeId()); }
  function canStartMarriage() {
    // A visitor or a pending entitlement cannot move a spouse into the
    // owner's house. A built cabin now has its own active family routing.
    return canRomance() && hasHousehold();
  }

  const emptyHouseholds = { list: [], byNpc: new Map() }; // Pre-onboarding has no resident roster.
  function otherHouseholdIndex() {
    const profile = playerData(), id = worldId();
    if (!profile?.characterId || !id) return emptyHouseholds;
    if (householdCache?.profile === profile && householdCache.worldId === id) return householdCache;
    let list = [];
    try {
      const meta = readSaveMeta(), world = currentWorld(meta); // One read supplies the schedule's own resident identity and cooking policy.
      list = window.FarmMembership.otherHouseholds(world, profile.characterId).map(household => {
        const character = meta?.characters?.find(entry => entry.id === household.characterId);
        const member = world.members[household.characterId], permissions = window.FarmMembership.permissions(world, household.characterId);
        return { ...household, residentSpeciesId: character?.appearance?.speciesId || character?.species || null,
          cookingState: member?.cookingState || {}, storageAllowed: permissions.storage, permissions,
          lastInactiveTask: world.pendingInactivePlotJob ? null : window.WorkBudget?.paidSavedTask?.(member?.npcFarmPlotState?.work) || null };
      });
    } catch {}
    const byNpc = new Map(); // Stable NPC lookup for schedule and family-protection callers.
    for (const household of list) {
      const spouse = household.romance.spouse?.npcId;
      if (spouse && !byNpc.has(spouse)) byNpc.set(spouse, { household, child: null });
      const children = household.romance.family?.children; // Ignore malformed legacy family records.
      for (const child of Array.isArray(children) ? children : []) {
        if (child?.id && !byNpc.has(child.id)) byNpc.set(child.id, { household, child });
      }
    }
    householdCache = { profile, worldId: id, list, byNpc };
    return householdCache;
  }
  const otherHouseholds = () => otherHouseholdIndex().list;
  const otherHouseholdNpc = npcId => otherHouseholdIndex().byNpc.get(npcId) || null;

  function commitmentIndex(fresh = false) {
    const data = playerData();
    const id = worldId();
    if (!data?.characterId || !id) return null; // Unsaved preview.
    if (fresh || commitmentCache?.profile !== data || commitmentCache?.worldId !== id) {
      let reserved = null; // Null fails closed if a real save could not be read.
      let dates = null; // Fractional-hour deadlines, separate from permanent spouse/engagement reservations.
      try {
        const world = currentWorld(readSaveMeta());
        if (world) {
          reserved = window.FarmMembership.reservedNpcIds(world, data.characterId);
          dates = window.FarmMembership.inactiveDateDeadlines(world, data.characterId);
        }
      } catch {}
      commitmentCache = { profile: data, worldId: id, reserved, dates, retryAfter: -Infinity };
    }
    return commitmentCache;
  }
  function npcReservedByOther(npcId, fresh = false) {
    const index = commitmentIndex(fresh);
    if (!index) return false;
    if (index.reserved === null || !index.dates || index.reserved.has(npcId)) return true;
    const deadline = index.dates.deadlines.get(npcId);
    if (!Number.isFinite(deadline)) return false;
    const now = window.FarmMembership.absoluteHour();
    return !Number.isFinite(now) || now < deadline;
  }
  function expireInactiveDates() {
    // Use the existing romance lifecycle cadence, never a second timer or a
    // repeated world-save parse. Only commit when a cached deadline is due.
    if (window.__hobunjiGameStarted !== true || window.CalendarSystem?.getClockAuthority?.() === 'guest') return;
    const index = commitmentIndex();
    if (!index?.dates || index.dates.next === Infinity) return;
    const now = window.FarmMembership.absoluteHour();
    if (!Number.isFinite(now) || now < index.dates.next || now < index.retryAfter) return;
    const result = window.WorldMetaStore?.expireInactiveDates?.(index.worldId, index.profile.characterId, now);
    if (result?.ok) commitmentCache = null;
    else index.retryAfter = now + 1 / 6; // Retry a failed quota write after ten game minutes.
  }

  function inactiveDateDiagnostics() {
    const dates = commitmentCache?.dates; // Read the existing index only; the mobile panel never loads a save.
    return dates ? { nextDeadline: Number.isFinite(dates.next) ? dates.next : null,
      holds: [...dates.deadlines].map(([npcId, endHour]) => ({ npcId, endHour })),
      retryAfter: Number.isFinite(commitmentCache.retryAfter) ? commitmentCache.retryAfter : null } : null;
  }

  function hasFarmPermission(action) {
    if (isFarmOwner()) return true;
    if (membershipRole() !== 'farmhand') return false;
    const perms = debugFarmRoleOverride ? debugFarmRoleOverride.permissions : playerData()?.farmhandPermissions;
    return !!(perms && perms[action]);
  }

  // Devtools-only role simulator so farmhand gating can be verified without
  // real multiplayer: window.__hobunjiSetFarmRole('farmhand', {plant:true})
  // or window.__hobunjiSetFarmRole('owner') to restore normal behavior.
  function setDebugFarmRole(role, permissions) {
    if (role === 'owner') { debugFarmRoleOverride = null; deps?.showToast?.('Debug: acting as farm owner.', true); return; }
    if (role === 'farmhand' || role === 'visitor') {
      debugFarmRoleOverride = {
        role,
        isOwner: false,
        permissions: { ...defaultFarmhandPermissions(), ...permissions },
      };
      deps?.showToast?.('Debug: acting as ' + role + ' ' + JSON.stringify(debugFarmRoleOverride.permissions), true);
      return;
    }
    console.warn('__hobunjiSetFarmRole: role must be owner, farmhand or visitor');
  }

  // A grant is an explicit owner action, not a side effect of joining.
  function mutateMembership(characterId, action) {
    if (!isFarmOwner() || !worldId() || !characterId) return { ok: false, message: 'Only the owner can manage farmhands.' };
    try {
      const meta = readSaveMeta();
      const world = currentWorld(meta);
      if (!world || playerData()?.characterId !== world.ownerCharacterId) return { ok: false, message: 'Only the owner can manage farmhands.' };
      if (!(meta.characters || []).some(character => character.id === characterId)) return { ok: false, message: 'Character not found.' };
      const result = action(world);
      if (result.ok) { localStorage.setItem(SAVE_META_KEY, JSON.stringify(meta)); householdCache = null; commitmentCache = null; }
      return result;
    } catch { return { ok: false, message: 'Could not save farmhand membership.' }; }
  }
  function addFarmhand(characterId, permissions) {
    return mutateMembership(characterId, world => window.FarmMembership.acceptFarmhand(world, characterId, permissions, defaultWorldMemberState));
  }
  function cabinEntitlement(characterId) {
    if (!isFarmOwner() || !worldId() || !characterId) return null;
    try {
      const world = currentWorld(readSaveMeta());
      if (world?.ownerCharacterId !== playerData()?.characterId || window.FarmMembership.roleOf(world, characterId) !== 'farmhand') return null;
      const residence = world.members?.[characterId]?.residence;
      return residence?.kind === 'cabin' && typeof residence.id === 'string' && residence.id.startsWith('home:') ? residence : null;
    } catch { return null; }
  }

  function ownCabinHomeId() {
    return membershipRole() === 'farmhand' ? playerData()?.residence?.id || null : null;
  }

  function removeFarmhand(characterId) {
    return mutateMembership(characterId, world => {
      const homeId = world.members?.[characterId]?.residence?.id;
      if (homeId && window.HousePieces?.cabinForHome?.(homeId)) {
        return { ok: false, message: 'This farmhand has an established cabin. Resolve their household before removing them.' };
      }
      const layout = JSON.parse(localStorage.getItem(window.FarmMembership.farmLayoutKey(world.id)) || 'null');
      return window.FarmMembership.revokeFarmhand(world, characterId, layout);
    });
  }

  window.__hobunjiSetFarmRole = setDebugFarmRole;
  window.__hobunjiAddFarmhand = addFarmhand;
  window.__hobunjiRemoveFarmhand = removeFarmhand;

  window.FarmAccess = {
    init(injected) { deps = injected || null; commitmentCache = null; householdCache = null; },
    getFarmName,
    setFarmName,
    getFarmOwnerName,
    defaultFarmhandPermissions,
    defaultWorldMemberState,
    isFarmOwner,
    hasFarmPermission,
    membershipRole, canRomance, canStartMarriage, npcReservedByOther, expireInactiveDates, inactiveDateDiagnostics, householdHomeId, hasHousehold, canVisitHome, ownsHome, otherHouseholds, otherHouseholdNpc,
    invalidateOtherHouseholds() { householdCache = null; commitmentCache = null; }, // Called once after a successful detached family update.
    setDebugFarmRole,
    addFarmhand,
    removeFarmhand, cabinEntitlement, ownCabinHomeId,
  };
})();
