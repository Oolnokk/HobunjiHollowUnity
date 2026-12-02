'use strict';
function exportLayout(){
  const payload={schema:'hobunji_dialogue_layout_lab.v1',createdAt:new Date().toISOString(),settings:state.settings,selectedNpcId:state.npcId,selectedTreeId:state.treeId,notes:'Layout-only file. It does not modify the dialogue database.'};
  downloadJson(payload,'hobunji-dialogue-layout.json');logEvent('Exported layout settings');
}
function exportDatabase(){downloadJson(deepCopy(state.db),'hobunji-starter-npc-database.json');logEvent('Exported edited NPC database')}
function downloadJson(obj,name){const blob=new Blob([JSON.stringify(obj,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
async function loadFile(file){
  try{
    const raw=JSON.parse(await file.text());
    if(raw.schema==='hobunji_dialogue_layout_lab.v1'&&raw.settings){commitMutation('Loaded layout settings file',()=>{state.settings=validateSettings({...DEFAULT_SETTINGS,...raw.settings});state.millerPath=[]},{resetScale:true,detail:file.name});return}
    applyLoadedDatabase(raw,file.name);
  }catch(e){captureError(`Could not load ${file.name}`,e);alert('Could not load that file: '+e.message)}
}
function useDemo(){applyLoadedDatabase(DEMO_DB,'Built-in sample');logEvent('Restored demo database')}
function resetLayout(){commitMutation('Reset layout settings',()=>{state.settings=deepCopy(DEFAULT_SETTINGS);state.millerPath=[]},{resetScale:true})}

const PANE_SPLIT_STORAGE_KEY='hobunjiDialogueEditorPaneSplit.v1'; // Used to restore side-by-side and stacked pane sizes independently.
const PANE_SPLIT_DEFAULTS={horizontal:250,vertical:null}; // Used until the user adjusts each orientation's divider.
let paneSplitSizes={...PANE_SPLIT_DEFAULTS}; // Used to retain the two divider positions between orientation changes.
try{paneSplitSizes={...paneSplitSizes,...JSON.parse(localStorage.getItem(PANE_SPLIT_STORAGE_KEY)||'{}')}}catch{}
function splitterAxis(){return state.settings.workspaceOrientation==='vertical'?'y':'x'}
function splitterBounds(){
  const axis=splitterAxis(),workspace=$('workspace'),available=axis==='x'?workspace.clientWidth:workspace.clientHeight;
  const small=innerWidth<=720,divider=$('paneSplitter').getBoundingClientRect()[axis==='x'?'width':'height']||10;
  const min=axis==='x'?(small?145:190):130,graphMin=axis==='x'?(small?145:250):160;
  return{axis,min,max:Math.max(min,available-divider-graphMin)};
}
function applyPaneSplit(size,{save=false}={}){
  const {axis,min,max}=splitterBounds(),key=axis==='x'?'horizontal':'vertical';
  if(!Number.isFinite(size))return;
  size=Math.max(min,Math.min(max,size));
  $('workspace').style.setProperty('--nav-pane-size',`${size}px`);
  const splitter=$('paneSplitter');splitter.setAttribute('aria-orientation',axis==='x'?'vertical':'horizontal');splitter.setAttribute('aria-valuemin',String(min));splitter.setAttribute('aria-valuemax',String(Math.round(max)));splitter.setAttribute('aria-valuenow',String(Math.round(size)));
  paneSplitSizes[key]=size;
  if(save)try{localStorage.setItem(PANE_SPLIT_STORAGE_KEY,JSON.stringify(paneSplitSizes))}catch{}
}
function syncPaneSplitter(){
  const splitter=$('paneSplitter');if(!splitter)return;
  const orientation=state.settings.workspaceOrientation==='vertical'?'vertical':'horizontal';
  const key=orientation==='horizontal'?'horizontal':'vertical';
  splitter.hidden=$('workspace').dataset.navDisplay!=='inline';
  splitter.setAttribute('aria-orientation',orientation==='horizontal'?'vertical':'horizontal');
  splitter.title=orientation==='horizontal'?'Drag horizontally to resize the navigator and graph':'Drag vertically to resize the navigator and graph';
  if(splitter.hidden)return;
  const saved=paneSplitSizes[key];
  if(Number.isFinite(saved))applyPaneSplit(saved);
  else{
    $('workspace').style.removeProperty('--nav-pane-size');
    const bounds=splitterBounds(),current=$('navigatorPane').getBoundingClientRect()[bounds.axis==='x'?'width':'height'];
    const fallback=Number.isFinite(bounds.axis==='x'?PANE_SPLIT_DEFAULTS.horizontal:PANE_SPLIT_DEFAULTS.vertical)?(bounds.axis==='x'?PANE_SPLIT_DEFAULTS.horizontal:PANE_SPLIT_DEFAULTS.vertical):current;
    applyPaneSplit(fallback);
  }
}
function wirePaneSplitter(){
  const splitter=$('paneSplitter');let drag=null;
  splitter.addEventListener('pointerdown',event=>{
    if(splitter.hidden||event.button!==0)return;
    const {axis}=splitterBounds(),dimension=axis==='x'?'width':'height';
    drag={axis,start:axis==='x'?event.clientX:event.clientY,size:$('navigatorPane').getBoundingClientRect()[dimension],sign:state.settings.navPlacement==='right'?-1:1};
    splitter.setPointerCapture(event.pointerId);splitter.classList.add('dragging');document.body.style.cursor=axis==='x'?'col-resize':'row-resize';document.body.style.userSelect='none';event.preventDefault();
  });
  splitter.addEventListener('pointermove',event=>{
    if(!drag)return;const point=drag.axis==='x'?event.clientX:event.clientY;applyPaneSplit(drag.size+(point-drag.start)*drag.sign);
  });
  const endDrag=()=>{if(!drag)return;drag=null;splitter.classList.remove('dragging');document.body.style.cursor='';document.body.style.userSelect='';const bounds=splitterBounds();applyPaneSplit($('navigatorPane').getBoundingClientRect()[bounds.axis==='x'?'width':'height'],{save:true})};
  splitter.addEventListener('pointerup',endDrag);splitter.addEventListener('pointercancel',endDrag);
  splitter.addEventListener('keydown',event=>{
    const {axis,min,max}=splitterBounds(),dimension=axis==='x'?'width':'height',current=$('navigatorPane').getBoundingClientRect()[dimension];
    const negative=axis==='x'?'ArrowLeft':'ArrowUp',positive=axis==='x'?'ArrowRight':'ArrowDown';let next=current;
    if(event.key===negative)next+=-16*(state.settings.navPlacement==='right'?-1:1);
    else if(event.key===positive)next+=16*(state.settings.navPlacement==='right'?-1:1);
    else if(event.key==='Home')next=min;
    else if(event.key==='End')next=max;
    else return;
    event.preventDefault();applyPaneSplit(next,{save:true});
  });
}

const NODE_EDITOR_HEIGHT_STORAGE_KEY='hobunjiDialogueEditorInspectorHeight.v1'; // Used to restore the tree/node settings panel height.
let nodeEditorHeight=null; // Holds the optional user-resized inspector height in pixels.
try{const storedHeight=Number(localStorage.getItem(NODE_EDITOR_HEIGHT_STORAGE_KEY));if(Number.isFinite(storedHeight)&&storedHeight>0)nodeEditorHeight=storedHeight}catch{}
function nodeEditorResizeBounds(){
  const pane=$('graphPane'),alternatives=$('alternatives'),extra=alternatives&&!alternatives.classList.contains('hidden')?alternatives.offsetHeight:0;
  const min=120,max=Math.max(min,pane.clientHeight-$('graphHeader').offsetHeight-$('authorBar').offsetHeight-extra-140);
  return{min,max};
}
function applyNodeEditorHeight(height,{save=false}={}){
  const panel=$('nodeEditor'),handle=$('nodeEditorResize');if(!panel||!handle)return;
  const {min,max}=nodeEditorResizeBounds();height=Math.max(min,Math.min(max,height));nodeEditorHeight=height;
  panel.style.height=`${height}px`;panel.style.maxHeight=`${max}px`;
  handle.setAttribute('aria-valuemin',String(min));handle.setAttribute('aria-valuemax',String(Math.round(max)));handle.setAttribute('aria-valuenow',String(Math.round(height)));
  if(save)try{localStorage.setItem(NODE_EDITOR_HEIGHT_STORAGE_KEY,String(Math.round(height)))}catch{}
}
function syncNodeEditorResize(){
  const panel=$('nodeEditor'),handle=$('nodeEditorResize');if(!panel||!handle)return;
  handle.hidden=panel.classList.contains('hidden')||workspaceMode!=='workspace';
  if(handle.hidden)return;
  const {min,max}=nodeEditorResizeBounds(),current=panel.getBoundingClientRect().height;
  handle.setAttribute('aria-valuemin',String(min));handle.setAttribute('aria-valuemax',String(Math.round(max)));
  if(Number.isFinite(nodeEditorHeight))applyNodeEditorHeight(nodeEditorHeight);else handle.setAttribute('aria-valuenow',String(Math.round(current)));
}
function wireNodeEditorResize(){
  const handle=$('nodeEditorResize');let drag=null;
  handle.addEventListener('pointerdown',event=>{
    if(handle.hidden||event.button!==0)return;
    drag={start:event.clientY,height:$('nodeEditor').getBoundingClientRect().height};handle.setPointerCapture(event.pointerId);handle.classList.add('dragging');document.body.style.cursor='row-resize';document.body.style.userSelect='none';event.preventDefault();
  });
  handle.addEventListener('pointermove',event=>{if(drag)applyNodeEditorHeight(drag.height+event.clientY-drag.start)});
  const endDrag=()=>{if(!drag)return;drag=null;handle.classList.remove('dragging');document.body.style.cursor='';document.body.style.userSelect='';applyNodeEditorHeight($('nodeEditor').getBoundingClientRect().height,{save:true})};
  handle.addEventListener('pointerup',endDrag);handle.addEventListener('pointercancel',endDrag);
  handle.addEventListener('keydown',event=>{
    const {min,max}=nodeEditorResizeBounds(),current=$('nodeEditor').getBoundingClientRect().height;let next=current;
    if(event.key==='ArrowUp')next-=16;else if(event.key==='ArrowDown')next+=16;else if(event.key==='Home')next=min;else if(event.key==='End')next=max;else return;
    event.preventDefault();applyNodeEditorHeight(next,{save:true});
  });
}

function diagnosticsText(){
  return `Hobunji Dialogue Editor diagnostic report\nGenerated: ${new Date().toISOString()}\nViewport: ${innerWidth}x${innerHeight}\nUser agent: ${navigator.userAgent}\n\nSTATE\n${safeStringify({npcId:state.npcId,treeId:state.treeId,settings:state.settings,npcCount:state.db?.npcs?.length||0,history:{undo:state.history.past.length,redo:state.history.future.length,last:state.history.lastLabel}})}\n\nERRORS\n${state.errors.length?state.errors.join('\n\n'):'None'}\n\nRECENT EVENTS\n${state.events.join('\n\n')||'None'}`;
}
function renderDiagnostics(){
  const log=$('diagLog');if(!log)return;log.textContent=diagnosticsText();$('diagHealth').textContent=state.errors.length?`${state.errors.length} error(s)`:'Healthy';$('diagHealth').style.color=state.errors.length?'var(--bad)':'var(--good)';
}
async function copyDiagnostics(){
  const text=diagnosticsText();
  try{await navigator.clipboard.writeText(text);logEvent('Copied diagnostic report')}
  catch{const ta=document.createElement('textarea');ta.value=text;document.body.appendChild(ta);ta.select();document.execCommand('copy');ta.remove();logEvent('Copied diagnostic report using fallback')}
}

// View preferences are session-only: changing the workspace never changes dialogue data or undo history.
let workspaceMode='workspace'; // Used to choose between browsing, full graph and full writing.
let navigatorInlineOverride=null; // Used for quick desktop hide/show without rewriting exported layout settings.
let navigatorDrawerOpen=false; // Used for the library overlay on narrow screens and in focus views.
function navigatorUsesDrawer(){return innerWidth<=720||workspaceMode!=='workspace'}
function syncWorkspaceView(){
  const tree=currentTree(); // Used to prevent an empty writing-only workspace.
  if(workspaceMode==='write'&&!tree)workspaceMode='workspace';
  const ws=$('workspace'); // Used to publish the current presentation mode to CSS.
  const display=navigatorUsesDrawer()?(navigatorDrawerOpen?'drawer':'hidden'):((navigatorInlineOverride??(state.settings.navPlacement!=='hidden'))?'inline':'hidden'); // Used by the library and splitter.
  ws.dataset.mode=workspaceMode;ws.dataset.navDisplay=display;
  $('navigatorToggle').setAttribute('aria-expanded',String(display!=='hidden'));
  document.querySelectorAll('[data-view]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.view===workspaceMode)));
  $('viewWrite').disabled=!tree;
  $('fitBtn').disabled=!tree||workspaceMode==='write';
  syncPaneSplitter();
}
function setNavigatorVisible(visible){
  if(navigatorUsesDrawer())navigatorDrawerOpen=visible;else navigatorInlineOverride=visible;
  syncWorkspaceView();
}
function closeNavigatorDrawer(){if(navigatorDrawerOpen){navigatorDrawerOpen=false;syncWorkspaceView()}}
function setWorkspaceMode(mode,{render=true}={}){
  if(!['workspace','graph','write'].includes(mode)||mode==='write'&&!currentTree())return;
  workspaceMode=mode;navigatorDrawerOpen=false;
  if(mode==='graph')state.nodeEditorOpen=false;
  if(mode==='write'){state.nodeEditorOpen=true;setPresetPickerOpen(false)}
  syncWorkspaceView();
  if(render)renderGraph();
}
function openAuthoringWorkspace(){
  state.nodeEditorOpen=true;
  if(workspaceMode==='graph'||(innerWidth<=720&&workspaceMode==='workspace'))setWorkspaceMode(innerWidth<=720?'write':'workspace',{render:false});
}
function syncNodeJump(){
  const select=$('nodeJump'),tree=currentTree(); // Used to navigate directly to authored nodes even when the graph is hidden.
  select.disabled=!tree;
  select.innerHTML='<option value="">Tree settings</option>'+((tree?.nodes||[]).map((node,index)=>{
    const label=(node.text||node.choices?.map(choice=>choice.label).filter(Boolean).join(' / ')||'').replace(/\s+/g,' ').trim().slice(0,52); // Used as a human-readable node preview.
    return '<option value="'+esc(node.id)+'">'+(tree.entryNode===node.id?'★ ':'')+(index+1)+'. '+esc(nodeDisplayType(node))+(label?' — '+esc(label):' · '+esc(node.id))+'</option>';
  }).join(''));
  select.value=state.nodeId||'';
}
function wireCommandMenus(){
  const menus=[...document.querySelectorAll('.commandMenu')]; // Used to keep only one compact command menu open at once.
  menus.forEach(menu=>{
    menu.addEventListener('toggle',()=>{if(menu.open)menus.forEach(other=>{if(other!==menu)other.open=false})});
    menu.addEventListener('click',event=>{if(event.target.closest('button:not(:disabled)'))menu.open=false});
  });
  document.addEventListener('pointerdown',event=>menus.forEach(menu=>{if(!menu.contains(event.target))menu.open=false}));
  document.addEventListener('keydown',event=>{if(event.key==='Escape')menus.forEach(menu=>{if(menu.open){menu.open=false;menu.querySelector('summary').focus()}})});
}
function wire(){
  $('controlsToggle').onclick=()=>$('controlPanel').classList.toggle('open');$('closeControls').onclick=()=>$('controlPanel').classList.remove('open');
  wirePaneSplitter();
  wireNodeEditorResize();wireCommandMenus();
  $('navigatorToggle').onclick=()=>setNavigatorVisible($('workspace').dataset.navDisplay==='hidden');
  $('closeNavigator').onclick=()=>{setNavigatorVisible(false);$('navigatorToggle').focus()};
  document.querySelectorAll('[data-view]').forEach(button=>button.onclick=()=>setWorkspaceMode(button.dataset.view));
  $('nodeJump').onchange=event=>event.target.value?selectNode(event.target.value):openTreeEditor();
  $('importBtn').onclick=()=>$('fileInput').click();$('fileInput').onchange=e=>{const file=e.target.files[0];if(file)loadFile(file);e.target.value=''};
  $('undoBtn').onclick=undo;$('redoBtn').onclick=redo;$('exportDbBtn').onclick=exportDatabase;$('exportBtn').onclick=exportLayout;
  $('saveDbOverrideBtn').onclick=saveDbOverride;$('clearDbOverrideBtn').onclick=clearDbOverride;$('poolModalBtn').onclick=openPoolModal;$('poolModalClose').onclick=closePoolModal;$('addPoolBtn').onclick=addPool;
  $('randomPromptBtn').onclick=openRandomPrompt;$('randomPromptClose').onclick=closeRandomPrompt;$('rerollBtn').onclick=rerollPrompts;
  $('diagBtn').onclick=()=>{$('diagDrawer').classList.toggle('hidden');renderDiagnostics()};$('closeDiag').onclick=()=>$('diagDrawer').classList.add('hidden');$('copyDiag').onclick=copyDiagnostics;$('clearDiag').onclick=()=>{state.errors=[];state.events=[];$('errorCount').textContent='0';$('errorBadge').classList.remove('show');renderDiagnostics()};
  $('closeNodeEditor').onclick=()=>{state.nodeEditorOpen=false;if(workspaceMode==='write')setWorkspaceMode('workspace');else{$('nodeEditor').classList.add('hidden');syncNodeEditorResize();syncAuthoringButtons()}};
  $('npcSelect').onchange=e=>{state.npcId=e.target.value;state.treeId=currentNpc()?.dialogueTrees?.[0]?.id||null;state.nodeId=null;state.editorMode='tree';poolSel={poolId:null,expandedEntryId:null};state.millerPath=[];resetGraphScale();renderAll();logEvent('Selected NPC',state.npcId)};
  $('treeSearch').oninput=e=>{state.search=e.target.value;renderNavigator()};
  $('addTreeBtn').onclick=()=>addTree();$('treeEditorBtn').onclick=openTreeEditor;$('deleteTreeBtn').onclick=()=>deleteTree();$('addTextBtn').onclick=()=>addNode('text');$('addChoiceBtn').onclick=()=>addNode('choice');$('addAccessShopBtn').onclick=()=>addNode('accessShop');$('addEndBtn').onclick=()=>addNode('end');$('addSequenceBtn').onclick=()=>addNode('sequence');$('deleteNodeBtn').onclick=()=>deleteNode();$('setEntryBtn').onclick=()=>setEntryNode();
  ['workspaceOrientation','navPlacement','graphFlow','portAttachment','routeStyle','nodeDensity','navStyle','emptyHandling','multiHandling','sortMode'].forEach(k=>$(k).onchange=e=>{if(k==='navPlacement'){navigatorInlineOverride=null;navigatorDrawerOpen=e.target.value!=='hidden'&&navigatorUsesDrawer()}setSetting(k,e.target.value)});
  ['showConditionSummary','autoArrangeOrthographic','colorCodeNodes'].forEach(k=>$(k).onchange=e=>setSetting(k,e.target.checked));
  $('clearHierarchy').onclick=()=>commitMutation('Switched to flat tree list',()=>{state.settings.hierarchy=[];state.millerPath=[]});
  $('reverseHierarchy').onclick=()=>commitMutation('Reversed hierarchy order',()=>{state.settings.hierarchy=[...state.settings.hierarchy].reverse();state.millerPath=[]},{detail:[...state.settings.hierarchy].reverse()});
  $('pinCurrent').onclick=pinCurrent;$('useDemo').onclick=useDemo;$('resetLayout').onclick=resetLayout;$('exportDbInPanel').onclick=exportDatabase;$('exportLayoutInPanel').onclick=exportLayout;$('fitBtn').onclick=fitGraph;
  $('toggleAlternatives').onclick=()=>setPresetPickerOpen(!state.presetPickerOpen);
  $('closeAlternatives').onclick=()=>{setPresetPickerOpen(false);$('toggleAlternatives').focus()};
  addEventListener('pointermove',updateTreePointerDrag,{passive:false});addEventListener('pointerup',finishTreePointerDrag,{passive:false});addEventListener('pointercancel',finishTreePointerDrag,{passive:false});
  addEventListener('keydown',e=>{if(e.key==='Escape'&&state.presetPickerOpen){e.preventDefault();setPresetPickerOpen(false);$('toggleAlternatives').focus();return}const tag=e.target.tagName;if(tag==='INPUT'||tag==='TEXTAREA'||tag==='SELECT')return;const mod=e.ctrlKey||e.metaKey;if(mod&&e.key.toLowerCase()==='z'){e.preventDefault();e.shiftKey?redo():undo()}else if(mod&&e.key.toLowerCase()==='y'){e.preventDefault();redo()}else if((e.key==='Delete'||e.key==='Backspace')&&state.nodeId){e.preventDefault();deleteNode()}});
  addEventListener('resize',()=>{syncWorkspaceView();syncNodeEditorResize();if(innerWidth>720)$('controlPanel').classList.remove('open')});
}

try{wire();resetHistory('No edits yet');renderAll();Promise.all([loadMapRegistry(),loadShopRegistry()]).finally(()=>bootDatabase());logEvent('Dialogue editor initialized',{presets:PRESETS.length})}catch(e){captureError('Initialization failed',e)}
