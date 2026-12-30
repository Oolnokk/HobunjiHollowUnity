(() => {
  'use strict';

  const ASSET_BASE = './assets/sky_sprites/';
  const CLOUD_NAMES = Array.from({ length: 8 }, (_, i) => `cloud${i + 1}.png`);
  const DAY_ROLLOVER_HOUR = 6;
  const CELESTIAL_AZIMUTH_OFFSET_U = -0.25; // Used by both celestial paths to rotate the shared north↔south UV trajectory onto the game's east→south→west compass axes.
  // Gameplay camera far=200. A camera-centered sphere larger than that gets its
  // forward cap clipped into a perfect screen-locked circle. Keep only the
  // opaque sky shell safely inside the far plane; preserve celestial distance.
  const SKY_RADIUS = 198;
  const CELESTIAL_RADIUS = 197;
  const CLOUD_RADII = [176, 184, 192];
  const SKY_DEPTH_STEP_NDC = 2 / 65535; // One full 16-bit depth-buffer step in NDC, keeping cloud masks distinct on lower-precision GPUs.
  const CELESTIAL_DEPTH_NDC = 1 - SKY_DEPTH_STEP_NDC; // Centers sun/moon on a representable depth value, away from quantization boundaries.
  const CLOUD_DEPTH_NDC = CLOUD_RADII.map((_, index) => CELESTIAL_DEPTH_NDC - (CLOUD_RADII.length - index) * SKY_DEPTH_STEP_NDC); // Near-to-far slots behind background scenery's five-step depth cap.
  const CLOUD_SPEEDS = [0.0018, 0.00105, 0.00055];
  const CLOUD_COUNTS = [24, 32, 42];
  const CLOUD_OCCLUSION_INSET_PX = 1.5; // Used to shrink each cloud's hard occlusion silhouette so its own thick black outline can cover the seam instead of exposing a gap.
  const CLOUD_OCCLUSION_ALPHA_THRESHOLD = 8; // Used only while building cached hard-alpha sprite masks; low antialias fringe stays visual rather than cutting the cloud behind it.
  const CLOUD_DEPTH_EROSION_PX = 1.5; // Used by the three depth-only cloud shells to keep cross-band masking slightly inside the visible cloud edge.
  // Cloud depth masks draw after the opaque world instead of before it, so
  // pixels already covered by terrain/buildings fail the depth test instead
  // of running the mask shader. Only the opaque sort order changes: they
  // still precede the transparent cloud shells that test against them.
  const CLOUD_DEPTH_MASK_RENDER_ORDER = 100000;
  const CLOUD_DEPTH_ALPHA_CUTOFF = 0.12; // Used by the depth-only shell shader to ignore faint atlas fringe while still masking the solid cloud body.
  const SUN_SIZE = 22;
  const MOON_SIZE = 20;
  const CLEAR_CLOUD_COVER = 0.34;
  const OVERCAST_TRANSITION_SECONDS = 4.5;
  const OVERCAST_SKY_START = 0.08;
  const OVERCAST_DARKNESS_EXPONENT = 1.4; // Used by fullDayLightingState to make rain and storms darken nonlinearly as cloud cover thickens.
  const OVERCAST_TINT_EXPONENT = 0.5; // Used by fullDayLightingState so even light rain has a visibly cool, dim tint.
  const OVERCAST_MAX_DARKNESS_ALPHA = 0.78; // Used by fullDayLightingState to make a daytime storm approach nighttime darkness without changing the lantern or interior passes.
  const LANTERN_ACTIVATION_ALPHA = 0.24;
  const LANTERN_FULL_ALPHA = 0.34;
  const OVERCAST_AMBIENT_RGB = Object.freeze([48, 56, 68]); // Used by fullDayLightingState for the deep slate tint at peak daytime rain and storm cover.
  const OVERCAST_NIGHT_AMBIENT_RGB = Object.freeze([2, 4, 10]); // Used by fullDayLightingState to stop gray weather tint from making already-dark nights brighter.
  const OVERCAST_SKY_COLORS = Object.freeze({ top: 0xc5cbcc, mid: 0xd6d9d8, bottom: 0xe2e1dc });
  const TIME_LIGHTING_STOPS = [
    [6, 40, 30, 80, 0.55], [6.5, 220, 100, 40, 0.38], [7.5, 240, 160, 60, 0.22],
    [9, 255, 230, 180, 0.08], [12, 255, 245, 210, 0.04], [15, 255, 225, 160, 0.10],
    [17.5, 255, 160, 60, 0.28], [18.5, 220, 90, 30, 0.42], [19.5, 130, 50, 80, 0.52],
    [20.5, 30, 30, 80, 0.62], [22, 10, 10, 40, 0.72], [24, 6, 9, 25, 0.78],
    [26, 5, 8, 23, 0.80], [28, 8, 10, 30, 0.78], [29, 18, 16, 48, 0.70], [30, 40, 30, 80, 0.55],
  ]; // Reused by the time-of-day lighting sampler on every lookup.
  const SCREEN_SKY_UV_GLSL = `
    uniform vec2 uSkyResolution;
    uniform vec2 uSkyProjectionScale;
    uniform float uSkyCenterU;

    float hobunjiWrapSigned(float value) {
      return mod(value + 0.5, 1.0) - 0.5;
    }

    vec2 hobunjiSkyUvFromScreen() {
      vec2 safeResolution = max(uSkyResolution, vec2(1.0));
      vec2 ndc = (gl_FragCoord.xy / safeResolution) * 2.0 - 1.0;
      vec2 projectionScale = max(abs(uSkyProjectionScale), vec2(0.000001));
      vec3 viewDir = normalize(vec3(ndc.x / projectionScale.x, ndc.y / projectionScale.y, -1.0));

      // viewMatrix contains the camera's world->view rotation. Its transpose is
      // the inverse rotation, written explicitly for WebGL1/GLSL ES 1.00.
      mat3 cameraRotation = mat3(
        viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0],
        viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1],
        viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]
      );
      vec3 worldDir = normalize(cameraRotation * viewDir);
      float rawU = atan(worldDir.z, -worldDir.x) / 6.28318530718;
      // Keep the longitude continuous around the current camera heading. This
      // prevents the equirectangular 0/1 wrap from ever becoming a screen-space
      // discontinuity while it is inside the viewport.
      float u = uSkyCenterU + hobunjiWrapSigned(rawU - uSkyCenterU);
      float v = asin(clamp(worldDir.y, -1.0, 1.0)) / 3.14159265359 + 0.5;
      return vec2(u, clamp(v, 0.0, 1.0));
    }
  `; // Shared by the base sky plus both cloud-shell shaders so screen color/alpha never depends on sphere triangle interpolation.

  let deps = null;
  let weatherDeps = null;
  let activeScene = null;
  let root = null;
  let skyMaterial = null;
  let cloudGroup = null;
  let celestialGroup = null;
  let cloudBands = [];
  let sunPack = null;
  let moonPack = null;
  let sourceMoonImage = null;
  let assetsReady = false;
  let assetsLoading = false;
  let lastCloudBucket = -1;
  let lastMoonDay = -1;
  let lastLoggedHourBucket = -1;
  let overcastLevel = 0; // Smoothed 0..1 overcast amount used by sky color, cloud brightness, and ambient darkness.
  let overcastInitialized = false; // Prevents weather from fading in from clear when a save initially loads during rain/storm.
  let erodedCloudMasks = true; // A/B switch (HobunjiSkyDome.setErodedCloudMasks): false restores the 9-tap mask shader and its pre-world draw order.
  let skyColorScratch = null; // Lazily built Color scratch set for updateSkyColors().
  let lastLanternActive = null; // Used only to log threshold crossings for mobile-friendly runtime debugging.
  const cloudOcclusionMaskCache = new WeakMap(); // Used by atlas rebuilds to reuse one hard-alpha silhouette per authored cloud sprite instead of re-reading pixels for every placement.

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const mod = (value, modulus) => ((value % modulus) + modulus) % modulus;
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (a, b, value) => {
    const t = clamp((value - a) / Math.max(0.000001, b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };

  function debugLog(message, level = 'info') {
    const logger = deps?.debugLog || window.__farmLog || console.log;
    try { logger(`[sky] ${message}`, level); }
    catch { console.log(`[sky] ${message}`); }
  }

  function getHour() {
    const value = window.CalendarSystem?.getHour?.();
    return Number.isFinite(value) ? mod(value, 24) : 12;
  }

  function nightFactor(hour = getHour()) {
    const h = hour < 12 ? hour + 24 : hour; // Used to treat dusk→midnight→dawn as one continuous interval.
    if (h < 18) return 0;
    if (h < 20) return smoothstep(18, 20, h);
    if (h < 29) return 1;
    if (h < 31) return 1 - smoothstep(29, 31, h);
    return 0;
  }

  function currentCloudCover() {
    const calendar = deps?.calendar;
    if (!calendar) return CLEAR_CLOUD_COVER;
    const shift = window.TothalBlizzard?.stormIntensityFor?.(deps?.getCurrentArea?.()) || 0; // All four wilderness skies share the Tothal curve.
    if (shift > 0) return Math.max(CLEAR_CLOUD_COVER + (1 - CLEAR_CLOUD_COVER) * shift,
      calendar.rainStrength >= 3 || calendar.weather === 'storm' ? 1 : calendar.rainStrength >= 2 ? 0.78 : CLEAR_CLOUD_COVER); // Never weaken an overlapping natural storm.
    if (calendar.rainStrength >= 3 || calendar.weather === 'storm') return 1;
    if (calendar.rainStrength >= 2) return 0.78;
    if (calendar.rainStrength >= 1 || calendar.isRaining || calendar.weather === 'rain') return 0.62;
    return CLEAR_CLOUD_COVER;
  }

  function currentLightingCloudCover() {
    const calendar = deps?.calendar;
    if (!calendar) return CLEAR_CLOUD_COVER;
    const shift = window.TothalBlizzard?.stormIntensityFor?.(deps?.getCurrentArea?.()) || 0; // Gradual peak overcast; never change non-wilderness skies.
    const rainStrength = calendar.isRaining ? Number(calendar.rainStrength) || 0 : 0; // Drives weather darkness independently of the cloud atlas, avoiding large texture rebuilds at rain-window boundaries.
    if (shift > 0) return Math.max(shift, rainStrength >= 3 ? 1 : rainStrength >= 2 ? 0.78 : rainStrength >= 1 ? 0.62 : calendar.weather === 'storm' ? 0.78 : calendar.weather === 'rain' ? 0.62 : CLEAR_CLOUD_COVER); // Respect the normal day's independent forecast.
    if (rainStrength >= 3) return 1;
    if (rainStrength >= 2) return 0.78;
    if (rainStrength >= 1) return 0.62;
    if (calendar.weather === 'storm') return 0.78; // Forecast storm: heavy clouds during dry intervals, not peak downpour darkness.
    if (calendar.weather === 'rain') return 0.62; // Rainy days remain a little overcast between showers.
    return CLEAR_CLOUD_COVER;
  }

  function rawOvercastLevel() {
    return smoothstep(CLEAR_CLOUD_COVER, 1, currentLightingCloudCover());
  }

  function currentOvercastLevel() {
    if (!overcastInitialized) {
      overcastLevel = rawOvercastLevel();
      overcastInitialized = true;
    }
    return clamp(overcastLevel, 0, 1);
  }

  function advanceOvercast(dt) {
    const target = rawOvercastLevel();
    if (!overcastInitialized) {
      overcastLevel = target;
      overcastInitialized = true;
      return;
    }
    const seconds = Math.max(0, Number(dt) || 0);
    if (seconds <= 0 || overcastLevel === target) return;
    const k = 1 - Math.exp(-seconds / OVERCAST_TRANSITION_SECONDS);
    overcastLevel += (target - overcastLevel) * k;
    if (Math.abs(target - overcastLevel) < 0.0005) overcastLevel = target;
  }

  function currentCloudBucket() {
    const cover = currentCloudCover();
    return cover >= 0.9 ? 3 : cover >= 0.7 ? 2 : cover >= 0.5 ? 1 : 0;
  }

  function starVisibility(night = nightFactor()) {
    const effectiveCover = lerp(CLEAR_CLOUD_COVER, 1, currentOvercastLevel());
    const coverSuppression = 1 - clamp(effectiveCover * 0.96, 0, 0.98);
    return clamp(night * coverSuppression, 0, 1);
  }

  function timeLightingState(rawHour) {
    const h = rawHour < DAY_ROLLOVER_HOUR ? rawHour + 24 : rawHour; // Used to interpolate continuously across midnight toward the 06:00 rollover.
    let r = 10, g = 10, b = 40, a = 0.72;
    for (let i = 0; i < TIME_LIGHTING_STOPS.length - 1; i++) {
      const p = TIME_LIGHTING_STOPS[i], q = TIME_LIGHTING_STOPS[i + 1];
      if (h < p[0] || h > q[0]) continue;
      const t = (h - p[0]) / (q[0] - p[0]);
      r = lerp(p[1], q[1], t); g = lerp(p[2], q[2], t); b = lerp(p[3], q[3], t); a = lerp(p[4], q[4], t);
      break;
    }
    return { r, g, b, a };
  }

  function fullDayLightingState() {
    const hour = getHour(); // One clock reading for the base color and night weighting.
    let { r, g, b, a } = timeLightingState(hour);
    const night = nightFactor(hour);
    const overcast = currentOvercastLevel();
    const darkness = Math.pow(overcast, OVERCAST_DARKNESS_EXPONENT);
    // Overcast makes the sky visually brighter/whiter while reducing scene illumination.
    // Scale the extra darkness down at night so storms do not double-stack a daytime
    // darkness penalty on top of the already-dark night curve.
    const daytimeInfluence = 1 - night * 0.58;
    const tintStrength = Math.pow(overcast, OVERCAST_TINT_EXPONENT) * daytimeInfluence; // Used for the gray-blue rain tint even while the darkness curve is still rising.
    const baseAlpha = a; // Used to report actual weather-added darkness after the night safety cap is applied.
    const stormR = Math.min(r, lerp(OVERCAST_AMBIENT_RGB[0], OVERCAST_NIGHT_AMBIENT_RGB[0], night)); // Restricts tint to colors no brighter than the time-of-day baseline.
    const stormG = Math.min(g, lerp(OVERCAST_AMBIENT_RGB[1], OVERCAST_NIGHT_AMBIENT_RGB[1], night)); // Keeps green-channel weather shading darkening from sunset through dawn.
    const stormB = Math.min(b, lerp(OVERCAST_AMBIENT_RGB[2], OVERCAST_NIGHT_AMBIENT_RGB[2], night)); // Avoids storm cloud blue artificially brightening the night.
    r = lerp(r, stormR, tintStrength);
    g = lerp(g, stormG, tintStrength);
    b = lerp(b, stormB, tintStrength);
    a = clamp(a + OVERCAST_MAX_DARKNESS_ALPHA * darkness * daytimeInfluence, 0, 0.86);
    const weatherDarknessAddedAlpha = a - baseAlpha; // Exposed in mobile sky diagnostics; capped darkness is never overstated at night.
    const lanternActivation = smoothstep(LANTERN_ACTIVATION_ALPHA, LANTERN_FULL_ALPHA, a);
    return { r, g, b, a, overcast, overcastDarkness: darkness, weatherDarknessAddedAlpha, lanternActivation };
  }

  function lanternActivationStrength() {
    return fullDayLightingState().lanternActivation;
  }

  function sunUvForHour(hour = getHour()) {
    const h = hour < 6 ? hour + 24 : hour; // Used to keep the sun's trajectory continuous instead of snapping after 22:00.
    const t = clamp((h - 6) / 14, 0, 1);
    const altitude = Math.max(0, Math.sin(Math.PI * t));
    return { u: mod(0.76 - 0.52 * t + CELESTIAL_AZIMUTH_OFFSET_U, 1), v: clamp(0.40 + altitude * 0.48, 0.36, 0.92) };
  }

  function moonUvForHour(hour = getHour()) {
    const h = hour < 12 ? hour + 24 : hour; // Used to unwrap the 18:00→06:00 moon arc so it peaks near midnight.
    const t = clamp((h - 18) / 12, 0, 1);
    const altitude = Math.max(0, Math.sin(Math.PI * t));
    return { u: mod(0.76 - 0.52 * t + CELESTIAL_AZIMUTH_OFFSET_U, 1), v: clamp(0.40 + altitude * 0.45, 0.36, 0.89) };
  }

  function celestialOpacity(kind, hour = getHour()) {
    if (kind === 'sun') {
      const h = hour < 6 ? hour + 24 : hour;
      return clamp(smoothstep(5.7, 6.5, h) * (1 - smoothstep(18.5, 20, h)), 0, 1);
    }
    const h = hour < 12 ? hour + 24 : hour;
    return clamp(smoothstep(17.2, 19, h) * (1 - smoothstep(29, 30.7, h)), 0, 1);
  }

  function lunarDay() {
    try { return clamp(Math.round(window.CalendarSystem?.dayOfMonth?.(deps?.calendar?.day) || 14), 1, 28); }
    catch { return 14; }
  }

  function lunarProgress(day = lunarDay()) { return mod(day, 28) / 28; }
  function lunarIllumination(day = lunarDay()) { return (1 - Math.cos(lunarProgress(day) * Math.PI * 2)) * 0.5; }
  function lunarPhaseName(day = lunarDay()) {
    if (day === 28) return 'New Moon';
    if (day === 14) return 'Full Moon';
    if (day === 7) return 'First Quarter';
    if (day === 21) return 'Last Quarter';
    if (day < 7) return 'Waxing Crescent';
    if (day < 14) return 'Waxing Gibbous';
    if (day < 21) return 'Waning Gibbous';
    return 'Waning Crescent';
  }

  function uvToSphere(u, v, radius) {
    const phi = u * Math.PI * 2, theta = (1 - v) * Math.PI, st = Math.sin(theta);
    return new deps.THREE.Vector3(-Math.cos(phi) * st * radius, Math.cos(theta) * radius, Math.sin(phi) * st * radius);
  }

  function loadImage(path) {
    return new Promise((resolve, reject) => {
      const image = new Image(); image.crossOrigin = 'anonymous'; image.onload = () => resolve(image); image.onerror = () => reject(new Error(`failed to load ${path}`)); image.src = path;
    });
  }

  function makeScreenSkyUniforms() {
    const THREE = deps.THREE; // Used here to allocate per-material resolution/projection vectors consumed by the screen-space sky mapping.
    return {
      uSkyResolution: { value: new THREE.Vector2(1, 1) },
      uSkyProjectionScale: { value: new THREE.Vector2(1, 1) },
      uSkyCenterU: { value: 0 }, // Used to unwrap longitude around the current view so the texture seam stays outside the viewport.
    };
  }

  // WebGPURenderer runs only node materials: js/sky-dome-node-materials.js holds
  // TSL versions of the shaders below (same uniforms). Keep the two in step.
  const nodeSky = () => window.SkyDomeNodeMaterials?.enabled(deps.THREE) ? window.SkyDomeNodeMaterials : null;

  function makeSkyMaterial() {
    const THREE = deps.THREE;
    if (nodeSky()) return nodeSky().sky(THREE);
    return new THREE.ShaderMaterial({
      side: THREE.BackSide, depthTest: false, depthWrite: false, transparent: false, fog: false,
      uniforms: {
        ...makeScreenSkyUniforms(),
        uTop: { value: new THREE.Color(0x203b67) },
        uMid: { value: new THREE.Color(0x5f8fb8) },
        uBottom: { value: new THREE.Color(0x8b776b) },
        uNight: { value: 0 },
        uStars: { value: 0 },
      },
      vertexShader: `void main(){ gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `
        precision highp float; uniform vec3 uTop; uniform vec3 uMid; uniform vec3 uBottom; uniform float uNight; uniform float uStars;
        ${SCREEN_SKY_UV_GLSL}
        float hash12(vec2 p){ vec3 p3=fract(vec3(p.xyx)*.1031); p3+=dot(p3,p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
        vec3 starField(vec2 uv){ vec2 cell=vec2(uv.x*190.0,uv.y*108.0); vec2 id=floor(cell); vec2 gv=fract(cell)-.5; id.x=mod(mod(id.x,190.0)+190.0,190.0); float rnd=hash12(id); float mask=step(.9785,rnd); vec2 jitter=(vec2(hash12(id+13.1),hash12(id+37.4))-.5)*.34; float d=length(gv+jitter); float core=smoothstep(.042,0.0,d); float halo=smoothstep(.17,0.0,d)*.38; float periodicX=fract(uv.x); float twinkle=.82+.18*sin((periodicX*67.0+uv.y+rnd)*6.28318530718); vec3 tint=mix(vec3(.92,.96,1.0),vec3(1.0,.96,.90),hash12(id+17.2)); return tint*mask*(core+halo)*twinkle*smoothstep(.18,.34,uv.y); }
        void main(){ vec2 skyUv=hobunjiSkyUvFromScreen(); float upper=smoothstep(.48,.92,skyUv.y); float lower=1.0-smoothstep(.16,.53,skyUv.y); vec3 day=mix(uMid,uTop,upper); day=mix(day,uBottom,lower*.62); vec3 night=mix(vec3(.018,.025,.075),vec3(.035,.055,.13),smoothstep(.20,.85,skyUv.y)); vec3 rgb=mix(day,night,uNight); if(uStars>0.0) rgb+=starField(skyUv)*uStars; gl_FragColor=vec4(rgb,1.0); }`, // Uniform branch: daytime pixels skip the star hash entirely.
    });
  }

  function setSkyLayerDepth(material, depth) {
    // Keep depth testing against terrain and cloud masks, but decouple sky depth
    // from camera-centered shell geometry so distant scenery stays in front.
    material.userData = Object.assign({}, material.userData, { skyLayerDepthNdc: depth });
    if (material.isNodeMaterial) { nodeSky()?.setLayerDepth(deps.THREE, material, depth); return; }
    window.HobunjiNodePorts?.clipPosition(material, 'sky-layer-depth:' + depth, (builder, clip) =>
      deps.THREE.TSL.vec4(clip.xy, clip.w.mul(window.HobunjiNodePorts.ndcDepth(builder, depth)), clip.w)); // Celestial sprites under WebGPURenderer.
    material.onBeforeCompile = shader => {
      shader.uniforms.uSkyLayerDepth = { value: depth };
      shader.vertexShader = 'uniform float uSkyLayerDepth;\n' + shader.vertexShader.replace(
        /}\s*$/, 'gl_Position.z = gl_Position.w * uSkyLayerDepth;\n}'
      );
    };
    material.customProgramCacheKey = () => 'hobunji-sky-layer-depth-v1';
  }

  function makeCloudMaterial(texture) {
    const THREE = deps.THREE;
    if (nodeSky()) return nodeSky().cloud(THREE, texture);
    return new THREE.ShaderMaterial({
      // depthTest stays on (unlike the base sky sphere, which is opaque and
      // relies on draw order instead) because this material is transparent:
      // transparent objects render in their own pass *after* every opaque
      // object, including the ground, so with depthTest off these cloud
      // shells painted straight over the ground at any pixel their geometry
      // covers, regardless of which was actually nearer to the camera.
      side: THREE.BackSide, transparent: true, depthTest: true, depthWrite: false, fog: false,
      uniforms: { ...makeScreenSkyUniforms(), uMap: { value: texture }, uOffset: { value: new THREE.Vector2() }, uBrightness: { value: 1 }, uOpacity: { value: 1 }, uSunUV: { value: new THREE.Vector2() }, uSunLight: { value: 0 }, uMoonUV: { value: new THREE.Vector2() }, uMoonLight: { value: 0 } },
      vertexShader: `void main(){ gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `
        precision highp float; uniform sampler2D uMap; uniform vec2 uOffset; uniform float uBrightness; uniform float uOpacity; uniform vec2 uSunUV; uniform float uSunLight; uniform vec2 uMoonUV; uniform float uMoonLight;
        ${SCREEN_SKY_UV_GLSL}
        float dxWrap(float a,float b){ return abs(hobunjiWrapSigned(a-b)); } float skyDist(vec2 a,vec2 b){ float dx=dxWrap(a.x,b.x); float lat=abs(a.y-.5)*3.14159265; dx*=max(.22,cos(lat)); float dy=a.y-b.y; return sqrt(dx*dx+dy*dy); }
        void main(){ vec2 skyUv=hobunjiSkyUvFromScreen(); vec2 sampleUv=vec2(skyUv.x+uOffset.x,clamp(skyUv.y+uOffset.y,0.0,1.0)); vec4 tex=texture2D(uMap,sampleUv); if(tex.a<.004)discard; float sun=1.0-smoothstep(.018,.16,skyDist(skyUv,uSunUV)); float moon=1.0-smoothstep(.015,.13,skyDist(skyUv,uMoonUV)); vec3 rgb=tex.rgb*uBrightness; rgb+=vec3(1.0,.78,.43)*sun*uSunLight*max(tex.a,.34); rgb+=vec3(.58,.72,1.0)*moon*uMoonLight*max(tex.a,.30); gl_FragColor=vec4(rgb,tex.a*uOpacity); }`,
    });
  }

  function cloudOcclusionMask(image) {
    const cached = cloudOcclusionMaskCache.get(image);
    if (cached) return cached;
    const width = Math.max(1, image.naturalWidth || image.width || 1);
    const height = Math.max(1, image.naturalHeight || image.height || 1);
    const mask = document.createElement('canvas'); mask.width = width; mask.height = height;
    const maskCtx = mask.getContext('2d', { willReadFrequently: true });
    if (!maskCtx) return image;
    maskCtx.drawImage(image, 0, 0, width, height);
    const pixels = maskCtx.getImageData(0, 0, width, height);
    const rgba = pixels.data;
    for (let i = 0; i < rgba.length; i += 4) {
      const solid = rgba[i + 3] >= CLOUD_OCCLUSION_ALPHA_THRESHOLD ? 255 : 0;
      rgba[i] = 255; rgba[i + 1] = 255; rgba[i + 2] = 255; rgba[i + 3] = solid;
    }
    maskCtx.putImageData(pixels, 0, 0);
    cloudOcclusionMaskCache.set(image, mask);
    return mask;
  }

  function drawCloudAtlasSprite(ctx, image, x, y, w, h, alpha) {
    const maxInset = Math.max(0, Math.min(w, h) * 0.08);
    const inset = Math.min(CLOUD_OCCLUSION_INSET_PX, maxInset); // Used here so tiny far-band clouds never collapse their own occlusion silhouette.
    const maskW = Math.max(0, w - inset * 2);
    const maskH = Math.max(0, h - inset * 2);
    if (maskW > 0 && maskH > 0) {
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.globalAlpha = 1;
      ctx.drawImage(cloudOcclusionMask(image), x + inset, y + inset, maskW, maskH);
      ctx.restore();
    }
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = alpha;
    ctx.drawImage(image, x, y, w, h);
    ctx.restore();
  }

  // The depth mask used to erode the cloud alpha on the GPU with nine
  // texture reads per pixel, for each of the three bands, over the whole
  // screen, every frame. The atlas only changes when the weather bucket
  // changes, so bake the same erosion once on the CPU here and let the mask
  // shader read it once. It reproduces the shader exactly at texel centres:
  // a linear tap 1.5 texels from a centre is the average of the two texels it
  // straddles, so the 9-tap min is a min over three horizontal pair-averages
  // (wrapping longitude) each taken at three vertical pair-averages (clamped
  // latitude). Full atlas resolution, one byte per texel. Returns null when
  // the atlas cannot be read back, which keeps the original 9-tap shader.
  function erodeCloudAlpha(rgba, w, h) {
    const n = w * h;
    // Horizontal taps in units of 2x alpha: centre, -1.5 and +1.5 texels.
    const H0 = new Uint16Array(n), Hm = new Uint16Array(n), Hp = new Uint16Array(n);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const i = row + x;
        const x1 = x === 0 ? w - 1 : x - 1, x2 = x1 === 0 ? w - 1 : x1 - 1;
        const x3 = x === w - 1 ? 0 : x + 1, x4 = x3 === w - 1 ? 0 : x3 + 1;
        H0[i] = rgba[i * 4 + 3] * 2;
        Hm[i] = rgba[(row + x1) * 4 + 3] + rgba[(row + x2) * 4 + 3];
        Hp[i] = rgba[(row + x3) * 4 + 3] + rgba[(row + x4) * 4 + 3];
      }
    }
    const out = new Uint8Array(n);
    for (let y = 0; y < h; y++) {
      const r0 = y * w, a1 = Math.max(0, y - 1) * w, a2 = Math.max(0, y - 2) * w;
      const b1 = Math.min(h - 1, y + 1) * w, b2 = Math.min(h - 1, y + 2) * w;
      const dst = (h - 1 - y) * w; // CanvasTexture uploads with flipY; a DataTexture does not, so flip rows here.
      for (let x = 0; x < w; x++) {
        let m = H0[r0 + x] * 2, v; // Units of 4x alpha from here on.
        if (!m) continue; // Clear sky is already the minimum, and `out` starts at zero.
        v = H0[a1 + x] + H0[a2 + x]; if (v < m) m = v; v = H0[b1 + x] + H0[b2 + x]; if (v < m) m = v;
        v = Hm[r0 + x] * 2; if (v < m) m = v; v = Hm[a1 + x] + Hm[a2 + x]; if (v < m) m = v; v = Hm[b1 + x] + Hm[b2 + x]; if (v < m) m = v;
        v = Hp[r0 + x] * 2; if (v < m) m = v; v = Hp[a1 + x] + Hp[a2 + x]; if (v < m) m = v; v = Hp[b1 + x] + Hp[b2 + x]; if (v < m) m = v;
        out[dst + x] = (m + 2) >> 2;
      }
    }
    return out; // Bottom row first, ready for a DataTexture.
  }

  function buildErodedCloudMaskTexture(canvas) {
    try {
      const THREE = deps.THREE;
      const w = canvas?.width | 0, h = canvas?.height | 0;
      if (w < 3 || h < 3 || !THREE?.DataTexture) return null;
      const rgba = canvas.getContext('2d')?.getImageData(0, 0, w, h)?.data;
      if (!rgba) return null;
      const out = erodeCloudAlpha(rgba, w, h);
      const texture = new THREE.DataTexture(out, w, h, THREE.RedFormat, THREE.UnsignedByteType); // Single-channel mask read as .r; LuminanceFormat no longer exists in current three.js.
      texture.unpackAlignment = 1; // Rows are 1 byte per texel, so any width is tightly packed.
      texture.wrapS = THREE.RepeatWrapping; texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.minFilter = THREE.LinearFilter; texture.magFilter = THREE.LinearFilter; texture.generateMipmaps = false;
      texture.needsUpdate = true;
      return texture;
    } catch (error) {
      debugLog(`cloud mask pre-erosion unavailable, keeping 9-tap mask: ${error?.message || error}`, 'warn');
      return null;
    }
  }

  function makeErodedCloudDepthMaskMaterial(maskTexture) {
    const THREE = deps.THREE;
    if (nodeSky()) return nodeSky().erodedDepthMask(THREE, maskTexture, CLOUD_DEPTH_ALPHA_CUTOFF);
    return new THREE.ShaderMaterial({
      side: THREE.BackSide, colorWrite: false, depthTest: true, depthWrite: true, fog: false, blending: THREE.NoBlending,
      uniforms: { ...makeScreenSkyUniforms(), uMask: { value: maskTexture }, uOffset: { value: new THREE.Vector2() }, uCutoff: { value: CLOUD_DEPTH_ALPHA_CUTOFF } },
      vertexShader: `void main(){ gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `
        precision highp float; uniform sampler2D uMask; uniform vec2 uOffset; uniform float uCutoff;
        ${SCREEN_SKY_UV_GLSL}
        void main(){
          vec2 baseUv=hobunjiSkyUvFromScreen();
          if(texture2D(uMask,vec2(baseUv.x+uOffset.x,clamp(baseUv.y+uOffset.y,0.0,1.0))).r<uCutoff) discard;
          gl_FragColor=vec4(0.0);
        }`,
    });
  }

  function makeCloudDepthMaskMaterial(texture) {
    const THREE = deps.THREE;
    const width = Math.max(1, Number(texture?.image?.width) || 2048);
    const height = Math.max(1, Number(texture?.image?.height) || 1024);
    if (nodeSky()) return nodeSky().depthMask(THREE, texture, new THREE.Vector2(1 / width, 1 / height), CLOUD_DEPTH_EROSION_PX, CLOUD_DEPTH_ALPHA_CUTOFF);
    return new THREE.ShaderMaterial({
      side: THREE.BackSide,
      colorWrite: false,
      depthTest: true,
      depthWrite: true,
      fog: false,
      blending: THREE.NoBlending,
      uniforms: {
        ...makeScreenSkyUniforms(),
        uMap: { value: texture },
        uOffset: { value: new THREE.Vector2() },
        uTexel: { value: new THREE.Vector2(1 / width, 1 / height) },
        uErodePx: { value: CLOUD_DEPTH_EROSION_PX },
        uCutoff: { value: CLOUD_DEPTH_ALPHA_CUTOFF },
      },
      vertexShader: `void main(){ gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `
        precision highp float; uniform sampler2D uMap; uniform vec2 uOffset; uniform vec2 uTexel; uniform float uErodePx; uniform float uCutoff;
        ${SCREEN_SKY_UV_GLSL}
        vec2 cloudUv(vec2 baseUv,vec2 delta){ return vec2(baseUv.x+uOffset.x+delta.x,clamp(baseUv.y+uOffset.y+delta.y,0.0,1.0)); }
        void main(){
          vec2 baseUv=hobunjiSkyUvFromScreen();
          vec2 d=uTexel*uErodePx;
          float a=texture2D(uMap,cloudUv(baseUv,vec2(0.0))).a;
          a=min(a,texture2D(uMap,cloudUv(baseUv,vec2( d.x,0.0))).a);
          a=min(a,texture2D(uMap,cloudUv(baseUv,vec2(-d.x,0.0))).a);
          a=min(a,texture2D(uMap,cloudUv(baseUv,vec2(0.0, d.y))).a);
          a=min(a,texture2D(uMap,cloudUv(baseUv,vec2(0.0,-d.y))).a);
          a=min(a,texture2D(uMap,cloudUv(baseUv,vec2( d.x, d.y))).a);
          a=min(a,texture2D(uMap,cloudUv(baseUv,vec2(-d.x, d.y))).a);
          a=min(a,texture2D(uMap,cloudUv(baseUv,vec2( d.x,-d.y))).a);
          a=min(a,texture2D(uMap,cloudUv(baseUv,vec2(-d.x,-d.y))).a);
          if(a<uCutoff) discard;
          gl_FragColor=vec4(0.0);
        }`,
    });
  }

  function createCloudAtlas(images, bandIndex) {
    const canvas = document.createElement('canvas'); canvas.width = 2048; canvas.height = 1024; const ctx = canvas.getContext('2d');
    const cover = currentCloudCover(), countBoost = lerp(0.92, 2.55, cover), spread = lerp(1, 2.15, cover);
    const count = Math.max(1, Math.round(CLOUD_COUNTS[bandIndex] * countBoost));
    let seed = (0x484f4255 + bandIndex * 7919 + currentCloudBucket() * 104729) >>> 0; // Used by this band's deterministic weather-density atlas.
    const random = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    for (let i = 0; i < count; i++) {
      const image = images[Math.floor(random() * images.length)], iw = image.naturalWidth || image.width, ih = image.naturalHeight || image.height;
      const base = bandIndex === 0 ? 118 + random() * 76 : bandIndex === 1 ? 82 + random() * 60 : 56 + random() * 44;
      const size = base * lerp(0.92, 1.16, cover), w = size * spread, h = size * (ih / Math.max(1, iw));
      const x = random() * canvas.width - w * 0.5, y = canvas.height * (0.11 + Math.pow(random(), 0.72) * 0.62) - h * 0.5;
      const alpha = 0.68 + random() * 0.18; // Used by the visible sprite draw after its slightly inset hard mask clears any older cloud underneath.
      drawCloudAtlasSprite(ctx, image, x, y, w, h, alpha);
      if (x < 0) drawCloudAtlasSprite(ctx, image, x + canvas.width, y, w, h, alpha);
      if (x + w > canvas.width) drawCloudAtlasSprite(ctx, image, x - canvas.width, y, w, h, alpha);
    }
    return canvas;
  }

  function buildMoonPhaseCanvas(image, day) {
    const width = image.naturalWidth || image.width, height = image.naturalHeight || image.height;
    const source = document.createElement('canvas'); source.width = width; source.height = height;
    const sctx = source.getContext('2d', { willReadFrequently: true }); sctx.drawImage(image, 0, 0, width, height);
    const input = sctx.getImageData(0, 0, width, height), rgba = input.data;
    let minX = width, minY = height, maxX = -1, maxY = -1;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (rgba[(y * width + x) * 4 + 3] > 8) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    if (maxX < minX) return source;
    const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, rx = Math.max(1, (maxX - minX + 1) * 0.5), ry = Math.max(1, (maxY - minY + 1) * 0.5);
    const angle = lunarProgress(day) * Math.PI * 2, sx = Math.sin(angle), sz = -Math.cos(angle);
    const lit = new Uint8Array(width * height);
    for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) { const i = y * width + x, a = rgba[i * 4 + 3]; if (a <= 8) continue; const nx = (x - cx) / rx, ny = (y - cy) / ry, r2 = nx * nx + ny * ny; if (r2 > 1) continue; const nz = Math.sqrt(Math.max(0, 1 - r2)); if (nx * sx + nz * sz > 0) lit[i] = 1; }
    const output = document.createElement('canvas'); output.width = width; output.height = height; const octx = output.getContext('2d', { willReadFrequently: true }), out = octx.createImageData(width, height), dst = out.data;
    for (let i = 0; i < width * height; i++) if (lit[i]) { const p = i * 4; dst[p] = rgba[p]; dst[p + 1] = rgba[p + 1]; dst[p + 2] = rgba[p + 2]; dst[p + 3] = rgba[p + 3]; }
    // Deliberately no black phase-edge stroke: the moon is a luminous body,
    // not part of the game's ink-outline language.
    octx.putImageData(out, 0, 0); return output;
  }

  function glowTexture(moon = false) {
    const THREE = deps.THREE, size = 512, canvas = document.createElement('canvas'); canvas.width = canvas.height = size; const ctx = canvas.getContext('2d');
    const rgb = moon ? [169, 201, 255] : [255, 216, 137], radial = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size * 0.49);
    radial.addColorStop(0, `rgba(${rgb.join(',')},.34)`); radial.addColorStop(.16, `rgba(${rgb.join(',')},.19)`); radial.addColorStop(.48, `rgba(${rgb.join(',')},.045)`); radial.addColorStop(1, `rgba(${rgb.join(',')},0)`); ctx.fillStyle = radial; ctx.fillRect(0, 0, size, size);
    const texture = new THREE.CanvasTexture(canvas); texture.needsUpdate = true; return texture;
  }

  function makeCelestialPack(image, kind) {
    const THREE = deps.THREE, displayImage = kind === 'moon' ? buildMoonPhaseCanvas(image, lunarDay()) : image;
    const texture = displayImage instanceof HTMLCanvasElement ? new THREE.CanvasTexture(displayImage) : new THREE.Texture(displayImage); texture.needsUpdate = true;
    const baseOptions = { map: texture, transparent: true, alphaTest: 0.015, depthTest: true, depthWrite: false, fog: false, toneMapped: false };
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial(baseOptions));
    const selfLight = new THREE.Sprite(new THREE.SpriteMaterial({ ...baseOptions, blending: THREE.AdditiveBlending }));
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(kind === 'moon'), transparent: true, depthTest: true, depthWrite: false, fog: false, toneMapped: false, blending: THREE.AdditiveBlending }));
    for (const node of [sprite, selfLight, glow]) {
      setSkyLayerDepth(node.material, CELESTIAL_DEPTH_NDC);
      node.layers.set(0); // Explicitly exclude shell/material-ID/PNG-occluder outline passes.
      node.userData.hobunjiNoOutline = true;
      node.frustumCulled = false;
    }
    sprite.renderOrder = -900; selfLight.renderOrder = -899; glow.renderOrder = -901; celestialGroup.add(glow, sprite, selfLight); return { image: displayImage, sprite, selfLight, glow };
  }

  function disposeCelestial(pack) {
    if (!pack) return; celestialGroup.remove(pack.sprite, pack.selfLight, pack.glow);
    for (const sprite of [pack.sprite, pack.selfLight, pack.glow]) { sprite.material?.map?.dispose?.(); sprite.material?.dispose?.(); }
  }

  function rebuildMoon() {
    if (!sourceMoonImage || !celestialGroup) return; disposeCelestial(moonPack); moonPack = makeCelestialPack(sourceMoonImage, 'moon'); lastMoonDay = lunarDay();
    debugLog(`moon rebuilt: day ${lastMoonDay}/28 · ${lunarPhaseName(lastMoonDay)} · ${Math.round(lunarIllumination(lastMoonDay) * 100)}% illuminated`);
  }

  function disposeCloudBand(band) {
    cloudGroup.remove(band.depthMesh, band.mesh);
    band.mesh.geometry.dispose();
    band.material.uniforms.uMap.value.dispose();
    band.material.dispose();
    band.depthMaterial.uniforms.uMask?.value?.dispose?.();
    band.depthMaterial.dispose();
  }

  // Swaps in a complete set, so the sky never shows a half-changed weather.
  function showCloudBands(bands) {
    cloudBands.forEach(disposeCloudBand);
    cloudBands = bands;
    for (const band of bands) cloudGroup.add(band.depthMesh, band.mesh);
  }

  function rebuildClouds(images) {
    if (!cloudGroup || !images.length) return;
    dropPendingClouds();
    lastCloudBucket = currentCloudBucket();
    showCloudBands(CLOUD_RADII.map((_, index) => buildCloudBand(images, index)));
    debugLog(`cloud domes rebuilt for weather bucket ${lastCloudBucket} · hard overlap masking active`);
  }

  // Changing weather repaints three 2048x1024 atlases, ~150 ms in one frame and
  // just as often underground or indoors. One band is painted per frame while
  // the old set stays up; a further change of weather starts over.
  let pendingClouds = null; // { bucket, bands }
  function dropPendingClouds() {
    pendingClouds?.bands.forEach(disposeCloudBand);
    pendingClouds = null;
  }
  function advanceCloudRebuild(images) {
    const bucket = currentCloudBucket();
    if (bucket === lastCloudBucket) { dropPendingClouds(); return; }
    if (!cloudGroup || !images.length) return;
    if (pendingClouds?.bucket !== bucket) { dropPendingClouds(); pendingClouds = { bucket, bands: [] }; }
    pendingClouds.bands.push(buildCloudBand(images, pendingClouds.bands.length));
    if (pendingClouds.bands.length < CLOUD_RADII.length) return;
    const { bands } = pendingClouds;
    pendingClouds = null;
    lastCloudBucket = bucket;
    showCloudBands(bands);
    debugLog(`cloud domes rebuilt for weather bucket ${lastCloudBucket} · hard overlap masking active`);
  }

  function buildCloudBand(images, index) {
    const radius = CLOUD_RADII[index];
    const atlas = createCloudAtlas(images, index);
    const texture = new deps.THREE.CanvasTexture(atlas); texture.wrapS = deps.THREE.RepeatWrapping; texture.wrapT = deps.THREE.ClampToEdgeWrapping; texture.minFilter = deps.THREE.LinearFilter; texture.magFilter = deps.THREE.LinearFilter; texture.generateMipmaps = false; texture.needsUpdate = true; // Avoid derivative-driven mip selection at the longitude wrap becoming a one-pixel cloud seam.
    const geometry = new deps.THREE.SphereGeometry(radius, 64, 36); // Shared by this band's invisible depth mask and visible cloud shell.
    const erodedMask = erodedCloudMasks ? buildErodedCloudMaskTexture(atlas) : null;
    const depthMaterial = erodedMask ? makeErodedCloudDepthMaskMaterial(erodedMask) : makeCloudDepthMaskMaterial(texture);
    const depthMesh = new deps.THREE.Mesh(geometry, depthMaterial);
    const material = makeCloudMaterial(texture);
    const mesh = new deps.THREE.Mesh(geometry, material);
    setSkyLayerDepth(depthMaterial, CLOUD_DEPTH_NDC[index]);
    setSkyLayerDepth(material, CLOUD_DEPTH_NDC[index]);
    depthMesh.name = `hobunji_cloud_depth_mask_${index}`;
    depthMesh.frustumCulled = false;
    depthMesh.renderOrder = (erodedCloudMasks ? CLOUD_DEPTH_MASK_RENDER_ORDER : -850) + index; // Nearest band first, after every opaque world mesh (see the constant).
    depthMesh.layers.set(0);
    depthMesh.userData.hobunjiNoOutline = true;
    depthMesh.userData.noOutline = true; // Used by any generic outline traversal to keep this invisible occlusion shell out of auxiliary edge passes.
    mesh.frustumCulled = false;
    mesh.renderOrder = -800 + index;
    mesh.layers.set(0);
    mesh.userData.hobunjiNoOutline = true;
    mesh.userData.noOutline = true; // Visible cloud art owns its authored PNG edges; sphere topology must never become an outline source.
    mesh.userData.hobunjiDepthReplayInert = true; // depthWrite:false shell; HeldObjectRenderOrder leaves it out of colorless depth replays (the depth mask above stays in).
    return { depthMesh, depthMaterial, mesh, material, speed: CLOUD_SPEEDS[index], offset: index * 0.173 };
  }

  function buildRoot() {
    const THREE = deps.THREE; root = new THREE.Group(); root.name = 'hobunji_dynamic_skydome'; skyMaterial = makeSkyMaterial();
    // The camera sits inside every shell, so a bounding-sphere test never rejects them and each reticle scan paid ~32k
    // triangle tests for hits beyond its 40-unit ceiling (shells are r176-198). The aim walk prunes this whole subtree.
    root.userData.interactionAimIgnore = true;
    const skyMesh = new THREE.Mesh(new THREE.SphereGeometry(SKY_RADIUS, 64, 36), skyMaterial); skyMesh.frustumCulled = false; skyMesh.renderOrder = -1000;
    skyMesh.layers.set(0); skyMesh.userData.hobunjiNoOutline = true; skyMesh.userData.noOutline = true; skyMesh.userData.hobunjiDepthReplayInert = true; // Keeps the background shell explicitly out of every geometry-outline auxiliary layer.
    cloudGroup = new THREE.Group(); cloudGroup.name = 'hobunji_cloud_domes'; celestialGroup = new THREE.Group(); celestialGroup.name = 'hobunji_celestial_sprites'; root.add(skyMesh, celestialGroup, cloudGroup);
  }

  async function loadAssets() {
    if (assetsLoading || assetsReady) return; assetsLoading = true;
    try {
      const [sun, moon, ...clouds] = await Promise.all([loadImage(`${ASSET_BASE}sun.png`), loadImage(`${ASSET_BASE}moon.png`), ...CLOUD_NAMES.map(name => loadImage(`${ASSET_BASE}${name}`))]);
      sourceMoonImage = moon; sunPack = makeCelestialPack(sun, 'sun'); moonPack = makeCelestialPack(moon, 'moon'); lastMoonDay = lunarDay(); rebuildClouds(clouds); root.userData.cloudImages = clouds; assetsReady = true;
      debugLog('runtime skydome assets ready: 3 cloud bands, luminous unoutlined sun, phase-masked luminous moon, dense halo stars');
    } catch (error) { debugLog(`asset load failed: ${error?.message || error}`, 'warn'); }
    finally { assetsLoading = false; }
  }

  function attachToScene() {
    const scene = deps?.getActiveScene?.(); if (!scene || scene === activeScene) return; activeScene?.remove(root); scene.add(root); activeScene = scene;
  }

  function syncScreenSkyUniforms() {
    const uniforms = skyMaterial?.uniforms; // Acts as the authoritative per-frame camera/viewport state copied to all cloud-shell materials.
    if (!uniforms?.uSkyResolution || !uniforms?.uSkyProjectionScale) return;
    const renderer = deps?.renderer || window.__hobunjiGameRenderer; // Supplies the actual drawing-buffer dimensions so gl_FragCoord maps correctly at any DPR.
    const resolution = uniforms.uSkyResolution.value; // Reused Vector2 avoids allocating a size object every sky update.
    if (renderer?.getDrawingBufferSize) renderer.getDrawingBufferSize(resolution);
    else resolution.set(
      Math.max(1, Number(renderer?.domElement?.width) || Number(window.innerWidth) || 1),
      Math.max(1, Number(renderer?.domElement?.height) || Number(window.innerHeight) || 1)
    );
    const projection = deps?.camera?.projectionMatrix?.elements; // Provides the current perspective X/Y scale used to reconstruct each pixel's view ray.
    uniforms.uSkyProjectionScale.value.set(
      Math.max(0.000001, Math.abs(Number(projection?.[0]) || 1)),
      Math.max(0.000001, Math.abs(Number(projection?.[5]) || 1))
    );
    const matrixWorld = deps?.camera?.matrixWorld?.elements; // Used to derive the camera's current world-forward longitude without allocating a Vector3 every frame.
    const matrixX = Number(matrixWorld?.[8]);
    const matrixZ = Number(matrixWorld?.[10]);
    const forwardX = Number.isFinite(matrixX) ? -matrixX : 0;
    const forwardZ = Number.isFinite(matrixZ) ? -matrixZ : -1;
    uniforms.uSkyCenterU.value = Math.atan2(forwardZ, -forwardX) / (Math.PI * 2);
    cloudBands.forEach(band => {
      band.material?.uniforms?.uSkyResolution?.value?.copy(resolution);
      band.material?.uniforms?.uSkyProjectionScale?.value?.copy(uniforms.uSkyProjectionScale.value);
      if (band.material?.uniforms?.uSkyCenterU) band.material.uniforms.uSkyCenterU.value = uniforms.uSkyCenterU.value;
      band.depthMaterial?.uniforms?.uSkyResolution?.value?.copy(resolution);
      band.depthMaterial?.uniforms?.uSkyProjectionScale?.value?.copy(uniforms.uSkyProjectionScale.value);
      if (band.depthMaterial?.uniforms?.uSkyCenterU) band.depthMaterial.uniforms.uSkyCenterU.value = uniforms.uSkyCenterU.value;
    });
  }

  function updateSkyColors(hour) {
    if (!skyMaterial) return;
    const THREE = deps.THREE;
    const light = timeLightingState(hour);
    const night = nightFactor(hour);
    const overcast = currentOvercastLevel();
    const skyLerp = smoothstep(OVERCAST_SKY_START, 1, overcast);
    const c = skyColorScratch || (skyColorScratch = { // Per-frame path: reuse colors instead of allocating ten each frame.
      base: new THREE.Color(), top: new THREE.Color(), mid: new THREE.Color(), bottom: new THREE.Color(),
      dayTop: new THREE.Color(0x315d96), dayMid: new THREE.Color(0x7da9ca), dayBottom: new THREE.Color(0xc39774),
      overTop: new THREE.Color(OVERCAST_SKY_COLORS.top), overMid: new THREE.Color(OVERCAST_SKY_COLORS.mid), overBottom: new THREE.Color(OVERCAST_SKY_COLORS.bottom),
    });
    const base = c.base.setRGB(light.r / 255, light.g / 255, light.b / 255);
    const top = c.top.copy(base).lerp(c.dayTop, 0.52 * (1 - night));
    const mid = c.mid.copy(base).lerp(c.dayMid, 0.62 * (1 - night));
    const bottom = c.bottom.copy(base).lerp(c.dayBottom, 0.34 * (1 - night));
    top.lerp(c.overTop, skyLerp);
    mid.lerp(c.overMid, skyLerp);
    bottom.lerp(c.overBottom, skyLerp);
    skyMaterial.uniforms.uTop.value.copy(top);
    skyMaterial.uniforms.uMid.value.copy(mid);
    skyMaterial.uniforms.uBottom.value.copy(bottom);
    skyMaterial.uniforms.uNight.value = night; skyMaterial.uniforms.uStars.value = starVisibility(night);
  }

  function updateCelestialPack(pack, kind, uv, opacity, illumination = 1) {
    if (!pack) return;
    const pos = uvToSphere(uv.u, uv.v, CELESTIAL_RADIUS), image = pack.image, ratio = (image.naturalWidth || image.width) / Math.max(1, image.naturalHeight || image.height);
    const h = kind === 'sun' ? SUN_SIZE : MOON_SIZE, w = h * ratio;
    const bodyLight = kind === 'sun' ? 0.72 : 0.82;
    const glowStrength = kind === 'sun' ? 0.58 : 0.52;
    const visibleIllumination = kind === 'sun' ? 1 : illumination;
    pack.sprite.position.copy(pos); pack.selfLight.position.copy(pos); pack.glow.position.copy(pos);
    pack.sprite.scale.set(w, h, 1); pack.selfLight.scale.set(w, h, 1); pack.glow.scale.set(w * (kind === 'sun' ? 5.2 : 5.8), h * (kind === 'sun' ? 5.2 : 5.8), 1);
    pack.sprite.material.opacity = opacity;
    pack.selfLight.material.opacity = clamp(opacity * visibleIllumination * bodyLight, 0, 0.96);
    pack.glow.material.opacity = clamp(opacity * visibleIllumination * glowStrength, 0, 0.78);
    if (kind === 'sun') pack.selfLight.material.color.setRGB(1, 0.88, 0.58); else pack.selfLight.material.color.setRGB(0.72, 0.84, 1);
  }

  function updateClouds(dt, sunUv, moonUv, sunOpacity, moonOpacity, moonIllumination) {
    const effectiveCover = lerp(CLEAR_CLOUD_COVER, 1, currentOvercastLevel());
    const brightness = lerp(1.08, 0.72, effectiveCover);
    cloudBands.forEach(band => {
      band.offset = mod(band.offset + dt * band.speed, 1);
      const u = band.material.uniforms;
      u.uOffset.value.set(band.offset, 0);
      u.uBrightness.value = brightness;
      u.uOpacity.value = 0.90;
      u.uSunUV.value.set(sunUv.u, sunUv.v);
      u.uSunLight.value = 1.75 * sunOpacity;
      u.uMoonUV.value.set(moonUv.u, moonUv.v);
      u.uMoonLight.value = 0.58 * moonOpacity * moonIllumination;
      band.depthMaterial.uniforms.uOffset.value.set(band.offset, 0);
    });
  }

  function init(injectedDeps) {
    if (deps) return; deps = injectedDeps; overcastLevel = rawOvercastLevel(); overcastInitialized = true; buildRoot(); attachToScene(); loadAssets(); debugLog(`24-hour sky init · clock ${DAY_ROLLOVER_HOUR}:00→${DAY_ROLLOVER_HOUR}:00 · full moon day 14/28`);
  }

  function update(dt = 0) {
    if (!deps || !root) return;
    const safeDt = Math.max(0, Number(dt) || 0);
    advanceOvercast(safeDt);
    const hour = getHour(); // Keeps sky colors and celestial positioning on the same frame clock.
    attachToScene(); root.position.copy(deps.camera.position); syncScreenSkyUniforms(); updateSkyColors(hour);
    const sunUv = sunUvForHour(hour), moonUv = moonUvForHour(hour), sunOpacity = celestialOpacity('sun', hour), moonOpacity = celestialOpacity('moon', hour), moonIllumination = lunarIllumination();
    updateCelestialPack(sunPack, 'sun', sunUv, sunOpacity, 1); updateCelestialPack(moonPack, 'moon', moonUv, moonOpacity, moonIllumination); updateClouds(safeDt, sunUv, moonUv, sunOpacity, moonOpacity, moonIllumination);
    if (assetsReady) advanceCloudRebuild(root.userData.cloudImages || []); if (assetsReady && lunarDay() !== lastMoonDay) rebuildMoon();
    const lanternActive = fullDayLightingState().a >= LANTERN_ACTIVATION_ALPHA;
    if (lanternActive !== lastLanternActive) {
      lastLanternActive = lanternActive;
      debugLog(`ambient lantern threshold ${lanternActive ? 'active' : 'inactive'} · overlay ${fullDayLightingState().a.toFixed(2)} · overcast ${currentOvercastLevel().toFixed(2)}`);
    }
    const hourBucket = Math.floor(hour); if (hourBucket !== lastLoggedHourBucket && (hourBucket === 0 || hourBucket === 6 || hourBucket === 18 || hourBucket === 22)) { lastLoggedHourBucket = hourBucket; debugLog(`hour ${String(hourBucket).padStart(2, '0')}:00 · stars ${starVisibility().toFixed(2)} · moon ${lunarPhaseName()} ${Math.round(moonIllumination * 100)}%`); }
  }

  function applyPredawnLightingCorrection() {
    if (!weatherDeps?.lctx || !weatherDeps?.getThreeRect) return; const hour = getHour(); if (hour < 4.5 || hour >= 6) return;
    const strength = smoothstep(4.5, 6, hour) * 0.18; // Used to soften WeatherFX's legacy 22:00-night plateau into the new pre-dawn color ramp without replacing its lantern/light masks.
    const rect = weatherDeps.getThreeRect(), ctx = weatherDeps.lctx; ctx.save(); ctx.globalCompositeOperation = 'screen'; ctx.fillStyle = `rgba(80,55,105,${strength})`; ctx.fillRect(0, 0, rect.width, rect.height); ctx.restore();
  }

  function installWeatherHook() {
    if (!window.WeatherFX || window.WeatherFX.__fullDaySkyHooked) return;
    const originalInit = window.WeatherFX.init;
    const originalDraw = window.WeatherFX.drawLightingOverlay;
    const originalGetLightingState = window.WeatherFX.getLightingState;
    window.WeatherFX.init = function (injectedDeps) { weatherDeps = injectedDeps; return originalInit.call(this, injectedDeps); };
    window.WeatherFX.drawLightingOverlay = function (...args) { const result = originalDraw.apply(this, args); applyPredawnLightingCorrection(); return result; };
    window.WeatherFX.getLightingState = function () { return deps ? fullDayLightingState() : originalGetLightingState.call(this); };
    window.WeatherFX.__fullDaySkyHooked = true;
  }

  function installRainHook() {
    if (!window.RainPlanes || window.RainPlanes.__skyDomeHooked) return;
    const originalInit = window.RainPlanes.init;
    const originalUpdate = window.RainPlanes.update;
    window.RainPlanes.init = function (injectedDeps) { const result = originalInit.call(this, injectedDeps); init(injectedDeps); return result; };
    window.RainPlanes.update = function (dt) { const result = originalUpdate.call(this, dt); update(dt); return result; };
    window.RainPlanes.__skyDomeHooked = true;
  }

  function getDebugState() {
    const lighting = fullDayLightingState();
    return { initialized: !!deps, assetsReady, activeScene: activeScene?.name || activeScene?.uuid || null, hour: getHour(), rawDay: deps?.calendar?.day ?? null, dayOfMonth: lunarDay(), moonPhase: lunarPhaseName(), moonIllumination: lunarIllumination(), stars: starVisibility(), cloudCover: currentCloudCover(), cloudBucket: currentCloudBucket(), overcastTarget: rawOvercastLevel(), overcast: currentOvercastLevel(), overcastDarkness: lighting.overcastDarkness, weatherDarknessAddedAlpha: lighting.weatherDarknessAddedAlpha, ambientOverlayAlpha: lighting.a, lanternActivationStrength: lighting.lanternActivation, lanternActive: lighting.a >= LANTERN_ACTIVATION_ALPHA, lanternActivationAlpha: LANTERN_ACTIVATION_ALPHA, lanternFullAlpha: LANTERN_FULL_ALPHA, effectiveDaySeconds: window.CalendarSystem?.constants?.TARGET_DAY_LENGTH_SECONDS ?? null, dayRolloverHour: DAY_ROLLOVER_HOUR, clockHookReady: !!window.CalendarSystem?.getClockDebug, cloudOverlapMasking: true, distantBackgroundsInFrontOfSky: true, cloudDepthNdc: [...CLOUD_DEPTH_NDC], celestialDepthNdc: CELESTIAL_DEPTH_NDC, skyFaceIndependentScreenMapping: true, skyLongitudeSeamUnwrapped: true, cloudMipSeamSuppressed: true, skyResolution: skyMaterial?.uniforms?.uSkyResolution?.value ? `${Math.round(skyMaterial.uniforms.uSkyResolution.value.x)}x${Math.round(skyMaterial.uniforms.uSkyResolution.value.y)}` : null, cloudMaskInsetPx: CLOUD_OCCLUSION_INSET_PX, cloudDepthErosionPx: CLOUD_DEPTH_EROSION_PX, cloudDepthMaskCount: cloudBands.filter(band => !!band.depthMesh).length, erodedCloudMasks: cloudBands.filter(band => !!band.depthMaterial?.uniforms?.uMask).length, cloudDepthMaskRenderOrder: cloudBands[0]?.depthMesh?.renderOrder ?? null, skyRadius: SKY_RADIUS, celestialRadius: CELESTIAL_RADIUS, cameraFar: deps?.camera?.far ?? null, oversizedCelestialGlowDisabled: false, celestialNoOutline: true, celestialAzimuthOffsetU: CELESTIAL_AZIMUTH_OFFSET_U, sunUv: sunUvForHour(), moonUv: moonUvForHour() };
  }

  installWeatherHook(); installRainHook(); // The 24-hour clock and its natural speed now live in CalendarSystem (no init/time01 patch here).
  function setErodedCloudMasks(enabled = true) {
    erodedCloudMasks = enabled !== false;
    if (assetsReady) rebuildClouds(root?.userData?.cloudImages || []);
    return erodedCloudMasks;
  }

  window.HobunjiSkyDome = { init, update, getDebugState,
    getSceneRoot: scene => root?.parent === scene ? root : null, // Draw diagnostics can look up the existing dome without traversing the scene.
 setErodedCloudMasks, erodeCloudAlpha, getLightingState: fullDayLightingState, getOvercastStrength: currentOvercastLevel, getLanternActivationStrength: lanternActivationStrength, lunarIllumination, lunarPhaseName };
})();