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
      page.on('pageerror', error => errors.push(error.stack || error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      // Reproduce the production config script's absolute URL without any network access.
      const fixture = 'http://combat-fixture.test/docs/';
      await page.route('http://combat-fixture.test/**', route => {
        const url = route.request().url();
        if (url === fixture + 'index.html') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' });
        if (url === fixture + 'config/config.js') return route.fulfill({ contentType: 'application/javascript', path: path.join(root, 'docs/config/config.js') });
        return route.abort();
      });
      await page.goto(fixture + 'index.html');
      await page.addScriptTag({ path: path.join(root, 'docs/vendor/three', nodeMaterials ? 'three.webgpu.global.min.js' : 'three.global.min.js') });
      await page.addScriptTag({ path: runtime });
      await page.addScriptTag({ path: path.join(root,'docs/js/combat/projectile-trail-renderer.js') });
      await page.addScriptTag({ url: fixture + 'config/config.js' });
      await page.addScriptTag({ path: path.join(root,'docs/js/combat/resource-system.js') });
      await page.addScriptTag({ path: path.join(root,'docs/js/combat/resource-rings.js') });
      await page.evaluate(()=>{window.Combat={abilities:{register(){}},deps:{},update(){},setMovementSpeedMul(){}};});
      await page.addScriptTag({ path: path.join(root,'docs/js/combat/combat-blink-dodge.js') });
      for (const script of ['outline-composite-material','impact-refraction','combat/weapon-enchantment-vfx','particle-anatomy','particle-compositor','status-vfx-recipes','status-vfx']) {
        await page.addScriptTag({path:path.join(root,'docs/js',script+'.js')});
      }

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
          function comparePixels(actual,expected){
            let rendered=0,expectedEnergy=0,errorEnergy=0;
            for(let i=0;i<expected.length;i+=4){
              if(Math.max(actual[i],actual[i+1],actual[i+2])>8)rendered++;
              for(let c=0;c<3;c++){expectedEnergy+=expected[i+c];errorEnergy+=Math.abs(expected[i+c]-actual[i+c]);}
            }
            return {rendered,relativeError:errorEnergy/Math.max(1,expectedEnergy)};
          }
          const trail=comparePixels(actual,expected);
          // Draw exactly the same production health/stamina/footing/affliction
          // HUD once through each backend, including colored glow, risk dashes,
          // black seams and the target halo. Disable only the optional GPU
          // geometry capability during synchronous construction of the reference.
          const ringActor=()=>({health:67,maxHealth:100,stamina:42,maxStamina:100,footing:52,maxFooting:100,
            exhaustion:{active:false,blackStamina:100},afflictions:{bleedingHealth:9,woundedStamina:15,infectedStamina:7}});
          const gpuActor=ringActor(),cpuActor=ringActor();
          const clearPulses=hud=>{for(const g of hud.children[0].children){g.position.set(0,0,0);g.scale.setScalar(1);}};
          clearPulses(ResourceRings.updateRingHud(gpuActor,scene,1.1,{isTarget:true}));
          const gpuRing=await readPixels();ResourceRings.disposeRingHud(gpuActor);
          const nativeInstancer=THREE.InstancedBufferGeometry;
          try{THREE.InstancedBufferGeometry=undefined;clearPulses(ResourceRings.updateRingHud(cpuActor,scene,1.1,{isTarget:true}));}
          finally{THREE.InstancedBufferGeometry=nativeInstancer;}
          const cpuRing=await readPixels();ResourceRings.disposeRingHud(cpuActor);
          const rings=comparePixels(gpuRing,cpuRing);
          // Native GPU portrait skeleton versus the previous CPU-baked pose.
          // Use real texture alpha and a nontrivial parent transform, then
          // move the source rig without changing the already captured ghost.
          camera.position.set(0,0,8);camera.up.set(0,1,0);camera.lookAt(0,0,0);
          const actorRoot=new THREE.Group();actorRoot.position.x=.17;actorRoot.rotation.z=.09;scene.add(actorRoot);
          const portraitGeometry=new THREE.PlaneGeometry(1.4,2.2,8,8);
          const bindPositions=portraitGeometry.getAttribute('position'),weights=[],bones=[];
          for(let i=0;i<bindPositions.count;i++){const w=THREE.MathUtils.clamp((bindPositions.getY(i)+1.1)/2.2,0,1);weights.push(1-w,w,0,0);bones.push(0,1,0,0);}
          portraitGeometry.setAttribute('skinWeight',new THREE.Float32BufferAttribute(weights,4));portraitGeometry.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(bones,4));
          const canvas=document.createElement('canvas');canvas.width=canvas.height=32;const ctx=canvas.getContext('2d');ctx.fillStyle='#19c8ff';ctx.fillRect(1,1,30,30);ctx.clearRect(4,13,9,8);ctx.fillStyle='#f08320';ctx.fillRect(18,2,9,9);
          const sourceTexture=new THREE.CanvasTexture(canvas);
          const sourceMaterial=new THREE.MeshBasicMaterial({map:sourceTexture,transparent:true,alphaTest:.001,side:THREE.DoubleSide});sourceMaterial.name='npc_avatar_skinned_test';sourceMaterial.skinning=true;
          const portrait=new THREE.SkinnedMesh(portraitGeometry,sourceMaterial);actorRoot.add(portrait);
          const base=new THREE.Bone(),top=new THREE.Bone();base.add(top);top.position.y=.4;portrait.add(base);scene.updateMatrixWorld(true);portrait.bind(new THREE.Skeleton([base,top]));
          top.rotation.z=.47;top.position.x=.24;scene.updateMatrixWorld(true);
          const player={x:0,y:0,lunging:false,dodging:false,stamina:200};
          Combat.deps={player,playerMesh:actorRoot,TILE:64,hostileObjects:[],getCurrentArea:()=>null};
          HobunjiDodgeFeedback.setAfterimagesEnabled(true);Combat.update(0);player.x=64;player.lunging=true;Combat.update(0);
          const ghost=scene.children.find(child=>child.name==='combat_portrait_afterimage');
          if(!ghost?.isSkinnedMesh)throw Error('GPU ghost did not spawn');
          if(sourceTexture.image!==canvas)throw Error('source portrait texture overwritten by snapshot');
          // Build a CPU-baked reference from the original posed source, not
          // the ghost palette being tested. Source transforms remain in ghost.matrix.
          const frozenGeometry=portraitGeometry.clone(),baked=frozenGeometry.getAttribute('position'),vertex=new THREE.Vector3();
          for(let i=0;i<baked.count;i++){vertex.fromBufferAttribute(bindPositions,i);(portrait.applyBoneTransform||portrait.boneTransform).call(portrait,i,vertex);baked.setXYZ(i,vertex.x,vertex.y,vertex.z);}
          baked.needsUpdate=true;frozenGeometry.deleteAttribute('skinIndex');frozenGeometry.deleteAttribute('skinWeight');
          top.rotation.z=-.8;scene.updateMatrixWorld(true);scene.remove(actorRoot);
          const gpuGhost=await readPixels();scene.remove(ghost);
          const frozenMaterial=ghost.material.clone();frozenMaterial.skinning=false;
          const cpuGhost=new THREE.Mesh(frozenGeometry,frozenMaterial);cpuGhost.matrixAutoUpdate=false;cpuGhost.matrix.copy(ghost.matrix);cpuGhost.matrixWorldNeedsUpdate=true;cpuGhost.renderOrder=ghost.renderOrder;cpuGhost.frustumCulled=false;scene.add(cpuGhost);
          const cpuGhostPixels=await readPixels();scene.remove(cpuGhost);
          const afterimage=comparePixels(gpuGhost,cpuGhostPixels);
          HobunjiDodgeFeedback.setAfterimagesEnabled(false);frozenGeometry.dispose();frozenMaterial.dispose();portraitGeometry.dispose();sourceMaterial.dispose();sourceTexture.dispose();portrait.skeleton.dispose?.();
          // Actual refraction pixels, on a high-contrast surface. A successful
          // pass counter alone cannot prove that the shader draws anything.
          const ground=new THREE.Group(),tileGeometry=new THREE.PlaneGeometry(.25,.25);
          const tileMaterials=[new THREE.MeshBasicMaterial({color:0x223344}),new THREE.MeshBasicMaterial({color:0xddddaa})];
          for(let z=0;z<16;z++)for(let x=0;x<16;x++){
            const tile=new THREE.Mesh(tileGeometry,tileMaterials[(x+z)%2]);tile.rotation.x=-Math.PI/2;tile.position.set((x-7.5)*.25,0,(z-7.5)*.25);ground.add(tile);
          }
          scene.add(ground);
          camera.position.set(0,8,0);camera.up.set(0,0,-1);camera.lookAt(0,0,0);camera.updateMatrixWorld(true); // Restore the ground-facing view after the portrait test.
          const basePixels=await readPixels();
          ImpactRefraction.setModeSetting('full');
          ImpactRefraction.spawn({position:[0,.1,0],normal:[0,1,0],radius:1.2,strength:1,life:.55,scene});
          const birth=performance.now();
          ImpactRefraction.update(birth+100);
          const drew=ImpactRefraction.renderPass(renderer,camera,target,scene);
          const refracted=nodeMaterials?await renderer.readRenderTargetPixelsAsync(target,0,0,size,size):new Uint8Array(size*size*4);
          if(!nodeMaterials)renderer.readRenderTargetPixels(target,0,0,size,size,refracted);
          let changed=0,outside=0;
          for(let y=0;y<size;y++)for(let x=0;x<size;x++){
            const i=(y*size+x)*4;
            if(Math.abs(refracted[i]-basePixels[i])>16){if(Math.hypot(x-size/2,y-size/2)<90)changed++;else outside++;}
          }
          const impact={drew,changed,outside,debug:ImpactRefraction.debugStats()};
          ImpactRefraction.clear(); // Test a wall impact from an oblique view as well as a directly overhead ground impact.
          ground.rotation.x=Math.PI/2;
          camera.position.set(2,1,8);camera.up.set(0,1,0);camera.lookAt(0,0,0);camera.updateMatrixWorld(true);
          const wallBefore=await readPixels();
          ImpactRefraction.spawn({position:[0,0,.1],normal:[0,0,1],tangent:[1,0,0],radius:1.2,strength:1,life:.55,scene});
          ImpactRefraction.update(performance.now()+100);
          const wallDrew=ImpactRefraction.renderPass(renderer,camera,target,scene);
          const wallAfter=nodeMaterials?await renderer.readRenderTargetPixelsAsync(target,0,0,size,size):new Uint8Array(size*size*4);
          if(!nodeMaterials)renderer.readRenderTargetPixels(target,0,0,size,size,wallAfter);
          let wallChanged=0,wallOutside=0;
          for(let y=0;y<size;y++)for(let x=0;x<size;x++){
            const i=(y*size+x)*4;
            if(Math.abs(wallAfter[i]-wallBefore[i])>16){if(Math.hypot(x-size/2,y-size/2)<90)wallChanged++;else wallOutside++;}
          }
          impact.wall={drew:wallDrew,changed:wallChanged,outside:wallOutside};
          ImpactRefraction.dispose();scene.remove(ground);tileGeometry.dispose();tileMaterials.forEach(m=>m.dispose());
          // A live unrigged actor should still emit a visible authored
          // punishment burst even with no semantic mouth/limb sockets.
          const callbacks=new Map();
          window.RuntimeFrameScheduler={register(id,fn){callbacks.set(id,fn);},setEnabled(){}};
          camera.position.set(0,1.1,4);camera.up.set(0,1,0);camera.lookAt(0,.6,0);camera.updateMatrixWorld(true);
          const unrigged=new THREE.Group();scene.add(unrigged);
          const portraitPlane=new THREE.Mesh(new THREE.PlaneGeometry(.7,1.2),new THREE.MeshBasicMaterial({color:0x3b3b3b}));
          portraitPlane.position.y=.6;unrigged.add(portraitPlane);
          window.WorldRenderPipeline={getActiveScene:()=>scene,camera};
          const animal={id:'unrigged-animal',root:unrigged,health:100};
          window.RangedWeapons={actorHitbox:()=>({box:new THREE.Box3(new THREE.Vector3(-.35,0,-.35),new THREE.Vector3(.35,1.2,.35))})};
          const before=await readPixels();
          StatusVfx.trigger(animal,'infectedStamina');
          for(let i=0;i<23;i++)callbacks.forEach(fn=>fn({deltaMs:1000/60}));
          const after=await readPixels();let statusPixels=0;
          for(let i=0;i<after.length;i+=4){if(Math.abs(after[i]-before[i])+Math.abs(after[i+1]-before[i+1])+Math.abs(after[i+2]-before[i+2])>35)statusPixels++;}
          const status={pixels:statusPixels,debug:StatusVfx.debugSnapshot(),particles:ParticleCompositor.debugSnapshot()};
          ParticleCompositor.clear();scene.remove(unrigged);portraitPlane.geometry.dispose();portraitPlane.material.dispose();
          return { early, middle, gone, trail, rings, afterimage, impact, status };
        } finally { renderer.setRenderTarget(null); target.dispose(); renderer.dispose(); }
      }, { nodeMaterials, nativeGPU });
      console.log(backend + ' combat visual pixel parity: '+JSON.stringify({trail:result.trail,rings:result.rings,afterimage:result.afterimage}));
      console.log(backend+' impact/status pixels: '+JSON.stringify({impact:result.impact,status:result.status}));
      assert.ok(result.impact.drew && result.impact.changed>30,backend+': refraction actually changes nearby pixels');
      assert.ok(result.impact.outside<20,backend+': no unrelated full-frame colour changes');
      assert.ok(result.impact.wall.drew && result.impact.wall.changed>30 && result.impact.wall.outside<20,backend+': oblique wall impact changes nearby pixels only');
      assert.ok(result.status.debug.startedBursts===1&&result.status.debug.fallbackBirths>0&&result.status.particles.particles>0&&result.status.pixels>5,backend+': missing rig socket still produces visible authored particles');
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
      assert(result.rings.rendered>100,backend+': resource rings draw visible pixels');
      assert(result.rings.relativeError<.08,backend+': parametric resource HUD matches CPU tessellation, error='+result.rings.relativeError);
      assert(result.afterimage.rendered>100,backend+': frozen GPU portrait draws visible pixels');
      assert(result.afterimage.relativeError<.08,backend+': frozen GPU portrait matches CPU skinning, error='+result.afterimage.relativeError);
    } finally { await browser.close(); }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
