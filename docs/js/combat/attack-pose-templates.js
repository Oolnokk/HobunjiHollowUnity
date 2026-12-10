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

  // Visuals are keyed by the base technique, never by satisfied conditions.
  // The held sprite is already flat in the holder's XZ plane (its fixed -90°
  // X rotation is not a pose angle). Like the authored Pick-Shovel thrust,
  // counter-yaw the tool at impact against the body's turn so it points down
  // the strike line. Sweeps mostly turn the body like the authored Hatchet;
  // overhead cuts retain the Bronze Hoe's roughly -90° roll (edge-on chop).
  //
  // Rows: [right, up, forward, pitch, yaw/impact heading, body yaw, roll, sink %].
  // Windup yaw is holder-local; the strike heading is after the body turn.
  function quick(label, editorId, windup, strike, path) {
    const [x, y, z, pitch, heading, bodyYaw, roll, sink] = strike;
    return { label, editorId, style: 'thrust',
      neutral: THRUST_SWING.neutral,
      windup: { ...pose(...windup), bodySink: windup[7], secondaryGrip: GRIP_ON, dualWield: DUAL },
      strike: { ...pose(x, y, z, pitch, heading - bodyYaw, bodyYaw, roll), bodySink: sink,
        secondaryGrip: GRIP_ON, dualWield: DUAL, ...(path ? { path } : {}) },
    };
  }
  const QUICK_ATTACKS = deepFreeze({
    // Small draw, straight snap through the opening.
    opportunistJab: quick('Opportunist Jab', 'quick_opportunist',
      [-.04,.015,-.12, 10,-4,-28,0,5], [-.17,.035,.34, 1,1,30,0,4], 'body-clear'),
    // Low chamber and a rising hook into the opponent's balance.
    balanceBreaker: quick('Balance Breaker', 'quick_balanceBreaker',
      [-.14,-.16,.13, 32,-20,-21,-10,10], [-.09,.04,.34, -21,7,29,10,6], 'calculated'),
    // Draw across the guard, then cut diagonally back toward center.
    crossStrike: quick('Cross Strike', 'quick_crossStrike',
      [.30,.15,.12, -22,12,42,15,5], [-.18,-.04,.29, 23,-8,-34,-18,6], 'calculated'),
    // Broad overhead chop with the authored Bronze Hoe edge alignment.
    groundingStrike: quick('Grounding Strike', 'quick_groundingStrike',
      [-.12,.37,-.13, -165,13,-29,-112,2], [-.12,.055,.32, 13,1,29,-91,8], 'overhead'),
    // Brace without rolling the weapon sideways, then shove straight ahead.
    momentumBreaker: quick('Momentum Breaker', 'quick_momentumBreaker',
      [-.18,.07,-.035, 9,8,-8,8,13], [-.09,.08,.29, 1,0,3,8,11], 'body-clear'),
    // Recoil into a high cross-guard, then answer with a backhand.
    retaliator: quick('Retaliator', 'quick_retaliator',
      [.23,.24,.08, -36,25,32,26,9], [-.22,.11,.29, 6,-4,-34,-12,4], 'calculated'),
    // Wide low draw; the torso carries most of the flat sweep.
    reelingStrike: quick('Reeling Strike', 'quick_reelingStrike',
      [-.27,-.035,.05, 0,0,-60,-6,6], [.04,.085,.30, -1,9,44,7,6], 'calculated'),
    // Shorter overhead stroke with the same cutting-edge orientation.
    crushingCorner: quick('Crushing Corner', 'quick_crushingCorner',
      [-.13,.31,.035, -130,10,-20,-104,6], [-.19,-.055,.23, 26,-2,15,-89,13], 'overhead'),
    // Starts folded and guarded; visibly rises while cutting forward.
    bloodiedResolve: quick('Bloodied Resolve', 'quick_bloodiedResolve',
      [-.21,-.14,-.07, 43,-24,-34,-22,15], [-.06,.20,.29, -24,-3,25,16,4], 'calculated'),
    // A shallow outward draw followed by a waist-level slicing stroke.
    exhaustCutter: quick('Exhaust Cutter', 'quick_exhaust',
      [-.29,.065,.105, 4,-38,-32,8,5], [-.11,.025,.29, 4,3,20,-6,7], 'calculated'),
    // Tucked wrist, little body turn, then a lateral flick at extension.
    backstabFlick: quick('Backstab Flick', 'quick_backstab',
      [-.08,.115,-.055, 14,-22,-9,-16,5], [-.24,.12,.30, -7,-9,14,11,3], 'calculated'),
    // Retract beside the body, then drive long and low with minimal rotation.
    mercySpike: quick('Mercy Spike', 'quick_mercy',
      [-.20,.13,-.22, 12,-14,-28,0,3], [-.12,-.08,.43, 16,0,35,0,10], 'body-clear'),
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
