#!/usr/bin/env node
'use strict';
// Runs the real clothing fit editor, game portrait renderer, and Three.js shell in Chromium.
// Unlike structural unit tests, this checks that the selected Tletingan Fine Hood actually builds.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
let chromium;
try{({chromium}=require('playwright'));}catch(error){
  if(error.code!=='MODULE_NOT_FOUND')throw error;
  console.log('skip: playwright unavailable');
  process.exit(0);
}
const root=path.resolve(__dirname,'..'); // Uses shipping docs/config and PNGs, never substitute test assets.
const threeFile=path.join(root,'node_modules/three/build/three.min.js');
const statusErrors=[]; // Captures readable errors for mobile-style diagnostics in CI.
let origin='';
const server=http.createServer((request,response)=>{
  const uri=new URL(request.url||'/',origin||'http://127.0.0.1');
  let pathname;
  try{pathname=decodeURIComponent(uri.pathname);}catch{response.writeHead(400);response.end();return}
  if(pathname==='/vendor-three.js'){
    if(!fs.existsSync(threeFile)){response.writeHead(404);response.end('Three.js unavailable');return}
    response.setHeader('Content-Type','text/javascript');
    response.end(fs.readFileSync(threeFile));return;
  }
  const filename=path.resolve(root,pathname.replace(/^\/+/,''));
  if(!filename.startsWith(root+path.sep)){response.writeHead(403);response.end();return}
  fs.readFile(filename,(error,bytes)=>{
    if(error){response.writeHead(404);response.end(error.message);return}
    if(pathname==='/docs/tools/clothing-species-fit/index.html'){
      let html=bytes.toString('utf8');
      const oldCdn='https://cdn.jsdelivr.net/npm/three@0.128.0/build/three.min.js';
      const oldDocs='value="https://raw.githubusercontent.com/Oolnokk/HobunjiHollowUnity/main/docs/"';
      assert(html.includes(oldCdn)&&html.includes(oldDocs),'Shipping editor browser bootstrap changed');
      html=html.replace(oldCdn,'/vendor-three.js')
        .replace(oldDocs,'value="'+origin+'/docs/"');
      response.setHeader('Content-Type','text/html');response.end(html);return;
    }
    const ext=path.extname(filename).toLowerCase();
    const mime={'.js':'text/javascript','.txt':'text/plain','.html':'text/html','.json':'application/json',
      '.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml','.css':'text/css'};
    response.setHeader('Content-Type',mime[ext]||'application/octet-stream');
    response.end(bytes);
  });
});
// Small boot fixture uses shipping classic scripts and PNGs, without initializing the world.
async function verifySaveSelectPixels(browser){
  const page=await browser.newPage();
  page.on('pageerror',error=>statusErrors.push('save portrait JS: '+(error.stack||error.message)));
  try{
    await page.route('**/docs/__save-select-pixel-test.html',route=>route.fulfill({
      contentType:'text/html',
      body:`<!doctype html><html><head>
      <script src="config/config.js"></script><script src="config/scratchbones-config.js"></script>
      <script src="js/color-fill.js"></script><script src="js/pixel-work-yield.js"></script>
      <script src="js/portrait-utils.js"></script></head>
      <body data-hobunji-boot-shell="1">
      <script src="js/save-startup-gate.js"></script>
      <script src="js/clothing-weaving-system.js"></script>
      <script src="js/fur-hood-leatherworking.js"></script>
      <script src="js/motif-store.js"></script><script src="js/repo-pattern-library.js"></script>
      </body></html>`
    }));
    await page.goto(origin+'/docs/__save-select-pixel-test.html',{waitUntil:'domcontentloaded'});
    const result=await page.evaluate(async()=>{
      window.setPortraitAssetBase('./assets/');
      const read=async url=>{const response=await fetch(url);if(!response.ok)throw Error(url+' '+response.status);return response.json();};
      // The live loader also initializes species fighters and fallback rules, not just the garment options.
      const cosmetics=await window.loadPortraitCosmetics('./config/');
      for(const id of ['fur_lined_hood','festivalmask_grehlr','festivalmask_gar-wolf'])if(!cosmetics.optionCache.has(id))throw Error('Missing '+id);
      window.loadPortraitCosmetics=async()=>cosmetics; // Reuse the real loaded registry on each card.
      const fighter=window.getPortraitFighters().find(item=>String(item.speciesId).replace(/_/g,'-')==='tletingan'&&item.gender==='male');
      if(!fighter)throw Error('Tletingan male fighter unavailable');
      const none={id:'none',layers:[],tintSlot:null};
      const profile=()=>({fighter,hairFront:none,hairBack:none,hairSide:none,hairSideL:none,eyes:none,upperFace:none,facialHair:none,bodyColors:{}});
      const appearance={speciesId:fighter.speciesId,gender:fighter.gender,bodyColors:{}};
      const hood={uid:'hood',cosmeticId:'fur_lined_hood#loom:hood',baseCosmeticId:'fur_lined_hood',slot:'hood',colorA:{hex:'#775533'}};
      const mask={uid:'mask',cosmeticId:'festivalmask_grehlr',slot:'mask',colorA:{hex:'#885522'},colorB:{hex:'#553311'},colorC:{hex:'#f0dfaa'}};
      const motif=await read('config/patterns/pattern_winding_roots.json');
      const pattern={...motif.settings,repoPatternId:motif.id,motifUrl:motif.motifPng,inkColorHex:'#e8f4ff'};
      const customResponse=await fetch(motif.motifPng);
      const customBlob=await customResponse.blob();
      const customData=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(customBlob);});
      const customMotifId=await window.MotifStore.saveMotif(customData);
      if(!customMotifId)throw Error('Custom motif storage unavailable in Chromium');
      const varnish=window.SCRATCHBONES_CONFIG.game.dyes.catalog.find(d=>d.group==='varnish'&&d.hex);
      if(!varnish)throw Error('Missing authored wood varnish');
      const woodMask={...mask,cosmeticId:'festivalmask_gar-wolf',colorA:{dyeId:varnish.id,hex:varnish.hex},colorC:{hex:'#e8f4ff'}};
      const customPattern={...motif.settings,customMotifId};
      const cases=[
        ['hood-raw','hood',hood],
        ['hood-fur','hood',{...hood,furTrimColorName:'Pale Cream'}],
        ['mask-plain','mask',mask],
        ['mask-woven','mask',{...mask,weaving:{layers:{base:{patterns:[pattern]}}}}],
        ['wood-plain','mask',woodMask],
        ['wood-custom','mask',{...woodMask,weaving:{layers:{trim:{pattern:customPattern}}}}],
        ['wood-repo','mask',{...woodMask,weaving:{layers:{trim:{patternLibraryId:motif.id}}}}],
        ['wood-missing','mask',{...woodMask,weaving:{layers:{trim:{pattern:{...customPattern,customMotifId:'missing-file'}}}}}],
      ];
      localStorage.setItem('hobunjiSaveMeta',JSON.stringify({characters:cases.map(([id,slot,item])=>({id,appearance,gearInventory:{clothing:{[slot]:item}}}))}));
      const raster={}, preparedProfiles={};
      const descriptorCounts={}, traces={};
      const actualRanks=[]; // Observe priority at the actual pixel-work boundary, not just the adapter's requested option.
      const rank=value=>typeof value==='function'?value():value||0;
      const readPixels=window.PixelWorkYield.readCanvasPixels;
      window.PixelWorkYield.readCanvasPixels=(canvas,fallback,options={})=>{
        actualRanks.push(rank(options.priority));
        return readPixels(canvas,fallback,options);
      };
      const processPixels=window.PixelWorkYield.processPixels;
      window.PixelWorkYield.processPixels=(kind,data,args,fallback,options={})=>{
        if(kind.startsWith('weaving-'))actualRanks.push(rank(options.priority));
        return processPixels(kind,data,args,fallback,options);
      };
      await Promise.all(cases.map(async ([id])=>{
        const frame=document.createElement('div');frame.className='sl-char-portrait-wrap';
        const canvas=document.createElement('canvas');canvas.className='sl-portrait-canvas';canvas.dataset.charId=id;
        frame.append(canvas);document.body.append(frame);
        const prepared=profile();preparedProfiles[id]=prepared;
        await window.HobunjiSaveSelectPortraits.render(canvas,prepared,{forceEyesOpen:true});
        const image=frame.querySelector('img');
        if(!image?.src)throw Error('No saved portrait for '+id);
        await image.decode();
        const output=document.createElement('canvas');output.width=200;output.height=200;
        const ctx=output.getContext('2d');ctx.drawImage(image,0,0);
        raster[id]=ctx.getImageData(0,0,200,200).data;
        descriptorCounts[id]=Number(image.dataset.wovenDescriptors);
        traces[id]=JSON.parse(image.dataset.maskTrace);
        frame.remove();
      }));
      const saveRanks=actualRanks.splice(0);
      const customDescriptor=preparedProfiles['wood-custom'].bodyColors.__hobunjiWovenClothing.find(item=>item.slot==='mask');
      const customReference=customDescriptor.weaving.layers.trim.pattern;
      // Cold gameplay bake of the exact same profile must produce identical pixels, at default priority.
      window.ClothingWeavingSystem.__test.clearPatternedCanvases();
      const gameplayCanvas=document.createElement('canvas');gameplayCanvas.width=200;gameplayCanvas.height=200;
      await window.ClothingWeavingSystem.renderProfileWithWovenPatterns(window.renderPortraitProfile,gameplayCanvas,preparedProfiles['mask-woven'],{forceEyesOpen:true});
      const gameplayRaster=gameplayCanvas.getContext('2d').getImageData(0,0,200,200).data;
      const gameplayRanks=actualRanks.slice();
      const differences=(a,b)=>{let count=0;for(let i=0;i<a.length;i+=4){
        if(a[i+3]&&b[i+3]&&(Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2])>12))count++;
      }return count;};
      return{saveRanks,gameplayRanks,gameplayPixelDifferences:differences(raster['mask-woven'],gameplayRaster),customIdPreserved:customReference.customMotifId===customMotifId&&!customReference.motifDataUrl,furPixels:differences(raster['hood-raw'],raster['hood-fur']),maskPixels:differences(raster['mask-plain'],raster['mask-woven']),woodCustomPixels:differences(raster['wood-plain'],raster['wood-custom']),woodRepoPixels:differences(raster['wood-plain'],raster['wood-repo']),missingTrace:traces['wood-missing'],customTrace:traces['wood-custom'],descriptorCounts,
        weaving:window.ClothingWeavingSystem.debugSnapshot().portraitPatterns};
    });
    assert.equal(result.descriptorCounts['hood-fur'],1,'Saved fur trim descriptor present');
    assert.equal(result.descriptorCounts['mask-woven'],1,'Saved mask pattern descriptor present');
    assert(result.furPixels>10,'Natural fur trim must change actual portrait pixels: '+JSON.stringify(result));
    assert(result.maskPixels>10,'Winding Roots motif must change actual mask pixels: '+JSON.stringify(result));
    assert(result.weaving.patternedTintCalls>0,'Weaving must reach the raster tint resolver');
    assert(result.weaving.foregroundBakes>0,'Actual cold save-card raster bakes receive foreground priority');
    assert(result.saveRanks.length>0&&result.saveRanks.every(rank=>rank===3),'Visible portrait passes rank 3 to real readback and worker jobs: '+JSON.stringify(result.saveRanks));
    assert(result.gameplayRanks.length>0&&result.gameplayRanks.every(rank=>rank===0),'Default gameplay raster remains rank 0: '+JSON.stringify(result.gameplayRanks));
    assert.equal(result.gameplayPixelDifferences,0,'Priority must not affect rendered pixels');
    assert(result.customIdPreserved,'Custom motif keeps its compact ID and shares the normal renderer cache key');
    assert.equal(result.customTrace.weavingPriority,3,'Save-select requests foreground priority');
    assert(result.woodCustomPixels>10,'Custom dye motif on the Gar-wolf varnished wood layer must change actual pixels: '+JSON.stringify(result));
    assert(result.woodRepoPixels>10,'Cold repository reference on the varnished wood must resolve: '+JSON.stringify(result));
    assert(result.missingTrace.sources.some(entry=>entry.source==='CUSTOM FILE MISSING'),'Missing custom file is reported instead of silently caching blank art');
    assert(result.customTrace.raster.some(entry=>entry.key.includes('festivalmask_gar-wolf-extras1')),'Actual Gar-wolf varnished wood sprite reaches the rasterizer');
    assert.equal(result.customTrace.mask.dyes[2],'#e8f4ff','Save-card retains the independent Dye C motif ink');
    console.log('PASS: actual save-select fur trim and mask motif pixels',JSON.stringify(result));
  }finally{await page.close();}
}
(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  origin='http://127.0.0.1:'+server.address().port;
  let browser;
  try{
    browser=await chromium.launch({headless:true,args:['--enable-webgl','--use-gl=angle',
      '--use-angle=swiftshader','--enable-unsafe-swiftshader']});
    const page=await browser.newPage({viewport:{width:1200,height:960}});
    page.on('pageerror',error=>statusErrors.push('JS: '+(error.stack||error.message)));
    page.on('console',message=>{if(message.type()==='error')statusErrors.push('console: '+message.text());});
    await page.goto(origin+'/docs/tools/clothing-species-fit/index.html',{waitUntil:'domcontentloaded',timeout:30000});
    await page.waitForFunction(()=>{
      const species=document.getElementById('species');
      const source=document.getElementById('sourceSpecies');
      return [...(species?.options||[])].some(option=>option.value==='tletingan')&&
        [...(source?.options||[])].some(option=>option.value==='tletingan');
    },null,{timeout:90000});
    await page.selectOption('#fitRegion','headwear');
    await page.selectOption('#sourceSpecies','tletingan');
    await page.selectOption('#sourceGender','male');
    await page.selectOption('#species','tletingan');
    await page.selectOption('#gender','male');
    await page.waitForFunction(()=>[...(document.getElementById('garment')?.options||[])]
      .some(option=>option.value==='fine_hood'),null,{timeout:60000});
    await page.selectOption('#garment','fine_hood');
    await page.waitForFunction(()=>{
      const status=document.getElementById('threeStatus')?.textContent||'';
      const layer=document.getElementById('sourceLayerStatus')?.textContent||'';
      return status.includes('canonical game clothing renderer')||
        status.includes('failed:')||status.includes('Runtime load failed')||
        layer.includes('Cannot show target');
    },null,{timeout:120000});
    const result=await page.evaluate(()=>{
      const value=id=>document.getElementById(id)?.textContent||'';
      const stage=document.getElementById('stage');
      const pixels=stage?.getContext('2d')?.getImageData(0,0,stage.width,stage.height)?.data;
      let opaque=0;
      if(pixels)for(let p=3;p<pixels.length;p+=4)if(pixels[p]>0)opaque++;
      return{
        status:value('threeStatus'),match:value('match3DStatus'),sources:value('sourceLayerStatus'),
        debug:value('debug').slice(0,5000),
        stageOpaquePixels:opaque,threeCanvasCount:document.querySelectorAll('#threeHost canvas').length,
        selectedGarment:document.getElementById('garment')?.value,
        target:document.getElementById('species')?.value,
        source:document.getElementById('sourceSpecies')?.value,
      };
    });
    assert.equal(result.selectedGarment,'fine_hood','The selected garment is Fine Hood');
    assert.equal(result.target,'tletingan','Target species is Tletingan');
    assert.equal(result.source,'tletingan','Donor art is Tletingan');
    assert.match(result.status,/canonical game clothing renderer/,
      'The 3D build must use canonical front and behind portrait rendering; '+result.status);
    assert.match(result.match,/Game-matched:/,'2D must inverse-project the very same front canvas as the 3D rig');
    assert.match(result.debug,/2D and 3D shared front texture: current/,
      'Mobile diagnostics must confirm the two views display the same portrait raster');
    assert(result.stageOpaquePixels>100,'The synchronized 2D portrait must have visible pixels');
    assert(result.threeCanvasCount>0,'Three.js must create an actual WebGL preview canvas');
    assert.match(result.debug,/head\.layers\.front \[front\]/, 'The fitted Fine Hood base material is present');
    assert.match(result.debug,/head\.layers\.front_trim \[front\]/, 'The separately authored trim material is present');
    console.log('PASS: real Chromium Tletingan Fine Hood 3D rig, canonical game renderer, headwear layers, and matched 2D pixels');
    await verifySaveSelectPixels(browser);
  }catch(error){
    console.error('Browser errors:',statusErrors.slice(-15).join('\n'));
    throw error;
  }finally{
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
  }
})().catch(error=>{console.error(error);process.exitCode=1});
