// Wagon combat rules (window.WagonCombat): who may board the bed, where they land, and how lunges,
// knockback and prone knockdowns resolve against the side boards. Pure decision/geometry only —
// js/vehicles/wagon-prototype.js owns the rig, the boarder registry and every side effect, and the
// existing combat systems still own damage, telegraphs, lunges and the pseudo-ragdoll knockdown.
// Local frame throughout: +u forward, +w right, bed = WagonDeck.BED { minU, maxU, halfW }.
(() => {
  'use strict';
  const MAX_BOARDERS = 2;       // The bed is ~1.3 x 0.85 tiles; two bodies plus cargo is already a brawl.
  const DECISION_S = 0.45;      // Per-enemy boarding decision cadence, never per frame.
  const BOARD_RANGE = 2.3;      // Tiles from the landing spot an enemy may commit its jump.
  const MOUNT_BOARD_RANGE = 3.1; // The same jump from an animal's back: higher and already moving.
  const BODY_R = 0.24;          // Bed footprint radius used for spot/slide clearance.
  const PEEK_MAX_SHARE = 0.98;  // sideClimb share that counts as "peeking at max height".
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // Which enemies plausibly jump in and melee. Humanoid bandits (weapon melee) and ground wildlife
  // with a bite/pounce. Excluded, deliberately: flyers and swimmers (they engage from air/water),
  // burrowers and branch/cliff owners (another movement owner has the body), swarms, anything too
  // wide for the bed, scripted posts (rampart sentries, wyrm-witches, maskbound grapplers, skeeri),
  // companions/pets, tutorial targets, and anyone already prone/downed/captured.
  function eligible(c) {
    if (!c || !(c.health > 0) || c.prone || c._downed || c.tzatzulCapturedBy) return false;
    if (c.isCompanion || c.banditCompanion || c.stableRole || c.combatTutorialTarget) return false;
    if (c.onBranch || c._cliffClimb || c._climbLeap || c._attachment || c.hiveKey || c.isRuinSkeeri) return false;
    if (c._wagonAboard || c._wagonBoarding || c._raidBurden || c._raidGrab) return false; // Busy with the barrel (js/barrel-raiders.js).
    const def = c.def || {};
    if (def.isFlyingSpecies || def.canSwim || def.swarm) return false;
    if (!c.avatarRef?.riderMount && (c.visualModelWidth || def.modelWidth || 0) > 1.7) return false; // Wider than the bed is long.
    if (c.isBandit) return !c.rampartPost && !c.mineWyrmWitchType && !c.maskboundTroop && !c._banditTentExit;
    if (def.hostile === false) return false;
    return (def.attackRangePx || 0) > 0 || (def.attacks || []).includes('pounce');
  }

  // A free landing spot in the bed, or null when cargo/seats/bodies leave no room. `blockers` are
  // { u, w, r } in bed-local space (cargo, occupied seats, the standing player, other boarders).
  // Candidates are a fixed coarse grid; the one nearest the boarder's side wins so the jump is short.
  function freeSpot(bed, blockers, fromW = 0) {
    let best = null, bestScore = Infinity;
    for (let u = bed.minU + 0.18; u <= bed.maxU - 0.1; u += 0.22) {
      for (const w of [-0.2, 0, 0.2]) {
        if (Math.abs(w) > bed.halfW - 0.12) continue;
        let clear = true;
        for (const b of blockers) {
          if (Math.hypot(u - b.u, w - b.w) < BODY_R + (b.r || BODY_R)) { clear = false; break; }
        }
        if (!clear) continue;
        const score = Math.abs(w - fromW) + Math.abs(u) * 0.25; // Prefer the near side, then mid-bed.
        if (score < bestScore) { bestScore = score; best = { u, w }; }
      }
    }
    return best;
  }

  // May this enemy commit a boarding jump right now? The wagon must be catchable: a cart at full
  // cruise outruns most chasers, and a jump at a faster cart can never land in the bed.
  function canAttempt({ boarders, spot, dist, wagonSpeed, chaseTiles, range = BOARD_RANGE }) {
    if (!spot || boarders >= MAX_BOARDERS) return false;
    if (!(dist <= range)) return false;
    return Math.abs(wagonSpeed) <= Math.max(1.2, (chaseTiles || 0) * 0.92);
  }

  // Knockback inside the bed: slide until a board stops the body. Returns the resting spot, which
  // board was hit (side boards and the bed ends all count), and the lost travel in tiles — the
  // deficit the existing knockback-collision profile prices. Direction matters: a push along the
  // bed that never reaches a board is just a slide, with no impact.
  function slide(bed, pos, du, dw) {
    const wantU = pos.u + du, wantW = pos.w + dw;
    const u = clamp(wantU, bed.minU, bed.maxU), w = clamp(wantW, -bed.halfW, bed.halfW);
    const lostU = wantU - u, lostW = wantW - w;
    const deficit = Math.hypot(lostU, lostW);
    const hit = deficit <= 1e-6 ? null : Math.abs(lostW) >= Math.abs(lostU) ? 'side' : 'end';
    return { u, w, hit, deficit, sideSign: hit === 'side' ? Math.sign(lostW) : 0 };
  }

  // Does a lunge leave the wagon? Grounded on the bed it never ejects: the side is collision and
  // the lunge is contained. Two exceptions, both requiring the lunge to actually head out a side:
  // peeking over that side at max height, or a vertical lunge whose arc is already above the board
  // top when it reaches the side. `boardRise` is board top above the bed surface; the arc height at
  // the side is the direct vertical travel plus the hop, sampled at the crossing fraction.
  function lungeExit({ bed, pos, dirU, dirW, distance, share = 0, pitch = 0, verticalTravel = 0, hop = 0, boardRise = 0.35 }) {
    const sideSign = Math.sign(dirW);
    if (!sideSign || Math.abs(dirW) < 0.35) return { exit: false, reason: 'along-bed', sideSign: 0 };
    const distToSide = (sideSign * bed.halfW - pos.w) / dirW; // Tiles of lunge travel to reach the board.
    const peeking = share >= PEEK_MAX_SHARE && Math.sign(pos.w) === sideSign;
    if (peeking) return { exit: true, reason: 'peek', sideSign, distToSide }; // Hips already over the board: the lunge leaves in the aim direction.
    if (!(distToSide >= 0) || distToSide > distance) return { exit: false, reason: 'short', sideSign, distToSide };
    const f = distance > 0 ? clamp(distToSide / distance, 0, 1) : 1;
    const heightAtSide = verticalTravel * f + hop * Math.sin(Math.PI * f);
    if (pitch > 0 && heightAtSide > boardRise + 0.05) return { exit: true, reason: 'clears-board', sideSign, distToSide, heightAtSide };
    return { exit: false, reason: 'contained', sideSign, distToSide, heightAtSide };
  }

  // Which side a prone body is launched over: the push direction when it heads out a side,
  // otherwise whichever board is nearer (a knockdown in the bed always goes over, never settles in it).
  function proneSide(bed, pos, pushW = 0) {
    if (Math.abs(pushW) > 0.25) return Math.sign(pushW);
    return pos.w < 0 ? -1 : 1;
  }

  // Boarding jump arc: straight line in plan, parabola in height peaking above the board top.
  // `to` is recomputed from the live wagon pose each tick, so a moving cart is tracked, not led blind.
  function arcPoint(from, to, t, peakY, out) {
    out.x = from.x + (to.x - from.x) * t;
    out.z = from.z + (to.z - from.z) * t;
    const baseY = from.y + (to.y - from.y) * t;
    out.y = baseY + Math.max(0, peakY - baseY) * 4 * t * (1 - t);
    return out;
  }

  window.WagonCombat = { MAX_BOARDERS, DECISION_S, BOARD_RANGE, MOUNT_BOARD_RANGE, BODY_R, PEEK_MAX_SHARE, eligible, freeSpot, canAttempt, slide, lungeExit, proneSide, arcPoint };
})();
