(() => {
  'use strict';

  const LINE_PREFIX = 'Harlyao march:'; // Used to replace/append one copyable mobile diagnostic line per completed Pixel Probe report.

  function formatMarchLine() {
    const api = window.HarlyaoNightMarch; // Reads the controller's structured state instead of duplicating route/chunk calculations here.
    const data = api?.debugSnapshot?.();
    if (!data) return `${LINE_PREFIX} unavailable`;
    const scheduled = data.scheduled
      ? `${data.scheduled.zoneId}/${data.scheduled.direction}@${data.scheduled.chunk?.cx ?? '-'},${data.scheduled.chunk?.cz ?? '-'}`
      : 'inactive';
    const player = data.playerChunk ? `${data.playerChunk.cx},${data.playerChunk.cz}` : 'none';
    const live = data.liveChunk ? `${data.liveChunk.cx},${data.liveChunk.cz}` : 'none';
    const anchor = data.liveAnchor ? `${Number(data.liveAnchor.x).toFixed(2)},${Number(data.liveAnchor.z).toFixed(2)}` : 'none'; // Exact commander position used by the 3D beacon.
    const groundErr = Number.isFinite(data.placement?.groundErrorY) ? Number(data.placement.groundErrorY).toFixed(3) : '-'; // Zero confirms rendered feet match sampled elevation.
    const buildText = `${data.membersCached ?? 0}/${data.expectedMembers ?? '-'}${data.building ? ':building' : ':idle'}`; // Distinguishes async portrait construction from a failed spawn.
    const music = window.HarlyaoNightMarchMusic?.debugSnapshot?.(); // Adds cached proximity/audio lerp state to the same mobile-copyable line.
    const musicText = music
      ? ` music=stage${music.stageIndex}/dist${Number.isFinite(music.chunkDistance) ? music.chunkDistance.toFixed(2) : '-'}/checks${music.distanceChecks ?? '-'}@${music.distanceCheckMs ?? '-'}ms/vol${Number(music.currentVolume || 0).toFixed(3)}→${Number(music.targetVolume || 0).toFixed(3)}/${music.sourcePlaying ? 'playing' : 'paused'}`
      : ' music=unavailable';
    const terror = window.HarlyaoTerror?.debugSnapshot?.(); // Confirms stack-derived movement/darkness/lantern effects without needing desktop devtools.
    const terrorText = terror
      ? ` terror=${terror.stacks}/${terror.maxStacks}/move${Number(terror.movementMultiplier || 1).toFixed(3)}/dark${Number(terror.darknessAlpha || 0).toFixed(3)}/lantern${Number(terror.lanternRadiusMultiplier || 1).toFixed(3)}`
      : ' terror=unavailable';
    return `${LINE_PREFIX} scheduled=${scheduled} playerChunk=${player} liveChunk=${live} anchor=${anchor} build=${buildText} members=${data.membersAlive}/${data.membersCached} visible=${!!data.visible} groundErr=${groundErr} ticks=${data.updateTicks ?? '-'} coarseTicks=${data.coarseTicks ?? '-'} plannerSkips=${data.abstractPlannerSkips ?? '-'} blockedPlacements=${data.blockedPlacements ?? '-'} blockedBuildSkips=${data.blockedBuildSkips ?? '-'} provoked=${!!data.provoked} reason=${data.reason || '-'}${musicText}${terrorText} commander=${data.commander?.id || '-'} detailed=${data.detailedMembers ?? 0} regrouping=${!!data.regrouping} owner=${data.tickOwner || '-'} change=${data.latestChange || '-'} beacon=[${window.HarlyaoNightMarchBeacon?.formatDebug?.() || 'unavailable'}]`;
  }

  window.HarlyaoNightMarchPixelProbe = Object.freeze({ formatMarchLine });
  window.PixelProbeReports?.register('Harlyao march', formatMarchLine);
})();
