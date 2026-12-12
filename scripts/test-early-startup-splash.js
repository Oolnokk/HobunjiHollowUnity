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


async function checkLinearHandoffOrder(bootShell, existingWorlds) {
  const listeners = new Map(); // Capture registration order.
  const pending = [], observers = []; // DOM microtasks and card replacement callbacks.
  const browser = new Map(), session = new Map(); // Independent browser and reload-marker storage.
  const storage = map => ({
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
  });
  const localStorage = storage(browser), sessionStorage = storage(session);
  const metaKey = 'hobunjiSaveMeta', profileKey = 'hobunjiPlayerProfile';
  const character = {id: 'new-character', nickname: 'Test Farmer'};
  const temporary = {id: 'temporary-world', ownerCharacterId: character.id};
  let reloads = 0, gameplay = 0, observations = 0;
  let tab = 'appearance', overlayMounted = true, creatorClick;
  function emit(name, detail) {
    let stopped = false;
    const event = {detail, preventDefault() {}, stopImmediatePropagation() { stopped = true; }};
    const registered = listeners.get(name) || [];
    for (const capture of [true, false]) {
      for (const listener of registered) {
        if (listener.capture !== capture) continue;
        listener.fn(event);
        if (stopped) return;
      }
    }
  }
  const window = {
    HobunjiOnboarding: {
      init() {},
      loadSaveMeta: () => JSON.parse(localStorage.getItem(metaKey)),
    },
  };
  const start = {
    dataset: {},
    addEventListener(name, fn) { assert.equal(name, 'click'); creatorClick = fn; },
    click() {
      let stopped = false;
      creatorClick({preventDefault() {}, stopImmediatePropagation() { stopped = true; }});
      if (stopped) return;
      const profile = {characterId: character.id, worldId: temporary.id};
      localStorage.setItem(metaKey, JSON.stringify({characters: [character], worlds: [...existingWorlds, temporary]}));
      localStorage.setItem(profileKey, JSON.stringify(profile));
      window.__hobunjiPlayerProfile = profile;
      emit('hobunjiPlayerReady', profile);
    },
  };
  const overlay = {
    querySelector(selector) {
      if (selector === '#ob-portrait-canvas') return {};
      if (selector === '#ob-start-btn') return start;
      if (selector === '#ob-nickname') return {value: character.nickname, closest() { return null; }};
      if (selector === '[data-ob-tab].ob-active') return {dataset: {obTab: tab}};
      if (selector.startsWith('[data-ob-tab="')) return {click() {
        tab = selector.split('"')[1];
        for (const cb of observers) cb();
      }};
      return null;
    },
    querySelectorAll() { return []; },
  };
  const document = {
    body: {dataset: bootShell ? {hobunjiBootShell: '1'} : {}},
    getElementById(id) {
      if (id === 'ob-overlay') return overlayMounted ? overlay : null;
      if (id === 'hobunjiOnboardingLinearFlowStyle') return {};
      return null;
    },
    querySelector(selector) { return selector === '#ob-overlay #ob-start-btn' && overlayMounted ? start : null; },
    addEventListener(name, fn, options = {}) {
      const list = listeners.get(name) || [];
      list.push({fn, capture: options.capture === true});
      listeners.set(name, list);
    },
  };
  // Model the earlier weapon hook, which must persist before linear onboarding.
  document.addEventListener('hobunjiPlayerReady', event => {
    if (event.detail.worldId !== temporary.id) return;
    const meta = window.HobunjiOnboarding.loadSaveMeta();
    meta.characters[0].equipmentSlots = {weapon: 'hatchet'};
    localStorage.setItem(metaKey, JSON.stringify(meta));
  }, {capture: true});
  const context = {
    window, document, localStorage, sessionStorage,
    location: {reload() { reloads++; }},
    queueMicrotask(fn) { pending.push(fn); },
    setTimeout(fn) { fn(); },
    MutationObserver: class {
      constructor(fn) { observers.push(fn); }
      observe() { observations++; }
      disconnect() {}
    },
  };
  const run = file => vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../docs/js', file), 'utf8'), context);
  const drain = () => { while (pending.length) pending.shift()(); };
  run('onboarding-linear-flow.js');
  assert.equal(listeners.get('hobunjiPlayerReady').length, 2, 'linear capture must register before the later reload script even during splash boot');
  assert.equal(window.HobunjiOnboarding.init.__hobunjiLinearFlowResume, true, 'linear init wrapper must preserve parser order');
  assert.equal(observations, bootShell ? 0 : 2, 'only DOM observers remain deferred during splash boot');
  run('onboarding-character-creation-reload-handoff.js');
  document.addEventListener('hobunjiPlayerReady', () => { gameplay++; });
  if (bootShell) {
    delete document.body.dataset.hobunjiBootShell;
    emit('DOMContentLoaded');
  }
  drain();
  start.click(); drain(); // Appearance -> Clothing.
  start.click(); drain(); // Clothing -> Name.
  assert.equal(window.hobunjiOnboardingLinearFlow.creatorStep, 'name');
  start.click(); // Final character confirmation must intercept the temporary world.
  await Promise.resolve();
  await Promise.resolve();
  const saved = JSON.parse(localStorage.getItem(metaKey));
  assert.deepEqual(saved.worlds, existingWorlds, 'only the temporary world is removed');
  assert.equal(saved.characters[0].equipmentSlots.weapon, 'hatchet', 'earlier starter weapon persistence survives');
  assert.equal(localStorage.getItem(profileKey), null);
  assert.equal(window.__hobunjiPlayerProfile, null);
  assert.equal(gameplay, 0, 'character confirmation cannot enter gameplay');
  assert.equal(window.hobunjiOnboardingLinearFlow.status.worldStep, 'name');
  assert.equal(JSON.parse(sessionStorage.getItem(window.hobunjiOnboardingLinearFlow.resumeKey)).characterId, character.id);
  const reloadKey = window.hobunjiOnboardingCharacterCreationReloadHandoff.resumeKey;
  assert.equal(sessionStorage.getItem(reloadKey), null, 'gameplay reload must not consume character-only completion');
  assert.equal(reloads, 1, 'character-only completion reloads to setup');

  overlayMounted = false;
  emit('hobunjiPlayerReady', {characterId: character.id, worldId: 'existing-world'});
  assert.equal(gameplay, 1, 'ordinary existing-world play remains unblocked');
  assert.equal(reloads, 1);
  overlayMounted = true; // Final Farm Setup Play installs a hidden creator-confirm marker.
  emit('hobunjiPlayerReady', {characterId: character.id, worldId: 'configured-world'});
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(gameplay, 1, 'final new-world Play still uses the clean gameplay reload');
  assert.equal(JSON.parse(sessionStorage.getItem(reloadKey)).worldId, 'configured-world');
  assert.equal(reloads, 2);
}


async function checkPendingFarmSetup(delayed) {
  const queue = [], timers = []; // Simulate observer callbacks and timer retries without wall-clock delays.
  const marker = {characterId: 'new-character', createdAt: 1};
  const saved = new Map([['hobunjiOnboardingPendingFarmSetup.v1', JSON.stringify(marker)]]);
  const sessionStorage = {
    getItem: key => saved.get(key) ?? null,
    removeItem: key => saved.delete(key),
    setItem: (key, value) => saved.set(key, String(value)),
  };
  let stage = 'unmounted', chosen = false, plays = 0, finishPrepare, mountedMarker = null;
  const observers = []; // Existing DOM observer seam.
  const notify = () => { for (const fn of observers) fn(); };
  const drain = () => { let limit = 100; while (queue.length && limit--) queue.shift()(); assert.equal(queue.length, 0, 'enhancement must settle'); };
  const move = next => { stage = next; notify(); };
  function node(extra = {}) {
    const handlers = new Map(); // Store capture/bubble listeners per control.
    return {
      dataset: {}, disabled: false,
      querySelector() { return null; }, querySelectorAll() { return []; },
      addEventListener(name, fn, capture = false) {
        const list = handlers.get(name) || [];
        list.push({fn, capture: capture === true}); handlers.set(name, list);
      },
      dispatchEvent(event) {
        let stopped = false;
        const e = {key: event.key, preventDefault() {}, stopImmediatePropagation() { stopped = true; }};
        const list = handlers.get(event.type) || [];
        for (const capture of [true, false]) {
          for (const h of list) {
            if (h.capture !== capture) continue;
            h.fn(e);
            if (stopped) return;
          }
        }
      },
      click() { if (!this.disabled) this.dispatchEvent({type: 'click'}); },
      ...extra,
    };
  }
  const nameSection = node({querySelector: s => s === '.ob-linear-name-copy' ? {} : null});
  const setupSection = node();
  const card = node({querySelectorAll: () => [nameSection, setupSection].filter(n => n.dataset.obLinearHidden === '1')});
  const input = node({value: 'Random Default', closest: () => nameSection});
  const preset = node({value: 'grower', closest: () => setupSection});
  const play = node(), back = node();
  play.addEventListener('click', () => { plays++; });
  const source = node({click() { move('character'); }});
  const char = node({click() { chosen = true; }});
  const next = node({click() { assert.equal(chosen, true); move('world'); }});
  const overlay = node({
    querySelector(selector) {
      if (stage === 'source') return selector === '#slSourceContinue' ? source : null;
      if (stage === 'character') {
        if (selector === '[data-sl-char="new-character"]') return char;
        return selector === '#slCharNext' ? next : null;
      }
      if (stage !== 'world') return null;
      return ({
        '#slNewWorldName': input, '#slPlay': play, '#slBackToCharacter': back,
        '#slFarmStone, #slFarmWood, #slFarmSpecialization': preset, '.sl-card': card,
        '#ob-start-btn[data-ob-linear-final-play="1"]': mountedMarker,
      })[selector] || null;
    },
    querySelectorAll(selector) { return selector === '.sl-card > .sl-section' ? [nameSection, setupSection] : []; },
    appendChild(child) { mountedMarker = child; },
  });
  const window = {HobunjiOnboarding: {
    init() {
      if (!delayed) { move('source'); return; }
      return new Promise(resolve => { finishPrepare = () => { move('source'); resolve(); }; });
    },
  }};
  const context = {
    window, sessionStorage, CSS: {escape: s => s}, Event: class {constructor(type) { this.type = type; }},
    document: {
      body: {dataset: {}},
      getElementById(id) {
        if (id === 'hobunjiOnboardingLinearFlowStyle') return {};
        if (id === 'ob-overlay' && stage !== 'unmounted') return overlay;
        return null;
      },
      addEventListener() {}, createElement() { return node(); },
    },
    queueMicrotask(fn) { queue.push(fn); },
    setTimeout(fn) { timers.push(fn); },
    MutationObserver: class { constructor(fn) { observers.push(fn); } observe() {} disconnect() {} },
  };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../docs/js/onboarding-linear-flow.js'), 'utf8'), context);
  const result = window.HobunjiOnboarding.init();
  drain();
  if (delayed) {
    assert.equal(timers.length, 0, 'folder reconciliation must not consume the DOM retry budget');
    finishPrepare();
    await result;
    // The production module runs in a separate VM realm. Its Promise.resolve
    // adopts the host promise asynchronously; drain native promise reactions
    // before inspecting our simulated DOM microtask queue.
    await new Promise(setImmediate);
  }
  drain();
  while (timers.length) { timers.shift()(); drain(); }
  assert.equal(stage, 'world');
  assert.equal(chosen, true);
  assert.equal(window.hobunjiOnboardingLinearFlow.worldStep, 'name');
  assert.equal(input.value, '', 'automatic random draft must not bypass required naming');
  assert.equal(play.disabled, true);
  assert.equal(setupSection.dataset.obLinearHidden, '1');
  input.value = 'Test Farm'; input.dispatchEvent({type: 'input'});
  assert.equal(play.disabled, false);
  play.click(); drain();
  assert.equal(plays, 0, 'Continue must never create the world');
  assert.equal(window.hobunjiOnboardingLinearFlow.worldStep, 'setup');
  assert.equal(nameSection.dataset.obLinearHidden, '1');
  assert.equal(setupSection.dataset.obLinearHidden, undefined, 'preset section must become visible');
  preset.value = 'rancher';
  back.click(); drain();
  assert.equal(window.hobunjiOnboardingLinearFlow.worldStep, 'name');
  assert.equal(input.value, 'Test Farm');
  input.dispatchEvent({type: 'keydown', key: 'Enter'}); drain();
  assert.equal(plays, 0, 'Enter from naming must also stop before gameplay');
  assert.equal(preset.value, 'rancher');
  assert.equal(saved.has(window.hobunjiOnboardingLinearFlow.resumeKey), true);
  play.click();
  assert.equal(plays, 1, 'only final farm confirmation reaches core Play');
  assert.equal(saved.has(window.hobunjiOnboardingLinearFlow.resumeKey), false);
  assert.equal(mountedMarker?.dataset.obLinearFinalPlay, '1');
}

(async () => {
  for (const delayed of [false, true]) await checkPendingFarmSetup(delayed);
  for (const bootShell of [true, false]) {
    for (const worlds of [[], [{id: 'existing-world', ownerCharacterId: 'other-character'}]]) {
      await checkLinearHandoffOrder(bootShell, worlds);
    }
  }
  console.log('Linear onboarding capture order and both reload handoffs passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
