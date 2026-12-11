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
    // Small draw, straight snap through the opening.
    opportunistJab: quick('Opportunist Strike', 'quick_opportunist',
      [-.045,.015,-.15, 7,7,-7,-4,5], [-.07,.035,.29, -3,-7,7,0,4], 'body-clear', 'thrust'),
    // Low chamber and a rising hook into the opponent's balance.
    balanceBreaker: quick('Balance Breaker', 'quick_balanceBreaker',
      [-.09,0,.15, 25,3,-57,7,10], [-.065,.12,.18, -25,1,69,-8,6], 'calculated', 'sweep'),
    // Draw across the guard, then cut diagonally back toward center.
    crossStrike: quick('Cross Strike', 'quick_crossStrike',
      [-.08,.17,.13, -23,-4,-67,8,5], [-.075,.02,.19, 26,3,73,-6,6], 'calculated', 'sweep', -1),
    // Raise it high and bring it down, visibly distinct from the low hook.
    groundingStrike: quick('Grounding Strike', 'quick_groundingStrike',
      [-.09,.32,.13, -105,-10,-55,-12,2], [-.10,.035,.16, 56,6,62,7,8], 'overhead', 'sweep'),
    // Set a compact brace. The straight shove releases out of a deep sink.
    momentumBreaker: quick('Momentum Breaker', 'quick_momentumBreaker',
      [-.105,.065,-.12, 3,5,-5,14,13], [-.11,.075,.24, 4,-4,4,12,11], 'body-clear', 'thrust'),
    // Recoil into a high cross-guard, then answer with a sharp backhand.
    retaliator: quick('Retaliator', 'quick_retaliator',
      [-.08,.19,.14, -15,0,-63,-7,9], [-.09,.10,.18, 6,7,71,5,4], 'calculated', 'sweep', -1),
    // Wide low draw followed by a compact horizontal follow-through.
    reelingStrike: quick('Reeling Strike', 'quick_reelingStrike',
      [-.12,.045,.15, 9,4,-69,-8,6], [-.10,.085,.20, -4,6,83,-3,6], 'calculated', 'sweep'),
    // Short high chamber into a close, nearly vertical hammering cut.
    crushingCorner: quick('Crushing Corner', 'quick_crushingCorner',
      [-.13,.27,.105, -97,-8,-49,8,6], [-.115,.02,.17, 49,8,60,-10,13], 'overhead', 'sweep'),
    // Starts folded and guarded; visibly rises while cutting forward.
    bloodiedResolve: quick('Bloodied Resolve', 'quick_bloodiedResolve',
      [-.15,.02,.135, 36,4,-66,-9,15], [-.09,.19,.175, -32,4,72,11,4], 'calculated', 'sweep'),
    // A shallow outward draw followed by a waist-level slicing stroke.
    exhaustCutter: quick('Exhaustion Strike', 'quick_exhaust',
      [-.11,.07,.12, 7,2,-62,11,5], [-.105,.025,.17, 8,5,65,-7,7], 'calculated', 'sweep'),
    // Tucked wrist, little body turn, then a lateral flick at extension.
    backstabFlick: quick('Blindside Strike', 'quick_backstab',
      [-.075,.125,.125, -9,-6,-57,-5,5], [-.065,.115,.15, -5,7,54,11,3], 'calculated', 'sweep'),
    // Retract beside the body, then drive long and low with minimal rotation.
    mercySpike: quick('Mercy Strike', 'quick_mercy',
      [-.12,.06,-.22, 7,5,-5,0,3], [-.135,.025,.32, 11,-7,7,2,10], 'body-clear', 'thrust'),
  });

  // Counterparts keep each technique's visual accent, but use the other
  // delivery. Sweeps carry the motion on the torso; straight strikes draw the
  // holder back before extending it, with the handle turning into the reach.
  // All positions are authored within the main-line melee keyframe envelope:
  // mirrored Pick-Shovel reach, Bronze Hoe height, and held Counter Shield reach.
  const QUICK_ALTERNATES = deepFreeze({
    opportunistJab: [[-.07,.02,.13, 4,-3,-49,-5,5], [-.07,.04,.19, -2,4,52,2,4], 'calculated'],
    balanceBreaker: [[-.10,.015,-.17, 15,8,-8,0,10], [-.10,.11,.28, -13,-7,8,4,6], 'body-clear'],
    crossStrike: [[-.075,.14,-.14, -12,-8,8,6,5], [-.11,.025,.28, 13,8,-8,-6,6], 'body-clear'],
    groundingStrike: [[-.08,.17,-.19, -15,7,-7,-9,2], [-.085,.04,.29, 14,-8,8,-3,8], 'body-clear'],
    momentumBreaker: [[-.08,.065,.12, 0,4,-56,12,13], [-.07,.085,.18, 5,-3,58,9,11], 'calculated'],
    retaliator: [[-.10,.14,-.15, -10,-11,11,10,9], [-.115,.095,.30, 5,9,-9,-3,4], 'body-clear'],
    reelingStrike: [[-.13,.04,-.18, 7,11,-11,-5,6], [-.10,.08,.30, -5,-9,9,4,6], 'body-clear'],
    crushingCorner: [[-.14,.14,-.105, -13,6,-6,-8,6], [-.15,.035,.23, 21,-6,6,-15,13], 'body-clear'],
    bloodiedResolve: [[-.16,.025,-.19, 18,9,-9,-7,15], [-.12,.16,.28, -18,-8,8,8,4], 'body-clear'],
    exhaustCutter: [[-.11,.075,-.145, 10,8,-8,6,5], [-.11,.025,.25, 9,-6,6,-4,7], 'body-clear'],
    backstabFlick: [[-.09,.115,-.15, -6,9,-9,-10,5], [-.095,.115,.27, -4,-7,7,8,3], 'body-clear'],
    mercySpike: [[-.12,.065,.15, 9,-4,-64,3,3], [-.09,.025,.21, 16,6,75,-7,10], 'calculated'],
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
