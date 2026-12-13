// Family gameplay only: biological ancestry and Hunundi's adoption letter.
// Loaded after romance-config.js; editor-only age previews need neither of these rules.
(() => {
  'use strict';
  const family = window.HobunjiRomanceConfig.family; // The existing romance family tuning remains the sole configuration owner.
  family.biologicalSpeciesGroups = [
    ['engh-sho', 'mao-ao'], // Yubashi.
    ['tletingan', 'nuhongan', 'longoran'], // Slagothim.
    ['mashtzarr', 'mammakhbuur'], // Oliphanti.
    ['kenkari', 'rakakoan'],
  ];
  family.eggLayingSpecies = [...new Set([...(family.eggLayingSpecies || ['kenkari']), 'rakakoan'])]; // Preserve the configured egg layers and include Rakako'an.
  family.adoptionLetter = {
    id: 'hunundi-adoption',
    title: 'Letter from Father Hunundi',
    from: 'Father Hunundi Hodu',
    body: '', // Intentionally blank until authored.
  };
})();
