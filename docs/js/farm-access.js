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

  function canRomance() { const role = membershipRole(); return (role === 'owner' || role === 'farmhand') && !playerData()?.displacedMarriage; }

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
    return !!homeId && (homeId === ownCabinHomeId() || ownsVacantCabin(homeId)) && canVisitHome(homeId);
  }
  // Reclaim furnishings only from genuinely unassigned cabins, never from a
  // resident's private home. Cached for the existing furniture eligibility calls.
  function ownsVacantCabin(homeId) {
    return !!homeId && membershipRole() === 'owner' && otherHouseholdIndex().vacant.has(homeId);
  }
  function hasHousehold() { return ownsHome(householdHomeId()); }
  function canStartMarriage() {
    // A visitor or a pending entitlement cannot move a spouse into the
    // owner's house. A built cabin now has its own active family routing.
    return canRomance() && hasHousehold();
  }

  const emptyHouseholds = { list: [], displaced: [], childRoster: [], byNpc: new Map(), displacedByNpc: new Map(), watchhouse: [], vacant: new Set(), newcomersIntroduced:false }; // Pre-onboarding has no resident roster.
  function otherHouseholdIndex() {
    const profile = playerData(), id = worldId();
    if (!profile?.characterId || !id) return emptyHouseholds;
    if (householdCache?.profile === profile && householdCache.worldId === id) return householdCache;
    let list = [], displaced = [], watchhouse = [], vacant = new Set(), newcomersIntroduced = false; // Cached independently of the working farm roster.
    try {
      const meta = readSaveMeta(), world = currentWorld(meta); // One read supplies the schedule's own resident identity and cooking policy.
      list = window.FarmMembership.otherHouseholds(world, profile.characterId).map(household => {
        const character = meta?.characters?.find(entry => entry.id === household.characterId);
        const member = world.members[household.characterId], permissions = window.FarmMembership.permissions(world, household.characterId);
        return { ...household, residentSpeciesId: character?.appearance?.speciesId || character?.species || null,
          cookingState: member?.cookingState || {}, storageAllowed: permissions.storage, permissions,
          lastInactiveTask: world.pendingInactivePlotJob ? null : window.WorkBudget?.paidSavedTask?.(member?.npcFarmPlotState?.work) || null };
      });
      displaced = window.FarmMembership.displacedHouseholds(world);
      newcomersIntroduced = world?.newcomersIntroduced === true || Object.values(world?.members || {}).some(member => !!member?.doorstepVisitState?.done?.newcomers_introduced);
      if (world?.ownerCharacterId === profile.characterId) {
        watchhouse = watchhouseCandidates(world,meta);
        vacant = new Set((world.vacantCabins || []).filter(cabin => window.FarmMembership.vacantResidence(world,cabin.id)).map(cabin => cabin.id));
      }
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
    const displacedByNpc = new Map(); // Never feed a town family into farmwork/meal/bed owners.
    for (const household of displaced) {
      displacedByNpc.set(household.romance.spouse.npcId,{household,child:null});
      for (const child of household.romance.family?.children || []) if (child?.id) displacedByNpc.set(child.id,{household,child});
    }
    householdCache = { profile, worldId: id, list, byNpc, displaced, displacedByNpc, childRoster:[...list,...displaced], watchhouse, vacant, newcomersIntroduced };
    return householdCache;
  }
  const otherHouseholds = () => otherHouseholdIndex().list;
  const otherHouseholdNpc = npcId => otherHouseholdIndex().byNpc.get(npcId) || null;
  const displacedHouseholds = () => otherHouseholdIndex().displaced;
  const displacedHouseholdNpc = npcId => otherHouseholdIndex().displacedByNpc.get(npcId) || null;
  const childRoster = () => otherHouseholdIndex().childRoster;
  const projectedChildNpc = npcId => otherHouseholdNpc(npcId) || displacedHouseholdNpc(npcId);
  function invalidateOtherHouseholds(scheduleChanged = false) {
    householdCache = null; commitmentCache = null;
    if (scheduleChanged) window.NpcScheduling?.invalidateTargetDecisions?.(); // A changed custody roster affects the live NPC schedule immediately.
  }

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
    if (window.HobunjiCoopGuest && window.CoopWorld?.guestMay?.(action) !== true) return false; // Only what reaches the host's farm.
    if (action === 'alterSoil') action = 'alterFarm'; // Tools on soil and plants: the same grant, minus buildings.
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
      if (world.vacantCabins?.length) {
        const layout = JSON.parse(localStorage.getItem(window.FarmMembership.farmLayoutKey(world.id)) || 'null');
        window.FarmMembership.reconcileCabinDemolitions(world,layout);
      }
      const result = action(world,meta);
      if (result.ok) { localStorage.setItem(SAVE_META_KEY, JSON.stringify(meta)); invalidateOtherHouseholds(true); }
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

  function watchhouseCandidates(world,meta) {
    return (meta?.characters || []).filter(person => ['missing','evicted'].some(reason => window.FarmMembership.departureEligible(world,person.id,reason)))
      .map(person => ({ id:person.id, name:person.nickname || person.id,
        missing:window.FarmMembership.departureEligible(world,person.id,'missing'),
        evicted:window.FarmMembership.departureEligible(world,person.id,'evicted') }));
  }
  function watchhouseOfficial(walker) {
    if (!isFarmOwner() || membershipRole() !== 'owner' || window.CalendarSystem?.getClockAuthority?.() === 'guest') return false;
    const area = deps?.getCurrentArea?.();
    if (!['namui_u_hakaru','spearhead_unumanuk'].includes(walker?.rec?.id) || !area || walker.area !== area) return false;
    return window.NewcomerArrival?.introduced?.() === true
      ? walker.rec.id === 'namui_u_hakaru' && area === 'map_i_watchhouse'
      : walker.rec.id === 'spearhead_unumanuk';
  }
  function declareDeparture(walker,characterId,reason) {
    if (!watchhouseOfficial(walker)) return { ok:false, message:'Speak to the watchhouse official first.' };
    return mutateMembership(characterId,(world,meta) => {
      if (world.pendingInactivePlotJob) return { ok:false, message:'A farm job is still being saved. Try again shortly.' };
      let layout = JSON.parse(localStorage.getItem(window.FarmMembership.farmLayoutKey(world.id)) || 'null');
      const residence = world.members?.[characterId]?.residence;
      const live = residence && window.HousePieces?.cabinForHome?.(residence.id);
      if (!layout && !live && residence?.placement !== 'placed') layout = {housePieces:[]};
      if (live && !window.FarmMembership.hasPlacedCabin(world,characterId,layout)) return {ok:false,message:'Save the cabin layout before filing a report.'};
      const now = window.FarmMembership.absoluteHour();
      if (!Number.isFinite(now)) return {ok:false,message:'The world calendar is not available yet.'};
      const person = (meta.characters || []).find(entry => entry.id === characterId);
      const appearance = window.RomanceSystem?.helpers?.appearanceOf?.(person) || person?.appearance;
      return window.FarmMembership.departFarmhand(world,characterId,reason,layout,now,appearance);
    });
  }
  function openWatchhouse(walker) {
    if (!watchhouseOfficial(walker)) return false;
    let candidates;
    try { const meta = readSaveMeta(); candidates = watchhouseCandidates(currentWorld(meta),meta); }
    catch { return false; }
    const options = candidates.map(person => ({label:person.name,run:() => [{
      text:'What do you wish to report about ' + person.name + '?',
      choices:[...(person.missing ? [{label:'Declare missing',run:() => confirmDeparture(walker,person,'missing')}]:[]),
        ...(person.evicted ? [{label:'Evict household',run:() => confirmDeparture(walker,person,'evicted')}]:[]),
        {label:'Never mind',goto:'end'}]
    }]}));
    return window.RomanceSystem?.helpers?.converse?.(walker,[{text:'Whose farmhand records do you need to change?',choices:[...options,{label:'Never mind',goto:'end'}]}]);
  }
  function confirmDeparture(walker,person,reason) {
    return [{text:reason === 'missing'
      ? 'Their cabin will be left intact, but their farmhand status will be revoked. Their spouse will return to town and may remarry until they return. File the report?'
      : 'Their cabin will be left intact, but their farmhand status will be revoked. Their spouse will return to town and remain married to them. Proceed?',
      choices:[{label:'Confirm',run:() => { const result = declareDeparture(walker,person.id,reason); return [{text:result.message || (result.ok ? 'Recorded.' : 'Could not save the report.'),expression:result.ok ? 'neutral' : 'frown'}]; }},
        {label:'Cancel',goto:'end'}]}];
  }
  function watchhouseOptions(walker) {
    if (!watchhouseOfficial(walker) || !otherHouseholdIndex().watchhouse.length) return [];
    return [{id:'farmhand_watchhouse',icon:'📋',label:'Farmhand records',run:() => openWatchhouse(walker)}];
  }
  function canDemolishVacantCabin(homeId) {
    if (!isFarmOwner() || membershipRole() !== 'owner' || window.CalendarSystem?.getClockAuthority?.() === 'guest') return false;
    try {
      const world = currentWorld(readSaveMeta()); // Fresh owner/assignment and escrow check, never the UI cache.
      return world?.ownerCharacterId === playerData()?.characterId && !world.pendingInactivePlotJob
        && !!window.FarmMembership.vacantResidence(world,homeId);
    } catch { return false; }
  }
  function finalizeCabinDemolitions() {
    try {
      const meta = readSaveMeta(), world = currentWorld(meta);
      if (!isFarmOwner() || membershipRole() !== 'owner' || window.CalendarSystem?.getClockAuthority?.() === 'guest' || world?.ownerCharacterId !== playerData()?.characterId) return false;
      const layout = JSON.parse(localStorage.getItem(window.FarmMembership.farmLayoutKey(world.id)) || 'null');
      if (window.FarmMembership.reconcileCabinDemolitions(world,layout)) localStorage.setItem(SAVE_META_KEY, JSON.stringify(meta));
      invalidateOtherHouseholds(true);
      return true;
    } catch { invalidateOtherHouseholds(); return false; } // Layout receipt remains durable for Play or the next management action.
  }
  function assignVacantCabin(characterId,homeId) {
    return mutateMembership(characterId,world => {
      const layout = JSON.parse(localStorage.getItem(window.FarmMembership.farmLayoutKey(world.id)) || 'null');
      return window.FarmMembership.assignVacantResidence(world,characterId,homeId,layout);
    });
  }
  function reunionTreeFor(rec) {
    const reunion = playerData()?.farmhandReunion;
    if (!rec?.id || !reunion || (rec.id !== reunion.spouseId && !(reunion.childIds || []).includes(rec.id))) return null;
    const id = 'farmhand_reunion_' + reunion.serial + '_' + rec.id;
    if (window.DialogueContent?.npcDlgState?.get?.(rec.id)?.heardTrees?.includes(id)) return null;
    const spouse = rec.id === reunion.spouseId;
    const age = spouse ? null : window.RomanceFamily?.voiceAgePhase?.(rec.id);
    const text = spouse && reunion.movedOn ? "You're alive! I'm so glad. But... I'm sorry. I've already moved on."
      : spouse ? "You're alive! I thought I'd never see you again!"
      : age === 'baby' ? '*gurgles and reaches toward you*' : age === 'toddler' ? 'You’re back! Up! Up!'
      : "You're back! You're really back!";
    return {id,label:'Reunion',trigger:'interact',entryNode:id+'_line',nodes:[{id:id+'_line',type:'text',text,expression:spouse && reunion.movedOn ? 'sad' : 'smile',next:null}]};
  }
  window.__hobunjiSetFarmRole = setDebugFarmRole;
  window.__hobunjiAddFarmhand = addFarmhand;
  window.__hobunjiRemoveFarmhand = removeFarmhand;

  window.FarmAccess = {
    init(injected) {
      deps = injected || null; commitmentCache = null; householdCache = null;
      window.DialogueContent?.registerContextProvider?.('farmhand-reunion',{ treeFor:reunionTreeFor });
      window.NpcDialogueEntryRouter?.registerPriorityProvider?.('farmhand-reunion',rec => !!reunionTreeFor(rec));
    },
    getFarmName,
    setFarmName,
    getFarmOwnerName,
    defaultFarmhandPermissions,
    defaultWorldMemberState,
    isFarmOwner,
    hasFarmPermission,
    membershipRole, canRomance, canStartMarriage, npcReservedByOther, expireInactiveDates, inactiveDateDiagnostics, householdHomeId, hasHousehold, canVisitHome, ownsHome, otherHouseholds, otherHouseholdNpc,
    invalidateOtherHouseholds, displacedHouseholds, displacedHouseholdNpc, childRoster, projectedChildNpc, reunionTreeFor,
    watchhouseOptions, declareDeparture, assignVacantCabin, ownsVacantCabin, canDemolishVacantCabin, finalizeCabinDemolitions, worldNewcomersIntroduced: () => otherHouseholdIndex().newcomersIntroduced,
    setDebugFarmRole,
    addFarmhand,
    removeFarmhand, cabinEntitlement, ownCabinHomeId,
  };
})();
