#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const html = fs.readFileSync('docs/tools/animation-author/index.html', 'utf8'); // Standalone shoulder-grip workflow regression.

assert.doesNotMatch(html, /ShoulderGripCarrierPreview_|maaShoulderCarrierNpcV1553|buildShoulderCarrierV1553|AnimationAuthorRigCarrierPreview/, 'no temporary NPC builder, selector or carrier placement');
assert.doesNotMatch(html, /animation-author-rig-carrier-preview\.js|shoulder-pet-attachment-runtime\.js/, 'standalone authoring does not load carrier-only dependencies');
assert.doesNotMatch(html, /__shoulderGripPriorSizeV1553/, 'grip selection never forces a size or restores a different one');
assert.match(html, /data-maa-rig-preview-size="\$\{sizeClass\}"/, 'manual creature size controls remain');
assert.match(html, /data-maa-rig-kind="\$\{kind\}" data-maa-rig-axis="\$\{axis\}"/, 'direct numeric coordinate controls remain');
assert.match(html, /setAnimationGizmoMode\(button\.dataset\.maaRigGizmo\)/, 'move and rotate gizmos remain');
assert.match(html, /rigWorldAxesV1553\.quaternion\.identity\(\)/, 'world-space guide remains aligned');
assert.match(html, /controls\.setSpace\('world'\)/, 'world-space transform controls remain');
assert.match(html, /shoulderPetCarrierV1521\(actor\) \|\| standaloneShoulderGripEditing\(actor\)/, 'fixed standalone preview and real attached-pet mode both retain stable orientation');
assert.match(html, /select\.value = actor\.shoulderGripPoseChoiceV1549 === 'perched' \? 'perched' : 'source'/, 'original art is the default');

const begin = html.indexOf('function standaloneShoulderGripEditing(');
const end = html.indexOf('\nfunction syncRigWorldAxesV1553()', begin);
assert(begin >= 0 && end > begin);
const creature = {source:{type:'creature'},anchor:'shoulderGrip',creatureSizeClass:'medium'};
const npc = {source:{type:'npc'},anchor:'shoulderGrip'};
const editor = {mode:'rig',actors:[creature,npc]};
const selected = () => creature;
const anchor = actor => actor?.anchor;
const editing = new Function('animationAuthor','selectedAnimationActor','selectedRigAnchorName',html.slice(begin,end)+'\nreturn standaloneShoulderGripEditing;')(editor,selected,anchor);
assert.equal(editing(),true);
assert.equal(editing(npc),false);
assert.equal(editing(null),false);
creature.anchor='saddle';assert.equal(editing(),false);
creature.anchor='shoulderGrip';editor.mode='multi';assert.equal(editing(),false);
editor.mode='rig';assert.equal(editing(),true);assert.equal(creature.creatureSizeClass,'medium');

const poseBegin=html.indexOf('function syncShoulderGripPosePreviewV1549()');
const poseEnd=html.indexOf('\nconst baseRenderAttachmentRigInspectorV1549',poseBegin);
assert(poseBegin>=0 && poseEnd>poseBegin);
const poses=[];let scales=0;
creature.shoulderGripPosePreviewControllerV1549={setPose(pose){poses.push(pose);},syncPlaneScale(){scales++;}};
const sync=new Function('animationAuthor','selectedAnimationActor','selectedRigAnchorName',html.slice(poseBegin,poseEnd)+'\nreturn syncShoulderGripPosePreviewV1549;')(editor,selected,anchor);
sync();assert.equal(poses.at(-1),'source');assert.equal(scales,0);
creature.shoulderGripPoseChoiceV1549='perched';sync();assert.equal(poses.at(-1),'perched');assert.equal(scales,1);
creature.anchor='saddle';sync();assert.equal(poses.at(-1),'source');
creature.anchor='shoulderGrip';editor.mode='multi';sync();assert.equal(poses.at(-1),'source');
assert.equal(creature.creatureSizeClass,'medium','optional visual pose does not change selected size');
const diagnosticBegin=html.indexOf('function refreshShoulderGripPoseStatusV1549(');
const diagnosticEnd=html.indexOf('\nfunction shoulderGripPosePreviewForActorV1549(',diagnosticBegin);
assert(diagnosticBegin>=0 && diagnosticEnd>diagnosticBegin);
const label={}; // Simulates the newly rebuilt mobile status element.
const refresh=new Function('$',html.slice(diagnosticBegin,diagnosticEnd)+'\nreturn refreshShoulderGripPoseStatusV1549;')(()=>label);
refresh({requestedPose:'source',loading:true,error:'old'});
assert.match(label.textContent,/original, undeformed/,'source remains ready even when a previous perched build is pending');
refresh({requestedPose:'perched',loading:true,shoulderFrame:'idle + run1 split'});
assert.match(label.textContent,/Building authored/);
refresh({requestedPose:'perched',hasPose:true,shoulderFrame:'idle + run1 split'});
assert.match(label.textContent,/Rendered: idle \+ run1 split/);
refresh({requestedPose:'perched',error:'missing'});
assert.match(label.textContent,/unavailable: missing/);
assert.match(html,/refreshShoulderGripPoseStatusV1549\(controller\.status\(\)\)/,'redrawing the inspector must refresh the label without another pose change');
console.log('Animation Author standalone shoulder grip regression passed');
