// Persistent festival rules and activity handlers. UI, authored props, and NPC conversations share this authority.
(() => {
  'use strict';
  let deps = null; // Runtime-owned inventory, scene, NPC, and persistence closures.
  let state = { claims: {}, blessing: null, activeOfferingEvent: null, festivalFun: {}, festivalFunEarned: {}, festivalFunPaid: {}, festivalMealPortions: {}, funDay: null, feastBuffs: [], fullness: { stacks: 0, expiresHour: 0, durationHours: 24 }, feastBuffDurationHours: 4, potluckContests: {}, animalReleases: [] }; // Per-member annual claims, pending festival relationships, isolated meal buffs and fullness.
  let pendingDance = null; // Accepted invitations let seated/solo dancers stand and approach before capturing their procedural rigs.
  let dance = null; // Session-only dance participation; leaving the dance court cancels without awarding.
  let remembrance = null; // Active Tzizkhanash observance; completing twelve played seconds earns an annual reward.
  let musicParticipation = null; // Active local music session; only actual playing earns the once-yearly music reward.
  let heldBowl = null; // Temporary ten-portion festival bowl: never added to real inventory or character saves.
  let heldCup = null; // Temporary keg cup ({swigs,capacity}): like the bowl it is never in the inventory, cannot be gifted, and refills free from the keg.
  let socialParticipationS = 0; // Counts played wheel dance/music seconds, independent of marked festival activity regions.
  let seatedMeal = null; // Runs one existing drink animation every few seconds while seated at the feast.
  let feastCache = null; // Avoid regenerating and scanning the cooking recipe list in the 60-fps action-bar path.
  let potluckFeastRefreshPending = false; // Refresh rendered pot contents once after late roster creation/recovery.
  let potluckRecoveryPending = false; // Completed migrations must not scan annual claims on every serving-pot/action-bar read.
  let lastTick = 0; // Low-frequency game-loop work and dance elapsed time.
  let effectiveCache = null; // Reused by activity and NPC queries until the raw map or resolved layout changes.
  let residentCache = []; // Refreshed at most once every two seconds as NPC records finish loading.
  let residentCacheAt = -Infinity; // Millisecond stamp for the resident cache.
  let lastMissingGuestCheckAt = -Infinity; // Throttles festival guest recovery to once every three seconds.
  const guestRecoveryInFlight = new Set(); // Limits concurrent festival avatar builds on slower/mobile devices.
  let guestRecoveryCursor = 0; // Rotates through missing residents so repeatedly failing actors cannot starve later guests.
  const MAX_PARALLEL_GUEST_RECOVERIES = 3; // Matches the existing initial NPC spawn worker concurrency.
  const festivalMaskDyeDebug = new Map(); // Recent render-only mask assignments for festival diagnostics.
  const costumeState = new WeakMap(); // Each walker redraws only when its event costume changes.
  let lastCostumeTick = -Infinity; // Rare costume refreshes share the existing game-loop tick.
  let lastSipSave = -Infinity; // Throttles world saves caused by NPCs sipping from the keg.
  let lastError = ''; // Copied by the mobile diagnostics panel.
  const handlers = new Map(); // Extensible activity handler registry; no second action dispatcher in the UI.
  const HOME_IDS = new Set(['ginju_farmstead', 'little_swamp_house', 'general_store', 'smithy', 'inn', 'temple', 'potion_shop', 'carpenters', 'unumanuk_household']); // Existing resident households invited to town festivities.
  const MASKS = ['gar-wolf', 'grehlr', "uumkao'ii", 'voorg-ass']; // Existing festival cosmetics, granted as normal wearable clothing.
  const SWEET_COUNT = 3; // Annual per-resident candy grant through ordinary Talk.
  const SWEET_DEFINITION = Object.freeze({ label: 'Hachutukara Sweet', icon: '🍬', desc: 'A ridiculous little animal made of sweet paste. A rare, potent day-long blessing; save these for difficult days.', sellPrice: 8, foodQuality: 5, cookingDefaultStars: 5, cookingCategories: [], foodEffects: Object.freeze({ strength:20, fortitude:20, vigor:20, speed:10, perception:10 }) }); // Canonical candy effects, registered in the ordinary cooking inventory.
  const STORY = Object.freeze([ // Authored Hachutukara ballad; each entry is one readable ambient speech beat. The kingdom count is intentionally unspecified.
    "'Twas about a thousand years ago,\nIn the shadows of the canopy a darkness rose.",
    "Winged folk not bound to earth,\nLike those that we today still know.",
    "Fanning crests upon their heads,\nAbove wooden masks of horrid beasts,",
    "They flew in flocks towards Marratanji,\nThe seat of power in old Mao'uu.",
    "From the soil beneath the city streets,\nBlack, tainted roots around it grew.",
    "The armored soldiery they grasped,\nNo blades could swing if no arms moved.",
    "Its final sovereign soon was slain,\nHis feathered foe upon his throne.",
    "And their roots would spread like rampant mold,\nAnd choke our homeland's russet groves.",
    "For the blessed roots of great Nao'uung,\nThat once held strong the city's walls,",
    "By profane craft were tainted black,\nAnd made to answer evil's call.",
    "In the Tankan people's northern lands,\nBeneath the trees from whence this very evil came,\nSome shards survived their feathered wrath.",
    "Tanjirri's children held kingdoms,\nScattered pools of green within the black.",
    "But year by year, each would fall,\nAll but one, I should be clear.",
    "The Final Tankan Kingdom,\nIts true name lost to time,",
    "Had a prince, one young Tanjiki,\nTaken in the black of night.",
    "Unto its king and queen they brought\nA wicked threat:",
    "The prince would die unless they should\nBequeath unto them sovereignty.",
    "In a deep, dark prison the boy was held,\nConstricted by those tainted roots.",
    "But foolish, young and brash was he,\nAnd minding not of pending death,",
    "He looked upon the prison guard\nWho stood there watching him.",
    "He saw what so few ever saw,\nTheir foe without his mask, alive.",
    "Bare blue skin 'round blood-red eyes,\nSo hideous they were to his eyes.",
    "And then a wicked thought did come.\nGazing at his foe, he laughed.",
    "\"Now I get it,\" said the Tankan child,\n\"Why you always wear those masks.\"",
    "\"Excuse me?\" asked his feathered guard,\nWith a reedy, squawky, silly voice.",
    "The boy had never heard them speak till then,\nAnd could not help but giggle.",
    "And the boy, he found that he couldn't stop,\nHis giggles soon became great laughs.",
    "He began to fear his death was near,\nFor now he could hardly breathe.",
    "But soon he ceased and caught his breath,\nAnd as he did, the roots released.",
    "\"WHAT?\" the guard squawked, so alarmed,\nWhich brought the giggles back in strength.",
    "The guard waved his wings and the roots caught hold,\nYet the prince slipped out so easily.",
    "The boy ran right into the wall,\nWhose woven, blackened roots gave way.",
    "He fell upon the gentle grass,\nTo find himself in light of day.",
    "He ran and ran as fast as he could go,\nGiggling as he did so.",
    "One hundred witches chased in tow,\nA thousand roots sprang from below.",
    "They grasped at the boy to hold him still,\nBut none held strong against his will.",
    "The little cub, so young and gay,\nSaw this chase as naught but play.",
    "He laughed with joy that killed his fear,\nAnd all that blocked him withered away.",
    "Soon the boy found the city gates,\nHis kinfolk brought him safely in.",
    "They asked him how he escaped his fate,\nAnd how he bore so wide a grin.",
    "He told them of the silly guard,\nHis silly face, his silly voice.",
    "He did his best to mock the squawky yells\nOf all the guards who gave chase.",
    "His kinfolk laughed and they too felt\nThe slipping of a heavy grasp.",
    "The fear that all they knew would die\nSeemed not so great when once they'd laughed.",
    "They had to accept it, this was the end,\nAnd yet their people still held fear.",
    "The king, he blew the castle's horns\nTo summon all his people near.",
    "From 'top the castle's balcony,\nTo ease the sorrow in their hearts,",
    "The sweet young child told his tale\nTo all the tired, weeping masses.",
    "The boy made sure to do the voice,\nSo his people could fully understand.",
    "And a wave of laughter echoed back,\nA weight was lifted from the land.",
    "Patiently, with calm acceptance,\nThe people readied for the end.",
    "They'd fight and do their best to live,\nBut should they fall, so be it then.",
    "And soon came the day when the birds arrived,\nGliding o'er the city walls.",
    "They headed right to the castle gates,\nWhere the final kingdom stood to fall.",
    "Mao'ao fighters charged from behind,\nBut with but a wave the roots arose.",
    "Having so easily their foes constrained,\nOne of them let out a taunt.",
    "\"Nice try,\" the mage did squawk,\nAnd thinking back, the men all laughed.",
    "When last they fought, they had not perceived\nThe silliness in how they spoke.",
    "And as they laughed, the roots gave way,\nAnd their risen swords could meet their prey.",
    "Their foe, so faithful in their arts,\nBrought with them no bows nor blades.",
    "Thus moments later, to all's surprise,\nTheir dreaded foe lay slain.",
    "And among that bold, assured party\nThat glided down from high above,",
    "Was the Hachutu king Ichai himself,\nWho'd come to take the Last King's throne.",
    "And soon enough, in merely weeks,\nThe war that choked the world was won.",
    "Every last Hachutu slain,\nAnd a second Tankan Age begun.",
    "For his father truly was the final king,\nFor that prince would never take his throne.",
    "He would sit as Tankan Emperor,\nIn the White Bronze City we all know.",
  ]);
  // At 250 words/minute the recital takes about 234 real seconds; convert its beats using the normal world clock.
  // The fixed civil-time program runs independently of player proximity, saves, or scene loads.
  const STORY_START = 15, STORY_STAGE_CALL = 14.5; // Opening ceremony and advance call to the bandstand.
  const STORY_SECONDS_PER_HOUR = (window.CalendarSystem?.constants?.TARGET_DAY_LENGTH_SECONDS || 1440) / 24; // Read the normal calendar duration, never the variable dev speed.
  let storySeconds = 0; // Build the cumulative beat boundaries once, not in the NPC or rendering loop.
  const STORY_BEAT_ENDS = Object.freeze(STORY.map(line => storySeconds += Math.max(2.5, line.trim().split(/\s+/).length * 60 / 250 + .25)));
  const STORY_END = STORY_START + storySeconds / STORY_SECONDS_PER_HOUR; // Handoff to the band at approximately 18:54 with the normal 60-second hour.
  const SHARED_FEAST_IDS = new Set(['gorkunash','five_blossoms']); // Both feasts share serving, social rewards and dance behavior.
  function sharedFeast() { return SHARED_FEAST_IDS.has(festival()?.id); }
  function socialGathering() { return sharedFeast() || festival()?.id === 'hachutukara'; } // Shared music/dance only; meals remain exclusive to the two feasts.
  function feastServiceId() { return festival()?.id === 'five_blossoms' ? 'five-blossoms-feast' : 'gorkunash-feast'; }
  function festival() { return window.FestivalCalendar.current(); }
  function year() { return window.CalendarSystem.aotYearNumber(); }
  function day() { return year() * 336 + window.FestivalCalendar.ordinal(window.CalendarSystem.monthNumber(), window.CalendarSystem.dayOfMonth()) - 1; }
  function contestYear() {
    const currentYear=year(), start=window.FestivalPotluckContest?.dates?.(currentYear)?.startDay;
    // If a moved seven-day festival straddles New Year, retain its starting year's claim.
    return Number.isFinite(start)&&day()<start&&festival()?.id==='gorkunash'?currentYear-1:currentYear;
  }
  function eventKey(f = festival()) { return f ? `${f.id==='gorkunash'?contestYear():year()}:${f.id}` : ''; }
  function claims(f = festival()) { return state.claims[eventKey(f)] || {}; }
  function claimed(key, f) { return !!claims(f)[key]; }
  function mark(key, value = true, f = festival()) { (state.claims[eventKey(f)] ||= {})[key] = value; }
  function commit(message, alreadySaved = false) {
    deps.refresh?.();
    if (!alreadySaved) deps.save?.();
    window.EffectBuffBar?.refresh(true);
    window.FestivalProps?.refreshFeast?.(); // Immediately reveal the contributed sixth stew pot without rebuilding the town.
    if (message) deps.toast?.(message, true);
    return { ok: true, message };
  }
  function fail(message) { lastError = message; deps?.toast?.(message, false); return { ok: false, message }; }
  const FESTIVAL_MAX_FAVOR = 19.2; // Stardew's 120/250-heart best Luau response, at Hobunji's 40 Favor per heart.
  const FESTIVAL_FUN_PER_FAVOR = 5; // Festival Fun's social feedback converts continuously to Favor overnight.
  const GORKUNASH_MAX_FUN = FESTIVAL_MAX_FAVOR * FESTIVAL_FUN_PER_FAVOR; // Maximum seven-day per-NPC participation reward, 0.48 hearts.
  const GORKUNASH_MEAL_FUN = GORKUNASH_MAX_FUN / (7 * 10); // Ten shared portions on each of seven festival days reach precisely 19.2 Favor.
  const GORKUNASH_SOCIAL_FUN_PER_SECOND = .12; // Dancing/music takes sustained participation rather than finishing the weekly reward in seconds.
  const CUP_KEY = 'festival_cup', CUP_SWIGS = 4, CUP_FUN_PER_SWIG = .5; // Small keg contribution shares the same seven-day cap.
  const CUP_DEF = Object.freeze({ key:CUP_KEY, icon:'🍺', label:'Festival Airag', tags:Object.freeze(['Alcohol','Airag']), swigsPerBottle:CUP_SWIGS, spriteIcon:'festival-cup.png', noGift:true }); // Airag is the mildest authored spirit tier; the same strength table as bottled drink applies.
  const FOOD_PORTION_HOURS = 4; // Each festival bite adds four in-game hours of meal buffs.
  const FULLNESS_DURATION_HOURS = 24; // Fullness remains a separate 24-hour effect, independent of meal-buff portions.
  const MAX_FOOD_PORTIONS = 10; // Bowl capacity, independent meal-duration cap, and fullness stack limit.
  const FOOD_EFFECT_ICONS = { strength:'💪',fortitude:'🛡️',vigor:'⚡',speed:'🏃',perception:'👁️',combat:'⚔️',farming:'🌾',fishing:'🎣',foraging:'🌿',cooking:'🍲',mining:'⛏️' }; // HUD fallback symbols for the cooking-system meal effects.
  function worldHour() { return day() * 24 + (Number(window.CalendarSystem?.getHour?.()) || 0); } // Used for the calendar-based festival meal and fullness windows.
  function validGatheringHours(start, end) {
    return Number.isFinite(start) && start >= 0 && start < 24
      && Number.isFinite(end) && end >= 0 && end <= 24 && start !== end;
  }
  function festivalHours() {
    const current = festival(); // A gathering window never closes shops on an ordinary day.
    if (!current) return false;
    const hour = Number(window.CalendarSystem?.getHour?.()); // Civil time shared by attendance and shop access.
    const start = Number(current.gatheringHours?.start ?? 15); // Optional per-festival civil hours, inclusive at opening.
    const end = Number(current.gatheringHours?.end ?? 1); // Exclusive end releases the normal shopkeeper schedule immediately.
    if (!Number.isFinite(hour) || hour < 0 || hour >= 24 || !validGatheringHours(start, end)) return false;
    return start < end ? hour >= start && hour < end : hour >= start || hour < end;
  }
  function gatheringHoursLabel() {
    const current = festival(); // UI and diagnostics show the same configured window that controls shop access.
    if (!current) return 'No gathering scheduled';
    const start = Number(current.gatheringHours?.start ?? 15), end = Number(current.gatheringHours?.end ?? 1); // Display-only civil-hour boundaries.
    if (!validGatheringHours(start, end)) return 'No gathering scheduled';
    const format = value => { // Formatting is used only in menus and copied diagnostics, outside the frame loop.
      const minutes = Math.round(value * 60); // Preserve authored half-hour and minute boundaries.
      return `${String(Math.floor(minutes / 60)).padStart(2,'0')}:${String(minutes % 60).padStart(2,'0')}`;
    };
    return `${format(start)}–${format(end)}`;
  }
  function shopsClosedFor(rec) {
    return !!rec && HOME_IDS.has(rec.homeId) && !rec.visitorPresence
      && !deps?.isFestivalSuspended?.() && festivalHours();
  }
  function isRomanceable(rec) {
    return !!rec && !rec.isChild && (rec.relationship?.canDate === true
      || (window.SCRATCHBONES_CONFIG?.game?.romance?.likes?.[rec.id] || []).length > 0);
  }
  function contestIngredients(definition, stars, freeze = false) {
    const exact = Array.isArray(definition?.festivalIngredientQuality) && definition.festivalIngredientQuality.length;
    const entries = (exact ? definition.festivalIngredientQuality : (Array.isArray(definition?.ingredientKeys)?definition.ingredientKeys:[]).map(key=>({key,stars}))).filter(item=>item&&typeof item.key==='string'&&item.key); // Legacy dishes know their ingredient keys but not their input tiers.
    const recipe = window.HobunjiCookingData?.recipes?.find(item=>item.id === definition?.recipeId); // Restore structural/no-buff slot rules for old cooked item definitions.
    const orderedSlots = recipe?.slots?.length === entries.length ? recipe.slots : null;
    const ingredients = entries.map((item,index) => {
      const slot = recipe?.slots?.find(candidate => candidate.id === item.slotId) || orderedSlots?.[index];
      return {key:item.key,stars:item.stars,slotId:item.slotId || slot?.id,
        rarityMultiplier:Number.isFinite(Number(item.rarityMultiplier)) && item.rarityMultiplier != null && Number(item.rarityMultiplier) >= 1
          ? Number(item.rarityMultiplier) : freeze ? window.FestivalPotluckContest?.ingredientRarity?.(item.key,deps?.getItemDefs?.()) : undefined, // Retain the cook-time rarity factor from PR #1573 when restoring festival meal provenance.
        processingMultiplier:item.processingMultiplier ?? (freeze ? window.FestivalPotluckContest?.processingMultiplier?.(item.key,deps?.getItemDefs?.()) : undefined),
         contributesEffects:typeof item.contributesEffects === 'boolean' ? item.contributesEffects : slot?.contributesEffects !== false};
    }); // True input-star data is preserved, and the original cooking recipe decides whether each ingredient grants a buff.
    return {ingredients,estimated:!exact,
      estimatedEffects:ingredients.some((item,index)=>entries[index]?.contributesEffects === undefined &&
        !(entries[index]?.slotId || orderedSlots))}; // Warn when the original slot's behavior cannot be reconstructed.
  }
  function createContest(contestYear,legacy=false) {
    const rules=window.FestivalPotluckContest;
    if(!rules||deps?.isContestReady?.()===false)return null; // Wait for the authoritative roster, not the first visible avatar.
    residentCacheAt=-Infinity; // The readiness edge can occur inside the ordinary two-second cache window.
    const guests=residents();
    if(!guests.length)return null;
    const days=rules.buildDays(guests,contestYear,deps?.getItemDefs?.()||{});
    const rivalCount=Math.min(6,new Set(guests.map(rec=>rec.id)).size); // Actual unique cooks, including small authored towns.
    if(!rules.validDays(days,rivalCount))return null;
    return {...rules.dates(contestYear,legacy?{}:null),days,rivalCount,entry:null,rewarded:false,favorAwarded:false};
  }
  function contestData(persist=true) {
    const startingYear=contestYear(), key=startingYear+':gorkunash'; // Stable annual member identity.
    const existing=state.potluckContests[key];
    if(existing){
      if(existing.entry||state.claims[key]?.potluck||existing.rewarded||existing.favorAwarded)return existing; // Avoid date work for a locked annual entry.
      const currentDates=window.FestivalPotluckContest.dates(startingYear);
      // A calendar edit may move an unentered competition; never alter a submitted result.
      if(!existing.entry&&!state.claims[key]?.potluck&&!existing.rewarded&&!existing.favorAwarded&&existing.startDay!==currentDates.startDay){
        Object.assign(existing,currentDates);
        feastCache=null;
        potluckFeastRefreshPending=true;
        if(persist)deps?.save?.();
      }
      return existing;
    }
    const created=createContest(startingYear);
    if(!created)return null;
    state.potluckContests[key]=created;
    potluckFeastRefreshPending=true;
    if(persist)deps?.save?.();
    return created;
  }
  function archiveContestProgress(event,contest) {
    const claim=state.claims[event]?.potluck; // Only new-format claims own a redundant contest archive.
    if(!claim?.contestArchive)return;
    Object.assign(claim.contestArchive,{favorAwarded:!!contest.favorAwarded,rewarded:!!contest.rewarded,
      favorRecipients:contest.favorRecipients?.slice(),favorPaid:contest.favorPaid?.slice()});
  }
  function recoverPotluckEntries() {
    if (!potluckRecoveryPending || !deps || !window.FestivalPotluckContest) return;
    const defs = deps.getItemDefs?.() || {};
    let changed = false;
    let retry = false;
    for (const [event, annualClaims] of Object.entries(state.claims)) {
      const match = /^(\d+):gorkunash$/.exec(event);
      const donated = annualClaims?.potluck;
      if (!match || !donated) continue;
      const existing=state.potluckContests[event];
      const archive=donated.contestArchive;
      const rules=window.FestivalPotluckContest;
      const archivedRoster=archive&&rules.validDays(archive.days,archive.rivalCount);
      // Recover only an exact archived roster when the original is missing or structurally invalid.
      if(archivedRoster&&(!existing||!rules.validDays(existing.days,existing.rivalCount))){
        const restored=JSON.parse(JSON.stringify(archive));
        state.potluckContests[event]={...restored,...rules.dates(Number(match[1]),archive),
          entry:existing?.entry||donated.entry||null,
          rewarded:!!(existing?.rewarded||archive.rewarded),
          favorAwarded:!!(existing?.favorAwarded||archive.favorAwarded),
          favorRecipients:existing?.favorRecipients||archive.favorRecipients,
          favorPaid:[...new Set([...(existing?.favorPaid||[]),...(archive.favorPaid||[])])]};
        changed=true;
      }
      const current = state.potluckContests[event]; // A valid surviving roster may still have older payout metadata than its redundant claim.
      if (archivedRoster && current) {
        const rewarded = !!(current.rewarded || archive.rewarded);
        const favorAwarded = !!(current.favorAwarded || archive.favorAwarded);
        const favorRecipients = current.favorRecipients || (Array.isArray(archive.favorRecipients) ? [...new Set(archive.favorRecipients.filter(id=>typeof id==='string'))] : undefined);
        const favorPaid = [...new Set([...(current.favorPaid || []), ...(Array.isArray(archive.favorPaid) ? archive.favorPaid.filter(id=>typeof id==='string') : [])])];
        const different = (a,b) => JSON.stringify(a) !== JSON.stringify(b);
        const paid = favorPaid.length || current.favorPaid || Array.isArray(archive.favorPaid) ? favorPaid : undefined;
        if (current.rewarded !== rewarded || current.favorAwarded !== favorAwarded ||
            different(current.favorRecipients,favorRecipients) || different(current.favorPaid,paid) ||
            archive.rewarded !== rewarded || archive.favorAwarded !== favorAwarded ||
            different(archive.favorRecipients,favorRecipients) || different(archive.favorPaid,paid)) {
          Object.assign(current,{rewarded,favorAwarded,favorRecipients,favorPaid:paid});
          archiveContestProgress(event,current); // Persist the monotonic union back to both copies; never replay a recorded payout.
          changed = true;
        }
      }
      if(current?.entry)continue;
      const definition = defs[donated.key];
      const archived=donated.entry?.key===donated.key&&Number.isFinite(donated.entry.score)?donated.entry:null;
      if (!archived&&!definition?.isCookedFood) { retry = true; continue; } // Cooking definitions hydrate after festivals; retry rather than saving a guessed score.
      let contest = state.potluckContests[event];
      if (!contest) {
        if(archive){retry=true;continue;} // Never substitute new opponents for a missing or corrupt exact archive.
        contest=createContest(Number(match[1]),true);
        if(!contest){retry=true;continue;}
        Object.assign(contest,window.FestivalPotluckContest.dates(Number(match[1]),donated));
        contest.favorAwarded=donated.favorRewardVersion!==1; // Legacy entry Favor was already paid.
        state.potluckContests[event]=contest;
      }
      if(archived){contest.entry=JSON.parse(JSON.stringify(archived));changed=true;continue;}
      const snapshot = contestIngredients(definition,donated.stars); // Recover legacy donations without rewriting their recorded contest result.
      contest.entry = { key:donated.key,stars:donated.stars,label:definition.label || donated.key,
        score:window.FestivalPotluckContest.scoreCooked(definition,donated.stars,defs),
        ingredients:snapshot.ingredients,estimatedQuality:snapshot.estimated,
        estimatedEffects:snapshot.estimatedEffects,foodEffects:window.CookingSystem?.normalizeFoodEffects?.(definition.foodEffects) || {...(definition.foodEffects||{})} };
      changed = true;
    }
    potluckRecoveryPending = retry;
    if(changed){feastCache=null;potluckFeastRefreshPending=true;deps.save?.();} // One save after recovery, including overdue claims from previous civil years.
  }
  const BLOSSOM_DISHES = Object.freeze([ // The same seven real serving-pot positions stay filled for all seven festival days.
    {id:'petal-roots',label:'Five Blossom Root Medley',keys:['heftroot','ongyums','garlink','greenMustard']},
    {id:'rain-chowder',label:'Returning-Rain Fish Chowder',keys:['riverFish','puktukMilk','needlegrain','garlink']},
    {id:'garden-eggs',label:'Garden Egg Scramble',keys:['nelkEggs','greenMustard','blackMustard','garlink']},
    {id:'hearth-pot',label:'Highland Hearth Pot',keys:['nelkMeat','heftroot','voorgAssMilk','needlegrainFlour']},
    {id:'spring-noodles',label:'Blossom Garden Noodles',keys:['needlegrainFlour','ongyums','greenMustard','travelSpice']},
    {id:'sweet-harvest',label:'Sweet Harvest Porridge',keys:['redberryJam','puktukMilk','needlegrain']},
    {id:'shared-roast',label:'Seven-Hearth Festival Roast',keys:['smokedMeat','nelkMeat','heftroot','cloudSaffron']},
  ]);
  function blossomsMenu() {
    const defs = deps?.getItemDefs?.() || {}; // Ingredient-quality buffs use the same canonical cooking rules as Gorkunash.
    const key = 'five_blossoms:' + Object.keys(defs).length; // Refresh after item definitions load; not on every game frame.
    if (feastCache?.key === key) return feastCache.menu;
    const menu = BLOSSOM_DISHES.map(dish => {
      const ingredients = dish.keys.map(key => ({key,stars:3,contributesEffects:true}));
      return {id:'blossoms:'+dish.id,label:dish.label,dish:dish.label,owner:'Town cooks',icon:'🍲',ingredients,
        foodEffects:window.FestivalPotluckContest?.mealEffects?.(ingredients,defs) || {}};
    });
    feastCache = {key,menu};
    return menu;
  }
  function feastMenu() {
    if (festival()?.id === 'five_blossoms') return blossomsMenu();
    if (festival()?.id !== 'gorkunash') return [];
    recoverPotluckEntries();
    const contest = contestData();
    if (contest?.entry && (!Array.isArray(contest.entry.ingredients) ||
        contest.entry.ingredients.some(item=>!item||typeof item.contributesEffects !== 'boolean') ||
        contest.entry.foodEffects === undefined)) {
      const entry = contest.entry; // Upgrade entries saved by earlier versions of this PR without rerolling their contest totals.
      const definition = deps?.getItemDefs?.()?.[entry.key] || {};
      const source = Array.isArray(entry.ingredients) && entry.ingredients.length
        ? {...definition,festivalIngredientQuality:entry.ingredients} : definition;
      const snapshot = contestIngredients(source,entry.stars);
      entry.ingredients = snapshot.ingredients;
      entry.estimatedQuality = entry.estimatedQuality ?? snapshot.estimated;
      entry.estimatedEffects = snapshot.estimatedEffects;
      entry.foodEffects ||= {...(definition.foodEffects || {})}; // An older saved contest entry may not have persisted its exact buff payload.
      entry.foodEffects = window.CookingSystem?.normalizeFoodEffects?.(entry.foodEffects) || entry.foodEffects; // Retire legacy Clarity before this contest meal is reused.
      deps?.save?.();
    }
    const offset=Math.max(0,Math.min(6,day()-(contest?.startDay ?? window.FestivalPotluckContest?.dates(contestYear()).startDay ?? day())));
    const key = day() + ':' + (contest ? 'roster' : 'loading') + ':' + (contest?.entry?.key || 'none');
    if (feastCache?.key === key && feastCache.contest === contest) return feastCache.menu;
    const days=contest?.days||[]; // No invented rivals during initial loading.
    const defs = deps?.getItemDefs?.() || {};
    const dishes = (days[offset] || []).slice(0,6).filter(dish=>dish&&typeof dish==='object').map(dish => ({
      ...dish, ingredients:dish.ingredients || [],
      foodEffects:window.CookingSystem?.normalizeFoodEffects?.(window.FestivalPotluckContest?.mealEffects?.(dish.ingredients,defs) || dish.foodEffects) || dish.foodEffects || {},
    })); // Recalculate legacy saved NPC buffs with the canonical quality/processing rules, once per day.
    while(dishes.length<6)dishes.push({id:'reserved',label:contest?'No competing dish':'Contest loading',owner:'Town',dish:'Empty pot',icon:'🍲',score:0,ingredients:[],foodEffects:{}});
    const entry = contest?.entry;
    const definition = entry && deps?.getItemDefs?.()?.[entry.key];
    dishes.push(entry ? { id:'player:' + entry.key,label:"Your " + entry.label,owner:'You',dish:entry.label,
      icon:definition?.icon || '🍲',score:entry.score,
      ingredients:entry.ingredients || definition?.festivalIngredientQuality || [],
      estimatedQuality:!!entry.estimatedQuality,estimatedEffects:!!entry.estimatedEffects,
      foodEffects:window.CookingSystem?.normalizeFoodEffects?.(entry.foodEffects || definition?.foodEffects) || {...(entry.foodEffects || definition?.foodEffects || {})} }
      : { id:'reserved',label:'Your contest entry (empty)',owner:'You',dish:'Awaiting entry',
        icon:'🍲',score:0,foodEffects:{},ingredients:[] });
    feastCache = { key,contest,menu:dishes };
    return dishes;
  }
  function feastDishDetails(index) {
    const dishes = feastMenu(); // A bounded, saved seven-pot menu rather than another recipe or item catalog search.
    const safeIndex = Number(index);
    if (!Number.isInteger(safeIndex) || safeIndex < 0 || safeIndex >= dishes.length) return null;
    const meal = dishes[safeIndex];
    if (!meal) return null;
    return { ...meal, index:safeIndex,
      ingredientDetails:window.FestivalPotluckContest?.ingredientBreakdown?.(meal.ingredients,deps?.getItemDefs?.() || {}) || [] };
  }
  function contestStandings() {
    if (festival()?.id !== 'gorkunash') return null; // Noncompetitive Five Blossoms and other festivals never generate an unrelated contest.
    const record = contestData();
    if (!record) return null;
    const visibleDay=Math.min(7,Math.max(1,day()-record.startDay+1)); // Current scoreboard cannot reveal future festival entries.
    const rivals=record.days.slice(0,visibleDay).flat().filter(meal=>meal&&Number.isFinite(meal.score));
    const champion = rivals.reduce((best,entry)=>entry.score > (best?.score ?? -1) ? entry : best,null);
    return { entry:record.entry, strongest:champion,
      winning:record.entry ? record.entry.score >= (champion?.score || 0) : false,
      rewarded:record.rewarded,day:visibleDay,remainingDays:7-visibleDay,rosterValid:window.FestivalPotluckContest.validDays(record.days,record.rivalCount),boundsViolations:record.days.flat().filter(meal=>meal?.boundsMet===false).length };
  }
  function currentFullness() {
    const full = state.fullness || {stacks:0,expiresHour:0,durationHours:FULLNESS_DURATION_HOURS};
    return worldHour() < full.expiresHour ? Math.max(0,Math.min(10,Number(full.stacks)||0)) : 0;
  }
  function foodDurationEntries() {
    const now = worldHour(); // Festival food effects use the same pausable calendar clock as ordinary cooked meals.
    return (state.feastBuffs || []).filter(entry => entry.expiresHour > now).map(entry => ({
      key:`festival-meal:${entry.id}`,label:entry.label,icon:entry.icon||'🍲',
      sourceLabel:entry.festivalId === 'five_blossoms' ? 'Five Blossoms meal' : 'Gorkunash meal',kind:'boon',stacks:entry.portions,
      durationS:FOOD_PORTION_HOURS*MAX_FOOD_PORTIONS*3600,remainingS:(entry.expiresHour-now)*3600,
      fractionLabel:`${Math.ceil(entry.expiresHour-now)}h/${FOOD_PORTION_HOURS*MAX_FOOD_PORTIONS}h`,
       description: Object.entries(window.CookingSystem?.normalizeFoodEffects?.(entry.foodEffects) || entry.foodEffects || {}).map(([key, amount]) => `+${amount} ${window.CookingSystem?.effectLabel?.(key) || key} food stacks`).join(', ') || 'Festival meal food benefits remain active until the timer expires.',
    })).concat(currentFullness() ? [{
      key:'festival-fullness',label:'Fullness',icon:'🥣',kind:'bane',sourceLabel:state.fullness?.festivalId === 'five_blossoms' ? 'Five Blossoms' : 'Gorkunash',
      description:'You are too full to eat more festival servings; fullness wears off over a full in-game day.',
       stacks:currentFullness(),durationS:FULLNESS_DURATION_HOURS*3600,remainingS:Math.max(1,(state.fullness.expiresHour-worldHour())*3600),
    }] : []);
  }
  function festivalFoodStacks(effectKey) {
    const now=worldHour(); // Festival meal bonuses expire only as the in-game calendar advances.
    const canonical = window.CookingSystem?.canonicalFoodEffectKey?.(effectKey) || effectKey; // Reuse food-effect migration instead of creating a festival-only Clarity buff.
    return (state.feastBuffs||[]).filter(entry=>entry.expiresHour>now).reduce((total,entry)=>{
      const effects = window.CookingSystem?.normalizeFoodEffects?.(entry.foodEffects) || entry.foodEffects || {}; // Saved and current festival meals both use canonical Perception stacks.
      return total+(Number(effects[canonical])||0);
    },0);
  }
  function festivalBowl() { return heldBowl ? { ...heldBowl } : null; }
  function festivalCup() { return heldCup ? { ...heldCup } : null; }
  // The one temporary vessel currently shown in the player's hand (cup or bowl), in the held-item shape game.js renders.
  function heldVessel() {
    if (heldCup) return { key:CUP_KEY, icon:CUP_DEF.icon, label:CUP_DEF.label, spriteIcon:CUP_DEF.spriteIcon };
    if (heldBowl) return { key:'festival_bowl', icon:'🥣', label:heldBowl.meal?.label || 'Festival Bowl', spriteIcon:'festival-bowl.png' };
    return null;
  }
  function vesselDef(key) {
    if (key === CUP_KEY) return { key, icon:CUP_DEF.icon, label:CUP_DEF.label, spriteIcon:CUP_DEF.spriteIcon };
    return key === 'festival_bowl' ? { key, icon:'🥣', label:'Meal Bowl', spriteIcon:'festival-bowl.png' } : null;
  }
  function discardFestivalBowl(reason = 'equipment-changed') {
    if(!heldBowl && !seatedMeal && !heldCup)return false;
    heldBowl=null; heldCup=null; seatedMeal=null;
    deps?.cancelFestivalDrink?.(); // Removes the short-lived serving sprite immediately when drawing equipment.
    deps?.refresh?.();
    window.__farmLog?.(`[festival] Temporary bowl/cup put away: ${reason}`, 'items');
    return true;
  }
  function aimedServingObject() {
    const target = window.FurnitureTableSystem?.aimedService?.(deps?.getArea?.(), deps?.getAimPosition?.()); // Actual furniture surface target, shared with ordinary world input.
    return sharedFeast() && target?.entry.record.serviceId === feastServiceId() ? target : null;
  }
  function potIndexAtAim() { const target = aimedServingObject(); return target?.placement.service.kind === 'meal' ? Number(target.placement.service.index) : -1; }
  function isDiningSeat(col, row) { return !!window.FurnitureTableSystem?.tableForSeat?.(deps?.getArea?.(), { col, row }); }
  function seatedMealAction() {
    if(deps?.isPlayerSeated?.()===false)return null;
    if(!heldBowl?.meal || !heldBowl.uses || heldBowl.festivalId !== festival()?.id || !sharedFeast() || !festivalHours())return null;
    return {icon:'🥣',label:seatedMeal?'Stop eating':`Eat ${heldBowl.meal.label}`,action:'obj_eat_meal',style:'secondary',allowed:true,swigFraction:`${heldBowl.uses}/${MAX_FOOD_PORTIONS}`};
  }
  function toggleSeatedMeal() {
    if(seatedMeal){seatedMeal=null;return commit('Finished eating for now.');}
    if(!heldBowl?.meal||!heldBowl.uses||heldBowl.festivalId!==festival()?.id||!sharedFeast()||!festivalHours()||deps?.isPlayerSeated?.()===false)
      return fail('Sit on a chair with a filled bowl to eat.');
    if(currentFullness()>=MAX_FOOD_PORTIONS)return fail('You are already full.');
    seatedMeal={nextAt:0,animating:false}; // The existing drink pose animation commits each individual bite, not the action-button tap.
    return commit('Eating from the bowl.');
  }
  // The keg hands out a free, already-filled cup whenever asked; a held cup is simply topped up again.
  function takeOrRefillCup() {
    registerCupProvider();
    if (festival()?.id!=='gorkunash'||!festivalHours()) return fail('The keg is closed.');
    if (heldBowl||seatedMeal) discardFestivalBowl('took-a-cup'); // One vessel in hand at a time.
    const refill = !!heldCup;
    heldCup = { swigs:CUP_SWIGS, capacity:CUP_SWIGS, selectedItemKey:heldCup?.selectedItemKey ?? (deps?.getActiveItemKey?.()||'') };
    deps?.equipFestivalBowl?.();
    return commit(refill ? `Topped up your cup (${CUP_SWIGS}/${CUP_SWIGS}). The keg is free.` : `Took a cup of ${CUP_DEF.label} (${CUP_SWIGS}/${CUP_SWIGS}). Refill whenever you like; offer swigs to share the fun.`);
  }
  function bowlPileInReach() { return aimedServingObject()?.placement.service.kind === 'bowls'; }
  function takeFestivalBowl() {
    if (!sharedFeast()||!festivalHours()||!bowlPileInReach()) return fail('Aim at the stack of bowls to take one.');
    discardFestivalBowl('new-bowl');
    heldBowl={meal:null,uses:0,capacity:MAX_FOOD_PORTIONS,festivalId:festival().id,selectedItemKey:deps?.getActiveItemKey?.()||''};
    deps?.equipFestivalBowl?.();
    return commit('Picked up a bowl. Aim at a serving pot to fill it.');
  }
  function fillFestivalBowl(index) {
    if (!sharedFeast()||!festivalHours()||!heldBowl||heldBowl.festivalId!==festival()?.id||potIndexAtAim()!==index) return fail('Hold a festival bowl beside the feast table.');
    const meal=feastMenu()[index];
    if (!meal || meal.id === 'reserved') return fail('That pot is waiting for your contest entry.');
    const selectedItemKey=heldBowl.selectedItemKey;
    heldBowl={meal,uses:MAX_FOOD_PORTIONS,capacity:MAX_FOOD_PORTIONS,festivalId:festival().id,selectedItemKey};
    return commit(`Filled the bowl with ${meal.label} (10/10 portions).`);
  }
  function eatFestivalBowl() {
    if (!heldBowl?.meal||heldBowl.uses<1||heldBowl.festivalId!==festival()?.id||!sharedFeast()||!festivalHours()||deps?.isPlayerSeated?.()===false) return fail('Sit on a chair with a filled bowl.');
    if (currentFullness()>=MAX_FOOD_PORTIONS) return fail('You are full. The fullness effect fades 24 in-game hours after its first serving.');
    const meal=heldBowl.meal;
    const now=worldHour(); // Every serving transfers all active meal-buff time to the newly eaten food.
    const activeBuffs=(state.feastBuffs||[]).filter(entry=>entry.expiresHour>now);
    const remainingHours=activeBuffs.reduce((total,entry)=>total+Math.max(0,entry.expiresHour-now),0);
    const hours=Math.min(MAX_FOOD_PORTIONS*FOOD_PORTION_HOURS,remainingHours+FOOD_PORTION_HOURS);
    state.feastBuffs=[{ id:meal.id,festivalId:festival().id,label:meal.label,icon:meal.icon,foodEffects:meal.foodEffects,portions:Math.max(1,Math.min(MAX_FOOD_PORTIONS,Math.ceil(hours/FOOD_PORTION_HOURS))),expiresHour:now+hours }];
    if (!currentFullness()) state.fullness={stacks:0,festivalId:festival().id,expiresHour:worldHour()+FULLNESS_DURATION_HOURS,durationHours:FULLNESS_DURATION_HOURS};
    state.fullness.stacks++;
    heldBowl.uses--;
    if (!heldBowl.uses){heldBowl={meal:null,uses:0,capacity:MAX_FOOD_PORTIONS,festivalId:festival().id,selectedItemKey:heldBowl.selectedItemKey};seatedMeal=null;}
    const dinerSeat=deps?.getPlayerSeatedSeat?.(); // Normal seating feeds the shared table member array.
    const table=window.FurnitureTableSystem?.tableForSeat?.(deps.getArea(), dinerSeat);
    const diners=table ? (window.FurnitureTableSystem.members(deps.getArea(), table.id) || []).filter(member=>member.id!=='player') : [];
    let companions = 0; // A partner receives at most ten rewarded portions per civil day, across every table and bowl.
    for (const id of new Set(diners.map(member => member.id).filter(Boolean))) {
      const key = eventKey() + ':' + day() + ':' + id; // Saved per-day serving ledger blocks fullness-expiry or seat-switch exploits.
      const count = Math.min(MAX_FOOD_PORTIONS, Number(state.festivalMealPortions[key]) || 0);
      if (count >= MAX_FOOD_PORTIONS) continue;
      state.festivalMealPortions[key] = count + 1;
      addFestivalFun(id, GORKUNASH_MEAL_FUN);
      companions++;
    }
    return commit(meal.label + ': +' + FOOD_PORTION_HOURS + ' in-game hours of meal effects; fullness ' + currentFullness() + '/10; ' + companions + ' tablemates share a serving.');
  }
  function addFestivalFun(id,amount) {
    if (!id || !Number.isFinite(amount) || amount <= 0 || !socialGathering()) return 0; // Event-scoped eligibility remains self-contained for social gain feedback.
    const key = eventKey() + ':' + id; // Event-scoped cap lets every NPC earn independently across seven days.
    const earned = Math.max(0, Number(state.festivalFunEarned[key]) || 0);
    const credited = Math.min(amount, Math.max(0, GORKUNASH_MAX_FUN - earned)); // Buffet, dance/music and keg share one participation budget.
    if (credited <= 0) return 0;
    state.festivalFunEarned[key] = earned + credited;
    state.festivalFun[id] = (Number(state.festivalFun[id]) || 0) + credited;
    window.WorldPopupText?.queueSocialGain?.('festivalFun',credited,id);
    return credited;
  }
  function settleFestivalFun(force = false) {
    if (!deps || !window.CalendarSystem?.isInitialized?.() || typeof window.DialogueContent?.adjustNpcFavor !== 'function') return; // Keep earned Fun pending until the Favor service is hydrated; never erase an unpaid social reward.
    const today = day();
    if (!Number.isFinite(state.funDay)) { state.funDay=today; return; }
    if (today<=state.funDay && !force) return;
    const awarded = []; // Permanent Favor follows the same overnight conversion without losing sub-heart Festival Fun.
    // Index the saved per-event ledger once, not once per guest. Civil festival order is not alphabetical.
    const earnedByNpc = new Map();
    for (const key of Object.keys(state.festivalFunEarned)) {
      const id = key.slice(key.lastIndexOf(':')+1);
      if (!Object.hasOwn(state.festivalFun,id)) continue;
      if (!earnedByNpc.has(id)) earnedByNpc.set(id,[]);
      earnedByNpc.get(id).push(key);
    }
    for (const [id, raw] of Object.entries(state.festivalFun || {})) {
      const events = earnedByNpc.get(id) || [];
      if (!events.length && socialGathering()) {
        const event=eventKey()+':'+id; // Migration of older saves with pending Fun but no event ledger.
        state.festivalFunEarned[event]=Math.min(GORKUNASH_MAX_FUN,Math.max(0,Number(raw)||0));
        events.push(event);
      }
      if (!events.length) {
        const points=Math.round(Math.max(0,Number(raw)||0)/FESTIVAL_FUN_PER_FAVOR*10000)/10000;
        if(points>0){giveFavor(id,points,'fun_rollover');awarded.push(id+' +'+points+' Favor');}
      }
      for (const event of events) {
        const paid = Math.max(0, Number(state.festivalFunPaid[event]) || 0);
        const earned = Math.max(0, Number(state.festivalFunEarned[event]) || 0);
        const total = Math.round(earned / FESTIVAL_FUN_PER_FAVOR * 10000) / 10000;
        const points = Math.round(Math.max(0,total-paid)*10000)/10000;
        if (points>0) { giveFavor(id,points,'fun_rollover'); state.festivalFunPaid[event]=total; awarded.push(id+' +'+points+' Favor'); }
      }
      delete state.festivalFun[id];
    }
    state.funDay = today;
    if (awarded.length) commit('Festival Fun converted overnight: ' + awarded.join(', ') + '.');
  }
  function settleTestRewards() {
    if (!window.HobunjiQuickSave?.festivalStatus?.().active) return false; // Never bypass the overnight payout gate in normal gameplay.
    settleFestivalFun(true); // A festival test may exit before midnight; pay earned Fun once before restoring the real world.
    return true;
  }
  function settlePotluckWinnings() {
    if (!deps || !window.CalendarSystem?.isInitialized?.() || !window.FestivalPotluckContest) return;
    if (potluckRecoveryPending) recoverPotluckEntries(); // Restore an accepted entry before deciding the champion, including older save snapshots.
    for (const [key, contest] of Object.entries(state.potluckContests || {})) {
      const match = /^(\d+):gorkunash$/.exec(key); // This saved seven-day entry is judged only after the gathering ends.
      const rules=window.FestivalPotluckContest;
      if(!match||!contest?.entry||contest.favorAwarded||day()<rules.dates(Number(match[1]),contest).endDay)continue;
      if(!rules.validDays(contest.days,contest.rivalCount)||!Number.isFinite(contest.entry.score)||contest.entry.score<0)continue; // Never settle corrupt/incomplete judging data.
      if(!window.DialogueContent?.adjustNpcFavor||deps.isContestReady?.()===false||!residents().length)continue;
      if(rules.winner(contest.entry,contest.days,contest.rivalCount)){
        if(!contest.favorRecipients){residentCacheAt=-Infinity;contest.favorRecipients=[...new Set(residents().map(rec=>rec.id))];} // Freeze recipients for interruption-safe retries.
        contest.favorPaid ||= [];
        const paid=new Set(contest.favorPaid);
        for(const id of contest.favorRecipients){
          if(paid.has(id))continue;
          try { giveFavor(id,FESTIVAL_MAX_FAVOR,'potluck_win'); }
          catch(error){window.__farmLog?.('[Gorkunash] Favor settlement interrupted: '+String(error),'social');archiveContestProgress(key,contest);deps.save?.();break;}
          contest.favorPaid.push(id); paid.add(id);
        }
        if(contest.favorRecipients.some(id=>!paid.has(id)))continue;
        contest.favorAwarded=true;
        archiveContestProgress(key,contest);
        commit('Gorkunash potluck champion! +'+FESTIVAL_MAX_FAVOR+' Favor with each resident.');
      }else{contest.favorAwarded=true;archiveContestProgress(key,contest);deps.save?.();}
    }
  }
  function danceStartMessage() {
    const code=window.FestivalWheelDanceRuntime?.diagnostics?.()?.lastStartFailure?.code; // Report the real start gate instead of attributing every failure to room.
    if(code==='too-far')return 'Come a little closer to your dance partner.';
    if(code==='different-floor-height')return 'Stand on the same level as your dance partner.';
    if(code==='camera-busy')return 'Finish the current camera scene before dancing.';
    if(code==='already-dancing')return 'Finish your current dance first.';
    if(code==='anatomical-reach'||code==='invalid-rig-scale')return 'The paired pose could not fit these dancers. The dance diagnostics have the details.';
    return 'The dance animation is not ready yet. Please try again in a moment.';
  }
  function beginPairedDance(walker) {
    if(dance)return false;
    const holdTarget={area:walker.area,c:walker.root.position.x-.5,r:walker.root.position.z-.5,pose:'stand'}; // Ordinary NPC planner keeps this partner standing on the original logical tile while the visual roots dance.
    if(!window.FestivalWheelDanceRuntime?.start?.(walker,deps.getPlayerMesh?.()))return false;
    dance={propId:null,event:eventKey(),elapsed:0,targetNpcId:walker.rec.id,awardTime:0,awardedSeconds:0,holdTarget};
    window.HobunjiActivityEvents?.emit?.('dance_together',{npcId:walker.rec.id});
    return true;
  }
  function clearPendingDance() { if(!pendingDance)return; pendingDance=null;window.WorldActionInputClaims?.clearClaims?.('dance-invitation');deps?.refreshActions?.(); }
  function askFestivalDance(walker) {
    const id=walker?.rec?.id;
    if(window.NpcInteractionPolicy?.isSleeping?.(walker))return fail('Let them sleep.'); // Revalidate at execution: a stale wheel must not wake a sleeper into a dance.
    if (!socialGathering()||!festivalHours()||deps?.isFestivalSuspended?.()||!isRomanceable(walker?.rec)
      ||walker.area!=='town'||!walker.root?.position||!deps?.getPlayerTile?.())return fail('Approach someone you would like to dance with.');
    if(dance||pendingDance)return fail('Finish your current dance invitation first.');
    const player=deps.getPlayerTile(), reach=Number(window.SCRATCHBONES_CONFIG?.game?.movement?.npc?.socialInteractionRadiusTiles)||6;
    if(Math.hypot(player.c-walker.root.position.x,player.r-walker.root.position.z)>reach)return fail('Approach your dance partner.');
    const accepted=favorHearts(id)>=3||(favorHearts(id)>=1&&(window.NpcRapport?.get?.(id)||0)>200);
    const response=window.AmbientDialogue?.showSocialResponse || window.AmbientDialogue?.showAlcoholOfferResponse;
    if(!accepted){response?.(walker,{text:'Perhaps another time.',accepted:false,reason:'dance'});return fail('Your invitation was politely declined.');}
    window.SocialActionWheel?.stopDance?.('paired-invitation'); // Transition an existing solo dance into the requested pair.
    if(deps.prepareDance) {
      deps.prepareDance(walker);
      pendingDance={walker,targetNpcId:id,event:eventKey(),remaining:20,settleS:0,followSession:{mode:'follow'},
        waitTarget:{area:walker.area,c:walker.root.position.x-.5,r:walker.root.position.z-.5,pose:'stand'}};
      window.WorldActionInputClaims?.setClaims?.('dance-invitation',['dodge','interactB'].map(actionId=>({actionId,label:'Cancel dance invitation',priority:600,onPress:cancelDance})));
      response?.(walker,{text:'I would be delighted. Let me get ready.',accepted:true,reason:'dance'});
      return commit(`Getting ready to dance with ${walker.rec.name||id}. Dodge or Interact B cancels.`);
    }
    if(!beginPairedDance(walker))return fail(danceStartMessage());
    response?.(walker,{text:'I would be delighted to dance.',accepted:true,reason:'dance'});
    return commit(`Dancing with ${walker.rec.name||id}: ${GORKUNASH_SOCIAL_FUN_PER_SECOND} Festival Fun per completed second while you remain together.`);
  }
  function updateDanceInvitation(elapsed) {
    if(!pendingDance)return;
    const invitation=pendingDance,walker=invitation.walker; // This invitation alone owns the temporary approach target.
    if(eventKey()!==invitation.event||!festivalHours()||deps.isFestivalSuspended?.()||deps.getArea?.()!=='town'||walker.area!=='town'||walker.rec.dead||!walker.root?.parent||deps.isBlocked?.()||window.NpcInteractionPolicy?.isSleeping?.(walker)) {clearPendingDance();return;} // Partner fell asleep while preparing: cancel instead of dancing a lying rig.
    if(deps.socialPaused?.()||document.hidden)return;
    invitation.remaining-=elapsed;invitation.settleS+=elapsed;
    if(invitation.remaining<=0){clearPendingDance();fail(danceStartMessage());return;}
    if(invitation.settleS<.4||deps.canStartDance?.()===false||walker.currentScheduleTarget?.pose==='sit')return;
    const player=deps.getPlayerTile();
    if(Math.hypot(player.c-walker.root.position.x,player.r-walker.root.position.z)>3.5)return;
    if(beginPairedDance(walker)){clearPendingDance();commit(`Dancing with ${walker.rec.name||walker.rec.id}.`);return;}
    const code=window.FestivalWheelDanceRuntime?.diagnostics?.()?.lastStartFailure?.code;
    if(['anatomical-reach','nonuniform-rig-scale','different-floor-height','partner-unavailable'].includes(code)){clearPendingDance();fail(danceStartMessage());}
  }

  function socialOptionsFor(walker) {
    if(window.NpcInteractionPolicy?.isSleeping?.(walker))return []; // Sleepers keep Talk (and spouse Kiss) only; no dance/mask/duel offers.
    const options = socialGathering() && festivalHours() && !deps?.isFestivalSuspended?.() && isRomanceable(walker?.rec) && walker.area==='town'
      ? [{id:'dance-together',icon:'💃',label:'Ask to dance',run:()=>askFestivalDance(walker)}] : []; // Existing dance option remains independent.
    if (maskTradeAvailable(walker) && window.EquipmentPanel?.festivalMaskForTrade?.()) options.push({id:'trade-masks',icon:'🎭',label:'Trade masks',run:()=>tradeMask(walker)});
    if (window.FestivalDuels?.canInvite?.(walker)) options.push({id:'friendly-duel',icon:'⚔️',label:'Invite to duel',run:()=>window.FestivalDuels.challenge(walker)});
    return options;
  }
  function registerActivity(id, handler) { if (id && typeof handler === 'function') { handlers.set(id, handler); return true; } return false; }
  function rawMap() { return deps?.getTownMap?.() || null; }
  function layout() {
    const raw = rawMap(); // Preserve the edited map identity so live reflection invalidates this cache.
    const id = window.MapLayoutSystem?.resolveActiveLayout(raw)?.id || 'default';
    if (!effectiveCache || effectiveCache.raw !== raw || effectiveCache.id !== id) effectiveCache = { raw, id, data: window.MapLayoutSystem?.getEffectiveMapData(raw) };
    return effectiveCache.data;
  }
  function activityProps() { if (festival()?.id === 'hachutukara') return []; return (layout()?.decor || []).filter(p => p.activity?.type && festival()?.activities.includes(p.activity.type)); }
  function propCenter(prop) {
    const size = deps?.getDecorSize?.(prop.key) || {}; // Matches makeDecorativeFurnitureMesh's unrotated placement anchor.
    return { c: prop.col + (size.fw || 1) * .5 + (Number(prop.postX) || 0), r: prop.row + (size.fd || 1) * .5 + (Number(prop.postZ) || 0) };
  }
  function atProp(prop) {
    if (!deps || deps.getArea() !== 'town' || !prop) return false;
    const position = deps.getPlayerTile(); // Same placement offsets as TownZoneBuildings.
    const center = propCenter(prop); // Activity and rendered furniture share exactly one center.
    return Math.hypot(position.c - center.c, position.r - center.r) <= Math.max(1, Math.min(8, Number(prop.activity?.radius) || 2.5));
  }
  function nearestActivity() {
    if (!festival() || deps?.isBlocked?.()) return null;
    const position = deps.getPlayerTile(); // Sort the few activity anchors, never scene-traverse.
    const distance = prop => { const center = propCenter(prop); return Math.hypot(position.c - center.c, position.r - center.r); }; // Use the rendered center for differently sized tables and rugs.
    return activityProps().filter(atProp).sort((a, b) => distance(a) - distance(b))[0] || null;
  }
  const FESTIVAL_MASK_WOOD_IDS = new Set(['amber', 'warm_brown', 'reddish_brown', 'dark_brown', 'gray_brown', 'near_black'].map(shade => 'dye:VARNISH:' + shade)); // Medium-to-dark finishes for generated masks only.
  let classifiedMaskDyes = null; // Reuse catalog classifications across portrait bakes; refresh when catalog or classifier changes.
  function festivalMaskPalette(rec, maskId) {
    const catalog = window.DyeSystem?.getCatalog?.() || window.SCRATCHBONES_CONFIG?.game?.dyes?.catalog || []; // Existing clothing dye catalog.
    const classifier = window.ItemTraits; // Shared gifting color classifier.
    if (!classifier?.resolveHsv || !classifier?.colorTraitsForHsv) return {};
    const liked = new Set([...(rec?.gifts?.liked || []), ...(rec?.gifts?.loved || [])]); // Positive gift tags.
    const avoided = new Set([...(rec?.gifts?.disliked || []), ...(rec?.gifts?.hated || [])]); // Negative gift tags.
    if (classifiedMaskDyes?.catalog !== catalog || classifiedMaskDyes?.classifier !== classifier) {
      classifiedMaskDyes = {catalog,classifier,entries:catalog.filter(dye=>dye.id && dye.hex && !dye.neutral && (dye.group || 'cloth') === 'cloth').map(dye=>({
        dye,traits:classifier.colorTraitsForHsv(classifier.resolveHsv({dyeId:dye.id,hex:dye.hex}))
      })).filter(entry=>entry.traits.length)};
    }
    const allowed = classifiedMaskDyes.entries.filter(entry=>!entry.traits.some(tag=>avoided.has(tag))); // Exclude disliked hue, value or saturation.
    const matching = allowed.filter(entry => entry.traits.some(tag => liked.has(tag))); // Require a liked color tag when available.
    const exact = matching.filter(entry => entry.traits.every(tag => liked.has(tag))); // Prefer fully liked classifications.
    const pool = exact.length ? exact : matching.length ? matching : allowed; // Allow unseeded visitors to participate.
    if (!pool.length) return {};
    const vivid = pool.filter(entry => entry.traits.includes('hot') && entry.traits.includes('bright')); // Vivid fallback only when no positive match exists.
    const candidates = !matching.length && vivid.length ? vivid : pool;
    const chosen = []; // Previously selected layers, used to maximize contrast and avoid duplicates.
    const result = {}; // Render-only appliedDyes.
    const channels = maskId === 'festivalmask_grehlr' ? ['MASK', 'MASK_B', 'MASK_C'] : ['MASK', 'MASK_B']; // Grehlr has an additional authored accent.
    for (const channel of channels) {
      if (channel === 'MASK' && window.ClothingDyeGroups) {
        const finishes = window.ClothingDyeGroups.palette('varnish', catalog).filter(dye => FESTIVAL_MASK_WOOD_IDS.has(dye.id)); // Generated festival wood stays medium-to-dark; painted layers retain gift preferences.
        if (finishes.length) {
          let hash = 2166136261;
          for (const letter of `${year()}:${rec?.id || ''}:${maskId}:${channel}`) hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619);
          const dye = finishes[(hash >>> 0) % finishes.length];
          result[channel] = dye.id;
          chosen.push({ dye, traits: classifier.colorTraitsForHsv(classifier.resolveHsv({ dyeId: dye.id, hex: dye.hex })) || [] });
          continue;
        }
      }
      const unused = candidates.filter(entry => !chosen.includes(entry)); // Prefer distinct dyes.
      const available = unused.length ? unused : candidates;
      const contrast = available.map(entry => ({ entry, score: chosen.reduce((sum, previous) => sum
        + (entry.dye.hueFamilyId !== previous.dye.hueFamilyId ? 2 : 0)
        + (entry.traits.includes('bright') !== previous.traits.includes('bright') ? 1 : 0), 0) })); // Different hues and brightness make masks playful.
      const best = Math.max(...contrast.map(choice => choice.score)); // Highest contrast without relaxing preferences.
      const options = contrast.filter(choice => choice.score === best); // Randomize among equally suitable dyes.
      let hash = 2166136261; // Stable per wearer, year and dye channel; no reroll on portrait rebuild.
      for (const letter of `${year()}:${rec?.id || ''}:${maskId}:${channel}`) hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619);
      const pick = options[(hash >>> 0) % options.length].entry; // Seeded catalog selection.
      chosen.push(pick);
      result[channel] = pick.dye.id;
    }
    return result;
  }
  function festivalMaskId(rec) {
    return `festivalmask_${MASKS[[...rec.id].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % MASKS.length]}`;
  }
  // The authored Winding Roots settings are also a cold-cache fallback: festival gifts and costumes
  // are synchronous, so a pending repository pattern index must not produce an unpatterned mask.
  const FESTIVAL_MASK_PATTERN = Object.freeze({"motifScale":1.11,"motifRotationDeg":0,"tiling":true,"invert":false,"motifThinPx":2,"frameShape":"diamond","frameX":-9.412844473855543,"frameY":7.321108098615682,"frameRotationDeg":43,"frameScale":1.5694130284370735,"meshScale":1.86,"meshRotationDeg":0,"overpassClearanceMultiplier":3,"repoPatternId":"winding_roots","motifUrl":"assets/patterns/motif_winding_roots.png"});
  function festivalMaskWeaving(rec, cosmeticId, gift) {
    let seed = 2166136261; // Stable independent framing for this wearer, year and gift/worn copy.
    for (const letter of `${year()}:${rec.id}:${cosmeticId}:${gift ? 'gift' : 'worn'}:frame`) seed = Math.imul(seed ^ letter.charCodeAt(0), 16777619);
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296); // Local PRNG; never changes gameplay randomness.
    const cached = window.RepoPatternLibrary?.getCachedById?.('winding_roots'); // Prefer the authored settings if the shared catalog is ready.
    const base = { ...FESTIVAL_MASK_PATTERN, ...cached, motifUrl:FESTIVAL_MASK_PATTERN.motifUrl }; // Portable snapshot, not a commit-specific absolute URL.
    const pattern = window.PatternQuickControls?.randomizeFrame?.(base, rnd); // Existing shrink-only scale and full-circle frame rotation.
    if (!pattern) return null;
    const role = cosmeticId === 'festivalmask_gar-wolf' ? 'trim' : 'base'; // Gar-wolf's varnished wood is on its swapped trim sprite.
    return { layers:{ [role]:{ pattern, patternLabel:'Winding Roots', patternLibraryId:'winding_roots' } }, crossDyePatterns:true }; // Painted Dye B on the wood, preserving the authored accent.
  }
  function maskArticle(rec, gift = false) {
    const cosmeticId = festivalMaskId(rec); // Keep the authored animal choice.
    const dyes = festivalMaskPalette(gift ? {...rec, id: rec.id + ':gift'} : rec, cosmeticId); // Gift and worn copies roll independently.
    const color = key => window.DyeSystem?.toClothingColor?.(window.DyeSystem?.getById?.(dyes[key])) || null; // Canonical clothing descriptors, not raw shader offsets.
    const label = cosmeticId.slice('festivalmask_'.length).replace(/(^|[- ])\w/g, ch => ch.toUpperCase()) + ' Festival Mask';
    return { cosmeticId, slot:'mask', label, baseLabel:label, colorA:color('MASK'), colorB:color('MASK_B'), colorC:color('MASK_C'), weaving:festivalMaskWeaving(rec, cosmeticId, gift), sellPrice:8 };
  }
  function festivalNpcMask(rec) {
    const traded = claims()[`maskTrade:${rec.id}`]; // Saved event-specific physical mask received from the player.
    if (traded?.slot === 'mask' && MASKS.some(mask => traded.cosmeticId === `festivalmask_${mask}`)) {
      const item = { ...traded }; // Migrate old annual trade saves without mutating persisted claims during portrait bakes.
      window.ClothingDyeGroups?.normalizeItem?.(item);
      return item;
    }
    return maskArticle(rec);
  }
  function maskTradeAvailable(walker) {
    return festival()?.id === 'hachutukara' && hachutukaraOpen() && deps?.getArea?.() === 'town' && walker?.area === 'town' && !window.NpcInteractionPolicy?.isSleeping?.(walker)
      && !walker._doorstepVisitor && maskEligible(walker.rec) && maskForNpc(walker.rec.id)
      && !window.FamilyBabyBurdens?.isProxyActive?.(walker.rec.id);
  }
  function tradeMask(walker) {
    if (!maskTradeAvailable(walker) || deps?.isBlocked?.()) return fail('Trade masks during the Hachutukara festivities.');
    const position = deps.getPlayerTile?.(), target = walker.root?.position; // Revalidate reach when the social wheel commits.
    if (!position || !target || !Number.isFinite(position.c) || !Number.isFinite(position.r) || !Number.isFinite(target.x) || !Number.isFinite(target.z)
      || Math.hypot(position.c-target.x,position.r-target.z)>6) return fail('Move closer to trade masks.');
    const rec = walker.rec; // Actual wearer, not a generic resident template.
    const name = rec.name || rec.displayName || rec.id;
    const item = window.EquipmentPanel?.festivalMaskForTrade?.(); // Live physical Pack item, never permanent Gear.
    if (!item) return fail('Hold an unused festival mask from your Pack to trade.');
    if (favorHearts(rec.id) < 2) return fail(name + ' only trades masks with friends.');
    const classifier = window.ItemTraits; // Same color classification and reaction score used by ordinary gifting.
    const weave = window.ClothingWeavingSystem; // The shared renderer identifies actual pattern channels.
    const patterns = item.weaving ? Object.keys(item.weaving.layers || {'__default':true}).flatMap(role=>weave?.patternStackForLayer?.(item.weaving,role) || []) : []; // Actual visible pattern ink, not dormant saved dye fields.
    const usesC = item.cosmeticId === 'festivalmask_grehlr' || (patterns.some(pattern=>!pattern.inkColorHex) && !item.weaving?.crossDyePatterns) || (item.weaving?.trim?.enabled && item.weaving.trim.dyeSlot === 'C');
    const offered = { ...item }; // Legacy physical masks migrate to a natural finish before swapping.
    window.ClothingDyeGroups?.normalizeItem?.(offered);
    const colors = [offered.colorB,...(usesC ? [offered.colorC] : [])]; // Preferences describe painted accents, not the wood's natural finish.
    if (!item.weaving?.crossDyePatterns) for (const pattern of patterns) if (pattern.inkColorHex) colors.push({hex:pattern.inkColorHex}); // Named overpass inks also count toward the recipient's color preference.
    const tags = [...new Set(colors.flatMap(color => classifier?.colorTraitsForHsv?.(classifier.resolveHsv(color)) || []))];
    const reaction = window.NpcGifting?.evaluateGiftReaction?.(rec.gifts || {}, tags); // No non-color gift traits can influence a mask trade.
    if (!['liked','loved'].includes(reaction?.tier)) return fail(name + ' would rather keep their own mask.');
    const incoming = festivalNpcMask(rec); // Exact mask currently worn, including earlier trades.
    const outgoing = { cosmeticId:item.cosmeticId, slot:'mask', label:item.label, baseLabel:item.baseLabel,
      colorA:offered.colorA || null, colorB:offered.colorB || null, colorC:offered.colorC || null, sellPrice:item.sellPrice ?? 8,
      weaving:item.weaving || null, description:item.description || null, weaveMaterial:item.weaveMaterial || null, weightUnits:item.weightUnits ?? null,
      qualityStars:item.qualityStars ?? 3, articleDyeIds:item.articleDyeIds || [] }; // Preserve physical woven article and valuation metadata, never player ownership.
    if (!incoming.colorA || !incoming.colorB || !window.EquipmentPanel?.exchangeFestivalMask?.(item.uid, incoming)) return fail('The mask trade is unavailable.');
    mark(`maskTrade:${rec.id}`, JSON.parse(JSON.stringify(outgoing))); // Swap both sides before committing the world save.
    window.HobunjiQuickSave?.recordFestivalMaskTrade?.(item.uid, incoming.cosmeticId);
    Promise.resolve(window.NpcWardrobe?.refreshWalkerAppearance?.(walker)).then(ok => { if (ok === false) costumeState.set(walker, ''); }).catch(error => {
      costumeState.set(walker, ''); window.__farmLog?.('[festival mask trade] '+String(error),'social');
    }); // Existing costume refresh tick retries failed portrait builds.
    return commit('You traded masks with ' + name + '!');
  }
  function festivalMaskAppearance(data) {
    if (!maskForNpc(data.id)) return data;
    const rec = (deps?.getWalkers?.() || []).find(w => w.rec?.id === data.id)?.rec
      || (deps?.getNpcs?.() || []).find(npc => npc.id === data.id) || data; // Wardrobe render export omits gifting preferences.
    const article = festivalNpcMask(rec); // The actual festival article may have been exchanged.
    const maskId = article.cosmeticId;
    const dyes = {}; // Catalog-backed channels are applied by the ordinary NPC portrait builder.
    const appliedDyes = { ...(data.appliedDyes || {}) };
    const bodyColors = { ...(data.appearance?.bodyColors || {}) }; // Visual-only copy also supports legacy raw hex masks.
    for (const [key,color] of [['MASK',article.colorA],['MASK_B',article.colorB],['MASK_C',article.colorC]]) {
      delete appliedDyes[key]; delete bodyColors[key]; // Never inherit the replaced mask's color.
      if (color?.dyeId) dyes[key] = appliedDyes[key] = color.dyeId;
      else if (color?.hex) bodyColors[key] = { ...color, tintMode:'hexShadeFill' };
    }
    if (Array.isArray(bodyColors.__hobunjiWovenClothing)) bodyColors.__hobunjiWovenClothing = bodyColors.__hobunjiWovenClothing.filter(item => item?.slot !== 'mask');
    if (article.weaving) {
      const decorated = window.ClothingWeavingSystem?.decorateAvatarDataWithWovenItems?.({}, [{...article,uid:'festival:'+data.id}]); // Use the same renderer descriptor as player and ordinary NPC gear.
      const descriptors = decorated?.appearance?.bodyColors?.__hobunjiWovenClothing || [];
      if (descriptors.length) bodyColors.__hobunjiWovenClothing = [...(bodyColors.__hobunjiWovenClothing || []), ...descriptors];
    }
    const appearance = { ...data.appearance, bodyColors };
    festivalMaskDyeDebug.set(data.id, { year: year(), maskId, ...dyes, woven:!!article.weaving, patterns:Object.entries(article.weaving?.layers || {}).map(([role, entry]) => ({ role, id:entry.pattern?.repoPatternId || entry.patternLibraryId, frameScale:entry.pattern?.frameScale, frameRotationDeg:entry.pattern?.frameRotationDeg })) }); // Existing mobile festival diagnostics.
    return { ...data, appearance, appliedDyes, equippedCosmetics: [...(data.equippedCosmetics || []).filter(id => !id.startsWith('festivalmask_') && window.NpcWardrobe.slotForCosmetic(id) !== 'mask'), maskId] };
  }
  function maskEligible(rec) { return !!rec?.id && !rec.dead && !rec.deceased && !String(rec.role || '').includes('deceased'); } // Costume overlay also covers town visitors, not only candy-eligible residents.
  function maskForNpc(id) {
    if (festival()?.id !== 'hachutukara' || !hachutukaraOpen() || !id) return false;
    return residents().some(rec=>rec.id===id) || (deps?.getWalkers?.()||[]).some(w=>w.rec?.id===id && w.area==='town' && maskEligible(w.rec));
  }
  function hachutukaraOpen() { return festival()?.id !== 'hachutukara' || (festivalHours() && !deps?.isFestivalSuspended?.()); } // Shared opening gate for prompts, claims and costumes.
  function actionButton() {
    if (dance||pendingDance||remembrance) return { icon: '■', label: remembrance?'Stop remembering':pendingDance?'Cancel invitation':'Stop dancing', action: 'festival_stop_dance', allowed: true, style: 'secondary' };
    if (window.FestivalDuels?.canOpenBoard?.()) return {icon:'📜',label:'Read duel schedule',action:'festival_activity',allowed:true,style:'primary'};
    if (!hachutukaraOpen()) return null;
    if (socialGathering()) return null; // The corner board is the only Hachutukara venue prompt.
    const prop = festival()?.id === 'tzizkhanash' ? activityProps().find(p=>p.activity.type !== 'remembrance' && atProp(p)) : nearestActivity(); // Offering remains directly usable even when remembrance radii overlap.
    if (festival()?.id === 'tzizkhanash' && prop?.activity?.type === 'remembrance') return null; // Standing at the shrine automatically joins the observance.
    if (prop?.festivalLocale && ['dance','story','duel','music','remembrance'].includes(prop.activity.type)
        && (!festivalHours() || (['story','duel'].includes(prop.activity.type) && Number(window.CalendarSystem?.getHour?.()) >= 22))) return null;
    return prop ? { icon: festival().icon, label: prop.festivalLocale && ['dance','story','duel','music','remembrance'].includes(prop.activity.type)
      ? 'Join ' + (prop.activity.label || window.FestivalCalendar.activityLabels[prop.activity.type])
      : prop.activity.label || window.FestivalCalendar.activityLabels[prop.activity.type],
      action: 'festival_activity', allowed: true, style: 'primary' } : null;
  }
  function npcRewardAction(walker) {
    if (!walker?.rec?.id || deps?.isBlocked?.() || window.NpcInteractionPolicy?.isSleeping?.(walker)) return null;
    // Reuse the existing secondary NPC festival action route; game.js already
    // dispatches festival_npc_gift to receiveNpcReward on every input platform.
    if (festival()?.id === 'five_blossoms' && walker.rec.id === 'father_hunundi_hodu'
      && window.FestivalBlossomHunt?.menuStatus?.().ready)
      return {icon:'👑',label:'Present Five Blossoms to Father Hunundi',action:'festival_npc_gift',style:'secondary',allowed:true};
    if(sharedFeast())return null;
    const id = walker.rec.id; // Same annual claims as the gift table, so the two routes cannot duplicate rewards.
    if (festival()?.id === 'mountaindawn' && favorHearts(id) >= 3 && !claimed(`gift:${id}`)) return { icon: '🎁', label: 'Receive Mountaindawn gift', action: 'festival_npc_gift', style: 'secondary', allowed: true };
    return null;
  }
  function receiveNpcReward(walker, action) {
    const offer = npcRewardAction(walker); // Do not trust an old action-bar button after a date, NPC, or favor change.
    const position = deps?.getPlayerTile?.();
    if (!offer || offer.action !== action || walker.area !== deps.getArea() || !walker.root?.position || Math.hypot(position.c - walker.root.position.x, position.r - walker.root.position.z) > 3) return fail('Move closer to your friend to receive their gift.');
    if(festival()?.id==='five_blossoms' && walker.rec.id==='father_hunundi_hodu' && action==='festival_npc_gift')
      return window.FestivalBlossomHunt?.turnInAtHunundi?.(walker); // Same Action 3/secondary NPC path as the established NPC festival reward.
    if(festival()?.id==='gorkunash'&&action==='festival_npc_gift')return askFestivalDance(walker);
    return handlers.get('gifts')({ npcId: walker.rec.id }); // Legacy sweets action has no offer and is rejected above.
  }
  function perform(type, payload = {}) {
    if (festival()?.id === 'hachutukara') return {ok:false,message:'Enjoy the festivities through ordinary social interactions.'}; // Reject stale modal actions without a prompt or toast.
    const f = festival(); // Recheck everything on commit, including stale UI after midnight or travel.
    const prop = activityProps().find(p => p.id === payload.propId && p.activity.type === type);
    if (!f || !f.activities.includes(type) || !atProp(prop) || deps?.isBlocked?.() || !hachutukaraOpen()) return fail('Return to this festival activity area to take part.');
    const handler = handlers.get(type); // Mechanics are reusable independently of any particular holiday.
    if (!handler) return fail('This activity is unavailable.');
    return handler(payload, prop, f);
  }
  function residents() {
    if (performance.now() - residentCacheAt >= 2000) { residentCache = (deps?.getNpcs?.() || []).filter(rec => HOME_IDS.has(rec.homeId) && !rec.deceased && !rec.dead && !String(rec.role || '').includes('deceased')); residentCacheAt = performance.now(); }
    return residentCache;
  }
  function favorHearts(id) { return window.NpcFavorBalance?.relationshipHeartsForNpc?.(id) ?? (Number(window.DialogueContent?.getNpcDlgState?.(id)?.favor) || 0) / 40; }
  function giveFavor(id, amount, reason) {
    const applied = window.DialogueContent?.adjustNpcFavor?.(id, amount, `festival_${reason}`);
    if (Number.isFinite(applied) && applied > 0) window.HobunjiQuickSave?.recordFestivalFavor?.(id, applied); // Only actual festival-awarded Favor survives an opt-in test exit.
    return applied;
  }
  function allFavor(amount, reason) { for (const rec of residents()) giveFavor(rec.id, amount, reason); }
  function grantItem(key, count = 1, stars = 3) {
    if (!key || !deps.getItemDefs()[key] || !Number.isInteger(count) || count <= 0) return false;
    const owned = Number(deps.inventory[key]) || 0; // Preflight capacity before consuming a claim.
    if (owned + count > (window.InventoryStacks?.MAX_TOTAL || 9999)) return false;
    deps.inventory[key] = owned + count;
    window.CookingSystem?.recordItemQuality?.(key, stars, count);
    window.HobunjiQuickSave?.recordFestivalItem?.(key, count, stars); // Journal the granted quality tier, not consumed offerings.
    return true;
  }
  function offeringTraitSummary(species, genotype) {
    if (!genotype) return 'No recorded inherited traits';
    try {
      const traits = window.CreatureGenetics?.genotypeTraits?.(species, genotype); // Same size, coat and carrier descriptions as Farm and Stable.
      if (!traits) return 'Inherited genotype recorded';
      return [traits.size?.label ? traits.size.label+' size' : null,
        ...(traits.colors || []).map(c => c.label+': '+c.colorName),
        ...(traits.patterns || []).map(p => p.label+(p.carrier ? ' (hidden carrier)' : '')+': '+p.colorName)]
        .filter(Boolean).join(' · ') || 'Inherited genotype recorded';
    } catch (_) { return 'Inherited genotype recorded'; } // The picker remains usable before genetics visuals finish initializing.
  }
  function qualityChoices(kind) {
    return Object.entries(deps?.inventory || {}).filter(([key, count]) => {
      const def = deps.getItemDefs()[key]; // Only physical giftable items; coins/equipment/quest objects cannot become offerings.
      return count > 0 && def && (kind === 'potluck' ? def.isCookedFood : key !== 'gold' && !def.questItem && !def.isQuestItem && !def.isBlueprint && !def.isTool && (window.FestivalOfferingRitual?.releaseSpecies?.(key,def) || window.NpcGifting?.isItemGiftable?.({ key, kind: 'item' })));
    }).flatMap(([key,total]) => {
      const def = deps.getItemDefs()[key]; // Used to display a predictable label/icon and the actual targeted fortune before confirmation.
      const species = kind === 'offering' ? window.FestivalOfferingRitual?.releaseSpecies?.(key,def) : null;
      const lineages = species ? window.LivestockItemGenotypePersistence?.groupsFor?.(key,total) : null; // Unique genotypes never collapse into a generic baby stack.
      const qualities = window.CookingSystem?.availableQualityEntries?.(key) || []; // Star buckets are tracked per item key, not per inherited genotype.
      const category=window.FestivalOfferingRitual?.statFor?.(key,def,species?'release':'burn') || null; // One category lookup serves all variants and qualities of this item.
      if (species && !lineages?.length) return []; // Do not offer a live animal before its lineage authority is ready.
      if (lineages?.length) {
        const preferred=window.CookingSystem?.peekLowestQuality?.(key); // One shared quality tier avoids fabricating a cross-product of stars × individual animals.
        const available=qualities.find(entry=>entry.stars===preferred && entry.count>0)
          || [...qualities].reverse().find(entry=>entry.count>0); // The ordinary lowest-first policy protects higher-quality items.
        if (!available) return [];
        return lineages.filter(group=>group.count>0).map(group=>({
          key,stars:available.stars,count:group.count,label:def.label || key,icon:def.icon || '🎁',category,
          variant:group.variant,species,traitSummary:offeringTraitSummary(species,group.genotype),
          sharedQuality:true, // Explains that item-key quality metadata cannot prove a particular baby's star tier.
        })); // Exactly one choice per saved genotype: never the Cartesian product of variants and unrelated star buckets.
      }
      return qualities.filter(entry=>entry.count>0).map(entry=>({
        key,stars:entry.stars,count:entry.count,label:def.label || key,icon:def.icon || '🎁',category,
      }));
    });
  }
  function offeringVariant(key, variant) {
    if (typeof variant !== 'string') return null;
    const groups=window.LivestockItemGenotypePersistence?.groupsFor?.(key,Number(deps?.inventory?.[key])||0);
    return groups?.find(group=>group.variant===variant && group.count>0) || null;
  }
  function consumeChoice(kind, payload, finalizeOffering) {
    if (!qualityChoices(kind).some(choice => choice.key === payload.key && choice.stars === payload.stars && choice.count >= 1
        && (kind !== 'offering' || choice.variant === payload.variant))) return false;
    if (kind==='offering' && typeof payload.variant === 'string') {
      const lineage = window.LivestockItemGenotypePersistence; // Refuse an old cached adapter instead of consuming a juvenile outside the shared transaction.
      if (typeof lineage?.captureStagedOffering !== 'function' || typeof finalizeOffering !== 'function') return false;
      return lineage.consumeVariant?.(payload.key,payload.variant,
        Number(deps?.inventory?.[payload.key])||0,()=>window.CookingSystem.consumeQuality(payload.key,payload.stars,1),finalizeOffering) || false;
    }
    return window.CookingSystem.consumeQuality(payload.key, payload.stars, 1);
  }
  function offeringPreview(key,stars,variant) {
    const def=deps?.getItemDefs?.()?.[key];
    const species=window.FestivalOfferingRitual?.releaseSpecies?.(key,def);
    const matched=species && variant !== undefined ? offeringVariant(key,variant) : null;
    if (species && variant !== undefined && !matched) return null; // Never preview an animal that no longer exists.
    return window.FestivalOfferingRitual?.assess?.(key,stars,deps?.getItemDefs?.() || {},
      {rarity:window.ItemAcquisitionRarity,genotype:matched?.genotype || null}) || null; // Preview and commit share exact lineage and rarity appraisal.
  }
  function pendingAnimalReleases() {
    return (state.animalReleases||[]).map(row=>({...row})); // Read-only saved queue, consumed when wildlife can rehome the species in its own wilderness.
  }
  function acknowledgeAnimalRelease(id) {
    const index=state.animalReleases?.findIndex?.(row=>row.id===id) ?? -1;
    if(index<0)return false;
    const [record]=state.animalReleases.splice(index,1);
    try {
      if (deps?.save?.() === false) { state.animalReleases.splice(index,0,record); return false; }
    } catch(error) { state.animalReleases.splice(index,0,record); return false; } // Failed persistence must never claim the animal was permanently delivered.
    return true;
  }
  function hasPendingAnimalReleases() { return !!state.animalReleases?.length; } // Lightweight gate checked by the ordinary wildlife tick, without cloning the whole queue.
  function giftMultiplier() { return festival()?.id === 'mountaindawn' ? 2 : 1; }
  function fortuneBonus(effectId) {
    if (!window.CalendarSystem?.isInitialized?.()) return 0;
    const buff=state.blessing; // All independent fortune hooks consult the same saved, expiring offering.
    const def=window.FestivalCalendar?.blessings?.[effectId];
    return buff?.stat===effectId && def && !def.legacy && Number.isFinite(buff.expiresDay) && day()<buff.expiresDay
      ? Math.min(5,Math.max(1,Number(buff.level)||1)) * def.perLevel : 0;
  }
  function fortuneMultiplier(effectId) { return 1 + fortuneBonus(effectId); } // For weighted rarity rolls; additive probability hooks use fortuneBonus directly.
  function blessingMultiplier(stat) {
    if (!window.CalendarSystem?.isInitialized?.()) return 1;
    const buff = state.blessing; // Date-based expiry survives sleeping, reloading, year boundaries, and character switches.
    const def = window.FestivalCalendar.blessings[stat];
    return buff?.stat === stat && def && Number.isFinite(buff.expiresDay) && day() < buff.expiresDay ? 1 + Math.min(5, Math.max(1, buff.level)) * def.perLevel : 1;
  }
  function ancestorBlessingDescription(def, level) {
    const perLevel = Math.max(0, Number(def?.perLevel) || 0); // Mirrors fortuneBonus/blessingMultiplier without creating a second bonus formula.
    const strength = Math.round(Math.min(5, Math.max(1, Number(level) || 1)) * perLevel * 1000) / 10;
    const unit = def?.unit === 'chance' ? ' percentage points' : '%'; // Fortune chance buffs add probability; weight buffs multiply selection weight.
    return (def?.description || def?.target || def?.label || 'Offering benefit') + ': +' + strength + unit + '.';
  }
  function buffEntries() {
    const buff = state.blessing; // EffectBuffBar handles display alongside food and alchemy.
    if (!deps || !window.CalendarSystem?.isInitialized?.() || !buff || day() >= buff.expiresDay) return [];
    const def = window.FestivalCalendar.blessings[buff.stat];
    return def ? [{ key: 'ancestor-blessing', label: `${def.label} ${buff.level} · ${Math.ceil(buff.expiresDay - day())} days`, icon: def.icon, sourceLabel: 'Ancestor offering', description: ancestorBlessingDescription(def, buff.level), timeBasis: 'day', durationS: 336, remainingS: buff.expiresDay - day(), stacks: buff.level }] : [];
  }
  function serialize() {
    const copy=JSON.parse(JSON.stringify(state));
    copy.duelProgram=window.FestivalDuels?.serializeProgram?.()||null; // Preserve consumed and completed NPC slots without saving transient combat actors.
    copy.duelSignup=window.FestivalDuels?.serializeSignup?.()||null;
    copy.fightClub=window.FestivalDuels?.serializeClub?.()||null; // Separate overnight reservation; festival signups never overwrite it. // Day-scoped player reservation survives saves and travel.
    const now=worldHour(); // Persist festival food time in calendar-hours rather than page-session seconds.
    copy.feastBuffDurationHours=FOOD_PORTION_HOURS; // Save the timer schema so old 24-hour-per-portion saves migrate exactly once.
    copy.feastBuffs=(state.feastBuffs||[]).map(entry=>({...entry,remainingHours:Math.max(0,entry.expiresHour-now)})).filter(entry=>entry.remainingHours>0);
    return copy;
  }
  let lastOfferingSave = null; // Displayed in mobile Save Diagnostics, including recovery and rejected writes.
  function latestOfferingClaim(claims, activeEvent) {
    if (typeof activeEvent === 'string' && /^\d+:tzizkhanash$/.test(activeEvent) && claims?.[activeEvent]?.offering) return {event:activeEvent,offering:claims[activeEvent].offering};
    const events = Object.keys(claims || {}).filter(key => /^\d+:tzizkhanash$/.test(key) && claims[key]?.offering);
    events.sort((a,b) => Number(b.split(':')[0]) - Number(a.split(':')[0]));
    return events.length ? { event:events[0], offering:claims[events[0]].offering } : null;
  }
  function blessingFromClaim(claim) {
    const offering = claim?.offering;
    if (!offering || !window.FestivalCalendar.blessings[offering.stat] || !Number.isFinite(offering.level) ||
        !Number.isSafeInteger(offering.expiresDay) || !window.CalendarSystem?.isInitialized?.() ||
        offering.expiresDay <= day() || offering.expiresDay > day()+336) return null;
    // Old claims without exact dates (including sandbox rewards) cannot safely establish an expiry.
    return { ...offering, sourceItem:offering.key, sourceStars:offering.stars };
  }
  function blessingSaveDiagnostics() {
    const profile = window.__hobunjiPlayerProfile; // Only the selected character/world is relevant.
    let persisted = null, readError = null;
    try {
      const meta = JSON.parse(localStorage.getItem('hobunjiSaveMeta') || 'null');
      persisted = meta?.worlds?.find(world => world.id === profile?.worldId)?.members?.[profile?.characterId]?.festivals || null;
    } catch (error) { readError = String(error?.message || error); }
    return { hydrated:window.__hobunjiGameStarted === true, day:window.CalendarSystem?.isInitialized?.()?day():null,
      runtimeBlessing:state.blessing, savedBlessing:persisted?.blessing || null,
      runtimeOffering:latestOfferingClaim(state.claims,state.activeOfferingEvent), savedOffering:latestOfferingClaim(persisted?.claims,persisted?.activeOfferingEvent),
      lastOfferingSave, readError };
  }
  function restore(saved) {
    lastOfferingSave = null;
    residentCacheAt = -Infinity; effectiveCache = null;
    state = { claims: {}, blessing: null, activeOfferingEvent: null, festivalFun: {}, festivalFunEarned: {}, festivalFunPaid: {}, festivalMealPortions: {}, funDay: null, feastBuffs: [], fullness:{stacks:0,expiresHour:0,durationHours:FULLNESS_DURATION_HOURS}, feastBuffDurationHours:FOOD_PORTION_HOURS, potluckContests:{},animalReleases:[] };
    heldBowl=null; seatedMeal=null; feastCache=null; potluckFeastRefreshPending=false; remembrance=null; musicParticipation=null;
    window.NpcSharedMeals?.clear?.();
    window.FestivalLocaleActivities?.clear?.();
    window.FestivalDuels?.clear?.();
    window.FestivalDuels?.restoreProgram?.(saved?.duelProgram);
    window.FestivalDuels?.restoreSignup?.(saved?.duelSignup);
    window.FestivalDuels?.restoreClub?.(saved?.fightClub);
    window.FestivalDialogue?.resetStory?.();
    if(saved?.festivalFun&&typeof saved.festivalFun==='object')for(const [id,points] of Object.entries(saved.festivalFun))if(/^[a-z0-9_-]+$/i.test(id)&&Number.isFinite(points))state.festivalFun[id]=Math.min(GORKUNASH_MAX_FUN,Math.max(0,points));
    if (saved?.festivalFunEarned && typeof saved.festivalFunEarned === 'object')
      for (const [key, points] of Object.entries(saved.festivalFunEarned)) if (/^\d+:(?:gorkunash|five_blossoms|hachutukara):[a-z0-9_-]+$/i.test(key) && Number.isFinite(points)) state.festivalFunEarned[key] = Math.min(GORKUNASH_MAX_FUN, Math.max(0, points));
    if (saved?.festivalFunPaid && typeof saved.festivalFunPaid === 'object')
      for (const [key, points] of Object.entries(saved.festivalFunPaid)) if (/^\d+:(?:gorkunash|five_blossoms|hachutukara):[a-z0-9_-]+$/i.test(key) && Number.isFinite(points)) state.festivalFunPaid[key] = Math.min(FESTIVAL_MAX_FAVOR, Math.max(0, points));
    if (saved?.festivalMealPortions && typeof saved.festivalMealPortions === 'object')
      for (const [key, count] of Object.entries(saved.festivalMealPortions)) if (/^\d+:(?:gorkunash|five_blossoms):\d+:[a-z0-9_-]+$/i.test(key) && Number.isFinite(count)) state.festivalMealPortions[key] = Math.max(0, Math.min(MAX_FOOD_PORTIONS, Math.trunc(count)));
    if (!saved?.festivalFunEarned && socialGathering()) for (const [id, pending] of Object.entries(state.festivalFun)) {
      state.festivalFunEarned[eventKey() + ':' + id] = Math.min(GORKUNASH_MAX_FUN, pending); // Migrated old saves cannot re-earn their still-pending progress.
    }
    if(Number.isFinite(saved?.funDay))state.funDay=saved.funDay;
    if(Number.isFinite(saved?.fullness?.expiresHour)&&Number.isFinite(saved?.fullness?.stacks)) {
      const stacks=Math.max(0,Math.min(10,saved.fullness.stacks));
      const stillActive=saved.fullness.expiresHour>worldHour()&&stacks>0;
      const legacyDuration=Number(saved.fullness.durationHours)!==FULLNESS_DURATION_HOURS;
      state.fullness={stacks,festivalId:saved.fullness.festivalId,expiresHour:stillActive&&legacyDuration?worldHour()+FULLNESS_DURATION_HOURS:saved.fullness.expiresHour,durationHours:FULLNESS_DURATION_HOURS};
    }
    const now=worldHour(); // Restore exact calendar-hour timers and migrate old 24-hour portions once.
    const savedPortionHours=Number(saved?.feastBuffDurationHours);
    const migrateLegacyPortions=savedPortionHours!==FOOD_PORTION_HOURS;
    const restoredBuffs=(Array.isArray(saved?.feastBuffs)?saved.feastBuffs:[]).filter(entry=>entry && (Number(entry.remainingHours)>0 || Number(entry.remainingS)>0))
      .slice(0,24).map(entry=>{
        const portions=Math.max(1,Math.min(MAX_FOOD_PORTIONS,Number(entry.portions)||1));
        const storedHours=Number(entry.remainingHours);
        const remainingHours=Number.isFinite(storedHours)
          ? Math.min(FOOD_PORTION_HOURS*MAX_FOOD_PORTIONS,migrateLegacyPortions ? storedHours*(FOOD_PORTION_HOURS/24) : storedHours)
          : portions*FOOD_PORTION_HOURS; // Legacy real-time saves have no calendar timer; grant four hours per recorded portion.
        return {...entry,foodEffects:window.CookingSystem?.normalizeFoodEffects?.(entry.foodEffects) || entry.foodEffects,portions:Math.max(1,Math.min(MAX_FOOD_PORTIONS,Math.ceil(remainingHours/FOOD_PORTION_HOURS))),expiresHour:now+remainingHours};
      });
    if(restoredBuffs.length) {
      const latestBuff=restoredBuffs[restoredBuffs.length-1]; // Older saves may contain separate meal timers; keep the newest meal's effects.
      const combinedHours=Math.min(FOOD_PORTION_HOURS*MAX_FOOD_PORTIONS,restoredBuffs.reduce((total,entry)=>total+Math.max(0,entry.expiresHour-now),0));
      state.feastBuffs=[{...latestBuff,portions:Math.max(1,Math.min(MAX_FOOD_PORTIONS,Math.ceil(combinedHours/FOOD_PORTION_HOURS))),expiresHour:now+combinedHours}];
    }
    state.feastBuffDurationHours=FOOD_PORTION_HOURS;
    if (saved?.claims && typeof saved.claims === 'object' && !Array.isArray(saved.claims)) {
      for (const [key, value] of Object.entries(saved.claims)) if (/^\d+:[a-z_]+$/.test(key) && value && typeof value === 'object' && !Array.isArray(value)) state.claims[key] = { ...value };
    }
    if (typeof saved?.activeOfferingEvent === 'string' && /^\d+:tzizkhanash$/.test(saved.activeOfferingEvent) && state.claims[saved.activeOfferingEvent]?.offering) state.activeOfferingEvent = saved.activeOfferingEvent;
    if (saved?.potluckContests && typeof saved.potluckContests === 'object') {
      for (const [key,value] of Object.entries(saved.potluckContests)) {
        if(!/^\d+:gorkunash$/.test(key)||!value||typeof value!=='object')continue;
        const contestYear=Number(key.split(':')[0]);
        const dates=window.FestivalPotluckContest?.dates(contestYear,value)||{startDay:contestYear*336+119,endDay:contestYear*336+126};
        state.potluckContests[key]={...dates,days:Array.isArray(value.days)?value.days.map(d=>Array.isArray(d)?d:[]):[],
          rivalCount:value.rivalCount??6,entry:value.entry||null,rewarded:!!value.rewarded,
          favorAwarded:value.favorAwarded===true || (value.favorAwarded!==false && state.claims[key]?.potluck?.favorRewardVersion!==1), // Only legacy entries default to already-paid Favor.
          ...(Array.isArray(value.favorRecipients)?{favorRecipients:[...new Set(value.favorRecipients.filter(id=>typeof id==='string'))]}:{}),
          ...(Array.isArray(value.favorPaid)?{favorPaid:[...new Set(value.favorPaid.filter(id=>typeof id==='string'))]}:{})}; // Retain historical scores, even incomplete ones; do not silently reroll.
      }
    }
    if (!window.FestivalCalendar.blessings[saved?.blessing?.stat] || !Number.isFinite(saved?.blessing?.expiresDay) || !Number.isFinite(saved?.blessing?.level)) {
      const claim = latestOfferingClaim(state.claims,state.activeOfferingEvent); // The active receipt, not the numerically highest festival year, owns replacement order after sandbox time jumps.
      const recovered = state.activeOfferingEvent ? blessingFromClaim(claim) : null; // No exact active identity means no safe automatic recovery.
      if (recovered) {
        saved = { ...saved, blessing:recovered };
        lastOfferingSave = { status:'recovered-from-claim', event:claim.event, expiresDay:recovered.expiresDay };
      } else if (claim) lastOfferingSave = { status:'missing-or-invalid-blessing', event:claim.event, exactExpiry:claim.offering?.expiresDay ?? null };
    }
    if (window.FestivalCalendar.blessings[saved?.blessing?.stat] && Number.isFinite(saved.blessing.expiresDay) && Number.isFinite(saved.blessing.level)) state.blessing = { stat:saved.blessing.stat,
      level:Math.round(Math.max(1,Math.min(5,saved.blessing.level))*100)/100,expiresDay:saved.blessing.expiresDay,
      ...(typeof saved.blessing.sourceItem==='string'?{sourceItem:saved.blessing.sourceItem}:{}),
      sourceStars:Number.isInteger(saved.blessing.sourceStars)?saved.blessing.sourceStars:null,
      mode:saved.blessing.mode==='release'?'release':saved.blessing.mode==='burn'?'burn':null,
      scarcityFactor:Number.isFinite(saved.blessing.scarcityFactor)?Math.max(1,Math.min(4,saved.blessing.scarcityFactor)):null,
      valueFactor:Number.isFinite(saved.blessing.valueFactor)?saved.blessing.valueFactor:null,
      effortFactor:Number.isFinite(saved.blessing.effortFactor)?saved.blessing.effortFactor:null,
      source:typeof saved.blessing.source==='string'?saved.blessing.source:null,
      sourceLabel:typeof saved.blessing.sourceLabel==='string'?saved.blessing.sourceLabel:null,
      traitFactor:Number.isFinite(saved.blessing.traitFactor)?Math.max(1,Math.min(1.35,saved.blessing.traitFactor)):1 }; // Historical sacrifice appraisal is immutable after save; future rarity models must not silently change it.
    state.animalReleases=(Array.isArray(saved?.animalReleases)?saved.animalReleases:[])
      .filter(row=>row&&typeof row.id==='string'&&typeof row.species==='string'&&typeof row.key==='string'&&Number.isFinite(row.createdDay))
      .slice(0,128).map(row=>({id:row.id,species:row.species,key:row.key,createdDay:row.createdDay,
        stars:Math.max(1,Math.min(5,Number(row.stars)||3)),
        genotype:row.genotype && typeof row.genotype==='object' && !Array.isArray(row.genotype) ? JSON.parse(JSON.stringify(row.genotype)) : null})); // Unfinished liberation survives saving and character reload; invalid records are ignored.
    potluckRecoveryPending = true; // Recheck only the newly restored member's annual claims; resolved entries remain untouched.
    cancelDance();
    window.FestivalProps?.refreshFeast?.();
    window.FestivalUI?.close?.();
  }
  function musicPlaying() { // A musician is physically performing in town (or the player is playing there): the only time anyone dances.
    if (storyStagePending()) return false; // No festival dancing or band performance during the opening recitation.
    if (window.MusicMinigame?.state?.active && deps?.getArea?.()==='town') return true;
    return (window.NpcScheduling?.listInstrumentPerformers?.()||[]).some(p=>p.area==='town');
  }
  // The regular town soundtrack gives way to the live band for Gorkunash's gathering hours (15:00 inclusive to 01:00 exclusive).
  function silencesTownMusic(area) {
    if (area !== 'town' && area !== 'map_hobunji_town') return false;
    return socialGathering() && festivalHours();
  }
  const gatheringAssignments = new Map(); // Stable per-shift destinations avoid aliasing occupied stations or flickering between locales.
  function musicianAbsent(id) { // Dead, or not loaded at all: the other musician must cover so the festival is never silent.
    const rec = (deps.getNpcs?.()||[]).find(npc=>npc.id===id);
    return !rec || rec.dead || rec.deceased || !(deps.getWalkers?.()||[]).some(w=>w.rec?.id===id);
  }
  const MUSICIANS = ['foroji_funji','kaboku_kunji'];
  const stageFailures = new Map(); // npcId -> festival day on which they proved unable to reach the stage; the other musician covers.
  const dutyWatch = new Map(); // npcId -> world hour their current stage shift began without them being on stage.
  function stageFailed(id) { return stageFailures.get(id) === day(); }
  function stationFor(id) { return layout()?.npcStations?.find(s=>s.festivalNpcId===id && s.festivalLocaleKind==='bandstand'); }
  function onStage(id) {
    const walker = (deps.getWalkers?.()||[]).find(w=>w.rec?.id===id), station = stationFor(id);
    return !!walker?.root?.position && !!station && walker.area==='town' && Math.hypot(walker.root.position.x-station.col-.5,walker.root.position.z-station.row-.5)<=.5;
  }
  function scheduledDuty(rec) { // The shift the band plan assigns, before any watchdog verdict.
    if (!festivalHours() || storyStagePending()) return false;
    const hour = Number(window.CalendarSystem?.getHour?.())||0; // Incoming performers overlap their shift so the outgoing musician can wait for actual arrival.
    if (rec.id === 'kaboku_kunji') return hour>=19.5 || (hour<1) || (hour>=14 && (musicianAbsent('foroji_funji') || stageFailed('foroji_funji')));
    if (hour>=14 && hour<20) return true;
    const incoming = (deps.getWalkers?.()||[]).find(w=>w.rec?.id==='kaboku_kunji');
    return stageFailed('kaboku_kunji') || !incoming || incoming.rec.dead || incoming.area!=='town' || !stationFor('kaboku_kunji') || !onStage('kaboku_kunji');
  }
  function stageDuty(rec) {
    if (!MUSICIANS.includes(rec?.id)) return false;
    return scheduledDuty(rec) && !stageFailed(rec.id);
  }
  // A musician who cannot walk to the stage (blocked route, trapped in a building) is relieved so the festival is never silent.
  function watchStage() {
    if (!socialGathering()) { dutyWatch.clear(); return; }
    const now = worldHour();
    for (const id of MUSICIANS) {
      const rec = (deps.getNpcs?.()||[]).find(npc=>npc.id===id), walker = (deps.getWalkers?.()||[]).find(w=>w.rec?.id===id);
      if (!rec || !walker || stageFailed(id) || !scheduledDuty(rec) || onStage(id)) { dutyWatch.delete(id); continue; }
      if (!dutyWatch.has(id)) dutyWatch.set(id,now);
      const waited = now - dutyWatch.get(id);
      const routeFailed = !!walker._npcPathFailKey && Date.now() < (walker._npcPathFailUntil||0) && waited > 20/60; // Pathfinding repeatedly found no route.
      if (routeFailed || waited > 1.5) { stageFailures.set(id,day()); dutyWatch.delete(id); window.__farmLog?.(`[festival] ${id} cannot reach the bandstand; the other musician covers`,'social'); }
    }
  }
  function faceFestivalBandToDancefloor(target) {
    const floor = layout()?.decor?.find(piece => piece?.festivalLocale?.kind === 'dance'); // The movable festival dance locale supplies the audience direction.
    if (!floor || !target || !Number.isFinite(floor.col) || !Number.isFinite(floor.row)) return target;
    const dx = floor.col - target.c, dz = floor.row - target.r; // NPC schedule heading: +X = 90°, +Z = 0°.
    if (!Number.isFinite(dx) || !Number.isFinite(dz) || Math.hypot(dx,dz) < 0.2) return target;
    const rotY = Math.atan2(dx,dz) * 180 / Math.PI; // Body points toward the actual dancefloor instead of a static station angle.
    return { ...target, rotY, lookAt:{col:floor.col,row:floor.row,height:1.2} }; // Head and body share the audience target.
  }
  function blossomHostReady() {
    return festival()?.id === 'five_blossoms' && window.FestivalBlossomHunt?.menuStatus?.().ready === true; // Completed flower hunts need an accessible host throughout the festival week, including daylight before the evening gathering.
  }
  function blossomHostTownTarget() {
    const stage = layout()?.decor?.find(piece => piece?.festivalLocale?.kind === 'bandstand' && piece.key === 'festivalStage'); // The movable festival bandstand provides a stable, authored meeting spot.
    if (!stage || !Number.isFinite(Number(stage.col)) || !Number.isFinite(Number(stage.row))) return null;
    const size = deps?.getDecorSize?.(stage.key) || {}; // Share FestivalSystem's existing furniture footprint adapter.
    const c = Math.floor(Number(stage.col) + (Number(stage.postX) || 0) + (Number(size.fw) || 2) / 2);
    const r = Math.floor(Number(stage.row) + (Number(stage.postZ) || 0) + (Number(size.fd) || 2) + 1);
    const canStandNpc = window.NpcPathfinding?.isNpcTileWalkable; // NPC-sized collision includes furniture, unlike the general terrain-only standing probe.
    for (let radius = 0; radius <= 4; radius++) { // The plaza can be crowded; expand beyond the original nine cells without a new pathfinding pass.
      for (let dr = radius; dr >= -radius; dr--) for (let dc = -radius; dc <= radius; dc++) { // Prefer south of the bandstand, but try the other sides if the plaza is occupied.
        if (Math.max(Math.abs(dc), dr) !== radius) continue;
        const col = c + dc, row = r + dr; // Candidate tile in the existing town pathfinding grid.
        const clear = typeof canStandNpc === 'function'
          ? canStandNpc('town', col, row)
          : deps?.canStandAt?.('town', col, row) !== false; // Editor/test fallback while the NPC pathfinder is not registered.
        if (!clear) continue;
        return {area:'town',c:col,r:row,pose:'stand',activity:'receiving the Five Blossoms'}; // Use the actual traversable NPC destination; never choose an obstructed stage or chair.
      }
    }
    return null;
  }
  function storyStagePending() {
    if (festival()?.id !== 'hachutukara' || deps?.isFestivalSuspended?.()) return false;
    const hour = Number(window.CalendarSystem?.getHour?.()); // Civil time, not time spent listening.
    return hour >= STORY_STAGE_CALL && hour < STORY_END;
  }
  function storyPhase() {
    if (!storyStagePending()) return null;
    const hour = Number(window.CalendarSystem.getHour()), seconds = (hour - STORY_START) * STORY_SECONDS_PER_HOUR;
    if (seconds < 0) return null; // Hunundi is walking to the stage before the opening.
    const index = STORY_BEAT_ENDS.findIndex(end => seconds < end); // At most one scan per ambient update; never per NPC or frame.
    return index < 0 ? null : { day:day(), index, endHour:STORY_START + STORY_BEAT_ENDS[index] / STORY_SECONDS_PER_HOUR };
  }
  function storyTarget() {
    if (!storyStagePending()) return null;
    // Use the existing movable bandstand's performance position; do not inherit an instrument or its tool animation.
    const station = stationFor('foroji_funji') || stationFor('kaboku_kunji');
    if (!station) return null;
    const c = station.c ?? station.col, r = station.r ?? station.row; // Moves and rotates with the authored locale.
    if (!Number.isFinite(c) || !Number.isFinite(r)) return null;
    return faceFestivalBandToDancefloor({ area:'town', c, r, rotY:station.rotY || 0, pose:'stand', activity:'telling the Hachutukara story' });
  }
  function npcTarget(rec) {
    const release=()=>{gatheringAssignments.delete(rec.id);window.FurnitureTableSystem?.setSeatTarget?.(rec.id,null);return null;};
    if(!deps||rec.deceased||rec.dead||rec.visitorPresence)return release();
    // Active ring reservations work on ordinary weekdays as well as festivals, but paired dancing retains its lease.
    if(pendingDance?.targetNpcId!==rec.id&&dance?.targetNpcId!==rec.id) {
      const duelTarget=window.FestivalDuels?.targetFor?.(rec);
      if(duelTarget){release();return duelTarget;}
    }
    if(!festival()||deps.isFestivalSuspended?.()||!HOME_IDS.has(rec.homeId))return release();
    if (rec.id === 'father_hunundi_hodu' && blossomHostReady()) {
      const meeting = blossomHostTownTarget();
      if (meeting) { release(); return meeting; } // Hand-in takes priority over ordinary temple and banquet stations; existing ceremony override still wins during crowning.
    }
    if (pendingDance?.targetNpcId === rec.id) return window.NpcFollowing?.target?.(rec,pendingDance.followSession,1.5) || pendingDance.waitTarget;
    if (dance?.targetNpcId === rec.id) return dance.holdTarget; // Do not resume dining, mingling or a separate NPC dance under the live paired-pose lock.
    if (rec.id === 'father_hunundi_hodu') {
      const target = storyTarget(); // The stage belongs to Hunundi until the nightly program hands it to the musicians.
      if (target) { release(); return target; }
    }
    if (rec.id === 'kaboku_kunji' && storyStagePending() && Number(window.CalendarSystem?.getHour?.()) >= 19.5) {
      // The next musician walks to his own slot on his ordinary 19:30 call, without an instrument until the recital ends.
      const station = stationFor(rec.id), host = storyTarget(); // Keep Hunundi's speaking spot exclusive, including edited maps.
      if (station && host && Math.hypot(station.col-host.c,station.row-host.r) >= 1) {
        const waiting = {area:'town',c:station.col,r:station.row,pose:'stand',activity:'waiting for the Hachutukara recital to finish'};
        release(); return faceFestivalBandToDancefloor(waiting);
      }
    }
    if ((sharedFeast() || festival()?.id === 'hachutukara') && stageDuty(rec)) {
      const station = layout()?.npcStations?.find(s=>s.festivalNpcId===rec.id && s.festivalLocaleKind==='bandstand');
      const target = station && window.NpcScheduling?.resolveNpcStationTarget?.(station.id);
      if (target) { release(); return faceFestivalBandToDancefloor(target); } // Keep ordinary stage pathfinding, but face the live dance floor.
    }
    if(!festivalHours()||(rec.id==='spearhead_unumanuk'&&window.CombatTutorial?.active?.()))return release();
    if (festival()?.id === 'gorkunash') {
      if (rec.id === 'father_hunundi_hodu') return release(); // The presence schedule owns his walk out of town.
      if (rec.id === 'kinami_kunji') {
        release();
        return window.FestivalDialogue?.homeTarget?.(rec) || null;
      }
    }
    if ((sharedFeast() || festival()?.id === 'hachutukara') && window.NpcSharedMeals) return window.NpcSharedMeals.targetFor(rec); // Cached multi-step meals still use ordinary scheduler/pathfinding targets.
    if (!sharedFeast()) {
      const localeTarget = window.FestivalLocaleActivities?.targetFor?.(rec); // Cached, role-specific festival stations instead of generic standing still.
      if (localeTarget) return localeTarget;
    }
    const stations=layout()?.npcStations||[], index=residents().findIndex(npc=>npc.id===rec.id);
    if(index<0)return release();
    const hour=Number(window.CalendarSystem.getHour())||0, shift=hour>=15?hour-15:hour+9;
    const scope=`${eventKey()}:${day()}:${Math.floor(shift/2)}`; // Existing two-hour preferences remain deterministic.
    const preferred=isRomanceable(rec)?['dance','dining','dance','dining'][(Math.floor(shift/2)+index)%4]
      :((index%5===0&&shift%3===1)?'dance':'dining');
    const kinds=isRomanceable(rec)?[preferred,preferred==='dining'?'dance':'dining']:[preferred];
    let walkersAtDecision=null; // Lazy NPC roster snapshot, shared across station checks and fallback.
    const snapshotWalkers=()=>walkersAtDecision ?? (walkersAtDecision=deps.getWalkers?.()||[]);
    let occupiedStations=null; // Other NPCs' station IDs indexed only when first checked.
    let reservedStations=null; // Current-shift festival reservations, excluding this NPC.
    const taken=station=>{
      const target=window.NpcScheduling?.resolveNpcStationTarget?.(station.id);
      if(target?.pose==='sit' && window.FurnitureTableSystem?.isSeatTaken?.(target.area||'town',target,rec.id))return true;
      if(!reservedStations){
        reservedStations=new Set();
        for(const [id,assignment] of gatheringAssignments)if(id!==rec.id && assignment.scope===scope)reservedStations.add(assignment.stationId);
      }
      if(reservedStations.has(station.id))return true; // Preserve the original reservation-first short circuit.
      if(!occupiedStations){
        occupiedStations=new Set();
        for(const other of snapshotWalkers())if(other?.rec?.id!==rec.id)occupiedStations.add(other?.currentScheduleTarget?.stationId);
      }
      return occupiedStations.has(station.id);
    };
    let selected=null;
    if(sharedFeast()){
      const leader=shift<5?'foroji_funji':'kaboku_kunji';
      if(rec.id===leader)selected=stations.find(st=>st.festivalNpcId===rec.id&&st.festivalLocaleKind==='bandstand');
      if(!selected)for(const kind of kinds){
        const candidates=stations.filter(st=>st.festivalLocaleKind===kind&&st.festivalRole!=='musician');
        const previous=gatheringAssignments.get(rec.id);
        if(previous?.scope===scope)selected=candidates.find(st=>st.id===previous.stationId&&!taken(st));
        const start=(index*7+Math.floor(shift/2))%Math.max(1,candidates.length);
        for(let n=0;!selected&&n<candidates.length;n++){const candidate=candidates[(start+n)%candidates.length];if(!taken(candidate))selected=candidate;}
        if(selected)break;
      }
    }else{
      const choices=stations.filter(st=>st.festivalRole==='guest');
      selected=stations.find(st=>st.festivalNpcId===rec.id&&!(storyStagePending()&&st.festivalRole==='musician')&&!taken(st))||choices.find((st,i)=>i>=index%Math.max(1,choices.length)&&!taken(st))||choices.find(st=>!taken(st)); // Even the no-shared-meals fallback must not assign a music station during the recital.
    }
    const target=selected&&window.NpcScheduling?.resolveNpcStationTarget?.(selected.id);
    if(target){
      gatheringAssignments.set(rec.id,{scope,stationId:selected.id});
      window.FurnitureTableSystem?.setSeatTarget?.(rec.id,target);
      return {...target,stationId:target.stationId||selected.id,activity:festival().name};
    }
    release();
    const walkers=snapshotWalkers(), walker=walkers.find(w=>w?.rec?.id===rec.id), anchor=stations.find(st=>kinds.includes(st.festivalLocaleKind));
    const x=walker?.area==='town'?walker.root.position.x:(anchor?.col||30)+.5, z=walker?.area==='town'?walker.root.position.z:(anchor?.row||25)+.5;
    const standingClearance=.6; // Keep the previous strict Euclidean spacing.
    const blockedStandingTiles=new Set(); // Spatial grid allocated only on fallback, not for normal stations.
    for(const other of walkers){
      if(other?.rec?.id===rec.id||other?.area!=='town'||!other?.root?.position)continue;
      const px=other.root.position.x,pz=other.root.position.z; // World position for nearby town-cell clearance.
      if(!Number.isFinite(px)||!Number.isFinite(pz))continue;
      for(let row=Math.floor(pz-.5-standingClearance);row<=Math.floor(pz-.5+standingClearance);row++){
        for(let col=Math.floor(px-.5-standingClearance);col<=Math.floor(px-.5+standingClearance);col++){
          if(Math.hypot(px-col-.5,pz-row-.5)<standingClearance)blockedStandingTiles.add(col+','+row);
        }
      }
    }
    for(let radius=0;radius<=4;radius++)for(let dz=-radius;dz<=radius;dz++)for(let dx=-radius;dx<=radius;dx++){
      if(Math.max(Math.abs(dx),Math.abs(dz))!==radius)continue;
      const c=Math.floor(x)+dx,r=Math.floor(z)+dz;
      if(deps.canStandAt?.('town',c,r)===false)continue;
      if(blockedStandingTiles.has(c+','+r))continue;
      return {area:'town',c,r,pose:'stand',activity:festival().name}; // Preserve the original spiral order and area.
    }
    return {area:walker?.area||'town',c:x-.5,r:z-.5,pose:'stand',activity:festival().name};
  }
  function cancelDance() {
    remembrance = null; // The existing Stop activity input also cancels an unfinished observance.
    clearPendingDance();
    if(dance?.targetNpcId)window.FestivalWheelDanceRuntime?.stop?.('festival-ended');
    else if(dance)window.SocialActionWheel?.stopDance?.('festival-ended');
    dance=null;
  }
  function recoverMissingFestivalGuests(now) {
    const hostWaiting = blossomHostReady() || storyStagePending(); // Recover the host ahead of the nightly recital or blossom hand-in.
    if (!deps?.ensureNpcWalker || (!festivalHours() && !hostWaiting) || deps?.isFestivalSuspended?.()) return;
    if (now - lastMissingGuestCheckAt < 3000) return;
    lastMissingGuestCheckAt = now;
    const present = new Set((deps.getWalkers?.() || []).filter(walker => !walker._doorstepVisitor).map(walker => walker.rec?.id)); // Existing source walkers never need rebuilding.
    const roster = residents(); // Uses the hydrated resident list without reloading portraits for visitors.
    for (let step = 0; step < roster.length && guestRecoveryInFlight.size < MAX_PARALLEL_GUEST_RECOVERIES; step++) {
      const rec = roster[(guestRecoveryCursor + step) % roster.length];
      if (!festivalHours() && rec.id !== 'father_hunundi_hodu') continue; // Daytime hand-in must not rebuild the entire sleeping festival crowd.
      const absence = window.NpcScheduling?.getVisitorPresence?.(rec); // Current absence, rather than existence of any contextual attendance rule.
      if (rec.visitorPresence || (absence && !absence.active) || present.has(rec.id) || guestRecoveryInFlight.has(rec.id)) continue;
      guestRecoveryInFlight.add(rec.id);
      Promise.resolve(deps.ensureNpcWalker(rec.id)).catch(error => {
        window.__farmLog?.(`[festival] guest ${rec.id} recovery failed: ${String(error?.message || error)}`, 'warn', 'npc');
      }).finally(() => guestRecoveryInFlight.delete(rec.id));
    }
    guestRecoveryCursor = roster.length ? (guestRecoveryCursor + MAX_PARALLEL_GUEST_RECOVERIES) % roster.length : 0;
  }
  function update() {
    const now = performance.now(); // Called by gameLoop; no independent animation loop.
    settleFestivalFun();
    const vessel = heldCup || heldBowl;
    if (vessel && (!sharedFeast()||(heldBowl && heldBowl.festivalId !== festival()?.id)||deps?.getArea?.()!=='town'||(deps?.getHeldMode?.() && deps.getHeldMode()!=='item')
      ||(deps?.getActiveItemKey?.() && deps.getActiveItemKey()!==vessel.selectedItemKey)))discardFestivalBowl('left-festival-or-changed-equipment');
    if(seatedMeal && (!heldBowl?.meal || !heldBowl?.uses || deps?.isPlayerSeated?.()===false || !festivalHours()))
      seatedMeal=null;
    if(seatedMeal && !seatedMeal.animating && now>=seatedMeal.nextAt && !document.hidden){
      const playing=deps?.playFestivalBowlDrink?.(()=> {
        const result=eatFestivalBowl();
        if(!result.ok)seatedMeal=null;
        else if(seatedMeal){seatedMeal.animating=false;seatedMeal.nextAt=performance.now()+2700;}
      });
      if(playing)seatedMeal.animating=true;
      else if(deps?.playFestivalBowlDrink)seatedMeal.nextAt=now+500;
      else seatedMeal=null; // Never consume automatically if the actual authored drink animation is unavailable.
    }
    if (now - lastTick < 200) return;
    const elapsed = Math.max(0, Math.min(.5, (now - lastTick) / 1000));
    lastTick = now;
    window.FestivalBlossomHunt?.update?.(); // Share this existing 200ms tick; expiry/trees never add a second frame loop.
    settlePotluckWinnings(); // A finished contest is paid once, after the final festival day, even if no doorstep visit occurs.
    if(festival()?.id==='gorkunash'&&deps?.getArea?.()==='town'&&deps?.isContestReady?.()!==false&&!state.potluckContests[contestYear()+':gorkunash']){
      contestData(); // Create once even when no menu interaction happens.
    }
    if(potluckFeastRefreshPending&&festival()?.id==='gorkunash'&&deps?.getArea?.()==='town'){
      potluckFeastRefreshPending=false;
      window.FestivalProps?.refreshFeast?.(); // Refresh even if a hot-path menu read created the roster before this tick.
    }
    updateDanceInvitation(elapsed);
    registerCupProvider();
    watchStage();
    window.NpcSharedMeals?.update?.(); // Existing low-frequency gathering tick owns meal decisions; no extra frame loop.
    window.FestivalLocaleActivities?.update?.(); // Same 200ms tick drives other festivals; schedule reads stay cached.
    window.FestivalDuels?.update?.(); // The arena uses the existing 5Hz festival owner, not another frame loop.
    recoverMissingFestivalGuests(now); // Festival NPCs remain present even after a lazy den/NPC initialization failure.
    const playing = window.SocialActionWheel?.isDancing?.() || window.MusicMinigame?.state?.active; // Both established social paths remain free to start anywhere.
    if (socialGathering() && festivalHours() && deps?.getArea?.() === 'town' && playing && !deps?.socialPaused?.() && !document.hidden) {
      socialParticipationS += elapsed;
      if (socialParticipationS >= 1) {
        const seconds = Math.floor(socialParticipationS), position = deps.getPlayerTile(); // Award only actual played whole seconds with nearby company.
        socialParticipationS -= seconds;
        for (const walker of deps.getWalkers()) if (walker.area === 'town' && !walker.rec?.dead && Math.hypot(walker.root.position.x-position.c, walker.root.position.z-position.r) <= 3) addFestivalFun(walker.rec.id, seconds * GORKUNASH_SOCIAL_FUN_PER_SECOND);
      }
    } else socialParticipationS = 0;
    // The village observes remembrance without the player. A passerby may join without a menu or action button.
    if (!remembrance && !claimed('remembrance') && festival()?.id === 'tzizkhanash' && festivalHours() && deps?.getArea?.() === 'town'
        && !deps?.isFestivalSuspended?.() && !deps?.isBlocked?.() && !dance && !pendingDance && !window.SocialActionWheel?.isDancing?.()) {
      const shrine = activityProps().find(p=>p.activity?.type === 'remembrance' && atProp(p));
      if(shrine) remembrance={event:eventKey(),propId:shrine.id,elapsed:0}; // Keep the existing twelve-second participation and annual reward.
    }
    if (remembrance) {
      const prop = activityProps().find(p=>p.id===remembrance.propId);
      if (eventKey()!==remembrance.event || !festivalHours() || !atProp(prop) || deps?.isBlocked?.() || deps?.getArea?.() !== 'town') {
        remembrance=null; // Leaving the ceremony or entering combat cancels an unfinished observance.
      } else if (!document.hidden && !deps?.socialPaused?.()) {
        remembrance.elapsed+=elapsed;
        if (remembrance.elapsed>=12) {
          remembrance=null;
          if (!claimed('remembrance')) { mark('remembrance'); allFavor(FESTIVAL_MAX_FAVOR,'remembrance'); commit('Remembrance observed with the townsfolk: +' + FESTIVAL_MAX_FAVOR + ' Favor once this Tzizkhanash.'); }
          else deps.toast?.('You shared a moment of remembrance.',true);
        }
      }
    }
    if (musicParticipation) {
      const prop=activityProps().find(p=>p.id===musicParticipation.propId);
      if (eventKey()!==musicParticipation.event || !festivalHours() || !atProp(prop)
          || !window.MusicMinigame?.state?.active) musicParticipation=null;
      else if (!document.hidden && !deps?.socialPaused?.() && window.MusicMinigame.state.announcedPlaying) {
        musicParticipation.elapsed+=elapsed;
        if (musicParticipation.elapsed>=20) {
          musicParticipation=null;
          if (!claimed('music')) { mark('music'); allFavor(FESTIVAL_MAX_FAVOR,'festival_music'); commit('You played along with the festival musicians: +' + FESTIVAL_MAX_FAVOR + ' Favor with the townsfolk.'); }
        }
      }
    }
    if (deps && now - lastCostumeTick >= 2000) {
      lastCostumeTick = now;
      const maskHours = festival()?.id === 'hachutukara' && hachutukaraOpen();
      const maskedResidents = new Set(maskHours ? residents().map(rec=>rec.id) : []); // One resident lookup per costume refresh pass.
      for (const walker of deps.getWalkers()) {
        const costume = maskHours && maskEligible(walker.rec) && (walker.area==='town' || maskedResidents.has(walker.rec.id)) ? 'hachutukara' : ''; // All living town NPCs, including visitors, and residents arriving from indoors.
        if (costumeState.get(walker) !== costume && (costume || costumeState.has(walker))) {
          costumeState.set(walker, costume); // Claim before the async bake; retry a failed render on the existing two-second tick.
          Promise.resolve(window.NpcWardrobe?.refreshWalkerAppearance?.(walker)).then(ok=>{if(ok===false && costumeState.get(walker)===costume)costumeState.set(walker, costume ? '' : 'hachutukara');}).catch(error=>{if(costumeState.get(walker)===costume)costumeState.set(walker, costume ? '' : 'hachutukara');window.__farmLog?.('[festival mask] '+String(error),'social');});
        } else costumeState.set(walker,costume);
      }
    }
    if (dance?.targetNpcId && (!festivalHours() || deps?.isFestivalSuspended?.() || deps?.isBlocked?.()
        || !(deps?.getWalkers?.()||[]).some(w=>w.rec?.id===dance.targetNpcId && !w.rec.dead && !w.rec.deceased && w.area==='town'))) {
      cancelDance(); // Combat, modal interaction, death, or NPC despawn releases both avatar transforms and their action lock.
    }
    if (dance) {
      const prop = activityProps().find(p => p.id === dance.propId);
      if (eventKey() !== dance.event || !hachutukaraOpen() || (!dance.targetNpcId && !atProp(prop))
          || (dance.targetNpcId
            ? !window.FestivalWheelDanceRuntime?.activeFor?.(dance.targetNpcId)
            : !window.SocialActionWheel?.getDebug?.().dancing)) cancelDance();
      else if (!deps.isBlocked?.() && !document.hidden) {
        dance.elapsed += elapsed;
        if (dance.targetNpcId) {
          // Count only rendered paired-animation seconds. The player's logical tile
          // remains anchored for collision while both avatar visuals orbit together.
          const elapsedPair=window.FestivalWheelDanceRuntime?.elapsedSeconds?.(dance.targetNpcId) || 0;
          const wholeSeconds=Math.max(0,Math.floor(elapsedPair)-(dance.awardedSeconds||0));
          if(wholeSeconds>0){
            dance.awardedSeconds+=wholeSeconds;
            addFestivalFun(dance.targetNpcId,wholeSeconds*GORKUNASH_SOCIAL_FUN_PER_SECOND); // Shared dancing obeys the same event-long cap as ordinary festival music.
            deps.save?.(); // Entire granted-second intervals survive an immediate reload.
          }
        }
        if (dance && !dance.targetNpcId && dance.elapsed >= 20) {
          const key = dance.claimKey; // Preserve identity before releasing the social pose.
          cancelDance();
          if (!claimed(key)) { mark(key); allFavor(FESTIVAL_MAX_FAVOR, 'dance'); commit('Dance completed! +' + FESTIVAL_MAX_FAVOR + ' Favor with the townsfolk.'); }
          else deps.toast?.('A lovely dance. You have already earned this festival’s dance reward.', true);
        }
      }
    }
    window.FestivalUI?.update?.();
  }
  function diagnostics() {
    return { festival:festival()?.id||null,year:deps?year():null,layout:layout()?.activeLayoutId||'default',
      activities:activityProps().map(p=>({id:p.id,type:p.activity.type,col:p.col,row:p.row,locale:p.festivalLocale?.kind})),
      claims:claims(),blessing:state.blessing,activeOfferingEvent:state.activeOfferingEvent,lastOfferingSave,pendingAnimalReleases:pendingAnimalReleases(),dance,festivalWheel:window.FestivalWheelDanceRuntime?.diagnostics?.(),heldBowl,heldCup,seatedMeal,aimedPot:potIndexAtAim(),festivalFun:state.festivalFun,festivalFunEarned:state.festivalFunEarned,festivalFunPaid:state.festivalFunPaid,festivalMealPortions:state.festivalMealPortions,
      dailyFeast:feastMenu().map(m=>({dish:m.label,...(festival()?.id === 'gorkunash' ? {stars:m.score} : {}),ingredients:m.ingredients,effects:m.foodEffects})),contest:contestStandings(),contestReady:deps?.isContestReady?.()!==false,contestRecords:Object.entries(state.potluckContests).map(([event,record])=>({event,startDay:record.startDay,endDay:record.endDay,rivalCount:record.rivalCount,rosterValid:window.FestivalPotluckContest?.validDays?.(record.days,record.rivalCount),favorAwarded:record.favorAwarded,rewarded:record.rewarded})),feastMode:sharedFeast() ? (festival()?.id === 'gorkunash' ? 'rotating-contest' : 'fixed-noncompetitive') : null,fullness:currentFullness(),mealBuffs:foodDurationEntries(),lastError,
      pendingDance:pendingDance?{npcId:pendingDance.targetNpcId,remaining:pendingDance.remaining,settleS:pendingDance.settleS}:null,
      remembrance, musicParticipation, localeActivities:window.FestivalLocaleActivities?.diagnostics?.(), friendlyDuels:window.FestivalDuels?.diagnostics?.(),
      festivalDialogue:window.FestivalDialogue?.diagnostics?.(),sharedMeals:window.NpcSharedMeals?.diagnostics?.(),
      gatheringActive:festivalHours(),gatheringHours:gatheringHoursLabel(),shopsClosed:!deps?.isFestivalSuspended?.() && festivalHours(),
      blossomHost:festival()?.id === 'five_blossoms' ? {ready:blossomHostReady(),target:blossomHostReady()?blossomHostTownTarget():null,walkers:(deps?.getWalkers?.()||[]).filter(w=>w.rec?.id==='father_hunundi_hodu').map(w=>({area:w.area,x:w.root?.position?.x,z:w.root?.position?.z}))} : null, // Dev Companion: determine whether the real host is absent, indoors, or walking to the movable stage.
      fortune:state.blessing?{id:state.blessing.stat,bonus:fortuneBonus(state.blessing.stat),target:window.FestivalCalendar?.blessings?.[state.blessing.stat]?.target}:null,
      maskDyes:festival()?.id === 'hachutukara' && hachutukaraOpen() ? Object.fromEntries([...festivalMaskDyeDebug].filter(([, entry]) => entry.year === year())) : {},
      latestChange:festival()?.id === 'hachutukara' ? 'Arena paper schedule: signups, 45-minute absence, persisted bouts. Ambient mask celebration: Father Hunundi opens the evening on the bandstand with Tanjiki\'s ballad before the live music; personalized mask dyes, medium-to-dark generated wood, swapped Gar-wolf paint/wood layers, seeded Winding Roots framing and physical mask swaps.' : festival()?.id === 'five_blossoms' ? 'Five Blossoms shares Gorkunash NPC buffet, tablemate Fun, buffs and paired dances without any contest or activity board.' : 'Targeted fortune blessings use exact genotype offering selection and the existing festival save/expiry authority.' };
  }
  // The combat loader installs the alcohol bridge asynchronously, so registration is retried until it exists.
  let cupProviderRegistered = false;
  const cupProvider = { // The cup rides the ordinary hold-to-drink, swig-offer, drunkenness and blackout pipeline.
    current: () => heldCup ? { key:CUP_KEY, def:CUP_DEF, remaining:heldCup.swigs, total:heldCup.capacity, stars:3 } : null,
    consumeSwig: () => { if (!heldCup || heldCup.swigs < 1) return { ok:false }; heldCup.swigs--; return { ok:true, remaining:heldCup.swigs, total:heldCup.capacity, stars:3 }; },
    drinkSwig: () => {
      if (!heldCup || heldCup.swigs < 1) return { ok:false, message:'Your cup is empty. Refill it free at the keg.' };
      const drink = window.HobunjiAlcohol?.drinkDef?.(CUP_DEF,3,CUP_KEY);
      if (!drink?.ok) return drink || { ok:false, message:'Nothing to drink.' };
      heldCup.swigs--;
      return { ok:true, message:`${drink.message} ${heldCup.swigs}/${heldCup.capacity} swigs left; the keg refills you free.` };
    },
    onNpcSwig: id => { addFestivalFun(id,CUP_FUN_PER_SWIG); deps?.save?.(); },
  };
  function registerCupProvider() {
    if (cupProviderRegistered) return;
    const bridge = window.HobunjiDrunkGameplayBridge;
    if (!bridge?.registerVirtualDrink) return;
    bridge.registerVirtualDrink(cupProvider);
    cupProviderRegistered = true;
  }
  function init(injected) {
    deps = injected;
    residentCacheAt = -Infinity;
    festivalMaskDyeDebug.clear();
    classifiedMaskDyes = null; // Reload catalog-derived data at festival system initialization. // Reset diagnostics across worlds.
    lastMissingGuestCheckAt = -Infinity;
    guestRecoveryInFlight.clear(); guestRecoveryCursor = 0; // Reset the resident recovery worker during world switches.
    window.FestivalDialogue?.init?.({ getTownMap: deps.getTownMap });
    window.FestivalDuels?.init?.({
      ...deps.duel, getLayout:layout, getWalkers:deps.getWalkers, getNpcs:deps.getNpcs, getArea:deps.getArea,
      getPlayerTile:deps.getPlayerTile, canStandAt:deps.canStandAt, toast:deps.toast, save:deps.save,
      isFestivalDay:()=>festival()?.id==='hachutukara', suspended:deps.isFestivalSuspended,
      open:()=>festival()?.id==='hachutukara'&&hachutukaraOpen(),
      blocked:deps.isBlocked, day, hour:()=>window.CalendarSystem.getHour(), weekday:()=>window.CalendarSystem.currentWeekdayName(), representedHour:()=>window.CalendarSystem.getRepresentedHour(),
    });
    window.FestivalBlossomCeremony?.init?.({getLayout:layout,getWalkers:deps.getWalkers,getArea:deps.getArea}); // Reuses the authored movable festival stage and real NPC walkers.
    window.FestivalPotluckContest?.registerRewardVisit?.(deps,()=>{
      recoverPotluckEntries(); // Farmhouse exits recover overdue donations even after the feast has closed.
      return state.potluckContests;
    },event=>{
      if(state.potluckContests[event]){state.potluckContests[event].rewarded=true;archiveContestProgress(event,state.potluckContests[event]);}
    },day); // Shared doorstep queue awards the prize only on natural dialogue completion.
    const socialConfig = () => window.SCRATCHBONES_CONFIG?.game?.socialRelationships;
    window.NpcFestivalDance?.init?.({
      relationships: () => socialConfig()?.relationships, // Authored partner/family/friend pairs: the same graph the seating system reads.
      isRomanceable,
      inhibition: rec => window.NpcSocialInhibition?.profileFor?.(rec)?.base,
      danceThreshold: value => window.NpcSocialInhibition?.danceThresholdFor?.(value) ?? (value <= 30 ? value : Math.min(99, 30 + (value - 30) * 2)),
      drunkFraction: id => window.HobunjiDrunkGameplayBridge?.npcDrunkFraction?.(id),
      likesDancing: id => (window.SCRATCHBONES_CONFIG?.game?.romance?.likes?.[id] || []).includes('dancing'),
      playerSpouseId: () => window.RomanceSystem?.getSpouse?.()?.npcId || null,
    });
    window.FestivalLocaleActivities?.init?.({
      festival, active:()=>festivalHours()&&!deps.isFestivalSuspended?.(),
      getLayout:layout, getWalkers:deps.getWalkers, residents,
      minutes:()=>worldHour()*60, paused:deps.socialPaused,
      resolve:id=>window.NpcScheduling?.resolveNpcStationTarget?.(id),
    });
    window.NpcSharedMeals?.init?.({
      enabled: () => socialGathering() && festivalHours() && !deps.isFestivalSuspended?.(),
      mealsEnabled: sharedFeast, // Hachutukara has no buffet, bowl queue or keg.
      musicOn: musicPlaying,
      getLayout: layout, getWalkers: deps.getWalkers, minutes: () => worldHour()*60, paused: deps.socialPaused,
      owner:'festivals', canStandAt:deps.canStandAt,
      isMusician: stageDuty,
      companions: rec => {
        const bonds = new Map((window.DialogueContent?.relatedNpcBonds?.(rec.id)||[]).map(([id,weight])=>[id,weight*16])); // Existing household/workplace relation strengths.
        for (const id of window.AmbientDialogue?.friendIdsFor?.(rec.id)||[]) bonds.set(id,Math.max(3,bonds.get(id)||0));
        for (const link of socialConfig()?.relationships||[]) { // Authored spouses, relatives and friends outrank mere housemates when picking a table.
          const weight = socialConfig()?.seating?.baseRelationshipWeights?.[link.type] ?? ({partner:14,family:11,friend:8}[link.type]||0);
          if (!link.members?.includes(rec.id)) continue;
          for (const id of link.members) if (id !== rec.id) bonds.set(id,Math.max(weight,bonds.get(id)||0));
        }
        return bonds;
      },
      visible: deps.canSeeNpc,
      carryBowl: (walker,id) => window.NpcDrinkInteraction?.setAmbientCarry?.({ownerId:`meal:${id}`,root:walker.root,avatarGroup:walker.avatarGroup,itemKey:'festival_bowl'}),
      clearCarry: (id,walker) => { window.NpcDrinkInteraction?.clearAmbientCarry?.(`meal:${id}`); if(walker)window.NpcDrinkInteraction?.stopAutonomous?.(walker); },
      playEat: walker => window.NpcDrinkInteraction?.playAutonomous?.(walker,'festival_bowl'),
      // Keg cups: NPCs draw the same free cup, carry it, and their sips change real sobriety (blackouts included).
      drunkFraction: id => window.HobunjiDrunkGameplayBridge?.npcDrunkFraction?.(id),
      isBlackedOut: id => window.HobunjiDrunkGameplayBridge?.isNpcBlackedOut?.(id) || false,
      drinkNpc: (rec,count,footing) => {
        const result = window.HobunjiDrunkGameplayBridge?.addNpcDrunkenness?.(rec.id,footing,CUP_KEY);
        const stamp = performance.now();
        if (stamp - lastSipSave > 20000) { lastSipSave = stamp; deps.save?.(); } // Alcohol state is saved with the world; batch the writes.
        if (result?.blackout) window.__farmLog?.(`[festival] ${rec.id} passed out after ${count} swigs of keg airag`,'social');
        return result;
      },
      carryCup: (walker,id) => window.NpcDrinkInteraction?.setAmbientCarry?.({ownerId:`cup:${id}`,root:walker.root,avatarGroup:walker.avatarGroup,itemKey:CUP_KEY}),
      clearCup: id => window.NpcDrinkInteraction?.clearAmbientCarry?.(`cup:${id}`),
      playSip: (walker,apply) => window.NpcDrinkInteraction?.playAutonomous?.(walker,CUP_KEY,apply),
    });
    registerCupProvider();
    window.FurnitureTableSystem?.registerService?.('gorkunash-drinks', {
      enabled: () => festival()?.id === 'gorkunash' && festivalHours(),
      buttons: () => [{icon:'🍺',label:heldCup ? `Refill cup (${heldCup.swigs}/${heldCup.capacity})` : 'Take a cup',action:'obj_take_cup',style:'primary',allowed:!deps?.isBlocked?.()}],
      onAction: action => action === 'obj_take_cup' && festival()?.id === 'gorkunash' && festivalHours() && !deps?.isBlocked?.() ? takeOrRefillCup() : fail('The keg is unavailable.'),
    });
    for (const [eventId, serviceId] of [['gorkunash','gorkunash-feast'],['five_blossoms','five-blossoms-feast']]) {
    window.FurnitureTableSystem?.registerService?.(serviceId, {
      enabled: () => festival()?.id === eventId && festivalHours(),
      buttons(target) {
        if (deps?.isBlocked?.()) return [];
        if (target.placement.service.kind === 'bowls') return [{ icon:'🥣', label:'Take bowl', action:'obj_take_bowl', style:'primary', allowed:true }];
        const index = Number(target.placement.service.index), meal = feastMenu()[index]; // Every serving pot carries its own authored menu slot.
        const buttons = meal ? [{ icon:'🍲', label:heldBowl ? 'Fill bowl: ' + meal.label + (eventId==='gorkunash' && meal.id!=='reserved'?' · '+meal.score+'★':'') : 'Take a bowl first', action:'obj_fill_bowl', style:'primary', allowed:!!heldBowl && meal.id!=='reserved' }] : [];
        const held = deps?.getHeldMealChoice?.(); // The normal item wheel determines which dish and quality are donated.
        if (meal?.id !== 'reserved') buttons.push({icon:'📋',label:'Inspect ingredients & effects',action:'obj_inspect_meal',style:'secondary',allowed:true}); // Inspection never consumes a bowl or meal.
        if (eventId === 'gorkunash' && !claimed('potluck') && held && deps.getItemDefs()[held.key]?.isCookedFood) buttons.push({ icon:'🍲',label:'Contribute held meal',action:'obj_contribute_meal',style:'secondary',allowed:true });
        return buttons;
      },
      onAction(action, target) {
        if (!festivalHours() || festival()?.id !== eventId || deps?.isBlocked?.()) return fail('This serving table is closed.');
        if (action === 'obj_take_bowl' && target.placement.service.kind === 'bowls') return takeFestivalBowl();
        if (action === 'obj_fill_bowl' && target.placement.service.kind === 'meal') return fillFestivalBowl(Number(target.placement.service.index));
        if (action === 'obj_inspect_meal' && target.placement.service.kind === 'meal') {
          const index = Number(target.placement.service.index);
          return feastDishDetails(index)?.id !== 'reserved' && window.FestivalUI?.openFeast?.(index)
            ? {ok:true} : fail('The dish cannot be inspected right now.');
        }
        if (action === 'obj_contribute_meal' && eventId === 'gorkunash') {
          const held = deps?.getHeldMealChoice?.();
          const stars = held?.stars ?? window.CookingSystem?.peekLowestQuality?.(held?.key); // Uses PackHold's selected tier through the existing quality owner.
          const choice = qualityChoices('potluck').find(item=>item.key===held?.key && item.stars===stars);
          return choice ? handlers.get('potluck')(choice) : fail('Hold a cooked meal to contribute it.');
        }
        return fail('Aim directly at a pot or the stack of bowls.');
      },
      decorate(holder, record) {
        if (record.service.kind !== 'meal') return;
        const available = feastMenu()[Number(record.service.index)]?.id !== 'reserved'; // An empty reserved pot keeps its real vessel and only hides the liquid.
        holder.traverse?.(node=>{ if (node.userData?.authoredPart?.kind==='liquidSurface' && node.visible!==available) node.visible=available; });
      },
    });
    }
    window.NpcWardrobe?.registerAppearanceDecorator('festivals', festivalMaskAppearance);
    window.NpcScheduling?.registerTargetOverride('festivals', npcTarget);
    window.NpcScheduling?.registerTargetOverride('fight-club',rec=>window.FestivalDuels?.clubAttendance?.(rec),-10); // Ordinary club attendance yields to festival duties and higher-priority quests.
    window.EffectBuffBar?.registerProvider('festivals', () => [...buffEntries(), ...foodDurationEntries()]);
    window.CookingSystem?.registerExternalFoodProvider?.('gorkunash-feast', festivalFoodStacks); // One provider prevents doubling the food buffs when two festival services are registered.
  }
  registerActivity('welcome', () => ({ ok: true }));
  registerActivity('remembrance', (payload, prop) => {
    if (!festivalHours() || festival()?.id!=='tzizkhanash') return fail('The remembrance gathering is not underway.');
    if (remembrance || dance || pendingDance || window.SocialActionWheel?.isDancing?.()) return fail('Finish your current activity before joining the remembrance.');
    remembrance={event:eventKey(),propId:prop.id,elapsed:0}; // Timer advances only during unpaused play inside this locale.
    return commit('You join the remembrance. Stay with the mourners for twelve seconds to complete the observance.');
  });
  registerActivity('potluck', payload => {
    if(festival()?.id!=='gorkunash'||!festivalHours()||deps?.isFestivalSuspended?.())return fail('The potluck is not underway.');
    if(claimed('potluck'))return fail('You have already contributed a meal to this Gorkunash.');
    const definition=deps.getItemDefs()[payload.key];
    if(!definition?.isCookedFood)return fail('Choose a cooked meal and a quality you still have.');
    const contest=contestData(false);
    if(!contest||!window.FestivalPotluckContest.validDays(contest.days,contest.rivalCount))return fail('The contest roster is not ready. Your meal has not been consumed.');
    if(contest.entry)return fail('You have already contributed a meal to this Gorkunash.');
    if(day()<contest.startDay||day()>=contest.endDay)return fail('This contest is outside its recorded dates.');
    const snapshot=contestIngredients(definition,payload.stars,!Number.isFinite(definition.festivalContestScore));
    const entry={key:payload.key,stars:payload.stars,label:definition.label||payload.key,
      score:window.FestivalPotluckContest.scoreCooked(definition,payload.stars,deps.getItemDefs()),
      ingredients:snapshot.ingredients,estimatedQuality:snapshot.estimated,
      estimatedEffects:snapshot.estimatedEffects,foodEffects:{...(definition.foodEffects||{})}};
    if(!consumeChoice('potluck',payload))return fail('Choose a cooked meal and a quality you still have.');
    contest.entry=entry; // Assignment and claim precede the single normal save.
    mark('potluck',{key:payload.key,stars:payload.stars,day:day(),favorRewardVersion:1,startDay:contest.startDay,endDay:contest.endDay,
      entry:JSON.parse(JSON.stringify(entry)),contestArchive:{startDay:contest.startDay,endDay:contest.endDay,
        rivalCount:contest.rivalCount,days:JSON.parse(JSON.stringify(contest.days)),favorAwarded:false,rewarded:false}}); // Restore the exact submitted competition, not just the dish.
    feastCache = null; // The seventh physical serving pot becomes available immediately.
    return commit(`Entered ${definition?.label||payload.key} in the potluck. The seven-day winner receives ${FESTIVAL_MAX_FAVOR} Favor with each resident.`);
  });
  registerActivity('offering', payload => {
    if (festival()?.id !== 'tzizkhanash' || !festivalHours()) return fail('The ancestor offering ceremony is not underway.');
    if (claimed('offering')) return fail('You have already made this year’s offering.');
    const preview=offeringPreview(payload?.key,payload?.stars,payload?.variant);
    if (!preview || !window.FestivalCalendar.blessings[preview.stat])
      return fail('Choose a valid keepsake or a young creature to release.');
    if (preview.mode==='release' && (state.animalReleases?.length||0)>=128)
      return fail('Too many creatures are awaiting their wilderness release.');
    const event = eventKey(), offeredDay = day(), priorBlessing = state.blessing, priorActiveEvent = state.activeOfferingEvent; // Roll back precisely this offering on a rejected save.
    const priorClaims = state.claims[event] ? {...state.claims[event]} : null;
    const priorReleaseCount = state.animalReleases.length, priorCount = Number(deps.inventory[payload.key]) || 0;
    const alchemy = window.AlchemySystem; // Potions can also be keepsakes; their recipe provenance must survive a failed debit.
    const priorPotions = alchemy?.parseBrewedItemKey?.(payload.key) ? alchemy.serializePotionBatches?.() : null;
    let attemptedSave = false, saveSucceeded = false, saveError = null;
    const finalize = genotype => {
      if (preview.mode==='release') {
        state.animalReleases.push({id:event+':release:'+state.animalReleases.length,
          key:payload.key,species:preview.species,stars:payload.stars,createdDay:offeredDay,genotype:genotype || null});
      }
      state.blessing={stat:preview.stat,level:preview.level,expiresDay:offeredDay+336,
        sourceItem:payload.key,sourceStars:payload.stars,mode:preview.mode,
        scarcityFactor:preview.scarcityFactor,valueFactor:preview.valueFactor,
        effortFactor:preview.effortFactor,traitFactor:preview.traitFactor,source:preview.source,sourceLabel:preview.sourceLabel};
      state.activeOfferingEvent = event; // Persist replacement order even when Festival Test carries a future-year receipt into the present.
      mark('offering',{key:payload.key,stars:payload.stars,variant:payload.variant || null,mode:preview.mode,species:preview.species,
        stat:preview.stat,level:preview.level,expiresDay:state.blessing.expiresDay,scarcityFactor:preview.scarcityFactor,
        valueFactor:preview.valueFactor,effortFactor:preview.effortFactor,traitFactor:preview.traitFactor,
        source:preview.source,sourceLabel:preview.sourceLabel}); // Redundant exact expiry enables recovery without extending the blessing.
      attemptedSave = true;
      try {
        if (deps.save?.(true) !== true) throw new Error('Member save rejected');
        saveSucceeded = true;
        return true; // The same write persists the offering, quality, lineage, blessing and current calendar.
      } catch (error) { saveError = String(error?.message || error); return false; }
    };
    let consumed, persisted = false;
    try {
      consumed = consumeChoice('offering',payload,finalize);
      if (consumed && consumed.ok !== false) persisted = typeof payload.variant === 'string' ? saveSucceeded : finalize(null);
    } catch (error) { saveError = String(error?.message || error); }
    if (!persisted) {
      const removed = priorCount - (Number(deps.inventory[payload.key]) || 0); // Refund only an actual debit, not a stale selection.
      if (removed > 0) {
        deps.inventory[payload.key] = priorCount;
        window.CookingSystem.recordItemQuality(payload.key,payload.stars,removed);
        if (priorPotions) alchemy.restorePotionBatches?.(priorPotions,deps.inventory);
      }
      state.blessing = priorBlessing;
      state.activeOfferingEvent = priorActiveEvent;
      state.animalReleases.length = priorReleaseCount;
      if (priorClaims) state.claims[event] = priorClaims; else delete state.claims[event];
      if (attemptedSave || saveError || consumed?.saveFailed) {
        lastOfferingSave = { status:'rejected', event, error:saveError || 'Offering transaction rejected' };
        deps.refresh?.();
        window.EffectBuffBar?.refresh(true);
        return fail('Offering could not be saved. Your offering and previous blessing were retained. Check Save Diagnostics and retry.');
      }
      return fail('That exact offering is no longer in your bag. Choose it again.');
    }
    lastOfferingSave = { status:'committed', event, expiresDay:state.blessing.expiresDay };
    const verb=preview.mode==='release'?'set free for its native wilderness':'placed on the ancestor pyre';
    return commit(`${payload.key} ${verb}. ${window.FestivalCalendar.blessings[preview.stat].label} level ${preview.level} for 336 days (rarity ×${preview.scarcityFactor.toFixed(2)}). Your previous blessing is replaced.`,true);
  });
  registerActivity('gifts', payload => {
    const rec = deps.getNpcs().find(npc => npc.id === payload.npcId); // Every eligible NPC can give once; the registry supplies named and loaded procedural NPCs.
    if (!rec || rec.deceased || rec.dead || String(rec.homeId || '').includes('deceased') || favorHearts(rec.id) < 3) return fail('This friend needs at least three hearts of Favor.');
    if (claimed(`gift:${rec.id}`)) return fail('You have already received this friend’s Mountaindawn gift.');
    const recipes = Object.values(window.AlchemySystem?.RECIPE_DEFS || {}).filter(recipe => recipe.useMode === 'drink' && recipe.traits?.drive === 'restore');
    if (!recipes.length) return fail('Gift supplies are still loading.');
    const hash = [...rec.id].reduce((sum, letter) => sum + letter.charCodeAt(0), year()); // Stable annual reward prevents rerolling by closing the menu or reloading.
    const recipe = recipes[hash % recipes.length];
    const key = window.AlchemySystem.ensureRecipeItemDef(recipe.id, 2); // Existing high-potency restorative, with normal inventory/use semantics.
    if (!grantItem(key, 2, 5)) return fail('Make room for your gift first.');
    mark(`gift:${rec.id}`);
    return commit(`${rec.name || rec.displayName || rec.id} gives you 2 × ${deps.getItemDefs()[key].label}.`);
  });
  function refreshSavedCandy() { // Restore the canonical potent definition even for legacy candy already in a returning player's pack.
    if (!(deps?.inventory?.festivalSweet > 0)) return false;
    window.CookingSystem?.registerCookedDefinition?.('festivalSweet',SWEET_DEFINITION);
    return true;
  }
  // The ordinary Talk entry calls this once; no activity wheel, modal, or dedicated input.
  function greetHachutukara(walker) {
    if (festival()?.id !== 'hachutukara' || !hachutukaraOpen() || deps?.getArea?.() !== 'town' || walker?.area !== 'town' || walker._doorstepVisitor || walker.rec?.dead || walker.rec?.deceased) return false;
    const rec = residents().find(npc=>npc.id===walker.rec?.id);
    const position = deps?.getPlayerTile?.(), target = walker.root?.position; // Prevent a remote or stale conversation collecting candy.
    if (!rec || !position || !target || !Number.isFinite(position.c) || !Number.isFinite(position.r) || !Number.isFinite(target.x) || !Number.isFinite(target.z) || Math.hypot(position.c-target.x,position.r-target.z)>6) return false;
    const gifts = []; // Only successfully granted items consume annual claims.
    if (!claimed(`sweet:${rec.id}`)) {
      window.CookingSystem?.registerCookedDefinition?.('festivalSweet', SWEET_DEFINITION);
      if (grantItem('festivalSweet', SWEET_COUNT, 5)) { mark(`sweet:${rec.id}`); gifts.push(`${SWEET_COUNT} Hachutukara sweets`); }
    }
    if (!claimed('mask')) {
      const article = maskArticle(rec, true); // A physical, dyed mask remains in Pack until the player transfers it to Gear.
      const grant = window.EquipmentPanel?.grantPackClothing;
      const awarded = article.colorA && article.colorB && article.weaving && grant?.(article, {deferCommit:true}); // Never consume the annual claim on an ID-only or unpatterned grant.
      if (awarded) { mark('mask'); window.HobunjiQuickSave?.recordFestivalMask?.(article.cosmeticId, awarded.uid); gifts.push('an animal mask'); }
    }
    if (!gifts.length) return false;
    commit(`${rec.name || rec.displayName || rec.id} gives you ${gifts.join(' and ')}. Happy Hachutukara!`);
    return true;
  }
  registerActivity('dance', (payload, prop) => {
    if (prop.festivalLocale && !festivalHours()) return fail('The dance gathering has not begun.');
    if (dance || remembrance) return fail('Finish your current activity first.');
    if (!window.SocialActionWheel?.startDance?.('gentle-twirl', 'tpose-jiggle')) return fail('The dance could not start.');
    dance = { propId: prop.id, event: eventKey(), elapsed: 0, claimKey: 'dance' };
    window.FestivalUI.close();
    deps.toast('Dance inside the marked court for 20 seconds. Leaving cancels; the Favor reward is once per festival.', true);
    return { ok: true };
  });
  registerActivity('music', (payload, prop) => {
    if (!festivalHours()) return fail('The music gathering is not underway.');
    if (window.Shattercasks?.heldBurdenInfo?.()) return fail('Free your hands before playing an instrument.');
    window.FestivalUI.close();
    window.MusicMinigame?.beginPlayerSession();
    if (!window.MusicMinigame?.state?.active) return fail('Equip a Kurraya before joining the musicians.');
    musicParticipation={event:eventKey(),propId:prop.id,elapsed:0}; // Count active time after the player actually sounds a note.
    return {ok:true};
  });
  registerActivity('liquor', () => takeOrRefillCup()); // The festival keg: a free temporary cup, not a bottle for the bag.
  window.FestivalSystem = { init, festival, year, claims, claimed, residents, favorHearts, qualityChoices, offeringPreview, pendingAnimalReleases, hasPendingAnimalReleases, acknowledgeAnimalRelease, registerActivity, perform, actionButton, npcRewardAction, receiveNpcReward, nearestActivity, activityProps, atProp, update, cancelDance, giftMultiplier, blessingMultiplier, fortuneBonus, fortuneMultiplier, serialize, restore, diagnostics, blessingSaveDiagnostics, MASKS, STORY, SWEET_COUNT, SWEET_DEFINITION, hachutukaraOpen, storyTarget, storyPhase, storyStagePending, greetHachutukara, refreshSavedCandy,
    socialOptionsFor, tradeMask, festivalHours, gatheringHoursLabel, shopsClosedFor, silencesTownMusic, musicPlaying, feastMenu, feastDishDetails, contestStandings, festivalBowl, festivalCup, heldVessel, vesselDef, takeOrRefillCup, takeFestivalBowl, fillFestivalBowl, eatFestivalBowl, currentFullness, addFestivalFun, askFestivalDance, festivalFoodStacks,
    discardFestivalBowl, potIndexAtAim, seatedMealAction, toggleSeatedMeal, isDiningSeat, settleTestRewards, get pendingDance() { return pendingDance; }, get dance() { return dance; }, getNpcs: () => deps?.getNpcs?.() || [] };
})();
