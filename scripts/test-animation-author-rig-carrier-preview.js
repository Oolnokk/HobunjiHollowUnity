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

const begin = html.indexOf('function standaloneShoulderGripEditing(');
const end = html.indexOf('\nfunction syncRigWorldAxesV1553()', begin);
assert(begin >= 0 && end > begin);
const creature = {source:{type:'creature'},anchor:'shoulderGrip',creatureSizeClass:'medium'};
const npc = {source:{type:'npc'},anchor:'shoulderGrip'};
const editor = {mode:'rig',actors:[creature,npc]};
let activeActor = creature; // Switch between carrier and pet selection.
const selected = () => activeActor;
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
const controller={setPose(pose){poses.push(pose);},syncPlaneScale(){scales++;},status(){return {requestedPose:poses.at(-1)};}};
creature.shoulderGripPosePreviewControllerV1549=controller;
const carrierBegin=html.indexOf('function shoulderPetCarrierV1521(');
const carrierEnd=html.indexOf('\nfunction refreshShoulderPetHatXrayV1521(',carrierBegin);
assert(carrierBegin>=0 && carrierEnd>carrierBegin);
const carrier=new Function('actorById',html.slice(carrierBegin,carrierEnd)+'\nreturn shoulderPetCarrierV1521;')(id=>editor.actors.find(actor=>actor.id===id));
const getController=actor=>actor.shoulderGripPosePreviewControllerV1549;
const sync=new Function('animationAuthor','selectedAnimationActor','selectedRigAnchorName','shoulderPetCarrierV1521','shoulderGripPosePreviewForActorV1549',html.slice(poseBegin,poseEnd)+'\nreturn syncShoulderGripPosePreviewV1549;')(editor,selected,anchor,carrier,getController);
sync();assert.equal(poses.at(-1),'source');assert.equal(scales,0);
creature.shoulderGripPoseChoiceV1549='perched';sync();assert.equal(poses.at(-1),'perched');assert.equal(scales,1);
creature.anchor='saddle';sync();assert.equal(poses.at(-1),'source');
creature.anchor='shoulderGrip';editor.mode='multi';sync();assert.equal(poses.at(-1),'source');
assert.equal(creature.creatureSizeClass,'medium','optional visual pose does not change selected size');
// Run the real inspector wrapper so the displayed choice and the mesh agree.
const inspectorEnd=html.indexOf('\nconst baseUpdateAnimationRelationLinesV1549',poseEnd);
assert(inspectorEnd>poseEnd);
const dropdown={addEventListener(type,callback){assert.equal(type,'change');this.change=callback;}};
const panel={appendChild(){}};
const documentStub={createElement(){return {style:{},querySelector(){return dropdown;}};}};
const render=new Function('renderAttachmentRigInspector','animationAuthor','selectedAnimationActor','selectedRigAnchorName','shoulderPetCarrierV1521','shoulderGripPosePreviewForActorV1549','syncShoulderGripPosePreviewV1549','$','document','refreshShoulderGripPoseStatusV1549','setAnimationRecentChange',html.slice(poseEnd,inspectorEnd)+'\nreturn renderAttachmentRigInspector;')(()=>{},editor,selected,anchor,carrier,getController,sync,()=>panel,documentStub,()=>{},()=>{});
editor.mode='rig';delete creature.shoulderGripPoseChoiceV1549;
render();assert.equal(dropdown.value,'source','original art is the standalone default');assert.equal(poses.at(-1),'source');
npc.id='carrier';
creature.attachment={enabled:true,carrierAnchor:'shoulderPerch',riderAnchor:'shoulderGrip',targetActorId:npc.id};
render();assert.equal(dropdown.value,'perched','attached pet defaults to gameplay pose');assert.equal(poses.at(-1),'perched');
dropdown.change({currentTarget:{value:'source'}});assert.equal(poses.at(-1),'source');
activeActor=npc;sync();assert.equal(poses.at(-1),'source','carrier selection preserves explicit source choice');
activeActor=creature;render();assert.equal(dropdown.value,'source');
dropdown.change({currentTarget:{value:'perched'}});assert.equal(poses.at(-1),'perched');
activeActor=npc;sync();assert.equal(poses.at(-1),'perched','attached pose survives carrier selection');
editor.mode='multi';sync();assert.equal(poses.at(-1),'source');
editor.mode='rig';sync();assert.equal(poses.at(-1),'perched');
creature.attachment.enabled=false;sync();assert.equal(poses.at(-1),'source','detached background actor restores source');
assert.equal(creature.creatureSizeClass,'medium');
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
