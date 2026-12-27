#!/usr/bin/env node
'use strict';
// Runs the real js/town-theft.js: ledger, sale blocking, witnessed bounty, fine and
// jail, laundering, favor costs and the black-pack fence.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'town-theft.js'), 'utf8');

function load({ seen = true } = {}) {
  const favor = {}, offences = {}, jail = [];
  const sandbox = {
    structuredClone,
    GuardSystem: { registerOffence: (id, policy) => { offences[id] = policy; } },
    PublicIndecency: { publicArea: () => true },
    AmbientDialogue: { showSocialResponse: () => ({}) },
    DialogueContent: { getNpcDlgState: id => (favor[id] ||= { favor: 100 }), recordNpcMemory() {} },
    RomanceSystem: { getSpouse: () => ({ npcId: 'spouse' }) },
    RomanceFamily: { isWardrobeChild: id => id === 'child' },
    JailSystem: { prepare: async () => true, sentenceFor: sentence => { jail.push(sentence); return true; } },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  const inventory = { gold: 0 }, storage = {}, packClothing = [], gear = { tools: {}, clothingItems: [], clothing: {} };
  const walker = { rec: { id: 'furunji_funji' }, area: 'shop', root: { position: { x: 1, z: 1 } } };
  const record = id => ({ id, homeId: 'house_' + id });
  const api = { choice: 'fine' };
  sandbox.TownTheft.init({
    ready: () => true, inventory, getPackClothing: () => packClothing, getGear: () => gear, getFarmStorage: () => storage,
    getCurrentArea: () => 'shop', playerPosition: () => ({ x: 0, z: 0 }), getWalkers: () => [walker], canWitness: () => seen,
    npcRecords: () => ['furunji_funji', 'gorobi_ginju', 'neighbor', 'spouse', 'child'].map(record).concat({ id: 'khazud', homeId: 'banubu_camp' }),
    showToast() {}, choosePenalty: async () => api.choice,
  });
  return Object.assign(api, { theft: sandbox.TownTheft, inventory, storage, packClothing, gear, favor, offences, jail });
}

(async () => {
  { // Unseen thefts raise no bounty but still cannot be sold; used-up goods drop off the books.
    const g = load({ seen: false });
    g.inventory.garlink = 3;
    assert.strictEqual(g.theft.recordTheft([{ key: 'garlink', qty: 2, price: 10 }], ['furunji_funji']).witnessed, false);
    assert.strictEqual(g.theft.hasBounty(), false);
    assert.strictEqual(g.theft.sellableCount('garlink'), 1);
    g.inventory.garlink = 0; g.storage.garlink = 1; // One went to farm storage, the rest were eaten.
    assert.strictEqual(g.theft.stolenCount('garlink'), 1);
  }

  { // Fine: twice everything stolen still held, owner loses double, forgiving townsfolk a fifth.
    const g = load();
    const hat = { uid: 'a', cosmeticId: 'hat', label: 'Hat' };
    g.inventory.garlink = 2; g.packClothing.push(hat);
    g.theft.recordTheft([{ key: 'garlink', qty: 2, price: 50 }, { article: hat, price: 100 }], ['furunji_funji']);
    assert.ok(g.offences.theft.eligible('shop', {}), 'a witnessed theft is an arrestable offence');
    assert.strictEqual(g.theft.penalty().fine, 400);
    g.inventory.gold = 500;
    await g.theft.capture(() => true);
    assert.strictEqual(g.inventory.gold, 100);
    assert.strictEqual(g.inventory.garlink, 2, 'the goods are never taken back');
    assert.strictEqual(g.theft.sellableCount('garlink'), 2);
    assert.strictEqual(hat.stolen, undefined);
    assert.strictEqual(g.theft.hasBounty(), false);
    assert.strictEqual(g.favor.neighbor.favor, 80);
    assert.strictEqual(g.favor.furunji_funji.favor, 60);
    assert.strictEqual(g.favor.gorobi_ginju.favor, 96);
    for (const id of ['spouse', 'child', 'khazud']) assert.strictEqual(g.favor[id], undefined, id + ' keeps their favor');
  }

  { // Jail: days follow the fine, and serving launders the same way. Eating the evidence does not shrink the fine.
    const g = load();
    g.inventory.plan = 1;
    g.theft.recordTheft([{ key: 'plan', qty: 1, price: 500 }], []);
    g.inventory.plan = 0;
    assert.strictEqual(g.theft.penalty().fine, 1000);
    g.choice = 'jail';
    await g.theft.capture(() => true);
    assert.strictEqual(g.jail.length, 1);
    assert.strictEqual(g.jail[0].hours, 96);
    assert.strictEqual(g.theft.hasBounty(), false);
  }

  { // Black pack: selling and laundering both take the goods off the books and off the fine.
    const g = load();
    g.inventory.garlink = 2; g.inventory.gold = 100;
    g.theft.recordTheft([{ key: 'garlink', qty: 2, price: 40 }], ['furunji_funji']);
    assert.strictEqual(g.theft.fenceSell(g.theft.fenceRows()[0]), 20);
    assert.strictEqual(g.inventory.garlink, 1);
    assert.strictEqual(g.theft.penalty().fine, 80);
    assert.ok(g.theft.fenceLaunder(g.theft.fenceRows()[0]));
    assert.strictEqual(g.inventory.gold, 108);
    assert.strictEqual(g.theft.hasBounty(), false);
    assert.strictEqual(g.theft.sellableCount('garlink'), 1);
    let fences = 0;
    for (let i = 0; i < 3000; i++) if (g.theft.fenceMember('caravan_' + i, 3) >= 0) fences++;
    assert.ok(fences > 850 && fences < 1150, 'about a third of caravans carry the black pack: ' + fences);
  }

  { // The books survive a save and load.
    const g = load();
    g.inventory.garlink = 1;
    g.theft.recordTheft([{ key: 'garlink', qty: 1, price: 40 }], ['furunji_funji']);
    const saved = JSON.parse(JSON.stringify(g.theft.serialize()));
    const next = load();
    next.inventory.garlink = 1;
    next.theft.restore(saved);
    assert.strictEqual(next.theft.sellableCount('garlink'), 0);
    assert.strictEqual(next.theft.hasBounty(), true);
  }
  console.log('town theft: ok');
})().catch(error => { console.error(error); process.exit(1); });
