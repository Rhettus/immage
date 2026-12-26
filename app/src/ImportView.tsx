// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Lightroom's import screen: the SD card importer (immporter/) over the whole
// window, below the title strip. the editor stays mounted underneath, so
// closing returns to it as it was. loaded on first use
import { lazy, Suspense } from "react";
import { X } from "lucide-react";
import type { ImportResult } from "@immporter/embed";
import { language, t } from "./i18n";
import { importText } from "./importText";

const Importer = lazy(async () => {
  const m = await import("@immporter/embed");
  return { default: m.ImmporterView };
});

// whether an import is running: Close waits for it, as the copy would go on
// without anything showing it
const CloseButton = lazy(async () => {
  const m = await import("@immporter/embed");
  return {
    default: ({ onClose }: { onClose: () => void }) => {
      const importing = m.useImporting();
      return (
        <button type="button" className="tool" disabled={importing} onClick={onClose}
                aria-label={t("library.import.close")}
                title={importing ? t("library.import.running") : t("library.import.back")}>
          <X size={16} aria-hidden="true" />
        </button>
      );
    },
  };
});

export function ImportView({ onClose, onImportDone, onShowImported, onOpenSettings }: {
  onClose: () => void;
  onImportDone: (r: ImportResult) => void;
  onShowImported: (r: ImportResult) => void;
  onOpenSettings?: () => void;
}) {
  return (
    <div className="import-view">
      <div className="import-head">
        <h1>{t("library.import.title")}</h1>
        <Suspense fallback={
          <button type="button" className="tool" onClick={onClose}
                  aria-label={t("library.import.close")}
                  title={t("library.import.back")}>
            <X size={16} aria-hidden="true" />
          </button>
        }><CloseButton onClose={onClose} /></Suspense>
      </div>
      <div className="import-body">
        <Suspense fallback={<div className="note-plain">{t("library.import.loading")}</div>}>
          <Importer labels={{
            locale: language,
            text: importText,
            usbCamera: t("library.import.labels.usbCamera"),
            mark: t("library.import.labels.mark"),
            clear: t("library.import.labels.clear"),
            marked: t("library.import.labels.marked"),
            saving: t("library.import.labels.saving"),
            error: t("library.import.labels.error"),
            folder: t("library.import.labels.folder"),
            filename: t("library.import.labels.filename"),
            suggestions: t("library.import.labels.suggestions"),
            backup: t("library.import.labels.backup"),
            backupHint: t("library.import.labels.backupHint"),
            backupChoose: t("library.import.labels.backupChoose"),
            backupBrowse: t("library.import.labels.backupBrowse"),
            backupCopied: (n: number) => t("library.import.labels.backupCopied", { n, count: n }),
            backupFailed: (n: number) => t("library.import.labels.backupFailed", { n, count: n }),
            backupFailedFile: t("library.import.labels.backupFailedFile"),
            precullSection: t("library.import.labels.precullSection"),
            importOnlyMarked: t("library.import.labels.importOnlyMarked"),
            importOnlyMarkedHint: t("library.import.labels.importOnlyMarkedHint"),
            filterMarked: t("library.import.labels.filterMarked"),
            filterRejected: t("library.import.labels.filterRejected"),
            pick: t("library.import.labels.pick"),
            reject: t("library.import.labels.reject"),
            unflag: t("library.import.labels.unflag"),
            stars: (n: number) => t("library.import.labels.stars", { n, count: n }),
            autoAdvance: t("library.import.labels.autoAdvance"),
            fit: t("library.import.labels.fit"),
            zoomHint: t("library.import.labels.zoomHint"),
            preview: t("library.import.labels.preview"),
            close: t("library.import.labels.close"),
            help: (label: string) => t("prefs.help", { label }),
            previous: t("library.import.labels.previous"),
            next: t("library.import.labels.next"),
            loadingPreview: t("library.import.labels.loadingPreview"),
            previewFailed: t("library.import.labels.previewFailed"),
            includeInImport: t("library.import.labels.includeInImport"),
            tokenNames: {
              filename: t("library.import.tokens.filename"),
              original: t("library.import.tokens.original"),
              999: t("library.import.tokens.999"),
              9999: t("library.import.tokens.9999"),
              datecaptured: t("library.import.tokens.datecaptured"),
              timecaptured: t("library.import.tokens.timecaptured"),
              seq: t("library.import.tokens.seq"),
              counter: t("library.import.tokens.counter"),
              year: t("library.import.tokens.year"),
              month: t("library.import.tokens.month"),
              day: t("library.import.tokens.day"),
              YYYY: t("library.import.tokens.YYYY"),
              YY: t("library.import.tokens.YY"),
              MMMM: t("library.import.tokens.MMMM"),
              MMM: t("library.import.tokens.MMM"),
              MM: t("library.import.tokens.MM"),
              M: t("library.import.tokens.M"),
              DD: t("library.import.tokens.DD"),
              D: t("library.import.tokens.D"),
              HH: t("library.import.tokens.HH"),
              mm: t("library.import.tokens.mm"),
              ss: t("library.import.tokens.ss"),
              make: t("library.import.tokens.make"),
              camera: t("library.import.tokens.camera"),
              lens: t("library.import.tokens.lens"),
              focal_length: t("library.import.tokens.focal_length"),
              aperture: t("library.import.tokens.aperture"),
              speed: t("library.import.tokens.speed"),
            },
          }} onImportDone={onImportDone} onShowImported={onShowImported} onOpenSettings={onOpenSettings} />
        </Suspense>
      </div>
    </div>
  );
}
