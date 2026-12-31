// The Hakaru twins arrive in the second week. Until Father Hunundi has introduced them on the farmhouse doorstep they
// are left out of NPC scheduling (no walker, so no schedule, no talking, no Hire). The introduction is a
// DoorstepVisits provider; so is Taku'a's later offer to mine, once the player has built a mine ladder.
// Their ordinary routines (temple bedrooms, Namu'i's watchhouse desk) live in the NPC database.
(() => {
  'use strict';
  if (window.NewcomerArrival) return;

  const TAKUA = 'takua_ao_hakaru', NAMUI = 'namui_u_hakaru', HUNUNDI = 'father_hunundi_hodu';
  const NEWCOMERS = [TAKUA, NAMUI];
  const ARRIVAL_DAY = 8; // First day of the second week.
  const INTRO_FLAG = 'newcomers_introduced', MINING_FLAG = 'takua_mining_offer';
  let deps = null;

  const doorstep = () => window.DoorstepVisits;
  const started = () => window.__hobunjiGameStarted === true;
  const day = () => Number(deps?.getDay?.()) || 1;
  // A save that already knows them (spoke, married, hired) never has them taken away again.
  function knownAlready() {
    const memory = window.DialogueContent?.npcDlgState;
    if (NEWCOMERS.some(id => memory?.get?.(id)?.memory?.length)) return true;
    if (NEWCOMERS.includes(window.RomanceSystem?.getSpouse?.()?.npcId) || NEWCOMERS.some(id => { const resident = window.FarmAccess?.otherHouseholdNpc?.(id) || window.FarmAccess?.displacedHouseholdNpc?.(id); return resident && !resident.child; })) return true;
    return !!(window.WorkBudget?.purse?.() > 0 || window.WorkBudget?.mining?.());
  }
  const introduced = () => !!doorstep()?.isDone?.(INTRO_FLAG) || window.FarmAccess?.worldNewcomersIntroduced?.() === true || knownAlready();
  const isAbsent = npcId => NEWCOMERS.includes(npcId) && !introduced();
  const miningOpen = () => (window.TownMine?.hireableFloors?.() || []).length > 0;

  function tree(id, label, lines) {
    const nodes = lines.map(([text, expression], index) => ({
      id: `${id}_line_${index + 1}`, type: 'text', text, expression: expression || 'neutral', expressionHold: 2,
      revealSpeed: 'normal', next: index + 1 < lines.length ? `${id}_line_${index + 2}` : null,
    }));
    return { id, label, trigger: 'interact', priority: 99, visibility: 'any', entryNode: nodes[0].id, nodes };
  }

  const introTree = () => tree('doorstep_newcomers', 'Doorstep — The Newcomers', [
    ['Good {{timeOfDay}}, {{playerHonorific}}. Forgive an old priest for calling unannounced.', 'smile'],
    ['I want you to meet two people. This is [color=#ffe394]Namu’i[/color], and this is her brother, [color=#ffe394]Taku’a[/color].', 'smile'],
    ['They have only just arrived in town. Newcomers, much like yourself.'],
    ['Namu’i has already found work as a secretary at the watchhouse. Taku’a is still looking.'],
    ['If you should need any help with farmwork, send him word by way of your [color=#8bd5ff]messenger bird coop[/color], just there beside the house.', 'smile'],
  ]);

  const miningTree = () => tree('doorstep_takua_mining', 'Doorstep — Taku’a Offers to Mine', [
    ['Good {{timeOfDay}}, farmer. Hope I’m not pulling you off your work.'],
    ['I noticed you built a ladder down at the old mine.', 'smile'],
    ['I can swing a pick. If you’ve got the money to hire me, I’ll go down and do some mining for you.'],
    ['Just send word by the bird coop and tell me which floor. Honest work makes for honest sleep.', 'smile'],
  ]);

  function ensurePresent() {
    if (!started() || !introduced()) return;
    for (const id of NEWCOMERS) deps?.ensureWalker?.(id)?.catch?.(error => console.warn(`[newcomer-arrival] ${id} failed to appear`, error));
  }

  const introProvider = {
    id: 'newcomer_intro', priority: 80,
    sync() {
      if (!started()) return;
      if (introduced()) return ensurePresent();
      if (day() >= ARRIVAL_DAY) for (const id of NEWCOMERS) deps?.stageWalker?.(id); // Built hidden, so the visit can show them.
    },
    next() {
      if (!started() || day() < ARRIVAL_DAY || introduced()) return null;
      return { key: INTRO_FLAG, npcId: HUNUNDI, companions: NEWCOMERS, tree: introTree() };
    },
    onComplete() {
      doorstep().markDone(INTRO_FLAG);
      // After the doorstep clones (which borrow the staged rigs' materials) are gone.
      setTimeout(() => { deps?.releaseStaged?.(); ensurePresent(); }, 600);
      return true;
    },
  };

  const miningProvider = {
    id: 'takua_mining_offer', priority: 60,
    next() {
      if (!started() || !introduced() || !miningOpen() || doorstep().isDone(MINING_FLAG)) return null;
      if (window.WorkBudget?.mining?.() || window.RomanceSystem?.getSpouse?.()?.npcId === TAKUA || window.FarmAccess?.otherHouseholdNpc?.(TAKUA)) return null; // Nothing left to offer.
      return { key: MINING_FLAG, npcId: TAKUA, tree: miningTree() };
    },
    onComplete() { doorstep().markDone(MINING_FLAG); return true; },
  };

  function init(injected) {
    deps = injected || {};
    doorstep()?.registerProvider?.(introProvider);
    doorstep()?.registerProvider?.(miningProvider);
  }

  window.NewcomerArrival = { init, introduced, isAbsent, NEWCOMERS, ARRIVAL_DAY, introProvider, miningProvider };
})();
