// Young bodies (window.PortraitYoungBody): babies and toddlers of every species wear a Kenkari torso and painted arms in
// their own species' colours: the female Kenkari's, except that male Kenkari, male Mashtzarr and the males of species
// descended from either wear the male Kenkari's. Older children and adults keep their species' body.
//
// portrait-utils.js asks bodyFor() which fighter supplies body art and torso/overwear/pauldron variants, and draws
// all of it through transformFor(). The head, hair, headwear, procedural hands, feet and pants are untouched.
//
// OFFSETS: per species and gender, in the 200x200 portrait's pixels. `x`/`y` move the body (+x right as seen from the
// front, +y down); `sx`/`sy` scale it about the middle of its chest (PIVOT), so scale and position can be tuned apart.
// Species without an entry (Kenkari and those already drawn with its torso) use it as painted.
(function (global) {
  'use strict';
  if (global.PortraitYoungBody) return;
  const BODY_SPECIES = 'kenkari';
  const MALE_BODY_FAMILIES = Object.freeze(['kenkari', 'mashtzarr']);
  const STAGES = Object.freeze(['baby', 'toddler']);
  const CENTER_X = 100;
  const PIVOT = Object.freeze({ x: 100, y: 145 });
  const IDENTITY = Object.freeze({ x: 0, y: 0, sx: 1, sy: 1 });
  const OFFSETS = {
    'mao-ao': { male: { x: -10, y: 16, sx: 1.3, sy: 1.1 }, female: { x: -6, y: 20, sx: 1.15, sy: 1 } },
    'engh-sho': { male: { x: -12, y: 14, sx: 1.4, sy: 1.1 }, female: { x: -6, y: 18, sx: 1.25, sy: 1 } },
    'harlyao': { male: { x: -12, y: 16, sx: 1.4, sy: 1.1 }, female: { x: -6, y: 20, sx: 1.25, sy: 1 } },
    'tletingan': { male: { x: -10, y: -4, sx: 1.3, sy: 1 }, female: { x: -6, y: -2, sx: 1.12, sy: 0.9 } },
    'mashtzarr': { male: { x: 0, y: 0, sx: 1.25, sy: 1.45 }, female: { x: 4, y: 3, sx: 1.3, sy: 1.2 } },
    'mammakhbuur': { male: { x: 0, y: 12, sx: 1.25, sy: 1.05 }, female: { x: 4, y: 8, sx: 1.3, sy: 1 } },
  };

  const key = value => String(value || '').trim().toLowerCase().replace(/[_\s]+/g, '-');
  const finite = (value, fallback) => (value != null && Number.isFinite(Number(value)) ? Number(value) : fallback);

  // The species, then its parentSpecies ancestors. A species without its own entry below shares its nearest ancestor's fit.
  const lineage = speciesId => [speciesId, ...(global.getPortraitSpeciesParents?.(speciesId) || [])].map(key);
  const fitted = speciesId => OFFSETS[lineage(speciesId).find(id => OFFSETS[id])];
  const bodyGender = fighter => (fighter.gender === 'male' && lineage(fighter.speciesId).some(id => MALE_BODY_FAMILIES.includes(id)) ? 'male' : 'female');

  // Flags (or, once the child has grown, unflags) a profile from its NPC record.
  function mark(profile, record) {
    if (!profile || !record) return profile;
    const young = STAGES.includes(record.childGrowthStage) && global.PNGPlaneAvatar?.isChildAvatar?.({ npcRecord: record }) === true;
    if (young) profile.portraitYoungBody = true; else delete profile.portraitYoungBody;
    return profile;
  }

  // Fighter whose body art `profile` wears. Helper renders of a one-off fighter (the leg spacing torso scan) keep theirs.
  function bodyFor(profile, fighter, fighters) {
    if (!profile?.portraitYoungBody || !fighter || !fighters?.includes(fighter)) return fighter;
    const gender = bodyGender(fighter);
    return fighters.find(other => key(other?.speciesId) === BODY_SPECIES && other.gender === gender) || fighter;
  }

  function offsetFor(speciesId, gender) {
    const entry = fitted(speciesId)?.[gender];
    return entry ? { x: finite(entry.x, 0), y: finite(entry.y, 0), sx: finite(entry.sx, 1), sy: finite(entry.sy, 1) } : { ...IDENTITY };
  }

  // Canvas transform for body art, or null when it is drawn as painted. Rear art is drawn mirrored, so x mirrors too.
  function transformFor(profile, fighter, body, behind = false) {
    if (!body || body === fighter) return null;
    const { x, y, sx, sy } = offsetFor(fighter.speciesId, fighter.gender);
    if (!x && !y && sx === 1 && sy === 1) return null;
    const side = behind ? -1 : 1, pivotX = CENTER_X + side * (PIVOT.x - CENTER_X);
    return { a: sx, d: sy, e: pivotX * (1 - sx) + side * x, f: PIVOT.y * (1 - sy) + y };
  }

  // Live tuning from the console (a subspecies tuned here gets its own entry); the next portrait render uses it.
  function setOffset(speciesId, gender, values) {
    const next = { ...offsetFor(speciesId, gender), ...values }, id = key(speciesId);
    (OFFSETS[id] ||= { ...fitted(speciesId) })[gender] = next;
    return offsetFor(speciesId, gender);
  }

  global.PortraitYoungBody = Object.freeze({ mark, bodyFor, transformFor, offsetFor, setOffset, PIVOT });
})(typeof window === 'undefined' ? globalThis : window);
