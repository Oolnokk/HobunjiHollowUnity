(() => {
  'use strict';

  // Rain and Western Slope blizzard share the same plane pool and placement/update logic.
  let deps = null;
  let group = null;
  let rainSourceTexture = null;
  let sleetSourceTexture = null; // One lazily generated shared ice-pellet/streak texture.
  const blizzardSourceTextures = []; // One texture per depth family, created only when snow uses it.
  let attachedScene = null;
  const layers = [];
  const rowAssignments = []; // Reused row descriptors populated during updateRowLayers, avoiding per-frame temporary arrays and Sets.
  let rowAssignmentCount = 0; // Number of populated descriptors in the current update; consumed by assignRowLayers and rendering.
  let rowAssignmentStamp = 0; // Marks claimed pooled layers without allocating a per-frame Set.
  let rowLayout = null; // Cached row identities and mesh assignments for the current lattice interval.
  let rowAssignmentPasses = 0; // Counts pool searches in the existing weather diagnostic.
  let rowReassignments = 0; // Exposed in getDebugState to diagnose row churn while walking.
  let activeContentKind = 'rain'; // Keeps layer-content changes event-driven instead of visiting every plane each frame.
  let wasPrecipitating = false; // Avoids resetting all pooled layers on every dry/interior frame.
  let sharedPlaneGeometry = null; // One immutable unit quad shared by rain and blizzard planes.
  let cameraForward = null; // Reused by update() to avoid per-frame allocation.
  let cameraEuler = null; // Supplies independently-toggleable camera X/Y/Z rotation.
  let rowTravelCoordinate = 0; // Player travel projected onto the current precipitation-row axis; preserves walking-through-row parallax while yaw rotates around the player.
  let rowLastPlayerX = null;
  let rowLastPlayerZ = null;
  let initCount = 0; // Exposed in getDebugState() to catch accidental precipitation reinitialization during store/interior transitions.

  const RAW_SPRITE_LEAN_DEG = -30; // Native procedural streak lean before correction.
  const SPRITE_PRE_ROTATION_DEG = 30; // Corrects the native sprite so neutral rain points down.
  const WESTERN_SLOPE_ID = 'map_western_slope'; // Western Slope swaps snow content into the ordinary rain planes.
  const BLIZZARD_AUDIO_RAIN_STRENGTH = 3; // Full storm-strength exterior wind, matching the rain mix's maximum weather intensity.

  const CAMERA_CONFIG = [
    { distance: 4.5, repeatX: 6.0, repeatY: 5.0, speed: 1.08, opacity: 0.20 },
    { distance: 8.0, repeatX: 9.0, repeatY: 6.8, speed: 0.78, opacity: 0.15 },
    { distance: 12.5, repeatX: 12.0, repeatY: 9.0, speed: 0.55, opacity: 0.10 },
  ];

  const BLIZZARD_PRESET = Object.freeze({
    density: 2000,
    windDirection: 250,
    windSpeed: 850,
    gravity: 70,
    gusts: 0,
    streakChance: 1,
    textureWidth: 640,
    textureHeight: 360,
    seed: 1592594996,
  }); // Matches the accepted prototype settings; only the plane content differs from rain at runtime.

  const settings = {
    mode: 'rows', // Row Bands is the production default; Arena buttons can compare both modes.
    lockRowZ: true, // Locks each experimental band to a row in the player-centered precipitation frame.
    followScreenX: true, // Slides a row band laterally within its rotated plane to keep it centered in view.
    followCameraY: true, // Slides a row band vertically along the camera's view ray.
    inheritRotationX: false, // Applies camera pitch to each plane.
    inheritRotationY: false, // Camera-sheet mode toggle; row mode always follows camera yaw as one player-centered lattice.
    inheritRotationZ: false, // Applies camera roll to each plane.
    scaleWithCameraDistance: false, // Optional old behavior; off keeps row-band depth visually legible.
    speedMultiplier: 3, // Global precipitation UV speed, exposed in the Testing Arena.
    rowSpacingTiles: 2.5, // Controls distance between precipitation bands along the camera-yaw row axis.
    frontCount: 5, // Number of nearest row bands kept active toward the camera.
    behindCount: 12, // Number of nearest row bands kept active behind the player.
  };

  function clampNumber(value, min, max, fallback) {
    value = Number(value);
    return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
  }

  function mulberry32(seed) {
    return () => {
      seed |= 0;
      seed = seed + 0x6D2B79F5 | 0;
      let value = Math.imul(seed ^ seed >>> 15, 1 | seed);
      value = value + Math.imul(value ^ value >>> 7, 61 | value) ^ value;
      return ((value ^ value >>> 14) >>> 0) / 4294967296;
    };
  }

  function createRainSourceTexture(sleet = false) {
    const THREE = deps.THREE;
    if (!cameraForward) cameraForward = new THREE.Vector3(0, 0, -1);
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    const random = mulberry32(0x484f4255);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = sleet ? '#f0f8ff' : '#d8efff';
    ctx.lineCap = 'round';
    for (let i = 0; i < 74; i++) {
      const x = random() * canvas.width;
      const y = random() * canvas.height;
      const length = sleet ? 2 + random() * 8 : 9 + random() * 27; // Sleet reads as short bright ice pellets rather than long rain streaks.
      const correctedAngle = (RAW_SPRITE_LEAN_DEG + SPRITE_PRE_ROTATION_DEG) * Math.PI / 180;
      ctx.globalAlpha = 0.28 + random() * 0.58;
      ctx.lineWidth = sleet ? 1.15 + random() * 1.5 : 0.65 + random() * 1.15;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.sin(correctedAngle) * length, y + Math.cos(correctedAngle) * length);
      ctx.stroke();
      if (y + Math.cos(correctedAngle) * length > canvas.height) {
        ctx.beginPath();
        ctx.moveTo(x, y - canvas.height);
        ctx.lineTo(x + Math.sin(correctedAngle) * length, y + Math.cos(correctedAngle) * length - canvas.height);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;
    return texture;
  }

  function putSnowPixel(imageData, x, y, alpha) {
    const width = imageData.width;
    const height = imageData.height;
    x = ((x % width) + width) % width;
    y = ((y % height) + height) % height;
    const index = (y * width + x) * 4;
    const a = Math.max(imageData.data[index + 3], alpha);
    imageData.data[index] = 255;
    imageData.data[index + 1] = 255;
    imageData.data[index + 2] = 255;
    imageData.data[index + 3] = a;
  }

  function createBlizzardSourceTexture(layerIndex) {
    const THREE = deps.THREE;
    const width = BLIZZARD_PRESET.textureWidth;
    const height = BLIZZARD_PRESET.textureHeight;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const imageData = ctx.createImageData(width, height);
    const random = mulberry32((BLIZZARD_PRESET.seed + layerIndex * 0x9E3779B9) >>> 0);

    // The first prototype rendered a 640x360 field of tiny, hard white pixels.
    // Split that density across the three authored depth families while keeping
    // every flake one-to-a-few literal pixels with no glow or filtering.
    const layerDensityScale = [0.46, 0.34, 0.20][layerIndex % 3];
    const referenceArea = 1280 * 720;
    const areaScale = (width * height) / referenceArea;
    const count = Math.max(1, Math.round(BLIZZARD_PRESET.density * areaScale * layerDensityScale));
    const windRadians = BLIZZARD_PRESET.windDirection * Math.PI / 180;
    const streakDX = Math.cos(windRadians);
    const streakDY = Math.sin(windRadians);
    const depthLengths = [5, 3, 2];
    const maxLength = depthLengths[layerIndex % depthLengths.length];

    for (let i = 0; i < count; i++) {
      const x = Math.floor(random() * width);
      const y = Math.floor(random() * height);
      const alpha = Math.round(155 + random() * 100);
      const length = 1 + Math.floor(random() * maxLength);
      for (let s = 0; s < length; s++) {
        const px = Math.round(x - streakDX * s);
        const py = Math.round(y - streakDY * s);
        putSnowPixel(imageData, px, py, Math.max(64, alpha - s * 26));
      }
    }

    ctx.putImageData(imageData, 0, 0);
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.minFilter = THREE.NearestFilter;
    texture.magFilter = THREE.NearestFilter;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;
    return texture;
  }

  function bindLayerTextureTransform(THREE, material, transform) {
    // Three r128 derives uvTransform from the shared map. Give each sheet a
    // material uniform so its UVs stay independent without an object draw
    // hook that would keep it in the held-object depth replays.
    material.onBeforeCompile = shader => {
      shader.uniforms.hobunjiPrecipitationUvTransform = { value: transform };
      shader.vertexShader = shader.vertexShader
        .replace('#include <uv_pars_vertex>', THREE.ShaderChunk.uv_pars_vertex
          .replace('uvTransform', 'hobunjiPrecipitationUvTransform'))
        .replace('#include <uv_vertex>', THREE.ShaderChunk.uv_vertex
          .replace('uvTransform', 'hobunjiPrecipitationUvTransform'));
    };
    // WebGPURenderer: the same per-sheet transform on the map lookup (js/node-material-ports.js).
    precipitationTransforms.set(material, transform);
    const ports = window.HobunjiNodePorts;
    ports?.extend(material, 'setupDiffuseColor', 'precipitation-uv', function precipitationUvNode(builder, base) {
      if (this.map) {
        const { materialReference } = THREE.TSL;
        this.colorNode = materialReference('color', 'color').mul(ports.drawnMapSample(null, ({ material: drawn }) => ports.lookup(precipitationTransforms, drawn)));
      }
      return base();
    });
  }
  const precipitationTransforms = new WeakMap(); // Material -> its sheet's uv transform, read per draw by the node port.

  function makeLayer(index) {
    const THREE = deps.THREE;
    const configIndex = index % CAMERA_CONFIG.length; // Selects the same depth family for UV motion and snow artwork.
    const config = CAMERA_CONFIG[configIndex];
    const material = new THREE.MeshBasicMaterial({
      map: rainSourceTexture,
      color: 0xcce8ff,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthTest: true,
      depthWrite: false,
      fog: true,
    });
    const uvTransform = new THREE.Matrix3(); // Keeps this sheet's repeat and scroll independent of the shared artwork.
    uvTransform.setUvTransform(index * 0.173, index * 0.317, config.repeatX, config.repeatY, 0, 0, 0);
    bindLayerTextureTransform(THREE, material, uvTransform);
    const mesh = new THREE.Mesh(sharedPlaneGeometry, material);
    mesh.name = `world_rain_plane_${index + 1}`;
    mesh.frustumCulled = true; // Cull off-camera transparent sheets before they consume fill rate.
    mesh.renderOrder = 900;
    mesh.userData.isBillboard = true;
    mesh.visible = false;
    const layer = { // Retains independent UV phases even though the source textures are shared.
      mesh,
      material,
      uvTransform,
      offsetY: { rain: index * 0.317, blizzard: index * 0.317, sleet: index * 0.317 },
      configIndex,
      contentKind: 'rain',
      config,
      rowKey: null,
      rowCoordinate: null, // Original row identity is side + exact coordinate, including when Testing Arena spacing changes.
      rowSide: null, // Distinguishes forward and behind rows for the row pool.
      assignmentStamp: 0, // Used only by assignRowLayers to mark each claimed mesh.
      currentOpacity: 0,
    };
    group.add(mesh);
    return layer;
  }

  function ensureLayerCount(count) {
    while (layers.length < count) {
      const layer = makeLayer(layers.length);
      if (activeContentKind !== 'rain') setLayerContent(layer, activeContentKind);
      layers.push(layer);
    }
  }

  function setLayerContent(layer, kind) {
    if (layer.contentKind === kind) return;
    const texture = kind === 'blizzard'
      ? (blizzardSourceTextures[layer.configIndex] ??= createBlizzardSourceTexture(layer.configIndex))
      : kind === 'sleet' ? (sleetSourceTexture ??= createRainSourceTexture(true)) : rainSourceTexture; // Reuse one texture per precipitation family.
    layer.material.map = texture;
    layer.material.color.set(kind === 'rain' ? 0xcce8ff : 0xffffff);
    layer.material.needsUpdate = true;
    layer.contentKind = kind;
  }

  function setAllLayerContent(kind) {
    if (activeContentKind === kind) return;
    activeContentKind = kind;
    layers.forEach(layer => setLayerContent(layer, kind));
  }

  function resetRowFrameTracking() {
    rowTravelCoordinate = 0;
    rowLastPlayerX = null;
    rowLastPlayerZ = null;
  }

  function init(injectedDeps) {
    deps = injectedDeps;
    initCount++;
    if (group) {
      // Scene transitions should never rebuild the precipitation pool. Refreshing
      // deps is sufficient and avoids orphaning the old layer meshes if init is
      // accidentally reached again while entering/leaving an interior.
      return;
    }
    const THREE = deps.THREE;
    rainSourceTexture = createRainSourceTexture();
    sharedPlaneGeometry = new THREE.PlaneGeometry(1, 1);
    cameraEuler = new THREE.Euler(0, 0, 0, 'YXZ');
    group = new THREE.Group();
    group.name = 'world_rain_planes';
    group.userData.isBillboard = true;
    ensureLayerCount(3);
    registerMergeScope();
  }

  function advanceTexture(layer, dt, speedMultiplier) {
    // The same UV movement drives both rain and snow; Western Slope only swaps plane content.
    const offsetY = (layer.offsetY[layer.contentKind] + dt * layer.config.speed * speedMultiplier) % 1; // Scroll phase of the active weather on this sheet.
    layer.offsetY[layer.contentKind] = offsetY;
    layer.uvTransform.elements[7] = offsetY; // Matrix3 stores the V translation in column 3, row 2.
  }

  function applyPlaneRotation(mesh, yawOverride = null) {
    mesh.rotation.set(
      settings.inheritRotationX ? cameraEuler.x : 0,
      Number.isFinite(yawOverride) ? yawOverride : (settings.inheritRotationY ? cameraEuler.y : 0),
      settings.inheritRotationZ ? cameraEuler.z : 0,
      'YXZ',
    );
  }

  function updateCameraLayers(dt, context) {
    rowLayout = null;
    layers.forEach((layer, index) => {
      if (index >= 3) { layer.mesh.visible = false; return; }
      const { mesh, material, config } = layer;
      const viewHeight = 2 * config.distance * context.halfFovTan;
      mesh.position.set(
        context.camera.position.x + cameraForward.x * config.distance,
        context.camera.position.y + cameraForward.y * config.distance,
        context.camera.position.z + cameraForward.z * config.distance,
      );
      applyPlaneRotation(mesh);
      mesh.scale.set(viewHeight * context.aspect * 1.8, viewHeight * 1.8, 1);
      mesh.renderOrder = 900 + (2 - index);
      material.opacity = config.opacity * context.opacityMultiplier;
      layer.currentOpacity = material.opacity;
      layer.rowKey = null;
      layer.rowCoordinate = null;
      layer.rowSide = null;
      mesh.visible = true;
      advanceTexture(layer, dt, context.speedMultiplier * settings.speedMultiplier);
    });
  }

  function updateRowAssignments(playerRowCoordinate) {
    const { rowSpacingTiles: spacing, frontCount, behindCount } = settings; // Settings that determine row identities.
    const gridPosition = playerRowCoordinate / spacing; // Continuous player position on the row lattice.
    const firstFront = Math.floor(gridPosition) + 1; // Nearest strictly forward band.
    const firstBehind = Math.ceil(gridPosition) - 1; // Nearest strictly rear band.
    if (rowLayout?.spacing === spacing && rowLayout.frontCount === frontCount
        && rowLayout.behindCount === behindCount && rowLayout.firstFront === firstFront
        && rowLayout.firstBehind === firstBehind) return;

    rowLayout = { spacing, frontCount, behindCount, firstFront, firstBehind };
    rowAssignmentCount = 0;
    for (let sideIndex = 0; sideIndex < 2; sideIndex++) {
      const front = sideIndex === 0; // Forward and rear rows have separate identities and fade limits.
      const sign = front ? 1 : -1;
      const count = front ? frontCount : behindCount;
      const side = front ? 'front' : 'behind';
      const firstIndex = front ? firstFront : firstBehind;
      const maxDistance = Math.max(spacing, spacing * count);
      for (let i = 0; i < count; i++) {
        const rowCoordinate = (firstIndex + sign * i) * spacing;
        let assignment = rowAssignments[rowAssignmentCount];
        if (!assignment) {
          assignment = { rowCoordinate: 0, side: null, maxDistance: 0, layer: null };
          rowAssignments.push(assignment);
        }
        assignment.rowCoordinate = rowCoordinate;
        assignment.side = side;
        assignment.maxDistance = maxDistance;
        assignment.layer = null;
        rowAssignmentCount++;
      }
    }
    assignRowLayers(rowAssignmentCount);
  }

  function assignRowLayers(count) {
    rowAssignmentPasses++;
    const stamp = ++rowAssignmentStamp; // Current-update claim marker; no Set or array expansion is needed.
    // First claim all existing matching rows before recycling any spare layer.
    for (let i = 0; i < count; i++) {
      const assignment = rowAssignments[i];
      for (let j = 0; j < layers.length; j++) {
        const candidate = layers[j];
        if (candidate.assignmentStamp === stamp
            || candidate.rowCoordinate !== assignment.rowCoordinate
            || candidate.rowSide !== assignment.side) continue;
        candidate.assignmentStamp = stamp;
        assignment.layer = candidate;
        break;
      }
    }
    let nextUnused = 0; // Advances through the unused pool once when bands enter the visible row window.
    for (let i = 0; i < count; i++) {
      const assignment = rowAssignments[i];
      if (assignment.layer) continue;
      while (layers[nextUnused].assignmentStamp === stamp) nextUnused++;
      const layer = layers[nextUnused++];
      layer.assignmentStamp = stamp;
      layer.rowCoordinate = assignment.rowCoordinate;
      layer.rowSide = assignment.side;
      layer.rowKey = `${assignment.side}:${assignment.rowCoordinate}`;
      layer.currentOpacity = 0;
      layer.material.opacity = 0;
      assignment.layer = layer;
      rowReassignments++;
    }
    // Hide unused pool members without allocating the old activeLayers Set.
    for (const layer of layers) {
      if (layer.assignmentStamp !== stamp) layer.mesh.visible = false;
    }
  }

  function updateRowLayers(dt, context) {
    const playerX = deps.player.x / deps.TILE;
    const playerZ = deps.player.y / deps.TILE;
    const horizontalForwardLength = Math.hypot(cameraForward.x, cameraForward.z);
    // PlaneGeometry faces +Z at yaw 0. Rotate that local +Z to point back toward
    // the camera, so the entire row lattice rotates around the player's X/Z.
    const rowYaw = horizontalForwardLength > 0.0001
      ? Math.atan2(-cameraForward.x, -cameraForward.z)
      : cameraEuler.y;
    const cosYaw = Math.cos(rowYaw);
    const sinYaw = Math.sin(rowYaw);

    // Keep the old "walking through equally spaced rows" effect. Rotation alone
    // does not change row phase; only player movement projected along the current
    // row axis advances the scalar lattice coordinate.
    if (rowLastPlayerX !== null && rowLastPlayerZ !== null) {
      const dx = playerX - rowLastPlayerX;
      const dz = playerZ - rowLastPlayerZ;
      const rowAxisX = sinYaw;
      const rowAxisZ = cosYaw;
      rowTravelCoordinate += dx * rowAxisX + dz * rowAxisZ;
    }
    rowLastPlayerX = playerX;
    rowLastPlayerZ = playerZ;

    // Transform camera X/Z into the unrotated row frame. In that frame the old
    // north/south row math remains valid and camera yaw can never make the ray
    // denominator collapse toward zero.
    const cameraDX = context.camera.position.x - playerX;
    const cameraDZ = context.camera.position.z - playerZ;
    const localCameraX = cameraDX * cosYaw - cameraDZ * sinYaw;
    const localCameraZ = cameraDX * sinYaw + cameraDZ * cosYaw;
    const localForwardX = cameraForward.x * cosYaw - cameraForward.z * sinYaw;
    const localForwardZ = cameraForward.x * sinYaw + cameraForward.z * cosYaw;

    updateRowAssignments(rowTravelCoordinate);
    const fadeLerp = 1 - Math.exp(-dt / 0.32); // One shared fade coefficient for all active sheets this frame.
    const groundY = settings.followCameraY ? 0 : deps.getPlayerGroundY(); // Reused if row placement follows terrain rather than the camera.
    for (let i = 0; i < rowAssignmentCount; i++) {
      const assignment = rowAssignments[i];
      const layer = assignment.layer;
      const { mesh, material, config } = layer;
      const cameraRelativeDistance = config.distance;
      const rowOffset = assignment.rowCoordinate - rowTravelCoordinate; // Drives fading even while mesh assignments stay cached.
      const localZ = settings.lockRowZ
        ? rowOffset
        : localCameraZ + localForwardZ * cameraRelativeDistance;
      let rayDistance = Math.abs(cameraRelativeDistance);
      if (settings.lockRowZ && Math.abs(localForwardZ) > 0.001) {
        rayDistance = (localZ - localCameraZ) / localForwardZ;
      }
      const sizingDistance = Math.max(0.5, Math.abs(rayDistance));
      const scaleDistance = settings.scaleWithCameraDistance ? sizingDistance : 8;
      const viewHeight = 2 * scaleDistance * context.halfFovTan;
      const localX = settings.followScreenX
        ? localCameraX + localForwardX * rayDistance
        : 0;
      const x = playerX + localX * cosYaw + localZ * sinYaw;
      const z = playerZ - localX * sinYaw + localZ * cosYaw;
      const y = settings.followCameraY
        ? context.camera.position.y + cameraForward.y * rayDistance
        : groundY + viewHeight * 0.5;
      const distanceFade = Math.max(0, Math.min(1, 1 - Math.abs(rowOffset) / assignment.maxDistance));
      const targetOpacity = config.opacity * context.opacityMultiplier * distanceFade;
      layer.currentOpacity += (targetOpacity - layer.currentOpacity) * fadeLerp;
      material.opacity = layer.currentOpacity;
      mesh.position.set(x, y, z);
      applyPlaneRotation(mesh, rowYaw);
      mesh.scale.set(viewHeight * context.aspect * 1.8, viewHeight * 1.8, 1);
      mesh.renderOrder = 900 + Math.max(0, 20 - Math.round(sizingDistance));
      mesh.visible = layer.currentOpacity > 0.001 || targetOpacity > 0;
      advanceTexture(layer, dt, context.speedMultiplier * settings.speedMultiplier);
    }
  }

  function hideLayers() {
    rowLayout = null;
    layers.forEach(layer => {
      layer.mesh.visible = false;
      layer.currentOpacity = 0;
      layer.material.opacity = 0;
      layer.rowKey = null;
      layer.rowCoordinate = null;
      layer.rowSide = null;
    });
    resetRowFrameTracking();
  }

  function update(dt) {
    if (!deps || !group) return;
    const activeScene = deps.getActiveScene();
    const area = deps.getCurrentArea?.() ?? null;
    const shiftBlizzard = window.TothalBlizzard?.stormIntensityFor?.(area) || 0; // Independent of rain: snow must not trigger town flooding or crop watering.
    const precipitating = deps.isOutdoorArea() && (deps.calendar.isRaining || shiftBlizzard > 0);
    const contentKind = area === WESTERN_SLOPE_ID || shiftBlizzard > 0 ? 'blizzard'
      : window.WeatherFX?.getSleetStrength?.() > 0 ? 'sleet' : 'rain'; // Reuse the rain pool and storm intensity; Tothal snow keeps priority.

    if (activeScene !== attachedScene) {
      attachedScene?.remove(group);
      activeScene?.add(group);
      attachedScene = activeScene;
      resetRowFrameTracking();
    }

    group.visible = precipitating;
    if (!precipitating) {
      if (wasPrecipitating) hideLayers();
      wasPrecipitating = false;
      return;
    }
    wasPrecipitating = true;

    ensureLayerCount(settings.mode === 'rows' ? Math.max(3, settings.frontCount + settings.behindCount) : 3);
    setAllLayerContent(contentKind);

    const THREE = deps.THREE;
    const camera = deps.camera;
    camera.getWorldDirection(cameraForward);
    cameraEuler.setFromQuaternion(camera.quaternion, 'YXZ');
    // Both rain and Western Slope snow use this exact precipitation-rate path.
    const precipitationRate = clampNumber(Math.max(deps.calendar.isRaining ? deps.calendar.rainStrength : 0, shiftBlizzard * 6), 0.1, 6, 2); // Shift peak doubles normal storm precipitation.
    const precipitationRatio = precipitationRate / 2;
    const context = {
      camera,
      speedMultiplier: clampNumber(0.55 + precipitationRatio * 0.45, 0.35, 1.9, 1),
      opacityMultiplier: clampNumber(0.35 + precipitationRatio * 0.65, 0.2, 2.0, 1),
      aspect: Math.max(0.5, Number(camera.aspect) || 1),
      halfFovTan: Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5),
    };
    if (settings.mode === 'rows') updateRowLayers(dt, context);
    else updateCameraLayers(dt, context);
  }

  // One draw for all sheets (render scope 'rain-sheet-merge', order 120).
  // Visible sheets are consecutive in the draw order and differ only in
  // placement, UV scroll and opacity, so they are written into one mesh, back
  // to front, with the opacity as vertex alpha. The sheets stay the authority
  // and are hidden only while drawing. Blizzard sheets use several textures
  // and keep drawing themselves.
  let mergeEnabled = true, merged = null, scopeRegistered = false;
  let mergedFrames = 0, mergedSheets = 0; // Diagnostics.
  const drawOrder = []; // Reused: this frame's visible sheets in the order the renderer would draw them.
  const byDrawOrder = (a, b) => a.mesh.renderOrder - b.mesh.renderOrder || b.viewDepth - a.viewDepth || a.mesh.id - b.mesh.id;

  function mergedMesh(THREE, sheetCount) {
    if (merged && merged.capacity >= sheetCount) return merged;
    const capacity = Math.max(24, sheetCount);
    const geometry = new THREE.BufferGeometry();
    for (const [name, itemSize] of [['position', 3], ['uv', 2], ['color', 4]]) {
      geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(capacity * 4 * itemSize).fill(1), itemSize).setUsage(THREE.DynamicDrawUsage));
    }
    const index = [];
    for (let i = 0; i < capacity; i++) index.push(i * 4, i * 4 + 2, i * 4 + 1, i * 4 + 2, i * 4 + 3, i * 4 + 1); // PlaneGeometry's winding.
    geometry.setIndex(index);
    const material = merged?.mesh.material || new THREE.MeshBasicMaterial({ map: rainSourceTexture, transparent: true, vertexColors: true,
      side: THREE.DoubleSide, forceSinglePass: true, depthTest: true, depthWrite: false, fog: true });
    if (merged) { merged.mesh.parent?.remove(merged.mesh); merged.mesh.geometry.dispose(); }
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'world_rain_sheets_merged';
    Object.assign(mesh.userData, { isBillboard: true, hobunjiRenderProxy: true });
    mesh.frustumCulled = false; // Rows surround the camera.
    mesh.matrixAutoUpdate = false; // Corners are world positions.
    mesh.visible = false;
    group.add(mesh);
    return merged = { mesh, capacity };
  }

  function suspendForRender(scene, camera) {
    if (!mergeEnabled || !group?.visible || scene !== attachedScene || !camera?.matrixWorldInverse) return null;
    const view = camera.matrixWorldInverse.elements;
    drawOrder.length = 0;
    for (const layer of layers) {
      if (!layer.mesh.visible) continue;
      const at = layer.mesh.position;
      layer.viewDepth = -(view[2] * at.x + view[6] * at.y + view[10] * at.z + view[14]);
      if (layer.material.map !== layers[0].material.map) return null;
      drawOrder.push(layer);
    }
    if (drawOrder.length < 2) return null;
    drawOrder.sort(byDrawOrder);
    const { mesh } = mergedMesh(deps.THREE, drawOrder.length);
    const { position, uv, color } = mesh.geometry.attributes;
    let v = 0;
    for (const layer of drawOrder) {
      layer.mesh.updateMatrix();
      const m = layer.mesh.matrix.elements, t = layer.uvTransform.elements, alpha = layer.material.opacity;
      for (let corner = 0; corner < 4; corner++, v++) {
        const u = corner & 1, w = corner < 2 ? 1 : 0, x = u - 0.5, y = w - 0.5; // PlaneGeometry(1, 1) corners.
        position.array[v * 3] = m[0] * x + m[4] * y + m[12];
        position.array[v * 3 + 1] = m[1] * x + m[5] * y + m[13];
        position.array[v * 3 + 2] = m[2] * x + m[6] * y + m[14];
        uv.array[v * 2] = t[0] * u + t[3] * w + t[6];
        uv.array[v * 2 + 1] = t[1] * u + t[4] * w + t[7];
        color.array[v * 4 + 3] = alpha;
      }
    }
    position.needsUpdate = uv.needsUpdate = color.needsUpdate = true;
    mesh.geometry.setDrawRange(0, drawOrder.length * 6);
    const sheet = drawOrder[0].material;
    if (mesh.material.map !== sheet.map) { mesh.material.map = sheet.map; mesh.material.needsUpdate = true; }
    mesh.material.color.copy(sheet.color);
    mesh.renderOrder = drawOrder[0].mesh.renderOrder;
    for (const layer of drawOrder) layer.mesh.visible = false;
    mesh.visible = true;
    mergedFrames++;
    mergedSheets = drawOrder.length;
    return restoreSheets;
  }
  function restoreSheets() {
    for (const layer of drawOrder) layer.mesh.visible = true;
    merged.mesh.visible = false;
  }
  function registerMergeScope() {
    if (scopeRegistered || !window.WorldRenderPipeline?.registerRenderScope) return;
    scopeRegistered = true;
    window.WorldRenderPipeline.registerRenderScope({ id: 'rain-sheet-merge', owner: 'rain-planes.js', order: 120,
      suspend: ctx => suspendForRender(ctx.scene, ctx.camera) });
  }
  const setMergeEnabled = value => (mergeEnabled = value !== false);

  function setSettings(patch = {}) {
    if (patch.mode === 'camera' || patch.mode === 'rows') settings.mode = patch.mode;
    if (typeof patch.lockRowZ === 'boolean') settings.lockRowZ = patch.lockRowZ;
    if (typeof patch.followScreenX === 'boolean') settings.followScreenX = patch.followScreenX;
    if (typeof patch.followCameraY === 'boolean') settings.followCameraY = patch.followCameraY;
    if (typeof patch.inheritRotationX === 'boolean') settings.inheritRotationX = patch.inheritRotationX;
    if (typeof patch.inheritRotationY === 'boolean') settings.inheritRotationY = patch.inheritRotationY;
    if (typeof patch.inheritRotationZ === 'boolean') settings.inheritRotationZ = patch.inheritRotationZ;
    if (typeof patch.scaleWithCameraDistance === 'boolean') settings.scaleWithCameraDistance = patch.scaleWithCameraDistance;
    if ('speedMultiplier' in patch) settings.speedMultiplier = clampNumber(patch.speedMultiplier, 0.25, 12, 3);
    if ('rowSpacingTiles' in patch) settings.rowSpacingTiles = clampNumber(patch.rowSpacingTiles, 0.5, 24, 2.5);
    if ('frontCount' in patch) settings.frontCount = Math.round(clampNumber(patch.frontCount, 0, 12, 5));
    if ('behindCount' in patch) settings.behindCount = Math.round(clampNumber(patch.behindCount, 0, 12, 12));
    ensureLayerCount(Math.max(3, settings.frontCount + settings.behindCount));
    return getSettings();
  }

  function getSettings() {
    return { ...settings };
  }

  function getDebugState() {
    const area = deps?.getCurrentArea?.() ?? null;
    const activeScene = deps?.getActiveScene?.() ?? null;
    const blizzardActive = Boolean(group?.visible && (area === WESTERN_SLOPE_ID || window.TothalBlizzard?.stormIntensityFor?.(area) > 0));
    const horizontalForwardLength = cameraForward ? Math.hypot(cameraForward.x, cameraForward.z) : 0;
    const rowYaw = horizontalForwardLength > 0.0001
      ? Math.atan2(-cameraForward.x, -cameraForward.z)
      : (cameraEuler?.y || 0);
    let precipitationGroupCount = 0;
    activeScene?.traverse?.(node => {
      if (node?.name === 'world_rain_planes') precipitationGroupCount++;
    });
    return {
      initialized: Boolean(group),
      initCount,
      repeatedInitCount: Math.max(0, initCount - 1),
      visible: Boolean(group?.visible),
      area,
      attachedScene: attachedScene?.name || attachedScene?.uuid || null,
      groupParent: group?.parent?.name || group?.parent?.uuid || null,
      precipitationGroupCount,
      strength: Math.max(deps?.calendar?.rainStrength || 0, (window.TothalBlizzard?.stormIntensityFor?.(area) || 0) * 6),
      tothalStorm: window.TothalBlizzard?.stormIntensityFor?.(area) || 0,
      sheetMerge: { enabled: mergeEnabled, frames: mergedFrames, sheets: mergedSheets },
      precipitationRenderer: blizzardActive ? 'rain-logic+blizzard-content' : group?.visible && activeContentKind === 'sleet' ? 'rain-logic+sleet-content' : 'rain',
      precipitationLayout: settings.mode === 'rows' ? 'player-centered-camera-yaw-rows' : 'camera-sheets',
      rowYawRadians: rowYaw,
      rowTravelCoordinate,
      layerPoolSize: layers.length,
      layerCount: layers.filter(layer => layer.mesh.visible).length,
      sharedPlaneGeometry: !!sharedPlaneGeometry, // Confirms all layers reuse the single cached quad.
      frustumCulling: true, // Offscreen sheet rejection is handled by Three.js during rendering.
      rowAssignmentScratchSize: rowAssignments.length,
      rowReassignments,
      rowAssignmentPasses,
      precipitationTextureCount: Number(!!rainSourceTexture) + Number(!!sleetSourceTexture) + blizzardSourceTextures.filter(Boolean).length,
      blizzardPreset: { ...BLIZZARD_PRESET },
      activeContent: group?.visible ? activeContentKind : 'rain',
      blizzardAudioRouting: typeof window.Music?.weatherRegionForArea === 'function',
      blizzardAudioOwner: 'Music',
      blizzardAudioRainStrength: BLIZZARD_AUDIO_RAIN_STRENGTH,
      settings: getSettings(),
      renderer: deps?.renderer?.info?.render ? { ...deps.renderer.info.render } : null,
    };
  }

  // Unlike getDebugState(), this bounded read never traverses the scene.
  function hitchContext() {
    return { area: deps?.getCurrentArea?.() ?? null, raining: !!deps?.calendar?.isRaining,
      rainStrength: Number(deps?.calendar?.rainStrength) || 0, visible: !!group?.visible,
      content: group?.visible ? activeContentKind : null, layout: settings.mode,
      pooledLayers: layers.length, rowReassignments, rowAssignmentPasses };
  }
  window.RainPlanes = { init, update, setSettings, getSettings, getDebugState, hitchContext, setMergeEnabled, mergeEnabled: () => mergeEnabled };
})();

// sky-dome.js must wrap CalendarSystem/WeatherFX/RainPlanes before game.js initializes them.
// rain-planes.js is already parser-blocking in index.html immediately before game boot, so this
// synchronous include keeps that ordering without adding another bootstrap path to the huge game.js.
if (!window.HobunjiSkyDome) {
  if (document.readyState === 'loading') document.write('<script src="js/sky-dome.js?v=20261230h4c845e9"></scr' + 'ipt>');
  else {
    const skyScript = document.createElement('script'); // Used only as a late-load fallback outside the normal parser boot path.
    skyScript.src = 'js/sky-dome.js?v=20261230h4c845e9';
    skyScript.async = false;
    document.head.appendChild(skyScript);
  }
}

// Three.js renders transparent objects after opaque world geometry. The sky's transparent
// cloud/celestial layers therefore need depth testing even though they never write depth;
// otherwise they would paint over buildings. This guard also keeps the skydome exterior-only.
if (window.HobunjiSkyDome && window.RainPlanes) {
  let skyDeps = null; // Captured from RainPlanes.init; used to locate the same active scene and outdoor-area state as the rain/skydome runtime.
  let guardedSkyScene = null; // Keys the cached sky root so getObjectByName never traverses a stable scene every frame.
  let guardedSkyRoot = null; // Remembers the current area scene's skydome root so material traversal only happens on scene changes.
  const priorRainInit = window.RainPlanes.init;
  const priorRainUpdate = window.RainPlanes.update;
  window.RainPlanes.init = function (injectedDeps) {
    skyDeps = injectedDeps;
    return priorRainInit.call(this, injectedDeps);
  };
  window.RainPlanes.update = function (dt) {
    const result = priorRainUpdate.call(this, dt);
    const scene = skyDeps?.getActiveScene?.() || null;
    if (scene !== guardedSkyScene || !guardedSkyRoot || guardedSkyRoot.parent !== scene) {
      guardedSkyScene = scene;
      guardedSkyRoot = scene?.getObjectByName?.('hobunji_dynamic_skydome') || null;
      if (guardedSkyRoot) {
        guardedSkyRoot.traverse(node => {
          if (node.material?.transparent) {
            node.material.depthTest = true;
            node.material.depthWrite = false;
            node.material.needsUpdate = true;
          }
        });
      }
    }
    if (guardedSkyRoot) guardedSkyRoot.visible = skyDeps.isOutdoorArea?.() !== false;
    return result;
  };
}

// The environmental surface runtime deliberately piggybacks on RainPlanes' existing
// init/update dependency boundary, just as the skydome does above. Keeping this parser-
// blocking avoids another game.js integration point while still giving snow/slush the
// live scene, current-area, season, and outdoor-state getters it needs.
if (!window.EnvironmentSurfaceRuntime) {
  if (document.readyState === 'loading') document.write('<script src="js/environment-surface-runtime.js?v=20261206occlusion1"></scr' + 'ipt>');
  else {
    const surfaceScript = document.createElement('script'); // Late-load fallback used only when rain-planes.js is evaluated after initial parsing.
    surfaceScript.src = 'js/environment-surface-runtime.js?v=20261206occlusion1';
    surfaceScript.async = false;
    document.head.appendChild(surfaceScript);
  }
}
