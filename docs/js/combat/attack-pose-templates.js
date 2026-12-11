// Shared attack pose templates: the single source for the Neutral/Windup/Strike
// poses the attack-animation editor shows when an attack is selected, and the
// poses the game plays for that attack. Both docs/tools/attack-animation-editor
// and the combat modules (combat-combo.js, combat-quickattacks.js,
// combat-charged-breaker.js, combat-flurry.js) read from here, so an attack
// looks in-game the way it looks in the editor.
//
// Channels: x/y/z are hand-relative right/height/forward offsets, pitch/yaw/roll
// the tool's own tilt (degrees), bodyYaw the whole character's turn (degrees).
// Mirroring (Backhand, dirSign -1) negates x, yaw, roll and bodyYaw at runtime.
(() => {
  'use strict';
  if (window.AttackPoseTemplates) return;

  const pose = (x, y, z, pitch, yaw, bodyYaw = 0, roll = 0) => ({ x, y, z, pitch, yaw, bodyYaw, roll });
  const GRIP_OFF = { enabled: false, percent: 50, primaryPercent: 50 };
  const GRIP_ON = { enabled: true, percent: 50, primaryPercent: 50 };
  const DUAL = { enabled: true };

  // Fallback rest pose per style (the editor's STYLE_NEUTRAL_POSE). In game the
  // weapon slot's Light/Heavy stance (WeaponToolStances) replaces Neutral.
  const STYLE_NEUTRAL_POSE = Object.freeze({
    thrust: Object.freeze({ ...pose(0, 0, 0, 10.31, 0, 0), scale: 1 }),
    sweep: Object.freeze({ ...pose(0, 0, 0.16, 0, 0, 0), scale: 1 }),
  });

  const SWEEP_SWING = {
    style: 'sweep',
    neutral: { ...STYLE_NEUTRAL_POSE.sweep, secondaryGrip: GRIP_OFF, dualWield: DUAL },
    windup: { ...pose(0, 0, 0.16, 0, 0, -126.05), secondaryGrip: GRIP_ON, dualWield: DUAL },
    strike: { ...pose(0, 0, 0.16, 0, 0, 121.49), secondaryGrip: GRIP_ON, dualWield: DUAL },
  };
  const THRUST_SWING = {
    style: 'thrust',
    neutral: { ...STYLE_NEUTRAL_POSE.thrust, secondaryGrip: GRIP_OFF, dualWield: DUAL },
    windup: { ...pose(0, 0, -0.22, 10.31, 0, -45), secondaryGrip: GRIP_ON, dualWield: DUAL },
    strike: { ...pose(-0.23, 0, 0.32, 1, -45, 46), secondaryGrip: GRIP_ON, dualWield: DUAL },
  };

  // Visuals are keyed by the base technique, never the enabled or satisfied
  // conditions. Values are hand-relative in the shared pose space, not extra
  // arm/weapon offsets. Keep impact poses facing the same dependency-owned cone.
  // Each pair is [right, up, forward, pitch, yaw, body yaw, roll, sink %].
  function quick(label, editorId, windup, strike, path, form) {
    return { label, editorId, form, style: 'thrust',
      neutral: THRUST_SWING.neutral,
      windup: { ...pose(...windup), bodySink: windup[7], secondaryGrip: GRIP_ON, dualWield: DUAL },
      strike: { ...pose(...strike), bodySink: strike[7], secondaryGrip: GRIP_ON, dualWield: DUAL,
        ...(path ? { path } : {}) },
    };
  }
  const QUICK_ATTACKS = deepFreeze({
    // Small draw, straight snap through the opening.
    opportunistJab: quick('Opportunist Strike', 'quick_opportunist',
      [-.04,.015,-.12, 14,-10,-28,-7,5], [-.17,.035,0.32, 1,-26,30,0,4], 'body-clear', 'thrust'),
    // Low chamber and a rising hook into the opponent's balance.
    balanceBreaker: quick('Balance Breaker', 'quick_balanceBreaker',
      [-.14,0,.13, 39,-34,-21,-28,10], [-.09,.04,0.32, -22,5,29,22,6], 'calculated', 'sweep'),
    // Draw across the guard, then cut diagonally back toward center.
    crossStrike: quick('Cross Strike', 'quick_crossStrike',
      [0.23,.15,.12, -25,63,37,39,5], [-.18,0,.29, 37,-34,-34,-36,6], 'calculated', 'sweep'),
    // Raise it high and bring it down, visibly distinct from the low hook.
    groundingStrike: quick('Grounding Strike', 'quick_groundingStrike',
      [-.12,.37,-.13, -144,4,-15,-38,2], [-.12,.055,.32, 24,-20,22,-24,8], 'overhead', 'sweep'),
    // Set a compact brace. The straight shove releases out of a deep sink.
    momentumBreaker: quick('Momentum Breaker', 'quick_momentumBreaker',
      [-.18,.07,-.035, 0,-11,-8,76,13], [-.09,.08,.29, 6,-12,3,76,11], 'body-clear', 'thrust'),
    // Recoil into a high cross-guard, then answer with a sharp backhand.
    retaliator: quick('Retaliator', 'quick_retaliator',
      [.23,.24,.08, -45,48,32,63,9], [-.22,.11,.29, 6,-41,-34,-32,4], 'calculated', 'sweep'),
    // Wide low draw followed by a compact horizontal follow-through.
    reelingStrike: quick('Reeling Strike', 'quick_reelingStrike',
      [-0.23,0,.05, 9,-78,-47,-43,6], [.04,.085,.30, -1,29,44,31,6], 'calculated', 'sweep'),
    // Short high chamber into a close, nearly vertical hammering cut.
    crushingCorner: quick('Crushing Corner', 'quick_crushingCorner',
      [-.13,.31,.035, -107,-40,-20,-68,6], [-.19,0,.23, 46,-19,15,-63,13], 'overhead', 'sweep'),
    // Starts folded and guarded; visibly rises while cutting forward.
    bloodiedResolve: quick('Bloodied Resolve', 'quick_bloodiedResolve',
      [-.21,0,-.07, 62,-36,-34,-30,15], [-.06,.20,.29, -39,2,25,46,4], 'calculated', 'sweep'),
    // A shallow outward draw followed by a waist-level slicing stroke.
    exhaustCutter: quick('Exhaustion Strike', 'quick_exhaust',
      [-0.23,.065,.105, 4,-61,-32,52,5], [-.11,.025,.29, 4,18,20,-42,7], 'calculated', 'sweep'),
    // Tucked wrist, little body turn, then a lateral flick at extension.
    backstabFlick: quick('Blindside Strike', 'quick_backstab',
      [-.08,.115,-.055, -12,-25,-9,-49,5], [-0.23,.12,.30, -10,-45,14,44,3], 'calculated', 'sweep'),
    // Retract beside the body, then drive long and low with minimal rotation.
    mercySpike: quick('Mercy Strike', 'quick_mercy',
      [-.20,.13,-.22, 16,-14,-28,2,3], [-.12,0,0.32, 20,-16,35,2,10], 'body-clear', 'thrust'),
  });

  // Counterparts keep each technique's visual accent, but use the other
  // delivery. Sweeps carry the motion on the torso; straight strikes draw the
  // holder back before extending it, with the handle turning into the reach.
  // All positions are authored within the main-line melee keyframe envelope:
  // mirrored Pick-Shovel reach, Bronze Hoe height, and held Counter Shield reach.
  const QUICK_ALTERNATES = deepFreeze({
    opportunistJab: [[-.08,.02,.10, 9,-8,-45,-4,5], [-.02,.04,.20, 2,5,39,2,4], 'calculated'],
    balanceBreaker: [[-.12,0,-.15, 24,-7,-24,0,10], [-.11,.12,.28, -16,-24,27,5,6], 'body-clear'],
    crossStrike: [[.13,.14,-.16, -14,8,23,10,5], [-.16,.025,.29, 12,22,-25,-10,6], 'body-clear'],
    groundingStrike: [[-.11,.29,-.17, -43,-6,-22,-12,2], [-.11,.06,.30, 12,-19,21,-4,8], 'body-clear'],
    momentumBreaker: [[-.14,.055,.11, 4,-12,-42,72,13], [-.09,.08,.19, 8,11,36,70,11], 'calculated'],
    retaliator: [[.12,.19,-.13, -24,18,28,20,9], [-.17,.10,.31, 2,25,-28,-5,4], 'body-clear'],
    reelingStrike: [[-.19,.03,-.14, 10,-14,-28,-10,6], [.015,.08,.27, 0,-32,33,8,6], 'body-clear'],
    crushingCorner: [[-.14,.24,-.12, -31,-11,-16,-29,6], [-.17,.02,.25, 29,-13,16,-20,13], 'body-clear'],
    bloodiedResolve: [[-.18,.025,-.18, 29,-16,-24,-11,15], [-.06,.19,.29, -26,-22,24,14,4], 'body-clear'],
    exhaustCutter: [[-.16,.065,-.13, 8,-19,-22,10,5], [-.11,.025,.26, 4,-19,21,-6,7], 'body-clear'],
    backstabFlick: [[-.08,.115,-.14, -10,-15,-15,-12,5], [-.21,.12,.28, -7,-14,16,8,3], 'body-clear'],
    mercySpike: [[-.16,.08,.12, 12,-12,-52,2,3], [-.08,.02,.26, 22,10,47,-8,10], 'calculated'],
  });
  function alternateQuick(id, original) {
    const [windup, strike, path] = QUICK_ALTERNATES[id];
    return quick(original.label, original.editorId + '_alt', windup, strike, path,
      original.form === 'thrust' ? 'sweep' : 'thrust');
  }

  function deepFreeze(value) {
    if (value && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
    return value;
  }

  const TEMPLATES = deepFreeze({
    hatchet_swing: SWEEP_SWING,
    fishingspear_swing: SWEEP_SWING,
    fishingmace_swing: SWEEP_SWING,
    pickshovel_swing: THRUST_SWING,
    ...Object.fromEntries(Object.entries(QUICK_ATTACKS).flatMap(([id, template]) => [
      ['quick:' + id, template], ['quick:' + id + ':alt', alternateQuick(id, template)],
    ])),
  });

  function clone(value) { return JSON.parse(JSON.stringify(value)); }

  // A mutable copy of a template's three poses, with the editor's power rule
  // applied: power scales only a sweep's body turn (windup/strike bodyYaw).
  // Callers then pass power 1 to the swing visual so nothing rescales it.
  function poseFor(templateId, power = 1) {
    const template = TEMPLATES[templateId];
    if (!template) return null;
    const out = { neutral: clone(template.neutral), windup: clone(template.windup), strike: clone(template.strike) };
    const p = Number(power);
    if (template.style === 'sweep' && Number.isFinite(p) && p !== 1) {
      out.windup.bodyYaw *= p;
      out.strike.bodyYaw *= p;
    }
    return out;
  }

  function quickTemplateId(id, comboId) {
    const primary = QUICK_ATTACKS[id];
    if (!primary) return null;
    const form = comboId === 'pokeCombo' ? 'thrust' : comboId === 'swingCombo' ? 'sweep' : null;
    return 'quick:' + id + (form && form !== primary.form ? ':alt' : '');
  }

  window.AttackPoseTemplates = Object.freeze({ TEMPLATES, QUICK_ATTACKS, STYLE_NEUTRAL_POSE, poseFor, quickTemplateId, styleOf: id => TEMPLATES[id]?.style || null });
})();
