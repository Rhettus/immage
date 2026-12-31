// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { AdvancedGroup, type AdvancedEdit, type AdvancedPick, type ToneMapperGuardRequest } from "./AdvancedPanel";
import { resolveGlobalJump, type GlobalJumpTarget } from "./advancedJump";
import type { Instance } from "./commands";
import { loadPinnedModules } from "./hiddenModules";
import type { EditMode } from "./Preferences";
import { AdvancedToggle, advancedEdited, useAdvanced } from "./advanced";
import { BANDS, type Control, type ControlPreset, type CurveChannel, MODULE_CHOICES, type ModuleChoice, NEG_GREYED, NON_RAW_PROFILE_GROUPS, NON_RAW_PROFILE_OPTIONS, nonTmModuleChoice, type Panel, SF_GREYED, type Section, TM_AGX, TM_NONE, type Turn, type Values, choiceCovers, choiceOn, choiceShows, controlById, controlUsable, routedControl, mapOf, mapsWith, moduleOpFor, parametricOf, pointValues, pointsOf, preferredChoice, profileLabel } from "./manifest";
import { Collapse } from "./Collapse";
import { PanelHead } from "./PanelCard";
import { GroupHeading } from "./GroupHeading";
import { Choice, CurveGraph, OptionPreview, Slider, Toggle, markOnCurve } from "./Controls";
import { CircleOff, Eye, EyeOff, Grid2x2, MoveHorizontal, MoveVertical, PenLine, RotateCcw, Sparkles, WandSparkles } from "lucide-react";
import { ContrastEqualizer } from "./ContrastEqualizer";
import { CustomHslSection, type CustomHslPanelProps } from "./CustomHslSection";
import { type Frame, Session } from "./session";
import { GradingWheels, type WheelMode } from "./ColorWheel";
import { type Histogram } from "./histogram";
import { LensPicker } from "./LensPicker";
import { ModuleSwitch } from "./ModuleSwitch";
import { PipetteIcon } from "./icons";
import { PointCurve } from "./PointCurve";
import type { Preset } from "./Presets";
import { SaturationCurve } from "./SaturationCurve";
import { Snapshot } from "./uiUpdates";
import { type WB, WB_PRESETS } from "./wb";
import { bandWeights, useProbe } from "./probe";
import { channelCurve, isIdentity, curve as paramCurve } from "./tonecurve";
import { detailRows, isAdvancedControl } from "./DetailControls";
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { panelControlIds, panelValues, peekIds } from "./panelValues";
import { loadClosedSections, toggleClosedSection } from "./layoutPrefs";
import { settings } from "./settings";
import type { ImageEntry } from "./library";
import { t } from "./i18n";
import { fieldText } from "./fieldText";
import { SegmentedControl } from "./SegmentedControl";
import { LookPad, type PadPaint, lookMapKey, lookText, editKey } from "./LookPad";
import { lookLayer, LOOK_STRENGTH, LOOK_X, LOOK_Y } from "./lookPadModel";
import { MoodPanel, moodText, type MoodSubject } from "./MoodPanel";
import { MOOD_IDS, MOOD_X, MOOD_Y, moodOn } from "./moodModel";

// Reset on the Look section: the pad back to its center at 100%, and the
// Main colors squares' sliders back to where they were before the squares moved them
const lookResetEntries = (photo: number | null, values: Values): [string, number][] =>
  [[LOOK_X, 0], [LOOK_Y, 0], [LOOK_STRENGTH, 100], ...colorsResetEntries(photo, values)];
import { ColorSquares, colorsChanged, colorsResetEntries } from "./ColorSquares";

export { presetValues } from "./Presets";

// the White Balance picker and Lightroom's presets
export function WBTools({ values, asShot, picking, disabled, negative, onPick, onAuto, onPreset }: {
  values: Record<string, number>; asShot: WB | null; picking: boolean; disabled: boolean;
  // a converted negative: its white balance is relative, so only Auto and the picker apply
  negative?: boolean;
  onPick: () => void; onAuto: () => void; onPreset: (wb: WB) => void;
}) {
  const near = (wb: WB) => Math.abs(wb.temp - values.temp) < 1 && Math.abs(wb.tint - values.tint) < 1;
  const current = asShot && near(asShot) ? "As Shot"
    : WB_PRESETS.find(([, wb]) => near(wb))?.[0] ?? "Custom";
  return (
    <div className="wb-tools">
      <button className={`tool${picking ? " on" : ""}`} disabled={disabled} onClick={onPick}
              data-wb-picker aria-pressed={picking} title={t("fields.wb.pickHint")}><PipetteIcon /></button>
      <span className="wb-label">{t("fields.wb.short")}</span>
      <select value={negative ? "Custom" : current} disabled={disabled}
              onChange={(e) => {
                const name = e.target.value;
                if (name === "Auto") onAuto();
                else if (name === "As Shot") { if (asShot) onPreset(asShot); }
                else { const p = WB_PRESETS.find(([n]) => n === name); if (p) onPreset(p[1]); }
              }}>
        {!negative && <option value="As Shot">{fieldText("As Shot")}</option>}
        <option value="Auto">{fieldText("Auto")}</option>
        {!negative && WB_PRESETS.map(([n]) => <option key={n} value={n}>{fieldText(n)}</option>)}
        {(negative || current === "Custom") && <option value="Custom">{fieldText("Custom")}</option>}
      </select>
    </div>
  );
}

// a picked spot's display color: a small square around it, averaged
export function sampleSpot(px: Uint8ClampedArray, width: number, height: number,
                    ix: number, iy: number): [number, number, number] | null {
  const r = Math.max(2, Math.round(width * 0.004));
  const cx = Math.round(ix * (width - 1)), cy = Math.round(iy * (height - 1));
  const sum = [0, 0, 0];
  let n = 0;
  for (let y = Math.max(0, cy - r); y <= Math.min(height - 1, cy + r); y++)
    for (let x = Math.max(0, cx - r); x <= Math.min(width - 1, cx + r); x++) {
      const i = 4 * (y * width + x);
      // a clipped channel no longer says what color the spot is
      if (px[i] >= 250 || px[i + 1] >= 250 || px[i + 2] >= 250) continue;
      sum[0] += px[i]; sum[1] += px[i + 1]; sum[2] += px[i + 2];
      n++;
    }
  return n ? [sum[0] / n / 255, sum[1] / n / 255, sum[2] / n / 255] : null;
}

// what each Upright button does, as its tooltip
export const UPRIGHT_TITLES = [
  "fields.upright.none", "fields.upright.auto", "fields.upright.guided",
  "fields.upright.level", "fields.upright.vertical", "fields.upright.full",
];

// Upright's buttons as icons, in UPRIGHT_MODES' order: Level and Vertical
// by the axis they straighten, Full by both
export const UPRIGHT_ICONS = [CircleOff, WandSparkles, PenLine, MoveHorizontal, MoveVertical, Grid2x2];

export const noHistogramSubscription = () => () => {};
export const noHistogram = () => null;

export type PanelProps = {
  editMode?: EditMode;   // Advanced shows darktable modules in place of the sliders
  sessionRevision: number;
  // the module search's pick for this group, and its acknowledgement
  pick?: AdvancedPick | null; onPicked?: (nonce: number) => void;
  // the photos of the folder being browsed, for Composite's photo (Advanced mode)
  photos?: ImageEntry[];
  panel: Panel; open: boolean; onToggle: (solo: boolean) => void; values: Record<string, number>;
  // the values this frame, ahead of `values` while a panel slider is dragged (App, liveValues)
  liveValues?: Snapshot<Record<string, number>>;
  session: Session | null; disabled: boolean; onChange: (c: Control, v: number) => void;
  onChangeMany: (entries: [string, number][], label?: string, gesture?: number) => void; histograms: Snapshot<Histogram | null>;
  onAuto?: () => void;
  detailLoupe?: React.ReactNode;
  presenceLoupe?: React.ReactNode;
  wbTools?: React.ReactNode;   // the picker and presets, above Temp
  toneTools?: React.ReactNode;   // Auto, above Exposure
  denoiseTools?: React.ReactNode;   // AI Denoise's status line, under its switch; alone for a photo with no switch
  colorNoise?: boolean;      // AI Denoise's Color noise is offered: the photo is denoised, or has it
  denoiseHidden?: boolean;   // AI Denoise's switch and sliders are not offered (AiDenoiseMode.tsx)
  onPreview: (values: Values | null) => void;   // a swatch under the pointer
  onOptionPreview?: (preview: OptionPreview | null) => void;   // a slider ⌥-dragged
  onAdvancedEdit?: AdvancedEdit;   // records an Advanced card edit for undo
  onToneMapperGuard?: (req: ToneMapperGuardRequest) => void;
  // Simple: how many Advanced edits in this group no slider shows, and the
  // badge's link to the Editing mode preference
  advancedEdits?: number; onAdvancedEdits?: () => void;
  onTurn?: (how: Turn) => void;   // the toolbar's rotate and flip, for Advanced's orientation card
  onPeek?: (ids: string[] | null) => void;   // the eye held: these controls shown at their defaults
  customHsl?: CustomHslPanelProps;
  instances?: Instance[];
  onJumpAdvanced?: (target: GlobalJumpTarget) => void;
  // Basic's Look pad and Colors (PanelView fills them in): the map's key,
  // from every panel's values, only while the Look tab is shown (Color
  // Grading's while it is open, for Mood), the HSL sliders the squares show,
  // and every panel's values now, for a pad's drag
  lookKey?: string;
  allValues?: () => Values;
  // Basic's tab (PanelView keeps it, so the key is made only on the Look tab)
  basicView?: BasicView;
  onBasicView?: (v: BasicView) => void;
  colorValues?: Values;
  // the Look pad's live drag over the photo (App): the long side the photo
  // is shown at, and the blend to show there (null: back to the render)
  lookView?: { size: number; aspect: number; show: (paint: PadPaint | null, dropped?: boolean) => void; resumeBase: () => void };
  // Color Grading's Mood tab: the subject's buttons and the photo clicks they arm (App.tsx, useMoodSubject)
  mood?: MoodSubject;
};

// Color Grading's tab, kept between sessions as Basic's is. 3-Way the first
// time, so an update changes nobody's panel under them
const GRADING_VIEW = "immage.colorgrading.view";
const loadGradingView = (): WheelMode => {
  const v = settings.get(GRADING_VIEW);
  return v === "mood" || v === "global" || v === "sliders" ? v : "3way";
};
const isMood = (id: string) => id.startsWith("mood_");
// the values Basic's Colors squares read: the HSL sliders, Profile and
// Treatment. the same object while they are unchanged, so the panel's memo holds
const colorIds = (id: string) => id.startsWith("hsl_") || id === "profile" || id === "bw_mode";
function colorValuesOf(values: Values, previous?: Values): Values {
  const next: Values = {};
  for (const id in values) if (colorIds(id)) next[id] = values[id];
  if (previous && Object.keys(previous).length === Object.keys(next).length
      && Object.keys(next).every((id) => Object.is(previous[id], next[id]))) return previous;
  return next;
}

// the panel's eye: held, the photo shows the panel's controls at their
// defaults, the sliders staying where they are; let go, the edit is back
function PeekButton({ ids, disabled, onPeek }: { ids: string[]; disabled: boolean; onPeek: (ids: string[] | null) => void }) {
  const [held, setHeld] = useState(false);
  const heldRef = useRef(false);
  const set = (on: boolean) => {
    if (heldRef.current === on) return;
    heldRef.current = on;
    setHeld(on);
    onPeek(on ? ids : null);
  };
  const live = useLiveEvent(set);
  useEffect(() => () => live(false), [live]);
  useEffect(() => { if (disabled) live(false); }, [disabled, live]);
  return (
    <button type="button" className={`advanced-toggle panel-peek${held ? " on" : ""}`} data-panel-peek aria-pressed={held}
            disabled={disabled} title={t("fields.panel.peekHint")}
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              e.currentTarget.setPointerCapture(e.pointerId);
              set(true);
            }}
            onPointerUp={() => set(false)} onPointerCancel={() => set(false)} onLostPointerCapture={() => set(false)}
            onKeyDown={(e) => {
              if (e.key !== " " && e.key !== "Enter") return;
              e.preventDefault();
              e.stopPropagation();
              if (!e.repeat) set(true);
            }}
            onKeyUp={(e) => {
              if (e.key !== " " && e.key !== "Enter") return;
              e.preventDefault();
              e.stopPropagation();
              set(false);
            }}
            onBlur={() => set(false)}>
      {held ? <EyeOff size={14} strokeWidth={2} /> : <Eye size={14} strokeWidth={2} />}
    </button>
  );
}

// Event bridges retain the latest committed handlers without making every panel
// and slider render just because the App created another closure.
export function useLiveEvent<A extends unknown[], R>(callback: (...args: A) => R) {
  const latest = useRef(callback);
  useLayoutEffect(() => { latest.current = callback; });
  return useCallback((...args: A) => latest.current(...args), []);
}

// what a panel reads from the open photo beyond its values and its History
// steps: defaults, the modules its switches mark, notes, and what a jump to
// Advanced may land on. the session changes under the same object, so a change
// here is what tells the panel's memo to draw again
function sessionState(panel: Panel, session: Session | null, values: Values, colorValues?: Values): string {
  if (!session) return "";
  const own = panelControlIds(panel);
  const ids = new Set([...own, ...Object.keys(values)]);
  return JSON.stringify([
    [...ids].map((id) => session.neutral[id]),
    MODULE_CHOICES.filter((c) => choiceCovers(c).some((id) => own.has(id))).map((c) => session.adjustedModules(c.control)),
    session.raw, session.toneMappable, session.wbInModule, session.context?.orientation,
    panel.graph === "tonecurve" && [...session.foreign].some((m) => m.op === "tonecurve"),
    [...session.cardsShown], [...loadPinnedModules()],
    !!colorValues && colorsChanged(session.imgid, colorValues),
  ]);
}

const noStore = () => () => {};
const noValues = () => undefined;

export function PanelView(props: PanelProps) {
  const advancedMode = props.editMode === "advanced";
  const live = useSyncExternalStore(props.liveValues?.subscribe ?? noStore, props.liveValues?.get ?? noValues);
  const all = live ?? props.values;
  const selected = useRef<Values | undefined>(undefined);
  const values = panelValues(props.panel, all, selected.current);
  useLayoutEffect(() => { selected.current = values; });
  const basic = props.panel.id === "basic";
  const colorsSeen = useRef<Values | undefined>(undefined);
  const colorValues = basic ? colorValuesOf(all, colorsSeen.current) : undefined;
  useLayoutEffect(() => { colorsSeen.current = colorValues; });
  // Basic's tab is kept here: the map's key reads every panel's values, so
  // made on every change it would render Basic again on the Sliders tab too
  const [basicView, setBasicView] = useState<BasicView>(loadBasicView);
  const onBasicView = useCallback((v: BasicView) => { setBasicView(v); storeBasicView(v); }, []);
  const lookKey = (basic ? basicView === "look" : !!props.mood) && props.open && props.session
    ? lookMapKey(props.session, all) : undefined;
  // the session's own: it has an edit at once, the page's values up to a
  // frame later, and a drag begun between would blend the edit before
  const allValues = useLiveEvent(() => props.session?.values ?? all);
  const onToggle = useLiveEvent(props.onToggle);
  const onChange = useLiveEvent(props.onChange);
  const onChangeMany = useLiveEvent(props.onChangeMany);
  const onPreview = useLiveEvent(props.onPreview);
  const lookShow = useLiveEvent((paint: PadPaint | null, dropped?: boolean) => props.lookView?.show(paint, dropped));
  const lookSize = props.lookView?.size ?? 0;
  const lookAspect = props.lookView?.aspect ?? 0;
  const lookResume = useLiveEvent(() => props.lookView?.resumeBase());
  const lookView = useMemo(() => ({ size: lookSize, aspect: lookAspect, show: lookShow, resumeBase: lookResume }), [lookSize, lookAspect, lookShow, lookResume]);
  const auto = useLiveEvent(() => props.onAuto?.());
  const option = useLiveEvent((preview: OptionPreview | null) => props.onOptionPreview?.(preview));
  const onTurn = useLiveEvent((how: Turn) => props.onTurn?.(how));
  const onPeek = useLiveEvent((ids: string[] | null) => props.onPeek?.(ids));
  const onJumpAdvanced = useLiveEvent((target: GlobalJumpTarget) => props.onJumpAdvanced?.(target));
  const state = advancedMode ? "" : sessionState(props.panel, props.session, values, colorValues);
  if (advancedMode) return <AdvancedGroup id={props.panel.id} title={fieldText(props.panel.advancedTitle ?? props.panel.title)} open={props.open} onToggle={onToggle}
                                       session={props.session} revision={props.sessionRevision} record={props.onAdvancedEdit}
                                       onToneMapperGuard={props.onToneMapperGuard}
                                       onSimple={onChangeMany} onTurn={onTurn} pick={props.pick} onPicked={props.onPicked} photos={props.photos} />;
  // Advanced's own props stay here: App makes some anew at each render, and one
  // of them would draw every panel again on each move of any slider
  const { onTurn: _turn, onPicked: _picked, onAdvancedEdit: _record, onToneMapperGuard: _guard, pick: _pick, photos: _photos, ...shared } = props;
  return <PanelWidget {...shared} sessionState={state} values={values} lookKey={lookKey} allValues={allValues} basicView={basic ? basicView : undefined}
    onBasicView={basic ? onBasicView : undefined} lookView={props.lookView ? lookView : undefined} colorValues={colorValues} onToggle={onToggle} onChange={onChange}
    onChangeMany={onChangeMany} onPreview={onPreview} onAuto={props.onAuto ? auto : undefined}
    onOptionPreview={props.onOptionPreview ? option : undefined} onPeek={props.onPeek ? onPeek : undefined}
    onJumpAdvanced={props.onJumpAdvanced ? onJumpAdvanced : undefined} />;
}

// a slider a converted negative or a film simulation turns off, with the reason
// as its note; made once, so its slider's memo holds
const greyedControls = { negative: new WeakMap<Control, Control>(), film: new WeakMap<Control, Control>() };
function greyed(c: Control, negative: boolean): Control {
  const kept = negative ? greyedControls.negative : greyedControls.film;
  let made = kept.get(c);
  if (!made) {
    made = { ...c, note: negative ? "set in Negative: a converted negative turns this module off"
      : "set in Film Simulation: a film simulation turns the tone mapper off" };
    kept.set(c, made);
  }
  return made;
}

type AdvancedOnly = "onTurn" | "onPicked" | "onAdvancedEdit" | "onToneMapperGuard" | "pick" | "photos";

// sessionState is not read: it is there for the memo to compare
export const PanelWidget = memo(function PanelWidget({ editMode, panel: p, open, onToggle, values, session, disabled, onChange, onChangeMany, histograms,
                     onAuto, wbTools, toneTools, denoiseTools, denoiseHidden, colorNoise, detailLoupe, presenceLoupe, onPreview, onOptionPreview,
                     advancedEdits = 0, onAdvancedEdits, onPeek, customHsl, instances, onJumpAdvanced, lookKey, allValues = () => values, colorValues, lookView, basicView = "sliders", onBasicView, mood }: Omit<PanelProps, AdvancedOnly> & { sessionState?: string }) {
  // where a blended Look pad drag is: the sliders' markers follow it
  const [lookLive, setLookLive] = useState<{ x: number; y: number } | null>(null);
  const padX = lookLive?.x ?? values.look_x ?? 0, padY = lookLive?.y ?? values.look_y ?? 0;
  const histogram = useSyncExternalStore(p.graph === "tonecurve" ? histograms.subscribe : noHistogramSubscription, p.graph === "tonecurve" ? histograms.get : noHistogram);
  const pointMode = p.graph === "tonecurve" && values.tc_mode === 1;
  // which curve the point editor shows: the master, or one channel
  const [curveChannel, setCurveChannel] = useState<CurveChannel>("rgb");
  const probe = useProbe(open && (p.id === "tonecurve" || p.id === "hsl" || p.id === "bw"));
  const curveMark = p.graph === "tonecurve" && probe ? markOnCurve(probe, values, pointMode, curveChannel) : null;
  // the color bands the photo under the pointer falls in; in black and
  // white, by the color it had before the treatment
  const bandSrc = probe && (p.id === "bw" ? probe.orig : p.id === "hsl" ? probe.rgb : null);
  const weights = bandSrc ? bandWeights(bandSrc) : null;
  const glowOf = (id: string) => {
    const m = weights && /^(?:bw|hsl_(?:hue|sat|lum))_(.+)$/.exec(id);
    const k = m ? BANDS.findIndex(([b]) => b === m[1]) : -1;
    return k < 0 ? 0 : weights![k];
  };
  // to points: the parametric curve sampled where Lightroom puts its own
  const toPoints = () => {
    // points made before stay; only an empty point curve starts from the
    // parametric curve's shape
    if (!isIdentity(pointsOf(values))) { onChange(controlById.get("tc_mode")!, 1); return; }
    const pc = paramCurve(parametricOf(values));
    const flat = pc.every(([x, y]) => Math.abs(x - y) < 1e-4);
    const pts: [number, number][] = flat ? [[0, 0], [1, 1]]
      : [0, 4, 8, 12, 16].map((k) => pc[k]);
    onChangeMany([["tc_mode", 1], ...Object.entries(pointValues(pts))]);
  };
  const [closed, setClosed] = useState(loadClosedSections);
  const toggleSection = (title: string) => setClosed(toggleClosedSection(`${p.id}/${title}`));
  const [advanced, toggleAdvanced] = useAdvanced(p.id);
  // Whites: Advanced is AgX's
  const shown = (c: Control) => choiceShows(c.id, values) && (c.id !== "whites_brilliance" || values.tm_mode === TM_AGX)
    && !(denoiseHidden && c.id.startsWith("aidn_")) && (c.id !== "cn_amount" || !!colorNoise);
  const noToneMapper = !!session && (!session.toneMappable || values.tm_mode === TM_NONE);
  const advancedIds = p.sections.flatMap((sec) => sec.controls).filter((c) => isAdvancedControl(c.id) && shown(c)).map((c) => c.id);
  const [tab, setTab] = useState(0);
  const [wheels, setWheelsState] = useState<WheelMode>(() => (p.graph === "colorwheels" ? loadGradingView() : "3way"));
  const setWheels = (v: WheelMode) => { setWheelsState(v); if (p.graph === "colorwheels") settings.set(GRADING_VIEW, v); };
  const moodTab = p.graph === "colorwheels" && !!mood && wheels === "mood";
  const moodInUse = p.graph === "colorwheels" && moodOn(values);
  const customTab = p.id === "hsl" && tab === p.sections.length;
  const onCustomHslTab = useLiveEvent((active: boolean) => customHsl?.onTabActive?.(active));
  useEffect(() => { onCustomHslTab(open && customTab); }, [open, customTab, onCustomHslTab]);
  useEffect(() => () => onCustomHslTab(false), [onCustomHslTab]);
  // Basic's two views: the sliders alone, or the Look pad and Colors above them.
  // a view only, kept between sessions: the pad's edit applies in both
  const isBasic = p.id === "basic";
  const lookSection = (s: Section) => s.controls.some((c) => c.id === "look_x");
  const sections = p.tabs ? (customTab ? [] : [p.sections[tab]])
    : isBasic && basicView === "sliders" ? p.sections.filter((s) => !lookSection(s))
    // the Mood tab shows only Mood; the wheels' slider rows belong to the other tabs
    : p.graph === "colorwheels" ? (moodTab ? [] : p.sections.filter((s) => !s.controls.some((c) => isMood(c.id)))) : p.sections;
  const lookOn = isBasic && ((values.look_x ?? 0) !== 0 || (values.look_y ?? 0) !== 0);
  // Basic's view switch, under Treatment: right above what it shows or hides
  const viewSwitch = isBasic && (
    <>
      <SegmentedControl
        role="tablist"
        className="tabs basic-view"
        label={t("fields.basicView.label")}
        value={basicView}
        onChange={(v) => onBasicView?.(v)}
        options={[
          { value: "sliders", label: t("fields.basicView.sliders") },
          { value: "look", label: t("fields.basicView.look") },
        ]}
      />
      {basicView === "sliders" && lookOn && (
        <div className="look-elsewhere note-plain">
          <span>{t("fields.basicView.lookActive", { look: lookText(values.look_x ?? 0, values.look_y ?? 0) })}</span>
          <button type="button" className="btn small" onClick={() => onBasicView?.("look")}>
            {t("fields.basicView.showLook")}</button>
        </div>
      )}
    </>
  );
  // Color Grading's eye compares what its tab shows: Mood, or the wheels
  const panelPeek = p.graph === "colorwheels" ? peekIds(p).filter((id) => isMood(id) === moodTab) : peekIds(p);
  const showWheels = p.graph === "colorwheels" && wheels !== "sliders" && wheels !== "mood";
  // a converted negative has these modules off (NEG_OFF), a film
  // simulation its tone mappers (SF_OFF)
  const negative = (c: Control) => (values.neg_on === 1 && NEG_GREYED.has(c.id))
    || (values.sf_on === 1 && SF_GREYED.has(c.id));
  // each tool with several modules carries its switch on the first of its
  // controls shown (the equalizer and the curve stand in for theirs). On
  // non-RAW / no-tone-mapper photos, AgX options leave the switch (same as masks).
  const switchHosts = new Map<string, ModuleChoice>();
  for (const rawChoice of MODULE_CHOICES) {
    const ch = noToneMapper ? nonTmModuleChoice(rawChoice) : rawChoice;
    if (ch.options.length < 2) continue;
    const covers = new Set(choiceCovers(ch));
    // Clarity and Texture keep only Medium and Fine above their Advanced fold: the switch goes on those
    const hosts = p.sections.flatMap((sec) => sec.controls).filter((c) => covers.has(c.id) && choiceShows(c.id, values));
    const first = hosts.find((c) => /_gain_(medium|fine)$/.test(c.id)) ?? hosts[0];
    if (first) switchHosts.set(/^ce_/.test(first.id) ? "ce_0_0" : /^s[cb]_/.test(first.id) ? "sc_pn" : first.id, ch);
  }
  const switchFor = (id: string) => {
    const ch = switchHosts.get(id);
    return ch && {
      choice: ch, value: values[ch.control] ?? preferredChoice(ch), disabled,
      adjusted: session?.adjustedModules(ch.control),
      onPick: (v: number) => onChange(controlById.get(ch.control)!, v),
    };
  };
  const switchProps = (id: string) => {
    const sw = switchFor(id);
    return sw ? { moduleChoice: sw.choice, moduleValue: sw.value, moduleAdjusted: sw.adjusted, onModule: sw.onPick } : {};
  };
  const withOptions = (c: Control) => {
    if (c.id === "profile" && session && !session.toneMappable) {
      return {
        ...c,
        options: NON_RAW_PROFILE_OPTIONS,
        optionGroups: NON_RAW_PROFILE_GROUPS,
        loadPreset: false,
        format: (v: number) => profileLabel(v, false),
      };
    }
    return c.optionsFor && session
      ? { ...c, options: c.optionsFor(session.context, values[c.id] ?? session.neutral[c.id] ?? 0) } : c;
  };
  const pinned = loadPinnedModules();
  const jumpFor = (id: string) => {
    if (editMode === "advanced" || !onJumpAdvanced || !instances || !session) return undefined;
    const target = resolveGlobalJump({
      moduleOp: moduleOpFor(id, values, "global"),
      preferredGroup: p.id,
      instances,
      cardsShown: session.cardsShown,
      pinned,
      toneMappable: session.toneMappable,
    });
    return target ? () => onJumpAdvanced(target) : undefined;
  };
  const controlProps = (c0: Control) => {
    // a converted negative's Temp, Tint and Whites are the negative's own
    const c = routedControl(c0, values);
    return {
    control: negative(c) ? greyed(c, values.neg_on === 1) : withOptions(c),
    value: values[c.id] ?? c.neutral ?? 0,
    neutral: session?.neutral[c.id] ?? c.neutral ?? 0,
    disabled: disabled || !controlUsable(c0, values, session?.raw), onChange: (v: number) => onChange(c, v),
    values, glow: glowOf(c0.id),
    layer: lookLayer(c.id, padX, padY, c.step, values.look_strength ?? 100),
    rawOnly: !!c.rawOnly && !!session && !session.raw,
    ...switchProps(c0.id),
    onOption: c.optionPreview && onOptionPreview
      ? (on: boolean) => onOptionPreview(!on ? null : c.optionPreview === "gray" ? { kind: "gray" }
                                         : { kind: "mask", op: (mapsWith(c.id).find((m) => choiceOn(m, values)) ?? mapOf.get(c.id)!).op })
      : undefined,
    onJump: jumpFor(c.id),
  };
  };
  const foreign = p.graph === "tonecurve" && [...(session?.foreign ?? [])].some((m) => m.op === "tonecurve");
  return (
    <div className="panel adjust" data-panel-id={p.id}>
      <PanelHead title={fieldText(p.title)} open={open} onToggle={onToggle}>
        {curveMark && (
          <span className="probe-chip" title={t("fields.panel.probeCurveHint")}>
            {`R ${Math.round(probe!.rgb[0])} G ${Math.round(probe!.rgb[1])} B ${Math.round(probe!.rgb[2])}`}
            <b>{`${Math.round(curveMark.x * 255)} → ${Math.round(curveMark.y * 255)}`}</b>
          </span>
        )}
        {probe && (p.id === "hsl" || p.id === "bw") && (
          <span className="probe-chip" title={p.id === "bw" ? t("fields.panel.probeBwHint")
                                                             : t("fields.panel.probeColorHint")}>
            {bandSrc && <i style={{ background: `rgb(${bandSrc.map(Math.round).join(",")})` }} />}
            {!bandSrc ? "…" : weights ? fieldText(BANDS[weights.indexOf(Math.max(...weights))][1]) : t("fields.panel.neutral")}
          </span>
        )}
        {/* the More controls switch, where a panel has one, then the eye that
            every panel has, so the eyes line up beside the chevrons */}
        {advancedIds.length > 0 && (
          <AdvancedToggle on={advanced} onToggle={toggleAdvanced}
                          edited={advancedEdited(advancedIds, values, session?.neutral ?? {})} />
        )}
        {onPeek && (
          <PeekButton ids={p.id === "hsl" ? [...peekIds(p), "custom_hsl"] : panelPeek} onPeek={onPeek}
                      disabled={disabled || (!advancedEdited(panelPeek, values, session?.neutral ?? {})
                        && !(p.id === "hsl" && (customHsl?.colors.length ?? 0) > 0))} />
        )}
      </PanelHead>
      <Collapse open={open}>
        <div className="panel-body">
          {detailLoupe}
          {p.graph === "tonecurve" && (
            <SegmentedControl
              role="tablist"
              className="tabs"
              value={pointMode ? "point" : "parametric"}
              onChange={(v) => {
                if (v === "point" && !pointMode) toPoints();
                else if (v === "parametric" && pointMode) onChange(controlById.get("tc_mode")!, 0);
              }}
              options={[
                { value: "point", label: t("fields.panel.point"), ariaControls: "tonecurve-point" },
                { value: "parametric", label: t("fields.panel.parametric"), ariaControls: "tonecurve-parametric" },
              ]}
            />
          )}
          {p.graph === "tonecurve" && !pointMode && <CurveGraph values={values} histogram={histogram} mark={curveMark} />}
          {pointMode && (
            <SegmentedControl
              size="small"
              className="channels"
              value={curveChannel}
              onChange={(v) => setCurveChannel(v as any)}
              options={(["rgb", "r", "g", "b"] as const).map((c) => ({
                value: c,
                label: c.toUpperCase(),
                className: `ch-${c}`,
              }))}
            />
          )}
          {pointMode && (
            <PointCurve key={curveChannel} points={pointsOf(values, curveChannel)} disabled={disabled}
                        histogram={histogram} mark={curveMark}
                        channel={curveChannel === "rgb" ? null : ({ r: 0, g: 1, b: 2 } as const)[curveChannel]}
                        draw={curveChannel === "rgb" ? undefined : channelCurve}
                        onChange={(pts) => onChangeMany(Object.entries(pointValues(pts, curveChannel)))} />
          )}
          {foreign && <div className="note">{t("fields.panel.foreignCurve")}</div>}
          {p.graph === "colorwheels" && (
            <GradingWheels prefix="cg" mode={wheels} onMode={setWheels} values={values} disabled={disabled}
                           mood={mood ? { on: moodInUse } : undefined}
                           onChange={(entries, gesture) => onChangeMany(entries, undefined, gesture)}
                           lum={(id) => <Slider {...controlProps(controlById.get(id)!)} />} />
          )}
          {p.graph === "colorwheels" && mood && !moodTab && moodInUse && (
            <div className="look-elsewhere note-plain">
              <span>{t("fields.mood.active", { mood: moodText(values) })}</span>
              <button type="button" className="btn small" onClick={() => setWheels("mood")}>{t("fields.mood.show")}</button>
            </div>
          )}
          {moodTab && (
            <MoodPanel values={values} session={session} disabled={disabled} visible={open}
                       mapKey={lookKey ?? ""}
                       dragKey={MOOD_IDS.filter((id) => id !== MOOD_X && id !== MOOD_Y).map((id) => values[id]).join(",")}
                       edit={() => editKey(allValues(), MOOD_X, MOOD_Y)} viewSize={lookView?.size ?? 0} aspect={lookView?.aspect ?? 0}
                       onShow={(f, dropped) => lookView?.show(f, dropped)} resumeBase={() => lookView?.resumeBase()}
                       onChange={(entries, label, gesture) => onChangeMany(entries, label, gesture)} subject={mood!} />
          )}
          {p.tabs && (
            <SegmentedControl
              role="tablist"
              className="tabs"
              value={customTab ? p.sections.length : tab}
              onChange={(v) => {
                const idx = Number(v);
                if (idx === p.sections.length) setTab(p.sections.length);
                else setTab(idx);
              }}
              options={[
                ...p.sections.map((s, i) => ({
                  value: i,
                  label: fieldText(s.title),
                })),
                ...(p.id === "hsl" ? [{
                  value: p.sections.length,
                  label: (
                    <>
                      {t("fields.customHsl.tab")}
                      {(customHsl?.colors.length ?? 0) > 0 && (
                        <span className="custom-hsl-badge">{customHsl!.colors.length}</span>
                      )}
                    </>
                  ),
                }] : []),
              ]}
            />
          )}
          {customTab && customHsl && (
            <section>
              <CustomHslSection
                colors={customHsl.colors}
                activeIndex={customHsl.activeIndex}
                disabled={disabled}
                picking={customHsl.picking}
                rangePreviewPinned={customHsl.rangePreviewPinned}
                onSelectIndex={customHsl.onSelectIndex}
                onChange={customHsl.onChange}
                onPick={customHsl.onPick}
                onPreviewToggle={customHsl.onPreviewToggle}
                onRangeHover={customHsl.onRangeHover}
                renderSlider={(c, v, onChangeValue) => (
                  <Slider key={c.id} control={c} value={v} neutral={c.neutral ?? 0} disabled={disabled}
                          values={values} onChange={onChangeValue} onJump={jumpFor(c.id)} />
                )}
              />
            </section>
          )}
          {p.presets && (
            <PresetRow presets={p.presets} disabled={disabled} onApply={onChangeMany} onPreview={onPreview}
                       before={onAuto && <button className="btn small" disabled={disabled} onClick={onAuto}>{fieldText("Auto")}</button>} />
          )}
          {!showWheels && !pointMode && sectionRuns(sections).map((run) => {
            const content = (s: Section) => (
              <>
                {s.presets && <PresetRow presets={s.presets} disabled={disabled} onApply={onChangeMany}
                                           onPreview={onPreview} />}
                {s.title === "White Balance" && wbTools}
                {s.title === "White Balance" && session?.wbInModule && (
                  <div className="note">{t("fields.panel.wbModuleNote")}</div>
                )}
                {s.title === "Tone" && toneTools}
                {/* under the edit's switch below, when that shows; Color noise can show without it */}
                {s.title === "AI Denoise" && !s.controls.some((c) => c.id === "aidn_on" && shown(c)) && denoiseTools}
                {detailRows(s.controls.filter(shown), (c) => {
                  if (c.id.startsWith("ce_")) return c.id === "ce_0_0"
                    ? <ContrastEqualizer key="contrast-equalizer" values={values} disabled={disabled} onChange={onChangeMany}
                       module={switchFor("ce_0_0") && <ModuleSwitch {...switchFor("ce_0_0")!} scope="global" />} />
                    : null;
                  if (c.id.startsWith("sc_") || c.id.startsWith("sb_")) return c.id === "sc_pn"
                    ? <SaturationCurve key="saturation-curve" values={values} disabled={disabled} onChange={onChangeMany}
                       module={switchFor("sc_pn") && <ModuleSwitch {...switchFor("sc_pn")!} scope="global" />} />
                    : null;
                  // the Look pad draws both of its controls
                  if (c.id === "look_x") return <LookPad key="look-pad" x={values.look_x ?? 0} y={values.look_y ?? 0}
                    edit={() => editKey(allValues())}
                    session={session} mapKey={lookKey ?? ""} visible={open && !closed.has(`${p.id}/${s.title}`)}
                    viewSize={lookView?.size ?? 0} aspect={lookView?.aspect ?? 0} onShow={(f, dropped) => lookView?.show(f, dropped)} onLive={setLookLive}
                    resumeBase={() => lookView?.resumeBase()}
                    disabled={disabled || !controlUsable(c, values, session?.raw)}
                    onChange={(entries, gesture) => onChangeMany(entries, fieldText(s.title), gesture)} />;
                  if (c.id === "look_y") return null;
                  if (c.id === "lens_pick") return <LensPicker key={c.id} value={values.lens_pick ?? 0} photo={session}
                    disabled={disabled || values.lens_profile !== 1}
                    onChange={(v) => onChangeMany([["lens_pick", v], ["lens_method", v ? 1 : session?.neutral.lens_method ?? 1]])} />;
                  const props = controlProps(c);
                  // the status line sits under AI Denoise's switch
                  if (c.id === "aidn_on") return <Fragment key={c.id}><Toggle {...props} />{denoiseTools}</Fragment>;
                  return c.kind === "toggle" ? <Toggle key={c.id} {...props} />
                    : c.kind === "choice" ? <Choice key={c.id} {...props} />
                    : <Slider key={c.id} {...props} />;
                }, advanced)}
              </>
            );
            const s = run[0];
            // a tab is its own heading, and a control beside its label
            // (Treatment) needs none
            if (p.tabs || (s.controls.length && s.controls.every((c) => c.inline))) {
              return (
                <Fragment key={s.title}>
                  <section>{content(s)}</section>
                  {s.controls.some((c) => c.id === "bw_mode") && viewSwitch}
                </Fragment>
              );
            }
            // sections sharing a group: one heading, a box for each
            const title = s.group ?? s.title;
            const body = s.group
              ? run.map((g) => (
                  <div className="subcard" key={g.title}>
                    <div className="subcard-head">
                      {fieldText(g.subtitle ?? g.title)}
                      {g.tag && <span className="tag"><Sparkles size={11} strokeWidth={2} />{fieldText(g.tag)}</span>}
                    </div>
                    {content(g)}
                  </div>
                ))
              : content(s);
            const shut = closed.has(`${p.id}/${title}`);
            return (
              <section key={title} data-section-id={title}>
                <GroupHeading className="fold" label={fieldText(title)} open={!shut} onToggle={() => toggleSection(title)}
                  extra={!s.group && s.tag ? <span className="tag"><Sparkles size={11} strokeWidth={2} />{fieldText(s.tag)}</span>
                    : s.controls.some((c) => c.id === "look_x")
                      ? <span className="look-value">{lookText(padX, padY)}</span> : null} />
                <Collapse open={!shut}><div className="section-body">{s.title === "Presence" && presenceLoupe}{body}
                  {/* Colors right under the Look pad: one place to shape the look */}
                  {p.id === "basic" && s.controls.some((c) => c.id === "look_x") && (
                    <div className="look-actions">
                      <button type="button" className="btn small" title={t("fields.look.resetHint")}
                              disabled={disabled || !(padX || padY || (values.look_strength ?? 100) !== 100 || (session && colorValues && colorsChanged(session.imgid, colorValues)))}
                              onClick={() => onChangeMany(lookResetEntries(session?.imgid ?? null, colorValues ?? {}),
                                                          t("fields.look.reset"))}>
                        <RotateCcw size={12} strokeWidth={2} />{t("fields.look.reset")}</button>
                    </div>
                  )}
                  {p.id === "basic" && s.controls.some((c) => c.id === "look_x") && values.bw_mode !== 1 && colorValues && (
                    <ColorSquares values={colorValues} histograms={histograms} session={session}
                                  disabled={disabled || values.neg_on === 1} onChange={onChangeMany} />
                  )}</div></Collapse>
              </section>
            );
          })}
          {advancedEdits > 0 && (
            <button type="button" className="advanced-edits" data-advanced-edits={advancedEdits} onClick={onAdvancedEdits}
                    title={t("fields.panel.advancedEditsHint")}>
              <span className="advanced-dot" /><span>{t(advancedEdits === 1 ? "fields.panel.advancedEdit" : "fields.panel.advancedEdits", { count: advancedEdits })}</span>
            </button>
          )}
        </div>
      </Collapse>
    </div>
  );
});

// buttons that set several controls at once; one with a swatch shows as a
// colored circle, its label as a tooltip
// a preset under the pointer is previewed over the image; a click applies it
export function PresetRow({ presets, disabled, onApply, onPreview, before }: {
  presets: ControlPreset[];
  disabled: boolean;
  onApply: (entries: [string, number][]) => void;
  onPreview: (values: Values | null) => void;
  before?: React.ReactNode;
}) {
  return (
    <div className="presets" onPointerLeave={() => onPreview(null)}>
      {before}
      {presets.map((pr) => {
        const props = {
          disabled,
          onPointerEnter: () => !disabled && onPreview(pr.values),
          onClick: () => { onPreview(null); onApply(Object.entries(pr.values)); },
        };
        return pr.swatch
          ? <button key={pr.label} className="swatch" title={fieldText(pr.label)} aria-label={fieldText(pr.label)}
                    style={{ background: pr.swatch }} {...props} />
          : <button key={pr.label} className="btn small" {...props}>{fieldText(pr.label)}</button>;
      })}
    </div>
  );
}

// consecutive sections of one group, together; any other section alone
export function sectionRuns(sections: Section[]): Section[][] {
  const runs: Section[][] = [];
  for (const s of sections) {
    const last = runs[runs.length - 1];
    if (s.group && last?.[0].group === s.group) last.push(s);
    else runs.push([s]);
  }
  return runs;
}

// Basic's view: "sliders" (the sliders alone, as before the Look pad) or
// "look" (the Look pad and Colors above the sliders), kept between sessions
export type BasicView = "sliders" | "look";
const BASIC_VIEW_KEY = "immage.basic.view";
export function loadBasicView(): BasicView {
  try { return settings.get(BASIC_VIEW_KEY) === "look" ? "look" : "sliders"; } catch { return "sliders"; }
}
function storeBasicView(v: BasicView) {
  try { settings.set(BASIC_VIEW_KEY, v); } catch { /* not kept */ }
}

// a frame with no color in it: a black and white look's tile. a toned
// look (sepia, say) has some, and counts as color
export function isMono(f: Frame): boolean {
  const px = f.pixels;
  let sum = 0;
  for (let i = 0; i < px.length; i += 4)
    sum += Math.max(Math.abs(px[i] - px[i + 1]), Math.abs(px[i + 1] - px[i + 2]), Math.abs(px[i] - px[i + 2]));
  return sum / (px.length / 4) < 2;
}
