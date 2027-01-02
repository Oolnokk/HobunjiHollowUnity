// Eye limits editor: preview custom neutral eyes per species and set their ranges.
(function () {
  'use strict';

  const Eyes = window.HobunjiEyeShapes;
  const ASSETS = '../../assets/';
  const STORE = 'hobunji.eyeLimitsDraft.v2';
  const VIEW = { x: 64, y: 34, scale: 8 }; // Sprite-pixel window shown on the big canvas (120×90).
  const byId = id => document.getElementById(id);

  const F = 'fightersprites/';
  const SPECIES = [
    ['kenkari:male', 'Kenkari ♂', 'mask'], ['kenkari:female', 'Kenkari ♀', 'mask'],
    ['rakakoan:male', 'Rakako’an ♂', 'mask'], ['rakakoan:female', 'Rakako’an ♀', 'mask'],
    ['porakaneki:male', 'Porakaneki ♂', 'mask'],
    ['mashtzarr:male', 'Mashtzarr ♂', 'mask'], ['mashtzarr:female', 'Mashtzarr ♀', 'mask'],
    ['mammakhbuur:male', 'Mammakhbuur ♂', 'mask'], ['mammakhbuur:female', 'Mammakhbuur ♀', 'mask'],
    ['mao-ao:male', 'Mao’ao ♂', 'spline'], ['mao-ao:female', 'Mao’ao ♀', 'spline'],
    ['engh-sho:male', 'Engh-sho ♂', 'spline'], ['engh-sho:female', 'Engh-sho ♀', 'spline'],
    ['omgurku:male', 'Omgurku ♂', 'spline'],
    ['tletingan:male', 'Tletingan / Longoran / Nuhongan ♂', 'stripe'], ['tletingan:female', 'Tletingan / Longoran / Nuhongan ♀', 'stripe'],
  ].map(([key, label, kind]) => ({ key, label, kind }));

  const HEADS = {
    'kenkari:male': 'kenkari-m/head.png', 'kenkari:female': 'kenkari-f/head.png', 'porakaneki:male': 'kenkari-m/head_porakaneki_m.png',
    'mashtzarr:male': 'mashtzarr-m/head.png', 'mashtzarr:female': 'mashtzarr-f/head.png',
    'mammakhbuur:male': 'mammakhbuur-m/head.png', 'mammakhbuur:female': 'mammakhbuur-f/head.png',
    'mao-ao:male': 'mao-ao-m/head_mint.png', 'mao-ao:female': 'mao-ao-f/head.png',
    'engh-sho:male': 'engh-sho-m/head.png', 'engh-sho:female': 'engh-sho-f/head.png', 'omgurku:male': 'engh-sho-m/head_omgurku_m.png',
    'tletingan:male': 'tletingan/head_mint.png', 'tletingan:female': 'tletingan_f/head.png',
  };

  // Which geometry/limits entry a species uses (subspecies share art).
  function shared(key) {
    const [species, gender] = key.split(':');
    if (species === 'mammakhbuur') return `mashtzarr:${gender}`;
    if (species === 'rakakoan') return `kenkari:${gender}`;
    return key;
  }

  function expressionUrl(key, expression) {
    const [species, gender] = key.split(':'), g = gender === 'female' ? 'f' : 'm';
    const dir = 'portraitsprites/expressions/mouth/';
    if (species === 'kenkari' || species === 'rakakoan') return `${dir}${expression}_kenkari.png`;
    if (species === 'mashtzarr' || species === 'mammakhbuur') return g === 'f' || expression === 'yap' ? null : `${dir}${expression}_mashtz_m.png`;
    const name = { 'mao-ao': 'mao-ao', 'engh-sho': 'engh', tletingan: 'tletingan' }[species];
    return name ? `${dir}${expression}_${name}_${g}.png` : null;
  }
  const isMouthMask = key => /^(kenkari|rakakoan|mashtzarr|mammakhbuur):/.test(key);

  let geometry, shipped, limits;
  const images = new Map(), stripes = new Map(), looks = new Map();
  let current = SPECIES[0], animation = 0, renderToken = 0, handles = [], layers = null, activeField = null; // Editor-only selected guide.

  function load(url) {
    if (!images.has(url)) images.set(url, new Promise((resolve, reject) => {
      const image = new Image();
      image.crossOrigin = 'anonymous'; // Pixel reads must work from raw.githack too.
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error(`Could not load ${url}`));
      image.src = ASSETS + url;
    }));
    return images.get(url);
  }

  const canvas = (w = 234, h = 173) => Object.assign(document.createElement('canvas'), { width: w, height: h });
  const pixels = image => {
    const c = canvas(image.width, image.height), ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0);
    return ctx.getImageData(0, 0, c.width, c.height);
  };
  function fromRgba({ width, height, data }) {
    const c = canvas(width, height);
    c.getContext('2d').putImageData(new ImageData(data, width, height), 0, 0);
    return c;
  }

  const entry = () => geometry[current.kind][current.kind === 'mask' && current.key.startsWith('rakakoan') ? current.key : shared(current.key)];
  const speciesLimits = () => limits[current.kind][shared(current.key)];
  const covered = side => !!entry().coveredEyes?.includes(side);
  const editableSides = () => Eyes.SIDES.filter(side => entry().eyes[side] && !covered(side));
  function look() {
    if (!looks.has(current.key)) {
      looks.set(current.key, { mirrored: editableSides().length > 1, left: emptyValue(), right: emptyValue() });
      editableSides().forEach(clampSide); // A range may exclude 0, so the resting pose is the nearest allowed one.
    }
    return looks.get(current.key);
  }
  function clampSide(side) {
    fields(side).forEach(field => {
      const [a, b] = effectiveLimit(field, side);
      field.set(Math.max(a, Math.min(b, field.get())));
    });
  }
  function emptyValue() {
    return current.kind === 'mask' ? { upper: { x: 0, y: 0, rot: 0 }, lower: { x: 0, y: 0, rot: 0, curve: 0 } }
      : { points: [[0, 0], [0, 0], [0, 0]], bend: 0, thickness: 1, tip: 100, ends: [undefined, undefined] };
  }
  // The eye the sliders drive: mirrored looks are always authored on the left.
  const editSide = () => editableSides().length < 2 ? editableSides()[0] : look().mirrored ? 'left' : byId('side').value;

  // Every adjustable number: its value accessor and its [min,max] limit array.
  function fields(side = editSide()) {
    const value = look()[side], range = speciesLimits(), out = [];
    const add = (id, group, name, limit, target, prop, rest = 0, step = 0.25) => out.push({ id, group, name, limit, rest, step, get: () => target[prop], set: v => { target[prop] = v; } });
    if (current.kind === 'mask') {
      for (const which of ['upper', 'lower']) for (const prop of Object.keys(range[which])) {
        const label = { x: 'x (right +)', y: 'height (up +)', rot: 'rotation', curve: 'convex (+)' }[prop];
        add(`${which}.${prop}`, `${which === 'upper' ? 'Upper' : 'Lower'} lid`, label, range[which][prop], value[which], prop);
      }
      return out;
    }
    const names = current.kind === 'stripe' ? ['Root (fixed to disk edge)', 'Middle point', 'Tip'] : ['Outer point', 'Middle point', 'Inner point'];
    range.points.forEach((point, i) => {
      if (point) { // A stripe's root cannot move, but it can still bend.
        add(`points.${i}.x`, names[i], 'x (right +)', point.x, value.points[i], 0);
        add(`points.${i}.y`, names[i], 'height (up +)', point.y, value.points[i], 1);
      }
      if (i === 1 && range.bend) add('bend', names[i], 'bend (− arch, + peak)', range.bend, value, 'bend', 0, 0.05);
    });
    if (current.kind === 'stripe') {
      add('thickness', 'Thickness', 'middle ×', range.thickness, value, 'thickness', 1, 0.05);
      add('tip', 'Thickness', 'tip % of middle', range.tip, value, 'tip', 100, 1);
    } else if (range.thickness) {
      add('thickness', 'Thickness', 'middle ×', range.thickness, value, 'thickness', 1, 0.05);
      ['outer', 'inner'].forEach((end, i) => {
        // Unset means "as drawn", which differs between the two eyes, so keep it unset at rest.
        const drawn = Math.round(Eyes.drawnEnd(entry().eyes[side].radii, i));
        out.push({ id: `ends.${i}`, group: 'Thickness', name: `${end} % of middle`, limit: range.ends[i], rest: drawn, step: 1,
          get: () => value.ends[i] ?? drawn, set: v => { value.ends[i] = v === drawn ? undefined : v; } });
      });
    }
    return out;
  }

  // Right-eye sliders show the reflected, scaled version of the authored limit.
  function effectiveLimit(field, side) {
    if (side === 'left') return field.limit;
    const mirrored = Eyes.limitsForSide(current.kind, entry(), speciesLimits(), 'right');
    return field.id.split('.').reduce((value, part) => value?.[part], mirrored) || field.limit;
  }

  function buildControls() {
    const root = byId('controls');
    root.textContent = '';
    const side = editSide();
    let group = '';
    fields().forEach(field => {
      if (field.group !== group) {
        group = field.group;
        root.insertAdjacentHTML('beforeend', `<h2>${group}</h2><div class="ctl head"><span></span><span>min</span><span></span><span>max</span><span>now</span></div>`);
      }
      const sign = Eyes.editorDirection(field.id);
      const bounds = () => Eyes.editorRange(field.id, ...effectiveLimit(field, side));
      const row = document.createElement('div');
      row.className = 'ctl';
      row.innerHTML = '<span></span><input type="number" step="0.5"><input type="range" step="0.25"><input type="number" step="0.5"><output></output>';
      const [label, min, range, max, output] = row.children;
      label.textContent = field.name;
      range.step = field.step;
      min.step = max.step = field.step === 0.25 ? 0.5 : field.step;
      const digits = field.step === 0.05 ? 2 : field.step === 1 ? 0 : 1;
      const sync = () => {
        const [a, b] = bounds();
        min.value = +a.toFixed(2); max.value = +b.toFixed(2);
        range.min = a; range.max = b; range.step = Eyes.editorStep(a, b, field.step);
        field.set(sign * Math.max(a, Math.min(b, sign * field.get())));
        range.value = sign * field.get(); output.textContent = (sign * field.get()).toFixed(digits);
      };
      // Limits are stored for the left eye only, so the right eye shows them read-only.
      min.disabled = max.disabled = side === 'right' && !!entry().eyes.left && !covered('left');
      const activate = () => {
        activeField = field.id;
        drawActiveGuide();
      };
      for (const input of [min, range, max]) {
        input.addEventListener('focus', activate);
        input.addEventListener('hobunji-controller-focus', activate);
        input.addEventListener('pointerdown', activate);
        input.setAttribute('aria-label', field.group + ': ' + field.name);
      }
      range.oninput = () => { field.set(sign * +range.value); output.textContent = (sign * field.get()).toFixed(digits); activate(); render(); };
      for (const [input, end] of [[min, 0], [max, 1]]) input.onchange = () => {
        const v = Number(input.value);
        if (!Number.isFinite(v)) return sync();
        const rawEnd = sign < 0 ? 1 - end : end;
        field.limit[rawEnd] = sign * v;
        if (field.limit[0] > field.limit[1]) field.limit[1 - rawEnd] = sign * v;
        saveDraft(); sync(); activate(); render();
      };
      sync();
      root.appendChild(row);
    });
  }

  function drawActiveGuide() {
    const guide = byId('activeGuide'), field = fields().find(f => f.id === activeField);
    guide.hidden = !field;
    if (!field) return;
    byId('activeGuideLabel').textContent = field.group + ': ' + field.name;
    Eyes.drawEditorGuide(byId('guideCanvas').getContext('2d'), { kind: current.kind, entry: entry(), limits: speciesLimits() }, look(), editSide(), field.id);
  }

  function saveDraft() {
    localStorage.setItem(STORE, JSON.stringify({ base: shipped, edits: limits }));
    byId('json').value = JSON.stringify(limits, null, 2);
  }

  async function compose(target, blink) {
    const token = ++renderToken;
    const key = current.key;
    const showOriginal = byId('original').checked, geo = entry(), state = look();
    const ctx = target.getContext('2d', { willReadFrequently: true });
    const gender = key.endsWith('female') ? 'f' : 'm';
    const head = await load(F + (HEADS[key] || HEADS[shared(key)]));
    const expression = expressionUrl(key, byId('expression').value);
    const mouth = expression ? await load(expression).catch(() => null) : null;
    const out = canvas(), o = out.getContext('2d', { willReadFrequently: true });
    o.drawImage(head, 0, 0);

    if (current.kind === 'mask') {
      // A blink is the species' existing blink art, as in game.
      const blinkArt = geo.urHead.replace(/(_porakaneki)?\.png$/, '$1_blink.png');
      const art = await load(blink ? blinkArt : geo.urHead);
      const ur = canvas(), u = ur.getContext('2d');
      u.drawImage(art, 0, 0);
      if (!showOriginal && !blink) {
        for (const side of editableSides()) {
          Eyes.cutLids(u, geo.eyes[side], Eyes.offsetsForSide('mask', geo, state, side));
        }
      }
      if (mouth && isMouthMask(key)) { u.globalCompositeOperation = 'destination-out'; u.drawImage(mouth, 0, 0); }
      o.drawImage(ur, 0, 0);
      if (geo.eyepatch) o.drawImage(await load(geo.eyepatch), 0, 0);
    } else if (current.kind === 'spline') {
      const species = key.split(':')[0];
      if (species === 'omgurku') {
        const dir = `${F}engh-sho-m/untinted_regions/`;
        o.drawImage(await load(`${dir}ur-horns-back_omgurku_m.png`), 0, 0);
        o.drawImage(await load(showOriginal ? `${dir}ur-head_omgurku_m.png` : geo.eyeless), 0, 0);
        o.drawImage(await load(`${dir}ur-horns-front_omgurku_m.png`), 0, 0);
      } else if (species === 'engh-sho') {
        o.drawImage(await load(`${F}engh-sho-${gender}/untinted_regions/ur-head.png`), 0, 0);
        o.drawImage(await load(showOriginal ? geo.slitSource : geo.eyeless), 0, 0);
      } else o.drawImage(await load(showOriginal ? `${F}mao-ao-${gender}/untinted_regions/ur-head.png` : geo.eyeless), 0, 0);
      if (!showOriginal) Eyes.SIDES.forEach((side, i) => {
        const shape = Eyes.applyOffsets(geo.eyes[side], Eyes.offsetsForSide('spline', geo, state, side));
        const stroke = Eyes.renderStroke(shape, { seed: 31 + i * 97, thin: blink && species !== 'engh-sho' ? 0.5 : 1 });
        o.drawImage(fromRgba(stroke), stroke.x, stroke.y);
      });
      if (mouth) o.drawImage(mouth, 0, 0);
    } else {
      const folder = `${F}${gender === 'f' ? 'tletingan_f' : 'tletingan'}/untinted_regions/`;
      if (showOriginal) o.drawImage(await load(`${folder}ur-head${blink ? '_blink' : ''}.png`), 0, 0);
      else {
        const disk = await load(geo.eyeless);
        o.drawImage(disk, 0, 0);
        for (const side of Eyes.SIDES) {
          const spec = geo.eyes[side];
          if (!stripes.has(spec.image)) stripes.set(spec.image, Eyes.prepareStripe(pixels(await load(spec.image)), pixels(disk), spec.edge, spec.points[0]));
          const warped = Eyes.warpStripe(stripes.get(spec.image), spec, Eyes.offsetsForSide('stripe', geo, state, side), { thin: blink ? 0.4 : 1 });
          o.drawImage(fromRgba(warped), 0, 0);
        }
      }
      if (mouth) o.drawImage(mouth, 0, 0);
    }
    if (token !== renderToken) return false;
    ctx.clearRect(0, 0, 234, 173);
    ctx.drawImage(out, 0, 0);
    return true;
  }

  const toView = ([x, y]) => [(x - VIEW.x) * VIEW.scale, (y - VIEW.y) * VIEW.scale];

  function drawGuides(ctx) {
    handles = [];
    if (!byId('guides').checked || byId('original').checked) return;
    const geo = entry(), state = look(), editing = editSide();
    ctx.lineWidth = 1.5;
    for (const side of editableSides()) {
      const offsets = Eyes.offsetsForSide(current.kind, geo, state, side);
      if (current.kind === 'mask') {
        for (const which of ['upper', 'lower']) {
          const o = Eyes.lidOutline(geo.eyes[side], which, offsets[which]);
          ctx.strokeStyle = which === 'upper' ? '#ffd166' : '#7ee8fa';
          ctx.beginPath(); ctx.moveTo(...toView(o.start)); ctx.quadraticCurveTo(...toView(o.control), ...toView(o.end)); ctx.stroke();
        }
        continue;
      }
      const base = geo.eyes[side];
      const shape = Eyes.applyOffsets({ ...base, radii: base.radii }, offsets);
      if (current.kind === 'stripe') shape.points[0] = base.points[0];
      ctx.strokeStyle = side === editing ? '#ffd166' : 'rgba(255,209,102,.35)';
      ctx.beginPath();
      Eyes.samplePath(shape.points, shape.curves, null, shape.bend).forEach((p, i) => ctx[i ? 'lineTo' : 'moveTo'](...toView([p.x, p.y])));
      ctx.stroke();
      const range = Eyes.limitsForSide(current.kind, geo, speciesLimits(), side);
      shape.points.forEach((point, i) => {
        const limit = range.points[i], [x, y] = toView(point);
        const active = side === editing && limit;
        if (active) {
          const [x0, y0] = toView([base.points[i][0] + limit.x[0], base.points[i][1] + limit.y[0]]);
          ctx.strokeStyle = 'rgba(126,232,250,.75)';
          ctx.strokeRect(x0, y0, (limit.x[1] - limit.x[0]) * VIEW.scale, (limit.y[1] - limit.y[0]) * VIEW.scale);
          handles.push({ x, y, index: i, side });
        }
        ctx.fillStyle = !limit ? '#ff6b8b' : active ? '#ffd166' : 'rgba(255,209,102,.4)';
        ctx.beginPath(); ctx.arc(x, y, active ? 6 : 4, 0, Math.PI * 2); ctx.fill();
      });
    }
  }

  let pending = false, again = false;
  async function render() {
    if (pending) { again = true; return; }
    pending = true;
    try {
      do {
        again = false;
        layers ||= canvas();
        if (!await compose(layers, byId('blink').checked)) { again = true; continue; }
        const view = byId('view'), v = view.getContext('2d');
        v.clearRect(0, 0, view.width, view.height);
        v.imageSmoothingEnabled = true;
        v.drawImage(layers, -VIEW.x * VIEW.scale, -VIEW.y * VIEW.scale, 234 * VIEW.scale, 173 * VIEW.scale);
        drawGuides(v);
        drawActiveGuide();
        const small = byId('small').getContext('2d');
        small.clearRect(0, 0, 234, 173);
        small.drawImage(layers, 0, 0);
        byId('status').textContent = current.kind === 'mask' ? 'Yellow: upper lid edge. Blue: lower lid edge.' : 'Drag a yellow point. Blue boxes are its limits.';
      } while (again);
    } catch (error) {
      byId('status').textContent = String(error.message || error);
    } finally { pending = false; }
  }

  function selectSpecies(key) {
    stopAnimation();
    current = SPECIES.find(s => s.key === key);
    activeField = null;
    const sides = editableSides();
    byId('mirrored').disabled = byId('side').disabled = sides.length < 2;
    byId('mirrored').checked = sides.length > 1 && look().mirrored;
    byId('side').value = editSide();
    byId('side').disabled ||= look().mirrored;
    const notes = [];
    if (current.kind === 'mask') {
      if (current.key.startsWith('rakakoan')) notes.push('Only the eye the eyepatch leaves uncovered can be changed; limits are shared with Kenkari.');
      if (current.key.startsWith('mammakhbuur')) notes.push('Limits are shared with Mashtzarr (same eye art).');
      if (sides.length < 2 && !entry().coveredEyes) notes.push('This head shows a single eye.');
      notes.push('Lids add to the expression masks: try the Expression menu.');
    } else if (current.kind === 'stripe') notes.push('The red root is pinned; the stripe’s edge along the disk rim does not move.');
    else if (current.key.startsWith('engh-sho')) notes.push('Eyes are drawn on the snow goggles. No blink.');
    byId('note').textContent = notes.join(' ');
    buildControls();
    render();
  }

  function stopAnimation() {
    cancelAnimationFrame(animation);
    animation = 0;
    byId('animate').textContent = 'Animate';
  }

  function pose(mode) {
    if (mode === 'animate') {
      if (animation) { stopAnimation(); return; }
      byId('animate').textContent = 'Stop';
      const list = fields(), started = performance.now();
      const tick = now => {
        const side = editSide();
        list.forEach((field, i) => {
          const [a, b] = effectiveLimit(field, side);
          field.set(a + (b - a) * (0.5 + 0.5 * Math.sin((now - started) / 900 + i * 1.7)));
        });
        buildControls(); render();
        animation = requestAnimationFrame(tick);
      };
      animation = requestAnimationFrame(tick);
      return;
    }
    stopAnimation();
    const side = editSide();
    fields().forEach(field => {
      const [a, b] = effectiveLimit(field, side);
      const sign = Eyes.editorDirection(field.id);
      field.set(mode === 'min' ? (sign < 0 ? b : a) : mode === 'max' ? (sign < 0 ? a : b) : mode === 'random' ? a + Math.random() * (b - a) : Math.max(a, Math.min(b, field.rest)));
    });
    buildControls();
    render();
  }

  function wire() {
    const select = byId('species');
    select.append(...SPECIES.map(s => new Option(s.label, s.key)));
    select.onchange = () => selectSpecies(select.value);
    byId('mirrored').onchange = () => {
      const state = look();
      // Keep what is on screen when splitting the pair into individual eyes.
      if (!byId('mirrored').checked) state.right = structuredClone(Eyes.offsetsForSide(current.kind, entry(), state, 'right'));
      state.mirrored = byId('mirrored').checked;
      selectSpecies(current.key);
    };
    byId('side').onchange = () => { stopAnimation(); buildControls(); render(); };
    for (const id of ['original', 'blink', 'guides', 'expression']) byId(id).onchange = render;
    for (const button of document.querySelectorAll('[data-pose]')) button.onclick = () => pose(button.dataset.pose);

    const view = byId('view');
    let drag = null;
    const point = event => {
      const box = view.getBoundingClientRect();
      return [(event.clientX - box.left) * view.width / box.width, (event.clientY - box.top) * view.height / box.height];
    };
    view.onpointerdown = event => {
      const [x, y] = point(event);
      const hit = handles.map(h => ({ h, d: Math.hypot(h.x - x, h.y - y) })).filter(c => c.d < 32).sort((a, b) => a.d - b.d)[0];
      if (!hit) return;
      stopAnimation();
      drag = { ...hit.h, x, y, from: [...look()[hit.h.side].points[hit.h.index]] };
      view.setPointerCapture(event.pointerId);
    };
    view.onpointermove = event => {
      if (!drag) return;
      const [x, y] = point(event);
      const limit = Eyes.limitsForSide(current.kind, entry(), speciesLimits(), drag.side).points[drag.index];
      look()[drag.side].points[drag.index] = [x - drag.x, y - drag.y].map((d, axis) => {
        const [a, b] = axis ? limit.y : limit.x;
        return Math.max(a, Math.min(b, drag.from[axis] + d / VIEW.scale));
      });
      buildControls();
      render();
    };
    view.onpointerup = view.onpointercancel = () => { drag = null; };

    byId('copy').onclick = () => navigator.clipboard.writeText(byId('json').value).then(() => { byId('status').textContent = 'Copied.'; });
    byId('download').onclick = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([byId('json').value + '\n'], { type: 'application/json' }));
      a.download = 'eye-limits.json';
      a.click();
      URL.revokeObjectURL(a.href);
    };
    byId('apply').onclick = () => {
      try {
        limits = merge(shipped, JSON.parse(byId('json').value));
        saveDraft(); selectSpecies(current.key);
      } catch (error) { byId('status').textContent = `Not valid JSON: ${error.message}`; }
    };
    byId('reset').onclick = () => {
      localStorage.removeItem(STORE);
      limits = structuredClone(shipped);
      byId('json').value = JSON.stringify(limits, null, 2);
      selectSpecies(current.key);
    };
  }

  // A draft only overrides species that still exist. A saved one also yields to
  // newly shipped limits: an entry changed in the file since the draft was made wins.
  function merge(base, draft, madeFrom = base) {
    const out = structuredClone(base);
    for (const kind of ['mask', 'spline', 'stripe']) for (const key of Object.keys(out[kind])) {
      if (draft?.[kind]?.[key] && JSON.stringify(madeFrom?.[kind]?.[key]) === JSON.stringify(base[kind][key])) out[kind][key] = { ...out[kind][key], ...draft[kind][key] }; // Drafts saved before a setting existed keep its shipped range.
    }
    return out;
  }

  async function start() {
    const json = async url => {
      const response = await fetch(url, { cache: 'no-cache' });
      if (!response.ok) throw new Error(`${url}: ${response.status}`);
      return response.json();
    };
    [geometry, shipped] = await Promise.all([json('../../config/eye-geometry.json'), json('../../config/eye-limits.json')]);
    let draft = null;
    try { draft = JSON.parse(localStorage.getItem(STORE)); } catch (_) { localStorage.removeItem(STORE); }
    limits = merge(shipped, draft?.edits, draft?.base);
    byId('json').value = JSON.stringify(limits, null, 2);
    wire();
    selectSpecies(SPECIES[0].key);
  }

  window.HobunjiEyeEditor = Object.freeze({ select: key => { byId('species').value = key; selectSpecies(key); }, species: SPECIES.map(s => s.key) });
  start().catch(error => { byId('status').textContent = String(error.message || error); });
})();
