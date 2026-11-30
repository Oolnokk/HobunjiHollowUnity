'use strict';

// Verify that the shipped HUD's currency normalizer visits nested DOM trees
// linearly, without changing legacy currency or physical gold wording.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/hud-update.js', 'utf8'); // Loads the actual HUD implementation under test.
let elementReads = 0; // Counts subtree textContent reads; quadratic rescanning makes this grow with tree depth.
const observers = []; // Captures the actual currency observer callback for simulated UI mutations.
function textNode(value) {
  return {
    nodeType: 3,
    nodeValue: value,
    get textContent() { return this.nodeValue; },
  };
}
function element(children = [], tag = 'div') {
  const el = {
    nodeType: 1,
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    tag,
    className: '',
    childNodes: children,
    matches(selector) {
      return selector.split(',').some(part => part === this.tag || part === '.' + this.className);
    },
    closest(selector) {
      for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node;
      return null;
    },
    appendChild(child) { this.childNodes.push(child); child.parentElement = this; return child; },
    replaceChild(fragment, child) {
      const i = this.childNodes.indexOf(child);
      assert(i >= 0);
      this.childNodes.splice(i, 1, ...fragment.childNodes);
      child.parentElement = null;
      fragment.childNodes.forEach(node => { node.parentElement = this; });
    },
    get textContent() {
      elementReads++;
      return this.childNodes.map(child => child.textContent).join('');
    },
    set textContent(value) {
      this.childNodes.forEach(child => { child.parentElement = null; });
      this.childNodes = [textNode(value)];
      this.childNodes[0].parentElement = this;
    },
  };
  children.forEach(child => { child.parentElement = el; });
  return el;
}
class MutationObserver {
  constructor(callback) { this.callback = callback; observers.push(this); }
  observe(target, options) { this.target = target; this.options = options; }
  notify(records) { this.callback(records); }
}
const document = {
  body: element([]), head: element([]),
  createElement: tag => element([], tag),
  createTextNode: textNode,
  createDocumentFragment: () => element([]),
  getElementById: id => document.head.childNodes.find(node => node.id === id),
}; // Models only the real DOM operations exercised by the currency observer.
const window = {};
const context = { window, document, MutationObserver, console, Date };
vm.runInNewContext(source, context, { filename: 'hud-update.js' });
const noopButton = { addEventListener() {} };
window.HudUpdate.init({ itemPrev: noopButton, itemNext: noopButton, ITEM_DEFS: { mulch: { sellPrice: 1 } } });
assert.equal(observers.length, 1, 'HUD installs exactly one currency-text observer');
assert.equal(observers[0].target, document.body, 'currency-text observer watches the main UI');
const rewrite = window.HobunjiCurrencyLore.rewriteSubtree; // Exercises the public integration entry point, not a copied algorithm.

let nested = element([textNode('Reward: 15 gold'), textNode('2 Gold Bars'), textNode('Not enough gold.')]);
const matchNodes = nested.childNodes; // Retains original leaf references for strict text and idempotence assertions.
const levels = 35; // Represents nested menus, grids and item description wrappers.
const extrasPerLevel = 25; // Stresses irrelevant HUD text alongside deeply nested currency text.
for (let depth = 0; depth < levels; depth++) {
  const extras = Array.from({ length: extrasPerLevel }, (_, index) => textNode('health ' + depth + ':' + index));
  nested = element([nested, ...extras]);
}
elementReads = 0;
assert.equal(rewrite(nested), 2, 'only genuine monetary text changes');
assert.equal(matchNodes[0].nodeValue, 'Reward: 15 ganang');
assert.equal(matchNodes[1].nodeValue, '2 Gold Bars', 'physical metal descriptions remain untouched');
assert.equal(matchNodes[2].nodeValue, 'Not enough ganang.');
assert(elementReads <= levels + 2, 'nested UI textContent must be read once, not again for every descendant');
assert.equal(rewrite(nested), 0, 'a second render pass is idempotent');

const quiet = element([element([textNode('hit'), textNode('target missed')])]);
elementReads = 0;
assert.equal(rewrite(quiet), 0, 'non-currency combat events do not change');
assert.equal(elementReads, 2, 'unrelated subtrees bail out after one top-level native text scan');

const rootText = textNode('Gold reward');
assert.equal(rewrite(rootText), 1, 'standalone text nodes remain supported');
assert.equal(rootText.nodeValue, 'Ganang reward');

const changed = textNode('Fee in gold');
const added = element([element([changed]), textNode('3 gold ingots')]);
observers[0].notify([{ type: 'childList', target: document.body, addedNodes: [added] }]);
assert.equal(changed.nodeValue, 'Fee in ganang', 'newly attached menu content is still normalized');
assert.equal(added.childNodes[1].nodeValue, '3 gold ingots', 'physical gold text survives observer updates');

const updated = textNode('50 gold');
observers[0].notify([{ type: 'characterData', target: updated, addedNodes: [] }]);
assert.equal(updated.nodeValue, '50 ganang', 'characterData mutations remain supported');
assert.equal(observers[0].options.characterData, true);
assert.equal(observers[0].options.childList, true);

const price = element([textNode('Buy for 1,250g or 25 g')]);
document.body.appendChild(price);
observers[0].notify([{ type: 'childList', target: document.body, addedNodes: [price] }]);
assert.equal(price.textContent, 'Buy for 1,250g or 25 g');
assert.equal(price.childNodes.filter(node => node.className === 'ganang-currency-glyph').length, 2);
assert.equal(rewrite(price), 0, 'already wrapped currency must not be wrapped again');
observers[0].notify([{ type: 'childList', target: price, addedNodes: [...price.childNodes] }]);
assert.equal(price.childNodes.filter(node => node.className === 'ganang-currency-glyph').length, 2, 'observer must ignore its own mutations');
price.textContent = 'Sell for 3g';
observers[0].notify([{ type: 'childList', target: price, addedNodes: [...price.childNodes] }]);
assert.equal(price.textContent, 'Sell for 3g');
assert.equal(price.childNodes.filter(node => node.className === 'ganang-currency-glyph').length, 1);
const script = element([textNode('const price = "10g";')], 'script');
assert.equal(rewrite(script), 0, 'script source must not be modified');
const edit = element([textNode('10g')]);
edit.isContentEditable = true;
assert.equal(rewrite(edit), 0, 'editable text must remain unmodified');
const wallet = element([textNode('g')], 'span');
wallet.className = 'wallet-unit';
assert.equal(rewrite(wallet), 0, 'existing dedicated suffix uses CSS rather than extra markup');
const style = document.getElementById('ganangCurrencyGlyphStyle');
assert(style.textContent.includes('tankanscript_rotated_flipped_horiz.otf'));
assert(style.textContent.includes('unicode-range:U+0067'));
assert(style.textContent.includes('.wallet-unit'));
console.log('HUD currency observer linear traversal: ok');
