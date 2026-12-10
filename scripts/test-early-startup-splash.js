'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.resolve(__dirname, '../docs/index.html'), 'utf8');
const splashPosition = html.indexOf('id="hobunjiBootSplash"'); // Actual markup, not the CSS selector.
const firstResource = html.search(/<(?:script\b[^>]*\bsrc=|link\b[^>]*\bhref=)/i);
const runtimePosition = html.search(/<script\b[^>]*\bsrc="js\/loading-screen-runtime\.js\?[^"]+"/);
const handoff = html.match(/<script id="hobunjiBootHandoff">([\s\S]*?)<\/script>/);
assert(splashPosition > html.indexOf('<body>') && firstResource > splashPosition,
  'First-paint markup must precede parser-blocking resources');
assert.equal((html.match(/<body>/g) || []).length, 1);
assert.equal((html.match(/<\/head>/g) || []).length, 1);
assert(handoff && runtimePosition > splashPosition && handoff.index > runtimePosition,
  'The handoff must follow the canonical loading runtime');

// Use the same authored face as gameplay, but allow first paint without its download.
const bootCss = html.match(/<style>([\s\S]*?)<\/style>/)[1];
const gameCss = fs.readFileSync(path.resolve(__dirname, '../docs/style.css'), 'utf8');
const face = css => css.match(/@font-face\s*\{\s*font-family:\s*'KhymeryyanRomanLetters\+Numbers';[\s\S]*?\}/)?.[0];
const declarations = css => face(css).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, '');
assert.equal(declarations(bootCss), declarations(gameCss), 'early font declaration matches authored gameplay face');
assert.match(bootCss, /font-display:\s*swap/);
assert.match(bootCss, /#hobunjiBootSplash\s*\{[^}]*font:[^;]*'KhymeryyanRomanLetters\+Numbers'/);
assert.match(bootCss, /#hobunjiBootSplash strong\s*\{[^}]*font-family:\s*inherit/);

// Head-time UI observers defer while only the splash shell exists.
const guarded = [
  "js/folder-save-primary.js",
  "js/folder-save-debug-ui.js",
  "js/folder-save-device-provenance.js",
  "js/save-startup-gate.js",
  "js/onboarding-viewport-fit.js",
  "js/onboarding-switchbox-placement.js",
  "js/onboarding-random-name.js",
  "js/onboarding-linear-flow.js",
  "js/onboarding-character-creation-redesign.js",
  "js/onboarding-character-creation-life-preview.js",
  "js/held-ground-pose-trace.js"
];
assert(html.indexOf('document.body.dataset.hobunjiBootShell =') < firstResource);
assert(html.indexOf('delete document.body.dataset.hobunjiBootShell') < html.indexOf('id="gameShell"'));
for (const file of guarded) {
  const source = fs.readFileSync(path.resolve(__dirname, '../docs', file), 'utf8');
  const branch = source.match(/if \(document\.body && !document\.body\.dataset\?\.hobunjiBootShell\) (\w+)\(\);\s*else (?:window|document)\.addEventListener\('DOMContentLoaded', \w+, \{ once: true \}\);/);
  assert(branch, file + ' must retain its original DOMContentLoaded fallback');
  const callback = branch[1];
  for (const [shell, expectedImmediate] of [[true, false], [false, true]]) {
    let calls = 0, deferred = null;
    const target = { addEventListener(name, cb, options) { assert.equal(name, 'DOMContentLoaded'); assert.equal(options.once, true); deferred = cb; } };
    const body = { dataset: shell ? { hobunjiBootShell: '1' } : {} };
    vm.runInNewContext(branch[0], { document: { ...target, body }, window: target, [callback]: () => { calls++; } });
    assert.equal(calls, expectedImmediate ? 1 : 0, file + ' premature install');
    if (!expectedImmediate) { assert.equal(typeof deferred, 'function'); deferred(); assert.equal(calls, 1); }
  }
}
function exercise(visible, mounted) {
  const status = { textContent: 'Starting game…' };
  const spinner = { hidden: false };
  const retry = { hidden: true };
  let removed = 0; // The early splash must be removed only on a successful handoff.
  const splash = { remove() { removed++; }, querySelector() { return spinner; } };
  const nodes = {
    hobunjiBootSplash: splash,
    hobunjiBootStatus: status,
    hobunjiBootRetry: retry,
    hobunjiLoadScreen: mounted ? { classList: { contains: name => name === 'visible' } } : null,
  };
  vm.runInNewContext(handoff[1], {
    document: { getElementById: id => nodes[id] || null },
    window: { LoadingScreenRuntime: visible === undefined ? undefined : { isVisible: () => visible } },
  });
  if (visible && mounted) {
    assert.equal(removed, 1);
    assert.equal(retry.hidden, true);
  } else {
    assert.equal(removed, 0);
    assert.match(status.textContent, /could not start/i);
    assert.equal(spinner.hidden, true);
    assert.equal(retry.hidden, false);
  }
}
exercise(true, true);
exercise(true, false);
exercise(false, true);
exercise(undefined, false);
console.log('Early startup splash order and handoff passed.');
