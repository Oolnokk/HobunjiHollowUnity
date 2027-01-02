// The T'nakatong owns only its native prop and palm presentation. Music,
// controls, note timing and acquisition remain with the shared music/barter systems.
(function (root) {
  'use strict';
  const KEY = 'tnakatong'; // Shared tool, authored furniture and instrument slot key.
  const PIVOT = [0, .53, .12]; // Centre of the supplied, already tilted carry export.
  const state = { active:false, holder:null, assembly:null, side:'left', count:0, error:null, pose:null };
  const SIDES = ['left','right']; // Stable iteration order for contact updates.
  const handTarget = {holder:null,toolKey:KEY,gripContext:'melee'}; // Reused by the final-render hand driver.
  const pulses = { left:null, right:null }; // Independent hands can overlap on quick notes.
  // Furniture face overrides alternate around each tube. Reorder only this
  // non-interactive held mesh's render index, not its authored face geometry.
  function coalesceDrawGroups(mesh) {
    const g=mesh.geometry;
    if (!g?.groups?.length || g.index || !Array.isArray(mesh.material)) return;
    const byMaterial=new Map(); // One draw per surface material instead of one per alternating quad.
    for(const group of g.groups){
      const indices=byMaterial.get(group.materialIndex)||[];
      for(let i=group.start;i<group.start+group.count;i++)indices.push(i);
      byMaterial.set(group.materialIndex,indices);
    }
    const indices=[]; g.clearGroups();
    for(const [material,vertices] of byMaterial){
      g.addGroup(indices.length,vertices.length,material);
      indices.push(...vertices);
    }
    g.setIndex(indices);
  }
  const live = new Set(); // Held props that a new dye or carving rebuilds in place.
  const savedStyle = () => ({ dyes: root.ToolDyes?.options(KEY), carving: root.WoodEngraving?.toolCarving(KEY) });
  function buildAssembly(THREE = root.THREE) {
    const group = new THREE.Group();
    group.name = 'tnakatong_assembly';
    group.userData.tnakatongAssembly = true;
    group.userData.mouths = [];
    live.add(group);
    populate(group, THREE);
    return group;
  }
  function release(object) {
    object.traverse(m => {
      if (!m.isMesh) return;
      m.geometry?.dispose?.();
      for (const material of Array.isArray(m.material)?m.material:[m.material]) material?.dispose?.();
    }); // Textures belong to the shared furniture cache.
  }
  // The authored pipes in the player's dyes and carving, centred on the carry pivot.
  // The station and dye previews pass a style that is not saved yet.
  async function buildModel(style = savedStyle(), THREE = root.THREE) {
    const data = await root.AuthoredFurniture.load(KEY);
    if (!data?.parts?.length) throw new Error('T\'nakatong furniture export missing');
    const model = await root.TnakatongStyle.build(data, { ...style, THREE }); // Native hollow-hoop geometry.
    model.position.set(-PIVOT[0],-PIVOT[1],-PIVOT[2]);
    model.traverse(mesh=>{if(mesh.isMesh)coalesceDrawGroups(mesh);});
    return { model, data };
  }
  function populate(group, THREE) {
    const request = group.userData.request = (group.userData.request || 0) + 1;
    buildModel(savedStyle(), THREE).then(({ model, data }) => {
      if (group.userData.disposed || group.userData.request !== request) return release(model);
      for (const old of [...group.children]) { group.remove(old); release(old); }
      group.add(model);
      const tubes = data.parts.filter(p=>/^Pitch tube /.test(p.name)).sort((a,b)=>b.transform.sy-a.transform.sy);
      group.userData.mouths = tubes.map(p => {
        const t=p.transform, mesh=model.userData.meshById.get(p.id);
        const normal=new THREE.Vector3(0,1,0).applyQuaternion(mesh.quaternion);
        const centre=new THREE.Vector3(t.x,t.y,t.z).addScaledVector(normal,t.sy*.5).add(model.position);
        return {centre,normal};
      });
      root.WorldRenderPipeline?.markShellOutline?.(model); // Real curved 3D tubes, never PNG outline replay.
      if (root.HobunjiRenderLayers?.SHELL_OUTLINE != null && !root.WorldRenderPipeline) model.traverse(m=>{if(m.isMesh)m.layers.enable(root.HobunjiRenderLayers.SHELL_OUTLINE);});
    }).catch(error => {
      if(group.userData.disposed)return;
      group.userData.loadError=String(error.message||error);
      state.error=group.userData.loadError; root.__farmLog?.('[T\'nakatong] '+state.error,'warn');
    });
  }
  function restyle() { for (const group of live) populate(group, root.THREE); }
  function dispose(group) {
    if (!group) return;
    group.userData.disposed = true; // Late load must not mount an abandoned prop.
    live.delete(group);
    release(group);
    if(state.assembly===group){state.assembly=null;state.holder=null;}
  }
  function begin(){state.active=true;state.pose=null;state.count=0;state.error=null;state.side='left';pulses.left=pulses.right=null;}
  function end(){state.active=false;state.pose=null;pulses.left=pulses.right=null;state.holder=null;state.assembly=null;}
  function note(data={}) {
    if(!state.active)return;
    const index=Number.isInteger(data.noteIndex)?Math.max(0,Math.min(7,data.noteIndex)):0; // Both hosted transports publish a physical tube index.
    const side=state.count++%2===0?'left':'right';
    state.side=side;
    const a=action(side); // The sounded note arrives on impact, not at windup.
    const now=performance.now(), stamp=Number(data.strikeAtEpochMs); // Scheduled Web Audio strikes share an absolute clock across iframes.
    const predicted=stamp-Number(performance.timeOrigin);
    const strikeAt=Number.isFinite(predicted)&&Math.abs(predicted-now)<1000?predicted:now;
    pulses[side]={index,started:strikeAt-(a?.durationS||.24)*1000*(a?.strikeFrac??.42)};
  }
  function action(side){return root.HeldActionAnimations?.[side==='left'?'tnakatongPlayLeft':'tnakatongPlayRight'];}
  function applyHolder(holder, assembly, avatar, posteriorY, now=performance.now()){
    state.holder=holder;state.assembly=assembly;
    const side=state.side, a=action(side), pulse=pulses[side];
    const t=pulse?Math.min(1,Math.max(0,(now-pulse.started)/((a?.durationS||.24)*1000))):0;
    const pose=root.KurrayaInstrument?.notePoseAt?.(a,t)||a?.poses?.neutral;
    if(!pose)return;
    state.pose=pose; // Shared with the body stance composer.
    applyPose(holder,pose,avatar,posteriorY,a?.posteriorRelative);
  }
  // Shared by gameplay and the editor: no weapon grip-pivot offset on volumetric pipes.
  function applyPose(holder,pose,avatar,posteriorY,posteriorRelative){
    const n=v=>Number.isFinite(Number(v))?Number(v):0;
    holder.position.set(n(pose.x),posteriorRelative? .53 : n(pose.y),n(pose.z));
    holder.rotation.set(n(pose.pitch)*Math.PI/180,n(pose.yaw)*Math.PI/180,n(pose.roll)*Math.PI/180,'YXZ');
    holder.scale.setScalar(Math.max(.01,n(pose.scale)||1));
    if(posteriorRelative&&Number.isFinite(posteriorY)) root.KurrayaInstrument?.placeFromPosterior?.(holder,avatar,pose,posteriorY);
  }
  function target(){
    handTarget.holder=state.holder?.visible && state.assembly?.parent===state.holder ? state.holder : null;
    return handTarget.holder?handTarget:null;
  }
  // Geometry-derived contact points, shared by gameplay and the Attack Editor.
  function placeHands(record,holder,calibration,preview=null,handHeight=.108){
    const assembly=preview?.assembly || state.assembly;
    const mouths=assembly?.userData?.mouths;
    if(!mouths?.length||assembly.parent!==holder||!record.rig?.placeHandWorld)return false;
    const T=record.THREE;
    const scratch=record._tnakatongHands ||= {point:new T.Vector3(),rotation:new T.Quaternion(),wristBasis:new T.Quaternion(),calibrationOffset:new T.Vector3(),normal:new T.Vector3(),up:new T.Vector3(),right:new T.Vector3(),shoulder:new T.Vector3(),scale:new T.Vector3(),normalMatrix:new T.Matrix3(),basis:new T.Matrix4()}; // Single reusable contact frame.
    assembly.updateWorldMatrix(true,false);
    scratch.normalMatrix.getNormalMatrix(assembly.matrixWorld);
    const now=performance.now();
    const rig=record.rig;
    const socketParent=rig.group; // Hand socket's actual parent; only its world scale affects the palm landmark.
    if(socketParent)socketParent.getWorldScale(scratch.scale); else scratch.scale.set(1,1,1);
    const palmToWrist=.23*Math.max(0,Number(handHeight)||0)*Math.abs(scratch.scale.y); // Canonical paper-hand palm centre is local -0.23 hand heights.
    for(const side of SIDES){
      const pulse=preview? (preview.side===side?{index:side==='left'?1:6,progress:preview.progress,animation:preview.animation}:null):pulses[side];
      const a=pulse?.animation||action(side),t=pulse?.progress??(pulse?Math.min(1,Math.max(0,(now-pulse.started)/((a?.durationS||.24)*1000))):0);
      if(!preview&&pulse&&t>=1)pulses[side]=null;
      const mouth=mouths[(pulse&&t<1)?pulse.index:(side==='left'?1:6)]||mouths[0];
      const windup=Math.max(.001,a?.windupFrac??.22),strike=Math.max(windup+.001,a?.strikeFrac??.42),hold=Math.max(strike,a?.holdFrac??.50);
      const idle=.065,peak=.14; // Distances above the rim; palm rests clear between notes.
      const offset=!pulse||t>=1?idle:t<windup?idle+(peak-idle)*t/windup:t<strike?peak*(strike-t)/(strike-windup):t<hold?0:idle*(t-hold)/Math.max(.001,1-hold);
      scratch.point.copy(mouth.centre).addScaledVector(mouth.normal,offset);
      assembly.localToWorld(scratch.point);
      // Build the desired ANATOMICAL frame: the source palm points along -Z.
      // The rig's model calibration and right-hand half-turn are downstream of the socket.
      scratch.normal.copy(mouth.normal).applyMatrix3(scratch.normalMatrix).normalize();
      if(socketParent&&rig.copySolvedShoulderForPreview?.(side,scratch.shoulder)){
        socketParent.localToWorld(scratch.shoulder);
        scratch.up.copy(scratch.shoulder).sub(scratch.point);
      }else scratch.up.set(0,1,0);
      scratch.up.addScaledVector(scratch.normal,-scratch.up.dot(scratch.normal));
      if(scratch.up.lengthSq()<1e-8){
        scratch.up.set(1,0,0).addScaledVector(scratch.normal,-scratch.normal.x);
        if(scratch.up.lengthSq()<1e-8)scratch.up.set(0,0,1).addScaledVector(scratch.normal,-scratch.normal.z);
      }
      scratch.up.normalize();
      scratch.right.crossVectors(scratch.up,scratch.normal).normalize();
      scratch.basis.makeBasis(scratch.right,scratch.up,scratch.normal);
      scratch.rotation.setFromRotationMatrix(scratch.basis);
      scratch.point.addScaledVector(scratch.up,palmToWrist); // The canonical palm centre is below the anatomical origin.
      // Convert anatomical orientation back to a grip socket orientation. Both
      // sides must undo their actual calibration, including the right GLB's half-turn.
      scratch.wristBasis.identity();
      rig.copyGripWristBasis?.(side,scratch.wristBasis,side,calibration);
      scratch.rotation.multiply(scratch.wristBasis.invert()).normalize();
      if(calibration?.position){
        const p=calibration.position; // The calibration child translates in the socket frame, not the anatomical frame.
        scratch.calibrationOffset.set(Number(p.x)||0,Number(p.y)||0,Number(p.z)||0)
          .applyQuaternion(scratch.rotation).multiplyScalar(Math.abs(scratch.scale.y));
        scratch.point.sub(scratch.calibrationOffset);
      }
      rig.placeHandWorld(side,scratch.point,scratch.rotation,calibration);
    }
    return true;
  }
  root.TnakatongInstrument={buildAssembly,buildModel,restyle,dispose,begin,end,note,applyHolder,applyPose,target,placeHands,
    isActive:()=>state.active,
    bodyPose:()=>state.active?state.pose:null,
    handProgress:side=>{const p=pulses[side],a=action(side);return p?Math.min(1,Math.max(0,(performance.now()-p.started)/((a?.durationS||.24)*1000))):0;},
    diagnostics:()=>({active:state.active,modelReady:!!state.assembly?.userData?.mouths?.length,notes:state.count,left:!!pulses.left,right:!!pulses.right,error:state.assembly?.userData?.loadError||state.error})};
})(window);
