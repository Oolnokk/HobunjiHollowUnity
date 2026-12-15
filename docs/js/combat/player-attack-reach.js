// Shared, stat-invalidated attack geometry. Live charge, pursuit and movement remain commit inputs.
(() => {
  const SLOT_IDS = ['tap1','tap2','hold1','hold2']; // Loadout order, also used by the HUD.
  const SLOT_LABELS = ['Combo','Quick Attack','Hold 1','Hold 2'];
  const RETICLE_HALF_ANGLE = Math.PI / 15; // 12 degrees of aim tolerance, at most the attack's actual cone.
  let cache = null, builds = 0, lastDecision = null; // Debug counters and the current character's static geometry.
  const nonnegative = n => Math.max(0, Number(n) || 0);
  const totalReach = (lungePx, rangePx) => nonnegative(lungePx) + nonnegative(rangePx);
  function invalidate() { cache = null; }
  function getSnapshot(deps = window.Combat?.deps) {
    const combat = window.Combat;
    if (!deps?.player || !deps.TILE || !combat?.loadout) return null;
    const weapon = deps.currentWeaponKey?.(); // Weapon identity is part of the cache key.
    const gear = deps.getGearInventory?.();
    const character = window.__hobunjiPlayerProfile?.characterId;
    const mounted = combat.loadout.isMounted?.() === true;
    const loadout = combat.loadout;
    const ids = loadout.getSlot ? SLOT_IDS.map(slot => loadout.getSlot(slot)) : SLOT_IDS.map(slot => loadout.get?.()?.[slot]);
    if (cache && cache.deps === deps && cache.player === deps.player && cache.weapon === weapon &&
        cache.gear === gear && cache.character === character && cache.tile === deps.TILE &&
        cache.mounted === mounted && ids.every((id,i) => id === cache.ids[i])) return cache;
    const base = deps.weaponAbility?.('cut') || {rangePx: deps.TILE * 1.05};
    const shape = window.WeaponShapeStats?.current?.() || {range: 1};
    const enchant = window.EnchantmentSystem;
    const gust = enchant?.hasBase?.('livingGust', weapon)
      ? 1 + ((enchant.TUNING?.LIVING_GUST_LUNGE_MULTIPLIER ?? 1) - 1) *
        (enchant.getEnchantmentPowerMultiplier?.(weapon) ?? 1) * (enchant.levelMultiplier?.(weapon,'livingGust') ?? 1)
      : 1;
    const slots = [], attacks = Object.create(null); // Indexed geometry for every equipped ability and combo impact.
    ids.forEach((id,i) => {
      const slotId = SLOT_IDS[i], effects = window.CombatProgression?.getEffects?.(weapon,id) || {stats:{}};
      const stats = effects.stats || {}, rangeMul = 1 + (stats.rangeMul || 0);
      const lungeMul = 1 + (stats.lungeMul || 0), coneMul = 1 + (stats.coneWidthMul || 0);
      const profile = (rangePx, baseLungePx, halfConeRad, extra = {}) => {
        rangePx = nonnegative(rangePx); baseLungePx = nonnegative(baseLungePx);
        const lungePx = mounted ? 0 : baseLungePx * nonnegative(gust);
        return Object.freeze({slotId,slotLabel:SLOT_LABELS[i],attackId:id,kind:id||'empty',
          label:combat.abilities?.get?.(id)?.label || id || 'Empty',rangePx,attackRangePx:rangePx,
          baseLungePx,lungePx,halfConeRad:Math.min(Math.PI,nonnegative(halfConeRad)),
          reachPx:totalReach(lungePx,rangePx),effects,...extra});
      };
      let p; const cd = combat.comboData || {}, qd = combat.quickAttackData || {};
      if (slotId === 'tap1' && Array.isArray(cd[id])) {
        const selections = loadout.getComboManeuvers?.(weapon) || [], catalog = window.ComboManeuvers;
        const variants = cd[id].map((baseStep,stepIndex) => {
          const maneuver = catalog?.get?.(selections[stepIndex]);
          const custom = !!maneuver && !maneuver.isDefault;
          const count = custom ? (maneuver.impacts?.length || 1) : 1;
          return Object.freeze(Array.from({length:count},(_,impactIndex) => {
            const step = custom ? catalog.impactStep(baseStep,maneuver,impactIndex) : baseStep;
            return profile(base.rangePx * (step.rangeMul ?? 1) * (cd.RANGE_SCALE ?? .6) * rangeMul * shape.range,
              deps.TILE * (step.lungeMul ?? 0) * (cd.LUNGE_SCALE ?? 1.5) * lungeMul,
              custom && maneuver.geometry === 'circle' ? Math.PI : (step.halfConeDeg ?? 26) * Math.PI/180 * shape.range * coneMul);
          }));
        });
        p = Object.freeze({...variants[0][0],variants:Object.freeze(variants)});
      } else if (slotId === 'tap2' && qd.TECHNIQUES?.[id]) {
        const q = qd.getReachProfile?.(deps,id,effects,shape,base,{weaponKey:weapon,includeEnchantments:false});
        if (q) p = profile(q.rangePx,q.baseLungePx,q.halfConeRad);
      } else if (id === 'chargedBreaker') {
        const d = combat.chargedBreakerData || {};
        p = profile(base.rangePx * (d.RANGE_MUL_MAX ?? 1.15) * rangeMul * shape.range,
          deps.TILE * (d.LUNGE_TILE_MUL_MAX ?? 4.2) * lungeMul,
          (d.HALF_CONE_DEG_MAX ?? 70)*Math.PI/180*shape.range*coneMul,{
            minRangePx:base.rangePx*(d.RANGE_MUL_MIN ?? 1)*rangeMul*shape.range,
            minBaseLungePx:deps.TILE*(d.LUNGE_TILE_MUL_MIN ?? 1.8)*lungeMul});
      } else if (id === 'acceleratingFlurry') {
        const d = combat.flurryData || {};
        p = profile(base.rangePx * rangeMul * shape.range,deps.TILE * (d.LUNGE_TILE_MUL ?? 1.5) * lungeMul,
          (d.HALF_CONE_DEG_BASE ?? 29)*Math.PI/180*shape.range*coneMul,{shapeConeMul:shape.range*coneMul});
      } else if (id === 'counterShield') {
        const d = combat.counterShieldData || {};
        p = profile(base.rangePx*(d.COUNTER_RANGE_MUL ?? 1.7)*shape.range,0,
          (d.COUNTER_HALF_CONE_DEG ?? 35)*Math.PI/180*shape.range*coneMul);
      } else p = profile(0,0,0);
      p ||= profile(0,0,0);
      slots.push(p); if (id) attacks[id] = p;
    });
    builds++;
    cache = {deps,player:deps.player,weapon,gear,character,tile:deps.TILE,mounted,ids,
      slots:Object.freeze(slots),attacks:Object.freeze(attacks)};
    return cache;
  }
  function getAttack(id,step=0,impact=0,deps) {
    const p = getSnapshot(deps)?.attacks[id];
    return p?.variants ? p.variants[step]?.[impact] : p;
  }
  function project(p,deps,pitch) {
    const combat = window.Combat, flurry = combat.flurryData || {};
    const mobility = window.ResourceSystem?.movementMultiplier?.(deps.player,'lunge') ?? 1;
    const growth = p.attackId === 'acceleratingFlurry' ? (flurry.getNextLungeMultiplier?.() ?? 1) : 1;
    const lunge = p.lungePx * mobility * growth; // Only transient multipliers are applied here.
    const projection = combat.meleeLungeProfile?.(lunge,pitch,0,1,pitch>=0?1:0,pitch>=0?1:0,pitch>=0);
    const horizontalLungePx = nonnegative(projection?.distancePx ?? lunge);
    const cos = Math.max(0,Math.cos(projection?.pitch ?? pitch));
    const halfConeRad = p.attackId === 'acceleratingFlurry'
      ? Math.min(Math.PI,((flurry.HALF_CONE_DEG_BASE ?? 29)+Math.min(flurry.HALF_CONE_DEG_MAX_GROWTH ?? 22,
        (flurry.HALF_CONE_DEG_GROWTH_PER_STRIKE ?? 1.4)*(flurry.getNextStrikeCount?.() ?? 0)))*Math.PI/180*p.shapeConeMul)
      : p.halfConeRad;
    return {...p,lungePx:horizontalLungePx,horizontalLungePx,halfConeRad,
      reachPx:totalReach(horizontalLungePx,p.rangePx*cos),
      previewColliderRangePx:cos>1e-6?p.rangePx+horizontalLungePx/cos:p.rangePx};
  }
  function getHudProfiles(deps) {
    const s = getSnapshot(deps);
    if (!s) return null;
    const pitch = Number(deps.getPlayerMeleeAimPitch?.()) || 0;
    return s.slots.map(p=>project(p,deps,pitch));
  }
  // Attack-specific gate: use the already committed geometry, not another slot's maximum.
  function canReachReticleEnemy(deps,distancePx,hitTest,mobility,options={}) {
    const player = deps?.player, tile = deps?.TILE, range = Number(hitTest?.rangePx);
    if (!player || !(tile>0) || !Number.isFinite(distancePx) || !(distancePx>0) || !Number.isFinite(range) || !(range>0)) return false;
    const combat = window.Combat, weapons = window.RangedWeapons;
    const origin = weapons?.actorHitbox?.(player)?.center;
    if (!origin) return false;
    const reticle = options.reticle, point = reticle?.point;
    const direction = point ? {x:point.x-origin.x,y:point.y-origin.y,z:point.z-origin.z} : deps.getPlayerMeleeAimDirection?.();
    if (!direction || ![direction.x,direction.y,direction.z].every(Number.isFinite)) return false;
    const aim = options.horizontalOnly ? {...direction,y:0} : direction;
    if (Math.hypot(aim.x,aim.y,aim.z)<1e-6) return false;
    const halfConeRad = Math.min(RETICLE_HALF_ANGLE,nonnegative(hitTest.halfConeRad));
    if (!(halfConeRad>0)) return false;
    const pursuit = hitTest.comboPursuit === true ? Math.min(distancePx,nonnegative(hitTest.comboPursuitPx)) : 0;
    const baseReach = totalReach((distancePx-pursuit)*nonnegative(mobility),range);
    let tested = 0; // Broad-phase candidates actually probed for cone/visibility.
    const test = actor => {
      if (!actor || actor===player || actor._hookCaptured || actor._hookFlight || !options.isAttackable?.(actor)) return false;
      const reach = baseReach + (reticle?.pursuitContacts?.has?.(actor) ? pursuit : 0);
      const box = weapons?.actorHitbox?.(actor)?.box;
      if (!box?.min || !box?.max) return false;
      const dx = Math.max(box.min.x-origin.x,0,origin.x-box.max.x),
        dy = Math.max(box.min.y-origin.y,0,origin.y-box.max.y),
        dz = Math.max(box.min.z-origin.z,0,origin.z-box.max.z);
      if (Math.hypot(dx,dy,dz)*tile>reach) return false;
      tested++;
      return !!combat.meleeHit?.(player,actor,{rangePx:reach,halfConeRad,direction:aim,debug:false,targetBox:box})
        && !!options.isVisible?.(actor);
    };
    let target = test(reticle?.actor) ? reticle.actor : null;
    if (!target) for (const actor of deps.hostileObjects || []) {
      if (actor !== reticle?.actor && test(actor)) { target=actor;break; }
    }
    lastDecision = {reachPx:baseReach,rangePx:range,lungePx:(distancePx-pursuit)*nonnegative(mobility),tested,allowed:!!target,target:target?.id??null};
    return !!target;
  }
  window.Combat.playerAttackReach = {invalidate,getSnapshot,getAttack,getHudProfiles,totalReach,canReachReticleEnemy,
    debugSnapshot:()=>({builds,lastDecision})};
  if (typeof document !== 'undefined') document.addEventListener('hobunjiPlayerReady',invalidate);
  window.addEventListener?.('hobunji-attack-values-loaded',invalidate);
})();
