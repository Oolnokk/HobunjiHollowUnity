// Tzatzul-specific authoring and live creature registration. No ambient
// spawning happens here: cliffs, prey transport and the boss nest require
// their dedicated encounter runtime so birds never populate broken sites.
(() => {
  'use strict';
  if (window.TzatzulRegistration) return;
  const KIND = 'tzatzul'; // Adult bird registry key used by dev spawning and future nest generation.
  const HATCHLING_KIND = 'tzatzul-hatchling'; // Shares its mother's tint, but owns its own peck animation/attack.
  const RIG_URL = 'config/creatures/tzatzul-flying-rig.json'; // Committed author export, not mutable defaults from the preview tool.
  const BASE = 'assets/creaturesprites/'; // Canonical repository paths for the actual flying sprite PNGs.
  const SPRITES = Object.freeze({
    flying: BASE + 'tzatzul_flying.png',
    perched: BASE + 'tzatzul_perched.png',
    wings: BASE + 'tzatzul_wings.png',
    eyes: BASE + 'tzatzul_eyes.png',
    blink: BASE + 'tzatzul_blink.png',
  }); // The authored perched body and independent articulated wings are never generated from a flat replacement image.
  const HATCHLING_SCALE = Object.freeze({ x: 3 / 8, y: 5 / 8 }); // Relative to the adult portrait; the runtime nest must use nonuniform scaling.
  const PECK_WINDUP_S = 0.24; // Hatchling tips its body forward at the feet before striking.
  const PECK_STRIKE_S = 0.13; // Contact at peak of the foot-pivot peck.
  const PECK_RECOVERY_S = 0.31; // Returns the body to its prior authored rotation.
  const PECK_ANGLE_RAD = Math.PI * 0.29; // Hammer-like rotation about portrait Z, not a horizontal translation.
  const last = { registered: false, peckRegistered: false, rigLoaded: false, error: null }; // Mobile debug snapshot does not retain creature references.
  let rigPromise = null; // Coalesces fetch/image decoding across every bird and hatchling.
  let readyRigAssets = null; // Already decoded source art supports synchronous remount after wildlife streaming.
  function hash(str) {
    let value = 2166136261 >>> 0; // Deterministic per-map palette offset; not tied to the gameplay RNG stream.
    for (const ch of String(str || '')) value = Math.imul(value ^ ch.charCodeAt(0), 16777619) >>> 0;
    return value;
  }
  function hueRgb(p, q, t) {
    let u = (t % 1 + 1) % 1;
    if (u < 1/6) return p + (q - p) * 6 * u;
    if (u < 1/2) return q;
    if (u < 2/3) return p + (q - p) * (2/3 - u) * 6;
    return p;
  }
  function hslHex(h, s, l) {
    const q = l < .5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const digits = [hueRgb(p, q, h + 1/3), hueRgb(p, q, h), hueRgb(p, q, h - 1/3)]
      .map(v => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0'));
    return '#' + digits.join('');
  }
  function identityFor(mapId, index, parent = null) {
    if (parent?.tintHex) return { id: parent.id, tintHex: parent.tintHex, mapId: String(mapId), parentId: parent.id }; // An individual mother's clutch is identical in coat color.
    const slot = Math.max(0, Math.floor(Number(index) || 0));
    // Golden-angle hue spacing makes nearby IDs visibly different through a
    // spyglass; deterministic luminance/saturation bands disambiguate even
    // larger rosters. The map-key shift is fixed across save reloads.
    const hue = (((hash(mapId) % 360) + slot * 137.507764) % 360) / 360;
    const saturation = .31 + (slot % 3) * .10;
    const lightness = .53 + (Math.floor(slot / 3) % 3) * .065;
    return { id: String(mapId) + ':tzatzul:' + slot, tintHex: hslHex(hue, saturation, lightness),
      mapId: String(mapId), index: slot };
  }
  function register(injected = {}) {
    const db = injected.CREATURE_DB;
    if (!db) return false;
    const baseline = db.grehlr || db['gar-wolf'] || {}; // Preserve existing ordinary health/stamina/stat defaults.
    const previousAdult = db[KIND] || {};
    const tile = Number(injected.TILE) || 55;
    db[KIND] = {
      ...baseline, ...previousAdult, label: 'Tzatzul',
      hostile: true, diet: 'carnivore', defaultSizeClass: 'large',
      knockbackResistance: 0.35, // Adult species' natural displacement resistance.
      modelWidth: Number(previousAdult.modelWidth) || 2.2,
      spriteAspect: 1000 / 1617, // Both authored body sprites use this canvas; native hitboxes and the articulated rig must match.
      attackRangePx: tile * 1.4, attackHalfConeRad: Math.PI / 3,
      attackDamage: 24, attackTag: 'sharp', attackCooldownS: 2.4,
      attacks: ['pounce'], // Exterior fight will replace this with flight-based engagement once nests are generated.
      isFlyingSpecies: true,
      lootPool: 'mixedCrateTreasurePuzzle', // The killed adult's stored prey is drawn from the full crate / treasure / puzzle pool.
      bonusLootPool: 'creature_tzatzul', // Add body products once, without replacing the mother's accumulated prey hoard.
      sprites: { idle: SPRITES.perched, run: [SPRITES.flying, SPRITES.flying] },
    };
    const adult = db[KIND];
    const existingHatchling = db[HATCHLING_KIND] || {};
    db[HATCHLING_KIND] = {
      ...adult, ...existingHatchling, label: 'Tzatzul Hatchling',
      knockbackResistance: 0, // Hatchlings retain unresisted knockback.
      defaultSizeClass: 'small', modelWidth: adult.modelWidth * HATCHLING_SCALE.x,
      spriteAspect: (adult.spriteAspect || 600 / 1375) * HATCHLING_SCALE.y / HATCHLING_SCALE.x, // Native planes must preserve the requested independent X/Y ratios.
      attackDamage: 6, attackRangePx: tile * 0.72, attackCooldownS: 1.8,
      attacks: ['tzatzulPeck'], isFlyingSpecies: false,
      lootPool: 'creature_tzatzul_hatchling', // Nest hatchlings do not independently produce a mother's accumulated prey hoard.
      bonusLootPool: null, // Never inherit the adult's extra body products or accumulated hoard.
      sprites: { idle: SPRITES.perched, run: [SPRITES.perched, SPRITES.perched] },
    };
    const visual = window.CreatureGeneticsRender?.SPECIES;
    if (visual) {
      const adultVisual = {
        prefix: KIND, base: { idle: SPRITES.perched, run1: SPRITES.flying, run2: SPRITES.flying },
        patterns: [], eyes: { open: SPRITES.eyes, blink: SPRITES.blink },
      };
      visual[KIND] ||= adultVisual;
      visual[HATCHLING_KIND] ||= { ...adultVisual, prefix: HATCHLING_KIND,
        base: { idle: SPRITES.perched, run1: SPRITES.perched, run2: SPRITES.perched } };
    }
    const products = { // These inventory keys are generated from corpse loot, not from a new harvesting path.
      tzatzulMeat: {label:'Tzatzul Meat',icon:'🥩',cat:'ingredient',sellPrice:30,tags:['Meat','Poultry','Tzatzul']},
      tzatzulHide: {label:'Tzatzul Hide',icon:'🟫',cat:'material',sellPrice:40,tags:['Material','Hide','Tzatzul']},
    };
    const items = injected.ITEM_DEFS; // Live Pack definitions must exist before the player opens a dead bird's loot.
    if (items) for (const [key,spec] of Object.entries(products)) items[key]={...spec,...(items[key]||{})};
    const inventoryItems = injected.inventoryItems; // Wild bird products appear in the ordinary item wheel.
    if (Array.isArray(inventoryItems)) for (const [key,spec] of Object.entries(products))
      if (!inventoryItems.some(item=>item?.key===key)) inventoryItems.push({key,icon:spec.icon,label:spec.label.toUpperCase(),max:99});
    last.registered = true;
    return true;
  }
  function registerPeck() {
    const attacks = window.Combat?.animalAttacks;
    if (!attacks?.register || last.peckRegistered) return false;
    function reset(c, state) {
      const group = c?.avatarRef?.group;
      if (group && Number.isFinite(state.baseRotZ)) group.rotation.z = state.baseRotZ;
    }
    attacks.register('tzatzulPeck', {
      label: 'Peck', ownsApproach: false,
      start(c, state, ctx) {
        state.t = 0;
        state.target = ctx?.target || null;
        state.hit = false;
        state.baseRotZ = Number(c.avatarRef?.group?.rotation?.z) || 0; // Save the feet-hinged portrait's resting rotation.
      },
      update(c, state, dt, deps) {
        state.t += Math.max(0, Math.min(.2, Number(dt) || 0));
        const total = PECK_WINDUP_S + PECK_STRIKE_S + PECK_RECOVERY_S;
        const group = c.avatarRef?.group;
        const forward = Math.min(1, state.t / PECK_WINDUP_S);
        const recovery = Math.max(0, Math.min(1, (state.t - PECK_WINDUP_S - PECK_STRIKE_S) / PECK_RECOVERY_S));
        if (group) group.rotation.z = state.baseRotZ - PECK_ANGLE_RAD * forward * (1 - recovery);
        if (!state.hit && state.t >= PECK_WINDUP_S) {
          state.hit = true; // Exactly one strike per peck, including multi-frame hitch cases.
          const target = state.target;
          const reach = Number(c.def?.attackRangePx) || (deps.TILE || 55) * .72;
          const registry = window.ActorRegistry; // Co-op: a guest is a registered player entity, not `deps.player` and not flagged `isPlayer`.
          const isPlayerTarget = !!target && (target === deps.player || target.isPlayer || !!registry?.isPlayer?.(target));
          const otherArea = isPlayerTarget && !!registry?.isElsewhere?.(target, c.areaId); // A guest on another map is out of reach, whatever their x/y are.
          if (target && !otherArea && (!Number.isFinite(target.health) || target.health > 0)
            && Math.hypot((target.x || 0) - c.x, (target.y || 0) - c.y) <= reach) {
            const opts = { tag: 'sharp', afflictionBonuses: window.ResourceSystem?.afflictionBonusesForTag?.('sharp'), attacker: c };
            const damage = c.def?.attackDamage || 6;
            if (isPlayerTarget) { // The player pecked takes it: a guest through the remote-player route, never the local player's damagePlayer.
              if (window.DamageAuthority) window.DamageAuthority.hit(target, damage, c.x, c.y, 75, opts);
              else deps.damagePlayer?.(damage, c.x, c.y, 75, opts); // Workshop/legacy deps without the authority.
            }
            else deps.damageCreature?.(target, damage, c.x, c.y, 75, opts);
            deps.playCreatureClawHit?.(c);
          }
        }
        if (state.t >= total) { reset(c, state); return false; }
        return true;
      },
      cancel: reset,
      isWindingUp: state => state.t < PECK_WINDUP_S,
      isStriking: state => state.t >= PECK_WINDUP_S && state.t < PECK_WINDUP_S + PECK_STRIKE_S,
    });
    last.peckRegistered = true;
    return true;
  }
  function image(path) {
    return new Promise((resolve, reject) => {
      const asset = new Image(); // Source image decoded once and shared across bird rig allocations.
      asset.crossOrigin = 'anonymous'; // Must precede src for PNG canvas/texture access.
      asset.onload = () => resolve(asset);
      asset.onerror = () => reject(new Error('Unable to load ' + path));
      asset.src = path;
    });
  }
  async function loadRig() {
    if (!rigPromise) rigPromise = Promise.all([
      fetch(RIG_URL).then(r => { if (!r.ok) throw new Error('Tzatzul rig HTTP ' + r.status); return r.json(); }),
      ...[SPRITES.flying, SPRITES.perched, SPRITES.wings, SPRITES.eyes, SPRITES.blink].map(image),
    ]).then(([settings, flying, perched, wings, eyes, blink]) => {
      const authored = window.FlyingAnimalRig.normalize(settings); // Validate the serialized talon/socket and seven-point perch spline.
      last.rigLoaded = true;
      return (readyRigAssets = { settings: authored, images: { flying, perched, wings, eyes, blink } });
    }).catch(error => { rigPromise = null; last.error = String(error); throw error; }); // Failed image fetches are retryable.
    return rigPromise;
  }
  function buildRig({ settings, images }, identity, options) {
    // Wandering veterans show scars: body/wing art goes through the shared
    // VeteranWildlife scar painter (same seed/rank determinism as genotype
    // species; cached per source image, so remounts reuse one composite).
    // Eyes/blink stay authored. Non-veterans pass the shared images through.
    const veteran = window.VeteranWildlife?.valid?.(identity?.veteran);
    const art = veteran ? {
      ...images,
      flying: window.VeteranWildlife.scarredCanvas(images.flying, veteran, 'tzatzul-flying'),
      perched: window.VeteranWildlife.scarredCanvas(images.perched, veteran, 'tzatzul-perched'),
      wings: window.VeteranWildlife.scarredCanvas(images.wings, veteran, 'tzatzul-wings'),
    } : images;
    const instance = window.FlyingAnimalRig.create(settings, art);
    if (options.undeformedPerch) instance.setPerchSpline(null); // Hatchling uses flat perched art, oriented as flying.
    instance.talonCarry = settings.talonCarry; // Live actors use the same authored socket and payload poses as the editor.
    if (identity?.tintHex && window.THREE) {
      const coat = new window.THREE.Color(identity.tintHex); // Individual pigment for the ordinary and combat poses.
      const hit = coat.clone().multiply(new window.THREE.Color(0xff5050)); // Preserve the coat beneath native damage feedback.
      const windup = coat.clone().multiply(new window.THREE.Color(0xffc23d)); // Existing telegraph multiplier.
      const palettes = new Map(); // Deduplicate shared pose materials; eyes retain authored pigment.
      instance.root.traverse(node => {
        const material = node.material;
        if (!node.isMesh || !material?.color || palettes.has(material)) return;
        const normal = node.userData?.flyingAnimalEyeOverlay ? material.color.clone() : coat;
        palettes.set(material, node.userData?.flyingAnimalEyeOverlay
          ? { normal, hit: normal, windup: normal } : { normal, hit, windup });
      });
      function applyPalette(mode) {
        let changed = false;
        for (const [material, palette] of palettes) {
          const expected = palette[mode]; // Precomputed once, without frame-time color allocations.
          if (material.color.equals(expected)) continue;
          material.color.copy(expected);
          changed = true;
        }
        return changed;
      }
      instance.restoreTint = () => applyPalette('normal');
      instance.applyCombatTint = (flashing, telegraph) => applyPalette(flashing ? 'hit' : telegraph === 'windup' ? 'windup' : 'normal');
      instance.restoreTint(); // Apply the identity before the first visible frame.
    }
    return instance;
  }
  async function createRig(identity = null, options = {}) {
    return buildRig(await loadRig(), identity, options);
  }
  function createReadyRig(identity = null, options = {}) {
    return readyRigAssets ? buildRig(readyRigAssets, identity, options) : null;
  }
  function debugSnapshot() { return { ...last, hatchlingScale: { ...HATCHLING_SCALE },
    exampleColors: Array.from({ length: 6 }, (_, i) => identityFor('map_northern_cliffs', i).tintHex) }; }
  window.TzatzulRegistration = Object.freeze({ KIND, HATCHLING_KIND, SPRITES, HATCHLING_SCALE,
    identityFor, register, registerPeck, loadRig, createRig, createReadyRig, debugSnapshot });
  registerPeck(); // Combat.animalAttacks exists at script load time, long before WildlifeSpawn.init.
})();
