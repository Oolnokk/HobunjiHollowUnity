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
    // Use a separate page so the portrait flip preference and renderer hooks
    // cannot change the older pants-only fixture below.
    const parityPage = await browser.newPage({ viewport: { width: 240, height: 240 } });
    try {
      parityPage.on('pageerror', error => pageErrors.push(error.stack || String(error)));
      parityPage.on('console', message => { if (message.type() === 'error') pageErrors.push(message.text()); });
      await parityPage.setContent('<!doctype html><html><body></body></html>');
      await parityPage.addScriptTag({ path: require.resolve('three/build/three.min.js') });
      await parityPage.addScriptTag({ path: path.join(root, 'docs/js/png-plane-avatar.js') });
      const source = require('node:fs').readFileSync(path.join(root, 'docs/js/portrait-utils.js'), 'utf8');
      const section = (from, to) => {
        const start = source.indexOf(from), end = source.indexOf(to, start);
        assert(start >= 0 && end > start, 'production portrait helper exists: ' + from);
        return source.slice(start, end);
      };
      await parityPage.addScriptTag({ content: [
        'const PORTRAIT_L=80, PORTRAIT_CW=200, PORTRAIT_CH=200;',
        section('function _portraitLayerDrawRect(', 'function drawPortraitLayer('),
        section('function _drawPortraitLayerTriangle(', '// Memoised neutral grid cache'),
        section('function _behindPortraitXform(', 'function _behindFlippedLayer('),
        'window.rearRasterMath={rect:_portraitLayerDrawRect, warp:_drawPortraitLayerWarped, rear:_behindPortraitXform};',
      ].join('\n') });
      const parity = await parityPage.evaluate(() => {
        const T = window.THREE, avatar = window.PNGPlaneAvatar, math = window.rearRasterMath;
        const canvas = size => Object.assign(document.createElement('canvas'), {width:size,height:size});
        const source = canvas(200), paint = source.getContext('2d');
        // Deliberately asymmetric art: a wide off-centre body and a narrow head
        // on a different X axis prevent an incorrectly mirrored image passing.
        paint.fillStyle = '#ff7840';
        paint.fillRect(36,72,69,99);
        paint.fillRect(84,24,37,55);
        const flippedSource = canvas(200), flippedCtx = flippedSource.getContext('2d');
        flippedCtx.translate(200,0); flippedCtx.scale(-1,1); flippedCtx.drawImage(source,0,0);
        const neutral = [[0,0],[1,0],[0,1],[1,1]], bent = [[.07,.01],[1.01,.03],[-.02,.98],[.95,1.02]];
        const xform = {ax:-.04,ay:-.19,sx:1.8,sy:1.8};
        const raster = (size, rear, warp) => {
          const target=canvas(size), ctx=target.getContext('2d'), art=rear?flippedSource:source;
          const xf=rear?math.rear(xform):xform, box=math.rect(art,xf);
          ctx.scale(size/200,size/200);
          if (warp) math.warp(ctx,art,box.x,box.y,box.w,box.h,neutral,bent,2,2,rear);
          else ctx.drawImage(art,box.x,box.y,box.w,box.h);
          return target;
        };
        const compare = (a,b,w,h) => {
          let visible=0,other=0,mismatch=0;
          for(let y=0;y<h;y++) for(let x=0;x<w;x++){
            const front=a[(y*w+x)*4+3]>127, back=b[(y*w+w-1-x)*4+3]>127;
            visible+=front; other+=back; mismatch+=front!==back;
          }
          return {visible,other,mismatch};
        };
        const pixels=c=>c.getContext('2d').getImageData(0,0,c.width,c.height).data;
        const rasterResults=[];
        for(const size of [200,400]) for(const warp of [false,true]){
          const f=raster(size,false,warp), b=raster(size,true,warp);
          rasterResults.push({size,warp,...compare(pixels(f),pixels(b),size,size)});
        }
        const renderer=new T.WebGLRenderer({alpha:true,antialias:false,preserveDrawingBuffer:true});
        renderer.setSize(160,160,false); renderer.setClearColor(0,0);
        const camera=new T.OrthographicCamera(-.65,.65,.65,-.65,.1,10);
        const gl=renderer.getContext(), scene=new T.Scene();
        const front=raster(200,false,false), rear=raster(200,true,false);
        const head=canvas(200);head.getContext('2d').fillRect(66,38,20,35);
        const capture=z=>{
          camera.position.set(0,0,z);camera.lookAt(0,0,0);
          renderer.render(scene,camera);
          const data=new Uint8Array(160*160*4);
          gl.readPixels(0,0,160,160,gl.RGBA,gl.UNSIGNED_BYTE,data);return data;
        };
        const meshResults=[];
        for(const neckRig of [false,true]) for(const explicitRear of [false,true]){
          const model=avatar.buildSinglePlaneAvatarModel(T,front,{
            modelWidth:1,modelHeight:1,portraitPlacementRatioOverride:.5,neckRig,headCanvas:head,
            ...(explicitRear?{backCanvas:rear}:{}),
          });
          scene.add(model);
          if(neckRig!==!!model.userData.neckRig.available) throw Error('Unexpected neck rig fallback');
          for(const flip of [false,true]){
            avatar.setPortraitsFlipped(flip,{persist:false});
            meshResults.push({neckRig,explicitRear,flip,...compare(capture(3),capture(-3),160,160)});
          }
          scene.remove(model);avatar.disposeAvatarModel(model);
        }
        renderer.dispose();
        return {rasterResults,meshResults};
      });
      for (const test of [...parity.rasterResults,...parity.meshResults]) {
        assert(test.visible > 100 && test.other > 100, 'nonempty real front/rear pixels: ' + JSON.stringify(test));
        assert(test.mismatch <= Math.max(12,test.visible*.035), 'mirrored front/rear coverage agrees in world X: ' + JSON.stringify(test));
      }
      const one=parity.rasterResults.find(r=>r.size===200&&r.warp);
      const two=parity.rasterResults.find(r=>r.size===400&&r.warp);
      assert(Math.abs(two.visible/one.visible-4)<.2, 'warped portrait scales with canvas resolution: '+JSON.stringify(parity.rasterResults));
      // Real stencil pixels: bare body remains physical depth, only actual
      // overwear masks its own wing, and no bit leaks to subsequent actors.
      await parityPage.addScriptTag({path:path.join(root,'docs/js/overwear-hand-occlusion.js')});
      const wingPixels=await parityPage.evaluate(async()=>{
        const T=window.THREE,A=window.PNGPlaneAvatar;
        const occlusion=window.HobunjiOverwearHandOcclusion;
        occlusion.setMaskLayers({overwear:true,pauldron:false});
        occlusion.setGripGate({enabled:false});
        occlusion.setDepthAware(false);
        const canvas=()=>Object.assign(document.createElement('canvas'),{width:200,height:200});
        const front=canvas(),back=canvas(),head=canvas();
        const paint=(c,rear)=>{const ctx=c.getContext('2d');ctx.fillStyle='#ff0000';ctx.fillRect(0,0,200,200);ctx.fillStyle='#00ff00';ctx.fillRect(rear?100:0,0,100,200);};
        paint(front,false);paint(back,true);head.getContext('2d').fillRect(70,20,60,50);
        let maskBakes=0;
        window.NpcAvatarPreview={async renderProfileToCanvas(c,_profile,opts){
          if(!opts.onlyOverwear)throw Error('unexpected full portrait bake');
          c.getContext('2d').fillRect(opts.portraitView==='behind'?100:0,0,100,200);
          c.hobunjiOverwearOnly=true;maskBakes++;
        }};
        A.setPortraitsFlipped(false,{persist:false});
        const scene=new T.Scene(), camera=new T.OrthographicCamera(-.6,.6,.6,-.6,.1,10);
        const renderer=new T.WebGLRenderer({stencil:true,antialias:false,preserveDrawingBuffer:true});
        renderer.setSize(120,120,false);
        const gl=renderer.getContext();
        const model=A.buildSinglePlaneAvatarModel(T,front,{backCanvas:back,headCanvas:head,neckRig:true,
          modelWidth:1,modelHeight:1,portraitPlacementRatioOverride:.5});
        scene.add(model);
        if(!model.userData.neckRig.available)throw Error('expected skinned portrait');
        const wing=new T.Mesh(new T.PlaneGeometry(.9,.9),new T.MeshBasicMaterial({color:0x0000ff,
          transparent:true,depthWrite:true,depthTest:true,side:T.DoubleSide}));
        wing.renderOrder=0;scene.add(wing);
        const other=new T.Mesh(new T.PlaneGeometry(.15,.15),wing.material.clone());
        other.renderOrder=1;other.position.x=-.25;other.visible=false;scene.add(other);
        const mask=window.HobunjiOverwearHandOcclusion.create(T,model,null);
        mask.attach(wing);
        const outfit={armCosmetic:{id:'overwear',slot:'overwear',layers:[{}]}};
        if(!await mask.refresh(outfit))throw Error('mask not ready: '+JSON.stringify(mask.debug()));
        const sample=x=>{const p=new T.Vector3(x,0,0).project(camera),out=new Uint8Array(4);
          gl.readPixels(Math.floor((p.x*.5+.5)*120),60,1,1,gl.RGBA,gl.UNSIGNED_BYTE,out);return [...out].slice(0,3);};
        const draw=(z,wingZ)=>{camera.position.set(0,0,z);camera.lookAt(0,0,0);wing.position.z=wingZ;renderer.render(scene,camera);return [sample(-.25),sample(.25)];};
        const dressedFront=draw(3,.2),dressedBack=draw(-3,-.2),behind=draw(3,-.2);
        other.visible=true;other.position.z=.3;
        const unrelated=draw(3,.2);other.visible=false;
        const dressedDebug=mask.debug();
        await mask.refresh(null);
        const bare=draw(3,.2),bareDebug=mask.debug();
        mask.dispose();renderer.dispose();A.disposeAvatarModel(model);wing.geometry.dispose();wing.material.dispose();other.geometry.dispose();other.material.dispose();
        return {dressedFront,dressedBack,behind,unrelated,bare,maskBakes,dressedDebug,bareDebug};
      });
      const green=[0,255,0],red=[255,0,0],blue=[0,0,255];
      assert.deepEqual(wingPixels.dressedFront,[green,blue],'front wing is masked only by actual overwear pixels');
      assert.deepEqual(wingPixels.dressedBack,[green,blue],'rear mask uses the real mirrored rear UV and skin geometry');
      assert.deepEqual(wingPixels.behind,[green,red],'hand behind the bare body obeys physical depth');
      assert.deepEqual(wingPixels.unrelated,[blue,blue],'owner stencil releases before unrelated foreground geometry');
      assert.deepEqual(wingPixels.bare,[blue,blue],'unequipping overwear restores the complete foreground hand');
      assert.equal(wingPixels.maskBakes,2,'one cached front and rear mask, not a per-frame canvas render');
      assert.equal(wingPixels.dressedDebug.maskedDraws,4);
      assert.equal(wingPixels.dressedDebug.stamps,wingPixels.dressedDebug.releases);
      assert.equal(wingPixels.bareDebug.maskedDraws,4,'bare owner needs no extra submissions');
      console.log('Owner overwear wing stencil WebGL: PASS '+JSON.stringify(wingPixels));
    } finally { await parityPage.close(); }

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
      // Deliberately place the whole garment CLOSER than its owner, from each side.
      // The paired color stage must still show the owner; depth must remain ordinary for world cover.
      pants.mesh.position.z = -0.12;
      const priorityBack = read();
      camera.position.set(cx, cy, 3); camera.lookAt(cx, cy, 0);
      pants.mesh.position.z = 0.12;
      const priorityFront = read();
      pants.mesh.position.z = 0;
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
      // Ordinary opaque world cover still wins over a physically closer paired garment.
      portrait.visible = true;
      pants.mesh.position.z = .12;
      const wall = new T.Mesh(new T.PlaneGeometry(20,20),new T.MeshBasicMaterial({color:0x00ff00,side:T.DoubleSide}));
      wall.position.set(cx,cy,.5); scene.add(wall);
      const covered = read();
      scene.remove(wall);wall.geometry.dispose();wall.material.dispose();pants.mesh.position.z=0;
      const result = {
        revision: T.REVISION, unoccluded, front, back, priorityFront, priorityBack, other, covered, restZ: pants.basePositions[2],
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
    assert(result.priorityFront.red > 50 && result.priorityFront.cyan === 0 && result.priorityBack.red > 50 && result.priorityBack.cyan === 0,
      'Kenkari own portrait wins even with physically nearer pants in both views: ' + JSON.stringify(result));
    assert(result.other.red > 50 && result.other.cyan === 0,
      'an independent actor portrait 0.004 nearer to the camera blocks another actor\'s pants: ' + JSON.stringify(result));
    assert(result.covered.cyan === 0 && result.covered.red === 0, 'paired parts still obey opaque world cover: ' + JSON.stringify(result));
    assert(Math.abs(result.restZ) < 1e-6, 'neutral garment has no +0.012 portrait penetration');
    assert(result.material.depthTest && result.material.depthWrite && result.material.offset
      && result.material.factor > 0 && result.material.units > 0,
    'pants use real depth and a rearward camera-independent coplanar offset');
    // Actual WebGL framebuffer coverage with the production owner mask.
    const footPixels = await page.evaluate(() => {
      const T=window.THREE,R=window.PantsGarmentRenderer;
      const renderer=new T.WebGLRenderer({antialias:false,stencil:true,preserveDrawingBuffer:true});
      renderer.setSize(128,128,false);renderer.setClearColor(0,1);
      const scene=new T.Scene(),camera=new T.OrthographicCamera(-1.2,1.2,1.2,-1.2,.1,10);
      const art=Object.assign(document.createElement('canvas'),{width:16,height:16});
      const ctx=art.getContext('2d');ctx.fillStyle='#00ffff';ctx.fillRect(0,0,8,16);
      const texture=new T.CanvasTexture(art);texture.minFilter=texture.magFilter=T.NearestFilter;
      const pants=new T.Mesh(new T.PlaneGeometry(2,2),new T.MeshBasicMaterial({map:texture,alphaTest:.5,transparent:true,side:T.DoubleSide}));
      pants.renderOrder=28;scene.add(pants);
      const make=(size,color,x,y,order)=>{const m=new T.Mesh(new T.PlaneGeometry(size,size),new T.MeshBasicMaterial({color,side:T.DoubleSide}));m.position.set(x,y,0);m.renderOrder=order;scene.add(m);return m;};
      const own=make(2,0xff00ff,0,0,1),foreign=make(.4,0xff0000,-.5,.5,2),cover=make(.4,0x00ff00,-.5,-.5,0);
      const owner={ready:true,mesh:pants}; // Only this shoe uses the stencil.
      own.onBeforeRender=(r,s,c,g,m)=>R.beginFootOcclusion(T,owner,r,s,c,own,m);
      own.onAfterRender=()=>R.finishFootOcclusion();
      const gl=renderer.getContext(),pixel=new Uint8Array(4);
      const sample=(x,y)=>{
        const p=new T.Vector3(x,y,0).project(camera);
        gl.readPixels(Math.floor((p.x+1)*64),Math.floor((p.y+1)*64),1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
        return Array.from(pixel.slice(0,3)).map(value=>value>127?1:0).join('');
      };
      const render=(side,layer)=>{
        camera.position.set(0,0,side*3);camera.lookAt(0,0,0);camera.layers.set(layer);
        for(const m of [pants,own,foreign,cover])m.layers.set(layer);
        own.position.z=side*.2;foreign.position.z=cover.position.z=side*.4;
        renderer.render(scene,camera);
        return {masked:sample(-.8,0),hole:sample(.5,0),foreign:sample(-.5,.5),cover:sample(-.5,-.5)};
      };
      const front=render(1,0),rear=render(-1,0),overlay=render(1,29);
      pants.layers.set(0);own.layers.set(1);camera.layers.set(1);
      const shell=new T.MeshBasicMaterial({color:0xffff00,side:T.DoubleSide});shell.userData.hobunjiGeneratedShellOutline=true;
      scene.overrideMaterial=shell;renderer.render(scene,camera);scene.overrideMaterial=null;
      const outline={masked:sample(-.8,0),hole:sample(.5,0)};
      const stats={...owner.footOcclusion};
      for(const m of [pants,own,foreign,cover]){m.geometry.dispose();m.material.dispose();}
      shell.dispose();texture.dispose();renderer.dispose();
      return {front,rear,overlay,outline,stats};
    });
    for(const name of ['front','rear','overlay']) assert.deepEqual(footPixels[name],{masked:'011',hole:'101',foreign:'100',cover:'010'},name+' owner-only pants coverage: '+JSON.stringify(footPixels));
    assert.deepEqual(footPixels.outline,{masked:'000',hole:'110'},'outline must not redraw the owner shoe through pants');
    assert.equal(footPixels.stats.maskedDraws,4);assert.equal(footPixels.stats.releases,4);assert.equal(footPixels.stats.failures,0);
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
    // Actual shipping shader/material toggle, not a synthetic opacity flag.
    for (const script of ['render-layers','render-hooks','social-action-r128-render-bridge',
      'surface-occlusion-composer','held-object-render-order','merged-water-renderer']) {
      await slushPage.addScriptTag({path:path.join(root,'docs/js',script+'.js')});
    }
    const opaque = await slushPage.evaluate(() => {
      const T = window.THREE, held = window.HeldObjectRenderOrder;
      const renderer = new T.WebGLRenderer({alpha:true,antialias:false,stencil:true});
      renderer.setClearColor(0,0);
      const target = new T.WebGLRenderTarget(64,64,{stencilBuffer:true});
      const pixel = new Uint8Array(4);
      const draw = (scene,camera) => {
        renderer.setRenderTarget(target);
        window.RenderHooks.beginWorldFrame({renderer,scene,camera});
        try { renderer.render(scene,camera); } finally { window.RenderHooks.endWorldFrame(); }
      };
      const read = (x,y=32) => { renderer.readRenderTargetPixels(target,x,y,1,1,pixel); return [...pixel]; };
      const overhead = (left,right,top,bottom,x,z) => {
        const camera = new T.OrthographicCamera(left,right,top,bottom,.1,20);
        camera.position.set(x,5,z);camera.up.set(0,0,-1);camera.lookAt(x,0,z);return camera;
      };
      const slushScene = window.slushFixture.scene, slushCamera=overhead(-32,32,4,-4,32,4);
      const slushMaterial=slushScene.children[0].children[0].material;
      try {
        draw(slushScene,slushCamera);
        const slushBefore=read(5)[3];
        held.setOpaqueWaterNoReplays(true);
        draw(slushScene,slushCamera);
        const slushOn=read(5)[3], slushDepth=slushMaterial.depthWrite;
        held.setOpaqueWaterNoReplays(false);
        draw(slushScene,slushCamera);
        const slushAfter=read(5)[3];
        const scene=new T.Scene(),camera=overhead(-1,1,.5,-.5,1,.5);
        const waterMaterial=window.MergedWaterRenderer.createMaterial(T,{opacity:.65});
        const water=window.MergedWaterRenderer.createMesh(T,waterMaterial,[
          {col:0,row:0,surfaceY:.8,coverage:.35,depth:.5},
          {col:1,row:0,surfaceY:.8,coverage:.35,depth:.5}
        ]);
        scene.add(water);
        const part=(x,y) => {
          const mesh=new T.Mesh(new T.PlaneGeometry(.3,.3),new T.MeshBasicMaterial({color:0xff0000}));
          mesh.rotation.x=-Math.PI/2;mesh.position.set(x,y,.5);scene.add(mesh);held.markHeldPlane(mesh);mesh.visible=false;return mesh;
        };
        const below=part(.5,.4),above=part(1.5,1.2);
        draw(scene,camera);const waterBefore=read(16)[3];
        held.setOpaqueWaterNoReplays(true);
        const count0=held.performanceCounters();
        draw(scene,camera);const opaqueOnly=read(16);
        below.visible=above.visible=true;
        draw(scene,camera);const submerged=read(16),emerged=read(48);
        const count1=held.performanceCounters(), waterDepth=waterMaterial.depthWrite;
        below.visible=above.visible=false;
        held.setOpaqueWaterNoReplays(false);
        draw(scene,camera);const waterAfter=read(16)[3];
        held.forgetScene(scene);
        return {slushBefore,slushOn,slushAfter,slushDepth,waterBefore,waterAfter,opaqueOnly,submerged,emerged,waterDepth,
          bypass:count1.opaqueNoReplayFrames-count0.opaqueNoReplayFrames,
          overlay:count1.selectiveOverlayCount-count0.selectiveOverlayCount,
          waterReplay:count1.waterReplayCount-count0.waterReplayCount};
      } finally {held.setOpaqueWaterNoReplays(false);renderer.setRenderTarget(null);target.dispose();renderer.dispose();}
    });
    assert(opaque.slushBefore>0 && opaque.slushBefore<255 && opaque.slushOn===255 && opaque.slushAfter===opaque.slushBefore && opaque.slushDepth,
      'real slush alpha mask switches off and restores: '+JSON.stringify(opaque));
    assert(opaque.waterBefore>0 && opaque.waterBefore<255 && opaque.opaqueOnly[3]===255 && opaque.waterAfter===opaque.waterBefore && opaque.waterDepth,
      'merged water coverage shader becomes opaque and restores: '+JSON.stringify(opaque));
    assert.deepEqual(opaque.submerged,opaque.opaqueOnly,'submerged held mesh is behind opaque water');
    assert.deepEqual(opaque.emerged,[255,0,0,255],'held mesh above water remains visible');
    assert.equal(opaque.bypass,2);assert.equal(opaque.overlay,0);assert.equal(opaque.waterReplay,0);
    console.log('Opaque slush/water GPU pixel and replay bypass: PASS '+JSON.stringify(opaque));
    await slushPage.close();
    assert.equal(pageErrors.length, 0, 'browser render/shader errors: ' + pageErrors.join('\n'));
    console.log('Held world depth WebGL cold/warm, with/without stencil, water and actor defaults: PASS');
    console.log('Pants portrait depth WebGL front/back/other-actor: PASS ' + JSON.stringify(result));
  } finally {
    if (browser) await browser.close();
  }
})().catch(error => { console.error('Pants portrait depth WebGL FAIL:', error.stack || error); process.exitCode = 1; });
