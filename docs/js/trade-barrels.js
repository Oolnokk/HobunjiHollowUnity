// Trade barrels: bulk orders by mail.
//
// Now and then (likelier as Town Value rises) a letter comes from Jubmir for the Slagothim traders, from the IKMC, or
// from one of the tribal chiefs, asking for a barrel of one kind of thing. Accepting at the Messenger Bird Coop has a
// big pingdort drop an empty barrel nearby. The barrel is a burden saved with the farm (js/persistent-burdens.js): its
// order and contents are on the burden itself. Fill it from the Pack, and on the farm from Farm Storage and the
// pantry; carry it to the buyer's circle (js/burden-deliveries.js) for PAY_RATE times what its contents would sell for.
(() => {
  'use strict';
  if (window.TradeBarrels) return;
  const KIND = 'tradeBarrel', OFFERS_KEY = '__tradeOffers', PANTRY_KEY = '__pantry', SERIES = 'trade-order', SIGHTING = 'barrel-sighting';
  const PAY_RATE = 3, MAX_OFFERS = 2, OFFER_DAYS = 6;
  const DAILY_CHANCE = { base: 0.12, perTownValue: 0.06, max: 0.7 };
  const tagged = (...tags) => def => (def.tags || []).some(tag => tags.includes(String(tag)));
  // Orders beyond the kitchen. Everything the recipes accept as an ingredient is added to these by categories().
  // Nothing already worth hundreds apiece (metal bars, relics): at PAY_RATE a single barrel would make the farm.
  const EXTRA = [
    { id: 'rawCloth', label: 'Raw Cloth', test: def => def.cat === 'material' && tagged('Wool', 'Cloth', 'Fabric')(def) },
    { id: 'rawSecretions', label: 'Raw Secretions', test: def => def.cat === 'material' && tagged('Venom', 'Stink Oil', 'Dew')(def) },
    { id: 'alcohol', label: 'Alcohol', test: def => window.HobunjiDrunkGameplayBridge?.isAlcoholDef?.(def) === true },
    { id: 'timber', label: 'Timber', test: def => def.cat === 'material' && tagged('Wood')(def) },
  ];
  const NOT_ORDERED = new Set(['noodleBase', 'material', 'crop', 'processedCrop', 'processedProtein']); // Cooked, or too vague to be an order.
  // Catalogued ingredients nothing in the game gives yet. They still count in a barrel; no order depends on them.
  const UNSOURCED = new Set(['greenBread', 'yellowBread', 'nelkMayonnaise', 'uumkaoiiMayonnaise', 'nazgrakuMayonnaise', 'drenkirraMayonnaise', 'fishSauce', 'nutButter',
    'localNuts', 'riverFish', 'cloudFish', 'cliffMollusk', 'travelSpice', 'drySeasonSpice']);
  const COSTLY = 26; // Typical sale price above which an order asks for fewer.
  const SENDERS = {
    jubmir: { name: 'Jubmir', npcId: 'jubmir', weight: 3, pointId: 'slagothimPost', wants: null,
      letter: (what, amount, place) => `Friend,\n\nThe others and I have been comparing ledgers, and there is a gap in every one of them the same shape: ${what}. We could sell a whole barrel of it before the wheels stopped turning.\n\nIf you can fill one, ${amount} in all, we'll pay three times what the shipping box would. Bring it to our ${place}, and mind the road. A full barrel makes bandits very friendly.\n\nSend a bird if you'll take it on.\n\n— Jubmir, for the traders` },
    ikmc: { name: 'IKMC Harugasirri Depot A', weight: 2, pointId: 'ikmcDepotA',
      wants: ['grain', 'flour', 'bread', 'starchVegetable', 'vegetable', 'meat', 'fish', 'oil', 'spice', 'mineral', 'alcohol', 'rawCloth', 'rawSecretions', 'timber'],
      letter: (what, amount, place) => `NOTICE OF REQUISITION\n\nGoods required: ${what}, one barrel.\nQuantity: ${amount}, mixed goods of the kind accepted.\nPlace of receipt: ${place}, at the marked circle beside the road.\nTerms: three times assessed sale value, paid on receipt. Part-filled barrels are not received.\n\nConfirm by messenger bird. An empty barrel will be issued on confirmation and remains the responsibility of the supplier until received.` },
    porakaneki: { name: 'Porakaneki Chief', npcId: 'porakaneki_chief', tribe: 'porakaneki', weight: 1.5, pointId: 'porakanekiChief',
      wants: ['meat', 'fish', 'berry', 'fruit', 'herb', 'nut', 'grain', 'whiteMilk', 'cheese', 'egg', 'rawCloth', 'alcohol'],
      letter: (what, amount, place) => `Cairn-dweller,\n\nMy hunters out many days now. They come back hungry, and camp have not enough ${what}.\n\nYou bring one barrel, ${amount} inside, to road by ${place}. We give three times what your village give. This fair, I think.\n\nSend bird, so I know you coming.` },
    omgurku: { name: 'Omgurku Chief', npcId: 'omgurku_chief', tribe: 'omgurku', weight: 1.5, pointId: 'omgurkuChief',
      wants: ['grain', 'vegetable', 'starchVegetable', 'fruit', 'herb', 'seeds', 'bread', 'oil', 'rawCloth', 'timber', 'alcohol'],
      letter: (what, amount, place) => `Stranger,\n\nWe cannot graze where we are hunted, and our stores of ${what} will not see the season out. I would rather buy from an honest hand than send my people to beg.\n\nOne barrel, ${amount} in all, brought to the road beside ${place}. You will have three times its worth.\n\nSend word by bird if you will do this for us.` },
  };
  let deps = null, categoryCache = null, offers = [], offersWorld = null, courier = null, panel = null, opened = null, selected = null;
  const debug = { rolled: 0, sent: 0, sold: 0, lastError: null };
  const burdens = () => window.PersistentBurdens, cooking = () => window.CookingSystem;
  const esc = value => String(value ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const defOf = key => deps.itemDefs[key];

  // ── What counts as what ──────────────────────────────────────────────
  function categories() {
    if (categoryCache) return categoryCache;
    const data = window.HobunjiCookingData, map = new Map(EXTRA.map(entry => [entry.id, entry]));
    for (const recipe of data?.recipes || []) for (const slot of recipe.slots) for (const id of slot.accepts) {
      if (map.has(id) || NOT_ORDERED.has(id)) continue;
      map.set(id, { id, label: data.categoryLabels[id] || id, test: (def, key) => cooking().ingredientMatchesSlot(def, key, { accepts: [id] }) }); // The recipes' own rule.
    }
    return (categoryCache = map);
  }
  const categoryLabel = id => categories().get(id)?.label || id;
  const priceOf = key => window.ShippingPanel?.getShipPrice?.(key);
  function accepts(categoryId, key) {
    const def = defOf(key), category = categories().get(categoryId);
    if (!def || !category || key === 'gold' || key.startsWith('__') || !(priceOf(key) > 0)) return false;
    if (window.AnimalHides?.isHide?.(key) || !window.ShippingPanel.canShipKey(key)) return false;
    return category.test(def, key) === true;
  }
  const examples = id => Object.keys(deps.itemDefs).filter(key => accepts(id, key) && !UNSOURCED.has(key));

  const unitPrice = (key, stars) => {
    const price = Number(priceOf(key)) || 0;
    return stars ? Math.max(1, Math.round(price * cooking().valueMultiplierForStars(stars))) : price;
  };
  const count = record => (record.data.contents || []).reduce((sum, entry) => sum + entry.count, 0);
  // Each item at its own price and quality; today's price where the item is still known, else what it was packed at.
  const goodsValue = record => (record.data.contents || []).reduce((sum, entry) => sum + entry.count * (unitPrice(entry.key, entry.stars) || entry.unit), 0);
  const payout = record => PAY_RATE * (window.TownMine?.applySaleBonus?.(goodsValue(record)) ?? goodsValue(record));
  const isFull = record => count(record) >= record.data.amount;

  // ── Orders ───────────────────────────────────────────────────────────
  function syncOffers() {
    const world = deps.worldId();
    if (!world || world === offersWorld) return;
    offersWorld = world;
    const saved = deps.loadStore()?.[OFFERS_KEY];
    offers = Array.isArray(saved?.offers) ? JSON.parse(JSON.stringify(saved.offers)) : [];
  }
  const withOffers = (store, list) => ({ ...store, [OFFERS_KEY]: { version: 1, offers: list } });
  const today = () => Number(deps.calendar.day) || 0;
  const townValue = () => Math.max(0, Math.floor(Number(window.TownMine?.getTownValue?.()) || 0));
  const dailyChance = (value = townValue()) => Math.min(DAILY_CHANCE.max, DAILY_CHANCE.base + DAILY_CHANCE.perTownValue * value);
  const pick = (list, weight = () => 1) => {
    let roll = deps.random() * list.reduce((sum, item) => sum + weight(item), 0);
    return list.find(item => (roll -= weight(item)) < 0) || list[list.length - 1];
  };
  function rollOffer() {
    const senders = Object.entries(SENDERS).filter(([, sender]) => !sender.tribe || !window.TribalGreatCamps?.isHostile?.(sender.tribe));
    const [senderId, sender] = pick(senders, ([, entry]) => entry.weight);
    const value = townValue();
    const wanted = [...categories().values()].filter(entry => (!sender.wants || sender.wants.includes(entry.id))
      && !offers.some(offer => offer.category === entry.id) && examples(entry.id).length);
    if (!wanted.length) return null;
    const category = pick(wanted), prices = examples(category.id).map(priceOf).sort((a, b) => a - b);
    const costly = prices[prices.length >> 1] > COSTLY;
    const amount = Math.round((20 + 4 * Math.min(value, 8) + deps.random() * 8) * (costly ? 0.5 : 1) / 5) * 5;
    return { sender: senderId, category: category.id, amount: Math.max(10, amount), expires: today() + OFFER_DAYS };
  }
  const letterName = offer => [offer.sender, offer.category, offer.amount, offer.expires, offer.id].join('-');
  function composeLetter(instance) {
    const [senderId, category, amount] = instance.split('-'), sender = SENDERS[senderId];
    if (!sender) return null;
    const place = window.BurdenDeliveries.label(sender.pointId);
    return { title: `Order: a barrel of ${categoryLabel(category)}`, from: sender.name,
      body: sender.letter(categoryLabel(category).toLowerCase(), amount, place) + '\n\n(Accept this order at the Messenger Bird Coop on your farm.)' };
  }
  function addOffer(offer) {
    const entry = { ...offer, id: Date.now().toString(36) + Math.floor(deps.random() * 1296).toString(36) };
    const next = [...offers, entry];
    if (deps.saveStore(withOffers(deps.loadStore() || {}, next)) === false) return null;
    offers = next;
    entry.mailed = window.MailDelivery?.sendSeries?.(SERIES, letterName(entry))?.ok === true;
    debug.sent++;
    return entry;
  }
  function onNewDay() {
    if (!deps?.ready?.()) return;
    syncOffers();
    const current = offers.filter(offer => offer.expires >= today());
    if (current.length !== offers.length && deps.saveStore(withOffers(deps.loadStore() || {}, current)) !== false) offers = current;
    debug.rolled++;
    if (offers.length >= MAX_OFFERS || deps.random() >= dailyChance()) return;
    const offer = rollOffer();
    if (offer) addOffer(offer);
  }
  // The coop lists an order once its letter has actually arrived.
  function openOffers() {
    syncOffers();
    const received = new Set((window.MailDelivery?.received?.() || []).map(letter => letter.id));
    return offers.filter(offer => offer.expires >= today() && (!offer.mailed || received.has(SERIES + '-' + letterName(offer))));
  }
  function accept(offerId) {
    const offer = openOffers().find(entry => entry.id === offerId);
    if (!offer) return { ok: false, message: 'That order has lapsed.' };
    if (courier) return { ok: false, message: 'Wait for the last barrel to land.' };
    const from = deps.coopTile(), spot = from && deps.openSpot(from.x, from.z, 2);
    if (!spot || deps.getArea() !== 'farm') return { ok: false, message: 'There is no clear ground near the coop for a barrel.' };
    let record = null;
    const rest = offers.filter(entry => entry.id !== offerId);
    const ok = burdens().transaction(store => {
      record = burdens().create({ kind: KIND, data: { sender: offer.sender, category: offer.category, amount: offer.amount, contents: [] }, area: 'farm', x: spot.x, z: spot.z }, { save: false, pendingModel: true });
      Object.assign(store, withOffers(store, rest));
      return !!record;
    });
    if (!ok) { if (record) burdens().unhold(record.id); return { ok: false, message: 'Could not save the order. Try again.' }; }
    offers = rest;
    void sendCourier(record.id, spot);
    const sender = SENDERS[offer.sender] || SENDERS.jubmir;
    return { ok: true, message: `Word sent. Watch the sky. ${window.BurdenDeliveries.directions(sender.pointId)} is marked on your map.` };
  }

  // ── Word of a stolen barrel ──────────────────────────────────────────
  // Every time bandits move it somewhere new, a letter names the place; the map marks it once the letter is in.
  function reportSighting(record) {
    record.sightings = (record.sightings || 0) + 1;
    const instance = [record.id, record.camp.zoneId, record.sightings].join('-');
    record.sighting = SIGHTING + '-' + instance;
    burdens().markDirty();
    window.MailDelivery?.sendSeries?.(SIGHTING, instance);
  }
  function composeSighting(instance) {
    const zone = deps.areaLabel(instance.split('-')[1]) || 'the wilds';
    return { title: `Your barrel: seen in the ${zone}`, from: 'A passing trader',
      body: `Friend,\n\nA barrel with your order chalked on it went past me in the arms of some very pleased bandits. They have it at a camp in the ${zone}.\n\nI have marked it on your map. If they move it again, I will hear.` };
  }

  // ── The courier ──────────────────────────────────────────────────────
  // A great pingdort carries the barrel in and lets go of it the way a skeeri bomber does: the shared burden fall.
  const RELEASE_S = 1.9, LEAVE_S = 3.6, HEIGHT = 3.4, SPEED = 4.2, BIRD_SCALE = 2.1, GRIP = 0.95;
  async function sendCourier(recordId, spot) {
    const flight = courier = { recordId, spot, area: 'farm', time: 0, rig: null, burden: null, dropped: false };
    try {
      flight.rig = await window.PingdortRegistration.createRig({ base: { color: window.PingdortRegistration.MESSENGER_COAT_HEX } });
      const record = burdens().get(recordId);
      if (deps.getArea() !== flight.area || !record) return endCourier();
      flight.burden = await burdens().spawn(record, { x: spot.x - SPEED * RELEASE_S, y: deps.groundY(spot.x, spot.z) + HEIGHT, z: spot.z });
      if (!flight.burden || deps.getArea() !== flight.area) return endCourier();
      flight.burden.carried = true; flight.burden.enemyCarrier = flight; // Out of reach until it is dropped.
      flight.rig.root.name = 'Trade barrel courier'; flight.rig.root.scale.setScalar(BIRD_SCALE);
      deps.getScene().add(flight.rig.root);
      flight.ready = true;
      fly(0);
    } catch (error) { debug.lastError = String(error?.stack || error); endCourier(); }
  }
  function fly(dt) {
    const { rig, burden, spot } = courier, t = courier.time += dt;
    const x = spot.x + (t - RELEASE_S) * SPEED, ground = deps.groundY(spot.x, spot.z);
    const y = ground + HEIGHT + Math.max(0, t - RELEASE_S) * 1.6; // Lighter without its load.
    rig.root.position.set(x, y, spot.z);
    rig.update(deps.camera, 'flap', t, !courier.dropped);
    if (courier.dropped) { if (t >= LEAVE_S) endCourier(); return; }
    burden.group.position.set(x, y - GRIP, spot.z);
    if (t < RELEASE_S) return;
    courier.dropped = true;
    burden.group.position.x = spot.x;
    burden.carried = false; burden.enemyCarrier = null;
    window.Shattercasks.releaseBurdenDownward(burden, 'pingdort-courier');
    deps.showToast('An empty barrel lands by the coop. Fill it, then take it to the buyer.', true);
  }
  function endCourier() {
    const flight = courier;
    courier = null;
    if (!flight) return;
    burdens().unhold(flight.recordId);
    if (flight.burden && !flight.dropped) { flight.burden.carried = false; flight.burden.enemyCarrier = null; burdens().discardModel(flight.recordId); } // Rebuilt on the ground where it was meant to land.
    flight.rig?.root.removeFromParent(); flight.rig?.dispose?.();
  }
  function tick({ deltaMs }) {
    if (!courier?.ready) return;
    if (deps.getArea() !== courier.area || !courier.burden?.group) return endCourier();
    if (!deps.paused()) fly(Math.min(0.08, deltaMs / 1000));
  }

  // ── Filling ──────────────────────────────────────────────────────────
  const SOURCE_LABELS = { pack: 'Pack', storage: 'Farm Storage', pantry: 'Pantry' };
  const onFarm = () => ['farm', 'interior'].includes(deps.getArea());
  function packStock(categoryId) {
    return Object.keys(deps.inventory).filter(key => deps.inventory[key] > 0 && accepts(categoryId, key)).flatMap(key => {
      const def = defOf(key);
      if (!cooking().isQualityTrackedItem(def)) return [{ source: 'pack', key, stars: null, count: Math.floor(deps.inventory[key]) }];
      const bottle = window.HobunjiDrunkGameplayBridge?.getBottleSwigStatus?.(key, def, deps.inventory);
      const openStars = bottle && bottle.remaining < bottle.total ? Math.round(bottle.stars) : null; // Nobody buys an opened bottle.
      return cooking().availableQualityEntries(key).map(entry => ({ source: 'pack', key, stars: entry.stars, count: entry.count - (entry.stars === openStars ? 1 : 0) }));
    }).filter(entry => entry.count > 0);
  }
  function shelfStock(categoryId, source, shelf) {
    if (!shelf) return [];
    cooking().hydrateStorageDefinitions(shelf); // Household dishes and preserves this character has never held.
    return Object.keys(shelf).filter(key => !key.startsWith('__') && shelf[key] > 0 && accepts(categoryId, key)).flatMap(key => {
      const graded = cooking().storageQualityEntries(shelf, key);
      return (graded.length ? graded : [{ stars: null, count: Math.floor(shelf[key]) }]).map(entry => ({ source, key, stars: entry.stars, count: entry.count }));
    });
  }
  function stock(categoryId) {
    const out = packStock(categoryId);
    if (onFarm() && deps.canUseStorage()) {
      const store = deps.loadStore() || {};
      out.push(...shelfStock(categoryId, 'storage', store), ...shelfStock(categoryId, 'pantry', store[PANTRY_KEY]));
    }
    return out;
  }
  function takeFromPack(key, stars, amount) {
    if (stars) return cooking().consumeQuality(key, stars, amount);
    if (!(deps.inventory[key] >= amount)) return false;
    deps.inventory[key] -= amount;
    deps.clampStack(key);
    return true;
  }
  function putInPack(key, stars, amount) {
    if (stars) return cooking().addQualityStock(key, stars, amount) === amount;
    if (cooking().admissibleStock(key, amount) !== amount) return false;
    deps.inventory[key] = (Number(deps.inventory[key]) || 0) + amount;
    return true;
  }
  function takeFromShelf(shelf, key, stars, amount) {
    if (!shelf) return false;
    if (cooking().isFarmFoodStock(shelf, key)) return !!cooking().takeStorageQuality(shelf, key, amount, stars);
    if (!(shelf[key] >= amount)) return false;
    shelf[key] -= amount;
    if (!shelf[key]) delete shelf[key];
    return true;
  }
  function add(recordId, { source, key, stars = null }, wanted) {
    const record = burdens().get(recordId);
    if (!record || record.kind !== KIND) return { ok: false, message: 'That barrel is gone.' };
    const have = stock(record.data.category).find(entry => entry.source === source && entry.key === key && entry.stars === stars);
    const amount = Math.min(Math.floor(wanted), have?.count || 0, record.data.amount - count(record));
    if (!(amount > 0)) return { ok: false, message: isFull(record) ? 'The barrel is full.' : 'None of that left to add.' };
    let fromPack = false;
    const ok = burdens().transaction(store => {
      if (source === 'pack') { if (!takeFromPack(key, stars, amount)) return false; fromPack = true; }
      else if (!takeFromShelf(source === 'pantry' ? store[PANTRY_KEY] : store, key, stars, amount)) return false;
      const { contents } = record.data, same = contents.find(entry => entry.key === key && entry.stars === stars);
      if (same) same.count += amount;
      else {
        const definition = window.ItemProcessing?.getProcessedDefinition?.(key) || null;
        contents.push({ key, stars, count: amount, unit: unitPrice(key, stars), label: defOf(key).label, ...(definition ? { definition: JSON.parse(JSON.stringify(definition)) } : {}) });
      }
      return true;
    }, () => { if (fromPack) putInPack(key, stars, amount); });
    return finishTransfer(recordId, ok, amount);
  }
  function takeBack(recordId, { key, stars = null }, wanted) {
    const record = burdens().get(recordId), entry = record?.data.contents.find(item => item.key === key && item.stars === stars);
    const amount = Math.min(Math.floor(wanted), entry?.count || 0);
    if (!(amount > 0)) return { ok: false, message: 'Nothing to take back.' };
    if (!defOf(key) && entry.definition) window.ItemProcessing?.importProcessedDefinition?.(entry.definition);
    if (!defOf(key)) return { ok: false, message: 'You would not know what to do with that.' };
    let packed = false;
    const ok = burdens().transaction(() => {
      if (!(packed = putInPack(key, stars, amount))) return false;
      entry.count -= amount;
      if (!entry.count) record.data.contents.splice(record.data.contents.indexOf(entry), 1);
      return true;
    }, () => { if (packed) takeFromPack(key, stars, amount); });
    return finishTransfer(recordId, ok, amount);
  }
  function finishTransfer(recordId, ok, amount) {
    const record = burdens().get(recordId);
    if (record) burdens().refresh(record);
    deps.refreshInventory();
    return ok ? { ok: true, amount } : { ok: false, message: 'Could not save that. Nothing was moved.' };
  }

  // ── Selling ──────────────────────────────────────────────────────────
  function match(record) {
    if (record.kind !== KIND) return null;
    const sender = SENDERS[record.data.sender] || SENDERS.jubmir;
    return { pointId: sender.pointId, blocked: isFull(record) ? null : `The barrel holds ${count(record)} of ${record.data.amount}. They only take full ones.` };
  }
  function deliver(record) {
    if (!isFull(record)) return { ok: false };
    const pay = payout(record), gold = deps.inventory.gold;
    const ok = burdens().transaction(() => {
      deps.inventory.gold = (Number(gold) || 0) + pay;
      return burdens().remove(record.id, { save: false, model: false });
    }, () => { deps.inventory.gold = gold; });
    if (!ok) return { ok: false, message: 'Could not save the sale. The barrel is still yours.' };
    burdens().discardModel(record.id);
    if (opened === record.id) close();
    deps.refreshInventory();
    debug.sold++;
    const sender = SENDERS[record.data.sender] || SENDERS.jubmir;
    return { ok: true, message: `🛢️ ${sender.name} pays ${pay}g for a barrel of ${categoryLabel(record.data.category).toLowerCase()}.` };
  }
  const whereabouts = record => {
    const zone = deps.areaLabel(record.where === 'camp' ? record.camp?.zoneId : record.at.area);
    if (record.where === 'camp') return `Stolen: bandits are keeping it at a camp in the ${zone || 'wilds'}.`;
    if (record.where === 'thief') return 'A bandit is making off with it!';
    if (record.where === 'wagon') return 'Aboard your wagon.';
    if (record.where === 'carried') return 'With you.';
    return zone ? `Left at: ${zone}.` : '';
  };
  const list = () => (deps ? burdens().list() : []).filter(record => record.kind === KIND).map(record => ({
    id: record.id, kind: 'delivery', icon: '🛢️', need: 1, pointId: (SENDERS[record.data.sender] || SENDERS.jubmir).pointId,
    title: `${(SENDERS[record.data.sender] || SENDERS.jubmir).name}: a barrel of ${categoryLabel(record.data.category)}`,
    rewardText: count(record) ? `Worth ${payout(record)}g so far.` : `Pays ${PAY_RATE}× sale value.`,
    desc: `${count(record)}/${record.data.amount} packed. ${whereabouts(record)}`, ready: isFull(record),
  }));

  // ── Panels ───────────────────────────────────────────────────────────
  function coopHtml() {
    const open = openOffers();
    if (!open.length) return '';
    return '<p><b>Trade orders</b></p>' + open.map(offer => {
      const sender = SENDERS[offer.sender], days = offer.expires - today();
      return `<div class="mc-order"><span><b>${esc(sender.name)}</b> wants ${offer.amount} ${esc(categoryLabel(offer.category))}<br><small>${esc(window.BurdenDeliveries.directions(sender.pointId))} · pays ${PAY_RATE}× sale value · ${days > 0 ? days + (days === 1 ? ' day left' : ' days left') : 'last day'}</small></span><button data-coop="order:${offer.id}">Accept</button></div>`;
    }).join('');
  }
  const CSS = `
    #tradeBarrelPanel{position:fixed;inset:0;z-index:18000;display:none;align-items:center;justify-content:center;padding:12px;background:var(--game-ui-backdrop,rgba(0,0,0,.18));
      backdrop-filter:blur(1.5px);font-family:var(--gameplay-font-family,'DM Mono',monospace);color:var(--text,#f0ffe6);text-shadow:var(--game-ui-text-outline,0 1px 2px #000)}
    #tradeBarrelPanel section{width:min(520px,96vw);max-height:90vh;display:flex;flex-direction:column;overflow:hidden;background:var(--game-ui-surface,rgba(8,18,13,.42));
      border:1px solid var(--game-ui-line-bright,rgba(255,255,255,.22));border-radius:var(--r,14px);box-shadow:var(--game-ui-shadow,0 10px 34px rgba(0,0,0,.3));backdrop-filter:blur(8px)}
    #tradeBarrelPanel header{display:flex;align-items:center;gap:6px;padding:6px 10px;border-bottom:1px solid var(--border,rgba(255,255,255,.13))}
    #tradeBarrelPanel h2{margin:0;flex:1;font-size:12px;font-weight:400;letter-spacing:.04em;color:var(--accent,#f9e28a)}
    #tradeBarrelPanel h3{margin:8px 0 4px;font-size:10px;font-weight:400;text-transform:uppercase;letter-spacing:.05em;color:var(--muted,#8aad8f)}
    #tradeBarrelPanel .tb-body{padding:4px 10px 8px;overflow:auto;min-height:0;font-size:11px}
    #tradeBarrelPanel .tb-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(52px,1fr));gap:4px}
    #tradeBarrelPanel .tb-meter{height:6px;border-radius:3px;background:rgba(255,255,255,.1);overflow:hidden;margin:4px 0}
    #tradeBarrelPanel .tb-meter i{display:block;height:100%;background:var(--accent,#f9e28a)}
    #tradeBarrelPanel .tb-controls{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 10px;border-top:1px solid var(--border,rgba(255,255,255,.13));min-height:36px;font-size:11px}
    #tradeBarrelPanel .tb-controls span{flex:1 1 140px}
    #tradeBarrelPanel header button,#tradeBarrelPanel .tb-controls button{font:inherit;font-size:11px;color:inherit;cursor:pointer;background:rgba(255,255,255,.05);border:1px solid var(--border,rgba(255,255,255,.13));border-radius:8px;padding:6px 10px}
    #tradeBarrelPanel button:disabled{opacity:.4}
    #messengerCoopPanel .mc-order{display:flex;align-items:center;gap:8px;padding:4px 5px;margin-bottom:4px;border:1px solid var(--border,rgba(255,255,255,.13));border-radius:8px}
    #messengerCoopPanel .mc-order span{flex:1}`;
  function ensurePanel() {
    if (panel) return panel;
    panel = document.createElement('div');
    panel.id = 'tradeBarrelPanel';
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-label', 'Trade barrel'); panel.setAttribute('data-ctrl-panel', '');
    panel.innerHTML = '<section><header><h2></h2><button data-tb="lift">✋ Pick up</button><button data-ctrl-cancel data-tb="close" aria-label="Close">✕</button></header><div class="tb-body"></div><div class="tb-controls" id="tradeBarrelControls"></div></section>';
    panel.addEventListener('click', event => {
      if (event.target === panel) return close();
      const button = event.target.closest?.('[data-tb]');
      if (button && !button.disabled) act(button.dataset.tb);
    });
    document.body.appendChild(panel);
    return panel;
  }
  function act(action) {
    if (action === 'close') return close();
    if (action === 'lift') {
      const burden = burdens().live(burdens().get(opened));
      close();
      if (burden) window.Shattercasks.pickUp(burden);
      return;
    }
    if (!selected) return;
    const amount = action === 'one' ? 1 : action === 'half' ? Math.ceil(selected.count / 2) : selected.count;
    const result = selected.source === 'barrel' ? takeBack(opened, selected, amount) : add(opened, selected, amount);
    if (!result.ok) deps.showToast(result.message, false);
    render();
  }
  const sameEntry = (a, b) => !!a && !!b && a.source === b.source && a.key === b.key && a.stars === b.stars;
  function tile(entry) {
    const def = defOf(entry.key), box = document.createElement('button');
    box.type = 'button';
    box.className = 'inv-item-box' + (sameEntry(entry, selected) ? ' selected' : '');
    box.setAttribute('data-ctrl-detail', 'tradeBarrelControls');
    box.setAttribute('aria-label', `${def?.label || entry.label}, ${entry.stars ? entry.stars + ' star, ' : ''}${entry.count}`);
    box.title = def?.label || entry.label || entry.key;
    box.innerHTML = `<span class="iib-icon">${def ? deps.itemIcon(entry.key) : '📦'}</span><span class="iib-count">${entry.stars ? entry.stars + '★ · ' : ''}×${entry.count}</span>`;
    if (def) deps.applySpriteIcon(box.querySelector('.iib-icon'), def, entry.key);
    box.addEventListener('click', () => { selected = entry; render(); });
    return box;
  }
  function grid(body, title, entries, empty) {
    const heading = document.createElement('h3');
    heading.textContent = title;
    const box = document.createElement('div');
    if (entries.length) { box.className = 'tb-grid'; box.append(...entries.map(tile)); } else box.textContent = empty;
    body.append(heading, box);
  }
  function render() {
    const record = burdens().get(opened);
    if (!panel || !record) return close();
    const entries = stock(record.data.category), inside = record.data.contents.map(entry => ({ ...entry, source: 'barrel' }));
    selected = [...entries, ...inside].find(entry => sameEntry(entry, selected)) || null;
    const packed = count(record), sender = SENDERS[record.data.sender] || SENDERS.jubmir, room = record.data.amount - packed;
    panel.querySelector('h2').textContent = `🛢️ ${categoryLabel(record.data.category)} for ${sender.name}`;
    const body = panel.querySelector('.tb-body'), scroll = body.scrollTop;
    body.replaceChildren();
    const summary = document.createElement('div');
    summary.innerHTML = `<div><b>${packed}/${record.data.amount}</b> packed · worth ${goodsValue(record)}g · <b>sells for ${payout(record)}g</b></div><div class="tb-meter"><i style="width:${Math.min(100, packed / record.data.amount * 100)}%"></i></div><div>${packed >= record.data.amount ? 'Full. Take it to the' : 'When full, take it to the'} circle at ${esc(window.BurdenDeliveries.directions(sender.pointId))}.</div>`;
    body.append(summary);
    if (inside.length) grid(body, 'In the barrel', inside, '');
    for (const source of onFarm() && deps.canUseStorage() ? ['pack', 'storage', 'pantry'] : ['pack'])
      grid(body, SOURCE_LABELS[source], entries.filter(entry => entry.source === source), `No ${categoryLabel(record.data.category).toLowerCase()} here.`);
    body.scrollTop = scroll;
    const controls = panel.querySelector('.tb-controls');
    if (!selected) { controls.innerHTML = '<span>Choose something to add.</span>'; return; }
    const out = selected.source === 'barrel', unit = unitPrice(selected.key, selected.stars) || selected.unit || 0, most = out ? selected.count : Math.min(selected.count, room);
    controls.innerHTML = `<span><b>${esc(defOf(selected.key)?.label || selected.label)}</b>${selected.stars ? ' ' + '★'.repeat(selected.stars) : ''}<br>${unit * PAY_RATE}g each in the barrel</span>`
      + [['one', out ? 'Take 1' : 'Add 1'], ['half', out ? 'Take half' : 'Add half'], ['all', out ? 'Take all' : most < selected.count ? 'Fill up' : 'Add all']].map(([id, text]) => `<button data-tb="${id}" ${most > 0 ? '' : 'disabled'}>${text}</button>`).join('');
  }
  function open(recordId) {
    if (!burdens().get(recordId)) return false;
    opened = recordId; selected = null;
    ensurePanel().style.display = 'flex';
    document.exitPointerLock?.();
    render();
    return true;
  }
  function close() { opened = null; selected = null; if (panel) panel.style.display = 'none'; }

  function init(injected) {
    deps = { random: Math.random, ...injected };
    burdens().registerKind(KIND, {
      async build() {
        const data = await window.AuthoredFurniture?.load?.('tradeBarrel');
        return data ? { group: window.AuthoredFurniture.buildGroup(data), data } : null;
      },
      label: record => (count(record) ? `Barrel of ${categoryLabel(record.data.category)}` : 'Empty Trade Barrel'),
      interaction: record => ({ icon: '🛢️', label: isFull(record) ? 'Look in Barrel' : 'Fill Barrel', run: () => open(record.id) }),
      onCamp: reportSighting,
    });
    window.MailDelivery?.registerSeries?.({ id: SIGHTING, title: 'Your barrel', from: 'A passing trader', body: 'Word of a stolen barrel.', compose: composeSighting });
    window.BurdenDeliveries.registerSource({ id: 'trade-barrels', match, deliver, list });
    window.MailDelivery?.registerSeries?.({ id: SERIES, title: 'Trade order', from: 'A buyer', body: 'An order for a barrel of goods.', compose: composeLetter });
    window.RuntimeFrameScheduler?.register?.('trade-barrel-courier', tick, { phase: 'pre-render', when: () => !!courier, owner: 'TradeBarrels', description: 'Flies in the pingdort that drops an empty trade barrel.' });
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
  }
  const debugSnapshot = () => ({ ...debug, offers: JSON.parse(JSON.stringify(offers)), chance: deps ? dailyChance() : null, courier: courier ? { id: courier.recordId, time: courier.time, dropped: courier.dropped } : null, opened });
  window.TradeBarrels = Object.freeze({
    KIND, PAY_RATE, SENDERS, init, onNewDay, tick, coopHtml, accept, openOffers, open, close, add, takeBack, stock, accepts,
    categories: () => [...categories().values()].map(({ id, label }) => ({ id, label, items: examples(id).length })),
    count, isFull, payout, goodsValue, dailyChance, debugSnapshot,
    // Dev and tests: an order right now, { sender, category, amount }.
    devOrder: (order = {}) => { syncOffers(); const offer = { ...rollOffer(), ...order }; return addOffer(offer); },
  });
  window.DevCompanion?.registerStateProvider?.('tradeBarrels', debugSnapshot);
})();
