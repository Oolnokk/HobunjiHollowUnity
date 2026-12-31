// Combat ability progression — the 10 weapon-tool abilities and two
// conditional combo-finisher mastery tracks each have five levels.
// At each level the player picks ONE of 2+ upgrade options. No
// ability applies any affliction damage on its own — every affliction an
// attack can inflict comes from a level chosen here (see resource-
// system.js's applyDamage, which takes an explicit opts.afflictionBonuses
// map instead of guessing from a damage tag).
//
// Progression is scoped to the literal TOOL INSTANCE an ability is
// equipped on (game.js's currentWeaponKey() — "your trusty axe"), not
// shared globally across every weapon: a tool has its own Mastery level
// (0-5, game.js's toolMasteryLevel() — built up through both combat and
// ordinary tool use), and that mastery gates how many of ITS OWN equipped
// abilities' 5 levels can be chosen. Level N only opens up once level N-1
// has been chosen AND the tool's mastery has reached N (level 1 is always
// choosable once mastery reaches 1) — "the amount of options tends to open
// up at each level" per the design brief, and a level can't be skipped
// past. Actually making (or later changing) a level's choice costs Motes
// of Prowess — N motes for level N, earned from combat and other sources
// (game.js's awardMotesOfProwess/spendMotesOfProwess).
//
// Every ability except Blink Dodge (which deals no damage of its own) is
// "weapon-typed": which set of options it offers at a given level depends
// on ITS OWNING TOOL's fixed dmgType (see game.js's
// weaponDamageTypeForTool() — 'sharp' or 'blunt', TOOL_ITEM_DEFS). Since a
// tool's dmgType never changes and its progression is scoped to that one
// tool instance, a single tool's build can never end up a mix of both
// sharp and blunt effects — unlike a shared-across-weapons design would.
//
// Ability modules read their unlocked bonuses via getEffects(toolKey,
// abilityId), which merges every chosen level's ordinary afflictions
// (summed per-affliction-id, each value a multiplier against the hit's own
// damage) and stat bonuses. Quick Attack affliction/debuff choices are
// returned separately as quickBonusAfflictions/quickBonusDebuffs so their
// condition + cooldown gate can own those burst effects without changing
// ordinary Combo/Held/Flurry behavior. A Combo's separate Finisher mastery
// track uses the same scroll-unlocked effects after two consecutive landed hits.
(() => {
  "use strict";
  if (!window.Combat) { console.error('combat-progression.js requires combat-core.js to load first'); return; }

  function aff(id, mul, label, desc) { return { label, desc, afflictions: { [id]: mul } }; }
  function stat(key, val, label, desc) { return { label, desc, stat: { [key]: val } }; }

  // Per-hit affliction multipliers are power-weighted instead of nearly flat:
  // persistent/guaranteed Health damage gets the smallest buildup, while
  // temporary or setup-dependent resource suppression gets substantially
  // more. These are intentionally large enough that one mastery pick is
  // visible in combat; later specialized picks still stack from this base.
  const BLEED = 0.50, WOUND = 0.65, BRUISE = 0.75, WIND = 0.90, POISON = 0.42, INFECT = 0.60, SHATTER = 0.55, CONGEAL = 1.00;

  // Generic blunt (bludgeoning) tree: bruise/wind flavor early, branching
  // into the heavier stamina-debt afflictions and a couple of plain stat
  // picks once there's enough going on to make a stat bonus worth choosing
  // over another affliction. Shared verbatim by most weapon-typed abilities.
  function bluntTree() {
    return [
      [aff('bruisedHealth', BRUISE, 'Heavy Fists', 'Adds Bruised Health on every landed hit.'),
       aff('windedStamina', WIND, 'Winding Blows', 'Adds Winded Stamina on every landed hit.')],
      [aff('bruisedHealth', BRUISE * 0.6, 'Battering', 'More Bruised Health per hit.'),
       stat('knockbackMul', 0.15, 'Forceful Swings', '+15% knockback.')],
      [aff('windedStamina', WIND * 0.7, 'Relentless Pressure', 'More Winded Stamina per hit.'),
       aff('congealedHealth', CONGEAL, 'Concussive Blows', 'Adds Congealed Health on every landed hit.'),
       stat('damageMul', 0.10, 'Heavier Blade', '+10% damage.')],
      [aff('shatteredStamina', SHATTER, 'Crippling Strikes', 'Adds Shattered Stamina on every landed hit.'),
       stat('staminaCostMul', -0.15, 'Economical Form', '-15% stamina cost.'),
       aff('bruisedHealth', BRUISE * 0.5, 'Bone-Deep Bruising', 'More Bruised Health per hit.')],
      [aff('bruisedHealth', BRUISE * 0.65, 'Crushing Finish', 'Even more Bruised Health per hit.'),
       aff('windedStamina', WIND * 0.6, 'Exhausting Barrage', 'More Winded Stamina per hit.'),
       stat('damageMul', 0.15, 'Masterwork Swings', '+15% damage.')],
    ];
  }

  // Generic sharp (edged) tree: bleed/wound flavor early, branching into
  // poison/infection and reach/speed stat picks. Shared verbatim by most
  // weapon-typed abilities.
  function sharpTree() {
    return [
      [aff('bleedingHealth', BLEED, 'Opened Wound', 'Adds Bleeding Health on every landed hit.'),
       aff('woundedStamina', WOUND, 'Wounding Point', 'Adds Wounded Stamina on every landed hit.')],
      [aff('bleedingHealth', BLEED * 0.6, 'Deeper Cut', 'More Bleeding Health per hit.'),
       stat('rangeMul', 0.12, 'Extended Reach', '+12% range.')],
      [aff('woundedStamina', WOUND * 0.7, 'Sapping Point', 'More Wounded Stamina per hit.'),
       aff('poisonedHealth', POISON, 'Envenomed Edge', 'Adds Poisoned Health on every landed hit.'),
       stat('lungeMul', 0.2, 'Lunging Form', '+20% lunge distance.')],
      [aff('infectedStamina', INFECT, 'Festering Wound', 'Adds Infected Stamina on every landed hit.'),
       stat('staminaCostMul', -0.15, 'Economical Form', '-15% stamina cost.'),
       aff('bleedingHealth', BLEED * 0.5, 'Precision Cut', 'More Bleeding Health per hit.')],
      [aff('bleedingHealth', BLEED * 0.65, 'Arterial Strike', 'Even more Bleeding Health per hit.'),
       aff('poisonedHealth', POISON * 0.75, 'Toxic Follow-Through', 'More Poisoned Health per hit.'),
       stat('damageMul', 0.15, 'Masterwork Point', '+15% damage.')],
    ];
  }

  // Exhaust Cutter is themed around a target's spent stamina — its sharp
  // tree leans harder into the stamina-side afflictions (Infected/
  // Shattered) than the generic sharp tree; its blunt tree is the generic
  // one (a bludgeoning Exhaust Cutter has no special theme of its own).
  function exhaustCutterSharpTree() {
    return [
      [aff('bleedingHealth', BLEED, 'Opened Wound', 'Adds Bleeding Health on every landed hit.'),
       aff('woundedStamina', WOUND, 'Wounding Point', 'Adds Wounded Stamina on every landed hit.')],
      [aff('infectedStamina', INFECT * 0.8, 'Fevered Cut', 'Adds Infected Stamina on every landed hit.'),
       stat('rangeMul', 0.12, 'Extended Reach', '+12% range.')],
      [aff('shatteredStamina', SHATTER * 0.85, 'Sundering Point', 'Adds Shattered Stamina on every landed hit.'),
       aff('woundedStamina', WOUND * 0.7, 'Sapping Point', 'More Wounded Stamina per hit.'),
       stat('lungeMul', 0.2, 'Lunging Form', '+20% lunge distance.')],
      [aff('infectedStamina', INFECT * 0.6, 'Rotting Wound', 'More Infected Stamina per hit.'),
       stat('staminaCostMul', -0.15, 'Economical Form', '-15% stamina cost.'),
       aff('bleedingHealth', BLEED * 0.5, 'Precision Cut', 'More Bleeding Health per hit.')],
      [aff('shatteredStamina', SHATTER * 0.7, 'Ruinous Point', 'Even more Shattered Stamina per hit.'),
       aff('bleedingHealth', BLEED * 0.5, 'Arterial Strike', 'More Bleeding Health per hit.'),
       stat('damageMul', 0.15, 'Masterwork Point', '+15% damage.')],
    ];
  }

  // Mercy Spike is a finishing strike against low-health targets — its
  // sharp tree's higher levels open into Poisoned Health rather than
  // Infected Stamina, a constitution-weakening setup for subsequent wounds;
  // its blunt tree is the generic one.
  function mercySpikeSharpTree() {
    return [
      [aff('bleedingHealth', BLEED, 'Opened Wound', 'Adds Bleeding Health on every landed hit.'),
       aff('woundedStamina', WOUND, 'Wounding Point', 'Adds Wounded Stamina on every landed hit.')],
      [aff('bleedingHealth', BLEED * 0.6, 'Deeper Cut', 'More Bleeding Health per hit.'),
       stat('rangeMul', 0.12, 'Extended Reach', '+12% range.')],
      [aff('poisonedHealth', POISON, 'Envenomed Edge', 'Adds Poisoned Health on every landed hit.'),
       aff('woundedStamina', WOUND * 0.7, 'Sapping Point', 'More Wounded Stamina per hit.'),
       stat('lungeMul', 0.2, 'Lunging Form', '+20% lunge distance.')],
      [aff('poisonedHealth', POISON * 0.75, 'Lethal Dose', 'More Poisoned Health per hit.'),
       stat('staminaCostMul', -0.15, 'Economical Form', '-15% stamina cost.'),
       aff('bleedingHealth', BLEED * 0.5, 'Precision Cut', 'More Bleeding Health per hit.')],
      [aff('poisonedHealth', POISON * 0.9, 'Coup de Grâce', 'Even more Poisoned Health per hit.'),
       aff('bleedingHealth', BLEED * 0.5, 'Arterial Strike', 'More Bleeding Health per hit.'),
       stat('damageMul', 0.15, 'Masterwork Point', '+15% damage.')],
    ];
  }

  // Counter Shield's riposte swings whatever weapon is equipped, so its
  // affliction picks are weapon-typed like everything else; its stance-side
  // utility picks (drain/cooldown/absorb) stay the same in both trees.
  function counterShieldTree(afflictionA, afflictionB, afflictionC, afflictionD, afflictionE, mulA, mulB, mulC, mulD, mulE, riposteWord) {
    return [
      [aff(afflictionA, mulA, `Punishing ${riposteWord}`, `The ${riposteWord.toLowerCase()} adds ${AFFLICTION_LABEL[afflictionA]}.`),
       aff(afflictionB, mulB, `Wounding ${riposteWord}`, `The ${riposteWord.toLowerCase()} adds ${AFFLICTION_LABEL[afflictionB]}.`)],
      [stat('drainMul', -0.2, 'Braced Stance', '-20% stamina drain while held.'),
       stat('damageMul', 0.12, `Harder ${riposteWord}`, `+12% ${riposteWord.toLowerCase()} damage.`)],
      [aff(afflictionC, mulC, `Envenomed ${riposteWord}`, `The ${riposteWord.toLowerCase()} adds ${AFFLICTION_LABEL[afflictionC]}.`),
       stat('cooldownMul', -0.25, 'Quick Recovery', `-25% ${riposteWord.toLowerCase()} cooldown.`),
       stat('absorbMul', -0.15, 'Efficient Guard', '-15% stamina cost to absorb a hit.')],
      [aff(afflictionA, mulA * 0.6, `Deeper ${riposteWord}`, `More ${AFFLICTION_LABEL[afflictionA]} on the ${riposteWord.toLowerCase()}.`),
       stat('drainMul', -0.2, 'Fortified Stance', '-20% stamina drain while held.'),
       stat('damageMul', 0.13, `Piercing ${riposteWord}`, `+13% ${riposteWord.toLowerCase()} damage.`)],
      [aff(afflictionB, mulB * 0.6, `Debilitating ${riposteWord}`, `More ${AFFLICTION_LABEL[afflictionB]} on the ${riposteWord.toLowerCase()}.`),
       aff(afflictionD, mulD, `Lethal ${riposteWord}`, `The ${riposteWord.toLowerCase()} adds ${AFFLICTION_LABEL[afflictionD]}.`),
       stat('cooldownMul', -0.25, 'Instant Recovery', `-25% ${riposteWord.toLowerCase()} cooldown.`)],
    ];
  }

  const AFFLICTION_LABEL = {
    bleedingHealth: 'Bleeding Health', woundedStamina: 'Wounded Stamina', poisonedHealth: 'Poisoned Health', infectedStamina: 'Infected Stamina',
    bruisedHealth: 'Bruised Health', windedStamina: 'Winded Stamina', congealedHealth: 'Congealed Health', shatteredStamina: 'Shattered Stamina',
    scentMarkedHealth: 'Scent-marked Health',
  };

  function quickDebuff(id, label, desc, durationS = 12) {
    return { label, desc, quickBonusDebuff: { id, durationS } };
  }

  function quickInstantEffect(id, label, desc, amount) {
    const effectAmount = Math.max(0, Number(amount) || 0); // Base payload is later scaled by mastery power and Quick Attack bonus-effect power.
    return { label, desc, quickBonusInstantEffect: { id, amount: effectAmount } };
  }

  // Quick Attacks keep the same saved option indexes as their old generic
  // weapon trees, but affliction picks are moved from "every hit" into the
  // condition-bonus package. Existing character saves therefore migrate
  // behavior without having their selected mastery rows remapped.
  function quickAttackTree(levels, isBlunt = false, combo = false) {
    const tree = levels.map(level => level.map(option => {
      const copy = { ...option, stat: option.stat ? { ...option.stat } : undefined };
      if (!option.afflictions) return copy;
      const names = Object.keys(option.afflictions).map(id => AFFLICTION_LABEL[id] || id).join(' + ');
      delete copy.afflictions;
      copy.quickBonusAfflictions = { ...option.afflictions };
      copy.desc = `Successful condition-bonus procs apply ${names} as a burst; ordinary Quick Attack hits do not.`;
      return copy;
    }));
    tree[2] = [
      ...tree[2],
      // Keep these first three appended indexes stable for saves created against the first cooldown-debuff implementation.
      quickDebuff('exposed', 'Expose Opening', 'Adds eight stacks of Exposed: increased direct Health damage received. Stacks up to 40 and refreshes for 12 seconds.'),
      quickDebuff('sapped', 'Sap Recovery', 'Adds eight stacks of Sapped: reduced Stamina recovery. Stacks up to 40 and refreshes for 12 seconds.'),
      quickDebuff('unsteady', 'Break Balance', 'Adds eight stacks of Unsteady: reduced Footing recovery. Stacks up to 40 and refreshes for 12 seconds.'),
      quickDebuff('reeling', 'Set Reeling', 'Adds eight stacks of Reeling: increased knockback received. Stacks up to 40 and refreshes for 12 seconds.'),
      quickDebuff('heavy', 'Make Heavy', 'Adds eight stacks of Heavy: reduced movement speed and dodge/lunge distance. Stacks up to 40 and refreshes for 12 seconds.'),
      quickDebuff('sluggish', 'Make Sluggish', 'Adds eight stacks of Sluggish: reduced attack speed. Stacks up to 40 and refreshes for 12 seconds.'),
      quickDebuff('brittle', 'Make Brittle', 'Adds eight stacks of Brittle: increased Footing damage received. Stacks up to 40 and refreshes for 12 seconds.'),
      quickDebuff('taxed', 'Tax Breath', 'Adds eight stacks of Taxed: increased Stamina costs. Stacks up to 40 and refreshes for 12 seconds.'),
      quickDebuff('enfeebled', 'Enfeeble', 'Adds eight stacks of Enfeebled: reduced outgoing direct damage. Stacks up to 40 and refreshes for 12 seconds.'),
      quickDebuff('inhibited', 'Inhibit Recovery', 'Adds eight stacks of Inhibited: reduced Health recovery received. Stacks up to 40 and refreshes for 12 seconds.'),
      quickInstantEffect('bleedout', 'Bleedout', 'Instantly realizes up to 12 existing Bleeding Health as Health loss; it cannot create Bleeding.', 6),
    ];
    // All legacy rank-three cooldown-debuff indexes are now committed.
    if (isBlunt) for (const row of tree) row.push(
      quickDebuff('knockdown', 'Knockdown', 'A successful Quick Attack condition bonus knocks the target prone for 1 second. Assign at multiple mastery levels to add 1 second per level.', 1)
    ); // Append only after built-in choices: existing save indexes (especially rank-three Exposed/Sapped/Unsteady) never shift.
    for (const row of tree) row.push({
      label: 'Scent Brand',
      desc: 'A successful Quick Attack condition bonus adds Scent-marked Health. Animal attacks consume it for bonus damage and hostile animals prioritize marked opponents.',
      quickBonusAfflictions: { scentMarkedHealth: 0.55 },
    }); // Always append after old choices, including Blunt Knockdown; scroll IDs and historical save indexes stay stable.
    if (!combo) for (const row of tree) for (const option of row) {
      if (option.quickBonusDebuff?.id === 'knockdown') option.desc = 'A successful Quick Attack condition bonus knocks the target prone for 2 seconds per selected mastery rank.';
      else if (option.quickBonusDebuff) option.desc = option.desc.replace('Adds eight stacks of', 'Adds condition-weighted stacks of');
    }
    return tree;
  }

  // Uses EXACTLY the Quick Attack mastery payload and unlock identities, including
  // scroll/tablet lessons; only its third-hit activation condition differs.
  function comboFinisherTree(levels, isBlunt = false) {
    return quickAttackTree(levels, isBlunt, true).map(row => row.map(option => ({
      ...option,
      desc: String(option.desc).replace(/Successful condition-bonus procs/g, 'Qualified third combo hits')
        .replace(/ordinary Quick Attack hits/g, 'ordinary combo finishers')
        .replace(/A successful Quick Attack condition bonus/g, 'A qualified third combo hit'),
    })));
  }

  // Ability id -> { sharp: levels, blunt: levels } for weapon-typed
  // abilities, or a flat levels array for the one that isn't (Blink Dodge).
  const TREES = {
    swingCombo: { sharp: sharpTree(), blunt: bluntTree() },
    pokeCombo: { sharp: sharpTree(), blunt: bluntTree() },
    opportunistJab: { sharp: quickAttackTree(sharpTree()), blunt: quickAttackTree(bluntTree(), true) },
    exhaustCutter: { sharp: quickAttackTree(exhaustCutterSharpTree()), blunt: quickAttackTree(bluntTree(), true) },
    backstabFlick: { sharp: quickAttackTree(sharpTree()), blunt: quickAttackTree(bluntTree(), true) },
    mercySpike: { sharp: quickAttackTree(mercySpikeSharpTree()), blunt: quickAttackTree(bluntTree(), true) },
    balanceBreaker: { sharp: quickAttackTree(sharpTree()), blunt: quickAttackTree(bluntTree(), true) },
    crossStrike: { sharp: quickAttackTree(sharpTree()), blunt: quickAttackTree(bluntTree(), true) },
    groundingStrike: { sharp: quickAttackTree(sharpTree()), blunt: quickAttackTree(bluntTree(), true) },
    momentumBreaker: { sharp: quickAttackTree(sharpTree()), blunt: quickAttackTree(bluntTree(), true) },
    retaliator: { sharp: quickAttackTree(sharpTree()), blunt: quickAttackTree(bluntTree(), true) },
    reelingStrike: { sharp: quickAttackTree(sharpTree()), blunt: quickAttackTree(bluntTree(), true) },
    crushingCorner: { sharp: quickAttackTree(sharpTree()), blunt: quickAttackTree(bluntTree(), true) },
    bloodiedResolve: { sharp: quickAttackTree(sharpTree()), blunt: quickAttackTree(bluntTree(), true) },
    swingComboFinisher: { sharp: comboFinisherTree(sharpTree()), blunt: comboFinisherTree(bluntTree(), true) },
    pokeComboFinisher: { sharp: comboFinisherTree(sharpTree()), blunt: comboFinisherTree(bluntTree(), true) },
    chargedBreaker: { sharp: sharpTree(), blunt: bluntTree() },
    acceleratingFlurry: { sharp: sharpTree(), blunt: bluntTree() },
    counterShield: {
      sharp: counterShieldTree('bleedingHealth', 'woundedStamina', 'poisonedHealth', 'poisonedHealth', null, BLEED, WOUND, POISON * 0.8, POISON * 0.6, null, 'Riposte'),
      blunt: counterShieldTree('bruisedHealth', 'windedStamina', 'congealedHealth', 'shatteredStamina', null, BRUISE, WIND, CONGEAL * 0.8, SHATTER * 0.6, null, 'Riposte'),
    },

    // Blink Dodge deals no damage of its own — its whole tree is movement/
    // stamina utility instead of afflictions, so it isn't weapon-typed.
    blinkDodge: [
      [stat('zipDistanceMul', 0.18, 'Longer Zip', '+18% zip distance.'),
       stat('zipCostMul', -0.15, 'Efficient Zip', '-15% stamina cost per zip.')],
      [stat('idleDrainMul', -0.25, 'Patient Stance', '-25% idle stamina drain while held.'),
       stat('invulnMul', 0.2, 'Lingering Blur', '+20% invulnerability window per zip.')],
      [stat('zipCooldownMul', -0.2, 'Rapid Zips', '-20% cooldown between zips.'),
       stat('zipDistanceMul', 0.15, 'Farther Blur', '+15% zip distance.'),
       stat('walkSpeedMul', 0.1, 'Brisk Footwork', '+10% walk speed while held.')],
      [stat('zipCostMul', -0.15, 'Frugal Zip', '-15% stamina cost per zip.'),
       stat('invulnMul', 0.2, 'Extended Blur', '+20% invulnerability window per zip.'),
       stat('idleDrainMul', -0.2, 'Steady Stance', '-20% idle stamina drain while held.')],
      [stat('zipCooldownMul', -0.2, 'Flicker Step', '-20% cooldown between zips.'),
       stat('zipDistanceMul', 0.2, 'Long Blur', '+20% zip distance.'),
       stat('invulnMul', 0.25, 'Afterimage', '+25% invulnerability window per zip.')],
    ],
  };

  function effectId(option) {
    // Ordinary and condition-bonus afflictions teach the same weapon bonus.
    const payload = option.afflictions || option.quickBonusAfflictions || option.stat || option.quickBonusDebuff || option.quickBonusInstantEffect; // Stable payload identity keeps existing numeric option indexes intact.
    const kind = option.afflictions || option.quickBonusAfflictions ? 'aff' : option.stat ? 'stat' : option.quickBonusDebuff ? 'debuff' : 'instant'; // Used to distinguish identically named payload fields.
    return kind + '_' + Object.keys(payload).sort().map(key => `${key}_${payload[key]}`).join('_').replace(/[^a-zA-Z0-9_]/g, 'p');
  }

  // Accurate, payload-derived names. Save identity is effectId, so renaming never migrates anything.
  const AFFLICTION_NOUN = { bleedingHealth: 'Bleeding', woundedStamina: 'Wounding', poisonedHealth: 'Health Venom', poisonedStamina: 'Stamina Venom', poisonedFooting: 'Footing Venom', infectedStamina: 'Infection', bruisedHealth: 'Bruising', windedStamina: 'Winding', congealedHealth: 'Congealing', shatteredStamina: 'Shattering', scentMarkedHealth: 'Scent Mark' };
  const STAT_NOUN = { damageMul: 'Damage', knockbackMul: 'Knockback', rangeMul: 'Reach', lungeMul: 'Lunge Distance', staminaCostMul: 'Stamina Cost', drainMul: 'Held Stamina Drain', cooldownMul: 'Cooldown', absorbMul: 'Block Stamina Cost', zipDistanceMul: 'Zip Distance', zipCostMul: 'Zip Cost', idleDrainMul: 'Idle Drain', invulnMul: 'Invulnerability', zipCooldownMul: 'Zip Cooldown', walkSpeedMul: 'Held Walk Speed' };
  const DEBUFF_NOUN = { exposed: 'Exposed', sapped: 'Sapped', unsteady: 'Unsteady', reeling: 'Reeling', heavy: 'Heavy', sluggish: 'Sluggish', brittle: 'Brittle', taxed: 'Taxed', enfeebled: 'Enfeebled', inhibited: 'Inhibited', lingering: 'Lingering', aggravated: 'Aggravated', knockdown: 'Knockdown' };
  function accurateLabel(option) {
    const afflictions = option.afflictions || option.quickBonusAfflictions;
    if (afflictions) return Object.entries(afflictions).map(([id, mul]) => `${AFFLICTION_NOUN[id] || id} ×${Math.round(mul * 100) / 100}`).join(' + ');
    if (option.stat) return Object.entries(option.stat).map(([key, value]) => `${value > 0 ? '+' : '−'}${Math.round(Math.abs(value) * 1000) / 10}% ${STAT_NOUN[key] || key}`).join(', ');
    if (option.quickBonusDebuff) return `Inflict ${DEBUFF_NOUN[option.quickBonusDebuff.id] || option.quickBonusDebuff.id}`;
    return option.quickBonusInstantEffect?.id === 'bleedout' ? 'Bleedout' : option.label;
  }

  function effectTheme(option) {
    const keys = Object.keys(option.afflictions || option.quickBonusAfflictions || option.stat || {}).join(' ') + ' ' + (option.quickBonusDebuff?.id || option.quickBonusInstantEffect?.id || ''); // Existing gameplay payload determines the thematic family, independently of cosmetic labels.
    if (/range|lunge|zip|walkSpeed|cooldown|invuln|winded|shattered|unsteady|reeling|sluggish/i.test(keys)) return 'tothal';
    if (/bleeding|wounded|poisoned|infected|sapped|taxed|enfeebled|inhibited|heavy|bleedout|lingering|aggravated/i.test(keys)) return 'kanthic';
    return 'hronal';
  }

  const CONTACT_STACKS = 8; // Standard per-contact grant for non-light weapon masteries.
  const RETIRED_MASTERY_ID = 'debuff_durationS_1_id_knockdown'; // Legacy index reservation only; never a selectable effect or loot lesson.
  const RETIRED_SHARP_EFFECTS = ['aff_shatteredStamina_0p4675', 'aff_shatteredStamina_0p385']; // Old sharp Exhaust Cutter choices keep their save slots.
  const retiredEffects = new Set([RETIRED_MASTERY_ID, ...RETIRED_SHARP_EFFECTS]);
  const isRetiredMasteryEffect = id => retiredEffects.has(id);
  const effectCatalog = new Map(); // Shared damage-type bonus catalog used by item registration, unlocks, loot authoring and diagnostics.
  for (const tree of Object.values(TREES)) {
    for (const type of ['sharp', 'blunt']) {
      const rows = Array.isArray(tree) ? tree : tree[type]; // Blink bonuses can be learned for either melee damage type.
      for (const row of rows) for (const option of row) option.effectId = effectId(option);
      const options = [...new Map(rows.flat().map(option => [effectId(option), option])).values()]; // One copy of every supported bonus is appended to every rank.
      for (const option of options) {
        const id = effectId(option); // Used as the persistent identity across abilities that share this exact bonus.
        option.effectId = id;
        if (isRetiredMasteryEffect(id)) continue; // Preserve the old row layout without registering the removed effect.
        if (!effectCatalog.has(id)) effectCatalog.set(id, { id, label: option.label, desc: option.desc, theme: effectTheme(option), types: [] });
        if (!effectCatalog.get(id).types.includes(type)) effectCatalog.get(id).types.push(type);
      }
      for (const row of rows) {
        const seen = new Set(row.map(effectId)); // Preserve all legacy indexes, then append previously unavailable bonuses.
        for (const option of options) if (!seen.has(option.effectId)) { row.push(option); seen.add(option.effectId); }
      }
      // Append only after legacy expansion, preserving every historical selection index.
      if (options.some(option => option.quickBonusDebuff?.id === 'exposed')) {
        const isCombo = tree === TREES.swingComboFinisher || tree === TREES.pokeComboFinisher; // Combo grants half of the ordinary stack package.
        const prefix = isCombo ? 'Adds eight stacks of' : 'Adds condition-weighted stacks of'; // The existing condition/finisher resolver determines actual stack counts.
        const additions = [
          quickDebuff('lingering', 'Lingering Wounds', prefix + ' Lingering: harmful non-DoT afflictions recover more slowly. Stacks up to 40 for 12 seconds.'),
          quickDebuff('aggravated', 'Aggravate Wounds', prefix + ' Aggravated: existing damaging Health afflictions deplete faster. Stacks up to 40 for 12 seconds.'),
        ];
        for (const option of additions) {
          const id = option.effectId = effectId(option); // Same stable lesson ID across ranks and weapon damage types.
          if (!effectCatalog.has(id)) effectCatalog.set(id, { id, label: option.label, desc: option.desc, theme: effectTheme(option), types: [] });
          if (!effectCatalog.get(id).types.includes(type)) effectCatalog.get(id).types.push(type);
          for (const row of rows) row.push(option);
        }
      }
    }
  }

  // Append after every legacy expansion: numeric save selections and existing lessons retain their identities.
  for (const [status, label] of [['poisonedStamina', 'Enervating Venom'], ['poisonedFooting', 'Unbalancing Venom']]) {
    const name = status === 'poisonedStamina' ? 'Poisoned Stamina' : 'Poisoned Footing'; // Used by learned descriptions.
    const option = aff(status, POISON, label, 'Adds ' + name + ' on every landed hit.');
    const id = option.effectId = effectId(option); // Existing stable mastery item identity.
    effectCatalog.set(id, { id, label, desc: option.desc, theme: effectTheme(option), types: ['sharp'] });
    for (const [abilityId, tree] of Object.entries(TREES)) {
      if (Array.isArray(tree) || !tree.sharp) continue;
      for (const row of tree.sharp) {
        if (row.some(entry => entry.effectId === id)) continue;
        const conditional = row.some(entry => entry.quickBonusAfflictions); // Keep the same activation as legacy Quick/Finisher mastery.
        const choice = conditional ? { label, effectId: id, quickBonusAfflictions: { [status]: POISON }, desc: (abilityId.endsWith('Finisher') ? 'Qualified third combo hits' : 'Successful condition-bonus procs') + ' apply ' + name + '.' } : option;
        row.push(choice); // Preserve every previous numeric selection index.
      }
    }
  }

  // Combos and animal basic attacks land constantly, so their contact bonuses are half of the smallest
  // application anywhere else: a split Blindside/Mercy mastery gives 5 debuff stacks, 0.625× a burst
  // coefficient and 3.75 points of Bleedout.
  const LIGHT_STACKS = 2, LIGHT_BURST_SCALE = 0.3125, LIGHT_BLEEDOUT = 1.9;
  const LIGHT_ABILITIES = Object.freeze(['swingCombo', 'pokeCombo']);
  function lightBonus(option) {
    if (option.quickBonusDebuff) return { ...option, light: true, quickBonusDebuff: { ...option.quickBonusDebuff, stacks: LIGHT_STACKS } };
    if (option.quickBonusInstantEffect) return { ...option, light: true, quickBonusInstantEffect: { ...option.quickBonusInstantEffect, amount: LIGHT_BLEEDOUT } };
    if (option.quickBonusAfflictions) return { ...option, light: true, quickBonusAfflictions: Object.fromEntries(Object.entries(option.quickBonusAfflictions).map(([id, mul]) => [id, Math.round(mul * LIGHT_BURST_SCALE * 1000) / 1000])) };
    return option;
  }

  // Attack types whose whole list used to be a few affliction strengths also get the Quick / Combo-finisher
  // bonuses at ranks 2 and 4. Appended last so saved numeric picks keep their meaning; applied on contact below.
  const BASIC_ABILITIES = Object.freeze(['swingCombo', 'pokeCombo', 'chargedBreaker', 'acceleratingFlurry', 'counterShield']);
  for (const abilityId of BASIC_ABILITIES) for (const type of ['sharp', 'blunt']) {
    const donor = TREES.opportunistJab[type];
    for (const rank of [2, 4]) {
      const row = TREES[abilityId][type][rank - 1];
      const present = new Set(row.map(option => option.effectId));
      for (const option of donor[rank - 1]) {
        const bonus = option.quickBonusDebuff || option.quickBonusInstantEffect || option.quickBonusAfflictions;
        if (!bonus || present.has(option.effectId) || isRetiredMasteryEffect(option.effectId)) continue;
        const light = LIGHT_ABILITIES.includes(abilityId);
        const text = option.quickBonusDebuff ? `On contact, adds ${light ? LIGHT_STACKS : CONTACT_STACKS} stacks of ${DEBUFF_NOUN[option.quickBonusDebuff.id]}`
          : option.quickBonusInstantEffect ? `On contact, realizes up to ${light ? LIGHT_BLEEDOUT : 6} existing Bleeding Health as Health loss` : 'On contact, adds its affliction buildup';
        row.push({ ...(light ? lightBonus(option) : option), desc: `${text}.` });
      }
    }
  }
  // Append reach geometry after every old expansion so the blunt save indexes do not shift.
  const lungeId = effectId(stat('lungeMul', 0.2)); // Same lesson identity and strength as sharp.
  for (const tree of Object.values(TREES)) {
    if (!tree.sharp || !tree.blunt) continue;
    for (let rank = 0; rank < 5; rank++) {
      const option = tree.sharp[rank].find(entry => entry.effectId === lungeId);
      if (option && !tree.blunt[rank].some(entry => entry.effectId === lungeId)) tree.blunt[rank].push({ ...option });
    }
  }
  effectCatalog.get(lungeId).types.push('blunt');

  // One evocative name per effect identity, regardless of attack or damage family.
  // Explicit overrides fix misleading names and distinguish equal-family strengths.
  const names = {
    aff_bruisedHealth_0p75: 'Heavy Bruising',
    aff_bruisedHealth_0p44999999999999996: 'Battering Blows',
    aff_bruisedHealth_0p375: 'Bruising Blows',
    aff_bruisedHealth_0p48750000000000004: 'Bone-Deep Bruising',
    aff_bleedingHealth_0p5: 'Gushing Wound',
    aff_bleedingHealth_0p3: 'Open Wound',
    aff_bleedingHealth_0p25: 'Precision Cut',
    aff_bleedingHealth_0p325: 'Deeper Cut',
    aff_windedStamina_0p9: 'Breath-Stealing Blows',
    aff_windedStamina_0p63: 'Winding Blows',
    aff_windedStamina_0p54: 'Sapping Impact',
    aff_woundedStamina_0p65: 'Deep Stamina Wound',
    aff_woundedStamina_0p45499999999999996: 'Wounding Point',
    aff_woundedStamina_0p39: 'Sapping Cut',
    aff_congealedHealth_1: 'Concussive Blows',
    aff_congealedHealth_0p8: 'Congealing Impact',
    aff_shatteredStamina_0p55: 'Shattering Blow',
    aff_shatteredStamina_0p33: 'Crippling Impact',
    aff_poisonedHealth_0p42: 'Virulent Venom',
    aff_poisonedHealth_0p315: 'Toxic Edge',
    aff_poisonedHealth_0p336: 'Potent Venom',
    aff_poisonedHealth_0p378: 'Lethal Venom',
    aff_poisonedHealth_0p252: 'Venomous Touch',
    aff_infectedStamina_0p6: 'Festering Wound',
    aff_infectedStamina_0p48: 'Fevered Cut',
    aff_infectedStamina_0p36: 'Septic Wound',
    stat_damageMul_0p1: 'Forceful Strikes',
    stat_damageMul_0p12: 'Punishing Strikes',
    stat_damageMul_0p13: 'Devastating Strikes',
    stat_damageMul_0p15: 'Masterwork Strikes',
    stat_lungeMul_0p2: 'Lunging Form',
    stat_knockbackMul_0p15: 'Driving Impact',
    stat_staminaCostMul_p0p15: 'Economical Form',
    stat_zipDistanceMul_0p15: 'Farther Blur',
    stat_zipDistanceMul_0p18: 'Longer Zip',
    stat_zipDistanceMul_0p2: 'Long Blur',
  };
  for (const effect of effectCatalog.values()) effect.label = names[effect.id] || effect.label;
  for (const tree of Object.values(TREES)) for (const rows of Array.isArray(tree) ? [tree] : [tree.sharp, tree.blunt]) {
    for (const row of rows) for (const option of row) {
      option.label = effectCatalog.get(option.effectId)?.label || option.label;
      option.numericLabel = accurateLabel(option); // Presentation only: exact payload remains separate from the name.
      const effect = effectCatalog.get(option.effectId);
      if (effect && !option.light) effect.numericLabel = option.numericLabel;
    }
  }

  for (const effect of effectCatalog.values()) {
    effect.unlockRanks = {}; // Loot omits combinations already offered among the two initial choices everywhere this bonus is supported.
    for (const type of effect.types) effect.unlockRanks[type] = [1, 2, 3, 4, 5].filter(rank => Object.values(TREES).some(tree => {
      const row = (Array.isArray(tree) ? tree : tree[type])[rank - 1].filter(option => !isRetiredMasteryEffect(option.effectId)); // Availability belongs to a rank and damage type, independently of the weapon instance.
      return row.some((option, index) => index >= 2 && option.effectId === effect.id) && !row.slice(0, 2).some(option => option.effectId === effect.id);
    }));
  }

  // ── Where lessons are found ─────────────────────────────────────
  // Every mastery drop pool belongs to exactly one group, and every pool in a group that rolls a rank
  // can drop every lesson of that group at that rank. loot-rolling.js asks effectsFor(); the Loadout
  // shows provenanceFor(). Pool drop chances and rank weights stay authored in loot-pools.json.
  const RUIN_THEMES = ['hronal', 'tothal', 'kanthic'];
  const PROVENANCE = Object.freeze({
    bandits: { pools: /^mastery_(bandit|captain|tent)$/, ranks: [1, 2, 3, 4], label: 'Bandits — fallen bandits, their captains, and the chests in their camps and forts' },
    below: { pools: /^mastery_(skeleton|ghoul|lich_[a-z]+)$/, ranks: [1, 2, 3, 5], label: 'The long deceased and inhabitants of the dark below — skeletons, liches and ghouls' },
    wilds: { pools: /^mastery_(cave|den)_/, ranks: [1, 2, 3], label: 'Caves in the wilderness — cave caches and den mothers' },
    herd: { pools: /^mastery_herd$/, ranks: [1, 2, 3], label: 'Herd-mothers — leaders of the roaming herds' },
    nest: { pools: /^mastery_nest$/, ranks: [1, 2, 3], label: 'Nestmothers — in their treetop nests' },
    ...Object.fromEntries(RUIN_THEMES.map(theme => ['ruin_' + theme, { pools: new RegExp(`^mastery_(ruin|final)_${theme}$`), ranks: [2, 3, 4, 5], label: `${theme[0].toUpperCase() + theme.slice(1)} ruins — treasure chests` }])),
  });
  const RANK_NOTES = Object.freeze({ bandits: { 1: 'fallen bandits', 2: 'fallen bandits and their chests', 3: 'captains and bandit chests', 4: 'captains' }, below: { 1: 'skeletons and ghouls', 2: 'skeletons and ghouls', 3: 'skeletons and ghouls', 5: 'liches' } });
  const CAVE_EFFECTS = /aff_(bleedingHealth|bruisedHealth)/;
  const HERD_EFFECTS = /aff_windedStamina|stat_lungeMul/;
  const NEST_EFFECTS = /aff_scentMarkedHealth|stat_rangeMul/;
  const BELOW_EFFECTS = /aff_(infectedStamina|poisonedHealth|poisonedStamina|poisonedFooting|congealedHealth|woundedStamina|shatteredStamina)/;
  const BANDIT_EFFECTS = /^(stat|instant)_|_id_(exposed|sapped|taxed|heavy)$/;
  function provenanceGroup(rank, effectId) {
    const effect = effectCatalog.get(effectId);
    if (!effect) return null;
    const ruin = 'ruin_' + effect.theme;
    const primary = CAVE_EFFECTS.test(effectId) ? 'wilds' : HERD_EFFECTS.test(effectId) ? 'herd' : NEST_EFFECTS.test(effectId) ? 'nest' : BELOW_EFFECTS.test(effectId) ? 'below' : BANDIT_EFFECTS.test(effectId) ? 'bandits' : ruin;
    return PROVENANCE[primary].ranks.includes(rank) ? primary : PROVENANCE[ruin].ranks.includes(rank) ? ruin : 'bandits';
  }
  function provenanceFor(type, rank, effectId) {
    const group = provenanceGroup(Number(rank), effectId);
    if (!group) return null;
    const note = RANK_NOTES[group]?.[rank];
    return { group, label: PROVENANCE[group].label, text: PROVENANCE[group].label + (note ? ` (Mastery ${rank}: ${note})` : '') };
  }
  function effectsFor(poolId, rank, type) {
    const group = Object.keys(PROVENANCE).find(id => PROVENANCE[id].pools.test(poolId));
    if (!group) return [];
    return [...effectCatalog.values()].filter(effect => effect.unlockRanks[type]?.includes(Number(rank)) && provenanceGroup(Number(rank), effect.id) === group).map(effect => effect.id);
  }
  // Discovered = already selectable, or the player holds the literature that teaches it. Everything else stays hidden.
  function isOptionDiscovered(toolKey, abilityId, rank, index) {
    if (isOptionUnlocked(toolKey, abilityId, rank, index)) return true;
    const option = getTreeForTool(toolKey, abilityId)?.[rank - 1]?.[index];
    if (!option) return false;
    return lessonTypesForOption(toolKey, abilityId, rank, index).some(type => {
      const aliases = type === 'shared' ? ['shared', 'sharp', 'blunt'] : [type]; // Old books also disclose their shared lesson.
      return aliases.some(alias => ['tablet', 'scroll'].some(form => Number(itemDeps?.inventory?.[legacyItemKey(alias, rank, option.effectId, form)]) > 0));
    });
  }
  function contactCount(value) { return Math.round(value * 10) / 10; }
  // Plain numbers for one choice on this weapon and attack, after the attack's balance scale and Immundanity.
  function describeNumbers(toolKey, abilityId, option) {
    const def = window.Combat.deps?.getWeaponDefinition?.(toolKey);
    const player = window.Combat.deps?.player; // Current player supplies the live perk, trinket and Tempered preview.
    const res = window.ResourceSystem;
    const basePower = Number(window.Combat.deps?.currentWeaponKey?.() === toolKey ? window.WeaponShapeStats?.current?.()?.attackPower : def?.weaponShapeStats?.attackPower) || DEFAULT_ATTACK_POWER;
    const power = res?.attackPowerForAttack?.({ attacker: player, attackPower: basePower }) ?? basePower;
    const outgoing = id => res?.attackAfflictionMultiplier?.(res.AFFLICTIONS?.[id]?.family, { attacker: player, unscaledWeaponAfflictions: true }) ?? 1;
    const mastery = window.EnchantmentSystem?.getMasteryPowerMultiplier?.(toolKey) ?? 1;
    const scale = abilityScale(abilityId);
    const parts = [];
    const names = id => window.ResourceSystem?.AFFLICTIONS?.[id]?.name || AFFLICTION_LABEL[id] || id;
    for (const [id, mul] of Object.entries(option.afflictions || {})) parts.push(`+${contactCount(mul * scale * power * mastery * outgoing(id))} ${names(id)} per hit (×${Math.round(mul * 100) / 100} of ${contactCount(power)} Attack Power${scale !== 1 ? `, ×${scale} for this attack` : ''})`);
    for (const [id, mul] of Object.entries(option.quickBonusAfflictions || {})) parts.push(`+${contactCount(mul * power * mastery * outgoing(id))} ${names(id)} ${BASIC_ABILITIES.includes(abilityId) ? "per hit" : "per burst"} (×${Math.round(mul * 100) / 100} of ${contactCount(power)} Attack Power, including current outgoing modifiers${BASIC_ABILITIES.includes(abilityId) ? '' : ', before the condition multiplier'})`);
    if (option.quickBonusDebuff) {
      const id = option.quickBonusDebuff.id, stacks = option.quickBonusDebuff.stacks ?? (BASIC_ABILITIES.includes(abilityId) || abilityId.endsWith('Finisher') ? CONTACT_STACKS : abilityId === 'rangedHeadshot' ? 16 : window.Combat.quickAttackData?.conditionMasteryStacks?.(window.Combat.quickAttackData?.TECHNIQUES?.[abilityId]?.condKey) ?? CONTACT_STACKS);
      parts.push(`${stacks} stacks of ${DEBUFF_NOUN[id] || id} for ${option.quickBonusDebuff.durationS} s`);
    }
    return parts.join('; ');
  }

  // Use the same effect identities and rank-specific unlocks as melee.
  // Build compatible pools once; the blowgun retains both affliction families.
  const rangedAbilities = new Set(['rangedAttack', 'rangedHeadshot']);
  for (const [id, source] of [['rangedAttack', TREES.swingCombo], ['rangedHeadshot', TREES.swingComboFinisher]]) {
    const typed = Object.fromEntries(['sharp', 'blunt'].map(type => [type, source[type].map(row => {
      const freeIds = new Set(row.filter(option => !isRetiredMasteryEffect(option.effectId)).slice(0, 2).map(option => option.effectId));
      return row.filter(option => !option.stat || Object.keys(option.stat).every(key => key === 'damageMul' || key === 'knockbackMul')).map(option => ({
        ...option,
        desc: option.desc
          .replace(/Qualified third combo hits|Successful condition-bonus procs|A successful Quick Attack condition bonus/gi, 'Headshots')
          .replace(/ordinary Quick Attack hits/gi, 'ordinary shots')
          .replace(/Adds eight stacks of/gi, 'Headshots add 16 stacks of')
          .replace(/condition-weighted stacks/gi, '16 stacks')
          .replace(/on every landed hit|per hit/gi, 'on every landed shot'),
        rangedDefault: freeIds.has(option.effectId), // Filtering cannot unlock a learned-only choice.
        rangedLessonTypes: [type], // Same tablet/scroll IDs, not a new loot catalog.
      }));
    })]));
    typed.blowgun = typed.sharp.map((row, rank) => {
      const merged = new Map(row.map(option => [option.effectId, { ...option }]));
      for (const option of typed.blunt[rank]) {
        const prior = merged.get(option.effectId);
        if (prior) merged.set(option.effectId, { ...prior, rangedDefault: prior.rangedDefault || option.rangedDefault, rangedLessonTypes: ['sharp', 'blunt'] });
        else merged.set(option.effectId, option);
      }
      // Retain ordinary blowgun scent marking using its existing Scent Brand lesson.
      if (id === 'rangedAttack') {
        const scent = TREES.swingComboFinisher.sharp[rank].find(option => option.quickBonusAfflictions?.scentMarkedHealth);
        if (scent) merged.set(scent.effectId, { label: scent.label, effectId: scent.effectId, desc: 'Each landed dart applies Scent-marked Health.', afflictions: scent.quickBonusAfflictions, rangedDefault: false, rangedLessonTypes: ['sharp', 'blunt'] });
      }
      return [...merged.values()];
    });
    TREES[id] = typed;
  }

  let effectUnlocks = new Set(); // Character-wide learned damage-type/rank/effect combinations; never consumed when assigning a weapon.
  let itemDeps = null; // Existing item initialization supplies inventory metadata and the canonical save/refresh callbacks.
  let lastUnlockEvent = null; // Mobile-readable mastery diagnostics retain the most recent successful read or loot roll.

  function lessonType(type, id) {
    const types = effectCatalog.get(id)?.types; // Only weapon lessons share this identity; companion learning remains independent.
    return types?.length === 2 && (type === 'shared' || types.includes(type)) ? 'shared' : type;
  }
  function rawUnlockKey(type, rank, id) { return `${type}:${rank}:${id}`; }
  function unlockKey(type, rank, id) { return rawUnlockKey(lessonType(type, id), rank, id); }
  function validUnlock(type, rank, id) {
    const types = effectCatalog.get(id)?.types;
    return (Number.isInteger(rank) && rank >= 1 && rank <= 5 && (types?.includes(type) || (type === 'shared' && types?.length === 2))) || !!window.AnimalAttackMastery?.validLesson(type, rank, id, getTree);
  }
  function hasEffectUnlock(type, rank, id) { return effectUnlocks.has(unlockKey(type, rank, id)); }
  function isOptionUnlocked(toolKey, abilityId, rank, index) {
    if (!Number.isInteger(index)) return false;
    const type = treeTypeForTool(toolKey, abilityId);
    const option = getTree(abilityId, type)?.[rank - 1]?.[index]; // Shared validation for UI, tutorials and purchases.
    if (!option) return false;
    if (!rangedAbilities.has(abilityId)) return index < 2 || hasEffectUnlock(type, rank, option.effectId);
    return option.rangedDefault || option.rangedLessonTypes.some(lessonType => hasEffectUnlock(lessonType, rank, option.effectId));
  }

  function legacyItemKey(type, rank, id, form = 'tablet') { return `mastery${form === 'scroll' ? 'Scroll' : 'Tablet'}:${rawUnlockKey(type, rank, id)}`; }
  function itemKey(type, rank, id, form = 'tablet') { return legacyItemKey(lessonType(type, id), rank, id, form); }
  function registerItems(deps) {
    if (!deps?.ITEM_DEFS || !Array.isArray(deps.inventoryItems)) return;
    itemDeps = { ...itemDeps, ...deps };
    const known = new Set(deps.inventoryItems.map(item => item.key)); // Registration runs through several existing init calls without duplicating inventory rows.
    for (const effect of effectCatalog.values()) for (const type of effect.types.length === 2 ? ['shared', ...effect.types] : effect.types) for (let rank = 1; rank <= 5; rank++) for (const form of ['tablet', 'scroll']) {
      const key = legacyItemKey(type, rank, effect.id, form); // Register legacy sharp/blunt aliases for owned inventory and saved chest contents.
      const canonicalType = lessonType(type, effect.id);
      const label = `${effect.label} — ${canonicalType === 'shared' ? 'Shared' : canonicalType === 'blunt' ? 'Blunt' : 'Sharp'} Mastery ${rank} ${form === 'scroll' ? 'Scroll' : 'Tablet'}`; // Used by loot toasts and inventory details.
      deps.ITEM_DEFS[key] = { ...deps.ITEM_DEFS[key], icon: form === 'scroll' ? '📜' : '🪨', label, cat: form, sellPrice: 75 + 65 * rank, tags: ['Mastery', 'Combat', 'Consumable'], masteryUnlock: { type: canonicalType, rank, effectId: effect.id }, desc: `${effect.desc} Effect: ${effect.numericLabel}. Read to permanently unlock this bonus at Mastery ${rank} for all ${canonicalType === 'shared' ? 'compatible blunt and sharp' : canonicalType} melee and ranged weapons. Reading consumes one copy; the learned bonus is permanent and works on all matching weapons.` };
      if (!known.has(key)) deps.inventoryItems.push({ key, icon: deps.ITEM_DEFS[key].icon, label: label.toUpperCase(), max: 99 });
    }
    // Preserve already-owned literature as sellable retired items; it grants no lesson and is not in the active catalog.
    for (const [type, id] of [['blunt', RETIRED_MASTERY_ID], ...RETIRED_SHARP_EFFECTS.map(id => ['sharp', id])]) for (let rank = 1; rank <= 5; rank++) for (const form of ['tablet', 'scroll']) {
      const key = legacyItemKey(type, rank, id, form);
      const label = 'Retired Mastery ' + rank + ' ' + (form === 'tablet' ? 'Tablet' : 'Scroll');
      const { masteryUnlock: removedUnlock, ...previous } = deps.ITEM_DEFS[key] || {};
      deps.ITEM_DEFS[key] = { ...previous, icon: form === 'scroll' ? '📜' : '🪨', label, cat: form, sellPrice: 75 + 65 * rank, tags: ['Combat'], desc: 'Obsolete mastery literature; may be sold, but no longer teaches a combat effect.' };
      if (!known.has(key)) deps.inventoryItems.push({ key, icon: deps.ITEM_DEFS[key].icon, label: label.toUpperCase(), max: 99 });
    }
    window.AnimalAttackMastery?.registerItems(deps, getTree); // Reuse the existing inventory and permanent lesson unlock path.
    window.ObjectSpriteCatalog?.applyAll?.(deps); // Assign newly registered mastery scroll and tablet art before the inventory or held view opens.
  }

  function readMasteryItem(key) {
    const lesson = itemDeps?.ITEM_DEFS?.[key]?.masteryUnlock; // Only an actual owned registered item can teach an unlock.
    if (!lesson || !(Number(itemDeps?.inventory?.[key]) > 0) || !validUnlock(lesson.type, lesson.rank, lesson.effectId) || hasEffectUnlock(lesson.type, lesson.rank, lesson.effectId)) return false;
    effectUnlocks.add(unlockKey(lesson.type, lesson.rank, lesson.effectId));
    discoverLessonEffects(lesson, true); // Reading a restored lesson also teaches its statuses.
    itemDeps.inventory[key] = Math.max(0, Number(itemDeps.inventory[key]) - 1); // Consume exactly one successful mastery read, never a known or invalid lesson.
    itemDeps.clampInventoryStack?.(key);
    if (!(itemDeps.inventory[key] > 0)) {
      const cleared = window.InventoryHeldOverride?.clearExhaustedBagHold?.(key); // The Hold owner also restores the previous wheel selection on last-copy reads.
      if (!cleared) {
        const manualHeld = itemDeps.getManualHeldItem?.(); // Compatibility fallback before the Hold owner is installed.
        if (manualHeld?.kind === 'bagItem' && manualHeld.key === key) itemDeps.setManualHeldItem?.(null);
      }
    }
    lastUnlockEvent = { kind: 'learned', ...lesson, key, consumed: 1, remaining: Number(itemDeps.inventory[key]) || 0 };
    persist();
    itemDeps.showToast?.(`Learned ${itemDeps.ITEM_DEFS[key].label}. Available on all ${lesson.type.startsWith('companion-') ? 'compatible animal companions' : (lesson.type === 'shared' ? 'compatible blunt and sharp weapons' : lesson.type + ' compatible weapons')}.`, true);
    itemDeps.buildInventoryGrid?.();
    itemDeps.refreshItemScroll?.();
    itemDeps.saveMemberWorldData?.();
    itemDeps.refreshActionBar?.();
    window.InventoryHeldOverride?.refreshInventoryUseButton?.();
    window.dispatchEvent?.(new CustomEvent('hobunji-mastery-unlocks-change', { detail: { ...lesson } }));
    return true;
  }

  function isWeaponTyped(abilityId) {
    const t = TREES[abilityId];
    return !!(t && !Array.isArray(t));
  }

  // weaponType is ignored for non-weapon-typed abilities (Blink Dodge).
  function legacyTree(abilityId, weaponType) {
    const t = TREES[abilityId];
    if (!t) return null;
    if (Array.isArray(t)) return t;
    return t[weaponType] || t.sharp;
  }

  const visibleTrees = new WeakMap(); // Build each dense selectable tree once; old persisted indexes still address legacyTree.
  function getTree(abilityId, weaponType) {
    const rows = legacyTree(abilityId, weaponType);
    if (!rows) return null;
    if (!visibleTrees.has(rows)) visibleTrees.set(rows, rows.map(row => row.filter(option => !isRetiredMasteryEffect(option.effectId))));
    return visibleTrees.get(rows);
  }

  // meta[toolKey][abilityId] = { 1: optionIndex, 2: optionIndex, ... } —
  // progression is scoped to the literal tool instance an ability was
  // leveled on (game.js's currentWeaponKey()/equipmentSlots.weapon —
  // "your trusty axe", not just "combos in general"), not shared globally
  // across every weapon. A tool's own dmgType is fixed for its whole
  // lifetime (see game.js's weaponDamageTypeForTool()), so a single tool
  // instance's choices can never end up a mix of sharp and blunt effects —
  // only sequentially-chosen levels are present; level 1 is always
  // choosable (gated by that tool's own mastery — see getLevelState below).
  let meta = {};
  let preview = null; // Ephemeral upgrade comparison; deliberately excluded from serialization and persistence.

  const QUICK_ATTACK_IDS = new Set(['opportunistJab', 'exhaustCutter', 'backstabFlick', 'mercySpike', 'balanceBreaker', 'crossStrike', 'groundingStrike', 'momentumBreaker', 'retaliator', 'reelingStrike', 'crushingCorner', 'bloodiedResolve']); // Save validation cannot depend on the later-loaded technique registry.
  // Secondary conditions are saved beside numeric mastery rows, per weapon and attack.
  // Use the live technique registry so authored conditions and unlocks remain authoritative.
  function secondaryConditionOptions(abilityId) {
    const techniques = window.Combat?.quickAttackData?.TECHNIQUES; // Registered and config-overridable Quick Attacks.
    const primary = techniques?.[abilityId]?.condKey;
    if (!primary || !QUICK_ATTACK_IDS.has(abilityId)) return [];
    return Object.entries(techniques).filter(([id, def]) => QUICK_ATTACK_IDS.has(id) && id !== abilityId && def.condKey && def.condKey !== primary
      && window.TechniqueScrolls?.isUnlocked?.(id)).map(([id, def]) => ({ id, label: def.label, condKey: def.condKey, description: def.bonusText }));
  }

  function getSecondaryCondition(toolKey, abilityId) {
    const selected = meta[toolKey]?.[abilityId]?.secondaryQuickAttack; // Persisted donor attack ID, never a copied predicate.
    if (typeof selected !== 'string' || !QUICK_ATTACK_IDS.has(abilityId) || !QUICK_ATTACK_IDS.has(selected) || masteryLevel(toolKey) < 5) return null; // Unconfigured attacks avoid mastery/unlock lookups in the per-frame cue path.
    const techniques = window.Combat?.quickAttackData?.TECHNIQUES;
    const primary = techniques?.[abilityId]?.condKey;
    const secondary = typeof selected === 'string' && techniques && Object.prototype.hasOwnProperty.call(techniques, selected) ? techniques[selected] : null;
    return primary && secondary?.condKey && selected !== abilityId && secondary.condKey !== primary
      && window.TechniqueScrolls?.isUnlocked?.(abilityId) && window.TechniqueScrolls?.isUnlocked?.(selected) ? secondary.condKey : null;
  }

  function getSecondaryQuickAttack(toolKey, abilityId) {
    return getSecondaryCondition(toolKey, abilityId) ? meta[toolKey][abilityId].secondaryQuickAttack : null;
  }

  function chooseSecondaryCondition(toolKey, abilityId, donorId) {
    if (typeof toolKey !== 'string' || !toolKey || !Object.hasOwn(TREES, abilityId) || preview?.toolKey === toolKey || masteryLevel(toolKey) < 5
      || !window.Combat?.quickAttackData?.TECHNIQUES?.[abilityId]?.condKey
      || !window.TechniqueScrolls?.isUnlocked?.(abilityId)) return false;
    if (donorId != null && !secondaryConditionOptions(abilityId).some(option => option.id === donorId)) return false;
    const choices = (meta[toolKey] ||= {})[abilityId] ||= {}; // Same save record as the existing mastery picks.
    if (donorId == null) {
      delete choices.secondaryQuickAttack;
      if (!Object.keys(choices).length) delete meta[toolKey][abilityId]; // Removing the last optional choice leaves no empty progression record.
      if (!Object.keys(meta[toolKey]).length) delete meta[toolKey];
    } else choices.secondaryQuickAttack = donorId;
    persist();
    return true;
  }

  // Separate paid choices for each recipient weapon/attack and donor condition.
  function secondaryRows(toolKey, abilityId, rank) {
    const donor = getSecondaryQuickAttack(toolKey, abilityId);
    if (!donor || !Number.isInteger(rank) || rank < 1 || rank > 5) return [];
    const type = weaponTypeForTool(toolKey);
    const savedIndex = meta[toolKey]?.[abilityId]?.secondaryMasteries?.[donor]?.[rank];
    return (getTree(donor, type)?.[rank - 1] || []).flatMap((option, index) => {
      // Unconditional geometry and stamina modifiers cannot be awarded at impact.
      if (!option.quickBonusAfflictions && !option.quickBonusDebuff && !option.quickBonusInstantEffect) return [];
      return [{ option, index, learned: isOptionUnlocked(toolKey, donor, rank, index),
        chosen: legacyTree(donor, type)[rank - 1].indexOf(option) === savedIndex }];
    });
  }
  function secondaryLevelState(toolKey, abilityId, rank) {
    const donor = getSecondaryQuickAttack(toolKey, abilityId);
    if (!donor || !Number.isInteger(rank) || rank < 1 || rank > 5) return 'locked';
    const picks = meta[toolKey]?.[abilityId]?.secondaryMasteries?.[donor] || {};
    if (picks[rank] !== undefined) return 'chosen';
    for (let i = 1; i < rank; i++) if (picks[i] === undefined) return 'locked';
    return 'available';
  }
  function secondarySelectionCost(toolKey, abilityId, rank) {
    const donor = getSecondaryQuickAttack(toolKey, abilityId);
    const index = meta[toolKey]?.[abilityId]?.secondaryMasteries?.[donor]?.[rank];
    return isRetiredMasteryEffect(legacyTree(donor, weaponTypeForTool(toolKey))?.[rank - 1]?.[index]?.effectId) ? 0 : moteCostForLevel(rank);
  }
  function chooseSecondaryMastery(toolKey, abilityId, rank, index) {
    if (preview?.toolKey === toolKey || !['available', 'chosen'].includes(secondaryLevelState(toolKey, abilityId, rank))) return false;
    const donor = getSecondaryQuickAttack(toolKey, abilityId);
    const row = secondaryRows(toolKey, abilityId, rank).find(entry => entry.index === index && entry.learned);
    if (!row) return false;
    const savedIndex = legacyTree(donor, weaponTypeForTool(toolKey))[rank - 1].indexOf(row.option);
    const cost = secondarySelectionCost(toolKey, abilityId, rank); // Retired purchases can be reassigned without another mote payment.
    if (savedIndex < 0 || (cost > 0 && !window.Combat.deps?.spendMotesOfProwess?.(cost))) return false;
    const tracks = meta[toolKey][abilityId].secondaryMasteries ||= {};
    (tracks[donor] ||= {})[rank] = savedIndex;
    persist();
    return true;
  }
  function getSecondaryEffects(toolKey, abilityId, masteryPower) {
    const donor = getSecondaryQuickAttack(toolKey, abilityId);
    const picks = donor && meta[toolKey]?.[abilityId]?.secondaryMasteries?.[donor];
    if (!picks) return null;
    const result = { quickBonusAfflictions: {}, quickBonusDebuffs: [], quickBonusInstantEffects: [] };
    const power = masteryPower ?? window.EnchantmentSystem?.getMasteryPowerMultiplier?.(toolKey) ?? 1;
    if (!(power > 0)) return null;
    const type = weaponTypeForTool(toolKey); // Fixed for this weapon; don't repeat equipment lookups per rank.
    for (let rank = 1; rank <= 5 && picks[rank] !== undefined; rank++) {
      const option = getOptionBySavedIndex(donor, type, rank, picks[rank]);
      if (!option) continue;
      for (const [id, value] of Object.entries(option.quickBonusAfflictions || {})) result.quickBonusAfflictions[id] = (result.quickBonusAfflictions[id] || 0) + value * power;
      if (option.quickBonusDebuff) result.quickBonusDebuffs.push({ ...option.quickBonusDebuff, power });
      if (option.quickBonusInstantEffect) result.quickBonusInstantEffects.push({ ...option.quickBonusInstantEffect, power });
    }
    return result.quickBonusDebuffs.length || result.quickBonusInstantEffects.length || Object.keys(result.quickBonusAfflictions).length ? result : null;
  }

  // Balance: one big slow blow builds more per hit than a fast flurry of many.
  const ABILITY_AFFLICTION_SCALE = Object.freeze({ chargedBreaker: 1.5, counterShield: 1.25, acceleratingFlurry: 0.4 });
  const abilityScale = abilityId => ABILITY_AFFLICTION_SCALE[abilityId] ?? 1;
  const DEFAULT_ATTACK_POWER = 12; // Matches ResourceSystem's fallback.

  // Basic attack mastery bonuses, including capped Bleedout, apply on every accepted contact.
  function applyContactBonuses(event, echoOnly = false) {
    const deps = window.Combat.deps, abilityId = event?.abilityId, target = event?.target, res = window.ResourceSystem;
    if (!BASIC_ABILITIES.includes(abilityId) || !target || !res || event.attacker !== deps?.player || (event.metadata?.feyHypedReplay && !echoOnly) || !(target.health > 0)) return;
    const effects = getEffects(event.weaponKey || deps.currentWeaponKey(), abilityId, { includePerks: false });
    const afflictions = Object.entries(effects.quickBonusAfflictions);
    if (!afflictions.length && !effects.quickBonusDebuffs.length && !effects.quickBonusInstantEffects.length) return;
    const share = event.metadata?.feyHypedShare ?? 1; // Each strike of a doubled attack applies its share, stack counts rounded up.
    const apply = () => {
      if (!(target.health > 0) || target._downed || target._deathTransitionStarted) return; // A lethal echo cannot grant statuses to a corpse.
      if (afflictions.length) res.applyAttackAfflictions(target, {
        attacker: event.attacker, attackPower: event.attackPower, source: 'Mastery',
        unscaledWeaponAfflictions: true,
        afflictionBonuses: share === 1 ? effects.quickBonusAfflictions : Object.fromEntries(afflictions.map(([id, mul]) => [id, mul * share])),
      });
      for (const debuff of effects.quickBonusDebuffs) {
        const stacks = debuff.stacks ?? CONTACT_STACKS;
        res.applyTimedDebuff?.(target, debuff.id, debuff.durationS, { stacks: share === 1 ? stacks : Math.ceil(stacks * share - 1e-9), power: debuff.power, source: 'Mastery' });
      }
      for (const effect of effects.quickBonusInstantEffects) if (effect.id === 'bleedout') res.bleedOut?.(target, effect.amount * (effect.power ?? 1) * share, { source: 'Mastery' });
    };
    apply();
    if (!echoOnly && event.metadata?.feyHypedShare != null) event.feyEchoBonus = apply; // The second strike repeats it (fey-hyped-attacks.js).
  }

  function getUnlockedLevel(toolKey, abilityId) {
    const m = meta[toolKey]?.[abilityId];
    if (!m) return 0;
    let lvl = 0;
    while (m[lvl + 1] !== undefined) lvl++;
    return lvl;
  }

  function masteryLevel(toolKey) {
    return window.Combat.deps?.toolMasteryLevel?.(toolKey) ?? 0;
  }

  function weaponTypeForTool(toolKey) {
    return window.Combat.deps?.weaponDamageTypeForTool?.(toolKey) || 'sharp';
  }

  function treeTypeForTool(toolKey, abilityId) {
    if (!rangedAbilities.has(abilityId)) return weaponTypeForTool(toolKey);
    const def = window.Combat.deps?.getWeaponDefinition?.(toolKey); // Physical definition, even before ranged registration.
    const config = window.RangedWeapons?.config?.[toolKey];
    if (config?.rangedType === 'blowgun' || def?.rangedType === 'blowgun' || def?.shapeKey === 'bshuakauitl' || /^bshuakauitl(?:_|$)/i.test(toolKey)) return 'blowgun';
    if (config?.afflictionProfile === 'blunt' || def?.shapeKey === 'kylie' || /^kylie(?:_|$)/i.test(toolKey)) return 'blunt';
    return weaponTypeForTool(toolKey) === 'blunt' ? 'blunt' : 'sharp';
  }
  function getTreeForTool(toolKey, abilityId) { return getTree(abilityId, treeTypeForTool(toolKey, abilityId)); }
  function lessonTypesForOption(toolKey, abilityId, level, index) {
    const option = getTreeForTool(toolKey, abilityId)?.[level - 1]?.[index];
    return [...new Set((option?.rangedLessonTypes || [weaponTypeForTool(toolKey)]).map(type => lessonType(type, option?.effectId)))];
  }

  // 'chosen': already picked — clicking it again lets the player change it
  // (same mote cost as picking it fresh). 'available': not picked yet, but
  // this tool's mastery is high enough and every earlier level is already
  // chosen, so it can be picked right now. 'mastery-locked': it's next in
  // line but this tool hasn't reached that mastery level yet. 'locked':
  // unreachable (a level further out than the very next one).
  function getLevelState(toolKey, abilityId, level) {
    if (!TREES[abilityId] || level < 1 || level > 5) return 'locked';
    const unlocked = getUnlockedLevel(toolKey, abilityId);
    if (level <= unlocked) return 'chosen';
    if (level !== unlocked + 1) return 'locked';
    return level <= masteryLevel(toolKey) ? 'available' : 'mastery-locked';
  }

  function isLevelAvailable(toolKey, abilityId, level) {
    return getLevelState(toolKey, abilityId, level) === 'available';
  }

  // Motes of Prowess cost to pick (or change) a level's choice — level N
  // costs N motes, whether it's being picked for the first time or changed.
  function moteCostForLevel(level) { return level; }

  // Returns the actual chosen option object ({label, desc, afflictions?,
  // stat?}) for this tool instance. null if nothing's been chosen at that
  // level yet.
  function getChosenOption(toolKey, abilityId, level) {
    const idx = meta[toolKey]?.[abilityId]?.[level];
    if (idx === undefined) return null;
    const weaponType = isWeaponTyped(abilityId) ? treeTypeForTool(toolKey, abilityId) : null;
    // Stable ranged effect IDs survive late gear registration and pool extensions.
    if (rangedAbilities.has(abilityId) && typeof idx === 'string') return getTree(abilityId, weaponType)?.[level - 1]?.find(option => option.effectId === idx) || null;
    return getOptionBySavedIndex(abilityId, weaponType, level, idx);
  }

  // Numeric NPC authoring and character saves use the original slot identities.
  function getOptionBySavedIndex(abilityId, weaponType, level, index) {
    const option = legacyTree(abilityId, weaponType)?.[level - 1]?.[index];
    return option && !isRetiredMasteryEffect(option.effectId) ? option : null;
  }

  function isRetiredSelection(toolKey, abilityId, level) {
    const idx = meta[toolKey]?.[abilityId]?.[level];
    return isRetiredMasteryEffect(legacyTree(abilityId, treeTypeForTool(toolKey, abilityId))?.[level - 1]?.[idx]?.effectId);
  }

  function selectionCost(toolKey, abilityId, level) {
    return isRetiredSelection(toolKey, abilityId, level) ? 0 : moteCostForLevel(level);
  }

  // Spends moteCostForLevel(level) Motes of Prowess — fails without
  // spending anything if the level isn't choosable (wrong mastery/sequence)
  // or the player can't afford it.
  function choose(toolKey, abilityId, level, optionIndex) {
    if (preview?.toolKey === toolKey) return false; // Do not spend motes or overwrite permanent choices while comparing a preview.
    const state = getLevelState(toolKey, abilityId, level);
    if (state !== 'chosen' && state !== 'available') return false;
    const weaponType = isWeaponTyped(abilityId) ? treeTypeForTool(toolKey, abilityId) : null;
    const options = getTree(abilityId, weaponType)?.[level - 1];
    if (!Number.isInteger(level) || !options || !isOptionUnlocked(toolKey, abilityId, level, optionIndex)) return false;
    const cost = selectionCost(toolKey, abilityId, level); // A removed, already purchased rank can be reassigned once for free.
    if (cost > 0 && !window.Combat.deps?.spendMotesOfProwess?.(cost)) return false;
    const savedIndex = legacyTree(abilityId, weaponType)[level - 1].indexOf(options[optionIndex]);
    if (savedIndex < 0) return false;
    if (!meta[toolKey]) meta[toolKey] = {};
    if (!meta[toolKey][abilityId]) meta[toolKey][abilityId] = {};
    meta[toolKey][abilityId][level] = rangedAbilities.has(abilityId) ? options[optionIndex].effectId : savedIndex;
    persist();
    return true;
  }

  // Merges every chosen level's ordinary afflictions/stats plus the
  // cooldown-gated Quick Attack bonus payloads for one ability *on this tool*.
  // Special-finisher tracks use these same bonus fields with a different hit
  // condition and no Quick Attack cooldown; the combo executor owns activation.
  function getEffects(toolKey, abilityId, options = {}) {
    const afflictions = {};
    const stats = {};
    const quickBonusAfflictions = {}; // Used only by successful, cooldown-ready Quick Attack condition procs.
    const quickBonusDebuffs = []; // Duration effects are applied by combat-quickattacks.js after the triggering hit resolves.
    const quickBonusInstantEffects = []; // One-shot effects such as Bleedout resolve only on the same cooldown-ready condition proc.
    const trial = preview?.toolKey === toolKey && preview.abilityId === abilityId ? preview : null; // Replace this row only; keep saved earlier choices as the comparison baseline.
    const m = meta[toolKey]?.[abilityId]; // Read only: avoid cloning nested donor tracks on every reach or combat-effect query.
    for (let level = 1; level <= (trial?.level ?? 5); level++) {
      if (trial?.level !== level && m?.[level] === undefined) { if (trial) continue; break; } // Preview may demonstrate a later unpurchased row.
      const option = trial?.level === level ? getTreeForTool(toolKey, abilityId)?.[level - 1]?.[trial.index] : getChosenOption(toolKey, abilityId, level);
      if (!option) continue;
      if (option.afflictions) {
        for (const [id, mul] of Object.entries(option.afflictions)) {
          afflictions[id] = (afflictions[id] || 0) + mul;
        }
      }
      if (option.stat) {
        for (const [key, val] of Object.entries(option.stat)) {
          stats[key] = (stats[key] || 0) + val;
        }
      }
      if (option.quickBonusAfflictions) {
        for (const [id, mul] of Object.entries(option.quickBonusAfflictions)) {
          quickBonusAfflictions[id] = (quickBonusAfflictions[id] || 0) + mul;
        }
      }
      if (option.quickBonusDebuff?.id) quickBonusDebuffs.push({ ...option.quickBonusDebuff });
      if (option.quickBonusInstantEffect?.id) quickBonusInstantEffects.push({ ...option.quickBonusInstantEffect });
    }
    // Immundanity weakens only effects granted by Weapon Mastery choices.
    // Combat perks are added AFTER this pass so a magical weapon does not
    // silently reduce unrelated perk/base-weapon stats.
    const masteryKey = rangedAbilities.has(abilityId) ? window.EnchantmentSystem?.rangedKey?.(toolKey) || toolKey : toolKey; // Ranged and melee enchantment power remain independent.
    const masteryPower = window.EnchantmentSystem?.getMasteryPowerMultiplier?.(masteryKey) ?? 1; // Shared Immundanity calculation; never re-derived per ability.
    for (const id of Object.keys(afflictions)) afflictions[id] *= masteryPower * abilityScale(abilityId);
    for (const id of Object.keys(quickBonusAfflictions)) quickBonusAfflictions[id] *= masteryPower;
    for (const debuff of quickBonusDebuffs) debuff.power = masteryPower;
    for (const effect of quickBonusInstantEffects) effect.power = masteryPower;
    for (const key of Object.keys(stats)) stats[key] *= masteryPower;
    // Five stacked cost/cooldown reductions may reach zero, but cannot turn
    // stamina expenditure into healing or schedule cooldowns in the past.
    for (const key of ['staminaCostMul', 'drainMul', 'absorbMul', 'cooldownMul', 'idleDrainMul', 'zipCostMul', 'zipCooldownMul']) {
      if (stats[key] < -1) stats[key] = -1;
    }

    // Increase AoE widens melee cones only; rangeMul remains reserved for
    // genuine reach upgrades such as Extended Reach mastery.
    if (options.includePerks !== false) { // Combo finisher bonus effects do not reapply the base combo's global perks.
      const perks = window.PerkSystem, trinkets = window.TrinketSystem; // Keep mastery and purchased geometry separate from equipment-granted ranks.
      const purchased = id => perks?.purchasedRank?.('combat', id) ?? perks?.rank?.('combat', id) ?? 0;
      const player = window.Combat?.deps?.player;
      const gear = id => trinkets?.combinedStatMultiplier?.(player, ['perk:' + id]) ?? 1;
      stats.coneWidthMul = (1 + (stats.coneWidthMul || 0) + purchased('increaseAoe') * 0.1) * gear('increaseAoe') - 1;
      stats.lungeMul = (1 + (stats.lungeMul || 0) + purchased('increaseLungeDistance') * 0.12) * gear('increaseLungeDistance') - 1;
    }
    return { afflictions, stats, quickBonusAfflictions, quickBonusDebuffs, quickBonusInstantEffects, secondaryEffects: m?.secondaryQuickAttack ? getSecondaryEffects(toolKey, abilityId, masteryPower) : null };
  }

  // options.demonstration lets a teaching system (Spearhead's Afflictions
  // lesson) show an upgrade the player has not earned yet on a borrowed
  // weapon; ordinary previews still require the weapon's actual Mastery.
  function beginPreview(toolKey, abilityId, level, index, options = {}) {
    const choices = getTreeForTool(toolKey, abilityId)?.[level - 1]; // Validate preview data against the same catalog and actual weapon Mastery.
    const masteryOk = options?.demonstration === true || level <= masteryLevel(toolKey);
    if (!Number.isInteger(level) || level < 1 || !masteryOk || !Number.isInteger(index) || !choices?.[index]) return null;
    const handle = { toolKey, abilityId, level, index }; // Ownership token prevents stale cleanup from clearing a newer preview.
    preview = handle;
    window.Combat?.playerAttackReach?.invalidate?.();
    return handle;
  }
  function endPreview(handle) { if (preview === handle) { preview = null; window.Combat?.playerAttackReach?.invalidate?.(); } }

  // Skip aggregating empty ranged tracks entirely at release.
  function getRangedEffects(toolKey, abilityId) {
    if (!rangedAbilities.has(abilityId)) return null;
    if (!meta[toolKey]?.[abilityId] && !(preview?.toolKey === toolKey && preview.abilityId === abilityId)) return null;
    return getEffects(toolKey, abilityId, { includePerks: false });
  }

  function serialize() { return JSON.parse(JSON.stringify(meta)); }

  function load(saved) {
    window.Combat?.playerAttackReach?.invalidate?.(); // Geometry is rebuilt on the next read after a stat/loadout mutation.
    preview = null; // Character/profile changes cannot carry a temporary comparison into another save.
    meta = {};
    if (!saved || typeof saved !== 'object') return;
    for (const [toolKey, abilityMap] of Object.entries(saved)) {
      if (!abilityMap || typeof abilityMap !== 'object') continue;
      const weaponType = weaponTypeForTool(toolKey);
      for (const abilityId of Object.keys(TREES)) {
        const savedLevels = abilityMap[abilityId];
        if (!savedLevels || typeof savedLevels !== 'object') continue;
        const treeType = isWeaponTyped(abilityId) ? (rangedAbilities.has(abilityId) ? treeTypeForTool(toolKey, abilityId) : weaponType) : null;
        const clean = {};
        // Re-validate sequentially rather than trusting the save blindly,
        // so a hand-edited or corrupted save can't skip straight to level 5.
        let lvl = 1;
        while (lvl <= 5 && savedLevels[lvl] !== undefined) {
          const raw = savedLevels[lvl];
          const options = legacyTree(abilityId, treeType)?.[lvl - 1]; // Old melee indexes are never compacted.
          if (rangedAbilities.has(abilityId)) {
            // Validate known IDs before gear loads; check the actual pool when resolving effects.
            const candidates = TREES[abilityId].blowgun[lvl - 1];
            const numeric = Number.isInteger(raw) && raw >= 0; // Compatibility for numeric saves from the initial draft.
            const option = numeric ? legacyTree(abilityId, weaponType)?.[lvl - 1]?.[raw] : candidates.find(entry => entry.effectId === raw);
            if (!option || isRetiredMasteryEffect(option.effectId)) break;
            clean[lvl] = option.effectId;
          } else {
            const idx = Number(raw);
            if (!Number.isInteger(idx) || idx < 0 || !options || idx >= options.length) break;
            clean[lvl] = idx;
          }
          lvl++;
        }
        // Unlocks may load after progression; keep only known Quick Attack donor IDs here,
        // then validate rank, donor unlock and distinct condition at use time.
        const donor = savedLevels.secondaryQuickAttack;
        if (typeof donor === 'string' && donor !== abilityId && Object.hasOwn(TREES, donor)
          && QUICK_ATTACK_IDS.has(abilityId) && QUICK_ATTACK_IDS.has(donor)) clean.secondaryQuickAttack = donor;
        // Retain paid tracks while deselected; sanitize imported rank and option indexes.
        const savedTracks = savedLevels.secondaryMasteries;
        if (QUICK_ATTACK_IDS.has(abilityId) && savedTracks && typeof savedTracks === 'object') {
          for (const track of QUICK_ATTACK_IDS) {
            if (track === abilityId || !Object.hasOwn(savedTracks, track)) continue;
            const rows = savedTracks[track];
            if (!rows || typeof rows !== 'object') continue;
            const valid = {};
            for (let rank = 1; rank <= 5 && rows[rank] !== undefined; rank++) {
              const index = rows[rank];
              const option = Number.isInteger(index) && legacyTree(track, treeType)?.[rank - 1]?.[index];
              if (!option || (!option.quickBonusAfflictions && !option.quickBonusDebuff && !option.quickBonusInstantEffect)) break;
              valid[rank] = index;
            }
            if (Object.keys(valid).length) (clean.secondaryMasteries ||= {})[track] = valid;
          }
        }
        if (Object.keys(clean).length) {
          if (!meta[toolKey]) meta[toolKey] = {};
          meta[toolKey][abilityId] = clean;
        }
      }
    }
  }

  function persist() {
    window.Combat?.playerAttackReach?.invalidate?.(); // Geometry is rebuilt on the next read after a stat/loadout mutation.
    const profile = window.__hobunjiPlayerProfile; // Keep normal world/profile saves and the direct character save in agreement.
    if (profile) { profile.abilityProgression = serialize(); profile.masteryEffectUnlocks = [...effectUnlocks].sort(); }
    try {
      const saveMeta = JSON.parse(localStorage.getItem('hobunjiSaveMeta') || 'null');
      if (!saveMeta || !window.__hobunjiPlayerProfile?.characterId) return;
      const ch = (saveMeta.characters || []).find(c => c.id === window.__hobunjiPlayerProfile.characterId);
      if (ch) {
        ch.abilityProgression = serialize();
        ch.masteryEffectUnlocks = [...effectUnlocks].sort();
        localStorage.setItem('hobunjiSaveMeta', JSON.stringify(saveMeta));
      }
    } catch {}
  }

  function loadFromProfile(playerData) {
    lastUnlockEvent = null; // Switching characters also clears the previous character's diagnostic event.
    effectUnlocks = new Set((Array.isArray(playerData?.masteryEffectUnlocks) ? playerData.masteryEffectUnlocks : []).flatMap(key => {
      if (typeof key !== 'string') return [];
      const [type, rank, id] = key.split(':'); // Accept old typed keys and canonical shared keys; reject malformed records.
      return validUnlock(type, Number(rank), id) && key === rawUnlockKey(type, Number(rank), id) ? [unlockKey(type, Number(rank), id)] : [];
    }));
    load(playerData?.abilityProgression);
    // Old saved builds remain usable and teach their already chosen special bonuses.
    if (!Array.isArray(playerData?.masteryEffectUnlocks)) {
      for (const [tool, abilities] of Object.entries(meta)) for (const [ability, ranks] of Object.entries(abilities)) for (const [rank, index] of Object.entries(ranks)) {
        const option = getChosenOption(tool, ability, Number(rank));
        if (Number.isInteger(Number(rank)) && option) {
          if (rangedAbilities.has(ability) && !option.rangedDefault) for (const type of option.rangedLessonTypes) effectUnlocks.add(unlockKey(type, Number(rank), option.effectId));
          else if (index >= 2) effectUnlocks.add(unlockKey(weaponTypeForTool(tool), Number(rank), option.effectId));
        }
      }
    }
    if (playerData) playerData.masteryEffectUnlocks = [...effectUnlocks].sort(); // Normalize old duplicate lessons on the next ordinary save.
  }

  document.addEventListener('hobunjiPlayerReady', (e) => loadFromProfile(e.detail));
  if (window.__hobunjiPlayerProfile) loadFromProfile(window.__hobunjiPlayerProfile);

  // Discovery consumes the actual authored options, not their display labels.
  function discoverLessonEffects(lesson, notify) {
    if (!validUnlock(lesson?.type, Number(lesson?.rank), lesson?.effectId)) return;
    if (lesson.type.startsWith('companion-')) { window.AnimalAttackMastery?.discoverLessonEffects(lesson, notify, getTree); return; }
    for (const type of lesson.type === 'shared' ? ['sharp', 'blunt'] : [lesson.type]) for (const ability of Object.keys(TREES)) {
      const option = getTree(ability, type)?.[Number(lesson.rank)-1]?.find(o => o.effectId === lesson.effectId);
      if (option) window.CompendiumDiscovery?.masteryOption?.(option, notify);
    }
  }
  function discoverLearnedEffects(notify) {
    for (const key of effectUnlocks) {
      const [type, rank, effectId] = key.split(':');
      discoverLessonEffects({type, rank: Number(rank), effectId}, notify);
    }
  }
  const discoveredRanks = new WeakMap(); // Gear identity caches the highest already examined rank per weapon family.
  const discoveredRanged = new WeakMap(); // Per-gear highest inspected mastery by ranged pool.
  function discoverDefaultEffects(gear, notify) {
    const deps = window.Combat?.deps;
    if (!gear || !deps) return;
    const ranks = { sharp: 0, blunt: 0 };
    const rangedRanks = { sharp: 0, blunt: 0, blowgun: 0 }; // Inspect only eligible ranged pools.
    for (const key of Object.keys(gear.toolMastery || {})) {
      if (!gear.tools?.[key]) continue;
      const def = deps.getWeaponDefinition?.(key);
      const rank = masteryLevel(key);
      if (def?.slots?.includes('ranged')) {
        const type = treeTypeForTool(key, 'rangedAttack');
        rangedRanks[type] = Math.max(rangedRanks[type], rank);
      }
      if (!def?.slots?.includes('weapon')) continue;
      const type = weaponTypeForTool(key);
      if (type in ranks) ranks[type] = Math.max(ranks[type], rank);
    }
    const prior = discoveredRanks.get(gear) || {sharp:0,blunt:0};
    for (const type of ['sharp','blunt']) for (let rank=prior[type]+1; rank<=Math.min(5,ranks[type]); rank++) {
      for (const ability of Object.keys(TREES)) {
        if (rangedAbilities.has(ability)) continue;
        for (const option of getTree(ability,type)?.[rank-1]?.slice(0,2) || []) window.CompendiumDiscovery?.masteryOption?.(option, notify);
      }
    }
    discoveredRanks.set(gear, {sharp:Math.max(prior.sharp,ranks.sharp),blunt:Math.max(prior.blunt,ranks.blunt)});
    const rangedPrior = discoveredRanged.get(gear) || {sharp:0,blunt:0,blowgun:0};
    for (const type of ['sharp','blunt','blowgun']) {
      for (let rank=rangedPrior[type]+1; rank<=Math.min(5,rangedRanks[type]); rank++) for (const ability of rangedAbilities) {
        for (const option of getTree(ability,type)?.[rank-1] || []) if (option.rangedDefault) window.CompendiumDiscovery?.masteryOption?.(option, notify);
      }
      rangedPrior[type] = Math.max(rangedPrior[type],rangedRanks[type]);
    }
    discoveredRanged.set(gear, rangedPrior);
  }
  window.CombatProgression = {
    discoverLessonEffects, discoverLearnedEffects, discoverDefaultEffects,
    accurateLabel, lightBonus, provenanceFor, effectsFor, isOptionDiscovered, describeNumbers, applyContactBonuses, abilityScale,
    BASIC_ABILITIES,
    isWeaponTyped,
    getTree, getTreeForTool, lessonTypesForOption, getOptionBySavedIndex,
    isRetiredSavedIndex: (ability, type, rank, index) => isRetiredMasteryEffect(legacyTree(ability, type)?.[rank - 1]?.[index]?.effectId),
    getUnlockedLevel,
    getLevelState,
    isLevelAvailable,
    moteCostForLevel, selectionCost, isRetiredSelection, isRetiredMasteryEffect,
    getChosenOption,
    choose,
    secondaryConditionOptions, getSecondaryCondition, getSecondaryQuickAttack, chooseSecondaryCondition,
    secondaryRows, secondaryLevelState, secondarySelectionCost, chooseSecondaryMastery, getSecondaryEffects,
    getEffects, getRangedEffects,
    beginPreview,
    endPreview,
    isOptionUnlocked, hasEffectUnlock, registerItems, readMasteryItem, itemKey,
    getEffectCatalog: () => [...effectCatalog.values()].map(effect => ({ ...effect, types: [...effect.types], unlockRanks: Object.fromEntries(Object.entries(effect.unlockRanks).map(([type, ranks]) => [type, [...ranks]])) })),
    getDebug: () => ({ unlocked: [...effectUnlocks].sort(), effects: effectCatalog.size, registered: !!itemDeps, lastEvent: lastUnlockEvent && { ...lastUnlockEvent } }),
  };
})();
