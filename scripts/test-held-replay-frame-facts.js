'use strict';
// Run the shipped preparation functions against deterministic camera/scene mutations.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const src = fs.readFileSync('docs/js/held-object-render-order.js', 'utf8');
function block(start, end) {
  const a = src.indexOf(start), b = src.indexOf(end, a + start.length);
  assert(a >= 0 && b > a);
  return src.slice(a,b);
}
const run = new Function('assert', block('  function filterOffscreenReplayMeshes(', '  function applyElevationScissor(')
  + block('  function assignPortraitStencilOwners(', '  function isLegacyHeldPlane(')
  + `
    const stats = () => ({participantFrustumBuilds:0,participantFrustumReuses:0,participantEmptyFilters:0,
      portraitGearEligibilityReads:0,portraitGearOwnerReads:0,portraitGearOwnerReuses:0,portraitGearOwnerFallbacks:0});
    class Matrix4 { multiplyMatrices(p,v) { this.limit = p.elements[0] + v.elements[0]; return this; } }
    const participantProjection = new Matrix4();
    class Frustum {
      setFromProjectionMatrix(p) { this.limit = p.limit; }
      intersectsObject(m) { return m.x <= this.limit; }
    }
    const THREE = {Frustum, Matrix4}, participantFrustum = new Frustum();
    const hasAlternateReplayPose = m => !!m.alternate;
    const cam = () => ({projectionMatrix:{elements:Array(16).fill(1)},matrixWorldInverse:{elements:Array(16).fill(1)}, layers:{mask:1}});
    const camera = cam();
    const rigid = (x,extra={}) => ({isMesh:true,geometry:{},matrixWorld:{},children:[],userData:{},x,...extra});
    const near=rigid(1), far=rigid(5), hand=rigid(8,{alternate:true}), mote=rigid(9,{userData:{hobunjiHeldOverlayVfxPadding:2}});
    const skinned=rigid(10,{isSkinnedMesh:true}), assembly=rigid(12,{children:[{}]});
    const legacy=stats(), next=stats(), index={};
    function compare(meshes, activeCamera=camera, activeIndex=index) {
      assert.deepEqual(filterOffscreenReplayMeshes(activeCamera,meshes,activeIndex,next),
        filterOffscreenReplayMeshes(activeCamera,meshes,null,legacy));
    }
    compare([near,far,hand,mote,skinned,assembly]); // Held effects and unknown poses remain eligible.
    compare([far,hand]); // Separate feet list.
    compare([near,mote]); // Separate wet portrait list.
    compare([]); // Empty dry list does no math.
    assert.equal(next.participantFrustumBuilds,1);
    assert.equal(next.participantFrustumReuses,2);
    assert.equal(next.participantEmptyFilters,1);
    assert.equal(legacy.participantFrustumBuilds,4);
    camera.matrixWorldInverse.elements[0]=6; // Camera-only motion mutates matrices in place.
    compare([far]); assert.equal(next.participantFrustumBuilds,2);
    camera.projectionMatrix.elements[0]=-6; // Zoom/projection change.
    compare([near]); assert.equal(next.participantFrustumBuilds,3);
    near.x=-1; camera.layers.mask=8; // Live mesh bounds and layer changes cannot reuse a survivor list.
    compare([near,far]); assert.equal(next.participantFrustumReuses,3);
    const nestedCamera=cam(), nestedIndex={};
    compare([near,far],nestedCamera,nestedIndex);
    compare([near,far]); assert.equal(next.participantFrustumReuses,4,'nested preparation does not overwrite the outer frustum');
    compare([near],camera,{}); assert.equal(next.participantFrustumBuilds,5,'next transaction rebuilds even for identical camera');
    const bad=cam();bad.projectionMatrix.elements[0]=NaN;
    compare([near],bad);compare([near],bad);assert.equal(next.participantFrustumBuilds,7,'unknown inputs cannot certify reuse');

    const outer = acquireReplayFrameIndex();
    compare([near],camera,outer);
    const inner = acquireReplayFrameIndex();
    assert.notEqual(outer,inner,'nested scratch ownership is exclusive');
    compare([near],nestedCamera,inner);
    releaseReplayFrameIndex(inner);
    assert.equal(inner.camera,null,'release drops camera identity');
    compare([far],camera,outer);
    releaseReplayFrameIndex(outer);
    const reused=acquireReplayFrameIndex();
    assert.equal(reused,outer,'reuse storage, not frame facts');
    const builds=next.participantFrustumBuilds;
    compare([near],camera,reused);
    assert.equal(next.participantFrustumBuilds,builds+1,'even unchanged camera rebuilds next preparation');
    releaseReplayFrameIndex(reused);
    const FRONT_PORTRAIT_MAX_OWNERS=63;
    const isPortraitMaskedGear = m => m.eligible;
    const portraitStencilOwner = (m,_s,audit) => { if (m.dynamic && audit) audit.externalLookup = true; return m.owner; };
    const ownerA={},ownerB={},ownerC={};
    const gear=[{owner:ownerA,eligible:true},{owner:ownerB,eligible:true},{owner:ownerA,eligible:false},{owner:null,eligible:true}];
    const fronts=[{owner:ownerC},{owner:ownerB},{owner:ownerA},{owner:ownerA}];
    const old=stats(), optimized=stats();
    const mask=assignPortraitStencilOwners(gear,fronts,{},null,old);
    const updated=assignPortraitStencilOwners(gear,fronts,{},true,optimized);
    assert.deepEqual(updated,mask,'overlapping portrait order and exact owner IDs preserved');
    assert.equal(old.portraitGearOwnerReads,6);assert.equal(optimized.portraitGearOwnerReads,3);
    assert.equal(optimized.portraitGearOwnerReuses,3);
    gear[0].owner=ownerC;gear[2].eligible=true; // New registry/scene phase must not retain old facts.
    assert.deepEqual(assignPortraitStencilOwners(gear,fronts,{},true,optimized),
      assignPortraitStencilOwners(gear,fronts,{},null,old));
    const reusedOwners=optimized.portraitGearOwnerReuses;
    fronts[0].dynamic=true;
    assert.deepEqual(assignPortraitStencilOwners(gear,fronts,{},true,optimized),
      assignPortraitStencilOwners(gear,fronts,{},false,old));
    assert.equal(optimized.portraitGearOwnerReuses,reusedOwners,'provider lookup prevents all stale owner reuse');
    assert.equal(optimized.portraitGearOwnerFallbacks,1);
    const overflow=Array.from({length:70},()=>({owner:{},eligible:true}));
    assert.deepEqual(assignPortraitStencilOwners(overflow,overflow,{},true,optimized),
      assignPortraitStencilOwners(overflow,overflow,{},null,old),'overflow still fails open at 63 owners');
  `);
run(assert);
assert.match(src,/let replayFrameFactsEnabled = false/);
assert.match(src,/const frameIndex = replayFrameFactsEnabled \? acquireReplayFrameIndex\(\) : null/);
assert.match(src,/participantFrustumBuilds: 0/);
console.log('held replay frame facts: separate live candidates, camera mutations, empty filters, nested scope, owner IDs and overflow passed');
