#!/usr/bin/env node
'use strict';

// Regression coverage for the Skyrim-style on-screen resource HUD.
// Run with: node scripts/test-player-vitals-hud.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function element(id) {
  const classes = new Set();
  const attributes = {};
  return {
    id, children: [], textContent: '', style: {}, hidden: true, title: '',
    classList: {
      add(...items) { for (const item of items) classes.add(item); },
      toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); },
      contains(name) { return classes.has(name); },
    },
    append(...children) { this.children.push(...children); },
    querySelectorAll(selector) { // Only the 'svg' descendants query used by the animation toggle.
      const found = [];
      const walk = node => { for (const child of node.children || []) { if (selector === 'svg' && child.id === 'svg') found.push(child); walk(child); } };
      walk(this);
      return found;
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    pauseAnimations() { this.animationsPaused = true; },
    unpauseAnimations() { this.animationsPaused = false; },
    appendChild(child) { this.children.push(child); return child; },
    replaceChildren(...children) { this.children = children; },
    setAttribute(name, value) { attributes[name] = String(value); this[name] = String(value); },
    getAttribute(name) { return attributes[name] ?? null; },
  };
}

const elements = new Map(); // Provides the exact HUD ids expected by the game's HTML.
elements.set('vitalsBar', element('vitalsBar'));
for (const resource of ['Health', 'Stamina', 'Footing']) {
  for (const part of ['Row', 'Fill', 'Segments', 'Normal', 'Cap']) {
    const id = 'vb' + resource + part; // Matches the existing in-game #vb<resource><part> naming pattern.
    elements.set(id, element(id));
  }
}
elements.set('targetVitalsBar', element('targetVitalsBar'));
elements.set('tvbTargetName', element('tvbTargetName'));
const debuffStrip = element('tvbTargetDebuffs'); // Minimal DOM for the shared status renderer.
debuffStrip.innerHTML = '';
elements.set('tvbTargetDebuffs', debuffStrip);
for (const resource of ['Health', 'Stamina', 'Footing']) {
  for (const part of ['Row', 'Fill', 'Segments', 'Normal', 'Cap']) {
    const id = 'tvb' + resource + part;
    elements.set(id, element(id));
  }
}
let hudNow = 0; // Drives the target renderer's presentation-only rate limit.
const storage = new Map(); // Stands in for localStorage so the preferences can be toggled and re-read.
const context = {
  console,
  localStorage: { getItem: key => (storage.has(key) ? storage.get(key) : null), setItem: (key, value) => storage.set(key, String(value)) },
  performance: { now: () => hudNow },
  document: {
    getElementById: id => elements.get(id) || null,
    createElement: tag => element(tag),
    createElementNS: (_namespace, tag) => element(tag),
  },
};
context.window = context;
context.globalThis = context;
vm.createContext(context);
// The actual config is loaded in <head> and its optional town-geometry DOM hooks
// must not run in this intentionally Three.js-free HUD unit test.
const hudDocument = context.document; // Restored after config initialization for the HUD renderer.
delete context.document;
vm.runInContext(fs.readFileSync('docs/config/config.js', 'utf8'), context, { filename: 'docs/config/config.js' });
context.document = hudDocument;
for (const path of ['docs/js/combat/resource-system.js', 'docs/js/effect-buff-bar.js', 'docs/js/player-vitals.js']) {
  vm.runInContext(fs.readFileSync(path, 'utf8'), context, { filename: path });
}

const player = {
  health: 100, maxHealth: 100, stamina: 100, maxStamina: 100,
  footing: 100, maxFooting: 100,
  exhaustion: { active: false, blackStamina: 100 },
  afflictions: {},
}; // The local player injected into PlayerVitals and used by ResourceSystem capacity logic.
let lockedEnemy = null; // Represents the actual combat lock, never the availability preview.
context.Combat = { deps: { player, findAutoTarget: () => { throw new Error('HUD must not initiate target acquisition'); } } };
context.ResourceSystem.initEntity(player);
context.PlayerVitals.init({ player });
const refresh = () => { // Simulate the two existing game owners without ticking time.
  context.PlayerVitals.refreshVitalsHud();
  context.PlayerVitals.refreshTargetVitalsHud(lockedEnemy);
};
const shown = id => elements.get(id).classList.contains('is-active'); // Checks per-resource HUD visibility.
const bar = id => elements.get('vb' + id + 'Fill'); // Reads displayed width from the actual row fill.
const capPieces = cap => cap.children.filter(child => child.className === 'vb-cap-piece'); // The lost-capacity cap holds one piece per capacity reducer.
const pieceLabel = piece => piece.children.find(child => child.className === 'vb-name')?.textContent;

refresh();
assert.equal(shown('vitalsBar'), false, 'at full and unafflicted the entire HUD is hidden');
player.health = 49;
refresh();
assert.equal(shown('vitalsBar'), true);
assert.equal(shown('vbHealthRow'), true, 'damaged Health is visible');
assert.equal(shown('vbStaminaRow'), false, 'full Stamina stays hidden when Health is damaged');
assert.equal(shown('vbFootingRow'), false, 'full Footing stays hidden');
assert.equal(bar('Health').style.width, '49%');
assert.equal(elements.get('vbHealthNormal').children.length, 1, 'ordinary fill receives its own straight-outlined span');
assert.equal(elements.get('vbHealthNormal').children[0].style.width, '49.0%', 'ordinary span follows current Health');

player.health = 100;
player.afflictions.bleedingHealth = 40;
player.afflictions.bruisedHealth = 20;
refresh();
assert.equal(shown('vbHealthRow'), true, 'a full but afflicted resource is visible');
assert.equal(elements.get('vbHealthSegments').children.length, 1, 'priority clips the lower-priority overlapping affliction');
assert.equal(elements.get('vbHealthSegments').children[0].style.color,
  context.HOBUNJI_CONFIG.resourceRings.afflictionColors.bleedingHealth, 'drips inherit the shared resource-ring palette');
assert.equal(elements.get('vbHealthSegments').children[0].style.backgroundColor, 'transparent', 'deforming liquid bottom owns the entire outline');
assert.equal(elements.get('vbHealthSegments').children[0].children[0].id, 'svg', 'dripping bands have live SVG bottom edges');
const dripMotion = elements.get('vbHealthSegments').children[0].children[0].children[1].children[0];
assert.equal(dripMotion.id, 'animate', 'SVG morphs the bottom edge instead of overlaying it');
assert.equal(dripMotion.getAttribute('attributeName'), 'd');
assert.equal(dripMotion.getAttribute('repeatCount'), 'indefinite');
assert.equal(elements.get('vbHealthNormal').children.length, 1, 'underlying ordinary fill is separated from the affliction');
assert.equal(elements.get('vbHealthNormal').children[0].style.width, '60.0%', 'ordinary top and bottom borders stop before the bleeding interval');
const bleedingSpan = elements.get('vbHealthSegments').children[0];
assert(bleedingSpan.className.includes('vb-effect-drip'), 'bleeding shows falling drops');
// Affliction presentation preferences: names ON and animations OFF by default.
const vitalsBar = elements.get('vitalsBar');
assert.equal(vitalsBar.classList.contains('vb-fx-names'), true, 'affliction names are on by default');
assert.equal(vitalsBar.classList.contains('vb-fx-animated'), false, 'affliction animations are off by default');
const nameLabel = bleedingSpan.children.find(child => child.className === 'vb-name');
assert.ok(nameLabel, 'each affliction segment carries a name label');
assert.equal(context.ResourceSystem.AFFLICTIONS.bleedingHealth.name, 'Bleeding Health', 'fixture: the full affliction name carries the resource word');
assert.equal(nameLabel.textContent, 'Bleeding', 'the label drops the resource word the bar already implies');
assert.equal(bleedingSpan.title, 'Bleeding Health', 'the hover title keeps the full name');
assert.equal(bleedingSpan.children.filter(child => child.className === 'vb-name').length, 1, 'one label per segment');
const bleedingSvg = bleedingSpan.children[0];
// The black outline of a shaped segment is repeated in a second SVG layered after (above) the label.
const labelIndex = bleedingSpan.children.indexOf(nameLabel);
const outlineSvg = bleedingSpan.children.find(child => child.id === 'svg' && child !== bleedingSvg);
assert.ok(outlineSvg, 'a shaped segment gets an outline overlay SVG');
assert.ok(bleedingSpan.children.indexOf(outlineSvg) > labelIndex, 'the outline overlay is after the label so it paints over the text');
assert.equal(outlineSvg.classList.contains('vb-outline-svg'), true, 'the overlay carries the class style.css layers above the label');
const strokePath = outlineSvg.children.find(child => child.id === 'path');
assert.equal(strokePath.getAttribute('fill'), 'none', 'the overlay path is stroke only, so the coloured shape stays under the text');
assert.equal(strokePath.getAttribute('stroke'), '#000');
assert.equal(strokePath.getAttribute('d'), bleedingSvg.children[1].getAttribute('d'), 'the overlay traces the same shape');
assert.equal(strokePath.children[0].id, 'animate', 'the drip morph is copied so the outline follows the animated shape');
assert.equal(outlineSvg.children.length, 1, 'the overlay is just the stroke: the black backing stays under the label so names stay legible on pinched shapes');
assert.equal(bleedingSpan.children.filter(child => child.id === 'svg').length, 2, 'one shape SVG and one outline overlay');
assert.equal(bleedingSvg.animationsPaused, true, 'SMIL drip morph is paused while animations are off');
context.PlayerVitals.setAnimationsEnabled(true);
assert.equal(vitalsBar.classList.contains('vb-fx-animated'), true, 'enabling animations sets the class');
assert.equal(bleedingSvg.animationsPaused, false, 'enabling animations resumes the SMIL morphs');
assert.equal(context.PlayerVitals.animationsEnabled(), true, 'the animation preference persists');
context.PlayerVitals.setNamesEnabled(false);
assert.equal(vitalsBar.classList.contains('vb-fx-names'), false, 'disabling names clears the class');
context.PlayerVitals.setNamesEnabled(true);
context.PlayerVitals.setAnimationsEnabled(false);
assert.equal(bleedingSvg.animationsPaused, true, 'disabling animations pauses the morphs again');
refresh();
assert.equal(bleedingSpan.children.filter(child => child.className === 'vb-name').length, 1, 'refresh does not duplicate the label');
assert.equal(bleedingSpan.children.filter(child => child.id === 'svg').length, 2, 'refresh does not duplicate the outline overlay');
player.afflictions.bleedingHealth = 38;
refresh();
assert.equal(elements.get('vbHealthSegments').children[0], bleedingSpan, 'CSS animations survive frequent affliction-value updates');
player.afflictions.bleedingHealth = 0;
refresh();
assert.equal(elements.get('vbHealthSegments').children.length, 1, 'lower-priority affliction becomes visible after strong one clears');
const bruisedSpan = elements.get('vbHealthSegments').children[0];
assert(bruisedSpan.className.includes('vb-effect-brittle'), 'bruising gets a real jagged path');
assert.equal(bruisedSpan.style.backgroundColor, 'transparent', 'rectangular band replaced by actual silhouette');
assert.equal(bruisedSpan.children[0].id, 'svg', 'inline SVG renders the bar mesh');
const bruisePath = bruisedSpan.children[0].children[1].getAttribute('d');
assert(bruisePath.includes('L') && bruisePath.includes('Z'), 'closed jagged outline path');
const topInset = [...bruisePath.matchAll(/L [\d.]+ ([\d.]+)/g)].map(match => +match[1]);
assert(topInset.some(y => y >= 5 && y <= 8), 'inward cuts are halved to 12.5-20% of path height');
player.afflictions.bruisedHealth = 17;
refresh();
assert.equal(elements.get('vbHealthSegments').children[0], bruisedSpan, 'jagged mesh remains stable across frames');
assert.equal(bruisedSpan.children[0].children[1].getAttribute('d'), bruisePath, 'vertices do not reroll as the segment shrinks');
player.afflictions.bruisedHealth = 0;

// Labels on the other two bars drop their resource word too ("Frostbitten Stamina" -> "Frostbitten", "Resolute Footing" -> "Resolute").
player.afflictions.frostbittenStamina = 15; player.afflictions.resoluteFooting = 15; player.stamina = 80; player.footing = 80;
refresh();
const labelOf = id => elements.get(id).children.map(segment => segment.children.find(child => child.className === 'vb-name')?.textContent);
assert.deepEqual(labelOf('vbStaminaSegments'), ['Frostbitten'], 'Stamina bar label has no "Stamina"');
assert.deepEqual(labelOf('vbFootingSegments'), ['Resolute'], 'Footing bar label has no "Footing"');
player.afflictions.frostbittenStamina = 0; player.afflictions.resoluteFooting = 0; player.stamina = 100; player.footing = 100;
refresh();

player.afflictions.congealedHealth = 30;
player.health = 70;
refresh();
assert.equal(elements.get('vbHealthCap').hidden, false, 'lost effective maximum receives a distinct hatched region');
assert.equal(elements.get('vbHealthCap').style.left, '70.0%');
const congealedCap = elements.get('vbHealthCap');
assert.equal(congealedCap.classList.contains('is-withered'), true, 'capacity damage creates a starved outline');
assert.equal(capPieces(congealedCap).length, 1, 'one capacity reducer, one cap piece');
const congealedPiece = capPieces(congealedCap)[0];
assert.equal(congealedPiece.children[0].id, 'svg', 'a cap piece draws with a real SVG');
const congealedShape = congealedPiece.children[0].children[1].getAttribute('d');
assert(congealedShape.includes(' C ') && congealedShape.includes(' L '), 'cap is a smooth spline with a flat central section');
assert.equal(congealedPiece.children[0].children[1].getAttribute('fill'), context.HOBUNJI_CONFIG.resourceRings.afflictionColors.congealedHealth, 'withered cap retains its affliction color');
// The right-anchored lost-capacity cap is labelled too, with the same outline layered over its text.
const capLabel = congealedPiece.children.find(child => child.className === 'vb-name');
assert.ok(capLabel, 'the lost-capacity cap carries a name label');
assert.equal(capLabel.textContent, 'Congealed', 'the cap prints the reducing affliction without the resource word');
const capOutline = congealedPiece.children.find(child => child.id === 'svg' && child.classList.contains('vb-outline-svg'));
assert.ok(capOutline, 'the cap gets an outline overlay');
assert.ok(congealedPiece.children.indexOf(capOutline) > congealedPiece.children.indexOf(capLabel), 'the cap outline is after its label so it paints over the text');
refresh();
assert.equal(capPieces(congealedCap)[0], congealedPiece, 'refresh keeps the same cap piece');
assert.equal(congealedPiece.children.filter(child => child.className === 'vb-name').length, 1, 'refresh does not duplicate the piece label');
assert.equal(congealedPiece.children.filter(child => child.classList.contains('vb-outline-svg')).length, 1, 'refresh does not duplicate the piece outline');
assert.equal(congealedPiece.style.width, '100.0%', 'a single reducer fills the whole cap');
player.afflictions.congealedHealth = 0;
player.health = 100;

player.stamina = 0;
player.exhaustion.active = true;
player.exhaustion.blackStamina = 57;
refresh();
assert.equal(shown('vbStaminaRow'), true, 'exhaustion is never homeostatic');
assert.equal(bar('Stamina').style.width, '57%', 'exhaustion displays black-Stamina recovery rather than normal Stamina');
assert.equal(elements.get('vbStaminaRow').title, 'Stamina: Exhausted 57%');
assert.equal(elements.get('vbStaminaSegments').children.length, 0, 'exhausted bands do not show ordinary affliction colors');
player.exhaustion.active = false;
player.stamina = 100;

player.footing = 75;
refresh();
assert.equal(shown('vbFootingRow'), true);
assert.equal(shown('vbHealthRow'), false);
player.footing = 100;
refresh();
assert.equal(shown('vitalsBar'), false, 'HUD disappears again on full unafflicted recovery');

// A temporary Stamina-capacity buff should expose unfilled capacity even at the old maximum.
context.AlchemySystem = { getMaxStaminaMultiplier: () => 1.25 }; // Simulates Endurance against the live getEffectiveMax multiplier API.
refresh();
assert.equal(shown('vbStaminaRow'), true, 'a buffed maximum reveals the unfilled portion of Stamina');
assert.equal(bar('Stamina').style.width, '80%', 'buffed capacity denominator is respected');

// When the buffed pool has recovered past its authored maximum, currentBack
// afflictions must follow the live current edge instead of leaving normal fill
// stranded on both sides of the afflicted segment.
player.stamina = 120;
player.afflictions.furiousStamina = 26;
refresh();
const buffedFurious = elements.get('vbStaminaSegments').children.find(span => span.title === 'Furious Stamina'); // The currentBack segment under test.
assert.equal(buffedFurious.style.left, '75.2%', 'Furious Stamina is rebased to the recovered current edge');
assert.equal(buffedFurious.style.width, '20.8%', 'Furious Stamina retains its full point width on the expanded scale');
const buffedNormal = elements.get('vbStaminaNormal').children; // Ordinary fill should end where Furious Stamina begins.
assert.equal(buffedNormal.length, 1, 'ordinary Stamina is not split onto both sides of Furious Stamina');
assert.equal(buffedNormal[0].style.width, '75.2%', 'ordinary Stamina ends at the rebased affliction start');
player.afflictions.furiousStamina = 0;
player.stamina = 100;
context.AlchemySystem = null;
refresh();
assert.equal(shown('vbStaminaRow'), false, 'the Stamina bar disappears when the bonus ends');

player.afflictions.windedStamina = 25;
player.stamina = 75;
refresh();
assert.equal(elements.get('vbStaminaCap').classList.contains('is-withered'), true, 'winded Stamina shows withered capacity');
// A capacity reducer is drawn once, as the right-anchored cap: no second, left-anchored band for the same amount.
assert.equal(elements.get('vbStaminaSegments').children.some(span => span.title === 'Winded Stamina'), false, 'Winded Stamina has no left-anchored band');
assert.equal(pieceLabel(capPieces(elements.get('vbStaminaCap'))[0]), 'Winded', 'the cap is the one place Winded is drawn and named');
assert.equal(capPieces(elements.get('vbStaminaCap'))[0].children[0].children[1].getAttribute('d'), congealedShape, 'the Stamina cap piece uses the same starved spline');
// Several reducers on one bar split the cap: one piece each, in its own colour and width, strongest at the far right.
player.afflictions.congealedHealth = 20; player.afflictions.rentHealth = 10; player.health = 60;
refresh();
const multiCap = elements.get('vbHealthCap');
assert.equal(elements.get('vbHealthSegments').children.some(span => /Congealed|Rent/.test(span.title)), false, 'no reducer gets a left band on the Health bar either');
const multiPieces = capPieces(multiCap);
assert.equal(multiPieces.length, 2, 'two reducers, two cap pieces');
assert.deepEqual(multiPieces.map(pieceLabel), ['Congealed', 'Rent'], 'weakest (Congealed, priority 50) leftmost, strongest (Rent, 57) at the far right');
assert.deepEqual(multiPieces.map(piece => piece.style.left), ['0.0%', '66.7%'], 'pieces tile the cap from its left edge');
assert.deepEqual(multiPieces.map(piece => piece.style.width), ['66.7%', '33.3%'], 'piece widths follow each reducer\'s amount (20 : 10)');
const pieceFills = multiPieces.map(piece => piece.children[0].children[1].getAttribute('fill'));
assert.equal(pieceFills[0], context.HOBUNJI_CONFIG.resourceRings.afflictionColors.congealedHealth, 'each piece keeps its own affliction colour');
assert.equal(pieceFills[1], context.HOBUNJI_CONFIG.resourceRings.afflictionColors.rentHealth);
assert.notEqual(pieceFills[0], pieceFills[1], 'the two reducers are told apart by colour');
for (const piece of multiPieces) {
  assert.equal(piece.children.filter(child => child.className === 'vb-name').length, 1, 'one label per piece');
  assert.ok(piece.children.findIndex(child => child.classList.contains('vb-outline-svg')) > piece.children.findIndex(child => child.className === 'vb-name'), 'each piece outlines over its own text');
}
player.afflictions.congealedHealth = 10; refresh(); // The same pieces just resize when an amount changes.
assert.deepEqual(capPieces(multiCap), multiPieces, 'pieces persist across amount changes');
assert.deepEqual(capPieces(multiCap).map(piece => piece.style.width), ['50.0%', '50.0%'], 'and resize to the new 10 : 10 split');
player.afflictions.rentHealth = 0; refresh(); // A reducer clearing removes only its piece.
assert.deepEqual(capPieces(multiCap).map(pieceLabel), ['Congealed'], 'a cleared reducer loses its piece');
assert.equal(capPieces(multiCap)[0], multiPieces[0], 'the surviving piece is reused');
player.afflictions.congealedHealth = 0; player.afflictions.rentHealth = 0; player.health = 90; // Still shown (damaged Health), but no reducer left.
refresh();
assert.equal(multiCap.children.length, 0, 'with no reducers left the cap holds no pieces');
player.health = 100;
player.afflictions.windedStamina = 0;
player.stamina = 100;
player.afflictions.poisonedHealth = 20;
player.health = 90;
refresh();
assert(elements.get('vbHealthSegments').children[0].className.includes('vb-effect-brittle'), 'poison uses the vulnerability silhouette');
player.afflictions.poisonedHealth = 0;
player.health = 100;
player.afflictions.infectedStamina = 15;
player.stamina = 85;
refresh();
assert(elements.get('vbStaminaSegments').children[0].className.includes('vb-effect-brittle'), 'infected Stamina warns of conditional damage');
player.afflictions.infectedStamina = 0;
player.stamina = 100;
player.afflictions.shamblingFooting = 30;
refresh();
assert.equal(shown('vbFootingRow'), true, 'Footing afflictions also reveal their bar at full displayed points');
assert.equal(elements.get('vbFootingSegments').children.length, 0, 'Shambling Footing reserves maximum: drawn once, as the end-of-bar cap, not also as a band');
assert.equal(elements.get('vbFootingCap').hidden, false, 'the reserved Footing shows as the end-of-bar cap');
assert.equal(pieceLabel(capPieces(elements.get('vbFootingCap'))[0]), 'Shambling', 'the cap names the reserving affliction');
assert.equal(context.PlayerVitals.getDebug().hud.rows.footing.afflictionSegments, 0, 'mobile-readable debug snapshot includes HUD state');

// Enhanced resource visuals are driven by actual transaction metadata, not
// one-off names: rapid attacks swell, efficient resources have crenellations.
player.afflictions.shamblingFooting = 0;
player.afflictions.furiousStamina = 26;
refresh();
const furious = elements.get('vbStaminaSegments').children.find(span => span.title === 'Furious Stamina');
assert(furious?.className.includes('vb-effect-balloon'), 'Furious Stamina swells from tempoMultiplier');
assert.equal(furious.style.backgroundColor, 'transparent', 'balloon has genuine deforming SVG silhouette');
assert.equal(furious.children[0].id, 'svg');
assert.equal(furious.children[0].children[1].children[0].id, 'animate', 'balloon animates SVG outline without game-frame work');
assert.equal(furious.children[0].children[1].children[0].getAttribute('attributeName'), 'd');
player.afflictions.furiousStamina = 23;
refresh();
assert.equal(elements.get('vbStaminaSegments').children.find(span => span.title === 'Furious Stamina'), furious, 'balloon node retained as amount changes');
player.afflictions.furiousStamina = 0;

player.afflictions.moralizedStamina = 31;
refresh();
const moralized = elements.get('vbStaminaSegments').children.find(span => span.title === 'Moralized Stamina');
assert(moralized?.className.includes('vb-effect-crenellated'), '3-for-1 Stamina uses generic efficient-resource crenels');
const battlement = moralized.children[0].children[1].getAttribute('d');
assert(battlement.includes(' -4') && battlement.includes(' 4') && battlement.includes(' 44') && battlement.includes(' 36'), 'castle outline alternates slight outward and inward ledges');
player.afflictions.moralizedStamina = 24;
refresh();
assert.equal(moralized.children[0].children[1].getAttribute('d'), battlement, 'crenellation mesh is stable while draining');
player.afflictions.moralizedStamina = 0;

player.afflictions.resoluteHealth = 21;
refresh();
assert(elements.get('vbHealthSegments').children.some(span => span.className.includes('vb-effect-crenellated')), '3-for-1 Health damage absorption reuses crenels');
player.afflictions.resoluteHealth = 0;

player.afflictions.resoluteFooting = 28;
refresh();
assert(elements.get('vbFootingSegments').children.some(span => span.className.includes('vb-effect-crenellated')), '3-for-1 Footing damage absorption reuses crenels');
player.afflictions.resoluteFooting = 0;

// A future two-for-one resource must inherit the same motif with no new CSS.
context.ResourceSystem.AFFLICTIONS.futureEfficientHealth = {
  name: 'Future Efficient Health', resource: 'health', extend: 'currentBack',
  priority: 200, enhanced: true, tags: ['enhanced'],
};
context.ResourceSystem.ENHANCED_RESOURCE_DEFS = {
  ...context.ResourceSystem.ENHANCED_RESOURCE_DEFS,
  futureEfficientHealth: { resource: 'health', conversionRate: 2 },
};
player.afflictions.futureEfficientHealth = 14;
refresh();
assert(elements.get('vbHealthSegments').children.some(span =>
  span.title === 'Future Efficient Health' && span.className.includes('vb-effect-crenellated')),
  'future two-for-one resources automatically receive crenellations');
player.afflictions.futureEfficientHealth = 0;
delete context.ResourceSystem.AFFLICTIONS.futureEfficientHealth;
delete context.ResourceSystem.ENHANCED_RESOURCE_DEFS.futureEfficientHealth;

player.afflictions.mirroredHealth = 16;
refresh();
assert(elements.get('vbHealthSegments').children.some(span => span.className.includes('vb-effect-mirror')), 'one-for-one reflected health uses shine, not crenels');
player.afflictions.mirroredHealth = 0;
for (const [id, klass] of [
  ['burningHealth', 'fire'],
  ['kindlingHealth', 'ember'],
  ['entrancedHealth', 'entranced'],
]) {
  player.afflictions[id] = 12;
  refresh();
  assert(elements.get('vbHealthSegments').children.some(span => span.className.includes('vb-effect-' + klass)),
    id + ' has its behavioral overlay');
  player.afflictions[id] = 0;
}
refresh();

const html = fs.readFileSync('docs/index.html', 'utf8');
const css = fs.readFileSync('docs/style.css', 'utf8');
const compendium = fs.readFileSync('docs/js/compendium-ui.js', 'utf8');
const rings = fs.readFileSync('docs/js/combat/resource-rings.js', 'utf8');
assert.equal(context.HOBUNJI_CONFIG.resourceRings.colors.health, '#55d76f', 'Health remains green');
assert.equal(context.HOBUNJI_CONFIG.resourceRings.colors.stamina, '#d9a441', 'Stamina takes the former Footing yellow-gold');
assert.equal(context.HOBUNJI_CONFIG.resourceRings.colors.footing, '#67b7ff', 'Footing takes the former Stamina sky blue');
assert(css.includes('.vb-stamina { background-color: #d9a441; }'), 'HUD CSS fallback Stamina color agrees with the config');
assert(css.includes('.vb-footing { background-color: #67b7ff; }'), 'HUD CSS fallback Footing color agrees with the config');
assert(rings.includes('parseCssColor(ringConfig.colors.stamina') && rings.includes('parseCssColor(ringConfig.colors.footing'), 'world rings use the same shared palette');
assert(compendium.includes('iconColor: ringColors.stamina') && compendium.includes('iconColor: ringColors.footing'), 'Compendium resource colors come from the same shared config');
assert(compendium.includes('yellow-gold Stamina') && compendium.includes('light-blue Footing'), 'Compendium describes the swapped colors');
assert(compendium.includes("definition?.resource === 'footing' ? '⬡'"), 'Compendium gives Footing afflictions their own icon');
const hudHtml = html.slice(html.indexOf('<div id="vitalsBar"'), html.indexOf('<!-- Active alchemy buffs/'));
assert(!/class="vb-(icon|label|value)"/.test(hudHtml), 'HUD contains no visible icon, label or numeric text');
assert(css.includes('border-left: .556dvh solid #000') && css.includes('border-top: 0'), 'track retains only its left/right endcaps');
assert(css.includes('#vitalsBar .vb-normal-segment'), 'normal resource sections own their straight outline');
assert.equal(context.HOBUNJI_CONFIG.resourceRings.afflictionColors.corrodedHealth, '#c8cf2a', 'Corroded Health palette is shared');
assert.equal(context.HOBUNJI_CONFIG.resourceRings.afflictionColors.woundedHealth, '#8b3f64', 'Wounded Health no longer defaults to white');
assert.equal(context.HOBUNJI_CONFIG.resourceRings.afflictionColors.scentMarkedHealth, '#7dbb69', 'Scent-marked Health has its own palette');
// Corroded Health normally registers in combat-corroded-health.js after ResourceSystem.
context.ResourceSystem.AFFLICTIONS.corrodedHealth = {
  name: 'Corroded Health', resource: 'health', extend: 'currentBack', priority: 75, recovers: false,
};
player.afflictions.corrodedHealth = 13;
player.health = 87;
refresh();
assert(elements.get('vbHealthSegments').children.some(span => span.className.includes('vb-effect-brittle')), 'Corroded Health is brittle like Bruised Health');
player.afflictions.corrodedHealth = 0;
player.health = 100;
assert(css.includes('border: max(1px, .14dvh) solid #000'), 'droplets have their own black outlines');
assert(css.includes('translate3d(0, 9.5dvh, 0)'), 'faster droplets still cross lower resource rows');
assert(css.includes('#vbHealthRow { z-index: 30; }'), 'upper bar paints its droplets over the bars below it');
assert(css.includes('vb-fluid-drop 1.45s linear infinite'), 'droplets fall constantly on a fast loop');
assert(css.includes('animation-delay: -.725s'), 'drip emitters stagger by half a cycle');
assert.equal(bleedingSpan.children[0].children[1].children[0].getAttribute('dur'), '1.45s', 'SVG neck follows the faster droplet cycle');
assert(congealedShape.includes(' 3.33 ') && congealedShape.includes(' 36.67 '), 'starved throat is a subtle pinch: 3.33 of 40 units closed in per side, leaving ~5/6 of the height open');
assert(css.includes('height: 2.29dvh') && css.includes('width: 27.78vw') && css.includes('width: 81.25vw'), 'bar width and height are viewport percentages');
assert(css.includes('bottom: max(2.2dvh, env(safe-area-inset-bottom))'), 'bar hugs viewport safe-area bottom');
assert(css.includes('.vb-shape-svg'), 'actual inline SVG silhouette styling exists');
assert(css.includes('.vb-effect-balloon') && css.includes('.vb-effect-crenellated'), 'enhanced silhouettes hide old rectangular borders');
assert(css.includes('.vb-effect-mirror::after'), 'mirror reflection visual is present');
assert(css.includes('.vb-effect-fire::after') && css.includes('.vb-effect-ember::after') && css.includes('.vb-effect-entranced::after'), 'remaining damaging/control effects have semantic overlays');
assert(!css.includes('.vb-effect-brittle::before'), 'old fake chip slashes are gone');
assert(!css.includes('clip-path: polygon('), 'starved cap no longer clips a rectangular border');
assert(css.slice(css.indexOf('/* ── Player-only resource bars'), css.indexOf('/* ── Buff bar: active timed effects')).includes('background: transparent'), 'HUD root has no visible panel');

// Three anchors, one per affliction: 'start' (0), 'current' (end of the current resource), 'end' (end of the bar).
const expectedAnchors = {
  woundedStamina: 'start', infectedStamina: 'start', frostbittenStamina: 'start', shatteredStamina: 'start',
  bleedingHealth: 'current', entrancedHealth: 'current', bruisedHealth: 'current', poisonedHealth: 'current', burningHealth: 'current',
  kindlingHealth: 'current', furiousStamina: 'current', moralizedStamina: 'current', resoluteFooting: 'current', resoluteHealth: 'current', mirroredHealth: 'current',
  congealedHealth: 'end', rentHealth: 'end', windedStamina: 'end', shamblingFooting: 'end',
};
for (const [id, anchor] of Object.entries(expectedAnchors)) {
  assert.equal(context.ResourceSystem.AFFLICTIONS[id] !== undefined, true, id + ' exists in the fixture');
  assert.equal(context.PlayerVitals.afflictionAnchor(id, context.ResourceSystem.AFFLICTIONS[id]), anchor, id + ' hangs off the ' + anchor + ' anchor');
}
// Afflictions other modules register at runtime (combat-core.js drunk bands, amphibious-fishing.js Wounded Health, corroded health).
assert.equal(context.PlayerVitals.afflictionAnchor('drunkenHealth', { extend: 'drunkBand' }), 'current', 'the Drunken Health buffer sits at the end of the current resource');
assert.equal(context.PlayerVitals.afflictionAnchor('drunkenFooting', { extend: 'maxBack' }), 'end', 'Drunken Footing reserves the end of the bar');
assert.equal(context.PlayerVitals.afflictionAnchor('woundedHealth', { extend: 'zero', reducesEffectiveMax: true }), 'end', 'Wounded Health locks maximum Health, so it is an end-of-bar affliction despite extend zero');
assert.equal(context.PlayerVitals.afflictionAnchor('corrodedHealth', { extend: 'currentBack' }), 'current');
assert.equal(context.PlayerVitals.afflictionAnchor('scentMarkedHealth', { extend: 'currentBack' }), 'current');
const knownIds = new Set(Object.keys(context.ResourceSystem.AFFLICTIONS));
for (const id of knownIds) assert.ok(['start', 'current', 'end'].includes(context.PlayerVitals.afflictionAnchor(id, context.ResourceSystem.AFFLICTIONS[id])), id + ' has exactly one of the three anchors');
// Each affliction, applied alone, is drawn in exactly one place: a band (start/current) or the end-of-bar cap, never both.
for (const [id, def] of Object.entries(context.ResourceSystem.AFFLICTIONS)) {
  if (def.immutable && id !== 'shamblingFooting') continue;
  const spec = { health: ['vbHealth', 'health', 'maxHealth'], stamina: ['vbStamina', 'stamina', 'maxStamina'], footing: ['vbFooting', 'footing', 'maxFooting'] }[def.resource];
  if (!spec) continue;
  const fresh = ['bleedingHealth', 'bruisedHealth', 'congealedHealth', 'rentHealth', 'windedStamina', 'shamblingFooting'];
  for (const key of Object.keys(player.afflictions)) player.afflictions[key] = 0;
  player.health = 100; player.stamina = 100; player.footing = 100; player.exhaustion.active = false;
  player.afflictions[id] = 12; player[spec[1]] = 80;
  refresh();
  const bands = elements.get(spec[0] + 'Segments').children.filter(span => span.title === def.name);
  const cap = elements.get(spec[0] + 'Cap');
  const short = def.name.replace(new RegExp('\\s+' + def.resource + '$', 'i'), '');
  const inCap = !cap.hidden && capPieces(cap).some(piece => pieceLabel(piece) === short);
  const anchor = context.PlayerVitals.afflictionAnchor(id, def);
  if (!(def.enhanced && fresh.indexOf(id) < 0 && bands.length === 0 && !inCap)) { // Enhanced bands need their own transaction setup to show.
    assert.equal(bands.length + (inCap ? 1 : 0), 1, id + ' (' + anchor + ') is drawn in exactly one place, found ' + bands.length + ' band(s) and ' + (inCap ? 'the cap' : 'no cap'));
    assert.equal(inCap, anchor === 'end', id + ' is in the cap only when it hangs off the end-of-bar anchor');
    if (bands.length) assert.equal(bands[0].getAttribute('data-anchor'), anchor, id + ' band is tagged with its anchor');
  }
}
for (const key of Object.keys(player.afflictions)) player.afflictions[key] = 0;
player.health = 100; player.stamina = 100; player.footing = 100;
refresh();
// Locked enemy view runs the exact same renderer with its own DOM and state.
assert.equal(shown('targetVitalsBar'), false, 'no actual target: no target HUD');
const makeEnemy = id => ({ id, health: 100, maxHealth: 100, stamina: 100, maxStamina: 100,
  footing: 100, maxFooting: 100, exhaustion: { active: false, blackStamina: 100 }, afflictions: {} });
const enemy = { ...makeEnemy('enemy-1'), name: 'Grand Rootledoot', def: { label: 'Bandit' } };
context.ResourceSystem.initEntity(enemy);
lockedEnemy = enemy;
refresh();
assert.equal(shown('targetVitalsBar'), true);
assert.equal(elements.get('tvbTargetName').textContent, 'Grand Rootledoot', 'actual actor name wins over species label');
assert.equal(context.PlayerVitals.getDebug().targetHud.name, 'Grand Rootledoot');
assert.equal(debuffStrip.style.display, 'none');
context.ResourceSystem.applyTimedDebuff(enemy, 'exposed', 1, { stacks: 4 });
hudNow += 40;
refresh();
assert.equal(debuffStrip.style.display, 'flex');
assert.match(debuffStrip.innerHTML, /data-buff="combat:exposed"/);
assert.match(debuffStrip.innerHTML, /buff-icon-stacks">4</);
assert.equal(context.PlayerVitals.getDebug().targetHud.debuffs[0].label, 'Exposed');
// Advance the same authoritative clock while retaining the same lock.
hudNow += 1000;
refresh();
assert.equal(debuffStrip.style.display, 'none', 'timed debuff expires without a target switch');
assert.equal(context.PlayerVitals.getDebug().targetHud.debuffs.length, 0);
context.ResourceSystem.applyTimedDebuff(enemy, 'exposed', 10, { stacks: 4 });
hudNow += 40;
refresh();
assert.match(debuffStrip.innerHTML, /combat:exposed/, 'status can be reapplied after expiry');
assert.equal(shown('vitalsBar'), false, 'enemy HUD does not reveal the fully recovered player HUD');
for (const resource of ['Health', 'Stamina', 'Footing']) {
  assert.equal(shown('tvb' + resource + 'Row'), true, 'all target pools show even when full');
  assert.equal(elements.get('tvb' + resource + 'Fill').style.width, '100%');
}
enemy.health = 80;
refresh();
assert.equal(elements.get('tvbHealthFill').style.width, '100%', 'unchanged lock is throttled');
enemy.afflictions.bleedingHealth = 20;
enemy.afflictions.windedStamina = 25;
enemy.stamina = 75;
enemy.footing = 50;
hudNow += 40;
refresh();
assert.equal(elements.get('tvbHealthFill').style.width, '80%');
assert.equal(elements.get('tvbHealthNormal').children[0].style.width, '60.0%');
const enemyBleed = elements.get('tvbHealthSegments').children[0];
assert.equal(enemyBleed.style.color, context.HOBUNJI_CONFIG.resourceRings.afflictionColors.bleedingHealth);
assert.equal(enemyBleed.children[0].animationsPaused, true, 'enemy morphs stay static to keep the secondary HUD cheap');
context.PlayerVitals.setAnimationsEnabled(true);
assert.equal(enemyBleed.children[0].animationsPaused, true, 'player animation preference never animates the enemy HUD');
context.PlayerVitals.setNamesEnabled(false);
assert.equal(elements.get('targetVitalsBar').classList.contains('vb-fx-names'), false);
context.PlayerVitals.setNamesEnabled(true);
assert.equal(elements.get('targetVitalsBar').classList.contains('vb-fx-names'), true);
context.PlayerVitals.setAnimationsEnabled(false);
assert.equal(elements.get('tvbStaminaCap').hidden, false);
assert.equal(pieceLabel(capPieces(elements.get('tvbStaminaCap'))[0]), 'Winded');
assert.equal(elements.get('tvbFootingFill').style.width, '50%');
assert.equal(context.PlayerVitals.getDebug().targetHud.target, 'enemy-1');
assert.equal(player.health, 100, 'presentation must never mutate either actor');
enemy.exhaustion.active = true;
enemy.exhaustion.blackStamina = 42;
hudNow += 40;
refresh();
assert.equal(elements.get('tvbStaminaFill').style.width, '42%');
assert.equal(elements.get('tvbStaminaCap').hidden, true);
const nextEnemy = { ...makeEnemy('enemy-2'), name: ' undefined ', def: { label: 'Gar-wolf' } };
context.ResourceSystem.initEntity(nextEnemy);
lockedEnemy = nextEnemy;
refresh(); // No elapsed time: switching bypasses the steady-target throttle.
assert.equal(elements.get('tvbHealthFill').style.width, '100%');
assert.equal(elements.get('tvbHealthSegments').children.length, 0, 'old target afflictions disappear immediately');
assert.equal(elements.get('tvbStaminaFill').style.width, '100%');
assert.equal(context.PlayerVitals.getDebug().targetHud.target, 'enemy-2');
assert.equal(elements.get('tvbTargetName').textContent, 'Gar-wolf', 'switch updates immediately and uses the species label for an invalid name');
assert.equal(debuffStrip.style.display, 'none', 'old enemy statuses vanish on switch');
assert.equal(debuffStrip.innerHTML, '');
nextEnemy.name = '<Veteran Gar-wolf>';
refresh();
assert.equal(elements.get('tvbTargetName').textContent, 'Gar-wolf', 'steady name updates share the existing throttle');
hudNow += 40;
refresh();
assert.equal(elements.get('tvbTargetName').textContent, '<Veteran Gar-wolf>', 'a live rename is displayed as plain text');
nextEnemy.name = ''; nextEnemy.def = {};
hudNow += 40;
refresh();
assert.equal(elements.get('tvbTargetName').textContent, 'Enemy', 'missing labels never expose a spawn id');
nextEnemy.health = 0;
refresh();
assert.equal(shown('targetVitalsBar'), false, 'a dead target hides immediately even inside the throttle interval');
assert.equal(elements.get('tvbTargetName').textContent, '', 'dead target clears the name immediately');
lockedEnemy = enemy;
refresh();
lockedEnemy = null;
refresh();
assert.equal(shown('targetVitalsBar'), false, 'unlock clears the HUD immediately');
assert.equal(context.PlayerVitals.getDebug().targetHud.target, null);
assert.equal(elements.get('tvbTargetName').textContent, '', 'unlock clears the name');
assert.equal(context.PlayerVitals.getDebug().targetHud.name, '');
assert.equal(context.PlayerVitals.getDebug().targetHud.rows.health, '', 'unlocked diagnostics contain no stale enemy data');
lockedEnemy = player;
refresh();
assert.equal(shown('targetVitalsBar'), false, 'the player cannot appear in the enemy HUD');
lockedEnemy = { ...enemy, isCompanion: true };
refresh();
assert.equal(shown('targetVitalsBar'), false, 'companions cannot appear in the enemy HUD');
lockedEnemy = enemy;
refresh();
assert.equal(shown('targetVitalsBar'), true);
context.PlayerVitals.refreshTargetVitalsHud(null);
assert.equal(shown('targetVitalsBar'), false, 'paused camera owner can hide the target HUD without ticking resources');
assert.equal(elements.get('tvbTargetName').textContent, '', 'pause clears the name');
assert.equal(debuffStrip.style.display, 'none');
assert.match(html, /id="targetVitalsBar"[^>]*>\s*<div id="tvbTargetHeading">\s*<div id="tvbTargetName"><\/div>\s*<div id="tvbTargetDebuffs"[^>]*><\/div>\s*<\/div>\s*<div class="vb-row" id="tvbHealthRow"/, 'name is the first row of the same HUD');
assert.match(html, /id="navigationCompass"[\s\S]*?<div id="targetVitalsBar"/, 'target HUD follows the compass in the actual page');
assert.match(css, /#targetVitalsBar \{\s*top: calc\(var\(--oy\) \+ 2 \* var\(--row\) \+ 40px\)/, 'target HUD is positioned below the compass');
// Static layout contract; this unit harness has no CSS layout engine.
assert.match(css, /#targetVitalsBar #tvbHealthRow \{ width: 100%; \}/);
assert.match(css, /#targetVitalsBar #tvbStaminaRow \{ width: 90%; \}/);
assert.match(css, /#targetVitalsBar #tvbFootingRow \{ width: 81%; \}/);
assert.match(css, /#targetVitalsBar \.vb-row \{ margin-inline: auto; \}/);
assert.match(css, /#targetVitalsBar \{[^}]*width: clamp\(270px, 34\.5vw, 630px\);[^}]*gap: \.14dvh;/);
assert.match(css, /#targetVitalsBar \.vb-affliction-segment:is\([^)]*\.vb-effect-drip[^)]*\) \{ border: 0; \}/);
console.log('player and locked-target vitals HUD tests passed');
