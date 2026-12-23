// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import { AnalysisSpinnerIcon, PipetteIcon, PointPickIcon } from "./icons";
import { Pin, RotateCcw, WandSparkles } from "lucide-react";
import { Fragment, useEffect, useId, useRef, useState } from "react";
import { InstanceMenu, type InstanceChoice } from "./InstanceMenu";
import { PresetMenu, type LoadedPreset } from "./PresetMenu";
import { FamilySwitch, type FamilyOption } from "./FamilySwitch";
import { Chevron, Collapse } from "./Collapse";
import { Choice, Slider, Toggle } from "./Controls";
import { SegmentedControl } from "./SegmentedControl";
import { nameDefaultProfile } from "./negProfiles";
import { colorProfiles, wbPresets, type AdvancedState, type ColorProfiles, type ModulePresetChange } from "./session";
import type { ExposureInfoReply, ExposurePickReply, DtPreset, Instance, LiquifyState, ModuleInfo, ModuleSchema, RasterfileInfo, SchemaField, WbPreset } from "./commands";
import type { Session } from "./session";
import { satProtectFromTo, satProtectToFromTo, type Control, type Turn } from "./manifest";
import { FlipIcon, RotateIcon } from "./icons";
import { fieldPath, rgbPaths, type LayoutField, type ModuleLayout } from "./advancedLayout";
import { ILLUM_CHROMA_HARD_MAX, ILLUM_CHROMA_STEP, ILLUM_HUE_MAX, illuminantChromaTrack, illuminantChromaTrackMax, illuminantHueTrack, lchToXy, snapIlluminantChroma, xyYToLch } from "./channelmixerrgb";
import { getHarmonyNodes, rybHueTrack, rybToUcs, ucsHueToCss, ucsToRyb } from "./colorharmonizer";
import { hslToRgb, rgbToHsl } from "./hsl";
import { ColorCorrectionGrid } from "./ColorCorrectionGrid";
import { LowlightCurve } from "./LowlightCurve";
import { ColorWheel } from "./ColorWheel";
import { ModuleCurves, type PickedCurveSample } from "./ModuleCurves";
import { ModuleLevels } from "./ModuleLevels";
import { ModulePatches } from "./ModulePatches";
import { ColorBalanceHueSat, ColorBalanceOptimizers, ColorControlsChoice, PickButton, useColorBalanceTools } from "./ColorBalanceTools";
import type { LabRange } from "./colorbalance";
import { ModuleChecker } from "./ModuleChecker";
import { ModuleClusters } from "./ModuleClusters";
import { ModuleBands } from "./ModuleBands";
import { MonochromeFilter } from "./MonochromeFilter";
import { ToneEqualizerCurve } from "./ToneEqualizerCurve";
import { ColorBalanceRangeGraph } from "./ColorBalanceRangeGraph";
import { ColorEqualizerCurve } from "./ColorEqualizerCurve";
import { EQ_CHANNELS, eqPaths, type EqChannel } from "./colorequal";
import { ModuleGraph } from "./ModuleGraph";
import type { PickedSatSample } from "./SaturationCurve";
import { ModuleFile } from "./ModuleFile";
import { ModuleAlign } from "./ModuleAlign";
import { ModulePhoto } from "./ModulePhoto";
import { ModuleRasterFile } from "./ModuleRasterFile";
import { LiquifyControls } from "./LiquifyControls";
import type { LiquifyChangeHandler } from "./liquify";
import type { ImageEntry } from "./library";
import { graphFields } from "./graphMaps";
import { LensPicker } from "./LensPicker";
import { formatNumber, t as tr } from "./i18n";
import { fieldText } from "./fieldText";
import { FRAME_HEAD, renderFrame } from "./sharedFrames";

// Keep the reference lightness available when another photo is opened.
let lastExposureTarget = 50;

function exposureGray(lightness: number) {
  const l = Math.max(0, Math.min(100, lightness));
  const y = l > 8 ? ((l + 16) / 116) ** 3 : l / 903.3;
  const srgb = y <= 0.0031308 ? 12.92 * y : 1.055 * y ** (1 / 2.4) - 0.055;
  const gray = Math.round(255 * srgb);
  return `rgb(${gray}, ${gray}, ${gray})`;
}

// The three configurations from the pinned agx.c primaries reset menu.
function agxPrimaries(preset: number): Record<string, number> {
  const blender = preset === 0, smooth = preset === 1;
  const red = blender ? 0.03540329 : smooth ? 2 * Math.PI / 180 : 0;
  const green = blender ? -0.02108586 : smooth ? -Math.PI / 180 : 0;
  const blue = blender ? -0.06305724 : smooth ? -3 * Math.PI / 180 : 0;
  return {
    disable_primaries_adjustments: 0, completely_reverse_primaries: 0,
    base_primaries: smooth ? 1 : 2,
    red_inset: blender ? 0.29462451 : smooth ? 0.1 : 0,
    green_inset: blender ? 0.25861925 : smooth ? 0.1 : 0,
    blue_inset: blender ? 0.14641371 : smooth ? 0.15 : 0,
    red_rotation: red, green_rotation: green, blue_rotation: blue,
    master_outset_ratio: smooth ? 0 : 1, master_unrotation_ratio: blender ? 0 : 1,
    red_outset: blender ? 0.290776401758 : smooth ? 0.1 : 0,
    green_outset: blender ? 0.263155400753 : smooth ? 0.1 : 0,
    blue_outset: blender ? 0.045810721815 : smooth ? 0.15 : 0,
    red_unrotation: red, green_unrotation: green, blue_unrotation: blue,
  };
}

function AgxCurve({ photo, revision, params, read }: {
  photo: object | null | undefined; revision: number; params: AdvancedState["params"];
  read: () => Promise<ModuleInfo | null>;
}) {
  const [result, setResult] = useState<{ photo: typeof photo; samples: number[]; info: Record<string, number> } | null>(null);
  const reader = useRef(read);
  reader.current = read;
  useEffect(() => {
    let live = true;
    void reader.current().then((reply) => {
      if (live && reply?.agx_curve && reply.agx_curve_info)
        setResult({ photo, samples: reply.agx_curve, info: reply.agx_curve_info });
    }).catch(() => {});
    return () => { live = false; };
  }, [photo, revision, params]);
  const current = result?.photo === photo ? result : null;
  const samples = current?.samples ?? [];
  const info = current?.info;
  const width = 224, height = 112;
  const x = (value: number) => 32 + value * width;
  const y = (value: number) => 4 + height * (1 - value);
  const points = samples.map((value, i) => `${x(i / (samples.length - 1))},${y(value)}`);
  const guides = [0.18 / 16, 0.18 / 8, 0.18 / 4, 0.18 / 2, 0.18, 0.36, 0.72, 1];
  return <svg className="curve agx-curve" viewBox="0 0 256 132" role="img" data-curve="agx"
    aria-label={tr("darktable.tone.mapping.curve.ed0e6b4b47")}>
    <path className="grid" d="M32 116L256 4 M88 4V116 M144 4V116 M200 4V116" />
    {info && guides.map((guide) => {
      const position = y(guide ** (1 / info.gamma));
      return <g key={guide}>
        <line className="grid" x1="32" x2="256" y1={position} y2={position} />
        <text x="28" y={position + 3} textAnchor="end" fontSize="9" fill="var(--text)">{formatNumber(guide, { style: "percent", maximumFractionDigits: 0 })}</text>
      </g>;
    })}
    {points.length > 1 && <polyline data-agx-curve fill="none" stroke="var(--text)" strokeWidth="2" points={points.join(" ")} />}
    {!!info?.toe_warning && <polyline fill="none" stroke="var(--warn)" strokeWidth="2" points={points.slice(0, Math.ceil(info.toe_x * (points.length - 1)) + 1).join(" ")} />}
    {!!info?.shoulder_warning && <polyline fill="none" stroke="var(--warn)" strokeWidth="2" points={points.slice(Math.floor(info.shoulder_x * (points.length - 1))).join(" ")} />}
    {info && ["toe", "pivot", "shoulder"].map((point) => <circle key={point} cx={x(info[`${point}_x`])} cy={y(info[`${point}_y`])} r="3" fill="var(--text)" />)}
    <text x="32" y="129" fontSize="10" fill="var(--text)">{formatNumber(params.range_black_relative_ev, { maximumFractionDigits: 1 })} EV</text>
    <text x="256" y="129" textAnchor="end" fontSize="10" fill="var(--text)">{formatNumber(params.range_white_relative_ev, { maximumFractionDigits: 1 })} EV</text>
  </svg>;
}

const FILMIC_VIEWS = [
  "darktable.look.only.daeb43136f",
  "darktable.look.mapping.lin.e1c5d4fe1f",
  "darktable.look.mapping.log.a5eecef87f",
  "darktable.dynamic.range.mapping.6f6612a2bd",
] as const;

type FilmicGraphData = { samples: number[]; mapping: number[]; saturation: number[]; ranges: number[]; info: number[] };

// Keep the labels in their tick order, with space for both neighbors.
// Their leader lines preserve the exact tick positions if labels need moving.
function filmicLabelPositions(positions: number[], widths: number[], min: number, max: number) {
  const centers = positions.map((position, index) => Math.max(min + widths[index] / 2, position));
  for (let index = 1; index < centers.length; index++)
    centers[index] = Math.max(centers[index], centers[index - 1] + (widths[index - 1] + widths[index]) / 2 + 3);
  const last = centers.length - 1;
  centers[last] = Math.min(centers[last], max - widths[last] / 2);
  for (let index = last - 1; index >= 0; index--)
    centers[index] = Math.min(centers[index], centers[index + 1] - (widths[index + 1] + widths[index]) / 2 - 3);
  return centers;
}

function filmicTickLabels(values: number[], positions: number[], unit: string, min = 4, max = 252) {
  const text = values.map(value => `${formatNumber(value, { maximumFractionDigits: 1 })}${unit}`);
  // An allowance of seven graph units per character is wider than the
  // numeric glyphs at 9px, including localized digits and percent signs.
  const centers = filmicLabelPositions(positions, text.map(label => Array.from(label).length * 7), min, max);
  return text.map((label, index) => ({ label, center: centers[index], tick: positions[index] }));
}

function FilmicRangeGraph({ data, params, labels }: {
  data: FilmicGraphData; params: AdvancedState["params"]; labels: boolean;
}) {
  const arrow = useId();
  const sceneBlack = params.black_point_source, sceneWhite = params.white_point_source;
  const grey = Math.max(0.001, params.grey_point_target);
  const white = Math.max(grey, params.white_point_target);
  const displayDR = 12 + Math.log2(white / 100);
  const displayWhite = Math.log2(white / grey);
  const displayLow = displayDR - displayWhite;
  const displayBlack = Math.max(Math.log2(params.black_point_target / grey),
    -11.685887601778058 + displayWhite - Math.log2(white / 100));
  const right = Math.ceil(Math.max(displayWhite, sceneWhite));
  const left = Math.ceil(Math.max(displayLow, -sceneBlack));
  const unit = 216 / Math.max(1, left + right);
  const x = (ev: number) => 32 + (left + ev) * unit;
  const dr = sceneWhite - sceneBlack;
  const map = (value: number) => Math.min(displayWhite, Math.max(displayBlack, value));
  const displayNode = (index: number) => map(Math.log2(Math.max(data.info[index + 1], data.info[10]) ** data.info[6] / (grey / 100)));
  const sceneNode = (index: number) => sceneBlack + data.info[index] * dr;
  const displayZones = Array.from({ length: Math.max(0, Math.ceil(displayDR)) }, (_, i) => i);
  const sceneZones = Array.from({ length: Math.max(0, Math.ceil(sceneWhite) - Math.floor(sceneBlack)) }, (_, i) => i + Math.floor(sceneBlack));
  const shade = (value: number) => {
    const level = Math.round(Math.min(1, Math.max(0, value)) * 255);
    return `rgb(${level},${level},${level})`;
  };
  const ticks = [
    { y: 18, bar: 24, end: 20, labels: filmicTickLabels(
      [params.black_point_target, grey, white], [displayBlack, 0, displayWhite].map(x), "%") },
    { y: 128, bar: 114, end: 119, labels: filmicTickLabels(
      [sceneBlack, 0, sceneWhite], [sceneBlack, 0, sceneWhite].map(x), " EV") },
  ];
  return <svg className="curve agx-curve" viewBox="0 0 256 132" role="img" data-curve="filmicrgb" data-view="ranges"
    aria-label={tr(FILMIC_VIEWS[3])}>
    <defs><marker id={arrow} viewBox="0 0 6 6" refX="5" refY="3" markerWidth="5" markerHeight="5" orient="auto">
      <path d="M0 0L6 3L0 6Z" fill="var(--text)" />
    </marker></defs>
    <polygon fill="var(--text)" opacity=".10" points={`${x(sceneNode(0))},98 ${x(sceneNode(4))},98 ${x(displayNode(4))},40 ${x(displayNode(0))},40`} />
    {displayZones.map(i => <rect key={i} x={x(-displayLow + i)} y={24} width={unit} height={16}
      fill={shade((2 ** (-11 + i)) ** (1 / 2.4))} stroke="var(--warn)" strokeWidth=".5" />)}
    {sceneZones.map(ev => <rect key={ev} x={x(ev)} y={98} width={unit} height={16}
      fill={shade((0.1845 * 2 ** ev) ** (1 / 2.4))} stroke="var(--warn)" strokeWidth=".5" />)}
    {sceneZones.filter(ev => ev > sceneBlack && ev < sceneWhite && ev >= -16 && ev <= 16).map(ev => (
      <line key={ev} x1={x(ev)} y1={98} x2={x(map(data.ranges[ev + 16]))} y2={40}
        stroke="var(--text)" opacity=".7" strokeWidth={ev === 0 ? 1.5 : .7} markerEnd={`url(#${arrow})`} />
    ))}
    {[[sceneBlack, displayBlack], [sceneWhite, displayWhite]].map(([from, to]) => (
      <line key={from} x1={x(from)} y1={98} x2={x(to)} y2={40}
        stroke="var(--text)" strokeWidth="1.5" markerEnd={`url(#${arrow})`} />
    ))}
    {labels && <>
      <text x="4" y="34" fontSize="8" fill="var(--text)">{tr("darktable.display.dfbb889cf1")}</text>
      <text x="4" y="108" fontSize="8" fill="var(--text)">{tr("darktable.scene.4f48f7207c")}</text>
      {ticks.flatMap(({ y, bar, end, labels }) => labels.map(({ label, center, tick }, index) =>
        <g key={`${y}:${index}`}>
          <line x1={tick} y1={bar} x2={center} y2={end} stroke="var(--text)" strokeWidth=".6" opacity=".65" />
          <text x={center} y={y} fontSize="9" textAnchor="middle" fill="var(--text)">{label}</text>
        </g>))}
    </>}
  </svg>;
}

function FilmicCurve({ photo, revision, params, read }: {
  photo: object | null | undefined; revision: number; params: AdvancedState["params"];
  read: () => Promise<ModuleInfo | null>;
}) {
  const [result, setResult] = useState<{ photo: typeof photo; data: FilmicGraphData } | null>(null);
  const [view, setView] = useState(0);
  const [labels, setLabels] = useState(true);
  const clip = useId();
  const reader = useRef(read);
  reader.current = read;
  useEffect(() => {
    let live = true;
    void reader.current().then((reply) => {
      if (live && reply?.filmic_curve && reply.filmic_curve_info && reply.filmic_mapping
        && reply.filmic_saturation && reply.filmic_ranges)
        setResult({ photo, data: { samples: reply.filmic_curve, mapping: reply.filmic_mapping,
          saturation: reply.filmic_saturation, ranges: reply.filmic_ranges, info: reply.filmic_curve_info } });
    }).catch(() => {});
    return () => { live = false; };
  }, [photo, revision, params]);
  const data = result?.photo === photo ? result?.data : undefined;
  const x = (value: number) => 32 + 220 * value;
  const y = (value: number) => 4 + 112 * (1 - value);
  const logAxis = (value: number) => Math.log1p(Math.max(0, value) * 19) / Math.log(20);
  const axis = (value: number) => view === 2 ? logAxis(value) : value;
  const source = (value: number) => view === 0 ? value : axis(params.grey_point_source / 100
    * 2 ** (params.black_point_source + value * (params.white_point_source - params.black_point_source)));
  const output = (value: number) => view === 0 ? value : axis(Math.max(0, value) ** (data?.info[6] ?? 1));
  const samples = view === 0 ? data?.samples : data?.mapping;
  const points = samples?.map((value, index) => {
    const step = index / (samples.length - 1);
    return `${x(view === 0 ? step : axis(step ** 2.4))},${y(view === 0 ? value : axis(value))}`;
  });
  const saturation = data?.info[9] ? data.saturation.map((value, index, values) =>
    `${x(source(index / (values.length - 1)))},${y(value)}`).join(" ") : undefined;
  const highlights = data && view === 0 ? [data.info[7], data.info[8]] : data && [output(data.info[7]), output(data.info[8])];
  const lookTicks = data && view === 0
    ? filmicTickLabels([params.black_point_source, 0, params.white_point_source], [0, data.info[2], 1].map(x), " EV")
    : undefined;
  const lookTargets = data && view === 0 ? [
    { value: params.white_point_target, tick: y(data.info[8]) },
    { value: params.grey_point_target, tick: y(data.info[3]) },
    { value: params.black_point_target, tick: y(data.info[7]) },
  ] : undefined;
  const lookTargetPositions = lookTargets && filmicLabelPositions(lookTargets.map(target => target.tick), [8, 8, 8], 3, 120);
  return <>
    <Choice control={{ id: "adv:filmic-graph-view", label: tr("darktable.tone.mapping.curve.ed0e6b4b47"),
      min: 0, max: 3, step: 1, format: formatNumber, menu: true,
      options: FILMIC_VIEWS.map((key, index) => [tr(key), index]) }}
      value={view} neutral={0} disabled={false} values={params} onChange={setView} />
    {view === 3 && data ? <FilmicRangeGraph data={data} params={params} labels={labels} /> :
      <svg className="curve agx-curve" viewBox="0 0 256 132" role="img" data-curve="filmicrgb" data-view={view}
        aria-label={tr(FILMIC_VIEWS[view])}>
        <defs><clipPath id={clip}><rect x="32" y="4" width="220" height="112" /></clipPath></defs>
        <path className="grid" d="M32 116L252 4" />
        {[.25, .5, .75].map(value => <path key={value} className="grid"
          d={`M${x(axis(value))} 4V116 M32 ${y(axis(value))}H252`} />)}
        <g clipPath={`url(#${clip})`}>
          {highlights && <path className="grid" strokeDasharray="2 2" d={`M32 ${y(highlights[0])}H252 M32 ${y(highlights[1])}H252`} />}
          {saturation && <polyline fill="none" stroke="var(--text)" opacity=".45" strokeWidth="1.5" points={saturation} />}
          {points && <polyline fill="none" stroke="var(--text)" strokeWidth="2" points={points.join(" ")} />}
          {points && samples && highlights && samples.slice(1).map((value, index) => {
            const ordinate = view === 0 ? value : axis(value);
            return ordinate < highlights[0] - 1e-5 || ordinate > highlights[1] + 1e-5
              ? <polyline key={index} fill="none" stroke="var(--warn)" strokeWidth="2" points={`${points[index]} ${points[index + 1]}`} />
              : null;
          })}
          {data && [[0, data.info[7]], [1, data.info[8]]].map(([value, target]) => <circle key={value}
            cx={x(source(value))} cy={y(output(target))} r="3" fill="var(--text)" />)}
          {data && [0, 2, 4].map(index => <circle key={index}
            cx={x(source(data.info[index]))} cy={y(output(data.info[index + 1]))} r={index === 2 ? 4 : 3}
            fill={index === 2 ? "var(--warn)" : "var(--text)"} />)}
        </g>
        {labels && <>
          {lookTicks && lookTargets && lookTargetPositions ? <>
            {lookTicks.map(({ label, center, tick }, index) => <g key={index}>
              <line x1={tick} y1="116" x2={center} y2="120" stroke="var(--text)" strokeWidth=".6" opacity=".65" />
              <text x={center} y="129" textAnchor="middle" fontSize="9" fill="var(--text)">{label}</text>
            </g>)}
            {lookTargets.map(({ value, tick }, index) => <g key={index}>
              <line x1="32" y1={tick} x2="30" y2={lookTargetPositions[index]} stroke="var(--text)" strokeWidth=".6" opacity=".65" />
              <text x="28" y={lookTargetPositions[index] + 3} textAnchor="end" fontSize="8" fill="var(--text)">
                {formatNumber(value, { maximumFractionDigits: 0 })}%</text>
            </g>)}
          </> : <>
            <text x="32" y="129" fontSize="10" fill="var(--text)">{formatNumber(0)}%</text>
            <text x="252" y="129" textAnchor="end" fontSize="10" fill="var(--text)">{formatNumber(100)}%</text>
            {[0, .5, 1].map(value => <text key={value} x="29" y={Math.max(9, y(axis(value)) + 3)} textAnchor="end" fontSize="8" fill="var(--text)">
              {formatNumber(value * 100)}%</text>)}
          </>}
        </>}
      </svg>}
    <Toggle control={{ id: "adv:filmic-graph-labels", label: tr("darktable.toggle.axis.labels.and.values.display.c8159b3383"),
      min: 0, max: 1, step: 1, format: formatNumber }} value={Number(labels)}
      neutral={1} disabled={false} values={params} onChange={value => setLabels(value === 1)} />
  </>;
}

function FilmicMaskPreview({ photo, revision, params, read }: {
  photo: object | null | undefined; revision: number; params: AdvancedState["params"];
  read: () => Promise<ArrayBuffer | null>;
}) {
  const label = tr("darktable.display.highlight.reconstruction.mask.29aa1de312");
  const [shown, setShown] = useState(false);
  return <>
    <Toggle control={{ id: "adv:filmic-mask-preview", label, min: 0, max: 1, step: 1, format: formatNumber }}
      value={Number(shown)} neutral={0} disabled={false} values={params} onChange={value => setShown(value === 1)} />
    {shown && <ModuleMaskImage kind="filmicrgb" photo={photo} revision={revision} params={params}
      mode={1} read={read} label={label} failed={tr("fields.filmic.previewFailed")} />}
  </>;
}

function RetouchShapes({ count, state, onFields }: {
  count: number;
  state: AdvancedState;
  onFields: (edit: Record<string, number>, coalesce: boolean, id: string) => void;
}) {
  const shapes = Object.entries(state.params).filter(([field]) => field.startsWith("shape_scale:"));
  const options: [string, number][] = [[tr("fields.retouch.original"), 0]];
  for (let scale = 1; scale <= count; scale++) options.push([formatNumber(scale), scale]);
  if (count > 0) options.push([tr("fields.retouch.residual"), count + 1]);
  return shapes.map(([field, scale], index) => {
    const choices: [string, number][] = scale > (count ? count + 1 : 0)
      ? [...options, [tr("fields.retouch.inactiveScale", { scale: formatNumber(scale) }), scale]]
      : options;
    return <Choice key={field} control={{
      id: `adv:${field}`, label: tr("fields.retouch.shapeNumber", { number: formatNumber(index + 1) }),
      menu: true, options: choices, min: 0, max: 16, step: 1, format: formatNumber,
    }} value={scale} neutral={0} disabled={!state.enabled || choices.length === 1} values={state.params}
      onChange={(value) => onFields({ [field]: value }, false, `${field}:${performance.now()}`)} />;
  });
}

function RetouchPreview({ count, priority, photo, params, settle }: {
  count: number;
  priority: number;
  photo: object | null | undefined;
  params: AdvancedState["params"];
  settle: () => Promise<void>;
}) {
  const [selection, setSelection] = useState(1);
  const [shown, setShown] = useState(false);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const canvas = useRef<HTMLCanvasElement>(null);
  const wait = useRef(settle);
  wait.current = settle;
  const scale = Math.min(selection, count + 1);
  useEffect(() => {
    if (!shown) return;
    let live = true;
    setStatus("loading");
    void (async () => {
      await wait.current();
      if (!live) return;
      const frame = await renderFrame({ width: 960, height: 960, wavelet: { priority, scale } });
      const node = canvas.current;
      if (!live || !node) return;
      const header = new DataView(frame);
      node.width = header.getUint32(0, true);
      node.height = header.getUint32(4, true);
      node.getContext("2d")?.putImageData(
        new ImageData(new Uint8ClampedArray(frame, FRAME_HEAD), node.width, node.height), 0, 0);
      setStatus("ready");
    })().catch(() => { if (live) setStatus("failed"); });
    return () => { live = false; };
  }, [shown, scale, priority, photo, params]);
  const options: [string, number][] = Array.from({ length: count }, (_, i) => [formatNumber(i + 1), i + 1]);
  options.push([tr("fields.retouch.residual"), count + 1]);
  return (
    <>
      <Toggle control={{ id: "adv:wavelet-preview", label: tr("fields.retouch.preview"),
        min: 0, max: 1, step: 1, format: formatNumber }} value={Number(shown)}
        neutral={0} disabled={false} values={params} onChange={(value) => setShown(value === 1)} />
      {shown && <>
        <Choice control={{ id: "adv:wavelet-scale", label: tr("fields.retouch.layer"), menu: true, options,
          min: 1, max: count + 1, step: 1, format: formatNumber }} value={scale}
          neutral={1} disabled={false} values={params} onChange={setSelection} />
        {status !== "ready" && <div role="status">
          {tr(status === "loading" ? "library.culling.loading" : "fields.retouch.previewFailed")}
        </div>}
        <canvas ref={canvas} hidden={status !== "ready"} className="retouch-wavelet-preview"
                aria-label={tr("fields.retouch.preview")} />
      </>}
    </>
  );
}

// contrastntexture.c show_details_callback: the mask button's band for a slider
const CONTRAST_BANDS: Readonly<Record<string, number>> = { gain_coarse: 0, gain_medium: 1, gain_fine: 2, base_detail_level: 3 };
const CONTRAST_PREVIEW = [
  "preview the size of the coarse details to adjust.",
  "preview the size of the medium details to adjust.",
  "preview the size of the fine details to adjust.",
  "preview the low pass filter result used for shadows(blue)/highlights(yellow).",
];

function ModuleMaskImage({ photo, revision, params, mode, read, label, failed, kind }: {
  photo: object | null | undefined;
  revision: number;
  params: AdvancedState["params"];
  mode: number;
  read: (mode: number) => Promise<ArrayBuffer | null>;
  label: string;
  failed: string;
  kind: "toneequal" | "colorequal" | "colorbalancergb" | "filmicrgb" | "colorzones" | "satcurvergb" | "contrastntexture";
}) {
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const canvas = useRef<HTMLCanvasElement>(null);
  const reader = useRef(read);
  reader.current = read;
  useEffect(() => {
    let live = true;
    setStatus("loading");
    void reader.current(mode).then((frame) => {
      if (!live) return;
      const node = canvas.current;
      if (!frame || !node) { setStatus("failed"); return; }
      const header = new DataView(frame);
      node.width = header.getUint32(0, true);
      node.height = header.getUint32(4, true);
      node.getContext("2d")?.putImageData(
        new ImageData(new Uint8ClampedArray(frame, FRAME_HEAD), node.width, node.height), 0, 0);
      setStatus("ready");
    }).catch(() => { if (live) setStatus("failed"); });
    return () => { live = false; };
  }, [mode, photo, revision, params]);
  return <>
    {status !== "ready" && <div role="status">{status === "loading" ? tr("library.culling.loading") : failed}</div>}
    <canvas ref={canvas} hidden={status !== "ready"} className="tone-mask-preview"
      data-module-mask={kind} data-mode={mode} aria-label={label} />
  </>;
}

function SatcurveMaskPreview({ photo, revision, params, enabled, read }: {
  photo: object | null | undefined;
  revision: number;
  params: AdvancedState["params"];
  enabled: boolean;
  read: () => Promise<ArrayBuffer | null>;
}) {
  const label = tr("darktable.display.saturation.mask.7241bdab1d");
  const [shown, setShown] = useState(false);
  return <>
    <Toggle control={{ id: "adv:satcurvergb-mask-preview", label, min: 0, max: 1, step: 1, format: formatNumber }}
      value={Number(shown)} neutral={0} disabled={!enabled} values={params} onChange={(value) => setShown(value === 1)} />
    {shown && enabled && <ModuleMaskImage kind="satcurvergb" photo={photo} revision={revision} params={params}
      mode={1} read={read} label={label} failed={tr("fields.satcurve.previewFailed")} />}
  </>;
}

function ToneMaskPreview({ photo, revision, params, read }: {
  photo: object | null | undefined;
  revision: number;
  params: AdvancedState["params"];
  read: () => Promise<ArrayBuffer | null>;
}) {
  const label = tr("darktable.display.exposure.mask.b475b4c813");
  const [shown, setShown] = useState(false);
  return <>
    <Toggle control={{ id: "adv:tone-mask-preview", label, min: 0, max: 1, step: 1, format: formatNumber }}
      value={Number(shown)} neutral={0} disabled={false} values={params} onChange={(value) => setShown(value === 1)} />
    {shown && <ModuleMaskImage kind="toneequal" photo={photo} revision={revision} params={params}
      mode={1} read={read} label={label} failed={tr("fields.toneequal.previewFailed")} />}
  </>;
}

function ColorMaskPreview({ photo, revision, params, read, channel }: {
  photo: object | null | undefined;
  revision: number;
  params: AdvancedState["params"];
  read: (mode: number) => Promise<ArrayBuffer | null>;
  channel: EqChannel;
}) {
  const [selection, setSelection] = useState<"effect" | "weight" | null>(null);
  const labels = {
    effect: tr("fields.colorequal.previewEffect"),
    weight: tr("fields.colorequal.previewWeight"),
  };
  const channelMode = { Hue: 1, Saturation: 2, Brightness: 3 }[channel];
  const mode = channelMode + (selection === "weight" ? 4 : 0);
  return <>
    {(["weight", "effect"] as const).map((kind) => (
      <Toggle key={kind} control={{ id: `adv:color-mask-${kind}`, label: labels[kind],
        min: 0, max: 1, step: 1, format: formatNumber }} value={Number(selection === kind)}
        neutral={0} disabled={false} values={params} onChange={(value) => setSelection(value ? kind : null)} />
    ))}
    {selection && <ModuleMaskImage key={mode} kind="colorequal" photo={photo} revision={revision}
      params={params} mode={mode} read={read} label={labels[selection]} failed={tr("fields.colorequal.previewFailed")} />}
  </>;
}

const LEVEL_PICK_LABELS: Readonly<Partial<Record<string, string>>> = {
  grey_point_source: "darktable.pick.medium.gray.point.from.image.3e61cf5e80",
  black_point_source: "darktable.pick.the.black.point.8e5d1fc7f2",
  white_point_source: "darktable.pick.the.white.point.da34029c10",
  range_black_relative_ev: "darktable.pick.the.black.point.8e5d1fc7f2",
  range_white_relative_ev: "darktable.pick.the.white.point.da34029c10",
  curve_pivot_x: "fields.agx.pickPivot",
  curve_pivot_y_linear_output: "fields.agx.pickPivotAndOutput",
  global_H: "fields.colorbalance.pickOppositeColor",
  shadows_H: "fields.colorbalance.pickOppositeColor",
  midtones_H: "fields.colorbalance.pickOppositeColor",
  highlights_H: "fields.colorbalance.pickOppositeColor",
  white_fulcrum: "darktable.pick.white.point.from.image.6b8c1bd408",
  grey_fulcrum: "darktable.pick.medium.gray.point.from.image.3e61cf5e80",
  white_level: "fields.colorequal.pickWhiteLevel",
  grey_point: "darktable.pick.medium.gray.point.from.image.3e61cf5e80",
  shadows_range: "darktable.pick.black.point.from.image.e93035c094",
  dynamic_range: "darktable.pick.white.point.from.image.6b8c1bd408",
};

// the point pickers carry a dot of the tone they pick on the pipette; the
// rest (pivot, opposite color) keep the plain pipette
const POINT_PICK_TONES: Readonly<Partial<Record<string, "black" | "gray" | "white">>> = {
  black_point_source: "black", range_black_relative_ev: "black", shadows_range: "black",
  grey_point_source: "gray", grey_fulcrum: "gray", grey_point: "gray",
  white_point_source: "white", range_white_relative_ev: "white", white_fulcrum: "white",
  white_level: "white", dynamic_range: "white",
};

function ModuleAutoButton<T>({ run, apply, disabled, label, id }: {
  run: () => Promise<T | null>;
  apply: (value: T) => void;
  label: string;
  id: string;
  disabled: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<symbol | null>(null);
  useEffect(() => () => { request.current = null; }, []);

  const auto = async () => {
    if (request.current) return;
    const token = Symbol();
    request.current = token;
    setPending(true);
    setError(null);
    try {
      const result = await run();
      if (request.current === token && result !== null) apply(result);
    } catch (reason) {
      if (request.current === token) setError(tr("app.status.autoError", { error: String(reason) }));
    } finally {
      if (request.current === token) {
        request.current = null;
        setPending(false);
      }
    }
  };

  return (
    <>
      <button type="button" className="btn module-action-btn" data-control-id={id}
              disabled={disabled || pending} aria-busy={pending}
              title={pending ? tr("app.status.working") : label}
              aria-label={pending ? tr("app.status.working") : label}
              onClick={() => void auto()}>
        {pending ? <AnalysisSpinnerIcon /> : <WandSparkles size={16} strokeWidth={1.8} />}
      </button>
      {error && <div role="status">{error}</div>}
    </>
  );
}

// the card's fields as the controls the rest of the app draws
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// the engine's own fields, which no introspection schema lists: white
// balance's temperature and tint, in temperature.c's limits (wb.c)
const ENGINE_FIELDS: Record<string, SchemaField> = {
  temp_k: { path: "temp_k", type: "float", min: 1901, max: 25000 },
  tint: { path: "tint", type: "float", min: 0.135, max: 2.326 },
  wb_setting: { path: "wb_setting", type: "int", min: 0, max: 255 },
  wb_tune: { path: "wb_tune", type: "int", min: -100, max: 100 },
};

// a GtkColorButton's RGBA is the three floats as they are (borders.c
// _colorpick_color_set), the button's 8-bit hex being value * 255 rounded
// what temperature.c's _update_controls_lock greys while color calibration
// adapts from its own illuminant
const WB_LOCKED_FIELDS = new Set(["wb_tune", "temp_k", "tint", "red", "green", "blue", "various"]);

const startWbPick = (photo?: object | null) => (photo as { onWbAreaPick?: (() => void) | null } | null | undefined)?.onWbAreaPick?.();

const toHex = (v: number[]) => "#" + v.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, "0")).join("");
const fromHex = (h: string): [number, number, number] => {
  const channel = (start: number) => parseInt(h.slice(start, start + 2), 16) / 255;
  return [channel(1), channel(3), channel(5)];
};

type ReadColorBalanceMask = (settings: Parameters<Session["colorBalanceMask"]>[1]) => Promise<ArrayBuffer | null>;

function ColorBalanceMask({ photo, revision, params, read }: {
  photo: object | null | undefined;
  revision: number;
  params: AdvancedState["params"];
  read: ReadColorBalanceMask;
}) {
  const [mode, setMode] = useState(0);
  const [checker1, setChecker1] = useState<[number, number, number]>([1, 1, 1]);
  const [checker2, setChecker2] = useState<[number, number, number]>([0.18, 0.18, 0.18]);
  const [checkerSize, setCheckerSize] = useState(8);
  const label = tr("fields.colorbalancergb.maskPreview");
  const labels = [tr("prefs.off"), tr("fields.text.shadows.2a19bd"), tr("fields.text.midtones.0368b3"),
    tr("fields.text.highlights.6e5178")];
  return <>
    <Choice control={{ id: "adv:color-balance-mask", label, menu: true,
      options: labels.map((text, value) => [text, value]), min: 0, max: 3, step: 1, format: formatNumber }}
      value={mode} neutral={0} disabled={false} values={params} onChange={setMode} />
    {mode !== 0 && <>
      {([
        [1, tr("fields.colorbalancergb.checkerColor1"), checker1, setChecker1],
        [2, tr("fields.colorbalancergb.checkerColor2"), checker2, setChecker2],
      ] as const).map(([id, colorLabel, color, setColor]) => (
        <label key={id} className="choice-row" data-control-id={`adv:color-balance-checker-${id}`}>
          <span>{colorLabel}</span>
          <input className="color-pick" type="color" value={toHex(color)}
            onChange={(e) => setColor(fromHex(e.currentTarget.value))} />
        </label>
      ))}
      <Slider control={{ id: "adv:color-balance-checker-size", label: tr("fields.colorbalancergb.checkerSize"),
        min: 2, max: 32, step: 1, format: (value) => `${formatNumber(value)} ${tr("darktable.px.6ee2cc105a")}` }}
        value={checkerSize} neutral={8} disabled={false} values={params} onChange={setCheckerSize} />
      <ModuleMaskImage key={`${mode}:${checkerSize}:${checker1}:${checker2}`} kind="colorbalancergb"
        photo={photo} revision={revision} params={params} mode={mode}
        read={() => read({ mode, checker1, checker2, checkerSize })}
        label={`${label} · ${labels[mode]}`} failed={tr("fields.colorbalancergb.maskPreviewFailed")} />
    </>}
  </>;
}

// the schema entry of a layout path: an array element ("red[2]") takes its
// array's type, range and that element's default
export function schemaField(fields: Map<string, SchemaField>, path: string): SchemaField | undefined {
  const direct = fields.get(path);
  if (direct) return direct;
  if (path in ENGINE_FIELDS) return ENGINE_FIELDS[path];
  const a = fields.get(fieldPath(path)), k = Number(/\[(\d+)\]$/.exec(path)?.[1]);
  if (!a || a.type !== "array" || !a.element || Number.isNaN(k)) return undefined;
  return { ...a, path, type: a.element, default: a.defaults?.[k] ?? null, dims: null, defaults: null };
}

export function fieldControl(f: SchemaField, l: LayoutField, value: number): Control {
  // as dt_bauhaus_slider_set_format: a "%" slider over a small range shows
  // the value times 100, two digits fewer. `digits` is the shown precision
  const percent = l.unit === "%" && Math.abs(f.max ?? Infinity) <= 10;
  const factor = l.factor ?? (percent ? 100 : 1), offset = l.offset ?? 0;
  const digits = l.digits ?? (f.type === "int" || percent ? 0 : 2);
  const hard: [number, number] = [f.min ?? -Infinity, f.max ?? Infinity];
  const soft = l.soft ?? [Math.max(hard[0], -1e6), Math.min(hard[1], 1e6)];
  // a value past the soft range stays reachable and shown, not clamped
  const min = Math.max(hard[0], Math.min(soft[0], value));
  const max = Math.min(hard[1], Math.max(soft[1], value));
  // darktable's formats put "%" and "°" right after the number
  const unit = l.unit ? (l.unit === "%" || l.unit === "°" ? l.unit : ` ${l.unit}`) : "";
  // digits count on the shown value, so the step is in shown units too
  const base = { id: `adv:${l.path}`, label: fieldText(l.label), min, max, step: 10 ** -digits / Math.abs(factor),
                 format: (v: number) => `${(v * factor + offset).toFixed(digits)}${unit}`, note: f.description ? fieldText(f.description) : undefined };
  if (f.type === "bool") return { ...base, kind: "toggle", min: 0, max: 1, step: 1 };
  if (l.choices) {
    const menu = l.menu ?? l.choices.length > 3;
    return { ...base, kind: "choice", min: 0, max: Math.max(...l.choices.map(([, v]) => v)), step: 1,
             options: l.choices, inline: menu, menu };
  }
  if (f.type === "enum") {
    const options = (f.values ?? []).filter((e) => !l.options || l.options.includes(e.value))
      .map((e): [string, number] => [fieldText(sentence(e.description || e.name)), e.value]);
    const menu = l.menu ?? options.length > 3;
    return { ...base, kind: "choice", min: 0, max: Math.max(...options.map(([, v]) => v)), step: 1,
             options, inline: menu, menu };
  }
  return { ...base, kind: "slider", typed: { factor, offset, min: hard[0], max: hard[1] }, ...(l.track ? { track: l.track } : {}) };
}

// `siblings` is how many instances of the module the group shows, `index`
// this one's place among them (pipe order); `fresh`, a card just added;
// `focus`, a number that changes each time the module search picks the card;
// `folds`, the group's hold of whether the card is open, else the card's own
export function ModuleCard({ folds, hidden, pinned, onTogglePin, maskOwned = false, loadedPresets, onLoadedPreset, simple = false, blockEnable = false, blockReason, instance, layout, schema, state, siblings, index, fresh, focus, family, photo, photos, onSettled, onRasterEdit, settle, wbInModule, wbLocked, trouble, onField, onFields, onEnabled, onReset, onInstance, loadPresets, importPreset, onPreset, onTurn, onAgxAuto, readAgxCurve, onFilmicAuto, readFilmicCurve, readFilmicMask, onAgxReadExposure, onToneequalAuto, toneequalRevision = 0, readToneequalHistogram, readToneequalMask, readColorequalMask, colorequalRevision = 0, readColorBalanceMask, colorBalanceRevision = 0, readColorzonesMask, readSatcurvergbMask, readSatHistogram, onProfilegammaAuto, onLevelPick, onRgbLevelsAuto, onRgbLevelsPick, onHuePick, onMonochromePick, readExposureInfo, onExposurePick, onHarmonizerAuto, onHarmonizerPick, onGraduatedndPick, onChannelmixerrgbPick, onSplittoningPick, onColorizePick, onBordersPick, onWatermarkPick, onTonecurvePick, onRgbcurvePick, onRgbcurveSetValues, onColorzonesPick, onSatcurvergbPick, onColorcheckerPick, onColorbalancePick, readContrastMask, onOpenChange, liquifyState, liquifyImageSize, onLiquifyChange }: {
  instance: Instance; layout: ModuleLayout; schema: ModuleSchema; state: AdvancedState;
  // hidden in Preferences > Modules, yet shown as the photo uses it
  hidden?: boolean;
  // pinned in Advanced mode: always shown on every applicable photo
  pinned?: boolean;
  onTogglePin?: () => void;
  // mask cards have a smaller instance action menu
  maskOwned?: boolean;
  // a Simple mask adjustment also writes this module instance
  simple?: boolean;
  // block turning the module on (e.g. tone mapper on an LDR photo), while
  // still allowing an already-enabled legacy instance to be switched off
  blockEnable?: boolean;
  blockReason?: string;
  siblings: number; index: number; fresh?: boolean; focus?: number;
  // `open`: the group's choice, null for none yet; `closed`: none yet means
  // folded, edited or not (Focus mode); `onFold`, the head's click (alt held)
  folds?: { open: boolean | null; closed: boolean; onFold: (open: boolean, alt: boolean) => void };
  // the open photo, which the lens picker lists lenses for
  photo?: object | null;
  // the photos of the folder being browsed, which Composite's photo is chosen from,
  // and a call to read the card's state back from the engine once its edits have
  // settled (the engine refuses a photo that composites this one)
  photos?: ImageEntry[]; onSettled?: () => void;
  onRasterEdit?: (action: "import" | "clear") => Promise<RasterfileInfo | null>;
  // a wait for the edits sent so far to reach the engine, before Color mapping's acquire reads the cluster count
  settle?: () => Promise<void>;
  // the white balance note: the photo's white balance is set by this module
  // with color calibration off (Session.wbInModule)
  wbInModule?: boolean;
  // color calibration sets the white balance (Session.wbLocked)
  wbLocked?: boolean;
  // darktable's warning on this module (Session.wbTrouble, catTrouble)
  trouble?: number;
  // the modules this card can switch to, when it is a shared card
  family?: { label: string; options: FamilyOption[]; onPick: (op: string) => void };
  onField: (path: string, value: number, coalesce: boolean) => void;
  // several fields as one edit (a wheel's hue and chroma)
  onFields: (edit: Record<string, number>, coalesce: boolean, id: string, gesture?: number) => void;
  onEnabled: (on: boolean) => void; onReset: () => void;
  onInstance: (c: InstanceChoice, name?: string) => void;
  loadPresets: (change?: ModulePresetChange) => Promise<DtPreset[]>;
  importPreset: (xml: string) => Promise<DtPreset[]>;
  onPreset: (name: string) => void;
  loadedPresets?: LoadedPreset[];
  onLoadedPreset?: (value: number) => void;
  onTurn?: (how: Turn) => void;
  onAgxAuto?: () => Promise<{ black_ev: number; white_ev: number } | null>;
  onHuePick?: (apply: (hue: [number, number, number] | null) => void) => void;
  onLevelPick?: (field: string) => void;
  onMonochromePick?: () => void;
  readExposureInfo?: () => Promise<ExposureInfoReply | null>;
  onExposurePick?: (target: number, apply: (reply: ExposurePickReply) => void) => void;
  onProfilegammaAuto?: () => Promise<{ grey_point: number; shadows_range: number; dynamic_range: number } | null>;
  onRgbLevelsAuto?: (channel: number) => Promise<Record<string, number> | null>;
  onRgbLevelsPick?: (channel: number, mode: number) => void;
  onFilmicAuto?: () => Promise<Record<string, number> | null>;
  readFilmicCurve?: () => Promise<ModuleInfo | null>;
  readFilmicMask?: () => Promise<ArrayBuffer | null>;
  readAgxCurve?: () => Promise<ModuleInfo | null>;
  onAgxReadExposure?: () => Promise<Record<string, number> | null>;
  toneequalRevision?: number;
  readToneequalHistogram?: () => Promise<number[] | null>;
  readToneequalMask?: () => Promise<ArrayBuffer | null>;
  readColorequalMask?: (mode: number) => Promise<ArrayBuffer | null>;
  colorequalRevision?: number;
  readColorBalanceMask?: ReadColorBalanceMask;
  colorBalanceRevision?: number;
  readColorzonesMask?: (mode: number) => Promise<ArrayBuffer | null>;
  readSatcurvergbMask?: () => Promise<ArrayBuffer | null>;
  readSatHistogram?: () => Promise<number[] | null>;
  // band: 0 coarse, 1 medium, 2 fine details, 3 the base detail level's low pass
  readContrastMask?: (band: number) => Promise<ArrayBuffer | null>;
  onColorcheckerPick?: (apply: (lab: [number, number, number] | null) => void) => void;
  onColorbalancePick?: (apply: (range: LabRange | null) => void) => void;
  onToneequalAuto?: (action: "exposure" | "contrast") => Promise<number | null>;
  onHarmonizerAuto?: () => Promise<{ rule: number; anchor_hue: number } | null>;
  onHarmonizerPick?: (field: string) => void;
  onGraduatedndPick?: () => void;
  onChannelmixerrgbPick?: () => void;
  onSplittoningPick?: (section: "shadow" | "highlight") => void;
  onColorizePick?: () => void;
  onBordersPick?: (field: "color" | "frame_color") => void;
  onWatermarkPick?: () => void;
  onTonecurvePick?: (apply: (picked: PickedCurveSample | null) => void) => void;
  onRgbcurvePick?: (apply: (picked: PickedCurveSample | null) => void) => void;
  onRgbcurveSetValues?: (channel: number) => void;
  onColorzonesPick?: (apply: (picked: PickedCurveSample | null) => void) => void;
  onSatcurvergbPick?: (apply: (picked: PickedSatSample | null) => void) => void;
  onOpenChange?: (open: boolean) => void;
  liquifyState?: LiquifyState | null;
  liquifyImageSize?: { w: number; h: number };
  onLiquifyChange?: LiquifyChangeHandler;
}) {
  const edited = instance.hand_edited || state.enabled !== instance.default_enabled;
  // folded unless edited or just added; the user's own fold wins after that
  const [fold, setFold] = useState<boolean | null>(fresh ? true : null);
  const [renaming, setRenaming] = useState(false);
  // Enter or Escape ends the rename once; the blur that follows does not
  const ended = useRef(false);
  const open = (folds ? folds.open : fold) ?? (folds?.closed ? false : edited);
  const setOpen = (v: boolean, alt = false) => { if (folds) folds.onFold(v, alt); else setFold(v); };
  const openCb = useRef(onOpenChange);
  openCb.current = onOpenChange;
  useEffect(() => {
    openCb.current?.(open);
    return () => { openCb.current?.(false); };
  }, [open]);
  const [exposureInfo, setExposureInfo] = useState<{ photo: typeof photo; info: ExposureInfoReply } | null>(null);
  const [exposureTarget, setExposureTarget] = useState(lastExposureTarget);
  const changeExposureTarget = (value: number) => {
    lastExposureTarget = value;
    setExposureTarget(value);
  };
  const [exposureMeasure, setExposureMeasure] = useState(false);
  const [exposureSample, setExposureSample] = useState<{ photo: typeof photo; lightness: number } | null>(null);
  const exposureReader = useRef(readExposureInfo);
  exposureReader.current = readExposureInfo;
  useEffect(() => {
    if (!open || !exposureReader.current) return;
    let live = true;
    void exposureReader.current().then((info) => {
      if (live && info) setExposureInfo({ photo, info });
    }).catch(() => {});
    return () => { live = false; };
  }, [open, photo, toneequalRevision, state.params, state.enabled]);
  const exposureReadout = exposureInfo?.photo === photo ? exposureInfo?.info : undefined;
  const pickExposure = () => {
    onExposurePick?.(exposureTarget, (reply) => {
      setExposureSample({ photo, lightness: reply.input_lightness });
      if (exposureMeasure) changeExposureTarget(Math.max(0, Math.min(100, reply.output_lightness)));
      else if (reply.exposure != null && reply.black != null)
        onFields({ exposure: reply.exposure, black: reply.black }, false, `exposure-pick:${performance.now()}`);
    });
  };
  const fields = new Map(schema.fields.map((f) => [f.path, f]));
  // the profile menus' choices, read again when a profile changes (an added
  // file shows up); the current one stays listed when it is not among them
  const roles = layout.fields.flatMap((l) => l.profiles ? [l.profiles] : []);
  const [profiles, setProfiles] = useState<ColorProfiles | null>(null);
  const shown = roles.map((r) => state.params[`${r}_profile`]).join();
  useEffect(() => {
    if (!roles.length) return;
    let live = true;
    colorProfiles().then((p) => { if (live) setProfiles(p); }).catch(() => {});
    return () => { live = false; };
  }, [shown]);   // eslint-disable-line react-hooks/exhaustive-deps
  const profileField = (l: LayoutField, value: number): [SchemaField, LayoutField] => {
    const all = (profiles?.[l.profiles!] ?? []).map(([name, n]) => [fieldText(name), n] as [string, number]);
    const list = nameDefaultProfile(all, profiles?.[`${l.profiles!}_default`], (profile) => tr("fields.module.defaultProfile", { profile }));
    const choices = list.some(([, v]) => v === value) ? list : [...list, [tr("fields.module.currentProfile"), value] as [string, number]];
    return [{ path: l.path, type: "int" }, { ...l, choices }];
  };
  // white balance's camera presets, once per photo (wb_presets: empty for a
  // photo without any); the card reads the setting and finetune from them
  const hasWb = layout.fields.some((l) => l.wb);
  const [wbList, setWbList] = useState<WbPreset[]>([]);
  useEffect(() => {
    if (!hasWb) return;
    let live = true;
    setWbList([]);
    wbPresets().then((r) => { if (live) setWbList(r.presets); }).catch(() => {});
    return () => { live = false; };
  }, [photo]);   // eslint-disable-line react-hooks/exhaustive-deps
  const wbCurrent = wbList.find((p) => p.value === state.params.wb_setting);
  const wbField = (l: LayoutField, value: number): [SchemaField, LayoutField] | null => {
    if (l.wb === "tune") {
      if (!wbCurrent || wbCurrent.tune_min >= wbCurrent.tune_max) return null;
      return [{ path: l.path, type: "int", min: wbCurrent.tune_min, max: wbCurrent.tune_max }, { ...l, soft: [wbCurrent.tune_min, wbCurrent.tune_max] }];
    }
    // temperature.c's own order; locked, from image area is not offered either
    const std: [string, number][] = [[tr("fields.module.wb.asShot"), 0], ...(wbLocked ? [] : [[tr("fields.module.wb.fromImageArea"), 1] as [string, number]]), [tr("fields.module.wb.userModified"), 2], [tr("fields.module.wb.cameraReference"), 3]];
    // locked, darktable leaves only the settings that need no adjusting
    const list = [...std, ...wbList.filter((p) => !wbLocked || p.value === value).map((p): [string, number] => [fieldText(p.name), p.value])];
    const choices = list.some(([, v]) => v === value) ? list : [...list, [tr("fields.module.currentSetting"), value] as [string, number]];
    return [{ path: l.path, type: "int" }, { ...l, choices }];
  };
  // darktable's notebook pages, in its order; the first is shown at first
  const tabs = [...new Set(layout.fields.flatMap((l) => l.tab ? [l.tab] : []))];
  const [tab, setTab] = useState(tabs[0]);
  const catHueRef = useRef<number | null>(null);
  const [pickedHue, setPickedHue] = useState<{ photo: typeof photo; range: [number, number, number] } | null>(null);
  const [pickedCurve, setPickedCurve] = useState<(PickedCurveSample & { photo: typeof photo }) | null>(null);
  const [pickedSat, setPickedSat] = useState<(PickedSatSample & { photo: typeof photo }) | null>(null);
  const [satHistogram, setSatHistogram] = useState<{ photo: typeof photo; bins: number[] } | null>(null);
  useEffect(() => {
    if (!readSatHistogram || !open) return;
    let live = true;
    readSatHistogram().then((bins) => {
      if (live && Array.isArray(bins) && bins.length >= 2) setSatHistogram({ photo, bins });
    }).catch(() => {});
    return () => { live = false; };
  }, [readSatHistogram, open, photo, toneequalRevision, state.params.formula]);
  const colorbalance = useColorBalanceTools({ state, photo, open, onFields, onPick: onColorbalancePick });
  // contrastntexture.c show_details_callback: one band's preview at a time,
  // never a saved parameter. it ends with the card's close (gui_focus), the
  // module turning off or another photo
  const [contrastBand, setContrastBand] = useState<number | null>(null);
  useEffect(() => { setContrastBand(null); }, [photo, open, state.enabled]);
  // a module darktable will not let you switch, or one blocked from turning
  // on here (tone mapper on an LDR photo while currently off)
  const fixed = instance.switchable === false || (blockEnable && !state.enabled);
  // a card just added is brought into view and flashes once
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!fresh) return;
    // once: the group remembers it after, and a group shown again keeps
    // the user's own fold of it
    if (folds && folds.open === null) folds.onFold(true, false);
    card.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [fresh]);   // eslint-disable-line react-hooks/exhaustive-deps
  // the module search's pick: open, flash and bring into view. the group may
  // still be easing open, so the scroll waits for it
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    if (focus === undefined) return;
    setOpen(true);
    setFlash(true);
    const scroll = window.setTimeout(() => card.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 260);
    const off = window.setTimeout(() => setFlash(false), 1300);
    return () => { window.clearTimeout(scroll); window.clearTimeout(off); };
  }, [focus]);
  const name = instance.label ? `${fieldText(layout.title)} ${instance.label}` : fieldText(layout.title);
  const done = (el: HTMLInputElement, keep: boolean) => {
    if (ended.current) return;
    ended.current = true;
    setRenaming(false);
    const v = el.value.trim();
    if (keep && v !== (instance.hand_edited ? instance.name : "")) onInstance("rename", v);
  };
  return (
    <div ref={card} className={`module-card${state.enabled ? "" : " off"}${fresh || flash ? " fresh" : ""}`} data-module={`${instance.op}#${instance.priority}`}>
      <div className="module-card-head" onClick={(e) => setOpen(!open, e.altKey)}>
        <input type="checkbox" className="switch" checked={state.enabled} aria-label={tr("fields.module.onOff", { name })} disabled={fixed}
               title={blockEnable && !state.enabled ? blockReason : undefined}
               onClick={(e) => e.stopPropagation()} onChange={(e) => onEnabled(e.target.checked)} />
        {renaming
          ? <input className="field module-card-rename" autoFocus defaultValue={instance.hand_edited ? instance.name : ""}
                   placeholder={instance.label || fieldText(layout.title)} aria-label={tr("fields.module.nameFor", { name })} maxLength={127}
                   spellCheck={false} onClick={(e) => e.stopPropagation()}
                   onFocus={(e) => e.currentTarget.select()}
                   onKeyDown={(e) => {
                     e.stopPropagation();
                     if (e.key === "Enter") done(e.currentTarget, true);
                     if (e.key === "Escape") done(e.currentTarget, false);
                   }}
                   onBlur={(e) => done(e.currentTarget, true)} />
          : <span className="module-card-title">{name}</span>}
        {family && <span onClick={(e) => e.stopPropagation()}>
          <FamilySwitch label={family.label} current={instance.op} options={family.options} onPick={family.onPick} />
        </span>}
        {hidden && <span className="module-card-tag" title={tr("fields.module.hiddenHint")}>{tr("fields.module.hidden")}</span>}
        {pinned && onTogglePin && (
          <button type="button" className="module-card-pin" title={tr("modules.unpin")} aria-label={tr("modules.unpin")}
                  onClick={(e) => { e.stopPropagation(); onTogglePin(); }}>
            <Pin size={12} strokeWidth={1.8} />
          </button>
        )}
        {(simple || (siblings > 1 && instance.priority === 0)) && <span className="module-card-tag" title={tr("fields.module.simpleHint")}>{tr("fields.module.simple")}</span>}
        {!layout.existingOnly && <>
          {!schema.flags.hidden && <PresetMenu name={name} load={loadPresets} importPreset={importPreset} onPick={(n) => { setOpen(true); onPreset(n); }}
            loaded={loadedPresets} onLoaded={(v) => { setOpen(true); onLoadedPreset?.(v); }} />}
          <button className="module-card-reset" title={tr("fields.module.resetHint")} aria-label={tr("fields.module.reset", { name })}
                  onClick={(e) => { e.stopPropagation(); colorbalance.forget(); onReset(); }}>
            <RotateCcw size={14} strokeWidth={1.8} />
          </button>
          <InstanceMenu name={name} oneInstance={!!schema.flags.one_instance} first={instance.priority === 0}
                        canUp={index > 0} canDown={index < siblings - 1}
                        maskOwned={maskOwned}
                        pinned={pinned}
                        onPick={(c) => { if (c === "rename") { ended.current = false; setRenaming(true); } else if (c === "pin") onTogglePin?.(); else onInstance(c); }} />
        </>}
        <Chevron open={open} />
      </div>
      <Collapse open={open}>
        <div className="module-card-body">
          {!!trouble && (layout.op === "temperature" || layout.op === "channelmixerrgb") && (
            <div className="note" data-module-trouble={trouble} style={{ marginLeft: 0, marginRight: 0 }}
                 title={tr(`fields.module.trouble.${layout.op}.${trouble}.details`)}>{tr(`fields.module.trouble.${layout.op}.${trouble}.title`)}</div>
          )}
          {layout.op === "temperature" && wbLocked && (
            <div className="note" style={{ marginLeft: 0, marginRight: 0 }} title={tr("fields.module.wbLockedHow")}>{tr("fields.module.wbLocked")}</div>
          )}
          {layout.op === "temperature" && (
            <div className="wb-tools">
              <button className="tool" data-control-id="adv:wb_pick" disabled={wbLocked || (fixed && !state.enabled)}
                      title={tr("fields.module.wb.pickArea")} aria-label={tr("fields.module.wb.pickArea")}
                      onClick={() => startWbPick(photo)}><PipetteIcon /></button>
            </div>
          )}
          {layout.op === "temperature" && wbInModule && (
            <div className="note" style={{ marginLeft: 0, marginRight: 0 }}>{tr("fields.module.wbNote")}</div>
          )}
          {layout.turns && onTurn && (
            <div className="crop-turn module-card-turns">
              {layout.turns.map(({ label, how }) => (
                <button key={how} className="tool" title={fieldText(label)} aria-label={fieldText(label)} onClick={() => onTurn(how)}>
                  {how === "h" || how === "v" ? <FlipIcon vertical={how === "v"} /> : <RotateIcon right={how === "cw"} />}
                </button>
              ))}
            </div>
          )}
          {readFilmicCurve && state.enabled && <FilmicCurve photo={photo} revision={toneequalRevision}
            params={state.params} read={readFilmicCurve} />}
          {tabs.length > 1 && (
            <SegmentedControl
              role="tablist"
              size="small"
              className="module-card-tabs"
              value={tab}
              onChange={setTab}
              options={tabs.map((t) => ({ value: t, label: fieldText(t) }))}
            />
          )}
          {layout.op === "colorequal" && tab && Object.hasOwn(EQ_CHANNELS, tab)
            && eqPaths(tab as EqChannel).every((path) => fields.has(path)) && (
            <ColorEqualizerCurve key={tab} state={state} channel={tab as EqChannel}
                                 disabled={fixed && !state.enabled} onFields={onFields}
                                 pickedHue={state.enabled && pickedHue?.photo === photo ? pickedHue?.range : null} />
          )}
          {layout.curves && [layout.curves.count(0), layout.curves.node(0, 0, "x")].every((p) => fields.has(p.replace(/\[.*$/, ""))) && (
            <ModuleCurves
              op={layout.op}
              curves={layout.curves}
              state={state}
              disabled={fixed && !state.enabled}
              picked={state.enabled && pickedCurve?.photo === photo ? pickedCurve : null}
              onPick={layout.op === "tonecurve" && onTonecurvePick
                ? () => { setPickedCurve(null); onTonecurvePick((res) => setPickedCurve(res ? { photo, ...res } : null)); }
                : layout.op === "rgbcurve" && onRgbcurvePick
                  ? () => { setPickedCurve(null); onRgbcurvePick((res) => setPickedCurve(res ? { photo, ...res } : null)); }
                  : undefined}
              onSetFromArea={layout.op === "rgbcurve" ? onRgbcurveSetValues : undefined}
              onFields={onFields}
            />
          )}
          {layout.graph && graphFields(layout.graph).every((f) => fields.has(f)) && (
            <>
              <ModuleGraph
                kind={layout.graph}
                state={state}
                disabled={fixed && !state.enabled}
                picked={layout.op === "colorzones" && state.enabled && pickedCurve?.photo === photo ? pickedCurve : null}
                pickedSat={layout.op === "satcurvergb" && state.enabled && pickedSat?.photo === photo ? pickedSat : null}
                satHistogram={layout.op === "satcurvergb" && satHistogram && satHistogram.photo === photo ? satHistogram.bins : null}
                onPick={layout.op === "colorzones" && onColorzonesPick
                  ? () => { setPickedCurve(null); onColorzonesPick((res) => setPickedCurve(res ? { photo, ...res } : null)); }
                  : layout.op === "satcurvergb" && onSatcurvergbPick
                    ? () => { setPickedSat(null); onSatcurvergbPick((res) => setPickedSat(res ? { photo, ...res } : null)); }
                    : undefined}
                renderColorzonesMask={layout.op === "colorzones" && readColorzonesMask
                  ? (page) => (
                    <ModuleMaskImage key={page} kind="colorzones" photo={photo} revision={toneequalRevision}
                      params={state.params} mode={page} read={readColorzonesMask}
                      label={tr("darktable.display.selection.6946d1c90e")}
                      failed={tr("fields.colorZones.previewFailed")} />
                  )
                  : undefined}
                onFields={onFields}
              />
              {layout.op === "satcurvergb" && readSatcurvergbMask && (
                <SatcurveMaskPreview photo={photo} revision={toneequalRevision} params={state.params}
                  enabled={state.enabled} read={readSatcurvergbMask} />
              )}
            </>
          )}
          {layout.op === "monochrome" && ["a", "b", "size"].every((name) => fields.has(name)) && (
            <MonochromeFilter
              values={{ a: state.params.a ?? state.defaults.a, b: state.params.b ?? state.defaults.b, size: state.params.size ?? state.defaults.size }}
              defaults={{ a: state.defaults.a, b: state.defaults.b, size: state.defaults.size }}
              disabled={fixed && !state.enabled}
              onChange={(edit, gesture) => onFields(edit, gesture !== undefined, "monochrome-filter", gesture)}
            />
          )}
          {layout.op === "colorcorrection" && ["loa", "lob", "hia", "hib", "saturation"].every((name) => fields.has(name)) && (
            <ColorCorrectionGrid
              values={{
                loa: state.params.loa ?? state.defaults.loa ?? 0,
                lob: state.params.lob ?? state.defaults.lob ?? 0,
                hia: state.params.hia ?? state.defaults.hia ?? 0,
                hib: state.params.hib ?? state.defaults.hib ?? 0,
                saturation: state.params.saturation ?? state.defaults.saturation ?? 1,
              }}
              defaults={{
                loa: state.defaults.loa ?? 0,
                lob: state.defaults.lob ?? 0,
                hia: state.defaults.hia ?? 0,
                hib: state.defaults.hib ?? 0,
                saturation: state.defaults.saturation ?? 1,
              }}
              disabled={fixed && !state.enabled}
              onChange={(edit, gesture) => onFields(edit, gesture !== undefined, "colorcorrection-grid", gesture)}
            />
          )}
          {layout.op === "lowlight" && fields.has("transition_x") && fields.has("transition_y") && (
            <LowlightCurve
              state={state}
              disabled={fixed && !state.enabled}
              onFields={onFields}
            />
          )}
          {layout.patches && fields.has("target_L") && fields.has("num_patches") && (
            <ModulePatches state={state} disabled={fixed && !state.enabled} photo={photo} onPick={onColorcheckerPick} onFields={onFields} />
          )}
          {layout.clusters && fields.has("source_mean") && fields.has("target_mean") && (
            <ModuleClusters state={state} disabled={fixed && !state.enabled} settle={settle ?? (() => Promise.resolve())} onFields={onFields} />
          )}
          {layout.op === "denoiseprofile" && state.noiseProfiles && (() => {
            const paths = ["a[0]", "a[1]", "a[2]", "b[0]", "b[1]", "b[2]"];
            const automatic = state.noiseProfiles.find((profile) => profile.automatic
              && Boolean(profile.shift) === Boolean(state.params.compensate_hilite_pres));
            const profiles = [automatic ?? state.noiseProfiles[0], ...state.noiseProfiles.filter((profile) => !profile.automatic)];
            const label = (profile: typeof profiles[number]) => {
              if (profile.name === "generic") return tr("fields.denoise.generic");
              if (!profile.automatic) return profile.name;
              if (profile.name === "dng") return tr("fields.denoise.dng");
              const key = profile.name === "found" ? "fields.denoise.found" : "fields.denoise.interpolated";
              const iso = formatNumber(profile.iso);
              return profile.shift ? tr(`${key}Shift`, { iso, exif: formatNumber(profile.exif_iso), shift: formatNumber(-profile.shift) })
                : tr(key, { iso });
            };
            const selected = state.params["a[0]"] === -1 ? 0
              : profiles.findIndex((profile) => paths.every((path) => profile.coefficients[path] === state.params[path]));
            const options: [string, number][] = profiles.map((profile, index) => [label(profile), index]);
            if (selected < 0) options.push([tr("fields.module.currentProfile"), -1]);
            return <Choice control={{ id: "adv:noise-profile", label: tr("fields.text.profile.d696a3"),
              menu: true, options, min: -1, max: profiles.length - 1, step: 1, format: formatNumber }}
              value={selected} neutral={0} disabled={fixed && !state.enabled} values={state.params}
              onChange={(index) => { if (profiles[index]) onFields(profiles[index].coefficients, false, `noise-profile:${performance.now()}`); }} />;
          })()}
          {layout.lensPick && state.params.method === 1 && (
            <div data-control-id="adv:lens_pick">
              <LensPicker value={state.params.lens_pick ?? 0} photo={photo ?? null} disabled={fixed && !state.enabled}
                          onChange={(hash) => onFields({ lens_pick: hash, has_been_set: 1 }, false, "lens-pick")} />
            </div>
          )}
          {(() => {
            // a section heading shows once, above the first of its fields shown
            let heading: string | undefined;
            return layout.fields.map((l) => {
              if (layout.op === "colorequal" && l.path === "smoothing_hue" && tab !== "Hue") return null;
              // set_visible_widgets: the red, green and blue factors only with RGBL or both
              if (layout.op === "colorbalance" && /^(lift|gamma|gain)\[[123]\]$/.test(l.path) && !colorbalance.showRgb) return null;
              if (layout.op === "toneequal" && l.path === "smoothing") {
                return fields.has(l.path) && tab === l.tab
                  ? <ToneEqualizerCurve key={l.path} state={state} disabled={fixed && !state.enabled} onFields={onFields}
                    photo={photo} revision={toneequalRevision} readHistogram={open && state.enabled ? readToneequalHistogram : undefined} />
                  : null;
              }
              if (l.file) {
                if (l.tab && l.tab !== tab) return null;
                return <ModuleFile key={l.path} kind={l.file} label={fieldText(l.label)} priority={instance.priority} photo={photo ?? null}
                                   value={state.params[l.path] ?? state.defaults[l.path] ?? 0} disabled={fixed && !state.enabled}
                                   onChange={(hash) => onFields({ [l.path]: hash }, false, l.path)} />;
              }
              if (l.align) {
                if (!fields.has(l.path) || (l.tab && l.tab !== tab)) return null;
                return <ModuleAlign key={l.path} label={fieldText(l.label)} value={state.params[l.path] ?? state.defaults[l.path] ?? 0}
                                    disabled={fixed && !state.enabled} onChange={(index) => onField(l.path, index, false)} />;
              }
              if (l.photo) {
                if (!fields.has(l.path) || (l.tab && l.tab !== tab)) return null;
                return <ModulePhoto key={l.path} label={fieldText(l.label)} value={state.params[l.path] ?? state.defaults[l.path] ?? 0}
                                    disabled={fixed && !state.enabled} photos={photos ?? []}
                                    onChange={(imgid) => { onField(l.path, imgid, false); onSettled?.(); }} />;
              }
              if (l.rgb) {
                if (!fields.has(l.path) || (l.tab && l.tab !== tab) || (l.showIf && !l.showIf(state.params))) return null;
                const paths = rgbPaths(l.path);
                const rgb = paths.map((p) => state.params[p] ?? state.defaults[p] ?? 0);
                const why = l.grey?.(state.params) ?? undefined;
                const bordersField = layout.op === "borders" && (l.path === "color" || l.path === "frame_color") ? l.path : null;
                const watermarkPick = layout.op === "watermark" && l.path === "color" && onWatermarkPick;
                const pickLabel = bordersField === "color"
                  ? tr("darktable.pick.border.color.from.image.ae2c31938a")
                  : bordersField === "frame_color"
                    ? tr("darktable.pick.frame.line.color.from.image.f75e75b8f5")
                    : watermarkPick
                      ? tr("darktable.pick.color.from.image.c2b9529ae8")
                      : undefined;
                return (
                  <div key={l.path} className="choice-row" data-control-id={`adv:${l.path}`} title={why}>
                    <span>{fieldText(l.label)}</span>
                    <span className="rgb-pick-row">
                      <input type="color" className="color-pick" value={toHex(rgb)} disabled={(fixed && !state.enabled) || !!why}
                             onChange={(e) => onFields(Object.fromEntries(paths.map((p, k) => [p, fromHex(e.target.value)[k]])), false, l.path)} />
                      {((bordersField && onBordersPick) || watermarkPick) && pickLabel && (
                        <button type="button" className="btn ch-pick-btn"
                                data-control-id={bordersField ? `adv:pick-borders-${bordersField}` : "adv:pick-watermark-color"}
                                disabled={!state.enabled || !!why}
                                onClick={() => bordersField ? onBordersPick?.(bordersField) : onWatermarkPick?.()}
                                title={why ?? pickLabel} aria-label={pickLabel}>
                          <PipetteIcon />
                        </button>
                      )}
                    </span>
                  </div>
                );
              }
              const value = state.params[l.path] ?? state.defaults[l.path] ?? 0;
              const [f, shownAs] = (l.profiles ? profileField(l, value) : l.wb ? wbField(l, value) : null) ?? [l.wb ? undefined : schemaField(fields, l.path), l];
              // the wavelet curves sit before their field, which may itself be hidden
              const bands = layout.bands?.before === l.path && fields.has("x") && fields.has("y") && layout.bands.show(state.params)
                ? <ModuleBands key={`${l.path}-bands`} op={layout.op} bands={layout.bands} state={state} disabled={fixed && !state.enabled} onFields={onFields} /> : null;
              if (!f || (l.tab && l.tab !== tab) || (l.showIf && !l.showIf(state.params))
                || (layout.op === "exposure" && l.path === "compensate_hilite_pres" && !(exposureReadout && exposureReadout.highlight_bias > 0))) return bands;
              const neutral = state.defaults[l.path] ?? 0;
              const why = l.grey?.(state.params) ?? (layout.op === "temperature" && wbLocked && WB_LOCKED_FIELDS.has(l.path) ? tr("fields.module.wbLockedHow") : undefined);
              const filmicSaturationLabel = layout.op === "filmicrgb" && l.path === "saturation"
                ? state.params.version === 0 || state.params.version === 3
                  ? tr("darktable.extreme.luminance.saturation.14e921256d")
                  : state.params.version === 1 || state.params.version === 2
                    ? tr("darktable.mid.tones.saturation.dd763e2ecf")
                    : undefined
                : undefined;
              const control = { ...fieldControl(f, shownAs, value), ...(why ? { note: why } : {}),
                ...(filmicSaturationLabel ? { label: filmicSaturationLabel } : {}),
                ...(layout.op === "exposure" && l.path === "compensate_hilite_pres" && exposureReadout
                  ? { label: `${fieldText(l.label)} (${formatNumber(exposureReadout.highlight_bias, { maximumFractionDigits: 1 })} EV)` } : {}) };
              const props = { control, value, neutral, values: state.params, disabled: (fixed && !state.enabled) || !!why };
              const set = (coalesce: boolean) => (v: number) => l.wb === "setting" && v === 1 ? startWbPick(photo) : l.clears
                ? onFields({ [l.path]: v, ...Object.fromEntries(l.clears.map((c) => [c, 0])) }, coalesce, l.path)
                : onField(l.path, v, coalesce);
              const pickLabel = onLevelPick && LEVEL_PICK_LABELS[l.path];
              const title = l.section && l.section !== heading ? l.section : undefined;
              heading = l.section;
              const wheel = title ? layout.wheels?.find((w) => w.section === title) : undefined;
              return (
                <Fragment key={l.path}>
                  {bands}
                  {title && <div className="module-card-section">{fieldText(title)}</div>}
                  {layout.op === "colorbalancergb" && title === "Luminance ranges"
                    && ["shadows_weight", "highlights_weight", "mask_grey_fulcrum"].every((path) => fields.has(path)) && (
                    <ColorBalanceRangeGraph
                      shadows={state.params.shadows_weight ?? state.defaults.shadows_weight}
                      highlights={state.params.highlights_weight ?? state.defaults.highlights_weight}
                      fulcrum={state.params.mask_grey_fulcrum ?? state.defaults.mask_grey_fulcrum} />
                  )}
                  {wheel && fields.has(wheel.hue) && fields.has(wheel.chroma) && (() => {
                    const top = layout.fields.find((x) => x.path === wheel.chroma)?.soft?.[1] ?? fields.get(wheel.chroma)!.max ?? 1;
                    const hue = state.params[wheel.hue] ?? 0, chroma = state.params[wheel.chroma] ?? 0;
                    return (
                      <div className="module-card-wheel" data-wheel={wheel.hue}>
                        <ColorWheel hue={hue} sat={Math.min(100, Math.max(0, chroma / top * 100))} size="140px" disabled={fixed && !state.enabled}
                                    onChange={(h, sat, gesture) => onFields({ [wheel.hue]: h, [wheel.chroma]: sat / 100 * top }, true, wheel.hue, gesture)} />
                      </div>
                    );
                  })()}
                  {control.kind === "toggle" ? <Toggle {...props} onChange={set(false)} />
                    : control.kind === "choice" ? <Choice {...props} onChange={set(false)} />
                    : <Slider {...props} onChange={set(true)} />}
                  {layout.op === "colorbalance" && l.path === "mode" && <ColorControlsChoice tools={colorbalance} />}
                  {layout.op === "colorbalance" && colorbalance.canPick && (
                    (l.path === "grey" && state.params.mode !== 2) ? (
                      <PickButton id="adv:colorbalance:pick-grey" label={fieldText("adjust to match a neutral tone")}
                                  disabled={!state.enabled || (fixed && !state.enabled)} onClick={colorbalance.fulcrum} />
                    ) : /^(lift|gamma|gain)\[0\]$/.test(l.path) ? (
                      <PickButton id={`adv:colorbalance:pick-${l.path.slice(0, -3)}-factor`} label={fieldText("pick color")}
                                  disabled={!state.enabled} onClick={() => colorbalance.factor(l.path.slice(0, -3) as "lift" | "gamma" | "gain")} />
                    ) : null
                  )}
                  {layout.op === "colorbalance" && /^(lift|gamma|gain)\[0\]$/.test(l.path) && colorbalance.showHsl && (
                    <ColorBalanceHueSat block={l.path.slice(0, -3) as "lift" | "gamma" | "gain"} tools={colorbalance} state={state}
                                        disabled={fixed && !state.enabled} onFields={onFields} />
                  )}
                  {layout.op === "colorbalance" && l.path === "gain[3]" && state.params.mode === 1 && (
                    <ColorBalanceOptimizers tools={colorbalance} state={state} disabled={fixed && !state.enabled} />
                  )}
                  {layout.op === "contrastntexture" && readContrastMask && CONTRAST_BANDS[l.path] !== undefined && (
                    <Toggle control={{ id: `adv:contrast-mask-${CONTRAST_BANDS[l.path]}`, label: fieldText(CONTRAST_PREVIEW[CONTRAST_BANDS[l.path]]),
                                       min: 0, max: 1, step: 1, format: formatNumber }}
                            value={Number(contrastBand === CONTRAST_BANDS[l.path])} neutral={0} disabled={fixed && !state.enabled} values={state.params}
                            onChange={(on) => {
                              if (on && !state.enabled) onEnabled(true);
                              setContrastBand(on ? CONTRAST_BANDS[l.path] : null);
                            }} />
                  )}
                  {layout.op === "satcurvergb" && l.path === "gf_feathering" && Boolean(state.params.use_guided_filter) && (() => {
                    const gfDisabled = (fixed && !state.enabled) || (state.params.formula ?? state.defaults.formula ?? 1) !== 1;
                    const from = state.params.gf_protect_from ?? state.defaults.gf_protect_from ?? 0;
                    const to = state.params.gf_protect_to ?? state.defaults.gf_protect_to ?? 0;
                    const defFrom = state.defaults.gf_protect_from ?? 0;
                    const defTo = state.defaults.gf_protect_to ?? 0;
                    const { center, width } = satProtectFromTo(from, to);
                    const { center: defCenter, width: defWidth } = satProtectFromTo(defFrom, defTo);
                    return (
                      <>
                        <Slider
                          control={{
                            id: "adv:gf_protect_center",
                            label: tr("darktable.protect.near.neutrals.760d0a03fa"),
                            kind: "slider",
                            min: 0,
                            max: 0.5,
                            step: 0.001,
                            typed: { factor: 100 },
                            format: (v: number) => `${(v * 100).toFixed(1)}%`,
                            note: tr("darktable.center.of.the.saturation.range.protected.from.the.guided.filter.cbe29fa1a4"),
                          }}
                          value={center}
                          neutral={defCenter}
                          values={state.params}
                          disabled={gfDisabled}
                          onChange={(nextCenter) => onFields(satProtectToFromTo(nextCenter, width), true, "satcurvergb-gf-protect")}
                        />
                        <Slider
                          control={{
                            id: "adv:gf_protect_width",
                            label: tr("darktable.protection.transition.width.cc89a576da"),
                            kind: "slider",
                            min: 0,
                            max: Math.min(0.5, Math.max(0.3, width)),
                            step: 0.001,
                            typed: { factor: 100 },
                            format: (v: number) => `${(v * 100).toFixed(0)}%`,
                            note: tr("darktable.width.of.the.smooth.transition.around.the.protected.center.wider..dac1fadd0a"),
                          }}
                          value={width}
                          neutral={defWidth}
                          values={state.params}
                          disabled={gfDisabled}
                          onChange={(nextWidth) => onFields(satProtectToFromTo(center, nextWidth), true, "satcurvergb-gf-protect")}
                        />
                      </>
                    );
                  })()}
                  {layout.op === "channelmixerrgb" && l.path === "adaptation" && state.params.adaptation !== 4 && onChannelmixerrgbPick && (
                    <button
                      type="button"
                      className="btn module-action-btn"
                      data-control-id="adv:pick-channelmixerrgb-cat"
                      disabled={!state.enabled}
                      title={tr("darktable.set.white.balance.to.detected.from.area.95d8804c67")}
                      aria-label={tr("darktable.pick.color.from.image.c2b9529ae8")}
                      onClick={onChannelmixerrgbPick}
                    >
                      <PipetteIcon />
                    </button>
                  )}
                  {layout.op === "channelmixerrgb" && l.path === "illuminant" && state.params.illuminant === 7 && state.params.adaptation !== 4 && (() => {
                    const { hue: rawHue, chroma } = xyYToLch(state.params.x ?? state.defaults.x ?? 0.333, state.params.y ?? state.defaults.y ?? 0.333);
                    if (chroma > 1e-4) catHueRef.current = rawHue;
                    else if (catHueRef.current === null) catHueRef.current = rawHue;
                    const displayHue = chroma > 1e-4 ? rawHue : (catHueRef.current ?? 0);
                    const def = xyYToLch(state.defaults.x ?? 0.333, state.defaults.y ?? 0.333);
                    const maxChroma = illuminantChromaTrackMax(chroma);
                    const cardDisabled = fixed && !state.enabled;
                    return (
                      <>
                        <Slider
                          control={{
                            id: "adv:channelmixerrgb-hue",
                            label: fieldText("Hue"),
                            kind: "slider",
                            min: 0,
                            max: ILLUM_HUE_MAX,
                            step: 0.1,
                            track: illuminantHueTrack(),
                            format: (v: number) => `${v.toFixed(1)}°`,
                          }}
                          value={displayHue}
                          neutral={def.hue}
                          values={state.params}
                          disabled={cardDisabled}
                          onChange={(nextHue) => {
                            catHueRef.current = nextHue;
                            const [x, y] = lchToXy(nextHue, chroma);
                            onFields({ x, y }, true, "channelmixerrgb-illuminant-xy");
                          }}
                        />
                        <Slider
                          control={{
                            id: "adv:channelmixerrgb-chroma",
                            label: fieldText("Chroma"),
                            kind: "slider",
                            min: 0,
                            max: maxChroma,
                            step: ILLUM_CHROMA_STEP,
                            // darktable keeps the raw percent units when it raises
                            // the soft 100% track to its 300% hard maximum.
                            typed: { min: 0, max: ILLUM_CHROMA_HARD_MAX },
                            track: illuminantChromaTrack(displayHue, maxChroma),
                            format: (v: number) => `${v.toFixed(1)}%`,
                          }}
                          value={snapIlluminantChroma(chroma)}
                          neutral={snapIlluminantChroma(def.chroma)}
                          values={state.params}
                          disabled={cardDisabled}
                          onChange={(nextChroma) => {
                            const [x, y] = lchToXy(displayHue, nextChroma);
                            onFields({ x, y }, true, "channelmixerrgb-illuminant-xy");
                          }}
                        />
                      </>
                    );
                  })()}
                  {layout.op === "agx" && l.path === "disable_primaries_adjustments" && !state.params.disable_primaries_adjustments && (
                    <Choice control={{ id: "adv:agx-reset-primaries", label: "reset primaries", menu: true,
                      options: [["reset primaries", -1], ["blender-like", 0], ["smooth", 1], ["unmodified", 2]],
                      min: -1, max: 2, step: 1, format: formatNumber }} value={-1} neutral={-1}
                      disabled={!state.enabled} values={state.params}
                      onChange={(value) => { if (value >= 0) onFields(agxPrimaries(value), false, `agx-primaries:${performance.now()}`); }} />
                  )}
                  {layout.op === "agx" && l.path === "completely_reverse_primaries" && !state.params.completely_reverse_primaries && (
                    <button type="button" className="btn" data-control-id="adv:agx-set-from-above" disabled={!state.enabled}
                      onClick={() => onFields({ master_outset_ratio: 1, master_unrotation_ratio: 1,
                        red_outset: state.params.red_inset, green_outset: state.params.green_inset, blue_outset: state.params.blue_inset,
                        red_unrotation: state.params.red_rotation, green_unrotation: state.params.green_rotation, blue_unrotation: state.params.blue_rotation,
                      }, false, `agx-reverse:${performance.now()}`)}>{tr("darktable.set.from.above.89996ec314")}</button>
                  )}
                  {onExposurePick && l.path === "exposure" && (
                    <button type="button" className="btn module-action-btn" data-control-id="adv:pick-exposure"
                      disabled={!state.enabled} onClick={pickExposure}
                      title={tr("darktable.set.the.exposure.adjustment.using.the.selected.area.cf2fb19701")}
                      aria-label={tr("darktable.pick.color.from.image.c2b9529ae8")}>
                      <PipetteIcon />
                    </button>
                  )}
                  {layout.op === "exposure" && l.path === "deflicker_target_level" && exposureReadout?.computed_ec != null && (
                    <div className="choice-row" data-control-id="adv:computed-ec">
                      <span>{tr("darktable.computed.ec.4877fc033f")}</span><span>{formatNumber(exposureReadout.computed_ec, { maximumFractionDigits: 2 })} EV</span>
                    </div>
                  )}
                  {onMonochromePick && l.path === "highlights" && (
                    <button type="button" className="btn module-action-btn" data-control-id="adv:monochrome-picker"
                            disabled={!state.enabled} onClick={onMonochromePick}
                            title={tr("darktable.pick.color.from.image.c2b9529ae8")}
                            aria-label={tr("darktable.pick.color.from.image.c2b9529ae8")}>
                      <PipetteIcon />
                    </button>
                  )}
                  {layout.op === "graduatednd" && l.path === "hue" && onGraduatedndPick && (
                    <button type="button" className="btn module-action-btn" data-control-id="adv:pick-graduatednd-hue"
                            disabled={!state.enabled} onClick={onGraduatedndPick}
                            title={tr("darktable.pick.color.from.image.c2b9529ae8")}
                            aria-label={tr("darktable.pick.color.from.image.c2b9529ae8")}>
                      <PipetteIcon />
                    </button>
                  )}
                  {layout.op === "splittoning" && (l.path === "shadow_hue" || l.path === "highlight_hue") && onSplittoningPick && (() => {
                    const section = l.path === "shadow_hue" ? "shadow" : "highlight";
                    return (
                      <button type="button" className="btn module-action-btn" data-control-id={`adv:pick-splittoning-${section}`}
                              disabled={!state.enabled} onClick={() => onSplittoningPick(section)}
                              title={tr("darktable.pick.color.from.image.c2b9529ae8")}
                              aria-label={tr("darktable.pick.color.from.image.c2b9529ae8")}>
                        <PipetteIcon />
                      </button>
                    );
                  })()}
                  {layout.op === "splittoning" && (l.path === "shadow_saturation" || l.path === "highlight_saturation") && (() => {
                    const section = l.path === "shadow_saturation" ? "shadow" : "highlight";
                    const huePath = `${section}_hue`;
                    const satPath = `${section}_saturation`;
                    const hue = state.params[huePath] ?? state.defaults[huePath] ?? 0;
                    const sat = state.params[satPath] ?? state.defaults[satPath] ?? 0.5;
                    return (
                      <div className="choice-row" data-control-id={`adv:splittoning-${section}-color`}>
                        <span>{tr("darktable.select.tone.color.abb7eb39a0")}</span>
                        <input
                          type="color"
                          className="color-pick"
                          aria-label={tr("darktable.select.tone.color.abb7eb39a0")}
                          value={toHex(hslToRgb(hue, sat, 0.5))}
                          disabled={fixed && !state.enabled}
                          onChange={(e) => {
                            const [h, s] = rgbToHsl(...fromHex(e.currentTarget.value));
                            onFields({ [huePath]: h, [satPath]: s }, false, `splittoning-${section}-color`);
                          }}
                        />
                      </div>
                    );
                  })()}
                  {layout.op === "colorize" && l.path === "hue" && onColorizePick && (
                    <button type="button" className="btn module-action-btn" data-control-id="adv:pick-colorize-hue"
                            disabled={!state.enabled} onClick={onColorizePick}
                            title={tr("darktable.pick.color.from.image.c2b9529ae8")}
                            aria-label={tr("darktable.pick.color.from.image.c2b9529ae8")}>
                      <PipetteIcon />
                    </button>
                  )}
                  {layout.op === "colorize" && l.path === "lightness" && (
                    <div className="choice-row" data-control-id="adv:colorize-color">
                      <span>{tr("darktable.select.tone.color.abb7eb39a0")}</span>
                      <input
                        type="color"
                        className="color-pick"
                        aria-label={tr("darktable.select.tone.color.abb7eb39a0")}
                        value={toHex(hslToRgb(
                          state.params.hue ?? state.defaults.hue ?? 0,
                          state.params.saturation ?? state.defaults.saturation ?? 0.5,
                          (state.params.lightness ?? state.defaults.lightness ?? 50) / 100,
                        ))}
                        disabled={fixed && !state.enabled}
                        onChange={(e) => {
                          const [h, s, lig] = rgbToHsl(...fromHex(e.currentTarget.value));
                          onFields({ hue: h, saturation: s, lightness: +(lig * 100).toFixed(2) }, false, "colorize-color");
                        }}
                      />
                    </div>
                  )}
                  {layout.op === "colorharmonizer" && l.path === "rule" && (() => {
                    const rule = Math.round(state.params.rule ?? 3);
                    const anchorUcs = state.params.anchor_hue ?? 0.1;
                    const customHues = [0, 1, 2, 3].map((k) => state.params[`custom_hue[${k}]`] ?? k * 0.25);
                    const numCustom = Math.min(4, Math.max(2, Math.round(state.params.num_custom_nodes ?? 4)));
                    const nodes = getHarmonyNodes(rule, anchorUcs, customHues, numCustom);
                    const anchorDeg = +(ucsToRyb(anchorUcs) * 360).toFixed(1);
                    const track = rybHueTrack();
                    return (
                      <div className="ch-controls">
                        {onHarmonizerAuto && (
                          <ModuleAutoButton key={instance.name} run={onHarmonizerAuto} disabled={!state.enabled}
                            id="adv:colorharmonizer-auto" label={tr("advanced.colorharmonizer.autoDetect")}
                            apply={(res) => onFields({ rule: res.rule, anchor_hue: res.anchor_hue }, false, `colorharmonizer-auto:${performance.now()}`)} />
                        )}
                        {rule !== 9 && (
                          <>
                            <div className="ch-hue-row">
                              <Slider
                                control={{
                                  id: "adv:anchor_hue", label: tr("advanced.colorharmonizer.anchorHue"),
                                  kind: "slider", min: 0, max: 360, step: 0.5, track,
                                  format: (v: number) => `${v.toFixed(1)}°`,
                                }}
                                value={anchorDeg}
                                neutral={+(ucsToRyb(state.defaults.anchor_hue ?? 0.1) * 360).toFixed(1)}
                                values={state.params}
                                disabled={fixed && !state.enabled}
                                onChange={(deg) => onField("anchor_hue", rybToUcs(deg / 360), true)}
                              />
                              {onHarmonizerPick && (
                                <button type="button" className="btn ch-pick-btn" data-control-id="adv:pick-anchor_hue"
                                        disabled={!state.enabled} onClick={() => onHarmonizerPick("anchor_hue")}
                                        title={tr("darktable.pick.color.from.image.c2b9529ae8")}
                                        aria-label={tr("darktable.pick.color.from.image.c2b9529ae8")}>
                                  <PipetteIcon />
                                </button>
                              )}
                            </div>
                            <div className="ch-swatches" data-control-id="adv:colorharmonizer-swatches">
                              {nodes.map((h, idx) => (
                                <span key={idx} className="ch-swatch" style={{ background: ucsHueToCss(h) }} />
                              ))}
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })()}
                  {layout.op === "colorharmonizer" && l.path === "num_custom_nodes" && Math.round(state.params.rule ?? 3) === 9 && (() => {
                    const numCustom = Math.min(4, Math.max(2, Math.round(state.params.num_custom_nodes ?? 4)));
                    const track = rybHueTrack();
                    return (
                      <div className="ch-custom-list">
                        {Array.from({ length: numCustom }, (_, idx) => {
                          const path = `custom_hue[${idx}]`;
                          const ucs = state.params[path] ?? idx * 0.25;
                          const deg = +(ucsToRyb(ucs) * 360).toFixed(1);
                          return (
                            <div key={path} className="ch-custom-row">
                              <span className="ch-swatch" style={{ background: ucsHueToCss(ucs) }} />
                              <Slider
                                control={{
                                  id: `adv:${path}`, label: tr("advanced.colorharmonizer.customHue", { index: idx + 1 }),
                                  kind: "slider", min: 0, max: 360, step: 0.5, track,
                                  format: (v: number) => `${v.toFixed(1)}°`,
                                }}
                                value={deg}
                                neutral={+(ucsToRyb(state.defaults[path] ?? idx * 0.25) * 360).toFixed(1)}
                                values={state.params}
                                disabled={fixed && !state.enabled}
                                onChange={(v) => onField(path, rybToUcs(v / 360), true)}
                              />
                              {onHarmonizerPick && (
                                <button type="button" className="btn ch-pick-btn" data-control-id={`adv:pick-${path}`}
                                        disabled={!state.enabled} onClick={() => onHarmonizerPick(path)}
                                        title={tr("darktable.pick.color.from.image.c2b9529ae8")}
                                        aria-label={tr("darktable.pick.color.from.image.c2b9529ae8")}>
                                  <PipetteIcon />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                  {open && onAgxReadExposure && l.path === "dynamic_range_scaling" && (
                    <ModuleAutoButton run={onAgxReadExposure} disabled={!state.enabled} id="adv:agx-read-exposure"
                      label={tr("darktable.read.exposure.deb065ee1a")}
                      apply={(edit) => onFields({ range_black_relative_ev: edit.range_black_relative_ev,
                        range_white_relative_ev: edit.range_white_relative_ev, curve_pivot_x: edit.curve_pivot_x,
                        curve_gamma: edit.curve_gamma }, false, `agx-read-exposure:${performance.now()}`)} />
                  )}
                  {open && readAgxCurve && l.path === "dynamic_range_scaling" && state.enabled && (
                    <AgxCurve key={instance.priority} photo={photo} revision={toneequalRevision} params={state.params} read={readAgxCurve} />
                  )}
                  {open && onAgxAuto && l.path === "dynamic_range_scaling" && (
                    <ModuleAutoButton key={instance.name} run={onAgxAuto} disabled={!state.enabled}
                      id="adv:agx-auto" label={tr("darktable.auto.tune.levels.97b31b38e5")}
                      apply={({ black_ev, white_ev }) => onFields({
                        range_black_relative_ev: black_ev, range_white_relative_ev: white_ev,
                      }, false, `agx-auto:${performance.now()}`)} />
                  )}
                  {open && onToneequalAuto && (l.path === "exposure_boost" || l.path === "contrast_boost") && (
                    <ModuleAutoButton key={instance.name} disabled={!state.enabled} id={`adv:auto-${l.path}`}
                      label={tr(l.path === "exposure_boost" ? "fields.toneequal.autoExposure" : "fields.toneequal.autoContrast")}
                      run={() => onToneequalAuto(l.path === "exposure_boost" ? "exposure" : "contrast")}
                      apply={(value) => onFields({ [l.path]: value }, false, `auto-${l.path}:${performance.now()}`)} />
                  )}
                  {onHuePick && l.path === "hue_shift" && (
                    <button type="button" className="btn module-action-btn" data-control-id="adv:pick-hue"
                            disabled={!state.enabled} onClick={() => {
                              setPickedHue(null);
                              onHuePick((range) => setPickedHue(range ? { photo, range } : null));
                            }}
                            title={tr("fields.colorequal.pickHue")}
                            aria-label={tr("fields.colorequal.pickHue")}>
                      <PipetteIcon />
                    </button>
                  )}
                  {onLevelPick && pickLabel && (
                    <button type="button" className="btn module-action-btn" data-control-id={`adv:pick-${l.path}`}
                            disabled={!state.enabled} onClick={() => onLevelPick(l.path)}
                            title={tr(pickLabel)} aria-label={tr(pickLabel)}>
                      <PointPickIcon tone={POINT_PICK_TONES[l.path]} />
                    </button>
                  )}
                  {open && onProfilegammaAuto && l.path === "security_factor" && (
                    <ModuleAutoButton key={instance.name} run={onProfilegammaAuto} disabled={!state.enabled}
                      id="adv:profilegamma-auto" label={tr("darktable.auto.tune.levels.97b31b38e5")}
                      apply={(edit) => onFields(edit, false, `profilegamma-auto:${performance.now()}`)} />
                  )}
                  {layout.levels?.after === l.path && fields.has("levels") && (
                    <ModuleLevels op={layout.op} state={state} disabled={fixed && !state.enabled} onFields={onFields}
                      onPick={onRgbLevelsPick} renderAuto={onRgbLevelsAuto ? channel =>
                        <ModuleAutoButton run={() => onRgbLevelsAuto(channel)} disabled={!state.enabled} id="adv:rgblevels-auto"
                          label={tr("darktable.auto.levels.0874ae40dd")}
                          apply={edit => onFields(edit, false, `rgblevels-auto:${performance.now()}`)} /> : undefined} />
                  )}
                </Fragment>
              );
            });
          })()}
          {open && state.enabled && layout.op === "contrastntexture" && readContrastMask && contrastBand !== null && (
            <ModuleMaskImage key={contrastBand} kind="contrastntexture" photo={photo} revision={toneequalRevision}
              params={state.params} mode={contrastBand} read={readContrastMask}
              label={fieldText(CONTRAST_PREVIEW[contrastBand])} failed={tr("fields.contrast.previewFailed")} />
          )}
          {open && onExposurePick && state.params.mode !== 1 && (
            <>
              <div className="module-card-section">{fieldText("Area exposure mapping")}</div>
              <Choice control={{ id: "adv:exposure-area-mode", label: "Area mode", kind: "choice", min: 0, max: 1,
                step: 1, options: [["Correction", 0], ["Measure", 1]], inline: true, format: formatNumber }}
                value={Number(exposureMeasure)} neutral={0} values={{}} disabled={!state.enabled}
                onChange={(value) => setExposureMeasure(Boolean(value))} />
              <div className="choice-row" data-control-id="adv:exposure-input">
                <span>{fieldText("Input")}</span>
                {exposureSample && exposureSample.photo === photo
                  ? <><span className="exposure-lightness-swatch" aria-hidden="true"
                      style={{ backgroundColor: exposureGray(exposureSample.lightness) }} />
                    <span>{formatNumber(exposureSample.lightness, { maximumFractionDigits: 1 })}%</span></>
                  : <span>—</span>}
              </div>
              <div className="choice-row">
                <span>{fieldText("Target")}</span>
                <span className="exposure-lightness-swatch" aria-hidden="true"
                  style={{ backgroundColor: exposureGray(exposureTarget) }} />
              </div>
              <Slider control={{ id: "adv:exposure-target", label: "Lightness", kind: "slider",
                min: 0, max: 100, step: 0.1, format: (value) => `${formatNumber(value, { maximumFractionDigits: 1 })}%` }}
                value={exposureTarget} neutral={50} values={{}} disabled={!state.enabled}
                onChange={changeExposureTarget} />
            </>
          )}
          {open && state.enabled && state.params.use_filter && readColorequalMask
            && tab && Object.hasOwn(EQ_CHANNELS, tab) ? (
            <ColorMaskPreview photo={photo} revision={colorequalRevision} params={state.params}
              read={readColorequalMask} channel={tab as EqChannel} />
          ) : null}
          {open && tab === "Scene" && onFilmicAuto && <ModuleAutoButton run={onFilmicAuto}
            disabled={!state.enabled} id="adv:filmic-auto" label={tr("darktable.auto.tune.levels.97b31b38e5")}
            apply={edit => onFields(edit, false, `filmic-auto:${performance.now()}`)} />}
          {open && tab === "Reconstruct" && state.enabled && readFilmicMask &&
            <FilmicMaskPreview key={instance.priority} photo={photo} revision={toneequalRevision}
              params={state.params} read={readFilmicMask} />}
          {open && tab === "Masks" && state.enabled && readColorBalanceMask && (
            <ColorBalanceMask photo={photo} revision={colorBalanceRevision} params={state.params}
              read={readColorBalanceMask} />
          )}
          {open && tab === "Masking" && state.enabled && readToneequalMask && (
            <ToneMaskPreview photo={photo} revision={toneequalRevision} params={state.params} read={readToneequalMask} />
          )}
          {open && layout.op === "retouch" && (
            <RetouchShapes count={Math.max(0, Math.min(15, state.params.num_scales ?? 0))}
                           state={state} onFields={onFields} />
          )}
          {open && layout.op === "retouch" && state.enabled && state.params.num_scales >= 1 && settle && (
            <RetouchPreview count={Math.min(15, state.params.num_scales)} priority={instance.priority}
                            photo={photo} params={state.params} settle={settle} />
          )}
          {open && !maskOwned && !simple && layout.op === "channelmixerrgb" && layout.group === "basic" && settle && (
            <ModuleChecker key={instance.priority} priority={instance.priority} state={state}
                           settle={settle} onFields={onFields} />
          )}
          {open && layout.raster && onRasterEdit && (
            <ModuleRasterFile priority={instance.priority} photo={photo ?? null} revision={toneequalRevision}
                              state={state} disabled={fixed && !state.enabled} settle={settle} onEdit={onRasterEdit} />
          )}
          {open && layout.liquify && onLiquifyChange && (
            <LiquifyControls priority={instance.priority} state={liquifyState ?? null}
                             imageSize={liquifyImageSize ?? { w: 1, h: 1 }}
                             disabled={fixed && !state.enabled} onChange={onLiquifyChange} />
          )}
        </div>
      </Collapse>
    </div>
  );
}
