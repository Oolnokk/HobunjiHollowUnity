// Isolated authoring workspace; uses the same ParticleCompositor as gameplay.
(function particleEditor(){
  'use strict';
  const $=id=>document.getElementById(id),A=window.ParticleCompositor,T=window.THREE; // Shared runtime, DOM and Three.js handles.
  const notice=m=>{$('notice').textContent=m;},error=e=>{$('error').textContent=e?String(e.message||e):'';};
  if(!A||!T){error('Particle runtime or Three.js failed to load. Reload the page.');return;}
  const KEY='hobunji.particleCompositor.draft.v1',STEP=1/60; // Local draft and fixed preview simulation step.
  const assetBase=new URL('./',document.baseURI).href,history=[],future=[]; // Bounded undo/redo snapshots.
  let def,selected=0,solo=false,fireTemplate=null,preview=null,playing=true,visible=true,lastFrame=0,accumulator=0,raf=0,displayAt=0;
  let renderer,scene,camera,controls,ground,grid,ambient,sun,source,target,windEffects; // One shared scene capture for all active refraction layers.
  let gpuPreview=null; // Shared shader batch for previewing the actual live magical status cue.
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
    const host=$('fields');host.replaceChildren();const l=def.layers[selected];if(!l){host.append(el('p',window.GpuMagicStatusVfx?.replacesLegacy(def.id.replace(/^status-/,''))?'This status uses its anatomical GPU aura, not 2D emitters. Add other layers only if desired.':'Add a preset to start.','muted'));return;}const rays=l.motion==='pulse-rays',scatter=l.motion==='scattershot',radial=scatter||rays;
    const basic=makeSection(host,'Emitter',true);property(basic,'Name','name','text',{wide:true}).addEventListener('change',renderLayers);
    basic.append(el('small',l.type==='fire'?'Canonical campfire · color and scale only':l.type==='furniture'?'Imported furniture renderer · uses original emitter behavior':l.type+' particles','wide muted'));
    numbers(basic,[['Start (s)','start',0,30,.05],['Emit duration (s)','duration',0,30,.05]]);
    if(l.type==='refraction'||l.type==='wind-shader'){
      const shader=makeSection(host,'GPU wind / refraction',true),refract=l.type==='refraction';
      shader.append(el('small',refract?'Preview-only true scene refraction. One shared color/depth capture; cheap/pulse/medium sample color once, heavy samples RGB separately.':'Preview-only stylized wind. One quad, no scene capture or CPU particle simulation.','wide muted'));
      field(shader,'Style','select',l.windMode,{options:refract?['cheap','medium','heavy','pulse']:['directional','gust']},v=>change(d=>{const preset=A.preset(refract?'shout-distortion-'+v:'wind-lines-'+v);Object.assign(d.layers[selected],{...preset,name:d.layers[selected].name,start:d.layers[selected].start,anchor:d.layers[selected].anchor,anchors:d.layers[selected].anchors,targetAnchor:d.layers[selected].targetAnchor,windDirection:d.layers[selected].windDirection,windDirectionMode:d.layers[selected].windDirectionMode,offset:d.layers[selected].offset});}));
      numbers(shader,[['Lifetime (s)','life',.05,8,.05],['Size (tiles)','size',.005,5,.05],['Stretch','stretch',.1,20,.1],['Travel speed','speed',0,20,.1],['Opacity','opacity',0,1,.05],['Direction ° (world XZ)','windDirection',-180,180,5]]);
      select(shader,'Direction source','windDirectionMode',['angle','target']);
      if(refract)numbers(shader,[['Distortion (pixels)','distortionStrength',0,100,1],['Wave width','ringWidth',.025,.5,.01],['Turbulence (medium/heavy)','turbulence',0,2,.05],['RGB separation (heavy)','chromatic',0,1,.05]]);
      else{property(shader,'Wind color','colorA','color');numbers(shader,[['Line count','lineCount',1,12,1],['Line length','lineLength',.08,.9,.02],['Line thickness','lineWidth',.003,.06,.001],['Curvature','curvature',-2,2,.1],['Scroll speed','scroll',-4,4,.1]]);}
      const anchors=makeSection(host,'Anchoring & placement',true);field(anchors,'Source anchor','select',l.anchor,{options:anchorIds},v=>change(d=>{d.layers[selected].anchor=v;d.layers[selected].anchors=[];}));select(anchors,'Target anchor','targetAnchor',anchorIds);select(anchors,'Simulation space','space',['released','attached']);vector(anchors,'Offset','offset');
      const curves=makeSection(host,'Lifetime curves',false);curveEditor(curves,'Size multiplier','sizeCurve',4);curveEditor(curves,'Opacity multiplier','opacityCurve',1);return;
    }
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

  // One editable transform per shared mass; independent cues use their status key.
  const auraStackChoices=[['auraTothal','frostbittenStamina'],['auraHronal','furiousStamina'],['auraKanthic','mirroredHealth'],['auraOhthic','unshackledStamina'],['auraFey','hypedStamina']];
  const auraAxes=['X','Y','Z'];
  function auraAnchors(id){const G=window.GpuMagicStatusVfx;return ($('auraStackPreview').checked?G.targets[$('auraTarget').value]:G.profiles[id]?.anchors?.filter(a=>!a.endsWith('Eye')))||[];}
  function selectedAuraLayout(){
    const id=$('auraLayoutEffect').value,anchor=$('auraLayoutAnchor').value,G=window.GpuMagicStatusVfx;
    return G&&auraAnchors(id).includes(anchor)?G.layoutKey(id,anchor):null;
  }
  function fillAuraSelect(select,items,prior){
    select.replaceChildren();for(const item of items){const option=el('option',item.label);option.value=item.id;select.append(option);}
    if(items.some(item=>item.id===prior))select.value=prior;
  }
  function refreshAuraLayout(keep=true){
    const G=window.GpuMagicStatusVfx,store=window.HobunjiGpuAuraLayout;if(!G||!store)return;
    const effect=$('auraLayoutEffect'),anchor=$('auraLayoutAnchor'),prior=keep?effect.value:'',priorAnchor=anchor.value;
    const id=def?.id?.replace(/^status-/,'');
    const ids=$('auraStackPreview').checked?auraStackChoices.filter(([c])=>Number($(c).value)>=0).map(([,s])=>s):G.has(id)?[id]:[];
    fillAuraSelect(effect,ids.map(s=>({id:s,label:statusEntries.get(s)?.name||s.replace(/([a-z])([A-Z])/g,'$1 $2')})),prior);
    fillAuraSelect(anchor,auraAnchors(effect.value).map(s=>({id:s,label:s})),priorAnchor);
    readAuraLayout();
  }
  function readAuraLayout(){
    const key=selectedAuraLayout(),store=window.HobunjiGpuAuraLayout,value=store.get(key);
    for(let i=0;i<3;i++){for(const [prefix,arr] of [['auraScale',value.scale],['auraOffset',value.offset]]){const input=$(prefix+auraAxes[i]);input.value=arr[i];input.disabled=!key;}}
    const crystal=$('auraLayoutEffect').value,showRadius=!$('auraStackPreview').checked&&['frostbittenStamina','temperedFooting'].includes(crystal);
    $('crystalRadiusControls').hidden=!showRadius;$('crystalBaseRadius').disabled=!showRadius;$('crystalBaseRadius').value=store.crystalRadius(crystal);
    $('auraLayoutReset').disabled=!key;
    $('auraLayoutHint').textContent=!key?'Choose a GPU status or turn on the stacked preview.':key.startsWith('shared::')?'Shared volume: all planar families on this anchor use the same transform.': 'Independent effect: this anchor has its own transform.';
  }
  function bindAuraLayout(){
    $('auraLayoutEffect').onchange=()=>{const id=$('auraLayoutEffect').value;fillAuraSelect($('auraLayoutAnchor'),auraAnchors(id).map(s=>({id:s,label:s})),null);readAuraLayout();};
    $('auraLayoutAnchor').onchange=readAuraLayout;
    for(const [i,axis] of auraAxes.entries())for(const prefix of ['auraScale','auraOffset']){
      const input=$(prefix+axis);
      input.onchange=()=>{const key=selectedAuraLayout(),store=window.HobunjiGpuAuraLayout;if(!key)return;const prev=store.get(key),value={scale:[...prev.scale],offset:[...prev.offset]},n=input.valueAsNumber;if(!Number.isFinite(n)){readAuraLayout();return;}
        if(prefix==='auraScale'){if($('auraUniformScale').checked)value.scale.fill(n);else value.scale[i]=n;}else value.offset[i]=n;
        store.set(key,value);readAuraLayout();render();
      };
    }
    $('crystalBaseRadius').onchange=()=>{const store=window.HobunjiGpuAuraLayout;store.setCrystalRadius($('auraLayoutEffect').value,$('crystalBaseRadius').valueAsNumber);readAuraLayout();render();};
    $('crystalRadiusReset').onclick=()=>{const store=window.HobunjiGpuAuraLayout;store.reset(store.crystalKey($('auraLayoutEffect').value));readAuraLayout();render();};
    $('auraLayoutReset').onclick=()=>{const key=selectedAuraLayout();if(key)window.HobunjiGpuAuraLayout.reset(key);readAuraLayout();render();};
    $('auraLayoutCopy').onclick=async()=>{const json=JSON.stringify(window.HobunjiGpuAuraLayout.table(),null,2);try{await navigator.clipboard.writeText(json);}catch(_){const area=document.createElement('textarea');area.value=json;document.body.append(area);area.select();document.execCommand('copy');area.remove();}notice('Copied GPU aura layout table. Paste into AUTHORED in config/gpu-aura-layout.js.');};
  }

  function refresh(){
    refreshAuraLayout();
    $('statusWindControl').hidden=false;
    $('effectName').value=def.name;$('effectId').value=def.id;$('seed').value=def.seed;
    renderLayers();renderFields();renderSurfaces();drawTimeline();syncTransport();rebuildPreview();
  }
  function updateAnchors(t){
    const s=$('scenario').value;
    source.position.set(s==='impact'?0:s==='motion'?Math.sin(t*3)*1.1:s==='swing'?Math.sin(t*4)*.95:-.8,s==='swing'?.65+.4*Math.cos(t*4):.55,s==='swing'?Math.cos(t*4)*.4:0);
    target.position.set(s==='transfer'?.8:0,.55,s==='transfer'?-.15:0);
    if(npcReference){npcReference.root.position.set(0,-source.position.y,0);npcReference.update(STEP,s==='motion'?Math.abs(Math.cos(t*3)*3.3):0);}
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
    $('viewport').append(renderer.domElement);scene=new T.Scene();scene.background=new T.Color(0x17252b);windEffects=window.ParticleWindEffects.create(T,renderer,scene);
    camera=new T.PerspectiveCamera(42,1,.03,40);camera.position.set(2.8,2.1,3.8);
    controls=T.OrbitControls?new T.OrbitControls(camera,renderer.domElement):null;
    if(controls){controls.target.set(0,.4,0);controls.update();controls.addEventListener('change',render);}else camera.lookAt(0,.4,0);
    ambient=new T.HemisphereLight(0xdce8ff,0x796c61,.9);sun=new T.DirectionalLight(0xffe8cf,1.1);sun.position.set(2,4,1);scene.add(ambient,sun);
    ground=new T.Mesh(new T.PlaneGeometry(16,16),new T.MeshStandardMaterial({color:0x334739}));ground.rotation.x=-Math.PI/2;ground.position.y=-.015;scene.add(ground);
    grid=new T.GridHelper(12,24,0x60757b,0x3e5057);grid.position.y=-.007;scene.add(grid);
    source=new T.Group();target=new T.Group();scene.add(source,target);
    markers=new T.Group();markers.name='anatomical_anchor_overlay';scene.add(markers);markerScratch=new T.Vector3();markerGeometry=new T.SphereGeometry(.026,10,8);markerMaterial=new T.MeshBasicMaterial({color:0x76d4ff,depthTest:false,depthWrite:false});markerSelectedMaterial=new T.MeshBasicMaterial({color:0xffbf69,depthTest:false,depthWrite:false});
    const ray=new T.Raycaster(),mouse=new T.Vector2();
    renderer.domElement.addEventListener('pointerdown',e=>{pointerStart={x:e.clientX,y:e.clientY};});
    renderer.domElement.addEventListener('pointerup',e=>{if(!pointerStart||Math.hypot(e.clientX-pointerStart.x,e.clientY-pointerStart.y)>7||!$('showAnchors').checked||!def.layers[selected])return;const rect=renderer.domElement.getBoundingClientRect();mouse.set((e.clientX-rect.left)/rect.width*2-1,-((e.clientY-rect.top)/rect.height)*2+1);ray.setFromCamera(mouse,camera);const hit=ray.intersectObjects([...markerNodes.values()].filter(n=>n.visible),false)[0];if(hit){const id=hit.object.userData.anchorId;change(d=>{d.layers[selected].anchor=id;d.layers[selected].anchors=[];});$('anchorHint').textContent='Assigned '+id;$('anchorHint').hidden=false;}});
    const markerGeo=new T.RingGeometry(.17,.20,32);for(const [anchor,c] of [[source,0xa0e0fa],[target,0xf1a6b0]]){
      const marker=new T.Mesh(markerGeo,new T.MeshBasicMaterial({color:c,side:T.DoubleSide}));marker.rotation.x=-Math.PI/2;marker.position.y=-.53;anchor.add(marker);
    }
    const resize=()=>{const w=$('viewport').clientWidth,h=$('viewport').clientHeight;if(!w||!h)return;renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();render();};
    if(window.ResizeObserver)new ResizeObserver(resize).observe($('viewport'));else window.addEventListener('resize',resize);resize();updateEnvironment();
    if(window.IntersectionObserver)new IntersectionObserver(entries=>{visible=entries[0].isIntersecting;if(visible){lastFrame=0;if(playing)queue();else render();}else{cancelAnimationFrame(raf);raf=0;}},{threshold:0}).observe($('viewport'));
  }
  function updateMarkers(){if(!markers)return;markers.visible=$('showAnchors').checked&&!!npcReference;if(!markers.visible)return;const layer=def.layers[selected],active=new Set(layer?.anchors?.length?layer.anchors:[layer?.anchor]);for(const id of anatomyIds){if(id==='surface')continue;let node=markerNodes.get(id);if(!node){node=new T.Mesh(markerGeometry,markerMaterial);node.userData.anchorId=id;node.renderOrder=1000;markerNodes.set(id,node);markers.add(node);}node.visible=!!npcReference.anatomy.resolve(id,markerScratch);if(node.visible){node.position.copy(markerScratch);node.material=active.has(id)?markerSelectedMaterial:markerMaterial;}}}
  function render(){if(renderer&&visible){updateMarkers();const id=def?.id?.replace(/^status-/,'');const show=$('gpuStatus')?.checked&&npcReference&&($('gustImpactPreview').checked||$('auraStackPreview').checked||window.GpuMagicStatusVfx?.has(id));if(show){try{gpuPreview??=window.GpuMagicStatusVfx.createBatch(scene,16,{refractionContext:windEffects,fireTemplate});gpuPreview?.begin(camera,preview?.time||0);const angle=(Number($('statusWindDirection').value)||0)*Math.PI/180;const direction={x:Math.cos(angle),y:Math.sin(angle)};if($('auraStackPreview').checked){const a=npcReference.anatomy;for(const [control,status] of auraStackChoices){const v=Number($(control).value);if(v>=0)gpuPreview?.add(status,a,0,direction,v,$('feyPreviewColor').value,$('auraTarget').value);}}else {const strength=Number($('panickMotionStrength').value)/100;const motion=id==='panickedStamina'?{x:direction.x*strength,y:direction.y*strength}:direction;gpuPreview?.add(id,npcReference.anatomy,0,motion,undefined,$('feyPreviewColor').value);}if($('gustImpactPreview').checked){const T=window.THREE,start=new T.Vector3(),end=new T.Vector3(),aim=new T.Vector3(direction.x,0,direction.y);if(!npcReference.anatomy.resolve('chest',start)){npcReference.root.getWorldPosition(start);start.y+=.6;}end.copy(start).addScaledVector(aim,1.1);gpuPreview?.addImpact(start,end,aim,((preview?.time||0)% .7)/.7);}gpuPreview?.end();}catch(e){gpuPreview?.dispose();gpuPreview=null;error(e);}}else if(gpuPreview){gpuPreview.dispose();gpuPreview=null;}if(reference){reference.quaternion.copy(camera.quaternion);if($('reference').value==='weapon'&&$('scenario').value==='swing')reference.rotateZ(Math.sin((preview?.time||0)*4)*1.1);}windEffects.render(camera);const failed=renderer.info.programs?.find(p=>p.diagnostics&&p.diagnostics.runnable===false);if(failed)error('WebGL shader failed: '+(failed.diagnostics.programLog||'see particle diagnostics'));}}
  function removeReference(){surfaceGeneration++;surfaceRoot=null;surfaceSignature='';if(npcReference){window.ActorSurfaceEffects.clear(npcReference.root);npcReference.dispose();npcReference=null;}if(reference){reference.parent?.remove(reference);reference.geometry.dispose();reference.material.map?.dispose();reference.material.dispose();reference=null;}}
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
        $('showAnchors').checked=true;notice(npc.name+' · shared portrait, hands, feet and garment rig ready.');playing=true;rebuildPreview();return;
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
    if(!npcReference)return;const signature=JSON.stringify(def.surfaces||[]);
    if(surfaceSignature===signature&&surfaceRoot===npcReference.root)return;
    surfaceSignature=signature;surfaceRoot=npcReference.root;const generation=++surfaceGeneration;
    window.ActorSurfaceEffects.apply(surfaceRoot,npcReference.anatomy,def.surfaces||[],assetBase,buildup).then(()=>{if(generation===surfaceGeneration)render();}).catch(e=>{if(generation===surfaceGeneration){surfaceSignature='';error(e);}});
  }
  function setBuildup(v,draw=true){buildup=v;if(npcReference)window.ActorSurfaceEffects.setBuildup(npcReference.root,v);if($('inkAmount'))$('inkAmount').textContent=v.toFixed(1);if($('inkSlider'))$('inkSlider').value=v;if(draw)render();}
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
  function rebuildPreview(showSample=true){
    if(!renderer)return;
    applySurfaces();preview?.dispose();preview=null;accumulator=0;lastFrame=0;updateAnchors(0);
    try{const recipe=previewDef();preview=A.create(recipe,{scene,camera,assetBase,fireTemplate,windEffects,anatomy:npcReference?.anatomy,anchors:{origin:[0,.03,0],source,target}});error('');if(!playing&&showSample){const sample=Math.min(recipe.duration*.35,.45);while(preview.time+STEP<=sample&&!preview.done)advance(STEP);}}
    catch(e){error(e);playing=false;}
    syncTransport();updateReadout(true);render();if(playing)queue();
  }
  function updateReadout(force=false){
    const now=performance.now();if(!force&&now-displayAt<80)return;displayAt=now;
    const t=preview?.time||0,max=Number($('scrub').max)||1;
    $('scrub').value=Math.min(max,t);$('time').textContent=t.toFixed(2)+' / '+max.toFixed(2)+' s';
    $('timeline').querySelectorAll('b').forEach(b=>b.style.left=Math.min(100,t/max*100)+'%');
    const d=A.debugSnapshot(),info=renderer?.info;
    $('diagnostics').textContent='Live / reserved: '+(preview?.liveCount||0)+' / '+(preview?.capacity||0)+' (legacy emitters reserve estimated counts)\nScene draw calls: '+(info?.render.calls||0)+' · triangles: '+(info?.render.triangles||0)+'\nShared geometry sources: ' +d.geometrySources+' · textures: '+d.textures+' · preview sprite budget: '+(preview?.spriteCapacity||0)+(npcReference?'\nRig: '+npcReference.record.name+' · '+npcReference.anatomy.available().length+' resolved anchors':referenceLoading?'\nLoading full NPC rig…':'')+(d.lastError?'\n'+d.lastError:'')+(gpuPreview?'\nGPU magic cue: '+gpuPreview.debugSnapshot().anchors+' anatomical anchors · '+gpuPreview.debugSnapshot().limbAnchors+' limb-shaped · '+gpuPreview.debugSnapshot().bodyFields+' body fields / '+gpuPreview.debugSnapshot().headFields+' head fields / '+gpuPreview.debugSnapshot().surroundingParticles+' surrounding pieces · '+gpuPreview.debugSnapshot().dreadHands+' dread hands · '+gpuPreview.debugSnapshot().siccedTargets+' sicced targets · '+JSON.stringify(gpuPreview.debugSnapshot().mentalMotifs)+' mental motifs · '+gpuPreview.debugSnapshot().stackedLimbs+' stacked · '+gpuPreview.debugSnapshot().drawCalls+' draws':'')+(()=>{const w=windEffects?.debugSnapshot();return w?.captures?'\nRefraction: '+w.captures+' capture · '+w.draws+' extra draws · '+w.samples+' combined color samples/pixel across active layers · '+w.width+'×'+w.height:'';})();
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
  // Only shipped gameplay cues qualify, not suspended GPU profiles or editor-only recipes.
  function liveStatus(entry){
    return !!(entry.gameplayCycle||entry.id.endsWith('-burst')||window.GpuMagicStatusVfx?.isEnabled?.(entry.id));
  }
  let statusLoadGeneration=0; // Latest selection owns the async recipe load.
  async function randomLiveStatus(){
    const picker=$('statusRecipe'),control=$('randomLiveStatus'); // Reuse the normal dropdown and import path.
    const live=[...statusEntries.values()].filter(liveStatus);
    const current=def?.id?.replace(/^status-/,''); // Avoid repeating the actual displayed composition.
    const alternatives=live.filter(entry=>entry.id!==current);
    const pool=alternatives.length?alternatives:live;
    if(!pool.length){notice('No live gameplay animations available.');return;}
    const entry=pool[Math.floor(Math.random()*pool.length)];
    control.disabled=true;
    try{
      $('gpuStatus').checked=true;$('auraStackPreview').checked=false;$('auraStackControls').hidden=true;$('gustImpactPreview').checked=false;
      picker.value=entry.id;
      await picker.onchange();
    }finally{control.disabled=false;}
  }
  async function populateStatuses(){const response=await fetch(assetBase+'config/particle-effects/affliction-library.json',{cache:'no-cache'});if(!response.ok)throw new Error('Affliction library unavailable.');const data=await response.json(),groups=new Map();for(const original of data.entries){for(const entry of [original,...(original.instantPath?[{...original,id:original.id+'-burst',name:original.name+' · instantaneous',path:original.instantPath,metaphor:'Action-triggered punishment burst'}]:[])]){statusEntries.set(entry.id,entry);if(!groups.has(entry.category)){const g=el('optgroup');g.label=({'affliction':'Afflictions','enhanced':'Enhanced resources','debuff':'Timed debuffs','resource-state':'Exhaustion states'})[entry.category]||entry.category;$('statusRecipe').append(g);groups.set(entry.category,g);}const o=el('option',entry.id.endsWith('-burst')||entry.gameplayCycle?entry.name:entry.name+(window.GpuMagicStatusVfx?.has(entry.id)?' · live GPU cue':' · preview only'));o.value=entry.id;groups.get(entry.category).append(o);}}$('randomLiveStatus').disabled=![...statusEntries.values()].some(liveStatus);}
  function bind(){
    bindAuraLayout();
    $('statusRecipe').onchange=async()=>{const generation=++statusLoadGeneration,entry=statusEntries.get($('statusRecipe').value);if(!entry)return;try{const response=await fetch(assetBase+'config/particle-effects/'+entry.path,{cache:'no-cache'});if(!response.ok)throw new Error('Status recipe unavailable: '+entry.name);let raw=await response.json();if(generation!==statusLoadGeneration)return;if(window.GpuMagicStatusVfx?.replacesLegacy(entry.id))raw={...raw,layers:[],effectMode:'cycle'};solo=false;playing=true;importJson(raw);$('statusWindControl').hidden=false;$('loop').checked=def.effectMode==='cycle';$('statusMetaphor').textContent=(entry.id.endsWith('-burst')||entry.gameplayCycle?'':window.GpuMagicStatusVfx?.has(entry.id)?(window.GpuMagicStatusVfx?.isEnabled?.(entry.id)===false?'Presentation suspended. ':window.GpuMagicStatusVfx?.replacesLegacy(entry.id)?'GPU-authored magical effect replaces the old 2D particles. ':'GPU cue active in gameplay; authored particle layers remain preview-only. '):'Not active in gameplay. ')+entry.metaphor;$('scenario').value='impact';if(!npcReference){$('reference').value='npc';if(!referenceLoading)await updateReference();}else rebuildPreview();}catch(e){if(generation===statusLoadGeneration)error(e);}};
    $('randomLiveStatus').onclick=randomLiveStatus;
    populateStatuses().catch(e=>error(e));
    $('npcPicker').onchange=()=>{if($('reference').value==='npc')updateReference();};$('showAnchors').onchange=()=>render();$('gpuStatus').onchange=()=>render();$('statusWindDirection').oninput=()=>render();$('panickMotionStrength').oninput=()=>render();$('auraStackPreview').onchange=async()=>{$('auraStackControls').hidden=!$('auraStackPreview').checked;refreshAuraLayout();if($('auraStackPreview').checked&&!npcReference){$('reference').value='npc';if(!referenceLoading)await updateReference();}render();};for(const id of ['auraTothal','auraHronal','auraKanthic','auraOhthic','auraFey','auraTarget','feyPreviewColor'])$(id).onchange=()=>{refreshAuraLayout();render();};$('gustImpactPreview').onchange=async()=>{if($('gustImpactPreview').checked&&!npcReference){$('reference').value='npc';if(!referenceLoading)await updateReference();}render();};
    $('repoRecipe').onchange=async()=>{const id=$('repoRecipe').value;if(!id)return;try{const response=await fetch(assetBase+'config/particle-effects/'+id+'.json',{cache:'no-cache'});if(!response.ok)throw new Error('Recipe unavailable: '+id);importJson(await response.json());playing=true;rebuildPreview();}catch(e){error(e);}finally{$('repoRecipe').value='';}};
    const presetOptions=[{value:'rock',label:'Dig · rock / dirt'},{value:'snow',label:'Dig · snow'},{value:'ring',label:'Impact ring'},{value:'scattershot',label:'Scattershot · sharp pain'},{value:'pulse-rays',label:'Pulsing pain rays'},{value:'beam',label:'Beam between anchors'},{value:'trail',label:'Moving magical trail'},{value:'ribbon',label:'Continuous ribbon'},{value:'shout-distortion-cheap',label:'Distortion · cheap radial shockwave'},{value:'shout-distortion-medium',label:'Distortion · directional pressure wave'},{value:'shout-distortion-heavy',label:'Distortion · heavy chromatic shockwave'},{value:'shout-distortion-pulse',label:'Distortion · spherical pulse'},{value:'wind-lines-directional',label:'Stylized wind · directional lines'},{value:'wind-lines-gust',label:'Stylized wind · gust burst'},{value:'png',label:'Custom PNG'},{value:'fire',label:'Canonical campfire'},...A.magicPresets().map(p=>({value:p.id,label:p.alignment+' · '+p.label}))];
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
    window.addEventListener('pagehide',()=>{cancelAnimationFrame(raf);preview?.dispose();referenceGeneration++;removeReference();markerGeometry?.dispose();markerMaterial?.dispose();markerSelectedMaterial?.dispose();gpuPreview?.dispose();gpuPreview=null;windEffects?.dispose();renderer?.dispose();});
  }
  try{initScene();bind();refresh();window.ParticleCompositorEditor=Object.freeze({debugSnapshot:()=>({playing,live:preview?.liveCount||0,time:preview?.time||0,magicPresets:A.magicPresets().length,recipe:previewDef().id,npc:npcReference?.record.id||null,npcLoading:referenceLoading,anchors:npcReference?.anatomy.available()||[],statusCount:[...statusEntries.keys()].filter(id=>!id.endsWith('-burst')).length,instantCount:[...statusEntries.keys()].filter(id=>id.endsWith('-burst')).length,surface:window.ActorSurfaceEffects.debugSnapshot(),wind:windEffects?.debugSnapshot(),gpuMagic:gpuPreview?.debugSnapshot()||null,error:$('error').textContent})});}catch(e){error(e);}
  window.AuthoredFurniture?.load?.('campfire')?.then(data=>{
    fireTemplate=data?.particleEmitters?.find(e=>e.type==='fire'&&e.enabled!==false)||null;
    if(!fireTemplate){notice('Campfire source unavailable; other emitters still work.');return;}
    if(def.layers.some(l=>l.type==='fire'))rebuildPreview();else render();
  }).catch(e=>error(e));
})();
