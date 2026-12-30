// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Mood's subject and its kept colors, as the window runs them: a click on
// the photo picks the subject (the Select Object model, SAM, through
// commands.aiObjectCandidates), adds another object to it, or keeps the color
// under it. the subject is the hidden mask MOOD_MASK and the value
// mood_subject; only Pick, Smaller, Bigger, Add and Clear change it, each one
// History step. the model's other candidates for the last click (a part, the
// object, a larger piece) are kept in memory for Smaller and Bigger; after a
// reopen the click is asked again (its recipe is in the mask)
import { useEffect, useMemo, useRef, useState } from "react";
import { commands } from "./commands";
import { aiShape, objectRecipe, OBJECT_MODEL, outlineReply } from "./aiSelect";
import type { ObjectPath, ObjectShape, Shape } from "./masks";
import { MOOD_MASK, MOOD_SUBJECT } from "./moodModel";
import { keepEntries, primaryEntries, type MoodSubject } from "./MoodPanel";
import { hueAt, measureMood } from "./moodMeasure";
import type { Session } from "./session";
import type { ObjectPrompt } from "./MaskOverlay";
import { t } from "./i18n";
import { useLiveEvent } from "./PanelView";

type Candidate = { paths: ObjectPath[]; iou: number; area: number };
type Reply = { paths: ObjectPath[]; pixels?: unknown; candidates?: Candidate[]; chosen?: number };

export type MoodHost = {
  session: () => Session | null;
  runAi: (model: string, working: string, run: () => Promise<ObjectPath[]>, done: (paths: ObjectPath[]) => void) => Promise<void>;
  changeMany: (entries: [string, number][], label?: string, gesture?: number) => void;
  // one History step around several changes (App.tsx's record and holdRecord)
  step: (label: string, run: () => void) => void;
  syncMasks: () => void;
  status: (text: string) => void;
};

let gestures = 2_000_000;

export function useMoodSubject(host: MoodHost, aiBusy: boolean) {
  const [picking, setPicking] = useState<MoodSubject["picking"]>(null);
  const [flash, setFlash] = useState<ObjectPath[] | null>(null);
  // the last click's candidates, smallest first, and which one the subject's last object is
  const [cands, setCands] = useState<{ imgid: number; list: Candidate[]; at: number; prompt: ObjectPrompt } | null>(null);
  const h = useRef(host);
  h.current = host;
  const s = host.session();
  const imgid = s?.imgid ?? null;
  useEffect(() => { setPicking(null); setCands(null); setFlash(null); }, [imgid]);
  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 1100);
    return () => window.clearTimeout(timer);
  }, [flash]);

  const shapesOf = (sess: Session) => sess.masks.find((m) => m.name === MOOD_MASK)?.shapes ?? [];
  // the subject's shapes now: a new mask, or the shapes it has
  const put = (sess: Session, shapes: Shape[], label: string) => {
    h.current.step(label, () => {
      if (sess.masks.some((m) => m.name === MOOD_MASK)) sess.setShapes(MOOD_MASK, shapes);
      else sess.addMask(MOOD_MASK, shapes);
      h.current.changeMany([[MOOD_SUBJECT, 1]], label, ++gestures);
    });
    h.current.syncMasks();
  };
  const select = (prompt: ObjectPrompt, add: boolean) => {
    const sess = h.current.session();
    if (!sess) return;
    let reply: Reply | null = null;
    void h.current.runAi(OBJECT_MODEL, t("fields.mood.finding"), async () => {
      reply = await commands.aiObjectCandidates(prompt.points ?? [], prompt.box ?? null, true) as unknown as Reply;
      return reply.paths ?? [];
    }, (paths) => {
      const r = reply!;
      const shape = aiShape({ ...outlineReply({ paths, pixels: r.pixels ?? null }) },
                            objectRecipe(prompt, true, false));
      const list = r.candidates?.length ? r.candidates : [{ paths, iou: 1, area: 0 }];
      setCands({ imgid: sess.imgid, list, at: Math.min(list.length - 1, r.chosen ?? 0), prompt });
      put(sess, add ? [...shapesOf(sess), shape] : [shape], t(add ? "fields.mood.add" : "fields.mood.pickSubject"));
      setFlash(paths);
    });
  };
  // Smaller / Bigger: the last object becomes the next candidate (its outline only)
  const stepTo = (dir: -1 | 1) => {
    const sess = h.current.session();
    if (!sess || !cands || cands.imgid !== sess.imgid) return;
    const at = cands.at + dir;
    if (at < 0 || at >= cands.list.length) return;
    const c = cands.list[at];
    const shapes = shapesOf(sess);
    const last = shapes[shapes.length - 1] as ObjectShape | undefined;
    const shape: ObjectShape = { type: "object", paths: c.paths, ai: last?.ai ?? objectRecipe(cands.prompt, true, false) };
    setCands({ ...cands, at });
    put(sess, [...shapes.slice(0, -1), shape], t(dir < 0 ? "fields.mood.smaller" : "fields.mood.bigger"));
    setFlash(c.paths);
  };
  const clear = () => {
    const sess = h.current.session();
    if (!sess) return;
    const label = t("fields.mood.clear");
    h.current.step(label, () => {
      if (sess.masks.some((m) => m.name === MOOD_MASK)) sess.deleteMask(MOOD_MASK);
      h.current.changeMany([[MOOD_SUBJECT, 0]], label, ++gestures);
    });
    h.current.syncMasks();
    setCands(null);
  };
  // a click on the photo while armed
  const onPrompt = (prompt: ObjectPrompt) => {
    const mode = picking;
    setPicking(null);
    const sess = h.current.session();
    if (!sess || !mode) return;
    if (mode === "keep") {
      const [x, y] = prompt.points?.[0] ?? (prompt.box ? [(prompt.box[0] + prompt.box[2]) / 2, (prompt.box[1] + prompt.box[3]) / 2] : [0.5, 0.5]);
      void measureMood(sess).then((m) => {
        if (!m || h.current.session() !== sess) return;
        const hue = hueAt(m, x, y);
        if (hue === null) { h.current.status(t("fields.mood.noColorHere")); return; }
        h.current.changeMany(keepEntries(sess.values, hue).entries, t("fields.mood.keep"), ++gestures);
      });
      return;
    }
    if (mode === "primary") {
      const [x, y] = prompt.points?.[0] ?? (prompt.box ? [(prompt.box[0] + prompt.box[2]) / 2, (prompt.box[1] + prompt.box[3]) / 2] : [0.5, 0.5]);
      void measureMood(sess).then((m) => {
        if (!m || h.current.session() !== sess) return;
        const hue = hueAt(m, x, y);
        if (hue === null) { h.current.status(t("fields.mood.noColorHere")); return; }
        h.current.changeMany(primaryEntries(sess.values, hue, m), t("fields.mood.harmony.title"), ++gestures);
      });
      return;
    }
    select(prompt, mode === "add");
  };
  const onStep = useLiveEvent(stepTo), onClear = useLiveEvent(clear);
  const canSmaller = !!cands && cands.imgid === imgid && cands.at > 0;
  const canBigger = !!cands && cands.imgid === imgid && cands.at < cands.list.length - 1;
  // the same object while nothing in it changes, so Color Grading's memo holds
  const subject = useMemo<MoodSubject>(() => ({ picking, busy: aiBusy, canSmaller, canBigger, onArm: setPicking, onStep, onClear }),
    [picking, aiBusy, canSmaller, canBigger, onStep, onClear]);
  return { subject, picking, onPrompt, flash };
}

// the subject's outline for about a second after a pick, over the photo
// (the mask box's 0..1 coordinates), then the photo is clean again
export function MoodOutline({ paths }: { paths: ObjectPath[] }) {
  const d = paths.map((p) => {
    const pts = p.points;
    if (!pts.length) return "";
    let s = `M${pts[0][0]},${pts[0][1]}`;
    for (let i = 1; i <= pts.length; i++) {
      const a = pts[i - 1], b = pts[i % pts.length];
      s += a.length >= 6 && b.length >= 6 ? ` C${a[4]},${a[5]} ${b[2]},${b[3]} ${b[0]},${b[1]}` : ` L${b[0]},${b[1]}`;
    }
    return s + "Z";
  }).join(" ");
  return (
    <svg className="mood-outline" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
      <path d={d} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
