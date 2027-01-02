// Hobunji Hollow — character-creation workflow redesign.
// onboarding-core.js remains authoritative for save/profile state; this module owns creator presentation.
(() => {
  'use strict';

  const REDESIGN_ID = 'hobunjiOnboardingCharacterCreationRedesign'; // Prevents duplicate installation.
  if (window[REDESIGN_ID]) return;

  const LORE = Object.freeze({
    slagothim: Object.freeze({
      label: 'Slagothim',
      text: 'Sloth-folk of the Northern Archipelago, and the lifeblood of cross-continental trade. Their people possess an unusual affinity for beasts, impossibly strong backs and the ability to turn completely invisible with sustained stillness. However, without regularly chewing their sacred Koma Leaf, they are cursed to move with the extreme slowness of their tree-dwelling ancestors.',
    }),
    tletingan: Object.freeze({
      label: 'Tletingan',
      text: 'Natives of the islands of Tletinga-taru and Tletinga-iku. The most populous of the Slagothim subspecies.',
    }),
    nuhongan: Object.freeze({
      label: 'Nuhongan',
      text: 'A smaller Slagothim subspecies using the same authored Tletingan appearance and anatomy: 75% of Tletingan height and 80% of Tletingan width.',
    }),
    longoran: Object.freeze({
      label: 'Longoran',
      text: 'Towering Slagothim, 50% taller and 25% wider than Tletingans, whose forward-curled backs give them a heavy, lurching gait.',
    }),
    mashtzarr: Object.freeze({
      label: 'Mashtzarr',
      text: 'Oliphanti of the Eastern Highplains. Though smaller and rounder-headed than their western cousins, the Mammakhbuur, but still tower over most other peoples of Khymeryya. Their homeland is a harsh, elevated grassland rich with deep copper mines. Most live their whole lives in isolated communities, working as miners or herders.',
    }),
    'mao-ao': Object.freeze({
      label: "Mao'ao",
      text: 'Tall, agile Yubashi native to the hot rainforests and riverlands of Tanka. Their speed, climbing ability, keen senses, and familiarity with dense jungle make them exceptionally capable travelers through terrain that can be deadly to outsiders. They are the ruling caste of the Tankan Empire, a sovereignty in which Hobunji Hollow and the entire Harugasirri Highlands stand.',
    }),
    'engh-sho': Object.freeze({
      label: 'Engh-sho',
      text: 'Sailors of the Snow-sea that pools between the twin chains of the Sho-ngyankwani Mountains. Engh-sho children are traditionally named for the first object they grasp, whose significance is interpreted by a village elder through communion with their ancestors.',
    }),
    kenkari: Object.freeze({
      label: 'Kenkari',
      text: 'Round parrotfolk of the Southern Archipelago. From their people have come renowned musicians amd playwrights, deadly bounty hunters and whistling warriors. For them an ideal life is not one of wealth, wholeness or wellbeing. For a kenkari, an great life is one interesting enough to outlive them.',
    }),
    rakakoan: Object.freeze({
      label: "Rakako'an",
      text: '', // No new culture lore is invented; the shared Kenkari description remains visible.
    }),
  });

  const KASA_RANDOM_DYE_IDS = new Set([
    'dye:CLOTH:brown',
    'dye:CLOTH:dusty_yellow',
    'dye:CLOTH:dusty_orange',
  ]); // Restricts generated ordinary Kasa outfits without removing any manual dye choices.

  const status = {
    installed: true,
    preview: 'idle',
    speciesId: null,
    gender: null,
    scale: null,
    lighting: 'game.buildZoneScene',
    materials: 'runtime HobunjiSpritePngSurface / MeshBasicMaterial',
    rendererOutput: 'runtime r128 LinearEncoding',
    shellOutline: 'runtime layer-1 shell',
    randomizedIdentity: null,
    lastError: null,
  }; // Mobile-visible diagnostics for the creator.
  window.HOBUNJI_ONBOARDING_REDESIGN_STATUS = status;

  let familyOpen = false; // Tracks whether the Slagothim/Tletingan second step is visible.
  const REST_PREVIEW_YAW = -0.18; // Native resting view, before the camera-composition offset.
  let previewScene = null; // Current creator-only Three.js scene.
  let previewBuildGeneration = 0; // Invalidates stale async avatar builds.
  let lastRenderPromise = Promise.resolve(); // Serializes rear/head portrait rendering.
  let bodyObserver = null; // Watches only for the onboarding overlay being mounted/unmounted.
  let overlayObserver = null; // Watches only direct overlay-card replacement performed by onboarding-core.
  let observedOverlay = null; // Overlay currently owned by overlayObserver.
  let enhanceQueued = false; // Coalesces core rerenders into one enhancement pass.
  let lastRandomizedIdentity = null; // Species+gender key most recently given a generated look.
  let randomizingLook = false; // Prevents the synchronous Collections transaction from re-entering itself.

  function normalizeSpecies(value) {
    const raw = String(value || '').trim().toLowerCase().replace(/[’']/g, '').replace(/_/g, '-');
    return raw === 'ghoul' ? 'mao-ao' : raw === 'rakako-an' ? 'rakakoan' : raw; // Keep culture identity; shared anatomy aliases belong to the rig.
  }

  function normalizeGender(value) {
    const raw = String(value || '').trim().toLowerCase();
    return raw === 'female' || raw === 'f' ? 'female' : 'male';
  }

  function overlayElement() {
    return document.getElementById('ob-overlay');
  }

  function creatorOverlay() {
    const overlay = overlayElement();
    return overlay?.querySelector('#ob-portrait-canvas') ? overlay : null;
  }

  function activeCoreSpecies(overlay = creatorOverlay()) {
    const active = overlay?.querySelector('[data-ob-species].ob-active');
    return normalizeSpecies(active?.dataset?.obSpecies || '');
  }

  function activeCoreGender(overlay = creatorOverlay()) {
    const active = overlay?.querySelector('[data-ob-gender].ob-active');
    return normalizeGender(active?.dataset?.obGender || 'male');
  }

  function identityFromProfile(profile, overlay = creatorOverlay()) {
    const fighter = profile?.fighter || {};
    const appearance = profile?.appearance || {};
    const speciesId = normalizeSpecies(
      profile?.speciesId || profile?.species || fighter?.speciesId || fighter?.species || appearance?.speciesId || activeCoreSpecies(overlay),
    );
    const gender = normalizeGender(profile?.gender || fighter?.gender || appearance?.gender || activeCoreGender(overlay));
    return { speciesId, gender };
  }

  function installStyle() {
    if (document.getElementById(`${REDESIGN_ID}Style`)) return;
    const style = document.createElement('style');
    style.id = `${REDESIGN_ID}Style`;
    style.textContent = `
#ob-overlay .ob-col-left{position:relative;min-width:220px}
#ob-overlay #ob-portrait-canvas.ob-portrait{position:absolute!important;left:-10000px!important;top:-10000px!important;width:200px!important;height:200px!important;opacity:0!important;pointer-events:none!important}
#ob-overlay .ob-3d-shell{position:relative;width:220px;height:300px;border:1px solid rgba(249,226,138,.18);border-radius:13px;overflow:hidden;background:radial-gradient(circle at 50% 28%,rgba(249,226,138,.07),rgba(3,9,7,.86) 70%);touch-action:none}
#ob-overlay .ob-3d-canvas{display:block;width:100%;height:100%;touch-action:none}
#ob-overlay .ob-3d-scale-label{position:absolute;left:8px;top:8px;z-index:2;padding:4px 6px;border-radius:6px;background:rgba(0,0,0,.62);border:1px solid rgba(255,255,255,.1);font-size:8px;letter-spacing:.08em;text-transform:uppercase;color:#b7ceb9;pointer-events:none}
#ob-overlay .ob-3d-zoom-controls{position:absolute;right:8px;top:8px;z-index:4;display:flex;flex-direction:column;gap:5px}
#ob-overlay .ob-3d-zoom-controls button{width:28px;height:28px;padding:0;cursor:pointer;color:#f9e28a;background:#14201f;border:1px solid #647b65;border-radius:6px;font:20px/1 'DM Mono',monospace}
#ob-overlay .ob-3d-zoom-controls button:focus-visible{outline:2px solid #f9e28a;outline-offset:2px}
#ob-overlay .ob-3d-loading{position:absolute;inset:0;z-index:3;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:9px;padding:24px;box-sizing:border-box;background:rgba(3,9,7,.76);color:#d8ead8;text-align:center;font:10px/1.4 'DM Mono',ui-monospace,monospace;pointer-events:none;transition:opacity .16s ease}
#ob-overlay .ob-3d-loading.ob-ready{opacity:0;visibility:hidden}
#ob-overlay .ob-3d-loading.ob-error{color:#ffb59e;background:rgba(20,5,3,.82)}
#ob-overlay .ob-3d-loading-spinner{width:20px;height:20px;border:2px solid rgba(249,226,138,.18);border-top-color:#f9e28a;border-radius:50%;animation:obRuntimePreviewSpin .8s linear infinite}
#ob-overlay .ob-3d-loading.ob-error .ob-3d-loading-spinner{display:none}
@keyframes obRuntimePreviewSpin{to{transform:rotate(360deg)}}
#ob-overlay .ob-3d-status{width:220px;box-sizing:border-box;font:9px/1.35 'DM Mono',ui-monospace,monospace;color:#8aad8f;text-align:center;overflow-wrap:anywhere}
#ob-overlay .ob-3d-status.ob-error{color:#ffb59e}
#ob-overlay .ob-species-description{margin:7px 0 3px;padding:9px 10px;border-left:2px solid rgba(249,226,138,.48);border-radius:0 8px 8px 0;background:rgba(249,226,138,.045);font-size:10px;line-height:1.5;color:#c9dcc8}
#ob-overlay .ob-species-description strong{display:block;margin-bottom:3px;color:#f9e28a;font-size:11px}
#ob-overlay .ob-subspecies-wrap{margin:7px 0 4px;padding:9px;border:1px solid rgba(255,255,255,.1);border-radius:10px;background:rgba(255,255,255,.025)}
#ob-overlay .ob-subspecies-title{font-size:8px;text-transform:uppercase;letter-spacing:.12em;color:#8aad8f;margin-bottom:6px}
#ob-overlay .ob-subspecies-group{display:flex;gap:5px;flex-wrap:wrap}
#ob-overlay .ob-subspecies-description{margin-top:7px;font-size:9px;line-height:1.45;color:#a9c1ad}
#ob-overlay .ob-family-btn.ob-active{background:rgba(249,226,138,.11);border-color:rgba(249,226,138,.42);color:#f9e28a}
#ob-overlay .ob-subspecies-unavailable{position:relative}
#ob-overlay .ob-subspecies-unavailable::after{content:'Unavailable';display:block;font-size:7px;line-height:1;margin-top:2px;letter-spacing:.05em;text-transform:uppercase}
@media (max-width:560px){#ob-overlay .ob-col-left{min-width:0}.ob-3d-shell{width:min(270px,82vw)!important;height:min(330px,44vh)!important}.ob-3d-status{width:min(270px,82vw)!important}#ob-overlay .ob-col-right{width:100%}}
`;
    document.head.appendChild(style);
  }

  function speciesDescriptionHtml(entry) {
    return entry ? `<div class="ob-species-description"><strong>${entry.label}</strong>${entry.text}</div>` : '';
  }

  function speciesGroup(overlay) {
    const tletinganButton = overlay?.querySelector('[data-ob-species="tletingan"]');
    return tletinganButton?.closest?.('.ob-group') || null;
  }

  function renderSpeciesDetails(overlay, group, tletinganButton) {
    group.parentElement?.querySelector('[data-ob-redesign-details="1"]')?.remove();
    const currentSpecies = activeCoreSpecies(overlay);
    const tletinganActive = currentSpecies === 'tletingan' || !!tletinganButton?.classList.contains('ob-active');
    const nuhonganButton = group.querySelector('[data-ob-species="nuhongan"]'); // Existing core button owns the saved Nuhongan identity.
    const nuhonganActive = currentSpecies === 'nuhongan'; // Keeps the family panel open for smaller Slagothim.
    const longoranButton = group.querySelector('[data-ob-species="longoran"]'); // Core save selection for the larger Slagothim.
    const longoranActive = currentSpecies === 'longoran'; // Keeps Longoran highlighted after rebuild.
    familyOpen = tletinganActive || nuhonganActive || longoranActive; // Derive from core selection on every rebuild, not a previous session.

    const familyButton = group.querySelector('[data-ob-family="slagothim"]');
    const kenkariActive = currentSpecies === 'kenkari' || currentSpecies === 'rakakoan'; // Either culture highlights the parent family.
    const showFamily = !kenkariActive && (familyOpen || tletinganActive || nuhonganActive || longoranActive);
    familyButton?.classList.toggle('ob-active', showFamily);
    group.querySelector('[data-ob-family="kenkari"]')?.classList.toggle('ob-active', kenkariActive);

    const details = document.createElement('div');
    details.dataset.obRedesignDetails = '1';

    if (!showFamily && !kenkariActive) {
      details.innerHTML = speciesDescriptionHtml(LORE[currentSpecies]);
      group.after(details);
      return;
    }

    details.innerHTML = speciesDescriptionHtml(kenkariActive ? LORE.kenkari : LORE.slagothim);
    const subspecies = document.createElement('div');
    subspecies.className = 'ob-subspecies-wrap';
    const islanderButton = group.querySelector('[data-ob-species="kenkari"]'); // Real core identity behind the Islander label.
    const rakakoanButton = group.querySelector('[data-ob-species="rakakoan"]'); // Real core identity behind the Rakako'an label.
    const unavailable = button => !button || button.disabled ? ' disabled' : ''; // Never bypass disabled grooming controls or missing species.
    subspecies.innerHTML = kenkariActive ? `
      <div class="ob-subspecies-title">Culture</div>
      <div class="ob-subspecies-group">
        <button type="button" class="ob-sel-btn${currentSpecies === 'kenkari' ? ' ob-active' : ''}" data-ob-subspecies="kenkari"${unavailable(islanderButton)}>Islander</button>
        <button type="button" class="ob-sel-btn${currentSpecies === 'rakakoan' ? ' ob-active' : ''}" data-ob-subspecies="rakakoan"${unavailable(rakakoanButton)}>Rakako'an</button>
      </div>
      ` : `
      <div class="ob-subspecies-title">Slagothim subspecies</div>
      <div class="ob-subspecies-group">
        <button type="button" class="ob-sel-btn${tletinganActive ? ' ob-active' : ''}" data-ob-subspecies="tletingan"${unavailable(tletinganButton)}>Tletingan</button>
        <button type="button" class="ob-sel-btn${nuhonganActive ? ' ob-active' : ''}" data-ob-subspecies="nuhongan"${unavailable(nuhonganButton)}>Nuhongan</button>
        <button type="button" class="ob-sel-btn${longoranActive ? ' ob-active' : ''}" data-ob-subspecies="longoran"${unavailable(longoranButton)}>Longoran</button>
      </div>
      <div class="ob-subspecies-description"><strong>${(LORE[currentSpecies] || LORE.tletingan).label}:</strong> ${(LORE[currentSpecies] || LORE.tletingan).text}</div>`;
    details.appendChild(subspecies);
    group.after(details);

    for (const button of subspecies.querySelectorAll('[data-ob-subspecies]')) {
      const coreButton = group.querySelector(`[data-ob-species="${button.dataset.obSubspecies}"]`); // Routes each supported subspecies through the core identity/randomization handler.
      if (!coreButton || coreButton.disabled) continue;
      button.addEventListener('click', () => {
        if (currentSpecies === button.dataset.obSubspecies) return; // Re-clicking the active choice must preserve custom appearance.
        familyOpen = !kenkariActive;
        coreButton.click();
      });
    }
  }

  function enhanceSpeciesWorkflow(overlay) {
    const group = speciesGroup(overlay);
    if (!group) return;
    const tletinganButton = group.querySelector('[data-ob-species="tletingan"]');
    if (!tletinganButton) return;

    tletinganButton.hidden = true;
    const nuhonganButton = group.querySelector('[data-ob-species="nuhongan"]'); // Nuhongan shares the Slagothim family row instead of a separate top-level choice.
    if (nuhonganButton) nuhonganButton.hidden = true;
    const longoranButton = group.querySelector('[data-ob-species="longoran"]'); // Only the subspecies picker should show the button.
    if (longoranButton) longoranButton.hidden = true;
    if (tletinganButton.classList.contains('ob-active')) familyOpen = true;

    const maoButton = group.querySelector('[data-ob-species="mao-ao"]');
    if (maoButton && maoButton.textContent !== "Mao'ao") maoButton.textContent = "Mao'ao";

    let familyButton = group.querySelector('[data-ob-family="slagothim"]');
    if (!familyButton) {
      familyButton = document.createElement('button');
      familyButton.type = 'button';
      familyButton.className = 'ob-sel-btn ob-family-btn';
      familyButton.dataset.obFamily = 'slagothim';
      familyButton.textContent = 'Slagothim';
      tletinganButton.before(familyButton);
      familyButton.addEventListener('click', () => {
        if (['tletingan', 'nuhongan', 'longoran'].includes(activeCoreSpecies(overlay))) return; // Preserve the chosen Slagothim variant and custom appearance.
        familyOpen = true;
        tletinganButton.click(); // Slagothim's first/current available subspecies is Tletingan; core owns the real state change.
      });
    }

    familyButton.disabled = tletinganButton.disabled; // Grooming must not allow species changes through a proxy.
    const islanderButton = group.querySelector('[data-ob-species="kenkari"]'); // Parent family's default core choice.
    const rakakoanButton = group.querySelector('[data-ob-species="rakakoan"]'); // Child choice belongs only in the culture panel.
    if (islanderButton) {
      islanderButton.hidden = true;
      if (rakakoanButton) rakakoanButton.hidden = true;
      let kenkariFamilyButton = group.querySelector('[data-ob-family="kenkari"]'); // Reuse the existing parent button on enhancement reruns.
      if (!kenkariFamilyButton) {
        kenkariFamilyButton = document.createElement('button');
        kenkariFamilyButton.type = 'button';
        kenkariFamilyButton.className = 'ob-sel-btn ob-family-btn';
        kenkariFamilyButton.dataset.obFamily = 'kenkari';
        kenkariFamilyButton.textContent = 'Kenkari';
        islanderButton.before(kenkariFamilyButton);
        kenkariFamilyButton.addEventListener('click', () => {
          const current = activeCoreSpecies(overlay); // Avoid rerolling the selected culture when already in this family.
          if (current !== 'kenkari' && current !== 'rakakoan') islanderButton.click();
        });
      }
      kenkariFamilyButton.disabled = islanderButton.disabled;
    }

    group.querySelectorAll('[data-ob-species]').forEach(button => {
      if (button.dataset.obRedesignBound === '1') return;
      button.dataset.obRedesignBound = '1';
      button.addEventListener('click', () => {
        if (button.dataset.obSpecies !== 'tletingan' && button.dataset.obSpecies !== 'nuhongan' && button.dataset.obSpecies !== 'longoran') familyOpen = false;
      }, true);
    });

    renderSpeciesDetails(overlay, group, tletinganButton);
  }

  function randomIndex(length) {
    return length > 0 ? Math.floor(Math.random() * length) : -1;
  }

  function chooseRandom(array) {
    return array.length ? array[randomIndex(array.length)] : null;
  }

  function clickRandomBodyColors(overlay) {
    const primary = [...overlay.querySelectorAll('[data-ob-a]')];
    const secondary = [...overlay.querySelectorAll('[data-ob-b]')];
    if (!primary.length || !secondary.length) return;

    const primaryIndex = randomIndex(primary.length);
    let secondaryIndex = randomIndex(secondary.length);
    if (secondary.length > 1 && secondaryIndex === primaryIndex) secondaryIndex = (secondaryIndex + 1) % secondary.length;
    primary[primaryIndex]?.click();
    secondary[secondaryIndex]?.click();
    chooseRandom([...overlay.querySelectorAll('[data-ob-c]')])?.click(); // Randomize the independent Rakako'an eyepatch too.
  }

  function randomizeAppearanceCosmetics(overlay) {
    for (const select of overlay.querySelectorAll('[data-ob-slot]')) {
      if (select.disabled || !select.options.length) continue;
      const option = chooseRandom([...select.options]);
      if (!option) continue;
      select.value = option.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function kasaKindForOption(option) {
    const haystack = `${option?.value || ''} ${option?.textContent || ''}`.toLowerCase();
    if (!haystack.includes('kasa')) return null;
    if (/bowl[-_\s]?kasa|bowlkasa/.test(haystack)) return 'kenkari-bowl-kasa';
    return 'ordinary-kasa';
  }

  function randomClothingOptionAllowed(option, speciesId, gender) {
    const kind = kasaKindForOption(option);
    if (!kind) return true;
    if (gender !== 'male') return false;
    if (speciesId === 'rakakoan') speciesId = 'kenkari'; // Preserve the shared Kenkari clothing randomization rule, not the saved identity.
    if (kind === 'kenkari-bowl-kasa') return speciesId === 'kenkari';
    return speciesId === 'tletingan' || speciesId === 'nuhongan' || speciesId === 'longoran' || speciesId === 'mao-ao';
  }

  function randomizeVisibleClothing(overlay, speciesId, gender) {
    const selects = [...overlay.querySelectorAll('.ob-equip-sel')].filter(select => !select.disabled);
    if (!selects.length) return { kasaSelected: false, kasaKind: null };

    let choseClothing = false;
    const forceable = [];
    for (const select of selects) {
      const allowed = [...select.options].filter(option => randomClothingOptionAllowed(option, speciesId, gender));
      const nonEmpty = allowed.filter(option => option.value);
      if (nonEmpty.length) forceable.push({ select, nonEmpty });
      if (!allowed.length) continue;

      const category = select.dataset.obEquipCat;
      const pool = category === 'torso' && nonEmpty.length ? nonEmpty : allowed;
      const chosen = chooseRandom(pool);
      select.value = chosen?.value || '';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      if (select.value) choseClothing = true;
    }

    if (!choseClothing && forceable.length) {
      const forced = chooseRandom(forceable);
      const option = chooseRandom(forced.nonEmpty);
      forced.select.value = option.value;
      forced.select.dispatchEvent(new Event('change', { bubbles: true }));
    }

    const selectedHat = overlay.querySelector('.ob-equip-sel[data-ob-equip-cat="hat"]')?.selectedOptions?.[0] || null;
    const kasaKind = kasaKindForOption(selectedHat);
    return { kasaSelected: !!kasaKind && (window.ClothingDyeGroups?.groupFor(selectedHat?.value) || 'cloth') === 'cloth', kasaKind }; // Material hats no longer constrain ordinary cloth dyes.
  }

  function kasaRandomDyeButtonAllowed(button) {
    const id = button?.dataset?.obClothDyeA || button?.dataset?.obClothDyeB || '';
    if (KASA_RANDOM_DYE_IDS.has(id)) return true;
    const label = String(button?.title || '').trim().toLowerCase();
    return label === 'brown' || label === 'dusty yellow' || label === 'dusty orange';
  }

  function clickRandomDye(attributeName, kasaRestricted = false) {
    const overlay = creatorOverlay();
    const buttons = overlay ? [...overlay.querySelectorAll(`[${attributeName}]`)] : [];
    if (!buttons.length) return;
    const pool = kasaRestricted ? buttons.filter(kasaRandomDyeButtonAllowed) : buttons;
    chooseRandom(pool)?.click(); // Empty restricted pool means leave the current dye instead of violating the ordinary-Kasa palette rule.
  }

  function randomizeCreationLook(overlay, speciesId, gender) {
    if (window.HobunjiOnboarding?.creatorSessionInfo?.()?.cosmeticsOnly) return; // Grooming begins with the current character, never a randomized replacement.
    const identityKey = `${speciesId}::${gender}`;
    if (randomizingLook || !speciesId || identityKey === lastRandomizedIdentity) return;
    randomizingLook = true;
    lastRandomizedIdentity = identityKey; // Set before synthetic rerenders so observer callbacks cannot repeat the transaction.
    status.randomizedIdentity = identityKey;

    try {
      clickRandomBodyColors(overlay);
      randomizeAppearanceCosmetics(overlay);

      const collectionsTab = overlay.querySelector('[data-ob-tab="collections"]');
      collectionsTab?.click(); // Core rerenders synchronously; all following queries intentionally reacquire the current DOM.
      let current = creatorOverlay();
      const clothingRoll = current ? randomizeVisibleClothing(current, speciesId, gender) : { kasaSelected: false, kasaKind: null };
      const restrictOrdinaryKasaDyes = clothingRoll.kasaKind === 'ordinary-kasa' && clothingRoll.kasaSelected && (speciesId === 'tletingan' || speciesId === 'nuhongan' || speciesId === 'longoran' || speciesId === 'mao-ao');

      clickRandomDye('data-ob-cloth-dye-a', restrictOrdinaryKasaDyes);
      clickRandomDye('data-ob-cloth-dye-b', restrictOrdinaryKasaDyes);
      if (creatorOverlay()?.querySelector('[data-ob-equip-cat="pants"]')?.value) clickRandomDye('data-ob-pants-dye');

      current = creatorOverlay();
      current?.querySelector('[data-ob-tab="appearance"]')?.click();
    } finally {
      randomizingLook = false;
    }
  }

  function setPreviewStatus(text, isError = false) {
    const node = creatorOverlay()?.querySelector('.ob-3d-status');
    if (!node) return;
    node.textContent = text;
    node.classList.toggle('ob-error', isError);
  }

  function setPreviewLoading(text, state = 'loading') {
    const loading = creatorOverlay()?.querySelector('.ob-3d-loading');
    if (!loading) return;
    const label = loading.querySelector('.ob-3d-loading-text');
    if (label) label.textContent = text;
    loading.classList.toggle('ob-ready', state === 'ready');
    loading.classList.toggle('ob-error', state === 'error');
  }

  function makeRuntimeShellOutlineMaterial(THREE) {
    // Node-material renderers (WebGPU) draw the same inverted-hull shell in TSL.
    if (window.OutlineNodeMaterials?.enabled?.(THREE)) return window.OutlineNodeMaterials.shell(THREE);
    return new THREE.ShaderMaterial({
      side: THREE.BackSide,
      fog: true,
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        { uThickness: { value: 0.006 } },
      ]),
      vertexShader: `
        uniform float uThickness;
        varying float vFogDepth;
        void main() {
          #ifdef USE_INSTANCING
            mat4 mvMatrix = modelViewMatrix * instanceMatrix;
            vec3 viewNormal = normalize(mat3(mvMatrix) * normal);
          #else
            mat4 mvMatrix = modelViewMatrix;
            vec3 viewNormal = normalize(normalMatrix * normal);
          #endif
          vec4 viewPos = mvMatrix * vec4(position, 1.0);
          vec4 clip = projectionMatrix * viewPos;
          vec4 clipN = projectionMatrix * (viewPos + vec4(viewNormal, 0.0));
          vec2 dir = clipN.xy / clipN.w - clip.xy / clip.w;
          float len = length(dir);
          dir = (len > 1e-5) ? dir / len : vec2(0.0, 0.0);
          clip.xy += dir * uThickness * clip.w;
          gl_Position = clip;
          vFogDepth = -viewPos.z;
        }
      `,
      fragmentShader: `
        uniform vec3 fogColor;
        #ifdef FOG_EXP2
          uniform float fogDensity;
        #else
          uniform float fogNear;
          uniform float fogFar;
        #endif
        varying float vFogDepth;
        void main() {
          vec3 outlineColor = vec3(0.0);
          #ifdef USE_FOG
            #ifdef FOG_EXP2
              float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
            #else
              float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
            #endif
            outlineColor = mix(outlineColor, fogColor, fogFactor);
          #endif
          gl_FragColor = vec4(outlineColor, 1.0);
        }
      `,
      depthWrite: false,
      depthFunc: THREE.LessDepth,
    });
  }

  function disposePreviewScene() {
    const sceneState = previewScene;
    previewScene = null;
    if (!sceneState) return;
    sceneState.running = false;
    try { sceneState.feet?.dispose?.(); } catch (_) {}
    try { window.PNGPlaneAvatar?.disposeAvatarModel?.(sceneState.model); } catch (_) {}
    try { sceneState.avatarGroup?.parent?.remove?.(sceneState.avatarGroup); } catch (_) {}
    try { sceneState.shellOutlineMaterial?.dispose?.(); } catch (_) {}
    try { sceneState.renderer?.dispose?.(); } catch (_) {}
  }

  async function copyFacingDiagnostics(text, field, feedback) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard API unavailable');
      await navigator.clipboard.writeText(text);
      feedback.textContent = 'Copied diagnostics';
    } catch (_) {
      field.focus();
      field.select();
      field.setSelectionRange(0, text.length);
      try {
        feedback.textContent = document.execCommand('copy') ? 'Copied diagnostics' : 'Copy unavailable; diagnostics selected below';
      } catch (_) { feedback.textContent = 'Copy unavailable; diagnostics selected below'; }
    }
  }

  function installFacingDiagnostics(sceneState, model, profile) {
    const plane = model.userData?.neckRig?.skinnedPlane || model.getObjectByName?.('npc_avatar_front_plane'); // Samples the actual portrait draw after render decorators apply their temporary transforms.
    if (!plane) return;
    const previous = plane.onBeforeRender; // Preserves hand/portrait hooks already installed on this mesh.
    plane.onBeforeRender = function (...args) {
      previous?.apply(this, args);
      if (!sceneState.captureFacing || args[1]?.overrideMaterial) return;
      sceneState.captureFacing = false;
      const camera = args[2]; // Uses this render's camera, including the creator composition hook.
      const THREE = sceneState.THREE; // Creates vectors only on a requested diagnostic capture.
      const position = this.getWorldPosition(new THREE.Vector3()); // Origin for the camera-facing dot product.
      const towardCamera = camera.getWorldPosition(new THREE.Vector3()).sub(position).normalize(); // Actual camera bearing at draw time.
      const normal = new THREE.Vector3(0, 0, 1).transformDirection(this.matrixWorld); // World direction of the front portrait plane.
      const determinant = this.matrixWorld.determinant(); // A mirrored parent reverses triangle winding even when its normal points forward.
      const frontDot = normal.dot(towardCamera) * (determinant < 0 ? -1 : 1); // Positive selects the front-facing triangles; negative selects rear artwork.
      const toDegrees = node => Number((Number(node?.rotation?.y || 0) * 180 / Math.PI).toFixed(2)); // Formats the separate root/body/head yaw owners for the mobile dump.
      const snapshot = {
        latestChange: 'Nuhongan selection is owned by the creator; facing investigation preserves existing transforms.',
        speciesId: status.speciesId, gender: status.gender,
        renderedSide: frontDot >= 0 ? 'front' : 'behind', frontDot, determinant,
        rootYawDeg: toDegrees(sceneState.root), bodyYawDeg: toDegrees(model.parent),
        inputYawDeg: Number((Number(sceneState.yaw || 0) * 180 / Math.PI).toFixed(2)),
        pointerActive: !!sceneState.pointer,
        neckYawDeg: toDegrees(model.userData?.neckRig?.neckJoint),
        cameraPosition: camera.position.toArray(), worldMatrix: this.matrixWorld.toArray(),
        frontHeadUrl: profile?.fighter?.headUrl || null,
        portraitsFlipped: window.PNGPlaneAvatar?.getPortraitsFlipped?.(),
        stance: window.WeaponToolStances?.debugSnapshot?.() || null,
      }; // Retained in the existing status object and the visible diagnostic panel.
      status.facingDiagnostics = snapshot;
      const panel = sceneState.canvas.parentElement?.querySelector('.ob-facing-diagnostics'); // Current creator panel survives only as long as its canvas does.
      if (!panel) return;
      panel.replaceChildren();
      const text = JSON.stringify(snapshot, null, 2); // One capture supplies both the visible field and clipboard.
      const controls = document.createElement('div'); // Keeps explicit copy and close actions within reach while scrolling.
      controls.style.cssText = 'position:sticky;top:0;background:#14201f;padding:4px;z-index:1;display:flex;gap:8px;flex-wrap:wrap';
      const copy = document.createElement('button'); // User gesture enables the browser clipboard permission.
      copy.type = 'button';
      copy.textContent = 'Copy diagnostics';
      const close = document.createElement('button'); // Closing no longer competes with selecting the diagnostic text.
      close.type = 'button';
      close.textContent = 'Close';
      close.addEventListener('click', () => { panel.hidden = true; });
      const feedback = document.createElement('span'); // Reports copy success or a selected-text fallback.
      feedback.setAttribute('role', 'status');
      const dump = document.createElement('textarea'); // Readonly selectable fallback stays inside the mobile viewport.
      dump.readOnly = true;
      dump.value = text;
      dump.setAttribute('aria-label', 'Character preview diagnostics');
      dump.style.cssText = 'box-sizing:border-box;width:100%;height:260px;font:inherit;color:inherit;background:transparent;white-space:pre-wrap;overflow-wrap:anywhere';
      copy.addEventListener('click', () => copyFacingDiagnostics(text, dump, feedback));
      controls.append(copy, close, feedback);
      panel.append(controls, dump);
      for (const face of ['front', 'back']) {
        const label = document.createElement('div'); // Identifies which authored canvas supplied each side independently of rotations.
        label.textContent = `${face} texture`;
        panel.appendChild(label);
        try {
          const image = document.createElement('img'); // Shows texture provenance to distinguish rear artwork from a yaw/culling error.
          image.alt = `${face} portrait texture`;
          image.src = model.userData[`${face}Texture`].image.toDataURL();
          image.style.cssText = 'width:150px;height:150px;object-fit:contain;background:#405046';
          panel.appendChild(image);
        } catch (error) { label.textContent += `: ${error.message}`; }
      }
    };
  }

  function renderPreviewFrame(sceneState) {
    const { renderer, scene, camera, shellOutlineMaterial, root } = sceneState;
    // One composition transaction covers base and outline. Gameplay renderers never see it.
    const restoreComposition = window.hobunjiOnboardingCharacterCreationCameraComposition?.beginPreviewPose?.(root, camera, sceneState.zoom);
    try {
      const baseMask = camera.layers.mask;
      renderer.render(scene, camera);

      const previousOverride = scene.overrideMaterial;
      const previousAutoClearColor = renderer.autoClearColor;
      const previousAutoClearDepth = renderer.autoClearDepth;
      try {
        renderer.autoClearColor = false;
        renderer.autoClearDepth = false;
        scene.overrideMaterial = shellOutlineMaterial;
        camera.layers.set(1);
        renderer.render(scene, camera);
      } finally {
        camera.layers.mask = baseMask;
        scene.overrideMaterial = previousOverride;
        renderer.autoClearColor = previousAutoClearColor;
        renderer.autoClearDepth = previousAutoClearDepth;
      }
    } finally {
      restoreComposition?.();
    }
  }

  // Reframe on avatar builds and viewport resize, never on each animation frame.
  function updatePreviewCamera(state) {
    const { THREE, camera, cameraTarget } = state;
    const distance = Math.max(0.6, state.frameDistance / state.zoom);
    camera.position.copy(cameraTarget).add(new THREE.Vector3(0.43, 0.20, 0.88).normalize().multiplyScalar(distance));
    camera.lookAt(cameraTarget);
  }

  function fitPreviewCamera(state, avatarGroup) {
    avatarGroup.updateWorldMatrix(true, true);
    const bounds = new state.THREE.Box3().setFromObject(avatarGroup); // Fit the actual scaled avatar and feet, excluding the scene grid.
    if (bounds.isEmpty()) return;
    const size = bounds.getSize(new state.THREE.Vector3());
    if (![size.x, size.y, size.z].every(Number.isFinite)) return;
    const aspect = Math.max(0.35, state.canvas.clientWidth / Math.max(1, state.canvas.clientHeight));
    const halfFovTangent = Math.tan(state.camera.fov * Math.PI / 360);
    const fitDistance = Math.max(size.y / (2 * halfFovTangent), Math.max(size.x, size.z) / (2 * halfFovTangent * aspect));
    state.frameDistance = Math.max(0.75, Math.min(5.5, fitDistance * 1.18)); // Breathing room for the silhouette.
    state.cameraTarget.copy(bounds.getCenter(new state.THREE.Vector3()));
    updatePreviewCamera(state);
  }

  function makePreviewScene(canvas) {
    const THREE = window.THREE;
    if (!THREE?.WebGLRenderer && !window.HobunjiRenderer) throw new Error('Three.js runtime is unavailable.');

    // The game's renderer kind (js/renderer-backend.js): the avatar factories build node materials under WebGPU.
    const params = { canvas, antialias: true, alpha: true, preserveDrawingBuffer: false };
    const renderer = window.HobunjiRenderer ? window.HobunjiRenderer.create(params) : new THREE.WebGLRenderer(params);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    if ('outputEncoding' in renderer && THREE.LinearEncoding !== undefined) renderer.outputEncoding = THREE.LinearEncoding; // Runtime r128 leaves outputEncoding at its LinearEncoding default; the old sRGB override gamma-washed the unlit PNG planes.

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, 1, 0.01, 100);
    camera.position.set(1.55, 1.08, 2.75);
    camera.lookAt(0, 0.53, 0);

    scene.add(new THREE.AmbientLight(0xfff0e0, 0.7));
    const sun = new THREE.DirectionalLight(0xffeedd, 1.1);
    sun.position.set(4, 8, 2);
    scene.add(sun);

    const grid = new THREE.GridHelper(4, 8, 0x526f5a, 0x26372b);
    grid.position.y = 0;
    scene.add(grid);

    const root = new THREE.Group();
    root.name = 'OnboardingCharacterPreviewRoot';
    scene.add(root);

    const sceneState = {
      THREE, renderer, scene, camera, root, canvas,
      shellOutlineMaterial: makeRuntimeShellOutlineMaterial(THREE),
      avatarGroup: null, model: null, feet: null,
      running: true, yaw: REST_PREVIEW_YAW, pointer: null,
      cameraTarget: new THREE.Vector3(0, 0.53, 0), frameDistance: 3.15, zoom: 1, // Used by auto-framing and zoom buttons.
      lastWidth: 0, lastHeight: 0,
    };

    canvas.addEventListener('pointerdown', event => {
      sceneState.pointer = { id: event.pointerId, x: event.clientX, yaw: sceneState.yaw };
      try { canvas.setPointerCapture(event.pointerId); } catch (_) {}
    });
    canvas.addEventListener('pointermove', event => {
      const pointer = sceneState.pointer;
      if (!pointer || pointer.id !== event.pointerId) return;
      sceneState.yaw = pointer.yaw + (event.clientX - pointer.x) * 0.012;
    });
    const endPointer = event => {
      if (sceneState.pointer?.id === event.pointerId) sceneState.pointer = null;
    };
    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', endPointer);

    const frame = () => {
      if (!sceneState.running) return;
      if (!canvas.isConnected) {
        disposePreviewScene();
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(1, Math.floor(rect.width));
      const height = Math.max(1, Math.floor(rect.height));
      if (width !== sceneState.lastWidth || height !== sceneState.lastHeight) {
        sceneState.lastWidth = width;
        sceneState.lastHeight = height;
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
        if (sceneState.avatarGroup) fitPreviewCamera(sceneState, sceneState.avatarGroup); // Refit on orientation changes.
      }
      root.rotation.y = sceneState.yaw;
      renderPreviewFrame(sceneState);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    return sceneState;
  }

  function ensurePreviewShell(overlay) {
    const left = overlay.querySelector('.ob-col-left');
    const sourceCanvas = left?.querySelector('#ob-portrait-canvas');
    if (!left || !sourceCanvas) return null;

    let shell = left.querySelector('.ob-3d-shell');
    if (!shell) {
      shell = document.createElement('div');
      shell.className = 'ob-3d-shell';
      shell.innerHTML = `
        <canvas class="ob-3d-canvas" aria-label="To-scale 3D preview of your in-game character"></canvas>
        <div class="ob-3d-scale-label">Runtime scale · drag to rotate</div>
        <div class="ob-3d-zoom-controls" data-ctrl-transparent><button type="button" data-ob-zoom="in" aria-label="Zoom preview in">+</button><button type="button" data-ob-zoom="out" aria-label="Zoom preview out">−</button></div>
        <div class="ob-3d-loading"><div class="ob-3d-loading-spinner" aria-hidden="true"></div><div class="ob-3d-loading-text">Loading character preview…</div></div>`;
      sourceCanvas.after(shell);
      const oldHint = left.querySelector('.ob-preview-hint');
      if (oldHint) oldHint.textContent = 'To-scale in-game preview';
      const debug = document.createElement('div');
      debug.className = 'ob-3d-status';
      debug.textContent = '3D preview: preparing…';
      shell.after(debug);
    }

    const canvas = shell.querySelector('.ob-3d-canvas');
    if (!shell.dataset.zoomBound) {
      shell.dataset.zoomBound = 'true'; // One listener per preview shell, shared by pointer and ControllerUI clicks.
      shell.addEventListener('click', event => {
        const control = event.target.closest('[data-ob-zoom]');
        if (!control || previewScene?.canvas !== canvas) return;
        previewScene.zoom = Math.max(0.75, Math.min(4, previewScene.zoom * (control.dataset.obZoom === 'in' ? 1.25 : 0.8)));
        updatePreviewCamera(previewScene);
      });
    }
    if (!shell.querySelector('.ob-facing-debug-button')) {
      const button = document.createElement('button'); // Explicit on-demand diagnostic capture; never adds per-frame serialization.
      button.type = 'button';
      button.className = 'ob-facing-debug-button';
      button.textContent = 'Preview diagnostics';
      button.style.cssText = 'position:absolute;bottom:22px;left:8px;z-index:4;font-size:10px';
      const panel = document.createElement('div'); // Expandable, scrollable text and front/rear textures for mobile inspection.
      panel.className = 'ob-facing-diagnostics';
      panel.hidden = true;
      panel.style.cssText = 'position:absolute;inset:4px;z-index:5;overflow:auto;background:#14201ff5;padding:10px;font-size:10px;white-space:pre-wrap';
      panel.addEventListener('pointerdown', event => event.stopPropagation());
      button.addEventListener('pointerdown', event => event.stopPropagation());
      button.addEventListener('click', () => {
        panel.hidden = false;
        panel.textContent = 'Capturing next portrait draw…';
        if (previewScene?.canvas === canvas) previewScene.captureFacing = true;
      });
      shell.append(button, panel);
    }
    if (!canvas) return sourceCanvas;
    if (!previewScene || previewScene.canvas !== canvas) {
      disposePreviewScene();
      try {
        previewScene = makePreviewScene(canvas);
      } catch (error) {
        status.preview = 'error';
        status.lastError = error?.message || String(error);
        setPreviewStatus(`3D preview unavailable: ${status.lastError}`, true);
        setPreviewLoading(`Preview failed to load: ${status.lastError}`, 'error');
      }
    }
    return sourceCanvas;
  }

  function runtimeScaleFor(speciesId, gender) {
    return window.HobunjiCharacterRigScale?.scaleFor?.(speciesId, gender)
      || window.HobunjiCharacterRigScaleDefaults?.scaleFor?.(speciesId, gender)
      || { x: 1, y: 1, head: 1, offsetY: 0 };
  }

  function clearAvatarFromPreview(sceneState) {
    if (!sceneState) return;
    try { sceneState.feet?.dispose?.(); } catch (_) {}
    try { window.PNGPlaneAvatar?.disposeAvatarModel?.(sceneState.model); } catch (_) {}
    try { sceneState.avatarGroup?.parent?.remove?.(sceneState.avatarGroup); } catch (_) {}
    sceneState.avatarGroup = null;
    sceneState.model = null;
    sceneState.feet = null;
  }

  async function buildRuntimeAvatar(frontCanvas, profile, buildGeneration) {
    const overlay = creatorOverlay();
    if (!overlay || !frontCanvas?.isConnected || buildGeneration !== previewBuildGeneration) return;

    const sourceCanvas = ensurePreviewShell(overlay);
    const sceneState = previewScene;
    if (!sceneState || !sourceCanvas) return;
    if (!window.NpcAvatarPreview?.renderProfileToCanvas || !window.PNGPlaneAvatar?.buildSinglePlaneAvatarModel) {
      throw new Error('Runtime avatar preview helpers are unavailable.');
    }

    const identity = identityFromProfile(profile, overlay);
    if (!identity.speciesId) throw new Error('Could not resolve the selected species.');

    const portraitSize = Math.max(64, Number(frontCanvas.width) || 200);
    const backCanvas = Object.assign(document.createElement('canvas'), { width: portraitSize, height: portraitSize });
    const headCanvas = Object.assign(document.createElement('canvas'), { width: portraitSize, height: portraitSize });
    const childRecord = window.HobunjiOnboarding?.creatorSessionInfo?.()?.child ? { role: 'child' } : null;
    const recorded = !childRecord && window.PortraitHeadResize ? Object.assign(document.createElement('canvas'), { width: portraitSize, height: portraitSize }) : null;
    if (recorded) { // The 2D creator canvas was painted without the head/body recording; paint it again and hand that over.
      window.PortraitHeadResize.mark(profile);
      await window.NpcAvatarPreview.renderProfileToCanvas(recorded, profile, { forceEyesOpen: true });
    }
    await window.NpcAvatarPreview.renderProfileToCanvas(backCanvas, profile, { portraitView: 'behind', forceEyesOpen: true });
    await window.NpcAvatarPreview.renderProfileToCanvas(headCanvas, profile, { onlyHeadSprite: true, forceEyesOpen: true });
    if (buildGeneration !== previewBuildGeneration || previewScene !== sceneState || !sceneState.canvas.isConnected) return;

    if (recorded) window.PortraitHeadResize.copy(frontCanvas, recorded);

    clearAvatarFromPreview(sceneState);
    const THREE = sceneState.THREE;
    const group = new THREE.Group();
    group.name = `OnboardingPlayerPreview_${identity.speciesId}_${identity.gender}`;

    const avatarCfg = window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar || {};
    const baseWidth = Number(avatarCfg.worldModelWidth) > 0 ? Number(avatarCfg.worldModelWidth) : 0.9;
    const model = window.PNGPlaneAvatar.buildSinglePlaneAvatarModel(THREE, frontCanvas, {
      backCanvas,
      headCanvas,
      neckRig: true,
      profile,
      appearance: { speciesId: identity.speciesId, gender: identity.gender },
      speciesId: identity.speciesId,
      gender: identity.gender,
      modelWidth: baseWidth,
      modelHeight: baseWidth,
      name: `${group.name}_portrait`,
      userData: { source: 'onboarding-character-creator', nonInteractive: true },
      ...(childRecord ? { npcRecord: childRecord } : {}), // In-game dream-child sessions preview real child proportions (PNGPlaneAvatar.childScaleFor).
    });
    model.userData.proceduralHandParent = group;
    model.userData.rigAvatarProfile = profile;
    group.add(model);

    const modelHeight = Number(model.userData.portraitModelHeight) || baseWidth;
    const modelWidth = Number(model.userData.portraitModelWidth) || baseWidth;
    model.position.y = modelHeight / 2;

    const feet = window.ProceduralLegAnimation?.attach?.(THREE, group, {
      speciesId: identity.speciesId,
      gender: identity.gender,
      bodyColors: profile?.bodyColors,
      modelWidth,
      modelHeight,
      handAttachY: model.userData.handAttachY,
      name: `${group.name}_feet`,
      profile,
      portraitSize,
    }) || null;
    feet?.update?.(0, 0, false, null);
    sceneState.root.add(group);
    const scale = runtimeScaleFor(identity.speciesId, identity.gender);
    if (window.HobunjiCharacterRigScale?.applyToParent) {
      window.HobunjiCharacterRigScale.applyToParent(group, identity.speciesId, identity.gender, scale, 0);
    } else {
      group.scale.set(Number(scale.x) || 1, Number(scale.y) || 1, 1);
    }
    window.ProceduralHandFrameDriver?.syncNow?.();

    sceneState.avatarGroup = group;
    sceneState.model = model;
    sceneState.feet = feet; // Publish ownership before any await so a newer build or close disposes the pending mesh.
    const pants = profile?.pantsPresentation; // Shared renderer selects explicit gear or the Cream visual fallback.
    const pantsHandle = feet && pants ? window.PantsGarmentRenderer?.attachToLegs(THREE, feet, {
      avatarGroup: model, speciesId: identity.speciesId, gender: identity.gender, name: `${group.name}_pants`,
      garmentId: pants.garmentId, appearance: pants.appearance,
      overlayMask: window.PantsGarmentRenderer.buildOverlayMask(frontCanvas, profile, { forceEyesOpen: true }),
    }) : null;
    const pantsReady = pantsHandle ? await pantsHandle.readyPromise : false; // Report real texture readiness, not just a handle allocation.
    if (buildGeneration !== previewBuildGeneration || previewScene !== sceneState || sceneState.model !== model || !sceneState.canvas.isConnected) return;
    feet?.update?.(0, 0, false, null);
    fitPreviewCamera(sceneState, group); // Fit after child/species scaling and the pants mesh is visible.
    installFacingDiagnostics(sceneState, model, profile);
    status.preview = 'ready';
    status.speciesId = identity.speciesId;
    status.gender = identity.gender;
    status.scale = { x: Number(scale.x) || 1, y: Number(scale.y) || 1 };
    status.lastError = null;
    setPreviewStatus(`3D preview: ready · ${LORE[identity.speciesId]?.label || identity.speciesId} ${identity.gender} · scale ${status.scale.x.toFixed(3)}×${status.scale.y.toFixed(3)} · pants ${pantsReady ? pants.garmentId + (pants.fallback ? ' (default)' : '') : pants ? 'not attached or texture failed' : 'none'} · runtime shell`);
    setPreviewLoading('Preview ready', 'ready');
  }

  function queueRuntimeAvatar(frontCanvas, profile) {
    const generation = ++previewBuildGeneration;
    const identity = identityFromProfile(profile);
    status.preview = 'building';
    status.speciesId = identity.speciesId || status.speciesId;
    status.gender = identity.gender || status.gender;
    status.lastError = null;
    setPreviewStatus(`3D preview: loading ${LORE[identity.speciesId]?.label || identity.speciesId || 'character'}…`);
    setPreviewLoading(`Loading ${LORE[identity.speciesId]?.label || identity.speciesId || 'character'} preview…`, 'loading');

    lastRenderPromise = lastRenderPromise
      .catch(() => {})
      .then(() => buildRuntimeAvatar(frontCanvas, profile, generation))
      .catch(error => {
        if (generation !== previewBuildGeneration) return;
        status.preview = 'error';
        status.lastError = error?.message || String(error);
        setPreviewStatus(`3D preview unavailable: ${status.lastError}`, true);
        setPreviewLoading(`Preview failed to load: ${status.lastError}`, 'error');
        console.warn('[onboarding-3d] preview build failed', error);
      });
  }

  function wrapPortraitRenderer(name) {
    const original = window[name];
    if (typeof original !== 'function' || original.__hobunjiOnboarding3dWrapped) return true;
    const wrapped = function (...args) {
      const [canvas, profile] = args;
      const result = original.apply(this, args);
      if (canvas?.id !== 'ob-portrait-canvas') return result;
      return Promise.resolve(result).then(value => {
        queueRuntimeAvatar(canvas, profile);
        return value;
      });
    };
    Object.assign(wrapped, original);
    wrapped.__hobunjiOnboarding3dWrapped = true;
    window[name] = wrapped;
    return true;
  }

  function enhanceCreator() {
    enhanceQueued = false;
    let overlay = creatorOverlay();
    if (!overlay) {
      lastRandomizedIdentity = null;
      familyOpen = false;
      if (previewScene?.canvas && !previewScene.canvas.isConnected) disposePreviewScene();
      return;
    }

    const speciesId = activeCoreSpecies(overlay);
    const gender = activeCoreGender(overlay);
    randomizeCreationLook(overlay, speciesId, gender);

    overlay = creatorOverlay(); // Generated-look transaction finishes back on Appearance with a fresh core DOM.
    if (!overlay) return;
    ensurePreviewShell(overlay);
    enhanceSpeciesWorkflow(overlay);
  }

  function queueEnhance() {
    if (enhanceQueued) return;
    enhanceQueued = true;
    queueMicrotask(enhanceCreator);
  }

  function attachOverlayObserver() {
    const overlay = overlayElement();
    if (overlay === observedOverlay) return;
    overlayObserver?.disconnect();
    observedOverlay = overlay;
    if (!overlay) return;

    overlayObserver = new MutationObserver(() => queueEnhance());
    overlayObserver.observe(overlay, { childList: true }); // Direct children only: core innerHTML replacements trigger; nested redesign changes do not.
  }

  function startObservers() {
    if (bodyObserver || !document.body) return;
    bodyObserver = new MutationObserver(() => {
      attachOverlayObserver();
      queueEnhance();
    });
    bodyObserver.observe(document.body, { childList: true }); // Only detects #ob-overlay mount/unmount at body level.
    attachOverlayObserver();
    queueEnhance();
  }

  function stopObservers() {
    bodyObserver?.disconnect();
    bodyObserver = null;
    overlayObserver?.disconnect();
    overlayObserver = null;
    observedOverlay = null;
    disposePreviewScene();
  }

  function installObservers() {
    if (document.body && !document.body.dataset?.hobunjiBootShell) startObservers();
    else document.addEventListener('DOMContentLoaded', startObservers, { once: true });

    // In-game creator sessions (HobunjiOnboarding.openCreator, e.g. the
    // dream child) re-arm the creator presentation after gameplay began, and
    // tear it down again once the session's card has faded out.
    document.addEventListener('hobunji-creator-session', event => {
      if (event.detail?.phase === 'open') startObservers();
      else if (event.detail?.phase === 'close') setTimeout(() => { if (!window.HobunjiOnboarding?.creatorSessionInfo?.()) stopObservers(); }, 500);
    });

    // Neither observer is expensive (both are childList-only, direct children
    // only -- see the comments above), but nothing was stopping them from
    // running for the rest of the game session once character creation hands
    // off. Same teardown signal already used by the sibling weapon/life-preview
    // modules.
    document.addEventListener('hobunjiPlayerReady', stopObservers, { once: true });
  }

  function install() {
    installStyle();
    wrapPortraitRenderer('renderPortraitProfile');
    wrapPortraitRenderer('renderProfile');
    installObservers();

    let attempts = 0;
    const timer = setInterval(() => {
      const a = wrapPortraitRenderer('renderPortraitProfile');
      const b = wrapPortraitRenderer('renderProfile');
      if ((a && b) || ++attempts >= 200) clearInterval(timer);
    }, 50);
  }

  // Eye sliders describe the front image, so a selection from a dragged/rear
  // preview should return to the same resting face view the editor describes.
  function focusEyePreview() {
    const life = window.hobunjiOnboardingCharacterCreationLifePreview?.life;
    if (life) life.viewMode = 'face';
    if (previewScene?.canvas?.isConnected) previewScene.yaw = REST_PREVIEW_YAW;
  }

  window[REDESIGN_ID] = Object.freeze({ install, lore: LORE, status, focusEyePreview });
  install();
})();
