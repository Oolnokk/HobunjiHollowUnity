// Committed melee attacks (combo, quick attacks, Accelerating Flurry): windup, then lunge, then strike.
//
//   windup  the pose winds up while the player is rooted; half of the Stamina cost drains along it.
//   lunge   starts only once the windup is complete; the pose holds at full windup while it travels.
//   strike  starts when the lunge reaches a target (the attack's trigger volume) or its full distance;
//           the other half of the Stamina cost is paid at once, then the hit resolves as authored.
//
// A Dodge input during windup or lunge cancels the attack, so whatever has not been paid yet is never
// paid. game.js only rolls a dodge for that input if movement is held too.
//
// Charge-and-release (Charged Breaker) and defensive holds (Counter Shield) keep their own flow.
// combat-core.js runs the pause through beginStagedAction's `approach` option.
(() => {
  "use strict";
  if (!window.Combat?.beginStagedAction) { console.error('attack-commit.js requires combat-core.js to load first'); return; }

  const WINDUP_PAYMENT_STEPS = 5; // Discrete so on-spend afflictions punish a few times per windup, not every frame.
  let current = null; // The player's live committed attack, if any.
  let cancelCount = 0;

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
      const hyped = Number(window.ResourceSystem?.getAffliction?.(player, 'hypedStamina')) || 0;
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
  function begin(options, { payment, windupS, lunge = null, lungeS = 0 } = {}) {
    const commit = { action: null, lungeStarted: false, traveling: false, striking: false, lunge };

    function ready(action) {
      payment?.drain(1);
      const d = deps(), player = d.player;
      if (lunge && !commit.lungeStarted) {
        if (player.lunging) return false; // The previous attack's lunge is still settling.
        commit.lungeStarted = true;
        if (!(window.Combat.isStaggered(player) || player.knockbackT > 0)) {
          lunge();
          commit.traveling = !!player.lunging;
          if (commit.traveling) return false;
        }
      }
      if (commit.traveling && player.lunging && !player._lungeContact) return false;
      commit.striking = true;
      d.releaseWeaponSwingHold?.();
      payment?.finish();
      return true;
    }

    const action = window.Combat.beginStagedAction({
      ...options,
      approach: {
        atS: windupS,
        lungeS: lunge ? lungeS : 0,
        tick: staged => payment?.drain(windupS > 0 ? staged.t / windupS : 1),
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
    if (action && !action.cancelled && action.phase !== 'done') current = commit;
    return action;
  }

  function live() {
    return current && current.action && !current.action.cancelled && current.action.phase !== 'done' ? current : null;
  }
  const cancellable = () => { const c = live(); return c && !c.action.approachDone ? c : null; };

  // Returns true when this Dodge input cancelled a windup or lunge.
  function cancelByDodge() {
    const commit = cancellable();
    if (!commit) return false;
    commit.action.cancelledByDodge = true; // Accelerating Flurry ends its stance on this.
    commit.action.cancel();
    window.Combat.input?.clearQueuedAttacks?.(); // A buffered tap must not restart the attack just abandoned.
    cancelCount++;
    return true;
  }

  window.AttackCommit = Object.freeze({
    createPayment, begin, cancelByDodge,
    canCancel: () => !!cancellable(),
    // game.js roots movement through the windup of an attack that is going to lunge.
    rootsPlayer: () => { const c = cancellable(); return !!(c && c.lunge && !c.traveling); },
    // Holds an aerial lunge's height through its strike pose.
    holdsFlight: () => { const c = live(); return !!(c && c.traveling && c.striking && !c.action.strikeFired); },
    debugSnapshot: () => {
      const c = live();
      return { phase: !c ? 'idle' : c.striking ? 'strike' : c.traveling ? 'lunge' : 'windup', cancelCount };
    },
  });
})();
