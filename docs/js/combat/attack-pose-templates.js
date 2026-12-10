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
  function quick(label, editorId, windup, strike, path) {
    return { label, editorId, style: 'thrust',
      neutral: THRUST_SWING.neutral,
      windup: { ...pose(...windup), bodySink: windup[7], secondaryGrip: GRIP_ON, dualWield: DUAL },
      strike: { ...pose(...strike), bodySink: strike[7], secondaryGrip: GRIP_ON, dualWield: DUAL,
        ...(path ? { path } : {}) },
    };
  }
  const QUICK_ATTACKS = deepFreeze({
    // Small draw, straight snap through the opening.
    opportunistJab: quick('Opportunist Jab', 'quick_opportunist',
      [-.04,.015,-.12, 14,-10,-28,-7,5], [-.17,.035,.34, 1,-26,30,0,4], 'body-clear'),
    // Low chamber and a rising hook into the opponent's balance.
    balanceBreaker: quick('Balance Breaker', 'quick_balanceBreaker',
      [-.14,-.16,.13, 39,-34,-21,-28,10], [-.09,.04,.34, -22,5,29,22,6], 'calculated'),
    // Draw across the guard, then cut diagonally back toward center.
    crossStrike: quick('Cross Strike', 'quick_crossStrike',
      [.30,.15,.12, -25,63,37,39,5], [-.18,-.04,.29, 37,-34,-34,-36,6], 'calculated'),
    // Raise it high and bring it down, visibly distinct from the low hook.
    groundingStrike: quick('Grounding Strike', 'quick_groundingStrike',
      [-.12,.37,-.13, -144,4,-15,-38,2], [-.12,.055,.32, 24,-20,22,-24,8], 'overhead'),
    // Set a compact brace. The straight shove releases out of a deep sink.
    momentumBreaker: quick('Momentum Breaker', 'quick_momentumBreaker',
      [-.18,.07,-.035, 0,-11,-8,76,13], [-.09,.08,.29, 6,-12,3,76,11], 'body-clear'),
    // Recoil into a high cross-guard, then answer with a sharp backhand.
    retaliator: quick('Retaliator', 'quick_retaliator',
      [.23,.24,.08, -45,48,32,63,9], [-.22,.11,.29, 6,-41,-34,-32,4], 'calculated'),
    // Wide low draw followed by a compact horizontal follow-through.
    reelingStrike: quick('Reeling Strike', 'quick_reelingStrike',
      [-.27,-.035,.05, 9,-78,-47,-43,6], [.04,.085,.30, -1,29,44,31,6], 'calculated'),
    // Short high chamber into a close, nearly vertical hammering cut.
    crushingCorner: quick('Crushing Corner', 'quick_crushingCorner',
      [-.13,.31,.035, -107,-40,-20,-68,6], [-.19,-.055,.23, 46,-19,15,-63,13], 'overhead'),
    // Starts folded and guarded; visibly rises while cutting forward.
    bloodiedResolve: quick('Bloodied Resolve', 'quick_bloodiedResolve',
      [-.21,-.14,-.07, 62,-36,-34,-30,15], [-.06,.20,.29, -39,2,25,46,4], 'calculated'),
    // A shallow outward draw followed by a waist-level slicing stroke.
    exhaustCutter: quick('Exhaust Cutter', 'quick_exhaust',
      [-.29,.065,.105, 4,-61,-32,52,5], [-.11,.025,.29, 4,18,20,-42,7], 'calculated'),
    // Tucked wrist, little body turn, then a lateral flick at extension.
    backstabFlick: quick('Backstab Flick', 'quick_backstab',
      [-.08,.115,-.055, -12,-25,-9,-49,5], [-.24,.12,.30, -10,-45,14,44,3], 'calculated'),
    // Retract beside the body, then drive long and low with minimal rotation.
    mercySpike: quick('Mercy Spike', 'quick_mercy',
      [-.20,.13,-.22, 16,-14,-28,2,3], [-.12,-.08,.43, 20,-16,35,2,10], 'body-clear'),
  });

  function deepFreeze(value) {
    if (value && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
    return value;
  }

  const TEMPLATES = deepFreeze({
    hatchet_swing: SWEEP_SWING,
    fishingspear_swing: SWEEP_SWING,
    fishingmace_swing: SWEEP_SWING,
    pickshovel_swing: THRUST_SWING,
    ...Object.fromEntries(Object.entries(QUICK_ATTACKS).map(([id, template]) => ['quick:' + id, template])),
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

  window.AttackPoseTemplates = Object.freeze({ TEMPLATES, QUICK_ATTACKS, STYLE_NEUTRAL_POSE, poseFor, styleOf: id => TEMPLATES[id]?.style || null });
})();
