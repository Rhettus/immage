// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The smart first draft: from photos a book has measured (books_insight.rs),
//! which to leave out and why, which to keep, in what order, on which pages,
//! with what words; and the fixes Immage makes by itself after a draft or an
//! edit, so the checks list keeps only what needs the owner. Pure, like
//! books_layout.rs: no files, no engine.
//!
//! Every reason and every line of book text is made from what was measured or
//! read from the photo (its capture time); nothing is guessed. Book text is
//! English data, as the assistant's is; the words the app shows about the
//! draft (`Why`, `Fix`) are codes with English beside them, like checks.

use crate::books::{Binding, Book, Layout, Page, PhotoRef, Slot, Spread};
use crate::books_insight::Insight;
use crate::books_layout::{self, cover_crop, keep, page_rule, size_of, KEEP_MIN};
use crate::cull_measure::Fingerprint;
use crate::faces_culling::EyeLabel;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::{BTreeMap, BTreeSet};

// ---------------------------------------------------------------- verdicts

/// Why a photo is not in the book.
#[derive(Serialize, Deserialize, Type, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
#[serde(rename = "BookWhyOut")]
pub enum Why {
    /// soft where it matters: the subject, or the whole frame when there is none
    Blurry,
    /// the subject finder found nothing, and the frame is not crisp either
    NoSubject,
    TooDark,
    TooBright,
    /// the subject hardly stands out from what is round it
    Hidden,
    /// a near-duplicate of a photo kept (`like`)
    Duplicate,
    /// too few pixels to print sharp anywhere in this book (`prints_soft_everywhere`)
    Small,
    /// good, and left for the owner to bring in: the book had enough
    Spare,
    /// not measured yet
    NotAnalysed,
    /// the owner rejected it
    Rejected,
    /// it has none of the keywords or people the draft was asked to show, or one it was asked to leave out
    OffTopic,
    /// the owner rated or picked another frame of this moment (`like`) above it
    Preferred,
    /// the eyes of its main face are closed
    EyesClosed,
    /// the owner gave it one star
    LowRating,
    /// good, but the book has its share of photos of this subject (by keyword) already
    Repeat,
}

/// crispness below which a frame is soft: Auto Cull's default (cull_measure.rs `BLUR_STEPS`)
fn blur_limit() -> f64 {
    crate::cull_measure::BLUR_STEPS[crate::cull_group::DEFAULT_STEP]
}
/// a frame with no subject found needs its sharpest part this many times the blur limit to be
/// worth a page: a crisp landscape is, a soft frame of grass where a bird was is not
const NO_SUBJECT_PEAK: f64 = 6.0;
/// mean lightness (L*/100) below which, with `DARK_SHARE` of it near black, a frame is too dark
const DARK_MEAN: f32 = 0.16;
const DARK_SHARE: f32 = 0.45;
/// the share near white from which a frame is blown out
const LIGHT_SHARE: f32 = 0.40;
/// visibility below which the subject cannot be seen on paper
pub const HIDDEN: f32 = 0.30;
/// a subject this dark (L*/100) needs more than `HIDDEN` to stand out
const DARK_SUBJECT: f32 = 0.10;
const DARK_SUBJECT_HIDDEN: f32 = 0.50;

/// Why a measured photo should stay out, whatever else is in the book; None when it may go in.
pub fn judge(ins: &Insight) -> Option<Why> {
    if ins.brightness < DARK_MEAN && ins.dark > DARK_SHARE {
        return Some(Why::TooDark);
    }
    if ins.light > LIGHT_SHARE {
        return Some(Why::TooBright);
    }
    let limit = blur_limit();
    let r = ins.reading();
    if crate::cull_plan::soft_verdict(&r, limit, crate::cull_plan::SubjectFocus::Rescue).is_some() {
        return Some(if ins.looked && ins.subject.is_none() { Why::NoSubject } else { Why::Blurry });
    }
    if ins.looked && ins.subject.is_none() && (ins.peak as f64) < limit * NO_SUBJECT_PEAK {
        return Some(Why::NoSubject);
    }
    if let Some(v) = ins.visibility {
        let dark = ins.subject_light.is_some_and(|l| l < DARK_SUBJECT);
        if v < HIDDEN || (dark && v < DARK_SUBJECT_HIDDEN) {
            return Some(Why::Hidden);
        }
    }
    None
}

/// The sharpest tenth of a frame is about this much crisper than a sharp subject
/// in it (placed on a library of bird photos: the subject's crispness over the frame's peak is
/// 0.4 to 0.5 for crisp birds)
const PEAK_TO_SUBJECT: f64 = 0.4;

/// How strong a photo is for a page, 0..1, held down when its subject is small,
/// missing or hard to see. A photo whose subject was measured is as sharp as its
/// subject: a crisp hawk on a smooth sky is a crisp photo, though the sky has no
/// detail. Before that, its sharpest part stands in for the subject.
pub fn score(ins: &Insight) -> f32 {
    let tone = ins.tone as f64;
    let sharp = match (ins.subject.is_some(), ins.subject_crispness) {
        (true, Some(c)) => crate::cull_measure::merit_of(c as f64, c as f64, tone) as f32,
        (false, Some(c)) => crate::cull_measure::merit_of(ins.crispness as f64, c as f64, tone) as f32,
        (_, None) if !ins.looked => {
            let guess = ins.peak as f64 * PEAK_TO_SUBJECT;
            ins.merit.max(crate::cull_measure::merit_of(guess.max(ins.crispness as f64), guess, tone) as f32 * 0.9)
        }
        _ => ins.merit,
    };
    let seen = ins.visibility.map(|v| 0.6 + 0.4 * v.clamp(0.0, 1.0)).unwrap_or(0.8);
    // a subject too small to judge, or none at all (an empty tree, a wide view), makes a
    // quieter page: such photos still go in, but after those with a subject to see
    let size = match (ins.looked, ins.subject, ins.subject_share) {
        (true, Some(_), Some(s)) => 0.75 + 0.25 * (s / 0.05).min(1.0),
        (true, None, _) => 0.5,
        // not looked at yet: after the photos whose subject is known to be there
        _ => 0.75,
    };
    sharp * seen * size
}

/// A photo with this long side or more prints a bordered page well; smaller ones
/// go on a page of two (rank below holds them down a little, so an original beats a
/// small copy of it, but a clear small photo still beats an empty large one).
const PRINT_LONG_SIDE: f32 = 1600.0;
const SMALL_FIT: f32 = 0.6;

/// `score`, held down for a photo too small to print a page well.
pub fn rank(p: &PhotoRef) -> f32 {
    let Some(ins) = &p.insight else { return 0.0 };
    let long = p.w.max(p.h) as f32;
    let fit = if long > 0.0 { (long / PRINT_LONG_SIDE).clamp(SMALL_FIT, 1.0) } else { 1.0 };
    score(ins) * fit
}

/// No subject: a looked-at photo in which the subject finder found nothing to show
/// (a bare tree, grass, a fence). A book gets about one such quiet page a section.
pub fn quiet(ins: &Insight) -> bool {
    ins.looked && ins.subject.is_none()
}

// ---------------------------------------------------------------- the owner's word

/// What the owner told Immage of a photo (stars, reject, the Pick keyword, color
/// labels, keywords) and what Faces stored of it, read fresh for each draft
/// (books_analysis.rs `owners`). The default is a photo nobody said anything about,
/// and a draft of such photos is the draft from measurements alone.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Owner {
    pub rating: u8,
    pub rejected: bool,
    /// the Pick keyword (library.ts `PICK_KEYWORD`)
    pub picked: bool,
    /// darktable's color label bits
    pub labels: u32,
    /// the owner's keywords, lowercase, "|" between the levels of a hierarchy
    pub keywords: Vec<String>,
    /// the words Immage's keyword suggestions fit to the picture (keyword_suggest.rs), lowercase
    pub auto: Vec<String>,
    /// None when Faces is off or has not scanned the photo
    pub faces: Option<Faces>,
}

/// What Faces stored of a photo.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Faces {
    pub count: u32,
    /// the main face's eye verdict (faces_culling.rs `assess`), None while unknown
    pub eyes: Option<EyeLabel>,
    /// the people named in it, lowercase
    pub people: Vec<String>,
}

/// What a draft is asked to be about. Words match a keyword's level or an automatic
/// word, people a name in Faces, both without regard to case. Empty asks nothing.
#[derive(Serialize, Deserialize, Type, Clone, Debug, Default, PartialEq)]
#[serde(rename = "BookFocus")]
pub struct Focus {
    /// only photos with one of these keywords
    #[serde(default)]
    pub keywords: Vec<String>,
    /// no photo with one of these keywords
    #[serde(default)]
    pub leave_out: Vec<String>,
    /// only photos of one of these people; ignored when no photo has faces stored
    #[serde(default)]
    pub people: Vec<String>,
}

impl Owner {
    fn words(&self) -> impl Iterator<Item = &str> {
        self.keywords.iter().flat_map(|k| k.split('|')).chain(self.auto.iter().map(String::as_str)).map(str::trim)
    }
    fn has_word(&self, word: &str) -> bool {
        let w = word.trim().to_lowercase();
        !w.is_empty() && self.words().any(|k| k == w)
    }
    fn eyes(&self) -> Option<EyeLabel> {
        self.faces.as_ref().and_then(|f| f.eyes)
    }
    fn closed(&self) -> bool {
        matches!(self.eyes(), Some(EyeLabel::Closed | EyeLabel::Semi))
    }
    /// The owner's choice among frames of one moment: a pick, then by stars; an
    /// unrated frame above a one-star one.
    fn preference(&self) -> u8 {
        if self.picked {
            6
        } else {
            match self.rating {
                0 => 1,
                1 => 0,
                r => r.min(5),
            }
        }
    }
    /// The owner wants it: a soft or dark frame the measurements would leave out goes in
    fn keeps(&self) -> bool {
        self.picked || self.rating >= 4
    }
    /// How much the owner's word moves a photo's score: a 4-5 star or picked photo
    /// beats an unrated one of about its quality, a one-star one loses to it, and the
    /// main face's closed eyes cost more than most softness.
    pub fn weight(&self) -> f32 {
        let stars = match self.rating {
            0 => 1.0,
            1 => 0.55,
            2 => 1.1,
            3 => 1.25,
            4 => 1.45,
            _ => 1.6,
        };
        let pick = if self.picked { 1.5 } else { 1.0 };
        let label = if self.labels != 0 { 1.05 } else { 1.0 };
        let eyes = match self.eyes() {
            Some(EyeLabel::Closed) => 0.35,
            Some(EyeLabel::Semi) => 0.7,
            Some(EyeLabel::Open) => 1.05,
            None => 1.0,
        };
        stars * pick * label * eyes
    }
    /// The subject it is of, for variety: its most specific own keyword, else the
    /// automatic word fewest photos share (`common` counts them)
    fn topic(&self, common: &BTreeMap<String, usize>) -> Option<String> {
        let rarest = |ws: Vec<&str>| ws.into_iter().filter(|w| !w.is_empty()).min_by_key(|w| (common.get(*w).copied().unwrap_or(0), w.to_string())).map(str::to_string);
        rarest(self.keywords.iter().filter_map(|k| k.rsplit('|').next()).map(str::trim).collect()).or_else(|| rarest(self.auto.iter().map(|w| w.trim()).collect()))
    }
}

impl Focus {
    pub fn is_empty(&self) -> bool {
        self.keywords.is_empty() && self.leave_out.is_empty() && self.people.is_empty()
    }
    /// Whether a photo is about what was asked. `faces_known`: some photo has faces
    /// stored; without that a people focus could only empty the book, so it is ignored.
    pub fn admits(&self, o: &Owner, faces_known: bool) -> bool {
        if self.leave_out.iter().any(|w| o.has_word(w)) {
            return false;
        }
        if !self.keywords.is_empty() && !self.keywords.iter().any(|w| o.has_word(w)) {
            return false;
        }
        if faces_known && !self.people.is_empty() {
            let names = o.faces.as_ref().map(|f| f.people.as_slice()).unwrap_or(&[]);
            return self.people.iter().map(|p| p.trim().to_lowercase()).any(|p| names.contains(&p));
        }
        true
    }
}

/// Two group photos of the same people a short while apart: the same faces in the
/// same line-up, which look alike in print however the background moved
fn same_group(a: &Owner, b: &Owner, ta: Option<i64>, tb: Option<i64>) -> bool {
    let (Some(x), Some(y)) = (&a.faces, &b.faces) else { return false };
    if x.count < 2 || y.count < 2 {
        return false;
    }
    let near = matches!((ta, tb), (Some(p), Some(q)) if (p - q).abs() <= SCENE_WINDOW);
    let names = |f: &Faces| f.people.iter().cloned().collect::<BTreeSet<String>>();
    near && if x.people.is_empty() && y.people.is_empty() { x.count == y.count } else { names(x) == names(y) }
}

/// photos of one scene: taken this close in time, and alike (`same_scene`)
const SCENE_WINDOW: i64 = 20 * 60;
/// color layouts (cull_features.rs `layout_distance`) closer than this are one scene
/// when taken within `SCENE_WINDOW`; placed on a library of bird photos, where one photo in twenty
/// of those taken an hour or more apart is this close
pub const SCENE_NEAR: f64 = 0.10;
/// and closer than this when either photo has no capture time (one in a hundred)
pub const SCENE_NEAR_UNTIMED: f64 = 0.06;
/// fingerprints this close are one scene too, within `SCENE_WINDOW`
const SCENE_BITS: u32 = 15;

/// Two photos of one scene: the same bird on the same branch, the same tree, the
/// same stretch of sky, a few minutes apart. Unlike `look_alikes`, two frames that
/// differ a little in pose or framing are still one scene.
pub fn same_scene(a: &Insight, b: &Insight) -> bool {
    let d = crate::books_insight::scene_distance(a, b);
    match (a.captured, b.captured) {
        (Some(x), Some(y)) => {
            if burst(x, y) {
                return true;
            }
            if (x - y).abs() > SCENE_WINDOW {
                return false;
            }
            let bits = matches!((Fingerprint::from_text(&a.look), Fingerprint::from_text(&b.look)), (Some(x), Some(y)) if x.distance(&y) <= SCENE_BITS);
            bits || d.is_some_and(|d| d < SCENE_NEAR)
        }
        _ => d.is_some_and(|d| d < SCENE_NEAR_UNTIMED),
    }
}

/// The most photos the subject finder looks at in one run. The subject mask takes
/// seconds a photo on a CPU (about 15 on an 8-core laptop), so it looks only at the
/// photos a draft would use. On a library of bird photos a third of those turn out to have no
/// subject or a hidden one, and their replacements are looked at in turn: a book of
/// 36 photos took about 75 looks to settle, so the budget is 80; past it the rest
/// are judged on their whole frame.
pub const SUBJECT_BUDGET: usize = 80;

/// The photos (indexes into `photos`) whose subject is worth looking for next, best
/// first, at most `budget`, none of those `tried` before: the photos a draft of
/// `want` photos would lay out, of those still in the running
/// (not out for their exposure, for softness all over, or for what their subject
/// showed), that have not been looked at. Asked again after those were looked at, it
/// names the frame that takes the place of one that fell out, and nothing once the
/// draft's photos have all been looked at.
#[cfg(test)]
pub fn subject_wanted(photos: &[PhotoRef], binding: Binding, size: &str, want: usize, tried: &BTreeSet<usize>, budget: usize) -> Vec<usize> {
    subject_wanted_for(photos, &[], &Focus::default(), binding, size, want, tried, budget)
}

/// `subject_wanted` for a draft that heeds the owner's word (`owners`, one for each of
/// `photos`, or none) and a `focus`: the photos it would never use are not looked at.
#[allow(clippy::too_many_arguments)]
pub fn subject_wanted_for(photos: &[PhotoRef], owners: &[Owner], focus: &Focus, binding: Binding, size: &str, want: usize, tried: &BTreeSet<usize>, budget: usize) -> Vec<usize> {
    let none = Owner::default();
    let owner = |i: usize| owners.get(i).unwrap_or(&none);
    let faces_known = owners.iter().any(|o| o.faces.is_some());
    let open: Vec<usize> = (0..photos.len())
        .filter(|&i| {
            let o = owner(i);
            !o.rejected
                && focus.admits(o, faces_known)
                && photos[i].insight.as_ref().is_some_and(|ins| {
                    // soft everywhere, even its sharpest part: no subject can save it
                    o.keeps() || judge(ins).is_none() && (ins.looked || (ins.peak as f64) >= blur_limit())
                })
        })
        .collect();
    let pool: Vec<PhotoRef> = open.iter().map(|&i| photos[i].clone()).collect();
    let pool_owners: Vec<Owner> = if owners.is_empty() { Vec::new() } else { open.iter().map(|&i| owner(i).clone()).collect() };
    let book = draft_with("", binding, size, &pool, Some(want), &pool_owners, focus).book;
    let at: BTreeMap<(&str, u32), usize> = open.iter().map(|&i| ((photos[i].path.as_str(), photos[i].version), i)).collect();
    let mut wanted: Vec<usize> = first_pages(&book)
        .keys()
        .filter_map(|&k| book.photos.get(k as usize).and_then(|p| at.get(&(p.path.as_str(), p.version)).copied()))
        .filter(|&i| !tried.contains(&i) && photos[i].insight.as_ref().is_some_and(|ins| !ins.looked))
        .collect();
    wanted.sort_by(|&a, &b| rank(&photos[b]).total_cmp(&rank(&photos[a])).then(a.cmp(&b)));
    wanted.truncate(budget);
    wanted
}

// ---------------------------------------------------------------- the fold

/// Half the band round the fold a subject must stay out of, as a share of the spread's width.
pub const FOLD_HALF_BAND: f32 = 0.06;

/// The subject's left and right edge on a spread, as shares of its width, for a crop.
fn on_spread(subject: [f32; 4], crop: &books_layout::Rect) -> (f32, f32) {
    ((subject[0] - crop.x) / crop.w, (subject[0] + subject[2] - crop.x) / crop.w)
}

/// Whether the subject's box, under `crop` of a spread, keeps out of the fold's band.
pub fn clear_of_fold(subject: [f32; 4], crop: &books_layout::Rect) -> bool {
    let (a, b) = on_spread(subject, crop);
    b <= 0.5 - FOLD_HALF_BAND || a >= 0.5 + FOLD_HALF_BAND
}

/// The focus that puts an across photo's subject on one page, clear of the fold and
/// whole, as near a third of the spread as the photo allows; None when no crop does.
pub fn across_focus(aspect: f32, subject: [f32; 4], bx: f32, by: f32) -> Option<[f32; 2]> {
    let (probe, _) = cover_crop(aspect, bx, by, [0.5, 0.5]);
    let cw = probe.w;
    let fy = subject[1] + subject[3] / 2.0;
    let mut best: Option<(f32, [f32; 2])> = None;
    const STEPS: usize = 200;
    for k in 0..=STEPS {
        let x = (1.0 - cw) * k as f32 / STEPS as f32;
        let focus = [x + cw / 2.0, fy];
        let (crop, _) = cover_crop(aspect, bx, by, focus);
        let (a, b) = on_spread(subject, &crop);
        // the subject whole, a little in from the outer edges, and off the fold
        if a < 0.02 || b > 0.98 || !clear_of_fold(subject, &crop) {
            continue;
        }
        let mid = (a + b) / 2.0;
        let cost = (mid - 1.0 / 3.0).abs().min((mid - 2.0 / 3.0).abs());
        if best.is_none_or(|(c, _)| cost < c) {
            best = Some((cost, focus));
        }
        if cw >= 1.0 {
            break;
        }
    }
    best.map(|(_, f)| f)
}

/// Which page of its spread an across photo's subject is on under `focus`: 0 left, 1 right.
fn subject_side(aspect: f32, subject: [f32; 4], bx: f32, by: f32, focus: [f32; 2]) -> u8 {
    let (crop, _) = cover_crop(aspect, bx, by, focus);
    let (a, b) = on_spread(subject, &crop);
    u8::from((a + b) / 2.0 > 0.5)
}

// ---------------------------------------------------------------- words

/// Wall-clock seconds (read as UTC) to a date and time.
fn when(secs: i64) -> Option<chrono::NaiveDateTime> {
    chrono::DateTime::from_timestamp(secs, 0).map(|t| t.naive_utc())
}

fn part_of_day(t: &chrono::NaiveDateTime) -> &'static str {
    use chrono::Timelike;
    match t.hour() {
        0..=4 => "night",
        5..=11 => "morning",
        12..=16 => "afternoon",
        17..=20 => "evening",
        _ => "night",
    }
}

/// "Saturday, 14 March · morning"
pub fn section_label(secs: i64) -> String {
    when(secs).map(|t| format!("{} · {}", t.format("%A, %-d %B"), part_of_day(&t))).unwrap_or_default()
}

/// "14 March 2026", "14–16 March 2026", "28 February – 3 March 2026", "December 2025 – January 2026"
pub fn date_range(first: i64, last: i64) -> String {
    use chrono::Datelike;
    let (Some(a), Some(b)) = (when(first), when(last)) else { return String::new() };
    let (a, b) = (a.date(), b.date());
    if a == b {
        a.format("%A, %-d %B %Y").to_string()
    } else if (a.year(), a.month()) == (b.year(), b.month()) {
        format!("{}–{}", a.format("%-d"), b.format("%-d %B %Y"))
    } else if a.year() == b.year() && (b - a).num_days() < 62 {
        format!("{} – {}", a.format("%-d %B"), b.format("%-d %B %Y"))
    } else if a.year() == b.year() {
        format!("{} – {}", a.format("%B"), b.format("%B %Y"))
    } else {
        format!("{} – {}", a.format("%B %Y"), b.format("%B %Y"))
    }
}

/// "7:42 in the morning"
/// "8:44 in the morning"; "Sunday, 8:44 in the morning" when that is another day
/// than `since`, the start of its section
fn time_caption(secs: i64, since: Option<i64>) -> String {
    use chrono::Timelike;
    let other_day = since.and_then(when).map(|s| s.date()) != when(secs).map(|t| t.date()) && since.is_some();
    when(secs)
        .map(|t| {
            let h = match t.hour() % 12 {
                0 => 12,
                h => h,
            };
            let part = match part_of_day(&t) {
                "night" => "at night".to_string(),
                p => format!("in the {p}"),
            };
            let time = format!("{h}:{:02} {part}", t.minute());
            if other_day { format!("{}, {time}", t.format("%A")) } else { time }
        })
        .unwrap_or_default()
}

fn plural(n: usize, one: &str, many: &str) -> String {
    if n == 1 { format!("1 {one}") } else { format!("{n} {many}") }
}

// ---------------------------------------------------------------- the draft

/// A photo the draft did not put in the book, and why. `like` is the photo
/// (an index into `book.photos`) it is a near-duplicate of.
#[derive(Serialize, Deserialize, Type, Clone, Debug, PartialEq)]
#[serde(rename = "BookLeftOut")]
pub struct LeftOut {
    pub photo: u32,
    pub why: Why,
    #[serde(default)]
    pub like: Option<u32>,
}

#[derive(Debug)]
pub struct Draft {
    pub book: Book,
    pub left_out: Vec<LeftOut>,
    /// what `normalise` changed after laying it out
    pub fixed: Vec<Fix>,
}

/// Sets of look-alikes of one moment among `among` (indexes into `photos`), each
/// best first by `rank`, two or more photos each; photos with no fingerprint join none.
pub fn look_alikes(photos: &[PhotoRef], among: &[usize]) -> Vec<Vec<usize>> {
    let looks: Vec<Option<Fingerprint>> = among.iter().map(|&i| photos[i].insight.as_ref().and_then(|x| Fingerprint::from_text(&x.look))).collect();
    let names: Vec<String> = among.iter().map(|i| i.to_string()).collect();
    let measured: Vec<usize> = (0..among.len()).filter(|&k| looks[k].is_some()).collect();
    let scores: Vec<f32> = among.iter().map(|&i| rank(&photos[i])).collect();
    let items: Vec<crate::cull_group::Item> = measured
        .iter()
        .map(|&k| crate::cull_group::Item {
            quality: scores[k] as f64,
            hash: &looks[k].as_ref().expect("measured").0,
            layout: &[],
            captured: photos[among[k]].insight.as_ref().and_then(|x| x.captured),
            embedding: None,
            histogram: None,
            path: &names[k],
        })
        .collect();
    let ins = |k: usize| photos[among[k]].insight.as_ref();
    let mut out = Vec::new();
    for g in crate::cull_group::group(&items, crate::cull_group::Tier::Hash, crate::cull_group::DEFAULT_STEP) {
        let mut set: Vec<usize> = g.members.iter().map(|&m| measured[m]).collect();
        set.sort_by(|&a, &b| scores[b].total_cmp(&scores[a]).then(a.cmp(&b)));
        // a fingerprint of a plain frame (sky, mist) says little, so a set is held
        // together by color layout too: a member far in layout from every head so far
        // heads a set of its own (a hawk against blue sky is no frame of a leafy oak)
        let mut parts: Vec<Vec<usize>> = Vec::new();
        for k in set {
            let near = |h: usize| match (ins(h), ins(k)) {
                (Some(a), Some(b)) => crate::books_insight::scene_distance(a, b).is_none_or(|d| d < SCENE_NEAR),
                _ => true,
            };
            match parts.iter_mut().find(|p| near(p[0])) {
                Some(p) => p.push(k),
                None => parts.push(vec![k]),
            }
        }
        out.extend(parts.into_iter().filter(|p| p.len() > 1).map(|p| p.into_iter().map(|k| among[k]).collect()));
    }
    out
}

/// photos a book gets when the caller names no number: about a 40-page book
pub const DEFAULT_PHOTOS: usize = 36;
/// a new section where the clock jumps this far, or the day changes
const SECTION_GAP: i64 = 3 * 3600;
/// a section shorter than this joins the one before
const SECTION_MIN: usize = 3;
/// photos this close in time are of one moment, for choosing and pairing
const MOMENT: i64 = 120;
/// frames this close in time are one burst at one subject, however the bird moved or
/// the framing changed between them (in a library of bird photos, one bird on one branch over 37 s
/// whose frames differ too much in color layout to count as one scene): a book keeps one
const BURST: i64 = 60;

/// a second photo of a scene goes in only this long after the first: the same tree
/// in other light later in the walk, not the frame a minute after
const REVISIT: i64 = 5 * 60;
/// the least share of the photos asked for that `choose` keeps before it stops at the
/// repeats; the draft asks for more when a book this short breaks the printer's page rule
const SHORTER: f32 = 2.0 / 3.0;

fn burst(a: i64, b: i64) -> bool {
    (a - b).abs() <= BURST
}
/// at most one photo across a spread for this many photos
const ACROSS_EVERY: usize = 8;
/// full-bleed pages in a row before a quieter page
const BLEED_RUN: usize = 2;
/// photos this close in time may share a page of two
const TWO_WINDOW: i64 = 30 * 60;
/// a time caption on every this many bordered pages of a section
const CAPTION_EVERY: usize = 4;
/// about the white round a bordered photo (books_layout.rs `photo_margin`), for its print size
const BORDER_MM: f32 = 14.0;

#[derive(Clone)]
struct Cand {
    photo: u32,
    ins: Option<Insight>,
    aspect: f32,
    score: f32,
    /// where it came in the input
    order: usize,
    /// how many frames of this moment it stands for, itself included
    frames: usize,
    /// sharpest of those frames
    sharpest: bool,
    /// what the owner told Immage of it
    owner: Owner,
    /// the frame of its burst (an index into the candidates) the owner rated or picked above it
    outranked: Option<usize>,
    /// the subject it is of, by keyword (`Owner::topic`)
    topic: Option<String>,
}

/// How close a photo is, from the share of the frame its subject fills: a wide view
/// (no subject, or a small one in its setting), a medium shot, or a close-up or detail.
/// A book reads better mixing them, as a film cuts between wide, medium and close
/// (`choose`, `separate`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Shot {
    Wide,
    Medium,
    Close,
}

/// a subject under this share of the frame is a figure in its setting: a wide view
const WIDE_SHARE: f32 = 0.02;
/// a subject over this share fills the frame: a close-up or detail
const CLOSE_SHARE: f32 = 0.25;
/// one kind of shot holds at most this share of a book before the others go first
const SHOT_SHARE: f32 = 0.5;
/// close-ups and details are wanted at least this share of a book, when there are some
const CLOSE_WANTED: f32 = 0.15;
/// a jump in mean lightness this big between photos next to each other jars
const TONE_JUMP: f32 = 0.3;
/// how far ahead `separate` looks for a better next photo, keeping capture order otherwise
const REORDER_REACH: usize = 3;

impl Cand {
    fn shot(&self) -> Shot {
        match &self.ins {
            Some(i) if i.looked => match (i.subject, i.subject_share) {
                (None, _) => Shot::Wide,
                (Some(_), Some(s)) if s < WIDE_SHARE => Shot::Wide,
                (Some(_), Some(s)) if s >= CLOSE_SHARE => Shot::Close,
                _ => Shot::Medium,
            },
            _ => Shot::Medium,
        }
    }
    fn brightness(&self) -> Option<f32> {
        self.ins.as_ref().map(|i| i.brightness)
    }
    fn subject(&self) -> Option<[f32; 4]> {
        self.ins.as_ref().and_then(|i| i.subject_for(self.aspect))
    }
    fn centre(&self) -> [f32; 2] {
        self.ins.as_ref().map(|i| i.centre(self.aspect)).unwrap_or([0.5, 0.5])
    }
    fn captured(&self) -> Option<i64> {
        self.ins.as_ref().and_then(|i| i.captured)
    }
    fn face(&self) -> bool {
        self.ins.as_ref().is_some_and(|i| i.face && i.subject.is_some())
    }
}

enum Unit {
    Opener { text: String, count: usize },
    One { c: usize, layout: Layout, caption: String, note: String },
    Two { a: usize, b: usize, note: String },
    Across { c: usize, focus: [f32; 2] },
}

/// What the measurements say about a kept photo, as the first half of a reason.
fn photo_note(c: &Cand) -> String {
    let what = if c.face() { "the face" } else { "the subject" };
    let o = &c.owner;
    let yours = if o.picked {
        Some("Your pick".to_string())
    } else if o.rating >= 2 {
        Some(format!("You gave it {} stars", o.rating))
    } else {
        None
    };
    let mut s = match (yours, c.frames > 1) {
        (Some(y), true) => format!("{y}, of {} frames of this moment", c.frames),
        (Some(y), false) => y,
        (None, true) => format!("{} of {} frames of this moment", if c.sharpest { "Sharpest" } else { "Best" }, c.frames),
        (None, false) => "Crisp and well exposed".to_string(),
    };
    if o.eyes() == Some(EyeLabel::Open) {
        s.push_str("; eyes open");
    }
    if let Some(v) = c.ins.as_ref().and_then(|i| i.visibility) {
        if v >= 0.6 {
            s.push_str(&format!("; {what} stands out clearly"));
        }
    }
    s
}

fn ppi(p: &PhotoRef, crop_w: f32, box_w_mm: f32) -> f32 {
    if p.w == 0 { 300.0 } else { p.w as f32 * crop_w / (box_w_mm / 25.4) }
}

/// The smart draft of a book from `photos` (with their insights; one without is
/// kept but ranked low). `target` is how many photos the book should hold, or
/// `DEFAULT_PHOTOS`. Every photo goes in the book's photo table; the kept and
/// the spare ones go in its pool.
#[cfg(test)]
pub fn draft(title: &str, binding: Binding, size: &str, photos: &[PhotoRef], target: Option<usize>) -> Draft {
    draft_with(title, binding, size, photos, target, &[], &Focus::default())
}

/// `draft`, heeding what the owner told Immage of each photo (`owners`, in the order
/// of `photos`; empty for none) and what the book is to be about (`focus`). A
/// rejected photo or one off the focus never goes in; stars, picks and labels
/// raise a photo (`Owner::weight`) and decide between frames of one moment, closed
/// eyes lower it, and photos of a subject (by keyword) already well represented
/// give way to others.
pub fn draft_with(title: &str, binding: Binding, size: &str, photos: &[PhotoRef], target: Option<usize>, owners: &[Owner], focus: &Focus) -> Draft {
    let mut book = books_layout::new_book(title, binding, size);
    let idx: Vec<u32> = photos.iter().map(|p| book.photo_index(p)).collect();
    let faces_known = owners.iter().any(|o| o.faces.is_some());
    // how many photos share each automatic word, for each photo's topic
    let mut common: BTreeMap<String, usize> = BTreeMap::new();
    for o in owners {
        for w in o.auto.iter().map(|w| w.trim().to_string()).collect::<BTreeSet<_>>() {
            *common.entry(w).or_default() += 1;
        }
    }
    let mut left_out = Vec::new();
    let mut cands: Vec<Cand> = Vec::new();
    for (order, (&photo, p)) in idx.iter().zip(photos).enumerate() {
        if cands.iter().any(|c| c.photo == photo) || left_out.iter().any(|l: &LeftOut| l.photo == photo) {
            continue;
        }
        let owner = owners.get(order).cloned().unwrap_or_default();
        if owner.rejected {
            left_out.push(LeftOut { photo, why: Why::Rejected, like: None });
            continue;
        }
        if !focus.admits(&owner, faces_known) {
            left_out.push(LeftOut { photo, why: Why::OffTopic, like: None });
            continue;
        }
        let ins = p.insight.clone().filter(|i| i.v > 0);
        let aspect = if p.w > 0 && p.h > 0 { p.aspect() } else { ins.as_ref().map(|i| i.aspect).filter(|a| *a > 0.0).unwrap_or(1.5) };
        if let Some(why) = ins.as_ref().and_then(judge).filter(|_| !owner.keeps()) {
            left_out.push(LeftOut { photo, why, like: None });
            continue;
        }
        let score = if ins.is_some() { rank(&PhotoRef { insight: ins.clone(), ..p.clone() }) } else { 0.05 } * owner.weight();
        let topic = owner.topic(&common);
        cands.push(Cand { photo, ins, aspect, score, order, frames: 1, sharpest: true, owner, outranked: None, topic });
    }
    // the best of each moment's look-alikes: the owner's choice first, then open eyes, then the score
    let refs: Vec<PhotoRef> = cands.iter().map(|c| PhotoRef { insight: c.ins.clone(), ..book.photos[c.photo as usize].clone() }).collect();
    let mut gone = vec![false; cands.len()];
    for mut set in look_alikes(&refs, &(0..cands.len()).collect::<Vec<_>>()) {
        set.sort_by(|&a, &b| {
            let (x, y) = (&cands[a], &cands[b]);
            y.owner.preference().cmp(&x.owner.preference()).then(x.owner.closed().cmp(&y.owner.closed())).then(y.score.total_cmp(&x.score)).then(a.cmp(&b))
        });
        let best = set[0];
        let crisp = |k: usize| cands[k].ins.as_ref().map(|i| i.subject_crispness.unwrap_or(i.crispness)).unwrap_or(0.0);
        let sharpest = set.iter().all(|&m| crisp(m) <= crisp(best));
        cands[best].frames = set.len();
        cands[best].sharpest = sharpest;
        for &m in &set[1..] {
            gone[m] = true;
            let why = if cands[m].owner.preference() < cands[best].owner.preference() {
                Why::Preferred
            } else if cands[m].owner.closed() && !cands[best].owner.closed() {
                Why::EyesClosed
            } else {
                Why::Duplicate
            };
            left_out.push(LeftOut { photo: cands[m].photo, why, like: Some(cands[best].photo) });
        }
    }
    let (kept, set_aside): (Vec<_>, Vec<_>) = cands.into_iter().zip(gone).partition(|(_, g)| !g);
    let mut cands: Vec<Cand> = kept.into_iter().map(|(c, _)| c).collect();
    // look-alikes a book too short for the printer takes back before it takes blank pages,
    // the best first
    let mut set_aside: Vec<Cand> = set_aside.into_iter().map(|(c, _)| c).collect();
    set_aside.sort_by(|x, y| y.score.total_cmp(&x.score).then(x.order.cmp(&y.order)));
    set_aside.reverse();
    // within a burst, a frame the owner rated or picked is the one kept, however the
    // others measure: they wait behind it (`choose`)
    for k in 0..cands.len() {
        let Some(t) = cands[k].captured() else { continue };
        let mine = cands[k].owner.preference();
        let above = (0..cands.len())
            .filter(|&j| j != k && cands[j].captured().is_some_and(|u| burst(t, u)) && cands[j].owner.preference() > mine)
            .max_by(|&a, &b| cands[a].owner.preference().cmp(&cands[b].owner.preference()).then(cands[a].score.total_cmp(&cands[b].score)));
        cands[k].outranked = above;
    }

    // as many as asked, best first, a little against crowding one moment
    let rule = page_rule(&book);
    let mut want = target.unwrap_or(DEFAULT_PHOTOS).max(1);
    if rule.max > 0 {
        want = want.min(rule.max.saturating_sub(4) as usize);
    }
    let mut tries = 0;
    let made = loop {
        let made = lay_out(&book, &cands, want);
        let pages = 2 + 2 * made.spreads.len() as u32;
        let short = rule.min > 0 && pages < rule.min || !pages.is_multiple_of(rule.multiple.max(2));
        let more = made.chosen.len() < cands.len();
        if short && !more && !set_aside.is_empty() {
            for c in set_aside.split_off(set_aside.len().saturating_sub(2)) {
                left_out.retain(|l| l.photo != c.photo);
                cands.push(c);
            }
            want += 2;
            continue;
        }
        tries += 1;
        if !(short && more) || tries >= 8 {
            break made;
        }
        want += 2;
    };
    let mut book = made.apply(book, &cands);
    // the title and closing pages have no place when the cover is the first page
    // (a photo that ran on to the last page goes back with the spares, `book.pool`)
    let mut bumped = Vec::new();
    if books_layout::self_cover(&book) {
        book.first = crate::books::Page::blank();
        bumped = book.last.photos.iter().map(|s| s.photo).collect();
        book.last = crate::books::Page::blank();
    }
    let made = Made { chosen: made.chosen.iter().copied().filter(|&k| !bumped.contains(&cands[k].photo)).collect(), ..made };
    let share = fair_share(&cands, made.chosen.len());
    for (k, c) in cands.iter().enumerate() {
        if !made.chosen.contains(&k) {
            let repeats = c.topic.as_ref().is_some_and(|t| made.chosen.iter().filter(|&&q| cands[q].topic.as_ref() == Some(t)).count() >= share);
            let (why, like) = match &c.ins {
                None => (Why::NotAnalysed, None),
                Some(_) => match c.outranked.filter(|j| made.chosen.contains(j)) {
                    Some(j) => (Why::Preferred, Some(cands[j].photo)),
                    None if books_layout::prints_soft_everywhere(&book, &book.photos[c.photo as usize]) => (Why::Small, None),
                    None if c.owner.closed() => (Why::EyesClosed, None),
                    None if c.owner.rating == 1 => (Why::LowRating, None),
                    None if repeats => (Why::Repeat, None),
                    None => (Why::Spare, None),
                },
            };
            left_out.push(LeftOut { photo: c.photo, why, like });
        }
    }
    let spare: Vec<u32> = left_out.iter().filter(|l| matches!(l.why, Why::Spare | Why::NotAnalysed | Why::Repeat)).map(|l| l.photo).collect();
    book.pool = made.chosen.iter().map(|&k| cands[k].photo).chain(spare).collect();
    left_out.sort_by_key(|l| l.photo);
    let fixed = normalise(&mut book, None, &Scope::All);
    Draft { book, left_out, fixed }
}

/// photos of one subject (by keyword) a book of `n` holds before others go first: an
/// even share of the subjects among `cands`, at least two; none when there is one subject
/// or none, as there is nothing to vary
fn fair_share(cands: &[Cand], n: usize) -> usize {
    let topics: BTreeSet<&String> = cands.iter().filter_map(|c| c.topic.as_ref()).collect();
    if topics.len() < 2 {
        return usize::MAX;
    }
    n.div_ceil(topics.len()).max(2)
}

struct Made {
    chosen: Vec<usize>,
    cover: Option<(usize, [f32; 2])>,
    /// a closing photo for the back: from the end of the book, not on its pages
    back: Option<usize>,
    first: Page,
    spreads: Vec<Spread>,
    last: Page,
}

impl Made {
    fn apply(&self, mut book: Book, cands: &[Cand]) -> Book {
        book.cover.photo = self.cover.map(|(k, focus)| Slot { photo: cands[k].photo, focus, fit: None, frame: None });
        if let Some(k) = self.back {
            book.cover.back = "photo".into();
            book.cover.back_photo = Some(Slot { photo: cands[k].photo, focus: cands[k].centre(), fit: None, frame: None });
        }
        book.first = self.first.clone();
        book.spreads = self.spreads.clone();
        book.last = self.last.clone();
        book
    }
}

/// a second photo of a scene kept already counts for this share of its score, a
/// third for almost nothing: one or two of a run, never several
const SECOND_OF_SCENE: f32 = 0.35;
const CROWDED: f32 = 0.03;

fn same(cands: &[Cand], a: usize, b: usize) -> bool {
    matches!((&cands[a].ins, &cands[b].ins), (Some(x), Some(y)) if same_scene(x, y))
        || same_group(&cands[a].owner, &cands[b].owner, cands[a].captured(), cands[b].captured())
}

/// a photo whose subject (by keyword) has its share in the book already loses this
/// much for each one past it, down to `VARIETY_FLOOR`: other subjects go first, and
/// the book still fills from this one when nothing else is left
const VARIETY: f32 = 0.75;
const VARIETY_FLOOR: f32 = 0.3;

fn is_quiet(c: &Cand) -> bool {
    c.ins.as_ref().is_some_and(quiet)
}

/// Which of `cands` to keep: the best `want`, in capture order. A photo loses a
/// little for each one kept from its moment, much for a second of its scene and
/// nearly all for a third, or for a second within `REVISIT` or a burst (`BURST`), and
/// a photo with no subject nearly all once the book has one such quiet page for each
/// of its sections. `small`: the photos that print soft everywhere in the book; they
/// go in only when nothing better is left. With only such photos left, it may stop
/// short of `want` (`SHORTER`).
fn choose(cands: &[Cand], want: usize, small: &[bool]) -> Vec<usize> {
    let share = fair_share(cands, want);
    let quiet_cap = {
        let mut all: Vec<usize> = (0..cands.len()).collect();
        in_time_order(cands, &mut all);
        sections(cands, &all).len().max(1)
    };
    let mut left: Vec<usize> = (0..cands.len()).collect();
    let mut kept: Vec<usize> = Vec::new();
    while kept.len() < want && !left.is_empty() {
        let quiet_kept = kept.iter().filter(|&&q| is_quiet(&cands[q])).count();
        let crowd = |k: usize| {
            let near = kept
                .iter()
                .filter(|&&q| matches!((cands[k].captured(), cands[q].captured()), (Some(a), Some(b)) if (a - b).abs() <= MOMENT))
                .count();
            let scene = kept.iter().filter(|&&q| same(cands, k, q)).count();
            let mut s = cands[k].score * 0.7f32.powi(near as i32);
            s *= match scene {
                0 => 1.0,
                1 => SECOND_OF_SCENE,
                _ => CROWDED,
            };
            if is_quiet(&cands[k]) && quiet_kept >= quiet_cap {
                s *= CROWDED;
            }
            if small.get(k).copied().unwrap_or(false) {
                s *= CROWDED;
            }
            // the frame the owner preferred in this burst goes first; this one only after everything else
            if cands[k].outranked.is_some() {
                s *= CROWDED;
            }
            // a mix of wide, medium and close: one kind past its share gives way, and
            // close-ups and details, easily crowded out by stronger wide frames, are lifted
            // until the book has a few
            let kind = cands[k].shot();
            let of_kind = kept.iter().filter(|&&q| cands[q].shot() == kind).count();
            if kept.len() >= 4 && of_kind as f32 >= want as f32 * SHOT_SHARE {
                s *= VARIETY;
            }
            if kind == Shot::Close && (kept.iter().filter(|&&q| cands[q].shot() == Shot::Close).count() as f32) < want as f32 * CLOSE_WANTED {
                s *= 1.0 / VARIETY;
            }
            if let Some(t) = &cands[k].topic {
                let of = kept.iter().filter(|&&q| cands[q].topic.as_ref() == Some(t)).count();
                if of >= share {
                    s *= VARIETY.powi((of + 1 - share) as i32).max(VARIETY_FLOOR);
                }
            }
            let soon = |q: usize, within: i64| matches!((cands[k].captured(), cands[q].captured()), (Some(a), Some(b)) if (a - b).abs() <= within);
            if kept.iter().any(|&q| soon(q, BURST) || soon(q, REVISIT) && same(cands, k, q)) {
                s *= CROWDED;
            }
            s
        };
        let (pos, &best) = left.iter().enumerate().max_by(|a, b| crowd(*a.1).total_cmp(&crowd(*b.1)).then(b.1.cmp(a.1))).expect("some left");
        // what is left is all repeats, quiet frames past their share or photos too small
        // to print: a shorter book, down to `SHORTER` of the length asked, beats padding
        if kept.len() as f32 >= want as f32 * SHORTER && crowd(best) < cands[best].score * 0.1 {
            break;
        }
        kept.push(left.remove(pos));
    }
    in_time_order(cands, &mut kept);
    kept
}

/// Capture order; a photo with no time keeps its place in the input.
fn in_time_order(cands: &[Cand], ks: &mut [usize]) {
    if ks.iter().all(|&k| cands[k].captured().is_some()) {
        ks.sort_by_key(|&k| (cands[k].captured(), cands[k].order));
    } else {
        ks.sort_by_key(|&k| cands[k].order);
    }
}

/// Moves photos within a run so no two of one scene follow each other (and so face
/// each other or sit on one page), keeping capture order where it can; then, looking a
/// few photos ahead only, so neighbours do not jump from light to dark and no three of
/// one kind of shot (wide, medium, close) run together.
fn separate(cands: &[Cand], run: &mut [usize]) {
    for i in 1..run.len() {
        if same(cands, run[i - 1], run[i]) {
            if let Some(j) = (i + 1..run.len()).find(|&j| !same(cands, run[i - 1], run[j])) {
                run[i..=j].rotate_right(1);
            }
        }
    }
    let jump = |a: usize, b: usize| match (cands[a].brightness(), cands[b].brightness()) {
        (Some(x), Some(y)) => (x - y).abs(),
        _ => 0.0,
    };
    for i in 1..run.len() {
        let prev = run[i - 1];
        let three = |k: usize| i >= 2 && cands[run[i - 2]].shot() == cands[prev].shot() && cands[prev].shot() == cands[k].shot();
        let bad = |k: usize| jump(prev, k) > TONE_JUMP || three(k);
        if !bad(run[i]) {
            continue;
        }
        let reach = (i + REORDER_REACH).min(run.len() - 1);
        if let Some(j) = (i + 1..=reach).filter(|&j| !bad(run[j]) && !same(cands, prev, run[j])).min_by(|&a, &b| jump(prev, run[a]).total_cmp(&jump(prev, run[b])).then(a.cmp(&b))) {
            run[i..=j].rotate_right(1);
        }
    }
}

/// a day's morning, afternoon and evening are sections of their own once each holds this many
const PART_MIN: usize = 6;

/// Splits capture-ordered photos where the day changes or the clock jumps, and a long
/// day where the light changes: morning, afternoon, evening (`PART_MIN`).
fn sections(cands: &[Cand], chosen: &[usize]) -> Vec<Vec<usize>> {
    let part = |k: usize| cands[k].captured().and_then(when).map(|t| part_of_day(&t));
    let mut out: Vec<Vec<usize>> = Vec::new();
    for (i, &k) in chosen.iter().enumerate() {
        let new_part = |s: &Vec<usize>| {
            let (Some(a), Some(b)) = (s.last().and_then(|&p| part(p)), part(k)) else { return false };
            let ahead = chosen[i..].iter().take_while(|&&q| part(q) == Some(b)).count();
            let behind = s.iter().rev().take_while(|&&q| part(q) == Some(a)).count();
            a != b && ahead >= PART_MIN && behind >= PART_MIN
        };
        let starts = match (out.last().and_then(|s| s.last()).and_then(|&p| cands[p].captured()), cands[k].captured()) {
            (Some(a), Some(b)) => b - a >= SECTION_GAP || when(a).map(|t| t.date()) != when(b).map(|t| t.date()) || out.last().is_some_and(new_part),
            _ => out.is_empty(),
        };
        if starts || out.is_empty() {
            out.push(vec![k]);
        } else {
            out.last_mut().expect("a section").push(k);
        }
    }
    // a short run joins the section before it (or after, when it is first)
    let mut merged: Vec<Vec<usize>> = Vec::new();
    for s in out {
        match merged.last_mut() {
            Some(prev) if s.len() < SECTION_MIN || prev.len() < SECTION_MIN => prev.extend(s),
            _ => merged.push(s),
        }
    }
    merged
}

fn lay_out(book: &Book, cands: &[Cand], want: usize) -> Made {
    let size = size_of(book);
    let (w, h, b) = (size.width_mm, size.height_mm, size.bleed_mm);
    let (bx, by) = (2.0 * w + 2.0 * b, h + 2.0 * b);
    let small: Vec<bool> = cands.iter().map(|c| books_layout::prints_soft_everywhere(book, &book.photos[c.photo as usize])).collect();
    let chosen = choose(cands, want, &small);
    let photo_ref = |k: usize| &book.photos[cands[k].photo as usize];

    // the cover: the strongest photo whose subject stays above the title
    let cover = chosen
        .iter()
        .filter_map(|&k| {
            let s = cands[k].subject()?;
            let focus = [s[0] + s[2] / 2.0, (s[1] + s[3] / 2.0).min(0.45)];
            let (crop, _) = cover_crop(cands[k].aspect, w + 2.0 * b, h + 2.0 * b, focus);
            let whole = s[0] >= crop.x && s[0] + s[2] <= crop.x + crop.w;
            let above = (s[1] + s[3] - crop.y) / crop.h <= 0.66;
            (whole && above).then_some((k, focus))
        })
        .max_by(|a, b| cands[a.0].score.total_cmp(&cands[b.0].score))
        .or_else(|| chosen.iter().copied().max_by(|&a, &b| cands[a].score.total_cmp(&cands[b].score)).map(|k| (k, cands[k].centre())));

    // the strongest, by rank among the kept
    let mut ranked: Vec<usize> = chosen.clone();
    ranked.sort_by(|&a, &b| cands[b].score.total_cmp(&cands[a].score));
    let rank: BTreeMap<usize, usize> = ranked.iter().enumerate().map(|(r, &k)| (k, r)).collect();
    let strong = |k: usize| rank[&k] * 2 < chosen.len().max(1);
    let top = |k: usize| rank[&k] * 10 < chosen.len().max(1) * 3;

    // across spreads: strong wide photos whose subject can sit clear of the fold
    let mut across: BTreeMap<usize, [f32; 2]> = BTreeMap::new();
    if book.binding != Binding::Zine {
        let wide = if book.binding == Binding::Layflat { 1.3 } else { 1.45 };
        let most = (chosen.len() / ACROSS_EVERY).max(1);
        for &k in &ranked {
            if across.len() >= most {
                break;
            }
            let c = &cands[k];
            let Some(s) = c.subject() else { continue };
            if c.aspect < wide || !top(k) || keep(c.aspect, bx / by) < KEEP_MIN {
                continue;
            }
            let Some(focus) = across_focus(c.aspect, s, bx, by) else { continue };
            let (crop, _) = cover_crop(c.aspect, bx, by, focus);
            if ppi(photo_ref(k), crop.w, bx) < 200.0 {
                continue;
            }
            across.insert(k, focus);
        }
    }

    let mut secs = sections(cands, &chosen);
    for sec in &mut secs {
        separate(cands, sec);
    }
    // in a book whose cover is its first page, every page is a panel for a photo
    let openers = secs.len() > 1 && !books_layout::self_cover(book);
    let page_ba = (w + 2.0 * b) / (h + 2.0 * b);
    let with_insight = |k: usize| PhotoRef { insight: cands[k].ins.clone(), ..photo_ref(k).clone() };
    // sharp enough for a page of its own with a border, and to fill it
    let border_ppi = |k: usize| ppi(photo_ref(k), 1.0, w - 2.0 * BORDER_MM);
    let full_ok = |k: usize| {
        let c = &cands[k];
        let (crop, _) = cover_crop(c.aspect, w + 2.0 * b, h + 2.0 * b, c.centre());
        books_layout::full_fits(&with_insight(k), c.centre(), w, h, b, books_layout::insets_any(book.binding)) && ppi(photo_ref(k), crop.w, w + 2.0 * b) >= 250.0
    };
    let mut units: Vec<Unit> = Vec::new();
    // the layouts of the pages so far in this run, for pacing
    let mut run: Vec<Layout> = Vec::new();
    for sec in &secs {
        if openers {
            if let Some(t) = cands[sec[0]].captured() {
                units.push(Unit::Opener { text: section_label(t), count: sec.len() });
                run.clear();
            }
        }
        let mut since_caption = if sec.len() < 4 { usize::MAX / 2 } else { CAPTION_EVERY - 1 };
        let mut i = 0;
        while i < sec.len() {
            let k = sec[i];
            if let Some(&focus) = across.get(&k) {
                units.push(Unit::Across { c: k, focus });
                // a spread of its own, which may wait for the next left page: no
                // run of pages goes on across it
                run.clear();
                i += 1;
                continue;
            }
            let bleeding = run.iter().rev().take_while(|l| **l == Layout::Full).count();
            let bordered = run.iter().rev().take_while(|l| **l == Layout::Border).count();
            let small = |q: usize| border_ppi(q) < 200.0;
            // two photos share a page: quieter ones of one stretch of the walk (never
            // two of one scene), or ones too small to fill a page alone
            if let Some(&n) = sec.get(i + 1) {
                // photos with no capture time are close to their neighbours in the input
                let close = match (cands[k].captured(), cands[n].captured()) {
                    (Some(a), Some(b)) => (b - a).abs() <= TWO_WINDOW,
                    _ => true,
                };
                let quieter = !strong(k) && !strong(n) || small(k) || small(n);
                // two pages of two running only for photos too small to be alone
                let twice = run.last() == Some(&Layout::Two) && !(small(k) && small(n));
                let held = twice || across.contains_key(&n) || same(cands, k, n) || (full_ok(k) && bordered >= 2);
                if quieter && close && !held {
                    let note = if small(k) || small(n) {
                        "two photos too small to fill a page alone share one"
                    } else {
                        "two quieter frames from the same stretch of the walk share the page"
                    };
                    units.push(Unit::Two { a: k, b: n, note: note.to_string() });
                    run.push(Layout::Two);
                    i += 2;
                    continue;
                }
            }
            let c = &cands[k];
            let fits = full_ok(k);
            // full bleed for the strong, and for a change after two bordered pages;
            // never more than two full pages running
            let full = fits && bleeding < BLEED_RUN && (strong(k) || bordered >= 2);
            let (layout, note) = if full {
                let crop = keep(c.aspect, page_ba) < KEEP_MIN;
                (Layout::Full, if crop { "full bleed, cropped to the page with the whole subject in view" } else { "full bleed: sharp enough to fill the page" })
            } else if fits && bleeding >= BLEED_RUN {
                (Layout::Border, "a white border gives a quieter page after full-bleed ones")
            } else if keep(c.aspect, page_ba) < KEEP_MIN {
                (Layout::Border, "a white border keeps the whole frame; its shape would lose too much on a full page")
            } else {
                (Layout::Border, "a white border keeps the whole frame")
            };
            let mut caption = String::new();
            if layout == Layout::Border {
                since_caption += 1;
                if since_caption >= CAPTION_EVERY {
                    if let Some(t) = c.captured() {
                        caption = time_caption(t, sec.iter().find_map(|&q| cands[q].captured()));
                        since_caption = 0;
                    }
                }
            }
            units.push(Unit::One { c: k, layout, caption, note: note.to_string() });
            run.push(layout);
            i += 1;
        }
    }

    // pages into spreads: page 1 alone on the right, then pairs, the last page alone on the left
    let slot = |k: usize, focus: [f32; 2]| Slot { photo: cands[k].photo, focus, fit: None, frame: None };
    let mut spreads: Vec<Spread> = Vec::new();
    let mut left: Option<(Page, String)> = None;
    let mut waiting: Vec<(Slot, String)> = Vec::new();
    let push_page = |page: Page, note: String, spreads: &mut Vec<Spread>, left: &mut Option<(Page, String)>, waiting: &mut Vec<(Slot, String)>| {
        match left.take() {
            None => *left = Some((page, note)),
            Some((l, ln)) => {
                let reason = format!("Left: {}. Right: {}.", ln, note);
                spreads.push(Spread { id: crate::books::new_id("s"), reason: clip(&reason), across: None, pages: Some([l, page]) });
                for (s, r) in waiting.drain(..) {
                    spreads.push(Spread { id: crate::books::new_id("s"), reason: clip(&r), across: Some(s), pages: None });
                }
            }
        }
    };
    for u in &units {
        match u {
            Unit::Across { c, focus } => {
                let side = cands[*c].subject().map(|s| subject_side(cands[*c].aspect, s, bx, by, *focus)).unwrap_or(1);
                let what = if cands[*c].face() { "the face" } else { "the subject" };
                let reason = format!("{}; {what} sits on the {} page, clear of the fold.", photo_note(&cands[*c]), if side == 0 { "left" } else { "right" });
                let s = slot(*c, *focus);
                if left.is_some() {
                    // an across spread starts on a left page: it waits for the next page
                    waiting.push((s, reason));
                } else {
                    spreads.push(Spread { id: crate::books::new_id("s"), reason: clip(&reason), across: Some(s), pages: None });
                }
            }
            Unit::Opener { text, count } => {
                let page = Page { layout: Layout::Text, photos: Vec::new(), text: text.clone() };
                let note = format!("opens {} with the {} made then", text, plural(*count, "photo", "photos"));
                push_page(page, note, &mut spreads, &mut left, &mut waiting);
            }
            Unit::Two { a, b, note } => {
                let page = Page { layout: Layout::Two, photos: vec![slot(*a, cands[*a].centre()), slot(*b, cands[*b].centre())], text: String::new() };
                push_page(page, note.clone(), &mut spreads, &mut left, &mut waiting);
            }
            Unit::One { c, layout, caption, note } => {
                let page = Page { layout: *layout, photos: vec![slot(*c, cands[*c].centre())], text: caption.clone() };
                let note = format!("{}; {}", photo_note(&cands[*c]), note);
                push_page(page, note, &mut spreads, &mut left, &mut waiting);
            }
        }
    }
    let n = chosen.len();
    let range = {
        let times: Vec<i64> = chosen.iter().filter_map(|&k| cands[k].captured()).collect();
        match (times.iter().min(), times.iter().max()) {
            (Some(&a), Some(&z)) => date_range(a, z),
            _ => String::new(),
        }
    };
    let last = match left.take() {
        Some((page, _)) => page,
        None => {
            let mut text = String::new();
            if !range.is_empty() {
                text.push_str(&format!("Photographs made {}.\n", made_when(&range)));
            }
            text.push_str(&format!("{}, chosen and laid out with Immage.", plural(n, "photograph", "photographs")));
            Page { layout: Layout::Text, photos: Vec::new(), text }
        }
    };
    for (s, r) in waiting.drain(..) {
        spreads.push(Spread { id: crate::books::new_id("s"), reason: clip(&r), across: Some(s), pages: None });
    }
    let mut line = vec![plural(n, "photograph", "photographs")];
    if !range.is_empty() {
        line.insert(0, range.clone());
    }
    let first = Page { layout: Layout::Text, photos: Vec::new(), text: format!("{}\n\n{}", book.title, line.join(" · ")) };
    let back = back_photo(book, cands, &chosen, &secs);
    Made { chosen, cover, first, spreads, last, back }
}

/// The back cover's photo: one that closes the story, as a last look back does. From the
/// time of the book's last section, a photo not on any page and not a near repeat of
/// one on its last pages (its scene within `MOMENT`; a last section is often one place,
/// so its scene alone rules out nothing), a wide view before a closer one, then the
/// strongest; none when nothing fits, and the back stays plain.
fn back_photo(book: &Book, cands: &[Cand], chosen: &[usize], secs: &[Vec<usize>]) -> Option<usize> {
    let last = secs.last()?;
    let from = last.iter().filter_map(|&k| cands[k].captured()).min()?;
    let tail: Vec<usize> = last.iter().rev().take(4).copied().collect();
    (0..cands.len())
        .filter(|k| !chosen.contains(k))
        .filter(|&k| cands[k].captured().is_some_and(|t| t >= from) && cands[k].ins.is_some() && cands[k].outranked.is_none())
        .filter(|&k| {
            !tail.iter().any(|&q| same(cands, k, q) && matches!((cands[k].captured(), cands[q].captured()), (Some(a), Some(b)) if (a - b).abs() <= MOMENT))
        })
        .filter(|&k| !books_layout::prints_soft_everywhere(book, &book.photos[cands[k].photo as usize]))
        .max_by(|&a, &b| (cands[a].shot() == Shot::Wide).cmp(&(cands[b].shot() == Shot::Wide)).then(cands[a].score.total_cmp(&cands[b].score)).then(b.cmp(&a)))
}

/// "on Saturday, 14 March 2026" for one day, the range as it is for more
fn made_when(s: &str) -> String {
    if s.contains(',') { format!("on {s}") } else { s.to_string() }
}

fn clip(s: &str) -> String {
    s.chars().take(400).collect()
}

// ---------------------------------------------------------------- fixes

/// Something Immage changed by itself after a draft or an edit, said as a
/// check is: a code with its values and the English (the same as en.json's
/// `books.fixed.<code>`).
#[derive(Serialize, Type, Clone, Debug, PartialEq)]
#[serde(rename = "BookFix")]
pub struct Fix {
    pub code: String,
    pub page: Option<u32>,
    pub values: BTreeMap<String, String>,
    pub text: String,
}

pub const FIX_WORDS: &[(&str, &str)] = &[
    ("pages_added", "Added {n} blank pages at the end: this {binding} needs them."),
    ("border_soft", "The photo on page {page} would print soft across the whole page, so it has a white border now."),
    ("fold_moved", "Moved the photo on pages {page}–{next} so its subject sits clear of the fold."),
    ("fold_split", "The subject of the photo on pages {page}–{next} cannot be kept off the fold, so it has a page of its own now."),
    ("lift", "Most photos in this book are dark, so Lift for print is on."),
];

fn fix(code: &str, page: Option<u32>, values: &[(&str, String)]) -> Fix {
    let mut text = FIX_WORDS.iter().find(|(c, _)| *c == code).map(|(_, w)| w.to_string()).unwrap_or_default();
    let mut map = BTreeMap::new();
    for (k, v) in values {
        text = text.replace(&format!("{{{k}}}"), v);
        map.insert(k.to_string(), v.clone());
    }
    Fix { code: code.into(), page, values: map, text }
}

/// What `normalise` may change: the whole book (a draft), or only what an
/// edit just made, so a choice the owner made earlier is never undone.
pub enum Scope {
    All,
    /// spreads whose across photo is new; pages (by spread id and side, or
    /// "first"/"last") whose layout or photos are new (all of them after a change
    /// of size or binding); spreads whose photo the owner placed themselves in
    /// this edit are left as placed
    Changed { spreads: BTreeSet<String>, pages: BTreeSet<(String, u8)>, placed: BTreeSet<String> },
}

impl Scope {
    /// What changed between `before` and `after`, `ops` being the edit.
    pub fn between(before: &Book, after: &Book, ops: &[books_layout::Op]) -> Scope {
        use books_layout::{Op, PageRef};
        let old: BTreeMap<&str, &Spread> = before.spreads.iter().map(|s| (s.id.as_str(), s)).collect();
        let mut spreads = BTreeSet::new();
        let mut pages = BTreeSet::new();
        let size = before.size != after.size || before.binding != after.binding || before.custom_size != after.custom_size;
        for s in &after.spreads {
            let was = old.get(s.id.as_str());
            if s.across.as_ref().map(|a| a.photo) != was.and_then(|w| w.across.as_ref().map(|a| a.photo)) || (size && s.across.is_some()) {
                spreads.insert(s.id.clone());
            }
            if let Some(two) = &s.pages {
                for (side, p) in two.iter().enumerate() {
                    let before_page = was.and_then(|w| w.pages.as_ref()).map(|t| &t[side]);
                    if size || before_page.is_none_or(|q| q.layout != p.layout || photos_of(q) != photos_of(p)) {
                        pages.insert((s.id.clone(), side as u8));
                    }
                }
            }
        }
        for (name, a, b) in [("first", &before.first, &after.first), ("last", &before.last, &after.last)] {
            if size || a.layout != b.layout || photos_of(a) != photos_of(b) {
                pages.insert((name.to_string(), 0));
            }
        }
        let placed = ops
            .iter()
            .filter_map(|op| match op {
                Op::SetFocus { page: PageRef::Side { spread, .. }, .. } => Some(spread.clone()),
                _ => None,
            })
            .collect();
        Scope::Changed { spreads, pages, placed }
    }

    fn spread(&self, id: &str) -> bool {
        match self {
            Scope::All => true,
            Scope::Changed { spreads, placed, .. } => spreads.contains(id) && !placed.contains(id),
        }
    }
    fn page(&self, id: &str, side: u8) -> bool {
        match self {
            Scope::All => true,
            Scope::Changed { pages, .. } => pages.contains(&(id.to_string(), side)),
        }
    }
    fn draft(&self) -> bool {
        matches!(self, Scope::All)
    }
}

fn photos_of(p: &Page) -> Vec<u32> {
    p.photos.iter().map(|s| s.photo).collect()
}

/// a book whose photos are mostly this dark (mean L*/100) gets Lift for print
const DARK_BOOK: f32 = 0.35;
const LIFT: f32 = 0.3;

fn is_dark(book: &Book) -> bool {
    let used: BTreeSet<u32> = used(book);
    let lights: Vec<f32> = used.iter().filter_map(|&p| book.photos.get(p as usize)?.insight.as_ref().map(|i| i.brightness)).collect();
    lights.len() >= 3 && lights.iter().filter(|&&l| l < DARK_BOOK).count() * 2 > lights.len()
}

fn used(book: &Book) -> BTreeSet<u32> {
    let mut out = BTreeSet::new();
    for p in [&book.first, &book.last] {
        out.extend(p.photos.iter().map(|s| s.photo));
    }
    for s in &book.spreads {
        out.extend(s.across.iter().map(|a| a.photo));
        out.extend(s.pages.iter().flatten().flat_map(|p| p.photos.iter().map(|s| s.photo)));
    }
    out
}

/// Fixes what can be fixed without asking, within `scope`, and says what it
/// did. `before` is the book before the edit (None for a draft): a dark book
/// gets Lift for print only when it has just become dark, so an owner who
/// turned it off keeps it off.
pub fn normalise(book: &mut Book, before: Option<&Book>, scope: &Scope) -> Vec<Fix> {
    let mut out = Vec::new();
    let size = size_of(book);
    let (w, h, b) = (size.width_mm, size.height_mm, size.bleed_mm);
    let (bx, by) = (2.0 * w + 2.0 * b, h + 2.0 * b);

    // a subject on the fold moves off it, or the photo gets a page of its own
    let mut k = 0;
    while k < book.spreads.len() {
        let left_page = 2 + 2 * k as u32;
        let sp = &book.spreads[k];
        let Some(slot) = sp.across.clone() else {
            k += 1;
            continue;
        };
        if !scope.spread(&sp.id) {
            k += 1;
            continue;
        }
        let Some(p) = book.photos.get(slot.photo as usize) else {
            k += 1;
            continue;
        };
        let aspect = p.aspect();
        let Some(subject) = p.insight.as_ref().and_then(|i| i.subject_for(aspect)) else {
            k += 1;
            continue;
        };
        let (crop, _) = cover_crop(aspect, bx, by, slot.focus);
        if clear_of_fold(subject, &crop) {
            k += 1;
            continue;
        }
        let vals = [("page", left_page.to_string()), ("next", (left_page + 1).to_string())];
        match across_focus(aspect, subject, bx, by) {
            Some(focus) => {
                book.spreads[k].across = Some(Slot { photo: slot.photo, focus, fit: None, frame: None });
                out.push(fix("fold_moved", Some(left_page), &vals));
            }
            None => {
                let page = Page { layout: Layout::Border, photos: vec![Slot { photo: slot.photo, focus: [0.5, 0.5], fit: None, frame: None }], text: String::new() };
                let sp = &mut book.spreads[k];
                sp.across = None;
                sp.pages = Some([Page::blank(), page]);
                out.push(fix("fold_split", Some(left_page), &vals));
            }
        }
        k += 1;
    }

    // a full page that would print soft gets a white border
    let soft_full = |book: &Book, page: &Page, number: u32| -> bool {
        if page.layout != Layout::Full || books_layout::effective(book, page, number, w, h, b) != Layout::Full {
            return false;
        }
        let Some(s) = page.photos.first() else { return false };
        let Some(p) = book.photos.get(s.photo as usize) else { return false };
        let (crop, _) = cover_crop(p.aspect(), w + 2.0 * b, h + 2.0 * b, s.focus);
        p.w > 0 && ppi(p, crop.w, w + 2.0 * b) < 200.0
    };
    let count = book.page_count();
    for (name, number) in [("first", 1u32), ("last", count)] {
        let page = if name == "first" { &book.first } else { &book.last };
        if scope.page(name, 0) && soft_full(book, page, number) {
            if name == "first" { book.first.layout = Layout::Border } else { book.last.layout = Layout::Border }
            out.push(fix("border_soft", Some(number), &[("page", number.to_string())]));
        }
    }
    for k in 0..book.spreads.len() {
        for side in 0..2u8 {
            let id = book.spreads[k].id.clone();
            let Some(page) = book.spreads[k].pages.as_ref().map(|t| t[side as usize].clone()) else { continue };
            let number = 2 + 2 * k as u32 + side as u32;
            if scope.page(&id, side) && soft_full(book, &page, number) {
                if let Some(t) = book.spreads[k].pages.as_mut() {
                    t[side as usize].layout = Layout::Border;
                }
                out.push(fix("border_soft", Some(number), &[("page", number.to_string())]));
            }
        }
    }

    // pages to the printer's rule: blank spreads before the last page
    let rule = page_rule(book);
    let mut added = 0;
    let fits = |book: &Book| {
        let pages = book.page_count();
        (rule.min == 0 || pages >= rule.min) && pages.is_multiple_of(rule.multiple.max(2))
    };
    while !fits(book) && (rule.max == 0 || book.page_count() + 2 <= rule.max) && added < 64 {
        book.spreads.push(Spread { id: crate::books::new_id("s"), reason: String::new(), across: None, pages: Some([Page::blank(), Page::blank()]) });
        added += 2;
    }
    if added > 0 {
        let mut f = fix("pages_added", None, &[("n", added.to_string()), ("binding", binding_word(book.binding).into())]);
        f.values.insert("binding".into(), book.binding.name().into());
        out.push(f);
    }

    // a dark book gets Lift for print, once
    if book.lift == 0.0 && is_dark(book) && (scope.draft() || before.is_some_and(|b| !is_dark(b))) {
        book.lift = LIFT;
        out.push(fix("lift", None, &[]));
    }
    out
}

fn binding_word(b: Binding) -> &'static str {
    match b {
        Binding::Hardcover => "hardcover",
        Binding::Layflat => "layflat hardcover",
        Binding::Softcover => "softcover",
        Binding::Zine => "stapled zine",
    }
}

// ---------------------------------------------------------------- eligible photos

/// Why each of `photos` (not in the book) is out: `judge`'s verdict, a
/// near-duplicate of a photo on a page (`like`, its page number), or spare.
/// `on_pages` are the book's photos with the first page each is on.
pub fn why_out(book: &Book, photos: &[(PhotoRef, Option<Insight>)], on_pages: &[(PhotoRef, u32)]) -> Vec<(Why, Option<u32>)> {
    let fp = |i: &Option<Insight>| i.as_ref().and_then(|i| Fingerprint::from_text(&i.look));
    let mut out = Vec::with_capacity(photos.len());
    // the look-alike sets of the book's photos and these together
    // fingerprint, capture time, quality (the book's own photos win a set), page
    type Row = (Option<Fingerprint>, Option<i64>, f64, Option<u32>);
    let all: Vec<Row> = on_pages
        .iter()
        .map(|(p, page)| (fp(&p.insight), p.insight.as_ref().and_then(|i| i.captured), 1.0, Some(*page)))
        .chain(photos.iter().map(|(_, i)| (fp(i), i.as_ref().and_then(|i| i.captured), 0.0, None)))
        .collect();
    let names: Vec<String> = (0..all.len()).map(|k| k.to_string()).collect();
    let measured: Vec<usize> = (0..all.len()).filter(|&k| all[k].0.is_some()).collect();
    let items: Vec<crate::cull_group::Item> = measured
        .iter()
        .map(|&k| crate::cull_group::Item { quality: all[k].2, hash: &all[k].0.as_ref().expect("measured").0, layout: &[], captured: all[k].1, embedding: None, histogram: None, path: &names[k] })
        .collect();
    let mut like: BTreeMap<usize, u32> = BTreeMap::new();
    for g in crate::cull_group::group(&items, crate::cull_group::Tier::Hash, crate::cull_group::DEFAULT_STEP) {
        let members: Vec<usize> = g.members.iter().map(|&m| measured[m]).collect();
        if let Some(page) = members.iter().filter_map(|&m| all[m].3).min() {
            for &m in &members {
                like.insert(m, page);
            }
        }
    }
    for (k, (p, ins)) in photos.iter().enumerate() {
        let at = on_pages.len() + k;
        out.push(match ins {
            None => (Why::NotAnalysed, None),
            Some(i) => match judge(i) {
                Some(w) => (w, None),
                None => match like.get(&at) {
                    Some(&page) => (Why::Duplicate, Some(page)),
                    None if books_layout::prints_soft_everywhere(book, p) => (Why::Small, None),
                    None => (Why::Spare, None),
                },
            },
        });
    }
    out
}

/// `why_out`'s reason for a photo, in the light of what the owner told Immage of it:
/// a rejected photo is out for that, and a good one left over for its closed eyes or
/// its one star.
pub fn owner_why(why: Why, o: &Owner) -> Why {
    match why {
        _ if o.rejected => Why::Rejected,
        Why::Spare if o.closed() => Why::EyesClosed,
        Why::Spare if o.rating == 1 => Why::LowRating,
        w => w,
    }
}

/// The page each photo of the book is first on (the cover is 0).
pub fn first_pages(book: &Book) -> BTreeMap<u32, u32> {
    let mut out = BTreeMap::new();
    let mut put = |p: u32, n: u32| {
        out.entry(p).or_insert(n);
    };
    for s in &book.first.photos {
        put(s.photo, 1);
    }
    for (k, sp) in book.spreads.iter().enumerate() {
        let left = 2 + 2 * k as u32;
        if let Some(a) = &sp.across {
            put(a.photo, left);
        }
        for (side, p) in sp.pages.iter().flatten().enumerate() {
            for s in &p.photos {
                put(s.photo, left + side as u32);
            }
        }
    }
    let last = book.page_count();
    for s in &book.last.photos {
        put(s.photo, last);
    }
    if let Some(s) = &book.cover.photo {
        put(s.photo, 0);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::books::tests::photo;

    fn good(t: i64, look: u8) -> Insight {
        let mut fp = [0u8; crate::cull_measure::FINGERPRINT_BYTES];
        // photos of other moments differ in most bits; `look` picks the pattern
        for (i, b) in fp.iter_mut().enumerate() {
            *b = (look as usize * 37 + i * 101) as u8 ^ if look.is_multiple_of(2) { 0x55 } else { 0xaa };
        }
        Insight {
            v: crate::books_insight::VERSION,
            merit: 0.6,
            crispness: 400.0,
            peak: 900.0,
            tone: 0.95,
            brightness: 0.5,
            dark: 0.02,
            light: 0.01,
            looked: true,
            subject: Some([0.55, 0.3, 0.12, 0.2]),
            subject_share: Some(0.05),
            subject_crispness: Some(500.0),
            visibility: Some(0.8),
            subject_light: Some(0.5),
            captured: Some(t),
            look: Fingerprint(fp).to_text(),
            aspect: 1.5,
            ..Insight::default()
        }
    }

    fn with(mut p: PhotoRef, i: Insight) -> PhotoRef {
        p.insight = Some(i);
        p
    }

    /// 2026-03-14 07:00 wall clock
    const SAT: i64 = 1_773_471_600;

    #[test]
    fn rejects_what_should_not_be_printed() {
        let ok = good(SAT, 1);
        assert_eq!(judge(&ok), None);
        let dark_bird = Insight { visibility: Some(0.2), subject_light: Some(0.05), ..ok.clone() };
        assert_eq!(judge(&dark_bird), Some(Why::Hidden));
        let blurry = Insight { crispness: 10.0, peak: 30.0, subject: None, subject_crispness: None, subject_share: Some(0.0), ..ok.clone() };
        assert_eq!(judge(&blurry), Some(Why::NoSubject));
        let soft_bird = Insight { crispness: 10.0, peak: 30.0, subject_crispness: Some(12.0), ..ok.clone() };
        assert_eq!(judge(&soft_bird), Some(Why::Blurry));
        let night = Insight { brightness: 0.08, dark: 0.8, ..ok.clone() };
        assert_eq!(judge(&night), Some(Why::TooDark));
        let blown = Insight { light: 0.6, ..ok };
        assert_eq!(judge(&blown), Some(Why::TooBright));
    }

    #[test]
    fn across_subject_is_kept_off_the_fold() {
        // a jay's face right in the middle of a 3:2 frame, on an 8x10 book's spread (aspect 1.6)
        let (bx, by) = (2.0 * 203.2 + 6.35, 254.0 + 6.35);
        let face = [0.46, 0.3, 0.08, 0.2];
        let (crop, _) = cover_crop(1.5, bx, by, [0.5, 0.5]);
        assert!(!clear_of_fold(face, &crop), "centred, it sits on the fold");
        // a 3:2 frame on a 1.6 spread has no room to move: no across
        assert!(across_focus(1.5, face, bx, by).is_none());
        // a wider frame can slide the face onto a page
        let focus = across_focus(2.4, face, bx, by).expect("room to move");
        let (crop, _) = cover_crop(2.4, bx, by, focus);
        assert!(clear_of_fold(face, &crop));
        // a subject already off-centre stays put
        assert!(across_focus(1.5, [0.7, 0.3, 0.1, 0.2], bx, by).is_some());
    }

    #[test]
    fn words_from_dates() {
        assert_eq!(section_label(SAT), "Saturday, 14 March · morning");
        assert_eq!(date_range(SAT, SAT + 3600), "Saturday, 14 March 2026");
        assert_eq!(date_range(SAT, SAT + 2 * 86_400), "14–16 March 2026");
        assert_eq!(date_range(SAT - 20 * 86_400, SAT), "22 February – 14 March 2026");
        assert_eq!(time_caption(SAT + 42 * 60, Some(SAT)), "7:42 in the morning");
        // a photo of the next morning in a section that began the day before
        assert_eq!(time_caption(SAT + 86_400 + 42 * 60, Some(SAT)), "Sunday, 7:42 in the morning");
    }

    #[test]
    fn a_book_short_of_the_printers_pages_takes_back_look_alikes_before_blank_pages() {
        // four bursts of six frames: four photos after the look-alikes go, far short of
        // a Lulu paperback's 32 pages
        let mut photos = Vec::new();
        for burst in 0..4i64 {
            for i in 0..6i64 {
                let mut ins = good(SAT + burst * 3600 + i, burst as u8 * 6 + 3);
                ins.merit = 0.5 + i as f32 * 0.02;
                photos.push(with(photo((burst * 6 + i) as u32, 6000, 4000), ins));
            }
        }
        let d = draft("Bursts", Binding::Softcover, "lulu.8.5x8.5", &photos, Some(32));
        let pages: Vec<&Page> = d.book.spreads.iter().flat_map(|s| s.pages.iter().flatten()).collect();
        let blank = pages.iter().filter(|p| p.layout == Layout::Blank).count();
        let held: usize = pages.iter().map(|p| p.photos.len()).sum();
        assert!(2 + pages.len() >= 32, "{} pages", 2 + pages.len());
        // every frame is used before a page is left blank
        assert_eq!(held, 24, "{blank} blank pages");
        assert!(d.left_out.iter().all(|l| l.why != Why::Duplicate), "{:?}", d.left_out);
        assert!(d.left_out.iter().all(|l| !pages.iter().any(|p| p.photos.iter().any(|s| s.photo == l.photo))), "a photo on a page is also left out");
    }

    #[test]
    fn draft_reads_like_a_book() {
        // two mornings, and on the first a burst of five frames of one moment
        let mut photos = Vec::new();
        for i in 0..5 {
            let mut ins = good(SAT + i, 3);
            ins.merit = 0.5 + i as f32 * 0.02;
            photos.push(with(photo(i as u32, 6000, 4000), ins));
        }
        for i in 0..10u32 {
            photos.push(with(photo(10 + i, if i % 2 == 0 { 4000 } else { 6000 }, if i % 2 == 0 { 6000 } else { 4000 }), good(SAT + 600 + 300 * i as i64, 10 + i as u8)));
        }
        for i in 0..8u32 {
            photos.push(with(photo(30 + i, 4000, 6000), good(SAT + 86_400 + 400 * i as i64, 40 + i as u8)));
        }
        // the dark bird and a blurry frame with no subject
        let dark = with(photo(90, 6000, 4000), Insight { visibility: Some(0.15), subject_light: Some(0.04), ..good(SAT + 50, 90) });
        let blur = with(photo(91, 6000, 4000), Insight { crispness: 8.0, peak: 20.0, subject: None, subject_crispness: None, ..good(SAT + 60, 91) });
        photos.push(dark);
        photos.push(blur);
        let d = draft("Birds", Binding::Layflat, "any.8x10", &photos, None);
        let b = &d.book;
        let out = |n: u32| d.left_out.iter().find(|l| b.photos[l.photo as usize].path == format!("/p/{n}.jpg")).map(|l| l.why);
        assert_eq!(out(90), Some(Why::Hidden));
        assert_eq!(out(91), Some(Why::NoSubject));
        assert_eq!(d.left_out.iter().filter(|l| l.why == Why::Duplicate).count(), 4, "{:?}", d.left_out);
        // the burst's best frame is the one kept, and says so
        assert!(b.spreads.iter().any(|s| s.reason.contains("of 5 frames of this moment")), "{:?}", b.spreads.iter().map(|s| &s.reason).collect::<Vec<_>>());
        // a title page with the dates, openers for the two days, a closing page
        assert!(b.first.text.starts_with("Birds\n\n14–15 March 2026 · "), "{}", b.first.text);
        let texts: Vec<&str> = b.spreads.iter().flat_map(|s| s.pages.iter().flatten()).filter(|p| p.layout == Layout::Text).map(|p| p.text.as_str()).collect();
        assert!(texts.contains(&"Saturday, 14 March · morning") && texts.contains(&"Sunday, 15 March · morning"), "{texts:?}");
        assert!(b.last.layout != Layout::Blank);
        assert!(b.spreads.iter().all(|s| !s.reason.is_empty() || s.pages.as_ref().is_some_and(|p| p.iter().all(|q| q.layout == Layout::Blank))));
        // capture order
        let order: Vec<i64> = b.spreads.iter().flat_map(|s| s.across.iter().chain(s.pages.iter().flatten().flat_map(|p| p.photos.iter()))).filter_map(|s| b.photos[s.photo as usize].insight.as_ref()?.captured).collect();
        assert!(order.windows(2).all(|w| w[0] <= w[1]), "{order:?}");
        // every across spread keeps its subject off the fold
        let size = size_of(b);
        let (bx, by) = (2.0 * size.width_mm + 2.0 * size.bleed_mm, size.height_mm + 2.0 * size.bleed_mm);
        for s in b.spreads.iter().filter_map(|s| s.across.as_ref()) {
            let p = &b.photos[s.photo as usize];
            let (crop, _) = cover_crop(p.aspect(), bx, by, s.focus);
            assert!(clear_of_fold(p.insight.as_ref().unwrap().subject.unwrap(), &crop));
        }
        // nothing left for the owner to fix
        let cs = books_layout::checks(b, &|_| true);
        assert!(cs.iter().all(|c| c.level != books_layout::Level::MustFix), "{cs:?}");
    }

    fn cand(k: u32, ins: Insight) -> Cand {
        let score = score(&ins);
        Cand { photo: k, ins: Some(ins), aspect: 1.5, score, order: k as usize, frames: 1, sharpest: true, owner: Owner::default(), outranked: None, topic: None }
    }

    /// a color layout of one even shade, as hex
    fn shade(v: u8) -> String {
        format!("{v:02x}").repeat(crate::cull_features::LAYOUT_LEN)
    }

    fn of_share(t: i64, look: u8, share: Option<f32>, light: f32) -> Insight {
        let subject = share.map(|_| [0.4, 0.3, 0.2, 0.3]);
        Insight { subject, subject_share: share.or(Some(0.0)), brightness: light, layout: shade(look.wrapping_mul(29)), ..good(t, look) }
    }

    #[test]
    fn a_mini_zine_draft_puts_photos_in_every_panel_and_nothing_on_pages_one_and_eight() {
        // two days of photos, which in another book would each open with a page of words
        let photos: Vec<PhotoRef> = (0..12u32).map(|k| with(photo(k, 3000, 2000), of_share(SAT + 86_400 * (k as i64 / 6) + 900 * k as i64, 120 + k as u8, Some(0.08), 0.5))).collect();
        let d = draft("Zine", Binding::Zine, "dirtylittlezine.letter", &photos, None);
        assert_eq!(d.book.page_count(), 8);
        assert!(d.book.first.photos.is_empty() && d.book.first.text.is_empty(), "{:?}", d.book.first);
        assert!(d.book.last.photos.is_empty() && d.book.last.text.is_empty(), "{:?}", d.book.last);
        for sp in &d.book.spreads {
            for pg in sp.pages.as_ref().expect("two pages") {
                assert!(!pg.photos.is_empty(), "an empty panel: {pg:?}");
            }
        }
    }

    #[test]
    fn a_photo_is_wide_medium_or_close_by_how_much_its_subject_fills() {
        assert_eq!(cand(0, of_share(SAT, 1, None, 0.5)).shot(), Shot::Wide);
        assert_eq!(cand(0, of_share(SAT, 1, Some(0.01), 0.5)).shot(), Shot::Wide);
        assert_eq!(cand(0, of_share(SAT, 1, Some(0.08), 0.5)).shot(), Shot::Medium);
        assert_eq!(cand(0, of_share(SAT, 1, Some(0.4), 0.5)).shot(), Shot::Close);
        let unseen = Insight { looked: false, ..of_share(SAT, 1, None, 0.5) };
        assert_eq!(cand(0, unseen).shot(), Shot::Medium);
    }

    #[test]
    fn details_get_in_among_stronger_medium_shots() {
        // twenty strong medium shots and four weaker details, all of other moments
        let mut cands: Vec<Cand> = (0..20u32).map(|k| cand(k, Insight { merit: 0.9, ..of_share(SAT + 600 * k as i64, 10 + k as u8, Some(0.08), 0.5) })).collect();
        for k in 20..24u32 {
            cands.push(cand(k, Insight { merit: 0.5, ..of_share(SAT + 600 * k as i64, 10 + k as u8, Some(0.4), 0.5) }));
        }
        let kept = choose(&cands, 12, &[false; 24]);
        let close = kept.iter().filter(|&&k| cands[k].shot() == Shot::Close).count();
        assert!(close >= 2, "{close} details of {}", kept.len());
    }

    #[test]
    fn neighbours_do_not_jump_from_light_to_dark_or_repeat_a_shot_three_times() {
        // light, dark, light, light: the dark one moves one place on
        let cands: Vec<Cand> = [0.7, 0.15, 0.65, 0.6, 0.2]
            .iter()
            .enumerate()
            .map(|(k, &l)| cand(k as u32, of_share(SAT + 900 * k as i64, 40 + k as u8, Some(0.08), l)))
            .collect();
        let mut run: Vec<usize> = (0..5).collect();
        separate(&cands, &mut run);
        assert_eq!(run[1], 2, "{run:?}");
        // three wide views in a row, a medium shot just after: it comes in between
        let mut shots: Vec<Cand> = (0..3u32).map(|k| cand(k, of_share(SAT + 900 * k as i64, 50 + k as u8, None, 0.5))).collect();
        shots.push(cand(3, of_share(SAT + 2700, 60, Some(0.08), 0.5)));
        let mut run: Vec<usize> = (0..4).collect();
        separate(&shots, &mut run);
        assert_eq!(run, vec![0, 1, 3, 2]);
    }

    #[test]
    fn a_long_day_splits_where_the_light_changes() {
        // seven photos late in the morning (10:00 to 11:00), seven after noon (12:00 on):
        // no gap in the clock long enough to split on its own
        let cands: Vec<Cand> = (0..14u32)
            .map(|k| {
                let t = if k < 7 { SAT + 3 * 3600 + 600 * k as i64 } else { SAT + 5 * 3600 + 600 * (k as i64 - 7) };
                cand(k, of_share(t, 70 + k as u8, Some(0.08), 0.5))
            })
            .collect();
        let all: Vec<usize> = (0..14).collect();
        assert_eq!(sections(&cands, &all).len(), 2);
        // three in the afternoon are too few for a section of their own
        assert_eq!(sections(&cands, &all[..10]).len(), 1);
    }

    #[test]
    fn the_back_cover_closes_with_a_wide_view_from_the_end_not_from_the_pages() {
        let photos: Vec<PhotoRef> = (0..14u32)
            .map(|k| {
                // the last two are wide views, the first of them early in the day
                let share = if k >= 12 { None } else { Some(0.08) };
                let t = if k == 12 { SAT } else { SAT + 900 * k as i64 };
                with(photo(k, 3000, 2000), of_share(t, 90 + k as u8, share, 0.5))
            })
            .collect();
        let d = draft("Walk", Binding::Hardcover, "any.10x8", &photos, Some(10));
        let back = d.book.cover.back_photo.as_ref().map(|s| s.photo);
        let on_pages: Vec<u32> = d.book.slots().into_iter().map(|(_, s)| s.photo).collect();
        if let Some(b) = back {
            assert_eq!(d.book.cover.back, "photo");
            assert!(!on_pages.contains(&b), "the back repeats a page");
            assert_ne!(b, d.book.cover.photo.as_ref().unwrap().photo);
        }
        assert!(back.is_some(), "a spare photo from the end goes on the back");
    }

    #[test]
    fn a_scene_goes_in_once_or_twice_and_never_side_by_side() {
        // six frames of one bird on one branch over ten minutes: other poses, one scene
        let mut cands: Vec<Cand> = (0..6u32).map(|k| cand(k, Insight { layout: shade(120), merit: 0.8, ..good(SAT + 120 * k as i64, 30 + k as u8) })).collect();
        // and six other scenes of the walk, weaker
        cands.extend((6..12u32).map(|k| cand(k, Insight { layout: shade(20 * (k as u8 - 5)), merit: 0.5, ..good(SAT + 1800 * k as i64, 30 + k as u8) })));
        assert!(same_scene(cands[0].ins.as_ref().unwrap(), cands[5].ins.as_ref().unwrap()));
        assert!(!same_scene(cands[0].ins.as_ref().unwrap(), cands[6].ins.as_ref().unwrap()));
        let kept = choose(&cands, 8, &[]);
        assert_eq!(kept.iter().filter(|&&k| k < 6).count(), 2, "{kept:?}");
        // two of one scene that do land in one run are parted
        let mut run = vec![0, 1, 7, 8];
        separate(&cands, &mut run);
        assert_eq!(run, vec![0, 7, 1, 8]);
        // photos with no capture time are one scene only when nearly the same
        let untimed = |v: u8| Insight { captured: None, layout: shade(v), ..good(SAT, 50) };
        assert!(same_scene(&untimed(100), &untimed(110)));
        assert!(!same_scene(&untimed(100), &untimed(125)));
    }

    #[test]
    fn a_burst_goes_in_once_however_its_frames_differ() {
        // three strong frames seconds apart whose color layouts differ (the bird turned,
        // the framing changed), and five weaker photos of other moments
        let mut cands: Vec<Cand> = (0..3u32).map(|k| cand(k, Insight { layout: shade(60 * k as u8), merit: 0.9, ..good(SAT + 15 * k as i64, 30 + k as u8) })).collect();
        cands.extend((3..8u32).map(|k| cand(k, Insight { layout: shade(20 * k as u8), merit: 0.4, ..good(SAT + 1800 * k as i64, 30 + k as u8) })));
        assert!(same_scene(cands[0].ins.as_ref().unwrap(), cands[2].ins.as_ref().unwrap()));
        let kept = choose(&cands, 5, &[]);
        assert_eq!(kept.iter().filter(|&&k| k < 3).count(), 1, "{kept:?}");
        // nor two frames of one scene minutes apart: the same tree on the same hill
        let mut cands: Vec<Cand> = (0..2u32).map(|k| cand(k, Insight { layout: shade(100), merit: 0.9, ..good(SAT + 63 * k as i64, 30 + k as u8) })).collect();
        cands.extend((2..6u32).map(|k| cand(k, Insight { layout: shade(20 * k as u8), merit: 0.4, ..good(SAT + 1800 * k as i64, 30 + k as u8) })));
        let kept = choose(&cands, 4, &[]);
        assert_eq!(kept.iter().filter(|&&k| k < 2).count(), 1, "{kept:?}");
        // with only repeats left, a shorter book rather than padding: six asked of a
        // burst of four and two other moments keeps the two, one frame, then one more
        // to reach two thirds, and stops
        let mut cands: Vec<Cand> = (0..4u32).map(|k| cand(k, Insight { layout: shade(50 * k as u8), merit: 0.9, ..good(SAT + 10 * k as i64, 30 + k as u8) })).collect();
        cands.extend((4..6u32).map(|k| cand(k, Insight { layout: shade(20 * k as u8), merit: 0.4, ..good(SAT + 1800 * k as i64, 30 + k as u8) })));
        assert_eq!(choose(&cands, 6, &[]).len(), 4);
    }

    #[test]
    fn a_book_has_about_one_quiet_page_a_section() {
        let quiet_one = |k: u32| cand(k, Insight { subject: None, subject_share: Some(0.0), subject_crispness: None, visibility: None, merit: 0.9, layout: shade(10 * k as u8), ..good(SAT + 1800 * k as i64, 60 + k as u8) });
        let bird = |k: u32| cand(k, Insight { merit: 0.4, layout: shade(10 * k as u8), ..good(SAT + 1800 * k as i64, 60 + k as u8) });
        let cands: Vec<Cand> = (0..10u32).map(|k| if k % 2 == 0 { quiet_one(k) } else { bird(k) }).collect();
        assert!(quiet(cands[0].ins.as_ref().unwrap()));
        // one day, one section: one quiet page, though the empty frames are crisper
        let kept = choose(&cands, 6, &[]);
        assert_eq!(kept.iter().filter(|&&k| k % 2 == 0).count(), 1, "{kept:?}");
    }

    #[test]
    fn a_clear_subject_on_a_plain_sky_outranks_an_empty_frame() {
        // little detail in the frame (the sky), a crisp hawk in it
        let hawk = Insight { merit: 0.12, crispness: 60.0, peak: 2500.0, looked: false, subject: None, subject_share: None, subject_crispness: None, visibility: None, ..good(SAT, 1) };
        let empty = Insight { merit: 0.6, crispness: 1300.0, peak: 4000.0, subject: None, subject_share: Some(0.0), subject_crispness: None, visibility: None, ..good(SAT, 2) };
        assert!(score(&hawk) > score(&empty), "{} {}", score(&hawk), score(&empty));
        let seen = Insight { subject: Some([0.4, 0.3, 0.2, 0.15]), subject_share: Some(0.03), subject_crispness: Some(1500.0), visibility: Some(1.0), looked: true, ..hawk.clone() };
        assert!(score(&seen) > score(&hawk));
        // a small photo still beats an empty large one
        let small = PhotoRef { insight: Some(seen), ..photo(0, 720, 480) };
        assert!(rank(&small) > rank(&PhotoRef { insight: Some(empty), ..photo(1, 6000, 4000) }));
    }

    #[test]
    fn zine_draft_meets_its_page_rule() {
        let photos: Vec<_> = (0..5u32).map(|i| with(photo(i, 4000, 6000), good(SAT + 900 * i as i64, i as u8))).collect();
        let d = draft("Z", Binding::Zine, "any.5.5x8.5", &photos, None);
        assert!(d.book.page_count() >= 8 && d.book.page_count().is_multiple_of(4), "{}", d.book.page_count());
    }

    #[test]
    fn an_edit_that_puts_a_subject_on_the_fold_is_fixed() {
        let mut ins = good(SAT, 1);
        ins.subject = Some([0.46, 0.3, 0.08, 0.2]);
        let photos = vec![with(photo(0, 7200, 3000), Insight { aspect: 2.4, ..ins.clone() }), with(photo(1, 6000, 4000), ins), with(photo(2, 4000, 6000), good(SAT + 900, 2))];
        let mut book = books_layout::first_draft("T", Binding::Layflat, "any.8x10", &photos);
        let id = book.spreads[0].id.clone();
        for s in &mut book.spreads {
            s.across = None;
            s.pages.get_or_insert_with(|| [Page::blank(), Page::blank()]);
        }
        let ops = vec![books_layout::Op::SetAcross { spread: id.clone(), photo: Some(0) }];
        let mut after = books_layout::apply_all(&book, &ops).unwrap();
        let fixes = { let scope = Scope::between(&book, &after, &ops); normalise(&mut after, Some(&book), &scope) };
        assert_eq!(fixes.iter().map(|f| f.code.as_str()).collect::<Vec<_>>(), vec!["fold_moved"], "{fixes:?} {:?}", after.spreads);
        // a 3:2 photo has no room: it gets a page of its own
        let ops = vec![books_layout::Op::SetAcross { spread: id.clone(), photo: Some(1) }];
        let mut after = books_layout::apply_all(&book, &ops).unwrap();
        let fixes = { let scope = Scope::between(&book, &after, &ops); normalise(&mut after, Some(&book), &scope) };
        assert_eq!(fixes[0].code, "fold_split");
        assert!(after.spreads[0].across.is_none());
        // the owner's own placement stands, and the check says so
        let ops = vec![
            books_layout::Op::SetAcross { spread: id.clone(), photo: Some(0) },
            books_layout::Op::SetFocus { page: books_layout::PageRef::Side { spread: id.clone(), side: 0 }, slot: 0, focus: [0.5, 0.5] },
        ];
        let mut after = books_layout::apply_all(&book, &ops).unwrap();
        assert!({ let scope = Scope::between(&book, &after, &ops); normalise(&mut after, Some(&book), &scope) }.is_empty());
        assert!(books_layout::checks(&after, &|_| true).iter().any(|c| c.code == "subject_fold"));
    }

    #[test]
    fn a_soft_full_page_gets_a_border_and_pages_are_padded() {
        let photos = vec![photo(0, 1000, 1333), photo(1, 4000, 6000)];
        let mut book = books_layout::first_draft("T", Binding::Zine, "any.5.5x8.5", &photos);
        normalise(&mut book, None, &Scope::All);
        let id = book.spreads[0].id.clone();
        let ops = vec![books_layout::Op::SetPage { page: books_layout::PageRef::Side { spread: id, side: 1 }, layout: Layout::Full, photos: vec![0], text: None }, books_layout::Op::AddSpread { after: None }];
        let mut after = books_layout::apply_all(&book, &ops).unwrap();
        let fixes = { let scope = Scope::between(&book, &after, &ops); normalise(&mut after, Some(&book), &scope) };
        let codes: Vec<&str> = fixes.iter().map(|f| f.code.as_str()).collect();
        assert!(codes.contains(&"border_soft") && codes.contains(&"pages_added"), "{codes:?} {:?} {:?}", after.spreads, after.page_count());
        assert_eq!(after.page_count() % 4, 0);
        let cs = books_layout::checks(&after, &|_| true);
        assert!(cs.iter().all(|c| c.code != "multiple" && c.code != "soft"), "{cs:?}");
        assert!(cs.iter().any(|c| c.code == "soft_cover"), "the cover is the owner's to choose");
    }

    #[test]
    fn the_subject_is_looked_for_where_it_can_matter() {
        let fresh = |t: i64, look: u8, merit: f32| Insight { looked: false, subject: None, subject_share: None, subject_crispness: None, visibility: None, merit, ..good(t, look) };
        let photos = vec![
            // a burst of three: the best two are looked at
            with(photo(0, 6000, 4000), fresh(SAT, 3, 0.5)),
            with(photo(1, 6000, 4000), fresh(SAT + 1, 3, 0.6)),
            with(photo(2, 6000, 4000), fresh(SAT + 2, 3, 0.4)),
            // too dark, and soft all over: nothing a subject could change
            with(photo(3, 6000, 4000), Insight { brightness: 0.05, dark: 0.9, ..fresh(SAT + 900, 4, 0.7) }),
            with(photo(4, 6000, 4000), Insight { crispness: 5.0, peak: 20.0, ..fresh(SAT + 1800, 5, 0.7) }),
            // looked at already
            with(photo(5, 6000, 4000), good(SAT + 2700, 6)),
            with(photo(6, 6000, 4000), fresh(SAT + 7200, 12, 0.9)),
        ];
        let none = BTreeSet::new();
        let wanted = |photos: &[PhotoRef], want: usize, tried: &BTreeSet<usize>, budget: usize| subject_wanted(photos, Binding::Layflat, "any.8x10", want, tried, budget);
        // the burst counts once, by its best frame; the dark and the soft not at all
        assert_eq!(wanted(&photos, 10, &none, 10), vec![6, 1]);
        assert_eq!(wanted(&photos, 10, &none, 1), vec![6], "the strongest first, up to the budget");
        assert_eq!(wanted(&photos, 10, &BTreeSet::from([6]), 10), vec![1], "not again after a failure");
        // the best frame of the burst turned out hidden: the next is looked at
        let mut after = photos.clone();
        after[6].insight = Some(good(SAT + 7200, 12));
        after[1].insight = Some(Insight { visibility: Some(0.1), ..good(SAT + 1, 3) });
        assert_eq!(wanted(&after, 10, &none, 10), vec![0]);
        // and a small copy loses to the full-size frame it was made from
        let mut small = photos.clone();
        (small[1].w, small[1].h) = (720, 480);
        assert_eq!(wanted(&small, 10, &none, 10), vec![6, 0]);
    }

    #[test]
    fn eligible_photos_say_why_they_are_out() {
        let kept = with(photo(0, 6000, 4000), good(SAT, 5));
        let twin = good(SAT + 2, 5);
        let other = good(SAT + 5000, 9);
        let dark = Insight { brightness: 0.05, dark: 0.9, ..good(SAT + 9000, 11) };
        let got = why_out(&books_layout::new_book("", Binding::Hardcover, books_layout::DEFAULT_SIZE), &[(photo(1, 6000, 4000), Some(twin)), (photo(2, 6000, 4000), Some(other)), (photo(3, 6000, 4000), Some(dark)), (photo(4, 1, 1), None)], &[(kept, 7)]);
        assert_eq!(got, vec![(Why::Duplicate, Some(7)), (Why::Spare, None), (Why::TooDark, None), (Why::NotAnalysed, None)]);
    }

    #[test]
    fn fix_words_match_the_english_catalog() {
        let en: serde_json::Value = serde_json::from_str(include_str!("../../src/locales/en.json")).unwrap();
        for (code, text) in FIX_WORDS {
            let key = format!("books.fixed.{code}");
            assert_eq!(en.get(&key).and_then(|v| v.as_str()), Some(*text), "{key}");
        }
    }

    /// The draft over photos measured by books_insight.rs `real_photos_measure`
    /// (`IMMAGE_BOOK_INSIGHTS`), printed: what was left out and why, then every page.
    /// `IMMAGE_BOOK_BINDING` (hardcover by default). Only the subjects the app's own
    /// budget would look at are used.
    /// `cargo test real_photos_draft -- --ignored --nocapture`
    #[test]
    #[ignore = "needs measured photos"]
    fn real_photos_draft() {
        let Ok(file) = std::env::var("IMMAGE_BOOK_INSIGHTS") else { return };
        let photos: Vec<PhotoRef> = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
        // as the app runs it: the subject only of the photos it would look at
        let mut bare = photos.clone();
        for p in &mut bare {
            if let Some(i) = p.insight.as_mut() {
                (i.looked, i.subject, i.face, i.subject_share, i.subject_crispness, i.visibility, i.subject_light) = (false, None, false, None, None, None, None);
            }
        }
        let binding = match std::env::var("IMMAGE_BOOK_BINDING").as_deref() {
            Ok("layflat") => Binding::Layflat,
            Ok("softcover") => Binding::Softcover,
            _ => Binding::Hardcover,
        };
        let size = std::env::var("IMMAGE_BOOK_SIZE").unwrap_or_else(|_| books_layout::DEFAULT_SIZE.to_string());
        // rounds as books_analysis.rs runs them, each photo's subject as measured
        let mut wanted = BTreeSet::new();
        let mut missing = 0;
        loop {
            let budget: usize = std::env::var("IMMAGE_BOOK_SUBJECTS").ok().and_then(|v| v.parse().ok()).unwrap_or(SUBJECT_BUDGET);
            let next = subject_wanted(&bare, binding, &size, DEFAULT_PHOTOS, &wanted, budget.saturating_sub(wanted.len()));
            if next.is_empty() {
                break;
            }
            for i in next {
                wanted.insert(i);
                if photos[i].insight.as_ref().unwrap().looked {
                    bare[i].insight = photos[i].insight.clone();
                } else {
                    missing += 1;
                }
            }
        }
        let photos = bare;
        let d = draft("Test book", binding, &size, &photos, None);
        let b = &d.book;
        let name = |p: u32| std::path::Path::new(&b.photos[p as usize].path).file_name().unwrap().to_string_lossy().into_owned();
        println!("{} photos; subjects looked for {} ({missing} of them not measured)", photos.len(), wanted.len());
        let mut by: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for l in &d.left_out {
            by.entry(format!("{:?}", l.why)).or_default().push(match l.like { Some(k) => format!("{} (like {})", name(l.photo), name(k)), None => name(l.photo) });
        }
        for (why, names) in &by {
            println!("left out, {why}: {} : {}", names.len(), names.join(" "));
        }
        // the photos to say more about, by file name: IMMAGE_BOOK_WATCH=a.jpg,b.jpg
        let watch = std::env::var("IMMAGE_BOOK_WATCH").unwrap_or_default();
        for n in watch.split(',').map(str::trim).filter(|n| !n.is_empty()) {
            let at = b.photos.iter().position(|p| p.path.ends_with(n)).map(|i| i as u32);
            let ins = at.and_then(|i| b.photos[i as usize].insight.clone());
            let fate = at.and_then(|i| d.left_out.iter().find(|l| l.photo == i)).map(|l| format!("{:?}", l.why)).unwrap_or("in the book".into());
            println!("{n}: {fate}; {:?}", ins.map(|i| (i.brightness, i.crispness, i.peak, i.subject_crispness, i.visibility, i.subject_light, i.subject)));
        }
        println!("cover: {:?} lift {}", b.cover.photo.as_ref().map(|s| name(s.photo)), b.lift);
        println!("page 1: {:?}", b.first.text);
        let show = |p: &Page| match p.layout {
            Layout::Text | Layout::Blank => format!("{:?} {:?}", p.layout, p.text),
            _ => format!("{:?} {}{}", p.layout, p.photos.iter().map(|s| name(s.photo)).collect::<Vec<_>>().join("+"), if p.text.is_empty() { String::new() } else { format!(" caption {:?}", p.text) }),
        };
        for (k, s) in b.spreads.iter().enumerate() {
            let left = 2 + 2 * k;
            match (&s.across, &s.pages) {
                (Some(a), _) => println!("{left}-{}: across {} focus {:?}", left + 1, name(a.photo), a.focus),
                (_, Some(p)) => println!("{left}: {} | {}: {}", show(&p[0]), left + 1, show(&p[1])),
                _ => {}
            }
            println!("    why: {}", s.reason);
        }
        println!("{}: {}", b.page_count(), show(&b.last));
        println!("fixed: {:?}", d.fixed.iter().map(|f| &f.text).collect::<Vec<_>>());
        println!("checks: {:?}", books_layout::checks(b, &|_| true).iter().map(|c| &c.text).collect::<Vec<_>>());
        let on: BTreeSet<u32> = first_pages(b).keys().copied().collect();
        let mut rows: Vec<(f32, String)> = b.photos.iter().enumerate().filter_map(|(k, p)| {
            let ins = p.insight.as_ref()?;
            let why = d.left_out.iter().find(|l| l.photo == k as u32).map(|l| format!("{:?}", l.why)).unwrap_or_else(|| if on.contains(&(k as u32)) { "IN".into() } else { "?".into() });
            Some((rank(p), format!("{} {why} quiet={} rank={:.3}", name(k as u32), quiet(ins), rank(p))))
        }).collect();
        rows.sort_by(|a, b| b.0.total_cmp(&a.0));
        for (_, r) in rows.iter().take(70) {
            println!("  {r}");
        }
    }

    // ---------------------------------------------------------------- the owner's word

    /// photos of `n` moments half an hour apart, alike in quality, each its own subject
    fn moments(n: u32, merit: f32) -> Vec<PhotoRef> {
        (0..n).map(|i| with(photo(i, 6000, 4000), Insight { merit, layout: shade((i * 7 % 250) as u8), ..good(SAT + 1800 * i as i64, 100 + i as u8) })).collect()
    }

    fn owner(rating: u8, picked: bool) -> Owner {
        Owner { rating, picked, ..Owner::default() }
    }

    fn tagged(words: &[&str]) -> Owner {
        Owner { keywords: words.iter().map(|w| w.to_string()).collect(), ..Owner::default() }
    }

    fn faces(count: u32, eyes: Option<EyeLabel>, people: &[&str]) -> Option<Faces> {
        Some(Faces { count, eyes, people: people.iter().map(|p| p.to_string()).collect() })
    }

    /// the "/p/{n}.jpg" photos on a page, and why each one left out is out
    type Outcome = (BTreeSet<u32>, BTreeMap<u32, (Why, Option<u32>)>);

    fn outcome(d: &Draft) -> Outcome {
        let n = |i: u32| d.book.photos[i as usize].path.trim_start_matches("/p/").trim_end_matches(".jpg").parse::<u32>().unwrap();
        let on = first_pages(&d.book).keys().map(|&i| n(i)).collect();
        let out = d.left_out.iter().map(|l| (n(l.photo), (l.why, l.like.map(n)))).collect();
        (on, out)
    }

    #[test]
    fn stars_and_picks_beat_a_quality_tie_and_rejects_never_go_in() {
        let mut photos = moments(30, 0.5);
        // the best measured photo of all, rejected; a blurry one the owner picked
        photos[4].insight.as_mut().unwrap().merit = 0.9;
        photos[9].insight = Some(Insight { crispness: 10.0, peak: 30.0, subject_crispness: Some(12.0), ..photos[9].insight.clone().unwrap() });
        assert_eq!(judge(photos[9].insight.as_ref().unwrap()), Some(Why::Blurry));
        let mut owners = vec![Owner::default(); 30];
        owners[4].rejected = true;
        owners[9] = owner(0, true);
        owners[20] = owner(5, false);
        owners[21] = owner(4, false);
        owners[22] = Owner { labels: 4, ..owner(3, false) };
        owners[23] = owner(1, false);
        let d = draft_with("T", Binding::Hardcover, "any.8x10", &photos, Some(10), &owners, &Focus::default());
        let (on, out) = outcome(&d);
        for k in [20, 21, 22] {
            assert!(on.contains(&k), "{k} {on:?}");
        }
        // the soft pick is not thrown out for its softness, though crisp photos go first
        assert_eq!(out.get(&9), Some(&(Why::Spare, None)));
        assert_eq!(out.get(&4), Some(&(Why::Rejected, None)));
        assert_eq!(out.get(&23), Some(&(Why::LowRating, None)));
        assert!(!d.book.pool.iter().any(|&i| d.book.photos[i as usize].path == "/p/4.jpg"));
        // the owner's word comes before measurements in a spread's reason too
        assert!(d.book.spreads.iter().any(|s| s.reason.contains("You gave it 5 stars")), "{:?}", d.book.spreads.iter().map(|s| &s.reason).collect::<Vec<_>>());
        // however many photos are asked for, a rejected one stays out
        let all = draft_with("T", Binding::Hardcover, "any.8x10", &photos, Some(60), &owners, &Focus::default());
        assert!(!outcome(&all).0.contains(&4) && outcome(&all).0.contains(&9));
        // the weights: a starred or picked photo beats an unrated one of about its
        // quality, a one-star one loses to it
        assert!(owner(4, false).weight() > 1.3 && owner(0, true).weight() > 1.3 && owner(1, false).weight() < 0.7);
    }

    #[test]
    fn the_frame_the_owner_chose_wins_its_burst() {
        // five frames of one moment (look-alikes), the sharpest first; the owner picked a softer one
        let mut photos: Vec<PhotoRef> = (0..5u32).map(|i| with(photo(i, 6000, 4000), Insight { merit: 0.9 - 0.1 * i as f32, ..good(SAT + i as i64, 3) })).collect();
        photos.extend(moments(12, 0.5).into_iter().enumerate().map(|(k, p)| PhotoRef { path: format!("/p/{}.jpg", 10 + k), ..p }).map(|mut p| {
            p.insight.as_mut().unwrap().captured = p.insight.as_ref().unwrap().captured.map(|t| t + 3600);
            p
        }));
        let mut owners = vec![Owner::default(); photos.len()];
        owners[3] = owner(0, true);
        let d = draft_with("T", Binding::Hardcover, "any.8x10", &photos, Some(10), &owners, &Focus::default());
        let (on, out) = outcome(&d);
        assert!(on.contains(&3) && !on.contains(&0), "{on:?}");
        assert_eq!(out.get(&0), Some(&(Why::Preferred, Some(3))));
        assert_eq!(out.get(&1), Some(&(Why::Preferred, Some(3))));

        // frames of one burst that differ too much to be look-alikes: the rated one goes in
        let mut photos: Vec<PhotoRef> = (0..3u32).map(|i| with(photo(i, 6000, 4000), Insight { layout: shade(80 * i as u8), merit: 0.9 - 0.2 * i as f32, ..good(SAT + 15 * i as i64, 30 + i as u8) })).collect();
        photos.extend(moments(8, 0.4).into_iter().enumerate().map(|(k, p)| PhotoRef { path: format!("/p/{}.jpg", 10 + k), ..p }).map(|mut p| {
            p.insight.as_mut().unwrap().captured = p.insight.as_ref().unwrap().captured.map(|t| t + 3600);
            p
        }));
        let mut owners = vec![Owner::default(); photos.len()];
        owners[2] = owner(4, false);
        let d = draft_with("T", Binding::Hardcover, "any.8x10", &photos, Some(6), &owners, &Focus::default());
        let (on, out) = outcome(&d);
        assert!(on.contains(&2) && !on.contains(&0) && !on.contains(&1), "{on:?}");
        assert_eq!(out.get(&0), Some(&(Why::Preferred, Some(2))));
    }

    #[test]
    fn open_eyes_beat_closed_ones_and_group_shots_go_in_once() {
        // two look-alike frames of one moment: the crisper one's main face has its eyes closed
        let mut photos: Vec<PhotoRef> = (0..2u32).map(|i| with(photo(i, 6000, 4000), Insight { merit: 0.9 - 0.2 * i as f32, face: true, ..good(SAT + i as i64, 3) })).collect();
        photos.extend(moments(6, 0.5).into_iter().enumerate().map(|(k, p)| PhotoRef { path: format!("/p/{}.jpg", 10 + k), ..p }).map(|mut p| {
            p.insight.as_mut().unwrap().captured = p.insight.as_ref().unwrap().captured.map(|t| t + 3600);
            p
        }));
        let mut owners = vec![Owner::default(); photos.len()];
        owners[0].faces = faces(1, Some(EyeLabel::Closed), &[]);
        owners[1].faces = faces(1, Some(EyeLabel::Open), &[]);
        let d = draft_with("T", Binding::Hardcover, "any.8x10", &photos, Some(6), &owners, &Focus::default());
        let (on, out) = outcome(&d);
        assert!(on.contains(&1), "{on:?}");
        assert_eq!(out.get(&0), Some(&(Why::EyesClosed, Some(1))));
        assert!(d.book.spreads.iter().any(|s| s.reason.contains("eyes open")));

        // two group photos of the same people four minutes apart, the strongest photos
        // there are, which differ in every measurement: one goes in
        let group = |k: u32, t: i64| cand(k, Insight { layout: shade(40 + 90 * k as u8), merit: 0.9, ..good(t, 70 + k as u8) });
        let mut cands = vec![group(0, SAT), group(1, SAT + 240)];
        for c in cands.iter_mut() {
            c.owner.faces = faces(4, None, &["a", "b", "c"]);
        }
        cands.extend((2..6u32).map(|k| cand(k, Insight { layout: shade(20 * k as u8), merit: 0.4, ..good(SAT + 1800 * k as i64, 30 + k as u8) })));
        assert!(!same_scene(cands[0].ins.as_ref().unwrap(), cands[1].ins.as_ref().unwrap()));
        assert!(same(&cands, 0, 1));
        let kept = choose(&cands, 4, &[]);
        assert_eq!(kept.iter().filter(|&&k| k < 2).count(), 1, "{kept:?}");
        // other people, or one person alone, are no repeat
        cands[1].owner.faces = faces(4, None, &["a", "d"]);
        assert!(!same(&cands, 0, 1));
        cands[1].owner.faces = faces(1, None, &["a"]);
        assert!(!same(&cands, 0, 1));
    }

    #[test]
    fn keywords_give_the_book_variety() {
        // twenty herons, a little stronger, and two photos each of five other subjects
        let photos = moments(30, 0.5);
        let mut photos = photos;
        let mut owners = Vec::new();
        for (i, p) in photos.iter_mut().enumerate() {
            if i < 20 {
                p.insight.as_mut().unwrap().merit = 0.6;
                owners.push(tagged(&["animals|birds|heron"]));
            } else {
                owners.push(tagged(&[["oak", "fox", "lake", "moss", "deer"][(i - 20) / 2]]));
            }
        }
        let herons = |d: &Draft| outcome(d).0.iter().filter(|&&k| k < 20).count();
        let plain = draft_with("T", Binding::Hardcover, "any.8x10", &photos, Some(12), &[], &Focus::default());
        let varied = draft_with("T", Binding::Hardcover, "any.8x10", &photos, Some(12), &owners, &Focus::default());
        assert!(herons(&plain) >= 10, "{}", herons(&plain));
        assert!(herons(&varied) <= 4, "{}", herons(&varied));
        assert_eq!(outcome(&varied).0.iter().filter(|&&k| k >= 20).count(), outcome(&varied).0.len() - herons(&varied));
        // the herons left over say why, and stay in the pool to bring in
        let (_, out) = outcome(&varied);
        assert!(out.values().any(|w| w.0 == Why::Repeat), "{out:?}");
        // automatic words count when the owner gave none: the rarest is the subject
        let auto = |w: &[&str]| Owner { auto: w.iter().map(|s| s.to_string()).collect(), ..Owner::default() };
        let common = BTreeMap::from([("bird".to_string(), 20), ("heron".to_string(), 5)]);
        assert_eq!(auto(&["bird", "heron"]).topic(&common).as_deref(), Some("heron"));
        assert_eq!(tagged(&["places|lake"]).topic(&common).as_deref(), Some("lake"));
        assert_eq!(Owner::default().topic(&common), None);
    }

    #[test]
    fn a_focus_keeps_to_its_keywords_and_people() {
        let photos = moments(12, 0.5);
        let mut owners: Vec<Owner> = (0..12).map(|i| tagged(&[if i % 2 == 0 { "places|beach" } else { "forest" }])).collect();
        let on_beach = Focus { keywords: vec!["Beach".into()], ..Focus::default() };
        let d = draft_with("T", Binding::Hardcover, "any.8x10", &photos, Some(12), &owners, &on_beach);
        let (on, out) = outcome(&d);
        assert!(!on.is_empty() && on.iter().all(|k| k % 2 == 0), "{on:?}");
        assert!((1..12).step_by(2).all(|k| out.get(&k) == Some(&(Why::OffTopic, None))));
        let no_forest = Focus { leave_out: vec!["forest".into()], ..Focus::default() };
        assert!(outcome(&draft_with("T", Binding::Hardcover, "any.8x10", &photos, Some(12), &owners, &no_forest)).0.iter().all(|k| k % 2 == 0));
        // people: only the photos of the person asked for
        for (i, o) in owners.iter_mut().enumerate() {
            o.faces = faces(1, Some(EyeLabel::Open), if i % 3 == 0 { &["person a"] } else { &["person b"] });
        }
        let of_a = Focus { people: vec!["Person A".into()], ..Focus::default() };
        let (on, _) = outcome(&draft_with("T", Binding::Hardcover, "any.8x10", &photos, Some(12), &owners, &of_a));
        assert!(!on.is_empty() && on.iter().all(|k| k % 3 == 0), "{on:?}");
        // and an automatic word is a keyword too
        let auto = Owner { auto: vec!["dog".into()], ..Owner::default() };
        assert!(Focus { keywords: vec!["dog".into()], ..Focus::default() }.admits(&auto, false));
    }

    #[test]
    fn without_the_owner_s_word_or_faces_the_draft_is_as_before() {
        let photos = moments(20, 0.5);
        let plain = draft("T", Binding::Hardcover, "any.8x10", &photos, Some(10));
        let none = draft_with("T", Binding::Hardcover, "any.8x10", &photos, Some(10), &vec![Owner::default(); 20], &Focus::default());
        assert_eq!(outcome(&plain), outcome(&none));
        assert_eq!(plain.book.pool.len(), none.book.pool.len());
        // with Faces off no photo has faces: a people focus cannot be met, so it is not asked
        let of_a = Focus { people: vec!["person a".into()], ..Focus::default() };
        let faceless = draft_with("T", Binding::Hardcover, "any.8x10", &photos, Some(10), &vec![Owner::default(); 20], &of_a);
        assert_eq!(outcome(&plain), outcome(&faceless));
        // nor is the subject looked for in a photo the owner rejected
        let unlooked: Vec<PhotoRef> = photos.iter().map(|p| with(p.clone(), Insight { looked: false, subject: None, subject_share: None, subject_crispness: None, visibility: None, ..p.insight.clone().unwrap() })).collect();
        let mut owners = vec![Owner::default(); 20];
        owners[0].rejected = true;
        let wanted = subject_wanted_for(&unlooked, &owners, &Focus::default(), Binding::Hardcover, "any.8x10", 20, &BTreeSet::new(), 80);
        assert!(!wanted.is_empty() && !wanted.contains(&0), "{wanted:?}");
        assert!(subject_wanted(&unlooked, Binding::Hardcover, "any.8x10", 20, &BTreeSet::new(), 80).contains(&0));
    }

    #[test]
    fn eligible_reasons_heed_the_owner() {
        let closed = Owner { faces: faces(1, Some(EyeLabel::Closed), &[]), ..Owner::default() };
        assert_eq!(owner_why(Why::Spare, &closed), Why::EyesClosed);
        assert_eq!(owner_why(Why::Spare, &owner(1, false)), Why::LowRating);
        assert_eq!(owner_why(Why::Blurry, &Owner { rejected: true, ..Owner::default() }), Why::Rejected);
        assert_eq!(owner_why(Why::Duplicate, &owner(1, false)), Why::Duplicate);
        assert_eq!(owner_why(Why::Spare, &Owner::default()), Why::Spare);
    }
}
