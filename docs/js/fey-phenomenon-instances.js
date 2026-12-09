// Shared-terrain Fey occurrence membership and render-only isolation.
(() => {
  'use strict';
  const effects = new Map(); // Detached visual roots tracked by their producer's lifetime, not scene traversal.
  const occurrences = new Map(); // Live occurrence records; closed records release their actor/root references.
  let sequence = 0; // Never reuse an occurrence id within a running session.
  let experimental = false; // Activation stays opt-in until every gameplay and effect path is scoped.
  let lastEvent = 'idle'; // Copyable developer diagnostics.
  let blurStrength = 0; // Local visual transition only; host membership remains immediate.
  let lastVisualAt = null, lastVisualArea = null; // Wall-clock easing resets on physical map changes.
  const blurState = { strength:0, near:7, far:11 }; // Reused snapshot for the compositor, units are tiles.
  let lastHidden = 0; // Root count from the latest view scope, not a per-frame history.
  const reg = () => window.ActorRegistry;
  const live = record => !!record && occurrences.get(record.id) === record;
  function open(kind, area) {
    if (!reg() || typeof kind !== 'string' || !kind || typeof area !== 'string' || !area) return null;
    const id = 'fey:' + kind + ':' + area + ':' + (++sequence);
    const record = { id, kind, area, actors: new Set(), roots: new Set() };
    occurrences.set(id, record);
    lastEvent = 'opened ' + id;
    return record;
  }
  function join(record, player) {
    const r = reg();
    if (!live(record) || !r.isPlayer(player) || r.areaOf(player) !== record.area) return false;
    const current = r.instanceOf(player);
    if (current !== r.WORLD_INSTANCE && current !== record.id) return false;
    if (!r.setInstance(player, record.id)) return false;
    lastEvent = 'joined ' + record.id;
    return true;
  }
  function leave(record, player) {
    const r = reg();
    if (!live(record) || !r.isPlayer(player) || r.instanceOf(player) !== record.id) return false;
    r.setInstance(player);
    lastEvent = 'left ' + record.id;
    return true;
  }
  function participants(record) {
    return live(record) ? reg().playersInArea(record.area, { instanceId: record.id }) : [];
  }
  function adopt(record, actor) {
    if (!live(record) || !actor || !reg().setInstance(actor, record.id)) return false;
    record.actors.add(actor);
    return true;
  }
  function releaseActor(record, actor) {
    if (!live(record) || !record.actors.delete(actor)) return false;
    // A disposed actor keeps its phase for stale attack rejection until garbage collected.
    return true;
  }
  function trackRoot(record, root) {
    if (!live(record) || !root) return false;
    record.roots.add(root);
    return true;
  }
  function untrackRoot(record, root) {
    return live(record) && record.roots.delete(root);
  }
  function close(record, reason = 'closed') {
    if (!live(record)) return false;
    // Clear even players who already left this map; never clear another occurrence's player.
    for (const player of reg().getPlayers()) leave(record, player);
    record.actors.clear();
    record.roots.clear();
    occurrences.delete(record.id);
    lastEvent = reason + ': ' + record.id;
    return true;
  }
  function pruneDeparted(record) {
    if (!live(record)) return;
    for (const player of reg().getPlayers()) {
      if (reg().instanceOf(player) === record.id && reg().areaOf(player) !== record.area) leave(record, player);
    }
  }
  function trackEffect(root,actor=null,ownerRoot=null){
    if(root&&(actor||ownerRoot))effects.set(root,{actor,ownerRoot});
  }
  function untrackEffect(root){effects.delete(root);}
  function visibleToLocal(actor){
    const r=reg(),viewer=r?.getLocalPlayer();
    return !actor||!viewer||r.sameInstance(viewer,window.RemotePlayerAvatar?.playerForWalker?.(actor)||actor);
  }
  function suspendForRender(ctx) {
    const r = reg(), viewer = r?.getLocalPlayer();
    lastHidden = 0;
    if (!viewer || !ctx?.scene) return null;
    const view = r.instanceOf(viewer);
    if (view === r.WORLD_INSTANCE && occurrences.size === 0 && !r.getPlayers().some(p => r.instanceOf(p) !== r.WORLD_INSTANCE)) {
      // A projectile can outlive its occurrence; only inspect registered detached effects in that case.
      let hasForeignEffect=false;
      for(const entry of effects.values())if(entry.actor&&r.instanceOf(entry.actor)!==view){hasForeignEffect=true;break;}
      if(!hasForeignEffect)return null;
    } // No character scan or allocation in ordinary play.
    const hidden = []; // Only roots that actually changed visibility need restoration.
    function hide(root) {
      if (!root?.parent || root.visible === false) return;
      let node = root; // Never hide a root in a different cached scene.
      while (node && node !== ctx.scene) node = node.parent;
      if (!node) return;
      hidden.push([root, root.visible]);
      root.visible = false;
    }
    try {
      window.CharacterVisuals?.forEachCharacter?.(ctx.area, (_kind, root, actor) => {
        const entity = window.RemotePlayerAvatar?.playerForWalker?.(actor) || actor; // A remote walker is a presentation proxy, not an ordinary NPC.
        if (entity && r.instanceOf(entity) !== view) hide(root);
      });
      for(const [root,entry] of effects){
        if(entry.actor&&r.instanceOf(entry.actor)!==view){hide(root);continue;}
        // Attached owner roots may be nested. Walk only the producer's short ancestry, not its descendants.
        for(let owner=entry.ownerRoot;owner&&owner!==ctx.scene;owner=owner.parent){
          if(owner.visible===false){hide(root);break;}
        }
      }
      for (const record of occurrences.values()) {
        if (record.area !== ctx.area || record.id === view) continue;
        for (const root of record.roots) hide(root);
      }
    } catch (error) {
      for (let i = hidden.length - 1; i >= 0; i--) hidden[i][0].visible = hidden[i][1];
      throw error;
    }
    lastHidden = hidden.length;
    return hidden.length ? () => {
      for (let i = hidden.length - 1; i >= 0; i--) hidden[i][0].visible = hidden[i][1];
    } : null;
  }
  function visualState(now,area) {
    const registry=reg(),player=registry?.getLocalPlayer();
    const on=!!player&&registry.instanceOf(player)!==registry.WORLD_INSTANCE&&registry.areaOf(player)===area;
    if(lastVisualArea!==area){blurStrength=0;lastVisualAt=now;lastVisualArea=area;}
    const dt=lastVisualAt==null?0:Math.max(0,Math.min(.1,(now-lastVisualAt)/1000));
    lastVisualAt=now;
    blurStrength=Math.max(0,Math.min(1,blurStrength+(on?1:-1)*dt/.45));
    blurState.strength=blurStrength*blurStrength*(3-2*blurStrength); // Smoothstep entry and exit over 450ms.
    return blurState;
  }
  function setExperimentalEnabled(on) {
    if (occurrences.size && on !== true) return false; // Finish/abort the encounter before disabling.
    experimental = on === true;
    return true;
  }
  function debugSnapshot() {
    return { experimental, lastEvent, lastHidden, detachedEffects:effects.size, blurStrength:blurState.strength, sharpRadius:blurState.near, fullBlurRadius:blurState.far, occurrences: Array.from(occurrences.values(), record => ({
      id: record.id, area: record.area, players: participants(record).map(p => reg().idOf(p)), actors: record.actors.size, roots: record.roots.size,
    })) };
  }
  window.FeyPhenomenonInstances = Object.freeze({ open, join, leave, participants, adopt, releaseActor, trackRoot, untrackRoot, close, pruneDeparted, suspendForRender, visualState, trackEffect, untrackEffect, visibleToLocal,
    isExperimentalEnabled: () => experimental, setExperimentalEnabled, debugSnapshot });
  window.DevCompanion?.registerStateProvider?.('feyPhenomenonInstances', debugSnapshot);
})();
