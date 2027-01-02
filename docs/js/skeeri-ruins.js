// Ruin-only Skeeri. Uses WildlifeSpawn's creature roster/tick, the shared
// flying rig and Tzatzul body sweep, and real Hronal Witch-bomb burdens.
(() => {
  'use strict';
  if (window.SkeeriRuins) return;

  const MAP_ID = 'map_i_dev_random_ruin'; // The currently supported generated-ruin map; never spawn these in wilderness ecology.
  const RIG_URL = 'config/creatures/skeeri-flying-rig.json'; // Authored wings, folded pose and burden-grip socket.
  const SPRITES = Object.freeze({
    flying:'assets/creaturesprites/skeeri_planebent_flying.png',
    perched:'assets/creaturesprites/skeeri_planebent_perched.png',
    wings:'assets/creaturesprites/skeeri_wings.png',
  }); // The existing authoring sprites serve every size; actor scale supplies the differences.
  // Authored eye layers (same 800x494 canvas as the eyeless body poses): socket ink,
  // iris and highlight. Planebent eyes take the genotype's glowing eye dye; natural
  // (non-planebent) eyes keep their authored gray: they have no colored eyes.
  const EYES = Object.freeze({
    planebent:'assets/creaturesprites/skeeri_planebent_eye.png',
    natural:'assets/creaturesprites/skeeri_eye.png',
  });
  const SPECIES = Object.freeze({
    small: {key:'skeeri-small',label:'Small Skeeri',size:'small',width:.65,health:18,damage:7,speed:7.5},
    medium:{key:'skeeri-medium',label:'Skeeri',size:'medium',width:1.15,health:54,damage:13,speed:6.8},
    large: {key:'skeeri-large',label:'Large Skeeri',size:'large',width:2.2,health:125,damage:17,speed:12},
  }); // A single flight engine applies size-specific combat tuning.
  const LICH_HUES = Object.freeze({ // Mirrors HarlyaoLichCombat.TYPE_DEFS, the owner of each tradition's robe dye hue family.
    hronal:Object.freeze(['red','red_orange','orange','yellow_orange','yellow']),
    tothal:Object.freeze(['green_blue','blue']),
    kanthic:Object.freeze(['blue_indigo','indigo','indigo_violet','violet']),
  });
  const BODY_VARIANTS = Object.freeze(['dusty','muted','dark_muted']); // Natural-looking entries from the same existing dye families liches use.
  const HUE_ORDER = Object.freeze(['red','red_orange','orange','yellow_orange','yellow','yellow_green','green','green_blue','blue','blue_indigo','indigo','indigo_violet','violet']); // Used only to find immediately adjacent fur-marking hue families.
  const HUE_ANGLES = Object.freeze([0,15,30,45,60,90,120,180,240,255,270,285,300]); // Mirrors authored dye family angles; 60-degree gaps are not a slight fur color excursion.
  const EYE_VARIANTS = Object.freeze(['pure','bright']); // Deliberately uncanny vivid dyes within those same families, never a complementary hue from another tradition.
  const BODY_GROUPS = Object.freeze({ // Fallback natural swatches if the normal dye catalog has not loaded yet.
    hronal:Object.freeze(['#854e48','#875a42','#967d55','#605052']), // Muted reds, rust orange and ochre, not an unrelated brown dye.
    tothal:Object.freeze(['#497a75','#5f788d','#526d91','#7d9497']), // Sea-glass green-blue and foggy blue; no indigo fallback.
    kanthic:Object.freeze(['#555c83','#56506b','#6b536d','#514765','#808080']), // Ash-indigo, violet and canonical Kanthic neutral gray.
  });
  const EYE_GROUPS = Object.freeze({ // Fallback vivid entries in the actual tradition, rather than the lich's inverse-color glyph.
    hronal:Object.freeze(['#ff3737','#ff8027','#ffcc19']),
    tothal:Object.freeze(['#04ffdb','#2b98ff','#5676ff']),
    kanthic:Object.freeze(['#654cff','#8b35ff','#d72aff','#ff4ef0']),
  });
  const EYE_MARKER = '#7F00FF'; // The exact purple source family already used for maskbound mask/lich eye dye.
  const MEAT_KEY = 'skeeriMeat'; // Shared meat item yielded by all three ruin Skeeri sizes.
  const HIDE_KEY = 'skeeriHide'; // Shared hide item retains the killed bird's palette through AnimalHides.
  const HATCH_OPEN_SECONDS = .65; // Stone hatch slides upward before the concealed enemies emerge.
  const ACTIVATION_RADIUS = 5; // Concealed proximity compartments now react before the player reaches the wall hatch.
  const MECHANISM_TRIGGER_RADIUS = 9; // Puzzle-triggered hatches react across larger rooms on the same floor.
  const SHAFT_RADIUS = 19; // Bomber only makes attack runs while the player is in the shaft.
  const clamp = (v,a,b) => Math.max(a,Math.min(b,Number(v)||0));
  const hash = str => {let h=2166136261;for(const ch of String(str))h=Math.imul(h^ch.charCodeAt(0),16777619)>>>0;return h;}; // Separate deterministic rolls do not perturb the generator RNG.
  const distance = (a,b) => Math.hypot(a.x-b.x,a.z-b.z); // Flight/trigger distances are measured in world tiles.
  const snapshot = {mounts:0,hatchesOpened:0,spawned:0,dives:0,hits:0,bombRuns:0,bombsDropped:0,orbits:0,loiters:0,flightCollisions:0,interruptedFlights:0,failedSpawns:0,eyeMarkerPixels:0,furPatternPixels:0,wingPatternPixels:0,bakedPalettes:0,genotypeCacheHits:0,genotypeReleases:0,flockMounts:0,flockSpawned:0,flockDiveDeferrals:0,flockRecoveries:0,flockAlerts:0,prewarmRequests:0,prewarmReady:false,prewarmFailures:0,lastError:null}; // Readable on mobile without developer console.
  let deps = null; // Injected once by WildlifeSpawn.init: authoritative player, factory and hostile collection.
  let owner = null; // Exactly one disposable generated-ruin encounter session.
  let mineFlock = null; // At most one planebent Town Mine flock session (floors 61..90); see mountFlock.
  const genotypeCache = new Map(); // genotype key -> {refs, images, textures}: birds sharing a genotype share baked sprites/GPU maps.
  const FLOCK_MAX_CONCURRENT_DIVES = 3; // A mine flock staggers its attacks instead of diving as one wall of birds.
  const FLOCK_DIVE_GAP_S = .45; // Minimum spacing between two flock dive starts.
  const FLOCK_RECOVERY_FAILURES = 8; // Consecutive blocked legs before a bird is re-seated at its adapter's safe recovery point.
  let rigAssets = null; // Resolved shared masks allow prewarmed live birds to mount before their first draw.
  let rigPromise = null; // Shared immutable sprite/JSON download across all three Skeeri sizes.
  let rawRigPromise = null; // Authored rig JSON alone: the shoulder curl needs no sprite decode or masks.

  function traditionOf(value) {return Object.hasOwn(LICH_HUES,String(value))?String(value):'hronal';} // Reject nonexistent lich theme IDs.
  function catalogPalette(theme,variants,addNeutrals=false,overrideHues=null) {
    const catalog=window.SCRATCHBONES_CONFIG?.game?.dyes?.catalog || window.ScratchbonesAccount?.getDyeCatalog?.() || []; // Same authored dye swatches as lich wardrobe.
    const available=new Map(catalog.filter(entry=>/^#[0-9a-f]{6}$/i.test(entry?.hex||'')).map(entry=>[entry.id,entry.hex]));
    const tradition=window.HarlyaoLichCombat?.TYPE_DEFS?.[theme]; // Prefer the owner of lich color groups, not a second independent range.
    const hues=overrideHues || tradition?.hues || LICH_HUES[theme];
    const ids=variants.flatMap(variant=>hues.map(hue=>'dye:CLOTH:'+variant+'_'+hue));
    if(addNeutrals)ids.push(...(tradition?.neutralDyes || ['dye:CLOTH:white','dye:CLOTH:gray','dye:CLOTH:charcoal']));
    return ids.filter(id=>available.has(id)).map(id=>({id,hex:available.get(id)}));
  }
  function patternNeighborHues(theme) {
    const family=window.HarlyaoLichCombat?.TYPE_DEFS?.[theme]?.hues || LICH_HUES[theme]; // Authoritative boundaries of this lich's dye group.
    const order=window.SCRATCHBONES_CONFIG?.game?.dyes?.hueFamilies?.map(hue=>hue.id)||HUE_ORDER;
    const first=order.indexOf(family[0]),last=order.indexOf(family[family.length-1]);
    if(first<0||last<0)return []; // A malformed custom palette cannot accidentally widen the permitted eye range.
    const neighbors=[{hue:order[(first+order.length-1)%order.length],edge:family[0]},
      {hue:order[(last+1)%order.length],edge:family[family.length-1]}]; // Only the actual ends of the canonical hue band can expand.
    const cfg=window.SCRATCHBONES_CONFIG?.game?.dyes?.hueFamilies||[];
    const degrees=hue=>Number(cfg.find(item=>item.id===hue)?.hueAngle ?? HUE_ANGLES[HUE_ORDER.indexOf(hue)]);
    return neighbors.filter(({hue,edge})=>{
      const a=degrees(hue),b=degrees(edge);
      return !family.includes(hue) && !(theme==='tothal' && hue.includes('indigo')) // Indigo is Kanthic-only, including fur markings.
        && Number.isFinite(a) && Number.isFinite(b)
        && Math.abs((a-b+540)%360-180)<=30; // A slight 15–30° fur drift, not a 60° leap to an unrelated hue.
    }).map(item=>item.hue);
  }
  // Natural Skeeri use the same weighted mammalian coat colors as ordinary
  // livestock, independently of the planar dye families. Eyes stay undyed.
  const NATURAL = 'natural';
  const NATURAL_FALLBACK = Object.freeze([ // Used only before config is available (e.g. standalone previews).
    {id:'soot-brown',hex:'#5b4c43',weight:4},
    {id:'charcoal',hex:'#55585c',weight:4},
    {id:'cream',hex:'#c7aa77',weight:4},
    {id:'fawn',hex:'#a47650',weight:4},
    {id:'sable',hex:'#714c37',weight:4},
  ]);
  const isNatural = palette => palette?.theme === NATURAL;
  function naturalPalette(identity) {
    const configured = window.SCRATCHBONES_CONFIG?.game?.creatureGenetics?.palettes?.default;
    const valid = Array.isArray(configured) ? configured.filter(entry=>/^#[0-9a-f]{6}$/i.test(entry?.hex||'')) : [];
    const coats = valid.length ? valid : NATURAL_FALLBACK; // Read the canonical weighted palette once per seeded genotype, not per frame.
    const pick = (pool, seed) => {
      const total = pool.reduce((sum,entry)=>sum+(entry.weight||1),0);
      let bits = hash(seed); // Avalanche the FNV seed so sequential mine IDs do not cluster in adjacent color buckets.
      bits = Math.imul(bits ^ (bits >>> 16), 0x85ebca6b);
      bits = Math.imul(bits ^ (bits >>> 13), 0xc2b2ae35);
      let roll = (((bits ^ (bits >>> 16)) >>> 0)/4294967296)*total;
      for (const entry of pool) { roll -= entry.weight||1; if (roll<0) return entry; }
      return pool[pool.length-1];
    };
    const body = pick(coats,String(identity));
    const alternatives = coats.filter(entry=>entry.hex!==body.hex); // Prefer visibly distinct inherited A/B pigments when available.
    const pattern = pick(alternatives.length?alternatives:coats,String(identity)+':fur-pattern');
    return {theme:NATURAL,body:body.hex,pattern:pattern.hex,eyes:'#333333',
      bodyDyeId:null,patternDyeId:null,eyeDyeId:null};
  }
  function paletteFor(theme,identity) {
    if(theme===NATURAL)return naturalPalette(identity);
    const family=traditionOf(theme),slot=hash(String(identity)); // Stable appearance independent of AI RNG and encounter order.
    const bodies=catalogPalette(family,BODY_VARIANTS,false); // No neutral dyes on the body: a white/gray multiply leaves the green base sprite uncolored so only the shaded markings looked tinted.
    const corePatterns=catalogPalette(family,BODY_VARIANTS,family==='kanthic');
    const neighborPatterns=catalogPalette(family,BODY_VARIANTS,false,patternNeighborHues(family));
    const eyes=catalogPalette(family,EYE_VARIANTS); // Deliberately NO neighboring hues, even if fur markings can use them.
    const patternRoll=hash(String(identity)+':fur-pattern');
    const body=bodies.length?bodies[slot%bodies.length]:null;
    const patternPool=patternRoll%4===0 && neighborPatterns.length?neighborPatterns:corePatterns; // One in four patterns can stray by one hue step.
    const pattern=patternPool.length?patternPool[Math.floor(patternRoll/4)%patternPool.length]:null;
    const eye=eyes.length?eyes[hash(String(identity)+':eye')%eyes.length]:null;
    const fallback=BODY_GROUPS[family][slot%BODY_GROUPS[family].length];
    return {theme:family,body:body?.hex||fallback,pattern:pattern?.hex||BODY_GROUPS[family][(slot+1)%BODY_GROUPS[family].length],
      eyes:eye?.hex||EYE_GROUPS[family][hash(String(identity)+':eye')%EYE_GROUPS[family].length],
      bodyDyeId:body?.id||null,patternDyeId:pattern?.id||null,eyeDyeId:eye?.id||null}; // Mobile diagnostics expose the exact three independently selected colors.
  }

  function dungeonPalette(theme,seed){
    return Object.freeze(paletteFor(theme,String(Number(seed)>>>0)+':dungeon-skeeri'));
  } // One deterministic color family for every size, nest and egg in the same ruin.
  const COAT_SHADE_REFERENCE=191; // Measured dominant RGB (153,191,153) in the three authored poses.
  function isGreenCoat(r,g,b) {
    // The source contains two green pigments, including very dark antialiased shadows.
    // No independent green accent exists in these PNGs.
    return g>r && g>b;
  }
  function shade(g,peak) {return Math.min(255,Math.round(255*g/peak));}
  function eyeMarkerShade(r,g,b) {
    // Same shaded #7F00FF marker-family rule as portrait-utils.js pixelDyeLayerImage:
    // the original source scaled by brightness, NOT any vaguely purple pixel.
    // Separates the VFX eye from mint body/markings before either receives tint.
    const k = Math.max(r,g,b) / 255; // Marker brightness retained in the independently tinted eye, including dark painted pixels.
    // The raw PNG contains 1,922 blue-dominant pixels, all in the same eye
    // rectangle. Include the measured antialias fringe (G reaches 11).
    return k>0 && b>r && b>g && Math.abs(r-127*k)<=10
      && g<=12 ? Math.min(1,k) : 0;
  }
  function separateEyeMarker(image,extractEyes=true) {
    if(typeof document==='undefined')return {body:image,glow:null,pattern:null,details:null,marked:0,patternPixels:0,detailPixels:0};
    const width=image.naturalWidth||image.width,height=image.naturalHeight||image.height; // Source-space masks share the pose's geometry exactly.
    const canvas=()=>Object.assign(document.createElement('canvas'),{width,height});
    const body=canvas(),bodyCtx=body.getContext('2d',{willReadFrequently:true});
    bodyCtx.drawImage(image,0,0,width,height);
    const pixels=bodyCtx.getImageData(0,0,width,height);
    const core=canvas(),coreCtx=core.getContext('2d'),eyes=coreCtx.getImageData(0,0,width,height);
    const marking=canvas(),markingCtx=marking.getContext('2d'),pattern=markingCtx.getImageData(0,0,width,height);
    const accents=canvas(),accentCtx=accents.getContext('2d'),details=accentCtx.getImageData(0,0,width,height);
    const peak=COAT_SHADE_REFERENCE; // Use one reference across flying, folded and wing art.
    const source=pixels.data.slice(),mask=new Uint8Array(source.length>>2); // Immutable source RGBA and compact per-pixel class for rig-mount baking.
    let marked=0,patternPixels=0,detailPixels=0;
    for(let i=0;i<pixels.data.length;i+=4) {
      const r=pixels.data[i],g=pixels.data[i+1],b=pixels.data[i+2],a=pixels.data[i+3];
      if(!a)continue;
      const eyeShade = extractEyes?eyeMarkerShade(r,g,b):0; // The purple source swatch and its darker painted shades belong only to the eye/VFX layer.
      if(eyeShade) {
        eyes.data[i]=eyes.data[i+1]=eyes.data[i+2]=Math.round(255*eyeShade); // Preserve authored shaded eye contours rather than flattening every marked pixel to white.
        eyes.data[i+3]=a;
        pixels.data[i+3]=0; // Eyes are extracted before any fur or detail classification.
        mask[i>>2]=3;marked++;
      } else if(isGreenCoat(r,g,b)) {
        const gray=shade(g,peak); // Preserve natural shadow gradients while removing green pigment.
        pixels.data[i]=pixels.data[i+1]=pixels.data[i+2]=gray;
        mask[i>>2]=1;
        if(g<peak*.81) {
          mask[i>>2]=2;
          pattern.data[i]=pattern.data[i+1]=pattern.data[i+2]=gray; // Coat shadow class; baked with the body dye (see paletteLookup), counted for diagnostics.
          pattern.data[i+3]=a;
          pixels.data[i+3]=0; // A pattern pixel belongs to its own tinted layer, never the underlying body as well.
          patternPixels++;
        }
      } else if(Math.max(r,g,b)>48) {
        details.data[i]=r;details.data[i+1]=g;details.data[i+2]=b;details.data[i+3]=a;
        pixels.data[i+3]=0; // White/colored accents are drawn once, without body tint.
        detailPixels++;
      } // Dark ink stays on the original body plane so the silhouette remains crisp.
    }
    bodyCtx.putImageData(pixels,0,0);
    if(patternPixels)markingCtx.putImageData(pattern,0,0);
    if(detailPixels)accentCtx.putImageData(details,0,0);
    if(marked)coreCtx.putImageData(eyes,0,0);
    const glow=marked?canvas():null,ctx=glow?.getContext('2d'); // Reused eye mask; never rebuilt in the frame loop.
    if(ctx){
      ctx.filter='blur(12px)';ctx.globalAlpha=.8;ctx.drawImage(core,0,0);
      ctx.filter='none';ctx.globalAlpha=1; // The baked opaque core already carries its exact dye; don't add a second full-strength core.
    }
    return {body,glow,pattern:patternPixels?marking:null,details:detailPixels?accents:null,marked,patternPixels,detailPixels,source,mask,width,height};
  }
  function rgb(hex) {
    return [1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)); // Validated per-bird dye swatches.
  }
  function paletteLookup(palette) {
    // Only 256 possible intensities per dye: calculate the rounded RGB once,
    // instead of repeating multiplication and rounding for every sprite pixel.
    const table=new Uint8Array(4*256*3);
    // Class 2 is the authored cel SHADOW of the coat (the darker of the two
    // source greens), not a marking: it takes the body dye at its darker
    // shade. Tinting it with palette.pattern inverted lighting and showed
    // green/white "shadows". palette.pattern stays reserved for real marking art.
    for(const [kind,hex] of [[1,palette.body],[2,palette.body],[3,palette.eyes]]){
      const color=rgb(hex);
      for(let level=0;level<256;level++){
        const factor=kind===3?level/255:Math.min(1,level/COAT_SHADE_REFERENCE);
        const i=(kind*256+level)*3;
        table[i]=Math.round(color[0]*factor);table[i+1]=Math.round(color[1]*factor);table[i+2]=Math.round(color[2]*factor);
      }
    }
    return table;
  }
  function bakePose(prepared,palette,lookup=paletteLookup(palette)) {
    if(!prepared?.source||!prepared.mask)return prepared?.body;
    const canvas=Object.assign(document.createElement('canvas'),{width:prepared.width,height:prepared.height});
    const ctx=canvas.getContext('2d'),frame=ctx.createImageData?.(canvas.width,canvas.height)||ctx.getImageData(0,0,canvas.width,canvas.height);
    const data=frame.data;data.set(prepared.source);
    for(let p=0,i=0;p<prepared.mask.length;p++,i+=4){
      const kind=prepared.mask[p];if(!kind)continue;
      const level=data[i+(kind===3?2:1)],offset=(kind*256+level)*3;
      data[i]=lookup[offset];data[i+1]=lookup[offset+1];data[i+2]=lookup[offset+2];
    } // Preserve alpha and neutral artwork; no green source multiplication or transparent holes in the eye core.
    ctx.putImageData(frame,0,0);return canvas;
  }
  const EYE_GLOW_BLUR_PX=12,EYE_GLOW_ALPHA=.8; // Same halo as the live rig's additive glow overlay (see separateEyeMarker).
  function paintEyeGlow(canvas,eyeHex,{natural=false}={}) {
    // Native (non-rig) Skeeri cards — farm pens, Nursery, perched companions,
    // shoulder pets, portraits — composite the eyeless body sprite. Draw the
    // authored eye layer (in #7F00FF marker form), recolor it with the bird's
    // eye dye exactly as bakePose does, then (planebent only) add the rig's
    // blurred halo inside the silhouette so the eye glows wherever it is shown.
    if(typeof document==='undefined'||!canvas?.getContext||!/^#[0-9a-f]{6}$/i.test(String(eyeHex||'')))return 0;
    const width=canvas.width,height=canvas.height,ctx=canvas.getContext('2d',{willReadFrequently:true});
    if(!ctx||!width||!height)return 0;
    if(!eyeLayers){loadEyeLayers().catch(()=>{});throw new Error('Skeeri eye layers still loading');} // Compositor retries rather than caching an eyeless card.
    ctx.drawImage(natural?eyeLayers.natural:eyeLayers.planebent,0,0,width,height); // Bodies are eyeless; the authored eye layer goes on last.
    if(natural)return 1; // Natural Skeeri: authored gray eye, no dye and no halo.
    const frame=ctx.getImageData(0,0,width,height),px=frame.data,color=rgb(eyeHex);
    const core=Object.assign(document.createElement('canvas'),{width,height}),coreCtx=core.getContext('2d');
    const glow=coreCtx.createImageData(width,height);
    let marked=0;
    for(let i=0;i<px.length;i+=4){
      if(!px[i+3])continue;
      const k=eyeMarkerShade(px[i],px[i+1],px[i+2]);
      if(!k)continue;
      px[i]=Math.round(color[0]*k);px[i+1]=Math.round(color[1]*k);px[i+2]=Math.round(color[2]*k);
      glow.data[i]=color[0];glow.data[i+1]=color[1];glow.data[i+2]=color[2];glow.data[i+3]=Math.round(255*k);
      marked++;
    }
    if(!marked)return 0;
    ctx.putImageData(frame,0,0);
    coreCtx.putImageData(glow,0,0);
    const halo=Object.assign(document.createElement('canvas'),{width,height}),haloCtx=halo.getContext('2d');
    haloCtx.filter='blur('+(EYE_GLOW_BLUR_PX*Math.min(1,width/800))+'px)'; // Authored for the 800 px body; smaller cards keep the same relative halo.haloCtx.globalAlpha=EYE_GLOW_ALPHA;haloCtx.drawImage(core,0,0);
    haloCtx.filter='none';haloCtx.globalAlpha=1;
    haloCtx.globalCompositeOperation='destination-in';haloCtx.drawImage(canvas,0,0); // Halo stays on the bird; no translucent bubble past the inked outline.
    ctx.save();ctx.globalCompositeOperation='lighter';ctx.drawImage(halo,0,0);ctx.restore(); // Additive, like the rig's AdditiveBlending glow.
    return marked;
  }
  function retainedPose(prepared) {
    const {source,mask,width,height,glow,body}=prepared; // Drop temporary split-mask canvases once the prewarm completes.
    return {source,mask,width,height,glow,body:source?null:body};
  }

  function register(injected = {}) {
    const db=injected.CREATURE_DB; // Species definitions consumed by the existing creature factory.
    if (!db) return false;
    const baseline=db['gar-wolf'] || db.grehlr || {};
    const render=window.CreatureGeneticsRender?.SPECIES; // Canonical fallback sprite presentation before the authored rig loads.
    for(const [size,entry] of Object.entries(SPECIES)){
      const previous=db[entry.key] || {};
      db[entry.key]={...baseline,...previous,label:entry.label,hostile:true,diet:'carnivore',
        knockbackResistance: size === 'large' ? 0.35 : size === 'medium' ? 0.15 : 0, // Physical flight forms, not combat levels.
        defaultSizeClass:entry.size,modelWidth:entry.width,maxHealth:entry.health,
        spriteAspect:1000/1617,isFlyingSpecies:true,attacks:[],
        attackDamage:entry.damage,attackTag:'sharp',attackCooldownS:2.5,
        lootPool:'creature_'+entry.key, // Never inherit Gar-wolf or Grehlr loot from the baseline predator.
        sprites:{idle:SPRITES.perched,run:[SPRITES.flying,SPRITES.flying]}};
      if(render)render[entry.key] ||= {prefix:'skeeri',base:{
        idle:SPRITES.perched,run1:SPRITES.flying,run2:SPRITES.flying},patterns:[]};
    }
    const itemDefs=injected.ITEM_DEFS; // Core inventory definition registry used by corpse looting and Pack.
    const inventoryItems=injected.inventoryItems; // Optional item-arch catalog shared with other new wildlife.
    const goods={
      [MEAT_KEY]:{label:'Skeeri Meat',icon:'🥩',cat:'ingredient',sellPrice:16,tags:['Meat','Skeeri'],desc:'Meat recovered from a ruin-dwelling Skeeri.'},
      [HIDE_KEY]:{label:'Skeeri Hide',icon:'🟫',cat:'material',sellPrice:26,tags:['Material','Hide','Skeeri'],desc:'A Skeeri hide with the original fur and markings colors preserved.'},
    }; // Size only changes quantity in authored loot pools, not the item identity.
    if(itemDefs)for(const [key,definition] of Object.entries(goods)){
      itemDefs[key]={...definition,...(itemDefs[key]||{})};
      if(Array.isArray(inventoryItems)&&!inventoryItems.some(item=>item?.key===key))
        inventoryItems.push({key,icon:itemDefs[key].icon,label:itemDefs[key].label.toUpperCase(),max:99});
    }
    return true;
  }
  function init(injected = {}) {
    if(owner)owner.dispose();
    if(mineFlock)mineFlock.dispose();
    deps=injected; // Same factory and frame clock already used by Tzatzul; never attach a second RAF.
    return !!deps.makeCreatureEntity;
  }
  function loadImage(url) {
    return new Promise((resolve,reject)=>{
      const image=new Image(); // Browser-decoded asset shared by every Skeeri flying rig.
      image.crossOrigin='anonymous';
      image.onload=()=>resolve(image);
      image.onerror=()=>reject(new Error('Skeeri sprite missing: '+url));
      image.src=url;
    });
  }
  // Converts an authored eye layer into the internal marker form the bake and native
  // passes dye: socket ink stays ink, every iris/highlight shade L becomes the #7F00FF
  // marker at the same shade, and stray coat-green fringe is dropped (the body is beneath).
  function eyeMarkerLayer(source,{marker=true}={}) {
    const width=source.naturalWidth||source.width,height=source.naturalHeight||source.height;
    const canvas=Object.assign(document.createElement('canvas'),{width,height}),ctx=canvas.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(source,0,0,width,height);
    const frame=ctx.getImageData(0,0,width,height),px=frame.data;
    let iris=0;
    for(let i=0;i<px.length;i+=4){
      if(!px[i+3])continue;
      const r=px[i],g=px[i+1],b=px[i+2],L=Math.max(r,g,b);
      if(g>r&&g>b){px[i+3]=0;continue;}
      if(L<=48||!marker)continue; // Socket ink, or an undyed natural iris kept as authored.
      px[i]=Math.round(127*L/255);px[i+1]=0;px[i+2]=L;px[i+3]=255;iris++; // Opaque inside the socket ring: no coat blend that would dodge the marker match.
    }
    ctx.putImageData(frame,0,0);
    canvas.irisPixels=iris;
    return canvas;
  }
  let eyeLayers=null,eyePromise=null;
  function prepareEyeLayers(planebent,natural) {
    eyeLayers={planebent:eyeMarkerLayer(planebent),natural:eyeMarkerLayer(natural,{marker:false})}; // Natural iris stays gray: the bake treats it as an undyed accent.
    return eyeLayers;
  }
  function loadEyeLayers() {
    if(eyeLayers)return Promise.resolve(eyeLayers);
    if(!eyePromise)eyePromise=Promise.all([loadImage(EYES.planebent),loadImage(EYES.natural)])
      .then(([planebent,natural])=>prepareEyeLayers(planebent,natural))
      .catch(error=>{eyePromise=null;throw error;});
    return eyePromise;
  }
  function withEyes(image,layer) {
    const width=image.naturalWidth||image.width,height=image.naturalHeight||image.height;
    const canvas=Object.assign(document.createElement('canvas'),{width,height}),ctx=canvas.getContext('2d');
    ctx.drawImage(image,0,0,width,height);ctx.drawImage(layer,0,0,width,height);
    return canvas;
  }
  function loadRawRig() {
    if(!rawRigPromise)rawRigPromise=fetch(RIG_URL)
      .then(r=>{if(!r.ok)throw new Error('Skeeri rig HTTP '+r.status);return r.json();})
      .catch(error=>{rawRigPromise=null;throw error;});
    return rawRigPromise;
  }
  function loadPerchSpline() {
    return loadRawRig().then(raw=>window.FlyingAnimalRig.normalize(raw).perchSpline||null); // Same authored curl the wild perched pose uses.
  }
  const RIG_PRIORITY=2; // Live birds and hatchlings wait for this art; queued behind background garment work each yield took many seconds on a slow page.
  function loadRig() {
    if(!rigPromise)rigPromise=Promise.all([
      loadRawRig(),
      ...Object.values(SPRITES).map(loadImage),
      loadEyeLayers(),
    ]).then(async ([raw,flying,perched,wings,eyes])=>{
      const flight=separateEyeMarker(withEyes(flying,eyes.planebent)); // Expensive native-resolution masks are still built once, never in the render loop.
      await window.PixelWorkYield?.maybeYield?.(RIG_PRIORITY); // Keep ruin entry responsive between individual full-size PNG passes.
      const rest=separateEyeMarker(withEyes(perched,eyes.planebent));
      await window.PixelWorkYield?.maybeYield?.(RIG_PRIORITY);
      const naturalFlight=separateEyeMarker(withEyes(flying,eyes.natural)); // Natural Skeeri: same body, plain eye.
      await window.PixelWorkYield?.maybeYield?.(RIG_PRIORITY);
      const naturalRest=separateEyeMarker(withEyes(perched,eyes.natural));
      await window.PixelWorkYield?.maybeYield?.(RIG_PRIORITY);
      const wing=separateEyeMarker(wings,false); // The same two authored pigments occur on the skinned wings.
      await window.PixelWorkYield?.maybeYield?.(RIG_PRIORITY);
      snapshot.eyeMarkerPixels=flight.marked+rest.marked;
      snapshot.furPatternPixels=flight.patternPixels+rest.patternPixels;
      snapshot.wingPatternPixels=wing.patternPixels;
      if(!flight.marked||!rest.marked)window.__farmLog?.('[skeeri] eye layer produced no iris pixels ('+EYE_MARKER+')','warn');
      return rigAssets={rig:window.FlyingAnimalRig.normalize({...raw,
        flying:'creaturesprites/skeeri_planebent_flying.png',perched:'creaturesprites/skeeri_planebent_perched.png'}),
        poses:{flying:retainedPose(flight),perched:retainedPose(rest),wings:retainedPose(wing)},
        naturalPoses:{flying:retainedPose(naturalFlight),perched:retainedPose(naturalRest),wings:retainedPose(wing)}};
    }).catch(error=>{rigPromise=null;rigAssets=null;snapshot.lastError=String(error);throw error;});
    return rigPromise;
  }
  function prewarm() {
    snapshot.prewarmRequests++; // Counts ruin entries that requested already-shared rig artwork.
    const pending = loadRig(); // One shared promise loads all poses, independent colors/marking masks and wings.
    pending.then(() => { snapshot.prewarmReady = true; }, error => {
      snapshot.prewarmFailures++;
      snapshot.prewarmReady = false;
      snapshot.lastError = String(error?.message || error); // Failed preload can retry on the next entrance or first spawn.
    });
    return pending; // Entry calls this without awaiting; spawning continues only when createRig's same promise resolves.
  }
  function buildRig(actor,{rig,poses:planebentPoses,naturalPoses}) {
    let palette=actor?.skeeriPalette;
    if(!palette||!['body','pattern','eyes'].every(key=>/^#[0-9a-f]{6}$/i.test(palette[key]||'')))
      palette=paletteFor('hronal','preview'); // A malformed or absent appearance never produces a NaN pixel.
    // Bake the three RGBA textures once per GENOTYPE (body+pattern+eyes), not per bird:
    // every bird sharing a genotype reuses the same baked canvases and GPU textures,
    // reference-counted and released when the last rig using them is disposed.
    const poses=isNatural(palette)&&naturalPoses?naturalPoses:planebentPoses; // Eye layer follows the genotype.
    const entry=acquireGenotype(palette,poses);
    let released=false;
    const glow=!isNatural(palette); // Natural Skeeri eyes are ordinary dark eyes: no additive planebent glow.
    const images={...entry.images,glowFlying:glow?poses.flying.glow:null,glowPerched:glow?poses.perched.glow:null,
      sharedTextures:entry.textures,onDispose:()=>{if(released)return;released=true;releaseGenotype(entry);}};
    const instance=window.FlyingAnimalRig.create(rig,images);
    instance.restoreTint=()=>instance.setPalette?.('#ffffff',palette.eyes)||false; // Baked body/markings only need a neutral material after hit flashes.
    instance.restoreTint();
    return instance;
  }
  function genotypeKey(palette) {return [palette.body,palette.pattern,palette.eyes].join('|').toLowerCase()+(isNatural(palette)?'|natural':'');}
  function acquireGenotype(palette,poses) {
    const key=genotypeKey(palette);
    let entry=genotypeCache.get(key);
    if(!entry){
      const lookup=paletteLookup(palette); // Reused for all three poses of this genotype.
      entry={key,refs:0,images:{flying:bakePose(poses.flying,palette,lookup),perched:bakePose(poses.perched,palette,lookup),
        wings:bakePose(poses.wings,palette,lookup)},textures:null};
      genotypeCache.set(key,entry);snapshot.bakedPalettes++;
    }else snapshot.genotypeCacheHits++;
    const png=window.HobunjiSpritePngSurface,THREE=window.THREE;
    if(!entry.textures&&THREE&&png?.makeCanvasTexture){
      entry.textures={};
      for(const pose of ['flying','perched','wings'])entry.textures[pose]=png.makeCanvasTexture(THREE,entry.images[pose],'flying-animal-'+pose); // One upload per genotype+pose.
    }
    entry.refs++;
    return entry;
  }
  function releaseGenotype(entry) {
    entry.refs=Math.max(0,entry.refs-1);
    if(entry.refs>0||genotypeCache.get(entry.key)!==entry)return;
    for(const texture of Object.values(entry.textures||{}))texture?.dispose?.();
    genotypeCache.delete(entry.key);snapshot.genotypeReleases++;
  }
  function genotypeCacheSnapshot() {
    return [...genotypeCache.values()].map(entry=>({key:entry.key,refs:entry.refs,textures:!!entry.textures}));
  }
  // Sleeping nest babies use the shared livestock frame selection but retain
  // the native two-pigment brood artwork instead of the adult flying rig.
  async function composeNestSleepFrame(palette, frame) {
    if (!palette || !['body','pattern','eyes'].every(key => /^#[0-9a-f]{6}$/i.test(palette[key] || '')))
      throw new Error('Missing Skeeri brood palette');
    const assets = await loadRig();
    const poses = isNatural(palette) ? assets.naturalPoses : assets.poses;
    const canvas = bakePose(frame === 'run1' || frame === 'run2' ? poses.flying : poses.perched, palette);
    if (!isNatural(palette)) paintEyeGlow(canvas, palette.eyes);
    return canvas;
  }
  async function createRig(actor=null) {return buildRig(actor,await loadRig());}
  function createReadyRig(actor=null) {return rigAssets?buildRig(actor,rigAssets):null;} // No new mask processing or network work on the render path.
  function currentPlayer() {
    const p=deps?.player,unit=Number(deps?.TILE)||64; // Game actor coordinates use pixels; shaft geometry uses world tiles.
    return p?{x:p.x/unit,z:p.y/unit}:null;
  }
  function isActive(session) {
    return (owner===session||mineFlock===session) && !session.disposed && deps?.getCurrentArea?.()===session.mapId;
  }
  function flightHeight(actor,session) {
    const fallingY=actor._knockbackLedgeFall?.visualSurfaceY; // Eye light and diagnostic position follow the actual fall, not its future landing.
    if(Number.isFinite(fallingY))return fallingY;
    // A landed bird launches just above its real story surface rather than from a reset branch Y=0.
    if(!actor.onBranch&&Number.isFinite(actor.shaftSupportY))return actor.shaftSupportY+.18;
    const flightY=actor.branchSurfaceY; // A legitimate Y=0 flight is ground-level; only an absent height falls back to the nest.
    return flightY!=null&&Number.isFinite(Number(flightY))?Number(flightY):session.nest.y;
  }
  function actorLocation(actor,session) {
    const unit=Number(deps?.TILE)||64;
    return {x:actor.x/unit,z:actor.y/unit,y:flightHeight(actor,session)};
  }
  function point(session,location) {
    const unit=Number(deps?.TILE)||64;
    return {x:location.x*unit,y:location.z*unit,worldY:location.y};
  }
  function lineClear(session,a,b,spec){
    const clear=typeof session?.flightClear==='function' ? session.flightClear // A mine flock's cave adapter: rock walls, floor and local roof.
      : window.WorldCollision ? (...args)=>window.WorldCollision.flightClear(session?.mapId||MAP_ID,...args) : window.DevRandomRuin?.flightClear; // Missing/unready voxel collision must not authorize a Skeeri wall-crossing flight.
    const half=Math.max(.18,(spec?.width||.65)*.29),height=Math.max(.25,half*.8); // Match the swoop's body-sized hit volume, with branch Y at the feet.
    return typeof clear==='function'&&clear(a.x,a.y+height,a.z,b.x,b.y+height,b.z,half,height)===true;
  }
  function flightTo(session,state,to,phase,speed) {
    const actor=state.actor,start=actorLocation(actor,session);
    if(!lineClear(session,start,to,state.spec)){ // Never fly through stone: attacks wait for a clear line; a retreat backtracks along the line the bird came by.
      if((phase==='return'||phase==='retreat')&&state.attackFrom&&lineClear(session,start,state.attackFrom,state.spec))to=state.attackFrom;
      else return false;
    }
    if(phase==='dive'&&session.diveGate&&!session.diveGate(state))return false; // Flock attacks are staggered: few simultaneous divers, short gaps between starts.
    if(phase==='dive'||phase==='approach')state.attackFrom={x:start.x,y:start.y,z:start.z};
    const leg=window.FlyingAnimalFlight?.start(actor,state.id+':flight:'+state.serial++,point(session,start),point(session,to),{
      unit:Number(deps?.TILE)||64,speed:Math.max(1,speed),minDuration:.36,
      poseKey:'skeeriFlightPose',pitchKey:'skeeriDivePitchRad',dive:phase==='dive',
    }); // Preserve 3D speed and room collision rules while sharing Tzatzul's pose and heading.
    if(!leg)return false;
    actor.shaftSupportY=undefined; // The flight perch now owns elevation; never reuse a previous landing floor in a later fall.
    state.segment={...leg,from:start,to};
    state.phase=phase;state.struck=false;
    return true;
  }
  function targetBox(session) {
    const player=deps?.player,p=currentPlayer(),hit=window.RangedWeapons?.actorHitbox?.(player);
    if(!p)return null;
    if(hit?.box?.min&&hit?.box?.max) {
      const dx=p.x-(Number(hit.center?.x)||p.x),dz=p.z-(Number(hit.center?.z)||p.z);
      return {min:{x:hit.box.min.x+dx,y:hit.box.min.y,z:hit.box.min.z+dz},
        max:{x:hit.box.max.x+dx,y:hit.box.max.y,z:hit.box.max.z+dz}};
    }
    const floor=Number(session.getPlayerY?.())||0; // The player's actual current floor prevents attacks through stacked balconies.
    return {min:{x:p.x-.38,y:floor,z:p.z-.38},max:{x:p.x+.38,y:floor+1.3,z:p.z+.38}};
  }
  function touchPlayer(session,state,start,end) {
    if(state.struck||!deps?.player || !(deps.player.health>0))return;
    const halfWidth=Math.max(.18,Number(state.actor.def?.modelWidth||.7)*.29);
    const target=targetBox(session),sweep=window.TzatzulFlightRuntime?.sweptBodyHit;
    if(!target||!sweep)return;
    const half={x:halfWidth,y:Math.max(.25,halfWidth*.8),z:halfWidth};
    if(sweep(start,end,half,target)===null)return;
    state.struck=true;
    const damage=Math.max(1,Math.round(state.spec.damage*(1+.12*state.tier)));
    const combat=window.Combat?.deps;
    if(typeof combat?.damagePlayer==='function'){
      const applyDiveContact=()=>{
        const before=deps.player.health;
        const hit=combat.damagePlayer(damage,state.actor.x,state.actor.y,75,{attacker:state.actor,tag:'sharp',aerialSwoop:true,impactCollider:'body'});
        const rejected=hit===false||(hit&&typeof hit==='object'&&Number.isFinite(hit.applied)&&hit.applied<=0); // A blocked/iframe-missed dive must not bypass damage authority to apply an affliction.
        if(!rejected && before>0) {
          const condition=session.theme===NATURAL?'infectedStamina':({tothal:'windblownStamina',hronal:'burningHealth',kanthic:'soulweightedHealth'}[session.theme]||null);
          if(condition)window.ResourceSystem?.addAffliction?.(deps.player,condition,session.theme===NATURAL?8:6); // Only the completed dive applies its tradition's real resource affliction.
        }
        return hit;
      };
      if(window.FlyingAnimalFlight?.resolveAttackContact)window.FlyingAnimalFlight.resolveAttackContact(state.segment,applyDiveContact);else applyDiveContact();
      snapshot.hits++;
    }
  }
  function advance(session,state,dt) {
    const leg=state.segment;
    if(!leg)return false;
    const actor=state.actor,old=actorLocation(actor,session);
    const flight=window.FlyingAnimalFlight,t=flight.progress(leg,dt); // Predict the committed position before the ruin's live collision gate.
    const next={x:leg.from.x+(leg.to.x-leg.from.x)*t,y:leg.from.y+(leg.to.y-leg.from.y)*t,z:leg.from.z+(leg.to.z-leg.from.z)*t}; // Short actual segment, including any gate that closed after takeoff.
    if(!lineClear(session,old,next,state.spec)){
      const perch=window.PerchSupport?.point?.(state.id+':blocked:'+state.serial++,actor.x,actor.y,old.y);
      if(perch)window.PerchSupport.attach(actor,perch);
      flight.finishAttack?.(leg); // The committed dive stopped at real cover.
      flight.markHover?.(actor);
      state.segment=null;state.phase='orbit';state.orbitRetryS=.65;
      actor.skeeriFlightPose='flap';actor.skeeriDivePitchRad=0;snapshot.flightCollisions++;
      return false;
    }
    if(!flight.move(actor,leg,t)){
      state.segment=null;state.phase='orbit';state.orbitRetryS=.65; // Resume the normal recovery route after an interrupted leg.
      actor.skeeriFlightPose='flap';actor.skeeriDivePitchRad=0;snapshot.interruptedFlights++;
      return false;
    } // Same native interpolation and wing cadence as Tzatzul.
    if(state.phase==='dive'){
      const from={x:old.x,y:old.y+.35,z:old.z},next=actorLocation(actor,session);
      touchPlayer(session,state,from,{x:next.x,y:next.y+.35,z:next.z}); // The same Tzatzul swept-body collider, never a scripted impact timer.
    }
    if(leg.elapsed<leg.duration)return false;
    flight.finishAttack?.(leg);
    state.segment=null;return true;
  }
  function alive(session,state) {
    if(state.dead)return false;
    if(!(state.actor.health>0) || !deps?.hostileObjects?.has?.(state.actor)){
      if(state.size==='large'&&state.bomb&&!state.bomb.exploded&&!dropBomb(session,state,true)){
        window.Shattercasks?.discardBurden?.(state.bomb);state.bomb=null; // If its body vanished before the death tick, never leave a hidden live fuse in the scene registry.
      }
      state.dead=true;window.PerchSupport?.release?.(state.actor,'skeeri defeated');
      return false;
    }
    return isActive(session);
  }
  function releasePresentation(actor) {
    if (deps?.despawnCreature) return deps.despawnCreature(actor);
    if (window.CreaturePresentationDisposal?.release(actor)) return;
    actor.avatarRef?.group?.parent?.remove?.(actor.avatarRef.group);
    actor.groundShadow?.parent?.remove?.(actor.groundShadow);
    actor.avatarRef?.dispose?.();
  }
  function newActor(session,size,x,z,y,tier,index,spawnSlot=0,palette=null) {
    const spec=SPECIES[size],unit=Number(deps?.TILE)||64; // Shared creature factory creates the native targetable combat avatar.
    const actor=deps?.makeCreatureEntity?.(spec.key,x*unit,z*unit,{
      homeX:x*unit,homeY:z*unit,state:'idle',streamVisuals:true,
      ruinSkeeri:true,wildlifeRole:'predator',
    });
    if(!actor){snapshot.failedSpawns++;return null;}
    actor.areaId=session.mapId;
    actor.senseRangeTiles=Math.max(30,session.shaftRadius*2.5); // Sense mode reveals ruin Skeeri (the bomber roosts high in the dark) across the whole shaft.
    actor.isRuinSkeeri=true; // Ground-AI arbitration can distinguish this intentional aerial movement.
    actor.skeeriPalette=palette||session.palette; // Sizes remain distinct species; body, fur markings and eyes share the immutable dungeon palette.
    actor.skeeriFlightPose=size==='large'?'perched':'flap'; // Hatch exits are airborne hover points, not solid perches.
    const perch=window.PerchSupport?.point?.('skeeri:'+session.seed+':'+index,x*unit,z*unit,y);
    if(!perch || !window.PerchSupport.attach(actor,perch)){
      releasePresentation(actor);
      snapshot.failedSpawns++;
      return null;
    }
    if(size!=='large')window.FlyingAnimalFlight?.markHover?.(actor); // Hatch exits are deliberately suspended, unlike the bomber's actual nest perch.
    const scaledHealth=Math.max(1,Math.round(spec.health*(1+.16*tier))); // Difficulty scales durability without changing authored species defaults.
    actor.maxHealth=scaledHealth;actor.health=scaledHealth;
    deps.hostileObjects.add(actor);
    const state={id:'skeeri:'+session.seed+':'+index,actor,spec,size,tier,
      phase:'rest',home:{x,z,y},serial:0,segment:null,cooldown:1+spawnSlot*.4,
      dead:false,struck:false,orbitDirection:spawnSlot%2?-1:1,orbitRetryS:0,
      orbitLegs:0,orbitAttackCooldown:0}; // One actor owns one flight phase; no extra navigation/physics loop.
    session.actors.add(state);snapshot.spawned++;
    window.TzatzulLiveVisuals?.trackRuinSkeeri?.(actor); // Spawn already knows the actor; do not wait for the periodic general wildlife scan.
    return state;
  }
  function openHatch(session,hatch) {
    if(hatch.opened||!isActive(session))return false;
    hatch.opened=true;hatch.age=0;snapshot.hatchesOpened++;
    window.__farmLog?.('[skeeri] '+hatch.size+' compartment opens ('+hatch.reason+')','combat');
    return true;
  }
  function activateCompartment(id) {
    if(!owner)return false;
    const hatch=owner.hatches.find(c=>c.id===id);
    if(!hatch)return false;
    hatch.reason='mechanism';
    return openHatch(owner,hatch);
  }
  function signalMechanism() {
    const session=owner,p=currentPlayer();
    if(!session||!p||!isActive(session))return 0;
    const floor=Number(session.getPlayerY?.())||0;
    let opened=0;
    for(const hatch of session.hatches){
      if(hatch.trigger!=='mechanism'||Math.abs(hatch.y-floor)>3.5||distance(p,hatch)>MECHANISM_TRIGGER_RADIUS)continue;
      hatch.reason='mechanism';
      if(openHatch(session,hatch))opened++;
    }
    return opened; // Called by the existing layer/challenge onStateChange, not by a new global event poll.
  }
  function spawnHatch(session,hatch) {
    if(hatch.spawned||!isActive(session))return;
    hatch.spawned=true;
    const count=hatch.size==='small'?3:1; // Small Skeeri always emerge in threes; medium Skeeri emerge alone.
    for(let i=0;i<count;i++)newActor(session,hatch.size,
      hatch.x+.75+(i-1)*.32,hatch.z+.8,
      hatch.y+1.6+(i%2)*.3,hatch.floor,'h'+hatch.id+':'+i,i);
  }
  function nestVisual(session) {
    const THREE=window.THREE,root=new THREE.Group(); // Non-walkable high nest: intentionally registers no DynamicSurfaces support.
    root.name='skeeri-inaccessible-witch-bomb-nest';
    root.position.set(session.nest.x,session.nest.y,session.nest.z);
    const stone=window.ProceduralFurniture?.makePartMaterial?.({
      materialTexture:'carved_smooth.png',materialLighting:'unlit',materialFillMode:'never',color:'#504943',
    }) || new THREE.MeshBasicMaterial({color:0x504943}); // Keep the balcony visually consistent with shaft stone.
    const glow=new THREE.MeshBasicMaterial({color:0xe97528}); // Inert nest stores; playable bombs are spawned by HronalWitchBombs only on release.
    const platform=new THREE.Mesh(new THREE.BoxGeometry(6,.45,2.4),stone);
    platform.name='skeeri-high-balcony';root.add(platform);
    const rim=new THREE.Mesh(new THREE.BoxGeometry(6,.8,.25),stone);
    rim.position.set(0,.45,-1.1);rim.name='skeeri-nest-rim';root.add(rim);
    for(let i=0;i<4;i++){
      const prop=new THREE.Mesh(new THREE.SphereGeometry(.3,10,8),glow);
      prop.position.set((i-1.5)*.75,.45,.28);prop.name='skeeri-nest-bomb-stock';root.add(prop);
    }
    session.scene.add(root);session.roots.push(root);
    session.materials.add(stone);session.materials.add(glow);
  }
  function hatchVisual(session,room,size,trigger,index) {
    const THREE=window.THREE; // Door cut-stone hatch stays on the inside wall and slides instead of spawning black backdrops.
    const x=room.x+1.15,z=room.z+.17,y=room.y+1.35;
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(1.25,.94,.18),session.hatchMaterial);
    mesh.position.set(x,y,z);mesh.name='skeeri-concealed-wall-hatch';session.scene.add(mesh);
    const hatch={id:'skeeri-hatch-'+room.id+'-'+index,x,z,y:room.y,floor:index,
      size,trigger,reason:'proximity',opened:false,spawned:false,age:0,mesh,closedY:y}; // Floor index, not floor elevation, controls combat difficulty.
    session.hatches.push(hatch);session.roots.push(mesh);return hatch;
  }
  function mount(options={}) {
    if(owner)owner.dispose();
    const {rec,plan,seed,getPlayerY}=options; // Connector owns scene and the solved multi-story room plan.
    if(!deps?.makeCreatureEntity||!rec?.scene||!plan?.floors?.length||!window.PerchSupport)return null;
    const THREE=window.THREE;
    if(!THREE)return null;
    const top=plan.floors[plan.floors.length-1],anchor=plan.shaft.anchor;
    // Scale the nest and the attack range to the shaft (cave/hole/lich shafts are far smaller than the original 45-cell one).
    const shaftSize=Number(plan.options?.shaftSize)||45,floorHeight=Number(plan.options?.floorHeight)||16;
    const shaftRadius=Math.max(8,shaftSize/2+3);
    // Jump-platform shafts have an extra story of open height above the top gallery (no balcony):
    // the nest is a basket balcony bolted to the north wall in that space, where the bombers roost in view.
    const headroomShaft=plan.options?.shaftTraversal==='jumpPlatforms'||plan.options?.shaftTraversal==='ropeSwings'; // Both slab shafts keep the open story above the top gallery.
    const nestSetback=headroomShaft?Math.max(4,shaftSize/2-1.7):Math.max(6,Math.min(20,shaftRadius*1.05));
    const nestRise=headroomShaft?floorHeight*.55:clamp(floorHeight*.7,6,11);
    const session={mapId:rec.mapData?.id||MAP_ID,scene:rec.scene,seed:Number(seed)>>>0,
      getPlayerY,theme:traditionOf(options.theme),hatches:[],actors:new Set(),roots:[],materials:new Set(),disposed:false,
      shaftRadius,nestSetback,nest:{x:anchor.x,z:anchor.z-nestSetback,y:top.y+nestRise},bombers:[],lastSignal:0}; // All actor, hatch, nest and payload lifetime stays inside one generated map.
    session.palette=options.skeeriPalette||dungeonPalette(session.theme,session.seed); // Compute once per dungeon, never per encounter or frame.
    session.hatchMaterial=window.ProceduralFurniture?.makePartMaterial?.({
      materialTexture:'carved_smooth.png',materialLighting:'unlit',materialFillMode:'never',color:'#6d6259',
    }) || new THREE.MeshBasicMaterial({color:0x6d6259});
    session.materials.add(session.hatchMaterial);
    session.dispose=()=>{
      if(session.disposed)return;session.disposed=true;
      for(const state of session.actors){
        if(state.bomb&&!state.bomb.exploded&&state.bomb.enemyCarrier===state.actor){
          window.Shattercasks?.discardBurden?.(state.bomb);state.bomb=null; // Generated maps must not leak a fuse attached to a discarded avatar.
        }
        window.TzatzulLiveVisuals?.release?.(state.actor,'ruin removed');
        window.PerchSupport?.forget?.(state.actor);
        state.actor.onBranch=null;state.actor.branchSurfaceY=0;
        deps?.hostileObjects?.delete?.(state.actor);
        releasePresentation(state.actor);
      }
      for(const mesh of session.roots){mesh.parent?.remove(mesh);mesh.traverse?.(node=>{node.geometry?.dispose?.();});}
      for(const mat of session.materials)mat.dispose?.();
      if(owner===session)owner=null; // No enemy, async bomb callback or stone hatch survives a reroll.
    };
    owner=session; // WildlifeSpawn.updateHostileSpawning drives the only Skeeri flight step.
    for(const floor of plan.floors){
      const rooms=floor.rooms.filter(r=>r.kind==='challenge-room');
      if(!rooms.length)continue;
      const selected=rooms[hash(seed+':skeeri:'+floor.floor)%rooms.length];
      const medium=(hash(seed+':skeeri-size:'+floor.floor)%4)===0;
      const mechanism=(hash(seed+':skeeri-trigger:'+floor.floor)%3)===0;
      hatchVisual(session,selected,medium?'medium':'small',mechanism?'mechanism':'proximity',floor.floor);
    }
    nestVisual(session);
    session.difficulty=clamp(options.difficulty??plan.floorCount,1,9); // One to three bombers as ruin difficulty increases.
    session.bombersSpawned=false; // Bombers are created by update() once the ruin is the ACTIVE area. Creating them here, during generation, clamped them into the previous area's tile grid (~150 tiles from their nest), so nobody ever saw one.
    snapshot.mounts++;
    return session;
  }
  function spawnBombers(session) {
    session.bombersSpawned=true;
    const difficulty=session.difficulty,bomberCount=difficulty<=3?1:difficulty===4?2:3; // Three-, four- and five-story shafts have one, two and three bombers respectively.
    for(let i=0;i<bomberCount;i++){
      const x=session.nest.x+(i-(bomberCount-1)/2)*1.8,z=session.nest.z+.1;
      const state=newActor(session,'large',x,z,session.nest.y+1.5,Math.floor(difficulty/2),'b'+i,i);
      if(state){state.phase='nest';state.cooldown=4+i*3;state.home={x,z,y:session.nest.y+1.5};session.bombers.push(state);}
    }
  }
  // True when a gallery/platform stands between the bird's height and the player's head in this column:
  // a bomber must never fly or drop through a balcony.
  function overheadBlocked(x,z,fromY,toY){
    const DS=window.WorldCollision || window.DynamicSurfaces;
    if(!DS?.sampleSupport)return false;
    return !!DS.sampleSupport(x,z,{minY:fromY+2.3,maxY:toY-.3,pad:.45});
  }
  const BOMBER_RELEASE_REMAINING_S=7; // Fuse left when the diving drop may start: the bird carries the rest, so the ground time does not grow with the fuse.
  function bomberFuseRemaining(state) {
    const bomb=state.bomb;
    return bomb&&!bomb.exploded?Math.max(0,(Number(bomb.fuseSeconds)||28)-(performance.now()-bomb.spawnedAtMs)/1000):0;
  }
  async function armBomber(session,state) {
    if(state.armPending||state.bomb||!isActive(session)||state.dead)return;
    const bombs=window.HronalWitchBombs,body=state.actor.avatarRef?.group;
    if(!bombs?.spawn||!body?.parent)return;
    state.armPending=true;
    let spawnedBomb=null; // If the portrait mesh changes during its awaited build, the newly registered Burden still needs explicit disposal.
    try {
      const bird=actorLocation(state.actor,session);
      const bomb=spawnedBomb=await bombs.spawn({mapId:session.mapId,scene:session.scene,variant:session.theme,
        x:bird.x,y:bird.y-.5,z:bird.z,fuseSeconds:bombs.ENEMY_FUSE_SECONDS??28,hanging:false});
      if(!bomb)return;
      if(!isActive(session)||state.dead||!(state.actor.health>0)||!body.parent){
        window.Shattercasks?.discardBurden?.(bomb);return;
      }
      const oldLost=bomb.onLost,oldPickup=bomb.onPickup;
      const forget=()=>{
        if(bomb.combatAttackOutcome&&!bomb.combatAttackOutcome.finished)
          window.ResourceSystem?.finishAttackOutcome?.(bomb.combatAttackOutcome,true); // A stolen/discarded bomb is a cancelled attack, not an unexplained missed hit.
        if(state.bomb===bomb)state.bomb=null;
      };
      bomb.onLost=(rec,why)=>{try{oldLost?.(rec,why);}finally{forget();}};
      bomb.onPickup=rec=>{try{oldPickup?.(rec);}finally{forget();}};
      bomb.combatAttackOutcome=window.ResourceSystem?.createAttackOutcome?.(state.actor);
      bomb.combatResponsibleActor=state.actor;
      body.add(bomb.group);bomb.group.position.set(0,-.45,.3); // Exposed beneath the flying bird for swept projectile hits.
      bomb.group.scale.setScalar(1);bomb.carried=true;bomb.enemyCarrier=state.actor;
      bomb.group.updateWorldMatrix?.(true,true);
      window.Shattercasks?.refreshBurdenBounds?.(bomb);
      state.bomb=bomb;
      window.__farmLog?.('[skeeri] bomber armed with live witch-bomb','combat');
    }catch(error){
      if(spawnedBomb&&!spawnedBomb.exploded&&state.bomb!==spawnedBomb)window.Shattercasks?.discardBurden?.(spawnedBomb);
      snapshot.lastError=String(error); // Even an unexpected avatar-mount exception cannot strand an armed, untracked bomb.
    }
    finally{state.armPending=false;}
  }
  function dropBomb(session,state,forced=false) {
    const bomb=state.bomb;
    if(!bomb||bomb.exploded||!isActive(session)||(!forced&&state.dead))return false;
    if(!forced){
      const player=currentPlayer(),bird=actorLocation(state.actor,session);
      if(!player||distance(player,bird)>5)return false;
      if(window.DevRandomRuin?.isPlayerInShaft&&window.DevRandomRuin.isPlayerInShaft()!==true)return false;
      if(Number(session.getPlayerY?.())>bird.y-.4)return false;
      if(overheadBlocked(player.x,player.z,Number(session.getPlayerY?.())||0,bird.y))return false;
      if(bomberFuseRemaining(state)>BOMBER_RELEASE_REMAINING_S)return false;
    } // A shot-down carrier drops its still-live projectile immediately; ordinary flight keeps the 7s approach rule.
    const group=bomb.group;
    if(!session.scene||!group?.parent||!window.Shattercasks?.releaseBurdenDownward)return false;
    const world=group.getWorldPosition(new window.THREE.Vector3());
    session.scene.add(group);group.position.copy(world);group.quaternion.identity();group.scale.setScalar(1);
    bomb.carried=false;bomb.enemyCarrier=null;
    if(window.Shattercasks.releaseBurdenDownward(bomb,forced?'skeeri-carrier-defeated':'skeeri-bomber')){
      state.bomb=null;snapshot.bombsDropped++;
      window.__farmLog?.('[skeeri] dropped bomb with '+((bomb.fuseSeconds||28)-(performance.now()-bomb.spawnedAtMs)/1000).toFixed(1)+'s fuse','combat');
      return true;
    }
    window.Shattercasks.discardBurden?.(bomb);state.bomb=null;return false;
  }
  function updateHatch(session,hatch,dt,player,playerY){
    if(!hatch.opened && hatch.trigger==='proximity' && player
      && Math.abs(hatch.y-playerY)<3.5 && distance(player,hatch)<ACTIVATION_RADIUS){
      hatch.reason='proximity';openHatch(session,hatch);
    }
    if(!hatch.opened)return;
    hatch.age+=dt;
    hatch.mesh.position.y=hatch.closedY+.98*clamp(hatch.age/HATCH_OPEN_SECONDS,0,1);
    if(hatch.age>=HATCH_OPEN_SECONDS)spawnHatch(session,hatch);
  }
  function isAtRoost(session,state) {
    const here=actorLocation(state.actor,session),home=state.home; // Verify arrival at the authored home point (a hover point for hatch divers).
    return Math.hypot(here.x-home.x,here.z-home.z,here.y-home.y)<.55;
  }
  function startCombatOrbit(session,state,player,playerY) {
    const orbit=window.FlyingCombatOrbit,here=actorLocation(state.actor,session);
    if(!orbit?.waypoint||!player||!Number.isFinite(player.x)||!Number.isFinite(player.z))return false;
    const initial=state.orbitDirection===-1?-1:1;
    for(const side of [initial,-initial]){
      for(const stepRad of [Math.PI/4,Math.PI/6]){
        const point=orbit.waypoint({x:here.x,y:here.z},{x:player.x,y:player.z},
          {unit:1,minRadius:2.8,maxRadius:4.8,direction:side,stepRad}); // One short tangent chord about the moving foe.
        if(!point)continue;
        let to={x:point.x,z:point.y,y:Math.max(here.y,playerY+1.7)}; // Stay airborne, above the target's melee reach.
        if(session.clampFlightY)to={...to,y:session.clampFlightY(to.x,to.z,to.y)}; // Low mine roofs cap the orbit height.
        if(!flightTo(session,state,to,'orbit',state.spec.speed))continue; // Authoritative ruin voxel check rejects walls and ceilings.
        state.orbitDirection=side;state.orbitRetryS=0;state.orbitLegs++;snapshot.orbits++;
        return true;
      }
    }
    return false; // A blocked ring never gives a bird permission to phase through stone.
  }
  function returnOrOrbit(session,state,player,playerY,returnPhase) {
    if(flightTo(session,state,state.home,returnPhase,state.spec.speed*1.25))return true;
    if(startCombatOrbit(session,state,player,playerY))return true;
    state.phase='orbit';state.orbitRetryS=.65;state.actor.skeeriFlightPose='flap';state.actor.skeeriDivePitchRad=0; // Hover if no flight path is available.
    return false; // Keep the current valid elevated support and retry at a bounded cadence.
  }
  // Hatch divers have no perch: their home is a midair hatch exit. Like
  // Tzatzul without a roost, they keep flying the shared FlyingCombatOrbit
  // evasion instead of hovering in place: chords around an engaged player,
  // or a slow glide around the hatch when nobody is in reach.
  const DIVE_RANGE = 9; // Same engagement radius the old rest-and-dive cycle used.
  const diveRange = session => session?.diveRange || DIVE_RANGE; // Mine flocks widen it while alerted (alertFlock).
  function diverEngaged(state,player,playerY,session=null) {
    return !!player && deps?.player?.health>0 && Math.abs(playerY-state.home.y)<3.5 && distance(player,state.home)<=diveRange(session);
  }
  function circleHatch(session,state) {
    const orbit=window.FlyingCombatOrbit,here=actorLocation(state.actor,session),home=state.home;
    if(!orbit?.waypoint)return false;
    const initial=state.orbitDirection===-1?-1:1;
    for(const side of [initial,-initial]){
      const point=orbit.waypoint({x:here.x,y:here.z},{x:home.x,y:home.z},
        {unit:1,minRadius:.9,maxRadius:1.5,direction:side,stepRad:Math.PI/4}); // Small loop about the hatch exit; from afar it is a direct return.
      if(!point)continue;
      if(!flightTo(session,state,{x:point.x,z:point.y,y:home.y},'loiter',state.spec.speed*.55))continue; // Same voxel-checked flight; never through stone.
      state.orbitDirection=side;state.orbitRetryS=0;snapshot.loiters=(snapshot.loiters||0)+1;
      return true;
    }
    return false;
  }
  function diverLeg(session,state,player,playerY) {
    if(diverEngaged(state,player,playerY,session) && startCombatOrbit(session,state,player,playerY))return true; // Evade around the player between dives.
    if(circleHatch(session,state))return true;
    return returnOrOrbit(session,state,player,playerY,'retreat'); // Fully boxed in: backtrack, else the bounded hover retry.
  }
  function updateDiver(session,state,dt,player,playerY) {
    state.cooldown=Math.max(0,(Number(state.cooldown)||0)-dt); // The rest between dives now elapses while flying evasive legs.
    if(state.segment){
      if(!advance(session,state,dt))return;
      if(state.phase==='dive'){
        state.cooldown=2.6+(hash(state.id+snapshot.dives)%5)*.35; // The old hover rest, spent circling instead.
        state.orbitLegs=0;
      }else if(state.cooldown===0 && diverEngaged(state,player,playerY,session)
        && distance(player,actorLocation(state.actor,session))<diveRange(session)
        && flightTo(session,state,{x:player.x,z:player.z,y:playerY+.48},'dive',state.spec.speed)){
        snapshot.dives++;return; // Each evasive leg can end in the ordinary swept-body attack.
      }
      diverLeg(session,state,player,playerY);
      return;
    }
    if(state.phase==='orbit'){ // Bounded hover retry after every route was blocked.
      state.orbitRetryS=Math.max(0,(state.orbitRetryS||0)-dt);
      if(state.orbitRetryS>0)return;
      if(state.cooldown===0 && diverEngaged(state,player,playerY,session) // A boxed-in hover can still strike when the line to the player is clear.
        && flightTo(session,state,{x:player.x,z:player.z,y:playerY+.48},'dive',state.spec.speed)){snapshot.dives++;return;}
      diverLeg(session,state,player,playerY);
      return;
    }
    if(state.phase!=='rest')return;
    // Fresh from the hatch: hold the exit only until the first leg can start.
    if(state.cooldown===0 && diverEngaged(state,player,playerY,session)
      && flightTo(session,state,{x:player.x,z:player.z,y:playerY+.48},'dive',state.spec.speed)){snapshot.dives++;return;}
    diverLeg(session,state,player,playerY);
  }
  function updateBomber(session,state,dt,player,playerY) {
    state.orbitAttackCooldown=Math.max(0,(state.orbitAttackCooldown||0)-dt);
    if(state.bomb?.exploded)state.bomb=null;
    if(state.segment){
      if(!advance(session,state,dt))return;
      if(state.phase==='approach'&&dropBomb(session,state)){
        snapshot.bombRuns++;state.orbitAttackCooldown=7+hash(state.id+snapshot.bombRuns)%6;
        returnOrOrbit(session,state,player,playerY,'return');return;
      }
      if(state.bomb){
        if(bomberFuseRemaining(state)<=BOMBER_RELEASE_REMAINING_S&&player&&
          distance(player,{x:session.nest.x,z:session.nest.z+session.nestSetback})<=session.shaftRadius){
          const to={x:player.x+(state.home.x-session.nest.x)*.15,z:player.z,y:playerY+5};
          if(!overheadBlocked(to.x,to.z,playerY,to.y+.5)&&flightTo(session,state,to,'approach',state.spec.speed))return;
        }
        if(startCombatOrbit(session,state,player,playerY))return; // Keep circling with the live projectile target until release.
        state.phase='orbit';state.orbitRetryS=.65;return;
      }
      if(state.phase==='return'&&isAtRoost(session,state)){
        state.phase='nest';state.cooldown=7+hash(state.id+snapshot.bombRuns)%6;
        state.actor.skeeriFlightPose='perched';state.actor.skeeriDivePitchRad=0;
      }else returnOrOrbit(session,state,player,playerY,'return');
      return;
    }
    if(state.bomb){
      state.orbitRetryS=Math.max(0,(state.orbitRetryS||0)-dt);
      if(state.orbitRetryS>0)return;
      if(bomberFuseRemaining(state)<=BOMBER_RELEASE_REMAINING_S&&player){
        const to={x:player.x+(state.home.x-session.nest.x)*.15,z:player.z,y:playerY+5};
        if(!overheadBlocked(to.x,to.z,playerY,to.y+.5)&&flightTo(session,state,to,'approach',state.spec.speed))return;
      }
      if(!startCombatOrbit(session,state,player,playerY))state.orbitRetryS=.65;
      return;
    }
    if(state.phase==='orbit'){
      state.orbitRetryS=Math.max(0,(state.orbitRetryS||0)-dt);
      if(state.orbitRetryS===0)returnOrOrbit(session,state,player,playerY,'return');
      return;
    }
    if(state.phase!=='nest'||!player)return;
    state.cooldown=Math.max(0,state.cooldown-dt);
    if(state.cooldown>0||state.orbitAttackCooldown>0||state.armPending||
      distance(player,{x:session.nest.x,z:session.nest.z+session.nestSetback})>session.shaftRadius)return;
    if(overheadBlocked(player.x,player.z,playerY,session.nest.y)){state.cooldown=1.5;return;}
    armBomber(session,state); // One async authored-bomb load per bombing run, never per frame.
  }
  // ── Planebent Town Mine flocks (floors 61..90) ─────────────────────────
  // Same session/flight engine as the ruin encounter, but the collision
  // authority is a cave adapter (js/mine-skeeri-flock.js: carved floor, local
  // roof, rock walls, safe recovery, corpse landing) instead of the ruin voxel
  // grid. Small Skeeri only; exactly three genotypes per floor, one per bird.
  function flockPalettes(theme,seed,count=3) {
    const family=theme===NATURAL?NATURAL:traditionOf(theme),out=[],seen=new Set();
    for(let i=0;out.length<count&&i<count*12;i++){
      const palette=Object.freeze(paletteFor(family,String(seed)+':mine-genotype:'+i));
      const id=genotypeKey(palette);
      if(seen.has(id))continue;
      seen.add(id);out.push(palette);
    }
    for(let i=0;out.length&&out.length<count;i++)out.push(out[i]); // A tiny dye catalog may not offer three distinct coats.
    return out;
  }
  function mountFlock(options={}) {
    if(mineFlock)mineFlock.dispose();
    const {mapId,birds,adapter}=options;
    if(!deps?.makeCreatureEntity||!mapId||!Array.isArray(birds)||!birds.length||typeof adapter?.flightClear!=='function'||!window.PerchSupport)return null;
    const theme=options.theme===NATURAL?NATURAL:traditionOf(options.theme),seed=Number(options.seed)>>>0;
    const palettes=Array.isArray(options.palettes)&&options.palettes.length?options.palettes:flockPalettes(theme,seed,3);
    const first=birds[0];
    const session={kind:'mine-flock',mapId,scene:options.scene||null,seed,theme,adapter,
      getPlayerY:typeof options.getPlayerY==='function'?options.getPlayerY:(()=>{const p=currentPlayer();return p?adapter.groundY(p.x,p.z)||0:0;}),
      hatches:[],actors:new Set(),roots:[],materials:new Set(),disposed:false,
      shaftRadius:12,nest:{x:first.x,z:first.z,y:first.y},palette:palettes[0],palettes,
      plan:birds.map(bird=>({...bird})),tier:Math.max(0,Number(options.tier)||0),spawned:false,spawnedCount:0,
      onSpawned:typeof options.onSpawned==='function'?options.onSpawned:null,clock:0,lastDiveAt:-Infinity,
      onTick:typeof options.onTick==='function'?options.onTick:null,diveRange:Number(options.diveRange)||9,baseDiveRange:Number(options.diveRange)||9,alertS:0,
      flightClear:(...args)=>adapter.flightClear(...args)===true,
      clampFlightY:typeof adapter.clampFlightY==='function'?adapter.clampFlightY:null};
    session.diveGate=state=>{
      let diving=0;
      for(const other of session.actors)if(other!==state&&!other.dead&&other.phase==='dive'&&other.segment)diving++;
      if(diving>=FLOCK_MAX_CONCURRENT_DIVES||session.clock-session.lastDiveAt<FLOCK_DIVE_GAP_S){snapshot.flockDiveDeferrals++;return false;}
      session.lastDiveAt=session.clock;return true;
    };
    session.dispose=()=>{
      if(session.disposed)return;session.disposed=true;
      for(const state of session.actors){
        window.TzatzulLiveVisuals?.release?.(state.actor,'mine floor removed');
        window.PerchSupport?.forget?.(state.actor);
        state.actor.onBranch=null;state.actor.branchSurfaceY=0;
        deps?.hostileObjects?.delete?.(state.actor);
        state.actor.avatarRef?.group?.parent?.remove?.(state.actor.avatarRef.group);
        state.actor.groundShadow?.parent?.remove?.(state.actor.groundShadow);
        state.actor.avatarRef?.dispose?.();
      }
      session.actors.clear();
      if(mineFlock===session)mineFlock=null;
    };
    mineFlock=session;snapshot.flockMounts++;
    return session;
  }
  function spawnFlock(session) {
    session.spawned=true; // Created only once the floor is the ACTIVE area, so actors land in this floor's grid.
    for(const bird of session.plan){
      const palette=session.palettes[(Number(bird.genotype)||0)%session.palettes.length];
      const state=newActor(session,'small',bird.x,bird.z,bird.y,session.tier,'f'+bird.slot,bird.slot,palette);
      if(!state)continue;
      state.genotype=Number(bird.genotype)||0;state.region=bird.region;state.slotIndex=bird.slot;
      state.cooldown=1.2+(bird.slot%7)*.55+(bird.region||0)*.3; // Staggered first attacks across the flock.
      session.spawnedCount++;snapshot.flockSpawned++;
    }
    try{session.onSpawned?.(session.spawnedCount,session.plan.length);}catch(error){snapshot.lastError=String(error);}
  }
  function recoverStuck(session,state) {
    const here=actorLocation(state.actor,session),spot=session.adapter.safeRecovery?.(here.x,here.z);
    state.blockedLegs=0;
    if(!spot)return false;
    const unit=Number(deps?.TILE)||64,perch=window.PerchSupport?.point?.(state.id+':recover:'+state.serial++,spot.x*unit,spot.z*unit,spot.y);
    if(!perch||!window.PerchSupport.attach(state.actor,perch))return false;
    state.actor.x=spot.x*unit;state.actor.y=spot.z*unit;
    state.home={x:spot.x,z:spot.z,y:spot.y};state.segment=null;state.phase='rest';state.cooldown=1.5;
    snapshot.flockRecoveries++;return true;
  }
  function updateFlock(session,dt) {
    const step=clamp(dt,0,.1),player=currentPlayer(),playerY=Number(session.getPlayerY?.())||0;
    session.clock+=step;
    if(!session.spawned)spawnFlock(session);
    if(session.alertS>0){session.alertS=Math.max(0,session.alertS-step);if(!session.alertS)session.diveRange=session.baseDiveRange;}
    try{session.onTick?.(step);}catch(error){snapshot.lastError=String(error);}
    for(const state of session.actors){
      if(!alive(session,state))continue;
      const actor=state.actor;
      if(actor._knockbackLedgeFall||actor.prone||actor.knockbackT>0||actor.proneThrowT>0||(state.segment&&!actor.onPerch)){
        if(state.segment||state.phase!=='orbit'){
          window.FlyingAnimalFlight?.cancelActorAttack?.(actor);
          state.segment=null;state.phase='orbit';state.orbitRetryS=.65;actor.skeeriDivePitchRad=0;snapshot.interruptedFlights++;
        }
        continue;
      }
      const wasOrbitRetry=state.phase==='orbit'&&!state.segment&&(state.orbitRetryS||0)<=step;
      updateDiver(session,state,step,player,playerY);
      if(wasOrbitRetry)state.blockedLegs=state.phase==='orbit'&&!state.segment?(state.blockedLegs||0)+1:0;
      if((state.blockedLegs||0)>=FLOCK_RECOVERY_FAILURES)recoverStuck(session,state); // Never wedged in a passage bend forever.
    }
  }
  // Den-like defence: stealing a baby from the floor's nest rouses every bird of the brood's floor.
  function alertFlock(mapId,seconds=25) {
    const session=mineFlock;
    if(!session||session.disposed||(mapId&&session.mapId!==mapId))return 0;
    session.alertS=Math.max(session.alertS,seconds);session.diveRange=Math.max(session.baseDiveRange,22);
    let roused=0;
    for(const state of session.actors){
      if(state.dead)continue;
      state.cooldown=Math.min(Number(state.cooldown)||0,.3+(state.slotIndex||0)%6*.35);roused++; // Flying or resting, every bird is ready to dive again soon.
    }
    snapshot.flockAlerts++;
    return roused;
  }
  function flockSnapshot(session) {
    const genotypes=[0,0,0];
    for(const state of session.actors)if(!state.dead)genotypes[state.genotype%3]++;
    return {mapId:session.mapId,theme:session.theme,alertS:+session.alertS.toFixed(2),diveRange:session.diveRange,planned:session.plan.length,spawned:session.spawnedCount,
      alive:[...session.actors].filter(state=>!state.dead).length,genotypes,palettes:session.palettes.map(genotypeKey),
      diving:[...session.actors].filter(state=>state.phase==='dive'&&state.segment).length};
  }
  // Downed/killed Skeeri land on a real surface: the mine flock's carved floor, else the ruin's deck/pit logic.
  function flightLandingY(x,z,fromY) {
    const session=mineFlock;
    if(session&&!session.disposed&&deps?.getCurrentArea?.()===session.mapId){
      const y=session.adapter.landingY?.(x,z,fromY);
      return Number.isFinite(y)?y:null;
    }
    return window.DevRandomRuin?.flightLandingY?.(x,z,fromY)??null;
  }
  // Above a genuine void there is no landing deck. A normal hit still shoves
  // the bird, but may not eject it to the flattened ground projection.
  function knockbackOverVoid(actor,fromX,fromY,speedPxS){
    let session=null,state=null;
    for(const candidate of liveSessions())for(const item of candidate.actors)if(item.actor===actor){session=candidate;state=item;break;}
    if(!session||!state||!isActive(session)||actor.prone)return false;
    const start=actorLocation(actor,session),unit=Number(deps?.TILE)||64;
    const angle=Math.atan2(actor.y-fromY,actor.x-fromX),distance=Math.max(0,speedPxS)*.18/unit;
    const dx=Math.cos(angle)*distance,dz=Math.sin(angle)*distance; // Compute the shove vector once per hit.
    let lo=0,hi=1; // Binary clip only on the rare blocked shove, never on the frame loop.
    const destination=t=>({x:start.x+dx*t,y:start.y,z:start.z+dz*t});
    if(lineClear(session,start,destination(1),state.spec))lo=1;
    else for(let i=0;i<8;i++){const mid=(lo+hi)*.5;if(lineClear(session,start,destination(mid),state.spec))lo=mid;else hi=mid;}
    const to=destination(lo),perch=window.PerchSupport?.point?.(state.id+':shove:'+state.serial++,to.x*unit,to.z*unit,to.y);
    if(perch)window.PerchSupport.attach(actor,perch);
    window.FlyingAnimalFlight?.cancelActorAttack?.(actor);
    window.FlyingAnimalFlight?.markHover?.(actor);
    state.segment=null;state.phase='orbit';state.orbitRetryS=.65;actor.skeeriFlightPose='flap';actor.skeeriDivePitchRad=0;
    snapshot.interruptedFlights++;return true;
  }
  function liveSessions() {return [owner,mineFlock].filter(Boolean);}
  // Co-op, while another window runs this place (js/coop-creatures.js): our own birds still come into being at once, to be
  // recognised as the ones already flying there. Created later, after a handover, they would be a second flock.
  function hatchFlock() {
    if(mineFlock&&!mineFlock.spawned&&isActive(mineFlock))spawnFlock(mineFlock);
    if(owner&&!owner.bombersSpawned&&isActive(owner))spawnBombers(owner);
  }
  function update(dt=0) {
    if(window.DevInspectTools?.enemiesFrozen?.())return; // Developer "Enemies off" holds hatches, flights and bomb runs.
    if(mineFlock&&isActive(mineFlock))updateFlock(mineFlock,dt);
    const session=owner;
    if(!session||!isActive(session))return;
    if(!session.bombersSpawned)spawnBombers(session);
    const step=clamp(dt,0,.1),player=currentPlayer(),playerY=Number(session.getPlayerY?.())||0;
    for(const hatch of session.hatches)updateHatch(session,hatch,step,player,playerY);
    for(const state of session.actors){
      if(!alive(session,state))continue;
      const actor=state.actor; // The existing combat fall/prone owner must finish before a new aerial leg is attached.
      if(actor._knockbackLedgeFall||actor.prone||actor.knockbackT>0||actor.proneThrowT>0||(state.segment&&!actor.onPerch)){
        if(state.segment||state.phase!=='orbit'){
          window.FlyingAnimalFlight?.cancelActorAttack?.(actor);
          state.segment=null;state.phase='orbit';state.orbitRetryS=.65;actor.skeeriDivePitchRad=0;snapshot.interruptedFlights++;
        }
        continue;
      }
      if(state.size==='large')updateBomber(session,state,step,player,playerY);
      else updateDiver(session,state,step,player,playerY);
    }
  }
  // Planebent Skeeri eyes (authored #7F00FF, recoloured to the lich's eye swatch) glow through the ruin's darkness:
  // each live ruin Skeeri contributes one small light to the shared darkness overlay, so the eyes show from far away
  // even when the body itself is lost in the dark. Records are reused per actor (read at the 60 Hz compositor pass).
  const eyeLightRecords=new WeakMap();
  function eyeLights() {
    const sessions=liveSessions().filter(session=>!session.disposed&&isActive(session));
    if(!sessions.length)return EMPTY_LIGHTS;
    const unit=Number(deps?.TILE)||64,out=[];
    for(const session of sessions)for(const state of session.actors){
      const a=state.actor;
      if(isNatural(a?.skeeriPalette))continue; // Only planebent eyes glow through the dark.
      if(!a||!(Number(a.health)>0)||a.state==='corpse')continue;
      let rec=eyeLightRecords.get(a);
      if(!rec){
        const hex=String(a.skeeriPalette?.eyes||'#b07dff'),rgb=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
        rec={x:0,y:0,z:0,radius:state.size==='large'?1.5:1.0,strength:1,active:true,
          color:rgb.every(Number.isFinite)?rgb:[176,125,255]};
        eyeLightRecords.set(a,rec);
      }
      rec.x=a.x/unit;rec.z=a.y/unit;
      rec.y=flightHeight(a,session)+.6; // Ground-level eye glow must not jump to the high nest.
      out.push(rec);
    }
    return out;
  }
  const EMPTY_LIGHTS=Object.freeze([]);
  function debugSnapshot() {
    return {...snapshot,active:!!owner,theme:owner?.theme||null,palette:owner?.palette||null,hatches:owner?.hatches.map(h=>({
      id:h.id,size:h.size,trigger:h.trigger,opened:h.opened,spawned:h.spawned}))||[],
    flock:mineFlock?flockSnapshot(mineFlock):null,genotypeCache:genotypeCacheSnapshot(),
    actors:[...(owner?.actors||[])].map(s=>({id:s.id,size:s.size,phase:s.phase,
      health:s.actor.health,y:Number(s.actor.branchSurfaceY)||0,pose:s.actor.skeeriFlightPose,cooldown:s.cooldown,palette:s.actor.skeeriPalette,
      bombId:s.bomb?.id||null,bombRemainingS:s.bomb?+bomberFuseRemaining(s).toFixed(2):null,bombArming:!!s.armPending, // Mobile inspection of live carried payloads without scanning the scene.
      facingRad:s.actor.facing,divePitchRad:s.actor.skeeriDivePitchRad,flightHeadingRad:s.segment?Math.atan2(s.segment.to.z-s.segment.from.z,s.segment.to.x-s.segment.from.x):null}))};
  }
  window.SkeeriRuins=Object.freeze({SPECIES,SPRITES,BODY_GROUPS,paletteFor,dungeonPalette,separateEyeMarker,paintEyeGlow,EYES,loadEyeLayers,prepareEyeLayers,loadPerchSpline,register,init,prewarm,createRig,composeNestSleepFrame,createReadyRig,mount,update,
    activateCompartment,signalMechanism,eyeLights,debugSnapshot,bakePose,knockbackOverVoid,mountFlock,hatchFlock,flockPalettes,alertFlock,NATURAL,isNatural,flightLandingY,genotypeKey,genotypeCacheSnapshot,
    get active(){return owner;},get flock(){return mineFlock;}});
})();
