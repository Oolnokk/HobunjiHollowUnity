// Continuous cliff wall travel: free movement on a wall plane, bounded by a
// vertical budget above the last anchor (ground or a passed handhold node).
// Pure data/math owner (no THREE, no DOM) so player, mount and creature
// callers share one session model and Node tests execute the real rules.
//
// Model:
//   - A face is a vertical plane: { plane:{normal,tangent,origin}, baseY,
//     topY, lateralMin, lateralMax, nodes?, boundary? }. `s` is height above
//     baseY, `lateral` is distance along the tangent from the origin.
//   - A route face also carries a baked face profile: the main handhold
//     chain's normal coordinate at each height (the holds were projected
//     onto the real rock when the route was built, then offset outward).
//     position() interpolates that profile, so the climber follows the
//     sloping face continuously from the foot node onto the plateau node
//     (and back down) instead of riding a vertical plane through the foot
//     tile and teleporting across the wall tiles at the exit. When a live
//     face projector is supplied it refines the profile at the climber's
//     own lateral position; the normal wallOffset is faded in/out at the
//     two ends so entry and exit land exactly on the entry/exit line.
//   - The climber may rise at most `budget` above `anchorY`. Passing within
//     `catchRadius` (wall-local, swept segment) of a handhold node above the
//     anchor resets anchorY to that node's exact height -- never to the
//     climber's current height, so wiggling near a node cannot creep.
//   - At the ceiling the climber gets `graceTime` seconds (lateral movement
//     still allowed) to reach a node; then they slide, accelerating to
//     `slideCap` with reduced steering, until a swept node arrests the slide
//     (anchor resets to it) or they reach the base and exit. Grace is
//     cumulative per anchor: dipping below the ceiling and returning does
//     not refresh it; only establishing a new anchor (reset or catch) does.
//   - Reaching the top within budget exits at the top; moving back down to
//     the base exits at the base. Boundary faces refuse to create a session.
//   - step() clamps coarse dt to `maxDt` and substeps it, so a lag spike
//     behaves like the equivalent fine steps instead of tunnelling past
//     holds or spending grace and slide distance in one jump. Reset nodes
//     are cached sorted by height once per node list; each step binary
//     searches the small height window it can interact with instead of
//     scanning every node on the route.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CliffWallTravel = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULTS = Object.freeze({
    budget: 1.1,        // Max height above the anchor before grace/slide.
    catchRadius: 0.45,  // Wall-local distance at which a passed node resets.
    climbSpeed: 1.1,    // Wall-local units per second, vertical and lateral.
    graceTime: 0.35,    // Seconds at the ceiling before sliding.
    slideCap: 2.5,      // Max slide speed.
    slideAccel: 6,      // Slide acceleration per second^2.
    slideSteer: 0.35,   // Lateral steering factor while sliding.
    enterTime: 0.25,    // Seconds for pitchBlend 0 -> 1 on entry (and back).
    wallOffset: 0,      // Distance from the face along the normal, for position().
    maxDt: 0.6,         // Coarse dt clamp; larger frame gaps lose the excess.
    substepDt: 1 / 60,  // Internal step size for coarse dt.
  });
  const EPS = 1e-9;
  const FACE_HOLD_OFFSET = 0.24; // Route holds are baked this far off the rock face.
  const OFFSET_FADE = 0.35; // Height over which wallOffset fades at either end.
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const num = (v, fallback = 0) => (Number.isFinite(v) ? v : fallback);
  const smooth = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
  const isBoundary = spec => !!(spec && (spec.boundary || spec.isBoundary ||
    spec.mapBoundary || spec.distantBoundaryLandscape || spec.boundaryLandscape ||
    spec.tile?.mapBoundary || spec.tile?.distantBoundaryLandscape));

  // Normalize an XZ direction from {x,z} or {x,y,z}; null when degenerate.
  function dirXZ(v) {
    if (!v || !Number.isFinite(v.x) || !Number.isFinite(v.z)) return null;
    const len = Math.hypot(v.x, v.z);
    if (len < EPS) return null;
    return { x: v.x / len + 0, y: 0, z: v.z / len + 0 }; // +0 folds -0 from route dirs.
  }
  // Tangent matching CliffRouteNetwork's convention (route tangent for a
  // route heading `dir` is {-dir.z, dir.x} while its normal is -dir).
  const tangentOf = normal => ({ x: normal.z, y: 0, z: -normal.x });

  // Normalize a face profile to sorted [{y, normal}] points, where `normal`
  // is the face's coordinate along the plane normal relative to the origin.
  // Points may be {y, normal} or world {x, y, z}.
  function normalizeProfile(profile, origin, normal) {
    if (!Array.isArray(profile) || profile.length < 2) return null;
    const points = [];
    for (const p of profile) {
      if (!p || !Number.isFinite(p.y)) continue;
      const n = Number.isFinite(p.normal) ? p.normal
        : Number.isFinite(p.x) && Number.isFinite(p.z)
          ? (p.x - origin.x) * normal.x + (p.z - origin.z) * normal.z : NaN;
      if (Number.isFinite(n)) points.push({ y: p.y, normal: n });
    }
    if (points.length < 2) return null;
    points.sort((a, b) => a.y - b.y);
    return points;
  }

  // deriveFace({normal, tangent?, origin?, baseY, topY, lateralMin?,
  //   lateralMax?, nodes?, boundary?, profile?, project?}) -> face | null.
  // A boundary face is returned flagged; createSession refuses it.
  function deriveFace(spec) {
    if (!spec || typeof spec !== 'object') return null;
    const plane = spec.plane || {};
    const normal = dirXZ(spec.normal || plane.normal);
    const baseY = num(spec.baseY, NaN), topY = num(spec.topY, NaN);
    if (!normal || !Number.isFinite(baseY) || !Number.isFinite(topY) || topY <= baseY) return null;
    const tangent = dirXZ(spec.tangent || plane.tangent) || tangentOf(normal);
    const o = spec.origin || plane.origin || {};
    const origin = { x: num(o.x), y: num(o.y, baseY), z: num(o.z) };
    let lateralMin = num(spec.lateralMin, -Infinity);
    let lateralMax = num(spec.lateralMax, Infinity);
    if (lateralMin > lateralMax) [lateralMin, lateralMax] = [lateralMax, lateralMin];
    return {
      plane: { normal, tangent, origin },
      baseY, topY, lateralMin, lateralMax,
      nodes: Array.isArray(spec.nodes) ? spec.nodes : [],
      boundary: isBoundary(spec),
      route: spec.route || null,
      project: typeof spec.project === 'function' ? spec.project : null,
      profile: normalizeProfile(spec.profile, origin, normal),
      basePoint: spec.basePoint || null,
      topPoint: spec.topPoint || null,
    };
  }

  // Main-chain nodes of a route (foot -> holds -> plateau), excluding the
  // rim transfer, side branches and balcony landings appended after them.
  function mainChainNodes(route) {
    const upper = Number.isInteger(route.upperNode) ? route.upperNode : route.nodes.length - 1;
    const chain = [];
    for (let i = 0; i <= upper && i < route.nodes.length; i++) {
      const node = route.nodes[i];
      if (node && !node.transfer && Number.isFinite(node.x) &&
          Number.isFinite(node.y) && Number.isFinite(node.z)) chain.push(node);
    }
    return chain;
  }

  // fromRoute(route, opts?) -> face | null. Uses the route's nodes, normal,
  // tangent and project sampler when available. Lateral extent defaults to
  // the main chain's lateral span (side/balcony holds must not widen the
  // face around a corner); widen with opts.lateralPad or explicit
  // opts.lateralMin/lateralMax.
  function fromRoute(route, opts = {}) {
    if (!route || !Array.isArray(route.nodes) || !route.nodes.length) return null;
    const base = route.nodes[0];
    const top = route.nodes[route.upperNode] || route.nodes[route.nodes.length - 1];
    if (!base || !top || !Number.isFinite(base.y) || !Number.isFinite(top.y)) return null;
    const normal = dirXZ(route.normal);
    if (!normal) return null;
    const tangent = dirXZ(route.tangent) || tangentOf(normal);
    const origin = { x: num(base.x), y: base.y, z: num(base.z) };
    const nodes = Array.isArray(route.resetPoints) && route.resetPoints.length
      ? route.resetPoints
      : route.nodes.filter(n => n && !n.transfer);
    const chain = mainChainNodes(route);
    let lateralMin = Infinity, lateralMax = -Infinity;
    for (const n of chain.length ? chain : nodes) {
      const lateral = (num(n.x) - origin.x) * tangent.x + (num(n.z) - origin.z) * tangent.z;
      if (lateral < lateralMin) lateralMin = lateral;
      if (lateral > lateralMax) lateralMax = lateral;
    }
    if (!Number.isFinite(lateralMin)) { lateralMin = 0; lateralMax = 0; }
    const pad = Math.max(0, num(opts.lateralPad));
    // Baked face profile: main-chain normal coordinate per height. Holds
    // on a face-projected route already sit FACE_HOLD_OFFSET off the rock,
    // so subtract it back to the raw face; position() re-adds the caller's
    // own wallOffset. Foot and plateau nodes are ground points, not holds.
    let profile = Array.isArray(route.faceProfile) ? route.faceProfile : null;
    if (!profile && chain.length >= 2) {
      profile = chain.map((node, i) => ({
        y: node.y,
        normal: (node.x - origin.x) * normal.x + (node.z - origin.z) * normal.z -
          (route.faceProjected && i > 0 && i < chain.length - 1 ? FACE_HOLD_OFFSET : 0),
      }));
    }
    return deriveFace({
      normal, tangent, origin,
      baseY: base.y, topY: top.y,
      lateralMin: num(opts.lateralMin, lateralMin - pad),
      lateralMax: num(opts.lateralMax, lateralMax + pad),
      nodes, boundary: isBoundary(route), route,
      project: typeof route.project === 'function' ? route.project : null,
      profile,
      basePoint: { x: base.x, y: base.y, z: base.z },
      topPoint: { x: top.x, y: top.y, z: top.z },
    });
  }

  // createSession(faceOrRoute, opts?) -> session | null.
  // Refuses boundary faces and invalid geometry. opts: budget/B, catchRadius,
  // climbSpeed, graceTime, slideCap, slideAccel, slideSteer, enterTime,
  // wallOffset, maxDt, lateralMin/lateralMax, lateral, startS (height above
  // baseY), anchorY (defaults to baseY, or topY with fromTop), fromTop,
  // nodes, entryX/entryZ (or entryPoint {x,z}) -- the actor's exact entry
  // position, blended into the wall position over enterTime so mounting
  // the face never snaps sideways to the entry node's line.
  function createSession(faceOrRoute, opts = {}) {
    let face = null;
    if (faceOrRoute && Array.isArray(faceOrRoute.nodes) && faceOrRoute.normal && !faceOrRoute.plane)
      face = fromRoute(faceOrRoute, opts);
    else if (faceOrRoute && faceOrRoute.plane)
      face = deriveFace({ ...faceOrRoute, ...pickExtent(opts) });
    else
      face = deriveFace(faceOrRoute ? { ...faceOrRoute, ...pickExtent(opts) } : null);
    if (!face || face.boundary) return null;
    const topHeight = face.topY - face.baseY;
    const startS = clamp(num(opts.startS, opts.fromTop ? topHeight : 0), 0, topHeight);
    const entry = opts.entryPoint || opts;
    const entryX = Number.isFinite(entry.entryX) ? entry.entryX : entry.x;
    const entryZ = Number.isFinite(entry.entryZ) ? entry.entryZ : entry.z;
    const session = {
      face,
      plane: face.plane,
      baseY: face.baseY,
      topY: face.topY,
      lateralMin: face.lateralMin,
      lateralMax: face.lateralMax,
      lateral: clamp(num(opts.lateral), face.lateralMin, face.lateralMax),
      s: startS,
      anchorY: clamp(num(opts.anchorY, opts.fromTop ? face.topY : face.baseY), face.baseY, face.topY),
      grace: 0,
      slideVel: 0,
      pitchBlend: 0,
      phase: 'enter', // enter | climb | grace | slide | exitTop | exitBase
      budget: positive(opts.budget ?? opts.B, DEFAULTS.budget),
      catchRadius: positive(opts.catchRadius, DEFAULTS.catchRadius),
      climbSpeed: positive(opts.climbSpeed, DEFAULTS.climbSpeed),
      graceTime: Math.max(0, num(opts.graceTime, DEFAULTS.graceTime)),
      slideCap: positive(opts.slideCap, DEFAULTS.slideCap),
      slideAccel: positive(opts.slideAccel, DEFAULTS.slideAccel),
      slideSteer: clamp(num(opts.slideSteer, DEFAULTS.slideSteer), 0, 1),
      enterTime: Math.max(0, num(opts.enterTime, DEFAULTS.enterTime)),
      wallOffset: num(opts.wallOffset, DEFAULTS.wallOffset),
      maxDt: positive(opts.maxDt, DEFAULTS.maxDt),
      nodes: Array.isArray(opts.nodes) ? opts.nodes : face.nodes,
      route: face.route,
      _enterElapsed: 0,
      _graceAnchorY: null, // Anchor the remaining grace belongs to.
      _graceLeft: 0,
      _nodeCache: null, // {list, length, items} sorted reset-node snapshot.
      _profileIndex: 0,
      _entryX: Number.isFinite(entryX) ? entryX : null,
      _entryZ: Number.isFinite(entryZ) ? entryZ : null,
    };
    session._graceAnchorY = session.anchorY;
    session._graceLeft = session.graceTime;
    Object.defineProperties(session, {
      height: { enumerable: true, get() { return this.s; }, set(v) { this.s = v; } },
      B: { enumerable: true, get() { return this.budget; } },
    });
    return session;
  }
  function pickExtent(opts) {
    const out = {};
    if (Number.isFinite(opts.lateralMin)) out.lateralMin = opts.lateralMin;
    if (Number.isFinite(opts.lateralMax)) out.lateralMax = opts.lateralMax;
    return out;
  }
  function positive(v, fallback) { return Number.isFinite(v) && v > 0 ? v : fallback; }

  const ceilingY = session => session.anchorY + session.budget;
  const isActive = session => !!session && session.phase !== 'exitTop' && session.phase !== 'exitBase';

  // True while an actor (or a session itself) is on a wall: an active
  // _cliffWall session, or a wall-flagged climb record still climbing.
  // A falling record (knocked off) is no longer on the wall.
  function isOnWall(actor) {
    if (!actor) return false;
    const session = actor._cliffWall?.session ||
      (actor.plane && actor.phase ? actor : null);
    if (session) return isActive(session);
    const climb = actor._cliffClimb;
    return !!(climb?.wall && climb.phase === 'climb');
  }

  // Entry geometry for one route/face at tile-space (x, z): nearest entry
  // (foot or plateau node), distance to it, the wall-local lateral and
  // normal distance of the point, and whether entry is allowed (within
  // opts.radius, not a boundary, feasible for opts.budget). Callers scan
  // candidate routes with this instead of re-deriving entry math; the
  // returned lateral/entryX/entryZ feed createSession directly. Pass
  // `out` to reuse a result object in per-frame entry probes.
  function entryGeometry(routeOrFace, x, z, opts = {}, out = {}) {
    out.eligible = false; out.reason = 'invalid'; out.entry = null;
    out.fromTop = false; out.node = null; out.distance = Infinity;
    out.lateral = 0; out.normalDistance = 0; out.entryX = x; out.entryZ = z;
    out.face = null; out.route = null;
    if (!routeOrFace || !Number.isFinite(x) || !Number.isFinite(z)) return out;
    let normal, tangent, origin, baseNode, topNode, topEntry, boundary;
    if (Array.isArray(routeOrFace.nodes) && routeOrFace.normal && !routeOrFace.plane) {
      normal = dirXZ(routeOrFace.normal);
      baseNode = routeOrFace.nodes[0];
      topEntry = Number.isInteger(routeOrFace.upperNode)
        ? routeOrFace.upperNode : routeOrFace.nodes.length - 1;
      topNode = routeOrFace.nodes[topEntry];
      if (!normal || !baseNode || !topNode) return out;
      tangent = dirXZ(routeOrFace.tangent) || tangentOf(normal);
      origin = baseNode;
      boundary = isBoundary(routeOrFace);
      out.route = routeOrFace;
    } else {
      const face = routeOrFace.plane ? routeOrFace : deriveFace(routeOrFace);
      if (!face) return out;
      ({ normal, tangent, origin } = face.plane);
      baseNode = face.basePoint || origin;
      topNode = face.topPoint || origin;
      topEntry = 1;
      boundary = face.boundary;
      out.face = face;
    }
    const baseDistance = Math.hypot(baseNode.x - x, baseNode.z - z);
    const topDistance = Math.hypot(topNode.x - x, topNode.z - z);
    const fromTop = topDistance < baseDistance;
    out.entry = fromTop ? topEntry : 0;
    out.fromTop = fromTop;
    out.node = fromTop ? topNode : baseNode;
    out.distance = fromTop ? topDistance : baseDistance;
    out.lateral = (x - origin.x) * tangent.x + (z - origin.z) * tangent.z;
    out.normalDistance = (x - out.node.x) * normal.x + (z - out.node.z) * normal.z;
    const radius = positive(opts.radius, 0.75);
    const budget = positive(opts.budget, DEFAULTS.budget);
    if (boundary) out.reason = 'boundary';
    else if (out.distance > radius) out.reason = 'too-far';
    else if (routeOrFace.feasibleForBudget && !routeOrFace.feasibleForBudget(budget)) out.reason = 'infeasible';
    else if (Number.isFinite(routeOrFace.maxResetGap) && routeOrFace.maxResetGap > budget + EPS) out.reason = 'infeasible';
    else { out.reason = 'ok'; out.eligible = true; }
    return out;
  }
  const entryEligibility = entryGeometry;
  const _entryScratch = {}; // Reused across nearestEntry scans.

  // Nearest eligible entry across routes at tile-space (x, z), or null.
  // Entry-probe scan: one scratch result is reused per route and only the
  // winning geometry is copied out.
  function nearestEntry(routes, x, z, opts = {}) {
    if (!Array.isArray(routes)) return null;
    let best = null;
    for (const route of routes) {
      const geometry = entryGeometry(route, x, z, opts, _entryScratch);
      if (geometry.eligible && (!best || geometry.distance < best.distance))
        best = { ...geometry };
    }
    return best;
  }

  // World position on the face (tile units; y is surface height). Route
  // faces follow the baked face profile plus wallOffset along the normal,
  // fading the offset at both ends and blending from the exact entry point
  // during the enter phase, so entry, top-out and descent are continuous.
  // Pass `out` to reuse an object in per-frame callers.
  function position(session, out = {}) {
    const { normal, tangent, origin } = session.plane;
    const topHeight = session.topY - session.baseY;
    const s = clamp(session.s, 0, topHeight);
    const lateral = clamp(session.lateral, session.lateralMin, session.lateralMax);
    out.y = session.baseY + s;
    const profile = session.face?.profile;
    if (profile && profile.length >= 2) {
      // Cursor walk: s moves monotonically within a climb/slide leg, so
      // this is O(1) amortized; a jump re-walks at most the profile.
      let i = clamp(session._profileIndex || 0, 0, profile.length - 2);
      while (i < profile.length - 2 && out.y > profile[i + 1].y) i++;
      while (i > 0 && out.y < profile[i].y) i--;
      session._profileIndex = i;
      const a = profile[i], b = profile[i + 1];
      const span = b.y - a.y;
      const t = span > EPS ? clamp((out.y - a.y) / span, 0, 1) : 0;
      const faceNormal = a.normal + (b.normal - a.normal) * t;
      let px = origin.x + tangent.x * lateral + normal.x * faceNormal;
      let pz = origin.z + tangent.z * lateral + normal.z * faceNormal;
      const fade = smooth(Math.min(s, topHeight - s) / OFFSET_FADE);
      const project = session.face.project;
      const projected = project && fade > 0 ? project(px, out.y, pz) : null;
      if (projected && Number.isFinite(projected.x) && Number.isFinite(projected.z)) {
        // Live face at the climber's lateral position, blended in away
        // from the ends so exits still land on the entry/exit line.
        px += (projected.x + normal.x * session.wallOffset - px) * fade;
        pz += (projected.z + normal.z * session.wallOffset - pz) * fade;
      } else {
        px += normal.x * session.wallOffset * fade;
        pz += normal.z * session.wallOffset * fade;
      }
      out.x = px; out.z = pz;
    } else {
      out.x = origin.x + tangent.x * lateral + normal.x * session.wallOffset;
      out.z = origin.z + tangent.z * lateral + normal.z * session.wallOffset;
      const project = session.face?.project;
      const projected = project ? project(out.x, out.y, out.z) : null;
      if (projected && Number.isFinite(projected.x) && Number.isFinite(projected.z)) {
        out.x = projected.x + normal.x * session.wallOffset;
        out.z = projected.z + normal.z * session.wallOffset;
      }
    }
    if (session.phase === 'enter' && session._entryX !== null && session.pitchBlend < 1) {
      const blend = smooth(session.pitchBlend);
      out.x = session._entryX + (out.x - session._entryX) * blend;
      out.z = session._entryZ + (out.z - session._entryZ) * blend;
    }
    return out;
  }

  // Node -> wall-local (lateral, s, y) without allocating. Nodes may be
  // world {x,y,z}, wall-local {lateral,y} / {lateral,s}, or {u,v}.
  function nodeLocal(session, node, out) {
    if (!node) return false;
    if (Number.isFinite(node.lateral) && (Number.isFinite(node.y) || Number.isFinite(node.s))) {
      out.lateral = node.lateral;
      out.y = Number.isFinite(node.y) ? node.y : session.baseY + node.s;
    } else if (Number.isFinite(node.x) && Number.isFinite(node.y) && Number.isFinite(node.z)) {
      const { tangent, origin } = session.plane;
      out.lateral = (node.x - origin.x) * tangent.x + (node.z - origin.z) * tangent.z;
      out.y = node.y;
    } else if (Number.isFinite(node.u) && Number.isFinite(node.v)) {
      out.lateral = node.u;
      out.y = session.baseY + node.v;
    } else return false;
    out.s = out.y - session.baseY;
    return true;
  }
  const _node = { lateral: 0, s: 0, y: 0 }; // Scratch; step() is single-threaded.

  // Sorted reset-node snapshot for a node list, built once per list identity
  // (route reset points are immutable) so step() binary-searches the small
  // height window it can touch instead of scanning the whole route.
  function nodeItems(session, list) {
    const cache = session._nodeCache;
    if (cache && cache.list === list && cache.length === list.length) return cache.items;
    const items = [];
    for (const node of list) {
      if (nodeLocal(session, node, _node))
        items.push({ node, lateral: _node.lateral, s: _node.s, y: _node.y });
    }
    items.sort((a, b) => a.y - b.y || a.lateral - b.lateral);
    session._nodeCache = { list, length: list.length, items };
    return items;
  }
  // First index with items[i].y > y.
  function upperBound(items, y) {
    let lo = 0, hi = items.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (items[mid].y <= y) lo = mid + 1; else hi = mid;
    }
    return lo;
  }
  // First index with items[i].y >= y.
  function lowerBound(items, y) {
    let lo = 0, hi = items.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (items[mid].y < y) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  // Distance from point (px,py) to segment (ax,ay)-(bx,by), wall-local.
  function segmentDistance(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > EPS ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    t = clamp(t, 0, 1);
    return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
  }

  // Establishing an anchor (reset or catch) earns a fresh grace budget for
  // that anchor; nothing else refreshes grace.
  function setAnchor(session, y) {
    session.anchorY = y;
    session._graceAnchorY = y;
    session._graceLeft = session.graceTime;
  }

  // step(session, input, dt, nodes?) -> events[]
  // input: {forward, lateral, back} analog -1..1 (back may be boolean);
  // forward climbs, back descends. nodes defaults to session.nodes.
  // dt is clamped to session.maxDt and substepped at DEFAULTS.substepDt.
  // Events: {type:'reset',node,anchorY,ceilingY} | {type:'ceiling',ceilingY}
  // | {type:'slideStart'} | {type:'catch',node,anchorY,ceilingY}
  // | {type:'exitTop'} | {type:'exitBase'} | {type:'lateralClamp',side}
  function step(session, input = {}, dt, nodes) {
    const events = [];
    if (!session || !Number.isFinite(dt) || dt <= 0) return events;
    let remaining = Math.min(dt, session.maxDt || DEFAULTS.maxDt);
    while (remaining > EPS) {
      const h = Math.min(DEFAULTS.substepDt, remaining);
      stepOnce(session, input, h, nodes, events);
      remaining -= h;
    }
    return events;
  }

  function stepOnce(session, input, dt, nodes, events) {
    if (session.phase === 'exitTop' || session.phase === 'exitBase') {
      session.pitchBlend = session.enterTime > 0
        ? Math.max(0, session.pitchBlend - dt / session.enterTime) : 0;
      return;
    }
    const list = Array.isArray(nodes) ? nodes : session.nodes || [];
    const items = nodeItems(session, list);
    const back = input.back === true ? 1 : num(input.back);
    let vert = clamp(num(input.forward) - back, -1, 1);
    let lat = clamp(num(input.lateral), -1, 1);
    const mag = Math.hypot(vert, lat);
    if (mag > 1) { vert /= mag; lat /= mag; }

    if (session.phase === 'enter') {
      session._enterElapsed += dt;
      session.pitchBlend = session.enterTime > 0
        ? clamp(session._enterElapsed / session.enterTime, 0, 1) : 1;
      if (session.pitchBlend >= 1 - EPS) { session.pitchBlend = 1; session.phase = 'climb'; }
    } else {
      session.pitchBlend = 1;
    }

    const prevS = session.s, prevLat = session.lateral;
    const topHeight = session.topY - session.baseY;

    if (session.phase === 'slide') {
      session.slideVel = Math.min(session.slideCap, session.slideVel + session.slideAccel * dt);
      const rawLat = prevLat + lat * session.climbSpeed * session.slideSteer * dt;
      const newLat = clamp(rawLat, session.lateralMin, session.lateralMax);
      if (newLat !== rawLat && prevLat !== newLat)
        events.push({ type: 'lateralClamp', side: rawLat < newLat ? -1 : 1 });
      const newS = prevS - session.slideVel * dt;
      // Swept arrest: highest node crossed by the slide segment (ground
      // itself is the base exit, not a catch). Only the height window the
      // segment can reach is scanned, highest first.
      let caught = null;
      const hi = upperBound(items, session.baseY + prevS + EPS);
      const lo = lowerBound(items, session.baseY + newS - session.catchRadius - EPS);
      for (let i = hi - 1; i >= lo; i--) {
        const item = items[i];
        if (item.s <= EPS) continue;
        if (segmentDistance(item.lateral, item.s, prevLat, prevS, newLat, newS) <= session.catchRadius + EPS) {
          caught = item; break;
        }
      }
      session.lateral = newLat;
      if (caught) {
        session.s = caught.y - session.baseY;
        setAnchor(session, caught.y);
        session.slideVel = 0;
        session.grace = 0;
        session.phase = 'climb';
        events.push({ type: 'catch', node: caught.node, anchorY: session.anchorY, ceilingY: ceilingY(session) });
      } else if (newS <= 0) {
        session.s = 0;
        session.phase = 'exitBase';
        events.push({ type: 'exitBase' });
      } else {
        session.s = newS;
      }
      return;
    }

    // enter | climb | grace: free wall movement.
    const rawLat = prevLat + lat * session.climbSpeed * dt;
    const newLat = clamp(rawLat, session.lateralMin, session.lateralMax);
    if (newLat !== rawLat && prevLat !== newLat)
      events.push({ type: 'lateralClamp', side: rawLat < newLat ? -1 : 1 });
    const desiredS = prevS + vert * session.climbSpeed * dt;

    // Swept upward resets, lowest eligible node first so a long step can
    // chain nodes, each of which must lie within the then-current budget.
    // Anchor becomes the node's exact height (no creep), and nodes above
    // the ceiling are out of reach even inside the catch radius. Items are
    // height-sorted, so the first swept node in the window is the lowest.
    let resetThisStep = false;
    for (;;) {
      const lo = upperBound(items, session.anchorY + EPS);
      const hi = upperBound(items, ceilingY(session) + EPS);
      let best = null;
      for (let i = lo; i < hi; i++) {
        const item = items[i];
        if (segmentDistance(item.lateral, item.s, prevLat, prevS, newLat, desiredS) <= session.catchRadius + EPS) {
          best = item; break;
        }
      }
      if (!best) break;
      resetThisStep = true;
      setAnchor(session, best.y);
      events.push({ type: 'reset', node: best.node, anchorY: session.anchorY, ceilingY: ceilingY(session) });
    }

    session.lateral = newLat;
    const ceilingS = ceilingY(session) - session.baseY;

    if (vert > 0 && desiredS >= topHeight - EPS && ceilingS >= topHeight - EPS) {
      session.s = topHeight;
      session.grace = 0;
      session.phase = 'exitTop';
      events.push({ type: 'exitTop' });
      return;
    }
    if (vert < 0 && desiredS <= 0) {
      session.s = 0;
      session.grace = 0;
      session.phase = 'exitBase';
      events.push({ type: 'exitBase' });
      return;
    }

    // Never snap down if a session somehow starts above its ceiling; it
    // simply cannot gain height there and grace runs out into a slide.
    session.s = clamp(desiredS, 0, Math.min(Math.max(ceilingS, prevS), topHeight));
    if (session.s >= ceilingS - EPS && ceilingS < topHeight - EPS) {
      if (session._graceAnchorY !== session.anchorY) {
        session._graceAnchorY = session.anchorY;
        session._graceLeft = session.graceTime;
      }
      if (session.phase !== 'grace') {
        session.phase = 'grace';
        session.grace = session._graceLeft;
        events.push({ type: 'ceiling', ceilingY: ceilingY(session) });
        if (session._graceLeft <= 0) startSlide(session, events);
      } else if (resetThisStep) {
        session.grace = session._graceLeft; // Fresh anchor, fresh grace.
      } else {
        session._graceLeft -= dt;
        session.grace = Math.max(0, session._graceLeft);
        if (session._graceLeft <= EPS) startSlide(session, events);
      }
    } else if (session.phase === 'grace') {
      // Dropped below the ceiling (or a reset raised it): grace pauses
      // with its remaining time intact for this anchor -- dipping does
      // not refresh it.
      session.phase = 'climb';
      session.grace = Math.max(0, session._graceLeft);
    }
  }
  function startSlide(session, events) {
    session.phase = 'slide';
    session.grace = 0;
    session._graceLeft = 0;
    session.slideVel = 0;
    events.push({ type: 'slideStart' });
  }

  return Object.freeze({
    DEFAULTS, deriveFace, fromRoute, createSession, step,
    ceilingY, isActive, isOnWall, position,
    entryGeometry, entryEligibility, nearestEntry,
    FACE_HOLD_OFFSET,
  });
});
