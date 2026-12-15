(() => {
  'use strict';

  const SEASON = { spring: 'Stormtide', summer: 'Deadgrass', fall: 'Longpour', winter: 'Coldmuck' };
  const GURUMAHI_IGNORES = [['#7d7d76',22],['#98978e',48],['#706f69',48]];
  const ROCKSCALE_IGNORES = [['#7f6e77',7],['#bababa',45]];
  const AMPHIBIOUS_SPECIES = new Set(['gurumahi']); // Used to gate dangerous fish to casts made while the player is standing in water.
  const AMPHIBIOUS_SELL_MULTIPLIER = 3; // Used to compensate amphibious catches for their post-reel combat/retrieval step.
  const COOKING_EFFECT_BY_FISH = Object.freeze({
    gurumahi_tawny: 'strength',
    gurumahi_charcoal: 'fishing',
    gurumahi_creamback: 'fortitude',
    gurumahi_snowmuzzle: 'speed',
    rockscale_goldplate: 'fortitude',
    rockscale_giltback: 'strength',
    rockscale_silverplate: 'fishing',
    rockscale_ironvein: 'strength',
    rockscale_slateplate: 'speed',
    rockscale_quartzshield: 'fortitude',
    rockscale_copperbloom: 'fishing',
    sixfin_honeystripe: 'fishing',
    sixfin_coalbar: 'speed',
    sixfin_redlash: 'strength',
    sixfin_mossband: 'fishing',
    sixfin_azureband: 'speed',
    sixfin_sunember: 'strength',
    sixfin_milkstripe: 'fortitude',
    sixfin_violetreef: 'fortitude',
    mossfin_fernback: 'fishing',
    mossfin_peatbelly: 'fortitude',
    mossfin_silverfrond: 'speed',
    mossfin_coppergill: 'strength',
    mossfin_frostcap: 'speed',
  }); // Used by buildItemDefs so each named fish keeps its own food buff instead of inheriting one family-wide effect.

  const ROWS = [
    ['gurumahi_tawny','Gurumahi Tawny','gurumahi','#9b6f49',1.06,.25,'smooth',34,['farm','town'],'spring,summer,fall',['day','dusk'],'common',30],
    ['gurumahi_charcoal','Gurumahi Charcoal','gurumahi','#4e4f52',1.12,.25,'mixed',46,['town','northernCliffs'],'fall,winter',['dawn','day'],'uncommon',42],
    ['gurumahi_creamback','Gurumahi Creamback','gurumahi','#d7c39d',.98,.25,'floater',28,['farm'],'spring,summer',['dawn','day'],'common',24],
    ['gurumahi_snowmuzzle','Gurumahi Snowmuzzle','gurumahi','#c9ced1',1.03,.25,'sinker',39,['cloudForest','northernCliffs'],'winter',['day','night'],'uncommon',38],
    ['rockscale_goldplate','Rockscale Goldplate','rockscale','#c9a24f',1.14,1,'sinker',52,['town','northernCliffs'],'summer,fall',['day','dusk'],'common',48],
    ['rockscale_giltback','Rockscale Giltback','rockscale','#e0bc67',1.18,1,'mixed',56,['town','cloudForest'],'winter,spring',['dawn','day'],'common',52],
    ['rockscale_silverplate','Rockscale Silverplate','rockscale','#b9bec8',1.15,1,'smooth',50,['town','northernCliffs'],'winter,spring',['dawn','day'],'uncommon',58],
    ['rockscale_ironvein','Rockscale Ironvein','rockscale','#8e5541',1.17,1,'dart',63,['northernCliffs'],'fall,winter',['day','dusk'],'uncommon',64],
    ['rockscale_slateplate','Rockscale Slateplate','rockscale','#58616c',1.2,1,'sinker',60,['cloudForest','northernCliffs'],'fall,winter',['night'],'uncommon',66],
    ['rockscale_quartzshield','Rockscale Quartzshield','rockscale','#d8d4ca',1.1,1,'smooth',44,['farm','cloudForest'],'spring,winter',['dawn','day'],'common',44],
    ['rockscale_copperbloom','Rockscale Copperbloom','rockscale','#9a7352',1.16,1,'mixed',58,['town','cloudForest'],'summer,fall',['day','dusk'],'uncommon',61],
    ['sixfin_honeystripe','Sixfin Honeystripe','sixfin','#fff',.94,0,'mixed',36,['farm','town'],'spring,summer',['day'],'common',26,'#d7b161','#5c3520'],
    ['sixfin_coalbar','Sixfin Coalbar','sixfin','#fff',1.02,0,'dart',49,['town','northernCliffs'],'spring,fall',['dusk','night'],'uncommon',34,'#7c7366','#2f2f34'],
    ['sixfin_redlash','Sixfin Redlash','sixfin','#fff',.98,0,'mixed',41,['farm','town'],'summer,fall',['dawn','day'],'common',28,'#c7a794','#8e4938'],
    ['sixfin_mossband','Sixfin Mossband','sixfin','#fff',1.01,0,'smooth',32,['cloudForest','farm'],'spring,summer,fall',['day','dusk'],'common',27,'#94a780','#415d3e'],
    ['sixfin_azureband','Sixfin Azureband','sixfin','#fff',1.04,0,'floater',38,['cloudForest','town'],'summer',['dawn','day'],'uncommon',33,'#8ab9c8','#315d78'],
    ['sixfin_sunember','Sixfin Sunember','sixfin','#fff',.97,0,'dart',54,['town','cloudForest'],'summer,fall',['day','dusk'],'uncommon',36,'#dbc890','#b55a2c'],
    ['sixfin_milkstripe','Sixfin Milkstripe','sixfin','#fff',.92,0,'smooth',29,['farm'],'spring,winter',['dawn','day'],'common',23,'#e5dbc6','#545257'],
    ['sixfin_violetreef','Sixfin Violetreef','sixfin','#fff',1.05,0,'mixed',47,['cloudForest','town'],'fall,winter',['dusk','night'],'uncommon',35,'#ab99bf','#5a4379'],
    ['mossfin_fernback','Mossfin Fernback','mossfin','#647f50',1.00,.10,'smooth',33,['farm','cloudForest'],'spring,summer',['day','dusk'],'common',29],
    ['mossfin_peatbelly','Mossfin Peatbelly','mossfin','#6b5848',1.07,.08,'sinker',46,['cloudForest','northernCliffs'],'fall,winter',['dawn','day'],'common',39],
    ['mossfin_silverfrond','Mossfin Silverfrond','mossfin','#87968d',.96,.12,'floater',40,['town','cloudForest'],'summer,fall',['dawn','day'],'uncommon',43],
    ['mossfin_coppergill','Mossfin Coppergill','mossfin','#9a6b47',1.10,.12,'dart',55,['town','northernCliffs'],'summer,fall',['dusk','night'],'uncommon',51],
    ['mossfin_frostcap','Mossfin Frostcap','mossfin','#aab6a2',.94,.06,'mixed',37,['farm','northernCliffs'],'winter,spring',['dawn','day'],'common',35]
  ];

  function silhouetteAxes(species, scalar) {
    const s = Math.max(0.2, Number(scalar) || 1);
    if (species === 'gurumahi') return { x: s * 0.90, y: s * 1.15 };
    if (species === 'rockscale') return { x: s * 1.22, y: s * 1.12 };
    if (species === 'mossfin') return { x: s * 0.92, y: s * 1.08 };
    return { x: s, y: s };
  }

  const FISH = Object.freeze(ROWS.map(r => {
    const axes = silhouetteAxes(r[2], r[4]);
    const amphibious = AMPHIBIOUS_SPECIES.has(r[2]); // Used by fishing selection, post-reel combat, and inventory metadata.
    const baseSellPrice = r[12]; // Used to retain the authored pre-risk value for diagnostics/balance comparison.
    return {
      key:r[0], label:r[1], species:r[2], baseColor:r[3],
      minigameScale:r[4], minigameScaleX:axes.x, minigameScaleY:axes.y,
      valueBoost:r[5], fishClass:r[6], difficulty:r[7], zones:r[8],
      seasons:r[9], timesOfDay:r[10], rarity:r[11], baseSellPrice,
      sellPrice:baseSellPrice * (amphibious ? AMPHIBIOUS_SELL_MULTIPLIER : 1),
      amphibious, amphibiousCreatureKind: amphibious ? 'gurumahi' : null,
      patterns:r[13] ? { base:r[13], stripes:r[14] } : {}
    };
  }));

  const byKey = new Map(FISH.map(f => [f.key, f]));
  const imgCache = new Map();
  const canvasCache = new Map();
  const FISH_RING_RADIUS = 96;

  const sprite = f => f.species === 'gurumahi' ? 'fish_gurumahi.png' : f.species === 'rockscale' ? 'fish_rockscale.png' : f.species === 'mossfin' ? 'fish_mossfin.png' : 'fish_sixfin.png';
  const ignores = f => (f.species === 'gurumahi' ? GURUMAHI_IGNORES : f.species === 'rockscale' ? ROCKSCALE_IGNORES : []).map(([hex,sensitivity]) => ({hex,sensitivity}));
  const seasons = s => s === 'any' ? 'any' : s.split(',').map(x => SEASON[x] || x);

  function buildFishingDefs(opts = {}) {
    const allowAmphibious = opts.allowAmphibious !== false; // Used to strip Gurumahi from the live roll pool while fishing from shore.
    const zones = { farm:[], town:[], northernCliffs:[], cloudForest:[], westernSlope:[] };
    for (const f of FISH) {
      if (f.amphibious && !allowAmphibious) continue;
      const d = {
        key:f.key, label:f.label, icon:'🐟', rarity:f.rarity, sellPrice:f.sellPrice,
        seasons:seasons(f.seasons), timesOfDay:[...f.timesOfDay], fishClass:f.fishClass,
        difficulty:f.difficulty, minigameScale:f.minigameScale,
        minigameScaleX:f.minigameScaleX, minigameScaleY:f.minigameScaleY,
        amphibious:f.amphibious, amphibiousCreatureKind:f.amphibiousCreatureKind
      };
      for (const zone of f.zones) zones[zone]?.push(d);
    }
    // Western Slope has no dedicated authored fish set yet; this shared cold/highland pool keeps the open zone fishable without duplicating fish definitions.
    zones.westernSlope.push(...zones.northernCliffs);
    return zones;
  }

  function buildItemDefs() {
    const out = {};
    for (const f of FISH) {
      const tags = ['Fish','Edible', ...(f.amphibious ? ['Amphibious'] : [])]; // Used by inventory/cooking metadata and future amphibious-fish content.
      out[f.key] = {
        icon:'🐟', label:f.label, cat:'material', category:'Fish', sellPrice:f.sellPrice,
        tags, amphibious:f.amphibious,
        cookingCategories:['fish'],
        cookingPrimaryEffect:COOKING_EFFECT_BY_FISH[f.key] || 'fishing',
        cookingBaseBoost:1,
        cookingProcessingTier:'raw',
        cookingDefaultStars:3,
        desc:f.amphibious
          ? `${f.label}, an amphibious fish worth triple normal value because landing it only starts the fight.`
          : `${f.label}, a fish found around Hobunji Hollow.`,
        spriteIcon:sprite(f), spriteColor:0xffffff, spriteMode:`fish:${f.key}`
      };
    }
    return out;
  }
  const buildBasePrices = () => Object.fromEntries(FISH.map(f => [f.key,f.sellPrice]));

  const clamp = (v,a=0,b=1) => Math.max(a,Math.min(b,v));
  function hexRgb(h) { h=String(h).replace('#',''); if(h.length===3) h=[...h].map(x=>x+x).join(''); const n=parseInt(h,16)||0; return[(n>>16)&255,(n>>8)&255,n&255]; }
  function rgbHsv(r,g,b) { r/=255;g/=255;b/=255; const M=Math.max(r,g,b),m=Math.min(r,g,b),d=M-m; let h=0;if(d){if(M===r)h=((g-b)/d+(g<b?6:0))/6;else if(M===g)h=((b-r)/d+2)/6;else h=((r-g)/d+4)/6;}return[h,M?d/M:0,M]; }
  function hsvRgb(h,s,v) { const i=Math.floor(h*6),f=h*6-i,p=v*(1-s),q=v*(1-f*s),t=v*(1-(1-f)*s);let r,g,b;switch(i%6){case 0:r=v;g=t;b=p;break;case 1:r=q;g=v;b=p;break;case 2:r=p;g=v;b=t;break;case 3:r=p;g=q;b=v;break;case 4:r=t;g=p;b=v;break;default:r=v;g=p;b=q;}return[Math.round(r*255),Math.round(g*255),Math.round(b*255)];}
  const hueDist=(a,b)=>{const d=Math.abs(a-b)%1;return Math.min(d,1-d)};
  // Profiles depend on immutable loaded source art and the species ignore rules,
  // not the destination tint. Keep the small resulting profiles, not pixel arrays.
  const profileCache = new Map();
  const pixelStats = { profileBuilds:0, profileHits:0, recolors:0, patternFills:0 };
  const PIXEL_CHUNK_BYTES = 4096*4; // Yield checkpoints, including sparse transparent art.
  function eligibleColors(f) {
    const list=ignores(f).map(e=>({c:hexRgb(e.hex),sensitivity:e.sensitivity}));
    const cache=new Map(); // Bounded per-job RGB classification; alpha never enters the color math.
    return (r,g,b)=>{
      const k=(r<<16)|(g<<8)|b;
      if(cache.has(k))return cache.get(k);
      let result=null;
      if(!(r===255&&g===255&&b===255)&&!list.some(e=>Math.hypot(r-e.c[0],g-e.c[1],b-e.c[2])<=e.sensitivity)){
        const [h,s,v]=rgbHsv(r,g,b);
        if(v>.08){
          const sum=r+g+b;
          result={h,s,v,c:sum?[r/sum,g/sum,b/sum]:[1/3,1/3,1/3]};
        }
      }
      if(cache.size<8192)cache.set(k,result);
      return result;
    };
  }
  const cd=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
  function* profileSteps(px,f,color) {
    const rock=f.species==='rockscale', bins=new Map(), scores=new Float64Array(36), cell=.025;
    let count=0, firstV=0, peak=0;
    for(let i=0;i<px.length;i+=4){
      if(i&&i%PIXEL_CHUNK_BYTES===0)yield;
      if(!px[i+3])continue;
      const p=color(px[i],px[i+1],px[i+2]);if(!p)continue;
      if(!count)firstV=p.v;
      count++;peak=Math.max(peak,p.v);
      if(rock){
        const k=Math.round(p.c[0]/cell)*64+Math.round(p.c[1]/cell);
        let q=bins.get(k);if(!q){q={n:0,sr:0,sg:0,sb:0,m:0,sv:0};bins.set(k,q);}
        // Preserve the original pixel-order sums and tie-breaking.
        q.n++;q.sr+=p.c[0];q.sg+=p.c[1];q.sb+=p.c[2];q.sv+=p.v;q.m=Math.max(q.m,p.v);
      }else if(p.s>=.055)scores[Math.min(35,Math.floor(p.h*36))]+=.25+p.s;
    }
    if(!count)return {enabled:false,v:1};
    if(rock){
      let best=null;
      const score=q=>q.m*3+q.sv/q.n+Math.min(q.n,count*.18)/Math.max(1,count*.18)*.75;
      for(const q of bins.values()){if(q.n<Math.max(3,count*.01))continue;const n=score(q);if(!best||n>best.score)best={...q,score:n};}
      if(!best)for(const q of bins.values()){const n=score(q);if(!best||n>best.score)best={...q,score:n};}
      if(!best)return{enabled:false,v:1};
      const c=[best.sr/best.n,best.sg/best.n,best.sb/best.n];
      let near=0,nearPeak=0,wide=0,widePeak=0;
      for(let i=0;i<px.length;i+=4){
        if(i&&i%PIXEL_CHUNK_BYTES===0)yield;
        if(!px[i+3])continue;
        const p=color(px[i],px[i+1],px[i+2]);if(!p)continue;
        const d=cd(p.c,c);
        if(d<=.1){wide++;widePeak=Math.max(widePeak,p.v);}
        if(d<=.065){near++;nearPeak=Math.max(nearPeak,p.v);}
      }
      const useWide=near<Math.max(8,count*.04);
      return {enabled:!!(useWide?wide:near),v:(useWide?widePeak:nearPeak)||firstV||1,c,d:useWide?.1:.065};
    }
    let bi=-1,bs=0;
    for(let b=0;b<36;b++){const sc=scores[(b+35)%36]*.35+scores[b]+scores[(b+1)%36]*.35;if(sc>bs){bs=sc;bi=b;}}
    if(bi<0||!bs)return{enabled:false,v:peak||1};
    const h=(bi+.5)/36,d=3.25/36;
    let matched=0,hi=0;
    for(let i=0;i<px.length;i+=4){
      if(i&&i%PIXEL_CHUNK_BYTES===0)yield;
      if(!px[i+3])continue;
      const p=color(px[i],px[i+1],px[i+2]);if(p&&p.s>=.035&&hueDist(p.h,h)<=d){matched++;hi=Math.max(hi,p.v);}
    }
    return{enabled:!!matched,v:hi||firstV||1,h,d};
  }

  function* recolorSteps(px,key,sourceKey=null) {
    const f=byKey.get(key);if(!f)throw Error('Unknown authored fish '+key);
    const color=eligibleColors(f);
    // Callers supply a key only for their immutable loaded source image.
    const cacheKey=sourceKey==null?null:JSON.stringify([sourceKey,f.species,px.length]);
    let p=cacheKey&&profileCache.get(cacheKey);
    if(p){pixelStats.profileHits++;}
    else{
      p=yield* profileSteps(px,f,color);pixelStats.profileBuilds++;
      if(cacheKey){if(profileCache.size>=32)profileCache.delete(profileCache.keys().next().value);profileCache.set(cacheKey,p);}
    }
    const t=rgbHsv(...hexRgb(f.baseColor)),hi=p.v||1, painted=new Map();
    for(let i=0;i<px.length;i+=4){
      if(i&&i%PIXEL_CHUNK_BYTES===0)yield;
      if(!px[i+3])continue;
      const r=px[i],g=px[i+1],b=px[i+2],k=(r<<16)|(g<<8)|b;
      let out=painted.get(k);
      if(out===undefined){
        const c=color(r,g,b);
        const matches=c&&(!p.enabled||(f.species==='rockscale'?cd(c.c,p.c)<=p.d:c.s>=.035&&hueDist(c.h,p.h)<=p.d));
        if(matches){const [nr,ng,nb]=hsvRgb(t[0],t[1],clamp(t[2]*(c.v/hi)*(1+f.valueBoost)));out=(nr<<16)|(ng<<8)|nb;}
        else out=k;
        if(painted.size<8192)painted.set(k,out);
      }
      px[i]=out>>16;px[i+1]=(out>>8)&255;px[i+2]=out&255;
    }
    pixelStats.recolors++;
  }
  function* patternSteps(px,color) {
    const t=rgbHsv(...hexRgb(color)),palette=new Int32Array(256);
    for(let v=0;v<256;v++){const [r,g,b]=hsvRgb(t[0],t[1],v/255);palette[v]=(r<<16)|(g<<8)|b;}
    for(let i=0;i<px.length;i+=4){
      if(i&&i%PIXEL_CHUNK_BYTES===0)yield;
      if(!px[i+3])continue;
      const out=palette[Math.max(px[i],px[i+1],px[i+2])];
      px[i]=out>>16;px[i+1]=(out>>8)&255;px[i+2]=out&255;
    }
    pixelStats.patternFills++;
  }
  async function drainPixelSteps(steps,priority=0) {
    for(const _ of steps){await window.PixelWorkYield?.maybeYield?.(priority);}
  }
  function load(path) {
    if(imgCache.has(path))return imgCache.get(path);
    const p=new Promise((res,rej)=>{const i=new Image();i.crossOrigin='anonymous';i.onload=()=>res(i.decode?i.decode().then(()=>i,()=>i):i);/* Decoded off the main thread before the canvas job draws it. */i.onerror=()=>rej(new Error(`Failed fish sprite ${path}`));i.src=path});
    imgCache.set(path,p);p.catch(()=>{if(imgCache.get(path)===p)imgCache.delete(path);});return p;
  }
  const canvasJob = fn => window.PixelWorkYield?.runCanvasJob ? window.PixelWorkYield.runCanvasJob(fn) : fn();
  async function processPixels(kind,data,args,steps,priority=0) {
    if(window.PixelWorkYield?.processPixels)return window.PixelWorkYield.processPixels(kind,data,args,()=>drainPixelSteps(steps(),priority),{priority});
    return drainPixelSteps(steps(),priority);
  }
  async function layer(path,color) {
    const i=await load(path);
    return canvasJob(async(priority=0)=>{
      const c=document.createElement('canvas');c.width=i.naturalWidth;c.height=i.naturalHeight;
      const x=c.getContext('2d',{willReadFrequently:true});x.drawImage(i,0,0); // CPU-backed: read back at once, no GPU readback stall.
      const d=x.getImageData(0,0,c.width,c.height);
      await processPixels('fish-pattern',d.data,{color},()=>patternSteps(d.data,color),priority);
      await window.PixelWorkYield?.maybeYield?.(priority);x.putImageData(d,0,0);return c;
    });
  }

  async function render(path,f) {
    const i=await load(path);
    if(f.species==='sixfin'){
      // Layer jobs own their own queue slot; do not hold a slot while awaiting them.
      const base=await layer('assets/objectsprites/fish_patterns/base.png',f.patterns.base);
      const stripes=await layer('assets/objectsprites/fish_patterns/stripes.png',f.patterns.stripes);
      return canvasJob(async()=>{const c=document.createElement('canvas');c.width=i.naturalWidth;c.height=i.naturalHeight;const x=c.getContext('2d');
        x.drawImage(i,0,0);x.drawImage(base,0,0,c.width,c.height);x.drawImage(stripes,0,0,c.width,c.height);return c;});
    }
    return canvasJob(async(priority=0)=>{
      const c=document.createElement('canvas');c.width=i.naturalWidth;c.height=i.naturalHeight;
      const x=c.getContext('2d',{willReadFrequently:true});x.drawImage(i,0,0);const d=x.getImageData(0,0,c.width,c.height);
      await processPixels('fish-base',d.data,{key:f.key,sourceKey:path},()=>recolorSteps(d.data,f.key,path),priority);
      await window.PixelWorkYield?.maybeYield?.(priority);x.putImageData(d,0,0);return c;
    });
  }

  function getRecoloredCanvas(path,key) {
    const f=byKey.get(key);if(!f)return Promise.reject(new Error(`Unknown authored fish ${key}`));const k=`${key}|${path}`;
    if(!canvasCache.has(k))canvasCache.set(k,render(path,f).catch(e=>{canvasCache.delete(k);throw e}));return canvasCache.get(k);
  }

  let capturedFishingDeps = null;
  function wrap(api) {
    if(!api?.init||api.__fishCatalogWrapped)return api;
    const init=api.init;
    const beginCast=api.beginCast;
    api.init=d=>{
      capturedFishingDeps={...(capturedFishingDeps||{}),...(d||{}),FISH_DEFS:buildFishingDefs({allowAmphibious:false})};
      return init(capturedFishingDeps);
    };
    if(typeof beginCast==='function'){
      api.beginCast=(...args)=>{
        ensureSilhouetteAssets();
        const allowAmphibious = window.AmphibiousFishing?.playerInWater?.() === true; // Used to refresh the live pool from the player's actual footing at cast time.
        if (capturedFishingDeps) capturedFishingDeps.FISH_DEFS = buildFishingDefs({ allowAmphibious });
        const result=beginCast.apply(api,args);
        startPresentationLoop();
        return result;
      };
    }
    Object.defineProperty(api,'__fishCatalogWrapped',{value:true,configurable:true});
    return api;
  }

  function hookFishing() {
    const d=Object.getOwnPropertyDescriptor(window,'Fishing');
    if(d&&!d.configurable){wrap(window.Fishing);return;}
    let cur=wrap(window.Fishing);
    Object.defineProperty(window,'Fishing',{configurable:true,enumerable:true,get:()=>cur,set:v=>{cur=wrap(v)}});
  }

  let itemsRegistered = false; // Prevents duplicate ITEM_DEFS/BASE_PRICES writes when ShippingPanel.init is wrapped or re-run.
  function registerItemsWhenReady() {
    if (itemsRegistered) return true;
    if (window.ShippingPanel?.registerItemDefinitions?.(buildItemDefs(), buildBasePrices()) !== true) return false;
    itemsRegistered = true;
    window.CookingSystem?.repairPreservedInventory?.(); // Rehydrate late-loaded fish definitions when the item catalog arrives.
    window.__farmLog?.(`[fish-catalog] registered ${FISH.length} authored fish (${FISH.filter(f=>f.amphibious).length} amphibious at ${AMPHIBIOUS_SELL_MULTIPLIER}x value)`,'items');
    return true;
  }
  function hookShippingItemBridge() {
    const api = window.ShippingPanel; // ShippingPanel loads before this module in the shipped game; its init receives ITEM_DEFS later in game.js.
    if (!api?.init || api.__fishCatalogItemBridgeWrapped) {
      registerItemsWhenReady();
      return;
    }
    const originalInit = api.init;
    api.init = function fishCatalogShippingInit(injectedDeps, ...rest) {
      const result = originalInit.call(this, injectedDeps, ...rest);
      registerItemsWhenReady(); // Event-driven handoff replaces the old fixed 10-second polling deadline.
      return result;
    };
    api.__fishCatalogItemBridgeWrapped = true;
    registerItemsWhenReady(); // Also handles unusual contexts where ShippingPanel was already initialized before FishCatalog loaded.
  }

  function configureCatchCamera() {
    const cfg=window.SCRATCHBONES_CONFIG?.game?.camera?.modes?.fishCatch;
    if(!cfg)return;
    cfg.distanceTiles=5.6;
    cfg.angleFromGroundDeg=0;
    cfg.targetYOffsetTiles=0.9;
  }

  const CURVED_FISH_ART = {
    imgW:64, imgH:40, slices:28, boneCount:6,
    bodyAmpScale:0.82, whiskerAmpScale:0.3, whiskerRate:0.38,
    waveCycles:1.05,
    frameInterval:1/18,
  };
  let silhouetteBody=null, silhouetteWhiskers=null, silhouetteLoadPromise=null;
  let curvedCanvas=null, curvedCtx=null, lastCurvedUrl=null, lastCurvedAt=-Infinity;
  let curvedCollisionMask=null; // Alpha data for the exact curved frame used by Fishing's silhouette collision.
  let collisionMaskReadbackWarned=false; // Deduplicates mobile-visible diagnostics if canvas alpha readback is unavailable.
  let observedFishImage=null, hrefObserver=null, settingHref=false, presentationRunning=false;
  const presentationStyleStats={writes:0,skips:0}; // Exposed in mobile diagnostics to count avoided SVG style mutations during fishing.
  let caughtSpriteKey=''; // Identifies which hooked fish owns the prewarmed colored retrieval sprite.
  let caughtSpriteUrl=''; // Holds the colored/patterned fish data URL swapped into the minigame image during retraction.
  let caughtSpritePromise=null; // Prevents duplicate recolor work while the active fish sprite is being prewarmed.

  function ensureSilhouetteAssets() {
    if (silhouetteBody) return Promise.resolve(true);
    if (!silhouetteLoadPromise) {
      silhouetteLoadPromise=Promise.all([
        load('assets/hud/fish_silhouette-body.png'),
        load('assets/hud/fish_silhouette-whiskers.png')
      ]).then(([body,whiskers])=>{silhouetteBody=body;silhouetteWhiskers=whiskers;return true;})
        .catch(err=>{console.warn('[fish-catalog] silhouette animation assets failed',err);return false;});
    }
    return silhouetteLoadPromise;
  }

  function buildWaveOffsets(sliceCount, amp, phase, rateScale=1) {
    const bones=[];
    const cycles=CURVED_FISH_ART.waveCycles;
    for(let i=0;i<CURVED_FISH_ART.boneCount;i++){
      const t=CURVED_FISH_ART.boneCount===1?0.5:i/(CURVED_FISH_ART.boneCount-1);
      const taper=Math.sin(Math.PI*t);
      const leadLag=t*Math.PI*2*cycles;
      bones.push(Math.sin(phase*rateScale+leadLag)*amp*taper);
    }
    const offsets=[];
    for(let i=0;i<sliceCount;i++){
      const t=sliceCount===1?0.5:i/(sliceCount-1);
      const scaled=t*(bones.length-1);
      const left=Math.max(0,Math.min(bones.length-2,Math.floor(scaled)));
      const local=scaled-left;
      offsets.push(bones[left]+(bones[left+1]-bones[left])*local);
    }
    return offsets;
  }

  function ensureCurvedCanvas() {
    const pad=Math.ceil(CURVED_FISH_ART.imgH*0.45);
    const w=Math.ceil(CURVED_FISH_ART.imgW+pad*2);
    const h=Math.ceil(CURVED_FISH_ART.imgH+pad*2);
    if(!curvedCanvas){curvedCanvas=document.createElement('canvas');curvedCtx=curvedCanvas.getContext('2d',{willReadFrequently:true});} // CPU-backed: each frame is read back for the collision mask and encoded with toDataURL.
    if(curvedCanvas.width!==w||curvedCanvas.height!==h){curvedCanvas.width=w;curvedCanvas.height=h;}
    return {canvas:curvedCanvas,ctx:curvedCtx,w,h};
  }

  function drawWaveLayerOnRing(ctx,image,canvasW,canvasH,drawW,drawH,offsets,sxScale,syScale,alpha) {
    if(!image?.naturalWidth)return;
    const slices=CURVED_FISH_ART.slices;
    const srcSliceW=image.naturalWidth/slices;
    const dstSliceW=drawW/slices;
    const startX=(canvasW-drawW)*0.5;
    const centerX=canvasW*0.5;
    const centerY=canvasH*0.5;
    ctx.save();
    ctx.globalAlpha=alpha;
    ctx.imageSmoothingEnabled=true;

    for(let i=0;i<slices;i++){
      const localBaseX=startX+(i+0.5)*dstSliceW-centerX;
      const theta=(localBaseX*sxScale)/FISH_RING_RADIUS;
      const sinT=Math.sin(theta),cosT=Math.cos(theta);
      const arcScreenX=FISH_RING_RADIUS*sinT;
      const arcScreenY=FISH_RING_RADIUS*(1-cosT);
      const destX=centerX+arcScreenX/sxScale;
      const destY=centerY+arcScreenY/syScale;
      const offset=offsets[i]||0;
      const nextOffset=offsets[Math.min(offsets.length-1,i+1)]??offset;
      const shear=clamp((nextOffset-offset)/Math.max(1,dstSliceW),-0.28,0.28);
      const a=cosT;
      const b=sinT*sxScale/syScale;
      const c=-sinT*syScale/sxScale;
      const d=cosT;

      ctx.save();
      ctx.translate(destX,destY);
      ctx.transform(a,b,c,d,0,0);
      ctx.translate(0,offset);
      ctx.transform(1,shear,0,1,0,0);
      ctx.beginPath();
      ctx.rect(-dstSliceW*0.65,-canvasH,dstSliceW*1.3,canvasH*2);
      ctx.clip();
      ctx.drawImage(image,i*srcSliceW,0,srcSliceW+1,image.naturalHeight,-dstSliceW/2-0.75,-drawH/2,dstSliceW+1.5,drawH);
      ctx.restore();
    }
    ctx.restore();
  }

  const MINIGAME_COLLISION_ALPHA_THRESHOLD=24; // Alpha cutoff used by Fishing so anti-aliased silhouette edges remain hittable without filling transparent gaps.

  function minigamePresentationScale(fishDef) {
    const sx=Math.max(.2,Number(fishDef?.minigameScaleX??fishDef?.minigameScale??1)||1); // Used by both the visible fish CSS transform and hit-test inversion.
    const sy=Math.max(.2,Number(fishDef?.minigameScaleY??fishDef?.minigameScale??1)||1); // Used by both the visible fish CSS transform and hit-test inversion.
    return {sx,sy};
  }

  function readCurvedCollisionMask(ctx,w,h) {
    try {
      const rgba=ctx.getImageData(0,0,w,h).data; // Captured only when a new curved frame is encoded so collision matches the displayed PNG frame.
      collisionMaskReadbackWarned=false;
      return {w,h,rgba};
    } catch(err) {
      if(!collisionMaskReadbackWarned){
        collisionMaskReadbackWarned=true;
        window.__farmLog?.(`fish hitbox alpha readback failed: ${err?.name||'Error'} ${err?.message||''}`,'warn');
        console.warn('[fish-catalog] silhouette collision alpha readback failed',err);
      }
      return null;
    }
  }

  function hasMinigameSilhouetteCollisionMask() {
    return !!curvedCollisionMask;
  }

  function minigameSilhouetteContainsLocalPoint(state,localX,localY) {
    const mask=curvedCollisionMask; // Final curved silhouette frame currently presented by this catalog layer.
    if(!mask)return null;
    const {sx,sy}=minigamePresentationScale(state?.fishDef);
    const px=Math.floor(localX/sx+mask.w*0.5); // Undo the <image> CSS X scale before sampling the encoded silhouette alpha.
    const py=Math.floor(localY/sy+mask.h*0.5); // Undo the <image> CSS Y scale before sampling the encoded silhouette alpha.
    if(px<0||py<0||px>=mask.w||py>=mask.h)return false;
    return (mask.rgba[(py*mask.w+px)*4+3]||0)>=MINIGAME_COLLISION_ALPHA_THRESHOLD;
  }

  function minigameSilhouetteCollisionDebug() {
    const mask=curvedCollisionMask; // Read by the in-game Fishing debug snapshot; no devtools are required.
    return {
      ready:!!mask,
      width:mask?.w||0,
      height:mask?.h||0,
      alphaThreshold:MINIGAME_COLLISION_ALPHA_THRESHOLD,
    };
  }

  function renderCurvedFishFrame(state,sxScale,syScale) {
    if(!silhouetteBody||state?.phase!=='active')return null;
    if(lastCurvedUrl&&state.fishAnimT-lastCurvedAt<CURVED_FISH_ART.frameInterval)return lastCurvedUrl;
    const art=CURVED_FISH_ART;
    const {canvas,ctx,w,h}=ensureCurvedCanvas();
    ctx.clearRect(0,0,w,h);
    const phase=state.fishAnimT*7.5;
    const bodyAmp=Math.max(2,art.imgH*0.075*art.bodyAmpScale);
    const bodyOffsets=buildWaveOffsets(art.slices,bodyAmp,phase,1);
    const whiskerOffsets=buildWaveOffsets(art.slices,bodyAmp*art.whiskerAmpScale,phase+0.85,art.whiskerRate);
    drawWaveLayerOnRing(ctx,silhouetteBody,w,h,art.imgW,art.imgH,bodyOffsets,sxScale,syScale,1);
    if(silhouetteWhiskers?.naturalWidth)drawWaveLayerOnRing(ctx,silhouetteWhiskers,w,h,art.imgW,art.imgH,whiskerOffsets,sxScale,syScale,0.95);
    const nextCollisionMask=readCurvedCollisionMask(ctx,w,h); // Paired with this exact encoded frame; the previous mask stays live if encoding itself fails.
    try{
      const nextCurvedUrl=canvas.toDataURL('image/png'); // Encoded frame whose alpha mask was captured immediately above.
      lastCurvedUrl=nextCurvedUrl;
      lastCurvedAt=state.fishAnimT;
      curvedCollisionMask=nextCollisionMask;
      return lastCurvedUrl;
    }catch(err){
      console.warn('[fish-catalog] curved silhouette encode failed',err);
      return lastCurvedUrl;
    }
  }

  function caughtFishIsRetracting(state) {
    return state?.phase==='active' && state.bridge?.spearActive && state.bridge?.caughtFish && Number(state.bridge?.retractTimer)>0;
  }

  function prewarmCaughtFishSprite(fishDef) {
    const key=fishDef?.key; // Selects the authored catalog entry for the fish currently on the bridge.
    if(!key)return Promise.resolve(null);
    if(caughtSpriteKey===key && caughtSpriteUrl)return Promise.resolve(caughtSpriteUrl);
    if(caughtSpriteKey===key && caughtSpritePromise)return caughtSpritePromise;
    const authoredFish=byKey.get(key); // Supplies species sprite choice plus the authored color/pattern recipe.
    if(!authoredFish)return Promise.resolve(null);
    const spritePath=`assets/objectsprites/${sprite(authoredFish)}`; // Uses the same source PNG as inventory/catch presentation before FishCatalog applies recolor/pattern layers.
    caughtSpriteKey=key;
    caughtSpriteUrl='';
    caughtSpritePromise=getRecoloredCanvas(spritePath,key)
      .then(canvas=>{
        const url=canvas?.toDataURL?.('image/png')||''; // Encodes the already-colored/patterned catalog canvas once so the SVG image can swap synchronously on retrieval.
        if(caughtSpriteKey!==key)return null;
        caughtSpriteUrl=url;
        caughtSpritePromise=null;
        return url||null;
      })
      .catch(err=>{
        if(caughtSpriteKey===key)caughtSpritePromise=null;
        window.__farmLog?.(`[fish-catalog] caught sprite prewarm failed key=${key}: ${err?.message||err}`,'warn');
        return null;
      });
    return caughtSpritePromise;
  }

  function currentFishPresentationHref(state) {
    if(caughtFishIsRetracting(state) && caughtSpriteKey===state?.fishDef?.key && caughtSpriteUrl)return caughtSpriteUrl;
    return lastCurvedUrl;
  }

  function setFishHref(image,href) {
    if(!image||!href||image.getAttribute('href')===href)return;
    settingHref=true;
    image.setAttribute('href',href);
    settingHref=false;
  }

  function observeFishImage(image) {
    if(image===observedFishImage)return;
    hrefObserver?.disconnect();
    observedFishImage=image;
    if(!image)return;
    hrefObserver=new MutationObserver(()=>{
      if(settingHref)return;
      const state=window.Fishing?.state;
      const desiredHref=currentFishPresentationHref(state); // Keeps external href writes from reverting a hooked fish back to its silhouette while it is being reeled in.
      if(state?.phase==='active'&&desiredHref&&image.getAttribute('href')!==desiredHref)setFishHref(image,desiredHref);
    });
    hrefObserver.observe(image,{attributes:true,attributeFilter:['href']});
  }

  function stopPresentationLoop() {
    presentationRunning=false;
    hrefObserver?.disconnect();
    hrefObserver=null;
    observedFishImage=null;
    lastCurvedUrl=null;
    lastCurvedAt=-Infinity;
    curvedCollisionMask=null;
    caughtSpriteKey='';
    caughtSpriteUrl='';
    caughtSpritePromise=null;
  }

  function applyFishPresentationStyle(image,sx,sy) {
    const style=image.style; // Canonical SVG inline styles for the current authored fish size.
    const transform=`scale(${sx}, ${sy})`; // The only value that can change when a different fish is selected.
    if(style.transformBox!=='fill-box'){style.transformBox='fill-box';presentationStyleStats.writes++;}
    else presentationStyleStats.skips++;
    if(style.transformOrigin!=='center'){style.transformOrigin='center';presentationStyleStats.writes++;}
    else presentationStyleStats.skips++;
    if(style.transform!==transform){style.transform=transform;presentationStyleStats.writes++;}
    else presentationStyleStats.skips++;
  }

  function presentationLoop() {
    const state=window.Fishing?.state;
    if(!state){
      stopPresentationLoop();
      return;
    }
    const fishDef=state.fishDef;
    const image=document.getElementById('fishDeformedImage');
    observeFishImage(image);
    if(image&&fishDef){
      const {sx,sy}=minigamePresentationScale(fishDef);
      prewarmCaughtFishSprite(fishDef);
      applyFishPresentationStyle(image,sx,sy);
      if(state.phase==='active'){
        const href=caughtFishIsRetracting(state) && caughtSpriteKey===fishDef.key && caughtSpriteUrl
          ? caughtSpriteUrl
          : renderCurvedFishFrame(state,sx,sy); // The colored sprite reuses the exact silhouette image box/scale, so retrieval cannot jump in apparent size.
        if(href)setFishHref(image,href);
      }else{
        lastCurvedUrl=null;
        lastCurvedAt=-Infinity;
      }
    }
    if(presentationRunning)requestAnimationFrame(presentationLoop);
  }

  function startPresentationLoop() {
    if(presentationRunning)return;
    presentationRunning=true;
    requestAnimationFrame(presentationLoop);
  }

  window.FishCatalog={
    entries:FISH,
    get:k=>byKey.get(k)||null,
    buildFishingDefs,
    buildItemDefs,
    buildBasePrices,
    getRecoloredCanvas,
    pixelSteps:recolorSteps, patternSteps, // Same pure algorithms in worker and cooperative fallback.
    getPixelDebug:()=>({...pixelStats,profiles:profileCache.size}),
    getMinigamePresentationScale:minigamePresentationScale,
    hasMinigameSilhouetteCollisionMask,
    minigameSilhouetteContainsLocalPoint,
    getMinigameSilhouetteCollisionDebug:minigameSilhouetteCollisionDebug,
    getPresentationStyleDebug:()=>({ ...presentationStyleStats, running:presentationRunning }), // Mobile-friendly snapshot; no debug DOM reads in the animation loop.
  };
  if(!window.__hobunjiPixelWorker){configureCatchCamera();hookFishing();hookShippingItemBridge();}
})();
