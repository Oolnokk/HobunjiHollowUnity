// Keeps Attack Editor weapon-idle previews on the same hand/stance path as gameplay.
// Also reorganizes the editor sidebar around the authoring workflow without cloning
// controls: existing DOM nodes are moved so their original listeners/state stay live.
(function (global) {
  'use strict';

  const poseRuntime = global.HobunjiHandShoulderPoseRuntime; // Supplies the same idle weights used by gameplay.
  let idlePreviewActive = false; // Read by the wrapped shoulder controls while a weapon-idle pose is being previewed.
  let controlsPatched = false; // Prevents wrapping the editor shoulder controls more than once.
  let listenersInstalled = false; // Prevents duplicate DOM listeners while the adapter waits for late editor controls.
  let suppressTimelineClear = false; // Keeps our own forced Neutral scrub from immediately cancelling idle-preview mode.
  let layoutQueued = false; // Coalesces dynamic-editor mutations into one sidebar-layout pass per frame.
  let workflowListenersInstalled = false; // Prevents duplicate quick-navigation/stance-tab event delegation.

  const STANCE_BY_ACTION = Object.freeze({
    heavy_idle: 'heavyWeapon',
    light_idle: 'lightWeapon',
  }); // Unified Action ids that preview a true shared weapon idle stance.
  const POSE_KEYS = Object.freeze(['x', 'y', 'z', 'pitch', 'yaw', 'roll', 'bodyYaw']); // Copied into all three still-preset phases below.
  const FALLBACK_STANCES = Object.freeze({
    heavyWeapon: Object.freeze({"x":-0.1160092339655024,"y":0.22071249523860237,"z":-0.02479959374124781,"pitch":-23,"yaw":104,"roll":89,"bodyYaw":-15,"scale":1,"headRelative":false,"shoulderRested":true,"shoulderLeadDeg":5,"shoulderPivotPercent":75,"flailLengthScale":1,"shoulderAim":{"grip":true,"palmNormal":true},"secondaryGrip":{"enabled":false,"percent":50,"primaryPercent":50},"dualWield":{"enabled":false}}),
    lightWeapon: Object.freeze({"x":-0.09,"y":-0.3274569678039015,"gripYPercent":-100,"z":-0.04,"pitch":37,"yaw":-68,"roll":-114,"bodyYaw":-40,"flailLengthScale":0.6}),
  }); // Used only if the shared Idle Stance editor has not finished loading yet.

  function idleWeights() {
    const runtimeIdle = poseRuntime?.idle || { grip: 1, palmNormal: 1 }; // Returned during resting-stance previews to match gameplay exactly.
    return { grip: Number(runtimeIdle.grip) || 0, palmNormal: Number(runtimeIdle.palmNormal) || 0 };
  }

  function syncHands() {
    global.ProceduralHandFrameDriver?.syncNow?.();
  }

  function forceNeutralScrub() {
    const button = document.getElementById('poseTabNeutral'); // Unified pose tab freezes the viewport on Neutral and materializes the single pose panel.
    suppressTimelineClear = true;
    try { button?.click(); }
    finally { queueMicrotask(() => { suppressTimelineClear = false; }); }
  }

  function setIdlePreview(active) {
    idlePreviewActive = !!active;
    if (idlePreviewActive) forceNeutralScrub();
    syncHands();
  }

  function currentSharedStance(stanceKey) {
    const editorConfig = global.AttackIdleStanceEditor?.getConfig?.(); // Preferred because it includes the same Local Override the game reads.
    return editorConfig?.stances?.[stanceKey] || FALLBACK_STANCES[stanceKey] || null;
  }

  function writeStillPoseFromSharedConfig(actionId) {
    const stanceKey = STANCE_BY_ACTION[actionId]; // Selects Heavy/Light shared config for the unified idle Action.
    const pose = stanceKey ? currentSharedStance(stanceKey) : null;
    const bridge = global.HobunjiAttackEditorPoseState;
    if (!pose || !bridge?.writeLegacyPoseChannels) return false;

    const channels = Object.fromEntries([...POSE_KEYS,'flailLengthScale'].filter(key=>Number.isFinite(pose[key])).map(key=>[key,pose[key]]));
    for (const phase of ['neutral', 'windup', 'strike']) {
      if (!bridge.writeLegacyPoseChannels(phase,channels)) return false;
    }
    forceNeutralScrub(); // One preview selection; do not click unrelated phases or trigger their authoring exits.
    return true;
  }

  function patchShoulderControls() {
    const controls = global.HobunjiAttackEditorHandShoulderControls; // Existing per-pose shoulder UI installed by attack-editor-hand-shoulder-controls.js.
    if (!controls || controlsPatched) return false;
    const originalCurrentWeights = controls.currentWeights?.bind(controls); // Retained for all normal attack playback/scrubbing.
    if (!originalCurrentWeights) return false;

    controls.currentWeights = function idleParityCurrentWeights() {
      return idlePreviewActive ? idleWeights() : originalCurrentWeights();
    };
    controlsPatched = true;
    return true;
  }

  function installListeners() {
    if (listenersInstalled) return true;
    const actionSelect = document.getElementById('actionSelect'); // Unified source of which gameplay animation is being edited.
    const scrub = document.getElementById('scrub');
    const play = document.getElementById('playPauseBtn');
    if (!actionSelect || !scrub || !play) return false;

    actionSelect.addEventListener('change', () => {
      const actionId = actionSelect.value;
      const stanceKey = STANCE_BY_ACTION[actionId];
      if (!stanceKey) {
        setIdlePreview(false);
        return;
      }
      setTimeout(() => {
        if(actionSelect.value!==actionId)return; // A delayed idle callback cannot replace a newly selected attack.
        if(writeStillPoseFromSharedConfig(actionId))setIdlePreview(true);
      }, 0);
    });

    document.getElementById('sidebar')?.addEventListener('click',event=>{
      const button=event.target?.closest?.('#idleEditNeutralBtn,#idlePreviewBtn');
      if(!button)return; // Delegation also covers stance extensions that load after this adapter.
      setTimeout(()=>setIdlePreview(button.id==='idlePreviewBtn'||button.classList.contains('active')),0);
    });

    const clearForTimeline = () => {
      if (!suppressTimelineClear) setIdlePreview(false);
    };
    scrub.addEventListener('input', clearForTimeline);
    play.addEventListener('click', clearForTimeline);
    document.querySelectorAll('[data-edit-phase]').forEach(button => {
      if (button.dataset.editPhase !== 'neutral') button.addEventListener('click', clearForTimeline);
    });

    listenersInstalled = true;
    return true;
  }

  // The core markup owns the layout; extensions mount their existing nodes
  // by stable IDs rather than trying to recognize old English section titles.
  const id = value => document.getElementById(value);
  function handCard() { return id('handProfileSelect')?.closest('.card') || null; }
  function workflowTarget(key) {
    return {weapon:id('editorSetupCard'),attack:id('editorPoseCard'),stances:id('idleStanceCard'),
      grip:handCard(),avatar:id('editorAvatarCard'),stats:id('practicalCard'),export:id('editorFilesCard')}[key] || null;
  }

  function updateWeaponStanceButtons() {
    const select=id('idleStanceSelect');
    for(const button of document.querySelectorAll('#weaponStanceQuickButtons [data-idle-stance]'))
      button.classList.toggle('active',button.dataset.idleStance===select?.value);
  }

  function installWorkflowListeners(sidebar) {
    if(workflowListenersInstalled)return;
    sidebar.addEventListener('click',event=>{
      const navButton=event.target?.closest?.('[data-workflow-target]');
      if(navButton){
        const target=workflowTarget(navButton.dataset.workflowTarget);
        if(target?.tagName==='DETAILS')target.open=true;
        target?.scrollIntoView?.({behavior:'smooth',block:'start'});
        return;
      }
      const stanceButton=event.target?.closest?.('[data-idle-stance]');
      const select=id('idleStanceSelect');
      if(!stanceButton||!select)return;
      select.value=stanceButton.dataset.idleStance;
      select.dispatchEvent(new Event('change',{bubbles:true}));
      id('idlePreviewBtn')?.click();
      setIdlePreview(true);
      updateWeaponStanceButtons();
    });
    sidebar.addEventListener('change',event=>{
      if(event.target?.id==='idleStanceSelect')updateWeaponStanceButtons();
    });
    workflowListenersInstalled=true;
  }

  function promoteGripControls() {
    const card=handCard(), group=id('handPrimaryGripGroup');
    if(!card)return;
    const title=card.querySelector('.sectionTitle b');
    if(title&&title.textContent!=='Hands & weapon grips')title.textContent='Hands & weapon grips';
    const tag=card.querySelector('.sectionTag');
    if(tag&&tag.textContent!=='grip / rig')tag.textContent='grip / rig';
    // Model tabs must remain above the primary grip group. This retains the
    // calibration tab's existing hide/show ownership and event listeners.
    const tabs=id('handModelTabs');
    if(group&&tabs&&group.parentElement===card&&tabs.nextElementSibling!==group)
      tabs.insertAdjacentElement('afterend',group);
  }

  function applyWorkflowLayout() {
    const sidebar=id('sidebar'),nav=id('attackEditorQuickNav');
    if(!sidebar||!nav)return;
    installWorkflowListeners(sidebar);
    const ordered=['weapon','attack','stances','grip','avatar','stats','export'].map(workflowTarget).filter(Boolean);
    let anchor=nav;
    for(const card of ordered){
      if(anchor.nextElementSibling!==card)anchor.insertAdjacentElement('afterend',card);
      anchor=card;
    }
    promoteGripControls();
    updateWeaponStanceButtons();
    for(const button of nav.querySelectorAll('[data-workflow-target]'))
      button.disabled=!workflowTarget(button.dataset.workflowTarget);
  }

  function scheduleWorkflowLayout() {
    if(layoutQueued)return;
    layoutQueued=true;
    global.requestAnimationFrame(()=>{layoutQueued=false;applyWorkflowLayout();});
  }

  function installLayoutObserver() {
    const sidebar=id('sidebar');
    if(!sidebar||sidebar.dataset.workflowLayoutObserved==='1')return;
    sidebar.dataset.workflowLayoutObserved='1';
    // Only direct card insertions/removals require a layout pass. The
    // pose panel's frequently rebuilt controls and debug text do not.
    const observer=new MutationObserver(records=>{
      if(records.some(record=>record.target===sidebar||
        [...record.addedNodes].some(node=>node.nodeType===1&&(node.id==='handPrimaryGripGroup'||node.id==='handProfileSelect'))))
        scheduleWorkflowLayout();
    });
    observer.observe(sidebar,{childList:true,subtree:true});
    scheduleWorkflowLayout();
  }

  function boot() {
    patchShoulderControls();
    installListeners();
    installLayoutObserver();
    if (!controlsPatched || !listenersInstalled) global.requestAnimationFrame(boot);
  }
  boot();

  global.HobunjiAttackEditorIdleHandParity = {
    get active() { return idlePreviewActive; },
    forcePreview(actionId) {
      if (STANCE_BY_ACTION[actionId]) writeStillPoseFromSharedConfig(actionId);
      setIdlePreview(true);
    },
    clear() { setIdlePreview(false); },
    refreshLayout: scheduleWorkflowLayout,
    getDebug() {
      return {
        active: idlePreviewActive,
        shoulderWeights: idlePreviewActive ? idleWeights() : null,
        controlsPatched,
        listenersInstalled,
        workflowLayout: !!document.getElementById('attackEditorQuickNav'),
      };
    },
  };
})(window);
