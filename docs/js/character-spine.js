// Character spine: a static, data-driven hunchback for portrait avatars (old
// NPCs, skeletons, Maskbound). One 0-1 `hunch` value (plus an optional lateral
// `sway`) is the whole input; this module turns it into a curve every rig layer
// reads, so they all bend the same amount without knowing about each other:
//
//   spline         7 nodes (SPLINE_NODES) from the character's posterior (node 0,
//                  pinned to the local root: x = 0, z = 0) to the neck (node 6),
//                  and nothing else: no torso bone, no spine bone. The portrait
//                  skin (png-plane-avatar.js) is weighted to the nodes by height,
//                  so the PNG follows the curve. A hunch curls the spline with an
//                  profile that keeps curving forward all the way to the neck
//                  (the lean only ever increases up the spline, so the head
//                  hangs out in front), with the vertical compression tapering
//                  toward the neck so it meets the rigid head and shoulders
//                  without a step; the nodes sweep down AND forward (+z), and
//                  sideways with a sway, naturally off the local root's
//                  x = 0, z = 0.
//   shoulders,     the shoulder anchors and the attack-orbit centre keep their 2D
//   orbit          portrait coordinates and ride the same curve (`deformAt`):
//                  the orbit centre moves precisely with the shoulders.
//   neckDrop       extra head drop on top of the spline (the head bone), so the
//                  spline's vertical drop + head = HobunjiCharacterRigScale's age
//                  hunch and an NPC's authored aging.hunch keeps its head position.
//   stanceScale    multiplier on idle foot X (ProceduralLegAnimation), a wider
//                  base to carry the forward-heavy torso.
//   strideScale    multiplier on stride length (ProceduralLegAnimation).
//
// Nothing here animates: the hunch is fixed per character. Sources, in order:
//   * an explicit `spine` (number or { hunch, sway, kyphosis }) on options/profile/
//     appearance/npcRecord — enemy-loadouts.json rules carry `spine`;
//   * otherwise the NPC database's appearance.aging.hunch (via
//     HobunjiCharacterRigScale.ageFor).
// All distances are in the avatar's own unscaled plane units (the unit of
// headOffsetY's model height), so they ride the whole-rig scale like it does.
(() => {
  'use strict';

  const FALLBACK_NECK_DROP = 0.25; // HobunjiCharacterRigScale.maxAgeHunchFraction when that module is absent (tools/tests).
  const SHOULDER_DROP_RATIO = 1; // The spline carries this share of the total head drop at its neck-base node; the head bone supplies any rest. 1: nothing for the head bone to fight the spline over.
  const WAIST_BELOW_NECK = 0.42; // Fallback only: with no authored posterior the spline starts this far (fraction of model height) below the neck base.
  const NECK_CONTACT_PIXELS = 2.5; // The seven-node spine ends just below the head's last opaque source pixel; the independent neck placement bone may not span an entire shoulder or torso.
  const SPLINE_NODES = 7; // Posterior (0) ... neck base (6).
  const SEGMENTS = SPLINE_NODES - 1;
  const DEFAULT_KYPHOSIS = 0.5; // The look before kyphosis is authored: a moderate forward hook.
  const KYPHOSIS_FORWARD = 1.6; // Kyphosis 1 swings the neck base forward by this much per unit of its vertical drop (the default 0.5 gives 0.8): the portrait is a flat card, so this is a look, not a length to preserve.
  const KYPHOSIS_HOOK = 2; // Kyphosis sets how late the forward lean comes: the lean follows t^(1 + KYPHOSIS_HOOK * kyphosis), so a high setting keeps the back nearly straight and hooks the neck forward, a low one leans evenly.
  const DROP_TAPER = 0.6; // The vertical drop is spread with a taper that eases toward the neck base (slope 1 - DROP_TAPER there, so the compression meets the rigid head and shoulders without a step) and concentrates in the lower back.
  const MAX_DROP_OF_SPAN = 0.6; // The neck base never drops more than this share of the posterior-to-neck span.
  const STANCE_WIDEN = 0.5; // Fully hunched: feet 50% farther from the centreline.
  const STRIDE_WIDEN = 0.3; // Fully hunched: strides 30% longer, a lurching reach rather than a shuffle.

  const clamp01 = value => Math.max(0, Math.min(1, value));
  const asNumber = value => (value == null || value === '' ? NaN : Number(value));
  const smoothstep01 = t => { const x = clamp01(t); return x * x * (3 - 2 * x); };

  function explicitSpine(source) {
    if (typeof source === 'number') return { hunch: source, sway: NaN, kyphosis: NaN };
    if (!source || typeof source !== 'object') return { hunch: NaN, sway: NaN, kyphosis: NaN };
    const candidates = [
      source.spine,
      source.profile?.spine,
      source.appearance?.spine,
      source.profile?.appearance?.spine,
      source.npcRecord?.spine,
      source.npcRecord?.appearance?.spine,
      source.avatarRoot?.userData?.hobunjiSpine,
    ];
    for (const candidate of candidates) {
      const object = candidate && typeof candidate === 'object';
      const hunch = asNumber(object ? candidate.hunch : candidate);
      if (Number.isFinite(hunch)) return { hunch, sway: object ? asNumber(candidate.sway) : NaN, kyphosis: object ? asNumber(candidate.kyphosis) : NaN };
    }
    const speciesId = String(source.speciesId || source.species || source.appearance?.speciesId || source.appearance?.species
      || source.profile?.speciesId || source.profile?.species || source.profile?.appearance?.speciesId
      || source.profile?.fighter?.speciesId || source.npcRecord?.appearance?.speciesId
      || source.avatarRoot?.userData?.speciesId || '').trim().toLowerCase().replace(/_/g, '-');
    if (speciesId === 'longoran') {
      const gender = source.gender || source.appearance?.gender || source.profile?.gender || source.profile?.appearance?.gender
        || source.npcRecord?.appearance?.gender || 'male';
      const defaults = window.HobunjiLongoranSpecies?.spineFor?.(gender) || window.HobunjiLongoranSpecies?.spineProfile;
      if (defaults) return { hunch: asNumber(defaults.hunch), sway: asNumber(defaults.sway), kyphosis: asNumber(defaults.kyphosis) };
    }
    return { hunch: NaN, sway: NaN, kyphosis: NaN };
  }

  // 0-1 hunch for whatever the caller has (options bag, profile, roster, number).
  function hunchFor(source) {
    const explicit = explicitSpine(source).hunch;
    if (Number.isFinite(explicit)) return clamp01(explicit);
    const rigScale = window.HobunjiCharacterRigScale;
    if (source && typeof source === 'object' && typeof rigScale?.ageFor === 'function') return clamp01(rigScale.ageFor(source));
    return 0;
  }

  // -1..1 lateral sway (+x), 0 unless a spine explicitly authors one.
  function swayFor(source) {
    const sway = explicitSpine(source).sway;
    return Number.isFinite(sway) ? Math.max(-1, Math.min(1, sway)) : 0;
  }

  // 0-1 kyphosis: how far (and how late) the upper back hooks forward, independent of how far it stoops. From an explicit spine; for an NPC also
  // from its authored aging block (appearance.aging.kyphosis); DEFAULT_KYPHOSIS otherwise.
  function kyphosisFor(source) {
    const explicit = explicitSpine(source).kyphosis;
    if (Number.isFinite(explicit)) return clamp01(explicit);
    if (source && typeof source === 'object') {
      for (const aging of [source.aging, source.profile?.aging, source.appearance?.aging, source.npcRecord?.appearance?.aging, source.profile?.appearance?.aging]) {
        const value = asNumber(aging?.kyphosis);
        if (Number.isFinite(value)) return clamp01(value);
      }
    }
    return DEFAULT_KYPHOSIS;
  }

  function neckDropMax() {
    const max = Number(window.HobunjiCharacterRigScale?.maxAgeHunchFraction);
    return Number.isFinite(max) && max > 0 ? max : FALLBACK_NECK_DROP;
  }

  // Every derived number for a hunch. Drops are positive fractions of model height.
  function profileFor(hunch, sway = 0, kyphosis = DEFAULT_KYPHOSIS) {
    const h = clamp01(Number(hunch) || 0);
    const totalDrop = h * neckDropMax(); // Where the head ends up: the NPC age-hunch amount.
    const shoulderDrop = totalDrop * SHOULDER_DROP_RATIO; // The vertical drop of the spline's neck-base node.
    return {
      hunch: h,
      sway: Math.max(-1, Math.min(1, Number(sway) || 0)),
      kyphosis: Number.isFinite(Number(kyphosis)) ? clamp01(Number(kyphosis)) : DEFAULT_KYPHOSIS,
      neckDrop: totalDrop - shoulderDrop, // Extra head drop applied at the head bone, on top of the spline's.
      totalNeckDrop: totalDrop,
      shoulderDrop,
      stanceScale: 1 + h * STANCE_WIDEN,
      strideScale: 1 + h * STRIDE_WIDEN,
    };
  }

  // The character's posterior (hip) anchor in the skinned plane's own frame, resolved exactly as the procedural legs resolve their hip: the
  // shared attachment-rig resolver (authored percent-of-height-from-floor, else the hand-anchor fallback), looked up by the exact species key.
  // That is a floor-relative height; the plane sits modelHeight/2 above the floor, shifted by the portrait's vertical placement
  // (png-plane-avatar.js: floorY = modelHeight/2 + assemblyY + planeY). Null when the resolver is unavailable.
  function posteriorLocalY({ speciesId, gender, modelHeight, placementRatio = 0.5, handAttachY }) {
    const key = id => String(id || '').trim().toLowerCase().replace(/[’']/g, '').replace(/_/g, '-').replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
    const g = String(gender || '').toLowerCase() === 'female' ? 'female' : 'male';
    const rule = window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.characters?.[`${key(speciesId)}::${g}`]?.posteriorRule || null;
    const floorY = window.HOBUNJI_ATTACHMENT_RIG_MATH?.characterPosteriorY?.(rule, modelHeight, handAttachY);
    if (!Number.isFinite(floorY) || !(modelHeight > 0)) return null;
    return floorY - modelHeight / 2 - (Number(placementRatio) - 0.5) * modelHeight;
  }

  // The last spine bone, not the long shoulder-to-head separation, owns the
  // portrait up to the actual base-head bottom. Reserve only 2.5 SOURCE pixels
  // for the independent head-placement/neck rotation hierarchy; distribute
  // everything below this contact across all seven spline nodes.
  // Hand-shoulder anchors are not neck bases: using them here previously left
  // an enormous, sparsely skinned pseudo-neck between the shoulders and skull.
  function neckBaseLocal({ modelHeight, neckX = 0, neckY, posteriorY, pixelHeight = 200 }) {
    const height = Number(modelHeight); // Unscaled portrait model height used to convert actual source pixels to rig-space units.
    const pivotY = Number(neckY); // Bottom of the undecorated, unscaled head sprite in the skinned plane's own coordinate frame.
    const sourceHeight = Number(pixelHeight); // Source portrait height, not current mesh density or CSS display size.
    if (!(height > 0) || !Number.isFinite(pivotY)) return { x: Number(neckX) || 0, y: pivotY };
    const gap = NECK_CONTACT_PIXELS * height / (sourceHeight > 0 ? sourceHeight : 200); // Tiny rest connection even on 512/2048px art.
    const posteriorGap = Number.isFinite(posteriorY) && posteriorY < pivotY
      ? (pivotY - posteriorY) * .25 : gap; // Keep the top of the spline above a very high/implausible hip anchor.
    return { x: Number(neckX) || 0, y: pivotY - Math.min(gap, posteriorGap) };
  }

  // The original authored shoulder line remains authoritative for hands,
  // weapon-orbit projections and cloth attachment, but it is no longer the
  // endpoint of the portrait's spine skin. This separation prevents the new
  // skull-high spline tip from pulling the attack orbit up to the chin.
  function shoulderLocal({ speciesId, gender, modelHeight, placementRatio = 0.5, neckX = 0, neckY, posteriorY }) {
    const height = Number(modelHeight); // Same floor-to-portrait conversion used by hand shoulder sockets and the posterior.
    const fallback = { x: Number(neckX) || 0, y: neckY - .08 * height }; // Keeps skeletons without authored shoulders on their previous shoulder line.
    if (!(height > 0) || !Number.isFinite(neckY)) return fallback;
    const key = id => String(id || '').trim().toLowerCase().replace(/[’']/g, '').replace(/_/g, '-').replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
    const g = String(gender || '').toLowerCase() === 'female' ? 'female' : 'male';
    const anchors = window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.characters?.[`${key(speciesId)}::${g}`]?.anchors; // Shared authored shoulder anchor pairs, never painted head proxies.
    const left = anchors?.leftHandShoulder?.position, right = anchors?.rightHandShoulder?.position;
    if (![left?.x, left?.y, right?.x, right?.y].every(value => Number.isFinite(Number(value)))) return fallback;
    const y = (Number(left.y) + Number(right.y)) / 2 - height / 2 - (Number(placementRatio) - .5) * height; // Convert floor-relative shoulder Y into the skinned plane.
    const floor = Number.isFinite(posteriorY) ? posteriorY : neckY - WAIST_BELOW_NECK * height;
    const plausible = y < neckY - .01 * height && y > floor + .15 * height; // Reject physically impossible profile anchors.
    return plausible ? { x: (Number(left.x) + Number(right.x)) / 2, y } : fallback;
  }

  // Where the spline starts (the posterior); falls back to a fixed stretch below the neck when the posterior is unknown or implausible.
  const waistFor = (neckY, modelHeight, posteriorY) =>
    Number.isFinite(posteriorY) && posteriorY < neckY - 0.1 * modelHeight ? posteriorY : neckY - WAIST_BELOW_NECK * modelHeight;

  // Rest-pose layout of the spline: SPLINE_NODES points evenly spaced from the posterior (pinned to the local root, x = 0, z = 0) to the neck
  // base. `nodes` are plane-local; `offsets[k]` is node k relative to node k - 1, which is how the node bones chain (the first offset entry is
  // unused). The head-turn bone, whose pivot is wherever the species' head puts it (the pivot), hangs off the last node at that offset.
  function layoutFor(baseX, baseY, modelHeight, posteriorY, pivotX = baseX, pivotY = baseY) {
    const waistY = waistFor(baseY, modelHeight, posteriorY);
    const nodes = [], offsets = [];
    for (let k = 0; k < SPLINE_NODES; k++) {
      const t = k / SEGMENTS;
      nodes.push({ x: baseX * t, y: waistY + (baseY - waistY) * t, z: 0 });
      offsets.push(k === 0 ? { x: 0, y: 0, z: 0 } : { x: nodes[k].x - nodes[k - 1].x, y: nodes[k].y - nodes[k - 1].y, z: 0 });
    }
    return { nodes, offsets, neck: { x: pivotX - baseX, y: pivotY - baseY, z: 0 } };
  }

  // Skin weights of a rest-pose point at plane-local height y: the two neighbouring spline nodes (a, a + 1) and the share of the upper one.
  // Linear, so every segment foreshortens uniformly and the vertical squash follows the node pitch smoothly instead of pulsing node to node.
  // Everything below the posterior rides node 0 and everything above the neck base rides the last node. Writes into `out` to stay
  // allocation-free for per-vertex and per-frame callers.
  function nodeWeightsAt(y, baseY, modelHeight, posteriorY, out = {}) {
    const lo = waistFor(baseY, modelHeight, posteriorY);
    const s = clamp01((y - lo) / (baseY - lo)) * SEGMENTS;
    const a = Math.min(SEGMENTS - 1, Math.floor(s));
    out.a = a; out.b = a + 1; out.wb = s - a;
    return out;
  }

  // Curls the rest spline by the profile and returns each node's displacement from its rest position (plane-local, node 0 pinned at {0,0,0}).
  // The curl is a smooth curve through the nodes, shaped per axis rather than by a bent chain of fixed-length bones (the portrait is a flat
  // card, there are no lengths to preserve, and a fixed length forced the top segments flat and squashed the shoulders):
  //   down     profile.shoulderDrop * modelHeight at the neck base, spread with a taper that eases toward the neck (the compression is gentle
  //            there and concentrates in the lower back), so it meets the rigid head and shoulders without a step;
  //   forward  profile.kyphosis * KYPHOSIS_FORWARD times that drop, as a convex curve (t to the power 1 + KYPHOSIS_HOOK * kyphosis): the lean only
  //            ever increases up the spline, so the spine keeps curving forward to the neck base and the head hangs out in front; kyphosis sets
  //            both how far and how late (0: no forward curl at all, a pure stoop; 1: a straight back with the neck hooked far forward);
  //   sideways the same convex curve, scaled by profile.sway (+x).
  // The neck base always reaches its drop exactly (no curl cap), limited only to MAX_DROP_OF_SPAN of the span so it can never invert.
  function solveCurve(profile, layout, modelHeight) {
    const rest = layout.nodes;
    const span = rest[SEGMENTS].y - rest[0].y;
    const drop = Math.min((profile.shoulderDrop || 0) * modelHeight, MAX_DROP_OF_SPAN * Math.max(0, span));
    const sway = Number(profile.sway) || 0;
    const kyphosis = Number.isFinite(Number(profile.kyphosis)) ? clamp01(Number(profile.kyphosis)) : DEFAULT_KYPHOSIS;
    const forward = drop * KYPHOSIS_FORWARD * kyphosis, hook = 1 + KYPHOSIS_HOOK * kyphosis;
    const displacement = Array.from({ length: SPLINE_NODES }, () => ({ x: 0, y: 0, z: 0 }));
    if (!(drop > 0)) return displacement; // An upright character is exactly the rest pose.
    for (let k = 1; k < SPLINE_NODES; k++) {
      const t = k / SEGMENTS;
      const down = t + DROP_TAPER * t * (1 - t); // 0 at the posterior, 1 at the neck base, slope 1 - DROP_TAPER there.
      const lean = Math.pow(t, hook); // Convex: the forward lean keeps increasing up the spline.
      displacement[k] = { x: sway * forward * lean, y: -drop * down, z: forward * lean };
    }
    return displacement;
  }

  // Stable, independent joint targets for blunt injury. Generate once per actor seed,
  // not per recovery tick: the damage changes amplitude, never rolls a new pose.
  function injuryPattern(seed) {
    let x=(seed^0x8bf3a69d)>>>0;
    const signed=()=>{x=(Math.imul(x,1664525)+1013904223)>>>0;return x/2147483648-1;};
    return Array.from({length:SPLINE_NODES},(_,k)=>k===0?{x:0,y:0,z:0}:{x:signed(),y:signed(),z:signed()});
  }

  function addInjury(curve,layout,injury,modelHeight,forwardSign) {
    if(!injury?.amount)return; // Ordinary authored spines pay only this branch.
    // Bound vertical noise by the narrowest already-solved interval, including
    // neck reach and age hunch. Opposite offsets cannot invert adjacent nodes.
    let gap=Infinity;
    for(let k=1;k<SPLINE_NODES;k++)gap=Math.min(gap,layout.nodes[k].y+curve[k].y-layout.nodes[k-1].y-curve[k-1].y);
    const horizontal=modelHeight*.15*injury.amount,vertical=Math.max(0,gap)*.42*injury.amount; // Full injury amplitude in local model units.
    for(let k=1;k<SPLINE_NODES;k++){
      const d=injury.pattern[k],c=curve[k];
      c.x+=d.x*horizontal;c.y+=d.y*vertical;c.z+=d.z*horizontal*forwardSign;
    }
  }

  // The rig owns the additive injury channel, so ordinary neck-reach/head-scale
  // re-solves retain it. The shared authored profile keeps its original gait,
  // hunch, kyphosis and reach; only the evaluated spline changes.
  function setInjury(rig,profile,modelHeight,pattern,amount) {
    if(!rig||!profile)return false;
    const previous=rig.bluntDisplacement; // Roll back the channel if an absolute pose currently owns the bones.
    if(amount>0)rig.bluntDisplacement={pattern,amount:clamp01(amount)};
    else delete rig.bluntDisplacement;
    if(applyToRig(rig,profile,modelHeight))return true;
    if(previous)rig.bluntDisplacement=previous;else delete rig.bluntDisplacement;
    return false;
  }

  // Applies the profile to a neck rig's spline nodes (or each { front, back } pair, the rear skin being the same card turned around, so its
  // x and z run the other way), and records the curve on the profile for the point deformation below. `modelHeight` is the unscaled plane
  // height. Each node bone remembers its rest offset (userData.hobunjiSplineRest) so reapplying never accumulates.
  function applyToRig(rig, profile, modelHeight) {
    const nodes = rig?.splineNodes;
    if (!nodes || !profile || !(modelHeight > 0)) return false;
    const skins = Array.isArray(nodes) ? [[nodes, 1]] : [[nodes.front, 1], [nodes.back, -1]];
    const compositor = window.ActorRigCompositor; // Authoritative spline solver; no historical snapshot teardown.
    if (compositor) {
      for (const [bones] of skins) {
        if (!bones) continue;
        for (let k = 1; k < SPLINE_NODES; k++) {
          const bone = bones[k];
          if (bone?.position && !compositor.canWriteSolvedTransform(bone, 'position')) return false;
        }
      }
    } // Preflight both skins before changing the curve or any bone.
    const neckX = Number(rig.neckLocal?.x) || 0, neckY = Number(rig.neckLocal?.y) || 0; // The head-turn pivot.
    const baseX = Number.isFinite(rig.spineBase?.x) ? rig.spineBase.x : neckX, baseY = Number.isFinite(rig.spineBase?.y) ? rig.spineBase.y : neckY; // Where the spline ends.
    const posteriorY = Number.isFinite(rig.spinePosteriorY) ? rig.spinePosteriorY : null;
    const layout = layoutFor(baseX, baseY, modelHeight, posteriorY, neckX, neckY);
    const curve = solveCurve(profile, layout, modelHeight);
    // The Full Character Scale lineup uses the reverse-facing 3D anatomy convention
    // for feet and spine. This sign belongs to its *preview rig only*, never the
    // shared profile or gameplay defaults. Keep generated spine skin, hand/orbit
    // projection and the visible seven-node guide on the exact same curve.
    const previewForwardSign = rig.previewForwardSign === -1 ? -1 : 1; // Set only by the comparison lineup; controls the Z deformation below.
    if (previewForwardSign < 0) for (let k = 1; k < SPLINE_NODES; k++) curve[k].z *= -1;
    const requestedReach = Number(rig.neckReachY) || 0; // The scaled head bottom plus authored head height, resolved before hunch.
    const restSpan = layout.nodes[SEGMENTS].y - layout.nodes[0].y; // All additional head reach belongs to the spine, never to a long neck bone.
    const hunchDrop = Math.max(0, -(Number(curve[SEGMENTS]?.y) || 0)); // The selected hunch has already consumed part of the spine's available vertical span.
    const safeReach = restSpan > 0 ? Math.max(-Math.max(0, restSpan * .8 - hunchDrop), requestedReach) : requestedReach; // Even maximum age hunch plus negative head offset cannot invert the rest spline.
    for (let k = 1; k < SPLINE_NODES; k++) curve[k].y += safeReach * (k / SEGMENTS); // Skin the entire intervening column through the real spine nodes.
    addInjury(curve,layout,rig.bluntDisplacement,modelHeight,previewForwardSign); // Compose before both skins and shoulder/orbit projection consume the curve.
    rig.neckReachAppliedY = safeReach; // Mobile diagnostic distinguishes requested scale/offset from the physically possible compression.
    rig.appliedSpineProfile = profile; // Later head-scale slider edits retain the current hunch, sway and kyphosis rather than resetting it.
    for (const [bones, sign] of skins) {
      if (!bones) continue;
      for (let k = 1; k < SPLINE_NODES; k++) {
        const bone = bones[k];
        if (!bone?.position) continue;
        bone.userData ||= {};
        const rest = bone.userData.hobunjiSplineRest ||= { x: bone.position.x, y: bone.position.y, z: bone.position.z };
        const step = { x: curve[k].x - curve[k - 1].x, y: curve[k].y - curve[k - 1].y, z: curve[k].z - curve[k - 1].z };
        const x = rest.x + sign * step.x, y = rest.y + step.y, z = rest.z + sign * step.z;
        if (compositor) compositor.setSolvedVector(bone, 'position', x, y, z);
        else bone.position.set(x, y, z); // Standalone authoring pages without the gameplay compositor.
        bone.updateMatrix?.();
      }
    }
    Object.assign(profile, { curve, neckX, neckY, baseX, baseY, posteriorY, modelHeight, previewForwardSign, neckReachY: safeReach, blendHeight: rig.skinnedPlane?.geometry?.userData?.blendHeight || rig.blendHeight || null }); // Shoulder/weapon projections use the same neck band as the active GPU mesh, even after density changes.
    const shoulderY = Number.isFinite(rig.shoulderLocalY) ? rig.shoulderLocalY : baseY; // The upper spine is now near the skull, but the held-item orbit must remain at the actual shoulder line.
    profile.orbitOffset = deformAt(profile, shoulderY, {}); // Keep weapon/hands anchored to authored shoulders while the spine skins higher up.
    return true;
  }

  // Apply head-size / authored head-height reach BEFORE hunch is generated.
  // Alters only the real spine nodes, not the short head-offset bone. Geometry
  // stays bound to the original rest pose and weights, avoiding expensive
  // re-tessellation and shader changes while dragging the Head slider.
  function applyNeckReach(rig, reachY, modelHeight, hunch = null) {
    if (!rig?.splineNodes || !(modelHeight > 0)) return false;
    rig.neckReachY = Number.isFinite(Number(reachY)) ? Number(reachY) : 0; // Requested stretch of the spine toward the newly scaled skull.
    const previous = rig.appliedSpineProfile; // Retains authored sway/kyphosis when age or scale changes are reapplied.
    const next = hunch == null ? (previous || profileFor(0))
      : profileFor(hunch, previous?.sway || 0, previous?.kyphosis ?? DEFAULT_KYPHOSIS);
    return applyToRig(rig, next, modelHeight); // Idempotently rebuilds all bone offsets from their original authored rest positions.
  }

  // How far a rest-pose point at plane-local height y is carried by the curve: { x, y, z } in plane-local units (all 0 for an upright
  // character). Skin blend: the two neighbouring nodes for the body share, the last node for the head share (the head bones sit on it), using
  // the same short, base-head-anchored neck falloff as the skin.
  const weightScratch = {};
  function deformAt(profile, y, out = {}) {
    out.x = out.y = out.z = 0;
    const curve = profile?.curve;
    if (!curve) return out;
    const { neckY, baseY, modelHeight, posteriorY } = profile;
    const w = nodeWeightsAt(y, baseY, modelHeight, posteriorY, weightScratch);
    const blend = Math.max(modelHeight * 0.0001, Number(profile.blendHeight) || modelHeight * .30); // Match the active portrait's broad turn falloff.
    const below = blend > modelHeight * .05 ? .55 : 1; // Same legacy curve as PNGPlaneAvatar.neckBlendWeight, including narrow diagnostic overrides.
    const head = window.PNGPlaneAvatar?.neckBlendWeight?.(y, neckY, blend, modelHeight)
      ?? smoothstep01((y - (neckY - blend * below)) / blend); // Standalone spine tests and older tools retain the same fallback.
    const a = curve[w.a], b = curve[w.b], last = curve[SEGMENTS];
    out.x = (1 - head) * (a.x + (b.x - a.x) * w.wb) + head * last.x;
    out.y = (1 - head) * (a.y + (b.y - a.y) * w.wb) + head * last.y;
    out.z = (1 - head) * (a.z + (b.z - a.z) * w.wb) + head * last.z;
    return out;
  }

  // "Show bones" overlay for the portrait skin: the spline itself, drawn as children of the skinned plane so the nodes sit in the bones' own
  // frame and show the curl as it is. Posterior (the root) green, the five middle nodes orange, the neck node violet. The leg solver owns the
  // toggle (ProceduralLegAnimation.showBones): it calls sync(visible) every frame, so the guides appear with the leg guides, upright or not.
  function makeBoneGuides(THREE, rig) {
    const plane = rig?.skinnedPlane;
    const nodes = Array.isArray(rig?.splineNodes) ? rig.splineNodes : rig?.splineNodes?.front;
    if (!plane?.isObject3D || !nodes || nodes.length < SPLINE_NODES) return null;
    plane.geometry?.computeBoundingBox?.();
    const box = plane.geometry?.boundingBox;
    const H = box ? box.max.y - box.min.y : 0.9;
    const group = new THREE.Group();
    group.name = 'spine_bone_guides';
    group.visible = false;
    group.frustumCulled = false;
    const materials = [], geometries = [];
    const guideMaterial = (color, opacity) => {
      const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false });
      materials.push(material);
      return material;
    };
    const rootColor = 0x6fd17f, nodeColor = 0xff9f1a, neckColor = 0xc77dff;
    const cylinderGeometry = new THREE.CylinderGeometry(0.012 * H / 0.9, 0.015 * H / 0.9, 1, 8);
    const jointGeometry = new THREE.SphereGeometry(0.021 * H / 0.9, 10, 8);
    geometries.push(cylinderGeometry, jointGeometry);
    const guideBones = [], guideJoints = [];
    for (let k = 0; k < SPLINE_NODES; k++) {
      const joint = new THREE.Mesh(jointGeometry, guideMaterial(k === 0 ? rootColor : k === SEGMENTS ? neckColor : nodeColor, 0.85));
      joint.renderOrder = 43; joint.frustumCulled = false; group.add(joint); guideJoints.push(joint);
      if (k > 0) {
        const bone = new THREE.Mesh(cylinderGeometry, guideMaterial(nodeColor, 0.62));
        bone.renderOrder = 42; bone.frustumCulled = false; group.add(bone); guideBones.push(bone);
      }
    }
    const headPivot = rig.headOffsetJoint || null; // Shared game head-placement bone; its current position is the actual neck endpoint after authored adjustments.
    const pivotJoint = headPivot ? new THREE.Mesh(jointGeometry, guideMaterial(0x57d9ff, 0.95)) : null; // Cyan endpoint distinguishes the moving skull attachment from the violet spine tip.
    const pivotLink = headPivot ? new THREE.Mesh(cylinderGeometry, guideMaterial(0xc77dff, 0.8)) : null; // Shows the physical connection between the spine tip and the adjusted neck pivot.
    if (pivotJoint && pivotLink) {
      pivotJoint.name = 'spine_scaled_head_attachment'; pivotJoint.renderOrder = 44; pivotJoint.frustumCulled = false;
      pivotLink.name = 'spine_neck_connection'; pivotLink.renderOrder = 43; pivotLink.frustumCulled = false;
      group.add(pivotJoint, pivotLink);
    }
    const points = Array.from({ length: SPLINE_NODES }, () => new THREE.Vector3());
    const pivotPoint = new THREE.Vector3(); // Reused in sync() so the overlay remains allocation-free while dragging a scale slider.
    const pivotDirection = new THREE.Vector3(); // Reused direction vector for the colored neck connector.
    plane.add(group);
    let visible = false;
    return {
      group,
      sync(show) {
        if (show !== visible) { visible = !!show; group.visible = visible; }
        if (!visible) return;
        points[0].copy(nodes[0].position); // The first node is a child of the plane, the frame the guides live in; the rest chain by local offset (no node carries rotation or scale).
        for (let k = 1; k < SPLINE_NODES; k++) points[k].copy(points[k - 1]).add(nodes[k].position);
        for (let k = 0; k < SPLINE_NODES; k++) {
          guideJoints[k].position.copy(points[k]);
          if (k === 0) continue;
          const from = points[k - 1], to = points[k], bone = guideBones[k - 1];
          const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z, length = Math.hypot(dx, dy, dz);
          bone.position.set((from.x + to.x) / 2, (from.y + to.y) / 2, (from.z + to.z) / 2);
          bone.scale.set(1, Math.max(1e-4, length), 1);
          bone.quaternion.setFromUnitVectors(bone.up, new THREE.Vector3(dx, dy, dz).multiplyScalar(1 / Math.max(1e-6, length)));
        }
        if (pivotJoint && pivotLink) {
          const tip = points[SPLINE_NODES - 1]; // Actual last spine bone in the same skinned-plane frame as the guides.
          pivotPoint.copy(tip).add(headPivot.position);
          if (rig.neckJoint?.position) pivotPoint.add(rig.neckJoint.position); // A future post-scale neck correction moves this endpoint too.
          pivotJoint.position.copy(pivotPoint);
          pivotLink.position.copy(tip).add(pivotPoint).multiplyScalar(0.5);
          pivotDirection.copy(pivotPoint).sub(tip);
          const length = Math.max(1e-5, pivotDirection.length());
          pivotLink.scale.set(1, length, 1);
          pivotLink.quaternion.setFromUnitVectors(pivotLink.up, pivotDirection.multiplyScalar(1 / length));
        }
      },
      dispose() {
        group.parent?.remove(group);
        for (const geometry of geometries) geometry.dispose?.();
        for (const material of materials) material.dispose?.();
      },
    };
  }

  const resolve = source => profileFor(hunchFor(source), swayFor(source), kyphosisFor(source));

  // Stores the profile on an avatar root for the layers that read it live (shoulder aim); null when upright.
  function bind(root, source) {
    const profile = resolve(source);
    if (!root?.userData) return profile;
    const rig = root.userData.neckRig; // The portrait may have a stretched upper spine even when it has no age hunch.
    const reachProfile = Math.abs(Number(rig?.neckReachAppliedY) || 0) > 1e-9 ? rig?.appliedSpineProfile : null; // Active head-scale/height stretch still affects held-item and hand projections.
    if (profile.hunch > 0) root.userData.hobunjiSpine = profile;
    else if (reachProfile) root.userData.hobunjiSpine = reachProfile; // Preserve the already-solved shoulder orbit for a straight but extended spine.
    else delete root.userData.hobunjiSpine;
    return profile;
  }

  function fromRoot(node) {
    for (let current = node; current; current = current.parent) {
      const spine = current.userData?.hobunjiSpine;
      if (spine) return spine;
    }
    return null;
  }

  // World displacement of the attack-orbit centre (the shoulder line, carried by the curve) for a body with the given whole-rig scales:
  // { x: sideways, y: vertical (negative = lower), z: forward }, in the pose frame HobunjiSpeciesPoseScale.transformPosePoint works in
  // (z follows the width scale, like the rest of the rig). Null for an upright character.
  function orbitOffsetWorld(spine, rigScaleX = 1, rigScaleY = 1) {
    const offset = spine?.orbitOffset;
    if (!offset || (!offset.x && !offset.y && !offset.z)) return null;
    const sx = Number(rigScaleX) > 0 ? Number(rigScaleX) : 1, sy = Number(rigScaleY) > 0 ? Number(rigScaleY) : 1;
    return { x: offset.x * sx, y: offset.y * sy, z: offset.z * sx };
  }

  window.HobunjiCharacterSpine = Object.freeze({
    splineNodes: SPLINE_NODES,
    shoulderDropRatio: SHOULDER_DROP_RATIO,
    kyphosisForward: KYPHOSIS_FORWARD,
    defaultKyphosis: DEFAULT_KYPHOSIS,
    dropTaper: DROP_TAPER,
    nodeWeightsAt,
    layoutFor,
    solveCurve,
    injuryPattern,
    setInjury,
    applyToRig,
    applyNeckReach,
    deformAt,
    posteriorLocalY,
    neckBaseLocal,
    shoulderLocal,
    makeBoneGuides,
    stanceWiden: STANCE_WIDEN,
    strideWiden: STRIDE_WIDEN,
    hunchFor,
    swayFor,
    kyphosisFor,
    profileFor,
    resolve,
    bind,
    fromRoot,
    orbitOffsetWorld,
  });
})();
