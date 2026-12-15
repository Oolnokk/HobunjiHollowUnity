// Shared shoulder-pet curl for flying species (Pingdort, Skeeri).
// A flying species registers its KIND plus a loader for its authored flying
// rig's perchSpline; the native shoulder card then gets a deformable skin
// (bodyHeadRig) and the exact perch curl a wild bird uses on a branch.
// Callers ask ownsKind(kind) instead of hard-coding one species.
(() => {
  'use strict';
  if (window.FlyingShoulderRest) return;
  const BODY_RIG = Object.freeze({
    enabled:true,pivot:{x:0,y:.5},minDeg:0,maxDeg:0,meshResolution:32,
    weightMap:{width:2,height:2,encoding:'rle-u9',unsetValue:256,data:[4,0]},
  }); // A deformable native shoulder card with no invented head movement when there is no painted head rig.
  const species = new Map(); // kind -> { loadPerchSpline }
  const debug = {applied:0,stale:0,failures:0,lastError:null}; // Mobile-readable diagnostics.

  function register(kind, { loadPerchSpline } = {}) {
    if (!kind || typeof loadPerchSpline !== 'function') return false;
    species.set(String(kind), { loadPerchSpline });
    return true;
  }
  function ownsKind(kind) { return species.has(String(kind || '')); }
  function headRig(authored) {
    return window.AnimalHeadRigRuntime?.normalizeRig?.(authored) ? authored : BODY_RIG;
  }
  async function attach(actor, avatar, rig, kind = actor?.creatureKey) {
    const entry = species.get(String(kind || ''));
    if (!entry || !avatar?.headRig || avatar.shoulderRest?.authored) return false;
    try {
      const perchSpline = await entry.loadPerchSpline(); // Same source spline as the species' wild perch.
      if (!perchSpline || actor.avatarRef !== avatar || actor.stableRole !== 'shoulderPet' || !avatar.group?.parent) {
        debug.stale++; return false; // Role switch, despawn or avatar rebuild while loading.
      }
      window.AnimalShoulderSpline?.decorateAvatar(window.THREE, avatar,
        {...rig, shoulderRest:{...perchSpline, enabled:true, useSpline:true}}, {fullSprite:true});
      debug.applied++;
      return true;
    } catch (error) { debug.failures++; debug.lastError = String(error); return false; }
  }
  window.FlyingShoulderRest = Object.freeze({BODY_RIG,register,ownsKind,headRig,attach,
    kinds:() => [...species.keys()], debugSnapshot:() => ({...debug,kinds:[...species.keys()]})});
})();
