(function FurModule() {
  'use strict';
  if (window.FurHoodLeatherworking) return;

  const HOOD_ID = 'fur_hood'; // The one reusable cosmetic definition; literal coats are saved separately on each crafted article.
  const SPECIES_UNLOCK_COST = 2; // Every animal species has its own one-time world-shared Crafting Mastery purchase.
  const SPECIES_UNLOCK_PREFIX = 'furHoodSpecies:'; // Stable saved rank IDs distinguish recipes for each source animal.
  const MANIFEST = 'config/patterns/fur-hoods.json?v=20261106grehlr1'; // Repo-authored source of genotype motif definitions and optional animal silhouette sprites.
  const scriptUrl = document.currentScript?.src || ''; // Resolve manifest from this script, regardless of whether the game or a tool loads it.
  const manifestUrl = scriptUrl ? new URL('../' + MANIFEST, scriptUrl).href : MANIFEST;
  const fallbackManifest = { schema: 'hobunji_fur_hoods.v1', species: {} }; // A missing manifest must not destroy already-owned natural hoods.
  let manifest = fallbackManifest; // Read by every portrait/icon draw and by the dev tool after the first fetch.
  let loading = null; // Shared manifest request avoids races between loot menus, game startup, and portraits.
  let activePanel = null; // The current mobile-friendly leatherworking overlay, if open.
  let closeKeyHandler = null; // Removed by closePanel so Escape cannot linger across newly opened loom dialogs.
  let lastCraft = null; // Source quality and resulting uid for phone diagnostics.
  let lastError = null; // Human-readable failed fetch/render/craft cause for the in-game debug report.
  const copy = value => value == null ? null : JSON.parse(JSON.stringify(value));

  function normalizeKind(value) {
    const name = String(value || '').trim(); // Hide producers use canonical creature keys; aliases share the same animal coat motifs.
    const alias = window.CreatureGenetics?.SPECIES_ALIAS?.[name] || name;
    return String(alias).replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().replace(/[_\s]+/g, '-').replace(/[’']/g, '');
  }
  function speciesUnlockId(kind) {
    const normalized = normalizeKind(kind); // Canonical creature species (including alpha aliases) owns the unlock, not a particular hide variant.
    return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(normalized) ? SPECIES_UNLOCK_PREFIX + normalized : null;
  }
  function speciesName(kind) {
    return normalizeKind(kind).split('-').map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(' '); // Shared label for Mastery nodes and the leatherworking popup.
  }
  function registerSpeciesUnlocks(extraKinds = []) {
    const mastery = window.CraftingMasterySystem; // Reuses the world's existing Mote balance, rank registry, and persistence.
    if (!mastery?.registerNode || !mastery?.node) return 0;
    const kinds = new Set([...Object.keys(manifest.species || {}), ...(Array.isArray(extraKinds) ? extraKinds : [])]); // Known coat species appear before a hide is acquired; future species appear once a hide is seen.
    let added = 0;
    for (const kind of kinds) {
      const id = speciesUnlockId(kind);
      if (!id || mastery.node(id)) continue;
      const label = speciesName(kind);
      if (mastery.registerNode({
        id, name: label + ' Fur Hoods', category: 'leatherworking', tier: 1, maxRank: 1, cost: SPECIES_UNLOCK_COST,
        desc: () => 'Learn to craft fur hoods from ' + label + ' hides at any loom.',
      })) added++;
    }
    return added;
  }
  function hasSpeciesUnlock(kind) {
    const id = speciesUnlockId(kind); // Fail closed when the world or this specific recipe has not been unlocked.
    return !!id && window.CraftingMasterySystem?.hasUnlock?.(id) === true;
  }
  function colorHex(value) {
    const match = String(value || '').trim().match(/^#?([a-f0-9]{6})$/i);
    return match ? '#' + match[1].toLowerCase() : null;
  }
  function trimHexForName(name) {
    const palettes = window.SCRATCHBONES_CONFIG?.game?.creatureGenetics?.palettes || {}; // Authoritative genotype color names resolve to a trim pigment at render time.
    const wanted = String(name || '').trim().toLowerCase(); // The literal fur-lined article stores only this name, not a source species or genotype.
    if (!wanted) return null;
    for (const palette of Object.values(palettes)) {
      if (!Array.isArray(palette)) continue;
      const entry = palette.find(color => String(color?.name || '').trim().toLowerCase() === wanted);
      if (entry) return colorHex(entry.hex);
    }
    return null;
  }
  function trimColorNameFor(record) {
    const hex = colorHex(record?.genotype?.base?.color || record?.appearance?.baseColor);
    if (!hex) return null;
    const palettes = window.SCRATCHBONES_CONFIG?.game?.creatureGenetics?.palettes || {}; // Exact palette identity prevents inventing a fur name from a near-but-different shade.
    for (const palette of Object.values(palettes)) {
      if (!Array.isArray(palette)) continue;
      const entry = palette.find(color => colorHex(color?.hex) === hex);
      if (entry) return entry.name;
    }
    return null;
  }
  async function ensureManifest() {
    if (!loading) loading = fetch(manifestUrl).then(response => {
      if (!response.ok) throw new Error('Fur-hood manifest HTTP ' + response.status);
      return response.json();
    }).then(data => {
      if (data?.schema !== 'hobunji_fur_hoods.v1' || !data.species || typeof data.species !== 'object') throw new Error('Invalid fur-hood manifest');
      manifest = data;
      return manifest;
    }).catch(error => {
      lastError = String(error?.message || error);
      loading = null;
      return manifest;
    });
    return loading;
  }
  function isPendingAsset(assetPath) {
    const value=String(assetPath||'').replace(/\\/g,'/').split(/[?#]/)[0]; // Normalize before comparing; runtime loadImg strips assets/ from its input.
    const assetIndex=value.lastIndexOf('/assets/');
    const normalized=(assetIndex>=0 ? value.slice(assetIndex+1) : value.replace(/^\.?\//,''))
      .replace(/^docs\//,'').replace(/^(?!assets\/)/,'assets/'); // Accept manifest, docs-root, absolute and loadImg-relative paths.
    return Array.isArray(manifest.pendingAssets) && manifest.pendingAssets.includes(normalized); // No wildcard exceptions for unexpectedly missing art.
  }
  function entryForKind(kind) {
    const normalized = normalizeKind(kind);
    return manifest.species?.[normalized] || manifest.species?.[kind] || null;
  }
  function fromHide(record) {
    if (!record?.genotype || !record?.kind) return null;
    const baseColor = colorHex(record.genotype?.base?.color || record.appearance?.baseColor);
    if (!baseColor) return null;
    return {
      version: 1,
      kind: normalizeKind(record.kind),
      sourceKind: record.sourceKind || record.kind,
      sourceItemKey: record.itemKey,
      genotype: copy(record.genotype),
      appearance: copy(record.appearance),
      baseColor,
      hideStars: Number(record.stars) || null,
      ...(window.VeteranWildlife?.valid(record.veteran)?{veteran:window.VeteranWildlife.valid(record.veteran),veteranAdjective:window.VeteranWildlife.tier(record.veteran).label}:{}),
    };
  }


  function expressedGenes(furHood) {
    if (!furHood) return [];
    const genome = furHood.genotype || {}; // Source genotype determines whether each natural dye gene exists and is expressed.
    const ids = window.CreatureGenetics?.PATTERN_DEFS?.[normalizeKind(furHood.kind)] || []; // Official animal-gene order is the stable color priority.
    const appearance = Array.isArray(furHood.appearance?.patterns) ? furHood.appearance.patterns : [];
    const known = [...new Set([...ids, ...appearance.map(g => g?.id), ...Object.keys(genome).filter(id => id !== 'base' && id !== 'secondary' && typeof genome[id]?.color === 'string'), ...Object.keys(entryForKind(furHood.kind)?.patterns || {})])].filter(Boolean); // Saved genotype works before genetics registry initialization.
    return known.flatMap(id => {
      if (id === 'base' || id === 'secondary') return []; // Pigment loci are not expressed markings.
      const gene = genome[id], trait = appearance.find(x => x?.id === id); // Old visual summaries are consulted only when genotype is missing.
      if (gene) {
        if (gene.enabled === false || (gene.copies != null && Number(gene.copies) <= 0)) return [];
      } else if (!trait?.enabled) return [];
      const kind = normalizeKind(furHood.kind); // The shared gene wins over obsolete per-mask mirrors in modern hides.
      const primary = (kind === 'grehlr' && id === 'beard') || (kind === 'drenkirra' && id === 'bodystripes') || (kind === 'moot' && id === 'overcoat');
      const shared = genome.secondary?.color ? (primary ? genome.base?.color : genome.secondary.color) : null;
      const color = colorHex(shared || gene?.color || trait?.color);
      return color ? [{ geneId: id, colorHex: color }] : [];
    });
  }
  function patternColorFor(furHood, requestedGene = null) {
    const expressed = expressedGenes(furHood); // Trim and animal parts never require a painted motif PNG.
    if (requestedGene) return expressed.find(g => g.geneId === requestedGene)?.colorHex || null;
    const priority = entryForKind(furHood?.kind)?.trimGene;
    return (expressed.find(g => g.geneId === priority) || expressed[0])?.colorHex || null;
  }
  function colorForRole(furHood, role) {
    if (!furHood) return null;
    const base = colorHex(furHood.baseColor || furHood.genotype?.base?.color);
    const entry = { ...(entryForKind(furHood.kind) || {}), ...(furHood.authoringPalette || {}) }; // Editor-only preview override never enters crafted furHood saves.
    const mode = role === 'trim' ? (entry.trimColor === 'base' ? 'base' : 'pattern') : role === 'animalFront' ? entry.partColors?.front || 'base'
      : role === 'animalBack' ? entry.partColors?.back || 'base' : 'base';
    const gene = role === 'trim' ? entry.trimGene : role === 'animalFront' ? entry.partGenes?.front : role === 'animalBack' ? entry.partGenes?.back : null;
    const expressed = expressedGenes(furHood); // Previewed priority overrides and runtime manifest preferences use the same ordered genotype set.
    const pigment = gene ? expressed.find(g => g.geneId === gene)?.colorHex : expressed[0]?.colorHex;
    return mode === 'pattern' ? (pigment || (role === 'trim' ? expressed[0]?.colorHex : null) || base) : base; // Trim chooses another expressed gene if its preference is absent.
  }
  const DEFAULT_PROTECTED_HEX=Object.freeze(['#94858e','#567372']); // The original unchanging exclusions become authorable manifest defaults.
  function normalizeExclusions(values){return [...new Set((Array.isArray(values)?values:[]).map(colorHex).filter(Boolean))];}
  function protectedColorsFor(hood=null,role='base'){
    const overrides=hood?.authoringPalette?.exclusionOverrides; // Editor-only transient overrides are never written into a crafted hood.
    const global=Array.isArray(overrides?.global)?overrides.global:Array.isArray(manifest.excludedColors)?manifest.excludedColors:DEFAULT_PROTECTED_HEX;
    const local=Array.isArray(overrides?.byRole?.[role])?overrides.byRole[role]:entryForKind(hood?.kind)?.excludedColorsByRole?.[role];
    return normalizeExclusions([...global,...(local||[])]); // Global RGB swatches plus species-specific per-sprite-role swatches.
  }
  const exclusionSetCache=new Map(); // Reuses parsed color sets across hot per-pixel masks and portrait frames.
  function exclusionSet(hood,role){
    const key=protectedColorsFor(hood,role).join(',');
    if(exclusionSetCache.has(key))return exclusionSetCache.get(key);
    if(exclusionSetCache.size>64)exclusionSetCache.clear();
    const set=new Set(key?key.split(',').map(h=>parseInt(h.slice(1),16)):[]);
    exclusionSetCache.set(key,set);return set;
  }
  function isProtectedSourcePixel(src,i,hood=null,role='base'){
    if(!src||i<0||i+3>=src.length||src[i+3]===0)return false;
    const values=hood instanceof Set?hood:exclusionSet(hood,role);
    return values.has((src[i]<<16)|(src[i+1]<<8)|src[i+2]); // Compare the original RGB, not tinted results.
  }
  function restoreProtectedPixels(target,source,hood=null,role='base'){
    if(!target||!source||target.length!==source.length)return 0;
    const excluded=exclusionSet(hood,role);let count=0;
    for(let i=0;i<source.length;i+=4){
      if(!isProtectedSourcePixel(source,i,excluded))continue;
      target[i]=source[i];target[i+1]=source[i+1];target[i+2]=source[i+2];target[i+3]=source[i+3];count++;
    }
    return count;
  }
  const sourceMasks=new WeakMap(); // Original raster -> excluded color signature -> original RGBA pixel positions.
  const outputCache=new WeakMap(); // Original raster -> color signature -> identity of already-restored output canvases.
  function preserveProtectedColors(sourceImage,outputImage,hood=null,role='base'){
    if(!sourceImage||!outputImage||sourceImage===outputImage)return outputImage;
    const w=sourceImage.naturalWidth||sourceImage.width,h=sourceImage.naturalHeight||sourceImage.height;
    if(!w||!h||w!==(outputImage.naturalWidth||outputImage.width)||h!==(outputImage.naturalHeight||outputImage.height))return outputImage;
    const excluded=exclusionSet(hood,role),key=[...excluded].sort((x,y)=>x-y).join(',');
    let group=sourceMasks.get(sourceImage);if(!group){group=new Map();sourceMasks.set(sourceImage,group);}
    let originals=group.get(key);
    if(!originals){
      const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
      const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(sourceImage,0,0);
      const data=ctx.getImageData(0,0,w,h).data;
      originals=[];
      for(let i=0;i<data.length;i+=4)if(isProtectedSourcePixel(data,i,excluded))originals.push([i,...data.slice(i,i+4)]);
      if(group.size>=20)group.clear();group.set(key,originals);
    }
    if(!originals.length)return outputImage;
    let variants=outputCache.get(sourceImage);if(!variants){variants=new Map();outputCache.set(sourceImage,variants);}
    let outputByImage=variants.get(key);if(!outputByImage){outputByImage=new WeakMap();if(variants.size>=20)variants.clear();variants.set(key,outputByImage);}
    if(outputByImage.has(outputImage))return outputByImage.get(outputImage);
    const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(outputImage,0,0);
    const frame=ctx.getImageData(0,0,w,h);
    for(const [i,r,g,b,a] of originals){frame.data[i]=r;frame.data[i+1]=g;frame.data[i+2]=b;frame.data[i+3]=a;}
    ctx.putImageData(frame,0,0);
    outputByImage.set(outputImage,canvas);return canvas;
  }
  const recoloredPartCache = new WeakMap(); // Cache small keyed Grehlr canvases against their original PNG, base shade and stripe color.
  function recolorAnimalPart(image, furHood, role) {
    if (!image || !furHood || normalizeKind(furHood.kind) !== 'grehlr' || !['animalFront','animalBack'].includes(role)) return null;
    const fill = window.ColorFill; // Existing HSV value-preserving color fill, not a new tinting algorithm.
    if (!fill?.hsvValueFillPixels || !fill?.rgbToHsv || !fill?.hueDistance) return null;
    const base = colorHex(furHood.baseColor || furHood.genotype?.base?.color);
    const stripe = patternColorFor(furHood, 'coloredstripe'); // White/gray stripe stays untouched without this exact expressed gene.
    const key = role + '|' + (base || '') + '|' + (stripe || '') + '|' + protectedColorsFor(furHood,role).join(','); // Exclusion edits invalidate the Grehlr selective HSV fill cache.
    let cache = recoloredPartCache.get(image);
    if (cache?.has(key)) return cache.get(key);
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth || image.width; canvas.height = image.naturalHeight || image.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true }); ctx.drawImage(image, 0, 0);
    const frame = ctx.getImageData(0,0,canvas.width,canvas.height);
    const source = new Uint8ClampedArray(frame.data); // Both region masks sample original unpainted pixels.
    const mintSource = fill.rgbToHsv(0x9B,0xC0,0x9A); // Authored Grehlr mint highlight #9BC09A and shadow #6F896E share a hue.
    const mintHue = mintSource.h, mintMinimumSaturation = Math.max(0.05,mintSource.s*0.35); // Picks partially shaded/antialiased mint while ignoring near-neutral white stripe.
    const isMint = i => {
      if (role !== 'animalBack' || !base || source[i+3] <= 8) return false;
      const hsv=fill.rgbToHsv(source[i],source[i+1],source[i+2]);
      return hsv.v >= 0.12 && hsv.s >= mintMinimumSaturation && fill.hueDistance(hsv.h,mintHue) <= 34;
    };
    const isStripe = i => {
      if (!stripe || source[i+3] <= 8) return false;
      const r=source[i], g=source[i+1], b=source[i+2]; // Covers pure white and neutral shaded grays without catching colored mint.
      return Math.max(r,g,b)>=48 && Math.max(r,g,b)-Math.min(r,g,b)<=14; // Includes shaded gray stripe pixels while excluding dark linework.
    };
    const rgb=hex=>[parseInt(hex.slice(1,3),16),parseInt(hex.slice(3,5),16),parseInt(hex.slice(5,7),16)];
    if (role==='animalBack' && base) fill.hsvValueFillPixels(frame.data,rgb(base),{sourceData:source,applyPredicate:isMint});
    if (stripe) fill.hsvValueFillPixels(frame.data,rgb(stripe),{sourceData:source,applyPredicate:isStripe});
    restoreProtectedPixels(frame.data,source,furHood,role); // Global and per-sprite-role exclusions override the Grehlr paint families.
    ctx.putImageData(frame,0,0);
    if(!cache){cache=new Map();recoloredPartCache.set(image,cache);}
    if(cache.size>=12)cache.clear();
    cache.set(key,canvas);
    return canvas;
  }
  function markingsFor(furHood, role = 'base') {
    if (!furHood || !['base', 'animalFront', 'animalBack'].includes(role)) return []; // The hood base and both hide-derived animal pieces share genetic markings; the separate trim does not.
    const genes = entryForKind(furHood.kind)?.patterns || {};
    const results = []; // Optional motif geometry is layered above automatic genotype color fills.
    for (const { geneId, colorHex: ink } of expressedGenes(furHood)) {
      const definition = genes[geneId];
      if (!definition?.motifPng) continue;
      const pattern = { ...(definition.settings || {}), motifUrl: definition.motifPng };
      results.push({ geneId, pattern, colorHex: ink });
    }
    return results;
  }

  const FUR_HOOD_LAYER_ORDER = Object.freeze({
    front: Object.freeze(['animalBack','base','animalFront','exposedUnderTrim','trim','exposed']), // Front plane, back-to-front: animal back behind hood, face piece, wearer ear, trim, wearer tusk/trunk.
    behind: Object.freeze(['exposed','exposedUnderTrim','trim','animalFront','base','animalBack']), // Rear plane, back-to-front: wearer anatomy hidden first, then trim, animal front, furhood-behind, animal back.
  });
  function orderLayersForView(layers, view = 'front') {
    const order=FUR_HOOD_LAYER_ORDER[view === 'behind' ? 'behind' : 'front']; // One order for portrait, icons and the garment-space authoring preview.
    return (layers || []).map((layer,index)=>({layer,index})).sort((a,b)=>{
      const ai=order.indexOf(a.layer?.role),bi=order.indexOf(b.layer?.role);
      return (ai<0?order.length:ai)-(bi<0?order.length:bi)||a.index-b.index; // Unknown layers keep authored relative order after known roles.
    }).map(entry=>entry.layer);
  }

  function specialPartsFor(furHood, wearerSpecies = null, wearerGender = 'male') {
    const kindEntry=entryForKind(furHood?.kind); // Read species tint routing next to original authoring manifest parts.
    const partsByVariant = kindEntry?.parts || {}; // One animal can supply distinct sprite geometry for the two authored hood head-shape groups.
    const species = normalizeKind(wearerSpecies || 'tletingan');
    const fatHead = new Set(['kenkari','rakakoan','mashtzarr','mammakhbuur']); // Mirrors cosmetic-fallback-groups.json for use before the portrait registry finishes loading.
    const defaultVariant = fatHead.has(species) ? 'mashtzarr_male' : 'tletingan_male';
    const fallbackKeys = window.portraitVariantKeysForFighter?.({ speciesId: species, gender: wearerGender }, { slot: 'hood' }) || [];
    const chosenVariant = [...fallbackKeys, defaultVariant].find(key => partsByVariant[key] && typeof partsByVariant[key] === 'object') || null;
    const parts = chosenVariant ? partsByVariant[chosenVariant] : partsByVariant; // Compatibility with early manifests that authored front/back paths without wearer variants.
    return ['back', 'front'].flatMap(pos => {
      const url = parts[pos];
      if (typeof url !== 'string' || !/^(?:\.\/)?assets\/[a-z0-9_./-]+\.(?:png|webp)$/i.test(url)) return [];
      const assetUrl = String(url).replace(/^\.\//, '');
      return [{
        url: assetUrl,
        pos,
        layerName: pos === 'front' ? 'animal-front' : 'animal-back',
        role: pos === 'front' ? 'animalFront' : 'animalBack',
        paletteColorKey: kindEntry?.partColors?.[pos] === 'pattern' ? 'B' : 'A', // Fallback portrait uses saved inherited trim B for pattern-colored parts when the live fur hook is unavailable.
        furColorMode: kindEntry?.partColors?.[pos] || 'base', // Normal runtime still resolves each part's exact inherited color, independent of B.
        ax: 0, ay: 0, sx: 1, sy: 1, xformPreset: 'B',
      }];
    });
  }
  function hideChoices(inventory) {
    const api = window.AnimalHides;
    if (!api?.groupsFor) return [];
    const results = []; // One row per exact full-genotype inventory stack, not one row per species or rarity tier.
    for (const [key, total] of Object.entries(inventory || {})) {
      if (!api.isHide?.(key) || !(Number(total) > 0)) continue;
      for (const group of api.groupsFor(key, total) || []) {
        const furHood = fromHide(group.hideRecord);
        if (!furHood || !group.count) continue; // Legacy hides without original coats cannot invent a genotype.
        results.push({ key, variant: group.variant, count: group.count, stars: group.stars, record: group.hideRecord, furHood });
      }
    }
    return results;
  }
  function closePanel() {
    if (closeKeyHandler) window.removeEventListener('keydown', closeKeyHandler, true); // Reopening the loom must not accumulate old Escape handlers.
    closeKeyHandler = null;
    activePanel?.remove();
    activePanel = null;
  }
  function openLoom(deps, options = {}) {
    if (!deps?.inventory || !deps.getPackClothing?.() || !window.AnimalHides?.consume) {
      deps?.showToast?.('Hide inventory or Pack clothing is not ready.', false);
      return false;
    }
    closePanel();
    // The ordinary fur-lined recipe does not depend on the optional trophy-hood species manifest.
    const overlay = document.createElement('div');
    overlay.className = 'furhood-overlay';
    overlay.setAttribute?.('data-ctrl-panel', ''); // ControllerUI routes the remappable Cancel and Open Menu actions to this modal.
    overlay.innerHTML = '<section class="furhood-dialog" role="dialog" aria-modal="true" aria-label="Loom leatherworking">' +
      '<header><h2>Leatherworking · Fur Hoods</h2><button data-action="close" data-ctrl-cancel type="button" aria-label="Close leatherworking">✕</button></header>' +
      '<nav><button data-action="cloth">Cloth weaving</button><button class="selected" disabled>Leatherworking</button></nav>' +
      '<div class="furhood-layout"><div class="furhood-fields">' +
      '<label>Hood style<select data-field="hood-kind"><option value="fur_lined_hood">Fur-lined Hood</option><option value="fur_hood">Species Fur Hood (trophy)</option></select></label>' +
      '<label data-dye-row>Hood fabric dye<select data-field="dye"></select></label>' +
      '<label>Choose an individual hide from your pack<select data-field="hide"></select></label>' +
      '<p class="furhood-help">Fur-lined Hood: dye the simple hood fabric; the trim takes only the selected hide\'s genotype base color. No species unlock or species-specific art. The older trophy Fur Hood still uses full hide markings and requires its species unlock.</p>' +
      '</div><aside class="furhood-preview-card" aria-label="Leatherworking preview">' +
      '<div class="furhood-preview-title"><h3>Preview</h3><button data-action="view" type="button">View behind</button></div>' +
      '<div class="furhood-preview"><img data-view="preview" alt="Hood preview, front view" hidden><span class="furhood-preview-message" data-view="message" role="status">Rendering preview…</span></div>' +
      '<div class="furhood-unlock"><button data-action="unlock" type="button">Unlock species · 2 Motes</button></div>' +
      '<div class="furhood-row"><button data-action="craft" type="button">Craft fur hood</button></div>' +
      '<output data-field="status" aria-live="polite"></output>' +
      '</aside></div></section>';
    const style = document.createElement('style');
    style.textContent = '.furhood-overlay{position:fixed;inset:0;z-index:9005;background:#000b;display:grid;place-items:center;padding:12px}' +
      '.furhood-dialog{width:min(860px,100%);max-height:94dvh;overflow:auto;box-sizing:border-box;background:#14201e;color:#f4f5ed;border:1px solid #6d9986;border-radius:13px;padding:15px;font-family:system-ui}' +
      '.furhood-layout{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,.95fr);gap:14px;align-items:start}.furhood-fields,.furhood-preview-card{min-width:0}' +
      '.furhood-preview-card{background:#182923;border:1px solid #436857;border-radius:12px;padding:12px;min-width:0}.furhood-preview-title{display:flex;justify-content:space-between;gap:8px;align-items:center}.furhood-preview-title h3{font-size:13px;text-transform:uppercase;letter-spacing:.4px;margin:0;color:#c2d5c8}' +
      '.furhood-dialog header,.furhood-dialog nav,.furhood-row{display:flex;justify-content:space-between;gap:9px;align-items:center;flex-wrap:wrap}' +
      '.furhood-dialog h2{font-size:19px;margin:0}.furhood-dialog nav{margin:12px 0}.furhood-dialog label{display:block;font-size:13px;font-weight:700}' +
      '.furhood-dialog select{display:block;width:100%;min-height:43px;background:#091713;color:white;border:1px solid #81b09b;border-radius:7px;margin:6px 0;padding:5px}' +
      '.furhood-dialog button{background:#284f40;color:#fff;border:1px solid #699c83;border-radius:8px;min-height:43px;padding:9px 12px}' +
      '.furhood-dialog button.selected{background:#416b54}.furhood-dialog button:disabled{opacity:.6}.furhood-help{font-size:12px;line-height:1.45;color:#c2d5c8}' +
      '.furhood-preview{height:260px;min-width:0;max-width:100%;overflow:hidden;display:grid;place-items:center;box-sizing:border-box;background:#101915;margin:9px 0;border:1px solid #436857;border-radius:10px}' +
      '.furhood-preview img{display:block;width:100%;height:100%;min-width:0;max-width:100%;max-height:100%;object-fit:contain;image-rendering:pixelated}.furhood-preview-message{font-size:12px;color:#c2d5c8;text-align:center;padding:12px}.furhood-row button{flex:1}.furhood-unlock{margin:8px 0}.furhood-unlock button{width:100%}' +
      '@media(max-width:640px){.furhood-layout{grid-template-columns:minmax(0,1fr)}.furhood-preview{height:clamp(150px,30dvh,230px)}}' +
      '.furhood-dialog [hidden]{display:none!important}.furhood-dialog output{display:block;white-space:pre-wrap;min-height:35px;font-size:12px;color:#c3e4d1;margin-top:7px}';
    overlay.appendChild(style);
    document.body.appendChild(overlay);
    activePanel = overlay;
    const select = overlay.querySelector('[data-field="hide"]');
    const kindSelect = overlay.querySelector('[data-field="hood-kind"]'); // Selects the new color-only trim recipe versus the original species-art trophy hood.
    const dyeSelect = overlay.querySelector('[data-field="dye"]'); // Ordinary owned fabric dye colors only the simplehood sprite, never its fur trim.
    window.DyeSystem?.ensureCollection?.();
    const dyes = (window.DyeSystem?.getCatalog?.() || []).filter(dye => (dye.group || 'cloth') === 'cloth' && window.DyeSystem?.owns?.(dye.id) && colorHex(dye.hex)); // No new dye unlock or special recipe is introduced.
    for (const dye of dyes) {
      const option = document.createElement('option');
      option.value = dye.id;
      option.textContent = dye.label;
      dyeSelect.appendChild(option);
    }
    const isLined = () => kindSelect.value === 'fur_lined_hood';
    const selectedDye = () => dyes.find(dye => dye.id === dyeSelect.value) || null;
    const status = overlay.querySelector('[data-field="status"]');
    const previewImage = overlay.querySelector('[data-view="preview"]'); // Fixed-size contained image of the actual shared clothing renderer output.
    const previewMessage = overlay.querySelector('[data-view="message"]'); // In-panel empty/loading/error feedback, visible even on mobile.
    const craftButton = overlay.querySelector('[data-action="craft"]'); // Disabled until the selected hide's animal species is learned.
    const unlockButton = overlay.querySelector('[data-action="unlock"]'); // Purchases the selected species node through the existing Mastery API.
    const choices = hideChoices(deps.inventory); // Recomputed after a craft so one-of-a-kind hides cannot be selected twice.
    registerSpeciesUnlocks(choices.map(choice => choice.furHood.kind)); // Include future hide species missing from the original artwork manifest.
    let view = 'front'; // Shared with the View Behind button while this overlay is open.
    let revision = 0; // Rejects late async render completions after hide switching or panel close.
    const chosen = () => choices[Number(select.value)] || null;
    const recipeKind = () => isLined() ? 'fur_lined_hood' : HOOD_ID; // Passed to the normal cosmetic and icon compositors.
    const unlockStatus = choice => {
      const kind = choice?.furHood?.kind; // The exact selected hide species controls both the visible button and authoritative craft check.
      overlay.querySelector('[data-dye-row]').hidden = !isLined();
      craftButton.textContent = isLined() ? 'Craft fur-lined hood' : 'Craft species fur hood';
      craftButton.disabled = !kind || (isLined() ? !selectedDye() || !trimColorNameFor(choice?.record) : !hasSpeciesUnlock(kind));
      unlockButton.hidden = isLined() || !kind || hasSpeciesUnlock(kind);
      if (isLined()) return selectedDye() ? 'No species unlock required.' : 'Unlock at least one ordinary cloth dye to color the fabric.';
      if (!kind) return '';
      registerSpeciesUnlocks([kind]);
      const id = speciesUnlockId(kind);
      const verdict = window.CraftingMasterySystem?.canPurchase?.(id);
      unlockButton.textContent = 'Unlock ' + speciesName(kind) + ' Fur Hoods · ' + SPECIES_UNLOCK_COST + ' Motes';
      unlockButton.disabled = !verdict?.ok;
      return hasSpeciesUnlock(kind) ? 'Species recipe unlocked in this world.' : 'Species recipe locked · ' + (verdict?.reason || 'Crafting Mastery is unavailable.');
    };
    const refresh = async () => {
      const choice = chosen(), request = ++revision;
      previewImage.hidden = true; // An old hood cannot remain onscreen while another hide or dye is rendering.
      previewImage.removeAttribute('src');
      previewMessage.hidden = false;
      previewMessage.textContent = 'Rendering preview…';
      const recipeStatus = unlockStatus(choice); // Recomputed for every selected hide and after a Mote purchase.
      if (!choice) { status.textContent = 'No saved-genotype hides in Pack. Legacy hides without genotype cannot be used.'; previewMessage.textContent = 'Choose a genotype-bearing hide to preview its hood.'; return; }
      const details = choice.furHood;
      const furTrimColorName = trimColorNameFor(choice.record); // Selected full-genotype hide provides exactly one persisted trim color name.
      status.textContent = isLined()
        ? choice.count + ' available · ' + (choice.stars || '?') + '★ · ' + (furTrimColorName || 'Unknown coat') + ' fur trim · cloth dye: ' + (selectedDye()?.label || 'None') + '\n' + recipeStatus
        : choice.count + ' available · ' + (choice.stars || '?') + '★ · ' + details.baseColor + ' base coat · ' + (details.appearance?.patterns?.length || 0) + ' expressed markings\\n' + recipeStatus;
      try {
        if (!isLined()) await ensureManifest(); // Only species trophy hoods need the animal-part manifest.
        const rendered = await window.ClothingWeavingSystem?.renderClothingLayers?.(recipeKind(), {
          primaryHex: isLined() ? selectedDye()?.hex : details.baseColor,
          secondaryHex: isLined() ? trimHexForName(furTrimColorName) : details.baseColor,
          furTrimColorName: isLined() ? furTrimColorName : null,
          furHood: isLined() ? null : details, view,
        });
        if (request !== revision || activePanel !== overlay) return;
        if (!rendered?.canvas) { previewMessage.textContent = 'No sprite preview is available for this hood.'; return; }
        previewImage.src = rendered.canvas.toDataURL('image/png'); // The display image has CSS dimensions independent of the source canvas size.
        previewImage.alt = (isLined() ? 'Fur-lined hood' : 'Species fur hood') + ' · ' + view + ' view';
        previewImage.hidden = false;
        previewMessage.hidden = true;
        lastError = null;
      } catch (error) {
        lastError = String(error?.message || error);
        if (request === revision && activePanel === overlay) {
          status.textContent += '\nPreview: ' + lastError;
          previewMessage.textContent = 'Preview unavailable; crafting still uses the selected settings.';
        }
      }
    };
    choices.forEach((choice, index) => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = choice.furHood.kind + ' · ' + choice.furHood.baseColor + ' · ' + (choice.stars || '?') + '★ · x' + choice.count;
      select.appendChild(option);
    });
    select.onchange = refresh;
    kindSelect.onchange = refresh;
    dyeSelect.onchange = refresh;
    window.GameChoicePalette?.bindDye(dyeSelect,{title:'Hood fabric dye'});
    overlay.querySelector('[data-action="close"]').onclick = closePanel;
    closeKeyHandler = event => { // Keyboard Escape and the ControllerUI fallback both close this modal before gameplay can use the same press.
      if (event.key !== 'Escape' || activePanel !== overlay) return;
      event.preventDefault();
      event.stopImmediatePropagation?.();
      closePanel();
    };
    window.addEventListener('keydown', closeKeyHandler, true);
    overlay.querySelector('[data-action="cloth"]').onclick = () => {
      closePanel();
      window.ClothingWeavingSystem?.openLoom?.(null, options);
    };
    overlay.querySelector('[data-action="view"]').onclick = event => {
      view = view === 'front' ? 'behind' : 'front';
      event.target.textContent = view === 'front' ? 'View behind' : 'View front';
      refresh();
    };
    unlockButton.onclick = () => {
      const kind = chosen()?.furHood?.kind; // Selecting a different hide never purchases the previous species accidentally.
      const id = speciesUnlockId(kind);
      if (!id) return;
      registerSpeciesUnlocks([kind]);
      const mastery = window.CraftingMasterySystem;
      const verdict = mastery?.canPurchase?.(id);
      if (!verdict?.ok) { status.textContent = verdict?.reason || 'Crafting Mastery is unavailable.'; return; }
      if (mastery.purchaseRank(id)) refresh();
      else status.textContent = 'Could not save the fur-hood species unlock.';
    };
    craftButton.onclick = async () => {
      if (!isLined()) await ensureManifest(); // Genetic trim needs no species-specific art/manifest; trophy hoods still load it.
      if (activePanel !== overlay) return; // Ignore a craft click whose overlay was closed while the manifest was loading.
      const choice = chosen();
      const current = choice && hideChoices(deps.inventory).find(x => x.key === choice.key && x.variant === choice.variant);
      const pack = deps.getPackClothing?.();
      if (!current || !Array.isArray(pack)) {
        status.textContent = 'Hide is no longer available. Reopen Leatherworking to refresh inventory.';
        return;
      }
      const lined = isLined(); // Recipe choice is checked again when spending a hide, not trusted from the button's previous disabled state.
      const dye = selectedDye();
      const trimName = trimColorNameFor(current.record);
      if (lined && (!dye || !trimName)) {
        status.textContent = 'Choose an available fabric dye and a hide with a recognized genotype base color.';
        return;
      }
      if (!lined && !hasSpeciesUnlock(current.furHood.kind)) {
        status.textContent = speciesName(current.furHood.kind) + ' fur hoods are locked. Unlock this species with 2 Motes of Craft first.';
        unlockStatus(current); // Fail closed even if this button was enabled before the player changed worlds.
        return;
      }
      const source = current.record;
      const consumed = window.AnimalHides.consume(choice.key, 1, 'pack', source.sellPrice, Number(deps.inventory[choice.key]), choice.variant);
      if (!consumed.ok || !consumed.records?.length) { status.textContent = 'Hide was not consumed; inventory changed.'; return; }
      deps.inventory[choice.key] = Math.max(0, Number(deps.inventory[choice.key]) - 1);
      deps.clampInventoryStack?.(choice.key);
      const coat = fromHide(consumed.records[0]);
      const uid = 'gcloth_fur_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
      const sourceName = coat.kind.replace(/-/g, ' ');
      const naturalTrimHex = colorForRole(coat, 'trim') || coat.baseColor; // Save the resolved natural trim to B for older dye/portrait consumers; live rendering always re-resolves from the unchanged genotype.
      const entry = lined ? {
        uid, cosmeticId: 'fur_lined_hood#loom:' + uid, baseCosmeticId: 'fur_lined_hood', slot: 'hood',
        label: trimName + ' Fur-lined Hood', baseLabel: 'Fur-lined Hood',
        description: 'Leatherworked fur trim in ' + trimName + ' from a naturally colored hide; the simple hood fabric can be redyed.',
        colorA: window.DyeSystem.toClothingColor(dye), colorB: null, colorC: null,
        articleDyeIds: [dye.id], dyeable: true,
        sellPrice: Math.max(1, Math.round(Number(source.sellPrice) * 1.5)),
        qualityStars: source.stars || 1, weaveMaterial: 'light', weightUnits: 2,
        weaving: null, furTrimColorName: trimName, craftedAt: Date.now(),
      } : {
        uid, cosmeticId: HOOD_ID + '#loom:' + uid, baseCosmeticId: HOOD_ID, slot: 'hood',
        label: (current.furHood.veteranAdjective ? current.furHood.veteranAdjective+' ' : '') + sourceName + ' Fur Hood', baseLabel: 'Fur Hood',
        description: 'Leatherworked from one ' + sourceName + ' hide. Natural coat and original inherited markings cannot be dyed.',
        colorA: { hex: coat.baseColor, label: 'Natural coat' },
        colorB: { hex: naturalTrimHex, label: 'Inherited fur trim' },
        colorC: null, articleDyeIds: [], dyeable: false,
        sellPrice: Math.max(1, Math.round(Number(source.sellPrice) * 1.5)),
        qualityStars: source.stars || 1, weaveMaterial: 'light', weightUnits: 2,
        weaving: null, furHood: coat, craftedAt: Date.now(),
      };
      pack.push(entry);
      lastCraft = lined
        ? { uid, style: 'fur_lined_hood', stars: entry.qualityStars, fabricDye: dye.id, furTrimColorName: trimName }
        : { uid, sourceKey: choice.key, sourceKind: coat.kind, stars: entry.qualityStars, baseColor: coat.baseColor, trimColor: naturalTrimHex }; // Mobile debug distinguishes base/trim pigmentation without opening devtools.
      deps.saveMemberWorldData?.();
      deps.buildInventoryGrid?.();
      window.EquipmentPanel?.buildPackClothingSection?.();
      deps.showToast?.('Crafted ' + entry.label + '; added to Pack.', true);
      closePanel();
      openLoom(deps, options);
    };
    overlay.addEventListener('pointerdown', event => { if (event.target === overlay) closePanel(); });
    refresh();
    return true;
  }
  function debugSnapshot() {
    return {
      manifestLoaded: manifest !== fallbackManifest,
      species: Object.keys(manifest.species || {}),
      speciesUnlockCost: SPECIES_UNLOCK_COST,
      speciesUnlocks: Object.keys(manifest.species || {}).map(kind => ({ kind, id: speciesUnlockId(kind), unlocked: hasSpeciesUnlock(kind) })), // Copyable on-device evidence of world-specific species progress.
      leatherworkingOpen: !!activePanel?.isConnected,
      lastCraft: copy(lastCraft), lastError,
      latestChange: 'Leatherworking has a contained, responsive clothing-renderer preview; controller Cancel/Menu and keyboard Escape close its dedicated dialog.',
    };
  }
  window.FurHoodLeatherworking = Object.freeze({
    trimHexForName, trimColorNameFor, SPECIES_UNLOCK_COST, speciesUnlockId, registerSpeciesUnlocks, hasSpeciesUnlock, ensureManifest, isPendingAsset, fromHide, expressedGenes, patternColorFor, colorForRole, protectedColorsFor, normalizeExclusions, isProtectedSourcePixel, restoreProtectedPixels, preserveProtectedColors, recolorAnimalPart, markingsFor, specialPartsFor, orderLayersForView, hideChoices, openLoom, closePanel, debugSnapshot,
  });
  ensureManifest().then(() => registerSpeciesUnlocks()); // If the manifest loads after Mastery, register all known species immediately.
  if (document.readyState === 'loading') document.addEventListener?.('DOMContentLoaded', () => registerSpeciesUnlocks(), { once: true }); // Covers normal boot, where Mastery loads after this module.
})();
