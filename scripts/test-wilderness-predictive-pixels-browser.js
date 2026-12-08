#!/usr/bin/env node
'use strict';
// Real r128 WebGL color and packed depth parity; native WebGPU is a separate device acceptance gate.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 192, height: 64 } });
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.setContent('<html><body></body></html>');
    await page.addScriptTag({ path: require.resolve('three/build/three.min.js') });
    await page.addScriptTag({ path: path.resolve('docs/js/render-hooks.js') });
    await page.addScriptTag({ path: path.resolve('docs/js/outline-render-performance.js') });
    await page.addScriptTag({ path: path.resolve('docs/js/zone-prop-render-batches.js') });
    await page.addScriptTag({ path: path.resolve('docs/js/wilderness-distance-cull.js') });
    const result = await page.evaluate(() => {
      const T = window.THREE, cull = window.WildernessDistanceCull, batches = window.ZonePropRenderBatches;
      let clock = 0, residency = 1; // Identical deterministic time and owner revisions per variant.
      Object.defineProperty(performance, 'now', { configurable: true, value: () => clock });
      const observer = window.OutlineRenderPerformance;
      if (!observer?.staticWallTopologyNotifications || typeof observer.sceneStructureEpoch !== 'function') throw Error('real topology observer missing');
      window.WildernessChunks = { residencyVersion: () => residency };
      window.ProbePerformanceCapture = { active: true };
      const renderer = new T.WebGLRenderer({ antialias: false });
      renderer.setSize(192,64,false);
      const target = new T.WebGLRenderTarget(192,64);
      const depth = new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking });
      const color = new T.MeshBasicMaterial({ color: 0xeab461 });
      const geo = new T.BoxGeometry(3,2,4);
      function sceneForVariant() {
        const scene = new T.Scene(), props = [];
        scene.background = new T.Color(0x123456);
        for (let i = 0; i < 21; i++) {
          const root = new T.Group();
          root.userData.projectileCoverKind = 'bandit-tent';
          root.position.set(-198 + 20*i,0,0);
          for (let j=0;j<2;j++) {
            const mesh = new T.Mesh(geo,color);
            mesh.position.set(j*2,1,j*5);
            root.add(mesh); props.push(mesh);
          }
          scene.add(root);
        }
        return { scene, props };
      }
      function pixels(scene, camera, material) {
        const original = scene.overrideMaterial;
        const buffer = new Uint8Array(192*64*4);
        try {
          scene.overrideMaterial = material;
          renderer.setRenderTarget(target);
          renderer.render(scene,camera);
          renderer.readRenderTargetPixels(target,0,0,192,64,buffer);
          return buffer;
        } finally { scene.overrideMaterial = original; renderer.setRenderTarget(null); }
      }
      function variant(predictive) {
        clock = 0; residency = 1;
        cull.setEnabled(false); cull.setEnabled(true); cull.setPredictiveEnabled(predictive);
        const before = cull.measurementCounters();
        const {scene,props} = sceneForVariant();
        const camera = new T.OrthographicCamera(-250,250,20,-20,0.1,150);
        camera.up.set(0,0,-1);
        const frames = [];
        let hidden = 0;
        // Build the actual producer's proxies after the still interval.
        for (const t of [0,1200]) {
          clock=t; scene.updateMatrixWorld(true);
          batches.suspendForRender(scene,{isZone:true})?.();
        }
        for (let i=0;i<100;i++) {
          clock += 16;
          const cx = i<50 ? i*2 : 100-(i-50)*3;
          const px = i<50 ? 0 : (i-50)*2;
          if (i===65) { props[10].position.x += 1; residency++; }
          if (i===70) {
            const epoch = observer.sceneStructureEpoch(scene);
            const temporary = new T.Group(); scene.add(temporary); temporary.add(new T.Group()); scene.remove(temporary);
            if (observer.sceneStructureEpoch(scene) <= epoch) throw Error('real nested topology revision did not advance');
          }
          camera.position.set(cx,80,0); camera.lookAt(cx,0,0); camera.updateMatrixWorld(true);
          scene.updateMatrixWorld(true);
          const restoreBatch = batches.suspendForRender(scene,{isZone:true});
          let restoreCull;
          try {
            restoreCull = cull.suspendForRender(scene,camera,{x:px,z:0},{isZone:true});
            hidden += cull.snapshot().hidden;
            frames.push([pixels(scene,camera,null),pixels(scene,camera,depth)]);
          } finally { restoreCull?.(); restoreBatch?.(); }
          if (!props.every(m=>m.visible)) throw Error('source visibility not restored at frame '+i);
          const holder = scene.children.find(n=>n.userData.hobunjiZonePropBatchHolder);
          if (holder?.visible) throw Error('proxy holder not restored at frame '+i);
        }
        const after = cull.measurementCounters();
        return {frames, hidden, skipped:after.predictiveSkipped-before.predictiveSkipped,
          hide:after.hideWrites-before.hideWrites, restore:after.restoreWrites-before.restoreWrites};
      }
      const legacy=variant(false), predictive=variant(true);
      let mismatches=0, varyingPixels=0;
      for(let i=0;i<legacy.frames.length;i++) for(let p=0;p<2;p++) {
        const a=legacy.frames[i][p], b=predictive.frames[i][p];
        for(let j=0;j<a.length;j++) {
          if(a[j]!==b[j]) mismatches++;
          if(i>0 && a[j]!==legacy.frames[0][p][j]) varyingPixels++;
        }
      }
      return { mismatches,varyingPixels,legacyHidden:legacy.hidden,predictiveHidden:predictive.hidden,
        skipped:predictive.skipped,legacyHide:legacy.hide,predictiveHide:predictive.hide,
        legacyRestore:legacy.restore,predictiveRestore:predictive.restore,
        glError:renderer.getContext().getError() };
    });
    assert.deepEqual(errors,[]);
    assert(result.varyingPixels>0 && result.legacyHidden>0 && result.skipped>0, 'nonvacuous real producer/culling fixture: '+JSON.stringify(result));
    assert.equal(result.mismatches,0,'exact color and packed depth bytes');
    assert.equal(result.legacyHidden,result.predictiveHidden);
    assert.equal(result.legacyHide,result.predictiveHide);
    assert.equal(result.legacyRestore,result.predictiveRestore);
    assert.equal(result.glError,0);
    console.log('PASS predictive wilderness WebGL pixels',result);
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
