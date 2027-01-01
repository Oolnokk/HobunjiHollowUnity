// Trade barrels and crates: bulk orders by mail, and a natural decluttering sink.
//
// Now and then (likelier, and in more containers, as Town Value rises) a letter comes from Jubmir for the Slagothim
// traders, from the IKMC, or from one of the tribal chiefs, asking for barrels or crates of one kind of thing.
// Accepting at the Messenger Bird Coop has a big pingdort drop the empty containers nearby, one flight each. Each
// container is a burden saved with the farm (js/persistent-burdens.js): its order and contents are on the burden
// itself. Fill it from the Pack, and on the farm from Farm Storage and the pantry; carry it to the buyer's circle
// (js/burden-deliveries.js) for up to PAY_RATE times what its contents would sell for (see payout()).
//
// Order generation never looks at what the player is hoarding. How often a category is asked for, and how much is
// asked, comes from its authored supply profile: how many sources the goods have and how much a player pursuing
// them can obtain per week. Town Value scales how often letters come and how many containers they ask for.
(() => {
  'use strict';
  if (window.TradeBarrels) return;
  const KIND = 'tradeBarrel', OFFERS_KEY = '__tradeOffers', PANTRY_KEY = '__pantry', SERIES = 'trade-order', SIGHTING = 'barrel-sighting';
  const PAY_RATE = 3, OFFER_DAYS = 6;
  const DAILY_CHANCE = { base: 0.12, perTownValue: 0.06, max: 0.7 };
  // Town Value is the throttle on the whole system: letters, open orders, containers in play, containers per order.
  const offerLimits = (value = 0) => { const tv = Math.max(0, Math.floor(Number(value) || 0)); return {
    dailyChance: Math.min(DAILY_CHANCE.max, DAILY_CHANCE.base + DAILY_CHANCE.perTownValue * tv),
    offerSlots: Math.min(4, 2 + Math.floor(tv / 5)),
    activeContainers: Math.min(6, 2 + Math.floor(tv / 3)),
    containersPerOrder: Math.min(4, 1 + Math.floor(tv / 4)),
    coverWeeks: Math.min(2.5, 1 + tv / 8),
  }; };
  const CONTAINERS = {
    barrel: { noun: 'barrel', icon: '🛢️', model: 'tradeBarrel' },
    crate: { noun: 'crate', icon: '📦', model: 'looseCrate' },
  };
  const containerOf = record => CONTAINERS[record?.data?.container] || CONTAINERS[categories().get(record?.data?.category)?.container] || CONTAINERS.barrel;
  const tagsOf = def => (def.tags || []).map(tag => String(tag).toLowerCase());
  const tagged = (...tags) => def => tagsOf(def).some(tag => tags.includes(tag));
  const cookingHas = (...ids) => def => (def.cookingCategories || []).some(id => ids.includes(id));
  const archIs = (...cats) => def => cats.includes(def.itemArchCategory || def.cat);
  const keyIs = (...keys) => (def, key) => keys.includes(key);
  const isHideKey = key => window.AnimalHides?.isHide?.(key) === true;
  const isWriting = (def, key) => archIs('recipe', 'technique', 'blueprint', 'buildingPlan')(def)
    || !!(def.techniqueScrollTier || def.combatManualAbilityId || def.alchemyRecipeScrollId || def.masteryUnlock || def.battleTacticUnlock)
    || tagged('recipe', 'blueprint', 'plan', 'manual', 'scroll', 'tablet', 'writing', 'combat manual', 'technique scroll')(def)
    || /(scroll|manual|blueprint|tablet|_plan$|Plan$)/.test(key);
  const isPelt = (def, key) => isHideKey(key) || key === 'uumkaoiiShell' || tagged('pelt', 'fur')(def);
  // A supply profile: sources a player can pursue, opportunities per week at each, expected yield per opportunity.
  // supplyPerWeek = sum(perWeek * yield). Odds follow sqrt(supply); quantity follows supply x coverWeeks (Town Value).
  const supply = (...sources) => sources.map(([kind, perWeek, yieldEach]) => ({ kind, perWeek, yield: yieldEach }));
  const supplyPerWeek = category => (category.supply || []).reduce((sum, source) => sum + source.perWeek * source.yield, 0);
  const orderWeight = category => Math.min(4, Math.max(0.2, Math.sqrt(supplyPerWeek(category) / 30)))
    * (1 + 0.1 * Math.max(0, new Set((category.supply || []).map(source => source.kind)).size - 1));
  const cat = (id, label, container, sources, test, extra = {}) => ({ id, label, container, supply: sources, test, ...extra });
  // Every sellable family, most specific first: this order is also the primary-category precedence, so the
  // oddments catch-all only ever takes what nothing else claims. Recipe ingredient categories join in categories().
  const EXTRA = [
    cat('writings', 'Writings', 'crate', supply(['loot', 4, 1], ['quest', 1, 1], ['craft', 2, 0.5]), isWriting, { maxContainers: 1, minAmount: 5, maxAmount: 10 }),
    cat('pelts', 'Pelts', 'crate', supply(['hunt', 10, 1], ['farm', 4, 0.5]), isPelt, { maxContainers: 2, minAmount: 8, maxAmount: 15 }),
    cat('alcohol', 'Alcohol', 'barrel', supply(['craft', 6, 4], ['farm', 4, 3], ['shop', 2, 4]), def => window.HobunjiDrunkGameplayBridge?.isAlcoholDef?.(def) === true),
    cat('meals', 'Prepared Meals', 'barrel', supply(['craft', 14, 3], ['farm', 6, 2]), def => def.isCookedFood === true || archIs('meal', 'cooked')(def) || tagged('meal', 'dish', 'prepared food')(def)),
    cat('drinks', 'Drinks & Tea', 'barrel', supply(['craft', 8, 3], ['gather', 6, 2], ['shop', 2, 4]), def => archIs('drink')(def) || tagged('tea', 'juice', 'drink')(def)),
    cat('flasks', 'Flasks', 'crate', supply(['craft', 6, 1], ['loot', 3, 0.5]), def => archIs('flask')(def) || tagged('flask')(def), { minAmount: 3, maxAmount: 12 }),
    cat('restoratives', 'Restoratives', 'crate', supply(['craft', 8, 2], ['shop', 2, 2]), def => archIs('restorative')(def), { minAmount: 5, maxAmount: 20 }),
    cat('tonics', 'Tonics', 'crate', supply(['craft', 8, 2], ['loot', 2, 0.5]), def => archIs('tonic', 'narcotic', 'breedingPotion')(def) || tagged('tonic', 'potion')(def), { minAmount: 5, maxAmount: 20 }),
    cat('reagents', 'Alchemy Reagents', 'barrel', supply(['gather', 14, 3], ['hunt', 8, 1], ['farm', 6, 2]), def => archIs('reagent', 'alchemy')(def) || tagged('reagent', 'alchemy')(def)),
    cat('berry', 'Berries', 'barrel', supply(['gather', 16, 4], ['farm', 10, 5]), def => cookingHas('berry')(def) || (tagged('berry')(def) && !tagged('seed', 'plantable')(def))),
    cat('herb', 'Herbs', 'barrel', supply(['gather', 18, 3], ['farm', 8, 3]), def => cookingHas('herb')(def) || tagged('herb', 'wild herb')(def)),
    cat('nut', 'Nuts', 'barrel', supply(['gather', 12, 3], ['farm', 6, 3]), def => cookingHas('nut')(def) || tagged('nut')(def)),
    cat('bread', 'Bread', 'barrel', supply(['craft', 10, 4], ['shop', 3, 5]), def => cookingHas('bread')(def) || tagged('bread')(def)),
    cat('seeds', 'Seeds', 'barrel', supply(['farm', 14, 5], ['gather', 10, 2], ['shop', 3, 5]), def => archIs('seed', 'seeds')(def) || tagged('seed', 'plantable')(def)),
    cat('dairy', 'Dairy', 'barrel', supply(['farm', 14, 4], ['craft', 8, 2]), def => cookingHas('dairy', 'whiteMilk', 'cheese', 'curds', 'butter', 'uumkaoiiMilk', 'uumkaoiiCurds', 'uumkaoiiCheese', 'whiteCurds', 'whiteCheese')(def) || tagged('dairy', 'milk', 'cheese')(def)),
    cat('preserves', 'Preserves', 'barrel', supply(['craft', 10, 3], ['farm', 6, 2]), def => tagged('preserve', 'preserved', 'jam', 'pickled', 'smoked', 'dried', 'jerky')(def)),
    cat('feed', 'Animal Feed', 'barrel', supply(['farm', 14, 5], ['craft', 8, 3], ['shop', 2, 5]), def => archIs('feed')(def) || tagged('feed', 'fodder')(def)),
    cat('rawCloth', 'Raw Cloth', 'barrel', supply(['farm', 12, 3], ['gather', 8, 2]), def => def.cat === 'material' && tagged('wool', 'cloth', 'fabric')(def)),
    cat('rawSecretions', 'Raw Secretions', 'barrel', supply(['farm', 10, 2], ['hunt', 8, 1]), def => def.cat === 'material' && tagged('venom', 'stink oil', 'dew')(def)),
    cat('timber', 'Timber', 'barrel', supply(['gather', 20, 4], ['shop', 2, 5]), def => tagged('wood', 'timber', 'log')(def) && !tagged('plank', 'lumber')(def)),
    cat('stoneOre', 'Stone & Ore', 'barrel', supply(['gather', 20, 4], ['loot', 6, 2]), def => archIs('mineral')(def) || tagged('stone', 'ore', 'mineral')(def)),
    // Metal is in, but supply is slow and amounts small: a crate of bars is a payday, not a farm.
    cat('metal', 'Metal & Bars', 'crate', supply(['craft', 4, 1], ['loot', 4, 0.5], ['gather', 6, 0.5]), (def, key) => tagged('metal', 'metal bar', 'ingot')(def) || /^bar_/.test(key), { minAmount: 1, maxAmount: 8 }),
    cat('dyes', 'Dyes & Pigments', 'crate', supply(['craft', 8, 2], ['gather', 8, 1]), def => archIs('dye')(def) || tagged('dye', 'pigment')(def), { minAmount: 5, maxAmount: 20 }),
    cat('organic', 'Organic Matter', 'barrel', supply(['gather', 20, 4], ['farm', 12, 3]), def => archIs('organicMaterial')(def) || tagged('organic', 'mulch', 'compost', 'fertilizer')(def)),
    cat('workedMaterials', 'Worked Materials', 'crate', supply(['craft', 12, 3], ['shop', 2, 3]), def => archIs('processed', 'crafted')(def) || tagged('leather', 'tanned', 'plank', 'lumber', 'worked', 'processed')(def)),
    cat('furniture', 'Furniture', 'crate', supply(['craft', 6, 1], ['shop', 2, 1]), def => archIs('furniture', 'decor')(def) || tagged('furniture')(def), { minAmount: 2, maxAmount: 10 }),
    cat('clothing', 'Clothing', 'crate', supply(['craft', 6, 1], ['loot', 4, 0.5], ['shop', 2, 1]), def => archIs('clothing', 'armor')(def) || tagged('clothing', 'garment', 'armor', 'hat', 'helm', 'circlet')(def), { minAmount: 2, maxAmount: 10 }),
    cat('trinkets', 'Trinkets & Relics', 'crate', supply(['loot', 4, 0.5], ['quest', 1, 1]), def => tagged('trinket', 'artifact', 'relic', 'valuable', 'jewelry', 'jewellery')(def), { minAmount: 1, maxAmount: 6 }),
    cat('tools', 'Tools & Instruments', 'crate', supply(['craft', 4, 1], ['shop', 2, 1], ['loot', 2, 0.5]), def => archIs('tool', 'instrument')(def) || tagged('tool', 'instrument')(def), { minAmount: 1, maxAmount: 6 }),
    cat('materials', 'Materials', 'barrel', supply(['gather', 16, 3], ['hunt', 8, 1], ['craft', 6, 2]), def => archIs('material', 'materials')(def)),
    cat('crops', 'Crops & Forage', 'barrel', supply(['farm', 18, 5], ['gather', 14, 3]), def => archIs('crop', 'forage')(def) || tagged('crop', 'forage', 'forageable', 'produce')(def)),
    cat('ingredients', 'Ingredients', 'barrel', supply(['farm', 14, 4], ['gather', 12, 3], ['hunt', 8, 2]), def => archIs('ingredient', 'food', 'consumable', 'animalProduct')(def) || tagged('ingredient', 'food')(def)),
    // The guarantee: anything sellable nothing above claims still has somewhere to go. Jubmir only, rarely.
    cat('oddments', 'Oddments', 'crate', supply(['loot', 2, 1]), () => true, { minAmount: 3, maxAmount: 12 }),
  ];
  const NOT_ORDERED = new Set(['material', 'crop', 'processedCrop', 'processedProtein']); // Too vague as recipe slots; the families above cover their items.
  const COOKING_SUPPLY = { grain: 90, vegetable: 90, starchVegetable: 70, fruit: 60, meat: 50, poultry: 40, fish: 50, mollusk: 30,
    flour: 60, oil: 40, spice: 30, egg: 60, whiteMilk: 50, cheese: 35, butter: 35, noodleBase: 40, brothBase: 40,
    sweetPaste: 30, sweetLiquid: 30, mayonnaise: 25, pungentPaste: 25 };
  // Catalogued ingredients nothing in the game gives yet. They still count in a barrel; no order depends on them.
  const UNSOURCED = new Set(['greenBread', 'yellowBread', 'nelkMayonnaise', 'uumkaoiiMayonnaise', 'nazgrakuMayonnaise', 'drenkirraMayonnaise', 'fishSauce', 'nutButter',
    'localNuts', 'riverFish', 'cloudFish', 'cliffMollusk', 'travelSpice', 'drySeasonSpice']);
  const containersPhrase = (containers, noun) => containers > 1 ? `${containers} ${noun}s` : `a ${noun}`;
  // Writings are always the Slagothim traders', bound for the monks' library on Slagahu. Variants rotate by offer.
  const WRITINGS_LETTERS = [
    (amount, place) => `Friend,\n\nA crate of writings, if you can spare them: plans, training manuals, scrolls, tablets, blueprints, whatever paper and hide your shelves are groaning under. These aren't for selling. We carry them to the isle of Slagahu, to be donated to the vast library the monks keep at the Monastery of the One-Thousand-Year Sloth, where they copy what they can before the ink gives up.\n\n${amount} in all, three times what the shipping box would pay, brought to our ${place}. The monks pay in gratitude; we pay in gold, which spends better.\n\nSend a bird if you'll take it on.\n\n— Jubmir, for the traders`,
    (amount, place) => `Friend,\n\nThe monks on Slagahu write to us again — politely, which for them means a letter three years in the drafting. Their library at the Monastery of the One-Thousand-Year Sloth takes any writing we can crate to them: plans, manuals, scrolls, tablets, blueprints, the lot. Nothing is too humble; they shelve a shopping list beside the epics and argue about both.\n\nOne crate, ${amount} in all, three times shipping value, to our ${place}.\n\n— Jubmir, for the Slagothim traders`,
    (amount, place) => `Friend,\n\nAnother crate for the Sloth monks' library, if your shelves can spare it — plans, training manuals, scrolls, tablets, blueprints. It all sails to Slagahu and the Monastery of the One-Thousand-Year Sloth, where the vast library grows by one crate and the monks grow no faster.\n\n${amount} in all, three times shipping value, brought to our ${place}.\n\n— Jubmir, for the traders`,
  ];
  const SENDERS = {
    jubmir: { name: 'Jubmir', npcId: 'jubmir', weight: 3, pointId: 'slagothimPost', wants: null,
      letter: (what, amount, place, containers = 1, noun = 'barrel') => `Friend,\n\nThe others and I have been comparing ledgers, and there is a gap in every one of them the same shape: ${what}. We could sell ${containersPhrase(containers, noun)} of it before the wheels stopped turning.\n\nIf you can fill ${containers > 1 ? 'them' : 'one'}, ${amount} in each, we'll pay three times what the shipping box would. Bring ${containers > 1 ? 'them' : 'it'} to our ${place}, and mind the road. A full ${noun} makes bandits very friendly.\n\nSend a bird if you'll take it on.\n\n— Jubmir, for the traders` },
    ikmc: { name: 'IKMC Harugasirri Depot A', weight: 2, pointId: 'ikmcDepotA',
      wants: ['grain', 'flour', 'bread', 'starchVegetable', 'vegetable', 'meat', 'fish', 'oil', 'spice', 'mineral', 'stoneOre', 'metal', 'alcohol', 'rawCloth', 'rawSecretions', 'timber', 'pelts', 'workedMaterials', 'tools', 'feed', 'seeds', 'materials'],
      letter: (what, amount, place, containers = 1, noun = 'barrel') => `NOTICE OF REQUISITION\n\nGoods required: ${what}, ${containersPhrase(containers, noun)}.\nQuantity: ${amount} per ${noun}, mixed goods of the kind accepted.\nPlace of receipt: ${place}, at the marked circle beside the road.\nTerms: three times assessed sale value, paid on receipt. Part-filled ${noun}s are not received.\n\nConfirm by messenger bird. Empty ${noun}s will be issued on confirmation and remain the responsibility of the supplier until received.` },
    porakaneki: { name: 'Porakaneki Chief', npcId: 'porakaneki_chief', tribe: 'porakaneki', weight: 1.5, pointId: 'porakanekiChief',
      wants: ['meat', 'fish', 'berry', 'fruit', 'herb', 'nut', 'grain', 'whiteMilk', 'cheese', 'egg', 'rawCloth', 'alcohol', 'pelts', 'meals', 'dairy', 'preserves'],
      letter: (what, amount, place, containers = 1, noun = 'barrel') => `Cairn-dweller,\n\nMy hunters out many days now. They come back hungry, and camp have not enough ${what}.\n\nYou bring ${containersPhrase(containers, noun)}, ${amount} inside each, to road by ${place}. We give three times what your village give. This fair, I think.\n\nSend bird, so I know you coming.` },
    omgurku: { name: 'Omgurku Chief', npcId: 'omgurku_chief', tribe: 'omgurku', weight: 1.5, pointId: 'omgurkuChief',
      wants: ['grain', 'vegetable', 'starchVegetable', 'fruit', 'herb', 'seeds', 'bread', 'oil', 'rawCloth', 'timber', 'alcohol', 'feed', 'crops', 'organic'],
      letter: (what, amount, place, containers = 1, noun = 'barrel') => `Stranger,\n\nWe cannot graze where we are hunted, and our stores of ${what} will not see the season out. I would rather buy from an honest hand than send my people to beg.\n\n${containersPhrase(containers, noun).replace(/^a /, 'One ')}, ${amount} in each, brought to the road beside ${place}. You will have three times its worth.\n\nSend word by bird if you will do this for us.` },
  };
  let deps = null, categoryCache = null, offers = [], offersWorld = null, courier = null, courierQueue = [], panel = null, opened = null, selected = null;
  const debug = { rolled: 0, sent: 0, sold: 0, lastError: null };
  const burdens = () => window.PersistentBurdens, cooking = () => window.CookingSystem;
  const esc = value => String(value ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const defOf = key => deps.itemDefs[key];

  // ── What counts as what ──────────────────────────────────────────────
  function categories() {
    if (categoryCache) return categoryCache;
    const data = window.HobunjiCookingData, map = new Map();
    // Recipe ingredient categories first (their own matching rule), then the wider families, oddments last.
    for (const recipe of data?.recipes || []) for (const slot of recipe.slots) for (const id of slot.accepts) {
      if (map.has(id) || NOT_ORDERED.has(id) || EXTRA.some(entry => entry.id === id)) continue;
      const perWeek = COOKING_SUPPLY[id] || 30;
      map.set(id, { id, label: data.categoryLabels[id] || id, container: 'barrel',
        supply: supply(['farm', perWeek / 3, 2], ['gather', perWeek / 3, 1]),
        test: (def, key) => cooking().ingredientMatchesSlot(def, key, { accepts: [id] }) });
    }
    for (const entry of EXTRA) map.set(entry.id, entry);
    return (categoryCache = map);
  }
  const categoryLabel = id => categories().get(id)?.label || id;
  const priceOf = key => window.ShippingPanel?.getShipPrice?.(key);
  // Why a sellable item can never be ordered, or null. Quest/key and explicitly opted-out items stay out;
  // everything else is guaranteed a category by the oddments catch-all.
  function exclusionReason(key) {
    const def = defOf(key);
    if (!def || key === 'gold' || key.startsWith('__')) return 'not an item';
    if (def.tradeBarrel === 'never') return 'opted out';
    if (archIs('key', 'quest')(def) || def.questItem || def.keyItem || tagged('quest', 'key item')(def)) return 'quest or key item';
    if (!(priceOf(key) > 0) || !window.ShippingPanel.canShipKey(key)) return 'not sellable';
    return null;
  }
  // The one category an item primarily belongs to: first family that claims it, oddments only as fallback.
  function primaryCategory(key) {
    if (exclusionReason(key)) return null;
    const def = defOf(key);
    for (const category of categories().values()) if (category.id !== 'oddments' && category.test(def, key) === true) return category.id;
    return 'oddments';
  }
  function accepts(categoryId, key) {
    const def = defOf(key), category = categories().get(categoryId);
    if (!def || !category || exclusionReason(key)) return false;
    if (isHideKey(key) && categoryId !== 'pelts') return false; // Specimens only travel as pelts, with their records.
    if (categoryId === 'oddments') return primaryCategory(key) === 'oddments';
    return category.test(def, key) === true;
  }
  const examples = id => Object.keys(deps.itemDefs).filter(key => accepts(id, key) && !UNSOURCED.has(key));

  const unitPrice = (key, stars) => {
    const price = Number(priceOf(key)) || 0;
    return stars ? Math.max(1, Math.round(price * cooking().valueMultiplierForStars(stars))) : price;
  };
  const count = record => (record.data.contents || []).reduce((sum, entry) => sum + entry.count, 0);
  // Each item at its own price and quality; today's price where the item is still known, else what it was packed at.
  const goodsValue = record => (record.data.contents || []).reduce((sum, entry) => sum + entry.count * (entry.unit || unitPrice(entry.key, entry.stars)), 0);
  // Anti-arbitrage: the first half of a container (by count, per item) pays PAY_RATE, the rest pays plain sale
  // value. Filling from one shop-bought staple still profits, but mixed decluttering is what pays in full.
  function payout(record) {
    const byKey = new Map();
    for (const entry of record.data.contents || []) {
      const unit = entry.unit || unitPrice(entry.key, entry.stars);
      const held = byKey.get(entry.key) || { count: 0, value: 0 };
      held.count += entry.count; held.value += entry.count * unit;
      byKey.set(entry.key, held);
    }
    const fullRate = Math.ceil((record.data.amount || 0) / 2);
    let weighted = 0;
    for (const held of byKey.values()) {
      const full = Math.min(held.count, fullRate), unit = held.count ? held.value / held.count : 0;
      weighted += unit * (full * PAY_RATE + (held.count - full));
    }
    return Math.round(window.TownMine?.applySaleBonus?.(weighted) ?? weighted);
  }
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
  const dailyChance = (value = townValue()) => offerLimits(value).dailyChance;
  const pick = (list, weight = () => 1) => {
    let roll = deps.random() * list.reduce((sum, item) => sum + weight(item), 0);
    return list.find(item => (roll -= weight(item)) < 0) || list[list.length - 1];
  };
  const activeContainerCount = () => (deps ? burdens().list().filter(record => record.kind === KIND).length : 0);
  const openContainerCount = () => offers.reduce((sum, offer) => sum + (offer.containers || 1), 0);
  // Category first, weighted by supply; then a sender who wants it. Writings and oddments are Jubmir's alone.
  // Nothing here reads the player's inventory: odds and amounts come from sources, yield and Town Value only.
  function rollOffer() {
    const value = townValue(), limits = offerLimits(value);
    const senders = Object.entries(SENDERS).filter(([, sender]) => !sender.tribe || !window.TribalGreatCamps?.isHostile?.(sender.tribe));
    const eligible = category => senders.filter(([id, sender]) =>
      (category.id === 'writings' || category.id === 'oddments' ? id === 'jubmir' : !sender.wants || sender.wants.includes(category.id)));
    const wanted = [...categories().values()].filter(entry =>
      !offers.some(offer => offer.category === entry.id) && examples(entry.id).length && eligible(entry).length);
    if (!wanted.length) return null;
    const category = pick(wanted, orderWeight);
    const [senderId] = pick(eligible(category), ([, entry]) => entry.weight);
    const containers = Math.min(limits.containersPerOrder, category.maxContainers || 4);
    const total = supplyPerWeek(category) * limits.coverWeeks;
    const min = category.minAmount || 10, max = category.maxAmount || 60;
    let amount = Math.round(total / containers);
    if (amount >= 20) amount = Math.round(amount / 5) * 5;
    amount = Math.max(min, Math.min(max, amount));
    return { sender: senderId, category: category.id, container: category.container || 'barrel', containers, amount,
      townValue: value, expires: today() + OFFER_DAYS + 3 * (containers - 1) };
  }
  const letterName = offer => [offer.sender, offer.category, offer.amount, offer.expires, offer.id, offer.containers || 1, offer.container || 'barrel'].join('-');
  function composeLetter(instance) {
    const [senderId, category, amount, , id, containersRaw, containerRaw] = instance.split('-'), sender = SENDERS[senderId];
    if (!sender) return null;
    const containers = Math.max(1, Number(containersRaw) || 1);
    const noun = (CONTAINERS[containerRaw] || CONTAINERS.barrel).noun;
    const place = window.BurdenDeliveries.label(sender.pointId);
    const body = category === 'writings'
      ? WRITINGS_LETTERS[[...String(id || '')].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % WRITINGS_LETTERS.length](amount, place)
      : sender.letter(categoryLabel(category).toLowerCase(), amount, place, containers, noun);
    return { title: `Order: ${containersPhrase(containers, noun)} of ${categoryLabel(category)}`, from: sender.name,
      body: body + '\n\n(Accept this order at the Messenger Bird Coop on your farm.)' };
  }
  function addOffer(offer) {
    const entry = { containers: 1, container: categories().get(offer.category)?.container || 'barrel', ...offer,
      id: Date.now().toString(36) + Math.floor(deps.random() * 1296).toString(36) };
    const next = [...offers, entry];
    if (deps.saveStore(withOffers(deps.loadStore() || {}, next)) === false) return null;
    offers = next;
    entry.mailed = window.MailDelivery?.sendSeries?.(SERIES, letterName(entry))?.ok === true;
    debug.sent++;
    return entry;
  }
  function refreshOrdersPanel() {
    try { window.OrdersPanel?.render?.(); }
    catch (error) { window.__farmLog?.('[orders] Could not refresh: ' + String(error?.message || error), 'warn'); } // UI failures must never invalidate saved trades.
  }
  function onNewDay() {
    if (!deps?.ready?.()) return;
    syncOffers();
    const current = offers.filter(offer => offer.expires >= today());
    if (current.length !== offers.length) {
      if (deps.saveStore(withOffers(deps.loadStore() || {}, current)) !== false) offers = current;
      refreshOrdersPanel(); // An expired unread order no longer contributes to the badge, even without new mail.
    }
    debug.rolled++;
    const limits = offerLimits(townValue());
    if (offers.length >= limits.offerSlots || openContainerCount() + activeContainerCount() >= limits.activeContainers) return;
    if (deps.random() >= limits.dailyChance) return;
    const offer = rollOffer();
    if (offer) addOffer(offer);
  }
  // The coop lists an order once its letter has actually arrived.
  function openOffers() {
    if (!deps) return []; // Mail/key registration can render the Orders tab before trade init.
    syncOffers();
    const received = new Set((window.MailDelivery?.received?.() || []).map(letter => letter.id));
    return offers.filter(offer => offer.expires >= today() && (!offer.mailed || received.has(SERIES + '-' + letterName(offer))))
      .map(offer => ({ ...offer, letterId: SERIES + '-' + letterName(offer) }));
  }
  function accept(offerId) {
    const offer = openOffers().find(entry => entry.id === offerId);
    if (!offer) return { ok: false, message: 'That order has lapsed.' };
    const containers = Math.max(1, offer.containers || 1);
    const limits = offerLimits(offer.townValue ?? townValue()); // Snapshot at roll time: the letter's terms stand.
    if (activeContainerCount() + containers > limits.activeContainers)
      return { ok: false, message: `Too many trade containers already in play (${activeContainerCount()} of ${limits.activeContainers}). Deliver some first.` };
    const from = deps.coopTile();
    const spots = from && Array.from({ length: containers }, (_, i) => deps.openSpot(from.x, from.z, 2 + i));
    const noun = (CONTAINERS[offer.container] || CONTAINERS.barrel).noun;
    if (!spots?.every(Boolean) || deps.getArea() !== 'farm') return { ok: false, message: `There is no clear ground near the coop for ${containersPhrase(containers, noun)}.` };
    const records = [];
    const rest = offers.filter(entry => entry.id !== offerId);
    const ok = burdens().transaction(store => {
      for (const spot of spots) {
        const record = burdens().create({ kind: KIND,
          data: { sender: offer.sender, category: offer.category, container: offer.container || 'barrel', amount: offer.amount, contents: [] },
          area: 'farm', x: spot.x, z: spot.z }, { save: false, pendingModel: true });
        if (!record) return false;
        records.push(record);
      }
      Object.assign(store, withOffers(store, rest));
      return true;
    });
    if (!ok) { for (const record of records) burdens().unhold(record.id); return { ok: false, message: 'Could not save the order. Try again.' }; }
    offers = rest;
    for (let i = 0; i < records.length; i++) queueCourier(records[i].id, spots[i]);
    refreshOrdersPanel(); // Acceptance from the coop also removes its pending letter.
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
    return { title: `Your trade container: seen in the ${zone}`, from: 'A passing trader',
      body: `Friend,\n\nA trade barrel or crate with your order chalked on it went past me in the arms of some very pleased bandits. They have it at a camp in the ${zone}.\n\nI have marked it on your map. If they move it again, I will hear.` };
  }

  // ── The courier ──────────────────────────────────────────────────────
  // A great pingdort carries each container in and lets go of it the way a skeeri bomber does: the shared burden
  // fall. Multi-container orders queue: one flight at a time, in order.
  const RELEASE_S = 1.9, LEAVE_S = 3.6, HEIGHT = 3.4, SPEED = 4.2, BIRD_SCALE = 2.1, GRIP = 0.95;
  function queueCourier(recordId, spot) {
    courierQueue.push({ recordId, spot });
    if (!courier) { const next = courierQueue.shift(); void sendCourier(next.recordId, next.spot); }
  }
  async function sendCourier(recordId, spot) {
    const flight = courier = { recordId, spot, area: 'farm', time: 0, rig: null, burden: null, dropped: false };
    try {
      flight.rig = await window.PingdortRegistration.createRig({ base: { color: window.PingdortRegistration.MESSENGER_COAT_HEX } });
      const record = burdens().get(recordId);
      if (deps.getArea() !== flight.area || !record) return endCourier();
      flight.burden = await burdens().spawn(record, { x: spot.x - SPEED * RELEASE_S, y: deps.groundY(spot.x, spot.z) + HEIGHT, z: spot.z });
      if (!flight.burden || deps.getArea() !== flight.area) return endCourier();
      flight.burden.carried = true; flight.burden.enemyCarrier = flight; // Out of reach until it is dropped.
      flight.rig.root.name = 'Trade container courier'; flight.rig.root.scale.setScalar(BIRD_SCALE);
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
    const noun = containerOf(burdens().get(courier.recordId)).noun;
    deps.showToast(`An empty ${noun} lands by the coop. Fill it, then take it to the buyer.`, true);
  }
  function endCourier() {
    const flight = courier;
    courier = null;
    if (!flight) return;
    burdens().unhold(flight.recordId);
    if (flight.burden && !flight.dropped) { flight.burden.carried = false; flight.burden.enemyCarrier = null; burdens().discardModel(flight.recordId); } // Rebuilt on the ground where it was meant to land.
    flight.rig?.root.removeFromParent(); flight.rig?.dispose?.();
    const next = courierQueue.shift();
    if (next) void sendCourier(next.recordId, next.spot);
  }
  function tick({ deltaMs }) {
    if (!courier?.ready) return;
    if (deps.getArea() !== courier.area || !courier.burden?.group) return endCourier();
    if (!deps.paused()) fly(Math.min(0.08, deltaMs / 1000));
  }

  // ── Filling ──────────────────────────────────────────────────────────
  const SOURCE_LABELS = { pack: 'Pack', storage: 'Farm Storage', pantry: 'Pantry' };
  const onFarm = () => ['farm', 'interior'].includes(deps.getArea());
  const unlearned = key => window.InventoryHeldOverride?.hasUnlearnedLesson?.(key) === true;
  function packStock(categoryId) {
    return Object.keys(deps.inventory).filter(key => deps.inventory[key] > 0 && accepts(categoryId, key)).flatMap(key => {
      const def = defOf(key);
      if (isHideKey(key)) { // Specimens, lowest value first so a prized coat is never packed blind.
        const groups = window.AnimalHides?.groupsFor?.(key, deps.inventory[key])
          || [{ variant: 'hide:generic', count: Math.floor(deps.inventory[key]), stars: null, hideRecord: null }];
        return groups.map(group => ({ source: 'pack', key, stars: group.stars, variant: group.variant,
          record: group.hideRecord || null, unit: group.hideRecord?.sellPrice || priceOf(key), count: group.count }))
          .sort((a, b) => a.unit - b.unit);
      }
      if (!cooking().isQualityTrackedItem(def)) return [{ source: 'pack', key, stars: null, count: Math.floor(deps.inventory[key]) }];
      const bottle = window.HobunjiDrunkGameplayBridge?.getBottleSwigStatus?.(key, def, deps.inventory);
      const openStars = bottle && bottle.remaining < bottle.total ? Math.round(bottle.stars) : null; // Nobody buys an opened bottle.
      return cooking().availableQualityEntries(key).map(entry => ({ source: 'pack', key, stars: entry.stars, count: entry.count - (entry.stars === openStars ? 1 : 0) }));
    }).filter(entry => entry.count > 0);
  }
  function shelfStock(categoryId, source, shelf) {
    if (!shelf) return [];
    cooking().hydrateStorageDefinitions(shelf); // Household dishes and preserves this character has never held.
    return Object.keys(shelf).filter(key => !key.startsWith('__') && shelf[key] > 0 && !isHideKey(key) && accepts(categoryId, key)).flatMap(key => {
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
    // Panel-only surplus view: cheapest/lowest-quality first, known writings before unlearned ones.
    const totals = new Map();
    for (const entry of out) totals.set(entry.key, (totals.get(entry.key) || 0) + entry.count);
    for (const entry of out) {
      entry.unit = entry.unit || unitPrice(entry.key, entry.stars);
      entry.unlearned = categoryId === 'writings' && unlearned(entry.key);
      entry.soleUnknown = entry.unlearned && totals.get(entry.key) === 1;
    }
    return out.sort((a, b) => (a.soleUnknown - b.soleUnknown) || (a.unlearned - b.unlearned)
      || ((a.stars || 0) - (b.stars || 0)) || (a.unit - b.unit));
  }
  function takeFromPack(key, stars, amount, variant = null) {
    if (isHideKey(key)) {
      const taken = window.AnimalHides?.consume?.(key, amount, 'pack', priceOf(key), deps.inventory[key], variant);
      if (!taken?.ok) return null;
      deps.inventory[key] -= amount;
      deps.clampStack(key);
      return taken;
    }
    if (stars) return cooking().consumeQuality(key, stars, amount);
    if (!(deps.inventory[key] >= amount)) return false;
    deps.inventory[key] -= amount;
    deps.clampStack(key);
    return true;
  }
  function putInPack(key, stars, amount, records = null) {
    if (isHideKey(key)) {
      if (cooking().admissibleStock(key, amount) !== amount) return false;
      deps.inventory[key] = (Number(deps.inventory[key]) || 0) + amount;
      if (records?.length) window.AnimalHides?.restoreUnits?.(key, records);
      return true;
    }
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
  function add(recordId, { source, key, stars = null, variant = null }, wanted) {
    const record = burdens().get(recordId);
    if (!record || record.kind !== KIND) return { ok: false, message: 'That container is gone.' };
    const have = stock(record.data.category).find(entry => entry.source === source && entry.key === key && entry.stars === stars
      && (entry.variant || null) === (variant || null));
    const amount = Math.min(Math.floor(wanted), have?.count || 0, record.data.amount - count(record));
    if (!(amount > 0)) return { ok: false, message: isFull(record) ? `The ${containerOf(record).noun} is full.` : 'None of that left to add.' };
    let fromPack = false, hideTaken = null;
    const ok = burdens().transaction(store => {
      if (source === 'pack') {
        const taken = takeFromPack(key, stars, amount, variant);
        if (!taken) return false;
        fromPack = true;
        if (isHideKey(key)) hideTaken = taken;
      } else if (!takeFromShelf(source === 'pantry' ? store[PANTRY_KEY] : store, key, stars, amount)) return false;
      const { contents } = record.data;
      const same = contents.find(entry => entry.key === key && entry.stars === stars && (entry.variant || null) === (variant || null));
      if (same) { same.count += amount; if (hideTaken?.records?.length) same.records = [...(same.records || []), ...hideTaken.records]; }
      else {
        const definition = window.ItemProcessing?.getProcessedDefinition?.(key) || null;
        contents.push({ key, stars, count: amount, unit: have.unit || unitPrice(key, stars), label: defOf(key).label,
          ...(variant ? { variant } : {}), ...(hideTaken?.records?.length ? { records: hideTaken.records } : {}),
          ...(definition ? { definition: JSON.parse(JSON.stringify(definition)) } : {}) });
      }
      return true;
    }, () => { if (fromPack) putInPack(key, stars, amount, hideTaken?.records); });
    return finishTransfer(recordId, ok, amount);
  }
  // Fill from surplus: cheapest and lowest-quality first, duplicates and known writings before unlearned ones,
  // and never a sole unknown writing. Manual packing of one is allowed, with the panel warning.
  function fillSurplus(recordId) {
    const record = burdens().get(recordId);
    if (!record || record.kind !== KIND) return { ok: false, message: 'That container is gone.' };
    let moved = 0;
    for (const entry of stock(record.data.category)) {
      if (isFull(record)) break;
      if (entry.soleUnknown) continue;
      const result = add(recordId, entry, entry.count);
      if (result.ok) moved += result.amount;
    }
    return { ok: moved > 0, amount: moved, message: moved ? `Packed ${moved} from surplus.` : 'No surplus to pack.' };
  }
  function takeBack(recordId, { key, stars = null, variant = null }, wanted) {
    const record = burdens().get(recordId), entry = record?.data.contents.find(item => item.key === key && item.stars === stars
      && (item.variant || null) === (variant || null));
    const amount = Math.min(Math.floor(wanted), entry?.count || 0);
    if (!(amount > 0)) return { ok: false, message: 'Nothing to take back.' };
    if (!defOf(key) && entry.definition) window.ItemProcessing?.importProcessedDefinition?.(entry.definition);
    if (!defOf(key)) return { ok: false, message: 'You would not know what to do with that.' };
    let packed = false;
    const records = entry.records?.slice(0, amount) || null;
    const ok = burdens().transaction(() => {
      if (!(packed = putInPack(key, stars, amount, records))) return false;
      entry.count -= amount;
      if (entry.records) entry.records.splice(0, amount);
      if (!entry.count) record.data.contents.splice(record.data.contents.indexOf(entry), 1);
      return true;
    }, () => { if (packed) takeFromPack(key, stars, amount, variant); });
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
    return { pointId: sender.pointId, blocked: isFull(record) ? null : `The ${containerOf(record).noun} holds ${count(record)} of ${record.data.amount}. They only take full ones.` };
  }
  function deliver(record) {
    if (!isFull(record)) return { ok: false };
    const pay = payout(record), gold = deps.inventory.gold;
    const ok = burdens().transaction(() => {
      deps.inventory.gold = (Number(gold) || 0) + pay;
      return burdens().remove(record.id, { save: false, model: false });
    }, () => { deps.inventory.gold = gold; });
    if (!ok) return { ok: false, message: `Could not save the sale. The ${containerOf(record).noun} is still yours.` };
    burdens().discardModel(record.id);
    if (opened === record.id) close();
    deps.refreshInventory();
    debug.sold++;
    const sender = SENDERS[record.data.sender] || SENDERS.jubmir;
    return { ok: true, message: `${containerOf(record).icon} ${sender.name} pays ${pay}g for a ${containerOf(record).noun} of ${categoryLabel(record.data.category).toLowerCase()}.` };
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
    id: record.id, kind: 'delivery', container: containerOf(record).noun, icon: containerOf(record).icon, need: 1, pointId: (SENDERS[record.data.sender] || SENDERS.jubmir).pointId,
    title: `${(SENDERS[record.data.sender] || SENDERS.jubmir).name}: a ${containerOf(record).noun} of ${categoryLabel(record.data.category)}`,
    rewardText: count(record) ? `Worth ${payout(record)}g so far.` : `Pays up to ${PAY_RATE}× sale value.`,
    desc: `${count(record)}/${record.data.amount} packed. ${whereabouts(record)}`, ready: isFull(record),
  }));

  // ── Panels ───────────────────────────────────────────────────────────
  function coopHtml() {
    const open = openOffers();
    if (!open.length) return '';
    return '<p><b>Trade orders</b></p>' + open.map(offer => {
      const sender = SENDERS[offer.sender], days = offer.expires - today();
      const noun = (CONTAINERS[offer.container] || CONTAINERS.barrel).noun;
      return `<div class="mc-order"><span><b>${esc(sender.name)}</b> wants ${containersPhrase(offer.containers || 1, noun)} of ${esc(categoryLabel(offer.category))}, ${offer.amount} each<br><small>${esc(window.BurdenDeliveries.directions(sender.pointId))} · pays up to ${PAY_RATE}× sale value · ${days > 0 ? days + (days === 1 ? ' day left' : ' days left') : 'last day'}</small></span><button data-coop="order:${offer.id}">Accept</button></div>`;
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
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-label', 'Trade container'); panel.setAttribute('data-ctrl-panel', '');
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
    if (action === 'surplus') { const result = fillSurplus(opened); deps.showToast(result.message, result.ok); render(); return; }
    if (!selected) return;
    const amount = action === 'one' ? 1 : action === 'half' ? Math.ceil(selected.count / 2) : selected.count;
    const result = selected.source === 'barrel' ? takeBack(opened, selected, amount) : add(opened, selected, amount);
    if (!result.ok) deps.showToast(result.message, false);
    render();
  }
  const sameEntry = (a, b) => !!a && !!b && a.source === b.source && a.key === b.key && a.stars === b.stars && (a.variant || null) === (b.variant || null);
  function tile(entry) {
    const def = defOf(entry.key), box = document.createElement('button');
    box.type = 'button';
    box.className = 'inv-item-box' + (sameEntry(entry, selected) ? ' selected' : '');
    box.setAttribute('data-ctrl-detail', 'tradeBarrelControls');
    box.setAttribute('aria-label', `${def?.label || entry.label}, ${entry.stars ? entry.stars + ' star, ' : ''}${entry.count}`);
    box.title = (def?.label || entry.label || entry.key) + (entry.record ? ' — ' + (window.AnimalHides?.describe?.(entry.record) || '') : '')
      + (entry.soleUnknown ? ' — your only copy, and you have not learned it yet' : entry.unlearned ? ' — not learned yet' : '');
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
    const box = containerOf(record);
    panel.querySelector('h2').textContent = `${box.icon} ${categoryLabel(record.data.category)} for ${sender.name}`;
    const body = panel.querySelector('.tb-body'), scroll = body.scrollTop;
    body.replaceChildren();
    const summary = document.createElement('div');
    const owned = entries.reduce((sum, entry) => sum + entry.count, 0);
    summary.innerHTML = `<div><b>${packed}/${record.data.amount}</b> packed · worth ${goodsValue(record)}g · <b>sells for ${payout(record)}g</b></div><div class="tb-meter"><i style="width:${Math.min(100, packed / record.data.amount * 100)}%"></i></div><div>You have ${owned} eligible here${room > 0 ? (owned >= room ? ' — enough to fill it.' : ` — short by ${room - owned}.`) : '.'} First half of each item pays ${PAY_RATE}×, the rest plain sale value.</div><div>${packed >= record.data.amount ? 'Full. Take it to the' : 'When full, take it to the'} circle at ${esc(window.BurdenDeliveries.directions(sender.pointId))}.</div>`;
    body.append(summary);
    if (inside.length) grid(body, `In the ${box.noun}`, inside, '');
    for (const source of onFarm() && deps.canUseStorage() ? ['pack', 'storage', 'pantry'] : ['pack'])
      grid(body, SOURCE_LABELS[source], entries.filter(entry => entry.source === source), `No ${categoryLabel(record.data.category).toLowerCase()} here.`);
    body.scrollTop = scroll;
    const controls = panel.querySelector('.tb-controls');
    if (!selected) { controls.innerHTML = '<span>Choose something to add.</span>' + (room > 0 ? '<button data-tb="surplus">Fill with surplus</button>' : ''); return; }
    const out = selected.source === 'barrel', unit = selected.unit || unitPrice(selected.key, selected.stars) || 0, most = out ? selected.count : Math.min(selected.count, room);
    controls.innerHTML = `<span><b>${esc(defOf(selected.key)?.label || selected.label)}</b>${selected.stars ? ' ' + '★'.repeat(selected.stars) : ''}${selected.soleUnknown ? '<br>⚠ Your only copy, and you have not learned it yet.' : selected.unlearned ? '<br>Not learned yet.' : ''}<br>up to ${unit * PAY_RATE}g each in the ${box.noun}</span>`
      + (out || room <= 0 ? '' : '<button data-tb="surplus">Fill with surplus</button>')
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
      async build(record) {
        const data = await window.AuthoredFurniture?.load?.(containerOf(record).model)
          || await window.AuthoredFurniture?.load?.('tradeBarrel');
        return data ? { group: window.AuthoredFurniture.buildGroup(data), data } : null;
      },
      label: record => (count(record) ? `${containerOf(record).noun[0].toUpperCase() + containerOf(record).noun.slice(1)} of ${categoryLabel(record.data.category)}` : `Empty Trade ${containerOf(record).noun[0].toUpperCase() + containerOf(record).noun.slice(1)}`),
      interaction: record => ({ icon: containerOf(record).icon, label: `${isFull(record) ? 'Look in' : 'Fill'} ${containerOf(record).noun[0].toUpperCase() + containerOf(record).noun.slice(1)}`, run: () => open(record.id) }),
      onCamp: reportSighting,
    });
    window.MailDelivery?.registerSeries?.({ id: SIGHTING, title: 'Your trade container', from: 'A passing trader', body: 'Word of a stolen trade container.', compose: composeSighting });
    window.BurdenDeliveries.registerSource({ id: 'trade-barrels', match, deliver, list });
    window.MailDelivery?.registerSeries?.({ id: SERIES, title: 'Trade order', from: 'A buyer', body: 'An order for goods.', compose: composeLetter });
    window.RuntimeFrameScheduler?.register?.('trade-barrel-courier', tick, { phase: 'pre-render', when: () => !!courier, owner: 'TradeBarrels', description: 'Flies in the pingdort that drops empty trade barrels and crates.' });
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
  }
  const debugSnapshot = () => ({ ...debug, offers: JSON.parse(JSON.stringify(offers)), chance: deps ? dailyChance() : null,
    limits: deps ? offerLimits(townValue()) : null, queuedCouriers: courierQueue.length,
    courier: courier ? { id: courier.recordId, time: courier.time, dropped: courier.dropped } : null, opened });
  window.TradeBarrels = Object.freeze({
    KIND, PAY_RATE, SENDERS, CONTAINERS, init, onNewDay, tick, coopHtml, accept, openOffers, open, close, add, takeBack, fillSurplus, stock, accepts,
    categories: () => [...categories().values()].map(entry => ({ id: entry.id, label: entry.label, container: entry.container || 'barrel',
      supplyPerWeek: supplyPerWeek(entry), weight: orderWeight(entry), maxContainers: entry.maxContainers || 4, items: examples(entry.id).length })),
    primaryCategory, exclusionReason, offerLimits, count, isFull, payout, goodsValue, dailyChance, debugSnapshot,
    // Dev and tests: an order right now, { sender, category, amount, containers }.
    devOrder: (order = {}) => { syncOffers(); const offer = { ...rollOffer(), ...order };
      if (order.category && !order.container) offer.container = categories().get(order.category)?.container || 'barrel';
      if (offer.category === 'writings' || offer.category === 'oddments') offer.sender = 'jubmir';
      return addOffer(offer); },
  });
  window.DevCompanion?.registerStateProvider?.('tradeBarrels', debugSnapshot);
})();
