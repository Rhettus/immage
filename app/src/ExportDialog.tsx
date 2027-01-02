// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Lightroom's Export dialog, reduced to what the engine does: presets on
// the left, Lightroom's sections in the middle, a preview of the result on
// the right. settings are remembered
import { useEffect, useMemo, useRef, useState } from "react";
import { formatNumber, t } from "./i18n";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type { ImageEntry } from "./library";
import { settings } from "./settings";
import { loadAccel, loadFocusMode } from "./Preferences";
import { Chevron, Collapse } from "./Collapse";
import { Aperture, Archive, BookOpen, Briefcase, Camera, CloudUpload, FileDown, Frame, Globe, Heart, Image, Mail,
         MessageCircle, Monitor, Mountain, Palette, Proportions, Plus, Printer, Save, Share, Smartphone, Star, Tag, Trash, Users,
         type LucideIcon } from "lucide-react";
import { ColorPick, FrameEditor } from "./ExportFrame";
import { ExportFilenamePattern } from "./ExportFilenamePattern";
import { NumberField } from "./NumberField";
import { SegmentedControl } from "./SegmentedControl";
import { useDialogFocus } from "./useDialogFocus";
import { SLOP } from "./photoDrag";
import { KeywordChips, KeywordInput, parseKeyword } from "./Keywording";
import { customStem, DATE_FORMATS, expand, fileTokenNames, folderPath, TOKENS, EMPTY_META, type Meta } from "./exportTokens";
import { runExport } from "./background";
import { unwant, usePlane, want } from "./aidenoiseQueue";
import { outputErrorText, exportSummary } from "./exportResult";
import {
  BUILTINS, DEFAULTS, PERSONAL_KEYS, availableFormats, bitDepths, depthOf, restChoice, type ConflictChoice, withSupport, exportOptionsFor, colorOptionsFor,
  canHdr, colorSpaces, hdrMode, isHdr, withHdrMode, clampPeak, PQ_PEAK_MIN, PQ_PEAK_MAX, type ColorSpace, type HdrMode, frameFor, hasQuality, readShared, sharedFile, loadPresets, presetsFailure, loadSettings,
  movePreset, newId, presetEdited, presetOf, savePresets, saveSettings, type BitDepth, type ExportPreset, type Settings,
} from "./exportSettings";
import { commands, type Album, type ExportReply, type TaggedOriginal, type Value } from "./commands";
import { useExportFormats } from "./useExportFormats";

export const FILE_MANAGER = navigator.userAgent.includes("Windows") ? "Explorer"
  : navigator.userAgent.includes("Mac") ? "Finder" : t("dialogs.export.fileManager");


// Lightroom's Super Resolution, as darktable's upscale model on a GPU
// provider; on the CPU the model needs more memory than a computer has
// (main.c), so it is offered only where Preferences finds a GPU
const UPSCALE_MODEL = "upscale-realplksr";

// the preview is the export made smaller, at most this long
const PREVIEW_EDGE = 1400;
// how many previews the dialog keeps to show again
const PREVIEWS_KEPT = 8;

// what to do with a file that is already there, as Lightroom asks it
type Choice = ConflictChoice;
type Ask = { name: string; dir: string; inBatch: boolean; left: number; all: boolean };


// which sections are open, remembered
type SectionId = "destination" | "name" | "format" | "frame" | "keywords" | "metadata";
const OPEN_DEFAULT: Record<SectionId, boolean> = {
  destination: true, name: false, format: true, frame: true, keywords: false, metadata: false,
};

const loadOpen = (): Record<SectionId, boolean> => {
  try {
    const raw = JSON.parse(settings.get("immage.export.open") ?? "{}");
    // Metadata was Privacy before 0.37.0
    if ("privacy" in raw && !("metadata" in raw)) raw.metadata = raw.privacy;
    return Object.fromEntries((Object.keys(OPEN_DEFAULT) as SectionId[])
      .map((k) => [k, typeof raw[k] === "boolean" ? raw[k] : OPEN_DEFAULT[k]])) as Record<SectionId, boolean>;
  } catch { return OPEN_DEFAULT; }
};

// the Metadata section's switches: the label, the setting, and whether
// the setting is the opposite of the box (removeLocation)
type MetadataKey = "includeCamera" | "includeSerials" | "removeLocation" | "includeDescription" | "includeKeywords"
  | "includeHistory";
const METADATA: [string, MetadataKey, boolean][] = [
  ["cameraLens", "includeCamera", false], ["serialsOwner", "includeSerials", false], ["location", "removeLocation", true],
  ["description", "includeDescription", false], ["keywords", "includeKeywords", false], ["history", "includeHistory", false],
];
const METADATA_SHORT: Record<MetadataKey, string> = {
  includeCamera: t("dialogs.export.metadata.camera"), includeSerials: t("dialogs.export.metadata.serials"), removeLocation: t("dialogs.export.metadata.location"),
  includeDescription: t("dialogs.export.metadata.titleCaption"), includeKeywords: t("dialogs.export.metadata.keywords"), includeHistory: t("dialogs.export.metadata.editHistory"),
};
const metadataSummary = (s: Settings) => {
  const out = METADATA.filter(([, k, flip]) => k !== "includeHistory" && (flip ? s[k] : !s[k]))
    .map(([, k]) => METADATA_SHORT[k]);
  return t("dialogs.export.metadataSummary", { omitted: out.length ? t("dialogs.export.leftOut", { items: out.join(", ") }) : t("dialogs.export.allIncluded"), history: s.includeHistory ? t("dialogs.export.withHistory") : "" });
};

// a Lightroom section: its title, and when shut, what it is set to
function Section({ id, title, summary, open, onToggle, children }: {
  id: SectionId; title: string; summary?: string; open: boolean; onToggle: (alt: boolean) => void; children: React.ReactNode;
}) {
  return (
    <section data-export-section={id} className={`export-section${open ? " open" : ""}`}>
      <button className="export-section-head" onClick={(e) => onToggle(e.altKey)}>
        <Chevron open={open} />
        <span className="title">{title}</span>
        {!open && summary && <span className="summary-text">{summary}</span>}
      </button>
      <Collapse open={open}><div className="export-section-body">{children}</div></Collapse>
    </section>
  );
}

const ext = (format: Settings["format"]) => format === "jpeg" ? "jpg" : format === "tiff" ? "tif" : format === "heif" ? "heic" : format;

const GROUPS_KEY = "immage.exportPresetGroups";

// the icons a preset can be given, by the name it keeps
const PRESET_ICONS: Record<string, LucideIcon> = {
  image: Image, globe: Globe, frame: Frame, cloud: CloudUpload, camera: Camera, aperture: Aperture,
  printer: Printer, mail: Mail, chat: MessageCircle, phone: Smartphone, monitor: Monitor, star: Star,
  heart: Heart, people: Users, work: Briefcase, landscape: Mountain, archive: Archive, book: BookOpen,
  palette: Palette, tag: Tag, ratio: Proportions,
};

// a preset's icon: the one chosen for it, else one from what it does: to
// Immich, on a fixed canvas, framed, resized, or as is
function presetIcon(p: ExportPreset): LucideIcon {
  if (p.icon && PRESET_ICONS[p.icon]) return PRESET_ICONS[p.icon];
  const st = p.settings;
  if (st.target === "immich") return CloudUpload;
  if (st.canvas) return Proportions;
  if (st.borders?.length || st.texts?.length) return Frame;
  if (st.resize) return Globe;
  return Image;
}

// built-in presets keep their English name in settings and shared files; only the list shows it translated
const presetName = (p: { id: string; name: string; builtin?: boolean }) =>
  p.builtin ? t(`dialogs.export.builtin.${p.id.slice("builtin:".length)}`) : p.name;

export function ExportDialog({ current, selected, shown, canUpscale, unsavedRemoval, onClose, onKeywordsChanged }: {
  current: ImageEntry | null;
  selected: ImageEntry[];                 // the filmstrip's selection, in its order
  shown: ImageEntry[]; canUpscale: boolean; onClose: () => void;
  // a generative removal shown on the open photo but not saved, which no
  // export can include; saving is null while it cannot start
  unsavedRemoval?: { imgid: number; name: string; update: boolean; onSave: (() => void) | null } | null;
  onKeywordsChanged?: (tagged: TaggedOriginal[]) => void; // the export added keywords to these originals
}) {
  // with several photos selected the dialog starts on them, as Lightroom's
  const [saved, setS] = useState<Settings>(() => {
    const l = loadSettings();
    return selected.length > 1 ? { ...l, scope: "selected" } : l.scope === "selected" ? { ...l, scope: "current" } : l;
  });
  // what this engine can write: until it answers every format is offered. A
  // saved format it cannot write shows as JPEG, and the saved settings keep
  // it until the user changes something
  const support = useExportFormats();
  // an upscale this engine cannot run is not one: it would hide HDR
  const s = useMemo(() => withSupport(canUpscale ? saved : { ...saved, upscale: 0 as const }, support),
                    [saved, support, canUpscale]);
  // the export runs in the background once the dialog has asked what it
  // needs (exports.ts); until then, it is preparing
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // the question about one existing file, answered by its buttons
  const [ask, setAsk] = useState<Ask | null>(null);
  const answer = useRef<((c: Choice, all: boolean) => void) | null>(null);
  const askAbout = (q: Omit<Ask, "all">) => new Promise<[Choice, boolean]>((resolve) => {
    setAsk({ ...q, all: false });
    answer.current = (c, all) => { answer.current = null; setAsk(null); resolve([c, all]); };
  });
  const update = (patch: Partial<Settings>) =>
    setS((old) => { const n = { ...old, ...patch }; saveSettings(n); return n; });
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => update({ [k]: v });

  const [openSections, setOpenSections] = useState(() => {
    const o = loadOpen();
    if (!loadFocusMode()) return o;
    // one section at a time: the first that was open
    const first = (Object.keys(o) as SectionId[]).find((k) => o[k]);
    return Object.fromEntries(Object.keys(o).map((k) => [k, k === first])) as Record<SectionId, boolean>;
  });
  // focus mode and ⌥ as for the editing panels (App.tsx): opening one
  // section closes the others
  const focusMode = useState(loadFocusMode)[0];
  const toggle = (id: SectionId, alt = false) => setOpenSections((o) => {
    const solo = focusMode ? !alt && !o[id] : alt;
    const n = solo
      ? Object.fromEntries(Object.keys(o).map((k) => [k, k === id && !o[id]])) as Record<SectionId, boolean>
      : { ...o, [id]: !o[id] };
    try { settings.set("immage.export.open", JSON.stringify(n)); } catch { /* not kept */ }
    return n;
  });

  // ---------------------------------------------------------- presets
  const [presets, setPresets] = useState<ExportPreset[]>([]);
  const [presetId, setPresetId] = useState<string | null>(() => settings.get("immage.export.preset"));
  const [naming, setNaming] = useState<{ id: string | null; name: string } | null>(null);
  // the preset whose icon is being chosen; a click elsewhere closes it
  const [iconFor, setIconFor] = useState<string | null>(null);
  useEffect(() => {
    if (!iconFor) return;
    const away = (e: PointerEvent) => {
      if (!(e.target as Element).closest?.(".icon-picker, .icon-pick")) setIconFor(null);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setIconFor(null); } };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc, true);
    return () => { window.removeEventListener("pointerdown", away); window.removeEventListener("keydown", esc, true); };
  }, [iconFor]);
  const setIcon = (id: string, icon: string | null) => {
    storePresets(presets.map((p) => p.id !== id ? p : icon ? { ...p, icon } : (({ icon: _, ...rest }) => rest)(p)));
    setIconFor(null);
  };
  // the preset groups folded shut, kept between uses
  const [closedGroups, setClosedGroups] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(settings.get(GROUPS_KEY) ?? "[]")); } catch { return new Set(); }
  });
  const toggleGroup = (id: string) => setClosedGroups((old) => {
    const next = new Set(old);
    if (!next.delete(id)) next.add(id);
    try { settings.set(GROUPS_KEY, JSON.stringify([...next])); } catch { /* not kept */ }
    return next;
  });
  useEffect(() => { loadPresets().then(setPresets, () => setError(t("dialogs.presets.notLoaded", { error: presetsFailure() }))); }, []);
  const choosePreset = (id: string | null) => {
    setPresetId(id);
    try { id ? settings.set("immage.export.preset", id) : settings.remove("immage.export.preset"); }
    catch { /* not kept */ }
  };
  const presetsRef = useRef<ExportPreset[]>(presets);
  presetsRef.current = presets;
  // false, and nothing kept, while export-presets.json has not loaded
  const storePresets = (list: ExportPreset[]) => {
    const failure = presetsFailure();
    if (failure !== null) { setError(t("dialogs.presets.notLoaded", { error: failure })); return false; }
    presetsRef.current = list;
    setPresets(list);
    void savePresets(list).catch((e) => setError(String(e)));
    return true;
  };

  // ---- reordering My Presets: drag a row (pointer events: HTML drag and drop
  // is taken by the window's file drop), or Alt+Up/Down on a focused row
  const [drag, setDrag] = useState<{ id: string; y: number; slot: number } | null>(null);
  const [announce, setAnnounce] = useState("");
  const [focusId, setFocusId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const grabbed = useRef(0);          // pointer offset inside the lifted row
  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);
  useEffect(() => {
    if (!focusId) return;
    scrollRef.current?.querySelector<HTMLElement>(`[data-preset-id="${CSS.escape(focusId)}"] button`)?.focus();
    setFocusId(null);
  }, [focusId, presets]);
  const reorder = (id: string, index: number) => {
    const list = presetsRef.current;
    const next = movePreset(list, id, index);
    if (next === list || !storePresets(next)) return false;
    const at = next.findIndex((p) => p.id === id);
    setAnnounce(t("dialogs.export.presetMoved", {
      name: next[at].name, position: formatNumber(at + 1), count: formatNumber(next.length),
    }));
    return true;
  };
  // the slot (final position) for the pointer's height: the rows other than
  // the dragged one whose middle is above it. Outside the list, the nearest.
  const slotAt = (y: number, id: string) => {
    let slot = 0;
    for (const r of scrollRef.current?.querySelectorAll<HTMLElement>("li[data-preset-id]") ?? []) {
      if (r.dataset.presetId === id) continue;
      const b = r.getBoundingClientRect();
      if (y > b.top + b.height / 2) slot++;
    }
    return slot;
  };
  const pressPreset = (e: React.PointerEvent<HTMLLIElement>, p: ExportPreset) => {
    if (e.button !== 0 || e.pointerType === "touch" || p.builtin || busy || naming || iconFor
        || presetsRef.current.length < 2 || (e.target as Element).closest(".icon-picker")) return;
    stopDrag.current?.();
    const row = e.currentTarget, pointerId = e.pointerId;
    const x0 = e.clientX, y0 = e.clientY;
    let lastY = y0, lifted = false, timer: number | null = null;
    const from = presetsRef.current.findIndex((q) => q.id === p.id);
    let slot = from;
    const autoscroll = () => {
      const box = scrollRef.current;
      if (!box) return;
      const r = box.getBoundingClientRect(), zone = 40;
      const edge = lastY < r.top + zone ? -Math.min(24, (r.top + zone - lastY) / 2)
        : lastY > r.bottom - zone ? Math.min(24, (lastY - (r.bottom - zone)) / 2) : 0;
      if (!edge) return;
      box.scrollTop += edge;
      slot = slotAt(lastY, p.id);
      setDrag({ id: p.id, y: lastY, slot });
    };
    // the click that follows a drag must not apply, rename or open anything.
    // it comes with the release, which after Escape is still ahead (`held`);
    // the guard goes a moment after it even if no click came (released outside
    // the window), so a later click is never lost
    const swallow = (held: boolean) => {
      const eat = (ev: Event) => { ev.stopImmediatePropagation(); ev.preventDefault(); };
      window.addEventListener("click", eat, true);
      window.addEventListener("dblclick", eat, true);
      const ends = ["pointerup", "pointercancel", "pointerdown"];
      const released = () => {
        for (const n of ends) window.removeEventListener(n, released, true);
        window.setTimeout(() => {
          window.removeEventListener("click", eat, true);
          window.removeEventListener("dblclick", eat, true);
        }, 60);
      };
      if (held) for (const n of ends) window.addEventListener(n, released, true);
      else released();
    };
    const finish = (drop: boolean, held = false) => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("lostpointercapture", cancel, true);
      window.removeEventListener("keydown", key, true);
      if (timer !== null) clearInterval(timer);
      timer = null;
      stopDrag.current = null;
      try { row.releasePointerCapture(pointerId); } catch { /* not held */ }
      if (lifted) {
        swallow(held);
        setDrag(null);
        if (drop) reorder(p.id, slot);
      }
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      lastY = ev.clientY;
      if (!lifted) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) <= SLOP) return;
        lifted = true;
        try { row.setPointerCapture(pointerId); } catch { /* the press is already over */ }
        grabbed.current = y0 - row.getBoundingClientRect().top;
        timer = window.setInterval(autoscroll, 30);
      }
      ev.preventDefault();
      slot = slotAt(ev.clientY, p.id);
      setDrag({ id: p.id, y: ev.clientY, slot });
    };
    const up = (ev: PointerEvent) => { if (ev.pointerId === pointerId) finish(true); };
    const cancel = (ev: Event) => { if ((ev as PointerEvent).pointerId === pointerId) finish(false); };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      // before the dialog's own Escape handler (bubble phase on window) sees it
      ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation();
      finish(false, true);
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("lostpointercapture", cancel, true);
    window.addEventListener("keydown", key, true);
    stopDrag.current = () => finish(false);
  };
  const applyPreset = (p: ExportPreset) => {
    // a user preset holds every setting there was when it was saved; one
    // added since takes its default rather than what the dialog has now
    setS((old) => {
      const base = p.builtin ? {} : presetOf(DEFAULTS);
      for (const k of PERSONAL_KEYS) delete base[k];
      const n = { ...old, ...base, ...structuredClone(p.settings) };
      // Older local presets have a directory but no source-folder flag.
      // A shared preset without either keeps the destination already chosen.
      n.sourceFolder = p.settings.sourceFolder ?? (p.settings.dir === undefined && old.sourceFolder);
      saveSettings(n);
      return n;
    });
    choosePreset(p.id);
  };
  const chosen = [...BUILTINS, ...presets].find((p) => p.id === presetId) ?? null;
  // sharing: the chosen preset to a file, or a file's presets into My Presets
  const exportPreset = async () => {
    if (!chosen) return;
    await commands.exportPresetsExport(sharedFile(chosen), chosen.name.replace(/[/\\:*?"<>|]+/g, "_"),
                                       "Immage export preset").catch((e) => setError(String(e)));
  };
  const importPresets = async () => {
    try {
      const file = await commands.exportPresetsImport("Immage export preset");
      if (file === null) return;
      const added = readShared(file,
                               [...BUILTINS, ...presets].map((p) => p.name));
      if (!added.length) throw new Error(t("dialogs.export.noPresetsInFile"));
      if (!storePresets([...presets, ...added])) return;
      applyPreset(added[0]);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const edited = chosen ? presetEdited(chosen, s) : false;
  const finishNaming = () => {
    const name = naming?.name.trim();
    if (naming && name) {
      if (naming.id) storePresets(presets.map((p) => p.id === naming.id ? { ...p, name } : p));
      else {
        const p: ExportPreset = { id: newId(), name, settings: presetOf(s) };
        if (storePresets([...presets, p])) choosePreset(p.id);
      }
    }
    setNaming(null);
  };

  const items = s.scope === "shown" ? shown
    : s.scope === "selected" && selected.length > 1 ? selected
    : current ? [current] : [];
  const upscale = canUpscale ? s.upscale : 0;
  // what preparing is doing: downloading the upscale model
  const [note, setNote] = useState<string | null>(null);
  const busy = preparing;
  const toImmich = s.target === "immich";
  // a canvas is fitted by its longer side: the framed photo has its shape
  const canvas = s.canvas && !upscale;
  const longEdge = canvas ? Math.max(s.canvasW, s.canvasH) : s.resize && !upscale ? s.longEdge : null;

  // Immich: its albums, and the permissions the key lacks for an export,
  // read when Immich is chosen
  const [albums, setAlbums] = useState<Album[] | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [immichError, setImmichError] = useState<string | null>(null);
  const [newAlbum, setNewAlbum] = useState<string | null>(null);
  useEffect(() => {
    if (!toImmich) return;
    setImmichError(null);
    commands.immichAlbums().then(setAlbums).catch((e) => setImmichError(String(e)));
    commands.immichExportCheck().then(setMissing).catch(() => setMissing([]));
  }, [toImmich]);
  const createAlbum = async () => {
    const name = newAlbum?.trim();
    if (!name) return;
    try {
      const a = await commands.immichCreateAlbum(name);
      setAlbums((old) => [...(old ?? []), a].sort((x, y) => x.name.localeCompare(y.name)));
      set("album", a.id);
      setNewAlbum(null);
    } catch (e) {
      setImmichError(String(e));
    }
  };

  // every keyword ever used, for the Keywords section's suggestions
  const [knownKeywords, setKnownKeywords] = useState<string[]>([]);
  useEffect(() => { commands.keywords().then(setKnownKeywords).catch(() => {}); }, []);
  const addKeywords = (names: string[]) => {
    const fresh = names.map(parseKeyword).filter((k) => k && !s.keywords.includes(k));
    if (fresh.length) set("keywords", [...s.keywords, ...new Set(fresh)]);
  };

  // Escape closes, unless the export is being prepared; over the question
  // about an existing file it cancels
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (answer.current) answer.current("cancel", false);
      else if (naming) setNaming(null);
      else if (!busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, naming, onClose]);

  const tokenNames = fileTokenNames();

  // the file name the export gives the photo numbered `seq` of `total`,
  // without its extension
  const stemFor = (i: ImageEntry, meta: Meta, seq: number, total: number) =>
    s.naming === "original" ? i.filename.replace(/\.[^.]+$/, "")
      : s.naming === "custom" ? customStem(s.customName, seq)
      : expand(s.template, i, meta, seq, total, s.dateFormat);
  // the folder under the chosen one the export puts that photo in
  const subdirFor = (i: ImageEntry, meta: Meta, seq: number, total: number) =>
    folderPath(s.subfolder, i, meta, seq, total, s.dateFormat);

  // ---------------------------------------------------------- preview
  // the first photo the export covers, exported small with the same frame
  const shownImage = items[0] ?? current;
  const [previewMeta, setPreviewMeta] = useState<{ imgid: number; meta: Meta } | null>(null);
  useEffect(() => {
    if (!shownImage) return;
    const imgid = shownImage.imgid;
    commands.meta(imgid)
      .then((r) => setPreviewMeta({ imgid, meta: r.image.metadata }))
      .catch(() => setPreviewMeta({ imgid, meta: EMPTY_META }));
  }, [shownImage?.imgid]);
  // the first photo's folder from a subfolder pattern with tokens, shown under it
  const exampleFolder = s.useSubfolder && shownImage && /\{/.test(s.subfolder)
    ? subdirFor(shownImage, previewMeta?.meta ?? EMPTY_META, 1, items.length || 1) : "";
  // AI Denoise on but not prepared: the preview would leave it out, so the
  // photo is prepared in the background (the export then reuses it,
  // aidenoise_for_export) and the preview drawn again once it is ready
  const [denoiseWanted, setDenoiseWanted] = useState<number | null>(null);
  useEffect(() => {
    if (!shownImage) return;
    const { imgid, path } = shownImage;
    let live = true;
    commands.aidenoiseStatus([imgid], false).then((r) => {
      const p = r.photos[0];
      if (!live || !p?.enabled || p.state !== "missing") return;
      setDenoiseWanted(imgid);
      void want("export", imgid, path, !p.rgb);
    }).catch(() => { /* the preview stays as it is */ });
    return () => { live = false; unwant("export"); };
  }, [shownImage?.imgid]);
  const plane = usePlane(denoiseWanted);
  const denoiseShown = denoiseWanted !== null && denoiseWanted === shownImage?.imgid;
  const denoisePending = denoiseShown && (plane.kind === "unknown" || plane.kind === "waiting" || plane.kind === "preparing");
  const previewFrame = shownImage && previewMeta?.imgid === shownImage.imgid
    ? frameFor(s, shownImage, previewMeta.meta) : undefined;
  const previewKey = shownImage && previewFrame !== undefined
    ? JSON.stringify({ imgid: shownImage.imgid, frame: previewFrame, longEdge, denoised: denoiseShown && plane.kind === "ready" })
    : null;
  const [preview, setPreview] = useState<{ url: string; key: string } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewSeq = useRef(0);
  // the previews rendered while the dialog is open, by key, oldest first:
  // the photo can't change under the dialog, so going back to a frame seen
  // before shows it without the engine
  const previewCache = useRef(new Map<string, string>());
  useEffect(() => {
    if (!previewKey || busy || !shownImage) return;
    const seq = ++previewSeq.current;
    const cached = previewCache.current.get(previewKey);
    if (cached) {
      // the newest again, kept longest
      previewCache.current.delete(previewKey);
      previewCache.current.set(previewKey, cached);
      setPreview({ url: cached, key: previewKey });
      setPreviewError(null);
      return;
    }
    const t = window.setTimeout(async () => {
      try {
        const bytes = await commands.exportPreview(
          { imgid: shownImage.imgid, stem: "preview", frame: previewFrame as Value },
          { dir: "", format: "jpeg", colorSpace: "srgb", conflict: "overwrite", longEdge },
          PREVIEW_EDGE);
        if (seq !== previewSeq.current) return;
        const url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
        const cache = previewCache.current;
        cache.set(previewKey, url);
        if (cache.size > PREVIEWS_KEPT) {
          const [oldest, gone] = cache.entries().next().value!;
          cache.delete(oldest);
          URL.revokeObjectURL(gone);
        }
        setPreview({ url, key: previewKey });
        setPreviewError(null);
      } catch (e) {
        if (seq === previewSeq.current) setPreviewError(outputErrorText(e));
      }
    }, 400);
    return () => window.clearTimeout(t);
  }, [previewKey, busy]);
  useEffect(() => () => {
    for (const url of previewCache.current.values()) URL.revokeObjectURL(url);
    previewCache.current.clear();
  }, []);

  const folderMode = s.sourceFolder
    ? (s.useSubfolder ? "sourceSubfolder" : "source")
    : (s.useSubfolder ? "customSubfolder" : "custom");
  const folderModes = {
    source: t("dialogs.export.sourceFolder"),
    sourceSubfolder: t("dialogs.export.sourceSubfolder"),
    custom: t("dialogs.export.customFolder"),
    customSubfolder: t("dialogs.export.customSubfolder"),
  };
  const destinationDir = s.sourceFolder ? "" : s.dir;
  const pickDir = async (useSubfolder: boolean) => {
    try {
      const dir = await open({ directory: true, defaultPath: s.dir || undefined });
      if (typeof dir === "string") update({ dir, sourceFolder: false, useSubfolder });
    } catch (e) {
      setError(String(e));
    }
  };
  const chooseFolderMode = (mode: string) => {
    const sourceFolder = mode === "source" || mode === "sourceSubfolder";
    const useSubfolder = mode === "sourceSubfolder" || mode === "customSubfolder";
    update({ sourceFolder, useSubfolder });
  };

  const run = async () => {
    setError(null);
    setPreparing(true);
    try {
      // the upscale model, downloaded on first use
      if (upscale) {
        const stop = await listen<{ stage: string; mb?: number }>("ai-model", (e) => {
          const p = e.payload;
          setNote(p.stage === "downloading" ? `downloading the upscale model (${p.mb ?? "?"} MB), first use only…`
                : p.stage === "installing" ? "installing the upscale model…" : null);
        });
        try { await commands.aiModelEnsure(UPSCALE_MODEL); } finally { stop(); }
        setNote(null);
      }
      // each image's metadata, when its name, its folder or its frame's text needs it
      const needMeta = s.naming === "template" || s.texts.length > 0
        || (!toImmich && s.useSubfolder && /\{(title|caption|creator|copyright)\b/.test(s.subfolder));
      const metas = await Promise.all(items.map(async (i) => !needMeta ? EMPTY_META
        : commands.meta(i.imgid).then((r) => r.image.metadata)));
      const stems = items.map((i, k) => stemFor(i, metas[k], k + 1, items.length));
      // each photo's folder under the chosen one, from the subfolder pattern
      const subdirs = items.map((i, k) => !toImmich && s.useSubfolder ? subdirFor(i, metas[k], k + 1, items.length) || null : null);
      const destinations = items.map((i, k) => ({
        imgid: i.imgid, stem: stems[k], subdir: subdirs[k],
        source_path: !toImmich && s.sourceFolder ? i.path : null,
      }));
      // files already there, or named twice in this export: what to do
      // with each, asked one at a time unless applied to all the rest
      const conflicts: (Choice | null)[] = items.map(() => null);
      if (!toImmich && s.conflict === "ask") {
        const files = await commands.exportExisting(destinations, destinationDir, null, s.format);
        // a short list means the destination did not answer; stop before anything is written
        if (files.length !== items.length) {
          setError(s.sourceFolder ? t("dialogs.export.sourceNotAnswering")
            : t("dialogs.export.destinationNotAnswering", { dir: s.dir }));
          setPreparing(false);
          setNote(null);
          return;
        }
        // macOS and Windows file names ignore case
        const seen = new Set<string>();
        const twice = files.map((f) => {
          const key = f.path.toLowerCase(), had = seen.has(key);
          seen.add(key);
          return had;
        });
        const clash = files.map((f, k) => f.exists || twice[k]);
        let all: Choice | null = null;
        for (let k = 0; k < items.length; k++) {
          if (!clash[k]) continue;
          if (!all) {
            const path = files[k].path, cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
            const [c, toAll] = await askAbout({
              name: path.slice(cut + 1), dir: path.slice(0, cut), inBatch: !files[k].exists,
              left: clash.slice(k).filter(Boolean).length,
            });
            if (c === "cancel") { setPreparing(false); return; }
            if (toAll) all = c;
            conflicts[k] = c;
          } else {
            conflicts[k] = restChoice(all, files[k].exists, twice[k]);
          }
        }
      }
      const album = albums?.find((a) => a.id === s.album)?.name ?? t("dialogs.export.immichAlbum");
      const total = items.length;
      const reveal = s.reveal && !toImmich, keywordsChanged = s.keywordsOnOriginal && s.keywords.length > 0;
      const summarize = (r: ExportReply) => ({
        text: exportSummary(r, total, album), ok: !r.failed.length && !r.skipped.length,
        // unless the folder opens by itself
        action: !reveal && r.written.length
          ? { label: t("library.menu.showIn", { manager: FILE_MANAGER }), run: () => void revealItemInDir(r.written).catch(() => {}) }
          : undefined,
      });
      const what = upscale ? t("dialogs.export.job.upscaling", { scale: upscale })
        : t(toImmich ? "dialogs.export.job.uploading" : "dialogs.export.job.exporting");
      void runExport(what, total, (job) => commands.exportImages(job,
        items.map((i, k) => ({ ...destinations[k], created: i.exif.datetime || null,
                                      conflict: conflicts[k] ?? (s.conflict === "ask" ? "unique" : null),
                                      frame: frameFor(s, i, metas[k]) as Value })),
        {
          dir: destinationDir,
          subfolder: null,
          format: s.format,
          ...exportOptionsFor(s, support),
          ...colorOptionsFor(s, support),
          longEdge,
          upscale: upscale || null,
          aiProvider: upscale ? loadAccel().provider : null,
          aiDevice: upscale ? loadAccel().device : null,
          conflict: s.conflict === "ask" ? "unique" : s.conflict,
          immichAlbum: toImmich ? s.album : null,
          location: !s.removeLocation,
          camera: s.includeCamera,
          serials: s.includeSerials,
          description: s.includeDescription,
          tags: s.includeKeywords,
          history: s.includeHistory,
          keywords: s.keywords,
          keywordsOnOriginal: s.keywordsOnOriginal,
        }), summarize).then((r) => {
        if (!r) return;
        if (keywordsChanged) onKeywordsChanged?.(r.tagged ?? []);
        if (reveal && r.written.length) void revealItemInDir(r.written).catch(() => {});
      });
      onClose();
    } catch (e) {
      setError(String(e));
      setPreparing(false);
      setNote(null);
    }
  };

  // what is still missing before Export can run, said beside the button
  const noPlace = toImmich ? (!s.album || (albums && !albums.some((a) => a.id === s.album)) ? t("dialogs.export.missing.album") : null)
    : !s.sourceFolder && !s.dir ? t("dialogs.export.missing.folder")
    : null;
  const missingName = (s.naming === "custom" && !s.customName.trim()) || (s.naming === "template" && !s.template.trim());
  const why = noPlace ?? (missingName ? t("dialogs.export.missing.name") : null);
  const canRun = !why && !(toImmich && !albums) && items.length > 0 && !busy;

  const conflictNames = { ask: t("dialogs.export.askMe"), unique: t("dialogs.export.addNumber"), overwrite: t("dialogs.export.replaceIt"), skip: t("dialogs.export.skipIt") };
  const formatNames = { jpeg: "JPEG", tiff: "TIFF", png: "PNG", webp: "WebP", jxl: "JPEG XL", avif: "AVIF", heif: "HEIF", exr: "OpenEXR", dng: "DNG" };
  const spaceNames: Record<ColorSpace, string> = { srgb: "sRGB", adobergb: "Adobe RGB (1998)", displayp3: "Display P3",
    prophoto: "ProPhoto RGB", pq_rec2020: "Rec. 2020", hlg_rec2020: "Rec. 2020", pq_p3: "Display P3", hlg_p3: "Display P3" };
  const hdr = isHdr(s.colorSpace);
  const hdrNames: Record<HdrMode, string> = { off: t("dialogs.export.hdrOff"), pq: "PQ", hlg: "HLG" };

  // the landing line: before the row now at the slot, or after the last row
  const others = drag ? presets.filter((q) => q.id !== drag.id) : [];
  const dropBefore = (p: ExportPreset) => !!drag && drag.slot < others.length && others[drag.slot] === p;
  const dropAfter = (p: ExportPreset) => !!drag && drag.slot >= others.length && others[others.length - 1] === p;
  const dragged = drag ? presets.find((q) => q.id === drag.id) ?? null : null;
  const presetRow = (p: ExportPreset) => {
    const Icon = presetIcon(p);
    return (
      <li key={p.id} className={`${p.id === presetId ? "on" : ""}${drag?.id === p.id ? " ghost" : ""}`}
          data-preset-id={p.builtin ? undefined : p.id}
          onPointerDown={p.builtin ? undefined : (e) => pressPreset(e, p)}
          onKeyDown={p.builtin ? undefined : (e) => {
            if (!e.altKey || (e.code !== "ArrowUp" && e.code !== "ArrowDown") || naming || (e.target as Element).closest(".icon-picker")) return;
            e.preventDefault();
            const at = presetsRef.current.findIndex((q) => q.id === p.id);
            if (reorder(p.id, at + (e.code === "ArrowUp" ? -1 : 1))) setFocusId(p.id);
          }}>
        {drag && !p.builtin && drag.id !== p.id && dropBefore(p) && <div className="preset-drop"><div className="order-drop" aria-hidden="true" /></div>}
        {drag && !p.builtin && drag.id !== p.id && dropAfter(p) && <div className="preset-drop end"><div className="order-drop" aria-hidden="true" /></div>}
        {naming?.id === p.id ? (
          <input className="field" autoFocus value={naming.name} onChange={(e) => setNaming({ ...naming, name: e.target.value })}
                 onBlur={finishNaming} onKeyDown={(e) => { if (e.key === "Enter") finishNaming(); }} />
        ) : (
          <button onClick={() => applyPreset(p)} onDoubleClick={() => !p.builtin && setNaming({ id: p.id, name: p.name })}
              title={p.builtin ? undefined : t("dialogs.export.doubleClickRename")}>
            {p.builtin ? <Icon className="icon" strokeWidth={1.7} /> : (
              // a preset of the user's: its icon is theirs to choose
              <span className={`icon-pick${iconFor === p.id ? " on" : ""}`} role="button" title={t("dialogs.export.chooseIconHint")}
                    onClick={(e) => { e.stopPropagation(); setIconFor(iconFor === p.id ? null : p.id); }}
                    onDoubleClick={(e) => e.stopPropagation()}>
                <Icon className="icon" strokeWidth={1.7} />
              </span>
            )}
            <span className="name">{presetName(p)}{p.id === presetId && edited && <span className="edited"> ({t("dialogs.export.edited")})</span>}</span>
          </button>
        )}
        {iconFor === p.id && (
          <div className="icon-picker">
            {Object.entries(PRESET_ICONS).map(([name, I]) => (
              <button key={name} className={`tool${p.icon === name ? " on" : ""}`} title={name}
                      onClick={() => setIcon(p.id, name)}><I className="icon" strokeWidth={1.7} /></button>
            ))}
            <button className={`auto${p.icon ? "" : " on"}`} onClick={() => setIcon(p.id, null)}
                    title={t("dialogs.export.automaticIconHint")}>{t("dialogs.export.automatic")}</button>
          </div>
        )}
      </li>
    );
  };
  const unsaved = !!chosen && !chosen.builtin && edited;
  const group = (id: "builtin" | "mine", title: string, body: React.ReactNode) => {
    const shut = closedGroups.has(id) && !(id === "mine" && naming?.id === null);
    return (
      <>
        <button className="group-head" onClick={() => toggleGroup(id)}>{title}<Chevron open={!shut} /></button>
        <Collapse open={!shut}>{body}</Collapse>
      </>
    );
  };

  const dialogRef = useDialogFocus(() => { if (!busy) onClose(); });
  const conflictRef = useDialogFocus(() => answer.current?.("cancel", false), !!ask);

  return (
    <div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div ref={dialogRef} className="modal export" role="dialog" aria-modal="true" aria-labelledby="export-dialog-title">
        <div className="modal-head">
          <h2 id="export-dialog-title">{t("dialogs.export.title")}</h2>
        </div>

        <div className="export-columns">
          <nav className="export-presets">
            <div className="preset-tools">
              <button className="tool" title={t("dialogs.export.newPresetHint")}
                      onClick={() => setNaming({ id: null, name: "" })}><Plus className="icon" strokeWidth={1.8} /></button>
              <button className={`tool${unsaved ? " dirty" : ""}`} disabled={!unsaved}
                      title={unsaved ? t("dialogs.export.saveChangesNamed", { name: chosen!.name }) : t("dialogs.export.saveChanges")}
                      onClick={() => storePresets(presets.map((p) => p.id === chosen!.id ? { ...p, settings: presetOf(s) } : p))}>
                <Save className="icon" strokeWidth={1.8} /></button>
              <button className="tool" title={t("dialogs.export.importPresetsHint")} onClick={() => void importPresets()}>
                <FileDown className="icon" strokeWidth={1.8} /></button>
              <button className="tool" disabled={!chosen}
                      title={chosen ? t("dialogs.export.sharePreset", { name: presetName(chosen) }) : t("dialogs.export.exportChosenPreset")}
                      onClick={() => void exportPreset()}><Share className="icon" strokeWidth={1.8} /></button>
              <button className="tool delete" disabled={!chosen || chosen.builtin}
                      title={chosen && !chosen.builtin ? t("dialogs.export.deletePresetNamed", { name: chosen.name }) : t("dialogs.export.deleteChosenPreset")}
                      onClick={() => { storePresets(presets.filter((p) => p.id !== presetId)); choosePreset(null); }}>
                <Trash className="icon" strokeWidth={1.8} /></button>
            </div>
            <div ref={scrollRef} className={`presets-scroll${drag ? " dragging" : ""}`}>
              <div className="sr-only" role="status" aria-live="polite">{announce}</div>
              {group("builtin", t("dialogs.export.builtinGroup"), <ul>{BUILTINS.map(presetRow)}</ul>)}
              {group("mine", t("dialogs.export.myPresetsGroup"), <ul>
                {presets.map(presetRow)}
                {naming && naming.id === null && (
                  <li className="on">
                    <input className="field" autoFocus placeholder={t("dialogs.export.presetName")} value={naming.name}
                           onChange={(e) => setNaming({ ...naming, name: e.target.value })}
                           onBlur={finishNaming} onKeyDown={(e) => { if (e.key === "Enter") finishNaming(); }} />
                  </li>
                )}
                {!presets.length && !naming && <li className="empty">{t("dialogs.export.emptyPresets")}</li>}
              </ul>)}
              {dragged && drag && scrollRef.current && (() => {
                const DragIcon = presetIcon(dragged);
                // kept within the list: past its end the row would lengthen what
                // scrolls, and the scrolling at the edge would never stop
                const box = scrollRef.current, origin = box.getBoundingClientRect().top - box.scrollTop;
                const row = box.querySelector(`[data-preset-id="${CSS.escape(dragged.id)}"]`);
                const list = row?.parentElement?.getBoundingClientRect();
                const at = drag.y - grabbed.current;
                const top = (list && row ? Math.max(list.top, Math.min(list.bottom - row.getBoundingClientRect().height, at)) : at) - origin;
                return <div className="order-row lifted order-float preset-float" style={{ insetBlockStart: top }} aria-hidden="true">
                  <DragIcon className="icon" strokeWidth={1.7} />
                  <span className="name">{dragged.name}</span>
                </div>;
              })()}
            </div>
          </nav>

          <div className="modal-body export-sections">
            <Section id="destination" title={t("dialogs.export.destination")} open={openSections.destination} onToggle={(alt) => toggle("destination", alt)}
                     summary={toImmich ? t("dialogs.export.immichSummary", { album: albums?.find((a) => a.id === s.album)?.name ?? t("dialogs.export.noAlbum") })
                       : s.sourceFolder ? folderModes[folderMode] : s.dir ? s.dir.split(/[/\\]/).pop() : t("dialogs.export.noFolder")}>
              <div className="row">
                <span className="k">{t("dialogs.export.saveTo")}</span>
                <SegmentedControl
                  size="small"
                  wrap
                  label={t("dialogs.export.saveTo")}
                  value={toImmich ? "immich" : "folder"}
                  onChange={(v) => set("target", v)}
                  options={[
                    { value: "folder", label: t("dialogs.export.folder") },
                    { value: "immich", label: t("dialogs.export.immichAlbum") },
                  ]}
                />
              </div>
              {!toImmich ? (
                <>
                  <label className="row">
                    <span className="k">{t("dialogs.export.folder")}</span>
                    <select data-export-field="folderMode" value={folderMode} onChange={(e) => chooseFolderMode(e.target.value)}>
                      {Object.entries(folderModes).map(([mode, label]) => <option key={mode} value={mode}>{label}</option>)}
                    </select>
                  </label>
                  {!s.sourceFolder && <div className="row">
                    <span className="k">{t("dialogs.export.folderPath")}</span>
                    <button className={`folder${s.dir ? "" : " needed"}`} title={s.dir || undefined} onClick={() => void pickDir(s.useSubfolder)}>
                      <span>{s.dir || t("dialogs.export.chooseFolder")}</span>
                    </button>
                  </div>}
                  {s.useSubfolder && <label className="row">
                    <span className="k">{t("dialogs.export.subfolderPattern")}</span>
                    <input className="field" value={s.subfolder} spellCheck={false}
                           onChange={(e) => set("subfolder", e.target.value)} />
                  </label>}
                  {s.useSubfolder && <p className="note-plain">
                    {t("dialogs.export.subfolderHint")}
                    {exampleFolder && <> {t("dialogs.export.subfolderExample", { folder: exampleFolder })}</>}
                  </p>}
                  <div className="row">
                    <span className="k">{t("dialogs.export.ifFileExists")}</span>
                    <SegmentedControl
                      size="small"
                      wrap
                      label={t("dialogs.export.ifFileExists")}
                      data={{ "data-export-field": "conflict" }}
                      value={s.conflict}
                      onChange={(v) => set("conflict", v)}
                      options={(Object.entries(conflictNames) as [Settings["conflict"], string][]).map(([value, label]) => ({
                        value,
                        label,
                      }))}
                    />
                  </div>
                  <label className="row check">
                    <input type="checkbox" checked={s.reveal} onChange={(e) => set("reveal", e.target.checked)} />
                    {t("dialogs.export.showInFileManager", { manager: FILE_MANAGER })}
                  </label>
                </>
              ) : (
                <>
                  <div className="row">
                    <span className="k">{t("dialogs.export.album")}</span>
                    {newAlbum === null ? (
                      <>
                        <select value={albums?.some((a) => a.id === s.album) ? s.album : ""} disabled={!albums}
                                onChange={(e) => set("album", e.target.value)}>
                          <option value="" disabled>{albums ? t("dialogs.export.chooseAlbum") : t("dialogs.export.loading")}</option>
                          {albums?.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.count})</option>)}
                        </select>
                        <button className="btn small" disabled={!albums} onClick={() => setNewAlbum("")}>{t("dialogs.export.newAlbum")}</button>
                      </>
                    ) : (
                      <>
                        <input className="field" autoFocus placeholder={t("dialogs.export.albumName")} value={newAlbum}
                               onChange={(e) => setNewAlbum(e.target.value)}
                               onKeyDown={(e) => { if (e.key === "Enter") void createAlbum(); }} />
                        <button className="btn small" disabled={!newAlbum.trim()} onClick={() => void createAlbum()}>{t("dialogs.export.create")}</button>
                        <button className="btn small" onClick={() => setNewAlbum(null)}>{t("dialogs.export.cancel")}</button>
                      </>
                    )}
                  </div>
                  {immichError && <div className="note-plain warn">{immichError}</div>}
                  {missing.length > 0 && <div className="note-plain warn">{t("dialogs.export.apiMissing", { permissions: missing.join(", ") })}</div>}
                  <div className="note-plain">{t("dialogs.export.immichDuplicateHint")}</div>
                </>
              )}
            </Section>

            <Section id="name" title={t("dialogs.export.fileName")} open={openSections.name} onToggle={(alt) => toggle("name", alt)}
                     summary={s.naming === "original" ? t("dialogs.export.sameAsOriginalLower") : s.naming === "custom"
                       ? `${s.customName || t("dialogs.export.nameLower")}-001` : s.template}>
              <div className="row">
                <span className="k">{t("dialogs.export.name")}</span>
                <select data-export-field="naming" value={s.naming} onChange={(e) => set("naming", e.target.value as Settings["naming"])}>
                  <option value="original">{t("dialogs.export.sameAsOriginal")}</option>
                  <option value="custom">{t("dialogs.export.customNameNumber")}</option>
                  <option value="template">{t("dialogs.export.builtFromPhotoInfo")}</option>
                </select>
              </div>
              {s.naming === "custom" && (
                <div className="row">
                  <span className="k">{t("dialogs.export.customName")}</span>
                  <input className="field" placeholder={t("dialogs.export.name")} value={s.customName}
                         onChange={(e) => set("customName", e.target.value)} />
                </div>
              )}
              {s.naming === "template" && (
                <>
                  <div className="row export-pattern-row">
                    <span className="k">{t("dialogs.export.pattern")}</span>
                    <ExportFilenamePattern value={s.template} onChange={(value) => set("template", value)}
                                           label={t("dialogs.export.pattern")} suggestionsLabel={t("dialogs.export.insertPhotoInfo")}
                                           tokenNames={tokenNames} />
                  </div>
                  <div className="row">
                    <span className="k" />
                    <select className="token-menu" value="" onChange={(e) => {
                      if (e.target.value) set("template", `${s.template}{${e.target.value}}`);
                    }}>
                      <option value="">{t("dialogs.export.insertPhotoInfo")}</option>
                      {TOKENS.map((t) => <option key={t} value={t}>{tokenNames[t] ?? t}</option>)}
                    </select>
                  </div>
                  <div className="row">
                    <span className="k">{t("dialogs.export.dateStyle")}</span>
                    <select data-export-field="dateFormat" value={s.dateFormat} onChange={(e) => set("dateFormat", e.target.value)}>
                      {DATE_FORMATS.map((f) => <option key={f} value={f}>{f}</option>)}
                    </select>
                  </div>
                </>
              )}
              {shownImage && s.naming !== "original" && (
                <div className="example">e.g. {s.naming === "custom" && !s.customName.trim() ? "name-001"
                  : stemFor(shownImage, previewMeta?.meta ?? EMPTY_META, 1, items.length || 1)}
                  .{ext(s.format)}</div>
              )}
            </Section>

            <Section id="format" title={t("dialogs.export.formatSize")} open={openSections.format} onToggle={(alt) => toggle("format", alt)}
                     summary={`${formatNames[s.format]}${hasQuality(s.format) ? ` ${s.quality}` : ""}, `
                       + `${upscale ? `AI ${upscale}×` : canvas ? `canvas ${s.canvasW} × ${s.canvasH}` : s.resize ? `${s.longEdge} px` : "original size"}`}>
              <div className="row">
                <span className="k">{t("dialogs.export.format")}</span>
                <select data-export-field="format" value={s.format} onChange={(e) => set("format", e.target.value as Settings["format"])}>
                  {availableFormats(support).map((v) => <option key={v} value={v}>{formatNames[v]}</option>)}
                </select>
              </div>
              {hasQuality(s.format) && (
                <div className="row">
                  <span className="k">{t("dialogs.export.quality")}</span>
                  <input type="range" min={10} max={100} value={s.quality}
                         onChange={(e) => set("quality", Number(e.target.value))} />
                  <span className="num">{s.quality}</span>
                  {s.format === "jxl" && s.quality === 100 && <span className="note-plain">{t("dialogs.export.lossless")}</span>}
                </div>
              )}
              {bitDepths(s.format, support).length > 0 && (
                <div className="row">
                  <span className="k">{t("dialogs.export.bitDepth")}</span>
                  <SegmentedControl
                    size="small"
                    label={t("dialogs.export.bitDepth")}
                    data={{ "data-export-field": "bpp" }}
                    value={depthOf(s.format, s.bpp, support, hdr)}
                    onChange={(v) => set("bpp", v)}
                    options={bitDepths(s.format, support, hdr).map((b) => ({
                      value: b,
                      label: t("dialogs.export.bitDepthValue", { count: b }),
                    }))}
                  />
                </div>
              )}
              <div className="row">
                <span className="k">{t("dialogs.export.size")}</span>
                <select data-export-field="resize" value={upscale ? `ai${upscale}` : canvas ? "canvas" : s.resize ? "fit" : "original"} onChange={(e) => {
                  const v = e.target.value;
                  setS((old) => {
                    const n: Settings = { ...old, resize: v === "fit", canvas: v === "canvas",
                                          upscale: v === "ai2" ? 2 : v === "ai4" ? 4 : 0 };
                    saveSettings(n);
                    return n;
                  });
                }}>
                  <option value="original">{t("dialogs.export.originalSize")}</option>
                  <option value="fit">{t("dialogs.export.fitLongEdge")}</option>
                  <option value="canvas">{t("dialogs.export.fixedCanvas")}</option>
                  {canUpscale && <option value="ai2">{t("dialogs.export.aiUpscale2")}</option>}
                  {canUpscale && <option value="ai4">{t("dialogs.export.aiUpscale4")}</option>}
                </select>
                {s.resize && !upscale && (
                  <>
                    <NumberField className="field num-field" integer min={16} max={30000} value={s.longEdge}
                                 onChange={(v) => set("longEdge", v)} />
                    {t("dialogs.export.pixels")}
                  </>
                )}
              </div>
              {canvas && (
                <>
                  <div className="row">
                    <span className="k">{t("dialogs.export.canvas")}</span>
                    <NumberField className="field num-field" integer min={16} max={30000} value={s.canvasW}
                                 title={t("dialogs.print.width")} onChange={(v) => set("canvasW", v)} />
                    ×
                    <NumberField className="field num-field" integer min={16} max={30000} value={s.canvasH}
                                 title={t("dialogs.print.height")} onChange={(v) => set("canvasH", v)} />
                    {t("dialogs.export.pixels")}
                  </div>
                  <div className="row">
                    <span className="k">{t("dialogs.export.color")}</span>
                    <ColorPick value={s.canvasColor} onChange={(v) => set("canvasColor", v)} />
                  </div>
                  <label className="row check">
                    <input type="checkbox" checked={s.canvasFlip} onChange={(e) => set("canvasFlip", e.target.checked)} />
                    {t("dialogs.export.turnForLandscape")}
                  </label>
                  <div className="hint">
                  {t("dialogs.export.canvasHint")}
                  </div>
                </>
              )}
              {upscale > 0 && (
                <div className="hint">
                  {t("dialogs.export.upscaleHint", { output: upscale === 2 ? 80 : 320, minutes: upscale === 2 ? 3 : 4 })}
                </div>
              )}
              {canHdr(s.format, support, upscale) && (
                <div className="row">
                  <span className="k">{t("dialogs.export.hdr")}</span>
                  <SegmentedControl
                    size="small"
                    label={t("dialogs.export.hdr")}
                    data={{ "data-export-field": "hdr" }}
                    value={hdrMode(s.colorSpace)}
                    onChange={(v) => set("colorSpace", withHdrMode(s.colorSpace, v))}
                    options={(["off", "pq", "hlg"] as HdrMode[]).map((value) => ({ value, label: hdrNames[value] }))}
                  />
                </div>
              )}
              {s.format !== "dng" && (
                <div className="row">
                  <span className="k">{t("dialogs.export.colorSpace")}</span>
                  <SegmentedControl
                    size="small"
                    wrap
                    label={t("dialogs.export.colorSpace")}
                    data={{ "data-export-field": "colorSpace" }}
                    value={s.colorSpace}
                    onChange={(v) => set("colorSpace", v)}
                    options={colorSpaces(s.format, support, upscale)
                      .filter((cs) => hdrMode(cs) === hdrMode(s.colorSpace))
                      .map((value) => ({ value, label: spaceNames[value] }))}
                  />
                </div>
              )}
              {hdrMode(s.colorSpace) === "pq" && (
                <div className="row">
                  <span className="k">{t("dialogs.export.pqPeak")}</span>
                  <NumberField className="field num-field" integer min={PQ_PEAK_MIN} max={PQ_PEAK_MAX} value={s.pqPeak}
                               data-export-field="pqPeak" onChange={(v) => set("pqPeak", clampPeak(v))} />
                  {t("dialogs.export.nits")}
                </div>
              )}
              {hdr && <div className="hint">{t("dialogs.export.hdrHint")}</div>}
            </Section>

            <Section id="frame" title={t("dialogs.export.frameCaptions")} open={openSections.frame} onToggle={(alt) => toggle("frame", alt)}
                     summary={[s.borders.length && t("dialogs.export.frame"), s.inner.length && t("dialogs.export.keyline"),
                               s.texts.length && t("dialogs.export.captionCount", { count: s.texts.length })]
                       .filter(Boolean).join(", ") || t("dialogs.export.none")}>
              <FrameEditor s={s} set={set} />
            </Section>

            <Section id="keywords" title={t("dialogs.export.keywords")} open={openSections.keywords} onToggle={(alt) => toggle("keywords", alt)}
                     summary={s.keywords.length
                       ? s.keywords.map((k) => k.slice(k.lastIndexOf("|") + 1)).join(", ")
                         + (s.keywordsOnOriginal ? " (also originals)" : "")
                       : t("dialogs.export.none")}>
              <KeywordChips keywords={s.keywords}
                            onRemove={(k) => set("keywords", s.keywords.filter((x) => x !== k))} />
              <KeywordInput attached={new Set(s.keywords)} known={knownKeywords} onAdd={addKeywords} addOnBlur />
              <label className="row check">
                <input type="checkbox" checked={s.keywordsOnOriginal}
                       onChange={(e) => set("keywordsOnOriginal", e.target.checked)} />
                {t("dialogs.export.addOriginalKeywords")}
              </label>
              <div className="note-plain">{s.includeKeywords
                ? t("dialogs.export.keywordsIncluded")
                : t("dialogs.export.keywordsOmitted")}</div>
            </Section>

            <Section id="metadata" title={t("dialogs.export.metadata")} open={openSections.metadata} onToggle={(alt) => toggle("metadata", alt)}
                     summary={metadataSummary(s)}>
              {METADATA.map(([label, on, flip]) => (
                <label key={on} className="row check">
                  <input type="checkbox" checked={flip ? !s[on] : s[on]} onChange={(e) => set(on, flip ? !e.target.checked : e.target.checked)} />
                  {t(`dialogs.export.metadata.${label}`)}
                </label>
              ))}
              <div className="note-plain">{t("dialogs.export.dateAlwaysIncluded")}</div>
            </Section>
          </div>

          <div className="export-preview">
            <div className="preview-box">
              {preview ? (
                <img src={preview.url} className={preview.key !== previewKey ? "stale" : ""} alt="" />
              ) : (
                <div className="note-plain">{shownImage ? t("dialogs.export.rendering") : t("dialogs.export.noPhoto")}</div>
              )}
              {/* over the preview, so nothing moves when it goes */}
              {denoisePending && (
                <div className="denoise-pending" data-denoise-pending>
                  {t("dialogs.export.denoisePending", { pct: plane.kind === "preparing" ? Math.round(plane.done * 100) : 0 })}
                </div>
              )}
            </div>
            <div className="preview-caption">
              {previewError ? <span className="warn">{previewError}</span>
                : shownImage ? <>{stemFor(shownImage, previewMeta?.meta ?? EMPTY_META, 1, items.length || 1)}
                    .{ext(s.format)}{items.length > 1 ? t("dialogs.export.firstOf", { count: items.length }) : ""}</> : null}
            </div>

          </div>
        </div>

        {unsavedRemoval && items.some((i) => i.imgid === unsavedRemoval.imgid) && (
          <div className="summary export-removal" role="status">
            <span>{t("dialogs.export.unsavedRemoval", { name: unsavedRemoval.name })}</span>
            <button type="button" className="btn small" disabled={busy || !unsavedRemoval.onSave}
                    onClick={() => { onClose(); unsavedRemoval.onSave?.(); }}>
              {t(unsavedRemoval.update ? "fields.heal.generative.update" : "fields.heal.generative.save")}</button>
          </div>
        )}
        {note && busy && <div className="summary">{note}</div>}
        {error && <div className="summary error">{error}</div>}

        <div className="modal-foot">
          <SegmentedControl
            size="small"
            wrap
            className="scope"
            value={s.scope}
            onChange={(v) => set("scope", v)}
            options={[
              { value: "current" as const, label: t("dialogs.export.currentImage") },
              ...(selected.length > 1
                ? [{ value: "selected" as const, label: t("dialogs.export.selectedCount", { count: selected.length }) }]
                : []),
              { value: "shown" as const, label: t("dialogs.export.allShownCount", { count: shown.length }) },
            ]}
          />
          {why && !busy && <span id="export-missing" className="export-missing">{why}</span>}
          <button className="btn" disabled={busy} onClick={onClose}>{t("dialogs.export.cancel")}</button>
          <button className="btn primary" disabled={!canRun} aria-describedby={why && !busy ? "export-missing" : undefined} onClick={run}>
            {busy ? t("dialogs.common.preparing") : t("dialogs.export.exportCount", { n: items.length, count: items.length })}
          </button>
        </div>
      </div>
      {ask && (
        <div className="modal-backdrop">
          <div ref={conflictRef} className="modal conflict" role="dialog" aria-modal="true" aria-labelledby="export-conflict-title">
            <div className="modal-body">
              <h3 id="export-conflict-title">{ask.inBatch ? t("dialogs.export.duplicateName", { name: ask.name }) : t("dialogs.export.fileExists", { name: ask.name })}</h3>
              <div className="note-plain">{t("dialogs.export.inFolder", { folder: ask.dir })}</div>
              {ask.left > 1 && (
                <label className="row check">
                  <input type="checkbox" checked={ask.all} onChange={(e) => setAsk({ ...ask, all: e.target.checked })} />
                  {t("dialogs.export.applyOtherConflicts", { count: ask.left - 1 })}
                </label>
              )}
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => answer.current?.("cancel", false)}>{t("dialogs.export.cancel")}</button>
              <button className="btn" onClick={() => answer.current?.("skip", ask.all)}>{t("dialogs.export.skip")}</button>
              <button className="btn" onClick={() => answer.current?.("overwrite", ask.all)}>{t("dialogs.export.overwrite")}</button>
              <button className="btn primary" autoFocus onClick={() => answer.current?.("unique", ask.all)}>{t("dialogs.export.useUniqueName")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
