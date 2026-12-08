'use strict';
// Real r128 raster pixels from an isolated scene (not a full gameplay or WebGPU capture).
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
(async()=>{
  const browser=await chromium.launch({headless:true,args:['--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  try{
    const page=await browser.newPage({viewport:{width:64,height:64}});
    const errors=[];page.on('pageerror',e=>errors.push(String(e)));
    await page.setContent('<html><body></body></html>');
    await page.addScriptTag({path:require.resolve('three/build/three.min.js')});
    const outline=fs.readFileSync('docs/js/outline-render-performance.js','utf8');
    const start=outline.indexOf('  const worldTextCandidates ='),end=outline.indexOf('  function collectWorldTextOverlayEntries(',start);
    assert.ok(start>=0&&end>start);
    await page.addScriptTag({content: '(function(window,THREE){'+outline.slice(start,end)+'})(window,THREE);window.OutlineRenderPerformance={staticWallTopologyNotifications:true};'});
    await page.addScriptTag({path:path.resolve('docs/js/aux-pass-root-prune.js')});
    const result=await page.evaluate(()=>{
      const T=THREE,P=AuxPassRootPrune,size=64,masks=[1<<4,1<<1,1<<27,1<<29,1];
      const scene=new T.Scene(),camera=new T.OrthographicCamera(-2,2,2,-2,.1,10);
      camera.position.z=4;scene.background=new T.Color(0x000000);
      const renderer=new T.WebGLRenderer({antialias:false});renderer.setSize(size,size,false);
      const rt=new T.WebGLRenderTarget(size,size,{minFilter:T.NearestFilter,magFilter:T.NearestFilter});
      renderer.setRenderTarget(rt);
      const nodes=[];
      function addRoot(x,mask,color,owned=true,hidden=false){
        const group=new T.Group(),mid=new T.Group(),leaf=new T.Mesh(new T.PlaneGeometry(.65,1),new T.MeshBasicMaterial({color}));
        group.userData.denseForestWall=true;group.userData.backgroundScenery=true;
        leaf.layers.mask=mask;leaf.position.x=x;group.add(mid);mid.add(leaf);scene.add(group);group.visible=!hidden;
        if(owned&&!P.enrollStaticRoot(group))throw Error('producer enrollment failed');
        nodes.push(group,mid,leaf);return {group,mid,leaf};
      }
      const mutable=addRoot(-1.45,1,0xff2200);
      addRoot(-.75,masks[0]|masks[3],0x00ff00);
      addRoot(0,masks[1]|1,0x0022ff);
      addRoot(.75,masks[2],0x00ffff);
      addRoot(1.45,masks[3],0xffff00,false);
      addRoot(0,masks[0]|masks[2],0xffffff,true,true);
      const state=()=>JSON.stringify({nodes:nodes.map(n=>[n.visible,n.layers.mask]),camera:camera.layers.mask,
        autoClear:renderer.autoClear,override:scene.overrideMaterial,target:renderer.getRenderTarget()===rt});
      function read(mask,prune=true){
        camera.layers.mask=mask;
        const before=state(),done=prune?P.beginPass(scene,mask):()=>{};
        const pixels=new Uint8Array(size*size*4);
        try{renderer.render(scene,camera);renderer.readRenderTargetPixels(rt,0,0,size,size,pixels);}
        finally{done();}
        if(before!==state())throw Error('render state not restored');
        return {pixels,calls:renderer.info.render.calls};
      }
      function diff(a,b){let n=0;for(let i=0;i<a.pixels.length;i++)if(a.pixels[i]!==b.pixels[i])n++;return {bytes:n,calls:a.calls-b.calls};}
      P.beginFrame(scene);const legacy=masks.map(m=>read(m));
      P.setEventDrivenEnabled(true);P.beginFrame(scene);
      const parity=masks.map((m,i)=>diff(legacy[i],read(m)));
      const nonempty=legacy.every(x=>x.calls>0&&x.pixels.some((v,i)=>i%4!==3&&v>0));
      // Layer assignment occurs BETWEEN passes, without beginFrame. Compare with
      // an entirely unpruned draw rather than stale legacy data.
      mutable.leaf.layers.mask=masks[0];
      const temporary=diff(read(masks[0],false),read(masks[0]));
      mutable.leaf.layers.mask=1;
      const restored=diff(read(masks[0],false),read(masks[0]));
      mutable.mid.attach(new T.Mesh(new T.PlaneGeometry(.2,.2),new T.MeshBasicMaterial({color:0xff00ff})));
      const added=mutable.mid.children[mutable.mid.children.length-1];added.layers.mask=masks[2];
      const topology=diff(read(masks[2],false),read(masks[2]));
      const saved=state();const done=P.beginPass(scene,masks[0]);
      try{throw Error('synthetic render failure');}catch(_){}finally{done();}
      const exceptionRestored=state()===saved;
      const glError=renderer.getContext().getError();rt.dispose();renderer.dispose();
      return {revision:T.REVISION,parity,temporary,restored,topology,nonempty,exceptionRestored,glError};
    });
    assert.deepEqual(errors,[]);assert.ok(result.nonempty);assert.ok(result.exceptionRestored);assert.equal(result.glError,0);
    for(const p of [...result.parity,result.temporary,result.restored,result.topology])assert.deepEqual(p,{bytes:0,calls:0});
    console.log('PASS real WebGL auxiliary fixture: exact RGBA bytes, draw calls, and state '+JSON.stringify(result));
    // The gameplay bundles use newer Three.js, including the WebGPU build.
    // Run the full existing observer installer against both actual shipped
    // Object3D/Layers implementations. This does not claim native GPU parity.
    for(const bundle of ['three.global.min.js','three.webgpu.global.min.js']){
      const graphPage=await browser.newPage();
      const graphErrors=[];graphPage.on('pageerror',e=>graphErrors.push(String(e)));
      try{
        await graphPage.setContent('<html><body></body></html>');
        await graphPage.addScriptTag({path:path.resolve('docs/vendor/three',bundle)});
        for(const file of ['render-layers.js','render-hooks.js','outline-render-performance.js','aux-pass-root-prune.js'])
          await graphPage.addScriptTag({path:path.resolve('docs/js',file)});
        const graph=await graphPage.evaluate(()=>{
          const T=window.THREE,P=window.AuxPassRootPrune,scene=new T.Scene(),mask=1<<4;
          const create=()=>{
            const g=new T.Group(),mid=new T.Group(),leaf=new T.Object3D();
            Object.assign(g.userData,{denseForestWall:true,backgroundScenery:true});
            mid.add(leaf);g.add(mid);scene.add(g);
            if(!P.enrollStaticRoot(g))throw Error('actual game bundle cannot enroll');
            return {g,mid,leaf};
          };
          if(!window.OutlineRenderPerformance?.staticWallTopologyNotifications)throw Error('production topology observer missing');
          const a=create(),b=create();
          P.setEventDrivenEnabled(true);
          function visible(g,expect){const done=P.beginPass(scene,mask);try{if(g.visible!==expect)throw Error('wrong visibility');}finally{done();}}
          visible(a.g,false);
          a.leaf.layers.enable(4);visible(a.g,true);
          a.leaf.layers.mask=1;visible(a.g,false);
          b.mid.attach(a.leaf);visible(a.g,true);visible(b.g,true);
          const c=create();visible(c.g,false);
          P.setEventDrivenEnabled(false);
          if(Object.getOwnPropertyDescriptor(c.leaf.layers,'mask').value!==1)throw Error('descriptor not restored');
          return {revision:T.REVISION,watched:P.snapshot().eventWatchNodes,retired:P.snapshot().retired,backendClass:typeof T.WebGPURenderer};
        });
        assert.deepEqual(graphErrors,[]);assert.ok(graph.watched>0);assert.ok(graph.retired>=2);
        console.log('PASS shipped graph observer '+bundle+' '+JSON.stringify(graph));
      }finally{await graphPage.close();}
    }
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
