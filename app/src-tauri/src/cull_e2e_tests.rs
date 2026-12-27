// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Auto Cull end to end, without the app or the engine: synthetic JPEGs on
//! disk are decoded and measured, planned, recorded in the store, applied to
//! a fake library and undone. It runs the same functions `cull_cmds` strings
//! together, except the engine's analysis preview (the files are decoded
//! directly) and darktable's library (`Fake` stands in for it).
use crate::cull_features::{features_of, tests::textured_scene, SimilarityMode};
use crate::cull_group::{self, Item as GroupItem, Tier};
use crate::cull_measure::Fingerprint;
use crate::cull_apply::{self, tests::Fake, CullApplyOptions};
use crate::cull_plan::{plan, CullReason, CullSettings, CullStatus, DuplicateRatio, Input};
use crate::cull_store::{CullDecision, CullLibraryState, CullSessionState, CullTarget, Item, Store};
use image::{imageops, Rgb, RgbImage};
use std::path::Path;

/// a different picture from `textured_scene`: coarse blocks, so it is not a look-alike
fn blocks(cell: u32) -> RgbImage {
    RgbImage::from_fn(320, 240, |x, y| {
        let mut v = if (x / cell + y / cell).is_multiple_of(2) { 30 } else { 225 };
        // a flipped corner, so the picture's overall shape is its own
        if x > 200 && y < 100 {
            v = 255 - v;
        }
        Rgb([v, 255 - v, 120])
    })
}

/// a frame that is mostly clipped, with a coarse low-contrast pattern of its own so it is neither flat nor a
/// look-alike of another frame, and a fine texture so the crispness is measurable
fn clipped(over: bool) -> RgbImage {
    RgbImage::from_fn(320, 240, |x, y| {
        let fine = u8::from((x / 2 + y / 2) % 2 == 0);
        let v = if over {
            let band = if (x / 40) % 2 == 0 { 0 } else { 3 };
            255 - band - fine
        } else {
            let band = if (y / 30) % 2 == 0 { 0 } else { 3 };
            band + fine
        };
        Rgb([v, v, v])
    })
}

/// a bright disc on a dark field, off the middle, so it matches none of the other frames
fn disc() -> RgbImage {
    RgbImage::from_fn(320, 240, |x, y| {
        let (dx, dy) = (x as f32 - 90.0, y as f32 - 70.0);
        let v = if dx * dx + dy * dy < 3600.0 { 235 } else { 25 };
        Rgb([v, v / 2, 200 - v / 2])
    })
}

const LIB: CullLibraryState = CullLibraryState { rating: 3, rejected: false, labels: 1 };

struct Shoot {
    _dir: tempfile::TempDir,
    store: Store,
    library: Fake,
    names: Vec<String>,
}

impl Shoot {
    fn path(&self, name: &str) -> String {
        self.names.iter().find(|p| p.ends_with(name)).unwrap().clone()
    }
}

/// writes the files, measures them as the app does (decode, measure, cache), plans and records a session
fn shoot(settings: &CullSettings) -> (Shoot, i64, Vec<CullDecision>) {
    let dir = tempfile::tempdir().unwrap();
    let burst = textured_scene(320, 240, 0);
    let frames: Vec<(&str, RgbImage)> = vec![
        ("burst_1_sharp.jpg", burst.clone()),
        ("burst_2_soft.jpg", imageops::blur(&burst, 1.2)),
        ("burst_3_softer.jpg", imageops::blur(&burst, 2.0)),
        ("unique_sharp.jpg", blocks(5)),
        ("blurry_single.jpg", imageops::blur(&disc(), 5.0)),
        ("over_exposed.jpg", clipped(true)),
        ("under_exposed.jpg", clipped(false)),
    ];
    let mut names = Vec::new();
    for (name, image) in &frames {
        let path = dir.path().join(name);
        image.save_with_format(&path, image::ImageFormat::Jpeg).unwrap();
        names.push(path.to_string_lossy().into_owned());
    }
    let mut store = Store::open(&dir.path().join("cull")).unwrap();
    let mut inputs = Vec::new();
    let mut identity = Vec::new();
    for path in &names {
        let (size, modified) = cull_apply::file_identity(Path::new(path)).unwrap();
        let target = CullTarget { path: path.clone(), version: 0 };
        // the second run of a folder reads the cache: store it as the app does
        let features = match store.cached(&target, size, modified).and_then(|c| c.into_features()) {
            Some((hit, _)) => hit,
            None => {
                let a = features_of(&image::open(path).unwrap().to_rgb8());
                store.cache_put(&target, size, modified, &crate::cull_store::Cached::of(&a, None, None)).unwrap();
                a
            }
        };
        inputs.push(Input { starred: false, path: path.clone(), reading: features.reading, layout: features.layout, histogram: features.histogram, captured: None, embedding: None });
        identity.push((size, modified));
    }
    let items: Vec<Item> = plan(&inputs, settings)
        .into_iter()
        .zip(identity)
        .map(|(planned, (size, modified_ms))| Item {
            target: CullTarget { path: planned.path.clone(), version: 0 },
            backing: vec![],
            size,
            modified_ms,
            captured: planned.captured,
            planned,
        })
        .collect();
    let (session, decisions) = store.create_session("Fixture", settings, items, vec![]).unwrap();
    let library = Fake::default();
    for path in &names {
        library.0.lock().unwrap().insert(path.clone(), LIB);
    }
    (Shoot { _dir: dir, store, library, names }, session.id, decisions)
}

fn decision<'a>(shoot: &Shoot, all: &'a [CullDecision], name: &str) -> &'a CullDecision {
    let path = shoot.path(name);
    all.iter().find(|d| d.path == path).unwrap()
}

fn settings() -> CullSettings {
    CullSettings { duplicate_ratio: DuplicateRatio::More, highlight_percent: 25, similarity_mode: SimilarityMode::Hash, ..Default::default() }
}

#[test]
fn the_planner_sorts_the_fixture_shoot() {
    let (shoot, _, all) = shoot(&settings());
    let best = decision(&shoot, &all, "burst_1_sharp.jpg");
    assert_eq!((best.status, best.reason, best.best), (CullStatus::Keep, CullReason::BestInGroup, true));
    for soft in ["burst_2_soft.jpg", "burst_3_softer.jpg"] {
        let d = decision(&shoot, &all, soft);
        assert_eq!((d.status, d.reason, d.group), (CullStatus::Reject, CullReason::DuplicateOf, best.group), "{soft}");
        assert_eq!(d.best_path.as_deref(), Some(best.path.as_str()));
    }
    let unique = decision(&shoot, &all, "unique_sharp.jpg");
    assert_eq!((unique.status, unique.reason, unique.group), (CullStatus::Keep, CullReason::Unique, None));
    let blurry = decision(&shoot, &all, "blurry_single.jpg");
    assert_eq!((blurry.status, blurry.reason), (CullStatus::Reject, CullReason::Blurry));
    assert!(blurry.factors.iter().any(|f| f.id == "crispness" && f.impact == "reject"));
    // clipped frames measure as poor in tone, and a rejected frame is never a highlight
    for name in ["over_exposed.jpg", "under_exposed.jpg"] {
        let d = decision(&shoot, &all, name);
        assert!(d.reading.tone < 0.1, "{name}: {}", d.reading.tone);
        assert!(d.merit < unique.merit, "{name} scores below a well exposed frame");
    }
    assert!(all.iter().filter(|d| d.highlight).all(|d| d.status == CullStatus::Keep));
    assert!(decision(&shoot, &all, "unique_sharp.jpg").highlight || best.highlight, "the best keepers lead the highlights");
}

#[test]
fn a_second_run_reads_the_analysis_cache() {
    let (shoot, _, _) = shoot(&settings());
    let path = shoot.path("unique_sharp.jpg");
    let (size, modified) = cull_apply::file_identity(Path::new(&path)).unwrap();
    assert!(shoot.store.cached(&CullTarget { path: path.clone(), version: 0 }, size, modified).is_some());
    assert!(shoot.store.cached(&CullTarget { path, version: 0 }, size + 1, modified).is_none());
}

#[test]
fn apply_and_undo_restore_every_rating_flag_and_label() {
    let (mut shoot, session, all) = shoot(&settings());
    let options = CullApplyOptions { reject: true, highlight_rating: Some(5), highlight_label: Some(4), ..Default::default() };
    let result = cull_apply::apply_session(&shoot.store, session, &options, &shoot.library).unwrap();
    assert!(result.skipped.is_empty(), "{:?}", result.skipped);
    assert_eq!(result.session.state, CullSessionState::Applied);
    let rejects = all.iter().filter(|d| d.status == CullStatus::Reject).count() as i64;
    assert_eq!(result.rejected, rejects);
    for d in &all {
        let now = shoot.library.0.lock().unwrap()[&d.path];
        match d.status {
            CullStatus::Reject => assert_eq!(now, CullLibraryState { rating: 3, rejected: true, labels: 1 }, "{}", d.path),
            CullStatus::Keep if d.highlight => assert_eq!(now, CullLibraryState { rating: 5, rejected: false, labels: 1 | 4 }, "{}", d.path),
            CullStatus::Keep => assert_eq!(now, LIB, "a plain keep is untouched: {}", d.path),
        }
        assert!(Path::new(&d.path).exists(), "nothing is moved or deleted");
    }
    // restart-style: the process forgets its memory, the session comes back from disk with its undo records
    Store::forget(&shoot._dir.path().join("cull"));
    shoot.store = Store::open(&shoot._dir.path().join("cull")).unwrap();
    assert_eq!(shoot.store.session(session).unwrap().unwrap().state, CullSessionState::Applied);
    let undone = cull_apply::undo_session(&shoot.store, session, &shoot.library).unwrap();
    assert!(undone.skipped.is_empty(), "{:?}", undone.skipped);
    assert_eq!(undone.session.state, CullSessionState::Undone);
    for path in &shoot.names {
        assert_eq!(shoot.library.0.lock().unwrap()[path], LIB, "{path} is back as it was");
    }
}

#[test]
fn an_override_before_apply_changes_what_is_written() {
    let (mut shoot, session, all) = shoot(&settings());
    let soft = decision(&shoot, &all, "burst_2_soft.jpg").clone();
    shoot.store.override_decision(soft.id, CullStatus::Keep, false).unwrap();
    let blur = decision(&shoot, &all, "blurry_single.jpg").clone();
    cull_apply::apply_session(&shoot.store, session, &CullApplyOptions::default(), &shoot.library).unwrap();
    assert_eq!(shoot.library.0.lock().unwrap()[&soft.path], LIB, "the overridden keep is not flagged");
    assert!(shoot.library.0.lock().unwrap()[&blur.path].rejected);
    cull_apply::undo_session(&shoot.store, session, &shoot.library).unwrap();
    assert_eq!(shoot.library.0.lock().unwrap()[&blur.path], LIB);
}

/// The real-photo check, run by hand over a folder of JPEGs with capture times:
///
/// `IMMAGE_CULL_THUMBS` holds one 720 px JPEG per photo (`<name>.jpg`), `IMMAGE_CULL_TIMES` a
/// tab-separated `name<TAB>YYYY-MM-DD HH:MM:SS` list (the same order as the embeddings) and
/// optionally `IMMAGE_CULL_CLIP` a raw little-endian f32 matrix of one 512-value embedding per
/// line of the times file (from the app's CLIP model, or any run of the same model). The sets of
/// every tier go to `IMMAGE_CULL_OUT` (default stdout) as `tier<TAB>set<TAB>names...`.
#[test]
#[ignore = "needs a folder of real photos"]
fn real_photos_group_in_every_tier() {
    let env = |k: &str| std::env::var(k).ok();
    let (Some(thumbs), Some(times)) = (env("IMMAGE_CULL_THUMBS"), env("IMMAGE_CULL_TIMES")) else { panic!("set IMMAGE_CULL_THUMBS and IMMAGE_CULL_TIMES") };
    let rows: Vec<(String, String)> = std::fs::read_to_string(times)
        .unwrap()
        .lines()
        .filter_map(|l| l.split_once('\t').map(|(n, rest)| (n.to_string(), rest.split('\t').next().unwrap_or("").to_string())))
        .collect();
    let clip: Option<Vec<f32>> = env("IMMAGE_CULL_CLIP").map(|p| std::fs::read(p).unwrap().as_chunks::<4>().0.iter().map(|c| f32::from_le_bytes(*c)).collect());
    let measured: Vec<(crate::cull_features::Features, Option<i64>)> = rows
        .iter()
        .map(|(name, time)| {
            let stem = name.rsplit_once('.').map_or(name.as_str(), |s| s.0);
            let image = image::open(Path::new(&thumbs).join(format!("{stem}.jpg"))).unwrap().to_rgb8();
            (features_of(&image), chrono::NaiveDateTime::parse_from_str(time, "%Y-%m-%d %H:%M:%S").ok().map(|t| t.and_utc().timestamp()))
        })
        .collect();
    let prints: Vec<Fingerprint> = measured.iter().map(|(f, _)| f.reading.fingerprint().unwrap()).collect();
    let mut report = String::new();
    for (tier, mode, group_tier) in [("fast", SimilarityMode::Hash, Tier::Hash), ("accurate", SimilarityMode::Layout, Tier::Layout), ("very", SimilarityMode::Clip, Tier::Clip)] {
        if mode == SimilarityMode::Clip && clip.is_none() {
            continue;
        }
        let items: Vec<GroupItem> = measured
            .iter()
            .enumerate()
            .map(|(i, (f, captured))| GroupItem {
                quality: f.reading.merit,
                hash: &prints[i].0,
                layout: &f.layout,
                captured: *captured,
                embedding: clip.as_ref().map(|c| &c[i * 512..(i + 1) * 512]),
                histogram: Some(&f.histogram),
                path: &rows[i].0,
            })
            .collect();
        for step in 0..7 {
            let sets = cull_group::group(&items, group_tier, step);
            println!("{tier} step {}: {} sets, {} photos, largest {}", step + 1, sets.len(), sets.iter().map(|g| g.members.len()).sum::<usize>(), sets.iter().map(|g| g.members.len()).max().unwrap_or(0));
            if step == cull_group::DEFAULT_STEP {
                for (n, g) in sets.iter().enumerate() {
                    report += &format!("{tier}\t{}\t{}\n", n + 1, g.members.iter().map(|&m| rows[m].0.clone()).collect::<Vec<_>>().join(" "));
                }
                let same = |a: &str, b: &str| sets.iter().any(|g| g.members.iter().any(|&m| rows[m].0.starts_with(a)) && g.members.iter().any(|&m| rows[m].0.starts_with(b)));
                println!("  _DSC2518+_DSC2519 together: {}   _DSC2691+_DSC2693 together: {}", same("_DSC2518", "_DSC2519"), same("_DSC2691", "_DSC2693"));
            }
        }
    }
    match env("IMMAGE_CULL_OUT") {
        Some(out) => std::fs::write(out, report).unwrap(),
        None => print!("{report}"),
    }
}

/// Measures and plans a folder of real JPEGs (`IMMAGE_CULL_PHOTOS`), each shrunk to the 1024 pixel
/// long side of the engine's analysis preview, in the Layout tier with no capture times: prints
/// every photo's reading and decision, and checks the plan's invariants.
#[test]
#[ignore = "needs a folder of real photos"]
fn real_photos_are_measured_and_planned() {
    let dir = std::env::var("IMMAGE_CULL_PHOTOS").expect("set IMMAGE_CULL_PHOTOS to a folder of JPEGs");
    let mut names: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.to_lowercase().ends_with(".jpg"))
        .collect();
    names.sort();
    let inputs: Vec<Input> = names
        .iter()
        .map(|name| {
            let img = image::open(Path::new(&dir).join(name)).unwrap().to_rgb8();
            let scale = (1024.0 / f64::from(img.width().max(img.height()))).min(1.0);
            let small = imageops::resize(&img, (f64::from(img.width()) * scale).round() as u32, (f64::from(img.height()) * scale).round() as u32, imageops::FilterType::Lanczos3);
            let f = features_of(&small);
            Input { starred: false, path: name.clone(), reading: f.reading, layout: f.layout, histogram: f.histogram, captured: None, embedding: None }
        })
        .collect();
    let settings = CullSettings::default();
    let planned = plan(&inputs, &settings);
    for p in &planned {
        println!(
            "{:<22} crisp {:>7.1} centre {:>7.1} tone {:.2} merit {:.3} spot {} -> {:?}/{:?} set {:?}",
            p.path, p.reading.crispness, p.reading.crispness_centre, p.reading.tone, p.merit, p.soft_spot.is_some(), p.proposed, p.reason, p.group
        );
    }
    let blurry = planned.iter().filter(|p| p.reason == CullReason::Blurry).count();
    let sets = planned.iter().filter_map(|p| p.group).max().unwrap_or(0);
    println!("{} photos: {} blurry, {} sets, {} kept", planned.len(), blurry, sets, planned.iter().filter(|p| p.proposed == CullStatus::Keep).count());
    assert_eq!(planned.len(), names.len());
    assert!(planned.iter().all(|p| p.proposed == CullStatus::Keep || p.reason != CullReason::Unique));
    assert!(planned.iter().all(|p| p.reason != CullReason::Blurry || p.reading.crispness < settings.blur_limit()));
    // every set keeps exactly the best frame it contains first
    for g in 1..=sets {
        let best = planned.iter().filter(|p| p.group == Some(g) && p.reason == CullReason::BestInGroup).count();
        assert_eq!(best, 1, "set {g} has one best frame");
    }
    // the plan is stable
    let again = plan(&inputs, &settings);
    assert!(planned.iter().zip(&again).all(|(a, b)| (a.proposed, a.reason, a.group) == (b.proposed, b.reason, b.group)));
}

/// The run's whole progress sequence over generated JPEGs: the queue measures every photo (decode, measure,
/// cache), the run groups and plans, and the events are the page's `cull-run-progress` payloads in the order
/// `cull_cmds::cull_plan` sends them. The engine's analysis preview is replaced by decoding the file.
mod run_events {
    use super::*;
    use crate::analysis_queue::AnalysisQueue;
    use crate::cull_cmds::progress_payload;
    use crate::cull_queue::{self, Ended, Event, Timing};
    use serde_json::Value;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    fn timing() -> Timing {
        Timing { poll: Duration::from_millis(20), refused: Duration::from_secs(5) }
    }

    /// 24 distinct small JPEGs in `dir`
    fn photos(dir: &Path) -> Vec<String> {
        (0..24)
            .map(|n| {
                let path = dir.join(format!("p{n:02}.jpg"));
                blocks(3 + (n % 7) as u32).save_with_format(&path, image::ImageFormat::Jpeg).unwrap();
                path.to_string_lossy().into_owned()
            })
            .collect()
    }

    /// one run: events as payloads, from "analyzing 0" to "grouping total", then the plan
    fn go(store_dir: &Path, paths: &[String], decoded: &Arc<AtomicUsize>, cancel: &Arc<AtomicBool>, stop_after: Option<usize>) -> (Vec<Value>, Result<usize, Ended>) {
        let queue = AnalysisQueue::new(3, 64);
        let total = paths.len();
        let mut events = vec![progress_payload(1, "analyzing", 0, total, "")];
        let list = Arc::new(paths.to_vec());
        let (dir, d, c, l) = (store_dir.to_path_buf(), decoded.clone(), cancel.clone(), list.clone());
        let work = Arc::new(move |index: usize, _: &crate::analysis_queue::Job| -> Result<crate::cull_features::Features, String> {
            if c.load(Ordering::SeqCst) {
                return Err("cancelled".into());
            }
            let target = CullTarget { path: l[index].clone(), version: 0 };
            let (size, modified) = cull_apply::file_identity(Path::new(&target.path)).ok_or("missing")?;
            let store = Store::open(&dir).map_err(|e| e.to_string())?;
            if let Some((hit, _)) = store.cached(&target, size, modified).and_then(|c| c.into_features()) {
                return Ok(hit);
            }
            d.fetch_add(1, Ordering::SeqCst);
            let features = features_of(&image::open(&target.path).map_err(|e| e.to_string())?.to_rgb8());
            let _ = store.cache_put(&target, size, modified, &crate::cull_store::Cached::of(&features, None, None));
            Ok(features)
        });
        let mut seen = 0usize;
        let flag = cancel.clone();
        let out = cull_queue::run(&queue, total, cancel, timing(), work, &mut |e| match e {
            Event::Done { index, done, total, .. } => {
                events.push(progress_payload(1, "analyzing", done, total, &list[index]));
                seen += 1;
                if stop_after == Some(seen) {
                    flag.store(true, Ordering::SeqCst);
                }
            }
            Event::Waiting { done, total } => events.push(progress_payload(1, "waiting", done, total, "")),
        });
        let result = match out {
            Ok(outcomes) => {
                events.push(progress_payload(1, "grouping", total, total, ""));
                let inputs: Vec<Input> = outcomes
                    .into_iter()
                    .zip(paths)
                    .map(|(o, p)| {
                        let f = o.unwrap();
                        Input { starred: false, path: p.clone(), reading: f.reading, layout: f.layout, histogram: f.histogram, captured: None, embedding: None }
                    })
                    .collect();
                Ok(plan(&inputs, &settings()).len())
            }
            Err(ended) => Err(ended),
        };
        (events, result)
    }

    fn checked(events: &[Value], paths: &[String]) {
        let stages: Vec<&str> = events.iter().map(|e| e["stage"].as_str().unwrap()).collect();
        assert_eq!(stages.first(), Some(&"analyzing"));
        assert_eq!(stages.last(), Some(&"grouping"), "the grouping event ends the run");
        assert_eq!(stages.iter().filter(|s| **s == "grouping").count(), 1);
        let dones: Vec<u64> = events.iter().map(|e| e["done"].as_u64().unwrap()).collect();
        assert!(dones.windows(2).all(|w| w[0] <= w[1]), "done never goes down: {dones:?}");
        assert_eq!(*dones.last().unwrap() as usize, paths.len(), "ends at total");
        assert!(events.iter().all(|e| e["total"].as_u64() == Some(paths.len() as u64) && e["job"] == 1));
        // every photo is named once, by its full path
        let mut named: Vec<&str> = events.iter().filter_map(|e| e["path"].as_str()).filter(|p| !p.is_empty()).collect();
        named.sort_unstable();
        let mut want: Vec<&str> = paths.iter().map(|p| p.as_str()).collect();
        want.sort_unstable();
        assert_eq!(named, want);
    }

    #[test]
    fn a_full_run_reports_in_order_and_a_second_run_reads_the_cache() {
        let dir = tempfile::tempdir().unwrap();
        let paths = photos(dir.path());
        let store = dir.path().join("cull");
        let (decoded, cancel) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicBool::new(false)));
        let (events, planned) = go(&store, &paths, &decoded, &cancel, None);
        assert_eq!(planned.unwrap(), paths.len());
        checked(&events, &paths);
        assert_eq!(decoded.load(Ordering::SeqCst), paths.len(), "the first run measures every photo");
        // the same photos again: every one is a cache hit, and the events are the same sequence
        let (again, planned) = go(&store, &paths, &decoded, &Arc::new(AtomicBool::new(false)), None);
        assert_eq!(planned.unwrap(), paths.len());
        checked(&again, &paths);
        assert_eq!(decoded.load(Ordering::SeqCst), paths.len(), "the second run measured nothing");
    }

    #[test]
    fn a_cancel_mid_run_ends_it_with_no_grouping_event() {
        let dir = tempfile::tempdir().unwrap();
        let paths = photos(dir.path());
        let store = dir.path().join("cull");
        let (decoded, cancel) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicBool::new(false)));
        let (events, planned) = go(&store, &paths, &decoded, &cancel, Some(5));
        assert_eq!(planned.err(), Some(Ended::Cancelled));
        assert!(events.iter().all(|e| e["stage"] != "grouping"), "a stopped run never groups");
        let dones: Vec<u64> = events.iter().map(|e| e["done"].as_u64().unwrap()).collect();
        assert!(dones.windows(2).all(|w| w[0] <= w[1]));
        assert!((dones.last().copied().unwrap() as usize) < paths.len(), "it stopped before the end: {dones:?}");
        // a re-run after the stop finishes, and measures only what the stopped run did not cache
        let before = decoded.load(Ordering::SeqCst);
        let (events, planned) = go(&store, &paths, &decoded, &Arc::new(AtomicBool::new(false)), None);
        assert_eq!(planned.unwrap(), paths.len());
        checked(&events, &paths);
        assert!(decoded.load(Ordering::SeqCst) - before < paths.len(), "photos measured before the stop were cached");
    }
}

/// The learning from reviews, end to end: sets of real measured frames are planned, a user whose taste differs from the
/// planner's reviews them (changing the best frame, or confirming it), what they teach is logged, and the next cull ranks
/// the frames of fresh sets the way the user does.
mod learning {
    use super::*;
    use crate::cull_learn::{features, fit, Model};
    use crate::cull_plan::plan_ranked;
    use crate::cull_review::CullEdit;

    /// three frames of one scene: sharp at the edges and soft in the middle, the reverse, and evenly mild
    fn frames(seed: u32) -> Vec<RgbImage> {
        let scene = textured_scene(320, 240, seed);
        let soft = imageops::blur(&scene, 2.5);
        let mix = |centre_sharp: bool| {
            RgbImage::from_fn(320, 240, |x, y| {
                let middle = (80..240).contains(&x) && (60..180).contains(&y);
                if middle == centre_sharp { *scene.get_pixel(x, y) } else { *soft.get_pixel(x, y) }
            })
        };
        vec![mix(false), mix(true), imageops::blur(&scene, 1.0)]
    }

    fn inputs(sets: std::ops::Range<u32>) -> Vec<Input> {
        let mut out = Vec::new();
        for s in sets {
            for (k, image) in frames(s).iter().enumerate() {
                let f = features_of(image);
                out.push(Input { starred: false, path: format!("/s{s}/f{k}.jpg"), reading: f.reading, layout: f.layout, histogram: f.histogram, captured: Some(i64::from(s) * 1000 + k as i64), embedding: None });
            }
        }
        out
    }

    fn settings() -> CullSettings {
        CullSettings { reject_blurry: false, duplicate_ratio: DuplicateRatio::More, similarity_mode: SimilarityMode::Hash, look_alike_step: 4, ..Default::default() }
    }

    /// the frame the user prefers of a set's frames: the crispest over the whole frame
    fn taste(x: &[[f32; crate::cull_learn::WIDTH]]) -> usize {
        (0..x.len()).fold(0, |b, i| if x[i][0] > x[b][0] { i } else { b })
    }

    fn picks(inputs: &[Input], model: Option<&Model>) -> Vec<(usize, usize)> {
        let ranks: Vec<f64> = model.map(|m| inputs.iter().map(|i| m.rank(i.reading.merit, &features(&i.reading))).collect()).unwrap_or_default();
        let planned = plan_ranked(inputs, &settings(), &[], &ranks);
        let sets = planned.iter().filter_map(|p| p.group).max().unwrap_or(0);
        (1..=sets)
            .map(|g| {
                let members: Vec<usize> = (0..planned.len()).filter(|&i| planned[i].group == Some(g)).collect();
                let best = members.iter().copied().find(|&i| planned[i].reason == CullReason::BestInGroup).unwrap();
                let x: Vec<_> = members.iter().map(|&i| features(&inputs[i].reading)).collect();
                (members.iter().position(|&i| i == best).unwrap(), taste(&x))
            })
            .collect()
    }

    #[test]
    fn reviewing_a_personalized_pick_after_reopen_preserves_the_builtin_comparison() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("cull");
        let mut store = Store::open(&path).unwrap();
        let st = settings();
        let inputs = inputs(0..1);
        let baseline = plan(&inputs, &st);
        let (baseline_index, baseline_best) = baseline.iter().enumerate().find(|(_, p)| p.reason == CullReason::BestInGroup).unwrap();
        let group = baseline_best.group.unwrap();
        let preferred = baseline.iter().enumerate().find(|(i, p)| *i != baseline_index && p.group == Some(group)).unwrap().0;
        let mut ranks = vec![0.0; inputs.len()];
        ranks[preferred] = 1.0;
        let items = plan_ranked(&inputs, &st, &[], &ranks)
            .into_iter()
            .map(|planned| Item { target: CullTarget { path: planned.path.clone(), version: 0 }, backing: vec![], size: 10, modified_ms: 20, captured: planned.captured, planned })
            .collect();
        let (session, _) = store.create_session_with("trip", "folder:/trip", &st, items, vec![], None).unwrap();
        drop(store);
        Store::forget(&path);
        let mut store = Store::open(&path).unwrap();
        let decisions = store.decisions(session.id).unwrap();
        assert!(decisions.iter().any(|d| d.path == inputs[preferred].path && d.best));
        assert!(decisions.iter().any(|d| d.path == inputs[baseline_index].path && d.learning.is_some_and(|candidate| candidate.baseline_best)));
        store.edit_learning(session.id, &CullEdit::Review { sets: vec![group], reviewed: true }, Some(0)).unwrap();
        let examples = store.learning_examples().unwrap();
        assert_eq!(examples.len(), 1);
        let example = &examples[0];
        assert_ne!(example.planned, example.chosen);
        assert_eq!(example.x[example.planned], features(&inputs[baseline_index].reading));
        assert_eq!(example.x[example.chosen], features(&inputs[preferred].reading));
    }

    #[test]
    fn reviews_teach_the_next_cull_to_pick_the_users_frames() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(&dir.path().join("cull")).unwrap();
        let train = inputs(0..60);
        let items: Vec<Item> = plan(&train, &settings())
            .into_iter()
            .map(|planned| Item { target: CullTarget { path: planned.path.clone(), version: 0 }, backing: vec![], size: 10, modified_ms: 20, captured: planned.captured, planned })
            .collect();
        let (session, decisions) = store.create_session_with("trip", "folder:/trip", &settings(), items, vec![], None).unwrap();
        let sets = decisions.iter().filter_map(|d| d.group).max().unwrap();
        assert!(sets >= 35, "the frames of a scene group together (a few similar scenes join): {sets}");
        // the user reviews every set: the frame they prefer is made best when the planner chose another
        let mut changed = 0;
        for g in 1..=sets {
            let members: Vec<CullDecision> = store.decisions(session.id).unwrap().into_iter().filter(|d| d.group == Some(g)).collect();
            let x: Vec<_> = members.iter().map(|d| features(&d.reading)).collect();
            let want = taste(&x);
            if !members[want].best {
                store.edit(session.id, &CullEdit::MakeBest { decision_id: members[want].id }).unwrap();
                changed += 1;
            }
            store.edit_learning(session.id, &CullEdit::Review { sets: vec![g], reviewed: true }, Some(0)).unwrap();
        }
        assert!(changed > 20, "the planner and this user differ often enough to teach something: {changed}");
        let examples = store.learning_examples().unwrap();
        assert_eq!(examples.len() as u32, sets);
        let (standing, model) = fit(&examples);
        let model = model.unwrap_or_else(|| panic!("a clear taste over {sets} sets passes the gate: {standing:?}"));
        assert!(standing.model_right > standing.planner_right + 10, "{standing:?}");
        // fresh scenes the model never saw: the plain plan against the learned one
        let fresh = inputs(100..140);
        let agree = |p: &[(usize, usize)]| p.iter().filter(|(got, want)| got == want).count();
        let (plain_picks, learned_picks) = (picks(&fresh, None), picks(&fresh, Some(&model)));
        let (plain, learned, n) = (agree(&plain_picks), agree(&learned_picks), learned_picks.len());
        println!("{sets} reviewed sets ({changed} changed): held out the planner {} and the model {}; fresh sets {n}: plain {plain}, learned {learned}", standing.planner_right, standing.model_right);
        assert!(n >= 30 && learned * 10 >= n * 9 && learned > plain + n / 5, "of {n} fresh sets the learned ranking picks the user's frame {learned} times, the plain one {plain}");
    }
}
