'use strict';
const assert = require('node:assert/strict'); // Runtime checks for lineage selection, star partitions and portrait cache reuse.
const fs = require('node:fs');
const vm = require('node:vm');
const source = file => fs.readFileSync(`docs/js/${file}.js`, 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

async function run() {
  const inventory = { egg: 4 }; // One generic egg plus three saved lineages.
  const meta = { worlds: [{ id: 'world', members: { player: { nonGearInventory: { egg: 4 } } } }] };
  const storage = { hobunjiSaveMeta: JSON.stringify(meta) }; // Durable character/world fixture.
  const deployed = []; // Records exactly which genotype the deployment wrapper forwards.
  let fail = false; // Exercises failed deployment without consuming metadata.
  let composites = 0; // Counts all canvas composition work, including concurrent requests.
  const window = {
    __hobunjiPlayerProfile: { worldId: 'world', characterId: 'player' },
    SCRATCHBONES_CONFIG: { game: { livestock: { itemKinds: { egg: 'grehlr', dabinggiHoundEgg: 'dabinggi-hound' } } } },
    CreatureGeneticsRender: { composeFrame() {} },
    AnimalChatheadFrame: {
      frameForKind: () => ({ frame: { x: .2, y: .1, width: .3, height: .4 } }),
      async renderCreatureChathead(canvas, kind, options) {
        composites++;
        assert.equal(kind, 'grehlr');
        assert.equal(options.genotype.base.color, '#cba');
        assert.equal(options.genotype.stripes.copies, 1, 'pattern-bearing genes reach the shared crop compositor');
        return true;
      },
    },
    FarmAnimals: {
      queueItemGenotype() {},
      addFromItem(key, options) { return this.addToStable(key, options); },
      addToStable(key, options) {
        if (fail) return { ok: false };
        if (!window.LivestockItemGenotypePersistence.groupsFor(key, inventory[key]).some(group => group.variant === options.inventoryVariant)) return { ok: false };
        inventory[key]--;
        deployed.push(options.carriedGenotype);
        return { ok: true };
      },
    },
  };
  // Keep both original deployment stubs independent so their wrappers cannot recursively invoke each other.
  window.FarmAnimals.addFromItem = window.FarmAnimals.addToStable;
  const context = vm.createContext({ window, console,
    localStorage: { getItem: key => storage[key] || null, setItem: (key, value) => { storage[key] = value; } },
    document: { querySelectorAll: () => [], getElementById: () => null, documentElement: {},
      createElement: () => ({ width: 0, height: 0, toDataURL: () => 'data:image/png;base64,crop' }) },
    MutationObserver: class { observe() {} }, Node: { ELEMENT_NODE: 1 },
  });
  vm.runInContext(source('inventory-stacks'), context);
  vm.runInContext(source('livestock-item-genotype-persistence'), context);
  const stacks = window.InventoryStacks;
  const persistence = window.LivestockItemGenotypePersistence;
  const coat = { base: { color: '#cba', copies: 2 }, stripes: { color: '#fff', copies: 1 }, sizeClass: 'small' };
  const reordered = { sizeClass: 'small', stripes: { copies: 1, color: '#fff' }, base: { copies: 2, color: '#cba' } };
  const carrier = { ...coat, stripes: { ...coat.stripes, copies: 0 } };
  window.FarmAnimals.queueItemGenotype('egg', coat);
  window.FarmAnimals.queueItemGenotype('egg', reordered);
  window.FarmAnimals.queueItemGenotype('egg', carrier);
  const groups = persistence.groupsFor('egg', 4);
  assert.deepEqual(plain(groups.map(group => group.count)), [2, 1, 1]);
  assert.equal(persistence.groupsFor('egg', 4), groups, 'unchanged queues reuse the grouped result');
  assert.notEqual(groups[0].variant, groups[1].variant, 'hidden recessive differences split stacks');
  fail = true;
  assert.equal(window.FarmAnimals.addToStable('egg', { inventoryVariant: groups[1].variant }).ok, false);
  assert.equal(inventory.egg, 4);
  assert.equal(persistence.groupsFor('egg', 4), groups, 'failed deployment leaves lineage untouched');
  fail = false;
  assert.equal(window.FarmAnimals.addToStable('egg', { inventoryVariant: groups[1].variant }).ok, true);
  assert.deepEqual(plain(deployed[0]), carrier, 'selected non-FIFO bloodline deploys exactly');
  persistence.reload();
  assert.deepEqual(plain(persistence.groupsFor('egg', 3).map(group => group.count)), [2, 1], 'selection survives a reload with both other lineages intact');
  assert.equal(JSON.parse(storage.hobunjiSaveMeta).worlds[0].members.player.nonGearInventory.egg, 3);
  assert.equal(window.FarmAnimals.addToStable('egg', { inventoryVariant: groups[1].variant }).ok, false, 'stale selection cannot consume a different animal');
  assert.equal(window.FarmAnimals.addFromItem('egg', { inventoryVariant: 'generic' }).ok, true);
  assert.equal(deployed[1], null, 'generic stack never steals a saved lineage');
  assert.deepEqual(plain(persistence.groupsFor('egg', 2).map(group => group.count)), [2]);
  assert.equal(window.FarmAnimals.addToStable('egg', { inventoryVariant: 'generic' }).ok, false, 'stale generic selection is rejected');

  window.CookingSystem = { availableQualityEntries: () => [{ stars: 5, count: 1001 }, { stars: 2, count: 3 }] };
  const boxes = stacks.variants('fruit', 1004, true);
  assert.deepEqual(plain(boxes.map(box => [box.stars, box.count])), [[5, 999], [5, 2], [2, 3]]);
  assert.equal(new Set(boxes.map(box => box.stackId)).size, 3, 'overflow and quality boxes each have a unique selection identity');
  assert.deepEqual(plain(stacks.variants('wood', 1000).map(box => box.count)), [999, 1]);
  assert.deepEqual(plain(stacks.variants('wood', 0)), []);

  const [first, second] = await Promise.all([stacks.headIcon('grehlr', coat), stacks.headIcon('grehlr', reordered)]);
  assert.equal(first, second);
  assert.equal(composites, 1, 'concurrent same-genotype portraits share one composition');
  for (let index = 0; index < 30; index++) await stacks.headIcon('grehlr', coat);
  assert.equal(composites, 1, 'refreshes do not reapply colors/patterns');
  assert.equal(stacks.getDebug().cachedHeads, 1);
  // The festival reuses the same full-genome variant signature as Farm deployment.
  const offerVariant = persistence.groupsFor('egg', 2)[0].variant; // Selected allele/coat/size combination from the existing durable queue.
  const noConsume = persistence.consumeVariant('egg', offerVariant, inventory.egg, () => false);
  assert.equal(noConsume.ok, false, 'failed quality debit cannot silently remove an animal genotype');
  assert.equal(inventory.egg, 2);
  assert.equal(persistence.groupsFor('egg', 2)[0].count, 2, 'failed offering preserves the existing genotype stack');
  const beforeOffering = storage.hobunjiSaveMeta; // A failed shared commit must leave the durable lineage untouched.
  const rejected = persistence.consumeVariant('egg',offerVariant,inventory.egg,()=>{inventory.egg--;return true;},gene=>{
    const staged = JSON.parse(beforeOffering).worlds[0].members.player;
    persistence.captureStagedOffering(staged);
    assert.equal(staged.livestockItemGenotypes.egg.length,1,'candidate member includes exact staged lineage debit');
    assert.deepEqual(plain(gene),coat);
    return false;
  });
  assert.equal(rejected.ok,false); assert.equal(rejected.saveFailed,true);
  inventory.egg++; // The festival owns the exact quality/count refund.
  assert.equal(storage.hobunjiSaveMeta,beforeOffering,'no independent lineage write occurs on failure');
  assert.equal(persistence.groupsFor('egg',2)[0].count,2,'failed shared commit restores original lineage queue');
  const released = persistence.consumeVariant('egg', offerVariant, inventory.egg, () => { inventory.egg--; return true; },gene=>{
    const meta = JSON.parse(storage.hobunjiSaveMeta);
    const member = meta.worlds[0].members.player;
    persistence.captureStagedOffering(member);
    member.nonGearInventory.egg=inventory.egg;
    member.festivals={blessing:{stat:'breedingFortune',level:3,expiresDay:336},animalReleases:[{genotype:gene}]};
    storage.hobunjiSaveMeta=JSON.stringify(meta);
    return true;
  });
  assert.equal(released.ok, true, 'a matching lineage can be offered exactly once');
  assert.deepEqual(plain(released.genotype), coat, 'offering releases the selected original genotype, including carrier alleles');
  assert.equal(inventory.egg, 1);
  assert.equal(persistence.groupsFor('egg', 1)[0].count, 1, 'only one of the identical genotypes is debited');
  assert.equal(JSON.parse(storage.hobunjiSaveMeta).worlds[0].members.player.nonGearInventory.egg, 1,
    'the saved inventory count and saved lineage count agree after a festival sacrifice');
  assert.equal(persistence.consumeVariant('egg', 'other-gene', 1, () => { throw Error('must not consume'); }).ok,false,
    'stale selections cannot consume another animal accidentally');
  const beforePurchase = storage.hobunjiSaveMeta;
  const failedPurchase = persistence.commitAcquisition('egg', carrier, () => {
    const member = JSON.parse(beforePurchase).worlds[0].members.player;
    persistence.captureStagedOffering(member);
    assert.equal(member.livestockItemGenotypes.egg.length, 2);
    return false;
  });
  assert.equal(failedPurchase, false);
  assert.equal(storage.hobunjiSaveMeta, beforePurchase);
  assert.equal(persistence.groupsFor('egg', 1)[0].count, 1);
  inventory.egg++;
  assert.equal(persistence.commitAcquisition('egg', carrier, () => {
    const candidate = JSON.parse(storage.hobunjiSaveMeta);
    const member = candidate.worlds[0].members.player;
    persistence.captureStagedOffering(member);
    member.nonGearInventory.egg = inventory.egg;
    storage.hobunjiSaveMeta = JSON.stringify(candidate);
    return true;
  }), true);
  persistence.reload();
  assert.deepEqual(plain(persistence.groupsFor('egg', 2).map(group => group.genotype)), [coat, carrier]);
  // Exercise the real Jubmir shop's UI purchase callback against the real staged lineage writer.
  vm.runInContext(source('jubmir-dabinggi-hounds'), context);
  vm.runInContext(source('shop-quantity'), context);
  vm.runInContext(source('jubmir-shop'), context);
  const eggKey = 'dabinggiHoundEgg';
  const callbacks = [];
  const list = { appendChild() {}, set innerHTML(value) { callbacks.length = 0; } };
  context.document.getElementById = id => id === 'jubmirShopList' ? list : null;
  context.document.createElement = () => ({ querySelector: () => ({}) });
  window.ShopQuantity = { ...window.ShopQuantity, attach(button, options) { callbacks.push(options); } };
  window.ConditionRegistry = { entryEligible: () => true };
  inventory.gold = 1000;
  let day = 7, failPurchase = false, saveCalls = 0;
  const calendar = { get day() { return day; } };
  window.JubmirShop.init({
    tothalWorldId: () => 'world', getShopStock: () => ({}), lootShopWorldState: () => ({}),
    calendar, inventory, esc: value => value, showToast() {}, buildInventoryGrid() {},
    saveMemberWorldData() {
      saveCalls++;
      const candidate = JSON.parse(storage.hobunjiSaveMeta);
      const world = candidate.worlds[0], member = world.members.player;
      persistence.captureStagedOffering(member);
      window.JubmirShop.captureStagedStock(world);
      member.nonGearInventory = { ...inventory };
      if (failPurchase) return false;
      storage.hobunjiSaveMeta = JSON.stringify(candidate);
      return true;
    },
  });
  const jubmir = window.JubmirShop;
  const starting = jubmir.getStock();
  assert.ok(starting.eggQuantity === 2 || starting.eggQuantity === 3);
  assert.deepEqual(plain(starting.eggGenotype), plain(window.JubmirDabinggiHounds.makeJubmirHoundGenotype()));
  jubmir.render();
  const beforeFailedEgg = storage.hobunjiSaveMeta;
  failPurchase = true;
  callbacks[0].purchase(1);
  assert.equal(storage.hobunjiSaveMeta, beforeFailedEgg, 'failed Jubmir purchase leaves the entire durable save unchanged');
  assert.equal(inventory.gold, 1000);
  assert.equal(inventory[eggKey] || 0, 0);
  assert.equal(persistence.groupsFor(eggKey, 0).length, 0);
  failPurchase = false;
  const beforeSuccess = saveCalls;
  for (let n = 0; n < starting.eggQuantity; n++) callbacks[0].purchase(1);
  assert.equal(saveCalls - beforeSuccess, starting.eggQuantity, 'one canonical write per purchased egg');
  assert.equal(inventory[eggKey], starting.eggQuantity);
  assert.equal(inventory.gold, 1000 - 200 * starting.eggQuantity);
  assert.equal(callbacks.length, 0, 'sold-out row no longer has a purchase callback');
  persistence.reload();
  const sold = jubmir.getStock();
  assert.equal(sold.purchasedByKey[eggKey], starting.eggQuantity);
  assert.deepEqual(plain(persistence.groupsFor(eggKey, inventory[eggKey])[0].genotype), plain(starting.eggGenotype));
  day++;
  const next = jubmir.getStock();
  assert.equal(next.purchasedByKey[eggKey] || 0, 0);
  assert.ok(next.eggQuantity === 2 || next.eggQuantity === 3);
  // A legacy one-egg purchase stays spent when today's stock migrates.
  const legacyMeta = JSON.parse(storage.hobunjiSaveMeta);
  legacyMeta.worlds[0].jubmirStock = { day, genotype: { base: { color: '#bad' } }, purchased: true };
  storage.hobunjiSaveMeta = JSON.stringify(legacyMeta);
  const migrated = jubmir.getStock();
  assert.equal(migrated.purchasedByKey[eggKey], 1);
  assert.deepEqual(plain(migrated.eggGenotype), plain(starting.eggGenotype));
  console.log('inventory variants: exact lineage selection, persistence, qualities, festival offerings, atomic merchant purchases and cached head crops passed');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
