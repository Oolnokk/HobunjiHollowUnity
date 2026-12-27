// Work detail: an upstanding player asks the town watch captain to take imprisoned
// players out to break rocks. Custody itself (where a prisoner may stand, the
// clock) stays in js/jail-system.js; this owns who may ask, the captain's
// choice and the rock pile. Each rock broken takes an hour off the sentence.
(() => {
  'use strict';
  const CAPTAIN = 'spearhead_unumanuk', STRIKES = 3, HOURS_PER_ROCK = 1, STRIKE_MS = 500;
  const SPOTS = Object.freeze([[52, 42], [54, 41], [56, 42], [53, 44], [55, 44]]); // Open ground south-east of the watchhouse.
  let deps = null, rocks = [], geometry = null, material = null, nextStrike = 0;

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
      return { ok: moved > 0, message: moved ? (action.out ? 'The prisoners are marched out to break rocks.' : 'The prisoners are marched back to their cells.') : 'The captain shakes their head.' };
    });
    dc.beginSyntheticChoice(rec);
    dc.renderDlgNode({
      type: 'choice',
      text: out ? 'Cells are occupied. Want them put to work?' : 'Your work detail is out. Bring them in?',
      choices: [
        { label: out ? 'Take the prisoners out to break rocks.' : 'Bring the prisoners back in.', actions: [{ type: 'jailWorkDetail', out }] },
        { label: 'Just chat.', actions: [{ type: 'startChat' }] },
      ],
    });
    return true;
  }

  function strike(rock) {
    const now = performance.now();
    if (!window.JailSystem.onDetail() || now < nextStrike) return { ok: false, message: '' };
    nextStrike = now + STRIKE_MS;
    rock.mesh.scale.multiplyScalar(0.86);
    if (--rock.strikes > 0) return { ok: true, message: '⛏️ Crack!' };
    rock.strikes = STRIKES;
    rock.mesh.scale.set(1, 0.7, 1); // The watch rolls up the next one.
    window.JailSystem.shorten(HOURS_PER_ROCK);
    return { ok: true, message: `⛏️ Rock broken. ${HOURS_PER_ROCK} hour off your sentence.` };
  }

  function clear() {
    for (const rock of rocks) { rock.mesh.parent?.remove(rock.mesh); deps.interactables.delete(rock.key); }
    rocks = [];
  }
  // Run from JailSystem's custody scan: the pile exists only while the local player is out.
  function sync() {
    if (!deps) return;
    const scene = window.JailSystem.onDetail() ? deps.townScene() : null;
    if (rocks.length && rocks[0].mesh.parent !== scene) clear();
    if (!scene || rocks.length) return;
    const THREE = window.THREE;
    geometry ||= new THREE.DodecahedronGeometry(0.42, 0);
    material ||= new THREE.MeshLambertMaterial({ color: 0x8a8680, flatShading: true });
    for (const [col, row] of SPOTS) {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(col + 0.5, deps.groundY(col, row) + 0.22, row + 0.5);
      mesh.rotation.y = col * 1.7 + row;
      mesh.scale.set(1, 0.7, 1);
      mesh.castShadow = mesh.receiveShadow = true;
      scene.add(mesh);
      deps.markOutline(mesh);
      const rock = { mesh, strikes: STRIKES, key: 'town,' + col + ',' + row };
      deps.interactables.set(rock.key, {
        getButtons: () => [{ icon: '⛏️', label: 'Break Rock', action: 'obj_break_rock', style: 'primary', allowed: true }],
        onAction: action => action === 'obj_break_rock' ? strike(rock) : { ok: false, message: '' },
      });
      rocks.push(rock);
    }
  }

  window.JailWorkDetail = Object.freeze({ init, offer, send, sync, upstanding, getDebug: () => ({ rocks: rocks.length }) });
})();
