#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
class Media {
  constructor(){this.paused=true;this._volume=1;this.starts=0;}
  get volume(){return this._volume;}
  set volume(v){this._volume=v;}
  play(){this.paused=false;this.starts++;return Promise.resolve();}
  pause(){this.paused=true;}
}
class Context {
  constructor(){this.state='running';this.currentTime=0;this.destination={};this.resumes=0;this.suspends=0;}
  createGain(){return {gain:{value:1},connect(){}};}
  addEventListener(){}
  suspend(){this.suspends++;this.state='suspended';return Promise.resolve();}
  resume(){this.resumes++;this.state='running';return Promise.resolve();}
}
let stops=0,restores=0;
const sandbox={HTMLMediaElement:Media,AudioContext:Context,WeakRef,localStorage:{getItem:()=>null},document:{readyState:'loading',addEventListener(){}},addEventListener(){},Music:{beginQuietLoading(opts){assert.equal(opts.areaLoad,true);return ()=>restores++;}},AudioSystem:{stopWorldAudioForLoading(){stops++;}}};
sandbox.window=sandbox;
vm.runInNewContext(fs.readFileSync('docs/js/audio-mix.js','utf8'),sandbox);
(async()=>{
  const mix=sandbox.HobunjiAudioMix, audio=new Media(), ctx=new sandbox.AudioContext();
  await audio.play();
  mix.setAreaLoading(12);
  assert.equal(audio.paused,true);
  assert.equal(ctx.state,'suspended');
  await audio.play();
  await ctx.resume();
  assert.equal(audio.starts,1,'no native playback during loading');
  assert.equal(ctx.resumes,0,'no context wake during loading');
  assert.equal(mix.debug().suppressedLoadingPlays,1);
  mix.setAreaLoading(13);
  assert.equal(stops,1,'replacement generation stays asleep without restarting owners');
  assert.equal(restores,0);
  mix.setAreaLoading(0);
  assert.equal(restores,1);
  assert.equal(ctx.state,'running');
  assert.equal(ctx.resumes,1);
  assert.equal(audio.paused,true,'old one-shot is not replayed');
  await audio.play();
  assert.equal(audio.starts,2,'native playback resumes after loader');
  assert.equal(mix.settings.master,1,'sleep does not mutate the user mix');
  console.log('Area audio sleep and generation handoff passed.');
})().catch(err=>{console.error(err);process.exit(1);});
