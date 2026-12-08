# Hostile area roster (experimental)

The canonical `hostileObjects` remains a native Set subclass. Every existing caller gets the full roster and native Set order. Only the local `updateHostiles` roster pass requests indexed candidates. The ordinary roaming-herd and exterior den-pack producers explicitly opt in through a transient factory option (`areaIndexOwned`); it is not retained on the entity or in saved data. All other producers remain uncertain, including special humanoids/headtakers, so cross-area cleanup remains intact. Current-area death repair, march exclusion, grazing index, and subsequent update order are unchanged. Remote ticks retain native traversal.

## Transfer ownership

`ActorRegistry.setActorArea(actor, areaId)` is the semantic owner for runtime hostile area moves (including synthetic parking identities). It writes the ordinary native field, then synchronously updates the existing index membership if the actor is tracked. No property accessor, proxy or polling is installed. Known runtime writer paths in Harlyao march (including native den transfer and restoration), Tzatzul nest relocation, Pingdort and Skeeri placement, bandit shelters, wilderness bandit sleeping, Porakaneki parking, ruin-room sleep/wake/disposal and mount relocation now use this owner. Isolated harnesses without the registry retain their prior assignment behavior. Scene/grid/position ownership stays with the respective producers. Other actors and pre-enrollment initial construction remain ordinary data. Unknown provenance or unusual descriptors stay conservative. Any new transfer of an opted-in animal must use this authority; never directly assign, delete, redefine, or bulk-copy areaId after enrollment, or bypass roster methods with Set.prototype calls.

Enable with `?hostileAreaIndex=1` or the existing Settings → Dev Tools → Opt-in performance A/B. Default off. The on-demand `ActorRegistry.hostileAreaIndex.audit()` compares recorded membership against actual plain properties and native Set membership; a detected violation locks the experiment off until reload. A/B calls it outside timed ON windows; the game also audits once per actual local area transition before its existing inactive-rig release pass. A detected violation invalidates an in-progress candidate iterator immediately, and later requests use native traversal. This is a boundary check, not a per-frame census. Enrolled actors that lose eligibility on a transfer (including same-area conversion) become uncertain. Extend producer provenance only after auditing transfer writers. 

The selected-area candidates retain native insertion order and rebuild only on relevant membership changes. A live iterator switches once to native Set traversal after the last visited ordinal on relevant mutation or area switch. Nested and stale lazy iterators fall back. The new conservative cutoff uses native traversal unless at least 256 entries and at least four times as many entries as candidates can be omitted. This reflects synthetic screening, not a guaranteed device crossover. No new frame loop or global per-frame census. The mode still incurs index maintenance when enabled and falls back, so measure full gameplay cost.

Mobile debug snapshot `hostileAreaIndex` exposes initial exclusions, completed stable-pass omissions, indexed/legacy passes, mutation fallbacks, rebuilds, transfers and auditBlocked. No default-on without matched native measurements.

## Native-property revision: synthetic sensitivity screening

Same isolated JavaScript test method as the historical review below (3 alternating windows, 4,000 iterations, µs/iteration). Measurements taken before tightening the small-roster cutoff; large rows still exercise the index. Checksums matched.

| Local / off-area ordinary / uncertain | Roster only, off → on | With three other scans, off → on |
| --- | ---: | ---: |
| 20 / 60 / 8 | 5.00 → 7.50 | 18.50 → 20.25 |
| 40 / 160 / 12 | 11.50 → 13.50 | 44.25 → 43.25 |
| 60 / 600 / 15 | 36.00 → 18.75 | 136.75 → 112.00 |
| 80 / 1200 / 20 | 67.25 → 25.25 | 242.50 → 194.75 |
| 80 / 0 / 20 | 6.25 → 6.50 | 21.50 → 22.25 |

Large off-area populations now show a gain even in the added-scan sensitivity fixture. These figures are not native gameplay timings. Repeat using `node scripts/benchmark-hostile-area-roster.js`; measure matched live multi-zone caches and high churn, including actual area transitions. No promise of noticeable FPS improvement.

## Historical review: removed accessor implementation

A synthetic JavaScript-isolate run of the production roster (not Chrome gameplay or a native device capture) timed stable passes with 0 or 3 additional full-roster area-field scans per iteration. Median of three alternating 4,000-iteration windows, microseconds/iteration:

| Local / off-area ordinary / uncertain | Roster only, off → on | With three other scans, off → on |
| --- | ---: | ---: |
| 20 / 60 / 8 | 5.75 → 9.25 | 22.25 → 30.25 |
| 40 / 160 / 12 | 13.50 → 15.50 | 50.75 → 67.25 |
| 60 / 600 / 15 | 40.00 → 22.00 | 157.50 → 187.00 |
| 80 / 1200 / 20 | 76.75 → 28.75 | 305.25 → 350.25 |
| 80 / 0 / 20 | 7.75 → 9.75 | 26.50 → 34.50 |

The isolated pass can improve on large off-area populations, but accessor-backed area reads can erase that improvement in other consumers. These are screening measurements, not predicted game FPS; the added scans are a sensitivity fixture, not a measured count of actual game scans. Reproduce independently using `node scripts/benchmark-hostile-area-roster.js` (native Node timings will vary). These results motivated replacing the accessor design. They no longer describe the current implementation.

## Ownership regression gate

`scripts/test-hostile-area-transfer-ownership.js` checks runtime sources (`docs/game.js` and `docs/js/**/*.js`) for direct literal area-field writes, common explicit bulk/descriptor writes, native Set mutation bypasses and unauthorized index provenance grants. It permits the one registry assignment, equivalent standalone-harness fallback expressions that call the registry when available, and individually documented non-hostile writes (player/dummy location, encounter/voice/NPC-target proxies). Construction-time object literals are not mutations. New hostile area writers must call `ActorRegistry.setActorArea`; bulk patches must route their area field through that owner separately. This is a source-policy regression guard, not a JavaScript alias/dataflow analyzer: arbitrary computed keys and opaque bulk patches are not proven safe by it. The boundary audit remains defense in depth. Ordinary den packs and roaming herds are still the only production index-provenance grants. No expansion to all actors, independent simulation cadence or synthetic parking-identity removal in this PR.

The production ruin-room test now exercises the real index through sleep, wake and disposal, using ordinary writable area data. Roster tests exercise same-area ownership demotion, audit of changed ownership, and fail-open behavior during a live candidate iterator. No per-frame global validation, getters, or additional scheduler loops are introduced.
