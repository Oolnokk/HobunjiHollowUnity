// Character ownership and copyable rig diagnostics for the shared Pixel Probe ray.
(() => {
  'use strict';

  function effectivelyVisible(object) {
    let node = object; // Walked below so a visible child under a hidden helper parent cannot masquerade as rendered.
    while (node) {
      if (node.visible === false) return false;
      node = node.parent;
    }
    return true;
  }

  function ownerInfo(object, deps) {
    let node = object; // Walked to the floor-relative owner roots used by the existing Pixel Probe owner labels.
    while (node) {
      const familyChildId = node.userData?.familyBabyId; // A carried child has its own portrait and limbs under the carrier.
      if (familyChildId && node.userData.hobunjiFamilyBabyPhysicalCarry) {
        const walker = deps?.npcWalkers?.find(w => w?.rec?.id === familyChildId);
        return { kind: 'carried family child', label: walker?.rec?.name || familyChildId, root: node, walker };
      }
      if (node === deps?.playerMesh) {
        const appearance = deps.getPlayerData?.()?.appearance || {};
        return {
          kind: 'player', label: 'player', root: deps.playerMesh,
          speciesId: appearance.speciesId, gender: appearance.gender, bodyColors: appearance.bodyColors,
        };
      }
      for (const walker of deps?.npcWalkers || []) {
        if (node !== walker?.root) continue;
        const appearance = walker.rec?.appearance || {};
        return {
          kind: 'npc', label: walker.rec?.name || walker.rec?.id || 'npc', root: walker.root,
          speciesId: appearance.speciesId, gender: appearance.gender, walker,
          bodyColors: walker.profile?.bodyColors || appearance.bodyColors, perpState: walker.perpState,
        };
      }
      for (const actors of [deps?.visualCompanionObjects || deps?.companionObjects, deps?.hostileObjects, deps?.animalObjects]) {
        for (const creature of actors || []) {
          if (node !== creature?.avatarRef?.group) continue;
          const sizeClass = creature.genotype?.sizeClass || creature.def?.defaultSizeClass || 'medium'; // Authored size class for the hit mesh's label.
          const scaleLabel = `${Math.round((creature.visualScaleX || 1) * 100)}%×${Math.round((creature.visualScaleY || 1) * 100)}%`; // The configured effective scale.
          const rendered = node.scale || {}; // Billboard width is on its root's rotated Z axis.
          const renderedScaleLabel = `${Math.round((rendered.z || 1) * 100)}%w×${Math.round((rendered.y || 1) * 100)}%h`;
          return {
            kind: 'creature',
            label: `${creature.creatureKey || 'creature'}${creature.stableRole ? ` (${creature.stableRole})` : ''} · ${sizeClass} configured ${scaleLabel} · rendered ${renderedScaleLabel}`,
            speciesId: creature.creatureKey, gender: null, root: node, creature,
            bodyColors: creature.genotype?.base ? { A: creature.genotype.base.color ? { hex: creature.genotype.base.color } : null } : null,
            perpState: creature.perpState,
          };
        }
      }
      node = node.parent;
    }
    return null;
  }

  function selectOwnedHit(hits, deps) {
    let firstOwned = null; // Fallback for a ray containing only hidden rig helpers.
    let firstVisible = null; // Fallback for visible owned helpers with no rendered owned surface.
    for (const hit of hits || []) {
      const object = hit?.object; // The exact mesh or helper hit by the main probe ray.
      const owner = ownerInfo(object, deps); // Shared with per-hit color and NPC scheduling diagnostics.
      if (!owner?.root) continue;
      const entry = { hit, owner }; // Preserve the ray's nearest-first ordering inside each priority.
      firstOwned ??= entry;
      if (!effectivelyVisible(object)) continue;
      if (object.isMesh || object.isSkinnedMesh || object.isSprite) return entry;
      firstVisible ??= entry;
    }
    return firstVisible || firstOwned;
  }

  function traverseFind(root, predicate) {
    let found = null; // Filled once so traversal remains cheap even on the player's larger procedural hand/foot subtree.
    if (!root) return null;
    if (predicate(root)) return root;
    root.traverse?.(node => { if (!found && predicate(node)) found = node; });
    return found;
  }

  function runtimeAvatarNode(root) {
    return traverseFind(root, node => !!(node?.userData?.hobunjiCharacterRigHeadRuntime || node?.userData?.neckRig));
  }

  function headScaleBone(root, avatarNode = null) {
    const rigBone = avatarNode?.userData?.neckRig?.headScaleJoint;
    if (rigBone) return rigBone;
    return traverseFind(root, node => !!(node?.isBone && /_head_scale_bone$/i.test(node.name || '')));
  }

  const fmt = value => Number.isFinite(Number(value)) ? Number(value).toFixed(4) : '-';
  const near = (a, b, epsilon = 0.0025) => Number.isFinite(Number(a)) && Number.isFinite(Number(b)) && Math.abs(Number(a) - Number(b)) <= epsilon;

  function headDiagnosticLines(owner) {
    const root = owner?.root;
    if (!root) return [];
    const avatar = runtimeAvatarNode(root); // Carries the constructor-time head diagnostic written by character-rig-scale-avatar-runtime.js.
    const runtime = avatar?.userData?.hobunjiCharacterRigHeadRuntime || null;
    const bone = headScaleBone(root, avatar); // Live dedicated head-only bone whose local scale proves compensation independently of the body parent.
    const bodyState = root.userData?.hobunjiCharacterRigScaleState || null;
    const lines = ['--- Character rig scale verification ---'];

    if (runtime) {
      lines.push(
        `Head runtime: applied=${runtime.applied ? 'YES' : 'NO'} species=${runtime.species || owner.speciesId || '-'} gender=${runtime.gender || owner.gender || '-'} `
        + `body=(${fmt(runtime.bodyScaleX)},${fmt(runtime.bodyScaleY)}) head=${fmt(runtime.headScale)} headOffsetY=${fmt(runtime.headOffsetY)} source=${runtime.source || '-'}`,
      );
    } else {
      lines.push(`Head runtime: MISSING on probed ${owner.kind} "${owner.label}"`);
    }

    if (bodyState?.factor) {
      lines.push(`Body parent scale factor: (${fmt(bodyState.factor.x ?? bodyState.factor)},${fmt(bodyState.factor.y ?? bodyState.factor)}) coordinateSpace=${bodyState.coordinateSpace || '-'}`);
    }

    if (!bone) {
      lines.push('Head scale bone: MISSING — separate head scaling cannot execute on this avatar.');
      return lines;
    }

    const baseY = Number(bone.userData?.hobunjiHeadOffsetBaseY); // Authored pre-offset local Y saved by applyHeadYOffset for drift-free reapplication.
    lines.push(
      `Head scale bone: ${bone.name || '(unnamed)'} localScale=(${fmt(bone.scale?.x)},${fmt(bone.scale?.y)},${fmt(bone.scale?.z)}) `
      + `localY=${fmt(bone.position?.y)} baseY=${Number.isFinite(baseY) ? fmt(baseY) : '-'}`,
    );

    const bodyX = Number(runtime?.bodyScaleX);
    const bodyY = Number(runtime?.bodyScaleY);
    const head = Number(runtime?.headScale);
    if (bodyX > 0 && bodyY > 0 && head > 0) {
      const expectedX = head / bodyX; // Expected local counter-scale so world-space head width ends at the authored head factor.
      const expectedY = head / bodyY; // Expected local counter-scale so world-space head height ends at the authored head factor.
      const matches = near(bone.scale?.x, expectedX) && near(bone.scale?.y, expectedY) && near(bone.scale?.z, 1);
      lines.push(
        `Separate head-scale check: expectedLocal=(${fmt(expectedX)},${fmt(expectedY)},1.0000) actual=(${fmt(bone.scale?.x)},${fmt(bone.scale?.y)},${fmt(bone.scale?.z)}) ${matches ? 'MATCH' : 'MISMATCH'}`,
      );
    }
    return lines;
  }

  // The player and tool holder receive a temporary composed pose during drawing.
  // Capture them together before the composer restores their persistent transforms.
  async function captureTransformLines(owner, { toolHolder, readLegLine } = {}) {
    const dumpApi = window.HobunjiTransformDump; // Same serializer consumed by the Attack Animation Editor.
    if (!owner?.root || !dumpApi?.dumpSubtree || !dumpApi?.formatReport) return null;

    function buildLines(mode = 'between-renders') {
      const lines = ['', `=== Local transform dump: ${owner.kind} "${owner.label}" (selected from the nearest visible owned ray hit) ===`];
      lines.push(dumpApi.formatReport(dumpApi.dumpSubtree(owner.root), { title: `${owner.kind} rig` }));
      if (owner.kind === 'carried family child') {
        const data = owner.root.userData; // Carried children have their own root and independently animated limbs.
        lines.push(`Family rig: stage=${owner.walker?._childPhase || owner.walker?.rec?.childGrowthStage || '-'} carryArt=${data.familyBabyArtMode || '-'} height=${fmt(data.familyBabyHeight)}`);
      } else {
        lines.push(...headDiagnosticLines(owner));
      }
      if (owner.kind === 'player' && readLegLine) lines.push(`Leg orientation (${mode}): ${readLegLine()}`);
      if (owner.kind === 'player' && toolHolder) {
        lines.push('', dumpApi.formatReport(dumpApi.dumpSubtree(toolHolder), { title: 'player tool holder (parented as a sibling of playerMesh, not a child)' }));
      }
      return lines;
    }

    const composer = window.PlayerBodyTransformComposer; // Supplies the one-shot composed-frame capture when gameplay is running.
    if (owner.kind !== 'player' || !composer?.captureNextRenderTransforms) return buildLines();

    return new Promise((resolve, reject) => {
      let timer; // A stalled or paused scene falls back to a between-renders dump.
      let settled = false; // A callback arriving after the fallback cannot format a second time.
      function finish(mode) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { resolve(buildLines(mode)); }
        catch (error) { reject(error); }
      }
      const scheduled = composer.captureNextRenderTransforms(() => finish('composed-render'));
      if (!scheduled) finish();
      else if (!settled) timer = setTimeout(finish, 500);
    });
  }

  window.HobunjiCharacterRigPixelProbe = Object.freeze({
    ownerInfo, selectOwnedHit, headDiagnosticLines, captureTransformLines,
  });
})();
