import { createPortal } from "react-dom";
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { commands, type OmExposureChange } from "./commands";
import { t, formatNumber } from "./i18n";
import type { ImageEntry } from "./library";
import { defaultReviewDuration, reviewDurations, saveDefaultReviewDuration } from "./ShootingSessions";
import { OmExposureControls } from "./OmExposure";
import { CaptureReview } from "./CaptureReview";
import { LiveHistogram } from "./LiveHistogram";
import { ShutterButton } from "./ShutterButton";

const PREVIEW_STOP_TIMEOUT_MS = 25_000;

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

export function OmPreview({ address, name, guid, disabled, recoveryCheck, capturing, sessionReviewSeconds, onCapture, images, onOpenCapture, showViewer, viewer, filmScanning, histogramHost, footer, renderCards }: {
  address: string;
  name: string;
  guid: string;
  disabled: boolean;
  recoveryCheck: number;
  capturing: boolean;
  sessionReviewSeconds?: number;
  onCapture: () => Promise<string | undefined>;
  images: readonly ImageEntry[];
  onOpenCapture: (photo: ImageEntry, negative: boolean) => void;
  showViewer: () => void;
  viewer: RefObject<HTMLElement | null>;
  filmScanning: boolean;
  histogramHost: HTMLDivElement | null;
  footer: HTMLDivElement | null;
  renderCards: (camera: ReactNode, capture: ReactNode) => ReactNode;
}) {
  const [action, setAction] = useState<"exposure" | "capture" | null>(null);
  const [id, setId] = useState<number | null>(null);
  const [status, setStatus] = useState("ended");
  const [checking, setChecking] = useState(true);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [image, setImage] = useState<string>();
  const [reviewFilename, setReviewFilename] = useState<string>();
  const [lastFilename, setLastFilename] = useState<string>();
  const [defaultSeconds, setDefaultSeconds] = useState(defaultReviewDuration);
  const reviewSeconds = sessionReviewSeconds ?? defaultSeconds;
  const dismissReview = useCallback(() => setReviewFilename(undefined), []);
  const review = reviewFilename ? images.find(photo => photo.filename === reviewFilename
    && (photo.version ?? 0) === 0) : undefined;
  const url = useRef<string | undefined>(undefined);
  const session = useRef<number | null>(null);
  const mounted = useRef(false);
  const pending = useRef(false);
  const cameraAction = useRef(false);
  const running = id !== null;
  const clearImage = useCallback(() => {
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = undefined;
    setImage(undefined);
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (session.current !== null) void commands.stopOmPreview(session.current).catch(console.warn);
      if (url.current) URL.revokeObjectURL(url.current);
    };
  }, []);

  useEffect(() => {
    if (id !== null || cameraAction.current) return;
    let stale = false;
    setChecking(true);
    void commands.omPreviewRecoveryPending().then(
      exists => { if (!stale && exists) setStatus("recovery"); },
      () => { if (!stale) setStatus("failed"); },
    ).finally(() => { if (!stale) setChecking(false); });
    return () => { stale = true; };
  }, [id, recoveryCheck, action]);

  useEffect(() => {
    if (id === null) return;
    let stopped = false;
    let timer = 0;
    let sequence = 0;
    let failures = 0;
    const poll = async () => {
      try {
        const next = await commands.omPreviewStatus(id);
        if (stopped || session.current !== id) return;
        setStatus(next.status);
        if (["ended", "failed", "recovery"].includes(next.status)) {
          session.current = null;
          setId(null);
          if (!cameraAction.current) clearImage();
          return;
        }
        if (next.sequence !== sequence && next.status !== "stopping") {
          const jpeg = await commands.omPreviewFrame(id, next.sequence);
          if (stopped || session.current !== id) return;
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
        if (stopped || session.current !== id) return;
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
  }, [id, clearImage]);

  useEffect(() => {
    if (!reviewFilename || review) return;
    // Allow a full Library registration request and the next watch poll.
    const timer = window.setTimeout(dismissReview, 45_000);
    return () => window.clearTimeout(timer);
  }, [reviewFilename, review, dismissReview]);

  const start = async (recover: boolean) => {
    if (pending.current || session.current !== null) return false;
    pending.current = true;
    dismissReview();
    if (!recover) showViewer();
    setConfirmDiscard(false);
    setStatus(recover ? "stopping" : "starting");
    try {
      const next = await commands.startOmPreview(address, name, guid, recover);
      if (!mounted.current) {
        await commands.stopOmPreview(next);
        return false;
      }
      session.current = next;
      setId(next);
      return true;
    } catch (error) {
      if (mounted.current) {
        setStatus(recover ? "recovery" : messages[String(error)] ? String(error) : "failed");
      }
      return false;
    } finally {
      pending.current = false;
    }
  };

  const withPausedPreview = async <T,>(kind: "exposure" | "capture", run: () => Promise<T>) => {
    if (cameraAction.current) throw new Error("busy");
    cameraAction.current = true;
    setAction(kind);
    const previewId = session.current;
    let resume = false;
    try {
      if (previewId !== null) {
        setStatus("stopping");
        await commands.stopOmPreview(previewId);
        const deadline = performance.now() + PREVIEW_STOP_TIMEOUT_MS;
        while (mounted.current && performance.now() < deadline) {
          const result = await commands.omPreviewStatus(previewId);
          if (!mounted.current) break;
          if (result.status === "ended") {
            session.current = null;
            setId(null);
            resume = true;
            break;
          }
          if (result.status === "recovery" || result.status === "failed") {
            setStatus(result.status);
            break;
          }
          await new Promise<void>(resolve => window.setTimeout(resolve, 65));
        }
        if (!mounted.current || !resume) throw new Error("preview");
      }
      return await run();
    } finally {
      if (mounted.current) {
        if (previewId !== null && !(resume && await start(false))) clearImage();
        if (mounted.current) setAction(null);
      }
      cameraAction.current = false;
    }
  };

  const updateExposure = (change: OmExposureChange | null) =>
    withPausedPreview("exposure", () => commands.omExposure(address, name, guid, change));

  const capture = async () => {
    if (cameraAction.current || pending.current) return;
    dismissReview();
    showViewer();
    try {
      const filename = await withPausedPreview("capture", onCapture);
      if (mounted.current && filename) {
        setLastFilename(filename);
        setReviewFilename(filename);
      }
    } catch {
      if (mounted.current) setStatus(current => current === "recovery" ? current : "failed");
    }
  };

  const stop = () => {
    const previewId = session.current;
    if (previewId === null) return;
    setStatus("stopping");
    void commands.stopOmPreview(previewId).catch(() => setStatus("failed"));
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
  const openReview = (photo: ImageEntry, negative: boolean) => {
    dismissReview();
    stop();
    showViewer();
    onOpenCapture(photo, negative);
  };

  const lastCapture = lastFilename && images.find(photo => photo.filename === lastFilename && (photo.version ?? 0) === 0);
  return <>
    {image && histogramHost && createPortal(
      <LiveHistogram image={image} paused={status !== "live" || action !== null || !!review} />, histogramHost,
    )}
    {footer && createPortal(
      <ShutterButton disabled={busy || needsRecovery || action !== null}
        capturing={capturing || action === "capture"} onClick={() => void capture()} />, footer,
    )}
    {image && viewer.current && createPortal(
      <div className="om-viewer-overlay om-live-view">
        <img className="om-preview" src={image} alt={t("app.library.omPreviewImage")} draggable={false} />
      </div>,
      viewer.current,
    )}
    {review && viewer.current && createPortal(
      <CaptureReview key={review.imgid} photo={review} seconds={reviewSeconds} filmScanning={filmScanning}
        onDismiss={dismissReview} onOpen={() => openReview(review, false)}
        onOpenNegative={() => openReview(review, true)} />,
      viewer.current,
    )}
    {renderCards(<>
      {action === "exposure" && image
        ? <div role="status">{t("app.omExposure.reading")}</div>
        : messages[status] && <div role="status">{t(messages[status])}</div>}
      {running || (action !== null && image)
        ? <button className="btn om-preview-stop" disabled={status === "stopping" || action !== null} onClick={stop}>
          {t("app.library.omPreviewStop")}
        </button>
        : <button className="btn om-preview-start" disabled={busy || action !== null}
          onClick={() => void start(needsRecovery)}>
          {t(needsRecovery ? "app.library.omPreviewRestore" : "app.library.omPreviewStart")}
        </button>}
      <OmExposureControls disabled={busy || needsRecovery || action !== null}
        busy={action === "exposure"} onUpdate={updateExposure} />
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
    </>, <>
      {sessionReviewSeconds === undefined && !filmScanning && <label>{t("app.library.omReviewDuration")}
        <select className="field" value={reviewSeconds} onChange={(event) => {
          const seconds = Number(event.target.value);
          setDefaultSeconds(seconds);
          saveDefaultReviewDuration(seconds);
        }}>
          {reviewDurations.map(seconds => <option key={seconds} value={seconds}>
            {t("app.library.omReviewSeconds", { seconds: formatNumber(seconds) })}
          </option>)}
        </select>
      </label>}
        {lastCapture && <button className="btn" disabled={busy || needsRecovery || action !== null}
          onClick={() => { showViewer(); setReviewFilename(lastCapture.filename); }}>
          {t("app.tethering.reviewLast")}
        </button>}
    </>)}
  </>;
}
