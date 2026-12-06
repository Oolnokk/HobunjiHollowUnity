#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const gameSource = fs.readFileSync('docs/game.js', 'utf8'); // Guards the rider pin call after ordinary player smoothing.
const mountSource = fs.readFileSync('docs/js/mount-system.js', 'utf8'); // Guards steady-state carrier-authoritative positioning.
const pixelProbeSource = fs.readFileSync('docs/js/pixel-probe.js', 'utf8'); // Guards mobile-visible rider drift diagnostics.

assert.match(gameSource,
  /HOBUNJI_ATTACHMENT_RIG_MATH\?\.characterPosteriorY\(rec\.posteriorRule, modelHeight, playerToolBaseY\)/,
  'mounted riders must resolve posterior Y with the same floor-relative math as Shoulder Rig and procedural limbs');
assert.match(gameSource,
  /const smoothedY = playerMesh\.position\.y \+ \(targetY - playerMesh\.position\.y\) \* _playerMeshSmoothY;[\s\S]{0,900}Mounts\?\.pinMountedRiderMesh\(playerMesh, mountSeatLift\);/,
  'the rider is pinned after its ordinary independent render lerp');
const start = mountSource.indexOf('  function pinMountedRiderMesh(');
const end = mountSource.indexOf('  // Catch the mount up', start);
assert(start >= 0 && end > start, 'extract the production rider pin');
const player = {};
const carrier = { avatarRef: { group: { position: { x: 4, y: 2, z: 6 } } }, groundLift: 0.5 };
const mountRenderSync = {};
const ctx = {
  mountRideEntity: carrier, mountRideState: 'mounted', mountRenderSync, deps: { player },
  window: { HobunjiAnimalSubtleElevation: { totalLiftAt: () => 0.25 } },
};
vm.runInNewContext(fs.readFileSync('docs/js/rig-transform-layers.js','utf8'),ctx);
const pin = vm.runInNewContext('(' + mountSource.slice(start, end).trim() + ')', ctx);
function vector(x=0,y=0,z=0) { return { x,y,z, set(x,y,z) { Object.assign(this,{x,y,z}); return this; }, clone(){return vector(this.x,this.y,this.z);}, copy(v){return this.set(v.x,v.y,v.z);} }; }
const pos = vector(-1,-1,-1);
const rider = { position: pos };
const at = () => [pos.x, pos.y, pos.z];

assert(pin(rider, 1.5));
assert.deepEqual(at(), [4, 3.25, 6], 'mounted rider follows final carrier position, floor-relative saddle lift and one pending terrain lift');
assert.equal(mountRenderSync.afterXzDriftTiles, 0);
ctx.mountRideState = 'mounted';
assert(pin(rider, 1.5));
assert.deepEqual(at(), [4, 3.25, 6], 'physical vaults retain the mounted rider pin');
carrier._mountedTownSurfaceActive = true;
carrier._mountedTownSurfaceY = 1.75;
assert(pin(rider, 1.5));
assert.deepEqual(at(), [4, 3, 6], 'town deck is already physical, so pending terrain lift is not added');
assert.equal(player.physicalFeetY, 1.75, 'dismount and jump inherit the actual deck elevation');
const ledger=ctx.window.ActorRigCompositor;
const claimed=ledger.createAbsoluteSession('other-rider-pose');
assert(claimed.capture(rider,['position']));
carrier.avatarRef.group.position.x=5;
assert.equal(pin(rider,1.5),false,'saddle pin cannot overwrite a claimed rider position');
assert.deepEqual(at(),[4,3,6]);
claimed.release();
assert(pin(rider,1.5));
assert.deepEqual(at(),[5,3,6]);
ctx.mountRideState = 'none';
assert.equal(pin(rider, 1.5), false);
assert.equal(mountRenderSync.active, false);
assert.match(mountSource,
  /get renderSync\(\) \{ return \{ \.\.\.mountRenderSync \}; \}/,
  'mount render synchronization exposes a read-only diagnostic snapshot');
assert.match(pixelProbeSource, /Mount render sync: pre-pin XZ drift=/,
  'Pixel Probe includes mobile-visible mounted rider drift diagnostics');

// Execute the native vault tilt helpers with the real compositor. Use a
// nonzero starting heading so world-axis/local-axis conversion is exercised.
class Quaternion {
  constructor(x=0,y=0,z=0,w=1){Object.assign(this,{x,y,z,w});}
  clone(){return new Quaternion(this.x,this.y,this.z,this.w);}
  copy(q){Object.assign(this,{x:q.x,y:q.y,z:q.z,w:q.w});return this;}
  invert(){this.x=-this.x;this.y=-this.y;this.z=-this.z;return this;}
  setFromAxisAngle(a,t){const s=Math.sin(t/2);return this.copy(new Quaternion(a.x*s,a.y*s,a.z*s,Math.cos(t/2)));}
  multiply(q){const a=this.clone();return this.copy(new Quaternion(a.w*q.x+a.x*q.w+a.y*q.z-a.z*q.y,a.w*q.y-a.x*q.z+a.y*q.w+a.z*q.x,a.w*q.z+a.x*q.y-a.y*q.x+a.z*q.w,a.w*q.w-a.x*q.x-a.y*q.y-a.z*q.z));}
}
const helpers=mountSource.slice(mountSource.indexOf('  function removeMountVaultTilt('),mountSource.indexOf('  function updateMountVaultPose('));
const vault=vm.runInNewContext(helpers+'\n({applyMountVaultTilt,removeMountVaultTilt,resetMountVaultPose})',ctx);
const q=new Quaternion().setFromAxisAngle(vector(0,1,0),.6);
const group={position:vector(),quaternion:q.clone()};
const m={avatarRef:{group},_mountVaultPitch:.45,_mountVaultHeading:.8};
const expected=new Quaternion().setFromAxisAngle(vector(-Math.sin(.8),0,Math.cos(.8)),.45).multiply(q);
const same=(a,b)=>Math.abs(Math.abs(a.x*b.x+a.y*b.y+a.z*b.z+a.w*b.w)-1)<1e-8;
for(let i=0;i<5;i++){
  vault.removeMountVaultTilt(m);vault.applyMountVaultTilt(m);
  assert(same(group.quaternion,expected),'named tilt matches the original world-axis stroke with no accumulation');
  assert.equal(ledger.getDebug().activeLayers,1);
}
vault.removeMountVaultTilt(m);
assert(same(group.quaternion,q));
const session=ledger.createAbsoluteSession('competing-mount-pose');
assert(session.capture(group,['quaternion']));
vault.applyMountVaultTilt(m);
assert(same(group.quaternion,q),'vault cannot overwrite an active authored mount pose');
assert.equal(ledger.getDebug().activeLayers,0);
session.release();
vault.applyMountVaultTilt(m);vault.resetMountVaultPose(m);
assert(same(group.quaternion,q));
assert.equal(ledger.getDebug().activeLayers,0,'dismount releases named vault tilt');
console.log('mounted rider render sync and vault compositor checks passed');
