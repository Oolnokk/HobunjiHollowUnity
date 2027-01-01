// Co-op status badge and the Settings > Co-op (test) buttons for js/coop-session.js.
// Loaded after the modules the session listens to; this is also what starts ?coop=host / ?coop=join.
(() => {
  'use strict';
  const session = window.CoopSession;
  if (!session) return;
  const $ = id => document.getElementById(id);
  let badge = null;

  function describe(status) {
    if (status.phase === 'off') return '';
    if (status.phase === 'loading') return status.role === 'host' ? 'Co-op: hosting once your farm has loaded' : 'Co-op: choose a farmer and world to join';
    if (status.phase === 'searching' || status.phase === 'refused') return 'Co-op: ' + (status.note || 'looking for a host…');
    const names = status.players.map(player => player.name + (player.hidden ? ' (window hidden, paused)' : player.away ? ' (away)' : ''));
    if (status.role === 'host') return names.length ? 'Co-op host · with ' + names.join(', ') : 'Co-op host · nobody has joined yet';
    return 'Co-op guest · with ' + (names.join(', ') || 'the host') + ({ saved: ' · your farmer is saved by the host', refused: ' · not saved: the host could not take this farmer', failed: ' · your farmer is not being saved' }[window.CoopWorld?.saveState()] || ' · not saved yet');
  }

  function render() {
    const status = session.getStatus(), text = describe(status);
    if (!text) { badge?.remove(); badge = null; }
    else {
      if (!badge) {
        badge = document.createElement('div');
        badge.id = 'coopStatusBadge';
        badge.setAttribute('role', 'status');
        badge.style.cssText = 'position:fixed;left:8px;top:max(52px,calc(env(safe-area-inset-top) + 52px));z-index:2147482999;max-width:min(320px,calc(100vw - 110px));padding:3px 10px;border-radius:12px;font:600 11px/1.4 system-ui,sans-serif;background:rgba(20,48,58,.88);color:#d5f3ff;border:1px solid rgba(150,220,245,.5);pointer-events:none';
        document.body.appendChild(badge);
      }
      if (badge.textContent !== text) badge.textContent = text;
    }
    const hostButton = $('coopHostBtn'), openButton = $('coopOpenGuestBtn');
    const guestTab = !!window.HobunjiCoopGuest;
    const label = status.role === 'host' ? 'Stop hosting' : 'Host';
    if (hostButton && hostButton.textContent !== label) hostButton.textContent = label;
    if (hostButton && hostButton.disabled !== guestTab) hostButton.disabled = guestTab;
    if (openButton && openButton.disabled !== guestTab) openButton.disabled = guestTab;
  }

  const fail = error => window.ToastNotifications?.showToast?.(String(error?.message || error), false);

  // A separate window, not a tab, so both games can be seen at once.
  function openGuestWindow() {
    if (session.getStatus().role !== 'host') session.host();
    const url = new URL(window.location.href);
    url.searchParams.set('coop', 'join');
    window.open(url.href, '_blank', `popup,noopener,width=${Math.round(screen.availWidth / 2)},height=${screen.availHeight},left=${Math.round(screen.availWidth / 2)},top=0`);
  }

  function init() {
    $('coopHostBtn')?.addEventListener('click', () => { try { if (session.getStatus().role === 'host') session.stop(); else session.host(); } catch (error) { fail(error); } });
    $('coopOpenGuestBtn')?.addEventListener('click', () => { try { openGuestWindow(); } catch (error) { fail(error); } });
    session.onChange(render);
    try { session.startFromUrl(); } catch (error) { console.error('[coop] could not start', error); fail(error); }
    render();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true }); else init();
})();
