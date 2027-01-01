// Custom neutral eyes in the game. A character's look (`appearance.eyeLook`, carried
// as `profile.eyeLook`) is baked once into replacement head/goggle sprites and then
// drawn by the portrait renderer like any other layer image; nothing here runs per
// frame. A character without a look keeps the authored art.
// Shape rules: js/eye-shapes.js. Art/defaults: config/eye-geometry.json. Allowed
// ranges: config/eye-limits.json. See docs/architecture/custom-eyes.md.
(function (global) {
  'use strict';

  const FRAME = { width: 234, height: 173 };
  const CACHE_LIMIT = 96; // Baked looks kept; an evicted one is simply baked again.
  const BLINK_THIN = { spline: 0.5, stripe: 0.4 }; // A drawn eye's blink is the same eye, thinner.
  const ALIAS = { mammakhbuur: 'mashtzarr', longoran: 'tletingan', nuhongan: 'tletingan' };
  const KINDS = ['mask', 'spline', 'stripe'];

  const Eyes = () => global.HobunjiEyeShapes;
  const scriptUrl = global.document?.currentScript?.src || null;
  const configUrl = name => new URL(`../config/${name}`, scriptUrl || new URL('js/custom-eyes.js', global.document.baseURI)).href;

  let geometry = null, limits = null, loading = null, lastError = null;
  const baked = new Map(); // key → Promise<Map<url, canvas>>
  const stripes = new Map(); // stripe image url → prepared warp data

  function use(nextGeometry, nextLimits) {
    geometry = nextGeometry; limits = nextLimits;
    baked.clear(); stripes.clear();
  }

  function ready() {
    if (geometry) return Promise.resolve(true);
    loading ||= Promise.all(['eye-geometry.json', 'eye-limits.json'].map(async name => {
      const response = await global.fetch(configUrl(name));
      if (!response.ok) throw new Error(`${name}: ${response.status}`);
      return response.json();
    })).then(([g, l]) => { use(g, l); return true; })
      .catch(error => { lastError = String(error?.message || error); loading = null; console.warn('[custom-eyes] config load failed', error); return false; });
    return loading;
  }

  // Which geometry + limits a character uses. `urls` (the fighter's own head
  // overlays) win over the species name, so art-sharing variants resolve to the art.
  function find(speciesId, gender, urls = null) {
    if (!geometry) return null;
    const species = String(speciesId || '').toLowerCase().replace(/_/g, '-');
    const own = `${species}:${gender === 'female' ? 'female' : 'male'}`;
    const aliased = `${ALIAS[species] || species}:${gender === 'female' ? 'female' : 'male'}`;
    for (const key of [own, aliased]) for (const kind of KINDS) {
      const entry = geometry[kind]?.[key];
      if (entry && (!urls || urls.includes(sourceUrl(kind, entry)))) return describe(kind, key, entry);
    }
    if (urls) for (const kind of KINDS) for (const [key, entry] of Object.entries(geometry[kind] || {})) {
      if (urls.includes(sourceUrl(kind, entry))) return describe(kind, key, entry);
    }
    return null;
  }

  // The authored sprite a custom look replaces.
  function sourceUrl(kind, entry) {
    return kind === 'mask' ? entry.urHead : entry.slitSource || entry.eyeless.replace('_noeyes', '');
  }

  function describe(kind, key, entry) {
    const limit = limits[kind]?.[key.replace(/^rakakoan:/, 'kenkari:')];
    const sides = Eyes().SIDES.filter(side => entry.eyes[side] && !entry.coveredEyes?.includes(side));
    return limit && sides.length ? { kind, key, entry, limits: limit, sides, url: sourceUrl(kind, entry) } : null;
  }

  // Every adjustable number of one eye, with its range and accessors on `value`.
  function fieldsFor(spec, side, value) {
    const range = Eyes().limitsForSide(spec.kind, spec.entry, spec.limits, side), out = [];
    const add = (id, group, label, bounds, rest, step, read, write) => {
      if (!bounds) return;
      const [min, max] = bounds;
      const clampValue = v => Math.max(min, Math.min(max, Number.isFinite(v) ? v : rest));
      out.push({ id, group, label, min, max, step, get: () => clampValue(read()), set: v => write(clampValue(Number(v))) });
    };
    if (spec.kind === 'mask') {
      for (const which of ['upper', 'lower']) for (const prop of Object.keys(range[which] || {})) {
        add(`${which}.${prop}`, which === 'upper' ? 'Upper lid' : 'Lower lid', { x: 'Sideways', y: 'Height', rot: 'Tilt', curve: 'Curve' }[prop] || prop,
          range[which][prop], 0, 0.25, () => value[which]?.[prop], v => { (value[which] ||= {})[prop] = v; });
      }
      return out;
    }
    const names = spec.kind === 'stripe' ? ['Root', 'Middle', 'Tip'] : ['Outer end', 'Middle', 'Inner end'];
    range.points.forEach((point, i) => {
      if (point) for (const [axis, prop, label] of [[0, 'x', 'Sideways'], [1, 'y', 'Height']]) { // A stripe's root cannot move, but it can still bend.
        add(`points.${i}.${prop}`, names[i], label, point[prop], 0, 0.25,
          () => value.points?.[i]?.[axis], v => { value.points ||= [null, null, null]; (value.points[i] ||= [0, 0])[axis] = v; });
      }
      if (i === 1) add('bend', names[i], 'Bend', range.bend, 0, 0.05, () => value.bend, v => { value.bend = v; });
    });
    add('thickness', 'Thickness', 'Middle', range.thickness, 1, 0.05, () => value.thickness, v => { value.thickness = v; });
    add('tip', 'Thickness', 'Tip % of middle', range.tip, 100, 1, () => value.tip, v => { value.tip = v; });
    if (range.ends) ['Outer end %', 'Inner end %'].forEach((label, i) => {
      const drawn = Math.round(Eyes().drawnEnd(spec.entry.eyes[side].radii, i)); // Unset means "as drawn", which differs between the eyes.
      add(`ends.${i}`, 'Thickness', label, range.ends[i], drawn, 1, () => value.ends?.[i] ?? drawn, v => { (value.ends ||= [null, null])[i] = v === drawn ? null : v; });
    });
    return out;
  }

  const isMirrored = (spec, look) => spec.sides.length > 1 && look?.mirrored !== false;
  const editedSides = (spec, look) => isMirrored(spec, look) ? ['left'] : spec.sides;

  // Builds a complete in-range look; `pick(field, side)` supplies each number.
  function compose(spec, mirrored, pick) {
    const look = { mirrored, left: {}, right: {} };
    for (const side of editedSides(spec, { mirrored })) {
      for (const field of fieldsFor(spec, side, look[side])) field.set(pick(field, side));
    }
    return look;
  }

  function clampLook(spec, look) {
    const values = {};
    return compose(spec, isMirrored(spec, look), (field, side) => {
      values[side] ||= new Map(fieldsFor(spec, side, structuredClone(look?.[side] || {})).map(f => [f.id, f.get()]));
      return values[side].get(field.id);
    });
  }

  function randomLook(speciesId, gender, rnd = Math.random) {
    const spec = find(speciesId, gender);
    if (!spec) return null;
    const mirrored = spec.sides.length > 1 && rnd() < 0.85;
    return compose(spec, mirrored, field => Math.round((field.min + rnd() * (field.max - field.min)) / field.step) * field.step);
  }

  // One parent's authored number for a child's field; a parent without a custom look sits at the rest value.
  function parentValue(spec, look, side, field) {
    const value = side === 'right' && look && look.mirrored !== false
      ? Eyes().offsetsForSide(spec.kind, spec.entry, { mirrored: true, left: look.left }, side) : look?.[side];
    const [name, index, axis] = field.id.split('.');
    const found = spec.kind === 'mask' ? value?.[name]?.[index]
      : index === undefined ? value?.[name] : name === 'points' ? value?.points?.[index]?.[axis === 'y' ? 1 : 0] : value?.[name]?.[index];
    if (Number.isFinite(found)) return found;
    if (name === 'thickness') return 1;
    if (name === 'tip') return 100;
    return name === 'ends' ? Math.round(Eyes().drawnEnd(spec.entry.eyes[side].radii, Number(index))) : 0;
  }

  // The look halfway between two parents' (a child of a same-species couple), clamped
  // to the child's own ranges. Null (authored eyes) when neither parent has one.
  function blend(speciesId, gender, a, b) {
    const spec = (a || b) && find(speciesId, gender);
    if (!spec) return null;
    const mirrored = spec.sides.length > 1 && (!a || isMirrored(spec, a)) && (!b || isMirrored(spec, b));
    return compose(spec, mirrored, (field, side) => (parentValue(spec, a, side, field) + parentValue(spec, b, side, field)) / 2);
  }

  function canvas(width = FRAME.width, height = FRAME.height) {
    const c = Object.assign(global.document.createElement('canvas'), { width, height });
    c.naturalWidth = width; c.naturalHeight = height; // The portrait renderer sizes layers by these.
    return c;
  }
  const context = c => c.getContext('2d', { willReadFrequently: true });
  function fromRgba({ width, height, data }) {
    const c = canvas(width, height);
    context(c).putImageData(new global.ImageData(data, width, height), 0, 0);
    return c;
  }
  function pixels(image) {
    const c = canvas(image.naturalWidth || image.width, image.naturalHeight || image.height);
    context(c).drawImage(image, 0, 0);
    return context(c).getImageData(0, 0, c.width, c.height);
  }

  async function bakeSprites(spec, look, overlays, loadImage) {
    const { kind, entry, url } = spec, out = new Map();
    const offsets = side => Eyes().offsetsForSide(kind, entry, look, side);
    if (kind === 'mask') {
      // Lids are added to the open eyes only; a blink stays the species' blink art.
      const c = canvas();
      context(c).drawImage(await loadImage(url), 0, 0);
      for (const side of spec.sides) Eyes().cutLids(context(c), entry.eyes[side], offsets(side));
      return out.set(url, c);
    }
    // Decorations drawn around the eyes bend with them (a blink leaves them as they are).
    for (const overlay of overlays) {
      const eyes = spec.sides.map(side => ({ base: entry.eyes[side], moved: Eyes().applyOffsets(entry.eyes[side], offsets(side)) }));
      out.set(overlay, fromRgba(Eyes().warpOverlay(pixels(await loadImage(overlay)), eyes)));
    }
    const eyeless = await loadImage(entry.eyeless);
    let drawEyes;
    if (kind === 'spline') {
      drawEyes = (ctx, blink) => spec.sides.forEach((side, i) => {
        const stroke = Eyes().renderStroke(Eyes().applyOffsets(entry.eyes[side], offsets(side)), { seed: 31 + i * 97, thin: blink ? BLINK_THIN.spline : 1 });
        ctx.drawImage(fromRgba(stroke), stroke.x, stroke.y);
      });
    } else {
      const disk = pixels(eyeless);
      for (const side of spec.sides) {
        const eye = entry.eyes[side];
        if (!stripes.has(eye.image)) stripes.set(eye.image, Eyes().prepareStripe(pixels(await loadImage(eye.image)), disk, eye.edge, eye.points[0]));
      }
      drawEyes = (ctx, blink) => {
        for (const side of spec.sides) {
          const eye = entry.eyes[side];
          ctx.drawImage(fromRgba(Eyes().warpStripe(stripes.get(eye.image), eye, offsets(side), { thin: blink ? BLINK_THIN.stripe : 1 })), 0, 0);
        }
      };
    }
    const frames = [[url, false]];
    if (!entry.slitSource) { // Goggle slits never blink.
      const blinkUrl = global.blinkUrlForPortraitLayer?.(url);
      if (blinkUrl) frames.push([blinkUrl, true]);
    }
    for (const [target, blink] of frames) {
      const c = canvas();
      context(c).drawImage(eyeless, 0, 0);
      drawEyes(context(c), blink);
      out.set(target, c);
    }
    return out;
  }

  // Replacement sprites (url → canvas) for a character, or null to keep the art.
  // `urls` are the layer images the character wears; `loadImage` is the renderer's.
  async function bake({ speciesId, gender, look, urls, loadImage }) {
    if (!look || !await ready()) return null;
    const spec = find(speciesId, gender, urls);
    if (!spec) return null;
    const clamped = clampLook(spec, look);
    const prefix = spec.entry.overlays;
    const overlays = prefix ? urls.filter(url => url.startsWith(prefix)).sort() : [];
    const key = `${spec.kind}|${spec.key}|${JSON.stringify(clamped)}|${overlays.join(',')}`;
    let result = baked.get(key);
    if (result) baked.delete(key); // Re-inserted below: most recently used last.
    else result = bakeSprites(spec, clamped, overlays, loadImage).then(sprites => {
      for (const sprite of sprites.values()) sprite.hobunjiEyeKey = key; // Keeps tint caches from sharing one character's shape.
      return sprites;
    }).catch(error => {
      lastError = String(error?.message || error);
      baked.delete(key);
      console.warn('[custom-eyes] bake failed; authored eyes kept', { key, error });
      return null;
    });
    baked.set(key, result);
    if (baked.size > CACHE_LIMIT) baked.delete(baked.keys().next().value);
    return result;
  }

  global.HobunjiCustomEyes = Object.freeze({
    ready, use, find, fieldsFor, isMirrored, clampLook, randomLook, blend, bake,
    debugSnapshot: () => ({ loaded: !!geometry, baked: baked.size, stripes: stripes.size, lastError }),
  });
  if (global.fetch && global.document) ready(); // So the creator and bandit rolls can ask synchronously soon after load.
})(typeof window === 'object' ? window : globalThis);
