// Paired wheel choreography on the existing procedural feet, hands, gaze and cinematic camera owners.
(() => {
  'use strict';
  const DURATION_S=4, RADIUS=(.34*1.18)/2, TILT_RAD=22*Math.PI/180; // Preserves the preview's transport and alternating rock rhythm.
  const ORBIT_SPEED=4*Math.PI/180; // Slow world-space counter-orbit, independent of the dance's much faster spin.
  const SIDES=['left','right']; // Fixed two-hand/two-leg work, independent of the festival crowd.
  let lastStartFailure=null; // Mobile diagnostics distinguish preparation failures from an actual pose/reach failure.
  function failStart(code,actor=null,details={}){lastStartFailure={code,actor,...details};return false;}
  let deps=null, session=null, lastStopReason='', lastPoseRelease=null, lastPoseConflict=null; // One scoped pair, its last compositor rollback result, and the last rejected pose overwrite for mobile diagnostics.
  function init(value){deps=value;}
  function sample(seconds,out={}) {
    const progress=((Math.max(0,Number(seconds)||0)%DURATION_S)+DURATION_S)%DURATION_S/DURATION_S; // Simulation time, including exact pause behavior.
    out.progress=progress;out.spin=Math.PI*4*progress;out.tilt=TILT_RAD*Math.sin(Math.PI*8*progress);
    out.lift=RADIUS*.82*Math.abs(Math.sin(out.tilt));out.radius=RADIUS;return out;
  }
  function isPartner(walker){return !!session&&session.walker===walker;}
  function activeFor(id){return !!session&&session.walker.rec.id===id&&!!session.player.parent&&!!session.partner.parent;}
  function elapsedSeconds(id){return activeFor(id)?session.elapsed:0;}
  function captureActor(root,model,legs,who) {
    const T=window.THREE, hands=model?.userData?.proceduralHandRig, neck=model?.userData?.neckRig; // Resolve existing owners once at invitation acceptance.
    if(!legs?.motionAnatomy){failStart('legs-not-ready',who);return null;}
    if(!hands?.shoulderPositionLocal){failStart('hands-not-ready',who);return null;}
    if(!neck?.neckJoint){failStart('neck-not-ready',who);return null;}
    // Mirror the spouse kiss: the pair owns both knee poles, so a held weapon's/instrument's stance
    // yaw and drop are zeroed at dance start (without sheathing) instead of leaking into the dance
    // and stranding the player in combat stance after a cancel. Refreshing the leg handle first
    // re-allows an immediate drop change the ordinary suppressed update may have gated off.
    legs.update?.(0,0,false,null);legs.setStanceYawDeg?.(0);legs.setStanceDrop?.(0,true);
    root.updateWorldMatrix(true,true);
    const scale=root.getWorldScale(new T.Vector3()); // Actual body scaling, including any scene/instance scale.
    if([scale.x,scale.y,scale.z].some(v=>!Number.isFinite(v)||Math.abs(v)<1e-6)){failStart('invalid-rig-scale',who,{scale:{x:scale.x,y:scale.y,z:scale.z}});return null;} // Independent width/height and mirrored PNG roots are intentional; only singular transforms cannot be solved.
    const actor={root,model,legs,hands,neck:neck.neckJoint,anatomy:null,scale:Math.abs(scale.y),worldScale:scale,verticalFactor:Math.abs(scale.y),
      localUp:new T.Vector3(),inverseRotation:new T.Quaternion(),
      pants:null, // Tracks the live garment owner so close dancers use physical depth without changing ordinary clothing rendering.
      initial:{position:root.position.clone(),quaternion:root.quaternion.clone(),legRotation:legs.group.quaternion.clone(),neck:neck.neckJoint.quaternion.clone()},
      shoulders:{},reach:{},worldShoulders:{left:new T.Vector3(),right:new T.Vector3()},
      targets:{left:new T.Vector3(),right:new T.Vector3()},
      footTargets:{left:new T.Vector3(),right:new T.Vector3()},groundAnchors:{left:new T.Vector3(),right:new T.Vector3()},handTargets:{left:new T.Vector3(),right:new T.Vector3()},
      handSockets:{left:hands.group.getObjectByName('left_hand_socket'),right:hands.group.getObjectByName('right_hand_socket')},eye:new T.Vector3(),eyeOffset:new T.Vector3(),
      sourceLocal:new T.Vector3(),targetLocal:new T.Vector3(),hip:new T.Vector3(),
      handLocal:new T.Vector3(),handInverse:new T.Quaternion(),footYaw:new T.Quaternion(),
      grounded:true,wasSupport:false,crouch:0,lift:0,airBlend:0,supportSlides:0}; // All transform scratch belongs to the action, never allocated by its frame path.
    if(!actor.handSockets.left||!actor.handSockets.right){failStart('hand-sockets-not-ready',who);return null;}
    const parentScale=hands.parent.getWorldScale(new T.Vector3()); // Hand reach is already expressed in the floor-relative hand parent's units.
    for(const side of SIDES) {
      const shoulder=hands.shoulderPositionLocal(side,new T.Vector3()); // Canonical species/gender attachment-rig shoulders, including posterior placement.
      if(!shoulder){failStart('shoulders-not-ready',who);return null;}
      hands.parent.localToWorld(shoulder);root.worldToLocal(shoulder);actor.shoulders[side]=shoulder;
      actor.reach[side]=hands.armLengthForSide(side)*Math.min(Math.abs(parentScale.x),Math.abs(parentScale.y),Math.abs(parentScale.z))*.98;
      if(!Number.isFinite(actor.reach[side])||actor.reach[side]<=0){failStart('arm-reach-not-ready',who);return null;}
    }
    actor.shoulderCenter=actor.shoulders.left.clone().add(actor.shoulders.right).multiplyScalar(.5);
    if(!refreshLegAnatomy(actor)){failStart('leg-anatomy-not-ready',who);return null;}
    actor.eyeOffset.copy(neck.headCentroidLocal||{x:0,y:0,z:0}).sub(neck.neckLocal||{x:0,y:0,z:0}); // Same head-centroid landmark used by the preview's eye marker.
    actor.eyeOffset.z+=.006;
    return actor;
  }
  function refreshLegAnatomy(actor) {
    actor.anatomy=actor.legs.motionAnatomy(); // Recomputed only at action start or an asset-readiness revision.
    if(!Array.isArray(actor.anatomy)||actor.anatomy.length<2||actor.anatomy.some(a=>!a?.hip?.clone||!Number.isFinite(a.length)||a.length<=0||!Number.isFinite(a.ankle?.y)))return false;
    actor.anatomyRevision=actor.legs.anatomyRevision?.();
    actor.legLength=Math.min(...actor.anatomy.map(a=>a.length))*actor.scale;
    actor.soleHeight=Math.max(...actor.anatomy.map(a=>a.ankle.y))*actor.scale;
    actor.hipLocal=actor.anatomy[0].hip.clone().add(actor.anatomy[1].hip).multiplyScalar(.5);
    actor.wasSupport=false;
    return true;
  }
  function stop(reason='canceled') {
    if(!session)return false;
    const old=session;session=null; // Clear before releasing locks or camera selection can reenter gameplay.
    const claimedPose = !!old.poseSession; // Scoped ownership prevents a late dance cleanup from overwriting a newer scene/animation.
    const poseRelease = old.poseSession?.release({restoreUnaffectedProperties:true,restorePartialYawWrites:true}); // Restore surviving dance twists even when ordinary world movement has reclaimed root position; a partial rotation.y write must not strand the authored tilt.
    lastPoseRelease = poseRelease || null; // Diagnostic count of skipped transforms held by newer owners.
    window.WorldActionInputClaims?.clearClaims?.('paired-dance');
    for(const actor of old.actors) {
      actor.hands.setPoseProvider('paired-dance',null);
      actor.pants?.setDepthBiasLimit?.('paired-dance',null);
      if (!claimedPose) { // Older standalone previews without the rig compositor keep their original restoration path.
        actor.root.position.copy(actor.initial.position);actor.root.quaternion.copy(actor.initial.quaternion);
        actor.legs.group.quaternion.copy(actor.initial.legRotation);actor.neck.quaternion.copy(actor.initial.neck);
      }
      const ordinaryRigRestored = !claimedPose || (
        old.poseSession.wasRestored(actor.root,'quaternion') && old.poseSession.wasRestored(actor.legs.group,'quaternion')
        && (old.poseSession.wasRestored(actor.root,'position')
          || Math.hypot(actor.root.position.x-actor.initial.position.x,actor.root.position.z-actor.initial.position.z)<.35)); // Ordinary tile grounding may have already reset the root position; only reinitialize recovered local IK.
      if (actor.root.parent && actor.legs.group.parent && ordinaryRigRestored) {
        actor.legs.update(0,0,false,null);actor.legs.pants?.update?.();actor.hands.useIdlePose();
      }
    }
    if(old.cameraRecord && window.CinematicCameraRuntime?.activeRecord?.()===old.cameraRecord)window.CinematicCameraRuntime.deactivate(); // Never cancel a new cutscene/dialogue that took over.
    deps?.restoreCamera?.(old.cameraState);
    old.lock?.release?.();lastStopReason=String(reason);
    window.__farmLog?.('[festival dance] stopped: '+lastStopReason+(lastStopReason==='pose-owner-taken-over'&&lastPoseConflict?' conflict='+JSON.stringify(lastPoseConflict):''),'social'); // Failure-path only: names the displaced transform in the mobile log/Pixel Probe.
    deps?.refreshActions?.();
    return true;
  }
  function start(walker,player) {
    lastStartFailure=null;
    if(session)return failStart('already-dancing');
    if(window.SocialActionWheel?.isDancing?.())return failStart('solo-dance-active');
    if(window.CinematicCameraRuntime?.isActive?.())return failStart('camera-busy');
    if(window.CharacterActionLocks?.isLocked?.('player','movement'))return failStart('player-busy'); // Shared movement ownership includes the calendar passage and other exclusive actions.
    if(!walker?.root?.parent||!player?.parent||!walker.rec?.id||walker.root===player)return failStart('partner-unavailable');
    const T=window.THREE,p=player.position,n=walker.root.position; // World roots remain the real participants, never preview clones.
    if(!T?.Vector3)return failStart('renderer-not-ready');
    if(Math.hypot(n.x-p.x,n.z-p.z)>3.6)return failStart('too-far');
    if(Math.abs(p.y-n.y)>1)return failStart('different-floor-height');
    const a=captureActor(player,deps?.getPlayerModel?.(),deps?.getPlayerLegs?.(),'player');
    if(!a){lastStopReason=lastStartFailure?.code||'waiting-for-procedural-rigs';return false;}
    const b=captureActor(walker.root,walker.avatarGroup,walker.legs,'partner');
    if(!b){lastStopReason=lastStartFailure?.code||'waiting-for-procedural-rigs';return false;}
    const poseSession=window.ActorRigCompositor?.createAbsoluteSession?.('festival-wheel-dance') || null; // One compositor owner for both complete actor rigs.
    if (poseSession) {
      const claimed=[a,b].every(actor => poseSession.capture(actor.root,['position','quaternion'])
        && poseSession.capture(actor.legs.group,['quaternion'])
        && poseSession.capture(actor.neck,['quaternion']));
      if(!claimed){poseSession.release();return failStart('rig-pose-already-owned');}
    }
    const separation=Math.min(RADIUS*2*(a.scale+b.scale)/2,(Math.min(a.reach.left,a.reach.right)+Math.min(b.reach.left,b.reach.right))*.6); // Keep an elbow reserve instead of assuming all species have equal arms.
    const heightDifference=b.shoulderCenter.y*b.scale-a.shoulderCenter.y*a.scale; // Compensates for tall/short partners before adding rhythmic rocking.
    session={player,partner:walker.root,walker,actors:[a,b],poseSession,elapsed:0,heading:Math.atan2(n.x-p.x,n.z-p.z),
      anchor:new T.Vector3((p.x+n.x)/2,Math.max(p.y,n.y),(p.z+n.z)/2),separation:Math.max(.12,separation),
      hopHeight:Math.min(a.legLength*.42,b.legLength*.42,Math.min(a.reach.left,a.reach.right,b.reach.left,b.reach.right)*.35),
      baseTilt:Math.max(-.42,Math.min(.42,Math.atan2(heightDifference,Math.max(.12,separation))*.45)),
      pose:{},rotation:new T.Quaternion(),yaw:new T.Quaternion(),tilt:new T.Quaternion(),flip:new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),Math.PI),
      up:new T.Vector3(0,1,0),xAxis:new T.Vector3(1,0,0),radial:new T.Vector3(),delta:new T.Vector3(),
      contacts:[new T.Vector3(),new T.Vector3()],cameraPosition:new T.Vector3(),cameraTarget:new T.Vector3(),cameraState:deps?.captureCamera?.(),
      cameraMode:'orbit',orbitAzimuth:0,shoulderOffsetH:0, // Show both dancers first; action 2 offers the close follow view.
      supportPoint:new T.Vector3(),lastSupport:null,cameraRecord:null,lock:null,nativeResets:0,partialYawResets:0,reachFallbacks:0,unjoinedHandFrames:0}; // Temporary anatomical mismatches must not cancel the entire pair.
    lastPoseConflict=null; // A new pair's diagnostics must not report the previous dance's cancelling writer.
    try {
      if(!applyFrame()){stop('anatomical-reach');return failStart('anatomical-reach');}
    } catch(error) {
      stop('pose-solver-exception'); // Even an unexpected IK failure must not strand a captured action rig.
      window.__farmLog?.('[festival dance] pose solver failed: '+String(error?.message||error),'social');
      return failStart('pose-solver-exception');
    }
    const s=session; // Callbacks retain only this action's preallocated pose buffers.
    for(const actor of s.actors)actor.hands.setPoseProvider('paired-dance',()=>applyHands(actor));
    s.lock=window.CharacterActionLocks?.acquire?.({owner:'festival-wheel-dance',reason:'Procedural paired dance',participants:[
      {id:'player',channels:['movement','tools','pose','facing','head','camera']},{id:window.NpcCharacterState?.participantId?.(walker.rec.id)||`npc:${walker.rec.id}`,channels:['movement','tools','actions','pose','facing','head']}]});
    updateCameraView();activateDanceCamera(); // Initialize the entire two-actor orbit shot before its camera is presented.
    window.WorldActionInputClaims?.setClaims?.('paired-dance',[
      ...['dodge','interactA'].map(actionId=>({actionId,label:'Stop dancing',priority:600,onPress:()=>stop('player-canceled')})),
      {actionId:'interactB',label:'Switch dance view',priority:600,onPress:toggleCameraView},
    ]); // One physical input route for keyboard, controller, mouse and the touch arch.
    lastStopReason='';
    deps?.refreshCamera?.();
    return true;
  }
  function activateDanceCamera() {
    const s=session; // New shot identity lets the existing cinematic owner blend and collide both views.
    s.cameraRecord=window.CinematicCameraRuntime?.activate?.('town',{id:s.cameraMode==='orbit'?'paired-dance-orbit':'paired-dance',fovDeg:48,blendSeconds:.65,
      positionProvider:()=>s.cameraPosition,targetProvider:()=>s.cameraTarget,dialogueFraming:false},{reason:'paired-dance'});
  }
  function toggleCameraView() {
    const s=session;if(!s)return false;
    if(s.cameraRecord&&window.CinematicCameraRuntime?.activeRecord?.()!==s.cameraRecord){stop('camera-taken-over');return false;}
    if(s.cameraMode==='follow') {
      s.orbitAzimuth=Math.atan2(s.cameraPosition.x-(s.actors[0].eye.x+s.actors[1].eye.x)*.5,s.cameraPosition.z-(s.actors[0].eye.z+s.actors[1].eye.z)*.5);
      s.cameraMode='orbit';
    } else s.cameraMode='follow';
    updateCameraView();activateDanceCamera();deps?.refreshCamera?.();deps?.refreshActions?.();return true;
  }
  function cameraButton() {
    return session?{icon:'🎥',label:session.cameraMode==='follow'?'Orbit view':'Follow view',action:'festival_dance_view',inputAction:'action2',style:'secondary',allowed:true}:null;
  }
  function updateCameraView() {
    const s=session,a=s.actors[0],b=s.actors[1]; // Eyes are already solved by the same constant-size mutual-gaze pass in both views.
    if(s.cameraMode==='orbit') {
      s.cameraTarget.copy(a.eye).add(b.eye).multiplyScalar(.5);
      s.cameraTarget.y=(s.cameraTarget.y+(a.floor+b.floor)*.5)*.5;
      const distance=Math.max(4.5,(a.legLength+b.legLength)*3.5,Math.max(a.eye.y-a.floor,b.eye.y-b.floor)*2.8); // Wide full-body framing scales with the actual pair.
      s.cameraPosition.set(s.cameraTarget.x+Math.sin(s.orbitAzimuth)*distance,s.cameraTarget.y+distance*.38,s.cameraTarget.z+Math.cos(s.orbitAzimuth)*distance);
    } else {
      const offset=Number(deps?.shoulderOffsetH?.()); // Read the existing live Settings value, including left-shoulder/zero offsets.
      s.shoulderOffsetH=Number.isFinite(offset)?offset:.35;
      s.cameraTarget.copy(b.eye);
      s.radial.set(s.shoulderOffsetH,0,-Math.max(1.25,(a.legLength+b.legLength)*1.4)).applyQuaternion(s.yaw);
      s.cameraPosition.copy(a.eye).add(s.radial);s.cameraPosition.y+=.12;
    }
  }
  function placeActor(actor,index,amplitude,support) {
    const s=session; // Both bodies share one world rock plane and face inward, just like the author preset.
    actor.root.quaternion.copy(s.rotation);if(index===1)actor.root.quaternion.multiply(s.flip);
    actor.legs.group.quaternion.identity();
    actor.localUp.set(0,1,0).applyQuaternion(actor.inverseRotation.copy(actor.root.quaternion).invert());
    actor.localUp.x/=actor.worldScale.x;actor.localUp.y/=actor.worldScale.y;actor.localUp.z/=actor.worldScale.z;
    actor.verticalFactor=1/actor.localUp.length(); // World-vertical reach of a fixed local leg under this tilted, independently scaled root.
    s.radial.set(0,0,(index===0?-1:1)*s.separation*.5).applyQuaternion(s.yaw);
    actor.root.position.copy(s.anchor).add(s.radial);
    actor.grounded=index===support;actor.crouch=actor.grounded ? .22*amplitude : 0;
    actor.airBlend=amplitude;actor.lift=actor.grounded?0:s.hopHeight*amplitude;
    s.radial.copy(actor.hipLocal).multiply(actor.worldScale).applyQuaternion(actor.root.quaternion);
    actor.floor=deps?.surfaceY?.(actor.root.position.x,actor.root.position.z,actor.floor) ?? s.anchor.y; // Tracked floor is the step-up ceiling; first frame is placement.
    actor.root.position.y=actor.floor+actor.soleHeight+actor.legLength/actor.scale*actor.verticalFactor*(.995-actor.crouch)+actor.lift-s.radial.y; // Root height follows the posterior, not a portrait bounding-box guess.
    actor.root.updateWorldMatrix(true,false);
  }
  function shoulderWorld(actor,side,out){return actor.root.localToWorld(out.copy(actor.shoulders[side]));}
  function constrainPair(support) {
    const s=session,a=s.actors[0],b=s.actors[1],air=s.actors[1-support]; // Two fixed passes over two links; no search or iterative convergence loop.
    // All links share the same separation direction. First limit vertical shoulder mismatch by lowering only the airborne body when possible.
    for(const side of SIDES) {
      const other=side==='left'?'right':'left'; // Facing partners join opposite anatomical hands.
      shoulderWorld(a,side,a.worldShoulders[side]);shoulderWorld(b,other,b.worldShoulders[other]);
    }
    let correctionY=0; // Common vertical correction preserves both body/arm proportions.
    const floorY=air.floor+air.soleHeight+air.legLength/air.scale*air.verticalFactor*.995-s.radial.copy(air.hipLocal).multiply(air.worldScale).applyQuaternion(air.root.quaternion).y;
    for(const side of SIDES) {
      const other=side==='left'?'right':'left',pa=a.worldShoulders[side],pb=b.worldShoulders[other],limit=(a.reach[side]+b.reach[other])*.98;
      const dy=(support===0?pb.y-pa.y:pa.y-pb.y)+correctionY; // Reach reserve leaves room for natural hand rotations.
      if(Math.abs(dy)>limit*.8)correctionY+=(dy>0?1:-1)*(limit*.8-Math.abs(dy));
    }
    air.root.position.y=Math.max(floorY,air.root.position.y+correctionY);
    air.root.updateWorldMatrix(true,false);
    s.delta.copy(b.root.position).sub(a.root.position);s.delta.y=0;
    const gap=s.delta.length(); // Root separation is the only planar degree of freedom; shoulder offsets remain anatomical.
    s.delta.multiplyScalar(1/Math.max(.0001,gap));
    let allowedGap=gap,minGap=0; // Intersection of two quadratic reach intervals, solved directly without searching.
    for(const side of SIDES) {
      const other=side==='left'?'right':'left',pa=shoulderWorld(a,side,a.worldShoulders[side]),pb=shoulderWorld(b,other,b.worldShoulders[other]);
      const ux=pb.x-pa.x-s.delta.x*gap,uz=pb.z-pa.z-s.delta.z*gap,dy=pb.y-pa.y,limit=(a.reach[side]+b.reach[other])*.98;
      const along=ux*s.delta.x+uz*s.delta.z,discriminant=along*along+limit*limit-dy*dy-ux*ux-uz*uz; // Exact sphere reach with preserved lateral shoulder spacing.
      if(discriminant<0){s.reachFallbacks++;continue;} // Shoulder heights can temporarily exceed the two-arm sphere during an alternating hop.
      const upper=-along+Math.sqrt(discriminant),lower=-along-Math.sqrt(discriminant);
      allowedGap=Math.min(allowedGap,upper);
      minGap=Math.max(minGap,lower);
    }
    if(allowedGap<minGap){s.reachFallbacks++;allowedGap=gap;} // Preserve the existing contact pose rather than stopping the dance.
    if(allowedGap<gap) {
      s.delta.multiplyScalar(gap-allowedGap);if(support===0)b.root.position.sub(s.delta);else a.root.position.add(s.delta);
      a.root.updateWorldMatrix(true,false);b.root.updateWorldMatrix(true,false);
    }
    for(let i=0;i<2;i++) {
      const side=SIDES[i],other=SIDES[1-i],pa=shoulderWorld(a,side,a.worldShoulders[side]),pb=shoulderWorld(b,other,b.worldShoulders[other]);
      const distance=pa.distanceTo(pb),ra=a.reach[side],rb=b.reach[other]; // Intersection of the two reachable spheres places one shared wrist contact without arm extension.
      if(distance>ra+rb+1e-5){
        // If the two arm spheres cannot intersect, each arm reaches safely toward its partner.
        // The next feasible frame automatically rejoins the shared hand contact.
        a.targets[side].copy(pa).lerp(pb,ra*.98/distance);
        b.targets[other].copy(pb).lerp(pa,rb*.98/distance);
        s.reachFallbacks++;s.unjoinedHandFrames++;
        continue;
      }
      const fraction=Math.max(0,Math.min(1,Math.max(1-rb/Math.max(distance,.0001),Math.min(.5,ra/Math.max(distance,.0001)))));
      s.contacts[i].copy(pa).lerp(pb,fraction);a.targets[side].copy(s.contacts[i]);b.targets[other].copy(s.contacts[i]);
    }
    return true;
  }
  function prepareGrounding(actor) {
    if(!actor.grounded){actor.wasSupport=false;return;}
    let correction=0; // One vertical correction keeps both retained support soles planted without extending either leg.
    for(const leg of actor.anatomy) {
      actor.root.localToWorld(actor.hip.copy(leg.hip));
      const anchor=actor.groundAnchors[leg.side]; // Captured only at a support handoff; the planted feet do not skate around the pair's orbit.
      if(!actor.wasSupport){anchor.copy(actor.hip);anchor.y=actor.floor+leg.ankle.y*actor.scale;}
      const horizontal=Math.hypot(actor.hip.x-anchor.x,actor.hip.z-anchor.z); // Short-legged anatomies may need the same bounded support slide used by ordinary lunges.
      const maxReach=leg.length*Math.min(Math.abs(actor.worldScale.x),Math.abs(actor.worldScale.y),Math.abs(actor.worldScale.z))*.55; // Conservative slide bound keeps the local two-bone solve reachable on every axis.
      if(horizontal>maxReach){const ratio=maxReach/horizontal;anchor.x=actor.hip.x+(anchor.x-actor.hip.x)*ratio;anchor.z=actor.hip.z+(anchor.z-actor.hip.z)*ratio;actor.supportSlides++;}
      actor.root.worldToLocal(actor.targetLocal.copy(anchor)).sub(leg.hip);
      const delta=actor.targetLocal,up=actor.localUp; // Solve the ground anchor in the leg's canonical local metric, preserving both segment lengths.
      const dot=delta.x*up.x+delta.y*up.y+delta.z*up.z,upSq=up.x*up.x+up.y*up.y+up.z*up.z;
      const distanceSq=delta.x*delta.x+delta.y*delta.y+delta.z*delta.z;
      const discriminant=Math.max(0,dot*dot-upSq*(distanceSq-leg.length*leg.length*.998001));
      correction=Math.min(correction,(dot+Math.sqrt(discriminant))/upSq);
    }
    actor.root.position.y+=correction;actor.root.updateWorldMatrix(true,false);actor.wasSupport=true;
  }
  function applyLegs(actor) {
    if(actor.pants!==(actor.legs.pants||null)) {
      actor.pants?.setDepthBiasLimit?.('paired-dance',null);actor.pants=actor.legs.pants||null;
      actor.pants?.setDepthBiasLimit?.('paired-dance',0); // A global feet-covering depth pull must not place this garment over the partner's portrait.
    }
    const s=session; // Ground targets are straight below each actual transformed hip; knees fold forward in the existing leg solver.
    for(const leg of actor.anatomy) {
      actor.root.localToWorld(actor.hip.copy(leg.hip));
      const target=actor.footTargets[leg.side]; // Fixed-length world-vertical dangling or support legs, independent of body tilt.
      target.copy(actor.hip);target.y-=leg.length*actor.verticalFactor*(actor.grounded ? .995-actor.crouch : .995-.025*actor.airBlend);
      if(actor.grounded)target.copy(actor.groundAnchors[leg.side]);
    }
    actor.footYaw.copy(s.yaw);if(actor===s.actors[1])actor.footYaw.multiply(s.flip);
    actor.legs.applyWorldFootTargets(actor.footTargets,actor.footYaw);actor.legs.pants?.update?.();
  }
  function applyHands(actor) {
    actor.root.updateWorldMatrix(true,false);actor.hands.parent.updateWorldMatrix(true,false);
    actor.hands.parent.getWorldQuaternion(actor.handInverse).invert();
    for(const side of SIDES) {
      actor.handLocal.copy(actor.handTargets[side]);actor.hands.parent.worldToLocal(actor.handLocal);
      const socket=actor.handSockets[side]; // Existing driver-owned sockets, cached once; no hand mesh reconstruction.
      socket.position.copy(actor.handLocal);socket.quaternion.copy(actor.handInverse).multiply(actor.root.quaternion);socket.visible=true;
      actor.hands.applyToolCalibration(side,null);socket.updateMatrix();
    }
  }
  function eyeWorld(actor){actor.neck.updateWorldMatrix(true,false);return actor.neck.localToWorld(actor.eye.copy(actor.eyeOffset));}
  function aimEye(actor,target) {
    actor.neck.parent.updateWorldMatrix(true,false);
    actor.neck.parent.worldToLocal(actor.sourceLocal.copy(actor.eye));actor.neck.parent.worldToLocal(actor.targetLocal.copy(target));
    actor.targetLocal.sub(actor.sourceLocal);
    const yaw=Math.max(-38*Math.PI/180,Math.min(38*Math.PI/180,Math.atan2(actor.targetLocal.x,actor.targetLocal.z)));
    const pitch=Math.max(-32*Math.PI/180,Math.min(32*Math.PI/180,-Math.atan2(actor.targetLocal.y,Math.max(.0001,Math.hypot(actor.targetLocal.x,actor.targetLocal.z))))); // Exact preview gaze limits and parent-space direction; no camera deadzone.
    actor.neck.rotation.set(pitch,yaw,0,'XYZ');
  }
  function expectedOverwriteKind(node,property,current,base,applied) {
    const actor=session?.actors.find(a=>a.root===node||a.legs.group===node||a.neck===node); // Only the two captured rigs may renew ordinary animation baselines.
    if(!actor)return null;
    if(node===actor.root && property==='position') {
      // Player grounding and NPC idle movement rewrite visual roots from their unmoving logical tile every frame.
      return Math.hypot(current.x-base.x,current.z-base.z)<.35 && Math.abs(current.y-base.y)<.65 ? 'native-reset' : null;
    }
    if(property==='quaternion') {
      // Standard locomotion/facing/idle pose may reset a joint to its pre-dance quaternion.
      const dot=Math.abs(current.x*base.x+current.y*base.y+current.z*base.z+current.w*base.w);
      if(dot>.98)return 'native-reset';
      // Ordinary facing maintenance assigns only rotation.y, preserving the dance tilt in Euler X/Z.
      // The compositor owns that recognition; the dance reapplies its full pose this same frame.
      if(window.ActorRigCompositor?.isPartialYawWrite?.(current,applied,base))return 'partial-yaw';
      // Facing maintenance writes root and legs as a pair (applyFacingDeadzone): the legs half is a
      // pure-yaw compensation against the identity the dance stamps, with no tilt to leak, so the
      // compositor's tilt guard rightly rejects it there. Accept it here by shape; the dance
      // reapplies identity this same frame, and a real takeover still cancels via root/position.
      if(node===actor.legs.group && Math.abs(current.x)<5e-4 && Math.abs(current.z)<5e-4)return 'partial-yaw';
    }
    return null;
  }
  function recordPoseConflict(node,property,current,base,applied) {
    // Failure path only (a rejected overwrite ends the dance): identify the displaced transform so a
    // single Pixel Probe repro names the cancelling writer's target instead of guessing from the tilt.
    const index=session?.actors.findIndex(a=>a.root===node||a.legs.group===node||a.neck===node) ?? -1;
    const actor=index>=0?session.actors[index]:null;
    const role=!actor?'unknown':node===actor.root?'root':node===actor.legs.group?'legs':'neck';
    const angleDeg=(a,b)=>2*Math.acos(Math.min(1,Math.abs(a.x*b.x+a.y*b.y+a.z*b.z+a.w*b.w)))*180/Math.PI;
    lastPoseConflict={actor:index===0?'player':index===1?'partner':'unknown',node:role,property,
      ...(property==='quaternion'
        ? {currentEulerDeg:window.ActorRigCompositor?.quaternionEulerDeg?.(current) ?? null,
           appliedEulerDeg:window.ActorRigCompositor?.quaternionEulerDeg?.(applied) ?? null,
           baseEulerDeg:window.ActorRigCompositor?.quaternionEulerDeg?.(base) ?? null,
           angleFromAppliedDeg:angleDeg(current,applied),angleFromBaseDeg:angleDeg(current,base)}
        : {current:{x:current.x,y:current.y,z:current.z},applied:{x:applied.x,y:applied.y,z:applied.z},
           base:{x:base.x,y:base.y,z:base.z}})};
  }
  function applyFrame() {
    const s=session;if(!s)return false;
    if(s.poseSession) {
      let resets=0,partialYawResets=0; // Count only accepted native overwrites, not arbitrary teleports or new cutscene poses.
      const accepted=s.poseSession.acceptExpectedOverwrites?.((node,property,current,base,applied)=> {
        const kind=expectedOverwriteKind(node,property,current,base,applied);
        if(kind){resets++;if(kind==='partial-yaw')partialYawResets++;}
        else recordPoseConflict(node,property,current,base,applied); // Rejected writers are identified for Pixel Probe before the dance ends.
        return !!kind;
      });
      if(!accepted || !s.poseSession.owns()){ // Unknown writers still end the dance without taking over their pose.
        if(!lastPoseConflict)lastPoseConflict={actor:'unknown',node:'unknown',property:'unknown',reason:'parent-changed-or-claim-lost'}; // Reparent/newer-owner cancellations never reach the accept callback; still name the class for Pixel Probe.
        return false;
      }
      s.nativeResets+=resets;s.partialYawResets+=partialYawResets;
    }
    try {
    const pose=sample(s.elapsed,s.pose),rock=Math.sin(pose.progress*Math.PI*8),amplitude=Math.abs(rock),support=rock>=0?1:0; // Lower dancer supports the alternating hop and bends smoothly with it.
    if(s.lastSupport!==null && support!==s.lastSupport)s.actors[support].root.localToWorld(s.supportPoint.copy(s.actors[support].hipLocal)); // Transfer the pivot onto the partner's actual landing position.
    s.yaw.setFromAxisAngle(s.up,s.heading+pose.spin);s.tilt.setFromAxisAngle(s.xAxis,s.baseTilt+pose.tilt*.65);s.rotation.copy(s.yaw).multiply(s.tilt);
    for(let i=0;i<2;i++)placeActor(s.actors[i],i,amplitude,support);
    if(s.lastSupport===null)s.actors[support].root.localToWorld(s.supportPoint.copy(s.actors[support].hipLocal));
    s.lastSupport=support;
    for(let i=0;i<2;i++) {
      const actor=s.actors[i]; // The non-hopper pivots over planted soles; the hopper orbits around that support rather than dragging both feet around a midpoint.
      s.radial.set(0,0,i===support?0:(i===0?-1:1)*s.separation).applyQuaternion(s.yaw);
      s.delta.copy(actor.hipLocal).multiply(actor.worldScale).applyQuaternion(actor.root.quaternion); // Rock around the real posterior so a body tilt does not drag planted hips sideways.
      actor.root.position.x=s.supportPoint.x+s.radial.x-s.delta.x;actor.root.position.z=s.supportPoint.z+s.radial.z-s.delta.z;
      const floor=deps?.surfaceY?.(actor.root.position.x,actor.root.position.z,actor.floor) ?? actor.floor; // Reuse the existing support registry after pivot transfer, including raised furniture.
      actor.root.position.y+=floor-actor.floor;actor.floor=floor;
      actor.root.updateWorldMatrix(true,false);
      prepareGrounding(actor);
    }
    if(!constrainPair(support))return false;
    for(const actor of s.actors){for(const side of SIDES)actor.handTargets[side].copy(actor.targets[side]);applyLegs(actor);applyHands(actor);}
    const a=s.actors[0],b=s.actors[1]; // Two fixed mutual-gaze passes reproduce the preview's moving eye-marker contact without a convergence search.
    for(let i=0;i<2;i++){eyeWorld(a);eyeWorld(b);aimEye(a,b.eye);aimEye(b,a.eye);}
    eyeWorld(a);eyeWorld(b);updateCameraView();
    return true;
    } finally {
      s.poseSession?.stamp(); // Capture all action-authored output, including partial frames rejected by the reach solver.
    }
  }
  function update(dt,paused=false,currentArea='town') {
    if(!session)return;
    if(session.cameraRecord && window.CinematicCameraRuntime?.activeRecord?.()!==session.cameraRecord){stop('camera-taken-over');return;}
    if(currentArea!=='town'||!session.player.parent||!session.partner.parent||session.walker.root!==session.partner||session.walker.area!=='town'
      ||session.actors.some(a=>a.model.userData.proceduralHandRig!==a.hands||!a.legs.group.parent)
      ||deps?.getPlayerModel?.()!==session.actors[0].model||session.walker.avatarGroup!==session.actors[1].model){stop('partner-or-scene-gone');return;}
    for(const actor of session.actors)if(actor.anatomyRevision!==actor.legs.anatomyRevision?.()) {
      if(!refreshLegAnatomy(actor)){stop('waiting-for-leg-anatomy');return;}
      session.hopHeight=Math.min(...session.actors.map(a=>Math.min(a.legLength*.42,a.reach.left*.35,a.reach.right*.35))); // A late GLB keeps its actual sole height and fixed leg reach.
    }
    if(!paused){const step=Math.max(0,Math.min(.05,Number(dt)||0));session.elapsed+=step;if(session.cameraMode==='orbit')session.orbitAzimuth-=ORBIT_SPEED*step;} // Counter-spin advances only with the dance, never while paused.
    try {
      if(!applyFrame()){stop(session?.poseSession && !session.poseSession.owns()?'pose-owner-taken-over':'anatomical-reach');return;}
    } catch(error) {
      stop('pose-solver-exception'); // The compositor stamps and releases the partially authored frame before other actions resume.
      window.__farmLog?.('[festival dance] pose solver failed: '+String(error?.message||error),'social');
      return;
    }
    deps?.refreshCamera?.(); // Reuses game.js's cinematic collision/framing owner after this frame's paired pose settles.
  }
  function diagnostics() {
    return {latestChange:'Paired dance zeroes weapon stance yaw/drop at start, accepts partial rotation.y facing writes that preserve its tilt, restores the clean quaternion after such a write, and reports rejected pose overwrites in lastPoseConflict.',
      active:!!session,lastStopReason,lastStartFailure,lastPoseRelease,lastPoseConflict,poseOwnership:session?.poseSession?'actor-rig-compositor':'legacy-fallback',suppressedNpcSocialRenderFrames:window.NpcSocialInhibition?.getDebug?.()?.poseOwnedSkips ?? 0,...(session?{npcId:session.walker.rec.id,elapsedS:session.elapsed,nativeResets:session.nativeResets,partialYawResets:session.partialYawResets,reachFallbacks:session.reachFallbacks,unjoinedHandFrames:session.unjoinedHandFrames,progress:session.pose.progress,
        baseTiltDeg:session.baseTilt*180/Math.PI,authorDurationS:DURATION_S,authorRevolutions:2,
        actors:session.actors.map(a=>({species:a.model.userData.speciesId,gender:a.model.userData.gender,rigScale:{x:a.worldScale.x,y:a.worldScale.y,z:a.worldScale.z},verticalLegFactor:a.verticalFactor,pantsDepthBias:a.pants?.maskUniforms?.uPantsDepthBias?.value??null,grounded:a.grounded,crouch:a.crouch,supportSlides:a.supportSlides,legLength:a.legLength,armReach:a.reach,neckDeg:{pitch:a.neck.rotation.x*180/Math.PI,yaw:a.neck.rotation.y*180/Math.PI},handReachRatio:Object.fromEntries(SIDES.map(side=>[side,a.handTargets[side].distanceTo(a.worldShoulders[side])/a.reach[side]]))})),
        cameraMode:session.cameraMode,shoulderOffsetH:session.shoulderOffsetH,orbitAzimuthDeg:session.orbitAzimuth*180/Math.PI,orbitSpeedDegS:-4,
        cameraPosition:{x:session.cameraPosition.x,y:session.cameraPosition.y,z:session.cameraPosition.z},cameraTarget:{x:session.cameraTarget.x,y:session.cameraTarget.y,z:session.cameraTarget.z}}:{})};
  }
  window.FestivalWheelDanceRuntime=Object.freeze({init,start,stop,update,isActive:()=>!!session,activeFor,isPartner,elapsedSeconds,sample,diagnostics,toggleCameraView,cameraButton});
})();
