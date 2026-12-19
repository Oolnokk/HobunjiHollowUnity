// Decorative lunge stamps: one pooled GPU-instanced ring draw per occupied scene.
// Gameplay owns the emission and world surface. The GPU animates size and fade
// from the stamp's birth time, not from per-frame matrix or material uploads.
(() => {
  'use strict';
  const active = new Map(); // Only scenes with currently visible stamps.
  const pool = []; // Bounded detached instance buffers; never retains scene references.
  const MAX_POOL = 3;
  const initialCapacity = 16;
  let clock = 0; // Presentation simulation seconds, advanced by the existing game loop.
  let created = 0, reused = 0, emitted = 0, attributeWrites = 0; // Pixel Probe counters.
  let tint; // Shared color conversion scratch for newly written instance records.

  function stampMaterial(center, params, colors) {
    const options = { color: 0xffffff, transparent: true, opacity: 1, depthWrite: false,
      side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false };
    if (window.HobunjiRenderer?.nodeMaterials && THREE.MeshBasicNodeMaterial && THREE.TSL?.instancedBufferAttribute) {
      const { instancedBufferAttribute, uniform, positionGeometry, vec3, float, varying } = THREE.TSL;
      const time = uniform(0); // Shared clock for every instance in this scene batch.
      const origin = instancedBufferAttribute(center);
      const settings = instancedBufferAttribute(params);
      const fade = time.sub(settings.x).div(settings.y).clamp(0, 1);
      const scale = float(1).add(fade.mul(settings.w));
      const material = new THREE.MeshBasicNodeMaterial(options);
      material.positionNode = vec3(positionGeometry.x.mul(scale), float(0), positionGeometry.y.negate().mul(scale)).add(origin);
      material.colorNode = varying(instancedBufferAttribute(colors));
      material.opacityNode = varying(settings.z.mul(float(1).sub(fade)));
      return { material, time, backend: 'TSL' };
    }
    const material = new THREE.MeshBasicMaterial(options);
    const time = { value: 0 }; // Same paired uniform/attributes on the WebGL backend.
    material.onBeforeCompile = shader => {
      shader.uniforms.lungeStampClock = time;
      shader.vertexShader = 'attribute vec3 lungeCenter; attribute vec4 lungeParams; attribute vec3 lungeTint; uniform float lungeStampClock; varying vec3 vLungeTint; varying float vLungeOpacity;\n' +
        shader.vertexShader.replace('#include <begin_vertex>', `
          float age = clamp((lungeStampClock-lungeParams.x)/lungeParams.y,0.0,1.0);
          float growth = 1.0 + age*lungeParams.w;
          vec3 transformed = lungeCenter + vec3(position.x*growth,0.0,-position.y*growth);
          vLungeTint = lungeTint;
          vLungeOpacity = lungeParams.z*(1.0-age);
        `);
      shader.fragmentShader = 'varying vec3 vLungeTint; varying float vLungeOpacity;\n' +
        shader.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.rgb *= vLungeTint; diffuseColor.a *= vLungeOpacity;');
    };
    material.customProgramCacheKey = () => 'hobunji-lunge-stamps-v1';
    return { material, time, backend: 'GLSL' };
  }

  function newBatch(capacity, outer, inner) {
    const ring = new THREE.RingGeometry(inner, outer, 24);
    const geometry = new THREE.InstancedBufferGeometry().copy(ring); // One tiny base shape for all instances.
    ring.dispose();
    function attribute(size) {
      return new THREE.InstancedBufferAttribute(new Float32Array(capacity * size), size).setUsage(THREE.DynamicDrawUsage);
    }
    const center = attribute(3), params = attribute(4), colors = attribute(3);
    geometry.setAttribute('lungeCenter', center);
    geometry.setAttribute('lungeParams', params); // birth seconds, lifetime, base opacity, max growth.
    geometry.setAttribute('lungeTint', colors);
    geometry.instanceCount = 0;
    const { material, time, backend } = stampMaterial(center, params, colors);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'combat-lunge-stamps';
    mesh.userData.noOutline = true; // Flat magical ground indicator, not a physical prop.
    mesh.userData.hobunjiRenderProxy = true;
    mesh.frustumCulled = false; // Instances span the scene; no stale origin-bound cull.
    mesh.raycast = () => {};
    mesh.renderOrder = window.EnvironmentSurfaceMicroPlateau ? 23 : 0;
    created++;
    return { mesh, capacity, outer, inner, stamps: [], center, params, colors, time, backend };
  }
  function release(batch) {
    batch.mesh.parent?.remove(batch.mesh);
    batch.mesh.geometry.instanceCount = 0;
    batch.stamps.length = 0;
    if (pool.length < MAX_POOL) pool.push(batch);
    else {
      batch.mesh.geometry.dispose();
      batch.mesh.material.dispose();
    }
  }
  function acquire(capacity, outer, inner) {
    const i = pool.findIndex(batch => batch.capacity >= capacity && batch.outer === outer && batch.inner === inner);
    if (i >= 0) { reused++; return pool.splice(i, 1)[0]; }
    return newBatch(capacity, outer, inner);
  }
  function emit(scene, x, y, z, color, config) {
    if (!scene || !(config.life > 0)) return;
    let batch = active.get(scene); // Each occupied scene has independent buffers.
    if (!batch) {
      batch = acquire(initialCapacity, config.outer, config.inner);
      active.set(scene, batch);
      scene.add(batch.mesh);
    }
    if (batch.stamps.length >= batch.capacity) {
      const next = acquire(batch.capacity * 2, batch.outer, batch.inner);
      for (const record of batch.stamps) { record.slot = -1; next.stamps.push(record); } // Reupload after capacity growth only.
      release(batch);
      batch = next;
      active.set(scene, batch);
      scene.add(batch.mesh);
    }
    batch.stamps.push({ x, y, z, color, birth: clock, life: config.life, opacity: config.opacity, grow: config.grow, slot: -1, lift: NaN });
    emitted++;
  }
  function update(dt) {
    clock += Math.max(0, Number(dt) || 0);
    if (!active.size) { clock = 0; return; } // Prevent long-session Float32 time precision drift.
    tint ||= new THREE.Color();
    for (const [scene, batch] of active) {
      const stamps = batch.stamps;
      let live = 0, changed = false;
      for (let i = 0; i < stamps.length; i++) {
        const stamp = stamps[i];
        if (clock - stamp.birth >= stamp.life) continue;
        stamps[live] = stamp;
        const lift = window.EnvironmentSurfaceMicroPlateau?.projectionLiftAt?.(stamp.x, stamp.z, scene) || 0;
        if (stamp.slot !== live || stamp.lift !== lift) {
          batch.center.setXYZ(live, stamp.x, stamp.y + lift, stamp.z);
          batch.params.setXYZW(live, stamp.birth, stamp.life, stamp.opacity, stamp.grow);
          tint.set(stamp.color);
          batch.colors.setXYZ(live, tint.r, tint.g, tint.b);
          stamp.slot = live; stamp.lift = lift;
          changed = true;
          attributeWrites++;
        }
        live++;
      }
      stamps.length = live;
      if (!live) {
        active.delete(scene);
        release(batch);
        continue;
      }
      batch.mesh.geometry.instanceCount = live;
      batch.time.value = clock; // Only this uniform changes while stationary stamps grow and fade.
      if (changed) batch.center.needsUpdate = batch.params.needsUpdate = batch.colors.needsUpdate = true;
    }
  }
  window.CombatLungeTrails = Object.freeze({ emit, update, debugSnapshot: () => ({
    emitted, created, reused, attributeWrites, batches: active.size, pooled: pool.length,
    activeStamps: Array.from(active.values()).reduce((n, batch) => n + batch.stamps.length, 0),
    backends: Array.from(active.values(), batch => batch.backend),
    latestChange: 'GPU lunge growth/fade, instanced rings, pooled buffers and ground lift',
  }) });
})();
