const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const context={window:{}};
vm.runInNewContext(fs.readFileSync('docs/js/held-ground-pose.js','utf8'),context);
const {contractedZ,minimumY,chooseAngle}=context.window.HeldGroundPose;
assert.equal(context.window.HeldGroundPose.originalGeometryFor(undefined),undefined,"cold editor can ask before the tool mesh exists");
assert.doesNotThrow(()=>context.window.HeldGroundPose.prepareGeometryUpdate(undefined));
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,`${a} vs ${b}`);
const segments=[{a:-2,b:-1},{a:1,b:3}];
close(contractedZ(0,0,segments,.5),0);
close(contractedZ(-3,0,segments,.5),-2.5);
close(contractedZ(4,0,segments,.5),3);
close(contractedZ(3,0,segments,.5)-contractedZ(1,0,segments,.5),1);
close(contractedZ(1,0,segments,.5)-contractedZ(-1,0,segments,.5),2);
close(contractedZ(2,2,segments,.5),2);
const points=[{a:-1,b:1},{a:0,b:0}];
const angle=chooseAngle(points,1,.5);assert.ok(angle>0&&angle<Math.PI/2);
assert.ok(minimumY(points,1,angle)>=.5);
assert.equal(chooseAngle(points,1,.5,()=>false),null);
assert.equal(chooseAngle(points,2,.5),0);
assert.equal(chooseAngle([{a:0,b:0}],0,.5),null);
console.log('held ground pose: pure contraction and rotation checks passed');

// Protruding axe head: contact X is not a fictitious full-width rectangle.
const box={min:{x:-1,y:-2},max:{x:1,y:2}};
const axe=[{x:-.1,z:-2},{x:.1,z:-2},{x:.1,z:1},{x:1,z:1},{x:1,z:2},{x:-.1,z:2}];
const contacts=[];assert.equal(context.window.HeldGroundPose.contactVertices(box,axe,[{a:0,b:.5}],contacts),true);
assert.ok(contacts.some(p=>p.x===1&&p.z===2));
assert.ok(!contacts.some(p=>p.x===1&&p.z===-2));
assert.ok(contacts.some(p=>Math.abs(p.x-.1)<1e-6&&p.z===.5),'edge split at shortening boundary');
assert.equal(context.window.HeldGroundPose.contactVertices(box,[{x:2,z:0},{x:0,z:0},{x:0,z:1}],[],contacts),false);
assert.equal(contacts.length,4,'invalid outline uses rectangle');

const rope=context.window.HeldGroundPose.ropeClearance;
assert.equal(rope(2,.5,-1,3).length,2);
assert.equal(rope(2,.5,-1,1.5).length,1.5);
const drag=rope(2,.5,-1,.6);assert.equal(drag.length,1);assert.equal(drag.directionY,-.6);assert.equal(drag.trailing,true);
assert.equal(rope(2,.5,-1,-2),null);

const fixed=context.window.HeldGroundPose.fixedValue;
assert.equal(fixed(null,false,.8),null,'airborne cannot fit');
assert.equal(fixed(null,true,.4),.4,'grounded neutral fits');
assert.equal(fixed(.4,false,0),.4,'jump cannot lengthen');
assert.equal(fixed(.4,true,.7),.4,'later ground contact cannot shorten');
assert.equal(fixed(0,true,.7),0,'zero shortening is also a permanent fit');
assert.equal(rope(1,1,-1,.6).length,1,'fitted rope trails without changing its length');
assert.equal(rope(1,1,-1,2).length,1,'airborne rope never grows');

const {tracePixels}=context.window.HeldGroundPose;
const bounded=[{a:-1,b:0,x0:-.2,x1:.2}];
close(contractedZ(-1,1,bounded,.5),-.5);
close(contractedZ(-.5,1,bounded,.5),-.25);
close(contractedZ(.5,1,bounded,.5),.5);
const rgba=new Uint8ClampedArray(4*4*4);
for(const [x,y] of [[1,0],[1,1],[1,2],[2,0],[3,0],[1,3]])rgba[(y*4+x)*4+3]=255;
const traced=tracePixels(rgba,4,4,{min:{x:-1,y:-1},max:{x:1,y:1}},bounded);
assert.ok(traced.some(p=>p.x===1&&p.z===-1),'actual outer head pixel participates');
assert.ok(traced.some(p=>p.z===0),'alpha hull includes the shortening boundary');
assert.ok(!traced.some(p=>p.x===1&&p.z===1),'transparent lower corner is excluded');
console.log('bounded bands and alpha contact: ok');

// Height from the cached hull must match every original contact under live poses.
const {bakeContact,projectedContactY}=context.window.HeldGroundPose;
for(const vertices of [traced, traced.slice(0,1), traced.slice(0,2)]){
  for(const amount of [0,.125,.5,1]){
    for(const grip of [-.8,0,.6]){
      const baked=bakeContact(vertices,bounded,grip,amount);
      assert.ok(baked.hull.length>0&&baked.hull.length<=vertices.length);
      const matrix={elements:Array(16).fill(0)};
      matrix.elements[13]=.35;
      for(let step=0;step<720;step++){
        const theta=step*Math.PI/360;
        matrix.elements[1]=Math.cos(theta)*.7;
        matrix.elements[5]=Math.sin(theta)*1.3;
        const expected=Math.min(...vertices.map(p=>matrix.elements[1]*p.x
          -matrix.elements[5]*contractedZ(p.z,grip,bounded,amount)+.35));
        assert.ok(Math.abs(projectedContactY(baked.hull,matrix)-expected)<1e-12);
      }
    }
  }
}
assert.ok(bakeContact(traced,bounded,0,.5).hull.length<traced.length,'fitted hull drops redundant points');


const candidate=context.window.HeldGroundPose.ropeFitCandidate;
close(candidate(0,2,1,1,.3,.5),1);
close(candidate(0,2,1,.5,.3,.5),.5);
close(candidate(0,2,1,.1,.3,.5),.3);
close(candidate(1,Math.sqrt(3),1,.25,.1,.5),.5);

const preview=context.window.HeldGroundPose;
assert.equal(preview.enabled(),false);
preview.configurePreview({});
assert.equal(preview.enabled(),true);
assert.equal(preview.groundY(),0,'preview floor equals visible grid');
preview.setPreviewEnabled(false);
assert.equal(preview.enabled(),false);
assert.equal(preview.snapshot().reason,'raw-preview');
preview.setPreviewEnabled(true);
assert.equal(preview.groundY(),0);

const editor=fs.readFileSync('docs/tools/attack-animation-editor/index.html','utf8');
assert.ok(editor.includes('js/held-ground-pose.js?'),'standalone page loads shared solver');
assert.ok(editor.includes('configurePreview?.(THREE)'),'editor supplies module-scoped Three');
assert.ok(editor.includes("{ id: 'nuhongan', label: 'Nuhongan' }"),'Nuhongan uses its own preview rig, not the Tletingan donor scale');
assert.ok(editor.includes('solver.constrainWeapon(toolHolder,toolPlaneMesh,context)'),'editor runs real solver');
assert.ok(editor.includes('applyWeaponGroundPreview();'),'applied pose reaches solver');
assert.ok(editor.includes('previewAppliedGeometry()'),'Apply exits raw gizmo mode and focuses Neutral');
// Execute the production hand-sync ordering helper with instrumented owners.
const driver=fs.readFileSync('docs/js/procedural-hand-frame-driver.js','utf8');
const prepareStart=driver.indexOf('  function prepareGroundPoseForSockets(');
const prepareEnd=driver.indexOf('  function syncRigToTool(',prepareStart);
assert.ok(prepareStart>=0&&prepareEnd>prepareStart);
const syncBody=driver.slice(prepareEnd);
assert.ok(syncBody.indexOf('prepareGroundPoseForSockets(record,')<syncBody.indexOf('const primarySocket = toolSocketWorld('),'prepare must precede the first canonical socket');
{
  const calls=[],player={},state={};let editorMode=false,enabled=true,slot='weapon',fresh=false,idle=null;
  const holder={parent:{updateWorldMatrix(){calls.push('parent');}},updateMatrixWorld(){calls.push('bake');fresh=true;}};
  const record={rig:{parent:player},avatarRoot:{userData:{}}};
  const sandbox={
    gameDeps:{playerMesh:player,toolHolder:holder},inAttackEditor:()=>editorMode,
    toolGrips:{offhandIdleStateForTool(){calls.push('idle-state');return idle;}},
    global:{HeldGroundPose:{enabled:()=>enabled,hasCurrentGripPose:()=>fresh},
      WeaponToolStances:{getRuntimeState:()=>({activeSlot:slot})},
      HobunjiDualWieldWeaponVisuals:{syncNow(){calls.push('dual-sync');fresh=true;return state;}}}
  };
  const prepare=vm.runInNewContext('('+driver.slice(prepareStart,prepareEnd).trim()+')',sandbox);
  const run=(dual=null,solve={},owner=record,grip='melee')=>prepare(owner,holder,'weapon',grip,{},dual,solve);
  assert.equal(run(),null);assert.equal(calls.join(','),'idle-state,parent,bake');
  calls.length=0;run();assert.equal(calls.join(','),'idle-state','current frame avoids a duplicate bake');
  calls.length=0;fresh=false;const solve={};run({},solve);
  assert.equal(calls.join(','),'parent,dual-sync','dual owner bakes before socket sampling');
  assert.equal(solve.dualWieldState,state);assert.equal(solve.dualWieldRecord,record);
  assert.equal(solve.dualWieldSynced,true);assert.equal(solve.clearancePrepared,true);
  calls.length=0;idle={blend:1};fresh=false;assert.equal(run(),idle);
  assert.equal(calls.join(','),'idle-state,parent,dual-sync','invisible offhand follows the same fresh pose');
  calls.length=0;editorMode=true;assert.equal(run(),undefined);editorMode=false;
  enabled=false;assert.equal(run(),undefined);enabled=true;
  slot='ranged';assert.equal(run(),undefined);slot='weapon';
  assert.equal(run(null,{},record,'ranged'),undefined);
  assert.equal(run(null,{}, {rig:{parent:{}},avatarRoot:{userData:{}}}),undefined);
  assert.equal(calls.length,0,'non-player, editor, disabled and ranged paths perform no extra work');
}
const dualSource=fs.readFileSync('docs/js/dual-wield-weapon-visuals.js','utf8');
assert.ok(dualSource.includes('(leanSync || solve?.clearancePrepared)'),'both hands consume the prepared copy state even with the lean A/B off');
const author=fs.readFileSync('docs/js/weapon-geometry-author.js','utf8');
assert.ok(author.includes('originalGeometryFor?.(plane?.geometry)'),'drawing retains source coordinates during compression');
assert.ok(author.includes('weaponGeometryFitStatus'),'visible live diagnostic');
let THREE;
try{THREE=require('three');}catch(e){if(e.code!=='MODULE_NOT_FOUND'||process.env.REQUIRE_THREE==='1')throw e;}
if(THREE){
  // Actual Three transforms and buffer geometry, synthetic opaque sprite.
  // No browser/WebGL or gameplay singleton is needed to run the editor path.
  const rgba=new Uint8ClampedArray(4*16*4).fill(255);
  const w={document:{createElement:()=>({getContext:()=>({drawImage(){},getImageData(){return {data:rgba};}})})}};
  vm.runInNewContext(fs.readFileSync('docs/js/held-ground-pose.js','utf8'),{window:w});
  const solver=w.HeldGroundPose;solver.configurePreview(THREE);
  const parent=new THREE.Group(),holder=new THREE.Group(),weapon=new THREE.Group();
  parent.add(holder);holder.add(weapon);
  const source=new THREE.PlaneGeometry(.5,2),plane=new THREE.Mesh(source,new THREE.MeshBasicMaterial());
  plane.material.map={image:{width:4,height:16}};plane.rotation.x=-Math.PI/2;weapon.add(plane);weapon.userData.toolPlane=plane;
  holder.position.y=.6;holder.rotation.x=Math.PI/2;parent.updateMatrixWorld(true);
  const profile={a:-1,b:1,heightFraction:1,minSegmentScale:.5,segments:[{a:0,b:.9,x0:-.1,x1:.1}],contactOutline:[]};
  const ctx={preview:true,rig:{parent},itemKey:'test',fitIdentity:'test',primary:{position:{x:0,y:0,z:0}},basis:new THREE.Quaternion(),authoredGripZ:0,profile,allowFit:true,lightReference:holder.matrix.clone()};
  assert.equal(solver.needsFit(ctx,weapon),true);
  solver.constrainWeapon(holder,weapon,ctx);
  const result=solver.snapshot();assert.ok(result.fitted&&result.shortening>0,'preview establishes shortening from Light');
  assert.ok(result.finalMinY>=.035-1e-5,'lowest opaque contact clears floor');
  assert.ok(plane.geometry!==source,'actual displayed geometry is shortened');
  const fitted=plane.geometry;
  const positions=fitted.attributes.position; // Inspect the actual geometry submitted for drawing.
  assert.equal(positions.count,8,'each band boundary has only one shared row across the sprite');
  for(let i=0;i<positions.count;i+=2){
    close(positions.getX(i),-.25);
    close(positions.getX(i+1),.25);
    close(positions.getY(i),positions.getY(i+1));
  }
  const anchor=new THREE.Vector3(.2,-.9,0); // Outside the old horizontal band but on its shorten-able boundary.
  solver.adjustHaftPoint(plane,anchor);
  close(anchor.y,-.45);
  holder.position.y=1.5;holder.rotation.x=Math.PI/2;parent.updateMatrixWorld(true);
  delete ctx.lightReference;solver.constrainWeapon(holder,weapon,ctx);
  assert.equal(plane.geometry,fitted,'later frames retain physical length');
  close(solver.snapshot().shortening,result.shortening);
  assert.equal(solver.snapshot().contactHullBuilds,result.contactHullBuilds,'live pose changes reuse the fitted hull');
  assert.ok(result.compressionRowBuilds>0,'initial fit builds the strip layout');
  assert.equal(solver.snapshot().compressionRowBuilds,result.compressionRowBuilds,'unchanged fitted geometry never rebuilds shortening rows');
  const originalImage=plane.material.map.image;
  plane.material.map.image={...originalImage};
  solver.constrainWeapon(holder,weapon,ctx);
  assert.equal(solver.snapshot().contactHullBuilds,result.contactHullBuilds+1,'replacing weapon artwork rebuilds the hull');
  solver.setPreviewEnabled(false);
  assert.equal(plane.geometry,source,'raw mode restores original geometry');
  // A grip can be below the posterior even with every sprite pixel above the floor.
  solver.setPreviewEnabled(true);
  holder.position.set(0,1.5,0);
  holder.rotation.set(Math.PI/2,0,0);
  parent.updateMatrixWorld(true);
  assert.equal(solver.constrainWeapon(holder,weapon,{...ctx,posteriorLocalY:1.7}),true);
  close(holder.position.y,1.701);
  close(solver.authoredFrameFor(holder).holderWorld.elements[13],1.5);
  close(solver.snapshot().posteriorLift,.201);
  close(solver.snapshot().angleDeg,0);
  assert.equal(solver.snapshot().reason,'posterior-lift');

  // The real grip is off-origin. Compare against the actual sprite matrix,
  // not the solver's own pivot reconstruction (including a reflected root).
  solver.setPreviewEnabled(true);
  for(const sign of [1,-1]){
    holder.position.set(.1,.35,0);holder.rotation.set(Math.PI/2,0,0);
    weapon.position.set(.12,-.04,.17);weapon.scale.set(sign*1.2,1.2,1.2);
    plane.rotation.z=-Math.PI/6;
    const raw=new THREE.Vector3(.06,-.04,-.2);
    const grip=raw.clone().multiplyScalar(1.2).add(weapon.position);
    const point=new THREE.Vector3(raw.x,-raw.z,raw.y);
    parent.updateMatrixWorld(true);
    const before=point.clone().applyMatrix4(plane.matrixWorld);
    const offOrigin={...ctx,itemKey:'offset-pivot',profile:null,allowFit:false,primary:{position:grip},basis:new THREE.Quaternion()};
    assert.equal(solver.constrainWeapon(holder,weapon,offOrigin),true,'offset grip requires a correction');
    parent.updateMatrixWorld(true);
    const after=point.clone().applyMatrix4(plane.matrixWorld);
    close(after.distanceTo(before),0);
    close(solver.resolveGripLocal(holder,grip,new THREE.Vector3()).applyMatrix4(holder.matrixWorld).distanceTo(before),0);
    close(solver.snapshot().gripPivotDrift,0);
    assert.ok(solver.snapshot().finalMinY>=.035-1e-5);
  }
  weapon.position.set(0,0,0);weapon.scale.set(1,1,1);plane.rotation.z=0;
  solver.setPreviewEnabled(false);
  // A short character's second hand may have no reachable solution. The weapon is still never left buried: the
  // ordinary pose is kept and the whole weapon is raised by a bounded amount (grip moves straight up) rather than
  // swung into a different orientation.
  solver.setPreviewEnabled(true);
  holder.position.set(0,.25,0);holder.rotation.set(Math.PI/2,0,0);
  parent.updateMatrixWorld(true);
  const reachBlocked={...ctx,itemKey:'reach-blocked',profile:null,allowFit:false,secondary:{position:{x:0,y:0,z:.4}}};
  const gripBefore=new THREE.Vector3().applyMatrix4(holder.matrixWorld);
  assert.equal(solver.constrainWeapon(holder,weapon,reachBlocked),true);
  parent.updateMatrixWorld(true);
  const reachResult=solver.snapshot();
  assert.ok(reachResult.finalMinY>=.035-1e-7,'unavailable secondary reach cannot suppress clearance');
  assert.ok(reachResult.gripLift>0&&reachResult.gripLift<=.15+1e-6,'a bounded lift, not a different pose');
  assert.ok(/lift|relaxed/.test(reachResult.clearanceStrategy),reachResult.clearanceStrategy);
  const gripAfter=new THREE.Vector3().applyMatrix4(holder.matrixWorld);
  close(gripAfter.clone().sub(gripBefore).distanceTo(new THREE.Vector3(0,reachResult.gripLift,0)),0);
  // A grip already below ground cannot clear through a pivot alone. Within the lift limit the ordinary rotation is
  // kept and only the residual is lifted; shortening is unchanged.
  holder.position.set(0,-.08,0);holder.rotation.set(Math.PI/2,0,0);parent.updateMatrixWorld(true);
  assert.equal(solver.constrainWeapon(holder,weapon,{...reachBlocked,secondary:null,itemKey:'below-ground'}),true);
  parent.updateMatrixWorld(true);
  const liftResult=solver.snapshot();
  assert.ok(liftResult.gripLift>=.115-1e-6&&liftResult.gripLift<=.15+1e-6,'lift stays within the limit: '+liftResult.gripLift);
  close(liftResult.shortening,0);
  assert.ok(liftResult.finalMinY>=.035-1e-7);close(liftResult.gripPivotDrift,0);
  // Beyond the limit the last-resort flat pose takes over, still front face up, and lifts only the residual.
  holder.position.set(0,-.3,0);holder.rotation.set(Math.PI/2,0,0);parent.updateMatrixWorld(true);
  assert.equal(solver.constrainWeapon(holder,weapon,{...reachBlocked,secondary:null,itemKey:'far-below-ground'}),true);
  parent.updateMatrixWorld(true);
  const deepResult=solver.snapshot(),deepFront=new THREE.Vector3(plane.matrixWorld.elements[8],plane.matrixWorld.elements[9],plane.matrixWorld.elements[10]).normalize();
  assert.equal(deepResult.clearanceStrategy,'flat-plus-minimum-lift');
  close(deepResult.gripLift,.335);assert.ok(deepFront.y>.999,'last resort keeps the front face up');
  assert.ok(deepResult.finalMinY>=.035-1e-7);
  solver.setPreviewEnabled(false);
  // Real Three replay: weapon stance bakes a corrected world matrix, then
  // restores authored locals as the runtime does. The occluder must not undo
  // that correction by calling native updateWorldMatrix on the sprite.
  {
    const scene=new THREE.Scene();scene.add(parent);
    const colorHolder=holder.position.clone(),colorQ=holder.quaternion.clone();
    const colorMatrix=plane.matrixWorld.clone();
    holder.__weaponToolStanceMatrixHook=true;
    holder.position.y-=.75;holder.quaternion.identity();holder.updateMatrix();
    const normalActor=new THREE.Group();scene.add(normalActor);
    const normalPlane=new THREE.Mesh(new THREE.PlaneGeometry(1,1),new THREE.MeshBasicMaterial());
    normalActor.add(normalPlane);normalActor.position.y=2;
    const windowLike={};
    vm.runInNewContext(fs.readFileSync('docs/js/png-plane-outline-occluder.js','utf8'),{window:windowLike,THREE});
    const depth=windowLike.PngPlaneOutlineOccluder;
    depth.registerDepthMesh(plane);depth.registerDepthMesh(normalPlane);
    const camera={layers:{mask:1,set(n){this.mask=1<<n;}}};
    depth.init({camera,renderer:{render(sceneArg){
      assert.equal(sceneArg.autoUpdate,false);
      assert.ok(plane.matrixWorld.equals(colorMatrix),'actual weapon depth matrix exactly matches the visible corrected sprite');
      close(normalPlane.matrixWorld.elements[13],2);
    }}});
    depth.renderDepth(scene);
    assert.equal(depth.snapshot().bakedWeaponMatricesReused,1);
    assert.ok(plane.matrixWorld.equals(colorMatrix),'later screen-outline pass inherits the same depth transform');
    assert.equal(scene.autoUpdate,true);
    delete holder.__weaponToolStanceMatrixHook;holder.position.copy(colorHolder);holder.quaternion.copy(colorQ);
    scene.remove(parent);parent.updateMatrixWorld(true);
  }
  // Two visible copies have distinct raw poses. Correct around each actual
  // grip, including the offhand offset, rather than either mesh's origin.
  solver.setPreviewEnabled(true);
  holder.position.set(.1,.45,0);holder.rotation.set(Math.PI/2,0,0);
  const mainRoot=new THREE.Group(),offRoot=new THREE.Group();
  const mainMesh=new THREE.Mesh(source,new THREE.MeshBasicMaterial()),offMesh=new THREE.Mesh(source,new THREE.MeshBasicMaterial());
  mainRoot.add(mainMesh);offRoot.add(offMesh);plane.add(mainRoot,offRoot);
  mainRoot.position.x=-.2;offRoot.position.set(.3,0,.08);
  offRoot.rotation.z=.25;
  w.HobunjiDualWieldWeaponVisuals={isOwnedChild:(p,c)=>p===plane&&(c===mainRoot||c===offRoot)};
  ctx.dual=true;ctx.offhand={position:{x:.05,y:0,z:0}};
  parent.updateMatrixWorld(true);
  solver.constrainWeapon(holder,weapon,ctx);
  assert.equal(solver.snapshot().reason,'dual-ready');
  parent.updateMatrixWorld(true);
  const canonicalInverse=plane.matrixWorld.clone().invert();
  const localRight=new THREE.Vector3().applyMatrix4(holder.matrixWorld).applyMatrix4(canonicalInverse);
  const localLeft=new THREE.Vector3(.05,0,0).applyMatrix4(holder.matrixWorld).applyMatrix4(canonicalInverse);
  const beforeRight=localRight.clone().applyMatrix4(mainMesh.matrixWorld);
  const beforeLeft=localLeft.clone().applyMatrix4(offMesh.matrixWorld);
  const shaftBefore=new THREE.Vector3().setFromMatrixColumn(offMesh.matrixWorld,1); // Compare the shaft bearing across clearance.
  const holderBefore=holder.matrix.clone();
  const hullBuilds=solver.snapshot().contactHullBuilds;
  let preparedOffhand=0; // Called after the main fit and before the independent offhand fit.
  solver.constrainDualCopies({plane,mainRoot,offRoot,mainMesh,offMesh,invisible:false},()=>{
    preparedOffhand++;
    assert.ok(solver.snapshot().dual.right.angleDeg!==0);
    assert.equal(solver.snapshot().dual.left,undefined);
  });
  assert.equal(preparedOffhand,1);
  const d=solver.snapshot().dual;
  assert.equal(solver.snapshot().contactHullBuilds,hullBuilds,'neither hand rebuilds the shared contact hull');
  assert.ok(d.right.angleDeg!==0&&d.left.angleDeg!==0,'each weapon independently rotates to clear the floor');
  assert.ok(d.right.finalMinY>=.035-1e-5&&d.left.finalMinY>=.035-1e-5,'both weapons clear floor');
  close(localRight.clone().applyMatrix4(mainMesh.matrixWorld).distanceTo(beforeRight),0);
  close(localLeft.clone().applyMatrix4(offMesh.matrixWorld).distanceTo(beforeLeft),0);
  close(d.right.gripPivotDrift,0);close(d.left.gripPivotDrift,0);
  assert.equal(d.left.clearanceStrategy,'offhand-pitch');
  const shaftAfter=new THREE.Vector3().setFromMatrixColumn(offMesh.matrixWorld,1);
  close(shaftBefore.x*shaftAfter.z-shaftBefore.z*shaftAfter.x,0);
  assert.ok(shaftBefore.x*shaftAfter.x+shaftBefore.z*shaftAfter.z>=0);
  assert.ok(holder.matrix.equals(holderBefore),'dual solve does not modify authored holder');
  assert.equal(mainMesh.geometry,plane.geometry);
  assert.equal(offMesh.geometry,plane.geometry);
  // Mirrored source planes are real dual-wield parents during Backhand.
  // The parent has negative determinant but a uniform scale; the correction
  // must retain each physical grip and clear the floor, not reject reflection.
  holder.position.set(.1,.45,0);holder.rotation.set(Math.PI/2,0,0);
  weapon.scale.x=-1;mainRoot.position.set(-.2,0,0);mainRoot.quaternion.identity();
  offRoot.position.set(.3,0,.08);offRoot.rotation.set(0,0,.25);
  parent.updateMatrixWorld(true);solver.constrainWeapon(holder,weapon,ctx);parent.updateMatrixWorld(true);
  const mirroredInverse=plane.matrixWorld.clone().invert();
  const mirrorRight=new THREE.Vector3().applyMatrix4(holder.matrixWorld).applyMatrix4(mirroredInverse);
  const mirrorLeft=new THREE.Vector3(-.05,0,0).applyMatrix4(holder.matrixWorld).applyMatrix4(mirroredInverse);
  const mirrorBeforeRight=mirrorRight.clone().applyMatrix4(mainMesh.matrixWorld);
  const mirrorBeforeLeft=mirrorLeft.clone().applyMatrix4(offMesh.matrixWorld);
  solver.constrainDualCopies({plane,mainRoot,offRoot,mainMesh,offMesh,invisible:false});
  const md=solver.snapshot().dual;
  for(const side of ['right','left']){
    assert.ok(md[side].finalMinY>=.035-1e-5,'mirrored '+side+' clears floor');
    close(md[side].gripPivotDrift,0);
  }
  close(mirrorRight.clone().applyMatrix4(mainMesh.matrixWorld).distanceTo(mirrorBeforeRight),0);
  close(mirrorLeft.clone().applyMatrix4(offMesh.matrixWorld).distanceTo(mirrorBeforeLeft),0);
  weapon.scale.x=1;
  // Unsupported live basis must keep the fixed geometry, not lengthen copies.
  plane.rotation.x=0;parent.updateMatrixWorld(true);
  solver.constrainWeapon(holder,weapon,ctx);
  solver.constrainDualCopies({plane,mainRoot,offRoot,mainMesh,offMesh,invisible:false});
  assert.equal(mainMesh.geometry,plane.geometry);
  assert.equal(offMesh.geometry,plane.geometry);
  assert.equal(solver.snapshot().reason,'dual-fit-retained');
  solver.setPreviewEnabled(false);
  assert.equal(mainMesh.geometry,source,'raw mode releases borrowed fit');
  assert.equal(offMesh.geometry,source);
  // Flexible hafts have the same independent grip solve and must share their source compression.
  solver.setPreviewEnabled(true);plane.rotation.x=-Math.PI/2;parent.updateMatrixWorld(true);
  w.HobunjiWeaponSpriteAssemblies={assemblyKind:()=> 'flail'};
  solver.constrainWeapon(holder,weapon,ctx);parent.updateMatrixWorld(true);
  solver.constrainDualCopies({plane,mainRoot,offRoot,mainMesh,offMesh,invisible:false});
  assert.equal(mainMesh.geometry,plane.geometry,'flexible main haft keeps canonical fit');
  assert.equal(offMesh.geometry,plane.geometry,'flexible offhand haft keeps canonical fit');
  const sourceTip=new THREE.Vector3(0,-.8,0),copyTip=sourceTip.clone();
  solver.adjustHaftPoint(plane,sourceTip);solver.adjustHaftPoint(mainMesh,copyTip);
  close(sourceTip.distanceTo(copyTip),0);assert.ok(copyTip.y>-.8,'flexible copy anchor follows shortening');
  solver.setPreviewEnabled(false);assert.equal(mainMesh.geometry,source);assert.equal(offMesh.geometry,source);
  // Runtime freshness is tied to the scheduler frame, not the last draw.
  solver.configurePreview(null);w.THREE=THREE;w.XrayHierarchy={get:()=> 'rotation'};
  let frame=10;w.RuntimeFrameScheduler={frameId:()=>frame};w.PlayerJump={heldPoseGroundY:()=>0,heldPoseGrounded:()=>true};
  assert.equal(solver.hasCurrentGripPose(holder),false);
  solver.constrainWeapon(holder,weapon,{...ctx,preview:false});
  assert.equal(solver.hasCurrentGripPose(holder),true);
  assert.equal(solver.hasCurrentGripPose(new THREE.Group()),false);
  frame++;assert.equal(solver.hasCurrentGripPose(holder),false);
  solver.clear();assert.equal(solver.hasCurrentGripPose(holder),false);

  // Gameplay uses the body frame and live leg handle even with no ground sample.
  parent.position.y=.2;
  holder.position.y=.8;
  parent.updateMatrixWorld(true);
  const legs={standingPosteriorY:2}; // Authored relative to the translated character root.
  w.PlayerBodyTransformComposer={getPlayerMesh:()=>parent,getPlayerLegHandle:()=>legs};
  w.PlayerJump.heldPoseGroundY=()=>null;
  plane.remove(mainRoot,offRoot);
  frame++;
  assert.equal(solver.constrainWeapon(holder,weapon,{...ctx,preview:false,dual:false}),true);
  plane.add(mainRoot,offRoot);
  assert.ok(solver.snapshot().gripY>=2.201-1e-8);
  close(solver.snapshot().angleDeg,0);

  // Both copies independently lift from their authored offsets over a gap.
  holder.position.y=.8;
  mainRoot.position.y=0;
  offRoot.position.y=.1;
  parent.updateMatrixWorld(true);
  const dualContext={...ctx,preview:false};
  solver.constrainWeapon(holder,weapon,dualContext);
  solver.constrainDualCopies({plane,mainRoot,offRoot,mainMesh,offMesh,invisible:false});
  assert.ok(solver.snapshot().dual.right.posteriorLift>0);
  assert.equal(solver.snapshot().dual.left.posteriorLift,0);
  assert.equal(solver.snapshot().dual.left.gripLift,0);
  close(solver.snapshot().angleDeg,0);

  holder.position.y=.8;
  offRoot.position.set(0,0,0);
  parent.updateMatrixWorld(true);
  plane.remove(mainRoot,offRoot);
  solver.constrainWeapon(holder,weapon,{...dualContext,dual:false});
  plane.add(mainRoot,offRoot);
  parent.updateMatrixWorld(true);
  const offBefore=offRoot.getWorldPosition(new THREE.Vector3()); // Socket-only copy starts below the posterior.
  offRoot.position.copy(offBefore.clone().add(new THREE.Vector3(0,-2,0)).applyMatrix4(plane.matrixWorld.clone().invert()));
  offRoot.updateMatrixWorld(true);
  const lowered=offRoot.getWorldPosition(new THREE.Vector3());
  assert.ok(lowered.y<offBefore.y);
  solver.constrainDualCopies({plane,mainRoot,offRoot,mainMesh,offMesh,invisible:true});
  assert.ok(offRoot.getWorldPosition(new THREE.Vector3()).y>lowered.y);
  console.log('held ground pose: actual Three preview and independent dual grip pivots passed');
}

const suspended=context.window.HeldGroundPose.suspendedReferenceY;
// Local positive Y points upward in the Light reference. Moving a downward
// attachment toward the grip improves the full suspended-contact height.
const ref={elements:[1,0,0,0,0,1,0,0,0,0,1,0,0,1,0,1]};
const spec={x:0,y:-.6,spanX:0,spanY:.8,headDrop:.2};
close(suspended(ref,spec,[{a:0,b:.6}],0,0,.6),-.28);
close(suspended(ref,spec,[{a:0,b:.6}],0,.5,.6),.02);
assert.equal(rope(1,1,-1,.2).trailing,true,'fixed rope still trails');
const assemblies=fs.readFileSync('docs/js/weapon-sprite-assemblies.js','utf8');
assert.ok(assemblies.includes('const floor=profile?pose.groundY():null'),'zero rope-minimum does not disable clearance');
assert.ok(assemblies.includes('function groundFitSpec(root,profile)'),'fit uses actual suspended assembly');

const hiddenMain={visible:false},hiddenOff={visible:true,children:[{visible:false}]},overlay={visible:true};
const planeFixture={children:[hiddenMain,hiddenOff]};
context.window.HobunjiDualWieldWeaponVisuals={isNonDrawingChild:(p,c)=>p===planeFixture&&(c===hiddenMain||c===hiddenOff)&&(!c.visible||c.children.every(n=>!n.visible))};
assert.equal(preview.hasDrawingHaftChildren(planeFixture),false,'invisible offhand helper cannot reject a normal weapon');
hiddenOff.children[0].visible=true;
assert.equal(preview.hasDrawingHaftChildren(planeFixture),true,'real visible dual copy is still rejected');
hiddenOff.children[0].visible=false;planeFixture.children.push(overlay);
assert.equal(preview.hasDrawingHaftChildren(planeFixture),true,'unrelated layer is still rejected');

const flame={userData:{weaponInterleavedVfx:true}};
const firePlane={children:[flame]};
context.window.HobunjiWeaponSpriteAssemblies={isGroundNonSolidChild:(p,c)=>p===firePlane&&c===flame};
assert.equal(preview.hasDrawingHaftChildren(firePlane),false,'staff flame must not reject rigid sprite');
firePlane.children.push({userData:{weaponInterleavedVfx:true}});
assert.equal(preview.hasDrawingHaftChildren(firePlane),true,'unowned child cannot bypass topology check');

const dualChild={visible:true},canonical={children:[dualChild]};
context.window.HobunjiDualWieldWeaponVisuals={isOwnedChild:(p,c)=>p===canonical&&c===dualChild};
assert.equal(preview.hasDrawingHaftChildren(canonical),true);
assert.equal(preview.hasDrawingHaftChildren(canonical,true),false,'canonical dual source allows only owned copies');
canonical.children.push({visible:true});assert.equal(preview.hasDrawingHaftChildren(canonical,true),true);

assert.ok(assemblies.includes('const fixedScale=sharedSource?(sharedSource.fixedRopeScale??1)'),'dual flail heads inherit the permanent source rope fit');
assert.ok(assemblies.includes('const profile=sharedSource?sharedSource.groundProfile:'),'dual flail heads use the same clearance profile');

// Enchantment mote groups are emitter-only and never make the haft "drawing"; real overlays still do.
{
  const hdc=context.window.HeldGroundPose.hasDrawingHaftChildren;
  const motes={userData:{weaponEnchantmentVfx:true},children:[{isSprite:true},{isSprite:true}]};
  assert.equal(hdc({children:[motes]}),false,'marked sprite-only enchantment group is non-solid');
  assert.equal(hdc({children:[{userData:{},children:[{isSprite:true}]}]}),true,'unmarked group stays solid');
  assert.equal(hdc({children:[{userData:{weaponEnchantmentVfx:true},children:[{isSprite:true},{isMesh:true}]}]}),true,'marked group containing a mesh stays solid');
  assert.equal(hdc({children:[motes,{userData:{},children:[]}]}),true,'a real overlay beside the motes still counts');
  console.log('held ground pose: enchantment mote children are non-solid');
}

// Runtime (non-preview) behavior: a grounded pose is solved once and reused with the cheap relative correction; it
// is solved again every frame while midair, and whenever the height above the floor or the stance really changes.
if(THREE){
  const rgba=new Uint8ClampedArray(4*16*4).fill(255);
  const w={document:{createElement:()=>({getContext:()=>({drawImage(){},getImageData(){return {data:rgba};}})})}};
  vm.runInNewContext(fs.readFileSync('docs/js/held-ground-pose.js','utf8'),{window:w});
  const solver=w.HeldGroundPose;
  let grounded=true,frame=1,floorY=0;
  w.THREE=THREE;w.XrayHierarchy={get:()=> 'rotation'};w.RuntimeFrameScheduler={frameId:()=>frame};
  w.PlayerJump={heldPoseGroundY:()=>floorY,heldPoseGrounded:()=>grounded};
  const parent=new THREE.Group(),holder=new THREE.Group(),weapon=new THREE.Group();
  parent.add(holder);holder.add(weapon);
  const plane=new THREE.Mesh(new THREE.PlaneGeometry(.5,2),new THREE.MeshBasicMaterial());
  plane.material.map={image:{width:4,height:16}};plane.rotation.x=-Math.PI/2;weapon.add(plane);weapon.userData.toolPlane=plane;
  const ctx={preview:false,rig:{parent},itemKey:'reuse',fitIdentity:'reuse',primary:{position:{x:0,y:0,z:0}},basis:new THREE.Quaternion(),authoredGripZ:0,profile:null,allowFit:false};
  const stance=(y,rx)=>{holder.position.set(0,y,0);holder.rotation.set(rx,0,0);holder.updateMatrix();parent.updateMatrixWorld(true);}; // What the stance owner restores each frame.
  const step=()=>{frame++;const changed=solver.constrainWeapon(holder,weapon,ctx);parent.updateMatrixWorld(true);return {changed,g:solver.snapshot(),m:plane.matrixWorld.clone()};};
  stance(.25,Math.PI/2);
  const first=step();
  assert.equal(first.changed,true);assert.equal(first.g.reused,false,'first grounded frame solves');
  assert.ok(first.g.finalMinY>=.035-1e-7);
  stance(.25,Math.PI/2);
  const second=step();
  assert.equal(second.g.reused,true,'next grounded frame reuses the solved pose');
  for(let i=0;i<16;i++)assert.ok(Math.abs(second.m.elements[i]-first.m.elements[i])<1e-6,'reused pose equals the solved pose');
  assert.equal(solver.snapshot().reuseHits,1);
  stance(.25,Math.PI/2+.01); // A small stance wobble is still reused, applied relative to the new stance.
  const wobble=step();assert.ok(wobble.g.finalMinY>=.035-1e-7,'wobble must stay clear even if the cached correction needs a fresh solve');
  // Turning the player rotates the whole stance about the vertical; the correction is kept in the weapon's own
  // frame, so it is reused exactly and matches a fresh solve of the turned stance.
  const yawStance=(y,rx,yaw)=>{holder.position.set(0,y,0);holder.quaternion.setFromEuler(new THREE.Euler(rx,0,0)).premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),yaw));holder.updateMatrix();parent.updateMatrixWorld(true);};
  stance(.25,Math.PI/2);step(); // Back to the solved stance.
  yawStance(.25,Math.PI/2,.8);
  const turned=step();assert.equal(turned.g.reused,true,'turning the player reuses the pose');
  grounded=false;yawStance(.25,Math.PI/2,.8);const freshTurned=step();grounded=true;
  for(let i=0;i<16;i++)assert.ok(Math.abs(turned.m.elements[i]-freshTurned.m.elements[i])<1e-5,'a reused pose after a turn equals a fresh solve');
  grounded=false; // Midair: recalculated every frame.
  stance(.25,Math.PI/2);assert.equal(step().g.reused,false);
  stance(.25,Math.PI/2);assert.equal(step().g.reused,false,'still recalculated while midair');
  grounded=true; // Landing re-solves once, then reuses again.
  stance(.25,Math.PI/2);assert.equal(step().g.reused,false,'landing solves again');
  stance(.25,Math.PI/2);assert.equal(step().g.reused,true);
  stance(.25,Math.PI/2+.5);assert.equal(step().g.reused,false,'a large stance change solves again');
  stance(.25,Math.PI/2+.5);assert.equal(step().g.reused,true);
  floorY=.2;stance(.25,Math.PI/2+.5);assert.equal(step().g.reused,false,'a real change in height above the floor solves again');
  floorY=.22;stance(.25,Math.PI/2+.5);assert.ok(step().g.finalMinY>=floorY+.035-1e-7,'small floor changes cannot reuse a penetrating pose');
  solver.clear();
  console.log('held ground pose: grounded poses are solved once and reused; midair recalculates');
}

// Fallback chain over a deterministic sweep of low poses with a real Three sprite: every pose clears the floor,
// the ordinary rotation is kept with a bounded lift before any flat pose, and a flat last resort keeps the front
// face up and the weapon's heading. Case counts guard against a sweep that never reaches a branch.
if(THREE){
  const rgba=new Uint8ClampedArray(4*16*4).fill(255);
  const w={document:{createElement:()=>({getContext:()=>({drawImage(){},getImageData(){return {data:rgba};}})})}};
  vm.runInNewContext(fs.readFileSync('docs/js/held-ground-pose.js','utf8'),{window:w});
  const solver=w.HeldGroundPose;solver.configurePreview(THREE);solver.setPreviewEnabled(true);
  const parent=new THREE.Group(),holder=new THREE.Group(),weapon=new THREE.Group();
  parent.add(holder);holder.add(weapon);
  const plane=new THREE.Mesh(new THREE.PlaneGeometry(.5,2),new THREE.MeshBasicMaterial());
  plane.material.map={image:{width:4,height:16}};plane.rotation.x=-Math.PI/2;weapon.add(plane);weapon.userData.toolPlane=plane;
  const ctx={preview:true,rig:{parent},itemKey:'sweep',fitIdentity:'sweep',primary:{position:{x:0,y:0,z:0}},basis:new THREE.Quaternion(),authoredGripZ:0,profile:null,allowFit:false};
  let seed=12345;const rnd=()=>{seed=(seed*1664525+1013904223)%4294967296;return seed/4294967296;};
  const seen={};
  for(let i=0;i<400;i++){
    solver.clear();
    holder.position.set(0,-.05+rnd()*.5,0);
    holder.quaternion.setFromEuler(new THREE.Euler(rnd()*Math.PI*2,rnd()*Math.PI*2,rnd()*Math.PI*2));
    parent.updateMatrixWorld(true);
    const before=plane.matrixWorld.elements,heading0=new THREE.Vector2(before[4],before[6]).normalize();
    solver.constrainWeapon(holder,weapon,{...ctx,itemKey:'sweep'+i});parent.updateMatrixWorld(true);
    const result=solver.snapshot(),strategy=result.clearanceStrategy||result.reason;
    seen[strategy]=(seen[strategy]||0)+1;
    assert.ok(result.finalMinY>=.035-1e-6,'every pose clears the floor ('+strategy+')');
    if(strategy==='radial-lift')assert.ok(result.gripLift<=.15+1e-6,'bounded lift: '+result.gripLift);
    if(strategy==='flat-face-up'){
      const e=plane.matrixWorld.elements,front=new THREE.Vector3(e[8],e[9],e[10]).normalize();
      assert.ok(front.y>.999,'flat last resort keeps the front face up');
      assert.ok(Math.abs(new THREE.Vector2(e[4],e[6]).normalize().dot(heading0)-1)<1e-6,'flat last resort keeps the weapon heading');
      assert.ok(Math.abs(e[5])<1e-6,'sprite long axis is horizontal');
    }
  }
  assert.ok((seen['radial-lift']||0)>=50,'sweep reaches the bounded-lift branch: '+JSON.stringify(seen));
  assert.ok((seen['flat-face-up']||0)>=10,'sweep reaches the flat last resort: '+JSON.stringify(seen));
  console.log('held ground pose: fallback chain keeps the ordinary rotation with a bounded lift first '+JSON.stringify(seen));
}

// Real Three carry geometry: single PNG grip, cached turn, rigid two-hand lift,
// replacement art and authored pose protection.
if(THREE){
  const rgba=new Uint8ClampedArray(4*16*4).fill(255);
  const w={THREE,document:{createElement:()=>({getContext:()=>({drawImage(){},getImageData(){return {data:rgba};}})})},XrayHierarchy:{get:()=> 'rotation'},PlayerJump:{heldPoseGroundY:()=>0,heldPoseGrounded:()=>true}};
  vm.runInNewContext(fs.readFileSync('docs/js/held-ground-pose.js','utf8'),{window:w});
  const solver=w.HeldGroundPose,parent=new THREE.Group(),holder=new THREE.Group();parent.add(holder);
  const plane=new THREE.Mesh(new THREE.PlaneGeometry(.5,2),new THREE.MeshBasicMaterial());plane.material.map={image:{width:4,height:16}};holder.add(plane);
  const grip=new THREE.Vector3(0,.1,0),context={itemKey:'bag',rig:{parent},grip};
  const reset=()=>{holder.position.set(0,.4,0);holder.quaternion.identity();parent.updateMatrixWorld(true);};
  reset();const before=holder.localToWorld(grip.clone());assert.equal(solver.constrainCarry(holder,plane,context),true);
  let d=solver.snapshot().carry;assert.ok(d.finalMinY>=.035-1e-7);assert.ok(d.angleDeg!==0);assert.ok(holder.localToWorld(grip.clone()).distanceTo(before)<1e-6,'single-item rotation preserves grip');
  const builds=d.hullBuilds;reset();assert.equal(solver.constrainCarry(holder,plane,context),true);d=solver.snapshot().carry;assert.equal(d.hullBuilds,builds);assert.ok(d.reuseHits>0);
  reset();const q=holder.quaternion.clone();assert.equal(solver.constrainCarry(holder,plane,{...context,preserveOrientation:true,otherGrips:[new THREE.Vector3(.2,0,0)]}),true);assert.ok(Math.abs(holder.quaternion.dot(q))>1-1e-9);assert.ok(solver.snapshot().carry.finalMinY>=.035-1e-7);
  plane.geometry=new THREE.PlaneGeometry(.5,3);reset();solver.constrainCarry(holder,plane,{...context,preserveOrientation:true});assert.ok(solver.snapshot().carry.hullBuilds>builds,'geometry replacement invalidates cached hull');
  // A clear frame needs only one contact scan, and must retire stale correction state.
  reset();holder.position.y=3;parent.updateMatrixWorld(true);
  const scans=solver.snapshot().carry.minimumScans,fastPaths=solver.snapshot().carry.clearFastPaths;
  assert.equal(solver.constrainCarry(holder,plane,context),false);
  d=solver.snapshot().carry;
  assert.equal(d.minimumScans-scans,1,'clear prop projects contact once');
  assert.equal(d.clearFastPaths-fastPaths,1);
  close(d.originalMinY,d.finalMinY);
  assert.equal(holder.position.y,3);
  // The posterior-only path still enforces the minimum grip position when geometry is clear.
  reset();holder.position.y=3;parent.updateMatrixWorld(true);
  const posteriorContext={...context,preview:true,posteriorLocalY:4};
  assert.equal(solver.constrainCarry(holder,plane,posteriorContext),true);
  d=solver.snapshot().carry;assert.ok(d.lift>0);
  assert.ok(d.finalMinY>=.035-1e-7);
  assert.equal(d.reason,'carry-lift');
  reset();w.XrayHierarchy.get=()=> 'xray';assert.equal(solver.constrainCarry(holder,plane,context),false);assert.equal(holder.position.y,.4);
  console.log('held carry: actual Three geometry, grip, cache and orientation checks passed');
}
