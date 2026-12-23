// Screen HUD for carried supplies: the lit torch's remaining burn and the filled jug's unit count,
// sitting to the left of the player's resource bars (jug first, then torch); the right belongs to the action arch.
// Presentation only: AdventuringTools owns the burn clock and AdventuringJug owns the contents.
(function (global) {
  'use strict';
  if (global.CarriedSuppliesHud) return;

  const TORCH_SPRITE = 'assets/toolsprites/torch.png';
  const JUG_SPRITE = 'assets/objectsprites/jar_liquid.png';
  const JUG_RECOLOR_OPTIONS = Object.freeze({ hueTolerance: 20 }); // Same liquid key as the held jar.
  const FLAME_STEP_MS = 3000; // The 2D flame shrinks one size per step.
  const HANDLE_LIFT = 2.3; // The handle art is near-black; lifted so it reads against the burnt-out silhouette.
  // 2D copy of the player campfire's fire emitter: flat square motes that rise and cool from colorA to colorB
  // (config/furniture-authored/campfire.json), on a coarse grid so they stay visible as pixels.
  const FLAME = Object.freeze({ width: 16, height: 26, mote: 3, count: 34, life: .72, opacity: .85,
    colorA: [0xff, 0xd4, 0x5a], colorB: [0xff, 0x3d, 0x12] });
  const motes = Array.from({ length: FLAME.count }, () => ({ age: 0, x: 0, sway: 0, speed: 0 })); // Fixed pool.
  let flameSize = 1, flameAt = null, lit = false;
  let nodes = null; // Built on first need, after <body> exists.
  let torchArtState = 'none'; // none | loading | ready
  let jugColorShown = null; // Liquid color currently painted (or being painted) on the jug canvas.
  let lastTorch = '', lastJug = ''; // Compared before writing, so idle frames never touch the DOM.
  let torchRetryAt = 0;

  function build() {
    if (nodes) return nodes;
    if (!global.document?.body) return null;
    const make = (tag, className, parent) => {
      const el = global.document.createElement(tag);
      el.className = className;
      parent.appendChild(el);
      return el;
    };
    const root = make('div', 'cs-root', global.document.body);
    root.id = 'carriedSupplies';
    const jug = make('div', 'cs-jug', root);
    jug.setAttribute('role', 'img');
    jug.hidden = true;
    const jugCanvas = make('canvas', 'cs-jug-art', jug);
    jugCanvas.width = 141; jugCanvas.height = 160; // Source jar frame: no layout jump while the recolor renders.
    const jugCount = make('span', 'cs-jug-count', jug);
    const jugLeft = make('span', 'cs-jug-left', jugCount); // Colored by how much is left.
    const jugMax = make('span', 'cs-jug-max', jugCount);
    const torch = make('div', 'cs-torch', root);
    torch.setAttribute('role', 'img');
    torch.hidden = true;
    const spent = make('canvas', 'cs-torch-art cs-torch-spent', torch);
    const fresh = make('canvas', 'cs-torch-art cs-torch-fresh', torch);
    const seconds = make('span', 'cs-torch-count', torch);
    const flame = make('canvas', 'cs-flame', torch);
    flame.width = FLAME.width; flame.height = FLAME.height;
    nodes = { root, jug, jugCanvas, jugLeft, jugMax, torch, spent, fresh, seconds, flame };
    return nodes;
  }

  // Recolors the purple cloth with the held torch's off-white, trims the PNG and lays it flat, cloth end left.
  function paintTorch(image) {
    const base = global.WEAPON_SPRITE_ASSEMBLY_CONFIG?.weapons?.torch?.base;
    const art = global.HobunjiLayeredWeaponEffects?.recolorMarker?.(image, base?.sourceHex, base?.targetHex, base?.markerReferenceValue);
    if (!art) return false;
    const bounds = opaqueBounds(art);
    if (!bounds) return false;
    for (const canvas of [nodes.fresh, nodes.spent]) {
      canvas.width = bounds.height; canvas.height = bounds.width;
      const ctx = canvas.getContext('2d');
      ctx.translate(bounds.height, 0);
      ctx.rotate(Math.PI / 2);
      ctx.drawImage(art, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, bounds.width, bounds.height);
    }
    liftHandle(nodes.fresh, nodes.spent, image, art, bounds);
    const ctx = nodes.spent.getContext('2d'); // Burnt-out copy: the same pixels as a flat black silhouette.
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, bounds.width, bounds.height); // Still in the rotated frame used above.
    return true;
  }

  // Brightens only the pixels the cloth recolor left alone (black ink stays black). `scratch` is repainted after.
  function liftHandle(target, scratch, image, art, bounds) {
    const read = source => {
      const ctx = scratch.getContext('2d');
      ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, scratch.width, scratch.height); ctx.restore();
      ctx.drawImage(source, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, bounds.width, bounds.height);
      return ctx.getImageData(0, 0, scratch.width, scratch.height).data;
    };
    const original = read(image);
    const recolored = read(art); // Leaves the recolored torch on `scratch` for the silhouette pass.
    const context = target.getContext('2d');
    const lit = context.getImageData(0, 0, target.width, target.height);
    for (let i = 0; i < lit.data.length; i += 4) {
      if (Math.abs(original[i] - recolored[i]) + Math.abs(original[i + 2] - recolored[i + 2]) > 8) continue; // Cloth.
      for (let c = 0; c < 3; c++) lit.data[i + c] = Math.min(255, lit.data[i + c] * HANDLE_LIFT);
    }
    context.putImageData(lit, 0, 0);
  }

  function opaqueBounds(canvas) {
    const { width, height } = canvas;
    const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    let minX = width, minY = height, maxX = -1, maxY = -1;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] < 16) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
  }

  function loadTorchArt() {
    if (torchArtState !== 'none' || Date.now() < torchRetryAt) return;
    torchArtState = 'loading';
    const image = new global.Image();
    const retry = reason => {
      torchArtState = 'none'; torchRetryAt = Date.now() + 5000;
      global.__farmLog?.('[supplies HUD] torch art unavailable: ' + reason, 'warn');
    };
    image.crossOrigin = 'anonymous'; // Pixels are read back for the recolor.
    image.onload = () => {
      try { if (paintTorch(image)) torchArtState = 'ready'; else retry('recolor failed'); }
      catch (error) { retry(error?.message || error); }
    };
    image.onerror = () => retry('load failed');
    image.src = TORCH_SPRITE;
  }

  function respawn(mote, age) {
    mote.age = age;
    mote.x = (Math.random() - .5) * 2; // -1..1 across the wick.
    mote.sway = (Math.random() - .5) * 2;
    mote.speed = .7 + Math.random() * .6;
  }

  // Advances the motes and repaints. A smaller flame is narrower, shorter and has fewer motes; pixel size is fixed.
  function drawFlame(dt) {
    const ctx = nodes.flame.getContext('2d');
    if (!ctx?.fillRect) return;
    ctx.clearRect(0, 0, FLAME.width, FLAME.height);
    ctx.globalAlpha = FLAME.opacity;
    const live = Math.max(8, Math.round(FLAME.count * flameSize));
    const rise = (FLAME.height - FLAME.mote) * flameSize / 1.3; // The fastest mote just reaches the top at full size.
    const half = (FLAME.width - FLAME.mote) / 2;
    for (let i = 0; i < live; i++) {
      const mote = motes[i];
      mote.age += dt;
      if (mote.age >= FLAME.life) respawn(mote, mote.age % FLAME.life);
      const t = mote.age / FLAME.life;
      const x = half + half * flameSize * (mote.x * (1 - .6 * t) + mote.sway * .3 * t);
      const y = FLAME.height - FLAME.mote - rise * mote.speed * t;
      const [r, g, b] = FLAME.colorA.map((from, c) => Math.round(from + (FLAME.colorB[c] - from) * t));
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(Math.round(x), Math.round(y), FLAME.mote, FLAME.mote);
    }
  }

  function animateFlame(frame) {
    const now = Number(frame?.timestamp) || 0;
    const dt = flameAt === null ? 0 : Math.max(0, Math.min(.1, (now - flameAt) / 1000));
    flameAt = now;
    if (nodes && lit && !global.matchMedia?.('(prefers-reduced-motion: reduce)').matches) drawFlame(dt);
  }

  function paintJug(color) {
    if (jugColorShown === color) return;
    jugColorShown = color;
    const pending = global.SpriteRecolor?.getRecoloredCanvas?.(JUG_SPRITE, color, 'keyed', JUG_RECOLOR_OPTIONS);
    if (!pending) { jugColorShown = null; return; }
    pending.then(art => {
      if (jugColorShown !== color) return; // A newer liquid superseded this render.
      nodes.jugCanvas.width = art.width; nodes.jugCanvas.height = art.height;
      nodes.jugCanvas.getContext('2d').drawImage(art, 0, 0);
    }).catch(error => {
      jugColorShown = null;
      global.__farmLog?.('[supplies HUD] jug art: ' + (error?.message || error), 'warn');
    });
  }

  function syncTorch() {
    const torch = global.AdventuringTools;
    // A lit torch is always either in hand or on the belt, so the flame alone decides visibility.
    const remaining = torch?.burnRemainingMs?.() || 0;
    const duration = torch?.burnDurationMs || 1;
    let key = '';
    if (remaining > 0) {
      const fraction = Math.min(1, remaining / duration);
      const steps = Math.max(1, Math.ceil(duration / FLAME_STEP_MS));
      const size = .3 + .7 * Math.min(steps, Math.ceil(remaining / FLAME_STEP_MS)) / steps;
      key = [(100 * (1 - fraction)).toFixed(1), size.toFixed(2), Math.ceil(remaining / 1000)].join('|');
    }
    if (key && !build()) return;
    if (key) loadTorchArt();
    if (key === lastTorch) return;
    const relight = !lastTorch;
    lastTorch = key;
    lit = !!key;
    if (!nodes) return;
    nodes.torch.hidden = !key;
    if (!key) { flameAt = null; return; }
    const [spentPercent, size, seconds] = key.split('|');
    nodes.fresh.style.clipPath = `inset(0 ${spentPercent}% 0 0)`;
    const resized = relight || Number(size) !== flameSize;
    flameSize = Number(size);
    if (relight) motes.forEach((mote, i) => respawn(mote, FLAME.life * i / FLAME.count)); // Start as a full flame.
    if (resized) drawFlame(0); // Also the only paint when motion is reduced.
    nodes.seconds.textContent = seconds;
    nodes.torch.setAttribute('aria-label', `Lit torch: ${seconds} seconds left`);
  }

  function syncJug() {
    const state = global.AdventuringJug?.contents?.();
    const filled = state?.units > 0; // A filled jug is always either held or on the belt.
    const key = filled ? [state.liquid, state.units, state.capacity].join('|') : '';
    if (filled) { if (!build()) return; paintJug(state.color); }
    if (key === lastJug) return;
    lastJug = key;
    if (!nodes) return;
    nodes.jug.hidden = !filled;
    if (!filled) return;
    nodes.jugLeft.textContent = String(state.units);
    nodes.jugMax.textContent = `/${state.capacity}`;
    // Hue 120 (green) when full down to 0 (red) on the last unit; an empty jug is hidden.
    const left = Math.max(0, Math.min(1, (state.units - 1) / Math.max(1, state.capacity - 1)));
    nodes.jugLeft.style.color = `hsl(${Math.round(120 * left)}, 90%, 55%)`;
    nodes.jug.setAttribute('aria-label', `${state.label}: ${state.units} of ${state.capacity} units`);
  }

  function sync() { syncJug(); syncTorch(); }

  global.CarriedSuppliesHud = Object.freeze({ sync });
  global.RuntimeFrameScheduler?.register?.('carried-supplies-hud', sync, {
    phase: 'post-game', owner: 'CarriedSuppliesHud', everyMs: 100,
    description: 'Lit-torch burn bar and filled-jug unit count beside the resource bars.',
  });
  global.RuntimeFrameScheduler?.register?.('carried-supplies-flame', animateFlame, {
    phase: 'post-game', owner: 'CarriedSuppliesHud', everyMs: 60, when: () => lit,
    description: 'Pixel flame on the HUD torch.',
  });
})(window);
