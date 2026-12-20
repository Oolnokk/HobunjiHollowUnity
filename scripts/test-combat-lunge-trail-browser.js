#!/usr/bin/env node
'use strict';
// Pixel-level smoke on the shipped Three.js bundles. Test direct GLSL and the
// WebGPU renderer's TSL-to-WebGL path; opt in to native WebGPU on capable hosts.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..'); // Locate the exact shipped bundles, not an npm Three version.
const runtime = path.join(root, 'docs/js/combat/lunge-trail-renderer.js');
const backends = process.env.REQUIRE_COMBAT_WEBGPU === '1' ? ['glsl', 'tsl-gl', 'tsl-gpu'] : ['glsl', 'tsl-gl'];

(async () => {
  for (const backend of backends) {
    const nativeGPU = backend === 'tsl-gpu'; // Native GPU execution is optional on headless CI hosts.
    const nodeMaterials = backend !== 'glsl';
    const browser = await chromium.launch({
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
      args: nativeGPU
        ? ['--enable-unsafe-webgpu', '--use-angle=vulkan', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--disable-vulkan-surface']
        : ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    });
    try {
      const page = await browser.newPage();
      const errors = []; // Collect renderer and shader errors even if the draw silently returns.
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      await page.setContent('<!doctype html><body></body>');
      await page.addScriptTag({ path: path.join(root, 'docs/vendor/three', nodeMaterials ? 'three.webgpu.global.min.js' : 'three.global.min.js') });
      await page.addScriptTag({ path: runtime });
      await page.addScriptTag({ path: path.join(root,'docs/js/combat/projectile-trail-renderer.js') });
      const result = await page.evaluate(async ({ nodeMaterials, nativeGPU }) => {
        const size = 256; // Aligned row size for GPU readback.
        window.HobunjiRenderer = { nodeMaterials };
        const renderer = nodeMaterials
          ? new THREE.WebGPURenderer({ forceWebGL: !nativeGPU, antialias: false })
          : new THREE.WebGLRenderer({ antialias: false });
        renderer.setSize(size, size);
        document.body.appendChild(renderer.domElement);
        if (nodeMaterials) await renderer.init();
        if (nativeGPU && !renderer.backend.isWebGPUBackend) throw Error('Native WebGPU test fell back to WebGL');
        const target = nodeMaterials ? new THREE.RenderTarget(size, size) : new THREE.WebGLRenderTarget(size, size);
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0);
        const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, .1, 20);
        camera.position.set(0, 8, 0); camera.up.set(0, 0, -1); camera.lookAt(0, 0, 0);
        const config = { outer: .28, inner: .19, life: .6, opacity: .85, grow: .8 };
        for (const [i, z] of [-.85, .85].entries()) {
          CombatLungeTrails.emit(scene, -.85, 0, z, 0xff0000, config);
          CombatLungeTrails.emit(scene, .85, 0, z, 0x00ffff, config);
        }
        // Render into an explicit target: no dependence on presentation/screenshot timing.
        async function readPixels() {
          renderer.setRenderTarget(target);
          renderer.render(scene, camera);
          let pixels;
          if (nodeMaterials) pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size);
          else {
            pixels = new Uint8Array(size * size * 4);
            renderer.readRenderTargetPixels(target, 0, 0, size, size, pixels);
          }
          return pixels;
        }
        async function capture(dt) {
          CombatLungeTrails.update(dt);
          const pixels = await readPixels();
          const counts = [0, 0, 0, 0]; // One populated quadrant per stamp, independent of readback row direction.
          let peak = 0, redPixels = 0, cyanPixels = 0, total = 0;
          for(let y=0;y<size;y++)for(let x=0;x<size;x++){
            const offset = (y*size+x)*4, r = pixels[offset], g = pixels[offset+1], b = pixels[offset+2];
            const intensity = Math.max(r,g,b);
            if (intensity < 8) continue;
            peak = Math.max(peak,intensity); total++; counts[(y>=size/2?2:0)+(x>=size/2?1:0)]++;
            if (r > g*2 && r > b*2) redPixels++;
            if (g > r*2 && b > r*2) cyanPixels++;
          }
          return { counts, peak, redPixels, cyanPixels, total, debug:CombatLungeTrails.debugSnapshot(), meshes:scene.children.length };
        }
        try {
          const early = await capture(.05), middle=await capture(.25), gone=await capture(.4);
          // Compare the shipped GPU extrusion with the former CPU vertex
          // equations for the same bent, wrapped three-lane history.
          const colors=[0xff0000,0x00ffff,0x00ff00].map(color=>({color}));
          const width=.045, points=[];
          const batch=CombatProjectileTrails.create(scene,colors,width,1.49,-1.8,0,0);
          for(let i=1;i<=22;i++){
            const point=new THREE.Vector3(-1.8+i*.15,0,Math.sin(i*.31)*.52);
            points.push(point);
            CombatProjectileTrails.update(batch,point.x,point.y,point.z);
          }
          const history=points.slice(-14);
          const actual=await readPixels();CombatProjectileTrails.release(batch);
          const pos=[],rgb=[],idx=[];
          for(let i=0;i<history.length;i++){
            const center=history[i],before=history[Math.max(0,i-1)],after=history[Math.min(history.length-1,i+1)];
            const dx=after.x-before.x,dz=after.z-before.z,len=Math.hypot(dx,dz)||1,px=-dz/len,pz=dx/len;
            const u=i/(history.length-1),half=width*(.18+u*.82),intensity=.05+.95*u*u;
            for(let lane=0;lane<colors.length;lane++){
              const offset=(lane-(colors.length-1)/2)*width*1.45,cx=center.x+px*offset,cz=center.z+pz*offset;
              const v=pos.length/3,col=new THREE.Color(colors[lane].color);
              pos.push(cx-px*half,center.y,cz-pz*half,cx+px*half,center.y,cz+pz*half);
              rgb.push(col.r*intensity,col.g*intensity,col.b*intensity,col.r*intensity,col.g*intensity,col.b*intensity);
              if(i<history.length-1)idx.push(v,v+1,v+6,v+1,v+7,v+6);
            }
          }
          const geo=new THREE.BufferGeometry();
          geo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
          geo.setAttribute('color',new THREE.Float32BufferAttribute(rgb,3));geo.setIndex(idx);
          const mat=new THREE.MeshBasicMaterial({transparent:true,opacity:.86,depthWrite:false,vertexColors:true,blending:THREE.AdditiveBlending,side:THREE.DoubleSide,fog:false});
          const ref=new THREE.Mesh(geo,mat);ref.frustumCulled=false;ref.renderOrder=1.49;scene.add(ref);
          const expected=await readPixels();scene.remove(ref);geo.dispose();mat.dispose();
          let rendered=0,expectedEnergy=0,errorEnergy=0;
          for(let i=0;i<expected.length;i+=4){
            if(Math.max(actual[i],actual[i+1],actual[i+2])>8)rendered++;
            for(let c=0;c<3;c++){expectedEnergy+=expected[i+c];errorEnergy+=Math.abs(expected[i+c]-actual[i+c]);}
          }
          return { early, middle, gone, trail:{rendered,relativeError:errorEnergy/Math.max(1,expectedEnergy)} };
        } finally { renderer.setRenderTarget(null); target.dispose(); renderer.dispose(); }
      }, { nodeMaterials, nativeGPU });
      assert.deepEqual(errors, [], backend + ': no shader/page errors');
      assert.equal(result.early.meshes, 1, backend + ': one batched mesh');
      assert.equal(result.early.debug.activeStamps, 4);
      assert(result.early.counts.every(count => count > 30), backend + ': each instance draws visible pixels');
      assert(result.early.redPixels > 60 && result.early.cyanPixels > 60, backend + ': distinct per-instance tint');
      assert(result.middle.total > result.early.total, backend + ': GPU grows the ring footprint');
      assert(result.middle.peak < result.early.peak, backend + ': GPU decreases opacity');
      assert.equal(result.middle.debug.attributeWrites, result.early.debug.attributeWrites, backend + ': no stationary attribute rewrite');
      assert.equal(result.gone.total, 0, backend + ': no remaining ring pixels after expiry');
      assert.equal(result.gone.meshes, 0, backend + ': empty batch detaches');
      assert(result.trail.rendered>100, backend + ': GPU comet trail produces visible pixels');
      assert(result.trail.relativeError<.08, backend + ': GPU comet ribbon matches previous CPU extrusion, error='+result.trail.relativeError);
      console.log(backend + ' lunge stamps and wrapped GPU comet ribbon passed pixel parity: ' + JSON.stringify(result.trail));
    } finally { await browser.close(); }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
