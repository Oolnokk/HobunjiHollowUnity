// One event-driven sprite preview for every smithy and foundry recipe/treatment.
(() => {
  'use strict';
  const entries = new Map(); // Current render's selectable rows; rebuilt with the list.
  const imageUrls = new WeakMap(); // Reuse encoded, tightly framed recolorer canvases without retaining old textures.
  let selected = null; // Stable row key survives ordinary shop rerenders.
  let choice = undefined; // Unsaved treatment selector, separate from authoritative saved placement.
  let serial = 0; // Invalidates old asynchronous recolors.
  let host = null; // Only installed in the real split-pane shop.
  let displayed = null; // Last requested visual signature; no duplicate work for focus/pointer events.
  let first = null; // Default if the previous selection no longer exists.
  function begin() {
    host = document.getElementById('smithyItemPreview');
    entries.clear();
    first = null;
    choice = undefined;
    displayed = null;
    serial++;
    return !!host;
  }
  function reset() {
    selected = null;
    begin();
  }
  function imageUrl(canvas) {
    if (imageUrls.has(canvas)) return imageUrls.get(canvas);
    let output = canvas; // Crop transparent padding once per returned canvas, so the motif remains legible in a narrow column.
    const context = canvas.getContext?.('2d');
    if (context && canvas.width && canvas.height) {
      try {
        const { width, height } = canvas;
        const pixels = context.getImageData(0, 0, width, height).data;
        let left = width, top = height, right = -1, bottom = -1;
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          if (!pixels[(y * width + x) * 4 + 3]) continue;
          left = Math.min(left, x); right = Math.max(right, x);
          top = Math.min(top, y); bottom = Math.max(bottom, y);
        }
        if (right >= left && bottom >= top && (right-left+1 < width || bottom-top+1 < height)) {
          output = document.createElement('canvas');
          output.width = right-left+1; output.height = bottom-top+1;
          output.getContext('2d').drawImage(canvas, left, top, output.width, output.height, 0, 0, output.width, output.height);
        }
      } catch { output = canvas; } // Tainted or non-readable art still uses the original image where possible.
    }
    const url = output.toDataURL('image/png');
    imageUrls.set(canvas, url);
    return url;
  }
  // The authoring tool already computes the complete flail's rest pose from the real
  // rig. Reuse it with the runtime's per-metal-layer treatment, rather than showing
  // only the haft (the head is often where a verdigris pattern matters most).
  async function renderVisual(visual) {
    const recolor = window.ToolMetalRecolor.getRecoloredCanvas;
    const base = await recolor(visual.sprite, visual.options);
    const flail = visual.assembly?.flail;
    if (!flail) return base;
    const api = window.ModularWeapons;
    const draw = window.ModularWeaponFullAssembly;
    if (!api || !draw) throw Error('Full weapon preview renderer is unavailable');
    const load = async layer => {
      if (layer.material === 'metal') return recolor(layer.sprite, visual.options);
      const source = await api.loadImage(layer.sprite);
      if (layer.material !== 'marker') return source;
      return window.HobunjiLayeredWeaponEffects?.recolorMarker?.(source, layer.sourceHex, layer.targetHex, layer.markerReferenceValue) || source;
    };
    const chain = { ...flail.chain, sprite: flail.chain.sprite || 'assets/objectsprites/rope_long.png' };
    const [connector, ...heads] = await Promise.all([load(chain), ...flail.head.layers.map(load)]);
    const plan = draw.layout(visual.assembly, base, connector,
      flail.head.modularOutline ? heads.map(image => api.outlinedImage(image)) : heads);
    const canvas = document.createElement('canvas');
    draw.render(canvas, plan, false); // No editor guides or animation; show the actual rest-pose artwork.
    return canvas;
  }
  function refresh() {
    if (!host) return;
    const entry = entries.get(selected);
    const name = host.querySelector('#smithyPreviewName');
    const image = host.querySelector('#smithyPreviewImage');
    const status = host.querySelector('#smithyPreviewStatus');
    let visual;
    try { visual = entry?.visual(choice); }
    catch (error) {
      serial++; displayed = null; image.hidden = true; image.removeAttribute('src');
      name.textContent = 'Item preview';
      status.textContent = 'Preview unavailable: ' + (error?.message || error);
      window.__farmLog?.('[smithy-preview] ' + status.textContent, 'warn');
      return;
    }
    name.textContent = visual?.label || 'Select an item';
    name.parentElement?.scrollTo?.(0, 0); // A newly selected long caption starts at its first line.
    status.scrollTop = 0;
    image.alt = visual?.label || '';
    if (!visual?.sprite) {
      serial++; displayed = null; image.hidden = true; image.removeAttribute('src');
      status.textContent = entry ? 'No preview artwork for this item.' : 'Select a recipe or treatment.';
      return;
    }
    const signature = JSON.stringify([selected, visual.sprite, visual.options, visual.label, visual.note, visual.assembly || null]);
    if (signature === displayed) return;
    displayed = signature;
    const request = ++serial; // A slower previous roll must never replace the newest frame.
    image.hidden = true; image.removeAttribute('src');
    status.textContent = 'Preparing preview…';
    Promise.resolve().then(() => {
      if (request !== serial) return null;
      return renderVisual(visual);
    }).then(canvas => {
      if (request !== serial) return;
      if (!canvas) throw Error('No image returned');
      image.src = imageUrl(canvas);
      image.hidden = false;
      status.textContent = visual.note || '';
    }).catch(error => {
      if (request !== serial) return;
      displayed = null;
      status.textContent = 'Preview unavailable: ' + (error?.message || error);
      window.__farmLog?.('[smithy-preview] ' + status.textContent, 'warn');
    });
  }
  function activate(key, nextChoice, force = false) {
    if (!host || !entries.has(key)) return;
    if (selected === key && nextChoice === undefined && !force) return;
    if (selected !== key || force || nextChoice !== undefined) choice = nextChoice;
    if (selected !== key) {
      entries.get(selected)?.row.classList?.remove('smithy-preview-selected');
      selected = key;
      entries.get(key).row.classList?.add('smithy-preview-selected');
    }
    refresh();
  }
  function register(row, key, visual) {
    if (!host) return false;
    entries.set(key, { row, visual });
    if (first === null) first = key;
    const select = () => { if (entries.get(key)?.row === row) activate(key); };
    row.addEventListener('focusin', select);
    row.addEventListener('hobunji-controller-focus', select); // The game's controller can focus controls without a native focus transition.
    row.addEventListener('pointerdown', select);
    row.addEventListener('click', select); // Synthetic/controller click may not produce pointerdown or focus.
    if (!row.querySelector('button:not([disabled]), select:not([disabled]), input:not([disabled])')) row.tabIndex = 0;
    return true;
  }
  function finish() {
    if (!host) return;
    if (!entries.has(selected)) selected = first;
    entries.get(selected)?.row.classList?.add('smithy-preview-selected');
    refresh();
  }
  // Small, cropped picture of an item for the smith's picker grids. Same
  // renderer as the big preview, so a thumbnail shows the item's real finish.
  const thumbnails = new Map(); // signature → Promise<data URL>; bounded, oldest evicted.
  function thumbnail(visual) {
    if (!visual?.sprite || !window.ToolMetalRecolor?.getRecoloredCanvas) return Promise.resolve(null);
    const signature = JSON.stringify([visual.sprite, visual.options, visual.assembly || null]);
    if (!thumbnails.has(signature)) {
      const promise = renderVisual(visual).then(imageUrl).catch(() => { thumbnails.delete(signature); return null; });
      thumbnails.set(signature, promise);
      if (thumbnails.size > 96) thumbnails.delete(thumbnails.keys().next().value);
    }
    return thumbnails.get(signature);
  }
  function choose(key, value) { activate(key, value, true); }
  function saved(key) { activate(key, undefined, true); } // Read the just-committed pattern, never the stale dropdown selection.
  window.SmithyItemPreview = Object.freeze({ begin, reset, register, finish, choose, saved, thumbnail });
})();
