# Shared attack-pose math

`docs/js/combat/shared-attack-pose.js` (`window.SharedAttackPose`) is the single owner of
the code that turns an attack pose into this frame's tool and body channels. It is used by:

| Actor | Where it samples |
| --- | --- |
| Player | `game.js` `updateToolMesh` (authored pose, legacy thrust / chop / sweep), `weapon-tool-stances.js` `prepareCombatOptions` |
| Every `BanditCombat` humanoid — bandits, ghouls, skeletons, minions, liches, Porakaneki | `combat/combat-bandit.js` `updateBanditToolMesh`, `combat/enemy-weapon-stances.js` |

## What lives in it (edit here and the player and all enemies change together)

- `fourPhaseLerp` / `sequencedPoseLerp` — the neutral → windup → strike → hold → neutral timeline (and the `load` / `fire` ranged sequences). Mirrors the attack-animation editor's `poseAt()`.
- `STYLE_NEUTRAL_POSE` — each style's rest pose and the fallback for any channel a pose omits.
- `samplePose` — merge over the style neutral, power scaling, Backhand mirroring (`x`, `yaw`, `roll`, `bodyYaw`), midline-flip blend.
- `LEGACY_THRUST` / `LEGACY_SWEEP` / `LEGACY_CHOP_POSE` + `sampleLegacyThrust` / `sampleLegacySweep` — the old procedural arcs, written once; the stance baker (`legacyProceduralEndpoints`) reads the same numbers.
- `sampleSwing` — the player's style selection in one call: an authored pose for any style, else the legacy chop / sweep / thrust arc. The enemy renderer samples every swing through it and places the result exactly like the player's pose-driven branch.
- `bakeAttackEndpoints`, `effectiveDirSign`, `neutralInputForSigns` — how an attack is baked against a replacement Light/Heavy Neutral (power, `MeleePoseSpacing`, handedness).
- `swingTimeline` / `holdFrac` — the player's swing clock (post-strike hold, proportional return tail, wf/sf/hf).

Authored pose *data* (`attack-pose-templates.js`, `combat-combo.js`, the weapon stance JSON) was already shared; this module shares the code that plays it.

Which pose an attack plays has one source per ability, used by the player and every enemy alike: `Combat.comboStepPose(comboId, step)` for combo steps (bandits and lich casts too) and `Combat.quickAttackData.quickAttackPose()` for quick attacks. Both apply the editor's power rule, so callers pass power 1.

## The player's animations are authoritative

The player's attack animations as they were before this module existed (`game.js` `updateToolMesh`, `weapon-tool-stances.js`, commit `9855210`) are the intended look for the player **and** for enemies. `scripts/test-player-pose-golden.js` embeds that original math verbatim and fuzzes `SharedAttackPose` against it (poses, legacy thrust/chop, stance baking, the swing clock). If it fails, fix the module, not the reference.

Enemies therefore play the player's swing **clock** too: `swingTimeline` turns the staged action's windup/strike plus the ability's own `holdS` / `returnS` (the data `combat-combo.js` etc. hand the player's swing visual) into windup → strike travel → hold → eased return. The staged action ends at its strike, so `finishBanditAction` hands the rest of the timeline to `c._banditToolTail`, which `updateBanditToolMesh` keeps playing before resetting to the weapon's rest stance. A cancelled action (staggered mid-windup) and a Flasker throw reset immediately.

## What stays per-actor on purpose

- **Placement** of the sampled channels: the player's hand anchor, reticle orbit and species scaling vs. an enemy's own avatar anchor.
- **Where the elapsed time comes from**: the player's `toolSwingT` vs. an enemy's staged action + tail.

## Heavy weapons and dual-wield work for every actor

- **Heavy-weapon alternating Neutral.** `SharedAttackPose.bakeStanceSequence` holds the rule: a Heavy swing finishes ready on the opposite side, so a Backhand starts mirrored and returns to the regular idle, a Forehand does the inverse, and Light weapons never alternate. The player's `prepareCombatOptions` and every enemy's `EnemyWeaponStances` bake with it; the renderers sample the resulting `returnNeutral` / mirror signs, blend the hand anchor across the midline and flip the weapon sprite when the blend crosses it.
- **Dual-wield stance.** A weapon that `HobunjiHandToolGrips.isDualWieldWeapon` accepts rests in the authored `dualWieldMain` stance for the player and for enemies alike.
- **Dual-wield hands and weapons.** An enemy's `updateBanditToolMesh` evaluates `animationGripAt` with its own weapon key, so the hand mode (one-hand / two-hand / dual) comes from the weapon, and a dual-wield weapon rests with the grip state's `dualWieldIdleBlend` of 1. `dual-wield-weapon-visuals.js` keeps one state per actor (the player under a fixed key, every other actor keyed by its avatar root): each gets its own hidden-original plane, two duplicates with the plane-normal gap, the finished Neutral weapon mirrored across *that actor's* body, and the small main-hand lag. The shared attack-grip sampler identifies attack timelines: Windup/Strike use parallel clone motion (the main copy trails by 45 ms), while the sampled Neutral weight blends back into the reflected stance. That blend does not take the shortest arc: the weapon's turn direction follows which way the sprite faces, and the wrist blends only its grip-local correction on top of the weapon, so neither jumps when vertical aim turns the sprite past edge-on. Each hand keeps its own grip and clearance solve in parallel mode; Quick Throw retains its independent reflected-base gesture. Other action timelines and idle previews keep their existing behavior. The hand driver already resolved sockets through the actor's own record; the pre-render sync now covers every actor with duplicates and tears one down when its holder leaves the scene.

## Body sink (per-pose, in the attack animation editor)

`bodySink` is a pose channel — **percent of the avatar's total height** the whole body sits below standing — authored per Neutral / Windup / Strike and lerped by `samplePose` like every other channel (`sample.bodySink`). It is deliberately *not* in `POSE_KEYS` (the 7-channel schema stance matching compares); a missing value inherits the Neutral's, and an unauthored Neutral rests at `SharedAttackPose.idleBodySinkPct()` (`proceduralFeet.stanceDrop.heightFraction`).

- **Editor:** a "Body sink" slider on every pose tab; the preview lowers the body/hands/tool base and renders the real procedural feet and pants (`ProceduralLegAnimation` + `PantsGarmentRenderer`), so scrubbing a swing shows the knees bend.
- **Game (player):** `game.js` reports each frame's sample through `WeaponStanceDropRuntime.noteSwingSink`; `js/weapon-stance-drop-runtime.js` lowers the body with a `PlayerBodyTransformComposer` translation channel and calls `legs.setStanceDrop`. `weapon-tool-stances.js` bakes the stance's idle sink into the swing's Neutral. At rest in a Light/Heavy stance the idle sink applies.
- **Legs:** `setStanceDrop` raises the leg group by the sink (hips stay put in body space, soles rise toward them) and the fixed-length two-bone fold bends the knees instead of shortening the legs; feet are levelled against the shin. Seated / mounted / airborne / hover release it. The leading leg also swings about its hip against the body's twist so its foot points forward (`setStanceYawDeg`).
- **Enemies and NPCs:** `js/actor-body-sink.js` (`ActorBodySink`) is the non-player equivalent of the composer channel: it calls the same `legs.setStanceDrop` and lowers the actor's own roots by the sink the legs report. `combat-bandit.js` feeds it each frame's sampled `bodySink` (the stance's idle sink rides the baked Neutral in `enemy-weapon-stances.js`) and lowers the weapon holder with the body; watchman NPCs (`npc-held-equipment-v4.js`) rest at the idle sink. Mounted riders and legless bodies keep standing; corpses and ranged mode release it.

## Performance

Everything on the per-frame path (`fourPhaseLerp`, `samplePose`, `sampleLegacyThrust`) writes into a caller-owned sample object and module scratch — no per-frame objects or closures. `EnemyWeaponStances` bakes each enemy's stance pose once per attack (cached on the entity, revalidated against the live stance values, the attack's pose/power/sign and the action identity) instead of rebuilding about a dozen objects per enemy per frame.

## The attack-animation editor is connected too

`docs/tools/attack-animation-editor/index.html` loads this module and uses it for its rest poses (`STYLE_NEUTRAL_POSE`, plus the editor-only `drink`), its playback timeline (`poseAt` → `sequencedPoseLerp`) and its Backhand mirroring (`flipPose` → `MIRRORED_POSE_KEYS`). What the editor previews is computed by the same code the game runs. The editor's previous behavior is kept everywhere (including showing the windup pose at t = 0 for a 0% windup).

## Hand grips

`animationGripAt` (`hand-tool-grips.js`) defaults an attack's windup/strike to two-handed and its Neutral to one-handed, which is exactly what the player's `prepareCombatOptions` spells out as explicit `secondaryGrip` / `dualWield` flags, so enemies get the same behavior from the same flags (authored flags on Windup/Strike ride through the baker). See above for the weapon-driven hand mode.

## Idle offhand pose (invisible offhand tool)

A pose that is neither 2H nor Dual Wield used to leave the free hand on the locomotion idle, which reads wrong once the legs bend under a body sink. Now the free hand holds an **invisible copy of the weapon** at an offhand pose, placed by the same math as the Dual Wield idle offhand (`dual-wield-weapon-visuals.js`, "invisible" mode: the real weapon stays visible and untouched, the offhand copy is never drawn).

- **Data:** optional per-pose `offhandIdle: { enabled?, pose? }` on Neutral / Windup / Strike. Absent = on, using the shared default `SharedAttackPose.IDLE_OFFHAND_POSE` (x 0, y −0.12, z 0.05, pitch −90°, yaw −90°, roll 0 — separate from the Dual Wield offhand stance, which places a real weapon); `pose` (x/y/z/pitch/yaw/roll) overrides it; `enabled: false` keeps the old locomotion idle for that pose. Only non-default data is exported.
- **Weight:** `animationGripAt` returns `offhandIdleBlend` (1 when the pose is neither 2H nor Dual Wield, easing with the grip lerp) and `offhandIdlePose` (null = stance, else lerped channel by channel).
- **Placement:** `procedural-hand-frame-driver.js` grips the invisible tool in its not-2H / not-dual branch. `setCarriedPose` / `setCarriedSample` tell the visuals module which pose the holder carries right now, so the offhand stays put on the body through a swing instead of following it.
- **Editor:** each pose in the hand panel has "Idle offhand pose (invisible tool)" and "Custom pose" (six sliders, starting from the stance values).
- **Species override:** `HobunjiHandToolGrips.usesLegacyOffhandIdle(speciesId)` selects the old locomotion fallback (no invisible offhand grip) for Kenkari, Tletingan, Rakako'an and Nuhongan, including their NPCs. Dual-wield and true two-hand grips still take precedence. Add future exceptions to the centralized species set in `hand-tool-grips.js`.
- **Scope:** the local player, the attack editor, enemies and watchman NPCs. Enemies read the weight from their own animation grip (`restGripFor` gives stance weapons a rest grip with `offhandIdleBlend`) and report each frame's sample through `setCarriedSample`; watchmen, which place their own hands, use the stateless `invisibleOffhandSocket` (`npc-held-equipment-v4.js attachOffhandIdle`).

## Held windups and hands

An enemy's Charged Breaker covers the first part of the player's decelerating held-windup curve (`Combat.windupCurve`, the bare curve) over its own windup, so its pose, hands and blade twist reach the charge at the same rate the player's do. Weapon shape speed (`weapon-shape-stats.js`) shortens both sides' windup alike, so the enemy's curve span is its windup times speed over `MAX_CHARGE_S`. `Combat.windupPoseProgress` additionally applies the player's own held-ability transforms (Furious Charged Breaker); enemies never use it, and their hand-grip calls pass `heldTransforms: false` and the charge fraction as `poseScale`.

Tests: `node scripts/run-tests.js shared-attack-pose player-pose-golden attack-editor-shared enemy-weapon-stances dual-wield enemy-player-attack-parity`. `test-enemy-player-attack-parity.js` runs the player's real combo/quick-attack code and the enemy's real fire functions and renderer, and checks they sample the same swing.

## Calculated overhead strike travel

Attack Editor → **Timing keyframes → Strike path → Overhead arc**
writes `poses.strike.path: "overhead"` to the animation export. The single hint
selects the upper path; the two poses and a pitch change cannot distinguish an
overhead strike from a low or straight strike on their own. The shared sampler
derives lift from the pitch travel and the larger of the two distances from the
hand anchor in the up/forward plane. It tapers the lift to zero with zero slope
at Windup and Strike. The rule changes only the shared holder's vertical
translation, not the angle or orientation of either hand's weapon. Existing
placement, arm scaling, and hand attachment code still apply. The path does
not guarantee that every arbitrary authored pose clears every portrait or hat.

The Bronze Hoe chore chop is the first live prototype. Select **Bronze Hoe —
Overhead Chop** in the editor to compare it against **Straight**. Other tools, existing Quick
Attacks, head-relative animations and ranged sequences keep their previous
paths unless a supported attack is authored with the hint. Impact poses and
phase times are unchanged. Combat still resolves via its existing strike
windows and geometry, not continuous collisions along this visual arc. No
extra hit queries, scene scans or frame callbacks are introduced.

**Calculated arc** derives the bend direction from the relative weapon
orientation (the same YXZ rotation order as the renderers). **Body clearance
only** leaves a clear thrust straight, but routes a body-crossing thrust around
the torso even without a weapon turn. The calculated mode also uses this
detour when needed. Player, NPC and editor pass the actor's own body center
relative to the tool anchor; an ellipsoid accounts for height as well as
sideways and forward clearance. Inward curved paths are capped before they
can enter that envelope. This protects the holder point, not the entire
weapon or limbs. Both authored endpoints
stay exact, so an endpoint already embedded in the torso needs reauthoring.

## Quick Attack forms

Each existing base technique has two authored animations, selected once when
the attack starts. The player and humanoid NPCs use the equipped weapon’s
existing combo style to select a form. The technique, condition, damage,
stamina, cone, lunge, strike time, grip, and stance behavior are unchanged.
The attack editor lists both forms (the second as **Variant**) under **Quick /
held attacks**; original export IDs remain valid.

The Hatchet art has a low head and a right-facing blade edge. Sweeps use the
same -90° in-plane basis as the Hatchet combo, letting the cutting edge lead
the torso turn. Backhands reflect the whole holder. Thrusts keep the normal
PNG basis, limit torso turn and drive forward with the tip aimed into travel.
The forms retain each technique’s high/low accents and body sink.
XYZ keyframes use the older melee envelope: the mirrored Pick-Shovel holders
for lateral travel, Pick-Shovel and Counter Shield for forward reach, and the
Bronze Hoe for height. These are authored offsets before shared spacing,
body clearance, or held-item transforms, not a new per-frame clamp.

## Hip-anchored crossbow and scatterbow poses

Crossbow and scatterbow load/fire poses are authored with `posteriorRelative: true`.
For a ranged grip, `species-pose-scaling.js` (`posteriorGripFrame`) then reads
`x` as world units sideways from the gripping hand's shoulder (negative is away
from the body), `y` as a fraction of the hip-to-shoulder height, and `z` as world
units in front of the shoulder. The arm-reach limit still applies. Aim still
comes from the reticle: the player's bow pitches about the trigger grip, so the
hand stays at the hip. Player, bandits and the Attack Animation Editor share this.
