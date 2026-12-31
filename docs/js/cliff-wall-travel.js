// Continuous cliff wall travel: free movement on a wall plane, bounded by a
// vertical budget above the last anchor (ground or a passed handhold node).
// Pure data/math owner (no THREE, no DOM) so player, mount and creature
// callers share one session model and Node tests execute the real rules.
//
// Model:
//   - A face is a vertical plane: { plane:{normal,tangent,origin}, baseY,
//     topY, lateralMin, lateralMax, nodes?, boundary? }. `s` is height above
//     baseY, `lateral` is distance along the tangent from the origin.
//   - The climber may rise at most `budget` above `anchorY`. Passing within
//     `catchRadius` (wall-local, swept segment) of a handhold node above the
//     anchor resets anchorY to that node's exact height -- never to the
//     climber's current height, so wiggling near a node cannot creep.
//   - At the ceiling the climber gets `graceTime` seconds (lateral movement
//     still allowed) to reach a node; then they slide, accelerating to
//     `slideCap` with reduced steering, until a swept node arrests the slide
//     (anchor resets to it) or they reach the base and exit.
//   - Reaching the top within budget exits at the top; moving back down to
//     the base exits at the base. Boundary faces refuse to create a session.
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
    wallOffset: 0,      // Distance from the plane along the normal, for position().
  });
  const EPS = 1e-9;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const num = (v, fallback = 0) => (Number.isFinite(v) ? v : fallback);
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

  // deriveFace({normal, tangent?, origin?, baseY, topY, lateralMin?,
  //   lateralMax?, nodes?, boundary?}) -> face | null (invalid geometry).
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
    };
  }

  // fromRoute(route, opts?) -> face | null. Uses the route's nodes, normal,
  // tangent and project sampler when available. Lateral extent defaults to
  // the reset nodes' lateral span; widen with opts.lateralPad or explicit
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
    let lateralMin = Infinity, lateralMax = -Infinity;
    for (const n of nodes) {
      const lateral = Number.isFinite(n.lateral)
        ? n.lateral
        : (num(n.x) - origin.x) * tangent.x + (num(n.z) - origin.z) * tangent.z;
      if (lateral < lateralMin) lateralMin = lateral;
      if (lateral > lateralMax) lateralMax = lateral;
    }
    if (!Number.isFinite(lateralMin)) { lateralMin = 0; lateralMax = 0; }
    const pad = Math.max(0, num(opts.lateralPad));
    return deriveFace({
      normal, tangent, origin,
      baseY: base.y, topY: top.y,
      lateralMin: num(opts.lateralMin, lateralMin - pad),
      lateralMax: num(opts.lateralMax, lateralMax + pad),
      nodes, boundary: isBoundary(route), route,
      project: typeof route.project === 'function' ? route.project : null,
    });
  }

  // createSession(faceOrRoute, opts?) -> session | null.
  // Refuses boundary faces and invalid geometry. opts: budget/B, catchRadius,
  // climbSpeed, graceTime, slideCap, slideAccel, slideSteer, enterTime,
  // wallOffset, lateralMin/lateralMax, lateral, startS (height above baseY),
  // anchorY (defaults to baseY, or topY with fromTop), fromTop, nodes.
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
      nodes: Array.isArray(opts.nodes) ? opts.nodes : face.nodes,
      route: face.route,
      _enterElapsed: 0,
    };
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

  // World position on the wall plane (plus wallOffset along the normal).
  // Pass `out` to reuse an object in per-frame callers.
  function position(session, out = {}) {
    const { normal, tangent, origin } = session.plane;
    out.x = origin.x + tangent.x * session.lateral + normal.x * session.wallOffset;
    out.y = session.baseY + session.s;
    out.z = origin.z + tangent.z * session.lateral + normal.z * session.wallOffset;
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

  // Distance from point (px,py) to segment (ax,ay)-(bx,by), wall-local.
  function segmentDistance(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > EPS ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    t = clamp(t, 0, 1);
    return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
  }

  // step(session, input, dt, nodes?) -> events[]
  // input: {forward, lateral, back} analog -1..1 (back may be boolean);
  // forward climbs, back descends. nodes defaults to session.nodes.
  // Events: {type:'reset',node,anchorY,ceilingY} | {type:'ceiling',ceilingY}
  // | {type:'slideStart'} | {type:'catch',node,anchorY,ceilingY}
  // | {type:'exitTop'} | {type:'exitBase'} | {type:'lateralClamp',side}
  function step(session, input = {}, dt, nodes) {
    const events = [];
    if (!session || !Number.isFinite(dt) || dt <= 0) return events;
    if (session.phase === 'exitTop' || session.phase === 'exitBase') {
      session.pitchBlend = session.enterTime > 0
        ? Math.max(0, session.pitchBlend - dt / session.enterTime) : 0;
      return events;
    }
    const list = Array.isArray(nodes) ? nodes : session.nodes || [];
    const back = input.back === true ? 1 : num(input.back);
    let vert = clamp(num(input.forward) - back, -1, 1);
    let lat = clamp(num(input.lateral), -1, 1);
    const mag = Math.hypot(vert, lat);
    if (mag > 1) { vert /= mag; lat /= mag; }

    if (session.phase === 'enter') {
      session._enterElapsed += dt;
      session.pitchBlend = session.enterTime > 0
        ? clamp(session._enterElapsed / session.enterTime, 0, 1) : 1;
      if (session.pitchBlend >= 1) session.phase = 'climb';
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
      // itself is the base exit, not a catch).
      let caught = null, caughtY = -Infinity;
      for (const node of list) {
        if (!nodeLocal(session, node, _node)) continue;
        if (_node.s <= EPS || _node.s > prevS + EPS || _node.y <= caughtY) continue;
        if (segmentDistance(_node.lateral, _node.s, prevLat, prevS, newLat, newS) <= session.catchRadius + EPS) {
          caught = node; caughtY = _node.y;
        }
      }
      session.lateral = newLat;
      if (caught) {
        session.s = caughtY - session.baseY;
        session.anchorY = caughtY;
        session.slideVel = 0;
        session.grace = 0;
        session.phase = 'climb';
        events.push({ type: 'catch', node: caught, anchorY: session.anchorY, ceilingY: ceilingY(session) });
      } else if (newS <= 0) {
        session.s = 0;
        session.phase = 'exitBase';
        events.push({ type: 'exitBase' });
      } else {
        session.s = newS;
      }
      return events;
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
    // the ceiling are out of reach even inside the catch radius.
    let resetThisStep = false;
    for (;;) {
      let best = null, bestY = Infinity;
      for (const node of list) {
        if (!nodeLocal(session, node, _node)) continue;
        if (_node.y <= session.anchorY + EPS || _node.y > ceilingY(session) + EPS) continue;
        if (_node.y >= bestY) continue;
        if (segmentDistance(_node.lateral, _node.s, prevLat, prevS, newLat, desiredS) <= session.catchRadius + EPS) {
          best = node; bestY = _node.y;
        }
      }
      if (!best) break;
      resetThisStep = true;
      session.anchorY = bestY;
      events.push({ type: 'reset', node: best, anchorY: session.anchorY, ceilingY: ceilingY(session) });
    }

    session.lateral = newLat;
    const ceilingS = ceilingY(session) - session.baseY;

    if (vert > 0 && desiredS >= topHeight - EPS && ceilingS >= topHeight - EPS) {
      session.s = topHeight;
      session.grace = 0;
      session.phase = 'exitTop';
      events.push({ type: 'exitTop' });
      return events;
    }
    if (vert < 0 && desiredS <= 0) {
      session.s = 0;
      session.grace = 0;
      session.phase = 'exitBase';
      events.push({ type: 'exitBase' });
      return events;
    }

    // Never snap down if a session somehow starts above its ceiling; it
    // simply cannot gain height there and grace runs out into a slide.
    session.s = clamp(desiredS, 0, Math.min(Math.max(ceilingS, prevS), topHeight));
    if (session.s >= ceilingS - EPS && ceilingS < topHeight - EPS) {
      if (session.phase !== 'grace') {
        session.phase = 'grace';
        session.grace = session.graceTime;
        events.push({ type: 'ceiling', ceilingY: ceilingY(session) });
        if (session.grace <= 0) startSlide(session, events);
      } else if (resetThisStep) {
        session.grace = session.graceTime; // A fresh anchor earns fresh grace.
      } else {
        session.grace -= dt;
        if (session.grace <= 0) startSlide(session, events);
      }
    } else if (session.phase === 'grace') {
      // Dropped back below the ceiling (or a reset raised it): grace ends.
      session.phase = 'climb';
      session.grace = 0;
    }
    return events;
  }
  function startSlide(session, events) {
    session.phase = 'slide';
    session.grace = 0;
    session.slideVel = 0;
    events.push({ type: 'slideStart' });
  }

  return Object.freeze({
    DEFAULTS, deriveFace, fromRoute, createSession, step,
    ceilingY, isActive, position,
  });
});
