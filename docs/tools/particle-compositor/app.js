// Isolated authoring workspace; uses the same ParticleCompositor as gameplay.
(function particleEditor(){
  'use strict';
  const $=id=>document.getElementById(id),A=window.ParticleCompositor,T=window.THREE; // Shared runtime, DOM and Three.js handles.
  const notice=m=>{$('notice').textContent=m;},error=e=>{$('error').textContent=e?String(e.message||e):'';};
  if(!A||!T){error('Particle runtime or Three.js failed to load. Reload the page.');return;}
  const KEY='hobunji.particleCompositor.draft.v1',STEP=1/60; // Local draft and fixed preview simulation step.
  const assetBase='../../',history=[],future=[]; // Bounded undo/redo snapshots.
  let def,selected=0,solo=false,fireTemplate=null,preview=null,playing=true,visible=true,lastFrame=0,accumulator=0,raf=0,displayAt=0;
  let renderer,scene,camera,controls,ground,grid,ambient,sun,source,target;
  let reference=null,referenceGeneration=0; // Optional authored preview asset, independent of the particle simulation. // One isolated preview scene and its movable anchors.
  const defaultDef=()=>A.normalize({version:1,id:'trinket-impact',name:'Trinket impact',seed:104,layers:[A.preset('ring'),A.preset('rock'),{...A.preset('spirit-wisp'),start:.08}]});
  const clone=v=>JSON.parse(JSON.stringify(v));
  function readDraft(){
    try{const raw=localStorage.getItem(KEY);return raw?A.normalize(JSON.parse(raw)):defaultDef();}
    catch(e){notice('Saved draft could not be loaded. Using starter composition.');return defaultDef();}
  }
  try{if(!A.magicPresets().length)throw new Error('Enchantment particle library failed to load. Reload the editor.');def=readDraft();}catch(e){error(e);return;}
  function el(tag,txt,cls){const n=document.createElement(tag);if(txt!==undefined)n.textContent=txt;if(cls)n.className=cls;return n;}
  function button(txt,fn){const n=el('button',txt);n.type='button';n.onclick=fn;return n;}
  function record(){history.push(clone(def));if(history.length>20)history.shift();future.length=0;}
  function replace(next,index=selected){record();def=A.normalize(next);selected=Math.max(0,Math.min(index,def.layers.length-1));refresh();}
  function change(fn,redraw=true){
    record();fn(def);def=A.normalize(def);if(redraw)refresh();else{drawTimeline();syncTransport();rebuildPreview();}
  }
  function undo(redo=false){
    const from=redo?future:history,to=redo?history:future;if(!from.length)return;
    to.push(clone(def));def=from.pop();selected=Math.max(0,Math.min(selected,def.layers.length-1));refresh();
  }
  function field(container,label,kind,value,opts,onChange){
    const wrap=el('label',label);if(opts.wide)wrap.classList.add('wide');let input;
    if(kind==='select'){input=el('select');for(const item of opts.options){const o=el('option',typeof item==='string'?item:item.label);o.value=typeof item==='string'?item:item.value;input.append(o);}}
    else{input=el('input');input.type=kind;if(opts.min!==undefined)input.min=opts.min;if(opts.max!==undefined)input.max=opts.max;if(opts.step!==undefined)input.step=opts.step;}
    input.value=value;input.addEventListener('change',()=>onChange(kind==='number'?Number(input.value):input.value));wrap.append(input);container.append(wrap);return input;
  }
  function makeSection(parent,title,open=true){const d=el('details');d.open=open;d.append(el('summary',title));const f=el('div',undefined,'fields');d.append(f);parent.append(d);return f;}
  function property(f,label,key,kind='number',opts={}){
    const l=def.layers[selected];return field(f,label,kind,l[key],opts,value=>change(d=>{d.layers[selected][key]=value;},['motion','magicId'].includes(key)));
  }
  function numbers(f,spec){for(const [label,key,min,max,step] of spec)property(f,label,key,'number',{min,max,step});}
  function select(f,label,key,options){property(f,label,key,'select',{options});}
  function vector(f,label,key){const l=def.layers[selected];for(let i=0;i<3;i++)field(f,label+' '+['X','Y','Z'][i],'number',l[key][i],{min:-30,max:30,step:.05},v=>change(d=>{d.layers[selected][key][i]=v;},false));}
  function curveEditor(parent,label,key,max){
    const values=def.layers[selected][key],group=el('div',undefined,'wide');group.append(el('h3',label));const fields=el('div',undefined,'curves');group.append(fields);
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 200 50');svg.classList.add('curve-preview');
    const path=document.createElementNS(svg.namespaceURI,'polyline');path.setAttribute('stroke','#a9b4ff');path.setAttribute('stroke-width','2');path.setAttribute('fill','none');svg.append(path);group.append(svg);parent.append(group);
    const draw=()=>path.setAttribute('points',def.layers[selected][key].map((v,i)=>`${4+i*48},${46-v/max*42}`).join(' '));
    for(let i=0;i<5;i++)field(fields,i*25+'%','number',values[i],{min:0,max,step:.05},v=>{change(d=>{d.layers[selected][key][i]=v;},false);draw();});
    draw();
  }
  function renderFields(){
    const host=$('fields');host.replaceChildren();const l=def.layers[selected];if(!l){host.append(el('p','Add a preset to start.','muted'));return;}
    const basic=makeSection(host,'Emitter',true);property(basic,'Name','name','text',{wide:true}).addEventListener('change',renderLayers);
    basic.append(el('small',l.type==='fire'?'Canonical campfire · color and scale only':l.type==='furniture'?'Imported furniture renderer · uses original emitter behavior':l.type+' particles','wide muted'));
    numbers(basic,[['Start (s)','start',0,30,.05],['Emit duration (s)','duration',0,30,.05]]);
    if(l.type!=='fire'){
      const emission=makeSection(host,'Emission',true);
      if(l.type!=='furniture')numbers(emission,[['Burst','burst',0,256,1]]);
      numbers(emission,[['Rate / s','rate',0,120,1],['Lifetime (s)','life',.05,8,.05]]);
      if(l.type!=='furniture'){numbers(emission,[['Lifetime variation','lifeRandom',0,.95,.05]]);select(emission,'Distribution','distribution',['point','ring','ring-edge','sphere','box','cone']);}
      numbers(emission,[['Radius (tiles)','radius',0,5,.05]]);
    }
    const appearance=makeSection(host,'Appearance',true);
    if(l.type==='geometry')select(appearance,'Geometry','shape',['tetrahedron','box','octahedron']);
    if(l.type==='magic'||l.type==='ring')select(appearance,'Authored magical form','magicId',A.magicPresets().map(p=>({value:p.id,label:p.label})));
    property(appearance,'Start color','colorA','color');property(appearance,'End color','colorB','color');
    numbers(appearance,[['Size (tiles)','size',.005,5,.01]]);
    if(l.type!=='fire'&&l.type!=='furniture'){
      numbers(appearance,[['Size variation','sizeRandom',0,.95,.05],['Opacity','opacity',0,1,.05],['Glow','glow',0,3,.05],['Stretch','stretch',.1,20,.1]]);
      select(appearance,'Blend','blend',['normal','additive']);
      if(l.type!=='geometry')select(appearance,'Plane alignment','facing',['camera','ground','free']);
      if(l.type==='geometry'||l.type==='png'||l.type==='magic'){
        const img=el('img');img.id='textureThumb';img.className='wide';img.alt='Current particle silhouette';
        const magical=l.type==='magic'&&A.magicPresets().find(p=>p.id===l.magicId);
        const shape=!l.texture&&magical&&window.WeaponEnchantmentVFX?.particleShapeTexture?.(magical.style)?.image;
        img.hidden=!l.texture&&!shape;if(l.texture)img.src=l.texture.startsWith('data:')?l.texture:assetBase+l.texture;else if(shape?.toDataURL)img.src=shape.toDataURL();
        appearance.append(img);
        field(appearance,'Repository PNG path','text',l.texture.startsWith('data:')?'':l.texture,{wide:true},v=>{change(d=>{d.layers[selected].texture=v;});});
        appearance.append(button('Import PNG',()=>$('pngFile').click()),button('Clear texture',()=>change(d=>{d.layers[selected].texture='';})));
      }
    }
    const anchor=makeSection(host,'Anchoring & placement',true);
    select(anchor,'Anchor','anchor',['origin','source','target']);
    if(l.type!=='fire'&&l.type!=='furniture')select(anchor,'Simulation space','space',['released','attached','targeted']);
    vector(anchor,'Offset','offset');vector(anchor,'Rotation °','rotation');
    if(l.type!=='fire'){
      const motion=makeSection(host,'Motion',false);numbers(motion,[['Speed','speed',0,20,.05],['Spread (rad)','spread',0,3.14,.05],['Gravity','gravity',-20,20,.1]]);
      if(l.type!=='furniture'){numbers(motion,[['Drag','drag',0,12,.1],['Spin (rad/s)','spin',-30,30,.1],['Bounce','bounce',0,1,.05]]);select(motion,'Motion','motion',['linear','swirl','converge','authored','dig']);numbers(motion,[['Motion strength','motionStrength',0,5,.05]]);if(l.motion==='dig')numbers(motion,[['Horizontal min','horizontalMin',0,20,.05],['Horizontal max','horizontalMax',0,20,.05],['Vertical min','verticalMin',-20,20,.05],['Vertical max','verticalMax',-20,20,.05]]);}
    }
    if(l.type!=='fire'&&l.type!=='furniture'){
      const curves=makeSection(host,'Lifetime curves',false);curveEditor(curves,'Size multiplier','sizeCurve',4);curveEditor(curves,'Opacity multiplier','opacityCurve',1);curveEditor(curves,'Glow multiplier','glowCurve',4);curveEditor(curves,'Speed multiplier','speedCurve',4);
    }
  }
  function renderLayers(){
    const host=$('layers');host.replaceChildren();
    def.layers.forEach((l,i)=>{
      const row=el('div',undefined,'layer'),select=button(l.name,()=>{selected=i;renderLayers();renderFields();if(solo)rebuildPreview();});
      select.setAttribute('aria-pressed',String(i===selected));select.title=l.name;row.append(select);
      const enabled=el('input');enabled.type='checkbox';enabled.checked=l.enabled;enabled.setAttribute('aria-label','Enable '+l.name);
      enabled.onchange=()=>change(d=>{d.layers[i].enabled=enabled.checked;});row.append(enabled);host.append(row);
    });
    for(const id of ['duplicate','remove','up','down','solo'])$(id).disabled=!def.layers.length;
    $('add').disabled=def.layers.length>=A.LIMITS.layers;$('duplicate').disabled=!def.layers.length||def.layers.length>=A.LIMITS.layers;
    $('up').disabled=selected<=0;$('down').disabled=selected>=def.layers.length-1;
  }
  function previewDef(){return A.normalize({...def,layers:def.layers.map((l,i)=>({...l,enabled:l.enabled&&(!solo||i===selected)}))});}
  function drawTimeline(){
    const host=$('timeline'),duration=previewDef().duration;host.replaceChildren(el('h3','Effect timeline'));
    def.layers.forEach(l=>{
      const row=el('div',undefined,'track'),bar=el('div',undefined,'trackbar'),mark=el('i'),head=el('b');
      row.append(el('span',l.name));bar.append(mark,head);mark.style.left=Math.min(100,l.start/duration*100)+'%';mark.style.width=Math.max(0,Math.min(100-l.start/duration*100,(l.duration+l.life*(1+l.lifeRandom))/duration*100))+'%';mark.style.opacity=l.enabled?'1':'.25';row.append(bar);host.append(row);
    });
  }
  function syncTransport(){
    $('undo').disabled=!history.length;$('redo').disabled=!future.length;$('solo').setAttribute('aria-pressed',String(solo));
    $('play').textContent=playing?'Pause':'Play';$('scrub').max=previewDef().duration;
  }
  function refresh(){
    $('effectName').value=def.name;$('effectId').value=def.id;$('seed').value=def.seed;
    renderLayers();renderFields();drawTimeline();syncTransport();rebuildPreview();
  }
  function updateAnchors(t){
    const s=$('scenario').value;
    source.position.set(s==='impact'?0:s==='motion'?Math.sin(t*3)*1.1:s==='swing'?Math.sin(t*4)*.95:-.8,s==='swing'?.65+.4*Math.cos(t*4):.55,s==='swing'?Math.cos(t*4)*.4:0);
    target.position.set(s==='transfer'?.8:0,.55,s==='transfer'?-.15:0);
  }
  function updateEnvironment(){
    if(!renderer)return;
    const e=$('environment').value;
    const colors={grass:[0x334739,0x283a30,0x17252b],snow:[0xb2c4d3,0x7d98a9,0x51697f],stone:[0x5c5b62,0x444c59,0x202733],dark:[0x25232e,0x393146,0x090910]};
    const c=colors[e]||colors.grass;ground.material.color.setHex(c[0]);scene.background.setHex(c[2]);grid.visible=e!=='dark';
    ambient.intensity=e==='dark'?.25:.9;sun.intensity=e==='dark'?.18:1.1;render();
  }
  function initScene(){
    renderer=new T.WebGLRenderer({antialias:true,alpha:false});renderer.setPixelRatio(Math.min(devicePixelRatio||1,1.5));renderer.outputEncoding=T.sRGBEncoding;
    $('viewport').append(renderer.domElement);scene=new T.Scene();scene.background=new T.Color(0x17252b);
    camera=new T.PerspectiveCamera(42,1,.03,40);camera.position.set(2.8,2.1,3.8);
    controls=T.OrbitControls?new T.OrbitControls(camera,renderer.domElement):null;
    if(controls){controls.target.set(0,.4,0);controls.update();controls.addEventListener('change',render);}else camera.lookAt(0,.4,0);
    ambient=new T.HemisphereLight(0xdce8ff,0x796c61,.9);sun=new T.DirectionalLight(0xffe8cf,1.1);sun.position.set(2,4,1);scene.add(ambient,sun);
    ground=new T.Mesh(new T.PlaneGeometry(16,16),new T.MeshStandardMaterial({color:0x334739}));ground.rotation.x=-Math.PI/2;ground.position.y=-.015;scene.add(ground);
    grid=new T.GridHelper(12,24,0x60757b,0x3e5057);grid.position.y=-.007;scene.add(grid);
    source=new T.Group();target=new T.Group();scene.add(source,target);
    const markerGeo=new T.RingGeometry(.17,.20,32);for(const [anchor,c] of [[source,0xa0e0fa],[target,0xf1a6b0]]){
      const marker=new T.Mesh(markerGeo,new T.MeshBasicMaterial({color:c,side:T.DoubleSide}));marker.rotation.x=-Math.PI/2;marker.position.y=-.53;anchor.add(marker);
    }
    const resize=()=>{const w=$('viewport').clientWidth,h=$('viewport').clientHeight;if(!w||!h)return;renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();render();};
    if(window.ResizeObserver)new ResizeObserver(resize).observe($('viewport'));else window.addEventListener('resize',resize);resize();updateEnvironment();
    if(window.IntersectionObserver)new IntersectionObserver(entries=>{visible=entries[0].isIntersecting;if(visible){lastFrame=0;if(playing)queue();else render();}else{cancelAnimationFrame(raf);raf=0;}},{threshold:0}).observe($('viewport'));
  }
  function render(){if(renderer&&visible){if(reference){reference.quaternion.copy(camera.quaternion);if($('reference').value==='weapon'&&$('scenario').value==='swing')reference.rotateZ(Math.sin((preview?.time||0)*4)*1.1);}renderer.render(scene,camera);const failed=renderer.info.programs?.find(p=>p.diagnostics&&p.diagnostics.runnable===false);if(failed)error('WebGL shader failed: '+(failed.diagnostics.programLog||'see particle diagnostics'));}}
  function removeReference(){if(!reference)return;reference.parent?.remove(reference);reference.geometry.dispose();reference.material.map?.dispose();reference.material.dispose();reference=null;}
  async function updateReference(){
    const generation=++referenceGeneration,mode=$('reference').value;removeReference();render();
    if(mode==='none')return;
    let texture=null;
    try{
      if(mode==='weapon')texture=await new T.TextureLoader().loadAsync(assetBase+'assets/toolsprites/harlyao_longsword.png');
      else{
        const npcApi=window.NpcAvatarPreview;if(!npcApi)throw new Error('NPC portrait preview library unavailable.');
        notice('Loading authored NPC portrait…');
        await npcApi.ensurePortraitCosmetics({assetBase:assetBase+'assets/',configBase:assetBase+'config/'});
        const response=await fetch(assetBase+'config/npcs/hobunji-starter-npc-database.json');
        if(!response.ok)throw new Error('NPC database unavailable.');
        const database=await response.json(),npc=database.npcs?.find(n=>n.id==='garanki_gabu')||database.npcs?.find(n=>n.appearance);
        const profile=npcApi.buildProfileFromNpcExport(npc);if(!profile)throw new Error('NPC portrait profile unavailable.');
        const canvas=document.createElement('canvas');canvas.width=canvas.height=200;
        if(!await npcApi.renderProfileToCanvas(canvas,profile,{forceEyesOpen:true}))throw new Error('NPC portrait render failed.');
        texture=window.HobunjiSpritePngSurface?.makeCanvasTexture?.(T,canvas,'particle-preview-npc')||new T.CanvasTexture(canvas);
      }
      if(generation!==referenceGeneration){texture.dispose();return;}
      texture.encoding=T.sRGBEncoding;
      const material=window.HobunjiSpritePngSurface?.makeMaterial?.(T,texture,'particle-preview-reference',{depthWrite:true})||new T.MeshBasicMaterial({map:texture,transparent:true,alphaTest:.1});
      reference=new T.Mesh(new T.PlaneGeometry(mode==='weapon'?.95:1,mode==='weapon'?.95:1),material);
      reference.position.set(0,mode==='portrait'?.3:0,0);reference.userData.noOutline=true;source.add(reference);notice(mode==='weapon'?'Authored weapon reference loaded.':'Authored NPC portrait loaded (not the full rig).');render();
    }catch(e){texture?.dispose();if(generation===referenceGeneration)error(e);}
  }
  function rebuildPreview(showSample=true){
    if(!renderer)return;
    preview?.dispose();preview=null;accumulator=0;lastFrame=0;updateAnchors(0);
    try{const recipe=previewDef();preview=A.create(recipe,{scene,camera,assetBase,fireTemplate,anchors:{origin:[0,.03,0],source,target}});error('');if(!playing&&showSample){const sample=Math.min(recipe.duration*.35,.45);while(preview.time+STEP<=sample&&!preview.done)advance(STEP);}}
    catch(e){error(e);playing=false;}
    syncTransport();updateReadout(true);render();if(playing)queue();
  }
  function updateReadout(force=false){
    const now=performance.now();if(!force&&now-displayAt<80)return;displayAt=now;
    const t=preview?.time||0,max=Number($('scrub').max)||1;
    $('scrub').value=Math.min(max,t);$('time').textContent=t.toFixed(2)+' / '+max.toFixed(2)+' s';
    $('timeline').querySelectorAll('b').forEach(b=>b.style.left=Math.min(100,t/max*100)+'%');
    const d=A.debugSnapshot(),info=renderer?.info;
    $('diagnostics').textContent='Live / reserved: '+(preview?.liveCount||0)+' / '+(preview?.capacity||0)+' (legacy emitters reserve estimated counts)\nScene draw calls: '+(info?.render.calls||0)+' · triangles: '+(info?.render.triangles||0)+'\nShared geometry sources: ' +d.geometrySources+' · textures: '+d.textures+' · preview sprite budget: '+(preview?.spriteCapacity||0)+(d.lastError?'\n'+d.lastError:'');
  }
  function advance(dt){if(!preview||preview.done)return;updateAnchors(preview.time+dt);preview.update(dt,camera);}
  function scrub(t){
    t=Math.min(Number($('scrub').max),Math.max(0,Math.round(t/STEP)*STEP)); // Stable preview tick boundaries, even on repeated mobile scrubs.
    playing=false;cancelAnimationFrame(raf);raf=0;syncTransport();
    if(!preview||t<preview.time)rebuildPreview(false);
    if(!preview)return;
    // All nonlegacy emitters replay on fixed time steps with the authored seed.
    while(preview.time+STEP<t&&!preview.done)advance(STEP);
    if(t>preview.time&&!preview.done)advance(t-preview.time);
    render();updateReadout(true);
  }
  function queue(){if(!raf&&playing&&visible)raf=requestAnimationFrame(tick);}
  function tick(now){
    raf=0;if(!playing||!visible)return;
    if(!preview){playing=false;syncTransport();return;}
    const delta=lastFrame?Math.min(.1,(now-lastFrame)/1000):STEP;lastFrame=now;accumulator+=delta*Number($('speed').value);
    while(accumulator>=STEP&&!preview.done){advance(STEP);accumulator-=STEP;}
    render();updateReadout();
    if(preview.done){if($('loop').checked){rebuildPreview();}else{playing=false;syncTransport();updateReadout(true);}}
    queue();
  }
  function play(){if(!preview)return;if(playing){playing=false;cancelAnimationFrame(raf);raf=0;}else{if(preview.done)rebuildPreview();playing=true;lastFrame=0;queue();}syncTransport();}
  function addPreset(){
    if(def.layers.length>=A.LIMITS.layers)return;
    const l=A.preset($('presets').value);if(l.type==='beam')$('scenario').value='transfer';if(l.type==='trail'||l.type==='ribbon')$('scenario').value='swing';playing=true;replace({...def,layers:[...def.layers,l]},def.layers.length);
  }
  function move(direction){const next=selected+direction;if(next<0||next>=def.layers.length)return;const layers=def.layers.slice();[layers[next],layers[selected]]=[layers[selected],layers[next]];replace({...def,layers},next);}
  function importJson(raw){
    if(raw?.version===1&&Array.isArray(raw.layers)){replace(raw,0);notice('Composition imported.');return;}
    const records=Array.isArray(raw?.particleEmitters)?raw.particleEmitters:raw?.type?[raw]:null;
    if(!records)throw new Error('Import a compositor definition or furniture JSON containing particleEmitters.');
    const layers=records.filter(r=>r&&r.enabled!==false).map(r=>r.type==='fire'?{...A.preset('fire'),name:r.name||'Canonical campfire',colorA:r.colorA,colorB:r.colorB,size:r.size,offset:[r.position?.x,r.position?.y,r.position?.z]}:A.importedFurniture(r));
    if(!layers.length)throw new Error('No enabled furniture emitters found.');
    replace({version:1,id:'imported-furniture',name:raw.name||'Imported furniture effect',seed:1,layers},0);notice('Furniture emitters imported; fire uses the canonical campfire.');
  }
  function exportJson(){
    const blob=new Blob([JSON.stringify(A.normalize(def),null,2)+'\n'],{type:'application/json'}),url=URL.createObjectURL(blob),a=el('a');a.href=url;a.download=def.id+'.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);notice('Exported '+def.id+'.json');
  }
  function bind(){
    $('repoRecipe').onchange=async()=>{const id=$('repoRecipe').value;if(!id)return;try{const response=await fetch(assetBase+'config/particle-effects/'+id+'.json',{cache:'no-cache'});if(!response.ok)throw new Error('Recipe unavailable: '+id);importJson(await response.json());playing=true;rebuildPreview();}catch(e){error(e);}finally{$('repoRecipe').value='';}};
    const presetOptions=[{value:'rock',label:'Dig · rock / dirt'},{value:'snow',label:'Dig · snow'},{value:'ring',label:'Impact ring'},{value:'beam',label:'Beam between anchors'},{value:'trail',label:'Moving magical trail'},{value:'ribbon',label:'Continuous ribbon'},{value:'png',label:'Custom PNG'},{value:'fire',label:'Canonical campfire'},...A.magicPresets().map(p=>({value:p.id,label:p.alignment+' · '+p.label}))];
    for(const p of presetOptions){const o=el('option',p.label);o.value=p.value;$('presets').append(o);}
    $('new').onclick=()=>{if(confirm('Start a new composition? You can undo this.'))replace({version:1,id:'new-effect',name:'New effect',seed:1,layers:[]},0);};
    $('undo').onclick=()=>undo();$('redo').onclick=()=>undo(true);
    $('save').onclick=()=>{try{localStorage.setItem(KEY,JSON.stringify(def));notice('Draft saved on this device.');}catch(e){error('Draft not saved: '+e.message);}};
    $('export').onclick=exportJson;$('import').onclick=()=>$('file').click();
    $('file').onchange=async()=>{const f=$('file').files[0];$('file').value='';if(!f)return;try{if(f.size>20*1024*1024)throw new Error('JSON too large.');importJson(JSON.parse(await f.text()));error('');}catch(e){error(e);}};
    $('pngFile').onchange=async()=>{const f=$('pngFile').files[0],index=selected,original=def;$('pngFile').value='';if(!f)return;
      if(f.size>A.LIMITS.textureBytes*.72||!(/\.png$/i.test(f.name)||f.type==='image/png')){error('Choose a PNG smaller than about 1 MB.');return;}
      try{
        const header=new DataView(await f.slice(0,24).arrayBuffer()); // Reject malformed or huge decoded textures before allocating GPU images.
        if(header.byteLength!==24||header.getUint32(0)!==0x89504e47||header.getUint32(4)!==0x0d0a1a0a||header.getUint32(12)!==0x49484452||header.getUint32(16)<1||header.getUint32(20)<1||header.getUint32(16)>2048||header.getUint32(20)>2048)throw new Error('Choose a valid PNG up to 2048 × 2048.');
      }catch(e){error(e);return;}
      if(original!==def||index!==selected)return;
      const r=new FileReader();r.onerror=()=>error('PNG read failed.');r.onload=()=>{if(original!==def||index!==selected)return;const data=String(r.result).replace(/^data:[^;]+;/,'data:image/png;');if(!A.normalizeLayer({texture:data}).texture){error('Invalid PNG data.');return;}change(d=>{d.layers[index].texture=data;});};r.readAsDataURL(f);};
    $('effectName').onchange=()=>change(d=>{d.name=$('effectName').value;});$('effectId').onchange=()=>change(d=>{d.id=$('effectId').value;});$('seed').onchange=()=>change(d=>{d.seed=Number($('seed').value);});
    $('randomSeed').onclick=()=>change(d=>{d.seed=Math.floor(Math.random()*4294967296);});
    $('add').onclick=addPreset;$('duplicate').onclick=()=>{if(def.layers.length<A.LIMITS.layers){const layers=def.layers.slice();layers.splice(selected+1,0,{...clone(layers[selected]),name:layers[selected].name+' copy'});replace({...def,layers},selected+1);}};
    $('remove').onclick=()=>{const layers=def.layers.slice();layers.splice(selected,1);replace({...def,layers},selected);};
    $('up').onclick=()=>move(-1);$('down').onclick=()=>move(1);$('solo').onclick=()=>{solo=!solo;syncTransport();drawTimeline();rebuildPreview();};
    $('play').onclick=play;$('restart').onclick=()=>{playing=true;rebuildPreview(false);playing=!!preview;syncTransport();queue();};$('step').onclick=()=>scrub((preview?.time||0)+STEP);
    $('scrub').oninput=()=>scrub(Number($('scrub').value));$('environment').onchange=updateEnvironment;$('scenario').onchange=()=>rebuildPreview();$('reference').onchange=updateReference;
    window.addEventListener('error',e=>error(e.message||'Preview error'));window.addEventListener('unhandledrejection',e=>error(e.reason||'Preview promise failed'));
    window.addEventListener('pagehide',()=>{cancelAnimationFrame(raf);preview?.dispose();referenceGeneration++;removeReference();renderer?.dispose();});
  }
  try{initScene();bind();refresh();window.ParticleCompositorEditor=Object.freeze({debugSnapshot:()=>({playing,live:preview?.liveCount||0,time:preview?.time||0,magicPresets:A.magicPresets().length,recipe:previewDef().id,error:$('error').textContent})});}catch(e){error(e);}
  window.AuthoredFurniture?.load?.('campfire')?.then(data=>{
    fireTemplate=data?.particleEmitters?.find(e=>e.type==='fire'&&e.enabled!==false)||null;
    if(!fireTemplate){notice('Campfire source unavailable; other emitters still work.');return;}
    if(def.layers.some(l=>l.type==='fire'))rebuildPreview();
  }).catch(e=>error(e));
})();
