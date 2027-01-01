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
  function buildAssembly(THREE = root.THREE) {
    const group = new THREE.Group();
    group.name = 'tnakatong_assembly';
    group.userData.tnakatongAssembly = true;
    group.userData.mouths = [];
    root.AuthoredFurniture.load(KEY).then(data => {
      if (group.userData.disposed) return;
      if (!data?.parts?.length) throw new Error('T\'nakatong furniture export missing');
      const model = root.AuthoredFurniture.buildGroup(data); // Native hollow-hoop geometry + authored surface colors.
      model.position.set(-PIVOT[0],-PIVOT[1],-PIVOT[2]);
      group.add(model);
      model.traverse(mesh=>{if(mesh.isMesh)coalesceDrawGroups(mesh);});
      const tubes = data.parts.filter(p=>/^Pitch tube /.test(p.name)).sort((a,b)=>b.transform.sy-a.transform.sy);
      group.userData.mouths = tubes.map(p => {
        const t=p.transform, mesh=model.userData.meshById.get(p.id);
        const normal=new THREE.Vector3(0,1,0).applyQuaternion(mesh.quaternion);
        const centre=new THREE.Vector3(t.x,t.y,t.z).addScaledVector(normal,t.sy*.5).add(model.position);
        return {centre,normal};
      });
      root.WorldRenderPipeline?.markShellOutline?.(model); // Real curved 3D tubes, never PNG outline replay.
      if (root.HobunjiRenderLayers?.SHELL_OUTLINE != null && !root.WorldRenderPipeline) model.traverse(m=>{if(m.isMesh)m.layers.enable(root.HobunjiRenderLayers.SHELL_OUTLINE);});
    }).catch(error => { state.error=String(error.message||error); root.__farmLog?.('[T\'nakatong] '+state.error,'warn'); });
    return group;
  }
  function dispose(group) {
    if (!group) return;
    group.userData.disposed = true; // Late load must not mount an abandoned prop.
    group.traverse(m => {
      if (!m.isMesh) return;
      m.geometry?.dispose?.();
      for (const material of Array.isArray(m.material)?m.material:[m.material]) material?.dispose?.();
    }); // Textures belong to the shared furniture cache.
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
    pulses[side]={index,started:performance.now()-(a?.durationS||.24)*1000*(a?.strikeFrac||.42)};
  }
  function action(side){return root.HeldActionAnimations?.[side==='left'?'tnakatongPlayLeft':'tnakatongPlayRight'];}
  function applyHolder(holder, assembly, avatar, posteriorY, now=performance.now()){
    state.holder=holder;state.assembly=assembly;
    const side=state.side, a=action(side), pulse=pulses[side];
    const t=pulse?Math.min(1,Math.max(0,(now-pulse.started)/((a?.durationS||.24)*1000))):0;
    const pose=root.KurrayaInstrument?.notePoseAt?.(a,t)||a?.poses?.neutral;
    if(!pose)return;
    state.pose=pose; // Shared with the body stance composer.
    holder.position.set(pose.x,a?.posteriorRelative ? .53 : pose.y,pose.z);
    holder.rotation.set(pose.pitch*Math.PI/180,pose.yaw*Math.PI/180,pose.roll*Math.PI/180,'YXZ');
    holder.scale.setScalar(pose.scale||1);
    // Posterior-relative height follows different species instead of scaling the pipes themselves.
    if (a?.posteriorRelative && Number.isFinite(posteriorY)) root.KurrayaInstrument?.placeFromPosterior?.(holder,avatar,pose,posteriorY);
  }
  function target(){
    handTarget.holder=state.holder?.visible && state.assembly?.parent===state.holder ? state.holder : null;
    return handTarget.holder?handTarget:null;
  }
  // Geometry-derived contact points, shared by gameplay and the Attack Editor.
  function placeHands(record,holder,calibration,preview=null){
    const assembly=preview?.assembly || state.assembly;
    const mouths=assembly?.userData?.mouths;
    if(!mouths?.length)return false;
    const T=record.THREE;
    const scratch=record._tnakatongHands ||= {point:new T.Vector3(),rotation:new T.Quaternion(),normal:new T.Vector3(),axis:new T.Vector3(0,1,0),world:new T.Quaternion()};
    assembly.updateWorldMatrix(true,false);
    assembly.getWorldQuaternion(scratch.world);
    const now=performance.now();
    for(const side of SIDES){
      const pulse=preview? (preview.side===side?{index:side==='left'?1:6,progress:preview.progress,animation:preview.animation}:null):pulses[side];
      const a=pulse?.animation||action(side), t=pulse?.progress ?? (pulse?Math.min(1,Math.max(0,(now-pulse.started)/((a?.durationS||.24)*1000))):0);
      if(!preview&&pulse&&t>=1)pulses[side]=null;
      const mouth=mouths[(pulse && t<1) ? pulse.index : (side==='left'?1:6)]||mouths[0];
      const windup=a?.windupFrac||.22,strike=a?.strikeFrac||.42,hold=a?.holdFrac||.50;
      const idle=.065,peak=.14; // World-local approach distances above the rim; palm rests clear between notes.
      const offset=!pulse||t>=1?idle:t<windup?idle+(peak-idle)*t/windup:t<strike?peak*(strike-t)/(strike-windup):t<hold?0:idle*(t-hold)/(1-hold);
      scratch.point.copy(mouth.centre).addScaledVector(mouth.normal,offset);
      assembly.localToWorld(scratch.point);
      scratch.normal.copy(mouth.normal).applyQuaternion(scratch.world).normalize();
      scratch.rotation.setFromUnitVectors(scratch.axis,scratch.normal);
      record.rig.placeHandWorld?.(side,scratch.point,scratch.rotation,calibration);
    }
    return true;
  }
  root.TnakatongInstrument={buildAssembly,dispose,begin,end,note,applyHolder,target,placeHands,
    isActive:()=>state.active,
    bodyPose:()=>state.active?state.pose:null,
    handProgress:side=>{const p=pulses[side],a=action(side);return p?Math.min(1,Math.max(0,(performance.now()-p.started)/((a?.durationS||.24)*1000))):0;},
    diagnostics:()=>({active:state.active,modelReady:!!state.assembly?.userData?.mouths?.length,notes:state.count,left:!!pulses.left,right:!!pulses.right,error:state.error})};
})(window);
