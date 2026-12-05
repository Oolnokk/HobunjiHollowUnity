'use strict';
// Actual production enchantment shape library and WebGL r128 pixels; live counts alone cannot detect invisible particles.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs'),http=require('node:http');
const root=path.resolve(__dirname,'..');
const server=http.createServer((req,res)=>{const file=path.resolve(root,decodeURIComponent((req.url||'/').split('?')[0]).replace(/^\/+/,''));if(!file.startsWith(root+path.sep)){res.writeHead(403);res.end();return;}fs.readFile(file,(err,bytes)=>{if(err){res.writeHead(404);res.end();return;}res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.json':'application/json','.png':'image/png'})[path.extname(file)]||'application/octet-stream');res.end(bytes);});});
const {chromium}=require('playwright');
(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({headless:true,args:['--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  try{
    const page=await browser.newPage({viewport:{width:256,height:256}});
    const errors=[];page.on('pageerror',e=>errors.push(String(e)));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
    await page.setContent('<html><body></body></html>');
    await page.addScriptTag({path:require.resolve('three/build/three.min.js')});
    await page.addScriptTag({path:path.resolve('docs/js/combat/weapon-enchantment-vfx.js')});
    await page.addScriptTag({path:path.resolve('docs/js/particle-anatomy.js')});
    await page.addScriptTag({path:path.resolve('docs/js/particle-compositor.js')});
    // Use actual r128 framebuffer pixels: daytime matches authored linear colors,
    // night darkens an unlit PNG and only unobstructed spectral marks pierce it.
    await page.addScriptTag({path:path.resolve('docs/js/weather-fx.js')});
    await page.addScriptTag({path:path.resolve('docs/tools/particle-compositor/preview-lighting.js')});
    const lighting=await page.evaluate(()=>{
      const T=THREE,renderer=new T.WebGLRenderer({antialias:false}),target=new T.WebGLRenderTarget(64,64);
      renderer.setSize(64,64);renderer.setRenderTarget(target);renderer.outputEncoding=T.sRGBEncoding;
      const preview=ParticlePreviewLighting.create(T,renderer),scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,.1,10);
      camera.position.z=3;scene.background=new T.Color(0);
      const geometry=new T.PlaneGeometry(2,2),base=new T.MeshBasicMaterial({color:new T.Color().setRGB(.25,.5,.75)});
      const body=new T.Mesh(geometry,base);scene.add(body);
      const spectral=new T.MeshBasicMaterial({color:new T.Color().setRGB(.1,.85,.6),transparent:true,depthWrite:false,toneMapped:false});
      const cover=new T.Mesh(new T.PlaneGeometry(1,2),new T.MeshBasicMaterial({color:0xffffff}));cover.position.set(.5,0,.2);scene.add(cover);
      const before=window.ActorSurfaceEffects;
      let expose=false;window.ActorSurfaceEffects={forEachSpectralMesh(fn){if(expose)fn(body,spectral);}};
      const pixel=(x,y=32)=>{const out=new Uint8Array(4);renderer.readRenderTargetPixels(target,x,y,1,1,out);return Array.from(out.slice(0,3));};
      try{
        preview.setEnvironment('grass');preview.render(scene,camera);const day=pixel(16),dayInfo=preview.debugSnapshot();
        preview.setEnvironment('dark');preview.render(scene,camera);const night=pixel(16),covered=pixel(48),nightInfo=preview.debugSnapshot();
        expose=true;preview.render(scene,camera);const glow=pixel(16),blocked=pixel(48),glowInfo=preview.debugSnapshot();
        body.visible=false;preview.render(scene,camera);const hidden=preview.debugSnapshot();
        return {day,dayInfo,night,covered,nightInfo,glow,blocked,glowInfo,hidden};
      }finally{window.ActorSurfaceEffects=before;preview.dispose();geometry.dispose();base.dispose();spectral.dispose();cover.geometry.dispose();cover.material.dispose();target.dispose();renderer.dispose();}
    });
    assert.ok(lighting.dayInfo.linearOutput&&lighting.dayInfo.toneMapping===0,JSON.stringify(lighting));
    const nearRgb=(actual,expected,tolerance=3)=>actual.every((v,i)=>Math.abs(v-expected[i])<=tolerance);
    assert.ok(nearRgb(lighting.day,[71,132,194]),JSON.stringify(lighting));
    assert.ok(nearRgb(lighting.night,[20,39,75]),JSON.stringify(lighting));
    assert.ok(nearRgb(lighting.glow,[26,217,153]),JSON.stringify(lighting));
    assert.ok(nearRgb(lighting.blocked,lighting.covered)&&lighting.glowInfo.spectralCount===1&&lighting.glowInfo.passes===3&&lighting.hidden.spectralCount===0,JSON.stringify(lighting));
    assert.equal(lighting.dayInfo.passes,2);assert.equal(lighting.nightInfo.passes,2);
    console.log('Preview lighting color and depth-tested spectral pixels:',JSON.stringify(lighting));
    // Real Three.js transforms: hand calibration, parent rotation/scale, and GLB replacement.
    const handAnchors=await page.evaluate(()=>{
      const T=THREE,scene=new T.Scene(),actor=new T.Group(),rig=new T.Group(),socket=new T.Group(),calibration=new T.Group(),hand=new T.Group();
      scene.add(actor);actor.add(rig);rig.add(socket);socket.add(calibration);calibration.add(hand);
      actor.position.set(1,2,3);actor.rotation.y=.7;actor.scale.set(1.2,.8,1.1);
      socket.name='right_hand_socket';hand.name='right_hand_visual';socket.rotation.z=.6;calibration.position.set(.13,-.2,.08);
      actor.userData.proceduralHandRig={group:rig};
      const anatomy=ParticleAnatomy.create(actor),provider=anatomy.provider('rightHand'),out=new T.Vector3();
      const expected=()=>hand.getWorldPosition(new T.Vector3());
      const before=provider.getWorldPosition(out).clone(),initial=before.distanceTo(expected()),gripDifference=before.distanceTo(socket.getWorldPosition(new T.Vector3()));
      const fx=ParticleCompositor.create({version:1,layers:[{...ParticleCompositor.preset('pulse-rays'),anchor:'rightHand',burst:3}]},{scene,anatomy});
      fx.update(.04);socket.position.set(.3,.4,-.2);socket.rotation.x=.8;calibration.rotation.y=.5;fx.update(.04);
      const moved=provider.getWorldPosition(out).clone(),motion=moved.distanceTo(before),follow=fx.root.children[0].getWorldPosition(new T.Vector3()).distanceTo(expected());
      const rotation=provider.getWorldQuaternion(new T.Quaternion()).normalize().angleTo(hand.getWorldQuaternion(new T.Quaternion()).normalize());
      const replacement=new T.Group();replacement.name=hand.name;replacement.position.set(.04,-.08,.02);calibration.remove(hand);calibration.add(replacement);fx.update(.04);
      const swapped=provider.getWorldPosition(out).distanceTo(replacement.getWorldPosition(new T.Vector3())),rebound=anatomy.surfaceNode('rightHand')===replacement;
      fx.dispose();actor.remove(rig);return {initial,gripDifference,motion,follow,rotation,swapped,rebound,retired:provider.getWorldPosition(out)===null};
    });
    assert.ok(handAnchors.initial<1e-8&&handAnchors.gripDifference>.05&&handAnchors.motion>.1&&handAnchors.follow<1e-8&&handAnchors.rotation<1e-6&&handAnchors.swapped<1e-8&&handAnchors.rebound&&handAnchors.retired,JSON.stringify(handAnchors));
    console.log('Live calibrated hand anchors:',JSON.stringify(handAnchors));
    const orientation=await page.evaluate(()=>{
      const T=THREE,A=ParticleCompositor,scene=new T.Scene(),camera=new T.OrthographicCamera(-2,2,2,-2,.01,20);camera.position.set(2,1,3);camera.lookAt(0,0,0);camera.updateMatrixWorld(true);
      const l={...A.preset('scattershot'),burst:9,life:1,lifeRandom:0,glow:0,outline2D:true,outlineThickness:1};
      const fx=A.create({version:1,seed:37,layers:[l]},{scene,camera});fx.update(.02,camera);
      const sprites=fx.root.children[0].children.filter(o=>o.visible),projectedOrigin=new T.Vector3().project(camera);
      function check(){let worst=0;for(const sprite of sprites){const p=sprite.getWorldPosition(new T.Vector3()).project(camera).sub(projectedOrigin);if(p.x*p.x+p.y*p.y<1e-12)continue;const expected=Math.atan2(-p.x,p.y),actual=sprite.material.rotation;worst=Math.max(worst,Math.abs(Math.atan2(Math.sin(actual-expected),Math.cos(actual-expected))));}return worst;}
      const first=check();fx.update(.04,camera);const second=check(),width=sprites[0].material.map.image.width;
      const thicker=A.create({version:1,layers:[{...l,outlineThickness:5}]},{scene,camera});thicker.update(.02,camera);const thick=thicker.root.children[0].children[0].material.map;
      const distinct=thick!==sprites[0].material.map,thickWidth=thick.image.width;thicker.dispose();fx.dispose();
      const source=new T.Group();scene.add(source);const ray=A.create({version:1,layers:[{...A.preset('pulse-rays'),anchor:'source',burst:3}]},{scene,camera,anchors:{source}});ray.update(.04,camera);
      const nodes=ray.root.children[0].children.filter(o=>o.visible),positions=nodes.map(o=>o.position.clone()),startScale=nodes[0].scale.x;source.position.x=.5;ray.update(.13,camera);
      const stationary=nodes.every((o,i)=>o.position.distanceTo(positions[i])<1e-9),pulsed=nodes[0].scale.x!==startScale,followed=Math.abs(ray.root.children[0].position.x-.5)<1e-9;ray.dispose();
      return {first,second,width,thickWidth,distinct,stationary,pulsed,followed};
    });
    assert.ok(orientation.first<1e-5&&orientation.second<1e-5,JSON.stringify(orientation));assert.equal(orientation.width,66);assert.equal(orientation.thickWidth,74);assert.ok(orientation.distinct&&orientation.stationary&&orientation.pulsed&&orientation.followed,JSON.stringify(orientation));
    console.log('Particle movement-facing, outline thickness and attached ray checks:',JSON.stringify(orientation));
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
        const live=fx.liveCount;let geometryColors=null;fx.root.traverse(o=>{if(o.isInstancedMesh)geometryColors={count:o.count,buffer:o.instanceColor?.count||0,first:Array.from(o.instanceColor?.array.slice(0,3)||[])};});fx.dispose();return {lit,live,geometryColors};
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
    assert.ok(result.geometry.geometryColors?.buffer>=result.geometry.live&&result.geometry.geometryColors.first.every(v=>v>.9),JSON.stringify(result.geometry));
    for(const id of ['ring','beam','geometry','ribbon'])assert.ok(result[id].live>0&&result[id].lit>5,id+' invisible: '+JSON.stringify(result[id]));
    console.log('Actual WebGL particle pixels:',JSON.stringify(result));
    const uploads=await page.evaluate(()=>{
      const T=THREE,A=ParticleCompositor,scene=new T.Scene(),renderer=new T.WebGLRenderer();
      const camera=new T.PerspectiveCamera(40,1,.01,20);camera.position.z=3;
      const fx=A.create({version:1,layers:[{burst:1,rate:40,duration:2,life:2,lifeRandom:0,speed:0,gravity:0}]},{scene,camera});
      const mesh=fx.root.children[0].children[0],gl=renderer.getContext();
      const instanceArrays=new Set([mesh.instanceMatrix.array,mesh.instanceColor.array]); // Track the allocations owned by InstancedMesh, separate from its geometry.
      const bound=new Map(),instances=new Set(),released=new Set();
      const bind=gl.bindBuffer.bind(gl),allocate=gl.bufferData.bind(gl),upload=gl.bufferSubData.bind(gl),remove=gl.deleteBuffer.bind(gl);
      let uploadedBytes=0;
      gl.bindBuffer=(target,buffer)=>{bound.set(target,buffer);bind(target,buffer);};
      gl.bufferData=(target,data,...args)=>{if(instanceArrays.has(data))instances.add(bound.get(target));allocate(target,data,...args);};
      gl.bufferSubData=(target,offset,data,...args)=>{uploadedBytes+=(args[1]??data.length)*data.BYTES_PER_ELEMENT;upload(target,offset,data,...args);};
      gl.deleteBuffer=buffer=>{if(instances.has(buffer))released.add(buffer);remove(buffer);};
      fx.update(.02,camera);renderer.render(scene,camera); // First draw initializes the full buffers once.
      fx.update(.02,camera);renderer.render(scene,camera);
      const live=fx.liveCount,capacity=fx.capacity;
      fx.dispose();
      const result={live,capacity,uploadedBytes,allocated:instances.size,released:released.size};renderer.dispose();return result;
    });
    assert.deepEqual(uploads,{live:2,capacity:82,uploadedBytes:168,allocated:2,released:2});
    console.log('Sparse debris GPU uploads and instance-buffer disposal:',JSON.stringify(uploads));
    const outlines=await page.evaluate(()=>{
      const T=THREE,A=ParticleCompositor,scene=new T.Scene(),renderer=new T.WebGLRenderer({antialias:false});scene.background=new T.Color(0xffffff);
      const camera=new T.OrthographicCamera(-1,1,1,-1,.01,10);camera.position.z=2;camera.updateMatrixWorld(true);const rt=new T.WebGLRenderTarget(192,192),pixels=new Uint8Array(192*192*4);
      const m=A.magicPresets().find(p=>p.id==='stone-spray')||A.magicPresets()[0];
      function draw(outline2D){const fx=A.create({version:1,layers:[{...A.preset(m.id),outline2D,blend:'additive',glow:0,burst:1,life:1,lifeRandom:0,size:1,sizeRandom:0,speed:0,gravity:0,spin:0,offset:[0,0,0],distribution:'point',motion:'linear',radius:0,opacity:1,opacityCurve:[1,1,1,1,1],sizeCurve:[1,1,1,1,1],colorA:'#ff3030',colorB:'#ff3030'}]},{scene,camera});fx.update(.02,camera);renderer.setRenderTarget(rt);renderer.render(scene,camera);renderer.readRenderTargetPixels(rt,0,0,192,192,pixels);let black=0,red=0;for(let i=0;i<pixels.length;i+=4){if(Math.max(pixels[i],pixels[i+1],pixels[i+2])<45)black++;if(pixels[i]>100&&pixels[i+1]<100&&pixels[i+2]<100)red++;}fx.dispose();return {black,red};}
      const off=draw(false),on=draw(true);rt.dispose();renderer.dispose();return {off,on};
    });assert.equal(outlines.off.black,0,JSON.stringify(outlines));assert.ok(outlines.on.black>5&&outlines.on.red>5,JSON.stringify(outlines));assert.deepEqual(errors,[]);
    await page.addScriptTag({path:path.resolve('docs/js/actor-surface-effects.js')});
    const ink=await page.evaluate(async()=>{
      const T=THREE,S=ActorSurfaceEffects,w=32,h=8;
      function image(points,base=false){const c=document.createElement('canvas');c.width=w;c.height=h;const x=c.getContext('2d');if(base){x.fillStyle='#ffffff';x.fillRect(0,0,w,h);}else{x.fillStyle='#000000';for(const p of points)x.fillRect(p,3,1,2);}return c;}
      const scene=new T.Scene(),root=new T.Group(),map=new T.CanvasTexture(image([],true)),material=new T.MeshBasicMaterial({map});
      const mesh=new T.Mesh(new T.PlaneGeometry(2,2),material);root.add(mesh);scene.add(root);
      const renderer=new T.WebGLRenderer({antialias:false});const target=new T.WebGLRenderTarget(w,h),camera=new T.OrthographicCamera(-1,1,1,-1,.01,10);camera.position.z=2;
      await S.apply(root,{surfaceNode:()=>root},[{maskA:image([2,18]).toDataURL(),maskB:image([18]).toDataURL(),outline:0,color:'#aa0000',opacity:1}], 'http://localhost/',1);
      const bytes=new Uint8Array(w*h*4);
      function frame(amount){S.setBuildup(root,amount);renderer.setRenderTarget(target);renderer.render(scene,camera);renderer.readRenderTargetPixels(target,0,0,w,h,bytes);const painted=[];for(let x=0;x<w;x++)for(let y=0;y<h;y++){const i=(y*w+x)*4;if(bytes[i]>30&&bytes[i+1]<100){painted.push(x);break;}}return painted;}
      const first=frame(1),middle=frame(50),last=frame(99),off=frame(0),debug=S.debugSnapshot();
      S.clear(root);map.dispose();material.dispose();mesh.geometry.dispose();target.dispose();renderer.dispose();return {first,middle,last,off,debug};
    });
    assert.deepEqual(ink.first,[18]);assert.deepEqual(ink.middle,[18]);assert.deepEqual(ink.last,[18]);assert.equal(ink.debug.bakedBytes,32*8*4);assert.equal(ink.debug.lastGrowth.frames,1);assert.deepEqual(ink.off,[]);assert.equal(ink.debug.lastError,'');assert.deepEqual(errors,[]);
    const editor=await browser.newPage({viewport:{width:430,height:880},hasTouch:true});
    const editorErrors=[];editor.on('pageerror',e=>editorErrors.push(e.stack||String(e)));
    await editor.route('https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js',route=>route.fulfill({path:require.resolve('three/build/three.min.js'),contentType:'text/javascript'}));
    await editor.route('https://unpkg.com/three@0.128.0/examples/js/controls/OrbitControls.js',route=>route.fulfill({path:require.resolve('three/examples/js/controls/OrbitControls.js'),contentType:'text/javascript'}));
    await editor.goto('http://127.0.0.1:'+server.address().port+'/docs/tools/particle-compositor/index.html',{waitUntil:'domcontentloaded'});
    await editor.waitForFunction(()=>window.ParticleCompositorEditor?.debugSnapshot().live>0,null,{timeout:30000});
    await editor.selectOption('#presets','spirit-wisp');await editor.locator('#add').click();await editor.locator('#solo').click();
    await editor.locator('#viewport').scrollIntoViewIfNeeded(); // Mobile editors suspend offscreen previews while inspecting controls.
    await editor.waitForFunction(()=>window.ParticleCompositorEditor?.debugSnapshot().live>0,null,{timeout:30000});
    const snap=await editor.evaluate(()=>window.ParticleCompositorEditor.debugSnapshot());
    assert.ok(snap.playing&&snap.magicPresets>=12&&!snap.error,JSON.stringify(snap));
    assert.deepEqual(editorErrors,[]);assert.ok(await editor.locator('#textureThumb').isVisible());
    await editor.waitForFunction(()=>window.ParticleCompositorEditor?.debugSnapshot().statusCount===54);
    await editor.selectOption('#statusRecipe','frostbittenStamina');
    await editor.locator('#viewport').scrollIntoViewIfNeeded();
    await editor.waitForFunction(()=>{const s=window.ParticleCompositorEditor?.debugSnapshot();return s?.npc&&!s.npcLoading&&s.recipe==='status-frostbittenStamina'&&s.live>0;},null,{timeout:120000});
    const anatomy=await editor.evaluate(()=>window.ParticleCompositorEditor.debugSnapshot());
    for(const id of ['head','leftHand','rightHand','leftFoot','rightFoot','leftKnee','rightKnee','ground'])assert.ok(anatomy.anchors.includes(id),id+' missing: '+JSON.stringify(anatomy));
    assert.equal(anatomy.error,'');assert.deepEqual(editorErrors,[]);
    // Exercise the real editor NPC, not just synthetic Three.js hand sockets.
    const samples=await editor.evaluate(async()=>{
      const api=window.ParticleCompositorEditor,scenario=document.getElementById('scenario'),scrub=document.getElementById('scrub');
      scenario.value='motion';scenario.dispatchEvent(new Event('change'));
      function sample(time){scrub.value=String(time);scrub.dispatchEvent(new Event('input'));return api.debugHandAnchors();}
      const first=sample(.15),second=sample(.45);
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const paused=api.debugHandAnchors(),replayed=sample(.15);
      return {first,second,paused,replayed};
    });
    const distance=(a,b)=>Math.hypot(...a.map((v,i)=>v-b[i]));
    for(const id of ['leftHand','rightHand']){
      for(const key of ['first','second','paused','replayed']){
        const point=samples[key][id];assert.ok(point.anchor&&point.visual&&point.marker,JSON.stringify(samples));
        assert.ok(distance(point.anchor,point.visual)<1e-7&&distance(point.anchor,point.marker)<1e-7,JSON.stringify(samples));
      }
      assert.ok(distance(samples.first[id].anchor,samples.second[id].anchor)>.01,'walking hand should actually move: '+JSON.stringify(samples));
      assert.ok(distance(samples.second[id].anchor,samples.paused[id].anchor)<1e-7,'paused hands should not drift');
      assert.ok(distance(samples.first[id].anchor,samples.replayed[id].anchor)<1e-6,'scrubbing should reproduce the hand pose');
    }
    console.log('Real NPC preview hand movement, marker alignment and paused pose:',JSON.stringify(samples));
    // Mobile authoring page: live buildup is separate from the legacy authoring draft.
    const groupLabels=await editor.locator('#statusRecipe optgroup').evaluateAll(groups=>groups.map(g=>({label:g.label,count:g.children.length})));
    assert.equal(groupLabels.length,2);assert.equal(groupLabels[0].label,'Instantaneous gameplay bursts');assert.equal(groupLabels[0].count,5);
    assert.equal(groupLabels[1].label,'Legacy persistent recipes (not used in gameplay)');assert.equal(groupLabels[1].count,54);
    const draft=await editor.locator('#effectId').inputValue();
    await editor.locator('#liveStatus').check();await editor.locator('#viewport').scrollIntoViewIfNeeded();
    await editor.waitForFunction(()=>window.ParticleCompositorEditor?.debugSnapshot().liveStatus!==null);
    assert.equal(await editor.locator('#liveStatusControls input[id^="live-"][type=range]').count(),10);
    assert.equal(await editor.locator('#liveStatusControls input[id^="outline-"][type=range]').count(),3);
    await editor.evaluate(()=>{
      for(const [id,value] of Object.entries({sharp:21,blunt:50,tothal:70,ohthic:14,enhancedTothal:40,enhancedOhthic:80})){
        const slider=document.getElementById('live-'+id);slider.value=value;slider.dispatchEvent(new Event('input'));
      }
    });
    await editor.waitForFunction(()=>{const s=window.ParticleCompositorEditor.debugSnapshot(),v=s.liveStatus;return v?.posture>.1&&v.channels.includes('sharp')&&v.channels.includes('enhancedOhthic')&&v.channels.includes('enhancedTothal')&&v.surfaceRules.some(r=>r.name==='sharp'&&r.cuts===3)&&!v.paintPending&&s.surface.baked>0&&s.live>0;},null,{timeout:60000});
    const live=await editor.evaluate(()=>window.ParticleCompositorEditor.debugSnapshot());
    assert.equal(live.liveStatus.surfaceRules.find(r=>r.name==='tothal').opacity,.7);
    assert.equal(live.liveStatus.surfaceRules.find(r=>r.name==='ohthic').spectral,true);
    assert.ok(live.surface.spectralMeshes>0&&!live.error&&!live.liveStatus.lastError,JSON.stringify(live));
    assert.equal(await editor.locator('#effectId').inputValue(),draft);
    await editor.evaluate(()=>{const slider=document.getElementById('outline-sharp');slider.value=4;slider.dispatchEvent(new Event('input'));});
    await editor.waitForFunction(()=>window.ParticleCompositorEditor.debugSnapshot().liveStatus?.surfaceRules.some(r=>r.name==='sharp'&&r.outline===4&&!r.appearanceOnly&&r.bodySpaceCuts&&r.regions.includes('pants')));
    await editor.getByRole('button',{name:'Clear all buildup',exact:true}).click();await editor.locator('#viewport').scrollIntoViewIfNeeded();
    await editor.waitForFunction(()=>{const s=window.ParticleCompositorEditor.debugSnapshot();return s.liveStatus?.channels.length===0&&s.liveStatus?.posture===0&&!s.liveStatus?.paintPending&&s.surface.spectralMeshes===0;},null,{timeout:20000});
    // Cut-only real avatar bake: upper clothing and pants both receive injury marks.
    await editor.evaluate(()=>{for(const id of ['sharp','ohthic']){const slider=document.getElementById('live-'+id);slider.value=99;slider.dispatchEvent(new Event('input'));}});
    await editor.waitForFunction(()=>{const s=window.ParticleCompositorEditor.debugSnapshot();return s.liveStatus?.surfaceRules.some(r=>r.name==='ohthic')&&!s.liveStatus.paintPending&&s.surface.baked>0;},null,{timeout:60000});
    await editor.selectOption('#environment','dark');
    await editor.waitForFunction(()=>{const l=window.ParticleCompositorEditor.debugSnapshot().lighting;return l?.linearOutput&&l.dark&&l.spectralCount>0&&l.passes===3;});
    await editor.selectOption('#environment','grass');
    await editor.waitForFunction(()=>{const l=window.ParticleCompositorEditor.debugSnapshot().lighting;return !l.dark&&l.spectralCount===0&&l.passes===2;});
    const coverage=await editor.evaluate(()=>window.ParticleCompositorEditor.debugCutCoverage());
    assert.ok(coverage.length&&coverage.some(c=>c.exposed>0&&c.changedExposed>0),JSON.stringify(coverage));
    assert.ok(coverage.some(c=>c.covered>0),JSON.stringify(coverage));
    assert.ok(coverage.some(c=>c.changedCovered>0),JSON.stringify(coverage));
    const pantsCoverage=coverage.find(c=>c.region==='pants');assert.ok(pantsCoverage?.changed>0&&pantsCoverage.alphaChanges===0&&pantsCoverage.frame&&pantsCoverage.gpu,JSON.stringify(coverage));
    console.log('Whole-body cuts paint clothing and GPU-skinned pants:',JSON.stringify(coverage));
    await editor.locator('#liveStatus').uncheck();await editor.locator('#viewport').scrollIntoViewIfNeeded();
    assert.equal(await editor.locator('#effectId').inputValue(),draft);
    assert.equal(await editor.evaluate(()=>window.ParticleCompositorEditor.debugSnapshot().liveMode),false);
    console.log('Live gameplay family buildup, shared surface/posture/particle rules, recovery and legacy grouping verified');
    assert.deepEqual(editorErrors,[]);await editor.close();
  }finally{await browser.close();server.close();}
})().catch(e=>{server.close();console.error(e);process.exitCode=1;});
