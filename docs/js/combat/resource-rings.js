// Resource rings — the ground-projected Health/Stamina HUD ported from the
// "Resource Afflictions Battle Demo" prototype's buildGroundRingForFighter().
// Builds flat annular-arc meshes (not sprites/DOM) that sit on the ground
// under a character, same idea as this game's existing per-character
// ground shadow (see makeCharacterGroundShadow in game.js) — a sibling
// THREE.Object3D that tracks the character's feet without inheriting the
// body's own rotation/squash.
//
// Requires docs/js/combat/resource-system.js (reads entity.health/
// maxHealth/stamina/maxStamina/afflictions/exhaustion through it) and
// three.js. Everything here is namespaced on window.ResourceRings.
(() => {
  "use strict";
  if (typeof THREE === "undefined") { console.error("resource-rings.js requires three.js to load first"); return; }

  const ringConfig = window.HOBUNJI_CONFIG?.resourceRings;
  if (!ringConfig) { console.error("resource-rings.js requires HOBUNJI_CONFIG.resourceRings"); return; }

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  function parseCssColor(value, fallback) {
    if (typeof value === "number") return value;
    if (typeof value !== "string") return fallback;
    if (value.startsWith("#")) return Number.parseInt(value.slice(1), 16);
    return fallback;
  }

  // Same fixed sweep angles (degrees) as the source demo: Health occupies
  // the right side of the ring, Stamina the left, leaving a gap at the
  // front (south, ~0deg) and a smaller one at the back — this is what
  // reads as an "open ring" HUD rather than a full annulus. Footing is
  // carved out of that front gap (68deg->292deg the long way around, 136deg
  // total) rather than resizing Health/Stamina's own arcs, leaving 12deg
  // buffer gaps on each side of it. makeFlatArcGeometry interpolates start
  // ->end linearly with no modulo, so Footing's end MUST be given as -56,
  // not 304 — 304 would sweep the long way around through Health/Stamina
  // instead of straight across the front gap.
  const HEALTH_ARC = ringConfig.arcs.health;
  const STAMINA_ARC = ringConfig.arcs.stamina;
  const FOOTING_ARC = ringConfig.arcs.footing;

  const HEALTH_COLOR = parseCssColor(ringConfig.colors.health, 0);
  const STAMINA_COLOR = parseCssColor(ringConfig.colors.stamina, 0);
  const FOOTING_COLOR = parseCssColor(ringConfig.colors.footing, 0);
  const EXHAUSTED_COLOR = parseCssColor(ringConfig.colors.exhausted, 0);
  const OUTLINE_COLOR = parseCssColor(ringConfig.colors.outline, 0);
  // Fill only — each affliction now entirely replaces the bar's color over
  // the points it claims (see buildGroundResourceArc's precedence-clipped
  // segments) rather than tinting an overlay on top of it, so there's no
  // separate outline-per-affliction color anymore; every segment boundary
  // gets the same black outline (see addSegmentOutlines).
  const AFFLICTION_COLORS = Object.fromEntries(Object.entries(ringConfig.afflictionColors)
    .map(([id, color]) => [id, parseCssColor(color, 0xffffff)]));
  // Used by makeArcMesh so every ring layer renders above ordinary ground
  // effects but behind character/creature avatar planes (renderOrder 2).
  const RESOURCE_RING_RENDER_ORDER = 1;
  // Used by every colored fill and black outline so they occupy the exact
  // same world-space Y plane; renderOrder handles which layer paints last.
  const RESOURCE_FILL_Y_OFFSET = .004;

  function appendFlatArc(vertices, indices, innerRadius, outerRadius, startDeg, endDeg, yOffset, segments) {
    const span = endDeg - startDeg;
    const safeSegments = Math.max(2, Math.ceil(Math.abs(span) / 8), segments);
    const vertexStart = vertices.length / 3; // Offsets triangle indices when several arcs share one mesh.

    for (let i = 0; i <= safeSegments; i++) {
      const t = i / safeSegments;
      const angle = (startDeg + span * t) * Math.PI / 180;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      vertices.push(cos * outerRadius, yOffset, sin * outerRadius);
      vertices.push(cos * innerRadius, yOffset, sin * innerRadius);
    }

    for (let i = 0; i < safeSegments; i++) {
      const outerA = vertexStart + i * 2;
      const innerA = outerA + 1;
      const outerB = outerA + 2;
      const innerB = outerA + 3;
      indices.push(outerA, outerB, innerA, innerA, outerB, innerB);
    }
  }

  const liveArcGeometry = new Map(); // Immutable shapes shared across simultaneously visible resource rings.
  const arcGeometryOwners = new WeakMap(); // Refcount so retiring one HUD cannot destroy another NPC's GPU buffer.
  let sharedGeometryHits = 0; // Mobile diagnostic: avoided tessellation and buffer creation.
  function acquireArcGeometry(key, build) {
    let entry = liveArcGeometry.get(key);
    if (entry) { entry.refs++; sharedGeometryHits++; return entry.geometry; }
    const geometry = build();
    entry = { key, geometry, refs: 1 };
    liveArcGeometry.set(key, entry);
    arcGeometryOwners.set(geometry, entry);
    return geometry;
  }
  function releaseArcGeometry(geometry) {
    const entry = arcGeometryOwners.get(geometry);
    if (!entry) { geometry.dispose(); return; }
    if (--entry.refs > 0) return;
    liveArcGeometry.delete(entry.key);
    arcGeometryOwners.delete(geometry);
    geometry.dispose();
  }
  function makeArcGeometry(vertices, indices) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
  }
  function makeArcMesh(innerRadius, outerRadius, startDeg, endDeg, color, opacity, yOffset, segments = 32, additive = false, renderOrderOffset = yOffset) {
    const key = [innerRadius, outerRadius, startDeg, endDeg, yOffset, segments].join('|'); // Exact authored angles, no quantization or changed outlines.
    const geometry = acquireArcGeometry(key, () => {
      const vertices = [], indices = [];
      appendFlatArc(vertices, indices, innerRadius, outerRadius, startDeg, endDeg, yOffset, segments);
      return makeArcGeometry(vertices, indices);
    });
    return makeArcMeshFromBuffers(null, null, color, opacity, additive, renderOrderOffset, geometry);
  }

  // Ring arcs are rebuilt whenever a resource value changes. Arcs with the same color, opacity and
  // blending share one material (none is changed after creation), so a rebuild only makes new
  // geometry: no new material for the renderer to set up (WebGPU builds per new material).
  const sharedArcMaterials = new Map();
  const sharedArcMaterialSet = new WeakSet(); // Shared arc materials outlive their meshes.
  const MAX_SHARED_ARC_MATERIALS = 128;
  function sharedArcMaterial(color, opacity, additive) {
    const key = `${typeof color === 'number' ? color : String(color)}|${Math.round(opacity * 1000)}|${additive ? 1 : 0}`;
    let material = sharedArcMaterials.get(key);
    if (material) return material;
    if (sharedArcMaterials.size >= MAX_SHARED_ARC_MATERIALS) return null;
    material = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false, depthTest: false, fog: false,
      ...(additive ? { blending: THREE.AdditiveBlending } : {}),
    });
    sharedArcMaterialSet.add(material);
    sharedArcMaterials.set(key, material);
    return material;
  }

  function makeArcMeshFromBuffers(vertices, indices, color, opacity, additive, renderOrderOffset, sharedGeometry = null) {
    const geometry = sharedGeometry || makeArcGeometry(vertices, indices); // Exact static shapes reuse a GPU buffer while any ring references it.
    const material = sharedArcMaterial(color, opacity, additive) || new THREE.MeshBasicMaterial({
      color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false,
      // X-ray through grass billboards/foliage/anything else in front —
      // this HUD should always read, not get lost behind ground clutter.
      // renderOrder (below) still controls draw order among the ring's own
      // stacked layers and against other depthTest:false objects.
      depthTest: false,
      // MeshBasicMaterial is already unlit (ignores every scene light), but
      // it's still fogged by default — scene.fog would otherwise wash these
      // out toward the fog/sky color at distance or under night's darker fog
      // tint, working against the whole point of a HUD that must always read
      // clearly. Disabling fog is what actually makes this ring ignore every
      // ambient/lighting influence in the scene, not just direct light.
      fog: false,
      // Additive lets the halo layer (see makeGlowArcMesh) spread its
      // saturated color outward as a genuine glow instead of just alpha-
      // blending flat color over flat color — same trick this file's
      // sibling combat-cone-trail uses for its glowing swipe (see game.js).
      ...(additive ? { blending: THREE.AdditiveBlending } : {}),
    });
    const mesh = new THREE.Mesh(geometry, material);
    window.EnvironmentSurfaceMicroPlateau?.bindGroundProjection(mesh);
    // Keep world-space height independent from draw priority. Most callers
    // still use yOffset for both; outlines can now paint last without being
    // physically raised above the fill and shifting under perspective.
    mesh.renderOrder = RESOURCE_RING_RENDER_ORDER + renderOrderOffset;
    return mesh;
  }

  // Parametric HUD geometry. Each retained draw tessellates its authored
  // annular arcs on the GPU from one static strip and a small range/elevation
  // record per segment. No per-point CPU sin/cos, normals, or buffer rebuilds.
  // CPU-only editor/test shims continue to use the exact existing geometry.
  let gpuArcBatchesCreated = 0, gpuArcBatchesReused = 0, gpuArcRecordWrites = 0, gpuArcVertexWritesAvoided = 0;
  function supportsParametricArcs() {
    return !!(THREE.InstancedBufferGeometry && THREE.InstancedBufferAttribute && THREE.Sphere && THREE.Vector3
      && (!window.HobunjiRenderer?.nodeMaterials || (THREE.MeshBasicNodeMaterial && THREE.TSL?.attribute)));
  }

  // Arc attributes are read by NAME from the drawn geometry, so no material captures one batch's buffers and
  // batches share materials by visual style.
  const sharedParametricMaterials = new Map();
  let arcPositionNode = null;
  // One node graph for every style. three.js keys built shaders by node id: a graph per batch (or
  // instancedBufferAttribute, which binds one buffer) makes WebGPU rebuild the same shader for each new arc.
  function parametricArcPositionNode() {
    if (arcPositionNode) return arcPositionNode;
    const { attribute, positionGeometry, vec3 } = THREE.TSL;
    const data = attribute('hudArcRange', 'vec4'), y = attribute('hudArcHeight', 'float');
    const angle = data.x.add(positionGeometry.x.mul(data.y));
    const radial = data.z.add(positionGeometry.y.mul(data.w.sub(data.z)));
    return arcPositionNode = vec3(angle.cos().mul(radial), y, angle.sin().mul(radial));
  }

  function parametricArcMaterial(options) {
    const key = [options.color,options.opacity,options.blending].join("|");
    const cached=sharedParametricMaterials.get(key); if(cached)return cached;
    const share = material => {
      if(sharedParametricMaterials.size<MAX_SHARED_ARC_MATERIALS){sharedParametricMaterials.set(key,material);sharedArcMaterialSet.add(material);}
      return material;
    };
    if (window.HobunjiRenderer?.nodeMaterials) {
      const material = new THREE.MeshBasicNodeMaterial(options);
      material.positionNode = parametricArcPositionNode();
      return share(material);
    }
    const material = new THREE.MeshBasicMaterial(options);
    material.onBeforeCompile = shader => {
      shader.vertexShader = 'attribute vec4 hudArcRange; attribute float hudArcHeight;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
        float arcAngle = hudArcRange.x + position.x * hudArcRange.y;
        float arcRadius = mix(hudArcRange.z,hudArcRange.w,position.y);
        vec3 transformed = vec3(cos(arcAngle)*arcRadius,hudArcHeight,sin(arcAngle)*arcRadius);
      `);
    };
    material.customProgramCacheKey = () => 'hobunji-parametric-resource-arc-v1';
    return share(material);
  }

  function newParametricArcBatch(descriptor, capacity) {
    const geometry = new THREE.InstancedBufferGeometry();
    const pos = [], indices = []; // Static strip: sample fraction and outer/inner edge selector.
    const n = descriptor.segments;
    for (let i = 0; i <= n; i++) pos.push(i/n,1,0,i/n,0,0);
    for (let i = 0; i < n; i++) {
      const a=i*2,b=a+1,c=a+2,d=a+3; indices.push(a,c,b,b,c,d);
    }
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
    geometry.setIndex(indices);
    const range = new THREE.InstancedBufferAttribute(new Float32Array(capacity*4),4).setUsage(THREE.DynamicDrawUsage);
    const height = new THREE.InstancedBufferAttribute(new Float32Array(capacity),1).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('hudArcRange',range); geometry.setAttribute('hudArcHeight',height);
    geometry.instanceCount = 0;
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(),0); // Real conservative extent, updated with authored radii, not dummy strip positions.
    const material = parametricArcMaterial({color:descriptor.color,opacity:descriptor.opacity,transparent:true,
      side:THREE.DoubleSide,depthWrite:false,depthTest:false,fog:false,...(descriptor.additive?{blending:THREE.AdditiveBlending}:{})});
    const mesh = new THREE.Mesh(geometry,material);
    mesh.name = 'parametric-resource-arc'; mesh.userData.noOutline = true; mesh.raycast = () => {};
    window.EnvironmentSurfaceMicroPlateau?.bindGroundProjection(mesh);
    mesh.renderOrder = RESOURCE_RING_RENDER_ORDER + descriptor.order; // Matches authored shader-independent layering.
    gpuArcBatchesCreated++;
    return {mesh,range,height,capacity};
  }

  function writeParametricArcBatch(batch, arcs) {
    const {mesh,range,height} = batch;
    let rangeDirty=false,heightDirty=false,extent=0;
    for(let i=0;i<arcs.length;i++){
      const a=arcs[i], offset=i*4;
      const start=Math.fround(a.start*Math.PI/180), span=Math.fround((a.end-a.start)*Math.PI/180);
      const inner=Math.fround(a.inner), outer=Math.fround(a.outer), y=Math.fround(a.y);
      if(range.array[offset]!==start || range.array[offset+1]!==span || range.array[offset+2]!==inner || range.array[offset+3]!==outer){
        range.setXYZW(i,start,span,inner,outer);rangeDirty=true;gpuArcRecordWrites++;
        gpuArcVertexWritesAvoided+=(a.segments+1)*2;
      }
      if(height.array[i]!==y){height.setX(i,y);heightDirty=true;}
      extent=Math.max(extent,Math.abs(a.inner)+Math.abs(a.y),Math.abs(a.outer)+Math.abs(a.y));
    }
    if(rangeDirty)range.needsUpdate=true;
    if(heightDirty)height.needsUpdate=true;
    mesh.geometry.instanceCount=arcs.length;
    mesh.geometry.boundingSphere.radius=extent;
  }

  function finishParametricArcs(group) {
    const descriptors=group.userData.hobunjiArcPlan;
    delete group.userData.hobunjiArcPlan;
    if(!descriptors)return;
    const previous=group.userData.hobunjiArcBatches || new Map(); // Retained by this one resource, released with its HUD.
    const layers=new Map(); // Separate render-order buckets preserve normal fill, halos, priority, capacity and outlines.
    for(const arc of descriptors){
      let runs=layers.get(arc.order);if(!runs)layers.set(arc.order,runs=[]);
      const style=[arc.segments,arc.color,arc.opacity,arc.additive].join('|');
      let run=runs[runs.length-1];
      // Never reorder A/B/A translucent strokes within the same draw priority.
      if(!run||run.style!==style){run={style,arcs:[]};runs.push(run);}
      run.arcs.push(arc);
    }
    const next=new Map();
    for(const [order,runs] of layers)for(let i=0;i<runs.length;i++){
      const {style,arcs}=runs[i],key=order+'|'+i+'|'+style;
      let batch=previous.get(key);
      if(batch && batch.capacity<arcs.length){group.remove(batch.mesh);disposeObject(batch.mesh);batch=null;}
      if(!batch){batch=newParametricArcBatch(arcs[0],2**Math.ceil(Math.log2(Math.max(1,arcs.length))));group.add(batch.mesh);}
      else gpuArcBatchesReused++;
      next.set(key,batch);writeParametricArcBatch(batch,arcs);
    }
    for(const [key,batch] of previous) if(!next.has(key)){group.remove(batch.mesh);disposeObject(batch.mesh);}
    group.userData.hobunjiArcBatches=next;
  }

  function addArc(group,inner,outer,start,end,color,opacity,y,segments=32,additive=false,order=y){
    const plan=group.userData.hobunjiArcPlan;
    if(plan){plan.push({inner,outer,start,end,color,opacity,y,segments:Math.max(2,Math.ceil(Math.abs(end-start)/8),segments),additive,order});return;}
    group.add(makeArcMesh(inner,outer,start,end,color,opacity,y,segments,additive,order));
  }

  // Pushes `hex` to near-maximum HSL saturation (and clamps lightness into
  // a mid-bright band) so the fill reads as a vivid neon hue instead of
  // whatever pastel/muddy tone the source color happened to be — "neon"
  // means vivid and saturated, not brightened toward white. Colors that are
  // already essentially gray or black (EXHAUSTED_COLOR, windedStamina) are
  // left completely alone: they have no real hue to push toward, and
  // forcing one in would turn "drained"/"winded" some arbitrary random-
  // looking color instead of reading as gray/dark on purpose.
  const NEON_MIN_SOURCE_SATURATION = ringConfig.neon.minSourceSaturation;
  const NEON_MIN_SOURCE_LIGHTNESS = ringConfig.neon.minSourceLightness;
  const NEON_SATURATION = ringConfig.neon.saturation;
  const NEON_MIN_LIGHTNESS = ringConfig.neon.minLightness;
  const NEON_MAX_LIGHTNESS = ringConfig.neon.maxLightness;
  function neonizeColor(hex) {
    const hsl = {};
    new THREE.Color(hex).getHSL(hsl);
    if (hsl.s < NEON_MIN_SOURCE_SATURATION || hsl.l < NEON_MIN_SOURCE_LIGHTNESS) return hex;
    const l = clamp(hsl.l, NEON_MIN_LIGHTNESS, NEON_MAX_LIGHTNESS);
    return new THREE.Color().setHSL(hsl.h, NEON_SATURATION, l).getHex();
  }

  // A resource-color arc segment (normal fill or an affliction's claimed
  // segment) rendered as two stacked layers: the crisp, fully-saturated
  // fill itself, plus a wider additive halo bled outward past its own
  // edges for a spreading glow. No brightened "hot core" on top anymore —
  // that additive layer clipped individual channels toward 1.0 unevenly
  // (whichever channel was already high clipped first), which reads as the
  // color washing out toward white rather than getting more vivid. Pushing
  // the fill itself to full saturation (see neonizeColor) up front, and
  // letting the halo spread that same saturated hue outward instead of
  // brightening it, is what actually reads as neon without any white in it.
  const GLOW_HALO_PAD_FRAC = ringConfig.neon.glowHaloPadFraction;
  const GLOW_HALO_OPACITY_MUL = ringConfig.neon.glowHaloOpacityMultiplier;
  function addGlowArc(group, innerRadius, outerRadius, startDeg, endDeg, color, opacity, yOffset, segments = 32, renderOrderOffset = yOffset) {
    const target = group.userData.hobunjiArcPlan ? group : new THREE.Group(); // The CPU fallback retains the existing halo/fill mesh hierarchy.
    const width = outerRadius - innerRadius;
    const pad = width * GLOW_HALO_PAD_FRAC;
    const neon = neonizeColor(color);
    addArc(target, innerRadius - pad, outerRadius + pad, startDeg, endDeg, neon, opacity * GLOW_HALO_OPACITY_MUL, yOffset - 0.0006, segments, true, renderOrderOffset - 0.0006);
    addArc(target, innerRadius, outerRadius, startDeg, endDeg, neon, opacity, yOffset, segments, false, renderOrderOffset);
    if(target!==group)group.add(target);
  }

  const DASH_COUNT = 9; // Used by both Exhaustion and the Health-risk overlay.
  let outlineMeshesAvoided = 0, idleHudSkips = 0; // Observe reduced draw submissions and untouched full-resource actors.
  let dashedArcsBuilt = 0; // Pixel Probe counts one batch per constructed dashed arc.

  function addDashedArc(group, innerRadius, outerRadius, startDeg, endDeg, color, opacity, yOffset) {
    const vertices = []; // Holds all dash positions at their authored individual elevations.
    const indices = []; // Holds nine disconnected sets of triangles in one draw.
    const span = endDeg - startDeg;
    for (let i = 0; i < DASH_COUNT; i++) {
      const dashStart = startDeg + span * (i / DASH_COUNT);
      const dashEnd = startDeg + span * ((i + .48) / DASH_COUNT);
      if(group.userData.hobunjiArcPlan) addArc(group,innerRadius,outerRadius,dashStart,dashEnd,color,opacity,yOffset+i*.0008,5,false,yOffset);
      else appendFlatArc(vertices, indices, innerRadius, outerRadius, dashStart, dashEnd, yOffset + i * .0008, 5);
    }
    dashedArcsBuilt++;
    if(!group.userData.hobunjiArcPlan) group.add(makeArcMeshFromBuffers(vertices, indices, color, opacity, false, yOffset));
  }

  // Subtracts every range in `claimed` from every range in `ranges`,
  // splitting a range into two pieces if a claim falls in its middle.
  // Ranges are plain {start,end} point values (not fractions/angles).
  function subtractRanges(ranges, claimed) {
    let result = ranges;
    for (const c of claimed) {
      const next = [];
      for (const r of result) {
        if (c.end <= r.start || c.start >= r.end) { next.push(r); continue; }
        if (c.start > r.start) next.push({ start: r.start, end: Math.min(c.start, r.end) });
        if (c.end < r.end) next.push({ start: Math.max(c.end, r.start), end: r.end });
      }
      result = next.filter(p => p.end - p.start > 0.001);
    }
    return result;
  }

  // health/stamina/footing max+current field lookup for buildGroundResourceArc.
  function resourceFields(entity, resourceKey) {
    if (resourceKey === "health") return { max: entity.maxHealth, current: entity.health };
    if (resourceKey === "footing") return { max: entity.maxFooting, current: entity.footing };
    return { max: entity.maxStamina, current: entity.stamina };
  }

  let afflictionCatalog = null, afflictionGroups = null, allAfflictionIds = null; // Shared immutable definition order, rebuilt only if the resource registry is replaced.
  function afflictionIds(resourceKey) {
    const catalog = window.ResourceSystem.AFFLICTIONS;
    if (afflictionCatalog !== catalog) {
      afflictionCatalog = catalog;
      afflictionGroups = { health: [], stamina: [], footing: [] };
      allAfflictionIds = Object.keys(catalog);
      for (const id of allAfflictionIds) afflictionGroups[catalog[id].resource]?.push(id);
      for (const ids of Object.values(afflictionGroups)) ids.sort((a,b)=>catalog[b].priority-catalog[a].priority);
    }
    return resourceKey ? (afflictionGroups[resourceKey] || []) : allAfflictionIds;
  }

  function buildGroundResourceArc(entity, spec, radius, previous = null) {
    const RS = window.ResourceSystem;
    const group = previous || new THREE.Group();
    if(supportsParametricArcs()) group.userData.hobunjiArcPlan = []; // Collect small continuous arc ranges before updating retained draws.
    const { max, current } = resourceFields(entity, spec.resourceKey);
    const displayFraction = RS.getRingFillFraction(entity, spec.resourceKey);
    const effectiveMax = RS.getEffectiveMax(entity, spec.resourceKey);
    const capFraction = max ? clamp(effectiveMax / max, 0, 1) : 0;
    const inner = radius * spec.innerMul, outer = radius * spec.outerMul;
    const isExhaustedStamina = spec.resourceKey === "stamina" && entity.exhaustion.active;

    // Background track spans the full arc regardless of fill — the black
    // rim/cut outlines added at the end read against this even where the
    // resource is empty.
    addArc(group, inner, outer, spec.start, spec.end, 0xffffff, .11, spec.y, 36);

    const boundaryPoints = new Set([0, max]);

    if (isExhaustedStamina) {
      if (displayFraction > 0) {
        const fillEnd = spec.start + (spec.end - spec.start) * displayFraction;
        addGlowArc(group, inner + radius * .02, outer - radius * .02, spec.start, fillEnd, spec.color, .95, spec.y + RESOURCE_FILL_Y_OFFSET, 34);
        boundaryPoints.add(displayFraction * max);
      }
      addDashedArc(group, inner + radius * .04, outer - radius * .04, spec.start, spec.end, 0xffffff, .34, spec.y + .009);
    } else {
      // Precedence-clipped affliction segments: the most dire (highest
      // priority) affliction claims its full point range first; any less
      // dire affliction that would otherwise share those same points has
      // them cut away from its own range instead (see subtractRanges) —
      // this only actually changes anything once two afflictions' ranges
      // overlap (e.g. Health fully claimed by non-fatal effects with more
      // piled on top), which is exactly when precedence needs to apply.
      // Each surviving segment is its own solid color, not a tint over the
      // base fill.
      const claimed = [];
      const afflictionSegments = [];
      for (const id of afflictionIds(spec.resourceKey)) {
        if (!(RS.getAffliction(entity,id)>0)) continue; // Pre-sorted catalog, no per-rebuild filter/sort arrays.
        const box = RS.getSegmentBox(entity, spec.resourceKey, id);
        if (box.widthPoints <= 0 || !max) continue;
        const raw = { start: clamp(box.leftPoints, 0, max), end: clamp(box.leftPoints + box.widthPoints, 0, max) };
        if (raw.end <= raw.start) continue;
        for (const piece of subtractRanges([raw], claimed)) {
          afflictionSegments.push({ ...piece, id });
          claimed.push(piece);
        }
      }

      // Normal-color fill: whatever of [0, current] isn't claimed above.
      const normalPieces = max ? subtractRanges([{ start: 0, end: clamp(current, 0, max) }], claimed) : [];
      for (const p of normalPieces) {
        const sf = p.start / max, ef = p.end / max;
        addGlowArc(group, inner + radius * .02, outer - radius * .02, spec.start + (spec.end - spec.start) * sf, spec.start + (spec.end - spec.start) * ef, spec.color, .95, spec.y + RESOURCE_FILL_Y_OFFSET, 34);
        boundaryPoints.add(p.start); boundaryPoints.add(p.end);
      }

      for (const seg of afflictionSegments) {
        const def = RS.AFFLICTIONS[seg.id];
        const color = AFFLICTION_COLORS[seg.id] ?? 0xffffff;
        const sf = seg.start / max, ef = seg.end / max;
        // Preserve affliction priority in draw order while keeping every
        // colored segment on the same physical plane as the normal fill.
        const fillRenderOrder = spec.y + .006 + def.priority * .00001;
        addGlowArc(group, inner + radius * .02, outer - radius * .02, spec.start + (spec.end - spec.start) * sf, spec.start + (spec.end - spec.start) * ef, color, .95, spec.y + RESOURCE_FILL_Y_OFFSET, 24, fillRenderOrder);
        boundaryPoints.add(seg.start); boundaryPoints.add(seg.end);
      }

      if (effectiveMax < max) {
        const capAngle = spec.start + (spec.end - spec.start) * capFraction;
        addArc(group, inner - radius * .025, outer + radius * .025, capAngle - 1.7, capAngle + 1.7, 0xffffff, .9, spec.y + .014, 6);
      }
    }

    addSegmentOutlines(group, spec, radius, max, boundaryPoints);

    if (spec.resourceKey === "health") addHealthRiskGroundArc(group, entity, spec, radius);
    // Tags this resource's whole arc group (fills + outlines together) so
    // updateAfflictionPulses/applyAfflictionPulseTransform below can find it
    // again on later frames without needing a rebuild.
    group.userData.resourceKey = spec.resourceKey;
    finishParametricArcs(group);
    return group;
  }

  // ── Affliction "just added" pulse/shake feedback ──────────────────────
  // Whenever a resource's total afflicted points go up (a fresh application
  // — bleed ticking down, recovery, etc. don't count since those only ever
  // decrease it), that resource's whole arc group gets a brief scale pulse
  // + position jitter so a landed affliction reads as an event instead of
  // its color just silently appearing next frame.
  const AFFLICTION_PULSE_DURATION_S = ringConfig.afflictionPulse.durationSeconds;
  const AFFLICTION_PULSE_SCALE = ringConfig.afflictionPulse.scale;
  const AFFLICTION_SHAKE_UNITS = ringConfig.afflictionPulse.shakeUnits;

  function afflictionTotalFor(entity, resourceKey) {
    const RS = window.ResourceSystem;
    let total = 0;
    for (const id of afflictionIds(resourceKey)) total += RS.getAffliction(entity,id);
    return total;
  }

  // Compares this frame's affliction totals against last frame's to decide
  // whether to (re)start a pulse — called every updateRingHud, independent
  // of whether the ring's geometry itself needed rebuilding this frame.
  function updateAfflictionPulses(entity, nowMs) {
    if (!entity._afflictionPulsePrev) entity._afflictionPulsePrev = { health: 0, stamina: 0 };
    if (!entity._afflictionPulseUntil) entity._afflictionPulseUntil = { health: 0, stamina: 0 };
    for (const key of ["health", "stamina"]) {
      const total = afflictionTotalFor(entity, key);
      if (total > entity._afflictionPulsePrev[key] + 0.05) {
        entity._afflictionPulseUntil[key] = nowMs + AFFLICTION_PULSE_DURATION_S * 1000;
      }
      entity._afflictionPulsePrev[key] = total;
    }
  }

  // Applies the current pulse transform to whichever child groups are
  // tagged with a resourceKey — runs every frame (not just on rebuild) so
  // the animation keeps playing across frames where nothing else changed.
  function applyAfflictionPulseTransform(hudGroup, entity, nowMs) {
    // The rotated resource wrapper is the first child, before the optional
    // target halo. Only its immediate resource groups can receive a pulse.
    const resourceGroups = hudGroup.children[0].children; // Excludes all arc meshes, dash geometry and target-lock rings.
    for (const child of resourceGroups) {
      const key = child.userData.resourceKey;
      const until = entity._afflictionPulseUntil?.[key] || 0;
      const remaining = (until - nowMs) / 1000;
      if (remaining > 0) {
        const t = 1 - remaining / AFFLICTION_PULSE_DURATION_S; // 0 -> 1 across the pulse
        const falloff = 1 - t;
        child.scale.setScalar(1 + AFFLICTION_PULSE_SCALE * falloff * Math.sin(t * Math.PI * 5));
        const phase = key === "health" ? 0 : Math.PI * 0.5;
        child.position.x = Math.sin(nowMs / 1000 * 42 + phase) * AFFLICTION_SHAKE_UNITS * falloff;
        child.position.z = Math.cos(nowMs / 1000 * 55 + phase) * AFFLICTION_SHAKE_UNITS * falloff;
      } else if (child.scale.x !== 1 || child.position.x !== 0 || child.position.z !== 0) {
        child.scale.setScalar(1);
        child.position.x = 0;
        child.position.z = 0;
      }
    }
  }

  // Black outline around the whole ring's rim (inner+outer edge, spanning
  // the full arc even across empty/unfilled space) plus a radial line at
  // every boundary between two differently-colored segments — including the
  // current-resource edge (current/max and 0 are always in boundaryPoints,
  // see buildGroundResourceArc) and every affliction-to-affliction or
  // affliction-to-normal seam — so the whole bar reads as cleanly divided,
  // thickly bordered pieces rather than blended color. Both thicknesses
  // deliberately run heavy (2.5x/2.4x the original) so the border stays
  // legible against the neon glow fill (see makeGlowArcMesh) instead of
  // getting lost in its bloom.
  function addSegmentOutlines(group, spec, radius, max, boundaryPoints) {
    const inner = radius * spec.innerMul, outer = radius * spec.outerMul;
    const rim = radius * .05;
    const outlineY = spec.y + RESOURCE_FILL_Y_OFFSET;
    // Preserve the old high outline draw priority without physically lifting
    // the border away from the fill and creating a perspective-space offset.
    const outlineRenderOrder = spec.y + .05;
    // The colored fill itself is inset from inner/outer by radius*.02 (see
    // buildGroundResourceArc's "inner + radius*.02"/"outer - radius*.02") —
    // stopping the rim exactly at inner/outer left that inset strip as a
    // bare, untouched sliver of background between the black border and
    // where the color actually starts. Overlapping the rim past inner/outer
    // by a bit more than that inset closes the gap with real paint instead
    // of relying on the glow halo to visually paper over it.
    const fillOverlap = radius * .03;
    if(group.userData.hobunjiArcPlan){
      addArc(group,inner-rim,inner+fillOverlap,spec.start,spec.end,OUTLINE_COLOR,.95,outlineY,36,false,outlineRenderOrder);
      addArc(group,outer-fillOverlap,outer+rim,spec.start,spec.end,OUTLINE_COLOR,.95,outlineY,36,false,outlineRenderOrder);
      for(const pt of boundaryPoints){
        const angle=spec.start+(spec.end-spec.start)*(max?clamp(pt/max,0,1):0);
        addArc(group,inner-rim,outer+rim,angle-2.6,angle+2.6,OUTLINE_COLOR,.95,outlineY,4,false,outlineRenderOrder+.002);
      }
      outlineMeshesAvoided+=Math.max(1,boundaryPoints.size);
      return;
    }
    const rimKey = ["rim",inner,outer,rim,fillOverlap,spec.start,spec.end,outlineY].join("|");
    const rimGeo = acquireArcGeometry(rimKey,()=>{
      const vertices=[],indices=[];
      appendFlatArc(vertices,indices,inner-rim,inner+fillOverlap,spec.start,spec.end,outlineY,36);
      appendFlatArc(vertices,indices,outer-fillOverlap,outer+rim,spec.start,spec.end,outlineY,36);
      return makeArcGeometry(vertices,indices);
    });
    group.add(makeArcMeshFromBuffers(null,null,OUTLINE_COLOR,.95,false,outlineRenderOrder,rimGeo));
    const halfWidthDeg=2.6;
    const angles=Array.from(boundaryPoints,pt=>spec.start+(spec.end-spec.start)*(max?clamp(pt/max,0,1):0));
    if (angles.length) {
      const seamKey=["seams",inner,outer,rim,outlineY,...angles].join("|");
      const seamGeo=acquireArcGeometry(seamKey,()=>{
        const vertices=[],indices=[];
        for(const angle of angles)appendFlatArc(vertices,indices,inner-rim,outer+rim,angle-halfWidthDeg,angle+halfWidthDeg,outlineY,4);
        return makeArcGeometry(vertices,indices);
      });
      group.add(makeArcMeshFromBuffers(null,null,OUTLINE_COLOR,.95,false,outlineRenderOrder+.002,seamGeo));
    }
    outlineMeshesAvoided += Math.max(1,angles.length); // Two rim draws + N cuts become one rim and one cut batch.
  }

  function addHealthRiskGroundArc(group, entity, spec, radius) {
    const RS = window.ResourceSystem;
    const directRisk = Math.min(entity.health, RS.getAffliction(entity, "woundedStamina") + RS.getAffliction(entity, "infectedStamina"));
    if (directRisk <= 0 || !entity.maxHealth) return;

    const inner = radius * spec.innerMul, outer = radius * spec.outerMul;
    const currentFraction = clamp(entity.health / entity.maxHealth, 0, 1);
    const riskFraction = clamp(directRisk / entity.maxHealth, 0, 1);
    const startFraction = clamp(currentFraction - riskFraction, 0, 1);
    const startAngle = spec.start + (spec.end - spec.start) * startFraction;
    const endAngle = spec.start + (spec.end - spec.start) * currentFraction;
    addDashedArc(group, inner + radius * .08, outer - radius * .08, startAngle, endAngle, 0xff9b2f, .96, spec.y + .03);
  }

  // Geometry keys are intentionally resource-specific. In a crowded fight,
  // Stamina is spent and regenerated much more often than Health or Footing.
  // Their unchanged mesh trees, material programs and target halo should survive.
  let resourceArcRebuilds = 0; // Read by debugSnapshot to measure actual arc geometry churn.
  let resourceArcReuses = 0; // Read by debugSnapshot to measure reuse after unrelated resource changes.
  let targetHaloRebuilds = 0; // Read by debugSnapshot to measure target-halo allocations.
  let capacityChecks = 0; // Debug snapshot shows how many low-frequency stat-provider checks ran.
  let capacityInvalidations = 0; // Debug snapshot shows detected live capacity changes without a resource event.
  let capacityPollSequence = 0; // Spreads new fighters' scheduled follow-up checks over separate frames instead of creating a recurring crowd-wide spike.

  function resourceArcSignature(entity, resourceKey, radius) {
    const q = value => Math.round(Number(value) || 0);
    const { max, current } = resourceFields(entity, resourceKey);
    const afflictionParts = []; // Captures only status segments belonging to this resource.
    const RS = window.ResourceSystem;
    for (const id of afflictionIds(resourceKey)) afflictionParts.push(id + ":" + q(RS.getAffliction(entity,id)));
    // The orange Health-risk dashes depend on *Stamina* afflictions as well.
    const healthRisk = resourceKey === "health"
      ? q(RS.getAffliction(entity, "woundedStamina")) + ":" + q(RS.getAffliction(entity, "infectedStamina")) : "";
    const exhaustion = resourceKey === "stamina"
      ? (entity.exhaustion.active ? "1:" + q(entity.exhaustion.blackStamina) : "0") : "";
    const effectiveMax = RS.getEffectiveMax(entity, resourceKey); // Stat modifiers can change a rendered capacity mark while the raw maximum stays fixed.
    return [q(current), max, effectiveMax, radius, afflictionParts.join(","), healthRisk, exhaustion].join("|");
  }

  function buildGroundRingForFighter(entity, radius, previous = null) {
    const group = previous || new THREE.Group();
    // Keep the same rotated, directly parented resource groups so pulses and
    // ground projection apply to the identical mesh topology as before.
    group.rotation.y = Math.PI / 2;
    const keys = group.userData.hobunjiArcSignatures || (group.userData.hobunjiArcSignatures = {});
    const specs = [
      { resourceKey: "health", ...HEALTH_ARC, color: HEALTH_COLOR, innerMul: .74, outerMul: .92, y: .018 },
      { resourceKey: "stamina", ...STAMINA_ARC, color: entity.exhaustion.active ? EXHAUSTED_COLOR : STAMINA_COLOR, innerMul: .74, outerMul: .92, y: .02 },
      { resourceKey: "footing", ...FOOTING_ARC, color: FOOTING_COLOR, innerMul: .74, outerMul: .92, y: .022 },
    ]; // Preserves the original Health -> Stamina -> Footing draw ordering.
    let orderChanged = false; // Sort the direct children only when an arc was inserted or removed.
    for (const spec of specs) {
      const id = spec.resourceKey;
      const active = (id !== "footing" || Number.isFinite(entity.maxFooting)) && !isResourceHomeostatic(entity, id);
      const current = group.children.find(child => child.userData.resourceKey === id);
      const signature = active ? resourceArcSignature(entity, id, radius) : "";
      if (active && current && keys[id] === signature) {
        resourceArcReuses++;
        continue;
      }
      keys[id] = signature;
      if (active && current?.userData.hobunjiArcBatches && supportsParametricArcs()) {
        buildGroundResourceArc(entity,spec,radius,current); // Preserve scene nodes, static topology and shader programs as the values change.
        resourceArcRebuilds++;
        continue;
      }
      if (current) {
        group.remove(current);
        disposeObject(current);
        orderChanged = true;
      }
      if (!active) continue;
      group.add(buildGroundResourceArc(entity, spec, radius));
      resourceArcRebuilds++;
      orderChanged = true;
    }
    if (orderChanged) {
      const order = { health: 0, stamina: 1, footing: 2 }; // Keeps equivalent translucent draw order after partial replacements.
      group.children.sort((a, b) => order[a.userData.resourceKey] - order[b.userData.resourceKey]);
    }
    return group;
  }

  // Auto-target lock indicator (see game.js's findAutoTarget/swapAutoTarget)
  // — two full red rings sitting just outside the resource ring's own
  // footprint (outerMul .92): a slightly larger one, and a smaller one a
  // bit inside it, both beneath (a lower y than) the resource rings so they
  // read as a halo the resource ring sits on top of. Rotationally
  // symmetric, so the group.rotation.y = Math.PI/2 on the resource ring
  // above doesn't matter for these.
  const TARGET_RING_COLOR = parseCssColor(ringConfig.colors.target, 0);
  function buildTargetIndicatorRings(radius) {
    const group = new THREE.Group();
    const y = .008;
    group.add(makeArcMesh(radius * 1.04, radius * 1.10, 0, 360, TARGET_RING_COLOR, .9, y, 48));
    group.add(makeArcMesh(radius * .96, radius * 1.00, 0, 360, TARGET_RING_COLOR, .9, y + .002, 48));
    return group;
  }

  // Each resource independently disappears at its own homeostasis. A Health
  // affliction must not reveal full Stamina/Footing, and vice versa.
  function isResourceHomeostatic(entity, resourceKey) {
    if (resourceKey === "stamina" && entity.exhaustion.active) return false;
    const { max, current } = resourceFields(entity, resourceKey);
    if (current < max) return false;
    const RS = window.ResourceSystem;
    for (const id of afflictionIds(resourceKey)) if (RS.getAffliction(entity,id)>0) return false;
    return true;
  }

  function isHomeostatic(entity) {
    if (!isResourceHomeostatic(entity, "health")) return false;
    if (!isResourceHomeostatic(entity, "stamina")) return false;
    return !Number.isFinite(entity.maxFooting) || isResourceHomeostatic(entity, "footing");
  }

  function clearGroup(group) {
    while (group.children.length) disposeObject(group.children.pop());
  }

  function disposeObject(object) {
    if (object.children) while (object.children.length) disposeObject(object.children.pop());
    if (object.geometry) releaseArcGeometry(object.geometry);
    if (object.material) {
      const release = m => { if (m && !sharedArcMaterialSet.has(m)) m.dispose?.(); };
      if (Array.isArray(object.material)) object.material.forEach(release);
      else release(object.material);
    }
  }

  // Change-detection key so the (fairly expensive, geometry-rebuilding)
  // ring only regenerates when Health/Stamina/afflictions/exhaustion
  // actually changed, not every single frame. Quantized to whole-point
  // steps rather than keyed on the raw floats -- Health/Stamina drift
  // continuously every single frame from ordinary passive regen (see
  // resource-system.js) even with nothing happening in combat, so keying on
  // the exact float defeated this guard's entire purpose: the ring rebuilt
  // its geometry from scratch on virtually every frame for any creature not
  // sitting at a perfectly stable value, which is effectively ALWAYS. That
  // was cheap enough to go unnoticed for one lone creature, but turned into
  // a severe, proximity-scaling slowdown once bandit gangs put several
  // simultaneously-regenerating fighters on screen at once -- confirmed via
  // a live headless profile (a full 9-bandit gang up close was creating
  // hundreds of fresh BufferGeometry objects per second from regen noise
  // alone). A whole-point step is still comfortably under one rendered arc
  // segment's own resolution (36 segments spanning ~100+ degrees, against a
  // typical 16-46 point stamina pool) so it reads as smooth in practice,
  // while cutting passive-regen-driven rebuilds several-fold versus a finer
  // quarter-point step, which still fired almost every frame at typical
  // regen rates. buildGroundResourceArc itself still reads the live,
  // un-rounded values whenever a rebuild actually happens -- only the
  // "should I rebuild at all" decision is quantized.
  function makeHudKey(entity) {
    const q = v => Math.round(v);
    const blackStamina = entity.exhaustion.active ? q(entity.exhaustion.blackStamina) : ""; // The Black-Stamina arc needs only whole-point changes while exhausted.
    let signature = `${q(entity.health)}|${entity.maxHealth}|${q(entity.stamina)}|${entity.maxStamina}|${q(entity.footing ?? 0)}|${entity.maxFooting ?? 0}|${entity.exhaustion.active}|${blackStamina}`;
    // Read the same authority used by the arcs, including immutable afflictions.
    for (const id of afflictionIds()) signature += "|" + q(window.ResourceSystem.getAffliction(entity,id));
    return signature;
  }

  // Equipment and trinket providers read mutable state, so registration-time
  // events alone cannot detect each change. Visible ring HUDs check their
  // effective capacities twice per second, never on every rendered frame.
  const CAPACITY_CHECK_INTERVAL_MS = 500; // Bounds stat-provider calls while still responding to stand-alone equipment changes.
  function capacityChangedSinceLastCheck(entity, nowMs) {
    const nextAt = entity._ringHudNextCapacityCheckAt;
    if (Number.isFinite(nextAt) && nowMs >= nextAt - CAPACITY_CHECK_INTERVAL_MS && nowMs < nextAt) return false;
    const RS = window.ResourceSystem;
    const capacityKey = [RS.getEffectiveMax(entity, "health"),
      RS.getEffectiveMax(entity, "stamina"),
      RS.getEffectiveMax(entity, "footing")].join("|"); // Samples the live existing equipment, perks and temporary-stat providers.
    const changed = entity._ringHudCapacityKey !== undefined && entity._ringHudCapacityKey !== capacityKey;
    const firstCheck = entity._ringHudCapacityKey === undefined; // The first sample establishes the comparison baseline for this fighter.
    entity._ringHudCapacityKey = capacityKey;
    const staggerMs = firstCheck ? (capacityPollSequence++ % 10) * (CAPACITY_CHECK_INTERVAL_MS / 10) : 0; // Distributes simultaneous spawns across ten update slots.
    entity._ringHudNextCapacityCheckAt = nowMs + CAPACITY_CHECK_INTERVAL_MS - staggerMs;
    capacityChecks++;
    if (changed) capacityInvalidations++;
    return changed;
  }

  // Creates (once) and updates the ring group parented directly on `scene`
  // — call every frame from the entity's own mesh-sync function, then
  // position the returned group at the entity's ground point yourself
  // (same as this game's existing groundShadow.position.set(...) calls).
  // opts.isTarget: true while this entity is the player's current weapon
  // auto-target (see game.js's findAutoTarget) — draws the red target-lock
  // rings independently of the resource arcs. Full, unafflicted resources
  // stay hidden even when the target indicator itself is visible.
  function updateRingHud(entity, scene, radius = .6, opts = {}) {
    if (!entity) return null;
    if (entity.stableRole === 'shoulderPet' || entity === window.Combat?.deps?.player) {
      disposeRingHud(entity); // Retire a stale HUD before doing any pulse, capacity, mesh or scene work.
      return null;
    }
    const isTarget = !!opts.isTarget;
    // Full, unselected actors do not own even an invisible scene node.
    if (!isTarget && isHomeostatic(entity)) {
      if (entity._ringHud) disposeRingHud(entity);
      if (entity._afflictionPulsePrev) entity._afflictionPulsePrev.health = entity._afflictionPulsePrev.stamina = 0;
      if (entity._afflictionPulseUntil) entity._afflictionPulseUntil.health = entity._afflictionPulseUntil.stamina = 0;
      idleHudSkips++;
      return null;
    }
    const nowMs = performance.now();
    updateAfflictionPulses(entity, nowMs);
    if (!entity._ringHud) {
      entity._ringHud = new THREE.Group();
      entity._ringHud.name = "resource_ring_hud";
      entity._ringHudKey = "";
      scene.add(entity._ringHud);
    } else if (entity._ringHud.parent !== scene) {
      // Creature swapped areas/scenes (see spawnCreatureEntity/despawnCreature) —
      // reparent instead of leaking a ring into the old scene.
      entity._ringHud.parent?.remove(entity._ringHud);
      scene.add(entity._ringHud);
    }

    entity._ringHud.visible = true;
    const capacityChanged = capacityChangedSinceLastCheck(entity, nowMs); // Stand-alone equipment changes invalidate only visible ring arcs, not the whole scene.
    const key = makeHudKey(entity) + "|" + radius + "|" + isTarget;
    if (key !== entity._ringHudKey || capacityChanged) {
      entity._ringHudKey = key;
      const previousResourceGroup = entity._ringHud.children[0];
      if (previousResourceGroup) buildGroundRingForFighter(entity, radius, previousResourceGroup);
      else entity._ringHud.add(buildGroundRingForFighter(entity, radius));

      // Target rings have no dependency on Health/Stamina changes: preserve
      // them until the selected target or the world's radius actually changes.
      const halo = entity._ringHud.children[1];
      if (!isTarget || (halo && halo.userData.hobunjiTargetRadius !== radius)) {
        if (halo) {
          entity._ringHud.remove(halo);
          disposeObject(halo);
        }
      }
      if (isTarget && !entity._ringHud.children[1]) {
        const nextHalo = buildTargetIndicatorRings(radius);
        nextHalo.userData.hobunjiTargetRadius = radius;
        entity._ringHud.add(nextHalo);
        targetHaloRebuilds++;
      }
    }
    applyAfflictionPulseTransform(entity._ringHud, entity, nowMs);
    return entity._ringHud;
  }

  function disposeRingHud(entity) {
    if (!entity._ringHud) return;
    entity._ringHud.parent?.remove(entity._ringHud);
    clearGroup(entity._ringHud);
    entity._ringHud = null;
    entity._ringHudKey = "";
    delete entity._ringHudCapacityKey;
    delete entity._ringHudNextCapacityCheckAt;
  }

  window.ResourceRings = {
    updateRingHud,
    disposeRingHud,
    debugSnapshot: () => ({ gpuArcBatchesCreated, gpuArcBatchesReused, gpuArcRecordWrites, gpuArcVertexWritesAvoided, outlineMeshesAvoided, idleHudSkips, sharedGeometryHits, liveSharedGeometries: liveArcGeometry.size, dashedArcsBuilt, dashMeshesAvoided: dashedArcsBuilt * (DASH_COUNT - 1), resourceArcRebuilds, resourceArcReuses, targetHaloRebuilds, capacityChecks, capacityInvalidations }),
    parseCssColor,
    // Exposed so other visual systems (game.js's weapon ghost-trail) can
    // reuse the exact same per-affliction color the resource bars themselves
    // use, instead of keeping a second copy of this mapping in sync by hand.
    AFFLICTION_COLORS,
    // Exposed so other affliction-colored effects (game.js's lunge trail and
    // weapon cone trail) get the same vivid-not-white neon treatment as the
    // resource rings instead of using AFFLICTION_COLORS' raw, often-muddy
    // source tone directly.
    neonizeColor,
    isResourceHomeostatic,
  };
})();
