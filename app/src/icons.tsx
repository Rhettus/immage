// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors


// outline icons in the style of the rest of the interface
export const icon = (path: React.ReactNode) => (
  <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
       strokeLinecap="round" strokeLinejoin="round">{path}</svg>
);
export const CullingIcon = () => icon(<><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M8 9H5M5 9V12M16 15h3M19 15v-3" /></>);
// two offset cards indicate the RAW and its companion file
export const StackPairsIcon = () => icon(<><rect x="5" y="4" width="12" height="15" rx="1.5" /><path d="M8 2.5h9a2 2 0 0 1 2 2v12" /><path d="M8 8h6M8 11h6M8 14h4" /></>);
export const StatsIcon = () => icon(<><path d="M4 20h16" /><rect x="5.5" y="11" width="3.5" height="9" rx="1" /><rect x="10.5" y="5" width="3.5" height="15" rx="1" /><rect x="15.5" y="9" width="3.5" height="11" rx="1" /></>);
// the grid's timeline: dates beside a line, and where you are on it
export const TimelineIcon = () => icon(<><path d="M17 3.5v17" /><circle cx="17" cy="12" r="2.4" fill="currentColor" /><path d="M4 5h8M7 12h5M4 19h8" /></>);
// the library: a row of photos stood on their edges, the last one leaning
export const LibraryIcon = () => icon(<><rect x="3.5" y="5" width="4" height="15" rx="1" /><rect x="9.5" y="5" width="4" height="15" rx="1" />
  <path d="m16.4 7.2 3.6-1 2.6 12.6-3.6 1z" /></>);
export const FolderIcon = () => icon(<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />);
export const DriveIcon = () => icon(<><rect x="3" y="13" width="18" height="7" rx="2" />
  <path d="M5.5 13 8 5h8l2.5 8" /><path d="M17 16.5h.01" /></>);
export const NetworkIcon = () => icon(<><rect x="3" y="4" width="18" height="7" rx="2" /><path d="M7 7.5h.01" />
  <path d="M12 11v5" /><path d="M4 19h16" /><circle cx="12" cy="19" r="1.5" /></>);
export const StarIcon = ({ filled }: { filled: boolean }) => (
  <svg className="icon" viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor"
       strokeWidth="1.6" strokeLinejoin="round">
    <path d="m12 3 2.8 5.8 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 3 1.1-6.2L3 9.7l6.2-.9z" />
  </svg>
);
export const RefreshIcon = () => icon(<><path d="M20 11a8 8 0 0 0-14.6-4.5L4 8" /><path d="M4 4v4h4" />
  <path d="M4 13a8 8 0 0 0 14.6 4.5L20 16" /><path d="M20 20v-4h-4" /></>);
export const BanIcon = () => icon(<><circle cx="12" cy="12" r="8.5" /><path d="m6 6 12 12" /></>);
export const SlidersIcon = () => icon(<><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" />
  <circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" /></>);
// the sliders with fewer, heavier parts, to read at 11px in a thumbnail's file type tag
export const EditedIcon = () => icon(<g strokeWidth="2.8"><path d="M2.5 7.5h9M19 7.5h2.5M2.5 16.5h2.5M12.5 16.5h9" />
  <circle cx="15.5" cy="7.5" r="3.2" fill="currentColor" /><circle cx="8.5" cy="16.5" r="3.2" fill="currentColor" /></g>);

// the Zone System's gray scale, dark to light
export const ZonesIcon = () => icon(<><rect x="3" y="8" width="18" height="8" rx="1.5" />
  <rect x="3" y="8" width="4.5" height="8" fill="currentColor" stroke="none" />
  <rect x="7.5" y="8" width="4.5" height="8" fill="currentColor" stroke="none" opacity="0.55" />
  <rect x="12" y="8" width="4.5" height="8" fill="currentColor" stroke="none" opacity="0.2" /></>);
// a sticking plaster, Lightroom's Remove tool
export const HealIcon = () => icon(<><rect x="2.8" y="8.2" width="18.4" height="7.6" rx="3.8" transform="rotate(-45 12 12)" />
  <rect x="9.3" y="9.3" width="5.4" height="5.4" rx="0.8" transform="rotate(-45 12 12)" /></>);
// a card going into a tray
export const ImportIcon = () => icon(<><path d="M12 3v11" /><path d="m7.5 9.5 4.5 4.5 4.5-4.5" />
  <path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></>);
export const GearIcon = () => icon(<><circle cx="12" cy="12" r="3" />
  <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></>);
// a pushpin, filled while the panel is pinned open
export const PinIcon = ({ on }: { on: boolean }) => icon(
  <><path d="M9 4h6l-1 6 3 3H7l3-3z" fill={on ? "currentColor" : "none"} /><path d="M12 13v7" /></>);
export const HelpIcon = () => icon(<><circle cx="12" cy="12" r="9" /><path d="M9.6 9.3a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.6" />
  <path d="M12 17h.01" /></>);
export const KeyboardIcon = () => icon(<><rect x="2.5" y="6" width="19" height="12" rx="2" />
  <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8" /></>);
export const LayersIcon = () => icon(<><path d="m12 3 9 5-9 5-9-5z" /><path d="m3 13 9 5 9-5" /></>);
export const PresetsIcon = () => icon(<><rect x="4" y="4" width="7" height="7" rx="1.5" /><rect x="13" y="4" width="7" height="7" rx="1.5" />
  <rect x="4" y="13" width="7" height="7" rx="1.5" /><rect x="13" y="13" width="7" height="7" rx="1.5" /></>);
export const BeforeAfterIcon = () => icon(<><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M12 4.5v15" />
                                      <path d="M12 4.5h6a2.5 2.5 0 0 1 2.5 2.5v10a2.5 2.5 0 0 1-2.5 2.5h-6z" fill="currentColor" /></>);
export const CompareIcon = () => icon(<><rect x="2.5" y="6" width="8.5" height="12" rx="1.5" />
                                  <rect x="13" y="6" width="8.5" height="12" rx="1.5" /></>);
// darktable's module cards, stacked, for the Advanced editing mode
export const ModulesIcon = () => icon(<><rect x="4" y="4" width="16" height="5" rx="1.5" /><rect x="4" y="11" width="16" height="4" rx="1.5" />
  <rect x="4" y="17" width="16" height="3" rx="1.5" /><circle cx="7" cy="6.5" r="0.6" fill="currentColor" /></>);
// two chevrons pointing in to collapse, out to expand
export const FoldIcon = ({ open }: { open: boolean }) => icon(open
  ? <><path d="m7 4 5 5 5-5" /><path d="m7 20 5-5 5 5" /></>
  : <><path d="m7 9 5-5 5 5" /><path d="m7 15 5 5 5-5" /></>);
// a counter-clockwise arrow, the usual sign for back to the defaults
export const ResetIcon = () => icon(<><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" /></>);
export const PipetteIcon = () => icon(<><path d="m12 9-8.4 8.4a2 2 0 0 0-.6 1.4V21h2.2a2 2 0 0 0 1.4-.6L15 12" />
                                   <path d="m18 9 1.4-1.4a2.1 2.1 0 1 0-3-3L15 6" /><path d="m9 6 9 9" /></>);
// a pipette carrying a dot of the tone it picks, for the black, gray and
// white point pickers; the ring is currentColor so the dot stays visible on
// both dark and light themes; no tone draws the plain pipette
export const PointPickIcon = ({ tone }: { tone?: "black" | "gray" | "white" }) => tone ? icon(<>
  <g transform="translate(-1.2 -1.2) scale(0.9)">
    <path d="m12 9-8.4 8.4a2 2 0 0 0-.6 1.4V21h2.2a2 2 0 0 0 1.4-.6L15 12" />
    <path d="m18 9 1.4-1.4a2.1 2.1 0 1 0-3-3L15 6" /><path d="m9 6 9 9" />
  </g>
  <circle cx="18.6" cy="18.6" r="4.4" strokeWidth="1.6"
          fill={tone === "black" ? "#000000" : tone === "gray" ? "#808080" : "#ffffff"} /></>) : <PipetteIcon />;
// a ruler at a slant, as Lightroom's Straighten tool
export const RulerIcon = () => icon(<g transform="rotate(-35 12 12)"><rect x="2" y="8.5" width="20" height="7" rx="1.2" />
  <path d="M6 8.5v3M10 8.5v2M14 8.5v3M18 8.5v2" /></g>);
// an arrow turning a quarter round, and a frame mirrored across its axis
export const RotateIcon = ({ right = false }: { right?: boolean }) => icon(
  <g transform={right ? undefined : "matrix(-1 0 0 1 24 0)"}>
    <rect x="9" y="10" width="11" height="10" rx="1.5" /><path d="M4 13V9a4 4 0 0 1 4-4h5" /><path d="m10.5 2.5 2.5 2.5-2.5 2.5" /></g>);
export const FlipIcon = ({ vertical = false }: { vertical?: boolean }) => icon(
  <g transform={vertical ? "rotate(90 12 12)" : undefined}>
    <path d="M12 3v18" strokeDasharray="2 2.5" /><path d="M9 6 3 18h6z" /><path d="M15 6l6 12h-6z" fill="currentColor" /></g>);
// a strip of film with its sprocket holes
export const FilmIcon = () => icon(<><rect x="4" y="2.5" width="16" height="19" rx="2" /><path d="M8 2.5v19M16 2.5v19" />
  <path d="M4 7h4M4 12h4M4 17h4M16 7h4M16 12h4M16 17h4" /></>);
// a film canister, its leader drawn out
export const FilmSimIcon = () => icon(<><rect x="3" y="6" width="9" height="13" rx="2" /><path d="M5 6V4h5v2M5 19v2h5v-2" />
  <path d="M12 9h7.5a1.5 1.5 0 0 1 0 3H17v4h-5" /><path d="M14 9v3M16.5 9v3" /></>);
export const CropIcon = () => icon(<><path d="M6 2v14a2 2 0 0 0 2 2h14" /><path d="M18 22V8a2 2 0 0 0-2-2H2" /></>);
export const ExportIcon = () => icon(<><path d="M12 15V4" /><path d="m7.5 8.5 4.5-4.5 4.5 4.5" />
                                  <path d="M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5" /></>);
export const PrintIcon = () => icon(<><path d="M7 9V4h10v5" /><rect x="3.5" y="9" width="17" height="7.5" rx="2" />
                                <path d="M7 14h10v6H7z" /></>);
export const PanelIcon = ({ side }: { side: "left" | "bottom" | "right" }) => icon(<>
  <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
  {side === "left" && <path d="M9 4.5v15" />}
  {side === "right" && <path d="M15 4.5v15" />}
  {side === "bottom" && <path d="M3.5 14.5h17" />}
</>);

// Find's analysis indicator: a spinner arc, a pause glyph and a check, drawn on 14 units
export const AnalysisSpinnerIcon = ({ still }: { still?: boolean }) => (
  <svg className={still ? undefined : "analysis-spin"} width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
    <path d="M7 2a5 5 0 0 1 5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  </svg>
);
export const AnalysisPauseIcon = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <rect x="3.5" y="3" width="2.3" height="8" rx="0.8" fill="currentColor" />
    <rect x="8.2" y="3" width="2.3" height="8" rx="0.8" fill="currentColor" />
  </svg>
);
export const AnalysisCheckIcon = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <circle cx="7" cy="7" r="6" fill="none" stroke="currentColor" strokeWidth="1.5" />
    <path d="M4.3 7.2l1.9 1.9 3.5-3.7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
// a vertical double arrow beside list lines: the order modules run in
export const ModuleOrderIcon = () => icon(<><path d="M7 4v16M4 7l3-3 3 3M4 17l3 3 3-3" /><path d="M14 8h7M14 12h7M14 16h7" /></>);
export const LockIcon = () => icon(<><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>);
export const GripIcon = () => icon(<><circle cx="9" cy="6" r="1" fill="currentColor" /><circle cx="15" cy="6" r="1" fill="currentColor" />
  <circle cx="9" cy="12" r="1" fill="currentColor" /><circle cx="15" cy="12" r="1" fill="currentColor" />
  <circle cx="9" cy="18" r="1" fill="currentColor" /><circle cx="15" cy="18" r="1" fill="currentColor" /></>);
// a 2x2 Bayer grid inside a frame, for the raw overexposed indicator
export const RawOverexposedIcon = () => icon(<>
  <rect x="4" y="4" width="8" height="8" fill="currentColor" stroke="none" opacity="0.45" />
  <rect x="12" y="4" width="8" height="8" fill="currentColor" stroke="none" opacity="0.75" />
  <rect x="4" y="12" width="8" height="8" fill="currentColor" stroke="none" opacity="0.75" />
  <rect x="12" y="12" width="8" height="8" fill="currentColor" stroke="none" opacity="0.2" />
  <rect x="4" y="4" width="16" height="16" rx="2.5" />
</>);
