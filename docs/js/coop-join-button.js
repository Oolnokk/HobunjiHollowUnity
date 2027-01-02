// "Join a friend" in Settings and on the first save screen: opens the join page (coop.html), where the invite link is pasted.
// This is how the desktop app joins, which cannot open links; in a browser it does the same as opening the link.
// In the joined game the same buttons lead back to the player's own farm. "Online co-op" in MULTIPLAYER.md.
(() => {
  'use strict';
  const guest = window.HobunjiCoopGuest; // Two-window guests have neither: closing their window is leaving.
  const page = () => { try { return guest?.online ? window.parent.HobunjiOnlineJoin : null; } catch (_) { return null; } };
  const label = () => page() ? '← Back to my own farm' : guest ? '' : 'Join a friend';

  async function open(button) {
    if (page()) { page().leave(); return; }
    if (guest) return;
    const go = () => {
      window.HobunjiBrowserSafety?.allowNextUnload?.();
      location.href = 'coop.html' + location.search;
    };
    if (window.__hobunjiGameStarted !== true) { go(); return; }
    await window.FolderSaveQuitGuard.guardedQuit(button, { go }); // Saves exactly as Quit does, and stays here if that fails.
  }

  window.CoopJoinButton = Object.freeze({ open, label });
  function bind() {
    const button = document.getElementById('coopJoinBtn');
    if (!button) return;
    button.hidden = !label();
    button.textContent = label();
    button.addEventListener('click', () => open(button));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind, { once: true }); else bind();
})();
