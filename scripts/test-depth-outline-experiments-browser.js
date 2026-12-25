#!/usr/bin/env node
'use strict';
// Actual r128 depth textures and the shipped GLSL, not a CPU approximation.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 128, height: 128 } });
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.setContent('<html><body></body></html>');
    await page.addScriptTag({ path: require.resolve('three/build/three.min.js') });
    await page.addScriptTag({ path: path.resolve('docs/js/outline-composite-material.js') });
    const result = await page.evaluate(() => {
      const T = THREE, size = 128;
      const renderer = new T.WebGLRenderer({ antialias: false });
      renderer.setSize(size,size,false);
      const makeDepthTarget = () => {
        const rt = new T.WebGLRenderTarget(size,size,{minFilter:T.NearestFilter,magFilter:T.NearestFilter,stencilBuffer:true});
        rt.depthTexture = new T.DepthTexture(size,size);
        rt.depthTexture.format = T.DepthStencilFormat;
        rt.depthTexture.type = T.UnsignedInt248Type;
        return rt;
      };
      const color = makeDepthTarget(), mask = makeDepthTarget();
      const output = new T.WebGLRenderTarget(size,size,{depthBuffer:false});
      let camera = new T.OrthographicCamera(-2,2,2,-2,.1,80); // The same composite also runs with a perspective gameplay camera.
      const scene = new T.Scene();
      scene.background = new T.Color(0xffffff);
      const white = new T.MeshBasicMaterial({color:0xffffff});
      const plane = new T.Mesh(new T.PlaneGeometry(2,2), white);
      scene.add(plane);
      const cover = new T.Mesh(new T.PlaneGeometry(.5,1),white);
      cover.position.set(-.875,0,-2);
      scene.add(cover);
      const material = OutlineCompositeMaterial.create(T), u = material.uniforms;
      const postScene = new T.Scene(), postCamera = new T.OrthographicCamera(-1,1,1,-1,0,1);
      postScene.add(new T.Mesh(new T.PlaneGeometry(2,2),material));
      const clipToWorld = new T.Matrix4();
      u.tColor.value = color.texture; u.tEdgeId.value = color.texture;
      u.tEdgeIdDepth.value = color.depthTexture; u.tSceneDepth.value = color.depthTexture;
      u.tShellMaskDepth.value = mask.depthTexture; u.tShellMaskInk.value = mask.texture; u.uTexel.value.set(1/size,1/size);
      u.uCameraNear.value = camera.near; u.uCameraFar.value = camera.far;
      u.uOrthographic.value = 1; u.uDepthOutlinesOn.value = 1;
      function draw({depth=4,taper=false,wobble=false,pan=0,covered=false,enabled=true}={}) {
        plane.position.z=-depth; cover.visible=covered;
        plane.scale.setScalar(camera.isPerspectiveCamera ? depth/4 : 1); // Match projected footprint so only the depth differs.
        camera.position.x=pan; camera.updateMatrixWorld(true);
        renderer.setRenderTarget(color); renderer.render(scene,camera);
        cover.visible=false;
        renderer.setRenderTarget(mask); renderer.render(scene,camera);
        u.uDepthOutlinesOn.value=enabled?1:0;
        u.uDepthOutlineDistanceTaper.value=taper?1:0;
        u.uDepthOutlineWobble.value=wobble?1:0;
        u.uOutlineClipToWorld.value=clipToWorld.multiplyMatrices(camera.matrixWorld,camera.projectionMatrixInverse);
        renderer.setRenderTarget(output); renderer.render(postScene,postCamera);
        const pixels=new Uint8Array(size*size*4); renderer.readRenderTargetPixels(output,0,0,size,size,pixels);
        return pixels;
      }
      const at=(p,x,y)=>p[(y*size+x)*4];
      const dark=(p,y)=>Array.from({length:size},(_,x)=>at(p,x,y)).filter(v=>v<32).length;
      const near=draw(), nearTaper=draw({taper:true}), far=draw({depth:35}), farTaper=draw({depth:35,taper:true});
      const wobble=draw({wobble:true}), repeated=draw({wobble:true}), panned=draw({wobble:true,pan:.25});
      const farWobble=draw({depth:35,wobble:true});
      const combined=draw({depth:15,taper:true,wobble:true}), middleTaper=draw({depth:15,taper:true});
      const occluded=draw({wobble:true,covered:true}), disabled=draw({wobble:true,taper:true,enabled:false});
      const differs=(a,b)=>a.reduce((n,v,i)=>n+(v!==b[i]?1:0),0);
      let panDiff=0, panSamples=0;
      for(let y=34;y<94;y++)for(let x=34;x<94;x++){
        panDiff+=at(wobble,x,y)!==at(panned,x-8,y)?1:0;panSamples++;
      }
      // Per-object ink strength comes from the mask's colour: black means no ink.
      const blank=new T.DataTexture(new Uint8Array([0,0,0,255]),1,1,T.RGBAFormat); blank.needsUpdate=true;
      u.tShellMaskInk.value=blank;
      const noInk=dark(draw(),64);
      u.tShellMaskInk.value=mask.texture;
      camera = new T.PerspectiveCamera(2*Math.atan(.5)*180/Math.PI,1,.1,80);
      u.uOrthographic.value=0;
      const perspectiveNear=draw(), perspectiveNearTaper=draw({taper:true}), perspectiveFar=draw({depth:35}), perspectiveFarTaper=draw({depth:35,taper:true});
      const perspectiveWobble=draw({wobble:true});
      const glError=renderer.getContext().getError();
      renderer.dispose();
      return { perspectiveNear:dark(perspectiveNear,64), perspectiveNearTaper:dark(perspectiveNearTaper,64),
        perspectiveFar:dark(perspectiveFar,64), perspectiveFarTaper:dark(perspectiveFarTaper,64),
        perspectiveChanged:differs(perspectiveNear,perspectiveWobble), glError, near:dark(near,64), nearTaper:dark(nearTaper,64), far:dark(far,64), farTaper:dark(farTaper,64),
        changed:differs(near,wobble), repeat:differs(wobble,repeated), farNoise:differs(far,farWobble),
        combinedChanged:differs(combined,middleTaper), panDiff, panSamples,
        covered:at(occluded,35,64), uncovered:at(wobble,35,64), disabled:dark(disabled,64), noInk };
    });
    assert.deepEqual(errors,[], 'production shader must compile and render without WebGL errors');
    assert.ok(result.near>=20 && result.near<=26, JSON.stringify(result));
    assert.equal(result.nearTaper,result.near,'near width preserved');
    assert.equal(result.far,result.near,'baseline width is fixed');
    assert.ok(result.farTaper>0 && result.farTaper<result.far/2,'far stroke thins but survives');
    assert.ok(result.changed>0 && result.combinedChanged>0,'wobble changes the visible stroke both independently and with taper');
    assert.equal(result.repeat,0,'stationary wobble is deterministic');
    assert.equal(result.farNoise,0,'fully faded wobble is identical to baseline');
    assert.ok(result.panDiff/result.panSamples<.02,'world-anchored wobble follows the surface on camera pan: '+JSON.stringify(result));
    assert.equal(result.covered,255,'foreground untagged geometry keeps its original color');
    assert.equal(result.uncovered,0,'the same pixel is ink without the foreground occluder');
    assert.equal(result.disabled,0,'master screen-ink toggle bypasses both experiments');
    assert.equal(result.noInk,0,'zero ink strength removes the stroke');
    assert.equal(result.glError,0,'no GL error during the composite');
    assert.ok(result.perspectiveNear>=20 && result.perspectiveNear<=26,JSON.stringify(result));
    assert.equal(result.perspectiveNearTaper,result.perspectiveNear);
    assert.equal(result.perspectiveFar,result.perspectiveNear);
    assert.ok(result.perspectiveFarTaper>0 && result.perspectiveFarTaper<result.perspectiveFar/2);
    assert.ok(result.perspectiveChanged>0,'perspective world reconstruction also affects ink');
    console.log('Depth outline WebGL pixels:',result);
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
