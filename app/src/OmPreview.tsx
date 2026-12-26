import { Channel } from "@tauri-apps/api/core";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { commands, type CameraRef, type SettingChange } from "./commands";
import { formatNumber, t } from "./i18n";
import type { ImageEntry } from "./library";
import { CameraControls } from "./CameraControls";
import { MoreSettings } from "./MoreSettings";
import { CaptureReview } from "./CaptureReview";
import { LiveHistogram } from "./LiveHistogram";
import { paintClipping, type ClipMode, type ClipShow } from "./histogram";
import { CropOverlay, type CropRect } from "./CropTool";
import { Check, Crop, FlipHorizontal2, Focus, Grid3x3, Layers, LocateFixed, RotateCw, X, ZoomIn, ZoomOut } from "lucide-react";
import { isIdentity, loadTransform, saveTransform, stageStyle, toStage, type ViewTransform } from "./liveViewTransform";
import { OverlayControls, OverlayLayer, SplitHandle, loadOverlay, saveOverlay, useOverlayBitmap, type OverlaySettings } from "./LiveOverlay";
import { ShutterButton } from "./ShutterButton";
import { CaptureOptionsButton } from "./CaptureOptions";
import { isSequence, planSequence, runSequence, sanitize, type CaptureOptions, type Progress } from "./captureSequence";
import settingsStore from "./settings";
import { GRID_KINDS, LiveGrid, loadGrid, saveGrid, type GridKind, type GridSettings } from "./LiveGrid";
import type { Capabilities, CameraControl, PreviewFocusFrame, PreviewStatus } from "./bindings";

const mfButtons = [
  { far: false, step: 3, label: "app.tethering.mfNearLarge" },
  { far: false, step: 2, label: "app.tethering.mfNearMedium" },
  { far: false, step: 1, label: "app.tethering.mfNearSmall" },
  { far: true, step: 1, label: "app.tethering.mfFarSmall" },
  { far: true, step: 2, label: "app.tethering.mfFarMedium" },
  { far: true, step: 3, label: "app.tethering.mfFarLarge" },
] as const;

const OPTIONS_KEY = "immage.captureOptions";

const messages: Record<string, string> = {
  starting: "app.library.omPreviewStarting",
  stopping: "app.library.omPreviewStopping",
  stalled: "app.library.omPreviewStalled",
  failed: "app.library.omPreviewFailed",
  recovery: "app.library.omPreviewRecovery",
  discardFailed: "app.library.omPreviewDiscardFailed",
  busy: "app.library.omPreviewBusy",
  settings: "app.library.omSettings",
  unsupported: "prefs.tethering.usbUnsupported",
  usbMode: "prefs.tethering.usbMode",
  usbDriver: "prefs.tethering.usbDriver",
  usbPermission: "prefs.tethering.usbPermission",
  usbHeld: "prefs.tethering.usbHeld",
};

// the picture's area inside the image element, in the element's own (unrotated) layout pixels
function imageBox(img: HTMLImageElement) {
  const width = img.offsetWidth, height = img.offsetHeight;
  if (!img.naturalWidth || !img.naturalHeight || !width || !height) return null;
  const scale = Math.min(width / img.naturalWidth, height / img.naturalHeight);
  const w = img.naturalWidth * scale, h = img.naturalHeight * scale;
  return { left: (width - w) / 2, top: (height - h) / 2, width: w, height: h };
}

function PreviewFrame({ image, clip, clipMode, crop, editingCrop, onCrop, focusFrame, onFocus, transform, overlay, onOverlay, grid }: {
  image: string; clip: ClipShow; clipMode: ClipMode;
  transform: ViewTransform;
  overlay: { bitmap: ImageBitmap; settings: OverlaySettings } | null;
  onOverlay: (settings: OverlaySettings) => void;
  crop: CropRect | null; editingCrop: boolean; onCrop: (rect: CropRect) => void;
  focusFrame: PreviewFocusFrame | null;
  onFocus?: (x: number, y: number) => void;
  grid: GridKind | null;
}) {
  const frame = useRef<HTMLImageElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const overlayCanvas = useRef<HTMLCanvasElement>(null);
  const source = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const showGuide = crop !== null || focusFrame !== null || overlay !== null || grid !== null;
  const measure = useCallback(() => {
    const img = frame.current;
    const area = img && imageBox(img);
    if (!img || !area) return;
    setBox(previous => previous.width === area.width && previous.height === area.height
      && previous.left === area.left && previous.top === area.top ? previous : area);
  }, []);

  useLayoutEffect(() => {
    if (!showGuide || !frame.current) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, [showGuide, measure]);
  const { low, high } = clip;
  const paint = useCallback(() => {
    const img = frame.current;
    const dst = overlayCanvas.current;
    if (!img?.complete || !img.naturalWidth || !dst) return;
    const canvas = source.current ??= document.createElement("canvas");
    if (canvas.width !== img.naturalWidth) canvas.width = img.naturalWidth;
    if (canvas.height !== img.naturalHeight) canvas.height = img.naturalHeight;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    context.drawImage(img, 0, 0);
    paintClipping(canvas, dst, { low, high }, clipMode);
  }, [low, high, clipMode]);

  useEffect(paint, [paint]);

  return <div className="om-viewer-overlay om-live-view" onPointerDown={event => event.stopPropagation()}
    onPointerMove={event => event.stopPropagation()} onPointerUp={event => event.stopPropagation()}>
    <div ref={stage} className="om-live-stage" style={stageStyle(transform)}>
    <img ref={frame} className={`om-preview${onFocus ? " om-focus-selectable" : ""}`} src={image}
      alt={t("app.library.omPreviewImage")} draggable={false}
      onLoad={() => { paint(); if (showGuide) measure(); }}
      onClick={onFocus && (event => {
        const area = imageBox(event.currentTarget);
        const el = stage.current;
        if (!area || !el) return;
        // the click in the frame's own axes, whatever the view's rotation and flip
        const r = el.getBoundingClientRect();
        const p = toStage(transform, r.left + r.width / 2, r.top + r.height / 2, event.clientX, event.clientY);
        const x = (p.x + el.offsetWidth / 2 - area.left) / area.width;
        const y = (p.y + el.offsetHeight / 2 - area.top) / area.height;
        if (x >= 0 && x <= 1 && y >= 0 && y <= 1) onFocus(x, y);
      })} />
    {(low || high) && <canvas ref={overlayCanvas} className="om-preview om-preview-clipping" aria-hidden="true" />}
    {overlay && box.width > 0 && box.height > 0 &&
      <OverlayLayer bitmap={overlay.bitmap} settings={overlay.settings} box={box} />}
    {grid && box.width > 0 && box.height > 0 && <LiveGrid kind={grid} box={box} />}
    {crop && box.width > 0 && box.height > 0 &&
      <div className={editingCrop ? "om-crop-edit" : "om-crop-guide"}>
        <CropOverlay rect={crop} box={box} frame={{ w: box.width, h: box.height }} aspect={null}
          onChange={onCrop} onOrient={() => {}} />
      </div>}
    {focusFrame && focusFrame.x !== null && focusFrame.y !== null
      && focusFrame.width !== null && focusFrame.height !== null
      && box.width > 0 && box.height > 0 && !editingCrop &&
      <div className="om-focus-frame" aria-hidden="true" style={{
        left: box.left + focusFrame.x * box.width, top: box.top + focusFrame.y * box.height,
        width: focusFrame.width * box.width, height: focusFrame.height * box.height,
      }} />}
    {overlay?.settings.split && box.width > 0 && box.height > 0 &&
      <SplitHandle at={overlay.settings.at} box={box} stage={stage} transform={transform}
        onChange={at => onOverlay({ ...overlay.settings, at })} />}
    </div>
  </div>;
}

export function OmPreview({ camera, disabled, recoveryCheck, capturing, reviewSeconds, sessionCrop, onSessionCrop, onCapture, onPrepareCapture, images, onOpenCapture, showViewer, viewer, filmScanning, filmReference, histogramHost, footer, renderCards, clip, clipMode, onClip, overlayPhoto, sessionFrames = null, captureEnabled = true }: {
  camera: CameraRef;
  sessionFrames?: number | null;
  captureEnabled?: boolean;
  disabled: boolean;
  recoveryCheck: number;
  capturing: boolean;
  reviewSeconds: number;
  sessionCrop?: CropRect | null;
  onSessionCrop?: (rect: CropRect | null) => void;
  onCapture: (crop: CropRect | null, collect?: boolean) => Promise<string | null | undefined>;
  onPrepareCapture: (filename: string) => Promise<{ converted: boolean } | void>;
  images: readonly ImageEntry[];
  onOpenCapture: (photo: ImageEntry, negative: boolean) => void;
  showViewer: () => void;
  viewer: RefObject<HTMLElement | null>;
  filmScanning: boolean;
  // the session's reference frame: its shots arrive converted when set
  filmReference?: "set" | "needed";
  histogramHost: HTMLDivElement | null;
  footer: HTMLDivElement | null;
  renderCards: (camera: ReactNode) => ReactNode;
  clip: ClipShow;
  clipMode: ClipMode;
  onClip: (end: "low" | "high") => void;
  // the photo selected in the Library, for the overlay
  overlayPhoto?: ImageEntry | null;
}) {
  const [transform, setTransform] = useState<ViewTransform>(loadTransform);
  const changeTransform = (next: ViewTransform) => { setTransform(next); saveTransform(next); };
  const transformed = !isIdentity(transform);
  const [overlayOn, setOverlayOn] = useState(false);
  const [overlaySettings, setOverlaySettings] = useState<OverlaySettings>(loadOverlay);
  const changeOverlay = (next: OverlaySettings) => { setOverlaySettings(next); saveOverlay(next); };
  const [grid, setGrid] = useState<GridSettings>(loadGrid);
  const changeGrid = (next: GridSettings) => { setGrid(next); saveGrid(next); };
  const overlayImage = useOverlayBitmap(overlayPhoto, overlayOn);
  const [action, setAction] = useState<"exposure" | "more" | "capture" | null>(null);
  // App's capture handlers from the latest render: a sequence outlives the
  // render it started in, and a handler from then sees a stale shooting
  // session (its sequence number advances with each shot) and refuses
  const captureRef = useRef({ onCapture, onPrepareCapture });
  captureRef.current = { onCapture, onPrepareCapture };
  const optionsKey = camera.driver === "Om" ? OPTIONS_KEY : `${OPTIONS_KEY}.gphoto`;
  const [options, setOptions] = useState<CaptureOptions>(() => {
    try {
      const saved = sanitize(JSON.parse(settingsStore.get(optionsKey) ?? "null"));
      return camera.driver === "Om" ? saved : { ...saved, bracket: 0 };
    } catch { return sanitize(null); }
  });
  const changeOptions = (next: CaptureOptions) => {
    const clean = sanitize(next);
    setOptions(clean);
    settingsStore.set(optionsKey, JSON.stringify(clean));
  };
  // a capture sequence under way: where it is, whether Stop was pressed, and its clock
  const [progress, setProgress] = useState<Progress | null>(null);
  const [stopping, setStopping] = useState(false);
  const [tick, setTick] = useState(0);
  const [exposureRefresh, setExposureRefresh] = useState(0);
  // the camera reported a setting change (set on the body, or one it made
  // itself after another write): read the settings again once it settles
  // and nothing else holds the camera
  const settingsTimer = useRef<number | null>(null);
  const settingsWanted = useRef(false);
  const [settingsNudge, setSettingsNudge] = useState(0);
  const settingsChanged = () => {
    if (settingsTimer.current !== null) window.clearTimeout(settingsTimer.current);
    settingsTimer.current = window.setTimeout(() => {
      settingsTimer.current = null;
      settingsWanted.current = true;
      setSettingsNudge(n => n + 1);
    }, 400);
  };
  // the camera holds a shot of its own shutter: collected once nothing else holds the camera
  const shotWanted = useRef(false);
  const [shotNudge, setShotNudge] = useState(0);
  const runAbort = useRef<AbortController | null>(null);
  const [id, setId] = useState<number | null>(null);
  const [status, setStatus] = useState("ended");
  // what this camera can do; the controls it lacks are not drawn
  const [caps, setCaps] = useState<Capabilities | null>(null);
  useEffect(() => {
    if (camera.driver === "Gphoto") return;
    let stale = false;
    void commands.cameraCapabilities(camera).then(c => { if (!stale) setCaps(c); }, console.warn);
    return () => { stale = true; };
  }, [camera]);
  const [checking, setChecking] = useState(true);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [image, setImage] = useState<string>();
  const [focusFrame, setFocusFrame] = useState<PreviewFocusFrame | null>(null);
  const [magnified, setMagnified] = useState(false);
  const [controlling, setControlling] = useState(false);
  const [controlStatus, setControlStatus] = useState("");
  const [localCrop, setLocalCrop] = useState<CropRect | null>(null);
  const [editingCrop, setEditingCrop] = useState(false);
  const crop = editingCrop || sessionCrop === undefined ? localCrop : sessionCrop;
  const [captureError, setCaptureError] = useState("");
  const [preparingCapture, setPreparingCapture] = useState(false);
  useEffect(() => {
    if (!settingsWanted.current || action !== null || controlling || preparingCapture) return;
    settingsWanted.current = false;
    setExposureRefresh(n => n + 1);
  }, [settingsNudge, action, controlling, preparingCapture]);
  const [reviewFilename, setReviewFilename] = useState<string>();
  const [reviewUnconverted, setReviewUnconverted] = useState(false);
  const [lastFilename, setLastFilename] = useState<string>();
  const dismissReview = useCallback(() => setReviewFilename(undefined), []);
  const review = reviewFilename ? images.find(photo => photo.filename === reviewFilename
    && (photo.version ?? 0) === 0) : undefined;
  const url = useRef<string | undefined>(undefined);
  const session = useRef<number | null>(null);
  const channelToken = useRef(0);
  const mounted = useRef(false);
  const pending = useRef(false);
  const cameraAction = useRef(false);
  const controlPending = useRef(false);
  const focusPoint = useRef({ x: 0.5, y: 0.5 });
  const attemptedRecovery = useRef(false);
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
      runAbort.current?.abort();
      if (settingsTimer.current !== null) window.clearTimeout(settingsTimer.current);
      channelToken.current++;
      if (session.current !== null) void commands.cameraPreviewStop(session.current).catch(console.warn);
      if (url.current) URL.revokeObjectURL(url.current);
    };
  }, []);

  useEffect(() => {
    if (camera.driver === "Gphoto") {
      setChecking(false);
      return;
    }
    if (id !== null || cameraAction.current) return;
    let stale = false;
    setChecking(true);
    void commands.cameraPreviewRecoveryPending().then(
      exists => { if (!stale && exists) setStatus("recovery"); },
      () => { if (!stale) setStatus("failed"); },
    ).finally(() => { if (!stale) setChecking(false); });
    return () => { stale = true; };
  }, [id, recoveryCheck, action, camera.driver]);

  useEffect(() => {
    if (!reviewFilename || review) return;
    // Allow a full Library registration request and the next watch poll.
    const timer = window.setTimeout(dismissReview, 45_000);
    return () => window.clearTimeout(timer);
  }, [reviewFilename, review, dismissReview]);

  const start = useCallback(async (recover: boolean) => {
    if (pending.current || session.current !== null) return false;
    pending.current = true;
    dismissReview();
    if (!recover) showViewer();
    setConfirmDiscard(false);
    setStatus(recover ? "stopping" : "starting");
    const token = ++channelToken.current;
    let previewId: number | null = null;
    let latestSequence = 0;
    let latestSettings: number | null = null;
    let latestShots: number | null = null;
    let fetchedSequence = 0;
    let frameInFlight = false;
    let failures = 0;
    let terminal = false;
    let sawLive = false;

    const isActive = () => mounted.current && channelToken.current === token && !terminal;

    const fetchFrames = async () => {
      if (frameInFlight || previewId === null) return;
      frameInFlight = true;
      try {
        while (isActive() && latestSequence !== fetchedSequence) {
          const targetSeq = latestSequence;
          try {
            const jpeg = await commands.cameraPreviewFrame(previewId, targetSeq);
            if (!isActive()) return;
            if (jpeg.byteLength) {
              fetchedSequence = targetSeq;
              const previous = url.current;
              url.current = URL.createObjectURL(new Blob([jpeg], { type: "image/jpeg" }));
              setImage(url.current);
              if (previous) URL.revokeObjectURL(previous);
              failures = 0;
            } else {
              break;
            }
          } catch {
            if (!isActive()) return;
            if (++failures >= 3) {
              setStatus("stopping");
              void commands.cameraPreviewStop(previewId).catch(console.warn);
            }
            break;
          }
        }
      } finally {
        frameInFlight = false;
      }
    };

    const onStatus = new Channel<PreviewStatus>();
    onStatus.onmessage = next => {
      if (!isActive()) return;
      setStatus(next.status);
      if (!sawLive && next.status === "live") {
        sawLive = true;
        if (camera.driver === "Gphoto") settingsChanged();
      }
      if (["ended", "failed", "recovery", "usbMode", "usbDriver", "usbPermission", "usbHeld"].includes(next.status)) {
        terminal = true;
        session.current = null;
        setId(null);
        setMagnified(false);
        setFocusFrame(null);
        setControlStatus("");
        clearImage();
        if (sawLive && camera.driver === "Gphoto" && next.status === "ended") settingsChanged();
        return;
      }
      if (latestSettings !== null && next.settings !== latestSettings) settingsChanged();
      latestSettings = next.settings;
      if (latestShots !== null && next.shots !== latestShots) {
        shotWanted.current = true;
        setShotNudge(n => n + 1);
      }
      latestShots = next.shots;
      if (next.sequence !== latestSequence && next.status !== "stopping") {
        latestSequence = next.sequence;
        void fetchFrames();
      }
    };

    try {
      const next = await commands.cameraPreviewStart(camera, recover, onStatus);
      if (!mounted.current) {
        terminal = true;
        await commands.cameraPreviewStop(next);
        return false;
      }
      previewId = next;
      if (terminal) return false;
      session.current = next;
      setId(next);
      if (latestSequence !== fetchedSequence) void fetchFrames();
      return true;
    } catch (error) {
      terminal = true;
      if (mounted.current) {
        setStatus(recover ? "recovery" : messages[String(error)] ? String(error) : "failed");
      }
      return false;
    } finally {
      pending.current = false;
    }
  }, [camera, dismissReview, showViewer, clearImage]);

  useEffect(() => {
    if (checking || disabled || capturing || running || action !== null) return;
    if (status === "ended") attemptedRecovery.current = false;
    if (status !== "recovery" || attemptedRecovery.current || pending.current) return;
    attemptedRecovery.current = true;
    void start(true);
  }, [checking, disabled, capturing, running, action, status, start]);

  const runCameraAction = async <T,>(kind: "exposure" | "more" | "capture", run: () => Promise<T>) => {
    if (cameraAction.current || controlPending.current) throw new Error(t("app.library.omPreviewBusy"));
    cameraAction.current = true;
    setAction(kind);
    try {
      return await run();
    } finally {
      cameraAction.current = false;
      if (mounted.current) setAction(null);
    }
  };

  const updateExposure = (change: SettingChange | null) =>
    runCameraAction("exposure", async () => {
      const result = await commands.cameraSettings(camera, change);
      if (camera.driver === "Gphoto" && mounted.current) setCaps(result.capabilities);
      return result;
    });

  const updateMore = (change: SettingChange | null) =>
    runCameraAction("more", () => commands.cameraMoreSettings(camera, change));

  const controlPreview = async (control: CameraControl) => {
    const previewId = session.current;
    if (previewId === null || status !== "live" || controlPending.current || cameraAction.current) return;
    controlPending.current = true;
    setControlling(true);
    setControlStatus(control.kind === "focus" || control.kind === "af_on" ? "app.tethering.focusing" : "");
    if (control.kind === "focus") {
      if (!magnified && control.x !== null && control.y !== null) {
        focusPoint.current = { x: control.x, y: control.y };
      }
      setFocusFrame(null);
    }
    try {
      const result = await commands.cameraPreviewControl(previewId, control);
      if (!mounted.current || session.current !== previewId) return;
      if (control.kind === "focus") {
        setFocusFrame(result);
        setControlStatus("app.tethering.focusConfirmed");
      } else if (control.kind === "af_on") {
        setControlStatus(camera.driver === "Om" ? "app.tethering.focusConfirmed" : "");
      } else if (control.kind === "magnify" || control.kind === "fit") {
        setMagnified(control.kind === "magnify");
        setFocusFrame(null);
        setEditingCrop(false);
      }
    } catch (error) {
      if (!mounted.current || session.current !== previewId || String(error) === "stopped") return;
      if (control.kind === "focus") {
        setControlStatus(String(error) === "target"
          ? "app.tethering.focusTargetUnavailable" : "app.tethering.focusFailed");
      } else if (control.kind === "af_on") {
        setControlStatus("app.tethering.focusFailed");
      } else if (control.kind === "mf_drive") {
        setControlStatus("app.tethering.mfDriveFailed");
      } else {
        setControlStatus("app.tethering.magnifyFailed");
      }
    } finally {
      controlPending.current = false;
      if (mounted.current) setControlling(false);
    }
  };

  useEffect(() => {
    if (progress?.kind !== "timer" && progress?.kind !== "waiting") return;
    const timer = window.setInterval(() => setTick(n => n + 1), 250);
    return () => window.clearInterval(timer);
  }, [progress?.kind]);

  // several shots: the self-timer, a count at an interval, or bracketing
  const captureSequence = async () => {
    if (cameraAction.current || pending.current || controlPending.current || preparingCapture) return;
    setPreparingCapture(true);
    dismissReview();
    setCaptureError("");
    showViewer();
    if (editingCrop) {
      setLocalCrop(crop);
      setEditingCrop(false);
    }
    const abort = new AbortController();
    runAbort.current = abort;
    setStopping(false);
    try {
      // the settings read for a bracket holds the camera too, so the
      // exposure controls cannot write between it and the first frame
      const run = await runCameraAction("capture", async () => {
        let current = null;
        if (options.bracket > 0) {
          try { current = await commands.cameraSettings(camera, null); } catch { current = null; }
        }
        const plan = planSequence(options, current);
        if (typeof plan === "string") return { plan, outcome: null };
        if (editingCrop) onSessionCrop?.(crop);
        if (mounted.current) setProgress({ kind: "shot", shot: 1, total: plan.shots.length });
        let lastConverted = true;
        return { plan, lastConverted: () => lastConverted, outcome: await runSequence(plan, {
        capture: async () => {
          const result = await captureRef.current.onCapture(crop);
          // the app refused the shot (no longer ready): stop rather than
          // carry on without it
          if (!result) throw new Error(t("app.tethering.captureNotReady"));
          if (mounted.current) {
            const prepared = await captureRef.current.onPrepareCapture(result);
            lastConverted = prepared?.converted !== false;
          }
          return result;
        },
        setting: async change => { await commands.cameraSettings(camera, change); },
        wait: ms => commands.cameraWait(ms),
        now: () => Date.now(),
        signal: abort.signal,
        progress: p => { if (mounted.current) setProgress(p); },
      }) };
      });
      const { plan, outcome } = run;
      if (typeof plan === "string" || !outcome) {
        if (mounted.current && typeof plan === "string") {
          setCaptureError(t(plan === "mode" ? "app.tethering.captureNeedsMode" : "app.tethering.captureOutOfRange"));
        }
        return;
      }
      if (!mounted.current) return;
      const last = outcome.taken[outcome.taken.length - 1];
      if (last) {
        setLastFilename(last);
        setReviewUnconverted(!run.lastConverted());
        setReviewFilename(last);
      }
      if (options.bracket > 0) setExposureRefresh(n => n + 1);
      const problems: string[] = [];
      if (outcome.error) problems.push(outcome.error instanceof Error ? outcome.error.message : t("app.library.omUncertain"));
      if (outcome.restoreError) {
        problems.push(t("app.tethering.captureRestoreFailed", {
          setting: t(plan.restore?.key === "Ev" ? "app.omExposure.evLabel" : "app.omExposure.shutterLabel"),
        }));
      }
      if (outcome.stopped && !outcome.error) {
        problems.push(t("app.tethering.captureStopped", { n: outcome.taken.length }));
      }
      setCaptureError(problems.join(" "));
    } catch (error) {
      if (mounted.current) setCaptureError(error instanceof Error ? error.message : t("app.library.omUncertain"));
    } finally {
      runAbort.current = null;
      if (mounted.current) {
        setProgress(null);
        setStopping(false);
        setPreparingCapture(false);
      }
    }
  };

  const stopSequence = () => {
    setStopping(true);
    runAbort.current?.abort();
  };

  const time = (until: number) => {
    const total = Math.max(0, Math.ceil((until - Date.now()) / 1000));
    return `${formatNumber(Math.floor(total / 60))}:${formatNumber(total % 60, { minimumIntegerDigits: 2 })}`;
  };
  void tick;
  const runStatus = !progress ? "" : stopping ? t("app.tethering.captureStopping")
    : progress.kind === "timer" ? t("app.tethering.captureTimerLeft", { time: time(progress.until) })
    : progress.kind === "waiting" ? t("app.tethering.captureNext", {
      shot: formatNumber(progress.shot), total: formatNumber(progress.total), time: time(progress.until),
    })
    : progress.kind === "shot" ? t("app.tethering.captureProgress", {
      shot: formatNumber(progress.shot), total: formatNumber(progress.total),
    })
    : t("app.tethering.captureRestoring");
  const sequenceRunning = progress !== null;

  const capture = async (collect = false) => {
    if (!collect && isSequence(options)) return captureSequence();
    if (cameraAction.current || pending.current || controlPending.current || preparingCapture) return;
    setPreparingCapture(true);
    dismissReview();
    setCaptureError("");
    showViewer();
    if (editingCrop) {
      setLocalCrop(crop);
      setEditingCrop(false);
    }
    try {
      const filename = await runCameraAction("capture", () => {
        const result = onCapture(crop, collect);
        if (editingCrop) onSessionCrop?.(crop);
        return result;
      });
      // undefined: the capture folder is not ready, and the shot stays in the camera
      if (collect && filename === undefined && mounted.current) setCaptureError(t("app.tethering.bodyShotWaiting"));
      const prepared = filename && mounted.current ? await onPrepareCapture(filename) : undefined;
      if (mounted.current && filename) {
        setLastFilename(filename);
        setReviewUnconverted(prepared?.converted === false);
        setReviewFilename(filename);
      }
    } catch (error) {
      if (mounted.current) setCaptureError(error instanceof Error ? error.message : t("app.library.omUncertain"));
    } finally {
      if (mounted.current) setPreparingCapture(false);
    }
  };

  useEffect(() => {
    if (!shotWanted.current || !running || action !== null || controlling || preparingCapture || capturing) return;
    shotWanted.current = false;
    void capture(true);
  }, [shotNudge, running, action, controlling, preparingCapture, capturing]);

  const stop = () => {
    const previewId = session.current;
    if (previewId === null) return;
    if (editingCrop) onSessionCrop?.(crop);
    setEditingCrop(false);
    setStatus("stopping");
    void commands.cameraPreviewStop(previewId).catch(() => setStatus("failed"));
  };

  const discard = async () => {
    if (pending.current) return;
    pending.current = true;
    setConfirmDiscard(false);
    setStatus("stopping");
    try {
      await commands.cameraPreviewRecoveryDiscard(camera);
      if (mounted.current) setStatus("ended");
    } catch {
      if (mounted.current) setStatus("discardFailed");
    } finally {
      pending.current = false;
    }
  };
  const needsRecovery = status === "recovery" || status === "discardFailed";

  const busy = disabled || capturing || checking || status === "starting" || status === "stopping";
  const canControl = status === "live" && !busy && !controlling && action === null && !review;
  const openReview = (photo: ImageEntry, negative: boolean) => {
    dismissReview();
    stop();
    showViewer();
    onOpenCapture(photo, negative);
  };

  const lastCapture = lastFilename && images.find(photo => photo.filename === lastFilename && (photo.version ?? 0) === 0);
  return <>
    {image && histogramHost && createPortal(
      <LiveHistogram image={image} paused={status !== "live" || action !== null || !!review}
        clip={clip} clipMode={clipMode} onClip={onClip} />, histogramHost,
    )}
    {footer && createPortal(<>
      {caps?.live_view && (running || (action !== null && image)
        ? <button className="btn om-preview-stop om-preview-toggle" disabled={status === "stopping" || action !== null}
          onClick={stop}>
          {t("app.library.omPreviewStop")}
        </button>
        : <button className="btn om-preview-start om-preview-toggle" disabled={busy || action !== null}
          onClick={() => void start(false)}>
          {t("app.library.omPreviewStart")}
        </button>)}
      {image && caps && caps.mf_steps > 0 && <div className="om-mf-bar" role="group" aria-label={t("app.tethering.mfDriveGroup")}>
        {mfButtons.filter(b => caps.mf_steps >= b.step).map(({ far, step, label }) => {
          const text = t(label);
          return <button key={`${far ? "f" : "n"}-${step}`} type="button" className="btn om-mf-btn"
            aria-label={text} title={text} disabled={!canControl}
            onClick={() => void controlPreview({ kind: "mf_drive", far, step })}>
            <MfChevrons far={far} step={step} />
          </button>;
        })}
      </div>}
      {runStatus && <div className="om-run-status" role="status">{runStatus}</div>}
      {sessionFrames !== null && <div className="om-session-frames"
        aria-label={t("app.tethering.sessionFramesLabel", { count: formatNumber(sessionFrames) })}>
        {t("app.tethering.sessionFrames", { n: sessionFrames, count: formatNumber(sessionFrames) })}
      </div>}
      {(camera.driver === "Om" || (captureEnabled && caps?.capture)) && <div className="om-shutter-pill">
        {caps?.half_press && <button type="button" className="btn om-half-shutter" disabled={!image || !canControl}
          onClick={() => void controlPreview({ kind: "af_on" })}>
          {t("app.tethering.halfPress")}
        </button>}
        <CaptureOptionsButton options={options} onChange={changeOptions} allowBracket={camera.driver === "Om"}
          disabled={busy || controlling || needsRecovery || action !== null || preparingCapture} />
        <ShutterButton disabled={busy || controlling || needsRecovery || action !== null || preparingCapture}
          capturing={capturing || action === "capture"} running={sequenceRunning} stopping={stopping}
          badge={isSequence(options)} onClick={() => void (sequenceRunning ? stopSequence() : capture())} />
      </div>}
    </>, footer)}
    {image && viewer.current && createPortal(
      <PreviewFrame image={image} clip={clip} clipMode={clipMode} crop={magnified ? null : crop}
        editingCrop={editingCrop && !review} onCrop={setLocalCrop} focusFrame={focusFrame}
        transform={transform} onOverlay={changeOverlay} grid={grid.on ? grid.kind : null}
        overlay={overlayOn && overlayImage.bitmap ? { bitmap: overlayImage.bitmap, settings: overlaySettings } : null}
        onFocus={canControl && caps?.af_point_click && !magnified && !editingCrop
          ? (x, y) => void controlPreview({ kind: "focus", x, y }) : undefined} />,
      viewer.current,
    )}
    {review && viewer.current && createPortal(
      <CaptureReview key={review.imgid} photo={review} seconds={reviewSeconds} filmScanning={filmScanning}
        filmReference={filmReference} unconverted={reviewUnconverted}
        onDismiss={dismissReview} onOpen={() => openReview(review, false)}
        onOpenNegative={() => openReview(review, true)} />,
      viewer.current,
    )}
    {renderCards(<>
      {captureError && <div role="alert">{captureError}</div>}
      {action === "exposure" && image
        ? <div role="status">{t("app.omExposure.reading")}</div>
        : messages[status] && <div role="status">{t(messages[status])}</div>}
      <CameraControls disabled={busy || controlling || needsRecovery || action !== null}
        busy={action === "exposure"} refresh={exposureRefresh} onUpdate={updateExposure} />
      {camera.driver === "Om" && <MoreSettings disabled={busy || controlling || needsRecovery || (action !== null && action !== "more")}
        refresh={exposureRefresh} run={updateMore} />}
      {controlStatus && image && <div role="status">{t(controlStatus)}</div>}
      {(image || crop || needsRecovery || lastCapture) && <div className="om-live-group" role="group" aria-label={t("app.tethering.liveViewGroup")}>
        <div className="om-live-caption" aria-hidden="true">{t("app.tethering.liveViewGroup")}</div>
        {(image || crop) && <div className="om-live-tools">
          {image && caps?.af_on && <IconButton label={t("app.omMore.value.afOn")}
            disabled={!canControl || editingCrop} onClick={() => void controlPreview({ kind: "af_on" })}>
            <Focus size={16} strokeWidth={1.8} />
          </IconButton>}
          {image && caps?.magnify && <IconButton label={t(magnified ? "app.tethering.fitLiveView" : "app.tethering.magnify")}
            disabled={!canControl || editingCrop}
            onClick={() => void controlPreview(magnified ? { kind: "fit" } : { kind: "magnify", ...focusPoint.current })}>
            {magnified ? <ZoomOut size={16} strokeWidth={1.8} /> : <ZoomIn size={16} strokeWidth={1.8} />}
          </IconButton>}
          {image && magnified && caps?.af_point_click && <IconButton label={t("app.tethering.focusCenter")} disabled={!canControl}
            onClick={() => void controlPreview({ kind: "focus", x: 0.5, y: 0.5 })}>
            <LocateFixed size={16} strokeWidth={1.8} />
          </IconButton>}
          {image && <IconButton label={t("app.tethering.rotateView")} disabled={editingCrop}
            onClick={() => changeTransform({ ...transform, turns: ((transform.turns + 1) % 4) as ViewTransform["turns"] })}>
            <RotateCw size={16} strokeWidth={1.8} />
          </IconButton>}
          {image && <IconButton label={t("app.tethering.flipView")} on={transform.flip} disabled={editingCrop}
            onClick={() => changeTransform({ ...transform, flip: !transform.flip })}>
            <FlipHorizontal2 size={16} strokeWidth={1.8} />
          </IconButton>}
          {image && <IconButton label={t(overlayPhoto ? (overlayOn ? "app.tethering.overlayHide" : "app.tethering.overlayShow") : "app.tethering.overlayNone")}
            on={overlayOn && !!overlayPhoto} disabled={!overlayPhoto}
            onClick={() => setOverlayOn(!overlayOn)}>
            <Layers size={16} strokeWidth={1.8} />
          </IconButton>}
          {image && <IconButton label={t(grid.on ? "app.tethering.gridHide" : "app.tethering.gridShow")}
            on={grid.on} onClick={() => changeGrid({ ...grid, on: !grid.on })}>
            <Grid3x3 size={16} strokeWidth={1.8} />
          </IconButton>}
          {image && !magnified && <IconButton label={t(editingCrop ? "app.tethering.finishCrop" : transformed ? "app.tethering.editCropTransformed" : "app.tethering.editCrop")}
            on={editingCrop} disabled={busy || controlling || action !== null || !!review || (transformed && !editingCrop)}
            onClick={() => {
              if (editingCrop) onSessionCrop?.(localCrop);
              else setLocalCrop(crop ?? { l: 0.1, t: 0.1, r: 0.9, b: 0.9 });
              setEditingCrop(!editingCrop);
            }}>
            {editingCrop ? <Check size={16} strokeWidth={1.8} /> : <Crop size={16} strokeWidth={1.8} />}
          </IconButton>}
          {crop && <IconButton label={t("app.tethering.clearCrop")} onClick={() => {
            setLocalCrop(null);
            onSessionCrop?.(null);
            setEditingCrop(false);
          }}><CropX /></IconButton>}
        </div>}
        {image && grid.on && <label className="om-overlay-row">
          <span>{t("app.tethering.gridType")}</span>
          <select value={grid.kind} onChange={event => changeGrid({ ...grid, kind: event.target.value as GridKind })}>
            {GRID_KINDS.map(kind => <option key={kind} value={kind}>{t(`app.tethering.grid_${kind}`)}</option>)}
          </select>
        </label>}
        {image && overlayOn && overlayPhoto && <OverlayControls settings={overlaySettings} onChange={changeOverlay}
          status={overlayImage.failed ? t("app.tethering.overlayFailed") : overlayImage.bitmap ? "" : t("app.tethering.overlayLoading")} />}
        <div className="om-live-buttons">
          {needsRecovery && !confirmDiscard && <button className="btn" disabled={disabled}
            onClick={() => setConfirmDiscard(true)}>
            {t("app.library.omPreviewDiscard")}
          </button>}
          {lastCapture && <button className="btn" disabled={busy || needsRecovery || action !== null}
            onClick={() => { showViewer(); setReviewFilename(lastCapture.filename); }}>
            {t("app.tethering.reviewLast")}
          </button>}
        </div>
      </div>}
      {needsRecovery && confirmDiscard && <>
        <div>{t("app.library.omPreviewDiscardConfirm")}</div>
        <div className="om-live-buttons">
          <button className="btn" disabled={disabled} onClick={() => void discard()}>
            {t("app.library.omPreviewDiscard")}
          </button>
          <button className="btn" onClick={() => setConfirmDiscard(false)}>
            {t("app.library.omPreviewKeep")}
          </button>
        </div>
      </>}
    </>)}
  </>;
}

function IconButton({ label, on, disabled, onClick, children }: {
  label: string; on?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode;
}) {
  return <button type="button" className={`tool${on ? " on" : ""}`} aria-label={label} title={label}
    aria-pressed={on === undefined ? undefined : on} disabled={disabled} onClick={onClick}>{children}</button>;
}

// the crop icon struck through: clears the framing guide
function CropX() {
  return <span className="om-crop-x" aria-hidden="true">
    <Crop size={16} strokeWidth={1.8} /><X size={10} strokeWidth={2.4} />
  </span>;
}

function MfChevrons({ far, step }: { far: boolean; step: 1 | 2 | 3 }) {
  const start = 10 - step * 2;
  return <svg viewBox="0 0 20 16" width="20" height="14" fill="none" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {Array.from({ length: step }, (_, index) => {
      const x = start + index * 4;
      return <path key={index} d={far ? `M${x + 0.5} 4L${x + 3.5} 8l-3 4` : `M${x + 3.5} 4L${x + 0.5} 8l3 4`} />;
    })}
  </svg>;
}
