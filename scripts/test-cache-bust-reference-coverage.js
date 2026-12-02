#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'); // Production checker is the test input.
const fixture=fs.mkdtempSync(path.join(os.tmpdir(),'hobunji-cache-coverage-'));
const git=(...args)=>execFileSync('git',args,{cwd:fixture,stdio:['ignore','pipe','pipe']});
const write=(file,content)=>fs.writeFileSync(path.join(fixture,file),content);
const read=file=>fs.readFileSync(path.join(fixture,file),'utf8');
const ref=(name,token)=>name+'?'+'v='+token;
const run=(...args)=>spawnSync(process.execPath,['scripts/check-cache-busts.js',...args,'HEAD'],{cwd:fixture,encoding:'utf8'});
try {
  fs.mkdirSync(path.join(fixture,'docs/js'),{recursive:true});
  fs.mkdirSync(path.join(fixture,'scripts'),{recursive:true});
  for(const name of ['check-cache-busts.js','cache-bust-ownership-policy.js'])fs.copyFileSync(path.join(root,'scripts',name),path.join(fixture,'scripts',name));
  git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
  const old=ref('prop.js','old'),loader=ref('loader.js','original');
  write('docs/js/prop.js','window.prop=1;\n');
  write('docs/js/loader.js','const child="'+old+'";\n');
  write('docs/index.html','<script src="js/'+old+'"></script>\n<script src="js/'+loader+'"></script>\n');
  git('add','.');git('commit','-qm','baseline');
  write('docs/js/prop.js','window.prop=2;\n');
  write('docs/index.html',read('docs/index.html').replace(old,ref('prop.js','new')));
  let result=run();
  assert.equal(result.status,1,result.stdout+result.stderr);
  assert(result.stderr.includes('docs/js/loader.js'),'one updated URL cannot hide stale loader');
  write('docs/js/loader.js','// moved reference\n'+read('docs/js/loader.js'));
  result=run();
  assert.equal(result.status,1,'moving a line cannot refresh its token');
  result=run('--fix');
  assert.equal(result.status,0,result.stdout+result.stderr);
  assert(!read('docs/index.html').includes(loader),'loader token also moves');
  assert(!read('docs/js/loader.js').includes(old),'remaining stale token repaired');
  const token=read('docs/js/loader.js').match(/prop\.js\?v=([\w-]+)/)[1];
  assert(read('docs/index.html').includes(ref('prop.js',token)),'all references converge');
  const fixed=read('docs/index.html');
  result=run('--fix');
  assert.equal(result.status,0,result.stdout+result.stderr);
  assert.equal(read('docs/index.html'),fixed,'second repair is a no-op');
  write('docs/js/new-module.js','window.newModule=true;\n');
  write('docs/index.html',fixed+'<script src="js/'+ref('new-module.js','first')+'"></script>\n');
  result=run();
  assert.equal(result.status,0,result.stdout+result.stderr);
  assert(result.stdout.includes('3 cache-versioned changed docs/ module(s)'),'untracked new module is included in preflight');
  console.log('cache bust reference coverage: multi-loader, moved lines, transitive repair, idempotence and new modules passed');
} finally {fs.rmSync(fixture,{recursive:true,force:true});}
