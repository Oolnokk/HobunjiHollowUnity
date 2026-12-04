// Opt-in WebGL error trap: names the exact object behind GL errors such as
// "GL_INVALID_ENUM: glDrawElements" that the browser console reports without context.
// Enable with ?glErrorTrap=1, localStorage['hobunji.glErrorTrap']='1', or GlErrorTrap.enable().
// While enabled it calls gl.getError() after every draw (slow, diagnostics only) and records the
// three.js object, geometry and material of each distinct failing draw. Results show in a small
// on-screen panel, in the Pixel Probe report, and via GlErrorTrap.records().
(() => {
  'use strict';
  if (window.GlErrorTrap) return;

  const STORAGE_KEY = 'hobunji.glErrorTrap';
  const MAX_RECORDS = 8;
  const VALID_INDEX_TYPES = new Set([0x1401, 0x1403, 0x1405]); // UNSIGNED_BYTE / UNSIGNED_SHORT / UNSIGNED_INT.
  const ERROR_NAMES = { 0x0500: 'INVALID_ENUM', 0x0501: 'INVALID_VALUE', 0x0502: 'INVALID_OPERATION', 0x0505: 'OUT_OF_MEMORY', 0x0506: 'INVALID_FRAMEBUFFER_OPERATION', 0x9242: 'CONTEXT_LOST_WEBGL' };
  const records = [];
  const seen = new Set();
  const drawStack = []; // renderBufferDirect can nest (e.g. a stencil mask drawn from another mesh's onBeforeRender).
  let enabled = false, installed = false, pollTimer = null, panel = null;
  let errorCount = 0, drawCount = 0;

  function wanted() {
    try {
      if (new URLSearchParams(location.search).get('glErrorTrap') === '1') return true;
      return localStorage.getItem(STORAGE_KEY) === '1';
    } catch (_) { return false; }
  }

  function arrayName(attribute) {
    const array = attribute?.array ?? attribute?.data?.array;
    return array ? array.constructor?.name || typeof array : 'none';
  }

  function describe(entry, call) {
    const object = entry?.object || null, geometry = entry?.geometry || null, material = entry?.material || null;
    const chain = [];
    for (let node = object; node && chain.length < 8; node = node.parent) chain.push(node.name || node.type || '?');
    const index = geometry?.index || null;
    const attributes = geometry?.attributes ? Object.keys(geometry.attributes).map(key => `${key}:${arrayName(geometry.attributes[key])}/${geometry.attributes[key].itemSize}`).join(',') : '';
    const stack = String(new Error().stack || '').split('\n').slice(3, 11).map(line => line.trim()).join(' | ');
    return {
      error: ERROR_NAMES[call.error] || `0x${call.error.toString(16)}`,
      call: call.fn, mode: call.mode, indexType: call.type, count: call.count, offset: call.offset, instances: call.instances,
      invalidIndexType: call.type != null && !VALID_INDEX_TYPES.has(call.type),
      object: object ? `${object.name || '(unnamed)'} [${object.type}]` : '(outside renderBufferDirect)',
      chain: chain.join(' < '),
      material: material ? `${material.type}:${material.name || ''}${material.wireframe ? ' wireframe' : ''}` : '-',
      geometry: geometry ? `${geometry.type} index=${index ? `${arrayName(index)}x${index.count}` : 'none'} drawRange=${geometry.drawRange?.start ?? 0}+${geometry.drawRange?.count ?? 'all'}` : '-',
      attributes,
      group: entry?.group ? `${entry.group.start}+${entry.group.count}#${entry.group.materialIndex}` : '-',
      userData: object ? Object.keys(object.userData || {}).slice(0, 12).join(',') : '',
      nested: drawStack.length > 1,
      stack,
      live: object, // Inspect in devtools: GlErrorTrap.records()[0].live
    };
  }

  function note(call) {
    errorCount++;
    const entry = drawStack[drawStack.length - 1];
    const key = `${call.error}|${call.fn}|${entry?.object?.uuid || 'none'}|${entry?.material?.uuid || ''}`;
    if (seen.has(key) || records.length >= MAX_RECORDS) return;
    seen.add(key);
    const record = describe(entry, call);
    records.push(record);
    console.warn('[GlErrorTrap]', record.error, record.call, record.object, record);
    renderPanel();
  }

  function wrapDraw(gl, fn, hasIndexType) {
    const original = gl[fn];
    if (typeof original !== 'function') return;
    gl[fn] = function trappedDraw(...args) {
      if (!enabled) return original.apply(this, args);
      drawCount++;
      const result = original.apply(this, args);
      const error = gl.getError();
      if (error) {
        note({ fn, error, mode: args[0], count: args[1], type: hasIndexType ? args[2] : null,
          offset: hasIndexType ? args[3] : args[1], instances: fn.endsWith('Instanced') ? args[hasIndexType ? 4 : 3] : null });
      }
      return result;
    };
  }

  function install() {
    const renderer = window.__hobunjiGameRenderer;
    const gl = renderer?.getContext?.();
    if (!renderer || !gl || typeof renderer.renderBufferDirect !== 'function') return false;
    gl.getError(); // Drop any error raised before the trap existed.
    const direct = renderer.renderBufferDirect;
    renderer.renderBufferDirect = function trappedRenderBufferDirect(camera, scene, geometry, material, object, group) {
      if (!enabled) return direct.apply(this, arguments);
      drawStack.push({ object, geometry, material, group });
      try { return direct.apply(this, arguments); } finally { drawStack.pop(); }
    };
    wrapDraw(gl, 'drawElements', true);
    wrapDraw(gl, 'drawElementsInstanced', true);
    wrapDraw(gl, 'drawArrays', false);
    wrapDraw(gl, 'drawArraysInstanced', false);
    installed = true;
    renderPanel(); // Always visible while on: the per-draw getError() stalls the GPU, so a forgotten persisted trap must never be silent.
    return true;
  }

  function renderPanel() {
    if (!document.body) return;
    if (!panel) {
      panel = document.createElement('pre');
      panel.id = 'glErrorTrapPanel';
      panel.style.cssText = 'position:fixed;left:6px;bottom:6px;z-index:100000;max-width:70vw;max-height:45vh;overflow:auto;white-space:pre-wrap;background:#1a0f14e6;color:#fff;padding:8px;font:11px/1.35 monospace;border:1px solid #ff6b6baa;pointer-events:auto';
      document.body.appendChild(panel);
    }
    panel.textContent = format() + '\n(GL error trap slows rendering; turn off with GlErrorTrap.disable() and reload)'; // Written on install and when a new distinct record arrives.
  }

  function format() {
    if (!enabled && !records.length) return '';
    const head = `GL error trap: ${enabled ? (installed ? 'on' : 'waiting for renderer') : 'off'} draws=${drawCount} errors=${errorCount} distinct=${records.length}`;
    return [head, ...records.map((r, i) => `  [${i}] ${r.error} ${r.call}(mode=${r.mode} type=${r.indexType}${r.invalidIndexType ? ' INVALID' : ''} count=${r.count}) object=${r.object} material=${r.material} geometry=${r.geometry} group=${r.group} nested=${r.nested}\n      chain: ${r.chain}\n      attrs: ${r.attributes}\n      userData: ${r.userData}\n      stack: ${r.stack}`)].join('\n');
  }

  function enable({ persist = false } = {}) {
    enabled = true;
    if (persist) { try { localStorage.setItem(STORAGE_KEY, '1'); } catch (_) { /* private mode */ } }
    if (!installed && !install() && !pollTimer) {
      pollTimer = setInterval(() => { if (install()) { clearInterval(pollTimer); pollTimer = null; } }, 500);
    }
    return true;
  }

  function disable() {
    enabled = false;
    try { localStorage.removeItem(STORAGE_KEY); } catch (_) { /* private mode */ }
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    panel?.remove(); panel = null;
  }

  window.GlErrorTrap = Object.freeze({ enable, disable, format, records: () => records.slice(), isEnabled: () => enabled });
  if (wanted()) enable();
})();
