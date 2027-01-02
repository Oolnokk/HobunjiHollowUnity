// CoopFarmAnimals: a co-op guest tending the host's animals (messages travel with js/coop-farm-objects.js).
//
// The host's farm is the only real one, so a guest's window changes no animal, trough or breeding pair itself. It asks; the
// host runs the same functions the solo game uses and answers. Bags belong to their own window: what a guest gives (fodder,
// a potion, an animal from the bag) leaves the bag when they ask and comes back if the host refuses, and what they receive
// arrives with the host's yes, graded with the guest's own skills. The host never touches its own bag for a guest.
//
// Two ways in, for a guest only:
//   - install() replaces the functions that only change the farm (housing, troughs, vats, growing up) with a request.
//   - js/farm-animals.js and js/farm-panel-core.js call feed(), collect(), ... after their own checks where a bag is involved.
// Petting is open to every guest. Taking an animal the owner marked for it is open to every farmhand. The rest needs the
// livestock grant. The host checks all of it again.
// Anything new that changes an animal must come through here or refuse guests. Refused for now: selling, buying,
// incubators and Honeyfuzzle Houses.
(() => {
  'use strict';

  let deps = null;          // { inventory, clampInventoryStack, refreshBag }
  let installed = false;
  let serving = false;      // Host: running something for a guest, so no naming window or message opens here.
  const asked = new Set();  // Guest: what waits for an answer and may not be asked twice.

  const isGuest = () => window.CoopWorld?.isGuest() === true;
  const mayTend = () => window.FarmAccess?.hasFarmPermission?.('livestock') === true;
  const NO_GRANT = Object.freeze(['pet', 'take']); // Needs no livestock grant.
  const REFUSED = Object.freeze({ ok: false, message: 'Only the farm’s owner (or a granted farmhand) can manage livestock.' });
  const ON_ITS_WAY = Object.freeze({ ok: false, message: 'Already on its way.' });
  const text = value => (typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : null);

  // ── Guest ─────────────────────────────────────────────────────────────
  function bag(key, change) { // Returns how much of it really fitted or was there.
    const before = Number(deps.inventory[key]) || 0;
    deps.inventory[key] = Math.max(0, Math.min(window.InventoryStacks?.MAX_TOTAL ?? Infinity, before + change));
    deps.clampInventoryStack(key);
    return (Number(deps.inventory[key]) || 0) - before;
  }
  // once: key that blocks a second request until the answer. done(answer): bag changes; returns the message to show, if not the host's.
  function ask(act, args, { once = null, done = null, message = 'On it…' } = {}) {
    if (!NO_GRANT.includes(act) && !mayTend()) return { ...REFUSED };
    if (once && asked.has(once)) return { ...ON_ITS_WAY };
    if (once) asked.add(once);
    window.CoopFarmObjects.askHost('animals', { act, args }, answer => {
      if (once) asked.delete(once);
      const said = done?.(answer);
      deps.refreshBag();
      return said ?? (act === 'pet' ? '' : answer.message);
    });
    return { ok: true, message };
  }

  function pet(id) { ask('pet', { id }, { once: 'pet:' + id }); }
  function collect(id, itemKey, kind) {
    return ask('collect', { id, itemKey }, {
      once: 'collect:' + id + ':' + itemKey, message: 'Collecting…',
      done: ({ ok, data }) => (ok ? window.FarmAnimals.receiveResource(kind, itemKey, Number(data?.hearts)).message : null),
    });
  }
  function feed(barnId, trough, itemKey, count) {
    if (!mayTend()) return { ...REFUSED };
    const paid = -bag(itemKey, -count);
    deps.refreshBag();
    return ask('feed', { barnId, trough, itemKey, count: paid }, {
      message: 'Filling the trough…',
      done: ({ ok, data }) => { const left = paid - (ok ? Math.max(0, Math.min(paid, Number(data?.moved) || 0)) : 0); if (left) bag(itemKey, left); },
    });
  }
  function emptyTrough(barnId, trough, slot, room) { // room: {item key: how many the bag still takes}.
    return ask('empty', { barnId, trough, slot: slot ?? null, room }, {
      once: 'empty:' + barnId + ':' + trough, message: 'Taking the fodder out…',
      done: ({ ok, data }) => { if (ok) for (const key of Object.keys(room)) { const count = Number(data?.goods?.[key]) || 0; if (count > 0) bag(key, count); } },
    });
  }
  function potion(act, id, itemKey) { // act: 'potion' for an animal, 'fertility' for a breeding pair.
    if (!mayTend()) return { ...REFUSED };
    bag(itemKey, -1);
    window.InventoryHeldOverride?.clearExhaustedBagHold?.(itemKey);
    deps.refreshBag();
    return ask(act, { id, itemKey }, { message: 'Giving the potion…', done: ({ ok }) => { if (!ok) bag(itemKey, 1); } });
  }
  function grow(id) { // Costs the guest's own tonic.
    const tonic = window.AnimalGrowth.CONFIG.item, once = 'grow:' + id;
    if (!mayTend()) return { ...REFUSED };
    if (asked.has(once)) return { ...ON_ITS_WAY };
    if (bag(tonic.key, -1) === 0) return { ok: false, message: `You need a ${tonic.label} to grow a Nursery baby.` };
    deps.refreshBag();
    return ask('grow', { id }, { once, message: 'Asking the host…', done: ({ ok }) => { if (!ok) bag(tonic.key, 1); } });
  }
  function add(itemKey, genotype) { // The animal has already left the bag, with its lineage.
    return ask('add', { itemKey, genotype }, {
      message: 'On its way to the Nursery…',
      done: ({ ok, data }) => {
        if (!ok) { bag(itemKey, 1); window.FarmAnimals.queueItemGenotype(itemKey, genotype); return; }
        const entry = data?.entry;
        if (entry?.id) window.AnimalBabyArrival?.requestName?.(entry, { scope: 'nursery', commit: name => window.FarmAnimals.renameLivestock(entry.id, name).ok });
      },
    });
  }
  function take(id, receive) { // receive(record): puts it in this player's stable, in this window.
    return ask('take', { id }, {
      once: 'take:' + id, message: 'Asking the host…',
      done: ({ ok, data }) => { if (ok && data?.entry) receive(data.entry); },
    });
  }
  const rename = (id, name) => ask('rename', { id, name }, { message: 'Renaming…' });
  function pair(a, b) {
    if (a?.source !== 'world' || b?.source !== 'world') return { ok: false, message: 'While you visit, only animals that live on this farm can be paired.' };
    return ask('pair', { a: a.id, b: b.id }, { once: 'pair:' + [a.id, b.id].sort().join(':'), message: 'Pairing them…' });
  }

  function install() { // On joining, when every other module has wrapped these already. Without a host they are the original.
    if (installed) return;
    installed = true;
    const route = (owner, name, request) => {
      const original = owner?.[name];
      if (typeof original !== 'function') return;
      owner[name] = function coopGuestAsks(...args) { return isGuest() ? request(...args) : original.apply(this, args); };
    };
    const message = 'Asking the host…';
    route(window.FarmAnimals, 'assignToBarn', (id, barnId) => ask('barn', { id, barnId }, { once: 'house:' + id, message }));
    route(window.FarmAnimals, 'unassignFromBarn', id => ask('outdoors', { id }, { once: 'house:' + id, message }));
    route(window.FarmAnimals, 'assignToTrough', (id, trough) => ask('trough', { id, trough: trough ?? null }, { once: 'trough:' + id, message }));
    route(window.DewVats, 'assignToVat', (id, vatId) => ask('vat', { id, vatId }, { once: 'vat:' + id, message }));
    route(window.DewVats, 'unassignFromVat', id => ask('unvat', { id }, { once: 'vat:' + id, message }));
    route(window.LivestockNursery, 'growBaby', grow);
  }

  function refreshViews() { // What the player has open, after the farm followed the host's answer.
    window.FarmTroughs?.refreshPanel?.();
    const open = document.getElementById('menuPanel')?.classList.contains('open') && document.getElementById('farmLivestockList')?.closest('.mp-pane.active'); // Not offsetParent: an animal's Manage window hides the list behind it, and must close when the animal leaves.
    if (open) window.FarmPanel?.render?.();
  }

  // ── Host ──────────────────────────────────────────────────────────────
  const animals = () => window.FarmAnimals;
  const HOST = Object.freeze({
    pet: ({ id }) => ({ ok: !!animals().petAnimal(id) }),
    collect({ id, itemKey }) {
      const taken = animals().takeReadyResource(id, itemKey);
      return taken.ok ? { ok: true, data: { hearts: taken.hearts } } : taken;
    },
    feed({ barnId, trough, itemKey, count }) {
      const result = animals().depositFeedToTrough(barnId, trough, itemKey, count, 'given');
      return { ...result, data: { moved: result.moved || 0 } };
    },
    empty({ barnId, trough, slot, room }) {
      const goods = {}, left = { plantFodder: Number(room?.plantFodder) || 0, meatFodder: Number(room?.meatFodder) || 0 };
      return { ...animals().withdrawFeedFromTrough(barnId, trough, slot, { goods, left }), data: { goods } };
    },
    barn: ({ id, barnId }) => animals().assignToBarn(id, barnId),
    outdoors: ({ id }) => animals().unassignFromBarn(id),
    trough: ({ id, trough }) => animals().assignToTrough(id, trough),
    vat: ({ id, vatId }) => window.DewVats.assignToVat(id, vatId),
    unvat: ({ id }) => window.DewVats.unassignFromVat(id),
    grow: ({ id }) => window.LivestockNursery.growBaby(id, { given: true }),
    rename: ({ id, name }) => animals().renameLivestock(id, name),
    pair: ({ a, b }) => window.FarmPanel.setBreedingPair({ source: 'world', id: a }, { source: 'world', id: b }),
    take({ id }) { // Theirs from here on: their window saves it with their farmer.
      const result = window.FarmPanel.releaseStableableLivestock(id);
      return { ...result, data: { entry: result.entry || null } };
    },
    add({ itemKey, genotype }) {
      const result = animals().addFromItem(itemKey, { given: true, carriedGenotype: genotype && typeof genotype === 'object' ? genotype : null });
      return { ...result, data: { entry: result.entry || null } };
    },
    potion: ({ id, itemKey }) => animals().administerBreedingPotion(id, itemKey, true),
    fertility: ({ id, itemKey }) => animals().administerFertilityPotion(id, itemKey, true),
  });
  const NEEDS_TEXT = Object.freeze(['id', 'barnId', 'vatId', 'itemKey', 'a', 'b', 'name']);
  const FREE_OF_SALE = Object.freeze(['pet', 'collect', 'feed', 'empty', 'add', 'fertility']); // The rest may not change an animal that waits for the shipping.

  function run(permissions, message) { // Host. permissions: null unless they are a farmhand.
    const act = message.act, args = message.args && typeof message.args === 'object' ? message.args : {};
    if (!Object.hasOwn(HOST, act)) return { ok: false, message: 'The host’s game does not know that.' };
    if (act === 'take' && !permissions) return { ok: false, message: 'Only the farm’s farmhands can take animals. Ask the owner to accept you in the Farm menu.' };
    if (!NO_GRANT.includes(act) && !permissions?.livestock) return { ...REFUSED };
    for (const name of NEEDS_TEXT) if (args[name] != null && !text(args[name])) return { ok: false, message: 'That did not arrive in one piece.' };
    if (!FREE_OF_SALE.includes(act) && window.PendingAnimalSales?.pendingFor) {
      const ids = [args.id, args.a, args.b];
      if (animals().recordsOf(ids).some(record => window.PendingAnimalSales.pendingFor(record))) return { ok: false, message: 'That animal is waiting to be sold.' };
    }
    serving = true;
    let result;
    try { result = HOST[act](args); } finally { serving = false; }
    window.FarmTroughs?.refreshPanel?.();
    return { ok: result?.ok === true, message: result?.message || '', ...(result?.data ? { data: JSON.parse(JSON.stringify(result.data)) } : {}) };
  }

  window.CoopFarmAnimals = Object.freeze({
    init(injected) { deps = injected; },
    install, isGuest, run, refreshViews, pet, collect, feed, emptyTrough, potion, add, take, rename, pair,
    get serving() { return serving; },
  });
})();
