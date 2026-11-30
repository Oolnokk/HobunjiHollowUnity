'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {chromium}=require('playwright');
(async()=>{
  const browser=await chromium.launch({headless:true,args:['--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  try{
    const page=await browser.newPage({viewport:{width:256,height:256}});
    const errors=[];page.on('pageerror',e=>errors.push(String(e)));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
    await page.setContent('<html><body></body></html>');
    await page.addScriptTag({path:require.resolve('three/build/three.min.js')});
    const source=fs.readFileSync('docs/js/cloud-forest-fog.js','utf8').replace('  function ordinaryBuildingInterior(area) {',
      '  window.__glyphTest=(deps,paint)=>{lightingDeps=deps;drawUnifiedLightingOverlay=()=>{paint();unifiedLightingPaintRevision++;};window.WeatherFX.drawLightingOverlay=drawUnifiedLightingOverlay;};window.__drawLanternTest=()=>drawLanternMasksCompat(1);window.__setPiercingTestTuning=applyAtmosphereTuning;window.__useRealLighting=deps=>{lightingDeps=deps;window.WeatherFX.drawLightingOverlay=realTestOverlay;};\n  const realTestOverlay=drawUnifiedLightingOverlay;\n  function ordinaryBuildingInterior(area) {');
    await page.evaluate(()=>{window.WeatherFX={init(){}};window.DevRandomRuinLichThemes={activeTheme:()=>'kanthic'};window.RenderHooks={ORDER:{PLAYER_BODY_COMPOSER:800},register:hook=>{window.__kanthicPoseHook=hook;},isWorldFrameOpen:()=>!!window.__testWorldFrame};});
    await page.addScriptTag({content:source});
    await page.addScriptTag({path:require('node:path').resolve('docs/js/png-plane-outline-occluder.js')});
    const results=await page.evaluate(()=>{
      const T=THREE,api=CloudForestFog;
      const renderer=new T.WebGLRenderer({antialias:false,preserveDrawingBuffer:true});
      renderer.setSize(128,128,false);document.body.appendChild(renderer.domElement);
      const camera=new T.OrthographicCamera(-2,2,2,-2,.1,20);camera.position.z=6;camera.lookAt(0,0,0);
      const scene=new T.Scene();scene.background=new T.Color(0x303030);
      PngPlaneOutlineOccluder.init({renderer,camera});
      const wall=new T.Mesh(new T.PlaneGeometry(4,4),new T.MeshBasicMaterial({color:0x404040}));scene.add(wall);
      const textureCanvas=document.createElement('canvas');textureCanvas.width=textureCanvas.height=4;
      const tx=textureCanvas.getContext('2d');tx.fillStyle='white';tx.fillRect(0,0,4,4);
      const glyph=new T.Mesh(new T.PlaneGeometry(4,4),new T.MeshBasicMaterial({map:new T.CanvasTexture(textureCanvas),color:0x00ff00,transparent:true,blending:T.AdditiveBlending,depthWrite:false,depthTest:true,side:T.DoubleSide,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2}));
      glyph.position.z=.01;glyph.name='engraving-glyph-glow';scene.add(glyph);
      const obstacle=new T.Mesh(new T.BoxGeometry(.6,4,.4),new T.MeshBasicMaterial({color:0x404040}));obstacle.position.set(-.5,0,1);scene.add(obstacle);
      const canvas=document.createElement('canvas');canvas.width=canvas.height=1024;document.body.appendChild(canvas);
      const ctx=canvas.getContext('2d');let region='room:a';
      const bounds={ 'room:a':{minX:-2,maxX:0,minZ:-1,maxZ:2,minY:-2,maxY:2},'room:b':{minX:0,maxX:2,minZ:-1,maxZ:2,minY:-2,maxY:2}};
      window.RuinRoomSystem={activeGlyphRegion:()=>region,glyphRegionBounds:id=>bounds[id]};
      const fadeDeps={lctx:ctx,getCurrentArea:()=> 'map_i_dev_random_ruin',getSceneTransAlpha:()=>0}; // Move the test player without moving the rendered camera.
      window.__glyphTest(fadeDeps,()=>{ctx.clearRect(0,0,1024,1024);ctx.fillStyle='rgba(0,0,0,.95)';ctx.fillRect(0,0,1024,1024);});
      const rt=new T.WebGLRenderTarget(128,128,{depthBuffer:true});
      let clock=1000;
      function frame(direct){
        const target=direct?null:rt;renderer.setRenderTarget(target);
        api.prepareKanthicGlyphFrame(scene,clock+=20,camera);
        try{
          renderer.render(scene,camera);
          if(!direct){renderer.autoClear=false;renderer.autoClearColor=false;renderer.autoClearDepth=false;renderer.autoClearStencil=false;PngPlaneOutlineOccluder.renderDepth(scene);renderer.autoClear=true;renderer.autoClearColor=true;renderer.autoClearDepth=true;renderer.autoClearStencil=true;}
          if(!api.renderKanthicGlyphFrame(renderer,camera,scene,direct))throw Error(JSON.stringify(api.getDebugState().ruinEngravingGlowMasks));
          function pixel(x){const a=new Uint8Array(4);if(target)renderer.readRenderTargetPixels(target,x,64,1,1,a);else renderer.getContext().readPixels(x,64,1,1,renderer.getContext().RGBA,renderer.getContext().UNSIGNED_BYTE,a);return [...a];}
          return {left:pixel(16),covered:pixel(48),right:pixel(112),spriteOpaque:pixel(19),spriteTransparent:pixel(32),diag:api.getDebugState().ruinEngravingGlowMasks};
        }finally{api.endKanthicGlyphFrame();}
      }
      const a=frame(false),b=frame(true);region='room:b';const c=frame(false);
      region='room:a';obstacle.visible=false;const d=frame(false);
      // The real renderer must fade individual wall fragments, not the mesh center.
      window.RuinRopeGeometry={ROOM_LENGTH:8}; // A controlled 12-tile outer limit; production uses the actual generator's room length.
      fadeDeps.TILE=1;fadeDeps.player={x:-1.5,y:0};fadeDeps.getPlayerWorldY=()=>-.5;
      const fadeNear=frame(false);
      fadeDeps.player.y=7.5;const fadeMiddle=frame(false);
      const fadeDirect=frame(true);
      fadeDeps.player.y=13;const fadeFar=frame(false);
      fadeDeps.player.x=-12;fadeDeps.player.y=0;const fadeAcross=frame(false);
      // Ordinary ruins retain a darkened base glyph at all distances. Only its extra
      // emission is faded, and that replay must still respect the world depth buffer.
      window.DevRandomRuinLichThemes.activeTheme=()=> 'hronal';
      fadeDeps.player.x=-1.5;fadeDeps.player.y=0;
      obstacle.visible=true;
      const ordinaryNear=frame(false);
      fadeDeps.player.y=13;
      const ordinaryFar=frame(false),ordinaryDirect=frame(true);
      window.DevRandomRuinLichThemes.activeTheme=()=> 'kanthic';obstacle.visible=false;
      // Default fire is still bright outside the engraving radius; explicit opt-in fades both real particle types.
      const fireAnchor=new T.Group();fireAnchor.position.set(-1.5,0,.2);scene.add(fireAnchor);
      const flameSprite=new T.Sprite(new T.SpriteMaterial({color:0xff0000,transparent:true,depthWrite:false}));flameSprite.scale.set(.3,.3,1);fireAnchor.add(flameSprite);
      const fireGeometry=new T.BufferGeometry();fireGeometry.setAttribute('position',new T.Float32BufferAttribute([1,0,0],3));
      const flamePoints=new T.Points(fireGeometry,new T.PointsMaterial({color:0x0000ff,size:8,sizeAttenuation:false,transparent:true,depthWrite:false}));fireAnchor.add(flamePoints);
      window.RuinMultifloorV50Style={lightSources:()=>[{active:true,flameAnchor:fireAnchor}]};
      fadeDeps.player.x=-1.5;fadeDeps.player.y=13;
      const fireUnrestricted=frame(false);
      window.__setPiercingTestTuning({kanthicPiercing:{fire:{enabled:true,outerTiles:12,fullTiles:3}}});
      const fireFar=frame(false);
      fadeDeps.player.y=0;const fireNear=frame(false);
      window.__setPiercingTestTuning({});delete window.RuinMultifloorV50Style;scene.remove(fireAnchor);
      flameSprite.material.dispose();flamePoints.material.dispose();fireGeometry.dispose();
      // The same source material must still work unmodified when the optional range is unavailable.
      delete window.RuinRopeGeometry;delete fadeDeps.player;delete fadeDeps.TILE;delete fadeDeps.getPlayerWorldY;
      const fadeRestored=frame(false);
      obstacle.visible=true;
      const actorTextureCanvas=document.createElement('canvas');actorTextureCanvas.width=actorTextureCanvas.height=16;
      const actorContext=actorTextureCanvas.getContext('2d');actorContext.fillStyle='#404040';actorContext.fillRect(0,0,8,16);
      const actorTexture=new T.CanvasTexture(actorTextureCanvas);actorTexture.minFilter=actorTexture.magFilter=T.NearestFilter;actorTexture.generateMipmaps=false;
      const actor=new T.Mesh(new T.PlaneGeometry(.8,4),new T.MeshBasicMaterial({map:actorTexture,transparent:true,alphaTest:.1,depthWrite:false,depthTest:true,side:T.DoubleSide}));actor.position.set(-1.2,0,1.5);scene.add(actor);PngPlaneOutlineOccluder.markPngPlane(actor);
      const spriteTarget=frame(false),spriteDirect=frame(true);
      region=null;api.prepareKanthicGlyphFrame(scene,clock+=20,camera);api.endKanthicGlyphFrame();
      const restored=canvas.style.visibility===''&&glyph.visible&&glyph.material.clippingPlanes===null&&renderer.localClippingEnabled===false;
      // Exercise the production cylinder geometry against actual rendered pixels.
      const voidScene=new T.Scene();voidScene.background=new T.Color(0x303030);
      const previousFetch=window.fetch;
      window.fetch=async()=>({ok:true,json:async()=>({})});
      api.init({THREE:{...T,TextureLoader:class{load(){}}},TILE:1,player:{x:0,y:0},
        getPlayerGroundY:()=>0,isCloudForestArea:()=>false,getCurrentArea:()=> 'map_i_dev_random_ruin',getActiveScene:()=>voidScene});
      window.fetch=previousFetch;
      api.update(.016);
      camera.position.set(0,1,3);camera.lookAt(0,1,0);camera.updateMatrixWorld(true);
      const farWall=new T.Mesh(new T.PlaneGeometry(4,4),new T.MeshBasicMaterial({color:0xffffff}));
      farWall.position.set(0,1,-6);voidScene.add(farWall);
      const nearWall=new T.Mesh(new T.PlaneGeometry(.6,2),new T.MeshBasicMaterial({color:0xffffff}));
      nearWall.position.set(-1,1,2.4);voidScene.add(nearWall);
      const farRune=new T.Mesh(new T.PlaneGeometry(.6,2),glyph.material.clone());
      farRune.name='engraving-glyph-glow';farRune.position.set(1,1,-5.99);voidScene.add(farRune);
      region='room:void';bounds[region]={minX:-2,maxX:2,minZ:-7,maxZ:2,minY:-2,maxY:4};
      function voidFrame(direct){
        const target=direct?null:rt;renderer.setRenderTarget(target);
        api.prepareKanthicGlyphFrame(voidScene,clock+=20,camera);
        try{
          renderer.render(voidScene,camera);
          if(!direct)api.renderOutlineMist(renderer,camera,voidScene);
          if(!api.renderKanthicGlyphFrame(renderer,camera,voidScene,direct))throw Error('void glyph pass not drawn');
          function pixel(x){const a=new Uint8Array(4);if(target)renderer.readRenderTargetPixels(target,x,64,1,1,a);else renderer.getContext().readPixels(x,64,1,1,renderer.getContext().RGBA,renderer.getContext().UNSIGNED_BYTE,a);return [...a];}
          return {near:pixel(32),far:pixel(64),rune:pixel(96)};
        }finally{api.endKanthicGlyphFrame();}
      }
      const voidTarget=voidFrame(false),voidDirect=voidFrame(true);
      // Keep the player still while the actual view camera pans, cuts and returns.
      const mistGroup=voidScene.getObjectByName('cloud_forest_mist_cylinders');
      const projected=new T.Vector3();
      const fixedPlayer={x:-1.5,y:0};
      const portraitRoot=new T.Group(), portrait=new T.Mesh(new T.PlaneGeometry(.8,1.2),new T.MeshBasicMaterial());
      portraitRoot.add(portrait);voidScene.add(portraitRoot);
      portraitRoot.userData.neckRig={skinnedPlane:portrait};
      window.PlayerBodyTransformComposer={getPlayerMesh:()=>portraitRoot};
      let cinematic=false;
      window.RuinRoomSystem.lightAllowed=()=>false; // Even a rendered portrait crossing a room edge must retain its own light.
      window.RuinRoomSystem.withLightClip=()=>false; // Static room sources remain suppressed; both carried owners must bypass the unrelated filter.
      const portraitDeps={lctx:ctx,camera,player:fixedPlayer,TILE:1,npcWalkers:[],getPlayerWorldY:()=>0,
        getCurrentArea:()=> 'map_i_dev_random_ruin',getActiveScene:()=>voidScene,getSceneTransAlpha:()=>0,
        getThreeRect:()=>({width:1024,height:1024}),worldToOverlay:(x,y,z)=>{
          projected.set(x,y,z).project(camera);
          return {x:(projected.x+1)*512,y:(1-projected.y)*512};
        },getLightningAlpha:()=>0,_isBuildingArea:()=>false,getFurnitureLightSources:()=>[]};
      window.__glyphTest(portraitDeps,()=>{});
      const shotRecord={areaId:'map_i_dev_random_ruin',camera:{id:'test-shot'},reason:'ruin-reveal'};
      let selectedOnly=false;
      const shotFocus=new T.Vector3(); // Actual blended focus of the simulated camera.
      window.CinematicCameraRuntime={isActive:()=>cinematic||selectedOnly,activeRecord:()=>cinematic||selectedOnly?shotRecord:null,appliedRecordFor:(view,area)=>cinematic&&view===camera&&area===shotRecord.areaId?shotRecord:null,appliedFocusFor:()=>cinematic?shotFocus:null};
      window.RuinRoomSystem.glyphRegionAt=x=>x>10?'room:shot':region;
      bounds['room:shot']={minX:10,maxX:20,minZ:0,maxZ:10,minY:0,maxY:10};
      function cameraSample(x,y,z,tx,ty,tz,shot,playerX,playerZ,portraitOffset=.35,detached=false,selected=false){
        cinematic=shot;selectedOnly=selected;fixedPlayer.x=playerX;fixedPlayer.y=playerZ;
        portraitRoot.position.set(playerX,0,playerZ);
        portrait.position.set(Math.sign(playerX)*.22,portraitOffset,.2); // Rendered pose differs from the logical floor anchor.
        if(detached)portraitRoot.remove(portrait);else if(portrait.parent!==portraitRoot)portraitRoot.add(portrait);
        shotFocus.set(tx,ty,tz);camera.position.set(x,y,z);camera.lookAt(tx,ty,tz);camera.updateMatrixWorld(true);
        api.update(.016); // Simulate ordinary gameplay mist placement before final render-camera sync.
        api.prepareKanthicGlyphFrame(voidScene,clock+=20,camera);
        try{
          const diag=api.getDebugState(),anchor=diag.kanthicCameraAtmosphere;
          const expectedLight=shot?shotFocus.clone():detached?new T.Vector3(fixedPlayer.x,.5,fixedPlayer.y):portrait.getWorldPosition(new T.Vector3());
          const expected=expectedLight; // Both atmosphere and light use the same presented subject depth.
          const exact=mistGroup.children.every(m=>m.position.distanceTo(expected)<1e-8);
          const lightExact=new T.Vector3(anchor.lantern.x,anchor.lantern.y,anchor.lantern.z).distanceTo(expectedLight)<1e-8;
          ctx.globalCompositeOperation='source-over';ctx.clearRect(0,0,1024,1024);ctx.fillStyle='black';ctx.fillRect(0,0,1024,1024);
          window.__drawLanternTest();
          const lightPixel=expectedLight.clone().project(camera);
          const lx=Math.round((lightPixel.x+1)*512),ly=Math.round((1-lightPixel.y)*512);
          return {exact,lightExact,mode:anchor.lantern.mode,source:anchor.lantern.anchor,detached,selectedShot:anchor.selectedShot,appliedShot:anchor.appliedShot,radius:anchor.lantern.radiusTiles,apiRadius:api.getKanthicLanternRadiusTiles(),shot,region:diag.ruinEngravingGlowMasks.region,alpha:ctx.getImageData(lx,ly,1,1).data[3],centerAlpha:ctx.getImageData(512,512,1,1).data[3]};
        }finally{api.endKanthicGlyphFrame();}
      }
      const cameraSamples=[cameraSample(0,1,3,0,1,0,false,-1.5,0),
        cameraSample(0,1,3,0,1,0,false,1.5,0), // Player moves while the camera is still.
        cameraSample(0,1,3,0,1,0,true,-100,-100), // Mode changes with no camera movement.
        cameraSample(4,3,4,7,2,4,true,-100,-100),cameraSample(14,6,5,17,5,5,true,-100,-100),
        cameraSample(0,1,3,0,1,0,true,-100,-100),
        cameraSample(0,1,3,0,1,0,false,-1.5,0), // Return to portrait ownership without camera movement.
        cameraSample(0,1,3,0,1,0,false,-1.5,0,1.25), // Portrait alone moves vertically while the player and camera stay still.
        cameraSample(0,1,3,0,1,0,false,-1.5,0,.35,true), // Detached rig safely falls back to logical player coordinates.
        cameraSample(0,1,3,0,1,0,false,-1.5,0), // Reattached portrait takes ownership again.
        cameraSample(0,1,3,0,1,0,false,-1.5,0,.35,false,true),
        cameraSample(0,1,9,0,1,0,true,-100,-100)]; // Selected but unapplied cinematic must never move the light to screen center.
      // A real rendered pose is changed after preparation, then undone like the body compositor does.
      // The final mask must use the captured pose in both GPU and DOM paths, with no surface repair during the late pass.
      window.__useRealLighting(portraitDeps);
      let repairs=0,boundRepairs=0,worldTargetBound=false;
      window.WeatherFX.ensurePresentationSurface=()=>{repairs++;if(worldTargetBound)boundRepairs++;return {rect:{width:1024,height:1024}};};
      function composedSample(withGlyph){
        window.__testWorldFrame=true;selectedOnly=false;cinematic=false;region=withGlyph?'room:void':null;
        portraitRoot.position.set(-1.5,0,0);portrait.position.set(-.22,.35,.2);
        camera.position.set(0,1,3);camera.lookAt(0,1,0);camera.updateMatrixWorld(true);
        api.prepareKanthicGlyphFrame(voidScene,clock+=20,camera);
        let renderedCenter,anchor,afterRollback;
        try{
          worldTargetBound=true;renderer.setRenderTarget(rt);
          portrait.position.y=1.15;portrait.position.x=-.4;
          const hookCtx={scene:voidScene,camera,worldScene:true};
          if(!window.__kanthicPoseHook.appliesTo(hookCtx))throw Error('pose hook did not own first world draw');
          window.__kanthicPoseHook.before(hookCtx);
          renderedCenter=portrait.getWorldPosition(new T.Vector3());
          if(!mistGroup.children.every(m=>m.position.distanceTo(renderedCenter)<1e-8))throw Error('mist must be positioned before native world draw');
          renderer.render(voidScene,camera);
          portrait.position.set(-.22,.35,.2); // Rollback before the glyph pass also exercises render-scope debug mode.
          api.renderKanthicGlyphFrame(renderer,camera,voidScene,false);
          anchor=api.getDebugState().kanthicCameraAtmosphere.lantern;
        }finally{worldTargetBound=false;renderer.setRenderTarget(null);api.endKanthicGlyphFrame();window.__testWorldFrame=false;}
        window.WeatherFX.drawLightingOverlay();
        afterRollback=api.getDebugState().kanthicCameraAtmosphere.lantern;
        const ndc=renderedCenter.clone().project(camera);
        return {worldExact:new T.Vector3(anchor.x,anchor.y,anchor.z).distanceTo(renderedCenter)<1e-8,
          screenExact:Math.hypot(anchor.screen.x-(ndc.x+1)*512,anchor.screen.y-(1-ndc.y)*512)<1e-6,
          survivesRollback:afterRollback.x===anchor.x&&afterRollback.y===anchor.y&&afterRollback.z===anchor.z,
          alpha:ctx.getImageData(Math.round(anchor.screen.x),Math.round(anchor.screen.y),1,1).data[3],boundRepairs,repairs};
      }
      const composedGpu=composedSample(true),composedDom=composedSample(false);
      rt.dispose();renderer.dispose();
      return {a,b,c,d,spriteTarget,spriteDirect,restored,voidTarget,voidDirect,cameraSamples,composedGpu,composedDom,fadeNear,fadeMiddle,fadeDirect,fadeFar,fadeAcross,fadeRestored,fireUnrestricted,fireFar,fireNear,ordinaryNear,ordinaryFar,ordinaryDirect};
    });
    for(const x of [results.a,results.b]){
      assert(x.left[1]>150,'unoccluded active-room glyph is bright: '+JSON.stringify(x));
      assert(x.covered[1]<25,'foreground stone occludes only its covered pixels: '+JSON.stringify(x));
      assert(x.right[1]<25,'same large mesh is clipped at neighboring-room boundary: '+JSON.stringify(x));
      assert(x.diag.uploadPixels<=524288,'large mobile darkness buffer upload is bounded');
    }
    assert(results.c.left[1]<25&&results.c.right[1]>150,'switching rooms reverses only the occupied portion of the same panel');
    assert(results.d.covered[1]>150,'removing the occluder restores the actual hidden rune pixels');
    const {fadeNear,fadeMiddle,fadeDirect,fadeFar,fadeAcross,fadeRestored}=results;
    const range=fadeNear.diag.distanceFade;
    assert.deepEqual(range.patterns,{enabled:true,active:true,fullTiles:3,outerTiles:12},'default range follows the rope room length');
    assert.equal(range.fire.enabled,false,'fire piercing remains unrestricted by default');
    assert(fadeNear.left[1]>150,'within three tiles, retain full authored brightness');
    assert(Math.abs(fadeMiddle.left[1]-fadeNear.left[1]/2)<20,'linear midpoint retains half brightness: '+JSON.stringify(fadeMiddle));
    assert(Math.abs(fadeDirect.left[1]-fadeMiddle.left[1])<8,'direct rendering uses the same fade');
    assert(fadeFar.left[1]<25,'beyond the outer radius no glyph emission remains');
    assert(fadeAcross.left[1]>fadeAcross.covered[1]+15,'different fragments of one wall fade independently: '+JSON.stringify(fadeAcross));
    assert(fadeRestored.left[1]>150,'unconfigured replay keeps its original material and brightness');
    assert(results.ordinaryFar.left[1]>4,'distant ordinary glyph retains its darkened base draw');
    assert(results.ordinaryNear.left[1]>results.ordinaryFar.left[1]+20,'ordinary glyph gains extra piercing only near the player');
    assert(results.ordinaryNear.covered[1]<25,'foreground solid geometry blocks the ordinary replay');
    assert(Math.abs(results.ordinaryDirect.left[1]-results.ordinaryFar.left[1])<8,'ordinary glyph fade matches on the direct render path');
    assert(results.fireUnrestricted.left[0]>150&&results.fireUnrestricted.covered[2]>150,'default fire sprites and points retain their brightness beyond the pattern range');
    assert(results.fireFar.left[0]<25&&results.fireFar.covered[2]<25,'opted-in fire sprites and points respect the cutoff');
    assert(results.fireNear.left[0]>150&&results.fireNear.covered[2]>150,'configured fire retains full clarity within three tiles');
    for(const x of [results.spriteTarget,results.spriteDirect]){
      assert(x.spriteOpaque[1]<25,'opaque alpha-tested actor pixels block glyphs: '+JSON.stringify(x));
      assert(x.spriteTransparent[1]>150,'transparent actor texels retain visible wall glyphs: '+JSON.stringify(x));
      assert(x.covered[1]<25,'sprite replay with a colored scene background must not clear the preexisting wall depth: '+JSON.stringify(x));
    }
    for(const x of [results.voidTarget,results.voidDirect]){
      assert(x.near[0]>4,'near geometry retains visible ambient light: '+JSON.stringify(x));
      assert(x.far.slice(0,3).every(c=>c===0),'ordinary geometry beyond the outer cylinder is black: '+JSON.stringify(x));
      assert(x.rune[1]>150,'the distant rune pierces the same outer cylinder: '+JSON.stringify(x));
    }
    for(const sample of results.cameraSamples){
      assert(sample.exact&&sample.lightExact,'mist and lantern follow the presented subject rather than a fixed lens offset: '+JSON.stringify(sample));
      assert.equal(sample.mode,sample.shot?'camera':'player');
      assert.equal(sample.radius,2,'debug reports the 2-tile default');
      assert.equal(sample.apiRadius,2,'rope and other light consumers receive the same radius');
      assert(sample.alpha<100,'real lantern mask opens at its selected source: '+JSON.stringify(sample));
      if(!sample.shot){
        assert.equal(sample.source,sample.detached?'ground-fallback':'portrait-plane');
        assert(sample.centerAlpha>180,'normal gameplay does not illuminate the camera center instead of the player: '+JSON.stringify(sample));
      }
    }
    assert.equal(results.cameraSamples[4].region,'room:shot','cinematic glyph ownership follows the rendered view');
    assert.equal(results.cameraSamples[6].region,'room:void','returning to gameplay restores player-room ownership');
    const selectedOnlySample=results.cameraSamples.at(-2);
    assert.equal(selectedOnlySample.selectedShot,'test-shot');
    assert.equal(selectedOnlySample.appliedShot,null);
    assert.equal(selectedOnlySample.mode,'player','an unapplied record cannot own the lantern');
    for(const sample of [results.composedGpu,results.composedDom]){
      assert(sample.worldExact&&sample.screenExact&&sample.survivesRollback,'mask follows the actual rendered plane through rollback: '+JSON.stringify(sample));
      assert(sample.alpha<100,'actual production darkness is cleared at the rendered portrait: '+JSON.stringify(sample));
      assert.equal(sample.boundRepairs,0,'surface repair must precede the bound world depth target');
    }
    assert(results.restored,'DOM canvas, source visibility, material clipping and renderer state restore');
    assert.deepEqual(errors,[],'no WebGL or page errors');
    console.log('Kanthic real WebGL: target/direct partial occlusion, room clipping, bounded upload and cleanup OK');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
