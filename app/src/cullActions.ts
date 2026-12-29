// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Every operation of the review as one list: what More, the frame's context menu and the "Ask for anything" search
// show, each with its key. The list is built for the frame at the cursor and the targets (the selection, else that
// frame), so an item that does nothing here is off, never missing. One place, so a new operation shows up in every
// menu and the search at once, and a test can walk it.
import type { CullDecision } from "./commands";
import {
  bestOf, bestOnly, confirmNext, decide, flipOrReject, isFirstFrame, keepAll, makeBest, neighbor, newSetFrom, pickUpTargets, redoEdit, removeFromSet, revert,
  askMerge, bestOnlySets, dissolveSets, keepSets, markReviewed, membersOf, rejectSets, revertSets, selectSet, setReviewed, splitAt, targetDecisions, undoLast,
} from "./cullEdits";
import { canRedoEdit, canUndoEdit } from "./cullModel";
import { cullState, keywordUndoNext, openCheat, openDialog, openMenu } from "./cullStore";
import { formatNumber, t } from "./i18n";

export type Action = {
  id: string;
  label: string;
  // the key, as written on a Mac (keys() writes it for the platform)
  key?: string;
  // other words that find it in the search ("discard" finds Reject)
  words: string;
  off: boolean;
  run: () => void;
};

// the frame the actions are about: the cursor's decision, else the first target
export function actions(cursor: CullDecision | undefined, anchor?: { x: number; y: number; opener?: HTMLElement | null }): Action[] {
  const s = cullState();
  const ds = targetDecisions();
  const d = cursor ?? ds[0];
  const set = d?.group ?? s.open;
  const sets = set !== null && set !== undefined;
  const none = !d || !!s.applying;
  const prev = sets ? neighbor(set, -1) : null, next = sets ? neighbor(set, 1) : null;
  const num = (id: number) => formatNumber(s.numbers.get(id) ?? id);
  const ids = ds.map((x) => x.id);
  const rec = sets ? s.sets.get(set) : undefined;
  const a = (id: string, label: string, words: string, run: () => void, o: { key?: string; off?: boolean } = {}): Action =>
    ({ id, label, words: `${label} ${words}`.toLowerCase(), run, key: o.key, off: !!o.off || !!s.applying });
  const at = () => anchor ?? { x: 120, y: 120 };
  return [
    a("keep", t("cull.menu.keep"), "accept yes", () => void decide(ids, "keep"), { key: "K", off: none }),
    a("reject", t("cull.menu.reject"), "discard no delete", () => void decide(ids, "reject"), { off: none }),
    a("best", t("cull.menu.makeBest"), "star pick", () => d && void makeBest(d.id), { key: "B", off: none || !d?.group || (d.best && d.status === "keep") }),
    a("flip", t("cull.viewer.flip"), "toggle swap", () => void flipOrReject(ds), { key: "X", off: none }),
    a("remove", t("cull.menu.remove"), "take out single leave", () => void removeFromSet(ds), { key: "E", off: none || !ds.some((x) => x.group !== null) }),
    a("move", t("cull.menu.moveTo"), "send another scene", () => openMenu({ kind: "move", ids: ds.map((x) => cullBridgeId(x)), ...at() }), { key: "V", off: none }),
    a("newSet", t("cull.menu.newSet"), "group together", () => void newSetFrom(ids), { key: "N", off: ids.length < 2 }),
    a("split", t("cull.menu.split"), "cut break", () => d && void splitAt(d), { key: "N", off: none || !d || d.group === null || isFirstFrame(d) }),
    a("mergeNext", prev === null && next === null ? t("cull.menu.mergeNone") : t("cull.menu.mergeWith", { n: next !== null ? num(next) : "" }), "join combine next", () => sets && next !== null && openDialog({ kind: "merge", a: set!, b: next }), { key: "U", off: next === null }),
    a("mergePrev", t("cull.menu.mergeWith", { n: prev !== null ? num(prev) : "" }), "join combine previous", () => sets && prev !== null && openDialog({ kind: "merge", a: set!, b: prev }), { key: "⇧U", off: prev === null }),
    a("mergePick", t("cull.menu.mergePick"), "join combine another", () => sets && openDialog({ kind: "merge", a: set!, b: null }), { off: !sets || (prev === null && next === null) }),
    a("keepAll", t("cull.menu.keepAll"), "everything all", () => sets && void keepAll(set!), { off: !sets }),
    a("bestOnly", t("cull.menu.bestOnly"), "only one single", () => sets && void bestOnly(set!), { off: !sets || !bestOf(set!) }),
    a("limits", t("cull.menu.limits"), "rules at most at least how many", () => sets && openDialog({ kind: "limits", set: set! }), { off: !sets }),
    a("rules", t("cull.menu.rulesAll"), "limits at most at least every set all", () => openDialog({ kind: "limits", set: null }), { off: false }),
    a("compare", t("cull.group.compare"), "side by side", () => {
      const id = d && cullBridgeId(d);
      if (sets && id !== undefined && id >= 0) window.dispatchEvent(new CustomEvent("grid-culling-open", { detail: { imgid: id, compare: true } }));
    }, { key: "C", off: !sets }),
    a("revert", t("cull.menu.undoMine"), "original proposal reset", () => void revert(ids.filter((_, k) => ds[k].edited)), { off: !ds.some((x) => x.edited) }),
    a("pickUp", t("cull.menu.pickUp"), "cut carry", () => pickUpTargets(), { key: "⌘X", off: none }),
    a("confirm", t("cull.review.confirmNext"), "reviewed done next", () => void confirmNext(), { key: "⌘↩", off: !sets }),
    a("unreview", t("cull.keys.rowUnreview"), "reviewed back", () => sets && void setReviewed(set!, false), { key: "⇧⌘↩", off: !sets || !rec?.reviewed }),
    a("undo", t("cull.edit.undo"), "back", () => void undoLast(), { key: "⌘Z", off: !canUndoEdit(s.history) && !keywordUndoNext(s) }),
    a("redo", t("cull.edit.redo"), "again", () => void redoEdit(), { key: "⇧⌘Z", off: !canRedoEdit(s.history) }),
    a("keys", t("cull.keys.help"), "help shortcuts", () => openCheat(true), { key: "?" }),
  ];
}

// A set's own menu (its card's or header's right-click, and its ... button), for one set or every picked one, in groups.
// Only what acts on whole sets: the photos' operations are in the list above
export function setActions(sets: readonly number[]): Action[][] {
  const s = cullState();
  const list = sets.filter((x) => s.sets.has(x));
  const one = list.length === 1 ? list[0] : null;
  const num = (id: number) => formatNumber(s.numbers.get(id) ?? id);
  const frames = list.flatMap(membersOf);
  const a = (id: string, label: string, run: () => void, off = false): Action => ({ id, label, words: label.toLowerCase(), run, off: off || !list.length || !!s.applying });
  const reviewed = list.filter((x) => s.sets.get(x)?.reviewed).length;
  const prev = one !== null ? neighbor(one, -1) : null, next = one !== null ? neighbor(one, 1) : null;
  const lead = one !== null ? bestOf(one) ?? membersOf(one)[0] : undefined;
  return [
    [
      ...(one !== null ? [a("compare", t("cull.group.compare"), () => {
        const id = lead ? cullBridgeId(lead) : -1;
        if (id >= 0) window.dispatchEvent(new CustomEvent("grid-culling-open", { detail: { imgid: id, compare: true } }));
      })] : []),
      ...(reviewed < list.length ? [a("review", t("cull.review.mark"), () => void markReviewed([...list], true))] : []),
      ...(reviewed > 0 ? [a("unreview", t("cull.keys.rowUnreview"), () => void markReviewed([...list], false))] : []),
      ...(one !== null ? [a("selectAll", t("cull.menu.selectAll"), () => selectSet(one))] : []),
    ],
    [
      a("keepAll", t("cull.menu.keepAll"), () => void keepSets([...list]), frames.every((d) => d.status === "keep")),
      a("bestOnly", t("cull.menu.bestOnly"), () => void bestOnlySets([...list]), !list.some((x) => bestOf(x))),
      a("rejectAll", t("cull.menu.rejectAll"), () => void rejectSets([...list]), frames.every((d) => d.status === "reject")),
      ...(one !== null ? [a("limits", t("cull.menu.limits"), () => openDialog({ kind: "limits", set: one }))] : []),
    ],
    [
      ...(one === null ? [a("mergeSets", t("cull.menu.mergeSets", { n: formatNumber(list.length) }), () => askMerge([...list]))]
        : prev === null && next === null ? [a("mergeNone", t("cull.menu.mergeNone"), () => {}, true)] : [
          ...(prev !== null ? [a("mergePrev", t("cull.menu.mergeWith", { n: num(prev) }), () => openDialog({ kind: "merge", a: one, b: prev }))] : []),
          ...(next !== null ? [a("mergeNext", t("cull.menu.mergeWith", { n: num(next) }), () => openDialog({ kind: "merge", a: one, b: next }))] : []),
          a("mergePick", t("cull.menu.mergePick"), () => openDialog({ kind: "merge", a: one, b: null })),
        ]),
      a("dissolve", t("cull.menu.dissolve", { n: list.length }), () => void dissolveSets([...list])),
    ],
    [a("revert", t("cull.menu.undoSet"), () => void revertSets([...list]), !frames.some((d) => d.edited))],
  ];
}

// the photo id (imgid) of a decision, for menus that take photos
import { reviewBridge } from "./cullEdits";
const cullBridgeId = (d: CullDecision): number => reviewBridge()?.imgidOf(d) ?? -1;

// the search: every word typed must be in the item's text; an empty search is the whole list
export const search = (list: Action[], q: string): Action[] => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((x) => words.every((w) => x.words.includes(w)));
};
