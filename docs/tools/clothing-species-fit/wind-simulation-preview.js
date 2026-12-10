// GPU authoring preview. Reuses the actual gameplay GLSL warp; uploads only when a sprite/mask changes.
(function(root){
'use strict';
function mount(options){
 const shader=root.HobunjiPortraitWindShader,canvas=options.canvas;
 if(!shader||!canvas)return null;
 const enabled=options.enabled,paint=options.paintCanvas,status=options.status;
 const direction=options.direction,yaw=options.yaw,strength=options.strength;
 let gl=null,program=null,uniforms=null,tex=null,raf=0,image=null,mask=null,dirty=true,active=false,failed=false;
 let signed=0; // Recomputed only from authoring controls, then sent to the GPU each preview frame.
 const write=(el,value)=>{if(el&&el.textContent!==value)el.textContent=value;};
 function updateParameters(){
   const rad=Math.PI/180,a=Number(direction.value)*rad,b=Number(yaw.value)*rad,s=Number(strength.value);
   signed=shader.projectWind(Math.cos(a)*s,Math.sin(a)*s,Math.cos(b),0,-Math.sin(b));
   write(options.directionValue,direction.value+'°');write(options.yawValue,yaw.value+'°');write(options.strengthValue,s.toFixed(2));
   write(options.projection,'Projected wind: '+signed.toFixed(2)+' · '+(Math.abs(signed)<.01?'perpendicular':signed>0?'toward right':'toward left'));
 }
 function compile(type,source){
   const sh=gl.createShader(type);gl.shaderSource(sh,source);gl.compileShader(sh);
   if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS)){const reason=gl.getShaderInfoLog(sh);gl.deleteShader(sh);throw Error(reason);}
   return sh;
 }
 function init(){
   if(gl)return;
   gl=canvas.getContext('webgl',{alpha:true,premultipliedAlpha:false,antialias:false,depth:false,stencil:false});
   if(!gl)throw Error('WebGL unavailable');
   const vertex=compile(gl.VERTEX_SHADER,'attribute vec2 position;varying vec2 uv;void main(){uv=position*.5+.5;gl_Position=vec4(position,0.,1.);}');
   const fragment=compile(gl.FRAGMENT_SHADER,'precision mediump float;varying vec2 uv;uniform sampler2D image;uniform sampler2D field;uniform float time;uniform float wind;'+shader.GLSL_OFFSET+'void main(){vec2 p=hobunjiWindUV(field,uv,time,wind);if(any(lessThan(p,vec2(0.)))||any(greaterThan(p,vec2(1.)))){gl_FragColor=vec4(0.);return;}gl_FragColor=texture2D(image,p);}');
   program=gl.createProgram();gl.attachShader(program,vertex);gl.attachShader(program,fragment);gl.linkProgram(program);
   gl.deleteShader(vertex);gl.deleteShader(fragment);
   if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
   gl.useProgram(program);
   const buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW);
   const pos=gl.getAttribLocation(program,'position');gl.enableVertexAttribArray(pos);gl.vertexAttribPointer(pos,2,gl.FLOAT,false,0,0);
   uniforms={time:gl.getUniformLocation(program,'time'),wind:gl.getUniformLocation(program,'wind')};
   tex=[gl.createTexture(),gl.createTexture()];gl.uniform1i(gl.getUniformLocation(program,'image'),0);gl.uniform1i(gl.getUniformLocation(program,'field'),1);
   for(let i=0;i<2;i++){gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,tex[i]);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);}
   gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
 }
 function upload(){
   const w=image.naturalWidth||image.width,h=image.naturalHeight||image.height;
   if(canvas.width!==w)canvas.width=w;if(canvas.height!==h)canvas.height=h;
   canvas.style.setProperty('--wind-ar',String(w/h));gl.viewport(0,0,w,h);
   const field=root.document.createElement('canvas');field.width=w;field.height=h;
   const ctx=field.getContext('2d'),rgba=ctx.createImageData(w,h);
   for(let i=0;i<mask.length;i++)rgba.data[i*4+3]=mask[i];
   rgba.data.set(shader.buildFlexibility(rgba.data,w,h));ctx.putImageData(rgba,0,0);
   for(const [i,source] of [[0,image],[1,field]]){gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,tex[i]);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,source);}
   dirty=false;
 }
 function stop(){if(raf){root.cancelAnimationFrame(raf);raf=0;}canvas.hidden=true;paint.hidden=false;}
 function fail(error){failed=true;stop();enabled.checked=false;write(status,'GPU preview unavailable: '+String(error?.message||error));}
 function tick(ms){
   raf=0;
   if(!active||!enabled.checked||!image||!mask||failed){stop();return;}
   try{
     if(dirty)upload();
     gl.useProgram(program);gl.uniform1f(uniforms.time,(ms/1000)%10000);gl.uniform1f(uniforms.wind,signed);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
     raf=root.requestAnimationFrame(tick);
   }catch(error){fail(error);}
 }
 function sync(){
   updateParameters();
   if(!active||!enabled.checked||!image||!mask||failed){stop();return;}
   try{init();paint.hidden=true;canvas.hidden=false;write(status,'GPU simulation active · paint mode is paused. Uncheck to edit.');if(!raf)raf=root.requestAnimationFrame(tick);}catch(error){fail(error);}
 }
 enabled.addEventListener('change',sync);
 for(const el of [direction,yaw,strength])el.addEventListener('input',updateParameters);
 canvas.addEventListener('webglcontextlost',event=>{event.preventDefault();fail(new Error('Graphics context lost; reload the editor to retry.'));});
 updateParameters();
 return {setSource(nextImage,nextMask){image=nextImage;mask=nextMask;dirty=true;sync();},setActive(value){active=!!value;sync();},isEnabled:()=>active&&enabled.checked&&!failed};
}
root.HobunjiWindSimulationPreview=Object.freeze({mount});
})(window);
