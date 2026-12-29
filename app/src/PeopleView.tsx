// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// People, in the grid's place: the consent card while it is off, then one toolbar (the sections, a search, what the scan
// is doing, the face size and the options menu) over one virtualised grid. People holds the "Same person?" cards, the
// named people and the groups with no name; Single faces and Hidden hold the rest. A name is edited in its tile, a
// right-click opens the actions, and the selection bar and the Undo line float over the grid's foot, so they move
// nothing. The state is peopleStore.ts's and the rules are peopleModel.ts's; this file is the layout and the wiring.
import "./people.css";
import { Settings2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FaceRow, PackInfo } from "./bindings";
import type { ActionId } from "./aiPacks";
import { createUndoTimer } from "./undoTimer";
import { direction, formatNumber, t } from "./i18n";
import { PeopleConsent } from "./PeopleConsent";
import { Crop, PeopleGrid, type GridOverlay } from "./PeopleGrid";
import { PeopleMenu, type MenuItem, type MenuState } from "./PeopleMenu";
import { Modal } from "./PeopleModal";
import { InlineName, type NameEnd } from "./PeopleName";
import { PeoplePick, type Picked } from "./PeoplePick";
import { PeopleSuggest, type Ask } from "./PeopleSuggest";
import { PersonHeader, type PageTab } from "./PersonPage";
import { SegmentedControl } from "./SegmentedControl";
import { PersonPhotos } from "./PersonPhotos";
import {
  ASKS, NO_SEL, SECTIONS, groupKey, maybeKey, peopleBlocks, SMALL_GROUP, personKey, TILE_DEFAULT, TILE_MAX, TILE_MIN, joinPlan, keepSelected, lookAlikes, scanNotes, suggestRows, undoMs, sectionCounts, sectionTiles, select, stableOrder, viewKind,
  type Intent, type Section, type Sel, type SelAction, type Tile, type UndoEntry,
} from "./peopleModel";
import {
  clearUndo, confirmTiles, deleteAllFaceData, facesOf, groupFaces, setPeople, ignoreTiles, failedPhotos, loadMoreIgnored, loadMoreUnknown, maybeFaces, mergeGroups, mergePeople, nameTiles, notPerson, notSame, personFaces,
  refreshAll, renamePerson, requestPerson, scopeFolderPath, restorePeople, retryFailed, unignoreFaces, setCover, togglePause, turnOff, turnOn, undoLast, usePeople, type NameTarget, type Scope,
} from "./peopleStore";
import { settings } from "./settings";

const SIZE_KEY = "people.tile";
const readSize = () => { const n = Number(settings.get(SIZE_KEY)); return n >= TILE_MIN && n <= TILE_MAX ? n : TILE_DEFAULT; };

export type Dialog =
  | { kind: "merge"; ids: number[]; into: number; groups?: string[] }   // `groups`: unnamed ones that join as well
  | { kind: "pick"; mode: "merge" | "move"; keys: string[]; title: string }
  | { kind: "cover"; id: number; faces: FaceRow[] }
  | { kind: "delete" }
  | { kind: "failed"; paths: string[] }
  | { kind: "off" };

export const undoText = (u: UndoEntry) => {
  const v = { n: u.n, count: formatNumber(u.n), name: u.name, other: u.other };
  return t(`people.undo.${u.kind}`, v);
};

export type PeopleViewProps = {
  folder: string | null;                 // the open folder: the scan's other scope
  hasCatalog: boolean;
  pack: PackInfo | null;
  packBusy?: boolean;
  onPack: (a: ActionId) => void;
  onOpenPhoto?: (path: string) => void;                    // a person's photo opened from their page
  onOpenGrid?: (p: { uid: string; name: string }) => void;  // the person as a Find filter, in the Grid
};

// resolves once the pointer that is down is up again and its click has been handled, undefined when none is down
let pressed = false;
if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", () => { pressed = true; }, true);
  for (const x of ["pointerup", "pointercancel"]) window.addEventListener(x, () => { pressed = false; }, true);
}
const PRESS_MS = 5000;   // a release that never comes (the window lost the pointer)
const afterPress = (): Promise<void> | undefined => !pressed ? undefined : new Promise((done) => {
  const go = () => {
    clearTimeout(late); window.removeEventListener("pointerup", go, true); window.removeEventListener("pointercancel", go, true);
    setTimeout(done, 0);
  };
  const late = setTimeout(go, PRESS_MS);
  window.addEventListener("pointerup", go, true); window.addEventListener("pointercancel", go, true);
});

export function PeopleView({ folder, hasCatalog, pack, packBusy = false, onPack, onOpenPhoto, onOpenGrid }: PeopleViewProps) {
  const s = usePeople();
  const dir = direction === "rtl" ? "rtl" : "ltr";
  const kind = viewKind(s.status, s.failed, s.scan, s.loaded);
  const [section, setSection] = useState<Section>("people");
  const [sheet, setSheet] = useState<{ key: string; title: string; faces: FaceRow[]; person?: number } | null>(null);
  // a person's page: their Photos (the app's grid) or their Faces (the sheet grid with the review actions)
  const [page, setPage] = useState<{ id: number; tab: PageTab } | null>(null);
  const [pageTick, setPageTick] = useState(0);
  const [sel, setSel] = useState<Sel>(NO_SEL);
  const [size, setSize] = useState(readSize);
  const [query, setQuery] = useState("");
  const [naming, setNaming] = useState<{ keys: string[]; at: string; seed: string; faces: number; group: boolean; tile: Tile; ids: Promise<number[]> } | null>(null);
  const [renameKey, setRenameKey] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [editName, setEditName] = useState(false);          // the name on a person's page
  const [showSmall, setShowSmall] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);

  const data = s.data;
  const counts = useMemo(() => sectionCounts(data, s.status?.totals ?? null), [data, s.status?.totals]);
  const rows = useMemo(() => suggestRows(s.suggestions, data, dismissed), [s.suggestions, data, dismissed]);
  const sizes = useMemo(() => new Map(data.groups.map((g) => [g.id, g.size])), [data.groups]);
  // a group that looks like someone named says so under its face until a person confirms it
  const looks = useMemo(() => {
    const byId = new Map(data.people.map((p) => [p.id, p.name]));
    return new Map([...lookAlikes(rows)].map(([k, id]) => [k, byId.get(id) ?? ""] as [string, string]).filter(([, n]) => n));
  }, [rows, data.people]);
  const names = useMemo(() => new Map(data.people.filter((p) => p.state === "active").map((p) => [p.id, p.name])), [data.people]);

  // a request from another view (Statistics): that person's page, once the people are here
  useEffect(() => {
    if (s.openPerson !== null && s.loaded) { setPage({ id: s.openPerson, tab: "photos" }); requestPerson(null); }
  }, [s.openPerson, s.loaded]);
  const pagePerson = page ? data.people.find((x) => x.id === page.id) ?? null : null;
  useEffect(() => {
    if (!page || page.tab !== "faces") { setSheet((cur) => (cur?.person ? null : cur)); return; }
    let alive = true;
    void Promise.all([personFaces(page.id, 2000), maybeFaces(page.id, 500)]).then(([own, maybe]) => {
      if (!alive) return;
      const seen = new Set(own.map((f) => f.id));
      setSheet({ key: `person:${page.id}`, title: pagePerson?.name ?? "", faces: [...own, ...maybe.filter((f) => !seen.has(f.id))], person: page.id });
    }, () => {});
    return () => { alive = false; };
  }, [page?.id, page?.tab, pageTick]);   // eslint-disable-line react-hooks/exhaustive-deps
  // the face data was replaced (a restore): the ids an open page, group or name field holds mean other faces now
  const instance = s.status?.instance ?? null, instanceWas = useRef(instance);
  useEffect(() => {
    if (instanceWas.current && instance && instanceWas.current !== instance) { setPage(null); setSheet(null); setNaming(null); setSel(NO_SEL); }
    if (instance) instanceWas.current = instance;
  }, [instance]);
  // a person who is gone (merged, ignored) takes the page with them
  useEffect(() => { if (page && s.loaded && !pagePerson) { setPage(null); setSheet(null); } }, [page, pagePerson, s.loaded]);
  // tiles keep the order the user is looking at; only a section change or a sort starts it afresh
  const order = useRef<{ id: string; keys: string[] }>({ id: "", keys: [] });
  // small groups that have been on screen stay there until the section is left, however many bigger ones a scan adds
  const smallSeen = useRef(false);
  const blocksOf = (list: Tile[]) => {
    const b = peopleBlocks(list, showSmall || smallSeen.current);
    if (!b.hidden && b.tiles.some((x) => x.kind === "group" && x.size <= SMALL_GROUP)) smallSeen.current = true;
    return b;
  };
  const { tiles, named, unnamed, hidden } = useMemo(() => {
    const id = sheet ? `sheet:${sheet.key}` : section;
    const base: Tile[] = sheet ? sheet.faces.map((f) => ({ key: `f:${f.id}`, kind: "face" as const, id: f.id, path: f.path, maybe: f.suggested_person, person: f.person_id }))
      : sectionTiles(section, data);
    // a tile whose name is being typed stays until the field closes, whatever a refresh says: the text is not lost
    if (naming && !base.some((x) => x.key === naming.at)) base.push(naming.tile);
    const out = stableOrder(order.current.id === id ? order.current.keys : null, base);
    order.current = { id, keys: out.map((x) => x.key) };
    const q = query.trim().toLowerCase();
    const found = q ? out.filter((x) => x.kind === "person" && x.name.toLowerCase().includes(q)) : out;
    return sheet || section !== "people" ? { tiles: found, named: 0, unnamed: 0, hidden: 0 } : blocksOf(found);
  }, [section, sheet, data, query, showSmall, naming]);
  const home = section === "people" && !sheet && !page;
  const keys = useMemo(() => tiles.map((x) => x.key), [tiles]);
  const byKey = useMemo(() => new Map(tiles.map((x) => [x.key, x])), [tiles]);
  const keysWere = useRef(keys);
  useEffect(() => { const was = keysWere.current; keysWere.current = keys; setSel((p) => keepSelected(p, keys, was)); }, [keys]);

  // the questions over the grid: faces suggested for someone, then the pairs the analysis found. Once the row has been up
  // it keeps its place, empty or not, until the section changes, so the last answer moves nothing under the pointer. The cards
  // keep their order for the same reason: new ones join at the end
  const askOrder = useRef<string[]>([]);
  const asks = useMemo<Ask[]>(() => {
    const now: Ask[] = [
    ...data.people.filter((p) => p.state === "active" && p.suggestions > 0 && !dismissed.has(maybeKey(p.id))).sort((a, b) => b.suggestions - a.suggestions)
      .map((p): Ask => ({ key: maybeKey(p.id), kind: "maybe", person: p.id, n: p.suggestions })),
    ...rows];
    const place = new Map(askOrder.current.map((k, i) => [k, i]));
    const out = now.map((a, i) => ({ a, at: place.get(a.key) ?? place.size + i })).sort((x, y) => x.at - y.at).map((x) => x.a);
    askOrder.current = out.map((x) => x.key);
    return out;
  }, [data.people, rows, dismissed]);
  const asked = useRef(false);
  if (home && asks.length) asked.current = true;
  const apply = useCallback((a: SelAction) => setSel((p) => select(p, a, keys)), [keys]);
  const goSection = (x: Section) => {
    if (x !== section) { setShowSmall(false); asked.current = false; smallSeen.current = false; }
    setPage(null); setSection(x); setSheet(null); setSel(NO_SEL); setNaming(null); setQuery("");
  };
  const selected = [...sel.keys].map((k) => byKey.get(k)).filter((x): x is Tile => !!x);
  const target = selected.length ? selected : tiles[sel.active] ? [tiles[sel.active]] : [];
  const nameable = target.filter((x) => x.kind !== "person");

  // ---- actions ----
  // the keyboard goes back to the grid when a field closes and nothing else has taken it
  const refocus = () => { setTimeout(() => { if (document.activeElement === document.body) root.current?.querySelector<HTMLElement>(".people-scroll")?.focus({ preventScroll: true }); }, 0); };
  const openGroup = async (id: number) => {
    const faces = await groupFaces(id);
    if (!faces.length) { setPeople({ error: t("people.changed") }); void refreshAll(true); return; }
    setSheet({ key: groupKey(id), title: t("people.group.hint"), faces });
    setSel(NO_SEL);
  };
  const openMaybe = async (person: number) => {
    const faces = await maybeFaces(person);
    setSheet({ key: maybeKey(person), title: t("people.suggest.maybe", { name: names.get(person) ?? "" }), faces });
    setSel(NO_SEL);
  };
  const openPerson = (id: number) => { setPage({ id, tab: "photos" }); setEditName(false); setSel(NO_SEL); };
  const open = (x: Tile | undefined) => {
    if (x?.kind === "person" && !x.ignored) openPerson(x.id);
    else if (x?.kind === "group") void openGroup(x.id);
  };
  const nameThese = (list: Tile[], seed = "") => {
    const some = list.filter((x) => x.kind !== "person");
    if (!some.length) return;
    // what is named is faces: a group stands for all of its faces. The field is on the active tile, or the first
    const at = some.find((x) => x.key === tiles[sel.active]?.key) ?? some[0];
    // the faces are asked for now: a regroup while the name is typed does not change who gets it
    const ids = facesOf(some.map((x) => x.key));
    // a group that is gone is said now, not after a name was typed for it
    ids.then((f) => {
      if (f.length) return;
      setNaming((cur) => (cur?.ids === ids ? null : cur));
      setPeople({ error: t("people.changed") }); void refreshAll(true);
    }, () => { /* said when the name is saved */ });
    setNaming({ tile: at, ids, keys: some.map((x) => x.key), at: at.key, seed, faces: some.reduce((n, x) => n + (x.kind === "group" ? x.size : 1), 0), group: some.length === 1 && at.kind === "group" });
  };
  // the next tile with no name after `key`, in the order shown, leaving out what was just named
  const nextUnnamed = (key: string, gone: ReadonlySet<string>) => tiles.slice(keys.indexOf(key) + 1).find((x) => x.kind !== "person" && !gone.has(x.key));
  const goTo = (x: Tile, left: string[]) => setSel(select(NO_SEL, { type: "click", index: Math.max(0, left.indexOf(x.key)) }, left));
  const finishNaming = (to: NameTarget, how: NameEnd) => {
    if (!naming) return;
    const was = naming, gone = new Set(was.keys);
    setNaming(null);
    // the named tiles leave: off the grid in this same step, so the active tile is the one the user sees
    const leaveSheet = () => setSheet((cur) => {
      if (!cur) return cur;
      const rest = cur.faces.filter((f) => !gone.has(`f:${f.id}`));
      return rest.length === cur.faces.length ? cur : rest.length ? { ...cur, faces: rest } : null;
    });
    // the focus went elsewhere: the save is in the line before whatever the press asks for, but what was pressed keeps
    // its place until the press has landed, and is what is selected
    if (how === "blur") {
      const press = afterPress();
      void nameTiles(was.keys, to, was.ids, press);
      if (press) void press.then(leaveSheet); else leaveSheet();
      return;
    }
    const left = keys.filter((k) => !gone.has(k));
    const after = nextUnnamed(was.at, gone);
    keysWere.current = left;
    if (after) goTo(after, left); else setSel(NO_SEL);
    if (how === "next" && after) nameThese([after]); else refocus();
    leaveSheet();
    void nameTiles(was.keys, to, was.ids);
  };
  const skipNaming = () => {
    if (!naming) return;
    const after = nextUnnamed(naming.at, new Set(naming.keys));
    setNaming(null);
    if (after) { goTo(after, keys); nameThese([after]); } else refocus();
  };
  const rename = async (key: string, name: string | null) => {
    setRenameKey(null);
    refocus();
    const tile = byKey.get(key);
    if (!name || !tile || tile.kind !== "person") return;
    await renameById(tile.id, tile.name, name);
  };
  // from a tile's caption or a person's page: a name that exists offers the merge instead
  const renameById = async (id: number, old: string, name: string) => {
    if (name.trim() === old) return;
    const other = data.people.find((p) => p.state === "active" && p.id !== id && p.name.toLowerCase() === name.trim().toLowerCase());
    if (other) { setDialog({ kind: "merge", ids: [id], into: other.id }); return; }
    await renamePerson(id, name.trim());
  };
  const answer = (r: Ask, yes: boolean) => {
    const person = (id: number) => data.people.find((p) => p.id === id);
    if (r.kind === "maybe") {
      if (yes) void confirmTiles([maybeKey(r.person)], names);
      else void notPerson([maybeKey(r.person)], new Map(), names);
    } else if (r.kind === "group_person") {
      const p = person(r.b);
      if (!p) return;
      if (yes) void nameTiles([groupKey(r.a)], { kind: "person", id: p.id, name: p.name });
      else void notPerson([groupKey(r.a)], new Map([[groupKey(r.a), r.b]]), names);
    } else if (!yes) {
      const side = r.kind === "groups" ? "group" : "person";
      void notSame({ kind: side, id: r.a }, { kind: side, id: r.b });
      setDismissed((d) => new Set([...d, r.key]));
    } else if (r.kind === "groups") join([r.a, r.b]);
    else {
      const a = person(r.a), b = person(r.b);
      if (a && b) setDialog({ kind: "merge", ids: [a.id, b.id], into: b.photos > a.photos ? b.id : a.id });
    }
  };
  const look = (r: Ask) => { if (r.kind === "maybe") void openMaybe(r.person); else if (r.kind === "people") openPerson(r.a); else void openGroup(r.a); };
  // unnamed groups made one: the biggest takes the others in, no name needed
  const join = (ids: number[]) => {
    const plan = joinPlan(ids, sizes);
    if (plan) void mergeGroups(plan.from, plan.into);
    setSel(NO_SEL);
  };
  // what is selected, made one person: groups alone join, groups with one person go to them, people ask first
  const mergeSelected = () => {
    const who = selected.flatMap((x) => (x.kind === "person" ? [x] : [])).sort((a, b) => b.photos - a.photos);
    const groups = selected.flatMap((x) => (x.kind === "group" ? [x] : []));
    if (who.length + groups.length < 2) { const x = target[0]; if (x) askMergeWith(x); return; }
    if (!who.length) { join(groups.map((g) => g.id)); return; }
    if (who.length === 1) { void nameTiles(groups.map((g) => g.key), { kind: "person", id: who[0].id, name: who[0].name }); setSel(NO_SEL); return; }
    setDialog({ kind: "merge", ids: who.map((p) => p.id), into: who[0].id, groups: groups.map((g) => g.key) });
  };
  const askMergeWith = (x: Tile) => {
    if (x.kind === "face") return;
    setDialog({ kind: "pick", mode: "merge", keys: [x.key], title: x.kind === "person" ? t("people.pick.merge", { name: x.name }) : t("people.pick.mergeGroup") });
  };
  const picked = (d: Extract<Dialog, { kind: "pick" }>, to: Picked) => {
    setDialog(null);
    if (d.mode === "move") { if (to.kind !== "group") void nameTiles(d.keys, to).then(afterPage); return; }
    const from = d.keys[0], id = Number(from.slice(2));
    if (from.startsWith("p:")) {
      if (to.kind === "person") setDialog({ kind: "merge", ids: [id], into: to.id });
      else if (to.kind === "group") void nameTiles([groupKey(to.id)], { kind: "person", id, name: names.get(id) ?? "" });
    } else if (to.kind === "group") join([id, to.id]);
    else void nameTiles([from], to);
    setSel(NO_SEL);
  };
  const askCover = async (id: number) => { setDialog({ kind: "cover", id, faces: await personFaces(id) }); };
  const restore = (list: Tile[]) => {
    void restorePeople(list.flatMap((x) => (x.kind === "person" ? [x.id] : [])));
    void unignoreFaces(list.filter((x) => x.kind === "face").map((x) => x.key));
    setSel(NO_SEL);
  };
  const ignore = () => {
    if (section === "ignored" && !sheet) {
      restore(target);
      return;
    }
    const k = target.map((x) => x.key);
    if (k.length) void ignoreTiles(k);
    setSel(NO_SEL);
  };
  const facePage = !!page && page.tab === "faces" && !!sheet?.person;
  const afterPage = () => { setSel(NO_SEL); setTimeout(() => setPageTick((n) => n + 1), 400); };
  const pageNotThem = (list = target) => {
    if (!page) return;
    void notPerson(list.map((x) => x.key), new Map(list.map((x) => [x.key, page.id] as [string, number])), names).then(afterPage);
  };
  const pageNotFace = (list = target) => { void ignoreTiles(list.map((x) => x.key)).then(afterPage); };
  const pageConfirm = (list = target) => {
    if (!page || !pagePerson) return;
    void nameTiles(list.filter((x) => x.kind === "face" && x.maybe === page.id).map((x) => x.key), { kind: "person", id: page.id, name: pagePerson.name }).then(afterPage);
  };
  // a face or group that is no face; one suggested for somebody is only not theirs
  const reject = () => {
    const maybes = new Map<string, number | null>(target.map((x) => [x.key, x.kind === "face" ? x.maybe : null]));
    const withPerson = target.filter((x) => maybes.get(x.key) != null).map((x) => x.key);
    if (withPerson.length) void notPerson(withPerson, maybes, names);
    const rest = target.filter((x) => maybes.get(x.key) == null && x.kind !== "person").map((x) => x.key);
    if (rest.length) void ignoreTiles(rest);
    dropFromSheet(target.map((x) => x.key));
    setSel(NO_SEL);
  };
  const confirmFaces = () => {
    const by = new Map<number, string[]>();
    for (const x of target) if (x.kind === "face" && x.maybe != null) by.set(x.maybe, [...(by.get(x.maybe) ?? []), x.key]);
    for (const [id, list] of by) void nameTiles(list, { kind: "person", id, name: names.get(id) ?? "" });
    dropFromSheet([...by.values()].flat());
    setSel(NO_SEL);
  };
  // a group's or a suggestion's open faces lose what was just answered
  const dropFromSheet = (list: string[]) => {
    if (!sheet || sheet.person) return;
    const gone = new Set(list), rest = sheet.faces.filter((f) => !gone.has(`f:${f.id}`));
    setSheet(rest.length ? { ...sheet, faces: rest } : null);
  };
  // the open group, hidden whole without going back: the faces that are shown, whatever a regroup has made of it since
  const hideGroup = () => {
    if (!sheet?.key.startsWith("g:")) return;
    void ignoreTiles([sheet.key], Promise.resolve(sheet.faces.map((f) => f.id)));
    setNaming(null); setSheet(null); setSel(NO_SEL);
  };
  const act = (i: Intent, tile?: Tile) => {
    const on = tile ?? tiles[sel.active];
    switch (i.kind) {
      case "name": if (!facePage) nameThese(tile ? [tile] : nameable, i.seed); break;
      case "open": open(on); break;
      case "rename": if (on?.kind === "person") setRenameKey(on.key); break;
      case "merge": mergeSelected(); break;
      case "ignore": ignore(); break;
      case "reject": if (facePage) pageNotFace(); else reject(); break;
      case "cover": if (on?.kind === "person") void askCover(on.id); break;
      case "undo": if (s.undo) void undoLast(); break;
      case "clear": if (!sel.keys.size && page) { setPage(null); setSheet(null); } else if (!sel.keys.size && sheet) setSheet(null); setNaming(null); break;
      default: break;
    }
  };

  // ---- menus: a tile's, a person page's and the view's ----
  const inGrid = (id: number) => { const p = data.people.find((x) => x.id === id); if (p) onOpenGrid?.({ uid: p.uid, name: p.name }); };
  const personItems = (id: number, onPage: boolean): MenuItem[] => {
    const x = data.people.find((p) => p.id === id);
    if (!x) return [];
    return [
      ...(onPage ? [] : [{ label: t("people.menu.open"), run: () => openPerson(id), hint: "↩" }]),
      { label: t("people.page.openGrid"), run: () => inGrid(id), disabled: !onOpenGrid }, "sep",
      { label: t("people.act.rename"), run: () => { if (onPage) setEditName(true); else setRenameKey(personKey(id)); }, hint: onPage ? undefined : "F2" },
      { label: t("people.act.cover"), run: () => { void askCover(id); }, hint: onPage ? undefined : "C" },
      { label: t("people.act.mergeWith"), run: () => setDialog({ kind: "pick", mode: "merge", keys: [personKey(id)], title: t("people.pick.merge", { name: x.name }) }), hint: onPage ? undefined : "M" }, "sep",
      { label: t("people.act.ignore"), run: () => { void ignoreTiles([personKey(id)]); setSel(NO_SEL); if (onPage) setPage(null); }, hint: onPage ? undefined : "H" },
    ];
  };
  const openMenu = (x: Tile, px: number, py: number) => {
    // the menu is for the selection when the tile is part of it (the grid selects a tile that is not first)
    const many = sel.keys.size > 1 && sel.keys.has(x.key);
    if (!many) setSel((p) => select(p, { type: "click", index: keys.indexOf(x.key) }, keys));
    const list = many ? selected : [x], ks = list.map((y) => y.key);
    const faces = list.flatMap((y) => (y.kind === "face" ? [y] : []));
    let items: MenuItem[];
    if (section === "ignored" && !sheet) items = [{ label: t("people.act.restore"), run: () => restore(list), hint: "H" }];
    else if (facePage && page && pagePerson) items = [
      ...(faces.some((f) => f.maybe === page.id) ? [{ label: t("people.act.confirm"), run: () => pageConfirm(list) }] : []),
      ...(many ? [] : [{ label: t("people.page.useCover"), run: () => { void setCover(page.id, faces[0].id); } }]),
      { label: t("people.act.move"), run: () => setDialog({ kind: "pick", mode: "move", keys: ks, title: t("people.pick.move") }) }, "sep",
      { label: t("people.act.notNamed", { name: pagePerson.name }), run: () => pageNotThem(list) },
      { label: t("people.act.notFace"), run: () => pageNotFace(list) }];
    else if (many) items = [
      ...(nameable.length ? [{ label: t("people.act.name"), run: () => nameThese(list) }] : []),
      ...(faces.length ? [] : [{ label: t("people.act.merge"), run: mergeSelected }]), "sep",
      ...(faces.length === list.length ? [{ label: t("people.act.notFace"), run: reject }] : [{ label: t("people.act.ignore"), run: ignore }])];
    else if (x.kind === "person") items = personItems(x.id, false);
    else if (x.kind === "group") items = [
      { label: t("people.menu.faces"), run: () => { void openGroup(x.id); }, hint: "↩" },
      { label: t("people.act.name"), run: () => nameThese([x]), hint: "F2" },
      { label: t("people.act.mergeWith"), run: () => askMergeWith(x) }, "sep",
      { label: t("people.act.ignore"), run: () => { void ignoreTiles(ks); setSel(NO_SEL); } }];
    else items = [
      ...(x.maybe != null && names.has(x.maybe) ? [
        { label: t("people.menu.is", { name: names.get(x.maybe)! }), run: () => { void nameTiles(ks, { kind: "person", id: x.maybe!, name: names.get(x.maybe!) ?? "" }); dropFromSheet(ks); } },
        { label: t("people.act.notNamed", { name: names.get(x.maybe)! }), run: () => { void notPerson(ks, new Map([[x.key, x.maybe]]), names); dropFromSheet(ks); } }, "sep" as const] : []),
      { label: t("people.act.name"), run: () => nameThese([x]), hint: "F2" },
      { label: t("people.act.notFace"), run: () => { void ignoreTiles(ks); dropFromSheet(ks); setSel(NO_SEL); } }];
    setMenu({ x: px, y: py, items });
  };

  // ---- the Undo line ----
  const timer = useRef<ReturnType<typeof createUndoTimer> | null>(null);
  useEffect(() => {
    timer.current?.cancel();
    // a change to many faces (a whole group) stays up longer
    timer.current = createUndoTimer(() => clearUndo(), s.undo ? undoMs(s.undo.n) : undefined);
    if (s.undo) timer.current.start();
  }, [s.undo?.id]);
  // Ctrl or Cmd+Z takes back the latest change while People is up and no text field has the keyboard: the app's own
  // Ctrl+Z is the edit history, which is not what the view is showing
  const undoRef = useRef(s);
  undoRef.current = s;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || (e.key !== "z" && e.key !== "Z")) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return;
      if (document.querySelector(".modal-backdrop")) return;
      const cur = undoRef.current;
      if (!cur.undo && !cur.status?.undo) return;
      e.preventDefault(); e.stopPropagation();
      void undoLast();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  useEffect(() => () => timer.current?.cancel(), []);
  // Escape goes back one step wherever the keyboard is (a page just opened, a tab, a button): the selection, then the
  // page or the group, and only then is it the app's, which closes People. Fields, menus, dialogs and the grid itself
  // answer it first and stop it here
  const back = useRef<() => boolean>(() => false);
  back.current = () => {
    if (sel.keys.size) setSel(NO_SEL);
    else if (page || sheet) { setPage(null); setSheet(null); }
    else return false;
    return true;
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key !== "Escape" || e.defaultPrevented || el?.isContentEditable || (el && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) && (el as HTMLInputElement).type !== "range")) return;
      if (document.querySelector(".modal-backdrop")) return;
      if (back.current()) e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  // what was double-clicked or pressed is gone with the old page: the keyboard goes to the new one's grid
  const place = `${sheet?.key ?? ""}|${page?.id ?? ""}|${page?.tab ?? ""}`, placeWas = useRef(place);
  useEffect(() => { if (placeWas.current !== place) { placeWas.current = place; refocus(); } }, [place]);   // eslint-disable-line react-hooks/exhaustive-deps

  // ---- rows ----
  const scan = s.scan;
  // the count as far as it is known, and the time left only once photos have been timed: never a placeholder
  const stripText = scan.kind === "scanning"
    ? scan.total === null ? t("people.scan.lineCount", { done: formatNumber(scan.done), n: scan.done })
      : scan.left === null ? t("people.scan.lineNoEta", { done: formatNumber(scan.done), total: formatNumber(scan.total) })
      : t("people.scan.line", { done: formatNumber(scan.done), total: formatNumber(scan.total), left: etaText(scan.left) })
    : scan.kind === "paused" ? t("people.scan.paused", { n: scan.total == null ? 0 : Math.max(0, scan.total - scan.done), count: formatNumber(scan.total == null ? 0 : Math.max(0, scan.total - scan.done)) })
    : scan.kind === "waiting" ? t("people.scan.counting")
    : scan.kind === "retrying" ? t("people.scan.retrying", { reason: scan.reason ?? "" })
    : scan.kind === "blocked" ? t("people.scan.blocked", { reason: scan.reason ?? "" }) : "";
  const notes = scanNotes(s.status);
  const stripTone = scan.kind === "blocked" ? "bad" : scan.kind === "retrying" ? "warn" : undefined;
  const stripAction = scan.kind === "paused" ? { label: t("people.resume"), run: togglePause }
    : scan.kind === "blocked" || scan.kind === "retrying" ? { label: t("people.scan.tryAgain"), run: retryFailed } : null;

  // what the scan covers, in words: the folder that was chosen, or the Catalog
  const folderScope = settings.get("faces.scope") === "folder";
  const scopeFolder = scopeFolderPath(folder);
  const scopeText = scopeFolder ? t("people.scope.folder", { name: scopeFolder.split(/[\\/]/).filter(Boolean).pop() ?? scopeFolder }) : folderScope ? t("people.scope.folderOnly") : t("people.scope.catalog");
  const sectionLabel = (x: Section) => t(`people.section.${x}`);
  const gridLabel = sheet ? sheet.title : sectionLabel(section);
  const noted = notes.failed + notes.offline + notes.network > 0;
  const showFailed = () => void failedPhotos().then((paths) => setDialog({ kind: "failed", paths }), () => setDialog({ kind: "failed", paths: [] }));
  const optionItems = (): MenuItem[] => [
    { note: scopeText },
    ...(notes.network > 0 ? [{ note: t("people.scan.network", { n: notes.network, count: formatNumber(notes.network) }) }] : []),
    ...(notes.offline > 0 ? [{ note: `${t("people.scan.offlineCount", { n: notes.offline, count: formatNumber(notes.offline) })}. ${t("people.scan.offline")}` }] : []),
    ...(notes.failed > 0 ? [{ label: t("people.scan.failed", { n: notes.failed, count: formatNumber(notes.failed) }), run: showFailed }] : []), "sep",
    { label: scan.kind === "paused" ? t("people.menu.resume") : t("people.menu.pause"), run: () => void togglePause(), disabled: scan.kind !== "scanning" && scan.kind !== "paused" },
    { label: t("people.off.act"), run: () => setDialog({ kind: "off" }) }, "sep",
    { label: t("people.delete.act"), run: () => setDialog({ kind: "delete" }), danger: true },
  ];
  const state = kind === "loading" ? "loading" : kind === "scanning" ? "scanning" : kind === "error" ? "error" : kind === "none" ? "none" : null;
  const emptyText = !state && tiles.length === 0
    ? query ? t("people.empty.search") : section === "people" ? t("people.empty.people") : section === "unassigned" ? t("people.empty.unassigned") : t("people.empty.ignored")
    : "";

  return (
    <div className="people-view" role="region" aria-label={t("people.label")} data-kind={kind} ref={root}>
      <div className="people-bar">
        {kind !== "consent" && <>
          <SegmentedControl role="tablist" className="people-tabs" label={t("people.sections")} value={section} onChange={goSection}
                            options={SECTIONS.map((x) => ({ value: x, label: <>{sectionLabel(x)} <span className="people-tab-count">{formatNumber(counts[x])}</span></> }))} />
          <input className="people-find" type="search" value={query} placeholder={t("people.find")} aria-label={t("people.find")}
                 onChange={(e) => { if (e.target.value && (page || sheet || section === "unassigned")) goSection("people"); setQuery(e.target.value); }} />
        </>}
        <span className="plugin-pill preset" title={t("people.previewHint")}>{t("app.previewTag")}</span>
        <div className="people-strip" role="status" aria-live="polite" data-tone={stripTone}>
          <span className="people-strip-text" title={stripText}>{stripText}</span>
          {stripAction && <button type="button" className="people-btn" onClick={() => void stripAction.run()}>{stripAction.label}</button>}
        </div>
        {kind !== "consent" && <>
          <label className="people-size" title={t("people.size")}>
            <input type="range" min={TILE_MIN} max={TILE_MAX} step={4} value={size}
                   onChange={(e) => { const v = Number(e.target.value); setSize(v); settings.set(SIZE_KEY, String(v)); }} aria-label={t("people.size")} /></label>
          <button type="button" className="people-icon people-options" data-noted={noted || undefined} aria-haspopup="menu" aria-expanded={!!menu?.options} aria-label={t("people.options")} title={t("people.options")}
                  onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4, items: optionItems(), options: true }); }}><Settings2 size={16} aria-hidden="true" /></button>
        </>}
      </div>

      {kind === "consent" ? (
        <PeopleConsent pack={pack} folder={folder} hasCatalog={hasCatalog} busy={s.busy || packBusy} error={s.error} onPack={onPack}
                       onTurnOn={(scope: Scope) => void turnOn(scope, folder)} />
      ) : (
        <div className="people-main">
            {page && pagePerson && (
              <PersonHeader person={pagePerson} tab={page.tab} editing={editName} onEditing={setEditName}
                            onTab={(tb) => { setPage({ ...page, tab: tb }); setSel(NO_SEL); }}
                            onBack={() => { setPage(null); setSheet(null); setSel(NO_SEL); }}
                            onRename={(name) => void renameById(pagePerson.id, pagePerson.name, name)}
                            onOpenGrid={onOpenGrid ? () => inGrid(pagePerson.id) : undefined}
                            onMenu={(x, y) => setMenu({ x, y, items: personItems(pagePerson.id, true) })} />
            )}
            <div className="people-crumb" hidden={!sheet || !!page}>
              {sheet && <>
                <button type="button" className="people-btn" onClick={() => setSheet(null)}>{t("people.back")}</button>
                <span>{sheet.title}</span>
                <span>{t("people.tile.faces", { n: sheet.faces.length, count: formatNumber(sheet.faces.length) })}</span>
                {sheet.key.startsWith("g:") && <button type="button" className="people-btn" onMouseDown={(e) => e.preventDefault()   /* a name being typed is not saved by pressing Hide */}
                                                       onClick={hideGroup}>{t("people.act.ignore")}</button>}
              </>}
            </div>
            {page?.tab === "photos" && <PersonPhotos person={page.id} onOpen={(pth) => onOpenPhoto?.(pth)} size={size + 60} />}
            {(!page || page.tab === "faces") && <PeopleGrid key={sheet ? sheet.key : section} tiles={tiles} looks={looks} section={section} personPage={facePage} size={size}
                        blocks={home ? [{ title: t("people.block.named"), count: named }, { title: t("people.block.unnamed"), count: unnamed }] : undefined}
                        lead={home && asked.current && !query ? { height: ASKS, node: <PeopleSuggest asks={asks} people={data.people} groups={data.groups} onYes={(a) => answer(a, true)} onNo={(a) => answer(a, false)} onLook={look}
                                                                                              onDismiss={(a) => setDismissed((d) => new Set([...d, a.key]))} /> } : undefined}
                        foot={home && hidden > 0 ? <button type="button" className="people-btn" onClick={() => setShowSmall(true)}>{t("people.block.more", { n: hidden, count: formatNumber(hidden) })}</button> : undefined} sel={sel} byId={names} renameKey={renameKey} label={gridLabel} dir={dir}
                        onSel={apply} onIntent={act} onRename={(k, n) => void rename(k, n)} onMenu={openMenu}
                        onNearEnd={sheet ? undefined : section === "unassigned" ? () => void loadMoreUnknown() : section === "ignored" ? () => void loadMoreIgnored() : undefined}
                        empty={<>
                          {(state === "loading" || state === "scanning") && <div className="people-skel" aria-hidden="true">{Array.from({ length: 12 }, (_, i) => <i key={i} />)}</div>}
                          {(state === "scanning" || state === "none" || state === "error" || state === "loading" || emptyText) && (
                            <div className="people-state">
                              {state === "scanning" ? <span>{t("people.state.scanning")}</span>
                                : state === "none" ? <><b>{t("people.state.none")}</b><span>{t("people.state.scanned", { n: s.scan.done, count: formatNumber(s.scan.done) })}</span></>
                                : state === "error" ? <><b>{t("people.state.error")}</b><button type="button" className="people-btn" onClick={() => void refreshAll(true)}>{t("people.scan.tryAgain")}</button></>
                                : state === "loading" ? <span>{t("people.state.loading")}</span>
                                : <span>{emptyText}</span>}
                            </div>
                          )}
                        </>}
                        overlay={(o: GridOverlay) => naming ? (
                          <InlineName key={naming.keys.join()} o={o} at={naming.at} count={naming.faces} group={naming.group} seed={naming.seed} people={data.people}
                                      onPick={finishNaming} onSkip={skipNaming} onClose={() => { setNaming(null); refocus(); }} />
                        ) : null} />}

          {/* over the grid's foot, a box of a fixed size: what comes and goes in it moves nothing */}
          <div className="people-float">
            <div className="people-undo" role="status" aria-live="polite" onMouseDown={(e) => e.preventDefault()   /* a name being typed is not saved by pressing Undo */}
                 onPointerEnter={() => timer.current?.hold("hover")} onPointerLeave={() => timer.current?.release("hover")}
                 onFocus={() => timer.current?.hold("focus")} onBlur={() => timer.current?.release("focus")}>
              {s.error ? <div className="people-pill"><span className="people-undo-text people-error" title={s.error}>{s.error}</span></div>
                : s.undo ? <div className="people-pill">
                  <span className="people-undo-text">{undoText(s.undo)}</span>
                  <button type="button" className="people-btn" onClick={() => void undoLast(s.undo!.id)}>{t("people.undo.button")}</button>
                </div> : null}
            </div>
            {selected.length > 0 && !naming && (
              <div className="people-selbar people-pill" role="toolbar" aria-label={t("people.selection")}>
                <span className="people-sel-count">{t("people.selected", { n: selected.length, count: formatNumber(selected.length) })}</span>
                {facePage && pagePerson ? <>
                  {selected.some((x) => x.kind === "face" && x.maybe === page!.id) && <button type="button" className="people-btn" onClick={() => pageConfirm()}>{t("people.act.confirm")}</button>}
                  <button type="button" className="people-btn" onClick={() => setDialog({ kind: "pick", mode: "move", keys: selected.map((x) => x.key), title: t("people.pick.move") })}>{t("people.act.move")}</button>
                  <button type="button" className="people-btn" onClick={() => pageNotThem()}>{t("people.act.notNamed", { name: pagePerson.name })}</button>
                  <button type="button" className="people-btn" onClick={() => pageNotFace()}>{t("people.act.notFace")}</button>
                </> : section === "ignored" && !sheet ? <button type="button" className="people-btn" onClick={ignore}>{t("people.act.restore")}</button> : <>
                  {selected.some((x) => x.kind === "face" && x.maybe != null && names.has(x.maybe)) && <button type="button" className="people-btn" onClick={confirmFaces}>{t("people.act.confirm")}</button>}
                  {nameable.length > 0 && <button type="button" className="people-btn" onClick={() => nameThese(selected)}>{t("people.act.name")}</button>}
                  {!selected.some((x) => x.kind === "face") && <button type="button" className="people-btn" onClick={mergeSelected}>{t(selected.length > 1 ? "people.act.merge" : "people.act.mergeWith")}</button>}
                  {selected.every((x) => x.kind === "face")
                    ? <button type="button" className="people-btn" onClick={reject}>{t(nameable.every((x) => x.kind === "face" && x.maybe != null) ? "people.act.notThem" : "people.act.notFace")}</button>
                    : <button type="button" className="people-btn" onClick={ignore}>{t("people.act.ignore")}</button>}
                </>}
                <button type="button" className="people-icon" aria-label={t("people.act.clear")} title={t("people.act.clear")} onClick={() => setSel(NO_SEL)}><X size={14} aria-hidden="true" /></button>
              </div>
            )}
          </div>
        </div>
      )}

      {menu && <PeopleMenu menu={menu} label={t(menu.options ? "people.options" : "people.tile.more")} onClose={() => setMenu(null)} />}
      {dialog?.kind === "pick" && <PeoplePick title={dialog.title} create={dialog.mode === "move"} onPick={(to) => picked(dialog, to)} onClose={() => setDialog(null)}
                                              people={data.people.filter((p) => p.state === "active" && !dialog.keys.includes(personKey(p.id)) && !(dialog.mode === "move" && p.id === page?.id))}
                                              groups={dialog.mode === "merge" ? data.groups.filter((g) => !dialog.keys.includes(groupKey(g.id))) : []} />}
      {dialog?.kind === "merge" && <MergeDialog d={dialog} people={data.people} onChange={setDialog} onClose={() => setDialog(null)}
                                                onMerge={(from, into) => { setDialog(null); setSel(NO_SEL); const more = dialog.groups ?? [], to = data.people.find((p) => p.id === into);
                                                  void mergePeople(from, into).then(() => { if (more.length && to) void nameTiles(more, { kind: "person", id: to.id, name: to.name }); }); }} />}
      {dialog?.kind === "cover" && (
        <Modal title={t("people.cover.title")} onClose={() => setDialog(null)} foot={<button type="button" className="btn" data-first onClick={() => setDialog(null)}>{t("aimodels.act.cancel")}</button>}>
          <div className="people-cover-grid">
            {dialog.faces.map((f) => (
              <button key={f.id} type="button" aria-pressed={data.people.find((p) => p.id === dialog.id)?.cover_face_id === f.id}
                      aria-label={t("people.cover.use")} onClick={() => { setDialog(null); void setCover(dialog.id, f.id); }}>
                <Crop face={f.id} tile={56} />
              </button>
            ))}
          </div>
        </Modal>
      )}
      {dialog?.kind === "failed" && (
        <Modal title={t("people.failed.title")} onClose={() => setDialog(null)}
               foot={<><button type="button" className="btn" data-first onClick={() => setDialog(null)}>{t("people.failed.close")}</button>
                 <button type="button" className="btn primary" onClick={() => { setDialog(null); void retryFailed(); }}>{t("people.scan.tryAgain")}</button></>}>
          <p className="pack-lead">{t("people.failed.body")}</p>
          <ul className="people-failed">{dialog.paths.map((x) => <li key={x} title={x}>{x}</li>)}</ul>
        </Modal>
      )}
      {dialog?.kind === "off" && (
        <Modal title={t("people.off.title")} onClose={() => setDialog(null)}
               foot={<><button type="button" className="btn" data-first onClick={() => setDialog(null)}>{t("aimodels.act.cancel")}</button>
                 <button type="button" className="btn primary" onClick={() => { setDialog(null); void turnOff(); }}>{t("people.off.confirm")}</button></>}>
          <p className="pack-lead">{t("people.off.body")}</p>
        </Modal>
      )}
      {dialog?.kind === "delete" && (
        <Modal title={t("people.delete.title")} onClose={() => setDialog(null)}
               foot={<><button type="button" className="btn" data-first onClick={() => setDialog(null)}>{t("aimodels.act.cancel")}</button>
                 <button type="button" className="btn primary" onClick={() => { setDialog(null); void deleteAllFaceData(); }}>{t("people.delete.confirm")}</button></>}>
          <p className="pack-lead">{t("people.delete.body", { people: formatNumber(s.status?.totals.people ?? 0), faces: formatNumber(s.status?.totals.faces ?? 0) })}</p>
        </Modal>
      )}
    </div>
  );
}

function etaText(seconds: number): string {
  if (seconds < 90) return t("aimodels.eta.seconds", { n: Math.max(5, Math.round(seconds / 5) * 5) });
  if (seconds < 90 * 60) return t("aimodels.eta.minutes", { n: Math.round(seconds / 60) });
  return t("aimodels.eta.hours", { n: Math.round(seconds / 3600) });
}

function MergeDialog({ d, people, onChange, onClose, onMerge }: {
  d: Extract<Dialog, { kind: "merge" }>; people: { id: number; name: string; cover_face_id: number | null }[];
  onChange: (d: Dialog) => void; onClose: () => void; onMerge: (from: number[], into: number) => void;
}) {
  const by = new Map(people.map((p) => [p.id, p]));
  const into = by.get(d.into);
  const from = d.ids.filter((id) => id !== d.into);
  const all = [...new Set([...d.ids, d.into])];
  const first = by.get(from[0] ?? -1);
  return (
    <Modal title={t("people.merge.title", { a: first?.name ?? "", b: into?.name ?? "" })} onClose={onClose}
           foot={<><button type="button" className="btn" data-first onClick={onClose}>{t("aimodels.act.cancel")}</button>
             <button type="button" className="btn primary" disabled={!from.length} onClick={() => onMerge(from, d.into)}>{t("people.act.merge")}</button></>}>
      <div className="people-merge" aria-hidden="true">
        {from.slice(0, 3).map((id) => <Crop key={id} face={by.get(id)?.cover_face_id ?? null} tile={72} />)}
        <span className="arrow">-&gt;</span>
        <Crop face={into?.cover_face_id ?? null} tile={72} />
      </div>
      <p className="pack-lead">{t("people.merge.body", { b: into?.name ?? "" })}</p>
      {all.length > 1 && (
        <label className="people-merge-pick">{t("people.merge.keep")}
          <select value={d.into} onChange={(e) => onChange({ ...d, into: Number(e.target.value) })}>
            {all.map((id) => <option key={id} value={id}>{by.get(id)?.name}</option>)}
          </select>
        </label>
      )}
    </Modal>
  );
}
