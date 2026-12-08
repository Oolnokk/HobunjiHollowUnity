#!/usr/bin/env node
'use strict';
// Real Three.js r128 WebGL pixels, not just source signatures: pants and portrait
// lie on the same rest plane. The portrait wins the coplanar tie-break on BOTH
// camera sides; transparent portrait coverage must not hide pants elsewhere.
const assert = require('node:assert/strict');
const path = require('node:path');
let chromium;
try { ({ chromium } = require('playwright')); } catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  console.log('SKIP pants portrait depth WebGL: playwright unavailable');
  process.exit(0);
}
const root = path.resolve(__dirname, '..'); // Read actual shipped scripts/garment records.
const pageErrors = []; // Captured so CI failures also have mobile-readable diagnostics.
(async () => {
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: ['--enable-webgl', '--use-gl=angle',
      '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    const page = await browser.newPage({ viewport: { width: 450, height: 450 } });
    page.on('pageerror', error => pageErrors.push(error.stack || String(error)));
    page.on('console', message => { if (message.type() === 'error') pageErrors.push(message.text()); });
    await page.setContent('<!doctype html><html><body></body></html>');
    await page.addScriptTag({ path: require.resolve('three/build/three.min.js') });
    for (const script of [
      'docs/config/pants-rigs.js',
      'docs/js/pants-rig-core.js',
      'docs/js/pants-garment-renderer.js',
    ]) await page.addScriptTag({ path: path.join(root, script) });

    const result = await page.evaluate(async () => {
      const T = window.THREE, R = window.PantsGarmentRenderer, rigs = window.HOBUNJI_PANTS_RIGS;
      if (!T || !R || !rigs) throw Error('Production pants and Three.js r128 scripts did not load');
      window.ClothingWeavingSystem = {
        async renderClothingLayers() {
          const canvas = document.createElement('canvas'); // Deterministic, fully opaque cuff art for pixel checks.
          canvas.width = canvas.height = 4;
          const context = canvas.getContext('2d');
          context.fillStyle = '#00ffff';
          context.fillRect(0, 0, 4, 4);
          return { canvas };
        },
      };
      const scene = new T.Scene();
      scene.background = new T.Color(0x080808);
      const model = new T.Group();
      scene.add(model);
      const portrait = new T.Mesh(new T.PlaneGeometry(1, 2), new T.MeshBasicMaterial({
        color: 0xf02020, transparent: true, alphaTest: 0.01, depthTest: true,
        depthWrite: true, side: T.DoubleSide,
      }));
      portrait.name = 'frontPlane';
      portrait.userData.hobunjiPlaneFace = 'front';
      portrait.position.y = 1;
      portrait.renderOrder = 2;
      model.add(portrait);
      const legs = new T.Group();
      model.add(legs);
      for (const [side, x] of [['left', -0.15], ['right', 0.15]]) {
        const thigh = new T.Group(), calf = new T.Group();
        thigh.name = side + '_thigh';
        thigh.position.set(x, 0.85, 0.02);
        calf.name = side + '_calf';
        calf.position.set(0, -0.42, 0);
        calf.userData.hobunjiCalfLength = 0.42;
        thigh.add(calf);
        legs.add(thigh);
      }
      model.updateMatrixWorld(true);
      const pants = R.attach(T, {
        avatarGroup: model, legHandle: { group: legs }, speciesId: 'kenkari', gender: 'female',
        garmentRecord: rigs.garments.pants_basic,
        characterRecord: rigs.characters.__default, meshBudget: 'npc',
      });
      if (!pants) throw Error('Pants garment did not attach');
      await pants.readyPromise;
      if (!pants.mesh || !pants.material || !pants.ready) throw Error('Pants material did not render');
      pants.update();
      pants.geometry.computeBoundingBox();
      pants.geometry.computeBoundingSphere();
      pants.alignToRest();
      const restBoundsInvalidated = pants.geometry.boundingBox === null
        && pants.geometry.boundingSphere === null; // The next frame recomputes the new rest geometry lazily.
      pants.geometry.computeBoundingBox();
      const mat = pants.material;
      const box = new T.Box3().setFromBufferAttribute(pants.geometry.getAttribute('position'));
      const cx = (box.min.x + box.max.x) * 0.5;
      const cy = (box.min.y + box.max.y) * 0.5;
      const radius = Math.max(0.2, (box.max.x - box.min.x) * 0.6, (box.max.y - box.min.y) * 0.6);
      const camera = new T.OrthographicCamera(cx - radius, cx + radius, cy + radius,
        cy - radius, 0.1, 10);
      camera.position.set(cx, cy, 3);
      camera.lookAt(cx, cy, 0);
      const renderer = new T.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
      renderer.setPixelRatio(1);
      renderer.setSize(128, 128);
      renderer.setClearColor(0x080808);
      document.body.appendChild(renderer.domElement);
      const gl = renderer.getContext();
      if (!gl) throw Error('Chromium did not provide a WebGL context');
      const read = () => {
        renderer.render(scene, camera);
        const pixels = new Uint8Array(128 * 128 * 4);
        gl.readPixels(0, 0, 128, 128, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        let cyan = 0, red = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
          if (g > 100 && b > 100 && r < 95) cyan++;
          if (r > 130 && r > g * 1.8 && r > b * 1.8) red++;
        }
        return { cyan, red };
      };
      portrait.visible = false;
      const unoccluded = read(); // Guards against a false success from invisible pants.
      portrait.visible = true;
      portrait.scale.set(10, 10, 1); // Entire garment is now covered by real opaque portrait pixels.
      portrait.updateMatrixWorld(true);
      const front = read();
      camera.position.set(cx, cy, -3);
      camera.lookAt(cx, cy, 0);
      camera.updateProjectionMatrix();
      const back = read();
      // A DIFFERENT actor's solid portrait is just 0.004 units in front of this actor's
      // pants. The previous +0.012 pants placement defeated that nearer silhouette.
      portrait.visible = false;
      const otherActor = new T.Group(); // Independent scene actor, not a child of the pants wearer.
      scene.add(otherActor);
      const otherPortrait = portrait.clone();
      otherPortrait.visible = true; // Cloning the deliberately hidden wearer portrait must not hide the independent actor.
      otherPortrait.position.z = 0.004;
      otherActor.add(otherPortrait);
      camera.position.set(cx, cy, 3);
      camera.lookAt(cx, cy, 0);
      const other = read();
      scene.remove(otherActor);
      const result = {
        revision: T.REVISION, unoccluded, front, back, other, restZ: pants.basePositions[2],
        restBoundsInvalidated,
        material: { depthTest: mat.depthTest, depthWrite: mat.depthWrite,
          offset: mat.polygonOffset, factor: mat.polygonOffsetFactor, units: mat.polygonOffsetUnits },
        bodyBounds: [box.min.toArray(), box.max.toArray()],
      }; // Copyable failure data without browser DevTools.
      pants.dispose();
      renderer.dispose();
      return result;
    });
    assert.equal(result.revision, '128', 'tested the shipping Three.js revision');
    assert.equal(result.restBoundsInvalidated, true,
      'rare pants-rest realignment invalidates scissor bounds for recomputation without per-frame work');
    assert(result.unoccluded.cyan > 50, 'the neutral pant mesh actually renders visible cyan pixels: ' + JSON.stringify(result));
    assert(result.front.red > 50 && result.front.cyan === 0,
      'front portrait blocks every coplanar pants pixel: ' + JSON.stringify(result));
    assert(result.back.red > 50 && result.back.cyan === 0,
      'rear-facing portrait blocks every coplanar pants pixel: ' + JSON.stringify(result));
    assert(result.other.red > 50 && result.other.cyan === 0,
      'an independent actor portrait 0.004 nearer to the camera blocks another actor\'s pants: ' + JSON.stringify(result));
    assert(Math.abs(result.restZ) < 1e-6, 'neutral garment has no +0.012 portrait penetration');
    assert(result.material.depthTest && result.material.depthWrite && result.material.offset
      && result.material.factor > 0 && result.material.units > 0,
    'pants use real depth and a rearward camera-independent coplanar offset');
    for (const script of ['render-layers', 'render-hooks', 'social-action-r128-render-bridge',
      'surface-occlusion-composer', 'held-object-render-order']) {
      await page.addScriptTag({ path: path.join(root, 'docs/js', script + '.js') });
    }
    const heldPixels = await page.evaluate(() => {
      const T = window.THREE, held = window.HeldObjectRenderOrder; // Shipping replay and unmodified native WebGL renderer.
      const renderer = new T.WebGLRenderer({ antialias: false, stencil: true });
      renderer.setSize(128, 128, false);
      const camera = new T.OrthographicCamera(-3, 3, 3, -3, 0.1, 20); // Sample the same world X on every depth plane.
      camera.position.y = 6;
      camera.up.set(0, 0, -1);
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld(true);
      const output = {}; // Capture cold and warm RGBA reads from each independent framebuffer and scene.
      for (const mode of ['cold', 'lower-floor', 'no-stencil', 'water', 'slush', 'player-off', 'actor-defaults', 'water-all-off', 'slush-all-off', 'water-player-off', 'slush-single-pass', 'slush-single-pass-all-off', 'slush-mixed-cover', 'slush-scissored-sheet', 'slush-nonplanar']) {
        const scene = new T.Scene(), player = new T.Group(), holder = new T.Group();
        const localProof = mode === 'slush-scissored-sheet' || mode === 'slush-nonplanar'; // Exercise scissor proof without a whole-chunk certificate.
        const testCombinedSlush = localProof || mode.startsWith('slush-single-pass') || mode === 'slush-mixed-cover';
        scene.add(player, holder);
        holder.userData.hobunjiHeldPortraitOwner = player; // The main-hand holder is a scene sibling in gameplay.
        window.PlayerBodyTransformComposer = { getPlayerMesh: () => player, getVisualRoots: () => [] };
        window.GridTileAccessors = { getCurrentArea: () => 'pixel-test' };
        const plane = (color, x, y, size, parent = scene) => {
          const mesh = new T.Mesh(new T.PlaneGeometry(size, size), new T.MeshBasicMaterial({ color }));
          mesh.position.set(x, y, 0);
          mesh.rotation.x = -Math.PI / 2;
          parent.add(mesh);
          return mesh;
        };
        const base = plane(0x00ff00, 0, 1, 6); // Authored floors must occlude held parts that intersect solid ground.
        base.material.userData.hobunjiInteriorFloorMaterial = true;
        held.markGroundMesh(base, 'interior-floor');
        window.DevRandomRuin = { getPlayerGroundSupportY: () => 1 };
        player.position.y = 1;
        held.markHeldPlane(plane(0xff0000, -0.45, 0.55, 0.3, holder));
        const flailX = mode === 'no-stencil' ? 2 : 0.45; // Also sample a distant part when the target has no stencil.
        const flail = plane(0x0000ff, flailX, 0.55, 0.3, holder);
        flail.userData.hobunjiWeaponAssemblyPart = true;
        held.markHeldPlane(flail);
        const hand = new T.Mesh(new T.SphereGeometry(0.12, 12, 8), new T.MeshBasicMaterial({ color: 0xff00ff }));
        hand.userData.hobunjiProceduralHand = true;
        hand.position.set(-1.05, 0.55, 0);
        holder.add(hand);
        held.markHeldPlane(hand);
        const visibleWeapon = plane(0xff0000, 0, 1.05, 0.3, holder); // Visible positive control: above the floor, below the water.
        visibleWeapon.userData.hobunjiDualWieldDuplicate = true;
        held.markHeldPlane(visibleWeapon);
        if (mode === 'lower-floor') held.markGroundMesh(plane(0xffff00, -0.45, 0.76, 0.5), 'interior-floor');
        const wall = plane(0xffff00, 1.05, 1.25, 0.3); // Unregistered solid scenery must retain ordinary occlusion.
        held.markHeldPlane(plane(0xff0000, 1.05, 0.55, 0.25, holder));
        let water = null; // Water should tint the unobstructed weapon independently of ground depth.
        let crossingPortrait = null; // One portrait crosses the real cover height, so selection alone cannot decide individual pixels.
        let pet = null, petSplit = null, wetPants = null, dryFoot = null, dryPetOverlap = null; // Extra depth subjects, away from the gear/portrait controls.
        if (mode.startsWith('water') || mode.startsWith('slush')) {
          // Two wet gear islands at z=0 and z=0.5 guarantee that the
          // unmarked gap at z=0.25 lies INSIDE their union replay bounds.
          const secondWeapon = plane(0xff0000, 0, 1.05, 0.2, holder);
          secondWeapon.position.z = 0.5;
          secondWeapon.userData.hobunjiDualWieldDuplicate = true;
          held.markHeldPlane(secondWeapon);
          water = plane(0x0000ff, visibleWeapon.position.x, 1.1, 0.8);
          water.position.z = 0.25;
          if (mode.startsWith('water')) water.userData.waterSurfaceRole = 'test-cover';
          else {
            water.userData.environmentSurfaceMicroPlateau = true;
            water.material.userData.environmentSurfaceMicroPlateauMaterial = 'slush';
          }
          Object.assign(water.material, { transparent: true, opacity: 0.5, depthWrite: false });
          water.renderOrder = 0; // Same early world order as local water and the live slush cap.
          crossingPortrait = new T.Mesh(new T.PlaneGeometry(0.18, 0.5), new T.MeshBasicMaterial({
            color: 0xff0000, transparent: true, depthWrite: false, depthTest: true, alphaTest: 0.01,
          }));
          crossingPortrait.name = 'player_avatar_front_plane';
          crossingPortrait.position.set(0.28, 0.1, 0.25); // World center Y=1.1; the tilted card crosses the water/slush mesh.
          crossingPortrait.rotation.x = -Math.PI / 4;
          crossingPortrait.renderOrder = 2;
          player.add(crossingPortrait);
          // A second cover exercises an independent bank: the wearer stands outside
          // its wet tile, and a visible pet split is not a normally registered portrait.
          const bank = plane(0x0000ff, -2.5, 1.1, 1.0);
          bank.position.z = 0.5;
          bank.userData = { ...water.userData };
          bank.material.userData = { ...water.material.userData };
          Object.assign(bank.material, { transparent: true, opacity: 0.5, depthWrite: false });
          bank.renderOrder = 0;
          bank.userData.hobunjiWaterTileFootprint = { bounds: [-3, 0, -2, 1] };
          if (testCombinedSlush) {
            const cap = new T.Group(); // Mirrors the generated root with disjoint horizontal slabs in world-grid coordinates.
            scene.add(cap);
            for (const cover of [water, bank]) {
              cover.updateMatrix();
              cover.geometry.applyMatrix4(cover.matrix);
              cover.position.set(0, 0, 0);
              cover.rotation.set(0, 0, 0);
              cap.add(cover);
              cover.geometry.computeBoundingBox();
              cover.geometry.userData.hobunjiFlatSlushCap = !localProof;
              cover.userData.environmentSurfaceRuntime = true;
              if (localProof) {
                const {min, max} = cover.geometry.boundingBox;
                const bounds = [Math.floor(min.x), Math.floor(min.z), Math.ceil(max.x), Math.ceil(max.z)];
                const count = (bounds[2] - bounds[0]) * (bounds[3] - bounds[1]);
                cover.userData.hobunjiWaterTileFootprint = { staticSlush: true, bounds,
                  slushTileHeights: new Float32Array(count).fill(max.y),
                  slushTileMinHeights: new Float32Array(count).fill(mode === 'slush-nonplanar' ? min.y - 0.05 : min.y) };
              } else {
                cover.userData.hobunjiWaterTileFootprint = { staticSlush: true };
              }
            }
            if (mode === 'slush-mixed-cover') {
              bank.userData.waterSurfaceRole = 'test-cover';
              delete bank.material.userData.environmentSurfaceMicroPlateauMaterial;
            }
          }
          wetPants = plane(0xff0000, -2.5, 0.05, 0.20, player);
          wetPants.position.z = 0.25;
          wetPants.userData.hobunjiPantsGarment = true;
          wetPants.material.transparent = true;
          wetPants.renderOrder = 28;
          held.markWaterOccludedMesh(wetPants);
          dryFoot = plane(0xff0000, -2.5, 0.20, 0.20, player);
          dryFoot.position.z = 0.75;
          dryFoot.userData.hobunjiProceduralFoot = true;
          held.markWaterOccludedMesh(dryFoot);
          const wetHand = plane(0xff0000, -2.5, 1.05, 0.16, holder);
          wetHand.position.z = 0.45;
          wetHand.userData.hobunjiProceduralHand = true;
          held.markHeldPlane(wetHand);
          const wetFoot = plane(0xff0000, -2.8, 0.05, 0.16, player);
          wetFoot.position.z = 0.78;
          wetFoot.userData.hobunjiProceduralFoot = true;
          held.markWaterOccludedMesh(wetFoot);
          const companion = new T.Group(); // Ordinary animal card, not a shoulder pet or named humanoid portrait.
          companion.position.set(-2.5, 1, 0.5);
          scene.add(companion);
          const animalFront = plane(0xff0000, 0.3, 0.05, 0.16, companion);
          animalFront.position.z = -0.28;
          animalFront.name = 'companion_species_front_plane';
          animalFront.userData.hobunjiPlaneFace = 'front';
          Object.assign(animalFront.material, { transparent: true, depthWrite: false, alphaTest: 0.01 });
          animalFront.renderOrder = 2;
          const animalBack = plane(0xff0000, 0.3, 0.20, 0.16, companion);
          animalBack.position.z = -0.08;
          animalBack.name = 'companion_species_back_plane';
          animalBack.userData.hobunjiPlaneFace = 'back';
          Object.assign(animalBack.material, { transparent: true, depthWrite: false, alphaTest: 0.01 });
          animalBack.renderOrder = 2;
          const petRoot = new T.Group(); // Exercise the real paired color-order API.
          petRoot.position.set(-2.1, 1, 0.5);
          scene.add(petRoot);
          const petFront = plane(0xff0000, 0, 0.05, 0.20, petRoot);
          Object.assign(petFront.material, { transparent: true, alphaTest: 0.01 });
          petFront.name = 'npc_avatar_front_plane';
          petSplit = plane(0xff0000, -0.15, 0.05, 0.20, petRoot);
          petSplit.position.z = 0.20;
          Object.assign(petSplit.userData, { hobunjiShoulderSplitOverlay: true, hobunjiPlaneFace: 'front' });
          Object.assign(petSplit.material, { transparent: true, alphaTest: 0.01 });
          // Overlap a dry, closer pet card with a submerged owner auxiliary card.
          // Different colors prove owner/pet layering and that the dry foreground stays clear.
          const ownerOverlay = plane(0xff0000, -2.75, 0.05, 0.20, player);
          ownerOverlay.position.z = 0.55;
          ownerOverlay.name = 'player_avatar_front_test_plane';
          Object.assign(ownerOverlay.material, { transparent: true, alphaTest: 0.01, depthWrite: false });
          dryPetOverlap = plane(0xffff00, -0.65, 0.20, 0.20, petRoot);
          dryPetOverlap.position.z = 0.05;
          Object.assign(dryPetOverlap.userData, { hobunjiShoulderSplitOverlay: true, hobunjiPlaneFace: 'front' });
          Object.assign(dryPetOverlap.material, { transparent: true, alphaTest: 0.01 });
          pet = { avatarRef: { group: petRoot, frontPlane: petFront }, __hobunjiShoulderFacingInward: true };
          held.setShoulderPetLayering(pet, crossingPortrait, null, crossingPortrait.material, null, { pairedDepth: true });
        }
        if (mode === 'actor-defaults') {
          const npc = new T.Group(), animal = new T.Group(); // Stand equidistant from the floor so replay eligibility is the only difference.
          npc.name = 'npc_walker_pixel_test';
          animal.userData.hobunjiXrayActorRoot = true;
          npc.position.set(-1, 1, 0);
          animal.position.set(1, 1, 0);
          scene.add(npc, animal);
          held.markHeldPlane(plane(0xff00ff, 0, -0.45, 0.22, npc));
          held.markHeldPlane(plane(0x00ffff, 0.35, -0.45, 0.22, animal));
          window.CharacterVisuals = { KINDS: { NPC: 'npc' }, forEachCharacter(_area, visit) {
            visit('npc', npc);
            visit('animal', animal);
          } };
          held.setReplayParticipants('all'); // Test the actor settings independently of the NPC equipment budget.
        }
        held.setActorXrayEnabled('player', mode !== 'player-off' && !mode.endsWith('-off'));
        held.setActorXrayEnabled('animals', !mode.endsWith('all-off'));
        held.setActorXrayEnabled('enemies', false);
        const target = new T.WebGLRenderTarget(128, 128, { stencilBuffer: mode !== 'no-stencil' });
        target.depthTexture = new T.DepthTexture(128, 128);
        if (target.stencilBuffer) {
          target.depthTexture.format = T.DepthStencilFormat;
          target.depthTexture.type = T.UnsignedInt248Type;
        }
        const pixel = new Uint8Array(4); // Read exact RGB from the main color buffer after the replay.
        const read = (x, z = 0) => {
          renderer.readRenderTargetPixels(target, Math.floor((x + 3) * 128 / 6), Math.floor((3-z)*128/6), 1, 1, pixel);
          return [...pixel.slice(0, 3)];
        };
        // Sample the actual post-replay depth texture in a different target,
        // exactly as the screen-depth outline composite does. The threshold
        // is between gear and wet surface, so red requires actual cover depth.
        const probeTarget = water ? new T.WebGLRenderTarget(128, 128) : null;
        const probeScene = water ? new T.Scene() : null;
        const probeCamera = water ? new T.Camera() : null;
        const probeMaterial = water ? new T.ShaderMaterial({
          uniforms: { sceneDepth: { value: target.depthTexture }, threshold: { value: (6 - 1.075 - 0.1) / (20 - 0.1) } },
          vertexShader: 'varying vec2 vUv; void main(){vUv=uv;gl_Position=vec4(position.xy,0.0,1.0);}',
          fragmentShader: 'uniform sampler2D sceneDepth; uniform float threshold; varying vec2 vUv; void main(){float hit=1.0-step(threshold,texture2D(sceneDepth,vUv).r);gl_FragColor=vec4(hit,0.0,0.0,1.0);}',
          depthTest: false, depthWrite: false,
        }) : null;
        const probeQuad = water ? new T.Mesh(new T.PlaneGeometry(2,2), probeMaterial) : null;
        if (probeQuad) { probeQuad.frustumCulled = false; probeScene.add(probeQuad); }
        function readWetDepth() {
          renderer.setRenderTarget(probeTarget);
          renderer.render(probeScene, probeCamera);
          const readAtZ = z => {
            renderer.readRenderTargetPixels(probeTarget,64,Math.floor((3-z)*128/6),1,1,pixel);
            return pixel[0] > 127;
          };
          return [readAtZ(0), readAtZ(0.25), readAtZ(0.5), readAtZ(0.9)];
        }
        held.setSlushSinglePassEnabled(testCombinedSlush);
        output[mode] = [];
        for (let frame = 0; frame < 2; frame++) {
          const before = testCombinedSlush ? held.snapshot() : null; // Count real combined submissions, independently of RGB parity.
          renderer.setRenderTarget(target);
          window.RenderHooks.beginWorldFrame({ renderer, scene, camera });
          try { renderer.render(scene, camera); } finally { window.RenderHooks.endWorldFrame(); }
          const depth = held.snapshot();
          output[mode].push({ weapon: read(-0.45), flail: read(flailX), hand: read(hand.position.x),
            visibleWeapon: read(visibleWeapon.position.x), wall: read(wall.position.x),
            ...(mode === 'actor-defaults' && { npc: read(-1), animal: read(1.35) }),
            ...(water && { waterDepthWrite: water.material.depthWrite,
              portraitAbove: read(0.28, 0.15), portraitBelow: read(0.28, 0.30),
              portraitDepthWrite: crossingPortrait.material.depthWrite,
              pantsBelow: read(-2.5, 0.25), footAbove: read(-2.5, 0.75),
              handBelow: read(-2.5, 0.45), footBelow: read(-2.8, 0.78),
              animalBelow: read(-2.2, 0.22), animalAbove: read(-2.2, 0.42),
              petSplitBelow: read(-2.25, 0.70), petSplitRestored: petSplit.material.depthWrite,
              dryPetOverlap: read(-2.75, 0.55),
              petPaired: depth.shoulderPetCompositor.active }),
            stencil: depth.stencilBits,
            ...(before && { combinedSlushDraws: depth.slushSinglePassDraws - before.slushSinglePassDraws,
              combinedSlushFallbacks: depth.slushSinglePassFallbacks - before.slushSinglePassFallbacks }),
            ...(water && { wetDepth: readWetDepth() }) });
        }
        // Exact frame-facts A/B on the warmed scene, independent of all other switches.
        const priorRules = window.XrayHierarchy;
        const priorAutoReset = renderer.info.autoReset;
        const passKeys = ['baseWorldRenderCount', 'selectiveOverlayCount', 'nonGroundDepthReplayCount', 'groundDepthRestoreCount', 'waterReplayCount'];
        const captureFacts = (enabled, viewCamera) => {
          held.setReplayFrameFactsEnabled(enabled);
          renderer.info.autoReset = false;
          renderer.info.reset();
          const before = held.performanceCounters();
          const nativePasses = []; // Scene callback runs once per actual native world submission, including private replays.
          const oldHook = scene.onBeforeRender;
          const observe = function(r,s,c,t) {
            nativePasses.push([c.layers.mask, r.autoClear, r.autoClearDepth, r.autoClearStencil]);
            return oldHook?.call(this,r,s,c,t);
          };
          observe.__hobunjiReplaySafeHook = true; // Pure diagnostic; must not disable the existing water branch pruner.
          renderer.setRenderTarget(target);
          scene.onBeforeRender = observe;
          try {
            window.RenderHooks.beginWorldFrame({ renderer, scene, camera: viewCamera });
            try { renderer.render(scene, viewCamera); } finally { window.RenderHooks.endWorldFrame(); }
          } finally { scene.onBeforeRender = oldHook; }
          const restored = []; // Post-transaction visibility/layers/material flags, compared across both paths.
          scene.traverse(o => {
            const materials = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
            restored.push([o.id,o.visible,o.layers.mask,materials.map(m=>[m.depthWrite,m.depthTest,m.colorWrite,m.stencilWrite,m.stencilRef,m.stencilWriteMask,m.alphaTest])]);
          });
          const renderState = [viewCamera.layers.mask,scene.autoUpdate,renderer.autoClear,renderer.autoClearColor,renderer.autoClearDepth,renderer.autoClearStencil,renderer.shadowMap.autoUpdate];
          const after = held.performanceCounters();
          const rgba = new Uint8Array(128 * 128 * 4);
          renderer.readRenderTargetPixels(target, 0, 0, 128, 128, rgba);
          const draws = renderer.info.render.calls;
          let wetDepth = null;
          if (water) {
            readWetDepth();
            wetDepth = new Uint8Array(rgba.length); // Whole thresholded depth target.
            renderer.readRenderTargetPixels(probeTarget, 0, 0, 128, 128, wetDepth);
          }
          return { rgba, wetDepth, draws, nativePasses, restored, renderState, passes: passKeys.map(k => after[k] - before[k]),
            frustumReuses: after.participantFrustumReuses - before.participantFrustumReuses,
            ownerReuses: after.portraitGearOwnerReuses - before.portraitGearOwnerReuses };
        };
        const compareFacts = viewCamera => {
          const a = captureFacts(false, viewCamera), b = captureFacts(true, viewCamera);
          return { matchingPixels: a.rgba.every((v,i) => v === b.rgba[i]),
            matchingWetDepth: !a.wetDepth || a.wetDepth.every((v,i) => v === b.wetDepth[i]),
            matchingDraws: a.draws === b.draws, matchingPassCounters: a.passes.every((v,i) => v === b.passes[i]),
            matchingNativePasses: JSON.stringify(a.nativePasses) === JSON.stringify(b.nativePasses) && a.nativePasses.length > 0,
            matchingRestoredState: JSON.stringify(a.restored) === JSON.stringify(b.restored) && JSON.stringify(a.renderState) === JSON.stringify(b.renderState),
            frustumReuses: b.frustumReuses, ownerReuses: b.ownerReuses };
        };
        let neighbor = null; // Remove only for the additional direct-owner positive control.
        try {
          window.XrayHierarchy = { get: key => key === 'weapon.frontPlaneMask' ? 'on' : priorRules?.get?.(key) };
          if (mode === 'cold' || mode === 'water') {
            // Dense live held-overlay sprites exercise the existing gear particle path.
            const overlayLayer = held.snapshot().heldOverlayLayer;
            for (let i = 0; i < 48; i++) {
              const mote = new T.Sprite(new T.SpriteMaterial({ color: 0xffc040, opacity: 0.6, transparent: true, depthWrite: false }));
              mote.userData.hobunjiHeldOverlayParticle = true;
              mote.layers.enable(overlayLayer);
              mote.position.set((i % 8 - 3.5) * 0.035, 0.12, (Math.floor(i / 8) - 2.5) * 0.035);
              mote.scale.setScalar(0.045);
              visibleWeapon.add(mote);
            }
          }
          if (mode === 'cold') {
            // Independent overlapping portraits also exercise the optional owner stencil.
            const front = plane(0x992244, 0.1, 0.16, 0.42, player);
            front.name = 'player_avatar_front_plane';
            Object.assign(front.material, { transparent: true, alphaTest: 0.01 });
            neighbor = new T.Group();
            neighbor.position.y = 1;
            neighbor.userData.hobunjiXrayActorRoot = true;
            scene.add(neighbor);
            const otherFront = plane(0x449922, 0.22, 0.17, 0.42, neighbor);
            otherFront.name = 'npc_avatar_front_plane';
            Object.assign(otherFront.material, { transparent: true, alphaTest: 0.01 });
          }
          captureFacts(false, camera); // Warm added geometry and registry entries.
          (output.frameFactsComparison ||= {})[mode] = compareFacts(camera);
          if (mode === 'cold') {
            scene.remove(neighbor); // A non-player front can invoke an external composer provider; use a direct-player-only positive control too.
            captureFacts(false, camera);
            output.frameFactsComparison['cold-direct-owner'] = compareFacts(camera);
          }
          if (mode === 'slush-scissored-sheet') {
            const moved = new T.PerspectiveCamera(42, 1, 0.1, 20);
            moved.position.set(2, 7, 4);
            moved.lookAt(-0.7, 1, 0.35);
            moved.updateMatrixWorld(true);
            output.frameFactsComparison['perspective-slush'] = compareFacts(moved);
          }
        } finally {
          held.setReplayFrameFactsEnabled(false);
          renderer.info.autoReset = priorAutoReset;
          if (priorRules === undefined) delete window.XrayHierarchy;
          else window.XrayHierarchy = priorRules;
        }
        if (mode === 'slush-scissored-sheet') {
          const angled = new T.PerspectiveCamera(42, 1, 0.1, 20);
          angled.position.set(2, 7, 4);
          angled.lookAt(-0.7, 1, 0.35);
          angled.updateMatrixWorld(true);
          const capture = enabled => {
            const before = held.snapshot().slushSinglePassDraws;
            held.setSlushSinglePassEnabled(enabled);
            renderer.info.autoReset = false;
            renderer.info.reset();
            renderer.setRenderTarget(target);
            window.RenderHooks.beginWorldFrame({ renderer, scene, camera: angled });
            try { renderer.render(scene, angled); } finally { window.RenderHooks.endWorldFrame(); }
            const rgba = new Uint8Array(128 * 128 * 4); // Compare every rasterized pixel in the same perspective view.
            renderer.readRenderTargetPixels(target, 0, 0, 128, 128, rgba);
            return { rgba, draws: renderer.info.render.calls, combined: held.snapshot().slushSinglePassDraws - before };
          };
          const old = capture(false), next = capture(true);
          renderer.info.autoReset = true;
          output.perspectiveComparison = { matchingPixels: old.rgba.every((channel, index) => channel === next.rgba[index]),
            beforeDraws: old.draws, afterDraws: next.draws, combined: next.combined };
        }
        renderer.setRenderTarget(null);
        target.dispose();
        if (probeTarget) { probeTarget.dispose(); probeMaterial.dispose(); probeQuad.geometry.dispose(); }
        if (pet) held.setShoulderPetLayering(null, null, null, null, null, { pairedDepth: true });
        held.forgetScene(scene);
      }
      renderer.dispose();
      return output;
    });
    for (const mode of ['cold', 'lower-floor', 'no-stencil', 'water', 'slush', 'player-off', 'actor-defaults', 'water-all-off', 'slush-all-off', 'water-player-off', 'slush-single-pass', 'slush-single-pass-all-off', 'slush-mixed-cover', 'slush-scissored-sheet', 'slush-nonplanar']) {
      const green = [0, 255, 0], yellow = [255, 255, 0]; // Physical floor and scenery colors.
      const wet = mode.startsWith('water') || mode.startsWith('slush'); // Both translucent covers must physically blend.
      const expected = { weapon: green, flail: green, hand: green, wall: yellow,
        visibleWeapon: wet ? [128, 0, 128] : [255, 0, 0],
        stencil: mode === 'no-stencil' ? 0 : 8,
        ...(mode === 'actor-defaults' && { npc: green, animal: green }),
        ...((mode.startsWith('slush-single-pass') || mode === 'slush-scissored-sheet') && { combinedSlushDraws: 1, combinedSlushFallbacks: 0 }),
        ...((mode === 'slush-mixed-cover' || mode === 'slush-nonplanar') && { combinedSlushDraws: 0, combinedSlushFallbacks: 1 }),
        ...(wet && { waterDepthWrite: false, portraitAbove: [255, 0, 0], portraitBelow: [128, 0, 128],
          portraitDepthWrite: false, pantsBelow: [128, 0, 128], footAbove: [255, 0, 0],
          handBelow: [128, 0, 128], footBelow: [128, 0, 128], animalBelow: [128, 0, 128], animalAbove: [255, 0, 0],
          petSplitBelow: [128, 0, 128], petSplitRestored: true, dryPetOverlap: [255, 255, 0], petPaired: true,
          wetDepth: [true, false, true, false] }) };
      for (const [frame, pixels] of heldPixels[mode].entries()) {
        assert.deepEqual(pixels, expected, mode + ' held world depth, frame ' + frame);
      }
    }
    const frameFacts = heldPixels.frameFactsComparison;
    for (const [mode, comparison] of Object.entries(frameFacts)) {
      assert(comparison.matchingPixels && comparison.matchingWetDepth && comparison.matchingDraws && comparison.matchingPassCounters && comparison.matchingNativePasses && comparison.matchingRestoredState,
        mode + ' held frame-facts exact A/B: ' + JSON.stringify(comparison));
    }
    assert(frameFacts.water.frustumReuses > 0, 'wet A/B must actually reuse camera preparation');
    assert(frameFacts['cold-direct-owner'].ownerReuses > 0, 'dry A/B must actually exercise owner reuse');
    console.log('Held replay frame-facts exact WebGL A/B:', JSON.stringify(frameFacts));
    const perspective = heldPixels.perspectiveComparison;
    assert(perspective.matchingPixels && perspective.combined === 1 && perspective.afterDraws < perspective.beforeDraws,
      'perspective slush A/B must retire actual draw calls with identical color: ' + JSON.stringify(perspective));
    console.log('Flat slush GPU A/B:', JSON.stringify(perspective));
    // Exercise the actual seasonal surface material in an isolated real r128 scene.
    // The earlier synthetic slush fixture only verifies the held-depth policy.
    const slushPage = await browser.newPage();
    slushPage.on('pageerror', error => pageErrors.push(error.stack || String(error)));
    slushPage.on('console', message => { if (message.type() === 'error') pageErrors.push(message.text()); });
    await slushPage.setContent('<!doctype html><html><body></body></html>');
    await slushPage.addScriptTag({ path: require.resolve('three/build/three.min.js') });
    await slushPage.evaluate(() => {
      const T = window.THREE, scene = new T.Scene(); // Real isolated world, no render hook mocks.
      const grid = Array.from({length: 8}, () => Array.from({length: 64}, () => ({type:'grass'})));
      let season = 'Coldmuck'; // Drives actual season transitions through the owner.
      const originalLoad = T.TextureLoader.prototype.load; // Restore after the deterministic source is supplied.
      const fixture = window.slushFixture = {scene, grid, setSeason(value) { season = value; }, originalLoad};
      window.GridTileAccessors = {
        getCurrentArea: () => 'map_slush_test', getActiveScene: () => scene, getActiveGrid: () => grid,
        getActiveCols: () => 64, getActiveRows: () => 8,
      };
      window.CalendarSystem = { currentSeason: () => ({name: season}) };
      window.RuntimeFrameScheduler = {register(id, callback) { fixture.tick = callback; }};
      T.TextureLoader.prototype.load = function(url, callback) {
        fixture.finishTexture = callback;
        return new T.Texture();
      }; // Stub only the network image, not WebGL or the material.
    });
    await slushPage.addScriptTag({ path: path.join(root, 'docs/js/environment-surface-micro-plateau.js') });
    const slushPixels = await slushPage.evaluate(() => {
      const T = window.THREE, fixture = window.slushFixture, api = window.EnvironmentSurfaceMicroPlateau;
      const {scene, grid, tick} = fixture; // Exercise production geometry, including four independent chunks.
      tick({timestamp: 100});
      const cap = scene.children[0]; // The seasonal surface is the only scene child.
      const material = cap.children[0].material;
      if (cap.children.length !== 4 || !cap.children.every(mesh => mesh.material === material)) throw Error('Slush chunks must share the same material');
      const renderer = new T.WebGLRenderer({alpha: true, antialias: false});
      renderer.setClearColor(0, 0);
      const target = new T.WebGLRenderTarget(256, 32);
      const camera = new T.OrthographicCamera(-32, 32, 4, -4, 0.1, 30);
      camera.up.set(0, 0, -1);
      camera.position.set(32, 10, 4);
      camera.lookAt(32, 0, 4);
      const pixels = new Uint8Array(256 * 32 * 4); // GPU alpha readback, one pixel per quarter tile.
      const draw = () => {
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        renderer.readRenderTargetPixels(target, 0, 0, 256, 32, pixels);
      };
      const read = (x, z) => pixels[((31 - Math.floor(z * 4)) * 256 + Math.floor(x * 4)) * 4 + 3];
      try {
        draw();
        const fallback = read(5.125, 3.125); // Before image load, fallback is still 50%.
        const source = document.createElement('canvas');
        source.width = source.height = 4;
        const ctx = source.getContext('2d');
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 4, 4);
        fixture.finishTexture(new T.CanvasTexture(source));
        T.TextureLoader.prototype.load = fixture.originalLoad;
        const mask = material.alphaMap; // Actual production data, no synthetic alpha fixture.
        if (!mask || !mask.isDataTexture) throw Error('Missing production slush alpha texture');
        const {data, width, height} = mask.image;
        const wrap = (i, n) => ((i % n) + n) % n;
        const alpha = (i, j) => data[(wrap(j, height) * width + wrap(i, width)) * 4 + 1];
        const expected = (x, z) => {
          const u = x / 48 * width - .5, v = z / 48 * height - .5; // GL linear sampling of repeating texel centers.
          const i = Math.floor(u), j = Math.floor(v), a = u-i, b = v-j;
          return (alpha(i,j)*(1-a)+alpha(i+1,j)*a)*(1-b)+(alpha(i,j+1)*(1-a)+alpha(i+1,j+1)*a)*b;
        };
        const compare = hole => {
          draw();
          let maxError = 0, lo = 255, hi = 0;
          for (let z = .125; z < 8; z += .25) for (let x = .125; x < 64; x += .25) {
            const actual = read(x,z);
            const value = hole && Math.floor(x) === 16 && Math.floor(z) === 3 ? 0 : expected(x,z);
            maxError = Math.max(maxError, Math.abs(actual-value));
            if (value > 0) { lo = Math.min(lo, actual); hi = Math.max(hi, actual); }
          }
          return {maxError, lo, hi};
        };
        const initial = compare(false); // All pixels, including X=16/32/48 chunk boundaries and the texture repeat.
        const repeatDelta = Math.abs(read(1.125, 3.125) - read(49.125, 3.125));
        grid[3][16] = {type:'trench'};
        const dug = api.notifyTileChanged('map_slush_test',16,3);
        const afterDig = compare(true);
        grid[3][16] = {type:'grass'};
        const filled = api.notifyTileChanged('map_slush_test',16,3);
        const afterFill = compare(false);
        const editSnapshot = api.debugSnapshot();
        fixture.setSeason('Longpour'); tick({timestamp: 200});
        const inactive = scene.children.length === 0;
        fixture.setSeason('Coldmuck'); tick({timestamp: 300});
        // The live owner deliberately polls inactive seasons only every 250ms.
        // Exercise the skipped frame, then cross the next dormant poll boundary.
        const dormantPollSkipped = scene.children.length === 0 &&
          api.debugSnapshot().skippedInactiveTicks > editSnapshot.skippedInactiveTicks;
        tick({timestamp: 500});
        const reentry = api.debugSnapshot(); // Report useful diagnostics rather than dereferencing an absent root.
        if (!reentry.active || reentry.mode !== 'slush' || !scene.children[0]?.children.length) {
          throw Error('Slush failed to rebuild after dormant poll: ' + JSON.stringify(reentry));
        }
        const reused = scene.children[0].children[0].material.alphaMap === mask;
        const reentered = compare(false);
        return {fallback, initial, repeatDelta, dug, afterDig, filled, afterFill, inactive, dormantPollSkipped, reused, reentered,
          uvRunsAfterEdits: editSnapshot.slushUvMapRuns, editChunks: editSnapshot.lastTileEditChunks};
      } finally {
        T.TextureLoader.prototype.load = fixture.originalLoad;
        renderer.setRenderTarget(null);
        target.dispose(); renderer.dispose();
      }
    });
    assert.ok(Math.abs(slushPixels.fallback-128) <= 1, 'slush fallback alpha before texture arrival');
    for (const phase of ['initial','afterDig','afterFill','reentered']) {
      const result = slushPixels[phase]; // Compare actual GPU alpha against independent CPU bilinear reference.
      assert.ok(result.maxError <= 3, phase + ' world-space mask mismatch: ' + JSON.stringify(result));
      assert.ok(result.hi-result.lo > 90, phase + ' has visible broad opacity variation');
    }
    assert.ok(slushPixels.repeatDelta <= 1, '48-tile repeat is stable in real WebGL');
    assert.ok(slushPixels.dug && slushPixels.filled && slushPixels.inactive && slushPixels.dormantPollSkipped && slushPixels.reused,
      'dig/fill and dormant season transition: ' + JSON.stringify(slushPixels));
    assert.equal(slushPixels.uvRunsAfterEdits, 1, 'digging/filling did not rerun whole-zone UV mapping');
    assert.equal(slushPixels.editChunks, 2, 'boundary edit rebuilt only the two adjacent chunks');
    console.log('Slush world mask WebGL, dig/fill, season reuse: PASS ' + JSON.stringify(slushPixels));
    await slushPage.close();
    assert.equal(pageErrors.length, 0, 'browser render/shader errors: ' + pageErrors.join('\n'));
    console.log('Held world depth WebGL cold/warm, with/without stencil, water and actor defaults: PASS');
    console.log('Pants portrait depth WebGL front/back/other-actor: PASS ' + JSON.stringify(result));
  } finally {
    if (browser) await browser.close();
  }
})().catch(error => { console.error('Pants portrait depth WebGL FAIL:', error.stack || error); process.exitCode = 1; });
