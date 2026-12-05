// Isolated authoring workspace; uses the same ParticleCompositor as gameplay.
(function particleEditor(){
  'use strict';
  const $=id=>document.getElementById(id),A=window.ParticleCompositor,T=window.THREE; // Shared runtime, DOM and Three.js handles.
  const notice=m=>{$('notice').textContent=m;},error=e=>{$('error').textContent=e?String(e.message||e):'';};
  if(!A||!T){error('Particle runtime or Three.js failed to load. Reload the page.');return;}
  const KEY='hobunji.particleCompositor.draft.v1',STEP=1/60; // Local draft and fixed preview simulation step.
  const assetBase=new URL('./',document.baseURI).href,history=[],future=[]; // Bounded undo/redo snapshots.
  let def,selected=0,solo=false,fireTemplate=null,preview=null,playing=true,visible=true,lastFrame=0,accumulator=0,raf=0,displayAt=0;
  let renderer,scene,camera,controls,ground,grid,ambient,sun,hemi,source,target,lighting; // Scene-local gameplay color/tint parity.
  let liveMode=false;const liveAmounts=Object.fromEntries(window.StatusVfx.channels.map(id=>[id,0])); // Independent preview-only family totals; never exported into an authored draft.
  let liveOutlines=window.StatusVfx.normalizeOutlines(null),outlineEdited=false;const outlineControls=new Map(); // Preview values and exportable shared gameplay settings.
  const liveControls=new Map(); // Retained inputs and readouts, no rebuild while dragging sliders.
  let reference=null,npcReference=null,referenceGeneration=0,referenceLoading=false; // Generation guards asynchronous shared avatar builds.
  const anatomyIds=window.ParticleAnatomy.IDS,anchorIds=['origin','source','target',...anatomyIds];
  const markerNodes=new Map(),statusEntries=new Map();let markers=null,markerGeometry=null,markerMaterial=null,markerSelectedMaterial=null,markerScratch=null,pointerStart=null; // Optional authored preview asset, independent of the particle simulation. // One isolated preview scene and its movable anchors.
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
  function replace(next,index=selected){leaveLive();record();def=A.normalize(next);selected=Math.max(0,Math.min(index,def.layers.length-1));refresh();}
  function change(fn,redraw=true){
    leaveLive();record();fn(def);def=A.normalize(def);if(redraw)refresh();else{drawTimeline();syncTransport();rebuildPreview();}
  }
  function undo(redo=false){
    const from=redo?future:history,to=redo?history:future;if(!from.length)return;
    leaveLive();to.push(clone(def));def=from.pop();selected=Math.max(0,Math.min(selected,def.layers.length-1));refresh();
  }
  function field(container,label,kind,value,opts,onChange){
    const wrap=el('label',label);if(opts.wide)wrap.classList.add('wide');let input;
    if(kind==='select'){input=el('select');for(const item of opts.options){const o=el('option',typeof item==='string'?item:item.label);o.value=typeof item==='string'?item:item.value;input.append(o);}}
    else{input=el('input');input.type=kind;if(opts.min!==undefined)input.min=opts.min;if(opts.max!==undefined)input.max=opts.max;if(opts.step!==undefined)input.step=opts.step;}
    input.value=value;input.addEventListener('change',()=>onChange(kind==='number'?Number(input.value):input.value));wrap.append(input);container.append(wrap);return input;
  }
  function makeSection(parent,title,open=true){const d=el('details');d.open=open;d.append(el('summary',title));const f=el('div',undefined,'fields');d.append(f);parent.append(d);return f;}
  function property(f,label,key,kind='number',opts={}){
    const l=def.layers[selected];return field(f,label,kind,l[key],opts,value=>change(d=>{const layer=d.layers[selected];if(key==='motion'&&value==='scattershot'&&layer.motion!=='scattershot'){Object.assign(layer,{orientation:'velocity',speed:Math.max(2.5,layer.speed),life:.3,lifeRandom:.12,drag:5,speedCurve:[1,.65,.22,.05,0],opacityCurve:[1,1,.85,.35,0],sizeCurve:[1,1,.85,.6,0]});}if(key==='motion'&&value==='pulse-rays'&&layer.motion!=='pulse-rays'){Object.assign(layer,{orientation:'velocity',radius:.14,life:.65,lifeRandom:0,stretch:2.1,sizeCurve:[.4,1,.65,1,0],opacityCurve:[0,1,.85,.65,0]});}layer[key]=value;},['motion','magicId','space','distribution','orientation'].includes(key)));
  }
  function numbers(f,spec){for(const [label,key,min,max,step] of spec)property(f,label,key,'number',{min,max,step});}
  function select(f,label,key,options){property(f,label,key,'select',{options});}
  function vector(f,label,key){const l=def.layers[selected];for(let i=0;i<3;i++)field(f,label+' '+['X','Y','Z'][i],'number',l[key][i],{min:key==='rotation'?-180:-30,max:key==='rotation'?180:30,step:.05},v=>change(d=>{d.layers[selected][key][i]=v;},false));}
  function curveEditor(parent,label,key,max){
    const values=def.layers[selected][key],group=el('div',undefined,'wide');group.append(el('h3',label));const fields=el('div',undefined,'curves');group.append(fields);
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 200 50');svg.classList.add('curve-preview');
    const path=document.createElementNS(svg.namespaceURI,'polyline');path.setAttribute('stroke','#a9b4ff');path.setAttribute('stroke-width','2');path.setAttribute('fill','none');svg.append(path);group.append(svg);parent.append(group);
    const draw=()=>path.setAttribute('points',def.layers[selected][key].map((v,i)=>`${4+i*48},${46-v/max*42}`).join(' '));
    for(let i=0;i<5;i++)field(fields,i*25+'%','number',values[i],{min:0,max,step:.05},v=>{change(d=>{d.layers[selected][key][i]=v;},false);draw();});
    draw();
  }
  function renderFields(){
    const host=$('fields');host.replaceChildren();const l=def.layers[selected];if(!l){host.append(el('p','Add a preset to start.','muted'));return;}const rays=l.motion==='pulse-rays',scatter=l.motion==='scattershot',radial=scatter||rays;
    const basic=makeSection(host,'Emitter',true);property(basic,'Name','name','text',{wide:true}).addEventListener('change',renderLayers);
    basic.append(el('small',l.type==='fire'?'Canonical campfire · color and scale only':l.type==='furniture'?'Imported furniture renderer · uses original emitter behavior':l.type+' particles','wide muted'));
    numbers(basic,[['Start (s)','start',0,30,.05],['Emit duration (s)','duration',0,30,.05]]);
    if(l.type!=='fire'){
      const emission=makeSection(host,'Emission',true);
      if(l.type!=='furniture')numbers(emission,[['Burst','burst',0,256,1]]);
      numbers(emission,[...(!radial?[['Rate / s','rate',0,120,1]]:[]),['Lifetime (s)','life',.05,8,.05]]);
      if(l.type!=='furniture'){numbers(emission,[['Lifetime variation','lifeRandom',0,.95,.05]]);if(!radial)select(emission,'Distribution','distribution',['point','ring','ring-edge','sphere','box','cone','surface']);}
      if(!scatter)numbers(emission,[['Radius (tiles)','radius',0,5,.05]]);
    }
    const appearance=makeSection(host,'Appearance',true);const occlusion=el('label',undefined,'check wide'),oc=el('input');oc.type='checkbox';oc.checked=l.occludesActor;oc.onchange=()=>change(d=>{d.layers[selected].occludesActor=oc.checked;},false);occlusion.append(oc,document.createTextNode('Occluding particle core (normal blend)'));appearance.append(occlusion);
    if(['magic','png','ring','trail','beam'].includes(l.type)){const label=el('label',undefined,'check wide'),input=el('input');input.type='checkbox';input.checked=l.outline2D;input.onchange=()=>change(d=>{d.layers[selected].outline2D=input.checked;},false);label.append(input,document.createTextNode('Optional black particle outline'));appearance.append(label);numbers(appearance,[['Outline thickness (texture px)','outlineThickness',1,8,1]]);}
    if(l.type==='geometry')select(appearance,'Geometry','shape',['tetrahedron','box','octahedron']);
    if(l.type==='magic'||l.type==='ring')select(appearance,'Authored magical form','magicId',A.magicPresets().map(p=>({value:p.id,label:p.label})));
    property(appearance,'Start color','colorA','color');property(appearance,'End color','colorB','color');
    numbers(appearance,[['Size (tiles)','size',.005,5,.01]]);
    if(l.type!=='fire'&&l.type!=='furniture'){
      numbers(appearance,[['Size variation','sizeRandom',0,.95,.05],['Opacity','opacity',0,1,.05],['Glow','glow',0,3,.05],['Stretch','stretch',.1,20,.1]]);
      select(appearance,'Blend','blend',['normal','additive']);
      if(l.type!=='geometry')select(appearance,'Plane alignment','facing',['camera','ground','free']);
      if(!['beam','ribbon'].includes(l.type)){select(appearance,'Orientation','orientation',[...(!radial?[{value:'spin',label:'Spin'}]:[]),{value:'fixed',label:'Fixed (no spin)'},{value:'velocity',label:'Face movement'}]);numbers(appearance,[['Direction offset (°)','orientationOffset',-180,180,1]]);if(l.orientation==='velocity')appearance.append(el('small','Texture top (+Y) points along motion; adjust offset for sideways artwork.','wide muted'));}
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
    const labelFor=id=>id.replace(/([a-z])([A-Z])/g,'$1 $2');
    const choices=anchorIds.map(id=>({value:id,label:labelFor(id)}));
    field(anchor,'Primary anchor','select',l.anchor,{options:choices,wide:true},v=>change(d=>{d.layers[selected].anchor=v;d.layers[selected].anchors=[];}));
    const multi=el('div',undefined,'wide');multi.append(el('small','Additional anchors (up to six total; one emitter per joint)'));
    const picked=new Set(l.anchors.length?l.anchors:[l.anchor]);
    for(const id of anatomyIds.filter(x=>x!=='surface')){const row=el('label',undefined,'check'),check=el('input');check.type='checkbox';check.checked=picked.has(id);check.disabled=!check.checked&&picked.size>=6;row.append(check,document.createTextNode(labelFor(id)));check.onchange=()=>change(d=>{const s=new Set(d.layers[selected].anchors.length?d.layers[selected].anchors:[d.layers[selected].anchor]);if(check.checked)s.add(id);else s.delete(id);d.layers[selected].anchors=[...s].slice(0,6);if(s.size)d.layers[selected].anchor=[...s][0];});multi.append(row);}
    const disclosure=el('details',undefined,'wide');disclosure.append(el('summary','Multiple anatomical anchors'),multi);anchor.append(disclosure);
    if(l.type==='beam'||l.space==='targeted')field(anchor,'Destination anchor','select',l.targetAnchor,{options:choices,wide:true},v=>change(d=>{d.layers[selected].targetAnchor=v;}));
    for(const [key,label] of [['inheritRotation','Inherit anchor rotation'],['inheritScale','Inherit anchor scale'],['inheritVelocity','Inherit anchor velocity']]){if(radial&&key==='inheritVelocity')continue;const row=el('label',undefined,'check wide'),input=el('input');input.type='checkbox';input.checked=l[key];input.onchange=()=>change(d=>{d.layers[selected][key]=input.checked;},false);row.append(input,document.createTextNode(label));anchor.append(row);}
    if(!radial&&l.type!=='fire'&&l.type!=='furniture')select(anchor,'Simulation space','space',['released','attached','targeted']);
    vector(anchor,'Offset','offset');vector(anchor,'Rotation °','rotation');
    if(l.type!=='fire'){
      const motion=makeSection(host,'Motion',radial);if(!rays)numbers(motion,[['Speed','speed',0,20,.05],...(!radial?[['Spread (rad)','spread',0,3.14,.05],['Gravity','gravity',-20,20,.1]]:[])]);
      if(l.type!=='furniture'){if(!rays)numbers(motion,[['Drag','drag',0,12,.1],...(!radial?[...(l.orientation==='spin'?[['Spin (rad/s)','spin',-30,30,.1]]:[]),['Bounce','bounce',0,1,.05]]:[])]);select(motion,'Motion','motion',['linear','swirl','converge','authored','dig',...(['magic','png','geometry','ring','trail'].includes(l.type)?['scattershot']:[]),...(['magic','png'].includes(l.type)?['pulse-rays']:[])]);if(scatter)motion.append(el('small','Scattershot: one radial impulse per cycle, no tumbling or falling. Duration controls the pause between bursts.','wide muted'));if(rays)motion.append(el('small','Pulse rays stay at a fixed radius on the live anchor. Size and opacity curves control the pulse.','wide muted'));if(!radial)numbers(motion,[['Motion strength','motionStrength',0,5,.05]]);if(l.motion==='dig')numbers(motion,[['Horizontal min','horizontalMin',0,20,.05],['Horizontal max','horizontalMax',0,20,.05],['Vertical min','verticalMin',-20,20,.05],['Vertical max','verticalMax',-20,20,.05]]);}
    }
    if(l.type!=='fire'&&l.type!=='furniture'){
      const curves=makeSection(host,'Lifetime curves',false);curveEditor(curves,'Size multiplier','sizeCurve',4);curveEditor(curves,'Opacity multiplier','opacityCurve',1);curveEditor(curves,'Glow multiplier','glowCurve',4);if(!rays)curveEditor(curves,'Speed multiplier','speedCurve',4);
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
    const host=$('timeline'),duration=previewDef().duration;host.replaceChildren(el('h3',liveMode?'Live gameplay status':'Effect timeline'));
    if(liveMode){host.append(el('small','Continuous runtime playback. Change the family amounts in the status panel to combine effects; pause to inspect.','muted'));return;}
    def.layers.forEach(l=>{
      const row=el('div',undefined,'track'),bar=el('div',undefined,'trackbar'),mark=el('i'),head=el('b');
      row.append(el('span',l.name));bar.append(mark,head);mark.style.left=Math.min(100,l.start/duration*100)+'%';mark.style.width=Math.max(0,Math.min(100-l.start/duration*100,(l.duration+l.life*(1+l.lifeRandom))/duration*100))+'%';mark.style.opacity=l.enabled?'1':'.25';row.append(bar);host.append(row);
    });
  }
  function syncTransport(){
    $('undo').disabled=!history.length;$('redo').disabled=!future.length;$('solo').setAttribute('aria-pressed',String(solo));
    $('play').textContent=playing?'Pause':'Play';$('scrub').max=previewDef().duration;
    $('scrub').disabled=liveMode;$('step').disabled=liveMode;$('loop').disabled=liveMode;
  }
  function refresh(){
    $('effectName').value=def.name;$('effectId').value=def.id;$('seed').value=def.seed;
    renderLayers();renderFields();renderSurfaces();drawTimeline();syncTransport();rebuildPreview();
  }
  function updateAnchors(t,dt=STEP){
    const s=$('scenario').value;
    source.position.set(s==='impact'?0:s==='motion'?Math.sin(t*3)*1.1:s==='swing'?Math.sin(t*4)*.95:-.8,s==='swing'?.65+.4*Math.cos(t*4):.55,s==='swing'?Math.cos(t*4)*.4:0);
    target.position.set(s==='transfer'?.8:0,.55,s==='transfer'?-.15:0);
    if(npcReference){npcReference.root.position.set(0,-source.position.y,0);npcReference.update(dt,s==='motion'?Math.abs(Math.cos(t*3)*3.3):0,t);}
  }
  function updateEnvironment(){
    if(!renderer)return;
    const e=$('environment').value;
    const colors={grass:[0x334739,0x283a30,0x17252b],snow:[0xb2c4d3,0x7d98a9,0x51697f],stone:[0x5c5b62,0x444c59,0x202733],dark:[0x25232e,0x393146,0x090910]};
    const c=colors[e]||colors.grass;ground.material.color.setHex(c[0]);scene.background.setHex(c[2]);grid.visible=e!=='dark';
    // Same light update as game.js for lit limb/particle meshes; the sprite
    // and ground albedo are unlit, so the shared weather tint supplies their lighting.
    lighting.setEnvironment(e);
    const {r,g,b,a}=lighting.debugSnapshot().tint,brightnessMul=1-a*.7;
    ambient.intensity=.3+brightnessMul*.7;ambient.color.setRGB(r/255*.6+.4,g/255*.6+.4,b/255*.6+.4);
    sun.intensity=brightnessMul*1.2;sun.color.setRGB(r/255*.5+.5,g/255*.5+.5,b/255*.4+.6);
    render();updateReadout(true);
  }
  function initScene(){
    renderer=new T.WebGLRenderer({antialias:true,alpha:false});renderer.setPixelRatio(Math.min(devicePixelRatio||1,1.5));lighting=window.ParticlePreviewLighting.create(T,renderer);
    $('viewport').append(renderer.domElement);scene=new T.Scene();scene.background=new T.Color(0x17252b);
    camera=new T.PerspectiveCamera(42,1,.03,40);camera.position.set(2.8,2.1,3.8);
    controls=T.OrbitControls?new T.OrbitControls(camera,renderer.domElement):null;
    if(controls){controls.target.set(0,.4,0);controls.update();controls.addEventListener('change',render);}else camera.lookAt(0,.4,0);
    ambient=new T.AmbientLight(0xffeedd,.7);sun=new T.DirectionalLight(0xfff5e0,1.1);sun.position.set(8,16,-6);hemi=new T.HemisphereLight(0x88ccff,0x3a5a30,.5);scene.add(ambient,sun,hemi); // Same outdoor light colors and intensities as game.js.
    ground=new T.Mesh(new T.PlaneGeometry(16,16),new T.MeshBasicMaterial({color:0x334739}));ground.rotation.x=-Math.PI/2;ground.position.y=-.015;scene.add(ground);
    grid=new T.GridHelper(12,24,0x60757b,0x3e5057);grid.position.y=-.007;scene.add(grid);
    source=new T.Group();target=new T.Group();scene.add(source,target);
    markers=new T.Group();markers.name='anatomical_anchor_overlay';scene.add(markers);markerScratch=new T.Vector3();markerGeometry=new T.SphereGeometry(.026,10,8);markerMaterial=new T.MeshBasicMaterial({color:0x76d4ff,depthTest:false,depthWrite:false});markerSelectedMaterial=new T.MeshBasicMaterial({color:0xffbf69,depthTest:false,depthWrite:false});
    const ray=new T.Raycaster(),mouse=new T.Vector2();
    renderer.domElement.addEventListener('pointerdown',e=>{pointerStart={x:e.clientX,y:e.clientY};});
    renderer.domElement.addEventListener('pointerup',e=>{if(liveMode||!pointerStart||Math.hypot(e.clientX-pointerStart.x,e.clientY-pointerStart.y)>7||!$('showAnchors').checked||!def.layers[selected])return;const rect=renderer.domElement.getBoundingClientRect();mouse.set((e.clientX-rect.left)/rect.width*2-1,-((e.clientY-rect.top)/rect.height)*2+1);ray.setFromCamera(mouse,camera);const hit=ray.intersectObjects([...markerNodes.values()].filter(n=>n.visible),false)[0];if(hit){const id=hit.object.userData.anchorId;change(d=>{d.layers[selected].anchor=id;d.layers[selected].anchors=[];});$('anchorHint').textContent='Assigned '+id;$('anchorHint').hidden=false;}});
    const markerGeo=new T.RingGeometry(.17,.20,32);for(const [anchor,c] of [[source,0xa0e0fa],[target,0xf1a6b0]]){
      const marker=new T.Mesh(markerGeo,new T.MeshBasicMaterial({color:c,side:T.DoubleSide}));marker.rotation.x=-Math.PI/2;marker.position.y=-.53;anchor.add(marker);
    }
    const resize=()=>{const w=$('viewport').clientWidth,h=$('viewport').clientHeight;if(!w||!h)return;renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();render();};
    if(window.ResizeObserver)new ResizeObserver(resize).observe($('viewport'));else window.addEventListener('resize',resize);resize();updateEnvironment();
    if(window.IntersectionObserver)new IntersectionObserver(entries=>{visible=entries[0].isIntersecting;if(visible){lastFrame=0;if(playing)queue();else render();}else{cancelAnimationFrame(raf);raf=0;}},{threshold:0}).observe($('viewport'));
  }
  function updateMarkers(){if(!markers)return;markers.visible=$('showAnchors').checked&&!!npcReference;if(!markers.visible)return;const layer=def.layers[selected],active=new Set(liveMode?[]:(layer?.anchors?.length?layer.anchors:[layer?.anchor]));for(const id of anatomyIds){if(id==='surface')continue;let node=markerNodes.get(id);if(!node){node=new T.Mesh(markerGeometry,markerMaterial);node.userData.anchorId=id;node.renderOrder=1000;markerNodes.set(id,node);markers.add(node);}node.visible=!!npcReference.anatomy.resolve(id,markerScratch);if(node.visible){node.position.copy(markerScratch);node.material=active.has(id)?markerSelectedMaterial:markerMaterial;}}}
  function render(){if(renderer&&visible){updateMarkers();if(reference){reference.quaternion.copy(camera.quaternion);if($('reference').value==='weapon'&&$('scenario').value==='swing')reference.rotateZ(Math.sin((preview?.time||0)*4)*1.1);}lighting.render(scene,camera);const failed=renderer.info.programs?.find(p=>p.diagnostics&&p.diagnostics.runnable===false);if(failed)error('WebGL shader failed: '+(failed.diagnostics.programLog||'see particle diagnostics'));}}
  function removeReference(){if(liveMode){preview?.dispose();preview=null;}surfaceGeneration++;surfaceRoot=null;surfaceSignature='';if(npcReference){window.ActorSurfaceEffects.clear(npcReference.root);npcReference.dispose();npcReference=null;}if(reference){reference.parent?.remove(reference);reference.geometry.dispose();reference.material.map?.dispose();reference.material.dispose();reference=null;}}
  async function populateNpcs(){const records=await window.ParticleNpcPreview.catalogue();const picker=$('npcPicker');if(picker.options.length>1)return records;picker.replaceChildren();for(const n of records){const option=el('option',n.name+' · '+n.appearance.speciesId);option.value=n.id;picker.append(option);}picker.value=records.find(n=>n.id==='garanki_gabu')?.id||records[0]?.id||'';picker.disabled=false;return records;}
  async function updateReference(){
    const generation=++referenceGeneration,mode=$('reference').value;removeReference();referenceLoading=mode==='npc';$('npcPicker').disabled=mode!=='npc';render();
    if(mode==='none'){rebuildPreview();return;}
    let texture=null,built=null;
    try{
      if(mode==='npc'){
        notice('Loading the shared full NPC rig…');const records=await populateNpcs();
        if(generation!==referenceGeneration)return;
        const npc=records.find(n=>n.id===$('npcPicker').value)||records[0];if(!npc)throw new Error('No authored humanoid NPC found.');
        // Isolated staging root prevents an incomplete NPC from flashing in the live preview.
        const staging=new T.Group();built=await window.ParticleNpcPreview.build(npc,staging);
        if(generation!==referenceGeneration){built.dispose();return;}
        source.add(built.root);npcReference=built;referenceLoading=false;$('npcPicker').disabled=false;
        $('showAnchors').checked=!liveMode;notice(npc.name+' · shared portrait, hands, feet and garment rig ready.');playing=true;rebuildPreview();return;
      }
      texture=await new T.TextureLoader().loadAsync(assetBase+'assets/toolsprites/harlyao_longsword.png');
      if(generation!==referenceGeneration){texture.dispose();return;}
      texture.encoding=T.sRGBEncoding;
      const material=window.HobunjiSpritePngSurface?.makeMaterial?.(T,texture,'particle-preview-reference',{depthWrite:true})||new T.MeshBasicMaterial({map:texture,transparent:true,alphaTest:.1});
      reference=new T.Mesh(new T.PlaneGeometry(.95,.95),material);
      reference.userData.noOutline=true;source.add(reference);notice('Authored weapon reference loaded.');rebuildPreview();
    }catch(e){texture?.dispose();built?.dispose();if(generation===referenceGeneration){referenceLoading=false;error(e);notice('Full reference unavailable; existing particle preview remains usable.');}}
  }
  let surfaceSignature='',surfaceRoot=null,buildup=99,surfaceGeneration=0; // Only rebuild when authored data or actor changes.
  function applySurfaces(){
    if(liveMode||!npcReference)return;const signature=JSON.stringify(def.surfaces||[]);
    if(surfaceSignature===signature&&surfaceRoot===npcReference.root)return;
    surfaceSignature=signature;surfaceRoot=npcReference.root;const generation=++surfaceGeneration;
    window.ActorSurfaceEffects.apply(surfaceRoot,npcReference.anatomy,def.surfaces||[],assetBase,buildup).then(()=>{if(generation===surfaceGeneration)render();}).catch(e=>{if(generation===surfaceGeneration){surfaceSignature='';error(e);}});
  }
  function setBuildup(v,draw=true){buildup=v;if(npcReference&&!liveMode)window.ActorSurfaceEffects.setBuildup(npcReference.root,v);if($('inkAmount'))$('inkAmount').textContent=v.toFixed(1);if($('inkSlider'))$('inkSlider').value=v;if(draw)render();}
  function renderSurfaces(){
    const host=$('surfaces'),S=window.ActorSurfaceEffects;host.replaceChildren();
    field(host,'Effect playback','select',def.effectMode,{options:[{value:'cycle',label:'Cycling / persistent'},{value:'instant',label:'Instantaneous / triggered'}]},v=>{change(d=>{d.effectMode=v;});$('loop').checked=v==='cycle';});
    const label=el('label','Surface preview'),toggle=el('input');toggle.type='checkbox';toggle.checked=buildup>0;toggle.onchange=()=>setBuildup(toggle.checked?99:0);label.append(toggle);host.append(label);
    host.append(el('small','Static mask: black pixels reveal the treatment, transparent pixels remain unchanged. No animated texture atlas.'));
    host.append(button('+ Add surface mask',()=>{if((def.surfaces||[]).length>=8)return;change(d=>{d.surfaces=[...(d.surfaces||[]),S.normalize({})];});if(!npcReference&&!referenceLoading){$('reference').value='npc';updateReference();}}));
    (def.surfaces||[]).forEach((r,index)=>{
      const section=makeSection(host,r.name||'Surface '+(index+1),true),set=(key,v)=>change(d=>{d.surfaces[index][key]=v;});
      const f=(name,key,type,opts={})=>field(section,name,type,r[key],opts,v=>set(key,v));
      const check=(label,value,fn)=>{const row=el('label',undefined,'check wide'),i=el('input');i.type='checkbox';i.checked=value;i.onchange=()=>fn(i.checked);row.append(i,document.createTextNode(label));section.append(row);};
      f('Name','name','text',{wide:true});f('Treatment','mode','select',{options:['reveal','frost','burn']});check('Enabled',r.enabled,v=>set('enabled',v));
      for(const region of S.REGIONS)check(region,r.regions.includes(region),v=>{const regions=new Set(r.regions);v?regions.add(region):regions.delete(region);set('regions',[...regions]);});
      f('Generated fallback','shape','select',{options:['strips','blotches','patches']});f('Seed','seed','number',{min:0,max:4294967295});
      if(r.shape==='blotches')f('Coverage','coverage','number',{min:0,max:1,step:.05});
      if(r.shape==='patches'){
        section.append(button('+ Place soft patch',()=>set('patches',[...r.patches,{x:.5,y:.6,rx:.12,ry:.12}].slice(0,12))));
        r.patches.forEach((patch,i)=>{const g=makeSection(section,'Patch '+(i+1),false);for(const key of ['x','y','rx','ry'])field(g,key,'number',patch[key],{min:key.startsWith('r')?.01:0,max:1,step:.01},v=>change(d=>{d.surfaces[index].patches[i][key]=v;}));g.append(button('Remove patch',()=>set('patches',r.patches.filter((_,j)=>j!==i))));});
      }
      if(r.shape==='strips'){
        section.append(button('+ Place custom strip',()=>set('strips',[...r.strips,{x:.5,y:.5,length:.24,width:.012,angle:-35}].slice(0,16))));
        r.strips.forEach((strip,i)=>{const g=makeSection(section,'Strip '+(i+1),false);for(const [key,min,max,step] of [['x',0,1,.01],['y',0,1,.01],['length',.02,1,.01],['width',.002,.15,.002],['angle',-180,180,1]])field(g,key,'number',strip[key],{min,max,step},v=>change(d=>{d.surfaces[index].strips[i][key]=v;}));g.append(button('Remove strip',()=>set('strips',r.strips.filter((_,j)=>j!==i))));});
      }
      function pngInput(key,label,drawMask){
        f(label+' path',key,'text',{wide:true});const picker=el('input');picker.type='file';picker.accept='image/png,.png';
        picker.onchange=async()=>{const file=picker.files[0];if(!file)return;try{if(file.size>1000000)throw Error('PNG must be below 1 MB.');const header=new DataView(await file.slice(0,24).arrayBuffer());if(header.byteLength!==24||header.getUint32(0)!==0x89504e47||header.getUint32(4)!==0x0d0a1a0a||header.getUint32(16)>2048||header.getUint32(20)>2048)throw Error('Choose a valid PNG up to 2048 × 2048.');const reader=new FileReader();reader.onload=()=>{if(def.surfaces[index]===r)set(key,String(reader.result).replace(/^data:[^;]+;/,'data:image/png;'));};reader.readAsDataURL(file);}catch(e){error(e);}};
        section.append(picker,button('Clear '+label,()=>set(key,'')));
        if(drawMask){
          const canvas=el('canvas');canvas.width=canvas.height=256;canvas.style.cssText='width:100%;max-width:256px;background:repeating-conic-gradient(#bbb 0% 25%,#eee 0% 50%) 50% / 16px 16px;touch-action:none;grid-column:1/-1';
          const ctx=canvas.getContext('2d');let down=false,eraser=false,brush=5,last=null;
          if(r[key]){const im=new Image();im.onload=()=>{if(!down){ctx.drawImage(im,0,0,256,256);}};im.src=r[key].startsWith('data:')?r[key]:assetBase+r[key];}
          const width=el('input');width.type='range';width.min=1;width.max=40;width.value=5;width.oninput=()=>brush=Number(width.value);
          const erase=button('Draw / erase',()=>{eraser=!eraser;erase.textContent=eraser?'Erasing':'Drawing';});section.append(canvas,width,erase,button('Save painted '+label,()=>set(key,canvas.toDataURL('image/png'))),button('Clear canvas',()=>ctx.clearRect(0,0,256,256)));
          function point(e){const b=canvas.getBoundingClientRect();return [(e.clientX-b.left)*256/b.width,(e.clientY-b.top)*256/b.height];}
          function stroke(e){const p=point(e);ctx.globalCompositeOperation=eraser?'destination-out':'source-over';ctx.lineWidth=brush;ctx.lineCap='round';ctx.lineJoin='round';ctx.strokeStyle='#000';ctx.beginPath();ctx.moveTo(...(last||[p[0]-.1,p[1]]));ctx.lineTo(...p);ctx.stroke();last=p;}
          canvas.onpointerdown=e=>{down=true;last=null;canvas.setPointerCapture(e.pointerId);stroke(e);};canvas.onpointermove=e=>{if(down)stroke(e);};canvas.onpointerup=canvas.onpointercancel=()=>{down=false;last=null;};
        }else if(r[key]){const img=el('img');img.alt=label;img.style.cssText='max-width:100%;max-height:80px;object-fit:contain';img.src=r[key].startsWith('data:')?r[key]:assetBase+r[key];section.append(img);}
      }
      pngInput('maskB','Static mask',true);
      if(r.mode==='reveal'){pngInput('overlay','Reveal texture PNG',false);section.append(button('Use Kanthic dark oil',()=>set('overlay','assets/textures/dark_oil.png.png')));f('Fallback fill','color','color');f('Outline ink','ink','color');f('Outline width','outline','number',{min:0,max:5,step:1});f('Opacity','opacity','number',{min:0,max:1,step:.05});f('Brightness','brightness','number',{min:0,max:2,step:.05});}
      section.append(button('Remove surface',()=>change(d=>{d.surfaces.splice(index,1);})));
    });
    applySurfaces();
  }
  function leaveLive(){
    if(!liveMode)return;preview?.dispose();preview=null;liveMode=false;$('liveStatus').checked=false;
    $('liveStatusControls').hidden=true;$('authorInspector').hidden=false;surfaceSignature='';surfaceRoot=null;drawTimeline();syncTransport();
  }
  async function enterLive(){
    if(liveMode)return;liveMode=true;$('liveStatus').checked=true;$('liveStatusControls').hidden=false;$('authorInspector').hidden=true;
    preview?.dispose();preview=null;surfaceGeneration++;surfaceSignature='';surfaceRoot=null;
    if(npcReference)window.ActorSurfaceEffects.clear(npcReference.root);
    $('showAnchors').checked=false;$('statusRecipe').value='';$('statusMetaphor').textContent='';playing=true;drawTimeline();syncTransport();
    if(!npcReference){$('reference').value='npc';if(!referenceLoading)await updateReference();}
    else rebuildPreview(false);
  }
  function syncLiveAmounts(){
    preview?.setTotals?.(liveAmounts);
    if(liveMode&&!playing&&preview){playing=true;lastFrame=0;syncTransport();queue();}
  }
  function bindLive(){
    const names={sharp:'Sharp · whole-body cuts and blood droplets',blunt:'Blunt · irregular spine displacement',tothal:'Tothal · full frost overlay',hronal:'Hronal · full burn overlay',kanthic:'Kanthic · plasm',ohthic:'Ohthic · whole-body spectral cuts',enhancedHronal:'Hronal · extremity fire',enhancedTothal:'Tothal · wind trails',enhancedKanthic:'Kanthic · oil and drips',enhancedOhthic:'Ohthic · extremity glow'}; // UI labels for runtime channel IDs.
    const host=$('liveStatusControls');
    for(const [group,ids] of [['Afflicted resource families',window.StatusVfx.channels.filter(id=>!id.startsWith('enhanced'))],['Enhanced resource families',window.StatusVfx.channels.filter(id=>id.startsWith('enhanced'))]]){
      const section=makeSection(host,group,true);
      for(const id of ids){const label=el('label',undefined,'wide'),caption=el('span',names[id]+' · 0 pts'),input=el('input');input.type='range';input.id='live-'+id;input.min=0;input.max=120;input.step=1;input.value=0;input.setAttribute('aria-label',names[id]);
        input.oninput=()=>{liveAmounts[id]=Number(input.value);caption.textContent=names[id]+' · '+input.value+' pts';syncLiveAmounts();};
        label.append(caption,input);section.append(label);liveControls.set(id,{input,caption});
      }
    }
    const outlineSection=makeSection(host,'Negative surface outline thickness',true);
    for(const id of window.StatusVfx.negativeSurfaces){const label=el('label',undefined,'wide'),caption=el('span',names[id]+' · '+liveOutlines[id]),input=el('input');input.id='outline-'+id;input.type='range';input.min=0;input.max=5;input.step=1;input.value=liveOutlines[id];input.setAttribute('aria-label',names[id]+' outline thickness');input.oninput=()=>{outlineEdited=true;liveOutlines[id]=Number(input.value);caption.textContent=names[id]+' · '+input.value;preview?.setOutlines?.(liveOutlines);if(liveMode&&!playing&&preview){playing=true;lastFrame=0;syncTransport();queue();}};label.append(caption,input);outlineSection.append(label);outlineControls.set(id,{input,caption});}
    outlineSection.append(el('small','0 disables outlines; 1–5 use the same heavy ink scale as verdigris. Frost and burns have no borders. Export the settings to replace config/particle-effects/status-visuals.json in the game repository.','wide'));
    outlineSection.append(button('Export gameplay outline settings',()=>{const blob=new Blob([JSON.stringify({version:1,outlines:liveOutlines},null,2)+'\n'],{type:'application/json'}),url=URL.createObjectURL(blob),a=el('a');a.href=url;a.download='status-visuals.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);notice('Exported status-visuals.json');}));
    window.StatusVfx.loadOutlines().then(values=>{if(outlineEdited)return;liveOutlines=values;for(const [id,{input,caption}] of outlineControls){input.value=values[id];caption.textContent=names[id]+' · '+values[id];}preview?.setOutlines?.(values);});
    host.append(button('Clear all buildup',()=>{for(const [id,{input,caption}] of liveControls){liveAmounts[id]=0;input.value=0;caption.textContent=names[id]+' · 0 pts';}syncLiveAmounts();}));
    $('liveStatus').onchange=()=>{if($('liveStatus').checked)enterLive().catch(error);else{leaveLive();playing=true;rebuildPreview(false);}};
  }
  function rebuildPreview(showSample=true){
    if(!renderer)return;
    preview?.dispose();preview=null;accumulator=0;lastFrame=0;updateAnchors(0);
    if(liveMode){
      if(npcReference){try{preview=window.StatusVfx.createPreview({root:npcReference.root,anatomy:npcReference.anatomy,scene,camera,assetBase,entityId:npcReference.record.id,onPaint:render,outlineThickness:liveOutlines});preview.setTotals(liveAmounts);preview.update(0);error('');}catch(e){error(e);playing=false;}}
      syncTransport();updateReadout(true);render();if(playing&&preview)queue();return;
    }
    applySurfaces();
    try{const recipe=previewDef();preview=A.create(recipe,{scene,camera,assetBase,fireTemplate,anatomy:npcReference?.anatomy,anchors:{origin:[0,.03,0],source,target}});error('');if(!playing&&showSample){const sample=Math.min(recipe.duration*.35,.45);while(preview.time+STEP<=sample&&!preview.done)advance(STEP);}}
    catch(e){error(e);playing=false;}
    syncTransport();updateReadout(true);render();if(playing)queue();
  }
  function updateReadout(force=false){
    const now=performance.now();if(!force&&now-displayAt<80)return;displayAt=now;
    const t=preview?.time||0,max=Number($('scrub').max)||1;
    $('scrub').value=Math.min(max,t);$('time').textContent=liveMode?'Live · '+t.toFixed(2)+' s':t.toFixed(2)+' / '+max.toFixed(2)+' s';
    $('timeline').querySelectorAll('b').forEach(b=>b.style.left=Math.min(100,t/max*100)+'%');
    const d=A.debugSnapshot(),info=renderer?.info,status=liveMode?preview?.debugSnapshot?.():null;
    $('diagnostics').textContent='Live / reserved: '+(preview?.liveCount||0)+' / '+(preview?.capacity||0)+' (legacy emitters reserve estimated counts)\nScene draw calls: '+(info?.render.calls||0)+' · triangles: '+(info?.render.triangles||0)+' · lighting passes: '+(lighting?.debugSnapshot().passes||0)+'\nShared geometry sources: ' +d.geometrySources+' · textures: '+d.textures+' · preview sprite budget: '+(preview?.spriteCapacity||0)+(npcReference?'\nRig: '+npcReference.record.name+' · '+npcReference.anatomy.available().length+' resolved anchors':referenceLoading?'\nLoading full NPC rig…':'')+(liveMode?'\nRuntime families: '+(status?.channels.join(', ')||'none')+(status?.lastError?'\n'+status.lastError:''):'')+(d.lastError?'\n'+d.lastError:'');
  }
  function advance(dt){if(!preview||preview.done)return;updateAnchors(preview.time+dt,dt);preview.update(dt,camera);}
  function scrub(t){
    if(liveMode)return;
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
  async function populateStatuses(){const response=await fetch(assetBase+'config/particle-effects/affliction-library.json',{cache:'no-cache'});if(!response.ok)throw new Error('Affliction library unavailable.');const data=await response.json(),groups=new Map();for(const original of data.entries){for(const entry of [{...original,name:original.name+' · legacy preview',metaphor:'Legacy persistent recipe (not used by the aggregate gameplay system): '+original.metaphor},...(original.instantPath?[{...original,id:original.id+'-burst',name:original.name+' · instantaneous',path:original.instantPath,metaphor:'Action-triggered punishment burst'}]:[])]){statusEntries.set(entry.id,entry);const group=entry.id.endsWith('-burst')?'Instantaneous gameplay bursts':'Legacy persistent recipes (not used in gameplay)';if(!groups.has(group)){const g=el('optgroup');g.label=group;if(entry.id.endsWith('-burst'))$('statusRecipe').insertBefore(g,$('statusRecipe').children[1]||null);else $('statusRecipe').append(g);groups.set(group,g);}const o=el('option',entry.name);o.value=entry.id;groups.get(group).append(o);}}}
  function bind(){
    bindLive();
    $('statusRecipe').onchange=async()=>{const entry=statusEntries.get($('statusRecipe').value);if(!entry)return;try{const response=await fetch(assetBase+'config/particle-effects/'+entry.path,{cache:'no-cache'});if(!response.ok)throw new Error('Status recipe unavailable: '+entry.name);const raw=await response.json();solo=false;playing=true;importJson(raw);$('loop').checked=def.effectMode==='cycle';$('statusMetaphor').textContent=entry.metaphor;$('scenario').value='impact';if(!npcReference){$('reference').value='npc';if(!referenceLoading)await updateReference();}else rebuildPreview();}catch(e){error(e);}};
    populateStatuses().catch(e=>error(e));
    $('npcPicker').onchange=()=>{if($('reference').value==='npc')updateReference();};$('showAnchors').onchange=()=>render();
    $('repoRecipe').onchange=async()=>{const id=$('repoRecipe').value;if(!id)return;try{const response=await fetch(assetBase+'config/particle-effects/'+id+'.json',{cache:'no-cache'});if(!response.ok)throw new Error('Recipe unavailable: '+id);importJson(await response.json());playing=true;rebuildPreview();}catch(e){error(e);}finally{$('repoRecipe').value='';}};
    const presetOptions=[{value:'rock',label:'Dig · rock / dirt'},{value:'snow',label:'Dig · snow'},{value:'ring',label:'Impact ring'},{value:'scattershot',label:'Scattershot · sharp pain'},{value:'pulse-rays',label:'Pulsing pain rays'},{value:'beam',label:'Beam between anchors'},{value:'trail',label:'Moving magical trail'},{value:'ribbon',label:'Continuous ribbon'},{value:'png',label:'Custom PNG'},{value:'fire',label:'Canonical campfire'},...A.magicPresets().map(p=>({value:p.id,label:p.alignment+' · '+p.label}))];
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
    $('scrub').oninput=()=>scrub(Number($('scrub').value));$('environment').onchange=updateEnvironment;$('scenario').onchange=()=>rebuildPreview();$('reference').onchange=()=>{if(liveMode&&$('reference').value!=='npc')leaveLive();updateReference();};
    window.addEventListener('error',e=>error(e.message||'Preview error'));window.addEventListener('unhandledrejection',e=>error(e.reason||'Preview promise failed'));
    window.addEventListener('pagehide',()=>{cancelAnimationFrame(raf);preview?.dispose();referenceGeneration++;removeReference();markerGeometry?.dispose();markerMaterial?.dispose();markerSelectedMaterial?.dispose();renderer?.dispose();});
  }
  // Explicit mobile diagnostic: inspect the painted texture against its real clothing-aware mask, never on the render loop.
  async function debugCutCoverage(){
    if(!npcReference)return [];
    const a=npcReference.avatar,meshes=[],maps=new Map([a.userData.frontTexture,a.userData.backTexture].filter(Boolean).map(t=>[t.image,t]));
    npcReference.anatomy.surfaceNode('portrait')?.traverse(mesh=>{if(mesh.isMesh)meshes.push(mesh);});
    const result=[];
    for(const mesh of meshes)for(const mat of [].concat(mesh.material||[])){
      const image=mat.map?.image;if(!image?.getContext)continue;
      const originalTexture=[...maps.values()].find(t=>t.name===mat.map.name);
      const source=originalTexture?.image,entry=source?.hobunjiCutMask;if(!entry)continue;
      const w=image.width,h=image.height,mask=await entry.source.get(),c=document.createElement('canvas');c.width=w;c.height=h;const ctx=c.getContext('2d');
      if(entry.flipX){ctx.translate(w,0);ctx.scale(-1,1);}ctx.drawImage(mask,0,0,w,h);
      const alpha=ctx.getImageData(0,0,w,h).data,base=source.getContext('2d').getImageData(0,0,w,h).data,paint=image.getContext('2d').getImageData(0,0,w,h).data;
      let exposed=0,covered=0,changedExposed=0,changedCovered=0;
      for(let i=0;i<base.length;i+=4){if(!base[i+3])continue;const eligible=alpha[i+3]>=128,changed=base[i]!==paint[i]||base[i+1]!==paint[i+1]||base[i+2]!==paint[i+2];if(eligible){exposed++;if(changed)changedExposed++;}else{covered++;if(changed)changedCovered++;}}
      result.push({texture:originalTexture.name,exposed,covered,changedExposed,changedCovered});
    }
    const pants=npcReference.legs?.pants,mesh=pants?.mesh,source=pants?.texture?.image,paint=mesh?.material?.map?.image;
    if(source?.getContext&&paint?.getContext){const w=source.width,h=source.height,base=source.getContext('2d').getImageData(0,0,w,h).data,pixels=paint.getContext('2d').getImageData(0,0,w,h).data;let changed=0,alphaChanges=0;for(let i=0;i<base.length;i+=4){if(base[i+3]!==pixels[i+3])alphaChanges++;if(base[i+3]&&(base[i]!==pixels[i]||base[i+1]!==pixels[i+1]||base[i+2]!==pixels[i+2]))changed++;}result.push({region:'pants',changed,alphaChanges,gpu:!!mesh.userData.hobunjiPantsGpuBoundsSafe,frame:!!npcReference.anatomy.cutFrame(mesh)?.grid});}
    return result;
  }
  try{initScene();bind();refresh();window.ParticleCompositorEditor=Object.freeze({debugCutCoverage,debugHandAnchors:()=>{if(!npcReference)return null;const out=new T.Vector3();return Object.fromEntries(['leftHand','rightHand'].map(id=>{const point=npcReference.anatomy.resolve(id,out),visual=npcReference.anatomy.surfaceNode(id),marker=markerNodes.get(id);return [id,{anchor:point?.toArray()||null,visual:visual?.getWorldPosition(new T.Vector3()).toArray()||null,marker:marker?.visible?marker.position.toArray():null}];}));},debugSnapshot:()=>({playing,liveMode,liveStatus:liveMode?preview?.debugSnapshot?.()||null:null,live:preview?.liveCount||0,time:preview?.time||0,magicPresets:A.magicPresets().length,recipe:liveMode?'live-gameplay-status':previewDef().id,npc:npcReference?.record.id||null,npcLoading:referenceLoading,anchors:npcReference?.anatomy.available()||[],statusCount:[...statusEntries.keys()].filter(id=>!id.endsWith('-burst')).length,instantCount:[...statusEntries.keys()].filter(id=>id.endsWith('-burst')).length,surface:window.ActorSurfaceEffects.debugSnapshot(),lighting:lighting?.debugSnapshot(),error:$('error').textContent})});}catch(e){error(e);}
  window.AuthoredFurniture?.load?.('campfire')?.then(data=>{
    fireTemplate=data?.particleEmitters?.find(e=>e.type==='fire'&&e.enabled!==false)||null;
    if(!fireTemplate){notice('Campfire source unavailable; other emitters still work.');return;}
    if(def.layers.some(l=>l.type==='fire'))rebuildPreview();
  }).catch(e=>error(e));
})();
