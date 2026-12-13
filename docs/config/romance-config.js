// Dating / marriage / family tuning — read by js/romance-system.js,
// js/npc-command-wheel.js and js/romance-family.js. Everything here is data:
// change a number or a like list without touching the runtime modules.
(() => {
  'use strict';

  const DAYS_PER_MONTH = 28; // Mirrors CalendarSystem.constants.DAYS_PER_MONTH so month-based timings below read naturally.

  const config = {
    schema: 'hobunji_romance.v1',

    // ── Romance points ───────────────────────────────────────────────────
    // Romance is a second, date-only relationship pool that behaves like
    // Rapport (it settles into permanent Favor at midnight and resets) but
    // with a much higher cap, a negative floor, and 5x Rapport's conversion
    // weight. NpcRapport.settle owns the midnight conversion.
    romanceMin: -100,
    romanceMax: 400,
    romanceConversionMultiplier: 5, // × socialRelationships.rapportToFavorRate (0.10) → 0.5 Favor per Romance point.

    // ── Dates ────────────────────────────────────────────────────────────
    dateDurationHours: 4, // In-game hours a date lasts before the NPC heads home.
    minHeartsToAskOut: 2, // Completed positive Favor hearts (40 Favor each) required before an NPC will say yes.
    datesPerNpcPerDay: 1,
    likeAwareRadiusTiles: 14, // The date must be this close (same area) to notice an activity they like.
    followDistanceTiles: 1.7, // How far behind the player a following date stops.
    followCatchUpDistanceTiles: 4, // Beyond this, a following date walks faster (see followMaxSpeedMultiplier).
    followMaxSpeedMultiplier: 3.2,
    baseLikeRomance: 14, // Romance granted the first time the date sees an activity they like.
    repeatLikeDecay: 0.6, // Each repeat of the same liked activity on the same date is worth this fraction of the previous.
    minRepeatLikeRomance: 2,
    likeCooldownGameMinutes: 6, // The same liked activity can't score twice within this many in-game minutes.
    dateCompletedRomance: 10, // Bonus for seeing a date through to the end with your date still beside you.

    // Characters only lose Romance from this select set of things. `who` is
    // 'all' or a list of npc ids; `amount` is negative Romance.
    losses: [
      { id: 'date_abandoned', label: 'left them waiting', who: 'all', amount: -25 }, // Date ran out while they were told to Wait and you were elsewhere.
      { id: 'date_dismissed_early', label: 'cut the date short', who: 'all', amount: -10 }, // Dismissed before half the date's time was up.
      { id: 'barbarian_killed', label: 'killed a barbarian', who: ['tooth_hatayap', 'namui_u_hakaru', 'takua_ao_hakaru'], amount: -20 },
      { id: 'nest_stolen', label: 'stole from a nest', who: ['aliri_ginju', 'foroji_funji', 'jubmir'], amount: -15 },
      { id: 'engagement_broken', label: 'broke off the engagement', who: 'all', amount: -40 }, // Player called off the wedding from the command wheel.
    ],

    // ── Likes ────────────────────────────────────────────────────────────
    // Like ids map to activity rules in js/romance-system.js (LIKE_RULES).
    likes: {
      tooth_hatayap: ['fish_caught', 'drink_offered', 'dancing', 'kill_non_barbarian'],
      aliri_ginju: ['dancing', 'crop_harvested', 'farm_animal_petted', 'farm_animal_harvested', 'herb_picked', 'meal_cooked'],
      nashka_khibu: ['tree_felled', 'rock_broken', 'chest_opened', 'bandit_or_predator_killed'],
      sloomi: ['ore_mined', 'tree_felled', 'herb_picked', 'chest_opened', 'meal_cooked', 'potion_brewed'],
      namui_u_hakaru: ['kill_non_barbarian', 'fish_caught', 'chest_opened', 'meal_cooked', 'drink_offered', 'dancing'],
      oddclaw_unumanuk: ['bandit_killed', 'nest_stolen', 'farm_animal_petted', 'farm_animal_harvested', 'buried_chest_opened'],
      foroji_funji: ['drink_offered', 'kurraya_played', 'herb_picked', 'farm_animal_petted', 'farm_animal_harvested', 'crop_harvested'],
      jubmir: ['drink_offered', 'animal_petted', 'farm_animal_harvested', 'herb_picked', 'meal_cooked'],
      takua_ao_hakaru: ['kill_non_barbarian', 'fish_caught', 'chest_opened', 'drink_offered'],
    },
    likeLabels: {
      fish_caught: 'catching a fish',
      drink_offered: 'being offered a drink',
      dancing: 'dancing',
      kill_non_barbarian: 'a good kill',
      crop_harvested: 'harvesting a crop',
      farm_animal_petted: 'petting a farm animal',
      animal_petted: 'petting an animal',
      farm_animal_harvested: 'harvesting from livestock',
      herb_picked: 'gathering an herb',
      meal_cooked: 'cooking a meal',
      tree_felled: 'cutting down a tree',
      rock_broken: 'breaking a rock',
      chest_opened: 'opening a treasure chest',
      buried_chest_opened: 'digging up buried treasure',
      bandit_or_predator_killed: 'taking down a bandit or predator',
      bandit_killed: 'taking down a bandit',
      ore_mined: 'digging up ore',
      potion_brewed: 'brewing a potion',
      kurraya_played: 'playing the kurraya',
      nest_stolen: 'stealing from a nest',
    },

    // ── Marriage ─────────────────────────────────────────────────────────
    minHeartsToPropose: 10,
    minDatesToPropose: 3,
    weddingDelayDays: 1, // The ceremony can happen from this many days after the proposal.
    weddingHours: { start: 8, end: 20 }, // Arriving at the Life Temple in this window starts the ceremony.
    templeAreaId: 'map_i_temple',
    officiantNpcId: 'father_hunundi_hodu',
    // The ceremony (js/romance-wedding.js) runs on map_i_temple's "wedding"
    // layout with every villager's live walker seated in its pews.
    wedding: {
      receptionHours: 1, // Guests stay seated this long after the vows, then return to their routines.
      excludeGuests: [ // Not villagers: fey, faction leaders, the deceased, the Company surveyor and the out-of-town researcher.
        'nohuknuk', 'hiki_hiki', 'banubu', 'mother_rahayobi',
        'baruhi_chief', 'omgurku_chief', 'porakaneki_chief',
        'talisman_hatayap', 'bowstring_hatayap',
        'khannibarri_agent', 'garanki_gabu', 'village_elder',
      ],
    },
    spouse: {
      sleepHours: { start: 22, end: 7 },
      townAfternoon: { start: 12, end: 17, daysOfWeekMod: 3 }, // Visits town (their old schedule) on roughly every third day's afternoon.
      farmWanderRadiusTiles: 6,
      // Per-NPC overrides use weekday names; otherwise resume original town agenda every third afternoon.
      townVisitsByNpc: {},
      seatBlockMinutes: 90, // How long the spouse sticks with one chair before picking another.
      dialogue: { // Marriage-specific greetings and forms of address; only the player's spouse uses these.
        nickname: 'love', // Fallback form of address used by dialogue and proximity greetings for an unlisted spouse.
        greetings: [
          'There you are, {targetName}. I was hoping to see you.',
          'Welcome back, {targetName}. How has your day been?',
          'Good {dayPart}, {targetName}. It is nice having you close.',
        ],
        byNpc: { // Individual voices override the fallback without changing the NPC's authored pre-marriage lines.
          tooth_hatayap: { nickname: 'my heart', greetings: [
            'There you are, {targetName}. I was just thinking of you.',
            'Come sit with me when you can, {targetName}. The day can wait.',
          ] },
          aliri_ginju: { nickname: 'dear', greetings: [
            'Oh, {targetName}! Come see how things are growing.',
            'Welcome home, {targetName}. There is always room for you beside me.',
          ] },
          nashka_khibu: { nickname: 'trouble', greetings: [
            'You again, {targetName}? Good. I was hoping.',
            'Hey, {targetName}. Come find me when you have a moment.',
          ] },
          sloomi: { nickname: 'sweetheart', greetings: [
            'Oh! {targetName}. I am glad you are here.',
            'Hi, {targetName}. I still smile every time I see you.',
          ] },
          namui_u_hakaru: { nickname: 'my heart', greetings: [
            'There you are, {targetName}! I was beginning to miss you.',
            'Come close, {targetName}. I have stories to tell you.',
          ] },
          oddclaw_unumanuk: { nickname: 'treasure', greetings: [
            'Ah, {targetName}! I have been saving a story for you.',
            'There you are, {targetName}. Always good to see my favorite face.',
          ] },
          foroji_funji: { nickname: 'honey', greetings: [
            'Welcome home, {targetName}. Shall we make something good to eat?',
            'Hello, {targetName}. I kept a place for you at the table.',
          ] },
          jubmir: { nickname: 'dear heart', greetings: [
            'Hey, {targetName}. The day feels better with you here.',
            'Come on over, {targetName}. I am always glad to see you.',
          ] },
          takua_ao_hakaru: { nickname: 'love', greetings: [
            'Hey, {targetName}. I can spare a moment for you.',
            'Back again, {targetName}? Good. Stay a while.',
          ] },
        },
      },
    },

    // ── Family ───────────────────────────────────────────────────────────
    family: {
      maxChildrenPerMarriage: 0, // Zero removes the former one-child cap; positive numbers optionally cap a marriage.
      birthSpacingDays: 6 * DAYS_PER_MONTH, // Earliest spacing between births or adoptions; renewed after every child.
      dreamPostponeDays: { soon: 1, time: 14, month: DAYS_PER_MONTH }, // Earliest new dream by in-game day.
      childTown: {
        startHour: 11, endHour: 16, visitPercent: 65, // Seeded daily roll; mornings/evenings remain at home.
        peerMeetPercent: 85, friendNpcIds: ['gantami_ginju'],
        stationRoles: ['play', 'socialize', 'sit', 'freeTime'],
        wanderRadiusTiles: 3,
      },
      announceAfterDays: 3 * DAYS_PER_MONTH,
      birthAfterDays: 4 * DAYS_PER_MONTH, // Pregnancy/egg lasts one month after the three-month announcement.
      babyAmbientNoises: [ // Player's newborn: short phonetic utterances only; no adult dialogue until the toddler stage.
        'Agoo!', 'Guh-buh!', 'Baba-ba!', 'Ahh-oo!', 'Mmm? Buh!', 'Gah-gah!', 'Ooh-ah!', 'Brrr-buh!', 'Eeeh!', 'Nuh-nuh!'
      ],
      toddlerAmbientGreetings: [ // First intelligible fragments begin when the baby leaves the basket phase.
        'Da! Da!', 'Up! Up!', 'Hiya!', 'Look!', 'Me too!', 'Ta-da!'
      ],
      basketDays: 1 * DAYS_PER_MONTH,
      toddlingDays: 5 * DAYS_PER_MONTH, // Toddling Footing eases 99 → 0 over this span after leaving the basket.
      independentAfterDays: 6 * DAYS_PER_MONTH, // Basket month + five toddler months, then village-child phase.
      // Biological compatibility is lore, not the portrait/rig donor hierarchy.
      biologicalSpeciesGroups: [
        ['engh-sho', 'mao-ao'], // Yubashi.
        ['tletingan', 'nuhongan', 'longoran'], // Slagothim.
        ['mashtzarr', 'mammakhbuur', 'mammakh'], // Oliphanti (legacy Mammakh ID included).
        ['kenkari', 'rakakoan'],
      ],
      eggLayingSpecies: ['kenkari', 'rakakoan'],
      adoptionLetter: { id: 'hunundi-adoption', title: 'Letter from Father Hunundi', from: 'Father Hunundi Hodu', body: '' }, // Authored body intentionally blank.
      // Child proportions per growth phase, fed to PNGPlaneAvatar.childScaleFor
      // as the record's childBodyScale / childHeadScale: `body` scales the whole
      // avatar, `head` is the head's final size vs an adult (heads shrink less).
      // The 'child' phase leaves both unset so it uses the same config default
      // (pngPlaneAvatar.childScaleMultiplier / childHeadScaleMultiplier) as
      // Gantami and every other authored child.
      phaseScales: {
        basket: { body: 0.28, width: 0.59, height: 0.28, head: 0.65, hand: 1.66, foot: 1.62 }, // Fallback only; uploaded individual newborn profiles take precedence.
        toddler: { body: 0.48, width: 0.59, height: 0.48, head: 0.65, hand: 1.66, foot: 1.62 }, // Same fallback proportions as newborns, plus 20 percentage points in height.
        child: null, // Child body/head fall back to the shared pngPlaneAvatar defaults.
      },
      childLimbModifiers: { hand: 1, foot: 1 }, // Family child GLB proportions; 1 preserves adult-authored species limb visuals.
      vatEfficacyMultiplier: 2, // Output quantity, not output star quality.
      usefulness: {
        maxLevel: 5, xpPerLevelFactor: 40, // Repeated family chores grow one general usefulness rank.
        adultStartLevel: 2, youngStartLevel: 1,
        intelligenceXpMultiplier: { adult: 1, child: 0.5, toddler: 0.25 },
        jobXp: { till: 6, dig: 6, seed: 8, harvest: 12, squeeze: 12, livestockCollect: 12, livestockFeed: 4, livestockPet: 4, processingLoad: 8, processingCollect: 8 }, // Family chores use the same usefulness progression.
      },
    },
  };

  window.SCRATCHBONES_CONFIG = window.SCRATCHBONES_CONFIG || {};
  window.SCRATCHBONES_CONFIG.game = window.SCRATCHBONES_CONFIG.game || {};
  window.SCRATCHBONES_CONFIG.game.romance = Object.assign(config, window.SCRATCHBONES_CONFIG.game.romance || {});
  window.HobunjiRomanceConfig = window.SCRATCHBONES_CONFIG.game.romance;
})();
