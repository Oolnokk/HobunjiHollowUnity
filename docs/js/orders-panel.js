// Orders tab: every order and letter in one place, between Pack and Gear in the Inventory pane.
//
// Lifecycle: an order starts as an unread letter, becomes a read letter, and once accepted leaves the letter
// lists and shows under Active as the containers (or delivery) to fulfil. There is no Completed tab: finished
// orders simply leave. Letters of all kinds (trade orders, sightings, story mail) live here, not in Key Items.
(() => {
  'use strict';
  if (window.OrdersPanel) return;
  let subtab = 'active'; // 'active' | 'unread' | 'read'
  let deps = null; // Live inventory, item definitions and zone labels from the game.
  let selectedId = null; // Selection survives refreshes until the entry leaves the current subtab.
  let visibleEntries = []; // Current rendered snapshot, reused for cheap mouse/controller selection.
  let listMarkup = null, detailMarkup = null; // Avoid rebuilding buttons or resetting sidebar scroll on unchanged refreshes.
  const esc = value => String(value ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const toast = (message, ok) => (window.Combat?.deps?.showToast || window.showToast)?.(message, ok);

  const itemLabel = key => deps?.ITEM_DEFS?.[key]?.label || String(key || 'Unknown item').replace(/_/g, ' ');
  const zoneLabel = key => deps?.WMAP_ZONE_LABELS?.[key] || key || '';
  const directions = point => point ? window.BurdenDeliveries?.directions?.(point) || point : '';
  const rewardText = (gold, favor, motes) => [gold ? `${gold}g` : '', favor ? `${favor} Favor` : '', motes ? `${motes} Motes of Craft` : ''].filter(Boolean).join(' + ');
  const barrelFirst = (a, b) => Number(!!b.barrel) - Number(!!a.barrel);

  // Only still-open trade offers belong in the letter stages.
  function letterEntries() {
    const offers = new Map((window.TradeBarrels?.openOffers?.() || []).map(offer => [offer.letterId, offer])); // Join mail to live offers once.
    return (window.MailDelivery?.letters?.() || []).filter(letter => !letter.id.startsWith('trade-order-') || offers.has(letter.id))
      .map(letter => {
        const offer = offers.get(letter.id); // Used for barrel priority and accepting from the sidebar.
        const noun = offer?.container === 'crate' ? 'crate' : 'barrel'; // Offer metadata is authoritative for the preview.
        const amount = offer?.amount > 0 ? `${offer.amount} per ${noun}` : '';
        const terms = offer ? [amount, offer.expires != null ? `Accept by day ${offer.expires}` : ''].filter(Boolean).join(' · ') : '';
        return { ...letter, barrel: !!offer && (offer.container || 'barrel') === 'barrel', icon: offer ? (offer.container === 'crate' ? '📦' : '🛢️') : '📜',
          subtitle: [`From ${letter.from}`, amount].filter(Boolean).join(' · '), detail: [terms, letter.body].filter(Boolean).join('\n\n'), letterId: letter.id, offerId: offer?.id };
      }).sort(barrelFirst);
  }
  const letters = letterEntries;
  const unreadLetters = () => letters().filter(letter => !letter.read);
  const readLetters = () => letters().filter(letter => letter.read);

  function deliveryOrder(entry) {
    const destination = directions(entry.pointId); // Live destination, including seasonal chief camp location.
    const payment = entry.rewardText || [rewardText(entry.reward?.gold), ...Object.entries(entry.reward?.items || {}).map(([key, qty]) => `${qty}× ${itemLabel(key)}`)].filter(Boolean).join(' + ');
    return { id: entry.id, icon: entry.icon || '📦', title: entry.title || 'Delivery',
      barrel: entry.container === 'barrel' || entry.icon === '🛢️', subtitle: entry.container || entry.icon === '🛢️' ? entry.desc || destination : destination || entry.from,
      detail: [entry.desc, entry.need > 1 ? `${entry.done || 0}/${entry.need} delivered.` : '', destination ? `Deliver to the circle by the road at ${destination}.` : '',
        entry.from ? `From ${entry.from}.` : '', entry.rewardText || (payment ? `Reward: ${payment}` : '')].filter(Boolean).join('\n\n'), ready: !!entry.ready };
  }

  function questOrder(id, progress) {
    const task = { ...progress, id }; // Commission and bounty APIs receive the actual quest identity.
    const giver = task.npcName || 'Unknown requester';
    if (task.kind === 'delivery') return deliveryOrder(task);
    if (task.kind === 'bounty' || task.captainName) {
      const target = task.captainName || 'Unknown captain';
      const zone = task.zoneLabel || zoneLabel(task.zoneId);
      const rank = window.BountyBoard?.RANK_LABELS?.[task.tier];
      const marked = window.BountyBoard?.markers?.has?.(id);
      return { id, icon: '🎯', title: `Bounty: ${target}`, subtitle: [zone, rank].filter(Boolean).join(' · '),
        detail: [`Defeat ${target}${zone ? ' in ' + zone : ''}.`, rank ? `Danger: ${rank}.` : '', marked ? 'Camp or hideout located — marked on the map.' : 'Track down the captain’s camp or hideout.', task.rewardGold ? `Reward: ${task.rewardGold}g.` : ''].filter(Boolean).join('\n\n'), ready: !!task.ready };
    }
    if (task.commission) {
      const commission = task.commission;
      const objective = commission.type === 'furniture' ? commission.furnitureLabel : commission.articleLabel;
      const requirement = window.NpcCraftingCommissionDelivery?.requirementText?.(task) || `Craft ${objective || 'the requested piece'}.`;
      const quote = window.NpcCraftingCommissionGenerator?.rewardQuote?.(task);
      const ready = !!window.NpcCraftingCommissionDelivery?.isReady?.(task);
      const payment = rewardText(quote?.gold ?? task.rewardGold, quote?.favor ?? task.rewardFriendship, quote?.motes ?? task.rewardMotes);
      return { id, icon: '🛠️', title: `Craft: ${objective || 'Commission'}`, subtitle: `${giver}'s commission`,
        detail: [requirement, `Return the finished piece to ${giver}.`, payment ? `Reward: ${payment}.` : ''].filter(Boolean).join('\n\n'), ready };
    }
    const items = Array.isArray(task.items) ? task.items.filter(item => item?.itemKey && item.qty > 0) : []; // Valid fetch requirements only.
    const objective = items.map(item => `${item.qty}× ${itemLabel(item.itemKey)}`).join(', ');
    const counts = items.map(item => `${item.qty}× ${itemLabel(item.itemKey)}${deps?.inventory ? ` (have ${deps.inventory[item.itemKey] || 0})` : ''}`).join('\n');
    const quote = deps && items.length && items.length === task.items.length ? window.ProceduralTasks?.rewardPreview?.(task) : null;
    const payment = rewardText(quote?.gold ?? task.rewardGold, quote?.favor ?? task.rewardFriendship);
    const ready = deps?.inventory && items.length ? items.length === task.items.length && items.every(item => (deps.inventory[item.itemKey] || 0) >= item.qty) : !!task.ready;
    const deadline = task.deadlineDay == null ? '' : quote?.onTime === false ? 'Deadline passed — no on-time bonus.' : `On-time bonus through day ${task.deadlineDay}.`;
    return { id, icon: task.kind === 'request' ? '❗' : '💌', title: objective || task.title || `${giver}'s ${task.kind}`,
      subtitle: `${giver}'s ${task.kind}`, detail: [task.desc, counts || 'No delivery items recorded.', `Turn in to ${giver}.`, payment ? `Reward: ${payment}.` : '', deadline].filter(Boolean).join('\n\n'), ready };
  }

  function activeOrders() {
    const containers = (window.BurdenDeliveries?.listed?.() || []).map(deliveryOrder); // Farm-persistent trade containers.
    const quests = Object.entries(window.QuestProgressStore?.snapshot?.() || {})
      .filter(([, state]) => state?.status === 'available' && !state.progress?.hidden
        && ['delivery', 'request', 'favor', 'bounty'].includes(state.progress?.kind))
      .map(([id, state]) => {
        try { return questOrder(id, state.progress); }
        catch (error) {
          // A malformed legacy quest should not hide the rest of the Orders tab or break the Pack refresh.
          return { id, icon: '📦', title: state.progress.title || state.progress.npcName || 'Order',
            subtitle: 'Order details unavailable', detail: String(error?.message || error), ready: false };
        }
      });
    return [...containers, ...quests].sort(barrelFirst);
  }

  function row(entry) {
    const badge = entry.ready ? 'Ready' : entry.letterId && !entry.read ? 'Unread' : '';
    return `<div class="ord-row${badge === 'Unread' ? ' ord-unread' : ''}" id="ord-row-${esc(entry.id)}">`
      + `<button type="button" class="ord-main" id="ord-select-${esc(entry.id)}" data-ord-select="${esc(entry.id)}">`
      + `<span class="ord-icon">${esc(entry.icon || '📜')}</span><span class="ord-text"><b>${esc(entry.title)}</b>`
      + (entry.subtitle ? `<small>${esc(entry.subtitle)}</small>` : '') + '</span>'
      + (badge ? `<span class="ord-badge">${esc(badge)}</span>` : '') + '</button></div>';
  }
  function sidebar(entry) {
    if (!entry) return '<div class="ord-empty">Select an order or letter.</div>';
    return `<div class="ord-detail-heading"><span>${esc(entry.icon || '📜')}</span><b>${esc(entry.title)}</b></div>`
      + (entry.subtitle ? `<div class="ord-detail-subtitle">${esc(entry.subtitle)}</div>` : '')
      + (entry.detail ? `<div class="ord-detail-body">${esc(entry.detail)}</div>` : '')
      + (entry.ready ? '<div class="ord-badge">Ready</div>' : '')
      + (entry.letterId ? `<button type="button" class="ord-accept" id="ord-open-${esc(entry.letterId)}" data-ord-letter="${esc(entry.letterId)}">Open letter</button>` : '')
      + (entry.offerId ? `<button type="button" class="ord-accept" id="ord-accept-${esc(entry.offerId)}" data-ord-accept="${esc(entry.offerId)}">Accept order</button>` : '');
  }
  function updateSelection() {
    const host = document.getElementById('invOrdersList'); // Stable list node; selection never rebuilds its rows.
    const detail = document.getElementById('invOrdersDetail');
    const selected = visibleEntries.find(entry => entry.id === selectedId) || visibleEntries[0];
    selectedId = selected?.id || null;
    for (const button of host?.querySelectorAll('[data-ord-select]') || []) {
      const pressed = button.dataset.ordSelect === selectedId ? 'true' : 'false';
      if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
    }
    if (detail) {
      const content = sidebar(selected);
      if (detailMarkup !== content) { detail.innerHTML = content; detailMarkup = content; detail.scrollTop = 0; }
    }
  }
  function selectEntry(id) {
    if (id === selectedId || !visibleEntries.some(entry => entry.id === id)) return;
    selectedId = id;
    updateSelection();
  }
  function render() {
    const host = document.getElementById('invOrdersList');
    if (!host) return false;
    const mail = letters(); // One consistent snapshot for counts, unread pulse and visible entries.
    const lists = { active: activeOrders(), unread: mail.filter(letter => !letter.read), read: mail.filter(letter => letter.read) };
    for (const button of document.querySelectorAll('[data-ord-subtab]')) {
      const id = button.dataset.ordSubtab;
      const active = id === subtab;
      if (button.classList.contains('active') !== active) button.classList.toggle('active', active);
      if (button.getAttribute('aria-pressed') !== String(active)) button.setAttribute('aria-pressed', String(active));
      const label = id[0].toUpperCase() + id.slice(1);
      const text = lists[id].length ? `${label} (${lists[id].length})` : label;
      if (button.textContent !== text) button.textContent = text;
    }
    const badge = document.getElementById('invOrdersBadge');
    const hasUnread = lists.unread.length > 0; // Only currently visible unread letters may drive the mail pulse.
    if (badge) {
      const text = hasUnread ? String(lists.unread.length) : '';
      if (badge.textContent !== text) badge.textContent = text;
      if (badge.hidden === hasUnread) badge.hidden = !hasUnread;
    }
    const body = document.body;
    if (body && body.classList.contains('mail-unread-present') !== hasUnread) body.classList.toggle('mail-unread-present', hasUnread);
    visibleEntries = lists[subtab];
    const html = visibleEntries.length ? visibleEntries.map(row).join('') : `<div class="ord-empty">No ${subtab === 'active' ? 'active orders' : subtab + ' letters'}.</div>`;
    // Track last markup rather than reading innerHTML: selected attributes are updated separately.
    if (listMarkup !== html) { host.innerHTML = html; listMarkup = html; }
    updateSelection();
    return true;
  }
  function focusSelection() {
    const row = selectedId != null && document.getElementById('ord-select-' + selectedId); // Stable DOM identity across rebuilt lists.
    const target = row || document.querySelector?.('[data-ord-subtab][aria-pressed="true"]'); // Empty unread tab still has a usable navigation target.
    target?.focus?.();
    return !!target;
  }
  function setSubtab(id) {
    if (['active', 'unread', 'read'].includes(id) && subtab !== id) { subtab = id; selectedId = null; }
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
        if (result?.ok) { subtab = 'active'; selectedId = null; } // The letter became an order.
        render();
        return;
      }
      const select = event.target.closest?.('[data-ord-select]');
      if (select) { selectEntry(select.dataset.ordSelect); return; }
      const letter = event.target.closest?.('[data-ord-letter]');
      if (letter) { window.MailDelivery?.open?.(letter.dataset.ordLetter); setTimeout(render, 0); }
    });
    section.addEventListener('hobunji-controller-focus', event => {
      const button = event.target.closest?.('[data-ord-select]');
      if (button) selectEntry(button.dataset.ordSelect); // Highlighting a controller row previews it without rebuilding the list.
    });
    render();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
  window.OrdersPanel = Object.freeze({ init, bindDeps: injected => { deps = injected; }, render, setSubtab, focusSelection, letters, unreadLetters, readLetters, activeOrders,
    debugSnapshot: () => ({ subtab, selectedId, active: activeOrders().length, unread: unreadLetters().length, read: readLetters().length }) });
  window.DevCompanion?.registerStateProvider?.('ordersPanel', window.OrdersPanel.debugSnapshot);
})();
