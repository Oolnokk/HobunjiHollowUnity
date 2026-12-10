// Renderer build counters: how often, and for what, the WebGPU renderer does
// first-use work mid-game. three's WebGPURenderer builds a node graph and WGSL
// shader, then a GPU pipeline, the first time it draws an (object, material,
// pass state) combination it has no cached render object for. That work is JS
// on the frame that needs it, so a burst of new combinations (hit flashes,
// damage text, a dying creature, a new enemy in view) shows up as one long
// pass with no extra draws. Pixel Probe's performance window reads these
// counters per frame (js/probe-performance-capture.js).
//
// Only cache-miss paths are wrapped (instance-level, on the game renderer's own
// RenderObjects / Nodes / backend objects): new render objects, node builds,
// shader modules and pipelines. The per-draw path is untouched.
(() => {
  'use strict';
  if (window.RendererBuildCounters) return;
  const MAX_EVENTS = 96; // Ring of recent builds for per-frame attribution.
  const clock = () => performance.now();
  const totals = { renderObjects: 0, renderObjectsMs: 0, nodeBuilds: 0, nodeBuildsMs: 0, programs: 0, programsMs: 0, pipelines: 0, pipelinesMs: 0 };
  const events = []; // { at, kind, ms, label }
  let installedOn = null, installedManagers = null; // Device recovery replaces managers on the same renderer.
  const round = n => Math.round(n * 1000) / 1000;

  // Unnamed meshes are labelled by their nearest named ancestor (`ancestor>Mesh`), so churn from
  // anonymous effect meshes still points at the system that owns them.
  function objectName(object) {
    if (object.name) return object.name;
    let node = object.parent;
    for (let hops = 0; node && hops < 6; node = node.parent, hops++) {
      if (node.name && !node.isScene) return `${node.name}>${object.type || 'Object3D'}`;
    }
    return node?.isScene ? `${node.name || 'scene'}>${object.type || 'Object3D'}` : (object.parent ? object.type || 'Object3D' : `detached ${object.type || 'Object3D'}`);
  }
  function label(object, material) {
    const pass = window.WorldRenderPipeline?.currentPass?.() || '-';
    const mat = material ? `${material.type || 'Material'}${material.name ? ':' + material.name : ''}` : '-';
    const obj = object ? objectName(object) : '-';
    return `${pass} | ${mat} | ${obj}`.slice(0, 160);
  }
  function note(kind, ms, text) {
    events.push({ at: clock(), kind, ms, label: text });
    if (events.length > MAX_EVENTS) events.shift();
  }
  // Wrap owner[key] in place; count it and record its time.
  function wrap(owner, key, kind, describe) {
    const original = owner?.[key];
    if (typeof original !== 'function' || original.hobunjiBuildCounter) return false;
    const wrapped = function (...args) {
      const t = clock();
      try { return original.apply(this, args); }
      finally {
        const ms = clock() - t;
        totals[kind]++; totals[kind + 'Ms'] += ms;
        note(kind, ms, describe(args));
      }
    };
    wrapped.hobunjiBuildCounter = true;
    owner[key] = wrapped;
    return true;
  }

  function install(renderer) {
    if (!renderer?.isWebGPURenderer) return false;
    const objects = renderer._objects, nodes = renderer._nodes, backend = renderer.backend;
    if (!objects || !nodes || !backend) return false; // Not initialised yet: renderer-backend calls again after init().
    if(installedOn===renderer && installedManagers?.objects===objects && installedManagers.nodes===nodes && installedManagers.backend===backend)return false;
    installedOn = renderer; installedManagers={objects,nodes,backend};
    // createRenderObject(nodes, geometries, renderer, object, material, scene, camera, lights, context, clipping, passId)
    wrap(objects, 'createRenderObject', 'renderObjects', a => label(a[3], a[4]));
    // getForRender(renderObject) builds a node graph + WGSL only when the render object has none and the
    // material's cache key is new; the cheap hit path is counted only through _createNodeBuilder below.
    const getForRender = nodes.getForRender;
    if (typeof getForRender === 'function' && !getForRender.hobunjiBuildCounter && typeof nodes._createNodeBuilder === 'function') {
      let built = 0;
      const create = nodes._createNodeBuilder;
      nodes._createNodeBuilder = function (...args) { built++; return create.apply(this, args); };
      nodes.getForRender = function (renderObject, ...rest) {
        const before = built, t = clock();
        const result = getForRender.call(this, renderObject, ...rest);
        if (built !== before) {
          const ms = clock() - t;
          totals.nodeBuilds++; totals.nodeBuildsMs += ms;
          note('nodeBuilds', ms, label(renderObject?.object, renderObject?.material));
        }
        return result;
      };
      nodes.getForRender.hobunjiBuildCounter = true;
    }
    wrap(backend, 'createProgram', 'programs', a => `${a[0]?.stage || '?'} shader | ${a[0]?.name || '-'}`);
    wrap(backend, 'createRenderPipeline', 'pipelines', a => label(a[0]?.object, a[0]?.material));
    return true;
  }

  function snapshot() {
    const out = { installed: !!installedOn };
    for (const [k, v] of Object.entries(totals)) out[k] = k.endsWith('Ms') ? round(v) : v;
    return out;
  }
  // Builds since `since` (a clock() value): counts per kind and the costliest labels.
  function since(start, limit = 4) {
    const per = { renderObjects: 0, renderObjectsMs: 0, nodeBuilds: 0, nodeBuildsMs: 0, programs: 0, programsMs: 0, pipelines: 0, pipelinesMs: 0 };
    const recent = [];
    for (const e of events) {
      if (e.at < start) continue;
      per[e.kind]++; per[e.kind + 'Ms'] += e.ms;
      if (e.kind !== 'programs') recent.push(e);
    }
    for (const k of Object.keys(per)) if (k.endsWith('Ms')) per[k] = round(per[k]);
    per.costliest = recent.sort((a, b) => b.ms - a.ms).slice(0, limit).map(e => ({ kind: e.kind, ms: round(e.ms), label: e.label }));
    per.ringFull = events.length >= MAX_EVENTS && events[0].at >= start; // Older builds in this span may have been dropped.
    return per;
  }

  // Raw recent builds since `start` (copies), oldest first, for callers that aggregate their own way.
  function eventsSince(start) {
    return events.filter(e => e.at >= start).map(e => ({ ...e }));
  }

  window.RendererBuildCounters = Object.freeze({ install, snapshot, since, eventsSince, get installed() { return !!installedOn; } });
})();
