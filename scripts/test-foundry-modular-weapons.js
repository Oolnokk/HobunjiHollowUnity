'use strict';
const assert = require('node:assert/strict'); // Behavioral regression checks.
const fs = require('node:fs'); // Loads the shipped modules.
const vm = require('node:vm'); // Minimal browser runtime without rendering dependencies.
const window = { location: { pathname: '/index.html' }, RuntimeFrameScheduler: { register() {} } }; // Grip scheduler is isolated from a real game loop.
const context = vm.createContext({ window, console, document: { getElementById: () => null }, performance: { now: () => 0 } }); // Shared browser namespace.
function load(path) { vm.runInContext(fs.readFileSync(path, 'utf8'), context, { filename: path }); }
function plain(value) { return JSON.parse(JSON.stringify(value)); }
load('docs/config/modular-weapons.js');
load('docs/js/modular-weapons.js');
load('docs/js/town-mine.js');
load('docs/js/metal-reinforcement.js'); // Load the same shared pricing policy as the real smith before the foundry.
load('docs/js/foundry-shop.js');
load('docs/js/hand-tool-grips.js');
const api = window.ModularWeapons, mine = window.TownMine; // Public feature APIs under test.
assert.equal(api.getConfig().heads.kylie.dmgType, 'blunt', 'historic modular Kylie weapons retain blunt damage');
assert.equal(api.getConfig().heads.kylie.craftDisabled, true, 'Kylie is retired as a forgeable head');
assert.equal(api.getConfig().shafts.kylie.editorOnly, false, 'Kylie remains a forgeable shaft');
const torchShaft = api.getConfig().shafts.hachutuTorchStaff; // Entire live staff is a forgeable shaft, not a separate attachable head.
const blowgunShaft = api.getConfig().shafts.bshuakauitl; // Approved donor controls mount types, heads, exclusions and fitting.
assert.equal(torchShaft.sourceShape, 'hachutuTorchStaff');
assert.equal(torchShaft.fireAssembly, 'hachutuTorchStaff', 'both live flames belong to the complete modular shaft');
assert.equal(torchShaft.sprite, 'assets/toolsprites/hachutu_torch-staff_compact.png'); // Dedicated art with half-length, slightly thinner branch clusters (the non-modular Torch-Staff keeps the original sprite).
assert.equal(torchShaft.duplicateFrom, 'bshuakauitl');
// The Torch-Staff haft is a deliberately lengthened copy of its donor: art and every mount stretch vertically about the sprite centre.
const torchStretch = torchShaft.shaftArtTransform.scaleY; // Authored haft length multiplier.
assert(torchShaft.shaftArtTransform.enabled === true && torchStretch > 1, 'Torch-Staff haft is lengthened');
// Torch-Staff mounts keep the donor's types, x positions and arrow vectors (stretched with the haft) but are laid out
// symmetrically about the sprite centre, just inside its shortened branch clusters.
const stretchY = y => 602 + torchStretch * (y - 602);
const near = (a, b, msg) => assert(Math.abs(a - b) < 1e-6, msg + ` (${a} vs ${b})`);
blowgunShaft.mounts.forEach((m, i) => {
  const t = torchShaft.mounts[i];
  assert.equal(t.type, m.type, 'Torch-Staff retains donor mount types');
  near(t.start.x, m.start.x, 'Torch-Staff retains donor mount x');
  near(t.end.x - t.start.x, m.end.x - m.start.x, 'Torch-Staff retains donor arrow x');
  near(t.end.y - t.start.y, torchStretch * (m.end.y - m.start.y), 'Torch-Staff retains donor arrow lengths, stretched with the haft');
});
const tm = type => torchShaft.mounts.filter(m => m.type === type);
for (const type of ['eye', 'tang']) near(tm(type)[0].start.y + tm(type)[1].start.y, 1204, `${type} mounts mirror about the sprite centre`);
const stretchedBottomEyeStart = torchShaft.mounts[0].start.y; // Donor index 0 is the lower eye.
assert.notStrictEqual(torchShaft.mounts, blowgunShaft.mounts, 'duplicate mounts remain independent of their donor');
assert.deepEqual(Object.keys(torchShaft.overrides).sort(), Object.keys(blowgunShaft.overrides).sort(),
  'all B\'shuakauitl pair fitting/exclusion rules are preserved');
const originalCompatible = Object.keys(api.getConfig().heads).filter(key => !api.isDisallowed('bshuakauitl', key)); // One truth set, including retired-head restrictions.
const staffCompatible = Object.keys(api.getConfig().heads).filter(key => !api.isDisallowed('hachutuTorchStaff', key));
assert.deepEqual(staffCompatible, originalCompatible, 'Torch-Staff mirrors every donor B\'shuakauitl head choice');
assert.equal(api.isDisallowed('hachutuTorchStaff', 'pick-shovel-pick'), false, 'Torch-Staff copies the donor pick-shovel-pick pairing');
const copyDraft = plain(api.getConfig()); // Rig-only transform moves sleeve/tang points and attached head geometry while leaving shaft sprite and fire fixed.
copyDraft.shafts.hachutuTorchStaff.attachmentRigTransform = { scaleX: 1.5, scaleY: 0.75, x: 25, y: -40 };
api.replace(copyDraft);
const shiftedMounts = api.shaftMounts(api.getConfig().shafts.hachutuTorchStaff);
const originalMount = blowgunShaft.mounts[0];
assert(Math.abs(shiftedMounts[0].start.x - ((originalMount.start.x - 225) * 1.5 + 250)) < 1e-6);
assert(Math.abs(shiftedMounts[0].start.y - ((stretchedBottomEyeStart - 602) * 0.75 + 562)) < 1e-6); // Donor mount, first stretched with the Torch-Staff haft.
assert.equal(api.matchingMounts(api.getConfig().shafts.hachutuTorchStaff, api.getConfig().heads.warhammer).length, 2,
  'both sleeve mounts remain usable after shaft duplication transform');
const extraCopy = plain(api.getConfig());
extraCopy.shafts.hachutuTorchStaffCopy = { ...plain(extraCopy.shafts.hachutuTorchStaff),
  label: 'Independent Live Fire Copy', duplicateFrom: 'hachutuTorchStaff' };
api.replace(extraCopy);
assert.equal(api.getConfig().shafts.hachutuTorchStaffCopy.fireAssembly, 'hachutuTorchStaff',
  'new editor-created shaft copies retain attached flame assemblies');
assert.equal(api.getConfig().shafts.hachutuTorchStaffCopy.attachmentRigTransform.scaleX, 1.5);
api.replace(plain(window.MODULAR_WEAPON_CONFIG)); // Other baseline tests below must retain their committed source geometry.
const staleKylieDraft = JSON.parse(JSON.stringify(api.getConfig())); // Simulates a player-authored attachment draft saved before Kylies became blunt.
staleKylieDraft.heads.kylie.dmgType = 'sharp';
staleKylieDraft.heads.kylie.craftDisabled = false; // Old authoring data must not override shipped retirement metadata.
api.replace(staleKylieDraft);
assert.equal(api.getConfig().heads.kylie.dmgType, 'blunt', 'imported older attachment drafts cannot silently restore sharp Kylie damage');
assert.equal(api.getConfig().heads.kylie.craftDisabled, true, 'imported drafts cannot re-enable the Kylie head');
assert.equal(api.isDisallowed('warhammer', 'kylie'), true, 'retired Kylie head combinations are disallowed');
assert.equal(api.isDisallowed('kylie', 'dagger'), false, 'Kylie shaft retains compatible heads');
const modularEditorHtml = fs.readFileSync('docs/tools/modular-weapon-editor/index.html', 'utf8'); // Checks that the standalone editor loads the same committed Kylie catalog as gameplay.
const gameplayHtml = fs.readFileSync('docs/index.html', 'utf8');
const modularEditorConfigVersion = modularEditorHtml.match(/\.\.\/\.\.\/config\/modular-weapons\.js\?v=([^"']+)/)?.[1]; // Referenced only in this runtime/editor version parity assertion.
const gameplayConfigVersion = gameplayHtml.match(/config\/modular-weapons\.js\?v=([^"']+)/)?.[1]; // The game page's current modular config cache token.
assert(modularEditorConfigVersion && modularEditorConfigVersion === gameplayConfigVersion, 'standalone Modular Weapon Editor and gameplay load the same Kylie head config version');
const defs = {}, shapes = { dagger: { animStyle: 'thrust', weaponIdleClass: 'light' }, bshuakauitl: { animStyle: 'sweep', weaponIdleClass: 'light' } }; // Donor behavior must remain independent of head type.
const metals = { nativeCopper: { label: 'Copper', hex: '#B87333' } }; // Single tier is enough to exercise deterministic registration.
api.registerDefinitions(defs, shapes, metals, ['nativeCopper']);
const retiredHeadKey = api.itemKey('warhammer', 'kylie', 'nativeCopper'); // Existing saved weapons with Kylie heads retain definitions.
const kylieShaftKey = api.itemKey('kylie', 'dagger', 'nativeCopper'); // Kylie shafts still use their donor grip and attack identity.
assert.equal(defs[retiredHeadKey].dmgType, 'blunt', 'retired Kylie-head gear retains its gameplay definition');
assert.equal(defs[kylieShaftKey].shapeKey, 'kylie', 'Kylie shaft assembly retains its donor identity');
const kylieParts = api.unlockedParts(['kylie', 'dagger'], { tools: {} }, defs); // Verifies Foundry choice construction with both source shapes unlocked.
assert(!kylieParts.heads.includes('kylie'), 'Kylie does not appear in the forgeable head choices');
assert(kylieParts.shafts.includes('kylie'), 'Kylie remains a forgeable shaft');
const key = api.itemKey('dagger', 'warhammer', 'nativeCopper'); // Blunt head on a dual-wield donor.
assert.equal(defs[key].dmgType, 'blunt');
assert.equal(defs[key].animStyle, 'thrust');
assert.equal(defs[key].shapeKey, 'dagger');
assert.deepEqual(plain(defs[key].slots), ['weapon']);
assert.equal(api.decode('modular:missing:dagger:nativeCopper'), null);
assert.equal(window.HobunjiHandToolGrips.toolKeyFor(key), 'dagger');
assert.equal(window.HobunjiHandToolGrips.weaponHandModeForTool(key), 'dual');
assert.equal(window.HobunjiHandToolGrips.toolScaleForTool(key), window.HobunjiHandToolGrips.toolScaleForTool('dagger'));
assert.deepEqual(plain(window.HobunjiHandToolGrips.authoredPrimaryGripForTool(key)), plain(window.HobunjiHandToolGrips.authoredPrimaryGripForTool('dagger')));
const heavyKey = api.itemKey('bshuakauitl', 'dagger', 'nativeCopper'); // Two-end source retains both sockets and its own two-hand grip.
assert.equal(window.HobunjiHandToolGrips.weaponHandModeForTool(heavyKey), 'two-hand');
assert.equal(api.getConfig().shafts.bshuakauitl.mounts.length, 4, 'Both eye locations have perpendicular companion tangs.');
assert(api.getConfig().shafts.bshuakauitl.mounts[1].end.y > api.getConfig().shafts.bshuakauitl.mounts[1].start.y, 'Opposed legacy socket becomes a reversed arrow.');
for (const shaft of ['dagger']) for (const head of ['hatchet', 'war-cleaver', 'warhammer', 'work-hammer']) assert.equal(api.isDisallowed(shaft, head), true);
assert.equal(api.isDisallowed('bshuakauitl', 'warhammer'), false);
for (const [shaftKey, shaft] of Object.entries(api.getConfig().shafts)) {
  for (const [headKey, head] of Object.entries(api.getConfig().heads)) {
    if (shaft.sourceShape === head.sourceShape) assert.equal(api.isDisallowed(shaftKey, headKey), true, `${shaftKey}/${headKey} must not duplicate its original weapon`);
  }
}
for (const head of ['hatchet', 'warhammer', 'work-hammer']) {
  assert.equal(api.isDisallowed('fishing-spear', head), true, 'Blade haft needs a matching eye for weighted heads.');
  assert.equal(api.settings('fishing-spear', head).animation, 'sweep', 'Older pair animation survives even when newly incompatible.');
}
assert.equal(api.isDisallowed('fishing-spear', 'war-cleaver'), false, 'A tang on the haft accepts another blade.');
// These blade pairs were reauthored with fitted bridges after being excluded, so they are forgeable on both double-ended staffs.
for (const head of ['dagger', 'harlyao-broadsword', 'harlyao-longsword', 'plains-blade']) for (const shaft of ['bshuakauitl', 'hachutuTorchStaff']) assert.equal(api.isDisallowed(shaft, head), false, `${shaft}/${head} has an authored fit and must be forgeable`);
assert.equal(api.isDisallowed('bshuakauitl', 'dagger-sword'), false, 'Its authored tang mounts accept the dagger-sword (dressed by recipe boxes).');
assert.equal(api.settings('fishing-spear', 'dagger').animation, 'thrust');
const spearHammer = api.itemKey('fishing-spear', 'warhammer', 'nativeCopper'); // A sweeping head exception retains the spear's two-hand grip authority.
assert.equal(defs[spearHammer].animStyle, 'sweep');
assert.equal(defs[spearHammer].comboStyle, 'sweep');
assert.equal(window.HobunjiHandToolGrips.toolKeyFor(spearHammer), 'fishingspear');
assert.equal(api.isDisallowed('missing', 'dagger'), true);
assert.equal(api.getConfig().shafts['dagger-sword'].mounts.length, 1);
assert.equal(api.getConfig().shafts['dagger-sword'].crop, undefined);
assert.equal(api.settings('warhammer', 'harlyao-longsword').scaleX, 1, 'New authored fit removes the redundant old head-width correction');
assert.equal(api.settings('warhammer', 'harlyao-longsword').y, 15, 'Hammer haft uses the newly authored axial placement');
assert.equal(api.settings('dagger', 'warhammer').y, 45, 'Keep original haft correction for each head pairing');
const broadShaft = api.getConfig().shafts['harlyao-broadsword']; // Baseline Harlyao sword shaft used for the default longsword proportion.
const longShaft = api.getConfig().shafts['harlyao-longsword']; // Explicit per-head overrides may intentionally diverge from this default relation.
assert.deepEqual(plain(broadShaft.mounts), [
  { type: 'tang', start: { x: 193.5, y: 662 }, end: { x: 193.5, y: 597 } },
], 'Broadsword retains its original independently authored tang');
assert.deepEqual(plain(longShaft.mounts), [
  { type: 'tang', start: { x: 200.5, y: 655 }, end: { x: 200.5, y: 575 } },
], 'Longsword retains its separately imported tang instead of inheriting broadsword geometry');
assert.equal(api.settings('harlyao-longsword', 'dagger').scaleX, 0.63); // Thinned toward a rapier (0.9 x 0.7).
assert.equal(api.settings('harlyao-longsword', 'dagger').scaleY, 1.1);
assert.equal(longShaft.defaults, undefined, 'No global shaft correction settings remain.');
const draft = plain(api.getConfig()); // Sparse overrides, including explicit false/zero, must remain distinct from inheritance.
draft.shafts.dagger.overrides.warhammer = { scaleX: 1.2, scaleY: .8, flipX: false, flipY: false, x: 0, y: 10, rotation: 0, animation: 'thrust', disallow: true };
api.replace(draft);
assert.deepEqual(plain(api.settings('dagger', 'warhammer')), { scaleX: 1.2, scaleY: .8, flipX: false, flipY: false, x: 0, y: 10, rotation: 0, animation: 'thrust', layerOrder: 'head-over-haft', disallow: true });
draft.shafts.dagger.overrides.warhammer.scaleX = 1.7;
api.replace(draft);
assert.equal(api.settings('dagger', 'warhammer').scaleX, 1.7);
assert.equal(api.settings('dagger', 'warhammer').flipX, false);
assert.throws(() => api.replace({ schema: 'bad' }));
const missingInventory = {}; // Missing stacks must reject a purchase without NaN or free upgrades.
let saves = 0; // Records successful durable transactions only.
mine.init({ inventory: missingInventory, woodItemKeys: ['pineLog', 'shadewoodLog'], save: () => saves++ });
assert.equal(mine.buildImprovement('foundry').ok, false);
assert.equal(mine.getTownValue(), 0);
assert.deepEqual(missingInventory, {});
const inventory = { gold: 3000, stone: 300, shadewoodLog: 150, bar_tinBronze: 40, bar_nativeCopper: 20 }; // Tests a missing first wood species.
mine.init({ inventory, woodItemKeys: ['pineLog', 'shadewoodLog'], save: () => saves++ });
mine.restore({ townValue: 2 });
assert.equal(mine.buildImprovement('foundry').ok, true);
assert.equal(mine.getTownValue(), 5);
assert.equal(mine.salePriceMultiplier(), 1.15);
assert.equal(inventory.pineLog, 0);
assert.equal(inventory.shadewoodLog, 50);
assert.equal(inventory.gold, 1000);
const afterUpgrade = plain(inventory); // Duplicate activation must not charge or award value again.
assert.equal(mine.buildImprovement('foundry').ok, false);
assert.deepEqual(inventory, afterUpgrade);
const saved = plain(mine.serialize()); // Restore must keep the +3 exactly once, without baking it into mine-earned value.
mine.restore(saved); mine.restore(saved);
assert.equal(mine.getTownValue(), 5);
mine.restore({ townValue: 2 });
assert.equal(mine.hasImprovement('foundry'), false);
assert.equal(mine.getTownValue(), 2);
mine.restore(saved);
const gear = { tools: {} }, unlocked = ['dagger']; // Live unlock authority may expand without reinitializing foundry.
window.FoundryShop.init({ inventory, TOOL_ITEM_DEFS: defs, UNLOCKED_TOOL_SHAPES: unlocked, VERDIGRIS_METAL_KEYS: ['nativeCopper'], METAL_DEFS: { nativeCopper: { tier: 1, label: 'Native Copper' } }, getGearInventory: () => gear,
  metalBarItemKey: metal => `bar_${metal}`, clampInventoryStack() {}, saveGearInventory() {}, setToolReinforcement(itemKey, rank) { assert.equal(rank, 0); }, buildInventoryGrid() {}, buildEquipmentSlots() {}, saveMemberWorldData: () => saves++ });
assert.equal(window.FoundryShop.craft('dagger', 'warhammer', 'nativeCopper').ok, false);
unlocked.push('warhammer', 'bshuakauitl', 'kylie');
assert.equal(window.FoundryShop.craft('warhammer', 'kylie', 'nativeCopper').ok, false, 'direct crafting cannot bypass the retired Kylie head');
assert.equal(window.FoundryShop.craft('bshuakauitl', 'bshuakauitl', 'nativeCopper').ok, false); // Its own matching head stays excluded.
const blockedInventory = plain(inventory); // A direct call with both parts unlocked still must enforce the pair policy.
assert.equal(window.FoundryShop.craft('dagger', 'warhammer', 'nativeCopper').ok, false);
assert.deepEqual(inventory, blockedInventory);
const enabled = plain(api.getConfig()); // Explicit false survives sanitization and grants an author-approved exception.
enabled.shafts.dagger.overrides.warhammer.disallow = false;
enabled.shafts.dagger.mounts.push({ type: 'eye', start: { x: 211, y: 617 }, end: { x: 211, y: 537 } }); // Adds the missing sleeve for a weighted head.
api.replace(enabled);
assert.equal(api.isDisallowed('dagger', 'warhammer'), false);
assert.equal(api.getConfig().shafts.dagger.overrides.warhammer.disallow, false);
assert.equal(api.getConfig().craftCost.gold, 1000, 'shipped labor fee survives imported attachment drafts');
inventory.gold = 999;
const shortOfLabor = plain(inventory); // Exactly one ganang short must leave materials and gear intact.
assert.equal(window.FoundryShop.craft('dagger', 'warhammer', 'nativeCopper').ok, false);
assert.deepEqual(inventory, shortOfLabor);
inventory.gold = 1000;
assert.equal(window.FoundryShop.craft('dagger', 'warhammer', 'nativeCopper').ok, true);
assert.equal(gear.tools[key], true);
assert.equal(inventory.gold, 0, 'modular weapon consumes exactly 1,000 ganang');
assert.equal(inventory.bar_nativeCopper, 15);
assert.equal(inventory.shadewoodLog, 45);
const afterCraft = plain(inventory); // A stale purchase button cannot consume twice.
assert.equal(window.FoundryShop.craft('dagger', 'warhammer', 'nativeCopper').ok, false);
assert.deepEqual(inventory, afterCraft);
assert.equal(window.FoundryShop.craft('missing', 'dagger', 'nativeCopper').ok, false);
inventory.gold = NaN;
assert.equal(window.FoundryShop.craft('warhammer', 'dagger', 'nativeCopper').ok, false);
const relicParts = api.unlockedParts(['dagger'], { harlyaoRelics: { relic: { shape: 'longsword' } } }, defs); // Relic unlocks join the same part catalog.
assert(relicParts.heads.includes('harlyao-longsword'));
assert(relicParts.shafts.includes('harlyao-longsword'));
const oldWorld = plain(mine.serialize()); // Switching worlds cannot leak a foundry bonus.
mine.restore(null); assert.equal(mine.getTownValue(), 0); assert.equal(mine.hasImprovement('foundry'), false);
mine.restore(oldWorld); assert.equal(mine.getTownValue(), 5);
assert.equal(saves, 2);
const legacy = plain(api.getConfig()); // Legacy exports cannot restore the crop/second socket or silently erase new restrictions.
legacy.shafts['dagger-sword'].mounts.push({ type: 'eye', start: { x: 193, y: 880 }, end: { x: 193, y: 800 } });
legacy.shafts['dagger-sword'].crop = { x: 0, y: 640, width: 450, height: 248 };
delete legacy.shafts.dagger.overrides.warhammer.disallow;
api.replace(legacy);
assert.equal(api.isDisallowed('dagger', 'warhammer'), true);
assert.equal(api.getConfig().shafts['dagger-sword'].mounts.length, 2);
assert.equal(api.getConfig().shafts['dagger-sword'].crop, undefined);
const motion = plain(api.getConfig()); // Both animation choices can be authored at shaft and individual-head levels.
motion.shafts['fishing-spear'].overrides.warhammer.animation = 'thrust';
api.replace(motion); api.registerDefinitions(defs, shapes, metals, ['nativeCopper']);
assert.equal(defs[spearHammer].animStyle, 'thrust'); assert.equal(defs[spearHammer].comboStyle, 'thrust');
delete motion.shafts['fishing-spear'].overrides.warhammer.animation;
// There is no global attack animation; the selected combination's missing override inherits the neutral sweep.
api.replace(motion); api.registerDefinitions(defs, shapes, metals, ['nativeCopper']);
assert.equal(api.getConfig().shafts['fishing-spear'].overrides.warhammer.animation, undefined);
assert.equal(defs[spearHammer].animStyle, 'sweep');
motion.shafts['fishing-spear'].overrides.warhammer.animation = 'invalid';
api.replace(motion); assert.equal(api.settings('fishing-spear', 'warhammer').animation, 'sweep');
const olderMotion = plain(api.getConfig()); // Older exports still receive the authored safe spear sweep exceptions.
// Older saved per-pair records also remain independent of any shaft-global default.
api.replace(olderMotion);
assert.equal(api.settings('fishing-spear', 'dagger').animation, 'thrust');
assert.equal(api.settings('fishing-spear', 'warhammer').animation, 'sweep');
const angledMotion = plain(api.getConfig()); // Emulate a saved pair override that selects thrust for a sideways-mounted thrusting blade.
for (const shaft of ['fishing-mace', 'bshuakauitl', 'hachutuTorchStaff'])
  angledMotion.shafts[shaft].overrides.dagger = { ...angledMotion.shafts[shaft].overrides.dagger, animation: 'thrust' };
angledMotion.shafts['fishing-mace'].overrides.warhammer = { ...angledMotion.shafts['fishing-mace'].overrides.warhammer, animation: 'thrust' };
api.replace(angledMotion); api.registerDefinitions(defs, shapes, metals, ['nativeCopper']);
for (const shaft of ['fishing-mace', 'bshuakauitl', 'hachutuTorchStaff']) {
  const assembled = api.itemKey(shaft, 'dagger', 'nativeCopper'); // The dagger is normally thrusting, but its blade points sideways from this sweeping haft.
  assert.equal(api.isDisallowed(shaft, 'dagger'), false, 'Side-mounted blade test must be a forgeable pair');
  assert.equal(api.settings(shaft, 'dagger').animation, 'thrust', 'Authoring data remains untouched by the effective attack choice');
  assert.equal(defs[assembled].animStyle, 'sweep', shaft + ' must sweep with a sideways tang');
  assert.equal(defs[assembled].comboStyle, 'sweep', shaft + ' must select the matching sweeping combo');
}
assert.equal(defs[api.itemKey('fishing-mace', 'warhammer', 'nativeCopper')].animStyle, 'thrust',
  'Weighted heads on an eye mount do not inherit the sideways-tang restriction');
assert.equal(defs[api.itemKey('fishing-spear', 'dagger', 'nativeCopper')].animStyle, 'thrust',
  'Straight tangs retain their authored thrust, even on normally sweeping hafts');
const straightened = plain(angledMotion); // Changing the effective tang direction must change the resulting animation.
const maceTang = straightened.shafts['fishing-mace'].mounts.find(mount => mount.type === 'tang'); // Only this head attachment is straightened.
maceTang.end = { x: maceTang.start.x, y: maceTang.start.y - 40 };
api.replace(straightened); api.registerDefinitions(defs, shapes, metals, ['nativeCopper']);
assert.equal(defs[api.itemKey('fishing-mace', 'dagger', 'nativeCopper')].animStyle, 'thrust',
  'Straightening an angled tang restores its explicit thrust animation');
const thrustHaft = plain(angledMotion); // Thrusting donors are intentionally exempt from the sweeping-haft policy.
const daggerTang = thrustHaft.shafts.dagger.mounts.find(mount => mount.type === 'tang'); // Rotate this test-only dagger attachment sideways.
daggerTang.end = { x: daggerTang.start.x + 40, y: daggerTang.start.y };
api.replace(thrustHaft); api.registerDefinitions(defs, shapes, metals, ['nativeCopper']);
assert.equal(defs[api.itemKey('dagger', 'dagger-sword', 'nativeCopper')].animStyle, 'thrust',
  'A naturally thrusting haft remains thrusting even if its tang turns sideways');
api.replace(olderMotion); api.registerDefinitions(defs, shapes, metals, ['nativeCopper']); // Restore the real catalog for the remaining Foundry transaction.
const spearInventory = { gold: 1100, pineLog: 20, bar_nativeCopper: 10 }, spearGear = { tools: {} }; // The allowed spear/hammer path must actually craft, not merely appear unlocked.
const spearWithEye = plain(api.getConfig()); // Give this thrusting haft an additional sleeve for hammer heads.
spearWithEye.shafts['fishing-spear'].mounts.push({ type: 'eye', start: { x: 199, y: 834 }, end: { x: 199, y: 754 } });
api.replace(spearWithEye);
window.FoundryShop.init({ inventory: spearInventory, TOOL_ITEM_DEFS: defs, UNLOCKED_TOOL_SHAPES: ['fishingspear', 'warhammer'], VERDIGRIS_METAL_KEYS: ['nativeCopper'], METAL_DEFS: { nativeCopper: { tier: 1, label: 'Native Copper' } }, getGearInventory: () => spearGear,
  metalBarItemKey: metal => `bar_${metal}`, clampInventoryStack() {}, saveGearInventory() {}, setToolReinforcement(itemKey, rank) { assert.equal(rank, 0); }, buildInventoryGrid() {}, buildEquipmentSlots() {}, saveMemberWorldData() {} });
assert.equal(window.FoundryShop.craft('fishing-spear', 'warhammer', 'nativeCopper').ok, true);
assert.equal(spearGear.tools[spearHammer], true); assert.equal(spearInventory.gold, 100);
console.log('Foundry/modular weapons: transactions, unlocks, save/restore, damage, donor grips/scales and override inheritance passed.');
