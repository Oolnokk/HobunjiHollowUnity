// Local Database Overrides — lets docs/tools/ editors (attack-animation-
// editor, loot-shop-editor) save an edited copy of a repo-tracked config JSON
// into localStorage and have the running game load THAT instead of the real
// file on disk, so tuning changes can be playtested before ever touching the
// repo. Purely additive: the repo's own JSON files stay the actual source of
// truth loaded by default (source mode 'repo') and nothing here writes to
// them — an override only takes effect once the player flips the "Database
// Source" toggle on the onboarding save-select screen (see onboarding.js's
// _dbSourceSectionHtml) to 'local', mirroring how docs/js/local-save-folder.js
// mirrors save data out to disk without being the primary read/write path.
//
// Each override is its own localStorage key (not one combined blob) so an
// editor can save/clear one database without disturbing the others, and so
// the onboarding UI can show a real per-database "last saved" timestamp.
(() => {
  "use strict";
  const SOURCE_MODE_KEY = 'hobunji_db_source_mode_v1'; // 'repo' | 'local'
  const OVERRIDE_KEY_PREFIX = 'hobunji_local_db_override_v1_';
  const NPC_SCHEDULE_OVERRIDES_PATH = 'config/npcs/schedule-overrides.json'; // Runtime-authored schedule corrections kept out of game.js and the giant NPC database.
  const NPC_PLAYER_NICKNAME_OVERRIDES_PATH = 'config/npcs/player-nickname-overrides.json'; // Small reviewed copy fixes for generated-feeling player-address entries.
  const SHARED_DIALOGUE_PATH = 'config/dialogue/shared-dialogue.json'; // One authored home for ordinary lines shared by personality family or named character.
  const PERSONALITY_PROFILES_PATH = 'config/dialogue/npc-reaction-profiles.json'; // Existing family assignments are the only authority for shared speech ownership.
  let sharedDialogueSourcesPromise = null; // Reuses the same two config fetches across direct NPC fetches and local database composition.
  const NPC_SPECIES_OVERRIDES_PATH = 'config/npcs/species-overrides.json'; // Reviewed named-NPC species/avatar corrections composed into every NPC database source.
  const CREATURE_BESTIARY_PATH = 'config/creatures/hobunji-creature-bestiary.json'; // Supplies selectable animal species plus runtime model metadata to the named-animal bridge.
  const NPC_SCHEDULE_WEEKDAYS = ['Anan', 'Hronu', 'Kruru', 'Muunu', 'Naru', 'Tothu', 'Uung']; // Used to expand presence-dependent schedule choices deterministically at load time.
  const LOCAL_DB_SCRIPT_URL = typeof document !== 'undefined' ? (document.currentScript?.src || '') : ''; // Resolves docs-root resources correctly from nested authoring tools.
  const NATIVE_FETCH = typeof window.fetch === 'function' ? window.fetch.bind(window) : null; // Bypasses the narrow NPC-database fetch wrapper when loading composition metadata itself.
  let npcSpeciesOverridesPromise = null; // Deduplicates species-overrides.json requests shared by game and Character Studio.
  let npcSpeciesOverridesCache = null; // Synchronous lookup source used by the species picker after the reviewed data loads.
  let creatureBestiaryPromise = null; // Deduplicates bestiary loading for named-animal runtime/editor consumers.
  let creatureBestiaryCache = null; // Stores the parsed creature list used by the public species registry.

  // The set of repo-tracked JSON databases this system knows how to
  // override. `repoPath` is relative to docs/ (same base every other fetch
  // in game.js/game tools already uses).
  //
  // Most of these are simple single-file databases: loadDatabase(id) below
  // returns either the whole saved override or the whole fetched repoPath
  // file, no further processing needed. Two are special-cased by their own
  // caller instead of going through loadDatabase (repoPath is still listed
  // here for documentation/UI purposes):
  //   - 'townWorkspace': game.js's _loadTownFromWorkspace() still does its
  //     own file-index-takes-priority merge afterward either way (same as
  //     it always has for the "Open Game" one-shot handoff), so the override
  //     just replaces the initial fetch of the workspace, same as any other
  //     single-file database — no special case actually needed there.
  //   - 'locales': the game reads config/locales/index.json then fetches
  //     each entry's own file separately, filtered by category, across TWO
  //     independent call sites (loadStampableLocaleDefs/
  //     loadBanditCampLocaleDefs in game.js) -- an override instead stores
  //     the full list of locale documents themselves (locale-editor's
  //     in-memory workspace, already-fetched content, not index stubs), so
  //     those two call sites read window.LocalDBOverrides.getOverride('locales')
  //     directly and filter/skip the index+per-file fetch themselves rather
  //     than calling loadDatabase().
  const DATABASES = [
    { id: 'attackValues',  label: 'Attack Values',      repoPath: 'config/combat/attack-values.json' },
    { id: 'speciesPoseOrbitScales', label: 'Species Pose Orbit Scales', repoPath: 'config/combat/species-pose-orbit-scales.json' },
    { id: 'shoulderViewOffsets', label: 'Shoulder View Offsets', repoPath: 'config/shoulder-view-offsets.json' }, // Authored in tools/camera-geometry-lab.
    { id: 'overwearShoulderWrapFit', label: 'Overwear Shoulder-Wrap Mask Fit', repoPath: 'config/overwear-shoulder-wrap-fit.json' }, // Authored in tools/camera-geometry-lab.
    { id: 'portraitShrinkwrap', label: 'Portrait Shrinkwrap Spheres', repoPath: 'config/portrait-shrinkwrap.json' }, // Authored in tools/camera-geometry-lab.
    { id: 'lootPools',     label: 'Loot Pools',          repoPath: 'config/loot/loot-pools.json' },
    { id: 'shopStock',     label: 'Shop Stock',          repoPath: 'config/shops/shop-stock.json' },
    { id: 'npcDatabase',   label: 'NPC Database',        repoPath: 'config/npcs/hobunji-starter-npc-database.json' },
    { id: 'itemTraits',    label: 'Item Traits',         repoPath: 'config/items/item-traits.json' },
    { id: 'townWorkspace', label: 'Town / Map Data',     repoPath: 'config/town-workspace-v1.json' },
    { id: 'locales',       label: 'Locales',             repoPath: 'config/locales/index.json' },
  ];

  function dbById(id) { return DATABASES.find(d => d.id === id) || null; }
  function overrideKey(id) { return OVERRIDE_KEY_PREFIX + id; }

  function getSourceMode() {
    return localStorage.getItem(SOURCE_MODE_KEY) === 'local' ? 'local' : 'repo';
  }
  function setSourceMode(mode) {
    localStorage.setItem(SOURCE_MODE_KEY, mode === 'local' ? 'local' : 'repo');
  }

  function _readEnvelope(id) {
    const raw = localStorage.getItem(overrideKey(id));
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  }

  const _runtimeOverrideCache = new Map(); // Stable parsed overrides for read-only gameplay hot paths, never exposed to editor mutation workflows.
  const _runtimeOverrideRevisions = new Map(); // Incremented by local saves/clears and cross-tab storage changes to invalidate runtime snapshots.
  function invalidateRuntimeOverride(id) {
    _runtimeOverrideRevisions.set(id, (_runtimeOverrideRevisions.get(id) || 0) + 1);
    _runtimeOverrideCache.delete(id);
  }
  // Unlike getOverride (intentionally fresh for editors), gameplay can reuse a
  // parsed locale document until the saved source actually changes.
  function getRuntimeOverride(id) {
    if (_runtimeOverrideCache.has(id)) return _runtimeOverrideCache.get(id);
    const value = getOverride(id); // Parsed once per database revision; never on every pathfinding collision query.
    _runtimeOverrideCache.set(id, value);
    return value;
  }
  window.addEventListener?.('storage', event => {
    if (event.key == null) { _runtimeOverrideCache.clear(); return; }
    if (event.key.startsWith(OVERRIDE_KEY_PREFIX)) invalidateRuntimeOverride(event.key.slice(OVERRIDE_KEY_PREFIX.length));
  });

  function hasOverride(id) { return !!_readEnvelope(id); }
  function getOverride(id) {
    const data = _readEnvelope(id)?.data ?? null; // Fresh parsed local override returned to the requesting editor/runtime.
    if (id !== 'npcDatabase' || !data) return data;
    if (npcSpeciesOverridesCache) {
      _applyNpcSpeciesOverridesInPlace(data, npcSpeciesOverridesCache); // Corrects stale saved animal species/avatar data before a caller imports the override when metadata is already ready.
    } else if (NATIVE_FETCH) {
      _loadNpcSpeciesOverrides().then(overrides => {
        if (overrides) _applyNpcSpeciesOverridesInPlace(data, overrides); // Mutates the same object Character Studio imported, so old local named-animal records self-migrate in memory without replacing unrelated user data.
      }).catch(() => {});
    }
    return data;
  }

  function setOverride(id, dataObj) {
    if (!dbById(id)) throw new Error('Unknown database id: ' + id);
    localStorage.setItem(overrideKey(id), JSON.stringify({ savedAt: Date.now(), data: dataObj }));
    invalidateRuntimeOverride(id);
  }
  function clearOverride(id) {
    localStorage.removeItem(overrideKey(id));
    invalidateRuntimeOverride(id);
  }

  // For the onboarding "Database Source" panel — one row per known database,
  // regardless of whether it has an override yet.
  function listStatuses() {
    return DATABASES.map(d => {
      const env = _readEnvelope(d.id);
      return { id: d.id, label: d.label, hasOverride: !!env, savedAt: env?.savedAt || null };
    });
  }

  function _docsResourceUrl(path) {
    if (!LOCAL_DB_SCRIPT_URL || typeof URL === 'undefined') return path;
    try { return new URL('../' + String(path || '').replace(/^\/+/, ''), LOCAL_DB_SCRIPT_URL).href; }
    catch { return path; }
  }

  function normalizeNpcSpeciesId(value) {
    return String(value || '').trim().toLowerCase().replace(/_/g, '-');
  }

  function _applyNpcSpeciesOverridesInPlace(npcDatabase, speciesOverrides) {
    if (!npcDatabase || !Array.isArray(npcDatabase.npcs)) return npcDatabase;
    const overrides = speciesOverrides?.npcs; // Reviewed npcId -> authoritative species/avatar entries applied below.
    if (!overrides || typeof overrides !== 'object') return npcDatabase;
    for (const npc of npcDatabase.npcs) {
      const override = overrides[npc?.id]; // Named correction for this record, if one is explicitly reviewed.
      const species = normalizeNpcSpeciesId(override?.species); // Canonical species id shared by NPC identity, dialogue, portrait, and world rendering.
      if (!species) continue;
      const displayName = String(override?.displayName || '').trim(); // Used to migrate player-facing named-NPC labels even when a stale local database overrides the repo record.
      if (displayName) npc.name = displayName;
      if (override?.wildernessRoaming?.zoneId) {
        npc.wildernessRoaming = JSON.parse(JSON.stringify(override.wildernessRoaming)); // Named NPC-only roaming policy consumed by the shared walker target override.
      }

      const avatarExport = override?.avatarExport;
      if (avatarExport && typeof avatarExport === 'object' && !Array.isArray(avatarExport)) {
        const authoredAppearance = avatarExport.appearance && typeof avatarExport.appearance === 'object' && !Array.isArray(avatarExport.appearance)
          ? JSON.parse(JSON.stringify(avatarExport.appearance))
          : null; // Exact Character Studio appearance supplied by the reviewed sidecar, when present.
        if (authoredAppearance) npc.appearance = authoredAppearance;
        if (Object.prototype.hasOwnProperty.call(avatarExport, 'equippedCosmetics')) {
          npc.equippedCosmetics = JSON.parse(JSON.stringify(avatarExport.equippedCosmetics ?? []));
        }
        if (Object.prototype.hasOwnProperty.call(avatarExport, 'appliedDyes')) {
          npc.appliedDyes = JSON.parse(JSON.stringify(avatarExport.appliedDyes ?? {}));
        }
        if (Object.prototype.hasOwnProperty.call(avatarExport, 'restingExpression')) {
          npc.restingExpression = avatarExport.restingExpression ?? null;
        }
        if (Object.prototype.hasOwnProperty.call(avatarExport, 'clothingPatterns')) {
          npc.clothingPatterns = JSON.parse(JSON.stringify(avatarExport.clothingPatterns ?? {}));
        }
        npc.avatarEditor = {
          ...(npc.avatarEditor || {}),
          sourceFormat: 'npc_avatar_editor_export',
          rawExport: JSON.parse(JSON.stringify(avatarExport)),
        }; // Prevents stale raw avatar exports from winning over the newly-authored repo default in Character Studio.
        const authoredGender = String(authoredAppearance?.gender || '').trim();
        if (authoredGender) npc.gender = authoredGender;
      }

      npc.species = species;
      npc.appearance = { ...(npc.appearance || {}), speciesId: species };
      if (override?.kind === 'animal') {
        npc.creatureKind = species;
        npc.appearance.creatureKind = species;
        npc.appearance.avatarType = 'animal';
      } else if (override?.kind === 'bipedal-monster' && override.bipedalMonsterRig?.sprite) {
        // Keep ordinary NPC identity and GLB limbs; only its painted body/neck use creature presentation.
        delete npc.creatureKind;
        const hybrid = JSON.parse(JSON.stringify(override.bipedalMonsterRig)); // Shared named-NPC profile used by preview, gameplay, and the rig inspector.
        npc.bipedalMonsterRig = hybrid;
        npc.appearance.bipedalMonsterRig = hybrid;
        npc.appearance.avatarType = 'bipedal-monster';
        const furColor = hybrid.materials?.body?.color; // Only this NPC's model uses its author-specified fur tint.
        if (/^#[0-9a-f]{6}$/i.test(String(furColor || ''))) {
          npc.appearance.bodyColors = { ...(npc.appearance.bodyColors || {}), A: { hex: furColor } };
        }
        delete npc.appearance.creatureKind;
        delete npc.appearance.animalKind;
        delete npc.appearance.chatheadCreatureKind;
      } else {
        delete npc.bipedalMonsterRig;
        delete npc.appearance.bipedalMonsterRig;
        delete npc.creatureKind;
        delete npc.appearance.creatureKind;
        delete npc.appearance.animalKind;
        delete npc.appearance.chatheadCreatureKind;
        if (npc.appearance.avatarType === 'animal') delete npc.appearance.avatarType;
      }
    }
    return npcDatabase;
  }

  function applyNpcSpeciesOverrides(npcDatabase, speciesOverrides) {
    if (!npcDatabase || !Array.isArray(npcDatabase.npcs)) return npcDatabase;
    const merged = JSON.parse(JSON.stringify(npcDatabase)); // Non-mutating copy keeps imported/local source data independently recoverable for normal composition callers.
    return _applyNpcSpeciesOverridesInPlace(merged, speciesOverrides);
  }

  async function _loadNpcSpeciesOverrides() {
    if (npcSpeciesOverridesCache) return npcSpeciesOverridesCache;
    if (npcSpeciesOverridesPromise) return npcSpeciesOverridesPromise;
    if (!NATIVE_FETCH) return null;
    npcSpeciesOverridesPromise = NATIVE_FETCH(_docsResourceUrl(NPC_SPECIES_OVERRIDES_PATH))
      .then(response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then(data => {
        npcSpeciesOverridesCache = data;
        return data;
      })
      .catch(error => {
        console.warn('[LocalDBOverrides] Could not load NPC species overrides:', error);
        return null;
      })
      .finally(() => { npcSpeciesOverridesPromise = null; });
    return npcSpeciesOverridesPromise;
  }

  async function _loadCreatureBestiary() {
    if (creatureBestiaryCache) return creatureBestiaryCache;
    if (creatureBestiaryPromise) return creatureBestiaryPromise;
    if (!NATIVE_FETCH) return null;
    creatureBestiaryPromise = NATIVE_FETCH(_docsResourceUrl(CREATURE_BESTIARY_PATH))
      .then(response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then(data => {
        creatureBestiaryCache = data;
        return data;
      })
      .catch(error => {
        console.warn('[LocalDBOverrides] Could not load creature bestiary for NPC species:', error);
        return null;
      })
      .finally(() => { creatureBestiaryPromise = null; });
    return creatureBestiaryPromise;
  }

  function _creatureFor(speciesId) {
    const id = normalizeNpcSpeciesId(speciesId); // Canonical lookup key used against the mirrored creature bestiary.
    return (creatureBestiaryCache?.creatures || []).find(creature => normalizeNpcSpeciesId(creature?.id) === id) || null;
  }

  function _isCreatureSpecies(speciesId) {
    return !!_creatureFor(speciesId);
  }

  function _listCreatures() {
    return Array.isArray(creatureBestiaryCache?.creatures) ? [...creatureBestiaryCache.creatures] : [];
  }

  function _overrideForNpc(npcId) {
    return npcSpeciesOverridesCache?.npcs?.[npcId] || null;
  }

  function _assetUrl(path) {
    return path ? _docsResourceUrl(path) : '';
  }

  const npcSpeciesRegistryReady = Promise.all([_loadNpcSpeciesOverrides(), _loadCreatureBestiary()]); // Lets runtime/editor bridges wait until animal ids and metadata are available.

  function _isNpcDatabaseRequest(input) {
    const raw = typeof input === 'string' ? input : input?.url; // Fetch input normalized so both Request objects and string URLs are supported.
    if (!raw || typeof URL === 'undefined') return false;
    try {
      const href = typeof location !== 'undefined' ? location.href : LOCAL_DB_SCRIPT_URL; // Base URL used for relative Character Studio/game fetches.
      return new URL(raw, href).pathname.endsWith('/config/npcs/hobunji-starter-npc-database.json');
    } catch {
      return String(raw).replace(/\\/g, '/').endsWith('config/npcs/hobunji-starter-npc-database.json');
    }
  }

  function _installNpcDatabaseFetchComposition() {
    const priorFetch = window.fetch; // Existing fetch implementation retained for every request except the repo NPC database JSON.
    if (typeof priorFetch !== 'function' || priorFetch.__hobunjiNpcSpeciesComposition) return;
    const wrappedFetch = async function fetchWithNpcSpeciesComposition(input, init) {
      const response = await priorFetch.call(this, input, init); // Original network response preserved when composition is irrelevant or unavailable.
      if (!_isNpcDatabaseRequest(input) || !response?.ok || typeof Response === 'undefined') return response;
      try {
        const [overrides, speech] = await Promise.all([_loadNpcSpeciesOverrides(), _loadSharedDialogueSources()]); // Shared metadata also follows direct NPC JSON fetches, not only LocalDBOverrides.loadDatabase.
        if (!overrides && !speech) return response;
        const data = await response.clone().json(); // Clone keeps the original response recoverable if JSON/composition fails.
        let composed = overrides ? applyNpcSpeciesOverrides(data, overrides) : data; // Existing species/avatar behavior is retained when optional speech fails.
        if (speech) composed = applySharedDialogue(composed, speech[0], speech[1]); // Direct game/authoring fetches receive the identical personality/character dialogue scopes.
        const headers = typeof Headers !== 'undefined' ? new Headers(response.headers) : undefined; // Carries normal response metadata without stale body length.
        headers?.delete?.('content-length');
        headers?.set?.('content-type', 'application/json');
        return new Response(JSON.stringify(composed), {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      } catch (error) {
        console.warn('[LocalDBOverrides] Could not compose NPC species/avatar overrides into direct database fetch:', error);
        return response;
      }
    };
    wrappedFetch.__hobunjiNpcSpeciesComposition = true;
    wrappedFetch.__hobunjiNpcSpeciesOriginal = priorFetch;
    window.fetch = wrappedFetch;
  }

  function _installNamedAnimalNpcModule() {
    if (typeof document === 'undefined' || !LOCAL_DB_SCRIPT_URL) return;
    if (document.querySelector('script[data-hobunji-named-animal-npc="1"]')) return;
    const moduleUrl = new URL('named-animal-npc.js?v=20261213coatInversion4', LOCAL_DB_SCRIPT_URL).href; // Shared bridge URL resolved next to local-db-overrides.js in docs/js/; explicit version prevents a stale 200px world-animal bridge after deploy.
    if (document.readyState === 'loading' && typeof document.write === 'function') {
      document.write(`<script src="${moduleUrl}" data-hobunji-named-animal-npc="1"><\/script>`); // Parser-synchronous load guarantees global assignment hooks exist before later avatar/game scripts execute.
      return;
    }
    const script = document.createElement('script'); // Fallback for tools/pages that load LocalDBOverrides after document parsing has completed.
    script.src = moduleUrl;
    script.async = false;
    script.dataset.hobunjiNamedAnimalNpc = '1';
    script.onerror = () => console.warn('[LocalDBOverrides] Could not load named-animal-npc.js');
    (document.head || document.documentElement)?.appendChild(script);
  }

  // Loads one database without any cross-database post-processing. Used by
  // loadDatabase() itself so NPC/shop composition cannot recurse.
  async function _loadRawDatabase(id) {
    const def = dbById(id); // Used to resolve the repo path for this database id.
    if (!def) throw new Error('Unknown database id: ' + id);
    if (getSourceMode() === 'local') {
      const override = getOverride(id); // Used as the opted-in local source when one exists.
      if (override) {
        window.DevCompanion?.noteConfigAccess?.(def.repoPath, { kind: 'override', source: 'local-override', status: 'local', note: `${def.label} served from the local override instead of the repo file` }); // Dev Companion's config log would otherwise never see this read (no fetch happens).
        return override;
      }
    }
    const repoUrl = _docsResourceUrl(def.repoPath); // Resolve from local-db-overrides.js, not the current page, so nested docs/tools editors load the same repo database as docs/index.html.
    const resp = await fetch(repoUrl, id === 'attackValues' ? { cache: 'no-cache' } : undefined); // Revalidate combat tuning at boot; a cached JSON must not override newer runtime timing defaults.
    if (!resp.ok) throw new Error('Failed to fetch ' + def.repoPath + ' (' + resp.status + ')');
    return resp.json();
  }

  function _dialogueConditionsForMaps(mapIds) {
    return {
      weekdays: [], seasons: [], weather: [], timesOfDay: [], encounter: [],
      maps: Array.isArray(mapIds) ? [...mapIds] : [], stations: [], playerSpecies: [],
      relationship: { min: null, max: null },
    };
  }

  function _safeDialogueId(value) {
    return String(value || 'shop').replace(/[^a-zA-Z0-9_]+/g, '_');
  }

  // Builds a runtime-compatible Shop or Chat tree. The Access Shop node is
  // stored as a normal choice node plus editorType metadata, so old runtime
  // builds still understand it. The parent Shop choice also carries openShop
  // directly, making access a single click while retaining the visual graph edge.
  function _buildShopOrChatTree(poolId, shop, sellerId) {
    const idStem = `${_safeDialogueId(poolId)}_${_safeDialogueId(sellerId)}`; // Used to keep generated tree/node ids deterministic per seller and pool.
    const choiceNodeId = `n_shop_or_chat_${idStem}`; // Used as the generated tree's entry choice node.
    const accessNodeId = `n_access_shop_${idStem}`; // Used as the visible Access Shop graph node and fallback runtime target.
    const access = shop?.dialogueAccess || {}; // Used to gate fixed shopkeepers to their business map.
    const businessMaps = access.roaming ? [] : (access.businessMaps || []); // Used as map conditions; roaming merchants intentionally remain unrestricted.
    return {
      id: `tree_shop_or_chat_${idStem}`,
      label: 'Shop or Chat',
      trigger: 'interact',
      priority: 50,
      entryNode: choiceNodeId,
      generatedFromShopAccess: true,
      shopPool: poolId,
      conditions: _dialogueConditionsForMaps(businessMaps),
      excludeConditions: _dialogueConditionsForMaps([]),
      nodes: [
        {
          id: choiceNodeId,
          type: 'choice',
          choices: [
            {
              label: shop.accessLabel || 'Shop',
              next: accessNodeId,
              actions: [{ type: 'openShop', pool: poolId, sourceNodeId: accessNodeId }],
            },
            {
              label: 'Chat',
              actions: [{ type: 'startChat' }],
            },
          ],
          tags: [],
        },
        {
          id: accessNodeId,
          type: 'choice',
          editorType: 'accessShop',
          shopPool: poolId,
          choices: [{ label: 'Access shop', actions: [{ type: 'openShop', pool: poolId }] }],
          tags: [],
        },
      ],
    };
  }

  // Shop Stock owns the seller/pool/business relationship. Compose its
  // deterministic authoring trees into the NPC database at load time instead
  // of duplicating that relationship by hand in a second giant JSON file.
  function applyShopDialogueAccess(npcDatabase, shopStock) {
    if (!npcDatabase || !Array.isArray(npcDatabase.npcs)) return npcDatabase;
    const merged = JSON.parse(JSON.stringify(npcDatabase)); // Used as a non-mutating NPC database copy returned to the game/editor.
    const npcById = new Map(merged.npcs.map(npc => [npc.id, npc])); // Used to resolve Shop Stock seller ids to NPC records efficiently.
    const shops = shopStock?.shops || {}; // Used as the authoritative set of sale pools and dialogue-access metadata.

    for (const [poolId, shop] of Object.entries(shops)) {
      const access = shop?.dialogueAccess; // Used to decide whether this shop participates in NPC dialogue access.
      if (!access || !Array.isArray(access.sellerIds)) continue;
      if (!access.roaming && !(access.businessMaps || []).length) continue;
      for (const sellerId of access.sellerIds) {
        const npc = npcById.get(sellerId); // Used as the destination for this seller's generated Shop or Chat tree.
        if (!npc) {
          console.warn(`[LocalDBOverrides] Shop seller ${sellerId} for ${poolId} is missing from the NPC database.`);
          continue;
        }
        if (!Array.isArray(npc.dialogueTrees)) npc.dialogueTrees = [];
        const tree = _buildShopOrChatTree(poolId, shop, sellerId); // Used as the deterministic generated tree for this seller/pool pair.
        if (!npc.dialogueTrees.some(existing => existing.id === tree.id)) npc.dialogueTrees.push(tree);
      }
    }
    return merged;
  }

  // Ordinary shared speech uses the same entry/condition schema as an authored
  // dialogue tree. No second conversation renderer and no hardcoded NPC switches.
  function applySharedDialogue(npcDatabase, shared, personalities) {
    if (!npcDatabase || !Array.isArray(npcDatabase.npcs)) return npcDatabase;
    const families = shared?.personalityFamilies || {}; // Family-owned lines, keyed by the existing reaction profile IDs.
    const characters = shared?.characters || {}; // Named-NPC lines that take precedence over family lines when eligible.
    const profiles = personalities?.profiles || {}; // Valid profile IDs prevent misassigned/renamed families from leaking copy.
    const assignments = personalities?.assignments || {}; // The one existing NPC-to-family mapping, never duplicated here.
    const result = JSON.parse(JSON.stringify(npcDatabase)); // Keeps imported/local NPC authoring independent of inherited speech.
    function treesFor(entries, scope, ownerId) {
      if (!Array.isArray(entries)) return [];
      const seen = new Set(); // Prevents ambiguous dialogue history IDs within one authored owner.
      return entries.flatMap(entry => {
        const entryId = String(entry?.id || ''); // A stable authored ID scopes saved "heard" history per NPC.
        if (!/^[a-zA-Z0-9_-]+$/.test(entryId) || seen.has(entryId) || !String(entry?.text || '').trim()) return [];
        seen.add(entryId);
        const id = `shared_${scope}_${ownerId}_${entryId}`; // Namespaces history and node IDs across all speakers and families.
        const textNode = `${id}_text`; // Entry node for the standard text/continue dialogue renderer.
        const endNode = `${id}_end`; // Standard closing node; no special action handlers needed.
        return [{
          id, label: entry.label || entryId, trigger: 'interact', priority: Number.isFinite(entry.priority) ? entry.priority : 0,
          conditions: entry.conditions || {}, excludeConditions: entry.excludeConditions || {},
          visibility: entry.visibility || 'any', sharedDialogueScope: scope, sharedDialogueOwner: ownerId,
          entryNode: textNode, nodes: [{ id: textNode, type: 'text', text: entry.text, next: endNode }, { id: endNode, type: 'end' }],
        }];
      });
    }
    for (const npc of result.npcs) {
      if (!npc?.id) continue;
      const generatedChild = /^child_[a-z0-9]+$/i.test(npc.id); // Dynamic player children inherit the existing Child family just like ambient reactions.
      const assigned = assignments[npc.id] || (generatedChild ? 'child' : ''); // Explicit per-NPC family assignments always win.
      const familyId = profiles[assigned] ? assigned : null; // Unassigned special/story NPCs keep only their authored voice; do not silently give them generic Neighborly dialogue.
      npc.dialoguePersonalityFamily = familyId; // Inspector/Dev Companion can show which shared-voice family this NPC received.
      npc.sharedDialogueTrees = [
        ...treesFor(characters[npc.id], 'character', npc.id),
        ...(familyId ? treesFor(families[familyId], 'personality', familyId) : []),
      ]; // The picker reads these alongside authored NPC trees without modifying the canonical dialogueTrees array.
    }
    return result;
  }

  async function _loadSharedDialogueSources() {
    if (!sharedDialogueSourcesPromise) {
      sharedDialogueSourcesPromise = Promise.all([SHARED_DIALOGUE_PATH, PERSONALITY_PROFILES_PATH].map(async path => {
        const response = await fetch(_docsResourceUrl(path), { cache: 'no-store' }); // Shared copy is edited independently of NPC JSON, so never reuse a stale cached profile or line catalog.
        if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
        return response.json();
      })).catch(error => {
        sharedDialogueSourcesPromise = null; // A transient offline load must not permanently disable shared speech on later NPC/database loads.
        console.warn('[LocalDBOverrides] Could not load shared dialogue or personality assignments:', error);
        return null; // Missing optional shared copy must not block the existing NPC database or its unique dialogue.
      });
    }
    return sharedDialogueSourcesPromise;
  }

  function _scheduleTimeMinutes(value) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || ''));
    if (!match) return null;
    const hours = Number(match[1]); // Used to convert an authored HH:MM schedule time to minutes after midnight.
    const minutes = Number(match[2]); // Used with hours to compare schedule windows numerically.
    if (!Number.isFinite(hours) || !Number.isFinite(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
    return hours * 60 + minutes;
  }

  function _scheduleTimeString(minutes) {
    const normalized = ((Math.round(minutes) % 1440) + 1440) % 1440; // Used to serialize generated schedule boundaries back to HH:MM.
    return `${String(Math.floor(normalized / 60)).padStart(2, '0')}:${String(normalized % 60).padStart(2, '0')}`;
  }

  function _ruleRunsOnDay(rule, day) {
    if (rule?.day) return rule.day === day;
    if (Array.isArray(rule?.days)) return rule.days.includes(day);
    return true;
  }

  function _ruleActiveAt(rule, day, minute) {
    if (!rule || rule.contentIncomplete || !_ruleRunsOnDay(rule, day)) return false;
    const start = _scheduleTimeMinutes(rule.start ?? rule.from); // Used as the inclusive start of this authored schedule window.
    const end = _scheduleTimeMinutes(rule.end ?? rule.to); // Used as the exclusive end of this authored schedule window.
    if (start == null || end == null || start === end) return false;
    return start < end ? minute >= start && minute < end : minute >= start || minute < end;
  }

  function _ruleTargetMap(rule, hooks) {
    return rule?.mapId || rule?.area || hooks?.defaultMapId || '';
  }

  function _activeScheduleRule(npc, day, minute) {
    const rules = npc?.scheduleHooks?.rules || []; // Used in authored priority order, matching game.js's first-active-rule behavior.
    return rules.find(rule => _ruleActiveAt(rule, day, minute)) || null;
  }

  function _matchingStationRule(rule, stationId) {
    return !!rule && (rule.stationId === stationId || rule.sourceStationId === stationId);
  }

  function _applyStationRedirect(merged, redirect) {
    const npc = merged.npcs.find(entry => entry.id === redirect.npcId); // Used to scope the station redirect to one NPC instead of globally rewriting shared station ids.
    const hooks = npc?.scheduleHooks;
    if (!hooks || !redirect.fromStationId || !redirect.toStationId) return;
    for (const rule of hooks.rules || []) {
      if (!_matchingStationRule(rule, redirect.fromStationId)) continue;
      if (!rule.sourceStationId) rule.sourceStationId = redirect.fromStationId;
      rule.stationId = redirect.toStationId;
      if (redirect.mapId) rule.mapId = redirect.mapId;
      delete rule.c;
      delete rule.r;
      delete rule.position;
    }
    if (hooks.defaultStationId === redirect.fromStationId || hooks.defaultStationId === redirect.toStationId) {
      hooks.defaultStationId = redirect.toStationId;
      if (redirect.mapId) hooks.defaultMapId = redirect.mapId; // Keep fallback station/map pairs coherent after moving a resident's home station into a bedroom sub-map.
    }
  }

  function _applyPositionRedirect(merged, redirect) {
    const npc = merged.npcs.find(entry => entry.id === redirect.npcId); // Used to move one NPC's station-backed activity without rewriting the large town map file.
    const hooks = npc?.scheduleHooks;
    if (!hooks || !redirect.fromStationId || !Number.isFinite(redirect.c) || !Number.isFinite(redirect.r)) return;
    for (const rule of hooks.rules || []) {
      if (!_matchingStationRule(rule, redirect.fromStationId)) continue;
      if (!rule.sourceStationId) rule.sourceStationId = redirect.fromStationId;
      delete rule.stationId;
      rule.c = redirect.c;
      rule.r = redirect.r;
      if (redirect.mapId) rule.mapId = redirect.mapId;
    }
  }

  function _applyScheduleRuleRedirect(merged, redirect) {
    const npc = merged.npcs.find(entry => entry.id === redirect.npcId); // Used for room/home corrections that must match more narrowly than a station-wide redirect.
    const hooks = npc?.scheduleHooks;
    if (!hooks) return;
    const activityNeedle = String(redirect.activityIncludes || '').trim().toLowerCase();
    for (const rule of hooks.rules || []) {
      if (redirect.fromStationId && !_matchingStationRule(rule, redirect.fromStationId)) continue;
      const explicitMap = rule.mapId || rule.area || '';
      if (redirect.fromMapId && explicitMap !== redirect.fromMapId) continue;
      if (activityNeedle && !String(rule.activity || '').toLowerCase().includes(activityNeedle)) continue;
      if (redirect.fromActivity && String(rule.activity || '') !== String(redirect.fromActivity)) continue;
      if (redirect.fromStationId && !rule.sourceStationId) rule.sourceStationId = redirect.fromStationId;
      if (redirect.toStationId) rule.stationId = redirect.toStationId;
      else if (redirect.clearStationId) delete rule.stationId;
      if (redirect.toMapId) rule.mapId = redirect.toMapId;
      delete rule.area;
      delete rule.c;
      delete rule.r;
      delete rule.position;
      if (redirect.clearContentIncomplete) {
        delete rule.contentIncomplete;
        delete rule.contentIncompleteReason;
      }
    }
  }

  function _applyVisitorSchedule(merged, schedule) {
    const npc = merged.npcs.find(entry => entry.id === schedule.npcId); // Used to attach one authoritative recurring arrival/departure lifecycle to its NPC.
    if (!npc || !schedule.entrance || !Array.isArray(schedule.visits) || !schedule.visits.length) return;
    npc.visitorPresence = {
      entrance: { ...schedule.entrance },
      visits: schedule.visits.map(visit => ({ ...visit })),
    };
    const hooks = npc.scheduleHooks || (npc.scheduleHooks = {}); // Used to retain the existing schedule container while replacing Jubmir's always-present routine.
    hooks.defaultMapId = schedule.entrance.mapId;
    hooks.rules = (schedule.rules || []).map(rule => ({ ...rule, visitorScheduleOverride: true }));
    delete hooks.defaultStationId;
    delete hooks.defaultPosition;
    npc.agenda = []; // Used to prevent free-time planning from synthesizing an off-schedule town presence.
  }

  function _presenceBoundaries(choice, npcById, day) {
    const start = _scheduleTimeMinutes(choice.from); // Used as the beginning of the conditional social window.
    const end = _scheduleTimeMinutes(choice.to); // Used as the end of the conditional social window.
    if (start == null || end == null || start >= end) return [];
    const boundaries = new Set([start, end]); // Used to split only where a watched NPC could change schedule target.
    for (const npcId of choice.whenAnyNpcIds || []) {
      const watched = npcById.get(npcId);
      for (const rule of watched?.scheduleHooks?.rules || []) {
        if (!_ruleRunsOnDay(rule, day) || rule.contentIncomplete) continue;
        const ruleStart = _scheduleTimeMinutes(rule.start ?? rule.from);
        const ruleEnd = _scheduleTimeMinutes(rule.end ?? rule.to);
        if (ruleStart != null && ruleStart > start && ruleStart < end) boundaries.add(ruleStart);
        if (ruleEnd != null && ruleEnd > start && ruleEnd < end) boundaries.add(ruleEnd);
      }
    }
    return [...boundaries].sort((a, b) => a - b);
  }

  function _makePresenceRule(choice, day, from, to, visiting) {
    const target = visiting ? choice.whenPresent : choice.fallback; // Used to choose the family visit seat or the ordinary avoidance seat for this segment.
    return {
      day,
      from: _scheduleTimeString(from),
      to: _scheduleTimeString(to),
      mapId: target.mapId,
      stationId: target.stationId,
      seatRole: target.seatRole, // Any free seat of this role in mapId, picked at runtime.
      activity: target.activity || '',
      sourceStationId: choice.replaceStationId,
      generatedScheduleOverride: choice.id,
    };
  }

  function _applyPresenceChoice(merged, choice) {
    const npcById = new Map(merged.npcs.map(npc => [npc.id, npc])); // Used both for the target NPC and the family members whose schedules decide the destination.
    const npc = npcById.get(choice.npcId);
    const hooks = npc?.scheduleHooks;
    if (!hooks || !choice.id || !choice.replaceStationId || !choice.whenPresent || !choice.fallback) return;
    const rules = hooks.rules || [];
    let insertionIndex = rules.findIndex(rule => _matchingStationRule(rule, choice.replaceStationId) || rule.generatedScheduleOverride === choice.id); // Used to preserve the original rule priority relative to day-off rules.
    if (insertionIndex < 0) return;
    hooks.rules = rules.filter(rule => !_matchingStationRule(rule, choice.replaceStationId) && rule.generatedScheduleOverride !== choice.id);
    insertionIndex = Math.min(insertionIndex, hooks.rules.length);

    const generated = [];
    for (const day of NPC_SCHEDULE_WEEKDAYS) {
      const boundaries = _presenceBoundaries(choice, npcById, day);
      for (let i = 0; i + 1 < boundaries.length; i++) {
        const from = boundaries[i];
        const to = boundaries[i + 1];
        if (to <= from) continue;
        const probeMinute = from + (to - from) / 2; // Used to inspect the stable schedule state within this boundary-delimited segment.
        const visiting = (choice.whenAnyNpcIds || []).some(npcId => {
          const watched = npcById.get(npcId);
          const active = _activeScheduleRule(watched, day, probeMinute);
          return !!active && _ruleTargetMap(active, watched?.scheduleHooks) === choice.whenPresent.mapId;
        });
        const next = _makePresenceRule(choice, day, from, to, visiting);
        const prev = generated[generated.length - 1];
        if (prev && prev.day === next.day && prev.to === next.from && prev.mapId === next.mapId
          && prev.stationId === next.stationId && prev.seatRole === next.seatRole && prev.activity === next.activity) {
          prev.to = next.to;
        } else {
          generated.push(next);
        }
      }
    }
    hooks.rules.splice(insertionIndex, 0, ...generated);
  }

  // Applies small, reviewable NPC corrections after loading either the repo
  // database or a local editor override. This keeps map movement, living/dead
  // state, and relationship-aware routine policy out of game.js while avoiding
  // direct hand-edits to the very large NPC database for every town tweak.
  function applyNpcScheduleOverrides(npcDatabase, scheduleOverrides) {
    if (!npcDatabase || !Array.isArray(npcDatabase.npcs) || !scheduleOverrides) return npcDatabase;
    const merged = JSON.parse(JSON.stringify(npcDatabase)); // Used as a non-mutating NPC database copy for composed runtime schedules.
    const removedNpcIds = new Set(scheduleOverrides.removeNpcIds || []); // Used to remove authoritative deceased/invalid records before any schedule logic can spawn them.
    if (removedNpcIds.size) merged.npcs = merged.npcs.filter(npc => !removedNpcIds.has(npc.id));
    for (const override of scheduleOverrides.personalityOverrides || []) {
      const npc = merged.npcs.find(entry => entry?.id === override?.npcId); // Composes the explicit personality axes without rewriting unrelated NPC data.
      if (npc && override.personality) npc.personality = { ...npc.personality, ...override.personality };
    }
    for (const redirect of scheduleOverrides.stationRedirects || []) _applyStationRedirect(merged, redirect);
    for (const redirect of scheduleOverrides.positionRedirects || []) _applyPositionRedirect(merged, redirect);
    for (const redirect of scheduleOverrides.ruleRedirects || []) _applyScheduleRuleRedirect(merged, redirect);
    for (const replacement of scheduleOverrides.scheduleReplacements || []) {
      const npc = merged.npcs.find(entry => entry?.id === replacement?.npcId); // Used to replace a small NPC's complete home routine without rewriting the giant source database.
      if (!npc || !replacement?.scheduleHooks) continue;
      npc.scheduleHooks = JSON.parse(JSON.stringify(replacement.scheduleHooks));
      if (replacement.defaultPosition) npc.defaultPosition = JSON.parse(JSON.stringify(replacement.defaultPosition));
    }
    for (const schedule of scheduleOverrides.visitorSchedules || []) _applyVisitorSchedule(merged, schedule);
    for (const choice of scheduleOverrides.presenceChoices || []) _applyPresenceChoice(merged, choice);
    return merged;
  }

  // Keeps subjective dialogue copy cleanup out of the giant generated NPC
  // database while preserving the original phrase-pool ids, conditions, and
  // heard-entry tracking. Only explicitly-listed entry ids are changed.
  function applyNpcPlayerNicknameOverrides(npcDatabase, nicknameOverrides) {
    if (!npcDatabase || !Array.isArray(npcDatabase.npcs)) return npcDatabase;
    const replacements = nicknameOverrides?.replacements; // Used as the reviewed entry-id -> replacement-text map.
    if (!replacements || typeof replacements !== 'object') return npcDatabase;
    const merged = JSON.parse(JSON.stringify(npcDatabase)); // Used so local editor/source data is never mutated in place.
    for (const npc of merged.npcs) {
      for (const pool of npc?.phrasePools || []) {
        for (const entry of pool?.entries || []) {
          if (!entry?.id || !Object.prototype.hasOwnProperty.call(replacements, entry.id)) continue;
          const replacement = replacements[entry.id]; // Used to reject malformed non-string override values without damaging authored dialogue.
          if (typeof replacement === 'string' && replacement.trim()) entry.text = replacement;
        }
      }
    }
    return merged;
  }

  // What game.js/combat-config-loader.js actually call at boot in place of a
  // bare fetch(repoPath): local override wins only when the player has opted
  // into 'local' source mode AND actually saved one for this id; otherwise
  // (repo mode, or local mode with nothing saved yet) falls through to a
  // normal fetch of the real file, so a fresh browser profile with no
  // overrides behaves identically to before this system existed.
  async function loadDatabase(id) {
    const data = await _loadRawDatabase(id); // Used as the selected raw local/repo database before optional composition.
    if (id !== 'npcDatabase') return data;
    let composed = data; // Used to carry independent species, schedule, nickname, and shop composition forward even if any optional source fails.
    try {
      composed = applyNpcSpeciesOverrides(composed, await _loadNpcSpeciesOverrides()); // Makes npc.species and reviewed avatar defaults authoritative before any downstream dialogue/avatar consumer sees the record.
    } catch (error) {
      console.warn('[LocalDBOverrides] Could not compose NPC species/avatar overrides:', error);
    }
    try {
      const resp = await fetch(NPC_SCHEDULE_OVERRIDES_PATH); // Used to load small repo-authored schedule corrections independently of local database selection.
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      composed = applyNpcScheduleOverrides(composed, await resp.json());
    } catch (error) {
      console.warn('[LocalDBOverrides] Could not compose NPC schedule overrides:', error);
    }
    try {
      const resp = await fetch(NPC_PLAYER_NICKNAME_OVERRIDES_PATH); // Used to apply reviewed dialogue-copy fixes without rewriting the giant NPC database.
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      composed = applyNpcPlayerNicknameOverrides(composed, await resp.json());
    } catch (error) {
      console.warn('[LocalDBOverrides] Could not compose NPC player nickname overrides:', error);
    }
    try {
      const speech = await _loadSharedDialogueSources(); // Config-backed inherited lines remain separate from the giant NPC database and local overrides.
      if (speech) composed = applySharedDialogue(composed, speech[0], speech[1]);
    } catch (error) {
      console.warn('[LocalDBOverrides] Could not compose shared NPC dialogue:', error);
    }
    try {
      const shopStock = await _loadRawDatabase('shopStock'); // Used to compose shopkeeper access trees into the loaded NPC database.
      composed = applyShopDialogueAccess(composed, shopStock);
    } catch (error) {
      console.warn('[LocalDBOverrides] Could not compose Shop or Chat dialogue trees:', error);
    }
    try {
      composed = window.BanubuQuestContent?.mergeDialogueTreesIntoDatabase?.(composed) || composed; // Used to make the five-stage quest editable without hand-rewriting the giant starter NPC database.
    } catch (error) {
      console.warn('[LocalDBOverrides] Could not compose Banubu quest dialogue:', error);
    }
    return composed;
  }

  window.LocalDBOverrides = {
    DATABASES,
    getSourceMode, setSourceMode,
    hasOverride, getOverride, getRuntimeOverride, setOverride, clearOverride,
    listStatuses, loadDatabase,
    applyShopDialogueAccess,
    applySharedDialogue,
    applyNpcScheduleOverrides,
    applyNpcPlayerNicknameOverrides,
    applyNpcSpeciesOverrides,
  };

  window.HobunjiNpcSpeciesRegistry = {
    ready: npcSpeciesRegistryReady,
    normalizeSpeciesId: normalizeNpcSpeciesId,
    creatureFor: _creatureFor,
    isCreatureSpecies: _isCreatureSpecies,
    listCreatures: _listCreatures,
    overrideForNpc: _overrideForNpc,
    assetUrl: _assetUrl,
    applyNpcSpeciesOverrides,
  };

  _installNpcDatabaseFetchComposition();
  _installNamedAnimalNpcModule();
})();