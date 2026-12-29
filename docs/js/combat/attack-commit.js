// Committed melee attacks (combo, quick attacks, Accelerating Flurry): the windup plays during the lunge.
//
//   windup  starts with the lunge and is driven by the distance covered: fully wound up after the first
//           WINDUP_TILES (or the whole lunge, if shorter). Half of the Stamina cost drains along it.
//   strike  starts when the lunge reaches a target (the attack's trigger volume) or its full distance;
//           the other half of the Stamina cost is paid at once, then the hit resolves as authored.
//           A target reached before the windup is complete skips ahead: the windup first runs on to at
//           least EARLY_WINDUP_POSE so it still reads, then strikes from that partial pose, the same way
//           an early release of a held attack does.
//
// An attack that does not lunge (or whose lunge is denied) winds up on the clock, rooted, then strikes.
// A Dodge input before the strike cancels the attack, so whatever has not been paid yet is never
// paid. game.js only rolls a dodge for that input if movement is held too. Straight-back movement
// can optionally cancel a travelling attack through the same cleanup without rolling.
//
// Charge-and-release (Charged Breaker) and defensive holds (Counter Shield) keep their own flow.
// combat-core.js runs the stage through beginStagedAction's `approach` option.
(() => {
  "use strict";
  if (!window.Combat?.beginStagedAction) { console.error('attack-commit.js requires combat-core.js to load first'); return; }

  const WINDUP_TILES = 1; // Lunge distance over which the windup plays.
  // Early contact: the pose still reaches this much of the windup, at a rate that would cover all of it in EARLY_WINDUP_S.
  const EARLY_WINDUP_POSE = 0.7, EARLY_WINDUP_S = 0.2;
  const earlyWindup = (progress, dt, durationS = EARLY_WINDUP_S) => Math.max(progress, Math.min(EARLY_WINDUP_POSE, progress + dt / Math.max(1e-6, durationS)));
  const contactWindupDuration = (windupS, tempo) => Math.min(EARLY_WINDUP_S / tempo, windupS);
  const WINDUP_PAYMENT_STEPS = 5; // Discrete so on-spend afflictions punish a few times per windup, not every frame.
  let current = null; // The player's live committed attack, if any.
  let cancelCount = 0;
  let lastCancelSource = null; // Distinguishes manual cancellation inputs in the debug snapshot.
  const BACKWARD_CANCEL_STORAGE_KEY = 'hobunjiBackwardLungeCancel'; // Local input preference, not world/save data.
  let backwardCancelEnabled = true; // Cached for the movement hot path; only settings changes touch storage.
  try { backwardCancelEnabled = window.localStorage?.getItem(BACKWARD_CANCEL_STORAGE_KEY) !== '0'; } catch {}
  const BACKWARD_SIDE_RATIO = 0.12; // Narrow analog tolerance (~7 degrees), not a diagonal direction.

  function bindBackwardCancelSetting(checkbox) {
    if (!checkbox) return;
    checkbox.checked = backwardCancelEnabled;
    checkbox.addEventListener('change', () => {
      backwardCancelEnabled = checkbox.checked;
      try { window.localStorage?.setItem(BACKWARD_CANCEL_STORAGE_KEY, backwardCancelEnabled ? '1' : '0'); } catch {}
    });
  }

  const deps = () => window.Combat.deps;
  const round1 = value => Math.round((Number(value) || 0) * 10) / 10;

  // Splits one attack's Stamina cost. Hyped Stamina only ever pays toward the strike's half, so a
  // cancelled attack never spends it.
  function createPayment(cost, reason, transaction = {}) {
    const total = Math.max(0, Number(cost) || 0);
    const firstHalf = total / 2;
    const state = { requested: 0, spent: 0, excess: 0, started: false, hyped: false };

    function pay(amount, strike = false) {
      if (!(amount > 1e-6)) return;
      const player = deps().player;
      const result = window.ResourceSystem?.spendStamina?.(player, amount, reason, {
        ...transaction,
        splitAttack: true, // One drift direction per attack for Demented Stamina (fey-illusions.js).
        splitStart: !state.started,
        hypedDisabled: !(strike && state.hyped),
      });
      state.started = true;
      state.requested += amount;
      state.spent += Number(result?.spent) || 0;
      state.excess += Number(result?.excess) || 0;
    }

    function drain(progress) {
      const step = Math.min(WINDUP_PAYMENT_STEPS, Math.ceil(Math.max(0, progress) * WINDUP_PAYMENT_STEPS - 1e-6));
      pay(firstHalf * step / WINDUP_PAYMENT_STEPS - Math.min(state.requested, firstHalf));
    }

    function prepay() {
      const player = deps().player;
      drain(1 / WINDUP_PAYMENT_STEPS); // First windup tick lands with the input itself.
      // Predict the strike payment now: the attack's speed and echo are set up before it happens. Hyped
      // pays if it covers the strike half, or the windup will have left no other Stamina.
      const hyped = Number(window.ResourceSystem?.getHypedReserve?.(player, transaction.actionKind)) || 0;
      const strikeCost = total - firstHalf;
      const otherStamina = !player.exhaustion?.active && player.stamina - (firstHalf - state.requested) > 0;
      state.hyped = hyped > 0 && (hyped >= strikeCost || !otherStamina);
      window.FeyHypedAttacks?.reserve?.(player, transaction.abilityId, state.hyped ? Math.min(hyped, strikeCost) : 0);
    }

    return {
      prepay, drain,
      finish: () => { drain(1); pay(total - state.requested, true); },
      paid: () => round1(state.spent + state.excess),
    };
  }

  // options:  the ordinary Combat.beginStagedAction options. windupS is still when onStrike fires.
  // windupS:  length of the wound-up pose; the lunge starts here and the strike pose follows it.
  // lunge:    () => starts deps.beginCombatLunge, or null for an attack that does not travel.
  // lungeS:   the lunge's authored duration (for enemy reaction timing).
  // Fraction of the windup a lunge has covered; the lunge's own cubic ease-out gives the distance.
  function lungeWindupProgress(leftS, durationS, distancePx) {
    const remaining = durationS > 0 ? Math.max(0, Math.min(1, leftS / durationS)) : 0;
    const span = Math.min(distancePx, WINDUP_TILES * deps().TILE);
    return span > 0 ? Math.min(1, distancePx * (1 - remaining ** 3) / span) : 1;
  }

  // Enemy form of the same rule, for a staged attack whose lunge (js/combat/combat-bandit.js) has already
  // started: action.t follows the lunge, so the enemy's pose does too, and the hit lands after the strike
  // travel. An attack with no lunge to travel (target already in reach) keeps its timed windup.
  function driveByLunge(action, actor, tempo = 1) {
    const distancePx = Number(actor?._banditLungeDistancePx) || 0;
    if (!action || !actor?._banditLunging || !(distancePx > 0)) return action;
    let progress = 0, clock = false, setT = 0, elapsedS = 0, savingsS = 0;
    const lungeS = actor._banditLungeDur, contactWindupS = contactWindupDuration(action.windupS, tempo); // Snapshot before contact clears native motion.
    action.strikeAtS = action.windupS + action.strikeS;
    action.approach = {
      atS: action.windupS,
      lungeS, getLungeSpeedPxS: () => distancePx / Math.max(1e-6, lungeS),
      getEarlyContactSavingsS: () => savingsS,
      tick(staged, dt) {
        elapsedS += dt ?? Math.max(0, staged.t - setT);
        if (actor._banditLungeContact) {
          progress = earlyWindup(progress, Math.max(0, staged.t - setT), contactWindupS);
          setT = staged.t = progress >= EARLY_WINDUP_POSE ? staged.windupS : staged.windupS * progress;
          return;
        }
        if (clock) return;
        const travelling = actor._banditLunging && !actor.prone;
        if (!travelling && actor._banditLungeT > 0) { clock = true; return; } // Lunge cut off: finish on the clock.
        progress = travelling ? lungeWindupProgress(actor._banditLungeT, actor._banditLungeDur, distancePx) : 1;
        setT = staged.t = staged.windupS * progress;
      },
      ready() {
        if (actor._banditLungeContact) {
          // Early contact: strike from the partial pose, like the player's early release.
          savingsS = Math.max(0, action.windupS - elapsedS);
          const slice = deps().partialCombatPoseAtCharge;
          if (progress < 1 && slice && actor._banditSwingPose) actor._banditSwingPose = slice(actor._banditSwingPose, progress);
          return true;
        }
        return clock || !actor._banditLunging;
      },
    };
    return action;
  }

  function begin(options, { payment, windupS, lunge = null, lungeS = 0 } = {}) {
    const commit = { action: null, lungeStarted: false, traveling: false, striking: false, lunge, progress: 0, setT: 0, lungeSpeedPxS: 0, earlyContactSavingsS: 0 };
    const paidTempo = options.attackContext?.metadata?.feyHypedId ? 2 : 1; // The contact pose must accelerate with a funded double strike.
    const contactWindupS = contactWindupDuration(windupS, paidTempo); // Fast attacks must never wait through a fixed real-time contact windup.
    const startedAtS = window.Combat.playerAttackClockSeconds?.(); // Same hit-stop-aware clock as the staged action; no wall-time recovery drift.

    function startLunge() {
      const player = deps().player;
      if (!lunge || commit.lungeStarted || player.lunging) return; // The previous attack's lunge may still be settling.
      commit.lungeStarted = true;
      if (window.Combat.isStaggered(player) || player.knockbackT > 0) return;
      lunge();
      commit.traveling = !!player.lunging;
      if (commit.traveling) commit.lungeSpeedPxS = Math.max(0, Number(player.lungeDistancePx) || 0) / Math.max(1e-6, Number(player.lungeDur) || lungeS); // Snapshot actual committed movement before contact clears it.
      if (commit.traveling) deps().driveWeaponSwingWindup?.(() => commit.progress);
    }

    function tick(staged) {
      startLunge();
      if (commit.traveling) {
        const player = deps().player;
        // staged.t is what we set last frame plus this frame's step.
        if (player._lungeContact) commit.progress = earlyWindup(commit.progress, Math.max(0, staged.t - commit.setT), contactWindupS);
        else commit.progress = player.lunging ? lungeWindupProgress(player.lungeT, player.lungeDur, player.lungeDistancePx) : 1;
        commit.setT = staged.t = player._lungeContact && commit.progress >= EARLY_WINDUP_POSE ? windupS : windupS * commit.progress;
      } else if (lunge && !commit.lungeStarted) {
        staged.t = 0; // Waiting for the previous lunge.
      } else {
        commit.progress = windupS > 0 ? Math.min(1, staged.t / windupS) : 1;
      }
      payment?.drain(commit.progress);
    }

    function ready() {
      const d = deps(), player = d.player;
      if (lunge && !commit.lungeStarted) return false;
      if (commit.traveling && player.lunging && !player._lungeContact) return false;
      payment?.drain(1);
      if (commit.traveling && player._lungeContact && Number.isFinite(startedAtS)) {
        const elapsedS = window.Combat.playerAttackClockSeconds?.() - startedAtS; // The primary may skip directly to its partial strike pose on early contact.
        if (Number.isFinite(elapsedS)) commit.earlyContactSavingsS = Math.max(0, windupS - Math.max(0, elapsedS));
      }
      commit.striking = true;
      // A lunge-driven pose lags the clock by a frame, so put the strike exactly on the pose reached.
      d.releaseWeaponSwingHold?.(commit.traveling ? { poseProgress: commit.progress } : undefined);
      payment?.finish();
      return true;
    }

    const action = window.Combat.beginStagedAction({
      ...options,
      approach: {
        atS: windupS,
        lungeS: lunge ? lungeS : 0,
        getLungeSpeedPxS: () => commit.lungeSpeedPxS, // Echo movement uses the preceding lunge's actual planned speed.
        getEarlyContactSavingsS: () => commit.earlyContactSavingsS, // The echo repeats the elapsed half-budget, not the discarded part of windup.
        tick,
        overlapped: () => commit.traveling, // Windup and lunge share their time.
        elapsedS: () => !commit.traveling ? 0 : Math.max(0, lungeS - (Number(deps().player.lungeT) || 0)),
        ready,
      },
      onComplete: staged => {
        if (current === commit) current = null;
        options.onComplete?.(staged);
      },
      onCancel: staged => {
        if (!commit.striking) {
          if (commit.traveling && deps().player.lunging) deps().cancelCombatLunge?.();
          deps().cancelWeaponSwingHold?.();
        }
        if (current === commit) current = null;
        options.onCancel?.(staged);
      },
    });
    commit.action = action;
    if (action && !action.cancelled && action.phase !== 'done') {
      current = commit;
      startLunge(); // With the input itself, so the windup never plays standing still first.
    }
    return action;
  }

  function live() {
    return current && current.action && !current.action.cancelled && current.action.phase !== 'done' ? current : null;
  }
  const cancellable = () => { const c = live(); return c && !c.action.approachDone ? c : null; };

  // Both manual cancellation inputs share the exact same action and queue cleanup.
  function cancelCommit(commit, source) {
    if (!commit) return false;
    commit.action.cancelledByDodge = true; // Accelerating Flurry ends its stance on either manual cancel.
    commit.action.cancel();
    window.Combat.input?.clearQueuedAttacks?.(); // A buffered tap must not restart the attack just abandoned.
    cancelCount++;
    lastCancelSource = source;
    return true;
  }

  // Dodge retains its existing windup and lunge cancellation window.
  function cancelByDodge() {
    return cancelCommit(cancellable(), 'dodge');
  }

  // Raw manual input, before cardinal bias, automatic walking or status-effect steering.
  // Shoulder movement is camera-relative (+Y is back); other views use the committed lunge bearing.
  function cancelByBackwardMovement(ix, iy, shoulderRelative, keyboard) {
    if (!backwardCancelEnabled) return false;
    const commit = cancellable(); // Only the current attack's pre-strike approach can be abandoned.
    const player = deps().player;
    if (!commit?.traveling || commit.striking || !player.lunging) return false;
    if (!Number.isFinite(ix) || !Number.isFinite(iy) || (keyboard && ix !== 0 && iy !== 0)) return false;
    const back = shoulderRelative ? iy : -(ix * player.lungeDirX + iy * player.lungeDirY); // Positive only opposite forward.
    const side = shoulderRelative ? ix : ix * player.lungeDirY - iy * player.lungeDirX; // Reject lateral/diagonal input.
    if (!(back > 0.08 && Math.abs(side) <= back * BACKWARD_SIDE_RATIO)) return false;
    return cancelCommit(commit, 'backwardMovement');
  }

  window.AttackCommit = Object.freeze({
    createPayment, begin, driveByLunge, cancelByDodge, cancelByBackwardMovement, bindBackwardCancelSetting,
    canCancel: () => !!cancellable(),
    // game.js roots movement through the windup of an attack that is going to lunge.
    rootsPlayer: () => { const c = cancellable(); return !!(c && c.lunge && !c.traveling); },
    // Holds an aerial lunge's height through its strike pose.
    holdsFlight: () => { const c = live(); return !!(c && c.traveling && c.striking && !c.action.strikeFired); },
    debugSnapshot: () => {
      const c = live();
      return { phase: !c ? 'idle' : c.striking ? 'strike' : c.traveling ? 'lunge' : 'windup', cancelCount, lastCancelSource, backwardCancelEnabled };
    },
  });
})();
