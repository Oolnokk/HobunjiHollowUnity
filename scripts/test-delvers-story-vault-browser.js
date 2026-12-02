#!/usr/bin/env node
'use strict';
// Real story-vault smoke: no mocked Three.js, fracture solver, image decoder or shaft connector.
const assert=require('node:assert/strict'),fs=require('node:fs');
let chromium;try{({chromium}=require('playwright'));}catch(error){if(error.code==='MODULE_NOT_FOUND'){console.log('skip: playwright unavailable');process.exit(0);}throw error;}
const URL=process.env.HOBUNJI_TEST_URL||'http://127.0.0.1:8000/index.html?skipIntro=1';
(async()=>{
  const browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:800,height:600}}),logs=[];
  try{
    for(const [url,file] of Object.entries({
      'https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js':'three/build/three.min.js',
      'https://unpkg.com/three@0.128.0/build/three.min.js':'three/build/three.min.js',
      'https://unpkg.com/three@0.128.0/examples/js/controls/TransformControls.js':'three/examples/js/controls/TransformControls.js',
      'https://unpkg.com/three@0.128.0/examples/js/controls/OrbitControls.js':'three/examples/js/controls/OrbitControls.js',
      'https://unpkg.com/three@0.128.0/examples/js/loaders/GLTFLoader.js':'three/examples/js/loaders/GLTFLoader.js',
      'https://unpkg.com/three@0.128.0/examples/js/exporters/GLTFExporter.js':'three/examples/js/exporters/GLTFExporter.js',
    }))await page.route(url,route=>route.fulfill({contentType:'application/javascript',body:fs.readFileSync(require.resolve(file))}));
    page.on('pageerror',error=>logs.push('pageerror: '+error.message));
    page.on('console',entry=>{if(entry.type()==='error'||entry.type()==='warning'){logs.push(entry.type()+': '+entry.text());if(logs.length>100)logs.shift();}});
    await page.addInitScript(()=>{
      window.__hobunjiPlayerProfile={
        playerId:'vault-browser-player',characterId:'vault-browser-character',
        worldId:'vault-browser-world',worldLabel:'Vault Browser',
        worldOwnerCharacterId:'vault-browser-character',isWorldOwner:true,
        nickname:'Vault Browser',farmhandPermissions:{},
        appearance:{speciesId:'mao-ao',gender:'male',cosmetics:{}},
        equippedCosmetics:[],appliedDyes:{},nonGearInventory:{},
        packClothing:[],npcRelationships:{},questProgress:{},isNewWorld:false,
      };
      localStorage.setItem('hobunjiOpeningStory.v1:vault-browser-world','complete');
      localStorage.setItem('hobunjiOpeningStory.v1:vault-browser-world:farm-tour','complete');
      localStorage.setItem('hobunjiDevMode','1');
      localStorage.setItem('hobunjiRuinDebugBadge','1');
    });
    await page.goto(URL,{waitUntil:'domcontentloaded',timeout:30000});
    await page.waitForFunction(()=>window.__hobunjiGameStarted===true&&window.DevRandomRuin?.generateStoryVault&&window.DelversGuild,
      null,{timeout:120000});
    await page.waitForFunction(()=>window.GridTileAccessors?.getCurrentArea?.()==='interior',null,{timeout:120000});
    await page.evaluate(()=>window.HobunjiTitleScreen?.start?.());
    await page.waitForFunction(()=>!window.HobunjiTitleScreen?.isActive?.(),null,{timeout:15000});
    const entered=await page.evaluate(async()=>{
      // Only the quest eligibility gate is substituted; the entire map build is real.
      window.DelversGuild={...window.DelversGuild,hasTalisman:()=>true,vaultPhase:()=>'search'};
      return window.DevRandomRuin.generateStoryVault();
    });
    assert.equal(entered,true,'actual story vault failed to enter');
    await page.waitForFunction(()=>window.DevRandomRuin.getState()?.storyVault?.decalReady===true,null,{timeout:30000});
    const actual=await page.evaluate(()=>{
      const api=window.DevRandomRuin,state=api.getState(),context=api.getRuntimeContext();
      const prints=[],heaps=[],materials=new Map();
      context.root.traverse(node=>{
        if(node.userData.footprintSide){
          const side=node.userData.footprintSide,material=node.children[0].material;
          materials.set(side,material);
          prints.push({side,x:node.position.x,z:node.position.z,yaw:node.rotation.y});
        }
        if(node.userData.ancientBreach){
          const b=node.geometry.boundingBox,p=node.position;
          heaps.push({minX:p.x+b.min.x,maxX:p.x+b.max.x,minY:b.min.y,maxY:b.max.y,
            count:node.geometry.attributes.position.count,finite:Array.from(node.geometry.attributes.position.array).every(Number.isFinite)});
        }
      });
      const masks=Object.fromEntries([...materials].map(([side,material])=>{
        const canvas=material.map.image,pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
        let opaque=0,clear=0;for(let i=3;i<pixels.length;i+=4){if(pixels[i]>0)opaque++;else clear++;}
        return [side,{width:canvas.width,height:canvas.height,opaque,clear,opacity:material.opacity}];
      }));
      const blocked=[];for(let z=6.45;z<=26.9;z+=.1)for(const x of [5.9,6.18,6.5,6.81,7.09])
        if(window.DynamicSurfaces.blockerAt(x,z,{scope:context.floorScope,worldY:0,radius:.28,actorHeight:1.25}))blocked.push([x,z]);
      return {vault:state.storyVault,shaft:state.shaftConnection,prints,heaps,masks,blocked,
        area:window.GridTileAccessors.getCurrentArea(),controls:api.getInteractionControls().filter(c=>c.kind==='story-vault-pedestal').length};
    });
    assert.equal(actual.area,'map_i_dev_random_ruin');
    assert.equal(actual.vault.visuals.breach.fallback,false,JSON.stringify(actual.vault.visuals.breach));
    assert.equal(actual.heaps.length,4);
    assert(actual.heaps.every(h=>h.finite&&h.count>36&&h.maxY<=.70001&&(h.maxX<5.62||h.minX>7.37)),JSON.stringify(actual.heaps));
    assert.equal(actual.prints.length,66);
    for(const [i,p] of actual.prints.entries())assert.equal(p.side,i%2===0?'left':'right');
    for(const side of ['left','right']){
      const m=actual.masks[side];
      assert(m.width===100&&m.height===100&&m.opaque>0&&m.clear>0&&m.opacity>0,JSON.stringify(m));
    }
    assert.equal(actual.vault.visuals.wallPatterns,false);
    assert.equal(actual.controls,1);assert(actual.shaft?.physical);
    assert.deepEqual(actual.blocked,[],'real movement blockers must leave the entire approach open');
    await page.evaluate(()=>window.DevRandomRuin.leave());
    await page.waitForFunction(()=>!window.DevRandomRuin.getRuntimeContext(),null,{timeout:30000});
    assert.equal(await page.locator('#devRandomRuinGeneratorFrame').count(),0,'exit must release the hidden fracture generator');
    console.log('Story vault: real V50 breach geometry, both PNG masks, physical shaft, clear approach and teardown passed.');
  }catch(error){
    console.error('Vault diagnostics:',await page.evaluate(()=>({state:window.DevRandomRuin?.getState?.()?.storyVault,
      progress:window.DevRandomRuin?.getGenerationProgress?.()})).catch(()=>null));
    console.error(logs.slice(-25).join('\n'));throw error;
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
