// Appends procedural-hand render diagnostics to mobile Pixel Probe reports.
// PixelProbe keeps its report builder private, so observe the existing report DOM
// instead of coupling the hand system back into that large diagnostic module.
(() => {
  'use strict';

  const SECTION = '=== Procedural hand diagnostics ===';
  let observer = null; // MutationObserver used below to extend each freshly-captured probe report exactly once.

  function appendHandDiagnostics() {
    const report = document.getElementById('debugProbeResult');
    const text = report?.textContent || '';
    if (!report || !text.startsWith('Pixel Probe report') || text.includes(SECTION)) return;

    const parity = window.HobunjiHandOutlineParity?.getDebug?.() || null;
    const frame = window.ProceduralHandFrameDriver?.getDebug?.() || [];
    const handPerf = window.ProceduralHandFrameDriver?.getPerfStats?.() || null; // Captured only when a mobile Pixel Probe report is requested.
    const stance = window.WeaponToolStances?.debugSnapshot?.() || null; // On-demand active-tool pose ownership, not a new per-frame diagnostic cost.
    const xray = window.HeldObjectRenderOrder?.snapshot?.() || null;
    const mist = window.CloudForestAvatarDepthOccluder?.snapshot?.() || null;
    const lines = ['', SECTION];
    if (stance) lines.push(`Equipped stance: slot=${stance.activeSlot || '-'} item=${stance.itemKey || '-'} owner=${stance.holderPoseOwner || '-'} idleApplied=${stance.stanceApplied ? 1 : 0} config=${stance.stanceConfigSource || '-'}`); // Copyable ownership trace makes walking/action conflicts inspectable on mobile.
    if (handPerf) lines.push(`Hand sync budget: skippedNonSweep=${handPerf.nonSweepSearchesAvoided || 0} visualPlaneSearches=${handPerf.visualPlaneSearches || 0} sharedSocketUses=${handPerf.sharedSocketUses || 0}`); // Lets mobile players compare the fast-path savings without DevTools.
    const authoredGrips = window.HobunjiAuthoredGripOverrides?.debugSnapshot?.(); // Reports the loaded migration and fixed spear grip in mobile-copyable Pixel Probe output.
    lines.push(authoredGrips
      ? `Authored grips: revision=${authoredGrips.revision} applied=${authoredGrips.applied} spearMeleeZ=${authoredGrips.fishingspear?.primaryGrip?.position?.z ?? '-'} latest="Fishing spear fixed melee grip now uses the exported Z=0; ranged grip and attack ranges retain their authored values."`
      : 'Authored grips: migration module missing');
    const dual = window.HobunjiDualWieldWeaponVisuals?.debugSnapshot?.(); // Exposes whether the duplicate renderer found the weapon when hands claim dual-wield ownership.
    lines.push(dual
      ? `Dual wield: active=${dual.active} source=${dual.source || '-'} plane=${dual.originalPlaneName || '-'} idleBlend=${dual.idleBlend} reflectYawDeg=${dual.reflectionFrameYawDeg ?? '-'} bodyRootEulerDeg=${dual.bodyRootEulerDeg ? dual.bodyRootEulerDeg.join('/') : '-'} rootEulerFlipped=${dual.bodyRootEulerFlipped ? 1 : 0} latest="Attached dual weapons survive temporary plane hiding during held-object render passes."`
      : 'Dual wield: visual module missing');

    if (parity) {
      lines.push(
        `Outline parity: rigs=${parity.activeRigs ?? '-'} captures=${parity.baseMatrixCaptures ?? '-'} `
        + `shellLocks=${parity.lockedShellDraws ?? '-'} idLocks=${parity.lockedMaterialIdDraws ?? '-'} `
        + `misses=${parity.missedOutlineSnapshots ?? '-'} xrayTagged=${parity.heldXrayTaggedMeshes ?? '-'} `
        + `resyncs=${parity.visualMatrixResyncs ?? '-'} maxOriginDrift=${Number(parity.largestVisualMatrixDrift || 0).toFixed(4)}u `
        + `distance=${parity.outlineDistanceScaling ?? '-'} reference=${parity.outlineReferenceDepth ?? '-'} latest="${parity.latestChange ?? '-'}"`
      );
    } else {
      lines.push('Outline parity: module missing');
    }

    const feet = window.HobunjiFeetOutlineParity?.getDebug?.(); // Mobile report includes late-loaded foot registration and water compositing counts.
    if (feet) lines.push(`Feet: waterMeshes=${feet.waterOccludedTaggedMeshes} waterMaskDraws=${feet.lockedWaterMaskDraws} waterReplays=${xray?.waterReplays ?? '-'} latest="${feet.latestChange}"`);

    if (xray) {
      lines.push(
        `Held x-ray: mode=${xray.mode || '-'} heldMeshes=${xray.heldMeshes ?? '-'} groundMeshes=${xray.groundMeshes ?? '-'} `
        + `overlays=${xray.selectiveOverlays ?? '-'} depthReplays=${xray.nonGroundDepthReplays ?? '-'}/${xray.groundDepthRestores ?? '-'} `
        + `rankedActors=${xray.rankedPortraitActors ?? '-'} wetPortraits=${xray.waterPortraits ?? '-'} dryGear=${xray.dryGearWaterSkips ?? '-'} nearWater=${xray.nearbyTintCovers ?? '-'} farWaterSkipped=${xray.distantTintCoversSkipped ?? '-'} `
        + `waterClipTiles=${xray.waterClipScopes ?? '-'} clipOverflow=${xray.waterClipOverflow ?? '-'}`
      );
    } else {
      lines.push('Held x-ray: module missing');
    }

    if (mist) {
      const recordKeys = Object.keys(mist.records || {});
      const visibleKeys = recordKeys.filter(key => mist.records[key]?.helperVisible);
      lines.push(
        `Cloud Forest mist depth: hooked=${mist.hooked ? 'yes' : 'no'} mistActive=${mist.mistActive ? 'yes' : 'no'} `
        + `records=${recordKeys.join(',') || '-'} visible=${visibleKeys.join(',') || '-'}`
      );
    } else {
      lines.push('Cloud Forest mist depth: module missing');
    }

    if (Array.isArray(frame) && frame.length) {
      for (const rec of frame) {
        const hand = rec?.hand || {};
        const fallback = rec?.fallback || {};
        lines.push(
          `Hand ${rec.speciesId || '?'} ${rec.gender || '-'} tool=${rec.toolKey || '-'} secondary=${rec.secondaryActive ? 'yes' : 'no'} `
          + `fallback=${fallback.mode || '-'} speed=${fallback.speed ?? '-'} strength=${fallback.gaitStrength ?? '-'} `
          + `owners=L:${fallback.owners?.left || '-'},R:${fallback.owners?.right || '-'} `
          + `hooked=${hand.outlineHookedMeshes ?? '-'} xray=${hand.heldXrayMeshes ?? '-'} `
          + `captures=${hand.outlineBaseMatrixCaptures ?? '-'} depth=${hand.outlineLockedOccluderDepthDraws ?? '-'} shell=${hand.outlineLockedShellDraws ?? '-'} `
          + `id=${hand.outlineLockedMaterialIdDraws ?? '-'} misses=${hand.outlineMissedSnapshots ?? '-'} `
          + `resyncs=${hand.visualMatrixResyncs ?? '-'} maxOriginDrift=${Number(hand.largestVisualMatrixDrift || 0).toFixed(4)}u`
        );
      }
    } else {
      lines.push('Hand frame driver: no managed hand rigs');
    }

    report.textContent = text + lines.join('\n');
  }

  function install() {
    const report = document.getElementById('debugProbeResult');
    if (!report || observer) return false;
    observer = new MutationObserver(() => appendHandDiagnostics());
    observer.observe(report, { childList: true, subtree: true, characterData: true });
    appendHandDiagnostics();
    return true;
  }

  if (!install()) {
    const timer = setInterval(() => {
      if (install()) clearInterval(timer);
    }, 250);
    setTimeout(() => clearInterval(timer), 15000);
  }

  window.HobunjiHandPixelProbeDiagnostics = Object.freeze({
    appendNow: appendHandDiagnostics,
    get installed() { return !!observer; },
  });
})();
