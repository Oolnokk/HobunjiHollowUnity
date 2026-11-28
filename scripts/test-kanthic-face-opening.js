'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const win={};vm.runInNewContext(fs.readFileSync('docs/js/beard-hood-cutout.js','utf8'),{window:win});
const api=win.PortraitBeardHoodCutout,N=api.SIZE,rgba=new Uint8Array(N*N*4);
for(let y=30;y<160;y++)for(let x=40;x<160;x++)if(x<75||x>125||y<65||y>123)rgba[(y*N+x)*4+3]=255;
const mask=api.hoodOpeningPixels(rgba);
assert.equal(mask[94*N+100],1,'central face opening is filled');
assert.equal(mask[50*N+100],0,'hood material is never filled');
assert.equal(mask[94*N+10],0,'outer transparency is never filled');
assert.equal(api.hoodOpeningPixels(new Uint8Array(rgba.length)).some(Boolean),false,'empty artwork never glows');
const fog=fs.readFileSync('docs/js/cloud-forest-fog.js','utf8');
const m=fog.match(/KANTHIC_FACE_GLOW_FULL=([\d.]+),KANTHIC_FACE_GLOW_END=([\d.]+)[\s\S]*?KANTHIC_FACE_LIGHT_FULL=([\d.]+),KANTHIC_FACE_LIGHT_END=([\d.]+)/);
assert(m);assert(+m[2]>+m[4]&&+m[4]>+m[3]&&+m[2]>+m[1]);
const specialWindow={PortraitBeardHoodCutout:api,DevRandomRuin:{getRuntimeContext:()=>({lichColor:'#123456'})}};
vm.runInNewContext(fs.readFileSync('docs/js/combat/combat-special-liches.js','utf8'),{window:specialWindow});
const lich=specialWindow.SpecialHarlyaoLiches;
function canvasFor(data){return {width:N,height:N,getContext:()=>({getImageData:()=>({data}),putImageData(){}})};}
(async()=>{
  const hood=await lich.prepareKanthicFace({hood:{layers:[{}]}},{lichType:'kanthic'},async(p,opts)=>{
    assert.equal(opts.kanthicFaceMask,'hood');return canvasFor(new Uint8Array(rgba));
  });
  assert.equal(hood.kind,'hood');assert.equal(hood.rgb.join(','),'18,52,86');
  const eyePixels=new Uint8Array(rgba.length);eyePixels[(94*N+90)*4+3]=255;eyePixels[(94*N+110)*4+3]=255;
  const eyes=await lich.prepareKanthicFace({hood:{layers:[]}},{lichType:'kanthic',specialLichId:'imlao',appearance:{bodyColors:{C:{hex:'#abcdef'}}}},async(p,opts)=>{
    assert.equal(opts.kanthicFaceMask,'eyes');assert.equal(p.eyes.layers.length,1);assert.equal(p.eyes.layers[0].pixelDyeOnly,true);
    return canvasFor(eyePixels);
  });
  assert.equal(eyes.kind,'eyes');assert.equal(eyes.rgb.join(','),'171,205,239');
  assert.equal(eyePixels[(94*N+100)*4+3],0,'no skull pixels are added between the eyes');
  assert.equal(await lich.prepareKanthicFace({}, {lichType:'hronal'},()=>{throw Error('unrelated lich')}),null);
  console.log('Kanthic hood, Imlao eye mask and separate proximity ranges passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
