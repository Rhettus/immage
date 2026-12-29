// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The no-layout-shift, keyboard and scale test for People. It records the rect of every element of the view
// and compares it after: a click, a ctrl-click, a shift-click, select all, a marquee, hover, the name box
// opening and filtering, naming (the Undo line appearing and going), a scan's progress, pause, failure and
// idle, new groups arriving, and the consent card's every step. It drives the keyboard-only path (arrows, a
// letter, a name, Enter, Tab), scrolls every section to count what is mounted, and audits the stylesheet: no
// hover, focus or selected rule may touch a property that sizes or places a box. A PerformanceObserver counts
// the browser's own layout-shift entries. verify/people-shift.test.mjs runs it in headless Chrome and asserts
// zero; break=1 is the negative control.
import { clearUndo, peopleState, refreshAll, setPeople } from "../src/peopleStore";
import { scanJob } from "../src/peopleModel";
import { activeJobs } from "../src/background";

type R = { x: number; y: number; w: number; h: number };
type H = { suggestFor: (g: number) => void; calls: string[]; folderScope: boolean; grow: boolean; scan: { photos: number | null; fw: number; offline: number; net: number; failed: number; enabled: boolean; installed: boolean; scanned: number; pending: number | null; health: string; failure: string | null; paused: boolean };
           db: () => { faces: { id: number; person: number | null; state: string; cluster: number | null; maybe: number | null; path: string }[] };
           setPack: (m: string) => void; tick: () => void };
const h = () => (window as unknown as { __h: H }).__h;
const frames = (n = 3) => new Promise<void>((done) => { setTimeout(done, 25 * n); });
const rect = (r: DOMRect): R => ({ x: Math.round(r.left * 100) / 100, y: Math.round(r.top * 100) / 100, w: Math.round(r.width * 100) / 100, h: Math.round(r.height * 100) / 100 });
const label = (el: Element) => (el.tagName ? `${el.tagName.toLowerCase()}.${String(el.className).split(" ").join(".")}` : "text");
const $ = <T extends HTMLElement>(s: string) => document.querySelector<T>(s);
const $$ = <T extends HTMLElement>(s: string) => Array.from(document.querySelectorAll<T>(s));

function snapshot(root: Element): Map<Element, R> {
  const out = new Map<Element, R>();
  out.set(root, rect(root.getBoundingClientRect()));
  for (const el of root.querySelectorAll("*")) if (!el.closest("img, svg, canvas")) out.set(el, rect(el.getBoundingClientRect()));
  return out;
}
function diff(a: Map<Element, R>, b: Map<Element, R>, ignore = "", self = "") {
  let max = 0, worst = "", compared = 0;
  const failures: string[] = [];
  for (const [el, r] of a) {
    const s = b.get(el);
    if (!s || (ignore && el.closest(ignore)) || (self && el.matches(self))) continue;
    compared++;
    const d = Math.max(Math.abs(r.x - s.x), Math.abs(r.y - s.y), Math.abs(r.w - s.w), Math.abs(r.h - s.h));
    if (d > 0) failures.push(`${label(el)} ${d}`);
    if (d > max) { max = d; worst = `${label(el)} ${JSON.stringify(r)} > ${JSON.stringify(s)}`; }
  }
  return { max, worst, compared, failures: failures.slice(0, 6) };
}

const SIZING = /^(width|height|min-width|max-width|min-height|max-height|margin.*|padding.*|border(-\w+)*-width|border-width|border|font-size|font-weight|letter-spacing|line-height|display|position|top|left|right|bottom|inset.*|flex.*|gap|row-gap|column-gap|grid.*|content|text-transform)$/;
const STATE = /:hover|:focus|:active|\.active|\[data-active|\[aria-(selected|checked|current|pressed|expanded)/;
function auditStyles(): string[] {
  const bad: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try { rules = sheet.cssRules; } catch { continue; }
    const walk = (list: CSSRuleList) => {
      for (const rule of Array.from(list)) {
        if (rule instanceof CSSMediaRule || rule instanceof CSSSupportsRule) { walk(rule.cssRules); continue; }
        if (!(rule instanceof CSSStyleRule)) continue;
        const sel = rule.selectorText;
        if (!/\.people|\.ptile|\.pcrop|\.pcap|\.pmarquee/.test(sel) || !STATE.test(sel)) continue;
        for (const prop of Array.from(rule.style)) if (SIZING.test(prop)) bad.push(`${sel} { ${prop} }`);
      }
    };
    walk(rules);
  }
  return bad;
}

// CSS :hover cannot be driven from a script, so its rules are mirrored onto a class
function mirrorHover() {
  const css: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try { rules = sheet.cssRules; } catch { continue; }
    for (const rule of Array.from(rules)) if (rule.cssText.includes(":hover")) css.push(rule.cssText.replaceAll(":hover", ".__hover"));
  }
  const st = document.createElement("style");
  st.textContent = css.join("\n") + "\n.people-view *, .people-view *::before { transition: none !important; animation: none !important; }";
  document.head.append(st);
}

const press = (el: Element, key: string, o: KeyboardEventInit = {}) => el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...o }));
const click = (el: Element, o: MouseEventInit = {}) => { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...o })); };
function typeInto(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
const tiles = () => $$(".ptile");
const tabs = () => $$(".people-tabs [role=tab]");
// the options menu's words; opened, read and closed
async function options(): Promise<string> {
  click($(".people-options")!);
  await frames(2);
  const text = $(".people-menu")?.textContent ?? "";
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await frames(2);
  return text;
}
const menuItem = (name: string) => $$<HTMLButtonElement>(".people-menu button").find((b) => (b.querySelector(".name")?.textContent ?? "") === name);
const rightClick = (el: Element) => { const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: r.left + 30, clientY: r.top + 30 })); };
const grid = () => $<HTMLElement>(".people-scroll")!;

// the folder scan: the backend counts folders, so the strip says "N of M photos" from the open folder's own count,
// never a placeholder; the activity line reads the same numbers; and a pointer on the grid does not stop the page
// from filling in (the counts and an empty grid always move)
async function folderRun(out: Record<string, unknown>, fail: (m: string) => void) {
  const text = () => $(".people-strip-text")?.textContent ?? "";
  await frames(6);
  const first = text();
  out.strip = [first];
  const scope = /^Folder: Shoot/.exec(await options())?.[0] ?? "";
  out.chip = scope;
  if (scope !== "Folder: Shoot") fail("the options menu does not name the folder that is scanned");
  if (!/^Finding faces: 36 of 333 photos$/.test(first)) fail(`folder scope: the strip says "${first}"`);
  if (first.includes("?") || first.includes("...")) fail(`folder scope: the strip shows a placeholder: "${first}"`);
  const job = scanJob(peopleState().scan);
  out.job = job;
  if (!job || job.done !== 36 || job.total !== 333) fail(`folder scope: the activity line has ${JSON.stringify(job)}`);
  h().scan.photos = 120; await refreshAll(true); await frames(3);
  out.strip = [first, text()];
  if (!/of 333 photos$/.test(text()) || !text().includes("120")) fail(`folder scope: after more photos the strip says "${text()}"`);
  // faces arrive while the pointer rests on the (empty) grid
  grid().dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerId: 3 }));   // React reads pointerenter from pointerover
  if ($$(".ptile").length) fail("folder scope: tiles before any face");
  const db = h().db();
  for (let k = 0; k < 6; k++) db.faces.push({ id: 100 + k, path: `/synthetic/f${k}.jpg`, person: null, state: "unreviewed", cluster: 1, maybe: null });
  await refreshAll(); await frames(4);
  await frames(120);   // the poll and the 2 s gap
  out.tiles = $$(".ptile").length;
  if (!$$(".ptile").length) fail("hold: the grid stayed empty while the pointer was on it");
  // the scan ends: the strip clears and the lists are read again
  h().scan.fw = 0; h().scan.photos = 333; h().scan.pending = 0; await refreshAll(true); await frames(4);
  out.after = text();
  if (text() !== "") fail(`folder scope: the strip still says "${text()}" after the scan`);
  if (peopleState().scan.kind !== "idle") fail(`folder scope: the scan is "${peopleState().scan.kind}" after it ended`);
}

// a scan that goes on by itself, with no event and no input, the pointer outside the grid: the strip, the counts and the
// groups follow within the poll's 2 s, the activity line leaves when the scan ends
async function growRun(out: Record<string, unknown>, fail: (m: string) => void) {
  const text = () => $(".people-strip-text")?.textContent ?? "";
  const rail = (i: number) => tabs()[i]?.querySelector(".people-tab-count")?.textContent ?? "";
  const job = () => activeJobs().some((j) => /Finding faces/.test(j.what));
  await frames(10);
  const t0 = { strip: text(), review: rail(0), tiles: $$(".ptile").length, job: job() };
  await frames(130);   // 3 s
  const t1 = { strip: text(), review: rail(0), tiles: $$(".ptile").length, job: job() };
  await frames(200);   // the scan ends after 6 s of growth
  const t2 = { strip: text(), review: rail(0), tiles: $$(".ptile").length, job: job() };
  out.grow = [t0, t1, t2];
  if (t1.strip === t0.strip) fail(`grow: the strip did not change in 3 s ("${t0.strip}")`);
  if (t1.review === t0.review) fail(`grow: the People count did not change in 3 s (${t0.review})`);
  if (t1.tiles <= t0.tiles) fail(`grow: no group arrived in 3 s (${t0.tiles} > ${t1.tiles})`);
  if (!t0.job || !t1.job) fail("grow: no activity line while the scan runs");
  if (t2.strip !== "") fail(`grow: the strip says "${t2.strip}" after the scan ended`);
  if (t2.job) fail("grow: the activity line stays after the scan ended");
  if (Number(t2.review) <= Number(t1.review)) fail(`grow: the People count stopped at ${t1.review} (${t2.review})`);
}

async function consentRun(out: Record<string, unknown>, fail: (m: string) => void) {
  const card = () => $(".people-consent")!;
  const radios = $$<HTMLInputElement>(".people-consent input[type=radio]");
  out.defaultScope = radios[0].checked ? "catalog" : "folder";
  const steps: Record<string, R> = {};
  const all: Map<Element, R>[] = [];
  const SKIP = ".people-slot > *, .people-bar-track i, .people-consent .check, .people-radio";
  for (const m of ["off", "download", "installed"]) {
    h().setPack(m);
    await frames(3);
    steps[m] = rect(card().getBoundingClientRect());
    all.push(snapshot(card()));
  }
  const d1 = diff(all[0], all[1], SKIP), d2 = diff(all[1], all[2], SKIP);
  out.consent = { rects: steps, max: Math.max(d1.max, d2.max), worst: d1.worst || d2.worst, compared: d1.compared + d2.compared };
  const button = () => $<HTMLButtonElement>(".people-consent .big")!;
  if (!button().disabled) fail("consent: Turn on is enabled before the box is ticked");
  const box = $<HTMLInputElement>(".people-consent .check input")!;
  const before = snapshot(card());
  click(box);
  await frames(2);
  if (button().disabled) fail("consent: Turn on stays disabled after the box is ticked");
  const d3 = diff(before, snapshot(card()), SKIP);
  (out.consent as { max: number }).max = Math.max((out.consent as { max: number }).max, d3.max);
  // scope: the radio for the open folder, then back
  click($$<HTMLInputElement>(".people-consent input[type=radio]")[0]); await frames(2); click($$<HTMLInputElement>(".people-consent input[type=radio]")[1]);
  await frames(2);
  const d4 = diff(before, snapshot(card()), SKIP);
  (out.consent as { max: number }).max = Math.max((out.consent as { max: number }).max, d4.max);
  click(button());
  await frames(8);
  out.turnedOn = { calls: h().calls.filter((c) => c.startsWith("enabled") || c.startsWith("scanFolder")), rail: !!$(".people-tabs") };
  if (!h().calls.includes("enabled:true")) fail("consent: Turn on did not turn People on");
  if (!h().calls.some((c) => c.startsWith("scanFolder:"))) fail("consent: the folder scope did not scan the folder");
  if (!$(".people-tabs")) fail("consent: the workspace did not replace the card");
}

export async function runPeopleShift() {
  const out: Record<string, unknown> = { failures: [] as string[] };
  const fail = (m: string) => (out.failures as string[]).push(m);
  let shifts = 0, supported = false;
  const detail: string[] = [];
  const pending: PerformanceEntry[] = [];
  let observer: PerformanceObserver | null = null;
  try { observer = new PerformanceObserver((l) => { pending.push(...l.getEntries()); }); observer.observe({ type: "layout-shift", buffered: true }); supported = true; } catch { /* not supported */ }
  const drain = (keep: boolean, phase = "") => {
    pending.push(...(observer?.takeRecords() ?? []));
    for (const e of pending.splice(0)) {
      const v = e as unknown as { value: number; hadRecentInput: boolean; sources?: { node?: Element; previousRect: DOMRect; currentRect: DOMRect }[] };
      if (!keep || v.hadRecentInput) continue;
      shifts += v.value;
      if (detail.length < 6) detail.push(`${phase} ${v.value.toFixed(4)} ${(v.sources ?? []).map((x) => `${x.node ? label(x.node) : "?"} x${Math.round(x.previousRect.x)}>${Math.round(x.currentRect.x)} y${Math.round(x.previousRect.y)}>${Math.round(x.currentRect.y)}`).join(", ")}`);
    }
  };
  mirrorHover();
  await frames(5);
  drain(false);
  out.styleOffenders = auditStyles();
  if ((out.styleOffenders as string[]).length) fail(`state rules touch a size: ${(out.styleOffenders as string[]).slice(0, 3).join("; ")}`);

  if (h().grow) {
    await growRun(out, fail);
    out.ok = (out.failures as string[]).length === 0;
    return out;
  }
  if (h().folderScope) {
    await folderRun(out, fail);
    out.ok = (out.failures as string[]).length === 0;
    return out;
  }
  if (!peopleState().status?.enabled) {
    await consentRun(out, fail);
    drain(true);
    out.layoutShift = { supported, value: Math.round(shifts * 10000) / 10000, detail };
    const cm = (out.consent as { max: number }).max;
    out.maxDelta = cm;
    out.ok = (out.failures as string[]).length === 0 && cm === 0;
    return out;
  }

  const view = $(".people-view")!;
  const FIXED = [".people-strip", ".people-bar", ".people-tabs", ".people-main", ".people-scroll", ".people-float"];
  const fixed = () => Object.fromEntries(FIXED.map((s) => [s, $(s) ? rect($(s)!.getBoundingClientRect()) : null]));
  const rows0 = fixed();
  out.fixed = rows0;
  const checkFixed = (where: string) => {
    const now = fixed();
    for (const s of FIXED) if (JSON.stringify(now[s]) !== JSON.stringify(rows0[s])) fail(`${where}: ${s} moved ${JSON.stringify(rows0[s])} -> ${JSON.stringify(now[s])}`);
  };
  const worst: Record<string, number> = {};
  const note = (name: string, d: ReturnType<typeof diff>) => {
    worst[name] = Math.max(worst[name] ?? 0, d.max);
    if (d.max > 0) fail(`${name}: ${d.worst} moved ${d.max} (${d.failures.join("; ")})`);
    out.compared = ((out.compared as number) ?? 0) + d.compared;
  };

  const phase = (n: string) => { document.body.dataset.phase = n; };
  phase("selection");
  // 1. selection: click, ctrl-click, shift-click, select all, clear, a marquee, hover
  const FLOAT = ".people-float *";   // what comes and goes in it stands on the box's foot
  let base = snapshot(view);
  const t = tiles();
  const step = async (name: string, act: () => void, ignore = "") => { act(); await frames(3); note(name, diff(base, snapshot(view), ignore || FLOAT)); checkFixed(name); };
  await step("click", () => click(t[0]));
  await step("ctrl-click", () => click(t[2], { ctrlKey: true }));
  await step("shift-click", () => click(t[4], { shiftKey: true }));
  const picked = tiles().filter((x) => x.getAttribute("aria-selected") === "true").length;
  if (picked < 3) fail(`selection: only ${picked} tiles selected after click, ctrl-click and shift-click`);
  await step("select all", () => press(grid(), "a", { ctrlKey: true }));
  const all = tiles().filter((x) => x.getAttribute("aria-selected") === "true").length;
  if (all < 10) fail(`selection: select all selected ${all} mounted tiles`);
  await step("clear", () => press(grid(), "Escape"));
  const r = grid().getBoundingClientRect();
  $(".people-canvas")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: r.left + 4, clientY: r.top + 170, pointerId: 7 }));
  grid().dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: r.left + 480, clientY: r.top + Math.min(420, r.height - 40), pointerId: 7 }));
  await frames(3);
  const marquee = !!$(".pmarquee");
  note("marquee", diff(base, snapshot(view), ".pmarquee, " + FLOAT));
  grid().dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 7 }));
  await frames(2);
  const swept = tiles().filter((x) => x.getAttribute("aria-selected") === "true").length;
  out.marquee = { drawn: marquee, selected: swept };
  if (!marquee || swept < 2) fail(`marquee: drew ${marquee}, selected ${swept}`);
  press(grid(), "Escape");
  await frames(2);
  base = snapshot(view);
  for (const target of [tiles()[1], tabs()[1], $(".people-options")!]) {
    target.classList.add("__hover");
    await frames(2);
    note("hover", diff(base, snapshot(view)));
    target.classList.remove("__hover");
  }
  drain(true, "selection");

  phase("naming");
  // 2. the name box: opening floats over the grid, typing filters it, Escape closes it
  click(tiles().find((x) => x.dataset.kind === "group") ?? tiles()[0]);
  await frames(2);
  base = snapshot(view);
  const toName = tiles().find((x) => x.dataset.kind === "group") ?? tiles()[0];
  toName.scrollIntoView({ block: "nearest" });   // a tile under the fold is scrolled to when it is named: not a shift
  await frames(4);
  base = snapshot(view);
  click(toName.querySelector("[data-edit]")!);   // a click on Add a name
  await frames(3);
  const box = $(".people-inline");
  if (!box) fail("naming: a click on Add a name did not open the field");
  note("name box opens", diff(base, snapshot(view), ".people-inline, " + FLOAT));
  const input = $<HTMLInputElement>(".people-inline input");
  if (input) { typeInto(input, "ma"); await frames(2); note("name box filters", diff(base, snapshot(view), ".people-inline, " + FLOAT)); press(input, "ArrowDown"); await frames(2); }
  out.options = $$(".people-inline li").map((x) => x.textContent);
  if (input) { press(input, "Escape"); await frames(2); }
  if ($(".people-inline")) fail("naming: Escape left the name box open");
  note("name box closes", diff(base, snapshot(view), FLOAT));
  grid().scrollTop = 0;
  await frames(4);
  base = snapshot(view);
  const calls0 = h().calls.length;
  if (h().calls.length !== calls0 || h().calls.some((c) => c.startsWith("assign") || c.startsWith("create"))) fail("naming: Escape changed something");

  phase("keyboard");
  // 3. the keyboard-only path: arrows to a group, a letter, a name, Enter; then N, a new name, Tab
  grid().focus();
  press(grid(), "Home");
  await frames(2);
  const walk: string[] = [];
  for (let i = 0; i < 400; i++) {
    const active = document.getElementById(grid().getAttribute("aria-activedescendant") ?? "");
    if (walk.length < 6) walk.push(`${grid().getAttribute("aria-activedescendant")}:${active?.dataset.kind}`);
    if (active?.dataset.kind === "group") break;
    press(grid(), "ArrowRight");
    await frames(1);
  }
  await frames(2);
  const target = document.getElementById(grid().getAttribute("aria-activedescendant") ?? "");
  const startIndex = Number(target?.dataset.tile ?? -1);
  if (target?.dataset.kind !== "group") fail(`keyboard: arrows did not reach a group (${walk.join(" ")}; section ${$(".people-tabs [aria-selected=true]")?.textContent})`);
  const countBefore = $$(".ptile[data-kind=group]").length;
  const railNow = (i: number) => Number((tabs()[i].querySelector(".people-tab-count")?.textContent ?? "").split(",").join(""));
  const reviewBefore = railNow(0), namedId = target?.id ?? "";
  base = snapshot(view);
  press(grid(), "d");
  await frames(3);
  const nameTitle = $(".people-inline input")?.getAttribute("aria-label") ?? "";
  out.nameTitle = nameTitle;
  if (!/^Name this group \(\d+ faces?\)$/.test(nameTitle)) fail(`naming: the box says "${nameTitle}" for a selected group`);
  let kbd = $<HTMLInputElement>(".people-inline input");
  if (!kbd) fail("keyboard: a letter did not open the name box");
  if (kbd && kbd.value !== "d") fail(`keyboard: the box opened with "${kbd.value}", not the letter`);
  if (kbd) { typeInto(kbd, "Dad"); await frames(2); press(kbd, "Enter"); }
  await frames(6);
  // the named group goes from the grid and the count at once, and stays gone when the backend (which still lists it
  // until it regroups) is read again
  const gone = () => !document.getElementById(namedId);
  const goneNow = gone(), countNow = railNow(0);
  await frames(120);
  out.named = { goneNow, goneLater: gone(), reviewBefore, reviewNow: countNow, reviewLater: railNow(0) };
  if (!goneNow || !gone()) fail("named group: its tile is still in the grid");
  if (countNow !== reviewBefore - 1 || railNow(0) !== reviewBefore - 1) fail(`named group: People went ${reviewBefore} > ${countNow} > ${railNow(0)}`);
  const assigned = h().calls.find((c) => c.startsWith("assign:1:"));
  if (!assigned) fail(`keyboard: Enter did not name the group Dad (${h().calls.join(",")})`);
  const undoText = $(".people-undo-text")?.textContent ?? "";
  if (!/Dad/.test(undoText)) fail(`keyboard: the Undo line says "${undoText}"`);
  const next = document.getElementById(grid().getAttribute("aria-activedescendant") ?? "");
  out.keyboard = { startIndex, nextIndex: Number(next?.dataset.tile ?? -1), undo: undoText, assigned, groupsBefore: countBefore, groupsAfter: $$(".ptile[data-kind=group]").length };
  if (Number(next?.dataset.tile ?? -1) !== startIndex) fail("keyboard: the focus did not move on to the next group");
  note("naming and the Undo line appear", diff(base, snapshot(view), ".people-canvas, .people-canvas *, " + FLOAT));
  checkFixed("naming");
  press(grid(), "n");
  await frames(3);
  kbd = $<HTMLInputElement>(".people-inline input");
  if (kbd) { typeInto(kbd, "Zed Test"); await frames(2); press(kbd, "Tab"); }
  await frames(6);
  if (!h().calls.some((c) => c.startsWith("create:Zed Test"))) fail("keyboard: Tab did not create Zed Test");
  if (!$(".people-inline")) fail("keyboard: Tab did not open the name box for the next group");
  press($<HTMLInputElement>(".people-inline input") ?? grid(), "Escape");
  await frames(2);
  out.undoAfterTab = $(".people-undo-text")?.textContent ?? "";

  phase("undo");
  // 4. the Undo line: Undo takes the change back, and it goes after its time
  base = snapshot(view);
  const created = h().calls.length;
  click($(".people-undo .people-btn")!);
  await frames(8);
  if (!h().calls.slice(created).includes("undo")) fail("undo: the button did not call undo");
  note("undo", diff(base, snapshot(view), ".people-canvas, .people-canvas *, " + FLOAT));
  clearUndo();
  await frames(3);
  checkFixed("undo line gone");
  drain(false);   // Undo puts the tile back: on purpose
  // Ctrl+Z in People takes back the latest change (faces_undo), though the line is gone
  const undos = h().calls.filter((c) => c === "undo").length;
  grid().dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
  await frames(8);
  const after = h().calls.filter((c) => c === "undo").length;
  out.ctrlZ = { before: undos, after };
  if (after !== undos + 1) fail(`Ctrl+Z did not call undo (${undos} > ${after})`);
  drain(false);

  await refreshAll(true); await frames(4);
  drain(false);   // naming and Undo reflow the tiles on purpose
  phase("scan");
  // 5. the scan: progress ticks, pause, a failure, idle: only the strip's own text may change
  base = snapshot(view);
  const strip = ".people-strip > *, " + FLOAT;
  h().scan.pending = 4000; h().scan.scanned = 100;
  await refreshAll(true); await frames(3);
  note("scan starts", diff(base, snapshot(view), strip));
  for (let i = 0; i < 5; i++) { h().tick(); await frames(1); note("scan tick", diff(base, snapshot(view), strip)); }
  out.stripText = $(".people-strip-text")?.textContent;
  if (!/Finding faces/.test(out.stripText as string)) fail(`scan: the strip says "${out.stripText}"`);
  h().scan.paused = true; await refreshAll(true); await frames(3);
  note("scan paused", diff(base, snapshot(view), strip));
  h().scan.paused = false; h().scan.health = "blocked"; h().scan.failure = "the engine stopped"; await refreshAll(true); await frames(3);
  note("scan blocked", diff(base, snapshot(view), strip));
  h().scan.health = "ok"; h().scan.failure = null; h().scan.pending = 0; await refreshAll(true); await frames(3);
  note("scan idle", diff(base, snapshot(view), strip));
  // the quiet lines: photos not read, folders offline, network sources left out
  h().scan.failed = 5; h().scan.offline = 2; h().scan.net = 3; await refreshAll(true); await frames(3);
  note("strip notes", diff(base, snapshot(view), strip));
  const notesText = await options();
  out.notes = notesText;
  if (!/5 photos could not be read/.test(notesText) || !/2 folders offline/.test(notesText) || !/3 network folders not scanned/.test(notesText)) fail(`strip notes: "${notesText}"`);
  click($(".people-options")!);
  await frames(2);
  click(menuItem("5 photos could not be read - Show")!);
  await frames(6);
  const listed = $$(".people-failed li").length;
  if (listed !== 5) fail(`failed photos: the list shows ${listed}`);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await frames(3);
  note("strip notes after the list", diff(base, snapshot(view), strip));
  checkFixed("scan");
  drain(true, "scan");

  phase("newgroups");
  // 6. new groups arrive: the tiles on screen stay where they are, the new ones append, the counts change
  setPeople({ error: "" });
  const db = h().db();
  const topId = Math.max(...db.faces.map((f) => f.id));
  for (let c = 0; c < 30; c++) for (let k = 0; k < 3; k++) db.faces.push({ id: topId + 1 + c * 3 + k, path: `/synthetic/new_${c}_${k}.jpg`, person: null, state: "unreviewed", cluster: 9000 + c, maybe: null });
  base = snapshot(view);
  const keysBefore = tiles().map((x) => x.id);
  await refreshAll(true); await frames(4);
  note("new groups arrive", diff(base, snapshot(view), FLOAT, ".people-canvas"));
  const keysAfter = tiles().map((x) => x.id);
  if (!keysBefore.every((k) => keysAfter.includes(k))) fail("new groups: a tile on screen went away");
  checkFixed("new groups");
  drain(true, "new groups");
  out.layoutShift = { supported, value: Math.round(shifts * 10000) / 10000, detail };

  phase("counts");
  // 6a. the "Same person?" cards: a fixed row, strongest first; Yes, No and the X answer; nothing else moves
  phase("asks");
  click(tabs()[0]);
  await frames(6);
  const onScreen = $(".ptile[data-kind=group]")?.id.replace("ptile-g:", "");
  if (onScreen) h().suggestFor(Number(onScreen));
  await refreshAll(true);
  await frames(6);
  const card = (kind: string) => $(`.people-ask[data-ask=${kind}]`);
  const text = (kind: string) => card(kind)?.querySelector("p")?.textContent ?? "";
  const answer = (kind: string, a: string) => click(Array.from(card(kind)!.querySelectorAll("button")).find((b) => b.textContent === a)!);
  const since = (n: number, what: string) => h().calls.slice(n).find((c) => c.startsWith(what));
  const askRect = JSON.stringify(rect($(".people-asks")!.getBoundingClientRect()));
  out.asks = { maybe: text("maybe"), person: text("group_person"), groups: text("groups"), people: text("people"), looks: $$(".psub").filter((x) => /^Looks like /.test(x.textContent ?? "")).length };
  if (!/^Are these \d+ faces Maya\?$/.test(text("maybe"))) fail(`asks: suggested faces ask "${text("maybe")}"`);
  if (!/^Is this .+\?$/.test(text("group_person"))) fail(`asks: a look-alike group asks "${text("group_person")}"`);
  if (!$$(".psub").some((x) => /^Looks like /.test(x.textContent ?? ""))) fail("asks: the group that looks like someone does not say so");
  // No is remembered (faces_not_person) and the card goes for good
  let n = h().calls.length;
  answer("group_person", "No");
  await frames(12);
  if (!since(n, "notPerson:")) fail("asks: No did not call not_person");
  await frames(60);
  if (card("group_person")) fail("asks: the pair came back after a refresh");
  // Yes joins two groups at once, with no name
  n = h().calls.length;
  answer("groups", "Yes");
  await frames(10);
  const joined = since(n, "mergeGroups:");
  if (!joined) fail(`asks: Yes on two groups did not join them (${h().calls.slice(n).join(",")})`);
  if (!/Joined a group/.test($(".people-undo-text")?.textContent ?? "")) fail(`asks: the Undo line says "${$(".people-undo-text")?.textContent}"`);
  await frames(30);
  if (joined && document.getElementById(`ptile-g:${joined.split(":")[1]}`)) fail("asks: the joined group is still in the grid");
  if (card("groups")) {
    n = h().calls.length;
    answer("groups", "No");
    await frames(8);
    if (!since(n, "notSame:group:")) fail("asks: No did not call not_same for groups");
  }
  // two people ask first, in the merge dialog
  answer("people", "Yes");
  await frames(6);
  if (!$(".modal-backdrop")) fail("asks: Yes on two people did not open the merge dialog");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await frames(4);
  n = h().calls.length;
  answer("people", "No");
  await frames(8);
  if (!since(n, "notSame:person:")) fail("asks: No did not call not_same for people");
  // the X puts the last card away; the row keeps its place
  while ($(".people-ask-x")) { click($(".people-ask-x")!); await frames(3); }
  if (!$(".people-asks-none")) fail("asks: the row went away with its last card");
  if (JSON.stringify(rect($(".people-asks")!.getBoundingClientRect())) !== askRect) fail("asks: the row changed its size");
  checkFixed("asks");

  // 6a2. the menus: a person's and a group's actions; Merge with... on a group names it; two groups merge from the bar
  phase("menu");
  const who = $$(".ptile[data-kind=person]")[0];
  base = snapshot(view);
  rightClick(who);
  await frames(3);
  note("a menu opens", diff(base, snapshot(view), FLOAT));
  out.menu = $$(".people-menu .name").map((x) => x.textContent);
  if ((out.menu as string[]).join() !== "Open,Open in Grid,Rename,Change cover...,Merge with...,Hide") fail(`menu: a person offers ${(out.menu as string[]).join()}`);
  click(menuItem("Rename")!);
  await frames(3);
  const field = who.querySelector<HTMLInputElement>(".pname-input");
  if (!field) fail("menu: Rename did not open the name in its tile");
  else {
    // a name that exists offers the merge
    const other = $$(".ptile[data-kind=person] .pname")[0]?.textContent === field.value ? $$(".ptile[data-kind=person]")[1] : $$(".ptile[data-kind=person]")[1];
    typeInto(field, (other.querySelector(".pname")?.textContent ?? "").toLowerCase());
    press(field, "Enter");
    await frames(6);
    if (!$(".people-merge")) fail("rename: a name that exists did not offer the merge");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await frames(4);
  }
  click($$(".ptile[data-kind=group]")[0].querySelector("[data-more]")!);
  await frames(3);
  n = h().calls.length;
  click(menuItem("Merge with...")!);
  await frames(5);
  const pick = $$<HTMLButtonElement>(".people-pick button").find((b) => b.textContent === "Dad");
  if (!pick) fail("menu: Merge with... does not offer Dad");
  else { click(pick); await frames(10); if (!since(n, "assign:1:")) fail("menu: the group did not go to Dad"); }
  const gt = $$(".ptile[data-kind=group]");
  click(gt[0]); click(gt[1].querySelector("[data-check]")!);
  await frames(3);
  const mg = Array.from($$<HTMLButtonElement>(".people-selbar button")).find((b) => b.textContent === "Merge...");
  if (!mg) fail("selection: two selected groups offer no Merge");
  else {
    n = h().calls.length;
    click(mg);
    await frames(10);
    if (!since(n, "mergeGroups:")) fail("selection: Merge did not join the groups");
  }
  // what is typed is the name: Enter on "da" makes a new person, never Dad
  const g2 = $$(".ptile[data-kind=group]")[0];
  click(g2.querySelector("[data-edit]")!);
  await frames(3);
  n = h().calls.length;
  const f2 = $<HTMLInputElement>(".people-inline input");
  if (f2) { typeInto(f2, "da"); await frames(2); press(f2, "Enter"); await frames(8); }
  if (!since(n, "create:da")) fail(`naming: Enter on "da" did ${h().calls.slice(n).join(",")}`);
  checkFixed("menu");
  drain(false);
  // 6b. real counts and the Hidden section
  const railCount = (i: number) => tabs()[i].querySelector(".people-tab-count")?.textContent?.split(",").join("") ?? "";
  const totals = peopleState().status!.totals;
  out.counts = { unassigned: railCount(1), unknown: totals.unknown, ignored: railCount(2), ignoredTotal: totals.ignored_faces + totals.ignored_people };
  if (railCount(1) !== String(totals.unknown) || railCount(1).includes("+")) fail(`counts: Single faces shows ${railCount(1)}, the total is ${totals.unknown}`);
  if (railCount(2) !== String(totals.ignored_faces + totals.ignored_people)) fail(`counts: Hidden shows ${railCount(2)}`);
  click(tabs()[2]);
  await frames(4);
  const ignoredFaces = tiles().filter((x) => x.dataset.kind === "face");
  if (!ignoredFaces.length) fail("ignored: no ignored faces are listed");
  click(ignoredFaces[0]);
  await frames(2);
  base = snapshot(view);
  const was = ignoredFaces.length;
  press(grid(), "h");
  await frames(6);
  if (!h().calls.some((c) => c.startsWith("unignore:1"))) fail(`ignored: Unhide did not call unignore (${h().calls.slice(-3).join(",")})`);
  out.ignored = { before: was, after: tiles().filter((x) => x.dataset.kind === "face").length, undo: $(".people-undo-text")?.textContent };
  note("restore an ignored face", diff(base, snapshot(view), ".people-canvas, .people-canvas *, " + FLOAT));
  checkFixed("ignored");
  drain(false);

  phase("scale");
  // 6c. a person's page: the head is one fixed block, Photos is the app's grid, Faces has the review actions, Esc goes back
  phase("page");
  click(tabs()[0]);
  await frames(5);
  const pt = $$(".ptile[data-kind=person]")[0];
  const pname = pt?.querySelector(".pname")?.textContent ?? "";
  click(pt);
  pt.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  await frames(10);
  const head = () => $(".person-head");
  if (!head()) fail("page: double-clicking a person did not open their page");
  else {
    const headRect = JSON.stringify(rect(head()!.getBoundingClientRect()));
    const hname = $(".person-name")?.textContent ?? "";
    if (hname !== pname) fail(`page: the head says "${hname}" for "${pname}"`);
    const cells = $$(".person-photos .thumb.known").length;
    out.page = { name: hname, cells, facts: $(".person-facts")?.textContent };
    if (!cells) fail("page: the Photos tab shows no photos");
    const pc = h().calls.length;
    const cell0 = $$(".person-photos .thumb.known")[0];
    click(cell0); cell0.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));   // a cell opens on a click or a double click
    await frames(3);
    if (!h().calls.slice(pc).some((c) => c.startsWith("openPhoto:"))) fail("page: a photo did not open");
    click(Array.from($$<HTMLButtonElement>(".person-actions button")).find((b) => b.textContent === "Open in Grid")!);
    await frames(2);
    if (!h().calls.slice(pc).some((c) => c.startsWith("openGrid:"))) fail("page: Open in Grid did not apply the person");
    // Faces: the review actions
    click($("#person-tab-faces")!);
    await frames(12);
    if (JSON.stringify(rect(head()!.getBoundingClientRect())) !== headRect) fail("page: the head moved when the tab changed");
    const ft = $$(".ptile[data-kind=face]");
    if (!ft.length) fail("page: the Faces tab shows no faces");
    click(ft[0]); click(ft[1], { ctrlKey: true });
    await frames(3);
    const btn = (label: string) => Array.from($$<HTMLButtonElement>(".people-selbar button")).find((b) => (b.textContent ?? "").startsWith(label));
    if (!btn("Not ") || !btn("Not a face") || !btn("Move to another person...")) fail("page: the faces' actions are not all there");
    const nc = h().calls.length;
    click(Array.from($$<HTMLButtonElement>(".people-selbar button")).find((b) => b.textContent === `Not ${pname}`)!);
    await frames(10);
    if (!h().calls.slice(nc).some((c) => c.startsWith("notPerson:"))) fail("page: Not them did not call not_person");
    // Esc with nothing selected goes back to People
    grid().focus();
    press(grid(), "Escape");
    await frames(4);
    press(grid(), "Escape");
    await frames(5);
    if (head()) fail("page: Escape did not leave the page");
  }
  drain(false);

  // a group's own faces: Hide at the top hides all of them, goes back to People and can be undone
  phase("hidegroup");
  await refreshAll(true); await frames(4);
  {
    const g = $(".ptile[data-kind=group]");
    const crumb = () => $(".people-crumb")!;
    if (!g) fail("hide group: no group on screen");
    else {
      const id = g.id;
      g.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      await frames(8);
      const shown = tiles().length, from = h().calls.length;
      const hide = Array.from(crumb().querySelectorAll("button")).find((b) => b.textContent === "Hide");
      if (crumb().hidden || !hide) fail("hide group: no Hide over the group's faces");
      else {
        click(hide);
        await frames(10);
        const call = h().calls.slice(from).find((c) => c.startsWith("notFace:")) ?? "";
        out.hideGroup = { shown, call, back: crumb().hidden, gone: !document.getElementById(id), undo: $(".people-undo")?.textContent ?? "" };
        click($(".people-undo .people-btn")!);
        await frames(10);
        (out.hideGroup as Record<string, unknown>).returned = !!document.getElementById(id);
      }
    }
  }
  drain(false);

  // 7. scale: scroll every section end to end; what is mounted stays bounded
  const section = async (name: string) => {
    phase(`scale-${name}`);
    click(tabs()[["people", "unassigned", "ignored"].indexOf(name)]);
    await frames(4);
    const el = grid();
    el.scrollTop = el.scrollHeight;   // the small groups wait behind a button at the end
    await frames(3);
    const more = $<HTMLButtonElement>(".people-foot button");
    if (more) { click(more); await frames(4); }
    let maxTiles = 0, maxNodes = 0;
    for (let pass = 0; pass < 2; pass++) {
      const totalH = el.scrollHeight;
      for (let y = 0; y <= totalH; y += Math.max(400, Math.floor(totalH / 8))) {
        el.scrollTop = y;
        el.dispatchEvent(new Event("scroll"));   // a headless page that draws no frames sends none
        await frames(1);
        maxTiles = Math.max(maxTiles, tiles().length);
        maxNodes = Math.max(maxNodes, view.querySelectorAll("*").length);
      }
      await frames(3);
    }
    const count = tabs()[["people", "unassigned", "ignored"].indexOf(name)].querySelector(".people-tab-count")?.textContent ?? "";
    return { maxTiles, maxNodes, height: el.scrollHeight, count };
  };
  out.virt = { people: await section("people"), unassigned: await section("unassigned") };
  await section("people");

  const w = Math.max(...Object.values(worst), 0);
  out.maxDelta = w;
  out.worst = worst;
  out.ok = (out.failures as string[]).length === 0 && w === 0 && (shifts < 0.002);
  return out;
}
