# Animal combat balance

## Authoring target

A trained combat companion should generally contribute approximately **half** the combat strength of a comparably developed humanoid, both at base and in the absolute benefit of an additional attack mastery. This is an authoring guideline, not a runtime owner-relative rule, formula, cap, or damage multiplier. Never read an owner's current stats, gear, temporary buffs, or mastery count to derive a companion's base values.

- Use independent, absolute companion species profiles in `docs/js/combat/companion-offense.js`. A typical unmodified humanoid reference is 100 Health, 100 Stamina, 10 basic strike damage and 12 Attack Power; ordinary companion profiles cluster around 40–60 Health/Stamina, 4–6 damage and 5–7 Attack Power. Deliberate exceptions preserve distinctive species roles (for example the Voorg-Ass's very low Health-damage kick).
- **Base Footing is at least 100 for all combatants, including ordinary grunts, wild animals and companions.** Higher authored values are allowed. Shambling, damage and other effects can reduce effective/current Footing below 100. Shoulder pets are visual attachments, not independent combatants.
- Wild animals, den/herd mothers, veterans and hostile Beastmaster pets retain their own authored base stat and encounter progression systems. The companion profile is selected once when spawning an independent combat companion; do not apply it to wild species or derive it from the owner.
- Author signature moves explicitly, including any flat status/damage payloads. Grehlr companion spray has a 12-point base Winded Stamina payload and Pingdort companion boulder contact has 9 base damage. Native attack geometry, movement and impulse are separate species characteristics, not universally multiplied by 0.5.
- Preserve existing explicitly selected training perks, tactics, trinkets and status modifiers. Those are real gameplay effects, not a substitute for authoring the baseline.

## Attack masteries

The animal-specific payload values and descriptions live in `docs/js/animal-attack-mastery.js`. Reused humanoid mastery rows supply lesson identities and progression ordering, not the balance authority for animal values. Preserve existing saved effect IDs, ranks and unlock identities even when reauthoring numerical payloads. Do not regenerate lesson identities from changed coefficients.

Compare absolute benefits: a +15% damage mastery on a 5-damage attack adds 0.75 damage, versus 1.5 on a 10-damage humanoid attack. Likewise a 0.50 buildup coefficient with 6 Attack Power produces 3 buildup rather than 6 with 12 Attack Power. Avoid halving those percentages a second time. Author utility percentage bonuses independently where a lower base does not already produce a smaller benefit. Biological effects use their own authored coefficient table; animal timed-debuff grants are 8 stacks and Bleedout realizes up to 6 existing Bleeding Health.

Guard Charge uses standard mastery rows at all five ranks (biological attacks retain their biological rows). Non-Guard signature attacks retain standard rows at odd ranks and Quick Attack rows at even ranks for sharp/blunt attacks. The latter are the same signature-attack category eligible for Furious Stamina priority, but Furious Stamina is never a mastery activation requirement. Existing shared effect IDs remain selected; former Quick-only Guard Charge choices are inert and may be replaced without locking later ranks. Manuals with no remaining valid attack/rank combination stay sellable.

Signature animal attacks reuse some weapon conditional mastery payloads but do not evaluate the weapon's condition. Ordinary affliction masteries apply on contact; reused burst afflictions, timed debuffs and instant effects proc on an accepted contact with a four-second cooldown per attacker, target and attack. Their descriptions must describe this behavior, not imply a Quick Attack condition or third combo hit is required. Humanoid weapon conditional descriptions should remain conditional.

Keep the target approximate; compare actual attack cadence, reach, mobility, attack-local effects and species roles during playtesting rather than enforcing a rigid 50% ratio. Add new species and effects to the authored tables deliberately.

Moot's **Running Charge** (`mootCharge`) is a separate blunt signature attack from its ordinary Guard Charge. It retains its five-tile accelerating run, distance-scaled impact, and collision checks; the legacy `guardChargeDamage` authored field supplies that running impact for Moot only. Ordinary Guard Charge is the short knockback-only fallback. Wild Moots continue to select the running move; companion tactics and Furious priority recognize it separately. The new mastery slot is independently trained.
Existing companion Guard Charge choices remain in their own slot. Restored wild Moots with an old Guard Charge build migrate its rank selections to Running Charge once, retaining compatible effect IDs and substituting the first ordinary rank choice for an incompatible old choice.

## Incoming knockback resistance

Author `knockbackResistance` on species definitions (0 = unchanged; 0.8 = 80% natural resistance). Do not vary it by combat tier, rank, mastery, or companion ownership. The resource system's `getKnockbackTakenMultiplier(entity)` is the common stat query: species × outfit × registered knockback-distance modifiers. Outfit weights are sourced from the existing clothing/armor authority: up to 4 units unchanged, 16 percentage points per additional unit, capped at 88% outfit resistance. The normal and airborne/branch impulse entry applies this multiplier once; prone throws only apply it to the minimum throw floor, not inherited velocity. Remote-player damage applies it at the remote impulse entry. Reeling remains a separate temporary incoming modifier. Do not apply resistance a second time in movement ticks, attacks, or damage adapters.
