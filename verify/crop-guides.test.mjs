// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire(new URL('../app/package.json',import.meta.url));
const {transformSync}=await import(require.resolve('rolldown/experimental'));
const {code}=transformSync('cropGuides.ts',readFileSync(new URL('../app/src/cropGuides.ts',import.meta.url),'utf8'));
const g=await import(`data:text/javascript,${encodeURIComponent(code)}`);
const near=(a,b,what)=>assert.ok(Math.abs(a-b)<1e-6,`${what??''} ${a} != ${b}`);
const inside=(x,y,w,h)=>x>-1e-6&&x<w+1e-6&&y>-1e-6&&y<h+1e-6;

test('an unknown stored guide is thirds, and O goes round them all',()=>{
  assert.equal(g.asCropGrid(undefined),'thirds');
  assert.equal(g.asCropGrid('grid'),'thirds');
  assert.equal(g.asCropGrid('fine'),'fine');
  let at='thirds';
  const seen=g.CROP_GRIDS.map(()=>(at=g.nextCropGrid(at)));
  assert.equal(at,'thirds');
  assert.equal(new Set(seen).size,g.CROP_GRIDS.length);
});
test('golden ratio lines sit at 0.382 and 0.618 of each side',()=>{
  const l=g.goldenLines(1000,500);
  near(Math.round(l[0][0]),382);near(Math.round(l[1][0]),618);
  near(Math.round(l[2][1]),191);near(Math.round(l[3][1]),309);
});
for(const [w,h] of [[1200,800],[800,1200],[500,500]]) {
  test(`diagonals are 45 degrees from each corner, ${w} x ${h}`,()=>{
    const corners=new Set();
    for(const [x0,y0,x1,y1] of g.diagonalLines(w,h)) {
      corners.add(`${x0},${y0}`);
      near(Math.abs(x1-x0),Math.abs(y1-y0));
      near(Math.abs(x1-x0),Math.min(w,h));
      assert.ok(inside(x1,y1,w,h));
    }
    assert.equal(corners.size,4);
  });
  test(`triangles meet the diagonal at right angles, ${w} x ${h}`,()=>{
    for(const flip of [0,1]) {
      const [d,...perps]=g.triangleLines(w,h,flip);
      const dx=d[2]-d[0],dy=d[3]-d[1];
      near(Math.abs(dx),w);near(Math.abs(dy),h);
      assert.equal(d[0],flip?w:0);
      for(const [x0,y0,x1,y1] of perps) {
        near((x1-x0)*dx+(y1-y0)*dy,0,'dot');
        near((x1-d[0])*dy-(y1-d[1])*dx,0,'foot on the diagonal');
        assert.ok(inside(x1,y1,w,h));
      }
    }
  });
  test(`the spiral is one curve fitted to the crop, ${w} x ${h}`,()=>{
    const paths=new Set();
    for(const flip of [0,1,2,3]) {
      const arcs=g.spiralArcs(w,h,flip);
      paths.add(g.guidePath('spiral',w,h,flip));
      for(let i=0;i<arcs.length;i++) {
        const a=arcs[i];
        assert.ok(inside(a.x0,a.y0,w,h)&&inside(a.x1,a.y1,w,h));
        // a quarter ellipse: its ends are a radius apart on each axis
        near(Math.abs(a.x1-a.x0),a.rx);near(Math.abs(a.y1-a.y0),a.ry);
        if(i) {near(a.x0,arcs[i-1].x1);near(a.y0,arcs[i-1].y1);}
      }
      // the first quarter spans the whole short side
      near(w>=h?arcs[0].ry:arcs[0].rx,Math.min(w,h));
    }
    assert.equal(paths.size,4);
  });
}
test('mirroring the spiral mirrors its points and turns its arcs the other way',()=>{
  const [a]=g.spiralArcs(900,600,0),[x]=g.spiralArcs(900,600,1),[y]=g.spiralArcs(900,600,2);
  near(x.x0,900-a.x0);near(x.y0,a.y0);assert.notEqual(x.sweep,a.sweep);
  near(y.y0,600-a.y0);near(y.x0,a.x0);assert.notEqual(y.sweep,a.sweep);
});
test('thirds, fine and an empty crop have no path',()=>{
  assert.equal(g.guidePath('thirds',100,100),'');
  assert.equal(g.guidePath('fine',100,100),'');
  assert.equal(g.guidePath('spiral',0,100),'');
});
