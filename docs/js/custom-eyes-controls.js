// Character-creator controls for custom neutral eyes (js/custom-eyes.js). The host
// owns the look; this only edits it: mount(container, { speciesId, gender, getLook,
// setLook }). setLook(undefined) returns the character to the authored eyes.
(function (global) {
  'use strict';

  let editing = 'left'; // Screen side the sliders drive when the eyes differ.

  function element(tag, props = {}, ...children) {
    const node = Object.assign(global.document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  // Editing eyes turns the creator's 3D preview into its face close-up.
  function showFace() {
    const life = global.hobunjiOnboardingCharacterCreationLifePreview?.life;
    if (life) life.viewMode = 'face';
  }

  function mount(container, host) {
    const Eyes = global.HobunjiCustomEyes;
    if (!container || !Eyes) return;
    Eyes.ready().then(loaded => { if (loaded && container.isConnected) draw(container, host); });
  }

  function draw(container, host) {
    const Eyes = global.HobunjiCustomEyes, spec = Eyes.find(host.speciesId, host.gender);
    container.textContent = '';
    if (!spec) return;
    const look = host.getLook();
    const commit = next => { showFace(); host.setLook(next); draw(container, host); };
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
    const side = sides.includes(editing) ? editing : sides[0];
    if (sides.length > 1) {
      const picker = element('div', { className: 'ob-group' }, ...sides.map(s => {
        const node = button(s === 'left' ? 'Left eye' : 'Right eye', `side-${s}`, () => { editing = s; draw(container, host); });
        node.classList.toggle('ob-active', s === side);
        return node;
      }));
      container.append(picker);
    }

    const value = current[side];
    let group = '';
    for (const field of Eyes.fieldsFor(spec, side, value)) {
      if (field.min === field.max) continue; // Nothing to adjust; it returns by itself once the limits give it a range.
      if (field.group !== group) container.append(element('div', { className: 'ob-muted', textContent: group = field.group }));
      const input = element('input', { type: 'range', min: field.min, max: field.max, step: field.step, value: field.get() });
      input.dataset.obEyeField = field.id;
      input.addEventListener('input', () => { showFace(); field.set(+input.value); host.setLook(structuredClone(current)); });
      container.append(element('label', { className: 'ob-row' }, element('span', { className: 'ob-row-label', textContent: field.label }), input));
    }
  }

  global.HobunjiCustomEyesControls = Object.freeze({ mount });
})(window);
