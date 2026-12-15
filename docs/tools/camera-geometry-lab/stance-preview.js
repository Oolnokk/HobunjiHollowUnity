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
  function create({THREE,docs,stanceSelect,toolSelect,status,hideWeapon}){
    const shared=global.SharedAttackPose,grips=global.HobunjiHandToolGrips,scale=global.HobunjiSpeciesPoseScale;
    let config=null,model=null,body=null,frame=null,holder=null,weapon=null,epoch=0,dirty=true,loading=false,error='';
    let stance='free',tool='hatchet',neckBaseYaw=0,neckBase=null,identity=null,gripState=null;
    const point=new THREE.Vector3(),sample=shared.createSample(); // Scratch shared across pose changes.
    function say(message){if(status.textContent!==message)status.textContent=message;}
    function addOptions(select,defs,label){
      for(const [key,value] of Object.entries(defs)){const opt=document.createElement('option');opt.value=key;opt.textContent=label(value);select.append(opt);}
    }
    addOptions(stanceSelect,STANCES,d=>d.label);addOptions(toolSelect,TOOLS,d=>d[0]);
    stanceSelect.value=stance;toolSelect.value=tool;toolSelect.disabled=true;
    function disposeWeapon(){
      if(!weapon)return;
      weapon.removeFromParent();const plane=weapon.userData.toolPlane;
      plane.geometry.dispose();plane.material.map?.dispose();plane.material.dispose();weapon=null;
    }
    function clearClaims(){
      if(!model)return;
      const data=model.userData;
      if(data.proceduralHandToolHolder===holder){
        delete data.proceduralHandToolHolder;delete data.proceduralHandToolKey;
        delete data.proceduralHandGripContext;delete data.proceduralHandAnimationGrip;
      }
    }
    function restoreBody(){
      if(frame)frame.rotation.y=0;
      if(neckBase)neckBase.rotation.y=neckBaseYaw;
    }
    function unbind(){
      ++epoch;loading=false;clearClaims();restoreBody();disposeWeapon();holder?.removeFromParent();
      model=body=frame=holder=neckBase=identity=null;dirty=true;
    }
    function bind(nextModel,nextBody,nextFrame,speciesId,gender){
      unbind();model=nextModel;body=nextBody;frame=nextFrame;
      identity={speciesId,gender,rigScaleY:body.scale.y};
      neckBase=model.userData.neckRig?.neckJoint||null;neckBaseYaw=neckBase?.rotation.y||0;
      holder=new THREE.Group();holder.name='GeometryLabStanceHolder';holder.visible=false;frame.add(holder);
      if(stance!=='free')void loadWeapon();else say('Free hands — normal procedural idle.');
    }
    async function loadWeapon(){
      const ticket=++epoch;loading=false;error='';disposeWeapon();clearClaims();restoreBody();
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
        const placement=grips.heldItemPlacementForTool(selected,'melee',identity);
        weapon.scale.setScalar(placement.scale);weapon.position.set(placement.offset.x,placement.offset.y,placement.offset.z);
        holder.add(weapon);dirty=true;
      }catch(e){texture?.dispose();if(ticket===epoch){error=String(e?.message||e);say('Stance weapon failed: '+error);}}
      finally{if(ticket===epoch)loading=false;}
    }
    function setStance(next){
      if(!STANCES[next])next='free';
      stance=next;stanceSelect.value=next;toolSelect.disabled=next==='free'||next==='torchHold';
      if(STANCES[next].tool){tool=STANCES[next].tool;toolSelect.value=tool;}
      clearClaims();restoreBody();dirty=true;
      if(next==='free'){++epoch;loading=false;disposeWeapon();if(holder)holder.visible=false;say('Free hands — normal procedural idle.');}
      else void loadWeapon();
    }
    stanceSelect.addEventListener('change',()=>setStance(stanceSelect.value));
    toolSelect.addEventListener('change',()=>{if(TOOLS[toolSelect.value]){tool=toolSelect.value;void loadWeapon();}});
    hideWeapon.addEventListener('change',()=>{if(weapon)weapon.visible=!hideWeapon.checked;});
    async function init(){
      try{
        const response=await fetch(new URL('config/combat/weapon-idle-stances.json',docs));
        if(!response.ok)throw Error('HTTP '+response.status);
        const data=await response.json();
        if(data.kind!=='hobunji_weapon_idle_stances'||!Object.keys(STANCES).filter(k=>k!=='free').every(k=>data.stances?.[k]))throw Error('Incomplete authored stance config');
        config=data.stances;dirty=true;say('Free hands — authored stances ready.');
      }catch(e){say('Stance config failed: '+String(e?.message||e));stanceSelect.disabled=true;}
    }
    function update(){
      if(!model||!holder||stance==='free'||!weapon||!config||loading)return;
      const authored=config[stance];if(!authored)return;
      // Still poses need no animation clock. Heavy shoulder rest is evaluated
      // on the live portrait each frame; the other stances only on changes.
      if(!dirty&&!authored.shoulderRested)return;
      dirty=false;
      const data=model.userData,definition=TOOLS[tool];
      shared.samplePose(sample,{neutral:authored},shared.STYLE_NEUTRAL_POSE[definition[2]],0,1,1,1);
      frame.rotation.y=sample.bodyYawRad;
      if(neckBase)neckBase.rotation.y=neckBaseYaw-sample.bodyYawRad;
      const height=Number(data.portraitModelHeight)||.9,baseY=Number(data.handAttachY)||height/2;
      const baseX=(Number.isFinite(Number(data.handAttachX))?Number(data.handAttachX):-(Number(data.portraitModelWidth)||height)/2)*body.scale.x;
      point.set(baseX+sample.x,baseY+sample.y,sample.z);
      scale.transformPosePoint(point,{cx:0,cy:Number(data.poseCentroidY??height/2),cz:0,floorY:0,baseY,
        speciesId:identity.speciesId,gender:identity.gender,rigScaleY:body.scale.y,modelHeight:height,
        armLength:Number(data.armLength)||.558,poseOrbitScale:data.poseOrbitAxes??data.poseOrbitScale});
      holder.position.copy(point);holder.rotation.set(sample.pitchRad,sample.yawRad,sample.rollRad,'YXZ');holder.scale.setScalar(sample.scale);
      const plane=weapon.userData.toolPlane;plane.rotation.z=0;
      if(authored.worldUpright)global.ToolWorldUpright?.apply?.(holder,plane,THREE,tool==='torch'?-1:1);
      const primary=grips.primaryGripHolderPointForTool(tool,'melee',identity);
      shared.anchorScaleAtPoint(holder,primary,sample.scale);
      frame.updateWorldMatrix(true,true);
      if(authored.shoulderRested)shared.applyShoulderRest(THREE,holder,weapon,model,frame,authored,Math.sign(baseX),tool,-sample.bodyYawRad,shared.captureShoulderRestNeutralFrame(holder));
      gripState=grips.animationGripAt(0,{}, {neutral:authored},'attack',tool);
      data.proceduralHandToolHolder=holder;data.proceduralHandToolKey=tool;
      data.proceduralHandGripContext='melee';data.proceduralHandAnimationGrip=gripState;
      holder.visible=true;weapon.visible=!hideWeapon.checked;holder.updateWorldMatrix(true,true);
      say(STANCES[stance].label+' · '+definition[0]+(authored.shoulderRested?' · shoulder rest '+(shared.shoulderRestSnapshot().lastReason||'ready'):'')+(hideWeapon.checked?' · weapon hidden':''));
    }
    return {init,bind,unbind,update,snapshot:()=>({stance,tool,loading,error,holderVisible:holder?.visible===true,authored:!!config,gripState})};
  }
  global.HobunjiGeometryStancePreview={create,STANCES,TOOLS};
})(typeof window==='undefined'?globalThis:window);
