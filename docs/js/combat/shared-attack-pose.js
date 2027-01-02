// Shared attack-pose math: the ONE place that turns an authored attack pose
// (Neutral / Windup / Strike channels from the attack-animation editor, or the
// legacy procedural thrust / chop / sweep arcs) into this frame's tool and body
// channels. Every humanoid that swings a weapon reads from here:
//   - the player           (game.js updateToolMesh, weapon-tool-stances.js)
//   - every BanditCombat humanoid -- bandits, ghouls, skeletons, minions,
//     liches, Porakaneki, ... (combat-bandit.js updateBanditToolMesh,
//     enemy-weapon-stances.js)
// so editing a pose formula, a style's rest pose, the mirroring rule, the
// legacy arc numbers or how a Light/Heavy stance is baked into an attack
// changes the player and every enemy at once. Authored pose DATA was already
// shared (attack-pose-templates.js); this module shares the code that plays it.
//
// What stays per-actor on purpose: WHERE the sampled channels are placed (the
// player's hand anchor, reticle orbit and species scaling vs. an enemy's own
// avatar anchor) and the swing CLOCK (the player's long eased return tail vs. an
// enemy's staged action that holds its strike pose). Callers pass that clock in
// as wf/sf/hf; an enemy simply uses sf = wf and hf = 1.
//
// Everything on the per-frame path (fourPhaseLerp, sequencedPoseLerp,
// samplePose, sampleLegacyThrust) is allocation-free: it writes into a caller
// owned sample object and module scratch, so N enemies swinging at once cost N
// small loops and no garbage (see AGENTS.md "Per-frame waste").
(() => {
  'use strict';
  if (window.SharedAttackPose) return;

  const POSE_KEYS = Object.freeze(['x', 'y', 'z', 'pitch', 'yaw', 'bodyYaw', 'roll']);
  // Body sink: how far the whole body (portrait, hands, tool) sits below standing, as a PERCENT of the avatar's total height. It is a
  // pose channel (authored per Neutral/Windup/Strike, lerped like the rest) but deliberately NOT in POSE_KEYS: that list is the 7-channel
  // schema the stance matching/baking code compares, and a missing bodySink simply inherits the Neutral's. Not mirrored by Backhand.
  const SINK_KEY = 'bodySink';
  const MAX_BODY_SINK_PCT = 25;
  const CHANNELS = Object.freeze([...POSE_KEYS, 'scale', SINK_KEY]); // Merged for the per-frame sample; scale is the static holder scale, never lerped.
  // Mirroring across the character's midline (Backhand, dirSign -1) negates the
  // left/right-handed channels and leaves y, z and pitch alone -- the attack
  // editor's flipPose() convention.
  const MIRRORED_POSE_KEYS = Object.freeze({ x: true, yaw: true, bodyYaw: true, roll: true });
  const RAD_TO_DEG = 180 / Math.PI;
  const DEG_TO_RAD = Math.PI / 180; // Identical to THREE.MathUtils.DEG2RAD, so sampled radians match what the callers used to compute.

  function deepFreeze(value) {
    if (value && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
    return value;
  }

  // Offline Heavy stance used by runtime and both editor entry paths. Keep the
  // committed JSON in sync; its values come from the author's grip-percent export.
  const HEAVY_IDLE_STANCE = deepFreeze({"x":-0.1160092339655024,"y":0.22071249523860237,"z":-0.02479959374124781,"pitch":-23,"yaw":104,"roll":89,"bodyYaw":-15,"scale":1,"headRelative":false,"shoulderRested":true,"shoulderLeadDeg":5,"shoulderPivotPercent":75,"flailLengthScale":1,"shoulderAim":{"grip":true,"palmNormal":true},"secondaryGrip":{"enabled":false,"percent":50,"primaryPercent":50},"dualWield":{"enabled":false}});
  const PREVIOUS_HEAVY_IDLE = Object.freeze({ x: -0.03, y: 0.27, z: 0.02, pitch: -23, yaw: 104, bodyYaw: -15, roll: 89 }); // Recognizes the pre-export transform in saved drafts.
  function migrateHeavyIdle(raw, fallback = HEAVY_IDLE_STANCE) {
    if (!raw || !POSE_KEYS.every(key => Number.isFinite(raw[key]) && Math.abs(raw[key] - PREVIOUS_HEAVY_IDLE[key]) < 1e-9)) return raw;
    // Upgrade the obsolete transform, not independently authored shoulder,
    // flail or other metadata. Never modify a customized transform.
    const migrated = { ...fallback, ...raw }; // New default metadata fills only missing values.
    for (const key of POSE_KEYS) migrated[key] = fallback[key];
    return migrated;
  }

  // Each tool style's natural at-rest pose (degrees for angle channels). Also the
  // fallback neutral for any channel a pose's own `neutral` leaves out. Must stay
  // in sync with the attack-animation editor's STYLE_NEUTRAL_POSE
  // (docs/tools/attack-animation-editor/index.html).
  const STYLE_NEUTRAL_POSE = deepFreeze({
    thrust: { x: 0,    y: 0,    z: 0,    pitch: 10.31, yaw: 0,   roll: 0,   bodyYaw: 0,   scale: 1 },
    sweep:  { x: 0,    y: 0,    z: 0.16, pitch: 0,     yaw: 0,   roll: 0,   bodyYaw: 0,   scale: 1 },
    chop:   { x: 0.03, y: 0.37, z: -0.01, pitch: -155, yaw: -79, roll: -82, bodyYaw: 2,   scale: 1 },
    ranged: { x: 0.23, y: 0.08, z: 0.14, pitch: 16,    yaw: 65,  roll: 11,  bodyYaw: -52, scale: 1.77 },
  });

  // The stance baker's fallback source neutral is melee-only (thrust / sweep / chop); any other style falls back to
  // thrust, exactly as the player's WeaponToolStances always did.
  const MELEE_STYLE_NEUTRAL = Object.freeze({ thrust: STYLE_NEUTRAL_POSE.thrust, sweep: STYLE_NEUTRAL_POSE.sweep, chop: STYLE_NEUTRAL_POSE.chop });

  // The legacy procedural arcs, written once. game.js's tool branches, the
  // enemy renderer and the Light/Heavy stance bakers all read these numbers.
  const LEGACY_THRUST = deepFreeze({
    windupBackCombat: -0.40, windupBackTool: -0.22, // Combat jabs pull back farther so the windup reads as a tell.
    strikeForward: 0.32, strikeLateral: -0.23,
    restPitchDeg: 10.31, strikePitchDeg: 1,
    strikeYawDeg: -45, windupBodyYawDeg: -45, strikeBodyYawDeg: 46,
  });
  const LEGACY_SWEEP = deepFreeze({ windupRad: -2.20, strikeRad: 2.12, z: 0.16 }); // The editor's "Hatchet - Swing (sweep)" preset: -126.05deg / 121.49deg.
  const LEGACY_CHOP_POSE = deepFreeze({
    neutral: { x: 0.03,  y: 0.37, z: -0.01, pitch: -155, yaw: -79, bodyYaw: 2,   roll: -82 },
    windup:  { x: -0.18, y: 0.41, z: -0.15, pitch: -165, yaw: 13,  bodyYaw: -29, roll: -112 },
    strike:  { x: 0,     y: 0,    z: 0.12,  pitch: 13,   yaw: -28, bodyYaw: 29,  roll: -91 },
  });

  const OVERHEAD_STRIKE_ARC = 'overhead';
  const CALCULATED_STRIKE_ARC = 'calculated';
  const BODY_CLEAR_STRIKE_PATH = 'body-clear';
  const isStrikePath = path => path === CALCULATED_STRIKE_ARC || path === BODY_CLEAR_STRIKE_PATH || path === OVERHEAD_STRIKE_ARC;
  // One opt-in prototype. Preserve legacy chop for every other tool and attack.
  const BRONZE_HOE_CHOP_POSE = deepFreeze({
    ...LEGACY_CHOP_POSE, strike: { ...LEGACY_CHOP_POSE.strike, path: OVERHEAD_STRIKE_ARC },
  });

  // ── Timeline interpolation ─────────────────────────────────────────

  // Four-phase neutral -> windup -> strike -> hold -> neutral interpolation,
  // shared by every pose channel. Mirrors the attack-animation editor's
  // poseAt()/lerpPose(). The hold phase (sf -> hf) dwells exactly at the strike
  // value before easing back, so an impact reads as a clean hit. A caller with
  // no return tail (an enemy's staged action) passes sf = wf and hf = 1: the
  // windup rises, then the strike value holds for the rest of the action.
  function fourPhaseLerp(progress, wf, sf, hf, windupV, strikeV, neutralV = 0, returnNeutralV = neutralV) {
    if (progress <= wf) return neutralV + (windupV - neutralV) * (progress / Math.max(0.0001, wf));
    if (progress <= sf) return windupV + (strikeV - windupV) * ((progress - wf) / (sf - wf));
    if (progress <= hf) return strikeV;
    return strikeV + (returnNeutralV - strikeV) * ((progress - hf) / (1.0 - hf));
  }

  // Ranged sequences reuse the same endpoints on a different timeline: 'load'
  // winds up then returns, 'fire' strikes then returns, anything else is the
  // ordinary four-phase attack.
  function sequencedPoseLerp(sequence, progress, wf, sf, hf, windupV, strikeV, neutralV = 0, returnNeutralV = neutralV) {
    if (sequence === 'load') {
      if (progress <= wf) return neutralV + (windupV - neutralV) * (progress / Math.max(0.0001, wf));
      return windupV + (returnNeutralV - windupV) * ((progress - wf) / Math.max(0.0001, 1 - wf));
    }
    if (sequence === 'fire') {
      if (progress <= sf) return neutralV + (strikeV - neutralV) * (progress / Math.max(0.0001, sf));
      if (progress <= hf) return strikeV;
      return strikeV + (returnNeutralV - strikeV) * ((progress - hf) / Math.max(0.0001, 1 - hf));
    }
    return fourPhaseLerp(progress, wf, sf, hf, windupV, strikeV, neutralV, returnNeutralV);
  }

  // An explicit overhead hint disambiguates the upper arc from an underhand
  // path: orientation and two endpoints alone cannot tell which was intended.
  // Y/Z are offsets from the body-relative tool anchor. Estimate the swing
  // radius in that plane and use the sagitta of the authored pitch turn as
  // the maximum lift. Add a smooth arch to the existing chord; its value and
  // slope vanish at both keyframes, preserving the authored phase boundaries.
  function strikeArcLift(path, sequence, progress, wf, sf, wy, wz, wp, sy, sz, sp) {
    if (path !== OVERHEAD_STRIKE_ARC || sequence !== 'attack' || !(progress > wf && progress < sf)) return 0;
    const angle = Math.min(180, Math.abs(sp - wp)) * DEG_TO_RAD;
    const radiusSq = Math.max(wy * wy + wz * wz, sy * sy + sz * sz);
    if (!(angle > 0) || !Number.isFinite(radiusSq)) return 0;
    const u = (progress - wf) / (sf - wf);
    const arch = 4 * u * (1 - u);
    return Math.sqrt(radiusSq) * (1 - Math.cos(angle * 0.5)) * arch * arch;
  }

  const _arcStartRotation = [0, 0, 0, 1], _arcEndRotation = [0, 0, 0, 1];
  function rotationYXZ(out, pitch, yaw, roll) {
    const p = pitch * DEG_TO_RAD * 0.5, y = yaw * DEG_TO_RAD * 0.5, r = roll * DEG_TO_RAD * 0.5;
    const sp = Math.sin(p), cp = Math.cos(p), sy = Math.sin(y), cy = Math.cos(y), sr = Math.sin(r), cr = Math.cos(r);
    out[0] = sp * cy * cr + cp * sy * sr; out[1] = cp * sy * cr - sp * cy * sr;
    out[2] = cp * cy * sr - sp * sy * cr; out[3] = cp * cy * cr + sp * sy * sr;
  }

  const TORSO_Y_RATIO = 2.5;
  function segmentRadiusSq(ax, ay, az, bx, by, bz) {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const lengthSq = dx * dx + dy * dy + dz * dz;
    const t = lengthSq > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy + az * dz) / lengthSq)) : 0;
    const x = ax + t * dx, y = ay + t * dy, z = az + t * dz;
    return x*x + y*y + z*z;
  }

  // Measure the whole segment in an ellipsoid centered on the actor, instead
  // of testing the height only at the horizontally closest point. Move around
  // its boundary in normalized torso space, preserving both exterior endpoints.
  function routePastBody(out, u, ax, ay, az, bx, by, bz, centerX, centerY, radius) {
    const aSq = ax*ax + ay*ay + az*az, bSq = bx*bx + by*by + bz*bz;
    const rSq = radius * radius;
    if (aSq < rSq || bSq < rSq || segmentRadiusSq(ax, ay, az, bx, by, bz) >= rSq) return false;
    const ra = Math.sqrt(aSq), rb = Math.sqrt(bSq);
    ax /= ra; ay /= ra; az /= ra;
    bx /= rb; by /= rb; bz /= rb;
    const dot = Math.max(-1, Math.min(1, ax*bx + ay*by + az*bz));
    let tx = bx - dot*ax, ty = by - dot*ay, tz = bz - dot*az;
    let tangentSq = tx*tx + ty*ty + tz*tz;
    if (tangentSq < 1e-16) {
      const side = centerX > 0 ? -1 : 1;
      // Antipodal endpoints do not identify a plane. Go toward the tool
      // side; if the endpoints already span that axis, go forward instead.
      if (Math.abs(ax) < 0.9) { tx = side*(1 - ax*ax); ty = -side*ax*ay; tz = -side*ax*az; }
      else { tx = -ax*az; ty = -ay*az; tz = 1 - az*az; }
      tangentSq = tx*tx + ty*ty + tz*tz;
    }
    const t = Math.acos(dot) * u;
    const reach = ra + (rb - ra) * u;
    const along = Math.cos(t) * reach, tangent = Math.sin(t) * reach / Math.sqrt(tangentSq);
    out.x = centerX + ax*along + tx*tangent;
    out.y = centerY + (ay*along + ty*tangent) * TORSO_Y_RATIO;
    out.z = az*along + tz*tangent;
    return true;
  }

  // The relative orientation supplies a rotation plane, not an authored
  // midpoint. Cross its axis with the reverse chord to get the signed
  // outward direction. Limit the bulge to a half-circle and keep the
  // authored timing, rotation, grip and impact pose unchanged.
  function applyStrikePath(out, path, sequence, progress, wf, sf,
    wx, wy, wz, wp, wyaw, wr, sx, sy, sz, sp, syaw, sr, centerX = 0, centerY = 0, radius = 0) {
    if (!isStrikePath(path) || sequence !== 'attack' || !(progress > wf && progress < sf)) return;
    if (path === OVERHEAD_STRIKE_ARC) {
      out.y += strikeArcLift(path, sequence, progress, wf, sf, wy, wz, wp, sy, sz, sp);
      return;
    }
    const u = (progress - wf) / (sf - wf);
    const hasBody = radius > 0 && Number.isFinite(radius) && Number.isFinite(centerX) && Number.isFinite(centerY);
    const ax = wx - centerX, ay = (wy - centerY) / TORSO_Y_RATIO;
    const bx = sx - centerX, by = (sy - centerY) / TORSO_Y_RATIO;
    if ((hasBody && routePastBody(out, u, ax, ay, wz, bx, by, sz, centerX, centerY, radius)) || path === BODY_CLEAR_STRIKE_PATH) return;
    const dx = wx - sx, dy = wy - sy, dz = wz - sz;
    const chordSq = dx * dx + dy * dy + dz * dz;
    if (!(chordSq > 1e-10) || !Number.isFinite(chordSq)) return;
    rotationYXZ(_arcStartRotation, wp, wyaw, wr);
    rotationYXZ(_arcEndRotation, sp, syaw, sr);
    const a = _arcStartRotation, b = _arcEndRotation;
    const dot = a[0]*b[0] + a[1]*b[1] + a[2]*b[2] + a[3]*b[3];
    const hemi = dot < 0 ? -1 : 1;
    const ox = hemi * (a[3]*b[0] - b[3]*a[0] + a[1]*b[2] - a[2]*b[1]);
    const oy = hemi * (a[3]*b[1] - b[3]*a[1] + a[2]*b[0] - a[0]*b[2]);
    const oz = hemi * (a[3]*b[2] - b[3]*a[2] + a[0]*b[1] - a[1]*b[0]);
    const nx = oy * dz - oz * dy, ny = oz * dx - ox * dz, nz = ox * dy - oy * dx;
    const nSq = nx*nx + ny*ny + nz*nz;
    if (!(nSq > 1e-12)) return; // A twist about the direction of travel needn't bend the trajectory.
    const halfCos = Math.min(1, Math.abs(dot));
    const arch = 4 * u * (1 - u);
    let peakAmp = Math.sqrt(chordSq / nSq) * (1 - halfCos) * 0.5;
    if (hasBody) {
      const nY = ny / TORSO_Y_RATIO;
      // If the bow can point toward the torso, limit its peak against the
      // straight chord's closest clearance. This is a conservative bound on
      // the entire curve, rather than a framewise shove that would kink it.
      if (Math.min(ax*nx + ay*nY + wz*nz, bx*nx + by*nY + sz*nz) < 0) {
        const clearance = Math.sqrt(segmentRadiusSq(ax, ay, wz, bx, by, sz)) - radius;
        peakAmp = Math.min(peakAmp, Math.max(0, clearance) / Math.sqrt(nx*nx + nY*nY + nz*nz));
      }
    }
    const amp = peakAmp * arch * arch;
    out.x += nx * amp; out.y += ny * amp; out.z += nz * amp;
  }

  // ── The swing clock ────────────────────────────────────────────────

  // Where the strike pose is held until before easing back: an ability's explicit holdS (real seconds), else a
  // proportional share of what is left. This is the player's rule (game.js updateToolMesh), shared with enemies.
  function holdFrac(sf, holdS, totalS) {
    return holdS > 0 ? Math.min(0.99, sf + holdS / totalS) : Math.min(0.99, sf + (1 - sf) * 0.3);
  }

  // The player's cosmetic swing timeline (game.js triggerWeaponSwingVisual), written once and shared with enemies so
  // an enemy's strike, hold and eased return last exactly as long as the player's for the same ability data.
  // durationS is windup + strike (+ the ability's own returnS); an ability that budgets no return of its own
  // (strikeFrac of 1) gets a proportional tail so it eases back instead of snapping. holdS is the post-strike pause,
  // added on top. Fills `out` { totalS, wf, sf, hf }; progress is elapsed / totalS.
  function swingTimeline(out, durationS, windupFrac, strikeFrac, holdS) {
    const returnTailS = strikeFrac < 0.999 ? 0 : Math.max(0.12, durationS * 0.35);
    const hold = Math.max(0, holdS || 0);
    const rawTotalS = durationS + returnTailS + hold;
    out.totalS = Math.max(0.05, rawTotalS);
    out.wf = windupFrac * durationS / rawTotalS;
    out.sf = strikeFrac * durationS / rawTotalS;
    out.hf = holdFrac(out.sf, hold, out.totalS);
    return out;
  }

  // ── Per-frame sampling (allocation-free) ───────────────────────────

  // One reusable result shape for samplePose / sampleLegacyThrust. x/y/z are the
  // hand-relative right / up / forward offsets; the *Rad fields are the tool's
  // own yaw / pitch / roll and the whole body's turn; scale is the holder scale;
  // mirrorBlend runs 1 -> -1 across a true midline flip (1 when the pose has no
  // mirror sequence) and multiplies the hand-attach X.
  function createSample() {
    return { x: 0, y: 0, z: 0, pitchRad: 0, yawRad: 0, rollRad: 0, bodyYawRad: 0, bodySink: 0, scale: 1, flailLengthScale: 1, mirrorBlend: 1, hasMirrorSequence: false };
  }

  const FLAIL_LENGTH_KEY = 'flailLengthScale'; // Pose-authored connector reach; the flail assembly alone consumes it, never ordinary weapons.
  function validFlailLength(value, fallback = 1) {
    const number = value == null ? NaN : Number(value);
    return Number.isFinite(number) ? Math.max(0.1, Math.min(3, number)) : fallback;
  }

  function flailLengthScaleAt(pose, progress, wf, sf, hf, sequence = 'attack', power = 1) {
    const neutral = validFlailLength(pose?.neutral?.[FLAIL_LENGTH_KEY]);
    const returning = validFlailLength(pose?.returnNeutral?.[FLAIL_LENGTH_KEY], neutral);
    const windup = validFlailLength(pose?.windup?.[FLAIL_LENGTH_KEY]); // Unset attack keyframes use natural reach, matching the editor's 1× slider.
    const strike = validFlailLength(pose?.strike?.[FLAIL_LENGTH_KEY]); // Neutral shortening remains a separate authorable pose value.
    const p = Number.isFinite(power) ? power : 1;
    return validFlailLength(sequencedPoseLerp(sequence, progress, wf, sf, hf,
      neutral + (windup - neutral) * p, neutral + (strike - neutral) * p, neutral, returning));
  }

  const _neutral = {}; // Scratch: pose.neutral merged over the style neutral.
  const _returnNeutral = {}; // Scratch: pose.returnNeutral merged over _neutral.
  function mergeChannels(target, base, over) {
    for (let i = 0; i < CHANNELS.length; i += 1) {
      const key = CHANNELS[i];
      const value = over ? over[key] : undefined;
      target[key] = value != null ? value : (base[key] ?? 0);
    }
  }

  function poseChannel(key, mirror, pose, progress, wf, sf, hf, sign, power, sequence) {
    const n = _neutral[key];
    const m = mirror ? sign : 1;
    // `power` scales every channel's deviation from its own neutral, so a
    // heavier-telegraphed finisher needs no bespoke formula per style.
    const windup = (n + ((pose.windup?.[key] ?? n) - n) * power) * m;
    const strike = (n + ((pose.strike?.[key] ?? n) - n) * power) * m;
    return sequencedPoseLerp(sequence, progress, wf, sf, hf, windup, strike, n * m, _returnNeutral[key] * m);
  }

  // Samples a full 7-channel authored pose at `progress` into `out`. `pose` is
  // { neutral?, windup?, strike?, returnNeutral?, neutralMirrorSign?,
  // returnNeutralMirrorSign? } (any missing channel falls back to the style
  // neutral); `sign` is the dirSign mirror (-1 = Backhand); `power` scales every
  // channel's deviation from its neutral; `sequence` is 'attack' | 'load' | 'fire'.
  function samplePose(out, pose, styleNeutral, progress, wf, sf, hf, sign = 1, power = 1, sequence = 'attack', bodyX = 0, bodyY = 0, bodyRadius = 0) {
    mergeChannels(_neutral, styleNeutral, pose.neutral);
    mergeChannels(_returnNeutral, _neutral, pose.returnNeutral);
    const scale = Number(_neutral.scale);
    out.headRelative = pose.headRelative === true || pose.neutral?.headRelative === true;
    out.posteriorRelative = pose.posteriorRelative === true || pose.neutral?.posteriorRelative === true; // Hip-anchored grip placement (species-pose-scaling.js projectGripPose).
    out.scale = Number.isFinite(scale) ? Math.max(0.1, scale) : 1;

    // The hand attachment is part of a true midline flip: it stays on the attack
    // side through impact, then crosses over during recovery.
    const hasMirrorSequence = pose.neutralMirrorSign != null || pose.returnNeutralMirrorSign != null;
    out.hasMirrorSequence = hasMirrorSequence;
    out.mirrorBlend = hasMirrorSequence
      ? sequencedPoseLerp(sequence, progress, wf, sf, hf, sign, sign, pose.neutralMirrorSign === -1 ? -1 : 1, pose.returnNeutralMirrorSign === -1 ? -1 : 1)
      : 1;

    out.x = poseChannel('x', true, pose, progress, wf, sf, hf, sign, power, sequence);
    out.y = poseChannel('y', false, pose, progress, wf, sf, hf, sign, power, sequence);
    out.z = poseChannel('z', false, pose, progress, wf, sf, hf, sign, power, sequence);
    if (styleNeutral !== STYLE_NEUTRAL_POSE.ranged && !out.headRelative && isStrikePath(pose.strike?.path) && sequence === 'attack' && progress > wf && progress < sf) {
      const w = pose.windup, s = pose.strike;
      const x = _neutral.x, y = _neutral.y, z = _neutral.z, p = _neutral.pitch, ya = _neutral.yaw, r = _neutral.roll;
      applyStrikePath(out, s.path, sequence, progress, wf, sf,
        (x + ((w?.x ?? x) - x) * power) * sign, y + ((w?.y ?? y) - y) * power, z + ((w?.z ?? z) - z) * power,
        p + ((w?.pitch ?? p) - p) * power, (ya + ((w?.yaw ?? ya) - ya) * power) * sign, (r + ((w?.roll ?? r) - r) * power) * sign,
        (x + ((s.x ?? x) - x) * power) * sign, y + ((s.y ?? y) - y) * power, z + ((s.z ?? z) - z) * power,
        p + ((s.pitch ?? p) - p) * power, (ya + ((s.yaw ?? ya) - ya) * power) * sign, (r + ((s.roll ?? r) - r) * power) * sign,
        bodyX * out.mirrorBlend, bodyY, bodyRadius);
    }
    out.pitchRad = poseChannel('pitch', false, pose, progress, wf, sf, hf, sign, power, sequence) * DEG_TO_RAD;
    out.yawRad = poseChannel('yaw', true, pose, progress, wf, sf, hf, sign, power, sequence) * DEG_TO_RAD;
    out.rollRad = poseChannel('roll', true, pose, progress, wf, sf, hf, sign, power, sequence) * DEG_TO_RAD;
    out.bodyYawRad = poseChannel('bodyYaw', true, pose, progress, wf, sf, hf, sign, power, sequence) * DEG_TO_RAD;
    out.bodySink = Math.max(0, poseChannel(SINK_KEY, false, pose, progress, wf, sf, hf, sign, power, sequence)); // Percent of avatar height; the swing's sunk-ness at this instant.
    out.flailLengthScale = flailLengthScaleAt(pose, progress, wf, sf, hf, sequence, power); // No mirroring: connector reach is the same in either hand.
    return out;
  }

  // The legacy thrust jab as the same channels samplePose produces. `windupBack`
  // defaults to the combat tell; ordinary tool jabs pass LEGACY_THRUST.windupBackTool.
  function sampleLegacyThrust(out, progress, wf, sf, hf, power = 1, windupBack = LEGACY_THRUST.windupBackCombat * power) {
    const T = LEGACY_THRUST;
    out.x = fourPhaseLerp(progress, wf, sf, hf, 0, T.strikeLateral * power); // lateral
    out.y = 0;
    out.z = fourPhaseLerp(progress, wf, sf, hf, windupBack, T.strikeForward * power); // jab forward/back
    // Pitch rests at its own windup value rather than 0 -- a thrust weapon sits
    // at this held-up tilt, drops to ~flat at the strike, then eases back.
    out.pitchRad = fourPhaseLerp(progress, wf, sf, hf, T.restPitchDeg * DEG_TO_RAD, T.strikePitchDeg * DEG_TO_RAD, T.restPitchDeg * DEG_TO_RAD);
    out.yawRad = fourPhaseLerp(progress, wf, sf, hf, 0, T.strikeYawDeg * DEG_TO_RAD * power);
    out.rollRad = 0;
    out.bodyYawRad = fourPhaseLerp(progress, wf, sf, hf, T.windupBodyYawDeg * DEG_TO_RAD * power, T.strikeBodyYawDeg * DEG_TO_RAD * power);
    out.bodySink = NaN; // Legacy arcs author no sink: consumers fall back to the stance's idle sink.
    out.scale = 1;
    out.flailLengthScale = 1;
    out.mirrorBlend = 1;
    out.hasMirrorSequence = false;
    out.headRelative = false;
    out.posteriorRelative = false;
    return out;
  }

  // The legacy sweep: only the whole body turns (windup -> strike -> hold -> back
  // to 0), the hand rides at LEGACY_SWEEP.z, and Backhand mirrors the hand attach
  // point itself -- reported through mirrorBlend, which callers multiply into the
  // hand-attach X exactly like a midline-flip pose. game.js updateToolMesh's
  // sweep branch is the reference.
  function sampleLegacySweep(out, progress, wf, sf, hf, sign = 1, power = 1) {
    const S = LEGACY_SWEEP;
    const dir = sign === -1 ? -1 : 1;
    out.x = 0;
    out.y = 0;
    out.z = S.z;
    out.pitchRad = 0;
    out.yawRad = 0;
    out.rollRad = 0;
    out.bodyYawRad = fourPhaseLerp(progress, wf, sf, hf, S.windupRad * power * dir, S.strikeRad * power * dir);
    out.bodySink = NaN;
    out.scale = 1;
    out.flailLengthScale = 1;
    out.mirrorBlend = dir;
    out.hasMirrorSequence = false;
    out.headRelative = false;
    out.posteriorRelative = false;
    return out;
  }

  // Any melee swing as the player's updateToolMesh plays it: an authored pose
  // (any style) through samplePose over the style's neutral, else the legacy
  // chop pose, sweep turn or thrust jab. Actors that draw a swing without the
  // player's tool-only branches (every BanditCombat humanoid) sample here.
  function sampleSwing(out, anim, pose, progress, wf, sf, hf, sign = 1, power = 1, sequence = 'attack', bodyX = 0, bodyY = 0, bodyRadius = 0) {
    if (pose) return samplePose(out, pose, STYLE_NEUTRAL_POSE[anim] || STYLE_NEUTRAL_POSE.thrust, progress, wf, sf, hf, sign, power, sequence, bodyX, bodyY, bodyRadius);
    if (anim === 'chop') return samplePose(out, LEGACY_CHOP_POSE, STYLE_NEUTRAL_POSE.chop, progress, wf, sf, hf, 1, power, 'attack');
    if (anim === 'sweep') return sampleLegacySweep(out, progress, wf, sf, hf, sign, power);
    return sampleLegacyThrust(out, progress, wf, sf, hf, power);
  }

  // ── Baking an attack against a replacement Neutral (Light/Heavy stances) ──
  //
  // WeaponToolStances (player) and EnemyWeaponStances (enemies) both replace an
  // attack's Neutral with the weapon's Light/Heavy idle stance while keeping the
  // attack's own Windup/Strike endpoints. These helpers are that shared policy.
  // They allocate, so callers run them once per swing (or memoize), not per frame.

  function normalizePose(raw, fallback) {
    const pose = {};
    for (const key of POSE_KEYS) {
      const value = Number(raw?.[key]);
      pose[key] = Number.isFinite(value) ? value : (Number(fallback?.[key]) || 0);
    }
    if (raw?.[FLAIL_LENGTH_KEY] != null || fallback?.[FLAIL_LENGTH_KEY] != null) {
      pose[FLAIL_LENGTH_KEY] = validFlailLength(raw?.[FLAIL_LENGTH_KEY], validFlailLength(fallback?.[FLAIL_LENGTH_KEY]));
    }
    return pose;
  }

  // The old procedural attack endpoints in the generic pose schema, so a legacy
  // thrust/chop/sweep can ride the real Neutral -> Windup -> Strike -> Neutral
  // cycle against a different Neutral. Thrust's pitch is intentionally NOT
  // power-scaled; reach, lateral offset, tool yaw and body yaw are.
  function legacyProceduralEndpoints(anim, power) {
    const p = Number.isFinite(Number(power)) ? Number(power) : 1;
    if (anim === 'chop') {
      const neutral = LEGACY_CHOP_POSE.neutral;
      const scaleFromNeutral = raw => {
        const out = {};
        for (const key of POSE_KEYS) out[key] = neutral[key] + (raw[key] - neutral[key]) * p;
        return out;
      };
      return { windup: scaleFromNeutral(LEGACY_CHOP_POSE.windup), strike: scaleFromNeutral(LEGACY_CHOP_POSE.strike) };
    }
    if (anim === 'sweep') {
      const S = LEGACY_SWEEP;
      return {
        windup: { x: 0, y: 0, z: S.z, pitch: 0, yaw: 0, bodyYaw: S.windupRad * RAD_TO_DEG * p, roll: 0 },
        strike: { x: 0, y: 0, z: S.z, pitch: 0, yaw: 0, bodyYaw: S.strikeRad * RAD_TO_DEG * p, roll: 0 },
      };
    }
    const T = LEGACY_THRUST;
    return {
      windup: { x: 0, y: 0, z: T.windupBackCombat * p, pitch: T.restPitchDeg, yaw: 0, bodyYaw: T.windupBodyYawDeg * p, roll: 0 },
      strike: { x: T.strikeLateral * p, y: 0, z: T.strikeForward * p, pitch: T.strikePitchDeg, yaw: T.strikeYawDeg * p, bodyYaw: T.strikeBodyYawDeg * p, roll: 0 },
    };
  }

  // One authored endpoint scaled from the pose's own source neutral by `power`.
  // Non-channel keys (hand grip / dual-wield flags) ride along untouched so an
  // enemy honors the same authored hand state the player does.
  function bakeAuthoredEndpoint(raw, sourceNeutral, power) {
    const out = { ...raw };
    for (const key of POSE_KEYS) {
      const rawValue = Number(raw?.[key]);
      const endpoint = Number.isFinite(rawValue) ? rawValue : sourceNeutral[key];
      out[key] = sourceNeutral[key] + (endpoint - sourceNeutral[key]) * power;
    }
    if (raw?.[FLAIL_LENGTH_KEY] != null) {
      const base = validFlailLength(sourceNeutral?.[FLAIL_LENGTH_KEY]);
      out[FLAIL_LENGTH_KEY] = validFlailLength(base + (validFlailLength(raw[FLAIL_LENGTH_KEY]) - base) * power);
    }
    return out;
  }

  // Legacy thrust/chop never used the combat dirSign; authored poses and sweeps do.
  function effectiveDirSign(anim, authoredPose, requestedSign) {
    const sign = requestedSign === -1 ? -1 : 1;
    return authoredPose || anim === 'sweep' ? sign : 1;
  }

  // The runtime mirrors x/yaw/roll/bodyYaw after interpolating whenever the sign
  // is -1. Convert a desired VISIBLE Neutral handedness back into the input pose
  // that produces it after that runtime mirror. Allocates a fresh pose.
  function neutralInputForSigns(targetNeutral, visibleSign, runtimeSign) {
    const out = {};
    for (const key of POSE_KEYS) {
      out[key] = MIRRORED_POSE_KEYS[key] ? targetNeutral[key] * visibleSign * runtimeSign : targetNeutral[key];
    }
    if (Number.isFinite(targetNeutral?.gripYPercent)) out.gripYPercent=targetNeutral.gripYPercent;
    if (targetNeutral?.[FLAIL_LENGTH_KEY] != null) out[FLAIL_LENGTH_KEY] = validFlailLength(targetNeutral[FLAIL_LENGTH_KEY]);
    return out;
  }

  // Windup/Strike endpoints for an attack: the authored pose's (power baked in
  // against its own source neutral) or the legacy procedural arc's, then the
  // shared melee spacing calibration. meleeSpacing:false skips the calibration.
  function bakeAttackEndpoints(anim, authoredPose, power, { meleeSpacing = true } = {}) {
    const p = Number.isFinite(Number(power)) ? Number(power) : 1;
    let windup;
    let strike;
    if (authoredPose) {
      const sourceNeutral = normalizePose(authoredPose.neutral, MELEE_STYLE_NEUTRAL[anim] || MELEE_STYLE_NEUTRAL.thrust);
      windup = bakeAuthoredEndpoint(authoredPose.windup, sourceNeutral, p);
      strike = bakeAuthoredEndpoint(authoredPose.strike, sourceNeutral, p);
    } else {
      ({ windup, strike } = legacyProceduralEndpoints(anim, p));
    }
    // Every offensive melee endpoint passes through one Mao'ao-space calibration
    // (melee-pose-spacing.js) after its power/pose math is baked.
    if (meleeSpacing && anim !== 'ranged' && window.MeleePoseSpacing?.adjustEndpoint) {
      windup = window.MeleePoseSpacing.adjustEndpoint(windup, 'windup');
      strike = window.MeleePoseSpacing.adjustEndpoint(strike, 'strike');
    }
    return { windup, strike };
  }

  // The pose the free hand holds when it carries an INVISIBLE copy of the weapon (a pose that is neither 2H nor Dual Wield; see hand-tool-grips.js
  // offhandIdle). Same channel frame as the idle stances. Deliberately separate from the Dual Wield offhand stance, which places a real, visible weapon.
  const IDLE_OFFHAND_POSE = deepFreeze({ x: 0, y: -0.12, z: 0.05, pitch: -90, yaw: -90, roll: 0 });

  // The weapon-stance idle sink in percent of height (proceduralFeet.stanceDrop.heightFraction): what a Light/Heavy stance sinks to at rest,
  // and the Neutral the player's baked swings ease out of and back into (weapon-tool-stances.js adds it to the baked Neutral). 0 when the feature is disabled.
  function idleBodySinkPct() {
    const c = window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar?.proceduralFeet?.stanceDrop || {};
    if (c.enabled === false) return 0;
    const fraction = Number(c.heightFraction);
    return (Number.isFinite(fraction) ? Math.max(0, Math.min(MAX_BODY_SINK_PCT / 100, fraction)) : 0.06) * 100;
  }

  // A whole attack against a weapon's Light/Heavy (or dual-wield main) stance: the baked Windup/Strike endpoints, the
  // replacement Neutral, and the Neutral the swing RETURNS to. Heavy weapons alternate: a swing finishes ready on the
  // opposite side, so a mirrored/backhand swing starts mirrored and returns to the regular idle while a regular swing
  // does the inverse; Light weapons keep their one-sided idle. Shared by the player (weapon-tool-stances.js, which
  // adds its hand-flag decoration) and every enemy (enemy-weapon-stances.js). Allocates: run once per swing.
  function bakeStanceSequence(anim, authoredPose, requestedSign, power, targetNeutral, { alternatesHeavyNeutral = false, meleeSpacing = true } = {}) {
    const effectiveSign = effectiveDirSign(anim, authoredPose, requestedSign);
    const startNeutralSign = alternatesHeavyNeutral ? effectiveSign : 1;
    const returnNeutralSign = alternatesHeavyNeutral ? -effectiveSign : 1;
    const { windup, strike } = bakeAttackEndpoints(anim, authoredPose, power, { meleeSpacing });
    if (targetNeutral?.[FLAIL_LENGTH_KEY] != null) {
      // A shortened idle connector grows to normal reach at unspecified attack endpoints.
      windup[FLAIL_LENGTH_KEY] = validFlailLength(windup[FLAIL_LENGTH_KEY]);
      strike[FLAIL_LENGTH_KEY] = validFlailLength(strike[FLAIL_LENGTH_KEY]);
    }
    return {
      effectiveSign, startNeutralSign, returnNeutralSign, windup, strike,
      neutral: neutralInputForSigns(targetNeutral, startNeutralSign, effectiveSign),
      returnNeutral: neutralInputForSigns(targetNeutral, returnNeutralSign, effectiveSign),
    };
  }

  // Resolves the visible head into world or actor-local space using caller-owned scratch.
  // Head-space offsets deliberately bypass the arm-length/orbit mapper.
  function headAnchor(out, avatar, localRoot = null) {
    const rig = avatar?.userData?.neckRig; // Live centroid and neck transform, shared by editor/player/NPCs.
    const pixelResolver = window.PNGPlaneAvatar?.resolveSkinnedPixelWorldPosition; // Canonical shader-parity path includes portrait flipping, head compensation and age offsets.
    const head = rig?.available && rig.headCentroidPx && pixelResolver?.(avatar, rig.headCentroidPx, out); // Uses caller-owned output so head-relative animation stays allocation-free.
    if (head) {
      if (head !== out) out.copy(head); // Compatibility with an older resolver that returns a separate vector.
    } else if (rig?.available && rig.headCentroidLocal && rig.neckLocal && rig.neckJoint) {
      out.set(rig.headCentroidLocal.x - rig.neckLocal.x,
        rig.headCentroidLocal.y - rig.neckLocal.y,
        (rig.headCentroidLocal.z || 0) - (rig.neckLocal.z || 0));
      const headJoint = rig.headScaleJoint || rig.neckJoint; // Fallback rigs still include their separate head scale/offset transform when present.
      headJoint.updateWorldMatrix(true, false);
      headJoint.localToWorld(out);
    } else if (avatar?.localToWorld) {
      out.set(0, (Number(avatar.userData?.portraitModelHeight) || 0.9) * 0.3, 0);
      avatar.updateWorldMatrix(true, false);
      avatar.localToWorld(out);
    } else return false;
    if (localRoot) {
      localRoot.updateWorldMatrix(true, false);
      localRoot.worldToLocal(out);
    }
    return true;
  }

  // ── Head attach frame ──────────────────────────────────────────────────────────────────────────
  // Head-anchored poses (blowgun, drink) hang off the portrait's species "mouth" point, not off the camera or a
  // body orbit: the head already takes its yaw/pitch from the camera, so the tool takes its rotation, position and
  // scale from the head alone. A tool's "aperture" (a point in its own holder space) is mated with the mouth and the
  // pose x/y/z/pitch/yaw/roll/scale are an offset in the head's frame.

  // Reference head size: the Mao'ao male head world scale every head-anchored pose was authored against.
  function referenceHeadScale() {
    const head = Number(window.HobunjiCharacterRigScale?.scaleFor?.('mao-ao', 'male')?.head);
    return head > 0 ? head : 0.726;
  }

  // Caller-owned scratch for headFrame/placeAtMouth, built once from the host's THREE so this module stays dependency-free.
  function createHeadFrame(THREE) {
    return {
      position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), scale: 1,
      _v: new THREE.Vector3(), _w: new THREE.Vector3(), _q: new THREE.Quaternion(), _r: new THREE.Quaternion(), _q3: new THREE.Quaternion(), _e: new THREE.Euler(), cameraPosition: null,
    };
  }

  // Mouth pixel for this avatar's species/gender (the head centroid until a real one is authored).
  function mouthPixel(avatar) {
    const rig = avatar?.userData?.neckRig;
    if (!rig?.available) return null;
    const data = avatar.userData;
    return window.HobunjiPortraitMouthPoints?.pixelFor?.(data.speciesId, data.gender, rig, data.sourceCanvas) || rig.headCentroidPx || null;
  }

  // Edge-on deadzone. Tools are flat sprites, so a tool seen edge-on vanishes. For a head-anchored tool the holder's z axis is the haft (the
  // sprite's long axis; grip spans and "Tool Z rotation" are about it) and its y axis is the sprite normal. When the camera would see the
  // sprite within this many degrees of edge-on, the tool is rolled about its OWN haft, by the least rotation, until it is just outside
  // that zone. The one case it cannot help is a haft pointing along the camera ray (any roll is then edge-on), so it leaves the tool alone.
  // The aperture/mouth attach, haft direction and everything else are untouched. 0 disables it (the attack editor shows exact poses).
  let toolEdgeOnDeadzoneRad = Math.max(0, Number(window.SCRATCHBONES_CONFIG?.game?.movement?.toolEdgeOnDeadzoneDeg ?? 10)) * DEG_TO_RAD;
  const DEADZONE_STALE_MS = 250; // A gap this long (weapon re-equipped, tab switched) forgets which side of edge-on the sprite was on.
  const TWO_PI = Math.PI * 2;
  const wrapAngle = angle => angle - TWO_PI * Math.round(angle / TWO_PI);
  let cameraProvider = null; // () => THREE.Camera|null: the camera the sprite is judged against (the game registers its live camera).
  function setToolEdgeOnDeadzone(deg) { toolEdgeOnDeadzoneRad = Math.max(0, Number(deg) || 0) * DEG_TO_RAD; }
  function toolEdgeOnDeadzoneDeg() { return toolEdgeOnDeadzoneRad / DEG_TO_RAD; }
  function setCameraProvider(provider) { cameraProvider = typeof provider === 'function' ? provider : null; }
  function getCameraPosition() { return cameraProvider?.()?.position||null; } // Shared held-sprite camera.

  // frame._q is the tool's world rotation, frame._v the world point the camera ray is cast to (the mouth). Rolls frame._q about its own
  // z by the minimum angle that takes the sprite out of the deadzone; returns the roll applied (radians, 0 when none).
  function applyEdgeOnDeadzone(holder, frame) {
    if (!(toolEdgeOnDeadzoneRad > 0)) return 0;
    const camera = frame.cameraPosition || cameraProvider?.()?.position;
    if (!camera) return 0;
    const q = frame._q;
    const { x, y, z, w } = q;
    const hx = 2 * (x * z + w * y), hy = 2 * (y * z - w * x), hz = 1 - 2 * (x * x + y * y); // Haft: q * +z
    const nx = 2 * (x * y - w * z), ny = 1 - 2 * (x * x + z * z), nz = 2 * (y * z + w * x); // Sprite normal: q * +y
    let cx = frame._v.x - camera.x, cy = frame._v.y - camera.y, cz = frame._v.z - camera.z; // Camera ray through the tool.
    const length = Math.hypot(cx, cy, cz);
    if (!(length > 1e-6)) return 0;
    cx /= length; cy /= length; cz /= length;
    const a = nx * cx + ny * cy + nz * cz; // Sprite normal . ray: +-1 face-on, 0 edge-on.
    const b = (hy * nz - hz * ny) * cx + (hz * nx - hx * nz) * cy + (hx * ny - hy * nx) * cz; // (haft x normal) . ray: how the roll changes it.
    const reach = Math.hypot(a, b); // Best |normal . ray| any roll can give = sin(angle between haft and ray).
    const state = (holder.userData ||= {}).__edgeOnDeadzone ||= { side: 0, t: -Infinity };
    const now = performance.now();
    if (now - state.t > DEADZONE_STALE_MS) state.side = 0;
    state.t = now;
    const limit = Math.sin(toolEdgeOnDeadzoneRad); // |normal . ray| must stay at or above this.
    if (Math.abs(a) >= limit) { state.side = Math.sign(a) || 1; return 0; } // Outside the zone: nothing to do, and remember which face is showing.
    if (reach < 1e-3) return 0; // Haft along the camera ray: every roll is edge-on, nothing to rotate to.
    if (!state.side) state.side = Math.sign(a) || 1; // Hysteresis: stay on the face that was showing rather than popping across edge-on.
    const target = state.side * Math.min(limit, reach);
    const base = Math.atan2(b, a), spread = Math.acos(Math.max(-1, Math.min(1, target / reach))); // a(alpha) = reach * cos(alpha - base)
    const one = wrapAngle(base + spread), two = wrapAngle(base - spread);
    const roll = Math.abs(one) <= Math.abs(two) ? one : two; // Least rotation.
    q.multiply(frame._q3.set(0, 0, Math.sin(roll / 2), Math.cos(roll / 2))); // Rotate about the tool's own z (the haft).
    return roll;
  }

  // The head's world rotation as the product of its ancestors' local rotations, ignoring scale: exactly how the player composer
  // aims the neck at the interaction ray. A matrix decomposition would skew by a degree or two under the avatar's non-uniform body scale.
  function headRotation(out, joint) {
    if (!joint.quaternion) return joint.getWorldQuaternion(out); // Stand-in joints without a transform hierarchy.
    out.copy(joint.quaternion);
    for (let node = joint.parent; node; node = node.parent) out.premultiply(node.quaternion);
    return out;
  }

  // Fills `frame` (WORLD space) with the mouth position, the head's world rotation and its uniform scale ratio vs the
  // Mao'ao-male baseline. False when the avatar has no skinned head to attach to.
  function headFrame(frame, avatar) {
    const rig = avatar?.userData?.neckRig;
    const pixel = mouthPixel(avatar);
    const resolver = window.PNGPlaneAvatar?.resolveSkinnedPixelWorldPosition;
    const joint = rig?.headScaleJoint || rig?.neckJoint;
    if (!pixel || !joint || !resolver) return false;
    const mouth = resolver(avatar, pixel, frame.position);
    if (!mouth) return false;
    if (mouth !== frame.position) frame.position.copy(mouth);
    joint.updateWorldMatrix(true, false);
    headRotation(frame.quaternion, joint);
    joint.getWorldScale(frame._v);
    const headScale = (frame._v.x + frame._v.y) / 2; // Head size is x/y; z mirrors the body and must not feed back into the tool.
    frame.scale = headScale > 0 ? headScale / referenceHeadScale() : 1;
    return true;
  }

  // Places `holder` so its aperture meets the head frame's mouth. `pose` is an offset in the head frame (units scale with
  // the head), `poseScale` the holder's own uniform scale, `aperture` the mating point in HOLDER space (null = holder
  // origin). With `localRoot` the result is expressed in that parent's space (a scaled/rotated body root).
  function placeAtMouth(holder, frame, pose, poseScale, aperture, localRoot = null, aimPoint = null) {
    const scale = Math.max(0.0001, (Number(poseScale) || 1) * frame.scale); // World scale of the tool, inherited from the head.
    frame._e.set((pose.pitch || 0) * DEG_TO_RAD, (pose.yaw || 0) * DEG_TO_RAD, (pose.roll || 0) * DEG_TO_RAD, 'YXZ');
    frame._r.setFromEuler(frame._e);
    frame._q.copy(frame.quaternion).multiply(frame._r); // World rotation: head rotation, then the authored tool rotation.
    // Optional head-anchored muzzle convergence: keep the aperture on the actual mouth,
    // but rotate the shaft (-Z from the +Z mouthpiece end) toward the SAME finite
    // perspective point as the head-to-reticle diagnostic guide. Character View can
    // straighten the head without detaching the blowgun from this live reticle ray.
    if (aimPoint && [aimPoint.x, aimPoint.y, aimPoint.z].every(Number.isFinite)) {
      const dx = aimPoint.x - frame.position.x, dy = aimPoint.y - frame.position.y, dz = aimPoint.z - frame.position.z; // Mouth-to-reticle vector used only when a caller opts into muzzle convergence.
      const distance = Math.hypot(dx, dy, dz); // Prevents zero-length aim targets from changing the authored pose.
      if (distance > 1e-6) {
        frame._v.set(dx / distance, dy / distance, dz / distance); // Desired world-space barrel direction from the true mouth.
        frame._w.set(0, 0, -1).applyQuaternion(frame._q); // Current barrel direction before any convergence correction.
        frame._q3.setFromUnitVectors(frame._w, frame._v); // Minimal world-space rotation preserves the authored shaft roll.
        frame._q.premultiply(frame._q3); // Only the gun's orientation changes; the mouthpiece stays anchored below.
      }
    }
    frame._v.set((pose.x || 0) * frame.scale, (pose.y || 0) * frame.scale, (pose.z || 0) * frame.scale).applyQuaternion(frame.quaternion).add(frame.position); // World point the aperture sits on.
    applyEdgeOnDeadzone(holder, frame); // Roll about the haft if the camera would see the sprite edge-on; the aperture stays on that point.
    if (aperture) frame._v.sub(frame._w.set(aperture.x, aperture.y, aperture.z).multiplyScalar(scale).applyQuaternion(frame._q));
    if (localRoot) {
      localRoot.updateWorldMatrix(true, false);
      localRoot.worldToLocal(frame._v);
      localRoot.getWorldQuaternion(frame._r).invert();
      frame._q.premultiply(frame._r);
      localRoot.getWorldScale(frame._w);
      holder.scale.setScalar(scale / Math.max(0.0001, frame._w.x));
    } else holder.scale.setScalar(scale);
    holder.position.copy(frame._v);
    holder.quaternion.copy(frame._q);
    return holder;
  }

  // Hand-aligned poses scale around the main-hand grip: with the holder's position/rotation already final and its scale set to
  // `scale`, shifts it so `grip` (a holder-space point measured at scale 1) stays where it was at scale 1. Head-aligned poses
  // get the same guarantee from placeAtMouth, which pivots on the aperture.
  function anchorScaleAtPoint(holder, grip, scale) {
    const k = (Number(scale) || 1) - 1;
    if (!grip || Math.abs(k) < 1e-9) return holder;
    const shift = holder.__anchorShift ||= new holder.position.constructor();
    holder.position.sub(shift.set(grip.x, grip.y, grip.z).multiplyScalar(k).applyQuaternion(holder.quaternion));
    return holder;
  }

  // Inverse of placeAtMouth for an editor drag: given the holder's WORLD transform, writes the head-frame pose
  // (x/y/z in baseline units, pitch/yaw/roll in degrees) that would reproduce it.
  function poseFromHolderWorld(out, frame, worldPosition, worldQuaternion, worldScale, aperture) {
    const scale = Math.max(0.0001, Number(worldScale) || 1);
    frame._v.copy(worldPosition);
    if (aperture) frame._v.add(frame._w.set(aperture.x, aperture.y, aperture.z).multiplyScalar(scale).applyQuaternion(worldQuaternion));
    frame._v.sub(frame.position).applyQuaternion(frame._r.copy(frame.quaternion).invert()).multiplyScalar(1 / Math.max(0.0001, frame.scale));
    out.x = frame._v.x; out.y = frame._v.y; out.z = frame._v.z;
    frame._e.setFromQuaternion(frame._q.copy(frame._r).multiply(worldQuaternion), 'YXZ'); // _r still holds the inverse head rotation.
    out.pitch = frame._e.x / DEG_TO_RAD; out.yaw = frame._e.y / DEG_TO_RAD; out.roll = frame._e.z / DEG_TO_RAD;
    return out;
  }

  // Shoulder-rested idle: bake a one-sided clearance blend space from the
  // authored holder and the species' head bounds. Like shoulder pets, the
  // head and body are separate frames; unlike a fixed body/neck midpoint,
  // a clear head angle contributes exactly zero movement.
  const shoulderRestCache = new WeakMap(); // Reused per-holder scratch, no geometry or collision work.
  const shoulderRestStats = { samples:0, angleDeg:0, yawDeg:0, pitchDeg:0, leadDeg:5, pivotPercent:70, yawNeutralDeg:0, authoredYawDeg:0, authoredYawMinDeg:null, authoredYawMaxDeg:null, yawSlackDeg:0, headYawDeg:0, offsetYawDeg:0, offsetYawLimited:false, offsetYawFeasible:true, neckPivotDistance:0, offsetYawConfidence:1, clearanceDeg:0, finalClearanceDeg:0, lastReason:'off' };
  const SHOULDER_HEAD_NEUTRAL_RAD=.25*Math.PI/180; // Head this close to its rest refreshes the neutral shoulder sample.
  function shoulderLeadDeg(value) {
    const n=Number(value ?? 5);
    return Number.isFinite(n)?Math.max(0,Math.min(30,n)):5;
  }
  function shoulderPivotPercent(value) {
    const n=Number(value ?? 75);
    return Number.isFinite(n)?Math.max(0,Math.min(100,n)):75;
  }
  function shoulderPlaneClearance(dot) {
    return -Math.asin(Math.max(-1,Math.min(1,dot)));
  }
  function shoulderAngularCorrection(dot,lead=0) {
    return Math.max(0,lead-shoulderPlaneClearance(dot));
  }
  // Measure the neutral haft as an undirected horizontal line. The same
  // small angular slack applies on BOTH sides of the neutral head heading.
  // The old rear-half-plane interval left nearly 180 degrees of slack on
  // one side of a shoulder-rested (almost transverse) weapon.
  function shoulderYawSlack(sx,sz,lead,neutralYaw=0) {
    const length=Math.hypot(sx,sz);
    if(length<1e-7)return 0;
    const parallelError=Math.asin(Math.min(1,Math.abs(sx*Math.sin(neutralYaw)+sz*Math.cos(neutralYaw))/length));
    return Math.max(0,parallelError-lead);
  }
  function shoulderYawCorrection(sx,sz,nx,nz,lead,neutralYaw=0) {
    if(Math.hypot(sx,sz)<1e-7||Math.hypot(nx,nz)<1e-7)return 0;
    // Signed lateral head excursion, linear through the ordinary +/-90
    // degree look range and continuous even across the full rear seam.
    const relative=Math.atan2(nx,nz)-neutralYaw;
    const turn=Math.asin(Math.max(-1,Math.min(1,Math.sin(relative))));
    const slack=shoulderYawSlack(sx,sz,lead,neutralYaw);
    return Math.sign(turn)*Math.max(0,Math.abs(turn)-slack);
  }
  // Preserve the previous neutral yaw clearance for sagittal pitch only.
  // Pitch must not be asked to compensate for the horizontal head turn.
  function shoulderNeutralYawCorrection(sx,sz,lead,neutralYaw) {
    if(Math.hypot(sx,sz)<1e-7)return 0;
    const bearing=Math.atan2(sx*Math.cos(neutralYaw)-sz*Math.sin(neutralYaw),sx*Math.sin(neutralYaw)+sz*Math.cos(neutralYaw));
    const limit=Math.PI/2+lead;
    return (Math.sign(bearing)||1)*Math.max(0,limit-Math.abs(bearing));
  }
  // After character yaw, solve the remaining signed clearance using only
  // backward character pitch (-X). The dot product along that rotation is
  // C+A*cos(t)+B*sin(t), so no sampling or collision search is required.
  // floorDot: the authored stance's own head-plane dot at the neutral head.
  // An authored rest that already sits inside the lead margin is the
  // baseline, so the unturned head never changes the authored pose.
  function shoulderPitchCorrection(shaft,normal,lead,floorDot=-Infinity) {
    const target=Math.max(-Math.sin(lead),Number.isFinite(floorDot)?floorDot:-Infinity);
    const c=shaft.x*normal.x;
    const a=shaft.y*normal.y+shaft.z*normal.z;
    const b=shaft.z*normal.y-shaft.y*normal.z;
    const original=c+a;
    if(original<=target+1e-7)return 0;
    const radius=Math.hypot(a,b);
    if(radius<1e-7)return 0;
    // Never flip the upper end of the haft below horizontal. Limit large
    // corrections to a quarter turn, and prefer the best achievable clearance
    // if the fixed pitch axis cannot quite reach the requested margin.
    const max=Math.max(0,Math.min(Math.PI/2,Math.PI/2-Math.atan2(-shaft.z,shaft.y)));
    if(max<1e-7)return 0;
    const phase=Math.atan2(b,a);
    const minAngle=(phase+Math.PI+2*Math.PI)%(2*Math.PI);
    const best=minAngle<=max?minAngle:(c+a*Math.cos(max)+b*Math.sin(max)<original?max:0);
    if(best<1e-7)return 0;
    const bestDot=c+a*Math.cos(best)+b*Math.sin(best);
    if(bestDot>=original-1e-7)return 0;
    if(bestDot>target)return best;
    const root=(phase+Math.acos(Math.max(-1,Math.min(1,(target-c)/radius)))+2*Math.PI)%(2*Math.PI);
    return root<=best+1e-7?Math.min(root,best):best;
  }
  // Clamp the shaft on the same side of the neck as its authored rest.
  // Work in neck-relative coordinates: when a head corner approaches the
  // pivot's transverse plane, yaw clearance is becoming ill-conditioned.
  // Gradually contract the allowed interval toward the neck tangent BEFORE
  // a corner reaches the pivot, rather than selecting a new angular branch.
  function shoulderOffsetYawLimit(referenceYaw,desiredYaw,neck,points,lead,result,restSide=0) {
    const distance=Math.hypot(neck.x,neck.z);
    result.distance=distance;result.feasible=true;result.correction=0;result.confidence=0;result.originWeight=0;
    if(distance<1e-6){result.feasible=false;return result;}
    const nx=neck.x/distance,nz=neck.z/distance;
    const neckBearing=Math.atan2(nx,nz);
    const side=restSide|| (Math.sin(neckBearing-referenceYaw)>=0?1:-1);
    const centerRaw=neckBearing-side*Math.PI/2;
    const centerAnchor=Number.isFinite(result.center)?result.center:referenceYaw;
    const center=centerAnchor+Math.atan2(Math.sin(centerRaw-centerAnchor),Math.cos(centerRaw-centerAnchor));
    result.center=center;
    const half=Math.PI/2-lead;
    let lo=-half,hi=half,confidence=1,headRadius=0;
    for(const point of points){
      headRadius=Math.max(headRadius,Math.hypot(point.x-neck.x,point.z-neck.z));
      const along=point.x*nx+point.z*nz;
      const across=point.x*nz-point.z*nx;
      // Half of the neck separation is a continuous transition band.
      // Inside it, the proxy is too close to guarantee a stable yaw-only
      // solution. The bounded atan2 input has no origin or antipodal seam.
      const t=Math.max(0,Math.min(1,along/(distance*.5)));
      confidence=Math.min(confidence,t*t*(3-2*t));
      const bearing=Math.atan2(across,Math.max(along,distance*.1));
      lo=Math.max(lo,bearing-half);
      hi=Math.min(hi,bearing+half);
    }
    if(lo>hi){result.feasible=false;lo=hi=(lo+hi)/2;}
    if(confidence<1-1e-9)result.feasible=false;
    const bounded=center+Math.max(lo,Math.min(hi,desiredYaw-center));
    const final=center+(bounded-center)*confidence;
    // If the neck and haft pivots nearly coincide, their bearing is itself
    // undefined. Fade the additional limit out over a fraction of head size.
    // This is not a time filter, so a stopped head never leaves residual lag.
    const t=headRadius>1e-7?Math.max(0,Math.min(1,distance/(headRadius*.35))):1;
    const originWeight=t*t*(3-2*t);
    if(originWeight<1-1e-9)result.feasible=false;
    result.correction=(final-desiredYaw)*originWeight;
    result.lo=center+lo*confidence;result.hi=center+hi*confidence;result.side=side;
    result.confidence=confidence;
    result.originWeight=originWeight;
    return result;
  }
  // Calibrate the live interval against the actual authored haft bearing
  // with the head at its neutral yaw. Retain existing clearance, even
  // when the authored stance already intersects the conservative proxy.
  // Only a change from that rest relationship may push the weapon.
  function shoulderAuthoredYawLimit(referenceYaw,neutralBearing,desiredYaw,neck,points,neutralPoints,lead,result,restResult,side=0) {
    shoulderOffsetYawLimit(referenceYaw,desiredYaw,neck,points,lead,result,side);
    if(result.distance<1e-6)return result;
    restResult.center=result.center;
    shoulderOffsetYawLimit(referenceYaw,neutralBearing,neck,neutralPoints,lead,restResult,result.side);
    const liveLo=result.lo,liveHi=result.hi;
    const lo=liveLo-Math.max(0,restResult.lo-neutralBearing);
    const hi=liveHi+Math.max(0,neutralBearing-restResult.hi);
    const bounded=Math.max(lo,Math.min(hi,desiredYaw));
    result.correction=(bounded-desiredYaw)*result.originWeight;
    const final=desiredYaw+result.correction;
    result.feasible=result.feasible&&final>=liveLo-1e-7&&final<=liveHi+1e-7;
    result.authoredLo=lo-neutralBearing;result.authoredHi=hi-neutralBearing;
    return result;
  }
  // The head is a flat skinned portrait. Use its existing head-scale bone
  // and authored head rectangle as a rigid angular envelope, not a
  // per-frame pixel/mesh scan. The live bone already includes head size,
  // neck position, pitch and yaw. Include the neck even for legacy rigs.
  function shoulderHeadEnvelope(avatar,neck,pivotWorld,worldToBody,s) {
    neck.getWorldPosition(s.neckOffset);
    s.neckOffset.sub(pivotWorld).applyQuaternion(worldToBody);
    const rig=avatar.userData?.neckRig,data=avatar.userData;
    const bounds=rig?.headBoundsPx,pivot=rig?.neckLocal;
    const canvas=data?.sourceCanvas;
    const width=Number(data?.portraitModelWidth),height=Number(data?.portraitModelHeight);
    const pxW=Number(canvas?.naturalWidth||canvas?.width),pxH=Number(canvas?.naturalHeight||canvas?.height);
    const joint=rig?.headScaleJoint||neck;
    s.headPoints.length=0;
    if(!bounds||!pivot||!(width>0&&height>0&&pxW>0&&pxH>0)||!joint?.localToWorld)return;
    const flip=window.PNGPlaneAvatar?.getPortraitsFlipped?.()===true;
    joint.updateWorldMatrix?.(true,false);
    for(let i=0;i<4;i++){
      const x=i&1?bounds.right:bounds.left,y=i&2?bounds.bottom:bounds.top;
      if(!Number.isFinite(x)||!Number.isFinite(y))continue;
      const point=s.headCorners[i];
      point.set((flip?pxW-x:x)/pxW*width-width/2-pivot.x,
        height/2-y/pxH*height-pivot.y,-(pivot.z||0));
      if(joint.matrixWorld&&point.applyMatrix4)point.applyMatrix4(joint.matrixWorld);
      else joint.localToWorld(point);
      point.sub(pivotWorld).applyQuaternion(worldToBody);
      s.headPoints.push(point);
    }
  }
  // World-space corners of the authored head rectangle on the live head
  // bone (same source as shoulderHeadEnvelope), for positional clearance.
  function shoulderHeadQuadWorld(avatar,neck,out) {
    const rig=avatar.userData?.neckRig,data=avatar.userData;
    const bounds=rig?.headBoundsPx,pivot=rig?.neckLocal,canvas=data?.sourceCanvas;
    const width=Number(data?.portraitModelWidth),height=Number(data?.portraitModelHeight);
    const pxW=Number(canvas?.naturalWidth||canvas?.width),pxH=Number(canvas?.naturalHeight||canvas?.height);
    const joint=rig?.headScaleJoint||neck;
    if(!bounds||!pivot||!(width>0&&height>0&&pxW>0&&pxH>0)||!joint?.matrixWorld)return false;
    const flip=window.PNGPlaneAvatar?.getPortraitsFlipped?.()===true;
    joint.updateWorldMatrix?.(true,false);
    for(let i=0;i<4;i++){
      const x=i&1?bounds.right:bounds.left,y=i&2?bounds.bottom:bounds.top;
      if(!Number.isFinite(x)||!Number.isFinite(y))return false;
      out[i].set((flip?pxW-x:x)/pxW*width-width/2-pivot.x,height/2-y/pxH*height-pivot.y,-(pivot.z||0)).applyMatrix4(joint.matrixWorld);
    }
    return true;
  }
  // Positional head clearance for the shoulder-pinned haft. The head is the
  // flat portrait ellipse inscribed in its painted bounds; any haft sample
  // whose projection lies on it must stay behind it (lead widens the margin with distance from
  // the pin). When violated, the haft rotates about the pin, carrying its
  // head-side end toward the back of the head, by the smallest angle that
  // clears it. No bearing/side branch is selected, so the response is
  // continuous and a clear head never moves the authored pose.
  const SHOULDER_CLEAR_SAMPLES=24,SHOULDER_CLEAR_MAX=Math.PI*.6;
  function shoulderClearViolation(holder,s,angle,axis,prior) {
    const c=s.clear;
    if(axis)c.q.setFromAxisAngle(axis,angle);else c.q.identity();
    if(prior)c.q.multiply(prior);
    c.candQ.copy(c.q).multiply(holder.quaternion);
    c.candP.copy(holder.position).sub(s.pivot).applyQuaternion(c.q).add(s.pivot);
    const toWorld=holder.parent.matrixWorld;
    c.a.copy(s.haftStart).multiply(holder.scale).applyQuaternion(c.candQ).add(c.candP).applyMatrix4(toWorld);
    c.b.copy(s.haftEnd).multiply(holder.scale).applyQuaternion(c.candQ).add(c.candP).applyMatrix4(toWorld);
    // Walk from the head-side end toward the pin. Over the head rectangle
    // the haft must stay behind it until the walk has left the rectangle:
    // a front sample there means the haft passed through the head. After it
    // leaves (around an edge), the shoulder end may legitimately be in front
    // of a face turned toward it.
    let worst=-Infinity,entered=false;
    for(let i=0;i<=SHOULDER_CLEAR_SAMPLES;i++){
      const t=i/SHOULDER_CLEAR_SAMPLES;
      c.x.copy(c.a).lerp(c.b,c.reverse?t:1-t);
      const reach=c.x.distanceTo(c.pinWorld);
      c.x.sub(c.origin);
      // The painted head fills the ellipse inscribed in its bounds; the
      // rectangle's corners are empty and may hold the shoulder itself.
      const u=(c.x.dot(c.du)-.5)/(.5+c.edge),v=(c.x.dot(c.dv)-.5)/(.5+c.edge);
      if(u*u+v*v>1){if(entered)break;continue;}
      entered=true;
      if(reach<c.pinSkip)continue;
      worst=Math.max(worst,c.x.dot(c.normal)+c.margin+reach*c.lead);
    }
    return worst;
  }
  // Smooth clearance blend space. For one authored stance (pinKey) the
  // (swing, drop) correction is baked once over a grid of head poses
  // relative to the resting head (turn, elevation), each node solved from its
  // already-solved inner neighbours, so neighbouring nodes hold neighbouring
  // solutions. The live head pose then reads the table bilinearly: the
  // response is a pure function of the head pose (no history, no rate limit),
  // so it cannot jitter, and the resting node is exactly zero.
  const SHOULDER_BLEND_TURN=Math.PI/2,SHOULDER_BLEND_ELEV=Math.PI/4;
  const SHOULDER_BLEND_TURN_STEP=Math.PI/24,SHOULDER_BLEND_ELEV_STEP=Math.PI/24;
  const SHOULDER_BLEND_NT=2*Math.round(SHOULDER_BLEND_TURN/SHOULDER_BLEND_TURN_STEP)+1;
  const SHOULDER_BLEND_NE=2*Math.round(SHOULDER_BLEND_ELEV/SHOULDER_BLEND_ELEV_STEP)+1;
  const SHOULDER_CLEAR_GRID=Math.PI/30,SHOULDER_DROP_MAX=Math.PI/3;
  // Swinging the haft about the vertical turns the gripping hand edge-on to a
  // front view (a visible flip); dropping it about the haft-horizontal axis
  // keeps the hand face-on. Prefer drop by weighting swing in the search.
  const SHOULDER_SWING_COST=3;
  const SHOULDER_BLEND_RATE=3; // Max weapon degrees per degree of head motion between nodes.
  const SHOULDER_CLEAR_GY=Math.round(SHOULDER_CLEAR_MAX/SHOULDER_CLEAR_GRID)+1,SHOULDER_CLEAR_GD=Math.round(SHOULDER_DROP_MAX/SHOULDER_CLEAR_GRID)+1;
  function shoulderHeadClearance(THREE,holder,avatar,neck,s,lead,headNeutral,neutralYaw,fraction) {
    const v3=()=>new THREE.Vector3();
    const c=s.clear||(s.clear={corners:Array.from({length:4},v3),origin:v3(),ex:v3(),ey:v3(),
      normal:v3(),du:v3(),dv:v3(),pinWorld:v3(),axis:v3(),neckParentQInv:new THREE.Quaternion(),neckQ0:new THREE.Quaternion(),holderPos0:v3(),pivot0:v3(),livePin0:v3(),bakePixel:{},ctx:null,unitX:new THREE.Vector3(1,0,0),unitY:new THREE.Vector3(0,1,0),
      axisParent:v3(),axisBody:v3(),pitchAxisBody:v3(),q:new THREE.Quaternion(),hq:new THREE.Quaternion(),tq:new THREE.Quaternion(),candQ:new THREE.Quaternion(),candP:v3(),a:v3(),b:v3(),
      x:v3(),r:v3(),face:v3(),reverse:false,prior:new THREE.Quaternion(),endBase:v3(),endMoved:v3(),pitchAxis:v3(),yawQ:new THREE.Quaternion(),
      edge:0,margin:0,pinSkip:0,slack:0,lead:0,baseline:0,bakeFor:null,bakeLead:NaN,bakeYaw:NaN,bakeOk:false,
      swing:new Float32Array(SHOULDER_BLEND_NT*SHOULDER_BLEND_NE),drop:new Float32Array(SHOULDER_BLEND_NT*SHOULDER_BLEND_NE),
      solved:new Uint8Array(SHOULDER_BLEND_NT*SHOULDER_BLEND_NE),order:null,cand:new Int16Array(SHOULDER_CLEAR_GY*SHOULDER_CLEAR_GD),candDist:new Float32Array(SHOULDER_CLEAR_GY*SHOULDER_CLEAR_GD),infeasible:0,limited:0});
    shoulderRestStats.headClearanceDeg=shoulderRestStats.headClearancePitchDeg=0;shoulderRestStats.headViolation=null;
    if(!shoulderHeadQuadWorld(avatar,neck,c.corners))return false;
    holder.parent.updateWorldMatrix?.(true,false);
    const turn=Math.atan2(Math.sin(Math.atan2(s.normal.x,s.normal.z)-neutralYaw),Math.cos(Math.atan2(s.normal.x,s.normal.z)-neutralYaw));
    const elev=Math.asin(Math.max(-1,Math.min(1,s.normal.y)));
    if(c.bakeFor!==s.pinKey||c.bakeLead!==lead||c.bakeYaw!==neutralYaw){
      c.bakeFor=s.pinKey;c.bakeLead=lead;c.bakeYaw=neutralYaw;
      c.bakeOk=shoulderClearBake(holder,avatar,neck,s,lead,neutralYaw,fraction);
    }
    if(!c.bakeOk)return false;
    shoulderRestStats.headClearanceUnsolved=c.infeasible;shoulderRestStats.headClearanceRateLimited=c.limited;
    // The resting head is the authored pose, untouched.
    if(headNeutral)return false;
    const ft=(Math.max(-SHOULDER_BLEND_TURN,Math.min(SHOULDER_BLEND_TURN,turn))+SHOULDER_BLEND_TURN)/SHOULDER_BLEND_TURN_STEP;
    const fe=(Math.max(-SHOULDER_BLEND_ELEV,Math.min(SHOULDER_BLEND_ELEV,elev))+SHOULDER_BLEND_ELEV)/SHOULDER_BLEND_ELEV_STEP;
    const i0=Math.min(SHOULDER_BLEND_NT-2,Math.floor(ft)),j0=Math.min(SHOULDER_BLEND_NE-2,Math.floor(fe)),u=ft-i0,w=fe-j0;
    const k00=j0*SHOULDER_BLEND_NT+i0,k10=k00+1,k01=k00+SHOULDER_BLEND_NT,k11=k01+1;
    const swing=(c.swing[k00]*(1-u)+c.swing[k10]*u)*(1-w)+(c.swing[k01]*(1-u)+c.swing[k11]*u)*w;
    const pitch=(c.drop[k00]*(1-u)+c.drop[k10]*u)*(1-w)+(c.drop[k01]*(1-u)+c.drop[k11]*u)*w;
    if(!(swing>1e-7)&&!(pitch>1e-7))return false;
    // Editor holder parents turn with the body; gameplay's scene-root holder does not.
    // Transport the cached body-relative axes into the current holder-parent basis.
    c.axisParent.copy(c.axisBody).applyQuaternion(s.bodyToParent);
    c.pitchAxis.copy(c.pitchAxisBody).applyQuaternion(s.bodyToParent);
    shoulderClearPose(s,swing,pitch); // Sets c.q to the combined rotation.
    c.axis.set(c.q.x,c.q.y,c.q.z);
    const sinHalf=c.axis.length();
    if(sinHalf>1e-12)rotateShoulderAtPoint(holder,s.pivot,c.axis.divideScalar(sinHalf),2*Math.atan2(sinHalf,c.q.w),s.deltaQ,s.offset);
    shoulderRestStats.headClearanceDeg=swing*180/Math.PI;
    shoulderRestStats.headClearancePitchDeg=pitch*180/Math.PI;
    return true;
  }
  // Diagnostic: overlap of the live head and the live haft beyond the
  // accepted authored overlap (<=0 is clear). Not used by the solve.
  function shoulderClearLiveViolation(holder,avatar,neck,s) {
    const c=s.clear;
    if(!c?.bakeOk||!shoulderHeadQuadWorld(avatar,neck,c.corners))return null;
    c.face.set(0,0,1).applyQuaternion(s.headQ);
    if(!shoulderClearFrame(c))return null;
    c.pinWorld.copy(s.pivot).applyMatrix4(holder.parent.matrixWorld);
    const v=shoulderClearViolation(holder,s,0,null);
    return Number.isFinite(v)?v-c.baseline:null;
  }
  // Pose the real neck joint at a head pose (turn, elevation) relative to
  // the resting head and read back what the live rig would show there: the
  // head rectangle (a non-uniformly scaled neck parent shears it) and the
  // skinned shoulder pin, which the neck drags by up to a few centimetres.
  // The haft follows its pin. Restored by shoulderClearBakeEnd.
  function shoulderClearHeadAt(s,turn,elev,neutralYaw) {
    const c=s.clear,ctx=c.ctx,holder=ctx.holder;
    c.hq.setFromAxisAngle(c.unitY,neutralYaw+turn).multiply(c.tq.setFromAxisAngle(c.unitX,-elev)).premultiply(s.bodyQ);
    ctx.neck.quaternion.copy(c.neckParentQInv).multiply(c.hq);
    ctx.neck.updateMatrixWorld(true);
    if(!shoulderHeadQuadWorld(ctx.avatar,ctx.neck,c.corners))return false;
    c.x.set(0,0,0);
    if(ctx.rig?.shoulderRestWorldPoints?.(ctx.fraction,c.endBase,c.endMoved,c.bakePixel))holder.parent.worldToLocal(c.x.copy(c.endMoved)).sub(c.livePin0);
    holder.position.copy(c.holderPos0).add(c.x);
    s.pivot.copy(c.pivot0).add(c.x);
    c.pinWorld.copy(s.pivot).applyMatrix4(holder.parent.matrixWorld);
    c.face.set(0,0,1).applyQuaternion(c.hq);
    return shoulderClearFrame(c);
  }
  function shoulderClearBakeEnd(s) {
    const c=s.clear,ctx=c.ctx;
    ctx.neck.quaternion.copy(c.neckQ0);ctx.neck.updateMatrixWorld(true);
    ctx.holder.position.copy(c.holderPos0);s.pivot.copy(c.pivot0);
    c.pinWorld.copy(s.pivot).applyMatrix4(ctx.holder.parent.matrixWorld);
  }
  function shoulderClearFrame(c) {
    c.origin.copy(c.corners[0]);
    c.ex.copy(c.corners[1]).sub(c.origin);c.ey.copy(c.corners[2]).sub(c.origin);
    c.normal.copy(c.ex).cross(c.ey);
    const area=c.normal.length();
    if(area<1e-10)return false;
    c.normal.divideScalar(area);
    if(c.normal.dot(c.face)<0)c.normal.negate(); // Positive distance = in front of the face.
    // Dual in-plane basis: u,v are rectangle coordinates even if skewed.
    const exx=c.ex.lengthSq(),eyy=c.ey.lengthSq(),exy=c.ex.dot(c.ey),det=exx*eyy-exy*exy;
    if(Math.abs(det)<1e-14)return false;
    c.du.copy(c.ex).multiplyScalar(eyy/det).addScaledVector(c.ey,-exy/det);
    c.dv.copy(c.ey).multiplyScalar(exx/det).addScaledVector(c.ex,-exy/det);
    const size=Math.sqrt(Math.min(exx,eyy));
    // Haft samples at the pin cannot be moved by rotating about it; the
    // shoulder there is the authored contact, not a head collision.
    c.edge=.03;c.margin=size*.04;c.pinSkip=size*.2;c.slack=size*.06;
    return true;
  }
  function shoulderClearBake(holder,avatar,neck,s,lead,neutralYaw,fraction) {
    const c=s.clear,NT=SHOULDER_BLEND_NT,NE=SHOULDER_BLEND_NE;
    c.swing.fill(0);c.drop.fill(0);c.solved.fill(0);c.infeasible=c.limited=0;
    if(!neck.parent?.matrixWorld)return false;
    const ctx=c.ctx||(c.ctx={});
    ctx.holder=holder;ctx.avatar=avatar;ctx.neck=neck;ctx.rig=avatar.userData?.proceduralHandRig;ctx.fraction=fraction;
    neck.updateWorldMatrix?.(true,false);
    (window.ProceduralLegAnimation?.worldQuaternionWithoutScale?.(neck.parent,c.neckParentQInv)||neck.parent.getWorldQuaternion(c.neckParentQInv));
    c.neckParentQInv.invert();
    c.neckQ0.copy(neck.quaternion);c.holderPos0.copy(holder.position);c.pivot0.copy(s.pivot);
    holder.parent.worldToLocal(c.livePin0.copy(s.liveRest));
    Object.assign(c.bakePixel,s.pinPixel); // Same bound source pixel; the live one keeps its own state.
    const ok=shoulderClearBakeNodes(holder,s,lead,neutralYaw,NT,NE);
    shoulderClearBakeEnd(s);
    return ok;
  }
  function shoulderClearBakeNodes(holder,s,lead,neutralYaw,NT,NE) {
    const c=s.clear;
    if(!shoulderClearHeadAt(s,0,0,neutralYaw))return false;
    c.lead=Math.sin(lead);
    const toWorld=holder.parent.matrixWorld;
    c.a.copy(s.haftStart).multiply(holder.scale).applyQuaternion(holder.quaternion).add(holder.position).applyMatrix4(toWorld);
    c.b.copy(s.haftEnd).multiply(holder.scale).applyQuaternion(holder.quaternion).add(holder.position).applyMatrix4(toWorld);
    // The head-side end is the one toward the resting head.
    c.r.copy(c.b).sub(c.a);
    c.x.set(0,0,0);
    for(const corner of c.corners)c.x.add(corner);
    c.x.multiplyScalar(.25).sub(c.pinWorld);
    c.reverse=c.r.dot(c.x)<0;
    if(c.reverse)c.r.negate();
    // 1) Swing the head-side end backward about the body's vertical axis
    //    through the pin. 2) Lower it about the haft-horizontal axis.
    c.axis.set(0,1,0).applyQuaternion(s.bodyQ);
    c.face.set(0,0,-1).applyQuaternion(s.bodyQ); // Body back.
    c.axisParent.copy(c.axis).applyQuaternion(s.worldToParent);
    c.pitchAxis.copy(c.r).cross(c.axis);
    if(c.pitchAxis.lengthSq()<1e-12)c.pitchAxis.set(1,0,0).applyQuaternion(s.bodyQ);
    c.pitchAxis.normalize().applyQuaternion(s.worldToParent);
    // A mirrored holder parent reverses the handedness of parent-space
    // rotations. Orient each axis by its measured world effect instead.
    if(shoulderClearEndMotion(holder,s,c.axisParent,c.face)<0)c.axisParent.negate();
    if(shoulderClearEndMotion(holder,s,c.pitchAxis,c.x.copy(c.axis).negate())<0)c.pitchAxis.negate();
    // Signed axes are stored in body space so the expensive grid survives facing changes.
    c.tq.copy(s.bodyToParent).invert();
    c.axisBody.copy(c.axisParent).applyQuaternion(c.tq);
    c.pitchAxisBody.copy(c.pitchAxis).applyQuaternion(c.tq);
    // An authored overlap with the head at rest is accepted; only
    // additional overlap is corrected.
    shoulderClearHeadAt(s,0,0,neutralYaw);
    const v0=shoulderClearAt(holder,s,0,0);
    c.baseline=Math.max(0,Number.isFinite(v0)?v0:0);
    if(!c.order){
      // Nodes by distance from rest; each node's inner neighbours come first.
      const ci=(NT-1)/2,cj=(NE-1)/2,order=[];
      for(let j=0;j<NE;j++)for(let i=0;i<NT;i++)order.push(j*NT+i);
      order.sort((p,q)=>(Math.abs(p%NT-ci)+Math.abs(Math.floor(p/NT)-cj))-(Math.abs(q%NT-ci)+Math.abs(Math.floor(q/NT)-cj)));
      c.order=Int16Array.from(order);
    }
    const ci=(NT-1)/2,cj=(NE-1)/2;
    for(const k of c.order){
      const i=k%NT,j=(k-i)/NT;
      let py=0,pd=0,n=0;
      if(i!==ci){const nk=k+(i>ci?-1:1);if(c.solved[nk]){py+=c.swing[nk];pd+=c.drop[nk];n++;}}
      if(j!==cj){const nk=k+(j>cj?-NT:NT);if(c.solved[nk]){py+=c.swing[nk];pd+=c.drop[nk];n++;}}
      if(n){py/=n;pd/=n;}
      c.solved[k]=1;
      if(i===ci&&j===cj)continue; // Rest node: exactly the authored pose.
      if(!shoulderClearHeadAt(s,(i-ci)*SHOULDER_BLEND_TURN_STEP,(j-cj)*SHOULDER_BLEND_ELEV_STEP,neutralYaw))continue;
      shoulderClearSolve(holder,s,py,pd,k);
      // Bound the response to the head's own motion: a pose that would need
      // the weapon to whip round faster than this keeps a little overlap
      // instead (this is what turned the gripping hand over).
      for(let pass=0;pass<2;pass++){
        if(i!==ci)shoulderClearLimit(c,k,k+(i>ci?-1:1),SHOULDER_BLEND_RATE*SHOULDER_BLEND_TURN_STEP);
        if(j!==cj)shoulderClearLimit(c,k,k+(j>cj?-NT:NT),SHOULDER_BLEND_RATE*SHOULDER_BLEND_ELEV_STEP);
      }
    }
    return true;
  }
  function shoulderClearLimit(c,k,nk,limit) {
    const dy=c.swing[k]-c.swing[nk],dd=c.drop[k]-c.drop[nk],step=Math.hypot(dy,dd);
    if(step>limit+1e-6){c.swing[k]=c.swing[nk]+dy*limit/step;c.drop[k]=c.drop[nk]+dd*limit/step;c.limited++;}
  }
  function shoulderClearBisect(holder,s,by,bd,gy,gd,k) {
    const c=s.clear;
    for(let i=0;i<10;i++){
      const my=(by+gy)/2,md=(bd+gd)/2;
      if(shoulderClearAt(holder,s,my,md)<=c.baseline){gy=my;gd=md;}else{by=my;bd=md;}
    }
    c.swing[k]=gy;c.drop[k]=gd;
  }
  // The clear (swing, drop) nearest the inner neighbours' solution: relaxed
  // toward the authored pose when that is clear, otherwise the nearest clear
  // grid point refined along the line to it. An unclearable pose (a face
  // turned onto the pin itself) keeps the neighbours' solution.
  function shoulderClearSolve(holder,s,py,pd,k) {
    const c=s.clear;
    const need=shoulderClearAt(holder,s,0,0)-c.baseline;
    if(!(need>0)){c.swing[k]=c.drop[k]=0;return;}
    // A pose that needs correcting is solved with some slack: the skinned
    // shoulder pin slides a little with the neck (the bake cannot see that),
    // and the bilinear blend between solved nodes should stay clear as well.
    const baseline=c.baseline;
    c.baseline-=Math.min(c.slack,2*need); // Grows with the need, so it adds no step next to rest.
    shoulderClearSolveTight(holder,s,py,pd,k);
    c.baseline=baseline;
  }
  function shoulderClearSolveTight(holder,s,py,pd,k) {
    const c=s.clear;
    if(shoulderClearAt(holder,s,py,pd)<=c.baseline){
      const steps=Math.ceil(Math.hypot(py,pd)/SHOULDER_CLEAR_GRID);
      let gy=py,gd=pd;
      for(let i=1;i<=steps;i++){
        const t=1-i/steps,ny=py*t,nd=pd*t;
        if(shoulderClearAt(holder,s,ny,nd)>c.baseline)return shoulderClearBisect(holder,s,ny,nd,gy,gd,k);
        gy=ny;gd=nd;
      }
      c.swing[k]=c.drop[k]=0;return;
    }
    const n=SHOULDER_CLEAR_GY*SHOULDER_CLEAR_GD;
    for(let m=0;m<n;m++){
      const y=(m%SHOULDER_CLEAR_GY)*SHOULDER_CLEAR_GRID,d=Math.floor(m/SHOULDER_CLEAR_GY)*SHOULDER_CLEAR_GRID;
      c.cand[m]=m;c.candDist[m]=((y-py)*SHOULDER_SWING_COST)**2+(d-pd)**2;
    }
    c.cand.sort((p,q)=>c.candDist[p]-c.candDist[q]);
    for(let m=0;m<n;m++){
      const g=c.cand[m],y=(g%SHOULDER_CLEAR_GY)*SHOULDER_CLEAR_GRID,d=Math.floor(g/SHOULDER_CLEAR_GY)*SHOULDER_CLEAR_GRID;
      if(shoulderClearAt(holder,s,y,d)<=c.baseline)return shoulderClearBisect(holder,s,py,pd,y,d,k);
    }
    c.infeasible++;
    c.swing[k]=py;c.drop[k]=pd;
  }
  // World displacement of the head-side haft end along dir for a small
  // parent-space rotation about axis through the pin.
  function shoulderClearEndMotion(holder,s,axis,dir) {
    const c=s.clear,end=c.reverse?s.haftStart:s.haftEnd,toWorld=holder.parent.matrixWorld;
    c.endBase.copy(end).multiply(holder.scale).applyQuaternion(holder.quaternion).add(holder.position).applyMatrix4(toWorld);
    c.q.setFromAxisAngle(axis,.01);
    c.candQ.copy(c.q).multiply(holder.quaternion);
    c.candP.copy(holder.position).sub(s.pivot).applyQuaternion(c.q).add(s.pivot);
    c.endMoved.copy(end).multiply(holder.scale).applyQuaternion(c.candQ).add(c.candP).applyMatrix4(toWorld);
    return c.endMoved.sub(c.endBase).dot(dir);
  }
  // Combined clearance rotation: swing about the vertical axis, then drop
  // about the swung drop axis. Writes c.q.
  function shoulderClearPose(s,yaw,drop) {
    const c=s.clear;
    c.yawQ.setFromAxisAngle(c.axisParent,yaw);
    c.x.copy(c.pitchAxis).applyQuaternion(c.yawQ);
    c.q.setFromAxisAngle(c.x,drop).multiply(c.yawQ);
    return c.q;
  }
  function shoulderClearAt(holder,s,yaw,drop) {
    shoulderClearPose(s,yaw,drop);
    s.clear.prior.copy(s.clear.q);
    return shoulderClearViolation(holder,s,0,null,s.clear.prior);
  }
  // Rotate about a point expressed in the holder's parent space. Unlike a
  // grip pivot, the shoulder is fixed while both hands follow the weapon.
  function rotateShoulderAtPoint(holder,pivot,axis,angle,deltaQ,offset) {
    deltaQ.setFromAxisAngle(axis,angle);
    offset.copy(holder.position).sub(pivot).applyQuaternion(deltaQ);
    holder.position.copy(pivot).add(offset);
    holder.quaternion.premultiply(deltaQ);
  }
  function resolveShoulderPivot(avatar,holderParent,percent,left,right,out) {
    const rig=avatar?.userData?.proceduralHandRig;
    if(!rig?.shoulderPositionLocal||!rig.parent||!holderParent)return false;
    if(!rig.shoulderPositionLocal('left',left)||!rig.shoulderPositionLocal('right',right))return false;
    const t=shoulderPivotPercent(percent)/100;
    out.copy(left).multiplyScalar(1-t).add(right.multiplyScalar(t));
    rig.parent.localToWorld(out);
    holderParent.worldToLocal(out);
    return [out.x,out.y,out.z].every(Number.isFinite);
  }
  // Resolve the finite physical haft in the uncorrected pose. Authored custom
  // endpoints take precedence, followed by the measured straight haft band.
  // Older weapons use the canonical sprite centerline and longitudinal bounds.
  function shoulderHaftEndpoints(mesh,toolKey,start,end,raw=false) {
    const plane=mesh?.userData?.toolPlane;
    if(!plane)return false;
    const grips=window.HobunjiHandToolGrips;
    const custom=toolKey?grips?.customGripAxisForTool?.(toolKey):null;
    if(custom?.enabled){
      start.set(custom.start.x,-custom.start.z,custom.start.y);
      end.set(custom.end.x,-custom.end.z,custom.end.y);
    }else{
      const profile=toolKey?grips?.groundProfileForTool?.(toolKey):null;
      let band=null;
      for(const candidate of profile?.segments||[]){
        if(Number.isFinite(candidate.a)&&Number.isFinite(candidate.b)&&candidate.b>candidate.a&&(!band||candidate.b-candidate.a>band.b-band.a))band=candidate;
      }
      const bounds=band||profile;
      if(bounds&&Number.isFinite(bounds.a)&&Number.isFinite(bounds.b)&&bounds.b>bounds.a){
        const x=Number.isFinite(band?.x0)&&Number.isFinite(band?.x1)?(band.x0+band.x1)/2:0;
        start.set(x,-bounds.a,0);end.set(x,-bounds.b,0);
      }else{
        const geometry=window.HeldGroundPose?.originalGeometryFor?.(plane.geometry)||plane.geometry;
        if(geometry&&!geometry.boundingBox)geometry.computeBoundingBox?.();
        const box=geometry?.boundingBox;
        if(!box||!Number.isFinite(box.min.y)||!Number.isFinite(box.max.y)||box.max.y-box.min.y<1e-7)return false;
        start.set(0,box.min.y,0);end.set(0,box.max.y,0);
      }
    }
    // Raw coordinates are persistent material coordinates in the original
    // PNG plane. Fitting may move those coordinates without reselecting them.
    if(!raw){
      shoulderHaftPointToHolder(mesh,start);
      shoulderHaftPointToHolder(mesh,end);
    }
    return start.distanceToSquared(end)>1e-12;
  }
  function shoulderHaftPointToHolder(mesh,point,fit=true){
    const plane=mesh.userData.toolPlane;
    if(fit)window.HeldGroundPose?.adjustHaftPoint?.(plane,point);
    return point.multiply(plane.scale).applyQuaternion(plane.quaternion).add(plane.position)
      .multiply(mesh.scale).applyQuaternion(mesh.quaternion).add(mesh.position);
  }
  const shoulderNeutralFrames=new WeakMap(); // Captured before any live ground/clearance adjustment.
  function captureShoulderRestNeutralFrame(holder){
    let frame=shoulderNeutralFrames.get(holder);
    if(!frame){
      frame={position:holder.position.clone(),quaternion:holder.quaternion.clone(),scale:holder.scale.clone()};
      shoulderNeutralFrames.set(holder,frame);
    }else{
      frame.position.copy(holder.position);frame.quaternion.copy(holder.quaternion);frame.scale.copy(holder.scale);
    }
    return frame;
  }
  function closestShoulderHaftPoint(reference,start,end,out,scratch) {
    scratch.copy(end).sub(start);
    const length2=scratch.lengthSq();
    if(length2<=1e-12)return false;
    out.copy(reference).sub(start);
    const t=Math.max(0,Math.min(1,out.dot(scratch)/length2));
    out.copy(start).add(scratch.multiplyScalar(t));
    return true;
  }
  // The holder has not received any head correction yet. Project the shoulder
  // onto its neutral haft in world units, then retain that same material point
  // as the pivot for BOTH rotations. No neck-dependent position is sampled.
  function resolveShoulderHaftPivot(holder,mesh,avatar,percent,toolKey,s,endpointsReady=false) {
    if(!endpointsReady&&!shoulderHaftEndpoints(mesh,toolKey,s.haftStart,s.haftEnd))return false;
    if(!resolveShoulderPivot(avatar,holder.parent,percent,s.left,s.right,s.reference))return false;
    s.shaftLocal.copy(s.haftEnd).sub(s.haftStart).multiply(holder.scale).normalize();
    for(const p of [s.haftStart,s.haftEnd]){
      p.multiply(holder.scale).applyQuaternion(holder.quaternion).add(holder.position);
      holder.parent.localToWorld(p);
    }
    holder.parent.localToWorld(s.reference);
    if(!closestShoulderHaftPoint(s.reference,s.haftStart,s.haftEnd,s.pivot,s.projection))return false;
    holder.parent.worldToLocal(s.reference);
    holder.parent.worldToLocal(s.pivot);
    return true;
  }
  function createShoulderHaftScratch(THREE) {
    return {shaftLocal:new THREE.Vector3(),pivot:new THREE.Vector3(),reference:new THREE.Vector3(),
      left:new THREE.Vector3(),right:new THREE.Vector3(),haftStart:new THREE.Vector3(),haftEnd:new THREE.Vector3(),projection:new THREE.Vector3(),
      neutralRest:new THREE.Vector3(),liveRest:new THREE.Vector3(),pinPoint:new THREE.Vector3(),pinStart:new THREE.Vector3(),pinEnd:new THREE.Vector3(),
      rawStart:new THREE.Vector3(),rawEnd:new THREE.Vector3(),pinMaterial:new THREE.Vector3(),
      authoredPin:new THREE.Vector3(),neutralLive:new THREE.Vector3(),neutralLiveBody:new THREE.Vector3(),neutralLiveFor:null,
      pinPixel:{},pinKey:null,pinFraction:0,pinBinds:0};
  }
  // Select the material coordinate once in the unturned, authored weapon
  // pose. Thereafter sample only the deforming shoulder, never reproject onto
  // the shaft because the head turned. The two coordinates are independent.
  function resolveShoulderRestAttachment(holder,mesh,avatar,percent,toolKey,s,pose,endpointsReady=false,neutralFrame=null) {
    const rig=avatar?.userData?.proceduralHandRig;
    if(!rig?.shoulderRestWorldPoints||!holder?.parent)return false;
    if(!endpointsReady&&!shoulderHaftEndpoints(mesh,toolKey,s.haftStart,s.haftEnd))return false;
    if(!rig.shoulderRestWorldPoints(shoulderPivotPercent(percent)/100,s.neutralRest,s.liveRest,s.pinPixel))return false;
    if(!shoulderHaftEndpoints(mesh,toolKey,s.rawStart,s.rawEnd,true))return false;
    const key=s.pinKey;
    // Only changes to authored anatomy/art or the stance select another
    // material coordinate. Never use fitted endpoints, live holder scale,
    // or an angle-corrected holder transform as a cache invalidation signal.
    if(!key||key.rig!==rig||key.mesh!==mesh||key.toolKey!==toolKey||key.percent!==percent||
      key.x!==pose.x||key.y!==pose.y||key.z!==pose.z||key.pitch!==pose.pitch||key.yaw!==pose.yaw||
      key.roll!==pose.roll||key.bodyYaw!==pose.bodyYaw||key.scale!==pose.scale||
      s.pinStart.distanceToSquared(s.rawStart)>1e-12||s.pinEnd.distanceToSquared(s.rawEnd)>1e-12||
      key.pixelX!==s.pinPixel.x||key.pixelY!==s.pinPixel.y||key.flipped!==s.pinPixel.flipped||key.plane!==s.pinPixel.plane){
      const frame=neutralFrame||holder;
      shoulderHaftPointToHolder(mesh,s.left.copy(s.rawStart),false).multiply(frame.scale).applyQuaternion(frame.quaternion).add(frame.position);
      shoulderHaftPointToHolder(mesh,s.right.copy(s.rawEnd),false).multiply(frame.scale).applyQuaternion(frame.quaternion).add(frame.position);
      holder.parent.localToWorld(s.left);holder.parent.localToWorld(s.right);
      s.projection.copy(s.right).sub(s.left);
      const length2=s.projection.lengthSq();
      if(length2<=1e-12)return false;
      s.pinFraction=Math.max(0,Math.min(1,s.reference.copy(s.neutralRest).sub(s.left).dot(s.projection)/length2));
      s.pinStart.copy(s.rawStart);s.pinEnd.copy(s.rawEnd);
      s.pinMaterial.copy(s.pinStart).multiplyScalar(1-s.pinFraction).add(s.right.copy(s.pinEnd).multiplyScalar(s.pinFraction));
      s.pinKey={rig,mesh,toolKey,percent,x:pose.x,y:pose.y,z:pose.z,pitch:pose.pitch,yaw:pose.yaw,roll:pose.roll,bodyYaw:pose.bodyYaw,scale:pose.scale,pixelX:s.pinPixel.x,pixelY:s.pinPixel.y,flipped:s.pinPixel.flipped,plane:s.pinPixel.plane};
      s.pinBinds++;
    }
    // Apply live sprite fitting to the exact same original material point.
    // Interpolating fitted endpoints would be wrong for piecewise contraction.
    shoulderHaftPointToHolder(mesh,s.pinPoint.copy(s.pinMaterial));
    holder.parent.worldToLocal(s.pivot.copy(s.liveRest));
    s.reference.copy(s.pivot);
    return true;
  }
  // Exact attachment equation: translation = shoulder - rotated, scaled
  // material point. The point remains coincident under every subsequent turn.
  function pinShoulderMaterialPoint(holder,point,target,scratch) {
    scratch.copy(point).multiply(holder.scale).applyQuaternion(holder.quaternion);
    holder.position.copy(target).sub(scratch);
  }
  function shoulderRestAttachmentFor(holder) {
    const s=shoulderRestCache.get(holder);
    return s?.pinActive ? {pivot:s.pivot,reference:s.reference,point:s.pinPoint,material:s.pinMaterial,fraction:s.pinFraction} : null;
  }
  function storeNeutralShoulderBodyPoint(rig, body, pixel, worldPoint, out) {
    // Do not bake a transient portrait-only tilt into the resting baseline.
    // A shared ancestor motion still cancels in the body's own frame.
    if (!rig?.copyUncomposedShoulderBodyPoint?.(body, pixel, worldPoint, out)) {
      body.worldToLocal(out.copy(worldPoint));
    }
  }
  // Use the editor's unturned-head reference even when gameplay equips while looking away.
  // Only a new binding needs this temporary sample; no additional per-frame sampling.
  function sampleShoulderRestNeutral(THREE,s,avatar,body,neck,neutralYaw,fraction,worldQ) {
    const rig=avatar.userData?.proceduralHandRig;
    if(!neck.parent||!neck.updateMatrixWorld||!neck.quaternion||!rig?.shoulderRestWorldPoints)return false;
    const n=s.neutralSample||(s.neutralSample={saved:new THREE.Quaternion(),parentInv:new THREE.Quaternion(),target:new THREE.Quaternion(),up:new THREE.Vector3(0,1,0),raw:new THREE.Vector3(),live:new THREE.Vector3(),pixel:{}});
    n.saved.copy(neck.quaternion);
    worldQ(neck.parent,n.parentInv).invert();
    n.target.setFromAxisAngle(n.up,neutralYaw).premultiply(s.bodyQ).premultiply(n.parentInv);
    Object.assign(n.pixel,s.pinPixel);n.pixel.lastLocal=null; // Do not replace the live pixel's last valid sample.
    try {
      neck.quaternion.copy(n.target);neck.updateMatrixWorld(true);
      if(!rig.shoulderRestWorldPoints(fraction,n.raw,n.live,n.pixel))return false;
      storeNeutralShoulderBodyPoint(rig,body,n.pixel,n.live,s.neutralLiveBody);
      return true;
    } finally { neck.quaternion.copy(n.saved);neck.updateMatrixWorld(true); }
  }
  function applyShoulderRest(THREE,holder,mesh,avatar,body,pose,sideHint=0,toolKey=null,neutralHeadYawRad=null,neutralFrame=null) {
    const neck=avatar?.userData?.neckRig?.neckJoint,plane=mesh?.userData?.toolPlane;
    const previousPin=holder&&shoulderRestCache.get(holder);
    if(previousPin)previousPin.pinActive=false;
    shoulderRestStats.haftFraction=null;shoulderRestStats.attachmentSource=null;shoulderRestStats.headNeutral=null;
    if(!pose?.shoulderRested||!neck||!body||!plane||!holder?.parent){
      shoulderRestStats.lastReason=pose?.shoulderRested?'waiting-for-rig':'off';
      shoulderRestStats.angleDeg=shoulderRestStats.yawDeg=shoulderRestStats.pitchDeg=0;
      return false;
    }
    let s=shoulderRestCache.get(holder);
    if(!s){
      s={...createShoulderHaftScratch(THREE),parentQ:new THREE.Quaternion(),worldToParent:new THREE.Quaternion(),holderWorldQ:new THREE.Quaternion(),headQ:new THREE.Quaternion(),bodyQ:new THREE.Quaternion(),worldToBody:new THREE.Quaternion(),bodyToParent:new THREE.Quaternion(),
        shaft:new THREE.Vector3(),normal:new THREE.Vector3(),pitchShaft:new THREE.Vector3(),pitchNormal:new THREE.Vector3(),neutralShaft:new THREE.Vector3(),axis:new THREE.Vector3(),
        deltaQ:new THREE.Quaternion(),offset:new THREE.Vector3(),pivotWorld:new THREE.Vector3(),neckOffset:new THREE.Vector3(),
        headCorners:Array.from({length:4},()=>new THREE.Vector3()),headPoints:[],neutralCorners:Array.from({length:4},()=>new THREE.Vector3()),neutralPoints:[],yawLimit:{},restYawLimit:{}};
      shoulderRestCache.set(holder,s);
    }
    s.pinActive=false;
    // A decomposed world matrix is not a valid rotation basis for a
    // nonuniform or reflected character rig. Use the same scale-free
    // quaternion hierarchy as shoulder pets and hand/foot attachments.
    const worldQ=(node,out)=>window.ProceduralLegAnimation?.worldQuaternionWithoutScale?.(node,out)||node.getWorldQuaternion(out);
    worldQ(holder.parent,s.parentQ);
    s.worldToParent.copy(s.parentQ).invert();
    s.holderWorldQ.copy(s.parentQ).multiply(holder.quaternion);
    worldQ(neck,s.headQ);
    worldQ(body,s.bodyQ);
    s.worldToBody.copy(s.bodyQ).invert();
    s.bodyToParent.copy(s.worldToParent).multiply(s.bodyQ);
    s.normal.set(0,0,1).applyQuaternion(s.headQ).applyQuaternion(s.worldToBody).normalize();
    if(!shoulderHaftEndpoints(mesh,toolKey,s.haftStart,s.haftEnd)){
      shoulderRestStats.lastReason='haft-not-ready';return false;
    }
    s.shaftLocal.copy(s.haftEnd).sub(s.haftStart).multiply(holder.scale).normalize();
    s.shaft.copy(s.shaftLocal).applyQuaternion(s.holderWorldQ).applyQuaternion(s.worldToBody);
    // The haft is a line, so use the upward end for both mirrored art and
    // deliberate end flips. Keep its local axis consistent with that sign.
    const shaftSign=s.shaft.y<0?-1:1; // Preserve orientation after resolving the finite pivot.
    if(shaftSign<0){s.shaft.negate();s.shaftLocal.negate();}
    const lead=shoulderLeadDeg(pose.shoulderLeadDeg)*Math.PI/180;
    const authoredClearance=shoulderPlaneClearance(s.shaft.dot(s.normal));
    // Authored body yaw is countered by the resting head. The editor may
    // supply its actual counter-turn when the neck preview strength differs.
    const neutralYaw=Number.isFinite(neutralHeadYawRad)?neutralHeadYawRad:-(Number(pose.bodyYaw)||0)*Math.PI/180;
    const neutralYawFit=shoulderNeutralYawCorrection(s.shaft.x,s.shaft.z,lead,neutralYaw);
    const yawSlack=shoulderYawSlack(s.shaft.x,s.shaft.z,lead,neutralYaw); // Diagnostic of the same neutral angular deadband.
    const referenceYaw=Math.atan2(s.shaft.x,s.shaft.z); // Raw authored shaft, not the generic head-plane fit.
    const yaw=shoulderYawCorrection(s.shaft.x,s.shaft.z,s.normal.x,s.normal.z,lead,neutralYaw);
    // Use exactly the previous sagittal solver at the neutral head yaw.
    // Remove horizontal head motion from its inputs so a sideways turn
    // cannot cause a pitch flip or change the neutral pitch response.
    s.pitchShaft.copy(s.shaft).applyQuaternion(s.deltaQ.setFromAxisAngle(s.axis.set(0,1,0),neutralYawFit));
    const horizontal=Math.hypot(s.normal.x,s.normal.z);
    s.pitchNormal.set(Math.sin(neutralYaw)*horizontal,s.normal.y,Math.cos(neutralYaw)*horizontal);
    // The unturned head (neutral yaw, zero pitch) is the authored rest: the
    // pitch limit only acts once the head moves past where it already was.
    const authoredPitchDot=s.pitchShaft.x*Math.sin(neutralYaw)+s.pitchShaft.z*Math.cos(neutralYaw);
    const pitch=shoulderPitchCorrection(s.pitchShaft,s.pitchNormal,lead,authoredPitchDot);
    const headTurn=Math.atan2(s.normal.x,s.normal.z)-neutralYaw;
    const headNeutral=Math.abs(Math.atan2(Math.sin(headTurn),Math.cos(headTurn)))<SHOULDER_HEAD_NEUTRAL_RAD&&Math.abs(s.normal.y)<Math.sin(SHOULDER_HEAD_NEUTRAL_RAD);
    s.neutralShaft.copy(s.shaft).applyQuaternion(s.deltaQ.setFromAxisAngle(s.axis.set(-1,0,0),pitch));
    s.shaft.applyQuaternion(s.deltaQ.setFromAxisAngle(s.axis.set(0,1,0),yaw));
    s.shaft.applyQuaternion(s.deltaQ.setFromAxisAngle(s.axis.set(-1,0,0),pitch));
    const percent=shoulderPivotPercent(pose.shoulderPivotPercent);
    shoulderRestStats.samples++;
    shoulderRestStats.leadDeg=lead*180/Math.PI;
    shoulderRestStats.pivotPercent=percent;
    shoulderRestStats.yawNeutralDeg=0; // Authored stance receives no baseline yaw correction.
    shoulderRestStats.authoredYawDeg=referenceYaw*180/Math.PI;
    shoulderRestStats.authoredYawMinDeg=shoulderRestStats.authoredYawMaxDeg=null;
    shoulderRestStats.yawSlackDeg=yawSlack*180/Math.PI;
    shoulderRestStats.headYawDeg=Math.atan2(s.normal.x,s.normal.z)*180/Math.PI;
    shoulderRestStats.clearanceDeg=authoredClearance*180/Math.PI;
    shoulderRestStats.finalClearanceDeg=shoulderRestStats.clearanceDeg;
    shoulderRestStats.angleDeg=shoulderRestStats.yawDeg=shoulderRestStats.pitchDeg=0;
    shoulderRestStats.offsetYawDeg=0;shoulderRestStats.offsetYawLimited=false;shoulderRestStats.offsetYawFeasible=true;shoulderRestStats.offsetYawConfidence=1;shoulderRestStats.neckPivotDistance=0;
    const hasSurfaceRest=typeof avatar.userData?.proceduralHandRig?.shoulderRestWorldPoints==='function';
    if(!hasSurfaceRest&&!neck.getWorldPosition&&Math.abs(yaw)<=1e-7&&pitch<=1e-7){shoulderRestStats.lastReason='authored-clearance';return false;}
    if(hasSurfaceRest){
      if(!resolveShoulderRestAttachment(holder,mesh,avatar,percent,toolKey,s,pose,true,neutralFrame)){
        shoulderRestStats.lastReason='shoulder-attachment-not-ready';return false;
      }
      // Keep the authored gap between haft and shoulder. The pin carries only
      // the shoulder's motion away from where it sat with the head unturned,
      // so a forward-facing head renders exactly the authored (rest-off) pose.
      s.authoredPin.copy(s.pinPoint).multiply(holder.scale).applyQuaternion(holder.quaternion).add(holder.position);
      // The neutral shoulder is kept in the BODY's frame. The holder's parent can be the
      // world (the player's holder is a scene child), and the head is rarely neutral in
      // shoulder-surf, so a parent-space neutral captured once stayed where the player
      // equipped the weapon: walking then added the walked distance to the pin on top of
      // the holder already following the body, and the weapon and hand left at 2x speed.
      body.updateWorldMatrix?.(true,false);
      if(s.neutralLiveFor!==s.pinKey){
        const sampled=!headNeutral&&sampleShoulderRestNeutral(THREE,s,avatar,body,neck,neutralYaw,percent/100,worldQ);
        if(!sampled)storeNeutralShoulderBodyPoint(avatar.userData.proceduralHandRig,body,s.pinPixel,s.liveRest,s.neutralLiveBody);
        s.neutralLiveFor=s.pinKey;
        s.neutralReferenceSource=sampled?'sampled-authored-neutral':'live-neutral-or-legacy';
      }else if(headNeutral){storeNeutralShoulderBodyPoint(avatar.userData.proceduralHandRig,body,s.pinPixel,s.liveRest,s.neutralLiveBody);}
      shoulderRestStats.neutralReferenceSource=s.neutralReferenceSource;
      shoulderRestStats.correctionAxisSpace='body-relative';
      holder.parent.worldToLocal(body.localToWorld(s.neutralLive.copy(s.neutralLiveBody)));
      shoulderRestStats.headNeutral=headNeutral;
      s.pivot.sub(s.neutralLive).add(s.authoredPin);
      s.reference.copy(s.pivot);
      pinShoulderMaterialPoint(holder,s.pinPoint,s.pivot,s.offset);
      s.pinActive=true;
      shoulderRestStats.haftFraction=s.pinFraction;
      shoulderRestStats.attachmentSource=s.pinPixel.source||(s.pinPixel.x===null?'anatomical-fallback':'skinned-shoulder-pixel');
      shoulderRestStats.sourcePixelX=s.pinPixel.x;shoulderRestStats.sourcePixelY=s.pinPixel.y;
      shoulderRestStats.sourceBinds=s.pinPixel.bindCount||0;shoulderRestStats.haftBinds=s.pinBinds;
      shoulderRestStats.materialX=s.pinMaterial.x;shoulderRestStats.materialY=s.pinMaterial.y;shoulderRestStats.materialZ=s.pinMaterial.z;
      shoulderRestStats.shoulderDisplacement=s.liveRest.distanceToSquared(s.neutralRest)**.5;
      // A pinned haft with a real head rectangle uses positional clearance
      // only. The angular yaw/pitch/neck-side stages below select bearing
      // branches that could swing the weapon ~180 degrees, and constrain only
      // direction, so the head could still pass through an offset haft.
      if(neck.matrixWorld&&shoulderHeadQuadWorld(avatar,neck,s.headCorners)){
        const moved=shoulderHeadClearance(THREE,holder,avatar,neck,s,lead,headNeutral,neutralYaw,percent/100);
        pinShoulderMaterialPoint(holder,s.pinPoint,s.pivot,s.offset);
        shoulderRestStats.headViolation=shoulderClearLiveViolation(holder,avatar,neck,s);
        shoulderRestStats.lastReason=moved?'shoulder-head-clearance':'shoulder-pinned';
        shoulderRestStats.angleDeg=shoulderRestStats.headClearanceDeg||0;
        shoulderRestStats.pivotX=s.pivot.x;shoulderRestStats.pivotY=s.pivot.y;shoulderRestStats.pivotZ=s.pivot.z;
        return true;
      }
    }else if(!resolveShoulderHaftPivot(holder,mesh,avatar,percent,toolKey,s,true)){
      shoulderRestStats.lastReason='shoulder-haft-not-ready';return false;
    }
    // Account for the distinct neck and weapon rotation centers AFTER the
    // existing yaw and pitch response. Limit the final shaft bearing, so
    // pitch cannot move the shaft across the same angular boundary.
    s.pivotWorld.copy(s.pivot);holder.parent.localToWorld(s.pivotWorld);
    let offsetYaw=0;
    if(neck.getWorldPosition&&Math.hypot(s.shaft.x,s.shaft.z)>1e-7){
      shoulderHeadEnvelope(avatar,neck,s.pivotWorld,s.worldToBody,s);
      const neutralRaw=Math.atan2(s.neutralShaft.x,s.neutralShaft.z);
      const neutralBearing=referenceYaw+Math.atan2(Math.sin(neutralRaw-referenceYaw),Math.cos(neutralRaw-referenceYaw));
      const expectedYaw=neutralBearing+yaw;
      const rawYaw=Math.atan2(s.shaft.x,s.shaft.z);
      const desiredYaw=rawYaw+2*Math.PI*Math.round((expectedYaw-rawYaw)/(2*Math.PI)); // Keep the known yaw branch through pitch and angle wrap.
      // Lock the side of the rest to the authored pose, not to a live
      // neck bearing. Re-select only when authoring/equipment changes.
      // This prevents a 180-degree branch reversal when the neck crosses
      // the neutral shaft line due to spine deformation.
      const key=s.yawRestKey;
      if(!key||key.avatar!==avatar||key.mesh!==mesh||key.toolKey!==toolKey||key.percent!==percent||key.lead!==lead||key.neutralYaw!==neutralYaw||key.x!==pose.x||key.y!==pose.y||key.z!==pose.z||key.pitch!==pose.pitch||key.yaw!==pose.yaw||key.roll!==pose.roll||key.scale!==pose.scale||key.bodyYaw!==pose.bodyYaw){
        s.yawRestKey={avatar,mesh,toolKey,percent,lead,neutralYaw,x:pose.x,y:pose.y,z:pose.z,pitch:pose.pitch,yaw:pose.yaw,roll:pose.roll,scale:pose.scale,bodyYaw:pose.bodyYaw};
        s.yawRestSide=0;s.yawLimit.center=undefined;
      }
      if(!s.yawRestSide&&Math.hypot(s.neckOffset.x,s.neckOffset.z)>1e-6){
        s.yawRestSide=Math.sin(Math.atan2(s.neckOffset.x,s.neckOffset.z)-referenceYaw)>=0?1:-1;
      }
      // Undo only the live lateral head turn about the NECK, not the
      // haft pivot. This reconstructs the neutral envelope at the same
      // pitch, scale and spine placement without mutating the live rig.
      const turn=Math.atan2(s.normal.x,s.normal.z)-neutralYaw;
      const c=Math.cos(turn),sn=Math.sin(turn);
      s.neutralPoints.length=0;
      for(let i=0;i<s.headPoints.length;i++){
        const p=s.headPoints[i],dx=p.x-s.neckOffset.x,dz=p.z-s.neckOffset.z;
        const neutral=s.neutralCorners[i];
        neutral.set(s.neckOffset.x+dx*c-dz*sn,p.y,s.neckOffset.z+dx*sn+dz*c);
        s.neutralPoints.push(neutral);
      }
      const limit=shoulderAuthoredYawLimit(referenceYaw,neutralBearing,desiredYaw,s.neckOffset,s.headPoints,s.neutralPoints,lead,s.yawLimit,s.restYawLimit,s.yawRestSide);
      offsetYaw=limit.correction;
      shoulderRestStats.neckPivotDistance=limit.distance;
      shoulderRestStats.offsetYawDeg=offsetYaw*180/Math.PI;
      shoulderRestStats.offsetYawLimited=Math.abs(offsetYaw)>1e-7;
      shoulderRestStats.offsetYawFeasible=limit.feasible;
      shoulderRestStats.offsetYawConfidence=limit.confidence;
      shoulderRestStats.authoredYawMinDeg=limit.distance>=1e-6?limit.authoredLo*180/Math.PI:null;
      shoulderRestStats.authoredYawMaxDeg=limit.distance>=1e-6?limit.authoredHi*180/Math.PI:null;
    }
    if(Math.abs(yaw)<=1e-7&&pitch<=1e-7&&Math.abs(offsetYaw)<=1e-7){
      shoulderRestStats.lastReason=s.pinActive?'shoulder-pinned':'authored-clearance';
      return s.pinActive;
    }
    // Both axes pass through the identical neutral material point. Convert
    // them into the holder parent once; neither is carried by the first turn.
    if(Math.abs(yaw)>1e-7){
      s.axis.set(0,1,0).applyQuaternion(s.bodyToParent);
      rotateShoulderAtPoint(holder,s.pivot,s.axis,yaw,s.deltaQ,s.offset);
    }
    if(pitch>1e-7){
      s.axis.set(-1,0,0).applyQuaternion(s.bodyToParent);
      rotateShoulderAtPoint(holder,s.pivot,s.axis,pitch,s.deltaQ,s.offset);
    }
    if(Math.abs(offsetYaw)>1e-7){
      s.axis.set(0,1,0).applyQuaternion(s.bodyToParent);
      rotateShoulderAtPoint(holder,s.pivot,s.axis,offsetYaw,s.deltaQ,s.offset);
      s.shaft.applyQuaternion(s.deltaQ.setFromAxisAngle(s.axis.set(0,1,0),offsetYaw));
    }
    // Re-solve translation from the material coordinate after all rotations,
    // rather than accumulating position changes or trusting a moved origin.
    if(s.pinActive)pinShoulderMaterialPoint(holder,s.pinPoint,s.pivot,s.offset);
    shoulderRestStats.lastReason='shoulder-character-yaw-pitch';
    shoulderRestStats.yawDeg=yaw*180/Math.PI;
    shoulderRestStats.pitchDeg=pitch*180/Math.PI;
    shoulderRestStats.angleDeg=Math.hypot(yaw+offsetYaw,pitch)*180/Math.PI;
    shoulderRestStats.finalClearanceDeg=shoulderPlaneClearance(s.shaft.dot(s.normal))*180/Math.PI;
    shoulderRestStats.pivotX=s.pivot.x;shoulderRestStats.pivotY=s.pivot.y;shoulderRestStats.pivotZ=s.pivot.z;
    return true;
  }
  function invalidateShoulderRest(holder) { if(holder) shoulderRestCache.delete(holder); }
  function shoulderRestSnapshot() { return { ...shoulderRestStats }; }

  window.SharedAttackPose = Object.freeze({
    applyShoulderRest, captureShoulderRestNeutralFrame, invalidateShoulderRest, shoulderRestSnapshot, shoulderLeadDeg, shoulderPivotPercent, shoulderPlaneClearance, shoulderAngularCorrection, shoulderYawCorrection, shoulderOffsetYawLimit, shoulderAuthoredYawLimit, shoulderYawSlack, shoulderNeutralYawCorrection, shoulderPitchCorrection, resolveShoulderPivot, createShoulderHaftScratch, resolveShoulderHaftPivot, resolveShoulderRestAttachment, pinShoulderMaterialPoint, shoulderRestAttachmentFor, closestShoulderHaftPoint, shoulderHaftEndpoints, rotateShoulderAtPoint,
    headAnchor, headFrame, placeAtMouth, anchorScaleAtPoint, poseFromHolderWorld, setToolEdgeOnDeadzone, toolEdgeOnDeadzoneDeg, setCameraProvider, getCameraPosition, createHeadFrame, mouthPixel, referenceHeadScale,
    version: 1,
    POSE_KEYS,
    SINK_KEY,
    MAX_BODY_SINK_PCT,
    idleBodySinkPct,
    IDLE_OFFHAND_POSE,
    MIRRORED_POSE_KEYS,
    STYLE_NEUTRAL_POSE,
    LEGACY_THRUST,
    LEGACY_SWEEP,
    LEGACY_CHOP_POSE,
    BRONZE_HOE_CHOP_POSE, OVERHEAD_STRIKE_ARC, strikeArcLift, isStrikePath, applyStrikePath,
    fourPhaseLerp,
    sequencedPoseLerp,
    holdFrac,
    swingTimeline,
    createSample,
    FLAIL_LENGTH_KEY, validFlailLength, flailLengthScaleAt,
    samplePose,
    sampleLegacyThrust,
    sampleLegacySweep,
    sampleSwing,
    normalizePose, HEAVY_IDLE_STANCE, migrateHeavyIdle,
    legacyProceduralEndpoints,
    bakeAuthoredEndpoint,
    effectiveDirSign,
    neutralInputForSigns,
    bakeAttackEndpoints,
    bakeStanceSequence,
  });
})();
