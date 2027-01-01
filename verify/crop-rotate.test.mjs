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

const {code:tfCode}=transformSync('transform.ts',readFileSync(new URL('../app/src/transform.ts',import.meta.url),'utf8'));
const tf=await import(`data:text/javascript,${encodeURIComponent(tfCode)}`);

test('canFastRotate accepts pure rotation and rejects perspective, shear or aspect',()=>{
  assert.equal(r.canFastRotate({}),true);
  assert.equal(r.canFastRotate({tf_rotate:7.5,tf_base_r:-2.1,tf_constrain:1}),true);
  for(const k of ['tf_vertical','tf_horizontal','tf_shear','tf_aspect','tf_base_v','tf_base_h','tf_base_s']){
    assert.equal(r.canFastRotate({tf_rotate:3,[k]:1}),false,k);
  }
});

test('inscribedScale matches autoCrop for pure rotation across landscape and portrait',()=>{
  for(const [w,h] of [[6000,4000],[4000,6000],[4000,4000],[5184,2916]]){
    for(const deg of [0,2.5,-7,15,-30]){
      const crop=tf.autoCrop(deg,0,0,w,h,1,0);
      const a=Math.abs(deg)*Math.PI/180;
      const owd=w*Math.cos(a)+h*Math.sin(a);
      const autoLinear=(crop.cr-crop.cl)*owd/w;
      const got=r.inscribedScale(deg,w,h);
      assert.ok(Math.abs(got-autoLinear)<1e-4,`${w}x${h} @ ${deg}°: ${got} vs ${autoLinear}`);
    }
  }
});

test('rotatePreviewScale zooms in when constrained and fits corners when unconstrained',()=>{
  near(r.rotatePreviewScale(0,0,6000,4000,true),1);
  near(r.rotatePreviewScale(5,5,6000,4000,true),1);
  const s5=r.rotatePreviewScale(0,5,6000,4000,true);
  assert.ok(s5>1.1&&s5<1.2,`expected ~1.127 zoom at 5°, got ${s5}`);
  near(r.rotatePreviewScale(5,0,6000,4000,true),1/s5);
  // unconstrained: rotating a 3:2 photo fitted in a 1500x1000 room shrinks to keep corners in bounds
  near(r.rotatePreviewScale(0,0,6000,4000,false,1500,1000),1);
  const u10=r.rotatePreviewScale(0,10,6000,4000,false,1500,1000);
  assert.ok(u10<1&&u10>0.7,`expected shrink < 1 at 10° unconstrained, got ${u10}`);
});

test('rotateCanvasTransform formats compositor transform around center',()=>{
  const s=r.rotateCanvasTransform(100,50,0.5,400,300,4.2,1.1);
  assert.equal(s,'translate(400px, 300px) rotate(4.2deg) scale(1.1) translate(-300px, -250px) scale(0.5)');
});
