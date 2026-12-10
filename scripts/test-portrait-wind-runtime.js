// Test actual mask compositing/cache logic with deterministic canvas pixels.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const M=require('../docs/js/portrait-wind-mask.js');
class Canvas {
  constructor(){this.width=1;this.height=1;this.pixels=null;}
  getContext(){
    const c=this;
    const buf=()=>c.pixels||(c.pixels=new Uint8ClampedArray(c.width*c.height*4));
    return {
      save(){},restore(){},beginPath(){},rect(){},clip(){},
      drawImage(src,x=0,y=0,w=src.width,h=src.height){
        const to=buf(),from=src.pixels;
        for(let yy=0;yy<h;yy++)for(let xx=0;xx<w;xx++){
          const tx=x+xx,ty=y+yy;if(tx<0||ty<0||tx>=c.width||ty>=c.height)continue;
          const a=(Math.floor(yy*src.height/h)*src.width+Math.floor(xx*src.width/w))*4;
          const b=(ty*c.width+tx)*4;
          if(from[a+3]>=to[b+3])to.set(from.subarray(a,a+4),b);
        }
      },
      getImageData(){return {data:buf().slice()};},
      putImageData(img){c.pixels=img.data.slice();}
    };
  }
}
const host={HobunjiPortraitWindMask:M,document:{createElement:()=>new Canvas()}};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../docs/js/portrait-wind-runtime.js'),'utf8'),host);
const R=host.HobunjiPortraitWindRuntime;
function make(w,h){const c=new Canvas();c.width=w;c.height=h;c.pixels=new Uint8ClampedArray(w*h*4);for(let i=3;i<c.pixels.length;i+=4)c.pixels[i]=255;return c;}
async function main(){
  const a=make(3,3),b=make(2,2),target=make(5,4);
  const layers=[{path:'a.png',image:a,xform:{x:0,y:0}},{path:'b.png',image:b,xform:{x:2,y:1}}];
  const draw=(ctx,img,layer)=>ctx.drawImage(img,layer.xform.x,layer.xform.y);
  assert.equal(R.compose(target,layers,5,4,null,draw),null);
  assert.equal(R.getDebugState().sourceBakes,0);
  const catalog={version:1,sprites:{'a.png':{width:3,height:3,automatic:false,radius:0,manualRuns:[[4,1,1],[8,1,-1]]}}};
  R.setCatalog(catalog);
  const combined=R.compose(target,layers,5,4,null,draw);
  const alpha=(x,y)=>combined.pixels[(y*combined.width+x)*4+3];
  assert.equal(alpha(1,1),255);
  assert.equal(alpha(0,0),0);
  assert.equal(alpha(2,2),255); // Another layer's rigidity wins over a flexible override.
  assert.equal(alpha(3,2),255);
  assert.equal(R.compose(target,layers,5,4,null,draw),combined);
  assert.equal(R.getDebugState().sourceBakes,2);
  assert.equal(R.getDebugState().cacheHits,1);
  const detached=make(5,4);
  assert.equal(R.compose(detached,layers,5,4,null,draw),combined); // New blinking canvas must reuse the appearance mask.
  assert.equal(R.getDebugState().cacheHits,2);
  layers[1].xform={x:3,y:1};
  const shifted=R.compose(target,layers,5,4,null,draw);
  assert.notEqual(shifted,combined);
  assert.equal(R.getDebugState().sourceBakes,2);
  R.setCatalog({version:1,sprites:{'a.png':{width:1,height:1,automatic:true,radius:0,manualRuns:[]}}});
  const mismatch=R.compose(target,layers,5,4,null,draw);
  assert.equal(mismatch.pixels[3],255);
  assert.equal(R.getDebugState().dimensionMismatches,1);
  R.setCatalog({version:1,sprites:{}});
  assert.equal(R.compose(target,layers,5,4,null,draw),null);
  assert.equal(target.hobunjiPortraitWindRigidity,null);
  // An empty catalog still produces automatic masks for body/cloth, but not hard-only accessories.
  const colored=make(11,11);
  for(let i=0;i<121;i++)colored.pixels.set([180,90,80,255],i*4);
  for(let y=3;y<=7;y++)colored.pixels.set([0,0,0,255],(y*11)*4);
  const automatic=[{path:'body.png',image:colored,xform:{x:0,y:0},hardness:95}];
  const implicit=R.compose(make(11,11),automatic,11,11,null,draw);
  assert(implicit);
  assert.equal(implicit.pixels[(5*11)*4+3],0);
  assert.equal(implicit.pixels[(5*11+5)*4+3],255);
  assert.equal(R.compose(make(11,11),[{...automatic[0],hardness:100}],11,11,null,draw),null);
  let resolveOld,resolveNew;
  const old=R.loadCatalog('repo/old',()=>new Promise(resolve=>{resolveOld=resolve;}));
  await Promise.resolve();
  const next=R.loadCatalog('repo/new',()=>new Promise(resolve=>{resolveNew=resolve;}));
  await Promise.resolve();
  resolveNew(catalog);await next;
  resolveOld({version:1,sprites:{}});await old;
  assert.equal(R.hasRecords(),true); // Stale completion cannot replace the newer repository.
  const failing=R.loadCatalog('repo/missing',()=>Promise.reject(new Error('missing')));
  assert.equal(R.hasRecords(),false); // Never apply previous repo data during a pending replacement.
  await failing;
  assert.match(R.getDebugState().error,/missing/);
  console.log('Portrait wind runtime cache, projection, union and catalog tests passed');
}
main().catch(error=>{console.error(error);process.exitCode=1});
