(() => {
  'use strict';

  // One neutral world-interaction target authority. Providers describe nearby
  // eligible objects and their precise hit shapes; the router chooses inputs.
  // No global scene traversal, scheduler subscription or additional RAF.
  let geometry = null; // Existing world-collision/actor-hitbox backend, registered by RangedWeapons.init.
  let cameraRef = null, cameraX = NaN, cameraY = NaN, cachedRay = null; // Immutable camera sample shared by all consumers.
  const worldMatrix = new Float64Array(16), projectionMatrix = new Float64Array(16); // Cache exact transforms, not a coarse time bucket.
  let cameraSamples = 0, cameraCacheHits = 0, boxQueries = 0, meshQueries = 0, sightQueries = 0; // Mobile diagnostic counters.

  function sameMatrix(saved, live) {
    if (!live || live.length !== 16) return false;
    for (let i = 0; i < 16; i++) if (saved[i] !== live[i]) return false;
    return true;
  }
  function validRay(ray) {
    const o = ray?.origin, d = ray?.direction;
    return Number.isFinite(o?.x) && Number.isFinite(o?.y) && Number.isFinite(o?.z)
      && Number.isFinite(d?.x) && Number.isFinite(d?.y) && Number.isFinite(d?.z)
      && Math.hypot(d.x, d.y, d.z) > 1e-8;
  }
  function sameRay(a, b) {
    if (!a || !b) return a === b;
    if (!a.origin || !a.direction || !b.origin || !b.direction) return false;
    return a.origin.x === b.origin.x && a.origin.y === b.origin.y && a.origin.z === b.origin.z
      && a.direction.x === b.direction.x && a.direction.y === b.direction.y && a.direction.z === b.direction.z;
  }
  function sampleCameraRay(camera, ndc, raycaster) {
    if (!camera || !Number.isFinite(ndc?.x) || !Number.isFinite(ndc?.y) || !raycaster?.setFromCamera) return null;
    camera.updateMatrixWorld?.();
    const world = camera.matrixWorld?.elements, projection = camera.projectionMatrixInverse?.elements; // Unprojection depends on both transforms.
    const cacheable = world?.length === 16 && projection?.length === 16;
    if (cacheable && cachedRay && cameraRef === camera && cameraX === ndc.x && cameraY === ndc.y
        && sameMatrix(worldMatrix, world) && sameMatrix(projectionMatrix, projection)) {
      cameraCacheHits++;
      return cachedRay;
    }
    raycaster.setFromCamera(ndc, camera);
    const {origin, direction} = raycaster.ray;
    cameraSamples++;
    cachedRay = validRay({origin, direction}) ? Object.freeze({
      origin: Object.freeze({x:origin.x,y:origin.y,z:origin.z}),
      direction: Object.freeze({x:direction.x,y:direction.y,z:direction.z}),
    }) : null; // The aim raycaster may be reused by combat immediately after sampling.
    cameraRef = cacheable ? camera : null;
    cameraX = ndc.x; cameraY = ndc.y;
    if (cacheable) { worldMatrix.set(world); projectionMatrix.set(projection); }
    return cachedRay;
  }
  function configureGeometry(backend) {
    const previous = geometry; // Scoped browser fixtures restore the production backend.
    geometry = backend || null;
    return previous;
  }
  function geometryReady() { return !!geometry; }
  function getRay() { return geometry?.getRay?.() || null; }
  function sightClear(hit, owner) {
    const test = geometry?.sightClear || window.RangedWeapons?.interactionSightClear;
    if (typeof test !== 'function') return true; // Standalone author/test previews may not install world collision.
    if (!hit?.rayOrigin || !hit?.rayDirection || !Number.isFinite(hit.distanceWorld)) return false;
    sightQueries++;
    return test(hit, owner) === true;
  }
  function focusCandidates(candidates, maxDistanceWorld = 24, options = null) {
    if (!candidates?.length) return null;
    const focus = geometry?.focusBoxes || window.RangedWeapons?.focusCandidates;
    if (typeof focus !== 'function') return null;
    boxQueries++;
    if (!options) return focus(candidates, maxDistanceWorld);
    const accept = hit => (!options.accept || options.accept(hit))
      && (!options.sightOwner || sightClear(hit, options.sightOwner(hit.candidate)));
    // Production box backend computes intervals once, then validates nearest-first.
    // No repeated slab scans when the first candidate is blocked.
    return focus(candidates, maxDistanceWorld, accept);
  }
  function focusedHostile(maxDistanceWorld = 24) {
    const focus = geometry?.focusedHostile || window.RangedWeapons?.focusedHostile;
    return typeof focus === 'function' ? focus(maxDistanceWorld) : null;
  }
  function hostilePrecedes(hit, maxDistanceWorld = 24, margin = .05) {
    if (!hit) return false;
    const hostile = focusedHostile(maxDistanceWorld); // Provider-specific attack precedence, only queried after a valid world hit.
    return !!hostile && hostile.distanceWorld <= hit.distanceWorld + margin;
  }
  function raycasterFor(raw, far = Infinity, reuse = null) {
    if (!validRay(raw) || typeof THREE === 'undefined' || !THREE.Raycaster) return null;
    const o = raw.origin, d = raw.direction, len = Math.hypot(d.x,d.y,d.z); // Normalize once per mesh query, not per candidate.
    let caster = reuse;
    if (!caster && THREE.Vector3) caster = new THREE.Raycaster(new THREE.Vector3(o.x,o.y,o.z),
      new THREE.Vector3(d.x/len,d.y/len,d.z/len),0,far);
    else caster ||= new THREE.Raycaster();
    if (caster.ray?.origin?.set && caster.ray?.direction?.set) {
      caster.ray.origin.set(o.x,o.y,o.z);
      caster.ray.direction.set(d.x/len,d.y/len,d.z/len);
    } else if (caster.set && THREE.Vector3) {
      caster.set(new THREE.Vector3(o.x,o.y,o.z),new THREE.Vector3(d.x/len,d.y/len,d.z/len));
    } else if (reuse && THREE.Vector3) {
      caster = new THREE.Raycaster(new THREE.Vector3(o.x,o.y,o.z),new THREE.Vector3(d.x/len,d.y/len,d.z/len),0,far);
    }
    caster.near = 0; caster.far = far;
    return caster;
  }
  function nearestMeshHit(candidates, hitsFor, accept = null, visible = null) {
    meshQueries++;
    let best = null;
    const possible = visible ? [] : null; // Only visibility-filtered queries retain cheap accepted intersections for nearest-first sight tests.
    for (const candidate of candidates || []) {
      const hits = hitsFor(candidate); // Providers retain reach, transforms, and precise mesh/alpha eligibility.
      if (!hits) continue;
      for (const hit of hits) {
        if (!Number.isFinite(hit?.distance) || hit.distance < 0 || (best && hit.distance >= best.distanceWorld)) continue;
        if (accept && !accept(hit, candidate)) continue;
        const result = {candidate,hit,point:hit.point,distanceWorld:hit.distance};
        if (possible) possible.push(result);
        else best = result;
      }
    }
    if (!possible) return best;
    possible.sort((a,b)=>a.distanceWorld-b.distanceWorld);
    return possible.find(result=>visible(result.hit,result.candidate)) || null;
  }
  function meshSightClear(raycaster, hit, owner) {
    return sightClear({rayOrigin:raycaster?.ray?.origin,rayDirection:raycaster?.ray?.direction,
      distanceWorld:hit?.distance}, owner); // Existing collision backend checks masonry, slabs, meshes and semantic cover.
  }
  function snapshot() {
    return {cameraSamples,cameraCacheHits,boxQueries,meshQueries,sightQueries,
      geometryReady:!!geometry,hasCameraRay:!!cachedRay}; // No target/scene references or per-frame JSON.
  }
  window.InteractionTargeting = Object.freeze({configureGeometry,geometryReady,getRay,sampleCameraRay,validRay,sameRay,
    focusCandidates,focusedHostile,hostilePrecedes,sightClear,raycasterFor,nearestMeshHit,meshSightClear,snapshot});
})();
