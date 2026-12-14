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
      '<div class="lab-row"><label><input type="checkbox" id="labEnabled" checked> Apply experiment</label><label><input type="checkbox" id="labOrbit" checked> Auto-rotate</label><label><input type="checkbox" id="labSweep"> Sweep elevation</label></div>'+
      '<div class="lab-grid"><label>Orbit speed (°/s)<input id="labSpeed" type="range" min="-90" max="90" value="25"><output id="labSpeedOut"></output></label><label>Elevation (°)<input id="labElevation" type="range" min="-60" max="60" value="0"><output id="labElevationOut"></output></label>'+
      '<label>Yaw deadzone (°)<input id="labYawDead" type="range" min="0" max="40" value="8"><output id="labYawDeadOut"></output></label><label>Elevation deadzone (°)<input id="labPitchDead" type="range" min="0" max="26" value="5"><output id="labPitchDeadOut"></output></label></div>'+
      '<h2>Shoulder target experiment</h2><div class="lab-row"><label><input type="checkbox" id="labShoulder" checked> Behind portrait</label><label>Side <select id="labSide"><option value="both">Both</option><option value="left">Left</option><option value="right">Right</option></select></label></div>'+
      '<div class="lab-grid"><label>Clearance (rig units)<input id="labClearance" type="range" min="0" max=".06" step=".001" value=".012"><output id="labClearanceOut"></output></label><label>Grazing transition (°)<input id="labGrazing" type="range" min="1" max="45" value="15"><output id="labGrazingOut"></output></label><label>Maximum target travel (rig units)<input id="labMaxShift" type="range" min="0" max=".10" step=".001" value=".035"><output id="labMaxShiftOut"></output></label><label>Maximum hand tilt (°)<input id="labMaxTilt" type="range" min="0" max="30" step="1" value="10"><output id="labMaxTiltOut"></output></label></div>'+
      '<div class="small">Tilts the already-posed hand around its existing wrist toward the corrected shoulder direction. Does not reset hand height, grip, pose, or scale. Target travel and tilt are capped; the shoulder may remain visible when a cap is reached. At edge-on, it blends back to the authored target.</div>'+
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
    for(const id of ['labSpeed','labElevation','labYawDead','labPitchDead','labClearance','labGrazing','labMaxShift','labMaxTilt']){
      const update=()=>el(id+'Out').textContent=el(id).value;
      el(id).addEventListener('input',update);update();
    }
    el('labElevation').oninput=()=>{three.rotX=numeric('labElevation')*Math.PI/180;};
    el('labJump').onclick=()=>{el('labOrbit').checked=false;el('labSweep').checked=false;
      three.rotY=-YAWS[numeric('labYaw')]*Math.PI/180;three.rotX=PITCHES[numeric('labPitch')]*Math.PI/180;
      el('labElevation').value=PITCHES[numeric('labPitch')];el('labElevationOut').textContent=el('labElevation').value;};
    function settings(){return {yawDead:numeric('labYawDead'),pitchDead:numeric('labPitchDead'),clearance:numeric('labClearance'),grazing:numeric('labGrazing'),maxShift:numeric('labMaxShift'),maxTilt:numeric('labMaxTilt'),shoulder:el('labShoulder').checked,side:el('labSide').value};}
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
        for(const [id,prop] of [['labYawDead','yawDead'],['labPitchDead','pitchDead'],['labClearance','clearance'],['labGrazing','grazing'],['labMaxShift','maxShift'],['labMaxTilt','maxTilt']]){
          if(Number.isFinite(s[prop])){const input=el(id);input.value=clamp(s[prop],+input.min,+input.max);el(id+'Out').textContent=input.value;}
        }
        if(typeof s.shoulder==='boolean')el('labShoulder').checked=s.shoulder;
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
    function render(now,draw){
      now=Number.isFinite(now)?now:performance.now();
      const dt=last?Math.min(.05,Math.max(0,(now-last)/1000)):0;last=now;
      if(el('labOrbit').checked&&!three.drag)three.rotY=wrap((three.rotY+numeric('labSpeed')*Math.PI/180*dt)*180/Math.PI)*Math.PI/180;
      if(el('labSweep').checked&&!three.drag){three.rotX=Math.sin(now/3500)*Math.PI/3;el('labElevation').value=Math.round(three.rotX*180/Math.PI);el('labElevationOut').textContent=el('labElevation').value;}
      three.group.rotation.set(three.rotX,three.rotY,0);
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
        draw();
      }finally{
        for(let i=restore.length-1;i>=0;i--){const [node,p,q,scale]=restore[i];node.position.copy(p);node.quaternion.copy(q);node.scale.copy(scale);node.updateMatrix();}
        // Restore the exact animated transforms, not a newly generated idle pose.
        for(const [node] of restore)node.updateMatrixWorld(true);
      }
      if(now-lastStatus>200){
        lastStatus=now;
        const active=weights(yaw,pitch,s.yawDead,s.pitchDead).filter(([,w])=>w>.001).map(([k,w])=>YAWS[k%4]+'°/'+PITCHES[Math.floor(k/4)]+'° '+Math.round(w*100)+'%').join(' · ');
        el('labStatus').textContent='Camera yaw '+yaw.toFixed(1)+'° · elevation '+pitch.toFixed(1)+'°\nBlend: '+active+'\n'+(enabled?'Experiment active':'BASELINE (all experiments off)')+' · '+geometryCount+' transformed object(s)\nShoulder solver: '+(correctedCount?correctedCount+' target(s) adjusted':s.shoulder&&enabled?'waiting for shoulder rig / hook':'off')+'\n'+diagnostics.join('\n')+'\n'+objects.size+' selectable rig objects';
      }
    }
    return {render};
  }
  global.HobunjiCameraGeometryLab={mount,weights,blend,shoulderDepth,boundedShoulderDepth};
})(typeof window==='undefined'?globalThis:window);
