#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');

const attachmentSource = fs.readFileSync('docs/js/shoulder-pet-attachment-runtime.js', 'utf8'); // Guards the production pin now owned by the feature module.
const planeSource = fs.readFileSync('docs/js/png-plane-avatar.js', 'utf8'); // Guards the exact render-time world-yaw compensation.
assert.match(attachmentSource,
  /function _applyShoulderPetFinalTransform\(c, finalTransform\)[\s\S]*?compositor\.setSolvedQuaternion\(group, localQuaternion\)/,
  'shoulder-pet full-transform helper publishes the face-relative root quaternion through the compositor');
assert.match(attachmentSource,
  /const setCanonicalPlaneRotation = \(plane, y\) => \{[\s\S]*?compositor\.setSolvedEuler\(plane, 0, y, 0\)[\s\S]*?setCanonicalPlaneRotation\(c\.avatarRef\.frontPlane, Math\.PI \/ 2\);[\s\S]{0,120}setCanonicalPlaneRotation\(c\.avatarRef\.backPlane, -Math\.PI \/ 2\);/,
  'final-transform attachment restores the canonical mirrored plane rotations');
assert.match(planeSource,
  /const worldYaw = owner\.pngRot \+ faceYaw;[\s\S]{0,800}parentWorld\.invert\(\)\.multiply\(desiredWorld\)/,
  'render-time shoulder-pet planes preserve their explicit camera-relative world yaw');
assert.match(planeSource,
  /plane\.matrix\.compose\(plane\.position, localWorldCompensated, plane\.scale\)/,
  'render-time billboard compensation preserves the authored plane scale');

console.log('Shoulder-pet billboard-yaw regression checks passed.');
