#!/usr/bin/env node
'use strict';
// Cutscene and remote-player bodies are built as NPC records; the articles they carry in
// wornClothingItems must reach the portrait builder intact, or patterns vanish.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ctx = { window: {}, console, setInterval, clearInterval };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'docs/js/npc-wardrobe.js'), 'utf8'), ctx);

const item = { uid: 'u1', slot: 'overwear', cosmeticId: 'rugged_poncho', weaving: { pattern: { id: 'p' } } };
const rec = { id: '__cutscene_player_standin', equippedCosmetics: ['rugged_poncho'], wornClothingItems: [item] };
const items = ctx.window.NpcWardrobe.wornClothingItemsForRecord(rec, true);
assert.equal(JSON.stringify(items), JSON.stringify([item]));
items[0].weaving.pattern.id = 'changed';
assert.equal(item.weaving.pattern.id, 'p', 'render copy never mutates the saved gear');
console.log('player stand-in worn clothing: ok');
