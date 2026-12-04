'use strict';
// Actual production enchantment shape library and WebGL r128 pixels; live counts alone cannot detect invisible particles.
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright');
(async()=>{
  const browser=await chromium.launch({headless:true,args:['--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  try{
    const page=await browser.newPage({viewport:{width:256,height:256}});
    const errors=[];page.on('pageerror',e=>errors.push(String(e)));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
    await page.setContent('<html><body></body></html>');
    await page.addScriptTag({path:require.resolve('three/build/three.min.js')});
    await page.addScriptTag({path:path.resolve('docs/js/combat/weapon-enchantment-vfx.js')});
    await page.addScriptTag({path:path.resolve('docs/js/particle-compositor.js')});
    const result=await page.evaluate(()=>{
      const T=THREE,A=ParticleCompositor,size=192,scene=new T.Scene(),renderer=new T.WebGLRenderer({antialias:false});
      scene.background=new T.Color(0);scene.add(new T.AmbientLight(0xffffff,1));
      const camera=new T.PerspectiveCamera(45,1,.01,20);camera.position.set(0,1.1,3);camera.lookAt(0,.5,0);camera.updateMatrixWorld(true);
      const rt=new T.WebGLRenderTarget(size,size),pixels=new Uint8Array(size*size*4);
      function draw(layer){
        const fx=A.create({version:1,seed:12,layers:[layer]},{scene,camera,anchors:{origin:[0,.1,0],source:[-.6,.7,0],target:[.6,.7,0]}});
        for(let i=0;i<18;i++)fx.update(1/60,camera);
        renderer.setRenderTarget(rt);renderer.render(scene,camera);renderer.readRenderTargetPixels(rt,0,0,size,size,pixels);
        let lit=0;for(let i=0;i<pixels.length;i+=4)if(Math.max(pixels[i],pixels[i+1],pixels[i+2])>20)lit++;
        const live=fx.liveCount;fx.dispose();return {lit,live};
      }
      const magic=A.magicPresets().map(m=>({id:m.id,...draw({...A.preset(m.id),colorA:'#e6bbff',colorB:'#e6bbff',size:.24})}));
      const ring=draw(A.preset('ring')),beam=draw(A.preset('beam')),geometry=draw({...A.preset('rock'),texture:'',colorA:'#ffffff',colorB:'#ffffff'});
      const mover=new T.Group();scene.add(mover);const ribbonFx=A.create({version:1,layers:[A.preset('ribbon')]},{scene,camera,anchors:{source:mover}});
      for(let i=0;i<24;i++){mover.position.set(Math.sin(i/10),.7,0);ribbonFx.update(1/60,camera);}
      renderer.setRenderTarget(rt);renderer.render(scene,camera);renderer.readRenderTargetPixels(rt,0,0,size,size,pixels);
      let ribbonLit=0;for(let i=0;i<pixels.length;i+=4)if(Math.max(pixels[i],pixels[i+1],pixels[i+2])>20)ribbonLit++;
      const ribbon={live:ribbonFx.liveCount,lit:ribbonLit};ribbonFx.dispose();
      const glError=renderer.getContext().getError();rt.dispose();renderer.dispose();
      return {magic,ring,beam,geometry,ribbon,glError};
    });
    assert.deepEqual(errors,[]);assert.equal(result.glError,0);
    assert.ok(result.magic.length>=12);
    for(const r of result.magic)assert.ok(r.live>0&&r.lit>5,r.id+' invisible: '+JSON.stringify(r));
    for(const id of ['ring','beam','geometry','ribbon'])assert.ok(result[id].live>0&&result[id].lit>5,id+' invisible: '+JSON.stringify(result[id]));
    console.log('Actual WebGL particle pixels:',JSON.stringify(result));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
