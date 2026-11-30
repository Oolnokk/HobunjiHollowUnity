#!/usr/bin/env node
'use strict';
const fs=require('node:fs'), assert=require('node:assert/strict');
const camps=fs.readFileSync('docs/js/bandit-camps.js','utf8');
const game=fs.readFileSync('docs/game.js','utf8');
assert(!camps.includes('function lootBanditTent'));
assert(!camps.includes('BANDIT_TENT_HOLD_S'));
assert(!game.includes("activeAction = 'bandit_tent_interact'"));
assert(camps.includes("rollLootPool('banditChest'"));
assert(camps.includes('obj.chestRevealed = true'));
assert(camps.includes('obj.chestOpened = true'));
assert(camps.includes('igniteTorchMelee') && camps.includes('igniteTorchSegment'));
assert(game.includes('BanditCamps?.chestObjectAt?.'));
console.log('torch-only tents and replacement chest contracts passed');
