const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/js/combat/impact-ragdoll-playback.js','utf8');
const start = source.indexOf('  const CARD_GROUND_MARGIN');
const end = source.indexOf('  function holdHumanoidProne',start);
assert(start >= 0 && end > start);
const window = {};
const {correctCardClearance,cardSurfaceSampler} = vm.runInNewContext(source.slice(start,end)+'\n({correctCardClearance,cardSurfaceSampler})',{window});
const root={position:{y:0}};
const face={isMesh:true,geometry:{boundingBox:{min:{x:-1,y:-1,z:0},max:{x:1,y:1,z:0}}},matrixWorld:{elements:[]},updateWorldMatrix(){this.matrixWorld.elements=[1,0,0,0,0,0,1,0,0,-1,0,0,0,root.position.y,0,1];}};
const close=(actual,expected)=>assert(Math.abs(actual-expected)<1e-9,actual+' vs '+expected);
close(correctCardClearance(root,[face,face],()=>0),.012);
close(correctCardClearance(root,[face],()=>0),0); // No cumulative lift.
root.position.y=0;
close(correctCardClearance(root,[face],(x,z)=>.1*z),.112);
root.position.y=.2;
close(correctCardClearance(root,[face],()=>0),0); // Already clear.
root.position.y=0;
close(correctCardClearance(root,[face],()=>0,.5),.006);
root.position.y=0; face.visible=false;
close(correctCardClearance(root,[face],()=>0),0);
face.visible=true;
const sample=cardSurfaceSampler(.5,.5,2,x=>x<1?2:x<2?2.3:5);
close(sample(1.5,.5),2.3); close(sample(2.5,.5),2);
close(cardSurfaceSampler(.5,.5,2,x=>2+x*.1)(1.5,.5),2.15);
close(cardSurfaceSampler(.5,.5,2,x=>2+x*.1,.2)(1.5,.5),1.95);
close(cardSurfaceSampler(.5,.5,2,()=>NaN)(1.5,.5),2);
close(cardSurfaceSampler(.5,.5,2,()=>2.4)(.5,.5),2.4); // Absolute wilderness height, not merely difference from the center.
const game=fs.readFileSync('docs/game.js','utf8');
assert(game.includes('window.CreatureDeath?.init({\n        cardTerrainYAt,'));
assert(game.includes('window.CutscenePreviewHelpers.init({\n        cardTerrainYAt,'));

console.log('Settled portrait clearance tests passed');
