// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The auto-cull planner: from
//! each photo's analysis it decides groups, keepers, rejects (with a reason
//! and plain decision factors) and highlights. Pure: no files, engine or
//! database, so it is tested with hand-made analyses. Nothing here changes a
//! photo; `cull_cmds` applies a plan through the library's own rating and
//! reject paths.
use crate::cull_features::{self as features, SimilarityMode};
use crate::cull_group;
use crate::cull_measure::{Fingerprint, FrameReading, Patch, BLUR_STEPS};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::HashMap;
use std::path::Path;

/// Bumped when the analysis changes what it stores, so cached numbers from an
/// older build are measured again.
///
/// v3 adds the color layout and capture time that the time-window grouping reads.
/// v4: a capture time that was only darktable's file-time fallback is not stored (v3 kept it).
/// v5: the reading is `cull_measure`'s (crispness, tone, merit, spots, fingerprint) and the record
/// also keeps the color histogram.
pub const FEATURE_SET_VERSION: &str = "culling-v5-immage";

/// How many frames of each duplicate set stay, and how different one must be to stay: More keeps
/// only the best frame (every other frame is rejected as a duplicate), Moderate also keeps a
/// frame that differs clearly from every frame already kept, Less one that differs a little.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub enum DuplicateRatio {
    More,
    Moderate,
    Less,
}

/// What a frame must show to stay beside the frames its set already keeps. Chosen on 212
/// grouped frames of the test folder (burst sets of birds, up to 29 frames): within a set the
/// CLIP cosine of two frames has a median of 0.973, so a cutoff at 0.975 keeps the frames a
/// real change of pose or position separates, and rejects the ones a second apart. The cutoffs
/// err towards keeping a frame when the two tests disagree (both must call it a duplicate).
struct Distinct {
    /// with embeddings: cosine to every kept frame below this, and ...
    clip_below: f64,
    /// ... color layout distance to every kept frame above this
    layout_above: f64,
    /// without embeddings the layout is all there is, so its floor is higher
    layout_only_above: f64,
    /// the most frames of a set that stay, as a share of the set (the old ratios: 20 % and 35 %)
    cap_share: f64,
}

impl DuplicateRatio {
    fn distinct(self) -> Option<Distinct> {
        match self {
            DuplicateRatio::More => None,
            DuplicateRatio::Moderate => Some(Distinct { clip_below: 0.975, layout_above: 0.03, layout_only_above: 0.04, cap_share: 0.20 }),
            DuplicateRatio::Less => Some(Distinct { clip_below: 0.98, layout_above: 0.02, layout_only_above: 0.03, cap_share: 0.35 }),
        }
    }

    /// the most frames of a set of `n` that stay: one for More, else the cap share of the set (one at least)
    pub fn keepers(self, n: usize) -> usize {
        match self.distinct() {
            Some(d) => ((n as f64 * d.cap_share).ceil() as usize).clamp(1, n.max(1)),
            None => 1,
        }
    }
}

/// the slider's fourth step, for both sliders (steps are stored 1 to 7)
fn default_step() -> u8 {
    cull_group::DEFAULT_STEP as u8 + 1
}
fn default_true() -> bool {
    true
}
fn default_ratio() -> DuplicateRatio {
    DuplicateRatio::Moderate
}
fn default_highlights() -> u8 {
    15
}
fn default_shoot() -> String {
    "general".to_string()
}

#[derive(Serialize, Deserialize, Debug, Clone, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullSettings {
    /// "general", "portrait" or "wildlife". Kept with the session; the
    /// technical pass is the same for every type until subject detection exists.
    #[serde(default = "default_shoot")]
    pub shoot_type: String,
    /// how alike frames must be to be one set: the step of the slider, 1 (nearly identical) to 7
    /// (loosely alike); `cull_group` turns it into its score limit and time ceiling
    #[serde(default = "default_step")]
    pub look_alike_step: u8,
    /// how look-alikes are found (see `SimilarityMode`); a setting saved before it existed
    /// loads as the default tier
    #[serde(default)]
    pub similarity_mode: SimilarityMode,
    /// how soft a single frame must be to be rejected: the step of the slider, 1 (only the worst)
    /// to 7 (very strict), the crispness limit being `BLUR_STEPS[step - 1]`
    #[serde(default = "default_step")]
    pub blur_step: u8,
    #[serde(default = "default_true")]
    pub group_look_alikes: bool,
    #[serde(default = "default_true")]
    pub reject_blurry: bool,
    #[serde(default = "default_ratio")]
    pub duplicate_ratio: DuplicateRatio,
    /// the share of the keepers flagged as highlights, 0-100
    #[serde(default = "default_highlights")]
    pub highlight_percent: u8,
}

impl CullSettings {
    /// the slider position as an index into `cull_group::STEPS`
    fn look_alike_index(&self) -> usize {
        usize::from(self.look_alike_step.clamp(1, 7)) - 1
    }

    /// the crispness below which a single frame is rejected as soft
    pub fn blur_limit(&self) -> f64 {
        BLUR_STEPS[usize::from(self.blur_step.clamp(1, 7)) - 1]
    }
}

impl Default for CullSettings {
    fn default() -> Self {
        Self {
            shoot_type: default_shoot(),
            look_alike_step: default_step(),
            similarity_mode: SimilarityMode::default(),
            blur_step: default_step(),
            group_look_alikes: true,
            reject_blurry: true,
            duplicate_ratio: DuplicateRatio::Moderate,
            highlight_percent: default_highlights(),
        }
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub enum CullStatus {
    Keep,
    Reject,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub enum CullReason {
    /// not in a set and sharp enough
    Unique,
    /// the best frame of a duplicate set
    BestInGroup,
    /// a lower-ranked frame of a set that the duplicate ratio keeps as well
    KeptInGroup,
    /// a single frame less crisp than the blur step's limit
    Blurry,
    /// a lower-ranked frame of a set (`bestPath` names the frame it lost to)
    DuplicateOf,
}


/// One line of "why this decision". `impact` is "reject", "supporting" or
/// "context".
#[derive(Serialize, Deserialize, Debug, Clone, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullFactor {
    pub id: String,
    /// English, for a session stored before `variant` and `args`; the page words a factor from its
    /// `id`, `variant` and `args` (`cull.factor.<id>.label`, `cull.factor.<id>.detail[.<variant>]`) in the
    /// user's language. An argument whose name starts with `num` is a number to format for the locale
    pub label: String,
    pub detail: String,
    pub impact: String,
    #[serde(default)]
    pub variant: String,
    #[serde(default)]
    pub args: std::collections::BTreeMap<String, String>,
}

fn args(list: &[(&str, String)]) -> std::collections::BTreeMap<String, String> {
    list.iter().map(|(k, v)| (k.to_string(), v.clone())).collect()
}

/// How a run actually grouped, kept with the session so the review can say so: what was asked
/// for, what ran (they differ when the CLIP pack was missing) and how many photos had no
/// capture time (a file with no EXIF date, or only the file's modified time) and were grouped by
/// how they look among themselves, never with a timed photo.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullGrouping {
    pub requested: SimilarityMode,
    pub used: SimilarityMode,
    pub untimed: u32,
}

/// One photo to plan, with its measurements.
pub struct Input {
    pub path: String,
    pub reading: FrameReading,
    pub layout: Vec<u8>,
    /// the 64-byte color histogram `cull_group` compares
    pub histogram: Vec<u8>,
    /// the capture time in whole seconds, when the file has one
    pub captured: Option<i64>,
    /// the CLIP embedding, when the run asked for the Clip tier and could compute it
    pub embedding: Option<Vec<f32>>,
}

/// A planned decision, before it has a database id.
#[derive(Debug, Clone)]
pub struct Planned {
    /// the input it was planned from (its order is the input's)
    #[allow(dead_code)]
    pub path: String,
    pub proposed: CullStatus,
    pub reason: CullReason,
    /// the 1-based set this frame belongs to, if any
    pub group: Option<u32>,
    /// the frame this one lost to (`DuplicateOf`), or the set's best
    pub best_path: Option<String>,
    pub highlight: bool,
    pub merit: f64,
    pub factors: Vec<CullFactor>,
    /// where the frame is softest, for a frame rejected as soft
    pub soft_spot: Option<Patch>,
    pub reading: FrameReading,
    /// capture time in whole seconds, when the file has one (orders a set's frames)
    pub captured: Option<i64>,
}

fn name(path: &str) -> &str {
    Path::new(path).file_name().and_then(|n| n.to_str()).unwrap_or(path)
}

/// What the planner decided about one frame of a set; the index is the kept frame it most resembles.
enum Verdict {
    Best,
    Kept(usize),
    /// too like a kept frame to stay
    Like(usize),
    /// different enough, but the set already keeps as many frames as it may
    /// the second number is the set's cap
    Capped(usize, usize),
}

/// The CLIP cosine of two frames, when both have an embedding
fn similarity(a: &Input, b: &Input) -> Option<f64> {
    match (&a.embedding, &b.embedding) {
        (Some(x), Some(y)) if !x.is_empty() && x.len() == y.len() => Some(features::cosine(x, y)),
        _ => None,
    }
}

/// Whether `a` differs clearly from `b`: by CLIP and by color layout when both have embeddings
/// (both must agree, so a drifting exposure or a shifted bird alone keeps nothing), by the color
/// layout alone otherwise
fn differs(a: &Input, b: &Input, d: &Distinct) -> bool {
    let layout = features::layout_distance(&a.layout, &b.layout);
    match similarity(a, b) {
        Some(cos) => cos < d.clip_below && layout > d.layout_above,
        None => layout > d.layout_only_above,
    }
}

/// Greater when the frames look more alike (CLIP cosine, else the color layout's closeness)
fn alikeness(a: &Input, b: &Input) -> f64 {
    similarity(a, b).unwrap_or_else(|| 1.0 - features::layout_distance(&a.layout, &b.layout))
}

/// The frames of a set (best first), greedily: the best stays, and each next frame stays only if
/// it differs clearly from every frame kept so far and the set's cap is not reached. Ties in
/// alikeness go to the earlier (better) kept frame.
fn judge_set(members: &[usize], inputs: &[Input], ratio: DuplicateRatio) -> Vec<Verdict> {
    let mut kept: Vec<usize> = vec![members[0]];
    let mut out = vec![Verdict::Best];
    let cap = ratio.keepers(members.len());
    let distinct = ratio.distinct();
    for &m in &members[1..] {
        let nearest = kept
            .iter()
            .copied()
            .fold(kept[0], |best, k| if alikeness(&inputs[m], &inputs[k]) > alikeness(&inputs[m], &inputs[best]) { k } else { best });
        match &distinct {
            Some(d) if kept.iter().all(|&k| differs(&inputs[m], &inputs[k], d)) => {
                if kept.len() < cap {
                    kept.push(m);
                    out.push(Verdict::Kept(nearest));
                } else {
                    out.push(Verdict::Capped(nearest, cap));
                }
            }
            _ => out.push(Verdict::Like(nearest)),
        }
    }
    out
}

/// "similarity 0.98" or, with no embeddings, how far the color layouts are apart
fn alike_text(a: &Input, b: &Input) -> String {
    match similarity(a, b) {
        Some(cos) => format!("similarity {cos:.2}"),
        None => format!("colors differ by {:.0}%", features::layout_distance(&a.layout, &b.layout) * 100.0),
    }
}

/// `alike_text` as arguments: how alike two frames are, as a kind and a number
fn alike_args(a: &Input, b: &Input) -> [(&'static str, String); 2] {
    match similarity(a, b) {
        Some(cos) => [("alikeKind", "similarity".into()), ("numAlike", format!("{cos:.2}"))],
        None => [("alikeKind", "colors".into()), ("numAlike", format!("{:.0}", features::layout_distance(&a.layout, &b.layout) * 100.0))],
    }
}

/// Plans keepers, rejects and highlights over every analyzed photo.
/// Order: the input's, so a plan is stable for the same scope.
pub fn plan(inputs: &[Input], settings: &CullSettings) -> Vec<Planned> {
    let score: Vec<f64> = inputs.iter().map(|input| input.reading.merit.max(0.0)).collect();
    let prints: Vec<Option<Fingerprint>> = inputs.iter().map(|input| input.reading.fingerprint()).collect();
    let items: Vec<cull_group::Item> = inputs
        .iter()
        .zip(&score)
        .zip(&prints)
        .map(|((i, q), print)| cull_group::Item {
            quality: *q,
            hash: print.as_ref().map_or(&[][..], |p| &p.0[..]),
            layout: &i.layout,
            captured: i.captured,
            embedding: i.embedding.as_deref(),
            histogram: Some(&i.histogram),
            path: &i.path,
        })
        .collect();
    let groups: Vec<cull_group::Group> = if settings.group_look_alikes {
        let tier = match settings.similarity_mode {
            SimilarityMode::Hash => cull_group::Tier::Hash,
            SimilarityMode::Layout => cull_group::Tier::Layout,
            SimilarityMode::Clip => cull_group::Tier::Clip,
        };
        cull_group::group(&items, tier, settings.look_alike_index())
    } else {
        Vec::new()
    };

    // per input: (group number, verdict, the set's best)
    let mut placement: HashMap<usize, (u32, Verdict, usize)> = HashMap::new();
    for (g, group) in groups.iter().enumerate() {
        for (&member, verdict) in group.members.iter().zip(judge_set(&group.members, inputs, settings.duplicate_ratio)) {
            placement.insert(member, (g as u32 + 1, verdict, group.members[0]));
        }
    }

    let mut planned: Vec<Planned> = inputs
        .iter()
        .enumerate()
        .map(|(index, input)| {
            let a = &input.reading;
            let mut factors = Vec::new();
            let (proposed, reason, group, best_path) = match placement.get(&index) {
                Some((group, verdict, best)) => {
                    let best_input = &inputs[*best];
                    match verdict {
                        Verdict::Best => (CullStatus::Keep, CullReason::BestInGroup, Some(*group), None),
                        Verdict::Kept(nearest) => {
                            let near = &inputs[*nearest];
                            factors.push(CullFactor {
                                id: "distinct".into(),
                                label: "Different from the kept frames".into(),
                                detail: format!("Closest kept frame is {} ({})", name(&near.path), alike_text(input, near)),
                                impact: "supporting".into(),
                                variant: String::new(),
                                args: args(&[("name", name(&near.path).to_string()), alike_args(input, near)[0].clone(), alike_args(input, near)[1].clone()]),
                            });
                            (CullStatus::Keep, CullReason::KeptInGroup, Some(*group), Some(best_input.path.clone()))
                        }
                        Verdict::Like(nearest) | Verdict::Capped(nearest, _) => {
                            let near = &inputs[*nearest];
                            let detail = if let Verdict::Capped(_, cap) = verdict {
                                format!(
                                    "Different enough, but the set keeps at most {} frames and this one scores lower ({:.2}) than {} ({:.2})",
                                    cap,
                                    score[index],
                                    name(&near.path),
                                    score[*nearest]
                                )
                            } else {
                                format!(
                                    "Very similar to {} ({}), which scores higher ({:.2} against {:.2})",
                                    name(&near.path),
                                    alike_text(input, near),
                                    score[*nearest],
                                    score[index]
                                )
                            };
                            let mut list: Vec<(&str, String)> = vec![("name", name(&near.path).to_string()), ("numOwn", format!("{:.2}", score[index])), ("numNear", format!("{:.2}", score[*nearest]))];
                            list.extend(alike_args(input, near));
                            let variant = if let Verdict::Capped(_, cap) = verdict {
                                list.push(("numCap", cap.to_string()));
                                "capped"
                            } else {
                                ""
                            };
                            factors.push(CullFactor { id: "duplicate".into(), label: "Near duplicate".into(), detail, impact: "reject".into(), variant: variant.into(), args: args(&list) });
                            (CullStatus::Reject, CullReason::DuplicateOf, Some(*group), Some(near.path.clone()))
                        }
                    }
                }
                None if settings.reject_blurry && a.crispness < settings.blur_limit() => {
                    factors.push(CullFactor {
                        id: "crispness".into(),
                        label: "Soft frame".into(),
                        detail: format!("Crispness {:.0}; frames below {:.0} are rejected at this setting", a.crispness, settings.blur_limit()),
                        impact: "reject".into(),
                        variant: String::new(),
                        args: args(&[("numCrisp", format!("{:.0}", a.crispness)), ("numLimit", format!("{:.0}", settings.blur_limit()))]),
                    });
                    (CullStatus::Reject, CullReason::Blurry, None, None)
                }
                None => (CullStatus::Keep, CullReason::Unique, None, None),
            };
            let keep = proposed == CullStatus::Keep;
            factors.push(CullFactor {
                id: "merit".into(),
                label: "Technical merit".into(),
                detail: format!(
                    "Score {:.2} from crispness {:.0}, crispness in the middle of the frame {:.0} and tone {:.2} (1 means no clipped shadows or highlights)",
                    a.merit, a.crispness, a.crispness_centre, a.tone
                ),
                impact: if keep { "context" } else { "supporting" }.into(),
                variant: String::new(),
                args: args(&[
                    ("numMerit", format!("{:.2}", a.merit)),
                    ("numCrisp", format!("{:.0}", a.crispness)),
                    ("numCenter", format!("{:.0}", a.crispness_centre)),
                    ("numTone", format!("{:.2}", a.tone)),
                ]),
            });
            Planned {
                path: input.path.clone(),
                proposed,
                reason,
                group,
                best_path,
                highlight: false,
                merit: score[index],
                factors,
                soft_spot: if reason == CullReason::Blurry { a.soft_patch } else { None },
                reading: a.clone(),
                captured: input.captured,
            }
        })
        .collect();

    // highlights: the best-scoring share of the keepers
    let mut keepers: Vec<usize> = (0..planned.len()).filter(|&i| planned[i].proposed == CullStatus::Keep).collect();
    keepers.sort_by(|&a, &b| planned[b].merit.partial_cmp(&planned[a].merit).unwrap_or(std::cmp::Ordering::Equal).then(a.cmp(&b)));
    let percent = f64::from(settings.highlight_percent.min(100));
    let count = if percent == 0.0 { 0 } else { ((keepers.len() as f64 * percent / 100.0).ceil() as usize).min(keepers.len()) };
    for &i in keepers.iter().take(count) {
        planned[i].highlight = true;
    }
    planned
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cull_features::tests::{sharp_scene, textured_scene};
    use crate::cull_features::{features_of, Features, LAYOUT_LEN};
    use image::{imageops, Rgb, RgbImage};

    fn input(path: &str, frame: Features) -> Input {
        Input { path: path.into(), reading: frame.reading, layout: frame.layout, histogram: frame.histogram, captured: None, embedding: None }
    }

    fn other_scene() -> RgbImage {
        RgbImage::from_fn(320, 240, |x, y| Rgb([(y * 255 / 240) as u8, (255 - x * 255 / 320) as u8, 60]))
    }

    // the burst's frames have no capture time, so every tier groups them by the hash
    fn burst() -> Vec<Input> {
        let sharp = textured_scene(320, 240, 0);
        vec![
            input("/s/a_soft.jpg", features_of(&imageops::blur(&sharp, 1.2))),
            input("/s/a_sharp.jpg", features_of(&sharp)),
            input("/s/a_softer.jpg", features_of(&imageops::blur(&sharp, 2.0))),
            input("/s/unique.jpg", features_of(&other_scene())),
        ]
    }

    fn by_path<'a>(plan: &'a [Planned], path: &str) -> &'a Planned {
        plan.iter().find(|p| p.path == path).unwrap()
    }

    #[test]
    fn duplicate_ratio_caps() {
        assert_eq!(DuplicateRatio::More.keepers(10), 1);
        assert_eq!(DuplicateRatio::Moderate.keepers(10), 2);
        assert_eq!(DuplicateRatio::Moderate.keepers(29), 6);
        assert_eq!(DuplicateRatio::Less.keepers(10), 4);
        assert_eq!(DuplicateRatio::Less.keepers(2), 1);
        assert_eq!(DuplicateRatio::Moderate.keepers(5), 1);
        assert_eq!(DuplicateRatio::Less.keepers(1), 1);
    }

    #[test]
    fn a_burst_keeps_its_best_frame_and_rejects_the_rest() {
        let inputs = burst();
        let settings = CullSettings { duplicate_ratio: DuplicateRatio::More, reject_blurry: false, ..Default::default() };
        let plan = plan(&inputs, &settings);
        let best = by_path(&plan, "/s/a_sharp.jpg");
        assert_eq!((best.proposed, best.reason), (CullStatus::Keep, CullReason::BestInGroup));
        for soft in ["/s/a_soft.jpg", "/s/a_softer.jpg"] {
            let p = by_path(&plan, soft);
            assert_eq!((p.proposed, p.reason), (CullStatus::Reject, CullReason::DuplicateOf), "{soft}");
            assert_eq!(p.best_path.as_deref(), Some("/s/a_sharp.jpg"));
            assert_eq!(p.group, best.group);
            assert!(p.factors.iter().any(|f| f.id == "duplicate" && f.impact == "reject"));
        }
        let unique = by_path(&plan, "/s/unique.jpg");
        assert_eq!((unique.proposed, unique.reason, unique.group), (CullStatus::Keep, CullReason::Unique, None));
    }

    /// a frame with a flat color layout of `gray` (so two frames' layout distance is the gray
    /// difference over 255) and a unit embedding at `angle` radians in the first two dimensions
    fn synthetic(path: &str, quality: f64, grey: u8, angle: Option<f32>) -> Input {
        let frame = features_of(&sharp_scene(64, 64, 0));
        let mut reading = frame.reading;
        reading.merit = quality;
        let embedding = angle.map(|a| {
            let mut e = vec![0.0f32; 8];
            e[0] = a.cos();
            e[1] = a.sin();
            e
        });
        Input { path: path.into(), reading, layout: vec![grey; LAYOUT_LEN], histogram: frame.histogram, captured: Some(100), embedding }
    }

    // the hash tier at its loosest step, which joins every frame of these identical pictures, so the tests choose their own sets
    fn settings(ratio: DuplicateRatio) -> CullSettings {
        CullSettings { duplicate_ratio: ratio, reject_blurry: false, highlight_percent: 0, similarity_mode: SimilarityMode::Hash, look_alike_step: 7, ..Default::default() }
    }

    fn kept(plan: &[Planned]) -> Vec<&str> {
        plan.iter().filter(|p| p.proposed == CullStatus::Keep).map(|p| p.path.as_str()).collect()
    }

    // consecutive frames of a burst: embeddings a hair apart (cosine 0.9995), layouts alike
    fn near_identical_burst() -> Vec<Input> {
        (0..10).map(|i| synthetic(&format!("/s/f{i}.jpg"), 0.7 - i as f64 * 0.001, 100 + (i % 2) as u8, Some(i as f32 * 0.01))).collect()
    }

    #[test]
    fn a_burst_of_near_identical_frames_keeps_one() {
        for ratio in [DuplicateRatio::More, DuplicateRatio::Moderate, DuplicateRatio::Less] {
            let plan = plan(&near_identical_burst(), &settings(ratio));
            assert_eq!(kept(&plan), vec!["/s/f0.jpg"], "{ratio:?}");
            let dup = by_path(&plan, "/s/f4.jpg");
            assert_eq!((dup.proposed, dup.reason), (CullStatus::Reject, CullReason::DuplicateOf));
            let why = dup.factors.iter().find(|f| f.id == "duplicate").unwrap();
            assert!(why.detail.starts_with("Very similar to f"), "{}", why.detail);
            assert!(why.detail.contains("similarity 1.00"), "{}", why.detail);
        }
    }

    #[test]
    fn distinct_poses_are_each_kept() {
        // two poses: embeddings 0.4 rad apart (cosine 0.92) and a visibly different layout
        let mut inputs = vec![synthetic("/s/a.jpg", 0.9, 100, Some(0.0)), synthetic("/s/a2.jpg", 0.8, 101, Some(0.01))];
        inputs.push(synthetic("/s/b.jpg", 0.7, 140, Some(0.4)));
        inputs.push(synthetic("/s/b2.jpg", 0.6, 141, Some(0.41)));
        let plan = plan(&inputs, &settings(DuplicateRatio::Less));
        assert_eq!(kept(&plan), vec!["/s/a.jpg", "/s/b.jpg"]);
        assert_eq!(by_path(&plan, "/s/b.jpg").reason, CullReason::KeptInGroup);
        assert_eq!(by_path(&plan, "/s/b.jpg").best_path.as_deref(), Some("/s/a.jpg"));
        assert!(by_path(&plan, "/s/b.jpg").factors.iter().any(|f| f.id == "distinct"));
        // the near copy of the second pose names the pose it copies, not the set's best
        let copy = by_path(&plan, "/s/b2.jpg");
        assert_eq!(copy.reason, CullReason::DuplicateOf);
        assert_eq!(copy.best_path.as_deref(), Some("/s/b.jpg"));
        // More keeps only the best of the set
        assert_eq!(kept(&super::plan(&inputs, &settings(DuplicateRatio::More))), vec!["/s/a.jpg"]);
    }

    #[test]
    fn both_tests_must_agree_that_a_frame_differs() {
        // far in CLIP but the same colors (a different pose against the same sky), and the
        // reverse: close in CLIP with a changed exposure. Neither is clearly different.
        let inputs = vec![synthetic("/s/a.jpg", 0.9, 100, Some(0.0)), synthetic("/s/pose.jpg", 0.8, 100, Some(0.4)), synthetic("/s/exposure.jpg", 0.7, 140, Some(0.01))];
        assert_eq!(kept(&plan(&inputs, &settings(DuplicateRatio::Less))), vec!["/s/a.jpg"]);
    }

    #[test]
    fn the_cap_limits_a_set_of_distinct_frames() {
        // ten frames all clearly different from each other: Moderate keeps ceil(10 * 0.2) = 2
        let inputs: Vec<Input> = (0..10).map(|i| synthetic(&format!("/s/f{i}.jpg"), 0.9 - i as f64 * 0.01, 20 + i as u8 * 20, Some(i as f32 * 0.5))).collect();
        let plan = plan(&inputs, &settings(DuplicateRatio::Moderate));
        assert_eq!(kept(&plan), vec!["/s/f0.jpg", "/s/f1.jpg"]);
        let capped = by_path(&plan, "/s/f2.jpg");
        assert_eq!(capped.reason, CullReason::DuplicateOf);
        let why = capped.factors.iter().find(|f| f.id == "duplicate").unwrap();
        assert!(why.detail.starts_with("Different enough, but the set keeps at most 2 frames"), "{}", why.detail);
        // Less allows ceil(10 * 0.35) = 4
        assert_eq!(kept(&super::plan(&inputs, &settings(DuplicateRatio::Less))).len(), 4);
    }

    #[test]
    fn without_embeddings_the_color_layout_decides() {
        // Moderate wants a layout distance above 0.04 (about 10 of 255) with no embeddings
        let inputs = vec![
            synthetic("/s/a.jpg", 0.9, 100, None),
            synthetic("/s/near.jpg", 0.8, 106, None),
            synthetic("/s/far.jpg", 0.7, 130, None),
            synthetic("/s/n2.jpg", 0.6, 101, None),
            synthetic("/s/n3.jpg", 0.5, 99, None),
            synthetic("/s/n4.jpg", 0.4, 102, None),
        ];
        let plan = plan(&inputs, &settings(DuplicateRatio::Moderate));
        assert_eq!(kept(&plan), vec!["/s/a.jpg", "/s/far.jpg"]);
        let why = by_path(&plan, "/s/near.jpg").factors.iter().find(|f| f.id == "duplicate").unwrap().detail.clone();
        assert!(why.contains("colors differ by 2%"), "{why}");
    }

    #[test]
    fn factors_carry_their_id_variant_and_numbers_for_the_page_to_word() {
        let inputs = vec![
            synthetic("/s/a.jpg", 0.9, 100, None),
            synthetic("/s/near.jpg", 0.8, 106, None),
            synthetic("/s/far.jpg", 0.7, 130, None),
        ];
        let plan = plan(&inputs, &settings(DuplicateRatio::Moderate));
        let dup = by_path(&plan, "/s/near.jpg").factors.iter().find(|f| f.id == "duplicate").unwrap().clone();
        assert_eq!((dup.variant.as_str(), dup.args["name"].as_str(), dup.args["alikeKind"].as_str(), dup.args["numAlike"].as_str()), ("", "a.jpg", "colors", "2"));
        assert!(dup.args["numOwn"].parse::<f64>().is_ok() && dup.args["numNear"].parse::<f64>().is_ok());
        let merit = by_path(&plan, "/s/far.jpg").factors.iter().find(|f| f.id == "merit").unwrap().clone();
        for key in ["numMerit", "numCrisp", "numCenter", "numTone"] {
            assert!(merit.args[key].parse::<f64>().is_ok(), "{key}");
        }
    }

    #[test]
    fn equal_scores_break_ties_by_input_order() {
        let mut inputs = near_identical_burst();
        for i in &mut inputs {
            i.reading.merit = 0.5;
        }
        let first = plan(&inputs, &settings(DuplicateRatio::Moderate));
        assert_eq!(kept(&first), vec!["/s/f0.jpg"]);
        let again = plan(&inputs, &settings(DuplicateRatio::Moderate));
        assert_eq!(kept(&first), kept(&again));
    }

    #[test]
    fn a_single_blurry_frame_is_rejected_with_its_region() {
        let heavy = imageops::blur(&sharp_scene(320, 240, 0), 6.0);
        let inputs = vec![input("/s/blur.jpg", features_of(&heavy)), input("/s/ok.jpg", features_of(&other_scene()))];
        let settings = CullSettings::default();
        let plan = plan(&inputs, &settings);
        let p = by_path(&plan, "/s/blur.jpg");
        assert_eq!((p.proposed, p.reason), (CullStatus::Reject, CullReason::Blurry));
        // a blurred flat frame has no textured area to point at, so it names none; one that has is passed on
        assert!(p.soft_spot.is_none());
        let mut spotted = vec![input("/s/blur.jpg", features_of(&heavy)), input("/s/ok.jpg", features_of(&other_scene()))];
        spotted[0].reading.soft_patch = Some(Patch { left: 0.1, top: 0.2, width: 0.25, height: 0.25 });
        let spotted = super::plan(&spotted, &settings);
        assert_eq!(by_path(&spotted, "/s/blur.jpg").soft_spot, Some(Patch { left: 0.1, top: 0.2, width: 0.25, height: 0.25 }));
        assert!(by_path(&spotted, "/s/ok.jpg").soft_spot.is_none(), "only a frame rejected as soft carries a spot");
        assert!(p.factors.iter().any(|f| f.id == "crispness" && f.impact == "reject"));
        // a crisp frame is not rejected, and the stricter the step the more are
        assert_eq!(by_path(&super::plan(&[input("/s/crisp.jpg", features_of(&sharp_scene(320, 240, 0)))], &settings), "/s/crisp.jpg").proposed, CullStatus::Keep);
        assert!(CullSettings { blur_step: 7, ..settings.clone() }.blur_limit() > CullSettings { blur_step: 1, ..settings.clone() }.blur_limit());
        let off = super::plan(&inputs, &CullSettings { reject_blurry: false, ..settings });
        assert_eq!(by_path(&off, "/s/blur.jpg").proposed, CullStatus::Keep);
    }

    #[test]
    fn grouping_can_be_turned_off() {
        let settings = CullSettings { group_look_alikes: false, reject_blurry: false, ..Default::default() };
        assert!(plan(&burst(), &settings).iter().all(|p| p.proposed == CullStatus::Keep && p.group.is_none()));
    }

    #[test]
    fn highlights_are_the_best_share_of_the_keepers() {
        let sharp = sharp_scene(160, 120, 0);
        let inputs: Vec<Input> = (0..10)
            .map(|i| {
                // ten different scenes, so none groups
                let scene = RgbImage::from_fn(160, 120, |x, y| {
                    let cell = (4 + i * 3) as u32;
                    let v = if ((x / cell) + (y / cell)).is_multiple_of(2) { 30 } else { 220 };
                    Rgb([v, v, v])
                });
                let _ = &sharp;
                input(&format!("/s/h{i}.jpg"), features_of(&scene))
            })
            .collect();
        let settings = CullSettings { group_look_alikes: false, reject_blurry: false, highlight_percent: 30, ..Default::default() };
        let plan = plan(&inputs, &settings);
        let highlights: Vec<&Planned> = plan.iter().filter(|p| p.highlight).collect();
        assert_eq!(highlights.len(), 3);
        let lowest = highlights.iter().map(|p| p.merit).fold(f64::INFINITY, f64::min);
        assert!(plan.iter().filter(|p| !p.highlight).all(|p| p.merit <= lowest));
        let none = super::plan(&inputs, &CullSettings { highlight_percent: 0, ..settings });
        assert!(none.iter().all(|p| !p.highlight));
    }

    #[test]
    fn rejects_are_never_highlights() {
        let settings = CullSettings { highlight_percent: 100, duplicate_ratio: DuplicateRatio::More, ..Default::default() };
        let plan = plan(&burst(), &settings);
        assert!(plan.iter().all(|p| p.highlight == (p.proposed == CullStatus::Keep)));
    }

    #[test]
    fn the_mode_decides_whether_time_is_used() {
        let sharp = textured_scene(320, 240, 0);
        let mut timed = vec![
            input("/s/a.jpg", features_of(&sharp)),
            input("/s/b.jpg", features_of(&imageops::blur(&sharp, 1.2))),
            input("/s/u.jpg", features_of(&other_scene())),
        ];
        for (i, t) in [1_700_000_000, 1_700_000_001, 1_700_000_002].into_iter().enumerate() {
            timed[i].captured = Some(t);
        }
        let settings = |mode| CullSettings { similarity_mode: mode, duplicate_ratio: DuplicateRatio::More, reject_blurry: false, ..Default::default() };
        let sets = |inputs: &[Input], mode| plan(inputs, &settings(mode)).iter().filter_map(|p| p.group).collect::<Vec<_>>();
        assert_eq!(sets(&timed, SimilarityMode::Layout), vec![1, 1], "a and b are one set; the other scene is out");
        // far apart in time, the same two frames are not a set in any tier (the hash tier also keeps
        // to the ceiling); with no time on one of them they are again
        timed.pop();
        timed[1].captured = Some(1_700_009_000);
        assert!(sets(&timed, SimilarityMode::Layout).is_empty());
        assert!(sets(&timed, SimilarityMode::Hash).is_empty());
        timed[1].captured = None;
        assert_eq!(sets(&timed, SimilarityMode::Hash), vec![1, 1]);
    }

    #[test]
    fn settings_fill_their_defaults_and_keep_steps_in_range() {
        let s: CullSettings = serde_json::from_str(r#"{"lookAlikeStep":6}"#).unwrap();
        assert_eq!((s.look_alike_step, s.blur_step), (6, 4));
        assert_eq!(s.similarity_mode, SimilarityMode::Layout);
        assert_eq!(s.duplicate_ratio, DuplicateRatio::Moderate);
        assert_eq!(s.highlight_percent, 15);
        assert_eq!(s.shoot_type, "general");
        // a step out of range is clamped, never an index out of bounds
        let wild = CullSettings { look_alike_step: 0, blur_step: 200, ..CullSettings::default() };
        assert_eq!((wild.look_alike_index(), wild.blur_limit()), (0, BLUR_STEPS[6]));
        // the default blur step is the fourth, as the slider's default
        assert_eq!(CullSettings::default().blur_limit(), BLUR_STEPS[3]);
    }
}
