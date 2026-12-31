// Curve bend: reshapes any band painted into any sprite (chest wrap, necklace, stomach armor, belt, brim)
// along a seven-node curve, affecting only pixels within a radius of it, scaled by a weight.
// Self-contained overlay: it edits a PNG and hands it back, without touching the species-fit pipeline.
(function (global) {
  'use strict';
  const Spline = () => global.ClothingHeadbandSpline;

  // Per-column height of the curve, in pixels. Ends are held flat past the outer nodes.
  function columns(nodes, width, height) {
    const points = [];
    for (let i = 0; i <= 120; i++) points.push(Spline().curveAt(nodes, i / 20));
    const out = new Float32Array(width);
    for (let x = 0, i = 0; x < width; x++) {
      const u = x / (width - 1);
      while (i < points.length - 2 && points[i + 1].x < u) i++;
      const a = points[i], b = points[i + 1];
      const t = Math.max(0, Math.min(1, (u - a.x) / (b.x - a.x || 1)));
      out[x] = (a.y + (b.y - a.y) * t) * (height - 1);
    }
    return out;
  }

  // Moves the band drawn along `source` onto `target`. radius is in sprite pixels, weight 0..1.
  function warp(rgba, width, height, source, target, radius, weight) {
    const from = columns(source, width, height), to = columns(target, width, height);
    const out = new Uint8ClampedArray(rgba);
    for (let x = 0; x < width; x++) {
      const shift = (from[x] - to[x]) * weight;
      for (let y = 0; y < height; y++) {
        const u = Math.min(1, Math.abs(y - to[x]) / Math.max(1, radius));
        const move = shift * (1 - u * u * (3 - 2 * u));
        if (Math.abs(move) < 1e-3) continue; // Untouched pixels stay byte-identical.
        const sy = Math.max(0, Math.min(height - 1, y + move));
        const y0 = Math.floor(sy), y1 = Math.min(height - 1, y0 + 1), f = sy - y0;
        const a = (y0 * width + x) * 4, b = (y1 * width + x) * 4, o = (y * width + x) * 4;
        const alpha = rgba[a + 3] * (1 - f) + rgba[b + 3] * f;
        for (let c = 0; c < 3; c++) // Premultiplied, so transparent neighbours don't darken the edge.
          out[o + c] = alpha ? (rgba[a + c] * rgba[a + 3] * (1 - f) + rgba[b + c] * rgba[b + 3] * f) / alpha : 0;
        out[o + 3] = alpha;
      }
    }
    return out;
  }

  // Swaps x and y, so a top-to-bottom band can be bent with the same left-to-right curve.
  function transpose(rgba, width, height) {
    const out = new Uint8ClampedArray(rgba.length);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
      out.set(rgba.subarray((y * width + x) * 4, (y * width + x) * 4 + 4), (x * height + y) * 4);
    return out;
  }
  function bend(rgba, width, height, source, target, radius, weight, vertical) {
    if (!vertical) return warp(rgba, width, height, source, target, radius, weight);
    return transpose(warp(transpose(rgba, width, height), height, width, source, target, radius, weight), height, width);
  }

  global.ClothingCurveBend = Object.freeze({ warp, bend });
  if (typeof document === 'undefined') return;

  // ---- Editor overlay ----
  // Curve points are stored along/across the band: x runs along it, y is the offset being bent. For a
  // vertical band that is the image transposed, so only the screen mapping below needs to know.
  const KEY = 'hobunji_curve_bend_v2:';
  const S = { image: null, name: '', source: null, target: null, vertical: false, undo: [], drag: null, crop: null, zoom: 8, load: 0, sprites: [] };
  let ui = null;

  const docsBase = () => new URL(String(document.getElementById('repo')?.value || '../../').replace(/\/?$/, '/'), location.href);
  const span = () => S.vertical ? { along: S.image.height, across: S.image.width } : { along: S.image.width, across: S.image.height };
  const clone = nodes => nodes.map(p => ({ ...p }));

  // A straight line across the middle of the painted area; the user drags it onto whatever band they want.
  function defaults() {
    const { along, across } = span(), c = S.crop;
    const from = S.vertical ? c.y : c.x, length = S.vertical ? c.h : c.w;
    const middle = S.vertical ? c.x + c.w / 2 : c.y + c.h / 2;
    return Array.from({ length: 7 }, (_, i) => ({ x: (from + length * (0.08 + 0.14 * i)) / (along - 1), y: middle / (across - 1) }));
  }

  function build() {
    const root = document.createElement('div');
    root.id = 'curveBend';
    root.style.cssText = 'position:fixed;inset:0;z-index:50;background:var(--bg);overflow:auto;padding:10px;display:none';
    root.innerHTML = `<div class="panel" style="max-width:900px;margin:auto">
      <div class="row"><h2 style="margin:0;align-self:center">Curve bend</h2><button id="cbClose" type="button" style="flex:0">Close</button></div>
      <div class="row" style="margin:8px 0">
        <input id="cbFilter" type="search" placeholder="Filter sprites (torso, necklace, mao-ao…)" aria-label="Filter sprites">
        <select id="cbSprite" aria-label="Sprite"></select>
        <label class="small" style="align-self:center">Or open a PNG <input id="cbFile" type="file" accept="image/png"></label>
      </div>
      <div class="row">
        <div class="field"><label for="cbEdit">Dragging moves</label><select id="cbEdit">
          <option value="source">Where the band is now (orange)</option>
          <option value="target">Where it should go (cyan)</option></select></div>
        <div class="field"><label for="cbDirection">The band runs</label><select id="cbDirection">
          <option value="across">Left to right</option><option value="down">Top to bottom</option></select></div>
      </div>
      <div class="small">First lay the orange curve on the band: drag a point, or drag the line to move the whole curve. Then switch to cyan and shape it.</div>
      <div class="field"><label for="cbRadius">Radius: <span id="cbRadiusValue"></span> px</label><input id="cbRadius" type="range" min="2" max="120" step="1" value="30"></div>
      <div class="field"><label for="cbWeight">Weight: <span id="cbWeightValue"></span>%</label><input id="cbWeight" type="range" min="0" max="100" step="1" value="100"></div>
      <div class="row"><button id="cbMatch" type="button">Copy orange to cyan</button><button id="cbFlat" type="button">Flatten cyan</button><button id="cbReset" type="button">Reset points</button></div>
      <div class="row" style="margin-top:6px"><button id="cbApply" type="button">Apply, bend another</button><button id="cbUndo" type="button">Undo apply</button><button id="cbSave" type="button">Download PNG</button></div>
      <label class="small"><input id="cbGuides" type="checkbox" checked> Show points and radius</label>
      <div id="cbStatus" class="status" style="margin:6px 0" aria-live="polite"></div>
      <div class="shell" style="min-height:0"><canvas id="cbCanvas"></canvas></div></div>`;
    document.body.appendChild(root);
    ui = { root };
    for (const el of root.querySelectorAll('[id]')) ui[el.id.slice(2, 3).toLowerCase() + el.id.slice(3)] = el;
    ui.close.onclick = () => { root.style.display = 'none'; };
    ui.filter.oninput = fillSprites;
    ui.sprite.onchange = () => { if (ui.sprite.value) loadSprite(ui.sprite.value); };
    ui.file.onchange = () => { const file = ui.file.files?.[0]; if (file) setImage(URL.createObjectURL(file), file.name); };
    ui.radius.oninput = ui.weight.oninput = () => { save(); draw(); };
    ui.edit.onchange = ui.guides.onchange = draw;
    ui.direction.onchange = () => {
      S.vertical = ui.direction.value === 'down';
      if (!S.image) return;
      S.source = defaults(); S.target = clone(S.source); save(); draw();
    };
    ui.match.onclick = () => { if (S.image) { S.target = clone(S.source); save(); draw(); } };
    ui.flat.onclick = () => {
      if (!S.image) return;
      const mean = S.target.reduce((sum, p) => sum + p.y, 0) / S.target.length;
      S.target = S.target.map(p => ({ x: p.x, y: mean })); save(); draw();
    };
    ui.reset.onclick = () => { if (S.image) { S.source = defaults(); S.target = clone(S.source); save(); draw(); } };
    ui.apply.onclick = () => {
      if (!S.image) return;
      S.undo.push({ image: S.image, source: S.source, target: S.target });
      S.image = new ImageData(bent(), S.image.width, S.image.height);
      S.source = clone(S.target); save(); draw();
    };
    ui.undo.onclick = () => { const last = S.undo.pop(); if (last) { Object.assign(S, last); save(); draw(); } };
    ui.save.onclick = () => {
      if (!S.image) return;
      toCanvas(bent()).toBlob(blob => {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = S.name.split('/').pop().replace(/\.png$/i, '') + '_bent.png';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1500);
      });
    };
    bindPointer(ui.canvas);
  }

  function bindPointer(c) {
    const at = event => { // Pointer position in along/across pixels.
      const box = c.getBoundingClientRect();
      const x = S.crop.x + (event.clientX - box.left) / box.width * S.crop.w;
      const y = S.crop.y + (event.clientY - box.top) / box.height * S.crop.h;
      return S.vertical ? { x: y, y: x } : { x, y };
    };
    const move = event => {
      if (!S.drag) return;
      const which = ui.edit.value, p = at(event), { along, across } = span();
      if (S.drag.node >= 0) {
        S[which] = Spline().dragNode(S[which], S.drag.node, p.x / (along - 1), p.y / (across - 1), along, across);
      } else { // Whole curve: clamp the shared offset so the shape is never squashed.
        const limit = (values, delta) => Math.max(-Math.min(...values), Math.min(1 - Math.max(...values), delta));
        const dx = limit(S.drag.start.map(n => n.x), (p.x - S.drag.from.x) / (along - 1));
        const dy = limit(S.drag.start.map(n => n.y), (p.y - S.drag.from.y) / (across - 1));
        S[which] = S.drag.start.map(n => ({ x: n.x + dx, y: n.y + dy }));
      }
      draw();
    };
    c.onpointerdown = event => {
      if (!S.image) return;
      const p = at(event), nodes = S[ui.edit.value], { along, across } = span();
      const reach = 24 * S.crop.w / c.getBoundingClientRect().width; // A fingertip, whatever the zoom.
      const far = n => Math.hypot(n.x * (along - 1) - p.x, n.y * (across - 1) - p.y);
      const node = nodes.reduce((best, n, i) => far(n) < far(nodes[best]) ? i : best, 0);
      if (far(nodes[node]) <= reach) S.drag = { node };
      else {
        let near = Infinity;
        for (let i = 0; i <= 120; i++) near = Math.min(near, far(Spline().curveAt(nodes, i / 20)));
        if (near > reach) return;
        S.drag = { node: -1, from: p, start: clone(nodes) };
      }
      c.setPointerCapture(event.pointerId); move(event);
    };
    c.onpointermove = move;
    c.onpointerup = c.onpointercancel = () => { if (S.drag) { S.drag = null; save(); } };
  }

  function save() {
    try { localStorage.setItem(KEY + S.name, JSON.stringify({ source: S.source, target: S.target, vertical: S.vertical, radius: +ui.radius.value, weight: +ui.weight.value })); }
    catch (_) { /* Storage full or blocked: editing still works for this visit. */ }
  }
  function restore() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY + S.name)); } catch (_) { /* Ignore a damaged entry. */ }
    const ok = saved && Spline().valid(saved.source) && Spline().valid(saved.target);
    S.vertical = ok ? !!saved.vertical : false;
    ui.direction.value = S.vertical ? 'down' : 'across';
    S.source = ok ? saved.source : defaults();
    S.target = ok ? saved.target : clone(S.source);
    ui.radius.value = ok ? saved.radius : 30;
    ui.weight.value = ok ? saved.weight : 100;
    ui.edit.value = ok ? 'target' : 'source';
  }

  function setImage(url, name) {
    const load = ++S.load, image = new Image();
    image.crossOrigin = 'anonymous'; // Required: the pixels are read back from a canvas.
    ui.status.textContent = 'Loading ' + name + '…';
    image.onload = () => {
      if (load !== S.load) return;
      const canvas = document.createElement('canvas');
      canvas.width = image.width; canvas.height = image.height;
      const g = canvas.getContext('2d'); g.drawImage(image, 0, 0);
      S.image = g.getImageData(0, 0, image.width, image.height);
      S.name = name; S.undo = [];
      let x0 = image.width, y0 = image.height, x1 = -1, y1 = -1; // Zoom to the painted area.
      for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
        if (S.image.data[(y * image.width + x) * 4 + 3] < 16) continue;
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      }
      if (x1 < 0) { x0 = 0; y0 = 0; x1 = image.width - 1; y1 = image.height - 1; }
      x0 = Math.max(0, x0 - 16); y0 = Math.max(0, y0 - 16); // Margin leaves room to bend past the art.
      S.crop = { x: x0, y: y0, w: Math.min(image.width, x1 + 17) - x0, h: Math.min(image.height, y1 + 17) - y0 };
      S.zoom = Math.max(1, Math.min(8, Math.floor(1600 / Math.max(S.crop.w, S.crop.h))));
      restore(); draw();
      ui.status.textContent = name + ' · ' + image.width + '×' + image.height;
    };
    image.onerror = () => { if (load === S.load) ui.status.textContent = 'Could not load ' + name + '.'; };
    image.src = url;
  }
  const loadSprite = path => setImage(new URL(path, docsBase()).href, path);

  const bent = () => bend(S.image.data, S.image.width, S.image.height, S.source, S.target, +ui.radius.value, ui.weight.value / 100, S.vertical);
  function toCanvas(rgba) {
    const canvas = document.createElement('canvas');
    canvas.width = S.image.width; canvas.height = S.image.height;
    canvas.getContext('2d').putImageData(new ImageData(rgba, canvas.width, canvas.height), 0, 0);
    return canvas;
  }

  function draw() {
    ui.radiusValue.textContent = ui.radius.value;
    ui.weightValue.textContent = ui.weight.value;
    ui.undo.disabled = !S.undo.length;
    if (!S.image) return;
    const c = ui.canvas, { x, y, w, h } = S.crop, zoom = S.zoom, { along, across } = span();
    c.width = w * zoom; c.height = h * zoom; c.style.width = '100%';
    c.style.maxWidth = c.width + 'px'; c.style.maxHeight = 'none';
    const g = c.getContext('2d');
    g.fillStyle = '#8a6a90'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(toCanvas(bent()), x, y, w, h, 0, 0, c.width, c.height);
    if (!ui.guides.checked) return;
    const screen = (p, offset = 0) => {
      const a = p.x * (along - 1), b = p.y * (across - 1) + offset;
      return S.vertical ? [(b - x) * zoom, (a - y) * zoom] : [(a - x) * zoom, (b - y) * zoom];
    };
    const unit = c.width / (c.clientWidth || c.width); // Keeps handles finger-sized on narrow screens.
    const trace = (nodes, offset, colour, lineWidth) => {
      g.beginPath(); g.strokeStyle = colour; g.lineWidth = lineWidth * unit;
      for (let i = 0; i <= 120; i++) g[i ? 'lineTo' : 'moveTo'](...screen(Spline().curveAt(nodes, i / 20), offset));
      g.stroke();
    };
    for (const side of [-1, 1]) trace(S.target, side * ui.radius.value, 'rgba(69,195,255,.45)', 1);
    for (const [which, colour] of [['source', '#ffb84a'], ['target', '#45c3ff']]) {
      const active = ui.edit.value === which;
      trace(S[which], 0, colour, active ? 2 : 1);
      for (const node of S[which]) {
        g.beginPath(); g.fillStyle = colour; g.arc(...screen(node), (active ? 7 : 3) * unit, 0, 7); g.fill();
      }
    }
  }

  const assetPath = url => { const path = String(url).replace(/^\.\//, ''); return path.startsWith('assets/') ? path : 'assets/' + path; };
  function fillSprites() {
    const words = ui.filter.value.toLowerCase().split(/\s+/).filter(Boolean);
    const shown = S.sprites.filter(path => words.every(word => path.toLowerCase().includes(word)));
    ui.sprite.replaceChildren(new Option(shown.length + ' sprites: choose one', ''),
      ...shown.map(path => new Option(path.replace(/^assets\//, ''), path)));
    if (shown.includes(S.name)) ui.sprite.value = S.name;
  }

  // Every species body layer and every image any cosmetic names, so new items appear without editing this list.
  async function listSprites() {
    const base = docsBase(), paths = new Set();
    const json = async path => (await fetch(new URL(path, base))).json();
    const each = async (folder, visit) => {
      const entries = (await json(folder + 'index.json')).entries || [];
      const files = [...new Set(entries.map(entry => String(entry.path).replace(/^\.\//, '')))];
      let next = 0;
      await Promise.all(Array.from({ length: 8 }, async () => {
        while (next < files.length) {
          try { visit(await json(folder + files[next++])); } catch (_) { /* One broken config only loses its own sprites. */ }
        }
      }));
    };
    const images = value => {
      if (typeof value === 'string') { if (/\.png$/i.test(value)) paths.add(assetPath(value)); }
      else if (value && typeof value === 'object') Object.values(value).forEach(images);
    };
    await Promise.all([each('config/species/', images), each('config/cosmetics/', images)]);
    S.sprites = [...paths].sort();
    fillSprites();
  }

  async function open(wanted) {
    if (!ui) build();
    ui.root.style.display = 'block';
    if (wanted || !S.image) loadSprite(wanted || 'assets/portraitsprites/torso-behind_mao-ao_f.png');
    if (S.sprites.length) return;
    try { await listSprites(); }
    catch (error) { ui.status.textContent = 'Could not list sprites: ' + error.message + '. You can still open a PNG.'; }
  }

  document.getElementById('openCurveBend')?.addEventListener('click', () => open());
  // ?bend=assets/<...>.png opens straight to that sprite.
  const link = new URLSearchParams(location.search).get('bend');
  if (link && /^assets\/[\w'\-./]+\.png$/.test(link) && !link.includes('..')) open(link);
})(typeof window !== 'undefined' ? window : globalThis);
