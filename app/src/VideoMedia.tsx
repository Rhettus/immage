// SPDX-License-Identifier: GPL-3.0-or-later
import { Film } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { commands } from "./commands";
import { t } from "./i18n";
import type { ImageEntry } from "./library";

export function videoIdentity(entry: ImageEntry): [number | null, string | null] {
  return entry.remote ? [null, entry.remote.assetId] : [entry.imgid, null];
}

function closeVideo(element: HTMLVideoElement, url: string | undefined) {
  element.pause();
  element.removeAttribute("src");
  element.load();
  if (url) void commands.videoClose(url).catch(() => {});
}

// Cleanup also releases a native stream whose URL arrives after the view closes.
function bindVideo(element: HTMLVideoElement, imgid: number | null, assetId: string | null,
  onError: (error: unknown) => void, muted = true) {
  let url: string | undefined;
  let disposed = false;
  void commands.videoOpen(imgid, assetId).then((source) => {
    if (disposed) {
      void commands.videoClose(source).catch(() => {});
      return;
    }
    url = source;
    element.muted = muted;
    element.src = source;
  }).catch((error) => { if (!disposed) onError(error); });
  return () => {
    if (disposed) return;
    disposed = true;
    closeVideo(element, url);
  };
}

// Whether this computer can play video without the page crashing (video.rs,
// video_playback_ready: on Linux, GStreamer without gst-plugins-good). Until
// it answers, no video element is made.
let readyAnswer: Promise<boolean> | undefined;
function usePlaybackReady(): boolean | null {
  const [ready, setReady] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    readyAnswer ??= commands.videoPlaybackReady().catch(() => true);
    void readyAnswer.then((r) => { if (live) setReady(r); });
    return () => { live = false; };
  }, []);
  return ready;
}

const posters = new Map<string, HTMLCanvasElement>();
const posterJobs = new Set<(done: () => void) => void>();
let runningPoster = false;

// One decoder samples still frames for visible tiles. Grid and lightbox
// playback can start immediately, even with many video tiles on screen.
function runPosterQueue() {
  if (runningPoster) return;
  const next = posterJobs.values().next().value;
  if (!next) return;
  posterJobs.delete(next);
  runningPoster = true;
  next(() => {
    runningPoster = false;
    queueMicrotask(runPosterQueue);
  });
}

function queuePoster(imgid: number, show: (image: HTMLCanvasElement) => void) {
  let cancel: (() => void) | undefined;
  const start = (done: () => void) => {
    // Not muted: WebKitGTK suspends a muted video outside the viewport, and a
    // suspended player paints nothing (MediaPlayerPrivateGStreamer::
    // managePlayerSuspend and paint), so Linux tiles stayed blank. This
    // element is never played; volume 0 keeps it silent all the same.
    const video = document.createElement("video");
    video.preload = "auto";
    video.volume = 0;
    video.playsInline = true;
    let dispose: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      video.onloadeddata = null;
      video.onerror = null;
      dispose?.();
      done();
    };
    cancel = stop;
    video.onloadeddata = () => {
      try {
        if (!video.videoWidth || !video.videoHeight) return;
        const scale = 384 / Math.max(384, video.videoWidth, video.videoHeight);
        const poster = document.createElement("canvas");
        poster.width = Math.max(1, Math.round(video.videoWidth * scale));
        poster.height = Math.max(1, Math.round(video.videoHeight * scale));
        const context = poster.getContext("2d");
        if (!context) return;
        context.drawImage(video, 0, 0, poster.width, poster.height);
        show(poster);
      } catch {
        // Keep the placeholder if the decoder cannot provide a drawable frame.
      } finally {
        stop();
      }
    };
    video.onerror = stop;
    dispose = bindVideo(video, imgid, null, stop, false);
    timer = setTimeout(stop, 8000);
  };
  posterJobs.add(start);
  runPosterQueue();
  return () => {
    posterJobs.delete(start);
    cancel?.();
  };
}

export function VideoBadge() {
  return <span className="video-badge" role="img" aria-label={t("library.video.label")} title={t("library.video.label")}>
    <Film size={16} aria-hidden="true" />
  </span>;
}

export function VideoThumb({ entry, hover, offline, children }: {
  entry: ImageEntry; hover: boolean; offline: boolean; children?: ReactNode;
}) {
  const [imgid, assetId] = videoIdentity(entry);
  const frame = useRef<HTMLCanvasElement>(null);
  const player = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const ready = usePlaybackReady();

  const fingerprint = entry.video_fingerprint;
  useEffect(() => {
    const canvas = frame.current;
    if (!canvas || offline || imgid === null || !ready) return;
    canvas.hidden = true;
    const key = fingerprint ? JSON.stringify([imgid, fingerprint]) : null;
    const draw = (poster: HTMLCanvasElement) => {
      canvas.width = poster.width;
      canvas.height = poster.height;
      canvas.getContext("2d")?.drawImage(poster, 0, 0);
      canvas.hidden = false;
    };
    const saved = key ? posters.get(key) : undefined;
    if (saved && key) {
      posters.delete(key);
      posters.set(key, saved);
      draw(saved);
      return;
    }
    if (hover) return;
    let stop: (() => void) | undefined;
    let painted = false;
    const observer = new IntersectionObserver(([seen]) => {
      if (!seen.isIntersecting) {
        stop?.();
        stop = undefined;
        return;
      }
      if (painted || stop) return;
      stop = queuePoster(imgid, (poster) => {
        if (key) {
          posters.set(key, poster);
          if (posters.size > 64) posters.delete(posters.keys().next().value!);
        }
        painted = true;
        draw(poster);
      });
    });
    if (canvas.parentElement) observer.observe(canvas.parentElement);
    return () => { observer.disconnect(); stop?.(); };
  }, [imgid, fingerprint, offline, hover, ready]);

  useLayoutEffect(() => {
    const element = player.current;
    setPlaying(false);
    if (!hover || offline || !element || !ready) return;
    return bindVideo(element, imgid, assetId, () => setPlaying(false));
  }, [hover, offline, imgid, assetId, ready]);

  return <div className="video-thumb">
    {assetId ? children : <canvas ref={frame} hidden />}
    {hover && !offline && ready && <video ref={player} className={playing ? "playing" : undefined} muted autoPlay loop playsInline
      aria-hidden="true" onPlaying={() => setPlaying(true)} onError={() => setPlaying(false)} />}
    <VideoBadge />
  </div>;
}

type PlaybackError = "library.video.playbackError" | "library.video.unavailable" | "library.video.permission";

function playbackError(error: unknown): PlaybackError {
  const message = String(error);
  if (/\b(?:401|403)\b|permission denied|forbidden/i.test(message)) return "library.video.permission";
  if (/unavailable|unknown (?:library|immich) video/i.test(message)) return "library.video.unavailable";
  return "library.video.playbackError";
}

export function CullingVideo({ entry, suspended = false }: { entry: ImageEntry; suspended?: boolean }) {
  const ready = usePlaybackReady();
  if (ready === null) return <div className="culling-video">
    <div className="video-loading" role="status">{t("library.video.loading")}</div>
  </div>;
  if (!ready) return <div className="culling-video">
    <div className="video-error" role="alert"><span>{t("library.video.needsPlugins")}</span></div>
  </div>;
  return <CullingPlayer entry={entry} suspended={suspended} />;
}

function CullingPlayer({ entry, suspended }: { entry: ImageEntry; suspended: boolean }) {
  const [imgid, assetId] = videoIdentity(entry);
  const player = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<PlaybackError | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  useLayoutEffect(() => {
    const element = player.current!;
    if (error) return;
    return bindVideo(element, imgid, assetId, (failure) => setError(playbackError(failure)));
  }, [imgid, assetId, attempt, error]);
  useEffect(() => {
    const pauseHidden = () => { if (document.hidden) player.current?.pause(); };
    document.addEventListener("visibilitychange", pauseHidden);
    return () => document.removeEventListener("visibilitychange", pauseHidden);
  }, []);
  useEffect(() => { if (suspended) player.current?.pause(); }, [suspended]);
  return <div className="culling-video">
    <video ref={player} muted autoPlay controls playsInline aria-label={t("library.video.label")}
      onLoadedData={() => setLoading(false)}
      onError={() => setError("library.video.playbackError")}
      onPlaying={(e) => { if (suspended || document.hidden) e.currentTarget.pause(); }} />
    {loading && !error && <div className="video-loading" role="status">{t("library.video.loading")}</div>}
    {error && <div className="video-error" role="alert">
      <span>{t(error)}</span>
      <button onClick={() => { setError(null); setLoading(true); setAttempt(n => n + 1); }}>{t("library.culling.retry")}</button>
    </div>}
  </div>;
}
