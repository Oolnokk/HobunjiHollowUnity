(() => {
  'use strict';

  // Honeyfuzzle swarm renderer. A honeyfuzzle "creature" (wild, farmed or
  // companion) is one gameplay entity whose presentation is a loose swarm of
  // hummingbird-like members. Hummingbirds never perch, so there is no idle/
  // run state: members blend the three fly poses continuously, with three
  // phase-offset groups to simulate the translucent blur of hummingbird wings.
  // Members drift/roll deterministically (a pure function
  // of swarm seed + time + speed), and a per-member "lead" value makes some
  // members run ahead of the swarm's heading and others trail it.
  //
  // Cost model: three lightweight InstancedMeshes sharing one material and a shared
  // six-cell atlas (three fly poses, tail, spectacles, and untinted eyes). The fragment shader
  // blends the wing poses and composites/tints tail BELOW body, spectacles
  // ABOVE it. Only one time uniform and the existing N pose matrices change
  // per frame; no per-member canvas or texture uploads. The avatarRef returned by buildAvatar is shaped like the one
  // PNGPlaneAvatar.buildAnimalPlaneAvatarModel returns so game.js's creature
  // loop (position/rotation/tint/dispose) drives it unchanged; frontPlane is
  // the pivot group that loop yaws toward the camera-relative facing.

  const FRAME_URLS = Object.freeze([
    'assets/creaturesprites/honeyfuzzle_fly1.png',
    'assets/creaturesprites/honeyfuzzle_fly2.png',
    'assets/creaturesprites/honeyfuzzle_fly3.png',
  ]);
  const PATTERN_URLS = Object.freeze([
    'assets/creaturesprites/patterns/honeyfuzzle_tailfeathers.png',
    'assets/creaturesprites/patterns/honeyfuzzle_spectacles.png',
  ]); // Always load the anatomical tail and optional spectacles just once for every swarm.
  const EYE_URL = 'assets/creaturesprites/honeyfuzzle_eyes.png'; // Untinted anatomy shared by every flight pose and genotype.
  const ATLAS_COLS = 3, ATLAS_ROWS = 2; // Six sprites in a 3x2 grid.
  // The atlas stores only the union of opaque pixels across all six sprites
  // (TRIM, in source pixels) pre-filtered down to CELL_W x CELL_H, plus a
  // transparent GUTTER around every cell so bilinear filtering never bleeds
  // neighbouring sprites. Birds are only a few dozen screen pixels wide and the
  // texture has no mipmaps, so sampling the 478x399 originals directly aliased
  // and shimmered; the small pre-filtered atlas is both sharper and ~8x lighter.
  const TRIM = Object.freeze({ x: 40, y: 58, w: 438, h: 300 });
  const CELL_W = 176, CELL_H = 120, GUTTER = 3;
  const STRIDE_W = CELL_W + GUTTER * 2, STRIDE_H = CELL_H + GUTTER * 2; // Per-cell footprint; origins land exactly on 1/3 and 1/2 UV steps.
  const ATLAS_W = STRIDE_W * ATLAS_COLS, ATLAS_H = STRIDE_H * ATLAS_ROWS;
  const FRAME_UP = 0, FRAME_MID = 1, FRAME_DOWN = 2;
  const WING_CYCLE = Object.freeze([FRAME_UP, FRAME_MID, FRAME_DOWN, FRAME_MID]); // up -> mid -> down -> mid
  const THIRD_STEP_OFFSETS = Object.freeze([0, 1, 2]); // Each third of the swarm sits at a different point of the 4-step cycle.
  const WING_TICK_MS = 55; // Legacy wing-step helper retained for older callers/tests.
  const FLUTTER_HZ = 7; // Base pedal speed in turns/s. The fastest pose runs at 1.25x (8.75 Hz), still below the 15 Hz Nyquist limit of 30 FPS devices; the ghosted fly poses imply the faster actual wingbeat.
  // Each of the three fly poses is a "pedal": its blend weight wheels two full
  // turns one way, then two turns back, repeating. Same cycle for all three, at
  // different rates. Rates x FLUTTER_HZ/4 x WING_T_WRAP must be whole numbers so
  // the wrapped clock never jumps (0.75*1.75*64 = 84, 1.0 -> 112, 1.25 -> 140).
  const PEDAL_RATES = Object.freeze([0.75, 1.0, 1.25]);
  const PEDAL_TURNS = 2; // Full turns before the direction reverses.
  const WING_T_WRAP = 64; // Seconds; the wing clock wraps here to stay float-precise in long sessions.
  const DEFAULT_MEMBER_COUNT = 24; // Legacy nominal single-layer count, used to derive the reduced three-layer population.
  const POSE_UPDATE_MS = 0; // Legacy export: poses are now evaluated on the GPU every frame, so there is no CPU refresh interval.
  const CENTRAL_DENSITY = 1 / 3; // Main plane uses one third the former density.
  const SIDE_DENSITY = 1 / 3; // Each visual-only side plane uses one third the main plane's density.
  const SIDE_DEPTH_FACTOR = 0.65; // Side plane local ±Z separation in bird-width units.
  // The new fly1/2/3 and both authored patterns are already cropped to the
  // SAME 478x399 coordinates. Cropping with the legacy 500x500 inset would
  // cut off wings and tails and even make the atlas load fail.
  const CROP = Object.freeze({ x: 0, y: 0, w: 478, h: 399 });
  const MEMBER_ASPECT = CROP.h / CROP.w;
  const DEPTH_STEP = 0.003; // Small per-bird Z separation (scaled by cloud tightness) to avoid z fighting inside one plane.

  const TAU = Math.PI * 2;
  const GOLDEN_ANGLE = 2.399963229728653;

  // ---- pure, THREE-free helpers (unit-tested headlessly) ------------------

  function hashUnit(seed, salt) { // Deterministic 0..1 value; no Math.random so a swarm looks the same every time.
    let h = (Math.imul(seed | 0, 374761393) + Math.imul(salt | 0, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  function seedFromString(text) {
    let h = 2166136261 >>> 0;
    const s = String(text || 'honeyfuzzle');
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
    return h | 0;
  }

  function wingStep(nowMs) { return Math.floor(Math.max(0, nowMs) / WING_TICK_MS); }

  function memberFrame(memberIndex, step) { // Frame index 0=up 1=mid 2=down for one member on one shared tick.
    const offset = THIRD_STEP_OFFSETS[memberIndex % THIRD_STEP_OFFSETS.length];
    return WING_CYCLE[(((step + offset) % WING_CYCLE.length) + WING_CYCLE.length) % WING_CYCLE.length];
  }

  // Bee-style motion. Each member is a darting hoverer, not a glider: it holds
  // near a point, zips to a new random point inside the cloud, holds again, and
  // faces whichever way it last darted. Every member has its own dart period and
  // phase, so at any instant some are mid-zip and some are hovering, and the cloud
  // as a whole stays put and breathes. Points come from a hash of
  // (seed, member, dart index), so the motion is deterministic and needs no state.
  const DART_MIN_S = 0.28, DART_SPAN_S = 0.5; // Per-member time between darts.
  const DART_TRAVEL_FRACTION = 0.4; // Share of each period spent moving; the rest is a hover.

  function dartPoint(seed, member, dartIndex, spread, out) {
    const salt = member * 7919 + dartIndex * 104729;
    const angle = hashUnit(seed, 1000 + salt) * TAU;
    const radius = spread * Math.pow(hashUnit(seed, 2000 + salt), 0.75); // Biased toward the middle so the cloud reads dense.
    out.x = Math.cos(angle) * radius;
    out.y = Math.sin(angle) * radius * 0.7;
    return out;
  }

  const _dartA = { x: 0, y: 0 }, _dartB = { x: 0, y: 0 };

  // Fills out = {x, y, roll, scale, flip} (pivot-local: -x is the swarm's heading,
  // y is up; flip is +1 when the member faces image-left, -1 when mirrored to face
  // right). `spread` is the cloud radius in world units, `speed01` the swarm's
  // smoothed travel speed (0 hover .. 1 full run).
  function memberPose(seed, memberIndex, count, nowMs, speed01, spread, out) {
    const i = memberIndex;
    const t = nowMs / 1000;
    const period = DART_MIN_S + DART_SPAN_S * hashUnit(seed, 100 + i);
    const phase = hashUnit(seed, 200 + i);
    const progress = t / period + phase;
    const dartIndex = Math.floor(progress);
    const f = progress - dartIndex;
    const travel = Math.min(1, f / DART_TRAVEL_FRACTION);
    const u = 1 - (1 - travel) * (1 - travel); // Fast start, soft stop: a zip then a hover.
    const breathe = 1 + 0.12 * Math.sin(t * 1.7 + hashUnit(seed, 11) * TAU); // The whole cloud slowly swells and tightens.
    dartPoint(seed, i, dartIndex, spread, _dartA);
    dartPoint(seed, i, dartIndex + 1, spread, _dartB);
    const buzz = spread * 0.035;
    const buzzW = 38 + 22 * hashUnit(seed, 300 + i), buzzP = hashUnit(seed, 400 + i) * TAU;
    // lead in [-1, 1]: >0 runs ahead of the swarm's heading, <0 trails behind it.
    const lead = hashUnit(seed, 800 + i) * 2 - 1;
    const stretch = spread * (1.0 + 0.7 * Math.abs(lead));
    const tight = 1 - Math.min(1, speed01) * 0.15; // Tighten the cloud slightly while travelling.
    out.x = (_dartA.x + (_dartB.x - _dartA.x) * u) * breathe * tight + Math.sin(t * buzzW + buzzP) * buzz
      - lead * speed01 * stretch; // -x is forward (the art faces image-left).
    out.y = (_dartA.y + (_dartB.y - _dartA.y) * u) * breathe * tight + Math.cos(t * buzzW * 0.83 + buzzP) * buzz;
    // Face the last dart's direction; a travelling swarm mostly faces forward.
    const dx = _dartB.x - _dartA.x, dy = _dartB.y - _dartA.y;
    out.flip = speed01 > 0.5 ? 1 : (dx < 0 ? 1 : -1);
    const tilt = dy / (spread * 1.4 + 1e-6) * (1 - u * u); // Nose follows the zip, then levels off while hovering.
    out.roll = -out.flip * tilt * 0.9 + Math.sin(t * 9 + buzzP) * 0.1 + out.flip * speed01 * 0.2;
    out.scale = 0.88 + hashUnit(seed, 900 + i) * 0.24;
    return out;
  }

  // ---- shared atlas (loaded once for the whole page) ----------------------

  let _atlas = null; // { canvas, texture } once ready
  let _atlasPromise = null;
  let _lastAtlasError = null; // Exposed by debugSnapshot for mobile diagnosis of failed essential flight sprites or atlas initialization.
  let _atlasWarnings = []; // Optional marking assets may fail without hiding the entire swarm; warnings expose which overlays are missing.
  const _pendingMaterials = new Set();
  let _linkedWildOrCompanions = 0; // Mobile diagnostics count successful actor-to-swarm genotype bindings.

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous'; // Must precede src or the canvas is tainted (see AGENTS.md).
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('honeyfuzzle frame failed to load: ' + url));
      img.src = url;
    });
  }

  function ensureAtlas(THREE) {
    if (_atlas) return Promise.resolve(_atlas);
    if (_atlasPromise) return _atlasPromise;
    const assetWarnings = []; // Tracks failed optional marking sprites while the three essential flight poses remain required.
    const baseImages = FRAME_URLS.map(loadImage); // If any required flight sprite fails, do not cache a partial animation.
    const patternImages = PATTERN_URLS.map(url => loadImage(url).catch(error => {
      assetWarnings.push(String(error?.message || error));
      return null; // Missing spectacles/tail art must not turn every honeyfuzzle invisible.
    }));
    const eyeImage = loadImage(EYE_URL); // Eyes are required, unlike optional genetic markings.
    _atlasPromise = Promise.all([...baseImages, ...patternImages, eyeImage]).then(images => {
      const canvas = document.createElement('canvas');
      canvas.width = ATLAS_W;
      canvas.height = ATLAS_H;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('honeyfuzzle atlas canvas has no 2D context');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      images.forEach((img, index) => {
        if (!img) return; // Transparent placeholder for an unavailable optional overlay.
        if (img.width < CROP.x + CROP.w || img.height < CROP.y + CROP.h) {
          throw new Error('honeyfuzzle sprite too small for common crop: ' + [...FRAME_URLS, ...PATTERN_URLS, EYE_URL][index]);
        }
        // The three flight bodies occupy canvas row 1 (GPU UV bottom).
        // The tail, spectacles, and untinted eyes occupy row 0 (GPU UV top).
        const atlasCol = index < FRAME_URLS.length ? index : index - FRAME_URLS.length;
        const atlasRow = index < FRAME_URLS.length ? 1 : 0;
        ctx.drawImage(img, TRIM.x, TRIM.y, TRIM.w, TRIM.h, atlasCol * STRIDE_W + GUTTER, atlasRow * STRIDE_H + GUTTER, CELL_W, CELL_H);
      });
      const surface = window.HobunjiSpritePngSurface;
      const texture = surface?.makeCanvasTexture
        ? surface.makeCanvasTexture(THREE, canvas, 'honeyfuzzle_wing_atlas')
        : new THREE.CanvasTexture(canvas);
      _atlas = { canvas, texture };
      _lastAtlasError = null;
      _atlasWarnings = assetWarnings;
      for (const warning of assetWarnings) window.__farmLog?.(`[honeyfuzzle] optional overlay unavailable: ${warning}`, 'warn');
      for (const material of _pendingMaterials) { material.map = texture; material.needsUpdate = true; }
      _pendingMaterials.clear();
      return _atlas;
    }).catch(error => { _atlasPromise = null; _lastAtlasError = String(error?.message || error); window.__farmLog?.(`[honeyfuzzle] ${_lastAtlasError}`, 'warn'); throw error; });
    return _atlasPromise;
  }

  // Recolor and layer expression are per-swarm uniforms; all six sprites
  // stay in the shared atlas, including the always-visible tail under the
  // bird. Unexpressed tail genes use the primary body color, never vanish.
  const BODY_LUMINANCE = 0.62;
  function expressed(layer, tint) {
    return !!layer && !!tint && layer.enabled !== false && (layer.copies == null || Number(layer.copies) > 0);
  }
  function appearanceColors(color, genotype) {
    const base = color || genotype?.base?.color || null;
    const tail = genotype?.tailfeathers || genotype?.tailfeather; // Accept legacy/singular authoring data without multiplying genetic slots.
    const secondary = genotype?.secondary?.color || tail?.color || genotype?.spectacles?.color || base; // First pattern supplies B for old swarm data.
    const distinctTail = expressed(tail, secondary); // Pattern presence no longer depends on a redundant color mirror.
    const tailColor = distinctTail ? secondary : base;
    const spectaclesColor = expressed(genotype?.spectacles, secondary) ? secondary : null;
    return { base, tailColor, spectaclesColor, distinctTail };
  }

  const MAP_FRAGMENT = `
#ifdef USE_MAP
  vec2 uv = vUv;
  vec4 fly1 = mapTexelToLinear( texture2D( map, uv ) );
  vec4 fly2 = mapTexelToLinear( texture2D( map, uv + vec2( 0.3333333, 0.0 ) ) );
  vec4 fly3 = mapTexelToLinear( texture2D( map, uv + vec2( 0.6666667, 0.0 ) ) );
  // Weights wheel like pedals (two turns each way, per-pose rates, see vertex
  // shader); all three poses contribute
  // every frame. Aligned bodies stay solid, disjoint wings become soft trails.
  vec3 weights = vec3( 0.4 ) + 0.16 * cos( vSweep + vWingOffset * 2.0943951 + vec3( 0.0, 2.0943951, 4.1887902 ) );
  weights /= weights.x + weights.y + weights.z;
  float flyAlpha = dot( vec3( fly1.a, fly2.a, fly3.a ), weights );
  vec3 flyColor = ( fly1.rgb * fly1.a * weights.x +
                    fly2.rgb * fly2.a * weights.y +
                    fly3.rgb * fly3.a * weights.z ) / max( flyAlpha, 0.0001 );
  vec4 body = tintHoneyfuzzle( vec4( flyColor, flyAlpha ), uBody, uUse );
  vec4 tail = tintHoneyfuzzle(
    mapTexelToLinear( texture2D( map, uv + vec2( 0.0, 0.5 ) ) ), uTailColor, uTailUse );
  vec4 composed = overlayHoneyfuzzle( body, tail ); // The tail is behind all body/fly pixels.
  if ( uSpectaclesUse > 0.5 ) {
    vec4 spectacles = tintHoneyfuzzle(
      mapTexelToLinear( texture2D( map, uv + vec2( 0.3333333, 0.5 ) ) ), uSpectaclesColor, 1.0 );
    composed = overlayHoneyfuzzle( spectacles, composed );
  }
  vec4 eyes = mapTexelToLinear( texture2D( map, uv + vec2( 0.6666667, 0.5 ) ) );
  composed = overlayHoneyfuzzle( eyes, composed ); // Eyes are always visible above body coloration and spectacles.
  diffuseColor *= composed;
#endif
`;

  const HONEYFUZZLE_SHADER_HELPERS = `
uniform vec3 uBody;
uniform float uUse;
uniform vec3 uTailColor;
uniform float uTailUse;
uniform vec3 uSpectaclesColor;
uniform float uSpectaclesUse;
varying float vWingOffset;
varying vec3 vSweep;
vec4 tintHoneyfuzzle( vec4 pixel, vec3 target, float enabled ) {
  if ( enabled < 0.5 ) return pixel;
  float lum = dot( pixel.rgb, vec3( 0.299, 0.587, 0.114 ) );
  float coat = smoothstep( 0.15, 0.35, lum ); // Protect outline, feet, beak and pupils.
  float ratio = lum / 0.62;
  vec3 tint = target * min( ratio, 1.0 ) +
    ( vec3( 1.0 ) - target ) * clamp( ( ratio - 1.0 ) * 0.9, 0.0, 1.0 );
  pixel.rgb = mix( pixel.rgb, max( tint, vec3( 0.09 ) ), coat );
  return pixel;
}
vec4 overlayHoneyfuzzle( vec4 foreground, vec4 background ) {
  float alpha = foreground.a + background.a * ( 1.0 - foreground.a );
  vec3 rgb = ( foreground.rgb * foreground.a +
    background.rgb * background.a * ( 1.0 - foreground.a ) ) / max( alpha, 0.0001 );
  return vec4( rgb, alpha );
}
`;

  // GPU port of memberPose(): the same darting-hoverer motion, evaluated per
  // vertex every frame from static per-instance attributes and a few uniforms.
  // Smooth at any frame rate and zero per-frame CPU matrix work.
  const MOTION_VERTEX_DECL = `
attribute float aFrame;
attribute vec4 aMotionA; // dart period (s), dart phase, buzz rad/s, buzz phase
attribute vec4 aMotionB; // lead -1..1, scale, dart hash seed, depth index
uniform float uTime;
uniform float uSpeed;
uniform float uSpread;
uniform float uZStep;
uniform float uBreathe;
uniform float uWingT;
varying float vWingOffset;
varying vec3 vSweep;
float hfHash( float p ) { p = fract( p * 0.1031 ); p *= p + 33.33; p *= p + p; return fract( p ); }
vec2 hfDart( float seed, float idx ) {
  idx = mod( idx, 1024.0 ); // Wraps consistently on both sides of a dart, so no jump at the seam.
  float a = hfHash( seed + idx * 0.731 ) * 6.2831853;
  float r = uSpread * pow( hfHash( seed * 1.7 + idx * 1.313 + 11.1 ), 0.75 );
  return vec2( cos( a ) * r, sin( a ) * r * 0.7 );
}
`;
  const MOTION_BEGIN_VERTEX = `
vec3 transformed = vec3( position );
{
  float t = uTime;
  float progress = t / aMotionA.x + aMotionA.y;
  float di = floor( progress );
  float f = progress - di;
  float travel = min( 1.0, f / ${DART_TRAVEL_FRACTION.toFixed(2)} );
  float u = 1.0 - ( 1.0 - travel ) * ( 1.0 - travel );
  float lead = aMotionB.x;
  vec2 dA = hfDart( aMotionB.z, di );
  vec2 dB = hfDart( aMotionB.z, di + 1.0 );
  float buzz = uSpread * 0.035;
  float tight = 1.0 - min( 1.0, uSpeed ) * 0.15;
  float breathe = 1.0 + 0.12 * sin( t * 1.7 + uBreathe );
  vec2 p = mix( dA, dB, u ) * breathe * tight;
  p.x += sin( t * aMotionA.z + aMotionA.w ) * buzz - lead * uSpeed * uSpread * ( 1.0 + 0.7 * abs( lead ) );
  p.y += cos( t * aMotionA.z * 0.83 + aMotionA.w ) * buzz;
  vec2 d = dB - dA;
  float flip = uSpeed > 0.5 ? 1.0 : ( d.x < 0.0 ? 1.0 : -1.0 );
  float tilt = d.y / ( uSpread * 1.4 + 1e-6 ) * ( 1.0 - u * u );
  float roll = -flip * tilt * 0.9 + sin( t * 9.0 + aMotionA.w ) * 0.1 + flip * uSpeed * 0.2;
  float cr = cos( roll ) * aMotionB.y, sr = sin( roll ) * aMotionB.y;
  transformed.x = cr * flip * position.x - sr * position.y + p.x;
  transformed.y = sr * flip * position.x + cr * position.y + p.y;
  transformed.z = position.z * aMotionB.y + aMotionB.w * uZStep;
  vWingOffset = aFrame;
  // Pedal sweep: a triangle wave turns each pose's angle up PEDAL_TURNS turns, then back down.
  vec3 cyc = fract( uWingT * vec3( ${PEDAL_RATES.map(r => r.toFixed(2)).join(', ')} ) * ${(FLUTTER_HZ / 4).toFixed(4)} );
  vSweep = ${(PEDAL_TURNS * 6.2831853).toFixed(7)} * ( 1.0 - abs( 2.0 * cyc - 1.0 ) );
}
`;
  const ATLAS_UV_VERTEX = `vUv.xy = ( vUv.xy * vec2( ${CELL_W}.0, ${CELL_H}.0 ) + vec2( ${GUTTER}.0 ) ) / vec2( ${ATLAS_W}.0, ${ATLAS_H}.0 );`;

  // WebGPURenderer: TSL twin of the motion/atlas/recolor patch above (js/node-material-ports.js).
  // Motion runs on the raw vertex, then the instance matrix, as in GLSL. Uniforms
  // are read per draw from the drawn material's userData.honeyfuzzle.
  function installHoneyfuzzleNodePort(material) {
    const ports = window.HobunjiNodePorts;
    if (!ports?.enabled()) return;
    const THREE = window.THREE;
    const U = (name, initial) => ports.fromDrawn(initial, ({ material: drawn }) => drawn.userData?.honeyfuzzle?.[name]?.value);
    ports.extend(material, 'setupPosition', 'honeyfuzzle_gpu_pedal_v4', function honeyfuzzleMotionNode(builder, base) {
      const T = THREE.TSL, { attribute, positionGeometry, referenceAttribute, vec2, vec3, vec4, fract, floor, mod, cos, sin, pow, min, abs, mix, select } = T;
      const uTime = U('uTime', 0), uSpeed = U('uSpeed', 0), uSpread = U('uSpread', 1), uZStep = U('uZStep', DEPTH_STEP), uBreathe = U('uBreathe', 0);
      const A = attribute('aMotionA', 'vec4'), B = attribute('aMotionB', 'vec4');
      const hfHash = q => { const a = fract(q.mul(0.1031)); const b = a.mul(a.add(33.33)); return fract(b.mul(b.add(b))); };
      const hfDart = (seed, index) => {
        const idx = mod(index, 1024);
        const angle = hfHash(seed.add(idx.mul(0.731))).mul(6.2831853);
        const r = uSpread.mul(pow(hfHash(seed.mul(1.7).add(idx.mul(1.313)).add(11.1)), 0.75));
        return vec2(cos(angle).mul(r), sin(angle).mul(r).mul(0.7));
      };
      const t = uTime, progress = t.div(A.x).add(A.y), di = floor(progress), f = progress.sub(di);
      const travel = min(1, f.div(DART_TRAVEL_FRACTION)), u = travel.oneMinus().mul(travel.oneMinus()).oneMinus();
      const lead = B.x, dA = hfDart(B.z, di).toVar(), dB = hfDart(B.z, di.add(1)).toVar();
      const buzz = uSpread.mul(0.035), tight = min(1, uSpeed).mul(0.15).oneMinus();
      const breathe = sin(t.mul(1.7).add(uBreathe)).mul(0.12).add(1);
      const p0 = mix(dA, dB, u).mul(breathe).mul(tight);
      const px = p0.x.add(sin(t.mul(A.z).add(A.w)).mul(buzz)).sub(lead.mul(uSpeed).mul(uSpread).mul(abs(lead).mul(0.7).add(1)));
      const py = p0.y.add(cos(t.mul(A.z).mul(0.83).add(A.w)).mul(buzz));
      const d = dB.sub(dA);
      const flip = select(uSpeed.greaterThan(0.5), 1, select(d.x.lessThan(0), 1, -1)).toVar();
      const tilt = d.y.div(uSpread.mul(1.4).add(1e-6)).mul(u.mul(u).oneMinus());
      const roll = flip.negate().mul(tilt).mul(0.9).add(sin(t.mul(9).add(A.w)).mul(0.1)).add(flip.mul(uSpeed).mul(0.2));
      const cr = cos(roll).mul(B.y), sr = sin(roll).mul(B.y), pos = positionGeometry;
      const moved = vec3(cr.mul(flip).mul(pos.x).sub(sr.mul(pos.y)).add(px), sr.mul(flip).mul(pos.x).add(cr.mul(pos.y)).add(py), pos.z.mul(B.y).add(B.w.mul(uZStep)));
      this.positionNode = builder.object?.isInstancedMesh ? referenceAttribute('instanceMatrix', 'mat4').mul(vec4(moved, 1)).xyz : moved;
      return base();
    });
    ports.extend(material, 'setupDiffuseColor', 'honeyfuzzle_gpu_pedal_v4', function honeyfuzzleColorNode(builder, base) {
      if (this.map) {
        const T = THREE.TSL, { attribute, uv, vec2, vec3, vec4, cos, fract, abs, dot, max, min, clamp, smoothstep, mix, select, materialReference } = T;
        const map = ports.textureFromDrawn(({ material: drawn }) => drawn.map);
        const uvMatrix = ports.fromDrawn(new THREE.Matrix3(), ({ material: drawn }) => { const m = drawn.map; if (m?.matrixAutoUpdate) m.updateMatrix(); return m?.matrix; });
        const vUv = uvMatrix.mul(vec3(uv(), 1)).xy.mul(vec2(CELL_W, CELL_H)).add(GUTTER).div(vec2(ATLAS_W, ATLAS_H)).toVar();
        const tap = offset => map.sample(vUv.add(vec2(offset[0], offset[1])));
        const tint = (pixel, target, use) => {
          const lum = dot(pixel.rgb, vec3(0.299, 0.587, 0.114)), coat = smoothstep(0.15, 0.35, lum), ratio = lum.div(BODY_LUMINANCE);
          const tinted = target.mul(min(ratio, 1)).add(vec3(1).sub(target).mul(clamp(ratio.sub(1).mul(0.9), 0, 1)));
          return select(use.lessThan(0.5), pixel, vec4(mix(pixel.rgb, max(tinted, vec3(0.09)), coat), pixel.a));
        };
        const over = (fg, bg) => {
          const alpha = fg.a.add(bg.a.mul(fg.a.oneMinus()));
          return vec4(fg.rgb.mul(fg.a).add(bg.rgb.mul(bg.a).mul(fg.a.oneMinus())).div(max(alpha, 0.0001)), alpha);
        };
        const fly1 = tap([0, 0]).toVar(), fly2 = tap([0.3333333, 0]).toVar(), fly3 = tap([0.6666667, 0]).toVar();
        const cyc = fract(U('uWingT', 0).mul(vec3(...PEDAL_RATES)).mul(FLUTTER_HZ / 4));
        const sweep = abs(cyc.mul(2).sub(1)).oneMinus().mul(PEDAL_TURNS * 6.2831853);
        const w = vec3(0.4).add(cos(sweep.add(attribute('aFrame', 'float').mul(2.0943951)).add(vec3(0, 2.0943951, 4.1887902))).mul(0.16)).toVar();
        w.divAssign(w.x.add(w.y).add(w.z));
        const flyAlpha = dot(vec3(fly1.a, fly2.a, fly3.a), w);
        const flyColor = fly1.rgb.mul(fly1.a.mul(w.x)).add(fly2.rgb.mul(fly2.a.mul(w.y))).add(fly3.rgb.mul(fly3.a.mul(w.z))).div(max(flyAlpha, 0.0001));
        const body = tint(vec4(flyColor, flyAlpha), U('uBody', new THREE.Color(1, 1, 1)), U('uUse', 0));
        const composed = over(body, tint(tap([0, 0.5]), U('uTailColor', new THREE.Color(1, 1, 1)), U('uTailUse', 0))).toVar();
        const spectacles = tint(tap([0.3333333, 0.5]), U('uSpectaclesColor', new THREE.Color(1, 1, 1)), T.float(1));
        composed.assign(select(U('uSpectaclesUse', 0).greaterThan(0.5), over(spectacles, composed), composed));
        composed.assign(over(tap([0.6666667, 0.5]), composed)); // Eyes above body coloration and spectacles.
        this.colorNode = vec4(materialReference('color', 'color'), 1).mul(composed);
      }
      return base();
    });
  }

  function makeSwarmMaterial(THREE, name, colors) {
    const surface = window.HobunjiSpritePngSurface;
    const overrides = { side: THREE.DoubleSide, transparent: true, depthWrite: false, alphaTest: 0.001 }; // Ghosted wings must blend rather than mask other birds behind them.
    const material = surface?.makeMaterial
      ? surface.makeMaterial(THREE, _atlas?.texture || null, name, overrides)
      : new THREE.MeshBasicMaterial({ map: _atlas?.texture || null, ...overrides, name });
    const uniforms = {
      uBody: { value: new THREE.Color(colors.base || '#ffffff') },
      uUse: { value: colors.base ? 1 : 0 },
      uTailColor: { value: new THREE.Color(colors.tailColor || '#ffffff') },
      uTailUse: { value: colors.tailColor ? 1 : 0 },
      uSpectaclesColor: { value: new THREE.Color(colors.spectaclesColor || '#ffffff') },
      uSpectaclesUse: { value: colors.spectaclesColor ? 1 : 0 },
      uWingT: { value: 0 },
      uTime: { value: 0 }, uSpeed: { value: 0 }, uSpread: { value: 1 }, uZStep: { value: DEPTH_STEP }, uBreathe: { value: 0 },
    }; // Updated per avatar for genetic colors/wing phase, not per bird or per canvas.
    material.userData.honeyfuzzle = uniforms;
    material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\n' + MOTION_VERTEX_DECL)
        .replace('#include <uv_vertex>', '#include <uv_vertex>\n#ifdef USE_UV\n' + ATLAS_UV_VERTEX + '\n#endif')
        .replace('#include <begin_vertex>', MOTION_BEGIN_VERTEX);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\n' + HONEYFUZZLE_SHADER_HELPERS)
        .replace('#include <map_fragment>', MAP_FRAGMENT);
    };
    material.customProgramCacheKey = () => 'honeyfuzzle_gpu_pedal_v4';
    installHoneyfuzzleNodePort(material);
    if (!_atlas) _pendingMaterials.add(material);
    return material;
  }

  // ---- avatar --------------------------------------------------------------

  function liveCreatureForId(id) {
    const combat = window.Combat?.deps; // Existing shared combat dependency container already holds the active creature sets.
    if (!combat || id == null) return null;
    for (const set of [combat.hostileObjects, combat.companionObjects]) {
      if (!set) continue;
      for (const creature of set) if (creature?.id === id || String(creature?.id) === String(id)) return creature;
    }
    return null;
  }

  // options: { name, seed, count, modelWidth, memberWidth, color, genotype }
  // `color` is the zone/egg primary coat, and expressed genotype patterns provide their own secondary tint.
  // modelWidth is the swarm's overall footprint; memberWidth one bird's width.
  function buildAvatar(THREE, options = {}) {
    const count = Math.max(3, Math.floor(options.count || DEFAULT_MEMBER_COUNT)); // Prior nominal population, for original memberCount API.
    const centerCount = Math.max(3, Math.round(count * CENTRAL_DENSITY)); // Only this mesh remains the central gameplay-linked visual.
    const sideCount = Math.max(1, Math.round(centerCount * SIDE_DENSITY)); // Each side holds a third of the central birds.
    const modelWidth = options.modelWidth || 1.3;
    const memberWidth = options.memberWidth || modelWidth * 0.3;
    const seed = Number.isFinite(options.seed) ? options.seed | 0 : seedFromString(options.name);
    const spread = modelWidth * 0.3;
    // Quad covers only the opaque union of the sprites (TRIM), shifted so the
    // art sits exactly where the full 478x399 canvas used to put it.
    const pxToWorld = memberWidth / CROP.w;
    const geometries = [];
    function makeGeometry(members, layerSeed) {
      const g = new THREE.PlaneGeometry(TRIM.w * pxToWorld, TRIM.h * pxToWorld);
      g.translate?.((TRIM.x + TRIM.w / 2 - CROP.w / 2) * pxToWorld, -(TRIM.y + TRIM.h / 2 - CROP.h / 2) * pxToWorld, 0);
      const frame = new Float32Array(members), motionA = new Float32Array(members * 4), motionB = new Float32Array(members * 4);
      for (let i = 0; i < members; i++) {
        frame[i] = i % 3; // Fixed per-member wing phase.
        motionA.set([DART_MIN_S + DART_SPAN_S * hashUnit(layerSeed, 100 + i), hashUnit(layerSeed, 200 + i),
          38 + 22 * hashUnit(layerSeed, 300 + i), hashUnit(layerSeed, 400 + i) * TAU], i * 4);
        motionB.set([hashUnit(layerSeed, 800 + i) * 2 - 1, 0.88 + hashUnit(layerSeed, 900 + i) * 0.24,
          hashUnit(layerSeed, 1000 + i) * 61.7 + 1.3, i - members / 2], i * 4);
      }
      g.setAttribute('aFrame', new THREE.InstancedBufferAttribute(frame, 1));
      g.setAttribute('aMotionA', new THREE.InstancedBufferAttribute(motionA, 4));
      g.setAttribute('aMotionB', new THREE.InstancedBufferAttribute(motionB, 4));
      geometries.push(g);
      return g;
    }
    const material = makeSwarmMaterial(THREE, (options.name || 'honeyfuzzle') + '_swarm_mat', appearanceColors(options.color, options.genotype));
    function makeLayer(label, members, depth, layerSeed) {
      const layer = new THREE.InstancedMesh(makeGeometry(members, layerSeed), material, members); // Render-only mesh; no separate actor, health or hitbox.
      const ident = layer.instanceMatrix.array;
      for (let i = 0; i < members; i++) { ident[i * 16] = ident[i * 16 + 5] = ident[i * 16 + 10] = ident[i * 16 + 15] = 1; } // Static identity: all motion happens in the vertex shader.
      layer.frustumCulled = false;
      layer.renderOrder = 2;
      layer.name = (options.name || 'honeyfuzzle') + '_' + label;
      layer.position.z = depth;
      layer.userData = { ...(layer.userData || {}), honeyfuzzleVisualOnly: label !== 'swarm' };
      return layer;
    }
    const mesh = makeLayer('swarm', centerCount, 0, seed); // Preserve avatar.swarm's central-plane reference.
    const depthOffset = Math.max(0.08, memberWidth * SIDE_DEPTH_FACTOR); // Depth gives the cloud a 3D silhouette.
    const sideMeshes = [makeLayer('back', sideCount, -depthOffset, seed ^ Math.imul(1, 0x45d9f3b)), makeLayer('front', sideCount, depthOffset, seed ^ Math.imul(2, 0x45d9f3b))];
    const layers = [mesh, ...sideMeshes]; // All three live under the same creature renderer and die with it.
    const pivot = new THREE.Group();
    pivot.name = mesh.name + '_pivot';
    pivot.rotation.y = Math.PI / 2;
    pivot.position.y = Number.isFinite(options.hoverY) ? options.hoverY : 0.35;
    for (const layer of layers) pivot.add(layer);
    const group = new THREE.Group();
    group.name = (options.name || 'honeyfuzzle') + '_group';
    group.add(pivot);
    const uni = material.userData.honeyfuzzle;
    uni.uBreathe.value = hashUnit(seed, 11) * TAU;
    let smoothSpeed = 0, smoothSpread = 1, lastNow = 0, disposed = false;
    let baseColor = options.color || options.genotype?.base?.color || null; // The current primary dye, used when setColor() is called after spawning.
    let genotype = options.genotype || null; // Optional inherited secondary tint and spectacles; null is valid for old saves.
    let linkedCreature = null; // Used only to pick up genotype on wild/companion spawn, whose main renderer forwards color but not genes.
    let nextActorLookup = 0; // Repeated at most twice per second until the actor is visible in the shared creature sets.
    const needsActorLink = !String(options.name || '').startsWith('house_') && !genotype; // House renders pass their record directly.
    const applyColors = () => {
      const colors = appearanceColors(baseColor, genotype);
      const u = material.userData.honeyfuzzle;
      u.uUse.value = colors.base ? 1 : 0;
      u.uTailUse.value = colors.tailColor ? 1 : 0;
      u.uSpectaclesUse.value = colors.spectaclesColor ? 1 : 0;
      if (colors.base) u.uBody.value.set(colors.base);
      if (colors.tailColor) u.uTailColor.value.set(colors.tailColor);
      if (colors.spectaclesColor) u.uSpectaclesColor.value.set(colors.spectaclesColor);
    };
    const avatar = {
      group, frontPlane: pivot, backPlane: null, swarm: mesh, sideSwarms: sideMeshes, memberCount: count, centerMemberCount: centerCount, sideMemberCount: sideCount, renderedMemberCount: centerCount + sideCount * 2, seed,
      update(speedPxPerS, nowMs, dtSeconds, moveSpeedPx, spreadScale) {
        if (disposed) return;
        const now = Number.isFinite(nowMs) ? nowMs : performance.now();
        if (needsActorLink && !linkedCreature && now >= nextActorLookup) {
          nextActorLookup = now + 500;
          linkedCreature = liveCreatureForId(options.name);
          if (linkedCreature) {
            if (linkedCreature.swarmColor && !baseColor) baseColor = linkedCreature.swarmColor;
            genotype = linkedCreature.genotype || null;
            applyColors();
            _linkedWildOrCompanions++;
          }
        }
        if (linkedCreature && linkedCreature.genotype !== genotype) {
          genotype = linkedCreature.genotype || null;
          applyColors();
        }
        const dt = Number.isFinite(dtSeconds) ? dtSeconds : Math.max(0, (now - lastNow) / 1000);
        lastNow = now;
        const target = Math.min(1.4, (Number(speedPxPerS) || 0) / Math.max(1, Number(moveSpeedPx) || 120));
        smoothSpeed += (target - smoothSpeed) * Math.min(1, dt * 4);
        const targetSpread = Number.isFinite(spreadScale) && spreadScale > 0 ? spreadScale : 1; // Attached Swarm uses a dense cloud; ordinary flight uses the authored normal spread.
        const spreadCatchup = targetSpread < smoothSpread ? 16 : 9; // Tighten rapidly on contact, then unfurl into normal flight after detaching.
        smoothSpread += (targetSpread - smoothSpread) * Math.min(1, dt * spreadCatchup);
        // Contract the actual front/back layer separation on every frame, even between 8 Hz bird-pose refreshes.
        sideMeshes[0].position.z = -depthOffset * smoothSpread;
        sideMeshes[1].position.z = depthOffset * smoothSpread;
        material.userData.honeyfuzzle.uWingT.value = (Math.max(0, now) * 0.001) % WING_T_WRAP; // Bounded clock prevents float-precision loss after long browser sessions.
        // Bird poses are evaluated per vertex on the GPU; the CPU only feeds a handful of uniforms.
        uni.uTime.value = now * 0.001;
        uni.uSpeed.value = smoothSpeed;
        uni.uSpread.value = spread * smoothSpread;
        uni.uZStep.value = DEPTH_STEP * smoothSpread; // Per-bird depth scatter tightens with the rest of the cloud.
      },
      setColor(color) { baseColor = color || null; applyColors(); }, // Keeps default tail synchronized with primary color.
      setGenotype(next) { genotype = next || null; applyColors(); }, // Allows stable/wild appearance updates without rebuilding the swarm.
      dispose() {
        if (disposed) return;
        disposed = true;
        for (const g of geometries) g.dispose();
        _pendingMaterials.delete(material);
        material.dispose(); // The shared atlas texture stays alive for the next swarm.
        for (const layer of layers) layer.dispose?.(); // Geometries/material are disposed above.
      },
    };
    applyColors();
    avatar.update(0, performance.now(), 0, 120); // Valid first frame before the loop's first tick.
    ensureAtlas(THREE).catch(() => {});
    return avatar;
  }

  window.HoneyfuzzleSwarm = {
    FRAME_URLS, PATTERN_URLS, EYE_URL, ATLAS_COLS, ATLAS_ROWS, WING_CYCLE, WING_TICK_MS, FLUTTER_HZ, PEDAL_RATES, PEDAL_TURNS, WING_T_WRAP, DEFAULT_MEMBER_COUNT, POSE_UPDATE_MS, TRIM, CELL_W, CELL_H, GUTTER, ATLAS_W, ATLAS_H, CENTRAL_DENSITY, SIDE_DENSITY, SIDE_DEPTH_FACTOR, CROP,
    hashUnit, seedFromString, wingStep, memberFrame, memberPose, appearanceColors,
    buildAvatar, ensureAtlas,
    debugSnapshot: () => ({ atlasReady: !!_atlas, atlasPending: !!_atlasPromise, error: _lastAtlasError, assetWarnings: [..._atlasWarnings], linkedActors: _linkedWildOrCompanions, assets: [...FRAME_URLS, ...PATTERN_URLS, EYE_URL], atlasSize: _atlas ? [_atlas.canvas.width, _atlas.canvas.height] : null }),
  };
})();
