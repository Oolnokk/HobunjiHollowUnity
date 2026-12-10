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
const monitor = html.match(/<script id="hobunjiBootMonitor">([\s\S]*?)<\/script>/);
assert(monitor && monitor.index < firstResource);
assert.match(bootCss, /html\.hobunji-title-active #hobunjiBootSplash\s*\{\s*display:\s*none/);
assert.match(bootCss, /html\.hobunji-preworld-sky-active:has\(#hobunjiTitleSky\) #hobunjiBootSplash\s*\{\s*background:\s*transparent/);
assert.match(html, /<link rel="preload" as="script" href="js\/title-realtime-sky\.js\?v=[^"]+"/);
function fixture() {
  let now = 0, removed = 0, cleared = 0, tick;
  const handlers = new Map();
  const makeNode = () => ({textContent:'',hidden:true,addEventListener(){}});
  const splash = {remove(){removed++;}};
  const nodes = {hobunjiBootSplash:splash,hobunjiBootStatus:makeNode(),hobunjiBootProgress:makeNode(),hobunjiBootCopy:makeNode(),hobunjiBootRetry:makeNode()};
  const window = {
    addEventListener(name,fn){handlers.set(name,fn);},
    removeEventListener(name,fn){if(handlers.get(name)===fn)handlers.delete(name);},
  };
  const context = {window,document:{getElementById:id=>nodes[id]||null,readyState:'loading'},
    Date:{now:()=>now},setInterval(fn){tick=fn;return 7;},clearInterval(id){assert.equal(id,7);cleared++;}};
  vm.runInNewContext(monitor[1],context);
  return {nodes,window,handlers,advance(ms){now+=ms;tick();},counts:()=>[removed,cleared],
    handoff(){vm.runInNewContext(handoff[1],context);}};
}
{
  const x=fixture();
  x.handlers.get('load')({type:'load',target:{tagName:'SCRIPT',src:'https://example.test/js/game.js?test=1'}});
  x.advance(1000);
  assert.match(x.nodes.hobunjiBootProgress.textContent,/1 resources loaded.*game\.js/);
  x.advance(30000);
  assert.match(x.nodes.hobunjiBootStatus.textContent,/no recent progress/);
  assert.equal(x.nodes.hobunjiBootCopy.hidden,false);
  assert.equal(x.nodes.hobunjiBootRetry.hidden,false);
  x.handlers.get('error')({type:'error',target:{tagName:'SCRIPT',src:'https://example.test/js/failure.js'}});
  assert.equal(x.window.HobunjiBootSplash.report().errors[0],'Could not load failure.js');
  x.handoff();
  assert.deepEqual(x.counts(),[0,0]); // Missing canonical loader must not permanently cover later menu.
  x.nodes['ob-overlay']={childElementCount:1};
  x.advance(1000);
  assert.deepEqual(x.counts(),[1,1]);
  assert.equal(x.window.HobunjiBootSplash,undefined);
  assert.equal(x.handlers.size,0);
}
for (const owner of ['loader','folder','recovery','game']) {
  const x=fixture();
  if(owner==='loader') {
    x.nodes.hobunjiLoadScreen={classList:{contains:n=>n==='visible'}};
    x.window.LoadingScreenRuntime={isVisible:()=>true};
  } else if(owner==='folder') x.nodes.folderSavePrimaryGate={};
  else if(owner==='recovery') x.nodes.hobunjiSaveStartupFailure={};
  else x.window.__hobunjiGameStarted=true;
  x.handoff();
  assert.deepEqual(x.counts(),[1,1],owner+' must retire the splash');
}
console.log('Early startup splash order, progress, title exclusion and handoff passed.');
