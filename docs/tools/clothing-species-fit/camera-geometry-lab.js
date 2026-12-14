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
  function shoulderDepth(z,planeZ,facing,clearance,grazing){
    // Normal depth is continuous at edge-on, with an explicit transition band.
    const amount=smooth(clamp(Math.abs(facing)/Math.max(.0001,Math.sin(grazing*Math.PI/180)),0,1));
    const destination=planeZ-Math.sign(facing)*clearance;
    return z+(destination-z)*amount;
  }
  function boundedShoulderDepth(z,planeZ,facing,clearance,grazing,maxShift){
    // The first trial snapped any existing anchor depth to the opposite side.
    // Limit total travel, not just clearance, to prevent a large lever arm.
    return z+clamp(shoulderDepth(z,planeZ,facing,clearance,grazing)-z,-maxShift,maxShift);
  }
  function farWingDistance(d,facing,clearance,grazing,weight){
    // Signed portrait-plane distance for one wing vertex. facing>0 means the
    // camera is on the plane's +normal side. Fully weighted vertices always end
    // on the far side (never drawn over the portrait). Near edge-on they flatten
    // into the plane instead of flipping sides, so the transition is continuous.
    const side=facing>0?Math.min(d,-clearance):Math.max(d,clearance);
    const amount=smooth(clamp(Math.abs(facing)/Math.max(.0001,Math.sin(grazing*Math.PI/180)),0,1));
    return d+(side*amount-d)*clamp(weight,0,1);
  }
  function farWingWeight(y,start,end){ // 0 at the exposed hand end, 1 across the far (portrait-covered) wing.
    return end>start?smooth(clamp((y-start)/(end-start),0,1)):(y>=start?1:0);
  }
  function mount({THREE,three,host,standalone}){
    if(!host)return null;
    host.hidden=!standalone;
    if(!standalone){
      const open=document.createElement('button');open.type='button';open.textContent='Open Camera Geometry Lab';
      open.onclick=()=>global.open(location.pathname+'?geometryLab=1','_blank','noopener');
      host.before(open);return null;
    }
    document.body.classList.add('camera-lab-mode');
    document.querySelector('h1').textContent='Camera Geometry Lab';
    host.innerHTML='<h2>Camera-relative blend space</h2>'+
      '<div class="small">Experimental transforms on the actual preview rig. Auto-orbit crosses every yaw seam; pause or drag to inspect a transition. No gameplay or fitting data is changed by these controls.</div>'+
      '<div class="lab-row"><label><input type="checkbox" id="labEnabled" checked> Apply experiment</label><label><input type="checkbox" id="labOrbit" checked> Auto-rotate</label><label><input type="checkbox" id="labSweep"> Sweep elevation</label><label title="The game turns every portrait character so it is never drawn within this many degrees of edge-on (PerpRotation, game.movement.perpRotDeadzoneDeg)."><input type="checkbox" id="labDeadzone" checked> Game facing deadzone</label></div>'+
      '<div class="lab-grid"><label>Orbit speed (°/s)<input id="labSpeed" type="range" min="-90" max="90" value="25"><output id="labSpeedOut"></output></label><label>Elevation (°)<input id="labElevation" type="range" min="-60" max="60" value="0"><output id="labElevationOut"></output></label>'+
      '<label>Yaw deadzone (°)<input id="labYawDead" type="range" min="0" max="40" value="8"><output id="labYawDeadOut"></output></label><label>Elevation deadzone (°)<input id="labPitchDead" type="range" min="0" max="26" value="5"><output id="labPitchDeadOut"></output></label></div>'+
      '<h2>Shoulder target experiment</h2><div class="lab-row"><label><input type="checkbox" id="labShoulder" checked> Behind portrait</label><label>Side <select id="labSide"><option value="both">Both</option><option value="left">Left</option><option value="right">Right</option></select></label></div>'+
      '<div class="lab-grid"><label>Clearance (rig units)<input id="labClearance" type="range" min="0" max=".06" step=".001" value=".012"><output id="labClearanceOut"></output></label><label>Grazing transition (°)<input id="labGrazing" type="range" min="1" max="45" value="15"><output id="labGrazingOut"></output></label><label>Maximum target travel (rig units)<input id="labMaxShift" type="range" min="0" max=".10" step=".001" value=".035"><output id="labMaxShiftOut"></output></label><label>Maximum hand tilt (°)<input id="labMaxTilt" type="range" min="0" max="30" step="1" value="10"><output id="labMaxTiltOut"></output></label></div>'+
      '<div class="small">Tilts the already-posed hand around its existing wrist toward the corrected shoulder direction. Does not reset hand height, grip, pose, or scale. Target travel and tilt are capped; the shoulder may remain visible when a cap is reached. At edge-on, it blends back to the authored target.</div>'+
      '<h2>Far wing behind portrait</h2><div class="lab-row"><label><input type="checkbox" id="labWing" checked> Keep far wing behind portrait</label><label>Flatten where <select id="labWingMode"><option value="overwear">under overwear shape</option><option value="band">whole far end</option></select></label><label><input type="checkbox" id="labWingPauldron" checked> + pauldrons</label></div>'+
      '<div class="lab-grid"><label>Clearance (world units)<input id="labWingClearance" type="range" min="0" max=".05" step=".001" value=".006"><output id="labWingClearanceOut"></output></label><label>Hand-to-wing blend (fraction of wing)<input id="labWingBand" type="range" min="0" max=".8" step=".01" value=".2"><output id="labWingBandOut"></output></label><label>Wing start offset (model Y)<input id="labWingStart" type="range" min="-.1" max=".2" step=".005" value="0"><output id="labWingStartOut"></output></label><label>Edge-on flatten band (°)<input id="labWingGrazing" type="range" min="1" max="45" value="12"><output id="labWingGrazingOut"></output></label><label>Overwear margin (portrait px)<input id="labWingMargin" type="range" min="0" max="20" step="1" value="2"><output id="labWingMarginOut"></output></label><label>Overwear edge feather (portrait px)<input id="labWingFeather" type="range" min="0" max="20" step="1" value="4"><output id="labWingFeatherOut"></output></label></div>'+
      '<div class="small">Moves only the body-coloured wing continuation of GLB hands (kenkari parrot hand) along the portrait normal, to the side of the portrait facing away from the camera. In overwear mode only the parts that sit over the worn overwear (plus pauldrons when ticked) (as seen from the camera, front or back art) flatten; the rest keeps its modelled shape. Without overwear it falls back to the whole far end. Near edge-on it flattens into the plane rather than switching sides.</div>'+
      '<h2>Geometry keyframes</h2><label>Rig object<select id="labTarget"><option value="">Waiting for rig…</option></select></label>'+
      '<div class="lab-row"><label>Yaw key<select id="labYaw"><option value="0">Front 0°</option><option value="1">Side +90°</option><option value="2">Back 180°</option><option value="3">Side −90°</option></select></label><label>Elevation key<select id="labPitch"><option value="0">Below −60°</option><option value="1" selected>Level 0°</option><option value="2">Above +60°</option></select></label><button id="labJump" type="button">View key</button></div>'+
      '<div class="lab-grid" id="labFields"></div><div class="lab-row"><button id="labResetKey" type="button">Reset key</button><button id="labResetTarget" type="button">Reset target</button><button id="labExport" type="button">Export JSON</button><button id="labImport" type="button">Import JSON</button><input id="labFile" type="file" accept=".json,application/json" hidden></div>'+
      '<pre id="labStatus" role="status" aria-live="off">Waiting for runtime rig…</pre><div id="labMessage" class="small" role="status"></div>';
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
        frames.clear();for(const [p,set] of next)frames.set(p,set);readKey();el('labMessage').textContent='Imported experimental transforms. Unmatched object paths remain inactive.';
      }catch(e){el('labMessage').textContent='Import failed: '+e.message;}
      finally{el('labFile').value='';}
    };
    let last=0,lastScan=-Infinity,lastStatus=-Infinity,root=null,rig=null,signature='';
    const cameraLocal=new THREE.Vector3(),cameraWorld=new THREE.Vector3(),cameraDirection=new THREE.Vector3();
    const scratch=new THREE.Vector3(),rotation=new THREE.Quaternion(),euler=new THREE.Euler(); // Shared scratch vectors and rotation for transient geometry transforms.
    const oldTarget=new THREE.Vector3(),newTarget=new THREE.Vector3(),oldDirection=new THREE.Vector3(),newDirection=new THREE.Vector3(); // Shoulder ray endpoints and directions in socket-parent space.
    const tilt=new THREE.Quaternion(),identity=new THREE.Quaternion(); // Relative rotation, never an absolute hand orientation.
    function shoulderExperiment(side,plane,s,restore,diagnostics){
      if(s.side!=='both'&&s.side!==side)return false;
      const socket=rig?.group?.getObjectByName(side+'_hand_socket');
      if(!socket?.parent||!rig.parent||!rig.copySolvedShoulderForPreview?.(side,oldTarget))return false;
      // Read the shoulder from the last canonical solve, then convert the point
      // from the actual rig parent to portrait space. Only portrait-local Z moves.
      rig.parent.localToWorld(oldTarget);
      scratch.copy(oldTarget);plane.worldToLocal(scratch);
      const originalZ=scratch.z;
      scratch.z=boundedShoulderDepth(originalZ,0,cameraDirection.z,s.clearance,s.grazing,s.maxShift);
      const dz=scratch.z-originalZ;
      newTarget.copy(scratch);plane.localToWorld(newTarget);
      socket.parent.worldToLocal(oldTarget);socket.parent.worldToLocal(newTarget);
      oldDirection.copy(oldTarget).sub(socket.position);
      newDirection.copy(newTarget).sub(socket.position);
      if(oldDirection.lengthSq()<1e-10||newDirection.lengthSq()<1e-10)return false;
      oldDirection.normalize();newDirection.normalize();
      tilt.setFromUnitVectors(oldDirection,newDirection);
      const angle=2*Math.acos(clamp(Math.abs(tilt.w),0,1));
      const maxTilt=s.maxTilt*Math.PI/180;
      if(angle>maxTilt&&angle>1e-8)tilt.slerp(identity,1-maxTilt/angle).normalize();
      const actualAngle=2*Math.acos(clamp(Math.abs(tilt.w),0,1));
      // Keep the existing pose and calibration. Only the relative rotation is
      // applied before draw, and restored afterwards. Never call useIdlePose.
      if(actualAngle>1e-8){
        restore.push([socket,socket.position.clone(),socket.quaternion.clone(),socket.scale.clone()]);
        socket.quaternion.premultiply(tilt);socket.updateMatrix();
      }
      diagnostics.push(side+': target ΔZ '+dz.toFixed(3)+' · tilt '+(actualAngle*180/Math.PI).toFixed(1)+'° · wrist Y '+socket.position.y.toFixed(3)+' (unchanged)');
      return true;
    }
    // Per wing mesh: untouched source positions and per-vertex far-end weights.
    // Positions are rewritten from the source each frame, so nothing accumulates;
    // disabling the experiment writes the source back once.
    const wingStates=new Map(),wingMatrix=new THREE.Matrix4(),wingNormal=new THREE.Vector3(),wingOrigin=new THREE.Vector3(),wingLocalD=new THREE.Vector3(),wingLocalMove=new THREE.Vector3(),wingNormalMatrix=new THREE.Matrix3(),wingTransposed=new THREE.Matrix3();
    let wingList=[]; // Refreshed by the throttled rig scan, never traversed per frame.
    function keratinTopY(mesh){
      // GLTFLoader splits the parrot hand into per-material meshes that share one
      // vertex buffer, so bounding boxes cannot separate digits from wing. Use the
      // highest vertex the keratin (digit) primitive's own index references.
      let top=-Infinity;
      for(const sibling of mesh.parent?.children||[]){
        const materials=Array.isArray(sibling.material)?sibling.material:[sibling.material];
        if(!sibling.isMesh||!materials.some(m=>m?.userData?.hobunjiHandRole==='keratin'))continue;
        const pos=sibling.geometry?.getAttribute?.('position'),index=sibling.geometry?.getIndex?.();if(!pos)continue;
        const count=index?index.count:pos.count;
        for(let i=0;i<count;i++)top=Math.max(top,pos.getY(index?index.getX(i):i));
      }
      if(Number.isFinite(top))return top;
      let trim=null;for(let n=mesh;n&&!trim;n=n.parent)trim=n.userData?.parrotBodyShellTrim||null;
      return Number.isFinite(trim?.maxShellY)?trim.maxShellY:null;
    }
    function wingState(mesh,s){
      const position=mesh.geometry.getAttribute('position');
      let state=wingStates.get(mesh);
      if(!state||state.position!==position){
        const source=Float32Array.from(position.array);let maxY=-Infinity;
        for(let i=0;i<position.count;i++)maxY=Math.max(maxY,source[i*3+1]);
        state={mesh,position,source,maxY,baseStart:keratinTopY(mesh),weights:new Float32Array(position.count),settingsKey:'',dirty:false};
        wingStates.set(mesh,state);
      }
      const key=s.wingStart+'|'+s.wingBand;
      if(state.settingsKey!==key){
        state.settingsKey=key;
        const start=(state.baseStart??state.maxY)+s.wingStart, end=start+Math.max(0,state.maxY-start)*s.wingBand;
        for(let i=0;i<position.count;i++)state.weights[i]=state.baseStart==null?0:farWingWeight(state.source[i*3+1],start,end);
        state.start=start;
      }
      return state;
    }
    function restoreWing(state){
      if(!state.dirty)return;
      state.position.array.set(state.source);state.position.needsUpdate=true;state.dirty=false;
    }
    // Overwear coverage: the worn overwear's own alpha (front and behind art,
    // baked once per avatar the same way the game's wing stencil mask is),
    // grown by a margin and feathered, sampled where the camera ray through a
    // wing vertex meets the portrait plane.
    const overwear={avatar:null,extras:'',status:'none',front:null,back:null,width:0,height:0,key:'',grids:null};
    const wingPlaneMatrix=new THREE.Matrix4(),wingPlaneInverse=new THREE.Matrix4();
    function alphaMask(canvas,mirror){
      const w=canvas.width,h=canvas.height,data=canvas.getContext('2d',{willReadFrequently:true}).getImageData(0,0,w,h).data,out=new Float32Array(w*h);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++)out[y*w+x]=data[(y*w+(mirror?w-1-x:x))*4+3]>=89?1:0; // Same .35 alpha cutoff as the game's overwear mask.
      return out;
    }
    function separable(src,w,h,r,max){ // Square max (dilate) or box mean (feather): one X pass, then one Y pass.
      if(r<=0)return src;
      const pass=(a,dx,dy)=>{
        const b=new Float32Array(w*h);
        for(let y=0;y<h;y++)for(let x=0;x<w;x++){
          let acc=0;
          for(let k=-r;k<=r;k++){
            const xx=x+k*dx,yy=y+k*dy,v=xx<0||yy<0||xx>=w||yy>=h?0:a[yy*w+xx];
            acc=max?Math.max(acc,v):acc+v;
          }
          b[y*w+x]=max?acc:acc/(2*r+1);
        }
        return b;
      };
      return pass(pass(src,1,0),0,1);
    }
    function overwearGrids(s){
      const key=s.wingMargin+'|'+s.wingFeather;
      if(overwear.status!=='ready')return null;
      if(overwear.key!==key){
        const g=m=>m&&separable(separable(m,overwear.width,overwear.height,Math.round(s.wingMargin),true),overwear.width,overwear.height,Math.round(s.wingFeather),false);
        overwear.grids={front:g(overwear.front),back:g(overwear.back)};overwear.key=key;
      }
      return overwear.grids;
    }
    async function bakeOverwear(avatar,extras){
      overwear.avatar=avatar;overwear.extras=extras.join(',');overwear.status='baking';overwear.front=overwear.back=overwear.grids=null;overwear.key='';
      const profile=avatar.userData?.rigAvatarProfile,source=avatar.userData?.sourceCanvas,preview=global.NpcAvatarPreview;
      try{
        if(!profile||!source?.width||!preview?.renderProfileToCanvas)throw Error('overwear compositor unavailable');
        const bake=async view=>{
          const canvas=document.createElement('canvas');canvas.width=source.width;canvas.height=source.height;
          await preview.renderProfileToCanvas(canvas,profile,{forceEyesOpen:true,onlyOverwear:true,overwearExtras:extras,portraitView:view});
          if(canvas.hobunjiOverwearOnly!==true)throw Error('overwear-only render unavailable'); // Never treat the whole body as overwear.
          return canvas;
        };
        const [front,back]=await Promise.all([bake('front'),avatar.userData?.backCanvas?bake('behind'):null]);
        if(overwear.avatar!==avatar||overwear.extras!==extras.join(','))return;
        overwear.width=front.width;overwear.height=front.height;
        overwear.front=alphaMask(front,false);
        overwear.back=back?alphaMask(back,true):overwear.front; // Behind art is mirrored onto the same plane coordinates.
        overwear.status=overwear.front.some(v=>v)||overwear.back.some(v=>v)?'ready':'empty';
      }catch(error){if(overwear.avatar===avatar&&overwear.extras===extras.join(','))overwear.status='failed: '+String(error?.message||error).slice(0,80);}
    }
    function sampleGrid(grid,px,py){
      const w=overwear.width,h=overwear.height;if(!grid||!(px>=0&&py>=0&&px<=w-1&&py<=h-1))return 0;
      const x0=Math.floor(px),y0=Math.floor(py),x1=Math.min(w-1,x0+1),y1=Math.min(h-1,y0+1),fx=px-x0,fy=py-y0;
      return (grid[y0*w+x0]*(1-fx)+grid[y0*w+x1]*fx)*(1-fy)+(grid[y1*w+x0]*(1-fx)+grid[y1*w+x1]*fx)*fy;
    }
    function farWingExperiment(plane,s,diagnostics){
      const meshes=wingList;
      if(!meshes.length)return 0;
      // Plane normal and origin in world space; distances are measured in world
      // units so portrait-local scale cannot change the clearance.
      wingNormal.set(0,0,1).transformDirection(plane.matrixWorld);
      plane.getWorldPosition(wingOrigin);
      const facing=scratch.copy(cameraWorld).sub(wingOrigin).normalize().dot(wingNormal);
      const avatar=three.avatarModel;
      const extras=s.wingPauldron?['pauldron']:[];
      if(s.wingMode==='overwear'&&avatar&&(overwear.avatar!==avatar||overwear.extras!==extras.join(',')))bakeOverwear(avatar,extras);
      const grids=s.wingMode==='overwear'?overwearGrids(s):null,grid=grids&&(facing>=0?grids.front:grids.back);
      const modelW=Number(avatar?.userData?.portraitModelWidth)||1,modelH=Number(avatar?.userData?.portraitModelHeight)||1;
      if(grid)wingPlaneInverse.copy(plane.matrixWorld).invert();
      let moved=0,maxFront=-Infinity,covered=0;
      for(const mesh of meshes){
        const state=wingState(mesh,s);if(state.baseStart==null)continue;
        mesh.updateWorldMatrix(true,false);
        // d(v)=dot(M·v-O,n)=dot(v,Mᵀn)+dot(M.t-O,n); move v by M⁻¹(n·Δd).
        wingNormalMatrix.setFromMatrix4(mesh.matrixWorld);
        wingLocalD.copy(wingNormal).applyMatrix3(wingTransposed.copy(wingNormalMatrix).transpose());
        const e=mesh.matrixWorld.elements;
        const offset=(e[12]-wingOrigin.x)*wingNormal.x+(e[13]-wingOrigin.y)*wingNormal.y+(e[14]-wingOrigin.z)*wingNormal.z;
        wingMatrix.copy(mesh.matrixWorld).invert();wingNormalMatrix.setFromMatrix4(wingMatrix);
        wingLocalMove.copy(wingNormal).applyMatrix3(wingNormalMatrix);
        const src=state.source,out=state.position.array,w=state.weights;
        if(grid)wingPlaneMatrix.multiplyMatrices(wingPlaneInverse,mesh.matrixWorld);
        const m=wingPlaneMatrix.elements;
        out.set(src);
        for(let i=0;i<w.length;i++){
          if(!w[i])continue;
          const j=i*3,d=src[j]*wingLocalD.x+src[j+1]*wingLocalD.y+src[j+2]*wingLocalD.z+offset;
          let weight=w[i];
          if(grid){
            // Vertex in portrait-local space, then along the camera ray onto z=0.
            const x=m[0]*src[j]+m[4]*src[j+1]+m[8]*src[j+2]+m[12],y=m[1]*src[j]+m[5]*src[j+1]+m[9]*src[j+2]+m[13],z=m[2]*src[j]+m[6]*src[j+1]+m[10]*src[j+2]+m[14];
            const dz=cameraLocal.z-z,t=Math.abs(dz)>1e-6?cameraLocal.z/dz:0,hx=cameraLocal.x+(x-cameraLocal.x)*t,hy=cameraLocal.y+(y-cameraLocal.y)*t;
            const ok=t>0&&Number.isFinite(hx)&&Number.isFinite(hy);
            weight*=sampleGrid(grid,((ok?hx:x)/modelW+.5)*overwear.width-.5,(.5-(ok?hy:y)/modelH)*overwear.height-.5);
            if(weight>.5)covered++;
          }
          const delta=farWingDistance(d,facing,s.wingClearance,s.wingGrazing,weight)-d;
          if(weight>=.999)maxFront=Math.max(maxFront,Math.sign(facing)*(d+delta));
          if(!delta)continue;
          out[j]+=wingLocalMove.x*delta;out[j+1]+=wingLocalMove.y*delta;out[j+2]+=wingLocalMove.z*delta;moved++;
        }
        state.position.needsUpdate=true;state.dirty=true;
      }
      diagnostics.push('far wing ('+(grid?'overwear shape, '+covered+' covered':s.wingMode==='overwear'?'whole far end; overwear '+overwear.status:'whole far end')+'): '+meshes.length+' mesh(es) · '+moved+' vertices moved · facing '+facing.toFixed(2)+' · nearest far-end vertex '+(Number.isFinite(maxFront)?maxFront.toFixed(4):'n/a')+' (≤0 = behind portrait)');
      return meshes.length;
    }
    function scan(now){
      if(root!==three.rigRoot||rig!==three.avatarModel?.userData?.proceduralHandRig){root=three.rigRoot;rig=three.avatarModel?.userData?.proceduralHandRig;lastScan=-Infinity;}
      if(now-lastScan<750)return;lastScan=now;
      const next=new Map(),wings=[];
      function visit(node,path){
        if(node!==root&&(node.isMesh||node.isGroup||node.isBone)&&node.name)next.set(path,node);
        if(node.isMesh&&node.userData?.hobunjiPortraitOccludedWingLayer&&node.geometry?.getAttribute?.('position'))wings.push(node);
        const counts=new Map();
        for(const child of node.children||[]){
          const name=child.name||child.type||'object',i=counts.get(name)||0;counts.set(name,i+1);
          visit(child,path+'/'+name+'#'+i);
        }
      }
      if(root)visit(root,'');
      objects.clear();for(const [p,node] of next)objects.set(p,node);
      wingList=wings;const live=new Set(wings);
      for(const [mesh,state] of wingStates)if(!live.has(mesh)){restoreWing(state);wingStates.delete(mesh);}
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
    function render(now,draw){
      now=Number.isFinite(now)?now:performance.now();
      const dt=last?Math.min(.05,Math.max(0,(now-last)/1000)):0;last=now;
      if(el('labOrbit').checked&&!three.drag)three.rotY=wrap((three.rotY+numeric('labSpeed')*Math.PI/180*dt)*180/Math.PI)*Math.PI/180;
      if(el('labSweep').checked&&!three.drag){three.rotX=Math.sin(now/3500)*Math.PI/3;el('labElevation').value=Math.round(three.rotX*180/Math.PI);el('labElevationOut').textContent=el('labElevation').value;}
      renderedYaw=facingYaw(three.rotY);
      three.group.rotation.set(three.rotX,renderedYaw,0);
      scan(now);
      const avatar=three.avatarModel;
      if(!avatar||!root){draw();return;}
      const plane=avatar.userData?.neckRig?.skinnedPlane||global.PNGPlaneAvatar?.portraitFaceMeshes?.(avatar)?.[0]||avatar; // Live portrait-plane basis, not camera yaw alone.
      plane.updateWorldMatrix(true,false);three.camera.updateWorldMatrix(true,false);
      three.camera.getWorldPosition(cameraWorld);cameraLocal.copy(cameraWorld);plane.worldToLocal(cameraLocal);
      cameraDirection.copy(cameraLocal).normalize();
      const yaw=wrap(Math.atan2(cameraDirection.x,cameraDirection.z)*180/Math.PI);
      const pitch=Math.asin(clamp(cameraDirection.y,-1,1))*180/Math.PI;
      const s=settings(),enabled=el('labEnabled').checked,restore=[];
      const diagnostics=[]; // Per-frame values are only shown at the existing throttled status update.
      let correctedCount=0,geometryCount=0;
      try{
        if(enabled&&s.shoulder&&rig){
          for(const side of ['left','right'])if(shoulderExperiment(side,plane,s,restore,diagnostics))correctedCount++;
        }
        if(enabled)for(const [path,set] of frames){
          const node=objects.get(path);if(!node||!node.parent||!Object.keys(set).length)continue;
          const v=blend(set,yaw,pitch,s.yawDead,s.pitchDead);
          if(v.every((n,i)=>Math.abs(n-(i===6?1:0))<1e-9))continue;
          restore.push([node,node.position.clone(),node.quaternion.clone(),node.scale.clone()]);
          node.position.x+=v[0];node.position.y+=v[1];node.position.z+=v[2];
          euler.set(v[3]*Math.PI/180,v[4]*Math.PI/180,v[5]*Math.PI/180);
          node.quaternion.multiply(rotation.setFromEuler(euler));node.scale.multiplyScalar(v[6]);node.updateMatrix();geometryCount++;
        }
        // Last: measure the wing against the final (tilted/keyframed) hand pose.
        if(enabled&&s.wing){three.group.updateMatrixWorld(true);farWingExperiment(plane,s,diagnostics);}
        else for(const state of wingStates.values())restoreWing(state);
        draw();
      }finally{
        for(let i=restore.length-1;i>=0;i--){const [node,p,q,scale]=restore[i];node.position.copy(p);node.quaternion.copy(q);node.scale.copy(scale);node.updateMatrix();}
        // Restore the exact animated transforms, not a newly generated idle pose.
        for(const [node] of restore)node.updateMatrixWorld(true);
      }
      if(now-lastStatus>200){
        lastStatus=now;
        const active=weights(yaw,pitch,s.yawDead,s.pitchDead).filter(([,w])=>w>.001).map(([k,w])=>YAWS[k%4]+'°/'+PITCHES[Math.floor(k/4)]+'° '+Math.round(w*100)+'%').join(' · ');
        const orbit=wrap(-three.rotY*180/Math.PI),shown=wrap(-renderedYaw*180/Math.PI);
        const text='Orbit '+orbit.toFixed(1)+'°'+(Math.abs(((orbit-shown+540)%360)-180)>.05?' → game facing clamps to '+shown.toFixed(1)+'°':'')+'\nCamera yaw '+yaw.toFixed(1)+'° · elevation '+pitch.toFixed(1)+'°\nBlend: '+active+'\n'+(enabled?'Experiment active':'BASELINE (all experiments off)')+' · '+geometryCount+' transformed object(s)\nShoulder solver: '+(correctedCount?correctedCount+' target(s) adjusted':s.shoulder&&enabled?'waiting for shoulder rig / hook':'off')+'\n'+diagnostics.join('\n')+'\n'+objects.size+' selectable rig objects';
        if(el('labStatus').textContent!==text)el('labStatus').textContent=text; // Compare first: unchanged writes still queue mutation records.
      }
    }
    const api={render,three,wingStates};
    global.HobunjiCameraGeometryLab.active=api; // Headless/diagnostic access to the mounted preview.
    return api;
  }
  global.HobunjiCameraGeometryLab={mount,weights,blend,shoulderDepth,boundedShoulderDepth,farWingDistance,farWingWeight};
})(typeof window==='undefined'?globalThis:window);
