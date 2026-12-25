// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire(new URL('../app/package.json',import.meta.url));
const {transformSync}=await import(require.resolve('rolldown/experimental'));
const {code}=transformSync('cropRotate.ts',readFileSync(new URL('../app/src/cropRotate.ts',import.meta.url),'utf8'));
const r=await import(`data:text/javascript,${encodeURIComponent(code)}`);
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} != ${b}`);
const center={x:400,y:300};
const at=(deg,radius=200)=>({x:center.x+radius*Math.cos(deg*Math.PI/180),y:center.y+radius*Math.sin(deg*Math.PI/180)});
const rotate={min:-45,max:45,step:0.1};
const drag=(from,moves)=>moves.reduce((t,[deg,fine])=>r.turnTo(t,center,at(deg),!!fine),r.startTurning(center,at(from)));

test('a clockwise drag on screen grows Rotate, the other way shrinks it',()=>{
  near(r.rotateValue(0,drag(0,[[10],[20]]).turned,rotate),20);
  near(r.rotateValue(0,drag(0,[[-20]]).turned,rotate),-20);
  near(r.rotateValue(5,drag(90,[[100]]).turned,rotate),15);
});
test('the sign agrees with the straighten line',()=>{
  // straightenTarget, from App.tsx: a level line turned clockwise by a drag
  // is taken back to where Rotate started
  const app=readFileSync(new URL('../app/src/App.tsx',import.meta.url),'utf8');
  const start=app.indexOf('  const straightenTarget =');
  const end=app.indexOf('  const clearStraighten =',start);
  assert.ok(start>=0&&end>start);
  const js=transformSync('s.ts',app.slice(start,end)).code;
  const straighten=new Function('controlById',`${js}; return straightenTarget;`)(new Map([['tf_rotate',rotate]]));
  const turned=r.rotateValue(3,drag(0,[[12]]).turned,rotate);
  const a=(turned-3)*Math.PI/180;
  near(straighten({x0:0,y0:0,x1:100*Math.cos(a),y1:100*Math.sin(a)},turned),3);
});
test('the turn carries past the back of the circle',()=>{
  near(drag(170,[[-175]]).turned,15);
  near(drag(-170,[[175]]).turned,-15);
});
test('Shift slows what follows, with no jump when pressed or released',()=>{
  const coarse=drag(0,[[20]]);
  near(coarse.turned,20);
  const still=r.turnTo(coarse,center,at(20),true);
  near(still.turned,20);
  const fine=r.turnTo(still,center,at(40),true);
  near(fine.turned,20+20*r.FINE);
  near(r.turnTo(fine,center,at(40),false).turned,fine.turned);
  near(r.turnTo(fine,center,at(50),false).turned,fine.turned+10);
});
test('the angle is stepped and limited as Rotate is',()=>{
  near(r.rotateValue(0,12.34,rotate),12.3);
  near(r.rotateValue(40,20,rotate),45);
  near(r.rotateValue(-40,-20,rotate),-45);
});
test('a pointer at the center turns nothing',()=>{
  const t=r.startTurning(center,at(0));
  assert.equal(r.turnTo(t,center,{x:center.x-2,y:center.y},false),t);
});
