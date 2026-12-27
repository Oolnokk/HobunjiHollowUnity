// Work detail: lets co-op go on while someone is jailed. An upstanding player asks
// the town watch captain to take the prisoners out; they then play as normal until
// no upstanding player is left in the game, and go back to their cells. The "work"
// is whatever they are needed for. Custody itself stays in js/jail-system.js.
(() => {
  'use strict';
  const CAPTAIN = 'spearhead_unumanuk';
  let deps = null;

  function init(injected) { deps = injected; }
  const custodyOf = player => deps.isLocal(player) ? (window.JailSystem.active() ? window.JailSystem.remainingHours() : null)
    : (player?.jailRemainingHours > 0 ? player.jailRemainingHours : null); // Remote custody arrives with the co-op session.
  const onDetail = player => deps.isLocal(player) ? window.JailSystem.onDetail() : player?.jailDetail === true;
  function upstanding(player) {
    if (custodyOf(player) != null) return false;
    return !deps.isLocal(player) || (!window.TownTheft?.hasBounty?.() && !deps.unclothed()); // Wanted players cannot borrow the watch.
  }
  const prisoners = requester => deps.players().filter(player => player !== requester && custodyOf(player) != null);
  function send(requester, out) {
    if (!upstanding(requester)) return 0;
    let moved = 0;
    for (const player of prisoners(requester)) {
      if (onDetail(player) === out) continue;
      if (deps.isLocal(player)) { if (!window.JailSystem.setDetail(out)) continue; }
      else player.jailDetail = out; // That player's own JailSystem applies it when the session syncs.
      moved++;
    }
    return moved;
  }

  // Called by js/npc-dialogue-entry-router.js; true when the captain offered the choice.
  function offer(rec, dc) {
    if (rec?.id !== CAPTAIN || !deps || !dc?.registerActionHandler) return false;
    const me = deps.localPlayer();
    if (!me || !upstanding(me)) return false;
    const held = prisoners(me);
    if (!held.length) return false;
    const out = held.some(player => !onDetail(player));
    dc.registerActionHandler('jailWorkDetail', action => {
      const moved = send(me, action.out === true);
      return { ok: moved > 0, message: moved ? (action.out ? 'The prisoners are released into your work detail.' : 'The prisoners are marched back to their cells.') : 'The captain shakes their head.' };
    });
    dc.beginSyntheticChoice(rec);
    dc.renderDlgNode({
      type: 'choice',
      text: out ? 'Cells are occupied. Need hands for some work?' : 'Your work detail is out. Bring them in?',
      choices: [
        { label: out ? 'Take the prisoners out on work detail.' : 'Bring the prisoners back in.', actions: [{ type: 'jailWorkDetail', out }] },
        { label: 'Just chat.', actions: [{ type: 'startChat' }] },
      ],
    });
    return true;
  }

  // Run from JailSystem's custody scan: a detail ends once nobody upstanding is left to answer for it.
  function sync() {
    if (!deps || !window.JailSystem.onDetail()) return;
    if (!deps.players().some(player => !deps.isLocal(player) && upstanding(player))) window.JailSystem.setDetail(false);
  }

  window.JailWorkDetail = Object.freeze({ init, offer, send, sync, upstanding });
})();
