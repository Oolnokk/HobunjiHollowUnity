// Geometry-lab stance adapter. Read the game's authored poses and publish an
// actor-owned weapon holder to the ordinary procedural hand driver.
(function(global){
  'use strict';
  const STANCES=Object.freeze({
    free:{label:'Unarmed / free hands',tool:null},
    heavyWeapon:{label:'Heavy weapon',tool:'fishingspear'},
    lightWeapon:{label:'Light weapon',tool:'hatchet'},
    tool:{label:'Standard tool',tool:'pickshovel'},
    hoeTool:{label:'Hoe tool',tool:'bronzehoe'},
    topHeavyTool:{label:'Top-heavy tool',tool:'hatchet'},
    longHaftedTool:{label:'Long-hafted tool',tool:'fishingspear'},
    torchHold:{label:'Torch hold',tool:'torch'}
  });
  const TOOLS=Object.freeze({
    hatchet:['Hatchet','axe_hatchet.png','sweep'],
    fishingspear:['Fishing spear','harpoon_fishingspear.png','sweep'],
    plainsSword:['Plains sword','plains-sword.png','sweep'],
    pickshovel:['Pick-shovel','shovel_pickshovel.png','thrust'],
    bronzehoe:['Bronze hoe','hoe_bronzehoe.png','chop'],
    torch:['Torch','torch.png','sweep']
  });
  // Arm pose cycle: animate the arms through poses so occlusion can be judged while they move, not only at one
  // still stance. 'swing' loops the selected stance's attack (its weapon style's procedural windup/strike, baked
  // against the authored stance as Neutral, the way WeaponToolStances bakes a swing); 'stances' steps through every
  // stance including free hands; 'both' plays one swing per stance before advancing.
  const CYCLES=Object.freeze({off:'Off (still stance)',swing:'Loop attack swing',stances:'Step through stances',both:'Swing each stance in turn'});
  const SWING_WF=.16,SWING_SF=.28,SWING_HOLD=.12; // Game's default melee windup/strike fractions, plus a short post-strike hold.
  function create({THREE,docs,stanceSelect,toolSelect,status,hideWeapon,cycleSelect=null,cycleSeconds=null,cycleReadout=null}){
    const shared=global.SharedAttackPose,grips=global.HobunjiHandToolGrips,scale=global.HobunjiSpeciesPoseScale;
    let config=null,model=null,body=null,frame=null,holder=null,weapon=null,epoch=0,dirty=true,loading=false,error='';
    let stance='free',tool='hatchet',neckBaseYaw=0,neckBase=null,identity=null,gripState=null,actorRecord=null;
    const uprightView=new THREE.Quaternion(); // Scratch for isolating world-up from the lab's virtual camera orbit.
    const point=new THREE.Vector3(),sample=shared.createSample(); // Scratch shared across pose changes.
    const poseFrameCache={}; // Reuse the bound avatar's anatomical frame while a swing loops.
    const gripKeyframeCache={}; // Same canonical endpoint cache as the combat swing sampler.
    const timeline={totalS:1,wf:SWING_WF,sf:SWING_SF,hf:.5}; // Swing timing per cycle length (shared.swingTimeline).
    let cycle='off',cycleStart=performance.now(),pinnedProgress=null,baked=null,bakedKey='',lastStep=-1;
    function say(message){if(status.textContent!==message)status.textContent=message;}
    function addOptions(select,defs,label){
      for(const [key,value] of Object.entries(defs)){const opt=document.createElement('option');opt.value=key;opt.textContent=label(value);select.append(opt);}
    }
    addOptions(stanceSelect,STANCES,d=>d.label);addOptions(toolSelect,TOOLS,d=>d[0]);
    if(cycleSelect){addOptions(cycleSelect,CYCLES,d=>d);cycleSelect.value=cycle;}
    stanceSelect.value=stance;stanceSelect.disabled=true;toolSelect.value=tool;toolSelect.disabled=true;
    function disposeWeapon(){
      if(!weapon)return;
      weapon.removeFromParent();const plane=weapon.userData.toolPlane;
      plane.geometry.dispose();plane.material.map?.dispose();plane.material.dispose();weapon=null;
    }
    function clearClaims(){
      if(!model)return;
      scale.clearGripProjection(holder.position);
      const data=model.userData;
      if(data.proceduralHandToolHolder===holder){
        // Release actor-keyed resources before removing the holder claim.
        global.HobunjiDualWieldWeaponVisuals?.setCarriedPose?.(null,actorRecord);
        global.HobunjiDualWieldWeaponVisuals?.teardown?.(model);
        delete data.proceduralHandToolHolder;delete data.proceduralHandToolKey;
        delete data.proceduralHandGripContext;delete data.proceduralHandAnimationGrip;
        delete data.proceduralHandPreviewStance;
      }
      gripState=null;
    }
    function restoreBody(){
      if(frame)frame.rotation.y=0;
      if(neckBase)neckBase.rotation.y=neckBaseYaw;
    }
    function unbind(){
      ++epoch;loading=false;clearClaims();restoreBody();disposeWeapon();holder?.removeFromParent();
      model=body=frame=holder=neckBase=identity=actorRecord=null;dirty=true;error='';
    }
    function bind(nextModel,nextBody,nextFrame,speciesId,gender){
      unbind();model=nextModel;body=nextBody;frame=nextFrame;
      identity={speciesId,gender,rigScaleY:body.scale.y,animationGripState:null};
      actorRecord={avatarRoot:model}; // Shared per-avatar dual-wield cache identity.
      neckBase=model.userData.neckRig?.neckJoint||null;neckBaseYaw=neckBase?.rotation.y||0;
      holder=new THREE.Group();holder.name='GeometryLabStanceHolder';holder.visible=false;frame.add(holder);
      if(stance!=='free')void loadWeapon();else say('Free hands — normal procedural idle.');
    }
    async function loadWeapon(){
      const ticket=++epoch;loading=false;error='';clearClaims();disposeWeapon();restoreBody();
      if(holder)holder.visible=false;
      if(!holder||stance==='free'){dirty=true;return;}
      const selected=tool,definition=TOOLS[selected];loading=true;say('Loading '+definition[0]+'…');
      let texture=null;
      try{
        texture=await new THREE.TextureLoader().loadAsync(new URL('assets/toolsprites/'+definition[1],docs).href);
        if(ticket!==epoch){texture.dispose();return;}
        const surface=global.HobunjiSpritePngSurface;
        surface?.configureTexture?.(THREE,texture,'geometry-lab-stance');
        const height=.5*texture.image.height/texture.image.width;
        const material=surface?.makeMaterial?.(THREE,texture,'geometry-lab-stance',{side:THREE.DoubleSide})||
          new THREE.MeshBasicMaterial({map:texture,transparent:true,alphaTest:.001,side:THREE.DoubleSide});
        const plane=new THREE.Mesh(new THREE.PlaneGeometry(.5,height),material);
        plane.rotation.x=-Math.PI/2;plane.renderOrder=9;
        weapon=new THREE.Group();weapon.userData.toolPlane=plane;weapon.add(plane);
        grips.applyHeldItemPlacement(weapon,selected,'melee',identity); // Shared origin/scale handling.
        holder.add(weapon);dirty=true;
      }catch(e){if(ticket===epoch){if(weapon)disposeWeapon();else texture?.dispose();error=String(e?.message||e);say('Stance weapon failed: '+error);}else texture?.dispose();}
      finally{if(ticket===epoch)loading=false;}
    }
    function setStance(next){
      if(!STANCES[next])next='free';
      stance=next;stanceSelect.value=next;baked=null;toolSelect.disabled=next==='free'||next==='torchHold';
      if(STANCES[next].tool){tool=STANCES[next].tool;toolSelect.value=tool;}
      clearClaims();restoreBody();dirty=true;
      if(next==='free'){++epoch;loading=false;disposeWeapon();if(holder)holder.visible=false;say('Free hands — normal procedural idle.');}
      else void loadWeapon();
    }
    stanceSelect.addEventListener('change',()=>setStance(stanceSelect.value));
    toolSelect.addEventListener('change',()=>{if(TOOLS[toolSelect.value]){tool=toolSelect.value;baked=null;void loadWeapon();}});
    function setCycle(next){cycle=CYCLES[next]?next:'off';if(cycleSelect)cycleSelect.value=cycle;cycleStart=performance.now();lastStep=-1;dirty=true;}
    cycleSelect?.addEventListener('change',()=>setCycle(cycleSelect.value));
    const cycleLength=()=>Math.max(.5,Number(cycleSeconds?.value)||3); // Seconds per swing (and per stance step).
    // Cycle phase in [0,1) for the current step, and the step index; pinnedProgress freezes the swing (headless captures).
    function cyclePhase(now){
      const t=(now-cycleStart)/1000/cycleLength();
      return {step:Math.floor(t),phase:pinnedProgress??(t-Math.floor(t))};
    }
    function advanceStances(now){
      if(cycle!=='stances'&&cycle!=='both')return;
      const {step}=cyclePhase(now);if(step===lastStep)return;
      const keys=Object.keys(STANCES),first=lastStep<0;lastStep=step;
      if(first)return; // Start from the selected stance.
      setStance(keys[(keys.indexOf(stance)+1)%keys.length]);
    }
    function swingProgress(now){
      if(cycle!=='swing'&&cycle!=='both')return null;
      return cyclePhase(now).phase;
    }
    hideWeapon.addEventListener('change',()=>{if(weapon)weapon.visible=!hideWeapon.checked;dirty=true;});
    async function init(){
      try{
        const response=await fetch(new URL('config/combat/weapon-idle-stances.json',docs));
        if(!response.ok)throw Error('HTTP '+response.status);
        const data=await response.json();
        const fields=['x','y','z','pitch','yaw','roll','bodyYaw']; // Required authored pose channels.
        if(data.kind!=='hobunji_weapon_idle_stances'||!Object.keys(STANCES).filter(k=>k!=='free').every(k=>fields.every(f=>Number.isFinite(data.stances?.[k]?.[f]))))throw Error('Incomplete authored stance config');
        config=data.stances;dirty=true;stanceSelect.disabled=false;say('Free hands — authored stances ready.');
        // A still stance may have rendered while the shared reference portrait was loading.
        scale.ensureCanonicalGripFrame()?.then(ready=>{if(ready)dirty=true;});
      }catch(e){say('Stance config failed: '+String(e?.message||e));stanceSelect.disabled=true;}
    }
    function placeHolder(data,baseX,baseY,height){
      point.set(baseX+sample.x,baseY+sample.y,sample.z);
      scale.transformPosePoint(point,{cx:0,cy:Number(data.poseCentroidY??height/2),cz:0,floorY:0,baseY,
        speciesId:identity.speciesId,gender:identity.gender,rigScaleX:body.scale.x,rigScaleY:body.scale.y,modelHeight:height,
        armLength:Number(data.armLength)||.558,poseOrbitScale:data.poseOrbitAxes??data.poseOrbitScale,
        // Match gameplay anatomy. View-angle offsets are applied later by the wing rig,
        // so orbiting the lab camera never moves the weapon or its independent counterpart.
        gripAvatar:model,gripHolderPosition:holder.position,gripSpace:frame,
        gripPose:sample,gripToolKey:tool,gripContext:'melee'},poseFrameCache);
      holder.position.copy(point);holder.rotation.set(sample.pitchRad,sample.yawRad,sample.rollRad,'YXZ');holder.scale.setScalar(sample.scale);
    }
    function update(){
      const now=performance.now();
      advanceStances(now);
      if(cycleReadout){
        const text=cycle==='off'?'':'Cycle: '+STANCES[stance].label+(swingProgress(now)!=null&&stance!=='free'?' · swing '+Math.round(100*swingProgress(now))+'%':'');
        if(cycleReadout.textContent!==text)cycleReadout.textContent=text;
      }
      if(!model||!holder||stance==='free'||!weapon||!config||loading)return;
      const authored=config[stance];if(!authored)return;
      const progress=swingProgress(now);
      if(progress!=null){updateSwing(authored,progress);return;}
      // Still poses need no animation clock. Heavy shoulder rest is evaluated
      // on the live portrait each frame; the other stances only on changes.
      if(!dirty&&!authored.shoulderRested){
        // Keep the invisible idle offhand's carried pose fresh without re-sampling.
        global.HobunjiDualWieldWeaponVisuals?.setCarriedPose?.(authored,actorRecord);
        return;
      }
      const refreshGrip=dirty;dirty=false;
      const data=model.userData,definition=TOOLS[tool];
      shared.samplePose(sample,{neutral:authored},shared.STYLE_NEUTRAL_POSE[definition[2]],0,1,1,1);
      frame.rotation.y=sample.bodyYawRad;
      if(neckBase)neckBase.rotation.y=neckBaseYaw-sample.bodyYawRad;
      const height=Number(data.portraitModelHeight)||.9,baseY=Number.isFinite(data.handAttachY)?data.handAttachY:height/2;
      const baseX=(Number.isFinite(data.handAttachX)?data.handAttachX:-(Number(data.portraitModelWidth)||height)/2)*body.scale.x;
      if(authored.gripPercent)Object.assign(sample.gripPercent||={},authored.gripPercent);
      else delete sample.gripPercent; // Replace any canonical sample from the preceding swing.
      placeHolder(data,baseX,baseY,height);
      const plane=weapon.userData.toolPlane;plane.rotation.z=0;
      if(authored.worldUpright){
        // View-group rotation is a camera surrogate, not an actor lean.
        const view=frame.parent;
        if(view){uprightView.copy(view.quaternion);view.quaternion.identity();}
        try{global.ToolWorldUpright?.apply?.(holder,plane,THREE,tool==='torch'?-1:1);}
        finally{if(view)view.quaternion.copy(uprightView);}
      }
      const primary=grips.primaryGripHolderPointForTool(tool,'melee',identity);
      shared.anchorScaleAtPoint(holder,primary,sample.scale);
      frame.updateWorldMatrix(true,false);holder.updateWorldMatrix(false,true);
      if(authored.shoulderRested)shared.applyShoulderRest(THREE,holder,weapon,model,frame,authored,Math.sign(baseX),tool,-sample.bodyYawRad,shared.captureShoulderRestNeutralFrame(holder));
      if(refreshGrip||!gripState){
        gripState=grips.animationGripAt(0,{}, {neutral:authored},'attack',tool);
        // Adventuring tools do not use combat idle duplicate/offhand poses.
        if(!['heavyWeapon','lightWeapon'].includes(stance))gripState={...gripState,dualWieldInfluence:0,dualWieldIdleBlend:0,offhandIdleBlend:0};
        identity.animationGripState=gripState;
      }
      data.proceduralHandToolHolder=holder;data.proceduralHandToolKey=tool;
      data.proceduralHandGripContext='melee';data.proceduralHandAnimationGrip=gripState;
      data.proceduralHandPreviewStance=authored; // Owner-scoped shoulder and elbow channels.
      global.HobunjiDualWieldWeaponVisuals?.setCarriedPose?.(authored,actorRecord);
      holder.visible=true;weapon.visible=!hideWeapon.checked;holder.updateWorldMatrix(true,true);
      say(STANCES[stance].label+' · '+definition[0]+(authored.shoulderRested?' · shoulder rest '+(shared.shoulderRestSnapshot().lastReason||'ready'):'')+(hideWeapon.checked?' · weapon hidden':''));
    }
    // One frame of the looping attack: the same samplePose/grip path as the still stance, at swing progress p.
    function updateSwing(authored,p){
      const data=model.userData,definition=TOOLS[tool],anim=definition[2];
      const key=stance+'|'+tool;
      if(!baked||bakedKey!==key){
        baked=shared.bakeStanceSequence(anim,null,1,1,authored,{alternatesHeavyNeutral:false});bakedKey=key;
      }
      shared.swingTimeline(timeline,1,SWING_WF,SWING_SF,SWING_HOLD);
      shared.samplePose(sample,baked,shared.STYLE_NEUTRAL_POSE[anim],p,timeline.wf,timeline.sf,timeline.hf,baked.effectiveSign,1,'attack');
      frame.rotation.y=sample.bodyYawRad;
      if(neckBase)neckBase.rotation.y=neckBaseYaw-sample.bodyYawRad;
      const height=Number(data.portraitModelHeight)||.9,baseY=Number.isFinite(data.handAttachY)?data.handAttachY:height/2;
      const baseX=(Number.isFinite(data.handAttachX)?data.handAttachX:-(Number(data.portraitModelWidth)||height)/2)*body.scale.x;
      scale.sampleGripKeyframes(sample,baked,shared.STYLE_NEUTRAL_POSE[anim],p,timeline.wf,timeline.sf,timeline.hf,'attack',
        {toolKey:tool,context:'melee',sign:baked.effectiveSign,power:1,preserveNeutral:baked.neutralMirrorSign!=null},gripKeyframeCache);
      placeHolder(data,baseX,baseY,height);
      weapon.userData.toolPlane.rotation.z=0;
      shared.anchorScaleAtPoint(holder,grips.primaryGripHolderPointForTool(tool,'melee',identity),sample.scale);
      // Shoulder rest is an idle-only placement; a swing leaves it, as in game.
      gripState=grips.animationGripAt(p,{windupFrac:timeline.wf,strikeFrac:timeline.sf,holdFrac:timeline.hf},baked,'attack',tool);
      if(!['heavyWeapon','lightWeapon'].includes(stance))gripState={...gripState,dualWieldInfluence:0,dualWieldIdleBlend:0,offhandIdleBlend:0};
      identity.animationGripState=gripState;
      data.proceduralHandToolHolder=holder;data.proceduralHandToolKey=tool;
      data.proceduralHandGripContext='melee';data.proceduralHandAnimationGrip=gripState;
      data.proceduralHandPreviewStance=authored;
      global.HobunjiDualWieldWeaponVisuals?.setCarriedSample?.(sample,actorRecord);
      holder.visible=true;weapon.visible=!hideWeapon.checked;frame.updateWorldMatrix(true,false);holder.updateWorldMatrix(false,true);
      dirty=true; // Returning to a still stance re-samples it.
    }
    return {init,bind,unbind,update,setStance,setCycle,
      pinProgress(p){pinnedProgress=Number.isFinite(p)?Math.min(.999,Math.max(0,p)):null;}, // Headless/diagnostic: freeze the swing at p.
      snapshot:()=>({stance,tool,loading,error,cycle,holderVisible:holder?.visible===true,authored:!!config,gripState})};
  }
  global.HobunjiGeometryStancePreview={create,STANCES,TOOLS};
})(typeof window==='undefined'?globalThis:window);
