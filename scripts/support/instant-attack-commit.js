// Test stand-in for docs/js/combat/attack-commit.js: windup and lunge complete at once and Stamina is
// paid in one piece, for harnesses that exercise an attack's own rules against a stubbed stage engine.
// The real sequencing is covered by scripts/test-attack-commit.js.
'use strict';
module.exports = function installInstantAttackCommit(window) {
  window.AttackCommit = {
    createPayment(cost, reason, transaction) {
      let result = null;
      return {
        prepay() { result = window.ResourceSystem?.spendStamina?.(window.Combat.deps.player, cost, reason, transaction); },
        paid: () => Math.round(((Number(result?.spent) || 0) + (Number(result?.excess) || 0)) * 10) / 10,
      };
    },
    begin(options, { lunge } = {}) {
      lunge?.();
      return window.Combat.beginStagedAction(options);
    },
  };
};
