'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');

function testWorldProgression(read, check) {
  const doc = { getElementById: () => null, querySelector: () => null }; // Headless DOM used by both real progression modules.
  const window = {};
  new Function('window', 'document', 'queueMicrotask', read('docs/js/skill-system.js'))(window, doc, () => {});
  new Function('window', 'document', read('docs/js/perk-system.js'))(window, doc);
  const S = window.SkillSystem, P = window.PerkSystem;
  let savedPlan;
  S.init({});
  P.init({ savePerkProgress: (perkRanks, perkPlan) => { savedPlan = { perkRanks, perkPlan }; } });
  S.restore({ skillLevels: { combat: 20 } });
  P.restorePreferredBuild({});
  const first = P.TREES.combat.filter(perk => perk.tier === 1); // Use actual authored perk IDs, not fixture-only IDs.
  for (let i = 0; i < 3; i++) check(P.increase('combat', first[0].id), 'buy foundation rank');
  check(P.increase('combat', first[1].id), 'buy alternate foundation rank');
  const original = JSON.stringify(savedPlan);
  S.restore({});
  P.restorePreferredBuild(savedPlan);
  check(P.pointsSpent('combat') === 0, 'a new world starts with no purchased ranks');
  check(P.serializePlan().combat.length === 4, 'unearned ranks remain remembered');
  S.award('combat', S.xpForLevel(20), 'test', false);
  check(P.pointsSpent('combat') === 4 && P.purchasedRank('combat', first[0].id) === 3, 'XP unlocks prior choices automatically');
  check(JSON.stringify(savedPlan) === original, 'automatic allocation never authors a replacement plan');
  P.restorePreferredBuild({ perkPlan: { combat: [first[1].id, first[0].id, 'removed-perk'] } });
  check(P.serializePlan().combat.length === 2, 'removed perk IDs are discarded');
  check(P.decrease('combat', first[1].id), 'manual refund edits preferred plan');
  check(savedPlan.perkPlan.combat.length === 1 && savedPlan.perkPlan.combat[0] === first[0].id, 'manual edit is persistent');
  P.resetTree('combat');
  check(savedPlan.perkPlan.combat.length === 0 && P.pointsSpent('combat') === 0, 'reset clears remembered and applied choices');
  S.restore({ skillLevels: { combat: 0 } });
  P.restorePreferredBuild({ perkRanks: { combat: { [first[0].id]: 3 } } });
  check(P.pointsSpent('combat') === 0 && P.serializePlan().combat.length === 3, 'legacy unordered ranks are remembered without granting free points');

  // Exhaust every intermediate level in every tree with the current catalog.
  for (const [skill, tree] of Object.entries(P.TREES)) {
    const order = [...tree].sort((a,b) => b.tier - a.tier).flatMap(perk => Array(perk.maxRank).fill(perk.id)); // Intentionally blocked-first legacy/corrupt order.
    let previous = {};
    for (let level = 0; level <= S.MAX_LEVEL; level++) {
      S.restore({ skillLevels: { [skill]: level } });
      P.restorePreferredBuild({ perkPlan: { [skill]: order } });
      const current = P.serialize()[skill];
      check(P.pointsSpent(skill) <= P.pointsEarned(skill), skill + ' never exceeds earned budget at ' + level);
      for (const [id, rank] of Object.entries(previous)) check((current[id] || 0) >= rank, skill + ' previously active rank never disappears on leveling');
      for (const [id, rank] of Object.entries(current)) check(rank <= tree.find(perk => perk.id === id).maxRank, skill + ' never exceeds rank cap');
      previous = current;
    }
  }

  let raw = JSON.stringify({ characters: [{ id: 'a' }, { id: 'b' }], worlds: [
    { id: 'one', members: { a: {}, b: {} } }, { id: 'two', members: { a: {} } },
  ] }); // The actual character metadata queue must preserve independent world-member progress.
  const idle = [];
  let failWrite = false; // Reproduce folder-primary mode where localStorage can reject the latest write.
  const storage = { getItem: () => raw, setItem: (_key, value) => { if (failWrite) throw Error('quota'); raw = value; } };
  window.__hobunjiPlayerProfile = { characterId: 'a', worldId: 'one' };
  window.requestIdleCallback = fn => idle.push(fn);
  const __timers = new Map(); let __tid = 0; // Quiet-period timers advanced explicitly before the idle write.
  const runTimers = () => { for (const [id, fn] of [...__timers]) { __timers.delete(id); fn(); } };
  window.setTimeout = fn => { __timers.set(++__tid, fn); return __tid; };
  window.clearTimeout = id => __timers.delete(id);
  new Function('window', 'localStorage', read('docs/js/character-meta-save.js'))(window, storage);
  const game = read('docs/game.js');
  const start = game.indexOf('function saveSkillProgress(');
  const end = game.indexOf('      // Persists the personal stable', start);
  check(start >= 0 && end > start, 'production persistence adapters found');
  const save = new Function('window', game.slice(start, end) + ';return {saveSkillProgress, savePerkProgress};')(window);
  const xp = value => ({ levels: { combat: 1 }, experience: { combat: value } });
  save.saveSkillProgress(xp(11), true);
  save.saveSkillProgress(xp(12), true);
  window.__hobunjiPlayerProfile = { characterId: 'a', worldId: 'two' };
  save.saveSkillProgress(xp(21), true);
  window.__hobunjiPlayerProfile = { characterId: 'b', worldId: 'one' };
  save.saveSkillProgress(xp(31), true);
  const pending = JSON.parse(raw);
  window.CharacterMetaSave.capturePending(pending);
  check(pending.worlds[0].members.a.skillExperience.combat === 12, 'folder capture includes latest pending XP');
  check(pending.worlds[1].members.a.skillExperience.combat === 21, 'folder capture retains separate worlds');
  check(__timers.size === 1, 'combat XP coalesces to one pending write');
  runTimers();
  check(idle.length === 1, 'combat XP coalesces to one idle callback');
  idle.shift()();
  let meta = JSON.parse(raw);
  check(meta.worlds[0].members.a.skillExperience.combat === 12, 'first world retains its own XP');
  check(meta.worlds[1].members.a.skillExperience.combat === 21, 'second world retains its own XP');
  check(meta.worlds[0].members.b.skillExperience.combat === 31, 'farmhands earn independent XP');
  check(!meta.characters[0].skillExperience, 'XP never leaks onto character save');
  window.__hobunjiPlayerProfile = { characterId: 'a', worldId: 'one' };
  save.saveSkillProgress(xp(40), true);
  save.saveSkillProgress(xp(41));
  save.savePerkProgress({ combat: { [first[0].id]: 1 } }, { combat: [first[0].id] });
  runTimers(); idle.shift()();
  meta = JSON.parse(raw);
  check(meta.worlds[0].members.a.skillExperience.combat === 41, 'immediate XP wins over pending XP');
  check(meta.characters[0].perkPlan.combat[0] === first[0].id, 'the preferred build is character-scoped');

  save.saveSkillProgress(xp(50), true);
  failWrite = true;
  save.saveSkillProgress(xp(51));
  save.savePerkProgress({ combat: { [first[1].id]: 1 } }, { combat: [first[1].id] });
  const recovery = JSON.parse(raw);
  window.CharacterMetaSave.capturePending(recovery);
  check(recovery.worlds[0].members.a.skillExperience.combat === 51, 'folder capture uses newest immediate XP after browser failure');
  check(recovery.characters[0].perkPlan.combat[0] === first[1].id, 'folder capture preserves new perk build after browser failure');
  check(window.__hobunjiPlayerProfile.perkPlan.combat[0] === first[1].id, 'failed browser write leaves live preferred build current');
  runTimers(); idle.shift()();
  failWrite = false;
  window.CharacterMetaSave.flush();
  meta = JSON.parse(raw);
  check(meta.worlds[0].members.a.skillExperience.combat === 51, 'retry writes newest XP');
  check(meta.characters[0].perkPlan.combat[0] === first[1].id, 'retry writes newest perk build');

  const onboarding = read('docs/onboarding-core.js');
  const selectStart = onboarding.indexOf('function _playSaveSelect()');
  const selectEnd = onboarding.indexOf('  // ── HTML renderers', selectStart);
  const selectCode = onboarding.slice(selectStart, selectEnd);
  const legacy = { id: 'legacy', playerId: 'p', gearInventory: {}, stats: {}, skillLevels: { combat: 7 }, skillExperience: { combat: 123 }, perkRanks: { combat: { [first[0].id]: 2 } } };
  const existing = { id: 'existing', members: { legacy: {} } };
  const other = { id: 'other', members: { legacy: { skillLevels: { combat: 3 }, skillExperience: { combat: 25 } } } };
  const oldOwner = { id: 'old-owner', characterId: 'legacy' }; // Old owner field and no member record: exercise real startup normalization.
  const oldFarmhand = { id: 'old-farmhand', ownerCharacterId: 'someone', farmhands: [{ characterId: 'legacy' }] };
  const secondChar = { id: 'second', playerId: 'p2', stats: {}, skillExperience: { fishing: 88 } };
  const secondWorld = { id: 'second-world', ownerCharacterId: 'second' };
  const legacyMeta = { characters: [legacy, secondChar], worlds: [existing, other, oldOwner, oldFarmhand, secondWorld] };
  const migrationStart = onboarding.indexOf('function migrateSaveMeta(');
  const migrationEnd = onboarding.indexOf('  // ── Public API', migrationStart);
  const ensureMember = (w,id) => ((w.members ||= {})[id] ||= { skillLevels: {}, skillExperience: {} }); // Match the actual new-member defaults.
  new Function('window', read('docs/js/farm-membership.js'))(window);
  const migrate = new Function('window', 'makeDefaultMemberState', 'ensureWorldMember', 'makeDefaultFarmhandPermissions', onboarding.slice(migrationStart, migrationEnd) + ';return migrateSaveMeta;')(window, () => ({ skillLevels: {}, skillExperience: {} }), ensureMember, () => ({}));
  legacy.wagonBlueprints = ['cargo-racks', 'cargo-racks']; // Existing character-scoped wagon knowledge.
  secondChar.wagonBlueprints = ['jump-springs-3'];
  oldOwner.wagons = [{ upgrades: ['reinforced-bed'] }];
  other.wagonBlueprints = ['plating']; // Already migrated; never overwrite.
  migrate(legacyMeta);
  check(oldOwner.wagonBlueprints.join(',') === 'cargo-racks,reinforced-bed', 'legacy owner and installed upgrades migrate without duplicates');
  check(oldFarmhand.wagonBlueprints.join(',') === 'cargo-racks', 'existing farmhand lessons migrate to the farm');
  check(secondWorld.wagonBlueprints.join(',') === 'jump-springs-3', 'another farm keeps only its own residents’ knowledge');
  check(existing.wagonBlueprints.length === 0, 'a mere member/visitor does not transfer character knowledge');
  check(other.wagonBlueprints.join(',') === 'plating', 'already migrated farm knowledge is authoritative');
  oldFarmhand.farmhands.push({ characterId: 'second' });
  migrate(legacyMeta);
  check(oldFarmhand.wagonBlueprints.join(',') === 'cargo-racks', 'later residents do not import old character lessons');
  check(oldOwner.members.legacy.skillExperience.combat === 123, 'old owner without a member record retains XP during startup');
  check(oldFarmhand.members.legacy.skillExperience.combat === 123, 'old farmhand grant without a member record retains XP');
  check(secondWorld.members.second.skillExperience.fishing === 88, 'all legacy characters migrate before joining any new world');
  check(!secondChar.skillExperience, 'inactive legacy character XP is removed once migrated');
  legacyMeta.worlds.push({ id: 'fresh', members: { legacy: {skillLevels:{},skillExperience:{}} } });
  migrate(legacyMeta); // Re-running migration must not refill a new world or overwrite an existing one.
  const boot = { FarmMembership: window.FarmMembership };
  const select = new Function('window', '_saveMeta', '_selCharId', '_selWorldId', 'worldsForCharacter', 'ensureWorldMember', 'ensureCharacterStarterFlute', 'saveSaveMeta', 'saveProfile', 'isWorldOwner', 'getFarmhandPermissions', '_el', 'setTimeout', 'removeOnboardingOverlay', 'document', 'CustomEvent', selectCode + ';_playSaveSelect();');
  function play(worldId) {
    select(boot, legacyMeta, 'legacy', worldId, m => m.worlds, (w,id) => (w.members[id] ||= {}),
      () => {}, () => true, () => {}, () => true, () => ({}), {classList:{add(){}}}, () => {}, () => {},
      {dispatchEvent(){}}, class {});
    return boot.__hobunjiPlayerProfile;
  }
  check(play('existing').skillExperience.combat === 123, 'legacy XP migrates into an existing world');
  check(!legacy.skillExperience && !legacy.skillLevels, 'migration consumes old character XP once');
  check(play('other').skillExperience.combat === 25, 'migration never overwrites an already-scoped world');
  const fresh = play('fresh');
  check(!fresh.skillExperience.combat && fresh.perkRanks.combat[first[0].id] === 2, 'new membership starts at zero but keeps preferences');
}

testWorldProgression(path => fs.readFileSync(path, 'utf8'), assert.ok);
console.log('World skill progression and character perk plan checks passed.');
