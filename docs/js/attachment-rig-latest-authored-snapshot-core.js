// Latest user-authored attachment-rig snapshot from the 2026-09-04 Animation Author export.
// The export currently serializes derived character posterior positions and creature
// ground offsets as zero placeholders. Those zero families are deliberately NOT
// treated as authored data here.
(() => {
  'use strict';

  const SNAPSHOT_VERSION = 'hobunji-rig-user-export-2026-09-04T02:12:48.704Z';
  const OVERRIDES = {"tletingan::male":{"posteriorRule":{"heightPercentOffset":8.937643126516525,"heightPercentFromFloor":28.437643126516516,"defaultRuleVersion":5},"anchors":{"shoulderPerch":{"x":-0.2448354156580218,"y":0.38762174012713624,"z":0},"leftHandShoulder":{"x":0.22446044985888036,"y":0.3793571379113177,"z":0},"rightHandShoulder":{"x":-0.2448354156580218,"y":0.38762174012713624,"z":0}},"anatomy":{"portraitVerticalPlacementRatio":0.69,"portraitScale":0.85,"handScale":0.95,"footScale":0.95,"armLengthHeightPercentOffset":6,"version":1},"shoulderPerchRule":{"portraitVerticalPlacementRatio":0.69,"portraitModelHeight":0.85}},"engh-sho::male":{"posteriorRule":{"heightPercentOffset":-22.925114784416632,"heightPercentFromFloor":37.574885215583386,"defaultRuleVersion":5},"anchors":{"shoulderPerch":{"x":-0.28930388062923146,"y":0.7000103424366998,"z":0},"leftHandShoulder":{"x":0.2446796266991158,"y":0.6838406837818225,"z":0},"rightHandShoulder":{"x":-0.28930388062923146,"y":0.7000103424366998,"z":0}},"anatomy":{"portraitVerticalPlacementRatio":1.1,"portraitScale":0.95,"handScale":1.45,"footScale":1.25,"armLengthHeightPercentOffset":0,"version":1},"shoulderPerchRule":{"portraitVerticalPlacementRatio":1.1,"portraitModelHeight":0.95}},"mao-ao::male":{"posteriorRule":{"heightPercentOffset":-12.906132973935925,"heightPercentFromFloor":47.59386702606408,"defaultRuleVersion":4},"anchors":{"shoulderPerch":{"x":-0.22929652083051758,"y":0.6455541403639915,"z":0},"leftHandShoulder":{"x":0.18901455966160707,"y":0.6441947637751073,"z":0},"rightHandShoulder":{"x":-0.22929652083051758,"y":0.6455541403639915,"z":0}},"anatomy":{"portraitVerticalPlacementRatio":1.1,"portraitScale":0.8,"handScale":1.2,"footScale":1.05,"armLengthHeightPercentOffset":5,"version":1},"shoulderPerchRule":{"portraitVerticalPlacementRatio":1.1}},"mao-ao::female":{"posteriorRule":{"heightPercentOffset":-6.86685977205737,"heightPercentFromFloor":48.63314022794264,"defaultRuleVersion":5},"anchors":{"shoulderPerch":{"x":-0.23898599170593354,"y":0.646996571654354,"z":0},"leftHandShoulder":{"x":0.15802543281954162,"y":0.6123901450249363,"z":0},"rightHandShoulder":{"x":-0.23898599170593354,"y":0.646996571654354,"z":0}},"anatomy":{"portraitVerticalPlacementRatio":1.05,"portraitScale":0.8,"handScale":1.15,"footScale":1.025,"armLengthHeightPercentOffset":5,"version":1},"shoulderPerchRule":{"portraitVerticalPlacementRatio":1.05,"portraitModelHeight":1}},"kenkari::male":{"posteriorRule":{"heightPercentOffset":8.13373809954061,"heightPercentFromFloor":13.133738099540613,"defaultRuleVersion":5},"anchors":{"shoulderPerch":{"x":-0.18055321970300925,"y":0.2806045705813891,"z":0},"leftHandShoulder":{"x":0.17819817802695415,"y":0.27810760526210354,"z":0},"rightHandShoulder":{"x":-0.18055321970300925,"y":0.2806045705813891,"z":0}},"anatomy":{"portraitVerticalPlacementRatio":0.51,"portraitScale":0.75,"handScale":1,"footScale":1,"armLengthHeightPercentOffset":0,"version":1},"shoulderPerchRule":{"portraitVerticalPlacementRatio":0.51,"portraitModelHeight":0.75}},"kenkari::female":{"posteriorRule":{"heightPercentOffset":16.99675435046502,"heightPercentFromFloor":18.49675435046502,"defaultRuleVersion":5},"anchors":{"shoulderPerch":{"x":-0.152092307435453,"y":0.21357246118307222,"z":0},"leftHandShoulder":{"x":0.16936315183698947,"y":0.21736535606615187,"z":0},"rightHandShoulder":{"x":-0.152092307435453,"y":0.21357246118307222,"z":0}},"anatomy":{"portraitVerticalPlacementRatio":0.51,"portraitScale":0.75,"handScale":0.93,"footScale":1,"armLengthHeightPercentOffset":2.5,"version":1},"shoulderPerchRule":{"portraitVerticalPlacementRatio":0.51,"portraitModelHeight":0.75}},"tletingan::female":{"posteriorRule":{"heightPercentOffset":-0.8735593215106686,"heightPercentFromFloor":21.62644067848934,"defaultRuleVersion":5},"anchors":{"shoulderPerch":{"x":-0.19326419458235525,"y":0.38220450093854685,"z":0},"leftHandShoulder":{"x":0.19339659287777322,"y":0.38426858848533485,"z":0},"rightHandShoulder":{"x":-0.19326419458235525,"y":0.38220450093854685,"z":0}},"anatomy":{"portraitVerticalPlacementRatio":0.62,"portraitScale":0.85,"handScale":0.925,"footScale":1.025,"armLengthHeightPercentOffset":5,"version":1},"shoulderPerchRule":{"portraitVerticalPlacementRatio":0.62,"portraitModelHeight":0.85}},"mashtzarr::male":{"posteriorRule":{"heightPercentOffset":2.6880202107561746,"heightPercentFromFloor":28.18802021075617,"defaultRuleVersion":5},"anchors":{"shoulderPerch":{"x":-0.38790571007816155,"y":0.5709160879627874,"z":0},"leftHandShoulder":{"x":0.3574141798122501,"y":0.5621839806716179,"z":0},"rightHandShoulder":{"x":-0.38790571007816155,"y":0.5709160879627874,"z":0}},"anatomy":{"portraitVerticalPlacementRatio":0.75,"portraitScale":1.18,"handScale":1,"footScale":1.175,"armLengthHeightPercentOffset":4,"version":1},"shoulderPerchRule":{"portraitVerticalPlacementRatio":0.75,"portraitModelHeight":1}},"mashtzarr::female":{"posteriorRule":{"heightPercentOffset":5.393267764969498,"heightPercentFromFloor":28.893267764969494,"defaultRuleVersion":5},"anchors":{"shoulderPerch":{"x":-0.23738814386776136,"y":0.5741088067402718,"z":0},"leftHandShoulder":{"x":0.2980599709989775,"y":0.5776632143882874,"z":0},"rightHandShoulder":{"x":-0.23738814386776136,"y":0.5741088067402718,"z":0}},"anatomy":{"portraitVerticalPlacementRatio":0.73,"portraitScale":1.18,"handScale":0.95,"footScale":1,"armLengthHeightPercentOffset":0,"version":1},"shoulderPerchRule":{"portraitVerticalPlacementRatio":0.73,"portraitModelHeight":1}},"engh-sho::female":{"posteriorRule":{"heightPercentOffset":-5.570190604064765,"heightPercentFromFloor":40.92980939593523,"defaultRuleVersion":5},"anchors":{"shoulderPerch":{"x":-0.24108869039640451,"y":0.6495198023830328,"z":0},"leftHandShoulder":{"x":0.18369683796485248,"y":0.6467456179064074,"z":0},"rightHandShoulder":{"x":-0.24108869039640451,"y":0.6495198023830328,"z":0}},"anatomy":{"portraitVerticalPlacementRatio":0.96,"portraitScale":0.95,"handScale":1.3,"footScale":1.17,"armLengthHeightPercentOffset":2,"version":1},"shoulderPerchRule":{"portraitVerticalPlacementRatio":0.96,"portraitModelHeight":0.95}}};
  const ALIASES = Object.freeze({ 'rakakoan::male': 'kenkari::male', 'rakakoan::female': 'kenkari::female', 'ghoul::male': 'mao-ao::male', 'ghoul::female': 'mao-ao::female' });
  const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
  const finite = value => Number.isFinite(Number(value));
  const zeroPosition = value => ['x', 'y', 'z'].every(axis => finite(value?.[axis]) && Math.abs(Number(value[axis])) <= 1e-12);
  const hasNonZeroOffsets = offsets => offsets && Object.values(offsets).some(value => finite(value) && Math.abs(Number(value)) > 1e-12);

  function applyOne(target, authored) {
    if (!target || !authored) return;
    target.posteriorRule ||= {};
    Object.assign(target.posteriorRule, clone(authored.posteriorRule));
    target.anchors ||= {};
    for (const name of ['shoulderPerch', 'leftHandShoulder', 'rightHandShoulder']) {
      target.anchors[name] ||= { position: { x: 0, y: 0, z: 0 }, rotationDeg: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } };
      target.anchors[name].position = clone(authored.anchors[name]);
    }
    target.anatomy = { ...(target.anatomy || {}), ...clone(authored.anatomy) };
    target.shoulderPerchRule = { ...(target.shoulderPerchRule || {}), ...clone(authored.shoulderPerchRule), recalculateOnPreview: false, authoredFixed: true };
    target.handShoulderRule = { source: 'user-export-2026-09-04', coordinateSpace: 'character-visual-local', version: 1 };
  }

  // Posteriors set in Animation Author Rig Coordinates, from rig export (33) of 2026-12-14.
  // Applied after alias copies so Rakakoan, Mammakhbuur and Porakaneki males keep their own hips;
  // Ghoul, Rakakoan female and Mammakhbuur female still follow their donors.
  const POSTERIOR_FLOORS = Object.freeze({
    'tletingan::male': Object.freeze({ heightPercentFromFloor: 24.483922595826204, heightPercentOffset: 4.983922595826209 }),
    'tletingan::female': Object.freeze({ heightPercentFromFloor: 19.800035939128456, heightPercentOffset: -2.6999640608715554 }),
    'engh-sho::male': Object.freeze({ heightPercentFromFloor: 46.63090147688252, heightPercentOffset: -14.369098523117483 }),
    'engh-sho::female': Object.freeze({ heightPercentFromFloor: 36.219659660287704, heightPercentOffset: -10.280340339712296 }),
    'mao-ao::male': Object.freeze({ heightPercentFromFloor: 46.967881507237216, heightPercentOffset: -13.532118492762796 }),
    'mao-ao::female': Object.freeze({ heightPercentFromFloor: 43.82401154663065, heightPercentOffset: -11.67598845336935 }),
    'kenkari::male': Object.freeze({ heightPercentFromFloor: 14.819032480108909, heightPercentOffset: 9.819032480108906 }),
    'kenkari::female': Object.freeze({ heightPercentFromFloor: 14.437052413725599, heightPercentOffset: 12.937052413725599 }),
    'mashtzarr::male': Object.freeze({ heightPercentFromFloor: 22.200672646623858, heightPercentOffset: -3.2993273533761416 }),
    'mashtzarr::female': Object.freeze({ heightPercentFromFloor: 22.206946140114066, heightPercentOffset: -5.793053859885938 }),
    'rakakoan::male': Object.freeze({ heightPercentFromFloor: 16.050668026336034, heightPercentOffset: 14.550668026336034 }),
    'mammakhbuur::male': Object.freeze({ heightPercentFromFloor: 26.541856567556053, heightPercentOffset: 1.0418565675560543 }),
    'porakaneki::male': Object.freeze({ heightPercentFromFloor: 15.75646301266633, heightPercentOffset: 11.756463012666327 }),
  });
  // The rig master starts transform aliases (Mammakhbuur) as the donor's own object;
  // writing alias data before the species runtime clones it would overwrite the donor.
  function sharesDonor(library, key, target) {
    const [species, gender] = key.split('::');
    const donorKey = `${window.hobunjiTransformSpeciesId?.(species) || species}::${gender}`;
    return donorKey !== key && library.characters[donorKey] === target;
  }
  function applyPosteriorFloors(library) {
    for (const [key, floor] of Object.entries(POSTERIOR_FLOORS)) {
      const target = library.characters[key];
      if (!target || appliedTargets.has(target)) continue;
      if (sharesDonor(library, key, target)) continue; // Still the donor's shared object; its species runtime clones it later.
      target.posteriorRule = { ...(target.posteriorRule || {}), ...floor, posteriorSource: 'rig-export-33-2026-12-14' };
      delete target.posteriorRule.portraitBinding; // Derived from the old floor; rebuilt from the new rule on demand.
      if (target.anchors?.posterior) delete target.anchors.posterior.portraitBinding;
    }
  }

  // Arm (hand-shoulder) anchors re-authored by hand on 2026-12-14: each pick is a
  // 200px portrait pixel on the torso edge at shoulder height (image-left is the
  // avatar's left), converted with x = (100 - px) * 0.9 * portraitScale / 200 and
  // y = (200 * (placement + 0.5) - py) * 0.9 * portraitScale / 200. Several old
  // right-side anchors sat outside the body, which floated the arms.
  const ARM_ANCHORS = Object.freeze({
    'engh-sho::female': Object.freeze({ left: [0.1881, 0.6669, 0], right: [-0.14535, 0.6669, 0], pixels: '56,136 / 134,136' }),
    'engh-sho::male': Object.freeze({ left: [0.2394, 0.7011, 0], right: [-0.14535, 0.7011, 0], pixels: '44,156 / 134,156' }),
    'omgurku::male': Object.freeze({ left: [0.2736, 0.77805, 0], right: [-0.14535, 0.77805, 0], pixels: '36,138 / 134,138' }),
    'kenkari::female': Object.freeze({ left: [0.12825, 0.216, 0], right: [-0.14175, 0.216, 0], pixels: '62,138 / 142,138' }),
    'kenkari::male': Object.freeze({ left: [0.16875, 0.27, 0], right: [-0.158625, 0.27, 0], pixels: '50,122 / 147,122' }),
    'tletingan::female': Object.freeze({ left: [0.19125, 0.34425, 0], right: [-0.1377, 0.34425, 0], pixels: '50,134 / 136,134' }),
    'nuhongan::female': Object.freeze({ left: [0.19125, 0.34425, 0], right: [-0.1377, 0.34425, 0], pixels: '50,134 / 136,134' }),
    'longoran::female': Object.freeze({ left: [0.19125, 0.34425, 0], right: [-0.1377, 0.34425, 0], pixels: '50,134 / 136,134' }),
    'tletingan::male': Object.freeze({ left: [0.2142, 0.37485, 0], right: [-0.156825, 0.3825, 0], pixels: '44,140 / 141,138' }),
    'nuhongan::male': Object.freeze({ left: [0.2142, 0.37485, 0], right: [-0.156825, 0.3825, 0], pixels: '44,140 / 141,138' }),
    'longoran::male': Object.freeze({ left: [0.2142, 0.37485, 0], right: [-0.156825, 0.3825, 0], pixels: '44,140 / 141,138' }),
    'mao-ao::female': Object.freeze({ left: [0.1584, 0.6408, 0], right: [-0.108, 0.6408, 0], pixels: '56,132 / 130,132' }),
    'mao-ao::male': Object.freeze({ left: [0.1944, 0.6408, 0], right: [-0.1008, 0.6408, 0], pixels: '46,142 / 128,142' }),
    'mashtzarr::female': Object.freeze({ left: [0.27612, 0.57348, 0], right: [-0.2655, 0.57348, 0], pixels: '48,138 / 150,138' }),
    'mammakhbuur::female': Object.freeze({ left: [0.27612, 0.57348, 0], right: [-0.2655, 0.57348, 0], pixels: '48,138 / 150,138' }),
    'mashtzarr::male': Object.freeze({ left: [0.35046, 0.56286, 0], right: [-0.30798, 0.57348, 0], pixels: '34,144 / 158,142' }),
    'mammakhbuur::male': Object.freeze({ left: [0.35046, 0.56286, 0], right: [-0.30798, 0.57348, 0], pixels: '34,144 / 158,142' }),
    'porakaneki::male': Object.freeze({ left: [0.189, 0.26325, 0], right: [-0.162, 0.26325, 0], pixels: '44,124 / 148,124' }),
    'rakakoan::male': Object.freeze({ left: [0.16875, 0.27, 0], right: [-0.158625, 0.27, 0], pixels: '50,122 / 147,122' }),
    'rakakoan::female': Object.freeze({ left: [0.12825, 0.216, 0], right: [-0.14175, 0.216, 0], pixels: '62,138 / 142,138' }),
    'ghoul::male': Object.freeze({ left: [0.1944, 0.6408, 0], right: [-0.1008, 0.6408, 0], pixels: '46,142 / 128,142' }),
    'ghoul::female': Object.freeze({ left: [0.1584, 0.6408, 0], right: [-0.108, 0.6408, 0], pixels: '56,132 / 130,132' }),
  });
  function applyArmAnchors(library) {
    for (const [key, anchors] of Object.entries(ARM_ANCHORS)) {
      const target = library.characters[key];
      if (!target || appliedTargets.has(target) || sharesDonor(library, key, target)) continue;
      target.anchors ||= {};
      for (const [name, position] of [['leftHandShoulder', anchors.left], ['rightHandShoulder', anchors.right]]) {
        target.anchors[name] ||= { rotationDeg: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } };
        target.anchors[name].position = { x: position[0], y: position[1], z: position[2] };
        delete target.anchors[name].portraitBinding; // Bound to the old position; rebuilt on demand.
      }
      target.handShoulderRule = { ...(target.handShoulderRule || {}), source: 'hand-authored-portrait-pixels-2026-12-14' };
    }
  }

  function applyToLibrary(library) {
    if (!library?.characters) return false;
    for (const [key, authored] of Object.entries(OVERRIDES)) {
      if (library.characters[key] && !appliedTargets.has(library.characters[key])) {
        applyOne(library.characters[key], authored);
      }
    }
    for (const [alias, source] of Object.entries(ALIASES)) {
      if (library.characters[alias] && library.characters[source] && !appliedTargets.has(library.characters[alias])) {
        const keepSpecies = library.characters[alias].species;
        const keepGender = library.characters[alias].gender;
        library.characters[alias] = clone(library.characters[source]);
        if (keepSpecies) library.characters[alias].species = keepSpecies;
        if (keepGender) library.characters[alias].gender = keepGender;
      }
    }
    // Include later-installed species and skeletons, not just the ten historical snapshot entries.
    for (const [key, authored] of Object.entries(window.HobunjiCharacterRigScaleDefaults?.uploadedScaleRestoreValues || {})) {
      const target = library.characters[key];
      if (!target || appliedTargets.has(target) || sharesDonor(library, key, target)) continue;
      target.anatomy ||= {};
      target.anatomy.handScale = authored.handScale;
      target.anatomy.footScale = authored.footScale;
    }
    // Aliases copy the canonical limbs after the canonical values are installed.
    for (const [alias, source] of Object.entries(ALIASES)) {
      const target = library.characters[alias], original = library.characters[source];
      if (!target || !original || appliedTargets.has(target)) continue;
      target.anatomy.handScale = original.anatomy.handScale;
      target.anatomy.footScale = original.anatomy.footScale;
    }
    applyPosteriorFloors(library);
    applyArmAnchors(library);
    return true;
  }

  function posteriorReferenceHeight(profile, runtimeProfile) {
    const bindingHeight = Number(runtimeProfile?.anchors?.posterior?.portraitBinding?.referenceModelHeight
      ?? profile?.anchors?.posterior?.portraitBinding?.referenceModelHeight
      ?? runtimeProfile?.posteriorRule?.portraitBinding?.referenceModelHeight
      ?? profile?.posteriorRule?.portraitBinding?.referenceModelHeight);
    if (bindingHeight > 0) return bindingHeight;
    const explicit = Number(profile?.shoulderPerchRule?.portraitModelHeight);
    if (explicit > 0) return explicit;
    const scale = Number(profile?.anatomy?.portraitScale);
    return scale > 0 ? 0.9 * scale : 0.9;
  }

  function repairPosteriorExport(profile, runtimeProfile) {
    const anchor = profile?.anchors?.posterior;
    if (!anchor?.position || !zeroPosition(anchor.position)) return;
    const live = runtimeProfile?.resolvedPosteriorPosition;
    if (finite(live?.y) && Math.abs(Number(live.y)) > 1e-12) {
      anchor.position = { x: Number(live.x) || 0, y: Number(live.y), z: Number(live.z) || 0 };
      anchor.exportDerivedFrom = 'live-resolved-posterior';
      return;
    }
    const binding = runtimeProfile?.anchors?.posterior?.portraitBinding
      ?? profile?.anchors?.posterior?.portraitBinding
      ?? runtimeProfile?.posteriorRule?.portraitBinding
      ?? profile?.posteriorRule?.portraitBinding;
    if (finite(binding?.referencePosition?.y) && Math.abs(Number(binding.referencePosition.y)) > 1e-12) {
      anchor.position = clone(binding.referencePosition);
      anchor.exportDerivedFrom = 'portrait-binding-reference-position';
      return;
    }
    const percent = Number(profile?.posteriorRule?.heightPercentFromFloor);
    const height = posteriorReferenceHeight(profile, runtimeProfile);
    if (Number.isFinite(percent) && height > 0) {
      anchor.position = { x: 0, y: height * percent / 100, z: 0 };
      anchor.exportDerivedFrom = 'posteriorRule.heightPercentFromFloor';
      anchor.exportReferenceModelHeight = height;
    }
  }

  function repairSerializedExport(data) {
    const profiles = data?.profiles || data;
    const runtime = window.HOBUNJI_ATTACHMENT_RIG_PROFILES || {};
    for (const [key, profile] of Object.entries(profiles?.characters || {})) {
      repairPosteriorExport(profile, runtime.characters?.[key]);
    }
    for (const [kind, profile] of Object.entries(profiles?.creatures || {})) {
      const offsets = profile?.groundOffsets;
      const allZero = offsets && Object.values(offsets).every(value => finite(value) && Math.abs(Number(value)) <= 1e-12);
      const source = runtime.creatures?.[kind]?.groundOffsets;
      if (allZero && hasNonZeroOffsets(source)) {
        profile.groundOffsets = clone(source);
        profile.groundOffsetsExportDerivedFrom = 'runtime-master-profile';
      }
    }
    data.exportGuard ||= {};
    data.exportGuard.latestAuthoredSnapshot = SNAPSHOT_VERSION;
    data.exportGuard.zeroDerivedPlaceholdersSuppressed = true;
    return data;
  }

  function installExportGuard() {
    const base = window.serializeAttachmentRigLibrary;
    if (typeof base !== 'function') return false;
    if (base.__hobunjiLatestAuthoredExportGuard) return true;
    const wrapped = function latestAuthoredSerializeAttachmentRigLibrary() {
      return repairSerializedExport(base.apply(this, arguments));
    };
    wrapped.__hobunjiLatestAuthoredExportGuard = true;
    window.serializeAttachmentRigLibrary = wrapped;
    return true;
  }

  function importIntoAnimationAuthor() {
    if (!/\/tools\/animation-author\/(?:index\.html)?$/.test(location.pathname)) return false;
    if (window.__hobunjiLatestAuthoredSnapshotImported) return true;
    const input = document.getElementById('maaImportInput');
    const profiles = window.HOBUNJI_ATTACHMENT_RIG_PROFILES;
    if (!input || !profiles || typeof File !== 'function') return false;
    const payload = {
      schema: 'hobunji.attachment-rig-profiles.v10',
      exportedAt: '2026-09-04T02:12:48.704Z',
      profiles: clone(profiles),
      importedFrom: SNAPSHOT_VERSION,
    };
    const file = new File([JSON.stringify(payload)], 'hobunji_attachment_rig_latest_authored.json', { type: 'application/json' });
    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
    } catch (_) {
      try { Object.defineProperty(input, 'files', { configurable: true, value: [file] }); } catch (_) { return false; }
    }
    window.__hobunjiLatestAuthoredSnapshotImported = true;
    input.dispatchEvent(new Event('change', { bubbles: false }));
    return true;
  }

  // The retry timer below calls apply() every 50 ms for up to 600 ticks (the
  // Animation Author import never completes in the game). Re-applying and
  // forcing a hand-rig resync each tick was a steady startup cost, so it only
  // happens when a profile entry this snapshot overrides is new or replaced.
  const appliedTargets = new WeakSet();
  const snapshotKeys = () => [...new Set([...Object.keys(OVERRIDES), ...Object.keys(ALIASES), ...Object.keys(POSTERIOR_FLOORS), ...Object.keys(ARM_ANCHORS), ...Object.keys(window.HobunjiCharacterRigScaleDefaults?.uploadedScaleRestoreValues || {})])]; // Newly installed auxiliary rigs are processed once.
  function libraryNeedsApply(library) {
    const characters = library?.characters;
    if (!characters) return false;
    for (const key of snapshotKeys()) {
      const target = characters[key];
      if (target && !appliedTargets.has(target)) return true;
    }
    return false;
  }
  function apply() {
    const library = window.HOBUNJI_ATTACHMENT_RIG_PROFILES;
    if (!libraryNeedsApply(library)) return !!library?.characters;
    const applied = applyToLibrary(library);
    for (const key of snapshotKeys()) if (library.characters[key]) appliedTargets.add(library.characters[key]);
    window.HOBUNJI_ATTACHMENT_RIG_PROFILE_STATUS ||= {};
    window.HOBUNJI_ATTACHMENT_RIG_PROFILE_STATUS.latestAuthoredSnapshot = {
      version: SNAPSHOT_VERSION,
      applied,
      zeroPosteriorPositionsIgnored: true,
      zeroCreatureGroundOffsetsIgnored: true,
      authoredLimbScaleVersion: window.HobunjiCharacterRigScaleDefaults?.version ?? null, // Mobile rig diagnostics identify the baked data revision.
    };
    window.applyHobunjiAttachmentRigProfileCorrections?.(); // Publish the same authored limb percentages to both runtime lookup tables once per snapshot replacement.
    window.ProceduralHandFrameDriver?.syncNow?.();
    return applied;
  }

  window.HOBUNJI_ATTACHMENT_RIG_LATEST_AUTHORED = Object.freeze({
    version: SNAPSHOT_VERSION,
    overrides: OVERRIDES,
    apply,
    repairSerializedExport,
  });

  apply();
  let attempts = 0;
  const timer = setInterval(() => {
    apply();
    const exportReady = installExportGuard();
    const importReady = importIntoAnimationAuthor();
    if ((exportReady && importReady) || ++attempts >= 600) clearInterval(timer);
  }, 50);
})();