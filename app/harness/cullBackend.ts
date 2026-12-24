// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// A small stand-in for the Rust backend's review (cull_review.rs) for the harness: the fixture plan, the edits it
// accepts with the rules the page depends on (best promotion, a set left with one frame dissolves, merge, split,
// limits, reviewed flags), a history with undo, redo and jump, and drawn thumbnails. It is not the backend: the
// real rules are tested in Rust (cargo test); this lets the real page run and be measured in a plain browser.
import type { CullDecision, CullEdit, CullEditResult, CullHistory, CullPlan, CullSession, CullSet, Label } from "../src/bindings";
import { compareFrameKeys, setNumbers } from "../src/cullModel";
import type { ImageEntry } from "../src/library";

export type Size = "small" | "large";
type S = { dec: CullDecision[]; sets: CullSet[]; next: number };

// a tiny deterministic generator
const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const stamp = (sec: number) => {
  const d = new Date(sec * 1000);
  return `${d.getUTCFullYear()}:${pad(d.getUTCMonth() + 1)}:${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
};
const NAME = (id: number) => `_DSC${2200 + id}.JPG`;

export function fixture(size: Size): { plan: CullPlan; entries: ImageEntry[] } {
  const rand = rng(size === "large" ? 7 : 3);
  const sets = size === "large" ? 55 : 7, singles = size === "large" ? 60 : 6, blurry = size === "large" ? 40 : 6;
  const dec: CullDecision[] = [], entries: ImageEntry[] = [], setRecs: CullSet[] = [];
  let id = 0, t = Date.UTC(2026, 2, 14, 9, 0, 0) / 1000;
  const add = (group: number | null, status: "keep" | "reject", best: boolean, reason: CullDecision["reason"], crisp: number, captured: number) => {
    id++;
    const path = `/fixture/${NAME(id)}`;
    dec.push({ id, sessionId: 1, path, version: 0, backing: [], proposed: status, finalStatus: null, status, reason, group, bestPath: null, best,
      highlight: false, merit: crisp / 1000, factors: [], softSpot: null, reading: { crispness: crisp } as CullDecision["reading"], fileSize: 1000, fileModifiedMs: captured * 1000,
      applied: false, proposedGroup: group, proposedBest: best, edited: false, captured });
    entries.push({ imgid: id, path, filename: NAME(id), rating: 0, rejected: false, labels: 0, edited: false, width: 3000, height: 2000, version: 0,
      exif: { maker: "", model: "", lens: "", exposure: 0.01, aperture: 5.6, iso: 200, focal_length: 400, exposure_bias: 0, focus_distance: 0, datetime: stamp(captured) } } as ImageEntry);
  };
  for (let s = 1; s <= sets; s++) {
    const n = s === 4 && size === "large" ? 12 : 2 + Math.floor(rand() * 5);
    t += 300 + Math.floor(rand() * 900);
    const crisp = Array.from({ length: n }, () => 300 + Math.floor(rand() * 700));
    const top = crisp.indexOf(Math.max(...crisp));
    const second = crisp.map((c, k) => [c, k]).sort((a, b) => b[0] - a[0])[1][1];
    for (let k = 0; k < n; k++) {
      const keepOne = k === second && n > 3;
      add(s, k === top || keepOne ? "keep" : "reject", k === top, k === top ? "bestInGroup" : keepOne ? "keptInGroup" : k === n - 1 && rand() < 0.3 ? "blurry" : "duplicateOf", crisp[k], t + k * 2);
    }
    setRecs.push({ id: s, origin: "auto", min: null, max: null, reviewed: false, edited: 0 });
  }
  for (let k = 0; k < singles; k++) { t += 200; add(null, "keep", false, "unique", 500 + Math.floor(rand() * 400), t); }
  for (let k = 0; k < blurry; k++) { t += 200; add(null, "reject", false, "blurry", 80 + Math.floor(rand() * 100), t); }
  const keep = dec.filter((d) => d.status === "keep").length;
  const session: CullSession = { id: 1, scopeLabel: "fixture", state: "planned", settings: { groupLookAlikes: true, rejectBlurry: true }, totalCount: dec.length, keepCount: keep,
    rejectCount: dec.length - keep, highlightCount: 0, groupCount: sets, createdAt: 1, updatedAt: 1, failed: [], editCount: 0, reviewedCount: 0, editedCount: 0 };
  return { plan: { session, decisions: dec, sets: setRecs, history: { entries: [], cursor: 0 } }, entries };
}

const L = (key: string, args: Record<string, string | number> = {}): Label => ({ key, args: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, String(v)])) });
const copy = (s: S): S => ({ dec: s.dec.map((d) => ({ ...d })), sets: s.sets.map((x) => ({ ...x })), next: s.next });

export class Backend {
  states: S[]; entries: { seq: number; at: number; label: Label }[] = [];
  cursor = 0; seq = 0;
  proposal: CullDecision[];
  session: CullSession;
  constructor(plan: CullPlan) {
    this.states = [{ dec: plan.decisions.map((d) => ({ ...d })), sets: plan.sets.map((x) => ({ ...x })), next: Math.max(...plan.sets.map((x) => x.id)) + 1 }];
    this.proposal = plan.decisions;
    this.session = plan.session;
  }
  get now(): S { return this.states[this.cursor]; }
  history = (): CullHistory => ({ entries: this.entries.slice(), cursor: this.cursor });
  plan = (): CullPlan => ({ session: this.sessionOf(this.now), decisions: this.now.dec, sets: this.now.sets, history: this.history() });

  sessionOf(s: S): CullSession {
    const keep = s.dec.filter((d) => d.status === "keep").length;
    return { ...this.session, keepCount: keep, rejectCount: s.dec.length - keep, groupCount: s.sets.length, editCount: this.cursor,
      reviewedCount: s.sets.filter((x) => x.reviewed).length, editedCount: s.dec.filter((d) => d.edited).length };
  }

  private names(s: S) { return setNumbers(s.dec); }
  private members(s: S, g: number) { return s.dec.filter((d) => d.group === g).sort(compareFrameKeys); }
  private name = (d: CullDecision) => d.path.split("/").pop()!;

  // a set with one frame dissolves; a set has one best, the sharpest keeper unless the user chose one
  private normalize(s: S, groups: Iterable<number | null>, notes: Label[], before: S) {
    for (const g of new Set(groups)) {
      if (g === null) continue;
      const m = this.members(s, g);
      if (m.length === 1) {
        const d = m[0];
        d.group = null; d.best = false;
        if (d.status === "reject") d.status = "keep";
        s.sets = s.sets.filter((x) => x.id !== g);
        notes.push(L("cull.note.single", { name: this.name(d) }));
        continue;
      }
      if (!m.length) { s.sets = s.sets.filter((x) => x.id !== g); continue; }
      const bests = m.filter((d) => d.best && d.status === "keep");
      let best = bests.sort((a, b) => (b.merit ?? 0) - (a.merit ?? 0))[0];
      const old = before.dec.find((d) => d.group === g && d.best);
      if (!best) {
        best = m.filter((d) => d.status === "keep").sort((a, b) => (b.merit ?? 0) - (a.merit ?? 0))[0];
        if (best) notes.push(L("cull.note.newBest", { name: this.name(best), set: this.names(s).get(g) ?? g }));
        else if (old) notes.push(L("cull.note.noBest", { set: this.names(s).get(g) ?? g }));
      }
      for (const d of m) d.best = d === best;
    }
    this.flag(s);
  }
  private flag(s: S) {
    for (const d of s.dec) {
      const p = this.proposal.find((x) => x.id === d.id)!;
      d.edited = d.status !== p.proposed || d.group !== p.proposedGroup || (d.best !== p.proposedBest && d.group !== null && !!p.proposedGroup);
      d.finalStatus = d.status !== p.proposed ? d.status : null;
    }
    for (const x of s.sets) x.edited = s.dec.filter((d) => d.group === x.id && d.edited).length;
  }
  private clearReviewed(s: S, groups: Iterable<number | null>) { for (const g of groups) { const x = s.sets.find((r) => r.id === g); if (x) x.reviewed = false; } }

  private run(edit: CullEdit): { s: S; label: Label; notes: Label[] } | null {
    const before = this.now, s = copy(before), notes: Label[] = [];
    const by = (id: number) => s.dec.find((d) => d.id === id);
    const nums = this.names(before);
    const num = (g: number | null) => (g === null ? "" : nums.get(g) ?? g);
    const touched: (number | null)[] = [];
    let label: Label;
    const plural = (base: string, ds: CullDecision[], extra: Record<string, string | number> = {}) =>
      L(`cull.history.${base}_${ds.length === 1 ? "one" : "other"}`, { name: ds[0] ? this.name(ds[0]) : "", n: ds.length, ...extra });
    switch (edit.type) {
      case "setStatus": {
        const ds = edit.decisionIds.map(by).filter((d): d is CullDecision => !!d && d.status !== edit.status && !(edit.status === "keep" && d.best));
        if (!ds.length) return null;
        for (const d of ds) { d.status = edit.status; if (edit.status === "reject") d.best = false; touched.push(d.group); }
        this.normalize(s, touched, notes, before);
        label = plural(edit.status, ds); break;
      }
      case "flip": {
        const ds = edit.decisionIds.map(by).filter((d): d is CullDecision => !!d);
        if (!ds.length) return null;
        for (const d of ds) { d.status = d.status === "reject" ? "keep" : "reject"; if (d.status === "reject") d.best = false; touched.push(d.group); }
        this.normalize(s, touched, notes, before);
        label = plural("flip", ds); break;
      }
      case "makeBest": {
        const d = by(edit.decisionId);
        if (!d || (d.best && d.status === "keep")) return null;
        if (d.group === null) { d.status = "keep"; label = L("cull.history.best", { name: this.name(d) }); this.flag(s); break; }
        for (const o of s.dec) if (o.group === d.group) o.best = false;
        d.best = true; d.status = "keep"; touched.push(d.group);
        this.clearReviewed(s, touched); this.normalize(s, touched, notes, before);
        label = L("cull.history.best", { name: this.name(d) }); break;
      }
      case "move": {
        const ds = edit.decisionIds.map(by).filter((d): d is CullDecision => !!d);
        const t = edit.target;
        const moving = ds.filter((d) => (t.type === "single" ? d.group !== null : t.type === "set" ? d.group !== t.set : true));
        if (!moving.length) return null;
        let to: number | null = null;
        if (t.type === "set") to = t.set;
        else if (t.type === "newSet") {
          if (moving.length < 2) { for (const d of moving) { touched.push(d.group); d.group = null; d.best = false; } notes.push(L("cull.note.oneFrame")); to = null; }
          else { to = s.next++; s.sets.push({ id: to, origin: "new", min: null, max: null, reviewed: false, edited: 0 }); }
        }
        for (const d of moving) { touched.push(d.group); d.group = to; d.best = false; if (to !== null) { /* arrives as a keeper */ } }
        if (to !== null) {
          touched.push(to);
          const m = this.members(s, to);
          if (!m.some((d) => d.best) && !m.some((d) => d.status === "keep")) { m[0].status = "keep"; }
        }
        this.clearReviewed(s, touched); this.normalize(s, touched, notes, before);
        label = t.type === "single" ? plural("remove", moving) : t.type === "newSet" ? plural("newSet", moving) : plural("move", moving, { set: num(to) }); break;
      }
      case "merge": {
        const a = s.sets.find((x) => x.id === edit.a), b = s.sets.find((x) => x.id === edit.b);
        if (!a || !b || a === b) throw "two different sets are needed";
        const first = (g: number) => this.members(s, g)[0];
        const [keep, gone] = compareFrameKeys(first(a.id), first(b.id)) <= 0 ? [a, b] : [b, a];
        for (const d of s.dec) if (d.group === gone.id) d.group = keep.id;
        s.sets = s.sets.filter((x) => x !== gone);
        keep.origin = "merged"; keep.reviewed = false;
        const m = this.members(s, keep.id);
        if (edit.bestDecisionId !== null) for (const d of m) { d.best = d.id === edit.bestDecisionId; if (d.best) d.status = "keep"; }
        this.normalize(s, [keep.id], notes, before);
        notes.push(L(`cull.note.merged_${m.length === 1 ? "one" : "other"}`, { n: m.length }));
        label = L("cull.history.merge", { a: nums.get(edit.a) ?? edit.a, b: nums.get(edit.b) ?? edit.b }); break;
      }
      case "mergeMany": {
        const sets = edit.sets.map((g) => s.sets.find((x) => x.id === g));
        if (sets.length < 2 || new Set(edit.sets).size !== sets.length || sets.some((x) => !x)) throw "two different sets are needed";
        const order = [...edit.sets].sort((a, b) => compareFrameKeys(this.members(s, a)[0], this.members(s, b)[0]));
        const keep = s.sets.find((x) => x.id === order[0])!;
        for (const d of s.dec) if (d.group !== null && order.includes(d.group)) d.group = keep.id;
        s.sets = s.sets.filter((x) => x === keep || !order.includes(x.id));
        keep.origin = "merged"; keep.reviewed = false;
        const m = this.members(s, keep.id);
        if (edit.bestDecisionId !== null) for (const d of m) { d.best = d.id === edit.bestDecisionId; if (d.best) d.status = "keep"; }
        this.normalize(s, [keep.id], notes, before);
        notes.push(L("cull.note.merged_other", { n: m.length }));
        label = L("cull.history.mergeMany", { n: order.length }); break;
      }
      case "split": {
        const m = this.members(s, edit.set);
        const at = m.findIndex((d) => d.id === edit.atDecisionId);
        if (at < 1) throw "nothing to split before that frame";
        const n = s.next++;
        s.sets.push({ id: n, origin: "split", min: null, max: null, reviewed: false, edited: 0 });
        const rec = s.sets.find((x) => x.id === edit.set)!; rec.origin = "split"; rec.reviewed = false;
        for (const d of m.slice(at)) { d.group = n; d.best = false; }
        for (const g of [edit.set, n]) { const part = this.members(s, g); if (part.length > 1 && !part.some((d) => d.best)) { const k = part.filter((d) => d.status === "keep").sort((x, y) => (y.merit ?? 0) - (x.merit ?? 0))[0] ?? part[0]; k.status = "keep"; k.best = true; } }
        this.normalize(s, [edit.set, n], notes, before);
        label = L("cull.history.split", { set: nums.get(edit.set) ?? edit.set, name: this.name(by(edit.atDecisionId)!) }); break;
      }
      case "review": {
        const todo = edit.sets.map((g) => s.sets.find((x) => x.id === g)).filter((x): x is CullSet => !!x && x.reviewed !== edit.reviewed);
        if (!todo.length) return null;
        for (const x of todo) x.reviewed = edit.reviewed;
        label = todo.length > 1 ? L("cull.history.reviewedMany", { n: todo.length }) : L(edit.reviewed ? "cull.history.reviewed" : "cull.history.unreviewed", { set: nums.get(todo[0].id) ?? todo[0].id }); break;
      }
      case "limits": {
        const x = s.sets.find((r) => r.id === edit.set);
        if (!x) throw "no such set";
        if (edit.min !== null && edit.max !== null && edit.min > edit.max) throw "at least is more than at most";
        x.min = edit.min; x.max = edit.max;
        const m = this.members(s, edit.set).sort((p, q) => (q.merit ?? 0) - (p.merit ?? 0));
        const keepers = m.filter((d) => d.status === "keep");
        if (edit.max !== null) for (const d of keepers.slice(Math.max(1, edit.max))) if (!d.best) d.status = "reject";
        const kept = () => m.filter((d) => d.status === "keep").length;
        if (edit.min !== null) for (const d of m) { if (kept() >= edit.min) break; if (d.status === "reject") d.status = "keep"; }
        this.normalize(s, [edit.set], notes, before);
        notes.push(L("cull.note.limits", { set: nums.get(edit.set) ?? edit.set, kept: kept(), total: m.length }));
        label = L("cull.history.limits", { set: nums.get(edit.set) ?? edit.set, min: edit.min ?? "any", max: edit.max ?? "any" }); break;
      }
      case "limitsAll": {
        if (edit.min !== null && edit.max !== null && edit.min > edit.max) throw "at least is more than at most";
        for (const x of s.sets) {
          x.min = edit.min; x.max = edit.max;
          const m = this.members(s, x.id).sort((p, q) => (q.merit ?? 0) - (p.merit ?? 0));
          if (edit.max !== null) for (const d of m.filter((k) => k.status === "keep").slice(Math.max(1, edit.max))) if (!d.best) d.status = "reject";
          if (edit.min !== null) for (const d of m) { if (m.filter((k) => k.status === "keep").length >= edit.min) break; if (d.status === "reject") d.status = "keep"; }
          this.normalize(s, [x.id], notes, before);
        }
        label = L("cull.history.limitsAll", { min: edit.min ?? "any", max: edit.max ?? "any" }); break;
      }
      case "keepAll": { for (const d of this.members(s, edit.set)) d.status = "keep"; this.normalize(s, [edit.set], notes, before); label = L("cull.history.keepAll", { set: nums.get(edit.set) ?? edit.set }); break; }
      case "bestOnly": { for (const d of this.members(s, edit.set)) if (!d.best) d.status = "reject"; this.normalize(s, [edit.set], notes, before); label = L("cull.history.bestOnly", { set: nums.get(edit.set) ?? edit.set }); break; }
      case "revert": {
        const ds = edit.decisionIds.map(by).filter((d): d is CullDecision => !!d && !!d.edited);
        if (!ds.length) return null;
        for (const d of ds) { const p = this.proposal.find((x) => x.id === d.id)!; touched.push(d.group, p.proposedGroup ?? null); d.status = p.proposed; d.group = p.proposedGroup ?? null; d.best = !!p.proposedBest; }
        for (const g of touched) if (g !== null && !s.sets.some((x) => x.id === g)) s.sets.push({ id: g, origin: "auto", min: null, max: null, reviewed: false, edited: 0 });
        this.normalize(s, touched, notes, before);
        label = plural("revert", ds); break;
      }
    }
    return { s, label, notes };
  }

  diff(a: S, b: S): Pick<CullEditResult, "decisions" | "sets" | "removedSets"> {
    const was = new Map(a.dec.map((d) => [d.id, JSON.stringify(d)]));
    const decisions = b.dec.filter((d) => was.get(d.id) !== JSON.stringify(d));
    const old = new Map(a.sets.map((x) => [x.id, JSON.stringify(x)]));
    return { decisions, sets: b.sets.filter((x) => old.get(x.id) !== JSON.stringify(x)), removedSets: a.sets.filter((x) => !b.sets.some((y) => y.id === x.id)).map((x) => x.id) };
  }
  result(a: S, b: S, notes: Label[] = []): CullEditResult {
    return { ...this.diff(a, b), notes, history: this.history(), session: this.sessionOf(b), changes: [] };
  }

  edit(edit: CullEdit): CullEditResult {
    const before = this.now;
    const r = this.run(edit);
    if (!r) return this.result(before, before);
    this.states.length = this.cursor + 1; this.entries.length = this.cursor;
    this.states.push(r.s); this.entries.push({ seq: ++this.seq, at: 1, label: r.label }); this.cursor++;
    if (this.entries.length > 500) { this.entries.shift(); this.states.shift(); this.cursor--; }
    return this.result(before, this.now, r.notes);
  }
  go(to: number): CullEditResult {
    const before = this.now;
    this.cursor = Math.max(0, Math.min(this.entries.length, to));
    return this.result(before, this.now);
  }
}

// every thumbnail is drawn here, once per hue, as thumb_cached would send it: a gradient and a bird-sized disc. Drawing
// is not what the harness measures (the real thumbnails come from the engine), so a step through the sets costs the
// page's own work and nothing more
const HUES = 12;
const drawn: Promise<ArrayBuffer>[] = [];
function draw(k: number): Promise<ArrayBuffer> {
  const w = 600, h = 400;
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const g = c.getContext("2d")!;
  const hue = (k * 360) / HUES;
  const grad = g.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, `hsl(${hue} 45% 38%)`); grad.addColorStop(1, `hsl(${(hue + 50) % 360} 55% 22%)`);
  g.fillStyle = grad; g.fillRect(0, 0, w, h);
  g.fillStyle = "rgba(255,255,255,.12)"; g.beginPath(); g.ellipse(w * .5, h * .55, w * .18, h * .26, 0, 0, Math.PI * 2); g.fill();
  return new Promise((ok) => c.toBlob((b) => void b!.arrayBuffer().then(ok), "image/jpeg", 0.8));
}
export function drawThumb(path: string, _edge: number): Promise<ArrayBuffer> {
  const id = Number(/_DSC(\d+)/.exec(path)?.[1] ?? 0) - 2200;
  const k = id % HUES;
  return (drawn[k] ??= draw(k)).then((b) => b.slice(0));
}
