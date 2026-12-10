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
