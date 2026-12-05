import { createPortal } from "react-dom";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { commands } from "./commands";
import { t, formatNumber } from "./i18n";
import type { ImageEntry } from "./library";
import { settings } from "./settings";
import { CaptureReview } from "./CaptureReview";

const REVIEW_SECONDS_KEY = "immage.captureReviewSeconds";
const REVIEW_SECONDS = [3, 5, 10];

const messages: Record<string, string> = {
  starting: "app.library.omPreviewStarting",
  stopping: "app.library.omPreviewStopping",
  stalled: "app.library.omPreviewStalled",
  failed: "app.library.omPreviewFailed",
  recovery: "app.library.omPreviewRecovery",
  discardFailed: "app.library.omPreviewDiscardFailed",
  busy: "app.library.omPreviewBusy",
  settings: "app.library.omSettings",
};

export function OmPreview({ address, name, guid, disabled, recoveryCheck, capturing, onCapture, images, onOpenCapture, showViewer, viewer }: {
  address: string;
  name: string;
  guid: string;
  disabled: boolean;
  recoveryCheck: number;
  capturing: boolean;
  onCapture: () => Promise<string | undefined>;
  images: readonly ImageEntry[];
  onOpenCapture: (photo: ImageEntry) => void;
  showViewer: () => void;
  viewer: RefObject<HTMLElement | null>;
}) {
  const [id, setId] = useState<number | null>(null);
  const [status, setStatus] = useState("ended");
  const [checking, setChecking] = useState(true);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [image, setImage] = useState<string>();
  const [reviewFilename, setReviewFilename] = useState<string>();
  const [reviewSeconds, setReviewSeconds] = useState(() => {
    const value = Number(settings.get(REVIEW_SECONDS_KEY));
    return REVIEW_SECONDS.includes(value) ? value : 3;
  });
  const dismissReview = useCallback(() => setReviewFilename(undefined), []);
  const review = reviewFilename ? images.find(photo => photo.filename === reviewFilename
    && (photo.version ?? 0) === 0) : undefined;
  const url = useRef<string | undefined>(undefined);
  const session = useRef<number | null>(null);
  const mounted = useRef(false);
  const pending = useRef(false);
  const running = id !== null;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (session.current !== null) void commands.stopOmPreview(session.current).catch(console.warn);
      if (url.current) URL.revokeObjectURL(url.current);
    };
  }, []);

  useEffect(() => {
    if (id !== null) return;
    let stale = false;
    setChecking(true);
    void commands.omPreviewRecoveryPending().then(
      exists => { if (!stale && exists) setStatus("recovery"); },
      () => { if (!stale) setStatus("failed"); },
    ).finally(() => { if (!stale) setChecking(false); });
    return () => { stale = true; };
  }, [id, recoveryCheck]);

  useEffect(() => {
    if (id === null) return;
    let stopped = false;
    let timer = 0;
    let sequence = 0;
    let failures = 0;
    const poll = async () => {
      try {
        const next = await commands.omPreviewStatus(id);
        if (stopped) return;
        setStatus(next.status);
        if (["ended", "failed", "recovery"].includes(next.status)) {
          session.current = null;
          setId(null);
          if (url.current) URL.revokeObjectURL(url.current);
          url.current = undefined;
          setImage(undefined);
          return;
        }
        if (next.sequence !== sequence && next.status !== "stopping") {
          const jpeg = await commands.omPreviewFrame(id, next.sequence);
          if (stopped) return;
          if (jpeg.byteLength) {
            sequence = next.sequence;
            const previous = url.current;
            url.current = URL.createObjectURL(new Blob([jpeg], { type: "image/jpeg" }));
            setImage(url.current);
            if (previous) URL.revokeObjectURL(previous);
          }
        }
        failures = 0;
      } catch {
        if (stopped) return;
        if (++failures >= 3) {
          setStatus("stopping");
          void commands.stopOmPreview(id).catch(console.warn);
        }
      }
      if (!stopped) timer = window.setTimeout(poll, 65);
    };
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [id]);

  useEffect(() => {
    if (!reviewFilename || review) return;
    // Allow a full Library registration request and the next watch poll.
    const timer = window.setTimeout(dismissReview, 45_000);
    return () => window.clearTimeout(timer);
  }, [reviewFilename, review, dismissReview]);

  const capture = async () => {
    dismissReview();
    showViewer();
    const filename = await onCapture();
    if (mounted.current && filename) setReviewFilename(filename);
  };

  const start = async (recover: boolean) => {
    if (pending.current || session.current !== null) return;
    pending.current = true;
    dismissReview();
    if (!recover) showViewer();
    setConfirmDiscard(false);
    setStatus(recover ? "stopping" : "starting");
    try {
      const next = await commands.startOmPreview(address, name, guid, recover);
      if (!mounted.current) {
        await commands.stopOmPreview(next);
        return;
      }
      session.current = next;
      setId(next);
    } catch (error) {
      if (mounted.current) {
        setStatus(recover ? "recovery" : messages[String(error)] ? String(error) : "failed");
      }
    } finally {
      pending.current = false;
    }
  };

  const stop = () => {
    if (id === null) return;
    setStatus("stopping");
    void commands.stopOmPreview(id).catch(() => setStatus("failed"));
  };

  const discard = async () => {
    if (pending.current) return;
    pending.current = true;
    setConfirmDiscard(false);
    setStatus("stopping");
    try {
      await commands.discardOmPreviewRecovery(address, name, guid);
      if (mounted.current) setStatus("ended");
    } catch {
      if (mounted.current) setStatus("discardFailed");
    } finally {
      pending.current = false;
    }
  };
  const needsRecovery = status === "recovery" || status === "discardFailed";

  const busy = disabled || capturing || checking || status === "starting" || status === "stopping";

  return <>
    {image && viewer.current && createPortal(
      <div className="om-viewer-overlay om-live-view">
        <img className="om-preview" src={image} alt={t("app.library.omPreviewImage")} draggable={false} />
      </div>,
      viewer.current,
    )}
    {review && viewer.current && createPortal(
      <CaptureReview key={review.imgid} photo={review} seconds={reviewSeconds}
        onDismiss={dismissReview} onOpen={() => {
          dismissReview();
          showViewer();
          onOpenCapture(review);
        }} />,
      viewer.current,
    )}
    {messages[status] && <div role="status">{t(messages[status])}</div>}
    {running
      ? <button className="btn om-preview-stop" disabled={status === "stopping"} onClick={stop}>
        {t("app.library.omPreviewStop")}
      </button>
      : <button className="btn om-preview-start" disabled={busy}
        onClick={() => void start(needsRecovery)}>
        {t(needsRecovery ? "app.library.omPreviewRestore" : "app.library.omPreviewStart")}
      </button>}
    <button className="btn om-take-photo" disabled={busy || running || needsRecovery}
      onClick={() => void capture()}>
      {t(capturing ? "app.library.omTakingPhoto" : "app.library.omTakePhoto")}
    </button>
    <label>{t("app.library.omReviewDuration")}
      <select className="field" value={reviewSeconds} onChange={(event) => {
        const seconds = Number(event.target.value);
        setReviewSeconds(seconds);
        settings.set(REVIEW_SECONDS_KEY, String(seconds));
      }}>
        {REVIEW_SECONDS.map(seconds => <option key={seconds} value={seconds}>
          {t("app.library.omReviewSeconds", { seconds: formatNumber(seconds) })}
        </option>)}
      </select>
    </label>
    {needsRecovery && (confirmDiscard
      ? <>
        <div>{t("app.library.omPreviewDiscardConfirm")}</div>
        <button className="btn" disabled={disabled} onClick={() => void discard()}>
          {t("app.library.omPreviewDiscard")}
        </button>
        <button className="btn" onClick={() => setConfirmDiscard(false)}>
          {t("app.library.omPreviewKeep")}
        </button>
      </>
      : <button className="btn" disabled={disabled} onClick={() => setConfirmDiscard(true)}>
        {t("app.library.omPreviewDiscard")}
      </button>)}
  </>;
}
