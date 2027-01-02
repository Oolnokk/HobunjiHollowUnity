// A drag-to-turn 3D viewport for one piece (window.Tool3DPreview), like the
// Loadout tab's weapon preview: the engraving station and the tool dye panel
// show a sprite canvas as a PNG plane, or a real model such as the T'nakatong.
(() => {
  'use strict';
  if (window.Tool3DPreview) return;

  const MAX_PIXEL_RATIO = 1.5, FRAME_MS = 1000 / 30; // Same budget as the loadout viewport.
  const PLANE_YAW = .85, PITCH = .35; // A flat sprite is never turned edge-on; a model turns all the way round.

  // Tool art is mostly empty canvas; frame just the art.
  function trimmed(canvas) {
    const { width, height } = canvas;
    const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    let left = width, top = height, right = -1, bottom = -1;
    for (let y = 0, i = 3; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
      if (data[i] < 16) continue;
      left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
    if (right < 0) return canvas;
    const out = Object.assign(document.createElement('canvas'), { width: right - left + 1, height: bottom - top + 1 });
    out.getContext('2d').drawImage(canvas, left, top, out.width, out.height, 0, 0, out.width, out.height);
    return out;
  }

  function create({ height = 280 } = {}) {
    const element = document.createElement('div');
    element.style.cssText = `position:relative;width:100%;height:${height}px;touch-action:none;cursor:grab`;
    let renderer = null, scene = null, camera = null, turntable = null, owned = null;
    let frame = 0, last = 0, yaw = 0, pitch = 0, drag = null, round = false, failed = false, mounted = false;

    function start() {
      if (renderer || failed) return !failed;
      try {
        const params = { alpha: true, antialias: false, powerPreference: 'low-power' };
        renderer = window.HobunjiRenderer ? window.HobunjiRenderer.create(params) : new THREE.WebGLRenderer(params);
      } catch (error) {
        failed = true;
        element.textContent = '3D preview unavailable.';
        window.__farmLog?.('[tool-preview] ' + error.message, 'warn');
        return false;
      }
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
      renderer.setClearColor(0x000000, 0);
      renderer.domElement.style.cssText = 'width:100%;height:100%;display:block';
      element.replaceChildren(renderer.domElement);
      scene = new THREE.Scene();
      scene.add(new THREE.AmbientLight(0xffffff, .75));
      const sun = new THREE.DirectionalLight(0xffffff, .45);
      sun.position.set(.6, 1, 1.4);
      scene.add(sun); // Lights shape a model; the PNG plane's material is unlit.
      camera = new THREE.PerspectiveCamera(32, 1, .01, 50);
      return true;
    }

    function drop() {
      if (turntable) scene.remove(turntable);
      owned?.();
      owned = turntable = null;
    }

    function mount(object, release, full) {
      drop();
      owned = release;
      round = full;
      yaw = pitch = 0;
      turntable = new THREE.Group();
      const holder = new THREE.Group();
      holder.add(object);
      turntable.add(holder);
      const bounds = new THREE.Box3().setFromObject(object);
      const size = bounds.getSize(new THREE.Vector3()), centre = bounds.getCenter(new THREE.Vector3());
      holder.position.copy(centre).negate();
      turntable.userData.size = size;
      scene.add(turntable);
    }

    function frameCamera() {
      const width = Math.max(1, element.clientWidth), tall = Math.max(1, element.clientHeight), size = turntable.userData.size;
      const canvas = renderer.domElement, ratio = renderer.getPixelRatio();
      if (canvas.width !== Math.floor(width * ratio) || canvas.height !== Math.floor(tall * ratio)) renderer.setSize(width, tall, false);
      camera.aspect = width / tall;
      camera.updateProjectionMatrix();
      const half = Math.tan(camera.fov * Math.PI / 360);
      const wide = round ? Math.hypot(size.x, size.z) : size.x;
      camera.position.set(0, 0, (Math.max(size.y / (2 * half), wide / (2 * half * camera.aspect)) + size.z / 2) * 1.15);
      camera.lookAt(0, 0, 0);
    }

    function tick(now) {
      frame = 0;
      if (element.isConnected) mounted = true;
      else if (mounted) return dispose(); // The panel that showed it was closed.
      frame = requestAnimationFrame(tick);
      if (!turntable || !element.clientHeight || now - last < FRAME_MS) return;
      last = now;
      frameCamera();
      turntable.rotation.set(pitch, yaw + Math.sin(now * .0006) * .12, 0);
      renderer.render(scene, camera);
    }
    const run = () => { if (!frame) frame = requestAnimationFrame(tick); };

    function showCanvas(source, label) {
      if (!start()) return;
      const art = trimmed(source);
      const surface = window.HobunjiSpritePngSurface;
      const map = surface.makeCanvasTexture(THREE, art, 'tool_preview');
      const material = surface.makeMaterial(THREE, map, 'tool_preview', { side: THREE.DoubleSide }); // PNG art: no generated outline.
      const geometry = new THREE.PlaneGeometry(art.width / art.height, 1);
      mount(new THREE.Mesh(geometry, material), () => { geometry.dispose(); material.dispose(); map.dispose(); }, false);
      element.setAttribute('aria-label', label || '');
      run();
    }

    function showModel(model, label, release) {
      if (!start()) return release?.();
      mount(model, release || null, true);
      element.setAttribute('aria-label', label || '');
      run();
    }

    function dispose() {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      if (!renderer) return;
      drop();
      renderer.dispose();
      renderer.forceContextLoss?.();
      renderer.domElement.remove();
      renderer = null;
      mounted = false;
    }

    element.addEventListener('pointerdown', event => {
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
      element.setPointerCapture?.(event.pointerId);
      event.preventDefault();
    });
    element.addEventListener('pointermove', event => {
      if (drag?.id !== event.pointerId) return;
      yaw += (event.clientX - drag.x) * .012;
      if (!round) yaw = Math.max(-PLANE_YAW, Math.min(PLANE_YAW, yaw));
      pitch = Math.max(-PITCH, Math.min(PITCH, pitch + (event.clientY - drag.y) * .006));
      drag.x = event.clientX;
      drag.y = event.clientY;
    });
    const release = () => { drag = null; };
    element.addEventListener('pointerup', release);
    element.addEventListener('pointercancel', release);

    return Object.freeze({ element, showCanvas, showModel, dispose });
  }

  window.Tool3DPreview = Object.freeze({ create, trimmed });
})();
