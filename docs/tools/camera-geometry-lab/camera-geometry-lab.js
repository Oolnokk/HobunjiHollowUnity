// Camera-relative geometry experiments. No authored rig or gameplay state is saved here.
(function(global){
  'use strict';
  const YAWS=[0,90,180,270], PITCHES=[-60,0,60]; // Circular yaw and clamped elevation blend grid.
  const FIELDS=['x','y','z','rx','ry','rz','scale']; // Parent-space translations, local Euler rotations (degrees), uniform scale.
  const neutral=()=>[0,0,0,0,0,0,1];
  const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
  const wrap=n=>((n%360)+360)%360;
  const smooth=t=>t*t*(3-2*t);
  function interval(t,d){ // Hold each endpoint for its deadzone, then smoothly interpolate.
    d=clamp(d,0,.49);
    return smooth(clamp((t-d)/(1-2*d),0,1));
  }
  function weights(yaw,pitch,yawDead,pitchDead){
    const y=wrap(yaw)/90, a=Math.floor(y), b=(a+1)%4;
    const p=(clamp(pitch,-60,60)+60)/60, c=Math.min(1,Math.floor(p)), d=c+1;
    const u=interval(y-a,yawDead/90),v=interval(p-c,pitchDead/60);
    return [[c*4+a,(1-u)*(1-v)],[c*4+b,u*(1-v)],[d*4+a,(1-u)*v],[d*4+b,u*v]];
  }
  function blend(frames,yaw,pitch,yawDead,pitchDead){
    const out=[0,0,0,0,0,0,0];
    for(const [key,w] of weights(yaw,pitch,yawDead,pitchDead)){
      if(!w)continue;
      const frame=frames[key]||neutral();
      for(let j=0;j<7;j++)out[j]+=frame[j]*w;
    }
    return out;
  }
  // Shoulder/wing maths and the runtime effect live in js/camera-relative-hand-geometry.js
  // (shared by the game and every hand preview tool); this lab only configures it.
  const shared=()=>global.HobunjiCameraRelativeHandGeometry;
  // Presets own the complete comparison state; camera position, outfit and saved keyframes stay untouched.
  const PRESETS=Object.freeze({
    stencil:{label:'Original geometry + stencil',geometry:false,shoulder:false,wing:false,mask:true,method:'stencil',portrait:true},
    fragment:{label:'Original geometry + GPU mask',geometry:false,shoulder:false,wing:false,mask:true,method:'fragment',portrait:true},
    unmasked:{label:'Original geometry — no overwear mask',geometry:false,shoulder:false,wing:false,mask:false,method:'stencil',portrait:true},
    raw:{label:'Raw wings — no mask or portrait',geometry:false,shoulder:false,wing:false,mask:false,method:'stencil',portrait:false},
    game:{label:'Current game geometry',geometry:true,shoulder:true,wing:true,mask:true,method:'stencil',portrait:true},
    tilt:{label:'Shoulder tilt only',geometry:true,shoulder:true,wing:false,mask:false,method:'stencil',portrait:true},
    deform:{label:'Wing deformation only',geometry:true,shoulder:false,wing:true,mask:false,method:'stencil',portrait:true},
    contour:{label:'Rig-space flattening (no stencil)',geometry:false,shoulder:false,wing:false,mask:false,method:'stencil',portrait:true,flatten:true},
    articulated:{label:'Articulated wing (no stencil)',geometry:false,shoulder:false,wing:false,mask:false,method:'stencil',portrait:true,articulate:true},
    combined:{label:'Articulated wing + rig-space flattening',geometry:false,shoulder:false,wing:false,mask:false,method:'stencil',portrait:true,articulate:true,flatten:true},
    volumes:{label:'3D mask volumes (blend flat)',geometry:false,shoulder:false,wing:false,mask:false,method:'stencil',portrait:true,volumes:true}
  });
  const DEFAULT_PRESET='stencil'; // Start with the user's preferred original geometry and stencil.
  function mount({THREE,three,host,renderer,scene}){
    if(!host)return null;
    host.innerHTML='<div class="field"><label for="labPreset"><strong>Comparison preset</strong></label><select id="labPreset">'+
      Object.entries(PRESETS).map(([key,p])=>'<option value="'+key+'">'+p.label+'</option>').join('')+
      '<option value="custom">Custom settings</option></select><div class="small">Switch between the first two presets to compare the same wing shape using stencil or GPU masking.</div></div>'+
      '<div class="lab-row"><label><input type="checkbox" id="labMaskVolumes"> Show 3D mask volumes</label><label>Show <select id="labVolumeFaces"><option value="both">Both</option><option value="active">Active face only</option><option value="front">Front (cyan)</option><option value="back">Rear (orange)</option></select></label></div>'+
      '<div class="lab-row"><label><input type="checkbox" id="labVolumeClip"> Flatten geometry inside active volume</label></div>'+
      '<div class="lab-grid"><label>Front depth<input type="range" id="labFrontDepth" min=".025" max="2" step=".025" value=".25"><output id="labFrontDepthOut">.25</output></label><label>Front Z offset<input type="range" id="labFrontOffset" min="-1" max="1" step=".025" value=".125"><output id="labFrontOffsetOut">.125</output></label>'+
      '<label>Rear depth<input type="range" id="labBackDepth" min=".025" max="2" step=".025" value=".5"><output id="labBackDepthOut">.5</output></label><label>Rear Z offset<input type="range" id="labBackOffset" min="-1" max="1" step=".025" value="0"><output id="labBackOffsetOut">0</output></label></div>'+
      '<label>Volume blend width (portrait widths)<input type="range" id="labVolumeFeather" min=".005" max=".25" step=".005" value=".04"><output id="labVolumeFeatherOut">.04</output></label>'+
      '<div id="labVolumeStatus" class="small">Depth is total thickness; Z offset is center, in portrait widths. Positive Z points toward the character front. Vertices blend toward the far boundary; no hard clipping.</div>'+
      '<h2>Camera controls</h2>'+
      '<div class="small">Experimental transforms on the actual preview rig. Auto-orbit crosses every yaw seam; pause or drag to inspect a transition. No gameplay or fitting data is changed by these controls. The shoulder and far-wing sections tune the shared runtime effect (js/camera-relative-hand-geometry.js) that the game and the hand preview tools apply; change its DEFAULTS there to ship new values.</div>'+
      '<div class="lab-row"><label><input type="checkbox" id="labOrbit" checked> Auto-rotate</label><label><input type="checkbox" id="labSweep"> Sweep elevation</label><label title="The game turns every portrait character so it is never drawn within this many degrees of edge-on (PerpRotation, game.movement.perpRotDeadzoneDeg)."><input type="checkbox" id="labDeadzone" checked> Game facing deadzone</label></div>'+
      '<div class="lab-grid"><label>Orbit speed (°/s)<input id="labSpeed" type="range" min="-90" max="90" value="25"><output id="labSpeedOut"></output></label><label>Elevation (°)<input id="labElevation" type="range" min="-60" max="60" value="0"><output id="labElevationOut"></output></label>'+
      '<label>Yaw deadzone (°)<input id="labYawDead" type="range" min="0" max="40" value="8"><output id="labYawDeadOut"></output></label><label>Elevation deadzone (°)<input id="labPitchDead" type="range" min="0" max="26" value="5"><output id="labPitchDeadOut"></output></label></div>'+
      '<pre id="labStatus" role="status" aria-live="off">Waiting for runtime rig…</pre>'+
      '<details id="labAdvanced"><summary>Advanced geometry and masking controls</summary>'+
      '<h2>Occlusion isolation</h2><div class="lab-row"><label><input type="checkbox" id="labEnabled" checked> Apply camera geometry</label><label><input type="checkbox" id="labKeyframes"> Apply custom geometry keyframes</label></div><div class="lab-row"><label><input type="checkbox" id="labStencil" checked> Overwear mask</label><label>Mask method <select id="labMaskMethod"><option value="stencil">Original stencil</option><option value="fragment">GPU fragment mask (experimental)</option></select></label><label><input type="checkbox" id="labPortrait" checked> Portrait color + depth</label></div>'+
      '<div class="small">GPU mode renders the same live clothing alpha once to a screen-sized mask texture, then both wing materials discard covered fragments. Select it for original geometry automatically; WebGL lab only. The stencil remains available for A/B comparison. Timing below is CPU submission time, not GPU completion.</div>'+
      '<div class="small">Independent of Apply experiment. Uncheck shoulder tilt and far-wing deformation above/below to isolate the original mesh. Hide portrait color/depth to see the full wing without changing the anatomical solve; the stencil can still operate independently. No gameplay settings are changed.</div>'+

      '<h2>Experimental articulated wing</h2><div class="lab-row"><label><input type="checkbox" id="labArticulate"> Two-bone wing skinning</label><label><input type="checkbox" id="labContour"> Rig-space clothing contour</label></div><label>Hem blend (rig units)<input type="range" id="labContourFeather" min=".005" max=".15" step=".005" value=".035"><output id="labContourFeatherOut">0.035</output></label><label>Arm-edge coverage (fraction of sleeve depth)<input type="range" id="labSleeveCoverage" min=".15" max="1" step=".05" value=".7"><output id="labSleeveCoverageOut">0.7</output></label><div class="small">Automatic weights on the original GLB. The combined preset bends the wing, then uses the visible front or rear portrait&#39;s own hem. A cached GLB-local distance from the arm-bone edge protects the drooping feather tips even when the arm rotates or bends. Front view flattens only the foreground edge; rear view tucks both edges. The coverage slider controls how far toward the feather tips the effect reaches. No stencil.</div>'+
      '<h2>Shoulder target experiment</h2><div class="lab-row"><label><input type="checkbox" id="labShoulder" checked> Behind portrait</label><label>Side <select id="labSide"><option value="both">Both</option><option value="left">Left</option><option value="right">Right</option></select></label></div>'+
      '<div class="lab-grid"><label>Clearance (rig units)<input id="labClearance" type="range" min="0" max=".06" step=".001" value=".012"><output id="labClearanceOut"></output></label><label>Grazing transition (°)<input id="labGrazing" type="range" min="1" max="45" value="15"><output id="labGrazingOut"></output></label><label>Maximum target travel (rig units)<input id="labMaxShift" type="range" min="0" max=".10" step=".001" value=".035"><output id="labMaxShiftOut"></output></label><label>Maximum hand tilt (°)<input id="labMaxTilt" type="range" min="0" max="30" step="1" value="10"><output id="labMaxTiltOut"></output></label></div>'+
      '<div class="small">Tilts the already-posed hand around its existing wrist toward the corrected shoulder direction. Does not reset hand height, grip, pose, or scale. Target travel and tilt are capped; the shoulder may remain visible when a cap is reached. At edge-on, it blends back to the authored target.</div>'+
      '<h2>Far wing behind portrait</h2><div class="lab-row"><label><input type="checkbox" id="labWing" checked> Keep far wing behind portrait</label><label>Flatten where <select id="labWingMode"><option value="overwear">under overwear shape</option><option value="band">whole far end</option></select></label><label><input type="checkbox" id="labWingPauldron" checked> + pauldrons</label></div>'+
      '<div class="lab-grid"><label>Clearance (world units)<input id="labWingClearance" type="range" min="0" max=".05" step=".001" value=".006"><output id="labWingClearanceOut"></output></label><label>Hand-to-wing blend (fraction of wing)<input id="labWingBand" type="range" min="0" max=".8" step=".01" value=".2"><output id="labWingBandOut"></output></label><label>Wing start offset (model Y)<input id="labWingStart" type="range" min="-.1" max=".2" step=".005" value="0"><output id="labWingStartOut"></output></label><label>Edge-on flatten band (°)<input id="labWingGrazing" type="range" min="1" max="45" value="12"><output id="labWingGrazingOut"></output></label><label>Overwear margin (portrait px)<input id="labWingMargin" type="range" min="0" max="20" step="1" value="2"><output id="labWingMarginOut"></output></label><label>Overwear edge feather (portrait px)<input id="labWingFeather" type="range" min="0" max="20" step="1" value="4"><output id="labWingFeatherOut"></output></label></div>'+
      '<div class="small">Moves only the body-coloured wing continuation of GLB hands (kenkari parrot hand) along the portrait normal, to the side of the portrait facing away from the camera. In overwear mode only the parts that sit over the worn overwear (plus pauldrons when ticked) (as seen from the camera, front or back art) flatten; the rest keeps its modelled shape. Without overwear nothing flattens; "whole far end" mode flattens regardless. Near edge-on it flattens into the plane rather than switching sides.</div>'+
      '<h2>Geometry keyframes</h2><label>Rig object<select id="labTarget"><option value="">Waiting for rig…</option></select></label>'+
      '<div class="lab-row"><label>Yaw key<select id="labYaw"><option value="0">Front 0°</option><option value="1">Side +90°</option><option value="2">Back 180°</option><option value="3">Side −90°</option></select></label><label>Elevation key<select id="labPitch"><option value="0">Below −60°</option><option value="1" selected>Level 0°</option><option value="2">Above +60°</option></select></label><button id="labJump" type="button">View key</button></div>'+
      '<div class="lab-grid" id="labFields"></div><div class="lab-row"><button id="labResetKey" type="button">Reset key</button><button id="labResetTarget" type="button">Reset target</button><button id="labExport" type="button">Export JSON</button><button id="labImport" type="button">Import JSON</button><input id="labFile" type="file" accept=".json,application/json" hidden></div>'+
      '<div id="labMessage" class="small" role="status"></div></details>';
    const el=id=>host.querySelector('#'+id);
    const numeric=id=>Number(el(id).value);
    const frames=new Map(), objects=new Map(); // Per named rig path, sparse directional keyframes; no per-frame geometry scans.
    const fieldInputs=FIELDS.map((name,i)=>{
      const label=document.createElement('label');label.textContent=['Move X','Move Y','Move Z','Rotate X (°)','Rotate Y (°)','Rotate Z (°)','Scale'][i];
      const input=document.createElement('input');input.type='number';input.step=i<3?'.005':i===6?'.05':'1';
      input.min=i===6?'.05':i<3?'-2':'-180';input.max=i===6?'5':i<3?'2':'180';
      label.append(input);el('labFields').append(label);return input;
    });
    const key=()=>numeric('labPitch')*4+numeric('labYaw');
    const selected=()=>el('labTarget').value;
    function readKey(){const f=frames.get(selected())?.[key()]||neutral();fieldInputs.forEach((input,i)=>{input.value=f[i];input.disabled=!selected();});}
    function writeKey(){if(!selected())return;const f=fieldInputs.map((input,i)=>clamp(Number(input.value)|| (i===6?1:0),+input.min,+input.max));const set=frames.get(selected())||{};set[key()]=f;frames.set(selected(),set);}
    fieldInputs.forEach(input=>input.addEventListener('input',writeKey));
    for(const id of ['labTarget','labYaw','labPitch'])el(id).onchange=readKey;
    el('labResetKey').onclick=()=>{const set=frames.get(selected());if(set)delete set[key()];readKey();};
    el('labResetTarget').onclick=()=>{frames.delete(selected());readKey();};
    for(const id of ['labSpeed','labElevation','labYawDead','labPitchDead','labClearance','labGrazing','labMaxShift','labMaxTilt','labWingClearance','labWingBand','labWingStart','labWingGrazing','labWingMargin','labWingFeather']){
      const update=()=>el(id+'Out').textContent=el(id).value;
      el(id).addEventListener('input',update);update();
    }
    el('labElevation').oninput=()=>{three.rotX=numeric('labElevation')*Math.PI/180;};
    el('labJump').onclick=()=>{el('labOrbit').checked=false;el('labSweep').checked=false;
      three.rotY=-YAWS[numeric('labYaw')]*Math.PI/180;three.rotX=PITCHES[numeric('labPitch')]*Math.PI/180;
      el('labElevation').value=PITCHES[numeric('labPitch')];el('labElevationOut').textContent=el('labElevation').value;};
    // Choosing a preset resets only comparison parameters, not orbit, wardrobe, or authored keys.
    const geometryDefaults={labClearance:.012,labGrazing:15,labMaxShift:.035,labMaxTilt:10,labWingClearance:.006,labWingBand:.2,labWingStart:0,labWingGrazing:12,labWingMargin:2,labWingFeather:4,labContourFeather:.035,labSleeveCoverage:.7};
    function applyPreset(key){
      const p=PRESETS[key];
      if(!p){el('labAdvanced').open=true;return;}
      el('labPreset').value=key;
      el('labEnabled').checked=p.geometry;el('labShoulder').checked=p.shoulder;el('labWing').checked=p.wing;
      el('labStencil').checked=p.mask;el('labPortrait').checked=p.portrait;el('labMaskMethod').value=p.method;
      el('labArticulate').checked=!!p.articulate;el('labContour').checked=!!p.flatten;el('labVolumeClip').checked=!!p.volumes;
      el('labKeyframes').checked=false;el('labWingMode').value='overwear';el('labSide').value='both';el('labWingPauldron').checked=true;
      for(const [id,value] of Object.entries(geometryDefaults)){el(id).value=value;el(id+'Out').textContent=el(id).value;}
    }
    el('labPreset').onchange=()=>applyPreset(el('labPreset').value);
    // Direct edits never leave the dropdown falsely claiming a named preset.
    for(const id of ['labEnabled','labShoulder','labWing','labStencil','labPortrait','labMaskMethod','labKeyframes','labArticulate','labContour','labWingMode','labSide','labWingPauldron',...Object.keys(geometryDefaults)]){
      el(id).addEventListener('input',()=>{el('labPreset').value='custom';});
    }
    el('labMaskMethod').onchange=()=>{if(el('labMaskMethod').value==='fragment'){el('labEnabled').checked=false;el('labKeyframes').checked=false;}el('labStencil').checked=true;el('labPreset').value='custom';};
    for(const id of ['labContourFeather','labSleeveCoverage'])el(id).addEventListener('input',()=>el(id+'Out').textContent=el(id).value);
    for(const id of ['labArticulate','labContour'])el(id).addEventListener('change',()=>{if(el(id).checked){el('labEnabled').checked=false;el('labKeyframes').checked=false;el('labStencil').checked=false;}});
    applyPreset(DEFAULT_PRESET);
    function settings(){return {yawDead:numeric('labYawDead'),pitchDead:numeric('labPitchDead'),clearance:numeric('labClearance'),grazing:numeric('labGrazing'),maxShift:numeric('labMaxShift'),maxTilt:numeric('labMaxTilt'),shoulder:el('labShoulder').checked,side:el('labSide').value,
      wing:el('labWing').checked,wingClearance:numeric('labWingClearance'),wingBand:numeric('labWingBand'),wingStart:numeric('labWingStart'),wingGrazing:numeric('labWingGrazing'),wingMode:el('labWingMode').value,wingPauldron:el('labWingPauldron').checked,wingMargin:numeric('labWingMargin'),wingFeather:numeric('labWingFeather')};}
    el('labExport').onclick=()=>{
      const data={version:1,settings:settings(),targets:Object.fromEntries(frames)};
      const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
      const a=document.createElement('a');a.href=url;a.download='camera-geometry-blend.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    };
    el('labImport').onclick=()=>el('labFile').click();
    el('labFile').onchange=async()=>{
      try{
        const file=el('labFile').files[0];if(!file)return;if(file.size>1000000)throw Error('File too large');
        const data=JSON.parse(await file.text());if(data.version!==1||!data.targets||typeof data.targets!=='object')throw Error('Unsupported blend file');
        const next=new Map();
        for(const [path,set] of Object.entries(data.targets)){
          if(!set||typeof set!=='object')throw Error('Invalid target');
          const parsed={};for(const [k,f] of Object.entries(set)){
            if(!/^(?:[0-9]|1[01])$/.test(k)||!Array.isArray(f)||f.length!==7||!f.every(Number.isFinite))throw Error('Invalid keyframe');
            parsed[k]=f.map((n,i)=>clamp(n,+fieldInputs[i].min,+fieldInputs[i].max));
          }next.set(path,parsed);
        }
        const s=data.settings||{};
        for(const [id,prop] of [['labYawDead','yawDead'],['labPitchDead','pitchDead'],['labClearance','clearance'],['labGrazing','grazing'],['labMaxShift','maxShift'],['labMaxTilt','maxTilt'],['labWingClearance','wingClearance'],['labWingBand','wingBand'],['labWingStart','wingStart'],['labWingGrazing','wingGrazing'],['labWingMargin','wingMargin'],['labWingFeather','wingFeather']]){
          if(Number.isFinite(s[prop])){const input=el(id);input.value=clamp(s[prop],+input.min,+input.max);el(id+'Out').textContent=input.value;}
        }
        if(typeof s.shoulder==='boolean')el('labShoulder').checked=s.shoulder;
        if(typeof s.wing==='boolean')el('labWing').checked=s.wing;
        if(['overwear','band'].includes(s.wingMode))el('labWingMode').value=s.wingMode;
        if(typeof s.wingPauldron==='boolean')el('labWingPauldron').checked=s.wingPauldron;
        if(['both','left','right'].includes(s.side))el('labSide').value=s.side;
        frames.clear();for(const [p,set] of next)frames.set(p,set);el('labPreset').value='custom';el('labKeyframes').checked=true;el('labEnabled').checked=true;el('labMaskMethod').value='stencil';readKey();el('labMessage').textContent='Imported experimental transforms. Unmatched object paths remain inactive.';
      }catch(e){el('labMessage').textContent='Import failed: '+e.message;}
      finally{el('labFile').value='';}
    };
    let last=0,lastScan=-Infinity,lastStatus=-Infinity,root=null,rig=null,signature='',configured='';
    const maskVolumes=scene?global.HobunjiMaskVolumePreview?.create(THREE,scene,renderer):null; // Cached deformed face volumes plus local-depth atlas.
    for(const id of ['labFrontDepth','labFrontOffset','labBackDepth','labBackOffset','labVolumeFeather'])el(id).addEventListener('input',()=>el(id+'Out').textContent=el(id).value);
    el('labVolumeClip').addEventListener('change',()=>{if(el('labVolumeClip').checked)applyPreset('volumes');else el('labPreset').value='custom';});
    const articulated=global.HobunjiArticulatedWingPreview?.create(THREE); // Detached skin proxies and one cached contour texture.
    let lastWingResult={active:false,reason:'not selected'};
    const fragment=renderer&&scene?global.HobunjiOverwearFragmentPreview?.create(THREE,renderer):null; // One shared mask per lab frame.
    const cpuAverages=new Map(); // Separate running CPU submission averages for each comparison mode.
    let lastMaskResult={active:false,reason:'not selected',calls:0},lastDrawCalls=0,lastCpuMs=0,lastMethod='off';
    const cameraLocal=new THREE.Vector3(),cameraWorld=new THREE.Vector3(),cameraDirection=new THREE.Vector3();
    const rotation=new THREE.Quaternion(),euler=new THREE.Euler(); // Shared scratch rotation for transient keyframe transforms.
    function configureShared(s,enabled){
      // The lab's sliders drive the same module the game and preview tools use.
      const patch={enabled,shoulder:{enabled:s.shoulder,side:s.side,clearance:s.clearance,grazing:s.grazing,maxShift:s.maxShift,maxTilt:s.maxTilt},
        wing:{enabled:s.wing,mode:s.wingMode,pauldron:s.wingPauldron,clearance:s.wingClearance,band:s.wingBand,start:s.wingStart,grazing:s.wingGrazing,margin:s.wingMargin,feather:s.wingFeather}};
      const key=JSON.stringify(patch);
      if(key!==configured){configured=key;shared()?.configure(patch);}
    }
    function scan(now){
      if(root!==three.rigRoot||rig!==three.avatarModel?.userData?.proceduralHandRig){root=three.rigRoot;rig=three.avatarModel?.userData?.proceduralHandRig;lastScan=-Infinity;}
      if(now-lastScan<750)return;lastScan=now;
      const next=new Map();
      function visit(node,path){
        if(node!==root&&(node.isMesh||node.isGroup||node.isBone)&&node.name)next.set(path,node);
        const counts=new Map();
        for(const child of node.children||[]){
          const name=child.name||child.type||'object',i=counts.get(name)||0;counts.set(name,i+1);
          visit(child,path+'/'+name+'#'+i);
        }
      }
      if(root)visit(root,'');
      objects.clear();for(const [p,node] of next)objects.set(p,node);
      const current=[...next.keys()].join('\n');if(current===signature)return;signature=current;
      const old=selected();el('labTarget').replaceChildren(new Option('Select a rig object',''));
      for(const [path,node] of next)el('labTarget').append(new Option(node.name+'  ·  '+path.split('/').slice(-2,-1).join(''),path));
      if(next.has(old))el('labTarget').value=old;
      else{const hand=[...next].find(([,node])=>node.name==='left_hand_visual');if(hand)el('labTarget').value=hand[0];}
      readKey();
    }
    readKey();
    // The game never draws a portrait character near edge-on: the player body
    // composer and NPC walkers clamp the rendered yaw out of a deadzone around
    // each camera perpendicular (js/perp-rotation.js). Use that same authority,
    // so the orbit only shows facings the game can show. Lab camera sits on +Z,
    // so the view bearing is 0 and the rig's own yaw is the raw target.
    const facingState={localPerpsOnly:true},labPerps=[Math.PI/2,-Math.PI/2];
    let perpReady=false,renderedYaw=0;
    function facingYaw(raw){
      const perp=global.PerpRotation;
      if(!el('labDeadzone').checked||!perp?.perpClamp)return raw;
      if(!perpReady){perp.init({angleDiff:(a,b)=>Math.atan2(Math.sin(a-b),Math.cos(a-b))});perpReady=true;}
      return perp.perpClamp(facingState,Math.atan2(Math.sin(raw),Math.cos(raw)),labPerps).effectiveTarget;
    }
    function render(now,draw,prepare){ // prepare: the page's pre-render pose solve (RuntimeFrameScheduler checkpoint), run after facing and before any experiment.
      now=Number.isFinite(now)?now:performance.now();
      const dt=last?Math.min(.05,Math.max(0,(now-last)/1000)):0;last=now;
      if(el('labOrbit').checked&&!three.drag)three.rotY=wrap((three.rotY+numeric('labSpeed')*Math.PI/180*dt)*180/Math.PI)*Math.PI/180;
      if(el('labSweep').checked&&!three.drag){three.rotX=Math.sin(now/3500)*Math.PI/3;el('labElevation').value=Math.round(three.rotX*180/Math.PI);el('labElevationOut').textContent=el('labElevation').value;}
      renderedYaw=facingYaw(three.rotY);
      three.group.rotation.set(three.rotX,renderedYaw,0);
      prepare?.(); // Hands are solved for this facing first; experiments below then modify that solved pose for this draw only.
      scan(now);
      const avatar=three.avatarModel;
      if(!avatar||!root){maskVolumes?.update(null);draw();return;}
      const plane=avatar.userData?.neckRig?.skinnedPlane||global.PNGPlaneAvatar?.portraitFaceMeshes?.(avatar)?.[0]||avatar; // Live portrait-plane basis, not camera yaw alone.
      plane.updateWorldMatrix(true,false);three.camera.updateWorldMatrix(true,false);
      three.camera.getWorldPosition(cameraWorld);cameraLocal.copy(cameraWorld);plane.worldToLocal(cameraLocal);
      cameraDirection.copy(cameraLocal).normalize();
      const yaw=wrap(Math.atan2(cameraDirection.x,cameraDirection.z)*180/Math.PI);
      const pitch=Math.asin(clamp(cameraDirection.y,-1,1))*180/Math.PI;
      const s=settings(),wantsVolume=el('labVolumeClip').checked,articulate=!wantsVolume&&el('labArticulate').checked,flatten=!wantsVolume&&el('labContour').checked,wantsWing=articulate||flatten;
      const wantsFragment=!wantsVolume&&!wantsWing&&el('labStencil').checked&&el('labMaskMethod').value==='fragment';
      const enabled=el('labEnabled').checked&&!wantsVolume&&!wantsFragment&&!wantsWing,restore=[]; // Compare with original geometry, never double-mask a deformed wing.
      const diagnostics=[]; // Per-frame values are only shown at the existing throttled status update.
      let geometryCount=0,wingReport=null,stencilDelta=0; // Capture the actual proxy before the finally block removes it.
      configureShared(s,enabled);
      const portraitMaterials=new Map(); // Restore the original color/depth flags after every isolated draw.
      const priorStencil=avatar.userData.hobunjiPreviewDisableOverwearStencil;
      avatar.userData.hobunjiPreviewDisableOverwearStencil=wantsVolume||!el('labStencil').checked;
      try{
        if(!el('labPortrait').checked)for(const mesh of global.PNGPlaneAvatar?.portraitFaceMeshes?.(avatar)||[]){
          for(const mat of [].concat(mesh.material||[])){
            if(!mat||portraitMaterials.has(mat))continue;
            portraitMaterials.set(mat,[mat.colorWrite,mat.depthWrite]);
            mat.colorWrite=false;mat.depthWrite=false; // Keep face geometry available to the independent stencil and shoulder solver.
          }
        }
        if(el('labKeyframes').checked&&!wantsVolume&&!wantsFragment&&!wantsWing)for(const [path,set] of frames){
          const node=objects.get(path);if(!node||!node.parent||!Object.keys(set).length)continue;
          const v=blend(set,yaw,pitch,s.yawDead,s.pitchDead);
          if(v.every((n,i)=>Math.abs(n-(i===6?1:0))<1e-9))continue;
          restore.push([node,node.position.clone(),node.quaternion.clone(),node.scale.clone()]);
          node.position.x+=v[0];node.position.y+=v[1];node.position.z+=v[2];
          euler.set(v[3]*Math.PI/180,v[4]*Math.PI/180,v[5]*Math.PI/180);
          node.quaternion.multiply(rotation.setFromEuler(euler));node.scale.multiplyScalar(v[6]);node.updateMatrix();geometryCount++;
        }
        // Update volumes outside the timed experiment. Extra overlay draws are
        // excluded from performance comparisons while the toggle is on.
        const showVolumes=el('labMaskVolumes').checked;
        const volumeResult=maskVolumes?.update(avatar,{visible:showVolumes,enabled:wantsVolume,selection:el('labVolumeFaces').value,
          frontDepth:numeric('labFrontDepth'),frontOffset:numeric('labFrontOffset'),backDepth:numeric('labBackDepth'),backOffset:numeric('labBackOffset'),feather:numeric('labVolumeFeather'),camera:three.camera,rig});
        if(now-lastStatus>200)el('labVolumeStatus').textContent=(showVolumes||wantsVolume)?'Mask volumes: '+(volumeResult?.reason||'preview module unavailable'):'Depth is total thickness; Z offset is center, in portrait widths. Positive Z points toward the character front.';
        const sampleDiagnostics=now-lastStatus>200; // Sample stencil counters only on the existing debug refresh.
        const stencilBefore=sampleDiagnostics?(rig?.getDebug?.()?.overwearOcclusion?.maskedDraws??0):0;
        const start=performance.now(); // CPU submission only; no synchronous GPU readback.
        lastWingResult=wantsWing?(articulated?.prepare(avatar,rig,scene,{articulate,flatten,feather:numeric('labContourFeather'),coverage:numeric('labSleeveCoverage'),camera:three.camera})||{active:false,reason:'Preview module unavailable'}):{active:false,reason:'not selected'};
        if(wantsWing)avatar.userData.hobunjiPreviewDisableOverwearStencil=true;
        lastMaskResult=wantsFragment?(fragment?.prepare(avatar,rig,scene,three.camera)||{active:false,reason:'preview module unavailable',calls:0}):{active:false,reason:'not selected',calls:0};
        if(lastMaskResult.active)avatar.userData.hobunjiPreviewDisableOverwearStencil=true;
        draw(); // Shoulder tilt and far wing are applied inside the draw by the shared module, over this pose.
        lastDrawCalls=renderer?.info?.render?.calls??0;
        lastCpuMs=performance.now()-start;
        if(sampleDiagnostics)stencilDelta=(rig?.getDebug?.()?.overwearOcclusion?.maskedDraws??0)-stencilBefore;
        if(wantsWing&&lastWingResult.active&&now-lastStatus>200)wingReport=articulated.inspect();
        lastMethod=wantsVolume?(volumeResult?.active?'volumes':'volumes inactive'):wantsWing?(lastWingResult.active?(articulate?(flatten?'combined':'articulated'):'contour'):'wing pending'):lastMaskResult.active?'fragment':el('labStencil').checked?'stencil':'off';
        if(!showVolumes){const old=cpuAverages.get(lastMethod);cpuAverages.set(lastMethod,old===undefined?lastCpuMs:old*.9+lastCpuMs*.1);}
      }finally{
        maskVolumes?.finish();
        articulated?.finish();
        fragment?.finish();
        global.HobunjiOverwearHandOcclusion?.finish?.();
        for(const [mat,[color,depth]] of portraitMaterials){mat.colorWrite=color;mat.depthWrite=depth;}
        if(priorStencil===undefined)delete avatar.userData.hobunjiPreviewDisableOverwearStencil;
        else avatar.userData.hobunjiPreviewDisableOverwearStencil=priorStencil;
        for(let i=restore.length-1;i>=0;i--){const [node,p,q,scale]=restore[i];node.position.copy(p);node.quaternion.copy(q);node.scale.copy(scale);node.updateMatrix();}
        // Restore the exact animated transforms, not a newly generated idle pose.
        for(const [node] of restore)node.updateMatrixWorld(true);
      }
      if(rig&&now-lastStatus>200){ // Inspect the actual CPU vertex buffers even with all experiments disabled.
        const module=shared(),hand=rig.getDebug?.(),dbg=hand?.cameraGeometry;
        const vertices=module?.inspectWingVertices?.(rig);
        if(wantsWing)diagnostics.push('Experimental wing: '+lastWingResult.reason+' · source GLB unchanged (proxy diagnostics below)');
        diagnostics.push('Comparison mode: '+lastMethod.toUpperCase()+' · '+(wantsFragment?lastMaskResult.reason:'mask '+(hand?.overwearOcclusion?.status||'none'))+' · stencil wing draws this sample '+stencilDelta);
        diagnostics.push('Draw submissions: '+lastDrawCalls+' scene + '+lastMaskResult.calls+' mask = '+(lastDrawCalls+lastMaskResult.calls)+' · CPU '+lastCpuMs.toFixed(2)+' ms'+(el('labMaskVolumes').checked?' (overlay included; average paused)':''));
        diagnostics.push('CPU rolling averages: '+['stencil','fragment','volumes','contour','articulated','combined','off'].map(k=>k+' '+(cpuAverages.has(k)?cpuAverages.get(k).toFixed(2)+' ms':'—')).join(' | '));
        diagnostics.push('Portrait color/depth: '+(el('labPortrait').checked?'ON':'OFF')+' · bicep bypass threshold '+(100*(module?.getSettings?.()?.bicepThresholdRatio??0)).toFixed(0)+'%');
        for(const side of ['left','right']){
          const v=vertices?.[side],ratio=dbg?.retractingBicepRatio?.[side];
          const w=wingReport?.[side];
          if(w)diagnostics.push(side.toUpperCase()+' PROXY: '+w.vertices+' indexed wing vertices · '+w.skinned+' moved by bones · '+w.flattened+' predicted flattened · '+w.protectedTips+' protected tips · shader hooks '+w.shaderHooks+' · unsupported '+w.unsupported);
          diagnostics.push(side.toUpperCase()+' SOURCE: '+(v?v.changed+'/'+v.total+' vertices changed · max Δ '+v.maxDelta.toFixed(6):'no wing buffer')+
            ' · tilt '+(dbg?.tilt?.[side]??0).toFixed(2)+'° · bicep '+(Number.isFinite(ratio)?(100*ratio).toFixed(1)+'%':'n/a')+
            (dbg?.bicepSuppressed?.[side]?' (bypassed)':'')+(dbg?.free?.[side]===false?' · gripping':''));
        }
      }
      if(now-lastStatus>200){
        lastStatus=now;
        const active=weights(yaw,pitch,s.yawDead,s.pitchDead).filter(([,w])=>w>.001).map(([k,w])=>YAWS[k%4]+'°/'+PITCHES[Math.floor(k/4)]+'° '+Math.round(w*100)+'%').join(' · ');
        const orbit=wrap(-three.rotY*180/Math.PI),shown=wrap(-renderedYaw*180/Math.PI);
        const text='Orbit '+orbit.toFixed(1)+'°'+(Math.abs(((orbit-shown+540)%360)-180)>.05?' → game facing clamps to '+shown.toFixed(1)+'°':'')+'\nCamera yaw '+yaw.toFixed(1)+'° · elevation '+pitch.toFixed(1)+'°\nBlend: '+active+'\n'+(enabled?'Camera geometry active':'Camera geometry OFF')+' · '+(el('labKeyframes').checked&&!wantsFragment&&!wantsWing?'custom keyframes ON':'custom keyframes OFF')+' · '+geometryCount+' transformed object(s)\nShared module: '+(shared()?'js/camera-relative-hand-geometry.js':'NOT LOADED')+'\n'+diagnostics.join('\n')+'\n'+objects.size+' selectable rig objects';
        if(el('labStatus').textContent!==text)el('labStatus').textContent=text; // Compare first: unchanged writes still queue mutation records.
      }
    }
    const api={render,three};
    global.HobunjiCameraGeometryLab.active=api; // Headless/diagnostic access to the mounted preview.
    return api;
  }
  global.HobunjiCameraGeometryLab={mount,weights,blend,PRESETS,DEFAULT_PRESET};
})(typeof window==='undefined'?globalThis:window);
