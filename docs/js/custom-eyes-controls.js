// Character-creator controls for custom neutral eyes (js/custom-eyes.js). The host
// owns the look; this only edits it: mount(container, { speciesId, gender, getLook,
// setLook, flipped, focusPreview }). setLook(undefined) returns the character to the authored eyes.
(function (global) {
  'use strict';

  const selectedSides = new WeakMap(); // Per-editor authored side selection; independent menus never share it.

  function element(tag, props = {}, ...children) {
    const node = Object.assign(global.document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  function mount(container, host) {
    const Eyes = global.HobunjiCustomEyes;
    if (!container || !Eyes) return;
    Eyes.ready().then(loaded => { if (loaded && container.isConnected) draw(container, host); });
  }

  function draw(container, host) {
    const Eyes = global.HobunjiCustomEyes, Shapes = global.HobunjiEyeShapes, spec = Eyes.find(host.speciesId, host.gender);
    const flipped = !!host.flipped; // Host's actual front-preview orientation, not the saved looks.
    container.textContent = '';
    if (!spec) return;
    const look = host.getLook();
    const commit = next => { host.focusPreview?.(); host.setLook(next); draw(container, host); };
    const button = (label, action, onClick) => {
      const node = element('button', { type: 'button', className: 'ob-sel-btn', textContent: label });
      node.dataset.obEyes = action;
      node.addEventListener('click', onClick);
      return node;
    };

    const slits = !!spec.entry.slitSource;
    container.append(element('div', { className: 'ob-section-label', textContent: slits ? 'Goggle Slits' : 'Eye Shape' }));
    const actions = element('div', { className: 'ob-group' },
      button('Original', 'original', () => commit(undefined)),
      button('Custom', 'custom', () => { if (!host.getLook()) commit(Eyes.clampLook(spec, {})); }),
      button('Random', 'random', () => commit(Eyes.randomLook(host.speciesId, host.gender))));
    actions.children[look ? 1 : 0].classList.add('ob-active');
    container.append(actions);
    if (!look) return;

    const current = Eyes.clampLook(spec, look);
    const mirrored = Eyes.isMirrored(spec, current);
    if (spec.sides.length > 1) {
      const same = element('input', { type: 'checkbox', checked: mirrored });
      same.dataset.obEyes = 'mirrored';
      same.addEventListener('change', () => {
        const next = structuredClone(current);
        next.mirrored = same.checked;
        // Splitting the pair keeps what is on screen.
        if (!same.checked) next.right = global.HobunjiEyeShapes.offsetsForSide(spec.kind, spec.entry, current, 'right');
        commit(Eyes.clampLook(spec, next));
      });
      container.append(element('label', { className: 'ob-muted' }, same, ' Same for both eyes'));
    }
    const sides = mirrored ? ['left'] : spec.sides;
    const editing = selectedSides.get(container);
    const side = sides.includes(editing) ? editing : sides[0];
    if (sides.length > 1) {
      const picker = element('div', { className: 'ob-group' }, ...sides.slice().sort((a, b) => Shapes.editorSide(a, flipped).localeCompare(Shapes.editorSide(b, flipped))).map(s => {
        const node = button(Shapes.editorSide(s, flipped) === 'left' ? 'Left eye' : 'Right eye', `side-${s}`, () => { selectedSides.set(container, s); host.focusPreview?.(); draw(container, host); });
        node.classList.toggle('ob-active', s === side);
        return node;
      }));
      container.append(picker);
    }

    const value = current[side];
    // Fixed-height, sticky helper stays available while scrolling a long list.
    const guide = element('canvas', { width: 120, height: 68 });
    guide.style.cssText = 'position:static;inset:auto;width:120px;height:68px;flex:none';
    const description = element('span', { textContent: 'Select a slider to see its effect.' });
    const helper = element('div', {}, guide, description);
    helper.style.cssText = 'position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:8px;min-height:72px;background:#172633;color:#edf5ff;border:1px solid #526477;border-radius:6px;padding:4px;font-size:11px';
    container.append(helper);
    const screenSide = Shapes.editorSide(side, flipped);
    let activeInput = null; // Only the selected slider row receives the accent.
    const showGuide = (field, input) => {
      if (activeInput !== input) {
        if (activeInput) activeInput.style.accentColor = '';
        input.style.accentColor = '#ffd166';
        activeInput = input;
      }
      const axis = field.id.split('.').pop();
      const direction = axis === 'x' ? '← Left / Right →' : axis === 'y' ? 'Lower ↓ / Higher ↑' : '';
      description.textContent = `${mirrored ? 'Mirrored (both) · ' : ''}${screenSide} eye · ${field.group}: ${field.label}${direction ? ' · ' + direction : ''}`;
      Shapes.drawEditorGuide(guide.getContext('2d'), spec, current, side, field.id, flipped);
    };
    let group = '';
    for (const field of Eyes.fieldsFor(spec, side, value)) {
      if (field.min === field.max) continue; // Nothing to adjust; it returns by itself once the limits give it a range.
      if (field.group !== group) container.append(element('div', { className: 'ob-muted', textContent: group = field.group }));
      const sign = Shapes.editorDirection(field.id, flipped);
      const [min, max] = Shapes.editorRange(field.id, field.min, field.max, flipped);
      const input = element('input', { type: 'range', min, max, step: Shapes.editorStep(min, max, field.step), value: sign * field.get() });
      // The generic stepper would add confirm-only arrows and mark the real
      // slider data-ctrl-skip. Opt out so left/right directly edits the slider.
      input.setAttribute('data-no-select-stepper', '');
      input.style.scrollMarginTop = '88px'; // Keep a focused row below the sticky helper.
      input.setAttribute('aria-label', `${field.group}: ${field.label}`);
      input.dataset.obEyeField = field.id;
      for (const event of ['focus', 'hobunji-controller-focus', 'pointerdown']) input.addEventListener(event, () => { host.focusPreview?.(); showGuide(field, input); });
      input.addEventListener('input', () => { host.focusPreview?.(); field.set(sign * +input.value); showGuide(field, input); host.setLook(structuredClone(current)); });
      container.append(element('label', { className: 'ob-row' }, element('span', { className: 'ob-row-label', textContent: field.label }), input));
    }
  }

  global.HobunjiCustomEyesControls = Object.freeze({ mount });
})(window);
