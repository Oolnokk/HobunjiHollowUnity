#!/usr/bin/env node
'use strict';
// Real story-vault smoke: no mocked Three.js, fracture solver, image decoder or root growth.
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
    // Corrupted roots grow last, after entry; the vault is already playable while they do.
    await page.waitForFunction(()=>window.DevRandomRuin.getState()?.storyVault?.visuals?.breach?.roots?.state!=='pending',null,{timeout:300000});
    const actual=await page.evaluate(()=>{
      const api=window.DevRandomRuin,state=api.getState(),context=api.getRuntimeContext();
      const prints=[],heaps=[],materials=new Map();
      context.root.traverse(node=>{
        if(node.userData.footprintSide){
          const side=node.userData.footprintSide,material=node.children[0].material;
          materials.set(side,material);
          prints.push({side,x:node.position.x,z:node.position.z,yaw:node.rotation.y});
        }
        if(node.userData.ancientBreach&&node.parent===context.root){ // The real torn halves, not root-growth stand-ins; world space (pillars lean).
          const b=new THREE.Box3().setFromObject(node);
          heaps.push({name:node.name,minX:b.min.x,maxX:b.max.x,minY:b.min.y,maxY:b.max.y,
            count:node.geometry.attributes.position.count,finite:Array.from(node.geometry.attributes.position.array).every(Number.isFinite)});
        }
      });
      const masks=Object.fromEntries([...materials].map(([side,material])=>{
        const image=material.map.image,canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height; // Same-origin here, so readable.
        const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
        let opaque=0,clear=0;for(let i=3;i<pixels.length;i+=4){if(pixels[i]>0)opaque++;else clear++;}
        return [side,{width:canvas.width,height:canvas.height,opaque,clear,opacity:material.opacity}];
      }));
      const blocked=[];for(let z=6.45;z<=26.9;z+=.1)for(const x of [6.18,6.5,6.81]) // The torn door narrows the way to the trail itself.
        if(window.DynamicSurfaces.blockerAt(x,z,{scope:context.floorScope,worldY:0,radius:.28,actorHeight:1.25}))blocked.push([x,z]);
      let rootMeshes=0,rootMaterials=new Set();
      context.root.getObjectByName('story_vault_door_roots')?.traverse(node=>{if(node.isMesh&&node.visible){rootMeshes++;rootMaterials.add(node.material?.name);}});
      return {vault:state.storyVault,shaft:state.shaftConnection,prints,heaps,masks,blocked,rootMeshes,rootMaterials:[...rootMaterials],
        area:window.GridTileAccessors.getCurrentArea(),controls:api.getInteractionControls().map(c=>c.kind)};
    });
    assert.equal(actual.area,'map_i_dev_random_ruin');
    assert.equal(actual.vault.visuals.breach.fallback,false,JSON.stringify(actual.vault.visuals.breach));
    assert.equal(actual.heaps.length,6,'two torn door halves and four cracked pillar halves');
    assert(actual.heaps.every(h=>h.finite&&h.count>36&&h.maxY>2.8&&(h.maxX<=5.83||h.minX>=7.17)),JSON.stringify(actual.heaps));
    for(const p of actual.prints)assert(actual.heaps.every(h=>p.x<h.minX-.05||p.x>h.maxX+.05),'footprints stay visible beside the torn stone');
    assert.equal(actual.vault.visuals.breach.roots.state,'ready',JSON.stringify(actual.vault.visuals.breach.roots));
    assert(actual.rootMeshes>0&&actual.rootMaterials.every(name=>name==='corrupted_roots_shared'),JSON.stringify(actual.rootMaterials));
    assert.equal(actual.prints.length,66);
    for(const [i,p] of actual.prints.entries())assert.equal(p.side,i%2===0?'left':'right');
    for(const side of ['left','right']){
      const m=actual.masks[side];
      assert(m.width===100&&m.height===100&&m.opaque>0&&m.clear>0&&m.opacity>0,JSON.stringify(m));
    }
    assert.equal(actual.vault.visuals.wallPatterns,false);
    assert.equal(actual.controls.join(),'story-vault-pedestal,exit');assert(!actual.shaft,'the vault is one sealed hall');
    assert.deepEqual(actual.blocked,[],'real movement blockers must leave the entire approach open');
    await page.evaluate(()=>window.DevRandomRuin.leave());
    await page.waitForFunction(()=>!window.DevRandomRuin.getRuntimeContext(),null,{timeout:30000});
    assert.equal(await page.locator('#devRandomRuinGeneratorFrame').count(),0,'exit must release the hidden fracture generator');
    console.log('Story vault: real V50 torn door and cracked pillars, both PNG masks, corrupted roots, clear aisle and teardown passed.');
  }catch(error){
    console.error('Vault diagnostics:',await page.evaluate(()=>({state:window.DevRandomRuin?.getState?.()?.storyVault,
      progress:window.DevRandomRuin?.getGenerationProgress?.()})).catch(()=>null));
    console.error(logs.slice(-25).join('\n'));throw error;
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
