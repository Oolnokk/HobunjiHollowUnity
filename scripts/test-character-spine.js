'use strict';
// Static hunchback ("spine"): one 0-1 hunch value (enemy-loadouts.json rule `spine`, or an NPC's authored
// appearance.aging.hunch) becomes a 7-node spline from the posterior to the neck that curls the portrait, carries the shoulders and attack
// orbit centre off the local root, and widens the stance/stride.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const read = p => fs.readFileSync(p, 'utf8');
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} vs ${b}`);

(async () => {
  const window = { location: { pathname: '/game/' }, setInterval(fn) { fn(); return 1; }, clearInterval() {}, console, URL };
  window.window = window;
  const sandbox = vm.createContext(window); // The global object IS window, as in a browser (the modules read bare `location`).
  for (const file of ['docs/config/attachment-rig-profiles.js', 'docs/config/character-rig-scale-defaults.js', 'docs/js/character-rig-scale.js', 'docs/js/character-spine.js', 'docs/js/species-pose-scaling.js']) {
    vm.runInContext(read(file), sandbox, { filename: file });
  }
  const spine = window.HobunjiCharacterSpine;
  const rigScale = window.HobunjiCharacterRigScale;

  // Profile: scales linearly with hunch. The spline's vertical drop plus the head bone's extra drop equal the rig-scale age hunch, so an
  // aged NPC's head ends up exactly where it did before the spine existed.
  const full = spine.profileFor(1), half = spine.profileFor(0.5), upright = spine.profileFor(0);
  near(full.shoulderDrop + full.neckDrop, -rigScale.ageHunchFraction(1), 'spline + head bone equal the rig-scale age hunch');
  near(full.totalNeckDrop, -rigScale.ageHunchFraction(1), 'total neck drop equals the rig-scale age hunch');
  near(half.shoulderDrop, full.shoulderDrop / 2, 'shoulder drop is linear');
  near(full.shoulderDrop, full.totalNeckDrop * spine.shoulderDropRatio, 'the spline carries its share of the head drop');
  assert.ok(full.shoulderDrop > 0 && full.neckDrop === 0, 'the spline carries all of it: the head bone has nothing to fight it over');
  near(full.stanceScale, 1 + spine.stanceWiden, 'stance widens at full hunch');
  near(full.strideScale, 1 + spine.strideWiden, 'stride lengthens at full hunch');
  assert.deepEqual([upright.neckDrop, upright.shoulderDrop, upright.sway, upright.stanceScale, upright.strideScale], [0, 0, 0, 1, 1], 'upright characters are untouched');
  near(spine.profileFor(7).hunch, 1, 'hunch clamps to 1');
  near(spine.profileFor(1, 9).sway, 1, 'sway clamps to 1');
  near(spine.swayFor({ spine: { hunch: 0.5, sway: -0.4 } }), -0.4, 'sway is read from an authored spine');
  assert.equal(spine.swayFor({ spine: 0.5 }), 0, 'and defaults to none');
  assert.equal(spine.splineNodes, 7, 'seven spline nodes');

  // Layout: 7 nodes evenly spaced from the posterior (pinned to the local root, x = 0 and z = 0) to the neck BASE (the shoulder line), chained by
  // offset. The head-turn pivot (head centre in x, chin line in y) is a different, higher point and hangs off the last node at an offset.
  const H = 0.9, neckY = 0.3, neckX = 0.05, posterior = neckY - 0.7 * H, baseY = neckY - 0.1 * H, baseX = 0.02; // A realistic span: the pivot is well above the posterior.
  const layout = spine.layoutFor(baseX, baseY, H, posterior, neckX, neckY);
  assert.equal(layout.nodes.length, 7);
  assert.deepEqual([layout.nodes[0].x, layout.nodes[0].z], [0, 0], 'the posterior sits on the root in x and z');
  near(layout.nodes[0].y, posterior, 'the spline starts at the posterior');
  near(layout.nodes[6].x, baseX, 'and ends at the neck base X');
  near(layout.nodes[6].y, baseY, 'and Y');
  for (let k = 1; k < 7; k++) {
    near(layout.nodes[k].y - layout.nodes[k - 1].y, (baseY - posterior) / 6, 'evenly spaced');
    near(layout.nodes[k - 1].x + layout.offsets[k].x, layout.nodes[k].x, 'offsets chain to the nodes (x)');
    near(layout.nodes[k - 1].y + layout.offsets[k].y, layout.nodes[k].y, 'offsets chain to the nodes (y)');
  }
  near(layout.nodes[6].x + layout.neck.x, neckX, 'the head-turn bone lands on the pivot (x)...');
  near(layout.nodes[6].y + layout.neck.y, neckY, '...and (y), above the neck base');
  assert.ok(layout.neck.y > 0, 'the pivot is higher than the neck base');
  assert.equal(spine.layoutFor(0, neckY, H, neckY + 1).nodes[0].y, neckY - 0.42 * H, 'an implausible posterior falls back to the base-relative estimate');
  assert.equal(spine.layoutFor(0, neckY, H).nodes[0].y, neckY - 0.42 * H, 'and so does a missing one');

  // Skinning boundary: the uppermost spline node must reach practically the
  // last opaque head pixel, regardless of authored shoulder coordinates.
  const authoredBase = spine.neckBaseLocal({ speciesId: 'mao-ao', gender: 'male', modelHeight: H, placementRatio: 0.5, neckX: 0.02, neckY, posteriorY: posterior, pixelHeight: 200 });
  near(authoredBase.y, neckY - 2.5 * H / 200, 'authored shoulders do not steal the upper torso from the seven-node spine');
  near(authoredBase.x, 0.02, 'the last spine node directly reaches the actual base-head X');
  assert.ok(authoredBase.y < neckY, 'only the short source-pixel contact remains below the chin');
  const unauthored = spine.neckBaseLocal({ speciesId: 'mao-ao-skeleton', gender: 'male', modelHeight: H, neckX: 0.05, neckY, posteriorY: posterior });
  near(unauthored.y, neckY - 2.5 * H / 200, 'without authored shoulders the same short neck gap applies');
  assert.equal(unauthored.x, 0.05, 'the short neck is under the painted head, not re-centered on the torso');
  const hires = spine.neckBaseLocal({ speciesId: 'mao-ao', gender: 'male', modelHeight: H, neckX: 0.05, neckY: 0.1, posteriorY: -0.3, pixelHeight: 2048 });
  near(hires.y, 0.1 - 2.5 * H / 2048, '2048px portraits retain a true 2.5-source-pixel neck, not a giant percentage gap');
  const maoAo = window.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters['mao-ao::male'].anchors; // The original authored hand-shoulder coordinates must still control held-item/attack orbit projections.
  const shoulder = spine.shoulderLocal({ speciesId: 'mao-ao', gender: 'male', modelHeight: H, placementRatio: 0.5, neckX: 0.02, neckY, posteriorY: posterior });
  near(shoulder.y, (maoAo.leftHandShoulder.position.y + maoAo.rightHandShoulder.position.y) / 2 - H / 2, 'shoulder orbit still uses its authored shoulder Y');
  near(shoulder.x, (maoAo.leftHandShoulder.position.x + maoAo.rightHandShoulder.position.x) / 2, 'shoulder orbit still uses its authored shoulder X');
  assert.ok(shoulder.y < authoredBase.y, 'the shoulder reference stays BELOW the new near-skull spine endpoint');
  near(spine.shoulderLocal({ speciesId: 'mao-ao-skeleton', gender: 'male', modelHeight: H, neckY }).y, neckY - .08 * H,
    'unconfigured skeleton shoulder sockets keep their original fallback height');

  // Skin weights: the two neighbouring nodes by height, linear between them; below the posterior rides node 0, above the neck base the last node.
  const w = {};
  let at = spine.nodeWeightsAt(posterior - 1, baseY, H, posterior, w);
  assert.deepEqual([at.a, at.b, at.wb], [0, 1, 0], 'below the posterior everything rides node 0');
  at = spine.nodeWeightsAt(neckY + 1, baseY, H, posterior, w);
  assert.deepEqual([at.a, at.b, at.wb], [5, 6, 1], 'above the neck base everything rides the last node, head and neck column included');
  for (let k = 0; k < 6; k++) {
    for (const share of [0.25, 0.5, 0.75]) {
      at = spine.nodeWeightsAt(posterior + (baseY - posterior) * (k + share) / 6, baseY, H, posterior, w);
      assert.equal(at.a, k); assert.equal(at.b, k + 1); near(at.wb, share, 'linear between neighbouring nodes');
    }
  }

  // Plane-space posterior, resolved like the legs' hip: authored percent-of-height-from-floor (mao-ao male is 25%), shifted into the plane's
  // frame (floor = modelHeight/2 + assemblyY + planeY), else the hand-anchor fallback for species without a rule (e.g. the skeletons).
  near(spine.posteriorLocalY({ speciesId: 'mao-ao', gender: 'male', modelHeight: 1, placementRatio: 0.5 }), 0.25 - 0.5, 'authored posterior in plane space');
  near(spine.posteriorLocalY({ speciesId: 'mao-ao', gender: 'male', modelHeight: 1, placementRatio: 0.6 }), 0.25 - 0.5 - 0.1, 'shifted by the portrait vertical placement');
  near(spine.posteriorLocalY({ speciesId: 'mao-ao-skeleton', gender: 'male', modelHeight: 1, placementRatio: 0.5, handAttachY: 0.6 }), 0.6 - 0.18 - 0.5, 'no rule: 18% below the hand anchor, like the legs');
  near(spine.posteriorLocalY({ speciesId: 'mao-ao-skeleton', gender: 'male', modelHeight: 1 }), 0.5 - 0.18 - 0.5, 'no rule and no hand anchor: 18% below the plane middle');

  // The curl: node 0 is pinned to the root; the neck-base node drops by exactly the profile's drop; the spine keeps curving forward (+z) all
  // the way up and, with a sway, sideways, off the root; the vertical compression tapers toward the neck base so it meets the rigid head and
  // shoulders without a step.
  const stooped = spine.profileFor(0.8);
  const curve = spine.solveCurve(stooped, layout, H);
  const step = (k) => ({ x: curve[k].x - curve[k - 1].x, y: curve[k].y - curve[k - 1].y, z: curve[k].z - curve[k - 1].z });
  assert.deepEqual([curve[0].x, curve[0].y, curve[0].z], [0, 0, 0], 'the posterior never leaves the root');
  near(curve[6].y, -stooped.shoulderDrop * H, 'the neck-base node drops by exactly the profile drop');
  near(curve[6].z, stooped.shoulderDrop * H * spine.kyphosisForward * spine.defaultKyphosis, 'and swings forward in proportion to the default kyphosis');
  assert.ok(curve.slice(1).every((node, k) => node.z > curve[k].z && node.y < curve[k].y), 'the nodes sweep down and forward');
  assert.ok(curve.every(node => node.x === 0), 'no sway, no sideways travel');
  // Keeps curving forward: the lean of the spline (angle of each segment from vertical) only ever increases up the spline: no relaxing, no S.
  const segmentHeight = (layout.nodes[6].y - layout.nodes[0].y) / 6;
  const lean = [];
  for (let k = 1; k < 7; k++) lean.push(Math.atan2(step(k).z, segmentHeight + step(k).y));
  for (let k = 1; k < lean.length; k++) assert.ok(lean[k] > lean[k - 1], 'the lean keeps increasing up the spline (' + lean.map(l => (l * 180 / Math.PI).toFixed(0)).join(',') + ')');
  assert.ok(lean[0] < 5 * Math.PI / 180 + lean[1] / 2 && lean[0] < lean[5] / 3, 'it starts nearly upright at the root');
  // Compression: concentrated in the lower back, easing toward the neck, and never anywhere near flat.
  const scale = [];
  for (let k = 1; k < 7; k++) scale.push((segmentHeight + step(k).y) / segmentHeight);
  for (let k = 1; k < scale.length; k++) assert.ok(scale[k] > scale[k - 1], 'the vertical scale recovers toward the neck (' + scale.map(x => x.toFixed(2)).join(',') + ')');
  assert.ok(Math.min(...scale) > 0.3, 'no segment is squashed flat');
  assert.ok(scale[5] > 0.75, 'and the last one, under the head, keeps most of its height: no step into the rigid head');
  // Kyphosis: how far and how late the upper back hooks forward, independent of how far it stoops.
  near(spine.profileFor(0.8).kyphosis, spine.defaultKyphosis, 'unauthored kyphosis is the default');
  near(spine.profileFor(0.8, 0, 9).kyphosis, 1, 'kyphosis clamps to 1');
  const flat = spine.solveCurve(spine.profileFor(0.8, 0, 0), layout, H), hooked = spine.solveCurve(spine.profileFor(0.8, 0, 1), layout, H);
  assert.ok(flat.every(node => node.z === 0), 'kyphosis 0 is a pure stoop: no forward curl at all');
  near(flat[6].y, curve[6].y, 'with the same vertical drop as any other kyphosis');
  near(hooked[6].y, curve[6].y, 'kyphosis never changes how far it stoops');
  near(hooked[6].z, 2 * curve[6].z, 'kyphosis 1 swings the neck base twice as far forward as the default');
  assert.ok(hooked[3].z / hooked[6].z < curve[3].z / curve[6].z && curve[3].z / curve[6].z < spine.solveCurve(spine.profileFor(0.8, 0, 0.25), layout, H)[3].z / spine.solveCurve(spine.profileFor(0.8, 0, 0.25), layout, H)[6].z, 'a higher kyphosis keeps the back straighter and hooks the neck later');
  const hookedLean = [];
  for (let k = 1; k < 7; k++) hookedLean.push(Math.atan2(hooked[k].z - hooked[k - 1].z, segmentHeight + hooked[k].y - hooked[k - 1].y));
  for (let k = 1; k < hookedLean.length; k++) assert.ok(hookedLean[k] > hookedLean[k - 1], 'and still only ever curves further forward up the spline');
  near(spine.kyphosisFor({ spine: { hunch: 0.5, kyphosis: 0.9 } }), 0.9, 'kyphosis is read from an authored spine');
  near(spine.kyphosisFor({ npcRecord: { appearance: { aging: { hunch: 0.4, kyphosis: 0.2 } } } }), 0.2, 'and from an NPC\'s authored aging block');
  near(spine.kyphosisFor({ profile: { aging: { kyphosis: 0.7 } } }), 0.7, 'on the portrait profile too');
  near(spine.kyphosisFor({ spine: { hunch: 0.5, kyphosis: 0.9 }, profile: { aging: { kyphosis: 0.1 } } }), 0.9, 'an explicit spine wins');
  near(spine.kyphosisFor({}), spine.defaultKyphosis, 'and it defaults');
  near(spine.resolve({ spine: { hunch: 0.5, sway: 0.1, kyphosis: 0.3 } }).kyphosis, 0.3, 'resolve carries it into the profile');
  const swayed = spine.solveCurve(spine.profileFor(0.8, 0.6), layout, H);
  assert.ok(swayed[6].x > 0 && swayed[3].x > 0 && swayed[6].x > swayed[3].x, 'a sway carries the spline sideways, off the root');
  near(swayed[6].y, -stooped.shoulderDrop * H, 'with the same vertical drop');
  assert.ok(spine.solveCurve(spine.profileFor(0.8, -0.6), layout, H)[6].x < 0, 'a negative sway goes the other way');
  assert.ok(spine.solveCurve(upright, layout, H).every(node => node.x === 0 && node.y === 0 && node.z === 0), 'an upright character does not move at all');
  const capped = spine.solveCurve({ ...stooped, shoulderDrop: 5 }, layout, H);
  near(capped[6].y, -0.6 * (layout.nodes[6].y - layout.nodes[0].y), 'an impossible drop is limited to a share of the span, never inverting it');
  near(spine.solveCurve(spine.profileFor(1), layout, H)[6].y, -spine.profileFor(1).shoulderDrop * H, 'full hunch reaches its full drop: no curl cap');

  // Applying it to a rig: each node bone moves by its step along the curve from its bind-pose offset (never accumulating); the rear skin is the
  // same card turned around, so its x and z run the other way.
  const fakeBones = () => layout.offsets.map((offset, k) => ({
    userData: {}, updateMatrix() {},
    position: { x: k === 0 ? layout.nodes[0].x : offset.x, y: k === 0 ? layout.nodes[0].y : offset.y, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
  }));
  const chain = bones => { const points = [{ ...bones[0].position }]; for (let k = 1; k < 7; k++) points.push({ x: points[k - 1].x + bones[k].position.x, y: points[k - 1].y + bones[k].position.y, z: points[k - 1].z + bones[k].position.z }); return points; };
  const front = fakeBones(), rear = fakeBones();
  const profile = spine.profileFor(1, 0.3);
  assert.ok(spine.applyToRig({ splineNodes: { front, back: rear }, neckLocal: { x: neckX, y: neckY }, spineBase: { x: baseX, y: baseY }, spinePosteriorY: posterior }, profile, H));
  const frontPoints = chain(front), rearPoints = chain(rear);
  const solved = spine.solveCurve(profile, layout, H);
  for (let k = 0; k < 7; k++) {
    near(frontPoints[k].x, layout.nodes[k].x + solved[k].x, 'front nodes follow the curve (x)');
    near(frontPoints[k].y, layout.nodes[k].y + solved[k].y, 'front nodes follow the curve (y)');
    near(frontPoints[k].z, solved[k].z, 'front nodes follow the curve (z)');
    near(rearPoints[k].y, frontPoints[k].y, 'the rear skin drops the same');
    near(rearPoints[k].z, -frontPoints[k].z, 'but its z runs the other way');
    near(rearPoints[k].x - layout.nodes[k].x, -(frontPoints[k].x - layout.nodes[k].x), 'and so does its sideways travel');
  }
  assert.deepEqual([front[0].position.x, front[0].position.y, front[0].position.z], [0, posterior, 0], 'the posterior node never moves off the root');
  spine.applyToRig({ splineNodes: front, neckLocal: { x: neckX, y: neckY }, spineBase: { x: baseX, y: baseY }, spinePosteriorY: posterior }, spine.profileFor(0.5), H);
  near(chain(front)[6].y, layout.nodes[6].y + spine.solveCurve(spine.profileFor(0.5), layout, H)[6].y, 'reapplying is relative to the bind pose, never cumulative');

  // Blunt injury is a seeded additive joint displacement, not a replacement hunch.
  const injuryRig={splineNodes:{front:fakeBones(),back:fakeBones()},neckLocal:{x:neckX,y:neckY},spineBase:{x:baseX,y:baseY},spinePosteriorY:posterior,neckReachY:.04};
  const injuryProfile=spine.profileFor(.4,.2,.3);
  spine.applyToRig(injuryRig,injuryProfile,H);
  const baseline=injuryProfile.curve.map(p=>({...p})),pattern=spine.injuryPattern(17);
  assert.deepEqual(pattern,spine.injuryPattern(17));assert.notDeepEqual(pattern,spine.injuryPattern(18));
  assert.ok(pattern.slice(1).some(p=>p.x<0)&&pattern.slice(1).some(p=>p.x>0));
  assert.ok(pattern.slice(1).some(p=>p.z<0)&&pattern.slice(1).some(p=>p.z>0));
  assert.ok(spine.setInjury(injuryRig,injuryProfile,H,pattern,1));
  const fullInjury=injuryProfile.curve.map(p=>({...p}));
  assert.deepEqual(fullInjury[0],baseline[0]);assert.equal(injuryProfile.hunch,.4);assert.equal(injuryProfile.kyphosis,.3);
  const injuredFront=chain(injuryRig.splineNodes.front),injuredBack=chain(injuryRig.splineNodes.back);
  for(let k=1;k<7;k++){assert.ok(injuredFront[k].y>injuredFront[k-1].y);near(injuredFront[k].y,injuredBack[k].y,'rear injury Y');near(injuredFront[k].z,-injuredBack[k].z,'rear injury Z');}
  spine.setInjury(injuryRig,injuryProfile,H,pattern,.5);
  for(let k=0;k<7;k++)for(const axis of ['x','y','z'])near(injuryProfile.curve[k][axis],(baseline[k][axis]+fullInjury[k][axis])/2,'linear injury amplitude');
  spine.applyNeckReach(injuryRig,.04,H);assert.equal(injuryRig.bluntDisplacement.amount,.5);
  spine.setInjury(injuryRig,injuryProfile,H,pattern,0);assert.deepEqual(JSON.parse(JSON.stringify(injuryProfile.curve)),JSON.parse(JSON.stringify(baseline)));
  assert.equal(injuryRig.bluntDisplacement,undefined);

  // Head-scale and authored offsets now lengthen the REAL spline before hunch;
  // the independent head-offset bone itself must remain a 2.5-source-pixel link.
  const reachRig = { splineNodes: fakeBones(), neckLocal: { x: neckX, y: neckY },
    spineBase: { x: baseX, y: baseY }, spinePosteriorY: posterior };
  assert.ok(spine.applyNeckReach(reachRig, 0.12 * H, H, 0.6));
  const extended = chain(reachRig.splineNodes);
  const reachHunch = spine.solveCurve(spine.profileFor(0.6), layout, H);
  near(extended[0].y, posterior, 'head scale cannot displace the pelvis / spine root');
  near(extended[6].y, baseY + reachHunch[6].y + 0.12 * H, 'spine tip receives the full head-scale reach plus hunch');
  const intermediate = extended[3].y - layout.nodes[3].y - reachHunch[3].y;
  near(intermediate, 0.06 * H, 'middle spine bone carries half the stretched space, not a huge neck bone');
  const shoulderRig = { splineNodes: fakeBones(), neckLocal: { x: neckX, y: neckY },
    spineBase: { x: baseX, y: baseY }, spinePosteriorY: posterior, shoulderLocalY: baseY - .05 * H }; // Real hand-shoulder Y may be lower than the near-skull spine endpoint.
  spine.applyNeckReach(shoulderRig, .12 * H, H, .6);
  const shoulderProfile = shoulderRig.appliedSpineProfile;
  const projected = spine.deformAt(shoulderProfile, shoulderRig.shoulderLocalY, {});
  near(shoulderProfile.orbitOffset.y, projected.y, 'held weapons project from the authored shoulder, never from the skull-high spine endpoint');
  assert.ok(Math.abs(shoulderProfile.orbitOffset.y - shoulderProfile.curve[6].y) > 1e-6
      && shoulderProfile.orbitOffset.z < shoulderProfile.curve[6].z,
    'shoulder orbit follows its own position along the curved spine, not the skull endpoint');

  spine.applyNeckReach(reachRig, 0.12 * H, H, 0.6);
  near(chain(reachRig.splineNodes)[6].y, extended[6].y, 'repeated Head slider updates never accumulate spine reach');
  spine.applyNeckReach(reachRig, -100 * H, H, 0);
  assert.ok(chain(reachRig.splineNodes)[6].y > posterior, 'extreme negative height cannot invert the spine below its own pelvis');
  assert.ok(reachRig.neckReachAppliedY > -100 * H, 'impossible compression is clamped and exposed diagnostically');
  spine.applyNeckReach(reachRig, -100 * H, H, 1);
  assert.ok(chain(reachRig.splineNodes)[6].y > posterior, 'combined maximal hunch + negative head height cannot cross the pelvis');
  spine.applyNeckReach(reachRig, 0, H, 0);
  near(chain(reachRig.splineNodes)[6].y, baseY, 'reset restores the authored seven-node rest chain');

  // Point deformation: anchors keep their 2D coordinates and ride the same curve at their own height.
  const bound = spine.profileFor(1, 0.3);
  spine.applyToRig({ splineNodes: fakeBones(), neckLocal: { x: neckX, y: neckY }, spineBase: { x: baseX, y: baseY }, spinePosteriorY: posterior }, bound, H);
  const head = spine.deformAt(bound, neckY + 0.3 * H, {});
  near(head.y, bound.curve[6].y, 'the head region rides the neck node (y)');
  near(head.z, bound.curve[6].z, 'and (z)');
  near(head.x, bound.curve[6].x, 'and (x)');
  const hips = spine.deformAt(bound, posterior - 0.1, {});
  assert.deepEqual([hips.x, hips.y, hips.z], [0, 0, 0], 'below the posterior nothing moves');
  const shoulders = spine.deformAt(bound, neckY - 0.08 * H, {});
  assert.ok(shoulders.y < 0 && shoulders.z > 0 && shoulders.x > 0, 'the shoulders are carried down, forward and sideways, off the local root');
  assert.ok(Math.abs(shoulders.y) <= Math.abs(head.y) + 1e-9, 'by no more than the neck');
  const none = spine.deformAt(spine.profileFor(0), neckY, {});
  assert.deepEqual([none.x, none.y, none.z], [0, 0, 0], 'an upright profile deforms nothing');
  near(bound.orbitOffset.y, shoulders.y, 'the orbit centre moves precisely with the shoulders (y)');
  near(bound.orbitOffset.z, shoulders.z, 'and (z)');
  near(bound.orbitOffset.x, shoulders.x, 'and (x)');
  assert.equal(spine.orbitOffsetWorld(upright, 1, 1), null, 'no hunch, no orbit offset');
  const worldOffset = spine.orbitOffsetWorld(bound, 2, 3);
  near(worldOffset.x, bound.orbitOffset.x * 2, 'the world orbit offset follows the width scale (x)');
  near(worldOffset.y, bound.orbitOffset.y * 3, 'the height scale (y)');
  near(worldOffset.z, bound.orbitOffset.z * 2, 'and depth tracks width (z)');

  // Sources: an explicit spine wins; otherwise the NPC database's appearance.aging.hunch (what 4 shipped elders author).
  near(spine.hunchFor({ spine: { hunch: 0.4 }, profile: { aging: { hunch: 0.9 } } }), 0.4, 'explicit spine wins over aging');
  near(spine.hunchFor({ spine: 0.25 }), 0.25, 'a bare number is accepted');
  near(spine.hunchFor({ profile: { aging: { hunch: 0.3 } } }), 0.3, 'NPC profile aging.hunch');
  near(spine.hunchFor({ npcRecord: { appearance: { aging: { hunch: 0.13 } } } }), 0.13, 'NPC record aging.hunch');
  assert.equal(spine.hunchFor({}), 0);
  assert.equal(spine.hunchFor(null), 0);
  const npcDb = JSON.parse(read('docs/config/npcs/hobunji-starter-npc-database.json'));
  const aged = [];
  (function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (node.aging && Number(node.aging.hunch) > 0) aged.push(node.aging.hunch);
    for (const value of Object.values(node)) walk(value);
  })(npcDb);
  assert.ok(aged.length >= 4, 'the NPC database authors hunch for its elders');
  for (const hunch of aged) assert.ok(spine.profileFor(spine.hunchFor({ npcRecord: { appearance: { aging: { hunch } } } })).shoulderDrop > 0, 'every authored NPC hunch lowers the shoulders');

  // bind/fromRoot: the avatar root carries the profile for the layers that read it live.
  const root = { userData: {}, parent: null };
  const child = { userData: {}, parent: root };
  assert.ok(spine.bind(root, { spine: { hunch: 0.6 } }).hunch > 0);
  near(spine.fromRoot(child).hunch, 0.6, 'children find the root spine');
  spine.bind(root, {});
  assert.equal(spine.fromRoot(child), null, 'rebinding upright clears it');
  const elongated = { userData: { neckRig: { neckReachAppliedY: .1, appliedSpineProfile: { hunch: 0, orbitOffset: { x: 0, y: .05, z: 0 } } } }, parent: null };
  spine.bind(elongated, {}); // Age=0 must not erase the shoulder projection of an already-scaled, extended spine.
  assert.strictEqual(spine.fromRoot(elongated), elongated.userData.neckRig.appliedSpineProfile,
    'an upright character with head-scaled spine still exposes its live shoulder reach to held equipment');

  // Orbit centre: transformPosePoint moves the whole orbit by orbitOffset (in the pose frame, turned by its facing); untransform is its exact inverse.
  const pose = window.HobunjiSpeciesPoseScale;
  const options = extra => ({ cx: 0.1, cz: -0.2, floorY: 0, baseY: 0.4, speciesId: 'mao-ao', gender: 'male', modelHeight: 0.9, rigScaleY: 1.2, armLength: 99, poseOrbitScale: { x: 0.8, y: 0.9, z: 0.7 }, ...extra });
  const raw = { x: 0.6, y: 0.7, z: -0.5 };
  const upright1 = pose.transformPosePoint({ ...raw }, options());
  const offset = { x: 0.03, y: -0.15, z: 0.12 };
  const moved = pose.transformPosePoint({ ...raw }, options({ orbitOffset: offset }));
  near(moved.y - upright1.y, offset.y, 'the orbit sits exactly orbitOffset.y lower');
  near(moved.x - upright1.x, offset.x, 'and sideways by orbitOffset.x');
  near(moved.z - upright1.z, offset.z, 'and forward by orbitOffset.z');
  const back = pose.untransformPosePoint({ ...moved }, options({ orbitOffset: offset }));
  for (const axis of ['x', 'y', 'z']) near(back[axis], raw[axis], `untransform round-trips ${axis}`);
  const turned = pose.transformPosePoint({ ...raw }, options({ orbitOffset: { x: 0, y: 0, z: 1 }, yawRad: Math.PI / 2 }));
  const turnedUpright = pose.transformPosePoint({ ...raw }, options({ yawRad: Math.PI / 2 }));
  near(turned.x - turnedUpright.x, 1, 'forward follows the pose frame: a quarter turn points it along world X');
  near(turned.z - turnedUpright.z, 0, 'and not along Z');
  const backTurned = pose.untransformPosePoint({ ...turned }, options({ orbitOffset: { x: 0, y: 0, z: 1 }, yawRad: Math.PI / 2 }));
  for (const axis of ['x', 'y', 'z']) near(backTurned[axis], raw[axis], `turned untransform round-trips ${axis}`);
  const ignored = pose.transformPosePoint({ ...raw }, options({ orbitOffset: { x: NaN, y: 1, z: 1 } }));
  near(ignored.y, upright1.y, 'a malformed offset is ignored');

  // Loadout rules: the shipped config hunches skeletons and Maskbound; the schema validates the value.
  const rulesWindow = {};
  vm.runInNewContext(read('docs/js/combat/enemy-loadout-rules.js'), {
    window: rulesWindow,
    document: { currentScript: { src: 'https://game.test/docs/js/combat/enemy-loadout-rules.js' }, baseURI: 'https://game.test/docs/' },
    URL,
    fetch: async () => ({ ok: true, json: async () => JSON.parse(read('docs/config/combat/enemy-loadouts.json')) }),
    console,
  });
  const rules = rulesWindow.EnemyLoadoutRules;
  await rules.ready;
  for (const kind of ['mao-ao-skeleton', 'harlyao-skeleton', 'maskbound:sentinel', 'maskbound:bulwark', 'maskbound:reacher']) {
    const authored = rules.spineFor(kind);
    assert.ok(authored && authored.hunch > 0 && authored.hunch <= 1, `${kind} is hunched in the shipped loadouts`);
  }
  assert.equal(rules.spineFor('bandit:captain'), null, 'unconfigured kinds stay upright');
  assert.equal(rules.spineFor('ghost-marcher'), null);
  const doc = hunch => ({ schema: 'hobunji_enemy_loadouts.v1', rules: { 'mao-ao-skeleton': { spine: hunch } } });
  assert.doesNotThrow(() => rules.validate(doc({ hunch: 0.5 })));
  assert.throws(() => rules.validate(doc({ hunch: 1.5 })), /spine\.hunch/);
  assert.throws(() => rules.validate(doc({ hunch: -0.1 })), /spine\.hunch/);
  assert.throws(() => rules.validate(doc({ hunch: '0.5' })), /spine\.hunch/);
  assert.throws(() => rules.validate(doc({ lean: 0.5 })), /unknown field/);
  assert.doesNotThrow(() => rules.validate(doc({ hunch: 0.5, sway: -0.5 })), 'a sway rolls the curl sideways');
  assert.throws(() => rules.validate(doc({ hunch: 0.5, sway: 1.5 })), /spine\.sway/);
  assert.doesNotThrow(() => rules.validate(doc({ hunch: 0.5, kyphosis: 0.8 })), 'kyphosis is an authorable setting');
  assert.throws(() => rules.validate(doc({ hunch: 0.5, kyphosis: 1.2 })), /spine\.kyphosis/);
  assert.throws(() => rules.validate(doc({ hunch: 0.5, kyphosis: -0.1 })), /spine\.kyphosis/);
  assert.throws(() => rules.validate(doc([0.5])), /spine/);

  rules.set({ schema: 'hobunji_enemy_loadouts.v1', rules: { 'mao-ao-skeleton': { spine: { hunch: 0.6, kyphosis: 0.9, sway: -0.2 } }, 'harlyao-skeleton': { spine: { hunch: 0.6 } } } });
  const authoredSpine = rules.spineFor('mao-ao-skeleton');
  assert.deepEqual([authoredSpine.hunch, authoredSpine.kyphosis, authoredSpine.sway], [0.6, 0.9, -0.2], 'the loadout accessor carries hunch, kyphosis and sway');
  assert.equal(rules.spineFor('harlyao-skeleton').kyphosis, undefined, 'an unauthored kyphosis stays unset, so the default applies');

  console.log('character spine OK');
})().catch(error => { console.error(error); process.exit(1); });
