// CoopFarmBuildings: a co-op guest working the larger farm buildings (mills, smokehouses, compost bins, the Seed Maker ...;
// messages travel with js/coop-farm-objects.js).
//
// Same rule as js/coop-farm-animals.js: the host's building is the only real one. A guest's window changes no queue, goods,
// storage or crop; js/farm-production.js calls queue(), seeds(), collect() and fertilize() here after its own checks. What a
// guest puts in leaves their bag when they ask, with its exact grades, and comes back if the host refuses. Finished goods
// arrive with the host's yes, and only as many as their bag takes. Batches from and deliveries to Farm Storage are the host's.
// The host never touches its own bag for a guest: those paths in js/farm-production.js take `given`.
// The building's storage grant is needed (planting for compost), and the host checks it again. Not here: placing, moving,
// and Honeyfuzzle Houses.
(() => {
  'use strict';

  let deps = null; // { inventory, clampInventoryStack, refreshBag }
  let collecting = false; // Guest: one collection at a time, or two would count on the same free places in the bag.
  const MAX_BATCH = 1e6;

  const isGuest = () => window.CoopWorld?.isGuest() === true;

  // ── Guest ─────────────────────────────────────────────────────────────
  function takeFromBag(itemKey, count) { // Lowest grades first, like the solo queue. Returns [{ stars, amount }], or null.
    const groups = window.CookingSystem.consumeQualityByPolicy(itemKey, count, 'lowest')?.groups;
    return groups ? groups.map(({ stars, amount }) => ({ stars, amount })) : null;
  }
  const giveBack = (itemKey, groups) => { for (const { stars, amount } of groups) window.CookingSystem.addQualityStock(itemKey, stars, amount); };
  function ask(act, args, message, done) { // done(answer) changes the bag and may return the message to show instead of the host's.
    deps.refreshBag();
    window.CoopFarmObjects.askHost('buildings', { act, args }, answer => {
      const said = done?.(answer);
      deps.refreshBag();
      return said ?? answer.message;
    });
    return { ok: true, message };
  }

  function queue(id, itemKey, count, source, outputs) {
    const groups = source === 'bag' ? takeFromBag(itemKey, count) : null;
    if (source === 'bag' && !groups) return { ok: false, message: 'Not enough ingredients available.' };
    return ask('queue', { id, itemKey, count, groups, outputs }, 'Bringing the ingredients…', ({ ok }) => { if (!ok && groups) giveBack(itemKey, groups); });
  }
  function seeds(id, parents) { // [{ source, itemKey }], one or two. Checked: this bag holds them.
    const paid = [];
    const sent = parents.map(({ source, itemKey }) => {
      if (source !== 'bag') return { source, itemKey };
      const [group] = takeFromBag(itemKey, 1) || [{ stars: 3, amount: 1 }];
      paid.push([itemKey, [group]]);
      return { source, itemKey, stars: group.stars };
    });
    return ask('seeds', { id, parents: sent }, 'Bringing the harvest…', ({ ok }) => { if (!ok) for (const [itemKey, groups] of paid) giveBack(itemKey, groups); });
  }
  function collect(id, destination, ready) { // ready: what this window shows there; the host decides what there really is.
    if (collecting) return { ok: false, message: 'Already on its way.' };
    const room = {};
    for (const { key } of ready) room[key] = Math.max(0, window.InventoryStacks.MAX_TOTAL - (Number(deps.inventory[key]) || 0));
    collecting = true;
    return ask('collect', { id, destination, room }, 'Collecting…', ({ ok, data }) => {
      collecting = false;
      if (ok && data?.goods) return window.FarmProduction.receiveGoods(data.goods, data.seeds === true).message;
    });
  }
  function fertilize(count) { // count: crops this window could fertilize, and has compost for.
    const pay = change => { deps.inventory.compostFertilizer = (Number(deps.inventory.compostFertilizer) || 0) + change; deps.clampInventoryStack('compostFertilizer'); };
    pay(-count);
    return ask('fertilize', { count }, 'Spreading the compost…', ({ ok, data }) => {
      const left = count - (ok ? Math.max(0, Math.min(count, Number(data?.used) || 0)) : 0);
      if (left) pay(left);
    });
  }
  function refreshViews() { window.FarmProduction?.refreshOpenPanel?.(); } // The answer changed what the player looks at.

  // ── Host ──────────────────────────────────────────────────────────────
  const production = () => window.FarmProduction;
  const text = value => typeof value === 'string' && value.length > 0 && value.length <= 200;
  const whole = (value, max) => Number.isSafeInteger(value) && value >= 1 && value <= max;
  const broken = () => ({ ok: false, message: 'That did not arrive in one piece.' });
  const plainOutput = value => !!value && text(value.key) && text(value.label);
  const HOST = Object.freeze({
    queue({ id, itemKey, count, groups, outputs }) {
      if (!text(itemKey) || !whole(count, MAX_BATCH)) return broken();
      if (groups == null) return production().enqueue(id, itemKey, count, 'storage');
      if (!Array.isArray(groups) || groups.length > 5 || !groups.every(group => whole(group?.stars, 5) && whole(group.amount, count))
        || groups.reduce((sum, group) => sum + group.amount, 0) !== count) return broken();
      const made = Array.isArray(outputs) && outputs.length > 0 && outputs.length <= 4 && outputs.every(plainOutput) ? outputs : null;
      return production().enqueue(id, itemKey, count, 'given', null, { groups, outputs: made });
    },
    seeds({ id, parents }) {
      if (!Array.isArray(parents) || parents.length < 1 || parents.length > 2) return broken();
      const choices = [];
      for (const parent of parents) {
        if (!text(parent?.itemKey)) return broken();
        if (parent.source === 'storage') choices.push({ source: 'storage', itemKey: parent.itemKey });
        else if (whole(parent.stars, 5)) choices.push({ source: 'given', itemKey: parent.itemKey, stars: parent.stars });
        else return broken();
      }
      return production().enqueueSeeds(id, choices[0], choices[1] || null, true);
    },
    collect({ id, destination, room }) {
      if (destination === 'storage') return production().collect(id, 'storage');
      const result = production().handOver(id, room && typeof room === 'object' ? room : {});
      return result.goods ? { ...result, data: { goods: result.goods, seeds: result.seeds } } : result;
    },
    fertilize({ count }) {
      if (!whole(count, MAX_BATCH)) return broken();
      const result = production().fertilize(count);
      return { ...result, data: { used: result.used || 0 } };
    },
  });

  function run(permissions, message) { // Host. permissions: null unless they are a farmhand.
    const act = message.act, args = message.args && typeof message.args === 'object' ? message.args : {};
    if (!Object.hasOwn(HOST, act)) return { ok: false, message: 'The host’s game does not know that.' };
    if (act === 'fertilize' ? !permissions?.plant : !permissions?.storage) return { ok: false, message: act === 'fertilize' ? 'Planting permission required.' : 'Storage permission required.' };
    if (act !== 'fertilize' && !text(args.id)) return broken();
    const result = HOST[act](args);
    window.FarmPanel?.refreshProductionViews?.();
    return { ok: result?.ok === true, message: result?.message || '', ...(result?.data ? { data: JSON.parse(JSON.stringify(result.data)) } : {}) };
  }

  window.CoopFarmBuildings = Object.freeze({
    init(injected) { deps = injected; },
    isGuest, run, refreshViews, queue, seeds, collect, fertilize,
  });
})();
