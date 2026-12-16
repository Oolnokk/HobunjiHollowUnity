'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'docs/js/folder-save-onboarding-bridge.js'), 'utf8');

function makeDom() {
  const byId = new Map();

  function makeElement(tagName = 'div') {
    const children = [];
    const attrs = new Map();
    const selectorMap = new Map();
    const element = {
      tagName: String(tagName).toUpperCase(),
      style: {},
      children,
      parentElement: null,
      textContent: '',
      disabled: false,
      innerHTML: '',
      setAttribute(name, value) {
        attrs.set(name, String(value));
        if (name === 'id') {
          element.id = String(value);
          byId.set(element.id, element);
        }
        if (name.startsWith('data-')) selectorMap.set('[' + name + ']', element);
      },
      getAttribute(name) { return attrs.get(name) ?? null; },
      appendChild(child) {
        children.push(child);
        child.parentElement = element;
        if (child.id) byId.set(child.id, child);
        return child;
      },
      remove() {
        if (element.id) byId.delete(element.id);
        if (element.parentElement) {
          const i = element.parentElement.children.indexOf(element);
          if (i >= 0) element.parentElement.children.splice(i, 1);
        }
      },
      addEventListener(type, handler) {
        element['_on_' + type] = handler;
      },
      click() { element._on_click?.({ target: element }); },
      querySelector(selector) {
        if (selectorMap.has(selector)) return selectorMap.get(selector);
        for (const child of children) {
          const found = child.querySelector?.(selector);
          if (found) return found;
        }
        return null;
      },
    };

    Object.defineProperty(element, 'id', {
      get() { return attrs.get('id') || ''; },
      set(value) {
        const previous = attrs.get('id');
        if (previous) byId.delete(previous);
        attrs.set('id', String(value));
        byId.set(String(value), element);
      },
      configurable: true,
    });

    Object.defineProperty(element, 'innerHTML', {
      get() { return element._innerHTML || ''; },
      set(value) {
        element._innerHTML = String(value);
        selectorMap.clear();
        const selectors = [
          'data-save-startup-failure-message',
          'data-save-startup-recovery',
          'data-save-startup-retry',
        ];
        for (const name of selectors) {
          if (!element._innerHTML.includes(name)) continue;
          const child = makeElement(name.includes('recovery') || name.includes('retry') ? 'button' : 'div');
          child.setAttribute(name, '');
          selectorMap.set('[' + name + ']', child);
          children.push(child);
          child.parentElement = element;
        }
      },
      configurable: true,
    });

    return element;
  }

  const body = makeElement('body');
  return {
    body,
    createElement: makeElement,
    getElementById(id) { return byId.get(String(id)) || null; },
  };
}

async function crashBoundaryRegression() {
  const document = makeDom();
  let recoveryOpened = 0;
  const context = vm.createContext({
    console,
    document,
    setTimeout,
    clearTimeout,
    window: {
      HobunjiOnboarding: {
        init() { throw new TypeError('meta.worlds.forEach is not a function'); },
      },
      FolderSavePrimary: {
        async prepareBeforeOnboarding() {},
      },
      LocalSaveFolder: {
        getStatus() {
          return { state: 'ready', folderName: 'Broken Save', lastError: 'worlds/broken.json is unreadable' };
        },
      },
      HobunjiSaveCheckpoints: {
        openRecoveryModal() { recoveryOpened++; },
      },
    },
  });

  vm.runInContext(source, context, { filename: 'folder-save-onboarding-bridge.js' });
  await context.window.HobunjiOnboarding.init();

  const overlay = document.getElementById('hobunjiSaveStartupFailure');
  assert.ok(overlay, 'onboarding exceptions render an emergency save-startup surface instead of leaving a blank page');
  const card = overlay.children[0];
  const message = card.querySelector('[data-save-startup-failure-message]');
  assert.match(message.textContent, /meta\.worlds\.forEach is not a function/, 'emergency surface exposes the actual onboarding exception');
  assert.match(message.textContent, /worlds\/broken\.json is unreadable/, 'emergency surface includes the connected-folder error');
  card.querySelector('[data-save-startup-recovery]').click();
  assert.equal(recoveryOpened, 1, 'emergency surface can open Save Recovery before normal onboarding exists');
}

function stalledPreparationRegression() {
  const document = makeDom();
  const timers = [];
  const context = vm.createContext({
    console,
    document,
    setTimeout(fn) { timers.push(fn); return timers.length; },
    clearTimeout() {},
    window: {
      HobunjiOnboarding: {
        init() { throw new Error('original onboarding should not run while prepare is pending'); },
      },
      FolderSavePrimary: {
        prepareBeforeOnboarding() { return new Promise(() => {}); },
      },
      LocalSaveFolder: {
        getStatus() { return { state: 'ready', folderName: 'Broken Save', lastError: null }; },
      },
      HobunjiSaveCheckpoints: {
        openRecoveryModal() {},
      },
    },
  });

  vm.runInContext(source, context, { filename: 'folder-save-onboarding-bridge.js' });
  context.window.HobunjiOnboarding.init();
  assert.ok(timers.length > 0, 'startup bridge arms a blank-screen watchdog while folder preparation is pending');
  timers[0]();
  const overlay = document.getElementById('hobunjiSaveStartupFailure');
  assert.ok(overlay, 'stalled folder preparation becomes a visible recovery surface');
  const message = overlay.children[0].querySelector('[data-save-startup-failure-message]');
  assert.match(message.textContent, /did not finish/, 'watchdog explains that save startup stalled');
}

async function savedPortraitDecorationRegression() {
  const gateSource = fs.readFileSync(path.join(root, 'docs/js/save-startup-gate.js'), 'utf8');
  const weaveSource = fs.readFileSync(path.join(root, 'docs/js/clothing-weaving-system.js'), 'utf8');
  const hood = { uid: 'h', slot: 'hood', cosmeticId: 'fur_lined_hood#loom:h', furTrimColorName: 'Pale Cream', colorA: { hex: '#123456' } };
  const mask = { uid: 'm', slot: 'mask', cosmeticId: 'festivalmask_grehlr', weaving: { layers: { base: { patternLibraryId: 'lib_roots' } } }, colorC: { hex: '#fedcba' } };
  const character = { id: 'c', appearance: { bodyColors: { MASK_C: { hex: '#000000' } } }, gearInventory: {
    clothing: { hood: { uid: 'h', cosmeticId: hood.cosmeticId }, mask: { uid: 'm', cosmeticId: mask.cosmeticId }, hat: { uid: 'archived', archived: true, cosmeticId: 'hat' } },
    clothingItems: [hood, mask],
    patternLibrary: [{ id: 'lib_roots', pattern: { id: 'roots', motifDataUrl: 'data:image/png;base64,ROOTS==' } }]
  } };
  const other = { id: 'd', appearance: { bodyColors: {} }, gearInventory: { clothing: { hood: { ...mask, uid: 'other', slot: 'hood' } }, patternLibrary: [] } };
  const raw = JSON.stringify({ characters: [character, other] });
  const none = { id: 'none' };
  const configs = new Map([['none', none], ['fur_lined_hood', { id: 'fur_lined_hood' }], ['festivalmask_grehlr', { id: 'festivalmask_grehlr' }]]);
  const calls = [];
  const window = {
    loadPortraitCosmetics: async () => ({ optionCache: configs }),
    isPortraitMaskCosmeticId: id => id === 'festivalmask_grehlr',
    canonicalRiverlandKasaId: id => id, // Production alias resolver returns unchanged IDs for ordinary garments.
    FurHoodLeatherworking: { trimHexForName: name => name === 'Pale Cream' ? '#eeddcc' : null },
    PatternLibrary: { getById: () => ({ id: 'wrong-character' }) },
    _imageForTint: image => image,
    renderProfile: async (_canvas, profile, options) => { calls.push({ profile, options }); },
    renderPortraitProfile: async (_canvas, profile, options) => { calls.push({ profile, options }); },
  };
  const image = { isConnected: true, dataset: {} };
  const document = {
    currentScript: { src: 'https://example.test/docs/js/clothing-weaving-system.js' },
    documentElement: { dataset: {} },
    addEventListener() {},
    createElement(tag) { assert.equal(tag, 'canvas'); return { toDataURL: () => 'data:image/png;base64,RENDERED' }; }
  };
  const context = vm.createContext({ window, document, console, URL,
    localStorage: { getItem: () => raw },
    fetch: async url => {
      const relative = new URL(String(url)).pathname.replace(/^\/docs\//, '');
      const value = JSON.parse(fs.readFileSync(path.join(root, 'docs', relative), 'utf8'));
      return { ok: true, json: async () => value };
    }
  });
  vm.runInContext(gateSource, context, { filename: 'save-startup-gate.js' }); // Real parser order: gate is evaluated BEFORE the weaving module.
  vm.runInContext(weaveSource, context, { filename: 'clothing-weaving-system.js' });
  const renderCard = window.HobunjiSaveSelectPortraits.render;
  const onboardingSource = fs.readFileSync(path.join(root, 'docs/onboarding-core.js'), 'utf8');
  assert(onboardingSource.includes('window.HobunjiSaveSelectPortraits?.render || renderFn'), 'shipping onboarding calls the dedicated card entry before any global render wrapper');
  const canvas = id => ({ dataset: { charId: id }, classList: { contains: () => true },
    style: { setProperty() {} }, closest: () => ({ querySelector: () => image }) });
  const profile = { bodyColors: {} };
  await renderCard(canvas('c'), profile);
  const descriptors = profile.bodyColors.__hobunjiWovenClothing;
  assert.equal(descriptors.length, 2);
  assert.equal(descriptors.find(item => item.slot === 'hood').furTrimColorName, 'Pale Cream');
  assert.equal(descriptors.find(item => item.slot === 'mask').weaving.layers.base.pattern.id, 'roots');
  assert.equal(profile.bodyColors.MASK_C.hex, '#fedcba');
  assert.equal(profile.bodyColors.HOOD.hex, '#123456');
  assert.equal(profile.bodyColors.HOOD_B.hex, '#eeddcc', 'natural trim reaches the ordinary tint path as well');
  assert.equal(profile.hat.id, 'none');
  assert.equal(profile.hood.id, 'fur_lined_hood');
  assert.equal(profile.mask.id, 'festivalmask_grehlr');
  assert.equal(calls[0].options.weavingPixelPriority, 3, 'visible save card requests foreground raster work');
  assert.equal(typeof calls[0].options.imageForTint, 'function', 'weaving map is built before the downstream renderer sees the save card');
  assert.equal(image.src, 'data:image/png;base64,RENDERED');
  assert.equal(image.dataset.wovenDescriptors, '2');
  const map = await window.ClothingWeavingSystem.__test.buildPortraitPatternMap(descriptors);
  assert([...map.values()].some(entry => entry.role === 'trim' && entry.furTrimColorName === 'Pale Cream'), 'authored hood trim participates in natural recoloring');
  assert([...map.values()].some(entry => entry.role === 'base' && entry.baseCosmeticId === 'festivalmask_grehlr'), 'authored festival mask base receives its pattern');
  const second = { bodyColors: {} };
  await renderCard(canvas('d'), second);
  assert.equal(second.hood.id, 'none');
  assert.equal(second.mask.id, 'festivalmask_grehlr');
  assert.equal(second.bodyColors.__hobunjiWovenClothing, undefined, 'missing private pattern cannot leak from another character');
  assert.equal(JSON.stringify({ characters: [character, other] }), raw);
  // Inspect the actual cached save snapshot as well, not just the fixture used to generate it.
  const debug = window.__hobunjiSaveStartupDebug; // The live diagnostics remain available in the mobile save screen.
  assert.equal(typeof debug.state, 'function');
}

(async () => {
  await savedPortraitDecorationRegression();
  await crashBoundaryRegression();
  stalledPreparationRegression();
  console.log('save startup failure surface regression: ok');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
