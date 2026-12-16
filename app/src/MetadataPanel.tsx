// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the open image's metadata as Lightroom's Metadata panel lays it out: its
// text fields, rating and labels editable, its EXIF shown
import { useEffect, useRef, useState } from "react";
import { Pencil } from "lucide-react";
import { formatNumber, t } from "./i18n";
import { LocationEditor } from "./LocationEditor";
import { baseName } from "./paths";
import { LABEL_COLORS, isVideo, usableLensLabel, type Exif, type ImageEntry } from "./library";
import { shownRating, starMeta } from "./starRating";
import { batchLabels, batchLens, batchRating, batchStarMeta, batchText, shouldConfirmBatchMetadata, SKIP_BATCH_METADATA_CONFIRMATION_KEY, type Shown } from "./metaBatch";
import { BatchMetadataDialog } from "./BatchMetadataDialog";
import { settings } from "./settings";
import { Collapse } from "./Collapse";
import { PanelHead } from "./PanelCard";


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

export function MetadataPanel({ image, text, editableLens, batch = [], onBatchText, onBatchMeta, onBatchLocation, onText, onMeta, onLocationSaved, onCaptureTime, open, onToggle }: {
  image: ImageEntry | null;
  text: TextFields | null;
  editableLens: boolean;
  // the photos edited together when more than one is selected: every text
  // field, the stars and the labels apply to all of them
  batch?: ImageEntry[];
  onBatchText?: (field: keyof TextFields, value: string) => void | Promise<void>;
  onBatchMeta?: (fields: Partial<ImageEntry>) => void;
  onBatchLocation?: (targets: ImageEntry[], location: NonNullable<ImageEntry["location"]> | null) => void | Promise<void>;
  onText: (field: keyof TextFields, value: string) => void;
  onMeta: (fields: Partial<ImageEntry>) => void;
  onCaptureTime: () => void;
  onLocationSaved: (location: NonNullable<ImageEntry["location"]> | null) => void;
  open: boolean;
  onToggle: (alt: boolean) => void;
}) {
  const many = batch.length > 1 && !!onBatchText;
  const batchIdentity = many ? batch.map((photo) => photo.imgid).join(",") : "";
  const [pendingBatch, setPendingBatch] = useState<{ label: string; value: string; count: number; run: () => void } | null>(null);
  const [revertTick, setRevertTick] = useState(0);
  useEffect(() => { setPendingBatch(null); }, [batchIdentity, many]);
  if (!image) return null;
  const video = isVideo(image);
  const e = image.exif as FullExif;
  const lensLabel = t("dialogs.metadata.exif.lens");
  const detectedLens = usableLensLabel(e.lens);
  const shownText = (field: keyof TextFields): Shown => many ? batchText(batch, field) : { value: text?.[field] ?? "", mixed: false };
  const lens: Shown = many ? batchLens(batch, usableLensLabel) : { value: text?.lens_override || detectedLens, mixed: false };
  const lensValue = lens.value;
  // a change for several photos asks first, unless the user turned that off
  const confirmFirst = (label: string, value: string, count: number, run: () => void) => {
    if (shouldConfirmBatchMetadata(count, settings.get(SKIP_BATCH_METADATA_CONFIRMATION_KEY))) setPendingBatch({ label, value, count, run });
    else run();
  };
  const commitText = (field: keyof TextFields, label: string, value: string) => {
    if (!many) { onText(field, value); return; }
    confirmFirst(label, value, batch.length, () => void onBatchText!(field, value));
  };
  // App passes no batch when a video is selected, so every photo here takes a location
  const located = many && onBatchLocation ? batch : [];
  const saveLocations = (location: NonNullable<ImageEntry["location"]> | null) =>
    confirmFirst(t("library.location.title"), location ? `${location.latitude}, ${location.longitude}` : "", located.length,
      () => void onBatchLocation!(located, location));
  const cancelBatch = () => {
    setPendingBatch(null);
    setRevertTick((n) => n + 1);
  };
  const confirmBatch = (skipConfirmation: boolean) => {
    if (!pendingBatch) return;
    const { run } = pendingBatch;
    setPendingBatch(null);
    if (skipConfirmation) settings.set(SKIP_BATCH_METADATA_CONFIRMATION_KEY, "1");
    run();
  };
  const stars = many ? batchRating(batch) : shownRating(image);
  const labels = many ? batchLabels(batch) : image.labels;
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
      <PanelHead title={t("dialogs.metadata.title")} open={open} onToggle={onToggle} />
      <Collapse open={open}>
        <>
        <div className="meta-grid">
          <span className="k">{t("dialogs.metadata.fileName")}</span><span className="v" title={image.filename}>{image.filename}</span>
          <span className="k">{t("dialogs.metadata.folder")}</span><span className="v" title={folder}>{baseName(folder)}</span>
          <span className="k">{t("dialogs.metadata.captureDate")}</span><span className="v">
            {e.datetime ? captureDate(e.datetime) : ""}{" "}
            {!video && image.imgid > 0 ? <button className="tool" onClick={onCaptureTime}
              title={t("dialogs.metadata.adjustCaptureTimeHint")} aria-label={t("dialogs.metadata.adjustCaptureTime")}><Pencil size={13} /></button> : null}
          </span>
          {many && <div className="meta-batch" role="status">{t("dialogs.metadata.editingMany", { n: batch.length, count: formatNumber(batch.length) })}</div>}
          {!video && EDITABLE.map(([field, label]) => {
            const shown = shownText(field);
            return <TextRow key={`${image.imgid}-${field}${batchIdentity}`} label={label} value={shown.value} mixed={shown.mixed}
                            disabled={!text} resetToken={revertTick} onCommit={(v) => commitText(field, label, v)} />;
          })}
          {editableLens && <TextRow key={`${image.imgid}-lens-override${batchIdentity}`} label={lensLabel}
            value={lensValue} mixed={lens.mixed} disabled={!text} trim resetToken={revertTick}
            onCommit={(v) => commitText("lens_override", lensLabel, v)} />}
          <span className="k">{t("dialogs.metadata.rating")}</span>
          <span className="v stars-edit">
            {[1, 2, 3, 4, 5].map((n) => (
              <button key={n} className={stars !== null && stars >= n ? "on" : ""}
                      title={t("dialogs.metadata.ratingStars", { count: n })}
                      onClick={() => many && onBatchMeta ? onBatchMeta(batchStarMeta(batch, n)) : onMeta(starMeta(image, n))}>★</button>
            ))}
          </span>
          <span className="k">{t("dialogs.metadata.label")}</span>
          <span className="v labels-edit">
            {LABEL_COLORS.map((c, k) => (
              <button key={c} className={`swatch${labels & (1 << k) ? " on" : ""}`} style={{ background: c }}
                      onClick={() => many && onBatchMeta ? onBatchMeta({ labels: 1 << k }) : onMeta({ labels: image.labels ^ (1 << k) })} />
            ))}
          </span>
          <span className="gap" />
          {rows.filter(([, v]) => v).map(([k, v]) => (
            <Row key={k} k={k} v={v} />
          ))}
        </div>
        {!video && <LocationEditor key={image.imgid} image={image} onSaved={onLocationSaved}
          batch={located.length > 1 ? located : []} onBatchSave={saveLocations} />}
        {pendingBatch && <BatchMetadataDialog fieldLabel={pendingBatch.label} value={pendingBatch.value}
          count={pendingBatch.count} onClose={cancelBatch} onConfirm={confirmBatch} />}
        </>
      </Collapse>
    </div>
  );
}

const Row = ({ k, v }: { k: string; v: string }) => (
  <><span className="k">{k}</span><span className="v" title={v}>{v}</span></>
);

// committed on Enter or when focus leaves, as Lightroom does, and only when
// the text was changed; a field that differs between several photos starts
// empty ("Mixed") and so writes nothing until typed in. Escape restores the
// stored value
function TextRow({ label, value, mixed, disabled, trim, resetToken, onCommit }: {
  label: string; value: string; mixed: boolean; disabled: boolean; trim?: boolean; resetToken?: number; onCommit: (v: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const canceled = useRef(false);
  const dirty = useRef(false);
  useEffect(() => { setDraft(value); dirty.current = false; }, [value, resetToken]);
  const commit = () => {
    if (canceled.current) { canceled.current = false; return; }
    if (!dirty.current) return;
    dirty.current = false;
    const next = trim ? draft.trim() : draft;
    if (next !== value) onCommit(next);
    setDraft(trim ? (next || value) : next);
  };
  return (
    <>
      <span className="k">{label}</span>
      <div className="v meta-text-control"><input className="field" aria-label={label} value={draft} disabled={disabled}
             placeholder={mixed ? t("dialogs.metadata.mixed") : undefined}
             onChange={(e) => { dirty.current = true; setDraft(e.target.value); }} onBlur={commit}
             onKeyDown={(e) => {
               if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                 e.preventDefault();
                 (e.target as HTMLInputElement).blur();
               }
               if (e.key === "Escape") {
                 canceled.current = true;
                 dirty.current = false;
                 setDraft(value);
                 e.currentTarget.blur();
                 e.stopPropagation();
               }
             }} />
      </div>
    </>
  );
}
