// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The review by set's wiring to the grid: one hook for the page that owns the grid's selection (App.tsx, and the
// review harness). It gives cullEdits.ts its door to the grid (the selection, the keyboard's cursor, the photos on
// screen, a decision's photo), keeps the store's mirror of the selection and the cursor, holds the selection to one
// place of photos on screen (rule R9), and opens the set the cursor is in, so its rings follow the keyboard.
import { useEffect, useMemo, useRef, type MutableRefObject } from "react";
import type { CullChange } from "./commands";
import { setBridge, type ReviewBridge } from "./cullEdits";
import { decisionKey, oneSelectionPlace, type Row } from "./cullModel";
import { cullState, mirrorSelection, openSet, say, setNumberOf } from "./cullStore";
import { formatNumber, t } from "./i18n";
import { gridActivePhoto } from "./gridSelection";
import type { ImageEntry } from "./library";

export function useCullReview(o: {
  bySet: boolean;
  reviewList: ImageEntry[] | null;
  blocks: Row[] | null;
  selection: ReadonlySet<number>;
  setSelection: (s: Set<number>) => void;
  selectionRef: MutableRefObject<ReadonlySet<number>>;
  keyboardFocus: MutableRefObject<number | null>;
  pickAnchor: MutableRefObject<number | null>;
  shownRef: MutableRefObject<ImageEntry[]>;
  onChanges: (changes: CullChange[]) => void;
}) {
  const { bySet, reviewList, blocks, selection } = o;
  const entries = useMemo(() => new Map((reviewList ?? []).map((i) => [i.imgid, i] as const)), [reviewList]);
  const byKey = useMemo(() => new Map((reviewList ?? []).map((i) => [decisionKey(i.path, i.version), i.imgid] as const)), [reviewList]);
  const live = useRef({ entries, byKey, ...o });
  live.current = { entries, byKey, ...o };
  // the photo the keyboard is on: the one the arrows last moved to, else the click's
  const cursor = () => {
    const { shownRef, keyboardFocus, selectionRef, pickAnchor } = live.current;
    const list = shownRef.current, focused = keyboardFocus.current;
    if (focused !== null && list.some((i) => i.imgid === focused)) return focused;
    return gridActivePhoto(list, selectionRef.current as Set<number>, pickAnchor.current)?.imgid ?? null;
  };
  useEffect(() => {
    const api: ReviewBridge = {
      selection: () => live.current.selectionRef.current,
      cursor,
      select: (ids, at = null) => {
        live.current.keyboardFocus.current = at; live.current.pickAnchor.current = at;
        live.current.setSelection(new Set(ids));
      },
      decision: (id) => { const e = live.current.entries.get(id); return e ? cullState().decisions.get(decisionKey(e.path, e.version)) : undefined; },
      imgidOf: (d) => live.current.byKey.get(decisionKey(d.path, d.version)),
      entry: (d) => { const id = live.current.byKey.get(decisionKey(d.path, d.version)); return id === undefined ? undefined : live.current.entries.get(id); },
      displayed: () => live.current.shownRef.current.map((i) => i.imgid),
      onChanges: (c) => live.current.onChanges(c),
      tileRect: (id) => document.querySelector(`.filmstrip.arranged .thumb[data-imgid="${id}"]`)?.getBoundingClientRect() ?? null,
    };
    setBridge(api);
    return () => setBridge(null);
  }, []);
  // the selection is one place only (a set's frames, or the singles) and holds only photos on screen (rule R9)
  const decisions = cullState().decisions;
  // the selection was just cut to one place: the one the page has now is not the one to follow
  const cut = useRef(false);
  useEffect(() => {
    cut.current = false;
    if (!bySet) { mirrorSelection(new Set(), null); return; }
    if (selection.size) {
      const place = (id: number) => {
        const e = live.current.entries.get(id), d = e && cullState().decisions.get(decisionKey(e.path, e.version));
        return d ? (d.group === null ? "single" : `set:${d.group}`) : null;
      };
      const here = new Set(live.current.shownRef.current.map((i) => i.imgid));
      const ids = [...selection].filter((id) => here.has(id));
      const open = cullState().open;
      const kept = ids.length > 1 ? oneSelectionPlace(ids, place, live.current.pickAnchor.current, open === null ? null : `set:${open}`) : ids;
      if (kept.length !== selection.size) { cut.current = true; live.current.setSelection(new Set(kept)); return; }
    }
    mirrorSelection(selection as Set<number>, cursor());
  }, [selection, bySet, blocks, decisions]);
  // the set the cursor is in is the open one. Not for a selection of several places (select all): its first photo would open
  // that photo's set and fold away the one just selected
  useEffect(() => {
    if (!bySet || cut.current) return;
    const c = cursor(), e = c === null ? undefined : live.current.entries.get(c);
    const d = e && cullState().decisions.get(decisionKey(e.path, e.version));
    if (!d) return;
    // moving the cursor into another set says which, as its rings move to it
    if (d.group !== null && cullState().open !== d.group) {
      const count = [...cullState().decisions.values()].filter((x) => x.group === d.group).length;
      say(`${t("cull.group.set", { n: formatNumber(setNumberOf(d.group)) })}, ${t("cull.group.photos", { n: count })}`);
    }
    openSet(d.group);
  }, [selection, bySet]);
  return { entries };
}
