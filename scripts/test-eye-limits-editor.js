'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const docs = path.join(__dirname, '..', 'docs');
const read = file => fs.readFileSync(path.join(docs, file), 'utf8');
const geometry = JSON.parse(read('config/eye-geometry.json'));
const limits = JSON.parse(read('config/eye-limits.json'));

// Drive the real standalone editor's DOM handlers without an image decoder.
// Image loading stays pending; guide drawing and all numeric controls are live.
let strokes = 0;
class Element {
  constructor() { this.children = []; this.listeners = {}; this.value = ''; }
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.append(child); }
  insertAdjacentHTML() {} // The heading rows are irrelevant to the controls.
  set textContent(value) { this.text = value; this.children = []; }
  get textContent() { return this.text; }
  set innerHTML(value) { this.children = Array.from({ length: 5 }, () => new Element()); }
  setAttribute() {}
  addEventListener(name, handler) { this.listeners[name] = handler; }
  fire(name) { this.listeners[name]?.(); }
  getContext() {
    return new Proxy({ canvas: this }, { get(target, key) {
      return target[key] ?? (() => { if (key === 'stroke') strokes++; });
    } });
  }
}
const elements = new Map();
const byId = id => {
  if (!elements.has(id)) elements.set(id, new Element());
  return elements.get(id);
};
byId('side').value = 'left';
byId('guideCanvas').width = 120; byId('guideCanvas').height = 68;
const sandbox = {
  window: {}, structuredClone,
  document: { getElementById: byId, createElement: () => new Element(), querySelectorAll: () => [] },
  Image: class {}, Option: class {},
  fetch: async url => ({ ok: true, json: async () => structuredClone(url.includes('geometry') ? geometry : limits) }),
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  cancelAnimationFrame() {},
};
vm.runInNewContext(read('js/eye-shapes.js'), sandbox);
vm.runInNewContext(read('tools/eye-expression-editor/editor.js'), sandbox);
const Shapes = sandbox.window.HobunjiEyeShapes;
const rows = () => byId('controls').children;
const rowByLabel = text => rows().find(row => row.children[0].textContent === text);
const rangeOf = row => row.children[2];

(async () => {
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(rows().length, byId('status').textContent || 'controls built');
  const height = rowByLabel('height (up +)');
  assert.equal(+rangeOf(height).min, -limits.mask['kenkari:male'].upper.y[1]);
  assert.equal(+rangeOf(height).max, -limits.mask['kenkari:male'].upper.y[0]);
  const prior = strokes;
  rangeOf(height).fire('hobunji-controller-focus');
  assert.ok(strokes > prior && !byId('activeGuide').hidden, 'controller focus updates the guide');
  // The display minimum of -12 is the authored downward maximum of +12.
  height.children[1].value = '-12'; height.children[1].onchange();
  let exported = JSON.parse(byId('json').value);
  assert.deepEqual(exported.mask['kenkari:male'].upper.y, [1, 12]);
  height.children[3].value = '4'; height.children[3].onchange();
  exported = JSON.parse(byId('json').value);
  assert.deepEqual(exported.mask['kenkari:male'].upper.y, [-4, 12]);
  rangeOf(height).value = '4'; rangeOf(height).oninput();
  assert.equal(+height.children[4].textContent, 4);

  // Right-eye spline fields used to be read by index in the wrong order
  // whenever bend was interleaved with point controls.
  for (const key of ['mao-ao:male', 'engh-sho:female', 'tletingan:male']) {
    sandbox.window.HobunjiEyeEditor.select(key);
    byId('mirrored').checked = false; byId('mirrored').onchange();
    byId('side').value = 'right'; byId('side').onchange();
    const kind = key.startsWith('tletingan') ? 'stripe' : 'spline';
    const spec = Shapes.limitsForSide(kind, geometry[kind][key], limits[kind][key], 'right');
    const expected = [];
    spec.points.forEach((point, i) => {
      if (point) expected.push(point.x, [-point.y[1], -point.y[0]]);
      if (i === 1 && spec.bend) expected.push(spec.bend);
    });
    for (const id of ['thickness', 'tip']) if (spec[id]) expected.push(spec[id]);
    if (spec.ends) expected.push(...spec.ends);
    assert.equal(rows().length, expected.length);
    rows().forEach((row, i) => {
      const range = rangeOf(row), [min, max] = expected[i];
      assert.ok(Math.abs(+range.min - min) < 1e-9);
      assert.ok(Math.abs(+range.max - max) < 1e-9);
      assert.equal(row.children[1].disabled, true, 'right-eye limits are derived and read-only');
      if (max > min) assert.ok(Math.abs((max - min) / range.step - Math.round((max - min) / range.step)) < 1e-8);
      range.fire('focus');
    });
  }
  console.log('standalone eye limits: upward display and raw export, right-eye field mapping, focus cues passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
