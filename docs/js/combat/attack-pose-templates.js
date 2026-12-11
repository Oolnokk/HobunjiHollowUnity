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

  // Hatchet art places its head at the bottom and cutting edge to the right
  // of the handle. The standard sweep basis makes that edge face the turn.
  // Backhands reflect the whole holder via dirSign, exactly like the combo.
  // Visuals are keyed by the base technique, never the enabled or satisfied
  // conditions. Values are hand-relative in the shared pose space, not extra
  // arm/weapon offsets. Keep impact poses facing the same dependency-owned cone.
  // Each pair is [right, up, forward, pitch, yaw, body yaw, roll, sink %].
  function quick(label, editorId, windup, strike, path, form, dirSign = 1) {
    return { label, editorId, form, style: form, dirSign,
      neutral: form === 'sweep' ? SWEEP_SWING.neutral : THRUST_SWING.neutral,
      windup: { ...pose(...windup), bodySink: windup[7], secondaryGrip: GRIP_ON, dualWield: DUAL },
      strike: { ...pose(...strike), bodySink: strike[7], secondaryGrip: GRIP_ON, dualWield: DUAL,
        ...(path ? { path } : {}) },
    };
  }
  const QUICK_ATTACKS = deepFreeze({
    // A small, direct snap into the opening left by a missed attack.
    opportunistJab: quick('Opportunist Strike', 'quick_opportunist',
      [-0.035, 0.09, -0.1, 4, 4, -4, -2, 3], [-0.045, 0.09, 0.23, 0, -4, 4, 0, 3], 'body-clear', 'thrust'),
    // Drop the body and cut down toward the unsteady target's footing.
    balanceBreaker: quick('Balance Breaker', 'quick_balanceBreaker',
      [-0.09, 0.08, 0.14, 3, 2, -61, 4, 8], [-0.075, 0, 0.19, 28, 0, 65, -4, 15], 'calculated', 'sweep'),
    // An oblique backhand joins another combatant's hit from a different line.
    crossStrike: quick('Cross Strike', 'quick_crossStrike',
      [-0.13, 0.21, 0.13, -22, -3, -75, 5, 4], [-0.065, 0.065, 0.19, 17, 3, 82, -5, 6], 'calculated', 'sweep', -1),
    // Lift through a high target: a rider or an enemy already in the air.
    groundingStrike: quick('Grounding Strike', 'quick_groundingStrike',
      [-0.09, 0.035, 0.14, 18, 1, -61, 3, 9], [-0.07, 0.31, 0.19, -34, 1, 63, -3, 2], 'calculated', 'sweep'),
    // Brace low and intercept an approaching enemy without chasing the blow.
    momentumBreaker: quick('Momentum Breaker', 'quick_momentumBreaker',
      [-0.12, 0.085, -0.1, 2, 3, -3, 8, 15], [-0.12, 0.09, 0.23, 0, -3, 3, 8, 15], 'body-clear', 'thrust'),
    // Recoil into a raised cross-guard, then answer the recent hit with a backhand.
    retaliator: quick('Retaliator', 'quick_retaliator',
      [-0.13, 0.25, 0.12, -26, 1, -58, -8, 10], [-0.08, 0.13, 0.19, 2, 2, 62, 2, 5], 'calculated', 'sweep', -1),
    // Follow the moving, staggered target through a long waist-level arc.
    reelingStrike: quick('Reeling Strike', 'quick_reelingStrike',
      [-0.14, 0.075, 0.18, 5, 3, -83, -3, 5], [-0.085, 0.085, 0.25, 3, 0, 99, 1, 5], 'calculated', 'sweep'),
    // Short, downward compression against a target stopped by an obstacle.
    crushingCorner: quick('Crushing Corner', 'quick_crushingCorner',
      [-0.11, 0.28, 0.12, -65, -4, -51, 4, 5], [-0.13, 0.025, 0.17, 39, 2, 55, -3, 14], 'overhead', 'sweep'),
    // Rise from a deep wounded crouch into a desperate, committed strike.
    bloodiedResolve: quick('Bloodied Resolve', 'quick_bloodiedResolve',
      [-0.15, 0.015, 0.14, 32, 2, -87, -5, 15], [-0.09, 0.22, 0.19, -25, 1, 93, 4, 2], 'calculated', 'sweep'),
    // Exploit an empty guard with a deliberate descending strike through center.
    exhaustCutter: quick('Exhaustion Strike', 'quick_exhaust',
      [-0.1, 0.21, 0.13, -12, 2, -60, 3, 4], [-0.1, 0.075, 0.2, 15, 1, 62, -3, 9], 'calculated', 'sweep'),
    // Cover the broad blindside with a lateral cut or a long, angled-in thrust.
    backstabFlick: quick('Blindside Strike', 'quick_backstab',
      [-0.16, 0.1, 0.16, 0, -4, -96, -3, 4], [-0.08, 0.12, 0.24, 0, 4, 108, 3, 4], 'calculated', 'sweep'),
    // A precise finishing drive with maximum reach, aimed at the body rather than the feet.
    mercySpike: quick('Mercy Strike', 'quick_mercy',
      [-0.1, 0.105, -0.22, 3, 5, -5, 0, 4], [-0.1, 0.105, 0.32, -1, -5, 5, 0, 7], 'body-clear', 'thrust'),
  });

  // Counterparts keep each technique's visual accent, but use the other
  // delivery. Sweeps carry the motion on the torso; straight strikes draw the
  // holder back before extending it, with the handle turning into the reach.
  // All positions are authored within the main-line melee keyframe envelope:
  // mirrored Pick-Shovel reach, Bronze Hoe height, and held Counter Shield reach.
  const QUICK_ALTERNATES = deepFreeze({
    opportunistJab: [[-0.035, 0.09, 0.145, 2, 0, -49, 0, 3], [-0.045, 0.09, 0.19, 0, 2, 53, 0, 3], 'calculated'],
    balanceBreaker: [[-0.1, 0.08, -0.16, 5, 7, -7, 0, 8], [-0.1, 0, 0.27, 26, -7, 7, 2, 15], 'body-clear'],
    crossStrike: [[-0.12, 0.18, -0.15, -12, -9, 9, 4, 4], [-0.085, 0.06, 0.3, 12, 8, -8, -4, 6], 'body-clear'],
    groundingStrike: [[-0.09, 0.055, -0.17, 12, 6, -6, 0, 9], [-0.08, 0.3, 0.29, -32, -6, 6, 0, 2], 'body-clear'],
    momentumBreaker: [[-0.1, 0.085, 0.15, 3, 2, -50, 5, 15], [-0.1, 0.09, 0.22, 1, 0, 55, 3, 15], 'calculated'],
    retaliator: [[-0.13, 0.24, -0.14, -18, -9, 9, 6, 10], [-0.1, 0.13, 0.29, 0, 7, -7, -2, 5], 'body-clear'],
    reelingStrike: [[-0.14, 0.075, -0.19, 4, 9, -9, -3, 5], [-0.105, 0.085, 0.31, 2, -9, 9, 1, 5], 'body-clear'],
    crushingCorner: [[-0.14, 0.24, -0.12, -15, 5, -5, -3, 5], [-0.15, 0.045, 0.22, 28, -5, 5, -4, 14], 'body-clear'],
    bloodiedResolve: [[-0.16, 0.015, -0.2, 17, 9, -9, -5, 15], [-0.12, 0.22, 0.3, -22, -9, 9, 4, 2], 'body-clear'],
    exhaustCutter: [[-0.11, 0.2, -0.16, -8, 6, -6, 2, 4], [-0.11, 0.075, 0.27, 13, -6, 6, -2, 9], 'body-clear'],
    backstabFlick: [[-0.15, 0.105, -0.19, 1, 11, -11, -3, 4], [-0.115, 0.12, 0.31, -2, -10, 10, 3, 4], 'body-clear'],
    mercySpike: [[-0.095, 0.105, 0.23, 3, -1, -50, 1, 4], [-0.095, 0.105, 0.31, -1, 1, 54, 0, 7], 'calculated'],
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
    if (template.form) { out.style = template.form; out.dirSign = template.dirSign; }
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
