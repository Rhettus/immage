// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the open image's metadata as Lightroom's Metadata panel lays it out: its
// text fields, rating and labels editable, its EXIF shown
import { useEffect, useRef, useState } from "react";
import { Pencil } from "lucide-react";
import { formatNumber, t } from "./i18n";
import { LocationEditor } from "./LocationEditor";
import { baseName } from "./paths";
import { LABEL_COLORS, isVideo, type Exif, type ImageEntry } from "./library";
import { starMeta } from "./starRating";


export type TextFields = { title: string; description: string; rights: string; creator: string; lens_override?: string };

// Lightroom's names for darktable's fields
const EDITABLE: [keyof TextFields, string][] = [
  ["title", t("dialogs.metadata.field.title")], ["description", t("dialogs.metadata.field.caption")],
  ["rights", t("dialogs.metadata.field.copyright")], ["creator", t("dialogs.metadata.field.creator")],
];

type FullExif = Exif & {
  crop_factor: number; white_balance: string; flash: string; exposure_program: string;
  metering_mode: string; file_width: number; file_height: number;
};

// darktable's "not recorded" for floats is -FLT_MAX or 0
export const known = (v: number | undefined) => v !== undefined && Number.isFinite(v) && Math.abs(v) < 1e30;

// the shot's ISO, focal length, aperture and shutter speed, as Lightroom
// lists them under its histogram; a value the camera did not record is left out
export function exposureLine(e: Exif): string[] {
  return [
    known(e.iso) && e.iso > 0 ? `ISO ${Math.round(e.iso)}` : "",
    known(e.focal_length) && e.focal_length > 0 ? `${+e.focal_length.toFixed(1)} mm` : "",
    known(e.aperture) && e.aperture > 0 ? `ƒ / ${+e.aperture.toFixed(1)}` : "",
    shutter(e.exposure),
  ].filter(Boolean);
}

export function shutter(t: number): string {
  if (!known(t) || t <= 0) return "";
  if (t >= 1) return `${+t.toFixed(1)} sec`;
  return `1/${Math.round(1 / t)} sec`;
}

export function captureDate(exif: string): string {
  // "YYYY:MM:DD HH:MM:SS.mmm"
  const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2})/.exec(exif);
  if (!m) return exif;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function MetadataPanel({ image, text, editableLens, captionBatchCount = 0, batchIdentity = "", onApplyCaption, onText, onLens, onMeta, onLocationSaved, onCaptureTime, open, onToggle }: {
  image: ImageEntry | null;
  text: TextFields | null;
  editableLens: boolean;
  captionBatchCount?: number;
  batchIdentity?: string;
  onApplyCaption?: (value: string) => void | Promise<void>;
  onText: (field: keyof TextFields, value: string) => void;
  onLens?: (value: string) => void | Promise<void>;
  onMeta: (fields: Partial<ImageEntry>) => void;
  onCaptureTime: () => void;
  onLocationSaved: (location: NonNullable<ImageEntry["location"]> | null) => void;
  open: boolean;
  onToggle: (alt: boolean) => void;
}) {
  const [batchSaving, setBatchSaving] = useState(false);
  const applyBatch = (operation: ((value: string) => void | Promise<void>) | undefined, value: string) => {
    if (!operation || batchSaving) return;
    setBatchSaving(true);
    requestAnimationFrame(() => {
      void Promise.resolve().then(() => operation(value)).finally(() => {
        setBatchSaving(false);
      });
    });
  };
  if (!image) return null;
  const video = isVideo(image);
  const e = image.exif as FullExif;
  const lensLabel = t("dialogs.metadata.exif.lens");
  const lens = e.lens?.trim() ?? "";
  const detectedLens = /^(?:n\/a|none|unknown|\(unknown\)|other lens|manual lens|unknown lens.*|unknown \(.*|no lens.*|0x[0-9a-f]+|[0-9 .+()/\-]*)$/i.test(lens)
    ? "" : lens;
  const lensValue = text?.lens_override || detectedLens;
  const folder = image.path.slice(0, image.path.length - image.filename.length - 1);
  const mp = e.file_width * e.file_height / 1e6;
  const rows: [string, string][] = [
    [t("dialogs.metadata.exif.fileDimensions"), e.file_width ? `${e.file_width} × ${e.file_height}` : ""],
    [t("dialogs.metadata.exif.megapixels"), mp ? `${mp.toFixed(1)} MP` : ""],
    [t("dialogs.metadata.exif.subjectDistance"), known(e.focus_distance) && e.focus_distance > 0 ? `${+e.focus_distance.toFixed(2)} m` : ""],
    [t("dialogs.metadata.exif.focalLength"), known(e.focal_length) && e.focal_length > 0 ? `${+e.focal_length.toFixed(1)} mm` : ""],
    [t("dialogs.metadata.exif.focalLength35mm"), known(e.crop_factor) && e.crop_factor > 0 && e.focal_length > 0
      ? `${Math.round(e.focal_length * e.crop_factor)} mm` : ""],
    [t("dialogs.metadata.exif.fStop"), known(e.aperture) && e.aperture > 0 ? `ƒ / ${+e.aperture.toFixed(1)}` : ""],
    [t("dialogs.metadata.exif.shutterSpeed"), shutter(e.exposure)],
    [t("dialogs.metadata.exif.isoSpeed"), known(e.iso) && e.iso > 0 ? `ISO ${Math.round(e.iso)}` : ""],
    [t("dialogs.metadata.exif.exposureBias"), known(e.exposure_bias) && e.exposure_bias !== 0
      ? `${e.exposure_bias > 0 ? "+" : ""}${+e.exposure_bias.toFixed(2)} EV` : ""],
    [t("dialogs.metadata.exif.flash"), e.flash],
    [t("dialogs.metadata.exif.exposureProgram"), e.exposure_program],
    [t("dialogs.metadata.exif.meteringMode"), e.metering_mode],
    [t("dialogs.metadata.exif.whiteBalance"), e.white_balance],
    [lensLabel, editableLens ? "" : lensValue],
    [t("dialogs.metadata.exif.model"), e.model],
    [t("dialogs.metadata.exif.make"), e.maker],
  ];
  return (
    <div className="panel metadata">
      <div className={`panel-title${open ? " open" : ""}`} onClick={(e) => onToggle(e.altKey)}>
        <span>{t("dialogs.metadata.title")}</span>
        <svg className={`chevron${open ? " open" : ""}`} viewBox="0 0 24 24" fill="none" stroke="currentColor"
             strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 15 6-6 6 6" /></svg>
      </div>
      {open && (
        <>
        <div className="meta-grid">
          <span className="k">{t("dialogs.metadata.fileName")}</span><span className="v" title={image.filename}>{image.filename}</span>
          <span className="k">{t("dialogs.metadata.folder")}</span><span className="v" title={folder}>{baseName(folder)}</span>
          <span className="k">{t("dialogs.metadata.captureDate")}</span><span className="v">
            {e.datetime ? captureDate(e.datetime) : ""}{" "}
            {!video && image.imgid > 0 ? <button className="tool" onClick={onCaptureTime}
              title={t("dialogs.metadata.adjustCaptureTimeHint")} aria-label={t("dialogs.metadata.adjustCaptureTime")}><Pencil size={13} /></button> : null}
          </span>
          {!video && EDITABLE.map(([field, label]) => (
            <TextRow key={`${image.imgid}-${field}${field === "description" ? batchIdentity : ""}`} label={label} value={text?.[field] ?? ""}
                     disabled={!text || batchSaving} applyLabel={field === "description" && captionBatchCount > 1
                       ? batchSaving ? t("dialogs.metadata.applying") : t("dialogs.metadata.applyToSelected", { n: formatNumber(captionBatchCount) }) : undefined}
                     onApply={field === "description" ? (value) => applyBatch(onApplyCaption, value) : undefined}
                     onCommit={(v) => onText(field, v)} />
          ))}
          {editableLens && <TextRow key={`${image.imgid}-lens-override${batchIdentity}`} label={lensLabel}
            value={lensValue} disabled={!text || batchSaving} trim
            applyLabel={captionBatchCount > 1 ? batchSaving ? t("dialogs.metadata.applying")
              : t("dialogs.metadata.applyToSelected", { n: formatNumber(captionBatchCount) }) : undefined}
            onApply={(value) => applyBatch(onLens, value)} onCommit={(v) => (onLens ?? ((value) => onText("lens_override", value)))(v)} />}
          <span className="k">{t("dialogs.metadata.rating")}</span>
          <span className="v stars-edit">
            {[1, 2, 3, 4, 5].map((n) => (
              <button key={n} className={!image.rejected && image.rating >= n ? "on" : ""}
                      title={t("dialogs.metadata.ratingStars", { count: n })}
                      onClick={() => onMeta(starMeta(image, n))}>★</button>
            ))}
          </span>
          <span className="k">{t("dialogs.metadata.label")}</span>
          <span className="v labels-edit">
            {LABEL_COLORS.map((c, k) => (
              <button key={c} className={`swatch${image.labels & (1 << k) ? " on" : ""}`} style={{ background: c }}
                      onClick={() => onMeta({ labels: image.labels ^ (1 << k) })} />
            ))}
          </span>
          <span className="gap" />
          {rows.filter(([, v]) => v).map(([k, v]) => (
            <Row key={k} k={k} v={v} />
          ))}
        </div>
        {!video && <LocationEditor key={image.imgid} image={image} onSaved={onLocationSaved} />}
        </>
      )}
    </div>
  );
}

const Row = ({ k, v }: { k: string; v: string }) => (
  <><span className="k">{k}</span><span className="v" title={v}>{v}</span></>
);

// committed on Enter or when focus leaves, as Lightroom does; Escape
// restores the stored value
function TextRow({ label, value, disabled, trim, applyLabel, onApply, onCommit }: {
  label: string; value: string; disabled: boolean; trim?: boolean;
  applyLabel?: string; onApply?: (value: string) => void; onCommit: (v: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const canceled = useRef(false);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (canceled.current) { canceled.current = false; return; }
    if (applyLabel && onApply) return;
    const next = trim ? draft.trim() : draft;
    if (next !== value) onCommit(next);
    setDraft(next || value);
  };
  const apply = () => {
    if (canceled.current) { canceled.current = false; return; }
    const next = trim ? draft.trim() : draft;
    onApply?.(next);
    setDraft(next);
  };
  return (
    <>
      <span className="k">{label}</span>
      <div className="v meta-text-control"><input className="field" aria-label={label} value={draft} disabled={disabled}
             onChange={(e) => setDraft(e.target.value)} onBlur={commit}
             onKeyDown={(e) => {
               if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                 if (applyLabel && onApply) apply();
                 else (e.target as HTMLInputElement).blur();
               }
               if (e.key === "Escape") {
                 canceled.current = true;
                 setDraft(value);
                 e.currentTarget.blur();
                 e.stopPropagation();
               }
             }} />
      {applyLabel && onApply && <button className="btn small" disabled={disabled}
        onClick={apply}>{applyLabel}</button>}
      </div>
    </>
  );
}
