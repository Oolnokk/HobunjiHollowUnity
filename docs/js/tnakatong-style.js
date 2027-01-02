// The T'nakatong's materials (window.TnakatongStyle): fiber dye on its bamboo
// tubes, leather or cloth on its two binding hoops, and an engraving cut into
// the tubes. Works on a copy of the authored furniture data and on the meshes
// built from it; the held prop (js/tnakatong-instrument.js) and the station and
// dye previews all build through here.
(() => {
  'use strict';
  if (window.TnakatongStyle) return;

  const KEY = 'tnakatong';
  const GRAIN = 'assets/textures/carved_smooth.png'; // The surface art every part is authored with.
  const SHEET_WIDTH = 256; // Pixels around one tube; its length follows at the same density.
  let grain = null;

  const rgbOf = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const hexOf = rgb => '#' + rgb.map(c => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('');
  const lumaOf = hex => { const [r, g, b] = rgbOf(hex); return .2126 * r + .7152 * g + .0722 * b; };
  const materialOf = part => Object.entries(window.ToolMaterials.MODELS[KEY].parts).find(([, name]) => name.test(part.name))?.[0] || null;

  function hexFor(material, dyes) { return dyes?.[material + 'Hex'] || window.ToolMaterials.defaultOf(KEY, material).hex; }

  // Each part's colour: the shade, keeping the authored light-to-dark steps
  // between parts of one material.
  function colours(data, dyes) {
    const result = new Map();
    for (const material of Object.keys(window.ToolMaterials.MODELS[KEY].parts)) {
      const parts = data.parts.filter(part => materialOf(part) === material);
      const mean = parts.reduce((sum, part) => sum + lumaOf(part.color), 0) / parts.length;
      for (const part of parts) result.set(part.id, hexOf(rgbOf(hexFor(material, dyes)).map(c => c * lumaOf(part.color) / mean)));
    }
    return result;
  }

  function styledData(data, dyes) {
    const copy = JSON.parse(JSON.stringify(data)), byPart = colours(copy, dyes);
    for (const part of copy.parts) {
      const hex = byPart.get(part.id);
      if (hex) part.color = part.materialFillColor = part.substanceColor = hex;
    }
    for (const [id, settings] of Object.entries(copy.surfaceSettings || {})) {
      const hex = byPart.get(id.split(':surface:')[0]);
      if (hex && settings.texture) settings.texture.fillColor = hex;
    }
    for (const surface of copy.recognizedSurfaces || []) {
      const hex = byPart.get(surface.partId);
      if (hex && surface.texture) surface.texture.fillColor = hex;
    }
    return copy;
  }

  function loadGrain() {
    return grain ||= new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => { grain = null; reject(new Error('Could not load ' + GRAIN)); };
      image.src = GRAIN;
    });
  }

  const sheetCanvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
  const circumference = part => Math.PI * (part.transform.sx + part.transform.sz) / 2;

  // The unrolled outer wall of the longest tube, carved. One carve serves all
  // eight: shorter tubes use the lower part of the sheet.
  async function carvedSheet(data, dyes, carving) {
    const tubes = data.parts.filter(part => materialOf(part) === 'fiber');
    const longest = Math.max(...tubes.map(part => part.transform.sy));
    const height = Math.round(SHEET_WIDTH * longest / circumference(tubes[0]));
    const shade = hexFor('fiber', dyes), image = await loadGrain();
    const filled = window.getShadeFillCanvas?.(image, `${KEY}:${shade}`, { mode: 'shadeFill', rgb: rgbOf(shade), options: window.getPortraitTintingConfig?.() }) || image;
    const base = sheetCanvas(SHEET_WIDTH, height), ctx = base.getContext('2d');
    const edge = .15, w = filled.width, h = filled.height; // The art's black border frames one face; only its grain belongs on an unrolled wall.
    ctx.drawImage(filled, w * edge, h * edge, w * (1 - 2 * edge), h * (1 - 2 * edge), 0, 0, SHEET_WIDTH, height);
    const key = sheetCanvas(SHEET_WIDTH, height), keyCtx = key.getContext('2d'); // All bamboo: tells the engraver the whole wall is carvable.
    keyCtx.fillStyle = window.ToolMaterials.KEYS.fiber;
    keyCtx.fillRect(0, 0, SHEET_WIDTH, height);
    const canvas = await window.WoodEngraving.carve(base, key, carving, { kind: 'tool', spritePath: KEY });
    return { canvas, longest };
  }

  // Puts the carved sheet on a tube's outer wall. The hollow hoop primitive is
  // four six-vertex quads per segment, outer wall first.
  function wrapTube(mesh, part, texture, longest) {
    const geometry = mesh.geometry.clone(), position = geometry.getAttribute('position'), uv = geometry.getAttribute('uv');
    const { sx, sy, sz } = part.transform, plain = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const outer = plain.clone();
    outer.map = texture;
    outer.color.set(0xffffff);
    geometry.clearGroups();
    for (let quad = 0; quad < position.count; quad += 24) {
      const turns = [];
      for (let i = 0; i < 6; i++) turns.push(Math.atan2(position.getZ(quad + i) / sz, position.getX(quad + i) / sx) / (2 * Math.PI));
      const wrap = Math.max(...turns) - Math.min(...turns) > .5; // The seam quad.
      for (let i = 0; i < 6; i++) uv.setXY(quad + i, wrap && turns[i] < 0 ? turns[i] + 1 : turns[i], (position.getY(quad + i) / sy + .5) * sy / longest);
      geometry.addGroup(quad, 6, 1);
      geometry.addGroup(quad + 6, 18, 0);
    }
    uv.needsUpdate = true;
    mesh.geometry.dispose();
    mesh.geometry = geometry;
    mesh.material = [plain, outer];
  }

  // The finished model for the given dyes ({ fiberHex, gripHex }) and carving.
  async function build(data, { dyes = null, carving = null, THREE = window.THREE } = {}) {
    const styled = styledData(data, dyes);
    const model = window.AuthoredFurniture.buildGroup(styled);
    if (carving) {
      const sheet = await carvedSheet(styled, dyes, carving);
      const texture = window.HobunjiSpritePngSurface.makeCanvasTexture(THREE, sheet.canvas, 'tnakatong_carving');
      texture.wrapS = THREE.RepeatWrapping;
      for (const part of styled.parts) {
        if (materialOf(part) === 'fiber') wrapTube(model.userData.meshById.get(part.id), part, texture, sheet.longest);
      }
    }
    return model;
  }

  window.TnakatongStyle = Object.freeze({ build, styledData, colours, carvedSheet, materialOf });
})();
