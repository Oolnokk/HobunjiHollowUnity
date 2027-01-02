'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const docs = path.join(__dirname, '..', 'docs');
const read = file => fs.readFileSync(path.join(docs, file), 'utf8');

// Real shared editor and shape math with a minimal DOM fixture; no browser or
// portrait bake needed to exercise controller focus and the saved look.
const draws = [];
class Element {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.children = [];
    this.dataset = {};
    this.style = {};
    this.listeners = {};
    this.classList = { add() {}, toggle() {} };
    this.isConnected = true;
  }
  set textContent(value) { this.text = value; this.children = []; }
  get textContent() { return this.text; }
  append(...children) { this.children.push(...children); }
  setAttribute(name, value) { this[name] = value; }
  matches(selector) { return selector.includes('input[type="range"]') && this.tagName === 'INPUT' && this.type === 'range'; }
  closest(selector) { return selector === '[data-no-select-stepper]' && Object.hasOwn(this, 'data-no-select-stepper') ? this : null; }
  addEventListener(name, handler) { this.listeners[name] = handler; }
  fire(name) { this.listeners[name]?.(); }
  getContext() {
    return new Proxy({ canvas: this }, { get(target, name) {
      return target[name] ?? ((...args) => draws.push([name, ...args]));
    } });
  }
}
const sandbox = { window: { document: { createElement: tag => new Element(tag) } }, structuredClone, console };
for (const file of ['eye-shapes.js', 'custom-eyes.js', 'custom-eyes-controls.js']) {
  vm.runInNewContext(read('js/' + file), sandbox, { filename: file });
}
// Run the actual generic controller decorator against these controls: the
// initial implementation's synthetic focus test missed that it would skip them.
vm.runInNewContext(read('js/controller-select-steppers.js'), { window: sandbox.window, document: { body: null, addEventListener() {} }, console });
const { HobunjiEyeShapes: Shapes, HobunjiCustomEyes: Eyes, HobunjiCustomEyesControls: Controls } = sandbox.window;
Eyes.use(JSON.parse(read('config/eye-geometry.json')), JSON.parse(read('config/eye-limits.json')));
const all = node => typeof node === 'object' ? [node, ...node.children.flatMap(all)] : [];
(async () => {
  for (const flipped of [false, true]) for (const [speciesId, gender] of [
    ...['kenkari', 'rakakoan', 'mao-ao', 'engh-sho', 'tletingan', 'mashtzarr', 'mammakhbuur', 'longoran', 'nuhongan'].flatMap(s => [[s, 'male'], [s, 'female']]),
    ['omgurku', 'male'], ['porakaneki', 'male'],
  ]) {
    const spec = Eyes.find(speciesId, gender);
    let look = Eyes.clampLook(spec, { mirrored: false });
    const mount = new Element('div');
    let previewFocus = 0;
    Controls.mount(mount, { speciesId, gender, flipped, focusPreview: () => { previewFocus++; }, getLook: () => look, setLook: next => { look = next; } });
    await Promise.resolve();
    for (const side of spec.sides) {
      const picker = all(mount).find(e => e.dataset.obEyes === 'side-' + side);
      if (picker) {
        assert.equal(picker.textContent, Shapes.editorSide(side, flipped) === 'left' ? 'Left eye' : 'Right eye');
        picker.fire('click');
      }
      const inputs = all(mount).filter(e => e.dataset.obEyeField);
      for (const input of inputs) {
        const id = input.dataset.obEyeField;
        const field = Eyes.fieldsFor(spec, side, look[side]).find(f => f.id === id);
        const sign = Shapes.editorDirection(id, flipped);
        const [min, max] = Shapes.editorRange(id, field.min, field.max, flipped);
        assert.equal(input.min, min);
        assert.equal(input.max, max);
        assert.equal(input.value, sign * field.get());
        assert.ok(Math.abs((max - min) / input.step - Math.round((max - min) / input.step)) < 1e-8, 'both endpoints are reachable');
        // Non-null parent ensures decorate() would attempt decoration if the
        // real opt-out check did not reject the input.
        input.parentNode = mount;
        assert.equal(sandbox.window.SelectSteppers.decorate(input, false), false, 'eye controls must remain directly focusable');
        assert.ok(!Object.hasOwn(input, 'data-ctrl-skip'));
        const before = JSON.stringify(look);
        draws.length = 0;
        const focused = previewFocus;
        input.fire('hobunji-controller-focus');
        assert.equal(previewFocus, focused + 1, 'selection requests the host front preview');
        assert.ok(draws.some(d => d[0] === 'stroke'), 'controller focus draws a guide: ' + id);
        assert.ok(draws.every(d => d.slice(1).every(v => typeof v !== 'number' || Number.isFinite(v))), 'guide has finite coordinates');
        assert.equal(JSON.stringify(look), before, 'focus does not change the face');
        input.value = max;
        input.fire('input');
        const saved = Eyes.fieldsFor(spec, side, look[side]).find(f => f.id === id);
        assert.ok(saved.get() === sign * max);
        if (id.endsWith('.x')) assert.equal(sign, flipped ? -1 : 1);
        if (id.endsWith('.y')) assert.equal(sign, -1);
      }
    }
  }
  const spec = Eyes.find('kenkari', 'male');
  let look = Eyes.clampLook(spec, { mirrored: true });
  const mount = new Element('div');
  Controls.mount(mount, { speciesId: 'kenkari', gender: 'male', flipped: true, getLook: () => look, setLook: next => { look = next; } });
  await Promise.resolve();
  const x = all(mount).find(e => e.dataset.obEyeField === 'upper.x');
  x.value = x.max; x.fire('input');
  assert.equal(look.left.upper.x, -x.max);
  assert.ok(Shapes.offsetsForSide('mask', spec.entry, look, 'right').upper.x > 0, 'mirroring still reflects the opposite eye');
  all(mount).find(e => e.dataset.obEyes === 'mirrored').checked = false;
  all(mount).find(e => e.dataset.obEyes === 'mirrored').fire('change');
  assert.equal(look.mirrored, false);
  assert.ok(look.right.upper.x > 0, 'splitting preserves the reflected position');
  console.log('eye editor controls: display direction, bounds, saved values and controller cues passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
