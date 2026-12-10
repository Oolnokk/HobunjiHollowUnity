# Combat balance data register

**Baseline:** main at `ce112c2ce523e8c52d44903a84840aec90e7feca`  
**Scope:** data entry only. This is a snapshot, not runtime configuration, a proposed balance patch, or an automated combat simulator. No changes to the game, tests, saves, or settings. Existing balance PR #2574 is deliberately separate.

## How to read this register

- **Calculated:** an extreme was reproduced from baseline production formulas and the listed constraints. This is not proof that the complete build is optimal, obtainable, or dominant during play.
- **Authored:** a current value or relationship is confirmed in source. Its comparative balance has not been established.
- **Unmeasured:** a potential interaction is recorded for investigation; no numerical conclusion yet.

Each ID identifies an issue or question, not an instruction to nerf it. Numbers in different channels cannot be summed or ranked as though they were the same measure. No target values have been chosen.

## 1. Calculated conditional extremes

All accessory searches below use the 11-point Attunement ceiling (8 base plus three distinct Lich hearts), allow duplicate copies, and enumerate the relevant IDs for each objective separately. Copies are assumed to be obtainable; acquisition constraints and unrelated perks are not jointly optimized. The companion cases use a trained Gar-wolf with a legal training-point allocation, rank V Sicced at six uncancelled planar points, an appropriate pounce focus, and the marked target. They exclude the animal's native damage, species attack timing, additional mastery effects, and encounter uptime.

| ID | Channel | Current conditional extreme | Configuration | Drawbacks / unverified constraints | Status |
|---|---|---:|---|---|---|
| B01 | Companion Footing | 27.936× | Five Companion Poise, Sicced V, Stagger focus, Staggering Blows V | Focus sacrifices Health damage and buildup; marks and training required | Calculated |
| B02 | Companion Health | 17.0235× | Five Engraved Whistles, Sicced V, Power focus, Sharpened Claws V | Focus sacrifices Footing and buildup | Calculated |
| B03 | Companion afflictions | 26.19× | Five Engraved Whistles, Sicced V, Afflict focus, Festering Wounds V | Focus sacrifices other hit channels | Calculated |
| B04 | Ranged Health | 10.08× | Glass Fang, Berserker's Bargain, two Shatterhearts, Gambler's Eye; below 35% Health, prone target | Health vulnerability, reduced healing, slower projectiles | Calculated |
| B05 | Melee Health | 8.4× | Glass Fang, Berserker's Bargain, three Shatterhearts; below 35% Health, prone target | Health vulnerability and reduced healing | Calculated |
| B06 | Heavy Footing | 10.4× | Seven Lead Knuckles and four Unstable Balance | Heavy Stamina costs and incoming Footing penalties | Calculated |
| B07 | Outgoing affliction gear | 4× | Five Venomous Blood | Incoming affliction drawbacks; no native Attack Power included | Calculated |
| B08 | Effective direct Health | 14.5× | Three False Courage, Guardian's Brooch, Icon of Nao'ung | Incoming Footing penalties; effective direct Health only, not all damage | Calculated |
| B09 | Attack speed | 2.75× | Five Bloodrush | Resource costs; does not include weapon or potion speed | Calculated |
| B10 | Attack Stamina efficiency | 4× | Five Fighter's Belts | Does not include special heavy, alchemy, weapon or other action costs | Calculated |

The raw snapshot includes the winning allocations, cost, and number of allocations evaluated for each objective. Each maximum is a separate build.

## 2. Mastery data — record every attack and every rank

The accompanying [combat-build-values.json](combat-build-values.json) contains 50 attack/type groups: the available player ability trees and the animal attack/type combinations obtained from the authored attack-values creature subset. Each rank has its own option IDs pointing to full numerical payloads, not just mastery names. There are 101 distinct option payload records and 5,193 rank-option assignments.

| ID | Issue / comparison | Authored observation | Missing comparison | Status |
|---|---|---|---|---|
| M01 | Repeated direct damage mastery | All five rank rows can expose previously authored options for that attack; non-default choices require lessons | Best damage per committed action versus other choices at the same rank | Authored |
| M02 | Repeated Health affliction mastery | Ordinary and conditional affliction coefficients are stored independently of direct Health damage | Actual applied buildup, decay, burst conversion and damage over time per rank | Authored |
| M03 | Stamina suppression | Wounding, winded, infection and shattered effects can be specialized independently | Recovery, enemy attack uptime and resistance per rank | Authored |
| M04 | Heavy versus quick mastery | Rank choices contain different categories of damage, cost, range and conditional bonuses | Equal-rank effectiveness across attack types | Authored |
| M05 | Quick Attack secondary condition | Rank V allows an additional condition; bonus depends on how many conditions hold | Actual uptime and overlap of conditions, especially cooperative triggers | Unmeasured |
| M06 | Finisher versus ordinary combo | Separate finisher mastery rows exist | Effect per combo cycle rather than per individual hit | Authored |
| M07 | Defensive mastery | Counter Shield and Blink Dodge have cooldown, cost, absorption and mobility choices | Effective defense uptime, invulnerability and stamina sustainability | Authored |
| M08 | Animal mastery | Separate sharp, blunt and biological options; five ranks | Compare individual attacks, species and ranks, including non-pounce special attacks and passive ticks | Authored |
| M09 | Mastery/enchantment tradeoff | Each net planar point reduces mastery effect power by 10% while increasing planar enchantment effect power by 10% | Equal-investment comparison of pure mastery, pure planar and mixed builds | Authored |
| M10 | Acquisition | Additional choices require lessons at their respective rank and damage type | Actual time and availability for fully specialized five-rank builds | Unmeasured |

The snapshot covers the catalog rows, not all species/attack availability. Additional creatures, flying dive/boulder attacks, rear kicks, swarm, conditional mastery procs and actual cooldowns require their own runtime availability checks. Mastery channel extrema are isolated rank selections by effect magnitude; they are not whole-build scores.

## 3. Footing and recovery

| ID | Current data | Source | Status |
|---|---|---|---|
| F01 | Default Footing cap: 100 | scratchbones-config.js | Authored |
| F02 | Shared incoming Footing damage scale: 2× | footing-damage-recovery-bridge.js | Authored |
| F03 | Base stagger: 0.1 s; max stagger: 1 s; max reached at 1% remaining Footing | scratchbones-config.js | Authored |
| F04 | Standing Footing recovery delayed 1.5 s after successful loss | footing-damage-recovery-bridge.js | Authored |
| F05 | Baseline standing recovery rate: maximum Footing / 3 s; prone recovery rate multiplier: 2 | footing-damage-recovery-bridge.js | Authored |
| F06 | Temporary knockdown incoming attack multiplier: 1.75×; zero-Footing prone: 2.5× | resource-system.js | Authored |
| F07 | True zero-Footing prone recovery depends on replenishing Footing and then completing get-up; not a fixed one-second knockdown | game.js; footing recovery regression test | Authored |
| F08 | Ordinary attack self-Footing costs are not a general balance rule; Living Gust has special self-Footing behavior | combat-enchantments.js; ordinary attack paths | Authored |
| F09 | Partial Footing depletion versus full break | Need value of partial stagger, recovery and lost action windows at each mastery rank | Unmeasured |
| F10 | Footing capacity and attack self-cost | Record design topics only: larger base cap, self-Footing expenditure, stronger partial depletion reward, shorter knockdown | Unmeasured |

No new values for F09–F10 have been adopted.

## 4. Remaining build-system data entries

The raw [combat-build-values.json](combat-build-values.json) and [combat-build-support-values.json](combat-build-support-values.json) provide source-backed authored values for these domains, where available. Unmeasured rows are intentionally left unresolved rather than filled with estimates.

| ID | System | Current observation / data | Balance question | Status |
|---|---|---|---|---|
| W01 | Weapon shape | 19 authored shape profiles; damage, speed, reach, efficiency, Attack Power | Compare damage and status buildup per second, per Stamina and per safe opening | Authored |
| W02 | Weapon metal | Six structural-metal profiles; separate material damage/speed/cost/status factors | Compare combinations with realistic attack typing | Authored |
| W03 | Foundry | 18 head and 17 shaft donor records; half head deviation blends into shaft stats | Search legal recipes and simultaneous benefits | Authored |
| W04 | Reinforcement | 24 authored ranks, 22 obtainable at this revision; 0.75–1.50 authored power range | Compare equal investment and rank, including normal weapons versus bound weapons | Authored |
| W05 | Fast status weapons | Standalone shape/material/type envelope reaches 37.8 nominal health-affliction tempo index for arsenical B'shuakauitl; not a per-second value | Real attack timeline, status coefficients and material feasibility | Calculated |
| W06 | Ranged | Default reload costs 85% of effective Stamina; special ammunition cap 8 | Loaded-start burst, projectile travel, reload vulnerability, ammo supply | Authored |
| P01 | Combat perks | 16 perks; points constrained by level, rank budget and tier gates | Optimize legal purchased ranks together with accessory-granted ranks | Authored |
| P02 | Resource economy | Accessory, perk, alchemy and mastery reductions operate through different paths | Zero/near-zero effective costs, enhanced-resource substitution and overdraw | Unmeasured |
| E01 | Sicced | Rank step 50%; base companion offense bonus 60%; six net planar points grant 1.6× planar power | Mark uptime, competing enchantments and companion control loops | Calculated (B01–B03) |
| E02 | Base enchantments | Mirrored, Spirit Heal, other on-hit grants | High-frequency hits versus actual damage, reserve caps and recovery | Authored |
| E03 | Enhanced Footing | Tempered Footing: +2% Attack Power per point and absorbs Footing damage; Resolute Footing is a stronger reserve | Interaction with partial depletion and status builds | Authored |
| E04 | Enhanced Stamina | Current, Unshackled, Weightless, Furious and other enhanced resources | Attack tempo, mobility, sustained reserves and triggering costs | Authored |
| E05 | Fey | Five authored illusion effects; buildup, chance and grant values recorded separately | Control uptime, action-triggered effects and stacking with ordinary statuses | Authored |
| A01 | Armor and clothing | Weight affects direct damage, Footing damage, dodge efficacy and combat movement; separate caps | Compare whole outfits and actual tradeoff costs | Authored |
| A02 | Alchemy | 50 recipes, five potency multipliers (1–1.6), Strength/Impact/Quickness/Fury and others | Consumable stacking, tolerance, uptime, acquisition and drawbacks | Authored |
| A03 | Rest, prayers, spouse perfume | Well Rested improves movement and recovery and amplifies food/potion stacks; prayer/recipe effects documented | Simultaneous buff uptime and compounding | Authored |
| A04 | Food/alcohol | Current consumables may add or suppress combat resources and stats | Full recipe and effect catalog, legal simultaneous stacks and consumption costs | Unmeasured |
| C01 | Companion general training | Offensive, defensive, recovery and revival ranks recorded | Point-budget tradeoffs across all training choices | Authored |
| C02 | Companion tactics | Relentless cooldown 0.75×, recovery 0.65×, Stamina cost 1.3×; focus redistributes hit channels | Compare actual committed attack frequency rather than cooldown alone | Authored |
| C03 | Species/genetics | Species perks and authored attack-value creature subset recorded | Full creature availability, growth, size, genotype, attack tags and native stats | Unmeasured |
| C04 | Companion defense/revival | Last Stand, mitigation, maximum resources and revives have independent multipliers | Team survival, owner downed state and companion revival loops | Authored |
| C05 | Mounts | Authored per-rank mounted speed, acceleration, maneuver, vault, damage, Stamina and burst tuning recorded | Actual velocity, mounted attack rate, accuracy and defensive opportunity | Authored |
| C06 | Coordinated attacks | Companion and player can contribute to a single target's Footing, status and conditional attacks | Cross Strike, ally control, aggro and multiplayer interactions | Unmeasured |
| X01 | Character species | Physical size, reach, movement and collision can affect attack results | Full species/gender legal build variations | Unmeasured |
| X02 | Enemy profiles | Different Health, Footing, attack frequency, defense and resistance alter the relative value of each build | Equal-progression comparison on single targets, groups and bosses | Unmeasured |
| X03 | Global optimization | Individual objectives have distinct winners; joint damage/survival/control optimization not run | Define comparison metrics before deciding whether an extreme is actually too strong | Unmeasured |

## 5. Scope boundaries

No gameplay balancing, combat simulator, or proposed Footing costs are part of this PR. The data files are reviewable snapshots, not a live settings registry. Do not automatically import or treat their values as an additional source of truth. The current game remains the authority; these records describe one pinned revision.

The list covers the known and suspected balance mechanisms identified so far. It does not establish that every imbalance has been found. Conditions such as item availability, actual attack timing, native damage routing and enemy behavior must be measured before declaring whole-build parity.

## 6. Standalone balance editor

[Open the balance editor](../tools/combat-balance-editor/index.html). Edit numeric values as an isolated draft, compare baseline and draft extrema with the same availability constraints, and export the draft as JSON. Rank-specific mastery overrides are separate from shared option changes. The solver includes per-channel trinket enumeration, rank-by-rank mastery extrema (including actual additive knockdown duration on qualifying procs), compatibility-checked modular weapon combinations, legal perk-point prerequisites, conditional companion offense and a normalized combined player melee direct-hit index. It does not simulate combat, guarantee item acquisition, or calculate all cross-system outcomes. Other authored fields are available for data entry only. No changes are applied to game data or saves.
