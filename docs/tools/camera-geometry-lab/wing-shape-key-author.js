// Camera geometry lab: tune the Kenkari wing shape keys (js/kenkari-wing-shape-keys.js).
//
// The wing closes like a folding fan along an authored cut curve as the hand nears its shoulder. This panel
// edits the shared module's live settings (the game and every hand preview tool read the same module), forces
// or sweeps the reach so every key can be inspected whatever pose the hand is in, and draws the wing's front
// (XY) and side (ZY) silhouettes with the cut curve and spine. Settings persist as a draft in this browser only;
// "Copy settings JSON" gives the values to paste into DEFAULTS in the module to ship them.
(function(global){
  'use strict';
  const DRAFT_STORE='hobunji_wing_shape_keys_draft_v1';
  const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
  // Plot windows in hand-local source units.
  const VIEW={xy:{x0:-3.2,x1:1.6,y0:-1,y1:3.5},zy:{x0:-1.2,x1:.9,y0:-1,y1:3.5}},SCALE=56;

  function mount({host,THREE,scene}){
    const M=global.HobunjiWingShapeKeys;
    if(!host||!M)return null;
    const el=id=>host.querySelector('#'+id);
    const slider=(id,label,min,max,step,title)=>'<label title="'+title+'">'+label+'<input id="'+id+'" type="range" min="'+min+'" max="'+max+'" step="'+step+'" value="0"><output id="'+id+'Out"></output></label>';
    const start=M.getSettings();
    const keyControls=start.keys.slice(1).map((k,i)=>'<h3>'+(k.name||'key '+(i+1))+' key</h3><div class="lab-grid">'+
      slider('wskA'+i,'Fan angle kept',.2,1,.01,'Fraction of the fan\'s angular spread kept. Floors at 0.2: the wing is never flat.')+
      slider('wskR'+i,'Length kept',.3,1,.01,'Fraction of the wing\'s length kept.')+
      slider('wskT'+i,'Band thickness (0 = off)',0,.5,.01,'Squeeze the folded wing into a band at most this tall above the curve. The shortest key uses it so its end shape is the curve itself.')+'</div>').join('');
    host.innerHTML='<h2>Kenkari wing shape keys</h2>'+
      '<div class="small">The body-coloured wing closes like a folding fan along the cut curve as the hand nears its shoulder; nothing on or below the curve ever moves. '+
      'Edits drive the shared module live. <b>Preview reach</b> forces any key whatever the pose (1 = shoulder one full wing away). Shows the first Kenkari hand.</div>'+
      '<div class="lab-row"><label><input type="checkbox" id="wskEnabled" checked> Wing shape keys</label><label><input type="checkbox" id="wskSpine" checked title="Ride the wing\'s side-view centreline as it shortens, so there is no sideways offset."> Follow spine</label>'+
        '<label>Preview reach <select id="wskMode"><option value="auto">Auto (from the pose)</option><option value="manual">Manual</option><option value="sweep">Sweep</option></select></label></div>'+
      '<div class="lab-row"><label title="The wing extends as far as it can without touching the portrait\'s opaque art (the wing\'s own spine, carried through the live hand pose, feels a distance field baked once from the portrait). Off: the older rule, closing from Start reach."><input type="checkbox" id="wskWhisker" checked> Portrait whisker drives the length</label><label title="Draw the collider in the 3D preview: the tested wing vertices (outline mode) or the tip sphere (spine mode; green clear, red touching)."><input type="checkbox" id="wskTipShow" checked> Show collider</label></div>'+
      '<div class="lab-row"><label title="Outline: the wing\'s own shape is tested against the portrait. Spine: only its centreline with a sphere at the tip.">Collider <select id="wskMode"><option value="outline">Wing outline</option><option value="spine">Spine + tip sphere</option></select></label>'+
        '<label title="Original: the GLB\'s own wing, scaled about the grip. Keyed: the shape-key wing at each length.">Outline geometry <select id="wskGeom"><option value="original">Original geometry</option><option value="keyed">Shape-keyed</option></select></label></div>'+
      '<div class="lab-grid">'+slider('wskOutMargin','Outline margin (× portrait height)',0,.05,.001,'Slack around the wing outline before it counts as touching.')+slider('wskOutClear','Outline depth tolerance (× portrait height)',0,.3,.005,'How far behind the card a wing vertex may be before it counts as hidden. The wing\'s trailing edge naturally leans back; raise this to let it.')+slider('wskOutSamples','Outline samples',8,160,1,'Vertices of the wing tested (fixed stride).')+'</div>'+
      '<div class="lab-grid">'+slider('wskMargin','Whisker tip sphere radius (× portrait height)',0,.12,.002,'The sphere at the end of the whisker: the wing stops where it would touch opaque art, smoothly.')+
        slider('wskClear','Whisker depth clearance (× portrait height)',0,.15,.005,'Over the portrait\'s art, the spine counts as touching once it is behind the card by more than this. On or in front of the card is fine.')+
        slider('wskExtend','Lengthen speed (wings/s)',.3,10,.1,'How fast the wing may grow back.')+
        slider('wskSmoothT','Contact smoothing (s)',0,.6,.01,'Low-pass on the measured contact before the speed limits. Raise it if the wing twitches while the camera moves.')+
        slider('wskRetract','Shorten speed (wings/s)',.5,20,.5,'How fast the wing may shorten when the tip sphere touches the portrait. Eased so crossing an edge never snaps.')+
        slider('wskSamples','Whisker samples',8,64,1,'Points along the spine.')+'</div>'+
      '<div class="lab-grid">'+slider('wskReach','Reach (full wings)',.2,1.8,.01,'Manual preview reach.')+
        slider('wskStart','Start reach (distance rule)',.8,2,.01,'Distance rule only (whisker off): shortening begins when the shoulder is closer than this many full wings.')+
        slider('wskRamp','Fade-in height',.1,2,.05,'Height above the curve over which the fan fades in.')+
        slider('wskRampDeg','Fade-in angle (°)',2,90,1,'Angle above the curve over which shortening fades in.')+
        slider('wskSmooth','Smoothing passes',0,10,1,'Taubin relaxation passes per key: 0 shows the raw fan.')+'</div>'+
      '<h3>Cut curve (hand-local units)</h3><div class="lab-grid">'+
        slider('wskFromX','Notch X',-3,-1,.005,'Curve start: the leading-edge notch (the curve should touch it).')+slider('wskFromY','Notch Y',.5,2.5,.005,'Curve start height.')+
        slider('wskToX','Hinge X',-.5,1.6,.005,'Curve end: the fan\'s hinge.')+slider('wskToY','Hinge Y',0,2,.005,'Curve end height.')+
        slider('wskBow','Bow (convex)',0,.4,.005,'How far the curve arches above the straight chord.')+'</div>'+
      keyControls+
      '<canvas id="wskPlot" width="'+Math.round((VIEW.xy.x1-VIEW.xy.x0+VIEW.zy.x1-VIEW.zy.x0)*SCALE+20)+'" height="'+Math.round((VIEW.xy.y1-VIEW.xy.y0)*SCALE)+'" style="max-width:100%;height:auto;background:#10151c;border-radius:6px"></canvas>'+
      '<div class="small">Left: front (X/Y) with the cut curve (orange) and notch (red). Right: side (Z/Y) with the spine (blue). Pale outline = the unshortened wing.</div>'+
      '<pre id="wskStatus" role="status" aria-live="off"></pre>'+
      '<div class="lab-row"><button id="wskReset" type="button">Reset to shipped defaults</button><button id="wskCopy" type="button">Copy settings JSON</button></div>'+
      '<div id="wskMessage" class="small" role="status"></div>';

    // ---- controls <-> module settings ----
    const ids=['wskReach','wskMargin','wskClear','wskExtend','wskRetract','wskSmoothT','wskOutMargin','wskOutClear','wskOutSamples','wskSamples','wskStart','wskRamp','wskRampDeg','wskSmooth','wskFromX','wskFromY','wskToX','wskToY','wskBow'];
    const keyIds=start.keys.slice(1).map((_,i)=>['wskA'+i,'wskR'+i,'wskT'+i]);
    const num=id=>Number(el(id).value);
    const out=id=>{const o=el(id+'Out'),v=el(id).value;if(o.textContent!==v)o.textContent=v;};
    function read(){ // Module -> controls.
      const s=M.getSettings();
      el('wskEnabled').checked=s.enabled;el('wskSpine').checked=s.spine.enabled;el('wskWhisker').checked=s.whisker.enabled;
      const set=(id,v)=>{const input=el(id);input.value=clamp(v,+input.min,+input.max);out(id);};
      set('wskMargin',s.whisker.margin);set('wskOutMargin',s.whisker.outlineMargin);set('wskOutClear',s.whisker.outlineClearance);set('wskOutSamples',s.whisker.outlineSamples);el('wskMode').value=s.whisker.mode;el('wskGeom').value=s.whisker.outlineGeometry;set('wskClear',s.whisker.clearance);set('wskExtend',s.whisker.extendPerSecond);set('wskRetract',s.whisker.retractPerSecond);set('wskSmoothT',s.whisker.smoothSeconds);set('wskSamples',s.whisker.samples);
      set('wskStart',s.startReach);set('wskRamp',s.ramp);set('wskRampDeg',s.radiusRampDeg);set('wskSmooth',s.smoothing.iterations);
      set('wskFromX',s.cutCurve.from[0]);set('wskFromY',s.cutCurve.from[1]);set('wskToX',s.cutCurve.to[0]);set('wskToY',s.cutCurve.to[1]);set('wskBow',s.cutCurve.bow);
      s.keys.slice(1).forEach((k,i)=>{set('wskA'+i,k.angleScale);set('wskR'+i,k.radiusScale);set('wskT'+i,k.thickness||0);});
    }
    function write(){ // Controls -> module (one patch per change), then persist the draft.
      const s=M.getSettings();
      const patch={enabled:el('wskEnabled').checked,spine:{enabled:el('wskSpine').checked},whisker:{enabled:el('wskWhisker').checked,mode:el('wskMode').value,outlineGeometry:el('wskGeom').value,outlineMargin:num('wskOutMargin'),outlineClearance:num('wskOutClear'),outlineSamples:num('wskOutSamples'),margin:num('wskMargin'),clearance:num('wskClear'),extendPerSecond:num('wskExtend'),retractPerSecond:num('wskRetract'),smoothSeconds:num('wskSmoothT'),samples:num('wskSamples')},startReach:num('wskStart'),ramp:num('wskRamp'),radiusRampDeg:num('wskRampDeg'),
        smoothing:{iterations:num('wskSmooth')},cutCurve:{from:[num('wskFromX'),num('wskFromY')],to:[num('wskToX'),num('wskToY')],bow:num('wskBow')},
        keys:s.keys.map((k,i)=>i===0?k:{name:k.name,angleScale:num('wskA'+(i-1)),radiusScale:num('wskR'+(i-1)),thickness:num('wskT'+(i-1))})};
      M.configure(patch);
      try{localStorage.setItem(DRAFT_STORE,JSON.stringify(M.getSettings()));}catch(_){}
      for(const id of ids)out(id);for(const group of keyIds)for(const id of group)out(id);
    }
    el('wskReach').value=1;out('wskReach'); // Manual preview starts at one full wing.
    try{const saved=JSON.parse(localStorage.getItem(DRAFT_STORE)||'null');if(saved&&typeof saved==='object')M.configure(saved);}catch(_){}
    read();
    for(const id of [...ids.filter(i=>i!=='wskReach'),...keyIds.flat(),'wskEnabled','wskSpine','wskWhisker','wskMode','wskGeom'])el(id).addEventListener('input',write);
    el('wskReach').addEventListener('input',()=>out('wskReach'));
    el('wskReset').onclick=()=>{M.resetSettings();try{localStorage.removeItem(DRAFT_STORE);}catch(_){}read();el('wskMessage').textContent='Reset to the shipped defaults.';};
    el('wskCopy').onclick=async()=>{
      const text=JSON.stringify(M.getSettings(),null,2);
      try{await navigator.clipboard.writeText(text);el('wskMessage').textContent='Copied. Paste into DEFAULTS in js/kenkari-wing-shape-keys.js to ship.';}
      catch(_){el('wskMessage').textContent='Clipboard unavailable. Settings: '+text.replace(/\s+/g,' ');}
    };

    // ---- preview reach ----
    function applyPreview(now){
      const mode=el('wskMode').value;el('wskReach').disabled=mode!=='manual';
      if(mode==='manual')M.setPreviewReach(num('wskReach'));
      else if(mode==='sweep'){const hi=M.getSettings().startReach*1.15;M.setPreviewReach(.25+(hi-.25)*(.5+.5*Math.sin(now/1800)));}
      else M.setPreviewReach(null);
    }
    el('wskMode').addEventListener('change',()=>applyPreview(performance.now()));
    applyPreview(0);

    // ---- diagram + readout (throttled; compares before writing) ----
    const canvas=el('wskPlot'),ctx=canvas.getContext('2d');
    const xyW=(VIEW.xy.x1-VIEW.xy.x0)*SCALE,gap=20;
    const proj=(view,ox)=>(u,v)=>[ox+(u-view.x0)*SCALE,(view.y1-v)*SCALE];
    function drawWing(snap,array,fill,stroke,p,uIdx){
      ctx.beginPath();
      for(let t=0;t+2<snap.tris.length;t+=3){
        for(let k=0;k<3;k++){const i=snap.tris[t+k]*3,[px,py]=p(array[i+uIdx],array[i+1]);if(k===0)ctx.moveTo(px,py);else ctx.lineTo(px,py);}
        ctx.closePath();
      }
      if(fill){ctx.fillStyle=fill;ctx.fill();}
      ctx.strokeStyle=stroke;ctx.lineWidth=.5;ctx.stroke();
    }
    // Tip spheres: the whisker's collider, one per hand, drawn in the 3D preview (green clear, red touching the portrait).
    const tips=[],tipPos={x:0,y:0,z:0,r:0};
    function tipMesh(index){
      if(tips[index]||!THREE||!scene)return tips[index]||null;
      const mesh=new THREE.Mesh(new THREE.SphereGeometry(1,16,12),new THREE.MeshBasicMaterial({color:0x44ff88,wireframe:true,transparent:true,opacity:.7,depthTest:false}));
      mesh.renderOrder=999;mesh.frustumCulled=false;mesh.visible=false;mesh.name='WingWhiskerTipSphere';scene.add(mesh);tips[index]=mesh;return mesh;
    }
    let outlinePoints=null;
    function updateOutline(show,hands){ // The wing's tested vertices (world space), yellow; shown in Outline mode.
      if(!THREE||!scene)return;
      if(!outlinePoints){
        const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.BufferAttribute(new Float32Array(2*400*3),3));
        outlinePoints=new THREE.Points(g,new THREE.PointsMaterial({color:0xffd23a,size:4,sizeAttenuation:false,depthTest:false,transparent:true}));
        outlinePoints.renderOrder=998;outlinePoints.frustumCulled=false;outlinePoints.name='WingWhiskerOutlinePoints';scene.add(outlinePoints);
      }
      let n=0;const arr=outlinePoints.geometry.attributes.position.array;
      if(show)for(const h of hands){
        if(!h.outlinePts||!h.mesh)continue;
        const e=h.mesh.matrixWorld.elements;
        for(let k=0;k<h.outlineCount&&n<800;k++,n++){
          const x=h.outlinePts[k*3],y=h.outlinePts[k*3+1],z=h.outlinePts[k*3+2];
          arr[n*3]=e[0]*x+e[4]*y+e[8]*z+e[12];arr[n*3+1]=e[1]*x+e[5]*y+e[9]*z+e[13];arr[n*3+2]=e[2]*x+e[6]*y+e[10]*z+e[14];
        }
      }
      outlinePoints.geometry.setDrawRange(0,n);outlinePoints.geometry.attributes.position.needsUpdate=n>0;outlinePoints.visible=n>0;
    }
    function updateTips(){
      const W=global.HobunjiWingWhisker,s=M.getSettings(),show=!!(W&&M.inspectAll&&s.whisker.enabled&&THREE&&scene&&el('wskTipShow')?.checked);
      const all=(W&&M.inspectAll&&s.whisker.enabled&&THREE&&scene)?M.inspectAll():[];
      updateOutline(s.whisker.mode==='outline'&&!!el('wskTipShow')?.checked,all);
      const hands=show&&s.whisker.mode==='spine'?all:[];let used=0;
      for(const h of hands){
        if(!h.whisker||!h.spine||!h.root||!W.tipSphere(h.root,h.mesh,h.spine,h.whisker.fraction,s.whisker,tipPos))continue;
        const m=tipMesh(used++);if(!m)break;
        m.position.set(tipPos.x,tipPos.y,tipPos.z);m.scale.setScalar(Math.max(1e-4,tipPos.r));
        m.material.color.setHex(h.whisker.contact?0xff4a3a:0x44ff88);m.visible=true;
      }
      for(let i=used;i<tips.length;i++)if(tips[i]&&tips[i].visible)tips[i].visible=false;
    }
    let lastDraw=-Infinity,lastText='';
    function update(now){
      applyPreview(now);
      updateTips(); // Every frame: the sphere follows the hand.
      if(now-lastDraw<120)return;lastDraw=now;
      const snap=M.inspect(),s=M.getSettings();
      let text;
      if(!snap){text='No Kenkari wing hand is attached to the preview rig (pick a Kenkari or Rakako\'an character).';ctx.clearRect(0,0,canvas.width,canvas.height);}
      else{
        const pxy=proj(VIEW.xy,0),pzy=proj(VIEW.zy,xyW+gap);
        ctx.clearRect(0,0,canvas.width,canvas.height);
        drawWing(snap,snap.source,null,'rgba(200,210,230,.25)',pxy,0);drawWing(snap,snap.source,null,'rgba(200,210,230,.25)',pzy,2);
        drawWing(snap,snap.current,'rgba(72,136,170,.55)','rgba(20,30,40,.9)',pxy,0);drawWing(snap,snap.current,'rgba(72,136,170,.55)','rgba(20,30,40,.9)',pzy,2);
        ctx.strokeStyle='#ffb020';ctx.lineWidth=1.5;ctx.beginPath();
        for(let x=VIEW.xy.x0;x<=VIEW.xy.x1;x+=.05){const [px,py]=pxy(x,M.curveY(x));if(x===VIEW.xy.x0)ctx.moveTo(px,py);else ctx.lineTo(px,py);}ctx.stroke();
        const [nx,ny]=pxy(s.cutCurve.from[0],s.cutCurve.from[1]);ctx.fillStyle='#ff3b30';ctx.beginPath();ctx.arc(nx,ny,3.5,0,6.283);ctx.fill();
        ctx.strokeStyle='#2f7bf0';ctx.lineWidth=1.5;ctx.beginPath();
        for(let y=VIEW.zy.y0;y<=VIEW.zy.y1;y+=.05){const [px,py]=pzy(M.spineZ(y),y);if(y===VIEW.zy.y0)ctx.moveTo(px,py);else ctx.lineTo(px,py);}ctx.stroke();
        const names=s.keys.map(k=>k.name);
        const describe=h=>{
          const side=/^left/.test(h.name)?'Left':/^right/.test(h.name)?'Right':'Hand';
          const blend=h.a===h.b?names[h.a]+' 100%':names[h.a]+' '+Math.round((1-h.t)*100)+'% → '+names[h.b]+' '+Math.round(h.t*100)+'%';
          const w=h.whisker?(h.whisker.contact?'touches art at '+Math.round(h.whisker.fraction*100)+'%':'clear')+' → wing '+Math.round(h.whisker.ratio*100)+'% (target '+Math.round(h.whisker.target*100)+'%)':(s.whisker.enabled?'waiting for portrait (distance rule)':'whisker off (distance rule)');
          return side+': '+w+' · key '+blend+' · length '+Math.round(h.scale*100)+'% · reach '+(Number.isFinite(h.reach)?h.reach.toFixed(2):'—');
        };
        const hands=(M.inspectAll?M.inspectAll():[snap]).sort((a,b)=>a.name<b.name?-1:1);
        text='Whisker (spine vs portrait art)\n'+hands.map(describe).join('\n')+'\nKey reaches: '+s.keys.map(k=>k.name+' '+k.reach.toFixed(2)).join(' · ');
      }
      if(text!==lastText){lastText=text;el('wskStatus').textContent=text;} // Compare first: unchanged writes still queue mutation records.
    }
    return {update,read,write};
  }
  global.HobunjiWingShapeKeyAuthor={mount};
})(typeof window==='undefined'?globalThis:window);
