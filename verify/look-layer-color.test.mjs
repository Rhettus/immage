// The Look pad's orange per theme (app/src/lookLayerColor.ts): Dark keeps
// #f2a33a, light themes get a darker orange with 4.5:1, and mid grey
// themes the most readable orange that still reads as orange.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { contrast, LOOK_LAYER, lookLayerColor } from "../app/src/lookLayerColor.ts";

const theme = (f) => JSON.parse(readFileSync(new URL(`../app/src/themes/${f}.json`, import.meta.url), "utf8")).colors;

test("dark themes keep the pad's own orange", () => {
  assert.equal(lookLayerColor(["#181818", "#1f1f1f"]), LOOK_LAYER);
  for (const f of ["graphite", "slate", "warm-ash"]) assert.equal(lookLayerColor([theme(f).panel, theme(f).card]), LOOK_LAYER, f);
});

test("a light theme gets a darker orange with 4.5:1 on panel and card", () => {
  const c = lookLayerColor(["#f4f4f4", "#ffffff"]);
  assert.notEqual(c, LOOK_LAYER);
  for (const b of ["#f4f4f4", "#ffffff"]) assert.ok(contrast(c, b) >= 4.5, `${c} on ${b}`);
});

test("mid grey themes: more contrast than the dark orange, and still orange", () => {
  for (const [panel, card] of [["#656565", "#848484"], [theme("classic-grey").panel, theme("classic-grey").card], [theme("soft-grey").panel, theme("soft-grey").card]]) {
    const c = lookLayerColor([panel, card]);
    const low = (x) => Math.min(contrast(x, panel), contrast(x, card));
    assert.ok(low(c) > low(LOOK_LAYER) + 0.5, `${c} on ${panel}/${card}`);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
    assert.ok(r > g && g > b, `${c} is an orange`);
  }
});
