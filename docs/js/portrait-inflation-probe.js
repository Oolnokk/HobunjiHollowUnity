// On-screen self-check for portrait inflation (js/portrait-inflation.js). Opt-in: add `&inflationProbe=1` to the URL together with
// `?portraitInflation=1`, or call HobunjiInflationProbe.run() from the console. It reports the active renderer/backend and draws a
// small test card twice with a second renderer, once plain and once with inflation attached, and compares how many pixels each covers.
// A card that inflates edge-on covers clearly more pixels, so PASS means the vertex shader really displaced geometry on THIS device.
(() => {
  'use strict';
  const THREE = window.THREE;
  const frames = n => new Promise(resolve => { const tick = () => (--n <= 0 ? resolve() : requestAnimationFrame(tick)); requestAnimationFrame(tick); });

  async function drawnPixels(attach) {
    const I = window.HobunjiPortraitInflation;
    const renderer = window.HobunjiRenderer.create({ antialias: false, alpha: false, preserveDrawingBuffer: true });
    renderer.setSize(160, 160);
    await window.HobunjiRenderer.ready?.(renderer);
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d'); g.fillStyle = '#e8e8e8'; g.beginPath(); g.arc(64, 64, 50, 0, 7); g.fill();
    const material = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, alphaTest: 0.5, side: THREE.DoubleSide });
    if (attach) I.attachMaterial(THREE, material, { height: 1, side: 0, sign: 1, card: true });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 14, 14), material); mesh.rotation.y = 1.1; // Seen at an angle so z shows as width.
    const scene = new THREE.Scene(); scene.background = new THREE.Color(0); scene.add(mesh);
    const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 10); camera.position.set(0, 0, 3); camera.lookAt(0, 0, 0);
    let count = 0;
    for (let i = 0; i < 6; i++) {
      renderer.render(scene, camera);
      await frames(2);
      const t = document.createElement('canvas'); t.width = t.height = 160;
      const x = t.getContext('2d'); x.drawImage(renderer.domElement, 0, 0);
      const d = x.getImageData(0, 0, 160, 160).data; count = 0;
      for (let k = 0; k < d.length; k += 4) if (d[k] > 100) count++;
    }
    renderer.dispose?.();
    return count;
  }

  async function run() {
    const I = window.HobunjiPortraitInflation, R = window.HobunjiRenderer;
    const info = { renderer: null, backend: null, flagOn: !!I?.getParams().enabled, plain: 0, inflated: 0, growth: 0, pass: false, error: null };
    try {
      if (!I || !R || !THREE) throw new Error('inflation module or renderer not loaded');
      const probe = R.create({ antialias: false }); await R.ready?.(probe);
      info.renderer = probe.isWebGPURenderer ? 'WebGPURenderer' : 'WebGLRenderer';
      info.backend = probe.backend ? (probe.backend.isWebGPUBackend ? 'WebGPU' : probe.backend.isWebGLBackend ? 'WebGL2 (fallback)' : 'unknown') : 'WebGL';
      info.gpuApi = !!navigator.gpu;
      probe.dispose?.();
      if (!info.flagOn) throw new Error('inflation is off: add ?portraitInflation=1');
      info.plain = await drawnPixels(false);
      info.inflated = await drawnPixels(true);
      info.growth = info.plain ? +(info.inflated / info.plain).toFixed(2) : 0;
      info.pass = info.growth > 1.15;
    } catch (e) { info.error = String(e && e.message || e); }
    return info;
  }

  function show(info) {
    let el = document.getElementById('inflationProbe');
    if (!el) {
      el = document.createElement('pre'); el.id = 'inflationProbe';
      Object.assign(el.style, { position: 'fixed', left: '8px', bottom: '8px', zIndex: 2147483647, margin: 0, padding: '8px 10px', font: '12px/1.4 monospace', color: '#fff', background: 'rgba(0,0,0,.85)', border: '2px solid #888', whiteSpace: 'pre-wrap', maxWidth: '90vw' });
      document.body.appendChild(el);
    }
    el.style.borderColor = info.error ? '#e0a030' : info.pass ? '#40c060' : '#e04040';
    el.textContent = 'Portrait inflation probe: ' + (info.error ? 'ERROR ' + info.error : info.pass ? 'PASS' : 'FAIL (no displacement)') +
      '\nrenderer: ' + info.renderer + '   backend: ' + info.backend + '   navigator.gpu: ' + info.gpuApi +
      '\ntest card pixels: plain ' + info.plain + ', inflated ' + info.inflated + ' (x' + info.growth + ')';
    return info;
  }

  window.HobunjiInflationProbe = { run, show: async () => show(await run()) };
  if (/[?&]inflationProbe=1/.test(location.search)) window.addEventListener('load', () => setTimeout(() => window.HobunjiInflationProbe.show(), 6000));
})();
