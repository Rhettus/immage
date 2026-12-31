// SPDX-License-Identifier: GPL-3.0-or-later
import { ArrowRight, Camera, Check, CircleHelp, Flag, Maximize2, Minimize2, SkipForward, SlidersHorizontal, Tag, X } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { easeZoom, ZOOM_EASE } from "./zoom";
import { loadReadAhead } from "./Preferences";
import { BanIcon, StarIcon } from "./icons";
import { commands, type CullChange } from "./commands";
import { CullDecide, CullOverlay, CullSide, CullStrip, overrideDecision } from "./CullInspector";
import type { LightboxScope } from "./cullModel";
import { reviewTakes } from "./useCullKeys";
import { cullState, openCheat, openMenu, showToast, useCull, useDecisions, useReviewing, setBlurChecked, setWalk } from "./cullStore";
import { comparePreviewSize, LightboxCompare } from "./LightboxCompare";
import { compareView, DEFAULT_SPLITS, INSPECTOR_OPEN_KEY, LIGHTBOX_VIEW_KEY, MAX_SPLITS, MIN_SPLITS, paneSize, parseLightboxSplits, stepAllFrames } from "./cullLightbox";
import { bestOf, decide, holdTarget, markReviewed, membersOf, runKey } from "./cullEdits";
import { BLUR, blurStopOf, decisionKey, inBlurStop, stopAfterSet, type Stop } from "./cullModel";
import type { CullDecision } from "./commands";
import { letterOf, lightboxKey as reviewKey } from "./cullKeys";
import { AUTO_ADVANCE_KEY, PAIR_FORMAT_KEY, PAN_SLOP, autoAdvanceStep, cullingKey, cullingReadAhead, fitNoUpscale, fallbackPhoto, parsePairFormat, pickCullingTarget, fitLightbox, keywordTargets, preferredStackMember, PreviewQueue, wheelZoom, type PairFormat } from "./culling";
import { LABEL_COLORS, cullStackPartners, fetchCachedThumb, fetchThumb, fileKind, isPicked, isVideo, warmThumb, type ImageEntry } from "./library";
import { stackEdits } from "./photoMarks";
import { KeywordingPanel, parseKeyword } from "./Keywording";
import { ZoomBar } from "./Toolbar";
import { SegmentedControl } from "./SegmentedControl";
import { formatNumber, t } from "./i18n";
import { IS_MAC } from "./keys";
import { editedPreviews, PREVIEW_SIZE_KEY } from "./editedPreviews";
import { settings } from "./settings";
import { fetchImmichThumb, isRemote } from "./immich";
import { CullingVideo, videoIdentity } from "./VideoMedia";
import { starMeta } from "./starRating";

// Culling reads further ahead than the editor's Read ahead setting: at least this many photos decoded and held,
// and this many more rendered into the disk cache (culling.ts, cullingReadAhead)
const CULL_MEMORY_AHEAD = 3;
const CULL_DISK_AHEAD = 12;
const reviewShortcut = IS_MAC ? "Meta+Enter" : "Control+Enter";

export function GridCulling({ images: gridImages, allImages, keywordScope, covers, selection, anchor, thumbnail, activeEditorId, revisionOf, refreshPending, prepare, onEdit, onMeta, onTogglePick, onKeywords, onCullChanges, onShortcuts, scope = null, closeSignal = 0 }: {
  images: ImageEntry[]; allImages: ImageEntry[];
  // Only ordinary keyword targets use this scope; cull identity and stacks keep allImages.
  keywordScope?: () => ImageEntry[];
  // the grid's collapsed stacks: cover -> the files behind it
  covers: ReadonlyMap<number, ImageEntry[]>; selection: Set<number>; anchor: number | null;
  thumbnail: (id: number) => ImageBitmap | undefined;
  activeEditorId?: number;
  // bumped when a paste, reset, undo or redo saves the photo
  revisionOf?: (imgid: number) => number;
  // the photo's thumbnail is still to be rendered again after such a save
  refreshPending?: (imgid: number) => boolean;
  prepare: (id: number) => Promise<void>; onEdit: (image: ImageEntry) => void;
  onMeta: (image: ImageEntry, fields: Partial<ImageEntry>) => void;
  onTogglePick: (images: ImageEntry[]) => void;
  onKeywords: (id: number, keywords: string[]) => void;
  // library entries an Auto Cull override rewrote
  onCullChanges: (changes: CullChange[]) => void;
  // opens the app's Keyboard Shortcuts list (?, when no Auto Cull is under review)
  onShortcuts: () => void;
  // By set: the photos the lightbox walks from this one (its set, rejects included) and the Best frames
  // of the sets either side; `images` is then every photo, so a folded reject can open
  // bumped by App to close the lightbox
  closeSignal?: number;
  scope?: ((id: number) => LightboxScope<ImageEntry> | null) | null;
}) {
  const zoomAnchor = useRef<{ix: number; iy: number; sx: number; sy: number} | null>(null);
  const space = useRef(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [panning, setPanning] = useState(false);
  const panClick = useRef(false);
  const [paintSize, setPaintSize] = useState({width: 300, height: 150});
  const direction = useRef<1 | -1>(1);
  const queue = useRef(new PreviewQueue());
  const previews = useRef(new Map<string, ImageBitmap>());
  const pendingPreviews = useRef(new Map<string, Promise<ImageBitmap | null>>());
  const previewEpoch = useRef(0);
  const [windowSize, setWindowSize] = useState({width: window.innerWidth, height: window.innerHeight});
  const animation = useRef<{ frame: number; width: number; height: number } | null>(null);
  const targetSize = useRef({ width: 300, height: 150 });
  const zooming = useRef(false);
  const viewport = useRef<HTMLDivElement>(null);
  const keywordGeneration = useRef(0);
  const [retry, setRetry] = useState(0);
  const [detail, setDetail] = useState(false);
  const [cameraPreviews, setCameraPreviews] = useState(false);
  // after a rating, label, pick or reject key, move on to the next photo; kept across sessions
  const [autoAdvance, setAutoAdvanceState] = useState(() => { try { return settings.get(AUTO_ADVANCE_KEY) === "1"; } catch { return false; } });
  const setAutoAdvance = (on: boolean) => { setAutoAdvanceState(on); try { settings.set(AUTO_ADVANCE_KEY, on ? "1" : "0"); } catch { /* not kept */ } };
  const [photo, setPhoto] = useState<number | null>(null);
  // App bumps this to leave the lightbox for the grid (closing a cull review)
  useEffect(() => { if (closeSignal) setPhoto(null); }, [closeSignal]);
  const [targets, setTargets] = useState<ImageEntry[]>([]);
  const [lists, setLists] = useState<string[][]>([]);
  const [known, setKnown] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [writing, setWriting] = useState(false);
  const [busy, setBusy] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  // null is Fit; a number is the zoom multiplier (1 means 100%).
  const [zoom, setZoomState] = useState<number | null>(null);
  const zoomRef = useRef<number | null>(null);
  zoomRef.current = zoom;
  const setZoom = (value: number | null) => { zoomRef.current = value; setZoomState(value); };
  const detailed = zoom !== null;
  const cameraFit = cameraPreviews && !detailed;
  const [variants, setVariants] = useState<Record<number, number>>({});
  // preferred file in RAW+JPEG pairs; remembered across sessions
  const [pairFormat, setPairFormatState] = useState<PairFormat>(() => {
    try { return parsePairFormat(settings.get(PAIR_FORMAT_KEY)); } catch { return "raw"; }
  });
  const setPairFormat = (next: PairFormat) => {
    setPairFormatState(next);
    try { settings.set(PAIR_FORMAT_KEY, next); } catch { /* not kept */ }
    zoomAnchor.current = null;
    setZoom(null);
    setVariants({});
  };
  // the review bar's Start review walks the plan's sets even in Folder order; that ends with the lightbox
  const wasOpen = useRef(false);
  useEffect(() => {
    if (photo === null && wasOpen.current) setWalk(false);
    wasOpen.current = photo !== null;
  }, [photo]);
  const head = gridImages.find(i => i.imgid === photo);
  const stacks = useMemo(() => cullStackPartners(allImages), [allImages]);
  const entriesByKey = useMemo(() => new Map(allImages.map((i) => [decisionKey(i.path, i.version), i])), [allImages]);
  const decisions = useDecisions();
  const reviewing = useReviewing();
  const membersOfStack = (entry: ImageEntry) => {
    const d = reviewing ? decisions.get(decisionKey(entry.path, entry.version)) : undefined;
    const backing = d ? d.backing.flatMap((p) => {
      const member = entriesByKey.get(decisionKey(p.path, p.version));
      return member ? [member] : [];
    }) : covers.get(entry.imgid) ?? stacks.get(entry.imgid) ?? [];
    return [entry, ...backing];
  };
  const hasPairs = useMemo(() => {
    for (const members of stacks.values()) {
      if (members.some((m) => { const k = fileKind(m.filename); return k === "JPEG" || k === "HEIF"; })) return true;
    }
    if (reviewing) {
      for (const d of decisions.values()) {
        if (d.backing.some((p) => { const k = fileKind(p.path); return k === "JPEG" || k === "HEIF"; })) return true;
      }
    }
    return false;
  }, [stacks, reviewing, decisions]);
  const displayEntry = (entry: ImageEntry) =>
    preferredStackMember(membersOfStack(entry), pairFormat, variants[entry.imgid], fileKind);
  const filePicker = (entry: ImageEntry, className: string) => {
    const members = membersOfStack(entry);
    const file = displayEntry(entry);
    if (members.length < 2) return <bdi className={className} title={file.filename}>{file.filename}</bdi>;
    return <select className={`${className} culling-stack-file`} value={file.imgid}
      aria-label={t("library.culling.stackFile", { name: entry.filename })} title={file.filename}
      onChange={(e) => {
        const id = Number(e.currentTarget.value);
        zoomAnchor.current = null;
        setZoom(null);
        setVariants((old) => ({ ...old, [entry.imgid]: id }));
      }}>
      {members.map((i) => <option key={i.imgid} value={i.imgid}>{i.filename}</option>)}
    </select>;
  };
  const current = head && displayEntry(head);
  const video = !!current && isVideo(current);
  const remotePhoto = !!current && isRemote(current) && !video;
  const lightboxOpen = !!current;
  // the other files of a collapsed stack: marks go to them too, as in the grid, whichever file is on show
  const mates = head && current && covers.has(head.imgid)
    ? [head, ...covers.get(head.imgid)!].filter((i) => i.imgid !== current.imgid && !isRemote(i)) : [];
  const mark = (fields: Partial<ImageEntry>) => {
    for (const edit of stackEdits(current!, mates, fields)) onMeta(edit.photo, edit.fields);
  };
  const togglePick = () => onTogglePick([current!, ...mates.filter((i) => isPicked(i) === isPicked(current!))]);
  // the photos the arrows walk: the set's, when By set gives one, else the grid's
  const walk = head && scope ? scope(head.imgid) : null;
  const images = walk?.list ?? gridImages;
  const walkRef = useRef(walk);
  walkRef.current = walk;
  // an Auto Cull under review: the inspector beside the photo, the softest area outlined over it
  const decision = decisions.get(decisionKey(head?.path ?? "", head?.version));
  const [outline, setOutline] = useState(false);
  // the inspector's column is folded to one line over the photo until it is opened; the choice is kept
  const [inspectorOpen, setInspectorOpenState] = useState(() => { try { return settings.get(INSPECTOR_OPEN_KEY) === "1"; } catch { return false; } });
  const setInspectorOpen = (on: boolean) => { setInspectorOpenState(on); try { settings.set(INSPECTOR_OPEN_KEY, on ? "1" : "0"); } catch { /* not kept */ } };
  // Splits (1 = Single, 2..6 = Compare panes); migrated from legacy single/compare settings
  const [splits, setSplitsState] = useState<number>(() => {
    try { return parseLightboxSplits(settings.get(LIGHTBOX_VIEW_KEY)); } catch { return DEFAULT_SPLITS; }
  });
  const lastCompareSplits = useRef<number>(splits >= 2 ? splits : DEFAULT_SPLITS);
  const setSplits = (n: number) => {
    const clamped = Math.min(MAX_SPLITS, Math.max(MIN_SPLITS, Math.round(n)));
    if (clamped >= 2) lastCompareSplits.current = clamped;
    setSplitsState(clamped);
    try { settings.set(LIGHTBOX_VIEW_KEY, String(clamped)); } catch { /* not kept */ }
  };
  const [lbFullscreen, setLbFullscreenState] = useState(false);
  const lbFullscreenRef = useRef(false);
  const madeFullscreen = useRef(false);
  const setLbFullscreen = (on: boolean) => {
    if (on === lbFullscreenRef.current) return;
    lbFullscreenRef.current = on;
    setLbFullscreenState(on);
    if (on) {
      try {
        void getCurrentWindow().isFullscreen().then((full) => {
          if (full || !lbFullscreenRef.current) return;
          madeFullscreen.current = true;
          void commands.previewFullscreen(true);
        }).catch(() => {});
      } catch { /* outside Tauri */ }
    } else if (madeFullscreen.current) {
      madeFullscreen.current = false;
      try { void commands.previewFullscreen(false); } catch { /* outside Tauri */ }
    }
  };
  useEffect(() => {
    if (photo === null && lbFullscreenRef.current) setLbFullscreen(false);
  }, [photo]);
  useEffect(() => () => {
    if (madeFullscreen.current) {
      madeFullscreen.current = false;
      try { void commands.previewFullscreen(false); } catch { /* outside Tauri */ }
    }
  }, []);
  const cv = reviewing && head && !video && !remotePhoto ? compareView(head, images, gridImages, decisions, splits) : null;
  const compareOn = !!cv && splits >= 2;
  // In both Single and Compare modes, the open photo (`head`) is the active photo that keys and inspector act on
  const subject = head;
  // while the lightbox is open over a review, its active photo is what More, its menus and the set keys act on
  // (or the strip's frame a right-click opened the menu for, until that menu closes)
  const openCullMenu = useCull().menu;
  const [menuFor, setMenuFor] = useState<number | null>(null);
  useEffect(() => { if (!openCullMenu) setMenuFor(null); }, [openCullMenu]);
  const held = reviewing && subject ? menuFor ?? subject.imgid : null;
  useEffect(() => { holdTarget(held); }, [held]);
  useEffect(() => () => holdTarget(null), []);
  const more = (at: { x: number; y: number; opener: HTMLElement | null }, id?: number) => {
    if (id !== undefined) { setMenuFor(id); holdTarget(id); }
    openMenu({ kind: "more", ...at });
  };
  useLayoutEffect(() => {
    if (lightboxOpen) window.dispatchEvent(new Event("grid-video-hover-stop"));
  }, [lightboxOpen]);
  // opening culling drops the render-ahead queue: culling fetches its own previews
  useEffect(() => { editedPreviews.culling(photo !== null, cameraPreviews); }, [photo, cameraPreviews]);
  useEffect(() => () => editedPreviews.culling(false, false), []);
  // The frame is fixed for the window size, independent of photo or preview
  // dimensions, so swapping photos and zooming never moves the toolbar.
  const fitted = lbFullscreen ? { width: windowSize.width, height: windowSize.height } : fitLightbox(windowSize.width, windowSize.height);
  const zoomShow = useRef<(scale: number, isFit: boolean) => void>(() => {});
  const compareFit = useRef<() => number>(() => 1);
  const fullSize = () => {
    const known = current && current.width > 0 && current.height > 0 ? { w: current.width, h: current.height } : null;
    return paneSize(paintSize, known, detail);
  };
  const fitScale = () => {
    if (compareOn) return compareFit.current();
    const box = viewport.current;
    if (!box || !current) return 1;
    const dpr = window.devicePixelRatio || 1;
    const s = fullSize();
    // never past the drawn bitmap's own pixels: a preview smaller than the frame is not upscaled
    return Math.min(box.clientWidth / Math.max(1, s.w / dpr), box.clientHeight / Math.max(1, s.h / dpr), paintSize.width / Math.max(1, s.w));
  };
  useLayoutEffect(() => {
    zoomShow.current(zoom ?? fitScale(), zoom === null);
  });
  useEffect(() => {
    const resize = () => setWindowSize({width: window.innerWidth, height: window.innerHeight});
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!current || video || remotePhoto) return;
      e.preventDefault();
      const image = canvas.current?.getBoundingClientRect();
      const bounds = el.getBoundingClientRect();
      if (image && image.width && image.height) zoomAnchor.current = {
        ix: Math.max(0, Math.min(1, (e.clientX - image.left) / image.width)),
        iy: Math.max(0, Math.min(1, (e.clientY - image.top) / image.height)),
        sx: e.clientX - bounds.left, sy: e.clientY - bounds.top,
      };
      const fit = fitScale();
      setZoom(wheelZoom(zoomRef.current ?? fit, e.deltaY, e.ctrlKey, fit));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [current?.imgid, current?.width, current?.height, detail, paintSize, video, remotePhoto, compareOn]);
  const previousIndex = useRef(0);
  useEffect(() => { if (head) previousIndex.current = images.indexOf(head); else if (photo !== null) setPhoto(fallbackPhoto(images, previousIndex.current)); }, [images, photo]);
  const keywords = async (items: ImageEntry[]) => {
    const generation = ++keywordGeneration.current;
    setTargets(items); setLists([]); setError("");
    try {
      const [meta, all] = await Promise.all([Promise.all(items.map(async i => isVideo(i)
        ? (await commands.videoMetadata(...videoIdentity(i))).keywords
        : (await commands.meta(i.imgid)).image.keywords)), commands.keywords()]);
      if (generation !== keywordGeneration.current) return;
      setLists(meta); setKnown([...new Set([...all, ...items.flatMap(i => i.keywords ?? [])])]);
    } catch (e) { if (generation === keywordGeneration.current) setError(String(e)); }
  };
  useEffect(() => {
    const open = (event: Event) => {
      const ids = (event as CustomEvent<number[]>).detail;
      void keywords(allImages.filter(i => ids.includes(i.imgid) && (!i.remote || isVideo(i))));
    };
    window.addEventListener("grid-keywords", open);
    return () => window.removeEventListener("grid-keywords", open);
  });
  // The F key, the toolbar button, the menu and a thumbnail's icon all open the
  // lightbox through here: the photo asked for, else the hovered one, else the
  // anchor or selection.
  const hoveredPhoto = () => document.querySelector(".filmstrip.grid .thumb:hover")?.getAttribute("data-imgid");
  const cullingTarget = (asked?: number) => pickCullingTarget(images, asked, hoveredPhoto(), anchor, selection);
  useEffect(() => {
    const open = (event: Event) => {
      if (document.querySelector(".modal-backdrop")) return;
      // the button and the menu always open something: with no photo hovered or
      // selected, the first one
      const detail = (event as CustomEvent<{ imgid?: number; compare?: boolean }>).detail;
      const target = cullingTarget(detail?.imgid) ?? images[0];
      if (!target) return;
      // Compare is an explicit request from the culling set UI; if currently Single (1), switch back to the last
      // Compare split count (default 2), otherwise keep the current 2..6 count.
      if (detail?.compare && splits === 1) setSplits(lastCompareSplits.current);
      direction.current = 1; setPhoto(target.imgid);
    };
    window.addEventListener("grid-culling-open", open);
    return () => window.removeEventListener("grid-culling-open", open);
  });
  const reviewDecision = () => cullState().decisions.get(decisionKey(subject?.path ?? "", subject?.version));
  // Ctrl+Enter: the set is reviewed, and the next one that is not opens, as in the grid (cullEdits confirmNext)
  // what Reviewed, next set did, said in the lightbox; cleared after a while
  const [lbNote, setLbNote] = useState("");
  const reviewGroup = decision?.group ?? null;
  useEffect(() => {
    if (!lbNote) return;
    const id = window.setTimeout(() => setLbNote(""), 5000);
    return () => window.clearTimeout(id);
  }, [lbNote]);
  // a set's Best frame (else its first) among the photos the lightbox can open
  const leadEntry = (set: number) => {
    const byPhoto = new Map(gridImages.map(i => [decisionKey(i.path, i.version), i]));
    const lead = [bestOf(set), ...membersOf(set)].find(d => d && byPhoto.has(decisionKey(d.path, d.version)));
    return lead && byPhoto.get(decisionKey(lead.path, lead.version));
  };
  // the first of the Blurry photos stop among the photos the lightbox can open
  const blurEntry = () => gridImages.find(i => { const d = cullState().decisions.get(decisionKey(i.path, i.version)); return !!d && inBlurStop(d); });
  // the set strip's segments and Reviewed, next set open a stop (a set, or the last one, the Blurry photos) in Compare from
  // wherever the lightbox is
  const goToSet = (stop: Stop) => {
    const entry = stop === BLUR ? blurEntry() : leadEntry(stop);
    if (!entry) return;
    direction.current = 1; setPhoto(entry.imgid);
  };
  // the Blurry photos stop: Checked, back to grid marks it checked and closes the lightbox
  const atBlur = !!walk?.blur;
  const checkBlur = () => {
    setBlurChecked(true);
    setPhoto(null);
    showToast({ text: t("cull.review.blurChecked"), notes: [], undo: false, error: false });
  };
  const rejectAllBlurry = () => {
    const plan = cullState().plan;
    if (!plan) return;
    void decide(blurStopOf(plan.decisions).map(d => d.id), "reject");
  };
  const allBlurryRejected = !!walk?.blur && blurStopOf(decisions.values()).every(d => d.status === "reject");
  const reviewedNext = async () => {
    if (atBlur) { checkBlur(); return; }
    const group = reviewGroup;
    if (group === null || !cullState().plan) return;
    try {
      if (!cullState().sets.get(group)?.reviewed && !(await markReviewed([group], true))) return;
      const plan = cullState().plan;
      if (!plan) return;
      const next = stopAfterSet(plan, group, cullState().blurChecked);
      // nothing left: back to the grid, where the review bar reads "Every set checked" and offers Apply
      if (next === null) { setPhoto(null); showToast({ text: t("cull.review.allDone"), notes: [], undo: true, error: false }); return; }
      if (!(next === BLUR ? blurEntry() : leadEntry(next))) return;
      goToSet(next);
      setLbNote(t("cull.review.confirmedNext"));
      showToast({ text: t("cull.review.confirmedNext"), notes: [], undo: true, error: false });
    } catch (err) { setError(String(err)); }
  };
  const rejectAll = atBlur && <button type="button" className="btn" disabled={allBlurryRejected}
    title={t("cull.lightbox.rejectAllBlurryHint")} onClick={rejectAllBlurry}>{t("cull.lightbox.rejectAllBlurry")}</button>;
  const nextSet = reviewing && atBlur ? <button type="button" className="culling-set-button" data-blur-checked
    aria-label={t("cull.lightbox.checkedBack")} aria-keyshortcuts={reviewShortcut}
    title={`${t("cull.lightbox.checkedBackHint")} (${t(IS_MAC ? "cull.lightbox.reviewedMac" : "cull.lightbox.reviewedCtrl")})`}
    onClick={checkBlur}>
    <span className="culling-next-check"><Check size={13} aria-hidden="true" /></span>
    {t("cull.lightbox.checkedBack")}
  </button> : reviewing && reviewGroup !== null && <button type="button" className="culling-set-button"
    aria-label={t("cull.lightbox.reviewedNext")} aria-keyshortcuts={reviewShortcut}
    title={`${t("cull.lightbox.reviewedHint")} (${t(IS_MAC ? "cull.lightbox.reviewedMac" : "cull.lightbox.reviewedCtrl")})`}
    onClick={() => void reviewedNext()}>
    <span className="culling-next-check"><Check size={13} aria-hidden="true" /></span>
    {t("cull.review.reviewed")} <ArrowRight className="culling-set-arrow" size={15} aria-hidden="true" />
  </button>;
  const decideCull = (d: CullDecision, status: "keep" | "reject") =>
    void overrideDecision(d, status, null, onCullChanges).catch((err) => setError(String(err)));
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      // the review's menus and dialogs open over the lightbox and take the keys while they are open, as does the
      // Keyboard Shortcuts list
      if (document.querySelector(".cg-menu, .cull-dialog-backdrop, .shortcuts-backdrop")) return;
      // ? lists the keys: the review's own while an Auto Cull is under review, else the app's
      if (e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey && targets.length === 0
          && !(e.target as HTMLElement | null)?.closest('input:not([type="range"]),textarea,select,[contenteditable=true]')
          && (photo !== null || !document.querySelector(".modal-backdrop"))) {
        e.preventDefault(); e.stopImmediatePropagation();
        if (!e.repeat) { if (cullState().plan) openCheat(true); else onShortcuts(); }
        return;
      }
      // B, [ and ] and the set keys are Auto Cull's (its listener below): this table swallows keys it does not know, and runs first
      // in the By-set grid K keeps (useCullKeys.ts), so it does not open keywords there
      if (reviewing && photo === null && reviewTakes(e)) return;
      // K keeps a photo the cull decided on, instead of opening its keywords
      if (reviewing && photo !== null && (letterOf(e) === "b" || e.key === "[" || e.key === "]" || reviewKey(e)
        || (letterOf(e) === "k" && !e.shiftKey && !!reviewDecision()))) return;
      const k = e.code === "KeyP"
        ? (e.shiftKey || e.repeat ? "" : "pick")
        : e.key.toLowerCase();
      const focused = e.target as HTMLElement | null;
      if (focused?.tagName === "SELECT") return;
      if (video && e.code === "Space" && focused?.closest(".culling-video")) return;
      const adjustSlider = !!focused?.closest('input[type="range"]') && (k === "arrowleft" || k === "arrowright");
      const keywordImages = keywordScope?.() ?? allImages;
      const chosen = keywordTargets(keywordImages, selection);
      const target = pickCullingTarget(images, undefined, document.querySelector(".filmstrip.grid .thumb:hover")?.getAttribute("data-imgid"), anchor, selection);
      const { kind, action } = cullingKey(k, {
        photo, keywordsOpen: targets.length > 0, writing,
        blocked: e.ctrlKey || e.metaKey || e.altKey || adjustSlider
          || !!focused?.closest('input:not([type="range"]),textarea,[contenteditable=true]'),
        modalOpen: !!document.querySelector(".modal-backdrop"),
        hasTarget: !!target || chosen.length > 0, hasCurrent: !!current,
      });
      if (kind === "ignore") return;
      e.stopImmediatePropagation();
      if (kind === "swallow") return;
      e.preventDefault();
      // Auto advance: the next photo is taken from the list as it is now; if the change drops this photo from a
      // filtered list, the photo shown is already the next one, so the fallback effect (previousIndex) has nothing to do.
      // In Compare mode, advance along cv.strip and when going past the end of the set, mark Reviewed and advance.
      const advance = () => {
        const step = autoAdvanceStep({
          on: autoAdvance, repeat: e.repeat, remote: remotePhoto, compare: compareOn,
          images, strip: cv?.strip, photo, direction: direction.current,
        });
        if (step.photo !== null) setPhoto(step.photo);
        else if (step.reviewNext) void reviewedNext();
      };
      switch (action?.type) {
        case "closeKeywords": ++keywordGeneration.current; setTargets([]); break;
        case "holdSpace": {
          if (video) {
            if (e.repeat) break;
            const player = viewport.current?.querySelector("video");
            if (player?.paused) void player.play().catch(() => {});
            else player?.pause();
          } else { space.current = true; setSpaceHeld(true); }
          break;
        }
        case "closeLightbox": setPhoto(null); break;
        case "toggleLightbox": direction.current = 1; setPhoto(photo ? null : target?.imgid ?? null); break;
        case "keywords": if (!remotePhoto) void keywords(current ? [current] : keywordTargets(keywordImages, selection, target?.imgid)); break;
        case "toggleZoom": if (video || remotePhoto) break; zoomAnchor.current = null; setZoom(zoomRef.current === null ? 1 : null); break;
        case "step": {
          if (compareOn && cv && subject) {
            // Compare steps through all frames in the set / stop strip
            const to = stepAllFrames(cv.strip, subject, action.by);
            if (to) { direction.current = action.by; setPhoto(to.imgid); }
            break;
          }
          direction.current = action.by;
          const next = images[images.findIndex((i) => i.imgid === photo) + direction.current];
          if (next) setPhoto(next.imgid);
          break;
        }
        case "rate": if (!remotePhoto) {
          mark({ rating: action.value, rejected: false });
          // a rating is a keep: it takes a photo the cull proposed to reject off the reject list
          const d = reviewing ? reviewDecision() : undefined;
          if (d?.status === "reject" && action.value >= 1) decideCull(d, "keep");
          advance();
        } break;
        // a held key repeats: only its first press toggles, or the label or flag flickers to a chance state
        case "label": if (!remotePhoto && !e.repeat) { mark({ labels: current!.labels ^ (1 << action.bit) }); advance(); } break;
        case "togglePick": if (!remotePhoto) { togglePick(); advance(); } break;
        // during a review X decides the cull's proposal (written on Apply, undoable in its history), not the library flag
        case "toggleReject": {
          if (e.repeat) break;
          const d = reviewing ? reviewDecision() : undefined;
          if (d) { decideCull(d, d.status === "reject" ? "keep" : "reject"); advance(); }
          else if (!remotePhoto) { mark({ rejected: !current!.rejected }); advance(); }
          break;
        }
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });
  // Auto Cull: ] and [ move to the next and previous set, K keeps the open photo and B makes it the best (X and the
  // ratings decide it in the lightbox's own table above). Its own listener, so that table stays as it was
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (document.querySelector(".cg-menu, .cull-dialog-backdrop, .shortcuts-backdrop")) return;
      const rk = reviewing && photo !== null && !document.querySelector("[data-grid-keywords-dialog]")
        && !(e.target as HTMLElement | null)?.closest('input:not([type="range"]),textarea,select,[contenteditable=true]') ? reviewKey(e) : null;
      if (rk) {
        e.preventDefault(); e.stopImmediatePropagation();
        if (rk === "more") { const r = document.querySelector(".lbc-more")?.getBoundingClientRect(); openMenu({ kind: "more", x: r?.left ?? 120, y: (r?.top ?? 128) - 8, opener: document.activeElement as HTMLElement | null }); }
        else runKey(rk);
        return;
      }
      const command = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      if (lightboxOpen && reviewing && (reviewGroup !== null || atBlur) && targets.length === 0
          && command && !e.altKey && !e.shiftKey && !e.repeat && e.code === "Enter"
          && !(e.target as HTMLElement | null)?.closest('input:not([type="range"]),textarea,select,[contenteditable=true]')) {
        e.preventDefault(); e.stopImmediatePropagation(); void reviewedNext(); return;
      }
      if (photo === null || e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.shiftKey || document.querySelector("[data-grid-keywords-dialog]")
          || (e.target as HTMLElement | null)?.closest('input:not([type="range"]),textarea,select,[contenteditable=true]')) return;
      const w = walkRef.current;
      const to = e.key === "]" ? w?.next : e.key === "[" ? w?.prev : undefined;
      if (to != null) { e.preventDefault(); e.stopImmediatePropagation(); direction.current = e.key === "]" ? 1 : -1; setPhoto(to); return; }
      const d = reviewDecision();
      const advanceReview = () => {
        const step = autoAdvanceStep({
          on: autoAdvance, repeat: false, remote: remotePhoto, compare: compareOn,
          images, strip: cv?.strip, photo, direction: direction.current,
        });
        if (step.photo !== null) setPhoto(step.photo);
        else if (step.reviewNext) void reviewedNext();
      };
      if (letterOf(e) === "k" && d && reviewing) {
        e.preventDefault(); e.stopImmediatePropagation();
        if (d.status !== "keep") decideCull(d, "keep");
        advanceReview();
        return;
      }
      if (letterOf(e) !== "b" || !d || !reviewing) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (!(d.best && d.status === "keep" || d.group === null)) void overrideDecision(d, "keep", true, onCullChanges).catch((err) => setError(String(err)));
      if (d.group !== null) advanceReview();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });
  useEffect(() => {
    const release = () => { space.current = false; setSpaceHeld(false); };
    const up = (e: KeyboardEvent) => { if (e.key === " ") release(); };
    window.addEventListener("keyup", up); window.addEventListener("blur", release);
    return () => { window.removeEventListener("keyup", up); window.removeEventListener("blur", release); };
  }, []);
  useEffect(() => () => {
    const state = animation.current;
    if (state) cancelAnimationFrame(state.frame);
    animation.current = null;
  }, [photo]);
  // the photo the canvas holds (its identity and long edge), whatever the size it was asked at
  const shown = useRef<{ id: string; long: number } | null>(null);
  // the decoded previews read-ahead holds: eviction passes over these
  const keep = useRef(new Set<string>());
  // the disk-cache entries read-ahead has made sure of in this lightbox, so a step back does not ask again
  const warmed = useRef(new Set<string>());
  const photoId = (e: ImageEntry) => JSON.stringify([e.imgid, e.path, e.version, e.edited, revisionOf?.(e.imgid) ?? 0]);
  // what comes after the photo: the rest of the walk in the direction of travel, then the next set's photos
  const aheadOf = (entry: ImageEntry) => {
    const { count, both } = loadReadAhead();
    const w = walkRef.current;
    const nextSet = w ? (direction.current > 0 ? w.next : w.prev) : null;
    const after = nextSet != null && scope ? scope(nextSet)?.list ?? [] : [];
    const plan = cullingReadAhead(images.filter(i => !isVideo(i)), photo ?? entry.imgid, direction.current, after.filter(i => !isVideo(i)),
      { memory: Math.max(count, CULL_MEMORY_AHEAD), behind: both ? Math.max(count, 1) : 0, disk: CULL_DISK_AHEAD });
    return {
      memory: plan.memory.map(displayEntry),
      disk: plan.disk.map(displayEntry),
    };
  };
  // read-ahead's far half: previews rendered into the disk cache at background priority, never decoded here
  const warmAhead = (list: ImageEntry[], size: number, compare: boolean) => {
    for (const entry of list) {
      if (entry.imgid === activeEditorId || refreshPending?.(entry.imgid)) continue;
      const kind = fileKind(entry.filename);
      // the same cache entry the lightbox (or Compare's panes) will look for
      const cameraPreview = !compare && cameraPreviews && entry.edited && kind === "RAW";
      const preferSource = !entry.edited && (kind === "RAW" || kind === "JPEG");
      const editedPreview = entry.edited && !cameraPreview;
      const id = JSON.stringify([photoId(entry), size, compare, cameraPreview]);
      if (warmed.current.has(id)) continue;
      void queue.current.enqueue(async () => {
        await warmThumb(entry, size, preferSource, cameraPreview, editedPreview);
        if (warmed.current.size > 4000) warmed.current.clear();
        warmed.current.add(id);
      }).catch(() => {});
    }
  };
  // Retarget the active animation when better pixels arrive; do not restart it
  // from the current rectangle. That restart made previews visibly bounce.
  const oriented = fullSize();
  const targetWidth = detailed ? oriented.w / devicePixelRatio * zoom! : paintSize.width;
  const targetHeight = detailed ? oriented.h / devicePixelRatio * zoom! : paintSize.height;
  const box = viewport.current;
  const factor = detailed ? 1 : box
    ? fitNoUpscale(box.clientWidth, box.clientHeight, targetWidth, targetHeight, devicePixelRatio) : 1;
  targetSize.current = { width: Math.max(1, targetWidth * factor), height: Math.max(1, targetHeight * factor) };
  zooming.current = detailed;
  useEffect(() => {
    const image = canvas.current, viewportBox = viewport.current;
    if (!image || !viewportBox || !current) return;
    const s = fullSize();
    const w = detailed ? s.w / devicePixelRatio * zoom! : paintSize.width;
    const h = detailed ? s.h / devicePixelRatio * zoom! : paintSize.height;
    const scale = detailed ? 1 : fitNoUpscale(viewportBox.clientWidth, viewportBox.clientHeight, w, h, devicePixelRatio);
    targetSize.current = { width: Math.max(1, w * scale), height: Math.max(1, h * scale) };
    if (animation.current) return;
    const rect = image.getBoundingClientRect();
    animation.current = { frame: 0, width: rect.width || targetSize.current.width,
      height: rect.height || targetSize.current.height };
    const step = () => {
      const state = animation.current;
      if (!state) return;
      const target = targetSize.current;
      state.width = easeZoom(state.width, target.width);
      state.height = easeZoom(state.height, target.height);
      image.style.width = state.width + "px"; image.style.height = state.height + "px";
      if (!zooming.current) { viewportBox.scrollLeft *= 1 - ZOOM_EASE; viewportBox.scrollTop *= 1 - ZOOM_EASE; }
      else {
        const anchor = zoomAnchor.current ?? {ix:.5, iy:.5, sx:viewportBox.clientWidth/2, sy:viewportBox.clientHeight/2};
        viewportBox.scrollLeft = state.width * anchor.ix - anchor.sx + Math.max(0, (viewportBox.clientWidth - state.width) / 2);
        viewportBox.scrollTop = state.height * anchor.iy - anchor.sy + Math.max(0, (viewportBox.clientHeight - state.height) / 2);
      }
      if (state.width !== target.width || state.height !== target.height) state.frame = requestAnimationFrame(step);
      else animation.current = null;
    };
    animation.current.frame = requestAnimationFrame(step);
  }, [zoom, detail, paintSize, fitted.width, fitted.height, photo, reviewing, inspectorOpen]);
  useLayoutEffect(() => {
    if (!current || video || compareOn) {
      setDetail(false); setBusy(false); setError("");
      ++previewEpoch.current;
      pendingPreviews.current.clear();
      for (const bitmap of previews.current.values()) bitmap.close();
      previews.current.clear();
      shown.current = null;
      if (!current) warmed.current.clear();
      // Compare draws its own panes from the disk cache: read ahead into it at their size
      const paneSize = comparePreviewSize();
      if (!current || video || remotePhoto || !(paneSize > 0)) return;
      const plan = aheadOf(current);
      const later = setTimeout(() => warmAhead([...plan.memory, ...plan.disk], paneSize, true), 400);
      return () => { clearTimeout(later); queue.current.replace(); };
    }
    let stale = false;
    const epoch = previewEpoch.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const q = queue.current;
    q.replace();
    const box = viewport.current;
    const size = detailed ? 0 : Math.ceil(Math.max(box?.clientWidth ?? window.innerWidth * .86,
      box?.clientHeight ?? window.innerHeight * .86) * devicePixelRatio);
    const id = photoId(current);
    // back to Fit from a zoom: the canvas still holds this photo at full size (or its Fit preview, when the full
    // one had not come), so it stays, and the zoom eases out of it; drawing the grid's small thumbnail first made
    // the photo shrink to that and grow again
    const kept = !detailed && shown.current?.id === id && shown.current.long >= size;
    setDetail(false); setBusy(!kept); setError("");
    if (!detailed && !kept && canvas.current) { canvas.current.getContext("2d")?.clearRect(0, 0, canvas.current.width, canvas.current.height); shown.current = null; }
    keep.current = new Set();

    // what render-ahead uses after an edit, so it matches what culling asks for
    if (!detailed && size > 0) {
      try { if (settings.get(PREVIEW_SIZE_KEY) !== String(size)) settings.set(PREVIEW_SIZE_KEY, String(size)); } catch { /* not kept */ }
    }
    const draw = (bitmap: ImageBitmap) => {
      if (!stale && canvas.current) {
        if (!detailed && viewport.current && canvas.current) {
          const scale = fitNoUpscale(viewport.current.clientWidth, viewport.current.clientHeight, bitmap.width, bitmap.height, devicePixelRatio);
          canvas.current.style.width = bitmap.width * scale + "px";
          canvas.current.style.height = bitmap.height * scale + "px";
        }
        setPaintSize({width: bitmap.width, height: bitmap.height});
        canvas.current.width = bitmap.width; canvas.current.height = bitmap.height;
        canvas.current.getContext("2d")?.drawImage(bitmap, 0, 0);
        shown.current = { id, long: Math.max(bitmap.width, bitmap.height) };
      }
    };
    // Borrow the grid bitmap only for this synchronous draw; its loader owns it.
    // A virtual copy is looked up by imgid, never by the shared original path.
    const small = kept ? undefined : thumbnail(current.imgid);
    if (!detailed && small && canvas.current) {
      if (!detailed && viewport.current && canvas.current) {
        const scale = fitNoUpscale(viewport.current.clientWidth, viewport.current.clientHeight, small.width, small.height, devicePixelRatio);
        canvas.current.style.width = small.width * scale + "px";
        canvas.current.style.height = small.height * scale + "px";
      }
      setPaintSize({width: small.width, height: small.height});
      canvas.current.width = small.width; canvas.current.height = small.height;
      canvas.current.getContext("2d")?.drawImage(small, 0, 0);
      shown.current = { id, long: Math.max(small.width, small.height) };
    }
    const cameraPreviewFor = (entry: ImageEntry, requested: number) =>
      cameraFit && requested > 0 && entry.edited && fileKind(entry.filename) === "RAW";
    // the rendered preview of an edited photo is kept longest (an edit- cache entry)
    const editedPreviewFor = (entry: ImageEntry, requested: number) =>
      requested > 0 && entry.edited && !cameraPreviewFor(entry, requested);
    const key = (entry: ImageEntry, requested: number) =>
      JSON.stringify([entry.imgid, entry.path, entry.version, entry.edited, revisionOf?.(entry.imgid) ?? 0, requested, cameraPreviewFor(entry, requested), editedPreviewFor(entry, requested)]);
    const load = async (entry: ImageEntry, requested: number, foreground = false) => {
      const id = key(entry, requested);
      const cached = previews.current.get(id);
      if (cached) return cached;

      // Native detail belongs to its caller. The active editor can save edits
      // before a foreground load without changing the grid entry's version.
      const share = requested !== 0 && entry.imgid !== activeEditorId;
      const pending = pendingPreviews.current;
      const existing = share ? pending.get(id) : undefined;
      if (existing) return existing;

      const request = (async () => {
        const kind = fileKind(entry.filename);
        const preferSource = requested > 0 && !entry.edited && (kind === "RAW" || kind === "JPEG");
        const cameraPreview = cameraPreviewFor(entry, requested);
        const editedPreview = editedPreviewFor(entry, requested);
        // saved by a paste whose thumbnail refresh has not rendered yet: until
        // then its cache names go by the folder's listing from before the
        // save (cache.rs `refresh`), so the disk could give the old preview
        const saved = refreshPending?.(entry.imgid) ?? false;
        const disk = saved ? null : await fetchCachedThumb(entry, requested, preferSource, cameraPreview, editedPreview);
        const bitmap = disk ?? await fetchThumb(entry.imgid, requested, entry, false, foreground, preferSource, cameraPreview, editedPreview);
        if (epoch !== previewEpoch.current) { bitmap.close(); return null; }
        if (requested === 0) return bitmap;
        // In the active editor case an independent load may already have
        // filled this key. Retire its bitmap before taking ownership.
        previews.current.get(id)?.close();
        previews.current.set(id, bitmap);
        // the oldest go first, but never the photo shown or one read ahead for it
        while (previews.current.size > Math.max(8, keep.current.size + 2)) {
          const keys = [...previews.current.keys()];
          const oldest = keys.find(k => !keep.current.has(k)) ?? keys[0];
          previews.current.get(oldest)!.close(); previews.current.delete(oldest);
        }
        return bitmap;
      })();
      if (!share) return request;
      pending.set(id, request);
      try {
        return await request;
      } finally {
        if (pending.get(id) === request) pending.delete(id);
      }
    };
    // the next photos (and sets) decoded and held, and more rendered into the disk cache, once the shown one is ready
    const ahead = () => {
      const plan = aheadOf(current);
      keep.current = new Set([key(current, size), ...plan.memory.map(n => key(n, size))]);
      if (!plan.memory.length && !plan.disk.length) return;
      const next = images[images.findIndex((i) => i.imgid === photo) + direction.current];
      // Give the next edited photo the full viewing time to render, once
      // the current Fit preview is ready. Keep the timer cancellable.
      timer = setTimeout(() => {
        for (const neighbor of plan.memory) {
          void q.enqueue(async () => { await load(neighbor, size); }).catch(() => {});
        }
        warmAhead(plan.disk, size, false);
      }, next?.edited ? 0 : 180);
    };
    const show = async () => {
      if (kept) { ahead(); return; }
      if (remotePhoto) {
        const bitmap = await fetchImmichThumb(current.imgid);
        if (!stale) { draw(bitmap); setBusy(false); }
        bitmap.close();
        return;
      }
      const cached = previews.current.get(key(current, size));
      if (cached) draw(cached);
      else {
        // A foreground preview starts independently of the speculative queue.
        await prepare(current.imgid);
        if (stale) return;
        const bitmap = await load(current, size, true);
        if (bitmap) {
          if (stale) { if (size === 0) bitmap.close(); } else { draw(bitmap); if (size === 0) bitmap.close(); }
        }
      }
      if (stale) return;
      setDetail(detailed); setBusy(false);
      if (detailed) return;
      ahead();
    };
    void show().catch(e => { if (!stale) { setError(String(e)); setBusy(false); } });
    return () => { stale = true; clearTimeout(timer); q.replace(); };
  }, [current?.imgid, current?.path, current?.version, current?.edited, current && revisionOf?.(current.imgid), activeEditorId, detailed, cameraFit, pairFormat, retry, video, remotePhoto, compareOn]);
  // Compare keeps its zoom from one reject to the next, so the same detail is compared; one photo starts at Fit
  useEffect(() => { if (!compareOn) setZoom(null); }, [photo]);
  useEffect(() => () => { queue.current.replace(); ++previewEpoch.current; pendingPreviews.current.clear(); for (const bitmap of previews.current.values()) bitmap.close(); previews.current.clear(); ++keywordGeneration.current; }, []);
  useEffect(() => {
    if (targets.length && lists.length === targets.length)
      document.querySelector<HTMLInputElement>("[data-grid-keywords-dialog] input")?.focus();
  }, [targets, lists.length]);
  // `only` limits the change to those photos, for a suggestion that fits some
  const change = async (add: string[], remove: string[], only?: number[]) => {
    if (writing) return;
    setWriting(true); setError("");
    try {
      const result = await Promise.allSettled(targets.map(async (i, n) => {
        if (only && !only.includes(i.imgid)) return lists[n] ?? [];
        const names = [...new Set(add.map(parseKeyword).filter(Boolean))];
        const list = isVideo(i) ? (await commands.videoMetadataSet(...videoIdentity(i), { add_keywords: names, remove_keywords: remove })).keywords
          : await commands.keywordsSet(i.imgid, names, remove);
        onKeywords(i.imgid, list); return list;
      }));
      setLists(result.map((r, n) => r.status === "fulfilled" ? r.value : lists[n] ?? []));
      if (result.some(r => r.status === "rejected")) setError(t("library.culling.updateError"));
    } finally { setWriting(false); }
  };
  const zoomBar = <ZoomBar disabled={false} register={show => {
    zoomShow.current = show;
    show(zoomRef.current ?? fitScale(), zoomRef.current === null);
  }} fit={fitScale} onZoom={value => {
    zoomAnchor.current = null;
    setZoom(typeof value === "number" ? value : null);
  }} onToggle={() => {
    zoomAnchor.current = null;
    setZoom(zoomRef.current === null ? 1 : null);
  }} />;
  const lightboxActions = current && (
    <div className="culling-actions">
      {cv && <div className="lbc-splits" title={t("cull.lightbox.splitsHint")}>
        <span className="lbc-splits-label">{t("cull.lightbox.splits")}</span>
        <input type="range" min={MIN_SPLITS} max={MAX_SPLITS} step={1} value={splits}
          aria-label={t("cull.lightbox.splits")}
          aria-valuetext={t("cull.lightbox.splitsValue", { n: splits })}
          onPointerDown={(e) => {
            const el = e.currentTarget;
            const release = () => {
              el.blur();
              window.removeEventListener("pointerup", release);
              window.removeEventListener("pointercancel", release);
            };
            window.addEventListener("pointerup", release);
            window.addEventListener("pointercancel", release);
          }}
          onClick={(e) => { if (e.detail > 0) e.currentTarget.blur(); }}
          onChange={(e) => setSplits(Number(e.currentTarget.value))} />
        <span className="lbc-splits-count" aria-hidden="true">{formatNumber(splits)}</span>
      </div>}
      {!video && !remotePhoto && hasPairs && <SegmentedControl<PairFormat>
        size="small"
        inline
        label={t("library.culling.pairFormat")}
        title={t("library.culling.pairFormatHint")}
        value={pairFormat}
        onChange={setPairFormat}
        data={{ "data-culling-pair-format": pairFormat }}
        options={[
          { value: "raw", label: t("library.culling.pairFormatRaw") },
          { value: "jpeg", label: t("library.culling.pairFormatJpeg") },
        ]} />}
      {!video && !remotePhoto && !compareOn && <button type="button" className="tool" aria-pressed={cameraPreviews}
        aria-label={t("library.culling.cameraPreviews")}
        title={t("library.culling.cameraPreviewsHint")}
        onClick={() => setCameraPreviews(value => !value)}><Camera size={16} aria-hidden="true" /></button>}
      {!remotePhoto && <button type="button" className="tool" aria-pressed={autoAdvance}
        aria-label={t("library.culling.autoAdvance")}
        title={t("library.culling.autoAdvanceHint")}
        onClick={() => setAutoAdvance(!autoAdvance)}><SkipForward size={16} aria-hidden="true" /></button>}
      {!remotePhoto && <button type="button" className="tool" aria-label={t("library.culling.keywords")}
        title={t("library.culling.keywords")} onClick={() => void keywords([current])}><Tag size={16} aria-hidden="true" /></button>}
      {!video && <button type="button" className="tool" aria-label={t("library.culling.edit")}
        title={t("library.culling.edit")} onClick={() => onEdit(current)}><SlidersHorizontal size={16} aria-hidden="true" /></button>}
      {compareOn && <button type="button" className={`tool${inspectorOpen ? " on" : ""}`}
        aria-expanded={inspectorOpen} aria-label={t(inspectorOpen ? "cull.inspector.collapse" : "cull.inspector.expand")}
        title={t(inspectorOpen ? "cull.inspector.collapse" : "cull.inspector.expand")}
        onClick={() => setInspectorOpen(!inspectorOpen)}><CircleHelp size={18} aria-hidden="true" /></button>}
      <button type="button" className="tool" aria-pressed={lbFullscreen}
        aria-label={t(lbFullscreen ? "library.culling.exitFullscreen" : "library.culling.fullscreen")}
        title={t(lbFullscreen ? "library.culling.exitFullscreen" : "library.culling.fullscreen")}
        onClick={() => setLbFullscreen(!lbFullscreen)}>
        {lbFullscreen ? <Minimize2 size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}
      </button>
      <button type="button" className="tool" aria-label={t("library.culling.close")}
        title={t("library.culling.close")} onClick={() => setPhoto(null)}><X size={16} aria-hidden="true" /></button>
    </div>
  );
  const shared = lists.length === targets.length ? (lists[0] ?? []).filter(k => lists.every(l => l.includes(k))) : [];
  return <>
    {head && current && <div className={`modal-backdrop culling-backdrop${lbFullscreen ? " culling-fullscreen" : ""}`}
      onClick={e => { if (e.target === e.currentTarget) setPhoto(null); }} role="dialog" aria-modal="true" aria-label={t("library.culling.preview")}>
      {([-1, 1] as const).map(dir => {
        const next = compareOn && cv && subject ? stepAllFrames(cv.strip, subject, dir) : images[images.indexOf(head) + dir];
        return <button key={dir} className={`culling-arrow ${dir < 0 ? "previous" : "next"}`}
          style={dir < 0 ? { left: `max(4px, calc(50% - ${fitted.width / 2 + 40}px))` }
            : { right: `max(4px, calc(50% - ${fitted.width / 2 + 40}px))` }}
          disabled={!next} aria-label={t(dir < 0 ? "library.culling.previous" : "library.culling.next")}
          title={t(dir < 0 ? "library.culling.previous" : "library.culling.next")}
          onClick={() => { if (next) { direction.current = dir; setPhoto(next.imgid); } }} />;
      })}
      {/* a plain wrapper (display: contents) unless a cull is reviewed, so the lightbox keeps its place either way */}
      <div className={`culling-body${reviewing ? " reviewing" : ""}`} style={reviewing ? fitted : undefined}>
      <div className={`culling-lightbox${lbFullscreen ? " culling-fullscreen" : ""}`} style={reviewing ? undefined : fitted}>
        {!compareOn && <div className="culling-toolbar">
          <div className="culling-photo-info">
            {filePicker(head, "culling-filename")}
            <span className="culling-photo-count">{walk && walk.group !== null
              ? t("cull.group.lightboxCount", { n: formatNumber(walk.group), at: formatNumber(images.indexOf(head) + 1), total: formatNumber(images.length) })
              : `${formatNumber(images.indexOf(head) + 1)}/${formatNumber(images.length)}`}</span>
          </div>
          {lightboxActions}
        </div>}
        {!compareOn && reviewing && !inspectorOpen && <CullStrip image={subject ?? current} outline={outline} onOutline={setOutline}
          onOpen={() => setInspectorOpen(true)} />}
        {compareOn && cv ? <LightboxCompare view={cv} current={head} displayEntry={displayEntry} filePicker={filePicker} subject={subject ?? null} decisions={decisions} thumbnail={thumbnail} prepare={prepare}
            outline={outline} canPrev={walk?.prev != null} busy={false} problem="" note={lbNote}
            actions={lightboxActions} onOpenSet={goToSet} blurStop={atBlur} rejectAll={rejectAll}
            onOpen={id => { setPhoto(id); }}
            onPrevSet={() => { if (walk?.prev != null) { direction.current = -1; setPhoto(walk.prev); } }}
            zoom={zoom} onZoom={setZoom} space={{ held: spaceHeld, current: space }} fitRef={compareFit}
            zoomBar={zoomBar} nextSet={nextSet} onMore={more} onChanges={onCullChanges} /> : <>
        {video ? <div ref={viewport} className="culling-video-viewport">
          <CullingVideo key={current.imgid} entry={current} suspended={targets.length > 0} />
        </div> : <div ref={viewport} style={{ flex: 1, overflow: "auto", minHeight: 0,
          cursor: remotePhoto ? "default" : detailed ? (panning ? "grabbing" : "grab") : "zoom-in" }}
          onClick={e => {
            if (remotePhoto) return;
            if (panClick.current || space.current) { panClick.current = false; return; }
            if (e.detail === 1) {
              const image = canvas.current?.getBoundingClientRect();
              const box = e.currentTarget.getBoundingClientRect();
              if (image && image.width && image.height) zoomAnchor.current = {
                ix: Math.max(0, Math.min(1, (e.clientX - image.left) / image.width)),
                iy: Math.max(0, Math.min(1, (e.clientY - image.top) / image.height)),
                sx: e.clientX - box.left, sy: e.clientY - box.top,
              };
              setZoom(zoomRef.current === null ? 1 : null);
            }
          }}
          onDoubleClick={() => { if (!panClick.current && !space.current) onEdit(current); }}
          onPointerDown={e => {
            panClick.current = false;
            // a drag pans the zoomed photo; a press that hardly moves stays a click, which zooms
            if (!detailed || e.button !== 0) return;
            const el = e.currentTarget; el.setPointerCapture(e.pointerId);
            const x = e.clientX, y = e.clientY, left = el.scrollLeft, top = el.scrollTop;
            const move = (event: PointerEvent) => {
              if (!panClick.current) {
                if (!space.current && Math.hypot(event.clientX - x, event.clientY - y) < PAN_SLOP) return;
                panClick.current = true; setPanning(true);
              }
              el.scrollLeft = left + x - event.clientX; el.scrollTop = top + y - event.clientY;
            };
            const end = () => { setPanning(false); el.removeEventListener("pointermove", move); el.removeEventListener("lostpointercapture", end); };
            el.addEventListener("pointermove", move); el.addEventListener("lostpointercapture", end);
          }}>
          <div style={{ minWidth: "100%", minHeight: "100%", width: "max-content", height: "max-content", display: "grid", placeItems: "center" }}>
            <div style={{ position: "relative", display: "grid", width: "max-content", height: "max-content" }}>
              <canvas ref={canvas} style={{ maxWidth: "none", flexShrink: 0 }} />
              {reviewing && current === head && <CullOverlay decision={decision} show={outline} />}
            </div>
          </div>
        </div>}
        <div className="culling-bottom-bar">
          {!remotePhoto && <div className="culling-rating-controls">
            <span className="tool-group" role="group" aria-label={t("library.culling.rating")}>
              <button className={`tool${current.rejected ? " on" : ""}`} aria-label={t("library.culling.reject")} aria-pressed={current.rejected}
                title={t("library.culling.rejectShortcut")} onClick={() => mark({ rejected: !current.rejected })}><BanIcon /></button>
              {[1, 2, 3, 4, 5].map(n => <button key={n} className="tool"
                aria-label={t("library.culling.stars", { count: n })} aria-pressed={!current.rejected && current.rating >= n}
                title={t("library.culling.starsClear", { count: n })}
                onClick={() => {
                  const fields = starMeta(current, n);
                  mark(fields);
                  if (reviewing && decision?.status === "reject" && fields.rating > 0) decideCull(decision, "keep");
                }}>
                <StarIcon filled={!current.rejected && current.rating >= n} />
              </button>)}
            </span>
            <span className="tool-group" role="group" aria-label={t("library.culling.labels")}>
              {LABEL_COLORS.map((color, n) => {
                const name = t(["library.culling.red", "library.culling.yellow", "library.culling.green", "library.culling.blue", "library.culling.purple"][n]);
                return <button key={color} className={`swatch${current.labels & (1 << n) ? " on" : ""}`}
                  style={{ background: color }} aria-label={t("library.culling.colorLabel", { color: name })} aria-pressed={!!(current.labels & (1 << n))}
                  title={t(n < 4 ? "library.culling.colorLabelShortcut" : "library.culling.colorLabel", { color: name, key: n + 6 })}
                  onClick={() => mark({ labels: current.labels ^ (1 << n) })} />;
              })}
            </span>
            {video && <button className="tool" aria-label={t("library.filters.picked")} title={t("library.filters.picked")}
              aria-pressed={isPicked(current)} onClick={() => togglePick()}><Flag size={16} aria-hidden="true" /></button>}
          </div>}
          {!video && !remotePhoto && zoomBar}
          <div className="culling-bar-end">
            {/* what comes and goes stands before the buttons, which keep their place at the end */}
            <span className="culling-status" role="status">{lbNote || (busy ? t("library.culling.loading") : "")}</span>
            {reviewing && <CullDecide image={head} onChanges={onCullChanges} />}
            {nextSet}
          </div>
        </div></>}
        {error && <div role="alert">{error}<button onClick={() => setRetry(n => n + 1)}>{t("library.culling.retry")}</button></div>}
      </div>
      {reviewing && inspectorOpen && <CullSide image={subject ?? current} outline={outline} onOutline={setOutline} onClose={() => setInspectorOpen(false)} />}
      </div>
    </div>}
    {!!targets.length && <div className="modal-backdrop" data-grid-keywords-dialog role="dialog"
      aria-modal="true" aria-label={t("library.culling.gridKeywords")}>
      <div className="modal">
        <div className="modal-head">
          <h2>{t("library.culling.keywordPhotos", { n: targets.length })}</h2>
          <button type="button" className="tool" disabled={writing} aria-label={t("library.culling.close")}
            title={t("library.culling.close")} onClick={() => { ++keywordGeneration.current; setTargets([]); }}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="modal-body">
          <fieldset className="keyword-dialog-fields" disabled={writing}>
            {lists.length === targets.length && <KeywordingPanel keywords={shared} known={known}
              suggest={{
                photos: targets.map((i, n) => ({
                  id: i.imgid, path: i.path, version: i.version ?? 0, datetime: i.exif.datetime, keywords: lists[n],
                  analyzable: !isVideo(i) && !isRemote(i) && !i.indexOnly,
                })),
                all: allImages,
                onAccept: (name, ids) => { if (!writing) void change([name], [], ids); },
              }}
              onAdd={names => { if (!writing) void change(names, []); }}
              onRemove={name => { if (!writing) void change([], [name]); }} />}
          </fieldset>
          {error && <p role="alert">{error}</p>}
        </div>
      </div>
    </div>}
  </>;
}
