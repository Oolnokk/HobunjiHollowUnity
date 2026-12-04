'use strict';

// Load the whole shipped module with a minimal DOM. Closure access is
// test-only and centralized until these formatters gain public provider seams.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..'); // Locate production scripts regardless of the working directory.
const source = fs.readFileSync(path.join(root, 'docs/js/pixel-probe.js'), 'utf8'); // No regex extraction of function bodies.
const closureHooks = {
  schedulerLines: '_pixelProbeSchedulerLines',
  animalSleepLines: '_pixelProbeAnimalSleepLines',
  renderScene: '_pixelProbeRenderScene',
  currentFacing: '_pixelProbeCurrentFacingDebug',
  facingTraceLine: '_pixelProbeFacingTraceLine',
  localShoulderPet: '_pixelProbeLocalShoulderPet',
};
const end = /\}\)\(\);\s*$/; // Instrument only the closing IIFE boundary.
assert(end.test(source), 'Pixel Probe fixture requires the module closure boundary');
const instrumented = source.replace(end, 'window.__pixelProbeTest = {' +
  Object.entries(closureHooks).map(([key, fn]) => key + ': ' + fn).join(', ') + '}; })();');

function buildPixelProbe({ window = {}, deps, THREE = {}, document, now = () => 17 } = {}) {
  const context = vm.createContext({
    window,
    THREE: { Raycaster: class {}, ...THREE },
    performance: { now },
    document: document || { getElementById: () => null },
  });
  vm.runInContext(instrumented, context, { filename: 'pixel-probe.js' });
  if (deps) window.PixelProbe.init(deps);
  return { window, context, hooks: window.__pixelProbeTest };
}

module.exports = { buildPixelProbe, source };
