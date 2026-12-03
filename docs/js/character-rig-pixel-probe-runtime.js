// Runtime Pixel Probe correction for character-rig diagnostics.
//
// Pixel Probe deliberately raycasts every object along the click ray, including
// hidden AxesHelpers. Its original transform-dump selector took the first owned
// hit, so an invisible player hand helper could win even when the visible object
// the user clicked was an NPC several hits later. This bridge independently
// resolves the same click and replaces only the transform-dump section with the
// nearest actually-rendered owned character. It also prints the authored/runtime
// head tuple and the live head-scale bone so mobile copied reports can prove that
// separate head scaling really landed.
(() => {
  'use strict';

  const PATCH_SENTINEL = '__hobunjiProbedOwnerTransformPatch';
  const CANVAS_SENTINEL = '__hobunjiProbedOwnerTransformCapture';
  const REPORT_FILTER_SENTINEL = '__hobunjiShoulderPetProbeNoiseFilter';
  const REPORT_MARKER = '=== Local transform dump:';
  const SHOULDER_PET_SECTION_PREFIX = '=== Shoulder-pet';
  const NEXT_SECTION_MARKERS = [
    '\n=== Blend check',
    '\n=== Temporal flicker check',
    '\n=== Procedural hand diagnostics',
    '\n=== Shoulder-pet diagnostics',
    '\n=== NPC scheduling diagnostics',
    '\n=== Agenda / Activity Planner',
  ];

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
          speciesId: appearance.speciesId, gender: appearance.gender,
        };
      }
      for (const walker of deps?.npcWalkers || []) {
        if (node !== walker?.root) continue;
        const appearance = walker.rec?.appearance || {};
        return {
          kind: 'npc', label: walker.rec?.name || walker.rec?.id || 'npc', root: walker.root,
          speciesId: appearance.speciesId, gender: appearance.gender, walker,
        };
      }
      for (const creature of deps?.visualCompanionObjects || deps?.companionObjects || []) {
        if (node !== creature?.avatarRef?.group) continue;
        return {
          kind: 'creature', label: creature.creatureKey || 'creature', root: creature.avatarRef.group,
          speciesId: creature.creatureKey, gender: null, creature,
        };
      }
      node = node.parent;
    }
    return null;
  }

  function selectOwnedHit(hits, deps) {
    const owned = (hits || []).map(hit => ({ hit, owner: ownerInfo(hit?.object, deps) })).filter(entry => entry.owner?.root); // Used below to preserve ray order while preferring real rendered surfaces.
    const renderedSurface = owned.find(({ hit }) => {
      const object = hit?.object;
      return effectivelyVisible(object) && !!(object?.isMesh || object?.isSkinnedMesh || object?.isSprite);
    });
    if (renderedSurface) return renderedSurface;
    const visibleOwned = owned.find(({ hit }) => effectivelyVisible(hit?.object));
    return visibleOwned || owned[0] || null;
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

  // Capture the actual cached draw/raycast matrices BEFORE asynchronous probe isolation.
  // Never call getWorldPosition/updateWorldMatrix: those methods overwrite the evidence.
  function captureClickPose(selected) {
    const owner = selected?.owner, root = owner?.root, hit = selected?.hit; // The ray hit and its real character owner.
    if (!root || !hit?.object) return [];
    const vector = values => values?.length === 3 ? '(' + values.map(fmt).join(',') + ')' : '-'; // Consistent mobile coordinates.
    const xyz = value => value ? [value.x, value.y, value.z] : null; // Copy mutable vectors at the click.
    const origin = matrix => matrix?.elements?.length === 16 ? Array.from(matrix.elements).slice(12, 15) : null; // Cached translation, not a fresh hierarchy walk.
    const difference = (a, b) => a && b ? Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]) : null; // Origin disagreement in world units.
    const lines = ['--- Same-click limb matrix evidence (before probe re-render) ---']; // Immutable text survives later gameplay frames.
    lines.push('Owner: ' + owner.kind + ' "' + owner.label + '" stage=' + (owner.walker?._childPhase || owner.walker?.rec?.childGrowthStage || '-') + ' rayHit=' + vector(xyz(hit.point)));
    function chainFor(node) {
      const chain = []; // Scene-to-mesh hierarchy; uses cached local matrices including independent part scaling.
      for (let current = node; current; current = current.parent) chain.unshift(current);
      return chain;
    }
    function composeCached(chain) {
      if (!chain.length || chain.some(node => !node.matrix?.clone)) return null;
      const result = chain[0].matrix.clone(); // Independent scratch; never mutate scene matrices.
      for (let i = 1; i < chain.length; i++) result.multiply(chain[i].matrix);
      return result;
    }
    function meshBounds(mesh, matrix) {
      const e = matrix?.elements, position = mesh.geometry?.attributes?.position; // Read only; no GLB geometry mutation or bounding-box recomputation.
      if (!e || !position?.count || !position.getX || !position.getY || !position.getZ) return '-';
      let localMin = Infinity, localMax = -Infinity, worldMin = Infinity, worldMax = -Infinity; // Extrema of actual vertices rather than an assumed mesh origin.
      for (let i = 0; i < position.count; i++) {
        const x = position.getX(i), y = position.getY(i), z = position.getZ(i); // Geometry can itself contain a displaced origin.
        const worldY = e[1]*x + e[5]*y + e[9]*z + e[13]; // Affine world matrix, including mirrors and nonuniform scale.
        localMin = Math.min(localMin, y); localMax = Math.max(localMax, y);
        worldMin = Math.min(worldMin, worldY); worldMax = Math.max(worldMax, worldY);
      }
      return 'localY=[' + fmt(localMin) + ',' + fmt(localMax) + '] worldY=[' + fmt(worldMin) + ',' + fmt(worldMax) + ']';
    }
    function describe(mesh, clicked = false) {
      const chain = chainFor(mesh), cached = mesh.matrixWorld, rebuilt = composeCached(chain); // Compare the ray's matrix against its cached local hierarchy.
      const cachedOrigin = origin(cached), rebuiltOrigin = origin(rebuilt); // Copy before any later render can modify them.
      const parity = mesh.__hobunjiXrayBoundParity; // Existing visible-draw matrix capture, when the mesh advertises it.
      const fresh = parity?.hook === mesh.onBeforeRender && parity?.isFresh?.() === true;
      const visible = fresh ? origin(parity.visibleMatrixWorld) : null; // Optional last color-draw evidence; not a substitute for the ray matrix.
      lines.push((clicked ? 'CLICKED ' : 'LIMB ') + chain.slice(chain.indexOf(root)).map(n => n.name || n.type || '?').join('/') +
        ' cached=' + vector(cachedOrigin) + ' rebuilt=' + vector(rebuiltOrigin) + ' drift=' + fmt(difference(cachedOrigin, rebuiltOrigin) ?? undefined) +
        ' lastVisible=' + vector(visible) + ' ' + meshBounds(mesh, cached));
      if (clicked) {
        for (const node of chain.slice(Math.max(0, chain.indexOf(root)))) {
          const local = origin(node.matrix), world = origin(node.matrixWorld); // Locate the first discrepant parent without touching any TRS.
          lines.push('  ' + (node.name || node.type || '?') + ' TRS=' + vector(xyz(node.position)) + ' localMatrix=' + vector(local) + ' worldMatrix=' + vector(world) + ' auto=' + (node.matrixAutoUpdate !== false));
        }
      }
    }
    describe(hit.object, true);
    root.traverse?.(mesh => {
      if (mesh === hit.object || !mesh.isMesh || !effectivelyVisible(mesh)) return;
      const path = chainFor(mesh); // Include only actual four extremities, never the entire world or other actors.
      if (!path.some(node => /^(?:left|right)_(?:hand_visual|foot)$/.test(node.name || '') || /^family_baby_(?:left|right)_(?:hand|foot)$/.test(node.name || ''))) return;
      describe(mesh);
    });
    return lines;
  }

  function buildOwnerTransformSection(owner, clickPose = []) {
    const dumpApi = window.HobunjiTransformDump;
    if (!owner?.root || !dumpApi?.dumpSubtree || !dumpApi?.formatReport) return null;
    const lines = [`=== Local transform dump: ${owner.kind} "${owner.label}" (selected from the nearest visible owned ray hit) ===`];
    lines.push(...clickPose); // Same-click evidence is independent of the later full transform dump.
    if (clickPose.length) lines.push('--- Later rig dump (after async probe work; may represent a different pose) ---');
    lines.push(dumpApi.formatReport(dumpApi.dumpSubtree(owner.root), { title: `${owner.kind} rig` }));
    if (owner.kind === 'carried family child') {
      const data = owner.root.userData; // The carry proxy has baked art and an independently animated limb subtree.
      lines.push(`Family rig: stage=${owner.walker?._childPhase || owner.walker?.rec?.childGrowthStage || '-'} carryArt=${data.familyBabyArtMode || '-'} height=${fmt(data.familyBabyHeight)}`);
    } else {
      lines.push(...headDiagnosticLines(owner));
    }
    return lines.join('\n');
  }

  function stripShoulderPetSections(report) {
    const lines = String(report || '').split('\n'); // Rebuilt below so shoulder-pet-only debug blocks never reach copied Pixel Probe reports.
    const filtered = [];
    let skipping = false;
    for (const line of lines) {
      if (line.startsWith(SHOULDER_PET_SECTION_PREFIX)) {
        skipping = true;
        continue;
      }
      if (skipping && line.startsWith('=== ')) skipping = false;
      if (!skipping) filtered.push(line);
    }
    return filtered.join('\n').replace(/\n{3,}/g, '\n\n');
  }

  function replaceTransformSection(report, owner, clickPose = []) {
    const replacement = buildOwnerTransformSection(owner, clickPose);
    if (!replacement) return stripShoulderPetSections(report);
    const text = String(report || '');
    const start = text.indexOf(REPORT_MARKER);
    if (start < 0) return stripShoulderPetSections(`${text}${text.endsWith('\n') || !text ? '' : '\n\n'}${replacement}`);
    let end = text.length; // Shortened below to the first known top-level Pixel Probe section after the transform dump.
    for (const marker of NEXT_SECTION_MARKERS) {
      const index = text.indexOf(marker, start + REPORT_MARKER.length);
      if (index >= 0 && index < end) end = index;
    }
    const before = text.slice(0, start);
    const after = text.slice(end);
    return stripShoulderPetSections(`${before}${replacement}${after.startsWith('\n') || !after ? '' : '\n'}${after}`);
  }

  function installReportNoiseFilter() {
    const resultEl = document.getElementById('debugProbeResult');
    if (!resultEl || resultEl[REPORT_FILTER_SENTINEL] || typeof MutationObserver !== 'function') return false;
    resultEl[REPORT_FILTER_SENTINEL] = true;
    const applyFilter = () => {
      const current = resultEl.textContent || '';
      const filtered = stripShoulderPetSections(current);
      if (filtered !== current) resultEl.textContent = filtered;
    };
    const observer = new MutationObserver(applyFilter); // Covers every probe result, including world/crop clicks that have no character owner.
    observer.observe(resultEl, { childList: true, characterData: true, subtree: true });
    applyFilter();
    return true;
  }

  function installCapture(api, deps) {
    const canvas = deps?.renderer?.domElement;
    const camera = deps?.camera;
    if (!canvas?.addEventListener || !camera || canvas[CANVAS_SENTINEL]) return;
    canvas[CANVAS_SENTINEL] = true;
    const raycaster = new THREE.Raycaster(); // Dedicated probe-only raycaster; it never mutates the gameplay interaction raycaster.

    canvas.addEventListener('pointerdown', event => {
      if (!api.armed) return;
      const scene = deps.getActiveScene?.();
      const rect = canvas.getBoundingClientRect?.();
      if (!scene || !rect?.width || !rect?.height) return;
      const ndc = {
        x: ((event.clientX - rect.left) / rect.width) * 2 - 1,
        y: -((event.clientY - rect.top) / rect.height) * 2 + 1,
      }; // Same screen-to-NDC conversion used by Pixel Probe's own click handler.
      raycaster.setFromCamera(ndc, camera);
      const selected = selectOwnedHit(raycaster.intersectObjects(scene.children || [], true), deps); // Captures the owner before Pixel Probe's once-only handler stops propagation.
      if (!selected?.owner) return;
      const clickPose = captureClickPose(selected); // Copy diagnostic values synchronously before the ordinary probe can yield.

      const resultEl = document.getElementById('debugProbeResult');
      if (!resultEl || typeof MutationObserver !== 'function') return;
      let patched = false; // Prevents our own textContent write from recursively triggering another replacement.
      const applyCorrection = () => {
        if (patched) return true;
        const current = resultEl.textContent || '';
        if (!current.includes(REPORT_MARKER)) return false;
        patched = true;
        observer.disconnect();
        resultEl.textContent = replaceTransformSection(current, selected.owner, clickPose);
        return true;
      };
      const observer = new MutationObserver(() => applyCorrection()); // Waits for Pixel Probe's async screenshot/isolation work to finish and publish the complete report.
      observer.observe(resultEl, { childList: true, characterData: true, subtree: true });
      setTimeout(() => { if (!applyCorrection()) observer.disconnect(); }, 2500);
    }, { capture: true });
  }

  function patchPixelProbe(api) {
    if (!api || api[PATCH_SENTINEL] || typeof api.init !== 'function') return api;
    const originalInit = api.init; // May already include config.js's town-height wrapper; preserve the complete existing chain.
    api.init = function characterRigPixelProbeInit(injectedDeps) {
      const result = originalInit.call(this, injectedDeps);
      installReportNoiseFilter();
      installCapture(api, injectedDeps);
      return result;
    };
    api[PATCH_SENTINEL] = true;
    return api;
  }

  function installNowOrInterceptAssignment() {
    if (window.PixelProbe) {
      patchPixelProbe(window.PixelProbe);
      return;
    }
    const prior = Object.getOwnPropertyDescriptor(window, 'PixelProbe'); // config.js may already own a setter here; chain it instead of replacing and losing its town-height hook.
    if (prior && prior.configurable === false) return;
    let assigned = prior && !prior.get && !prior.set ? prior.value : undefined; // Fallback storage only when no prior accessor owns the value.
    Object.defineProperty(window, 'PixelProbe', {
      configurable: true,
      enumerable: prior?.enumerable ?? true,
      get() {
        return prior?.get ? prior.get.call(window) : assigned;
      },
      set(value) {
        if (prior?.set) prior.set.call(window, value);
        else assigned = value;
        const installed = prior?.get ? prior.get.call(window) : assigned;
        patchPixelProbe(installed);
      },
    });
  }

  window.HobunjiCharacterRigPixelProbe = Object.freeze({
    effectivelyVisible,
    ownerInfo,
    selectOwnedHit,
    captureClickPose,
    headDiagnosticLines,
    stripShoulderPetSections,
    replaceTransformSection,
  }); // Small public diagnostic surface used by the regression test and mobile console checks.

  installNowOrInterceptAssignment();
})();
