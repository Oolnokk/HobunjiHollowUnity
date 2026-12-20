'use strict';

// Full-run2 stance toggle and leg squish box for the authored shoulder (perch) pose.
// The box always spans the whole image width, from a chosen top line to the
// bottom edge. Rows inside it are compressed toward that top line by the
// squish factor, so long legs tuck up under the body while the head/body above
// the line stay pixel-identical. Gameplay applies the same transform through
// AnimalShoulderSpline.applyLegSquishToCanvas (js/animal-shoulder-spline.js),
// so this preview and the in-game perch agree. Only the non-split shoulder
// frame is squished (split-frame species keep their two-layer art).
(function installLegSquishBox() {
  const api = window.AnimalShoulderSpline;
  const anchor = $('shoulderRestUseRun1')?.closest('label');
  if (!api?.applyLegSquishToCanvas || !anchor) return;

  const wrap = document.createElement('div');
  wrap.id = 'shoulderLegSquishWrap';
  wrap.innerHTML = `
    <label class="row" style="justify-content:flex-start"><input id="shoulderRestUseRun2" type="checkbox"> Use full run2 stance (overrides run1)</label>
    <label class="row" style="justify-content:flex-start"><input id="shoulderLegSquishEnabled" type="checkbox"> Squish legs (box from top line to bottom)</label>
    <div class="row"><button id="shoulderLegSquishDraw" type="button">Draw squish box</button><button id="shoulderLegSquishClear" type="button">Clear squish</button></div>
    <label>Leg squish height <span id="shoulderLegSquishFactorLabel">60%</span><input id="shoulderLegSquishFactor" type="range" min="5" max="100" step="1" value="60"></label>
    <div id="shoulderLegSquishStatus" class="hint">Draw squish box, then tap or drag on the sprite where the legs start. The box covers the whole width from there down.</div>`;
  anchor.insertAdjacentElement('afterend', wrap);

  const run2Toggle = $('shoulderRestUseRun2');
  const enabledToggle = $('shoulderLegSquishEnabled');
  const drawButton = $('shoulderLegSquishDraw');
  const clearButton = $('shoulderLegSquishClear');
  const factorSlider = $('shoulderLegSquishFactor');
  const factorLabel = $('shoulderLegSquishFactorLabel');
  const statusLine = $('shoulderLegSquishStatus');

  let squishEnabled = false;
  let squishTop = null; // Normalized top-left Y of the box's top edge.
  let picking = false;
  let drag = null;
  let squishCache = null;
  let useRun2 = false;
  let run2Image = null, run2Path = '', run2Token = 0;

  function run2PreviewPath() {
    const run = state.baseRecord?.sprites?.run;
    if (Array.isArray(run) && run[1]) return run[1];
    return window.CreatureGeneticsRender?.SPECIES?.[canonicalShoulderSpecies()]?.base?.run2 || '';
  }
  function ensureRun2Image() {
    const path = useRun2 ? run2PreviewPath() : '';
    if (!path || (run2Image && run2Path === path)) return;
    const token = ++run2Token, image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      if (token !== run2Token) return;
      run2Image = image;
      run2Path = path;
      squishCache = null;
      draw();
    };
    image.onerror = () => { if (token === run2Token) setStatus(`Could not load run2 preview frame: ${path}`, false); };
    image.src = repoSpriteUrl(path);
  }
  function wholeFrameSource(image) {
    if (!useRun2 || shoulderRestSplitFrame?.checked) return image;
    ensureRun2Image();
    return run2Image && run2Path === run2PreviewPath() ? run2Image : image; // Same-size frame; the spline and maps still use idle coordinates.
  }

  const factorValue = () => clamp(numberOr(factorSlider.value, 60), 5, 100) / 100;
  const activeSquish = () => squishEnabled && squishTop != null
    ? api.normalizeLegSquish({ enabled: true, top: squishTop, factor: factorValue() }) : null;

  function syncControls() {
    run2Toggle.checked = useRun2;
    enabledToggle.checked = squishEnabled;
    factorLabel.textContent = Math.round(factorValue() * 100) + '%';
    drawButton.classList.toggle('active', picking);
    drawButton.textContent = picking ? 'Cancel squish box' : 'Draw squish box';
    const s = activeSquish();
    statusLine.textContent = s
      ? `Legs from ${Math.round(s.top * 100)}% down are squished to ${Math.round(s.factor * 100)}% of their height.`
      : squishTop != null ? `Squish box at ${Math.round(squishTop * 100)}% is off (enable it, or set the height below 100%).`
        : 'Draw squish box, then tap or drag on the sprite where the legs start. The box covers the whole width from there down.';
  }

  function applyRaw(raw, keepRun2 = false) {
    if (!keepRun2) useRun2 = !!(raw?.useRun2 ?? raw?.shoulderRest?.useRun2);
    const squish = raw?.legSquish ?? raw?.shoulderRest?.legSquish;
    const top = Number(squish?.top), factor = Number(squish?.factor);
    squishEnabled = !!squish && squish.enabled !== false && Number.isFinite(top);
    squishTop = Number.isFinite(top) ? clamp(top, 0, 1) : null;
    factorSlider.value = String(Math.round(clamp(Number.isFinite(factor) ? factor : .6, .05, 1) * 100));
    picking = false;
    drag = null;
    squishCache = null;
    syncControls();
  }

  function squishedSource(image) {
    const s = activeSquish();
    if (!s || !image) return image;
    if (squishCache?.image === image && squishCache.top === s.top && squishCache.factor === s.factor) return squishCache.canvas;
    const canvas = api.applyLegSquishToCanvas(image, s);
    squishCache = { image, top: s.top, factor: s.factor, canvas };
    return canvas;
  }

  // The deformed (right) preview draws every shoulder layer through here.
  const drawShoulderLayerBeforeSquish = drawShoulderLayer;
  drawShoulderLayer = function drawShoulderLayerWithLegSquish(image, mesh) {
    const split = !!shoulderRestSplitFrame?.checked;
    return drawShoulderLayerBeforeSquish(split ? image : squishedSource(wholeFrameSource(image)), mesh);
  };

  const currentShoulderRestBeforeSquish = currentShoulderRest;
  currentShoulderRest = function currentShoulderRestWithLegSquish() {
    const rest = currentShoulderRestBeforeSquish();
    if (useRun2) rest.useRun2 = true;
    else delete rest.useRun2;
    const s = activeSquish();
    if (s) rest.legSquish = { enabled: true, top: +s.top.toFixed(4), factor: +s.factor.toFixed(4) };
    else delete rest.legSquish;
    return rest;
  };

  const normalizeShoulderRestBeforeSquish = normalizeShoulderRest;
  normalizeShoulderRest = function normalizeShoulderRestWithLegSquish(raw) {
    const rest = normalizeShoulderRestBeforeSquish(raw);
    const s = api.normalizeLegSquish(raw?.legSquish);
    if (rest && s) rest.legSquish = s;
    if (rest && raw?.useRun2) rest.useRun2 = true;
    return rest;
  };

  const applyShoulderRestConfigBeforeSquish = applyShoulderRestConfig;
  applyShoulderRestConfig = function applyShoulderRestConfigWithLegSquish(raw) {
    applyRaw(raw);
    const result = applyShoulderRestConfigBeforeSquish(raw);
    draw();
    return result;
  };

  const drawGuidesBeforeSquish = drawGuides;
  drawGuides = function drawGuidesWithLegSquish(fit) {
    drawGuidesBeforeSquish(fit);
    const top = drag ? drag.top : squishTop;
    if (!state.image || !fit || top == null || (!squishEnabled && !drag && !picking)) return;
    const s = sourceSize(), y = top * s.height, bottom = s.height;
    const squished = y + (bottom - y) * factorValue();
    paintCtx.save();
    paintCtx.translate(fit.x, fit.y);
    paintCtx.scale(fit.scale, fit.scale);
    const px = 1 / Math.max(.001, fit.scale);
    paintCtx.fillStyle = 'rgba(255,120,200,.12)';
    paintCtx.fillRect(0, y, s.width, bottom - y);
    paintCtx.strokeStyle = 'rgba(255,120,200,.95)';
    paintCtx.lineWidth = 2 * px;
    paintCtx.strokeRect(0, y, s.width, bottom - y);
    paintCtx.setLineDash([6 * px, 4 * px]);
    paintCtx.beginPath();
    paintCtx.moveTo(0, squished);
    paintCtx.lineTo(s.width, squished);
    paintCtx.stroke();
    paintCtx.setLineDash([]);
    paintCtx.fillStyle = 'rgba(255,120,200,1)';
    paintCtx.font = `bold ${12 * px}px system-ui`;
    paintCtx.textBaseline = 'bottom';
    paintCtx.fillText(`Leg squish ${Math.round(factorValue() * 100)}%`, 4 * px, y - 2 * px);
    paintCtx.restore();
  };

  // Undo/redo carries the box with the rest of the shoulder authoring state.
  const captureHistoryStateBeforeSquish = captureHistoryState;
  captureHistoryState = function captureHistoryStateWithLegSquish() {
    return { ...captureHistoryStateBeforeSquish(), shoulderUseRun2: useRun2, shoulderLegSquish: { enabled: squishEnabled, top: squishTop, factor: factorValue() } };
  };
  const historySignatureBeforeSquish = historySignature;
  historySignature = function historySignatureWithLegSquish(snapshot) {
    const q = snapshot?.shoulderLegSquish;
    return `${historySignatureBeforeSquish(snapshot)}|r2${snapshot?.shoulderUseRun2 ? 1 : 0}|lq${q?.enabled ? 1 : 0},${q?.top == null ? '-' : numberOr(q.top, 0).toFixed(4)},${numberOr(q?.factor, .6).toFixed(3)}`;
  };
  const restoreHistoryStateBeforeSquish = restoreHistoryState;
  restoreHistoryState = function restoreHistoryStateWithLegSquish(snapshot) {
    const result = restoreHistoryStateBeforeSquish(snapshot);
    applyRaw({ useRun2: !!snapshot?.shoulderUseRun2, legSquish: snapshot?.shoulderLegSquish ? { ...snapshot.shoulderLegSquish } : null });
    draw();
    return result;
  };

  function pointerTop(event) {
    const p = pointerToSource(event), s = sourceSize();
    return p && s.height ? clamp(p.y / s.height, 0, 1) : null;
  }
  function consume(event) {
    event.preventDefault();
    event.stopImmediatePropagation(); // Never paint or move a spline node while placing the box.
  }
  // Window capture runs before the paint canvas' own capture handlers.
  window.addEventListener('pointerdown', event => {
    if (!picking || event.target !== paintCanvas || drag || (event.button != null && event.button !== 0)) return;
    const top = pointerTop(event);
    if (top == null) return;
    checkpointHistory(); // One undo step for the whole drag.
    drag = { pointerId: event.pointerId, top };
    paintCanvas.setPointerCapture?.(event.pointerId);
    consume(event);
    requestDraw();
  }, true);
  window.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.top = pointerTop(event) ?? drag.top;
    consume(event);
    requestDraw();
  }, true);
  const finish = (event, cancelled) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!cancelled) {
      squishTop = pointerTop(event) ?? drag.top;
      squishEnabled = true;
    }
    drag = null;
    picking = false;
    squishCache = null;
    paintCanvas.releasePointerCapture?.(event.pointerId);
    consume(event);
    syncControls();
    if (!cancelled) setStatus(`Leg squish box starts at ${Math.round(squishTop * 100)}%. Save the preview rig or export to use it in game.`, true);
    draw();
  };
  window.addEventListener('pointerup', event => finish(event, false), true);
  window.addEventListener('pointercancel', event => finish(event, true), true);

  drawButton.addEventListener('click', () => {
    if (!state.image) return setStatus('Load an animal sprite before drawing a leg squish box.', false);
    picking = !picking;
    syncControls();
    setStatus(picking ? 'Tap or drag on the sprite where the legs start.' : 'Leg squish box tool canceled.', true);
    requestDraw();
  });
  clearButton.addEventListener('click', () => {
    checkpointHistory();
    squishEnabled = false;
    squishTop = null;
    picking = false;
    squishCache = null;
    syncControls();
    draw();
  });
  run2Toggle.addEventListener('pointerdown', () => checkpointHistory());
  run2Toggle.addEventListener('change', () => {
    useRun2 = !!run2Toggle.checked;
    squishCache = null;
    syncControls();
    draw();
  });
  enabledToggle.addEventListener('pointerdown', () => checkpointHistory());
  enabledToggle.addEventListener('change', () => {
    squishEnabled = !!enabledToggle.checked;
    if (squishEnabled && squishTop == null) {
      picking = true;
      setStatus('Tap or drag on the sprite where the legs start.', true);
    }
    squishCache = null;
    syncControls();
    draw();
  });
  factorSlider.addEventListener('pointerdown', () => checkpointHistory());
  factorSlider.addEventListener('input', () => {
    squishCache = null;
    syncControls();
    draw();
  });

  window.HobunjiLegSquishBox = { active: activeSquish, applyRaw }; // Headless checks.
  applyRaw(state.baseRecord?.headRig?.shoulderRest || null); // Part6 applied the first species before this layer existed.
})();
