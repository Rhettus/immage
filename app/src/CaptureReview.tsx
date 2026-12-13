// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useRef, useState } from "react";
import { t } from "./i18n";
import { fetchThumb, type ImageEntry } from "./library";

// the shot just taken. while scanning film it stays until an action: with no
// reference frame its first action opens Film scan for setup. With a reference
// its first action advances past the converted shot.
export function CaptureReview({ photo, seconds, filmScanning, filmReference, unconverted = false, onDismiss, onOpen, onOpenNegative }: {
  photo: ImageEntry;
  seconds: number;
  filmScanning: boolean;
  // a film-scanning session's reference frame: set, or still needed
  filmReference?: "set" | "needed";
  // true when preparation reported the shot was not converted
  unconverted?: boolean;
  onDismiss: () => void;
  onOpen: () => void;
  onOpenNegative: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [held, setHeld] = useState(false);
  const referenced = filmScanning && filmReference === "set";
  const needed = filmScanning && filmReference === "needed";
  // a reference frame converts and saves the shot before review shows it;
  // an unedited or explicitly unconverted one failed conversion
  const notConverted = referenced && (unconverted || !photo.edited);

  useEffect(() => {
    let disposed = false;
    void fetchThumb(photo.imgid, 1600, photo, false, true).then(bitmap => {
      try {
        if (disposed || !canvas.current) return;
        const target = canvas.current;
        const context = target.getContext("2d");
        if (!context) throw new Error("Capture review canvas unavailable");
        target.width = bitmap.width;
        target.height = bitmap.height;
        context.drawImage(bitmap, 0, 0);
        setStatus("ready");
      } finally {
        bitmap.close();
      }
    }).catch(() => { if (!disposed) setStatus("failed"); });
    return () => { disposed = true; };
  }, [photo]);

  useEffect(() => {
    if (status !== "ready" || held || filmScanning) return;
    const timer = window.setTimeout(onDismiss, seconds * 1000);
    return () => window.clearTimeout(timer);
  }, [status, held, filmScanning, seconds, onDismiss]);

  return <section className="om-viewer-overlay om-capture-review" aria-label={t("app.library.omReview")}>
    <canvas ref={canvas} hidden={status !== "ready"} aria-label={photo.filename} />
    {status !== "ready" && <p role="status">
      {t(status === "loading" ? "app.library.omReviewLoading" : "app.library.omReviewFailed")}
    </p>}
    <div className="om-review-controls">
      <span>{t("app.library.omReview")} · {photo.filename}</span>
      {notConverted && <span role="status" data-review-unconverted>{t("app.library.omReviewNotConverted")}</span>}
      {!filmScanning && <button className="btn small" aria-pressed={held} onClick={() => setHeld(current => !current)}>
        {t(held ? "app.library.omReviewResume" : "app.library.omReviewHold")}
      </button>}
      <button className="btn small" onClick={onOpen}>{t("app.library.omReviewOpen")}</button>
      {referenced
        ? <>
            <button className="btn small" onClick={onOpenNegative}>{t("app.library.omReviewOpenNegative")}</button>
            <button className="btn small primary" data-dismiss-review onClick={onDismiss}>
              {t("app.library.omReviewNext")}</button>
          </>
        : <>
            <button className="btn small" data-dismiss-review onClick={onDismiss}>{t("app.library.omReviewDismiss")}</button>
            <button className={filmScanning ? "btn small primary" : "btn small"} onClick={onOpenNegative}>
              {t(needed ? "app.library.omReviewPrepareReference" : "app.library.omReviewOpenNegative")}</button>
          </>}
    </div>
  </section>;
}
