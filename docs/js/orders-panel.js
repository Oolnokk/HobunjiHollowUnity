// Orders tab: every order and letter in one place, between Pack and Gear in the Inventory pane.
//
// Lifecycle: an order starts as an unread letter, becomes a read letter, and once accepted leaves the letter
// lists and shows under Active as the containers (or delivery) to fulfil. There is no Completed tab: finished
// orders simply leave. Letters of all kinds (trade orders, sightings, story mail) live here, not in Key Items.
(() => {
  'use strict';
  if (window.OrdersPanel) return;
  let subtab = 'active'; // 'active' | 'unread' | 'read'
  const esc = value => String(value ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const toast = (message, ok) => (window.Combat?.deps?.showToast || window.showToast)?.(message, ok);

  // Letters still in the letter stage. A trade-order letter whose offer is no longer open was accepted
  // (now an active order) or lapsed, so it leaves the letter lists either way.
  function letters() {
    const all = window.MailDelivery?.letters?.() || [];
    const openIds = new Set((window.TradeBarrels?.openOffers?.() || []).map(offer => offer.letterId));
    return all.filter(letter => !letter.id.startsWith('trade-order-') || openIds.has(letter.id));
  }
  const unreadLetters = () => letters().filter(letter => !letter.read);
  const readLetters = () => letters().filter(letter => letter.read);
  // Accepted orders: trade containers and delivery quests, from the delivery system's own list.
  function activeOrders() {
    const containers = (window.BurdenDeliveries?.listed?.() || []).map(entry => ({
      id: entry.id, icon: entry.icon || '📦', title: entry.title || 'Delivery',
      detail: [entry.desc, entry.rewardText].filter(Boolean).join(' '), ready: !!entry.ready,
    }));
    // Orders of all kinds: accepted delivery quests, NPC requests/favors/commissions and bounties
    // live in the quest store, not in BurdenDeliveries.listed(). Story quests stay in Tasks.
    const questOrders = Object.entries(window.QuestProgressStore?.snapshot?.() || {})
      .filter(([, state]) => state?.status === 'available'
        && ['delivery', 'request', 'favor', 'bounty'].includes(state.progress?.kind))
      .map(([id, state]) => {
        const progress = state.progress;
        const items = (progress.items || []).map(item => `${item.qty}× ${item.itemKey}`).join(', ');
        return { id, icon: progress.kind === 'bounty' ? '🎯' : '📦',
          title: progress.title || progress.npcName || progress.captainName || 'Order',
          detail: [progress.desc, items, progress.rewardGold ? progress.rewardGold + ' ganang' : ''].filter(Boolean).join(' '),
          ready: !!progress.ready };
      });
    return [...containers, ...questOrders];
  }
  const offerForLetter = letterId => (window.TradeBarrels?.openOffers?.() || []).find(offer => offer.letterId === letterId) || null;

  function row({ icon, title, detail, badge, letterId, offerId }) {
    return `<div class="ord-row${badge ? ' ord-unread' : ''}">`
      + `<button type="button" class="ord-main" ${letterId ? `data-ord-letter="${esc(letterId)}"` : ''}>`
      + `<span class="ord-icon">${esc(icon || '📜')}</span><span class="ord-text"><b>${esc(title)}</b>`
      + (detail ? `<small>${esc(detail)}</small>` : '') + '</span>'
      + (badge ? `<span class="ord-badge">${esc(badge)}</span>` : '') + '</button>'
      + (offerId ? `<button type="button" class="ord-accept" data-ord-accept="${esc(offerId)}">Accept</button>` : '')
      + '</div>';
  }
  function render() {
    const host = document.getElementById('invOrdersList');
    if (!host) return false;
    const counts = { active: activeOrders().length, unread: unreadLetters().length, read: readLetters().length };
    for (const button of document.querySelectorAll('[data-ord-subtab]')) {
      const id = button.dataset.ordSubtab;
      button.classList.toggle('active', id === subtab);
      button.setAttribute('aria-pressed', id === subtab ? 'true' : 'false');
      const label = id[0].toUpperCase() + id.slice(1);
      const text = counts[id] ? `${label} (${counts[id]})` : label;
      if (button.textContent !== text) button.textContent = text;
    }
    const badge = document.getElementById('invOrdersBadge');
    if (badge) {
      const text = counts.unread ? String(counts.unread) : '';
      if (badge.textContent !== text) badge.textContent = text;
      badge.hidden = !counts.unread;
    }
    let html = '';
    if (subtab === 'active') {
      const active = activeOrders();
      html = active.length ? active.map(entry => row({ ...entry, badge: entry.ready ? 'Ready' : '' })).join('')
        : '<div class="ord-empty">No active orders. Accept one from its letter.</div>';
    } else {
      const list = subtab === 'unread' ? unreadLetters() : readLetters();
      html = list.length ? list.map(letter => {
        const offer = offerForLetter(letter.id);
        return row({ icon: '📜', title: letter.title, detail: 'From ' + letter.from,
          badge: letter.read ? '' : 'Unread', letterId: letter.id, offerId: offer?.id });
      }).join('') : `<div class="ord-empty">No ${subtab} letters.</div>`;
    }
    if (host.innerHTML !== html) host.innerHTML = html;
    return true;
  }
  function setSubtab(id) {
    if (['active', 'unread', 'read'].includes(id)) subtab = id;
    render();
  }
  function init() {
    const section = document.getElementById('invOrdersSection');
    if (!section || section.dataset.ordReady) return;
    section.dataset.ordReady = '1';
    section.addEventListener('click', event => {
      const sub = event.target.closest?.('[data-ord-subtab]');
      if (sub) return setSubtab(sub.dataset.ordSubtab);
      const accept = event.target.closest?.('[data-ord-accept]');
      if (accept) {
        const result = window.TradeBarrels?.accept?.(accept.dataset.ordAccept);
        if (result) toast(result.message, result.ok);
        if (result?.ok) subtab = 'active'; // The letter became an order.
        render();
        return;
      }
      const letter = event.target.closest?.('[data-ord-letter]');
      if (letter) { window.MailDelivery?.open?.(letter.dataset.ordLetter); setTimeout(render, 0); }
    });
    document.getElementById('invTabOrders')?.addEventListener('click', render);
    render();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
  window.OrdersPanel = Object.freeze({ init, render, setSubtab, letters, unreadLetters, readLetters, activeOrders,
    debugSnapshot: () => ({ subtab, active: activeOrders().length, unread: unreadLetters().length, read: readLetters().length }) });
  window.DevCompanion?.registerStateProvider?.('ordersPanel', window.OrdersPanel.debugSnapshot);
})();
