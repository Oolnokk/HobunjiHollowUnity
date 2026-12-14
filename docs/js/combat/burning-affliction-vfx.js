(() => {
  'use strict';

  if (window.BurningAfflictionVfx?.installed) return;

  const SCHEDULER_ID = 'burning-affliction-vfx'; // Stable RuntimeFrameScheduler owner for the shared Burning Health particle update.
  const DETACHED_GRACE_MS = 1200; // Lets normal scene reparenting complete without destroying and recreating an active flame.
  const records = new Set(); // Live entity/emitter records updated by the single shared scheduler callback.
  const recordByEntity = new WeakMap(); // O(1) lookup used by game.js's player/creature visual sync calls.
  const pendingGroupByEntity = new WeakMap(); // Prevents one Promise callback allocation per render frame while campfire data is still loading.
  let fireTemplate = null; // Cached authored campfire fire-emitter definition reused for every Burning Health target.
  let fireTemplatePromise = null; // Deduplicates the one asynchronous authored campfire load.
  let lastEvent = null; // Mobile-readable diagnostic surfaced through Pixel Probe.

  function resourceAmount(entity) {
    if (entity?.stableRole === 'shoulderPet') return 0; // Never start, retain or revive an attachment's burning emitter.
    if (entity?.state === 'dying' || entity?.state === 'corpse') {
      return window.BurningEntityHazards?.corpseFlameAmount?.(entity) || 0; // Dead actors use finite corpse flames, never their now-frozen affliction stack.
    }
    return Math.max(0, Number(window.ResourceSystem?.getAffliction?.(entity, 'burningHealth')) || 0)
      + Math.max(0, Number(window.ResourceSystem?.getAffliction?.(entity, 'kindlingHealth')) || 0);
  }

  // Kindling's shorter flame uses the same emitter and existing particles, so
  // conversion into Burning changes only newly spawned plumes, without flicker.
  function tunePlume(entity,emitter) {
    const short=entity.state!=='corpse'&&entity.state!=='dying'&&!(Number(window.ResourceSystem?.getAffliction?.(entity,'burningHealth'))>0)&&Number(window.ResourceSystem?.getAffliction?.(entity,'kindlingHealth'))>0;
    emitter.speed=(Number(fireTemplate.speed)||.7)*(short?.58:1);
    emitter.lifetime=(Number(fireTemplate.lifetime)||.72)*(short?.8:1);
    window.GpuMagicStatusVfx?.applyFireTint?.(emitter,fireTemplate,window.StatusVfx?.tintFor?.(entity,short?'kindlingHealth':'burningHealth')); // Same palette for fallback animal/corpse fire.
    return short;
  }
  function entityLabel(entity) {
    return entity?.id || entity?.name || entity?.creatureKey || (entity === window.Combat?.deps?.player ? 'player' : 'entity');
  }

  function cloneEmitter(source) {
    if (!source) return null;
    const emitter = JSON.parse(JSON.stringify(source)); // Keeps each target's override-safe emitter independent from cached furniture data.
    delete emitter.attachedPartId; // Character roots do not contain the campfire's authored ash mesh.
    emitter.id = 'burning_health_fire';
    emitter.name = 'Burning Health Flames';
    emitter.position = { x: 0, y: Number(source.position?.y) || 0.17, z: 0 }; // Reuses the furniture flame's local rise while centering it on the afflicted avatar.
    return emitter;
  }

  function selectFireEmitter(data) {
    return Array.isArray(data?.particleEmitters)
      ? data.particleEmitters.find(emitter => emitter?.enabled !== false && String(emitter?.type || '').toLowerCase() === 'fire') || null
      : null;
  }

  function ensureFireTemplate() {
    if (fireTemplate) return Promise.resolve(fireTemplate);
    const authored = window.AuthoredFurniture;
    const cached = selectFireEmitter(authored?.peek?.('campfire'));
    if (cached) {
      fireTemplate = cloneEmitter(cached);
      return Promise.resolve(fireTemplate);
    }
    if (!fireTemplatePromise && authored?.load) {
      fireTemplatePromise = Promise.resolve(authored.load('campfire'))
        .then(data => {
          fireTemplate = cloneEmitter(selectFireEmitter(data));
          return fireTemplate;
        })
        .catch(error => {
          lastEvent = { at: Date.now(), phase: 'load-error', error: String(error?.message || error || 'campfire emitter load failed') };
          return null;
        });
    }
    return fireTemplatePromise || Promise.resolve(null);
  }

  function disposeRecord(record, phase = 'removed') {
    if (!record) return;
    record.visual?.dispose?.();
    records.delete(record);
    if (record.entity) recordByEntity.delete(record.entity);
    if (record.group?.userData) record.group.userData.hobunjiBurningHealthVfx = false;
    lastEvent = { at: Date.now(), phase, entity: entityLabel(record.entity), active: records.size };
    if (!records.size) window.RuntimeFrameScheduler?.setEnabled?.(SCHEDULER_ID, false);
  }

  function createRecord(entity, group) {
    if (!entity || !group || !fireTemplate || !window.AuthoredFurniture?.createEmitterVisual) return null;
    group.userData = group.userData || {};
    const emitter = cloneEmitter(fireTemplate); // Each visual gets a fresh mutable emitter record for AuthoredFurniture.createEmitterVisual.
    tunePlume(entity,emitter);
    const visual = window.AuthoredFurniture.createEmitterVisual(group, emitter, 40);
    if (!visual) return null;
    // Avatar PNG planes draw at order 2 and write depth. Drawing particles first
    // lets those planes paint over even the flames in front of the body.
    if (visual.points) visual.points.renderOrder = 3;
    visual.update?.(Math.min(0.05, 1 / Math.max(1, Number(emitter.rate) || 1)), true); // Seeds a visible particle before the first render without a long warm-up.
    const record = { entity, group, visual, emitter, detachedAt: 0 }; // Tracks one affliction presentation until extinguished/despawned.
    records.add(record);
    recordByEntity.set(entity, record);
    group.userData.hobunjiBurningHealthVfx = true;
    lastEvent = { at: Date.now(), phase: 'attached', entity: entityLabel(entity), active: records.size };
    window.RuntimeFrameScheduler?.setEnabled?.(SCHEDULER_ID, true);
    return record;
  }

  function syncEntity(entity, group) {
    if (!entity || !group) return false;
    const burning = resourceAmount(entity);
    const localized=entity.health>0&&window.StatusVfx?.hasLocalizedFire?.(entity); // Preserve existing corpse/animal fire when anatomical mini flames are unavailable.
    let record = recordByEntity.get(entity) || null;
    if (!(burning > 0)||localized) {
      pendingGroupByEntity.delete(entity);
      if (record) disposeRecord(record, localized?'localized':'extinguished');
      return false;
    }
    if (record && record.group !== group) {
      disposeRecord(record, 'reparented');
      record = null;
    }
    if (record) {
      record.detachedAt = 0;
      return true;
    }
    if (window.Combat?.shouldPresentCombatVfx?.(entity) === false) return false; // No off-range emitter allocation; syncEntity retries when nearby.
    if (fireTemplate) return !!createRecord(entity, group);
    if (pendingGroupByEntity.get(entity) !== group) {
      pendingGroupByEntity.set(entity, group);
      ensureFireTemplate().then(template => {
        if (pendingGroupByEntity.get(entity) !== group) return;
        pendingGroupByEntity.delete(entity);
        if (!template || !(resourceAmount(entity) > 0) || recordByEntity.has(entity) || window.Combat?.shouldPresentCombatVfx?.(entity) === false) return;
        createRecord(entity, group);
      });
    }
    return false;
  }

  function disposeEntity(entity) {
    if (entity) pendingGroupByEntity.delete(entity);
    const record = entity ? recordByEntity.get(entity) : null;
    if (record) disposeRecord(record, 'disposed');
  }

  function tick({ timestamp, deltaMs }) {
    const now = Number(timestamp) || performance.now();
    const step = Math.min(0.05, Math.max(0, (Number(deltaMs) || 16.667) / 1000)); // Caps particle catch-up after stalls while preserving scheduler cadence.
    for (const record of records) {
      if (!(resourceAmount(record.entity) > 0)||record.entity.health>0&&window.StatusVfx?.hasLocalizedFire?.(record.entity)) {
        disposeRecord(record, 'extinguished');
        continue;
      }
      if (!record.group?.parent) {
        if (!record.detachedAt) record.detachedAt = now;
        if (now - record.detachedAt >= DETACHED_GRACE_MS) disposeRecord(record, 'detached');
        continue;
      }
      record.detachedAt = 0;
      if (window.Combat?.shouldPresentCombatVfx?.(record.entity) === false) {
        disposeRecord(record, 'out-of-range'); // Only the visual is released; damage and affliction state remain intact.
        continue;
      }
      tunePlume(record.entity,record.emitter);
      record.visual?.update?.(step, true); // Presentation only; Burning Health damage remains exclusively in ResourceSystem.
    }
  }

  function debugSnapshot() {
    return {
      installed: true,
      templateReady: !!fireTemplate,
      loading: !!fireTemplatePromise && !fireTemplate,
      activeEntities: records.size,
      entities: Array.from(records, record => ({
        entity: entityLabel(record.entity),
        burning: window.ResourceSystem?.getAffliction?.(record.entity, 'burningHealth') || 0,
        kindling: window.ResourceSystem?.getAffliction?.(record.entity, 'kindlingHealth') || 0,
        visible: record.visual?.points?.visible ?? null,
      })),
      latestChange: 'Burning and shorter-plumed Living Flame Kindling share immediate fire particles, drawn after avatar sprites with world depth testing preserved.',
      lastEvent: lastEvent ? { ...lastEvent } : null,
    };
  }

  if (window.RuntimeFrameScheduler?.register) {
    window.RuntimeFrameScheduler.register(SCHEDULER_ID, tick, {
      phase: 'pre-render',
      owner: 'BurningAfflictionVfx',
      description: 'Updates authored fire particles for Burning Health and Kindling after simulation and before rendering.',
      enabled: false,
    });
  }

  ensureFireTemplate();
  window.BurningAfflictionVfx = Object.freeze({
    installed: true,
    syncEntity,
    disposeEntity,
    debugSnapshot,
  });
})();
