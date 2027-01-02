// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the video of a trip. the page draws each frame of the map (it alone has a
// GPU's map) and sends it here; the web views have no video encoder everywhere,
// so OpenH264 encodes it. one worker thread owns the encoder and the file,
// which has a temporary name beside the chosen one until it is whole.
//
// lock: RUNNING, held only to take or clone what is in it, never across a send,
// a join or file work. frames wait in a channel of 2, so an encoder slower than
// the page holds the page back and memory stays flat. dropping the temporary
// file deletes it, so every way out but `finish` leaves nothing behind: Stop,
// an error, a page that was reloaded (30 s without a frame), a quit
use crate::trip_mp4::Mp4;
use base64::Engine as _;
use openh264::encoder::{BitRate, Complexity, Encoder, EncoderConfig, FrameRate, IntraFramePeriod, Profile, RateControlMode, VuiConfig};
use openh264::formats::YUVSlices;
use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use tauri::AppHandle;

const PATIENCE: Duration = Duration::from_secs(30);
const STOPPED: &str = "stopped";

enum Message { Frame(u32, Vec<u8>), Finish }

struct Running {
    id: u32,
    // both taken by `finish`; the rest stays, so that Stop and a quit still reach a video being finished
    frames: Option<SyncSender<Message>>,
    worker: Option<JoinHandle<Result<(), String>>>,
    stop: Arc<AtomicBool>,
    /// the worker is through with its file
    done: Arc<AtomicBool>,
    part: PathBuf,
}
static RUNNING: Mutex<Option<Running>> = Mutex::new(None);
static NEXT: AtomicU32 = AtomicU32::new(1);

#[derive(serde::Serialize, specta::Type)]
pub struct TripVideo { id: u32, path: String }

fn running() -> std::sync::MutexGuard<'static, Option<Running>> { RUNNING.lock().unwrap_or_else(|e| e.into_inner()) }
fn take(id: u32) -> Option<Running> { running().take_if(|r| r.id == id) }
// with its entry goes the sender, which wakes a worker waiting for a frame
fn stop(r: Running) { r.stop.store(true, Ordering::Relaxed); }

fn joined(worker: JoinHandle<Result<(), String>>) -> Result<(), String> {
    worker.join().unwrap_or_else(|_| Err("the video encoder failed".into()))
}

/// Asks where to save, and starts. None when the dialog is cancelled.
#[tauri::command]
#[specta::specta]
pub async fn trip_export_begin(app: AppHandle, title: String, name: String, width: u16, height: u16, fps: u32) -> Result<Option<TripVideo>, String> {
    let Some(path) = crate::export_cmds::pick_save(&app, &title, &["mp4"], &name).await? else { return Ok(None) };
    tauri::async_runtime::spawn_blocking(move || {
        // before anything looks at the drive
        if !crate::volumes::answering(&path) { return Err("the drive does not answer".into()); }
        let path = with_extension(path);
        let id = begin(&path, width, height, fps)?;
        Ok(Some(TripVideo { id, path: path.to_string_lossy().into_owned() }))
    }).await.map_err(|e| e.to_string())?
}

/// Frame `n`, from 0, as a base64 JPEG. Returns when there is room for the next one.
#[tauri::command]
#[specta::specta]
pub async fn trip_export_frame(id: u32, n: u32, jpeg: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let jpeg = base64::engine::general_purpose::STANDARD.decode(jpeg).map_err(|e| e.to_string())?;
        frame(id, n, jpeg)
    }).await.map_err(|e| e.to_string())?
}

/// The last frame was sent: finishes the file and gives it its name.
#[tauri::command]
#[specta::specta]
pub async fn trip_export_finish(id: u32) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || finish(id)).await.map_err(|e| e.to_string())?
}

/// Stops the video and deletes what was written.
#[tauri::command]
#[specta::specta]
pub fn trip_export_cancel(id: u32) { if let Some(r) = take(id) { stop(r); } }

/// The app is closing: the unfinished file goes first, if its drive answers.
pub fn quit() {
    let Some(r) = running().take() else { return };
    let (done, part) = (r.done.clone(), r.part.clone());
    stop(r);
    let within = |time: Duration, over: &dyn Fn() -> bool| {
        let end = Instant::now() + time;
        while !over() && Instant::now() < end { std::thread::sleep(Duration::from_millis(10)); }
        over()
    };
    if within(Duration::from_secs(1), &|| done.load(Ordering::Acquire)) { return; }
    // it is still writing to a slow drive, which ends with the app: its file goes from here, on a thread as that may wait too
    let removal = std::thread::spawn(move || { let _ = std::fs::remove_file(part); });
    within(Duration::from_millis(300), &|| removal.is_finished());
}

// a name typed without .mp4 gets it. the dialog asked about replacing the name
// as typed, not this one, so this one must be free
fn with_extension(path: PathBuf) -> PathBuf {
    if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("mp4")) { return path; }
    let named = |suffix: &str| { let mut p = path.clone().into_os_string(); p.push(suffix); PathBuf::from(p) };
    let mut out = named(".mp4");
    let mut n = 2;
    while out.exists() { out = named(&format!(" {n}.mp4")); n += 1; }
    out
}

fn begin(path: &Path, width: u16, height: u16, fps: u32) -> Result<u32, String> {
    if !width.is_multiple_of(2) || !height.is_multiple_of(2) || !(16..=3840).contains(&width) || !(16..=3840).contains(&height) || !(1..=60).contains(&fps) {
        return Err("not a video size".into());
    }
    let folder = path.parent().ok_or("no folder")?;
    let mut builder = tempfile::Builder::new();
    builder.prefix(".immage-").suffix(".part");
    #[cfg(unix)]
    { use std::os::unix::fs::PermissionsExt; builder.permissions(std::fs::Permissions::from_mode(0o666)); } // less the umask, as any saved file
    let part = builder.tempfile_in(folder).map_err(|e| e.to_string())?;
    let (frames, inbox) = sync_channel(2);
    let stopped = Arc::new(AtomicBool::new(false));
    let done = Arc::new(AtomicBool::new(false));
    let (flag, over, target, temporary) = (stopped.clone(), done.clone(), path.to_path_buf(), part.path().to_path_buf());
    let worker = std::thread::Builder::new().name("trip-video".into())
        .spawn(move || {
            let result = encode(&inbox, &flag, part, &target, (width, height, fps), PATIENCE);
            over.store(true, Ordering::Release);
            result
        }).map_err(|e| e.to_string())?;
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let before = running().replace(Running { id, frames: Some(frames), worker: Some(worker), stop: stopped, done, part: temporary });
    // the page runs one at a time, so this one's page was reloaded
    if let Some(r) = before { stop(r); }
    Ok(id)
}

fn frame(id: u32, n: u32, jpeg: Vec<u8>) -> Result<(), String> {
    let frames = running().as_ref().filter(|r| r.id == id).and_then(|r| r.frames.clone()).ok_or(STOPPED)?;
    if frames.send(Message::Frame(n, jpeg)).is_ok() { return Ok(()); }
    // the worker ended by itself, and says why; or Stop ended it, and it is no longer there to ask
    Err(take(id).and_then(|r| joined(r.worker?).err()).unwrap_or_else(|| STOPPED.into()))
}

fn finish(id: u32) -> Result<(), String> {
    let (frames, worker) = running().as_mut().filter(|r| r.id == id).and_then(|r| Some((r.frames.take()?, r.worker.take()?))).ok_or(STOPPED)?;
    let _ = frames.send(Message::Finish); // to a worker that failed: its error comes from the join
    let result = joined(worker);
    take(id);
    result
}

fn encode(inbox: &Receiver<Message>, stop: &AtomicBool, part: tempfile::NamedTempFile, target: &Path,
          (width, height, fps): (u16, u16, u32), patience: Duration) -> Result<(), String> {
    let said = |e: std::io::Error| e.to_string();
    let (w, h) = (usize::from(width), usize::from(height));
    // a map is fine lines and flat color: a quarter bit a pixel keeps both clean
    let rate = (w * h) as u32 * fps / 4;
    let config = EncoderConfig::new().bitrate(BitRate::from_bps(rate)).max_frame_rate(FrameRate::from_hz(fps as f32))
        .rate_control_mode(RateControlMode::Quality).skip_frames(false).profile(Profile::High).complexity(Complexity::Medium)
        .intra_frame_period(IntraFramePeriod::from_num_frames(fps * 2)).vui(VuiConfig::bt709());
    let mut encoder = Encoder::with_api_config(openh264::OpenH264API::from_source(), config).map_err(|e| e.to_string())?;
    let mut movie = Mp4::new(BufWriter::new(part), width, height, fps).map_err(said)?;
    let mut planes = vec![0u8; w * h * 3 / 2];
    let mut expected = 0;
    loop {
        let message = inbox.recv_timeout(patience);
        if stop.load(Ordering::Relaxed) { return Err(STOPPED.into()); }
        match message {
            Ok(Message::Frame(n, jpeg)) => {
                if n != expected { return Err(format!("frame {n} came in place of {expected}")); }
                expected += 1;
                let rgb = image::load_from_memory_with_format(&jpeg, image::ImageFormat::Jpeg).map_err(|e| e.to_string())?.into_rgb8();
                if rgb.dimensions() != (u32::from(width), u32::from(height)) { return Err("a frame of another size".into()); }
                to_yuv(&rgb, w, h, &mut planes);
                let (y, uv) = planes.split_at(w * h);
                let (u, v) = uv.split_at(w * h / 4);
                let coded = encoder.encode(&YUVSlices::new((y, u, v), (w, h), (w, w / 2, w / 2))).map_err(|e| e.to_string())?;
                movie.frame(&coded.to_vec()).map_err(said)?;
            }
            Ok(Message::Finish) => break,
            Err(RecvTimeoutError::Timeout) => return Err("no frame came".into()),
            Err(RecvTimeoutError::Disconnected) => return Err(STOPPED.into()),
        }
    }
    let part = movie.finish().map_err(said)?.into_inner().map_err(|e| e.to_string())?;
    part.as_file().sync_all().map_err(said)?;
    if stop.load(Ordering::Relaxed) { return Err(STOPPED.into()); }
    part.persist(target).map_err(|e| e.error.to_string())?;
    Ok(())
}

// RGB to 4:2:0 in BT.709's video range, the color a file of this size is taken
// to have (the encoder's own conversion is BT.601). 16-bit fixed point
fn to_yuv(rgb: &[u8], w: usize, h: usize, out: &mut [u8]) {
    let (luma, chroma) = out.split_at_mut(w * h);
    let (us, vs) = chroma.split_at_mut(w * h / 4);
    for (px, y) in rgb.as_chunks::<3>().0.iter().zip(luma) {
        let [r, g, b] = px.map(i32::from);
        *y = ((11966 * r + 40254 * g + 4064 * b + (16 << 16) + 32768) >> 16) as u8;
    }
    for (cy, (us, vs)) in us.chunks_exact_mut(w / 2).zip(vs.chunks_exact_mut(w / 2)).enumerate() {
        let (top, low) = rgb[cy * 2 * w * 3..][..w * 6].split_at(w * 3);
        for (cx, (u, v)) in us.iter_mut().zip(vs).enumerate() {
            let sum = |c: usize| { let i = cx * 6 + c; i32::from(top[i]) + i32::from(top[i + 3]) + i32::from(low[i]) + i32::from(low[i + 3]) };
            let (r, g, b) = (sum(0), sum(1), sum(2));
            *u = ((-6596 * r - 22189 * g + 28784 * b + (128 << 18) + (1 << 17)) >> 18).clamp(0, 255) as u8;
            *v = ((28784 * r - 26145 * g - 2639 * b + (128 << 18) + (1 << 17)) >> 18).clamp(0, 255) as u8;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // the worker is one for the app, so the tests that use it take turns
    static TURN: Mutex<()> = Mutex::new(());
    fn jpeg(w: u32, h: u32, shade: u8) -> Vec<u8> {
        let mut out = std::io::Cursor::new(vec![]);
        image::RgbImage::from_fn(w, h, |x, y| image::Rgb([shade, (x * 2) as u8, (y * 2) as u8])).write_to(&mut out, image::ImageFormat::Jpeg).unwrap();
        out.into_inner()
    }
    fn files(dir: &Path) -> usize { std::fs::read_dir(dir).unwrap().count() }
    fn gone(dir: &Path) {
        let end = Instant::now() + Duration::from_secs(10);
        while files(dir) > 0 { assert!(Instant::now() < end, "the part file stays"); std::thread::sleep(Duration::from_millis(5)); }
    }

    #[test]
    fn colors_are_bt709_video_range() {
        let one = |r, g, b| { let mut out = [0; 6]; to_yuv(&[[r, g, b]; 4].concat(), 2, 2, &mut out); (out[0], out[4], out[5]) };
        assert_eq!([one(0, 0, 0), one(255, 255, 255), one(255, 0, 0), one(0, 0, 255)], [(16, 128, 128), (235, 128, 128), (63, 102, 240), (32, 240, 118)]);
    }

    #[test]
    fn a_whole_video_gets_its_name() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("trip.mp4");
        std::fs::write(&path, "the old one").unwrap();
        let id = begin(&path, 128, 96, 30).unwrap();
        for n in 0..70 { frame(id, n, jpeg(128, 96, n as u8)).unwrap(); }
        finish(id).unwrap();
        assert_eq!(files(dir.path()), 1);
        let file = std::fs::read(&path).unwrap();
        // 70 frames, a key frame every 2 s
        let at = |kind: &[u8]| file.windows(4).rposition(|w| w == kind).unwrap();
        let word = |i: usize| u32::from_be_bytes(file[i..i + 4].try_into().unwrap());
        assert_eq!((word(at(b"stsz") + 12), word(at(b"stss") + 8), word(at(b"stss") + 16)), (70, 2, 61));
        if let Ok(keep) = std::env::var("IMMAGE_KEEP_TRIP") { std::fs::copy(&path, keep).unwrap(); } // for ffprobe
        assert_eq!(finish(id).unwrap_err(), STOPPED);
    }

    #[test]
    fn stopping_leaves_nothing() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir().unwrap();
        let id = begin(&dir.path().join("a.mp4"), 128, 96, 30).unwrap();
        frame(id, 0, jpeg(128, 96, 0)).unwrap();
        trip_export_cancel(id);
        assert_eq!(frame(id, 1, jpeg(128, 96, 1)).unwrap_err(), STOPPED);
        gone(dir.path());
        // a page that was reloaded starts over: its first video ends
        let old = begin(&dir.path().join("b.mp4"), 128, 96, 30).unwrap();
        let new = begin(&dir.path().join("c.mp4"), 128, 96, 30).unwrap();
        assert_eq!(finish(old).unwrap_err(), STOPPED);
        trip_export_cancel(old);
        frame(new, 0, jpeg(128, 96, 0)).unwrap();
        quit();
        gone(dir.path());
    }

    #[test]
    fn stop_reaches_a_video_being_finished() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir().unwrap();
        let id = begin(&dir.path().join("a.mp4"), 1920, 1080, 30).unwrap();
        // frames wait in the channel, so `finish` waits behind them
        for n in 0..3 { frame(id, n, jpeg(1920, 1080, 0)).unwrap(); }
        let finishing = std::thread::spawn(move || finish(id));
        while running().as_ref().is_some_and(|r| r.worker.is_some()) { std::thread::yield_now(); }
        quit();
        assert_eq!(finishing.join().unwrap().unwrap_err(), STOPPED);
        gone(dir.path());
    }

    #[test]
    fn a_bad_frame_ends_it_with_its_reason() {
        let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir().unwrap();
        for (n, picture, reason) in [(1, jpeg(128, 96, 0), "in place of"), (0, jpeg(64, 96, 0), "another size")] {
            let id = begin(&dir.path().join("a.mp4"), 128, 96, 30).unwrap();
            frame(id, n, picture).unwrap();
            assert!(finish(id).unwrap_err().contains(reason));
            gone(dir.path());
        }
        assert!(begin(&dir.path().join("a.mp4"), 127, 96, 30).is_err());
        assert!(begin(&dir.path().join("missing/a.mp4"), 128, 96, 30).is_err());
    }

    #[test]
    fn a_page_that_went_away_is_not_waited_for() {
        let dir = tempfile::tempdir().unwrap();
        let (_frames, inbox) = sync_channel(2);
        let part = tempfile::NamedTempFile::new_in(dir.path()).unwrap();
        let out = encode(&inbox, &AtomicBool::new(false), part, &dir.path().join("a.mp4"), (128, 96, 30), Duration::from_millis(20));
        assert_eq!(out.unwrap_err(), "no frame came");
        gone(dir.path());
    }

    #[test]
    fn a_name_without_an_extension_takes_a_free_one() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(with_extension(dir.path().join("x.MP4")), dir.path().join("x.MP4"));
        assert_eq!(with_extension(dir.path().join("May 3.5")), dir.path().join("May 3.5.mp4"));
        std::fs::write(dir.path().join("trip.mp4"), "").unwrap();
        assert_eq!(with_extension(dir.path().join("trip")), dir.path().join("trip 2.mp4"));
    }
}
