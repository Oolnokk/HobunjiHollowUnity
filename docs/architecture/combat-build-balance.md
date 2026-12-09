# Combat build balance audit — first pass

Baseline ce112c2ce523e8c52d44903a84840aec90e7feca. This is a conditional multiplier audit, not a full combat simulation or proof of global optimality.

Build dimensions: species/body/reach; weapon shaft/head/metal/reforge rank; attack loadout and mastery; combat perks; armor/clothing; trinket attunement; enchantment base/flourish/rank/Immundanity; alchemy potency/tolerance; food/rest/blessings/relationships; mounted motion; Health/Footing/Stamina and enhanced reserves; enemy state and encounter. Companion: species/genetics/growth, level, species and general training, attack mastery, selected abilities and frequencies, tactical tempo/focus, player trinkets, enchantment support, and coordinated conditions.

At 11 attunement (8 base + 3 lich hearts), with sufficient copies acquired:
- Five Companion Poise: 3x Footing, five Engraved Whistles: 2.5x Health/3x affliction.
- Sicced V at six uncancelled planar points: 1 + .6 * 1.6 * 3 = 3.88x.
- With max applicable general training and tactical focus, conditional companion multipliers are 27.936x Footing, 17.0235x Health and 26.19x buildup. These are alternative loadouts, not simultaneous maxima. Native attack stats, species, mastery and uptime not included.
- Conditional ranged/prone/low-Health accessory damage: exhaustive enumeration of 405 relevant allocations produced 10.08x (Glass Fang, Berserker's Bargain, two Shatterhearts, Gambler's Eye).
- Direct incoming Health damage gear alone reaches .1x damage with three False Courages.

First-pass changes: repeat copies of positive direct-Health or companion offensive bonuses count at 100%, 50%, 25%, 12.5%, etc.; drawbacks remain full. Direct-Health gear channels add their excess rather than multiplying. Incoming Health reduction adds effective-health resistance; negative tradeoffs remain baseline-relative. Sicced formula growth is 12.5% per extra rank rather than 50%; rank I unchanged. These are targeted provisional curves, not verified parity.

Compare equal progression and encounter seeds: single enemy, groups, bosses; measure time-to-kill, incoming damage, time prone, affliction and enhanced-resource uptime, stamina spent/recovered, companion participation, acquisition cost. Include low-health/prone/ranged and owner-down scenarios. Run existing trinket and enchantment tests plus the browser combat harness before merge. Do not infer DPS from one conditional hit multiplier.
