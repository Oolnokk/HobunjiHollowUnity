// Mao'ao Skeleton NPC-only species bridge (config for the shared skeleton
// bridge in js/skeleton-species-runtime.js). Used by the catacomb bodies in
// cave sites (js/cave-site-system.js).
//
// Reuses Mao'ao's rig, wardrobe art, hands/feet and arm mask with the authored
// "maoskel" bone sprites (male only so far), a fixed bone extremity color and
// every appearance-only slot forced empty.
(() => {
  'use strict';

  const BEHIND_HEAD = 'fightersprites/special_cases/head-behind_mskel_m.png'; // Shared rear-skull art used by the skeleton enemy and Maskbound puppets.
  const bridge = window.HobunjiSkeletonSpeciesBridge.create({
    speciesId: 'mao-ao-skeleton',
    label: "Mao'ao Skeleton",
    debugLabel: "Mao'ao Skeleton",
    bodySpeciesId: 'mao-ao',
    extremityColor: '#BDBDB3', // Mid bone tone sampled from the maoskel sprites.
    genders: ['male'], // Only male maoskel sprites are authored.
    scaleMultiplier: 1,
    perchScaleByGender: { male: 0.8 }, // 2026-12-20 starting perch scale (0.8, like every carrier) for hand tuning.
    allowedClothingIds: ['ragged_hood', 'tankan_bodywrap', 'rugged_poncho', 'bandolier1'], // Grave rags only.
    behindHeads: { male: BEHIND_HEAD },
    expectedAssets: {
      maleHead: 'fightersprites/mao-ao-m/head_maoskel_m.png',
      maleBehindHead: BEHIND_HEAD,
      maleTorso: 'portraitsprites/torso_maoskel_m.png',
      maleArmL: 'portraitsprites/arm-L_maoskel_m.png',
      maleArmR: 'portraitsprites/arm-R_maoskel_m.png',
    },
    armMaskSettings: null, // Inherit Mao'ao's authored PortraitArmCloudMask profile.
  });

  window.HobunjiMaoAoSkeletonSpecies = bridge;
  bridge.install();
})();
