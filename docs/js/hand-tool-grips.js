// Held-item-local grip and scale authoring shared by gameplay and the Attack Animation Editor.
// A primary grip is a target frame ON THE ITEM. The animation owns the item's transform;
// grip authoring moves the RIGHT HAND to that frame and never inverse-moves the weapon.
// Two-hand attack poses sample independent main/offhand Z ranges at 0..100%.
// Both blend out of the fixed 1H grip/idle hand; idle and ranged never use the ranges. Each shape has an authored
// base toolScale plus a heightMultiplier that follows HobunjiCharacterDimensions relative
// to Mao'ao male height; the same effective scale also expands grip-point positions.
(function (global) {
  'use strict';

  const SCHEMA = 'hobunji_hand_tool_grips.v1';
  const LOCAL_KEY = 'hobunji.handToolGrips.v1';
  const HEIGHT_REFERENCE_SPECIES = 'mao-ao'; // Baseline body used when turning calculated character height into a relative weapon scale.
  const HEIGHT_REFERENCE_GENDER = 'male';
  const DEFAULT_HEIGHT_MULTIPLIER = 0.5; // Half of the calculated-height difference reaches weapon size unless a shape authors otherwise.
  const HEIGHT_MULTIPLIER_PRESET = 'height-multiplier-0.5-v1'; // One-time migration of drafts saved when every shape defaulted to 1.
  const FLUTE_GRIP_PRESET = 'flute-playing-grips-20261106-v1'; // One-time migration for stored grip drafts to this user-authored flute calibration only.
  const AUTHORED_HAND_ROTATIONS_PRESET = 'instrument-hand-rotations-20261107-v1'; // Migrates only the three rotations newly calibrated in the exported grip profile; positions, spans, scales, and axes stay authored.
  const SECONDARY_GRIP_PRESET = 'animation-span-v1'; // Migrates old always-on secondary points into animation-gated Z spans.
  const MANUAL_MELEE_SPAN_PRESET = 'manual-handle-spans-20261004-v1'; // Updates the six inspected handle ranges in older saved drafts once.
  const MANUAL_MELEE_SPAN_TOOLS = new Set(['plainssword', 'bshuakauitl', 'fishingspear', 'pickshovel', 'hoe', 'hatchet']); // Limits that migration to the manually inspected weapons.
  const TWO_HAND_SPAN_PRESET = 'paired-hand-spans-20261004-v1'; // Migrates the six weapons to separate main/offhand ranges once.
  const LONG_HAFT_GRIP_PRESET = 'long-haft-center-20261004-v1'; // Migrates the three measured long-haft weapons to their wood/tan-section centers once.
  const LONG_HAFT_GRIP_TOOLS = new Set(['bshuakauitl', 'fishingspear', 'pickshovel']); // Keeps the measured-center migration from touching other authored weapons.
  const PRIMARY_ROTATION_PRESET = 'hatchet-primary-xy-rotation-20260921-v3'; // Hatchet is the canonical right-hand grip example: propagate its X, Y, and rotation to every other tool, never its item-specific Z.
  const PRE_AUTHORED_RANGED_GRIP_PRESET = 'melee-ranged-split-20260920-v4-editor-authored'; // Previous committed split cloned melee into ranged; used only to migrate untouched old dagger defaults.
  const PRE_END_FLIP_DAGGER_RANGED_PRESET = 'melee-ranged-split-20260920-v5-authored-values'; // Previous authored dagger used ranged Z -0.30 before Tool End Flip's visible-axis correction changed the needed hand target.
  const PRE_MIRRORED_DAGGER_RANGED_PRESET = 'melee-ranged-split-20260920-v6-end-flip-adjusted'; // First post-flip trial used +0.28 before confirming the visible 180° flip mirrors tool-local Z.
  const PRE_SPEAR_END_FLIP_RANGED_PRESET = 'melee-ranged-split-20260920-v7-end-flip-mirrored'; // Previous preset corrected the dagger's flipped Z grip but left the fishing spear's nonzero X on the unflipped side.
  const RANGED_GRIP_PRESET = 'melee-ranged-split-20260921-v8-spear-end-flip-mirrored'; // End-flipped ranged grips now mirror every nonzero in-plane coordinate needed by their authored hand target.
  const AUTO_DAGGER_RANGED_PRESETS = new Set(['melee-ranged-split-20260920-v1', 'melee-ranged-split-20260920-v3-dagger']); // Short-lived branch guesses used scale .55 with ranged Z .28; untouched copies migrate to the authored dagger values.
  const HATCHET_PRIMARY_GRIP_EXAMPLE = Object.freeze({
    x: -0.04,
    y: -0.04,
    rotationDeg: Object.freeze({ pitch: 90, yaw: -90, roll: 0 }),
  });
  const CRAFTED_METAL_SUFFIX = /-(?:nativecopper|lowtinbronze|tinbronze|hightinbronze|arsenicalbronze|leadedbronze)$/;
  const visualBases = new WeakMap(); // Original held-item visual position/rotation/scale; authored corrections are reapplied from these every frame.
  const listeners = new Set();
  const clone = value => JSON.parse(JSON.stringify(value));

  function identityTransform() {
    return {
      position: { x: 0, y: 0, z: 0 },
      rotationDeg: { pitch: 0, yaw: 0, roll: 0 },
    };
  }

  function disabledLegacySecondary() {
    return { enabled: false, ...identityTransform() }; // Internal compatibility only; the old point editor is hidden.
  }

  // Authored by hand: light pairs share the fixed grip as their combined center;
  // heavy main-hand ranges center on that grip, farther from the positive-Z working end.
  const DEFAULT_DATA = {
    schema: SCHEMA,
    secondaryGripPreset: SECONDARY_GRIP_PRESET,
    manualMeleeSpanPreset: MANUAL_MELEE_SPAN_PRESET,
    twoHandSpanPreset: TWO_HAND_SPAN_PRESET,
    longHaftGripPreset: LONG_HAFT_GRIP_PRESET,
    primaryRotationPreset: PRIMARY_ROTATION_PRESET,
    rangedGripPreset: RANGED_GRIP_PRESET,
    heightMultiplierPreset: HEIGHT_MULTIPLIER_PRESET,
    fluteGripPreset: FLUTE_GRIP_PRESET, // Older local grip drafts adopt the supplied flute grip without changing other weapons.
    authoredHandRotationsPreset: AUTHORED_HAND_ROTATIONS_PRESET, // Already-authored rotations are not overwritten on later loads.
    tools: {
      hatchet: {
        primaryGrip: { position: { x: -0.04, y: -0.04, z: -0.0106 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        gripMode: null,
        primaryGripSpan: { enabled: true, startZ: -0.0606, endZ: 0.0394 }, // Main-hand range used only by 2H attack poses.
        secondaryGripSpan: { enabled: true, startZ: 0.1, endZ: 0.2 }, // Offhand range paired with the main-hand range.
        toolScale: 1,
        rangedPrimaryGrip: { position: { x: -0.04, y: -0.04, z: -0.0106 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        rangedSecondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        rangedGripMode: null,
      },
      throwingflask: {
        toolScale: 0.82, // Authored flask scale from the user's grip export; shared by gameplay and the Attack Editor.
        primaryGrip: { position: { x: -0.03, y: -0.04, z: -0.0929 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } }, // Authored normal held-flask grip at the neck/handle.
        gripMode: null,
        secondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        rangedPrimaryGrip: { position: { x: -0.01, y: -0.05, z: -0.09 }, rotationDeg: { pitch: 90, yaw: 0, roll: 0 } }, // Independently authored ranged/throw grip from the same export.
        rangedSecondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        rangedGripMode: null,
        heightMultiplier: 0.5,
        primaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
      },
      hoe: {
        primaryGrip: { position: { x: -0.04, y: -0.04, z: 0 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        gripMode: null,
        primaryGripSpan: { enabled: true, startZ: -0.06, endZ: 0.06 }, // Main-hand range used only by 2H attack poses.
        secondaryGripSpan: { enabled: true, startZ: 0.2, endZ: 0.4 }, // Offhand range paired with the main-hand range.
        toolScale: 1,
        rangedPrimaryGrip: { position: { x: -0.04, y: -0.04, z: 0 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        rangedSecondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        rangedGripMode: null,
      },
      bshuakauitl: {
        toolScale: 1.3,
        aperture: { x: -0.0139, y: 0, z: 0.6426 }, // Mouthpiece end: first opaque sprite pixel (row 1179, col 212) toward the head side of the current head-anchored poses, in item-local units.
        primaryGrip: { position: { x: -0.04, y: -0.04, z: -0.0006 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        gripMode: null,
        primaryGripSpan: { enabled: true, startZ: 0.0394, endZ: 0.1594 }, // Main-hand range translated around the measured tan-section center.
        secondaryGripSpan: { enabled: true, startZ: -0.1606, endZ: -0.0406 }, // Offhand range stays opposite the main range around the fixed 1H grip.
        rangedPrimaryGrip: { position: { x: -0.04, y: -0.04, z: -0.0006 }, rotationDeg: { pitch: -90, yaw: 90, roll: 0 } }, // Rotation-only calibration from the authored grip export; mouthpiece position unchanged.
        rangedSecondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        rangedGripMode: null,
      },
      hachututorchstaff: {
        toolScale: 1.3, // B'shuakauitl's long-haft scale for the corresponding melee sweep poses.
        primaryGrip: { position: { x: -0.04, y: -0.04, z: -0.0006 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        primaryGripSpan: { enabled: true, startZ: 0.0394, endZ: 0.1594 }, // Melee hands use the same separated grip windows as B'shuakauitl.
        secondaryGripSpan: { enabled: true, startZ: -0.1606, endZ: -0.0406 },
      },
      grappleflail: {
        toolScale: 1, // Grip/weapon scale remains authoritative for the entire generated rope + grapple head.
        primaryGrip: { position: { x: -0.04, y: -0.04, z: -0.18 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        primaryGripSpan: { enabled: true, startZ: -0.24, endZ: -0.12 }, // Heavy rigid haft; the rope and head follow independently.
        secondaryGripSpan: { enabled: true, startZ: 0, endZ: 0.12 },
      },
      hachututorchflail: {
        toolScale: 1, // Conservative starting scale; the user can calibrate the haft dimensions in the Attack Editor.
        primaryGrip: { position: { x: -0.04, y: -0.04, z: -0.18 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } }, // Haft-only hand target; never follows the swinging chain or brazier.
        primaryGripSpan: { enabled: true, startZ: -0.24, endZ: -0.12 }, // Heavy attack's right-hand range on the rigid haft.
        secondaryGripSpan: { enabled: true, startZ: 0, endZ: 0.12 }, // Optional second-hand grip stays on the rigid haft.
      },
      warhammer: {
        toolScale: 1.3,
        primaryGrip: { position: { x: -0.04, y: -0.04, z: -0.18 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        primaryGripSpan: { enabled: true, startZ: -0.24, endZ: -0.12 },
        secondaryGripSpan: { enabled: true, startZ: 0.02, endZ: 0.14 },
      },
      workhammer: {
        toolScale: 1,
        primaryGrip: { position: { x: -0.04, y: -0.04, z: -0.18 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        primaryGripSpan: { enabled: true, startZ: -0.24, endZ: -0.12 },
        secondaryGripSpan: { enabled: true, startZ: 0.02, endZ: 0.14 },
      },
      pickshovel: {
        primaryGrip: { position: { x: -0.04, y: -0.04, z: -0.0178 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        gripMode: null,
        primaryGripSpan: { enabled: true, startZ: -0.2378, endZ: -0.1178 }, // Main-hand range translated around the measured brown-haft center.
        secondaryGripSpan: { enabled: true, startZ: 0.0822, endZ: 0.2022 }, // Offhand range stays opposite the main range around the fixed 1H grip.
        toolScale: 1,
        rangedPrimaryGrip: { position: { x: -0.04, y: -0.04, z: -0.0178 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        rangedSecondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        rangedGripMode: null,
      },
      daggersword: {
        toolScale: 1.3,
        primaryGrip: { position: { x: -0.04, y: -0.04, z: 0.1687 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        gripMode: null,
        secondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        rangedPrimaryGrip: { position: { x: -0.04, y: -0.04, z: 0.1687 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        rangedSecondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        rangedGripMode: null,
      },
      plainssword: {
        toolScale: 1.3,
        primaryGrip: { position: { x: -0.04, y: -0.04, z: -0.2672 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        gripMode: null,
        primaryGripSpan: { enabled: true, startZ: -0.2822, endZ: -0.2522 }, // Main-hand range used only by 2H attack poses.
        secondaryGripSpan: { enabled: true, startZ: -0.245, endZ: -0.225 }, // Offhand range paired with the main-hand range.
        rangedPrimaryGrip: { position: { x: -0.04, y: -0.04, z: -0.2672 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        rangedSecondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        rangedGripMode: null,
      },
      dagger: {
        toolScale: 0.55,
        primaryGrip: { position: { x: -0.04, y: -0.04, z: -0.09 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        gripMode: null,
        secondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        rangedPrimaryGrip: { position: { x: 0, y: -0.05, z: -0.28 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        rangedSecondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        rangedGripMode: null,
      },
      kylie: {
        toolScale: 1,
        heightMultiplier: 0.2, // Modest calculated-height influence on the entire Kylie, including modular donor hafts.
        primaryGrip: { position: { x: -0.04, y: -0.04, z: 0.0038 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        gripMode: null,
        secondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        rangedPrimaryGrip: { position: { x: -0.04, y: -0.04, z: 0.0038 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        rangedSecondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        rangedGripMode: null,
      },
      warcleaver: {
        toolScale: 1.05,
        primaryGrip: { position: { x: -0.04, y: -0.04, z: 0.01 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        gripMode: null,
        secondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        rangedPrimaryGrip: { position: { x: -0.04, y: -0.04, z: 0.01 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        rangedSecondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        rangedGripMode: null,
      },
      fishingspear: {
        toolScale: 1.15,
        primaryGrip: { position: { x: -0.04, y: -0.04, z: 0 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } }, // Fixed melee grip from the October 7 editor export; attack ranges remain independently authored.
        gripMode: null,
        primaryGripSpan: { enabled: true, startZ: -0.3522, endZ: -0.2322 }, // Main-hand range translated around the measured long wood-section center.
        secondaryGripSpan: { enabled: true, startZ: -0.0722, endZ: 0.0478 }, // Offhand attack range retained independently of the fixed melee grip.
        rangedPrimaryGrip: { position: { x: 0.04, y: -0.04, z: 0.1522 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } }, // Independently authored ranged grip retained from the editor export.
        rangedSecondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        rangedGripMode: null,
      },
      fishingmace: {
        toolScale: 1.15,
        primaryGrip: { position: { x: -0.04, y: -0.04, z: 0 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        gripMode: null,
        secondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        rangedPrimaryGrip: { position: { x: -0.04, y: -0.04, z: 0 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } },
        rangedSecondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        rangedGripMode: null,
      },
      kurraya: {
        customGripAxis: { enabled: false, start: { x: 0, y: 0, z: 0 }, end: { x: 0, y: 0, z: 0.5 } }, // Keep artist-authored Kurraya endpoints opt-in; do not silently enable the 3D axis.
        primaryGripSpan: { enabled: false, startZ: 0, endZ: 0.5 }, // Main-hand range requires explicit authoring and opt-in.
        secondaryGripSpan: { enabled: false, startZ: 0, endZ: 0.5 }, // Offhand range is independently controlled.
        primaryGrip: { position: { x: 0, y: 0, z: 0 }, rotationDeg: { pitch: -135, yaw: 3, roll: 0 } }, // Only Kurraya's hand rotation is newly authored; no exported position or axis is imported.
        rangedPrimaryGrip: { position: { x: 0, y: 0, z: 0 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } }, // Preserve the export's separate ranged rotation without taking its ranged hand position.
      },
      flute: {
        toolScale: 0.6, // Base flute size, independent of the animation's neutral pose scale.
        heightMultiplier: 0.5,
        primaryGrip: { position: { x: 0, y: 0, z: 0 }, rotationDeg: { pitch: 90, yaw: -90, roll: 0 } }, // Rotation from user's export; preserve the existing flute grip position.
        secondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        primaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        gripMode: null,
        rangedPrimaryGrip: { position: { x: -0.05, y: 0.04, z: -0.1913 }, rotationDeg: { pitch: 0, yaw: -90, roll: 0 } },
        rangedSecondaryGripSpan: { enabled: false, startZ: 0, endZ: 0 },
        rangedGripMode: null,
      },
      // The starter torch and Harlyao longsword share this authored grip; local artist overrides retain precedence.
      harlyaolongsword: {
        "toolScale": 1,
        "heightMultiplier": 0.5,
        "primaryGrip": {
          "position": {
            "x": -0.08,
            "y": 0,
            "z": -0.05
          },
          "rotationDeg": {
            "pitch": 0,
            "yaw": -90,
            "roll": 0
          }
        },
        "customGripAxis": {
          "enabled": false,
          "start": {
            "x": 0,
            "y": 0,
            "z": 0
          },
          "end": {
            "x": 0,
            "y": 0,
            "z": 0.5
          }
        },
        "secondaryGripSpan": {
          "enabled": false,
          "startZ": 0,
          "endZ": 0
        },
        "primaryGripSpan": {
          "enabled": false,
          "startZ": 0,
          "endZ": 0
        },
        "gripMode": "palm-parallel",
        "rangedPrimaryGrip": {
          "position": {
            "x": 0,
            "y": 0,
            "z": 0
          },
          "rotationDeg": {
            "pitch": 0,
            "yaw": 0,
            "roll": 0
          }
        },
        "rangedSecondaryGripSpan": {
          "enabled": false,
          "startZ": 0,
          "endZ": 0
        },
        "rangedGripMode": "palm-parallel"
      },
    },
  };

  // Pure string function called every frame per character with a small set of repeated inputs
  // (species ids, tool keys): memoized (bounded) because five chained regex replaces showed in a CPU profile.
  const normalizeKeyCache = new Map();
  function normalizeKey(value) {
    const cacheable = typeof value === 'string';
    if (cacheable) { const hit = normalizeKeyCache.get(value); if (hit !== undefined) return hit; }
    const key = String(value || '').trim().toLowerCase().replace(/[’']/g, '').replace(/_/g, '-').replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
    if (cacheable && normalizeKeyCache.size < 1024) normalizeKeyCache.set(value, key);
    return key;
  }

  const LEGACY_OFFHAND_IDLE_SPECIES = new Set(['kenkari', 'tletingan', 'rakakoan', 'nuhongan', 'longoran']); // Species whose free arm keeps the original locomotion idle instead of the invisible one-grip offhand pose.
  function usesLegacyOffhandIdle(speciesId) {
    return LEGACY_OFFHAND_IDLE_SPECIES.has(normalizeKey(speciesId));
  }

  // toolKeyFor runs several times per hand rig per frame (every grip/scale/span lookup); the
  // string → shape-key mapping below is pure, so memoize it after the live donor lookup.
  const toolKeyCache = new Map();
  function toolKeyFor(value) {
    const source = global.ModularWeapons?.sourceShape?.(value); // Custom gear inherits the live donor grip and scale rather than copying stale values.
    const raw = source || value;
    if (typeof raw === 'string') {
      const hit = toolKeyCache.get(raw);
      if (hit !== undefined) return hit;
      const key = shapeKeyFor(raw);
      if (toolKeyCache.size < 2048) toolKeyCache.set(raw, key);
      return key;
    }
    return shapeKeyFor(raw);
  }

  function shapeKeyFor(raw) {
    const key = normalizeKey(raw).replace(CRAFTED_METAL_SUFFIX, '');
    // Unbound relic instance IDs must share their shape's editable grip, not create one grip per dropped relic.
    if (key === 'torch' || key === 'harlyaolongsword' || key === 'harlyao-longsword' || key.startsWith('harlyaorelic-longsword-')) return 'harlyaolongsword';
    if (key === 'harlyaobroadsword' || key === 'harlyao-broadsword' || key.startsWith('harlyaorelic-broadsword-')) return 'harlyaobroadsword';
    if (key.includes('warhammer') || key.includes('war-hammer')) return 'warhammer';
    if (key.includes('workhammer') || key.includes('work-hammer')) return 'workhammer';
    if (key.includes('hatchet')) return 'hatchet';
    if (key.includes('hoe')) return 'hoe';
    if (key.includes('pickshovel') || key.includes('pick-shovel')) return 'pickshovel';
    if (key.includes('fishingspear') || key.includes('fishing-spear')) return 'fishingspear';
    if (key.includes('fishingmace') || key.includes('fishing-mace')) return 'fishingmace';
    if (key.includes('flask')) return 'throwingflask'; // Alchemy recipe stack ids and the Attack Editor tool share one neck-grip profile.
    if (key === 'dagger-sword') return 'daggersword';
    if (key === 'war-cleaver') return 'warcleaver';
    return key;
  }

  const DUAL_WIELD_WEAPONS = new Set(['dagger', 'daggersword', 'kylie', 'warcleaver', 'fishingmace']);
  function isDualWieldWeapon(value) { return DUAL_WIELD_WEAPONS.has(toolKeyFor(value)); }
  function weaponHandModeForTool(value) {
    const key = toolKeyFor(value); // Resolves the applicable pose flag in editor previews and gameplay.
    return key === 'throwingflask' ? 'single' : (isDualWieldWeapon(key) ? 'dual' : 'two-hand');
  }

  function numberOrZero(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, Number(value) || 0));
  }

  function clamp01(value) { return clamp(value, 0, 1); }

  function normalizeToolScale(value, fallback = 1) {
    const n = Number(value); // Stored with each held shape and applied by both editor and runtime visual paths.
    const fb = Number(fallback);
    const resolved = Number.isFinite(n) && n > 0 ? n : (Number.isFinite(fb) && fb > 0 ? fb : 1);
    return Math.max(0.1, Math.min(3, resolved));
  }

  function normalizeHeightMultiplier(value, fallback = DEFAULT_HEIGHT_MULTIPLIER) {
    const n = Number(value); // 0 ignores character height; 1 follows the full calculated-height ratio; values >1 exaggerate it.
    const fb = Number(fallback);
    const resolved = Number.isFinite(n) && n >= 0 ? n : (Number.isFinite(fb) && fb >= 0 ? fb : DEFAULT_HEIGHT_MULTIPLIER);
    return Math.max(0, Math.min(3, resolved));
  }

  // A tool's aperture is the 3D point (item-local, before toolScale) that mates with the portrait's mouth in head-anchored poses.
  // Absent means the tool is not head-anchored; a partial/invalid value is dropped rather than silently becoming the origin.
  function normalizeAperture(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const x = Number(raw.x), y = Number(raw.y), z = Number(raw.z);
    return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
  }

  function normalizeTransform(raw) {
    return {
      position: {
        x: numberOrZero(raw?.position?.x),
        y: numberOrZero(raw?.position?.y),
        z: numberOrZero(raw?.position?.z),
      },
      rotationDeg: {
        pitch: numberOrZero(raw?.rotationDeg?.pitch),
        yaw: numberOrZero(raw?.rotationDeg?.yaw),
        roll: numberOrZero(raw?.rotationDeg?.roll),
      },
    };
  }

  function normalizeGripMode(raw) {
    const key = String(raw || '').trim();
    return key || null;
  }

  function normalizeGripContext(raw) {
    return String(raw || '').toLowerCase() === 'ranged' ? 'ranged' : 'melee';
  }

  function primaryGripFieldForContext(context) {
    return normalizeGripContext(context) === 'ranged' ? 'rangedPrimaryGrip' : 'primaryGrip';
  }

  function secondaryGripSpanFieldForContext(context) {
    return normalizeGripContext(context) === 'ranged' ? 'rangedSecondaryGripSpan' : 'secondaryGripSpan';
  }

  function gripModeFieldForContext(context) {
    return normalizeGripContext(context) === 'ranged' ? 'rangedGripMode' : 'gripMode';
  }

  function currentGripContext() {
    if (inAttackEditor()) return normalizeGripContext(document.getElementById('handGripContextSelect')?.value || 'melee');
    const snapshot = global.WeaponToolStances?.getRuntimeState?.() || global.WeaponToolStances?.debugSnapshot?.() || null;
    const activeSlot = snapshot?.activeSlot || global.ProceduralHandAttachments?.gameDeps?.getActiveTool?.() || null;
    return activeSlot === 'ranged' ? 'ranged' : 'melee';
  }

  function inferredSpan(entry) {
    const explicit = entry?.secondaryGripSpan;
    if (explicit && typeof explicit === 'object') {
      return {
        enabled: explicit.enabled === true,
        startZ: numberOrZero(explicit.startZ ?? explicit.minZ),
        endZ: numberOrZero(explicit.endZ ?? explicit.maxZ),
      };
    }
    const legacy = entry?.secondaryGrip;
    if (!legacy?.enabled) return { enabled: false, startZ: 0, endZ: 0 };
    const primaryZ = numberOrZero(entry?.primaryGrip?.position?.z);
    const secondaryZ = numberOrZero(legacy?.position?.z);
    return {
      enabled: true,
      startZ: Math.min(primaryZ, secondaryZ),
      endZ: Math.max(primaryZ, secondaryZ),
    };
  }

  function normalizeCustomGripAxis(raw) {
    const finitePoint = (point, fallback) => ({ // Stored item-local endpoints: invalid inputs never make a grip jump to NaN.
      x: clamp(point?.x ?? fallback.x, -5, 5),
      y: clamp(point?.y ?? fallback.y, -5, 5),
      z: clamp(point?.z ?? fallback.z, -5, 5),
    });
    const start = finitePoint(raw?.start, { x: 0, y: 0, z: 0 });
    const end = finitePoint(raw?.end, { x: 0, y: 0, z: 0.5 });
    const length = Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z);
    return { enabled: raw?.enabled === true && length > 0.00001, start, end };
  }

  // For custom hafts, the old startZ/endZ fields mean distance along the artist's nut→bridge line,
  // in item-local units. Existing tools still map Z directly as they did before this option.
  function gripPointOnAxis(axis, distance) {
    if (!axis?.enabled) return { x: 0, y: 0, z: numberOrZero(distance) };
    const dx = axis.end.x - axis.start.x, dy = axis.end.y - axis.start.y, dz = axis.end.z - axis.start.z;
    const length = Math.hypot(dx, dy, dz);
    if (length < 0.00001) return { x: 0, y: 0, z: numberOrZero(distance) };
    const t = numberOrZero(distance) / length; // 0 = nut; length = bridge; negative/longer ranges extrapolate along the same physical axis.
    return { x: axis.start.x + dx*t, y: axis.start.y + dy*t, z: axis.start.z + dz*t };
  }

  function sampleFreeRightHand(poses, timing, progress, sequence = 'attack') {
    const phases = ['neutral', 'windup', 'strike'].map(key => poses?.[key]?.rightHand || null);
    if (!phases.some(p => p?.enabled === true)) return null; // Legacy animations retain ordinary weapon-bound primary hand positioning.
    const t = clamp01(progress);
    const authored = phases.map((p, i) => p?.enabled === true ? p : (() => { // Inactive phases borrow the nearest authored free target; only influence becomes zero.
      const near = phases.flatMap((q, j) => q?.enabled === true ? [{ pose: q, distance: Math.abs(i-j) }] : []);
      near.sort((a,b) => a.distance - b.distance);
      return near[0]?.pose || p;
    })()); // Prevent a transition into Free Right Hand from pulling the fingertips toward (0,0,0) before the authored point.
    const wf = clamp01(timing?.windupFrac ?? 0.18), sf = Math.max(wf, clamp01(timing?.strikeFrac ?? 0.34));
    const hf = Math.max(sf, clamp01(timing?.holdFrac ?? 0.62));
    const lerp = (a, b, k) => a + (b - a) * clamp01(k);
    const sample = key => {
      const n = key === 'influence' ? Number(phases[0]?.enabled === true) : numberOrZero(authored[0]?.[key]);
      const w = key === 'influence' ? Number(phases[1]?.enabled === true) : numberOrZero(authored[1]?.[key]);
      const strike = key === 'influence' ? Number(phases[2]?.enabled === true) : numberOrZero(authored[2]?.[key]);
      if (sequence === 'load') return t <= wf ? lerp(n, w, t / Math.max(wf, 1e-6)) : lerp(w, n, (t - wf) / Math.max(1 - wf, 1e-6));
      if (sequence === 'fire') return t <= sf ? lerp(n, strike, t / Math.max(sf, 1e-6)) : t <= hf ? strike : lerp(strike, n, (t - hf) / Math.max(1 - hf, 1e-6));
      return t <= wf ? lerp(n, w, t / Math.max(wf, 1e-6))
        : t <= sf ? lerp(w, strike, (t - wf) / Math.max(sf - wf, 1e-6))
        : t <= hf ? strike : lerp(strike, n, (t - hf) / Math.max(1 - hf, 1e-6));
    };
    return {
      influence: sample('influence'),
      x: sample('x'), y: sample('y'), z: sample('z'), // All coordinates are avatar-local, *not* moving with the instrument's holder.
      pitch: sample('pitch'), yaw: sample('yaw'), roll: sample('roll'),
    };
  }

  // Approved geometry export: lengths are unshortened proportions of Mao'ao male height.
  const GROUND_GEOMETRY_PRESET='ground-geometry-20261126-v2';
  const AUTHORED_GROUND_PROFILES={
    "hatchet": {
      "a": -0.33333,
      "b": 0.54111,
      "heightFraction": 1.5092375950215045,
      "minSegmentScale": 0.65,
      "segments": [
        {
          "a": -0.20336,
          "b": 0.40605,
          "x0": -0.1048,
          "x1": 0.0409
        }
      ],
      "contactOutline": [
        {
          "x": -0.1111111111111111,
          "z": -0.23222221458869124
        },
        {
          "x": -0.10999999999999999,
          "z": -0.23555554781245236
        },
        {
          "x": -0.10111111111111112,
          "z": -0.254444436080432
        },
        {
          "x": -0.09111111111111111,
          "z": -0.27444443542299873
        },
        {
          "x": -0.07777777777777778,
          "z": -0.2955555458401525
        },
        {
          "x": -0.06888888888888889,
          "z": -0.3077777676606099
        },
        {
          "x": -0.05777777777777779,
          "z": -0.3211111005556544
        },
        {
          "x": -0.0488888888888889,
          "z": -0.3288888780777637
        },
        {
          "x": -0.045555555555555544,
          "z": -0.33111110022693774
        },
        {
          "x": -0.04222222222222222,
          "z": -0.3322222113015248
        },
        {
          "x": -0.03888888888888889,
          "z": -0.3333333223761118
        },
        {
          "x": -0.02888888888888888,
          "z": -0.3333333223761118
        },
        {
          "x": -0.02777777777777779,
          "z": -0.3322222113015248
        },
        {
          "x": -0.025555555555555554,
          "z": -0.3299999891523507
        },
        {
          "x": -0.024444444444444435,
          "z": -0.3277777670031766
        },
        {
          "x": 0.1433333333333333,
          "z": 0.22777777029034307
        },
        {
          "x": 0.14444444444444443,
          "z": 0.2322222145886912
        },
        {
          "x": 0.14777777777777779,
          "z": 0.24555554748373565
        },
        {
          "x": 0.15000000000000002,
          "z": 0.254444436080432
        },
        {
          "x": 0.15444444444444444,
          "z": 0.27333332434841173
        },
        {
          "x": 0.15555555555555556,
          "z": 0.2788888797213469
        },
        {
          "x": 0.15999999999999998,
          "z": 0.31999998948106734
        },
        {
          "x": 0.16333333333333333,
          "z": 0.35111109956950437
        },
        {
          "x": 0.16444444444444445,
          "z": 0.3633333213899619
        },
        {
          "x": 0.16666666666666669,
          "z": 0.44111109661105474
        },
        {
          "x": 0.16666666666666669,
          "z": 0.4622222070282085
        },
        {
          "x": 0.1611111111111111,
          "z": 0.5188888718321474
        },
        {
          "x": 0.15999999999999998,
          "z": 0.5233333161304956
        },
        {
          "x": 0.1577777777777778,
          "z": 0.5299999825780177
        },
        {
          "x": 0.1488888888888889,
          "z": 0.5399999822493011
        },
        {
          "x": 0.14444444444444443,
          "z": 0.5411110933238881
        },
        {
          "x": 0.13666666666666666,
          "z": 0.5411110933238881
        },
        {
          "x": 0.06555555555555553,
          "z": 0.5399999822493011
        },
        {
          "x": 0.04888888888888887,
          "z": 0.5388888711747142
        },
        {
          "x": 0.03999999999999998,
          "z": 0.537777760100127
        },
        {
          "x": 0.033333333333333326,
          "z": 0.5366666490255401
        },
        {
          "x": 0.021111111111111136,
          "z": 0.534444426876366
        },
        {
          "x": -0.052222222222222225,
          "z": 0.5199999829067343
        },
        {
          "x": -0.061111111111111116,
          "z": 0.5177777607575604
        },
        {
          "x": -0.06555555555555556,
          "z": 0.5166666496829733
        },
        {
          "x": -0.06777777777777777,
          "z": 0.5155555386083863
        },
        {
          "x": -0.07222222222222222,
          "z": 0.5133333164592122
        },
        {
          "x": -0.07333333333333333,
          "z": 0.5122222053846253
        },
        {
          "x": -0.07555555555555554,
          "z": 0.5099999832354511
        },
        {
          "x": -0.08555555555555555,
          "z": 0.4988888724895806
        },
        {
          "x": -0.1111111111111111,
          "z": -0.20333332664942821
        }
      ],
      "ropeMinScale": null,
      "headContact": null
    },
    "grappleflail": {
      "a": -0.47778,
      "b": 0.55,
      "heightFraction": 1.081080512508191,
      "minSegmentScale": 0.65,
      "segments": [
        {
          "a": -0.3805,
          "b": 0.39675,
          "x0": -0.12476,
          "x1": 0.05687
        }
      ],
      "contactOutline": [
        {
          "x": -0.07999999999999999,
          "z": -0.4566666516552732
        },
        {
          "x": -0.07555555555555554,
          "z": -0.46666665132655655
        },
        {
          "x": -0.07111111111111112,
          "z": -0.4711110956249047
        },
        {
          "x": -0.06888888888888889,
          "z": -0.4722222066994918
        },
        {
          "x": -0.062222222222222234,
          "z": -0.47555553992325283
        },
        {
          "x": -0.05555555555555555,
          "z": -0.47777776207242695
        },
        {
          "x": -0.03666666666666665,
          "z": -0.47777776207242695
        },
        {
          "x": -0.026666666666666672,
          "z": -0.4766666509978399
        },
        {
          "x": -0.0188888888888889,
          "z": -0.47555553992325283
        },
        {
          "x": -0.013333333333333336,
          "z": -0.4744444288486658
        },
        {
          "x": 0.015555555555555545,
          "z": -0.46666665132655655
        },
        {
          "x": 0.01777777777777778,
          "z": -0.4644444291773825
        },
        {
          "x": 0.0188888888888889,
          "z": -0.46333331810279543
        },
        {
          "x": 0.04555555555555557,
          "z": 0.4844444285199492
        },
        {
          "x": 0.04555555555555557,
          "z": 0.5011110946387547
        },
        {
          "x": 0.04444444444444445,
          "z": 0.507777761086277
        },
        {
          "x": 0.043333333333333335,
          "z": 0.5111110943100381
        },
        {
          "x": 0.03666666666666668,
          "z": 0.5199999829067343
        },
        {
          "x": 0.03555555555555556,
          "z": 0.5211110939813215
        },
        {
          "x": 0.03111111111111109,
          "z": 0.5255555382796697
        },
        {
          "x": 0.023333333333333317,
          "z": 0.533333315801779
        },
        {
          "x": 0.01777777777777778,
          "z": 0.5388888711747142
        },
        {
          "x": 0.016666666666666663,
          "z": 0.5399999822493011
        },
        {
          "x": 0.014444444444444426,
          "z": 0.5411110933238881
        },
        {
          "x": 0.011111111111111127,
          "z": 0.5422222043984752
        },
        {
          "x": 0.0044444444444444176,
          "z": 0.5444444265476494
        },
        {
          "x": -0.0011111111111111183,
          "z": 0.5455555376222363
        },
        {
          "x": -0.007777777777777772,
          "z": 0.5466666486968235
        },
        {
          "x": -0.02777777777777779,
          "z": 0.5499999819205845
        },
        {
          "x": -0.04666666666666666,
          "z": 0.5499999819205845
        },
        {
          "x": -0.05111111111111111,
          "z": 0.5488888708459974
        },
        {
          "x": -0.053333333333333344,
          "z": 0.5477777597714104
        },
        {
          "x": -0.05555555555555555,
          "z": 0.5466666486968235
        },
        {
          "x": -0.05777777777777779,
          "z": 0.5455555376222363
        },
        {
          "x": -0.061111111111111116,
          "z": 0.5433333154730622
        },
        {
          "x": -0.062222222222222234,
          "z": 0.5422222043984752
        },
        {
          "x": -0.06555555555555556,
          "z": 0.5388888711747142
        },
        {
          "x": -0.06888888888888889,
          "z": 0.534444426876366
        },
        {
          "x": -0.07111111111111112,
          "z": 0.5299999825780177
        },
        {
          "x": -0.07222222222222222,
          "z": 0.5277777604288436
        },
        {
          "x": -0.07333333333333333,
          "z": 0.5244444272050826
        },
        {
          "x": -0.07444444444444445,
          "z": 0.5199999829067343
        },
        {
          "x": -0.07555555555555554,
          "z": 0.5133333164592122
        },
        {
          "x": -0.07999999999999999,
          "z": -0.4388888744618805
        }
      ],
      "ropeMinScale": 0.6,
      "headContact": null
    },
    "workhammer": {
      "a": -0.26444,
      "b": 0.45444,
      "heightFraction": 0.7561610060829054,
      "minSegmentScale": 0.65,
      "segments": [
        {
          "a": -0.26061,
          "b": 0.27686,
          "x0": -0.09682,
          "x1": 0.03292
        }
      ],
      "contactOutline": [
        {
          "x": -0.15,
          "z": 0.30444443443684877
        },
        {
          "x": -0.10444444444444445,
          "z": -0.24444443640914865
        },
        {
          "x": -0.10222222222222221,
          "z": -0.24666665855832276
        },
        {
          "x": -0.10111111111111112,
          "z": -0.24777776963290976
        },
        {
          "x": -0.09555555555555556,
          "z": -0.2511111028566709
        },
        {
          "x": -0.08555555555555555,
          "z": -0.2566666582296061
        },
        {
          "x": -0.08333333333333334,
          "z": -0.25777776930419316
        },
        {
          "x": -0.0788888888888889,
          "z": -0.2599999914533672
        },
        {
          "x": -0.07555555555555554,
          "z": -0.2611111025279543
        },
        {
          "x": -0.06888888888888889,
          "z": -0.26333332467712833
        },
        {
          "x": -0.06333333333333332,
          "z": -0.2644444357517154
        },
        {
          "x": -0.045555555555555544,
          "z": -0.2644444357517154
        },
        {
          "x": -0.03777777777777777,
          "z": -0.26333332467712833
        },
        {
          "x": -0.031111111111111117,
          "z": -0.2622222136025413
        },
        {
          "x": -0.026666666666666672,
          "z": -0.2611111025279543
        },
        {
          "x": -0.023333333333333345,
          "z": -0.2599999914533672
        },
        {
          "x": -0.0188888888888889,
          "z": -0.25777776930419316
        },
        {
          "x": 0,
          "z": -0.2455555474837357
        },
        {
          "x": 0.0011111111111111183,
          "z": -0.24444443640914865
        },
        {
          "x": 0.12222222222222223,
          "z": 0.32222221163024145
        },
        {
          "x": 0.12333333333333335,
          "z": 0.32999998915235074
        },
        {
          "x": 0.12555555555555553,
          "z": 0.34666665527115637
        },
        {
          "x": 0.12666666666666665,
          "z": 0.35888887709161366
        },
        {
          "x": 0.12666666666666665,
          "z": 0.3877777650308767
        },
        {
          "x": 0.12555555555555553,
          "z": 0.39333332040381186
        },
        {
          "x": 0.12444444444444447,
          "z": 0.3977777647021601
        },
        {
          "x": 0.12222222222222223,
          "z": 0.4044444311496824
        },
        {
          "x": 0.12111111111111111,
          "z": 0.4077777643734435
        },
        {
          "x": 0.11888888888888888,
          "z": 0.4122222086717917
        },
        {
          "x": 0.11555555555555558,
          "z": 0.41555554189555277
        },
        {
          "x": 0.11222222222222222,
          "z": 0.4166666529701397
        },
        {
          "x": 0.02777777777777779,
          "z": 0.4444444298348158
        },
        {
          "x": 0.016666666666666663,
          "z": 0.44777776305857686
        },
        {
          "x": 0.007777777777777772,
          "z": 0.449999985207751
        },
        {
          "x": 0.0022222222222222365,
          "z": 0.4511110962823379
        },
        {
          "x": -0.01777777777777778,
          "z": 0.4544444295060992
        },
        {
          "x": -0.032222222222222235,
          "z": 0.4544444295060992
        },
        {
          "x": -0.043333333333333335,
          "z": 0.45333331843151203
        },
        {
          "x": -0.0488888888888889,
          "z": 0.4522222073569251
        },
        {
          "x": -0.05777777777777779,
          "z": 0.449999985207751
        },
        {
          "x": -0.06333333333333332,
          "z": 0.44777776305857686
        },
        {
          "x": -0.06555555555555556,
          "z": 0.4466666519839899
        },
        {
          "x": -0.07444444444444445,
          "z": 0.4422222076856417
        },
        {
          "x": -0.07777777777777778,
          "z": 0.4399999855364676
        },
        {
          "x": -0.13777777777777778,
          "z": 0.3411110998982212
        },
        {
          "x": -0.14666666666666667,
          "z": 0.3233333227048285
        },
        {
          "x": -0.15,
          "z": 0.308888878735197
        }
      ],
      "ropeMinScale": null,
      "headContact": null
    },
    "hoe": {
      "a": -0.43,
      "b": 0.66778,
      "heightFraction": 1.5247107137602873,
      "minSegmentScale": 0.65,
      "segments": [
        {
          "a": -0.15472,
          "b": 0.29685,
          "x0": -0.10281,
          "x1": 0.03292
        }
      ],
      "contactOutline": [
        {
          "x": -0.14111111111111113,
          "z": 0.6411110900367216
        },
        {
          "x": -0.07666666666666666,
          "z": -0.38333332073252857
        },
        {
          "x": -0.07555555555555554,
          "z": -0.38777776503087674
        },
        {
          "x": -0.07333333333333333,
          "z": -0.3933333204038119
        },
        {
          "x": -0.07222222222222222,
          "z": -0.39555554255298603
        },
        {
          "x": -0.06666666666666668,
          "z": -0.4044444311496823
        },
        {
          "x": -0.06444444444444444,
          "z": -0.40777776437344343
        },
        {
          "x": -0.062222222222222234,
          "z": -0.40999998652261754
        },
        {
          "x": -0.05777777777777779,
          "z": -0.4144444308209657
        },
        {
          "x": -0.05555555555555555,
          "z": -0.4166666529701398
        },
        {
          "x": -0.04999999999999999,
          "z": -0.42111109726848794
        },
        {
          "x": -0.04000000000000001,
          "z": -0.4266666526414231
        },
        {
          "x": -0.031111111111111117,
          "z": -0.42999998586518423
        },
        {
          "x": -0.023333333333333345,
          "z": -0.42999998586518423
        },
        {
          "x": -0.014444444444444454,
          "z": -0.42888887479059723
        },
        {
          "x": -0.0111111111111111,
          "z": -0.4277777637160102
        },
        {
          "x": -0.005555555555555564,
          "z": -0.424444430492249
        },
        {
          "x": -0.0022222222222222088,
          "z": -0.422222208343075
        },
        {
          "x": 0.003333333333333355,
          "z": -0.4166666529701398
        },
        {
          "x": 0.006666666666666654,
          "z": -0.4122222086717916
        },
        {
          "x": 0.012222222222222245,
          "z": -0.40222220900050826
        },
        {
          "x": 0.01777777777777778,
          "z": -0.3899999871800508
        },
        {
          "x": 0.0188888888888889,
          "z": -0.3866666539562897
        },
        {
          "x": 0.24222222222222223,
          "z": 0.5622222037410418
        },
        {
          "x": 0.24222222222222223,
          "z": 0.5811110920090217
        },
        {
          "x": 0.2411111111111111,
          "z": 0.5833333141581958
        },
        {
          "x": 0.23222222222222222,
          "z": 0.5966666470532402
        },
        {
          "x": 0.22444444444444445,
          "z": 0.6044444245753495
        },
        {
          "x": 0.2088888888888889,
          "z": 0.6188888685449809
        },
        {
          "x": 0.18666666666666665,
          "z": 0.6366666457383736
        },
        {
          "x": 0.16333333333333333,
          "z": 0.647777756484244
        },
        {
          "x": 0.15666666666666668,
          "z": 0.6499999786334181
        },
        {
          "x": 0.15333333333333332,
          "z": 0.651111089708005
        },
        {
          "x": 0.1433333333333333,
          "z": 0.6533333118571791
        },
        {
          "x": 0.13777777777777778,
          "z": 0.6544444229317663
        },
        {
          "x": 0.09555555555555556,
          "z": 0.6611110893792884
        },
        {
          "x": 0.08777777777777779,
          "z": 0.6622222004538754
        },
        {
          "x": -0.024444444444444435,
          "z": 0.6677777558268108
        },
        {
          "x": -0.025555555555555554,
          "z": 0.6677777558268108
        },
        {
          "x": -0.08555555555555555,
          "z": 0.6599999783047015
        },
        {
          "x": -0.09333333333333332,
          "z": 0.6588888672301143
        },
        {
          "x": -0.10777777777777778,
          "z": 0.6566666450809402
        },
        {
          "x": -0.11777777777777779,
          "z": 0.6544444229317663
        },
        {
          "x": -0.12222222222222223,
          "z": 0.6533333118571791
        },
        {
          "x": -0.13444444444444445,
          "z": 0.6499999786334181
        },
        {
          "x": -0.13777777777777778,
          "z": 0.6488888675588309
        },
        {
          "x": -0.14,
          "z": 0.646666645409657
        },
        {
          "x": -0.14111111111111113,
          "z": 0.6433333121858957
        }
      ],
      "ropeMinScale": null,
      "headContact": null
    },
    "bshuakauitl": {
      "a": -0.63333,
      "b": 0.64222,
      "heightFraction": 2.3031009639618274,
      "minSegmentScale": 0.65,
      "segments": [
        {
          "a": -0.26261,
          "b": 0.24689,
          "x0": -0.11279,
          "x1": 0.00697
        }
      ],
      "contactOutline": [
        {
          "x": -0.08555555555555555,
          "z": -0.4833333174453621
        },
        {
          "x": -0.07999999999999999,
          "z": -0.5422222043984752
        },
        {
          "x": -0.07444444444444445,
          "z": -0.5799999809344345
        },
        {
          "x": -0.07222222222222222,
          "z": -0.5844444252327827
        },
        {
          "x": -0.06333333333333332,
          "z": -0.6011110913515882
        },
        {
          "x": -0.061111111111111116,
          "z": -0.6044444245753494
        },
        {
          "x": -0.05888888888888888,
          "z": -0.6077777577991106
        },
        {
          "x": -0.053333333333333344,
          "z": -0.6155555353212199
        },
        {
          "x": -0.04666666666666666,
          "z": -0.6222222017687421
        },
        {
          "x": -0.04444444444444445,
          "z": -0.6244444239179161
        },
        {
          "x": -0.03777777777777777,
          "z": -0.6288888682162643
        },
        {
          "x": -0.03555555555555556,
          "z": -0.6299999792908513
        },
        {
          "x": -0.03,
          "z": -0.6322222014400254
        },
        {
          "x": -0.024444444444444435,
          "z": -0.6333333125146124
        },
        {
          "x": -0.01777777777777778,
          "z": -0.6333333125146124
        },
        {
          "x": -0.013333333333333336,
          "z": -0.6322222014400254
        },
        {
          "x": -0.010000000000000009,
          "z": -0.6288888682162643
        },
        {
          "x": -0.007777777777777772,
          "z": -0.6266666460670902
        },
        {
          "x": 0.01777777777777778,
          "z": -0.5733333144869123
        },
        {
          "x": 0.0188888888888889,
          "z": -0.5699999812631512
        },
        {
          "x": 0.0188888888888889,
          "z": 0.5699999812631511
        },
        {
          "x": 0.0011111111111111183,
          "z": 0.6277777571416772
        },
        {
          "x": 0,
          "z": 0.6311110903654384
        },
        {
          "x": -0.0022222222222222088,
          "z": 0.6355555346637864
        },
        {
          "x": -0.004444444444444445,
          "z": 0.6388888678875477
        },
        {
          "x": -0.006666666666666654,
          "z": 0.6411110900367216
        },
        {
          "x": -0.010000000000000009,
          "z": 0.6422222011113088
        },
        {
          "x": -0.016666666666666663,
          "z": 0.6422222011113088
        },
        {
          "x": -0.022222222222222227,
          "z": 0.6411110900367216
        },
        {
          "x": -0.026666666666666672,
          "z": 0.6388888678875477
        },
        {
          "x": -0.031111111111111117,
          "z": 0.6366666457383736
        },
        {
          "x": -0.033333333333333326,
          "z": 0.6355555346637864
        },
        {
          "x": -0.03777777777777777,
          "z": 0.6322222014400254
        },
        {
          "x": -0.03888888888888889,
          "z": 0.6311110903654384
        },
        {
          "x": -0.043333333333333335,
          "z": 0.6266666460670902
        },
        {
          "x": -0.04666666666666666,
          "z": 0.622222201768742
        },
        {
          "x": -0.0488888888888889,
          "z": 0.6188888685449809
        },
        {
          "x": -0.05111111111111111,
          "z": 0.6155555353212199
        },
        {
          "x": -0.053333333333333344,
          "z": 0.6122222020974586
        },
        {
          "x": -0.06333333333333332,
          "z": 0.593333313829479
        },
        {
          "x": -0.06444444444444444,
          "z": 0.5911110916803048
        },
        {
          "x": -0.06555555555555556,
          "z": 0.5877777584565438
        },
        {
          "x": -0.07999999999999999,
          "z": 0.5422222043984752
        },
        {
          "x": -0.08555555555555555,
          "z": 0.48333331744536223
        }
      ],
      "ropeMinScale": null,
      "headContact": null
    },
    "warhammer": {
      "a": -0.26444,
      "b": 0.45444,
      "heightFraction": 1.2979916279039463,
      "minSegmentScale": 0.75,
      "segments": [
        {
          "a": -0.16071,
          "b": 0.31683,
          "x0": -0.09482,
          "x1": 0.03491
        }
      ],
      "contactOutline": [
        {
          "x": -0.1522222222222222,
          "z": 0.30777776766060994
        },
        {
          "x": -0.10444444444444445,
          "z": -0.24444443640914865
        },
        {
          "x": -0.10222222222222221,
          "z": -0.24666665855832276
        },
        {
          "x": -0.10111111111111112,
          "z": -0.24777776963290976
        },
        {
          "x": -0.09555555555555556,
          "z": -0.2511111028566709
        },
        {
          "x": -0.08555555555555555,
          "z": -0.2566666582296061
        },
        {
          "x": -0.08333333333333334,
          "z": -0.25777776930419316
        },
        {
          "x": -0.0788888888888889,
          "z": -0.2599999914533672
        },
        {
          "x": -0.07555555555555554,
          "z": -0.2611111025279543
        },
        {
          "x": -0.06888888888888889,
          "z": -0.26333332467712833
        },
        {
          "x": -0.06333333333333332,
          "z": -0.2644444357517154
        },
        {
          "x": -0.045555555555555544,
          "z": -0.2644444357517154
        },
        {
          "x": -0.03777777777777777,
          "z": -0.26333332467712833
        },
        {
          "x": -0.031111111111111117,
          "z": -0.2622222136025413
        },
        {
          "x": -0.026666666666666672,
          "z": -0.2611111025279543
        },
        {
          "x": -0.023333333333333345,
          "z": -0.2599999914533672
        },
        {
          "x": -0.0188888888888889,
          "z": -0.25777776930419316
        },
        {
          "x": 0,
          "z": -0.2455555474837357
        },
        {
          "x": 0.0011111111111111183,
          "z": -0.24444443640914865
        },
        {
          "x": 0.13,
          "z": 0.26333332467712833
        },
        {
          "x": 0.13333333333333336,
          "z": 0.2788888797213469
        },
        {
          "x": 0.13666666666666666,
          "z": 0.29777776798932654
        },
        {
          "x": 0.1388888888888889,
          "z": 0.311111100884371
        },
        {
          "x": 0.14,
          "z": 0.33666665559987297
        },
        {
          "x": 0.14,
          "z": 0.339999988823634
        },
        {
          "x": 0.1388888888888889,
          "z": 0.36444443246454883
        },
        {
          "x": 0.13777777777777778,
          "z": 0.3844444318071156
        },
        {
          "x": 0.13555555555555554,
          "z": 0.40333332007509526
        },
        {
          "x": 0.13444444444444442,
          "z": 0.41111109759720454
        },
        {
          "x": 0.13222222222222224,
          "z": 0.4144444308209656
        },
        {
          "x": 0.13111111111111112,
          "z": 0.41555554189555277
        },
        {
          "x": 0.12111111111111111,
          "z": 0.42111109726848794
        },
        {
          "x": 0.11888888888888888,
          "z": 0.4222222083430749
        },
        {
          "x": 0.007777777777777772,
          "z": 0.449999985207751
        },
        {
          "x": 0.0022222222222222365,
          "z": 0.4511110962823379
        },
        {
          "x": -0.01777777777777778,
          "z": 0.4544444295060992
        },
        {
          "x": -0.032222222222222235,
          "z": 0.4544444295060992
        },
        {
          "x": -0.043333333333333335,
          "z": 0.45333331843151203
        },
        {
          "x": -0.0488888888888889,
          "z": 0.4522222073569251
        },
        {
          "x": -0.05777777777777779,
          "z": 0.449999985207751
        },
        {
          "x": -0.06333333333333332,
          "z": 0.44777776305857686
        },
        {
          "x": -0.06555555555555556,
          "z": 0.4466666519839899
        },
        {
          "x": -0.07444444444444445,
          "z": 0.4422222076856417
        },
        {
          "x": -0.07777777777777778,
          "z": 0.4399999855364676
        },
        {
          "x": -0.10111111111111112,
          "z": 0.4077777643734435
        },
        {
          "x": -0.10333333333333333,
          "z": 0.4044444311496824
        },
        {
          "x": -0.10666666666666666,
          "z": 0.39888887577674703
        },
        {
          "x": -0.14555555555555555,
          "z": 0.33222221130152474
        },
        {
          "x": -0.14666666666666667,
          "z": 0.32999998915235074
        },
        {
          "x": -0.14777777777777779,
          "z": 0.32666665592858957
        },
        {
          "x": -0.1522222222222222,
          "z": 0.30999998980978394
        }
      ],
      "ropeMinScale": null,
      "headContact": null
    },
    "pickshovel": {
      "a": -0.66889,
      "b": 0.66,
      "heightFraction": 1.845700249967123,
      "minSegmentScale": 0.65,
      "segments": [
        {
          "a": -0.28059,
          "b": 0.26088,
          "x0": -0.07686,
          "x1": 0.01495
        }
      ],
      "contactOutline": [
        {
          "x": -0.18666666666666665,
          "z": 0.3722222099866581
        },
        {
          "x": -0.08333333333333334,
          "z": -0.6577777561555274
        },
        {
          "x": -0.08222222222222222,
          "z": -0.6622222004538755
        },
        {
          "x": -0.07999999999999999,
          "z": -0.6644444226030496
        },
        {
          "x": -0.07777777777777778,
          "z": -0.6666666447522236
        },
        {
          "x": -0.07111111111111112,
          "z": -0.6688888669013977
        },
        {
          "x": -0.04999999999999999,
          "z": -0.6688888669013977
        },
        {
          "x": -0.04000000000000001,
          "z": -0.6633333115284625
        },
        {
          "x": -0.03666666666666665,
          "z": -0.6611110893792884
        },
        {
          "x": -0.033333333333333326,
          "z": -0.6577777561555274
        },
        {
          "x": -0.02888888888888888,
          "z": -0.6533333118571791
        },
        {
          "x": -0.026666666666666672,
          "z": -0.6499999786334181
        },
        {
          "x": -0.024444444444444435,
          "z": -0.6466666454096569
        },
        {
          "x": -0.0011111111111111183,
          "z": -0.6099999799482846
        },
        {
          "x": 0.016666666666666663,
          "z": -0.5799999809344345
        },
        {
          "x": 0.01777777777777778,
          "z": -0.5777777587852605
        },
        {
          "x": 0.023333333333333317,
          "z": -0.5655555369648031
        },
        {
          "x": 0.024444444444444435,
          "z": -0.5622222037410419
        },
        {
          "x": 0.033333333333333326,
          "z": -0.5277777604288437
        },
        {
          "x": 0.034444444444444444,
          "z": -0.5233333161304956
        },
        {
          "x": 0.03555555555555556,
          "z": -0.5188888718321474
        },
        {
          "x": 0.03666666666666668,
          "z": -0.5122222053846252
        },
        {
          "x": 0.0377777777777778,
          "z": -0.5044444278625159
        },
        {
          "x": 0.04666666666666669,
          "z": -0.424444430492249
        },
        {
          "x": 0.12,
          "z": 0.3188888784064803
        },
        {
          "x": 0.12,
          "z": 0.33444443345069885
        },
        {
          "x": 0.11555555555555558,
          "z": 0.5977777581278272
        },
        {
          "x": 0.11444444444444446,
          "z": 0.6099999799482847
        },
        {
          "x": 0.11333333333333334,
          "z": 0.6144444242466327
        },
        {
          "x": 0.11222222222222222,
          "z": 0.6166666463958068
        },
        {
          "x": 0.10777777777777775,
          "z": 0.6233333128433292
        },
        {
          "x": 0.10555555555555557,
          "z": 0.6255555349925033
        },
        {
          "x": 0.10444444444444445,
          "z": 0.6266666460670902
        },
        {
          "x": 0.09999999999999998,
          "z": 0.6288888682162643
        },
        {
          "x": 0.09555555555555556,
          "z": 0.6299999792908513
        },
        {
          "x": -0.04444444444444445,
          "z": 0.6599999783047015
        },
        {
          "x": -0.07,
          "z": 0.6599999783047015
        },
        {
          "x": -0.08222222222222222,
          "z": 0.6588888672301143
        },
        {
          "x": -0.10111111111111112,
          "z": 0.646666645409657
        },
        {
          "x": -0.11222222222222222,
          "z": 0.6388888678875477
        },
        {
          "x": -0.12111111111111111,
          "z": 0.6322222014400254
        },
        {
          "x": -0.1388888888888889,
          "z": 0.6166666463958068
        },
        {
          "x": -0.1433333333333333,
          "z": 0.6111110910228716
        },
        {
          "x": -0.14666666666666667,
          "z": 0.6066666467245234
        },
        {
          "x": -0.15555555555555556,
          "z": 0.5944444249040661
        },
        {
          "x": -0.16,
          "z": 0.5877777584565438
        },
        {
          "x": -0.16333333333333333,
          "z": 0.5822222030836086
        },
        {
          "x": -0.16666666666666669,
          "z": 0.5755555366360865
        },
        {
          "x": -0.1688888888888889,
          "z": 0.5711110923377383
        },
        {
          "x": -0.17222222222222222,
          "z": 0.5622222037410418
        },
        {
          "x": -0.17555555555555558,
          "z": 0.5522222040697586
        },
        {
          "x": -0.17666666666666667,
          "z": 0.5477777597714104
        },
        {
          "x": -0.18,
          "z": 0.533333315801779
        },
        {
          "x": -0.18555555555555556,
          "z": 0.4944444281912326
        },
        {
          "x": -0.18666666666666665,
          "z": 0.40555554222426937
        }
      ],
      "ropeMinScale": null,
      "headContact": null
    },
    "daggersword": {
      "a": -0.66889,
      "b": 0.66222,
      "heightFraction": 2.4034187010616814,
      "minSegmentScale": 0.65,
      "segments": [
        {
          "a": 0.06507,
          "b": 0.30883,
          "x0": -0.09482,
          "x1": 0.02693
        }
      ],
      "contactOutline": [
        {
          "x": -0.11444444444444443,
          "z": 0.03222222116302409
        },
        {
          "x": -0.09111111111111111,
          "z": -0.3966666536275731
        },
        {
          "x": -0.08333333333333334,
          "z": -0.49222220604205846
        },
        {
          "x": -0.06444444444444444,
          "z": -0.6411110900367217
        },
        {
          "x": -0.06333333333333332,
          "z": -0.6455555343350698
        },
        {
          "x": -0.05777777777777779,
          "z": -0.6633333115284625
        },
        {
          "x": -0.05555555555555555,
          "z": -0.6677777558268106
        },
        {
          "x": -0.054444444444444434,
          "z": -0.6688888669013977
        },
        {
          "x": -0.03888888888888889,
          "z": -0.6688888669013977
        },
        {
          "x": -0.03777777777777777,
          "z": -0.6666666447522236
        },
        {
          "x": -0.03666666666666665,
          "z": -0.6633333115284625
        },
        {
          "x": -0.03555555555555556,
          "z": -0.6599999783047014
        },
        {
          "x": -0.02111111111111111,
          "z": -0.5977777581278272
        },
        {
          "x": -0.0188888888888889,
          "z": -0.5877777584565438
        },
        {
          "x": -0.01777777777777778,
          "z": -0.5822222030836086
        },
        {
          "x": -0.016666666666666663,
          "z": -0.5744444255614993
        },
        {
          "x": -0.014444444444444454,
          "z": -0.5555555372935197
        },
        {
          "x": -0.012222222222222218,
          "z": -0.5322222047271918
        },
        {
          "x": -0.010000000000000009,
          "z": -0.508888872160864
        },
        {
          "x": 0.026666666666666672,
          "z": -0.09666666348907238
        },
        {
          "x": 0.033333333333333326,
          "z": 0.043333331908894546
        },
        {
          "x": 0.03666666666666668,
          "z": 0.34888887742033026
        },
        {
          "x": 0.03666666666666668,
          "z": 0.35222221064409154
        },
        {
          "x": 0.005555555555555536,
          "z": 0.5455555376222363
        },
        {
          "x": 0,
          "z": 0.5755555366360865
        },
        {
          "x": -0.0022222222222222088,
          "z": 0.5855555363073697
        },
        {
          "x": -0.02111111111111111,
          "z": 0.6499999786334181
        },
        {
          "x": -0.026666666666666672,
          "z": 0.6577777561555274
        },
        {
          "x": -0.02888888888888888,
          "z": 0.6599999783047015
        },
        {
          "x": -0.03,
          "z": 0.6611110893792884
        },
        {
          "x": -0.032222222222222235,
          "z": 0.6622222004538754
        },
        {
          "x": -0.0411111111111111,
          "z": 0.6622222004538754
        },
        {
          "x": -0.045555555555555544,
          "z": 0.6611110893792884
        },
        {
          "x": -0.04666666666666666,
          "z": 0.6599999783047015
        },
        {
          "x": -0.062222222222222234,
          "z": 0.6277777571416772
        },
        {
          "x": -0.06444444444444444,
          "z": 0.621111090694155
        },
        {
          "x": -0.06555555555555556,
          "z": 0.6166666463958068
        },
        {
          "x": -0.07111111111111112,
          "z": 0.5877777584565438
        },
        {
          "x": -0.10222222222222221,
          "z": 0.4077777643734435
        },
        {
          "x": -0.10999999999999999,
          "z": 0.3255555448540025
        },
        {
          "x": -0.11444444444444443,
          "z": 0.03888888761054643
        }
      ],
      "ropeMinScale": null,
      "headContact": null
    },
    "plainssword": {
      "a": -0.63222,
      "b": 0.65667,
      "heightFraction": 2.3271873320847947,
      "minSegmentScale": 0.65,
      "segments": [
        {
          "a": -0.54633,
          "b": -0.22065,
          "x0": -0.1088,
          "x1": 0.02693
        }
      ],
      "contactOutline": [
        {
          "x": -0.10333333333333333,
          "z": 0.6299999792908513
        },
        {
          "x": -0.09333333333333332,
          "z": -0.20444443772401527
        },
        {
          "x": -0.07555555555555554,
          "z": -0.5311110936526048
        },
        {
          "x": -0.07,
          "z": -0.5699999812631512
        },
        {
          "x": -0.06888888888888889,
          "z": -0.5755555366360864
        },
        {
          "x": -0.06666666666666668,
          "z": -0.5833333141581957
        },
        {
          "x": -0.06555555555555556,
          "z": -0.5855555363073698
        },
        {
          "x": -0.06333333333333332,
          "z": -0.5899999806057179
        },
        {
          "x": -0.061111111111111116,
          "z": -0.5933333138294791
        },
        {
          "x": -0.05888888888888888,
          "z": -0.5966666470532401
        },
        {
          "x": -0.05777777777777779,
          "z": -0.5977777581278272
        },
        {
          "x": -0.05555555555555555,
          "z": -0.5999999802770013
        },
        {
          "x": -0.04777777777777778,
          "z": -0.6077777577991106
        },
        {
          "x": -0.043333333333333335,
          "z": -0.6122222020974587
        },
        {
          "x": -0.03777777777777777,
          "z": -0.6166666463958068
        },
        {
          "x": -0.03,
          "z": -0.6222222017687421
        },
        {
          "x": -0.023333333333333345,
          "z": -0.6266666460670902
        },
        {
          "x": -0.0188888888888889,
          "z": -0.6288888682162643
        },
        {
          "x": -0.014444444444444454,
          "z": -0.6311110903654383
        },
        {
          "x": -0.0111111111111111,
          "z": -0.6322222014400254
        },
        {
          "x": -0.007777777777777772,
          "z": -0.6322222014400254
        },
        {
          "x": -0.003333333333333327,
          "z": -0.6299999792908513
        },
        {
          "x": -0.0022222222222222088,
          "z": -0.6288888682162643
        },
        {
          "x": 0,
          "z": -0.6266666460670902
        },
        {
          "x": 0.0022222222222222365,
          "z": -0.6222222017687421
        },
        {
          "x": 0.003333333333333355,
          "z": -0.6177777574703939
        },
        {
          "x": 0.034444444444444444,
          "z": 0.6255555349925033
        },
        {
          "x": 0.034444444444444444,
          "z": 0.6377777568129606
        },
        {
          "x": 0.033333333333333326,
          "z": 0.6411110900367216
        },
        {
          "x": 0.03111111111111109,
          "z": 0.6455555343350698
        },
        {
          "x": 0.026666666666666672,
          "z": 0.6533333118571791
        },
        {
          "x": 0.025555555555555554,
          "z": 0.6544444229317663
        },
        {
          "x": 0.023333333333333317,
          "z": 0.6566666450809402
        },
        {
          "x": -0.09222222222222223,
          "z": 0.6566666450809402
        },
        {
          "x": -0.09888888888888889,
          "z": 0.6555555340063532
        },
        {
          "x": -0.1,
          "z": 0.6544444229317663
        },
        {
          "x": -0.10111111111111112,
          "z": 0.6533333118571791
        },
        {
          "x": -0.10222222222222221,
          "z": 0.651111089708005
        },
        {
          "x": -0.10333333333333333,
          "z": 0.647777756484244
        }
      ],
      "ropeMinScale": null,
      "headContact": null
    },
    "dagger": {
      "a": -0.66889,
      "b": 0.66889,
      "heightFraction": 0,
      "minSegmentScale": 0.65,
      "segments": [
        {
          "a": -0.19667,
          "b": -0.00686,
          "x0": -0.07087,
          "x1": 0.02493
        }
      ],
      "contactOutline": [],
      "ropeMinScale": null,
      "headContact": null
    },
    "kylie": {
      "a": -0.19667,
      "b": 0.44556,
      "heightFraction": 0.9365954105405299,
      "minSegmentScale": 0.65,
      "segments": [
        {
          "a": -0.19068,
          "b": 0.35479,
          "x0": -0.15271,
          "x1": 0.19659
        }
      ],
      "contactOutline": [
        {
          "x": -0.1611111111111111,
          "z": 0.395555542552986
        },
        {
          "x": -0.09,
          "z": -0.06444444232604829
        },
        {
          "x": -0.08333333333333334,
          "z": -0.08555555274320203
        },
        {
          "x": -0.07999999999999999,
          "z": -0.09555555241448543
        },
        {
          "x": -0.06888888888888889,
          "z": -0.1255555514283354
        },
        {
          "x": -0.061111111111111116,
          "z": -0.14444443969631515
        },
        {
          "x": -0.05777777777777779,
          "z": -0.15111110614383738
        },
        {
          "x": -0.05555555555555555,
          "z": -0.1555555504421855
        },
        {
          "x": -0.053333333333333344,
          "z": -0.15888888366594667
        },
        {
          "x": -0.05111111111111111,
          "z": -0.16222221688970773
        },
        {
          "x": -0.04777777777777778,
          "z": -0.16666666118805595
        },
        {
          "x": -0.03555555555555556,
          "z": -0.17888888300851336
        },
        {
          "x": -0.034444444444444444,
          "z": -0.17999999408310036
        },
        {
          "x": -0.024444444444444435,
          "z": -0.18777777160520964
        },
        {
          "x": -0.01999999999999999,
          "z": -0.19111110482897076
        },
        {
          "x": -0.01777777777777778,
          "z": -0.1922222159035578
        },
        {
          "x": -0.015555555555555545,
          "z": -0.19333332697814487
        },
        {
          "x": -0.0111111111111111,
          "z": -0.19555554912731893
        },
        {
          "x": -0.006666666666666654,
          "z": -0.19666666020190599
        },
        {
          "x": 0,
          "z": -0.19666666020190599
        },
        {
          "x": 0.003333333333333355,
          "z": -0.19555554912731893
        },
        {
          "x": 0.005555555555555536,
          "z": -0.19444443805273187
        },
        {
          "x": 0.006666666666666654,
          "z": -0.19333332697814487
        },
        {
          "x": 0.010000000000000009,
          "z": -0.18999999375438376
        },
        {
          "x": 0.011111111111111127,
          "z": -0.1888888826797967
        },
        {
          "x": 0.013333333333333308,
          "z": -0.18555554945603558
        },
        {
          "x": 0.21111111111111114,
          "z": 0.4022222090005083
        },
        {
          "x": 0.21111111111111114,
          "z": 0.40333332007509526
        },
        {
          "x": 0.21000000000000002,
          "z": 0.40555554222426937
        },
        {
          "x": 0.20555555555555555,
          "z": 0.4144444308209656
        },
        {
          "x": 0.2033333333333333,
          "z": 0.4177777640447269
        },
        {
          "x": 0.19555555555555554,
          "z": 0.42555554156683617
        },
        {
          "x": 0.19444444444444442,
          "z": 0.4266666526414231
        },
        {
          "x": 0.19,
          "z": 0.4299999858651842
        },
        {
          "x": 0.18777777777777777,
          "z": 0.43111109693977134
        },
        {
          "x": 0.18333333333333335,
          "z": 0.43333331908894546
        },
        {
          "x": 0.17333333333333334,
          "z": 0.43777776338729346
        },
        {
          "x": 0.16555555555555557,
          "z": 0.44111109661105474
        },
        {
          "x": 0.15666666666666668,
          "z": 0.44333331876022863
        },
        {
          "x": 0.15111111111111108,
          "z": 0.4444444298348158
        },
        {
          "x": 0.1433333333333333,
          "z": 0.44555554090940275
        },
        {
          "x": 0.06333333333333335,
          "z": 0.44555554090940275
        },
        {
          "x": 0.025555555555555554,
          "z": 0.4444444298348158
        },
        {
          "x": 0.010000000000000009,
          "z": 0.44333331876022863
        },
        {
          "x": -0.11333333333333334,
          "z": 0.43333331908894546
        },
        {
          "x": -0.11777777777777779,
          "z": 0.4322222080143583
        },
        {
          "x": -0.12,
          "z": 0.43111109693977134
        },
        {
          "x": -0.14666666666666667,
          "z": 0.4177777640447269
        },
        {
          "x": -0.1511111111111111,
          "z": 0.41555554189555277
        },
        {
          "x": -0.15444444444444444,
          "z": 0.41333331974637866
        },
        {
          "x": -0.15555555555555556,
          "z": 0.4122222086717917
        },
        {
          "x": -0.1577777777777778,
          "z": 0.4099999865226176
        },
        {
          "x": -0.15888888888888889,
          "z": 0.40888887544803043
        },
        {
          "x": -0.1611111111111111,
          "z": 0.40333332007509526
        }
      ],
      "ropeMinScale": null,
      "headContact": null
    },
    "warcleaver": {
      "a": -0.16778,
      "b": 0.53333,
      "heightFraction": 1.0224629934510547,
      "minSegmentScale": 0.65,
      "segments": [
        {
          "a": -0.12674,
          "b": 0.25888,
          "x0": -0.08884,
          "x1": 0.05687
        }
      ],
      "contactOutline": [
        {
          "x": -0.07666666666666666,
          "z": -0.13666666217420587
        },
        {
          "x": -0.07333333333333333,
          "z": -0.14999999506925032
        },
        {
          "x": -0.07222222222222222,
          "z": -0.15111110614383738
        },
        {
          "x": -0.06888888888888889,
          "z": -0.15333332829301138
        },
        {
          "x": -0.06666666666666668,
          "z": -0.15444443936759844
        },
        {
          "x": -0.05777777777777779,
          "z": -0.15888888366594667
        },
        {
          "x": -0.05555555555555555,
          "z": -0.15999999474053372
        },
        {
          "x": -0.04444444444444445,
          "z": -0.1655555501134689
        },
        {
          "x": -0.04000000000000001,
          "z": -0.16666666118805595
        },
        {
          "x": -0.03,
          "z": -0.1677777722626429
        },
        {
          "x": -0.01777777777777778,
          "z": -0.1677777722626429
        },
        {
          "x": -0.0022222222222222088,
          "z": -0.1655555501134689
        },
        {
          "x": 0.0022222222222222365,
          "z": -0.16333332796429478
        },
        {
          "x": 0.006666666666666654,
          "z": -0.16111110581512067
        },
        {
          "x": 0.007777777777777772,
          "z": -0.15999999474053372
        },
        {
          "x": 0.12777777777777777,
          "z": 0.0022222221491741134
        },
        {
          "x": 0.1288888888888889,
          "z": 0.004444444298348116
        },
        {
          "x": 0.13555555555555554,
          "z": 0.2222222149174079
        },
        {
          "x": 0.13555555555555554,
          "z": 0.22666665921575602
        },
        {
          "x": 0.13222222222222224,
          "z": 0.46333331810279543
        },
        {
          "x": 0.12777777777777777,
          "z": 0.5188888718321474
        },
        {
          "x": 0.12555555555555553,
          "z": 0.5244444272050826
        },
        {
          "x": 0.12444444444444447,
          "z": 0.5266666493542567
        },
        {
          "x": 0.12333333333333335,
          "z": 0.5288888715034308
        },
        {
          "x": 0.12111111111111111,
          "z": 0.5311110936526049
        },
        {
          "x": 0.12,
          "z": 0.5322222047271918
        },
        {
          "x": 0.11777777777777776,
          "z": 0.533333315801779
        },
        {
          "x": 0.11333333333333334,
          "z": 0.533333315801779
        },
        {
          "x": 0.1111111111111111,
          "z": 0.5322222047271918
        },
        {
          "x": 0.09555555555555556,
          "z": 0.5211110939813215
        },
        {
          "x": 0.0922222222222222,
          "z": 0.5177777607575604
        },
        {
          "x": 0.08666666666666667,
          "z": 0.5122222053846253
        },
        {
          "x": 0.08555555555555555,
          "z": 0.5111110943100381
        },
        {
          "x": 0.06888888888888889,
          "z": 0.4888888728182974
        },
        {
          "x": -0.003333333333333327,
          "z": 0.38888887610546385
        },
        {
          "x": -0.04777777777777778,
          "z": 0.32222221163024145
        },
        {
          "x": -0.04999999999999999,
          "z": 0.3188888784064803
        },
        {
          "x": -0.07,
          "z": 0.2866666572434562
        },
        {
          "x": -0.07111111111111112,
          "z": 0.2844444350942821
        },
        {
          "x": -0.07222222222222222,
          "z": 0.28222221294510796
        },
        {
          "x": -0.07666666666666666,
          "z": -0.12777777357750952
        }
      ],
      "ropeMinScale": null,
      "headContact": null
    },
    "fishingspear": {
      "a": -0.65444,
      "b": 0.66111,
      "heightFraction": 2.1012481156611047,
      "minSegmentScale": 0.65,
      "segments": [
        {
          "a": -0.39648,
          "b": 0.12501,
          "x0": -0.07686,
          "x1": 0.03092
        }
      ],
      "contactOutline": [
        {
          "x": -0.09333333333333332,
          "z": 0.2944444347655655
        },
        {
          "x": -0.07222222222222222,
          "z": -0.6466666454096569
        },
        {
          "x": -0.07,
          "z": -0.6499999786334181
        },
        {
          "x": -0.06888888888888889,
          "z": -0.651111089708005
        },
        {
          "x": -0.06444444444444444,
          "z": -0.6544444229317662
        },
        {
          "x": -0.05111111111111111,
          "z": -0.6544444229317662
        },
        {
          "x": -0.04444444444444445,
          "z": -0.6533333118571791
        },
        {
          "x": -0.03555555555555556,
          "z": -0.651111089708005
        },
        {
          "x": -0.02777777777777779,
          "z": -0.648888867558831
        },
        {
          "x": -0.024444444444444435,
          "z": -0.647777756484244
        },
        {
          "x": -0.0111111111111111,
          "z": -0.6422222011113088
        },
        {
          "x": -0.003333333333333327,
          "z": -0.6388888678875476
        },
        {
          "x": 0.006666666666666654,
          "z": -0.6333333125146124
        },
        {
          "x": 0.014444444444444426,
          "z": -0.6244444239179161
        },
        {
          "x": 0.020000000000000018,
          "z": -0.6155555353212199
        },
        {
          "x": 0.021111111111111136,
          "z": -0.6111110910228716
        },
        {
          "x": 0.0788888888888889,
          "z": 0.2711111021992376
        },
        {
          "x": 0.0788888888888889,
          "z": 0.28999999046721725
        },
        {
          "x": 0.07777777777777778,
          "z": 0.3133333230335451
        },
        {
          "x": 0.07666666666666666,
          "z": 0.32444443377941545
        },
        {
          "x": 0.07555555555555554,
          "z": 0.33222221130152474
        },
        {
          "x": 0.05777777777777776,
          "z": 0.43555554123811935
        },
        {
          "x": 0.05444444444444446,
          "z": 0.45333331843151203
        },
        {
          "x": 0.04777777777777775,
          "z": 0.48777776174371024
        },
        {
          "x": 0.034444444444444444,
          "z": 0.5488888708459974
        },
        {
          "x": 0.03222222222222221,
          "z": 0.5577777594426938
        },
        {
          "x": 0.023333333333333317,
          "z": 0.5866666473819568
        },
        {
          "x": 0.015555555555555545,
          "z": 0.6055555356499365
        },
        {
          "x": 0.014444444444444426,
          "z": 0.6077777577991106
        },
        {
          "x": -0.00888888888888889,
          "z": 0.6544444229317663
        },
        {
          "x": -0.012222222222222218,
          "z": 0.6577777561555274
        },
        {
          "x": -0.015555555555555545,
          "z": 0.6599999783047015
        },
        {
          "x": -0.0188888888888889,
          "z": 0.6611110893792884
        },
        {
          "x": -0.024444444444444435,
          "z": 0.6611110893792884
        },
        {
          "x": -0.04000000000000001,
          "z": 0.646666645409657
        },
        {
          "x": -0.04444444444444445,
          "z": 0.6422222011113088
        },
        {
          "x": -0.045555555555555544,
          "z": 0.6399999789621347
        },
        {
          "x": -0.06555555555555556,
          "z": 0.5422222043984752
        },
        {
          "x": -0.07555555555555554,
          "z": 0.47555553992325295
        },
        {
          "x": -0.0788888888888889,
          "z": 0.4522222073569251
        },
        {
          "x": -0.09,
          "z": 0.37444443213583223
        },
        {
          "x": -0.09222222222222223,
          "z": 0.3555555438678526
        },
        {
          "x": -0.09333333333333332,
          "z": 0.3455555441965692
        }
      ],
      "ropeMinScale": null,
      "headContact": null
    },
    "fishingmace": {
      "a": -0.28333,
      "b": 0.55667,
      "heightFraction": 1.3048163645719062,
      "minSegmentScale": 0.65,
      "segments": [
        {
          "a": -0.07679,
          "b": 0.26488,
          "x0": -0.08684,
          "x1": 0.02693
        }
      ],
      "contactOutline": [
        {
          "x": -0.17888888888888888,
          "z": 0.31444443410813216
        },
        {
          "x": -0.17777777777777778,
          "z": 0.2611111025279542
        },
        {
          "x": -0.06444444444444444,
          "z": -0.18333332730686147
        },
        {
          "x": -0.03888888888888889,
          "z": -0.24777776963290976
        },
        {
          "x": -0.03777777777777777,
          "z": -0.24999999178208387
        },
        {
          "x": -0.03666666666666665,
          "z": -0.25222221393125793
        },
        {
          "x": -0.034444444444444444,
          "z": -0.25555554715501905
        },
        {
          "x": -0.01777777777777778,
          "z": -0.2766666575721728
        },
        {
          "x": -0.016666666666666663,
          "z": -0.27777776864675985
        },
        {
          "x": -0.003333333333333327,
          "z": -0.282222212945108
        },
        {
          "x": 0,
          "z": -0.283333324019695
        },
        {
          "x": 0.006666666666666654,
          "z": -0.283333324019695
        },
        {
          "x": 0.013333333333333308,
          "z": -0.282222212945108
        },
        {
          "x": 0.020000000000000018,
          "z": -0.2799999907959339
        },
        {
          "x": 0.03222222222222221,
          "z": -0.2755555464975858
        },
        {
          "x": 0.04222222222222222,
          "z": -0.2711111021992376
        },
        {
          "x": 0.04444444444444445,
          "z": -0.26999999112465056
        },
        {
          "x": 0.04999999999999999,
          "z": -0.26666665790088945
        },
        {
          "x": 0.053333333333333344,
          "z": -0.2644444357517154
        },
        {
          "x": 0.061111111111111116,
          "z": -0.25888888037878016
        },
        {
          "x": 0.06888888888888889,
          "z": -0.25222221393125793
        },
        {
          "x": 0.07111111111111112,
          "z": -0.24999999178208387
        },
        {
          "x": 0.07777777777777778,
          "z": -0.24333332533456165
        },
        {
          "x": 0.08111111111111113,
          "z": -0.23888888103621347
        },
        {
          "x": 0.08444444444444443,
          "z": -0.23222221458869124
        },
        {
          "x": 0.08555555555555555,
          "z": -0.22888888136493013
        },
        {
          "x": 0.11333333333333334,
          "z": 0.29777776798932654
        },
        {
          "x": 0.11333333333333334,
          "z": 0.40333332007509526
        },
        {
          "x": 0.09999999999999998,
          "z": 0.4966666503404067
        },
        {
          "x": 0.09888888888888892,
          "z": 0.49777776141499364
        },
        {
          "x": 0.0977777777777778,
          "z": 0.4988888724895806
        },
        {
          "x": 0.03222222222222221,
          "z": 0.5566666483681066
        },
        {
          "x": 0.02888888888888891,
          "z": 0.5566666483681066
        },
        {
          "x": -0.06888888888888889,
          "z": 0.5433333154730622
        },
        {
          "x": -0.07222222222222222,
          "z": 0.5422222043984752
        },
        {
          "x": -0.07555555555555554,
          "z": 0.5411110933238881
        },
        {
          "x": -0.07777777777777778,
          "z": 0.5399999822493011
        },
        {
          "x": -0.13444444444444445,
          "z": 0.5099999832354511
        },
        {
          "x": -0.1388888888888889,
          "z": 0.5055555389371029
        },
        {
          "x": -0.14555555555555555,
          "z": 0.4933333171166454
        },
        {
          "x": -0.14777777777777779,
          "z": 0.48777776174371024
        },
        {
          "x": -0.15555555555555556,
          "z": 0.4666666513265565
        },
        {
          "x": -0.1577777777777778,
          "z": 0.4599999848790344
        },
        {
          "x": -0.16,
          "z": 0.4522222073569251
        },
        {
          "x": -0.1622222222222222,
          "z": 0.44111109661105474
        },
        {
          "x": -0.17666666666666667,
          "z": 0.36222221031537494
        },
        {
          "x": -0.17888888888888888,
          "z": 0.32999998915235074
        }
      ],
      "ropeMinScale": null,
      "headContact": null
    },
    "harlyaolongsword": {
      "a": -0.17889,
      "b": 0.66778,
      "heightFraction": 1.1759431033717342,
      "minSegmentScale": 0.65,
      "segments": [
        {
          "a": -0.11875,
          "b": 0.09105,
          "x0": -0.08085,
          "x1": 0.01495
        }
      ],
      "contactOutline": [
        {
          "x": -0.10555555555555557,
          "z": 0.15222221721842444
        },
        {
          "x": -0.0788888888888889,
          "z": -0.1311111068012707
        },
        {
          "x": -0.07777777777777778,
          "z": -0.1355555510996188
        },
        {
          "x": -0.07333333333333333,
          "z": -0.14999999506925032
        },
        {
          "x": -0.07111111111111112,
          "z": -0.15666666151677255
        },
        {
          "x": -0.06888888888888889,
          "z": -0.16222221688970773
        },
        {
          "x": -0.06666666666666668,
          "z": -0.16666666118805595
        },
        {
          "x": -0.06555555555555556,
          "z": -0.16888888333723
        },
        {
          "x": -0.062222222222222234,
          "z": -0.17222221656099113
        },
        {
          "x": -0.05777777777777779,
          "z": -0.17444443871016518
        },
        {
          "x": -0.04666666666666666,
          "z": -0.1777777719339263
        },
        {
          "x": -0.03888888888888889,
          "z": -0.17888888300851336
        },
        {
          "x": -0.024444444444444435,
          "z": -0.17888888300851336
        },
        {
          "x": -0.004444444444444445,
          "z": -0.17666666085933924
        },
        {
          "x": -0.0011111111111111183,
          "z": -0.17444443871016518
        },
        {
          "x": 0.0011111111111111183,
          "z": -0.17222221656099113
        },
        {
          "x": 0.006666666666666654,
          "z": -0.16666666118805595
        },
        {
          "x": 0.007777777777777772,
          "z": -0.16444443903888184
        },
        {
          "x": 0.01777777777777778,
          "z": -0.13222221787585764
        },
        {
          "x": 0.04555555555555557,
          "z": 0.1455555507709022
        },
        {
          "x": 0.04555555555555557,
          "z": 0.14999999506925032
        },
        {
          "x": 0.033333333333333326,
          "z": 0.5066666500116899
        },
        {
          "x": 0.02888888888888891,
          "z": 0.5277777604288436
        },
        {
          "x": -0.006666666666666654,
          "z": 0.6488888675588309
        },
        {
          "x": -0.007777777777777772,
          "z": 0.6522222007825922
        },
        {
          "x": -0.00888888888888889,
          "z": 0.6544444229317663
        },
        {
          "x": -0.016666666666666663,
          "z": 0.6655555336776366
        },
        {
          "x": -0.0188888888888889,
          "z": 0.6677777558268108
        },
        {
          "x": -0.025555555555555554,
          "z": 0.6677777558268108
        },
        {
          "x": -0.02777777777777779,
          "z": 0.6666666447522236
        },
        {
          "x": -0.03,
          "z": 0.6622222004538754
        },
        {
          "x": -0.07333333333333333,
          "z": 0.5411110933238881
        },
        {
          "x": -0.07444444444444445,
          "z": 0.537777760100127
        },
        {
          "x": -0.08333333333333334,
          "z": 0.5111110943100381
        },
        {
          "x": -0.08444444444444443,
          "z": 0.5066666500116899
        },
        {
          "x": -0.10555555555555557,
          "z": 0.15444443936759844
        }
      ],
      "ropeMinScale": null,
      "headContact": null
    },
    "harlyaobroadsword": {
      "a": -0.16,
      "b": 0.65667,
      "heightFraction": 1.134275992099158,
      "minSegmentScale": 0.65,
      "segments": [
        {
          "a": -0.10277,
          "b": 0.06707,
          "x0": -0.07087,
          "x1": 0.01096
        }
      ],
      "contactOutline": [
        {
          "x": -0.11777777777777779,
          "z": 0.11999999605540024
        },
        {
          "x": -0.06555555555555556,
          "z": -0.12333332927916141
        },
        {
          "x": -0.06444444444444444,
          "z": -0.12777777357750952
        },
        {
          "x": -0.061111111111111116,
          "z": -0.13666666217420587
        },
        {
          "x": -0.05888888888888888,
          "z": -0.13999999539796693
        },
        {
          "x": -0.05777777777777779,
          "z": -0.14111110647255398
        },
        {
          "x": -0.05666666666666667,
          "z": -0.14222221754714104
        },
        {
          "x": -0.05111111111111111,
          "z": -0.1477777729200762
        },
        {
          "x": -0.025555555555555554,
          "z": -0.15666666151677255
        },
        {
          "x": -0.016666666666666663,
          "z": -0.15888888366594667
        },
        {
          "x": -0.0111111111111111,
          "z": -0.15999999474053372
        },
        {
          "x": -0.005555555555555564,
          "z": -0.15999999474053372
        },
        {
          "x": -0.0022222222222222088,
          "z": -0.1577777725913596
        },
        {
          "x": -0.0011111111111111183,
          "z": -0.15666666151677255
        },
        {
          "x": 0.010000000000000009,
          "z": -0.1311111068012707
        },
        {
          "x": 0.062222222222222234,
          "z": 0.11777777390622612
        },
        {
          "x": 0.06555555555555553,
          "z": 0.13777777324879292
        },
        {
          "x": 0.06555555555555553,
          "z": 0.1433333286217281
        },
        {
          "x": -0.012222222222222218,
          "z": 0.6322222014400254
        },
        {
          "x": -0.014444444444444454,
          "z": 0.6433333121858957
        },
        {
          "x": -0.016666666666666663,
          "z": 0.6499999786334181
        },
        {
          "x": -0.01777777777777778,
          "z": 0.6533333118571791
        },
        {
          "x": -0.0188888888888889,
          "z": 0.6555555340063532
        },
        {
          "x": -0.02111111111111111,
          "z": 0.6566666450809402
        },
        {
          "x": -0.0411111111111111,
          "z": 0.6566666450809402
        },
        {
          "x": -0.043333333333333335,
          "z": 0.6544444229317663
        },
        {
          "x": -0.04444444444444445,
          "z": 0.647777756484244
        },
        {
          "x": -0.045555555555555544,
          "z": 0.6411110900367216
        },
        {
          "x": -0.11777777777777779,
          "z": 0.12888888465209658
        }
      ],
      "ropeMinScale": null,
      "headContact": null
    }
  };
  const AUTHORED_BROADSWORD={"toolScale":1,"heightMultiplier":0.5,"primaryGrip":{"position":{"x":0,"y":0,"z":0},"rotationDeg":{"pitch":0,"yaw":0,"roll":0}},"customGripAxis":{"enabled":false,"start":{"x":0,"y":0,"z":0},"end":{"x":0,"y":0,"z":0.5}},"secondaryGripSpan":{"enabled":false,"startZ":0,"endZ":0},"primaryGripSpan":{"enabled":false,"startZ":0,"endZ":0},"gripMode":null,"rangedPrimaryGrip":{"position":{"x":0,"y":0,"z":0},"rotationDeg":{"pitch":0,"yaw":0,"roll":0}},"rangedSecondaryGripSpan":{"enabled":false,"startZ":0,"endZ":0},"rangedGripMode":null,"lengthProfile":{"a":-0.16,"b":0.65667,"heightFraction":1.134275992099158,"minSegmentScale":0.65,"segments":[{"a":-0.10277,"b":0.06707,"x0":-0.07087,"x1":0.01096}],"contactOutline":[{"x":-0.11777777777777779,"z":0.11999999605540024},{"x":-0.06555555555555556,"z":-0.12333332927916141},{"x":-0.06444444444444444,"z":-0.12777777357750952},{"x":-0.061111111111111116,"z":-0.13666666217420587},{"x":-0.05888888888888888,"z":-0.13999999539796693},{"x":-0.05777777777777779,"z":-0.14111110647255398},{"x":-0.05666666666666667,"z":-0.14222221754714104},{"x":-0.05111111111111111,"z":-0.1477777729200762},{"x":-0.025555555555555554,"z":-0.15666666151677255},{"x":-0.016666666666666663,"z":-0.15888888366594667},{"x":-0.0111111111111111,"z":-0.15999999474053372},{"x":-0.005555555555555564,"z":-0.15999999474053372},{"x":-0.0022222222222222088,"z":-0.1577777725913596},{"x":-0.0011111111111111183,"z":-0.15666666151677255},{"x":0.010000000000000009,"z":-0.1311111068012707},{"x":0.062222222222222234,"z":0.11777777390622612},{"x":0.06555555555555553,"z":0.13777777324879292},{"x":0.06555555555555553,"z":0.1433333286217281},{"x":-0.012222222222222218,"z":0.6322222014400254},{"x":-0.014444444444444454,"z":0.6433333121858957},{"x":-0.016666666666666663,"z":0.6499999786334181},{"x":-0.01777777777777778,"z":0.6533333118571791},{"x":-0.0188888888888889,"z":0.6555555340063532},{"x":-0.02111111111111111,"z":0.6566666450809402},{"x":-0.0411111111111111,"z":0.6566666450809402},{"x":-0.043333333333333335,"z":0.6544444229317663},{"x":-0.04444444444444445,"z":0.647777756484244},{"x":-0.045555555555555544,"z":0.6411110900367216},{"x":-0.11777777777777779,"z":0.12888888465209658}],"ropeMinScale":null,"headContact":null}}; // New shape absent from older defaults.
  const WEAPON_SCALE_TOOLS=new Set(['hatchet','hoe','pickshovel','fishingspear','fishingmace','bshuakauitl','hachututorchstaff','hachututorchflail','grappleflail','warhammer','workhammer','daggersword','plainssword','dagger','kylie','warcleaver','harlyaolongsword','harlyaobroadsword','crossbow','crossbowloaded','scatterbow','scatterbowloaded','shortbow','longbow','bow','sling','throwingflask','bgungku','greatclub','porakanekigreatclub','heavymallet','roundshield']); // Weapon shapes and their normalized crafted aliases.
  function isWeaponScaleTool(value){return WEAPON_SCALE_TOOLS.has(toolKeyFor(value))||!!global.ModularWeapons?.decode?.(value);}
  const WEAPON_HEIGHT_PRESET='weapon-height-inactive-20261126-v1'; // Reset existing weapon settings once; later explicit edits remain authorable.
  const KYLIE_SCALE_PRESET = 'kylie-scale-20261128-v1'; // One-time Kylie-only migration for saved grip drafts.
  function defaultHeightMultiplier(key){return key==='kylie'?DEFAULT_DATA.tools.kylie.heightMultiplier:isWeaponScaleTool(key)?0:(DEFAULT_DATA.tools[key]?.heightMultiplier??DEFAULT_HEIGHT_MULTIPLIER);}
  // Shared item-shape calibration; distinct from main-hand grips and attack keyframes.
  const OFFHAND_DEFAULTS = {
    roundshield: {x:0,y:0,z:.045,pitch:90,yaw:0,roll:0,scale:1,independentGuard:true,
      guard:{x:0,y:-.12,z:.05,pitch:-90,yaw:-90,roll:0,elbow:{x:0,y:-.14,z:.03}},
      counterWindup:{x:.05,y:.19,z:.23,pitch:-70,yaw:-50,roll:10,elbow:{x:.04,y:-.13,z:.09}},
      counterStrike:{x:.03,y:.20,z:.27,pitch:-65,yaw:-45,roll:10,elbow:{x:.04,y:-.12,z:.11}}},
    dagger: {x:0,y:0,z:0,pitch:0,yaw:0,roll:0,scale:1,independentGuard:true,
      guard:{x:.18,y:.05,z:.005,pitch:0,yaw:130,roll:36,elbow:{x:.04,y:-.14,z:.05}},
      counterWindup:{x:.06,y:.19,z:.30,pitch:-30,yaw:50,roll:65,elbow:{x:.03,y:-.12,z:.10}},
      counterStrike:{x:.04,y:.17,z:.32,pitch:-20,yaw:40,roll:75,elbow:{x:.03,y:-.12,z:.12}}},
  }; // Dagger neutral pose from the author's Grip JSON; elbows and counter phases remain provisional.
  const OFFHAND_CHANNELS = ['x','y','z','pitch','yaw','roll']; // Shared validation and editor controls.
  function offhandNumber(v, fallback, min, max) {
    return typeof v==='number'&&Number.isFinite(v)?Math.max(min,Math.min(max,v)):fallback;
  }
  function normalizeOffhandAttachments(raw) {
    const result={};
    for (const [key,base] of Object.entries(OFFHAND_DEFAULTS)) {
      const input=raw?.[key]||{}, entry={};
      for (const c of OFFHAND_CHANNELS) {
        const limit=['x','y','z'].includes(c)?1.5:180;
        entry[c]=offhandNumber(input[c],base[c],-limit,limit);
      }
      entry.scale=offhandNumber(input.scale,base.scale,.1,3);
      if (base.guard) {
        entry.independentGuard=key==='roundshield'||(typeof input.independentGuard==='boolean'?input.independentGuard:base.independentGuard);
        for(const stance of ['guard','counterWindup','counterStrike']){
          const pose=entry[stance]={}; // Each pose owns its independent shoulder-relative elbow.
          for(const c of OFFHAND_CHANNELS){
            const limit=['x','y','z'].includes(c)?1.5:180;
            pose[c]=offhandNumber(input[stance]?.[c],base[stance][c],-limit,limit);
          }
          pose.elbow={};
          for(const axis of ['x','y','z'])pose.elbow[axis]=offhandNumber(input[stance]?.elbow?.[axis],base[stance].elbow[axis],-1.5,1.5);
        }
      }
      result[key]=entry;
    }
    return result;
  }
  function offhandAttachmentForTool(value) {
    const key=toolKeyFor(value);
    return Object.prototype.hasOwnProperty.call(data.offhandAttachments,key)?data.offhandAttachments[key]:null;
  }
  // Sample the same phase clock as the actual raised hold/riposte. Never mirror the
  // anatomical left-hand guard when the right-hand attack changes direction.
  function sampleOffhandStance(entry, kind, progress, timing={}) {
    if(!entry)return null;
    if(!kind)return entry.independentGuard?entry.guard:null;
    const t=clamp01(progress),wf=clamp01(timing.windupFrac??.5);
    const sf=Math.max(wf,clamp01(timing.strikeFrac??1)),hf=Math.max(sf,clamp01(timing.holdFrac??1));
    const riposte=kind==='counterRiposte';
    const from=riposte||kind==='counterShieldReassert'?entry.counterWindup:entry.guard;
    const wind=entry.counterWindup, strike=riposte?entry.counterStrike:wind; // A held block never advances to a riposte.
    if(!riposte&&t>=wf)return wind;
    let a,b,k;
    if(t<=wf){a=from;b=wind;k=clamp01(global.Combat?.windupPoseProgress?.(t/Math.max(1e-6,wf),timing.windupSlowdown??0)??t/Math.max(1e-6,wf));}
    else if(t<=sf){a=wind;b=strike;k=clamp01((t-wf)/Math.max(1e-6,sf-wf));}
    else if(t<=hf){return strike;}
    else{a=strike;b=wind;k=clamp01((t-hf)/Math.max(1e-6,1-hf));} // Return to the raised guard until Counter Shield is lowered.
    if(k<=0||a===b)return a;if(k>=1)return b;
    const out={elbow:{}};
    for(const c of OFFHAND_CHANNELS){
      const delta=b[c]-a[c];
      out[c]=a[c]+(c==='pitch'||c==='yaw'||c==='roll'?((delta+540)%360)-180:delta)*k;
    }
    for(const axis of ['x','y','z'])out.elbow[axis]=a.elbow[axis]+(b.elbow[axis]-a.elbow[axis])*k;
    return out;
  }
  function counterOffhandKindForAction(action) {
    return action==='counter_shield'?'counterShield':action==='counter_shield_riposte'?'counterRiposte':null;
  }
  function offhandStanceKeyForAction(action,phase) {
    const kind=counterOffhandKindForAction(action);
    if(kind==='counterRiposte')return phase==='strike'?'counterStrike':'counterWindup';
    if(kind==='counterShield')return phase==='neutral'?'guard':'counterWindup';
    return 'guard';
  }
  let offhandSampleCache=null; // Reuse the same pose across hand and elbow reads at an identical timeline sample.
  function currentOffhandStance(shield=global.HobunjiShieldEquipment?.presentation?.(),runtimeSnapshot=undefined) {
    if(!shield)return null;
    const entry=offhandAttachmentForTool(shield.key);
    if(!entry)return null;
    let kind,progress,wf,sf,hf,slow;
    if(inAttackEditor()){
      kind=counterOffhandKindForAction(document.getElementById('actionSelect')?.value);
      if(!kind)return sampleOffhandStance(entry,null,0);
      progress=global.HobunjiAttackEditorToolContext?.previewProgress??(Number(document.getElementById('scrub')?.value)||0); // Exact animation time, not a rounded HTML range value.
      wf=Number(document.getElementById('windupFrac')?.value??.5);sf=Number(document.getElementById('strikeFrac')?.value??1);hf=Number(document.getElementById('holdFrac')?.value??1);
    }else{
      const snapshot=runtimeSnapshot===undefined?global.WeaponToolStances?.getRuntimeState?.():runtimeSnapshot;
      kind=snapshot?.combatOffhandStance;
      if(!kind)return global.Combat?.counterShieldPlayerPresentation?.isRaised?.(shield.key)?entry.counterWindup:sampleOffhandStance(entry,null,0); // No guard drop in the brief gap before the next hold visual.
      progress=snapshot.combatProgress;wf=snapshot.combatWindupFrac;sf=snapshot.combatStrikeFrac;hf=snapshot.combatHoldFrac;slow=snapshot.combatWindupSlowdown;
    }
    const cached=offhandSampleCache;
    if(cached?.entry===entry&&cached.kind===kind&&cached.progress===progress&&cached.wf===wf&&cached.sf===sf&&cached.hf===hf&&cached.slow===slow)return cached.pose;
    const pose=sampleOffhandStance(entry,kind,progress,{windupFrac:wf,strikeFrac:sf,holdFrac:hf,windupSlowdown:slow});
    offhandSampleCache={entry,kind,progress,wf,sf,hf,slow,pose};return pose;
  }
  function normalizeData(raw) {
    const next = clone(raw || DEFAULT_DATA);
    const previousPrimaryRotationPreset = next.primaryRotationPreset; // Missing/older marker means saved grip rotations need the new authoritative weapon table once.
    const previousRangedGripPreset = next.rangedGripPreset; // Missing marker identifies drafts created before melee/ranged grip separation.
    const resetTwoHandSpans = next.twoHandSpanPreset !== TWO_HAND_SPAN_PRESET; // Old drafts adopt both stance-authored ranges, leaving 1H grips unchanged.
    const resetManualMeleeSpans = next.manualMeleeSpanPreset !== MANUAL_MELEE_SPAN_PRESET; // Old local drafts receive the manual ranges without changing primary grips or scales.
    const resetLongHaftGrips = next.longHaftGripPreset !== LONG_HAFT_GRIP_PRESET; // Older drafts adopt the measured long-haft 1H centers and paired ranges once.
    const resetWeaponHeights=next.weaponHeightPreset!==WEAPON_HEIGHT_PRESET; // Also migrates local drafts from the proportional experiment.
    const resetHeightMultipliers = next.heightMultiplierPreset !== HEIGHT_MULTIPLIER_PRESET; // Drafts from the all-1.0 default era adopt the 0.5 default once.
    const resetFluteGrip = next.fluteGripPreset !== FLUTE_GRIP_PRESET; // Previously saved flute grips adopt these exported coordinates only once.
    const resetAuthoredHandRotations = next.authoredHandRotationsPreset !== AUTHORED_HAND_ROTATIONS_PRESET; // Prior drafts get the corrected hand rotations once, without migrating tool placement.
    next.schema = SCHEMA;
    next.offhandAttachments = normalizeOffhandAttachments(next.offhandAttachments);
    next.secondaryGripPreset = SECONDARY_GRIP_PRESET;
    next.twoHandSpanPreset = TWO_HAND_SPAN_PRESET;
    next.manualMeleeSpanPreset = MANUAL_MELEE_SPAN_PRESET;
    next.longHaftGripPreset = LONG_HAFT_GRIP_PRESET;
    next.primaryRotationPreset = PRIMARY_ROTATION_PRESET;
    next.rangedGripPreset = RANGED_GRIP_PRESET;
    next.heightMultiplierPreset = HEIGHT_MULTIPLIER_PRESET;
    next.weaponHeightPreset=WEAPON_HEIGHT_PRESET;
    next.fluteGripPreset = FLUTE_GRIP_PRESET;
    next.authoredHandRotationsPreset = AUTHORED_HAND_ROTATIONS_PRESET;
    const rawTools = next.tools && typeof next.tools === 'object' ? next.tools : {}; // Saved drafts override defaults, while newly added weapon defaults still appear after upgrades.
    next.tools = { ...clone(DEFAULT_DATA.tools), ...rawTools };
    next.tools.harlyaobroadsword ||= clone(AUTHORED_BROADSWORD);
    if (next.kylieScalePreset !== KYLIE_SCALE_PRESET && next.tools.kylie) {
      next.tools.kylie.toolScale = DEFAULT_DATA.tools.kylie.toolScale;
      next.tools.kylie.heightMultiplier = DEFAULT_DATA.tools.kylie.heightMultiplier;
    }
    next.kylieScalePreset = KYLIE_SCALE_PRESET;
    // Install approved bands once, without replacing unrelated grip edits.
    if(next.groundGeometryPreset!==GROUND_GEOMETRY_PRESET)for(const [key,profile] of Object.entries(AUTHORED_GROUND_PROFILES)){
      const entry=next.tools[key];if(entry&&typeof entry==='object')entry.lengthProfile=clone(profile);
    }
    if(next.groundGeometryPreset!==GROUND_GEOMETRY_PRESET){
      // Latest exported base sizes; preserve unrelated hand transforms.
      for(const [key,scale] of Object.entries({hachututorchstaff:1,dagger:.75,fishingmace:.9}))if(next.tools[key])next.tools[key].toolScale=scale;
    }
    next.groundGeometryPreset=GROUND_GEOMETRY_PRESET;
    if (resetFluteGrip) next.tools.flute = clone(DEFAULT_DATA.tools.flute); // One-time targeted replacement preserves every unrelated tool, including unsaved drafts.
    for (const [toolKey, entry] of Object.entries(next.tools)) {
      if (!entry || typeof entry !== 'object') continue;
      const fallbackEntry = DEFAULT_DATA.tools[toolKey] || {}; // Lets pre-scale local drafts inherit the new committed scale for that same shape.
      entry.toolScale = normalizeToolScale(entry.toolScale, fallbackEntry.toolScale ?? 1);
      entry.aperture = normalizeAperture(entry.aperture ?? fallbackEntry.aperture);
      if (!entry.aperture) delete entry.aperture;
      entry.heightMultiplier = (resetWeaponHeights&&isWeaponScaleTool(toolKey))||resetHeightMultipliers
        ? defaultHeightMultiplier(toolKey)
        : normalizeHeightMultiplier(entry.heightMultiplier,defaultHeightMultiplier(toolKey));
      entry.primaryGrip = normalizeTransform(entry.primaryGrip);
      entry.customGripAxis = normalizeCustomGripAxis(entry.customGripAxis ?? fallbackEntry.customGripAxis); // One optional 3D axis per tool, independent of 1H and ranged grip anchors.
      if (previousPrimaryRotationPreset !== PRIMARY_ROTATION_PRESET) {
        entry.primaryGrip.position.x = HATCHET_PRIMARY_GRIP_EXAMPLE.x; // Hatchet's authored X belongs to the shared hand-on-item frame.
        entry.primaryGrip.position.y = HATCHET_PRIMARY_GRIP_EXAMPLE.y; // Hatchet's authored Y belongs to the shared hand-on-item frame.
        entry.primaryGrip.rotationDeg = { ...HATCHET_PRIMARY_GRIP_EXAMPLE.rotationDeg }; // Hatchet rotation is the shared example for every weapon.
      }
      entry.secondaryGripSpan = inferredSpan(entry);
      entry.primaryGripSpan = inferredSpan({ secondaryGripSpan: entry.primaryGripSpan });
      entry.secondaryGrip = disabledLegacySecondary();
      entry.gripMode = normalizeGripMode(entry.gripMode);
      // Ranged grip metadata starts as an exact copy of the melee grip for
      // legacy/default data, then becomes independently authorable. Existing
      // weapons therefore keep their current hand placement until an artist
      // explicitly edits the Ranged set in the Attack Animation Editor.
      entry.rangedPrimaryGrip = normalizeTransform(entry.rangedPrimaryGrip ?? entry.primaryGrip);
      if (resetAuthoredHandRotations) {
        // Apply only exported rotations, never X/Y/Z, 3D Nut/Bridge endpoints, span percentages, tool scales or grip mode.
        if (toolKey === 'kurraya' || toolKey === 'flute') entry.primaryGrip.rotationDeg = { ...DEFAULT_DATA.tools[toolKey].primaryGrip.rotationDeg };
        if (toolKey === 'bshuakauitl' || toolKey === 'kurraya') entry.rangedPrimaryGrip.rotationDeg = { ...DEFAULT_DATA.tools[toolKey].rangedPrimaryGrip.rotationDeg };
      }
      entry.rangedSecondaryGripSpan = inferredSpan({
        secondaryGripSpan: entry.rangedSecondaryGripSpan ?? entry.secondaryGripSpan,
        primaryGrip: entry.rangedPrimaryGrip,
      });
      entry.rangedGripMode = normalizeGripMode(entry.rangedGripMode ?? entry.gripMode);
      if (resetManualMeleeSpans && MANUAL_MELEE_SPAN_TOOLS.has(toolKey)) {
        entry.secondaryGripSpan = clone(fallbackEntry.secondaryGripSpan);
        entry.rangedSecondaryGripSpan = clone(fallbackEntry.rangedSecondaryGripSpan);
      }
      if (resetTwoHandSpans && MANUAL_MELEE_SPAN_TOOLS.has(toolKey)) {
        entry.primaryGripSpan = clone(fallbackEntry.primaryGripSpan);
        entry.secondaryGripSpan = clone(fallbackEntry.secondaryGripSpan);
        entry.rangedSecondaryGripSpan = clone(fallbackEntry.rangedSecondaryGripSpan);
      }
      if (toolKey === 'dagger') {
        const ranged = entry.rangedPrimaryGrip;
        const rr = ranged?.rotationDeg || {};
        const untouchedAutoGuess = AUTO_DAGGER_RANGED_PRESETS.has(previousRangedGripPreset)
          && Math.abs(entry.toolScale - 0.55) < 1e-9
          && Math.abs(numberOrZero(ranged?.position?.x) - HATCHET_PRIMARY_GRIP_EXAMPLE.x) < 1e-9
          && Math.abs(numberOrZero(ranged?.position?.y) - HATCHET_PRIMARY_GRIP_EXAMPLE.y) < 1e-9
          && Math.abs(numberOrZero(ranged?.position?.z) - 0.28) < 1e-9
          && numberOrZero(rr.pitch) === HATCHET_PRIMARY_GRIP_EXAMPLE.rotationDeg.pitch
          && numberOrZero(rr.yaw) === HATCHET_PRIMARY_GRIP_EXAMPLE.rotationDeg.yaw
          && numberOrZero(rr.roll) === HATCHET_PRIMARY_GRIP_EXAMPLE.rotationDeg.roll;
        const untouchedPreviousAuthoredGrip = previousRangedGripPreset === PRE_END_FLIP_DAGGER_RANGED_PRESET
          && Math.abs(entry.toolScale - 0.55) < 1e-9
          && Math.abs(numberOrZero(ranged?.position?.x) - 0) < 1e-9
          && Math.abs(numberOrZero(ranged?.position?.y) - (-0.05)) < 1e-9
          && Math.abs(numberOrZero(ranged?.position?.z) - (-0.3)) < 1e-9
          && numberOrZero(rr.pitch) === HATCHET_PRIMARY_GRIP_EXAMPLE.rotationDeg.pitch
          && numberOrZero(rr.yaw) === HATCHET_PRIMARY_GRIP_EXAMPLE.rotationDeg.yaw
          && numberOrZero(rr.roll) === HATCHET_PRIMARY_GRIP_EXAMPLE.rotationDeg.roll;
        const untouchedPreviousMirroredTrial = previousRangedGripPreset === PRE_MIRRORED_DAGGER_RANGED_PRESET
          && Math.abs(entry.toolScale - 0.55) < 1e-9
          && Math.abs(numberOrZero(ranged?.position?.x) - 0) < 1e-9
          && Math.abs(numberOrZero(ranged?.position?.y) - (-0.05)) < 1e-9
          && Math.abs(numberOrZero(ranged?.position?.z) - 0.28) < 1e-9
          && numberOrZero(rr.pitch) === HATCHET_PRIMARY_GRIP_EXAMPLE.rotationDeg.pitch
          && numberOrZero(rr.yaw) === HATCHET_PRIMARY_GRIP_EXAMPLE.rotationDeg.yaw
          && numberOrZero(rr.roll) === HATCHET_PRIMARY_GRIP_EXAMPLE.rotationDeg.roll;
        const untouchedPreAuthoredClone = previousRangedGripPreset === PRE_AUTHORED_RANGED_GRIP_PRESET
          && Math.abs(entry.toolScale - 1) < 1e-9
          && Math.abs(numberOrZero(ranged?.position?.x) - HATCHET_PRIMARY_GRIP_EXAMPLE.x) < 1e-9
          && Math.abs(numberOrZero(ranged?.position?.y) - HATCHET_PRIMARY_GRIP_EXAMPLE.y) < 1e-9
          && Math.abs(numberOrZero(ranged?.position?.z) - numberOrZero(entry.primaryGrip?.position?.z)) < 1e-9
          && numberOrZero(rr.pitch) === HATCHET_PRIMARY_GRIP_EXAMPLE.rotationDeg.pitch
          && numberOrZero(rr.yaw) === HATCHET_PRIMARY_GRIP_EXAMPLE.rotationDeg.yaw
          && numberOrZero(rr.roll) === HATCHET_PRIMARY_GRIP_EXAMPLE.rotationDeg.roll;
        if (untouchedAutoGuess || untouchedPreviousAuthoredGrip || untouchedPreviousMirroredTrial || untouchedPreAuthoredClone) {
          const authoredDagger = DEFAULT_DATA.tools.dagger; // Canonical authored dagger values replace only known untouched generated defaults.
          entry.toolScale = normalizeToolScale(authoredDagger.toolScale, 1);
          entry.rangedPrimaryGrip = normalizeTransform(authoredDagger.rangedPrimaryGrip);
          entry.rangedSecondaryGripSpan = inferredSpan({
            secondaryGripSpan: authoredDagger.rangedSecondaryGripSpan,
            primaryGrip: entry.rangedPrimaryGrip,
          });
          entry.rangedGripMode = normalizeGripMode(authoredDagger.rangedGripMode);
        }
      }
      if (toolKey === 'fishingspear') {
        const ranged = entry.rangedPrimaryGrip;
        const rr = ranged?.rotationDeg || {};
        const untouchedPreSpearMirrorGrip = previousRangedGripPreset === PRE_SPEAR_END_FLIP_RANGED_PRESET
          && Math.abs(entry.toolScale - 1.15) < 1e-9
          && Math.abs(numberOrZero(ranged?.position?.x) - (-0.04)) < 1e-9
          && Math.abs(numberOrZero(ranged?.position?.y) - (-0.04)) < 1e-9
          && Math.abs(numberOrZero(ranged?.position?.z) - 0) < 1e-9
          && numberOrZero(rr.pitch) === HATCHET_PRIMARY_GRIP_EXAMPLE.rotationDeg.pitch
          && numberOrZero(rr.yaw) === HATCHET_PRIMARY_GRIP_EXAMPLE.rotationDeg.yaw
          && numberOrZero(rr.roll) === HATCHET_PRIMARY_GRIP_EXAMPLE.rotationDeg.roll;
        if (untouchedPreSpearMirrorGrip) {
          // The corrected Tool End Flip rotates the sprite 180° in its own plane.
          // The old spear center used Z=0, so only X visibly needed correction at that time.
          // Migrate only the exact old default; artist-authored ranged X stays untouched.
          entry.rangedPrimaryGrip.position.x = DEFAULT_DATA.tools.fishingspear.rangedPrimaryGrip.position.x;
        }
      }
      if (resetLongHaftGrips && LONG_HAFT_GRIP_TOOLS.has(toolKey)) {
        entry.primaryGrip.position.z = numberOrZero(fallbackEntry.primaryGrip?.position?.z); // Applies the measured wood/tan midpoint without disturbing authored X/Y/rotation.
        entry.rangedPrimaryGrip.position.z = numberOrZero(fallbackEntry.rangedPrimaryGrip?.position?.z); // Spear ranged Z mirrors through Tool End Flip; the others keep the same center.
        entry.primaryGripSpan = clone(fallbackEntry.primaryGripSpan); // Keeps the 2H main-hand range translated around the new fixed 1H center.
        entry.secondaryGripSpan = clone(fallbackEntry.secondaryGripSpan); // Keeps the 2H offhand range on the opposite side of the new center.
        entry.rangedSecondaryGripSpan = clone(fallbackEntry.rangedSecondaryGripSpan); // Ranged remains explicitly one-handed.
      }
    }
    return next;
  }

  let data = normalizeData(DEFAULT_DATA);

  function cleanClone() {
    const output = clone(data);
    for (const entry of Object.values(output.tools || {})) delete entry.secondaryGrip;
    return output;
  }

  // Entries already normalized under the current `data`. Every edit path (mutate/replace/clearLocal) rebuilds
  // `data` through normalizeData's clone, so replaced entries are new objects and miss this set; re-normalizing an
  // unchanged entry on every per-frame grip lookup only allocated fresh transforms (≈1 ms/frame in a 30-fighter fight).
  const normalizedToolEntries = new WeakSet();
  function ensureTool(value) {
    const key = toolKeyFor(value);
    if (!key) return null;
    if (!data.tools[key]) data.tools[key] = {};
    const entry = data.tools[key];
    if (normalizedToolEntries.has(entry)) return entry;
    const fallbackEntry = DEFAULT_DATA.tools[key] || {}; // Used when older data does not yet carry the shape's base scale.
    entry.toolScale = normalizeToolScale(entry.toolScale, fallbackEntry.toolScale ?? 1);
    entry.aperture = normalizeAperture(entry.aperture ?? fallbackEntry.aperture);
    if (!entry.aperture) delete entry.aperture;
    entry.heightMultiplier = normalizeHeightMultiplier(entry.heightMultiplier,defaultHeightMultiplier(key));
    entry.primaryGrip = normalizeTransform(entry.primaryGrip);
    entry.customGripAxis = normalizeCustomGripAxis(entry.customGripAxis ?? fallbackEntry.customGripAxis); // Materialize defaults for legacy entries and keep invalid endpoints safe.
    entry.secondaryGripSpan = inferredSpan(entry);
    entry.primaryGripSpan = inferredSpan({ secondaryGripSpan: entry.primaryGripSpan });
    entry.secondaryGrip = disabledLegacySecondary();
    entry.gripMode = normalizeGripMode(entry.gripMode);
    entry.rangedPrimaryGrip = normalizeTransform(entry.rangedPrimaryGrip ?? entry.primaryGrip);
    entry.rangedSecondaryGripSpan = inferredSpan({
      secondaryGripSpan: entry.rangedSecondaryGripSpan ?? entry.secondaryGripSpan,
      primaryGrip: entry.rangedPrimaryGrip,
    });
    entry.rangedGripMode = normalizeGripMode(entry.rangedGripMode ?? entry.gripMode);
    normalizedToolEntries.add(entry);
    return entry;
  }

  function toolScaleForTool(value) {
    const key = toolKeyFor(value);
    const entry = key ? ensureTool(key) : null;
    return normalizeToolScale(entry?.toolScale, DEFAULT_DATA.tools[key]?.toolScale ?? 1);
  }

  function apertureForTool(value) {
    const key = toolKeyFor(value);
    const entry = key ? ensureTool(key) : null;
    return entry?.aperture ? { ...entry.aperture } : null;
  }

  // The aperture in tool-holder space (toolScale, calculated-height placement and all), or null when the tool defines none.
  function apertureHolderPointForTool(value, context = currentGripContext(), identity = null) {
    const aperture = apertureForTool(value);
    return aperture ? itemPointToHolder(value, aperture, context, identity) : null;
  }

  // The main-hand (primary) grip in tool-holder space: the point a hand-aligned pose scales around so the hand never slides.
  function primaryGripHolderPointForTool(value, context = currentGripContext(), identity = null) {
    return itemPointToHolder(value, authoredPrimaryGripForTool(value, context).position, context, identity);
  }

  function heightMultiplierForTool(value) {
    const key = toolKeyFor(value);
    const entry = key ? ensureTool(key) : null;
    return normalizeHeightMultiplier(entry?.heightMultiplier,defaultHeightMultiplier(key));
  }

  // rigScaleY is optional: a character whose body height is NOT the species/gender default (an authored per-enemy proportion such as a
  // Maskbound troop) passes the rig Y scale it actually renders with. Dimensions are measured for the species default, so the measured
  // height is rescaled by actualRigY / defaultRigY; without this every troop of a species got the same weapon size.
  function characterHeightRatio(speciesId, gender, rigScaleY = null) {
    const dimensions = global.HobunjiCharacterDimensions;
    if (!dimensions?.dimensionsFor || !speciesId) return 1;
    const current = dimensions.dimensionsFor(speciesId, gender || 'male');
    const reference = dimensions.dimensionsFor(HEIGHT_REFERENCE_SPECIES, HEIGHT_REFERENCE_GENDER);
    let currentHeight = Number(current?.height);
    const actualRigY = Number(rigScaleY);
    if (actualRigY > 0) {
      const defaultRigY = Number(global.HobunjiCharacterRigScale?.scaleFor?.(speciesId, gender || 'male')?.y);
      if (defaultRigY > 0) currentHeight *= actualRigY / defaultRigY;
    }
    const referenceHeight = Number(reference?.height);
    if (!(currentHeight > 0) || !(referenceHeight > 0)) return 1;
    return currentHeight / referenceHeight;
  }

  // False until HobunjiCharacterDimensions has measured this species and the
  // height reference: characterHeightRatio then silently returns 1, so a
  // placement computed now is a fallback and must not be cached by callers.
  function characterHeightReady(speciesId, gender) {
    const dimensions = global.HobunjiCharacterDimensions;
    if (!dimensions?.isMeasured || !speciesId) return true; // No module / no identity: nothing to wait for.
    return dimensions.isMeasured(speciesId, gender || 'male') && dimensions.isMeasured(HEIGHT_REFERENCE_SPECIES, HEIGHT_REFERENCE_GENDER);
  }

  // Authoring coordinates are actual item-space world units along the weapon's
  // longitudinal Z axis, not pixel/image scale. Intervals may not overlap.
  function normalizeLengthProfile(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const a = Number(raw.a), b = Number(raw.b), fraction = Number(raw.heightFraction);
    if (raw.a == null || raw.b == null || !Number.isFinite(a) || !Number.isFinite(b) || !(b-a > 1e-5)) return null;
    const heightFraction = Number.isFinite(fraction) && fraction > 0 ? Math.min(4, fraction) : 0;
    const segments = []; // Sorted disjoint shortening intervals in item units.
    const candidates = (Array.isArray(raw.segments) ? raw.segments : []).slice(0, 16)
      .filter(v => v && v.a != null && v.b != null && Number.isFinite(Number(v.a)) && Number.isFinite(Number(v.b)))
      .map(v => {
        const band={a:Math.max(a,Number(v.a)),b:Math.min(b,Number(v.b))};
        if(v.x0!=null&&v.x1!=null&&Number.isFinite(Number(v.x0))&&Number.isFinite(Number(v.x1))&&Number(v.x1)-Number(v.x0)>1e-5){
          band.x0=Number(v.x0);band.x1=Number(v.x1);
        }
        return band;
      }).sort((x,y) => x.a-y.a);
    for (const v of candidates) if (v.b-v.a > 1e-5 && (!segments.length || v.a >= segments[segments.length-1].b)) segments.push(v);
    const min = Number(raw.minSegmentScale);
    const contactOutline = []; // Closed contact perimeter in canonical item X/Z, independent of the length endpoints.
    if (Array.isArray(raw.contactOutline) && raw.contactOutline.length <= 128) {
      for (const point of raw.contactOutline) {
        if (point?.x == null || point?.z == null || !Number.isFinite(Number(point.x)) || !Number.isFinite(Number(point.z))) { contactOutline.length=0; break; }
        const p={x:Number(point.x),z:Number(point.z)};
        const prev=contactOutline[contactOutline.length-1];
        if (!prev || Math.hypot(p.x-prev.x,p.z-prev.z)>1e-6) contactOutline.push(p);
      }
      const first=contactOutline[0],last=contactOutline[contactOutline.length-1];
      if(first&&last&&Math.hypot(first.x-last.x,first.z-last.z)<1e-6)contactOutline.pop();
      let area=0; // Reject empty, collinear or degenerate outlines.
      for(let i=0;i<contactOutline.length;i++){const p=contactOutline[i],q=contactOutline[(i+1)%contactOutline.length];area+=p.x*q.z-q.x*p.z;}
      if(contactOutline.length<3||Math.abs(area)<1e-8)contactOutline.length=0;
    }
    return { a, b, heightFraction, minSegmentScale: raw.minSegmentScale != null && Number.isFinite(min) ? Math.max(0.1,Math.min(1,min)) : 0.65, segments, contactOutline,
      ropeMinScale: raw.ropeMinScale != null && Number.isFinite(Number(raw.ropeMinScale)) ? Math.max(.1,Math.min(1,Number(raw.ropeMinScale))) : null,
      headContact: Array.isArray(raw.headContact)&&raw.headContact.length===2&&raw.headContact.every(p=>p&&Number.isFinite(p.u)&&Number.isFinite(p.v)&&p.u>=0&&p.u<=1&&p.v>=0&&p.v<=1)
        ? raw.headContact.map(p=>({u:p.u,v:p.v})) : null };
  }

  const lengthProfiles = new WeakMap(); // Entries are immutable until mutate()/replace() re-normalize grip data.
  function lengthProfileForTool(value) {
    const raw = data.tools[toolKeyFor(value)]?.lengthProfile;
    if (!raw || typeof raw !== 'object') return null;
    if (!lengthProfiles.has(raw)) lengthProfiles.set(raw,normalizeLengthProfile(raw));
    return lengthProfiles.get(raw);
  }

  const shaftGroundProfiles=new WeakMap(); // Shaft config identity and donor metadata own one stable fit profile across all head/metal variants.
  function groundProfileForTool(value) {
    const donor=lengthProfileForTool(value),api=global.ModularWeapons,parts=api?.decode?.(value);
    if(!parts)return donor;
    const shaft=api.getConfig().shafts[parts.shaft];
    const previous=shaftGroundProfiles.get(shaft);
    if(previous&&previous.donor===donor)return previous.profile;
    const art=api.shaftArtTransform(shaft),unit=.5/450; // Same canonical origin and units as ModularWeapons.planeLayout.
    const x=p=>((p-225)*(art.enabled?art.scaleX:1)+(art.enabled?art.x:0))*unit;
    const z=p=>((p-602)*(art.enabled?art.scaleY:1)+(art.enabled?art.y:0))*unit;
    const segments=(shaft.shorteningBands||[]).map(v=>({a:z(v.y0),b:z(v.y1),x0:x(v.x0),x1:x(v.x1)}));
    const profile={...donor,modular:true,a:segments.length?segments[0].a:0,b:segments.length?segments[segments.length-1].b:1,
      segments,contactOutline:[],minSegmentScale:shaft.minShorteningScale??.65};
    shaftGroundProfiles.set(shaft,{donor,profile});
    return profile;
  }

  function actualCharacterHeight(speciesId, gender, rigScaleY = null) {
    const dimensions = global.HobunjiCharacterDimensions;
    if (!speciesId || !dimensions?.dimensionsFor || (dimensions.isMeasured && !dimensions.isMeasured(speciesId, gender || 'male'))) return null;
    let height = Number(dimensions.dimensionsFor(speciesId, gender || 'male')?.height);
    const authoredY = Number(rigScaleY); // Respect a differently sized instance, not just its species default.
    const defaultY = authoredY > 0 ? Number(global.HobunjiCharacterRigScale?.scaleFor?.(speciesId, gender || 'male')?.y) : 0;
    if (defaultY > 0) height *= authoredY/defaultY;
    return height > 0 && Number.isFinite(height) ? height : null;
  }

  function maoaoBaseScaleForTool(value) { return toolScaleForTool(value); }

  // Reference measurement only; never used to determine rendered size.
  function measuredScaleForTool(value, speciesId, gender, rigScaleY = null) {
    const profile=lengthProfileForTool(value);
    if(!(profile?.heightFraction>0))return null;
    const height=actualCharacterHeight(speciesId,gender,rigScaleY);
    return height==null?null:height*profile.heightFraction/(profile.b-profile.a);
  }

  function heightFactorForTool(value, speciesId, gender, rigScaleY = null) {
    const multiplier=heightMultiplierForTool(value); // Zero is an exact early out; no character dimension lookup in the normal weapon path.
    if(multiplier===0)return 1;
    return Math.max(.05,1+(characterHeightRatio(speciesId,gender,rigScaleY)-1)*multiplier);
  }

  function effectiveToolScaleForTool(value, speciesId, gender, rigScaleY = null) {
    return toolScaleForTool(value)*heightFactorForTool(value,speciesId,gender,rigScaleY);
  }

  // The base toolScale scales the item about its own origin (unchanged legacy
  // behaviour). The calculated-height factor then scales it about the PRIMARY
  // GRIP, so the hand never moves when a character is taller or shorter --
  // only the weapon grows/shrinks around the hand. An item-local point p lands
  // in the visual's parent (tool-holder) space at base * ((1 - hf) * g + hf * p).
  function heldItemPlacementForTool(value, context = currentGripContext(), identity = null) {
    const baseScale = toolScaleForTool(value);
    const heightFactor = heightFactorForTool(value, identity?.speciesId, identity?.gender, identity?.rigScaleY);
    const grip = authoredPrimaryGripForTool(value, context).position;
    const k = baseScale * (1 - heightFactor);
    return {
      baseScale,
      heightFactor,
      scale: baseScale * heightFactor,
      offset: { x: numberOrZero(grip.x) * k, y: numberOrZero(grip.y) * k, z: numberOrZero(grip.z) * k },
    };
  }

  function itemPointToHolder(value, point, context = currentGripContext(), identity = null) {
    const placement = heldItemPlacementForTool(value, context, identity);
    return {
      x: placement.offset.x + numberOrZero(point?.x) * placement.scale,
      y: placement.offset.y + numberOrZero(point?.y) * placement.scale,
      z: placement.offset.z + numberOrZero(point?.z) * placement.scale,
    };
  }

  function holderPointToItem(value, point, context = currentGripContext(), identity = null) {
    const placement = heldItemPlacementForTool(value, context, identity);
    const inv = 1 / Math.max(0.0001, placement.scale);
    return {
      x: (numberOrZero(point?.x) - placement.offset.x) * inv,
      y: (numberOrZero(point?.y) - placement.offset.y) * inv,
      z: (numberOrZero(point?.z) - placement.offset.z) * inv,
    };
  }

  function authoredPrimaryGripForTool(value, context = currentGripContext()) {
    const entry = ensureTool(value);
    return normalizeTransform(entry?.[primaryGripFieldForContext(context)]);
  }

  function primaryGripForTool(value, context = currentGripContext(), identity = null) {
    const authored = authoredPrimaryGripForTool(value, context); // Selected melee/ranged item-local frame the right hand must reach.
    const state = twoHandGripStateForTool(value, context, identity); // Both hand ranges share the pose's 2H blend.
    const span = primaryGripSpanForTool(value, context); // Authored main-hand travel, independent from the offhand range.
    if (state && span) {
      const sampledZ = span.startZ + (span.endZ - span.startZ) * clamp01(state.primaryPercent / 100); // Main-hand position within its own range.
      const point = gripPointOnAxis(ensureTool(value)?.customGripAxis, sampledZ); // Custom 3D haft guides X/Y/Z together; legacy still travels Z only.
      const blend = clamp01(state.influence);
      for (const axis of ['x', 'y', 'z']) authored.position[axis] += (point[axis] - authored.position[axis]) * blend;
    }
    const target = itemPointToHolder(value, authored.position, context, identity); // Height scaling pivots on this grip, so this equals base * grip for every body.
    return {
      position: target,
      rotationDeg: { ...authored.rotationDeg },
    };
  }

  // Dual Wield's offhand holds its own copy of the weapon from the opposite side, so it must not inherit the main
  // hand's palm-side offset along the item's normal (item Y). The default removes exactly the shared hand-on-item
  // frame's Y, which every tool carries, so the offhand lands centered on the handle for whatever grip a weapon has.
  // A tool may override it with `dualWieldOffhandGripOffset: { x, y, z }` in its grip data.
  const DUAL_WIELD_OFFHAND_GRIP_OFFSET = Object.freeze({ x: 0, y: -HATCHET_PRIMARY_GRIP_EXAMPLE.y, z: 0 });

  function dualWieldOffhandGripOffsetForTool(value) {
    const raw = ensureTool(value)?.dualWieldOffhandGripOffset;
    return {
      x: numberOrZero(raw?.x ?? DUAL_WIELD_OFFHAND_GRIP_OFFSET.x),
      y: numberOrZero(raw?.y ?? DUAL_WIELD_OFFHAND_GRIP_OFFSET.y),
      z: numberOrZero(raw?.z ?? DUAL_WIELD_OFFHAND_GRIP_OFFSET.z),
    };
  }

  // Same holder-space frame primaryGripForTool returns, for the OFFHAND weapon copy: the authored grip shifted by
  // the offhand offset in item space, so the main hand keeps the authored grip untouched.
  function offhandPrimaryGripForTool(value, context = currentGripContext(), identity = null) {
    const authored = authoredPrimaryGripForTool(value, context);
    const offset = dualWieldOffhandGripOffsetForTool(value);
    authored.position.x += offset.x;
    authored.position.y += offset.y;
    authored.position.z += offset.z;
    return {
      position: itemPointToHolder(value, authored.position, context, identity),
      rotationDeg: { ...authored.rotationDeg },
    };
  }

  // Held throw spin is a child-plane visual rotation, while the hand remains on
  // the authored grip frame. Translate the spinning PNG by P - R(P) so the
  // authored grip point P stays fixed in tool-holder space as the sprite rotates
  // around local +Y (the plane's local Z after its fixed -90° X basis).
  // Use the unscaled authored grip here: the visual parent applies toolScale to
  // both the sprite and this offset, keeping the pivot correct at every size.
  function spinPivotOffsetForTool(value, angleRad, context = 'ranged') {
    const grip = authoredPrimaryGripForTool(value, context);
    const x = numberOrZero(grip?.position?.x);
    const z = numberOrZero(grip?.position?.z);
    const angle = Number(angleRad) || 0;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const rotatedX = x * cos + z * sin;
    const rotatedZ = -x * sin + z * cos;
    return { x: x - rotatedX, y: 0, z: z - rotatedZ };
  }

  function secondaryGripSpanForTool(value, context = currentGripContext()) {
    const entry = ensureTool(value);
    const span = entry?.[secondaryGripSpanFieldForContext(context)];
    return span?.enabled ? { enabled: true, startZ: numberOrZero(span.startZ), endZ: numberOrZero(span.endZ) } : null;
  }

  function primaryGripSpanForTool(value, context = currentGripContext()) {
    if (normalizeGripContext(context) === 'ranged') return null;
    const span = ensureTool(value)?.primaryGripSpan; // Only melee 2H poses may sample this range.
    return span?.enabled ? { enabled: true, startZ: numberOrZero(span.startZ), endZ: numberOrZero(span.endZ) } : null;
  }

  function twoHandGripStateForTool(value, context = currentGripContext(), identity = null) {
    if (normalizeGripContext(context) === 'ranged' || weaponHandModeForTool(value) !== 'two-hand' || !primaryGripSpanForTool(value, context) || !secondaryGripSpanForTool(value, context)) return null;
    const state = identity?.animationGripState !== undefined ? identity.animationGripState : currentSecondaryGripAnimationState(); // Actor-owned poses never inherit the player’s current attack.
    if (!state) return null;
    return state.influence > 0.0001 ? state : null;
  }

  function dualWieldStateForTool(value, context = currentGripContext(), identity = null) {
    if (normalizeGripContext(context) === 'ranged' || weaponHandModeForTool(value) !== 'dual') return null; // Dual wield is a melee attack hand mode, never a ranged/load/fire pose.
    const state = identity?.animationGripState !== undefined ? identity.animationGripState : currentSecondaryGripAnimationState();
    const influence = clamp01(state?.dualWieldInfluence);
    return influence > 0.0001 ? { ...state, influence } : null;
  }

  const editorSecondaryPoses = {
    neutral: { enabled: false, dualWield: true, percent: 50, primaryPercent: 50, offhandIdle: { enabled: true, pose: null } },
    windup: { enabled: true, dualWield: true, percent: 50, primaryPercent: 50, offhandIdle: { enabled: true, pose: null } },
    strike: { enabled: true, dualWield: true, percent: 50, primaryPercent: 50, offhandIdle: { enabled: true, pose: null } },
  };
  let editorHandPreview = null; // Shared by hands and weapons: pair preview or isolated stance authoring, only at Neutral.
  let capturedMelee = null;
  let runtimeIdleDualWield = null; // Persists the most recently requested melee Neutral dual-wield stance after the attack visual ends.
  let runtimeIdleDualToolKey = null; // Prevents that idle stance from leaking across weapon swaps or dequip/re-equip.

  function dualWieldEnabled(raw, fallback = false) {
    return raw == null ? fallback : (raw === true || raw?.enabled === true);
  }

  // Invisible offhand tool: a pose that is neither 2H nor Dual Wield may hold an invisible copy of the weapon in the free hand, so the idle offhand
  // keeps a deliberate pose instead of the locomotion fallback. `offhandIdle` is the pose's optional authored data: { enabled, pose? } (absent = on,
  // using the dual-wield offhand stance). Returns the weight (0 when the pose uses a 2H grip or Dual Wield) and the pose it asks for (null = stance).
  function offhandIdleFor(offhandIdle, influence, dualWieldInfluence) {
    const enabled = offhandIdle?.enabled !== false;
    const custom = enabled && offhandIdle?.pose && typeof offhandIdle.pose === 'object' ? offhandIdle.pose : null;
    return { weight: enabled ? (1 - influence) * (1 - dualWieldInfluence) : 0, pose: custom };
  }
  const OFFHAND_POSE_CHANNELS = ['x', 'y', 'z', 'pitch', 'yaw', 'roll'];
  function resolvedOffhandPose(pose) {
    const base = pose || global.HobunjiDualWieldWeaponVisuals?.defaultOffhandPose?.() || null;
    if (!base) return null;
    const out = {};
    for (const channel of OFFHAND_POSE_CHANNELS) out[channel] = Number(base[channel]) || 0;
    return out;
  }

  function normalizeAnimationGrip(raw, { defaultEnabled = false, dualWield = false, dualWieldIdle = false, handMode = 'two-hand', offhandIdle = null } = {}) {
    const explicit = raw && typeof raw === 'object';
    const twoHandEnabled = handMode === 'two-hand' && (explicit ? raw.enabled === true : defaultEnabled);
    const dualWieldInfluence = handMode === 'dual' && dualWield ? 1 : 0;
    const offhand = offhandIdleFor(offhandIdle, twoHandEnabled ? 1 : 0, dualWieldInfluence);
    return {
      influence: twoHandEnabled ? 1 : 0,
      dualWieldInfluence,
      offhandIdle: offhand.weight,
      offhandPose: offhand.pose,
      dualWieldIdleBlend: handMode === 'dual' && dualWield && dualWieldIdle ? 1 : 0,
      percent: clamp(raw?.percent ?? 50, 0, 100),
      primaryPercent: clamp(raw?.primaryPercent ?? 50, 0, 100),
    };
  }

  // Both ends default to the stance pose, so the common case (nothing authored) stays null and follows live stance edits.
  function lerpOffhandPose(a, b, k) {
    if (!a.offhandPose && !b.offhandPose) return null;
    const from = resolvedOffhandPose(a.offhandPose), to = resolvedOffhandPose(b.offhandPose);
    if (!from || !to) return from || to;
    const out = {};
    for (const channel of OFFHAND_POSE_CHANNELS) out[channel] = from[channel] + (to[channel] - from[channel]) * k;
    return out;
  }

  function lerpAnimationGrip(a, b, t) {
    const k = clamp01(t);
    return {
      influence: a.influence + (b.influence - a.influence) * k,
      dualWieldInfluence: a.dualWieldInfluence + (b.dualWieldInfluence - a.dualWieldInfluence) * k,
      dualWieldIdleBlend: (a.dualWieldIdleBlend || 0) + ((b.dualWieldIdleBlend || 0) - (a.dualWieldIdleBlend || 0)) * k,
      offhandIdle: (a.offhandIdle || 0) + ((b.offhandIdle || 0) - (a.offhandIdle || 0)) * k,
      offhandPose: lerpOffhandPose(a, b, k),
      percent: a.percent + (b.percent - a.percent) * k,
      primaryPercent: a.primaryPercent + (b.primaryPercent - a.primaryPercent) * k,
    };
  }

  function hasAnimationGripMetadata(poseSet) {
    return ['neutral', 'windup', 'strike'].some(phase => {
      const pose = poseSet?.[phase];
      return (pose?.secondaryGrip && typeof pose.secondaryGrip === 'object') || pose?.dualWield != null;
    });
  }

  function animationGripAt(progress, timing = {}, poseSet = {}, sequence = 'attack', toolKey = '') {
    if (sequence === 'load' || sequence === 'fire') {
      return { influence: 0, dualWieldInfluence: 0, offhandIdleBlend: 0, percent: 50, primaryPercent: 50, source: 'ranged' };
    }
    const defaultTwoHand = sequence === 'attack'; // Ordinary melee attacks use 2H automatically when the equipped weapon exposes both grip ranges.
    const t = clamp01(progress);
    const wf = clamp01(timing.windupFrac ?? timing.wf ?? 0.16);
    const sf = Math.max(wf, clamp01(timing.strikeFrac ?? timing.sf ?? 0.55));
    const hf = Math.max(sf, clamp01(timing.holdFrac ?? timing.hf ?? 0.68));
    const handMode = weaponHandModeForTool(toolKey); // The weapon chooses one of the independently authored flags.
    const neutralDualWield = dualWieldEnabled(poseSet.neutral?.dualWield, defaultTwoHand);
    const kurrayaNeutralTwoHand = toolKeyFor(toolKey) === 'kurraya'; // A stationary lute may explicitly grip both sides before a note begins; ordinary weapon neutral rules are unchanged.
    const neutral = normalizeAnimationGrip(
      { ...poseSet.neutral?.secondaryGrip, enabled: kurrayaNeutralTwoHand && poseSet.neutral?.secondaryGrip?.enabled === true },
      { defaultEnabled: false, dualWield: neutralDualWield, dualWieldIdle: neutralDualWield, handMode, offhandIdle: poseSet.neutral?.offhandIdle },
    ); // Kurraya honors the authored Neutral 2H flag; all combat weapons still start 1H.
    const windup = normalizeAnimationGrip(poseSet.windup?.secondaryGrip, {
      defaultEnabled: defaultTwoHand,
      dualWield: dualWieldEnabled(poseSet.windup?.dualWield, defaultTwoHand), handMode, offhandIdle: poseSet.windup?.offhandIdle,
    });
    const strike = normalizeAnimationGrip(poseSet.strike?.secondaryGrip, {
      defaultEnabled: defaultTwoHand,
      dualWield: dualWieldEnabled(poseSet.strike?.dualWield, defaultTwoHand), handMode, offhandIdle: poseSet.strike?.offhandIdle,
    });
    const poseScale = clamp01(timing.poseScale ?? 1);
    const scaledWindup = lerpAnimationGrip(neutral, windup, poseScale);
    const scaledStrike = lerpAnimationGrip(neutral, strike, poseScale);
    let result;
    if (t <= wf) {
      const rawWindupT = t / Math.max(1e-6, wf);
      // heldTransforms:false (enemies) takes the bare curve: the player's own held-ability speed-up is player-only.
      const curve = timing.heldTransforms === false ? global.Combat?.windupCurve : global.Combat?.windupPoseProgress;
      const poseT = curve?.(rawWindupT, timing.windupSlowdown) ?? rawWindupT;
      result = lerpAnimationGrip(neutral, scaledWindup, poseT);
    } else if (t <= sf) {
      result = lerpAnimationGrip(scaledWindup, scaledStrike, (t - wf) / Math.max(1e-6, sf - wf));
    } else if (t <= hf) {
      result = { ...scaledStrike };
    } else {
      result = lerpAnimationGrip(scaledStrike, neutral, (t - hf) / Math.max(1e-6, 1 - hf));
    }
    const dualWieldInfluence = clamp01(result.dualWieldInfluence);
    return {
      ...result,
      influence: clamp01(result.influence), // Authored flags stay independent; the weapon selects their effective influence.
      dualWieldInfluence,
      dualWieldIdleBlend: clamp01(result.dualWieldIdleBlend),
      offhandIdleBlend: clamp01(result.offhandIdle) * (1 - dualWieldInfluence), // Never alongside a Dual Wield offhand weapon.
      offhandIdlePose: result.offhandPose || null,
      source: hasAnimationGripMetadata(poseSet) ? 'animation-pose' : (handMode === 'dual' ? 'default-dual-wield' : handMode === 'single' ? 'default-single-hand' : 'default-two-hand'),
    };
  }

  function inAttackEditor() { return /\/tools\/attack-animation-editor\//.test(global.location?.pathname || (typeof location !== 'undefined' ? location.pathname : '')); }

  function editorAnimationGripState() {
    const progress = clamp01(document.getElementById('scrub')?.value ?? 0);
    const timing = {
      windupFrac: document.getElementById('windupFrac')?.value ?? 0.16,
      strikeFrac: document.getElementById('strikeFrac')?.value ?? 0.55,
      holdFrac: document.getElementById('holdFrac')?.value ?? 0.68,
    };
    const poseSet = {
      neutral: { secondaryGrip: editorSecondaryPoses.neutral, dualWield: { enabled: editorSecondaryPoses.neutral.dualWield === true }, offhandIdle: editorSecondaryPoses.neutral.offhandIdle },
      windup: { secondaryGrip: editorSecondaryPoses.windup, dualWield: { enabled: editorSecondaryPoses.windup.dualWield === true }, offhandIdle: editorSecondaryPoses.windup.offhandIdle },
      strike: { secondaryGrip: editorSecondaryPoses.strike, dualWield: { enabled: editorSecondaryPoses.strike.dualWield === true }, offhandIdle: editorSecondaryPoses.strike.offhandIdle },
    };
    const sequence = editorGripContext() === 'ranged' || document.getElementById('animStyle')?.value === 'ranged' ? 'fire' : (document.getElementById('playbackSequence')?.value || 'attack');
    if (editorHandPreview && progress === 0 && sequence === 'attack' && editorGripContext() === 'melee') {
      const dual = editorHandPreview === 'pair' && isDualWieldWeapon(editorCurrentToolKey()) ? 1 : 0;
      return { influence: 0, dualWieldInfluence: dual, dualWieldIdleBlend: dual, percent: 50, primaryPercent: 50, source: dual ? 'editor-dual-wield-idle' : 'editor-stance-authoring' };
    }
    return animationGripAt(progress, timing, poseSet, sequence, editorCurrentToolKey());
  }

  function runtimeAnimationGripState(snapshot = global.WeaponToolStances?.getRuntimeState?.() || global.WeaponToolStances?.debugSnapshot?.() || null) {
    const active = snapshot?.activeSlot !== 'ranged' && snapshot?.combatNeutralInjected === true && Number.isFinite(Number(snapshot?.combatProgress));
    if (!active) {
      const currentTool = toolKeyFor(snapshot?.itemKey || snapshot?.shape || '');
      if (snapshot?.activeSlot !== 'weapon' || (runtimeIdleDualToolKey && currentTool !== runtimeIdleDualToolKey)) {
        runtimeIdleDualWield = null;
        runtimeIdleDualToolKey = null;
      }
      capturedMelee = null;
      const dualIdle = snapshot?.activeSlot === 'weapon' && isDualWieldWeapon(currentTool) && runtimeIdleDualWield !== false;
      const offhandIdle = !dualIdle && snapshot?.activeSlot === 'weapon' && global.WeaponToolStances?.stanceEngaged?.() === true; // A stance weapon at rest holds an invisible tool in the free hand.
      return {
        influence: 0,
        dualWieldInfluence: dualIdle ? 1 : 0,
        dualWieldIdleBlend: dualIdle ? 1 : 0,
        offhandIdleBlend: offhandIdle ? 1 : 0,
        offhandIdlePose: null,
        percent: 50,
        primaryPercent: 50,
        source: dualIdle ? 'dual-wield-idle' : 'idle',
      };
    }
    const opts = capturedMelee?.opts || {};
    // combatProgress runs over the whole visual (windup + strike + hold + return tail), so the
    // phase boundaries must be WeaponToolStances' normalized ones, exactly as the editor's
    // sliders and hand-shoulder-pose-runtime use. The raw call options only describe
    // windup+strike and carry no hold, which stretched the grip blend over the wrong span.
    return animationGripAt(snapshot.combatProgress, {
      windupFrac: snapshot.combatWindupFrac ?? opts.windupFrac ?? 0.16,
      strikeFrac: snapshot.combatStrikeFrac ?? opts.strikeFrac ?? 0.55,
      holdFrac: snapshot.combatHoldFrac ?? opts.holdFrac ?? 0.68,
      windupSlowdown: opts.windupSlowdown ?? 0,
      poseScale: snapshot.combatPoseScale ?? 1,
    }, opts.pose || {}, opts.sequence || 'attack', snapshot?.itemKey || snapshot?.shape || '');
  }

  function currentSecondaryGripAnimationState() {
    const editor=inAttackEditor();
    const snapshot=editor?null:(global.WeaponToolStances?.getRuntimeState?.()||global.WeaponToolStances?.debugSnapshot?.()||null); // Reuse the existing runtime sample rather than query weapon state again for the offhand.
    const state=editor?editorAnimationGripState():runtimeAnimationGripState(snapshot);
    const shield = global.HobunjiShieldEquipment?.presentation?.(); // Shared preview/local-player role; NPCs retain actor-owned grip state.
    if (!shield) return state;
    const stance=currentOffhandStance(shield,snapshot);
    if(stance)return {...state,influence:0,dualWieldInfluence:0,dualWieldIdleBlend:0,offhandIdleBlend:1,offhandIdlePose:stance,source:shield.profile.animation==='hand'?'shield-hand-idle':'parrying-guard'};
    if (state.dualWieldInfluence <= 0.0001) return { ...state, offhandIdleBlend:1 };
    return state; // Preserve authored dual-wield motion for parrying weapons.
  }
  // The invisible offhand tool for the hand driver: weight + the pose the free hand should hold (null = the dual-wield offhand stance). Melee only.
  function offhandIdleStateForTool(value, context = currentGripContext(), identity = null) {
    if (normalizeGripContext(context) === 'ranged' || weaponHandModeForTool(value) === 'single') return null;
    const state = identity?.animationGripState !== undefined ? identity.animationGripState : currentSecondaryGripAnimationState();
    if (usesLegacyOffhandIdle(identity?.speciesId) && state?.source !== 'parrying-guard' && state?.source !== 'shield-hand-idle') return null; // Independent equipment still needs its own guard on legacy-offhand species.
    const blend = clamp01(state?.offhandIdleBlend);
    return blend > 0.0001 ? { blend, pose: state.offhandIdlePose || null } : null;
  }
  function currentDualWieldAnimationState() {
    const state = currentSecondaryGripAnimationState();
    return {
      influence: clamp01(state?.dualWieldInfluence),
      idleBlend: clamp01(state?.dualWieldIdleBlend),
      offhandIdle: clamp01(state?.offhandIdleBlend),
      offhandPose: state?.offhandIdlePose || null,
      source: state?.source || 'none',
    };
  }

  function secondaryGripForTool(value, context = currentGripContext(), identity = null) {
    const span = secondaryGripSpanForTool(value, context);
    if (!span) return null;
    const state = twoHandGripStateForTool(value, context, identity);
    if (!state) return null;
    const percent01 = clamp01(state.percent / 100);
    const itemZ = span.startZ + (span.endZ - span.startZ) * percent01;
    const point = gripPointOnAxis(ensureTool(value)?.customGripAxis, itemZ); // Use the same user-defined nut→bridge line for both hands.
    return {
      enabled: true,
      influence: clamp01(state.influence),
      percent: state.percent,
      itemZ,
      position: itemPointToHolder(value, point, context, identity), // The axis is item-local; the existing scale/height mapping moves both hands together.
      rotationDeg: { ...authoredPrimaryGripForTool(value, context).rotationDeg }, // Left-hand GLB geometry is already mirrored, so sharing the primary tool-space frame produces the natural mirrored grip direction.
    };
  }

  function installCombatCapture() {
    const deps = global.Combat?.deps;
    if (!deps?.__weaponToolStanceVisualHooks || deps.__hobunjiSecondarySpanCapture) return false;
    for (const name of ['triggerWeaponSwingVisual', 'triggerWeaponHoldVisual']) {
      const original = deps[name];
      if (typeof original !== 'function') continue;
      deps[name] = function secondarySpanAwareCombatStart(durationS, opts = {}) {
        // Start the visual first: this wrapper sits outside WeaponToolStances', and syncNow() reads
        // runtimeAnimationGripState(), which clears capturedMelee while no stance visual is active.
        // Capturing before the call lost the authored grip/dual-wield flags and fell back to defaults.
        const result = original.call(this, durationS, opts);
        const stanceSnapshot = global.WeaponToolStances?.getRuntimeState?.() || null;
        runtimeIdleDualWield = isDualWieldWeapon(stanceSnapshot?.itemKey || stanceSnapshot?.shape) && dualWieldEnabled(opts?.pose?.neutral?.dualWield, true);
        runtimeIdleDualToolKey = toolKeyFor(stanceSnapshot?.itemKey || stanceSnapshot?.shape || '') || null;
        capturedMelee = { durationS: Math.max(0.001, Number(durationS) || 0.5), opts: opts && typeof opts === 'object' ? opts : {}, kind: name === 'triggerWeaponHoldVisual' ? 'hold' : 'swing', startedAt: performance.now() };
        global.HobunjiDualWieldWeaponVisuals?.syncNow?.();
        return result;
      };
    }
    const cancel = deps.cancelWeaponSwingHold;
    if (typeof cancel === 'function') {
      deps.cancelWeaponSwingHold = function secondarySpanAwareCancel(...args) { capturedMelee = null; global.HobunjiDualWieldWeaponVisuals?.syncNow?.(); return cancel.apply(this, args); };
    }
    Object.defineProperty(deps, '__hobunjiSecondarySpanCapture', { value: true, configurable: true });
    return true;
  }

  function installRigBlendWrapper() {
    const hands = global.ProceduralHandAttachments;
    if (!hands?.attach || hands.attach.__hobunjiSecondarySpanBlend) return false;
    const originalAttach = hands.attach.bind(hands);
    const wrappedAttach = function secondarySpanBlendAttach(...args) {
      const rig = originalAttach(...args);
      if (!rig || rig.__hobunjiSecondarySpanBlend) return rig;
      const leftSocket = rig.group?.getObjectByName?.('left_hand_socket') || null;
      let idlePosition = leftSocket?.position?.clone?.() || null;
      let idleQuaternion = leftSocket?.quaternion?.clone?.() || null;
      const captureIdle = () => { if (leftSocket) { idlePosition = leftSocket.position.clone(); idleQuaternion = leftSocket.quaternion.clone(); } };
      const originalSetSideIdle = rig.setSideIdle?.bind(rig);
      if (originalSetSideIdle) rig.setSideIdle = function secondarySpanIdleCapture(side, pose) { const result = originalSetSideIdle(side, pose); if (side === 'left') captureIdle(); return result; };
      const originalUseIdlePose = rig.useIdlePose?.bind(rig);
      if (originalUseIdlePose) rig.useIdlePose = function secondarySpanUseIdleCapture(poses) { const result = originalUseIdlePose(poses); captureIdle(); return result; };
      const originalPlaceHandWorld = rig.placeHandWorld?.bind(rig);
      if (originalPlaceHandWorld) {
        rig.placeHandWorld = function secondarySpanBlendWorld(side, worldPosition, worldQuaternion, modelCalibration = null, gripInfluence = null) {
          if (rig.blendsGripBeforeShoulderAim) {
            // The shared shoulder solver owns the raw idle-to-grip blend and
            // constrains the resulting pose once, rather than being overwritten.
            const influence = side === 'left' ? clamp01(gripInfluence ?? 1) : 1;
            return originalPlaceHandWorld(side, worldPosition, worldQuaternion, modelCalibration, influence);
          }
          const result = originalPlaceHandWorld(side, worldPosition, worldQuaternion, modelCalibration); // Preserve per-GLB calibration through the off-hand span wrapper.
          if (side !== 'left' || !leftSocket || !idlePosition || !idleQuaternion) return result;
          const influence = clamp01(gripInfluence ?? currentSecondaryGripAnimationState().influence);
          if (influence >= 0.9999) return result;
          const targetPosition = leftSocket.position.clone();
          const targetQuaternion = leftSocket.quaternion.clone();
          leftSocket.position.copy(idlePosition).lerp(targetPosition, influence);
          leftSocket.quaternion.copy(idleQuaternion).slerp(targetQuaternion, influence);
          leftSocket.updateMatrix?.();
          leftSocket.updateMatrixWorld?.(true);
          return result;
        };
      }
      Object.defineProperty(rig, '__hobunjiSecondarySpanBlend', { value: true, configurable: true });
      return rig;
    };
    wrappedAttach.__hobunjiSecondarySpanBlend = true;
    // Preserve the forearm-wrapper marker when this wrapper encloses it; otherwise
    // the forearm maintenance retry sees a foreign outer wrapper and wraps again.
    if (hands.attach.__hobunjiForearmAlignmentWrapped) {
      wrappedAttach.__hobunjiForearmAlignmentWrapped = true;
      wrappedAttach.__hobunjiForearmAlignmentOriginal = hands.attach.__hobunjiForearmAlignmentOriginal || originalAttach;
    }
    hands.attach = wrappedAttach;
    return true;
  }

  function visualBaseFor(node) {
    if (!node?.position || !node?.quaternion || !node?.scale) return null;
    let base = visualBases.get(node);
    if (!base) {
      base = { position: node.position.clone(), quaternion: node.quaternion.clone(), scale: node.scale.clone() };
      visualBases.set(node, base);
    }
    return base;
  }

  function applyScaleFromBase(node, base, toolScale) {
    if (!node?.scale || !base?.scale) return;
    const factor = Number.isFinite(toolScale)&&toolScale>0?toolScale:1; // Effective scale is not constrained by the authored slider's range.
    const sign = (current, fallback) => current < 0 ? -1 : (current > 0 ? 1 : (fallback < 0 ? -1 : 1)); // Preserves editor midline mirroring while resetting scale magnitude each frame.
    node.scale.set(
      Math.abs(base.scale.x) * factor * sign(node.scale.x, base.scale.x),
      Math.abs(base.scale.y) * factor * sign(node.scale.y, base.scale.y),
      Math.abs(base.scale.z) * factor * sign(node.scale.z, base.scale.z),
    );
  }

  function restoreVisualBase(node, toolScale = 1) {
    const base = visualBaseFor(node);
    if (!base) return;
    node.position.copy(base.position);
    node.quaternion.copy(base.quaternion);
    applyScaleFromBase(node, base, toolScale);
    node.updateMatrix?.();
  }

  function applyHeldItemScale(node, toolScale = 1, offset = null) {
    const base = visualBaseFor(node); // Captures only the visual's authored base scale; position/orientation remain animation-owned.
    if (!base) return;
    applyScaleFromBase(node, base, toolScale);
    node.position.set( // Grip-anchored height scaling shifts the item so the grip stays fixed in holder space.
      base.position.x + numberOrZero(offset?.x),
      base.position.y + numberOrZero(offset?.y),
      base.position.z + numberOrZero(offset?.z),
    );
    node.updateMatrix?.();
  }

  function applyHeldItemPlacement(node, value, context = currentGripContext(), identity = null) {
    const placement = heldItemPlacementForTool(value, context, identity);
    applyHeldItemScale(node, placement.scale, placement.offset);
    return placement;
  }

  function visibleToolVisualUnder(holder) {
    let fallback = null, visible = null;
    holder?.traverse?.(node => {
      if (!node?.userData?.toolPlane?.isObject3D) return;
      fallback ||= node;
      if (!visible && node.visible !== false && node.userData.toolPlane.visible !== false) visible = node;
    });
    return visible || fallback;
  }

  function editorScaleIdentity() {
    return {
      speciesId: String(document.getElementById('avatarSpecies')?.value || '').trim(),
      gender: String(document.getElementById('avatarGender')?.value || 'male').trim() || 'male',
    };
  }

  const NO_SCALE_IDENTITY = Object.freeze({ speciesId: '', gender: 'male' });
  let runtimeIdentityCache = { playerMesh: null, node: null, rig: null }; // Avoids a per-frame playerMesh traverse while the same hand rig stays attached.

  function nodeIsUnder(node, root) {
    for (let current = node; current; current = current.parent) if (current === root) return true;
    return false;
  }

  function runtimePlayerScaleIdentity() {
    const playerMesh = global.ProceduralHandAttachments?.gameDeps?.playerMesh || null;
    if (!playerMesh) return NO_SCALE_IDENTITY;
    const cached = runtimeIdentityCache;
    const cacheValid = cached.playerMesh === playerMesh && cached.rig
      && cached.node?.userData?.proceduralHandRig === cached.rig && nodeIsUnder(cached.node, playerMesh);
    if (!cacheValid) {
      let found = null; // Filled from the live player's portrait hand rig; avoids guessing from global save/profile names.
      playerMesh.traverse?.(node => {
        if (found) return;
        const rig = node?.userData?.proceduralHandRig;
        if (rig?.speciesId) found = { node, rig };
      });
      runtimeIdentityCache = { playerMesh, node: found?.node || null, rig: found?.rig || null };
    }
    const rig = runtimeIdentityCache.rig;
    return rig?.speciesId ? { speciesId: rig.speciesId, gender: rig.gender || 'male', rigScaleY: Number(runtimeIdentityCache.node?.userData?.proceduralHandRigScaleY)||null } : NO_SCALE_IDENTITY;
  }

  function applyEditorGripPresentation() {
    const context = global.HobunjiAttackEditorToolContext;
    const visual = context?.toolPlaneMesh || null;
    if (!visual) return;
    const key = toolKeyFor(context.toolKey || document.getElementById('toolSpriteSelect')?.value || '');
    applyHeldItemPlacement(visual, key, currentGripContext(), editorScaleIdentity());
  }

  function applyRuntimeGripPresentation() {
    const deps = global.ProceduralHandAttachments?.gameDeps || null;
    const holder = deps?.toolHolder || null;
    if (!holder) return;
    const snapshot = global.WeaponToolStances?.getRuntimeState?.() || global.WeaponToolStances?.debugSnapshot?.() || null;
    const activeSlot = snapshot?.activeSlot || deps?.getActiveTool?.() || null;
    const visual = (activeSlot && (deps?.toolMeshMap?.get?.(activeSlot) || deps?.toolMeshMap?.[activeSlot])) || visibleToolVisualUnder(holder);
    const itemKey = snapshot?.itemKey || snapshot?.shape || deps?.equipmentSlots?.[activeSlot] || '';
    if (!visual || !itemKey) return;
    applyHeldItemPlacement(visual, itemKey, currentGripContext(), runtimePlayerScaleIdentity());
  }

  function applyPrimaryGripVisuals() {
    // Historical name retained for callers. Primary grip no longer transforms the
    // item visual; it is consumed by ProceduralHandFrameDriver as a HAND target.
    if (inAttackEditor()) applyEditorGripPresentation();
    else applyRuntimeGripPresentation();
  }

  function notify() {
    applyPrimaryGripVisuals();
    if (inAttackEditor()) global.HobunjiAttackEditorGripAxis?.refresh?.(); // Live grip edits must update markers immediately, without waiting for the next animation playback tick.
    for (const listener of listeners) { try { listener(data); } catch (_) {} }
    global.HobunjiDualWieldWeaponVisuals?.syncNow?.();
    global.ProceduralHandFrameDriver?.syncNow?.();
  }

  function replace(next) {
    if (!next || next.schema !== SCHEMA) throw new Error(`Expected ${SCHEMA}`);
    data = normalizeData(next); notify(); return data;
  }

  function mutate(mutator) { mutator(data); data = normalizeData(data); notify(); return data; }

  function gripModeForTool(value, context = currentGripContext()) {
    const entry = ensureTool(value);
    return entry?.[gripModeFieldForContext(context)] || null;
  }
  function setGripMode(value, modeKey, context = currentGripContext()) {
    const entry = ensureTool(value);
    if (!entry) return null;
    const field = gripModeFieldForContext(context);
    entry[field] = normalizeGripMode(modeKey);
    notify();
    return entry[field];
  }
  function saveLocal() { localStorage.setItem(LOCAL_KEY, JSON.stringify(cleanClone())); }
  function loadLocal() { const raw = localStorage.getItem(LOCAL_KEY); if (!raw) return false; replace(JSON.parse(raw)); return true; }
  function clearLocal() { localStorage.removeItem(LOCAL_KEY); data = normalizeData(DEFAULT_DATA); notify(); }
  function editorCurrentToolKey() { return toolKeyFor(global.HobunjiAttackEditorToolContext?.toolKey || document.getElementById('toolSpriteSelect')?.value || ''); }
  function editorKurrayaNeutralAllowed(dataObj = null) {
    const actionId = dataObj?.actionId || document.getElementById('actionSelect')?.value; // Action identity takes precedence during asynchronous sprite changes.
    if (actionId) return actionId === 'kurraya_play_note';
    const toolKey = dataObj?.toolKey || editorCurrentToolKey(); // Older standalone tools can still supply an explicit held-item key.
    return toolKeyFor(toolKey) === 'kurraya';
  }
  function setEditorIdlePreview(active) {
    editorHandPreview = active ? 'pair' : null;
    global.HobunjiDualWieldWeaponVisuals?.resetPoseHistory?.();
    return editorHandPreview === 'pair';
  }
  function setEditorSingleHandPreview(active) {
    editorHandPreview = active ? 'single' : null;
    global.HobunjiDualWieldWeaponVisuals?.resetPoseHistory?.();
  }
  function editorToolChanged() {
    editorHandPreview = null;
    syncEditorSpanUi();
    refreshOffhandEditor?.();
    patchEditorJsonView();
    // Counter Shield owns the Action timeline even after its asynchronous sprite load.
    // The ordinary idle-pair preview writes Neutral and seeks t=0; never run it here.
    if (!counterOffhandKindForAction(document.getElementById('actionSelect')?.value)
      && !global.HobunjiShieldEquipment?.getPreview?.()
      && isDualWieldWeapon(editorCurrentToolKey()) && editorSecondaryPoses.neutral.dualWield && editorGripContext() === 'melee') global.AttackIdleStanceEditor?.previewDualWieldMain?.();
  }
  function editorGripContext() { return normalizeGripContext(document.getElementById('handGripContextSelect')?.value || 'melee'); }

  function decorateEditorAnimationGrip(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed;
    if (!parsed.poses || typeof parsed.poses !== 'object') parsed.poses = {};
    for (const phase of ['neutral', 'windup', 'strike']) {
      if (!parsed.poses[phase] || typeof parsed.poses[phase] !== 'object') parsed.poses[phase] = {};
      const dualWield = editorSecondaryPoses[phase].dualWield === true; // Preserve authored flags independently of the preview weapon.
      parsed.poses[phase].secondaryGrip = {
        enabled: (phase !== 'neutral' || editorKurrayaNeutralAllowed(parsed)) && editorSecondaryPoses[phase].enabled === true, // Action identity prevents stale preview sprites from clearing Kurraya Neutral on export.
        percent: clamp(editorSecondaryPoses[phase].percent, 0, 100),
        primaryPercent: clamp(editorSecondaryPoses[phase].primaryPercent, 0, 100),
      };
      parsed.poses[phase].dualWield = { enabled: dualWield };
      const offhand = editorSecondaryPoses[phase].offhandIdle;
      if (offhand && (offhand.enabled === false || offhand.pose)) parsed.poses[phase].offhandIdle = { enabled: offhand.enabled !== false, ...(offhand.pose ? { pose: { ...offhand.pose } } : {}) }; // Only non-default data is written.
      else delete parsed.poses[phase].offhandIdle;
    }
    return parsed;
  }

  function editorAnimationJsonObject() {
    const view = document.getElementById('jsonView');
    if (!view) return null;
    try { return decorateEditorAnimationGrip(JSON.parse(view.value || '{}')); }
    catch (_) { return null; } // Text-area extension and file download use the exact same canonical grip decoration.
  }

  function patchEditorJsonView() {
    if (!inAttackEditor()) return;
    const parsed = editorAnimationJsonObject();
    const view = document.getElementById('jsonView');
    if (parsed && view) view.value = JSON.stringify(parsed, null, 2);
  }

  function loadEditorAnimationGrip(dataObj) {
    setEditorIdlePreview(false);
    const sequence = dataObj?.sequence || document.getElementById('playbackSequence')?.value || 'attack';
    const defaultTwoHand = sequence === 'attack' && dataObj?.style !== 'ranged' && dataObj?.style !== 'drink' && dataObj?.still !== true;
    for (const phase of ['neutral', 'windup', 'strike']) {
      const pose = dataObj?.poses?.[phase] || null;
      const raw = pose?.secondaryGrip;
      const dualWield = dualWieldEnabled(pose?.dualWield, defaultTwoHand);
      const explicitTwoHand = raw && typeof raw === 'object';
      editorSecondaryPoses[phase].dualWield = dualWield;
      const offhandRaw = pose?.offhandIdle;
      editorSecondaryPoses[phase].offhandIdle = {
        enabled: offhandRaw?.enabled !== false,
        pose: offhandRaw?.pose && typeof offhandRaw.pose === 'object' ? Object.fromEntries(OFFHAND_POSE_CHANNELS.map(channel => [channel, Number(offhandRaw.pose[channel]) || 0])) : null,
      };
      editorSecondaryPoses[phase].enabled = (phase !== 'neutral' || editorKurrayaNeutralAllowed(dataObj)) && (explicitTwoHand ? raw.enabled === true : phase !== 'neutral' && defaultTwoHand); // Don't read the previous preview tool while switching actions.
      editorSecondaryPoses[phase].percent = clamp(raw?.percent ?? 50, 0, 100);
      editorSecondaryPoses[phase].primaryPercent = clamp(raw?.primaryPercent ?? 50, 0, 100);
      if (pose && typeof pose === 'object') {
        pose.secondaryGrip = {
          enabled: editorSecondaryPoses[phase].enabled,
          percent: editorSecondaryPoses[phase].percent,
          primaryPercent: editorSecondaryPoses[phase].primaryPercent,
        };
        pose.dualWield = { enabled: dualWield };
      }
    }
    syncEditorSpanUi(); patchEditorJsonView();
    global.HobunjiDualWieldWeaponVisuals?.syncNow?.();
  }

  function editorFieldPair(parent, id, label, value, min, max, step, onValue) {
    const row = document.createElement('div');
    row.className = 'field';
    row.innerHTML = `<label>${label}</label><div class="fieldRow"><input id="${id}" type="range" min="${min}" max="${max}" step="${step}"><input id="${id}_n" type="number" min="${min}" max="${max}" step="${step}" style="width:78px;flex:0 0 78px"></div>`;
    parent.appendChild(row);
    const range = row.querySelector(`#${id}`), number = row.querySelector(`#${id}_n`);
    const set = next => { range.value = next; number.value = next; };
    const apply = source => { const next = Number(source.value); if (!Number.isFinite(next)) return; set(next); onValue(next); };
    range.addEventListener('input', () => apply(range)); number.addEventListener('input', () => apply(number)); set(value);
    return { range, number, set };
  }

  function customGripAxisForTool(value) { return normalizeCustomGripAxis(ensureTool(value)?.customGripAxis); } // Public read-only copy for editor gizmos, previews and diagnostics.

  let editorUi = null;
  let refreshOffhandEditor = null; // Event-driven refresh, never part of the per-frame grip UI loop.
  function installOffhandEditor(host) {
    const policy=global.HobunjiShieldEquipment;
    if(!policy)return;
    const panel=document.createElement('div');
    panel.id='handOffhandAttachmentPanel';
    panel.innerHTML=`
      <div class="hr"></div><div class="poseGroupHead">Independent offhand item</div>
      <div class="field"><label for="handOffhandPreview">Preview offhand equipment</label>
        <select id="handOffhandPreview"><option value="">None / ordinary weapon grip</option><option value="roundshield">Round Shield</option><option value="dagger">Dagger (parrying)</option></select></div>
      <div class="help" id="handOffhandStatus"></div>
      <div id="handOffhandFields"><div class="help">Left-hand-relative position, rotation and scale. Shield values are absolute; dagger values correct its normal grip.</div></div>
      <div id="handShieldAlign"><div class="help">Align one positive shield-mount axis with the actual wrist → elbow direction. One-shot rotation only (X/Z lie in the sprite plane; Y is its normal).</div>
        <div class="row"><button type="button" id="handShieldAlignX">Align X</button><button type="button" id="handShieldAlignY">Align Y</button><button type="button" id="handShieldAlignZ">Align Z</button></div></div>
      <div id="handParryGuardFields"><div class="hr"></div><div class="poseGroupHead" id="handOffhandStanceTitle">Offhand guard stance</div>
        <label class="fieldRow" id="handParryToggleRow"><input id="handParryIndependentGuard" type="checkbox"> Use independent guard instead of paired-weapon motion</label>
        <div class="help">Counter Shield — Raise / Hold: Neutral edits the normal guard, Windup and Strike edit the raised guard. Counter Shield — Riposte: Neutral and Windup edit the raised guard, Strike edits the counter pose. Elbows are shoulder-relative.</div><div id="handParryPoseFields"></div><div id="handOffhandElbowFields"></div></div>
      <div class="row"><button id="handOffhandReset" type="button" class="warn">Reset selected offhand</button></div>`;
    host.appendChild(panel);
    const get=id=>panel.querySelector('#'+id);
    const select=get('handOffhandPreview'),status=get('handOffhandStatus'),fields=get('handOffhandFields');
    const guardFields=get('handParryGuardFields'),independent=get('handParryIndependentGuard'),guardPose=get('handParryPoseFields'),reset=get('handOffhandReset');
    const pairs={},guardPairs={},elbowPairs={}; // Slider/number pairs use the existing editor field factory.
    const alignment=get('handShieldAlign'),elbowFields=get('handOffhandElbowFields'),stanceTitle=get('handOffhandStanceTitle'),toggleRow=get('handParryToggleRow');
    function stanceKey(){
      return offhandStanceKeyForAction(document.getElementById('actionSelect')?.value,global.HobunjiAttackEditorToolContext?.editPhase);
    }
    function updateStance(channel,value,elbow=false){
      const key=select.value,stance=stanceKey();
      if(!key)return;
      if(counterOffhandKindForAction(document.getElementById('actionSelect')?.value))global.HobunjiAttackEditorToolContext?.focusOffhandEditPhase?.(); // Editing a keyframe freezes its exact pose instead of an unrelated scrub time.
      mutate(next=>{
        const base=OFFHAND_DEFAULTS[key][stance],pose=next.offhandAttachments[key][stance];
        if(elbow)pose.elbow[channel]=offhandNumber(value,base.elbow[channel],-1.5,1.5);
        else{const lim=['x','y','z'].includes(channel)?1.5:180;pose[channel]=offhandNumber(value,base[channel],-lim,lim);}
      });
    }
    const channels=[['x','X position',-1.5,1.5,.005],['y','Y position',-1.5,1.5,.005],['z','Z position',-1.5,1.5,.005],['pitch','X rotation°',-180,180,1],['yaw','Y rotation°',-180,180,1],['roll','Z rotation°',-180,180,1]];
    for(const [key,label,min,max,step] of [...channels,['scale','Scale multiplier',.1,3,.01]]) {
      pairs[key]=editorFieldPair(fields,'handOffhand_'+key,label,0,min,max,step,value=>{
        if(select.value)mutate(next=>{next.offhandAttachments[select.value][key]=offhandNumber(value,OFFHAND_DEFAULTS[select.value][key],min,max);});
      });
    }
    for(const [key,label,min,max,step] of channels) {
      guardPairs[key]=editorFieldPair(guardPose,'handParryGuard_'+key,label,0,min,max,step,value=>updateStance(key,value));
    }
    for(const axis of ['x','y','z']){
      elbowPairs[axis]=editorFieldPair(elbowFields,'handOffhandElbow_'+axis,'Elbow '+axis.toUpperCase(),0,-1.5,1.5,.005,value=>updateStance(axis,value,true));
      get('handShieldAlign'+axis.toUpperCase()).addEventListener('click',()=>{
        if(select.value!=='roundshield')return;
        global.ProceduralHandFrameDriver?.syncNow?.();
        const result=global.HobunjiShieldVisuals?.forearmAlignedRotation?.(axis);
        if(!result){status.textContent='Alignment unavailable: equip the shield, wait for the avatar to load, and make sure the left elbow guide has a valid wrist → elbow direction.';return;}
        mutate(next=>Object.assign(next.offhandAttachments.roundshield,result));
        status.textContent='Aligned shield '+axis.toUpperCase()+' axis once; further edits are manual.';
      });
    }
    function refresh() {
      const entry=offhandAttachmentForTool(select.value);
      fields.style.display=entry?'':'none';guardFields.style.display=entry?.guard?'':'none';reset.disabled=!entry;
      if(entry)for(const [key,pair] of Object.entries(pairs))pair.set(entry[key]);
      alignment.style.display=select.value==='roundshield'?'':'none';
      if(entry?.guard){
        const stance=stanceKey(),pose=entry[stance],enabled=entry.independentGuard||stance!=='guard';
        toggleRow.style.display=select.value==='dagger'&&stance==='guard'?'':'none';
        independent.checked=entry.independentGuard;guardPose.style.display=elbowFields.style.display=enabled?'':'none';
        stanceTitle.textContent=stance==='guard'?'Normal offhand guard (Neutral)':stance==='counterWindup'?'Counter Shield — raised guard':'Counter Shield — riposte (Strike)';
        for(const [key,pair] of Object.entries(guardPairs))pair.set(pose[key]);
        for(const [axis,pair] of Object.entries(elbowPairs))pair.set(pose.elbow[axis]);
      }
      status.textContent=!entry?'Ordinary grip behavior.':policy.presentation()?'Preview equipped. Save grip draft / Copy grip JSON includes these values.':'Preview stowed: select a compatible dual-wield melee weapon and the Melee grip set.';
    }
    refreshOffhandEditor=refresh;
    select.addEventListener('change',()=>{
      policy.setPreview(select.value);refresh();
      global.HobunjiDualWieldWeaponVisuals?.syncNow?.();global.ProceduralHandFrameDriver?.syncNow?.();
    });
    independent.addEventListener('change',()=>mutate(next=>{next.offhandAttachments.dagger.independentGuard=independent.checked;}));
    reset.addEventListener('click',()=>{if(select.value)mutate(next=>{next.offhandAttachments[select.value]=clone(OFFHAND_DEFAULTS[select.value]);});});
    listeners.add(refresh);
    document.getElementById('toolSpriteSelect')?.addEventListener('change',refresh);
    document.getElementById('handGripContextSelect')?.addEventListener('change',refresh);
    global.addEventListener?.('hobunji-attack-editor-tool-context-ready',refresh);
    global.addEventListener?.('hobunji-attack-editor-phase-changed',refresh);
    document.getElementById('actionSelect')?.addEventListener('change',refresh);
    refresh();
  }

  function syncEditorSpanUi() {
    if (!editorUi) return;
    const entry = ensureTool(editorCurrentToolKey());
    const gripContext = editorGripContext();
    const span = entry?.secondaryGripSpan || { enabled: false, startZ: 0, endZ: 0 };
    const mainSpan = entry?.primaryGripSpan || { enabled: false, startZ: 0, endZ: 0 }; // Shared melee-only main-hand authoring controls.
    const melee = gripContext === 'melee'; // Ranged poses cannot use either 2H range.
    editorUi.mainEnabled.checked = mainSpan.enabled === true;
    editorUi.mainEnabled.disabled = !melee;
    editorUi.spanEnabled.disabled = !melee;
    editorUi.mainStartPair.set(numberOrZero(mainSpan.startZ)); editorUi.mainEndPair.set(numberOrZero(mainSpan.endZ));
    for (const pair of [editorUi.mainStartPair, editorUi.mainEndPair, editorUi.startPair, editorUi.endPair]) {
      pair.range.disabled = !melee; pair.number.disabled = !melee;
    }
    const axis = customGripAxisForTool(editorCurrentToolKey());
    editorUi.axisEnabled.checked = axis.enabled;
    editorUi.axisFields.style.display = axis.enabled ? '' : 'none';
    for (const end of ['start', 'end']) for (const coord of ['x', 'y', 'z']) editorUi.axisPairs[end][coord].set(axis[end][coord]);
    const previewAxis = global.HobunjiAttackEditorGripAxis?.debug?.(); // Console-free diagnosis: distinguish missing authored data from a hidden preview guide.
    const previewMatches = previewAxis?.toolKey === editorCurrentToolKey();
    const previewLabel = previewMatches ? (previewAxis.visible ? '3D guide visible' : '3D guide hidden') : '3D guide awaiting sprite';
    const coordinates = point => `(${point.x.toFixed(3)}, ${point.y.toFixed(3)}, ${point.z.toFixed(3)})`;
    const disabledRangeNames = [!mainSpan.enabled ? 'main-hand' : null, !span.enabled ? 'offhand' : null].filter(Boolean); // Explain invisible hand travel without changing authored checkboxes.
    const rangeHint = axis.enabled && melee && disabledRangeNames.length
      ? ` · 2H ${disabledRangeNames.join(' and ')} range${disabledRangeNames.length === 1 ? ' is' : 's are'} unchecked; enable the corresponding range checkbox below to display hand travel.`
      : ''; // Distinguishes a hidden hand-range preview from a missing Nut/Bridge axis.
    const axisStatusText = axis.enabled
      ? `Nut ${coordinates(axis.start)} → Bridge ${coordinates(axis.end)} · length ${Math.hypot(axis.end.x-axis.start.x,axis.end.y-axis.start.y,axis.end.z-axis.start.z).toFixed(3)} · ${previewLabel}. Grip ranges measure distance from Nut.${rangeHint}`
      : `Standard Z grip axis · ${previewLabel}. Enable the custom axis to show Nut → Bridge.`;
    if (editorUi.axisStatus.textContent !== axisStatusText) editorUi.axisStatus.textContent = axisStatusText;
    editorUi.scalePair.set(normalizeToolScale(entry?.toolScale));
    editorUi.heightPair.set(heightMultiplierForTool(editorCurrentToolKey()));
    const length = lengthProfileForTool(editorCurrentToolKey()); // Avoid replacing an in-progress text edit.
    editorUi.lengthAuthor?.refresh(editorCurrentToolKey(),length); // The canvas keeps its unsaved draft during unrelated pose refreshes.
    editorUi.heightPair.range.disabled = editorUi.heightPair.number.disabled = false;
    editorUi.scalePair.range.disabled = editorUi.scalePair.number.disabled = false; // Authored base size is authoritative.
    editorUi.spanEnabled.checked = span.enabled === true;
    editorUi.startPair.set(numberOrZero(span.startZ)); editorUi.endPair.set(numberOrZero(span.endZ));
    for (const phase of ['neutral', 'windup', 'strike']) {
      const controls = editorUi.pose[phase];
      const inherentDual = melee && isDualWieldWeapon(editorCurrentToolKey());
      controls.enabled.checked = editorSecondaryPoses[phase].enabled === true;
      controls.dual.checked = editorSecondaryPoses[phase].dualWield === true;
      controls.percent.set(clamp(editorSecondaryPoses[phase].percent, 0, 100));
      controls.primaryPercent.set(clamp(editorSecondaryPoses[phase].primaryPercent, 0, 100));
      const canGrip = melee && mainSpan.enabled === true && span.enabled === true && (phase !== 'neutral' || editorKurrayaNeutralAllowed()); // Kurraya Neutral 2H uses the authored ranges if both are configured.
      const canDual = melee;
      const editingTwoHand = canGrip && !inherentDual && editorSecondaryPoses[phase].enabled === true;
      controls.primaryPercent.range.disabled = !editingTwoHand; controls.primaryPercent.number.disabled = !editingTwoHand;
      controls.enabled.disabled = !melee || (phase === 'neutral' && !editorKurrayaNeutralAllowed()); controls.dual.disabled = !canDual;
      controls.percent.range.disabled = !editingTwoHand; controls.percent.number.disabled = !editingTwoHand;
      const offhand = editorSecondaryPoses[phase].offhandIdle || { enabled: true, pose: null };
      controls.offhandEnabled.checked = offhand.enabled !== false;
      controls.offhandEnabled.disabled = !melee;
      controls.offhandCustom.checked = !!offhand.pose;
      controls.offhandCustom.disabled = !melee || offhand.enabled === false;
      controls.offhandFields.style.display = offhand.pose && offhand.enabled !== false ? '' : 'none';
      if (offhand.pose) for (const channel of OFFHAND_POSE_CHANNELS) controls.offhandPairs[channel].set(numberOrZero(offhand.pose[channel]));
    }
    const state = editorAnimationGripState();
    const identity = editorScaleIdentity();
    const baseScale = normalizeToolScale(entry?.toolScale);
    const heightMultiplier = heightMultiplierForTool(editorCurrentToolKey());
    const heightRatio = characterHeightRatio(identity.speciesId, identity.gender);
    const effectiveScale = effectiveToolScaleForTool(editorCurrentToolKey(), identity.speciesId, identity.gender);
    const measuredHeight = actualCharacterHeight(identity.speciesId, identity.gender);
    const scaleLabel = `base ×${baseScale.toFixed(2)} · species multiplier ×${heightMultiplier.toFixed(2)} · effective ×${effectiveScale.toFixed(3)}`+(length&&measuredHeight?` · unshortened length ${((length.b-length.a)*effectiveScale).toFixed(3)} (${(((length.b-length.a)*effectiveScale)/measuredHeight*100).toFixed(1)}% height)`:'');
    const modeLabel = weaponHandModeForTool(editorCurrentToolKey()); // Mobile-visible diagnostics show which independent flag this weapon reads.
    const statusText = melee && mainSpan.enabled && span.enabled
      ? `${editorCurrentToolKey() || 'held item'} · ${gripContext.toUpperCase()} grip · ${scaleLabel} · main-hand Z ${numberOrZero(mainSpan.startZ).toFixed(4)} → ${numberOrZero(mainSpan.endZ).toFixed(4)} · off-hand Z ${numberOrZero(span.startZ).toFixed(2)} → ${numberOrZero(span.endZ).toFixed(2)} · main ${Math.round(state.primaryPercent ?? 50)}% · weapon mode ${modeLabel} · Dual Wield ${Math.round(state.dualWieldInfluence * 100)}% · 2H influence ${Math.round(state.influence * 100)}% · span position ${Math.round(state.percent)}%`
      : `${editorCurrentToolKey() || 'held item'} · ${gripContext.toUpperCase()} grip · ${scaleLabel} · weapon mode ${modeLabel} · Dual Wield ${Math.round(state.dualWieldInfluence * 100)}% · 2H ${Math.round(state.influence * 100)}%; 2H requires both melee ranges.`;
    if (editorUi.status.textContent !== statusText) editorUi.status.textContent = statusText;
  }

  function installEditorUi() {
    if (!inAttackEditor() || editorUi) return !!editorUi;
    const host = document.getElementById('handPrimaryGripGroup');
    const status = document.getElementById('handGripStatus');
    if (!host || !status) return false;

    const oldCheckboxField = document.getElementById('handSecondaryGripEnabled')?.closest?.('.field') || null;
    if (oldCheckboxField) {
      oldCheckboxField.style.display = 'none';
      const oldHelp = oldCheckboxField.previousElementSibling;
      if (oldHelp?.classList?.contains('help')) {
        oldHelp.style.display = 'none';
        const oldHead = oldHelp.previousElementSibling;
        if (oldHead?.classList?.contains('poseGroupHead')) oldHead.style.display = 'none';
      }
    }
    const oldPos = document.getElementById('handSecondaryGripPositionFields'), oldRot = document.getElementById('handSecondaryGripRotationFields');
    if (oldPos) oldPos.style.display = 'none'; if (oldRot) oldRot.style.display = 'none';

    const scalePanel = document.createElement('div'); // Keeps permanent sprite sizing next to the primary grip instead of burying it in an attack pose.
    scalePanel.id = 'handToolScalePanel';
    scalePanel.innerHTML = `
      <div class="hr"></div>
      <div class="poseGroupHead"><span class="dot" style="background:#60a5fa"></span>Held-item scale</div>
      <div class="help" style="margin-bottom:6px"><b>Base tool scale</b> controls the unshortened sprite size. <b>Species scale multiplier</b> defaults to 0 for weapons (no height scaling); 1 follows the full height ratio if deliberately enabled. The recorded length percentage is reference information only; it never pre-scales the weapon. Shortening bands still fit the authored sprite around its grip. Neutral Tool scale remains a separate animation multiplier.</div>
      <div id="handToolScaleFields"></div>`;
    host.insertBefore(scalePanel, status);
    const scaleFields = scalePanel.querySelector('#handToolScaleFields');
    const scalePair = editorFieldPair(scaleFields, 'handToolScale', 'Base tool scale', 1, 0.1, 3, 0.01, value => mutate(() => { ensureTool(editorCurrentToolKey()).toolScale = normalizeToolScale(value); }));
    const heightPair = editorFieldPair(scaleFields, 'handToolHeightMultiplier', 'Species scale multiplier', DEFAULT_HEIGHT_MULTIPLIER, 0, 3, 0.01, value => mutate(() => { ensureTool(editorCurrentToolKey()).heightMultiplier = normalizeHeightMultiplier(value); }));

    const lengthAuthor = global.HobunjiWeaponGeometryAuthor?.mount(scalePanel,{
      source:()=>global.HobunjiAttackEditorToolContext?.toolPlaneMesh,
      initialFraction:(a,b)=>{
        const height=actualCharacterHeight(HEIGHT_REFERENCE_SPECIES,HEIGHT_REFERENCE_GENDER);
        return height ? (b-a)*maoaoBaseScaleForTool(editorCurrentToolKey())/height : 0;
      },
      apply(raw,key){
        if(key!==editorCurrentToolKey())throw new Error('Selected weapon changed; reopen the correct sprite.');
        const profile=raw?normalizeLengthProfile(raw):null;
        if(raw&&!profile)throw new Error('Length requires finite A/B with B greater than A.');
        if(raw?.contactOutline?.length&&!profile.contactOutline.length)throw new Error('Contact outline needs at least three non-collinear points.');
        mutate(()=>{const entry=ensureTool(key);if(profile)entry.lengthProfile=profile;else delete entry.lengthProfile;});
        syncEditorSpanUi();
        global.HobunjiAttackEditorToolContext?.previewAppliedGeometry?.(); // Applying geometry shows the fitted Neutral immediately instead of an arbitrary scrubbed attack.
      },
    }); // Editor-only canvas; gameplay never loads or allocates its authoring state.

    const panel = document.createElement('div');
    panel.id = 'handSecondaryGripSpanPanel';
    panel.innerHTML = `
      <div class="poseGroupHead"><span class="dot" style="background:#fb7185"></span>Two-hand grip ranges</div>
      <label class="fieldRow" style="cursor:pointer"><input id="handCustomGripAxisEnabled" type="checkbox" style="width:auto;margin-right:6px">Custom 3D haft axis (Nut → Bridge)</label>
      <div id="handCustomGripAxisFields">
        <div class="help">Specify two points in the <b>instrument's local XYZ frame</b>. This becomes a virtual Z axis only for grip ranges. StartZ/EndZ are distances in item units along the line: 0 at Nut, full line length at Bridge. Use the buttons to position each point directly with the 3D Move gizmo.</div>
        <div class="poseGroupHead">Nut (axis origin)</div><div id="handCustomGripAxisStart"></div>
        <button type="button" class="secondary" id="handCustomGripAxisPickStart">⊹ Move Nut in 3D</button>
        <div class="poseGroupHead" style="margin-top:8px">Bridge (axis end)</div><div id="handCustomGripAxisEnd"></div>
        <button type="button" class="secondary" id="handCustomGripAxisPickEnd">⊹ Move Bridge in 3D</button>
      </div>
      <div class="help" id="handCustomGripAxisStatus"></div>
      <div class="help" style="margin-bottom:6px">Define separate <b>main-hand (right)</b> and <b>offhand (left)</b> ranges on the weapon's local Z axis. The fixed primary grip is still used for 1H, idle, and ranged poses. Enabling 2H on Windup or Strike samples both ranges without moving the weapon.</div>
      <div class="field"><label class="fieldRow" style="cursor:pointer"><input type="checkbox" id="handPrimarySpanEnabled" style="width:auto;margin-right:6px">Weapon has a main-hand 2H range</label></div>
      <div id="handPrimarySpanFields"></div>
      <div class="field"><label class="fieldRow" style="cursor:pointer"><input type="checkbox" id="handSecondarySpanEnabled" style="width:auto;margin-right:6px">Weapon has an offhand 2H range</label></div>
      <div id="handSecondarySpanFields"></div>
      <div class="hr"></div>
      <div class="poseGroupHead"><span class="dot" style="background:#f59e0b"></span>Animation hand mode</div>
      <div class="help" style="margin-bottom:6px">Melee attacks default to <b>2H when the equipped weapon has both ranges</b>. <b>2H</b> and <b>Dual wield</b> are independent pose flags. Kylies, daggers, dagger-swords, war-cleavers, and fishing maces read Dual Wield; other melee weapons read 2H. Neutral Dual Wield uses the authored Dual Wield idle pair, while Windup/Strike use the attack duplicate path. Ranged/load/fire poses use neither mode.</div>
      <div id="handSecondaryAnimationFields"></div>
      <div class="help" id="handSecondarySpanStatus" style="padding:7px;border:1px solid rgba(245,158,11,.24);border-radius:8px;margin:6px 0"></div>`;
    host.insertBefore(panel, status);
    const spanFields = panel.querySelector('#handSecondarySpanFields'), animationFields = panel.querySelector('#handSecondaryAnimationFields'), spanEnabled = panel.querySelector('#handSecondarySpanEnabled');
    const axisEnabled = panel.querySelector('#handCustomGripAxisEnabled'); // Switches from ordinary Z to an artist-specified local 3D grip line.
    const axisFields = panel.querySelector('#handCustomGripAxisFields'); // Shown only when the artist opts into the custom axis.
    const axisStatus = panel.querySelector('#handCustomGripAxisStatus'); // Mobile-visible measurement and invalid-axis guidance.
    const axisPairs = { start: {}, end: {} }; // Numeric endpoints mirror 3D gizmo edits for both Nut and Bridge.
    for (const end of ['start', 'end']) {
      const parent = panel.querySelector(end === 'start' ? '#handCustomGripAxisStart' : '#handCustomGripAxisEnd');
      for (const coord of ['x', 'y', 'z']) {
        axisPairs[end][coord] = editorFieldPair(parent, `handAxis_${end}_${coord}`, `${end === 'start' ? 'Nut' : 'Bridge'} ${coord.toUpperCase()}`, end === 'end' && coord === 'z' ? 0.5 : 0, -2, 2, 0.001, value => {
          mutate(() => { ensureTool(editorCurrentToolKey()).customGripAxis[end][coord] = value; });
          global.HobunjiAttackEditorGripAxis?.refresh?.(); // Numeric and gizmo authoring are the same underlying authored points.
        });
      }
      panel.querySelector(end === 'start' ? '#handCustomGripAxisPickStart' : '#handCustomGripAxisPickEnd').addEventListener('click', () => {
        global.HobunjiAttackEditorGripAxis?.select?.(end); // Uses the editor's existing TransformControls; no second gizmo implementation.
      });
    }
    axisEnabled.addEventListener('change', () => {
      const next = axisEnabled.checked;
      mutate(() => { ensureTool(editorCurrentToolKey()).customGripAxis.enabled = next; });
      global.HobunjiAttackEditorGripAxis?.refresh?.();
    });
    const mainEnabled = panel.querySelector('#handPrimarySpanEnabled'); // Toggles main-hand range availability for 2H poses.
    const mainFields = panel.querySelector('#handPrimarySpanFields'); // Hosts the independent main-hand start/end controls.
    const mainStartPair = editorFieldPair(mainFields, 'handPrimarySpanStartZ', 'Main-hand range start · tool Z', 0, -1.5, 1.5, 0.0001, value => mutate(() => { ensureTool(editorCurrentToolKey()).primaryGripSpan.startZ = value; }));
    const mainEndPair = editorFieldPair(mainFields, 'handPrimarySpanEndZ', 'Main-hand range end · tool Z', 0, -1.5, 1.5, 0.0001, value => mutate(() => { ensureTool(editorCurrentToolKey()).primaryGripSpan.endZ = value; }));
    mainEnabled.addEventListener('change', () => mutate(() => { ensureTool(editorCurrentToolKey()).primaryGripSpan.enabled = mainEnabled.checked; }));
    const currentSpan = () => {
      const entry = ensureTool(editorCurrentToolKey());
      return entry.secondaryGripSpan; // This panel authors melee 2H ranges only.
    };
    const startPair = editorFieldPair(spanFields, 'handSecondarySpanStartZ', 'Offhand range start · tool Z', 0, -1.5, 1.5, 0.0001, value => mutate(() => { currentSpan().startZ = value; }));
    const endPair = editorFieldPair(spanFields, 'handSecondarySpanEndZ', 'Offhand range end · tool Z', 0, -1.5, 1.5, 0.0001, value => mutate(() => { currentSpan().endZ = value; }));
    const pose = {};
    for (const phase of ['neutral', 'windup', 'strike']) {
      const box = document.createElement('div');
      box.className = 'field';
      box.innerHTML = `<div class="fieldRow" style="gap:12px;flex-wrap:wrap"><label class="fieldRow" style="cursor:pointer;margin:0"><input type="checkbox" id="handSecondaryAnim_${phase}_enabled" style="width:auto;margin-right:6px">${phase[0].toUpperCase() + phase.slice(1)} 2H</label><label class="fieldRow" style="cursor:pointer;margin:0"><input type="checkbox" id="handDualWieldAnim_${phase}_enabled" style="width:auto;margin-right:6px">Dual wield</label></div><div id="handSecondaryAnim_${phase}_percent"></div><div class="fieldRow" style="gap:12px;flex-wrap:wrap;margin-top:6px"><label class="fieldRow" style="cursor:pointer;margin:0" title="When this pose is neither 2H nor Dual Wield, the free hand holds an invisible copy of the weapon at an offhand pose instead of the locomotion idle."><input type="checkbox" id="handOffhandIdle_${phase}_enabled" style="width:auto;margin-right:6px">Idle offhand pose (invisible tool)</label><label class="fieldRow" style="cursor:pointer;margin:0"><input type="checkbox" id="handOffhandIdle_${phase}_custom" style="width:auto;margin-right:6px">Custom pose</label></div><div id="handOffhandIdle_${phase}_fields"></div>`;
      animationFields.appendChild(box);
      const enabled = box.querySelector(`#handSecondaryAnim_${phase}_enabled`);
      const dual = box.querySelector(`#handDualWieldAnim_${phase}_enabled`);
      const percent = editorFieldPair(box.querySelector(`#handSecondaryAnim_${phase}_percent`), `handSecondaryAnim_${phase}_pct`, `${phase[0].toUpperCase() + phase.slice(1)} offhand range %`, 50, 0, 100, 1, value => { editorSecondaryPoses[phase].percent = clamp(value, 0, 100); patchEditorJsonView(); syncEditorSpanUi(); });
      enabled.addEventListener('change', () => { setEditorIdlePreview(false); editorSecondaryPoses[phase].enabled = enabled.checked; patchEditorJsonView(); syncEditorSpanUi(); global.HobunjiDualWieldWeaponVisuals?.syncNow?.(); });
      dual.addEventListener('change', () => {
        setEditorIdlePreview(false);
        editorSecondaryPoses[phase].dualWield = dual.checked;
        if (dual.checked) {
          if (phase === 'neutral' && !counterOffhandKindForAction(document.getElementById('actionSelect')?.value) && !global.HobunjiShieldEquipment?.getPreview?.() && isDualWieldWeapon(editorCurrentToolKey())) global.AttackIdleStanceEditor?.previewDualWieldMain?.();
        }
        patchEditorJsonView();
        syncEditorSpanUi();
        global.HobunjiDualWieldWeaponVisuals?.syncNow?.();
      });
      const primaryPercent = editorFieldPair(box, `handPrimaryAnim_${phase}_pct`, `${phase[0].toUpperCase() + phase.slice(1)} main-hand range %`, 50, 0, 100, 1, value => { editorSecondaryPoses[phase].primaryPercent = clamp(value, 0, 100); patchEditorJsonView(); syncEditorSpanUi(); }); // Authored independently from the offhand percentage.
      const offhandEnabled = box.querySelector(`#handOffhandIdle_${phase}_enabled`);
      const offhandCustom = box.querySelector(`#handOffhandIdle_${phase}_custom`);
      const offhandFields = box.querySelector(`#handOffhandIdle_${phase}_fields`);
      const offhandPairs = {};
      const offhandRanges = { x: [-1, 1, 0.01], y: [-1, 1, 0.01], z: [-1, 1, 0.01], pitch: [-180, 180, 1], yaw: [-180, 180, 1], roll: [-180, 180, 1] };
      const offhandData = () => editorSecondaryPoses[phase].offhandIdle || (editorSecondaryPoses[phase].offhandIdle = { enabled: true, pose: null });
      for (const channel of OFFHAND_POSE_CHANNELS) {
        const [min, max, step] = offhandRanges[channel];
        offhandPairs[channel] = editorFieldPair(offhandFields, `handOffhandIdle_${phase}_${channel}`, `${phase[0].toUpperCase() + phase.slice(1)} offhand tool ${channel}`, 0, min, max, step, value => {
          const data = offhandData();
          data.pose = { ...(data.pose || resolvedOffhandPose(null) || {}), [channel]: value };
          patchEditorJsonView(); global.HobunjiDualWieldWeaponVisuals?.syncNow?.(); global.ProceduralHandFrameDriver?.syncNow?.();
        });
      }
      offhandEnabled.addEventListener('change', () => {
        setEditorIdlePreview(false); offhandData().enabled = offhandEnabled.checked;
        patchEditorJsonView(); syncEditorSpanUi(); global.HobunjiDualWieldWeaponVisuals?.syncNow?.(); global.ProceduralHandFrameDriver?.syncNow?.();
      });
      offhandCustom.addEventListener('change', () => {
        setEditorIdlePreview(false); const data = offhandData();
        data.pose = offhandCustom.checked ? resolvedOffhandPose(null) : null; // Starts from the dual-wield offhand stance; unticking returns to following it.
        patchEditorJsonView(); syncEditorSpanUi(); global.HobunjiDualWieldWeaponVisuals?.syncNow?.(); global.ProceduralHandFrameDriver?.syncNow?.();
      });
      pose[phase] = { enabled, dual, percent, primaryPercent, offhandEnabled, offhandCustom, offhandFields, offhandPairs };
    }
    spanEnabled.addEventListener('change', () => mutate(() => { currentSpan().enabled = spanEnabled.checked; }));
    editorUi = { scalePanel, scalePair, heightPair, lengthAuthor, panel, axisEnabled, axisFields, axisStatus, axisPairs, mainEnabled, mainStartPair, mainEndPair, spanEnabled, startPair, endPair, pose, status: panel.querySelector('#handSecondarySpanStatus') };

    installOffhandEditor(host);
    document.getElementById('toolSpriteSelect')?.addEventListener('change', () => setTimeout(syncEditorSpanUi, 0));
    document.getElementById('handGripContextSelect')?.addEventListener('change', () => {
      syncEditorSpanUi();
      global.ProceduralHandFrameDriver?.syncNow?.();
    });
    for (const id of ['scrub', 'windupFrac', 'strikeFrac', 'holdFrac', 'playbackSequence']) {
      document.getElementById(id)?.addEventListener('input', () => { setEditorIdlePreview(false); syncEditorSpanUi(); }); document.getElementById(id)?.addEventListener('change', () => { setEditorIdlePreview(false); syncEditorSpanUi(); });
    }
    document.addEventListener('input', event => { if (!event.target?.closest?.('#handSecondaryGripSpanPanel') && !event.target?.closest?.('#handToolScalePanel')) setTimeout(patchEditorJsonView, 0); }, true);

    document.getElementById('exportBtn')?.addEventListener('click', event => {
      const obj = editorAnimationJsonObject(); if (!obj) return;
      event.preventDefault(); event.stopImmediatePropagation();
      const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' }), a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = `${(obj.name || 'attack').replace(/[^a-zA-Z0-9_-]+/g, '_')}.json`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }, true);
    document.getElementById('copyJsonBtn')?.addEventListener('click', async event => {
      const obj = editorAnimationJsonObject(); if (!obj) return;
      event.preventDefault(); event.stopImmediatePropagation();
      try { await navigator.clipboard.writeText(JSON.stringify(obj, null, 2)); } catch (_) {}
    }, true);
    document.getElementById('loadFile')?.addEventListener('change', async event => {
      const file = event.currentTarget?.files?.[0]; if (!file) return;
      try { loadEditorAnimationGrip(JSON.parse(await file.text())); } catch (_) {}
    });
    document.getElementById('actionSelect')?.addEventListener('change', () => setEditorIdlePreview(false));
    document.getElementById('playPauseBtn')?.addEventListener('click', () => setEditorIdlePreview(false));
    document.getElementById('loadPresetBtn')?.addEventListener('click', () => setTimeout(() => loadEditorAnimationGrip({}), 0));

    const topHelp = host.closest('.card')?.querySelector('.sectionTitle')?.nextElementSibling;
    if (topHelp?.classList.contains('help')) topHelp.innerHTML = 'The fixed <b>primary grip</b> is used for 1H, idle, ranged, and each duplicated Dual Wield weapon. Kylies, daggers, dagger-swords, war-cleavers, and fishing maces use <b>Dual Wield</b>. Other melee weapons read the independent <b>2H</b> flag when both ranges exist. Base scale and calculated-height influence remain shared held-item metadata.';
    syncEditorSpanUi(); patchEditorJsonView(); return true;
  }

  function debugForTool(value) {
    const toolKey = toolKeyFor(value); // Compact console-free snapshot shared by the editor and live game diagnostics.
    const identity = inAttackEditor() ? editorScaleIdentity() : runtimePlayerScaleIdentity();
    return {
      toolKey,
      toolScale: toolScaleForTool(toolKey),
      maoaoBaseScale:maoaoBaseScaleForTool(toolKey),
      heightMultiplier: heightMultiplierForTool(toolKey),
      heightRatio: characterHeightRatio(identity.speciesId, identity.gender),
      effectiveToolScale: effectiveToolScaleForTool(toolKey, identity.speciesId, identity.gender,identity.rigScaleY),
      measuredLengthProfile:lengthProfileForTool(toolKey),
      actualCharacterHeight:actualCharacterHeight(identity.speciesId,identity.gender,identity.rigScaleY),
      gripContext: currentGripContext(),
      primaryGrip: authoredPrimaryGripForTool(toolKey, currentGripContext()),
      primaryGripSpan: primaryGripSpanForTool(toolKey, currentGripContext()),
      primaryTarget: primaryGripForTool(toolKey, currentGripContext(), identity),
      latestChange: 'Long-haft 1H grips are centered on measured wood/tan sprite sections; melee 2H ranges stay paired around that fixed grip.',
      secondaryGripSpan: secondaryGripSpanForTool(toolKey, currentGripContext()),
      weaponHandMode: weaponHandModeForTool(toolKey),
      authoredPoseFlags: inAttackEditor() ? editorSecondaryGripStateSnapshot() : null,
      secondaryAnimation: currentSecondaryGripAnimationState(),
      secondaryTarget: secondaryGripForTool(toolKey),
    };
  }

  function editorSecondaryGripStateSnapshot() {
    return clone(editorSecondaryPoses); // Undo/Redo needs hidden per-pose left-hand values even when another pose is selected.
  }

  function restoreEditorSecondaryGripState(snapshot) {
    for (const phase of ['neutral', 'windup', 'strike']) {
      const raw = snapshot?.[phase] || {};
      const dualWield = raw.dualWield === true;
      editorSecondaryPoses[phase].dualWield = dualWield;
      editorSecondaryPoses[phase].enabled = (phase !== 'neutral' || editorKurrayaNeutralAllowed()) && (raw.enabled === undefined ? phase !== 'neutral' : raw.enabled === true); // Undo/Redo follows the Action rather than a lagging tool preview.
      editorSecondaryPoses[phase].percent = clamp(raw.percent ?? 50, 0, 100);
      editorSecondaryPoses[phase].primaryPercent = clamp(raw.primaryPercent ?? 50, 0, 100);
    }
    syncEditorSpanUi();
    patchEditorJsonView();
    global.HobunjiDualWieldWeaponVisuals?.syncNow?.();
    global.ProceduralHandFrameDriver?.syncNow?.();
  }

  global.HobunjiHandToolGrips = {
    schema: SCHEMA,
    get data() { return data; },
    get defaultData() { return normalizeData(DEFAULT_DATA); },
    clone: cleanClone,
    toolKeyFor, isDualWieldWeapon, weaponHandModeForTool, setEditorIdlePreview, setEditorSingleHandPreview, getEditorIdlePreview: () => editorHandPreview === 'pair', editorToolChanged, ensureTool, toolScaleForTool, apertureForTool, apertureHolderPointForTool, primaryGripHolderPointForTool, heightMultiplierForTool, lengthProfileForTool, groundProfileForTool, actualCharacterHeight, measuredScaleForTool, maoaoBaseScaleForTool, isWeaponScaleTool, characterHeightRatio, characterHeightReady, heightFactorForTool, effectiveToolScaleForTool,
    heldItemPlacementForTool, itemPointToHolder, holderPointToItem, applyHeldItemPlacement, DEFAULT_HEIGHT_MULTIPLIER, normalizeGripContext, currentGripContext,
    authoredPrimaryGripForTool, customGripAxisForTool, gripPointOnAxis, sampleFreeRightHand, primaryGripForTool, offhandPrimaryGripForTool, dualWieldOffhandGripOffsetForTool, spinPivotOffsetForTool, primaryGripSpanForTool, secondaryGripSpanForTool, secondaryGripForTool, dualWieldStateForTool, offhandIdleStateForTool, usesLegacyOffhandIdle,
    currentSecondaryGripAnimationState, currentDualWieldAnimationState, animationGripAt, gripModeForTool, setGripMode, replace, mutate, saveLocal, loadLocal, clearLocal, applyPrimaryGripVisuals, debugForTool,
    offhandAttachmentForTool, currentOffhandStance, sampleOffhandStance, offhandStanceKeyForAction, editorSecondaryGripStateSnapshot, restoreEditorSecondaryGripState, loadEditorAnimationGrip, decorateEditorAnimationGrip,
    getDebug() {
      const snapshot = global.WeaponToolStances?.debugSnapshot?.() || null;
      const value = inAttackEditor() ? editorCurrentToolKey() : (snapshot?.itemKey || snapshot?.shape || '');
      return debugForTool(value);
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };

  global.HobunjiCharacterDimensions?.subscribe?.(() => notify()); // Re-applies visible weapon scale + hand targets when asynchronous calculated-height measurements become ready.

  // This file loads before procedural-hand-attachments; intercept its assignment so
  // the very first editor/game rig receives the off-hand blend wrapper.
  if (!global.ProceduralHandAttachments) {
    const descriptor = Object.getOwnPropertyDescriptor(global, 'ProceduralHandAttachments');
    if (!descriptor || descriptor.configurable) {
      Object.defineProperty(global, 'ProceduralHandAttachments', {
        configurable: true, enumerable: true, get() { return null; },
        set(value) {
          Object.defineProperty(global, 'ProceduralHandAttachments', { value, configurable: true, enumerable: true, writable: true });
          installRigBlendWrapper();
        },
      });
    }
  } else installRigBlendWrapper();

  function installMaintenance() {
    // installCombatCapture/installRigBlendWrapper stay idempotent per-frame retries
    // (not one-shot) because their prerequisites (Combat.deps.__weaponToolStanceVisualHooks,
    // a configurable ProceduralHandAttachments global) can become ready on a later
    // frame than this module's own load — see the reverted Stage 1 attempt at
    // event-driven install in docs/architecture/runtime-frame-scheduler.md. Both
    // functions already guard themselves with an installed-flag check, so repeating
    // them every frame is cheap once installed.
    installCombatCapture();
    installRigBlendWrapper();
    installEditorUi();
    if (editorUi) syncEditorSpanUi();
  }

  if (global.RuntimeFrameScheduler?.register) {
    global.RuntimeFrameScheduler.register('hand-tool-grips-install', installMaintenance, {
      owner: 'HobunjiHandToolGrips',
      description: 'Idempotently (re)installs the combat-capture and rig-blend wrappers, and refreshes the Attack Animation Editor grip UI when present.',
    });
    global.RuntimeFrameScheduler.register('hand-tool-grips-visuals', applyPrimaryGripVisuals, {
      phase: 'pre-render',
      owner: 'HobunjiHandToolGrips',
      description: 'Maintains intrinsic held-item scale before render; authored grip targets move hands while weapon position/orientation remain animation-owned.',
    });
  } else {
    // The standalone Attack Animation Editor and Animation Author tool pages
    // (docs/tools/*) also load this module but never load
    // RuntimeFrameScheduler — they own their own isolated animation context,
    // so this keeps the original combined per-frame loop for them unchanged.
    function frame() {
      installMaintenance();
      applyPrimaryGripVisuals();
      global.requestAnimationFrame(frame);
    }
    global.requestAnimationFrame(frame);
  }
})(window);
