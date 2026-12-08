# Hostile area roster (experimental)

The canonical `hostileObjects` remains a native Set subclass. Every existing caller gets the full roster and native Set iteration/membership behavior. Only the local `updateHostiles` roster pass requests indexed candidates. The factory marks its own streamable animals using weak provenance, not a second lifetime registry. All unmarked actors (especially headtakers and special humanoids) remain in every candidate traversal, preserving cross-area cleanup. Current-area death repair, march exclusion, grazing index, and the subsequent update array remain unchanged.

Enable with `?hostileAreaIndex=1`. Default off. While enabled, the Set owner observes ordinary wildlife's existing writable, configurable enumerable `areaId` property. Normal assignments (including Object.assign, dormant-area writes and transfers) immediately move the existing membership record. Unsupported descriptors use legacy traversal; disabling restores plain writable data properties. Ownership contract: do not delete/redefine a tracked actor's areaId or bypass the Set owner with Set.prototype.add/delete/clear.call; use ordinary assignment and roster methods. The factory never converts these animals into cross-area Maskbound headtakers. Explicit `ActorRegistry.hostileAreaIndex.audit()` checks this contract and disables on detected violations; it is not polled per frame. Unknown producers always use the safe path. Remote ticks are unchanged.

The selected-area candidates are cached in native insertion order, invalidated only by relevant membership or area writes (or uncertain actors). A live iterator switches once to native Set traversal after the last global insertion ordinal if a death repair or another synchronous callback affects the candidate set or switches areas. This avoids repeated sorting during mutation-heavy frames. Lazy iterators created before a toggle and nested candidate requests safely fall back to the native Set. Re-add appends, same-area assignment is a no-op, deleted records are not retained, and runtime toggle changes during iteration are deferred until it closes. A low-savings heuristic uses the native Set whenever fewer than 16 entries or at most half the roster would be omitted; these are conservative unmeasured thresholds. No periodic full scan or new frame loop. Other consumers and the per-frame living/grazing classification remain unchanged; this is an area index, not full simulation-activity membership.

Mobile debug snapshot `hostileAreaIndex` exposes initial excluded candidates, completed stable-pass omissions, indexed/legacy passes, mutation fallbacks, rebuilds and transfers. Use fixed routes, cached multi-zone populations, steady and high-churn fixtures, and paired A/B driver CPU and frame timing. No default-on without matched native measurements. `initialExcluded` counts the initial candidate difference, not exact savings if membership changes during traversal. Property accessor overhead and mutation-time rebuilds must be included in performance comparisons.

## Review finding: accessor overhead is a merge/default-on blocker

A synthetic JavaScript-isolate run of the production roster (not Chrome gameplay or a native device capture) timed stable passes with 0 or 3 additional full-roster area-field scans per iteration. Median of three alternating 4,000-iteration windows, microseconds/iteration:

| Local / off-area ordinary / uncertain | Roster only, off → on | With three other scans, off → on |
| --- | ---: | ---: |
| 20 / 60 / 8 | 5.75 → 9.25 | 22.25 → 30.25 |
| 40 / 160 / 12 | 13.50 → 15.50 | 50.75 → 67.25 |
| 60 / 600 / 15 | 40.00 → 22.00 | 157.50 → 187.00 |
| 80 / 1200 / 20 | 76.75 → 28.75 | 305.25 → 350.25 |
| 80 / 0 / 20 | 7.75 → 9.75 | 26.50 → 34.50 |

The isolated pass can improve on large off-area populations, but accessor-backed area reads can erase that improvement in other consumers. These are screening measurements, not predicted game FPS; the added scans are a sensitivity fixture, not a measured count of actual game scans. Reproduce independently using `node scripts/benchmark-hostile-area-roster.js` (native Node timings will vary). Keep this PR draft and the mode off; do not merge on the strength of skip counts or isolated-pass timings. A plain-data-property index driven by an explicit, audited transfer owner would remove the getter-read penalty, but direct assignments and Object.assign in existing march, nest and other transition paths require complete ownership migration first. Do not remove the accessor while relying on unproven writer coverage.
