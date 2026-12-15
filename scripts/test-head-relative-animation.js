'use strict';
const assert = require('node:assert/strict'); // Checks production head-anchor and pose sampling behavior.
const fs = require('node:fs'); // Loads the shared production module in an isolated browser realm.
const vm = require('node:vm'); // Keeps globals out of other regression tests.
const context = { window: {} }; // Minimal browser realm for the dependency-free pose module.
vm.runInNewContext(fs.readFileSync('docs/js/combat/shared-attack-pose.js', 'utf8'), context);
const api = context.window.SharedAttackPose; // Production pose API under test.
const point = { set(x,y,z) { this.x=x; this.y=y; this.z=z; return this; } }; // Caller-owned scratch: the helper must never replace it.
const root = { updateWorldMatrix() {}, worldToLocal(p) { p.x-=10; p.y-=20; p.z-=30; return p; } }; // Actor's translated root.
const neckJoint = { updateWorldMatrix() {}, localToWorld(p) { p.x+=10; p.y+=21; p.z+=30; return p; } }; // Visible neck after hierarchy/world transforms.
const avatar = { userData: { neckRig: { available:true, headCentroidLocal:{x:0.1,y:0.3,z:0}, neckLocal:{x:0,y:0.1,z:0}, neckJoint } } }; // Nonzero head centroid ensures the neck itself is not mistaken for the head.
assert.equal(api.headAnchor(point,avatar,root),true);
assert(Math.abs(point.x-0.1)<1e-9 && Math.abs(point.y-1.2)<1e-9 && point.z===0);
neckJoint.localToWorld = p => { const x=p.x; p.x=10-p.z; p.y+=21; p.z=30+x; return p; }; // A turned head must carry the centroid with it.
api.headAnchor(point,avatar,root);
assert(Math.abs(point.x)<1e-9 && Math.abs(point.z-0.1)<1e-9);
avatar.userData.neckRig.headScaleJoint = { updateWorldMatrix() {}, localToWorld(p) { p.x = 10 + p.x * 2; p.y = 21 + p.y * 1.5 - 0.1; p.z += 30; return p; } }; // Separate child-head scale and age/head offsets must move the anchor too.
api.headAnchor(point,avatar,root);
assert(Math.abs(point.x-0.2)<1e-9 && Math.abs(point.y-1.2)<1e-9);
context.window.PNGPlaneAvatar = { resolveSkinnedPixelWorldPosition(node, pixel, out) { assert.equal(node,avatar); assert.equal(pixel,avatar.userData.neckRig.headCentroidPx); return out.set(10.3,21.4,30.2); } }; // The canonical CPU shader-parity resolver owns mirrored/weighted head placement.
avatar.userData.neckRig.headCentroidPx = {x:20,y:10};
api.headAnchor(point,avatar,root);
assert(Math.abs(point.x-0.3)<1e-9 && Math.abs(point.y-1.4)<1e-9 && Math.abs(point.z-0.2)<1e-9);
assert.equal(api.headAnchor(point,null),false);
const fallback = { userData:{portraitModelHeight:2}, updateWorldMatrix(){}, localToWorld:p=>p }; // Missing sprite/rig falls back safely to the model's head region.
api.headAnchor(point,fallback);
assert.equal(point.y,0.6);
const sample = api.createSample(); // Reused result verifies reference-frame state never leaks into the next swing.
api.samplePose(sample,{neutral:{headRelative:true}},api.STYLE_NEUTRAL_POSE.ranged,0,0.2,0.4,0.6);
assert.equal(sample.headRelative,true);
api.samplePose(sample,{},api.STYLE_NEUTRAL_POSE.ranged,0,0.2,0.4,0.6);
assert.equal(sample.headRelative,false);
const game = fs.readFileSync('docs/game.js', 'utf8'); // Player ranged/drink poses live in the game closure, so their wiring is checked from source.
assert.equal((game.match(/placePlayerToolAtMouth\(/g) || []).length, 3, 'both ranged branches and the helper itself route head-anchored placement through the mouth frame');
assert.match(game, /SharedAttackPose\.placeAtMouth\(heldItemHolder, _headFrame/, 'the held drink bottle mates its opening with the mouth');
assert.doesNotMatch(game, /headAnchor\(_headPoseAnchor/, 'no head-centroid offset path may remain in the player poses');
assert.doesNotMatch(game, /_qRangedAimPitch\.invert\(\)/, 'camera pitch must not drive a head-anchored tool; the head does');

assert.ok(game.includes('function playerBlowgunReticlePoint()'), 'blowgun reticle convergence uses a named source');
assert.ok(game.includes('SharedAttackPose.placeAtMouth(toolHolder, _headFrame, _headPlacePose, scale, aperture, null, playerBlowgunReticlePoint())'), 'gameplay holder aims from mouth toward reticle');
assert.ok(game.includes('SharedAttackPose.placeAtMouth(toolHolder, _headFrame, _toolAttachJob.pose, _toolAttachJob.scale, _toolAttachJob.aperture, null, playerBlowgunReticlePoint())'), 'render-time correction also follows reticle');
// Both entry points must import the updated mouth-attachment scripts rather than old cached revisions.
// Token equality is checked only for the SAME script referenced by game/editor; unrelated scripts may update independently.
{
  const indexHtml = require('./classic-script-group-index.js').expandClassicScriptGroups(); // The combat config loader now lives in a versioned parser-time manifest.
  const editorHtml = fs.readFileSync('docs/tools/attack-animation-editor/index.html', 'utf8');
  const loaderJs = fs.readFileSync('docs/js/combat/combat-config-loader.js', 'utf8');
  const tokenFor = (source, fileName) => {
    const location = source.indexOf(fileName + '?v='); // Locates a versioned script reference without relying on DOM execution.
    if (location < 0) return null;
    const value = source.slice(location + fileName.length + 3).match(/^[A-Za-z0-9_-]+/);
    return value ? value[0] : null;
  };
  for (const name of ['js/held-action-animations.js', 'js/combat/shared-attack-pose.js']) {
    const gameToken = tokenFor(indexHtml, name); // Used to ensure normal gameplay gets the matching revised module.
    const editorToken = tokenFor(editorHtml, name); // The editor must preview the same logic as the actual game.
    assert.ok(gameToken, `game must load a versioned ${name}`);
    assert.equal(editorToken, gameToken, `editor and game must use the same ${name} revision`);
  }
  assert.ok(tokenFor(indexHtml, 'game.js'), 'game entry point must cache-bust the revised blowgun placement');
  assert.ok(tokenFor(indexHtml, 'js/combat/combat-config-loader.js'), 'combat dynamic-loader revision must be cache-busted');
  assert.ok(tokenFor(loaderJs, 'js/combat/ranged-weapon-archetypes.js'), 'generated blowgun configuration must not load from an unversioned URL');
}
const composerSource = fs.readFileSync('docs/js/player-body-transform-composer.js', 'utf8'); // Head attachments must follow the drawn (aimed + clamped) head, not the gameplay-time neck.
assert.match(composerSource, /if \(!renderDebug\.freeBodySpin\) \{\s*applyPlayerHeadAim\(undo, renderDebug\);\s*applyPlayerNeckYawLimit\(renderDebug, camera, undo\);\s*\}\s*for \(const hook of postHeadAimHooks\)/, 'normal head aim and neck limits precede attachment hooks; free prone spin skips only gaze correction');
assert.match(composerSource, /if \(!renderDebug\.freeBodySpin\) applyRenderedFacingDeadzone\(camera, undo, renderDebug\)/, 'free prone spin must also bypass the ordinary camera-facing clamp');
assert.match(composerSource, /addPostHeadAimHook,/, 'composer exports the hook registration');
assert.match(game, /addPostHeadAimHook\?\.\(\(undo[^)]*\) =>[\s\S]*placeAtMouth\(toolHolder, _headFrame, _toolAttachJob\.pose[\s\S]*placeAtMouth\(heldItemHolder, _headFrame, _heldAttachJob\.pose[\s\S]*undo\.push\(_restoreHeadAttachments\)/, 'game re-seats the head-anchored tool and held bottle on the drawn head and restores gameplay transforms after the draw');
assert.match(game, /function ensureRangedStanceReady\(itemKey\)[\s\S]*patchGeneratedDefinitions\?\.\(\)[\s\S]*HobunjiDualRoleRangedAnimStyle\?\.refresh\?\.\(\)[\s\S]*\[ranged-stance\]/, 'aiming repairs a missing ranged config / anim style and logs which one it was');
assert.match(game, /if \(activeTool === 'ranged'\) ensureRangedStanceReady\(equipmentSlots\.ranged\)/, 'the repair runs while a ranged weapon is the active tool');
assert.match(game, /if \(sampled\.headRelative && !headAnchored\) reportHeadAnchorFallback\(\)[\s\S]*if \(neutral\.headRelative && !headAnchored\) reportHeadAnchorFallback\(\)/, 'a head-anchored pose that falls back to the hand-relative stance is reported');
// Mouth/aperture attach math, with a small THREE-compatible vector/quaternion/euler stand-in.
let fakeNow = 1000; // Controllable clock for the deadzone's stale-gap reset.
const mathContext = { window: {}, Math, performance: { now: () => fakeNow } };
vm.createContext(mathContext);
class V3 { constructor(x=0,y=0,z=0){this.x=x;this.y=y;this.z=z;} set(x,y,z){this.x=x;this.y=y;this.z=z;return this;} copy(v){return this.set(v.x,v.y,v.z);} add(v){return this.set(this.x+v.x,this.y+v.y,this.z+v.z);} sub(v){return this.set(this.x-v.x,this.y-v.y,this.z-v.z);} multiplyScalar(k){return this.set(this.x*k,this.y*k,this.z*k);} setScalar(k){return this.set(k,k,k);}
  applyQuaternion(q){const {x,y,z}=this,qx=q.x,qy=q.y,qz=q.z,qw=q.w;const ix=qw*x+qy*z-qz*y,iy=qw*y+qz*x-qx*z,iz=qw*z+qx*y-qy*x,iw=-qx*x-qy*y-qz*z;return this.set(ix*qw+iw*-qx+iy*-qz-iz*-qy,iy*qw+iw*-qy+iz*-qx-ix*-qz,iz*qw+iw*-qz+ix*-qy-iy*-qx);} }
class Q4 { constructor(x=0,y=0,z=0,w=1){this.x=x;this.y=y;this.z=z;this.w=w;} copy(q){this.x=q.x;this.y=q.y;this.z=q.z;this.w=q.w;return this;} invert(){this.x=-this.x;this.y=-this.y;this.z=-this.z;return this;}
  multiply(b){const a=this;const x=a.x*b.w+a.w*b.x+a.y*b.z-a.z*b.y,y=a.y*b.w+a.w*b.y+a.z*b.x-a.x*b.z,z=a.z*b.w+a.w*b.z+a.x*b.y-a.y*b.x,w=a.w*b.w-a.x*b.x-a.y*b.y-a.z*b.z;this.x=x;this.y=y;this.z=z;this.w=w;return this;}
  premultiply(b){const t=new Q4().copy(b).multiply(this);return this.copy(t);}
  angleTo(q){return 2*Math.acos(Math.min(1,Math.abs(this.x*q.x+this.y*q.y+this.z*q.z+this.w*q.w)));}
  slerp(q,t){let d=this.x*q.x+this.y*q.y+this.z*q.z+this.w*q.w;const s=d<0?-1:1;d=Math.abs(d);if(d>0.99999){return this;}const th=Math.acos(d),sn=Math.sin(th),a=Math.sin((1-t)*th)/sn,b=Math.sin(t*th)/sn*s;this.x=a*this.x+b*q.x;this.y=a*this.y+b*q.y;this.z=a*this.z+b*q.z;this.w=a*this.w+b*q.w;return this;}
  rotateTowards(q,step){const a=this.angleTo(q);if(a===0)return this;return this.slerp(q,Math.min(1,step/a));}
  set(x,y,z,w){this.x=x;this.y=y;this.z=z;this.w=w;return this;}
  setFromUnitVectors(from, to){ // Minimal THREE.Quaternion stand-in for mouth-to-reticle barrel convergence.
    let x, y, z, w = 1 + from.x*to.x + from.y*to.y + from.z*to.z;
    if (w < 1e-8) { w = 0; if (Math.abs(from.x)>Math.abs(from.z)) { x=-from.y; y=from.x; z=0; } else { x=0; y=-from.z; z=from.y; } }
    else { x=from.y*to.z-from.z*to.y; y=from.z*to.x-from.x*to.z; z=from.x*to.y-from.y*to.x; }
    const inv=1/Math.hypot(x,y,z,w);
    return this.set(x*inv,y*inv,z*inv,w*inv);
  }
  setFromEuler(e){const c1=Math.cos(e.x/2),c2=Math.cos(e.y/2),c3=Math.cos(e.z/2),s1=Math.sin(e.x/2),s2=Math.sin(e.y/2),s3=Math.sin(e.z/2);this.x=s1*c2*c3+c1*s2*s3;this.y=c1*s2*c3-s1*c2*s3;this.z=c1*c2*s3-s1*s2*c3;this.w=c1*c2*c3+s1*s2*s3;return this;} }
class Eu { constructor(){this.x=0;this.y=0;this.z=0;} set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}
  setFromQuaternion(q){const {x,y,z,w}=q;const m13=2*(x*z+y*w),m23=2*(y*z-x*w),m33=1-2*(x*x+y*y),m21=2*(x*y+z*w),m22=1-2*(x*x+z*z);this.x=Math.asin(-Math.max(-1,Math.min(1,m23)));if(Math.abs(m23)<0.9999999){this.y=Math.atan2(m13,m33);this.z=Math.atan2(m21,m22);}else{this.y=Math.atan2(-(2*(x*z-y*w)),1-2*(y*y+z*z));this.z=0;}return this;} }
mathContext.window.SharedAttackPose = undefined;
vm.runInContext(fs.readFileSync('docs/js/combat/shared-attack-pose.js', 'utf8'), mathContext);
const attach = mathContext.window.SharedAttackPose;
const THREE = { Vector3: V3, Quaternion: Q4, Euler: Eu };
const frame = attach.createHeadFrame(THREE);
frame.position.set(1, 2, 3); frame.quaternion.copy(new Q4().setFromEuler({ x: 0.3, y: -0.8, z: 0.1 })); frame.scale = 1.25; // A turned, pitched, larger-than-baseline head.
const holder = { position: new V3(), quaternion: new Q4(), scale: new V3(1, 1, 1) };
const aperture = { x: -0.02, y: 0.01, z: 0.84 }; // Holder-space opening.
const posePose = { x: 0, y: 0, z: 0, pitch: 25, yaw: -40, roll: 10 };
attach.placeAtMouth(holder, frame, posePose, 1.3, aperture);
const apertureWorld = new V3(aperture.x, aperture.y, aperture.z).multiplyScalar(holder.scale.x).applyQuaternion(holder.quaternion).add(holder.position);
for (const [axis, expected] of [['x', 1], ['y', 2], ['z', 3]]) assert.ok(Math.abs(apertureWorld[axis] - expected) < 1e-9, `with a zero offset the aperture sits exactly on the mouth (${axis})`);
assert.ok(Math.abs(holder.scale.x - 1.3 * 1.25) < 1e-9, 'tool scale is the authored scale times the head scale');
const offsetPose = { x: 0.2, y: -0.1, z: 0.5, pitch: -170, yaw: 33, roll: 5 };
attach.placeAtMouth(holder, frame, offsetPose, 1.3, aperture);
const solved = attach.poseFromHolderWorld({}, frame, holder.position, holder.quaternion, holder.scale.x, aperture);
for (const key of ['x', 'y', 'z']) assert.ok(Math.abs(solved[key] - offsetPose[key]) < 1e-6, `editor drag inverse recovers ${key}: ${solved[key]} vs ${offsetPose[key]}`);
const replay = { position: new V3(), quaternion: new Q4(), scale: new V3(1, 1, 1) }; // Euler angles are ambiguous by a half turn, so the recovered pose must reproduce the same holder, not the same numbers.
attach.placeAtMouth(replay, frame, solved, 1.3, aperture);
for (const axis of ['x', 'y', 'z']) assert.ok(Math.abs(replay.position[axis] - holder.position[axis]) < 1e-6, `recovered pose reproduces the holder position (${axis})`);
assert.ok(Math.abs(Math.abs(replay.quaternion.x * holder.quaternion.x + replay.quaternion.y * holder.quaternion.y + replay.quaternion.z * holder.quaternion.z + replay.quaternion.w * holder.quaternion.w) - 1) < 1e-9, 'recovered pose reproduces the holder rotation');
// A parented holder (bodies carry their own rotation/scale) lands in the same world place.
const scaledRoot = { updateWorldMatrix() {}, worldToLocal(v) { return v.sub(new V3(5, 0, 0)).multiplyScalar(0.5); }, getWorldQuaternion(q) { return q.copy(new Q4()); }, getWorldScale(v) { return v.set(2, 2, 2); } };
const parented = { position: new V3(), quaternion: new Q4(), scale: new V3(1, 1, 1) };
attach.placeAtMouth(parented, frame, offsetPose, 1.3, aperture, scaledRoot);
assert.ok(Math.abs(parented.scale.x * 2 - holder.scale.x) < 1e-9, 'a scaled parent receives the compensating local scale');
// Edge-on deadzone: a flat tool sprite (normal = holder y, haft = holder z) is rolled about its OWN haft, by the least rotation, until the
// camera sees it at least 10 degrees away from edge-on. Nothing else moves, and a haft along the camera ray (unfixable) is left alone.
{
  const aligned = { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0 }; // Haft = +z, sprite normal = +y at the head's rest rotation.
  const mouth = new V3(0, 1, 0);
  const frameFor = (cameraDirection, headEuler = { x: 0, y: 0, z: 0 }) => { // Camera placed so the ray through the mouth runs along `cameraDirection`.
    const f = attach.createHeadFrame(THREE); f.position.copy(mouth); f.quaternion.setFromEuler(headEuler);
    const length = Math.hypot(cameraDirection.x, cameraDirection.y, cameraDirection.z);
    f.cameraPosition = new V3(mouth.x - 5 * cameraDirection.x / length, mouth.y - 5 * cameraDirection.y / length, mouth.z - 5 * cameraDirection.z / length);
    return f;
  };
  const newHolder = () => ({ position: new V3(), quaternion: new Q4(), scale: new V3(1, 1, 1), userData: {} });
  const place = (holder, frame, pose = aligned, aperture = null) => { fakeNow += 16; attach.placeAtMouth(holder, frame, pose, 1, aperture); return new Q4().copy(holder.quaternion); };
  const normalDotRay = (holder, cameraDirection) => { const n = new V3(0, 1, 0).applyQuaternion(holder.quaternion), l = Math.hypot(cameraDirection.x, cameraDirection.y, cameraDirection.z); return (n.x * cameraDirection.x + n.y * cameraDirection.y + n.z * cameraDirection.z) / l; };
  const hasHaft = (holder, expected) => { const h = new V3(0, 0, 1).applyQuaternion(holder.quaternion); return Math.hypot(h.x - expected.x, h.y - expected.y, h.z - expected.z) < 1e-9; };
  const degBetween = (a, b) => a.angleTo(b) * 180 / Math.PI;
  const limit = Math.sin(10 * Math.PI / 180);
  assert.equal(attach.toolEdgeOnDeadzoneDeg(), 10, 'default edge-on deadzone is 10 degrees');
  { // Exactly edge-on from the side: needs a 10 degree roll to reach the 10 degree limit.
    const ray = { x: -1, y: 0, z: 0 }, holder = newHolder(), exact = (() => { attach.setToolEdgeOnDeadzone(0); const q = place(newHolder(), frameFor(ray)); attach.setToolEdgeOnDeadzone(10); return q; })();
    const q = place(holder, frameFor(ray));
    assert.ok(Math.abs(Math.abs(normalDotRay(holder, ray)) - limit) < 1e-9, 'the sprite is rolled to just outside the edge-on zone');
    assert.ok(hasHaft(holder, { x: 0, y: 0, z: 1 }), 'the haft direction is untouched');
    const relative = new Q4().copy(exact).invert().multiply(q);
    assert.ok(Math.abs(relative.x) < 1e-9 && Math.abs(relative.y) < 1e-9, 'the correction is a pure roll about the tool\'s own z');
    assert.ok(Math.abs(degBetween(exact, q) - 10) < 1e-6, 'it is the least roll that does the job: exactly the deadzone from a perfectly edge-on sprite');
    place(holder, frameFor(ray));
    assert.ok(degBetween(holder.quaternion, q) < 1e-6, 'repeat render passes are idempotent');
  }
  { // Already clearly facing the camera: untouched.
    const ray = { x: 0, y: -1, z: 0 }, holder = newHolder(); attach.setToolEdgeOnDeadzone(0); const exact = place(newHolder(), frameFor(ray)); attach.setToolEdgeOnDeadzone(10);
    assert.ok(degBetween(place(holder, frameFor(ray)), exact) < 1e-9, 'outside the zone nothing moves');
  }
  { // Partway into the zone: only just enough roll.
    const ray = { x: -Math.sqrt(1 - 0.01), y: 0.1, z: 0 }, holder = newHolder(); place(holder, frameFor(ray));
    assert.ok(Math.abs(normalDotRay(holder, ray) - limit) < 1e-9, 'a sprite 5.7 degrees off edge-on is rolled just out to 10');
  }
  { // Haft along the camera ray: no roll helps, so the tool is left alone (the stated exception).
    const ray = { x: 0, y: 0, z: -1 }, holder = newHolder(); attach.setToolEdgeOnDeadzone(0); const exact = place(newHolder(), frameFor(ray)); attach.setToolEdgeOnDeadzone(10);
    assert.ok(degBetween(place(holder, frameFor(ray)), exact) < 1e-12, 'haft parallel to the ray is left untouched');
  }
  { // Hysteresis: the sprite stays on the face it was showing instead of popping across edge-on.
    const holder = newHolder(), ray = a => ({ x: -Math.sqrt(1 - a * a), y: a, z: 0 });
    place(holder, frameFor(ray(0.4)));
    place(holder, frameFor(ray(0.05)));
    assert.ok(normalDotRay(holder, ray(0.05)) > 0, 'a face that was showing keeps showing as it enters the zone');
    place(holder, frameFor(ray(-0.05)));
    assert.ok(Math.abs(normalDotRay(holder, ray(-0.05)) - limit) < 1e-9, 'crossing edge-on still lands on the same face');
    attach.setToolEdgeOnDeadzone(0); const exactFar = place(newHolder(), frameFor(ray(-0.4))); attach.setToolEdgeOnDeadzone(10);
    assert.ok(degBetween(place(holder, frameFor(ray(-0.4))), exactFar) < 1e-9, 'once clearly past the zone on the other side it follows the head exactly');
  }
  { // The aperture stays on the mouth through the correction.
    const holder = newHolder(), ray = { x: -1, y: 0, z: 0 }, aperture = { x: 0, y: 0, z: 0.8 };
    place(holder, frameFor(ray), aligned, aperture);
    const world = new V3(aperture.x, aperture.y, aperture.z).multiplyScalar(holder.scale.x).applyQuaternion(holder.quaternion).add(holder.position);
    for (const axis of ['x', 'y', 'z']) assert.ok(Math.abs(world[axis] - mouth[axis]) < 1e-9, `aperture still on the mouth (${axis})`);
  }
  { // No camera, no deadzone: nothing to judge against.
    const holder = newHolder(), frame = frameFor({ x: -1, y: 0, z: 0 }); frame.cameraPosition = null;
    attach.setCameraProvider(null);
    attach.setToolEdgeOnDeadzone(0); const exact = place(newHolder(), frame); attach.setToolEdgeOnDeadzone(10);
    assert.ok(degBetween(place(holder, frame), exact) < 1e-9, 'without a camera the pose is exact');
  }
}
// The head frame's rotation is the product of its ancestors' local rotations (scale ignored), the same convention the composer aims
// the neck with, so a non-uniform body scale cannot skew the tool away from the interaction ray.
{
  const yawQuat = deg => new Q4().setFromEuler({ x: 0, y: deg * Math.PI / 180, z: 0 });
  const root = { quaternion: yawQuat(20), parent: null };
  const neck = { quaternion: yawQuat(30), parent: root, updateWorldMatrix() {}, getWorldScale(v) { return v.set(0.726, 0.726, 0.9); }, getWorldQuaternion() { throw new Error('a matrix decomposition must not be used when the hierarchy is available'); } };
  const avatar = { userData: { neckRig: { available: true, neckJoint: neck, headScaleJoint: neck, headCentroidPx: { x: 1, y: 1 } } } };
  mathContext.window.PNGPlaneAvatar = { resolveSkinnedPixelWorldPosition(node, pixel, out) { return out.set(0, 1, 0); } };
  const f = attach.createHeadFrame(THREE);
  assert.equal(attach.headFrame(f, avatar), true);
  assert.ok(f.quaternion.angleTo(yawQuat(50)) < 1e-6, 'head rotation is the rotation-only product of the hierarchy');
}
// The loaded blowgun's mouthpiece is at its local +Z end; its firing direction is local -Z.
// A -180° X basis flip turns that shaft toward the head's +Z gaze. Yaw must not
// steer it away from the same head-to-reticle ray that gameplay's guide depicts.
{
  const heldContext = { window: {} }; // Reads the exact shipped poses to catch a future off-axis authoring regression.
  const heldSource = fs.readFileSync('docs/js/held-action-animations.js', 'utf8');
  const bootstrapStart = heldSource.indexOf('  // Shared direct-hand bootstrap.');
  assert.ok(bootstrapStart > 0, 'held-action pose fixture boundary remains identifiable');
  vm.runInNewContext(heldSource.slice(0, bootstrapStart) + '\n})();', heldContext);
  const ready = heldContext.window.HeldActionAnimations.blowgunReady;
  const f = attach.createHeadFrame(THREE); // Models an arbitrarily yawed/pitched visible head pointing at a perspective reticle.
  f.position.set(2, 1.4, -3);
  f.quaternion.setFromEuler({ x: -0.26, y: 0.77, z: 0.05 });
  f.scale = 1.14;
  const expected = new V3(0, 0, 1).applyQuaternion(f.quaternion); // Same local head-forward axis used by the diagnostic aim guide.
  const mouthpiece = { x: -0.0139, y: 0, z: 0.6426 }; // Current B'shuakauitl holder-space aperture at its positive-Z end.
  for (const phase of ['neutral', 'windup', 'strike']) {
    const holder = { position: new V3(), quaternion: new Q4(), scale: new V3(1, 1, 1), userData: {} };
    attach.placeAtMouth(holder, f, ready.poses[phase], ready.poses.neutral.scale, mouthpiece);
    const shaft = new V3(0, 0, -1).applyQuaternion(holder.quaternion); // Blowgun barrel projects away from its mouthpiece.
    const dot = expected.x * shaft.x + expected.y * shaft.y + expected.z * shaft.z;
    assert.ok(dot > 1 - 1e-9, `loaded blowgun ${phase} barrel points parallel to head-to-reticle aim (dot ${dot})`);
    const placedMouthpiece = new V3(mouthpiece.x, mouthpiece.y, mouthpiece.z)
      .multiplyScalar(holder.scale.x).applyQuaternion(holder.quaternion).add(holder.position);
    assert.ok(Math.hypot(placedMouthpiece.x - f.position.x, placedMouthpiece.y - f.position.y, placedMouthpiece.z - f.position.z) < 1e-9,
      `loaded blowgun ${phase} preserves the exact mouth position while aligning its barrel`);
    // Character View can straighten the head without moving the reticle: only the gun should follow the shared reticle ray.
    const perspectivePoint = { x: f.position.x + 8.4, y: f.position.y + 2.1, z: f.position.z + 12.5 };
    attach.placeAtMouth(holder, f, ready.poses[phase], ready.poses.neutral.scale, mouthpiece, null, perspectivePoint);
    const aimedShaft = new V3(0, 0, -1).applyQuaternion(holder.quaternion); // Actual barrel axis after convergence.
    const toReticle = new V3(perspectivePoint.x - f.position.x, perspectivePoint.y - f.position.y, perspectivePoint.z - f.position.z);
    toReticle.multiplyScalar(1/Math.hypot(toReticle.x, toReticle.y, toReticle.z));
    assert.ok(aimedShaft.x * toReticle.x + aimedShaft.y * toReticle.y + aimedShaft.z * toReticle.z > 1 - 1e-9,
      `loaded blowgun ${phase} points from the mouth toward the shared reticle even if the head looks elsewhere`);
    const aimedMouthpiece = new V3(mouthpiece.x, mouthpiece.y, mouthpiece.z)
      .multiplyScalar(holder.scale.x).applyQuaternion(holder.quaternion).add(holder.position);
    assert.ok(Math.hypot(aimedMouthpiece.x - f.position.x, aimedMouthpiece.y - f.position.y, aimedMouthpiece.z - f.position.z) < 1e-9,
      `loaded blowgun ${phase} keeps the mouthpiece attached during reticle correction`);
  }
}
// Hand-aligned scaling pivots on the main-hand grip: the grip's position must not depend on the holder's scale.
{
  const grip = { x: 0.1, y: -0.05, z: 0.5 };
  const turned = new Q4().setFromEuler({ x: 0.4, y: 1.1, z: -0.3 });
  const gripWorld = h => new V3(grip.x, grip.y, grip.z).multiplyScalar(h.scale.x).applyQuaternion(h.quaternion).add(h.position);
  const atOne = { position: new V3(1, 2, 3), quaternion: new Q4().copy(turned), scale: new V3(1, 1, 1) };
  const scaled = { position: new V3(1, 2, 3), quaternion: new Q4().copy(turned), scale: new V3(1.77, 1.77, 1.77) };
  attach.anchorScaleAtPoint(scaled, grip, 1.77);
  for (const axis of ['x', 'y', 'z']) assert.ok(Math.abs(gripWorld(scaled)[axis] - gripWorld(atOne)[axis]) < 1e-9, `grip stays put when the weapon scales (${axis})`);
  const unchanged = { position: new V3(1, 2, 3), quaternion: new Q4().copy(turned), scale: new V3(1, 1, 1) };
  attach.anchorScaleAtPoint(unchanged, grip, 1);
  assert.deepEqual([unchanged.position.x, unchanged.position.y, unchanged.position.z], [1, 2, 3], 'scale 1 leaves the holder untouched');
}
assert.equal(attach.createHeadFrame !== undefined && typeof attach.mouthPixel, 'function', 'mouth pixel resolver is exported for tools');
mathContext.window.HobunjiPortraitMouthPoints = undefined;
assert.deepEqual({ ...attach.mouthPixel({ userData: { neckRig: { available: true, headCentroidPx: { x: 7, y: 9 } }, speciesId: 'mao-ao', gender: 'male' } }) }, { x: 7, y: 9 }, 'with no authored mouth the head centroid is used');
console.log('head-relative animation anchors and reused samples PASS');

// The committed mouth table: every point is a valid fraction pair, resolves through pixelFor at any render size, and a species
// with no entry (Nuhongan) falls back to its head centroid.
{
  const mouthContext = { window: { localStorage: undefined } };
  vm.createContext(mouthContext);
  vm.runInContext(fs.readFileSync('docs/config/portrait-mouth-points.js', 'utf8'), mouthContext);
  const mouths = mouthContext.window.HobunjiPortraitMouthPoints;
  const table = mouths.table();
  assert.ok(Object.keys(table).length >= 12, 'the authored table ships with the config');
  for (const [key, point] of Object.entries(table)) assert.ok(point.u > 0 && point.u < 1 && point.v > 0 && point.v < 1, `${key} is a fraction of the portrait`);
  const rig = { headCentroidPx: { x: 7, y: 9 } };
  assert.deepEqual({ ...mouths.pixelFor('mao-ao', 'male', rig, { width: 512, height: 512 }) }, { x: 0.6145 * 512, y: 0.4676 * 512 }, 'authored mouth scales with the source canvas');
  assert.deepEqual({ ...mouths.pixelFor('nuhongan', 'male', rig, { width: 512, height: 512 }) }, { x: 7, y: 9 }, 'species with no mouth keep the head centroid');
}





 // Shoulder-rest uses character yaw and pitch around the projected haft pivot.
 {
   const rad=n=>n*Math.PI/180;
   const near=(a,b,message)=>assert(Math.abs(a-b)<2e-7,message+' ('+a+' vs '+b+')');
   assert.equal(attach.shoulderPivotPercent(undefined),75,'default Heavy pivot is 75 percent');
   assert.equal(attach.shoulderPivotPercent(NaN),75,'invalid pivot falls back to authored default');
   assert.equal(attach.shoulderPivotPercent(100),100,'explicit shoulder endpoint stays valid');
   assert.equal(attach.shoulderPivotPercent(-5),0,'pivot clamps to left endpoint');
   assert.equal(attach.shoulderPivotPercent(125),100,'pivot clamps to right endpoint');
   const yawAt=(haft,head,lead=5,neutral=0)=>attach.shoulderYawCorrection(Math.sin(rad(haft)),Math.cos(rad(haft)),Math.sin(rad(head)),Math.cos(rad(head)),rad(lead),rad(neutral));
   // Test both ends of the actual Heavy preview, not merely isolated angles.
   for(const haft of [-150,-104,-95,95,104,150,180])for(const neutral of [-15,0,15]){
     let previous=null;
     for(let turn=-180;turn<=180;turn+=.25){
       const correction=yawAt(haft,neutral+turn,5,neutral);
       near(correction,-yawAt(haft,neutral-turn,5,neutral),'left/right response is symmetric');
       near(correction,yawAt(haft+180,neutral+turn,5,neutral),'haft end reversal does not change yaw');
       if(previous!=null)assert(Math.abs(correction-previous)<=rad(.25)+1e-7,'no sudden reversal anywhere in the yaw sweep');
       previous=correction;
     }
   }
   near(yawAt(104,15,5,15),0,'neutral head never drives bilateral correction');
   near(yawAt(104,75,5,15),rad(60),'actual Heavy left turn yields');
   near(yawAt(104,-45,5,15),rad(-60),'actual Heavy right turn also yields');
   near(yawAt(104,8),0,'angular slack preserves clear authored stance');
   near(yawAt(104,30),rad(21),'positive turn exceeds the 9 degree slack');
   near(yawAt(104,-30),rad(-21),'negative turn exceeds the same slack');
   // Two distinct origins: a head turning around its neck cannot be
   // represented by a pure yaw delta about the displaced haft pivot.
   const offsetNeck={x:-.10,z:.12},offsetReference=rad(110);
   let limited=0,previousFinal=null,feasibleSamples=0;
   for(let head=-90;head<=90;head+=.25){
     const angle=rad(head);
     const points=[-.12,.12].map(x=>({x:offsetNeck.x+x*Math.cos(angle),z:offsetNeck.z-x*Math.sin(angle)}));
     const desired=offsetReference+angle;
     const limit=attach.shoulderOffsetYawLimit(offsetReference,desired,offsetNeck,points,rad(5),{});
     const final=desired+limit.correction;
     if(limit.feasible)feasibleSamples++;
     if(Math.abs(limit.correction)>1e-7)limited++;
     for(const point of limit.feasible?[offsetNeck,...points]:[offsetNeck]){
       const side=limit.side*(Math.sin(Math.atan2(point.x,point.z)-final));
       assert(side>=Math.sin(rad(5))-1e-7,'actual displaced head remains on the neutral side of haft');
     }
     if(previousFinal!==null)assert(Math.abs(final-previousFinal)<rad(2),'offset angular limits do not snap between branches');
     previousFinal=final;
   }
   assert(limited>0&&feasibleSamples>0,'offset geometry limits formerly unrestricted far turns and retains feasible clearance');
   const zero=attach.shoulderOffsetYawLimit(offsetReference,offsetReference,{x:0,z:0},[],rad(5),{});
   assert(!zero.feasible&&zero.correction===0,'coincident pivots cannot define a side');
   // No yaw can clear a head proxy surrounding the pivot. Hold a
   // continuous neck-side fallback rather than flipping across it.
   let lastImpossible=null;
   for(let turn=170;turn<=190;turn+=.25){
     const angle=rad(turn);
     const d=attach.shoulderOffsetYawLimit(rad(90),rad(90),{x:0,z:1},[{x:Math.sin(angle),z:Math.cos(angle)}],rad(5),{});
     const final=rad(90)+d.correction;
     if(lastImpossible!==null)assert(Math.abs(final-lastImpossible)<rad(10),'impossible antipodal proxy does not flip across the neck');
     lastImpossible=final;
   }
   // Regression for close-pivot snaps: the old angular-wrap fallback
   // jumped 45 degrees in a single quarter-degree head step here.
   let worstCloseStep=0,closeFeasible=0,closeFallback=0;
   for(const x of [-.2,-.1,-.05,0,.05,.1,.2])for(const z of [-.2,-.1,-.05,.05,.1,.2])for(const p of [-45,-20,0,20,45]){
     const neck={x,z},state={},reference=rad(110),side=Math.sin(Math.atan2(x,z)-reference)>=0?1:-1;
     let previous=null;
     for(let h=-90;h<=90;h+=.25){
       const head=rad(h+15),pitch=rad(p),points=[];
       for(const cx of [-.1125,.1125])for(const cy of [0,.18]){
         const depth=-cy*Math.sin(pitch);
         points.push({x:x+cx*Math.cos(head)+depth*Math.sin(head),z:z-cx*Math.sin(head)+depth*Math.cos(head)});
       }
       const desired=reference+rad(h);
       const d=attach.shoulderOffsetYawLimit(reference,desired,neck,points,rad(5),state,side),final=desired+d.correction;
       if(d.feasible){
         closeFeasible++;
         for(const point of [neck,...points])assert(side*Math.sin(Math.atan2(point.x,point.z)-final)>=Math.sin(rad(5))-1e-7,'feasible envelope maintains exact angular clearance');
       }else closeFallback++;
       if(previous!==null)worstCloseStep=Math.max(worstCloseStep,Math.abs(final-previous));
       previous=final;
     }
   }
   assert(closeFeasible>0&&closeFallback>0,'stress sweep includes both feasible and overlapping head projections');
   assert(worstCloseStep<rad(2),'close-pivot regression no longer snaps: '+worstCloseStep/rad(1)+' degrees');
   // The live neck crosses the original shaft line, but must not change
   // the chosen side or flip the correction by a half-turn.
   const movingState={};let lastMoving=null;
   for(let h=-15;h<=15;h+=.25){
     const neck={x:.2*Math.sin(rad(h)),z:.2*Math.cos(rad(h))};
     const d=attach.shoulderOffsetYawLimit(0,0,neck,[],rad(5),movingState,1);
     if(lastMoving!==null)assert(Math.abs(d.correction-lastMoving)<=rad(.25)+1e-7,'neck crossing keeps same authored yaw branch');
     lastMoving=d.correction;
   }
   // The authored stance is the zero point, including stances that
   // intentionally start inside the conservative clearance envelope.
   let calibrated=0;
   for(const authored of [-160,-104,-45,0,45,104,160])for(const x of [-.2,-.08,.08,.2])for(const z of [-.1,.1]){
     const reference=rad(authored),neck={x,z},state={},restState={};
     const neutralHead=rad(15),lead=rad(5);
     const pointsAt=heading=>[-.1125,.1125].map(cx=>({x:x+cx*Math.cos(heading),z:z-cx*Math.sin(heading)}));
     const neutralPoints=pointsAt(neutralHead),side=Math.sin(Math.atan2(x,z)-reference)>=0?1:-1;
     let prev=null;
     for(let offset=-90;offset<=90;offset+=.25){
       const desired=reference+rad(offset);
       const d=attach.shoulderAuthoredYawLimit(reference,reference,desired,neck,pointsAt(neutralHead+rad(offset)),neutralPoints,lead,state,restState,side);
       const final=desired+d.correction;
       if(offset===0)near(d.correction,0,'authored neutral stance is never moved by a generic clearance limit');
       if(prev!==null)assert(Math.abs(final-prev)<rad(3),'calibrated yaw bounds remain continuous for independently authored stances');
       prev=final;calibrated++;
     }
   }
   assert(calibrated===40376,'all authored stance and displaced pivot cases exercised');
   V3.prototype.clone=function(){return new V3().copy(this);};
   V3.prototype.multiply=function(v){return this.set(this.x*v.x,this.y*v.y,this.z*v.z);};
   V3.prototype.lengthSq=function(){return this.x*this.x+this.y*this.y+this.z*this.z;};
   V3.prototype.length=function(){return Math.sqrt(this.lengthSq());};
   V3.prototype.distanceToSquared=function(v){return (this.x-v.x)**2+(this.y-v.y)**2+(this.z-v.z)**2;};
   V3.prototype.normalize=function(){return this.multiplyScalar(1/(this.length()||1));};
   V3.prototype.negate=function(){return this.multiplyScalar(-1);};
   V3.prototype.dot=function(v){return this.x*v.x+this.y*v.y+this.z*v.z;};
   Q4.prototype.clone=function(){return new Q4().copy(this);};
   Q4.prototype.identity=function(){return this.set(0,0,0,1);};
   Q4.prototype.setFromAxisAngle=function(a,t){const k=Math.sin(t/2);return this.set(a.x*k,a.y*k,a.z*k,Math.cos(t/2));};
   const T=THREE,q=(x,y=0,z=0)=>new Q4().setFromAxisAngle(new V3(0,1,0),rad(y)).multiply(new Q4().setFromAxisAngle(new V3(1,0,0),rad(x))).multiply(new Q4().setFromAxisAngle(new V3(0,0,1),rad(z))); // Real editor/game YXZ composition.
   const bodyRotation=q(23,35,-17),parentRotation=q(12,-20,7);
   const bodyOrigin=new V3(5,1,-3),parentOrigin=new V3(-2,3,4);
   const transform=(rotation,origin)=>({
     getWorldQuaternion(out){return out.copy(rotation);},
     localToWorld(p){return p.applyQuaternion(rotation).add(origin);},
     worldToLocal(p){return p.sub(origin).applyQuaternion(rotation.clone().invert());}
   });
   const body=transform(bodyRotation,bodyOrigin),root=transform(parentRotation,parentOrigin);
   const neckParent=q(0,12,0);
   const neck={rotation:{y:0},quaternion:q(0),getWorldQuaternion(out){return out.copy(bodyRotation).multiply(neckParent).multiply(this.quaternion);}};
   let reads=0;
   const rig={parent:body,shoulderPositionLocal(side,out){reads++;return out.set(side==='left'?-.2:.2,.8,.04);}};
   const avatar={userData:{neckRig:{neckJoint:neck},proceduralHandRig:rig}};
   const holder={parent:root,position:new V3(1,2,3),quaternion:new Q4(),scale:new V3(1.4,1.4,1.4)};
   const plane={quaternion:q(-90),rotation:{z:0},position:new V3(),scale:new V3(1,1,1),geometry:{boundingBox:{min:new V3(-.2,-.5,0),max:new V3(.2,.5,0)}}};
   const mesh={userData:{toolPlane:plane},position:new V3(.07,.03,.04),scale:new V3(1,1,1),quaternion:new Q4()};
   const pose={shoulderRested:true,shoulderLeadDeg:5,shoulderPivotPercent:70,bodyYaw:-15};
   const restQ=q(-23,104,89); // Actual authored Heavy Neutral rotation.
   const reset=()=>{holder.position.set(1,2,3);holder.quaternion.copy(parentRotation.clone().invert()).multiply(bodyRotation).multiply(restQ);};
   const worldShaft=()=>new V3(0,1,0).applyQuaternion(plane.quaternion).multiply(mesh.scale).applyQuaternion(mesh.quaternion).multiply(holder.scale)
     .applyQuaternion(holder.quaternion).applyQuaternion(parentRotation).normalize();
   const worldNormal=()=>new V3(0,0,1).applyQuaternion(neck.getWorldQuaternion(new Q4())).normalize();
   const worldHolder=()=>root.localToWorld(holder.position.clone());
   const worldOrientation=()=>parentRotation.clone().multiply(holder.quaternion);
   const pivotWorld=t=>body.localToWorld(new V3(-.2+.4*t,.8,.04));
   for(const p of [0,25,50,75,100]){
     const local=new V3();assert(attach.resolveShoulderPivot(avatar,root,p,new V3(),new V3(),local),'existing shoulder resolver works');
     assert(root.localToWorld(local).sub(pivotWorld(p/100)).length()<1e-9,'percent interpolates both shoulders in their actual transformed frame');
   }
   const scratch=attach.createShoulderHaftScratch(T);
   const closest=(p,a,b)=>{const d=b.clone().sub(a);return a.clone().add(d.multiplyScalar(Math.max(0,Math.min(1,p.clone().sub(a).dot(d)/d.lengthSq()))));};
   const neutralEnds=()=>[-.5,.5].map(y=>root.localToWorld(new V3(0,y,0).applyQuaternion(plane.quaternion).add(mesh.position).multiply(holder.scale).applyQuaternion(holder.quaternion).add(holder.position)));
   reset();const endpoints=neutralEnds();
   assert(attach.resolveShoulderHaftPivot(holder,mesh,avatar,70,null,scratch),'neutral haft projection resolves');
   const projected=closest(pivotWorld(.70),...endpoints);
   assert(root.localToWorld(scratch.pivot.clone()).sub(projected).length()<1e-9,'origin equals nearest finite neutral haft point in world units');
   const a=new V3(0,0,0),b=new V3(0,0,2),out=new V3(),work=new V3();
   for(const [point,z] of [[new V3(2,1,1),1],[new V3(3,0,-5),0],[new V3(3,0,5),2]]){
     assert(attach.closestShoulderHaftPoint(point,a,b,out,work),'finite projection exists');near(out.z,z,'projection clamps to physical haft endpoints');near(out.x,0,'origin is on the shaft');
   }
   assert.equal(attach.closestShoulderHaftPoint(a,a,a,out,work),false,'zero-length haft cannot define a pivot');
   // Weapon-specific centerlines override the generic sprite bounds.
   const oldGrips=mathContext.window.HobunjiHandToolGrips;
   mathContext.window.HobunjiHandToolGrips={
     customGripAxisForTool(key){return key==='custom'?{enabled:true,start:{x:.12,y:.02,z:-.2},end:{x:.12,y:.02,z:.4}}:null;},
     groundProfileForTool(){return {a:-.5,b:.5,segments:[{a:-.1,b:.3,x0:.04,x1:.12}]};}
   };
   const axisStart=new V3(),axisEnd=new V3();
   assert(attach.shoulderHaftEndpoints(mesh,'custom',axisStart,axisEnd),'custom shaft endpoints resolve');
   near(axisStart.x,.12+mesh.position.x,'custom X offset is preserved');
   near(axisStart.y,.02+mesh.position.y,'custom depth is preserved');
   near(axisEnd.z,.4+mesh.position.z,'custom endpoint follows physical shaft');
   assert(attach.shoulderHaftEndpoints(mesh,'measured',axisStart,axisEnd),'measured shaft endpoints resolve');
   near(axisStart.x,.08+mesh.position.x,'measured haft center, not blade bounding box center');
   near(axisStart.z,-.1+mesh.position.z,'measured shaft lower bound');
   near(axisEnd.z,.3+mesh.position.z,'measured shaft upper bound');
   mathContext.window.HobunjiHandToolGrips=oldGrips;
   let corrections=0,pitches=0,unchanged=0,positiveYaw=0,negativeYaw=0;
   const bodyUp=new V3(0,1,0).applyQuaternion(bodyRotation),bodyBackPitch=new V3(-1,0,0).applyQuaternion(bodyRotation);
   const shaft=new V3(0,Math.cos(rad(20)),-Math.sin(rad(20))),normal=new V3(0,Math.sin(rad(30)),Math.cos(rad(30)));
   near(attach.shoulderPitchCorrection(shaft,normal,rad(5)),rad(15),'exact sagittal clearance plus lead');
   near(attach.shoulderPitchCorrection(shaft,new V3(0,-.5,Math.sqrt(.75)),rad(5)),0,'head tilting away leaves pose alone');
   near(attach.shoulderPitchCorrection(new V3(1,0,0),normal,rad(5)),0,'shaft parallel to pitch axis cannot be corrected');
   for(const yaw of [-180,-150,-120,-90,-60,-30,0,30,60,90,120,150,180])for(const pitch of [-45,-20,0,20,45]){
     reset();neck.rotation.y=rad(yaw);neck.quaternion.copy(q(-pitch,yaw));
     const beforeQ=worldOrientation(),beforeP=worldHolder(),beforeS=worldShaft(),sign=beforeS.dot(bodyUp)<0?-1:1;
     const normal=worldNormal(),pivot=closest(pivotWorld(.70),...neutralEnds()),distance=beforeP.clone().sub(pivot).length(),oldReads=reads;
     const applied=attach.applyShoulderRest(T,holder,mesh,avatar,body,pose);
     const debug=attach.shoulderRestSnapshot(),after=worldShaft();
     const yawQ=new Q4().setFromAxisAngle(bodyUp,rad(debug.yawDeg));
     const afterYaw=beforeS.clone().applyQuaternion(yawQ);
     const pitchQ=new Q4().setFromAxisAngle(bodyBackPitch,rad(debug.pitchDeg));
     assert(after.clone().sub(afterYaw.clone().applyQuaternion(pitchQ)).length()<1e-7,'both rotations use tilted character axes');
     if(!applied){
       unchanged++;
       assert(worldHolder().sub(beforeP).length()<1e-9,'clear pose keeps position');
       near(worldOrientation().angleTo(beforeQ),0,'clear pose keeps orientation');
       assert.equal(reads,oldReads,'clear poses do not resolve anatomical targets');
       continue;
     }
     corrections++;
     if(debug.pitchDeg>1e-6)pitches++;
     if(debug.yawDeg>1e-6)positiveYaw++;
     if(debug.yawDeg< -1e-6)negativeYaw++;
     assert.equal(reads,oldReads+2,'exactly two existing shoulder queries per correction');
     const expected=beforeP.clone().sub(pivot).applyQuaternion(yawQ).applyQuaternion(pitchQ).add(pivot);
     assert(worldHolder().sub(expected).length()<1e-7,'character yaw and pitch share the exact projected haft origin');
     near(worldHolder().sub(pivot).length(),distance,'no translation independent of rotation');
     const expectedQ=pitchQ.clone().multiply(yawQ).multiply(beforeQ);
     near(worldOrientation().angleTo(expectedQ),0,'orientation is character yaw followed by character pitch');
     const materialOffset=pivot.clone().sub(beforeP).applyQuaternion(beforeQ.clone().invert());
     assert(materialOffset.applyQuaternion(worldOrientation()).add(worldHolder()).sub(pivot).length()<1e-7,'exact haft material point stays stationary');
     // Pitch is intentionally computed in the neutral sagittal plane.
   }
   assert(corrections>0&&pitches>0,'actual Heavy pose tests yaw and pitch');
   reset();neck.rotation.y=rad(-12);neck.quaternion.copy(q(0,-12));
   const clearPos=worldHolder(),clearQ=worldOrientation(),clearReads=reads;
   assert.equal(attach.applyShoulderRest(T,holder,mesh,avatar,body,{...pose,bodyYaw:0}),false,'clear neutral stance needs no correction');
   assert(worldHolder().sub(clearPos).length()<1e-9,'clear position preserved');near(worldOrientation().angleTo(clearQ),0,'clear orientation preserved');assert.equal(reads,clearReads,'clear stance skips projection');
   assert(positiveYaw>0&&negativeYaw>0,'full-circle head sweep exercises both yaw directions');
   // Exercise the complete production transform at every quarter degree.
   // Sideways head motion must not generate a pitch spike.
   for(const p of [-45,-20,0,20,45]){
     let base=null,last=null;
     const sweep=[];
     for(let offset=-90;offset<=90;offset+=.25){
       reset();neck.rotation.y=rad(3+offset);neck.quaternion.copy(q(-p,3+offset));
       attach.applyShoulderRest(T,holder,mesh,avatar,body,pose);
       const d=attach.shoulderRestSnapshot();
       if(base===null)base=d.pitchDeg;
       near(d.pitchDeg,base,'pure yaw cannot introduce pitch twitch');
       if(last!==null)assert(Math.abs(d.yawDeg-last)<=.250001,'complete transform yaw stays continuous');
       last=d.yawDeg;sweep.push(d.yawDeg);
     }
     const middle=sweep[360];
     assert(sweep[0]<middle-60&&sweep[720]>middle+60,'both actual preview extremes move weapon in head turn direction');
   }
   reset();const projectedAgain=attach.createShoulderHaftScratch(T);
   neck.rotation.y=rad(90);neck.quaternion.copy(q(-45,90));assert(attach.resolveShoulderHaftPivot(holder,mesh,avatar,70,null,projectedAgain),'pivot resolves with rotated head');
   assert(root.localToWorld(projectedAgain.pivot.clone()).sub(projected).length()<1e-9,'head rotation never moves neutral haft origin');
   // Full production path with a rigid head-scale bone, measured portrait
   // bounds, and the actual neutral projected haft pivot. The head is offset
   // in body XZ and rotates independently around its own neck.
   const neckLocation=body.localToWorld(new V3(-.10,.2,.12).add(body.worldToLocal(projected.clone())));
   neck.getWorldPosition=out=>out.copy(neckLocation);
   const headJoint={updateWorldMatrix(){},localToWorld(point){return point.applyQuaternion(neck.getWorldQuaternion(new Q4())).add(neckLocation);}};
   Object.assign(avatar.userData,{sourceCanvas:{width:200,height:200},portraitModelWidth:.9,portraitModelHeight:.9});
   Object.assign(avatar.userData.neckRig,{headScaleJoint:headJoint,headBoundsPx:{left:75,right:125,top:55,bottom:95},neckLocal:{x:0,y:.0225,z:0}});
   let offsetLimited=0,previousOrientation=null;
   for(const tilt of [-45,-20,0,20,45]){
   previousOrientation=null;
   for(let turn=-90;turn<=90;turn+=.25){
     reset();neck.rotation.y=rad(turn+3);neck.quaternion.copy(q(-tilt,turn+3));
     const beforeQ=worldOrientation(),beforeP=worldHolder();
     const pivot=closest(pivotWorld(.70),...neutralEnds());
     attach.applyShoulderRest(T,holder,mesh,avatar,body,pose);
     const d=attach.shoulderRestSnapshot();
     assert(d.neckPivotDistance>.1,'actual neck-pivot separation reaches solver');
     if(d.offsetYawLimited)offsetLimited++;
     if(turn===0){near(d.yawDeg,0,'neutral head keeps authored yaw');near(d.offsetYawDeg,0,'offset guard does not recenter authored stance');}
     const materialOffset=pivot.clone().sub(beforeP).applyQuaternion(beforeQ.clone().invert());
     assert(materialOffset.applyQuaternion(worldOrientation()).add(worldHolder()).sub(pivot).length()<1e-7,'offset correction also keeps material point fixed');
     const shaftBody=worldShaft().applyQuaternion(bodyRotation.clone().invert());
     if(d.offsetYawFeasible){
       // The physical rendered line (both ends equivalent) does not
       // intersect the horizontal projection of any head envelope corner.
       const n=neckLocation.clone().sub(pivot).applyQuaternion(bodyRotation.clone().invert());
       const sign=Math.sign(shaftBody.z*n.x-shaftBody.x*n.z);
       for(const x of [-.1125,.1125])for(const y of [0,.18]){
         const point=headJoint.localToWorld(new V3(x,y,0)).sub(pivot).applyQuaternion(bodyRotation.clone().invert());
         assert(sign*(shaftBody.z*point.x-shaftBody.x*point.z)>=-1e-7,'final rendered shaft stays on one side of head envelope');
       }
     }
     if(previousOrientation)assert(worldOrientation().angleTo(previousOrientation)<rad(5),'offset correction stays continuous through real head sweep');
     previousOrientation=worldOrientation();
   }
   }
   assert(offsetLimited>0,'production offset guard actually limits rotation');
   // Starting preview on an extreme head turn must not establish a new
   // neutral pose. Return to rest in the same holder cache and compare.
   reset();neck.quaternion.copy(q(0,93));neck.rotation.y=rad(93);
   attach.invalidateShoulderRest(holder);
   attach.applyShoulderRest(T,holder,mesh,avatar,body,pose);
   reset();neck.quaternion.copy(q(0,3));neck.rotation.y=rad(3);
   attach.applyShoulderRest(T,holder,mesh,avatar,body,pose);
   const restored=attach.shoulderRestSnapshot();
   near(restored.yawDeg,0,'rest yaw is independent of first sampled head turn');
   near(restored.offsetYawDeg,0,'rest offset limit is independent of first sampled head turn');
   delete neck.getWorldPosition;
   delete avatar.userData.neckRig.headScaleJoint;
   delete avatar.userData.neckRig.headBoundsPx;
   // A missing anatomical rig must not silently fall back to the old grip pivot.
   reset();neck.quaternion.copy(q(-45,90));delete avatar.userData.proceduralHandRig;
   const original=worldHolder();assert.equal(attach.applyShoulderRest(T,holder,mesh,avatar,body,pose),false,'missing shoulders safely skip correction');
   assert(worldHolder().sub(original).length()<1e-9,'missing shoulders leave the authored pose untouched');
   avatar.userData.proceduralHandRig=rig;
   // Production surface-attachment contract: the neutral projected fraction
   // is chosen once, the live skinned point moves with deformation. Start at
   // a far head turn to ensure calibration does not depend on the first pose.
   reset();attach.invalidateShoulderRest(holder);
   const neutralEndsForPin=neutralEnds(),fixedFraction=.37;
   const neutralShoulder=neutralEndsForPin[0].clone().multiplyScalar(1-fixedFraction).add(neutralEndsForPin[1].clone().multiplyScalar(fixedFraction));
   const liveShoulder=neutralShoulder.clone(); // Changed each frame to simulate skinning of the same source coordinate.
   rig.shoulderRestWorldPoints=(fraction,neutral,live,pixel)=>{
     near(fraction,.70,'authored shoulder percent is forwarded');
     neutral.copy(neutralShoulder);live.copy(liveShoulder);
     pixel.x=72;pixel.y=108;return true;
   };
   // The pin keeps the AUTHORED haft/shoulder gap: it carries the material
   // point only by the shoulder's motion away from its unturned-head sample,
   // so the forward-facing head renders exactly the rest-off authored pose.
   let fixedMaterial=null,baselineShoulder=null;
   // This rig's resting (authored-neutral) head is the 3-degree neck turn used above.
   for(const [turn,headPitch] of [[93,-31],[60,-20],[3,0],[-45,15],[-90,30],[90,-30],[3,0]]){
     const neutralHead=turn===3&&headPitch===0;
     reset();neck.rotation.y=rad(turn);neck.quaternion.copy(q(headPitch,turn));
     liveShoulder.copy(neutralShoulder).add(new V3(Math.sin(rad(turn))*.19,Math.cos(rad(turn))*.06,turn*.001));
     if(fixedMaterial)holder.position.add(new V3(.08,.04,-.03)); // Live posture must not reselect the authored point.
     const authoredPosition=holder.position.clone(),authoredQuaternion=holder.quaternion.clone();
     if(neutralHead||!baselineShoulder)baselineShoulder=liveShoulder.clone(); // First sample until a neutral head is seen.
     assert(attach.applyShoulderRest(T,holder,mesh,avatar,body,pose),'surface attachment applies even at clear angles');
     const pin=attach.shoulderRestAttachmentFor(holder);
     assert(pin,'independent material and shoulder coordinates are exposed');
     near(pin.fraction,fixedFraction,'haft fraction remains the neutral projection');
     if(!fixedMaterial)fixedMaterial=pin.point.clone();
     assert(pin.point.distanceToSquared(fixedMaterial)<1e-12,'same material point for every deformation');
     const authored=root.localToWorld(pin.point.clone().multiply(holder.scale).applyQuaternion(authoredQuaternion).add(authoredPosition));
     const expected=authored.add(liveShoulder).sub(baselineShoulder);
     const actual=root.localToWorld(pin.point.clone().multiply(holder.scale).applyQuaternion(holder.quaternion).add(holder.position));
     assert(actual.distanceToSquared(expected)<1e-12,'material point follows the skinned shoulder from its authored offset');
     assert.equal(attach.shoulderRestSnapshot().headNeutral,neutralHead,'resting head is recognised as the authored neutral');
     if(neutralHead){
       assert(holder.position.distanceToSquared(authoredPosition)<1e-18,'unturned head leaves the authored position exactly');
       {const a=holder.quaternion,b=authoredQuaternion;assert(Math.abs(a.x*b.x+a.y*b.y+a.z*b.z+a.w*b.w)>1-1e-12,'unturned head leaves the authored rotation exactly');}
     }
   }
   // Changing fitted geometry must move the same raw material coordinate,
   // not choose a new fraction based on live holder movement or scaling.
   const originalMaterial=attach.shoulderRestAttachmentFor(holder).material.clone();
   let contraction=0;
   mathContext.window.HeldGroundPose={adjustHaftPoint(plane,point){point.y+=contraction*point.y*point.y;}};
   for(const amount of [.1,.5,.25,0]){
     reset();
     const neutralFrame=attach.captureShoulderRestNeutralFrame(holder);
     holder.position.add(new V3(.3,-.05,.12));holder.scale.setScalar(1.4+amount);
     contraction=amount;neck.quaternion.copy(q(0,45));
     const fittedPosition=holder.position.clone(),fittedQuaternion=holder.quaternion.clone();
     assert(attach.applyShoulderRest(T,holder,mesh,avatar,body,pose,0,null,null,neutralFrame),'fitted pose keeps attached');
     const pin=attach.shoulderRestAttachmentFor(holder);
     near(pin.fraction,fixedFraction,'fit does not recalibrate fraction');
     near(pin.material.distanceToSquared(originalMaterial),0,'source material point does not move');
     const actual=root.localToWorld(pin.point.clone().multiply(holder.scale).applyQuaternion(holder.quaternion).add(holder.position));
     const expected=root.localToWorld(pin.point.clone().multiply(holder.scale).applyQuaternion(fittedQuaternion).add(fittedPosition)).add(liveShoulder).sub(baselineShoulder);
     assert(actual.distanceToSquared(expected)<1e-12,'fitted material keeps its authored shoulder offset under live scale');
   }
   delete mathContext.window.HeldGroundPose;
   assert.equal(attach.applyShoulderRest(T,holder,mesh,avatar,body,{shoulderRested:false}),false,'toggle off bypasses correction');
   assert.equal(attach.shoulderRestAttachmentFor(holder),null,'disabled attachment does not expose stale preview markers');

   // Exercise the actual shoulder-rig source-pixel binding, not just the
   // mock attachment provider above. The injected API is the same contract
   // used by the shoulder pet's canonical portrait skin sampler.
   const aimSource=fs.readFileSync('docs/js/procedural-hand-shoulder-aim.js','utf8');
   const bindStart=aimSource.indexOf('    const restLeft = new THREE.Vector3()');
   const bindEnd=aimSource.indexOf('    // Shoulder anchors keep',bindStart);
   assert(bindStart>=0&&bindEnd>bindStart,'live shoulder pixel provider found');
   const pixelRig={},identityFrame={localToWorld:p=>p,worldToLocal:p=>p};
   const portrait={userData:{neckRig:{skinnedPlane:identityFrame},sourceCanvas:{width:200,height:200},portraitModelWidth:1,portraitModelHeight:1}};
   let flipped=false,rawReads=0,rawShift=0,deform=0,pixelCalls=0;
   const sourceShoulder=(side)=>{rawReads++;return new V3((side==='left'?-.2:.2)+rawShift,.1,0);};
   const skinAPI={
     resolveSkinnedPortraitRoot:()=>portrait,getPortraitsFlipped:()=>flipped,
     resolveSkinnedPixelWorldPosition:(root,pixel,out)=>{
       assert.equal(root,portrait,'same skinned portrait is sampled');
       pixelCalls++;
       return out.set(((flipped?200-pixel.x:pixel.x)/200-.5)+deform,.5-pixel.y/200,deform*.5);
     },
   };
   new Function('THREE','rig','global','avatarRoot','parent','rawShoulderInParent','spineLowered','uncomposedAnchorFrame',
     aimSource.slice(bindStart,bindEnd))(T,pixelRig,{PNGPlaneAvatar:skinAPI},portrait,identityFrame,sourceShoulder,p=>p,()=>false); // This legacy fixture has no compositor; the real composed path is exercised in test-procedural-hands.js.
   const neutralWorld=new V3(),liveWorld=new V3(),boundPixel={};
   assert(pixelRig.shoulderRestWorldPoints(.7,neutralWorld,liveWorld,boundPixel),'skinned shoulder binding resolves');
   near(boundPixel.x,116,'interpolated neutral shoulder source X');
   near(boundPixel.y,80,'interpolated neutral shoulder source Y');
   const sourceX=boundPixel.x,sourceY=boundPixel.y;
   for(const displacement of [-.22,.14,.31,-.15,0]){
     rawShift=displacement*.2;deform=displacement;
     assert(pixelRig.shoulderRestWorldPoints(.7,neutralWorld,liveWorld,boundPixel),'bound landmark survives deformation');
     near(boundPixel.x,sourceX,'the source pixel never slides horizontally');
     near(boundPixel.y,sourceY,'the source pixel never slides vertically');
     near(neutralWorld.x,.08,'neutral shoulder calibration remains fixed');
     near(liveWorld.x,.08+displacement,'live shoulder follows skin deformation');
   }
   assert.equal(rawReads,2,'one shoulder binding, no raw reprojection during head turn');
   assert.equal(pixelCalls,6,'one skin point sample per live solve');
   rawShift=0;flipped=true;deform=0;
   assert(pixelRig.shoulderRestWorldPoints(.7,neutralWorld,liveWorld,boundPixel),'mirror change rebinds the authored physical shoulder');
   near(boundPixel.x,84,'mirrored source coordinates are converted exactly once');
   near(liveWorld.x,.08,'physical shoulder side remains correct in mirrored portrait');
   assert(pixelRig.shoulderRestWorldPoints(.3,neutralWorld,liveWorld,boundPixel),'authored shoulder percent change rebinds');
   near(liveWorld.x,-.08,'different percent selects the new shoulder coordinate');
   // Species bindings must beat the legacy raw anchor when available.
   pixelRig.resolvePortraitBoundShoulder=(side,out)=>out.set(side==='left'?-.3:.1,.22,0);
   flipped=false;
   assert(pixelRig.shoulderRestWorldPoints(.7,neutralWorld,liveWorld,boundPixel),'resolved species anchor is used');
   near(boundPixel.x,96,'species-specific X reaches canonical source pixel');
   near(boundPixel.y,56,'species-specific portrait placement reaches canonical source pixel');
   const oldLive=liveWorld.clone();
   skinAPI.resolveSkinnedPixelWorldPosition=()=>null;
   assert(pixelRig.shoulderRestWorldPoints(.7,neutralWorld,liveWorld,boundPixel),'transient skin failure retains last valid point');
   near(liveWorld.distanceToSquared(oldLive),0,'fallback cannot jump the weapon to a different shoulder coordinate');
   assert.equal(boundPixel.source,'held-last-skin-sample','diagnostic identifies held sample');
 }
 console.log('shoulder-rested anatomical pivot, character yaw and pitch PASS');
