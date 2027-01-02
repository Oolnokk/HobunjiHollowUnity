#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/inventory-character-effects.js', 'utf8');
const gearLayoutSource = fs.readFileSync('docs/js/inventory-gear-compact-effects.js', 'utf8');
const xControlSource = fs.readFileSync('docs/js/hud-x-control-polish.js', 'utf8');
const dodgeSource = fs.readFileSync('docs/js/combat/combat-blink-dodge.js', 'utf8');
const loaderSource = fs.readFileSync('docs/js/combat/combat-config-loader.js', 'utf8');

const windowStub = {};
const context = { window: windowStub, console };
vm.createContext(context);
vm.runInContext(source, context, { filename: 'inventory-character-effects.js' });

const api = windowStub.InventoryCharacterEffects;
assert(api, 'InventoryCharacterEffects exports its runtime API');
assert.equal(api.version, 2, 'character effects module includes the active HUD buff list');
assert.match(loaderSource, /inventory-character-effects\.js\?v=[A-Za-z0-9_.-]+/, 'combat bootstrap loads the character-effects module');
assert.match(loaderSource, /inventory-gear-compact-effects\.js\?v=[A-Za-z0-9_-]+/, 'combat bootstrap loads the three-panel Gear layout module revision');
assert.match(loaderSource, /hud-x-control-polish\.js\?v=[A-Za-z0-9_.-]+/, 'combat bootstrap loads shared X-control presentation after generic HUD icons');
assert.match(gearLayoutSource, /const VERSION = 2;/, 'Gear layout module exposes the three-panel layout revision');

// Gear workspace regression: the old four-across loadout is reflowed into a left summary rail,
// the owned gear collection is the wide middle panel, and the existing right info panel uses the space reclaimed by smaller gear tiles.
assert.match(
  gearLayoutSource,
  /slotPair\.append\(toolSlots, clothingSlots\);[\s\S]*?summary\.querySelector\('\.gear-flask-loadout'\);[\s\S]*?summary\.replaceChildren\(slotPair,\s*\.\.\.\(flaskLoadout\s*\?\s*\[flaskLoadout\]\s*:\s*\[\]\),\s*toolStats,\s*outfitStats\);/,
  'tool and clothing slots share one side-by-side container above optional Flask Loadout and stacked effect sections',
);
assert.match(
  gearLayoutSource,
  /#mpInventory\.inv-mode-gear \.inv-equip-section \{[\s\S]*?top:calc\(4 \* var\(--inv-row\)\) !important;[\s\S]*?width:calc\(36 \* var\(--inv-col\)\) !important;[\s\S]*?display:grid !important;/,
  'Gear workspace uses the freed Pack-only rows and becomes a two-column summary-plus-inventory workspace',
);
assert.match(
  gearLayoutSource,
  /#mpInventory\.inv-mode-gear \.gear-loadout-grid\.gear-summary-panel \{[\s\S]*?flex-direction:column !important;[\s\S]*?overflow-y:auto !important;/,
  'left summary rail stacks its sections and owns scrolling instead of clipping individual cards',
);
assert.match(
  gearLayoutSource,
  /#mpInventory\.inv-mode-gear \.gear-slot-pair \{[\s\S]*?grid-template-columns:repeat\(auto-fit,minmax\(min\(100%,var\(--gear-cell\)\),1fr\)\);/,
  'tool slots and clothing slots reflow at narrow widths at the top of the left rail',
);
assert.match(
  gearLayoutSource,
  /#mpInventory\.inv-mode-gear \.gear-summary-panel \.gear-tool-stats \.gear-stat-item \{[\s\S]*?flex:0 0 auto !important;[\s\S]*?overflow:visible !important;/,
  'Tool Effects cards grow from their real content instead of being height-compressed and clipped',
);
assert.match(
  gearLayoutSource,
  /#mpInventory\.inv-mode-gear \.gear-summary-panel \.gear-character-effects-card \.gear-effects-list \{[\s\S]*?grid-template-columns:repeat\(2,minmax\(0,1fr\)\) !important;[\s\S]*?overflow:visible !important;/,
  'Outfit Effects and Final Values retain the requested two-column lists without internal clipping',
);
assert.match(
  gearLayoutSource,
  /#mpInventory\.inv-mode-gear \.gear-owned-section\.gear-middle-inventory \{[\s\S]*?height:100% !important;[\s\S]*?overflow-y:auto !important;/,
  'owned tools and clothing fill the middle panel and scroll independently',
);
assert.match(
  gearLayoutSource,
  /#mpInventory\.inv-mode-gear \.inv-info \{[\s\S]*?left:calc\(38 \* var\(--inv-col\)\) !important;[\s\S]*?width:calc\(16 \* var\(--inv-col\)\) !important;/,
  'Gear item detail expands from 12 to 16 columns',
);
assert.match(
  gearLayoutSource,
  /function infoContentFits\(info\)[\s\S]*?scrollHeight > detail\.clientHeight[\s\S]*?function fitInfoPanel\(info\)[\s\S]*?for \(let i = 0; i < 9; i\+\+\)/,
  'narrow Gear item detail uses measured rendered overflow and binary-search fitting rather than internal scrolling',
);
assert.match(
  gearLayoutSource,
  /#mpInventory\.inv-mode-gear \.inv-info \.ii-desc \{[\s\S]*?overflow:hidden !important;[\s\S]*?#mpInventory\.inv-mode-gear \.inv-info \.ii-actions \{[\s\S]*?overflow:hidden !important;/,
  'description and action regions are explicitly non-scrolling in Gear mode',
);
assert.match(
  gearLayoutSource,
  /orientationchange[\s\S]*?scheduleFit|resize[\s\S]*?scheduleFit/,
  'portrait/landscape changes re-run the narrowed detail-panel fit',
);

// Generic semantic X glyphs are PNG-backed; their source pixels are black, so the shared control style must whiten them and center common controls.
assert.match(
  xControlSource,
  /\.generic-hud-icon\.generic-hud-icon-x \{[\s\S]*?filter:brightness\(0\) invert\(1\);/,
  'generic X icon art is forced white everywhere it is used',
);
assert.match(xControlSource, /#mpClose/, 'main menu close control receives shared X fitting');
assert.match(xControlSource, /\.ies-unequip/, 'gear unequip/unassign controls receive shared X fitting');
assert.match(
  xControlSource,
  /:has\(> \.generic-hud-icon-x\) \{[\s\S]*?display:inline-grid;[\s\S]*?place-items:center;[\s\S]*?padding:0 !important;/,
  'symbol-only X controls center the icon inside their own button box instead of using text padding',
);

const player = { maxHealth: 100, maxStamina: 80, maxFooting: 50, footing: 50 };
const snapshot = api.__test.composeSnapshot({
  clothing: {
    armorStats: () => ({
      weightUnits: 6,
      damageTakenMul: 0.85,
      footingTakenMul: 0.8,
      dodgeEfficacy: 0.85,
      combatMoveMul: 0.9,
    }),
  },
  skill: {
    attackMultiplier: () => 1.1,
    damageTakenMultiplier: () => 0.9,
  },
  perks: {
    rank: (tree, id) => tree === 'combat' && id === 'increaseFootingResistance' ? 2 : 0,
    combatDamageMultiplier: () => 1.08,
  },
  alchemy: {
    getOutgoingDamageMultiplier: () => 1.2,
    getMovementSpeedMultiplier: () => 1.2,
    getFootingDamageMultiplier: () => 1.5,
    getStaminaSpendMultiplier: () => 0.75,
    getStaminaRegenMultiplier: () => 1.25,
    getHealthRegenMultiplier: () => 1.4,
    getIncomingDamageAfflictionMultiplier: () => 0.7,
    getPositiveFavorMultiplier: () => 1.3,
    getPerceptionMultiplier: () => 1.15,
  },
  cooking: {
    getSpeedMultiplier: () => 1.1,
    getStaminaRegenMultiplier: () => 1.2,
  },
  combat: {
    deps: { player },
    getMovementSpeedMul: () => 0.9,
  },
  resources: {
    getExhaustionSpeed: () => 0.75,
    getEffectiveMax: (_entity, key) => ({ health: 124, stamina: 96, footing: 65 })[key],
  },
  player,
});

assert.equal(snapshot.outfit.weightUnits, 6, 'outfit summary reports the shared total equipped weight');
assert(Math.abs(snapshot.final.damageDealtMul - 1.4256) < 1e-12, 'final outgoing damage composes stats, universal perks, and buffs');
assert(Math.abs(snapshot.final.damageTakenMul - 0.765) < 1e-12, 'final incoming damage composes food/stat mitigation with outfit defense');
assert(Math.abs(snapshot.final.footingTakenMul - 0.672) < 1e-12, 'final Footing damage composes outfit resistance with the perk-owned reduction');
assert(Math.abs(snapshot.final.moveSpeedMul - 1.188) < 1e-12, 'final movement composes food, buff, and Combat-owned movement multipliers');
// The native Combat movement hook includes Well Rested already. Never multiply it twice.
windowStub.TemplePrayerRestBlessings = {movementSpeedMultiplier:()=>1.08};
windowStub.RangedWeapons = {movementSpeedMultiplier:()=>.75};
windowStub.FestivalSystem = {blessingMultiplier:key=>key==='speed'?1.2:1};
windowStub.PlayerCrouch = {speedMultiplier:()=>.5};
const currentMovement = api.__test.composeSnapshot({
  player:{...player,footing:25}, combat:{deps:{player},getMovementSpeedMul:()=>1.08},
});
assert(Math.abs(currentMovement.final.moveSpeedMul - 1.08*.775*.75*1.2*.5)<1e-12,'movement mirrors native status, Footing, festival and crouch factors without doubling rest');
assert.match(fs.readFileSync('docs/game.js','utf8'),/FOOTING_SPEED_MUL_MIN = 0\.55;[\s\S]*?FOOTING_SPEED_MUL_MIN \+ \(1 - FOOTING_SPEED_MUL_MIN\) \* frac/,'native Footing pace matches the UI formula');
for (const key of ['TemplePrayerRestBlessings','RangedWeapons','FestivalSystem','PlayerCrouch']) delete windowStub[key];
assert.equal(snapshot.final.attackSpeedMul, 0.75, 'attack speed uses ResourceSystem exhaustion timing when a player exists');
assert.equal(snapshot.final.staminaRegenMul, 1.5, 'Stamina regen composes Cooking and Alchemy recovery multipliers');
assert.equal(snapshot.final.maxHealth, 124, 'stable effective resource maxima stay literal');
assert.equal(snapshot.final.maxStamina, 96, 'stable effective Stamina maximum stays literal');
assert.equal(snapshot.final.maxFooting, 65, 'stable effective Footing maximum stays literal');
assert.equal(snapshot.final.dodgeIframeMs, 323, 'outfit efficacy converts the base 380 ms iframe window to a literal final value');
assert.equal(snapshot.final.dodgeDurationMs, 187, 'outfit efficacy converts the base 220 ms dodge window to a literal final value');

assert.match(dodgeSource, /380 ms invulnerability window/, 'UI iframe baseline remains tied to the ordinary player dodge contract');
assert.match(dodgeSource, /BASE_DODGE_SOMERSAULT_DUR_S = 0\.22/, 'UI dodge-duration baseline remains tied to the ordinary player dodge presentation contract');
assert.deepEqual({ ...api.__test.BASE_DODGE_PROFILE }, { durationS: 0.22, iframeMs: 380 }, 'module exposes its dodge timing baseline for regression tests');


assert.ok(source.includes('panel.replaceChildren(buffsCard, trinketCard, outfitCard, finalCard)'), 'active buffs lead the Character Effects stack');
assert.ok(source.includes('gear-active-buff-icon'), 'active effects show the original icon beside the explanation');
assert.ok(source.includes('entry.description || entry.desc'), 'active effects show descriptions in the menu, not just hover titles');
assert.equal(api.__test.formatBuffDuration({ sourceId: 'temple-prayer-rest', remainingS: 86400 }), '1d game');
assert.equal(api.__test.formatBuffDuration({ sourceId: 'alchemy', remainingS: 90 }), '1m 30s real');
assert.equal(api.__test.formatBuffDuration({ sourceId: 'rangedImpact', timeBasis: 'real', remainingS: 2.2 }), '3s real', 'ranged impacts use real milliseconds and cannot be labeled as game time');
assert.equal(api.__test.formatBuffDuration({ sourceId: 'festivals', timeBasis: 'day', remainingS: 336 }), '336d game', 'ancestor offerings carry days, not seconds');
assert.equal(api.__test.formatBuffDuration({ timeBasis: 'conditional', remainingLabel: 'While nearby', remainingS: 1 }), 'While nearby');
assert.equal(api.__test.formatBuffDuration({ sourceId: 'harlyao-terror', remainingS: 1 }), 'While nearby');
assert.equal(api.__test.formatBuffDuration({ sourceId: 'festivals', key: 'ancestor-blessing', remainingS: 7 }), '7d game');

const makeBuffElement = tagName => ({
  tagName, children: [], className: '', textContent: '', parent: null,
  append(...items) { items.forEach(item => this.appendChild(item)); },
  appendChild(item) { this.children.push(item); item.parent = this; },
  remove() { const siblings = this.parent?.children; if (siblings) siblings.splice(siblings.indexOf(this), 1); },
  get lastElementChild() { return this.children.at(-1) || null; },
}); // Minimal DOM harness exercises the actual menu renderer without a browser or console.
context.document = { createElement: makeBuffElement };
const buffList = makeBuffElement('div');
const buffEntries = [
  { sourceId: 'temple-prayer-rest', domId: 'temple:rested', label: 'Rested', icon: '💤', kind: 'boon',
    sourceLabel: 'Sleep or seated Wait', remainingS: 10800, description: 'Prevents fatigue yawns.' },
  { sourceId: 'temple-prayer-rest', domId: 'temple:well-rested', label: 'Well Rested', icon: '🛏️', kind: 'boon',
    sourceLabel: 'Sleep', remainingS: 86400, description: '+8% movement speed and +30% Stamina recovery.' },
]; // Two distinct rest tiers must be identifiable without a hover or HUD lookup.
api.__test.renderActiveBuffs(buffList, buffEntries);
assert.equal(buffList.children.length, 2);
assert.equal(buffList.children[0].children[0].textContent, '💤');
assert.equal(buffList.children[0].children[1].children[0].children[0].textContent, 'Rested');
assert.equal(buffList.children[1].children[0].textContent, '🛏️');
assert.equal(buffList.children[1].children[1].children[1].textContent, '+8% movement speed and +30% Stamina recovery.');
assert.equal(buffList.children[1].children[1].children[0].children[1].textContent, '1d game');
const firstBuffNode = buffList.children[0]; // Verifies the one-second countdown refresh reuses visible rows without rebuilding the Gear layout.
api.__test.renderActiveBuffs(buffList, [{ ...buffEntries[0], remainingS: 3600 }]);
assert.equal(buffList.children.length, 1, 'expired/removed effects disappear from the menu');
assert.strictEqual(buffList.children[0], firstBuffNode, 'unchanged buff rows reuse the same DOM');
assert.equal(buffList.children[0].children[1].children[0].children[1].textContent, '1h game');
api.__test.renderActiveBuffs(buffList, []);
assert.equal(buffList.children[0].children[1].children[0].children[0].textContent, 'No active buffs or debuffs');

assert.match(source, /renderRows\(ui\.trinketCard/, 'trinket summary rows refresh when the Gear panel refreshes');
assert.match(source, /trinketHeading\.textContent !== headingText/, 'stable Attunement heading must not trigger redundant mutation/layout work');
assert.match(source, /row\.classList\.contains\(tone\) !== active/, 'the 1 Hz effect refresh must not rewrite unchanged bonus/drawback classes');
const noTrinkets = api.__test.composeTrinketEffects({ equippedEntries: () => [], capacity: () => 8 }); // Empty Gear must show a readable state without affecting the other cards.
assert.equal(noTrinkets.equipped, 0);
assert.equal(noTrinkets.rows[0].label, 'No trinkets equipped');

const equippedTrinkets = [
  { id: 'naoung1', def: { displayName: 'Nao', attunementCost: 3, effects: { stats: { maxHealth: 1.25, healthRegenInCombat: 2.5 } } } },
  { id: 'naoung2', def: { displayName: 'Nao', attunementCost: 3, effects: { stats: { maxHealth: 1.25 } } } },
  { id: 'bloodrush', def: { displayName: 'Bloodrush', attunementCost: 2, effects: { stats: { attackSpeed: 1.35, attackStaminaCost: 1.35 }, perkRanks: { increaseAoe: 2 }, companion: { damage: 1.3, affliction: 1.4 } } } },
]; // Duplicate stats and perk ranks add, and companion channels stay independent.
const equippedSummary = api.__test.composeTrinketEffects(
  { equippedEntries: () => equippedTrinkets, capacity: () => 8 },
  { TREES: { combat: [{ id: 'increaseAoe', name: 'Increase AoE' }] } },
);
const effectsByLabel = Object.fromEntries(equippedSummary.rows.map(row => [row.label, row])); // Compare exact UI strings rather than merely testing internal multipliers.
assert.equal(equippedSummary.used, 8, 'Trinket heading reflects combined Attunement');
assert.equal(effectsByLabel['Max Health'].value, '+50%', 'two +25% trinkets add');
assert.equal(effectsByLabel['Health regen (combat)'].value, '+150%', 'combat-only regeneration is not mislabeled as universal recovery');
assert.equal(effectsByLabel['Weapon attack speed'].value, '+35%', 'conditional Bloodrush modifier is included');
assert.equal(effectsByLabel['Attack Stamina cost'].value, '+35%', 'drawbacks appear alongside benefits');
assert.equal(effectsByLabel['Attack Stamina cost'].tone, 'penalty', 'increased attack costs are marked as penalties');
assert.equal(effectsByLabel['Perk: Increase AoE'].value, '+2 ranks', 'combat perk bonuses are summarized independently');
assert.equal(effectsByLabel['Companion Health damage'].value, '+30%', 'companions are summarized independently');
assert.equal(effectsByLabel['Companion affliction buildup'].value, '+40%');
assert.equal(effectsByLabel['Companion Footing damage'], undefined, 'missing channels are not invented');
const companionStack = api.__test.composeTrinketEffects({equippedEntries:()=>[equippedTrinkets[2],equippedTrinkets[2]]});
assert.equal(companionStack.rows.find(row=>row.label==='Companion Health damage').value,'+60%','duplicate companion trinkets add');
assert.equal(companionStack.rows.find(row=>row.label==='Companion affliction buildup').value,'+80%');

const stackedTradeoffs = api.__test.composeTrinketEffects({
  equippedEntries: () => [
    { def: { attunementCost: 1, effects: { stats: { knockbackDistance: 0.7, maxHealth: 1.25, killStaminaRestore: 1.4 } } } },
    { def: { attunementCost: 1, effects: { stats: { knockbackDistance: 0.4, maxHealth: 0.8, incomingHealthDamage: 1.3 } } } },
    { def: { attunementCost: 1, effects: { perkRanks: { increaseAoe: 2 }, stats: { attackSpeed: 1.35 } } } },
    { def: { attunementCost: 1, effects: { perkRanks: { increaseAoe: 3 }, stats: { attackSpeed: 1.35 } } } },
  ],
  capacity: () => 8,
});
const tradeoffs = Object.fromEntries(stackedTradeoffs.rows.map(row => [row.label, row])); // Ensures user-facing stacking remains legible under two simultaneous tradeoff trinkets.
assert.equal(tradeoffs['Knockback received'].value, '-90%');
assert.equal(tradeoffs['Knockback received'].tone, 'bonus', 'less knockback is beneficial');
assert.equal(tradeoffs['Max Health'].value, '+5%', 'positive and negative equipment deltas offset additively');
assert.equal(tradeoffs['Max Health'].tone, 'bonus');
assert.equal(tradeoffs['Health damage taken'].tone, 'penalty', 'more incoming Health damage is a drawback');
assert.equal(tradeoffs['Stamina restored on kill'].value, '+40% max / kill', 'kill refund is never mislabeled as passive regen');
assert.equal(tradeoffs['Weapon attack speed'].value, '+70%', 'two Bloodrush-style buffs add');
assert.equal(tradeoffs['Perk: increase Aoe'].value, '+5 ranks', 'perk ranks stack even without a named perk tree');

console.log('Inventory character effects tests passed');