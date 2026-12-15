// Explicit shoulder-follow hinge choices for the currently committed held-item actions.
// These are animation choices, not species/model choices. Standard Neutral permits both local
// hand hinges; all crossbow-type poses use Local X only. Other active motion endpoints keep only the palm-normal hinge. The runtime
// interpolates the boolean endpoints as 0..1 weights with the same pose timeline.
(function (global) {
  'use strict';

  const idle = () => ({ grip: true, palmNormal: true });
  const active = () => ({ grip: false, palmNormal: true });
  const bow = () => ({ grip: true, palmNormal: false }); // Local X only, shared by every endpoint of both bow actions.
  const standard = (neutral = idle, motion = active) => ({
    neutral: { shoulderAim: neutral() },
    windup: { shoulderAim: motion() },
    strike: { shoulderAim: motion() },
  });

  // Keep each action as its own entry even where values are intentionally equal;
  // future tuning can change one animation without silently changing the others.
  const profiles = {
    'melee:thrust': standard(),
    'melee:chop': standard(),
    'melee:sweep': standard(),
    'ranged:crossbow:load': standard(bow, bow),
    'ranged:crossbow:fire': standard(bow, bow),
    'ranged:scatterbow:load': standard(bow, bow),
    'ranged:scatterbow:fire': standard(bow, bow),
    'held:drink': standard(),
  };

  global.HOBUNJI_HAND_SHOULDER_POSE_PROFILES = Object.freeze(profiles);
  global.HobunjiHandShoulderPoseProfiles = Object.freeze({
    idle: Object.freeze(idle()),
    active: Object.freeze(active()),
    profiles: global.HOBUNJI_HAND_SHOULDER_POSE_PROFILES,
    forKey(key) { return profiles[String(key || '')] || null; },
  });
})(window);
