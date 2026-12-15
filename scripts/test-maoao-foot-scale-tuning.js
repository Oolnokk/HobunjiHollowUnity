'use strict';
// Exact uploaded Mao'ao foot size parity; do NOT propagate the later Mao'ao male 0.8x foot shift to every species.
const fs=require('fs'); // Reads the current shipped legacy main-silhouette configuration.
const vm=require('vm'); // Loads the real startup module without WebGL.
const assert=require('assert'); // Rejects reintroduced scaling edits.

const source=fs.readFileSync('docs/config/character-rig-scale-defaults.js','utf8'); // Snapshot pinned to main-silhouette commit 4cfb39c.
const footScale={default:1,'engh-sho':{male:1.275,female:1.325},'mao-ao':{male:1.05,female:1.025}};
const windowObject={SCRATCHBONES_CONFIG:{game:{assets:{pngPlaneAvatar:{proceduralFeet:{footScale}}}}}};
windowObject.window=windowObject;
vm.runInContext(source,vm.createContext(windowObject),{filename:'character-rig-scale-defaults.js'});
const defaults=windowObject.HobunjiCharacterRigScaleDefaults;
assert.strictEqual(footScale['mao-ao'].male,1.375749375,'Mao-ao male foot is 10% larger than previous default');
assert.strictEqual(footScale['mao-ao'].female,1.293152025,'Mao-ao female foot is 10% larger than previous default');
assert.strictEqual(footScale['engh-sho'].male,1.275,'unrelated male feet cannot inherit later Mao-ao changes');
assert.strictEqual(footScale['engh-sho'].female,1.325,'unrelated female feet cannot inherit later Mao-ao changes');
assert.deepStrictEqual(JSON.parse(JSON.stringify(defaults.maoaoFootScale)),{male:1.375749375,female:1.293152025});
assert.strictEqual(defaults.maoaoRelativeShift,undefined,'gender-wide Mao-ao adjustment has been removed');
assert.strictEqual(defaults.uploadedScaleRestoreValues['mao-ao::male'].footScale,1.375749375,
  'explicit saved-rig restoration uses the same enlarged foot value');
assert.strictEqual(defaults.uploadedScaleRestoreValues['mao-ao::male'].handScale,1.153009);
assert.strictEqual(defaults.uploadedScaleRestoreValues['mao-ao::female'].handScale,1.00925);
assert.strictEqual(defaults.migrateLegacyLimbScalar('mao-ao','male','hand',1.04819),1.153009);
assert.strictEqual(defaults.migrateLegacyLimbScalar('mao-ao','female','foot',1.17559275),1.293152025);
assert.strictEqual(defaults.migrateLegacyLimbScalar('mao-ao','female','foot',1.4),1.4,'custom size is preserved');
console.log('PASS Mao-ao hands and feet 10% larger, unrelated species unchanged');
