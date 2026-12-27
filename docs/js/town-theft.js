// Stolen goods: the ledger of what was taken and from whom, witnesses and the
// bounty they raise, the Spearhead captain's arrest (fine or jail), laundering
// and the favor it costs. Shop shelves and mannequins (js/town-shop-displays.js)
// report thefts here; sale paths ask sellableCount() so stolen goods stay
// unsellable until laundered.
(function (root) {
  'use strict';

  const CAPTAIN = 'spearhead_unumanuk', OFFENCE = 'theft', FACILITY = 'watchhouse-west';
  const WITNESS_RADIUS = 4; // Matches public indecency's witness range.
  const FINE_MULTIPLIER = 2, GOLD_PER_JAIL_DAY = 250, MAX_JAIL_DAYS = 14;
  const GOLD_PER_FAVOR_POINT = 20, MAX_FAVOR_LOSS = 200; // 40 points = one heart (NpcFavorBalance).
  // Lore-forgiving townsfolk lose a fifth of what everyone else does.
  const FORGIVING = new Set(['father_hunundi_hodu', 'teacup_unumanuk', 'pahu', 'leaf', 'khannibarri_agent',
    'gorobi_ginju', 'namui_u_hakaru', 'takua_ao_hakaru']);
  const FORGIVENESS = 0.2, OWNER_MULTIPLIER = 2;
  const LINES = Object.freeze([
    'Thief! Put that back!',
    'Hey! You never paid for that!',
    'By the Breath, are you stealing?',
    "I saw that, <playerName>. The Spearheads will hear of it!",
  ]);

  let deps = null, ledger = {}, bounty = null, choosing = false;

  const emptyBounty = () => ({ value: 0, owners: [] });
  const wholeQty = value => Math.max(0, Math.floor(Number(value) || 0));

  function init(injected) {
    deps = injected;
    root.GuardSystem?.registerOffence?.(OFFENCE, {
      eligible: (area, p) => !!bounty && !!p && !!root.PublicIndecency?.publicArea?.(area),
      isGuard: walker => walker?.rec?.id === CAPTAIN,
      dialogue: 'Stop there. I have had word of thieving. You will answer for it, here and now.',
      onDetect: walker => speak(walker, 'You! Thief! Stand still!'),
      onCapture: (walker, valid) => capture(valid),
    });
  }

  // ── Ledger ────────────────────────────────────────────────────────
  const storageCount = key => wholeQty(deps?.getFarmStorage?.()?.[key]);
  const heldCount = key => wholeQty(deps?.inventory?.[key]) + storageCount(key);
  const ledgerCount = key => (ledger[key] || []).reduce((sum, entry) => sum + entry.qty, 0);

  function dropFromLedger(key, qty) {
    const list = ledger[key];
    if (!list) return [];
    const dropped = [];
    while (qty > 0 && list.length) {
      const entry = list[0], n = Math.min(entry.qty, qty);
      entry.qty -= n; qty -= n;
      dropped.push({ ...entry, qty: n });
      if (entry.qty <= 0) list.shift();
    }
    if (!list.length) delete ledger[key];
    return dropped;
  }
  // Stolen goods that were eaten or used up are no longer held, so no longer counted.
  function reconcile() {
    for (const key of Object.keys(ledger)) {
      const extra = ledgerCount(key) - heldCount(key);
      if (extra > 0) dropFromLedger(key, extra);
    }
  }
  function stolenCount(key) { reconcile(); return ledgerCount(key); }
  // How many of `count` units in the Pack may be sold, gifted to a buyer or shipped.
  function sellableCount(key, count = wholeQty(deps?.inventory?.[key])) {
    return ledger[key] ? Math.max(0, count - stolenCount(key)) : count;
  }

  function clothingArticles() {
    const gear = deps?.getGear?.();
    const seen = new Set();
    for (const list of [deps?.getPackClothing?.(), gear?.clothingItems, Object.values(gear?.clothing || {})])
      for (const item of list || []) if (item?.stolen) seen.add(item);
    return [...seen];
  }
  // Every stolen thing still held, one row per inventory key and per article.
  function heldStolen() {
    reconcile();
    const rows = [];
    for (const [key, list] of Object.entries(ledger)) for (const entry of list)
      rows.push({ key, qty: entry.qty, price: entry.price, owners: entry.owners || [] });
    for (const item of clothingArticles()) rows.push({ article: item, qty: 1, price: item.stolen.price, owners: item.stolen.owners || [] });
    return rows;
  }
  const heldValue = () => heldStolen().reduce((sum, row) => sum + row.qty * (Number(row.price) || 0), 0);

  // Laundered goods are ordinary goods again: nothing to fine and no favor to lose,
  // so their worth also comes off whatever a witness reported.
  function forgive(value) {
    if (!bounty) return;
    bounty.value -= value;
    if (bounty.value <= 0) { bounty = null; return; }
    const owners = new Set(heldStolen().flatMap(row => row.owners));
    bounty.owners = bounty.owners.filter(id => owners.has(id));
  }
  function launder(key, qty = Infinity) {
    const dropped = dropFromLedger(key, Math.min(qty, ledgerCount(key)));
    forgive(dropped.reduce((sum, e) => sum + e.qty * e.price, 0));
    return dropped.reduce((sum, e) => sum + e.qty, 0);
  }
  function launderArticle(item) {
    if (!item?.stolen) return false;
    const value = Number(item.stolen.price) || 0;
    delete item.stolen;
    forgive(value);
    return true;
  }
  function launderAll() {
    ledger = {};
    for (const item of clothingArticles()) delete item.stolen;
    bounty = null;
  }

  // ── Theft and witnesses ───────────────────────────────────────────
  function speak(walker, line) {
    return root.AmbientDialogue?.showSocialResponse?.(walker, { text: line, accepted: false, reason: 'theft', vocabulary: false });
  }
  function witness() {
    const area = deps.getCurrentArea(), p = deps.playerPosition?.();
    if (!p || !deps.ready?.()) return null;
    for (const walker of deps.getWalkers()) {
      const id = walker?.rec?.id, pos = walker?.root?.position;
      if (!id || walker.rec.isChild || walker.animalDef || walker.area !== area || !pos ||
          Math.hypot(pos.x - p.x, pos.z - p.z) > WITNESS_RADIUS ||
          root.NpcInteractionPolicy?.isPassiveGreatFey?.(id) ||
          root.HobunjiDrunkGameplayBridge?.isNpcBlackedOut?.(id) || !deps.canWitness(walker)) continue;
      return walker;
    }
    return null;
  }
  // Called once goods are already in the Pack. items: [{ key, qty, price }] for
  // inventory goods, or [{ article, price }] for clothing; price is per unit.
  function recordTheft(items, owners = []) {
    let value = 0;
    for (const item of items) {
      const price = Math.max(1, Math.round(Number(item.price) || 1)), qty = item.article ? 1 : wholeQty(item.qty);
      if (!qty) continue;
      value += price * qty;
      if (item.article) item.article.stolen = { price, owners: [...owners] };
      else (ledger[item.key] ||= []).push({ qty, price, owners: [...owners] });
    }
    const seen = witness();
    if (!seen) return { witnessed: false, value };
    bounty ||= emptyBounty();
    bounty.value += value;
    bounty.owners = [...new Set([...bounty.owners, ...owners])];
    const line = LINES[Math.floor(Math.random() * LINES.length)].replace('<playerName>', deps.playerName?.() || 'neighbor');
    speak(seen, line);
    deps.showToast('👁️ Seen stealing! The Spearheads have been told.', false);
    return { witnessed: true, value, witness: seen.rec.id };
  }

  // ── Penalty ───────────────────────────────────────────────────────
  function penalty() {
    const value = Math.max(heldValue(), bounty?.value || 0); // Eating the evidence does not shrink what was seen taken.
    const fine = Math.max(1, Math.round(value * FINE_MULTIPLIER));
    const days = Math.max(1, Math.min(MAX_JAIL_DAYS, Math.ceil(fine / GOLD_PER_JAIL_DAY)));
    const owners = new Set(bounty?.owners || []);
    for (const row of heldStolen()) for (const id of row.owners) owners.add(id);
    return { fine, days, owners };
  }
  const isTownsfolk = record => !!record?.id && !/^(<|shrine|banubu|rahayobi)/.test(record.homeId || '') && !/deceased/.test(record.id);
  function favorLosses(fine, owners) {
    const base = Math.max(1, Math.min(MAX_FAVOR_LOSS, Math.round(fine / GOLD_PER_FAVOR_POINT)));
    const spouse = root.RomanceSystem?.getSpouse?.()?.npcId;
    return (deps.npcRecords?.() || []).filter(isTownsfolk)
      .filter(record => record.id !== spouse && !root.RomanceFamily?.isWardrobeChild?.(record.id))
      .map(record => ({ id: record.id, loss: base * (owners.has(record.id) ? OWNER_MULTIPLIER : 1) * (FORGIVING.has(record.id) ? FORGIVENESS : 1) }));
  }
  function applyFavor(fine, owners) {
    let total = 0;
    for (const { id, loss } of favorLosses(fine, owners)) {
      const state = root.DialogueContent?.getNpcDlgState?.(id); // Written directly: one summary popup instead of one per neighbour.
      if (!state) continue;
      state.favor = Math.round(((Number(state.favor) || 0) - loss) * 10000) / 10000;
      root.DialogueContent.recordNpcMemory?.(id, 'theft');
      total += loss;
    }
    return total;
  }

  function choosePenalty({ fine, days }) {
    const doc = root.document;
    return new Promise(resolve => {
      const gold = wholeQty(deps.inventory.gold);
      const overlay = doc.createElement('div');
      overlay.id = 'theftPenalty';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.style.cssText = 'position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;background:rgba(10,8,6,.75);padding:16px';
      overlay.innerHTML = '<div style="background:#2b2118;color:#f3e6cf;border:2px solid #8a6a3a;border-radius:10px;padding:18px;max-width:360px;text-align:center;font:15px/1.4 sans-serif">'
        + '<h3 style="margin:0 0 8px">Arrested for theft</h3>'
        + `<p style="margin:0 0 12px">You keep what you took, and it is yours once you have answered for it. Fine: <b>${fine}g</b> (you carry ${gold}g). Or <b>${days} day${days > 1 ? 's' : ''}</b> in the watchhouse.</p>`
        + `<button type="button" data-choice="fine" ${gold < fine ? 'disabled' : ''} style="margin:4px;padding:10px 14px">Pay ${fine}g</button>`
        + `<button type="button" data-choice="jail" style="margin:4px;padding:10px 14px">Serve ${days} day${days > 1 ? 's' : ''}</button></div>`;
      const done = choice => { overlay.remove(); root.removeEventListener('keydown', swallow, true); resolve(choice); };
      // Keys must not move the arrested player underneath the choice.
      const swallow = event => { if (!['Tab', 'Enter', ' '].includes(event.key)) event.stopImmediatePropagation(); };
      root.addEventListener('keydown', swallow, true);
      overlay.addEventListener('click', event => {
        const button = event.target.closest?.('button[data-choice]');
        if (button && !button.disabled) done(button.dataset.choice);
      });
      doc.body.appendChild(overlay);
      (overlay.querySelector('button:not([disabled])'))?.focus();
    });
  }

  async function capture(valid) {
    if (!valid() || !bounty || choosing) return;
    choosing = true;
    let lock = null;
    try {
      const terms = penalty();
      lock = root.CharacterActionLocks?.acquire?.({ owner: 'theft-arrest', participants: ['player'], timeoutMs: 600000 });
      deps.closeDialogue?.();
      const choice = await (deps.choosePenalty || choosePenalty)(terms);
      if (!valid()) return;
      const gold = wholeQty(deps.inventory.gold);
      if (choice === 'fine' && gold >= terms.fine) {
        deps.inventory.gold = gold - terms.fine;
        settle(terms);
        deps.showToast(`Paid a ${terms.fine}g fine. Your goods are yours now; the town thinks less of you.`, false);
        return;
      }
      if (!await root.JailSystem.prepare(FACILITY) || !valid()) { deps.showToast('The cell is not ready. The bounty stands.', false); return; }
      const before = { ledger: structuredClone(ledger), bounty: structuredClone(bounty), articles: clothingArticles().map(item => [item, item.stolen]) };
      launderAll(); // Saved together with the sentence, so a reload cannot keep one without the other.
      if (!root.JailSystem.sentenceFor({ facilityId: FACILITY, offenceId: OFFENCE, hours: terms.days * 24, includeGear: true })) {
        ledger = before.ledger; bounty = before.bounty;
        for (const [item, stolen] of before.articles) item.stolen = stolen;
        deps.showToast('The arrest could not be recorded. The bounty stands.', false);
        return;
      }
      applyFavor(terms.fine, terms.owners);
      deps.save?.();
      root.WorldPopupText?.queueReward?.('favor', '− Favor across town');
      deps.showToast(`Jailed ${terms.days} day${terms.days > 1 ? 's' : ''} for theft. Your goods are yours now; the town thinks less of you.`, false);
    } finally { choosing = false; lock?.release?.(); }
  }
  function settle(terms) {
    applyFavor(terms.fine, terms.owners);
    launderAll();
    root.WorldPopupText?.queueReward?.('favor', '− Favor across town');
    deps.refresh?.();
    deps.save?.(true);
  }

  // ── Black pack (js/slagothim-traders.js) ─────────────────────────
  // One trader in about a third of caravans buys stolen goods, or washes them for a fee.
  const FENCE_BUY_RATE = 0.5, LAUNDER_RATE = 0.3;
  function hashText(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d); h = Math.imul(h ^ (h >>> 15), 0x846ca68b); // Spreads near-identical caravan ids.
    return (h ^ (h >>> 16)) >>> 0;
  }
  // The member index carrying the black pack, or -1 when this caravan has none.
  function fenceMember(caravanId, memberCount) {
    if (!memberCount || hashText('black:' + caravanId) % 3 !== 0) return -1;
    return hashText('who:' + caravanId) % memberCount;
  }
  const fenceQuote = (row, qty = row.qty) => ({
    sale: Math.max(1, Math.floor(row.price * FENCE_BUY_RATE)) * qty,
    fee: Math.max(1, Math.ceil(row.price * LAUNDER_RATE * qty)),
  });
  // Only what is in the Pack can change hands; goods in Gear or farm storage can still be washed.
  function fenceSell(row) {
    if (row.article) {
      const pack = deps.getPackClothing(), index = pack.indexOf(row.article);
      if (index < 0) return 0;
      const earned = fenceQuote(row, 1).sale;
      pack.splice(index, 1);
      launderArticle(row.article);
      deps.inventory.gold = wholeQty(deps.inventory.gold) + earned;
      return earned;
    }
    if (!wholeQty(deps.inventory[row.key]) || !ledger[row.key]) return 0;
    const earned = fenceQuote(ledger[row.key][0], 1).sale;
    deps.inventory[row.key] -= 1;
    launder(row.key, 1);
    deps.clampInventoryStack?.(row.key);
    deps.inventory.gold = wholeQty(deps.inventory.gold) + earned;
    return earned;
  }
  function fenceLaunder(row) {
    const { fee } = fenceQuote(row);
    if (wholeQty(deps.inventory.gold) < fee) return false;
    if (row.article ? !launderArticle(row.article) : !launder(row.key, row.qty)) return false;
    deps.inventory.gold -= fee;
    return true;
  }
  // Ledger rows of one key merge into one line.
  function fenceRows() {
    const rows = new Map(), articles = [];
    for (const row of heldStolen()) {
      if (row.article) { articles.push({ ...row, label: row.article.label }); continue; }
      const merged = rows.get(row.key) || { key: row.key, qty: 0, value: 0 };
      merged.qty += row.qty; merged.value += row.qty * row.price;
      rows.set(row.key, merged);
    }
    return [...[...rows.values()].map(row => ({ ...row, price: row.value / row.qty,
      label: deps.ITEM_DEFS?.[row.key]?.label || deps.TOOL_ITEM_DEFS?.[row.key]?.label || row.key })), ...articles];
  }
  function renderFence(list, rerender) {
    const doc = root.document;
    const heading = doc.createElement('div');
    heading.className = 'shop-section-label';
    heading.textContent = '🎒 Black Pack — stolen goods, no questions';
    list.appendChild(heading);
    const rows = fenceRows();
    if (!rows.length) {
      const empty = doc.createElement('div');
      empty.className = 'gs-sell-empty';
      empty.textContent = 'You carry nothing that needs a quiet buyer.';
      list.appendChild(empty);
    }
    const act = () => { deps.refresh?.(); deps.save?.(true); rerender(); };
    for (const row of rows) {
      const quote = fenceQuote(row);
      const sellable = row.article ? deps.getPackClothing().includes(row.article) : wholeQty(deps.inventory[row.key]) > 0;
      const element = doc.createElement('div');
      element.className = 'shop-row';
      element.innerHTML = '<div class="sh-icon">🕶️</div><div class="sh-info"><div class="sh-name"></div><div class="sh-desc"></div></div>'
        + `<div class="gs-sell-actions"><button class="shop-buy-btn" type="button" data-fence="sell"${sellable ? '' : ' disabled'}>Sell 1 (${fenceQuote(row, 1).sale}g)</button>`
        + `<button class="shop-buy-btn" type="button" data-fence="launder"${wholeQty(deps.inventory.gold) < quote.fee ? ' disabled' : ''}>Launder (${quote.fee}g)</button></div>`;
      element.querySelector('.sh-name').textContent = row.label + (row.qty > 1 ? ' ×' + row.qty : '');
      element.querySelector('.sh-desc').textContent = 'Stolen. Laundered goods are honestly yours again.';
      element.querySelector('[data-fence="sell"]').addEventListener('click', () => {
        const earned = fenceSell(row);
        if (earned) { deps.showToast('Sold ' + row.label + ' for ' + earned + 'g, no questions asked.', true); act(); }
      });
      element.querySelector('[data-fence="launder"]').addEventListener('click', () => {
        if (fenceLaunder(row)) { deps.showToast(row.label + ' is clean now.', true); act(); }
      });
      list.appendChild(element);
    }
  }

  // ── Persistence ───────────────────────────────────────────────────
  function serialize() {
    if (deps) reconcile();
    return { ledger: structuredClone(ledger), bounty: bounty && structuredClone(bounty) };
  }
  function restore(saved) {
    ledger = {};
    for (const [key, list] of Object.entries(saved?.ledger || {})) {
      const entries = (list || []).filter(e => wholeQty(e?.qty) > 0).map(e => ({ qty: wholeQty(e.qty), price: Number(e.price) || 1, owners: [...(e.owners || [])] }));
      if (entries.length) ledger[key] = entries;
    }
    bounty = saved?.bounty ? { value: Number(saved.bounty.value) || 0, owners: [...(saved.bounty.owners || [])] } : null;
  }

  root.TownTheft = Object.freeze({ init, fenceMember, renderFence, fenceRows, fenceSell, fenceLaunder, recordTheft, stolenCount, sellableCount, heldStolen, heldValue, launder, launderArticle, launderAll,
    penalty, favorLosses, capture, serialize, restore, hasBounty: () => !!bounty,
    FORGIVING, getDebug: () => ({ bounty: bounty && { ...bounty }, ledger: structuredClone(ledger) }) });
})(typeof window !== 'undefined' ? window : globalThis);
